import { describe, expect, it, vi } from 'vitest';
import { createBreaker } from './breaker.js';
import { createVictorOpsProvider } from './victorops.js';
import { ProviderError } from './types.js';

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;

/** fetch falso: responde na ordem e guarda cada chamada. */
function setup(replies: Reply[], extra: Partial<Parameters<typeof createVictorOpsProvider>[0]> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const queue = [...replies];
  const breaker = createBreaker();
  const sleeps: number[] = [];
  let clock = 0;
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    const reply = queue.shift();
    if (!reply) throw new Error('sem resposta configurada');
    if (reply instanceof Error) throw reply;
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: reply.headers,
    });
  }) as unknown as typeof fetch;
  const provider = createVictorOpsProvider({
    baseUrl: 'https://api.victorops.com/',
    apiId: 'ID-SECRETO',
    apiKey: 'KEY-SECRETA',
    fetchImpl,
    random: () => 0.5,
    breaker,
    // Evita DNS real nos testes; a defesa de SSRF é testada à parte.
    lookup: async () => [{ address: '203.0.113.10', family: 4 }],
    sleep: (ms) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
    ...extra,
  });
  return { provider, calls, sleeps, breaker, advance: (ms: number) => (clock += ms) };
}

describe('autenticação e rotas', () => {
  it('envia os headers X-VO-* e usa a rota de policy', async () => {
    const { provider, calls } = setup([{ status: 200, body: {} }]);
    await provider.healthCheck('pol-abc');
    expect(calls[0]!.url).toBe('https://api.victorops.com/api-public/v1/policies/pol-abc');
    expect(calls[0]!.init.headers).toMatchObject({
      'X-VO-Api-Id': 'ID-SECRETO',
      'X-VO-Api-Key': 'KEY-SECRETA',
    });
  });

  it('busca o usuário pelo e-mail e só aceita e-mail idêntico', async () => {
    const { provider, calls } = setup([
      { status: 200, body: { users: [{ username: 'outro', email: 'outro@x.com' }, { username: 'ana', email: 'Ana@X.com' }] } },
      { status: 200, body: { users: [] } },
      { status: 404 },
    ]);
    expect(await provider.findUsernameByEmail('ana@x.com')).toBe('ana');
    expect(calls[0]!.url).toBe('https://api.victorops.com/api-public/v2/user?email=ana%40x.com');
    expect(await provider.findUsernameByEmail('nao@x.com')).toBeNull();
    expect(await provider.findUsernameByEmail('x@x.com')).toBeNull();
  });

  it('cria o override, atribui e remove', async () => {
    const { provider, calls } = setup([
      { status: 200, body: { schedule: { publicId: 'ovr-1' } } },
      { status: 200, body: {} },
      { status: 200 },
    ]);
    const id = await provider.createOverride({
      username: 'base',
      start: '2026-12-02T09:00:00Z',
      end: '2026-12-02T21:00:00Z',
    });
    expect(id).toBe('ovr-1');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      username: 'base',
      timezone: 'UTC',
      start: '2026-12-02T09:00:00Z',
      end: '2026-12-02T21:00:00Z',
    });
    await provider.assignOverride('ovr-1', 'pol-abc', 'ana');
    expect(calls[1]!.init.method).toBe('PUT');
    expect(calls[1]!.url).toContain('/overrides/ovr-1/assignments/pol-abc');
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({ username: 'ana' });
    await provider.deleteOverride('ovr-1');
    expect(calls[2]!.init.method).toBe('DELETE');
  });

  it('delete de override já inexistente (404) não falha', async () => {
    const { provider } = setup([{ status: 404 }]);
    await expect(provider.deleteOverride('x')).resolves.toBeUndefined();
  });

  it('resposta de criação sem id é erro', async () => {
    const { provider } = setup([{ status: 200, body: {} }]);
    await expect(
      provider.createOverride({ username: 'b', start: 's', end: 'e' }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('times e policies', () => {
  it('lista os times (slug e nome) ignorando itens incompletos', async () => {
    const { provider, calls } = setup([
      { status: 200, body: [{ slug: 'team-a', name: 'Infra' }, { name: 'sem slug' }] },
    ]);
    expect(await provider.listTeams()).toEqual([{ slug: 'team-a', name: 'Infra' }]);
    expect(calls[0]!.url).toBe('https://api.victorops.com/api-public/v1/team');
  });

  it('lê a policy separando entradas de usuário das demais', async () => {
    const { provider } = setup([
      {
        status: 200,
        body: {
          slug: 'pol-abc',
          steps: [
            { timeout: 0, entries: [{ executionType: 'user', user: { username: 'base' } }] },
            { timeout: 10, entries: [{ executionType: 'rotation_group', rotationGroup: { slug: 'rtg-1' } }] },
          ],
        },
      },
    ]);
    expect(await provider.getPolicy('pol-abc')).toEqual({
      slug: 'pol-abc',
      steps: [
        { timeoutMinutes: 0, entries: [{ type: 'user', username: 'base', rotationSlug: null }] },
        { timeoutMinutes: 10, entries: [{ type: 'rotation_group', username: null, rotationSlug: 'rtg-1' }] },
      ],
    });
  });

  it('cria a policy com os passos no formato da API e devolve o slug', async () => {
    const { provider, calls } = setup([{ status: 200, body: { slug: 'pol-novo' } }]);
    const slug = await provider.createPolicy({
      name: 'Plantão365 - Infra',
      teamSlug: 'team-a',
      steps: [
        { timeoutMinutes: 0, usernames: ['base'] },
        { timeoutMinutes: 10, usernames: ['ana', 'bia'] },
      ],
    });
    expect(slug).toBe('pol-novo');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.url).toBe('https://api.victorops.com/api-public/v1/policies');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      name: 'Plantão365 - Infra',
      teamSlug: 'team-a',
      ignoreCustomPagingPolicies: false,
      steps: [
        { timeout: 0, entries: [{ executionType: 'user', user: { username: 'base' } }] },
        {
          timeout: 10,
          entries: [
            { executionType: 'user', user: { username: 'ana' } },
            { executionType: 'user', user: { username: 'bia' } },
          ],
        },
      ],
    });
  });

  it('atualiza os passos por PUT e recusa criação sem slug na resposta', async () => {
    const put = setup([{ status: 200, body: {} }]);
    await put.provider.updatePolicySteps('pol-abc', [{ timeoutMinutes: 0, usernames: ['base'] }]);
    expect(put.calls[0]!.init.method).toBe('PUT');
    expect(put.calls[0]!.url).toContain('/api-public/v1/policies/pol-abc');
    expect(JSON.parse(put.calls[0]!.init.body as string).steps).toHaveLength(1);

    const noSlug = setup([{ status: 200, body: {} }]);
    await expect(
      noSlug.provider.createPolicy({ name: 'n', teamSlug: 't', steps: [] }),
    ).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('erros', () => {
  it.each([
    [401, 'auth'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [400, 'invalid'],
    [422, 'invalid'],
  ])('HTTP %i vira %s, sem credencial na mensagem', async (status, code) => {
    const { provider } = setup([{ status }]);
    const err = await provider.healthCheck('pol-abc').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe(code);
    expect((err as Error).message).not.toMatch(/SECRET/);
  });
});

describe('detalhe do erro', () => {
  it('põe o motivo do Splunk em detail (fora da mensagem persistida), sem credencial', async () => {
    const { provider } = setup([
      { status: 400, body: { message: 'Override overlaps an existing override' } },
    ]);
    const err = (await provider.healthCheck('pol-abc').catch((e: unknown) => e)) as ProviderError;
    // A mensagem persistida/retornada não carrega o corpo cru do Splunk.
    expect(err.message).toBe('Splunk recusou o pedido (a política de escalonamento, HTTP 400).');
    expect(err.message).not.toContain('Override overlaps');
    expect(err.detail).toBe('Override overlaps an existing override');
    expect(err.message).not.toMatch(/SECRET/);
  });

  it('corta motivo longo (em detail) e funciona sem corpo', async () => {
    const long = setup([{ status: 400, body: { error: 'x'.repeat(500) } }]);
    const err = (await long.provider.healthCheck('p').catch((e: unknown) => e)) as ProviderError;
    expect(err.detail!.length).toBeLessThan(210);
    expect(err.detail).toContain('...');

    const empty = setup([{ status: 400 }]);
    const err2 = (await empty.provider.healthCheck('p').catch((e: unknown) => e)) as ProviderError;
    expect(err2.message).toBe('Splunk recusou o pedido (a política de escalonamento, HTTP 400).');
    expect(err2.detail).toBeUndefined();
  });
});

describe('limite e retry', () => {
  it('espera 550 ms entre chamadas seguidas (limite de 2 por segundo)', async () => {
    const { provider, sleeps } = setup([{ status: 200, body: {} }, { status: 200, body: {} }]);
    await provider.healthCheck('p');
    await provider.healthCheck('p');
    expect(sleeps).toContain(550);
  });

  it('refaz em 5xx e rede e acaba funcionando', async () => {
    const { provider, calls, sleeps } = setup([
      { status: 503 },
      new Error('ECONNRESET'),
      { status: 200, body: {} },
    ]);
    await provider.healthCheck('p');
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual(expect.arrayContaining([1000, 3000]));
  });

  it('desiste depois das tentativas: 5xx vira unavailable, 429 vira rate_limited', async () => {
    const a = setup([{ status: 500 }, { status: 500 }, { status: 500 }]);
    await expect(a.provider.healthCheck('p')).rejects.toMatchObject({ code: 'unavailable' });
    const b = setup([{ status: 429 }, { status: 429 }, { status: 429 }]);
    await expect(b.provider.healthCheck('p')).rejects.toMatchObject({ code: 'rate_limited' });
    const c = setup([new Error('x'), new Error('x'), new Error('x')]);
    await expect(c.provider.healthCheck('p')).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('mensagem do 5xx traz método e endpoint (sem query); o motivo do Splunk fica em detail', async () => {
    const a = setup([
      { status: 500, body: { message: 'rotation backend down' } },
      { status: 500, body: { message: 'rotation backend down' } },
      { status: 500, body: { message: 'rotation backend down' } },
    ]);
    const errA = (await a.provider.findUsernameByEmail('ana@x.com').catch((e: unknown) => e)) as ProviderError;
    expect(errA.message).toBe('Splunk indisponível (HTTP 500 em GET /api-public/v2/user).');
    expect(errA.message).not.toContain('rotation backend down');
    expect(errA.detail).toBe('rotation backend down');
    const b = setup([{ status: 503 }]);
    await expect(b.provider.createRoutingKey('rk', 'pol')).rejects.toThrow(
      'Splunk indisponível (HTTP 503 em POST /api-public/v1/org/routing-keys); o recurso pode ter sido criado.',
    );
  });

  it('4xx não é refeito', async () => {
    const { provider, calls } = setup([{ status: 422 }]);
    await expect(provider.healthCheck('p')).rejects.toBeInstanceOf(ProviderError);
    expect(calls).toHaveLength(1);
  });
});

describe('idempotência', () => {
  it('POST de criação não é repetido em 5xx/rede (o Splunk pode já ter criado); 429 repete', async () => {
    const a = setup([{ status: 503 }]);
    await expect(a.provider.createRoutingKey('rk', 'pol')).rejects.toMatchObject({ code: 'unavailable' });
    expect(a.calls).toHaveLength(1);
    const b = setup([new Error('timeout')]);
    await expect(b.provider.createOverride({ username: 'u', start: 's', end: 'e' })).rejects.toMatchObject({ code: 'unavailable' });
    expect(b.calls).toHaveLength(1);
    const c = setup([{ status: 429 }, { status: 200, body: {} }]);
    await c.provider.createRoutingKey('rk', 'pol');
    expect(c.calls).toHaveLength(2);
  });

  it('updateRoutingKey faz PUT no path da chave existente com os targets (PUT é idempotente: retry)', async () => {
    const { provider, calls } = setup([{ status: 503 }, { status: 200, body: {} }]);
    await provider.updateRoutingKey('rk 1', ['pol-a', 'pol-b'], true);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.init.method).toBe('PUT');
    expect(calls[1]!.url).toMatch(/\/org\/routing-keys\/rk%201$/);
  });

  it('PUT e GET continuam com retry', async () => {
    const { provider, calls } = setup([{ status: 503 }, { status: 200, body: {} }]);
    await provider.updatePolicySteps('p', []);
    expect(calls).toHaveLength(2);
  });

  it('já ser membro do time (409) conta como sucesso', async () => {
    const { provider } = setup([{ status: 409 }]);
    await expect(provider.addTeamMember('t', 'ana')).resolves.toBeUndefined();
  });

  it('lista overrides, policies e routing keys no formato do Splunk', async () => {
    const o = setup([{ status: 200, body: { overrides: [
      { publicId: 'ovr-1', user: { username: 'base' }, start: '2026-12-03T09:00:00Z', end: '2026-12-03T21:00:00Z',
        assignments: [{ policy: 'pol', user: 'ana', assigned: true }, { policy: 'pol2', user: 'bia', assigned: false }] },
      { publicId: 'sem-usuario' },
    ] } }]);
    expect(await o.provider.listOverrides()).toEqual([
      { publicId: 'ovr-1', username: 'base', start: '2026-12-03T09:00:00Z', end: '2026-12-03T21:00:00Z', assignments: [{ policySlug: 'pol', username: 'ana' }] },
    ]);
    const p = setup([{ status: 200, body: { policies: [{ policy: { name: 'P', slug: 'pol' }, team: { slug: 'tm' } }] } }]);
    expect(await p.provider.listPolicies()).toEqual([{ slug: 'pol', name: 'P', teamSlug: 'tm' }]);
    const r = setup([{ status: 200, body: { routingKeys: [{ routingKey: 'rk', targets: [{ policySlug: 'pol' }] }] } }]);
    expect(await r.provider.listRoutingKeys()).toEqual([{ routingKey: 'rk', policySlugs: ['pol'] }]);
  });
});

describe('backoff e circuit breaker', () => {
  it('jitter de ±25% no backoff', async () => {
    const lo = setup([{ status: 503 }, { status: 200, body: {} }], { random: () => 0 });
    await lo.provider.healthCheck('p');
    expect(lo.sleeps).toContain(750);
    const hi = setup([{ status: 503 }, { status: 200, body: {} }], { random: () => 0.999 });
    await hi.provider.healthCheck('p');
    expect(hi.sleeps).toContain(1250);
  });

  it('Retry-After curto é respeitado; longo desiste sem martelar', async () => {
    const short = setup([{ status: 429, headers: { 'retry-after': '5' } }, { status: 200, body: {} }]);
    await short.provider.healthCheck('p');
    expect(short.sleeps).toContain(5000);
    const long = setup([{ status: 429, headers: { 'retry-after': '120' } }]);
    await expect(long.provider.healthCheck('p')).rejects.toMatchObject({ code: 'rate_limited' });
    expect(long.calls).toHaveLength(1);
  });

  it('401 pausa por 15 min sem chamar o Splunk; depois libera', async () => {
    const t = setup([{ status: 401 }, { status: 200, body: {} }]);
    await expect(t.provider.healthCheck('p')).rejects.toMatchObject({ code: 'auth' });
    await expect(t.provider.healthCheck('p')).rejects.toMatchObject({ code: 'circuit_open' });
    expect(t.calls).toHaveLength(1);
    t.advance(15 * 60_000 + 1);
    await t.provider.healthCheck('p');
    expect(t.calls).toHaveLength(2);
  });

  it('3 falhas sistêmicas seguidas abrem o circuito; a de teste que falha reabre com pausa dobrada', async () => {
    const down = () => [{ status: 500 }, { status: 500 }, { status: 500 }] as Reply[];
    const t = setup([...down(), ...down(), ...down(), ...down(), { status: 500 }, { status: 500 }, { status: 500 }]);
    for (let i = 0; i < 3; i++) await expect(t.provider.healthCheck('p')).rejects.toMatchObject({ code: 'unavailable' });
    const callsWhenOpen = t.calls.length;
    await expect(t.provider.healthCheck('p')).rejects.toMatchObject({ code: 'circuit_open' });
    expect(t.calls).toHaveLength(callsWhenOpen);
    t.advance(2 * 60_000 + 1); // 1ª pausa: 2 min
    await expect(t.provider.healthCheck('p')).rejects.toMatchObject({ code: 'unavailable' }); // chamada de teste falha
    t.advance(2 * 60_000 + 1);
    await expect(t.provider.healthCheck('p')).rejects.toMatchObject({ code: 'circuit_open' }); // agora 4 min
  });

  it('sucesso fecha o circuito', async () => {
    const t = setup([{ status: 500 }, { status: 500 }, { status: 500 }, { status: 200, body: {} }, { status: 200, body: {} }]);
    await expect(t.provider.healthCheck('p')).rejects.toBeInstanceOf(ProviderError);
    await t.provider.healthCheck('p');
    expect(t.breaker.pausedFor(0)).toBe(0);
  });
});

describe('limite de tamanho da resposta', () => {
  it('rejeita corpo com content-length acima do teto', async () => {
    const { provider } = setup([{ status: 200, body: [], headers: { 'content-length': '2000000' } }]);
    await expect(provider.listTeams()).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('corta o stream quando o corpo passa do teto sem content-length', async () => {
    // Stream infinito de bytes, sem content-length: só o corte por tamanho pode interromper.
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(64 * 1024).fill(120));
      },
    });
    const fetchImpl = vi.fn(async () => new Response(stream, { status: 200 })) as unknown as typeof fetch;
    const provider = createVictorOpsProvider({
      baseUrl: 'https://api.victorops.com/',
      apiId: 'ID',
      apiKey: 'KEY',
      fetchImpl,
      breaker: createBreaker(),
      lookup: async () => [{ address: '203.0.113.10', family: 4 }],
    });
    await expect(provider.listTeams()).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('defesa de SSRF (resolução de DNS)', () => {
  it('bloqueia host que resolve para IP interno (metadata)', async () => {
    const { provider } = setup([{ status: 200, body: [] }], {
      lookup: async () => [{ address: '169.254.169.254', family: 4 }],
    });
    await expect(provider.listTeams()).rejects.toMatchObject({ code: 'invalid' });
  });

  it('bloqueia quando qualquer registro resolve para faixa privada', async () => {
    const { provider, calls } = setup([{ status: 200, body: [] }], {
      lookup: async () => [
        { address: '203.0.113.10', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ],
    });
    await expect(provider.listTeams()).rejects.toMatchObject({ code: 'invalid' });
    expect(calls).toHaveLength(0); // nem chega a chamar o fetch
  });

  it('permite host público', async () => {
    const { provider } = setup([{ status: 200, body: [] }]);
    await expect(provider.listTeams()).resolves.toEqual([]);
  });
});

describe('contadores', () => {
  it('conta chamadas, retries, 429, 5xx e erros de rede', async () => {
    const t = setup([{ status: 429 }, { status: 503 }, new Error('x'), { status: 200, body: {} }], { random: () => 0 });
    // 4 respostas: retry em 429 (1s), 503 (3s) e rede -> sem mais tentativas; usa 2 chamadas separadas
    await expect(t.provider.healthCheck('p')).rejects.toBeInstanceOf(ProviderError);
    expect(t.provider.stats?.()).toMatchObject({ calls: 3, retries: 2, rateLimited: 1, serverErrors: 1, networkErrors: 1 });
  });
});

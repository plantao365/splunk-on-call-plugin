import { describe, expect, it, vi } from 'vitest';
import { createVictorOpsProvider } from './victorops.js';
import { ProviderError } from './types.js';

type Reply = { status: number; body?: unknown };

function setup(replies: Reply[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const queue = [...replies];
  let clock = 0;
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    const reply = queue.shift();
    if (!reply) throw new Error('sem resposta configurada');
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status });
  }) as unknown as typeof fetch;
  const provider = createVictorOpsProvider({
    baseUrl: 'https://api.victorops.com',
    apiId: 'ID',
    apiKey: 'KEY',
    fetchImpl,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
  });
  const body = (i: number) => JSON.parse(String(calls[i]!.init.body));
  return { provider, calls, body };
}

describe('usuários e membros do time', () => {
  it('acha o usuário pelo e-mail incluindo convite pendente', async () => {
    const { provider, calls } = setup([
      { status: 200, body: { users: [[{ username: 'ana', email: 'Ana@x.com', verified: false }]] } },
    ]);
    expect(await provider.findUserByEmail('ana@x.com')).toEqual({ username: 'ana', verified: false });
    expect(calls[0]!.url).toContain('requireVerified=false');
  });

  it('sem usuário com o e-mail devolve null', async () => {
    const { provider } = setup([{ status: 200, body: { users: [{ username: 'outro', email: 'o@x.com' }] } }]);
    expect(await provider.findUserByEmail('ana@x.com')).toBeNull();
  });

  it('convida com POST /user e traduz conflito e limite de usuários', async () => {
    const ok = setup([{ status: 200, body: {} }]);
    await ok.provider.inviteUser({ firstName: 'Ana', lastName: 'Lima', username: 'ana', email: 'ana@x.com' });
    expect(ok.calls[0]!.url).toBe('https://api.victorops.com/api-public/v1/user');
    expect(ok.body(0)).toEqual({ firstName: 'Ana', lastName: 'Lima', username: 'ana', email: 'ana@x.com' });

    const conflict = setup([{ status: 409 }]);
    await expect(
      conflict.provider.inviteUser({ firstName: 'A', lastName: 'B', username: 'ana', email: 'a@x.com' }),
    ).rejects.toThrow(/já existe um usuário/);
    const full = setup([{ status: 422 }]);
    await expect(
      full.provider.inviteUser({ firstName: 'A', lastName: 'B', username: 'ana', email: 'a@x.com' }),
    ).rejects.toBeInstanceOf(ProviderError);
  });

  it('lista e adiciona membros do time', async () => {
    const { provider, calls, body } = setup([
      { status: 200, body: { members: [{ username: 'ana', verified: true, firstName: 'Ana', lastName: 'Souza' }, { firstName: 'sem username' }] } },
      { status: 200, body: {} },
    ]);
    expect(await provider.listTeamMembers('team-a')).toEqual([{ username: 'ana', verified: true, name: 'Ana Souza' }]);
    await provider.addTeamMember('team-a', 'bia');
    expect(calls[1]!.url).toBe('https://api.victorops.com/api-public/v1/team/team-a/members');
    expect(body(1)).toEqual({ username: 'bia' });
  });
});

describe('rotations e routing key', () => {
  it('cria a rotation com máscara de dias/horário e lê o slug na listagem', async () => {
    const { provider, calls, body } = setup([
      { status: 200, body: { id: 7 } },
      { status: 200, body: { rotationGroups: [{ slug: 'rtg-1', label: 'Plantão365 - Infra' }] } },
    ]);
    const slug = await provider.createRotation({
      teamSlug: 'team-a',
      label: 'Plantão365 - Infra',
      shifts: [
        {
          label: 'Dias de semana',
          timezone: 'America/Sao_Paulo',
          start: 1_700_000_000_000,
          duration: 7,
          days: ['m', 'f'],
          startTime: { hour: 18, minute: 0 },
          endTime: { hour: 8, minute: 0 },
          usernames: ['base'],
        },
      ],
    });
    expect(slug).toBe('rtg-1');
    expect(calls[0]!.url).toBe('https://api.victorops.com/api-public/v1/teams/team-a/rotations');
    const shift = body(0).shifts[0];
    expect(shift).toMatchObject({ shifttype: 'std', duration: 7, usernames: ['base'] });
    expect(shift.mask.day).toEqual({ su: false, m: true, t: false, w: false, th: false, f: true, sa: false });
    expect(shift.mask.time).toEqual([{ start: { hour: 18, minute: 0 }, end: { hour: 8, minute: 0 } }]);
  });

  it('lista rotations com id e contagem de turnos e apaga pelo id', async () => {
    const { provider, calls } = setup([
      { status: 200, body: { rotationGroups: [{ id: 4, slug: 'rtg-1', label: 'A', shifts: [] }, { slug: 'rtg-2', label: 'B' }] } },
      { status: 200, body: {} },
      { status: 404, body: {} },
    ]);
    expect(await provider.listRotations('team-a')).toEqual([
      { slug: 'rtg-1', label: 'A', id: 4, shiftCount: 0 },
      { slug: 'rtg-2', label: 'B' },
    ]);
    await provider.deleteRotation('team-a', { slug: 'rtg-1', id: 4 });
    expect(calls[1]!.url).toBe('https://api.victorops.com/api-public/v1/teams/team-a/rotations/4');
    expect(calls[1]!.init.method).toBe('DELETE');
    await expect(provider.deleteRotation('team-a', { slug: 'rtg-2' })).resolves.toBeUndefined();
  });

  it('POST sem turnos na resposta: confere pela listagem, apaga pelo groupId e falha se faltarem turnos', async () => {
    const { provider, calls } = setup([
      { status: 200, body: { groupId: 55 } },
      { status: 200, body: { rotationGroups: [{ groupId: 55, slug: 'rtg-9', label: 'x', shifts: [{}] }] } },
      { status: 200, body: {} },
    ]);
    const shift = { label: 'Noite', timezone: 'America/Sao_Paulo', start: 1_700_000_000_000, duration: 7, days: ['m' as const], startTime: { hour: 18, minute: 0 }, endTime: { hour: 8, minute: 0 }, usernames: ['base'] };
    await expect(provider.createRotation({ teamSlug: 'team-a', label: 'x', shifts: [shift, shift, shift, shift] })).rejects.toThrow(
      /1 de 4 criados/,
    );
    expect(calls[2]!.url).toBe('https://api.victorops.com/api-public/v1/teams/team-a/rotations/55');
    expect(calls[2]!.init.method).toBe('DELETE');
  });

  it('lê o id numérico do grupo em groupId (formato real do Splunk) e apaga por ele', async () => {
    const { provider, calls } = setup([
      { status: 200, body: { rotationGroups: [{ groupId: 167883, slug: 'rtg-1', label: 'A', shifts: [{}] }] } },
      { status: 200, body: {} },
    ]);
    const [group] = await provider.listRotations('team-a');
    expect(group).toEqual({ slug: 'rtg-1', label: 'A', id: 167883, shiftCount: 1 });
    await provider.deleteRotation('team-a', group!);
    expect(calls[1]!.url).toBe('https://api.victorops.com/api-public/v1/teams/team-a/rotations/167883');
  });

  it('desfaz e falha se o Splunk descartar turnos da rotation', async () => {
    const { provider, calls } = setup([
      { status: 200, body: { id: 9, label: 'x', shifts: [] } },
      { status: 200, body: {} },
    ]);
    await expect(
      provider.createRotation({
        teamSlug: 'team-a',
        label: 'x',
        shifts: [
          { label: 'Noite', timezone: 'America/Sao_Paulo', start: 1_700_000_000_000, duration: 7, days: ['m'], startTime: { hour: 18, minute: 0 }, endTime: { hour: 8, minute: 0 }, usernames: ['base'] },
        ],
      }),
    ).rejects.toThrow(/descartou turnos/);
    expect(calls[1]!.url).toBe('https://api.victorops.com/api-public/v1/teams/team-a/rotations/9');
    expect(calls[1]!.init.method).toBe('DELETE');
  });

  it('falha se o Splunk não listar a rotation criada', async () => {
    const { provider } = setup([
      { status: 200, body: {} },
      { status: 200, body: { rotationGroups: [] } },
    ]);
    await expect(
      provider.createRotation({ teamSlug: 't', label: 'x', shifts: [] }),
    ).rejects.toThrow(/slug da rotação/);
  });

  it('cria a routing key apontando para a policy', async () => {
    const { provider, calls, body } = setup([{ status: 200, body: {} }]);
    await provider.createRoutingKey('plantao', 'pol-abc');
    expect(calls[0]!.url).toBe('https://api.victorops.com/api-public/v1/org/routing-keys');
    expect(body(0)).toEqual({ routingKey: 'plantao', targets: ['pol-abc'] });
  });

  it('policy com passo de rotation vai no formato rotation_group', async () => {
    const { provider, body } = setup([{ status: 200, body: { slug: 'pol-x' } }]);
    await provider.createPolicy({
      name: 'P',
      teamSlug: 'team-a',
      steps: [{ timeoutMinutes: 0, usernames: ['base'], rotationSlug: 'rtg-1' }],
    });
    expect(body(0).steps[0].entries).toEqual([{ executionType: 'rotation_group', rotationGroup: { slug: 'rtg-1' } }]);
  });
});

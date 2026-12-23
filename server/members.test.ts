import type { PluginSql } from '@plantao365/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import { testCipher } from './test-cipher.js';
import { inviteMember, listMemberLinks, splitName, usernameFromEmail, type IntegrationDeps } from './members.js';
import { extraProviderFakes } from './provider/testing.js';
import { ProviderError, type OnCallProvider } from './provider/types.js';
import { applyRotation, buildShifts, linkRoutingKey } from './rotation.js';
import { loadCoverage } from './coverage.js';
import { useFakeCore } from './test-core.js';

const cipher = testCipher();

function setup(configOver: Record<string, unknown> = {}, providerOver: Partial<OnCallProvider> = {}) {
  const writes: string[] = [];
  const shiftRows: { types: unknown[]; days: unknown[] } = { types: [], days: [] };
  const row = {
    team_id: 't1',
    enabled: true,
    handoff_offset_minutes: 0,
    api_url: 'https://api.victorops.com',
    api_id_enc: cipher.encrypt('id', { teamId: 't1', field: 'api_id' }),
    api_key_enc: cipher.encrypt('key', { teamId: 't1', field: 'api_key' }),
    routing_key_enc: cipher.encrypt('rk', { teamId: 't1', field: 'routing_key' }),
    escalation_policy: 'pol-abc',
    base_username: 'base',
    fallback_user_ids: [],
    fallback_delay_minutes: 5,
    splunk_team_slug: 'team-a',
    updated_at: new Date(),
    ...configOver,
  };
  const onRotation = vi.fn(async () => [
    { id: 'u1', name: 'Ana Lima', email: 'ana@x.com' },
    { id: 'u2', name: 'Bruno', email: 'bruno@x.com' },
    { id: 'u3', name: 'Carla Dias', email: 'carla@x.com' },
  ]);
  useFakeCore({ onRotation, teamName: async () => 'Infra' });
  const locks = new Set<unknown>();
  const tx = ((strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join('?');
    if (sql.includes('integration_locks')) {
      const scope = params[1];
      if (sql.includes('delete from')) locks.delete(scope);
      if (!sql.includes('returning')) return Promise.resolve([]);
      if (locks.has(scope)) return Promise.resolve([]);
      locks.add(scope);
      return Promise.resolve([{ team_id: 't1' }]);
    }
    if (sql.includes('from team_config')) return Promise.resolve([row]);
    if (sql.includes('from shift_settings') || sql.includes('from shift_weekday_times')) return Promise.resolve(shiftRows[sql.includes('shift_settings') ? 'types' : 'days']);
    writes.push(sql);
    return Promise.resolve([]);
  }) as unknown as PluginSql;
  const provider: OnCallProvider = {
    ...({} as OnCallProvider),
    ...extraProviderFakes(),
    ...providerOver,
  };
  const deps: IntegrationDeps = {
    withSchema: (fn) => Promise.resolve(fn(tx)),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    cipher,
    createProvider: () => provider,
  };
  return { deps, provider, writes, shiftRows, tx, onRotation };
}

describe('helpers', () => {
  it('username a partir do e-mail e nome em primeiro/último', () => {
    expect(usernameFromEmail('Ana.Lima+x@empresa.com')).toBe('ana.limax');
    expect(usernameFromEmail('a@x.com')).toBe('ap365');
    expect(splitName('Ana Maria Lima')).toEqual({ firstName: 'Ana', lastName: 'Maria Lima' });
    expect(splitName('Bruno')).toEqual({ firstName: 'Bruno', lastName: 'Bruno' });
  });
});

describe('listMemberLinks', () => {
  it('classifica vinculado, fora do time, pendente e não encontrado', async () => {
    const { deps } = setup(
      {},
      {
        listTeamMembers: vi.fn(async () => [{ username: 'ana', verified: true }]),
        findUserByEmail: vi.fn(async (email: string) =>
          email.startsWith('ana') ? { username: 'ana', verified: true }
          : email.startsWith('bruno') ? { username: 'bruno', verified: true }
          : null,
        ),
      },
    );
    const result = await listMemberLinks(deps, 't1');
    expect(result.ok && result.members.map((m) => m.status)).toEqual(['linked', 'not_in_team', 'missing']);
  });

  it('convite não aceito aparece como pendente', async () => {
    const { deps } = setup({}, { findUserByEmail: vi.fn(async () => ({ username: 'x', verified: false })) });
    const result = await listMemberLinks(deps, 't1');
    expect(result.ok && result.members.every((m) => m.status === 'pending')).toBe(true);
  });

  it('só lista quem recebe chamada: o rodízio do dia vem do core (data local de São Paulo)', async () => {
    const { deps, onRotation } = setup();
    await listMemberLinks(deps, 't1');
    expect(onRotation).toHaveBeenCalledWith('t1', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
  });

  it('sem time do Splunk escolhido, pede a escolha', async () => {
    const { deps } = setup({ splunk_team_slug: '' });
    expect(await listMemberLinks(deps, 't1')).toMatchObject({ ok: false, error: 'team_required' });
  });
});

describe('cache de usuários', () => {
  it('usuário verificado achado por e-mail não é consultado de novo', async () => {
    const t = setup();
    t.deps.userCache = new Map();
    await listMemberLinks(t.deps, 't1');
    expect(t.provider.findUserByEmail).toHaveBeenCalledTimes(3);
    await listMemberLinks(t.deps, 't1');
    expect(t.provider.findUserByEmail).toHaveBeenCalledTimes(3);
  });

  it('não guarda convite pendente nem usuário inexistente', async () => {
    const t = setup({}, { findUserByEmail: vi.fn(async () => null) });
    t.deps.userCache = new Map();
    await listMemberLinks(t.deps, 't1');
    await listMemberLinks(t.deps, 't1');
    expect(t.provider.findUserByEmail).toHaveBeenCalledTimes(6);
  });
});

describe('inviteMember', () => {
  it('sem conta: convida e adiciona ao time', async () => {
    const t = setup({}, { findUserByEmail: vi.fn(async () => null) });
    const result = await inviteMember(t.deps, 't1', 'u3');
    expect(result).toEqual({ ok: true, username: 'carla', invited: true, addedToTeam: true });
    expect(t.provider.inviteUser).toHaveBeenCalledWith({
      firstName: 'Carla',
      lastName: 'Dias',
      username: 'carla',
      email: 'carla@x.com',
    });
    expect(t.provider.addTeamMember).toHaveBeenCalledWith('team-a', 'carla');
  });

  it('com conta fora do time: só adiciona, sem novo convite', async () => {
    const t = setup();
    const result = await inviteMember(t.deps, 't1', 'u2');
    expect(result).toMatchObject({ ok: true, invited: false, addedToTeam: true });
    expect(t.provider.inviteUser).not.toHaveBeenCalled();
  });

  it('já no time: não chama o Splunk para escrever', async () => {
    const t = setup({}, { listTeamMembers: vi.fn(async () => [{ username: 'bruno', verified: true }]) });
    expect(await inviteMember(t.deps, 't1', 'u2')).toMatchObject({ ok: true, addedToTeam: false });
    expect(t.provider.addTeamMember).not.toHaveBeenCalled();
  });

  it('username já usado por outra pessoa: tenta com sufixo numérico', async () => {
    const inviteUser = vi
      .fn()
      .mockRejectedValueOnce(new ProviderError('invalid', 'existe', 409))
      .mockResolvedValueOnce(undefined);
    const t = setup({}, { findUserByEmail: vi.fn(async () => null), inviteUser });
    expect(await inviteMember(t.deps, 't1', 'u3')).toMatchObject({ ok: true, username: 'carla2', invited: true });
    expect(inviteUser).toHaveBeenLastCalledWith(expect.objectContaining({ username: 'carla2' }));
  });

  it('todos os usernames ocupados: mensagem clara, sem 502', async () => {
    const inviteUser = vi.fn(async () => {
      throw new ProviderError('invalid', 'existe', 409);
    });
    const t = setup({}, { findUserByEmail: vi.fn(async () => null), inviteUser });
    const result = await inviteMember(t.deps, 't1', 'u3');
    expect(result).toMatchObject({ ok: false, status: 422, error: 'username_taken' });
    expect(inviteUser).toHaveBeenCalledTimes(4);
  });

  it('membro desconhecido e erro do Splunk viram falha tratada', async () => {
    const t = setup({}, { findUserByEmail: vi.fn(async () => null), inviteUser: vi.fn(async () => { throw new ProviderError('invalid', 'limite', 422); }) });
    expect(await inviteMember(t.deps, 't1', 'nao-existe')).toMatchObject({ ok: false, error: 'member_not_found' });
    expect(await inviteMember(t.deps, 't1', 'u3')).toMatchObject({ ok: false, status: 422, error: 'splunk_invalid' });
  });
});

describe('rotation', () => {
  const NOW = new Date('2026-12-02T15:00:00Z');

  it('monta turnos de semana e fim de semana com o usuário base, dividindo o que cruza a meia-noite', async () => {
    const t = setup();
    const shifts = buildShifts(await loadCoverage(t.tx, 't1'), 'base', NOW);
    expect(shifts.map((s) => s.label)).toEqual([
      'Seg, Ter, Qua, Qui, Sex',
      'Seg, Ter, Qua, Qui, Sex (madrugada)',
      'Sáb, Dom',
      'Sáb, Dom (madrugada)',
    ]);
    expect(shifts[0]).toMatchObject({ days: ['m', 't', 'w', 'th', 'f'], startTime: { hour: 18, minute: 0 }, endTime: { hour: 0, minute: 0 }, usernames: ['base'] });
    expect(shifts[1]).toMatchObject({ days: ['t', 'w', 'th', 'f', 'sa'], startTime: { hour: 0, minute: 0 }, endTime: { hour: 8, minute: 0 }, usernames: ['base'] });
    expect(shifts[2]).toMatchObject({ days: ['sa', 'su'], startTime: { hour: 8, minute: 0 }, endTime: { hour: 0, minute: 0 } });
    expect(shifts[3]).toMatchObject({ days: ['su', 'm'], startTime: { hour: 0, minute: 0 }, endTime: { hour: 7, minute: 59 } });
    expect(shifts[0]!.start).toBe(Date.UTC(2026, 11, 2, 3, 0, 0));
  });

  it('janela dentro do mesmo dia ou com fim 00:00 não é dividida', async () => {
    const t = setup();
    t.shiftRows.types = [{ day_type: 'weekday', start_hour: 8, end_hour: 18 }, { day_type: 'weekend', start_hour: 18, end_hour: 0 }];
    const shifts = buildShifts(await loadCoverage(t.tx, 't1'), 'base', NOW);
    expect(shifts.map((s) => [s.label, s.startTime.hour, s.endTime.hour])).toEqual([
      ['Seg, Ter, Qua, Qui, Sex', 8, 18],
      ['Sáb, Dom', 18, 0],
    ]);
  });

  it('usa o horário cadastrado na escala, inclusive por dia da semana', async () => {
    const t = setup();
    t.shiftRows.types = [{ day_type: 'weekday', start_hour: 19, end_hour: 7 }];
    t.shiftRows.days = [{ weekday: 5, start_hour: 17, end_hour: 8 }];
    const shifts = buildShifts(await loadCoverage(t.tx, 't1'), 'base', NOW);
    expect(shifts.filter((s) => !s.label.endsWith('(madrugada)')).map((s) => [s.label, s.startTime.hour])).toEqual([
      ['Seg, Ter, Qua, Qui', 19],
      ['Sex', 17],
      ['Sáb, Dom', 8],
    ]);
    expect(shifts.find((s) => s.label === 'Sex (madrugada)')).toMatchObject({ days: ['sa'], endTime: { hour: 8 } });
  });

  it('cria uma vez e guarda o slug; se já existir pelo nome, só reaproveita', async () => {
    const t = setup();
    expect(await applyRotation(t.deps, 't1', NOW)).toEqual({ ok: true, slug: 'rtg-novo', created: true, outdated: false });
    expect(t.provider.createRotation).toHaveBeenCalledWith(expect.objectContaining({ teamSlug: 'team-a', label: 'Plantão365 - Infra' }));
    expect(t.writes.some((w) => w.includes('set rotation_slug'))).toBe(true);

    const again = setup({}, { listRotations: vi.fn(async () => [{ slug: 'rtg-1', label: 'Plantão365 - Infra' }]) });
    expect(await applyRotation(again.deps, 't1', NOW)).toEqual({ ok: true, slug: 'rtg-1', created: false, outdated: false });
    expect(again.provider.createRotation).not.toHaveBeenCalled();
  });

  it('rotação com as pessoas: cria sem esbarrar na própria trava', async () => {
    const t = setup({ people_rotation: true });
    expect(await applyRotation(t.deps, 't1', NOW)).toMatchObject({ ok: true, slug: 'rtg-novo', created: true });
  });

  it('rotation existente sem turnos: apaga e recria (idempotente)', async () => {
    const listRotations = vi
      .fn()
      .mockResolvedValueOnce([{ slug: 'rtg-vazia', label: 'Plantão365 - Infra', id: 5, shiftCount: 0 }])
      .mockResolvedValue([{ slug: 'rtg-novo', label: 'Plantão365 - Infra', shiftCount: 2 }]);
    const t = setup({ rotation_slug: 'rtg-vazia' }, { listRotations });
    expect(await applyRotation(t.deps, 't1', NOW)).toEqual({ ok: true, slug: 'rtg-novo', created: true, outdated: false, recreated: true });
    expect(t.provider.deleteRotation).toHaveBeenCalledWith('team-a', expect.objectContaining({ slug: 'rtg-vazia', id: 5 }));
    expect(t.provider.createRotation).toHaveBeenCalledTimes(1);
  });

  it('rotation existente com turnos (ou contagem desconhecida): não apaga', async () => {
    for (const shiftCount of [3, undefined]) {
      const t = setup({}, { listRotations: vi.fn(async () => [{ slug: 'rtg-1', label: 'Plantão365 - Infra', ...(shiftCount === undefined ? {} : { shiftCount }) }]) });
      expect(await applyRotation(t.deps, 't1', NOW)).toMatchObject({ ok: true, slug: 'rtg-1', created: false });
      expect(t.provider.deleteRotation).not.toHaveBeenCalled();
    }
  });

  const OUTDATED = {
    windows: [{ days: ['m', 't', 'w', 'th', 'f'], start: '19:00', end: '08:00' }],
    baseUsername: 'base',
  };
  const STEP = (slug: string) => ({ timeoutMinutes: 5, entries: [{ type: 'rotation_group', username: null, rotationSlug: slug }] });

  it('horários mudaram depois da criação: cria a rotação nova, religa a policy e apaga a antiga', async () => {
    const t = setup(
      { rotation_slug: 'rtg-1', rotation_applied: OUTDATED },
      {
        listRotations: vi.fn(async () => [{ slug: 'rtg-1', label: 'Plantão365 - Infra', id: 7 }]),
        getPolicy: vi.fn(async () => ({ slug: 'pol-abc', steps: [STEP('rtg-1')] })),
        updatePolicySteps: vi.fn(async () => undefined),
      },
    );
    expect(await applyRotation(t.deps, 't1', NOW)).toEqual({ ok: true, slug: 'rtg-novo', created: true, outdated: false, recreated: true });
    expect(t.provider.updatePolicySteps).toHaveBeenCalledWith('pol-abc', [{ timeoutMinutes: 5, usernames: [], rotationSlug: 'rtg-novo' }]);
    expect(t.provider.deleteRotation).toHaveBeenCalledWith('team-a', expect.objectContaining({ slug: 'rtg-1', id: 7 }));
    expect(t.writes.some((w) => w.includes('rotation_applied'))).toBe(true);
  });

  it('policy que não aponta para a rotação antiga: desfaz a nova, mantém a antiga e falha', async () => {
    const t = setup(
      { rotation_slug: 'rtg-1', rotation_applied: OUTDATED },
      {
        listRotations: vi.fn(async () => [
          { slug: 'rtg-1', label: 'Plantão365 - Infra', id: 7 },
          { slug: 'rtg-novo', label: 'Plantão365 - Infra (2026-12-02 12:00)', id: 8 },
        ]),
        getPolicy: vi.fn(async () => ({ slug: 'pol-abc', steps: [STEP('outra')] })),
      },
    );
    expect(await applyRotation(t.deps, 't1', NOW)).toMatchObject({ ok: false });
    expect(t.provider.deleteRotation).toHaveBeenCalledTimes(1);
    expect(t.provider.deleteRotation).toHaveBeenCalledWith('team-a', expect.objectContaining({ slug: 'rtg-novo' }));
  });

  it('exige usuário base', async () => {
    expect(await applyRotation(setup({ base_username: '' }).deps, 't1', NOW)).toMatchObject({ ok: false, error: 'config_incomplete' });
  });
});

describe('linkRoutingKey', () => {
  it('liga a chave salva à policy e traduz recusa do Splunk', async () => {
    const t = setup();
    expect(await linkRoutingKey(t.deps, 't1')).toEqual({ ok: true });
    expect(t.provider.createRoutingKey).toHaveBeenCalledWith('rk', 'pol-abc');

    const refused = setup({}, { createRoutingKey: vi.fn(async () => { throw new ProviderError('invalid', 'x', 400); }) });
    expect(await linkRoutingKey(refused.deps, 't1')).toMatchObject({ ok: false, error: 'routing_key_rejected' });
    expect(await linkRoutingKey(setup({ routing_key_enc: null }).deps, 't1')).toMatchObject({ ok: false, error: 'routing_key_missing' });
    expect(await linkRoutingKey(setup({ escalation_policy: '' }).deps, 't1')).toMatchObject({ ok: false, error: 'config_incomplete' });
  });
});

describe('reprocessamento idempotente', () => {
  it('convite repetido (409 porque o Splunk já criou): adota o usuário, sem username com sufixo', async () => {
    const findUserByEmail = vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ username: 'carla', verified: false });
    const inviteUser = vi.fn(async () => { throw new ProviderError('invalid', 'já existe', 409); });
    const t = setup({}, { findUserByEmail, inviteUser });
    expect(await inviteMember(t.deps, 't1', 'u3')).toEqual({ ok: true, username: 'carla', invited: false, addedToTeam: true });
    expect(inviteUser).toHaveBeenCalledTimes(1);
  });

  it('rotation: timeout ambíguo na criação, mas ela apareceu no Splunk: adota o slug', async () => {
    const listRotations = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([{ slug: 'rtg-9', label: 'Plantão365 - Infra' }]);
    const createRotation = vi.fn(async () => { throw new ProviderError('unavailable', 'timeout', 500); });
    const t = setup({}, { listRotations, createRotation });
    expect(await applyRotation(t.deps, 't1', new Date('2026-12-02T15:00:00Z'))).toMatchObject({ ok: true, slug: 'rtg-9', created: true });
  });

  it('rotation: falha ambígua e nada no Splunk: o erro continua', async () => {
    const createRotation = vi.fn(async () => { throw new ProviderError('unavailable', 'timeout', 500); });
    const t = setup({}, { createRotation });
    expect(await applyRotation(t.deps, 't1', new Date('2026-12-02T15:00:00Z'))).toMatchObject({ ok: false, status: 502, error: 'splunk_unavailable' });
  });

  it('routing key já ligada à policy: sucesso sem criar nem atualizar', async () => {
    const same = setup({}, { listRoutingKeys: vi.fn(async () => [{ routingKey: 'RK', policySlugs: ['pol-abc'] }]) });
    expect(await linkRoutingKey(same.deps, 't1')).toEqual({ ok: true });
    expect(await linkRoutingKey(same.deps, 't1')).toEqual({ ok: true });
    expect(same.provider.createRoutingKey).not.toHaveBeenCalled();
    expect(same.provider.updateRoutingKey).not.toHaveBeenCalled();
  });

  it('routing key ligada a outra policy: atualiza acrescentando a policy e preservando os targets', async () => {
    const other = setup({}, {
      listRoutingKeys: vi.fn(async () => [{ routingKey: 'RK', policySlugs: ['pol-outra'], isMultiResponder: true }]),
    });
    expect(await linkRoutingKey(other.deps, 't1')).toEqual({ ok: true });
    expect(other.provider.updateRoutingKey).toHaveBeenCalledWith('RK', ['pol-outra', 'pol-abc'], true);
    expect(other.provider.createRoutingKey).not.toHaveBeenCalled();
  });

  it('routing key criada em paralelo: a criação colide, relista e atualiza sem erro', async () => {
    const listRoutingKeys = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ routingKey: 'rk', policySlugs: ['pol-outra'] }]);
    const createRoutingKey = vi.fn(async () => { throw new ProviderError('invalid', 'x', 400); });
    const t = setup({}, { listRoutingKeys, createRoutingKey });
    expect(await linkRoutingKey(t.deps, 't1')).toEqual({ ok: true });
    expect(t.provider.updateRoutingKey).toHaveBeenCalledWith('rk', ['pol-outra', 'pol-abc'], undefined);
  });

  it('update recusado pelo Splunk (ex.: chave padrão): routing_key_rejected', async () => {
    const t = setup({}, {
      listRoutingKeys: vi.fn(async () => [{ routingKey: 'rk', policySlugs: ['pol-outra'] }]),
      updateRoutingKey: vi.fn(async () => { throw new ProviderError('invalid', 'x', 400); }),
    });
    expect(await linkRoutingKey(t.deps, 't1')).toMatchObject({ ok: false, status: 422, error: 'routing_key_rejected' });
  });
});

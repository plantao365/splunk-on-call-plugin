// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { registerWebSdk, type PermissionRequirement } from '@plantao365/web-sdk';
import { ConfigForm } from './ConfigForm';
import { MembersPage } from './MembersPage';
import { ReminderForm } from './ReminderForm';
import { RemindersList } from './RemindersList';
import { SentRemindersPage } from './SentRemindersPage';
import { PERMISSION, type SplunkConfig } from './types';

const API = '/api/extensions/splunk-on-call';

const CONFIG: SplunkConfig = {
  enabled: true,
  handoffOffsetMinutes: 0,
  horizonDays: 14,
  batchDays: 30,
  refreshEnabled: true,
  refreshIntervalMinutes: 360,
  retryEnabled: true,
  retryIntervalMinutes: 60,
  skippedRetryMinutes: 360,
  apiUrl: 'https://api.victorops.com',
  escalationPolicy: 'pol-abc',
  baseUsername: 'base',
  fallbackUserIds: [],
  fallbackDelayMinutes: 5,
  fallbackOnDutyStrategy: 'next_fallback',
  fallbackManagerId: null,
  splunkTeamSlug: 'team-a',
  splunkTeamName: 'Time A',
  rotationSlug: '',
  rotationOutdated: false,
  coverageReleased: false,
  peopleRotation: false,
  unifiedPolicy: false,
  rotation: [
    { days: ['m', 't', 'w', 'th', 'f'], label: 'Seg, Ter, Qua, Qui, Sex', start: '18:00', end: '08:00' },
    { days: ['sa', 'su'], label: 'Sáb, Dom', start: '08:00', end: '07:59' },
  ],
  reminders: [],
  secrets: {
    apiId: { set: true, hint: '••••1' },
    apiKey: { set: true, hint: '••••2' },
    routingKey: { set: true, hint: '••••3' },
  },
  routingKeyLinked: true,
  businessHours: { enabled: false, policySlug: '', appliedMode: null, currentMode: 'business' },
  updatedAt: null,
};

function setupHost(routes: Record<string, unknown>) {
  const calls: [string, string, unknown?][] = [];
  const reply = <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    calls.push([method, path, body]);
    const key = `${method} ${path}`;
    const value = key in routes ? routes[key] : key === `GET ${API}/members` ? { members: [] } : {};
    return value instanceof Error ? Promise.reject(value) : Promise.resolve(value as T);
  };
  registerWebSdk({
    api: {
      get: (path) => reply('GET', path),
      post: (path, body) => reply('POST', path, body),
      put: (path, body) => reply('PUT', path, body),
      patch: (path, body) => reply('PATCH', path, body),
      delete: (path) => reply('DELETE', path),
    },
    toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
    useActiveTeam: () => ({ id: 't1', name: 'Infra' }),
    usePermissions: () => ({
      permissions: [PERMISSION.manageConfig],
      can: (r: PermissionRequirement) => [r].flat().includes(PERMISSION.manageConfig),
    }),
  });
  return { writes: () => calls.filter(([m]) => m !== 'GET'), calls };
}

const renderPage = (path: string, element: React.ReactElement) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/ext/splunk-on-call" element={<p>Status</p>} />
        <Route path={path.split('?')[0]} element={element} />
      </Routes>
    </MemoryRouter>,
  );

afterEach(cleanup);

describe('MembersPage', () => {
  const members = [
    { userId: 'm1', name: 'Ana', email: 'ana@x.com', status: 'linked', username: 'ana' },
    { userId: 'm2', name: 'Bruno', email: 'bruno@x.com', status: 'missing', username: null },
    { userId: 'm3', name: 'Carla', email: 'carla@x.com', status: 'pending', username: 'carla' },
  ];

  it('mostra o vínculo de cada membro e convida quem não existe no Splunk', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: CONFIG },
      [`GET ${API}/splunk/members`]: { members },
    });
    const user = userEvent.setup();
    renderPage('/ext/splunk-on-call/members', <MembersPage />);
    expect(await screen.findByText('Vinculado: ana')).toBeTruthy();
    const table = within(screen.getByRole('table', { name: 'Membros e vínculo com o Splunk' }));
    expect(table.getByText('Não encontrado')).toBeTruthy();
    expect(table.getByText('Convite pendente')).toBeTruthy();
    // Só quem falta no Splunk tem botão de convite.
    expect(screen.queryByRole('button', { name: 'Convidar Ana' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Convidar Bruno' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]![1]).toBe(`${API}/splunk/members/m2/invite`);
  });

  it('busca por nome e filtra por situação, com aviso quando nada bate', async () => {
    setupHost({
      [`GET ${API}/config`]: { available: true, config: CONFIG },
      [`GET ${API}/splunk/members`]: { members },
    });
    const user = userEvent.setup();
    renderPage('/ext/splunk-on-call/members', <MembersPage />);
    await screen.findByText('Vinculado: ana');
    await user.type(screen.getByRole('searchbox'), 'bruno');
    expect(screen.queryByText('Vinculado: ana')).toBeNull();
    expect(screen.getByText('bruno@x.com')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Situação no Splunk'), 'linked');
    expect(screen.getByText('Nenhum registro encontrado para os filtros aplicados.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    expect(screen.getByText('Vinculado: ana')).toBeTruthy();
  });

  it('sem time do Splunk escolhido leva para a etapa Time e política e não consulta os membros', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: { ...CONFIG, splunkTeamSlug: '' } },
    });
    renderPage('/ext/splunk-on-call/members', <MembersPage />);
    const link = await screen.findByRole('link', { name: 'Escolher o time' });
    expect(link.getAttribute('href')).toBe('/ext/splunk-on-call?tab=config&step=team');
    expect(host.calls.some(([, p]) => p.endsWith('/splunk/members'))).toBe(false);
  });

  it('erro do Splunk aparece na tela', async () => {
    setupHost({
      [`GET ${API}/config`]: { available: true, config: CONFIG },
      [`GET ${API}/splunk/members`]: new Error('Splunk recusou o API ID ou a API key.'),
    });
    renderPage('/ext/splunk-on-call/members', <MembersPage />);
    expect((await screen.findByRole('alert')).textContent).toContain('API ID');
  });
});

const renderRotation = () => renderPage('/ext/splunk-on-call/config?step=rot', <ConfigForm />);

describe('etapa Rotação', () => {
  it('mostra os horários vindos da escala, somente leitura, com link para editá-los', async () => {
    setupHost({ [`GET ${API}/config`]: { available: true, config: CONFIG } });
    renderRotation();
    const tags = await screen.findByRole('list', { name: 'Horários de cobertura' });
    expect(tags.textContent).toContain('Seg, Ter, Qua, Qui, Sex · 18:00 a 08:00');
    expect(tags.textContent).toContain('Sáb, Dom · 08:00 a 07:59');
    expect(screen.queryByLabelText('Início (dias de semana)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull();
    expect(screen.getByRole('link', { name: /Editar horário do plantão/ }).getAttribute('href')).toBe(
      '/schedule-admin?tab=times',
    );
  });

  it('a rotação é criada ao aplicar a política: sem seção nem botão de criar na etapa', async () => {
    setupHost({ [`GET ${API}/config`]: { available: true, config: CONFIG } });
    renderRotation();
    await screen.findByRole('list', { name: 'Horários de cobertura' });
    expect(screen.queryByRole('button', { name: /criar rotação|verificar rotação/i })).toBeNull();
    expect(screen.queryByText('Rotação no Splunk')).toBeNull();
  });

  it('a routing key não fica mais na etapa Rotação', async () => {
    setupHost({ [`GET ${API}/config`]: { available: true, config: CONFIG } });
    renderRotation();
    await screen.findByRole('list', { name: 'Horários de cobertura' });
    expect(screen.queryByLabelText('Routing key')).toBeNull();
  });

  it('menu: etapa sem time escolhido fica pendente', async () => {
    setupHost({ [`GET ${API}/config`]: { available: true, config: { ...CONFIG, splunkTeamSlug: '' } } });
    renderRotation();
    expect((await screen.findByRole('button', { name: /^Modo de chamada/ })).textContent).toContain('(pendente)');
  });

  it('avisa que a cobertura foi esvaziada por falta de plantão publicado', async () => {
    setupHost({ [`GET ${API}/config`]: { available: true, config: { ...CONFIG, coverageReleased: true } } });
    renderRotation();
    expect((await screen.findByRole('alert')).textContent).toContain('Sem plantão publicado');
  });

  it('avisa que a rotação do Splunk ficou desatualizada (sem atualização pela API)', async () => {
    setupHost({
      [`GET ${API}/config`]: {
        available: true,
        config: { ...CONFIG, rotationSlug: 'rtg-1', rotationOutdated: true },
      },
    });
    renderRotation();
    expect((await screen.findByRole('alert')).textContent).toContain('Teams > Rotations');
  });

  it('feriado e exceções são explicados como override, atrás do botão de ajuda', async () => {
    setupHost({ [`GET ${API}/config`]: { available: true, config: CONFIG } });
    const user = userEvent.setup();
    renderRotation();
    expect(screen.queryByText(/Feriados e exceções por data não cabem na rotação/)).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Por que feriados e exceções ficam fora da rotação' }));
    expect(screen.getByRole('dialog').textContent).toContain('Feriados e exceções por data não cabem na rotação');
    await user.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a prévia descreve quem toca em cada janela e muda com o modo escolhido', async () => {
    setupHost({ [`GET ${API}/config`]: { available: true, config: CONFIG } });
    const user = userEvent.setup();
    renderRotation();
    const weekdays = await screen.findByRole('img', { name: /^Seg, Ter, Qua, Qui, Sex:/ });
    expect(weekdays.getAttribute('aria-label')).toContain('Usuário base 08:00 a 18:00');
    await user.click(screen.getByRole('radio', { name: /Plantão e horário comercial/ }));
    expect(screen.getByRole('img', { name: /^Seg, Ter, Qua, Qui, Sex:/ }).getAttribute('aria-label')).toContain(
      'Time todo 08:00 a 18:00',
    );
    expect(screen.getByRole('img', { name: /^Sáb, Dom:/ }).getAttribute('aria-label')).toBe(
      'Sáb, Dom: Plantonista 00:00 a 24:00',
    );
  });
});

describe('etapa Rotação: modo de chamada', () => {
  it('escolher outro modo não grava antes do botão de avançar', async () => {
    const host = setupHost({ [`GET ${API}/config`]: { available: true, config: CONFIG } });
    const user = userEvent.setup();
    renderRotation();
    await screen.findByRole('radio', { name: /Só plantão/ });
    expect((screen.getByRole('radio', { name: /Só plantão/ }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('radio', { name: /Plantão e horário comercial/ }));
    expect(screen.getByRole('button', { name: 'Salvar e aplicar' })).toBeTruthy();
    expect(host.writes()).toEqual([]);
  });

  it('escolher não grava: só aplica depois de confirmar o efeito', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: CONFIG },
      [`PUT ${API}/business-hours`]: { enabled: true, policySlug: 'pol-comercial', mode: 'business' },
    });
    const user = userEvent.setup();
    renderRotation();
    await user.click(await screen.findByRole('radio', { name: /Plantão e horário comercial/ }));
    await user.click(screen.getByRole('button', { name: 'Salvar e aplicar' }));
    expect(host.writes()).toHaveLength(0);
    expect(screen.getByRole('dialog').textContent).toContain('a routing key vira sozinha na troca de horário');
    await user.click(screen.getByRole('button', { name: 'Aplicar' }));
    await screen.findByRole('button', { name: 'Aplicar no Splunk' });
    await user.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(await screen.findByText(/Horário comercial ligado \(pol-comercial\)\. Agora vale horário comercial \(time todo\)/)).toBeTruthy();
    expect(host.writes()).toEqual([['PUT', `${API}/business-hours`, { enabled: true }]]);
  });

  it('horário comercial ligado: mostra o plantão vigente e atualiza membros', async () => {
    const on = { enabled: true, policySlug: 'pol-comercial', appliedMode: 'oncall', currentMode: 'oncall' };
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: { ...CONFIG, businessHours: on } },
      [`PUT ${API}/business-hours`]: { enabled: true, policySlug: 'pol-comercial', mode: 'oncall' },
    });
    const user = userEvent.setup();
    renderRotation();
    expect(await screen.findByText(/Agora vale plantão \(plantonista e fallback\)/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Atualizar membros' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]).toEqual(['PUT', `${API}/business-hours`, { enabled: true }]);
  });

  it('do horário comercial para só plantão: desliga o horário comercial', async () => {
    const on = { enabled: true, policySlug: 'pol-comercial', appliedMode: 'business', currentMode: 'business' };
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: { ...CONFIG, businessHours: on } },
      [`PUT ${API}/business-hours`]: { enabled: false, policySlug: 'pol-comercial', mode: null },
    });
    const user = userEvent.setup();
    renderRotation();
    await user.click(await screen.findByRole('radio', { name: /Só plantão/ }));
    await user.click(screen.getByRole('button', { name: 'Salvar e aplicar' }));
    await user.click(screen.getByRole('button', { name: 'Aplicar' }));
    await screen.findByRole('button', { name: 'Aplicar no Splunk' });
    await user.click(screen.getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]).toEqual(['PUT', `${API}/business-hours`, { enabled: false }]);
    expect((await screen.findByText('Em uso')).closest('.splunk-mode')?.textContent).toContain('Só plantão');
    expect((screen.getByRole('radio', { name: /Só plantão/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('para policy única: liga e trava a rotação com as pessoas', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: CONFIG },
      [`PUT ${API}/unified-policy`]: { enabled: true },
    });
    const user = userEvent.setup();
    renderRotation();
    await user.click(await screen.findByRole('radio', { name: /Policy única/ }));
    await user.click(screen.getByRole('button', { name: 'Salvar e aplicar' }));
    await user.click(screen.getByRole('button', { name: 'Aplicar' }));
    await screen.findByRole('button', { name: 'Aplicar no Splunk' });
    await user.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(await screen.findByText('Obrigatória na policy única.')).toBeTruthy();
    expect(host.writes()).toEqual([['PUT', `${API}/unified-policy`, { enabled: true }]]);
    const people = screen.getByRole('switch', { name: /Mostrar as pessoas na rotação/ }) as HTMLInputElement;
    expect(people.checked).toBe(true);
    expect(people.disabled).toBe(true);
  });

  it('da policy única para horário comercial: desliga a policy única e liga o horário comercial', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: { ...CONFIG, unifiedPolicy: true, peopleRotation: true } },
      [`PUT ${API}/unified-policy`]: { enabled: false },
      [`PUT ${API}/business-hours`]: { enabled: true, policySlug: 'pol-comercial', mode: 'business' },
    });
    const user = userEvent.setup();
    renderRotation();
    await user.click(await screen.findByRole('radio', { name: /Plantão e horário comercial/ }));
    await user.click(screen.getByRole('button', { name: 'Salvar e aplicar' }));
    await user.click(screen.getByRole('button', { name: 'Aplicar' }));
    await screen.findByRole('button', { name: 'Aplicar no Splunk' });
    await user.click(screen.getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(2));
    expect(host.writes()).toEqual([
      ['PUT', `${API}/unified-policy`, { enabled: false }],
      ['PUT', `${API}/business-hours`, { enabled: true }],
    ]);
    expect(await screen.findByText(/Horário comercial ligado \(pol-comercial\)/)).toBeTruthy();
  });

  it('sem política ainda: o modo é escolhido aqui e aplicado na ativação', async () => {
    const host = setupHost({ [`GET ${API}/config`]: { available: true, config: { ...CONFIG, escalationPolicy: '', enabled: false } } });
    const user = userEvent.setup();
    renderRotation();
    expect(await screen.findByText(/aplicado quando a integração for ativada/)).toBeTruthy();
    expect((screen.getByRole('radio', { name: /Policy única/ }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Salvar e continuar' }));
    expect(await screen.findByRole('button', { name: 'Ativar integração' })).toBeTruthy();
    expect(host.writes()).toEqual([]);
  });
});

const renderTeamStep = () => renderPage('/ext/splunk-on-call/config?step=team', <ConfigForm />);

describe('etapa Time e pessoas: routing key', () => {
  const withPolicy = (routingKey: { set: boolean; hint: string | null }) => ({
    ...CONFIG,
    escalationPolicy: 'pol-1',
    secrets: { ...CONFIG.secrets, routingKey },
  });

  it('sem routing key: informa o nome e liga à política', async () => {
    const host = setupHost({ [`GET ${API}/config`]: { available: true, config: withPolicy({ set: false, hint: null }) } });
    const user = userEvent.setup();
    renderTeamStep();
    const button = (await screen.findByRole('button', { name: 'Ligar' })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('Não ligada')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: 'Routing key' }), 'plantao365');
    await user.click(screen.getByRole('button', { name: 'Ligar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]).toEqual(['POST', `${API}/routing-key`, { routingKey: 'plantao365' }]);
  });

  it('com routing key salva, "Religar" reenvia sem digitar', async () => {
    const host = setupHost({ [`GET ${API}/config`]: { available: true, config: withPolicy({ set: true, hint: '••••3333' }) } });
    const user = userEvent.setup();
    renderTeamStep();
    expect(await screen.findByText('Padrão do time, criada com a política')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Religar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]).toEqual(['POST', `${API}/routing-key`, {}]);
  });

  it('em Avançado dá para trocar por outra routing key', async () => {
    const host = setupHost({ [`GET ${API}/config`]: { available: true, config: withPolicy({ set: true, hint: '••••3333' }) } });
    const user = userEvent.setup();
    renderTeamStep();
    await user.type(await screen.findByLabelText('Usar outra routing key'), 'minha-chave');
    await user.click(screen.getByRole('button', { name: 'Trocar routing key' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]).toEqual(['POST', `${API}/routing-key`, { routingKey: 'minha-chave' }]);
  });

  it('sem política criada o campo não aparece', async () => {
    setupHost({ [`GET ${API}/config`]: { available: true, config: { ...CONFIG, escalationPolicy: '' } } });
    renderTeamStep();
    await screen.findByText('Time A');
    expect(screen.queryByLabelText('Routing key')).toBeNull();
  });
});

const RULES = [
  { kind: 'before', minutes: 60, assignee: true, fallback: true },
  { kind: 'end', minutes: 10, assignee: false, fallback: true },
] as const;

function renderForm(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/ext/splunk-on-call" element={<p>Aba Avisos</p>} />
        <Route path="/ext/splunk-on-call/reminders/new" element={<ReminderForm />} />
        <Route path="/ext/splunk-on-call/reminders/:key" element={<ReminderForm />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('RemindersList', () => {
  const noop = () => undefined;
  const renderList = (rules: unknown[]) =>
    render(
      <MemoryRouter>
        <RemindersList rules={rules as never} onChange={noop} />
      </MemoryRouter>,
    );

  it('sem avisos mostra o convite com a sugestão, que salva os 3 avisos', async () => {
    const host = setupHost({ [`GET ${API}/reminders/log`]: { entries: [] } });
    const user = userEvent.setup();
    renderList([]);
    expect(screen.getAllByRole('link', { name: 'Novo aviso' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Usar sugestão' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(
      (host.writes()[0]![2] as { rules: { kind: string; minutes: number }[] }).rules.map((r) => [r.kind, r.minutes]),
    ).toEqual([
      ['before', 1440],
      ['before', 60],
      ['start', 0],
    ]);
  });

  it('lista, busca e filtra por momento', async () => {
    setupHost({ [`GET ${API}/reminders/log`]: { entries: [] } });
    const user = userEvent.setup();
    renderList([...RULES]);
    expect(screen.getByText('1 h antes do início')).toBeTruthy();
    expect(screen.getByText('10 min depois do fim')).toBeTruthy();
    expect(screen.getByText('2 de 2 registros')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Momento'), 'end');
    expect(screen.queryByText('1 h antes do início')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    await user.type(screen.getByLabelText('Buscar por momento ou destinatário'), 'zzz');
    expect(screen.getByText('Nenhum registro encontrado para os filtros aplicados.')).toBeTruthy();
  });

  it('tem o botão para a tela de avisos enviados e não lista o log na aba', () => {
    setupHost({});
    renderList([...RULES]);
    expect(screen.getByRole('link', { name: 'Avisos enviados' }).getAttribute('href')).toBe(
      '/ext/splunk-on-call/reminders/sent',
    );
    expect(screen.queryByRole('table', { name: 'Avisos enviados' })).toBeNull();
  });

  it('sem avisos cadastrados o botão de avisos enviados continua disponível', () => {
    setupHost({});
    renderList([]);
    expect(screen.getByRole('link', { name: 'Avisos enviados' })).toBeTruthy();
  });
});

const entry = (n: number, over: Record<string, unknown> = {}) => ({
  id: `l${n}`,
  kind: 'before',
  minutes: 60,
  role: 'assignee',
  recipientName: `Pessoa ${n}`,
  shiftStartsAt: '2026-12-05T21:00:00Z',
  shiftEndsAt: '2026-12-06T11:00:00Z',
  sentAt: '2026-12-05T20:00:00Z',
  ...over,
});

describe('SentRemindersPage', () => {
  const renderSent = () =>
    render(
      <MemoryRouter initialEntries={['/ext/splunk-on-call/reminders/sent']}>
        <Routes>
          <Route path="/ext/splunk-on-call/reminders/sent" element={<SentRemindersPage />} />
        </Routes>
      </MemoryRouter>,
    );

  it('lista os avisos enviados com contagem e breadcrumb para a aba', async () => {
    setupHost({
      [`GET ${API}/reminders/log`]: { entries: [entry(1, { role: 'fallback', recipientName: 'Bruno' }), entry(2)] },
    });
    renderSent();
    expect(await screen.findByText('Bruno (fallback)')).toBeTruthy();
    expect(screen.getByText('Pessoa 2 (plantonista)')).toBeTruthy();
    expect(screen.getByText('2 de 2 registros')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Avisos' }).getAttribute('href')).toBe('/ext/splunk-on-call?tab=reminders');
  });

  it('busca, filtra por destinatário e limpa os filtros', async () => {
    setupHost({
      [`GET ${API}/reminders/log`]: { entries: [entry(1, { role: 'fallback', recipientName: 'Bruno' }), entry(2)] },
    });
    const user = userEvent.setup();
    renderSent();
    await screen.findByText('Bruno (fallback)');
    await user.selectOptions(screen.getByLabelText('Destinatário'), 'fallback');
    expect(screen.queryByText('Pessoa 2 (plantonista)')).toBeNull();
    expect(screen.getByText('1 de 1 registro (2 sem filtro)')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    expect(screen.getByText('Pessoa 2 (plantonista)')).toBeTruthy();
    await user.type(screen.getByLabelText('Buscar por aviso, destinatário ou data'), 'zzz');
    expect(screen.getByText('Nenhum registro encontrado para os filtros aplicados.')).toBeTruthy();
  });

  it('pagina em 25 por página', async () => {
    setupHost({
      [`GET ${API}/reminders/log`]: { entries: Array.from({ length: 30 }, (_, i) => entry(i + 1)) },
    });
    const user = userEvent.setup();
    renderSent();
    await screen.findByText('Pessoa 1 (plantonista)');
    expect(screen.queryByText('Pessoa 26 (plantonista)')).toBeNull();
    expect(screen.getByText('1 de 2 páginas')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /próxima/i }));
    expect(await screen.findByText('Pessoa 26 (plantonista)')).toBeTruthy();
  });

  it('sem avisos enviados mostra o estado vazio', async () => {
    setupHost({ [`GET ${API}/reminders/log`]: { entries: [] } });
    renderSent();
    expect(await screen.findByText('Nenhum aviso enviado ainda.')).toBeTruthy();
    expect(screen.queryByLabelText('Destinatário')).toBeNull();
  });

  it('erro de carregamento é inline', async () => {
    setupHost({ [`GET ${API}/reminders/log`]: new Error('falhou') });
    renderSent();
    expect((await screen.findByRole('alert')).textContent).toContain('falhou');
  });
});

describe('ReminderForm', () => {
  const withRules = (rules: unknown[]) => ({
    [`GET ${API}/config`]: { available: true, config: { ...CONFIG, reminders: rules } },
  });

  it('cria um aviso novo e acrescenta à lista', async () => {
    const host = setupHost(withRules([...RULES]));
    const user = userEvent.setup();
    renderForm('/ext/splunk-on-call/reminders/new');
    const amount = await screen.findByLabelText('Antecedência');
    await user.clear(amount);
    await user.type(amount, '15');
    await user.selectOptions(screen.getByLabelText('Unidade'), 'min');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]![1]).toBe(`${API}/reminders`);
    expect((host.writes()[0]![2] as { rules: unknown[] }).rules).toEqual([
      ...RULES,
      { kind: 'before', minutes: 15, assignee: true, fallback: true },
    ]);
    expect(await screen.findByText('Aba Avisos')).toBeTruthy();
  });

  it('bloqueia aviso repetido e sem destinatário', async () => {
    const host = setupHost(withRules([...RULES]));
    const user = userEvent.setup();
    renderForm('/ext/splunk-on-call/reminders/new');
    await screen.findByLabelText('Antecedência');
    expect(screen.getByRole('alert').textContent).toContain('Já existe um aviso igual');
    expect((screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByLabelText('Plantonista'));
    await user.click(screen.getByLabelText('Fallback'));
    expect(screen.getByRole('alert').textContent).toContain('ao menos um destinatário');
    expect(host.writes()).toEqual([]);
  });

  it('edita um aviso existente; exclui só depois da confirmação', async () => {
    const host = setupHost(withRules([...RULES]));
    const user = userEvent.setup();
    renderForm('/ext/splunk-on-call/reminders/end-10');
    expect((await screen.findByLabelText(/Depois do fim/) as HTMLInputElement).value).toBe('10');
    await user.click(screen.getByRole('button', { name: 'Excluir' }));
    expect(screen.getByText(/deixa de ser enviado/)).toBeTruthy();
    expect(host.writes()).toEqual([]);
    await user.click(screen.getAllByRole('button', { name: 'Excluir' }).at(-1)!);
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect((host.writes()[0]![2] as { rules: unknown[] }).rules).toEqual([RULES[0]]);
  });

  it('aviso inexistente mostra mensagem com volta para a listagem', async () => {
    setupHost(withRules([...RULES]));
    renderForm('/ext/splunk-on-call/reminders/start-0');
    expect(await screen.findByText('Aviso não encontrado.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Voltar para a listagem' })).toBeTruthy();
  });
});

describe('etapa Rotação: rotação com as pessoas', () => {
  it('desligada: explica e liga pela caixa', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: CONFIG },
      [`PUT ${API}/people-rotation`]: { enabled: true },
    });
    const user = userEvent.setup();
    renderRotation();
    expect(await screen.findByText(/Desligada: a rotação tem só o usuário base/)).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: /Mostrar as pessoas na rotação/ }));
    expect(await screen.findByText(/Ligada: a rotação tem o plantonista de cada semana/)).toBeTruthy();
    expect(host.writes()[0]).toEqual(['PUT', `${API}/people-rotation`, { enabled: true }]);
  });

  it('ligada: desliga pela caixa', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: { ...CONFIG, peopleRotation: true } },
      [`PUT ${API}/people-rotation`]: { enabled: false },
    });
    const user = userEvent.setup();
    renderRotation();
    expect(await screen.findByText(/Ligada: a rotação tem o plantonista de cada semana/)).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: /Mostrar as pessoas na rotação/ }));
    expect(await screen.findByText(/Desligada: a rotação tem só o usuário base/)).toBeTruthy();
    expect(host.writes()[0]).toEqual(['PUT', `${API}/people-rotation`, { enabled: false }]);
  });
});

describe('menu lateral da configuração', () => {
  it('marca como pendente a etapa que ainda não está pronta', async () => {
    setupHost({
      [`GET ${API}/config`]: { available: true, config: { ...CONFIG, escalationPolicy: '', baseUsername: '' } },
    });
    renderRotation();
    expect(await screen.findByRole('button', { name: /Time e pessoas\s*\(pendente\)/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Conexão$/ })).toBeTruthy();
  });
});

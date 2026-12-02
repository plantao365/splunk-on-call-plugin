// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { registerWebSdk, type PermissionRequirement } from '@plantao365/web-sdk';
import { MembersPage } from './MembersPage';
import { RemindersPage } from './RemindersPage';
import { RotationPage } from './RotationPage';
import { PERMISSION, type SplunkConfig } from './types';

const API = '/api/extensions/splunk-on-call';

const CONFIG: SplunkConfig = {
  enabled: true,
  handoffOffsetMinutes: 0,
  apiUrl: 'https://api.victorops.com',
  escalationPolicy: 'pol-abc',
  baseUsername: 'base',
  fallbackUserIds: [],
  fallbackDelayMinutes: 5,
  splunkTeamSlug: 'team-a',
  rotationSlug: '',
  rotation: {
    weekday: { enabled: true, start: '18:00', end: '08:00' },
    weekend: { enabled: true, start: '00:00', end: '23:59' },
  },
  reminders: [],
  secrets: {
    apiId: { set: true, hint: '••••1' },
    apiKey: { set: true, hint: '••••2' },
    routingKey: { set: true, hint: '••••3' },
  },
  updatedAt: null,
};

function setupHost(routes: Record<string, unknown>) {
  const calls: [string, string, unknown?][] = [];
  const reply = <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    calls.push([method, path, body]);
    const key = `${method} ${path}`;
    const value = key in routes ? routes[key] : {};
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
        <Route path={path} element={element} />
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
    expect(screen.getByText('Não encontrado')).toBeTruthy();
    expect(screen.getByText('Convite pendente')).toBeTruthy();
    // Só quem falta no Splunk tem botão de convite.
    expect(screen.queryByRole('button', { name: 'Convidar Ana' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Convidar Bruno' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]![1]).toBe(`${API}/splunk/members/m2/invite`);
  });

  it('sem time do Splunk escolhido pede a escolha e não consulta os membros', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: { ...CONFIG, splunkTeamSlug: '' } },
      [`GET ${API}/policy/teams`]: { teams: [{ slug: 'team-a', name: 'SRE Central' }] },
    });
    renderPage('/ext/splunk-on-call/members', <MembersPage />);
    expect(await screen.findByRole('button', { name: 'Usar este time' })).toBeTruthy();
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

describe('RotationPage', () => {
  it('salva os horários e valida início igual ao fim', async () => {
    const host = setupHost({ [`GET ${API}/config`]: { available: true, config: CONFIG } });
    const user = userEvent.setup();
    renderPage('/ext/splunk-on-call/rotation', <RotationPage />);
    const start = await screen.findByLabelText('Início (dias de semana)');
    const end = screen.getByLabelText('Fim (dias de semana)');
    await user.clear(end);
    await user.type(end, '18:00');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getByRole('alert').textContent).toContain('não podem ser iguais');
    expect(host.writes()).toEqual([]);
    await user.clear(start);
    await user.type(start, '19:00');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]![1]).toBe(`${API}/rotation/settings`);
    expect(host.writes()[0]![2]).toMatchObject({ weekday: { enabled: true, start: '19:00', end: '18:00' } });
  });

  it('cria a rotação no Splunk e mostra o slug', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: CONFIG },
      [`POST ${API}/rotation`]: { slug: 'rtg-1', created: true },
    });
    const user = userEvent.setup();
    renderPage('/ext/splunk-on-call/rotation', <RotationPage />);
    await user.click(await screen.findByRole('button', { name: 'Criar rotação no Splunk' }));
    expect(await screen.findByText(/Rotação criada \(rtg-1\)/)).toBeTruthy();
    expect(host.writes()[0]![1]).toBe(`${API}/rotation`);
  });

  it('routing key digitada é enviada junto ao ligar a política', async () => {
    const noKey = { ...CONFIG, secrets: { ...CONFIG.secrets, routingKey: { set: false, hint: null } } };
    const host = setupHost({ [`GET ${API}/config`]: { available: true, config: noKey } });
    const user = userEvent.setup();
    renderPage('/ext/splunk-on-call/rotation', <RotationPage />);
    const button = (await screen.findByRole('button', { name: 'Ligar routing key à política' })) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await user.type(screen.getByLabelText('Routing key'), 'plantao365');
    await user.click(button);
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]).toEqual(['POST', `${API}/routing-key`, { routingKey: 'plantao365' }]);
  });

  it('feriado é explicado como override, não como turno da rotação', async () => {
    setupHost({ [`GET ${API}/config`]: { available: true, config: CONFIG } });
    renderPage('/ext/splunk-on-call/rotation', <RotationPage />);
    expect(await screen.findByText(/Feriados não cabem na rotação/)).toBeTruthy();
  });
});

describe('RemindersPage', () => {
  it('sugestão preenche 3 avisos e salva com os minutos certos', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: { available: true, config: CONFIG },
      [`GET ${API}/reminders/log`]: { entries: [] },
    });
    const user = userEvent.setup();
    renderPage('/ext/splunk-on-call/reminders', <RemindersPage />);
    await user.click(await screen.findByRole('button', { name: 'Usar sugestão' }));
    expect(screen.getAllByRole('group', { name: /Aviso \d/ })).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]![1]).toBe(`${API}/reminders`);
    expect((host.writes()[0]![2] as { rules: { kind: string; minutes: number }[] }).rules.map((r) => [r.kind, r.minutes])).toEqual([
      ['before', 1440],
      ['before', 60],
      ['start', 0],
    ]);
  });

  it('exige ao menos um destinatário e recusa aviso repetido', async () => {
    const host = setupHost({
      [`GET ${API}/config`]: {
        available: true,
        config: { ...CONFIG, reminders: [{ kind: 'start', minutes: 0, assignee: true, fallback: false }] },
      },
      [`GET ${API}/reminders/log`]: { entries: [] },
    });
    const user = userEvent.setup();
    renderPage('/ext/splunk-on-call/reminders', <RemindersPage />);
    await user.click(await screen.findByLabelText('Plantonista recebe o aviso 1'));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getByRole('alert').textContent).toContain('ao menos um destinatário');
    await user.click(screen.getByLabelText('Plantonista recebe o aviso 1'));
    await user.selectOptions(screen.getByLabelText('Momento do aviso 1'), 'end');
    await user.click(screen.getByRole('button', { name: 'Adicionar aviso' }));
    await user.selectOptions(screen.getByLabelText('Momento do aviso 2'), 'end');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getByRole('alert').textContent).toContain('já existe um aviso igual');
    expect(host.writes()).toEqual([]);
  });

  it('lista os avisos já enviados', async () => {
    setupHost({
      [`GET ${API}/config`]: { available: true, config: CONFIG },
      [`GET ${API}/reminders/log`]: {
        entries: [
          {
            id: 'l1',
            kind: 'before',
            minutes: 60,
            role: 'fallback',
            recipientName: 'Bruno',
            shiftStartsAt: '2026-12-05T21:00:00Z',
            shiftEndsAt: '2026-12-06T11:00:00Z',
            sentAt: '2026-12-05T20:00:00Z',
          },
        ],
      },
    });
    renderPage('/ext/splunk-on-call/reminders', <RemindersPage />);
    expect(await screen.findByText('1 h antes')).toBeTruthy();
    expect(screen.getByText('Bruno (fallback)')).toBeTruthy();
  });
});

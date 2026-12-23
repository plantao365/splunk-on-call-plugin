// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { registerWebSdk, type PermissionRequirement } from '@plantao365/web-sdk';
import web from './index';
import { SplunkPage } from './SplunkPage';
import { setupSteps } from './StatusPage';
import { PERMISSION, SPLUNK_PATH, tabPath, type SplunkConfig } from './types';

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
  fallbackUserIds: ['m1'],
  fallbackDelayMinutes: 15,
  fallbackOnDutyStrategy: 'next_fallback',
  fallbackManagerId: null,
  splunkTeamSlug: 'team-a',
  splunkTeamName: 'Time A',
  rotationSlug: 'rtg-1',
  rotationOutdated: false,
  coverageReleased: false,
  peopleRotation: false,
  unifiedPolicy: false,
  rotation: [],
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

function setupHost(permissions: string[], routes: Record<string, unknown> = {}) {
  const reply = (method: string, path: string) => {
    const key = `${method} ${path}`;
    if (key in routes) return Promise.resolve(routes[key]);
    if (key === `GET ${API}/config`) return Promise.resolve({ available: true, config: CONFIG });
    if (key === `GET ${API}/status`) {
      return Promise.resolve({ available: true, configured: true, enabled: true, lastRun: null, nextSyncAt: null });
    }
    if (key === `GET ${API}/runs`) return Promise.resolve({ runs: [] });
    if (key === `GET ${API}/splunk/members`) return Promise.resolve({ members: [] });
    return Promise.resolve({});
  };
  registerWebSdk({
    api: {
      get: (path) => reply('GET', path) as never,
      post: (path) => reply('POST', path) as never,
      put: (path) => reply('PUT', path) as never,
      patch: (path) => reply('PATCH', path) as never,
      delete: (path) => reply('DELETE', path) as never,
    },
    toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
    useActiveTeam: () => ({ id: 't1', name: 'Infra' }),
    usePermissions: () => ({
      permissions,
      can: (r: PermissionRequirement) => [r].flat().some((k) => permissions.includes(k)),
    }),
  });
}

const ADMIN = [PERMISSION.manageConfig, PERMISSION.viewHistory, PERMISSION.runSync];

const renderAt = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path={SPLUNK_PATH} element={<SplunkPage />} />
      </Routes>
    </MemoryRouter>,
  );

afterEach(cleanup);

describe('item único do menu', () => {
  it('registra um só item de menu, no grupo Integrações', () => {
    expect(web.nav).toHaveLength(1);
    expect(web.nav?.[0]?.group).toBe('integrations');
  });
});

describe('abas', () => {
  it('administrador vê as cinco abas, com a visão geral aberta', async () => {
    setupHost(ADMIN);
    renderAt(SPLUNK_PATH);
    const tabs = within(await screen.findByRole('tablist', { name: 'Seções do Splunk On-Call' }));
    expect(tabs.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Visão geral',
      'Configuração',
      'Membros',
      'Avisos',
      'Histórico',
    ]);
    expect(tabs.getByRole('tab', { name: 'Visão geral' }).getAttribute('aria-selected')).toBe('true');
  });

  it('quem só vê o histórico não tem Configuração, Membros nem Avisos', async () => {
    setupHost([PERMISSION.viewHistory]);
    renderAt(SPLUNK_PATH);
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Visão geral', 'Histórico']);
  });

  it('?tab= abre a aba pedida; aba sem permissão cai na primeira', async () => {
    setupHost([PERMISSION.viewHistory]);
    renderAt(`${SPLUNK_PATH}?tab=history`);
    expect((await screen.findByRole('tab', { name: 'Histórico' })).getAttribute('aria-selected')).toBe('true');
    cleanup();
    renderAt(`${SPLUNK_PATH}?tab=config`);
    expect((await screen.findByRole('tab', { name: 'Visão geral' })).getAttribute('aria-selected')).toBe('true');
  });

  it('clicar numa aba troca o conteúdo e setas do teclado navegam entre elas', async () => {
    setupHost(ADMIN);
    const user = userEvent.setup();
    renderAt(SPLUNK_PATH);
    await user.click(await screen.findByRole('tab', { name: 'Membros' }));
    expect(await screen.findByText('Membros no Splunk')).toBeTruthy();
    screen.getByRole('tab', { name: 'Membros' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Avisos' }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Histórico' }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Visão geral' }).getAttribute('aria-selected')).toBe('true');
  });

  it('aba Avisos lista os avisos com o CTA e sem Salvar', async () => {
    setupHost(ADMIN, {
      [`GET ${API}/config`]: {
        available: true,
        config: { ...CONFIG, reminders: [{ kind: 'before', minutes: 15, assignee: true, fallback: false }] },
      },
      [`GET ${API}/reminders/log`]: { entries: [] },
    });
    renderAt(`${SPLUNK_PATH}?tab=reminders`);
    expect(await screen.findByText('15 min antes do início')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Novo aviso' }).getAttribute('href')).toBe(`${SPLUNK_PATH}/reminders/new`);
    expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull();
  });
});

describe('visão geral: preparação da integração', () => {
  it('lista as etapas na ordem do setup, cada uma com link para a tela certa', async () => {
    setupHost(ADMIN, {
      [`GET ${API}/config`]: { available: true, config: { ...CONFIG, rotationSlug: 'rtg-1', rotationOutdated: true } },
    });
    renderAt(SPLUNK_PATH);
    const list = within(await screen.findByRole('list', { name: 'Etapas da preparação' }));
    expect(list.getAllByRole('listitem').map((li) => li.querySelector('strong')?.textContent)).toEqual([
      'Conexão',
      'Time e política',
      'Rotação',
      'Escalonamento',
      'Ativação',
      'Membros',
    ]);
    expect(list.getByRole('link', { name: 'Resolver Rotação' }).getAttribute('href')).toBe(tabPath('config', 'rot'));
    expect(list.getByRole('link', { name: 'Abrir Conexão' }).getAttribute('href')).toBe(tabPath('config', 'conn'));
    expect(screen.getByText(/4 de 5 etapas concluídas/)).toBeTruthy();
  });

  it('tem um único botão primário: Sincronizar agora', async () => {
    setupHost(ADMIN);
    renderAt(SPLUNK_PATH);
    await screen.findByRole('list', { name: 'Etapas da preparação' });
    const primary = document.querySelectorAll('.btn.primary');
    expect(primary).toHaveLength(1);
    expect(primary[0]?.textContent).toBe('Sincronizar agora');
  });

  it('quem só vê o histórico não vê a preparação', async () => {
    setupHost([PERMISSION.viewHistory]);
    renderAt(SPLUNK_PATH);
    await screen.findByText(/Integração ativa/);
    expect(screen.queryByRole('list', { name: 'Etapas da preparação' })).toBeNull();
  });

  it('setupSteps: cada etapa pendente ou em atenção é detectada pela configuração', () => {
    const empty: SplunkConfig = {
      ...CONFIG,
      enabled: false,
      apiUrl: '',
      escalationPolicy: '',
      baseUsername: '',
      splunkTeamSlug: '',
      rotationSlug: '',
      fallbackUserIds: [],
      secrets: { ...CONFIG.secrets, apiId: { set: false, hint: null }, apiKey: { set: false, hint: null } },
    };
    expect(setupSteps(empty).map((s) => s.state)).toEqual(['todo', 'todo', 'todo', 'todo', 'todo']);
    expect(setupSteps(CONFIG).map((s) => s.state)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(setupSteps(CONFIG)[1]?.detail).toContain('Time A');
    expect(setupSteps({ ...CONFIG, splunkTeamName: '' })[1]?.detail).not.toContain('team-a');
    expect(setupSteps({ ...CONFIG, rotationOutdated: true })[2]?.state).toBe('warn');
    const released = setupSteps({ ...CONFIG, rotationSlug: '', coverageReleased: true })[2];
    expect(released?.state).toBe('warn');
    expect(released?.detail).toContain('Sem plantão publicado');
    const noKey = { ...CONFIG, enabled: true, routingKeyLinked: false };
    expect(setupSteps(noKey)[1]?.state).toBe('warn');
    expect(setupSteps(noKey)[1]?.detail).toContain('sem routing key');
    const notYet = { ...CONFIG, enabled: false, routingKeyLinked: false };
    expect(setupSteps(notYet)[1]?.state).toBe('todo');
    expect(setupSteps(notYet)[1]?.detail).toContain('ao ativar a integração');
  });
});

describe('rotas antigas', () => {
  const Where = () => {
    const { pathname, search } = useLocation();
    return <p>{`${pathname}${search}`}</p>;
  };
  const cases: [string, string][] = [
    ['config', tabPath('config')],
    ['members', tabPath('members')],
    ['rotation', tabPath('config', 'rot')],
    ['reminders', tabPath('reminders')],
    ['history', tabPath('history')],
  ];

  it.each(cases)('/%s redireciona para %s', async (legacy, expected) => {
    const route = web.routes?.find((r) => r.path === legacy);
    expect(route).toBeTruthy();
    const Legacy = route!.component;
    render(
      <MemoryRouter initialEntries={[`${SPLUNK_PATH}/${legacy}`]}>
        <Routes>
          <Route path={`${SPLUNK_PATH}/${legacy}`} element={<Legacy />} />
          <Route path={SPLUNK_PATH} element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(expected)).toBeTruthy();
  });

  it('formulário e detalhe continuam em rota própria', () => {
    const paths = (web.routes ?? []).map((r) => r.path);
    expect(paths).toEqual(expect.arrayContaining(['', 'reminders/new', 'reminders/:key', 'history/:id']));
  });
});

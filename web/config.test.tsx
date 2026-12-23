// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { registerWebSdk, type PermissionRequirement } from '@plantao365/web-sdk';
import { ConfigForm } from './ConfigForm';
import { StatusPage } from './StatusPage';
import { PERMISSION, type SplunkConfig } from './types';

const API = '/api/extensions/splunk-on-call';
const MEMBERS = [
  { id: 'm1', name: 'Ana', email: 'ana@example.com' },
  { id: 'm2', name: 'Bruno', email: 'bruno@example.com' },
];

const EMPTY: SplunkConfig = {
  enabled: false,
  handoffOffsetMinutes: 0,
  horizonDays: 14,
  batchDays: 30,
  refreshEnabled: true,
  refreshIntervalMinutes: 360,
  retryEnabled: true,
  retryIntervalMinutes: 60,
  skippedRetryMinutes: 360,
  apiUrl: 'https://api.victorops.com',
  escalationPolicy: '',
  baseUsername: '',
  fallbackUserIds: [],
  fallbackDelayMinutes: 5,
  fallbackOnDutyStrategy: 'next_fallback',
  fallbackManagerId: null,
  splunkTeamSlug: '',
  splunkTeamName: '',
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
    apiId: { set: false, hint: null },
    apiKey: { set: false, hint: null },
    routingKey: { set: false, hint: null },
  },
  routingKeyLinked: false,
  businessHours: { enabled: false, policySlug: '', appliedMode: null, currentMode: 'business' },
  updatedAt: null,
};
const CONFIGURED: SplunkConfig = {
  ...EMPTY,
  enabled: true,
  escalationPolicy: 'pol-abc',
  baseUsername: 'plantao365-base',
  fallbackUserIds: ['m1'],
  secrets: {
    apiId: { set: true, hint: '••••1111' },
    apiKey: { set: true, hint: '••••2222' },
    routingKey: { set: true, hint: '••••3333' },
  },
};

/** Host falso: api e permissões registradas no web-sdk, como o app faz. */
const toast = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };

function setupHost(permissions: string[], routes: Record<string, unknown>) {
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
    toast,
    useActiveTeam: () => ({ id: 't1', name: 'Infra' }),
    usePermissions: () => ({
      permissions,
      can: (requirement: PermissionRequirement) =>
        [requirement].flat().some((key) => permissions.includes(key)),
    }),
  });
  return { writes: () => calls.filter(([m]) => m !== 'GET') };
}

const ADMIN = [PERMISSION.manageConfig, PERMISSION.viewHistory];

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/ext/splunk-on-call" element={<StatusPage />} />
        <Route path="/ext/splunk-on-call/config" element={<ConfigForm />} />
      </Routes>
    </MemoryRouter>,
  );
}

const loadRoutes = (config: SplunkConfig, available = true) => ({
  [`GET ${API}/config`]: { available, config },
  [`GET ${API}/members`]: { members: MEMBERS },
});

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('status', () => {
  it('sem configuração mostra o EmptyState com o CTA Configurar', async () => {
    setupHost(ADMIN, {
      [`GET ${API}/status`]: { available: true, configured: false, enabled: false, lastRun: null, nextSyncAt: null },
    });
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText(/Integração não configurada/)).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Configurar' }).length).toBeGreaterThan(0);
  });

  it('sem a chave de criptografia avisa que está indisponível', async () => {
    setupHost(ADMIN, {
      [`GET ${API}/status`]: { available: false, configured: false, enabled: false, lastRun: null, nextSyncAt: null },
    });
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText(/chave de criptografia não está configurada/)).toBeTruthy();
  });

  it('quem só vê o histórico não tem o botão Configurar', async () => {
    setupHost([PERMISSION.viewHistory], {
      [`GET ${API}/status`]: { available: true, configured: true, enabled: true, lastRun: null, nextSyncAt: null },
    });
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText(/Integração ativa/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Configurar' })).toBeNull();
  });
});

describe('formulário de configuração', () => {
  it('valida no cliente: ativar exige API ID e API key (routing key é opcional) e não envia', async () => {
    const host = setupHost(ADMIN, loadRoutes(EMPTY));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByLabelText(/Integração ativa/));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Informe a API ID para ativar.',
      'Informe a API key para ativar.',
    ]);
    expect(host.writes()).toEqual([]);
  });

  it('primeiro salvamento com a integração ativa grava a conexão sem política nem usuário base', async () => {
    const host = setupHost(ADMIN, loadRoutes(EMPTY));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByLabelText(/Integração ativa/));
    await user.type(screen.getByLabelText('API ID'), 'id-1');
    await user.type(screen.getByLabelText('API key'), 'key-2');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]![2]).toMatchObject({ enabled: true, apiId: 'id-1', apiKey: 'key-2' });
  });

  it('teste de conexão bem-sucedido tira a pendência da etapa; editar a credencial volta a marcar', async () => {
    setupHost(ADMIN, { ...loadRoutes(EMPTY), [`POST ${API}/connection/test`]: { teams: 2 } });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.type(await screen.findByLabelText('API ID'), 'id-1');
    await user.type(screen.getByLabelText('API key'), 'key-2');
    expect(screen.getByRole('button', { name: /^Conexão/ }).textContent).toContain('(pendente)');
    await user.click(screen.getByRole('button', { name: 'Testar conexão' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Conexão/ }).textContent).not.toContain('(pendente)'),
    );
    await user.type(screen.getByLabelText('API key'), 'x');
    expect(screen.getByRole('button', { name: /^Conexão/ }).textContent).toContain('(pendente)');
  });

  it('envia credenciais novas e os demais campos; campos em branco não vão no corpo', async () => {
    const host = setupHost(ADMIN, loadRoutes({ ...EMPTY, baseUsername: 'plantao365-base' }));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByLabelText(/Integração ativa/));
    await user.type(screen.getByLabelText('API ID'), 'id-1');
    await user.type(screen.getByLabelText('API key'), 'key-2');
    await user.click(screen.getByRole('button', { name: /^Time e política/ }));
    await user.type(screen.getByLabelText(/^Política de escalonamento/), 'pol-abc');
    await user.click(screen.getByRole('button', { name: /^Escalonamento/ }));
    await user.click(screen.getByLabelText('Ana'));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() =>
      expect(host.writes()).toEqual([
        [
          'PUT',
          `${API}/config`,
          {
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
            baseUsername: 'plantao365-base',
            fallbackUserIds: ['m1'],
            fallbackDelayMinutes: 5,
            fallbackOnDutyStrategy: 'next_fallback',
            fallbackManagerId: null,
            apiId: 'id-1',
            apiKey: 'key-2',
          },
        ],
      ]),
    );
    expect(await screen.findByText('Visão geral')).toBeTruthy();
  });

  it('fallback de plantão: escolher o gestor exige um membro e vai no payload', async () => {
    const host = setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Escalonamento/ }));
    await user.click(screen.getByRole('radio', { name: 'Gestor' }));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Escolha o gestor.')).toBeTruthy();
    expect(host.writes()).toHaveLength(0);

    const select = screen.getByRole('combobox', { name: /^Gestor/ });
    const option = within(select).getAllByRole('option').find((o) => (o as HTMLOptionElement).value !== '')!;
    await user.selectOptions(select, (option as HTMLOptionElement).value);
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    const body = host.writes()[0]![2] as Record<string, unknown>;
    expect(body.fallbackOnDutyStrategy).toBe('manager');
    expect(body.fallbackManagerId).toBe((option as HTMLOptionElement).value);
  });

  it('credenciais já guardadas aparecem só como dica e em branco mantêm o valor', async () => {
    const host = setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    const apiKey = (await screen.findByLabelText('API key')) as HTMLInputElement;
    expect(apiKey.value).toBe('');
    expect(apiKey.type).toBe('password');
    expect(apiKey.placeholder).toContain('••••2222');

    await user.click(screen.getByRole('button', { name: /^Escalonamento/ }));
    await user.clear(screen.getByLabelText(/Escalar para o fallback/));
    await user.type(screen.getByLabelText(/Escalar para o fallback/), '10');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    const body = host.writes()[0]![2] as Record<string, unknown>;
    expect(body.fallbackDelayMinutes).toBe(10);
    expect('apiKey' in body || 'apiId' in body || 'routingKey' in body).toBe(false);
  });

  it('fallback lista só quem participa do rodízio, com foto e e-mail, e descarta quem saiu', async () => {
    const host = setupHost(ADMIN, {
      ...loadRoutes({ ...CONFIGURED, fallbackUserIds: ['m1', 'saiu'] }),
    });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Escalonamento/ }));
    const table = screen.getByRole('table', { name: 'Membros do fallback' });
    expect(within(table).getAllByRole('row')).toHaveLength(MEMBERS.length + 1);
    expect(within(table).getByText('ana@example.com')).toBeTruthy();
    expect(table.querySelector('img')?.getAttribute('src')).toBe('/api/users/m1/photo');
    expect((screen.getByLabelText('Ana') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('1 membro do fallback saiu do rodízio');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect((host.writes()[0]![2] as Record<string, unknown>).fallbackUserIds).toEqual(['m1']);
  });

  it('mostra o aviso quando a política do Splunk não foi reaplicada ao salvar', async () => {
    const warning = 'Configuração salva, mas a política do Splunk tem passos que o plugin não criou.';
    setupHost(ADMIN, { ...loadRoutes(CONFIGURED), [`PUT ${API}/config`]: { config: CONFIGURED, policy: { applied: false, warning } } });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Escalonamento/ }));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(warning));
  });

  it('sem aviso do servidor não mostra toast de alerta', async () => {
    setupHost(ADMIN, { ...loadRoutes(CONFIGURED), [`PUT ${API}/config`]: { config: CONFIGURED, policy: { applied: true } } });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Escalonamento/ }));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull());
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('envia a troca da chamada 15 minutos antes como deslocamento negativo', async () => {
    const host = setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Escalonamento/ }));
    await user.selectOptions(await screen.findByLabelText('Momento da troca'), 'before');
    const minutes = screen.getByLabelText('Minutos de diferença');
    await user.clear(minutes);
    await user.type(minutes, '15');
    expect(screen.getByText(/a chamada troca 15 min antes do início do plantão/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect((host.writes()[0]![2] as Record<string, unknown>).handoffOffsetMinutes).toBe(-15);
  });

  it('envia o horizonte (sugerido 14) e valida o teto de 365 dias', async () => {
    const host = setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Sincronização/ }));
    const days = await screen.findByLabelText('Dias à frente');
    expect((days as HTMLInputElement).value).toBe('14');
    await user.clear(days);
    await user.type(days, '366');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getByText('Informe entre 1 e 365 dias.')).toBeTruthy();
    expect(host.writes()).toEqual([]);
    await user.clear(days);
    await user.type(days, '45');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect((host.writes()[0]![2] as Record<string, unknown>).horizonDays).toBe(45);
  });

  it('frequência da sincronização: padrões, validação e envio dos valores alterados', async () => {
    const host = setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Sincronização/ }));
    const refresh = (await screen.findByLabelText('Reler a cada (minutos)')) as HTMLInputElement;
    expect(refresh.value).toBe('360');
    expect((screen.getByLabelText('Nova tentativa após (minutos)') as HTMLInputElement).value).toBe('60');
    expect((screen.getByLabelText(/^Equipe sem turnos publicados/) as HTMLInputElement).value).toBe('360');

    await user.clear(refresh);
    await user.type(refresh, '10');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getByText('Informe entre 15 e 1440 minutos.')).toBeTruthy();
    expect(host.writes()).toEqual([]);

    await user.clear(refresh);
    await user.type(refresh, '120');
    await user.click(screen.getByLabelText('Tentar de novo depois de uma falha'));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]![2]).toMatchObject({
      refreshEnabled: true,
      refreshIntervalMinutes: 120,
      retryEnabled: false,
      retryIntervalMinutes: 60,
      skippedRetryMinutes: 360,
    });
  });

  it('lote de agendamento: padrão 30, valida 7 a 90 e envia; horizonte acima de 90 avisa do pendente', async () => {
    const host = setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Sincronização/ }));
    const batch = (await screen.findByLabelText('Tamanho do lote (dias)')) as HTMLInputElement;
    expect(batch.value).toBe('30');
    expect(screen.queryByText(/Escala além de 90 dias fica pendente/)).toBeNull();
    await user.clear(batch);
    await user.type(batch, '6');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getByText('Informe entre 7 e 90 dias.')).toBeTruthy();
    expect(host.writes()).toEqual([]);
    await user.clear(batch);
    await user.type(batch, '15');
    const days = screen.getByLabelText('Dias à frente');
    await user.clear(days);
    await user.type(days, '180');
    expect(screen.getByText(/Escala além de 90 dias fica pendente/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect(host.writes()[0]![2]).toMatchObject({ batchDays: 15, horizonDays: 180 });
  });

  it('resumo da frequência acompanha os valores e a configuração fica fora do Escalonamento', async () => {
    setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Escalonamento/ }));
    expect(screen.queryByLabelText('Reler a cada (minutos)')).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Sincronização/ }));
    const summary = await screen.findByRole('status');
    expect(summary.textContent).toBe(
      'Relê a escala a cada 6 h; depois de uma falha tenta de novo após 1 h (6 h se a equipe estiver sem turnos publicados).',
    );
    await user.click(screen.getByLabelText('Tentar de novo depois de uma falha'));
    expect(screen.getByRole('status').textContent).toBe('Relê a escala a cada 6 h; depois de uma falha não tenta de novo sozinho.');
    await user.click(screen.getByLabelText('Reler a escala periodicamente'));
    expect(screen.getByRole('status').textContent).toContain('Sem releitura periódica');
  });

  it('releitura desligada desabilita os intervalos e a nova tentativa', async () => {
    setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Sincronização/ }));
    await user.click(await screen.findByLabelText('Reler a escala periodicamente'));
    expect((screen.getByLabelText('Reler a cada (minutos)') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Tentar de novo depois de uma falha') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('Nova tentativa após (minutos)') as HTMLInputElement).disabled).toBe(true);
  });

  it('troca depois do início vira deslocamento positivo e valida o limite', async () => {
    const host = setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Escalonamento/ }));
    await user.selectOptions(await screen.findByLabelText('Momento da troca'), 'after');
    const minutes = screen.getByLabelText('Minutos de diferença');
    await user.clear(minutes);
    await user.type(minutes, '721');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getByText('Informe entre 0 e 720 minutos.')).toBeTruthy();
    expect(host.writes()).toEqual([]);
    await user.clear(minutes);
    await user.type(minutes, '30');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(host.writes()).toHaveLength(1));
    expect((host.writes()[0]![2] as Record<string, unknown>).handoffOffsetMinutes).toBe(30);
  });

  it('endereço http é recusado no cliente', async () => {
    const host = setupHost(ADMIN, loadRoutes(EMPTY));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    const url = await screen.findByLabelText('Endereço da API');
    await user.clear(url);
    await user.type(url, 'http://api.victorops.com');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getByRole('alert').textContent).toContain('https');
    expect(host.writes()).toEqual([]);
  });

  it('sem a chave de criptografia no servidor avisa e bloqueia o Salvar', async () => {
    setupHost(ADMIN, loadRoutes(EMPTY, false));
    renderAt('/ext/splunk-on-call/config');
    expect(await screen.findByText(/ENCRYPTION_KEY/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('erro ao carregar é inline, com volta para a visão geral', async () => {
    setupHost(ADMIN, { [`GET ${API}/config`]: new Error('falhou'), [`GET ${API}/members`]: {} });
    renderAt('/ext/splunk-on-call/config');
    expect(await screen.findByText('falhou')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Voltar para a visão geral' })).toBeTruthy();
  });
});

describe('etapas da configuração', () => {
  it('erro de validação em outra etapa abre essa etapa ao salvar', async () => {
    const host = setupHost(ADMIN, loadRoutes(CONFIGURED));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: /^Escalonamento/ }));
    const minutes = screen.getByLabelText('Minutos de diferença');
    await user.clear(minutes);
    await user.type(minutes, '999');
    await user.click(screen.getByRole('button', { name: /^Conexão/ }));
    expect(screen.queryByLabelText('Minutos de diferença')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(screen.getByText('Informe entre 0 e 720 minutos.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Escalonamento/ }).getAttribute('aria-current')).toBe('step');
    expect(host.writes()).toEqual([]);
  });

  it('Ativação fica na etapa Conexão', async () => {
    setupHost(ADMIN, loadRoutes(CONFIGURED));
    renderAt('/ext/splunk-on-call/config');
    expect(await screen.findByLabelText(/Integração ativa/)).toBeTruthy();
  });
});

describe('testar conexão', () => {
  it('envia o que está na tela e mostra o resultado em toast', async () => {
    const host = setupHost(ADMIN, { ...loadRoutes(EMPTY), [`POST ${API}/connection/test`]: { teams: 3 } });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.type(await screen.findByLabelText('API ID'), 'id-1');
    await user.type(screen.getByLabelText('API key'), 'key-2');
    await user.click(screen.getByRole('button', { name: 'Testar conexão' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Conexão ok: 3 time(s) encontrado(s) no Splunk.'));
    expect(host.writes()).toEqual([
      ['POST', `${API}/connection/test`, { apiUrl: 'https://api.victorops.com', apiId: 'id-1', apiKey: 'key-2' }],
    ]);
  });
});

describe('ajuda das credenciais', () => {
  it('ícone de info abre um modal explicando como gerar o API ID e a API key', async () => {
    setupHost(ADMIN, loadRoutes(EMPTY));
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config');
    await user.click(await screen.findByRole('button', { name: 'Como obter API ID' }));
    const dialog = screen.getByRole('dialog', { name: 'Como obter o API ID' });
    expect(dialog.textContent).toContain('Integrations > API');
    await user.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Como obter API key' }));
    expect(screen.getByRole('dialog').textContent).toContain('Generate Key');
  });
});

describe('time e política no Splunk', () => {
  const WITH_TEAM = { ...CONFIGURED, escalationPolicy: '', baseUsername: '', splunkTeamSlug: 'team-a' };
  const USERS = {
    users: [
      { username: 'ana', name: 'Ana Souza', verified: true },
      { username: 'bruno', name: '', verified: true },
    ],
  };
  const teamRoutes = {
    [`GET ${API}/policy/teams`]: { teams: [{ slug: 'team-a', name: 'Infra' }] },
    [`GET ${API}/splunk/team-users`]: USERS,
  };

  it('sem credenciais salvas mostra só o aviso', async () => {
    setupHost(ADMIN, loadRoutes(EMPTY));
    renderAt('/ext/splunk-on-call/config?step=team');
    expect(await screen.findByText(/Salve a conexão/)).toBeTruthy();
    expect(screen.queryByLabelText('Usuário base da política')).toBeNull();
  });

  it('usuário base vem da lista do time e é salvo na hora', async () => {
    const host = setupHost(ADMIN, { ...loadRoutes(WITH_TEAM), ...teamRoutes, [`PUT ${API}/base-user`]: { username: 'ana' } });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config?step=team');
    const select = await screen.findByLabelText('Usuário base da política');
    await screen.findByRole('option', { name: 'Ana Souza (ana)' });
    await user.selectOptions(select, 'ana');
    await waitFor(() => expect(host.writes()).toEqual([['PUT', `${API}/base-user`, { username: 'ana' }]]));
  });

  it('com time e usuário base: cria a política e passa a oferecer a atualização', async () => {
    const host = setupHost(ADMIN, {
      ...loadRoutes({ ...WITH_TEAM, baseUsername: 'ana' }),
      ...teamRoutes,
      [`POST ${API}/policy`]: { slug: 'pol-novo', created: true },
    });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config?step=team');
    await user.type(await screen.findByLabelText('Nome da política'), 'Minha policy');
    await user.click(screen.getByRole('button', { name: 'Criar política no Splunk' }));
    await waitFor(() =>
      expect(host.writes()).toEqual([
        ['POST', `${API}/policy`, { teamSlug: 'team-a', name: 'Minha policy', confirmReplace: false }],
      ]),
    );
    expect(await screen.findByRole('button', { name: 'Reaplicar passos' })).toBeTruthy();
    expect((screen.getByLabelText(/^Política de escalonamento/) as HTMLInputElement).value).toBe('pol-novo');
  });

  it('política adotada com passos manuais: pede confirmação e só então substitui', async () => {
    const conflict = Object.assign(new Error('A política tem passos que não foram criados pelo plugin.'), {
      body: { error: 'policy_has_custom_steps' },
    });
    const routes: Record<string, unknown> = {
      ...loadRoutes({ ...WITH_TEAM, baseUsername: 'ana' }),
      ...teamRoutes,
      [`POST ${API}/policy`]: conflict,
    };
    const host = setupHost(ADMIN, routes);
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config?step=team');
    const create = await screen.findByRole('button', { name: 'Criar política no Splunk' });
    // O servidor adota a política de mesmo nome e grava o slug antes de responder 409.
    Object.assign(routes, loadRoutes({ ...WITH_TEAM, baseUsername: 'ana', escalationPolicy: 'pol-adotada' }));
    await user.click(create);

    expect(await screen.findByText(/Os passos de pol-adotada serão substituídos/)).toBeTruthy();
    expect((screen.getByLabelText(/^Política de escalonamento/) as HTMLInputElement).value).toBe('pol-adotada');

    routes[`POST ${API}/policy`] = { slug: 'pol-adotada', created: false };
    await user.click(screen.getByRole('button', { name: 'Substituir' }));
    await waitFor(() => expect(screen.queryByText(/serão substituídos/)).toBeNull());
    expect(host.writes()).toEqual([
      ['POST', `${API}/policy`, { teamSlug: 'team-a', confirmReplace: false }],
      ['POST', `${API}/policy`, { teamSlug: 'team-a', confirmReplace: true }],
    ]);
  });

  it('com política: só aplica depois da confirmação; cancelar não envia', async () => {
    const host = setupHost(ADMIN, {
      ...loadRoutes({ ...CONFIGURED, splunkTeamSlug: 'team-a' }),
      ...teamRoutes,
      [`POST ${API}/policy`]: { slug: 'pol-abc', created: false },
    });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/config?step=team');
    await user.click(await screen.findByRole('button', { name: 'Reaplicar passos' }));
    expect(screen.getByText(/serão substituídos/)).toBeTruthy();
    const dialog = screen.getByRole('button', { name: 'Substituir' }).closest('.ui-dialog-actions') as HTMLElement;
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(host.writes()).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Reaplicar passos' }));
    await user.click(screen.getByRole('button', { name: 'Substituir' }));
    await waitFor(() =>
      expect(host.writes()).toEqual([['POST', `${API}/policy`, { teamSlug: 'team-a', confirmReplace: true }]]),
    );
  });
});

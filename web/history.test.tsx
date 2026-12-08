// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { registerWebSdk, type PermissionRequirement } from '@plantao365/web-sdk';
import { HistoryPage } from './HistoryPage';
import { RunDetailPage } from './RunDetailPage';
import { StatusPage } from './StatusPage';
import { PERMISSION, type Run, type RunDetail } from './types';

const API = '/api/extensions/splunk-on-call';

const run = (id: string, over: Partial<Run> = {}): Run => ({
  id,
  trigger: 'scheduled',
  status: 'success',
  changed: true,
  fallbackApplied: false,
  periodStart: '2026-12-02',
  periodEnd: '2026-12-04',
  requestedAt: '2026-12-02T09:00:00.000Z',
  startedAt: '2026-12-02T09:00:00.000Z',
  finishedAt: '2026-12-02T09:01:00.000Z',
  errorCode: null,
  errorMessage: null,
  counts: { created: 4, kept: 0, removed: 1, failed: 0, skipped: 0 },
  ...over,
});

const OK = run('r1');
const FAILED = run('r2', {
  status: 'failed',
  trigger: 'manual',
  changed: false,
  fallbackApplied: true,
  errorCode: 'auth',
  errorMessage: 'Splunk recusou o API ID ou a API key.',
  counts: { created: 0, kept: 0, removed: 0, failed: 0, skipped: 0 },
});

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

const ADMIN = [PERMISSION.manageConfig, PERMISSION.viewHistory, PERMISSION.runSync];

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/ext/splunk-on-call" element={<StatusPage />} />
        <Route path="/ext/splunk-on-call/history" element={<HistoryPage />} />
        <Route path="/ext/splunk-on-call/history/:id" element={<RunDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const activeStatus = (lastRun: Run | null) => ({
  [`GET ${API}/status`]: {
    available: true,
    configured: true,
    enabled: true,
    handoffOffsetMinutes: -15,
    horizonDays: 30,
    horizonEndsOn: '2027-01-02',
    lastRun,
    nextSyncAt: '2026-12-07T09:00:00.000Z',
  },
});

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('frescor da sincronização', () => {
  it('mostra o último sucesso; defasado vira alerta', async () => {
    setupHost(ADMIN, { [`GET ${API}/status`]: { ...activeStatus(OK)[`GET ${API}/status`], lastSuccessAt: '2026-12-02T09:00:00.000Z', stale: false } });
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText(/Última sincronização com sucesso/)).toBeTruthy();
    expect(screen.queryByText(/Sem sincronização com sucesso há mais de 12 horas/)).toBeNull();
    cleanup();
    setupHost(ADMIN, { [`GET ${API}/status`]: { ...activeStatus(OK)[`GET ${API}/status`], lastSuccessAt: '2026-12-01T01:00:00.000Z', stale: true } });
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText(/Sem sincronização com sucesso há mais de 12 horas/)).toBeTruthy();
  });
});

describe('histórico sem execução em andamento', () => {
  it('não lista execução em andamento nem oferece o filtro', async () => {
    setupHost(ADMIN, { [`GET ${API}/runs`]: { runs: [run('r9', { status: 'running', finishedAt: null }), OK] } });
    renderAt('/ext/splunk-on-call/history');
    await screen.findAllByText('Sucesso');
    expect(screen.queryByText('Em andamento')).toBeNull();
  });
});

describe('fila de sincronização', () => {
  const withQueue = (queue: unknown) =>
    setupHost(ADMIN, { [`GET ${API}/status`]: { ...activeStatus(OK)[`GET ${API}/status`], queue } });
  const queueTable = async () => within(await screen.findByRole('table', { name: 'Fila de sincronização' }));

  it('mostra só o que não terminou: processando e pendente, sem resultados antigos', async () => {
    withQueue({
      pending: { requestedAt: '2026-12-07T20:00:00.000Z', runsAt: '2026-12-07T20:02:00.000Z' },
      running: run('r3', { status: 'running', trigger: 'schedule-impact', finishedAt: null, requestedAt: '2026-12-07T19:50:00.000Z', startedAt: '2026-12-07T19:52:00.000Z' }),
    });
    renderAt('/ext/splunk-on-call');
    const table = await queueTable();
    const rows = table.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('Processando')).toBeTruthy();
    expect(rows[0]!.textContent).toContain('Iniciado em');
    expect(within(rows[1]!).getByText('Pendente')).toBeTruthy();
    expect(rows[1]!.textContent).toContain('Início previsto');
    expect(table.queryByText('Concluído')).toBeNull();
  });

  it('sem pedido nem execução em andamento: avisa que nada aguarda', async () => {
    withQueue({ pending: null, running: null });
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText(/Nada aguardando/)).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Fila de sincronização' })).toBeNull();
  });
});

describe('alerta de plantão de hoje', () => {
  const withOnCall = (onCall: unknown) =>
    setupHost(ADMIN, { [`GET ${API}/status`]: { ...activeStatus(OK)[`GET ${API}/status`], onCall } });

  it('sem plantão hoje e cobertura esvaziada: alerta com o motivo e o próximo plantão', async () => {
    withOnCall({ hasShiftToday: false, activeNow: false, nextShiftAt: '2026-12-10T21:00:00.000Z', coverageReleased: true });
    renderAt('/ext/splunk-on-call');
    const alert = (await screen.findByText(/Sem plantão ativo para hoje/)).closest('[role="alert"]') as HTMLElement;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('só o fallback é acionado');
    expect(alert.textContent).toContain('Próximo plantão:');
  });

  it('sem plantão hoje e nada na janela: avisa que não há plantão publicado', async () => {
    withOnCall({ hasShiftToday: false, activeNow: false, nextShiftAt: null, coverageReleased: false });
    renderAt('/ext/splunk-on-call');
    const alert = (await screen.findByText(/Sem plantão ativo para hoje/)).closest('[role="alert"]') as HTMLElement;
    expect(alert.textContent).toContain('Nenhum plantão publicado na janela de leitura');
  });

  it('com plantão hoje: sem alerta, só a confirmação', async () => {
    withOnCall({ hasShiftToday: true, activeNow: true, nextShiftAt: null, coverageReleased: false });
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText('Há plantão ativo agora.')).toBeTruthy();
    expect(screen.queryByText(/Sem plantão ativo para hoje/)).toBeNull();
  });
});

describe('parâmetros na tela inicial', () => {
  it('mostra a janela de leitura (dias e data final) e a troca da chamada', async () => {
    setupHost(ADMIN, activeStatus(OK));
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText(/próximos 30 dias \(enviada ao Splunk até 02\/01\/2027\)/)).toBeTruthy();
    expect(screen.getByText(/Troca da chamada:/).parentElement?.textContent).toContain('15 min antes do início do plantão.');
  });
});

describe('plantões além do limite do Splunk', () => {
  const status = (pending: { shifts: number; nextWindowAt: string | null } | undefined) => ({
    [`GET ${API}/status`]: {
      ...activeStatus(OK)[`GET ${API}/status`],
      horizonDays: 180,
      splunkMaxAheadDays: 90,
      pendingBeyondLimit: pending,
    },
  });

  it('mostra quantos plantões estão pendentes e quando o primeiro é agendado', async () => {
    setupHost(ADMIN, status({ shifts: 12, nextWindowAt: '2026-12-20T15:01:00.000Z' }));
    renderAt('/ext/splunk-on-call');
    const item = (await screen.findByText(/Além do limite do Splunk \(90 dias\)/)).parentElement;
    expect(item?.textContent).toContain('12 plantões pendentes');
    expect(item?.textContent).toContain('o primeiro é agendado em');
  });

  it('sem pendentes não mostra a linha', async () => {
    setupHost(ADMIN, status({ shifts: 0, nextWindowAt: null }));
    renderAt('/ext/splunk-on-call');
    await screen.findByText(/Janela de leitura da escala/);
    expect(screen.queryByText(/Além do limite do Splunk/)).toBeNull();
  });
});

describe('status com resultado da troca', () => {
  it('sucesso: diz que a troca foi aplicada e mostra o próximo ciclo', async () => {
    setupHost(ADMIN, activeStatus(OK));
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText(/A troca de quem recebe a chamada foi aplicada/)).toBeTruthy();
    expect(screen.getByText('Sucesso')).toBeTruthy();
    expect(screen.getByText(/Troca da chamada:/).parentElement?.textContent).toContain('15 min antes do início do plantão');
    expect(screen.getByText(/Próxima leitura da escala/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ver detalhes' })).toBeTruthy();
  });

  it('falha: diz que não foi possível trocar e avisa o fallback', async () => {
    setupHost(ADMIN, activeStatus(FAILED));
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText(/Não foi possível trocar quem recebe a chamada/)).toBeTruthy();
    expect(screen.getByText('Falhou')).toBeTruthy();
    expect(screen.getByText(/Splunk recusou o API ID/)).toBeTruthy();
    expect(screen.getByText(/fallback foram avisados/)).toBeTruthy();
  });

  it('sem execução ainda mostra a mensagem', async () => {
    setupHost(ADMIN, activeStatus(null));
    renderAt('/ext/splunk-on-call');
    expect(await screen.findByText('Nenhuma sincronização executada ainda.')).toBeTruthy();
  });

  it('Sincronizar agora e Testar conexão chamam a API e atualizam a tela', async () => {
    const host = setupHost(ADMIN, {
      ...activeStatus(OK),
      [`POST ${API}/sync`]: { run: OK },
      [`POST ${API}/test`]: { ok: false, code: 'auth', message: 'Splunk recusou o API ID ou a API key.' },
    });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call');
    await user.click(await screen.findByRole('button', { name: 'Testar conexão' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Splunk recusou o API ID ou a API key.'));
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }));
    await waitFor(() => expect(host.writes().map(([m, p]) => `${m} ${p}`)).toEqual([`POST ${API}/test`, `POST ${API}/sync`]));
  });

  it('Testar conexão ok exibe toast de sucesso', async () => {
    setupHost(ADMIN, {
      ...activeStatus(OK),
      [`POST ${API}/test`]: { ok: true, code: null, message: 'Conexão com o Splunk On-Call ok.' },
    });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call');
    await user.click(await screen.findByRole('button', { name: 'Testar conexão' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Conexão com o Splunk On-Call ok.'));
    expect(screen.queryByText('Conexão com o Splunk On-Call ok.')).toBeNull();
  });

  it('quem não tem sync:run não vê os botões', async () => {
    setupHost([PERMISSION.viewHistory], activeStatus(OK));
    renderAt('/ext/splunk-on-call');
    await screen.findByText('Sucesso');
    expect(screen.queryByRole('button', { name: 'Testar conexão' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sincronizar agora' })).toBeNull();
  });
});

describe('histórico', () => {
  it('lista as execuções, filtra por resultado e mostra a contagem', async () => {
    setupHost(ADMIN, { [`GET ${API}/runs`]: { runs: [OK, FAILED] } });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/history');
    const table = await screen.findByRole('table', { name: 'Sincronizações' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(screen.getByText(/2 de 2 registros/)).toBeTruthy();

    await user.selectOptions(screen.getByLabelText('Resultado'), 'failed');
    expect(within(table).getAllByRole('row')).toHaveLength(2);
    expect(within(table).getByText(/recusou o API ID/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    expect(within(table).getAllByRole('row')).toHaveLength(3);
  });

  it('busca textual e vazio do filtro', async () => {
    setupHost(ADMIN, { [`GET ${API}/runs`]: { runs: [OK, FAILED] } });
    const user = userEvent.setup();
    renderAt('/ext/splunk-on-call/history');
    await screen.findByRole('table', { name: 'Sincronizações' });
    await user.type(screen.getByPlaceholderText(/Buscar por origem/), 'zzz');
    expect(screen.getByText('Nenhum registro encontrado para os filtros aplicados.')).toBeTruthy();
  });

  it('sem execuções mostra o EmptyState, sem barra de filtro', async () => {
    setupHost(ADMIN, { [`GET ${API}/runs`]: { runs: [] } });
    renderAt('/ext/splunk-on-call/history');
    expect(await screen.findByText('Nenhuma sincronização executada ainda.')).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Buscar por origem/)).toBeNull();
  });

  it('erro de carregamento é inline', async () => {
    setupHost(ADMIN, { [`GET ${API}/runs`]: new Error('falhou') });
    renderAt('/ext/splunk-on-call/history');
    expect(await screen.findByText('falhou')).toBeTruthy();
  });
});

describe('detalhe da execução', () => {
  const detail: RunDetail = {
    ...run('r3', { status: 'partial' }),
    errorMessage: '1 de 2 itens não puderam ser aplicados.',
    assignments: [
      { start: '2026-12-03T09:00:00.000Z', end: '2026-12-03T21:00:00.000Z', userName: 'Ana', splunkUsername: 'ana', action: 'created' },
      { start: '2026-12-03T21:00:00.000Z', end: '2026-12-04T09:00:00.000Z', userName: 'Bia', splunkUsername: null, action: 'failed', error: 'Usuário não encontrado no Splunk (pelo e-mail).' },
    ],
  };

  it('mostra cada turno com a ação e o erro', async () => {
    setupHost(ADMIN, { [`GET ${API}/runs/r3`]: { run: detail } });
    renderAt('/ext/splunk-on-call/history/r3');
    const table = await screen.findByRole('table', { name: 'Turnos processados' });
    expect(within(table).getByText('Criado')).toBeTruthy();
    expect(within(table).getByText('Usuário não encontrado no Splunk (pelo e-mail).')).toBeTruthy();
    expect(screen.getByText('Parcial')).toBeTruthy();
  });

  it('execução inexistente mostra mensagem e volta para o histórico', async () => {
    setupHost(ADMIN, { [`GET ${API}/runs/x`]: new Error('Execução não encontrada.') });
    renderAt('/ext/splunk-on-call/history/x');
    expect(await screen.findByText('Execução não encontrada.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Voltar para o histórico' })).toBeTruthy();
  });
});

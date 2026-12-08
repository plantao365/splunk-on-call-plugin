import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, EmptyState, FormSection, PageHeader, Pagination, toast, usePagination, usePermissions } from '@plantao365/web-sdk';
import {
  apiPath,
  formatDateTime,
  formatDay,
  handoffText,
  PERMISSION,
  runPath,
  runSummary,
  QUEUE_LABEL,
  STATUS_LABEL,
  tabPath,
  TRIGGER_LABEL,
  type ConfigStep,
  type Run,
  type SplunkConfig,
  type SplunkStatus,
} from './types';
import { SETUP_TEXTS as T, type StepState } from './setup-texts';

/** Intervalo de atualização da fila enquanto há atividade. */
const QUEUE_POLL_MS = 5000;

interface TestResult {
  ok: boolean;
  message: string;
}

interface SetupStep {
  id: ConfigStep | 'activation';
  title: string;
  state: StepState;
  detail: string;
  to: string;
}

/** Etapas da preparação, na ordem em que a configuração é feita; a ativação fecha a lista. */
export function setupSteps(config: SplunkConfig): SetupStep[] {
  const connected = config.apiUrl !== '' && config.secrets.apiId.set && config.secrets.apiKey.set;
  const policyReady = config.splunkTeamSlug !== '' && config.baseUsername !== '' && config.escalationPolicy !== '';
  const fallbacks = config.fallbackUserIds.length;
  return [
    {
      id: 'conn',
      title: T.titles.conn,
      state: connected ? 'ok' : 'todo',
      detail: connected ? T.details.connOk : T.details.connTodo,
      to: tabPath('config', 'conn'),
    },
    {
      id: 'team',
      title: T.titles.team,
      state: !policyReady ? 'todo' : config.routingKeyLinked ? 'ok' : config.enabled ? 'warn' : 'todo',
      detail: !policyReady
        ? T.details.teamTodo
        : config.routingKeyLinked
          ? T.details.teamOk(config.splunkTeamName)
          : config.enabled
            ? T.details.teamNoKey(config.splunkTeamName)
            : T.details.teamKeyPending(config.splunkTeamName),
      to: tabPath('config', 'team'),
    },
    {
      id: 'rot',
      title: T.titles.rot,
      state: config.rotationSlug === '' ? 'todo' : config.rotationOutdated ? 'warn' : 'ok',
      detail:
        config.rotationSlug === ''
          ? T.details.rotTodo
          : config.rotationOutdated
            ? T.details.rotOutdated
            : T.details.rotOk,
      to: tabPath('config', 'rot'),
    },
    {
      id: 'esc',
      title: T.titles.esc,
      state: fallbacks > 0 ? 'ok' : 'todo',
      detail: fallbacks > 0 ? T.details.escOk(fallbacks, config.fallbackDelayMinutes) : T.details.escTodo,
      to: tabPath('config', 'esc'),
    },
    {
      id: 'activation',
      title: T.titles.activation,
      state: config.enabled ? 'ok' : 'todo',
      detail: config.enabled ? T.details.activationOk : T.details.activationTodo,
      to: tabPath('config', 'conn'),
    },
  ];
}

/** Visão geral: resultado da última troca, preparação da integração e ações manuais. */
export function StatusPage() {
  const { can } = usePermissions();
  const canConfigure = can(PERMISSION.manageConfig);
  const canRun = can(PERMISSION.runSync);
  const [status, setStatus] = useState<SplunkStatus | null>(null);
  const [config, setConfig] = useState<SplunkConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [testing, setTesting] = useState(false);
  const busy = syncing || testing;

  const load = (signal?: AbortSignal) =>
    api
      .get<SplunkStatus>(apiPath('/status'), signal)
      .then(setStatus)
      .catch((err: unknown) => {
        if (signal?.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível carregar o status.');
      });

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  // Enquanto há pedido aguardando ou execução em andamento, a fila se atualiza sozinha.
  const active = Boolean(status?.queue?.pending) || status?.queue?.recent[0]?.status === 'running';
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void load(), QUEUE_POLL_MS);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(() => {
    if (!canConfigure) return;
    const controller = new AbortController();
    api
      .get<{ config: SplunkConfig }>(apiPath('/config'), controller.signal)
      .then((r) => setConfig(r.config))
      .catch(() => undefined);
    return () => controller.abort();
  }, [canConfigure]);

  const testConnection = async () => {
    setTesting(true);
    try {
      const result = await api.post<TestResult>(apiPath('/test'), {}, { silentSuccess: true });
      if (result.ok) toast.success(result.message);
      else toast.error(result.message);
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setTesting(false);
    }
  };

  const syncNow = async () => {
    setSyncing(true);
    try {
      await api.post<{ run: Run }>(apiPath('/sync'), {}, { successMessage: 'Sincronização concluída.' });
      await load();
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setSyncing(false);
    }
  };

  const queueRuns = status?.queue?.recent ?? [];
  const pager = usePagination(queueRuns, 'queue');
  const last = status?.lastRun ?? null;
  const ready = Boolean(status?.available && status.configured);
  const steps = config ? setupSteps(config) : [];
  const done = steps.filter((s) => s.state === 'ok').length;

  return (
    <>
      <PageHeader
        title="Visão geral"
        description="Situação da integração e o que falta para ela funcionar."
        action={
          canRun && ready ? (
            <button
              type="button"
              className={`btn primary${syncing ? ' splunk-btn-loading' : ''}`}
              disabled={busy || !status?.enabled}
              aria-busy={syncing}
              onClick={() => void syncNow()}
            >
              {syncing && <span className="splunk-spinner" aria-hidden="true" />}
              {syncing ? 'Sincronizando…' : 'Sincronizar agora'}
            </button>
          ) : undefined
        }
      />
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {status && !status.available && (
        <p className="alert" role="alert">
          Integração indisponível: a chave de criptografia não está configurada no servidor.
        </p>
      )}
      {status?.available && !status.configured && (
        <EmptyState
          action={
            canConfigure ? (
              <Link to={tabPath('config', 'conn')} className="btn primary">
                Configurar
              </Link>
            ) : undefined
          }
        >
          Integração não configurada. Informe o endereço, as credenciais, a política e o usuário base do Splunk On-Call.
        </EmptyState>
      )}
      {status?.available && status.configured && (
        <FormSection title="Situação da integração" description="Como a chamada é trocada e quando a escala é lida.">
          <p role="status">
            {status.enabled
              ? 'Integração ativa.'
              : 'Credenciais configuradas, mas a integração está desativada.'}
          </p>
          {status.horizonDays !== undefined && (
            <ul className="splunk-params" aria-label="Parâmetros considerados na sincronização">
              <li>
                <strong>Janela de leitura da escala:</strong> próximos {status.horizonDays}{' '}
                {status.horizonDays === 1 ? 'dia' : 'dias'}
                {status.horizonEndsOn ? ` (até ${formatDay(status.horizonEndsOn)})` : ''}. Plantões depois dessa data só são enviados
                ao Splunk quando entrarem na janela.
              </li>
              {status.handoffOffsetMinutes !== undefined && (
                <li>
                  <strong>Troca da chamada:</strong> {handoffText(status.handoffOffsetMinutes)}.
                </li>
              )}
            </ul>
          )}
          {status.enabled && status.onCall && !status.onCall.hasShiftToday && (
            <p className="alert splunk-alert" role="alert">
              <span className="splunk-alert__icon" aria-hidden="true">
                ⚠
              </span>
              <span>
                Sem plantão ativo para hoje: nenhum plantão publicado cobre esta data.{' '}
                {status.onCall.coverageReleased
                  ? 'A cobertura do Splunk foi esvaziada e só o fallback é acionado.'
                  : 'Confira se há alguém de plantão no Splunk.'}
                {status.onCall.nextShiftAt ? ` Próximo plantão: ${formatDateTime(status.onCall.nextShiftAt)}.` : ' Nenhum plantão publicado na janela de leitura.'}
              </span>
            </p>
          )}
          {status.enabled && status.onCall?.hasShiftToday && (
            <p className="muted" role="status">
              {status.onCall.activeNow ? 'Há plantão ativo agora.' : 'Há plantão publicado para hoje.'}
            </p>
          )}
          {status.enabled && status.stale && (
            <p className="alert" role="alert">
              Sem sincronização com sucesso há mais de 12 horas
              {status.lastSuccessAt ? ` (última: ${formatDateTime(status.lastSuccessAt)})` : ''}. A chamada pode estar indo para a
              pessoa errada: confira o histórico.
            </p>
          )}
          {status.enabled && !status.stale && status.lastSuccessAt && (
            <p className="muted">Última sincronização com sucesso: {formatDateTime(status.lastSuccessAt)}</p>
          )}
          {status.enabled && status.nextSyncAt && (
            <p className="muted">Próxima leitura da escala: {formatDateTime(status.nextSyncAt)}</p>
          )}
          {syncing && (
            <p className="muted" role="status">
              Lendo a escala e atualizando o Splunk On-Call. Isso pode levar alguns segundos.
            </p>
          )}
          {canRun && (
            <span className="splunk-inline">
              <button type="button" className="btn sm" disabled={busy} aria-busy={testing} onClick={() => void testConnection()}>
                {testing ? 'Testando…' : 'Testar conexão'}
              </button>
            </span>
          )}
        </FormSection>
      )}
      {canConfigure && config && (
        <FormSection title={T.sectionTitle} description={T.sectionDescription(done, steps.length)}>
          <ul className="splunk-steps" aria-label={T.listLabel}>
            {steps.map((s) => {
              const action = s.state === 'ok' ? T.actionDone : T.actionFix;
              return (
                <li key={s.id} className="splunk-step">
                  <span className={`splunk-badge splunk-badge--step-${s.state}`}>{T.stateLabel[s.state]}</span>
                  <span className="splunk-step-text">
                    <strong>{s.title}</strong>
                    <span className="muted">{s.detail}</span>
                  </span>
                  <Link to={s.to} className="btn sm" aria-label={`${action} ${s.title}`}>
                    {action}
                  </Link>
                </li>
              );
            })}
            <li className="splunk-step">
              <span className="splunk-badge splunk-badge--neutral">{T.optionalLabel}</span>
              <span className="splunk-step-text">
                <strong>{T.titles.members}</strong>
                <span className="muted">{T.details.members}</span>
              </span>
              <Link to={tabPath('members')} className="btn sm" aria-label={`${T.actionDone} ${T.titles.members}`}>
                {T.actionDone}
              </Link>
            </li>
          </ul>
        </FormSection>
      )}
      {status?.available && status.configured && status.queue && (
        <FormSection
          title="Fila de sincronização"
          description="Pedidos das últimas 24 horas: mudanças na escala aguardam um intervalo, são processadas e vão para o histórico."
        >
          {status.queue.pending === null && status.queue.recent.length === 0 ? (
            <p className="muted">Nenhum evento de sincronização nas últimas 24 horas.</p>
          ) : (
            <div className="ui-table-wrap">
              <table className="ui-table" aria-label="Fila de sincronização">
                <thead>
                  <tr>
                    <th scope="col">Situação</th>
                    <th scope="col">Origem</th>
                    <th scope="col">Criado em</th>
                    <th scope="col">Finalizado em</th>
                    <th scope="col">
                      <span className="sr-only">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {status.queue.pending && (
                    <tr>
                      <td>
                        <span className="splunk-badge splunk-badge--pending">Pendente</span>
                      </td>
                      <td>{TRIGGER_LABEL['schedule-impact']}</td>
                      <td>{formatDateTime(status.queue.pending.requestedAt)}</td>
                      <td className="muted">Início previsto: {formatDateTime(status.queue.pending.runsAt)}</td>
                      <td />
                    </tr>
                  )}
                  {pager.slice.map((run) => (
                    <tr key={run.id}>
                      <td>
                        <span className={`splunk-badge splunk-badge--${run.status}`}>{QUEUE_LABEL[run.status]}</span>
                      </td>
                      <td>{TRIGGER_LABEL[run.trigger]}</td>
                      <td>{formatDateTime(run.requestedAt)}</td>
                      <td>{run.finishedAt ? formatDateTime(run.finishedAt) : <span className="muted">Em andamento desde {formatDateTime(run.startedAt)}</span>}</td>
                      <td className="ui-col-actions">
                        <Link to={runPath(run.id)} className="btn sm" aria-label="Ver detalhes da execução">
                          Ver
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {queueRuns.length > 0 && (
            <Pagination
              total={queueRuns.length}
              filtered={queueRuns.length}
              page={pager.page}
              pages={pager.pages}
              pageSize={pager.pageSize}
              onPage={pager.setPage}
              onPageSize={pager.setPageSize}
            />
          )}
        </FormSection>
      )}
      {status?.available && status.configured && (
        <FormSection title="Última sincronização">
          {last ? (
            <>
              <div className="ui-table-wrap">
                <table className="ui-table" aria-label="Última sincronização">
                  <thead>
                    <tr>
                      <th scope="col">Quando</th>
                      <th scope="col">Origem</th>
                      <th scope="col">Resultado</th>
                      <th scope="col">Detalhe</th>
                      <th scope="col">
                        <span className="sr-only">Ações</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>{formatDateTime(last.startedAt)}</td>
                      <td>{TRIGGER_LABEL[last.trigger]}</td>
                      <td>
                        <span className={`splunk-badge splunk-badge--${last.status}`}>{STATUS_LABEL[last.status]}</span>
                      </td>
                      <td>
                        {last.status === 'running'
                          ? ''
                          : last.status === 'success' || last.status === 'partial'
                            ? last.changed
                              ? 'A troca de quem recebe a chamada foi aplicada. '
                              : ''
                            : 'Não foi possível trocar quem recebe a chamada. '}
                        {runSummary(last)}
                      </td>
                      <td className="ui-col-actions">
                        <Link to={runPath(last.id)} className="btn sm" aria-label="Ver detalhes">
                          Ver
                        </Link>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              {last.fallbackApplied && <p className="muted">Os usuários de fallback foram avisados por e-mail.</p>}
            </>
          ) : (
            <p className="muted">Nenhuma sincronização executada ainda.</p>
          )}
          <p className="splunk-link-row">
            <Link to={tabPath('history')} className="btn sm">
              Histórico de sincronizações
            </Link>
          </p>
        </FormSection>
      )}
    </>
  );
}

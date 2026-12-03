import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, EmptyState, FormSection, PageHeader, toast, usePermissions } from '@plantao365/web-sdk';
import {
  apiPath,
  formatDateTime,
  handoffText,
  PERMISSION,
  runPath,
  runSummary,
  STATUS_LABEL,
  tabPath,
  TRIGGER_LABEL,
  type ConfigStep,
  type Run,
  type SplunkConfig,
  type SplunkStatus,
} from './types';

interface TestResult {
  ok: boolean;
  message: string;
}

type StepState = 'ok' | 'warn' | 'todo';

interface SetupStep {
  id: ConfigStep | 'activation';
  title: string;
  state: StepState;
  detail: string;
  to: string;
}

const STATE_LABEL: Record<StepState, string> = { ok: 'Concluída', warn: 'Atenção', todo: 'Pendente' };

/** Etapas da preparação, na ordem em que a configuração é feita; a ativação fecha a lista. */
export function setupSteps(config: SplunkConfig): SetupStep[] {
  const connected = config.apiUrl !== '' && config.secrets.apiId.set && config.secrets.apiKey.set;
  const policyReady = config.splunkTeamSlug !== '' && config.baseUsername !== '' && config.escalationPolicy !== '';
  const fallbacks = config.fallbackUserIds.length;
  return [
    {
      id: 'conn',
      title: 'Conexão',
      state: connected ? 'ok' : 'todo',
      detail: connected ? 'Endereço, API ID e API key salvos.' : 'Informe o endereço e as credenciais da API.',
      to: tabPath('config', 'conn'),
    },
    {
      id: 'team',
      title: 'Time e política',
      state: policyReady ? 'ok' : 'todo',
      detail: policyReady
        ? `Política ${config.escalationPolicy} no time ${config.splunkTeamSlug}.`
        : 'Escolha o time e o usuário base, e crie a política.',
      to: tabPath('config', 'team'),
    },
    {
      id: 'rot',
      title: 'Rotação',
      state: config.rotationSlug === '' ? 'todo' : config.rotationOutdated ? 'warn' : 'ok',
      detail:
        config.rotationSlug === ''
          ? 'A rotação ainda não foi criada no Splunk.'
          : config.rotationOutdated
            ? 'Os horários da escala mudaram: a rotação no Splunk está desatualizada.'
            : `Rotação ${config.rotationSlug} em dia com a escala.`,
      to: tabPath('config', 'rot'),
    },
    {
      id: 'esc',
      title: 'Escalonamento',
      state: fallbacks > 0 ? 'ok' : 'todo',
      detail:
        fallbacks > 0
          ? `${fallbacks} ${fallbacks === 1 ? 'pessoa' : 'pessoas'} no fallback, após ${config.fallbackDelayMinutes} min.`
          : 'Nenhuma pessoa escolhida para o fallback.',
      to: tabPath('config', 'esc'),
    },
    {
      id: 'activation',
      title: 'Ativação',
      state: config.enabled ? 'ok' : 'todo',
      detail: config.enabled ? 'Integração ativa para esta equipe.' : 'Ative quando as etapas acima estiverem prontas.',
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
  const [busy, setBusy] = useState(false);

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
    setBusy(true);
    try {
      const result = await api.post<TestResult>(apiPath('/test'), {}, { silentSuccess: true });
      if (result.ok) toast.success(result.message);
      else toast.error(result.message);
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

  const syncNow = async () => {
    setBusy(true);
    try {
      await api.post<{ run: Run }>(apiPath('/sync'), {}, { successMessage: 'Sincronização concluída.' });
      await load();
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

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
            <button type="button" className="btn primary" disabled={busy || !status?.enabled} onClick={() => void syncNow()}>
              Sincronizar agora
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
              ? `Integração ativa${status.handoffOffsetMinutes === undefined ? '' : `: a chamada troca ${handoffText(status.handoffOffsetMinutes)}`}.`
              : 'Credenciais configuradas, mas a integração está desativada.'}
          </p>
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
          {canRun && (
            <span className="splunk-inline">
              <button type="button" className="btn sm" disabled={busy} onClick={() => void testConnection()}>
                Testar conexão
              </button>
            </span>
          )}
        </FormSection>
      )}
      {canConfigure && config && (
        <FormSection
          title="Preparação da integração"
          description={`${done} de ${steps.length} etapas concluídas. Cada etapa leva à tela onde ela é feita.`}
        >
          <ul className="splunk-steps" aria-label="Etapas da preparação">
            {steps.map((s) => (
              <li key={s.id} className="splunk-step">
                <span className={`splunk-badge splunk-badge--step-${s.state}`}>{STATE_LABEL[s.state]}</span>
                <span className="splunk-step-text">
                  <strong>{s.title}</strong>
                  <span className="muted">{s.detail}</span>
                </span>
                <Link to={s.to} className="btn sm" aria-label={`${s.state === 'ok' ? 'Abrir' : 'Resolver'} ${s.title}`}>
                  {s.state === 'ok' ? 'Abrir' : 'Resolver'}
                </Link>
              </li>
            ))}
            <li className="splunk-step">
              <span className="splunk-badge">Opcional</span>
              <span className="splunk-step-text">
                <strong>Membros</strong>
                <span className="muted">Confira quem já está vinculado ao Splunk e convide quem falta.</span>
              </span>
              <Link to={tabPath('members')} className="btn sm" aria-label="Abrir Membros">
                Abrir
              </Link>
            </li>
          </ul>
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
                        {last.status === 'success' || last.status === 'partial'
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

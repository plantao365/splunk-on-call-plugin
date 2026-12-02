import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, EmptyState, PluginPage, usePermissions } from '@plantao365/web-sdk';
import {
  apiPath,
  handoffText,
  CONFIG_PATH,
  formatDateTime,
  HISTORY_PATH,
  PERMISSION,
  runPath,
  runSummary,
  STATUS_LABEL,
  TRIGGER_LABEL,
  type Run,
  type SplunkStatus,
} from './types';

interface TestResult {
  ok: boolean;
  message: string;
}

/** Status da integração: resultado da última troca, próximo ciclo e ações manuais. */
export function StatusPage() {
  const { can } = usePermissions();
  const canConfigure = can(PERMISSION.manageConfig);
  const canRun = can(PERMISSION.runSync);
  const [status, setStatus] = useState<SplunkStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);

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

  const testConnection = async () => {
    setBusy(true);
    setTest(null);
    try {
      setTest(await api.post<TestResult>(apiPath('/test'), {}, { silentSuccess: true }));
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

  const configure = canConfigure ? (
    <Link to={CONFIG_PATH} className="btn primary">
      Configurar
    </Link>
  ) : undefined;

  const last = status?.lastRun ?? null;

  return (
    <PluginPage
      title="Splunk On-Call"
      description="Quem recebe a chamada conforme a escala de plantão."
      action={configure}
    >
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
        <EmptyState action={configure}>
          Integração não configurada. Informe o endereço, as credenciais, a política e o usuário base do Splunk On-Call.
        </EmptyState>
      )}
      {status?.available && status.configured && (
        <section aria-label="Situação da integração" className="splunk-status">
          <p role="status">
            {status.enabled
              ? `Integração ativa${status.handoffOffsetMinutes === undefined ? '' : `: a chamada troca ${handoffText(status.handoffOffsetMinutes)}`}.`
              : 'Credenciais configuradas, mas a integração está desativada.'}
          </p>
          {status.enabled && status.nextSyncAt && (
            <p>Próxima leitura da escala: {formatDateTime(status.nextSyncAt)}</p>
          )}
          {last ? (
            <div aria-label="Última sincronização">
              <h2>Última sincronização</h2>
              <p>
                <span className={`splunk-badge splunk-badge--${last.status}`}>{STATUS_LABEL[last.status]}</span>{' '}
                {TRIGGER_LABEL[last.trigger]} em {formatDateTime(last.startedAt)}
              </p>
              <p>
                {last.status === 'success' || last.status === 'partial'
                  ? last.changed
                    ? 'A troca de quem recebe a chamada foi aplicada. '
                    : ''
                  : 'Não foi possível trocar quem recebe a chamada. '}
                {runSummary(last)}
              </p>
              {last.fallbackApplied && <p>Os usuários de fallback foram avisados por e-mail.</p>}
              <Link to={runPath(last.id)}>Ver detalhes</Link>
            </div>
          ) : (
            <p>Nenhuma sincronização executada ainda.</p>
          )}
          <p>
            <Link to={HISTORY_PATH}>Histórico de sincronizações</Link>
          </p>
          {canRun && (
            <div className="ui-actions">
              <button type="button" className="btn" disabled={busy} onClick={() => void testConnection()}>
                Testar conexão
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy || !status.enabled}
                onClick={() => void syncNow()}
              >
                Sincronizar agora
              </button>
            </div>
          )}
          {test && (
            <p role={test.ok ? 'status' : 'alert'} className={test.ok ? undefined : 'alert'}>
              {test.message}
            </p>
          )}
        </section>
      )}
    </PluginPage>
  );
}

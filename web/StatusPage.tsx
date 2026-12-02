import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, EmptyState, FormSection, PluginPage, usePermissions } from '@plantao365/web-sdk';
import {
  apiPath,
  handoffText,
  CONFIG_PATH,
  MEMBERS_PATH,
  REMINDERS_TAB_PATH,
  ROTATION_PATH,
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
    <>
      <Link to={MEMBERS_PATH} className="btn">
        Membros
      </Link>
      <Link to={ROTATION_PATH} className="btn">
        Rotação
      </Link>
      <Link to={REMINDERS_TAB_PATH} className="btn">
        Avisos
      </Link>
      <Link to={CONFIG_PATH} className="btn primary">
        Configurar
      </Link>
    </>
  ) : undefined;

  const last = status?.lastRun ?? null;
  const ready = Boolean(status?.available && status.configured);
  const actions =
    canRun && ready ? (
      <div className="splunk-actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void testConnection()}>
          Testar conexão
        </button>
        <button type="button" className="btn" disabled={busy || !status?.enabled} onClick={() => void syncNow()}>
          Sincronizar agora
        </button>
        {configure}
      </div>
    ) : configure ? (
      <div className="splunk-actions">{configure}</div>
    ) : undefined;

  return (
    <PluginPage
      title="Splunk On-Call"
      description="Quem recebe a chamada conforme a escala de plantão."
      action={actions}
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
      {test && (
        <p role={test.ok ? 'status' : 'alert'} className={test.ok ? 'status' : 'alert'}>
          {test.message}
        </p>
      )}
      {status?.available && status.configured && (
        <>
          <FormSection title="Situação da integração" description="Como a chamada é trocada e quando a escala é lida.">
<div>
            <p role="status">
              {status.enabled
                ? `Integração ativa${status.handoffOffsetMinutes === undefined ? '' : `: a chamada troca ${handoffText(status.handoffOffsetMinutes)}`}.`
                : 'Credenciais configuradas, mas a integração está desativada.'}
            </p>
            {status.enabled && status.nextSyncAt && (
              <p className="muted">Próxima leitura da escala: {formatDateTime(status.nextSyncAt)}</p>
            )}
          </div>
</FormSection>
          <FormSection title="Última sincronização">
<div>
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
                          <span className={`splunk-badge splunk-badge--${last.status}`}>
                            {STATUS_LABEL[last.status]}
                          </span>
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
              <Link to={HISTORY_PATH} className="btn sm">
                Histórico de sincronizações
              </Link>
            </p>
          </div>
</FormSection>
        </>
      )}
    </PluginPage>
  );
}

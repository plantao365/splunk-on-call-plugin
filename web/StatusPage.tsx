import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, EmptyState, PluginPage, usePermissions } from '@plantao365/web-sdk';
import { apiPath, CONFIG_PATH, PERMISSION, type SplunkStatus } from './types';

/** Status da integração da equipe ativa. Ciclos e histórico entram nas próximas etapas. */
export function StatusPage() {
  const canConfigure = usePermissions().can(PERMISSION.manageConfig);
  const [status, setStatus] = useState<SplunkStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<SplunkStatus>(apiPath('/status'), controller.signal)
      .then(setStatus)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível carregar o status.');
      });
    return () => controller.abort();
  }, []);

  const configure = canConfigure ? (
    <Link to={CONFIG_PATH} className="btn primary">
      Configurar
    </Link>
  ) : undefined;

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
          Integração não configurada. Informe o endereço e as credenciais do Splunk On-Call.
        </EmptyState>
      )}
      {status?.available && status.configured && (
        <p role="status">
          {status.enabled
            ? 'Integração ativa. A sincronização e o histórico chegam na próxima etapa.'
            : 'Credenciais configuradas, mas a integração está desativada.'}
        </p>
      )}
    </PluginPage>
  );
}

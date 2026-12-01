import { useEffect, useState } from 'react';
import { api, EmptyState, PluginPage } from '@plantao365/web-sdk';
import { apiPath, type SplunkStatus } from './types';

/** Status da integração. Esqueleto: cartão de conexão, ciclo, histórico e configuração vêm depois. */
export function StatusPage() {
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

  return (
    <PluginPage title="Splunk On-Call" description="Quem recebe a chamada conforme a escala de plantão.">
      {error && <p role="alert">{error}</p>}
      {status && !status.available && (
        <p role="alert">Integração indisponível: a chave de criptografia não está configurada no servidor.</p>
      )}
      {status?.available && !status.configured && (
        <EmptyState>Integração não configurada. Configure as credenciais do Splunk On-Call.</EmptyState>
      )}
    </PluginPage>
  );
}

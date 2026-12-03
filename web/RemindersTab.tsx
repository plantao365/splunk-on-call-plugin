import { useEffect, useState } from 'react';
import { api } from '@plantao365/web-sdk';
import { RemindersList } from './RemindersList';
import { apiPath, type ReminderRule, type SplunkConfig } from './types';

/** Aba Avisos: carrega as regras da configuração e entrega a listagem (formulário em rota própria). */
export function RemindersTab() {
  const [rules, setRules] = useState<ReminderRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ config: SplunkConfig }>(apiPath('/config'), controller.signal)
      .then((r) => setRules(r.config.reminders))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível carregar os avisos.');
      });
    return () => controller.abort();
  }, []);

  if (error) {
    return (
      <p className="alert" role="alert">
        {error}
      </p>
    );
  }
  if (!rules) {
    return (
      <p className="status" role="status">
        Carregando…
      </p>
    );
  }
  return <RemindersList rules={rules} onChange={setRules} />;
}

/** Rotas do plugin em /ext/splunk-on-call (declaradas em index.tsx). Um único item de menu; o resto são abas. */
export const SPLUNK_PATH = '/ext/splunk-on-call';

/** Aba de horários do plantão no cadastro de escala do Plantão365. */
export const SCHEDULE_TIMES_PATH = '/schedule-admin?tab=times';
export const SCHEDULE_PATH = '/schedule-admin';

export type TabId = 'overview' | 'config' | 'members' | 'reminders' | 'history';
export type ConfigStep = 'conn' | 'team' | 'esc' | 'rot' | 'review' | 'sync';

/** Caminho de uma aba (e, na configuração, de uma etapa); a visão geral é a raiz sem query. */
export const tabPath = (tab: TabId, step?: ConfigStep): string => {
  if (tab === 'overview') return SPLUNK_PATH;
  const query = new URLSearchParams({ tab });
  if (tab === 'config' && step) query.set('step', step);
  return `${SPLUNK_PATH}?${query.toString()}`;
};

export const REMINDER_NEW_PATH = `${SPLUNK_PATH}/reminders/new`;
export const REMINDER_SENT_PATH = `${SPLUNK_PATH}/reminders/sent`;
export const reminderPath =(key: string) => `${SPLUNK_PATH}/reminders/${key}`;
export const runPath = (id: string) => `${SPLUNK_PATH}/history/${id}`;

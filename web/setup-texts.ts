import type { SplunkConfig } from './types';

/** Textos da preparação da integração (Visão geral), centralizados para revisão e ajuste. */
export type StepState = 'ok' | 'warn' | 'todo';

export const SETUP_TEXTS = {
  sectionTitle: 'Preparação da integração',
  sectionDescription: (done: number, total: number) =>
    `${done} de ${total} etapas concluídas. Cada etapa leva à tela onde ela é feita.`,
  listLabel: 'Etapas da preparação',
  stateLabel: {
    ok: 'Concluída',
    warn: 'Atenção',
    todo: 'Pendente',
  } satisfies Record<StepState, string>,
  optionalLabel: 'Opcional',
  actionDone: 'Abrir',
  actionFix: 'Resolver',
  titles: {
    conn: 'Conexão',
    team: 'Time e pessoas',
    esc: 'Escalonamento',
    rot: 'Modo de chamada',
    review: 'Revisar e ativar',
    members: 'Membros',
  },
  details: {
    connOk: 'Endereço, API ID e API key salvos.',
    connTodo: 'Informe o endereço e as credenciais da API.',
    teamOk: (team: string) => (team ? `Time ${team} e usuário base escolhidos.` : 'Time e usuário base escolhidos.'),
    teamTodo: 'Escolha o time do Splunk e o usuário base.',
    teamNoKey:
      'A política está sem routing key ligada: os alertas do monitoramento não chegam a ela. Use "Aplicar no Splunk".',
    policyMissing: 'A política ainda não foi criada no Splunk.',
    modeOk: 'Modo de chamada definido.',
    modeTodo: 'Escolha o time antes do modo de chamada.',
    rotTodo: 'A rotação ainda não foi criada no Splunk.',
    rotOutdated: 'Os horários da escala mudaram: a rotação no Splunk está desatualizada.',
    rotReleased:
      'Sem plantão publicado, a cobertura do Splunk foi esvaziada. A rotação volta quando houver escala publicada e sincronizada.',
    escOk: (count: number, delayMinutes: SplunkConfig['fallbackDelayMinutes']) =>
      `${count} ${count === 1 ? 'pessoa' : 'pessoas'} no fallback, após ${delayMinutes} min.`,
    escTodo: 'Nenhuma pessoa escolhida para o fallback.',
    activationOk: 'Integração ativa e aplicada no Splunk.',
    activationTodo: 'Falta revisar e ativar.',
    members: 'Confira quem já está vinculado ao Splunk e convide quem falta.',
  },
} as const;

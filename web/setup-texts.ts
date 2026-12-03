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
    team: 'Time e política',
    rot: 'Rotação',
    esc: 'Escalonamento',
    activation: 'Ativação',
    members: 'Membros',
  },
  details: {
    connOk: 'Endereço, API ID e API key salvos.',
    connTodo: 'Informe o endereço e as credenciais da API.',
    teamOk: (policy: string, team: string) => `Política ${policy} no time ${team}.`,
    teamNoKey: (policy: string, team: string) =>
      `Política ${policy} no time ${team}, sem routing key: só recebe incidentes escalados por outra política.`,
    teamTodo: 'Escolha o time e o usuário base, e crie a política.',
    rotTodo: 'A rotação ainda não foi criada no Splunk.',
    rotOutdated: 'Os horários da escala mudaram: a rotação no Splunk está desatualizada.',
    rotOk: (slug: string) => `Rotação ${slug} em dia com a escala.`,
    escOk: (count: number, delayMinutes: SplunkConfig['fallbackDelayMinutes']) =>
      `${count} ${count === 1 ? 'pessoa' : 'pessoas'} no fallback, após ${delayMinutes} min.`,
    escTodo: 'Nenhuma pessoa escolhida para o fallback.',
    activationOk: 'Integração ativa para esta equipe.',
    activationTodo: 'Ative quando as etapas acima estiverem prontas.',
    members: 'Confira quem já está vinculado ao Splunk e convide quem falta.',
  },
} as const;

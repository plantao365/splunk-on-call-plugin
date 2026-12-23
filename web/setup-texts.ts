import type { SplunkConfig } from './types';

/** Situação da rotação, a mesma na Visão geral e no menu da Configuração. */
export function rotationStep(config: SplunkConfig): { state: StepState; detail: string } {
  const { details } = SETUP_TEXTS;
  if (config.coverageReleased) return { state: 'warn', detail: details.rotReleased };
  if (config.rotationSlug === '') return { state: 'todo', detail: details.rotTodo };
  if (config.rotationOutdated) return { state: 'warn', detail: details.rotOutdated };
  return { state: 'ok', detail: details.rotOk };
}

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
    teamOk: (team: string) =>
      team
        ? `Política de escalonamento e routing key ligadas ao time ${team}.`
        : 'Política de escalonamento e routing key ligadas ao time do Splunk.',
    teamNoKey: (team: string) =>
      `Política criada${team ? ` no time ${team}` : ''}, mas sem routing key ligada: os alertas do monitoramento não chegam a ela. A próxima sincronização tenta criar a chave.`,
    teamKeyPending: (team: string) =>
      `Política criada${team ? ` no time ${team}` : ' no Splunk'}. A routing key é criada ao ativar a integração.`,
    teamTodo: 'Escolha o time e o usuário base, e crie a política.',
    rotTodo: 'A rotação ainda não foi criada no Splunk.',
    rotOutdated: 'Os horários da escala mudaram: a rotação no Splunk está desatualizada.',
    rotOk: 'Rotação criada e em dia com a escala.',
    rotReleased:
      'Sem plantão publicado, a cobertura do Splunk foi esvaziada. A rotação volta quando houver escala publicada e sincronizada.',
    escOk: (count: number, delayMinutes: SplunkConfig['fallbackDelayMinutes']) =>
      `${count} ${count === 1 ? 'pessoa' : 'pessoas'} no fallback, após ${delayMinutes} min.`,
    escTodo: 'Nenhuma pessoa escolhida para o fallback.',
    activationOk: 'Integração ativa para esta equipe.',
    activationTodo: 'Ative quando as etapas acima estiverem prontas.',
    members: 'Confira quem já está vinculado ao Splunk e convide quem falta.',
  },
} as const;

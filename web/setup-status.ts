import { SETUP_TEXTS, type StepState } from './setup-texts';
import type { SplunkConfig } from './types';

export type StatusStep = 'conn' | 'team' | 'esc' | 'rot' | 'review';

export interface StepStatus {
  state: StepState;
  detail: string;
}

/** Situação de cada etapa. Regra única do menu da Configuração, da revisão e da Visão geral. */
export function stepStatus(id: StatusStep, config: SplunkConfig): StepStatus {
  const { details } = SETUP_TEXTS;
  const connected = config.apiUrl !== '' && config.secrets.apiId.set && config.secrets.apiKey.set;
  const teamReady = config.splunkTeamSlug !== '' && config.baseUsername !== '';
  const status = (state: StepState, detail: string): StepStatus => ({ state, detail });
  switch (id) {
    case 'conn':
      return connected ? status('ok', details.connOk) : status('todo', details.connTodo);
    case 'team':
      return teamReady ? status('ok', details.teamOk(config.splunkTeamName)) : status('todo', details.teamTodo);
    case 'esc': {
      const count = config.fallbackUserIds.length;
      return count > 0
        ? status('ok', details.escOk(count, config.fallbackDelayMinutes))
        : status(teamReady ? 'warn' : 'todo', details.escTodo);
    }
    case 'rot':
      return teamReady ? status('ok', details.modeOk) : status('todo', details.modeTodo);
    case 'review':
      if (!config.enabled) return status('todo', details.activationTodo);
      if (config.coverageReleased) return status('warn', details.rotReleased);
      if (config.escalationPolicy === '') return status('warn', details.policyMissing);
      if (config.rotationSlug === '') return status('warn', details.rotTodo);
      if (config.rotationOutdated) return status('warn', details.rotOutdated);
      if (!config.routingKeyLinked) return status('warn', details.teamNoKey);
      return status('ok', details.activationOk);
  }
}

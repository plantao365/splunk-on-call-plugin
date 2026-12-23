import { api } from '@plantao365/web-sdk';
import { apiPath, type CallMode, type RoutingMode, type SplunkConfig } from './types';

export const APPLY_EFFECT: Record<CallMode, string> = {
  oncall: 'A routing key passa a apontar sempre para a política do plantão.',
  business:
    'O time todo passa a tocar no expediente e a routing key vira sozinha na troca de horário (conferida a cada minuto).',
  unified:
    'A rotação é recriada no Splunk com o expediente e o plantão numa policy só, e a rotação com as pessoas é ligada.',
};

export function callModeOf(config: SplunkConfig): CallMode {
  if (config.unifiedPolicy) return 'unified';
  return config.businessHours.enabled ? 'business' : 'oncall';
}

export async function putUnified(config: SplunkConfig, enabled: boolean): Promise<SplunkConfig> {
  const result = await api.put<{ enabled: boolean }>(
    apiPath('/unified-policy'),
    { enabled },
    { successMessage: enabled ? 'Policy única ligada.' : 'Policy única desligada.' },
  );
  return {
    ...config,
    unifiedPolicy: result.enabled,
    peopleRotation: result.enabled ? true : config.peopleRotation,
    businessHours: result.enabled ? { ...config.businessHours, enabled: false, appliedMode: null } : config.businessHours,
  };
}

export async function putBusiness(config: SplunkConfig, enabled: boolean): Promise<SplunkConfig> {
  const result = await api.put<{ enabled: boolean; policySlug: string; mode: RoutingMode | null }>(
    apiPath('/business-hours'),
    { enabled },
    { successMessage: enabled ? 'Horário comercial ligado.' : 'Horário comercial desligado.' },
  );
  return {
    ...config,
    businessHours: {
      enabled: result.enabled,
      policySlug: result.policySlug,
      appliedMode: result.mode,
      currentMode: config.businessHours.currentMode,
    },
  };
}

/** Leva o Splunk do modo atual ao escolhido, uma chamada por vez; `onStep` recebe o que já deu certo. */
export async function applyCallMode(
  config: SplunkConfig,
  selected: CallMode,
  onStep: (next: SplunkConfig) => void,
): Promise<void> {
  let next = config;
  const step = async (change: Promise<SplunkConfig>) => {
    next = await change;
    onStep(next);
  };
  if (selected === 'unified') {
    if (!next.unifiedPolicy) await step(putUnified(next, true));
    return;
  }
  if (next.unifiedPolicy) await step(putUnified(next, false));
  if (selected === 'business' && !next.businessHours.enabled) await step(putBusiness(next, true));
  if (selected === 'oncall' && next.businessHours.enabled) await step(putBusiness(next, false));
}

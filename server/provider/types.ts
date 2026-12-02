/** Erros do provider, já sem credenciais na mensagem. */
export type ProviderErrorCode =
  | 'auth' // 401: API ID/key inválidos
  | 'forbidden' // 403: chave sem permissão (ex.: somente leitura)
  | 'not_found' // 404: policy, usuário ou override inexistente
  | 'invalid' // 400/422: pedido recusado pelo Splunk
  | 'rate_limited' // 429 depois das tentativas
  | 'unavailable'; // 5xx, rede ou timeout depois das tentativas

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface OverrideWindow {
  /** Usuário cujo plantão é coberto (o "usuário base" da policy). */
  username: string;
  /** ISO 8601 em UTC (`2026-12-02T09:00:00Z`). */
  start: string;
  end: string;
}

/** Passo de uma escalation policy: espera `timeoutMinutes` e avisa os usuários. */
export interface PolicyStep {
  timeoutMinutes: number;
  usernames: string[];
}

/** Policy como o Splunk devolve: entradas que não são usuário (rotação, webhook, e-mail...) são "custom". */
export interface PolicyInfo {
  slug: string;
  steps: { timeoutMinutes: number; entries: { type: string; username: string | null }[] }[];
}

export interface SplunkTeam {
  slug: string;
  name: string;
}

/** Contrato com o on-call externo; o Splunk On-Call é a única implementação por ora. */
export interface OnCallProvider {
  /** Confere credenciais e se a policy existe. */
  healthCheck(policySlug: string): Promise<void>;
  /** Usuário do Splunk com esse e-mail (verificado), ou null. */
  findUsernameByEmail(email: string): Promise<string | null>;
  /** Cria o override do usuário base e devolve o id público. */
  createOverride(window: OverrideWindow): Promise<string>;
  /** Faz `username` assumir o plantão do override na policy. */
  assignOverride(publicId: string, policySlug: string, username: string): Promise<void>;
  /** Remove o override; 404 conta como já removido. */
  deleteOverride(publicId: string): Promise<void>;
  /** Times do Splunk (a policy nasce dentro de um). */
  listTeams(): Promise<SplunkTeam[]>;
  getPolicy(policySlug: string): Promise<PolicyInfo>;
  /** Cria a policy e devolve o slug. */
  createPolicy(input: { name: string; teamSlug: string; steps: PolicyStep[] }): Promise<string>;
  /** Substitui TODOS os passos da policy. */
  updatePolicySteps(policySlug: string, steps: PolicyStep[]): Promise<void>;
}

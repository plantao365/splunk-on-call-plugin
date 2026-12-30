/** Erros do provider, já sem credenciais na mensagem. */
export type ProviderErrorCode =
  | 'auth' // 401: API ID/key inválidos
  | 'forbidden' // 403: chave sem permissão (ex.: somente leitura)
  | 'not_found' // 404: policy, usuário ou override inexistente
  | 'invalid' // 400/422: pedido recusado pelo Splunk
  | 'rate_limited' // 429 depois das tentativas
  | 'unavailable' // 5xx, rede ou timeout depois das tentativas
  | 'circuit_open'; // pausa do circuit breaker depois de falhas repetidas

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly status?: number,
    /** Detalhe cru devolvido pelo Splunk: só para log do servidor, nunca persistido nem devolvido por rota. */
    readonly detail?: string,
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

/** Passo de uma escalation policy: espera `timeoutMinutes` e avisa os usuários (ou a rotation). */
export interface PolicyStep {
  timeoutMinutes: number;
  usernames: string[];
  /** Quando presente, o passo aciona a rotation (slug `rtg-...`) no lugar dos usuários. */
  rotationSlug?: string;
}

/** Policy como o Splunk devolve: entradas que não são usuário (rotação, webhook, e-mail...) são "custom". */
export interface PolicyInfo {
  slug: string;
  steps: {
    timeoutMinutes: number;
    entries: { type: string; username: string | null; rotationSlug?: string | null }[];
  }[];
}

/** Override agendado como o Splunk lista: janela, usuário coberto e a quem foi atribuído em cada policy. */
export interface OverrideInfo {
  publicId: string;
  username: string;
  start: string;
  end: string;
  assignments: { policySlug: string; username: string }[];
}

export interface PolicySummary {
  slug: string;
  name: string;
  teamSlug: string;
}

export interface RoutingKeyInfo {
  routingKey: string;
  policySlugs: string[];
  isMultiResponder?: boolean;
}

export interface SplunkTeam {
  slug: string;
  name: string;
}

/** Usuário do Splunk achado pelo e-mail; `verified` false = convite ainda não aceito. */
export interface SplunkUser {
  username: string;
  verified: boolean;
}

export interface SplunkTeamMember {
  username: string;
  verified: boolean;
  /** Nome de exibição no Splunk (pode vir vazio). */
  name?: string;
}

export interface InviteUserInput {
  firstName: string;
  lastName: string;
  username: string;
  email: string;
}

export type WeekDay = 'su' | 'm' | 't' | 'w' | 'th' | 'f' | 'sa';

/** Turno de rotation: dias da semana + faixa horária local do `timezone`. */
export interface RotationShiftInput {
  label: string;
  timezone: string;
  /** Epoch em ms do início do primeiro período. */
  start: number;
  /** Dias do turno (1 a 90). */
  duration: number;
  days: WeekDay[];
  startTime: { hour: number; minute: number };
  endTime: { hour: number; minute: number };
  usernames: string[];
}

export interface RotationInfo {
  slug: string;
  label: string;
  /** Id numérico do grupo, quando a listagem o traz (o DELETE da API usa o id). */
  id?: number;
  /** Quantidade de turnos, quando a listagem a traz; indefinida se o Splunk não informar. */
  shiftCount?: number;
}

/** Contadores das chamadas feitas por esta instância do provider (para o log do sync). */
export interface ProviderStats {
  calls: number;
  retries: number;
  rateLimited: number;
  serverErrors: number;
  networkErrors: number;
  totalMs: number;
}

/** Contrato com o on-call externo; o Splunk On-Call é a única implementação por ora. */
export interface OnCallProvider {
  /** Contadores acumulados (opcional: os fakes de teste não têm). */
  stats?(): ProviderStats;
  /** Confere credenciais e se a policy existe. */
  healthCheck(policySlug: string): Promise<void>;
  /** Usuário do Splunk com esse e-mail (verificado), ou null. */
  findUsernameByEmail(email: string): Promise<string | null>;
  /** Cria o override do usuário base e devolve o id público. */
  createOverride(window: OverrideWindow): Promise<string>;
  /** Faz `username` assumir o plantão do override na policy. */
  assignOverride(publicId: string, policySlug: string, username: string): Promise<void>;
  /** Overrides agendados da organização (para adotar o que já existe antes de criar). */
  listOverrides(): Promise<OverrideInfo[]>;
  /** Remove o override; 404 conta como já removido. */
  deleteOverride(publicId: string): Promise<void>;
  /** Usuário pelo e-mail, inclusive convite pendente (não verificado), ou null. */
  findUserByEmail(email: string): Promise<SplunkUser | null>;
  /** Convida o usuário para a organização (o Splunk envia o e-mail de convite). */
  inviteUser(input: InviteUserInput): Promise<void>;
  listTeamMembers(teamSlug: string): Promise<SplunkTeamMember[]>;
  addTeamMember(teamSlug: string, username: string): Promise<void>;
  listRotations(teamSlug: string): Promise<RotationInfo[]>;
  /** Remove a rotation; 404 conta como já removida. */
  deleteRotation(teamSlug: string, rotation: Pick<RotationInfo, 'slug' | 'id'>): Promise<void>;
  /** Cria a rotation com os turnos e devolve o slug (`rtg-...`). */
  createRotation(input: { teamSlug: string; label: string; shifts: RotationShiftInput[] }): Promise<string>;
  /** Routing keys da organização e as policies para onde apontam. */
  listRoutingKeys(): Promise<RoutingKeyInfo[]>;
  /** Cria a routing key apontando para a policy. */
  createRoutingKey(routingKey: string, policySlug: string): Promise<void>;
  /** Atualiza a routing key existente: `policySlugs` substitui os targets (o chamador mescla). */
  updateRoutingKey(routingKey: string, policySlugs: string[], isMultiResponder?: boolean): Promise<void>;
  /** Times do Splunk (a policy nasce dentro de um). */
  listTeams(): Promise<SplunkTeam[]>;
  /** Policies da organização com o time de cada uma. */
  listPolicies(): Promise<PolicySummary[]>;
  getPolicy(policySlug: string): Promise<PolicyInfo>;
  /** Apaga a policy; 404 conta como já apagada. */
  deletePolicy(policySlug: string): Promise<void>;
  /** Cria a policy e devolve o slug. */
  createPolicy(input: { name: string; teamSlug: string; steps: PolicyStep[] }): Promise<string>;
  /** Substitui TODOS os passos da policy. */
  updatePolicySteps(policySlug: string, steps: PolicyStep[]): Promise<void>;
}

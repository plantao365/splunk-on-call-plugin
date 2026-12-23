import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  api,
  ConfirmDialog,
  FormActions,
  FormSection,
  PageHeader,
  toast,
} from "@plantao365/web-sdk";
import { FallbackMembers } from "./FallbackMembers";
import { InfoHint } from "./InfoHint";
import { RotationStep } from "./RotationStep";
import { RoutingKeyOverride, RoutingKeyRow } from "./RoutingKeyField";
import { StateRow } from "./StateRow";
import { rotationStep } from "./setup-texts";
import { SplunkTeamPicker } from "./SplunkTeamPicker";
import {
  apiPath,
  HANDOFF_DIRECTION_LABEL,
  handoffOffsetOf,
  handoffText,
  DEFAULT_HORIZON_DAYS,
  MAX_HORIZON_DAYS,
  BATCH_DAYS_LIMITS,
  DEFAULT_BATCH_DAYS,
  SPLUNK_MAX_AHEAD_DAYS,
  SYNC_SCHEDULE_DEFAULTS,
  SYNC_SCHEDULE_LIMITS,
  formatMinutes,
  syncScheduleSummary,
  MAX_OFFSET_MINUTES,
  FORM_SECRET_FIELDS,
  SECRET_LABEL,
  SPLUNK_PATH,
  valuesFrom,
  validateConfig,
  type ConfigErrors,
  type ConfigStep,
  type ConfigValues,
  type HandoffDirection,
  type SecretField,
  type SplunkConfig,
  type TeamMember,
  type TeamUser,
} from "./types";

const STEPS: { id: ConfigStep; label: string }[] = [
  { id: "conn", label: "Conexão" },
  { id: "team", label: "Time e política" },
  { id: "rot", label: "Rotação" },
  { id: "sync", label: "Sincronização" },
  { id: "esc", label: "Escalonamento" },
];
/** Etapa de cada campo, na ordem do setup (a primeira com erro é aberta ao salvar). */
const STEP_OF_FIELD: Partial<Record<keyof ConfigValues, ConfigStep>> = {
  apiUrl: "conn",
  apiId: "conn",
  apiKey: "conn",
  baseUsername: "team",
  escalationPolicy: "team",
  handoffMinutes: "esc",
  horizonDays: "sync",
  batchDays: "sync",
  refreshIntervalMinutes: "sync",
  retryIntervalMinutes: "sync",
  skippedRetryMinutes: "sync",
  fallbackDelayMinutes: "esc",
  fallbackManagerId: "esc",
};

const SECRET_HELP: Record<
  "apiId" | "apiKey",
  { title: string; steps: string[] }
> = {
  apiId: {
    title: "Como obter o API ID",
    steps: [
      "Entre no Splunk On-Call como administrador.",
      "Abra Integrations > API.",
      'Se a API ainda não estiver ativa, clique em "Enable API".',
      "Copie o API ID exibido na página.",
    ],
  },
  apiKey: {
    title: "Como obter a API key",
    steps: [
      'Na mesma tela (Integrations > API), clique em "Generate Key".',
      "Copie a chave na hora: ela é ligada ao seu usuário e a tela pode não mostrá-la de novo.",
      "O plugin guarda a chave cifrada e nunca a exibe depois de salva.",
    ],
  },
};

/** Etapa pronta (ponto verde) ou com pendência (ponto âmbar) no menu lateral. */
function stepOk(id: ConfigStep, c: SplunkConfig): boolean {
  switch (id) {
    case "conn":
      return c.secrets.apiId.set && c.secrets.apiKey.set;
    case "team":
      return c.escalationPolicy !== "" && c.baseUsername !== "" && c.secrets.routingKey.set;
    case "rot":
      return rotationStep(c).state === "ok";
    default:
      return true;
  }
}

interface ConfigResponse {
  available: boolean;
  config: SplunkConfig;
}

/** 409 da API: a política tem passos que o plugin não criou e só troca com confirmação. */
const needsReplaceConfirmation = (err: unknown): boolean =>
  (err as { body?: { error?: string } } | null)?.body?.error === "policy_has_custom_steps";

/** Configuração da integração da equipe ativa: conexão, troca da chamada e fallback (rota própria). */
export function ConfigForm() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get("step");
  const step: ConfigStep = STEPS.some((s) => s.id === requested)
    ? (requested as ConfigStep)
    : "conn";
  const setStep = (id: ConfigStep) =>
    setParams({ tab: "config", step: id }, { replace: true });
  const [loaded, setLoaded] = useState<ConfigResponse | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [droppedFallback, setDroppedFallback] = useState(0);
  const [values, setValues] = useState<ConfigValues | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<ConfigErrors>({});
  const [busy, setBusy] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [routingKeyWarning, setRoutingKeyWarning] = useState('');
  const [teamUsers, setTeamUsers] = useState<TeamUser[] | null>(null);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  // Conexão testada com o que está na tela; qualquer edição dela invalida o teste.
  const [tested, setTested] = useState(false);
  const [openHelp, setOpenHelp] = useState<SecretField | null>(null);
  const [policyName, setPolicyName] = useState("");
  const [confirmingApply, setConfirmingApply] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      api.get<ConfigResponse>(apiPath("/config"), controller.signal),
      api.get<{ members: TeamMember[] }>(
        apiPath("/members"),
        controller.signal,
      ),
    ])
      .then(([cfg, mem]) => {
        setLoaded(cfg);
        setMembers(mem.members);
        const next = valuesFrom(cfg.config);
        const inRotation = new Set(mem.members.map((m) => m.id));
        const kept = next.fallbackUserIds.filter((id) => inRotation.has(id));
        setDroppedFallback(next.fallbackUserIds.length - kept.length);
        setValues({ ...next, fallbackUserIds: kept });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : "Não foi possível carregar a configuração.",
        );
      });
    return () => controller.abort();
  }, []);

  const teamSlugSaved = loaded?.config.splunkTeamSlug ?? "";
  const canListUsers =
    !!loaded?.available &&
    loaded.config.secrets.apiId.set &&
    loaded.config.secrets.apiKey.set &&
    teamSlugSaved !== "";
  useEffect(() => {
    setTeamUsers(null);
    setUsersError(null);
    if (!canListUsers) return;
    const controller = new AbortController();
    api
      .get<{ users: TeamUser[] }>(
        apiPath("/splunk/team-users"),
        controller.signal,
      )
      .then((r) => setTeamUsers(r.users))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setUsersError(
          err instanceof Error
            ? err.message
            : "Não foi possível listar os usuários do time.",
        );
      });
    return () => controller.abort();
  }, [canListUsers, teamSlugSaved]);

  const back = () => void navigate(SPLUNK_PATH);

  if (loadError) {
    return (
      <>
        <p className="alert" role="alert">
          {loadError}
        </p>
        <button type="button" className="btn" onClick={back}>
          Voltar para a visão geral
        </button>
      </>
    );
  }
  if (!values || !loaded) {
    return (
      <p className="status" role="status">
        Carregando…
      </p>
    );
  }

  const { config, available } = loaded;
  const set = (patch: Partial<ConfigValues>) => {
    setErrors({});
    if ("apiUrl" in patch || "apiId" in patch || "apiKey" in patch) setTested(false);
    setValues({ ...values, ...patch });
  };

  const save = async () => {
    const found = validateConfig(values, config);
    setErrors(found);
    const failing = Object.keys(found) as (keyof ConfigValues)[];
    if (failing.length > 0) {
      const first = STEPS.find((s) =>
        failing.some((f) => STEP_OF_FIELD[f] === s.id),
      );
      if (first) setStep(first.id);
      return;
    }
    setBusy(true);
    try {
      const saved = await api.put<{ policy?: { applied: boolean; warning?: string } }>(
        apiPath("/config"),
        {
          enabled: values.enabled,
          handoffOffsetMinutes: handoffOffsetOf(values),
          horizonDays: Number(values.horizonDays),
          batchDays: Number(values.batchDays),
          refreshEnabled: values.refreshEnabled,
          refreshIntervalMinutes: Number(values.refreshIntervalMinutes),
          retryEnabled: values.retryEnabled,
          retryIntervalMinutes: Number(values.retryIntervalMinutes),
          skippedRetryMinutes: Number(values.skippedRetryMinutes),
          apiUrl: values.apiUrl.trim(),
          escalationPolicy: values.escalationPolicy.trim(),
          baseUsername: values.baseUsername.trim(),
          fallbackUserIds: values.fallbackUserIds,
          fallbackDelayMinutes: Number(values.fallbackDelayMinutes),
          fallbackOnDutyStrategy: values.fallbackOnDutyStrategy,
          fallbackManagerId: values.fallbackManagerId || null,
          // Só segue credencial digitada agora; em branco mantém a guardada no servidor.
          ...Object.fromEntries(
            FORM_SECRET_FIELDS.filter((f) => values[f].trim()).map((f) => [
              f,
              values[f].trim(),
            ]),
          ),
        },
        { successMessage: "Configuração salva." },
      );
      // Configuração já salva, mas a política do Splunk não acompanhou: o aviso fica no toast.
      if (saved?.policy?.warning) toast.warning(saved.policy.warning);
      back();
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

  /** Cria ou atualiza a política no Splunk com a configuração SALVA; depois relê o slug. */
  const applyPolicy = async (confirmReplace: boolean) => {
    setPolicyBusy(true);
    try {
      setRoutingKeyWarning("");
      const { slug, routingKey: linkedKey, routingKeyWarning: warning } = await api.post<{
        slug: string;
        routingKey?: string | null;
        routingKeyWarning?: string;
      }>(
        apiPath("/policy"),
        {
          teamSlug: config.splunkTeamSlug,
          name: policyName.trim() || undefined,
          confirmReplace,
        },
        {
          successMessage: config.escalationPolicy
            ? "Política do Splunk atualizada."
            : "Política criada no Splunk.",
        },
      );
      setRoutingKeyWarning(warning ?? "");
      setLoaded({
        ...loaded,
        config: {
          ...config,
          escalationPolicy: slug,
          routingKeyLinked: config.routingKeyLinked || typeof linkedKey === "string",
        },
      });
      setValues({ ...values, escalationPolicy: slug });
      setConfirmingApply(false);
    } catch (err) {
      // erro exibido pelo toast do host
      if (!confirmReplace && needsReplaceConfirmation(err)) await confirmAdoptedPolicy();
      else setConfirmingApply(false);
    } finally {
      setPolicyBusy(false);
    }
  };

  /**
   * Criar encontrou no Splunk uma política de mesmo nome: o servidor a adotou e gravou o slug. Relê a
   * configuração (senão o Salvar apagaria o slug) e pede a confirmação para substituir os passos.
   */
  const confirmAdoptedPolicy = async () => {
    try {
      const fresh = await api.get<ConfigResponse>(apiPath("/config"));
      const { escalationPolicy } = fresh.config;
      if (!escalationPolicy) return;
      setLoaded(fresh);
      setValues((current) => current && { ...current, escalationPolicy });
      setConfirmingApply(true);
    } catch {
      // sem a releitura fica como estava; recarregar a tela mostra a política adotada
    }
  };

  /** Salva o usuário base na hora (a policy só é montada com valores salvos). */
  const chooseBaseUser = async (username: string) => {
    if (!username) return;
    setPolicyBusy(true);
    try {
      await api.put(
        apiPath("/base-user"),
        { username },
        { successMessage: "Usuário base salvo." },
      );
      setLoaded({ ...loaded, config: { ...config, baseUsername: username } });
      set({ baseUsername: username });
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setPolicyBusy(false);
    }
  };

  const canManagePolicy =
    available &&
    config.splunkTeamSlug !== "" &&
    config.baseUsername !== "" &&
    config.secrets.apiId.set &&
    config.secrets.apiKey.set;

  const fieldError = (key: keyof ConfigValues) =>
    errors[key] && (
      <span className="ui-field-error" role="alert">
        {errors[key]}
      </span>
    );

  /** Testa com o que está na tela (credencial em branco usa a salva). */
  const testConnection = async () => {
    setTesting(true);
    setTested(false);
    try {
      const body: Record<string, string> = { apiUrl: values.apiUrl.trim() };
      for (const f of FORM_SECRET_FIELDS)
        if (values[f].trim()) body[f] = values[f].trim();
      const { teams } = await api.post<{ teams: number }>(
        apiPath("/connection/test"),
        body,
      );
      setTested(true);
      toast.success(`Conexão ok: ${teams} time(s) encontrado(s) no Splunk.`);
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setTesting(false);
    }
  };

  const toggleMember = (id: string) =>
    set({
      fallbackUserIds: values.fallbackUserIds.includes(id)
        ? values.fallbackUserIds.filter((m) => m !== id)
        : [...values.fallbackUserIds, id],
    });

  const secretInput = (field: (typeof FORM_SECRET_FIELDS)[number]) => {
    const state = config.secrets[field];
    const id = `splunk-secret-${field}`;
    const help = SECRET_HELP[field];
    return (
      <div key={field} className="ui-field">
        <span className="splunk-label-row">
          <label htmlFor={id}>{SECRET_LABEL[field]}</label>
          <InfoHint
            label={`Como obter ${SECRET_LABEL[field]}`}
            title={help.title}
            open={openHelp === field}
            onOpen={() => setOpenHelp(field)}
            onClose={() => setOpenHelp(null)}
          >
            <ol>
              {help.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </InfoHint>
        </span>
        <input
          id={id}
          type="password"
          autoComplete="off"
          value={values[field]}
          placeholder={
            state.set
              ? `${state.hint ?? "••••"} (em branco mantém a atual)`
              : "Não definida"
          }
          aria-invalid={errors[field] ? true : undefined}
          onChange={(e) => set({ [field]: e.target.value })}
        />
        {fieldError(field)}
      </div>
    );
  };

  return (
    <>
      <PageHeader
        title="Configuração"
        description="Vale para a equipe ativa. As credenciais são guardadas cifradas e nunca voltam para a tela."
      />
      {!available && (
        <p className="alert" role="alert">
          O servidor não tem a chave de criptografia (ENCRYPTION_KEY): não é
          possível salvar credenciais.
        </p>
      )}
      <div className="splunk-config">
        <nav className="splunk-subnav" aria-label="Etapas da configuração">
          {STEPS.map((s) => {
            const ok = stepOk(s.id, config) || (s.id === "conn" && tested);
            return (
              <button
                key={s.id}
                type="button"
                className="splunk-subnav-item"
                aria-current={step === s.id ? "step" : undefined}
                onClick={() => setStep(s.id)}
              >
                <span
                  className={`splunk-dot${ok ? "" : " splunk-dot--warn"}`}
                  aria-hidden="true"
                />
                {s.label}
                {!ok && <span className="sr-only"> (pendente)</span>}
              </button>
            );
          })}
        </nav>
        {step === "rot" ? (
          <div className="splunk-config-body">
            <RotationStep
              config={config}
              onChange={(next) => setLoaded({ ...loaded, config: next })}
            />
          </div>
        ) : (
          <form
            className="splunk-config-body"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {step === "conn" && (
              <>
                <FormSection
                  title="Conexão"
                  description="Endereço e credenciais da API do Splunk On-Call."
                >
                  <div className="ui-fields">
                    <label className="ui-field ui-field--wide">
                      Endereço da API
                      <input
                        type="url"
                        value={values.apiUrl}
                        aria-invalid={errors.apiUrl ? true : undefined}
                        onChange={(e) => set({ apiUrl: e.target.value })}
                      />
                      {fieldError("apiUrl")}
                    </label>
                    {FORM_SECRET_FIELDS.map(secretInput)}
                    <div className="ui-field ui-field--wide">
                      <span>
                        <button
                          type="button"
                          className="btn"
                          disabled={testing || !available}
                          onClick={() => void testConnection()}
                        >
                          Testar conexão
                        </button>
                      </span>
                    </div>
                  </div>
                </FormSection>
                <FormSection title="Ativação">
                  <label className="ui-choice">
                    <input
                      type="checkbox"
                      checked={values.enabled}
                      onChange={(e) => set({ enabled: e.target.checked })}
                    />
                    Integração ativa para esta equipe
                  </label>
                </FormSection>
              </>
            )}
            {step === "team" && (
              <>
                <FormSection
                  title="Estado da integração"
                  description="O plugin cria e mantém a política: usuário base no primeiro passo, fallback no seguinte."
                >
                  {!(config.secrets.apiId.set && config.secrets.apiKey.set) ? (
                    <p className="muted">
                      A política é criada pelo plugin, você não precisa criá-la
                      no Splunk. Salve a conexão (API ID e API key), escolha o
                      time e o usuário base e clique em "Criar política no
                      Splunk": o plugin cria e guarda o slug sozinho.
                    </p>
                  ) : (
                    <div className="splunk-rows">
                      <SplunkTeamPicker
                        current={config.splunkTeamSlug}
                        currentName={config.splunkTeamName}
                        onSaved={(slug, name) =>
                          setLoaded({
                            ...loaded,
                            config: { ...config, splunkTeamSlug: slug, splunkTeamName: name },
                          })
                        }
                      />
                      {canManagePolicy && config.escalationPolicy && (
                        <StateRow
                          label="Política"
                          tag="Criada"
                          action={
                            <button
                              type="button"
                              className="btn sm"
                              disabled={policyBusy}
                              onClick={() => setConfirmingApply(true)}
                            >
                              Reaplicar passos
                            </button>
                          }
                        >
                          <span className="splunk-mono">{config.escalationPolicy}</span>
                        </StateRow>
                      )}
                      {canManagePolicy && !config.escalationPolicy && (
                        <StateRow
                          label="Política"
                          tag="Não criada"
                          tone="warn"
                          action={
                            <button
                              type="button"
                              className="btn sm"
                              disabled={policyBusy}
                              onClick={() => void applyPolicy(false)}
                            >
                              Criar política no Splunk
                            </button>
                          }
                        >
                          <input
                            type="text"
                            aria-label="Nome da política"
                            placeholder="Plantão365 - nome da equipe"
                            value={policyName}
                            onChange={(e) => setPolicyName(e.target.value)}
                          />
                        </StateRow>
                      )}
                      {config.escalationPolicy && (
                        <RoutingKeyRow
                          config={config}
                          onChange={(next) => setLoaded({ ...loaded, config: next })}
                        />
                      )}
                    </div>
                  )}
                  {config.secrets.apiId.set &&
                    config.secrets.apiKey.set &&
                    !canManagePolicy && (
                      <p className="muted">
                        Escolha o time e o usuário base para criar a política.
                      </p>
                    )}
                  {config.splunkTeamSlug === "" && fieldError("baseUsername")}
                  {fieldError("escalationPolicy")}
                  {routingKeyWarning && (
                    <p className="muted" role="status">
                      {routingKeyWarning}
                    </p>
                  )}
                </FormSection>
                {config.secrets.apiId.set &&
                  config.secrets.apiKey.set &&
                  config.splunkTeamSlug !== "" && (
                    <FormSection
                      title="Quem recebe quando ninguém está de plantão"
                      description="Usuário base: primeiro passo da política. Prefira uma conta de serviço."
                    >
                      <div className="splunk-field-narrow">
                        <label className="ui-field">
                          Usuário base da política
                          <select
                            value={values.baseUsername}
                            disabled={policyBusy || teamUsers === null}
                            aria-invalid={errors.baseUsername ? true : undefined}
                            onChange={(e) => void chooseBaseUser(e.target.value)}
                          >
                            <option value="">Escolha um usuário do time</option>
                            {values.baseUsername !== "" &&
                              !teamUsers?.some(
                                (u) => u.username === values.baseUsername,
                              ) && (
                                <option value={values.baseUsername}>
                                  {values.baseUsername}
                                </option>
                              )}
                            {(teamUsers ?? []).map((u) => (
                              <option key={u.username} value={u.username}>
                                {u.name
                                  ? `${u.name} (${u.username})`
                                  : u.username}
                              </option>
                            ))}
                          </select>
                          {usersError && (
                            <span className="ui-field-error" role="alert">
                              {usersError}
                            </span>
                          )}
                          {fieldError("baseUsername")}
                        </label>
                      </div>
                    </FormSection>
                  )}
                <details className="ui-section splunk-advanced">
                  <summary>Avançado: usar uma política que já existe</summary>
                  <div className="splunk-advanced-body">
                    <label className="ui-field">
                      Política de escalonamento (slug)
                      <input
                        type="text"
                        placeholder="pol-xxxxxxxxxxxxxxxx"
                        value={values.escalationPolicy}
                        aria-invalid={errors.escalationPolicy ? true : undefined}
                        onChange={(e) => set({ escalationPolicy: e.target.value })}
                      />
                    </label>
                    {config.escalationPolicy && (
                      <RoutingKeyOverride
                        config={config}
                        onChange={(next) => setLoaded({ ...loaded, config: next })}
                      />
                    )}
                  </div>
                </details>
              </>
            )}
            {step === "sync" && (
              <>
                <FormSection
                  title="Janela de leitura"
                  description="Quantos dias à frente da data de hoje o plugin acompanha a escala publicada."
                >
                  <div className="ui-fields">
                    <label className="ui-field">
                      Dias à frente
                      <input
                        type="number"
                        min={1}
                        max={MAX_HORIZON_DAYS}
                        value={values.horizonDays}
                        aria-invalid={errors.horizonDays ? true : undefined}
                        onChange={(e) => set({ horizonDays: e.target.value })}
                      />
                      {fieldError("horizonDays")}
                    </label>
                  </div>
                  <p className="muted">
                    Sugerido: {DEFAULT_HORIZON_DAYS} dias. Máximo: {MAX_HORIZON_DAYS} dias. O Splunk só aceita agendar até {SPLUNK_MAX_AHEAD_DAYS} dias à frente: plantões além disso ficam pendentes e são agendados sozinhos quando entram na janela.
                  </p>
                </FormSection>
                <FormSection
                  title="Lotes de agendamento"
                  description="O plugin agenda no Splunk em lotes, do plantão mais próximo para o mais distante."
                >
                  <div className="ui-fields">
                    <label className="ui-field">
                      Tamanho do lote (dias)
                      <input
                        type="number"
                        min={BATCH_DAYS_LIMITS.min}
                        max={BATCH_DAYS_LIMITS.max}
                        value={values.batchDays}
                        aria-invalid={errors.batchDays ? true : undefined}
                        onChange={(e) => set({ batchDays: e.target.value })}
                      />
                      {fieldError("batchDays")}
                    </label>
                  </div>
                  <p className="muted">
                    Sugerido: {DEFAULT_BATCH_DAYS} dias, entre {BATCH_DAYS_LIMITS.min} e {BATCH_DAYS_LIMITS.max}. Lote menor deixa cada etapa mais curta e mostra no log onde houve falha.
                  </p>
                </FormSection>
                <FormSection
                  title="Releitura periódica"
                  description="Além de ressincronizar quando a escala muda, o plugin relê a escala de tempos em tempos. É a rede de segurança para escala publicada sem evento e override apagado à mão no Splunk."
                >
                  <label className="ui-choice">
                    <input
                      type="checkbox"
                      checked={values.refreshEnabled}
                      onChange={(e) => set({ refreshEnabled: e.target.checked })}
                    />
                    Reler a escala periodicamente
                  </label>
                  <div className="ui-fields">
                    <label className="ui-field">
                      Reler a cada (minutos)
                      <input
                        type="number"
                        min={SYNC_SCHEDULE_LIMITS.refreshIntervalMinutes.min}
                        max={SYNC_SCHEDULE_LIMITS.refreshIntervalMinutes.max}
                        disabled={!values.refreshEnabled}
                        value={values.refreshIntervalMinutes}
                        aria-invalid={errors.refreshIntervalMinutes ? true : undefined}
                        onChange={(e) => set({ refreshIntervalMinutes: e.target.value })}
                      />
                      {fieldError("refreshIntervalMinutes")}
                    </label>
                  </div>
                  <p className="muted">
                    Sugerido: {formatMinutes(SYNC_SCHEDULE_DEFAULTS.refreshIntervalMinutes)}. Desligada, o alerta de sincronização parada deixa de valer para esta equipe.
                  </p>
                </FormSection>
                <FormSection
                  title="Nova tentativa após falha"
                  description="Depois de uma sincronização com falha ou parcial, o plugin espera antes de tentar de novo, para não sobrecarregar o Splunk."
                >
                  <label className="ui-choice">
                    <input
                      type="checkbox"
                      checked={values.retryEnabled}
                      disabled={!values.refreshEnabled}
                      onChange={(e) => set({ retryEnabled: e.target.checked })}
                    />
                    Tentar de novo depois de uma falha
                  </label>
                  <div className="ui-fields">
                    <label className="ui-field">
                      Nova tentativa após (minutos)
                      <input
                        type="number"
                        min={SYNC_SCHEDULE_LIMITS.retryIntervalMinutes.min}
                        max={SYNC_SCHEDULE_LIMITS.retryIntervalMinutes.max}
                        disabled={!values.refreshEnabled || !values.retryEnabled}
                        value={values.retryIntervalMinutes}
                        aria-invalid={errors.retryIntervalMinutes ? true : undefined}
                        onChange={(e) => set({ retryIntervalMinutes: e.target.value })}
                      />
                      {fieldError("retryIntervalMinutes")}
                    </label>
                    <label className="ui-field">
                      Equipe sem turnos publicados (minutos)
                      <input
                        type="number"
                        min={SYNC_SCHEDULE_LIMITS.skippedRetryMinutes.min}
                        max={SYNC_SCHEDULE_LIMITS.skippedRetryMinutes.max}
                        disabled={!values.refreshEnabled || !values.retryEnabled}
                        value={values.skippedRetryMinutes}
                        aria-invalid={errors.skippedRetryMinutes ? true : undefined}
                        onChange={(e) => set({ skippedRetryMinutes: e.target.value })}
                      />
                      {fieldError("skippedRetryMinutes")}
                    </label>
                  </div>
                  <p className="muted">
                    Só vale enquanto a releitura periódica estiver ligada. Sugerido: {formatMinutes(SYNC_SCHEDULE_DEFAULTS.retryIntervalMinutes)} após falha e {formatMinutes(SYNC_SCHEDULE_DEFAULTS.skippedRetryMinutes)} para equipe sem turnos publicados (o gestor ainda pode estar montando a escala).
                  </p>
                </FormSection>
                <FormSection
                  title="Resumo"
                  description="O que a configuração acima faz. Mudança na escala (publicar, editar, excluir) sempre ressincroniza sozinha, cerca de 2 minutos depois."
                >
                  <p role="status">{syncScheduleSummary(values)}</p>
                  {Number(values.horizonDays) > SPLUNK_MAX_AHEAD_DAYS && (
                    <p className="muted">
                      Escala além de {SPLUNK_MAX_AHEAD_DAYS} dias fica pendente e é agendada sozinha, no dia em que o primeiro plantão pendente passa a caber na janela do Splunk.
                    </p>
                  )}
                </FormSection>
              </>
            )}
            {step === "esc" && (
              <>
                <FormSection
                  title="Escalonamento"
                  description="Se o plantonista não atender no tempo abaixo, a chamada escala para o fallback."
                >
                  <div className="ui-fields">
                    <label className="ui-field">
                      Escalar para o fallback após (minutos)
                      <input
                        type="number"
                        min={0}
                        max={1440}
                        value={values.fallbackDelayMinutes}
                        aria-invalid={
                          errors.fallbackDelayMinutes ? true : undefined
                        }
                        onChange={(e) =>
                          set({ fallbackDelayMinutes: e.target.value })
                        }
                      />
                      {fieldError("fallbackDelayMinutes")}
                    </label>
                  </div>
                  <fieldset className="ui-choice-group">
                    <legend>Membros do fallback</legend>
                    {members.length === 0 ? (
                      <p className="muted">
                        Nenhum membro da equipe participa do rodízio.
                      </p>
                    ) : (
                      <FallbackMembers
                        members={members}
                        selected={values.fallbackUserIds}
                        onToggle={toggleMember}
                      />
                    )}
                    {droppedFallback > 0 && (
                      <p className="muted" role="status">
                        {droppedFallback === 1
                          ? "1 membro do fallback saiu do rodízio e foi removido da seleção."
                          : `${droppedFallback} membros do fallback saíram do rodízio e foram removidos da seleção.`}{" "}
                        Salve para aplicar.
                      </p>
                    )}
                  </fieldset>
                </FormSection>
                <FormSection
                  title="Fallback de plantão"
                  description="Quando o fallback é o próprio plantonista do turno, a segunda chamada não chega a ninguém novo. Escolha quem recebe no lugar dele."
                >
                  <fieldset className="ui-choice-group">
                    <legend>Quem recebe a segunda chamada</legend>
                    <ul className="ui-choice-list" aria-label="Quem recebe a segunda chamada">
                      <li>
                        <label className="ui-choice">
                          <input
                            type="radio"
                            name="fallbackOnDutyStrategy"
                            checked={values.fallbackOnDutyStrategy === "next_fallback"}
                            onChange={() => set({ fallbackOnDutyStrategy: "next_fallback" })}
                          />
                          Próximo membro da lista de fallback
                        </label>
                      </li>
                      <li>
                        <label className="ui-choice">
                          <input
                            type="radio"
                            name="fallbackOnDutyStrategy"
                            checked={values.fallbackOnDutyStrategy === "manager"}
                            onChange={() => set({ fallbackOnDutyStrategy: "manager" })}
                          />
                          Gestor
                        </label>
                      </li>
                    </ul>
                  </fieldset>
                  <div className="ui-fields">
                    <label className="ui-field">
                      Gestor{values.fallbackOnDutyStrategy === "next_fallback" ? " (se nenhum fallback estiver livre)" : ""}
                      <select
                        value={values.fallbackManagerId}
                        aria-invalid={errors.fallbackManagerId ? true : undefined}
                        onChange={(e) => set({ fallbackManagerId: e.target.value })}
                      >
                        <option value="">Nenhum</option>
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                      {fieldError("fallbackManagerId")}
                    </label>
                  </div>
                </FormSection>
                <details
                  open={
                    handoffOpen ||
                    config.handoffOffsetMinutes !== 0 ||
                    Boolean(errors.handoffMinutes)
                  }
                  onToggle={(e) => setHandoffOpen(e.currentTarget.open)}
                >
                  <summary>Avançado: horário da troca no Splunk</summary>
                  <FormSection
                    title="Horário da troca no Splunk"
                    description="Por padrão a chamada troca exatamente no início do plantão. Ajuste só se precisar antecipar ou atrasar a troca no Splunk. Não envia e-mail: para avisar as pessoas, use a aba Avisos."
                  >
                    <div className="ui-fields">
                      <label className="ui-field">
                        Momento da troca
                        <select
                          value={values.handoffDirection}
                          onChange={(e) =>
                            set({
                              handoffDirection: e.target
                                .value as HandoffDirection,
                            })
                          }
                        >
                          {(
                            Object.keys(
                              HANDOFF_DIRECTION_LABEL,
                            ) as HandoffDirection[]
                          ).map((d) => (
                            <option key={d} value={d}>
                              {HANDOFF_DIRECTION_LABEL[d]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="ui-field">
                        Minutos de diferença
                        <input
                          type="number"
                          min={0}
                          max={MAX_OFFSET_MINUTES}
                          value={values.handoffMinutes}
                          aria-invalid={
                            errors.handoffMinutes ? true : undefined
                          }
                          onChange={(e) =>
                            set({ handoffMinutes: e.target.value })
                          }
                        />
                        {fieldError("handoffMinutes")}
                      </label>
                      <p className="ui-field ui-field--wide muted">
                        Hoje: a chamada troca{" "}
                        {handoffText(handoffOffsetOf(values))}. O fim de cada
                        plantão acompanha a mesma diferença.
                      </p>
                    </div>
                  </FormSection>
                </details>
              </>
            )}
            <FormActions
              busy={busy}
              saveDisabled={!available}
              onCancel={back}
            />
          </form>
        )}
      </div>
      {confirmingApply && (
        <ConfirmDialog
          title="Substituir os passos da política?"
          message={`Os passos de ${config.escalationPolicy} serão substituídos: usuário base no primeiro passo e o fallback no seguinte. Passos criados à mão no Splunk serão perdidos.`}
          confirmLabel="Substituir"
          busy={policyBusy}
          onConfirm={() => void applyPolicy(true)}
          onCancel={() => setConfirmingApply(false)}
        />
      )}
    </>
  );
}

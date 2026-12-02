import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ConfirmDialog, FormActions, FormPage, FormSection } from '@plantao365/web-sdk';
import {
  apiPath,
  HANDOFF_DIRECTION_LABEL,
  handoffOffsetOf,
  handoffText,
  MAX_OFFSET_MINUTES,
  SECRET_FIELDS,
  SECRET_LABEL,
  SPLUNK_PATH,
  valuesFrom,
  validateConfig,
  type ConfigErrors,
  type ConfigValues,
  type HandoffDirection,
  type SecretField,
  type SplunkConfig,
  type SplunkTeam,
  type TeamMember,
} from './types';

interface ConfigResponse {
  available: boolean;
  config: SplunkConfig;
}

/** Configuração da integração da equipe ativa: conexão, troca da chamada e fallback (rota própria). */
export function ConfigForm() {
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState<ConfigResponse | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [values, setValues] = useState<ConfigValues | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<ConfigErrors>({});
  const [busy, setBusy] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [splunkTeams, setSplunkTeams] = useState<SplunkTeam[] | null>(null);
  const [teamSlug, setTeamSlug] = useState('');
  const [policyName, setPolicyName] = useState('');
  const [confirmingApply, setConfirmingApply] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      api.get<ConfigResponse>(apiPath('/config'), controller.signal),
      api.get<{ members: TeamMember[] }>(apiPath('/members'), controller.signal),
    ])
      .then(([cfg, mem]) => {
        setLoaded(cfg);
        setMembers(mem.members);
        setValues(valuesFrom(cfg.config));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : 'Não foi possível carregar a configuração.');
      });
    return () => controller.abort();
  }, []);

  const back = () => void navigate(SPLUNK_PATH);
  const crumbs = [{ label: 'Splunk On-Call', to: SPLUNK_PATH }, { label: 'Configuração' }];

  if (loadError) {
    return (
      <FormPage crumbs={crumbs} title="Configuração" onSubmit={back}>
        <p className="alert" role="alert">
          {loadError}
        </p>
        <div className="ui-actions">
          <button type="button" className="btn" onClick={back}>
            Voltar para a integração
          </button>
        </div>
      </FormPage>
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
    setValues({ ...values, ...patch });
  };

  const save = async () => {
    const found = validateConfig(values, config);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api.put(
        apiPath('/config'),
        {
          enabled: values.enabled,
          handoffOffsetMinutes: handoffOffsetOf(values),
          apiUrl: values.apiUrl.trim(),
          escalationPolicy: values.escalationPolicy.trim(),
          baseUsername: values.baseUsername.trim(),
          fallbackUserIds: values.fallbackUserIds,
          fallbackDelayMinutes: Number(values.fallbackDelayMinutes),
          // Só segue credencial digitada agora; em branco mantém a guardada no servidor.
          ...Object.fromEntries(
            SECRET_FIELDS.filter((f) => values[f].trim()).map((f) => [f, values[f].trim()]),
          ),
        },
        { successMessage: 'Configuração salva.' },
      );
      back();
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

  const loadSplunkTeams = async () => {
    setPolicyBusy(true);
    try {
      const { teams } = await api.get<{ teams: SplunkTeam[] }>(apiPath('/policy/teams'));
      setSplunkTeams(teams);
      setTeamSlug(teams[0]?.slug ?? '');
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setPolicyBusy(false);
    }
  };

  /** Cria ou atualiza a política no Splunk com a configuração SALVA; depois relê o slug. */
  const applyPolicy = async (confirmReplace: boolean) => {
    setPolicyBusy(true);
    try {
      const { slug } = await api.post<{ slug: string }>(
        apiPath('/policy'),
        { teamSlug, name: policyName.trim() || undefined, confirmReplace },
        { successMessage: config.escalationPolicy ? 'Política do Splunk atualizada.' : 'Política criada no Splunk.' },
      );
      setLoaded({ ...loaded, config: { ...config, escalationPolicy: slug } });
      setValues({ ...values, escalationPolicy: slug });
      setSplunkTeams(null);
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setPolicyBusy(false);
      setConfirmingApply(false);
    }
  };

  const canManagePolicy =
    available &&
    config.baseUsername !== '' &&
    config.secrets.apiId.set &&
    config.secrets.apiKey.set;

  const fieldError = (key: keyof ConfigValues) =>
    errors[key] && (
      <span className="ui-field-error" role="alert">
        {errors[key]}
      </span>
    );

  const toggleMember = (id: string) =>
    set({
      fallbackUserIds: values.fallbackUserIds.includes(id)
        ? values.fallbackUserIds.filter((m) => m !== id)
        : [...values.fallbackUserIds, id],
    });

  const secretInput = (field: SecretField) => {
    const state = config.secrets[field];
    return (
      <label key={field} className="ui-field">
        {SECRET_LABEL[field]}
        <input
          type="password"
          autoComplete="off"
          value={values[field]}
          placeholder={
            state.set
              ? `${state.hint ?? '••••'} (em branco mantém a atual)`
              : field === 'routingKey'
                ? 'Opcional: só para ligar a política'
                : 'Não definida'
          }
          aria-invalid={errors[field] ? true : undefined}
          onChange={(e) => set({ [field]: e.target.value })}
        />
        {fieldError(field)}
      </label>
    );
  };

  return (
    <>
    <FormPage
      crumbs={crumbs}
      title="Configuração do Splunk On-Call"
      description="Vale para a equipe ativa. As credenciais são guardadas cifradas e nunca voltam para a tela."
      onSubmit={() => void save()}
    >
      {!available && (
        <p className="alert" role="alert">
          O servidor não tem a chave de criptografia (SPLUNK_PLUGIN_KEK): não é possível salvar credenciais.
        </p>
      )}
      <FormSection title="Conexão" description="Endereço e credenciais da API do Splunk On-Call.">
        <div className="ui-fields">
          <label className="ui-field ui-field--wide">
            Endereço da API
            <input
              type="url"
              value={values.apiUrl}
              aria-invalid={errors.apiUrl ? true : undefined}
              onChange={(e) => set({ apiUrl: e.target.value })}
            />
            {fieldError('apiUrl')}
          </label>
          {SECRET_FIELDS.map(secretInput)}
          <label className="ui-field">
            Política de escalonamento (slug)
            <input
              type="text"
              placeholder="pol-xxxxxxxxxxxxxxxx"
              value={values.escalationPolicy}
              aria-invalid={errors.escalationPolicy ? true : undefined}
              onChange={(e) => set({ escalationPolicy: e.target.value })}
            />
            {fieldError('escalationPolicy')}
          </label>
          <label className="ui-field">
            Usuário base da política
            <input
              type="text"
              placeholder="username no Splunk"
              value={values.baseUsername}
              aria-invalid={errors.baseUsername ? true : undefined}
              onChange={(e) => set({ baseUsername: e.target.value })}
            />
            {fieldError('baseUsername')}
          </label>
        </div>
      </FormSection>
      <FormSection
        title="Política no Splunk"
        description="O plugin cria e mantém a política dedicada: a rotação (ou o usuário base) no primeiro passo e o fallback no seguinte, após o tempo de escalonamento."
      >
        {!canManagePolicy ? (
          <p className="muted">
            Salve a conexão (credenciais) e o usuário base para criar ou atualizar a política.
          </p>
        ) : config.escalationPolicy ? (
          <div className="ui-fields">
            <p className="ui-field ui-field--wide">
              Usa a configuração salva ({config.escalationPolicy}). Substitui os passos da política pelo
              usuário base e pelo fallback.
            </p>
            <button
              type="button"
              className="btn"
              disabled={policyBusy}
              onClick={() => setConfirmingApply(true)}
            >
              Aplicar usuário base e fallback
            </button>
          </div>
        ) : splunkTeams === null ? (
          <div className="ui-fields">
            <p className="ui-field ui-field--wide">Ainda não há política. Escolha o time do Splunk para criá-la.</p>
            <button
              type="button"
              className="btn"
              disabled={policyBusy}
              onClick={() => void loadSplunkTeams()}
            >
              Carregar times do Splunk
            </button>
          </div>
        ) : (
          <div className="ui-fields">
            <label className="ui-field">
              Time do Splunk
              <select value={teamSlug} onChange={(e) => setTeamSlug(e.target.value)}>
                {splunkTeams.map((t) => (
                  <option key={t.slug} value={t.slug}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="ui-field">
              Nome da política
              <input
                type="text"
                placeholder="Plantão365 - nome da equipe"
                value={policyName}
                onChange={(e) => setPolicyName(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn"
              disabled={policyBusy || !teamSlug}
              onClick={() => void applyPolicy(false)}
            >
              Criar política no Splunk
            </button>
          </div>
        )}
      </FormSection>
      <FormSection
        title="Troca da chamada"
        description="O plugin lê a escala publicada e troca quem recebe a chamada em cada plantão. Defina se a troca acontece antes ou depois do início do turno."
      >
        <div className="ui-fields">
          <label className="ui-field">
            Momento da troca
            <select
              value={values.handoffDirection}
              onChange={(e) => set({ handoffDirection: e.target.value as HandoffDirection })}
            >
              {(Object.keys(HANDOFF_DIRECTION_LABEL) as HandoffDirection[]).map((d) => (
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
              aria-invalid={errors.handoffMinutes ? true : undefined}
              onChange={(e) => set({ handoffMinutes: e.target.value })}
            />
            {fieldError('handoffMinutes')}
          </label>
          <p className="ui-field ui-field--wide muted">
            Hoje: a chamada troca {handoffText(handoffOffsetOf(values))}. Com 0 minutos, a troca é
            exatamente no início. O fim de cada plantão acompanha a mesma diferença.
          </p>
        </div>
      </FormSection>
      <FormSection title="Escalonamento" description="A chamada toca primeiro para o plantonista; se ele não atender no tempo abaixo, escala para o fallback. Quem também é avisado quando a troca falha.">
        <div className="ui-fields">
          <label className="ui-field">
            Escalar para o fallback após (minutos)
            <input
              type="number"
              min={0}
              max={1440}
              value={values.fallbackDelayMinutes}
              aria-invalid={errors.fallbackDelayMinutes ? true : undefined}
              onChange={(e) => set({ fallbackDelayMinutes: e.target.value })}
            />
            {fieldError('fallbackDelayMinutes')}
          </label>
        </div>
        <fieldset className="ui-choice-group">
          <legend>Membros do fallback</legend>
          {members.length === 0 ? (
            <p className="muted">Nenhum membro ativo na equipe.</p>
          ) : (
            <ul className="ui-choice-list" aria-label="Membros do fallback">
              {members.map((m) => (
                <li key={m.id}>
                  <label className="ui-choice">
                    <input
                      type="checkbox"
                      checked={values.fallbackUserIds.includes(m.id)}
                      onChange={() => toggleMember(m.id)}
                    />
                    {m.name}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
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
      <FormActions busy={busy} saveDisabled={!available} onCancel={back} />
    </FormPage>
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

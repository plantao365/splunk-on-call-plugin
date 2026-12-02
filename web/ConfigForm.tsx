import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api, ConfirmDialog, FormActions, FormPage, FormSection } from '@plantao365/web-sdk';
import { InfoHint } from './InfoHint';
import { RemindersList } from './RemindersList';
import { SplunkTeamPicker } from './SplunkTeamPicker';
import {
  apiPath,
  HANDOFF_DIRECTION_LABEL,
  handoffOffsetOf,
  handoffText,
  MAX_OFFSET_MINUTES,
  FORM_SECRET_FIELDS,
  SECRET_LABEL,
  SPLUNK_PATH,
  valuesFrom,
  validateConfig,
  type ConfigErrors,
  type ConfigValues,
  type HandoffDirection,
  type SecretField,
  type SplunkConfig,
  type TeamMember,
  type TeamUser,
} from './types';

type TabId = 'connection' | 'escalation' | 'reminders';
const TABS: { id: TabId; label: string }[] = [
  { id: 'connection', label: 'Conexão' },
  { id: 'escalation', label: 'Escalonamento' },
  { id: 'reminders', label: 'Avisos' },
];
/** Aba de cada campo, na ordem em que aparecem (a primeira com erro é aberta ao salvar). */
const TAB_OF_FIELD: Partial<Record<keyof ConfigValues, TabId>> = {
  apiUrl: 'connection',
  apiId: 'connection',
  apiKey: 'connection',
  baseUsername: 'connection',
  escalationPolicy: 'connection',
  handoffMinutes: 'escalation',
  fallbackDelayMinutes: 'escalation',
};

const SECRET_HELP: Record<'apiId' | 'apiKey', { title: string; steps: string[] }> = {
  apiId: {
    title: 'Como obter o API ID',
    steps: [
      'Entre no Splunk On-Call como administrador.',
      'Abra Integrations > API.',
      'Se a API ainda não estiver ativa, clique em "Enable API".',
      'Copie o API ID exibido na página.',
    ],
  },
  apiKey: {
    title: 'Como obter a API key',
    steps: [
      'Na mesma tela (Integrations > API), clique em "Generate Key".',
      'Copie a chave na hora: ela é ligada ao seu usuário e a tela pode não mostrá-la de novo.',
      'O plugin guarda a chave cifrada e nunca a exibe depois de salva.',
    ],
  },
};


interface ConfigResponse {
  available: boolean;
  config: SplunkConfig;
}

/** Configuração da integração da equipe ativa: conexão, troca da chamada e fallback (rota própria). */
export function ConfigForm() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: TabId = TABS.some((t) => t.id === requested) ? (requested as TabId) : 'connection';
  const setTab = (id: TabId) => setParams({ tab: id }, { replace: true });
  const [loaded, setLoaded] = useState<ConfigResponse | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [values, setValues] = useState<ConfigValues | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [errors, setErrors] = useState<ConfigErrors>({});
  const [busy, setBusy] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [teamUsers, setTeamUsers] = useState<TeamUser[] | null>(null);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [openHelp, setOpenHelp] = useState<SecretField | null>(null);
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

  const teamSlugSaved = loaded?.config.splunkTeamSlug ?? '';
  const canListUsers =
    !!loaded?.available && loaded.config.secrets.apiId.set && loaded.config.secrets.apiKey.set && teamSlugSaved !== '';
  useEffect(() => {
    setTeamUsers(null);
    setUsersError(null);
    if (!canListUsers) return;
    const controller = new AbortController();
    api
      .get<{ users: TeamUser[] }>(apiPath('/splunk/team-users'), controller.signal)
      .then((r) => setTeamUsers(r.users))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setUsersError(err instanceof Error ? err.message : 'Não foi possível listar os usuários do time.');
      });
    return () => controller.abort();
  }, [canListUsers, teamSlugSaved]);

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
    const failing = Object.keys(found) as (keyof ConfigValues)[];
    if (failing.length > 0) {
      const first = TABS.find((t) => failing.some((f) => TAB_OF_FIELD[f] === t.id));
      if (first) setTab(first.id);
      return;
    }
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
            FORM_SECRET_FIELDS.filter((f) => values[f].trim()).map((f) => [f, values[f].trim()]),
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

  /** Cria ou atualiza a política no Splunk com a configuração SALVA; depois relê o slug. */
  const applyPolicy = async (confirmReplace: boolean) => {
    setPolicyBusy(true);
    try {
      const { slug } = await api.post<{ slug: string }>(
        apiPath('/policy'),
        { teamSlug: config.splunkTeamSlug, name: policyName.trim() || undefined, confirmReplace },
        { successMessage: config.escalationPolicy ? 'Política do Splunk atualizada.' : 'Política criada no Splunk.' },
      );
      setLoaded({ ...loaded, config: { ...config, escalationPolicy: slug } });
      setValues({ ...values, escalationPolicy: slug });
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setPolicyBusy(false);
      setConfirmingApply(false);
    }
  };

  /** Salva o usuário base na hora (a policy só é montada com valores salvos). */
  const chooseBaseUser = async (username: string) => {
    if (!username) return;
    setPolicyBusy(true);
    try {
      await api.put(apiPath('/base-user'), { username }, { successMessage: 'Usuário base salvo.' });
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
    config.splunkTeamSlug !== '' &&
    config.baseUsername !== '' &&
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
    setTestResult(null);
    try {
      const body: Record<string, string> = { apiUrl: values.apiUrl.trim() };
      for (const f of FORM_SECRET_FIELDS) if (values[f].trim()) body[f] = values[f].trim();
      const { teams } = await api.post<{ teams: number }>(apiPath('/connection/test'), body);
      setTestResult(`Conexão ok: ${teams} time(s) encontrado(s) no Splunk.`);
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
          placeholder={state.set ? `${state.hint ?? '••••'} (em branco mantém a atual)` : 'Não definida'}
          aria-invalid={errors[field] ? true : undefined}
          onChange={(e) => set({ [field]: e.target.value })}
        />
        {fieldError(field)}
      </div>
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
      <div className="splunk-tabs" role="tablist" aria-label="Seções da configuração">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`splunk-tab-${t.id}`}
            className="splunk-tab"
            aria-selected={tab === t.id}
            aria-controls="splunk-tab-panel"
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div id="splunk-tab-panel" role="tabpanel" aria-labelledby={`splunk-tab-${tab}`} className="splunk-tab-panel">
      {tab === 'connection' && (
        <>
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
          {FORM_SECRET_FIELDS.map(secretInput)}
          <div className="ui-field ui-field--wide">
            <span>
              <button type="button" className="btn" disabled={testing || !available} onClick={() => void testConnection()}>
                Testar conexão
              </button>
            </span>
            {testResult && <span role="status">{testResult}</span>}
          </div>
        </div>
      </FormSection>
      <FormSection
        title="Time e política no Splunk"
        description="O plugin cria e mantém a política dedicada: a rotação (ou o usuário base) no primeiro passo e o fallback no seguinte, após o tempo de escalonamento."
      >
        {!(config.secrets.apiId.set && config.secrets.apiKey.set) ? (
          <p className="muted">
            A política é criada pelo plugin, você não precisa criá-la no Splunk. Salve a conexão (API ID e API
            key), escolha o time e o usuário base e clique em "Criar política no Splunk": o plugin cria e guarda
            o slug sozinho.
          </p>
        ) : (
          <div className="ui-fields">
            <SplunkTeamPicker
              current={config.splunkTeamSlug}
              onSaved={(slug) => setLoaded({ ...loaded, config: { ...config, splunkTeamSlug: slug } })}
            />
            {config.splunkTeamSlug !== '' && (
              <label className="ui-field">
                Usuário base da política
                <select
                  value={values.baseUsername}
                  disabled={policyBusy || teamUsers === null}
                  aria-invalid={errors.baseUsername ? true : undefined}
                  onChange={(e) => void chooseBaseUser(e.target.value)}
                >
                  <option value="">Escolha um usuário do time</option>
                  {values.baseUsername !== '' && !teamUsers?.some((u) => u.username === values.baseUsername) && (
                    <option value={values.baseUsername}>{values.baseUsername}</option>
                  )}
                  {(teamUsers ?? []).map((u) => (
                    <option key={u.username} value={u.username}>
                      {u.name ? `${u.name} (${u.username})` : u.username}
                    </option>
                  ))}
                </select>
                {usersError && (
                  <span className="ui-field-error" role="alert">
                    {usersError}
                  </span>
                )}
                {fieldError('baseUsername')}
              </label>
            )}
          </div>
        )}
        {config.splunkTeamSlug === '' && fieldError('baseUsername')}
        {canManagePolicy && config.escalationPolicy && (
          <div className="ui-fields">
            <div className="ui-field ui-field--wide">
              Política
              <div className="splunk-inline">
                <strong className="splunk-value">{config.escalationPolicy}</strong>
                <button type="button" className="btn sm" disabled={policyBusy} onClick={() => setConfirmingApply(true)}>
                  Aplicar usuário base e fallback
                </button>
              </div>
              <span>Aplicar substitui os passos da política pelo usuário base e pelo fallback.</span>
            </div>
          </div>
        )}
        {canManagePolicy && !config.escalationPolicy && (
          <div className="ui-fields">
            <label className="ui-field">
              Nome da política
              <input
                type="text"
                placeholder="Plantão365 - nome da equipe"
                value={policyName}
                onChange={(e) => setPolicyName(e.target.value)}
              />
            </label>
            <button type="button" className="btn" disabled={policyBusy} onClick={() => void applyPolicy(false)}>
              Criar política no Splunk
            </button>
          </div>
        )}
        {config.secrets.apiId.set && config.secrets.apiKey.set && !canManagePolicy && (
          <p className="muted">Escolha o time e o usuário base para criar a política.</p>
        )}
        {fieldError('escalationPolicy')}
        <details>
          <summary>Avançado: usar uma política que já existe</summary>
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
        </details>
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
      {tab === 'escalation' && (
        <>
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
      <details
        open={handoffOpen || config.handoffOffsetMinutes !== 0 || Boolean(errors.handoffMinutes)}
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
            Hoje: a chamada troca {handoffText(handoffOffsetOf(values))}. O fim de cada plantão acompanha a
            mesma diferença.
          </p>
        </div>
      </FormSection>
      </details>
        </>
      )}
      {tab === 'reminders' && (
        <RemindersList
          rules={config.reminders}
          onChange={(reminders) => setLoaded({ ...loaded, config: { ...config, reminders } })}
        />
      )}
      </div>
      {tab !== 'reminders' && <FormActions busy={busy} saveDisabled={!available} onCancel={back} />}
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

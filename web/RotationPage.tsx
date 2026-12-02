import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, FormActions, FormPage, FormSection } from '@plantao365/web-sdk';
import { SplunkTeamPicker } from './SplunkTeamPicker';
import { apiPath, SPLUNK_PATH, type CoverageWindow, type RotationSettings, type SplunkConfig } from './types';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function validate(r: RotationSettings): string | null {
  for (const [label, w] of [['Dias de semana', r.weekday], ['Fins de semana', r.weekend]] as const) {
    if (!TIME.test(w.start) || !TIME.test(w.end)) return `${label}: informe o horário no formato HH:MM.`;
    if (w.start === w.end) return `${label}: início e fim não podem ser iguais.`;
  }
  if (!r.weekday.enabled && !r.weekend.enabled) return 'Ative ao menos um período de cobertura.';
  return null;
}

/** Janelas de cobertura da rotation (dias úteis e fins de semana), criação no Splunk e routing key. */
export function RotationPage() {
  const navigate = useNavigate();
  const [config, setConfig] = useState<SplunkConfig | null>(null);
  const [values, setValues] = useState<RotationSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [routingKey, setRoutingKey] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ config: SplunkConfig }>(apiPath('/config'), controller.signal)
      .then((r) => {
        setConfig(r.config);
        setValues(r.config.rotation);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : 'Não foi possível carregar a configuração.');
      });
    return () => controller.abort();
  }, []);

  const back = () => void navigate(SPLUNK_PATH);
  const crumbs = [{ label: 'Splunk On-Call', to: SPLUNK_PATH }, { label: 'Rotação' }];

  if (loadError) {
    return (
      <FormPage crumbs={crumbs} title="Rotação" onSubmit={back}>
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
  if (!config || !values) {
    return (
      <p className="status" role="status">
        Carregando…
      </p>
    );
  }

  const patch = (key: 'weekday' | 'weekend', change: Partial<CoverageWindow>) => {
    setError(null);
    setValues({ ...values, [key]: { ...values[key], ...change } });
  };

  const save = async () => {
    const found = validate(values);
    setError(found);
    if (found) return;
    setBusy(true);
    try {
      await api.put(apiPath('/rotation/settings'), values, { successMessage: 'Horários da rotação salvos.' });
      back();
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

  const createRotation = async () => {
    setRemoteBusy(true);
    try {
      const { slug, outdated } = await api.post<{ slug: string; outdated: boolean }>(
        apiPath('/rotation'),
        {},
        { successMessage: 'Rotação pronta no Splunk.' },
      );
      setConfig({ ...config, rotationSlug: slug, rotationOutdated: outdated === true });
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setRemoteBusy(false);
    }
  };

  const linkKey = async () => {
    setRemoteBusy(true);
    try {
      const typed = routingKey.trim();
      await api.post(apiPath('/routing-key'), typed ? { routingKey: typed } : {}, { successMessage: 'Routing key ligada à política.' });
      if (typed) setConfig({ ...config, secrets: { ...config.secrets, routingKey: { set: true, hint: `••••${typed.slice(-4)}` } } });
      setRoutingKey('');
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setRemoteBusy(false);
    }
  };

  const windowFields = (key: 'weekday' | 'weekend', label: string) => (
    <div className="ui-fields" role="group" aria-label={label}>
      <label className="ui-choice">
        <input
          type="checkbox"
          checked={values[key].enabled}
          onChange={(e) => patch(key, { enabled: e.target.checked })}
        />
        {label}
      </label>
      <label className="ui-field">
        Início ({label.toLowerCase()})
        <input type="time" value={values[key].start} onChange={(e) => patch(key, { start: e.target.value })} />
      </label>
      <label className="ui-field">
        Fim ({label.toLowerCase()})
        <input type="time" value={values[key].end} onChange={(e) => patch(key, { end: e.target.value })} />
      </label>
    </div>
  );

  const ready = config.splunkTeamSlug !== '' && config.baseUsername !== '';

  return (
    <FormPage
      crumbs={crumbs}
      title="Rotação no Splunk"
      description="Janelas de cobertura da rotação criada pelo plugin. Horários no fuso de São Paulo."
      onSubmit={() => void save()}
    >
      <FormSection title="Time do Splunk" description="A rotação, a política e os membros ficam neste time.">
        <SplunkTeamPicker current={config.splunkTeamSlug} onSaved={(slug) => setConfig({ ...config, splunkTeamSlug: slug, rotationSlug: '' })} />
      </FormSection>
      <FormSection
        title="Janelas de cobertura"
        description="Fim menor que o início atravessa a meia-noite (ex.: 18:00 a 08:00)."
      >
        {windowFields('weekday', 'Dias de semana')}
        {windowFields('weekend', 'Fins de semana')}
        <p className="muted">
          Feriados não cabem na rotação do Splunk (a máscara dos turnos só tem dia da semana e horário; não
          há rotação de feriado): quem cobre um feriado é o override gerado a partir do plantão publicado no
          Plantão365.
        </p>
        {error && (
          <p className="ui-field-error" role="alert">
            {error}
          </p>
        )}
      </FormSection>
      <FormSection
        title="Criar no Splunk"
        description="Usa os horários SALVOS. A rotação tem o usuário base como único membro; os overrides trocam quem atende."
      >
        {!ready ? (
          <p className="muted">Escolha o time do Splunk e salve o usuário base na configuração para criar a rotação.</p>
        ) : (
          <div className="ui-fields">
            {config.rotationOutdated && (
              <p className="ui-field-error ui-field--wide" role="alert">
                Os horários ou o usuário base mudaram depois que a rotação foi criada, e o Splunk continua com
                os antigos. Não há como atualizar uma rotação existente por aqui (não encontrei esse endpoint
                na API pública): ajuste os turnos em Teams &gt; Rotations no Splunk, ou exclua a rotação lá e
                clique em "Criar rotação no Splunk" de novo.
              </p>
            )}
            <p className="ui-field ui-field--wide">
              {config.rotationSlug
                ? `Rotação criada (${config.rotationSlug}). Reaplique a política na configuração para usá-la no primeiro passo.`
                : 'A rotação ainda não foi criada no Splunk.'}
            </p>
            <button type="button" className="btn" disabled={remoteBusy} onClick={() => void createRotation()}>
              {config.rotationSlug ? 'Verificar rotação' : 'Criar rotação no Splunk'}
            </button>
            {config.escalationPolicy && (
              <>
                <label className="ui-field">
                  Routing key
                  <input
                    type="password"
                    autoComplete="off"
                    value={routingKey}
                    placeholder={
                      config.secrets.routingKey.set
                        ? `${config.secrets.routingKey.hint ?? '••••'} (em branco usa a salva)`
                        : 'Nome da routing key a criar'
                    }
                    onChange={(e) => setRoutingKey(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="btn"
                  disabled={remoteBusy || (routingKey.trim() === '' && !config.secrets.routingKey.set)}
                  onClick={() => void linkKey()}
                >
                  Ligar routing key à política
                </button>
              </>
            )}
          </div>
        )}
      </FormSection>
      <FormActions busy={busy} onCancel={back} />
    </FormPage>
  );
}

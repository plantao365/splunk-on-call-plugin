import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, FormPage, FormSection } from '@plantao365/web-sdk';
import { SplunkTeamPicker } from './SplunkTeamPicker';
import { apiPath, SCHEDULE_TIMES_PATH, SPLUNK_PATH, type SplunkConfig } from './types';

/** Rotation no Splunk: horários (lidos do cadastro de escala), criação no Splunk e routing key. */
export function RotationPage() {
  const navigate = useNavigate();
  const [config, setConfig] = useState<SplunkConfig | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [routingKey, setRoutingKey] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ config: SplunkConfig }>(apiPath('/config'), controller.signal)
      .then((r) => setConfig(r.config))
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
  if (!config) {
    return (
      <p className="status" role="status">
        Carregando…
      </p>
    );
  }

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

  const ready = config.splunkTeamSlug !== '' && config.baseUsername !== '';

  return (
    <FormPage
      crumbs={crumbs}
      title="Rotação no Splunk"
      description="Rotação criada pelo plugin no time do Splunk, com os horários do plantão da equipe."
      onSubmit={back}
    >
      <FormSection title="Time do Splunk" description="A rotação, a política e os membros ficam neste time.">
        <SplunkTeamPicker current={config.splunkTeamSlug} onSaved={(slug) => setConfig({ ...config, splunkTeamSlug: slug, rotationSlug: '' })} />
      </FormSection>
      <FormSection
        title="Horários de cobertura"
        description="Vêm do horário do plantão da equipe, no cadastro de escala. Fuso de São Paulo."
      >
        <div className="ui-table-wrap">
          <table className="ui-table" aria-label="Horários de cobertura">
            <thead>
              <tr>
                <th>Dias</th>
                <th>Início</th>
                <th>Fim</th>
              </tr>
            </thead>
            <tbody>
              {config.rotation.map((g) => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.start}</td>
                  <td>{g.end}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted">
          Para mudar, edite o horário do plantão em{' '}
          <Link to={SCHEDULE_TIMES_PATH}>Gestão &gt; Escala &gt; Horário do plantão</Link>. Fim menor que o início atravessa
          a meia-noite; plantão de 24 h termina um minuto antes do início.
        </p>
        <p className="muted">
          Feriados e exceções por data não cabem na rotação do Splunk (a máscara dos turnos só tem dia da semana e
          horário): quem cobre é o override gerado a partir do plantão publicado no Plantão365.
        </p>
      </FormSection>
      <FormSection
        title="Criar no Splunk"
        description="Usa os horários atuais da escala. A rotação tem o usuário base como único membro; os overrides trocam quem atende."
      >
        {!ready ? (
          <p className="muted">Escolha o time do Splunk e salve o usuário base na configuração para criar a rotação.</p>
        ) : (
          <div className="ui-fields">
            {config.rotationOutdated && (
              <p className="ui-field-error ui-field--wide" role="alert">
                Os horários da escala ou o usuário base mudaram depois que a rotação foi criada, e o Splunk continua com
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
      <div className="ui-actions">
        <button type="button" className="btn" onClick={back}>
          Voltar
        </button>
      </div>
    </FormPage>
  );
}

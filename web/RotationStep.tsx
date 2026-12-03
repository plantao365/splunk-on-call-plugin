import { useState } from 'react';
import { Link } from 'react-router';
import { api, FormSection } from '@plantao365/web-sdk';
import { apiPath, SCHEDULE_TIMES_PATH, tabPath, type SplunkConfig } from './types';

/** Etapa Rotação: horários (lidos do cadastro de escala), criação no Splunk e routing key. */
export function RotationStep({ config, onChange }: { config: SplunkConfig; onChange(config: SplunkConfig): void }) {
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [routingKey, setRoutingKey] = useState('');

  const createRotation = async () => {
    setRemoteBusy(true);
    try {
      const { slug, outdated } = await api.post<{ slug: string; outdated: boolean }>(
        apiPath('/rotation'),
        {},
        { successMessage: 'Rotação pronta no Splunk.' },
      );
      onChange({ ...config, rotationSlug: slug, rotationOutdated: outdated === true });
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
      await api.post(apiPath('/routing-key'), typed ? { routingKey: typed } : {}, {
        successMessage: 'Routing key ligada à política.',
      });
      if (typed) {
        onChange({ ...config, secrets: { ...config.secrets, routingKey: { set: true, hint: `••••${typed.slice(-4)}` } } });
      }
      setRoutingKey('');
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setRemoteBusy(false);
    }
  };

  const ready = config.splunkTeamSlug !== '' && config.baseUsername !== '';

  return (
    <>
      <FormSection
        title="Horários de cobertura"
        description="Vêm do horário do plantão da equipe, no cadastro de escala. Fuso de São Paulo."
      >
        <div className="ui-table-wrap">
          <table className="ui-table" aria-label="Horários de cobertura">
            <thead>
              <tr>
                <th scope="col">Dias</th>
                <th scope="col">Início</th>
                <th scope="col">Fim</th>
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
          <Link to={SCHEDULE_TIMES_PATH}>Gestão &gt; Escala &gt; Horário do plantão</Link>. Fim menor que o início
          atravessa a meia-noite; plantão de 24 h termina um minuto antes do início.
        </p>
        <p className="muted">
          Feriados e exceções por data não cabem na rotação do Splunk (a máscara dos turnos só tem dia da semana e
          horário): quem cobre é o override gerado a partir do plantão publicado no Plantão365.
        </p>
      </FormSection>
      <FormSection
        title="Rotação no Splunk"
        description="Usa os horários atuais da escala. O usuário base é o único membro; os overrides trocam quem atende."
      >
        {!ready ? (
          <p className="muted">
            Escolha o time do Splunk e o usuário base em{' '}
            <Link to={tabPath('config', 'team')}>Time e política</Link> para criar a rotação.
          </p>
        ) : (
          <div className="ui-fields">
            {config.rotationOutdated && (
              <p className="ui-field-error ui-field--wide" role="alert">
                Os horários da escala ou o usuário base mudaram depois que a rotação foi criada, e o Splunk continua com
                os antigos. O Splunk não permite atualizar uma rotação existente por aqui: ajuste os turnos em Teams
                &gt; Rotations no Splunk, ou exclua a rotação lá e clique em "Criar rotação no Splunk" de novo.
              </p>
            )}
            <div className="ui-field ui-field--wide">
              {config.rotationSlug
                ? `Rotação criada (${config.rotationSlug}). Reaplique a política em Time e política para usá-la no primeiro passo.`
                : 'A rotação ainda não foi criada no Splunk.'}
              <span className="splunk-inline">
                <button type="button" className="btn sm" disabled={remoteBusy} onClick={() => void createRotation()}>
                  {config.rotationSlug ? 'Verificar rotação' : 'Criar rotação no Splunk'}
                </button>
              </span>
            </div>
            {config.escalationPolicy && (
              <div className="ui-field ui-field--wide">
                <label htmlFor="splunk-routing-key">Routing key</label>
                <span className="splunk-inline">
                  <input
                    id="splunk-routing-key"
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
                  <button
                    type="button"
                    className="btn sm"
                    disabled={remoteBusy || (routingKey.trim() === '' && !config.secrets.routingKey.set)}
                    onClick={() => void linkKey()}
                  >
                    Ligar à política
                  </button>
                </span>
              </div>
            )}
          </div>
        )}
      </FormSection>
    </>
  );
}

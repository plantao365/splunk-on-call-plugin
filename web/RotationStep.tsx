import { useState } from 'react';
import { Link } from 'react-router';
import { api, FormSection } from '@plantao365/web-sdk';
import { apiPath, SCHEDULE_TIMES_PATH, tabPath, type RoutingMode, type SplunkConfig } from './types';

const MODE_LABEL: Record<RoutingMode, string> = {
  business: 'horário comercial (time todo)',
  oncall: 'plantão (plantonista e fallback)',
};

/** Etapa Rotação: horários de cobertura (lidos do cadastro de escala) e horário comercial. A rotation no Splunk é criada ao aplicar a política. */
export function RotationStep({ config, onChange }: { config: SplunkConfig; onChange(config: SplunkConfig): void }) {
  const [businessBusy, setBusinessBusy] = useState(false);
  const [peopleBusy, setPeopleBusy] = useState(false);
  const [unifiedBusy, setUnifiedBusy] = useState(false);
  const bh = config.businessHours;

  const setPeopleRotation = async (enabled: boolean) => {
    setPeopleBusy(true);
    try {
      const result = await api.put<{ enabled: boolean }>(
        apiPath('/people-rotation'),
        { enabled },
        { successMessage: enabled ? 'Rotação com as pessoas ligada.' : 'Rotação com as pessoas desligada.' },
      );
      onChange({ ...config, peopleRotation: result.enabled });
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setPeopleBusy(false);
    }
  };

  const setUnifiedPolicy = async (enabled: boolean) => {
    setUnifiedBusy(true);
    try {
      const result = await api.put<{ enabled: boolean }>(
        apiPath('/unified-policy'),
        { enabled },
        { successMessage: enabled ? 'Policy única ligada.' : 'Policy única desligada.' },
      );
      onChange({
        ...config,
        unifiedPolicy: result.enabled,
        peopleRotation: result.enabled ? true : config.peopleRotation,
        businessHours: result.enabled ? { ...config.businessHours, enabled: false, appliedMode: null } : config.businessHours,
      });
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setUnifiedBusy(false);
    }
  };

  const setBusinessHours = async (enabled: boolean) => {
    setBusinessBusy(true);
    try {
      const result = await api.put<{ enabled: boolean; policySlug: string; mode: RoutingMode | null }>(
        apiPath('/business-hours'),
        { enabled },
        { successMessage: enabled ? 'Horário comercial ligado.' : 'Horário comercial desligado.' },
      );
      onChange({
        ...config,
        businessHours: {
          enabled: result.enabled,
          policySlug: result.policySlug,
          appliedMode: result.mode,
          currentMode: config.businessHours.currentMode,
        },
      });
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusinessBusy(false);
    }
  };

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
        {config.rotationOutdated && (
          <p className="ui-field-error" role="alert">
            Os horários da escala ou o usuário base mudaram depois que a rotação foi criada no Splunk, e ela continua
            com os antigos. O Splunk não permite atualizar uma rotação existente por aqui: ajuste os turnos em Teams
            &gt; Rotations no Splunk, ou exclua a rotação lá e aplique a política de novo em Time e política.
          </p>
        )}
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
        title="Rotação com as pessoas"
        description="As telas Rotations e On-Call Schedule do Splunk passam a mostrar quem está de plantão em cada dia."
      >
        <div className="ui-fields">
          <div className="ui-field ui-field--wide">
            {config.peopleRotation
              ? 'Ligada: a rotação tem o plantonista de cada semana; feriados e exceções de data seguem como override.'
              : 'Desligada: a rotação tem só o usuário base e os overrides trazem o plantonista.'}
            <span className="splunk-inline">
              <button
                type="button"
                className="btn sm"
                disabled={peopleBusy}
                onClick={() => void setPeopleRotation(!config.peopleRotation)}
              >
                {config.peopleRotation ? 'Desligar' : 'Ligar rotação com as pessoas'}
              </button>
            </span>
          </div>
        </div>
        <p className="muted">
          A rotação é recriada no Splunk quando a escala muda (a API pública não atualiza rotação), e a política é
          religada à nova. Fora das janelas do plantão, o usuário base fica como cobertura para os overrides valerem;
          nesses horários o horário comercial roteia para a política do time todo.
        </p>
      </FormSection>
      <FormSection
        title="Policy única"
        description="Uma policy só: a rotation traz o horário comercial (todos os membros) e o plantão (cada pessoa na sua janela)."
      >
        <div className="ui-fields">
          <div className="ui-field ui-field--wide">
            {config.unifiedPolicy
              ? 'Ligada: a routing key fica sempre na policy do plantão; feriados, exceções de data e férias entram como override.'
              : 'Desligada: o horário comercial usa a policy do time todo e a routing key vira conforme o horário.'}
            <span className="splunk-inline">
              <button
                type="button"
                className="btn sm"
                disabled={unifiedBusy || config.escalationPolicy === '' || config.splunkTeamSlug === ''}
                onClick={() => void setUnifiedPolicy(!config.unifiedPolicy)}
              >
                {config.unifiedPolicy ? 'Desligar' : 'Ligar policy única'}
              </button>
            </span>
          </div>
        </div>
        <p className="muted">
          Liga também a rotação com as pessoas e desliga o horário comercial por virada de key e a jornada de trabalho.
          No expediente tocam todos os membros que participam do rodízio; fora dele, só o plantonista e o fallback. O
          usuário base fica como cobertura dos overrides: use uma conta de serviço dedicada, não a de uma pessoa.
        </p>
      </FormSection>
      <FormSection
        title="Horário comercial"
        description="No expediente, a chamada toca para o time todo ao mesmo tempo. Fora dele, em fins de semana e feriados, só o plantonista e o fallback."
      >
        {config.escalationPolicy === '' || config.splunkTeamSlug === '' ? (
          <p className="muted">
            Crie a política do plantão em <Link to={tabPath('config', 'team')}>Time e política</Link> antes.
          </p>
        ) : (
          <div className="ui-fields">
            <div className="ui-field ui-field--wide">
              {bh.enabled
                ? `Ligado (${bh.policySlug}). Agora vale ${bh.currentMode ? MODE_LABEL[bh.currentMode] : '—'}.`
                : 'Desligado: a routing key aponta sempre para a política do plantão.'}
              <span className="splunk-inline">
                <button
                  type="button"
                  className="btn sm"
                  disabled={businessBusy || config.unifiedPolicy}
                  onClick={() => void setBusinessHours(true)}
                >
                  {bh.enabled ? 'Atualizar membros' : 'Ligar horário comercial'}
                </button>
                {bh.enabled && (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={businessBusy}
                    onClick={() => void setBusinessHours(false)}
                  >
                    Desligar
                  </button>
                )}
              </span>
            </div>
          </div>
        )}
        {config.unifiedPolicy && (
          <p className="muted">Com a policy única ligada o horário comercial vai na própria rotação; esta opção fica indisponível.</p>
        )}
        <p className="muted">
          O expediente é o que sobra fora da janela do plantão acima, em dias úteis; feriados do cadastro de feriados
          contam como plantão o dia todo. A routing key vira sozinha na troca de horário (conferida a cada minuto).
          "Atualizar membros" reaplica o time na política do horário comercial quando alguém entra ou sai.
        </p>
      </FormSection>
    </>
  );
}

import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, ConfirmDialog, FormSection } from '@plantao365/web-sdk';
import { InfoHint } from './InfoHint';
import { RotationPreview } from './RotationPreview';
import { SETUP_TEXTS } from './setup-texts';
import {
  apiPath,
  SCHEDULE_TIMES_PATH,
  tabPath,
  type CallMode,
  type RoutingMode,
  type SplunkConfig,
} from './types';

const MODE_LABEL: Record<RoutingMode, string> = {
  business: 'horário comercial (time todo)',
  oncall: 'plantão (plantonista e fallback)',
};

type HelpId = 'schedule' | 'overrides' | 'business' | 'unified' | 'people';

interface ModeHelp {
  id: HelpId;
  title: string;
  body: ReactNode;
}

const BUSINESS_HELP: ModeHelp = {
  id: 'business',
  title: 'Como funciona o horário comercial',
  body: (
    <p>
      O expediente é o que sobra fora da janela do plantão, em dias úteis; feriados do cadastro de feriados contam
      como plantão o dia todo. A routing key vira sozinha na troca de horário (conferida a cada minuto).
      &quot;Atualizar membros&quot; reaplica o time na política do horário comercial quando alguém entra ou sai.
    </p>
  ),
};

const UNIFIED_HELP: ModeHelp = {
  id: 'unified',
  title: 'Como funciona a policy única',
  body: (
    <p>
      Liga também a rotação com as pessoas e desliga o horário comercial por virada de key e a jornada de trabalho.
      No expediente tocam todos os membros que participam do rodízio; fora dele, só o plantonista e o fallback. O
      usuário base fica como cobertura dos overrides: use uma conta de serviço dedicada, não a de uma pessoa.
    </p>
  ),
};

const CALL_MODES: { id: CallMode; label: string; hint: string; help?: ModeHelp }[] = [
  { id: 'oncall', label: 'Só plantão', hint: 'A routing key aponta sempre para a política do plantão.' },
  {
    id: 'business',
    label: 'Plantão e horário comercial',
    hint: 'No expediente toca o time todo. A routing key vira sozinha na troca de horário.',
    help: BUSINESS_HELP,
  },
  {
    id: 'unified',
    label: 'Policy única',
    hint: 'Uma policy só: expediente para todos e plantão para cada pessoa na sua janela.',
    help: UNIFIED_HELP,
  },
];

const APPLY_EFFECT: Record<CallMode, string> = {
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

/** Etapa Rotação: cobertura (lida do cadastro de escala), modo de chamada e prévia. A rotation no Splunk é criada ao aplicar a política. */
export function RotationStep({ config, onChange }: { config: SplunkConfig; onChange(config: SplunkConfig): void }) {
  const [busy, setBusy] = useState(false);
  const [peopleBusy, setPeopleBusy] = useState(false);
  const [picked, setPicked] = useState<CallMode | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [help, setHelp] = useState<HelpId | null>(null);
  const bh = config.businessHours;
  const current = callModeOf(config);
  const selected = picked ?? current;
  const noPolicy = config.escalationPolicy === '' || config.splunkTeamSlug === '';

  const hint = (id: HelpId, title: string, body: ReactNode, text?: string) => (
    <InfoHint
      label={text ?? title}
      title={title}
      text={text}
      open={help === id}
      onOpen={() => setHelp(id)}
      onClose={() => setHelp(null)}
    >
      {body}
    </InfoHint>
  );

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

  const putUnified = async (cfg: SplunkConfig, enabled: boolean): Promise<SplunkConfig> => {
    const result = await api.put<{ enabled: boolean }>(
      apiPath('/unified-policy'),
      { enabled },
      { successMessage: enabled ? 'Policy única ligada.' : 'Policy única desligada.' },
    );
    return {
      ...cfg,
      unifiedPolicy: result.enabled,
      peopleRotation: result.enabled ? true : cfg.peopleRotation,
      businessHours: result.enabled ? { ...cfg.businessHours, enabled: false, appliedMode: null } : cfg.businessHours,
    };
  };

  const putBusiness = async (cfg: SplunkConfig, enabled: boolean): Promise<SplunkConfig> => {
    const result = await api.put<{ enabled: boolean; policySlug: string; mode: RoutingMode | null }>(
      apiPath('/business-hours'),
      { enabled },
      { successMessage: enabled ? 'Horário comercial ligado.' : 'Horário comercial desligado.' },
    );
    return {
      ...cfg,
      businessHours: {
        enabled: result.enabled,
        policySlug: result.policySlug,
        appliedMode: result.mode,
        currentMode: cfg.businessHours.currentMode,
      },
    };
  };

  /** Leva o Splunk do modo atual ao escolhido, uma chamada por vez, repassando o que já deu certo. */
  const applyMode = async () => {
    setBusy(true);
    let next = config;
    try {
      if (selected === 'unified') {
        if (!next.unifiedPolicy) next = await putUnified(next, true);
      } else {
        if (next.unifiedPolicy) next = await putUnified(next, false);
        if (selected === 'business' && !next.businessHours.enabled) next = await putBusiness(next, true);
        if (selected === 'oncall' && next.businessHours.enabled) next = await putBusiness(next, false);
      }
      setPicked(null);
    } catch {
      // erro exibido pelo toast do host
    } finally {
      if (next !== config) onChange(next);
      setBusy(false);
      setConfirming(false);
    }
  };

  const refreshMembers = async () => {
    setBusy(true);
    try {
      onChange(await putBusiness(config, true));
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <FormSection title="Quando o plantão cobre" description="Vem do horário do plantão da equipe. Fuso de São Paulo.">
        <ul className="splunk-tags" aria-label="Horários de cobertura">
          {config.rotation.map((g) => (
            <li key={g.label} className="splunk-tag">
              {g.label} · {g.start} a {g.end}
            </li>
          ))}
        </ul>
        {config.coverageReleased && (
          <p className="ui-field-error" role="alert">
            {SETUP_TEXTS.details.rotReleased}
          </p>
        )}
        {config.rotationOutdated && (
          <p className="ui-field-error" role="alert">
            Os horários da escala ou o usuário base mudaram depois que a rotação foi criada no Splunk, e ela continua
            com os antigos. O Splunk não permite atualizar uma rotação existente por aqui: ajuste os turnos em Teams
            &gt; Rotations no Splunk, ou exclua a rotação lá e aplique a política de novo em Time e política.
          </p>
        )}
        <p className="splunk-links">
          <Link to={SCHEDULE_TIMES_PATH}>Editar horário do plantão</Link>
          {hint(
            'schedule',
            'Sobre os horários de cobertura',
            <p>
              Para mudar, edite o horário do plantão em Gestão &gt; Escala &gt; Horário do plantão. Fim menor que o
              início atravessa a meia-noite; plantão de 24 h termina um minuto antes do início.
            </p>,
            'Como ler os horários',
          )}
          {hint(
            'overrides',
            'Feriados e exceções por data',
            <p>
              Feriados e exceções por data não cabem na rotação do Splunk (a máscara dos turnos só tem dia da semana e
              horário): quem cobre é o override gerado a partir do plantão publicado no Plantão365.
            </p>,
            'Por que feriados e exceções ficam fora da rotação',
          )}
        </p>
      </FormSection>

      <FormSection
        title="Modo de chamada"
        description="Escolha como o Splunk chama as pessoas. A prévia mostra quem toca em cada janela."
      >
        {noPolicy ? (
          <p className="muted">
            Crie a política do plantão em <Link to={tabPath('config', 'team')}>Time e política</Link> antes.
          </p>
        ) : (
          <>
            <fieldset className="ui-choice-group">
              <legend className="sr-only">Modo de chamada</legend>
              {CALL_MODES.map((m) => (
                <div key={m.id} className="splunk-mode-row">
                  <label className="ui-choice splunk-mode" data-selected={selected === m.id || undefined}>
                    <input
                      type="radio"
                      name="splunk-call-mode"
                      checked={selected === m.id}
                      onChange={() => setPicked(m.id === current ? null : m.id)}
                    />
                    <span>
                      <span className="splunk-mode-title">
                        <strong>{m.label}</strong>
                        {m.id === 'unified' && <span className="splunk-state splunk-state--ok">Recomendado</span>}
                        {m.id === current && <span className="splunk-state splunk-state--info">Em uso</span>}
                      </span>
                      <span className="muted splunk-mode-hint">{m.hint}</span>
                    </span>
                  </label>
                  {m.help && hint(m.help.id, m.help.title, m.help.body)}
                </div>
              ))}
            </fieldset>
            {bh.enabled && (
              <p className="muted splunk-status">
                Horário comercial ligado ({bh.policySlug}). Agora vale{' '}
                {bh.currentMode ? MODE_LABEL[bh.currentMode] : '—'}.
              </p>
            )}
            <div className="splunk-inline">
              {selected !== current && (
                <button type="button" className="btn sm" disabled={busy} onClick={() => setConfirming(true)}>
                  Aplicar modo
                </button>
              )}
              {current === 'business' && selected === 'business' && (
                <button type="button" className="btn sm" disabled={busy} onClick={() => void refreshMembers()}>
                  Atualizar membros
                </button>
              )}
            </div>
          </>
        )}
      </FormSection>

      <FormSection
        title="Rotação com as pessoas"
        description="As telas Rotations e On-Call Schedule do Splunk mostram quem está de plantão em cada dia."
      >
        <label className="ui-choice splunk-switch">
          <input
            type="checkbox"
            role="switch"
            checked={config.peopleRotation}
            disabled={peopleBusy || config.unifiedPolicy}
            onChange={(e) => void setPeopleRotation(e.target.checked)}
          />
          Mostrar as pessoas na rotação do Splunk
        </label>
        <p className="splunk-links muted">
          {config.unifiedPolicy
            ? 'Obrigatória na policy única.'
            : config.peopleRotation
              ? 'Ligada: a rotação tem o plantonista de cada semana.'
              : 'Desligada: a rotação tem só o usuário base e os overrides trazem o plantonista.'}
          {hint(
            'people',
            'Como a rotação é recriada',
            <p>
              A rotação é recriada no Splunk quando a escala muda (a API pública não atualiza rotação), e a política é
              religada à nova. Fora das janelas do plantão, o usuário base fica como cobertura para os overrides
              valerem; nesses horários o horário comercial roteia para a política do time todo.
            </p>,
          )}
        </p>
      </FormSection>

      <FormSection title="Prévia da semana" description="Quem recebe a chamada em cada janela, no modo escolhido.">
        <RotationPreview groups={config.rotation} mode={selected} />
      </FormSection>

      {confirming && (
        <ConfirmDialog
          title={`Aplicar "${CALL_MODES.find((m) => m.id === selected)?.label ?? ''}"?`}
          message={APPLY_EFFECT[selected]}
          confirmLabel="Aplicar"
          busy={busy}
          onConfirm={() => void applyMode()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}

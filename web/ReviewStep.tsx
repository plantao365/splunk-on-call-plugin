import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, ConfirmDialog, FormSection, usePermissions } from '@plantao365/web-sdk';
import { applyCallMode, callModeOf } from './call-mode';
import { stepStatus } from './setup-status';
import { SETUP_TEXTS as T } from './setup-texts';
import {
  apiPath,
  payloadOf,
  PERMISSION,
  SCHEDULE_PATH,
  valuesFrom,
  type CallMode,
  type ConfigStep,
  type SplunkConfig,
  type SplunkStatus,
} from './types';

interface Result {
  label: string;
  state: 'ok' | 'fail' | 'wait';
  detail: string;
}

const RESULT_TAG = { ok: 'Feito', fail: 'Falhou', wait: 'Aguardando' } as const;
const SILENT = { silentError: true };

const messageOf = (err: unknown) => (err instanceof Error ? err.message : 'Erro inesperado.');
const isCustomSteps = (err: unknown) =>
  (err as { body?: { error?: string } } | null)?.body?.error === 'policy_has_custom_steps';

interface Props {
  config: SplunkConfig;
  /** Modo escolhido na etapa anterior; é aplicado depois de a política existir. */
  mode: CallMode;
  onChange(config: SplunkConfig): void;
  onEdit(step: ConfigStep): void;
  onBack(): void;
}

/** Última etapa: confere o que foi preenchido e ativa tudo de uma vez, com o resultado de cada item. */
export function ReviewStep({ config, mode, onChange, onEdit, onBack }: Props) {
  const { can } = usePermissions();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'replace' | 'disable' | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [noSchedule, setNoSchedule] = useState(false);
  const canSeeStatus = can(PERMISSION.viewHistory);

  useEffect(() => {
    if (!canSeeStatus) return;
    const controller = new AbortController();
    api
      .get<SplunkStatus>(apiPath('/status'), controller.signal)
      .then((s) => setNoSchedule(!!s.onCall && !s.onCall.hasShiftToday && !s.onCall.nextShiftAt))
      .catch(() => undefined); // só um aviso: sem ele a ativação segue igual
    return () => controller.abort();
  }, [canSeeStatus]);

  const missing = (['conn', 'team'] as const).filter((id) => stepStatus(id, config).state !== 'ok');

  const readConfig = async (): Promise<SplunkConfig> => {
    const { config: fresh } = await api.get<{ config: SplunkConfig }>(apiPath('/config'));
    onChange(fresh);
    return fresh;
  };

  const activate = async (confirmReplace: boolean) => {
    setConfirm(null);
    setBusy(true);
    const done: Result[] = [];
    const add = (label: string, state: Result['state'], detail: string) => {
      const at = done.findIndex((r) => r.label === label);
      if (at >= 0) done[at] = { label, state, detail };
      else done.push({ label, state, detail });
      setResults([...done]);
    };
    /** Cria a rotação em chamada própria: ao aplicar a política, a falha dela não chega à tela. */
    const createRotation = async () => {
      try {
        await api.post(apiPath('/rotation'), undefined, SILENT);
        add('Rotação', 'ok', 'Criada no Splunk.');
      } catch (err) {
        add('Rotação', 'fail', messageOf(err));
      }
    };
    let label = 'Política de escalonamento';
    try {
      setResults([]);
      await createRotation();
      try {
        await api.post(apiPath('/policy'), { teamSlug: config.splunkTeamSlug, confirmReplace }, SILENT);
      } catch (err) {
        if (!confirmReplace && isCustomSteps(err)) {
          await readConfig();
          setConfirm('replace');
          return;
        }
        throw err;
      }
      add(label, 'ok', 'Aplicada no Splunk.');
      let current = await readConfig();

      if (mode !== callModeOf(current)) {
        label = 'Modo de chamada';
        await applyCallMode(current, mode, (next) => {
          current = next;
        });
        add(label, 'ok', 'Aplicado.');
        // A rotação muda de formato com o modo: confere de novo.
        await createRotation();
        current = await readConfig();
      }

      if (!current.enabled) {
        label = 'Ativação';
        await api.put(apiPath('/config'), payloadOf({ ...valuesFrom(current), enabled: true }), SILENT);
        add(label, 'ok', 'Integração ativa.');
        current = await readConfig();
      }

      if (!current.routingKeyLinked) {
        label = 'Routing key';
        await api.post(apiPath('/routing-key'), {}, SILENT);
        add(label, 'ok', 'Ligada à política.');
      }

      if (can(PERMISSION.runSync)) {
        label = 'Sincronização';
        const { run } = await api.post<{ run?: { status: string } }>(apiPath('/sync'), undefined, SILENT);
        if (run?.status === 'success') add(label, 'ok', 'Plantões enviados.');
        else if (run?.status === 'skipped') add(label, 'wait', 'Nada para enviar: confira se a escala está publicada.');
        else add(label, 'fail', 'Veja o motivo na aba Histórico.');
      }
    } catch (err) {
      add(label, 'fail', messageOf(err));
    } finally {
      await readConfig().catch(() => undefined);
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      await api.put(apiPath('/config'), payloadOf({ ...valuesFrom(config), enabled: false }), {
        successMessage: 'Integração desativada.',
      });
      await readConfig();
      setResults([]);
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  return (
    <>
      {noSchedule && (
        <p className="alert" role="status">
          Nenhum plantão publicado. A integração pode ser ativada, mas o Splunk não terá plantonista até a escala ser
          publicada. <Link to={SCHEDULE_PATH}>Publicar escala</Link>
        </p>
      )}
      <FormSection title="Revisão" description={stepStatus('review', config).detail}>
        <div className="splunk-rows">
          {(['conn', 'team', 'esc', 'rot'] as const).map((id) => {
            const { state, detail } = stepStatus(id, config);
            return (
              <div key={id} className="splunk-row" role="group" aria-label={T.titles[id]}>
                <span className="splunk-row-k">{T.titles[id]}</span>
                <span className="splunk-row-v">{detail}</span>
                <span className={`splunk-state splunk-state--${state === 'ok' ? 'ok' : 'warn'}`}>
                  {T.stateLabel[state]}
                </span>
                <span className="splunk-row-a">
                  <button type="button" className="btn sm" aria-label={`Editar ${T.titles[id]}`} onClick={() => onEdit(id)}>
                    Editar
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      </FormSection>

      {results.length > 0 && (
        <FormSection title="Resultado">
          <ul className="splunk-rows splunk-results" aria-label="Resultado da ativação">
            {results.map((r) => (
              <li key={r.label} className="splunk-row">
                <span className="splunk-row-k">{r.label}</span>
                <span className="splunk-row-v">{r.detail}</span>
                <span className={`splunk-state splunk-state--${r.state === 'ok' ? 'ok' : 'warn'}`}>
                  {RESULT_TAG[r.state]}
                </span>
              </li>
            ))}
          </ul>
        </FormSection>
      )}

      {missing.length > 0 && (
        <p className="muted">Para ativar, conclua: {missing.map((id) => T.titles[id]).join(' e ')}.</p>
      )}
      <div className="ui-actions">
        <button type="button" className="btn" onClick={onBack}>
          Voltar
        </button>
        {config.enabled && (
          <button type="button" className="btn ui-danger" disabled={busy} onClick={() => setConfirm('disable')}>
            Desativar integração
          </button>
        )}
        <span className="ui-actions-spacer" />
        <button
          type="button"
          className="btn primary"
          disabled={busy || missing.length > 0}
          onClick={() => (config.escalationPolicy ? setConfirm('replace') : void activate(false))}
        >
          {busy ? 'Aplicando…' : config.enabled ? 'Aplicar no Splunk' : 'Ativar integração'}
        </button>
      </div>

      {confirm === 'replace' && (
        <ConfirmDialog
          title="Substituir os passos da política?"
          message={`Os passos de ${config.escalationPolicy} serão substituídos: usuário base e rotação no primeiro passo e o fallback no seguinte. Passos criados à mão no Splunk serão perdidos.`}
          confirmLabel="Substituir"
          busy={busy}
          onConfirm={() => void activate(true)}
          onCancel={() => setConfirm(null)}
        />
      )}
      {confirm === 'disable' && (
        <ConfirmDialog
          title="Desativar a integração?"
          message="O plugin para de atualizar o Splunk. A política e a rotação continuam lá como estão."
          confirmLabel="Desativar"
          busy={busy}
          onConfirm={() => void disable()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </>
  );
}

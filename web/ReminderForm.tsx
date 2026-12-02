import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { api, ConfirmDialog, FormActions, FormPage, FormSection } from '@plantao365/web-sdk';
import {
  draftOf,
  draftProblem,
  hasMinutes,
  NEW_DRAFT,
  ruleKey,
  ruleOf,
  UNIT_LABEL,
  whenText,
  type RuleDraft,
  type Unit,
} from './reminders';
import {
  apiPath,
  REMINDERS_TAB_PATH,
  REMINDER_KIND_LABEL,
  SPLUNK_PATH,
  type ReminderKind,
  type ReminderRule,
  type SplunkConfig,
} from './types';

/** Cadastro, edição e exclusão de um aviso (rota própria, separada da listagem). */
export function ReminderForm() {
  const { key } = useParams<{ key: string }>();
  const isNew = key === undefined;
  const navigate = useNavigate();
  const [rules, setRules] = useState<ReminderRule[] | null>(null);
  const [draft, setDraft] = useState<RuleDraft | null>(isNew ? NEW_DRAFT : null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ config: SplunkConfig }>(apiPath('/config'), controller.signal)
      .then((r) => {
        const list = r.config.reminders;
        setRules(list);
        if (key === undefined) return;
        const found = list.find((x) => ruleKey(x) === key);
        if (found) setDraft(draftOf(found));
        else setLoadError('Aviso não encontrado.');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : 'Não foi possível carregar o aviso.');
      });
    return () => controller.abort();
  }, [key]);

  const back = () => void navigate(REMINDERS_TAB_PATH);
  const crumbs = [
    { label: 'Splunk On-Call', to: SPLUNK_PATH },
    { label: 'Avisos', to: REMINDERS_TAB_PATH },
    { label: isNew ? 'Novo aviso' : 'Editar aviso' },
  ];

  if (loadError) {
    return (
      <FormPage crumbs={crumbs} title={isNew ? 'Novo aviso' : 'Editar aviso'} onSubmit={back}>
        <p className="alert" role="alert">
          {loadError}
        </p>
        <div className="ui-actions">
          <button type="button" className="btn" onClick={back}>
            Voltar para a listagem
          </button>
        </div>
      </FormPage>
    );
  }
  if (!rules || !draft) {
    return (
      <p className="status" role="status">
        Carregando…
      </p>
    );
  }

  const others = rules.filter((r) => isNew || ruleKey(r) !== key);
  const problem = draftProblem(draft, others);
  const patch = (change: Partial<RuleDraft>) => setDraft({ ...draft, ...change });

  const persist = async (next: ReminderRule[], message: string) => {
    setBusy(true);
    try {
      await api.put(apiPath('/reminders'), { rules: next }, { successMessage: message });
      back();
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
      setConfirmingDelete(false);
    }
  };

  const save = () => {
    if (problem) return;
    const rule = ruleOf(draft);
    void persist(isNew ? [...rules, rule] : rules.map((r) => (ruleKey(r) === key ? rule : r)), 'Aviso salvo.');
  };

  const current = !isNew ? rules.find((r) => ruleKey(r) === key) : undefined;

  return (
    <>
      <FormPage
        crumbs={crumbs}
        title={isNew ? 'Novo aviso' : 'Editar aviso'}
        description="E-mail enviado a partir da escala publicada."
        onSubmit={save}
      >
        <FormSection title="Quando avisar" description="Em relação ao início ou ao fim de cada plantão.">
          <div className="ui-fields">
            <label className="ui-field">
              Momento
              <select
                value={draft.kind}
                onChange={(e) => {
                  const kind = e.target.value as ReminderKind;
                  patch(kind === 'end' ? { kind, amount: '0', unit: 'min' } : kind === 'before' ? { kind, amount: '1', unit: 'h' } : { kind });
                }}
              >
                {(Object.keys(REMINDER_KIND_LABEL) as ReminderKind[]).map((k) => (
                  <option key={k} value={k}>
                    {REMINDER_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            {hasMinutes(draft.kind) && (
              <>
                <label className="ui-field">
                  {draft.kind === 'end' ? 'Depois do fim (0 = no fim)' : 'Antecedência'}
                  <input
                    type="number"
                    min={draft.kind === 'end' ? 0 : 1}
                    value={draft.amount}
                    onChange={(e) => patch({ amount: e.target.value })}
                  />
                </label>
                <label className="ui-field">
                  Unidade
                  <select value={draft.unit} onChange={(e) => patch({ unit: e.target.value as Unit })}>
                    {(Object.keys(UNIT_LABEL) as Unit[]).map((u) => (
                      <option key={u} value={u}>
                        {UNIT_LABEL[u]}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>
          {!problem && <p className="muted">Sairá: {whenText(draft.kind, ruleOf(draft).minutes)}.</p>}
        </FormSection>
        <FormSection title="Quem recebe" description="O fallback é o definido na aba Troca e escalonamento.">
          <label className="ui-choice">
            <input type="checkbox" checked={draft.assignee} onChange={(e) => patch({ assignee: e.target.checked })} />
            Plantonista
          </label>
          <label className="ui-choice">
            <input type="checkbox" checked={draft.fallback} onChange={(e) => patch({ fallback: e.target.checked })} />
            Fallback
          </label>
          {problem && (
            <p className="ui-field-error" role="alert">
              {problem}
            </p>
          )}
        </FormSection>
        <FormActions
          busy={busy}
          saveDisabled={problem !== null}
          onCancel={back}
          onDelete={isNew ? undefined : () => setConfirmingDelete(true)}
        />
      </FormPage>
      {confirmingDelete && current && (
        <ConfirmDialog
          title="Excluir este aviso?"
          message={`O aviso "${whenText(current.kind, current.minutes)}" deixa de ser enviado. Os já enviados continuam no histórico.`}
          confirmLabel="Excluir"
          busy={busy}
          onConfirm={() => void persist(rules.filter((r) => ruleKey(r) !== key), 'Aviso excluído.')}
          onCancel={() => setConfirmingDelete(false)}
        />
      )}
    </>
  );
}

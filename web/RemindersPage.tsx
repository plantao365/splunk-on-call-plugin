import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, FormActions, FormPage, FormSection } from '@plantao365/web-sdk';
import {
  apiPath,
  formatDateTime,
  humanMinutes,
  MAX_BEFORE_MINUTES,
  MAX_REMINDERS,
  REMINDER_KIND_LABEL,
  SPLUNK_PATH,
  SUGGESTED_REMINDERS,
  type ReminderKind,
  type ReminderLogEntry,
  type ReminderRule,
  type SplunkConfig,
} from './types';

type Unit = 'min' | 'h' | 'd';
const UNIT_MINUTES: Record<Unit, number> = { min: 1, h: 60, d: 1440 };
const UNIT_LABEL: Record<Unit, string> = { min: 'minutos', h: 'horas', d: 'dias' };

interface Row {
  kind: ReminderKind;
  amount: string;
  unit: Unit;
  assignee: boolean;
  fallback: boolean;
}

const toRow = (r: ReminderRule): Row => {
  const unit: Unit = r.minutes % 1440 === 0 && r.minutes > 0 ? 'd' : r.minutes % 60 === 0 && r.minutes > 0 ? 'h' : 'min';
  return {
    kind: r.kind,
    amount: r.kind === 'before' || r.kind === 'end' ? String(r.minutes / UNIT_MINUTES[unit]) : '',
    unit,
    assignee: r.assignee,
    fallback: r.fallback,
  };
};

const minutesOf = (row: Row) =>
  row.kind === 'before' || row.kind === 'end' ? Number(row.amount) * UNIT_MINUTES[row.unit] : 0;

function validate(rows: Row[]): string | null {
  const seen = new Set<string>();
  for (const [i, row] of rows.entries()) {
    const n = i + 1;
    const minutes = minutesOf(row);
    if (row.kind === 'before' && (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_BEFORE_MINUTES)) {
      return `Aviso ${n}: a antecedência deve ficar entre 1 minuto e 7 dias.`;
    }
    if (row.kind === 'end' && (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_BEFORE_MINUTES)) {
      return `Aviso ${n}: o tempo depois do fim deve ficar entre 0 e 7 dias.`;
    }
    if (!row.assignee && !row.fallback) return `Aviso ${n}: escolha ao menos um destinatário.`;
    const key = `${row.kind}:${minutes}`;
    if (seen.has(key)) return `Aviso ${n}: já existe um aviso igual.`;
    seen.add(key);
  }
  return null;
}

const logLabel = (e: ReminderLogEntry) =>
  e.kind === 'before'
    ? `${humanMinutes(e.minutes)} antes`
    : e.kind === 'start'
      ? 'No início'
      : e.minutes > 0
        ? `${humanMinutes(e.minutes)} depois do fim`
        : 'No fim';

/** Avisos por e-mail antes/no início/no fim do plantão, para quem assume e para o fallback. */
export function RemindersPage() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [log, setLog] = useState<ReminderLogEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      api.get<{ config: SplunkConfig }>(apiPath('/config'), controller.signal),
      api.get<{ entries: ReminderLogEntry[] }>(apiPath('/reminders/log'), controller.signal).catch(() => ({ entries: [] })),
    ])
      .then(([cfg, history]) => {
        setRows(cfg.config.reminders.map(toRow));
        setLog(history.entries);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : 'Não foi possível carregar os avisos.');
      });
    return () => controller.abort();
  }, []);

  const back = () => void navigate(SPLUNK_PATH);
  const crumbs = [{ label: 'Splunk On-Call', to: SPLUNK_PATH }, { label: 'Avisos' }];

  if (loadError) {
    return (
      <FormPage crumbs={crumbs} title="Avisos por e-mail" onSubmit={back}>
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
  if (!rows) {
    return (
      <p className="status" role="status">
        Carregando…
      </p>
    );
  }

  const update = (i: number, change: Partial<Row>) => {
    setError(null);
    setRows(rows.map((r, idx) => (idx === i ? { ...r, ...change } : r)));
  };

  const save = async () => {
    const found = validate(rows);
    setError(found);
    if (found) return;
    setBusy(true);
    try {
      await api.put(
        apiPath('/reminders'),
        {
          rules: rows.map((r) => ({ kind: r.kind, minutes: minutesOf(r), assignee: r.assignee, fallback: r.fallback })),
        },
        { successMessage: 'Avisos salvos.' },
      );
      back();
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormPage
      crumbs={crumbs}
      title="Avisos por e-mail"
      description="E-mails automáticos sobre o plantão, para quem assume e para o fallback. Independem do Splunk."
      onSubmit={() => void save()}
    >
      <FormSection
        title="Quando avisar"
        description="Cada aviso é enviado uma vez por plantão e por pessoa. Sem avisos configurados, nada é enviado."
      >
        {rows.length === 0 && <p className="muted">Nenhum aviso configurado.</p>}
        {rows.map((row, i) => (
          <div className="ui-fields" role="group" aria-label={`Aviso ${i + 1}`} key={i}>
            <label className="ui-field">
              Momento
              <select
                value={row.kind}
                aria-label={`Momento do aviso ${i + 1}`}
                onChange={(e) => {
                  const kind = e.target.value as ReminderKind;
                  update(i, kind === 'end' ? { kind, amount: '0', unit: 'min' } : { kind });
                }}
              >
                {(Object.keys(REMINDER_KIND_LABEL) as ReminderKind[]).map((k) => (
                  <option key={k} value={k}>
                    {REMINDER_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            {(row.kind === 'before' || row.kind === 'end') && (
              <>
                <label className="ui-field">
                  {row.kind === 'end' ? 'Depois do fim (0 = no fim)' : 'Antecedência'}
                  <input
                    type="number"
                    min={row.kind === 'end' ? 0 : 1}
                    value={row.amount}
                    aria-label={`Antecedência do aviso ${i + 1}`}
                    onChange={(e) => update(i, { amount: e.target.value })}
                  />
                </label>
                <label className="ui-field">
                  Unidade
                  <select
                    value={row.unit}
                    aria-label={`Unidade do aviso ${i + 1}`}
                    onChange={(e) => update(i, { unit: e.target.value as Unit })}
                  >
                    {(Object.keys(UNIT_LABEL) as Unit[]).map((u) => (
                      <option key={u} value={u}>
                        {UNIT_LABEL[u]}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label className="ui-choice">
              <input
                type="checkbox"
                checked={row.assignee}
                aria-label={`Plantonista recebe o aviso ${i + 1}`}
                onChange={(e) => update(i, { assignee: e.target.checked })}
              />
              Plantonista
            </label>
            <label className="ui-choice">
              <input
                type="checkbox"
                checked={row.fallback}
                aria-label={`Fallback recebe o aviso ${i + 1}`}
                onChange={(e) => update(i, { fallback: e.target.checked })}
              />
              Fallback
            </label>
            <button
              type="button"
              className="btn sm"
              aria-label={`Remover aviso ${i + 1}`}
              onClick={() => setRows(rows.filter((_, idx) => idx !== i))}
            >
              Remover
            </button>
          </div>
        ))}
        {error && (
          <p className="ui-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="ui-actions">
          <button
            type="button"
            className="btn"
            disabled={rows.length >= MAX_REMINDERS}
            onClick={() => setRows([...rows, toRow({ kind: 'before', minutes: 60, assignee: true, fallback: true })])}
          >
            Adicionar aviso
          </button>
          {rows.length === 0 && (
            <button type="button" className="btn" onClick={() => setRows(SUGGESTED_REMINDERS.map(toRow))}>
              Usar sugestão
            </button>
          )}
        </div>
        <p className="muted">
          Sugestão: 24 h e 1 h antes e no início do plantão, para plantonista e fallback. O fallback é o mesmo
          definido na configuração do Splunk.
        </p>
      </FormSection>
      <FormSection title="Avisos enviados" description="Os 100 mais recentes.">
        {log.length === 0 ? (
          <p className="muted">Nenhum aviso enviado ainda.</p>
        ) : (
          <div className="ui-table-wrap">
            <table className="ui-table" aria-label="Avisos enviados">
              <thead>
                <tr>
                  <th>Enviado</th>
                  <th>Aviso</th>
                  <th>Para</th>
                  <th>Plantão</th>
                </tr>
              </thead>
              <tbody>
                {log.map((e) => (
                  <tr key={e.id}>
                    <td>{formatDateTime(e.sentAt)}</td>
                    <td>{logLabel(e)}</td>
                    <td>
                      {e.recipientName} ({e.role === 'assignee' ? 'plantonista' : 'fallback'})
                    </td>
                    <td>
                      {formatDateTime(e.shiftStartsAt)} a {formatDateTime(e.shiftEndsAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </FormSection>
      <FormActions busy={busy} onCancel={back} />
    </FormPage>
  );
}

import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  api,
  EmptyState,
  FilterBar,
  normalizeSearch,
  PageHeader,
  Pagination,
  usePagination,
} from '@plantao365/web-sdk';
import { recipientsText, ruleKey, whenText } from './reminders';
import {
  apiPath,
  REMINDER_NEW_PATH,
  REMINDER_SENT_PATH,
  reminderPath,
  SUGGESTED_REMINDERS,
  type ReminderKind,
  type ReminderRule,
} from './types';

type KindFilter = '' | ReminderKind;

/** Listagem dos avisos por e-mail da escala; cadastro, edição e exclusão ficam no formulário. */
export function RemindersList({ rules, onChange }: { rules: ReminderRule[]; onChange(rules: ReminderRule[]): void }) {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<KindFilter>('');
  const [busy, setBusy] = useState(false);

  const visible = useMemo(() => {
    const term = normalizeSearch(search);
    return rules.filter(
      (r) =>
        (!term || normalizeSearch(`${whenText(r.kind, r.minutes)} ${recipientsText(r)}`).includes(term)) &&
        (!kind || r.kind === kind),
    );
  }, [rules, search, kind]);

  const pager = usePagination(visible, [search, kind].join('|'));
  const clear = () => {
    setSearch('');
    setKind('');
  };

  const useSuggestion = async () => {
    setBusy(true);
    try {
      await api.put(apiPath('/reminders'), { rules: SUGGESTED_REMINDERS }, { successMessage: 'Avisos sugeridos criados.' });
      onChange(SUGGESTED_REMINDERS);
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

  const cta = (
    <Link to={REMINDER_NEW_PATH} className="btn primary">
      Novo aviso
    </Link>
  );
  const sent = (
    <Link to={REMINDER_SENT_PATH} className="btn">
      Avisos enviados
    </Link>
  );

  return (
    <>
      <PageHeader
        title="Avisos da troca da escala"
        description="E-mails para quem assume o plantão e para o fallback, antes do início, no início e depois do fim."
        action={
          rules.length > 0 ? (
            <span className="splunk-inline">
              {sent}
              {cta}
            </span>
          ) : (
            sent
          )
        }
      />
      {rules.length === 0 ? (
        <EmptyState action={cta}>
          Nenhum aviso cadastrado. Crie avisos como "1 h antes" e "15 min antes" do início, ou "10 min depois do fim".{' '}
          <button type="button" className="btn" disabled={busy} onClick={() => void useSuggestion()}>
            Usar sugestão
          </button>
        </EmptyState>
      ) : (
        <>
          <FilterBar
            search={search}
            onSearch={setSearch}
            placeholder="Buscar por momento ou destinatário"
            onClear={clear}
            clearable={Boolean(search || kind)}
          >
            <select aria-label="Momento" value={kind} onChange={(e) => setKind(e.target.value as KindFilter)}>
              <option value="">Qualquer momento</option>
              <option value="before">Antes do início</option>
              <option value="start">No início</option>
              <option value="end">Depois do fim</option>
            </select>
          </FilterBar>
          {visible.length === 0 ? (
            <p className="muted">Nenhum registro encontrado para os filtros aplicados.</p>
          ) : (
            <div className="ui-table-wrap">
              <table className="ui-table" aria-label="Avisos">
                <thead>
                  <tr>
                    <th scope="col">Quando</th>
                    <th scope="col">Destinatários</th>
                    <th scope="col">
                      <span className="sr-only">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pager.slice.map((r) => (
                    <tr
                      key={ruleKey(r)}
                      onClick={() => void navigate(reminderPath(ruleKey(r)))}
                      style={{ cursor: 'pointer' }}
                    >
                      <td>{whenText(r.kind, r.minutes)}</td>
                      <td>{recipientsText(r)}</td>
                      <td className="ui-col-actions">
                        <Link
                          to={reminderPath(ruleKey(r))}
                          className="btn sm"
                          aria-label={`Editar aviso: ${whenText(r.kind, r.minutes)}`}
                          onClick={(ev) => ev.stopPropagation()}
                        >
                          Editar
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            total={rules.length}
            filtered={visible.length}
            page={pager.page}
            pages={pager.pages}
            pageSize={pager.pageSize}
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
        </>
      )}
    </>
  );
}

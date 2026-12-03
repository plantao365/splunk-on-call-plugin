import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  api,
  EmptyState,
  FilterBar,
  normalizeSearch,
  PluginPage,
  Pagination,
  usePagination,
} from '@plantao365/web-sdk';
import { logLabel } from './reminders';
import { apiPath, formatDateTime, SPLUNK_PATH, tabPath, type ReminderLogEntry } from './types';

type RoleFilter = '' | ReminderLogEntry['role'];

const ROLE_LABEL: Record<ReminderLogEntry['role'], string> = { assignee: 'plantonista', fallback: 'fallback' };

const recipientText = (e: ReminderLogEntry) => `${e.recipientName} (${ROLE_LABEL[e.role]})`;

/** Avisos por e-mail já enviados (os 100 mais recentes): busca, filtro por destinatário e paginação no cliente. */
export function SentRemindersPage() {
  const [entries, setEntries] = useState<ReminderLogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [role, setRole] = useState<RoleFilter>('');

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ entries: ReminderLogEntry[] }>(apiPath('/reminders/log'), controller.signal)
      .then((r) => setEntries(r.entries ?? []))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível carregar os avisos enviados.');
      });
    return () => controller.abort();
  }, []);

  const visible = useMemo(() => {
    const term = normalizeSearch(search);
    return (entries ?? []).filter(
      (e) =>
        (!role || e.role === role) &&
        (!term ||
          normalizeSearch(
            `${logLabel(e)} ${recipientText(e)} ${formatDateTime(e.sentAt)} ${formatDateTime(e.shiftStartsAt)} ${formatDateTime(e.shiftEndsAt)}`,
          ).includes(term)),
    );
  }, [entries, search, role]);

  const pager = usePagination(visible, `${search}|${role}`);

  const crumbs = [
    { label: 'Splunk On-Call', to: SPLUNK_PATH },
    { label: 'Avisos', to: tabPath('reminders') },
    { label: 'Avisos enviados' },
  ];

  return (
    <PluginPage
      title="Avisos enviados"
      description="E-mails de aviso já enviados, dos 100 mais recentes."
      crumbs={crumbs}
    >
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!error && entries === null && (
        <p className="status" role="status">
          Carregando…
        </p>
      )}
      {entries !== null && entries.length === 0 && <EmptyState>Nenhum aviso enviado ainda.</EmptyState>}
      {entries !== null && entries.length > 0 && (
        <>
          <FilterBar
            search={search}
            onSearch={setSearch}
            placeholder="Buscar por aviso, destinatário ou data"
            onClear={() => {
              setSearch('');
              setRole('');
            }}
            clearable={Boolean(search || role)}
          >
            <select aria-label="Destinatário" value={role} onChange={(e) => setRole(e.target.value as RoleFilter)}>
              <option value="">Qualquer destinatário</option>
              <option value="assignee">Plantonista</option>
              <option value="fallback">Fallback</option>
            </select>
          </FilterBar>
          {visible.length === 0 ? (
            <p className="muted">Nenhum registro encontrado para os filtros aplicados.</p>
          ) : (
            <div className="ui-table-wrap">
              <table className="ui-table" aria-label="Avisos enviados">
                <thead>
                  <tr>
                    <th scope="col">Enviado</th>
                    <th scope="col">Aviso</th>
                    <th scope="col">Para</th>
                    <th scope="col">Plantão</th>
                  </tr>
                </thead>
                <tbody>
                  {pager.slice.map((e) => (
                    <tr key={e.id}>
                      <td>{formatDateTime(e.sentAt)}</td>
                      <td>{logLabel(e)}</td>
                      <td>{recipientText(e)}</td>
                      <td>
                        {formatDateTime(e.shiftStartsAt)} a {formatDateTime(e.shiftEndsAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            total={entries.length}
            filtered={visible.length}
            page={pager.page}
            pages={pager.pages}
            pageSize={pager.pageSize}
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
        </>
      )}
      <div className="ui-actions">
        <span className="ui-actions-spacer" />
        <Link to={tabPath('reminders')} className="btn">
          Voltar
        </Link>
      </div>
    </PluginPage>
  );
}

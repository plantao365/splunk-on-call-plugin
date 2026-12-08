import { useEffect, useMemo, useState } from 'react';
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
import {
  apiPath,
  formatDate,
  formatDateTime,
  runPath,
  STATUS_LABEL,
  TRIGGER_LABEL,
  type Run,
  type RunStatus,
} from './types';

/** Execução em andamento aparece na fila da Visão geral; o histórico só lista as terminadas. */
const STATUSES = (Object.keys(STATUS_LABEL) as RunStatus[]).filter((s) => s !== 'running');

/** Histórico das sincronizações da equipe: filtro por resultado e paginação no cliente. */
export function HistoryPage() {
  const navigate = useNavigate();
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<RunStatus | ''>('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ runs: Run[] }>(apiPath('/runs'), controller.signal)
      .then((r) => setRuns(r.runs.filter((run) => run.status !== 'running')))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível carregar o histórico.');
      });
    return () => controller.abort();
  }, []);

  const visible = useMemo(() => {
    const term = normalizeSearch(search);
    return (runs ?? []).filter(
      (r) =>
        (status === '' || r.status === status) &&
        (!term ||
          normalizeSearch(`${TRIGGER_LABEL[r.trigger]} ${r.errorMessage ?? ''} ${formatDateTime(r.startedAt)}`).includes(
            term,
          )),
    );
  }, [runs, status, search]);
  const pager = usePagination(visible, `${status}|${search}`);

  return (
    <>
      <PageHeader
        title="Histórico de sincronizações"
        description="Cada tentativa de trocar quem recebe a chamada, com o resultado."
      />
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!error && runs === null && (
        <p className="status" role="status">
          Carregando…
        </p>
      )}
      {runs !== null && runs.length === 0 && (
        <EmptyState>Nenhuma sincronização executada ainda.</EmptyState>
      )}
      {runs !== null && runs.length > 0 && (
        <>
          <FilterBar
            search={search}
            onSearch={setSearch}
            placeholder="Buscar por origem, data ou mensagem"
            onClear={() => {
              setSearch('');
              setStatus('');
            }}
            clearable={Boolean(search || status)}
          >
            <select
              aria-label="Resultado"
              value={status}
              onChange={(e) => setStatus(e.target.value as RunStatus | '')}
            >
              <option value="">Todos os resultados</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </FilterBar>
          {visible.length === 0 ? (
            <p className="muted">Nenhum registro encontrado para os filtros aplicados.</p>
          ) : (
            <div className="ui-table-wrap">
              <table className="ui-table" aria-label="Sincronizações">
                <thead>
                  <tr>
                    <th>Quando</th>
                    <th>Origem</th>
                    <th>Resultado</th>
                    <th>Trocou</th>
                    <th>Período</th>
                    <th>Detalhe</th>
                    <th scope="col">
                      <span className="sr-only">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pager.slice.map((r) => (
                    <tr key={r.id} onClick={() => void navigate(runPath(r.id))}>
                      <td>{formatDateTime(r.startedAt)}</td>
                      <td>{TRIGGER_LABEL[r.trigger]}</td>
                      <td>
                        <span className={`splunk-badge splunk-badge--${r.status}`}>{STATUS_LABEL[r.status]}</span>
                      </td>
                      <td>{r.changed ? 'Sim' : 'Não'}</td>
                      <td>
                        {formatDate(r.periodStart)} a {formatDate(r.periodEnd)}
                      </td>
                      <td>{r.errorMessage ?? `${r.counts.created} criado(s), ${r.counts.removed} removido(s)`}</td>
                      <td className="ui-col-actions">
                        <Link to={runPath(r.id)} className="btn sm" aria-label={`Ver ${formatDateTime(r.startedAt)}`}>
                          Ver
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            total={runs.length}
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

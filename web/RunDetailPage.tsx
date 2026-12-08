import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, FormSection, Pagination, PluginPage, usePagination } from '@plantao365/web-sdk';
import {
  ACTION_LABEL,
  apiPath,
  formatDate,
  formatDateTime,
  runSummary,
  SPLUNK_PATH,
  tabPath,
  STATUS_LABEL,
  TRIGGER_LABEL,
  type RunDetail,
} from './types';

/** Detalhe de uma sincronização: resultado e o que foi feito em cada turno. */
export function RunDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [run, setRun] = useState<RunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pager = usePagination(run?.assignments ?? [], String(id));

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ run: RunDetail }>(apiPath(`/runs/${id}`), controller.signal)
      .then((r) => setRun(r.run))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível carregar a execução.');
      });
    return () => controller.abort();
  }, [id]);

  const crumbs = [
    { label: 'Splunk On-Call', to: SPLUNK_PATH },
    { label: 'Histórico', to: tabPath('history') },
    { label: 'Execução' },
  ];

  if (error) {
    return (
      <PluginPage title="Execução" crumbs={crumbs}>
        <p className="alert" role="alert">
          {error}
        </p>
        <Link to={tabPath('history')} className="btn">
          Voltar para o histórico
        </Link>
      </PluginPage>
    );
  }
  if (!run) {
    return (
      <p className="status" role="status">
        Carregando…
      </p>
    );
  }

  return (
    <PluginPage
      title={`Sincronização de ${formatDateTime(run.startedAt)}`}
      description={`${TRIGGER_LABEL[run.trigger]} · período ${formatDate(run.periodStart)} a ${formatDate(run.periodEnd)}`}
      crumbs={crumbs}
    >
      <FormSection title="Resultado" description="Situação da troca de quem recebe a chamada neste período.">
<div>
        <p>
          <span className={`splunk-badge splunk-badge--${run.status}`}>{STATUS_LABEL[run.status]}</span>{' '}
          {runSummary(run)}
        </p>
        {run.errorMessage && run.status !== 'success' && (
          <p role="alert" className="alert">
            {run.errorMessage}
          </p>
        )}
        {run.fallbackApplied && <p className="muted">Os usuários de fallback foram avisados por e-mail.</p>}
      </div>
</FormSection>
      <FormSection title="Turnos processados" description="O que foi feito em cada plantão do período.">
<div>
      {run.assignments.length === 0 ? (
        <p className="muted">Nenhum turno processado.</p>
      ) : (
        <div className="ui-table-wrap">
          <table className="ui-table" aria-label="Turnos processados">
            <thead>
              <tr>
                <th>Início</th>
                <th>Fim</th>
                <th>Plantonista</th>
                <th>Usuário no Splunk</th>
                <th>Ação</th>
                <th>Erro</th>
              </tr>
            </thead>
            <tbody>
              {pager.slice.map((a, i) => (
                <tr key={`${a.start}-${i}`}>
                  <td>{formatDateTime(a.start)}</td>
                  <td>{formatDateTime(a.end)}</td>
                  <td>{a.userName ?? '—'}</td>
                  <td>{a.splunkUsername ?? '—'}</td>
                  <td>{ACTION_LABEL[a.action]}</td>
                  <td>{a.error ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {run.assignments.length > 0 && (
        <Pagination
          total={run.assignments.length}
          filtered={run.assignments.length}
          page={pager.page}
          pages={pager.pages}
          pageSize={pager.pageSize}
          onPage={pager.setPage}
          onPageSize={pager.setPageSize}
        />
      )}
      </div>
</FormSection>
      <div className="ui-actions">
        <span className="ui-actions-spacer" />
        <Link to={tabPath('history')} className="btn">
          Voltar
        </Link>
      </div>
    </PluginPage>
  );
}

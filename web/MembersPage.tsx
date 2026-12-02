import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  api,
  EmptyState,
  FilterBar,
  FormSection,
  normalizeSearch,
  PluginPage,
  Pagination,
  usePagination,
} from '@plantao365/web-sdk';
import { SplunkTeamPicker } from './SplunkTeamPicker';
import { apiPath, LINK_LABEL, SPLUNK_PATH, type LinkStatus, type MemberLink, type SplunkConfig } from './types';

/** Vínculo dos membros da equipe com os usuários do Splunk (pelo e-mail), com convite. */
export function MembersPage() {
  const [config, setConfig] = useState<SplunkConfig | null>(null);
  const [members, setMembers] = useState<MemberLink[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<LinkStatus | ''>('');

  const loadMembers = useCallback(async (signal?: AbortSignal) => {
    setError(null);
    try {
      const r = await api.get<{ members: MemberLink[] }>(apiPath('/splunk/members'), signal);
      setMembers(r.members);
    } catch (err) {
      if (signal?.aborted) return;
      setMembers(null);
      setError(err instanceof Error ? err.message : 'Não foi possível consultar o Splunk.');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ config: SplunkConfig }>(apiPath('/config'), controller.signal)
      .then((r) => {
        setConfig(r.config);
        if (r.config.splunkTeamSlug) void loadMembers(controller.signal);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível carregar a configuração.');
      });
    return () => controller.abort();
  }, [loadMembers]);

  const invite = async (m: MemberLink) => {
    setBusy(m.userId);
    try {
      await api.post(
        apiPath(`/splunk/members/${m.userId}/invite`),
        {},
        {
          successMessage: m.status === 'missing' ? 'Convite enviado.' : 'Membro adicionado ao time.',
        },
      );
      await loadMembers();
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(null);
    }
  };

  const inviteAll = async () => {
    for (const m of (members ?? []).filter((x) => x.status === 'missing' || x.status === 'not_in_team')) {
      await invite(m);
    }
  };

  const pending = (members ?? []).filter((m) => m.status === 'missing' || m.status === 'not_in_team');

  const visible = useMemo(() => {
    const term = normalizeSearch(search);
    return (members ?? []).filter(
      (m) =>
        (!term || normalizeSearch(`${m.name} ${m.email} ${m.username ?? ''}`).includes(term)) &&
        (!status || m.status === status),
    );
  }, [members, search, status]);
  const pager = usePagination(visible, `${search}|${status}`);

  return (
    <PluginPage
      title="Membros no Splunk"
      description="Cada membro é vinculado pelo e-mail. Quem não está no time do Splunk pode ser convidado daqui."
      crumbs={[{ label: 'Splunk On-Call', to: SPLUNK_PATH }, { label: 'Membros' }]}
      action={
        pending.length > 1 ? (
          <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void inviteAll()}>
            Convidar pendentes
          </button>
        ) : undefined
      }
    >
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {config && (
        <FormSection title="Time do Splunk" description="Os membros são consultados e convidados neste time.">
          <SplunkTeamPicker
            current={config.splunkTeamSlug}
            onSaved={(slug) => {
              setConfig({ ...config, splunkTeamSlug: slug });
              void loadMembers();
            }}
          />
        </FormSection>
      )}
      {config?.splunkTeamSlug && members === null && !error && (
        <p className="status" role="status">
          Consultando o Splunk… Com muitos membros pode levar alguns segundos (uma consulta por membro; o Splunk limita
          a 2 por segundo).
        </p>
      )}
      {members !== null && members.length === 0 && <EmptyState>Nenhum membro ativo na equipe.</EmptyState>}
      {members !== null && members.length > 0 && (
        <>
          <FilterBar
            search={search}
            onSearch={setSearch}
            placeholder="Buscar por nome, e-mail ou usuário"
            onClear={() => {
              setSearch('');
              setStatus('');
            }}
            clearable={Boolean(search || status)}
          >
            <select
              aria-label="Situação no Splunk"
              value={status}
              onChange={(e) => setStatus(e.target.value as LinkStatus | '')}
            >
              <option value="">Todas as situações</option>
              {(Object.keys(LINK_LABEL) as LinkStatus[]).map((s) => (
                <option key={s} value={s}>
                  {LINK_LABEL[s]}
                </option>
              ))}
            </select>
          </FilterBar>
          {visible.length === 0 ? (
            <p className="muted">Nenhum registro encontrado para os filtros aplicados.</p>
          ) : (
            <div className="ui-table-wrap">
              <table className="ui-table" aria-label="Membros e vínculo com o Splunk">
                <thead>
                  <tr>
                    <th>Membro</th>
                    <th>E-mail</th>
                    <th>No Splunk</th>
                    <th scope="col">
                      <span className="sr-only">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pager.slice.map((m) => (
                    <tr key={m.userId}>
                      <td>{m.name}</td>
                      <td>{m.email}</td>
                      <td>
                        <span className={`splunk-badge splunk-badge--link-${m.status}`}>
                          {LINK_LABEL[m.status]}
                          {m.username && m.status === 'linked' ? `: ${m.username}` : ''}
                        </span>
                      </td>
                      <td className="ui-col-actions">
                        {(m.status === 'missing' || m.status === 'not_in_team') && (
                          <button
                            type="button"
                            className="btn sm"
                            disabled={busy !== null}
                            aria-label={`${m.status === 'missing' ? 'Convidar' : 'Adicionar ao time'} ${m.name}`}
                            onClick={() => void invite(m)}
                          >
                            {m.status === 'missing' ? 'Convidar' : 'Adicionar ao time'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination
            noun={['membro', 'membros']}
            total={members.length}
            filtered={visible.length}
            page={pager.page}
            pages={pager.pages}
            pageSize={pager.pageSize}
            onPage={pager.setPage}
            onPageSize={pager.setPageSize}
          />
          <p className="muted">
            O convite cria o usuário no Splunk (que envia o e-mail) e o adiciona ao time. Quem ainda não aceitou aparece
            como convite pendente.
          </p>
        </>
      )}
    </PluginPage>
  );
}

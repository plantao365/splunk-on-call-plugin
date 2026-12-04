import { useEffect, useState } from 'react';
import { api } from '@plantao365/web-sdk';
import { apiPath, type SplunkTeam } from './types';

interface Props {
  /** Slug salvo; vazio = ainda não escolhido. */
  current: string;
  /** Nome já resolvido do time salvo (evita mostrar o código antes de listar os times). */
  currentName?: string;
  onSaved(slug: string, name: string): void;
}

/** Escolhe o time do Splunk (lista da conta) onde moram a policy, a rotation e os membros. */
export function SplunkTeamPicker({ current, currentName = '', onSaved }: Props) {
  const [editing, setEditing] = useState(current === '');
  const [teams, setTeams] = useState<SplunkTeam[] | null>(null);
  const [slug, setSlug] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!editing) return;
    const controller = new AbortController();
    api
      .get<{ teams: SplunkTeam[] }>(apiPath('/policy/teams'), controller.signal)
      .then((r) => {
        const list = r.teams ?? [];
        setTeams(list);
        setSlug((s) => s || list[0]?.slug || '');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível listar os times do Splunk.');
      });
    return () => controller.abort();
  }, [editing]);

  const save = async () => {
    setBusy(true);
    try {
      const saved = await api.put<{ teamName?: string }>(
        apiPath('/splunk-team'),
        { teamSlug: slug },
        { successMessage: 'Time do Splunk salvo.' },
      );
      onSaved(slug, saved?.teamName || teams?.find((t) => t.slug === slug)?.name || '');
      setEditing(false);
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <div className="ui-field">
        Time do Splunk
        <div className="splunk-inline">
          <strong className="splunk-value">{teams?.find((t) => t.slug === current)?.name || currentName || current}</strong>
          <button type="button" className="btn sm" onClick={() => setEditing(true)}>
            Trocar
          </button>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <p className="alert" role="alert">
        {error}
      </p>
    );
  }
  if (teams === null) {
    return (
      <p className="status" role="status">
        Carregando times do Splunk…
      </p>
    );
  }
  return (
    <label className="ui-field">
      Time do Splunk
      <span className="splunk-inline">
        <select value={slug} onChange={(e) => setSlug(e.target.value)}>
          {teams.map((t) => (
            <option key={t.slug} value={t.slug}>
              {t.name}
            </option>
          ))}
        </select>
        <button type="button" className="btn" disabled={busy || !slug} onClick={() => void save()}>
          Usar este time
        </button>
      </span>
    </label>
  );
}

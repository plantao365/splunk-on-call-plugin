import { useEffect, useState } from 'react';
import { api, FormSection } from '@plantao365/web-sdk';
import { apiPath } from './types';

interface Person {
  userId: string;
  name: string;
  email: string;
  status: 'linked' | 'missing' | 'pending';
  username: string | null;
}

const STATUS = { linked: 'Vinculada', pending: 'Convite pendente', missing: 'Sem conta' } as const;

/** Quem da equipe já tem conta no Splunk, com o convite ali mesmo. Quem não tem conta não recebe chamada. */
export function TeamPeople() {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ members: Person[] }>(apiPath('/splunk/members'), controller.signal)
      .then((r) => setPeople(r.members ?? []))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Não foi possível consultar as pessoas no Splunk.');
      });
    return () => controller.abort();
  }, []);

  const invite = async (person: Person) => {
    setInviting(person.userId);
    try {
      await api.post(apiPath(`/splunk/members/${person.userId}/invite`), undefined, {
        successMessage: 'Convite enviado.',
      });
      setPeople((list) => list && list.map((p) => (p.userId === person.userId ? { ...p, status: 'pending' } : p)));
    } catch {
      // erro exibido pelo toast do host
    } finally {
      setInviting(null);
    }
  };

  return (
    <FormSection title="Pessoas no Splunk" description="Quem não tem conta não recebe chamada. O vínculo é pelo e-mail.">
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!error && people === null && <p className="muted">Consultando o Splunk…</p>}
      <div className="splunk-rows">
        {people?.map((p) => (
          <div key={p.userId} className="splunk-row" role="group" aria-label={p.name}>
            <span className="splunk-row-k">{p.name}</span>
            <span className="splunk-row-v">{p.email}</span>
            <span className={`splunk-state splunk-state--${p.status === 'linked' ? 'ok' : 'warn'}`}>
              {STATUS[p.status]}
            </span>
            {p.status === 'missing' && (
              <span className="splunk-row-a">
                <button type="button" className="btn sm" disabled={inviting !== null} onClick={() => void invite(p)}>
                  Convidar {p.name}
                </button>
              </span>
            )}
          </div>
        ))}
      </div>
    </FormSection>
  );
}

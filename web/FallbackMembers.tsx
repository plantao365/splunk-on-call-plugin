import { useState } from "react";
import type { TeamMember } from "./types";

const initials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0]!, parts[parts.length - 1]!] : parts;
  return letters.map((p) => p[0]!.toUpperCase()).join("") || "?";
};

/** Foto do membro (endpoint do app); sem foto, mostra as iniciais. */
function MemberAvatar({ member }: { member: TeamMember }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="avatar avatar-sm" aria-hidden="true">
      {failed ? (
        initials(member.name)
      ) : (
        <img src={`/api/users/${member.id}/photo`} alt="" onError={() => setFailed(true)} />
      )}
    </span>
  );
}

interface Props {
  members: TeamMember[];
  selected: string[];
  onToggle: (id: string) => void;
}

/** Membros que participam do rodízio, no mesmo formato da lista do time (foto, nome, e-mail). */
export function FallbackMembers({ members, selected, onToggle }: Props) {
  return (
    <div className="ui-table-wrap">
      <table className="ui-table" aria-label="Membros do fallback">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Selecionar</span>
            </th>
            <th scope="col">Nome</th>
            <th scope="col">E-mail</th>
          </tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.id}>
              <td>
                <input
                  type="checkbox"
                  aria-label={m.name}
                  checked={selected.includes(m.id)}
                  onChange={() => onToggle(m.id)}
                />
              </td>
              <th scope="row">
                <span className="splunk-member-name">
                  <MemberAvatar member={m} />
                  <span>{m.name}</span>
                </span>
              </th>
              <td>{m.email}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

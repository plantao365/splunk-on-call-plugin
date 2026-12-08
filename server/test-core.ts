import { setCoreReader, type CorePerson, type CoreReader, type CoreShift } from './core.js';

/** Instala um leitor do core falso para os testes; o que não for passado devolve vazio. */
export function useFakeCore(parts: Partial<CoreReader> = {}): CoreReader {
  const reader: CoreReader = {
    shifts: async () => [],
    peopleByIds: async () => [],
    teamMembers: async () => [],
    activeMembers: async () => [],
    onRotation: async () => [],
    rotationMemberIds: async () => [],
    ...parts,
  };
  setCoreReader(reader);
  return reader;
}

export const shiftOf = (s: string, e: string, who: Partial<CoreShift> = {}): CoreShift => ({
  startsAt: new Date(s),
  endsAt: new Date(e),
  userId: 'u1',
  userName: 'Ana',
  email: 'ana@x.com',
  ...who,
});

export type { CorePerson };

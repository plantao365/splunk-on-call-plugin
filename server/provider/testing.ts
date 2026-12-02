import { vi } from 'vitest';
import type { OnCallProvider } from './types.js';

/** Métodos de membros, rotation e routing key para os fakes de teste do provider. */
export const extraProviderFakes = (): Pick<
  OnCallProvider,
  | 'findUserByEmail'
  | 'inviteUser'
  | 'listTeamMembers'
  | 'addTeamMember'
  | 'listRotations'
  | 'createRotation'
  | 'createRoutingKey'
> => ({
  findUserByEmail: vi.fn(async (email: string) => ({ username: email.split('@')[0]!, verified: true })),
  inviteUser: vi.fn(async () => undefined),
  listTeamMembers: vi.fn(async () => []),
  addTeamMember: vi.fn(async () => undefined),
  listRotations: vi.fn(async () => []),
  createRotation: vi.fn(async () => 'rtg-novo'),
  createRoutingKey: vi.fn(async () => undefined),
});

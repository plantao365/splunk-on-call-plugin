import { beforeEach } from 'vitest';
import { useFakeCore } from './test-core.js';

// Cada teste começa com um core vazio; quem precisa de turnos ou membros chama useFakeCore.
beforeEach(() => {
  useFakeCore();
});

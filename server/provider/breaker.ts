import { createHash } from 'node:crypto';

/*
 * Circuit breaker por credencial. Credencial recusada (401) não melhora com retry: pausa longa.
 * Falha sistêmica (5xx, rede, 429 esgotado) abre depois de THRESHOLD falhas seguidas, com pausa que
 * dobra a cada reabertura. Passada a pausa vale uma chamada de teste: se falhar, reabre na hora.
 */

const THRESHOLD = 3;
const BASE_PAUSE_MS = 2 * 60_000;
const MAX_PAUSE_MS = 15 * 60_000;
const AUTH_PAUSE_MS = 15 * 60_000;

export interface Breaker {
  /** Quanto falta de pausa (ms); 0 = pode chamar. */
  pausedFor(now: number): number;
  success(): void;
  failure(now: number, kind: 'auth' | 'systemic'): void;
}

export function createBreaker(): Breaker {
  let fails = 0;
  let opens = 0;
  let openUntil = 0;
  return {
    pausedFor: (now) => Math.max(0, openUntil - now),
    success() {
      fails = 0;
      opens = 0;
      openUntil = 0;
    },
    failure(now, kind) {
      if (kind === 'auth') {
        openUntil = now + AUTH_PAUSE_MS;
        return;
      }
      if (++fails >= THRESHOLD) {
        openUntil = now + Math.min(BASE_PAUSE_MS * 2 ** opens, MAX_PAUSE_MS);
        opens++;
        fails = THRESHOLD - 1; // uma falha na chamada de teste reabre
      }
    },
  };
}

const registry = new Map<string, Breaker>();

/** Um breaker por URL + API ID + key; credencial nova (corrigida) começa com o breaker fechado. */
export function breakerFor(baseUrl: string, apiId: string, apiKey: string): Breaker {
  const key = createHash('sha256').update(`${baseUrl}\n${apiId}\n${apiKey}`).digest('hex');
  let b = registry.get(key);
  if (!b) registry.set(key, (b = createBreaker()));
  return b;
}

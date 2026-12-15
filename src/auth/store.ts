/**
 * Tiny persistent store for OAuth state (clients, hashed tokens).
 * Tokens are stored only as SHA-256 hashes. The file is written with mode 0600.
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';

export interface TokenRecord {
  clientId: string;
  scopes: string[];
  resource: string;
  expiresAt: number; // epoch seconds
}

interface State {
  clients: Record<string, OAuthClientInformationFull>;
  access: Record<string, TokenRecord>;
  refresh: Record<string, TokenRecord>;
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export class StateStore {
  readonly #file: string;
  #state: State;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.#file = join(dir, 'oauth-state.json');
    this.#state = existsSync(this.#file)
      ? (JSON.parse(readFileSync(this.#file, 'utf8')) as State)
      : { clients: {}, access: {}, refresh: {} };
    this.prune();
  }

  get state(): State {
    return this.#state;
  }

  prune(): void {
    const now = Date.now() / 1000;
    for (const bag of [this.#state.access, this.#state.refresh]) {
      for (const [k, v] of Object.entries(bag)) if (v.expiresAt < now) delete bag[k];
    }
  }

  save(): void {
    this.prune();
    const tmp = `${this.#file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.#state), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.#file);
  }
}

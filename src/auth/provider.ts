/**
 * Single-owner OAuth 2.1 authorization server for the MCP endpoint.
 *
 * - Dynamic Client Registration is allowed only for redirect URIs in
 *   OAUTH_ALLOWED_REDIRECT_URIS (claude.ai's callback by default).
 * - The authorize step shows a consent page that requires the owner password
 *   (verified against an scrypt hash). There are no user accounts.
 * - PKCE (S256) is enforced by the SDK's handlers.
 * - Tokens are random, stored hashed, bound to the MCP resource URL.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { InvalidClientMetadataError, InvalidGrantError, InvalidTargetError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { sha256, StateStore, type TokenRecord } from './store.js';
import { verifyPassword } from './password.js';
import { consentPage } from './consentPage.js';
import { audit } from '../log.js';

export const SCOPE = 'mail.read';
const MAX_CLIENTS = 50;
const PENDING_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 2 * 60 * 1000;
const LOCKOUT_FAILURES = 10;
const LOCKOUT_MS = 15 * 60 * 1000;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLoopbackRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === 'http:' && LOOPBACK.has(u.hostname);
  } catch {
    return false;
  }
}

interface Pending {
  clientId: string;
  clientName?: string;
  params: AuthorizationParams;
  expires: number;
}

interface CodeRecord {
  clientId: string;
  params: AuthorizationParams;
  expires: number;
}

export interface ProviderOptions {
  store: StateStore;
  ownerPasswordHash: string;
  allowedRedirectUris: string[];
  allowLoopbackRedirects: boolean;
  resourceUrl: URL;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
}

function sameResource(a: URL | undefined, b: URL): boolean {
  if (!a) return true; // resource indicator is optional for clients
  const norm = (u: URL) => u.href.replace(/#.*$/, '').replace(/\/$/, '');
  return norm(a) === norm(b);
}

export class OwnerOAuthProvider implements OAuthServerProvider {
  readonly #o: ProviderOptions;
  readonly #pending = new Map<string, Pending>();
  readonly #codes = new Map<string, CodeRecord>();
  #failures = 0;
  #lockedUntil = 0;

  constructor(o: ProviderOptions) {
    this.#o = o;
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    const { store, allowedRedirectUris, allowLoopbackRedirects } = this.#o;
    return {
      getClient: (id) => store.state.clients[id],
      registerClient: (client) => {
        const bad = client.redirect_uris.filter(
          (u) => !allowedRedirectUris.includes(String(u)) && !(allowLoopbackRedirects && isLoopbackRedirect(String(u))),
        );
        if (bad.length) {
          audit({ event: 'register_rejected', redirect_uris: client.redirect_uris });
          throw new InvalidClientMetadataError('redirect_uri not allowed by this server');
        }
        if (Object.keys(store.state.clients).length >= MAX_CLIENTS) {
          throw new InvalidClientMetadataError('Too many registered clients; remove STATE_DIR/oauth-state.json to reset');
        }
        const full = client as OAuthClientInformationFull;
        store.state.clients[full.client_id] = full;
        store.save();
        audit({ event: 'client_registered', clientId: full.client_id, name: full.client_name });
        return full;
      },
    };
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    if (!sameResource(params.resource, this.#o.resourceUrl)) {
      throw new InvalidTargetError('Unknown resource');
    }
    const id = randomUUID();
    this.#pending.set(id, { clientId: client.client_id, clientName: client.client_name, params, expires: Date.now() + PENDING_TTL_MS });
    this.#gc();
    res.status(200).type('html').send(consentPage({ requestId: id, clientName: client.client_name, redirectUri: params.redirectUri }));
  }

  /** POST /consent — owner enters password and approves or denies. */
  async handleConsent(req: Request, res: Response): Promise<void> {
    const body = (req.body ?? {}) as Record<string, string>;
    const pending = this.#pending.get(body.request_id ?? '');
    if (!pending || pending.expires < Date.now()) {
      res.status(400).type('text').send('This authorization request expired. Start again from Claude.');
      return;
    }
    const back = new URL(pending.params.redirectUri);
    if (pending.params.state) back.searchParams.set('state', pending.params.state);

    if (body.action !== 'approve') {
      this.#pending.delete(body.request_id);
      back.searchParams.set('error', 'access_denied');
      audit({ event: 'consent_denied', clientId: pending.clientId });
      res.redirect(302, back.href);
      return;
    }
    if (Date.now() < this.#lockedUntil) {
      res.status(429).type('text').send('Too many failed attempts. Try again later.');
      return;
    }
    const okPw = await verifyPassword(String(body.password ?? ''), this.#o.ownerPasswordHash);
    if (!okPw) {
      this.#failures += 1;
      if (this.#failures >= LOCKOUT_FAILURES) {
        this.#lockedUntil = Date.now() + LOCKOUT_MS;
        this.#failures = 0;
      }
      audit({ event: 'consent_bad_password', clientId: pending.clientId, ip: req.ip });
      res.status(401).type('html').send(consentPage({ requestId: body.request_id, clientName: pending.clientName, redirectUri: pending.params.redirectUri, error: 'パスワードが違います / Wrong password' }));
      return;
    }
    this.#failures = 0;
    this.#pending.delete(body.request_id);
    const code = randomBytes(32).toString('base64url');
    this.#codes.set(sha256(code), { clientId: pending.clientId, params: pending.params, expires: Date.now() + CODE_TTL_MS });
    back.searchParams.set('code', code);
    audit({ event: 'consent_approved', clientId: pending.clientId });
    res.redirect(302, back.href);
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const rec = this.#codes.get(sha256(code));
    if (!rec || rec.clientId !== client.client_id || rec.expires < Date.now()) throw new InvalidGrantError('Invalid authorization code');
    return rec.params.codeChallenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string, resource?: URL): Promise<OAuthTokens> {
    const key = sha256(code);
    const rec = this.#codes.get(key);
    this.#codes.delete(key); // single use
    if (!rec || rec.clientId !== client.client_id || rec.expires < Date.now()) throw new InvalidGrantError('Invalid authorization code');
    if (redirectUri && redirectUri !== rec.params.redirectUri) throw new InvalidGrantError('redirect_uri mismatch');
    if (!sameResource(resource, this.#o.resourceUrl)) throw new InvalidTargetError('Unknown resource');
    return this.#issue(client.client_id);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, _scopes?: string[], resource?: URL): Promise<OAuthTokens> {
    const key = sha256(refreshToken);
    const rec = this.#o.store.state.refresh[key];
    if (!rec || rec.clientId !== client.client_id || rec.expiresAt < Date.now() / 1000) throw new InvalidGrantError('Invalid refresh token');
    if (!sameResource(resource, this.#o.resourceUrl)) throw new InvalidTargetError('Unknown resource');
    delete this.#o.store.state.refresh[key]; // rotate
    return this.#issue(client.client_id);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const rec = this.#o.store.state.access[sha256(token)];
    if (!rec || rec.expiresAt < Date.now() / 1000) throw new InvalidTokenError('Invalid or expired token');
    if (!this.#o.store.state.clients[rec.clientId]) throw new InvalidTokenError('Client no longer registered');
    return { token, clientId: rec.clientId, scopes: rec.scopes, expiresAt: rec.expiresAt, resource: new URL(rec.resource) };
  }

  async revokeToken(client: OAuthClientInformationFull, req: OAuthTokenRevocationRequest): Promise<void> {
    const key = sha256(req.token);
    const s = this.#o.store.state;
    for (const bag of [s.access, s.refresh]) {
      if (bag[key]?.clientId === client.client_id) delete bag[key];
    }
    this.#o.store.save();
  }

  #issue(clientId: string): OAuthTokens {
    const now = Math.floor(Date.now() / 1000);
    const access = randomBytes(32).toString('base64url');
    const refresh = randomBytes(32).toString('base64url');
    const base: Omit<TokenRecord, 'expiresAt'> = { clientId, scopes: [SCOPE], resource: this.#o.resourceUrl.href };
    this.#o.store.state.access[sha256(access)] = { ...base, expiresAt: now + this.#o.accessTokenTtlSec };
    this.#o.store.state.refresh[sha256(refresh)] = { ...base, expiresAt: now + this.#o.refreshTokenTtlSec };
    this.#o.store.save();
    audit({ event: 'token_issued', clientId });
    return { access_token: access, token_type: 'bearer', expires_in: this.#o.accessTokenTtlSec, refresh_token: refresh, scope: SCOPE };
  }

  #gc(): void {
    const now = Date.now();
    for (const [k, v] of this.#pending) if (v.expires < now) this.#pending.delete(k);
    for (const [k, v] of this.#codes) if (v.expires < now) this.#codes.delete(k);
  }
}

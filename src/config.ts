/**
 * All configuration comes from environment variables.
 * Secrets (IMAP passwords, owner password hash) are never accepted as CLI
 * arguments, and are never logged.
 */
import { readFileSync } from 'node:fs';

export interface AccountConfig {
  /** Short id used in tool calls, e.g. "business" or "personal". */
  id: string;
  host: string;
  port: number;
  user: string;
  password: string;
  /** Verify the server certificate (default true). */
  rejectUnauthorized: boolean;
  /** Optional PEM CA bundle for a private / self-signed CA. */
  ca?: string;
  /** Optional TLS servername (SNI) if it differs from host. */
  servername?: string;
  /** Mailbox where drafts are appended. Auto-detected (\Drafts) when unset. */
  draftsMailbox?: string;
  /** Whether create_draft is allowed for this account. */
  draftsEnabled: boolean;
  /** From address used in drafts (defaults to user). */
  fromAddress: string;
  /** If set, only these mailboxes may be read (exact names). */
  allowedMailboxes?: string[];
}

export interface Config {
  publicUrl: URL;
  host: string;
  port: number;
  tlsCert?: string;
  tlsKey?: string;
  trustProxy: string | boolean | number;
  allowInsecureHttp: boolean;
  ownerPasswordHash: string;
  allowedRedirectUris: string[];
  /** Allow http loopback redirects (Claude Code / local clients), any port. */
  allowLoopbackRedirects: boolean;
  /** If set, only these client IP ranges may reach /mcp and the OAuth back-channel endpoints. */
  allowedClientCidrs?: string[];
  stateDir: string;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
  maxResults: number;
  maxBodyChars: number;
  accounts: AccountConfig[];
}

const DEFAULT_REDIRECTS = [
  // Hosted Claude apps (web, Desktop, mobile) use this single callback.
  'https://claude.ai/api/mcp/auth_callback',
];

function env(name: string, fallback?: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function required(name: string): string {
  const v = env(name);
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}

function bool(name: string, fallback: boolean): boolean {
  const v = env(name);
  if (v === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(v);
}

function int(name: string, fallback: number): number {
  const v = env(name);
  if (v === undefined) return fallback;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

/** Read a secret either from NAME or from the file named in NAME_FILE. */
function secret(name: string): string | undefined {
  const file = env(`${name}_FILE`);
  if (file) return readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  return env(name);
}

function list(name: string): string[] | undefined {
  const v = env(name);
  if (!v) return undefined;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

function loadAccount(id: string, draftsDefault: boolean): AccountConfig {
  const p = `IMAP_${id.toUpperCase()}_`;
  const caFile = env(`${p}CA_FILE`);
  const password = secret(`${p}PASSWORD`);
  if (!password) throw new Error(`Missing ${p}PASSWORD or ${p}PASSWORD_FILE`);
  const user = required(`${p}USER`);
  return {
    id,
    host: required(`${p}HOST`),
    port: int(`${p}PORT`, 993),
    user,
    password,
    rejectUnauthorized: bool(`${p}TLS_REJECT_UNAUTHORIZED`, true),
    ca: caFile ? readFileSync(caFile, 'utf8') : undefined,
    servername: env(`${p}TLS_SERVERNAME`),
    draftsMailbox: env(`${p}DRAFTS_MAILBOX`),
    draftsEnabled: bool(`${p}ENABLE_DRAFTS`, draftsDefault),
    fromAddress: env(`${p}FROM`, user)!,
    allowedMailboxes: list(`${p}ALLOWED_MAILBOXES`),
  };
}

export function loadConfig(): Config {
  const publicUrl = new URL(required('MCP_PUBLIC_URL'));
  const allowInsecureHttp = bool('ALLOW_INSECURE_HTTP', false);
  if (publicUrl.protocol !== 'https:' && !allowInsecureHttp) {
    throw new Error('MCP_PUBLIC_URL must be https:// (set ALLOW_INSECURE_HTTP=1 only for local testing)');
  }

  const ids = list('IMAP_ACCOUNTS');
  if (!ids || ids.length === 0) throw new Error('IMAP_ACCOUNTS is required, e.g. IMAP_ACCOUNTS=business,personal');
  for (const id of ids) {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(id)) throw new Error(`Invalid account id "${id}" (use lowercase letters, digits, _)`);
  }
  const draftsDefault = bool('ENABLE_DRAFTS', false);

  const tlsCertFile = env('TLS_CERT_FILE');
  const tlsKeyFile = env('TLS_KEY_FILE');
  const trustProxyRaw = env('TRUST_PROXY', 'loopback')!;
  const trustProxy = /^\d+$/.test(trustProxyRaw)
    ? Number(trustProxyRaw)
    : trustProxyRaw === 'false' ? false : trustProxyRaw === 'true' ? true : trustProxyRaw;

  return {
    publicUrl,
    host: env('MCP_HOST', '127.0.0.1')!,
    port: int('MCP_PORT', 8787),
    tlsCert: tlsCertFile ? readFileSync(tlsCertFile, 'utf8') : undefined,
    tlsKey: tlsKeyFile ? readFileSync(tlsKeyFile, 'utf8') : undefined,
    trustProxy,
    allowInsecureHttp,
    ownerPasswordHash: secret('OWNER_PASSWORD_HASH') ?? required('OWNER_PASSWORD_HASH'),
    allowedRedirectUris: list('OAUTH_ALLOWED_REDIRECT_URIS') ?? DEFAULT_REDIRECTS,
    allowLoopbackRedirects: bool('OAUTH_ALLOW_LOOPBACK_REDIRECTS', false),
    allowedClientCidrs: list('ALLOWED_CLIENT_CIDRS'),
    stateDir: env('STATE_DIR', './state')!,
    accessTokenTtlSec: int('ACCESS_TOKEN_TTL_SEC', 3600),
    refreshTokenTtlSec: int('REFRESH_TOKEN_TTL_SEC', 30 * 24 * 3600),
    maxResults: int('MAX_RESULTS', 50),
    maxBodyChars: int('MAX_BODY_CHARS', 20000),
    accounts: ids.map((id) => loadAccount(id, draftsDefault)),
  };
}

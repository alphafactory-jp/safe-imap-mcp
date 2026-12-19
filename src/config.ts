/**
 * All configuration comes from environment variables.
 * Secrets (IMAP passwords, owner password hash) are never accepted as CLI
 * arguments, and are never logged.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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
  /** Extra Host header values accepted (in addition to MCP_PUBLIC_URL's host). */
  extraAllowedHosts: string[];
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
  if (file) return readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
  return env(name);
}

function list(name: string): string[] | undefined {
  const v = env(name);
  if (!v) return undefined;
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Per-account settings fall back to IMAP_DEFAULT_<KEY>, so many accounts on
 * the same server only need USER (and a password) each. USER and PASSWORD
 * never fall back.
 */
const SHARED_KEYS = ['HOST', 'PORT', 'TLS_REJECT_UNAUTHORIZED', 'CA_FILE', 'TLS_SERVERNAME', 'DRAFTS_MAILBOX', 'ALLOWED_MAILBOXES'];

function accountEnv(id: string, key: string): string | undefined {
  const own = env(`IMAP_${id.toUpperCase()}_${key}`);
  if (own !== undefined || !SHARED_KEYS.includes(key)) return own;
  return env(`IMAP_DEFAULT_${key}`);
}

function accountPassword(id: string): string | undefined {
  const p = `IMAP_${id.toUpperCase()}_PASSWORD`;
  const own = secret(p);
  if (own) return own;
  // IMAP_PASSWORD_DIR=/path → reads /path/imap_<id>_password
  const dir = env('IMAP_PASSWORD_DIR');
  const file = dir ? join(dir, `imap_${id}_password`) : undefined;
  if (file && existsSync(file)) return readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
  return undefined;
}

function loadAccount(id: string, draftsDefault: boolean): AccountConfig {
  const p = `IMAP_${id.toUpperCase()}_`;
  const get = (key: string) => accountEnv(id, key);
  const password = accountPassword(id);
  if (!password) throw new Error(`Missing password for "${id}": set ${p}PASSWORD_FILE, ${p}PASSWORD, or put imap_${id}_password in IMAP_PASSWORD_DIR`);
  const user = get('USER');
  if (!user) throw new Error(`Missing ${p}USER`);
  const host = get('HOST');
  if (!host) throw new Error(`Missing ${p}HOST (or IMAP_DEFAULT_HOST)`);
  const portRaw = get('PORT');
  const port = portRaw ? Number.parseInt(portRaw, 10) : 993;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`${p}PORT must be a port number`);
  const reject = get('TLS_REJECT_UNAUTHORIZED');
  const drafts = get('ENABLE_DRAFTS');
  const caFile = get('CA_FILE');
  const allowed = get('ALLOWED_MAILBOXES');
  return {
    id,
    host,
    port,
    user,
    password,
    rejectUnauthorized: reject === undefined ? true : /^(1|true|yes|on)$/i.test(reject),
    ca: caFile ? readFileSync(caFile, 'utf8') : undefined,
    servername: get('TLS_SERVERNAME'),
    draftsMailbox: get('DRAFTS_MAILBOX'),
    draftsEnabled: drafts === undefined ? draftsDefault : /^(1|true|yes|on)$/i.test(drafts),
    fromAddress: get('FROM') ?? user,
    allowedMailboxes: allowed ? allowed.split(',').map((x) => x.trim()).filter(Boolean) : undefined,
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
    if (id === 'default') throw new Error('"default" is reserved for IMAP_DEFAULT_* settings');
  }
  if (new Set(ids).size !== ids.length) throw new Error('IMAP_ACCOUNTS has duplicate ids');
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
    extraAllowedHosts: list('MCP_ALLOWED_HOSTS') ?? [],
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

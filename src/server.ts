#!/usr/bin/env node
/**
 * safe-imap-mcp — HTTP entry point.
 *
 *   /mcp                 Streamable HTTP MCP endpoint (Bearer token required)
 *   /authorize /token /register /revoke + .well-known metadata   (OAuth, from the MCP SDK)
 *   /consent             owner approval form
 *   /healthz             liveness (no auth, no details)
 */
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createHttpServer } from 'node:http';
import { BlockList, isIP } from 'node:net';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { loadConfig } from './config.js';
import { OwnerOAuthProvider, SCOPE } from './auth/provider.js';
import { StateStore } from './auth/store.js';
import { buildServer } from './tools.js';
import { info } from './log.js';

const config = loadConfig();
if (config.publicUrl.pathname !== '/' || config.publicUrl.search) {
  throw new Error('MCP_PUBLIC_URL must be an origin only, e.g. https://mail-mcp.example.com');
}
const mcpUrl = new URL('/mcp', config.publicUrl);

const provider = new OwnerOAuthProvider({
  store: new StateStore(config.stateDir),
  ownerPasswordHash: config.ownerPasswordHash,
  allowedRedirectUris: config.allowedRedirectUris,
  allowLoopbackRedirects: config.allowLoopbackRedirects,
  resourceUrl: mcpUrl,
  accessTokenTtlSec: config.accessTokenTtlSec,
  refreshTokenTtlSec: config.refreshTokenTtlSec,
});

const app = createMcpExpressApp({ host: config.host, allowedHosts: [config.publicUrl.hostname, ...config.extraAllowedHosts] });
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');

// The consent form redirects to the client's callback, so CSP form-action must
// allow those origins (and any loopback port when loopback redirects are on).
const redirectOrigins = [
  ...new Set(config.allowedRedirectUris.map((u) => new URL(u).origin)),
  ...(config.allowLoopbackRedirects ? ['http://localhost:*', 'http://127.0.0.1:*', 'http://[::1]:*'] : []),
].join(' ');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${redirectOrigins}; frame-ancestors 'none'`);
  if (config.publicUrl.protocol === 'https:') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

// Optional network allowlist for machine-to-machine endpoints. /authorize and
// /consent are opened in the owner's own browser, so they are not restricted.
if (config.allowedClientCidrs?.length) {
  const bl = new BlockList();
  for (const cidr of config.allowedClientCidrs) {
    const [net, bits] = cidr.split('/');
    const type = isIP(net) === 6 ? 'ipv6' : 'ipv4';
    bl.addSubnet(net, Number(bits ?? (type === 'ipv6' ? 128 : 32)), type);
  }
  const machinePaths = /^\/(mcp|token|register|revoke|\.well-known\/)/;
  app.use((req, res, next) => {
    if (!machinePaths.test(req.path)) return next();
    const ip = (req.ip ?? '').replace(/^::ffff:/, '');
    const type = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
    if (ip && bl.check(ip, type)) return next();
    info('blocked_by_cidr', { ip, path: req.path });
    res.status(403).json({ error: 'forbidden' });
  });
}

app.get('/healthz', (_req, res) => {
  res.type('text').send('ok');
});

app.use(
  mcpAuthRouter({
    provider,
    issuerUrl: config.publicUrl,
    resourceServerUrl: mcpUrl,
    scopesSupported: [SCOPE],
    resourceName: 'safe-imap-mcp',
  }),
);

app.post(
  '/consent',
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false }),
  express.urlencoded({ extended: false, limit: '4kb' }),
  (req, res, next) => {
    provider.handleConsent(req, res).catch(next);
  },
);

const bearer = requireBearerAuth({
  verifier: provider,
  requiredScopes: [SCOPE],
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  expectedResource: mcpUrl,
});

const mcpLimiter = rateLimit({ windowMs: 60 * 1000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false });

// Stateless Streamable HTTP: a fresh server + transport per request.
app.post('/mcp', mcpLimiter, bearer, async (req, res) => {
  const server = buildServer(config, req.auth?.clientId ?? 'unknown');
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    info('mcp_request_failed', { error: e instanceof Error ? e.message : String(e) });
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
  }
});

const methodNotAllowed: express.RequestHandler = (_req, res) => {
  res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
};
app.get('/mcp', methodNotAllowed);
app.delete('/mcp', methodNotAllowed);

const listener =
  config.tlsCert && config.tlsKey
    ? createHttpsServer({ cert: config.tlsCert, key: config.tlsKey, minVersion: 'TLSv1.2' }, app)
    : createHttpServer(app);

if (!config.tlsCert && !['127.0.0.1', '::1', 'localhost'].includes(config.host) && !config.allowInsecureHttp) {
  throw new Error('Without TLS_CERT_FILE/TLS_KEY_FILE, bind MCP_HOST to 127.0.0.1 and put a TLS reverse proxy in front.');
}

listener.listen(config.port, config.host, () => {
  info('listening', {
    bind: `${config.host}:${config.port}`,
    tls: !!config.tlsCert,
    publicUrl: config.publicUrl.href,
    accounts: config.accounts.map((a) => `${a.id}${a.draftsEnabled ? '(drafts)' : ''}`),
  });
});

// End-to-end check against a running safe-imap-mcp + GreenMail (see docs/testing.md).
// Usage: BASE=http://localhost:8787 OWNER_PASSWORD=... REDIRECT=http://localhost:9999/callback node test/e2e.mjs
import { createHash, randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = process.env.BASE ?? 'http://localhost:8787';
const REDIRECT = process.env.REDIRECT ?? 'http://localhost:9999/callback';
const PW = process.env.OWNER_PASSWORD;
const j = (r) => r.json();
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exit(1); } else console.log('ok -', m); };

// 0. registration with a foreign redirect must be refused
let r = await fetch(`${BASE}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://evil.test/cb'], client_name: 'evil' }) });
assert(r.status === 400, 'DCR rejects unknown redirect_uri');

// 1. register
const client = await j(await fetch(`${BASE}/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'e2e', token_endpoint_auth_method: 'none' }) }));
assert(client.client_id, 'client registered');

// 2. authorize (PKCE)
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const au = new URL(`${BASE}/authorize`);
Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: `${BASE}/mcp` }).forEach(([k, v]) => au.searchParams.set(k, v));
const page = await (await fetch(au)).text();
const reqId = /name="request_id" value="([^"]+)"/.exec(page)?.[1];
assert(reqId, 'consent page shown');

// 3. wrong password
r = await fetch(`${BASE}/consent`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ request_id: reqId, password: 'wrong-password-xx', action: 'approve' }) });
assert(r.status === 401, 'wrong password refused');

// 4. right password
r = await fetch(`${BASE}/consent`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ request_id: reqId, password: PW, action: 'approve' }) });
const loc = new URL(r.headers.get('location'));
assert(r.status === 302 && loc.searchParams.get('state') === 'xyz' && loc.searchParams.get('code'), 'redirected with code');

// 5. token
const tok = await j(await fetch(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT, resource: `${BASE}/mcp` }) }));
assert(tok.access_token && tok.refresh_token, 'tokens issued');

// 6. code reuse refused
r = await fetch(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), code_verifier: verifier, client_id: client.client_id, redirect_uri: REDIRECT }) });
assert(r.status === 400, 'authorization code is single-use');

// 7. MCP calls
const mcp = new Client({ name: 'e2e', version: '0' });
await mcp.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tok.access_token}` } } }));
const tools = (await mcp.listTools()).tools.map((t) => t.name).sort();
console.log('tools:', tools.join(', '));
assert(!tools.some((t) => /send|delete|move|flag|mark|trash|label/.test(t)), 'no send/delete/move/flag tools exposed');
const call = async (name, args) => { const res = await mcp.callTool({ name, arguments: args }); const t = res.content.map((c) => c.text).join('\n'); if (res.isError) console.log(`[${name} error]`, t); return t; };

console.log(await call('list_accounts', {}));
console.log(await call('list_mailboxes', { account: 'business' }));
const s = await call('search_messages', { account: 'business', subject: '見積' });
console.log(s);
assert(/matches=2/.test(s), 'subject search (Japanese) finds 2');
assert(/matches=1/.test(await call('search_messages', { account: 'business', from: 'x@evil.test' })), 'from search');
assert(/matches=0/.test(await call('search_messages', { account: 'business', since: '2030-01-01' })), 'date search');
const uid = Number(/uid=(\d+)[^\n]*Re: GPS/.exec(s)?.[1]);
const msg = await call('read_message', { account: 'business', uid });
console.log(msg);
assert(/追加で 5 台/.test(msg), 'body read');
const unseen = await call('search_messages', { account: 'business', unseen_only: true });
assert(/matches=3/.test(unseen), 'reading did not set \\Seen (EXAMINE + BODY.PEEK)');
const th = await call('get_thread', { account: 'business', uid });
console.log(th);
assert((th.match(/uid=/g) ?? []).length === 2, 'thread has 2 messages');
const inj = await call('search_messages', { account: 'business', from: 'x@evil.test' });
const injUid = Number(/uid=(\d+)/.exec(inj.split('UNTRUSTED_EMAIL search-results')[1])?.[1]);
const injMsg = await call('read_message', { account: 'business', uid: injUid });
console.log(injMsg);
assert((injMsg.match(/<<<\/UNTRUSTED_EMAIL>>>/g) ?? []).length === 2, 'email cannot forge end-of-untrusted marker');
const d = await call('create_draft', { account: 'business', reply_to_uid: uid, body: '承知しました。見積もりを作成します。', quote_original: true });
console.log(d);
assert(/Draft saved to Drafts/.test(d), 'reply draft created');
const ds = await call('search_messages', { account: 'business', mailbox: 'Drafts' });
assert(/matches=1/.test(ds) && /Re: GPS/.test(ds), 'draft visible in Drafts');
const dUid = Number(/uid=(\d+)/.exec(ds.split('search-results')[1])?.[1]);
const dm = await call('read_message', { account: 'business', mailbox: 'Drafts', uid: dUid });
console.log(dm);
assert(/In-Reply-To|tanaka@client.test/.test(dm), 'draft addressed to original sender');
const pd = await call('create_draft', { account: 'personal', to: ['a@b.test'], subject: 'x', body: 'y' });
assert(/error|Invalid|enum/i.test(pd), 'drafts disabled for personal account');
assert(/matches=1/.test(await call('search_messages', { account: 'personal' })), 'second account readable');

// 8. bad token
r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer nope' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
assert(r.status === 401, 'invalid token refused');

// 9. refresh rotation
const t2 = await j(await fetch(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: client.client_id }) }));
assert(t2.access_token, 'refresh works');
r = await fetch(`${BASE}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: client.client_id }) });
assert(r.status === 400, 'old refresh token rejected after rotation');
await mcp.close();
console.log('\nALL PASSED');

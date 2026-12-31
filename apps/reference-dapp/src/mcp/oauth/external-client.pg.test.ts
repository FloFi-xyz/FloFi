// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001 (P05): one external client, from its consent to its end, on a disposable loopback PostgreSQL. The last suite runs the published example
 * (`docs/developer/examples/flofi-bot.mjs`) as its own process against the real OAuth and MCP handlers on a loopback port, with a test in the place of the person's browser.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../../packages/cloud-runtime/test/pg-harness.ts';
import { handleMcpRequest } from '../gateway.ts';
import { session } from '../gateway.test-harness.ts';
import { consentForm, oauthClient, oauthEnv, pkce, signIn } from './oauth-test-harness.ts';
import { createPgOAuthStore } from './pg-store.ts';
import { handleOAuthRequest, REFRESH_FAMILY_SECONDS, type OAuthRoute } from './server.ts';
import { stateOf } from './state.ts';

const KUKA = 'flofi_ext_kuka-bot', RETURN = 'http://127.0.0.1:51515/callback', LISTED = [{ id: 'kuka-bot', name: 'Kuka bot', redirectUris: ['http://127.0.0.1/callback'] }];
const ALL = 'flofi.strategy flofi.approval flofi.runs', LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); }); afterAll(async () => { await t?.drop(); });
const env = (clients: unknown[] = LISTED, extra: Record<string, string> = {}) => ({ FLOFI_MCP: 'enabled', ...oauthEnv({ FLOFI_MCP_OAUTH_ACCESS: 'open', ...clients.length ? { FLOFI_MCP_EXTERNAL_CLIENTS: JSON.stringify(clients) } : {}, ...extra }) });
const store = () => createPgOAuthStore(t.db, 'default'), state = () => stateOf({ db: t.db, tenantId: 'default' }), browser = (of = env(), now?: () => Date) => oauthClient({ env: of, store: store(), ...now ? { now } : {} });
const connect = (person = browser(), scope = ALL) => signIn(person, { clientId: KUKA, redirectUri: RETURN, scope, invite: null });
const status = async (token: string, of = env(), now?: () => Date) => (await session({ env: of, token, state: state(), ...now ? { now } : {} }).post(LIST)).status;
const ask = (over: Record<string, string> = {}, of = env()) => browser(of).authorize({ response_type: 'code', client_id: KUKA, redirect_uri: RETURN, state: 's1', code_challenge: pkce().challenge, code_challenge_method: 'S256', scope: ALL, ...over });

describe('its identity and where it returns', () => {
  it('is said on the consent page, by the name its operator checked, with what it cannot do', async () => {
    const page = await ask(), text = await page.text(); expect(page.status).toBe(200); expect(text).toContain('Connect Kuka bot to FloFi'); expect(text).toContain('127.0.0.1:51515'); expect(text).toContain('an app on your own computer'); expect(text).toContain('This connection never moves funds.');
  });
  it('says to who already has an account here that wallets linked to it can be read by this app too', async () => {
    const person = browser(); await connect(person); const page = async (scope: string) => (await person.authorize({ response_type: 'code', client_id: KUKA, redirect_uri: RETURN, state: 's1', code_challenge: pkce().challenge, code_challenge_method: 'S256', scope })).text();
    const wide = await page(ALL), narrow = await page('flofi.strategy'); expect(wide).toContain('If you already linked a wallet to this account, Kuka bot can read it too.'); expect(narrow).not.toContain('already linked'); for (const text of [wide, narrow]) expect(text).not.toContain('no wallet attached');
  });
  it('is on the list or is nobody, and returns only where the list says', async () => {
    for (const of of [env([]), env([{ ...LISTED[0], id: 'other-bot' }])]) { const page = await ask({}, of); expect([page.status, page.headers.get('location')]).toEqual([400, null]); }
    for (const redirect of ['https://evil.example/callback', 'http://127.0.0.1:51515/other', 'http://localhost:51515/callback', 'http://127.0.0.1.evil.example/callback', 'https://127.0.0.1/callback']) { const page = await ask({ redirect_uri: redirect }); expect([redirect, page.status, page.headers.get('location')]).toEqual([redirect, 400, null]); }
    // Knowing its id lets nobody register beside it: no client registers itself here.
    expect((await browser().register({ client_name: 'Kuka bot', redirect_uris: ['http://127.0.0.1/callback'] })).status).toBe(404);
  });
  it('needs PKCE, and a code is good for the one who asked for it, once', async () => {
    expect((await ask({ code_challenge_method: 'plain' })).headers.get('location')).toContain('error=invalid_request');
    const person = browser(), got = await connect(person); expect(got.token_type).toBe('Bearer');
    const again = await person.token({ grant_type: 'authorization_code', code: got.code, redirect_uri: RETURN, client_id: KUKA, code_verifier: got.verifier }); expect(await again.json()).toEqual({ error: 'invalid_grant' });
    // A code used twice may have leaked: what it gave stops.
    expect(await status(got.access_token)).toBe(401);
  });
});
describe('what it may ever have', () => {
  it('is no more than its list says, and no more than its person allowed', async () => {
    const narrow = env([{ ...LISTED[0], scopes: ['flofi.strategy'] }]); expect((await ask({}, narrow)).headers.get('location')).toContain('error=invalid_scope');
    const plain = await signIn(browser(narrow), { clientId: KUKA, redirectUri: RETURN, invite: null }); expect(plain.scope).toBe('flofi.strategy');
    const refused = await session({ env: narrow, token: plain.access_token, state: state() }).post({ ...LIST, method: 'tools/call', params: { name: 'get_portfolio', arguments: {} } }); expect([refused.status, refused.text]).toEqual([403, JSON.stringify({ ok: false, code: 'MCP_INSUFFICIENT_SCOPE' })]);
  });
  it('shrinks with the list at the next request, also for who had more', async () => {
    const wide = await connect(), narrow = env([{ ...LISTED[0], scopes: ['flofi.strategy'] }]), call = { ...LIST, method: 'tools/call', params: { name: 'get_account', arguments: {} } };
    expect((await session({ env: env(), token: wide.access_token, state: state() }).post(call)).status).toBe(200); expect((await session({ env: narrow, token: wide.access_token, state: state() }).post(call)).status).toBe(403);
  });
  it('is no signature: no tool of it takes a key, a seed phrase or a transaction, or says that something was done', async () => {
    const got = await connect(), tools = ((await session({ env: env(), token: got.access_token, state: state() }).request('tools/list')).result as { tools: { name: string; inputSchema: unknown }[] }).tools;
    expect(tools.map(tool => tool.name).filter(name => /sign|send|submit|execute|broadcast|withdraw_funds/.test(name))).toEqual([]); expect(JSON.stringify(tools.map(tool => tool.inputSchema))).not.toMatch(/"(?:privateKey|secretKey|mnemonic|seedPhrase|calldata|rawTransaction)"/i);
  });
});
describe('one person and another', () => {
  it('have connections of their own: neither reads or ends the other’s', async () => {
    const [ana, beto] = [await connect(), await connect()];
    const accounts = (await t.db.query(`SELECT DISTINCT g.account_id, g.grant_id FROM mcp_oauth_grants g WHERE g.client_id = $1 AND g.status = 'ACTIVE' ORDER BY g.grant_id`, [KUKA])).rows as { account_id: string; grant_id: string }[], live = await Promise.all(accounts.map(row => store().connections(row.account_id, new Date())));
    for (const [i, row] of accounts.entries()) { expect(live[i]!.every(app => app.clientName === 'Kuka bot')).toBe(true); const other = accounts.find(item => item.account_id !== row.account_id)!; expect(await store().disconnect(row.account_id, other.grant_id, new Date())).toBe(false); }
    expect([await status(ana.access_token), await status(beto.access_token)]).toEqual([200, 200]);
  });
  it('a refresh token is of its client alone, and used twice ends its family', async () => {
    const got = await connect(), person = browser(), renew = (values: object = {}) => person.token({ grant_type: 'refresh_token', refresh_token: got.refresh_token, client_id: KUKA, ...values });
    expect(await (await renew({ client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata' })).json()).toEqual({ error: 'invalid_grant' });
    const next = await (await renew()).json() as { access_token: string }; expect(await status(next.access_token)).toBe(200);
    const later = browser(env(), () => new Date(Date.now() + 60_000)); expect(await (await later.token({ grant_type: 'refresh_token', refresh_token: got.refresh_token, client_id: KUKA })).json()).toEqual({ error: 'invalid_grant' }); expect(await status(next.access_token)).toBe(401);
  });
});
describe('its end', () => {
  it('by its person, in FloFi: the tokens stop at once and nothing else of theirs does', async () => {
    const got = await connect(), other = await connect(), account = String((await t.db.query('SELECT g.account_id FROM mcp_oauth_grants g ORDER BY g.created_at DESC OFFSET 1 LIMIT 1')).rows[0]!.account_id), [app] = await store().connections(account, new Date());
    expect(app).toMatchObject({ clientId: KUKA, clientName: 'Kuka bot', scopes: ALL.split(' ') }); expect(await store().disconnect(account, app!.grantId, new Date())).toBe(true); expect(await store().disconnect(account, app!.grantId, new Date())).toBe(false);
    expect([await status(got.access_token), await status(other.access_token)]).toEqual([401, 200]); expect(await (await browser().token({ grant_type: 'refresh_token', refresh_token: got.refresh_token, client_id: KUKA })).json()).toEqual({ error: 'invalid_grant' }); expect(await store().connections(account, new Date())).toEqual([]);
  });
  it('by its operator: taken off the list it stops for everybody, and cannot renew', async () => {
    const got = await connect(); expect(await status(got.access_token, env([]))).toBe(401); const renewed = await browser(env([])).token({ grant_type: 'refresh_token', refresh_token: got.refresh_token, client_id: KUKA }); expect([renewed.status, await renewed.json()]).toEqual([401, { error: 'invalid_client' }]);
  });
  it('by time: fifteen minutes for a token, thirty days for the consent', async () => {
    const got = await connect(), after = (seconds: number) => () => new Date(Date.now() + seconds * 1_000); expect(await status(got.access_token, env(), after(901))).toBe(401);
    expect(await (await browser(env(), after(REFRESH_FAMILY_SECONDS + 60)).token({ grant_type: 'refresh_token', refresh_token: got.refresh_token, client_id: KUKA })).json()).toEqual({ error: 'invalid_grant' });
  });
});

describe('the published example', () => {
  const ROUTES: Readonly<Record<string, OAuthRoute>> = { '/oauth/authorize': 'authorize', '/oauth/token': 'token', '/oauth/revoke': 'revoke', '/.well-known/oauth-authorization-server': 'authorization-server', '/.well-known/oauth-protected-resource/api/mcp': 'protected-resource' };
  let server: Server, origin: string, home: string, served: ReturnType<typeof env>;
  async function serve(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk as Buffer);
    const url = new URL(request.url!, origin), headers = new Headers(Object.entries(request.headers).flatMap(([name, value]) => typeof value === 'string' ? [[name, value] as [string, string]] : [])), asked = new Request(url, { method: request.method!, headers, ...chunks.length ? { body: Buffer.concat(chunks) } : {} });
    const route = ROUTES[url.pathname], answer = route ? await handleOAuthRequest(route, asked, { env: served, store: store() }) : url.pathname === '/api/mcp' ? await handleMcpRequest(asked, { env: served, state: state() }) : new Response(null, { status: 404 });
    response.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
  }
  beforeAll(async () => {
    server = createServer((request, response) => { void serve(request, response).catch(() => response.writeHead(500).end()); }); await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; served = env(LISTED, { FLOFI_PUBLIC_ORIGIN: origin }); home = await mkdtemp(join(tmpdir(), 'flofi-bot-'));
  });
  afterAll(async () => { server?.close(); if (home) await rm(home, { recursive: true, force: true }); });
  const BOT = fileURLToPath(new URL('../../../../../docs/developer/examples/flofi-bot.mjs', import.meta.url));
  /** The example as its owner runs it. `seen`: hears what it prints while it runs. */
  const bot = (args: readonly string[], seen: (printed: string) => void = () => undefined) => new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [BOT, ...args], { env: { PATH: process.env.PATH ?? '', HOME: home, FLOFI_ORIGIN: origin, FLOFI_CLIENT_ID: KUKA, FLOFI_TOKEN_FILE: join(home, 'tokens.json'), FLOFI_NO_BROWSER: '1' } as unknown as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = '';
    child.stdout.on('data', chunk => { out += String(chunk); seen(out); }); child.stderr.on('data', chunk => { err += String(chunk); }); child.on('error', reject); child.on('close', code => resolve({ code, out, err }));
  });
  /** What the person does in the browser: opens the address, decides, and is sent back to the bot. */
  const answering = (decision: 'approve' | 'deny', change: (back: URL) => URL = back => back) => { let done = false; return (printed: string) => {
    const address = /^(http:\S+\/oauth\/authorize\?\S+)$/m.exec(printed)?.[1]; if (!address || done) return; done = true;
    const person = oauthClient({ env: served, store: store() });
    void (async () => { const page = await person.authorize(Object.fromEntries(new URL(address).searchParams)), back = await person.decide({ ...consentForm(await page.text()), decision }); await fetch(change(new URL(back.headers.get('location')!))); })();
  }; };
  it('connects, asks, proposes and ends, with nothing secret in what it prints', { timeout: 60_000 }, async () => {
    expect((await bot(['call', 'get_account'])).err).toContain('Not connected');
    const login = await bot(['login'], answering('approve')); expect([login.code, login.err]).toEqual([0, '']); const file = join(home, 'tokens.json'), saved = JSON.parse(await readFile(file, 'utf8')) as { access: string; refresh: string }; expect((await stat(file)).mode & 0o777).toBe(0o600); expect(login.out).not.toContain(saved.access); expect(login.out).not.toContain(saved.refresh);
    const tools = await bot(['tools']); for (const name of ['discover_yield_markets', 'get_portfolio', 'compose_strategy', 'simulate_strategy', 'request_user_approval', 'draft_guardian', 'get_approval_status']) expect(tools.out).toContain(`${name}:`);
    const answer = async (name: string, args: object) => { const run = await bot(['call', name, JSON.stringify(args)]); expect(run.err).toBe(''); return JSON.parse(run.out) as Record<string, unknown>; };
    expect(await answer('compose_strategy', { strategy: { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '10', slippageBps: 50 } })).toMatchObject({ ok: true, fundsClass: 'REAL_FUNDS' });
    // The person's own positions wait for the person's own link, and are not guessed before it.
    expect((await answer('get_portfolio', {})).ok).toBe(false);
    const guardian = await answer('draft_guardian', { type: 'REWARDS', networks: ['solana'], protocols: ['Meteora DLMM'], mode: 'PREPARE', checkEveryMinutes: 1440, conditions: [{ metric: 'FEES_USD', comparison: 'GTE', threshold: '2' }], prepare: { step: 'COLLECT_BRIDGE' } });
    expect(guardian).toMatchObject({ ok: true }); expect(JSON.stringify(guardian)).toContain(`${origin}/app/agents#`); expect(guardian).toMatchObject({ created: false, prepares: 'COLLECT_BRIDGE', ownerSteps: expect.stringContaining('FloFi never signs for you') });
    // A token that ran out is renewed without its person.
    await t.db.query(`UPDATE mcp_oauth_tokens SET expires_at = now() - interval '1 second' WHERE kind = 'ACCESS'`); expect((await answer('get_account', {})).ok).toBe(true); expect((JSON.parse(await readFile(file, 'utf8')) as { access: string }).access).not.toBe(saved.access);
    // A second login ends the connection it replaces.
    expect((await bot(['login'], answering('approve'))).code).toBe(0); const renewed = JSON.parse(await readFile(file, 'utf8')) as { access: string }; expect([await status(saved.access, served), await status(renewed.access, served)]).toEqual([401, 200]);
    expect((await bot(['logout'])).out).toContain('Disconnected.'); expect(await status(renewed.access, served)).toBe(401); const again = await bot(['logout']); expect([again.code, again.out]).toEqual([1, '']); expect(again.err).toContain('Nothing was ended'); expect((await bot(['tools'])).err).toContain('Not connected'); expect(await status(saved.access, served)).toBe(401);
  });
  it('believes no answer that is not FloFi’s to its own question', { timeout: 60_000 }, async () => {
    const with_ = (name: string, value: string) => (back: URL) => { back.searchParams.set(name, value); return back; };
    for (const change of [with_('state', 'x'.repeat(43)), with_('iss', 'https://evil.example')]) { const run = await bot(['login'], answering('approve', change)); expect([run.code, run.err]).toEqual([1, expect.stringContaining('not to this request')]); }
    const denied = await bot(['login'], answering('deny')); expect([denied.code, denied.err]).toEqual([1, expect.stringContaining('You did not allow it')]);
  });
  it('stops, and says so, when its person ended the connection in FloFi', { timeout: 60_000 }, async () => {
    await bot(['login'], answering('approve')); const row = (await t.db.query('SELECT account_id, grant_id FROM mcp_oauth_grants ORDER BY created_at DESC LIMIT 1')).rows[0]!; await store().disconnect(String(row.account_id), String(row.grant_id), new Date());
    const run = await bot(['call', 'get_account']); expect([run.code, run.err]).toEqual([1, expect.stringContaining('was ended or expired')]);
  });
});

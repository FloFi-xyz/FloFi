#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A bot that uses FloFi over MCP with its owner's consent. One file, Node 22 or later, no dependency. How to connect it: docs/developer/EXTERNAL-BOTS.md.
 *
 *   node flofi-bot.mjs login                     opens FloFi in the browser; you allow the connection there
 *   node flofi-bot.mjs tools                     what the connection may use
 *   node flofi-bot.mjs call <tool> '<json>'      one tool, its answer as JSON
 *   node flofi-bot.mjs demo                      markets, your positions, a simulation, an automation and an approval link
 *   node flofi-bot.mjs logout                    ends the connection
 *
 * It holds no private key, no seed phrase and no calldata, and FloFi accepts none from it. What it proposes is a link: you open it, review it and sign in FloFi.
 *
 *   FLOFI_ORIGIN      default https://flofi.xyz
 *   FLOFI_CLIENT_ID   the id FloFi gave this bot, for example flofi_ext_kuka-bot
 *   FLOFI_SCOPES      default "flofi.strategy flofi.approval flofi.runs"
 *   FLOFI_TOKEN_FILE  default ~/.flofi-bot.json (readable by you alone)
 *   FLOFI_NO_BROWSER  1: only prints the address to open
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const env = process.env, origin = new URL(env.FLOFI_ORIGIN ?? 'https://flofi.xyz').origin, resource = `${origin}/api/mcp`, clientId = env.FLOFI_CLIENT_ID ?? '';
const scope = env.FLOFI_SCOPES ?? 'flofi.strategy flofi.approval flofi.runs', file = env.FLOFI_TOKEN_FILE ?? join(homedir(), '.flofi-bot.json');
const stop = message => { console.error(message); process.exit(1); };
const random = () => randomBytes(32).toString('base64url');

// ── The tokens: they let this bot read and propose, never sign. Kept in a file only you can read, and never printed. ─────────────────────
const stored = async () => { try { const saved = JSON.parse(await readFile(file, 'utf8')); return saved.resource === resource && saved.clientId === clientId ? saved : null; } catch { return null; } };
async function keep(tokens) {
  const saved = { resource, clientId, access: tokens.access_token, refresh: tokens.refresh_token, expiresAt: Date.now() + tokens.expires_in * 1000 };
  // Written beside it and then put in its place: a refresh token is used once, so losing the new one would mean to log in again.
  // The mode only counts for a file that is new.
  await rm(`${file}.new`, { force: true }); await writeFile(`${file}.new`, JSON.stringify(saved), { mode: 0o600, flag: 'wx' }); await rename(`${file}.new`, file);
  return saved;
}
async function post(path, fields) {
  const response = await fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields), redirect: 'error' });
  const text = await response.text(), body = text ? JSON.parse(text) : {};
  if (!response.ok) throw Object.assign(new Error(body.error ?? `HTTP ${response.status}`), { code: body.error });
  return body;
}
async function login() {
  const before = await stored();
  const verifier = random(), state = random(), found = await (await fetch(`${origin}/.well-known/oauth-authorization-server`, { redirect: 'error' })).json();
  if (found.issuer !== origin || new URL(found.authorization_endpoint).origin !== origin) stop('This address is not the FloFi you meant.');
  let settle; const answered = new Promise(resolve => { settle = resolve; });
  // Only this computer can reach it, and it takes one answer.
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method !== 'GET' || url.pathname !== '/callback') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end(url.searchParams.get('code') ? 'Connected. You can close this page.' : 'Not connected.');
    settle(url.searchParams);
  });
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const redirectUri = `http://127.0.0.1:${server.address().port}/callback`, address = new URL(found.authorization_endpoint);
  address.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope, state, resource, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  console.log(`Open this address and allow the connection:\n${address.href}`);
  if (env.FLOFI_NO_BROWSER !== '1') { const [open, ...args] = process.platform === 'darwin' ? ['open'] : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler'] : ['xdg-open']; spawn(open, [...args, address.href], { stdio: 'ignore', detached: true }).on('error', () => undefined).unref(); }
  const late = setTimeout(() => settle(null), 10 * 60_000), answer = await answered; clearTimeout(late); server.close();
  if (!answer) stop('Nobody answered in ten minutes. Run login again.');
  const same = Buffer.from(answer.get('state') ?? ''), mine = Buffer.from(state);
  // The answer has to be to this very question, and from this very FloFi (RFC 9207).
  if (same.length !== mine.length || !timingSafeEqual(same, mine) || answer.get('iss') !== origin) stop('That answer is not to this request. Nothing was connected.');
  if (!answer.get('code')) stop(answer.get('error') === 'access_denied' ? 'You did not allow it. Nothing was connected.' : `Not connected: ${answer.get('error')}`);
  await keep(await post('/oauth/token', { grant_type: 'authorization_code', client_id: clientId, code: answer.get('code'), redirect_uri: redirectUri, code_verifier: verifier, resource }));
  // The connection this one replaces is ended, not left behind.
  if (before) await post('/oauth/revoke', { client_id: clientId, token: before.refresh }).catch(() => undefined);
  console.log('Connected. To let it read your balances and positions, link your wallet on ' + `${origin}/connections, in the same browser.`);
}
/** An access token lives 15 minutes. It is renewed here, once, before it is needed. */
async function access(again = false) {
  const saved = await stored() ?? stop('Not connected. Run: node flofi-bot.mjs login');
  if (!again && saved.expiresAt - Date.now() > 30_000) return saved.access;
  try { return (await keep(await post('/oauth/token', { grant_type: 'refresh_token', client_id: clientId, refresh_token: saved.refresh, resource }))).access; }
  catch (error) { if (!['invalid_grant', 'invalid_client'].includes(error.code)) throw error; await rm(file, { force: true }); return stop('This connection was ended or expired. Run: node flofi-bot.mjs login'); }
}

// ── MCP over HTTP: one JSON-RPC message for each request, and nothing to keep open. ──────────────────────────────────────────────────────
let id = 0;
async function rpc(method, params = {}, again = false) {
  const response = await fetch(resource, { method: 'POST', redirect: 'error', body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    headers: { authorization: `Bearer ${await access(again)}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' } });
  if (response.status === 401 && !again) return rpc(method, params, true);
  const text = await response.text(), json = response.headers.get('content-type')?.startsWith('text/event-stream') ? text.split('\n').find(line => line.startsWith('data: '))?.slice(6) : text;
  const message = JSON.parse(json || '{}');
  // 403: this connection was not given what the tool needs. 429: wait.
  if (!response.ok || message.error) throw new Error(message.code ?? message.error?.message ?? `HTTP ${response.status}`);
  return message.result;
}
/** One tool. An answer with `ok: false` is an answer: its `code` says why. */
export async function call(name, args = {}) { const result = await rpc('tools/call', { name, arguments: args }); return result.structuredContent ?? JSON.parse(result.content[0].text); }

async function demo() {
  const show = (title, value) => console.log(`\n# ${title}\n${JSON.stringify(value, null, 2).slice(0, 2_500)}`);
  show('Markets', await call('discover_yield_markets', { network: 'solana', asset: 'USDC', limit: 3 }));
  show('What I may read of you', await call('get_account'));
  show('Your positions', await call('get_portfolio', { positions: true }));
  // USDC for SOL, then a Meteora position: composed and checked by FloFi's engine, and signed by nobody here.
  const strategy = { version: 1, action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '10', slippageBps: 50 }, composed = await call('compose_strategy', { strategy });
  show('A strategy', composed);
  if (composed.ok) { show('Its simulation', await call('simulate_strategy', { strategy, workflowHash: composed.workflowHash })); show('A link for you to review and sign', await call('request_user_approval', { strategy, workflowHash: composed.workflowHash })); }
  // Looks once a day; tells you when 2 dollars of fees are waiting, and then prepares the collection and the bridge.
  show('An automation for you to confirm', await call('draft_guardian', { type: 'REWARDS', networks: ['solana'], protocols: ['Meteora DLMM'], mode: 'PREPARE', checkEveryMinutes: 1440, conditions: [{ metric: 'FEES_USD', comparison: 'GTE', threshold: '2' }], prepare: { step: 'COLLECT_BRIDGE' } }));
}

const [command, ...rest] = process.argv.slice(2);
if (!clientId) stop('Set FLOFI_CLIENT_ID to the id FloFi gave this bot.');
if (command === 'login') await login();
else if (command === 'tools') for (const tool of (await rpc('tools/list')).tools) console.log(`${tool.name}: ${(tool.description ?? '').slice(0, 100)}`);
else if (command === 'call' && rest[0]) console.log(JSON.stringify(await call(rest[0], JSON.parse(rest[1] ?? '{}')), null, 2));
else if (command === 'demo') await demo();
else if (command === 'logout') {
  const saved = await stored();
  if (!saved) stop(`${file} holds no connection of ${clientId} with ${origin}. Nothing was ended. You can also end one at ${origin}/connections.`);
  await post('/oauth/revoke', { client_id: clientId, token: saved.refresh }); await rm(file, { force: true }); console.log('Disconnected.');
}
else stop('Use: login, tools, call <tool> <json>, demo or logout.');

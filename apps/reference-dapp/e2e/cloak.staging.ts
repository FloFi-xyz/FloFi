// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-010 P10: the staging Preview variant in a browser, with the pinned Cloak SDK doing the real work (account derivation, note
 * index recovery, tree verification, preparation). MOCKED LOOPBACK ONLY: the Cloak note index and FloFi's Solana RPC path are answered by
 * fixtures built with the SDK's own encoders, every other origin is aborted, and the wallet is a disposable in-memory key that signs only
 * the Cloak account message. Any transaction request fails the suite: nothing is proved, signed, relayed or sent. Fixture evidence only.
 */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import * as sdk from '@cloak.dev/sdk';
import { answeredProductTour, browserWallet, signInMethod, E2E_APP_ORIGIN, E2E_CLOAK_PORT, E2E_CLOAK_ORIGIN as ORIGIN } from './app-origin';
import { chooseWallet } from './fixtures';

const MANAGED_ORIGIN = process.env.VERCEL_ENV === 'production' ? `https://127.0.0.1:${E2E_CLOAK_PORT}` : E2E_APP_ORIGIN;
// BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): these accounts are new; the first-access tour has its own test (auth-wallets.spec.ts).
test.beforeEach(async ({ context }) => { await answeredProductTour(context); });
async function managedDriver(page: Page, origin = E2E_APP_ORIGIN) {
  let prompts = 0;
  const ctx = page.context();
  await ctx.route(origin + '/__privy-e2e/**', async route => {
    const path = new URL(route.request().url()).pathname.slice('/__privy-e2e/'.length);
    if (path.startsWith('sign/')) prompts++;
    if (path === 'sign/solana' || path.startsWith('sign/evm')) throw new Error('TRANSACTION_FORBIDDEN');
    const response = await fetch('http://127.0.0.1:8581/client/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData() ?? '{}' });
    await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  await ctx.addInitScript({ path: fileURLToPath(new URL('./privy-emulator-client.js', import.meta.url)) });
  return () => prompts;
}

/** Wallet prompts for Cloak's viewing-key registration message in the current test (each one declined by the fixture wallet). */
let relayPrompts = 0;
async function login(page: Page, wallet: ReturnType<typeof createMockedSolanaWallet>, decline = 0) {
  const identity = { wallet: { address: wallet.owner, chain: 'solana' } };
  const ctx = page.context();
  if (process.env.CLOAK_E2E_DEBUG) {
    page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') console.info('[console]', message.text().slice(0, 400)); });
    page.on('requestfailed', request => console.info('[failed]', request.method(), request.url().slice(0, 160), request.failure()?.errorText));
    page.on('response', response => { if (response.status() >= 400) console.info('[status]', response.status(), response.url().slice(0, 160)); });
  }
  // Two origins for the one loopback server, because two safety checks point in opposite directions: FloFi accepts its Privy stand-in on a
  // loopback host only, and the pinned Cloak SDK refuses a Solana RPC on a loopback host (playwright.cloak.config.ts). So the person signs in
  // under the loopback name, and the test delivers that one sign-in call to the same server under the journeys' name instead: FloFi's own
  // sign-in action opens the session, bound to that host as every FloFi session is (a sign-in is single use, so the browser's own copy is
  // not sent as well). No product check is relaxed.
  await ctx.route('**/*', route => [ORIGIN, E2E_APP_ORIGIN].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort('blockedbyclient'));
  await ctx.routeWebSocket('**', socket => { void socket.close(); });
  const session: { name: string; value: string }[] = [];
  let signedIn = () => {};
  const opened = new Promise<void>(resolve => { signedIn = resolve; });
  await ctx.route(E2E_APP_ORIGIN + '/login', async route => {
    const request = route.request(), body = request.postDataBuffer();
    if (request.method() === 'POST' && request.headers()['next-action'] && body) {
      const { cookie: _cookie, 'content-length': _length, ...headers } = request.headers();
      void _cookie; void _length;
      const issued = await new Promise<string[]>((resolve, reject) => {
        const issuer = process.env.VERCEL_ENV === 'production' ? 'https://flofi.xyz' : ORIGIN;
        const replay = httpRequest(E2E_APP_ORIGIN + '/login', { method: 'POST', headers: { ...headers, host: new URL(issuer).host, 'x-forwarded-proto': 'https', origin: issuer, referer: issuer + '/login' } },
          response => { response.resume(); response.on('end', () => resolve(response.headers['set-cookie'] ?? [])); });
        replay.on('error', reject);
        replay.end(body);
      });
      for (const line of issued) {
        const pair = line.split(';')[0]!, at = pair.indexOf('=');
        session.push({ name: pair.slice(0, at), value: pair.slice(at + 1) });
      }
      signedIn();
      return route.abort('aborted');
    }
    await route.continue();
  });
  await managedDriver(page);
  let prompts = 0, transactions = 0;
  relayPrompts = 0;
  await page.exposeFunction('signFixture', (message: number[]) => {
    const text = new TextDecoder().decode(Uint8Array.from(message));
    // P10: Cloak's viewing-key registration reaches the wallet as a message; the person declines it here (nothing is ever signed for it).
    if (text.startsWith('CLOAK_VIEWING_KEY_REGISTER\n')) { relayPrompts++; throw Error('User rejected the request'); }
    if (text !== sdk.CLOAK_ACCOUNT_MESSAGE) throw Error('UNEXPECTED_MESSAGE');
    prompts++;
    if (prompts === decline) throw Error('User rejected the request');
    return Array.from(wallet.signMessage(Uint8Array.from(message)));
  });
  await page.exposeFunction('rejectTransaction', () => { transactions++; throw Error('TRANSACTION_FORBIDDEN'); });
  await page.addInitScript(identity => {
    Object.assign(window, { __FLOFI_PRIVY_E2E_IDENTITY__: identity });
    localStorage.setItem('flofi.language', 'EN');
    const api = window as unknown as { signFixture: (message: number[]) => Promise<number[]>; rejectTransaction: () => never };
    const chains = ['solana:mainnet'], accounts = [{ address: identity.wallet.address, publicKey: new Uint8Array(32), chains, features: ['solana:signTransaction','solana:signMessage'] }];
    const changes = new Set<(event: { accounts: typeof accounts }) => void>();
    const provider = { name: 'Phantom', version: '1.0.0', icon: 'data:image/svg+xml;base64,PHN2Zy8+', chains, accounts, features: {
      'standard:connect': { version: '1.0.0', connect: async () => ({ accounts }) },
      'standard:events': { version: '1.0.0', on(_: string, cb: (event: { accounts: typeof accounts }) => void) { changes.add(cb); return () => changes.delete(cb); } },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy',0], signTransaction: api.rejectTransaction },
      'solana:signMessage': { version: '1.0.0', async signMessage({ message }: { message: Uint8Array }) {
        return [{ signedMessage: message, signature: Uint8Array.from(await api.signFixture(Array.from(message))) }];
      } },
    } };
    Object.assign(window, { disconnectFixture: () => { for (const cb of changes) cb({ accounts: [] }); } });
    const register = (api: { register: (wallet: unknown) => void }) => api.register(provider);
    window.addEventListener('wallet-standard:app-ready', event => register((event as CustomEvent).detail));
    window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }));
  }, identity);
  const started = Date.now();
  await page.goto(E2E_APP_ORIGIN + '/login');
  await browserWallet(page).waitFor();
  const ready = Date.now();
  await browserWallet(page).click();
  await opened;
  console.info('Login fixture ms', { initialize: ready - started, walletAndSession: Date.now() - ready });
  if (process.env.CLOAK_E2E_DEBUG) console.info('[session]', session.map(cookie => [cookie.name, cookie.value.length, /^[\x21-\x7e]*$/.test(cookie.value)]));
  expect(session.some(cookie => cookie.value)).toBe(true);
  await ctx.addCookies(session.filter(cookie => cookie.value).map(cookie => ({ ...cookie, url: ORIGIN, httpOnly: true, secure: true, sameSite: 'Lax' as const })));
  return () => ({ prompts, transactions });
}
/** A document loaded at one of the paths whose policy allows the private reads, with the fixture wallet connected through the product's selector. */
async function open(page: Page, path: '/app' | '/app/dashboard' | '/app/automations') {
  await page.goto(path);
  await page.getByRole('button', { name: 'Connect Wallet', exact: true }).click();
  await chooseWallet(page, 'Phantom', 'Solana');
}
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const TREE_BYTES = 40 + (32 + 1 + 100) * 32 + 8, ROOT_OFFSET = 40 + 32 * 32, HISTORY_OFFSET = ROOT_OFFSET + 32;
const be32 = (value: bigint) => Uint8Array.from(Buffer.from(value.toString(16).padStart(64, '0'), 'hex'));


async function keys(signature = crypto.getRandomValues(new Uint8Array(64))) {
  const owner = await sdk.deriveUtxoKeypairFromSpendKey(sdk.spendKeyFromSignature('solana', signature));
  return { owner, nk: sdk.getNkFromUtxoPrivateKey(owner.privateKey) };
}
/** A shield (deposit) transaction item exactly as the relay's Note Index v1 lists it. */
async function depositItem(account: Awaited<ReturnType<typeof keys>>, amount: bigint, leaf: number, mint: sdk.Address = sdk.NATIVE_SOL_MINT) {
  const { utxo, noteSalt } = await sdk.createRecoverableDepositUtxo({ amount, viewingKeyNk: account.nk, ownerUtxoKeypair: account.owner, mintAddress: mint });
  const commitment = await sdk.computeUtxoCommitment(utxo);
  const note = await sdk.encryptCompactChainNote(1_766_000_000n, account.nk, commitment.toString(16).padStart(64, '0'), noteSalt);
  const item: sdk.NoteIndexTxItem = { kind: 1, mint: sdk.addressBytes(mint), slot: 480_000_000n + BigInt(leaf), blockPos: 0, ixTag: 0, publicAmount: amount,
    nullifier0: new Uint8Array(32), nullifier1: new Uint8Array(32), comm0: be32(commitment), leaf0: BigInt(leaf), comm1: new Uint8Array(32),
    leaf1: sdk.NOTE_INDEX_NO_LEAF, noteSource: 1, note, signature: new Uint8Array(64).fill(leaf + 1) };
  return { item, commitment };
}
/** A tree account the chain would hold after `leaves`: frontier node of the last leaf's set bits, root and root history. */
async function treeAccount(leaves: readonly bigint[]) {
  const data = new Uint8Array(TREE_BYTES), view = new DataView(data.buffer);
  view.setBigUint64(32, BigInt(leaves.length), true);
  if (leaves.length) {
    const last = leaves.length - 1;
    for (let level = 0; level < 32; level++) {
      if (Math.floor(last / 2 ** level) % 2 !== 1) continue;
      const start = (Math.floor(last / 2 ** level) - 1) * 2 ** level;
      data.set(be32((await sdk.buildMerkleTree(leaves.slice(start, start + 2 ** level), level)).root()), 40 + level * 32);
    }
    const root = be32((await sdk.buildMerkleTree([...leaves], 32)).root());
    data.set(root, ROOT_OFFSET);
    data.set(root, HISTORY_OFFSET);
  }
  return Buffer.from(data).toString('base64');
}

async function fixtures(page: Page, wallet: ReturnType<typeof createMockedSolanaWallet>) {
  const ours = await keys(Uint8Array.from(wallet.signMessage(new TextEncoder().encode(sdk.CLOAK_ACCOUNT_MESSAGE))));
  const other = await keys();
  const recipient = sdk.encodeCloakAddress({ version: 2, utxoPubkey: other.owner.publicKey, viewingPubkey: sdk.deriveViewingKeyFromNk(other.nk).publicKey });
  const a = await depositItem(other, 50_000_000n, 0), b = await depositItem(ours, 125_000_000n, 1);
  const c = await depositItem(ours, 25_000_000n, 2), second = await keys();
  // BUILD-FLOFI-SOLANA-PRIVACY-001: 120.5 BRS in Nora's BRS pool, leaf 0 of its own tree (the index lists every pool's items in one stream).
  const brsMint = sdk.toAddress('BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo'), brs = await depositItem(ours, 120_500_000n, 0, brsMint);
  const brsTree = String((await sdk.getShieldPoolPDAs(sdk.CLOAK_PROGRAM_ID, brsMint)).merkleTree), brsLeaves: bigint[] = [];
  const solTree = String((await sdk.getShieldPoolPDAs(sdk.CLOAK_PROGRAM_ID, sdk.NATIVE_SOL_MINT)).merkleTree);
  const secondRecipient = sdk.encodeCloakAddress({ version: 2, utxoPubkey: second.owner.publicKey, viewingPubkey: sdk.deriveViewingKeyFromNk(second.nk).publicKey });
  const items = [a.item], leaves = [a.commitment];
  // `fail`: Solana answers 403. `wall`: a sign-in wall in front of FloFi answers every cookie-free read itself (a protected Preview).
  // `lamports`: the connected wallet's public SOL, changed by a test to stand for funding from outside FloFi.
  const state = { mode: 'ok' as 'ok' | 'fail' | 'wall', reads: { pass: 0, linked: 0 }, recipient, secondRecipient, lamports: 1_000_000_000,
    fund() { items.push(b.item, c.item); leaves.push(b.commitment, c.commitment); },
    fundBrs() { items.push({ ...brs.item, slot: 480_000_100n, signature: new Uint8Array(64).fill(101) }); brsLeaves.push(brs.commitment); } };
  const ctx = page.context();
  await ctx.route(sdk.CLOAK_PRODUCTION_RELAY_URL + '/note-index/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'access-control-allow-origin': ORIGIN };
    if (path === '/note-index/v1/head') return route.fulfill({ headers, json: { format: 1, page_size: sdk.NOTE_INDEX_PAGE_SIZE, epoch: '1',
      watermark: items.length, complete_pages: 0, chain_tip: '00'.repeat(32) } });
    if (path === '/note-index/v1/e/1/pages/0') return route.fulfill({ headers, body: Buffer.from(sdk.encodeNoteIndexPage({ epoch: 1n, page: 0n,
      firstSeq: 0n, complete: false, prevChain: new Uint8Array(32), items })) });
    return route.abort();
  });
  await ctx.route(ORIGIN + '/api/privacy/solana-rpc', async route => {
    const { id, method, params } = route.request().postDataJSON();
    const context = { slot: 483_000_000 };
    const reply = (result: unknown) => route.fulfill({ json: { id, jsonrpc: '2.0', result } });
    if (method === 'flofiReadPass') return reply('x'.repeat(43));
    const headers = await route.request().allHeaders(), linked = /^[\w-]{32}$/.test(headers['x-flofi-linked-read'] ?? '');
    // The route's contract: a read carries the shared pass and no session, or the person's explicit linked-read choice with the session.
    expect(linked ? !headers['x-flofi-read-pass'] && !!headers.cookie : headers['x-flofi-read-pass'] === 'x'.repeat(43) && !headers.cookie).toBe(true);
    if (state.mode === 'wall' && !linked) return route.fulfill({ status: 401, json: { error: { message: 'Protected deployment', code: '401' } } });
    state.reads[linked ? 'linked' : 'pass']++;
    if (state.mode === 'fail') return route.fulfill({ status: 403, json: { id, jsonrpc: '2.0', error: { code: 403, message: 'Access forbidden' } } });
    if (method === 'getGenesisHash') return reply(GENESIS);
    if (method === 'getSlot') return reply(context.slot);
    if (method === 'getTokenAccountsByOwner') return reply({ context, value: [] });
    if (method === 'getBalance') return reply({ context, value: state.lamports });
    if (method === 'getMinimumBalanceForRentExemption') return reply((128 + params[0]) * 2_575);
    const account = (data: string) => ({ data: [data,'base64'], executable: false, lamports: 1, owner: sdk.CLOAK_PROGRAM_ID, rentEpoch: 0, space: Buffer.from(data, 'base64').length });
    if (method === 'getAccountInfo') {
      const pool = Buffer.alloc(27);
      pool[0] = 1;
      pool.writeBigUInt64LE(5_000_000n, 2);
      pool.writeBigUInt64LE(100n, 18);
      return reply({ context, value: account(pool.toString('base64')) });
    }
    if (method === 'getMultipleAccounts' && params[1].dataSlice) return reply({ context, value: params[0].map((_: string, i: number) =>
      i === 0 ? { ...account(''), executable: true, owner: 'BPFLoaderUpgradeab1e11111111111111111111111' } : account('')) });
    // Every tree asked for, by its own address: SOL's and BRS's leaves, the other pools empty.
    if (method === 'getMultipleAccounts') return reply({ context, value: (await Promise.all((params[0] as string[]).map(tree =>
      treeAccount(tree === solTree ? leaves : tree === brsTree ? brsLeaves : [])))).map(account) });
    return route.abort();
  });
  return state;
}
const scripts = (page: Page) => page.evaluate(() => performance.getEntriesByType('resource').filter(entry => entry.name.includes('/_next/static/') && entry.name.endsWith('.js'))
  .reduce((sum, entry) => sum + (entry as PerformanceResourceTiming).decodedBodySize, 0));
const privatePanel = (page: Page) => page.getByRole('region', { name: /Private balance · Cloak/ });

async function selectSol(page: Page, form: Locator, privateFunds: boolean) {
  await form.getByRole('button', { name: 'Asset', exact: true }).click();
  const sol = page.getByRole('dialog', { name: 'Asset', exact: true }).locator('[data-picker-row]').filter({ hasText: /SOL/ }).first();
  if (privateFunds) await expect(sol.locator('[data-picker-balance]')).toContainText('0.15');
  await sol.click();
}

test('Portfolio: public and private balances, recovery without new signatures, the private overview, handoff reviews and schedules', async ({ page }) => {
  const wallet = createMockedSolanaWallet();
  const stats = await login(page, wallet);
  const state = await fixtures(page, wallet);
  state.mode = 'fail';
  await open(page, '/app/dashboard');
  // The public Portfolio is what opens, unchanged; the private balance is a choice beside it and loads nothing until chosen.
  const choice = page.getByRole('group', { name: 'Balances' });
  await expect(choice.getByRole('button', { name: 'Public balance', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: 'Assets', exact: true })).toBeVisible();
  await expect(privatePanel(page)).toHaveCount(0);
  const publicBytes = await scripts(page);
  const publicLoadMs = await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.duration);
  const panelStart = Date.now();
  await choice.getByRole('button', { name: 'Private balance', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Assets', exact: true })).toHaveCount(0);
  const panel = privatePanel(page);
  await expect(panel.getByText(/Sign the same message twice/)).toBeVisible();
  const panelBytes = await scripts(page), panelOpenMs = Date.now() - panelStart;
  const unlockStart = Date.now();
  await panel.getByRole('button', { name: 'Unlock private account' }).click();
  // Solana unavailable: the account stays unlocked, nothing is shown as a balance, and Refresh retries without asking the wallet again.
  await expect(panel.getByText(/Solana could not be read/)).toBeVisible();
  await expect(panel.getByRole('table')).toHaveCount(0);
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
  const unlockBytes = await scripts(page), failedUnlockMs = Date.now() - unlockStart;
  state.mode = 'ok';
  await panel.getByRole('button', { name: 'Refresh' }).click();
  await expect(panel.getByRole('row', { name: /^SOL/ })).toContainText('0');
  await expect(panel.getByText(/No private funds available/)).toBeVisible();
  state.fund();
  const start = Date.now();
  await panel.getByRole('button', { name: 'Refresh' }).click();
  await expect(panel.getByRole('row', { name: /^SOL/ })).toContainText('0.15');
  const fundedRefreshMs = Date.now() - start;
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
  expect(state.reads.linked).toBe(0);
  const heapBytes = await page.evaluate(() => (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize);
  console.info('Cloak fixture measurements', { publicLoadMs, panelOpenMs, publicBytes, panelBytes, unlockBytes, failedUnlockMs, fundedRefreshMs, heapBytes });
  await page.screenshot({ path: test.info().outputPath('portfolio-private.png'), fullPage: true });

  // What Cloak hides and what FloFi and the chain still see is one click away, in words.
  await panel.getByText('What stays private', { exact: true }).click();
  await expect(panel.getByText(/Deposits, withdrawals and swaps are public on Solana/)).toBeVisible();
  await expect(panel.getByText(/could link activity to your account/)).toBeVisible();

  // BUILD-FLOFI-PRODUCT-EVOLUTION-001 (P09): an account and balance overview. The unlocked status, the actual receiving address with Copy and
  // a locally drawn QR; no operation composer, Review or authorization (those are the private Chat's and Canvas's).
  await expect(panel.locator('[data-private-status="unlocked"]')).toHaveText('Unlocked');
  const receive = panel.getByRole('group', { name: 'Private receiving address' });
  await expect(receive.getByText(/^cloak_/)).toBeVisible();
  await expect(receive.getByRole('button', { name: 'Copy address' })).toBeVisible();
  await receive.getByText('Show QR', { exact: true }).click();
  await expect(receive.getByRole('img', { name: 'Private address QR' })).toBeVisible();
  await expect(panel.getByRole('form', { name: 'Private operation' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Batch payments', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /Authorize in wallet|^Review$/ })).toHaveCount(0);
  await expect(panel.getByText(/To deposit, send, withdraw or swap, open Chat and choose Private mode/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('portfolio-private-overview-desktop.png'), fullPage: true });

  // Back to the public view and again to the private one: the same unlocked account, no new prompt.
  await choice.getByRole('button', { name: 'Public balance', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Assets', exact: true })).toBeVisible();
  await choice.getByRole('button', { name: 'Private balance', exact: true }).click();
  await expect(privatePanel(page).getByRole('row', { name: /^SOL/ })).toContainText('0.15');

  // Lock hides the balance and the receiving address.
  await privatePanel(page).getByRole('button', { name: 'Lock', exact: true }).click();
  await expect(privatePanel(page).getByRole('table')).toHaveCount(0);
  await expect(privatePanel(page).getByText(/^cloak_/)).toHaveCount(0);
  const warm = Date.now();
  await privatePanel(page).getByRole('button', { name: 'Unlock private account' }).click();
  await expect(privatePanel(page).getByRole('row', { name: /^SOL/ })).toContainText('0.15');
  console.info('Cloak fixture warm unlock to funded balance (ms)', Date.now() - warm);
  expect(stats()).toEqual({ prompts: 4, transactions: 0 });

  // A channel handoff (Telegram, MCP: BUILD-PRIVACY-004) still opens the card it was made for where its link lands. Review of each single
  // operation: verified figures, the privacy boundary in words, and no wallet prompt until Authorize.
  const handoff = async (kind: string) => {
    // A channel link opens a new document (a hash change alone is not a handoff).
    await page.goto('about:blank');
    await page.goto('/app/dashboard#cloak=' + Buffer.from(JSON.stringify({ kind })).toString('base64url'));
    const connect = page.getByRole('button', { name: 'Connect Wallet', exact: true }), unlock = privatePanel(page).getByRole('button', { name: 'Unlock private account' });
    await expect(connect.or(unlock)).toBeVisible();
    if (await connect.isVisible()) { await connect.click(); await chooseWallet(page, 'Phantom', 'Solana'); }
    await unlock.click();
    await expect(privatePanel(page).getByRole('row', { name: /^SOL/ })).toContainText('0.15');
    return privatePanel(page);
  };
  const handed = await handoff('withdraw');
  const form = handed.getByRole('form', { name: 'Private operation' });
  for (const [kind, boundary] of [['deposit', /public deposit/i], ['transfer', /not shown on chain/i], ['withdraw', /public withdrawal/i]] as const) {
    await form.getByRole('combobox', { name: 'Operation', exact: true }).selectOption(kind);
    await selectSol(page, form, kind !== 'deposit');
    await form.getByLabel(/Amount/).fill('0.01');
    if (kind === 'transfer') await form.getByLabel(/Private address/).fill(state.recipient);
    await form.getByRole('button', { name: 'Review', exact: true }).click();
    const review = handed.getByRole('region', { name: 'Review', exact: true });
    await expect(review.getByRole('button', { name: 'Authorize in wallet' })).toBeVisible();
    await expect(review).toContainText('0.01 SOL');
    await expect(review).toContainText(boundary);
    if (kind === 'deposit') await expect(review).toContainText('Network fees and rent (up to)');
    if (kind === 'withdraw') await expect(review).toContainText('0.005 SOL');
    if (kind === 'withdraw') await page.screenshot({ path: test.info().outputPath('review-withdraw.png'), fullPage: true });
    await review.getByRole('button', { name: 'Cancel' }).click();
  }
  // P07: the swap says what it sells and where SOL itself goes instead.
  await form.getByRole('combobox', { name: 'Operation', exact: true }).selectOption('swap');
  await expect(form.locator('[data-private-swap-scope]')).toHaveText(/To move SOL to your public balance, use Public withdrawal/);

  // A recurring private payment (schedule handoff): saved sealed, listed, rescheduled, paused and cancelled. Each run still needs its own review
  // and signature.
  const scheduling = await handoff('schedule');
  const scheduleForm = scheduling.getByRole('form', { name: 'Private operation' });
  await selectSol(page, scheduleForm, true);
  await scheduleForm.getByLabel(/Amount/).fill('0.01');
  await scheduleForm.getByLabel(/Private address/).fill(state.recipient);
  const schedule = scheduling.locator('details').filter({ hasText: 'Schedule for approval' }).first();
  if (!await schedule.getByRole('button', { name: 'Schedule', exact: true }).isVisible()) await schedule.locator('summary').click();
  await schedule.getByLabel('Frequency').selectOption('WEEKLY');
  await schedule.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(schedule.getByText('Schedule saved.')).toBeVisible();
  const scheduled = scheduling.getByRole('heading', { name: 'Scheduled payments' }).locator('..');
  await expect(scheduled).toContainText(/Transfer · 0\.01 SOL · Weekly · Monday/);
  await scheduled.getByText('Edit schedule', { exact: true }).click();
  await scheduled.getByLabel('Frequency').selectOption('DAILY');
  await scheduled.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(scheduled).toContainText(/Transfer · 0\.01 SOL · Daily/);
  await scheduled.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(scheduled).toContainText('Paused');
  await scheduled.getByRole('button', { name: 'Cancel schedule', exact: true }).click();
  await expect(scheduled).toContainText('Cancelled');

  // The wallet going away locks too.
  await page.evaluate(() => (window as unknown as { disconnectFixture: () => void }).disconnectFixture());
  await expect(page.getByText('0.15', { exact: true })).toHaveCount(0);
  expect(stats()).toEqual({ prompts: 8, transactions: 0 });
});

test('a sign-in wall on cookie-free reads is named, and session-linked reads start only on the person\'s choice', async ({ page }) => {
  const wallet = createMockedSolanaWallet();
  const stats = await login(page, wallet);
  const state = await fixtures(page, wallet);
  state.fund();
  state.mode = 'wall';
  await open(page, '/app/dashboard');
  await page.getByRole('button', { name: 'Private balance', exact: true }).click();
  const panel = privatePanel(page);
  await panel.getByRole('button', { name: 'Unlock private account' }).click();
  await expect(panel.getByText(/can only read Solana with your sign-in attached/)).toBeVisible();
  await expect(panel.getByText(/sees these reads together with your account/)).toBeVisible();
  await expect(panel.getByRole('table')).toHaveCount(0);
  expect(state.reads).toEqual({ pass: 0, linked: 0 });
  await page.screenshot({ path: test.info().outputPath('reads-blocked.png'), fullPage: true });
  await panel.getByRole('button', { name: 'Allow until I lock' }).click();
  await expect(panel.getByRole('row', { name: /^SOL/ })).toContainText('0.15');
  await expect(panel.getByText('Solana reads use your session until you lock the private account.')).toBeVisible();
  expect(state.reads.linked).toBeGreaterThan(0);
  // The choice ends with the lock: the next unlock starts cookie-free again and meets the wall again.
  await panel.getByRole('button', { name: 'Lock', exact: true }).click();
  const linked = state.reads.linked;
  await panel.getByRole('button', { name: 'Unlock private account' }).click();
  await expect(panel.getByText(/can only read Solana with your sign-in attached/)).toBeVisible();
  expect(state.reads.linked).toBe(linked);
  expect(stats()).toEqual({ prompts: 4, transactions: 0 });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('the private balance fits a phone without sideways scrolling', async ({ page }) => {
    const wallet = createMockedSolanaWallet();
    const stats = await login(page, wallet);
    const state = await fixtures(page, wallet);
    state.fund();
    await page.goto('/app/dashboard');
    // The phone layout keeps the wallet card in its navigation drawer.
    await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
    await page.getByRole('button', { name: 'Connect Wallet', exact: true }).click();
    await chooseWallet(page, 'Phantom', 'Solana');
    const close = page.getByRole('button', { name: /^(Close|Collapse) sidebar$/ });
    if (await close.isVisible()) await close.click();
    await page.getByRole('button', { name: 'Private balance', exact: true }).click();
    const panel = privatePanel(page);
    await panel.getByRole('button', { name: 'Unlock private account' }).click();
    await expect(panel.getByRole('row', { name: /^SOL/ })).toContainText('0.15');
    // P09: the overview on a phone: the receiving address wraps inside the card, and no operation form is embedded.
    await expect(panel.getByRole('group', { name: 'Private receiving address' }).getByText(/^cloak_/)).toBeVisible();
    await expect(panel.getByRole('form', { name: 'Private operation' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath('portfolio-phone.png'), fullPage: true });
    expect(stats()).toEqual({ prompts: 2, transactions: 0 });
  });

  // BUILD-FLOFI-PRIVATE-EXPERIENCE-002: the private start, conversation and Canvas on a touch phone (no keyboard opened unasked, no sideways scroll).
  test('the private Chat and Canvas fit a touch phone', async ({ page }) => {
    const wallet = createMockedSolanaWallet();
    const stats = await login(page, wallet);
    const state = await fixtures(page, wallet);
    state.fund();
    await page.goto('/app');
    await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
    await page.getByRole('button', { name: 'Connect Wallet', exact: true }).click();
    await chooseWallet(page, 'Phantom', 'Solana');
    const close = page.getByRole('button', { name: /^(Close|Collapse) sidebar$/ });
    if (await close.isVisible()) await close.click();
    await page.locator('[data-private-entry]').tap();
    const mode = page.locator('[data-private-mode]');
    await expect(mode.getByText('What do you want to do privately?')).toBeVisible();
    const prompt = mode.getByPlaceholder('Deposit 5 USDC into my private wallet');
    await expect(prompt).not.toBeFocused();
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await sideways()).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath('private-landing-phone.png'), animations: 'disabled' });
    await prompt.fill('Withdraw 50% of my SOL');
    await prompt.press('Enter');
    const form = mode.getByRole('log', { name: 'Conversation' }).getByRole('form', { name: 'Private operation' });
    await expect(form.getByLabel(/Amount/)).toHaveValue('0.0725');
    expect(await sideways()).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath('private-chat-phone.png'), animations: 'disabled' });
    await mode.getByRole('button', { name: 'Open canvas' }).tap();
    const cards = mode.locator('.react-flow__node-privateStep .composer-card');
    await expect(cards).toHaveCount(1);
    await expect(cards.getByLabel(/Amount/)).toHaveValue('0.0725');
    await page.screenshot({ path: test.info().outputPath('private-canvas-phone.png'), animations: 'disabled' });
    await mode.getByRole('button', { name: 'Close canvas' }).tap();
    await expect(form.getByLabel(/Amount/)).toHaveValue('0.0725');
    expect(stats()).toEqual({ prompts: 2, transactions: 0 });
  });
});

test('Chat: private requests in English and Portuguese, corrections, leaving private mode, and the Canvas private workflow', async ({ page }) => {
  const wallet = createMockedSolanaWallet();
  const stats = await login(page, wallet);
  const state = await fixtures(page, wallet);
  state.fund();
  await open(page, '/app');
  // The start page's field, then the conversation's own composer.
  const prompt = page.getByPlaceholder(/^(e\.g\. swap 50 USDC for ETH on Base|Ask or request a change)$/);
  const say = async (text: string) => { await prompt.fill(text); await prompt.press('Enter'); };
  await say('Could you send 0.01 SOL confidentially?');
  const chat = page.getByRole('log', { name: 'Conversation' });
  // A private request is never echoed into the transcript, and it never becomes a public card.
  await expect(chat.getByText('Could you send 0.01 SOL confidentially?')).toHaveCount(0);
  await chat.getByRole('button', { name: 'Unlock private account' }).click({ timeout: 15_000 });
  const form = chat.getByRole('form', { name: 'Private operation' });
  await expect(form.getByLabel(/Amount/)).toHaveValue('0.01');
  // A correction replaces the draft: one actionable card, with the new amount.
  await say('actually 0.02');
  await expect(chat.getByRole('form', { name: 'Private operation' })).toHaveCount(1);
  await expect(form.getByLabel(/Amount/)).toHaveValue('0.02');
  await say(state.recipient);
  await expect(form.getByLabel(/Private address/)).toHaveValue(state.recipient);
  await form.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(chat.getByRole('button', { name: 'Authorize in wallet' })).toBeVisible();
  await expect(chat.getByRole('region', { name: 'Review', exact: true })).toContainText('0.02 SOL');
  await page.screenshot({ path: test.info().outputPath('chat-private-send.png'), fullPage: true });
  // Something the private draft cannot take is said so, and is not passed on as a public request.
  await say('what is the weather');
  await expect(chat.getByText(/did not change the private draft/)).toBeVisible();
  // Portuguese, answered from the same unlocked account without another prompt.
  await say('Qual é o meu saldo privado?');
  await expect(chat.getByRole('region', { name: 'Saldo privado' }).getByRole('row', { name: /^SOL/ })).toContainText('0,15');
  // A balance is an answer: the draft stays open and private mode stays on, so a correction without any privacy wording is still read
  // privately (it never reaches the transcript or becomes a public request).
  await expect(chat.getByText('O rascunho privado continua aberto.', { exact: false })).toBeVisible();
  await expect(chat.getByRole('form', { name: /Private operation|Operação privada/ })).toHaveCount(1);
  await say('na verdade 0,03');
  await expect(chat.getByText('na verdade 0,03')).toHaveCount(0);
  await expect(chat.getByRole('form', { name: /Private operation|Operação privada/ }).getByLabel(/Amount|Valor/)).toHaveValue('0.03');
  await say('Agende um pagamento privado semanal');
  await expect(chat.getByText('Agendar para aprovação')).toBeVisible();
  await say('exit');
  await expect(chat.getByText('Private mode ended. The draft was removed.')).toBeVisible();
  await expect(chat.getByRole('form', { name: /Private operation|Operação privada/ })).toHaveCount(0);
  // Public chat is as it was: the request is shown and handled by the ordinary assistant.
  await say('swap 10 USDC to SOL on Solana');
  await expect(chat.getByText('swap 10 USDC to SOL on Solana')).toBeVisible();
  await expect(chat.getByText(/Private operations are unavailable|did not change the private draft/)).toHaveCount(1);

  await page.getByRole('button', { name: 'Open canvas', exact: true }).click();
  await page.locator('[data-tour="private"]').click();
  const workflow = page.locator('.private-workflow-tools');
  const privateCards = page.locator('.react-flow__node-privateStep .composer-card');
  const foot = page.locator('[data-private-foot]');
  await expect(foot.getByText('Empty', { exact: true })).toBeVisible();
  // P06: Save, Open and Refresh live in the Canvas header's menu, not as loose links.
  await expect(workflow.getByRole('button', { name: /^(Save|Open|Refresh)$/ })).toHaveCount(0);
  await expect(privateCards).toHaveCount(0);
  await addPrivate(page, 'Deposit');
  await addPrivate(page, 'Private transfer');
  await expect(foot).toContainText('2 steps');
  await expect(foot.getByText('Draft', { exact: true })).toBeVisible();
  await expect(privateCards).toHaveCount(2);
  await expect(page.locator('.react-flow__edge.private-order')).toHaveCount(1);
  const depositAmount = privateCards.first().getByLabel(/Amount/);
  await depositAmount.fill('3.141592');
  await privateCards.last().getByLabel(/Amount/).fill('1.5');
  await expect(privateCards.last()).toContainText('Waiting for previous step');
  // P03: no card carries its own Review; the footer reviews the current step only (one Cloak operation, never the workflow at once).
  await expect(privateCards.getByRole('button', { name: /^(Review|Review batch)$/ })).toHaveCount(0);
  // The footer keeps the card's own validation: a USDC deposit the wallet cannot fund has nothing to review until SOL is chosen.
  await expect(foot.getByRole('button', { name: 'Simulate workflow' })).toBeDisabled();
  await selectSol(page, privateCards.first(), false);
  // P08: more SOL than the wallet holds is named as such (never as a minimum) and still has nothing to simulate; an amount it can fund does.
  await expect(privateCards.first().locator('[data-private-validity="insufficient"]')).toHaveText(/^Insufficient balance\. Available: 0\.99854645 SOL/);
  await expect(foot.getByRole('button', { name: 'Simulate workflow' })).toBeDisabled();
  await depositAmount.fill('0.314159');
  await expect(privateCards.first().locator('[data-private-validity]')).toHaveCount(0);
  await expect(foot.getByRole('button', { name: 'Simulate workflow' })).toBeEnabled();
  await privateCommand(page, 'Save private workflow');
  await expect(workflow.getByText('Saved encrypted.')).toBeVisible();
  await depositAmount.fill('5');
  await privateCommand(page, 'Open saved workflow');
  await workflow.getByRole('button', { name: /Deposit → Private transfer/ }).click();
  await expect(depositAmount).toHaveValue('0.314159');
  await expect(privateCards.last().getByLabel(/Amount/)).toHaveValue('1.5');
  await page.screenshot({ path: test.info().outputPath('canvas-private-workflow.png') });
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
});

// BUILD-FLOFI-CLOAK-ACCESS-CHAT-001: the privacy icon is offered before a wallet is eligible and says what is missing; the owner-reported
// Portuguese request opens a private deposit in the chat, asks for the asset and amount, and continues there without the Canvas or Portfolio.
test('Access and chat: the privacy icon guides a wallet-less visit, and "adicionar saldo na minha Solana privada" becomes a private deposit', async ({ page }) => {
  const wallet = createMockedSolanaWallet();
  const stats = await login(page, wallet);
  const state = await fixtures(page, wallet);
  state.fund();
  await page.goto('/app');
  // No Solana wallet is connected yet: the icon is still there, and the panel it opens names that one step.
  const icon = page.locator('[data-private-entry]');
  await expect(icon).toBeVisible();
  await icon.click();
  const workflow = page.locator('[data-private-access]');
  await expect(workflow.locator('[data-cloak-access="CONNECT_SOLANA"]')).toBeVisible();
  await expect(workflow.getByText('Connect a Solana wallet to use your private balance.')).toBeVisible();
  await workflow.getByRole('button', { name: 'Connect Solana wallet', exact: true }).click();
  await chooseWallet(page, 'Phantom', 'Solana');
  // Now eligible and locked: the note closes and nothing is signed until the person presses the ghost again (no FloFi unlock panel).
  await expect(workflow.locator('[data-cloak-access]')).toHaveCount(0);
  await expect(workflow.getByRole('button', { name: 'Unlock private account' })).toHaveCount(0);
  expect(stats()).toEqual({ prompts: 0, transactions: 0 });
  await page.screenshot({ path: test.info().outputPath('canvas-private-access.png') });

  await expect(page.locator('[data-canvas="open"]')).toHaveCount(0);
  const prompt = page.getByPlaceholder(/^(e\.g\. swap 50 USDC for ETH on Base|Ask or request a change|ex\.: troque 50 USDC por ETH na Base|Peça ou solicite uma alteração)$/);
  const say = async (text: string) => { await prompt.fill(text); await prompt.press('Enter'); };
  const request = 'Você pode adicionar saldo na minha Solana privada?';
  await say(request);
  const chat = page.getByRole('log', { name: /Conversation|Conversa/ });
  await expect(chat.getByText(/Posso ajudar você a depositar fundos da sua carteira no seu saldo privado\. Qual ativo/)).toBeVisible();
  // Checked once the turn was answered, so a late echo could not slip past it.
  await expect(chat.getByText(request)).toHaveCount(0);
  await chat.getByRole('button', { name: /Unlock private account|Desbloquear conta privada/ }).click({ timeout: 15_000 });
  await say('0.05 SOL');
  const form = chat.getByRole('form', { name: /Private operation|Operação privada/ });
  await expect(form).toHaveCount(1);
  await expect(form.getByLabel(/Amount|Valor/)).toHaveValue('0.05');
  await expect(chat.getByText('0.05 SOL')).toHaveCount(0);
  await say('Na verdade, 0.06 SOL');
  await expect(chat.getByRole('form', { name: /Private operation|Operação privada/ })).toHaveCount(1);
  await expect(form.getByLabel(/Amount|Valor/)).toHaveValue('0.06');
  await expect(chat.getByText('Na verdade, 0.06 SOL')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('chat-private-deposit.png'), fullPage: true });
  // Two unlock signatures, no transaction: nothing was reviewed, authorized or sent by the conversation itself.
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
});

// The Privy stand-in can only run on a loopback host, which the pinned SDK refuses for recovery.
// Exercise the managed-wallet side here and call this build's actual review actions with the browser's
// authenticated cookies. No production hook, proof, transaction signatures or network activity.
test('FloFi Wallet: managed account confirmation, deposit review binding and refusal before signing', async ({ page }) => {
  const ctx = page.context();
  await ctx.route('**/*', route => new URL(route.request().url()).origin === MANAGED_ORIGIN ? route.continue() : route.abort('blockedbyclient'));
  await ctx.routeWebSocket('**', socket => { void socket.close(); });
  const prompts = await managedDriver(page, MANAGED_ORIGIN);
  await ctx.addInitScript(() => {
    Object.assign(window, { __FLOFI_PRIVY_E2E_IDENTITY__: { google: 'e2e-cloak-depositor' } });
    localStorage.setItem('flofi.language', 'EN');
  });
  await page.goto(MANAGED_ORIGIN + '/login');
  await (await signInMethod(page, 'Google')).click();
  await expect(page).toHaveURL(/\/(app|onboarding\/wallets)$/);
  await page.goto(MANAGED_ORIGIN + '/onboarding/wallets');
  const card = page.locator('section[data-ecosystem="solana"]');
  const create = card.getByRole('button', { name: /Create wallet/ });
  const owner = card.locator('[data-wallet-address]').first();
  await expect.poll(async () => await owner.count() > 0 || await create.isEnabled()).toBe(true);
  if (!await owner.count()) await create.click();
  await expect(owner).toBeVisible();
  const wallet = (await owner.getAttribute('data-wallet-address'))!;
  await page.goto(MANAGED_ORIGIN + '/app/dashboard');
  const manifest: { node: Record<string, { exportedName: string }> } = JSON.parse(await readFile(new URL('../.next/server/server-reference-manifest.json', import.meta.url), 'utf8'));
  const action = (name: string) => Object.keys(manifest.node).find(key => manifest.node[key]!.exportedName === name)!;
  const result = await page.evaluate(async ({ wallet, review, gate, other }) => {
    const call = async (id: string, args: unknown[]) => {
      const response = await fetch(location.pathname, { method: 'POST', headers: { accept: 'text/x-component', 'next-action': id }, body: JSON.stringify(args) });
      if (!response.ok) throw Error('REVIEW_ACTION_UNAVAILABLE');
      const body = await response.text();
      const value = body.match(/^1:("[a-f0-9]{64}"|null)$/m);
      if (!value) throw Error('UNEXPECTED_REVIEW_RESPONSE');
      return JSON.parse(value[1]!) as string | null;
    };
    const plan = { id: 'b'.repeat(32), wallet, asset: 'SOL', amount: '10000000', commitment: '1'.repeat(64), feeLimit: '1200000', expiresAt: Date.now() + 60_000 };
    const receipt = await call(review, [plan]);
    return { reviewed: !!receipt, otherWallet: await call(review, [{ ...plan, wallet: other }]),
      badWire: await call(gate, [plan, receipt, 'AA==']), changed: await call(gate, [{ ...plan, amount: '20000000' }, receipt, 'AA==']) };
  }, { wallet, review: action('floFiDepositReview'), gate: action('floFiDepositSigningGate'), other: createMockedSolanaWallet().owner });
  expect(result).toEqual({ reviewed: true, otherWallet: null, badWire: null, changed: null });
  expect(prompts()).toBe(0);
});

async function privateCommand(page: Page, name: string) {
  await page.getByRole('region', { name: 'Plan canvas' }).getByRole('button', { name: 'More plan actions' }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

// BUILD-FLOFI-SOLANA-PRIVACY-001: Nora's BRS in private mode (P02), the structured private batch card (P04) and the Canvas footer's Review (P03).
test('BRS in private mode: balance, a withdrawal share, a structured batch and the Canvas footer simulation', async ({ page }) => {
  const wallet = createMockedSolanaWallet(), stats = await login(page, wallet);
  const state = await fixtures(page, wallet);
  state.fund(); state.fundBrs();
  await open(page, '/app');
  await page.locator('[data-private-entry]').click();
  const mode = page.locator('[data-private-mode]');
  const prompt = mode.getByPlaceholder('Deposit 5 USDC into my private wallet');
  const say = async (text: string) => { await prompt.fill(text); await prompt.press('Enter'); };
  const chat = mode.getByRole('log', { name: 'Conversation' });
  await say('Quanto BRS tenho na minha conta privada?');
  await expect(chat.getByRole('row', { name: /^BRS/ })).toContainText('120.5');
  await expect(chat.getByRole('row', { name: /^SOL/ })).toContainText('0.15');
  // Half of the spendable private BRS after Cloak's fee, in exact six-decimal units.
  await say('Sacar metade do meu BRS.');
  const form = chat.getByRole('form', { name: 'Private operation' });
  await expect(form.getByRole('button', { name: 'Asset', exact: true })).toContainText('BRS');
  // P04: Nora's official BRS mark, bound to the canonical mint, in the private asset picker.
  await form.getByRole('button', { name: 'Asset', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Asset', exact: true }).locator('[data-picker-row]').filter({ hasText: /BRS/ }).first()
    .locator('img[src="/brand/crypto/tokens/brs.svg"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(form.getByLabel(/Amount/)).toHaveValue('57.75');
  await expect(form.getByRole('button', { name: '50%', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // Chat-only: the card keeps its own Review without the Canvas.
  await expect(form.getByRole('button', { name: 'Review', exact: true })).toBeVisible();
  await say('Pagar três destinatários em BRS.');
  const batch = chat.getByRole('form', { name: 'Batch payments' });
  await expect(batch.getByRole('button', { name: 'Asset', exact: true })).toContainText('BRS');
  await expect(batch.locator('textarea')).toHaveCount(0);
  const publicPayee = createMockedSolanaWallet().owner;
  await batch.getByLabel('Recipient 1 address').fill(state.recipient);
  await batch.getByLabel('Recipient 1 amount (BRS)').fill('10.5');
  for (const [n, address] of [[2, state.secondRecipient], [3, publicPayee]] as const) {
    await batch.getByRole('button', { name: 'Add recipient' }).click();
    await batch.getByLabel(`Recipient ${n} address`).fill(address);
  }
  await batch.getByRole('button', { name: 'Same amount for all' }).click();
  await expect(batch.getByLabel('Recipient 3 amount (BRS)')).toHaveValue('10.5');
  // Each payee says whether it is paid privately or withdrawn publicly.
  await expect(batch.locator('[data-batch-kind="private"]')).toHaveCount(2);
  await expect(batch.locator('[data-batch-kind="public"]')).toContainText('Public withdrawal');
  await expect(batch.locator('.batch-payment-summary')).toHaveText('3 recipients · Total: 31.5 BRS');
  // A field left with a wrong address states its problem, read with that field only.
  const third = batch.getByLabel('Recipient 3 address');
  await third.fill('0x' + 'a'.repeat(40));
  await third.blur();
  await expect(third).toHaveAttribute('aria-invalid', 'true');
  await expect(third).toHaveAccessibleDescription(/Not a valid address/);
  await third.fill(publicPayee);
  await expect(batch.locator('[data-batch-problem]')).toHaveCount(0);
  await expect(third).toHaveAccessibleDescription(/Public withdrawal/);
  await mode.getByRole('button', { name: 'Open canvas' }).click();
  const cards = mode.locator('.react-flow__node-privateStep .composer-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.last().getByLabel('Recipient 3 amount (BRS)')).toHaveValue('10.5');
  // P03: no card has a Review of its own; the footer reviews the current step.
  await expect(cards.getByRole('button', { name: /^(Review|Review batch)$/ })).toHaveCount(0);
  const foot = mode.locator('[data-private-foot]');
  await expect(foot).toContainText('2 steps');
  const review = foot.getByRole('button', { name: 'Simulate workflow' });
  await expect(review).toBeEnabled();
  for (const [layout, width, height] of [['desktop', 1440, 960], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(review).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    // Both cards in view (the batch card sits to the right of the withdrawal on a narrow screen).
    await mode.getByRole('button', { name: 'Fit workflow' }).click();
    await expect(cards.last()).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath('private-batch-card-' + layout + '.png'), animations: 'disabled' });
    await expect(foot).toBeInViewport();
    const toolbar = await foot.boundingBox();
    expect(toolbar).not.toBeNull();
    await page.screenshot({ path: test.info().outputPath('private-review-toolbar-' + layout + '.png'), animations: 'disabled', clip: toolbar! });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await cards.first().getByLabel(/Public Solana address/).fill(publicPayee);
  await review.click();
  // P09: the Review opens in the Canvas review dock, never inside the card.
  const reviewed = mode.locator('[data-private-dock]').getByRole('region', { name: 'Review', exact: true });
  await expect(cards.first().getByRole('region', { name: 'Review', exact: true })).toHaveCount(0);
  await expect(reviewed.getByRole('button', { name: 'Authorize in wallet' })).toBeVisible();
  await expect(reviewed).toContainText('57.75 BRS');
  await reviewed.getByRole('button', { name: 'Cancel' }).click();
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
});

async function addPrivate(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

for (const decline of [1, 2]) test('Private entry declines message ' + decline, async ({ page }) => {
  const wallet = createMockedSolanaWallet(), stats = await login(page, wallet, decline);
  await fixtures(page, wallet);
  await open(page, '/app');
  await page.locator('[data-private-entry]').click();
  const alert = page.locator('[data-private-access]').getByRole('alert');
  await expect(alert).toHaveText("Signature declined. Try again whenever you're ready.");
  await expect(page.locator('[data-private-mode], [data-canvas="open"], .react-flow__node-privateStep')).toHaveCount(0);
  expect(stats()).toEqual({ prompts: decline, transactions: 0 });
});

test('Private mode shares one draft across Chat and Canvas and restores public Chat', async ({ page }) => {
  const wallet = createMockedSolanaWallet(), stats = await login(page, wallet);
  const state = await fixtures(page, wallet);
  state.fund();
  await open(page, '/app');
  const theme = await page.evaluate(() => [document.documentElement.dataset.theme, localStorage.getItem('flofi.theme')]);
  const publicInput = page.getByPlaceholder('e.g. swap 50 USDC for ETH on Base');
  await publicInput.fill('keep this public draft');
  // P02: the public start shows the ghost alone; its hover names it and nothing more.
  const ghost = page.locator('[data-private-entry]');
  await expect(page.getByText(/Two signatures grant|Duas assinaturas/)).toHaveCount(0);
  await ghost.hover();
  await expect(page.locator('[data-private-access]').getByText('Private mode by Cloak', { exact: true })).toBeVisible();
  await expect(ghost).toHaveAccessibleName('Private mode by Cloak');
  await ghost.click();
  const mode = page.locator('[data-private-mode]');
  await expect(mode.getByText('What do you want to do privately?')).toBeVisible();
  await expect(mode.locator('[data-canvas="open"]')).toHaveCount(0);
  // P03: the same ghost, upper right, now active, leaves private mode.
  // The header's ghost (the Canvas keeps its own, inert while the Canvas is closed).
  const exit = mode.getByRole('region', { name: 'Conversation' }).getByRole('button', { name: 'Exit private mode' });
  await expect(exit).toHaveAttribute('data-active');
  await expect(mode.getByRole('button', { name: /^(Save|Open|Refresh|Open canvas)$/ })).toHaveCount(0);
  const prompt = mode.getByPlaceholder('Deposit 5 USDC into my private wallet');
  // P05: the public start's composer: no manual resize; P07: "Build on the canvas" directly under it.
  expect(await prompt.evaluate(element => getComputedStyle(element).resize)).toBe('none');
  const build = mode.getByRole('button', { name: 'Build on the canvas' });
  // BUILD-FLOFI-SOLANA-PRIVACY-001 (P05): no suggested prompts; "Build on the canvas" is the only button under the composer.
  await expect(mode.getByRole('button', { name: /Deposit 25%|How much SOL|Withdraw 50%/ })).toHaveCount(0);
  await expect(build.locator('xpath=..').getByRole('button')).toHaveCount(1);
  const [composer, chip] = [await prompt.locator('xpath=ancestor::form').boundingBox(), await build.boundingBox()];
  expect(chip!.y).toBeGreaterThan(composer!.y + composer!.height);
  for (const [layout, width, height] of [['desktop', 1440, 960], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(build).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('private-landing-' + layout + '.png'), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  const cards = mode.locator('.react-flow__node-privateStep .composer-card');
  const close = mode.getByRole('button', { name: 'Close canvas' });
  await build.click();
  await expect(mode.locator('[data-private-foot]').getByText('Empty', { exact: true })).toBeVisible();
  await expect(cards).toHaveCount(0);
  // P08: beside the Canvas the conversation is the native panel, never a second start screen.
  await expect(mode.getByText('What do you want to do privately?')).toHaveCount(0);
  await close.click();
  await expect(mode.getByText('What do you want to do privately?')).toBeVisible();
  const say = async (text: string) => { await prompt.fill(text); await prompt.press('Enter'); };
  const chat = mode.getByRole('log', { name: 'Conversation' });
  await say('How much SOL do I have?');
  await expect(chat.getByRole('row', { name: /^SOL/ })).toContainText('0.15');
  await expect(chat.getByText('How much SOL do I have?', { exact: true })).toBeVisible();
  await expect(prompt).toBeFocused();
  const canvas = mode.getByRole('button', { name: 'Open canvas' });
  await say('Deposit 5 USDC');
  const form = chat.getByRole('form', { name: 'Private operation' });
  await expect(form.getByLabel(/Amount/)).toHaveValue('5');
  await selectSol(page, form, false);
  await form.getByRole('button', { name: '100%', exact: true }).click();
  await expect(form.getByLabel(/Amount/)).toHaveValue('0.99854645');
  await say('swap 123 ETH to BTC on Base');
  await expect(chat.getByText(/did not change the private draft/)).toBeVisible();
  await form.getByLabel(/Amount/).fill('0.05');
  await canvas.click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first().getByLabel(/Amount/)).toHaveValue('0.05');
  await expect(chat.getByText('How much SOL do I have?', { exact: true })).toBeVisible();
  await addPrivate(page, 'Private transfer');
  await selectSol(page, cards.last(), true);
  await cards.last().getByRole('button', { name: '50%', exact: true }).click();
  await expect(cards.last().getByLabel(/Amount/)).toHaveValue('0.075');
  await addPrivate(page, 'Public withdrawal');
  await expect(cards).toHaveCount(3);
  await cards.nth(1).locator('.composer-action-name').click();
  await cards.nth(1).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(cards).toHaveCount(2);
  await expect(cards.last()).toContainText('Public withdrawal');
  await cards.first().locator('.composer-action-name').click();
  await page.keyboard.press('Delete');
  await expect(cards).toHaveCount(1);
  await cards.first().locator('.composer-action-name').click();
  await cards.first().getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(cards).toHaveCount(0);
  await expect(mode.locator('.react-flow__edge.private-order')).toHaveCount(0);
  // P01: the four shortcuts in words, from the verified sources: private spending reads the spendable balance after fees.
  await say('Withdraw 50% SOL');
  await expect(cards).toHaveCount(1);
  await expect(cards.getByLabel(/Amount/)).toHaveValue('0.0725');
  await close.click();
  const amount = form.getByLabel(/Amount/);
  await expect(amount).toHaveValue('0.0725');
  for (const [text, value] of [['Na verdade, use 25%', '0.03625'], ['Mude para 100%', '0.145'], ['Use half of my balance', '0.0725']] as const) {
    await say(text);
    await expect(amount).toHaveValue(value);
    await expect(form.getByRole('button', { name: text.includes('25') ? '25%' : text.includes('100') ? '100%' : '50%', exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
  await say('Withdraw 30% of my SOL');
  await expect(chat.getByText('Use 25%, 50%, 75% or 100%, or enter an exact amount.')).toBeVisible();
  await say('Pay 50% of my USDC as payroll');
  await expect(chat.getByText('Batch payments and payroll have no percentage shortcuts. Enter each amount.')).toBeVisible();
  await expect(chat.getByRole('form', { name: 'Private operation' })).toHaveCount(1);
  // Acknowledgements are not amounts, and a pasted recovery phrase is neither read nor shown back.
  await say('Tudo bem');
  await expect(amount).toHaveValue('0.0725');
  const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
  await say(phrase);
  await expect(chat.getByText('That looks like a key or recovery phrase. It was not kept or used. Never share it.')).toBeVisible();
  await expect(chat.getByText(phrase)).toHaveCount(0);
  await expect(amount).toHaveValue('0.0725');
  for (const [layout, width, height] of [['desktop', 1440, 960], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(canvas).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('private-chat-' + layout + '.png'), animations: 'disabled' });
    await canvas.click();
    await expect(cards).toHaveCount(1);
    await expect(cards.getByLabel(/Amount/)).toHaveValue('0.0725');
    await page.screenshot({ path: test.info().outputPath('private-canvas-' + layout + '.png'), animations: 'disabled' });
    await close.click();
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  // Another operation is added after the draft's step; it never replaces it nor takes its share. A deposit's share reads the public wallet.
  await say('Deposit 25% of my SOL');
  const forms = chat.getByRole('form', { name: 'Private operation' });
  await expect(forms).toHaveCount(2);
  await expect(forms.first().getByLabel(/Amount/)).toHaveValue('0.0725');
  await expect(forms.last().getByLabel(/Amount/)).toHaveValue('0.249636612');
  await say('Deposite metade do meu saldo');
  await expect(forms).toHaveCount(2);
  await expect(forms.last().getByLabel(/Amount/)).toHaveValue('0.499273225');
  await expect(forms.first().getByLabel(/Amount/)).toHaveValue('0.0725');
  await exit.click();
  await expect(mode).toHaveCount(0);
  await expect(publicInput).toHaveValue('keep this public draft');
  await expect(page.locator('[data-private-entry]')).not.toHaveAttribute('data-active');
  await expect(page.locator('[data-private-entry]')).toHaveAccessibleName('Private mode by Cloak');
  expect(await page.evaluate(() => [document.documentElement.dataset.theme, localStorage.getItem('flofi.theme')])).toEqual(theme);
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
});

// BUILD-FLOFI-PRODUCT-POLISH-006 P05, P09, P10: the owner-reported 0.01 SOL deposit from the private Canvas. The Review opens in the Canvas
// review dock (the card keeps its size); Authorize reaches the wallet once however often it is clicked; a refusal before the wallet and a
// declined signature are each said beside the action, in view; an expired Review asks for a new one; the draft survives all of it.
test('Canvas 0.01 SOL deposit: review dock, authorization reaches the wallet once, refusals in view, expiry and the kept draft', async ({ page }) => {
  const wallet = createMockedSolanaWallet(), stats = await login(page, wallet);
  const state = await fixtures(page, wallet);
  state.fund();
  await open(page, '/app');
  await page.locator('[data-private-entry]').click();
  const mode = page.locator('[data-private-mode]');
  const prompt = mode.getByPlaceholder('Deposit 5 USDC into my private wallet');
  await expect(prompt).toHaveValue('');
  await prompt.fill('Deposit 0.01 SOL'); await prompt.press('Enter');
  await mode.getByRole('button', { name: 'Open canvas' }).click();
  const card = mode.locator('.react-flow__node-privateStep .composer-card').first();
  await expect(card.getByLabel(/Amount/)).toHaveValue('0.01', { timeout: 15_000 });
  const foot = mode.locator('[data-private-foot]'), dock = mode.locator('[data-private-dock]');
  // P07: the public V2 action, never a numbered "Review step".
  await expect(foot.getByRole('button', { name: /Review step/ })).toHaveCount(0);
  const simulate = foot.getByRole('button', { name: 'Simulate workflow' });
  // Layout height (unaffected by the Canvas zoom): the card never grows while its Review is open in the dock (its deposit disclosure moves
  // into the Review).
  const height = () => card.evaluate(node => (node as HTMLElement).offsetHeight);
  await expect(card.getByText('Available in wallet · 0.99854645 SOL')).toBeVisible({ timeout: 15_000 });
  // P06: the wallet is funded outside FloFi; on return to the tab the mounted card reads its balance again and keeps the amount entered.
  state.lamports = 3_000_000_000;
  // Returns are throttled (a few seconds apart): the person comes back until the card has read the new balance.
  await expect(async () => {
    await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
    await expect(card.getByText('Available in wallet · 2.99854645 SOL')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000, intervals: [1_000] });
  await expect(card.getByLabel(/Amount/)).toHaveValue('0.01');
  // BUILD-FLOFI-PRODUCT-EVOLUTION-001 (P05): the token selector opens beside the selected card (public V2 placement), inside the private mode's
  // own palette: neither the page theme nor the private surface's colours change while it is open or after it closes.
  const palette = () => mode.evaluate(node => [document.documentElement.dataset.theme, getComputedStyle(node).backgroundColor, getComputedStyle(node).color]);
  const colours = await palette();
  const assetButton = card.getByRole('button', { name: 'Asset', exact: true });
  await assetButton.click();
  const selector = mode.getByRole('dialog', { name: 'Asset', exact: true });
  await expect(selector.locator('[data-picker-row]').filter({ hasText: /SOL/ }).first()).toBeVisible();
  const [cardBox, selectorBox] = await Promise.all([card.boundingBox(), selector.boundingBox()]);
  expect(selectorBox!.x).toBeGreaterThanOrEqual(cardBox!.x + cardBox!.width - 1);
  expect(await palette()).toEqual(colours);
  await page.screenshot({ path: test.info().outputPath('private-token-selector-desktop.png'), animations: 'disabled' });
  await assetButton.click();
  await expect(selector).toHaveCount(0);
  await expect(assetButton).toBeFocused();
  expect(await palette()).toEqual(colours);
  const before = await height(), cardText = await card.innerText();
  await simulate.click();
  const review = dock.getByRole('region', { name: 'Review', exact: true });
  const authorize = review.getByRole('button', { name: 'Authorize in wallet' });
  await expect(authorize).toBeEnabled({ timeout: 15_000 });
  // P09: nothing of the Review is drawn inside the card, and the card keeps its size.
  await expect(card.getByRole('region', { name: 'Review', exact: true })).toHaveCount(0);
  if (process.env.CLOAK_E2E_DEBUG) console.info('[card]', before, await height(), JSON.stringify(cardText), JSON.stringify(await card.innerText()));
  expect(await height()).toBeLessThanOrEqual(before);
  await expect(review).toContainText('0.01 SOL');
  // P06 (BUILD-FLOFI-PRODUCT-EVOLUTION-001): on a wide screen the Review is the public V2 lateral panel, beside the Canvas card, never under it.
  const [laidCard, laidDock] = await Promise.all([card.boundingBox(), dock.boundingBox()]);
  expect(laidDock!.x).toBeGreaterThanOrEqual(laidCard!.x + laidCard!.width - 1);
  expect(laidDock!.y).toBeLessThan(laidCard!.y + laidCard!.height);
  for (const [layout, width, height] of [['desktop', 1440, 960], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(authorize).toBeInViewport();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath('private-simulation-' + layout + '.png'), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  // P10, first attempt: Cloak's relay cannot be reached (the harness aborts it). The refusal is named beside the action, in view, and says
  // that nothing was signed or sent; the wallet was never asked.
  await authorize.click();
  const failure = review.getByText(/FloFi could not reach Cloak or the Solana network before asking your wallet/);
  await expect(failure).toBeInViewport({ timeout: 15_000 });
  expect(relayPrompts).toBe(0);
  await page.screenshot({ path: test.info().outputPath('private-execution-refused-desktop.png'), animations: 'disabled' });
  await review.getByRole('button', { name: 'Close' }).click();
  await expect(card.getByLabel(/Amount/)).toHaveValue('0.01');
  // Second attempt: the relay answers its viewing-key challenge, so the wallet is asked. A double click asks it once.
  await page.context().route(sdk.CLOAK_PRODUCTION_RELAY_URL + '/viewing-key/challenge', async route => {
    const { user_pubkey: owner, viewing_key: key } = route.request().postDataJSON() as { user_pubkey: string; viewing_key: string };
    const nonce = crypto.randomUUID();
    await route.fulfill({ headers: { 'access-control-allow-origin': '*' },
      json: { data: { nonce, expires_in_seconds: 120, message: ['CLOAK_VIEWING_KEY_REGISTER', owner, nonce, key.toLowerCase()].join('\n') } } });
  });
  await simulate.click();
  await expect(authorize).toBeEnabled({ timeout: 15_000 });
  await authorize.dblclick();
  const declined = review.getByText("Signature declined. Try again whenever you're ready.");
  await expect(declined).toBeInViewport({ timeout: 15_000 });
  expect(relayPrompts).toBe(1);
  // The second click started nothing: no refusal of a competing authorization is shown beside the outcome.
  await expect(review.getByRole('alert')).toHaveCount(0);
  for (const [layout, width, height] of [['desktop', 1440, 960], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(declined).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath('private-execution-declined-' + layout + '.png'), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await review.getByRole('button', { name: 'Close' }).click();
  await expect(card.getByLabel(/Amount/)).toHaveValue('0.01');
  // P05: an expired Review says so in one line and offers the new Review it needs, inside the dock, never Authorize. The page's clock is
  // controlled from here on, so the Review's two minutes pass at once.
  await page.clock.install();
  await simulate.click();
  await expect(authorize).toBeEnabled({ timeout: 15_000 });
  await page.clock.fastForward(125_000);
  await expect(review.getByText('Review expired', { exact: true })).toBeVisible();
  await expect(authorize).toHaveCount(0);
  // The re-simulation is offered where the Review is, and prepares a new Review from the same draft.
  const again = review.getByRole('button', { name: 'Simulate again' });
  for (const [layout, width, height] of [['desktop', 1440, 960], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(again).toBeInViewport();
    const [outer, inner] = await Promise.all([dock.boundingBox(), review.boundingBox()]);
    expect(inner!.x + inner!.width).toBeLessThanOrEqual(outer!.x + outer!.width + 1);
    await page.screenshot({ path: test.info().outputPath('private-review-expired-' + layout + '.png'), animations: 'disabled' });
  }
  await again.click();
  await expect(review.getByText('Review expired', { exact: true })).toHaveCount(0);
  await expect(authorize).toBeEnabled({ timeout: 15_000 });
  await expect(review).toContainText('0.01 SOL');
  await review.getByRole('button', { name: 'Cancel' }).click();
  await expect(foot.getByRole('button', { name: 'Simulate workflow' })).toBeFocused();
  await expect(card.getByLabel(/Amount/)).toHaveValue('0.01');
  expect(await height()).toBeLessThanOrEqual(before);
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
});

// Loopback only. Record stage durations, never session data, wallet identities or operation content.
test('Access timing with a fresh session and two local wallet confirmations', async ({ page }) => {
  const wallet = createMockedSolanaWallet(), stats = await login(page, wallet);
  const state = await fixtures(page, wallet);
  state.fund();
  const navigation = Date.now();
  await page.goto('/app');
  const connect = page.getByRole('button', { name: 'Connect Wallet', exact: true });
  await connect.waitFor();
  const ready = Date.now();
  await connect.click();
  await chooseWallet(page, 'Phantom', 'Solana');
  const entry = page.locator('[data-private-entry]');
  await entry.waitFor();
  let firstRead = 0, lastRead = 0;
  const read = (url: string) => url.includes('/note-index/') || url.endsWith('/api/privacy/solana-rpc');
  page.on('request', request => { if (read(request.url())) firstRead ||= Date.now(); });
  page.on('requestfinished', request => { if (read(request.url())) lastRead = Date.now(); });
  const click = Date.now();
  await entry.click();
  const chat = page.locator('[data-private-mode] [data-private-chat]').first();
  await chat.waitFor();
  const visible = Date.now();
  await chat.fill('private balance');
  await chat.press('Enter');
  await page.locator('[data-private-mode]').getByRole('row', { name: /^SOL/ }).first().waitFor();
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
  console.info('Access fixture ms', { app: ready - navigation, adapter: click - ready, entry: visible - click,
    firstRead: firstRead - click, lastRead: lastRead - click, balanceInChat: Date.now() - click });
});

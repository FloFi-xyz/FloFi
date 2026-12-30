// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-010 P10: the staging Preview variant in a browser, with the pinned Cloak SDK doing the real work (account derivation, note
 * index recovery, tree verification, preparation). MOCKED LOOPBACK ONLY: the Cloak note index and FloFi's Solana RPC path are answered by
 * fixtures built with the SDK's own encoders, every other origin is aborted, and the wallet is a disposable in-memory key that signs only
 * allowlisted messages and explicitly enabled, validated fixture transactions. Fixture evidence only.
 */
import { replayDeposit } from './cloak-deposit';
import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import * as sdk from '@cloak.dev/sdk';
import { addStep, answeredProductTour, browserWallet, revealCanvas, signInMethod, E2E_APP_ORIGIN, E2E_CLOAK_PORT, E2E_CLOAK_ORIGIN as ORIGIN } from './app-origin';
import { chooseActionNetwork } from './build-entry-navigation';
import { chooseWallet } from './fixtures';
import { createDatabase, ensureTenant } from '@defi-workflow-engine/cloud-runtime';
import { sealAccountSession, ACCOUNT_SESSION_COOKIE, ACCOUNT_REAUTH_SECONDS } from '../src/accounts/account-session';
import { sessionCookieName } from '../src/server/session-cookie';
import { createAccountStore } from '../src/accounts/account-store';
import { deploymentTenant } from '../src/server/deployment';
import { PRIVACY_NOTICE_COOKIE } from '../src/domain/privacy-notice';

const MANAGED_ORIGIN = process.env.VERCEL_ENV === 'production' ? `https://127.0.0.1:${E2E_CLOAK_PORT}` : E2E_APP_ORIGIN;
// BUILD-FLOFI-ONBOARDING-RESPONSIVE-001 (P01): these accounts are new; the first-access tour has its own test (auth-wallets.spec.ts).
test.beforeEach(async ({ context }) => { await answeredProductTour(context); });
async function managedDriver(page: Page, origin = E2E_APP_ORIGIN, install = true) {
  let prompts = 0;
  const ctx = page.context();
  await ctx.route(origin + '/__privy-e2e/**', async route => {
    const path = new URL(route.request().url()).pathname.slice('/__privy-e2e/'.length);
    if (path.startsWith('sign/')) prompts++;
    if (path === 'sign/solana' || path.startsWith('sign/evm')) throw new Error('TRANSACTION_FORBIDDEN');
    const response = await fetch('http://127.0.0.1:8581/client/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: route.request().postData() ?? '{}' });
    await route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  if (install) await ctx.addInitScript({ path: fileURLToPath(new URL('./privy-emulator-client.js', import.meta.url)) });
  return () => prompts;
}

/** Wallet prompts for Cloak's viewing-key registration message in the current test (each one declined by the fixture wallet). */
let relayPrompts = 0;
/**
 * BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): `email` signs in to that email's FloFi account instead of with the wallet, so the wallet the
 * test then connects is NOT an account principal. `walletName` is the Wallet Standard name the fixture registers (MetaMask's Solana
 * provider or Phantom). `proof` answers FloFi's Sign-In With Solana ownership message: declined on the listed attempts, never answered on
 * `hang`. Ownership messages are counted apart from the Cloak account message, and a transaction request still fails the suite.
 */
type LoginOptions = { readonly deposit?: () => ReturnType<typeof replayDeposit>; readonly email?: string; readonly managedOrigin?: boolean; readonly walletName?: string; readonly proof?: { readonly decline?: readonly number[]; readonly hang?: number } };
let proofs = 0;
async function login(page: Page, wallet: ReturnType<typeof createMockedSolanaWallet>, decline = 0, options: LoginOptions = {}) {
  const identity = options.email ? { email: options.email } : { wallet: { address: wallet.owner, chain: 'solana' } };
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
  await ctx.route('**/*', route => [ORIGIN, E2E_APP_ORIGIN, MANAGED_ORIGIN].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort('blockedbyclient'));
  await ctx.routeWebSocket('**', socket => { void socket.close(); });
  const session: { name: string; value: string }[] = [];
  let signedIn = () => {};
  let opened = new Promise<void>(resolve => { signedIn = resolve; });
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
  if (options.managedOrigin && MANAGED_ORIGIN !== E2E_APP_ORIGIN) await managedDriver(page, MANAGED_ORIGIN, false);
  let prompts = 0, transactions = 0;
  relayPrompts = 0; proofs = 0;
  await page.exposeFunction('signFixture', (message: number[]) => {
    const text = new TextDecoder().decode(Uint8Array.from(message));
    // FloFi's ownership proof (Sign-In With Solana): a message for exactly this wallet, never a transaction.
    if (/ wants you to sign in with your Solana account:\n/.test(text)) {
      if (!text.includes('\n' + wallet.owner + '\n')) throw Error('UNEXPECTED_MESSAGE');
      proofs++;
      if (options.proof?.decline?.includes(proofs)) throw Error('User rejected the request');
      if (options.proof?.hang === proofs) return new Promise<number[]>(() => {});
      return Array.from(wallet.signMessage(Uint8Array.from(message)));
    }
    // P10: Cloak's viewing-key registration reaches the wallet as a message; the person declines it here (nothing is ever signed for it).
    if (text.startsWith('CLOAK_VIEWING_KEY_REGISTER\n')) { relayPrompts++;
      if (options.deposit && text.split('\n')[1] === wallet.owner) return Array.from(wallet.signMessage(Uint8Array.from(message)));
      throw Error('User rejected the request'); }
    if (text !== sdk.CLOAK_ACCOUNT_MESSAGE) throw Error('UNEXPECTED_MESSAGE');
    prompts++;
    if (prompts === decline) throw Error('User rejected the request');
    return Array.from(wallet.signMessage(Uint8Array.from(message)));
  });
  await page.exposeFunction('transactionFixture', async (bytes: number[]) => {
    transactions++;
    if (!options.deposit) throw Error('TRANSACTION_FORBIDDEN');
    return (await options.deposit()).sign(bytes); });
  await page.addInitScript(({ identity, address, walletName }) => {
    Object.assign(window, { __FLOFI_PRIVY_E2E_IDENTITY__: identity });
    localStorage.setItem('flofi.language', 'EN');
    const api = window as unknown as { signFixture: (message: number[]) => Promise<number[]>; transactionFixture: (bytes: number[]) => Promise<number[]> };
    const chains = ['solana:mainnet'], accounts = [{ address, publicKey: new Uint8Array(32), chains, features: ['solana:signTransaction','solana:signMessage'] }];
    const changes = new Set<(event: { accounts: typeof accounts }) => void>();
    const provider = { name: walletName, version: '1.0.0', icon: 'data:image/svg+xml;base64,PHN2Zy8+', chains, accounts, features: {
      'standard:connect': { version: '1.0.0', connect: async () => ({ accounts }) },
      'standard:events': { version: '1.0.0', on(_: string, cb: (event: { accounts: typeof accounts }) => void) { changes.add(cb); return () => changes.delete(cb); } },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy',0], async signTransaction({ transaction, account, chain }: { transaction: Uint8Array; account: { address: string }; chain: string }) {
        if (chain !== chains[0] || account.address !== address) throw Error('WRONG_WALLET');
        return [{ signedTransaction: Uint8Array.from(await api.transactionFixture(Array.from(transaction))) }];
      } },
      'solana:signMessage': { version: '1.0.0', async signMessage({ message }: { message: Uint8Array }) {
        const signature = Uint8Array.from(await api.signFixture(Array.from(message)));
        // P01: the person switches the wallet's account while the ownership message is still open (MetaMask re-selects in place).
        const next = (window as unknown as { __switchOnProof?: string }).__switchOnProof;
        if (next && new TextDecoder().decode(message).includes(' wants you to sign in with your Solana account:')) {
          accounts.splice(0, 1, { ...accounts[0]!, address: next });
          for (const cb of changes) cb({ accounts });
        }
        return [{ signedMessage: message, signature }];
      } },
    } };
    Object.assign(window, { disconnectFixture: () => { for (const cb of changes) cb({ accounts: [] }); } });
    const register = (api: { register: (wallet: unknown) => void }) => api.register(provider);
    window.addEventListener('wallet-standard:app-ready', event => register((event as CustomEvent).detail));
    window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }));
  }, { identity, address: wallet.owner, walletName: options.walletName ?? 'Phantom' });
  const started = Date.now();
  await page.goto(E2E_APP_ORIGIN + '/login');
  await browserWallet(page).waitFor();
  const ready = Date.now();
  if (options.email) await emailCode(page, options.email);
  else await browserWallet(page).click();
  await opened;
  console.info('Login fixture ms', { initialize: ready - started, walletAndSession: Date.now() - ready });
  if (process.env.CLOAK_E2E_DEBUG) console.info('[session]', session.map(cookie => [cookie.name, cookie.value.length, /^[\x21-\x7e]*$/.test(cookie.value)]));
  expect(session.some(cookie => cookie.value)).toBe(true);
  await ctx.addCookies(session.filter(cookie => cookie.value).map(cookie => ({ ...cookie, url: ORIGIN, httpOnly: true, secure: true, sameSite: 'Lax' as const })));
  /** P01: a later email sign-in to the same account in this browser (every session and wallet-proof cookie cleared first: a new visit; only
   * the visitor's answer to the Privacy & Memory notice is kept, as a returning browser keeps it). */
  const signInAgain = async () => {
    if (!options.email) throw Error('EMAIL_SIGN_IN_ONLY');
    const notice = (await ctx.cookies()).filter(cookie => cookie.name === PRIVACY_NOTICE_COOKIE);
    await ctx.clearCookies();
    await ctx.addCookies(notice);
    session.length = 0;
    opened = new Promise<void>(resolve => { signedIn = resolve; });
    await page.goto(E2E_APP_ORIGIN + '/login');
    await emailCode(page, options.email);
    await opened;
    await ctx.addCookies(session.filter(cookie => cookie.value).map(cookie => ({ ...cookie, url: ORIGIN, httpOnly: true, secure: true, sameSite: 'Lax' as const })));
  };
  return Object.assign(() => ({ prompts, transactions }), { signInAgain });
}
/** The email code sign-in through the Privy stand-in (its fixed valid code). */
async function emailCode(page: Page, email: string) {
  await (await signInMethod(page, 'Email')).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel(/Enter the 6-digit code/).fill('135790');
  await page.getByRole('button', { name: 'Verify and continue' }).click();
}
/** A document loaded at one of the paths whose policy allows the private reads, with the fixture wallet connected through the product's selector. */
async function open(page: Page, path: '/app' | '/app/dashboard' | '/app/automations', walletName = 'Phantom') {
  await page.goto(path);
  await page.getByRole('button', { name: 'Connect Wallet', exact: true }).click();
  await chooseWallet(page, walletName, 'Solana');
}
/**
 * P01: an email account has no Solana wallet in the header, so the person connects one where private mode asks for it (the privacy icon's
 * access step), as in production. Connection only: nothing is signed, proven or linked by it.
 */
/** The last press goes straight to the wallet when it is not linked yet (BUILD-FLOFI-PRODUCT-FIX-009, P05); `before` runs right before it. */
async function connectForPrivateMode(page: Page, walletName: string, origin = ORIGIN, before?: () => Promise<unknown>) {
  await page.goto(origin + '/app');
  await page.locator('[data-private-entry]').click();
  await page.locator('[data-private-access]').getByRole('button', { name: 'Connect Solana wallet', exact: true }).click();
  await chooseWallet(page, walletName, 'Solana');
  await expect(page.locator('[data-cloak-access]')).toHaveCount(0);
  await before?.();
  await page.locator('[data-private-entry]').click();
}
/** The disposable loopback database the sign-in harness uses (P01 reads what an ownership verification persisted, and seeds accounts). */
async function withAccounts<T>(work: (store: ReturnType<typeof createAccountStore>, query: <R>(sql: string, values?: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T> {
  // Seeds only the suite's own disposable loopback database (the web server's loopback guard does not cover this worker process).
  const url = new URL(process.env.FLOFI_E2E_DATABASE_URL ?? 'invalid:');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !/^\/flofi_e2e_/.test(url.pathname)) throw Error('CLOAK_E2E_NEEDS_LOOPBACK_DISPOSABLE_DATABASE');
  const database = createDatabase({ connectionString: url.href, maxConnections: 1 });
  // The app's own tenant for this variant (a staging Preview has its branch tenant), so seeded accounts are the ones its sign-in reaches.
  try {
    const tenant = deploymentTenant(process.env);
    await ensureTenant(database, tenant);
    return await work(createAccountStore(database, tenant), async (sql, values = []) => (await database.query(sql, values)).rows as never);
  }
  finally { await database.close(); }
}
/** An existing FloFi account of `email`, from before this visit (onboarding finished, no session left open). */
async function existingEmailAccount(email: string): Promise<string> {
  return withAccounts(async store => {
    const signed = await store.signIn({ kind: 'email', subject: email, label: email });
    await store.setOnboarding(signed.accountId, 'completed');
    await store.revokeSession(signed);
    return signed.accountId;
  });
}
/** Where FloFi keeps `address` for any account: sign-in identities and saved wallets (P01 asserts what verification persisted). */
const heldBy = (address: string) => withAccounts(async (_, query) => ({
  identities: await query<{ account_id: string; kind: string }>('SELECT account_id, kind FROM flofi_account_identities WHERE subject=$1 ORDER BY kind', [address]),
  wallets: await query<{ account_id: string; origin: string }>('SELECT account_id, origin FROM flofi_account_wallets WHERE address=$1', [address]) }));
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

async function fixtures(page: Page, wallet: ReturnType<typeof createMockedSolanaWallet>, deposit?: Awaited<ReturnType<typeof replayDeposit>>) {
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
  const spl: bigint[] = [];
  let indexed = false;
  await ctx.route(sdk.CLOAK_PRODUCTION_RELAY_URL + '/note-index/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'access-control-allow-origin': ORIGIN };
    if (deposit && !indexed) {
      const pool = deposit.mint === sdk.NATIVE_SOL_MINT ? leaves : spl;
      const note = deposit.note(pool.length);
      if (note) {
        indexed = true; items.push(note);
        pool.push(BigInt('0x' + Buffer.from(note.comm0).toString('hex')));
      }
    }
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
    if (deposit && method === 'sendTransaction') return route.continue();
    if (method === 'flofiReadPass') return reply('x'.repeat(43));
    const headers = await route.request().allHeaders(), linked = /^[\w-]{32}$/.test(headers['x-flofi-linked-read'] ?? '');
    // The route's contract: a read carries the shared pass and no session, or the person's explicit linked-read choice with the session.
    expect(linked ? !headers['x-flofi-read-pass'] && !!headers.cookie : headers['x-flofi-read-pass'] === 'x'.repeat(43) && !headers.cookie).toBe(true);
    if (state.mode === 'wall' && !linked) return route.fulfill({ status: 401, json: { error: { message: 'Protected deployment', code: '401' } } });
    state.reads[linked ? 'linked' : 'pass']++;
    if (state.mode === 'fail') return route.fulfill({ status: 403, json: { id, jsonrpc: '2.0', error: { code: 403, message: 'Access forbidden' } } });
    const response = deposit?.rpc(method, params);
    if (response !== undefined) return reply(response);
    if (method === 'getGenesisHash') return reply(GENESIS);
    if (method === 'getSlot') return reply(context.slot);
    if (method === 'getTokenAccountsByOwner') return reply({ context, value: [] });
    if (method === 'getBalance') return reply({ context, value: state.lamports });
    if (method === 'getMinimumBalanceForRentExemption') return reply((128 + params[0]) * 2_575);
    const account = (data: string) => ({ data: [data,'base64'], executable: false, lamports: 1, owner: sdk.CLOAK_PROGRAM_ID, rentEpoch: 0, space: Buffer.from(data, 'base64').length });
    if (method === 'getAccountInfo') {
      if (deposit && params[0] === deposit.merkleTree)
        return reply({ context, value: account(await treeAccount(deposit.mint === sdk.NATIVE_SOL_MINT ? leaves : spl)) });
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
      treeAccount(tree === solTree ? leaves : tree === brsTree ? brsLeaves : tree === deposit?.merkleTree ? spl : [])))).map(account) });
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
  const shown = receive.locator('[data-private-address]');
  await expect(shown).toHaveText(/^cloak_/);
  // P03 (BUILD-CLOAK-AUTHORIZATION-HOTFIX-001): no card of its own inside the Portfolio's container, one truncated line, two icon actions.
  expect(await receive.evaluate(node => { const style = getComputedStyle(node); return [style.borderTopWidth, style.backgroundColor]; }))
    .toEqual(['0px', 'rgba(0, 0, 0, 0)']);
  expect(await shown.evaluate(node => [getComputedStyle(node).whiteSpace, node.scrollHeight <= node.clientHeight + 1])).toEqual(['nowrap', true]);
  const full = (await shown.textContent())!;
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => {
    (window as unknown as { __copied?: string }).__copied = text; } } }); });
  await receive.getByRole('button', { name: 'Copy full private address' }).click();
  expect(await page.evaluate(() => (window as unknown as { __copied?: string }).__copied)).toBe(full);
  await expect(receive.getByRole('status')).toHaveText('Private address copied');
  const qr = receive.getByRole('button', { name: 'Show private address QR' });
  await qr.click();
  await expect(receive.getByRole('img', { name: 'Private address QR' })).toBeVisible();
  await expect(receive.getByRole('button', { name: 'Hide private address QR' })).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByText(/Share this address to receive private payments/)).toHaveCount(0);
  await expect(panel.getByRole('form', { name: 'Private operation' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Batch payments', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /Authorize in wallet|^Review$/ })).toHaveCount(0);
  await expect(panel.getByText(/To deposit, send, withdraw or swap, open Chat and choose Private mode/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('portfolio-private-overview-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(shown).toBeVisible();
  // A phone truncates the start only: the address's last characters stay in view.
  expect(await shown.locator('span').first().evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  await expect(shown.locator('span').last()).toHaveText(full.slice(-8));
  // The page scrolls inside its frame and starts at its top, where a phone has the address under the fold.
  await shown.scrollIntoViewIfNeeded();
  await expect(shown.locator('span').last()).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: test.info().outputPath('portfolio-private-overview-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });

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
async function managedAccount(page: Page, google: string) {
  const ctx = page.context();
  await ctx.route('**/*', route => new URL(route.request().url()).origin === MANAGED_ORIGIN ? route.continue() : route.abort('blockedbyclient'));
  await ctx.routeWebSocket('**', socket => { void socket.close(); });
  const prompts = await managedDriver(page, MANAGED_ORIGIN);
  await ctx.addInitScript(google => {
    Object.assign(window, { __FLOFI_PRIVY_E2E_IDENTITY__: { google } });
    localStorage.setItem('flofi.language', 'EN');
  }, google);
  await page.goto(MANAGED_ORIGIN + '/login');
  await (await signInMethod(page, 'Google')).click();
  await expect(page).toHaveURL(/\/(app|onboarding\/wallets)$/);
  await page.goto(MANAGED_ORIGIN + '/onboarding/wallets?create=1');
  const card = page.locator('section[data-ecosystem="solana"]');
  const create = card.getByRole('button', { name: /Create wallet/ });
  const owner = card.locator('[data-wallet-address]').first();
  await expect.poll(async () => await owner.count() > 0 || await create.isEnabled()).toBe(true);
  if (!await owner.count()) await create.click();
  await expect(owner).toBeVisible();
  return { prompts, wallet: (await owner.getAttribute('data-wallet-address'))! };
}
test('FloFi Wallet: managed account confirmation, deposit review binding and refusal before signing', async ({ page }) => {
  const { prompts, wallet } = await managedAccount(page, 'e2e-cloak-depositor');
  await page.goto(MANAGED_ORIGIN + '/app/dashboard');
  const manifest: { node: Record<string, { exportedName: string }> } = JSON.parse(await readFile(new URL('../.next/server/server-reference-manifest.json', import.meta.url), 'utf8'));
  const action = (name: string) => Object.keys(manifest.node).find(key => manifest.node[key]!.exportedName === name)!;
  const result = await page.evaluate(async ({ wallet, review, gate, setup, other }) => {
    const call = async (id: string, args: unknown[]) => {
      const response = await fetch(location.pathname, { method: 'POST', headers: { accept: 'text/x-component', 'next-action': id }, body: JSON.stringify(args) });
      if (!response.ok) throw Error('REVIEW_ACTION_UNAVAILABLE');
      const body = await response.text();
      const value = body.match(/^1:("[a-f0-9]{64}"|null|\{"ok":false,"code":"[A-Z_]+"\})$/m);
      if (!value) throw Error('UNEXPECTED_REVIEW_RESPONSE');
      return JSON.parse(value[1]!) as unknown;
    };
    const plan = { id: 'b'.repeat(32), wallet, asset: 'SOL', amount: '10000000', commitment: '1'.repeat(64), feeLimit: '1200000', expiresAt: Date.now() + 60_000 };
    const receipt = await call(review, [plan]);
    return { reviewed: typeof receipt === 'string', otherWallet: await call(review, [{ ...plan, wallet: other }]), countedForSol: await call(review, [{ ...plan, setup: true }]),
      badWire: await call(gate, [plan, receipt, 'AA==']), changed: await call(gate, [{ ...plan, amount: '20000000' }, receipt, 'AA==']), table: await call(setup, [plan, receipt, 'AA==']) };
  }, { wallet, review: action('floFiDepositReview'), gate: action('floFiDepositSigningGate'), setup: action('floFiDepositSetupGate'), other: createMockedSolanaWallet().owner });
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): each refusal names its fixed code, and a SOL deposit never has a lookup table to sign.
  const refused = (code: string) => ({ ok: false, code });
  expect(result).toEqual({ reviewed: true, otherWallet: null, countedForSol: null, badWire: refused('CLOAK_WALLET_DEPOSIT_UNSUPPORTED'), changed: refused('CLOAK_REVIEW_CHANGED'),
    table: refused('CLOAK_LOOKUP_TABLE_REQUIRED') });
  expect(prompts()).toBe(0);
});

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): "Send privately" on the public Send card was a native modal, which covers every other window of the page: FloFi Wallet's
 * confirmation opened under it, where nobody could press it. The stand-in's window is an ordinary element of the page, as Privy's is, so it is covered the same way.
 * The balance read that follows an unlock cannot run on this loopback origin (the SDK refuses it), so the journey ends once the account is unlocked.
 */
test('FloFi Wallet: the private send card keeps the confirmation in reach on desktop and phone, and gives the Canvas back', async ({ page }) => {
  const { prompts } = await managedAccount(page, 'e2e-cloak-sender');
  await page.goto(MANAGED_ORIGIN + '/app');
  await revealCanvas(page);
  await addStep(page, 'Send');
  const send = page.locator('.build-flow-surface .composer-card').last();
  await send.getByRole('button', { name: 'Select source token', exact: true }).click();
  await chooseActionNetwork(page, 'Solana');
  await page.getByRole('dialog', { name: 'Select a token', exact: true }).getByRole('button', { name: 'Hide token picker', exact: true }).click();
  const opener = send.getByRole('button', { name: 'Send privately', exact: true }), app = page.locator('#appv2-main');
  const card = page.getByRole('dialog', { name: 'Send privately', exact: true }), confirmation = page.getByRole('dialog', { name: 'Privy confirmation (MOCKED)', exact: true });
  const unlock = card.getByRole('button', { name: 'Unlock private account', exact: true });
  for (const [layout, width, height] of [['desktop', 1280, 800], ['phone', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await opener.click();
    await unlock.click();
    await expect(confirmation).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`private-send-confirmation-${layout}.png`), animations: 'disabled' });
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await expect(card.getByRole('alert')).toContainText("Signature declined. Try again whenever you're ready.");
    // The confirmation took the focus with it. The Canvas behind stays out of reach and hears no key, and one Escape closes the card, back where it was opened.
    await expect(app).toHaveAttribute('inert', '');
    await page.keyboard.press('Delete');
    await expect(opener).toBeAttached();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(app).not.toHaveAttribute('inert');
    await expect(opener).toBeFocused();
  }
  expect(prompts()).toBe(0);
  await opener.click();
  await unlock.click();
  for (const signed of [1, 2]) {
    await confirmation.getByRole('button', { name: 'Approve' }).click();
    await expect.poll(prompts).toBe(signed);
  }
  await expect(card.getByRole('button', { name: 'Lock', exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Back to public card', exact: true }).click();
  await expect(card).toHaveCount(0);
  await expect(opener).toBeFocused();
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

/**
 * BUILD-FLOFI-CLOAK-FINAL-POLISH-001 (P02): a private card's surface and border in each execution state. The surface stays the private dark
 * paper (#11151F) in every state; the border carries the public Canvas's state colors in the private palette.
 */
const PRIVATE_LOOK = { surface: 'rgb(17, 21, 31)', active: 'rgb(147, 166, 255)', wallet: 'rgb(147, 166, 255)', attention: 'rgb(245, 185, 74)',
  done: 'rgb(74, 222, 128)', failed: 'rgb(255, 138, 128)' } as const;
const cardLook = (card: Locator) => card.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.borderTopColor]; });
/** A card and the 16 px around it (its state border, ring and badge sit on and outside its edge). */
async function shotAround(page: Page, card: Locator, name: string) {
  const box = (await card.boundingBox())!;
  await page.screenshot({ path: test.info().outputPath(name), animations: 'disabled',
    clip: { x: Math.max(0, box.x - 16), y: Math.max(0, box.y - 24), width: box.width + 32, height: box.height + 40 } });
}
async function expectPrivateLook(card: Locator, state: Exclude<keyof typeof PRIVATE_LOOK, 'surface'>) {
  await expect(card).toHaveAttribute('data-execution', state);
  // The border eases into its state color (220 ms).
  await expect.poll(() => cardLook(card)).toEqual([PRIVATE_LOOK.surface, PRIVATE_LOOK[state]]);
}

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
  // P02: the withdrawal card's cascade in every execution state the private workflow sets (the attribute only: nothing is executed here).
  // The card is selected, as the current step is while it runs: its state color wins over the selection ring, on the dark surface.
  const withdrawal = cards.last();
  await withdrawal.locator('.composer-action-name').click();
  await expect(withdrawal).toHaveClass(/\bactive\b/);
  for (const state of ['active', 'wallet', 'attention', 'done', 'failed'] as const) {
    await withdrawal.evaluate((node, value) => node.setAttribute('data-execution', value), state);
    await expectPrivateLook(withdrawal, state);
    await expect(withdrawal.locator('.composer-action-name')).toHaveCSS('color', 'rgb(244, 245, 247)');
    if (state === 'attention' || state === 'done')
      await shotAround(page, withdrawal, `withdrawal-${state === 'done' ? 'confirmed' : 'pending'}.png`);
  }
  // Hovering an executing card that is not selected keeps its state border (the Canvas's hover border is for idle cards).
  await cards.first().locator('.composer-action-name').click();
  await expect(withdrawal).not.toHaveClass(/\bactive\b/);
  await withdrawal.hover();
  await expectPrivateLook(withdrawal, 'failed');
  await withdrawal.evaluate(node => node.removeAttribute('data-execution'));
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
  // P02 (BUILD-CLOAK-AUTHORIZATION-HOTFIX-001): the Canvas as it is before the Review opens: its viewport's size, React Flow's pan and zoom and
  // the card's place on screen. The floating Review must change none of them, open or closed.
  const flow = mode.locator('.react-flow').first();
  const canvasState = async () => ({ size: await flow.evaluate(node => [node.clientWidth, node.clientHeight]),
    view: await mode.locator('.react-flow__viewport').first().evaluate(node => (node as HTMLElement).style.transform),
    card: await card.evaluate(node => { const box = node.getBoundingClientRect(); return [Math.round(box.x), Math.round(box.y), Math.round(box.width)]; }) });
  const closed = await canvasState();
  // Later in the test the footer's own status lines come and go by timer (under the page clock), which changes the Canvas's height on their
  // own; there the comparison keeps what a floating Review could change: the width, React Flow's view and the card's horizontal place.
  const across = async () => { const { size, view, card } = await canvasState(); return { width: size[0], view, x: card[0], cardWidth: card[2] }; };
  await simulate.click();
  const review = dock.getByRole('region', { name: 'Review', exact: true });
  const authorize = review.getByRole('button', { name: 'Authorize in wallet' });
  await expect(authorize).toBeEnabled({ timeout: 15_000 });
  // P09: nothing of the Review is drawn inside the card, and the card keeps its size.
  await expect(card.getByRole('region', { name: 'Review', exact: true })).toHaveCount(0);
  if (process.env.CLOAK_E2E_DEBUG) console.info('[card]', before, await height(), JSON.stringify(cardText), JSON.stringify(await card.innerText()));
  expect(await height()).toBeLessThanOrEqual(before);
  await expect(review).toContainText('0.01 SOL');
  // P02: on a wide screen the Review floats over the Canvas's right edge, inside its viewport, and the Canvas keeps its size, view and card.
  expect(await canvasState()).toEqual(closed);
  const [laidFlow, laidDock] = await Promise.all([flow.boundingBox(), dock.boundingBox()]);
  expect(laidDock!.x).toBeGreaterThanOrEqual(laidFlow!.x);
  expect(laidDock!.x + laidDock!.width).toBeLessThanOrEqual(laidFlow!.x + laidFlow!.width + 1);
  expect(laidDock!.y).toBeGreaterThanOrEqual(laidFlow!.y);
  expect(laidDock!.y + laidDock!.height).toBeLessThanOrEqual(laidFlow!.y + laidFlow!.height + 1);
  expect(laidFlow!.x + laidFlow!.width - (laidDock!.x + laidDock!.width)).toBeLessThan(40);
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
  const reopened = await across();
  await simulate.click();
  await expect(authorize).toBeEnabled({ timeout: 15_000 });
  expect(await across()).toEqual(reopened);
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
  await page.setViewportSize({ width: 1440, height: 960 });
  await again.click();
  await expect(review.getByText('Review expired', { exact: true })).toHaveCount(0);
  await expect(authorize).toBeEnabled({ timeout: 15_000 });
  await expect(review).toContainText('0.01 SOL');
  const docked = await across();
  await review.getByRole('button', { name: 'Cancel' }).click();
  await expect(foot.getByRole('button', { name: 'Simulate workflow' })).toBeFocused();
  await expect(card.getByLabel(/Amount/)).toHaveValue('0.01');
  expect(await height()).toBeLessThanOrEqual(before);
  // Closed again: closing the Review moves nothing on the Canvas either.
  await expect.poll(across).toEqual(docked);
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
});

/** The relay's viewing-key challenge: answered, so a deposit's authorization reaches the wallet (whose fixture declines it: nothing is signed). */
const relayChallenge = (page: Page) => page.context().route(sdk.CLOAK_PRODUCTION_RELAY_URL + '/viewing-key/challenge', async route => {
  const { user_pubkey: owner, viewing_key: key } = route.request().postDataJSON() as { user_pubkey: string; viewing_key: string };
  const nonce = crypto.randomUUID();
  await route.fulfill({ headers: { 'access-control-allow-origin': '*' },
    json: { data: { nonce, expires_in_seconds: 120, message: ['CLOAK_VIEWING_KEY_REGISTER', owner, nonce, key.toLowerCase()].join('\n') } } });
});
/** The ghost has already completed verification. Deposits stay in private Chat unless Canvas is requested. */
async function privateDeposit(page: Page, request = 'Deposit 0.01 SOL into my private balance') {
  const mode = page.locator('[data-private-mode]'), prompt = mode.locator('[data-private-chat]');
  await expect(prompt).toHaveCount(1);
  await expect(mode.locator('[data-canvas="open"]')).toHaveCount(0);
  await prompt.fill(request); await prompt.press('Enter');
  const chat = mode.getByRole('log', { name: 'Conversation' });
  const form = chat.getByRole('form', { name: 'Private operation' });
  await expect(form.getByLabel(/Amount/)).toHaveValue('0.01', { timeout: 15_000 });
  await expect(form.locator('[data-deposit-wallet], [data-deposit-wallet-verify], a[href*="login"]')).toHaveCount(0);
  return { chat, form, review: chat.getByRole('region', { name: 'Review', exact: true }) };
}
const NOTHING_HELD = { identities: [], wallets: [] };

// BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): the production journey. An existing account signs in by EMAIL, so the Solana wallet connected
// next is not one of its principals (the earlier suites all signed in with the wallet itself, which links it at sign-in and hid this defect).
// The deposit offers no Review or Authorize until that wallet proves ownership; the proof is a sign-in message, never a transaction.
for (const walletName of ['MetaMask', 'Phantom'] as const) test(`P01 ${walletName}: an email account verifies a new Solana wallet once, and the deposit's authorization then reaches the wallet`, async ({ page }) => {
  // Two sign-ins, two private-mode entries and the whole deposit journey in one test: three times the default limit (nothing is waited for).
  test.slow();
  const email = `cloak-${walletName.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}@flofi-e2e.test`, accountId = await existingEmailAccount(email);
  const wallet = createMockedSolanaWallet();
  const stats = await login(page, wallet, 0, { email, walletName, proof: { decline: [1] } });
  const state = await fixtures(page, wallet);
  state.fund();
  await connectForPrivateMode(page, walletName);
  // Connected in the browser (and next unlocking the Cloak account) is not linked to the FloFi account.
  expect(await heldBy(wallet.owner)).toEqual(NOTHING_HELD);
  // The ghost's press asks the wallet itself, with nothing to read or press before it. Declined, it links nothing and says so.
  const step = page.locator('[data-private-access] [data-deposit-wallet="verify"]');
  await expect(step.getByText('Verification declined. Wallet not linked.')).toBeVisible({ timeout: 15_000 });
  expect(proofs).toBe(1);
  expect(await heldBy(wallet.owner)).toEqual(NOTHING_HELD);
  await expect(page.locator('[data-private-mode], [data-canvas="open"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Review|Authorize in wallet/ })).toHaveCount(0);
  expect(stats()).toEqual({ prompts: 0, transactions: 0 });
  for (const [layout, width, height] of [['desktop', 1440, 960], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await step.scrollIntoViewIfNeeded();
    await expect(step.getByRole('button', { name: 'Verify and link' })).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(`deposit-wallet-verify-${walletName.toLowerCase()}-${layout}.png`), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  const verify = step.getByRole('button', { name: 'Verify and link' });
  // A double click asks the wallet once.
  await verify.dblclick();
  await expect(page.locator('[data-private-mode] [data-private-chat]')).toBeVisible({ timeout: 15_000 });
  await expect(step).toHaveCount(0);
  const { chat, form, review } = await privateDeposit(page);
  expect(proofs).toBe(2);
  // Only the two unlock messages. No registration or transaction.
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
  expect(relayPrompts).toBe(0);
  // Persisted to exactly this account as an external wallet record (public metadata only): not a sign-in identity, removable from its wallets.
  expect(await heldBy(wallet.owner)).toEqual({ identities: [], wallets: [{ account_id: accountId, origin: 'EXTERNAL' }] });
  await expect(form.getByRole('button', { name: 'Review', exact: true })).toBeEnabled();
  await expect(form.locator('[data-deposit-wallet]')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath(`deposit-wallet-linked-${walletName.toLowerCase()}.png`), animations: 'disabled' });
  // Simulate, then the explicit authorization. The gate now accepts the wallet and the wallet is asked (its fixture declines).
  await relayChallenge(page);
  await form.getByRole('button', { name: 'Review', exact: true }).click();
  const authorize = review.getByRole('button', { name: 'Authorize in wallet' });
  await expect(authorize).toBeEnabled({ timeout: 15_000 });
  await expect(review).toContainText('0.01 SOL');
  await authorize.dblclick();
  await expect(review.getByText("Signature declined. Try again whenever you're ready.")).toBeVisible({ timeout: 15_000 });
  expect(relayPrompts).toBe(1);
  await expect(chat.getByText(/not linked to your FloFi account/)).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath(`deposit-authorization-reached-${walletName.toLowerCase()}.png`), animations: 'disabled' });
  expect(proofs).toBe(2);
  expect(stats()).toEqual({ prompts: 2, transactions: 0 });
  // A new visit: every cookie gone, email sign-in again. The wallet stays linked and is never asked to prove ownership again.
  await stats.signInAgain();
  await page.goto('/app');
  // The wallet this browser connected is restored without a prompt; private mode starts from its icon again.
  await page.locator('[data-private-entry]').click();
  const again = await privateDeposit(page);
  await expect(again.form.getByRole('button', { name: 'Review', exact: true })).toBeEnabled({ timeout: 15_000 });
  await expect(again.form.locator('[data-deposit-wallet]')).toHaveCount(0);
  await again.form.getByRole('button', { name: 'Review', exact: true }).click();
  await expect(again.review.getByRole('button', { name: 'Authorize in wallet' })).toBeEnabled({ timeout: 15_000 });
  expect(proofs).toBe(2);
  // Two more unlock messages, or none when this device restored the private account: never an ownership proof or a transaction.
  expect([2, 4]).toContain(stats().prompts);
  expect(stats().transactions).toBe(0);
});

/** P06: the ghost's panel hangs from the ghost inside the window, its title and Close share one line, and nothing in it is cut or runs past its edge. */
async function expectPanelFits(page: Page) {
  const problems = await page.locator('[data-private-panel]').evaluate(panel => {
    const box = panel.getBoundingClientRect(), ghost = panel.parentElement!.querySelector('[data-private-entry]')!.getBoundingClientRect(), found: string[] = [];
    const [title, close] = [...panel.firstElementChild!.children].map(child => child.getBoundingClientRect());
    if (Math.abs(box.right - ghost.right) > 1 || box.top < ghost.bottom || box.top > ghost.bottom + 12) found.push('not hung from the ghost');
    if (box.left < 0 || box.right > innerWidth || box.bottom > innerHeight) found.push('outside the window');
    if (Math.abs((title!.top + title!.bottom) / 2 - (close!.top + close!.bottom) / 2) > 1) found.push('title and Close on different lines');
    for (const control of panel.lastElementChild!.querySelectorAll('button, a')) { const own = control.getBoundingClientRect(); if (own.left < box.left + 12 || own.right > box.right - 12 || own.bottom > box.bottom - 8) found.push(`${control.textContent} leaves the panel`); }
    for (const part of [panel, panel.lastElementChild!]) if (part.scrollWidth > part.clientWidth + 1) found.push('scrolls sideways');
    return found;
  });
  expect(problems).toEqual([]);
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-009 (P05): reported with MetaMask on Solana: the ghost opened a panel with only "Check again". Production's ledger had reached
 * 0047 and the gate accepted only 0046. This suite's database now stands where production's does. Beside it: every answer that is not about the wallet
 * says what happened, and the retry asks the server again, one question at a time, for the FloFi session, private mode and the wallet's link.
 */
test('P05 MetaMask on Solana: private mode opens on production’s schema; an answer that never came, is unavailable or needs a sign-in says so and its retry asks again', async ({ page }) => {
  const wallet = createMockedSolanaWallet(), email = `ghost-${crypto.randomUUID().slice(0, 8)}@flofi-e2e.test`;
  await existingEmailAccount(email);
  // Each time the answer is that this wallet is not linked yet, the wallet is asked at once: declined here, it links nothing.
  const stats = await login(page, wallet, 0, { email, walletName: 'MetaMask', proof: { decline: [1, 2] } });
  await fixtures(page, wallet);
  // Only the ghost's own question to the server: the account's scope and this wallet, nothing else.
  let asked = 0, answer: 'fail' | 'wait' | 'pass' = 'fail', release = () => {};
  const question = new RegExp(`^\\["[A-Za-z0-9_-]{32}","${wallet.owner}"\\]$`);
  await page.context().route(ORIGIN + '/app', async route => {
    const request = route.request();
    if (request.method() !== 'POST' || !request.headers()['next-action'] || !question.test(request.postData() ?? '')) return route.fallback();
    asked++;
    if (answer === 'fail') return route.abort('failed');
    if (answer === 'wait') await new Promise<void>(resolve => { release = resolve; });
    return route.fallback();
  });
  await connectForPrivateMode(page, 'MetaMask');
  const access = page.locator('[data-private-access]'), panel = access.getByRole('group', { name: 'Private mode', exact: true }), ghost = page.locator('[data-private-entry]');
  const retry = panel.getByRole('button', { name: 'Check again', exact: true });
  await expect(panel.locator('[data-deposit-wallet="unreachable"]')).toHaveText(/^FloFi did not answer\.Check again$/);
  await expect(ghost).toHaveAttribute('aria-expanded', 'true');
  for (const [layout, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]] as const) for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await expectPanelFits(page);
    await page.screenshot({ path: test.info().outputPath(`ghost-unreachable-${layout}-${theme}.png`), animations: 'disabled' });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await page.setViewportSize({ width: 1440, height: 900 });
  // Four quick presses are one question, said while it runs; the answer then opens the real step for this wallet.
  answer = 'wait';
  const before = asked;
  await retry.evaluate(button => { for (let i = 0; i < 4; i++) (button as HTMLButtonElement).click(); });
  await expect(panel.getByText('Checking wallet…', { exact: true })).toBeVisible();
  await expect(retry).toHaveAttribute('aria-busy', 'true');
  expect(asked).toBe(before + 1);
  answer = 'pass'; release();
  await expect(panel.locator('[data-deposit-wallet="verify"]').getByRole('button', { name: 'Verify and link' })).toBeEnabled({ timeout: 15_000 });
  await expect(retry).toHaveCount(0);
  await expectPanelFits(page);
  // Private mode itself not served (production's gate reads the database; a Preview's does not): said as such, again when it still is, and it recovers.
  if (process.env.VERCEL_ENV === 'production') {
    const table = (from: string, to: string) => withAccounts((_, query) => query(`ALTER TABLE ${from} RENAME TO ${to}`));
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await table('flofi_account_privacy_records', 'flofi_account_privacy_records_away');
    try {
      await ghost.click();
      await expect(panel.locator('[data-deposit-wallet="unavailable"]')).toHaveText(/^Private mode is unavailable right now\.Check again$/);
      await retry.click();
      await expect(panel).toContainText('Still unavailable.');
    } finally { await table('flofi_account_privacy_records_away', 'flofi_account_privacy_records'); }
    await retry.click();
    await expect(panel.locator('[data-deposit-wallet="verify"]')).toBeVisible({ timeout: 15_000 });
  }
  // The FloFi session ended after this page loaded: signing in is the step, and it returns here. A retry could not change it, so none is offered.
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await page.context().clearCookies();
  await ghost.click();
  await expect(panel.locator('[data-deposit-wallet="signed_out"]')).toHaveText(/^Your FloFi session ended\.Sign in to FloFi$/);
  await expect(panel.getByRole('link', { name: 'Sign in to FloFi', exact: true })).toHaveAttribute('href', '/login?returnTo=%2Fapp');
  await expect(retry).toHaveCount(0);
  await expectPanelFits(page);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(ghost).toBeFocused();
  // The wallet was asked only when its link was the question, once each time, and never for a transaction. Nothing was linked.
  expect(proofs).toBe(process.env.VERCEL_ENV === 'production' ? 2 : 1);
  expect(await heldBy(wallet.owner)).toEqual(NOTHING_HELD);
  expect(stats()).toEqual({ prompts: 0, transactions: 0 });
});

test('P01: a wallet another FloFi account holds is never linked here, and a recent proof is reused instead of asking again', async ({ page }) => {
  const wallet = createMockedSolanaWallet();
  const other = await existingEmailAccount(`cloak-holder-${crypto.randomUUID().slice(0, 8)}@flofi-e2e.test`);
  await withAccounts(store => store.linkIdentity(other, { kind: 'solana', subject: wallet.owner, label: null }));
  const email = `cloak-elsewhere-${crypto.randomUUID().slice(0, 8)}@flofi-e2e.test`;
  await existingEmailAccount(email);
  const stats = await login(page, wallet, 0, { email, walletName: 'MetaMask' });
  const state = await fixtures(page, wallet);
  state.fund();
  await connectForPrivateMode(page, 'MetaMask');
  const chat = page.locator('[data-private-mode]');
  await expect(chat).toHaveCount(0);
  // Said only after that wallet's own proof, which the ghost's press asked for.
  const step = page.locator('[data-private-access]').locator('[data-deposit-wallet="verify"]');
  const verify = step.getByRole('button', { name: 'Verify and link' });
  const elsewhere = step.getByText(/This wallet belongs to another FloFi account\. FloFi never moves a wallet between accounts\./);
  await expect(elsewhere).toBeVisible({ timeout: 15_000 });
  expect(proofs).toBe(1);
  expect(await heldBy(wallet.owner)).toEqual({ identities: [{ account_id: other, kind: 'SOLANA' }], wallets: [] });
  await expect(chat.getByRole('button', { name: 'Authorize in wallet' })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('deposit-wallet-elsewhere.png'), animations: 'disabled' });
  // Asking again within the proof's freshness reuses this browser's server-verified proof: the same refusal, and no new signature.
  await verify.click();
  await expect(verify).toBeEnabled({ timeout: 15_000 });
  await expect(elsewhere).toBeVisible();
  expect(proofs).toBe(1);
  // The ghost itself always asks the wallet: a recent proof never links with nothing to confirm.
  await page.locator('[data-private-access]').getByRole('button', { name: 'Close', exact: true }).click();
  await page.locator('[data-private-entry]').click();
  await expect.poll(() => proofs, { timeout: 15_000 }).toBe(2);
  await expect(elsewhere).toBeVisible({ timeout: 15_000 });
  expect(await heldBy(wallet.owner)).toEqual({ identities: [{ account_id: other, kind: 'SOLANA' }], wallets: [] });
  expect(relayPrompts).toBe(0);
  expect(stats()).toEqual({ prompts: 0, transactions: 0 });
});

test('P01: a wallet that never answers the ownership request is said so, without a second request', async ({ page }) => {
  // A real 30-second wait for the wallet (the page clock is left alone) after sign-in and before unlock: the longer limit keeps CI load from timing it out.
  test.slow();
  const wallet = createMockedSolanaWallet();
  const email = `cloak-silent-${crypto.randomUUID().slice(0, 8)}@flofi-e2e.test`;
  await existingEmailAccount(email);
  const stats = await login(page, wallet, 0, { email, walletName: 'MetaMask', proof: { hang: 1 } });
  const state = await fixtures(page, wallet);
  state.fund();
  await connectForPrivateMode(page, 'MetaMask');
  const chat = page.locator('[data-private-mode]');
  await expect(chat).toHaveCount(0);
  const access = page.locator('[data-private-access]'), step = access.locator('[data-deposit-wallet="verify"]'), ghost = page.locator('[data-private-entry]');
  // Feedback at once, in the ghost's own line, and it stays busy: another press cannot send another request.
  await expect(access.getByRole('status').first()).toHaveText('Confirm to link MetaMask', { timeout: 15_000 });
  await expect(ghost).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => proofs).toBe(1);
  await ghost.evaluate(button => (button as HTMLButtonElement).click());
  await expect(step).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('deposit-wallet-asked.png'), animations: 'disabled' });
  // After 30 seconds without an answer (real time: the page's own clock is left alone), the panel opens and says so.
  await expect(step.getByText('Your wallet has not answered yet.', { exact: true })).toBeVisible({ timeout: 40_000 });
  await page.screenshot({ path: test.info().outputPath('deposit-wallet-no-answer.png'), animations: 'disabled' });
  expect(proofs).toBe(1);
  // Stop waiting: no dead end and no reload. The late answer would be ignored; Verify is offered again.
  await step.getByRole('button', { name: 'Stop waiting' }).click();
  await expect(step.getByText('Verification did not finish.', { exact: true })).toBeVisible();
  await expect(step.getByRole('button', { name: 'Verify and link' })).toBeEnabled();
  expect(await heldBy(wallet.owner)).toEqual(NOTHING_HELD);
  await expect(chat.getByRole('button', { name: 'Authorize in wallet' })).toHaveCount(0);
  expect(relayPrompts).toBe(0);
  expect(stats()).toEqual({ prompts: 0, transactions: 0 });
});

test('P01: a wallet switched during verification is never linked in its place', async ({ page }) => {
  const wallet = createMockedSolanaWallet(), next = createMockedSolanaWallet();
  const email = `cloak-switch-${crypto.randomUUID().slice(0, 8)}@flofi-e2e.test`;
  await existingEmailAccount(email);
  const stats = await login(page, wallet, 0, { email, walletName: 'MetaMask' });
  const state = await fixtures(page, wallet);
  state.fund();
  await connectForPrivateMode(page, 'MetaMask', ORIGIN, () => page.evaluate(address => { Object.assign(window, { __switchOnProof: address }); }, next.owner));
  const chat = page.locator('[data-private-mode]');
  await expect(chat).toHaveCount(0);
  await expect.poll(() => proofs).toBe(1);
  await expect(page.locator('[data-private-access]').getByText(/Account or wallet changed|Your wallet switched accounts/))
    .toBeVisible({ timeout: 15_000 });
  await expect(chat).toHaveCount(0);
  await expect(page.locator('[data-deposit-wallet-linked]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Authorize in wallet' })).toHaveCount(0);
  expect(await heldBy(wallet.owner)).toEqual(NOTHING_HELD);
  expect(await heldBy(next.owner)).toEqual(NOTHING_HELD);
  expect(stats().transactions).toBe(0);
  expect(relayPrompts).toBe(0);
});

// The stand-in is restricted to literal loopback. Exercise the real Next reauthentication action here, before SDK recovery.
async function installEmailSession(page: Page, email: string, ageSeconds: number) {
  const now = new Date(Date.now() - ageSeconds * 1000);
  const session = await withAccounts(store => store.signIn({ kind: 'email', subject: email, label: email }, now));
  const issuer = new URL(process.env.VERCEL_ENV === 'production' ? 'https://flofi.xyz' : MANAGED_ORIGIN);
  const secure = issuer.protocol === 'https:';
  const value = sealAccountSession({ FLOFI_SESSION_SECRET: process.env.FLOFI_CLOAK_TEST_SESSION! }, session, issuer.host, now);
  await page.context().addCookies([{ name: sessionCookieName(ACCOUNT_SESSION_COOKIE, secure), value, url: MANAGED_ORIGIN,
    httpOnly: true, secure, sameSite: 'Lax' }]);
}

for (const changed of [false, true]) test('P01: stale email session, declined code and ' + (changed ? 'changed account' : 'same-account return'), async ({ page }) => {
  const wallet = createMockedSolanaWallet(), email = `access-${crypto.randomUUID().slice(0, 8)}@flofi-e2e.test`;
  const accountId = await existingEmailAccount(email);
  const stats = await login(page, wallet, 0, { email, managedOrigin: true, walletName: 'MetaMask', proof: { decline: [1] } });
  await installEmailSession(page, email, ACCOUNT_REAUTH_SECONDS + 30);
  await connectForPrivateMode(page, 'MetaMask', MANAGED_ORIGIN);
  const draft = page.getByPlaceholder('e.g. swap 50 USDC for ETH on Base');
  await draft.fill('preserve the current draft');
  const access = page.locator('[data-private-access]');
  await access.getByRole('button', { name: 'Confirm my account' }).click();
  const code = access.getByLabel('Email code'), submit = access.getByRole('button', { name: 'Confirm', exact: true });
  await code.fill('000000'); await submit.click();
  await expect(access.getByRole('alert')).toHaveText('Could not confirm. Try again.');
  expect(proofs).toBe(0);
  if (changed) {
    const other = `access-other-${crypto.randomUUID().slice(0, 8)}@flofi-e2e.test`;
    await existingEmailAccount(other);
    await installEmailSession(page, other, 0);
  }
  await code.fill('135790'); await submit.click();
  if (changed) {
    await expect(access.getByText('Account or wallet changed. Open private mode again.')).toBeVisible();
    await expect(access.locator('[data-deposit-wallet-verify]')).toHaveCount(0);
    expect(await heldBy(wallet.owner)).toEqual(NOTHING_HELD);
    expect(proofs).toBe(0);
  } else {
    // The account confirmed, the wallet is asked at once (declined here, to see that nothing else on the page changed).
    const verify = access.getByRole('button', { name: 'Verify and link' });
    await expect(verify).toBeEnabled();
    expect(proofs).toBe(1);
    await expect(draft).toHaveValue('preserve the current draft');
    await verify.click();
    await expect.poll(() => heldBy(wallet.owner)).toEqual({ identities: [], wallets: [{ account_id: accountId, origin: 'EXTERNAL' }] });
    expect(proofs).toBe(2);
  }
  expect(page.context().pages()).toHaveLength(1);
  await expect(page).toHaveURL(MANAGED_ORIGIN + '/app');
  await expect(page.locator('[data-canvas="open"]')).toHaveCount(0);
  expect(stats().transactions).toBe(0);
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

for (const [walletName, asset, fault] of [
  ['MetaMask', 'SOL', 'none'], ['Phantom', 'USDC', 'none'],
  ['Phantom', 'SOL', 'simulation'], ['MetaMask', 'SOL', 'wallet'], ['Phantom', 'SOL', 'registration'],
  ['MetaMask', 'SOL', 'relay'], ['Phantom', 'SOL', 'preparation'], ['MetaMask', 'SOL', 'lost'],
] as const) test(`P02 complete deposit ${walletName} ${asset} ${fault}`, async ({ page }) => {
  test.slow();
  const wallet = createMockedSolanaWallet();
  let replay: ReturnType<typeof replayDeposit>;
  const stats = await login(page, wallet, 0, { walletName, deposit: () => replay });
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', event => {
    console.info('Blocked directive', event.effectiveDirective, event.blockedURI.split(':')[0]?.replace(/[^a-z]/g, '').slice(0, 6));
  }));
  page.on('console', message => { if (message.text().startsWith('Blocked directive ')) console.info(message.text()); });
  const deposit = await (replay = replayDeposit(page, wallet, asset, fault));
  await fixtures(page, wallet, deposit);
  await relayChallenge(page);
  await open(page, '/app', walletName);
  await page.locator('[data-private-entry]').click();
  const mode = page.locator('[data-private-mode]'), prompt = mode.locator('[data-private-chat]').first();
  const amount = asset === 'SOL' ? '0.013706794' : '2';
  await prompt.fill('Deposit ' + amount + ' ' + asset); await prompt.press('Enter');
  await mode.getByRole('button', { name: 'Open canvas' }).click();
  const card = mode.locator('.react-flow__node-privateStep .composer-card').first();
  await expect(card.getByLabel(/Amount/)).toHaveValue(amount);
  await mode.locator('[data-private-foot]').getByRole('button', { name: 'Simulate workflow' }).click();
  const dock = mode.locator('[data-private-dock]');
  await expect(dock).toContainText(amount + ' ' + asset);
  await card.getByRole('status').first().evaluate(status => {
    const start = performance.now();
    new MutationObserver(() => console.info('Deposit phase', status.textContent, Math.round(performance.now() - start)))
      .observe(status, { subtree: true, childList: true, characterData: true });
  });
  page.on('console', message => { if (message.text().startsWith('Deposit phase ')) console.info(message.text()); });
  // P01/P02: every execution state the card shows while it runs, in order.
  await card.evaluate(node => {
    const seen: (string | null)[] = (window as unknown as { cardStates: (string | null)[] }).cardStates = [];
    new MutationObserver(() => seen.push(node.getAttribute('data-execution'))).observe(node, { attributes: true, attributeFilter: ['data-execution'] });
  });
  await dock.getByRole('button', { name: 'Authorize in wallet' }).dblclick();
  try {
    await expect(dock.getByRole('button', { name: 'Close', exact: true }).or(card.getByRole('status').getByText('Deposit confirmed')).first()).toBeVisible({ timeout: 125_000 });
  } finally { console.info('Deposit replay stages', deposit.events.join(' ')); }
  console.info('Stage durations', await dock.locator('[data-private-timings] > div').allTextContents());
  await page.screenshot({ path: test.info().outputPath('private-result.png'), animations: 'disabled' });
  // Each failing stage keeps its own code instead of one generic "nothing was sent".
  const code = { simulation: 'CLOAK_SIMULATION_FAILED', registration: 'CLOAK_REGISTRATION_FAILED', relay: 'CLOAK_QUOTE_FAILED',
    preparation: 'CLOAK_PREPARATION_FAILED', lost: 'CLOAK_FINALITY_PENDING' }[fault as string];
  if (code) await expect(dock.locator('[data-private-timings]')).toContainText(code);
  if (fault === 'wallet') await expect(dock).toContainText(/declined|recusou|rejected/i);
  // P02: confirmed is green, an outcome still to be confirmed amber, a refusal red, each on the private dark surface; it ran blue before that.
  const final = fault === 'none' ? 'done' : fault === 'lost' ? 'attention' : 'failed';
  await expectPrivateLook(card, final);
  expect(await page.evaluate(() => (window as unknown as { cardStates: (string | null)[] }).cardStates)).toContain('active');
  // The public badge in the private palette: the state's color on the dark paper, never a light status fill.
  const badge = card.locator('.canvas-execution-badge');
  await expect(badge).toHaveAttribute('data-visual', final);
  expect(await badge.evaluate(node => { const style = getComputedStyle(node); return [style.backgroundColor, style.color]; }))
    .toEqual([PRIVATE_LOOK.surface, PRIVATE_LOOK[final]]);
  if (fault === 'none' || fault === 'lost') await shotAround(page, card, `deposit-${fault === 'none' ? 'confirmed' : 'pending'}.png`);
  // P03: no execution bar above the Canvas. "Check outcome", "New workflow" and the outcome are the floating Review panel's, drawn once.
  const bar = mode.locator('.private-workflow-tools'), outcome = dock.locator('[data-private-outcome]');
  await expect(bar.getByRole('button', { name: /^(Check outcome|New workflow)$/ })).toHaveCount(0);
  await expect(mode.getByRole('button', { name: 'Check outcome', exact: true })).toHaveCount(fault === 'lost' ? 1 : 0);
  await expect(mode.getByRole('button', { name: 'New workflow', exact: true })).toHaveCount(fault === 'none' || fault === 'lost' ? 1 : 0);
  if (fault === 'none') {
    // The finalized Review stays in the panel (its outcome and stage timings) beside the completion and "New workflow", both in view.
    await expect(dock.locator('[data-private-timings]')).toHaveCount(1);
    await expect(outcome).toContainText('Steps finalized.');
    await expect(outcome.getByRole('button', { name: 'New workflow', exact: true })).toBeEnabled();
    await expect(outcome.getByRole('button', { name: 'New workflow', exact: true })).toBeInViewport();
    await expect(dock.getByRole('button', { name: 'Close', exact: true })).toBeInViewport();
  }
  if (fault === 'lost') {
    await expect(outcome.getByRole('button', { name: 'Check outcome', exact: true })).toBeEnabled();
    await expect(outcome.getByRole('button', { name: 'New workflow', exact: true })).toBeVisible();
    // Closing the Review keeps the panel and its recovery: the reserved step is still checked from there, never repeated.
    await dock.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dock.locator('[data-private-timings]')).toHaveCount(0);
    await expect(outcome).toBeVisible();
    await expect(outcome).toContainText('Step reserved until its outcome is confirmed.');
    await outcome.getByRole('button', { name: 'Check outcome', exact: true }).click();
    await expect(outcome).toContainText('Still waiting for confirmation.');
    await expectPrivateLook(card, 'attention');
    await page.screenshot({ path: test.info().outputPath('private-recovery-panel.png'), animations: 'disabled' });
  }
  expect(relayPrompts).toBe(1);
  expect(stats().transactions).toBe(['none','wallet','lost'].includes(fault) ? 1 : 0);
  expect(deposit.submitted).toBe(['none','lost'].includes(fault) ? 1 : 0);
  if (fault === 'none') {
    await expect(card).toContainText(/Finalized|Deposit confirmed/);
    await page.screenshot({ path: test.info().outputPath('private-result-panel.png'), animations: 'disabled' });
    // The result section stays in view at the panel's foot on a phone too, where the panel stacks under the Canvas.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await outcome.scrollIntoViewIfNeeded();
    await expect(outcome.getByRole('button', { name: 'New workflow', exact: true })).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath('private-result-panel-mobile.png'), animations: 'disabled' });
    await page.setViewportSize(desktop);
    await mode.getByRole('button', { name: 'Close canvas' }).click();
    await prompt.fill('private balance'); await prompt.press('Enter');
    // BUILD-FLOFI-UX-POLISH-001 (P02): six significant digits, never more than is held, and the exact amount one press away.
    const held = mode.getByRole('row', { name: new RegExp('^' + asset) }).first();
    if (asset === 'SOL') { await expect(held).toContainText('0.0137067'); await expect(held).not.toContainText(amount); await held.getByRole('button', { name: /Show exact value$/ }).click(); }
    await expect(held).toContainText(amount);
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002: "Automatic within limits" on Solana, from the owner's first click to a settled payment or swap, on disposable PostgreSQL with schema 51, the real scheduler,
 * queue, executor and official Privy SDK. The ledger, Jupiter and Privy are in-memory doubles (MOCKED evidence); the Privy one evaluates FloFi's policy itself, instruction by instruction.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { certifiedForwardHistory, createPostgresWorkQueue, createWorker, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Logger } from '@defi-workflow-engine/cloud-runtime';
import { compileMessageV0, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, serializeMessageV0, serializeTransaction, toBase64, unsignedTransactionBytes, type SolanaInstruction } from '@defi-workflow-engine/reference-compiler';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createAccountStore } from '../accounts/account-store.ts';
import { evaluateRule } from '../automations/evaluator.ts';
import { NO_LIMITS } from '../automations/limits.ts';
import { automationLogger } from '../automations/log.ts';
import { createPgAutomationStore } from '../automations/pg-store.ts';
import type { PriceSource } from '../automations/price-source.ts';
import { createTestAuthenticator } from '../passkeys/passkey.test-harness.ts';
import { fromB64url } from '../passkeys/webauthn.ts';
import { typedId } from '../platform/ids.ts';
import { readAnchor } from './anchor-idl.ts';
import { policyOf, type AutomationWalletScope } from './automation-wallet.ts';
import { accountOf, accountsOf, MAX_UNIT_PRICE, mostUnits, readRoute, readRun, isSolanaCall, SOL_MINT, SOLANA_CHAIN, solanaInstructions, TOKEN_ACCOUNT_RENT, transferSol, transferToken } from './automation-wallet-solana.ts';
import { solanaDouble, TABLE, USDC_MINT, USDT_MINT } from './automation-wallet-solana.test-harness.ts';
import { instructionPolicyAllows, privyDouble, solanaKey, type SolanaDoubleWallet } from './automation-wallet.test-harness.ts';
import type { DelegationConfig } from './config.ts';
import { delegationHandlers, executorDeps } from './executor-runtime.ts';
import type { ExecutorDeps } from './executor.ts';
import { JUPITER_FIXTURE } from './jupiter-route.fixture.ts';
import { JUPITER_ROUTE_IDL } from './jupiter-route-idl.ts';
import { privyWalletAdmin } from './privy-wallet-admin.ts';
import { privyWalletSigner } from './privy-wallet-signer.ts';
import { delegationRuntime, jupiterOf, transportFor, walletAdapterOf } from './runtime.ts';
import { createDelegationService } from './service.ts';

const ORIGIN = 'http://localhost:3999', tenantId = 'default', BASE = 'eip155:8453', silent = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, child: () => silent } as unknown as Logger;
const usdc = (n: number) => BigInt(n) * 1_000_000n, sol = 10n ** 9n, PAYEE = solanaKey().address;
let t: TestDatabase;
beforeEach(async () => {
  t = await createTestDatabase({ migrated: false });
  await migrate(t.db, [...await loadMigrations(), ...await Promise.all(certifiedForwardHistory(false).map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })))]);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
});
afterEach(async () => { await t.drop(); });

async function setup(options: { readonly chains?: readonly string[]; readonly swaps?: boolean } = {}) {
  let clock = new Date('2026-11-02T08:00:00Z');
  const now = () => clock, db: Database = t.db, privy = privyDouble(() => Math.floor(clock.getTime() / 1000)), chain = solanaDouble(), lines: string[] = [], log = (event: string, fields: Readonly<Record<string, unknown>>) => { lines.push(JSON.stringify({ event, ...fields })); };
  const account = await createAccountStore(db, tenantId).signInPrivy({ privyUser: 'did:privy:person01', identities: [], method: 'google' });
  const config: DelegationConfig = { enabled: true, tenantId, mode: 'MOCKED_HARNESS', harnessUrl: null, rpc: {}, passkeyOrigin: ORIGIN, mainnetChains: [], wallets: { open: true, chains: options.chains ?? [BASE, SOLANA_CHAIN], signerId: privy.signerId, swaps: options.swaps ?? true }, signer: { kind: 'none' }, executor: true, hosted: false };
  const hook: { rpc: null | ((method: string, params: readonly unknown[]) => Promise<unknown> | undefined) } = { rpc: null };
  const seams = { rpc: (id: string) => id === SOLANA_CHAIN ? (method: string, params: readonly unknown[]) => hook.rpc?.(method, params) ?? chain.rpc(method, params) : null, jupiter: chain.jupiter, walletAdmin: privyWalletAdmin(privy.app, privy.transport), walletSigner: privyWalletSigner(privy.app, () => privy.authorizationKey, privy.transport), now };
  const rt = delegationRuntime(config, { db, tenantId }, seams), automations = createPgAutomationStore(db, tenantId);
  const service = createDelegationService({ config, observable: () => true, accountId: account.accountId, db, store: rt.store, automations, signer: null, walletAdapter: walletAdapterOf(config, seams), jupiter: jupiterOf(config, seams), transport: (id, purpose) => transportFor(config, id, purpose, seams), now, newId: typedId, log });
  const deps = executorDeps(rt, log) as ExecutorDeps; expect(deps).not.toHaveProperty('code');
  const main = solanaKey(), owner = { namespace: 'solana' as const, address: main.address }, passkey = createTestAuthenticator({ credentialId: randomBytes(32) }), price: PriceSource = { id: 'fixture', maxAgeMs: 3_600_000, assets: ['SOL'], observe: async () => ({ ok: false, code: 'PRICE_SOURCE_OFF' }) };
  const evaluator = { store: automations, price, log: automationLogger({ info: () => undefined, warn: () => undefined }), now, newId: (p: 'occ') => typedId(p), reserves: async () => ({ state: 'OPEN' as const }) };
  const asked = await service.passkeyOptions(owner), registered = passkey.register(fromB64url(asked.challenge), ORIGIN, 'localhost'), passkeyId = (await service.passkeyRegister(owner, { ...registered, challenge: asked.challenge, label: 'Key' })).passkeyId;
  const source = (action: unknown = send(), terms: Record<string, unknown> = {}, automation: Record<string, unknown> = {}) => ({ version: 1, automation: { version: 1, kind: 'SCHEDULED_DCA', name: 'Rent', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' }, action, limits: NO_LIMITS, expiresAt: null, ...automation },
    terms: { budget: { amount: '100', period: 'MONTH' }, maxExecutionsPerPeriod: null, maxNetworkFee: '0.01', expiresAt: '2026-12-31T00:00:00Z', ...terms } });
  async function enroll(src: unknown = source(), given?: SolanaDoubleWallet) {
    const wallet = given ?? privy.createSolanaWallet(), g = await service.wallets.prepare(owner, { accessToken: privy.accessToken(), source: src, walletAddress: wallet.address, passkeyId }), e = g.enrollment as { message: string; policyId: string };
    const signature = '0x' + Buffer.from(wallet.key.sign(new TextEncoder().encode(e.message))).toString('hex');
    await expect(service.wallets.complete(owner, g.grantId, { signature })).rejects.toThrow('AUTOMATION_SIGNER_NOT_ADDED');
    privy.addSigner(wallet.address, e.policyId);
    return { grant: await service.wallets.complete(owner, g.grantId, { signature }), wallet, policyId: e.policyId, message: e.message };
  }
  async function authorize(src: unknown = source(), enrolled?: Awaited<ReturnType<typeof enroll>>) {
    const x = enrolled ?? await enroll(src), created = await service.wallets.create(owner, { source: src, grantId: x.grant.grantId }), review = await service.authorizationReview(owner, created.authorizationId);
    await service.authorizationSign(owner, created.authorizationId, review.revision, passkey.assert(fromB64url(review.challenge), ORIGIN, 'localhost'));
    return { ...x, ...created, review };
  }
  async function trigger(ruleId: string) { const rule = (await automations.ruleById(ruleId))!; if (rule.nextEvaluationAt && rule.nextEvaluationAt > clock) clock = new Date(rule.nextEvaluationAt.getTime() + 30_000); return evaluateRule(evaluator, ruleId); }
  async function drain(rounds = 1): Promise<void> {
    const queue = createPostgresWorkQueue({ db, ownerId: 'w', tenantId }), worker = createWorker({ queue: { ...queue, claim: limit => queue.claim(limit, ['delegation.execute']) }, handlers: delegationHandlers(deps) as never, logger: silent, workerId: 'w', concurrency: 4 });
    for (let i = 0; i < rounds; i++) { await db.query(`UPDATE work_items SET available_at = now() WHERE kind = 'delegation.execute' AND state = 'READY'`); while (await worker.drainOnce()) { /* until empty */ } }
  }
  const history = async () => (await service.overview(owner)).executions, budget = async (id: string) => (await service.overview(owner)).authorizations.find(a => a.authorizationId === id)!.budget[0]!.periods[0]!;
  return { config, privy, chain, hook, rt, automations, service, deps, main, owner, passkeyId, source, enroll, authorize, trigger, drain, history, budget, lines, evaluator, now, set: (at: string) => { clock = new Date(at); } };
}
const send = (patch: Record<string, unknown> = {}) => ({ kind: 'PLAN', strategy: { version: 1, action: 'transfer', network: 'solana', asset: 'USDC', amount: '25', recipient: PAYEE, ...patch } });
/** 60 USDC for one SOL in the double. */
const buy = (patch: Record<string, unknown> = {}) => ({ kind: 'ROUTE', asset: 'SOL', side: 'BUY', network: 'solana', amount: '25', slippageBps: 50, ...patch });
const least = { minimumReceived: '0.3' };

describe('payments', { timeout: 60_000 }, () => {
  it('pays a token on each due date, opens the payee\'s account once, and the owner signs nothing more', async () => {
    const s = await setup(), a = await s.authorize(); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) });
    expect(a.message).toContain(`Owner: ${s.owner.address}\nAutomation wallet: ${a.wallet.address}`); expect(a.review.manifest).toMatchObject({ maxNetworkFee: '0.01', feeSymbol: 'SOL', recipients: [`${SOLANA_CHAIN}:${PAYEE}`] });
    await s.trigger(a.ruleId); await s.drain(2);
    expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', code: null, steps: [{ state: 'RECONCILED', network: 'Solana', spent: [{ symbol: 'USDC', amount: '25' }] }] }); expect(s.chain.tokens(PAYEE, USDC_MINT)).toBe(usdc(25));
    const step = (await s.rt.store.steps((await s.history())[0]!.executionId))[0]!; expect(step.reconciliation).toMatchObject({ evidence: { payer: a.wallet.address, accountRent: TOKEN_ACCOUNT_RENT.toString() } }); expect(step.submission).toMatchObject({ from: a.wallet.address });
    await s.trigger(a.ruleId); await s.drain(2); expect(s.chain.tokens(PAYEE, USDC_MINT)).toBe(usdc(50)); expect(s.privy.control.signatures).toBe(2); expect(await s.budget(a.authorizationId)).toMatchObject({ spent: '50', remaining: '50' });
    expect(s.lines.join('\n')).not.toMatch(new RegExp(`${s.privy.authorizationKey.slice(0, 24)}|${PAYEE}|${a.wallet.address}`));
  });
  it('pays SOL, and says apart when the wallet is short of the amount or of the fee', async () => {
    const s = await setup(), src = s.source(send({ asset: 'SOL', amount: '0.5' }), { budget: { amount: '1', period: 'MONTH' } }), a = await s.authorize(src);
    for (const [lamports, code] of [[sol / 4n, 'AUTOMATION_WALLET_BALANCE_LOW'], [sol / 2n + 1_000n, 'AUTOMATION_WALLET_FEE_LOW']] as const) { s.chain.fund(a.wallet.address, lamports); await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code }); }
    s.chain.fund(a.wallet.address, sol); await s.trigger(a.ruleId); await s.drain(2); expect((await s.history())[0]!.state).toBe('SETTLED'); expect(s.chain.lamports(PAYEE)).toBe(sol / 2n);
    expect(await s.service.wallets.funds(s.owner, a.grant.grantId)).toMatchObject({ symbol: 'SOL', single: true, feeSymbol: 'SOL', executionsFunded: 0, maxNetworkFee: '0.01', keep: '0.01089088' });
    // The amount and the fee alone are not enough: the network takes no wallet left with less than it needs to exist.
    for (const [lamports, runs] of [[sol / 2n + sol / 100n, 0], [sol / 2n + sol / 100n + 890_880n, 1]] as const) { s.chain.fund(a.wallet.address, lamports); expect((await s.service.wallets.funds(s.owner, a.grant.grantId)).executionsFunded).toBe(runs); }
  });
  it('is not stopped by SOL somebody sent to an account that is not open yet, nor by a node that is a block behind', async () => {
    const s = await setup(), a = await s.authorize(); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); s.chain.gift(accountOf(PAYEE, USDC_MINT), 900_000n); s.chain.state.unseen = 1;
    await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]!.state).toBe('RUNNING'); await s.drain(2); expect((await s.history())[0]!.state).toBe('SETTLED'); expect(s.chain.tokens(PAYEE, USDC_MINT)).toBe(usdc(25));
    // The same with the wrapped account of a sale, which only exists inside the transaction.
    const b = await s.authorize(s.source(buy({ side: 'SELL', amount: '0.5' }), { budget: { amount: '1', period: 'MONTH' }, minimumReceived: '25' })); s.chain.fund(b.wallet.address, sol); s.chain.gift(accountOf(b.wallet.address, SOL_MINT), 900_000n);
    await s.trigger(b.ruleId); await s.drain(2); expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', authorizationId: b.authorizationId }); expect(s.chain.tokens(s.owner.address, USDC_MINT)).toBe(usdc(30));
  });
  it('pays nothing into an account its owner lost, nor to an address that is not a wallet', async () => {
    const s = await setup(), a = await s.authorize(), thief = solanaKey().address, stolen = accountOf(PAYEE, USDC_MINT); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); s.chain.take(PAYEE, USDC_MINT, thief);
    await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]!.state).toBe('BLOCKED'); expect(s.privy.control.signatures).toBe(0); expect(s.chain.has(stolen)).toBe(true);
    s.chain.open(thief, USDT_MINT); s.hook.rpc = (method, params) => method === 'getMultipleAccounts' && (params[0] as string[]).includes(PAYEE) ? s.chain.rpc(method, [(params[0] as string[]).map(k => k === PAYEE ? accountOf(thief, USDT_MINT) : k), params[1]]) : undefined;
    await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SOLANA_TRANSFER_RECIPIENT_IS_TOKEN_ACCOUNT' });
  });
  it('is held to the fee its owner signed', async () => {
    const s = await setup(), a = await s.authorize(s.source(send(), { maxNetworkFee: '0.0001' })); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) });
    await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'NETWORK_FEE_ABOVE_CAP' }); expect(s.privy.control.signatures).toBe(0);
  });
});

describe('swaps through Jupiter', { timeout: 60_000 }, () => {
  it('previews the canonical deduction but cannot enroll or record a payment with an unbound fee', async () => {
    const s = await setup(), src = s.source(buy({ amount: '100' }), least);
    s.set('2026-12-01T10:00:00Z');
    vi.stubEnv('FLOFI_PLATFORM_FEE_ACCOUNTING_FROM', '2026-11-30T00:00:00Z');
    vi.stubEnv('FLOFI_PLATFORM_FEE_COLLECTION', 'on');
    vi.stubEnv('FLOFI_PLATFORM_FEE_POLICY_APPROVAL', 'test-003');
    vi.stubEnv('FLOFI_PLATFORM_FEE_TREASURY_EVM', '0x52908400098527886E0F7030069857D2E4169EE7');
    vi.stubEnv('FLOFI_PLATFORM_FEE_TREASURY_SOLANA', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU');
    try {
      const preview = await s.service.wallets.preview(s.owner, src);
      expect(preview).toEqual({ ok: false, automation: null, problem: 'AUTOMATION_WALLET_SWAPS_OFF', estimate: { symbol: 'USDC', fee: '0.8', net: '99.2' } });
      await expect(s.enroll(src)).rejects.toThrow('AUTOMATION_WALLET_SWAPS_OFF');
      expect(s.privy.policies.size).toBe(0);
      expect(s.privy.control.signatures).toBe(0);
      expect((await t.db.query('SELECT 1 FROM platform_fee_ledger')).rows).toHaveLength(0);
      expect((await s.service.wallets.preview(s.owner, s.source())).ok).toBe(true);
    } finally { vi.unstubAllEnvs(); }
  });
  it('buys SOL into the owner\'s own wallet at the price of the moment', async () => {
    const s = await setup(), src = s.source(buy(), least), seen = await s.service.wallets.preview(s.owner, src);
    expect(seen).toMatchObject({ ok: true, automation: { credited: true, recipient: s.owner.address, feeSymbol: 'SOL', bought: { symbol: 'SOL', now: '0.4', most: '0.398' } } });
    // Jupiter is asked for a price, not told whose it is.
    expect(s.chain.asked).toHaveLength(1); expect(JSON.stringify(s.chain.asked)).not.toContain(s.owner.address);
    // A ceiling written from what the screen says lets the run go, and there is no figure where no route was read.
    expect(Number(seen.networkFeeNow)).toBeGreaterThan(0.002); Object.assign(src.terms, { maxNetworkFee: seen.networkFeeNow });
    const a = await s.authorize(src); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); s.chain.fund(s.owner.address, sol);
    await s.trigger(a.ruleId); await s.drain(2);
    expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ spent: [{ symbol: 'USDC', amount: '25' }], received: [{ symbol: 'SOL', amount: '0.4' }] }] }); expect(s.chain.lamports(s.owner.address)).toBe(sol + 4n * sol / 10n);
    s.chain.state.price[USDC_MINT] = 14_000_000n; await s.trigger(a.ruleId); await s.drain(2); expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ received: [{ amount: '0.35' }] }] });
    expect(s.lines.join('\n')).not.toMatch(new RegExp(`${s.owner.address}|${a.wallet.address}|25000000`));
    expect(s.chain.asked.at(-1)).toMatchObject({ dexes: 'Whirlpool,Raydium CLMM,Raydium CP,Meteora DLMM', dynamicSwap: 'false', transactionVersion: '0', nativeDestinationAccount: s.owner.address });
  });
  it('sells SOL when its price is met, wrapping it only inside the transaction, also where somebody opened that account first', async () => {
    const s = await setup(), a = await s.authorize({ version: 1, automation: { version: 1, name: 'Sell high', kind: 'PRICE_TRIGGER', timezone: 'UTC', action: buy({ side: 'SELL', amount: '0.5' }), limits: NO_LIMITS, expiresAt: null, condition: { type: 'PRICE_ABOVE', asset: 'SOL', threshold: '50', checkEveryMinutes: 15 } }, terms: { budget: { amount: '1', period: 'MONTH' }, maxExecutionsPerPeriod: null, maxNetworkFee: '0.01', expiresAt: '2026-12-31T00:00:00Z', minimumReceived: '25' } });
    s.chain.fund(a.wallet.address, 2n * sol); let priceUsd = '40'; Object.assign(s.deps, { priceHolds: async () => Number(priceUsd) > 50 });
    Object.assign(s.evaluator.price, { observe: async (asset: string, now: Date) => ({ ok: true, observation: { asset, priceUsd, observedAt: now.toISOString(), receivedAt: now.toISOString(), source: 'FIXTURE', evidence: 'MOCKED', provenance: {} } }) });
    await s.trigger(a.ruleId); await s.drain(); expect(s.privy.control.signatures).toBe(0);
    s.chain.open(a.wallet.address, SOL_MINT); priceUsd = '60'; await s.trigger(a.ruleId); await s.drain(2);
    expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ spent: [{ symbol: 'SOL', amount: '0.5' }], received: [{ symbol: 'USDC', amount: '30' }] }] });
    expect(s.chain.tokens(s.owner.address, USDC_MINT)).toBe(usdc(30)); expect(s.chain.has(accountOf(a.wallet.address, SOL_MINT))).toBe(false);
  });
  it('stops under the owner\'s minimum, on a route that is not this swap, and when Jupiter does not answer waits without signing', async () => {
    const s = await setup(), a = await s.authorize(s.source(buy(), least)); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) });
    s.chain.state.price[USDC_MINT] = 11_000_000n; await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SWAP_BELOW_MINIMUM' });
    s.chain.state.price[USDC_MINT] = 16_000_000n; const honest = s.deps.jupiter!;
    Object.assign(s.deps, { jupiter: async (q: Record<string, string>) => { const b = await honest(q) as { swapInstruction: { accounts: { pubkey: string }[] } }; b.swapInstruction.accounts[7]!.pubkey = PAYEE; return b; } }); await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'JUPITER_ROUTE_UNEXPECTED' });
    Object.assign(s.deps, { jupiter: async () => { throw new Error('JUPITER_UNAVAILABLE'); } }); await s.trigger(a.ruleId); await s.drain(2); expect((await s.history())[0]!.state).toBe('RUNNING'); expect(s.privy.control.signatures).toBe(0);
    Object.assign(s.deps, { jupiter: honest }); await s.drain(2); expect((await s.history())[0]!.state).toBe('SETTLED');
    // A key it refuses is not an outage: the run ends with that reason instead of holding the next ones for a day.
    Object.assign(s.deps, { jupiter: async () => { throw new Error('JUPITER_UNAVAILABLE', { cause: new Error('JUPITER_HTTP_401') }); } }); await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'JUPITER_KEY_REFUSED' });
  });
  it('says when only the slippage falls under the minimum, and stores a route of large lookup tables', async () => {
    const s = await setup(), near = await s.authorize(s.source(buy(), { minimumReceived: '0.399' })); s.chain.fund(near.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) });
    await s.trigger(near.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SWAP_SLIPPAGE_BELOW_MINIMUM' });
    const a = await s.authorize(s.source(buy(), least)), fill = (n: number) => Array.from({ length: n }, () => solanaKey().address); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); s.chain.fund(s.owner.address, sol);
    // Two whole tables, with what the route uses at the end of each, and the addresses the policy reads in them too.
    s.chain.state.table = [s.owner.address, SOL_MINT, '11111111111111111111111111111111', ...fill(251), USDC_MINT]; s.chain.state.second = [...fill(255), 'D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf'];
    await s.trigger(a.ruleId); await s.drain(2); const run = (await s.history())[0]!; expect(run).toMatchObject({ state: 'SETTLED', authorizationId: a.authorizationId });
    const { tables } = (await s.rt.store.steps(run.executionId))[0]!.submission as unknown as { tables: Record<string, string[]> }; expect(Object.values(tables).flat().filter(Boolean).sort()).toEqual(['11111111111111111111111111111111', 'D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf', USDC_MINT].sort()); expect(JSON.stringify(tables).length).toBeLessThan(2_000);
  });
  it('asks once more for a route the price left, and never needs more SOL than the run itself does', async () => {
    const s = await setup(), a = await s.authorize(s.source(buy(), least)), honest = s.deps.jupiter!; let asked = 0; s.chain.fund(s.owner.address, sol); s.chain.open(a.wallet.address, SOL_MINT);
    // A bid of 5,000,000 micro-lamports: about 0.0015 SOL for what this uses, 0.007 for the most a run may ask for.
    Object.assign(s.deps, { jupiter: async (q: Record<string, string>) => { asked += 1; const b = await honest(q) as { computeBudgetInstructions: { data: string }[] }; b.computeBudgetInstructions[0]!.data = toBase64(Uint8Array.from([3, 0x40, 0x4b, 0x4c, 0, 0, 0, 0, 0])); if (asked === 1) s.chain.state.price[USDC_MINT] = 15_000_000n; return b; } });
    s.chain.fund(a.wallet.address, 4_500_000n, { [USDC_MINT]: usdc(100) }); s.chain.open(a.wallet.address, SOL_MINT);
    await s.trigger(a.ruleId); await s.drain(2); expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ received: [{ amount: '0.375' }] }] }); expect(asked).toBe(2);
  });
  it('refuses a route that takes more SOL than the run costs', async () => {
    const s = await setup(), a = await s.authorize(s.source(buy(), least)); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); s.chain.state.skim = 5_000_000n;
    await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SIMULATION_REVERTED' }); expect(s.privy.control.signatures).toBe(0);
  });
  it('swaps off leaves payments on', async () => {
    const s = await setup({ swaps: false }); expect((await s.service.wallets.preview(s.owner, s.source(buy(), least))).problem).toBe('AUTOMATION_WALLET_SWAPS_OFF'); expect((await s.service.wallets.preview(s.owner, s.source())).ok).toBe(true);
  });
});

describe('what the permission allows, checked by the policy itself', { timeout: 60_000 }, () => {
  it.each(['SOL', 'USDC'])('two individually permitted %s sends exceed the run. Only the extra whole-message check rejects them', async asset => {
    const s = await setup(), a = await s.authorize(s.source(send({ asset }))), w = a.wallet.address;
    const signer = privyWalletSigner(s.privy.app, () => s.privy.authorizationKey, s.privy.transport);
    const scope = (await s.rt.store.grantById(a.grant.grantId))!.scope as AutomationWalletScope, call = scope.calls[0]!;
    if (!isSolanaCall(call)) throw new Error('EXPECTED_SOLANA_CALL');
    const good = solanaInstructions(call, w, { units: 60_000, price: 1n, missing: new Set() });
    const message = (list: SolanaInstruction[]) => serializeMessageV0(compileMessageV0(w, list, USDT_MINT, {}));
    const ask = (list: SolanaInstruction[]) => signer.signAutomationMessage({ address: w, walletId: a.wallet.id }, message(list), 'r'.repeat(24));
    const policy = s.privy.policies.get(a.policyId), perInstruction = (list: SolanaInstruction[]) =>
      instructionPolicyAllows(policy, toBase64(unsignedTransactionBytes(message(list))), s.now().getTime() / 1000);
    expect(perInstruction(good)).toBe(true);
    expect(readRun(call, w, good)).not.toBeNull();
    for (const extra of [good.at(-1)!, good[0]!]) {
      const bad = [...good, extra];
      expect(perInstruction(bad)).toBe(true);
      expect(readRun(call, w, bad)).toBeNull();
      await expect(ask(bad)).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    }
    const diverted = [...good, transferSol(w, s.owner.address, 1n)];
    expect(perInstruction(diverted)).toBe(false);
    await expect(ask(diverted)).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    expect(s.privy.control.signatures).toBe(0);
    expect(s.chain.state.sends).toBe(0);
    await expect(ask(good)).resolves.toHaveProperty('hash');
  });
  it('signs a run of this grant and refuses every other instruction, account, amount and authority', async () => {
    const s = await setup(), a = await s.authorize(s.source(buy(), least)), w = a.wallet.address, wallet = { walletId: a.wallet.id, address: w }, signer = privyWalletSigner(s.privy.app, () => s.privy.authorizationKey, s.privy.transport), blockhash = USDT_MINT, thief = solanaKey().address, tables = { [TABLE]: [USDC_MINT] }, budget = (code: number, value: bigint, size: number): SolanaInstruction => ({ programId: 'ComputeBudget111111111111111111111111111111', accounts: [], data: Uint8Array.from([code, ...Array.from({ length: size }, (_, i) => Number(value >> BigInt(8 * i) & 255n))]) });
    const scope = (await s.rt.store.grantById(a.grant.grantId))!.scope as AutomationWalletScope, call = scope.calls[0] as Extract<AutomationWalletScope['calls'][number], { kind: 'JUPITER_SWAP' }>, route = (query: Record<string, string>) => s.chain.jupiter(query).then(b => { const ix = (b as { swapInstruction: { programId: string; data: string; accounts: SolanaInstruction['accounts'] } }).swapInstruction; return { ...ix, data: fromBase64(ix.data) }; });
    const query = { inputMint: USDC_MINT, outputMint: SOL_MINT, amount: '25000000', taker: w, slippageBps: '50', nativeDestinationAccount: s.owner.address, transactionVersion: '0' }, swap = await route(query), good = solanaInstructions(call, w, { units: 100_000, price: 1n, missing: new Set([accountOf(w, SOL_MINT)]), swap });
    const ask = (list: readonly SolanaInstruction[], from = tables, payer = w) => signer.signAutomationMessage(wallet, serializeMessageV0(compileMessageV0(payer, list, blockhash, from)), 'a'.repeat(24)), plus = (ix: SolanaInstruction) => [...good, ix], token = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', src = accountOf(w, USDC_MINT), m = (pubkey: string, isSigner = false, isWritable = true) => ({ pubkey, isSigner, isWritable });
    const double = plus(swap), wire = toBase64(unsignedTransactionBytes(serializeMessageV0(compileMessageV0(w, double, blockhash, tables))));
    expect(instructionPolicyAllows(s.privy.policies.get(a.policyId), wire, s.now().getTime() / 1000)).toBe(true);
    expect(readRun(call, w, double)).toBeNull();
    await expect(ask(double)).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    const wrongMint = good.map(ix => ix === swap ? { ...swap, accounts: swap.accounts.map((account, i) => i === 3 ? m(USDT_MINT, false, false) : account) } : ix);
    expect(instructionPolicyAllows(s.privy.policies.get(a.policyId), toBase64(unsignedTransactionBytes(serializeMessageV0(compileMessageV0(w, wrongMint, blockhash, tables)))), s.now().getTime() / 1000)).toBe(true);
    expect(readRun(call, w, wrongMint)).toBeNull();
    await expect(ask(wrongMint)).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    expect(s.privy.control.signatures).toBe(0);
    expect(s.chain.state.sends).toBe(0);
    await expect(ask(good)).resolves.toMatchObject({ hash: expect.stringMatching(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/) });
    const cheap = await (async () => { const before = s.chain.state.price[USDC_MINT]!; s.chain.state.price[USDC_MINT] = 11_000_000n; const ix = await route(query); s.chain.state.price[USDC_MINT] = before; return ix; })();
    const bytes = (at: number, value: number) => { const data = Uint8Array.from(swap.data); data[at] = value; return { ...swap, data }; };
    for (const [why, list] of Object.entries({ 'another recipient': [await route({ ...query, nativeDestinationAccount: thief })], 'more than one run': [await route({ ...query, amount: '25000001' })], 'under the minimum': [cheap], 'more slippage': [await route({ ...query, slippageBps: '51' })], 'a platform fee': [bytes(26, 1)], 'a share of the surplus': [bytes(28, 1)], 'a venue outside the list': [bytes(34, 200)],
      // The quoted amount is counted in units of the bought mint, and SOL ends in a plain wallet: a worthless mint there would make any quote enough.
      'another bought mint': [{ ...swap, accounts: swap.accounts.map((x, i) => i === 4 ? m(USDT_MINT) : x) }], 'another account on the way': [{ ...swap, accounts: swap.accounts.map((x, i) => i === 2 ? m(accountOf(thief, SOL_MINT)) : x) }],
      'a fee bid over the ceiling, alone': [budget(3, MAX_UNIT_PRICE + 1n, 8)], 'more units than a run takes, alone': [budget(2, BigInt(mostUnits(call)) + 1n, 4)], 'any other budget instruction': [budget(1, 262_144n, 4)],
      'another source': [{ ...swap, accounts: swap.accounts.map((x, i) => i === 1 ? m(accountOf(w, USDT_MINT)) : x) }], 'another program with the same bytes': [{ ...swap, programId: thief }], 'a token transfer': plus(transferToken(src, USDC_MINT, accountOf(thief, USDC_MINT), w, 1n, 6)), 'a SOL transfer': plus(transferSol(w, thief, 1n)), approve: plus({ programId: token, accounts: [m(src), m(thief), m(w, true)], data: Uint8Array.from([4, 1, 0, 0, 0, 0, 0, 0, 0]) }),
      'a change of authority': plus({ programId: token, accounts: [m(src), m(w, true)], data: Uint8Array.from([6, 2, 1, ...Buffer.alloc(32, 7)]) }), 'closing to another': plus({ programId: token, accounts: [m(src), m(thief), m(w, true)], data: Uint8Array.of(9) }), 'an account of somebody else': plus({ programId: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', accounts: [m(w, true), m(accountOf(thief, USDC_MINT)), m(thief), m(USDC_MINT), m('11111111111111111111111111111111'), m(token)], data: Uint8Array.of(1) }),
      'a durable nonce': plus({ programId: '11111111111111111111111111111111', accounts: [m(thief), m(thief), m(w, true)], data: Uint8Array.from([4, 0, 0, 0]) }), 'an unknown program': plus({ programId: thief, accounts: [m(w, true)], data: Uint8Array.of(0) }) })) {
      const encoded = toBase64(unsignedTransactionBytes(serializeMessageV0(compileMessageV0(w, list, blockhash, tables))));
      expect(instructionPolicyAllows(s.privy.policies.get(a.policyId), encoded, s.now().getTime() / 1000), why).toBe(false);
      await expect(ask(list), why).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    }
    // An address the policy has to read, left to a lookup table: Privy cannot see it and refuses. FloFi keeps it in the transaction.
    await expect(ask(good, { [TABLE]: [SOL_MINT] })).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED'); await expect(ask(good, { [TABLE]: [s.owner.address] })).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    const { PrivyClient } = await import('@privy-io/node'), client = new PrivyClient({ appId: s.privy.app.appId, appSecret: s.privy.app.appSecret, apiUrl: s.privy.app.apiUrl, fetch: s.privy.transport, maxRetries: 0 }), context = { authorization_context: { authorization_private_keys: [s.privy.authorizationKey] } };
    await expect(client.wallets().solana().signMessage(a.wallet.id, { ...context, message: a.message })).rejects.toMatchObject({ status: 400 });
    s.set('2026-12-31T00:00:00Z'); await expect(ask(good)).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
  });
  it('fits what Privy accepts: IDLs under 32 KB each and 128 KB together', () => {
    const call = { kind: 'JUPITER_SWAP' as const, inputMint: SOL_MINT, outputMint: USDC_MINT, recipient: PAYEE, amount: '1', minimum: '1', slippageBps: 50 }, p = policyOf({ mechanism: 'EVM_PRIVY_AUTOMATION_WALLET_V1', kind: 'AUTOMATION_WALLET', chain: SOLANA_CHAIN, workflowHash: '0x' + '1'.repeat(64), maxNetworkFee: '1', validFrom: '2026-11-02T08:00:00Z', expiresAt: '2026-12-31T00:00:00Z', calls: [call], wallet: solanaKey().address }, 'grt_x');
    const idls = p.rules.flatMap(r => r.conditions.flatMap(c => 'idl' in c && c.idl ? [JSON.stringify(c.idl).length] : [])); expect(Math.max(...idls)).toBeLessThan(32_000); expect(idls.reduce((n, x) => n + x, 0)).toBeLessThan(128_000);
    expect(p.rules.map(r => [r.name, r.method])).toEqual(['Network fee units', 'Network fee price', 'Token account', 'Wrap', 'Unwrap', 'Swap'].map(name => [name, 'signTransaction'])); expect(p.rules.every(r => r.conditions.some(c => c.field === 'current_unix_timestamp'))).toBe(true);
  });
  it('reads what Jupiter really writes', () => {
    for (const r of JUPITER_FIXTURE.routes) {
      const ix = { programId: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', data: fromBase64(r.data), accounts: r.accounts.map(pubkey => ({ pubkey, isSigner: pubkey === JUPITER_FIXTURE.wallet, isWritable: false })) }, call = { kind: 'JUPITER_SWAP' as const, inputMint: r.in, outputMint: r.out, recipient: JUPITER_FIXTURE.home, amount: '100000000', minimum: '1', slippageBps: 50 };
      expect(readAnchor(JUPITER_ROUTE_IDL, ix)).toMatchObject({ name: 'route_v2', args: { in_amount: 100_000_000n, slippage_bps: 50n, platform_fee_bps: 0n }, accounts: { destination_token_account: accountsOf(call, JUPITER_FIXTURE.wallet).destination } });
      expect(readRoute(call, JUPITER_FIXTURE.wallet, ix)?.quoted).toBe(BigInt(r.quoted)); expect(readRoute({ ...call, recipient: PAYEE }, JUPITER_FIXTURE.wallet, ix)).toBeNull();
    }
  });
});

describe('never twice, and nothing after a stop', { timeout: 60_000 }, () => {
  it('a transaction the network lost ends by itself with its blockhash, frees the budget and the next run goes on', async () => {
    const s = await setup(), a = await s.authorize(); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); s.chain.state.lose = true;
    await s.trigger(a.ruleId); await s.drain(2); expect((await s.history())[0]!.state).not.toBe('SETTLED'); expect(await s.budget(a.authorizationId)).toMatchObject({ reserved: '25', spent: '0' });
    const sends = s.chain.state.sends; s.chain.state.lag = 32; s.chain.blocks(160); await s.drain(2); expect(await s.budget(a.authorizationId)).toMatchObject({ reserved: '25' }); expect(s.chain.state.sends).toBe(sends);
    s.chain.blocks(40); await s.drain(2); expect((await s.history())[0]).toMatchObject({ state: 'FAILED', code: 'SUBMISSION_EXPIRED', attention: false }); expect(await s.budget(a.authorizationId)).toMatchObject({ reserved: '0', spent: '0' });
    s.chain.state.lose = false; s.chain.state.lag = 0; await s.trigger(a.ruleId); await s.drain(2); expect((await s.history())[0]!.state).toBe('SETTLED'); expect(s.chain.tokens(PAYEE, USDC_MINT)).toBe(usdc(25));
  });
  it('does not take the word of a node that is behind for a payment that landed', async () => {
    const s = await setup(), a = await s.authorize(); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) });
    // It landed. The height comes from a node that is far ahead, the statuses from one that has not seen that far.
    s.hook.rpc = method => method === 'getSignatureStatuses' && s.chain.state.sends > 0 ? Promise.resolve({ context: { slot: 900 }, value: [null] }) : undefined;
    await s.trigger(a.ruleId); await s.drain(2); s.chain.blocks(400); await s.drain(2); expect(s.chain.tokens(PAYEE, USDC_MINT)).toBe(usdc(25)); expect(await s.budget(a.authorizationId)).toMatchObject({ reserved: '25', spent: '0' });
    s.hook.rpc = null; await s.drain(2); expect((await s.history())[0]!.state).toBe('SETTLED'); expect(await s.budget(a.authorizationId)).toMatchObject({ reserved: '0', spent: '25' });
  });
  it('one payment for one occurrence whatever the number of deliveries, and only what is final counts', async () => {
    const s = await setup(), a = await s.authorize(); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); s.chain.state.lag = 5;
    await s.trigger(a.ruleId); const occurrence = (await t.db.query<{ occurrence_id: string }>('SELECT occurrence_id FROM automation_occurrences')).rows[0]!.occurrence_id, { executeOccurrence } = await import('./executor.ts');
    await Promise.all(Array.from({ length: 5 }, () => executeOccurrence(s.deps, occurrence, a.authorizationId).catch(() => null))); await s.drain(2); expect(await s.budget(a.authorizationId)).toMatchObject({ reserved: '25', spent: '0' });
    s.chain.state.lag = 0; await s.drain(2); expect(await s.history()).toHaveLength(1); expect((await s.history())[0]!.state).toBe('SETTLED'); expect(s.chain.tokens(PAYEE, USDC_MINT)).toBe(usdc(25));
  });
  it('pause, revocation, the last day and the emergency pause each stop it before a signature', async () => {
    const s = await setup(), fund = (w: string) => s.chain.fund(w, sol / 10n, { [USDC_MINT]: usdc(100) }), a = await s.authorize(); fund(a.wallet.address);
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'true'); try { await s.trigger(a.ruleId); await s.drain(); } finally { vi.unstubAllEnvs(); } expect((await s.history())[0]!.code).toBe('EXECUTION_PAUSED');
    await s.trigger(a.ruleId); const rule = (await s.automations.ruleById(a.ruleId))!; await s.automations.setState(s.owner, a.ruleId, rule.version, 'PAUSED', s.now()); await s.drain(); expect((await s.history())[0]!.code).toBe('AUTOMATION_PAUSED');
    const b = await s.authorize(); fund(b.wallet.address); await s.trigger(b.ruleId); expect(await s.service.wallets.revoke(s.owner, b.authorizationId)).toMatchObject({ state: 'REVOCATION_REQUESTED' }); await s.drain(); expect((await s.history())[0]!.state).toBe('BLOCKED');
    expect(await s.service.credentialRevocationComplete(s.owner, b.grant.grantId, {})).toMatchObject({ state: 'UNCERTAIN' }); s.privy.removeSigners(b.wallet.address); expect(await s.service.credentialRevocationComplete(s.owner, b.grant.grantId, {})).toMatchObject({ state: 'REVOKED' });
    const c = await s.authorize(s.source(send(), { expiresAt: '2026-12-20T00:00:00Z' })); fund(c.wallet.address); await s.trigger(c.ruleId); s.set('2026-12-20T00:00:01Z'); await s.drain(); expect((await s.history())[0]!.state).toBe('BLOCKED');
    expect(s.privy.control.signatures).toBe(0); expect(s.chain.state.sends).toBe(0);
  });
  it('revoking after the signature sends nothing, and it settles as not executed without anyone doing anything', async () => {
    const s = await setup(), a = await s.authorize(); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); let revoked = false;
    s.hook.rpc = method => method === 'getSignatureStatuses' && !revoked ? (async () => { revoked = true; await s.service.wallets.revoke(s.owner, a.authorizationId); return { context: {}, value: [null] }; })() : undefined;
    await s.trigger(a.ruleId); await s.drain(2); expect(s.chain.state.sends).toBe(0); expect(s.chain.state.shown).toBe(false); s.chain.blocks(200); await s.drain(2); expect((await s.history())[0]).toMatchObject({ state: 'FAILED', code: 'SUBMISSION_EXPIRED' }); expect(s.chain.tokens(PAYEE, USDC_MINT)).toBe(0n);
  });
  it('holds the fee ceiling to what the run costs when it leaves: an account closed since is not paid for again', async () => {
    const s = await setup(), a = await s.authorize(s.source(send(), { maxNetworkFee: '0.0001' })); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); s.chain.open(PAYEE, USDC_MINT); let closed = false;
    s.hook.rpc = method => { if (method === 'getSignatureStatuses' && !closed) { closed = true; s.chain.close(PAYEE, USDC_MINT); } return undefined; };
    await s.trigger(a.ruleId); await s.drain(2); expect(s.privy.control.signatures).toBe(1); expect(s.chain.state.sends).toBe(0);
    s.chain.blocks(200); await s.drain(2); expect((await s.history())[0]).toMatchObject({ state: 'FAILED', code: 'SUBMISSION_EXPIRED' }); expect(await s.budget(a.authorizationId)).toMatchObject({ reserved: '0', spent: '0' });
  });
  it('stops when the account is deleted, its own or another one that holds the owner\'s wallet', async () => {
    const s = await setup(), accounts = createAccountStore(t.db, tenantId), stopped = async (x: Awaited<ReturnType<typeof s.authorize>>) => { expect((await s.automations.getRule(s.owner, x.ruleId))?.state).toBe('PAUSED'); expect((await s.rt.store.authorization(s.owner, x.authorizationId))?.state).toBe('REVOKED'); expect((await s.rt.store.grantById(x.grant.grantId))?.state).toBe('REVOCATION_REQUESTED'); };
    const a = await s.authorize(), other = await accounts.signInPrivy({ privyUser: 'did:privy:person02', identities: [], method: 'google' });
    await t.db.query(`INSERT INTO flofi_account_identities (tenant_id, account_id, kind, subject) VALUES ($1, $2, 'SOLANA', $3)`, [tenantId, other.accountId, s.owner.address]); await accounts.deleteAccount(other.accountId); await stopped(a);
    const b = await s.authorize(), own = await accounts.signInPrivy({ privyUser: 'did:privy:person01', identities: [], method: 'google' }); s.chain.fund(b.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); await s.trigger(b.ruleId);
    await accounts.deleteAccount(own.accountId); await stopped(b); await s.drain(2); expect(s.privy.control.signatures).toBe(0); expect(s.chain.state.sends).toBe(0);
  });
  it('uses no bytes but the ones it asked for', async () => {
    const s = await setup(), a = await s.authorize(); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) });
    s.privy.control.tamper = async raw => { const m = parseMessageV0(parseTransaction(fromBase64(raw)).message), other = serializeMessageV0(compileMessageV0(a.wallet.address, [transferSol(a.wallet.address, PAYEE, 1n)], m.blockhash, {})); return toBase64(serializeTransaction(a.wallet.key.sign(other), other)); };
    await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'AUTOMATION_WALLET_SIGNATURE_MISMATCH' }); expect(s.chain.state.sends).toBe(0);
  });
});

describe('whose it is, and the way back', { timeout: 60_000 }, () => {
  it('returns the token, then the SOL, to the owner and to no one else', async () => {
    const s = await setup(), a = await s.authorize(s.source(buy(), least)); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(60) }); await s.trigger(a.ruleId); await s.drain(2); await s.service.wallets.revoke(s.owner, a.authorizationId);
    const signed = (tx: string) => { const { message } = parseTransaction(fromBase64(tx)); return toBase64(serializeTransaction(a.wallet.key.sign(message), message)); }, prepare = (asset: string) => s.service.wallets.returnPrepare(s.owner, a.grant.grantId, asset), submit = (raw: string) => s.service.wallets.returnSubmit(s.owner, a.grant.grantId, raw);
    expect(await s.service.wallets.funds(s.owner, a.grant.grantId)).toMatchObject({ token: '35', symbol: 'USDC', feeSymbol: 'SOL', single: false });
    const token = await prepare('TOKEN'); expect(token).toMatchObject({ amount: '35', symbol: 'USDC', recipient: s.owner.address }); const list = decompileMessageV0(parseMessageV0(parseTransaction(fromBase64(token.solana!)).message), {}), thief = solanaKey().address, to = list.findIndex(ix => ix.programId.startsWith('ATokenGP'));
    // The instruction that fails when that account is the owner's no more is always there, before the token leaves, and a return without it is not taken.
    expect(to).toBeGreaterThan(-1); s.chain.take(s.owner.address, USDC_MINT, thief); await submit(signed(token.solana!)).catch(() => null); expect(s.chain.tokens(a.wallet.address, USDC_MINT)).toBe(usdc(35)); expect(s.chain.tokens(s.owner.address, USDC_MINT)).toBe(0n); s.chain.open(s.owner.address, USDC_MINT);
    const forged = (ixs: readonly SolanaInstruction[]) => { const m = serializeMessageV0(compileMessageV0(a.wallet.address, ixs, USDT_MINT, {})); return toBase64(serializeTransaction(a.wallet.key.sign(m), m)); };
    for (const ixs of [list.filter((_, i) => i !== to), [...list, transferSol(a.wallet.address, thief, 1n)], [transferToken(accountOf(a.wallet.address, USDC_MINT), USDC_MINT, accountOf(thief, USDC_MINT), a.wallet.address, 1n, 6)], [{ programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', accounts: [{ pubkey: accountOf(a.wallet.address, USDC_MINT), isSigner: false, isWritable: true }, { pubkey: thief, isSigner: false, isWritable: true }, { pubkey: a.wallet.address, isSigner: true, isWritable: false }], data: Uint8Array.of(9) }]]) await expect(submit(forged(ixs))).rejects.toThrow('AUTOMATION_WALLET_RETURN_MISMATCH');
    await expect(submit(token.solana!)).rejects.toThrow('AUTOMATION_WALLET_RETURN_MISMATCH');
    await submit(signed((await prepare('TOKEN')).solana!)); expect(s.chain.tokens(s.owner.address, USDC_MINT)).toBe(usdc(35)); const before = s.chain.lamports(s.owner.address);
    await submit(signed((await prepare('NATIVE')).solana!)); expect(s.chain.lamports(a.wallet.address)).toBe(0n); expect(s.chain.lamports(s.owner.address) - before).toBeGreaterThan(sol / 10n - 4n * TOKEN_ACCOUNT_RENT); await expect(prepare('NATIVE')).rejects.toThrow('AUTOMATION_WALLET_EMPTY');
  });
  it('turned off, starts nothing new and still settles, shows, revokes and returns', async () => {
    const s = await setup(), a = await s.authorize(); s.chain.fund(a.wallet.address, sol / 10n, { [USDC_MINT]: usdc(100) }); s.chain.state.lag = 5; await s.trigger(a.ruleId); await s.drain(2); expect((await s.history())[0]!.state).not.toBe('SETTLED');
    Object.assign(s.config.wallets!, { chains: [BASE] }); s.chain.state.lag = 0; await s.drain(2); expect((await s.history())[0]!.state).toBe('SETTLED');
    await s.trigger(a.ruleId); await s.drain(2); expect((await s.history())[0]!.state).toBe('BLOCKED'); expect(s.privy.control.signatures).toBe(1);
    expect(await s.service.wallets.funds(s.owner, a.grant.grantId)).toMatchObject({ token: '75' }); expect(await s.service.wallets.revoke(s.owner, a.authorizationId)).toMatchObject({ state: 'REVOCATION_REQUESTED' }); expect(await s.service.wallets.returnPrepare(s.owner, a.grant.grantId, 'TOKEN')).toMatchObject({ amount: '75' });
  });
  it('is refused with its reason: another network\'s wallet, an unknown token, a second signature, Solana off', async () => {
    const s = await setup(), why = async (src: unknown) => (await s.service.wallets.preview(s.owner, src)).problem;
    for (const [src, code] of [[s.source({ ...send(), strategy: { ...send().strategy, network: 'base', recipient: '0x' + '1'.repeat(40) } }), 'AUTOMATION_WALLET_OWNER_NETWORK'], [s.source({ kind: 'PLAN', strategy: { version: 1, action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: `${solanaKey().address}@6`, amount: '25', slippageBps: 50 } }, least), 'AUTOMATION_WALLET_PAIR_UNSUPPORTED'], [s.source(buy()), 'MANIFEST_MINIMUM_REQUIRED'],
      // Wrapped SOL sent as a token is not a payment in SOL.
      [s.source(send({ asset: SOL_MINT, decimals: 9, tokenProgram: 'spl-token', amount: '0.5' })), 'AUTOMATION_WALLET_ASSET_UNSUPPORTED']] as const) expect(await why(src), code).toBe(code);
    const wallet = s.privy.createSolanaWallet(), g = await s.service.wallets.prepare(s.owner, { accessToken: s.privy.accessToken(), source: s.source(), walletAddress: wallet.address, passkeyId: s.passkeyId }), message = new TextEncoder().encode((g.enrollment as { message: string }).message);
    for (const signature of ['0x' + Buffer.from(s.main.sign(message)).toString('hex'), '0x' + Buffer.from(wallet.key.sign(new TextEncoder().encode('something else'))).toString('hex'), 'no']) await expect(s.service.wallets.complete(s.owner, g.grantId, { signature })).rejects.toThrow('ENROLLMENT_SIGNER_MISMATCH');
    await expect(s.service.wallets.prepare(s.owner, { accessToken: s.privy.accessToken(), source: s.source(), walletAddress: s.owner.address, passkeyId: s.passkeyId })).rejects.toThrow('AUTOMATION_WALLET_SEPARATE_REQUIRED');
    Object.assign(s.config.wallets!, { chains: [BASE] }); expect(await why(s.source())).toBe('AUTOMATION_WALLET_EVM_ONLY');
  });
});

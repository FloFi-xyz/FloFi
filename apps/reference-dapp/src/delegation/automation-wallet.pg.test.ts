// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001: "Automatic within limits" from the owner's first click to a settled payment, on disposable PostgreSQL with schema 51, the real scheduler, queue, executor and
 * official Privy SDK. The chain and Privy are loopback doubles (MOCKED evidence): the Privy one evaluates FloFi's policy itself, so what is refused here is refused by the policy.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { certifiedForwardHistory, createPostgresWorkQueue, createWorker, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Logger } from '@defi-workflow-engine/cloud-runtime';
import { AAVE_V3_LENDING_PROFILES, AAVE_V3_POOL_UPGRADES } from '@defi-workflow-engine/action-registry';
import { encodeSwapWithPlatformFee, erc7710 } from '@defi-workflow-engine/reference-compiler';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { automationLogger } from '../automations/log.ts';
import { evaluateRule } from '../automations/evaluator.ts';
import { NO_LIMITS } from '../automations/limits.ts';
import { lineagesOf, strategyFacts } from '../automations/performance.ts';
import { createPgAutomationStore } from '../automations/pg-store.ts';
import { createAccountStore } from '../accounts/account-store.ts';
import type { PriceSource } from '../automations/price-source.ts';
import { fromB64url } from '../passkeys/webauthn.ts';
import { createTestAuthenticator } from '../passkeys/passkey.test-harness.ts';
import { typedId } from '../platform/ids.ts';
import { platformFeeAmounts, PLATFORM_FEE_TREATMENT } from '../platform-fee/policy.ts';
import { automaticFeeOf } from '../platform-fee/integrated-leg.ts';
import { loadFeeTotals } from '../platform-fee/ledger';
import { grantDigest, policyHash, policyOf } from './automation-wallet.ts';
import { postingGas } from './automation-wallet-driver.ts';
import { encodeSwap, feeWords, FLAT, FLAT_SIGNATURE, poolOf, SWAP_VENUES, type SwapCall } from './automation-wallet-swap.ts';
import type { GrantView } from './views.ts';
import { privyDouble, signAs, signDigestAs, type DoubleWallet } from './automation-wallet.test-harness.ts';
import { evmWallet } from './delegation.test-harness.ts';
import { createEvmDouble } from './harness/evm-double.ts';
import type { DelegationConfig } from './config.ts';
import { delegationHandlers, executorDeps } from './executor-runtime.ts';
import type { ExecutorDeps } from './executor.ts';
import { privyWalletAdmin } from './privy-wallet-admin.ts';
import { privyWalletSigner } from './privy-wallet-signer.ts';
import { runDelegationOperation } from './operations.ts';
import { delegationRuntime, transportFor, walletAdapterOf } from './runtime.ts';
import { createDelegationService } from './service.ts';

const D = erc7710, BASE = 'eip155:8453', ORIGIN = 'http://localhost:3999', PAYEE = '0x' + 'c0'.repeat(20), tenantId = 'default', silent = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, child: () => silent } as unknown as Logger;
const PIN = AAVE_V3_POOL_UPGRADES.find(p => p.chain === BASE)!;
const USDC = AAVE_V3_LENDING_PROFILES.find(p => p.chain === BASE && p.symbol === 'USDC')!, WETH = AAVE_V3_LENDING_PROFILES.find(p => p.chain === BASE && p.symbol === 'WETH')!;
const usdc = (n: number) => BigInt(n) * 1_000_000n, eth = 10n ** 18n;
let t: TestDatabase;
beforeEach(async () => {
  t = await createTestDatabase({ migrated: false });
  await migrate(t.db, [...await loadMigrations(), ...await Promise.all(certifiedForwardHistory(false).map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })))]);
  await t.db.query(`INSERT INTO tenants (tenant_id) VALUES ('default') ON CONFLICT DO NOTHING`);
});
afterEach(async () => { await t.drop(); });

/** What a node answers about a registered Aave reserve that is open, uncapped enough and as the registry pins it. */
function reserveReads(profile: typeof USDC, control: { frozen: boolean; treasury: bigint }) {
  const sel = D.selectorOf, w = (v: bigint | string) => '0x' + (typeof v === 'string' ? v.slice(2).toLowerCase() : v.toString(16)).padStart(64, '0'), p = profile as typeof profile & Record<string, unknown>;
  return (to: string, data: string): string | undefined => {
    const s = data.slice(0, 10), at = to.toLowerCase();
    if (at === profile.provider.toLowerCase()) return s === sel('getPool()') ? w(profile.pool) : s === sel('getPriceOracle()') ? w(String(p.oracle)) : undefined;
    if (at === profile.aToken.toLowerCase()) return s === sel('UNDERLYING_ASSET_ADDRESS()') ? w(profile.asset) : s === sel('POOL()') ? w(profile.pool) : s === sel('scaledTotalSupply()') || s === sel('totalSupply()') || s === sel('scaledBalanceOf(address)') ? w(0n) : undefined;
    if (at !== profile.pool.toLowerCase()) return undefined;
    if (s === sel('ADDRESSES_PROVIDER()')) return w(profile.provider);
    if (s === sel('POOL_REVISION()')) return w(BigInt(Number(p.poolRevision ?? PIN.revision)));
    if (s === sel('getReserveNormalizedIncome(address)')) return w(10n ** 27n);
    if (s !== sel('getReserveData(address)')) return undefined;
    const words = Array.from({ length: 15 }, () => 0n);
    words[0] = 7500n | 7800n << 16n | 10500n << 32n | BigInt(profile.decimals) << 48n | 1n << 56n | (control.frozen ? 1n << 57n : 0n) | 1n << 58n | 1_000_000n << 116n;
    words[12] = control.treasury; words[7] = BigInt(profile.reserveId); words[8] = BigInt(profile.aToken);
    return '0x' + words.map(v => v.toString(16).padStart(64, '0')).join('');
  };
}

async function setup(options: { readonly chains?: readonly string[]; readonly swaps?: boolean } = {}) {
  let clock = new Date('2026-11-02T08:00:00Z');
  const now = () => clock, db: Database = t.db, seconds = () => Math.floor(clock.getTime() / 1000), privy = privyDouble(seconds), lines: string[] = [], log = (event: string, fields: Readonly<Record<string, unknown>>) => { lines.push(JSON.stringify({ event, ...fields })); };
  const accounts = createAccountStore(db, tenantId);
  const account = await accounts.signInPrivy({ privyUser: 'did:privy:person01', identities: [], method: 'google' });
  const config: DelegationConfig = { enabled: true, tenantId, mode: 'PRODUCTION', harnessUrl: null, rpc: { [BASE]: 'https://rpc.example' }, passkeyOrigin: ORIGIN, mainnetChains: [], wallets: { open: true, chains: options.chains ?? [BASE], signerId: privy.signerId, ...options.swaps ? { swaps: true } : {} }, signer: { kind: 'none' }, executor: true, hosted: false };
  const profile = { router: '0x2626664c2603336e57b271c5c0b26f421741e481', quoter: '0x3d4e44eb1374240ce5f1b871ab261cd16335b76a', usdc: USDC.asset, weth: WETH.asset, pool: poolOf(SWAP_VENUES[BASE]!, { kind: 'UNISWAP_V3_SWAP', router: '', tokenIn: USDC.asset, tokenOut: WETH.asset, recipient: '', amount: '1', minimum: '1', native: false }, 100) };
  const evm = createEvmDouble(8453, seconds, { profile, aave: { pool: USDC.pool, reserves: [{ asset: USDC.asset, aToken: USDC.aToken, variableDebtToken: USDC.variableDebtToken, decimals: 6, price: 100_000_000n, ltvBps: 7500n, liquidationThresholdBps: 7800n }] } });
  const reserve = { frozen: false, treasury: 0n }, reads = reserveReads(USDC, reserve), hook: { rpc: null | ((method: string, params: readonly unknown[]) => Promise<unknown> | undefined) } = { rpc: null }, impl = (USDC as unknown as Record<string, string>);
  const rpc = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    const own = hook.rpc?.(method, params);
    if (own !== undefined) return own;
    const call = params[0] as { to: string; data: string };
    if (method === 'eth_call') { const answer = reads(call.to, call.data); if (answer !== undefined) return answer; }
    if (method === 'eth_getStorageAt') return '0x' + String(impl.poolImplementation ?? impl.pinnedImplementation ?? PIN.to).slice(2).toLowerCase().padStart(64, '0');
    if (method === 'eth_getCode' && [USDC.pool, USDC.provider, USDC.aToken, impl.oracle, impl.poolImplementation, impl.pinnedImplementation, PIN.to].some(a => a?.toLowerCase() === String(params[0]).toLowerCase())) return '0x6080';
    return evm.rpc(method, params);
  };
  const seams = { rpc: (chain: string) => chain === BASE ? rpc : null, walletAdmin: privyWalletAdmin(privy.app, privy.transport), walletSigner: privyWalletSigner(privy.app, () => privy.authorizationKey, privy.transport), now };
  const rt = delegationRuntime(config, { db, tenantId }, seams), automations = createPgAutomationStore(db, tenantId);
  const service = createDelegationService({ config, observable: asset => asset === 'ETH', accountId: account.accountId, db, store: rt.store, automations, signer: null, walletAdapter: walletAdapterOf(config, seams), transport: (chain, purpose) => transportFor(config, chain, purpose, seams), now, newId: typedId, log });
  const deps = executorDeps(rt, log) as ExecutorDeps;
  expect(deps).not.toHaveProperty('code');
  const main = await evmWallet(), owner = { namespace: 'eip155' as const, address: main.address }, passkey = createTestAuthenticator({ credentialId: randomBytes(32) }), prices: PriceSource = { id: 'fixture', maxAgeMs: 3_600_000, assets: ['ETH'], observe: async () => ({ ok: false, code: 'PRICE_SOURCE_OFF' }) };
  const evaluator = { store: automations, price: prices, log: automationLogger({ info: () => undefined, warn: () => undefined }), now, newId: (p: 'occ') => typedId(p), reserves: async () => ({ state: 'OPEN' as const }) };
  const options_ = await service.passkeyOptions(owner), r = passkey.register(fromB64url(options_.challenge), ORIGIN, 'localhost'), passkeyId = (await service.passkeyRegister(owner, { ...r, challenge: options_.challenge, label: 'Key' })).passkeyId;
  /** A weekly automation, Mondays at 09:00 in Lisbon. */
  const source = (action: unknown = send(), terms: Record<string, unknown> = {}, automation: Record<string, unknown> = {}) => ({ version: 1, automation: { version: 1, kind: 'SCHEDULED_DCA', name: 'Rent', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' },
    action, limits: NO_LIMITS, expiresAt: null, ...automation }, terms: { budget: { amount: '100', period: 'MONTH' }, maxExecutionsPerPeriod: null, maxNetworkFee: '0.01', expiresAt: '2026-12-31T00:00:00Z', ...terms } });
  /** Everything the owner does, once: the wallet, the statement, the key, the limits. */
  async function enroll(src: unknown = source(), given?: DoubleWallet) {
    const wallet = given ?? await privy.createWallet();
    const g = await service.wallets.prepare(owner, { accessToken: privy.accessToken(), source: src, walletAddress: wallet.address, passkeyId }), e = g.enrollment as { digest: string; policyId: string }, signature = await signDigestAs(wallet.key, e.digest);
    await expect(service.wallets.complete(owner, g.grantId, { signature })).rejects.toThrow('AUTOMATION_SIGNER_NOT_ADDED');
    privy.addSigner(wallet.address, e.policyId);
    return { grant: await service.wallets.complete(owner, g.grantId, { signature }), wallet, policyId: e.policyId };
  }
  async function authorize(src: unknown = source(), enrolled?: Awaited<ReturnType<typeof enroll>>) {
    const x = enrolled ?? await enroll(src), created = await service.wallets.create(owner, { source: src, grantId: x.grant.grantId }), review = await service.authorizationReview(owner, created.authorizationId);
    await service.authorizationSign(owner, created.authorizationId, review.revision, passkey.assert(fromB64url(review.challenge), ORIGIN, 'localhost'));
    return { ...x, ...created, review };
  }
  const fund = (address: string, tokens = usdc(100), wei = eth / 10n) => { evm.control.fund(address, 'USDC', tokens); evm.control.fundNative(address, wei); };
  /** Its next slot comes due and is evaluated by the real scheduler. */
  async function trigger(ruleId: string) { const rule = (await automations.ruleById(ruleId))!; if (rule.nextEvaluationAt && rule.nextEvaluationAt > clock) clock = new Date(rule.nextEvaluationAt.getTime() + 30_000); return evaluateRule(evaluator, ruleId); }
  async function drain(workerId = 'w', rounds = 1): Promise<void> {
    const queue = createPostgresWorkQueue({ db, ownerId: workerId, tenantId }), worker = createWorker({ queue: { ...queue, claim: limit => queue.claim(limit, ['delegation.execute']) }, handlers: delegationHandlers(deps) as never, logger: silent, workerId, concurrency: 4 });
    for (let i = 0; i < rounds; i++) { await db.query(`UPDATE work_items SET available_at = now() WHERE kind = 'delegation.execute' AND state = 'READY'`); while (await worker.drainOnce()) { /* until empty */ } }
  }
  const executions = async (id: string) => (await service.overview(owner)).authorizations.find(a => a.authorizationId === id)!, history = async () => (await service.overview(owner)).executions;
  return { config, privy, evm, reserve, hook, rpc, rt, automations, service, deps, main, owner, passkey, passkeyId, source, enroll, authorize, fund, trigger, drain, executions, history, lines, evaluator, now, set: (at: string | Date) => { clock = new Date(at); }, plus: (ms: number) => { clock = new Date(clock.getTime() + ms); } };
}
/** BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001: what the strategies of an owner carried out, from the rows this suite's executions leave. */
async function factsOf(s: Awaited<ReturnType<typeof setup>>, owner = s.owner) {
  const rules = await s.automations.listRules(owner), lineages = lineagesOf(rules, await s.automations.continuations(owner));
  return strategyFacts(t.db, tenantId, owner, lineages, rules, await s.automations.actedOccurrences(owner, rules.map(rule => rule.ruleId), 10, 100, s.now()), new Set(), s.now());
}
const send = (patch: Record<string, unknown> = {}) => ({ kind: 'PLAN', strategy: { version: 1, action: 'transfer', network: 'base', asset: 'USDC', amount: '25', recipient: PAYEE, ...patch } });
const deposit = (amount = '25') => ({ kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount });

describe('one authorization, then payments that need no signature', { timeout: 60_000 }, () => {
  it('stops a queued run when its Privy account is deleted and leaves provider removal unconfirmed', async () => {
    const s = await setup(), a = await s.authorize(), accounts = createAccountStore(t.db, tenantId);
    s.fund(a.wallet.address);
    await s.trigger(a.ruleId);
    const account = await accounts.signInPrivy({ privyUser: 'did:privy:person01', identities: [], method: 'google' });
    await accounts.deleteAccount(account.accountId);
    expect((await s.automations.getRule(s.owner, a.ruleId))?.state).toBe('PAUSED');
    expect((await s.rt.store.authorization(s.owner, a.authorizationId))?.state).toBe('REVOKED');
    expect((await s.rt.store.grants(s.owner))[0]?.state).toBe('REVOCATION_REQUESTED');
    await s.drain('w', 2);
    expect(s.privy.control.signatures).toBe(0);
    expect(s.evm.control.balance('USDC', PAYEE)).toBe(0n);
  });
  it('pays each due occurrence from the automation wallet, which pays its own fee, and the owner signs nothing more', async () => {
    const s = await setup(), a = await s.authorize();
    s.fund(a.wallet.address);
    const signed = s.main.signatures;
    await s.trigger(a.ruleId); await s.drain('w', 2);
    const [e] = await s.history();
    expect(e).toMatchObject({ state: 'SETTLED', code: null, evidenceLevel: 'PUBLIC_UNVERIFIED' }); expect(e!.steps[0]).toMatchObject({ state: 'RECONCILED', mechanism: 'EVM_PRIVY_AUTOMATION_WALLET_V1', spent: [{ symbol: 'USDC', amount: '25' }] });
    expect(s.evm.control.balance('USDC', PAYEE)).toBe(usdc(25)); expect(s.evm.control.balance('USDC', a.wallet.address)).toBe(usdc(75));
    expect(s.main.signatures).toBe(signed); expect(s.privy.control.signatures).toBe(1);
    // The sender, and so the payer, is the wallet itself: S1 stands without an exception.
    const step = (await s.rt.store.steps(e!.executionId))[0]!; expect(step.submission).toMatchObject({ from: a.wallet.address }); expect(step.reconciliation).toMatchObject({ evidence: { payer: a.wallet.address } });
    await s.trigger(a.ruleId); await s.drain('w', 2);
    expect(s.evm.control.balance('USDC', PAYEE)).toBe(usdc(50));
    expect((await s.executions(a.authorizationId)).budget[0]!.periods).toEqual([{ period: 'MONTH', limit: '100', spent: '50', reserved: '0', remaining: '50' }]);
    // Nothing secret, signed or private in what is logged.
    expect(s.lines.join('\n')).not.toMatch(new RegExp(`${s.privy.authorizationKey.slice(0, 24)}|${PAYEE}|${a.wallet.address}|0x02f8`, 'i'));
  });
  it('deposits in Aave with an exact approval, credited to the owner\'s own wallet and not to the automation wallet', async () => {
    const s = await setup(), a = await s.authorize(s.source(deposit()));
    s.fund(a.wallet.address);
    await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ state: 'RECONCILED', spent: [{ amount: '25', symbol: 'USDC' }] }] });
    expect(BigInt(String(await s.evm.rpc('eth_call', [{ to: USDC.aToken, data: D.selectorOf('balanceOf(address)') + s.owner.address.slice(2).padStart(64, '0') }, 'latest'])))).toBe(usdc(25));
    s.reserve.frozen = true; await s.trigger(a.ruleId); await s.drain();
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SUPPLY_RESERVE_UNAVAILABLE' }); expect(s.privy.control.signatures).toBe(2);
  });
});

describe('what the permission allows, checked by the policy itself', { timeout: 60_000 }, () => {
  it('signs the one call and nothing else: another payee, amount, token, network, value, method or day is refused by the policy', async () => {
    const s = await setup(), a = await s.authorize(), wallet = { walletId: a.wallet.id, address: a.wallet.address }, signer = privyWalletSigner(s.privy.app, () => s.privy.authorizationKey, s.privy.transport);
    const w = (v: bigint | string) => (typeof v === 'string' ? v.slice(2) : v.toString(16)).padStart(64, '0'), data = (to: string, amount: bigint, method = D.ERC20_TRANSFER_METHOD) => method + w(to) + w(amount);
    const tx = (patch: Partial<erc7710.Eip1559> = {}): erc7710.Eip1559 => ({ chainId: 8453n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 10n, gasLimit: 60_000n, to: USDC.asset, value: 0n, data: data(PAYEE, usdc(25)), ...patch });
    await expect(signer.signAutomationTransaction(wallet, tx(), 'a'.repeat(24))).resolves.toMatchObject({ raw: expect.stringMatching(/^0x02/) });
    for (const [why, patch] of Object.entries({ payee: { data: data('0x' + 'de'.repeat(20), usdc(25)) }, amount: { data: data(PAYEE, usdc(25) + 1n) }, token: { to: WETH.asset }, network: { chainId: 1n }, value: { value: 1n }, approve: { data: data(PAYEE, usdc(25), D.APPROVE_METHOD) },
      transferFrom: { data: D.selectorOf('transferFrom(address,address,uint256)') + w(a.wallet.address) + w(PAYEE) + w(1n) }, empty: { data: '0x' } } as Record<string, Partial<erc7710.Eip1559>>))
      await expect(signer.signAutomationTransaction(wallet, tx(patch), 'b'.repeat(24)), why).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    // Typed data and messages have no rule at all, so the statement the owner signed cannot be forged with FloFi's key.
    const { PrivyClient } = await import('@privy-io/node'), client = new PrivyClient({ appId: s.privy.app.appId, appSecret: s.privy.app.appSecret, apiUrl: s.privy.app.apiUrl, fetch: s.privy.transport, maxRetries: 0 }), context = { authorization_context: { authorization_private_keys: [s.privy.authorizationKey] } };
    await expect(client.wallets().ethereum().signTypedData(a.wallet.id, { ...context, params: { typed_data: { domain: {}, types: {}, message: {}, primary_type: 'X' } } })).rejects.toMatchObject({ status: 400 });
    await expect(client.wallets().ethereum().signMessage(a.wallet.id, { ...context, message: 'x' })).rejects.toMatchObject({ status: 400 });
    s.set('2026-12-31T00:00:00Z'); await expect(signer.signAutomationTransaction(wallet, tx(), 'c'.repeat(24))).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    // Without FloFi's key, or with another one, there is no signature either.
    await expect(privyWalletSigner(s.privy.app, () => '', s.privy.transport).signAutomationTransaction(wallet, tx(), 'd'.repeat(24))).rejects.toThrow('AUTOMATION_WALLET_KEY_MISSING');
  });
  it('uses no bytes that are not exactly the ones it asked for', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    s.privy.control.tamper = () => signAs(a.wallet.key, { chainId: 8453n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 10n, gasLimit: 60_000n, to: USDC.asset, value: 0n, data: D.ERC20_TRANSFER_METHOD + 'de'.repeat(20).padStart(64, '0') + usdc(100).toString(16).padStart(64, '0') });
    await s.trigger(a.ruleId); await s.drain();
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'AUTOMATION_WALLET_SIGNATURE_MISMATCH' }); expect(s.evm.control.balance('USDC', a.wallet.address)).toBe(usdc(100));
  });
  it('stops when Privy\'s own record is no longer what the owner granted, and calls it revoked only when the key is gone', async () => {
    for (const [change, code] of [
      [(p: ReturnType<typeof privyDouble>, a: { policyId: string }) => { (p.policies.get(a.policyId)!.rules as { conditions: unknown[] }[])[0]!.conditions.pop(); }, 'CREDENTIAL_UNCERTAIN'],
      [(p: ReturnType<typeof privyDouble>, a: { policyId: string }) => { p.policies.get(a.policyId)!.owner_id = null; }, 'CREDENTIAL_UNCERTAIN'],
      [(p: ReturnType<typeof privyDouble>, a: { wallet: { address: string } }) => { p.wallets.get(a.wallet.address)!.signers.push({ signer_id: 'somebodyelse', override_policy_ids: [] }); }, 'CREDENTIAL_UNCERTAIN'],
      [(p: ReturnType<typeof privyDouble>, a: { wallet: { address: string } }) => { p.removeSigners(a.wallet.address); }, 'CREDENTIAL_REVOKED'],
    ] as const) {
      const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address); change(s.privy, a as never);
      await s.trigger(a.ruleId); await s.drain();
      expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code }); expect(s.privy.control.signatures).toBe(0);
    }
  });
});

describe('limits', { timeout: 60_000 }, () => {
  it('checks a price trigger again at signing and withholds it when the live price cannot confirm it', async () => {
    const s = await setup(), src = s.source();
    const price = (asset: string) => ({ ...src, automation: { version: 1, name: 'Rent', kind: 'PRICE_TRIGGER', timezone: 'UTC', action: send(), limits: NO_LIMITS, expiresAt: null,
      condition: { type: 'PRICE_BELOW', asset, threshold: '3000', checkEveryMinutes: 15 } } });
    expect((await s.service.wallets.preview(s.owner, price('BTC'))).problem).toBe('PRICE_ASSET_NOT_OBSERVABLE');
    const a = await s.authorize(price('ETH')); s.fund(a.wallet.address);
    let priceUsd = '3100';
    Object.assign(s.evaluator.price, { observe: async (asset, now) => ({ ok: true, observation: { asset, priceUsd, observedAt: now.toISOString(), receivedAt: now.toISOString(), source: 'FIXTURE', evidence: 'MOCKED', provenance: {} } }) } satisfies Pick<PriceSource, 'observe'>);
    await s.trigger(a.ruleId); priceUsd = '2900'; await s.trigger(a.ruleId);
    let checked = 0;
    Object.assign(s.deps, { priceHolds: async () => { checked++; return false; } });
    await s.drain();
    expect(checked).toBeGreaterThan(0);
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SUBMISSION_WITHHELD' });
    expect(s.privy.control.signatures).toBe(0);
  });
  it('stops at the period budget and at the number of payments, and says which', async () => {
    const s = await setup(), a = await s.authorize(s.source(send(), { budget: { amount: '30', period: 'MONTH' } })); s.fund(a.wallet.address);
    await s.trigger(a.ruleId); await s.drain('w', 2); await s.trigger(a.ruleId); await s.drain();
    expect((await s.history()).map(e => [e.state, e.code])).toEqual([['BLOCKED', 'LIMIT_PERIOD_AMOUNT'], ['SETTLED', null]]);
    const once = s.source(send({ amount: '5' }), { maxExecutionsPerPeriod: { count: 1, period: 'MONTH' } }), b = await s.authorize(once); s.fund(b.wallet.address);
    await s.trigger(b.ruleId); await s.drain('w', 2); await s.trigger(b.ruleId); await s.drain();
    expect((await s.history()).filter(e => e.authorizationId === b.authorizationId).map(e => e.code)).toEqual(['LIMIT_PERIOD_COUNT', null]);
  });
  it('never spends more than it holds, on the token or on the fee, and never above the fee ceiling', async () => {
    const s = await setup();
    for (const [tokens, wei, fee, code] of [[usdc(24), eth, '0.01', 'AUTOMATION_WALLET_BALANCE_LOW'], [usdc(100), 1n, '0.01', 'AUTOMATION_WALLET_FEE_LOW'], [usdc(100), eth, '0.0000001', 'NETWORK_FEE_ABOVE_CAP']] as const) {
      const a = await s.authorize(s.source(send(), { maxNetworkFee: fee })); s.fund(a.wallet.address, tokens, wei); await s.trigger(a.ruleId); await s.drain();
      expect((await s.history()).find(e => e.authorizationId === a.authorizationId)).toMatchObject({ state: 'BLOCKED', code });
    }
    expect(s.privy.control.signatures).toBe(0);
  });
  it('refuses a call that would revert, a token that answers false, and what is past its time', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    s.hook.rpc = method => method === 'eth_estimateGas' ? Promise.reject(new Error('execution reverted')) : undefined; await s.trigger(a.ruleId); await s.drain();
    s.hook.rpc = (method, params) => method === 'eth_call' && (params[0] as { data: string }).data.startsWith(D.ERC20_TRANSFER_METHOD) ? Promise.resolve('0x' + '0'.repeat(64)) : undefined; await s.trigger(a.ruleId); await s.drain();
    s.hook.rpc = null; await s.trigger(a.ruleId); s.plus(8 * 86_400_000); await s.drain();
    expect((await s.history()).map(e => [e.state, e.code])).toEqual([['BLOCKED', 'OCCURRENCE_EXPIRED'], ['BLOCKED', 'SIMULATION_REVERTED'], ['BLOCKED', 'SIMULATION_REVERTED']]); expect(s.privy.control.signatures).toBe(0);
  });
});

describe('never twice', { timeout: 60_000 }, () => {
  it('does not release the budget on inconsistent or incomplete RPC evidence', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    let lookups = 0;
    s.hook.rpc = (method, params) => method === 'eth_getTransactionReceipt' && ++lookups === 2 ? Promise.resolve(null)
      : method === 'eth_getTransactionReceipt' && lookups > 2 ? Promise.resolve({ status: '0x1' })
      : method === 'eth_getTransactionCount' && params[1] === 'finalized' ? Promise.resolve('0x1') : undefined;
    await s.trigger(a.ruleId); await s.drain('w', 3);
    expect(s.evm.control.balance('USDC', PAYEE)).toBe(usdc(25));
    expect((await s.executions(a.authorizationId)).budget[0]!.periods[0]).toMatchObject({ reserved: '25', spent: '0' });
    s.hook.rpc = null; await s.drain('w', 2);
    expect((await s.history())[0]?.state).toBe('SETTLED');
    expect(s.privy.control.signatures).toBe(1);
  });
  it('requires the successful approval before supply and keeps an incomplete deposit reserved', async () => {
    const s = await setup(), a = await s.authorize(s.source(deposit())); s.fund(a.wallet.address);
    let sends = 0;
    s.hook.rpc = method => {
      if (method === 'eth_sendRawTransaction') sends++;
      if (method === 'eth_getTransactionReceipt' && sends === 1) return Promise.resolve(null);
      return undefined;
    };
    await s.trigger(a.ruleId); await s.drain('w', 2);
    expect(sends).toBe(1);
    expect((await s.executions(a.authorizationId)).budget[0]!.periods[0]?.reserved).toBe('25');
    s.hook.rpc = null; await s.drain('w', 3);
    expect((await s.history())[0]?.state).toBe('SETTLED');
    expect(s.privy.control.signatures).toBe(2);
  });
  it('refuses an unpinned pool and a cap exceeded by accrued treasury before signing any approval', async () => {
    const s = await setup(), a = await s.authorize(s.source(deposit())); s.fund(a.wallet.address);
    s.hook.rpc = method => method === 'eth_getStorageAt' ? Promise.resolve('0x' + '0'.repeat(64)) : undefined;
    await s.trigger(a.ruleId); await s.drain();
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SUPPLY_DEPLOYMENT_MISMATCH' });
    s.hook.rpc = null; s.reserve.treasury = usdc(999_990);
    await s.trigger(a.ruleId); await s.drain();
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SUPPLY_CAP_EXCEEDED' });
    expect(s.privy.control.signatures).toBe(0);
  });
  it('holds a mined transfer until its block is finalized and the Base posting fee is known', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    s.evm.control.setSafeLag(1);
    await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.executions(a.authorizationId)).budget[0]!.periods[0]?.reserved).toBe('25');
    s.evm.control.setSafeLag(0);
    s.hook.rpc = (method, params) => method === 'eth_getTransactionReceipt' ? s.evm.rpc(method, params).then(r => ({ ...r as object, l1Fee: null })) : undefined;
    await s.drain();
    expect((await s.executions(a.authorizationId)).budget[0]!.periods[0]?.reserved).toBe('25');
    s.hook.rpc = null; await s.drain('w', 2);
    expect((await s.history())[0]?.state).toBe('SETTLED');
    expect(s.privy.control.signatures).toBe(1);
  });
  it('uses the leftover allowance without a second approval', async () => {
    const s = await setup(), a = await s.authorize(s.source(deposit())); s.fund(a.wallet.address);
    s.evm.control.setAllowance(USDC.asset, a.wallet.address, USDC.pool, usdc(25));
    await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.history())[0]?.state).toBe('SETTLED');
    expect(s.privy.control.signatures).toBe(1);
  });
  it('one payment for one occurrence, whatever number of workers and deliveries', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    await s.trigger(a.ruleId);
    const occurrence = (await t.db.query<{ occurrence_id: string }>('SELECT occurrence_id FROM automation_occurrences')).rows[0]!.occurrence_id, { executeOccurrence } = await import('./executor.ts');
    await Promise.all(Array.from({ length: 6 }, () => executeOccurrence(s.deps, occurrence, a.authorizationId).catch(() => null)));
    await s.drain('w', 3); await executeOccurrence(s.deps, occurrence, a.authorizationId);
    expect(await s.history()).toHaveLength(1); expect((await s.history())[0]!.state).toBe('SETTLED'); expect(s.evm.control.balance('USDC', PAYEE)).toBe(usdc(25));
  });
  it('a payment nobody can confirm holds back the next ones, is never sent again late, and is told to its owner', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    let sends = 0; const lose = async (method: string) => method === 'eth_sendRawTransaction' ? (sends++, '0x' + '0'.repeat(64)) : undefined; // The node takes it, then loses it.
    s.hook.rpc = method => method === 'eth_sendRawTransaction' ? lose(method) : undefined; await s.trigger(a.ruleId); await s.drain(); const early = sends; expect(early).toBeGreaterThan(0);
    s.plus(11 * 60_000); await s.drain('w', 3); expect(sends).toBe(early); s.hook.rpc = null;
    expect((await s.history())[0]).toMatchObject({ state: 'UNCERTAIN', attention: true }); expect((await s.history())[0]!.steps[0]).toMatchObject({ state: 'UNCERTAIN', code: 'SUBMISSION_STALE' });
    await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'PREVIOUS_EXECUTION_UNSETTLED' }); expect(s.evm.control.balance('USDC', PAYEE)).toBe(0n);
    // The owner takes the funds back with that same place in the wallet's order: the lost one can never happen now, and is settled as not executed.
    s.hook.rpc = (method, params) => method === 'eth_getTransactionCount' && params[1] === 'pending' ? Promise.resolve('0x1') : undefined;
    const back = await s.service.wallets.returnPrepare(s.owner, a.grant.grantId, 'TOKEN');
    s.hook.rpc = null;
    expect(back.nonce).toBe('0');
    const tx = { chainId: BigInt(back.chainId), nonce: BigInt(back.nonce), maxPriorityFeePerGas: BigInt(back.maxPriorityFeePerGas), maxFeePerGas: BigInt(back.maxFeePerGas), gasLimit: BigInt(back.gas), to: back.to, value: BigInt(back.value), data: back.data };
    await s.service.wallets.returnSubmit(s.owner, a.grant.grantId, await signAs(a.wallet.key, tx)); await s.drain('w', 2);
    expect((await s.history()).map(e => e.state)).toEqual(['BLOCKED', 'FAILED']); expect(s.evm.control.balance('USDC', s.owner.address)).toBe(usdc(100));
    expect((await s.executions(a.authorizationId)).budget[0]!.periods[0]).toMatchObject({ spent: '0', reserved: '0' });
  });
  it('alerts on stale bytes after even the first send failed, with no second signature', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    let attempts = 0;
    s.hook.rpc = method => method === 'eth_sendRawTransaction' ? (attempts++, Promise.reject(new Error('DELEGATION_RPC_UNAVAILABLE'))) : undefined;
    await s.trigger(a.ruleId); await s.drain();
    const early = attempts; expect(early).toBeGreaterThan(0);
    s.plus(11 * 60_000); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'UNCERTAIN', attention: true, steps: [{ code: 'SUBMISSION_STALE' }] });
    expect(attempts).toBe(early); expect(s.privy.control.signatures).toBe(1);
    expect((await s.executions(a.authorizationId)).budget[0]!.periods[0]).toMatchObject({ reserved: '25', spent: '0' });
  });
  it('recovers the end of a blocked step after a crash before releasing its budget', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    s.hook.rpc = method => method === 'eth_estimateGas' ? Promise.reject(new Error('execution reverted')) : undefined;
    await s.trigger(a.ruleId);
    const occurrence = (await t.db.query<{ occurrence_id: string }>('SELECT occurrence_id FROM automation_occurrences')).rows[0]!.occurrence_id, { executeOccurrence } = await import('./executor.ts');
    await expect(executeOccurrence({ ...s.deps, store: { ...s.deps.store, settleBudget: async () => { throw new Error('test crash'); } } }, occurrence, a.authorizationId)).rejects.toThrow('test crash');
    s.hook.rpc = null; await s.drain();
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SIMULATION_REVERTED' });
    expect((await s.executions(a.authorizationId)).budget[0]!.periods[0]).toMatchObject({ reserved: '0', spent: '0' });
    expect(s.privy.control.signatures).toBe(0);
  });
  it('comes back from a crash between signing and sending with the same bytes', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    s.hook.rpc = method => method === 'eth_sendRawTransaction' ? Promise.reject(new Error('DELEGATION_RPC_UNAVAILABLE')) : undefined; await s.trigger(a.ruleId); await s.drain();
    const before = (await s.rt.store.steps((await s.history())[0]!.executionId))[0]!.submission; s.hook.rpc = null; await s.drain('w', 3);
    expect((await s.history())[0]!.state).toBe('SETTLED'); expect((await s.rt.store.steps((await s.history())[0]!.executionId))[0]!.submission).toEqual(before); expect(s.privy.control.signatures).toBe(1); expect(s.evm.control.balance('USDC', PAYEE)).toBe(usdc(25));
  });
  it('waits while Privy does not answer, and signs nothing in the meantime', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address); s.privy.control.down = true;
    await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'QUEUED' });
    s.privy.control.down = false; await s.drain('w', 3); expect((await s.history())[0]!.state).toBe('SETTLED'); expect(s.privy.control.signatures).toBe(1);
  });
});

describe('pause, revoke, expire', { timeout: 60_000 }, () => {
  it('stops signing during an emergency pause and still allows recovery in closing mode', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'true');
    try { await s.trigger(a.ruleId); await s.drain(); } finally { vi.unstubAllEnvs(); }
    expect((await s.history())[0]?.code).toBe('EXECUTION_PAUSED');
    expect(s.privy.control.signatures).toBe(0);
    Object.assign(s.config.wallets!, { open: false });
    expect(await s.service.wallets.unavailable()).toBe('AUTOMATION_WALLETS_OFF');
    expect(await s.service.wallets.funds(s.owner, a.grant.grantId)).toMatchObject({ token: '100' });
    expect(await s.service.wallets.revoke(s.owner, a.authorizationId)).toMatchObject({ state: 'REVOCATION_REQUESTED' });
  });
  it('resume cannot resurrect a queued occurrence from before the pause', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    await s.trigger(a.ruleId);
    const rule = (await s.automations.ruleById(a.ruleId))!;
    const paused = await s.automations.setState(s.owner, a.ruleId, rule.version, 'PAUSED', s.now());
    await s.service.wallets.resume(s.owner, a.authorizationId, paused.version);
    await s.drain();
    expect((await s.history())[0]?.state).toBe('BLOCKED');
    expect(s.privy.control.signatures).toBe(0);
  });
  it('a paused automation starts nothing already queued, and pausing while it signs stops the payment', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    const pause = async () => { const rule = (await s.automations.ruleById(a.ruleId))!; await s.automations.setState(s.owner, a.ruleId, rule.version, 'PAUSED', s.now()); };
    await s.trigger(a.ruleId); await pause(); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'AUTOMATION_PAUSED' });
    const rule = (await s.automations.ruleById(a.ruleId))!; await s.automations.setState(s.owner, a.ruleId, rule.version, 'ACTIVE', s.now(), { nextEvaluationAt: new Date('2026-11-09T09:00:00Z'), scheduleCursor: s.now() });
    s.privy.control.beforeSign = pause; await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'AUTOMATION_PAUSED' }); expect(s.evm.control.balance('USDC', PAYEE)).toBe(0n);
  });
  it('revoking during the signature stores nothing; revoking after it sends nothing, and says it may not be the last word', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    s.privy.control.beforeSign = async () => { s.privy.control.beforeSign = null; await s.service.wallets.revoke(s.owner, a.authorizationId); }; await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'AUTHORIZATION_REVOKED' }); expect(s.evm.control.balance('USDC', PAYEE)).toBe(0n);
    const b = await s.authorize(); s.fund(b.wallet.address); let revoked = false;
    s.hook.rpc = method => method === 'eth_getTransactionByHash' && !revoked ? (async () => { revoked = true; await s.service.wallets.revoke(s.owner, b.authorizationId); return null; })() : undefined;
    await s.trigger(b.ruleId); await s.drain('w', 2);
    const e = (await s.history()).find(x => x.authorizationId === b.authorizationId)!; expect(e).toMatchObject({ state: 'UNCERTAIN', attention: true }); expect(e.steps[0]).toMatchObject({ code: 'SUBMISSION_WITHHELD' }); expect(s.evm.control.balance('USDC', PAYEE)).toBe(0n);
  });
  it('is revoked only once Privy says the key is gone; until then it is requested, and FloFi already uses nothing', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    const g = await s.service.wallets.revoke(s.owner, a.authorizationId); expect(g).toMatchObject({ state: 'REVOCATION_REQUESTED', revocation: { kind: 'REMOVE_AUTOMATION_SIGNER' } });
    expect((await s.automations.ruleById(a.ruleId))!.state).toBe('PAUSED');
    expect(await s.service.credentialRevocationComplete(s.owner, a.grant.grantId, {})).toMatchObject({ state: 'UNCERTAIN' });
    s.privy.removeSigners(a.wallet.address); expect(await s.service.credentialRevocationComplete(s.owner, a.grant.grantId, {})).toMatchObject({ state: 'REVOKED' });
    // Its wallet is free again, for a new automation with a new permission.
    const next = await s.authorize(s.source(), await s.enroll(s.source(), a.wallet)); s.fund(a.wallet.address); await expect(s.service.wallets.returnPrepare(s.owner, a.grant.grantId, 'TOKEN')).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
    await s.trigger(next.ruleId); await s.drain('w', 2); expect(s.evm.control.balance('USDC', PAYEE)).toBe(usdc(25));
  });
  it('ends on its last day', async () => {
    const s = await setup(), a = await s.authorize(s.source(send(), { expiresAt: '2026-11-10T00:00:00Z' })); s.fund(a.wallet.address); await s.trigger(a.ruleId); await s.trigger(a.ruleId); s.set('2026-11-10T00:00:01Z'); await s.drain('w', 2);
    expect((await s.history()).every(e => e.state === 'BLOCKED')).toBe(true); expect(s.privy.control.signatures).toBe(0);
  });
});

describe('whose it is', { timeout: 60_000 }, () => {
  it('refuses a wallet that is not one person\'s, that another key already signs with, that is the main wallet, or that is already in use', async () => {
    const s = await setup(), src = s.source(), prepare = (walletAddress: string, source = src, person?: string) => s.service.wallets.prepare(s.owner, { accessToken: s.privy.accessToken(person), source, walletAddress, passkeyId: s.passkeyId });
    const foreign = await s.privy.createWallet('did:privy:another1');
    await expect(prepare(foreign.address)).rejects.toThrow('AUTOMATION_WALLET_NOT_FOUND');
    await expect(prepare(foreign.address, src, 'did:privy:another1')).rejects.toThrow('AUTOMATION_WALLET_FLOFI_ACCOUNT_REQUIRED');
    const shared = (await s.privy.createWallet('did:privy:shared01')); (s.privy.quorums.get(shared.ownerId!)! as { authorization_keys: unknown[] }).authorization_keys.push({ public_key: 'x' }); await expect(prepare(shared.address, src, 'did:privy:shared01')).rejects.toThrow('AUTOMATION_WALLET_OWNER_UNEXPECTED');
    const free = (await s.privy.createWallet('did:privy:none0001')); free.ownerId = null; await expect(prepare(free.address, src, 'did:privy:none0001')).rejects.toThrow('AUTOMATION_WALLET_OWNER_UNEXPECTED');
    await expect(prepare(s.owner.address)).rejects.toThrow('AUTOMATION_WALLET_SEPARATE_REQUIRED'); await expect(prepare('0x' + '12'.repeat(20))).rejects.toThrow('AUTOMATION_WALLET_NOT_FOUND');
    const own = (await s.privy.createWallet()); await expect(prepare(own.address, s.source(send({ recipient: own.address })))).rejects.toThrow('AUTOMATION_WALLET_PAYS_ITSELF');
    const a = await s.authorize(); await expect(prepare(a.wallet.address)).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
    await expect(s.service.wallets.create(s.owner, { source: src, grantId: a.grant.grantId })).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
  });
  it('serializes two owners on one wallet and releases an abandoned unsigned enrollment', async () => {
    const s = await setup(), wallet = await s.privy.createWallet();
    const owner = { namespace: 'eip155' as const, address: (await evmWallet()).address };
    const key = createTestAuthenticator({ credentialId: randomBytes(32) }), { challenge } = await s.service.passkeyOptions(owner);
    const { passkeyId } = await s.service.passkeyRegister(owner, { ...key.register(fromB64url(challenge), ORIGIN, 'localhost'), challenge, label: 'Second' });
    const input = { source: s.source(), accessToken: s.privy.accessToken(), walletAddress: wallet.address, passkeyId };
    const first = await s.service.wallets.prepare(s.owner, { ...input, passkeyId: s.passkeyId });
    await expect(s.service.wallets.prepare(owner, input)).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
    s.plus(31 * 60_000); await s.rt.store.expireAuthorizations(s.now(), 10);
    expect((await s.rt.store.grant(s.owner, first.grantId))?.state).toBe('FAILED');
    const second = await s.service.wallets.prepare(owner, input);
    expect(second.state).toBe('PENDING_SIGNATURE');
    await expect(s.service.wallets.complete(s.owner, first.grantId, {})).rejects.toThrow('CREDENTIAL_FAILED');
  });
  it('the statement has to be signed by the automation wallet, for this owner, and another owner reaches none of it', async () => {
    const s = await setup(), wallet = (await s.privy.createWallet()), g = await s.service.wallets.prepare(s.owner, { accessToken: s.privy.accessToken(), source: s.source(), walletAddress: wallet.address, passkeyId: s.passkeyId }), e = g.enrollment as { digest: string; policyId: string }; s.privy.addSigner(wallet.address, e.policyId);
    await expect(s.service.wallets.complete(s.owner, g.grantId, { signature: await s.main.signDigest(e.digest) })).rejects.toThrow('ENROLLMENT_SIGNER_MISMATCH');
    const stranger = { namespace: 'eip155' as const, address: '0x' + '77'.repeat(20) };
    const theirs = await signDigestAs(wallet.key, e.digest);
    for (const attempt of [() => s.service.wallets.complete(stranger, g.grantId, { signature: theirs }), () => s.service.wallets.funds(stranger, g.grantId), () => s.service.wallets.returnPrepare(stranger, g.grantId, 'TOKEN'), () => s.service.wallets.create(stranger, { source: s.source(), grantId: g.grantId })])
      await expect(attempt()).rejects.toThrow('CREDENTIAL_NOT_FOUND');
    const a = await s.authorize(); await expect(s.service.wallets.revoke(stranger, a.authorizationId)).rejects.toThrow('AUTHORIZATION_NOT_FOUND');
  });
  it('a different automation needs a different permission: amount, payee, fee and last day are the ones that were signed', async () => {
    const s = await setup(), x = await s.enroll();
    for (const [src, code] of [[s.source(send({ amount: '26' })), 'AUTHORIZATION_WORKFLOW_MISMATCH'], [s.source(send({ recipient: '0x' + 'aa'.repeat(20) })), 'AUTHORIZATION_WORKFLOW_MISMATCH'], [s.source(send(), { maxNetworkFee: '1' }), 'AUTHORIZATION_WORKFLOW_MISMATCH'], [s.source(send(), { expiresAt: '2027-06-01T00:00:00Z' }), 'AUTHORIZATION_WORKFLOW_MISMATCH']] as const)
      await expect(s.service.wallets.create(s.owner, { source: src, grantId: x.grant.grantId })).rejects.toThrow(code);
  });
  it('returns funds to the owner and to no one else, and only what the owner signed', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address);
    expect(await s.service.wallets.funds(s.owner, a.grant.grantId)).toMatchObject({ token: '100', native: '0.1', perExecution: '25', executionsFunded: 4, feeFunded: true });
    const p = await s.service.wallets.returnPrepare(s.owner, a.grant.grantId, 'NATIVE'); expect(p).toMatchObject({ to: s.owner.address, recipient: s.owner.address, symbol: 'ETH' });
    const tx = { chainId: 8453n, nonce: BigInt(p.nonce), maxPriorityFeePerGas: BigInt(p.maxPriorityFeePerGas), maxFeePerGas: BigInt(p.maxFeePerGas), gasLimit: BigInt(p.gas), to: p.to, value: BigInt(p.value), data: p.data }, submit = (raw: string) => s.service.wallets.returnSubmit(s.owner, a.grant.grantId, raw);
    await expect(submit(await signAs(a.wallet.key, { ...tx, to: PAYEE }))).rejects.toThrow('AUTOMATION_WALLET_RETURN_MISMATCH'); await expect(submit(await signAs((await s.privy.createWallet()).key, tx))).rejects.toThrow('AUTOMATION_WALLET_RETURN_MISMATCH');
    await expect(submit(await signAs(a.wallet.key, { ...tx, to: USDC.asset, value: 0n, data: D.ERC20_TRANSFER_METHOD + PAYEE.slice(2).padStart(64, '0') + '1'.padStart(64, '0') }))).rejects.toThrow('AUTOMATION_WALLET_RETURN_MISMATCH');
    await submit(await signAs(a.wallet.key, tx)); expect(BigInt(String(await s.evm.rpc('eth_getBalance', [s.owner.address, 'latest'])))).toBe(BigInt(p.value));
  });
});

describe('what can be automatic', { timeout: 60_000 }, () => {
  it('says exactly why an automation cannot run by itself, and creates nothing', async () => {
    const s = await setup(), why = async (src: unknown) => (await s.service.wallets.preview(s.owner, src)).problem, swap = { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '25', slippageBps: 50 };
    expect((await s.service.wallets.preview(s.owner, s.source())).automation).toMatchObject({ symbol: 'USDC', amount: '25', recipient: PAYEE, credited: false, network: 'Base' });
    expect((await s.service.wallets.preview(s.owner, s.source(deposit()))).automation).toMatchObject({ recipient: s.owner.address, credited: true });
    const steps = { kind: 'PLAN', strategy: { version: 2, steps: [send().strategy, { ...send().strategy, amount: '1' }].map(step => Object.fromEntries(Object.entries(step).filter(([key]) => key !== 'version'))) } };
    for (const [src, code] of [[s.source(swap), 'AUTOMATION_WALLET_SWAPS_OFF'], [s.source(steps), 'AUTOMATION_WALLET_ONE_STEP_ONLY'], [s.source(send({ asset: 'ETH' })), 'AUTOMATION_WALLET_ASSET_UNSUPPORTED'], [s.source(send({ network: 'arbitrum-one' })), 'AUTOMATION_WALLET_CHAIN_OFF'],
      [s.source(send({ network: 'solana', asset: 'USDC', recipient: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin' })), 'AUTOMATION_WALLET_EVM_ONLY'], [s.source(send(), { budget: { amount: '24', period: 'MONTH' } }), 'MANIFEST_BUDGET_BELOW_EXECUTION'], [s.source(send(), { maxNetworkFee: '0' }), 'MANIFEST_NETWORK_FEE_REQUIRED'],
      [s.source(send(), { expiresAt: '2026-11-02T08:30:00Z' }), 'AUTOMATION_EXPIRES_BEFORE_FIRST_RUN'], [{ version: 1, automation: {}, terms: {} }, 'DELEGATION_INPUT_INVALID']] as const) expect(await why(src), code).toBe(code);
    expect(s.privy.log.filter(r => r.method === 'POST' && r.path === '/v1/policies')).toEqual([]); expect((await t.db.query('SELECT 1 FROM automation_rules')).rowCount).toBe(0);
  });
  it('is not offered without its migration, and the retired executor stays retired', async () => {
    const s = await setup(), run = (method: Parameters<typeof runDelegationOperation>[3], ...args: unknown[]) => runDelegationOperation(s.service, s.owner, [s.owner], method, args);
    for (const [method, args] of [['credentialPrepare', [{}]], ['credentialComplete', ['grt_' + 'a'.repeat(26), {}]], ['automationCreate', [{}]], ['authorizationReview', ['dau_' + 'a'.repeat(26)]], ['authorizationSign', ['dau_' + 'a'.repeat(26), 1, {}]], ['executionResume', ['dex_' + 'a'.repeat(26)]]] as const)
      await expect(run(method, ...args), method).rejects.toThrow('EXECUTOR_FUNDED_GAS_RETIRED');
    expect((await s.service.overview(s.owner)).availability).toMatchObject({ executor: 'EXECUTOR_FUNDED_GAS_RETIRED', automationWallet: { unavailable: null, chains: [BASE] } });
    await t.db.query('DROP INDEX credential_grants_automation_wallet');
    expect((await s.service.overview(s.owner)).availability.automationWallet).toMatchObject({ unavailable: 'AUTOMATION_WALLET_SCHEMA_REQUIRED' });
    await expect(run('automationWalletPrepare', { source: s.source(), walletAddress: (await s.privy.createWallet()).address, passkeyId: s.passkeyId })).rejects.toThrow('AUTOMATION_WALLET_SCHEMA_REQUIRED');
  });
  describe('two pages open on one new wallet', () => {
    /** The second page replaces the first one's setup, or closes it before it prepares its own, as the screen does. */
    async function two(how: 'replaced' | 'closed' = 'replaced') {
      const s = await setup(), wallet = await s.privy.createWallet(), policy = (g: GrantView) => (g.enrollment as { policyId: string }).policyId;
      const prepare = () => s.service.wallets.prepare(s.owner, { accessToken: s.privy.accessToken(), source: s.source(), walletAddress: wallet.address, passkeyId: s.passkeyId });
      const first = await prepare(); if (how === 'closed') expect(await s.service.credentialRevoke(s.owner, first.grantId)).toMatchObject({ state: 'FAILED', interrupted: true, absent: true });
      s.plus(1_000); const second = await prepare();
      return { s, wallet, prepare, first, second, policy, signers: () => wallet.signers.length };
    }
    it.each([['replaced', 'still open'], ['closed', 'still open'], ['replaced', 'cancelled too'], ['closed', 'cancelled too']] as const)('the key one of them adds for the setup the other %s can be taken off, with the newer setup %s, and the wallet is used again', async (how, newer) => {
      const { s, wallet, prepare, first, second, policy, signers } = await two(how);
      if (newer === 'cancelled too') expect(await s.service.credentialRevoke(s.owner, second.grantId)).toMatchObject({ state: 'FAILED', interrupted: true, absent: true });
      // The page that was left open goes on: Privy takes the key, and FloFi accepts nothing for it.
      s.privy.addSigner(wallet.address, policy(first));
      await expect(s.service.wallets.complete(s.owner, first.grantId, { signature: await signDigestAs(wallet.key, (first.enrollment as { digest: string }).digest) })).rejects.toThrow('CREDENTIAL_FAILED');
      await expect(prepare()).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
      expect(await s.service.credentialRevoke(s.owner, second.grantId)).toMatchObject({ revocation: { kind: 'REMOVE_AUTOMATION_SIGNER', wallet: wallet.address } });
      await expect(s.service.credentialRevocationComplete(s.owner, second.grantId, {})).rejects.toThrow('AUTOMATION_SIGNER_NOT_REMOVED');
      s.privy.removeSigners(wallet.address);
      expect(await s.service.credentialRevocationComplete(s.owner, second.grantId, {})).toMatchObject({ state: 'FAILED', interrupted: true, absent: true });
      expect(signers()).toBe(0); expect((await prepare()).state).toBe('PENDING_SIGNATURE'); expect(s.privy.control.signatures).toBe(0);
    });
    it('both keys are taken off together, and one FloFi does not know keeps all of them where they are', async () => {
      const { s, wallet, first, second, policy } = await two(); s.privy.addSigner(wallet.address, policy(first)); s.privy.addSigner(wallet.address, policy(second));
      expect(await s.service.credentialRevoke(s.owner, second.grantId)).toMatchObject({ revocation: { kind: 'REMOVE_AUTOMATION_SIGNER' } });
      // The replaced one cannot ask for it: the newer has the wallet.
      await expect(s.service.credentialRevoke(s.owner, first.grantId)).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
      s.privy.addSigner(wallet.address, 'policy-of-somebody-else'); await expect(s.service.credentialRevoke(s.owner, second.grantId)).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
      // Privy may keep one key with both policies: both known is offered, one unknown among them is not.
      for (const [more, known] of [[policy(second), true], ['policy-of-somebody-else', false]] as const) { s.privy.removeSigners(wallet.address); s.privy.addSigner(wallet.address, policy(first)); wallet.signers[0]!.override_policy_ids.push(more); const asked = s.service.credentialRevoke(s.owner, second.grantId); await (known ? expect(asked).resolves.toMatchObject({ revocation: { kind: 'REMOVE_AUTOMATION_SIGNER' } }) : expect(asked).rejects.toThrow('AUTOMATION_WALLET_IN_USE')); }
      // Another key and a key with no policy are refused too.
      wallet.signers = [{ signer_id: 'another-signer', override_policy_ids: [policy(first)] }]; await expect(s.service.credentialRevoke(s.owner, second.grantId)).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
      s.privy.removeSigners(wallet.address); s.privy.addSigner(wallet.address, policy(first)); wallet.signers[0]!.override_policy_ids = []; await expect(s.service.credentialRevoke(s.owner, second.grantId)).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
    });
    it('a policy counts as closed only on its own wallet, of its own account, and never while a permission has it', async () => {
      const { s, wallet, first, second, policy } = await two(), other = await s.enroll(); s.privy.addSigner(wallet.address, other.policyId); await expect(s.service.credentialRevoke(s.owner, second.grantId)).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
      const grant = (await s.rt.store.grant(s.owner, second.grantId))!, closed = (more: object) => s.rt.store.closedWalletPolicies({ ...grant, ...more });
      expect(await closed({})).toEqual([policy(first)]); expect(await closed({ enrollment: { ...grant.enrollment, accountId: 'another-account' } })).toEqual([]); expect(await closed({ enrollment: {} })).toEqual([]); expect(await closed({ walletAddress: other.wallet.address })).toEqual([]); expect(await closed({ chain: 'eip155:1' })).toEqual([]);
    });
  });
  it('the store itself refuses bytes of a grant that name another payer', async () => {
    const s = await setup(), a = await s.authorize(); s.fund(a.wallet.address); await s.trigger(a.ruleId);
    const prepare = s.rt.store.prepareSubmission; (s.rt.store as { prepareSubmission: typeof prepare }).prepareSubmission = (id, step, submission, use, now) => prepare(id, step, { ...submission, from: s.owner.address }, use, now);
    await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'EXECUTOR_GAS_PAYER_REFUSED' });
  });
  it('the policy of a deposit names the pool, the asset, the amount and the wallet it credits', () => {
    const p = policyOf({ mechanism: 'EVM_PRIVY_AUTOMATION_WALLET_V1', kind: 'AUTOMATION_WALLET', chain: BASE, workflowHash: '0x' + '1'.repeat(64), maxNetworkFee: '1', validFrom: '2026-11-02T08:00:00Z', expiresAt: '2026-12-31T00:00:00Z',
      calls: [{ kind: 'ERC20_APPROVE', token: USDC.asset, spender: USDC.pool, amount: '5' }, { kind: 'AAVE_V3_SUPPLY', pool: USDC.pool, asset: USDC.asset, amount: '5', onBehalfOf: PAYEE }] }, 'grt_x');
    expect(p.rules.map(r => [r.name, r.method, r.conditions.map(c => c.field)])).toEqual([['Approve', 'eth_signTransaction', ['to', 'chain_id', 'value', 'approve.spender', 'approve.amount', 'current_unix_timestamp']], ['Deposit', 'eth_signTransaction', ['to', 'chain_id', 'value', 'supply.asset', 'supply.amount', 'supply.onBehalfOf', 'current_unix_timestamp']]]);
  });
});

/** 2,500 USDC for one WETH, in the double's unit: wei of WETH for one USDC. */
const PRICE = 400_000_000_000_000n;
const buy = (patch: Record<string, unknown> = {}) => ({ kind: 'ROUTE', asset: 'WETH', side: 'BUY', network: 'base', amount: '25', slippageBps: 100, ...patch });
describe('swaps', { timeout: 60_000 }, () => {
  const least = { minimumReceived: '0.009' };
  it('rechecks the switch for a pending enrollment and an outstanding passkey challenge', async () => {
    const s = await setup({ swaps: true }), source = s.source(buy(), least), a = await s.enroll(source);
    const c = await s.service.wallets.create(s.owner, { source, grantId: a.grant.grantId }), review = await s.service.authorizationReview(s.owner, c.authorizationId);
    const wallet = await s.privy.createWallet(), pending = await s.service.wallets.prepare(s.owner, { accessToken: s.privy.accessToken(), source, walletAddress: wallet.address, passkeyId: s.passkeyId });
    const e = pending.enrollment as { digest: string; policyId: string };
    s.privy.addSigner(wallet.address, e.policyId);
    Object.assign(s.config.wallets!, { swaps: false });
    await expect(s.service.wallets.complete(s.owner, pending.grantId, { signature: await signDigestAs(wallet.key, e.digest) })).rejects.toThrow('AUTOMATION_WALLET_SWAPS_OFF');
    await expect(s.service.authorizationSign(s.owner, c.authorizationId, review.revision, s.passkey.assert(fromB64url(review.challenge), ORIGIN, 'localhost'))).rejects.toThrow('AUTOMATION_WALLET_SWAPS_OFF');
    expect((await s.rt.store.authorization(s.owner, c.authorizationId))?.state).toBe('PENDING_SIGNATURE');
    s.privy.removeSigners(wallet.address);
    s.privy.addSigner(wallet.address, 'other-policy');
    await expect(s.service.credentialRevoke(s.owner, pending.grantId)).rejects.toThrow('AUTOMATION_WALLET_IN_USE');
    s.privy.removeSigners(wallet.address);
    for (const state of ['PENDING_SIGNATURE', 'FAILED']) {
      // A late attachment by another tab must still be removable after cancellation.
      s.privy.addSigner(wallet.address, e.policyId);
      expect(await s.service.credentialRevoke(s.owner, pending.grantId)).toMatchObject({ state, revocation: { kind: 'REMOVE_AUTOMATION_SIGNER' } });
      await expect(s.service.credentialRevocationComplete(s.owner, pending.grantId, {})).rejects.toThrow('AUTOMATION_SIGNER_NOT_REMOVED');
      s.privy.removeSigners(wallet.address);
      expect(await s.service.credentialRevocationComplete(s.owner, pending.grantId, {})).toMatchObject({ state: 'FAILED', interrupted: true, absent: true });
    }
    s.fund(wallet.address);
    expect(await s.service.wallets.returnPrepare(s.owner, pending.grantId, 'TOKEN')).toMatchObject({ recipient: s.owner.address });
    expect(s.privy.control.signatures).toBe(0);
  });
  it('the policy reads the router\'s own bytes: its named function has the router\'s selector and the same layout', () => {
    expect(D.selectorOf(FLAT_SIGNATURE)).toBe(D.EXACT_INPUT_SINGLE_METHOD); expect(D.selectorOf('exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))')).toBe(D.EXACT_INPUT_SINGLE_METHOD);
    const data = D.workflowCallData({ kind: 'UNISWAP_V3_EXACT_INPUT_SINGLE', router: SWAP_VENUES[BASE]!.router, tokenIn: USDC.asset, tokenOut: WETH.asset, fee: 500, amountIn: 7n, amountOutMinimum: 9n }, PAYEE).data;
    expect(D.abiDecode(['address', 'address', 'uint256', 'address', 'uint256', 'uint256', 'uint256'], D.bytesOf('0x' + data.slice(10)))).toEqual([USDC.asset, WETH.asset, 500n, PAYEE, 7n, 9n, 0n]);
  });
  it('buys on each due date from the automation wallet into the owner\'s own, at the price of the moment, with no signature of the owner', async () => {
    const s = await setup({ swaps: true }), src = s.source(buy(), least), seen = await s.service.wallets.preview(s.owner, src);
    expect(seen).toMatchObject({ ok: true, automation: { symbol: 'USDC', amount: '25', recipient: s.owner.address, credited: true, feeSymbol: 'ETH', bought: { symbol: 'WETH', now: '0.01' }, manifest: { minimumReceive: { symbol: 'WETH', amount: '0.009' }, maxSlippageBps: 100 } } });
    const a = await s.authorize(src), signed = s.main.signatures; s.fund(a.wallet.address);
    await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ state: 'RECONCILED', spent: [{ symbol: 'USDC', amount: '25' }], received: [{ symbol: 'WETH', amount: '0.01' }] }] });
    const [step] = await s.rt.store.steps((await s.history())[0]!.executionId);
    // BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001: for the strategy it is one purchase, with the gas its receipt says, attributed by its occurrence. The same read for another owner has nothing.
    const facts = (owner: typeof s.owner) => factsOf(s, owner);
    expect(await facts(s.owner)).toMatchObject([{ strategyId: a.ruleId, about: { kind: 'RECURRING_TRADE', assets: ['ETH', 'WETH'] }, occurrences: [{ status: 'COMPLETED' }], movements: [{ kind: 'TRADE', spent: [{ units: '25000000', asset: { symbol: 'USDC' } }], received: [{ units: '10000000000000000', asset: { symbol: 'ETH' } }],
      networkFees: [{ units: (step!.reconciliation as unknown as { evidence: { networkFee: string } }).evidence.networkFee, asset: { symbol: 'ETH' } }] }] }]);
    expect(await facts({ ...s.owner, address: `0x${'9'.repeat(40)}` })).toEqual([]);
    // Where FloFi collects no fee, the swap is the whole amount and nothing says one was taken.
    expect(automaticFeeOf(step!.reconciliation)).toBeNull(); expect(seen.automation!.manifest.platformFee).toBeUndefined(); expect((await s.history())[0]!.steps[0]!.platformFee).toBeUndefined();
    expect((await t.db.query('SELECT 1 FROM platform_fee_ledger')).rows).toHaveLength(0);
    expect(s.evm.control.balance('WETH', s.owner.address)).toBe(10n ** 16n); expect(s.evm.control.balance('WETH', a.wallet.address)).toBe(0n); expect(s.evm.control.balance('USDC', a.wallet.address)).toBe(usdc(75));
    // The next one is quoted again: another price, another minimum, the same permission.
    s.evm.control.setPrice(PRICE * 11n / 10n); await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ received: [{ amount: '0.011' }] }] });
    expect(s.main.signatures).toBe(signed); expect(s.privy.control.signatures).toBe(4);
    expect((await s.executions(a.authorizationId)).budget[0]!.periods).toEqual([{ period: 'MONTH', limit: '100', spent: '50', reserved: '0', remaining: '50' }]);
  });
  it('sells when its price is met, and sells ETH itself with one signature and no approval', async () => {
    const s = await setup({ swaps: true }), sell = (asset: string, amount: string) => ({ version: 1, automation: { version: 1, name: 'Sell high', kind: 'PRICE_TRIGGER', timezone: 'UTC', action: buy({ asset, side: 'SELL', amount }), limits: NO_LIMITS, expiresAt: null, condition: { type: 'PRICE_ABOVE', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 } }, terms: { budget: { amount: '1', period: 'MONTH' }, maxExecutionsPerPeriod: null, maxNetworkFee: '0.01', expiresAt: '2026-12-31T00:00:00Z', minimumReceived: '20' } });
    let priceUsd = '2900';
    Object.assign(s.evaluator.price, { observe: async (asset: string, now: Date) => ({ ok: true, observation: { asset, priceUsd, observedAt: now.toISOString(), receivedAt: now.toISOString(), source: 'FIXTURE', evidence: 'MOCKED', provenance: {} } }) });
    Object.assign(s.deps, { priceHolds: async () => Number(priceUsd) > 3000 });
    for (const [asset, signatures] of [['WETH', 2], ['ETH', 1]] as const) {
      const before = s.privy.control.signatures, a = await s.authorize(sell(asset, '0.01')); priceUsd = '2900';
      s.evm.control.fund(a.wallet.address, 'WETH', asset === 'WETH' ? 10n ** 16n : 0n); s.evm.control.fundNative(a.wallet.address, eth / 10n);
      await s.trigger(a.ruleId); await s.drain(); expect(s.privy.control.signatures).toBe(before);
      priceUsd = '3100'; await s.trigger(a.ruleId); await s.drain('w', 2);
      expect((await s.history()).find(e => e.authorizationId === a.authorizationId)).toMatchObject({ state: 'SETTLED', steps: [{ spent: [{ symbol: asset, amount: '0.01' }], received: [{ symbol: 'USDC', amount: '25' }] }] });
      expect(s.privy.control.signatures - before).toBe(signatures);
      expect(await s.service.wallets.funds(s.owner, a.grant.grantId)).toMatchObject({ symbol: asset, single: asset === 'ETH', feeSymbol: 'ETH' });
      expect((await s.executions(a.authorizationId)).budget[0]).toMatchObject({ symbol: asset, periods: [{ limit: '1', spent: '0.01', reserved: '0', remaining: '0.99' }] });
      if (asset === 'ETH') await expect(s.service.wallets.returnPrepare(s.owner, a.grant.grantId, 'TOKEN')).rejects.toThrow('DELEGATION_INPUT_INVALID');
    }
    expect(s.evm.control.balance('USDC', s.owner.address)).toBe(usdc(50));
  });
  it('signs that swap and no other: recipient, tokens, amount, minimum, network, value, router and method are refused by the policy', async () => {
    const s = await setup({ swaps: true }), a = await s.authorize(s.source(buy(), least)), wallet = { walletId: a.wallet.id, address: a.wallet.address }, signer = privyWalletSigner(s.privy.app, () => s.privy.authorizationKey, s.privy.transport), router = SWAP_VENUES[BASE]!.router;
    const call = (patch: Partial<{ tokenIn: string; tokenOut: string; amountIn: bigint; amountOutMinimum: bigint }> = {}, to = s.owner.address) => D.workflowCallData({ kind: 'UNISWAP_V3_EXACT_INPUT_SINGLE', router, tokenIn: USDC.asset, tokenOut: WETH.asset, fee: 500, amountIn: usdc(25), amountOutMinimum: 9n * 10n ** 15n, ...patch }, to).data;
    const tx = (patch: Partial<erc7710.Eip1559> = {}): erc7710.Eip1559 => ({ chainId: 8453n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 10n, gasLimit: 200_000n, to: router, value: 0n, data: call(), ...patch }), other = AAVE_V3_LENDING_PROFILES.find(p => p.chain === BASE && ![USDC.asset, WETH.asset].includes(p.asset))!.asset;
    await expect(signer.signAutomationTransaction(wallet, tx(), 'a'.repeat(24))).resolves.toMatchObject({ raw: expect.stringMatching(/^0x02/) });
    const { net, fee, debit } = platformFeeAmounts(usdc(25), PLATFORM_FEE_TREATMENT.swap!);
    expect(net + fee).toBe(debit);
    const withFee = encodeSwapWithPlatformFee({ tokenIn: USDC.asset, tokenOut: WETH.asset, fee: 500, recipient: s.owner.address, amountIn: net,
      amountOutMinimum: 9n * 10n ** 15n, sqrtPriceLimitX96: 0n, deadline: BigInt(s.now().getTime() / 1000 + 300), platformFee: { amount: fee, treasury: PAYEE } });
    const feeOnly = D.ERC20_TRANSFER_METHOD + PAYEE.slice(2).padStart(64, '0') + fee.toString(16).padStart(64, '0');
    for (const attempt of [tx({ data: '0x' + Buffer.from(withFee).toString('hex') }), tx({ to: USDC.asset, data: feeOnly })])
      await expect(signer.signAutomationTransaction(wallet, attempt, 'f'.repeat(24))).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    expect(s.privy.control.signatures).toBe(1);
    for (const [why, patch] of Object.entries({ recipient: { data: call({}, PAYEE) }, 'the wallet itself': { data: call({}, a.wallet.address) }, bought: { data: call({ tokenOut: other }) }, sold: { data: call({ tokenIn: other }) }, amount: { data: call({ amountIn: usdc(25) + 1n }) }, 'a price to stop at': { data: call().slice(0, -1) + '1' }, minimum: { data: call({ amountOutMinimum: 9n * 10n ** 15n - 1n }) },
      network: { chainId: 1n }, value: { value: 1n }, router: { to: USDC.pool }, multicall: { data: D.selectorOf('multicall(uint256,bytes[])') + call().slice(10) }, other: { data: D.selectorOf('exactInput((bytes,address,uint256,uint256))') + call().slice(10) }, transfer: { to: USDC.asset, data: D.ERC20_TRANSFER_METHOD + PAYEE.slice(2).padStart(64, '0') + '1'.padStart(64, '0') },
      'approval of another': { to: USDC.asset, data: D.APPROVE_METHOD + PAYEE.slice(2).padStart(64, '0') + '1'.padStart(64, '0') } } as Record<string, Partial<erc7710.Eip1559>>))
      await expect(signer.signAutomationTransaction(wallet, tx(patch), 'b'.repeat(24)), why).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
    s.set('2026-12-31T00:00:00Z'); await expect(signer.signAutomationTransaction(wallet, tx(), 'c'.repeat(24))).rejects.toThrow('AUTOMATION_WALLET_SIGNATURE_REFUSED');
  });
  it('takes no price from a pool that would swap only a part, and waits for a node that does not answer instead of taking a worse one', async () => {
    const s = await setup({ swaps: true }), a = await s.authorize(s.source(buy(), least)); s.fund(a.wallet.address); const quoter = SWAP_VENUES[BASE]!.quoter, asks = (method: string, params: readonly unknown[]) => method === 'eth_call' && (params[0] as { to: string }).to === quoter;
    s.hook.rpc = (method, params) => asks(method, params) ? s.evm.rpc(method, params).then(r => String(r).slice(0, 66) + 4295128740n.toString(16).padStart(64, '0') + '0'.repeat(128)) : undefined;
    await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SWAP_QUOTE_UNAVAILABLE' });
    let asked = 0; s.hook.rpc = (method, params) => asks(method, params) && ++asked === 1 ? Promise.reject(new Error('rate limit exceeded')) : undefined;
    expect((await s.service.wallets.preview(s.owner, s.source(buy(), least))).automation).toMatchObject({ bought: { now: null } }); asked = 0;
    await s.trigger(a.ruleId); await s.drain(); expect((await s.history())[0]!.state).toBe('RUNNING'); expect(s.privy.control.signatures).toBe(0);
    // Nor is a busy node one that cannot simulate: the plan would set aside the gas of the worst case.
    let simulated = 0; s.hook.rpc = method => method === 'eth_simulateV1' && ++simulated === 1 ? Promise.reject(new Error('too many requests')) : undefined;
    await s.drain(); expect((await s.history())[0]!.state).toBe('RUNNING'); expect(s.privy.control.signatures).toBe(0); await s.drain('w', 2); expect((await s.history())[0]!.state).toBe('SETTLED');
  });
  it('adds on Arbitrum One what posting the transaction costs, as the network itself estimates it', async () => {
    const asked: unknown[] = [], rpc = async (_: string, params: readonly unknown[]) => { asked.push(params[0]); return '0x' + [267n, 1n, 2n].map(v => v.toString(16).padStart(64, '0')).join(''); }, t = { chain: 'eip155:42161', provenance: 'MOCKED' as const, rpc }, call = { to: SWAP_VENUES['eip155:42161']!.router, data: '0x04e45aaf' + 'ab'.repeat(224) };
    expect(await postingGas(t, 'eip155:42161', call)).toBe(267n); expect(await postingGas(t, BASE, call)).toBe(0n);
    expect(asked).toEqual([{ to: '0x00000000000000000000000000000000000000c8', data: '0x77d488a2' + call.to.slice(2).padStart(64, '0') + [0n, 96n, 228n].map(v => v.toString(16).padStart(64, '0')).join('') + call.data.slice(2) + '0'.repeat(56) }]);
    await expect(postingGas({ ...t, rpc: async () => '0x' }, 'eip155:42161', call)).rejects.toThrow('DELEGATION_RPC_UNAVAILABLE');
  });
  it('does not buy under the owner\'s minimum, signs nothing then, and buys again when the price is back', async () => {
    const s = await setup({ swaps: true }), a = await s.authorize(s.source(buy(), least)); s.fund(a.wallet.address);
    s.evm.control.setPrice(PRICE * 8n / 10n); await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SWAP_BELOW_MINIMUM' }); expect(s.privy.control.signatures).toBe(0);
    s.evm.control.setPrice(PRICE); await s.trigger(a.ruleId); await s.drain('w', 2); expect((await s.history())[0]!.state).toBe('SETTLED');
  });
  it('sends nothing at a price that left after it was signed, and the same bytes when it comes back in time', async () => {
    const s = await setup({ swaps: true }), a = await s.authorize(s.source(buy(), least)); s.fund(a.wallet.address);
    s.privy.control.beforeSign = async () => { s.evm.control.setPrice(PRICE * 97n / 100n); };
    await s.trigger(a.ruleId); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'UNCERTAIN', steps: [{ code: 'SUBMISSION_WITHHELD' }] }); expect(s.evm.control.balance('USDC', a.wallet.address)).toBe(usdc(100)); expect((await s.executions(a.authorizationId)).budget[0]!.periods[0]).toMatchObject({ reserved: '25', spent: '0' });
    s.evm.control.setPrice(PRICE); await s.drain('w', 3); expect((await s.history())[0]!.state).toBe('SETTLED'); expect(s.privy.control.signatures).toBe(2);
  });
  it('a crash between the approval and the swap finishes with the bytes already signed, and never approves twice', async () => {
    const s = await setup({ swaps: true }), a = await s.authorize(s.source(buy(), least)); s.fund(a.wallet.address); let sends = 0;
    s.hook.rpc = method => method === 'eth_sendRawTransaction' && ++sends === 2 ? Promise.reject(new Error('DELEGATION_RPC_UNAVAILABLE')) : undefined;
    await s.trigger(a.ruleId); await s.drain(); expect(s.evm.control.balance('WETH', s.owner.address)).toBe(0n);
    s.hook.rpc = null; await s.drain('w', 3); expect((await s.history())[0]).toMatchObject({ state: 'SETTLED' }); expect(s.privy.control.signatures).toBe(2); expect(s.evm.control.balance('WETH', s.owner.address)).toBe(10n ** 16n);
  });
  it('works where a node cannot simulate several calls, and refuses a receipt that does not show what arrived', async () => {
    const s = await setup({ swaps: true }), a = await s.authorize(s.source(buy(), least)); s.fund(a.wallet.address); const cheap = Number((await s.service.wallets.preview(s.owner, s.source(buy(), least))).networkFeeNow); s.evm.control.disableSimulation();
    // It then sets aside more, and the screen says so before a ceiling is signed.
    expect(Number((await s.service.wallets.preview(s.owner, s.source(buy(), least))).networkFeeNow)).toBeGreaterThan(2 * cheap);
    s.hook.rpc = (method, params) => method === 'eth_getTransactionReceipt' ? s.evm.rpc(method, params).then(r => r && { ...r as { logs: { address: string }[] }, logs: (r as { logs: { address: string }[] }).logs.filter(l => l.address !== WETH.asset) }) : undefined;
    await s.trigger(a.ruleId); await s.drain('w', 2); expect((await s.history())[0]).toMatchObject({ state: 'UNCERTAIN', steps: [{ code: 'RECONCILIATION_MISMATCH' }] });
    s.hook.rpc = null; await s.drain('w', 2); expect((await s.history())[0]!.state).toBe('SETTLED');
  });
  it('is off until it is turned on, and turning it off again stops swaps and nothing else', async () => {
    const s = await setup({ swaps: true }), a = await s.authorize(s.source(buy(), least)), b = await s.authorize(); s.fund(a.wallet.address); s.fund(b.wallet.address);
    Object.assign(s.config.wallets!, { swaps: false }); expect((await s.service.overview(s.owner)).availability.automationWallet).toMatchObject({ unavailable: null, swaps: false });
    await s.trigger(a.ruleId); await s.trigger(b.ruleId); await s.drain('w', 2);
    const all = await s.history(); expect(all.find(e => e.authorizationId === a.authorizationId)).toMatchObject({ state: 'BLOCKED', code: 'AUTOMATION_WALLET_SWAPS_OFF' }); expect(all.find(e => e.authorizationId === b.authorizationId)!.state).toBe('SETTLED');
    // Nor is it resumed into dates that would only be stopped.
    const rule = (await s.automations.ruleById(a.ruleId))!, paused = await s.automations.setState(s.owner, a.ruleId, rule.version, 'PAUSED', s.now()); await expect(s.service.wallets.resume(s.owner, a.authorizationId, (paused as { version?: number } | null)?.version ?? rule.version + 1)).rejects.toThrow('AUTOMATION_WALLET_SWAPS_OFF');
    expect(await s.service.wallets.funds(s.owner, a.grant.grantId)).toMatchObject({ token: '100' }); expect(await s.service.wallets.revoke(s.owner, a.authorizationId)).toMatchObject({ state: 'REVOCATION_REQUESTED' });
  });
  it('pauses, and is not authorized for what cannot be limited or was not signed', async () => {
    const s = await setup({ swaps: true }), why = async (src: unknown) => (await s.service.wallets.preview(s.owner, src)).problem;
    for (const [src, code] of [[s.source(buy({ asset: 'ETH' }), least), 'AUTOMATION_WALLET_NATIVE_OUTPUT'], [s.source(buy()), 'MANIFEST_MINIMUM_REQUIRED'], [s.source(buy(), { minimumReceived: '0' }), 'MANIFEST_MINIMUM_REQUIRED'], [s.source(send(), least), 'DELEGATION_INPUT_INVALID'], [s.source(buy({ slippageBps: 1_500 }), least), 'AUTOMATION_WALLET_SLIPPAGE'],
      [s.source({ kind: 'PLAN', strategy: { version: 1, action: 'swap', network: 'base', inputAsset: 'ETH', outputAsset: 'WETH', amount: '1', slippageBps: 0 } }, least), 'AUTOMATION_WALLET_ACTION_UNSUPPORTED']] as const) expect(await why(src), code).toBe(code);
    const x = await s.enroll(s.source(buy(), least));
    for (const src of [s.source(buy(), { minimumReceived: '0.008' }), s.source(buy({ slippageBps: 200 }), least), s.source(buy({ amount: '26' }), least)]) await expect(s.service.wallets.create(s.owner, { source: src, grantId: x.grant.grantId })).rejects.toThrow('AUTHORIZATION_WORKFLOW_MISMATCH');
    const a = await s.authorize(s.source(buy(), least), x); s.fund(a.wallet.address); await s.trigger(a.ruleId);
    const rule = (await s.automations.ruleById(a.ruleId))!; await s.automations.setState(s.owner, a.ruleId, rule.version, 'PAUSED', s.now()); await s.drain('w', 2);
    expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'AUTOMATION_PAUSED' }); expect(s.privy.control.signatures).toBe(0);
  });
  describe('with the FloFi fee', () => {
    const TREASURY = '0x52908400098527886E0F7030069857D2E4169EE7', treasury = TREASURY.toLowerCase(), another = '0x8617E340B3D01FA5F11F306F4090FD50E238070D';
    const collecting = (patch: Record<string, string> = {}) => { for (const [name, value] of Object.entries({ ACCOUNTING_FROM: '2026-11-30T00:00:00Z', COLLECTION: 'on', POLICY_APPROVAL: 'test-003', TREASURY_EVM: TREASURY, TREASURY_SOLANA: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', ...patch })) vi.stubEnv(`FLOFI_PLATFORM_FEE_${name}`, value); };
    const revenue = (environment = 'MAINNET') => loadFeeTotals(t.db, tenantId, { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2100-01-01T00:00:00Z') }, environment);
    async function started(action: unknown = buy({ amount: '100' }), terms: Record<string, unknown> = { minimumReceived: '0.03', budget: { amount: '250', period: 'MONTH' } }) {
      const s = await setup({ swaps: true }); s.set('2026-12-01T10:00:00Z'); collecting();
      return { s, src: s.source(action, terms), got: () => s.evm.control.balance('USDC', treasury) };
    }
    afterEach(() => { vi.unstubAllEnvs(); });

    it('takes 0.80% out of the amount in the swap\'s own transaction, once per run, and counts it once', async () => {
      const { s, src, got } = await started(), seen = await s.service.wallets.preview(s.owner, src);
      // 100 USDC: 0.8 to FloFi and 99.2 swapped. The price of a run is of what is really swapped.
      expect(seen).toMatchObject({ ok: true, automation: { amount: '100', bought: { now: '0.03968' }, manifest: { platformFee: { symbol: 'USDC', amount: '0.8', net: '99.2' }, enforcement: { 'FloFi fee and where it goes': ['WALLET_PROVIDER_POLICY:EVM_PRIVY_AUTOMATION_WALLET_V1'] } } } });
      const a = await s.authorize(src); s.fund(a.wallet.address, usdc(300));
      expect(a.review.manifest.platformFee).toEqual({ symbol: 'USDC', amount: '0.8', net: '99.2' });
      await s.trigger(a.ruleId); await s.drain('w', 3);
      expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ spent: [{ symbol: 'USDC', amount: '100' }], received: [{ symbol: 'WETH', amount: '0.03968' }], platformFee: { symbol: 'USDC', amount: '0.8', net: '99.2' } }] });
      expect(got()).toBe(800_000n); expect(s.evm.control.balance('USDC', a.wallet.address)).toBe(usdc(200)); expect(s.evm.control.balance('USDC', SWAP_VENUES[BASE]!.router)).toBe(0n); expect(s.evm.control.balance('WETH', s.owner.address)).toBe(3968n * 10n ** 13n);
      expect(s.privy.control.signatures).toBe(2);
      const [step] = await s.rt.store.steps((await s.history())[0]!.executionId), fee = automaticFeeOf(step!.reconciliation)!;
      expect(fee).toMatchObject({ chain: BASE, address: USDC.asset, decimals: 6, amount: '800000', treasury, policyId: 'flofi-platform-fee/v3-80bps-integrated' });
      expect((step!.submission!.hashes as string[]).at(-1)).toBe(fee.transactionHash);
      // Reading the same receipt again, or a second delivery of the same occurrence, takes and counts nothing more.
      await t.db.query(`UPDATE work_items SET state = 'READY', completed_at = NULL, available_at = now() WHERE kind = 'delegation.execute'`); await s.drain('w', 3);
      expect(got()).toBe(800_000n); expect((await s.history())).toHaveLength(1);
      const line = { chainId: BASE, address: USDC.asset, decimals: 6, fee: '800000' };
      expect(await revenue()).toMatchObject({ byState: { COLLECTED: 1 }, byOrigin: { automation: 1 }, collectedByAsset: [line], collectedByOriginAsset: [{ ...line, origin: 'automation' }], dueByAsset: [] });
      for (const other of ['MOCKED', 'PUBLIC_TESTNET']) expect((await revenue(other)).collectedByAsset).toEqual([]);
      // The next run is another swap and another fee. The budget counts what leaves the wallet, the fee in it, so a third does not fit.
      await s.trigger(a.ruleId); await s.drain('w', 3); await s.trigger(a.ruleId); await s.drain('w', 3);
      expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'LIMIT_PERIOD_AMOUNT' }); expect(got()).toBe(1_600_000n);
      expect((await s.executions(a.authorizationId)).budget[0]!.periods).toEqual([{ period: 'MONTH', limit: '250', spent: '200', reserved: '0', remaining: '50' }]);
      expect(await revenue()).toMatchObject({ byState: { COLLECTED: 2 }, collectedByAsset: [{ fee: '1600000' }] });
    });
    it('takes it in ETH from a swap of ETH, which needs no approval', async () => {
      const { s, src } = await started(buy({ asset: 'ETH', side: 'SELL', amount: '0.01' }), { minimumReceived: '20', budget: { amount: '1', period: 'MONTH' } }), a = await s.authorize(src), before = s.evm.control.native(treasury);
      s.fund(a.wallet.address, 0n); await s.trigger(a.ruleId); await s.drain('w', 3);
      expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ spent: [{ symbol: 'ETH', amount: '0.01' }], received: [{ symbol: 'USDC', amount: '24.8' }], platformFee: { symbol: 'ETH', amount: '0.00008' } }] });
      expect(s.evm.control.native(treasury) - before).toBe(8n * 10n ** 13n); expect(s.privy.control.signatures).toBe(1); expect(await revenue()).toMatchObject({ collectedByAsset: [{ fee: '80000000000000', decimals: 18 }] });
    });
    it('the policy holds every word of the call: nothing in it can be changed, added, taken out or paid to another', async () => {
      for (const native of [false, true]) {
        const { s, src } = native ? await started(buy({ asset: 'ETH', side: 'SELL', amount: '0.01' }), { minimumReceived: '20', budget: { amount: '1', period: 'MONTH' } }) : await started(), a = await s.authorize(src);
        const wallet = { walletId: a.wallet.id, address: a.wallet.address }, signer = privyWalletSigner(s.privy.app, () => s.privy.authorizationKey, s.privy.transport), router = SWAP_VENUES[BASE]!.router;
        const [grant] = await s.rt.store.grants(s.owner), call = (grant!.scope as unknown as { calls: SwapCall[] }).calls.at(-1)! as SwapCall & { fee: NonNullable<SwapCall['fee']> }, least = BigInt(call.minimum), last = BigInt(Date.parse('2026-12-31T00:00:00Z') / 1000);
        const good = encodeSwap(call, 500, least, last), tx = (patch: Partial<erc7710.Eip1559> = {}): erc7710.Eip1559 => ({ chainId: 8453n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 10n, gasLimit: 400_000n, to: good.to, value: good.value, data: good.data, ...patch });
        const signs = (patch: Partial<erc7710.Eip1559> = {}) => signer.signAutomationTransaction(wallet, tx(patch), 'a'.repeat(24)).then(() => true, (e: Error) => { expect(e.message).toBe('AUTOMATION_WALLET_SIGNATURE_REFUSED'); return false; });
        expect(await signs()).toBe(true);
        const words = good.data.slice(10).match(/.{64}/g)!, kinds = feeWords(call, { pool: 500, minimum: least, deadline: last }), put = (i: number, v: bigint) => ({ data: good.data.slice(0, 10) + words.map((w, k) => k === i ? v.toString(16).padStart(64, '0') : w).join('') });
        expect(words).toHaveLength(native ? 22 : 24);
        for (const [i, kind] of kinds.entries()) {
          const value = BigInt('0x' + words[i]!), up = await signs(put(i, value + 1n)), down = value > 0n && await signs(put(i, value - 1n));
          expect([up, down], `${kind.name} ${i}`).toEqual(kind.is === 'pool' ? [true, true] : kind.is === 'minimum' ? [true, false] : kind.is === 'deadline' ? [false, true] : [false, false]);
        }
        const net = BigInt(call.amount) - BigInt(call.fee.amount), manual = (to: string, amount: bigint) => '0x' + Buffer.from(encodeSwapWithPlatformFee({ tokenIn: call.tokenIn, tokenOut: call.tokenOut, fee: 500, recipient: call.recipient, amountIn: net, amountOutMinimum: least, sqrtPriceLimitX96: 0n, deadline: last, platformFee: { amount, treasury: to }, ...native ? { native: 'INPUT' as const, weth: call.tokenIn } : {} })).toString('hex');
        const signatures = s.privy.control.signatures;
        for (const [why, patch] of Object.entries({ 'the same calls laid out as anyone would': { data: manual(treasury, BigInt(call.fee.amount)) }, 'another treasury': { data: encodeSwap({ ...call, fee: { ...call.fee, treasury: PAYEE } }, 500, least, last).data }, 'the swap with no fee': { data: D.workflowCallData({ kind: 'UNISWAP_V3_EXACT_INPUT_SINGLE', router, tokenIn: call.tokenIn, tokenOut: call.tokenOut, fee: 500, amountIn: BigInt(call.amount), amountOutMinimum: least }, call.recipient).data },
          'a fee alone': { to: USDC.asset, value: 0n, data: D.ERC20_TRANSFER_METHOD + treasury.slice(2).padStart(64, '0') + '1'.padStart(64, '0') }, 'ETH to the treasury': { to: treasury, data: '0x' }, 'an empty list': { data: '0x5ae401dc' + [last, 64n, 0n].map(v => v.toString(16).padStart(64, '0')).join('') }, value: { value: good.value + 1n }, network: { chainId: 1n }, cut: { data: good.data.slice(0, -64) } } as Record<string, Partial<erc7710.Eip1559>>))
          expect(await signs(patch), why).toBe(false);
        expect(s.privy.control.signatures).toBe(signatures);
      }
    });
    it('a swap that fails on the network pays no fee, and none is counted', async () => {
      const { s, src, got } = await started(), a = await s.authorize(src); s.fund(a.wallet.address); let sends = 0;
      s.hook.rpc = method => { if (method === 'eth_sendRawTransaction' && ++sends === 2) s.evm.control.setPrice(PRICE / 2n); return undefined; };
      await s.trigger(a.ruleId); await s.drain('w', 4);
      expect((await s.history())[0]).toMatchObject({ code: 'SUBMISSION_REVERTED', steps: [{ state: 'REVERTED', spent: [], received: [] }] });
      // For its strategy it is a date that failed, and what the network charged for it is a cost.
      const [failed] = await factsOf(s); expect(failed).toMatchObject({ occurrences: [{ status: 'FAILED' }], movements: [{ spent: [], received: [], networkFees: [{ asset: { symbol: 'ETH' } }] }] }); expect(BigInt(failed!.movements[0]!.networkFees[0]!.units)).toBeGreaterThan(0n);
      expect(got()).toBe(0n); expect(s.evm.control.balance('USDC', a.wallet.address)).toBe(usdc(100)); expect((await revenue()).collectedByAsset).toEqual([]);
    });
    it('a receipt that does not show the exact fee at the treasury is not settled and not counted, until it does', async () => {
      const { s, src } = await started(), a = await s.authorize(src); s.fund(a.wallet.address);
      s.hook.rpc = (method, params) => method === 'eth_getTransactionReceipt' ? s.evm.rpc(method, params).then(r => r && { ...r as { logs: { topics: string[] }[] }, logs: (r as { logs: { topics: string[] }[] }).logs.filter(l => !l.topics[2]?.endsWith(treasury.slice(2))) }) : undefined;
      await s.trigger(a.ruleId); await s.drain('w', 3); expect((await s.history())[0]).toMatchObject({ state: 'UNCERTAIN', steps: [{ code: 'RECONCILIATION_MISMATCH' }] }); expect((await revenue()).collectedByAsset).toEqual([]);
      s.hook.rpc = null; await s.drain('w', 2); expect((await s.history())[0]!.state).toBe('SETTLED'); expect((await revenue()).collectedByAsset).toMatchObject([{ fee: '800000' }]); expect(s.privy.control.signatures).toBe(2);
    });
    it('runs only while the fee is the one accepted: the kill switch or another treasury stops it before a signature, and again before it is sent', async () => {
      const { s, src, got } = await started(), a = await s.authorize(src); s.fund(a.wallet.address, usdc(300));
      for (const patch of [{ COLLECTION: 'off' }, { TREASURY_EVM: another }, { POLICY_APPROVAL: '' }]) {
        collecting(patch); await s.trigger(a.ruleId); await s.drain('w', 2); expect((await s.history())[0], JSON.stringify(patch)).toMatchObject({ state: 'BLOCKED', code: 'PLATFORM_FEE_CHANGED' }); collecting();
      }
      expect(s.privy.control.signatures).toBe(0);
      s.privy.control.beforeSign = async () => { collecting({ COLLECTION: 'off' }); };
      await s.trigger(a.ruleId); await s.drain('w', 3); s.privy.control.beforeSign = null;
      // The approval was signed and the swap was not: neither leaves.
      expect((await s.history())[0]).toMatchObject({ state: 'BLOCKED', code: 'SUBMISSION_WITHHELD' }); expect(s.privy.control.signatures).toBe(1);
      expect(got()).toBe(0n); expect(s.evm.control.balance('USDC', a.wallet.address)).toBe(usdc(300)); expect((await revenue()).collectedByAsset).toEqual([]);
    });
    it('a swap already signed is not sent once the collection is off, and one already sent is settled and counted for what it was', async () => {
      const eth = [buy({ asset: 'ETH', side: 'SELL', amount: '0.01' }), { minimumReceived: '20', budget: { amount: '1', period: 'MONTH' } }] as const;
      for (const sent of [false, true]) {
        const { s, src } = await started(...eth), a = await s.authorize(src), before = s.evm.control.native(treasury); s.fund(a.wallet.address, 0n); let sends = 0;
        // One signature: the only call of a swap of ETH. The switch goes off with its bytes stored, or right after they left.
        if (!sent) s.privy.control.beforeSign = async () => { collecting({ COLLECTION: 'off' }); };
        s.hook.rpc = method => { if (method === 'eth_sendRawTransaction' && ++sends && sent) collecting({ COLLECTION: 'off' }); return undefined; };
        await s.trigger(a.ruleId); await s.drain('w', 3); s.privy.control.beforeSign = null;
        expect(s.privy.control.signatures).toBe(1); expect(sends).toBe(sent ? 1 : 0); expect(s.evm.control.native(treasury) - before).toBe(sent ? 8n * 10n ** 13n : 0n);
        expect((await s.history())[0]).toMatchObject(sent ? { state: 'SETTLED', steps: [{ platformFee: { symbol: 'ETH', amount: '0.00008' } }] } : { state: 'UNCERTAIN', steps: [{ code: 'SUBMISSION_WITHHELD' }] });
      }
    });
    it('nothing is set up, signed or created with a fee that is not the one of now, and a permission given without a fee is never charged', async () => {
      const { s, src, got } = await started(), wallet = await s.privy.createWallet(), pending = await s.service.wallets.prepare(s.owner, { accessToken: s.privy.accessToken(), source: src, walletAddress: wallet.address, passkeyId: s.passkeyId }), e = pending.enrollment as { digest: string; policyId: string };
      s.privy.addSigner(wallet.address, e.policyId); collecting({ TREASURY_EVM: another });
      await expect(s.service.wallets.complete(s.owner, pending.grantId, { signature: await signDigestAs(wallet.key, e.digest) })).rejects.toThrow('PLATFORM_FEE_CHANGED');
      collecting(); const x = await s.enroll(src);
      for (const now of [{ TREASURY_EVM: another }, { COLLECTION: 'off' }]) { collecting(now); await expect(s.service.wallets.create(s.owner, { source: src, grantId: x.grant.grantId })).rejects.toThrow('PLATFORM_FEE_CHANGED'); }
      // Nor is a passkey asked for: the review of what was created before the change says it first.
      collecting(); const y = await s.enroll(src), made = await s.service.wallets.create(s.owner, { source: src, grantId: y.grant.grantId }); collecting({ TREASURY_EVM: another });
      await expect(s.service.authorizationReview(s.owner, made.authorizationId)).rejects.toThrow('PLATFORM_FEE_CHANGED');
      collecting({ COLLECTION: 'off' }); const free = await s.authorize(src); collecting(); s.fund(free.wallet.address);
      await s.trigger(free.ruleId); await s.drain('w', 3); expect((await s.history())[0]).toMatchObject({ state: 'SETTLED', steps: [{ spent: [{ amount: '100' }], received: [{ amount: '0.04' }] }] }); expect(got()).toBe(0n); expect((await revenue()).collectedByAsset).toEqual([]);
    });
    it('says what the fee would be where swaps are off, and creates nothing', async () => {
      const { s, src } = await started(); Object.assign(s.config.wallets!, { swaps: false });
      expect(await s.service.wallets.preview(s.owner, src)).toEqual({ ok: false, automation: null, problem: 'AUTOMATION_WALLET_SWAPS_OFF', estimate: { symbol: 'USDC', fee: '0.8', net: '99.2' } });
      await expect(s.enroll(src)).rejects.toThrow('AUTOMATION_WALLET_SWAPS_OFF'); expect(s.privy.policies.size).toBe(0);
      // Not of a swap that could not be automatic anyway.
      for (const patch of [{ slippageBps: 1_500 }, { asset: 'ETH' }]) expect(await s.service.wallets.preview(s.owner, s.source(buy({ amount: '100', ...patch }), { minimumReceived: '0.03' }))).not.toHaveProperty('estimate');
      expect((await s.service.wallets.preview(s.owner, s.source())).ok).toBe(true);
    });
  });
  it('the permissions people already gave compile to the very same policy', () => {
    const scope = { mechanism: 'EVM_PRIVY_AUTOMATION_WALLET_V1' as const, kind: 'AUTOMATION_WALLET' as const, chain: BASE, workflowHash: '0x' + '1'.repeat(64), maxNetworkFee: '1', validFrom: '2026-11-02T08:00:00Z', expiresAt: '2026-12-31T00:00:00Z' };
    expect([policyHash(policyOf({ ...scope, calls: [{ kind: 'ERC20_TRANSFER', token: USDC.asset, recipient: PAYEE, amount: '25000000' }] }, 'grt_x')), policyHash(policyOf({ ...scope, calls: [{ kind: 'ERC20_APPROVE', token: USDC.asset, spender: USDC.pool.toLowerCase(), amount: '5' }, { kind: 'AAVE_V3_SUPPLY', pool: USDC.pool.toLowerCase(), asset: USDC.asset, amount: '5', onBehalfOf: PAYEE }] }, 'grt_x'))])
      .toEqual(['0xec025a83acc33c088e4e530eb838131efc73f96bc4d7bce46881b9d9aa00c67c', '0x051ec3aa5b4524f25ea030a86175db44855053bf1061505f221d0485f2a858f8']);
    // A swap given before the FloFi fee was part of one (#380): a token sold, and ETH.
    const v = SWAP_VENUES[BASE]!, old = (native: boolean): SwapCall => ({ kind: 'UNISWAP_V3_SWAP', router: v.router, tokenIn: native ? v.weth : USDC.asset, tokenOut: native ? USDC.asset : v.weth, recipient: '0x' + 'c4'.repeat(20), amount: '25000000', minimum: '7', native });
    expect([policyHash(policyOf({ ...scope, calls: [{ kind: 'ERC20_APPROVE', token: USDC.asset, spender: v.router, amount: '25000000' }, old(false)] }, 'grt_x')), policyHash(policyOf({ ...scope, calls: [old(true)] }, 'grt_x'))])
      .toEqual(['0xffcb1aa02030fff4be3a488d21821f0c2cea705d1bda51f17ed5a2f62cd86a65', '0xf6c8f7580130470b413a617fe6890b20d2cdfe12e14ecd8bcb84c229c5d5a2c2']);
    // And the statement the wallet signed for them, which is checked again before every run.
    expect(grantDigest({ grantId: 'grt_x', owner: PAYEE, wallet: USDC.pool.toLowerCase(), policyId: 'policy1', signerId: 'signer1', anchor: '0x' + '3'.repeat(64), scope: { ...scope, calls: [{ kind: 'ERC20_TRANSFER', token: USDC.asset, recipient: PAYEE, amount: '25000000' }] } })).toBe('0x18637adb28e54fab4ad9250bbfcbdf4b7c9f72553d012f1c844ea684eb3b8a58');
    expect(FLAT).toMatch(/^[a-zA-Z0-9_]+$/);
  });
});

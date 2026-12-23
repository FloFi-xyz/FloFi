// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P02, P03): a Batch Payment from a FloFi Wallet address that was never upgraded, paid in its own ETH: when it is offered at all
 * (Circle first, always), what the owner agrees to and signs, what refuses it, and what the chain says of it. MOCKED loopback doubles only: FloFi's logic, never
 * a bundler's, Privy's or any public execution.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import { BASE_MAINNET_SWAP, ROBINHOOD_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { guarded } from '../delegation/chains.ts';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble, type CircleDoubleOptions } from '../delegation/harness/circle-double.ts';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { consentCircleUpgrade, forgetCircleVerifications } from './circle-gas.ts';
import { circleFactsOf, circleUpgradeAuthorization, circleUserOpHash } from './circle-facts.ts';
import { FIRST_USE_FEE_PERCENT, finalizeFirstUseAuthorization, forgetFirstUseVerifications } from './first-use.ts';
import { firstUseFactsOf, firstUseMaxCost, firstUseOperationOf, stagedFactsOf } from './first-use-facts.ts';
import { authorizeGroup, checkUserOperation, prepareGroup, reconcileEvmGroup, relayUserOperation, type Prepared, type UserFundedDeps } from './groups.ts';
import type { EvmGroupCalls } from './evm-calls.ts';
import { userFundedFactsOf, userFundedRuntime } from './runtime.ts';

const RUN = 'wfr_' + 'f'.repeat(26), R = ['2', '3'].map(x => '0x' + x.repeat(40)), ETH = 10n ** 18n, START = new Date('2026-12-22T12:00:00Z');
const NETS = { base: { chainId: 8453, network: 'base', asset: 'USDC', profile: BASE_MAINNET_SWAP, token: BASE_MAINNET_SWAP.usdc.toLowerCase() },
  robinhood: { chainId: 4663, network: 'robinhood', asset: 'USDG', profile: { ...ROBINHOOD_MAINNET_SWAP, usdc: '0x5fc5360d0400a0fd4f2af552add042d716f1d168' }, token: '0x5fc5360d0400a0fd4f2af552add042d716f1d168' } } as const;

async function setup(input: { net?: keyof typeof NETS; eth?: bigint; token?: bigint; code?: string; circle?: boolean | 'NO_PRICE'; bundler?: boolean; deployed?: boolean; double?: Partial<CircleDoubleOptions>;
  strategy?: unknown; wallet?: 'INJECTED' | 'FLOFI_WALLET' } = {}) {
  let now = START;
  const net = NETS[input.net ?? 'base'], chain = `eip155:${net.chainId}`, evm = createEvmDouble(net.chainId, () => Math.floor(now.getTime() / 1000), { profile: net.profile });
  const circle = createCircleDouble(evm, { chainId: net.chainId, ...net.chainId === 4663 ? { withoutCircle: true as const } : {}, ...input.double });
  const owner = await evmWallet(), address = owner.address.toLowerCase();
  evm.control.fundNative(address, input.eth ?? ETH); evm.control.fundToken(address, net.token, input.token ?? 3_000_000n); evm.control.setNonce(address, 5n);
  if (input.code) evm.control.setCode(address, input.code);
  if (input.deployed !== false) for (const pinned of [erc4337.ENTRY_POINT_V0_8, erc4337.SIMPLE_7702_ACCOUNT_V0_8]) evm.control.setCode(pinned, '0x6080');
  const price = async () => input.circle === 'NO_PRICE' ? null : { ethUsd: 3_000n * 10n ** 8n, usdcUsd: null, observedAt: now.toISOString() };
  const deps: UserFundedDeps = { chains: [chain], evm: c => c === chain ? guarded(chain, 'read', 'MOCKED', circle.rpc) : null, bundler: c => c === chain && input.bundler !== false ? circle.bundler : null,
    solana: null, jupiter: null, now: () => now, ...input.circle ? { circle: { chains: [chain], price } } : {} };
  const composed = composeWorkflow(input.strategy ?? { action: 'batch_payment', network: net.network, asset: net.asset, recipients: R.map((recipient, i) => ({ recipient, amount: String(i + 1) })) });
  if (!composed.ok) throw new Error(composed.code);
  const req = requirementOf(composed);
  if (!req.ok) throw new Error(req.code);
  const prepare = () => prepareGroup(deps, composed, req.value, { runId: RUN, groupIndex: 0, strategy: 'EVM_USER_OPERATION', chain, feePayer: address, stepFrom: 0, stepTo: req.value.steps.length - 1,
    tokenGas: true, wallet: input.wallet ?? 'FLOFI_WALLET' });
  const prepared = async () => { const r = await prepare(); if (!r.ok) throw new Error(r.code); return r.value.prepared; };
  const consented = async () => { const r = consentCircleUpgrade(await prepared(), now); if (!r.ok) throw new Error(r.code); return r.value as Prepared; };
  const authorization = (p: Prepared) => owner.signDigest(erc4337.eip7702AuthorizationHash(circleUpgradeAuthorization(firstUseFactsOf(p)!)));
  const operation = async (p?: Prepared) => { const c = p ?? await consented(), r = await finalizeFirstUseAuthorization(deps, c, await authorization(c)); if (!r.ok) throw new Error(r.code); return r.value as Prepared; };
  const sign = (p: Prepared) => { const f = firstUseFactsOf(p)!; return owner.signDigest(circleUserOpHash(f, net.chainId, firstUseOperationOf(f, address))); };
  /** The whole answer of the owner: the operation signed and accepted. */
  const authorized = async () => { const p = await operation(), a = authorizeGroup(p, { kind: 'EVM_USER_OPERATION', signature: await sign(p) }, address, now); if (!a.ok) throw new Error(a.code); return { p, authorization: a.value }; };
  return { net, evm, circle, owner, address, deps, prepare, prepared, consented, authorization, operation, sign, authorized, at: (ms: number) => { now = new Date(START.getTime() + ms); },
    paid: () => R.map(r => evm.control.tokenBalance(net.token, r)) };
}
const code = async (r: Promise<{ readonly ok: boolean; readonly code?: string }>) => { const x = await r; return x.ok ? 'OK' : x.code; };
beforeEach(() => { forgetCircleVerifications(); forgetFirstUseVerifications(); });

describe('MASTER-002 P02: when a first use is paid in ETH', () => {
  it.each(['base', 'robinhood'] as const)('%s without Circle: one operation that upgrades the address and makes every payment, with no paymaster and a tight maximum', async net => {
    const s = await setup({ net }), p = await s.prepared(), f = firstUseFactsOf(p)!;
    expect(p).toMatchObject({ kind: 'EVM_USER_OPERATION', chainId: s.net.chainId, owner: s.address });
    expect(f).toMatchObject({ stage: 'AUTHORIZATION', entryPoint: erc4337.ENTRY_POINT_V0_8, accountKind: 'SIMPLE_7702_V0_8', atomicOnly: true, nativeSpend: '0',
      upgrade: { delegate: erc4337.SIMPLE_7702_ACCOUNT_V0_8, chainId: s.net.chainId, nonce: '5' } });
    // Nothing was agreed to, signed or handed over: no operation, no typed data, no Circle.
    expect(f.upgrade.consentedAt).toBeUndefined(); expect(f.upgrade.signature).toBeUndefined();
    for (const key of ['op', 'typedData', 'userOpHash', 'circle', 'gasPayment', 'permit']) expect(p).not.toHaveProperty(key);
    // The price is one and a half times the network's (1 gwei in the double), never doubled; the fee shown is exactly the maximum.
    expect(BigInt(f.gas.maxFeePerGas)).toBe(10n ** 9n * FIRST_USE_FEE_PERCENT / 100n);
    expect(p.fee).toMatchObject({ payer: s.address, unit: 'wei', maxCost: f.maximum }); expect(firstUseMaxCost(f)).toBe(BigInt(f.maximum));
    for (const recipient of R) expect(f.callData.split(recipient.slice(2)).length - 1).toBe(1);
    expect(s.owner.signatures).toBe(0); expect(s.circle.control.sends()).toBe(0);
  });
  it('Circle is always asked first, and carries it whatever ETH the address holds', async () => {
    const p = await (await setup({ circle: true, token: 50_000_000n })).prepared();
    expect(circleFactsOf(p)).not.toBeNull(); expect(firstUseFactsOf(p)).toBeNull();
  });
  it('where Circle cannot carry it: too little USDC, no price, its contract unverified', async () => {
    expect(firstUseFactsOf(await (await setup({ circle: true })).prepared())).not.toBeNull();
    expect(firstUseFactsOf(await (await setup({ circle: 'NO_PRICE', token: 50_000_000n })).prepared())).not.toBeNull();
    const unverified = await setup({ circle: true, token: 50_000_000n }); unverified.circle.control.setUnverified('NO_CODE');
    expect(firstUseFactsOf(await unverified.prepared())).not.toBeNull();
  });
  it('otherwise the existing refusal keeps its reason', async () => {
    const short = { circle: true as const };
    // Circle is offered here: its own reason stands when this address cannot pay in ETH either.
    for (const more of [{ eth: 1n }, { deployed: false }, { double: { supportedEntryPoints: [erc4337.ENTRY_POINT_V0_7] } }] as const)
      expect(await code((await setup({ ...short, ...more })).prepare()), JSON.stringify(Object.keys(more))).toBe('double' in more ? 'CIRCLE_BUNDLER_ENTRY_POINT_UNSUPPORTED' : 'CIRCLE_INSUFFICIENT_USDC');
    // Not offered: no bundler, one that does not serve EntryPoint v0.8, or no pinned contract there.
    for (const more of [{ bundler: false }, { double: { supportedEntryPoints: [erc4337.ENTRY_POINT_V0_7] } }, { deployed: false }] as const)
      expect(await code((await setup({ net: 'robinhood', ...more })).prepare()), JSON.stringify(Object.keys(more))).toBe('BATCH_PAYMENT_ATOMIC_EXECUTION_UNAVAILABLE');
    // Only the ETH is missing: said as that, with what it needs.
    expect(await (await setup({ net: 'robinhood', eth: 1n })).prepare()).toMatchObject({ ok: false, code: 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE', evidence: { chainId: 'eip155:4663' } });
  });
  it('only a plain FloFi Wallet address with nothing pending, and only a Batch Payment', async () => {
    expect((await (await setup({ net: 'robinhood', code: '0xef0100' + '12'.repeat(20) })).prepare()).ok).toBe(false);
    // A reviewed smart account makes the payment itself (its own batch), never through a first use.
    for (const delegate of [erc4337.SIMPLE_7702_ACCOUNT_V0_8, erc4337.DELEGATOR_IMPLEMENTATION]) {
      const r = await (await setup({ net: 'robinhood', code: '0xef0100' + delegate.slice(2) })).prepare();
      expect(r.ok && [r.value.prepared.kind, firstUseFactsOf(r.value.prepared)]).toEqual(['EVM_WALLET_BATCH', null]);
    }
    const pending = await setup({ net: 'robinhood' }); pending.evm.control.setPendingNonce(pending.address, 6n);
    expect(await code(pending.prepare())).toBe('CIRCLE_ACCOUNT_NONCE_PENDING');
    const transfers = { version: 2, steps: R.map(recipient => ({ action: 'transfer', network: 'base', asset: 'USDC', amount: '1', recipient })) };
    for (const other of [{ strategy: transfers }, { wallet: 'INJECTED' as const }]) { const r = await (await setup(other)).prepare(); expect(r.ok && firstUseFactsOf(r.value.prepared) !== null).toBe(false); }
  });
  it('a deployment offers it on every EVM chain it serves (MASTER-003 P02: without a bundler too); only with a bundler when the operator turned the first batch off', () => {
    const env = { FLOFI_USER_FUNDED_EXECUTION: 'enabled', FLOFI_USER_FUNDED_CHAINS: 'eip155:8453,eip155:4663', FLOFI_USER_FUNDED_RPC_8453: 'https://rpc.example/base', FLOFI_USER_FUNDED_RPC_4663: 'https://rpc.example/rh' };
    for (const facts of [userFundedFactsOf, (e: typeof env) => userFundedRuntime(e).facts]) {
      expect(facts(env)).toMatchObject({ bundlerChains: [], firstUseChains: ['eip155:8453', 'eip155:4663'] });
      const off = { ...env, FLOFI_FIRST_BATCH: 'off' } as typeof env;
      expect(facts(off)).not.toHaveProperty('firstUseChains');
      expect(facts({ ...off, FLOFI_BUNDLER_RPC_4663: 'https://bundler.example/rh' } as typeof env)).toMatchObject({ bundlerChains: ['eip155:4663'], firstUseChains: ['eip155:4663'] });
    }
    expect(userFundedRuntime(env).deps!.firstBatchChains).toEqual(['eip155:8453', 'eip155:4663']);
    expect(userFundedRuntime({ ...env, FLOFI_FIRST_BATCH: 'off' }).deps!.firstBatchChains).toEqual([]);
  });
  it('a stored artifact is read back strictly', async () => {
    const s = await setup(), p = await s.operation(), f = p.firstUse as Record<string, unknown>, u = f.upgrade as Record<string, unknown>;
    expect(firstUseFactsOf(p)).not.toBeNull(); expect(stagedFactsOf(p)).toEqual(firstUseFactsOf(p));
    for (const patch of [{ stage: 'PERMIT' }, { entryPoint: erc4337.ENTRY_POINT_V0_7 }, { accountKind: 'METAMASK_DELEGATOR_V1_3' }, { atomicOnly: undefined }, { plannedStrategy: 'EVM_OWNER_STEP' }, { maximum: '1' }, { preparationId: 'x' },
      { gas: { ...f.gas as object, callGasLimit: '0' } }, { upgrade: undefined }, { upgrade: { ...u, delegate: '0x' + '12'.repeat(20) } }, { upgrade: { ...u, chainId: 1 } }, { upgrade: { ...u, chainId: 0 } },
      { upgrade: { ...u, signature: undefined } }, { upgrade: { ...u, consentedAt: undefined } }]) expect(firstUseFactsOf({ ...p, firstUse: { ...f, ...patch } }), JSON.stringify(patch).slice(0, 90)).toBeNull();
    expect(firstUseFactsOf({ ...p, circle: {} })).toBeNull(); expect(firstUseFactsOf({ ...p, kind: 'EVM_WALLET_BATCH' })).toBeNull(); expect(firstUseFactsOf({ ...p, chainId: 1 })).toBeNull();
  });
});

describe('MASTER-002 P03: the owner agrees, then signs the upgrade and the operation', () => {
  it('no authorization without the recorded consent; then the operation is estimated with it and needs no more than was agreed', async () => {
    const s = await setup(), p = await s.prepared();
    expect(await code(finalizeFirstUseAuthorization(s.deps, p, await s.authorization(p)))).toBe('CIRCLE_UPGRADE_CONSENT_REQUIRED');
    const c = await s.consented(), done = await s.operation(c), f = firstUseFactsOf(done)!, before = firstUseFactsOf(c)!;
    expect(f).toMatchObject({ stage: 'OPERATION', maximum: before.maximum, preparationId: before.preparationId });
    expect(firstUseMaxCost(f)).toBeLessThan(BigInt(before.maximum)); expect((done.fee as { maxCost: string }).maxCost).toBe(firstUseMaxCost(f).toString());
    expect(done.op).toMatchObject({ sender: s.address, paymasterAndData: '0x' }); expect(done.userOpHash).toBe(circleUserOpHash(f, 8453, firstUseOperationOf(f, s.address)));
  });
  it('another tuple, key, nonce or chain is refused, and a wallet that changed meanwhile', async () => {
    const s = await setup(), c = await s.consented(), f = firstUseFactsOf(c)!, tuple = circleUpgradeAuthorization(f), other = await evmWallet();
    for (const patch of [{ nonce: tuple.nonce + 1n }, { chainId: 1 }, { address: '0x' + '12'.repeat(20) }])
      expect(await code(finalizeFirstUseAuthorization(s.deps, c, await s.owner.signDigest(erc4337.eip7702AuthorizationHash({ ...tuple, ...patch })))), String(Object.keys(patch))).toBe('CIRCLE_AUTHORIZATION_INVALID');
    expect(await code(finalizeFirstUseAuthorization(s.deps, c, await other.signDigest(erc4337.eip7702AuthorizationHash(tuple))))).toBe('CIRCLE_AUTHORIZATION_INVALID');
    const signature = await s.authorization(c);
    s.evm.control.setNonce(s.address, 6n);
    expect(await code(finalizeFirstUseAuthorization(s.deps, c, signature))).toBe('CIRCLE_AUTHORIZATION_STALE');
  });
  it('an operation that needs more than was agreed, or more ETH than is there now, is not asked', async () => {
    const costly = await setup({ double: { estimate: { verificationGasLimit: 900_000n, callGasLimit: 900_000n, preVerificationGas: 900_000n, paymasterVerificationGasLimit: 1n, paymasterPostOpGasLimit: 1n } } }), c = await costly.consented();
    expect(await code(finalizeFirstUseAuthorization(costly.deps, c, await costly.authorization(c)))).toBe('FIRST_USE_MAXIMUM_EXCEEDED');
    const s = await setup(), d = await s.consented(), signature = await s.authorization(d);
    s.evm.control.fundNative(s.address, 1n);
    expect(await code(finalizeFirstUseAuthorization(s.deps, d, signature))).toBe('USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE');
  });
  it('only the owner\'s signature of exactly that operation is accepted', async () => {
    const s = await setup(), p = await s.operation(), good = await s.sign(p), answer = (signature: string, q: Prepared = p) => { const r = authorizeGroup(q, { kind: 'EVM_USER_OPERATION', signature }, s.address, START); return r.ok ? 'OK' : r.code; };
    expect(answer(good)).toBe('OK');
    expect(answer(await (await evmWallet()).signDigest(String(p.userOpHash)))).toBe('USER_OPERATION_SIGNER_MISMATCH');
    expect(answer(good, { ...p, firstUse: { ...p.firstUse as object, nonce: '7' } } as Prepared)).toBe('USER_OPERATION_SIGNER_MISMATCH');
    expect(answer('0x12')).toBe('USER_OPERATION_SIGNATURE_INVALID');
    expect(answer(good, await s.consented())).toBe('CIRCLE_AUTHORIZATION_STAGE_INVALID');
  });
});

describe('MASTER-002 P02: relayed once, inside its window, and settled from the EntryPoint\'s own event', () => {
  it.each(['base', 'robinhood'] as const)('%s: every payment lands, the address is upgraded, the fee is what was charged and the rest is its deposit', async net => {
    const s = await setup({ net }), { p, authorization } = await s.authorized(), before = ETH;
    const submission = await checkUserOperation(s.deps, p, authorization, s.address);
    expect(submission).toMatchObject({ ok: true, value: { userOpHash: p.userOpHash, entryPoint: erc4337.ENTRY_POINT_V0_8 } });
    expect(await relayUserOperation(s.deps, p, authorization)).toEqual({ ok: true, value: p.userOpHash });
    const r = await reconcileEvmGroup(s.deps, p, submission.ok ? submission.value : {}, authorization), charged = 180_000n * 10n ** 9n, cost = firstUseMaxCost(firstUseFactsOf(p)!);
    expect(r).toMatchObject({ status: 'RECONCILED', gasPaid: { payer: s.address, amount: charged.toString(), unit: 'wei', source: 'USER_OPERATION_EVENT' } });
    expect((r as { gasPaid: object }).gasPaid).not.toHaveProperty('paidInToken');
    expect(s.paid()).toEqual([1_000_000n, 2_000_000n]);
    expect(s.evm.control.codeOf(s.address)).toBe('0xef0100' + erc4337.SIMPLE_7702_ACCOUNT_V0_8.slice(2));
    // What the maximum did not use is the address's deposit, exactly as the consent said: not its balance.
    expect(s.circle.control.depositOf(s.address)).toBe(cost - charged);
    expect(BigInt(String(await s.evm.rpc('eth_getBalance', [s.address, 'latest'])))).toBe(before - cost);
  });
  it('never at or after the relay margin before its deadline, first send or resend', async () => {
    const s = await setup(), { p, authorization } = await s.authorized(), deadline = Number(firstUseFactsOf(p)!.deadline) * 1000 - START.getTime();
    s.at(deadline - 60_000);
    expect(await code(checkUserOperation(s.deps, p, authorization, s.address))).toBe('FIRST_USE_DEADLINE_PASSED');
    expect(await code(relayUserOperation(s.deps, p, authorization))).toBe('FIRST_USE_DEADLINE_PASSED');
    s.at(deadline - 61_000);
    expect(await code(checkUserOperation(s.deps, p, authorization, s.address))).toBe('OK');
    expect(s.circle.control.sends()).toBe(0);
  });
  it('ETH that left, or a transaction that moved the address, stops it before it is sent', async () => {
    const s = await setup(), { p, authorization } = await s.authorized();
    s.evm.control.fundNative(s.address, 1n);
    expect(await code(checkUserOperation(s.deps, p, authorization, s.address))).toBe('USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE');
    s.evm.control.fundNative(s.address, ETH); s.evm.control.setNonce(s.address, 6n);
    expect(await code(checkUserOperation(s.deps, p, authorization, s.address))).toBe('CIRCLE_AUTHORIZATION_STALE');
    expect(s.circle.control.sends()).toBe(0);
  });
  it('an address delegated meanwhile to exactly that account: the same signed operation, without the spent authorization', async () => {
    const s = await setup(), { p, authorization } = await s.authorized();
    s.evm.control.setCode(s.address, '0xef0100' + erc4337.SIMPLE_7702_ACCOUNT_V0_8.slice(2)); s.evm.control.setNonce(s.address, 6n);
    expect(await code(checkUserOperation(s.deps, p, authorization, s.address))).toBe('OK');
    expect((await relayUserOperation(s.deps, p, authorization)).ok).toBe(true);
    expect(s.circle.control.authorizationsApplied()).toBe(0); expect(s.paid()).toEqual([1_000_000n, 2_000_000n]);
  });
  it('lost by the bundler: the same bytes again while it may still run; never after its window, and closed once no finalized block past its deadline holds it', async () => {
    const s = await setup(), { p, authorization } = await s.authorized(), submission = await checkUserOperation(s.deps, p, authorization, s.address), sent = submission.ok ? submission.value : {};
    s.circle.control.dropNextSend();
    await relayUserOperation(s.deps, p, authorization);
    expect(await reconcileEvmGroup(s.deps, p, sent, authorization)).toEqual({ status: 'PENDING' });
    expect(s.circle.control.sends()).toBe(2); expect(s.paid()).toEqual([1_000_000n, 2_000_000n]);
    expect(await reconcileEvmGroup(s.deps, p, sent, authorization)).toMatchObject({ status: 'RECONCILED' });
    const late = await setup(), l = await late.authorized(), record = await checkUserOperation(late.deps, l.p, l.authorization, late.address);
    late.circle.control.dropNextSend(); await relayUserOperation(late.deps, l.p, l.authorization);
    const settle = (deps = late.deps) => reconcileEvmGroup(deps, l.p, record.ok ? record.value : {}, l.authorization), deadline = Number(firstUseFactsOf(l.p)!.deadline) * 1000 - START.getTime();
    const reading = (rpc: (m: string, q: readonly unknown[]) => unknown): UserFundedDeps => ({ ...late.deps, evm: () => guarded('eip155:8453', 'read', 'MOCKED', async (m, q) => { const v = rpc(m, q); return v === undefined ? late.circle.rpc(m, q) : v; }) });
    late.at(deadline + 59_000); expect(await settle()).toEqual({ status: 'PENDING' });
    late.at(30 * 60_000);
    // A chain that cannot be read, or whose finalized block is not past the deadline yet, decides nothing.
    expect(await settle(reading(m => { if (m === 'eth_getBlockByNumber') throw new Error('RPC'); return undefined; }))).toEqual({ status: 'PENDING' });
    expect(await settle(reading((m, q) => m === 'eth_getBlockByNumber' && q[0] === 'finalized' ? { number: '0x1', hash: '0x' + '1'.repeat(64), timestamp: '0x' + Math.floor(START.getTime() / 1000).toString(16) } : undefined))).toEqual({ status: 'PENDING' });
    // Whatever the bundler still holds: the payments can never run any more.
    const held = { ...late.deps, bundler: () => ({ ...late.circle.bundler, known: async () => true }) };
    for (const deps of [late.deps, held]) expect(await settle(deps)).toEqual({ status: 'FAILED', code: 'FIRST_USE_NOT_INCLUDED', gasPaid: null, transactions: [] });
    expect(late.circle.control.sends()).toBe(1); expect(late.paid()).toEqual([0n, 0n]);
  });
  it('a payment that fails undoes all of them, and its fee is still recorded', async () => {
    const s = await setup(), { p, authorization } = await s.authorized(), submission = await checkUserOperation(s.deps, p, authorization, s.address);
    s.evm.control.fundToken(s.address, s.net.token, 1_500_000n);
    await relayUserOperation(s.deps, p, authorization);
    expect(await reconcileEvmGroup(s.deps, p, submission.ok ? submission.value : {}, authorization)).toMatchObject({ status: 'FAILED', code: 'USER_OPERATION_REVERTED', gasPaid: { payer: s.address } });
    expect(s.paid()).toEqual([0n, 0n]);
  });
  it('the bundler client carries nothing else this way: a paymaster, no marker, another account\'s calls, another or a missing authorization', async () => {
    const s = await setup(), p = await s.operation(), f = firstUseFactsOf(p)!, op = firstUseOperationOf(f, s.address, await s.sign(p)), auth = erc4337.signedEip7702Authorization(circleUpgradeAuthorization(f), f.upgrade.signature!, s.address);
    const other = await evmWallet(), foreign = erc4337.signedEip7702Authorization(circleUpgradeAuthorization(f), await other.signDigest(erc4337.eip7702AuthorizationHash(circleUpgradeAuthorization(f))), other.address), b = s.circle.bundler;
    const refused = async (run: () => Promise<unknown>) => { try { await run(); return 'OK'; } catch (cause) { return (cause as Error).message; } };
    for (const call of [b.estimateFirstUse!, b.sendFirstUse!]) {
      expect(await refused(() => call({ ...op, paymasterAndData: '0x' + '11'.repeat(52) }, auth))).toBe('ERC4337_SPONSORED_REFUSED');
      expect(await refused(() => call({ ...op, initCode: '0x' }, auth))).toBe('ERC4337_INIT_CODE_REFUSED');
      expect(await refused(() => call(op))).toBe('ERC4337_INIT_CODE_REFUSED');
      expect(await refused(() => call(op, foreign))).toBe('ERC4337_EIP7702_AUTH_REFUSED');
      expect(await refused(() => call(op, { ...auth, chainId: 1 }))).toBe('ERC4337_EIP7702_AUTH_REFUSED');
      expect(await refused(() => call(op, auth, { delegated: true }))).toBe('ERC4337_EIP7702_AUTH_REFUSED');
      expect(await refused(() => call({ ...op, callData: '0x12345678' }, auth))).not.toBe('OK');
    }
    expect(s.circle.control.sends()).toBe(0);
    expect((p.group as EvmGroupCalls).calls.length).toBeGreaterThan(2);
  });
});

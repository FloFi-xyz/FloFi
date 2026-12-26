// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P02): FloFi Wallet's own atomic batch: what is prepared (one transaction of an already upgraded address to itself, every word
 * of it fixed), what refuses it, and what the chain may say about it afterwards. The double models the one trap: a self-call to an address
 * without code succeeds and does nothing. MOCKED loopback doubles only: no Privy, provider or public execution.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { erc4337, type eip5792, type erc7710 } from '@defi-workflow-engine/reference-compiler';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { guarded, type ChainTransport } from '../delegation/chains.ts';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import type { WalletProfile } from '../workflow-runs/execution-groups.ts';
import { forgetCircleVerifications } from './circle-gas.ts';
import type { EvmGroupCalls } from './evm-calls.ts';
import { floFiCardFee } from './flofi-batch.ts';
import { prepareGroup, reconcileEvmGroup, supersede, type Prepared, type UserFundedDeps } from './groups.ts';
import { callsDeadlineOf, observeOwnBatch, ownBatchNeverRuns } from './own-batch-observe.ts';
import { delegatedCode, ownBatchOf, ownBatchTransaction } from './own-batch.ts';

const NOW = new Date('2026-12-22T12:00:00Z'), CHAIN = 'eip155:8453', RUN = 'wfr_' + 'f'.repeat(26), USDC = BASE_MAINNET_SWAP.usdc, R = ['2', '3'].map(x => '0x' + x.repeat(40));
const SIMPLE = delegatedCode(erc4337.SIMPLE_7702_ACCOUNT_V0_8), DELEGATOR = delegatedCode(erc4337.DELEGATOR_IMPLEMENTATION), ETH = 10n ** 18n;
const PAYMENT = { action: 'batch_payment', network: 'base', asset: 'USDC', recipients: R.map((recipient, i) => ({ recipient, amount: String(i + 1) })) };
type Rpc = (method: string, params: readonly unknown[], context?: unknown) => Promise<unknown>;

async function setup(input: { code?: string; eth?: bigint; strategy?: unknown; circle?: boolean; rpc?: (next: Rpc) => Rpc } = {}) {
  let now = NOW;
  const evm = createEvmDouble(8453, () => Math.floor(now.getTime() / 1000), { profile: BASE_MAINNET_SWAP }), circle = createCircleDouble(evm, { chainId: 8453 });
  const owner = await evmWallet(), address = owner.address.toLowerCase();
  evm.control.fundNative(address, input.eth ?? ETH); evm.control.fundToken(address, USDC, 50_000_000n); evm.control.setNonce(address, 5n);
  evm.control.setCode(address, input.code ?? SIMPLE);
  const transport: ChainTransport = guarded(CHAIN, 'read', 'MOCKED', input.rpc ? input.rpc(circle.rpc) : circle.rpc);
  const deps: UserFundedDeps = { chains: [CHAIN], evm: c => c === CHAIN ? transport : null, bundler: c => c === CHAIN ? circle.bundler : null, solana: null, jupiter: null, now: () => now,
    ...input.circle ? { circle: { chains: [CHAIN], price: async () => ({ ethUsd: 3_000n * 10n ** 8n, usdcUsd: null, observedAt: now.toISOString() }) } } : {} };
  const composed = composeWorkflow(input.strategy ?? PAYMENT);
  if (!composed.ok) throw new Error(composed.code);
  const req = requirementOf(composed);
  if (!req.ok) throw new Error(req.code);
  const prepare = (wallet: 'FLOFI_WALLET' | 'INJECTED' = 'FLOFI_WALLET') => prepareGroup(deps, composed, req.value, { runId: RUN, groupIndex: 0, strategy: 'EVM_WALLET_BATCH', chain: CHAIN, feePayer: address,
    stepFrom: 0, stepTo: req.value.steps.length - 1, tokenGas: input.circle === true, wallet });
  const prepared = async () => { const r = await prepare(); if (!r.ok) throw new Error(r.code); return r.value.prepared; };
  /** Signs and sends exactly the transaction of this preparation, as Privy and FloFi's broadcast do. `drop`: the network took it, then lost it. */
  const send = async (p: Prepared, drop = false) => {
    const { tx, raw, hash } = await signed(p);
    if (drop) evm.control.dropNextSubmission();
    await evm.rpc('eth_sendRawTransaction', [raw]);
    return { tx, hash };
  };
  const signed = async (p: Prepared) => {
    const t = ownBatchTransaction(ownBatchOf(p)!, p.request as eip5792.SendCallsRequest), tx: erc7710.Eip1559 = { chainId: BigInt(t.chainId), nonce: BigInt(t.nonce), maxFeePerGas: BigInt(t.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas), gasLimit: BigInt(t.gas), to: t.to, value: 0n, data: t.data };
    return { tx, ...await owner.signTransaction(tx) };
  };
  const observe = (p: Prepared, hash: string, t: ChainTransport = transport) => observeOwnBatch(t, p.group as EvmGroupCalls, ownBatchOf(p)!, p.request as eip5792.SendCallsRequest, hash, String(p.fromBlock));
  /** Another transaction of the address, mined with its next number (a transfer it signed elsewhere). */
  const replace = async () => { const { raw } = await owner.signTransaction({ chainId: 8453n, nonce: BigInt(String(await evm.rpc('eth_getTransactionCount', [address, 'latest']))), maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1n,
    gasLimit: 100_000n, to: USDC, value: 0n, data: '0xa9059cbb' + R[0]!.slice(2).padStart(64, '0') + '1'.padStart(64, '0') }); await evm.rpc('eth_sendRawTransaction', [raw]); };
  const reconcile = (p: Prepared, hash: string) => reconcileEvmGroup(deps, p, { kind: 'EVM_WALLET_BATCH', hashes: [hash] });
  return { evm, address, deps, composed, requirement: req.value, prepare, prepared, send, signed, observe, reconcile, replace, transport, at: (d: Date) => { now = d; }, now: () => now };
}
beforeEach(() => forgetCircleVerifications());

describe('MASTER-002 P01: what is prepared for FloFi Wallet', () => {
  it.each([['Simple7702Account', SIMPLE, 'SIMPLE_7702_V0_8'], ['the MetaMask DeleGator', DELEGATOR, 'METAMASK_DELEGATOR']] as const)('%s: one transaction of the address to itself, its number, gas and fees fixed, paid in ETH', async (_n, code, kind) => {
    const asked: unknown[] = [], s = await setup({ code, rpc: next => async (m, p) => { if (m === 'eth_estimateGas') asked.push(p[0]); return next(m, p); } });
    const p = await s.prepared(), self = ownBatchOf(p)!, tx = ownBatchTransaction(self, p.request as eip5792.SendCallsRequest);
    expect(p).toMatchObject({ kind: 'EVM_WALLET_BATCH', chainId: 8453, request: { atomicRequired: true, from: s.address } });
    expect(self).toMatchObject({ nonce: '5', delegate: '0x' + code.slice(8) });
    expect(Object.keys(erc4337.OWNER_ACCOUNT_KINDS)).toContain(self.accountKind); if (kind === 'SIMPLE_7702_V0_8') expect(self.accountKind).toBe(kind);
    // The call data is exactly the group's calls, in the account's own encoding, and no value leaves outside them.
    expect(tx).toMatchObject({ from: s.address, to: s.address, value: '0' });
    expect(erc4337.decodeOwnerAccountCallData(self.accountKind, tx.data).map(c => c.target.toLowerCase())).toEqual((p.request as eip5792.SendCallsRequest).calls.map(c => c.to.toLowerCase()));
    // The node estimated this very transaction (never the sum of its calls), and the limit is above that answer (400000 in the double).
    expect(asked).toEqual([expect.objectContaining({ from: s.address, to: s.address, data: tx.data })]);
    expect(BigInt(self.gas)).toBe(520_000n);
    expect(BigInt((p.fee as { maxCost: string }).maxCost)).toBeGreaterThanOrEqual(BigInt(self.gas) * BigInt(self.maxFeePerGas));
    // Never sponsored, and each preparation has its own identity.
    expect(p.sponsorship ?? null).toBeNull();
    expect(ownBatchOf(await s.prepared())!.preparationId).not.toBe(self.preparationId);
  });
  it('its figure is a true maximum only where no L1 data fee is charged beside it; another wallet\'s stays an estimate', async () => {
    const base = await (await setup()).prepared(), rollup = await (await setup({ rpc: next => async (m, q) => m === 'eth_call' && String((q[0] as { to?: string }).to).toLowerCase() === '0x420000000000000000000000000000000000000f' ? '0x0' : next(m, q) })).prepared();
    expect(base.fee).toMatchObject({ estimated: true }); expect(BigInt((base.fee as { l1FeeUpperBound: string }).l1FeeUpperBound)).toBeGreaterThan(0n);
    expect(rollup.fee).toMatchObject({ estimated: false, l1FeeUpperBound: '0' });
    const other = await (await setup({ code: DELEGATOR })).prepare('INJECTED');
    expect(other.ok && other.value.prepared.fee).toMatchObject({ estimated: true });
  });
  it('planned as one operation while the address was plain: by the chain as it is now, the same own batch; still plain, it is not', async () => {
    const ask = async (code: string) => { const s = await setup({ code }); return prepareGroup(s.deps, s.composed, s.requirement, { runId: RUN, groupIndex: 0, strategy: 'EVM_USER_OPERATION', chain: CHAIN, feePayer: s.address, stepFrom: 0, stepTo: 1, wallet: 'FLOFI_WALLET' }); };
    for (const code of [SIMPLE, DELEGATOR]) {
      const r = await ask(code);
      expect(r.ok && ownBatchOf(r.value.prepared)).toMatchObject({ nonce: '5' }); expect(r.ok && r.value.validUntil.getTime() - NOW.getTime()).toBe(600_000);
    }
    const plain = await ask('0x'); expect(plain.ok && ownBatchOf(plain.value.prepared) !== null).toBe(false);
    // Short of ETH: Circle's operation where it runs; elsewhere the missing ETH, never a refusal that no retry could change.
    for (const [circle, answer] of [[true, 'EVM_USER_OPERATION'], [false, 'USER_FUNDED_INSUFFICIENT_NATIVE_BALANCE']] as const) {
      const s = await setup({ eth: 1n, circle }), r = await prepareGroup(s.deps, s.composed, s.requirement, { runId: RUN, groupIndex: 0, strategy: 'EVM_USER_OPERATION', chain: CHAIN, feePayer: s.address, stepFrom: 0, stepTo: 1, wallet: 'FLOFI_WALLET' });
      expect(r.ok ? r.value.prepared.kind : r.code).toBe(answer);
    }
  });
  it('another wallet\'s batch of the same group carries none of it', async () => {
    const r = await (await setup({ code: DELEGATOR })).prepare('INJECTED');
    expect(r.ok && r.value.prepared.kind).toBe('EVM_WALLET_BATCH');
    expect(r.ok && ownBatchOf(r.value.prepared)).toBeNull();
  });
  it('refused: a plain or foreign account, a transaction already waiting, a failed estimate, a call back into the account, too little ETH', async () => {
    for (const code of ['0x', '0xef0100' + '12'.repeat(20), '0x6080']) expect(await (await setup({ code })).prepare()).toMatchObject({ ok: false, code: 'EVM_SMART_ACCOUNT_REQUIRED' });
    const waiting = await setup(); waiting.evm.control.setPendingNonce(waiting.address, 6n);
    expect(await waiting.prepare()).toMatchObject({ ok: false, code: 'WALLET_BATCH_NONCE_PENDING' });
    const failing = await setup({ rpc: next => async (m, p) => { if (m === 'eth_estimateGas') throw new Error('execution reverted'); return next(m, p); } });
    expect((await failing.prepare()).ok).toBe(false);
    expect((await (await setup({ eth: 1n })).prepare()).ok).toBe(false);
    const p = await (await setup()).prepared(), request = p.request as eip5792.SendCallsRequest;
    expect(() => ownBatchTransaction(ownBatchOf(p)!, { ...request, calls: [...request.calls, { to: request.from, value: '0x0', data: '0x' }] })).toThrow('WALLET_BATCH_CALLS_ACCOUNT');
  });
  it('short of ETH where Circle runs: the existing operation paid in USDC, never a batch that cannot be paid', async () => {
    const r = await (await setup({ eth: 1n, circle: true })).prepare();
    expect(r.ok && r.value.prepared).toMatchObject({ kind: 'EVM_USER_OPERATION', gasPayment: { mechanism: 'CIRCLE_USDC_PAYMASTER' } });
    expect(r.ok && ownBatchOf(r.value.prepared)).toBeNull();
  });
  it('a stored artifact is read back strictly', async () => {
    const p = await (await setup()).prepared(), self = p.self as Record<string, unknown>;
    expect(ownBatchOf(p)).not.toBeNull();
    for (const patch of [{ delegate: '0x' + '12'.repeat(20) }, { accountKind: 'OTHER' }, { accountKind: 'toString' }, { nonce: '-1' }, { nonce: 5 }, { gas: '0' }, { maxFeePerGas: '0' }, { preparationId: 'x' }])
      expect(ownBatchOf({ ...p, self: { ...self, ...patch } }), JSON.stringify(patch)).toBeNull();
    expect(ownBatchOf({ ...p, kind: 'EVM_USER_OPERATION' })).toBeNull();
  });
});

describe('MASTER-002 P01: what the chain says about it', () => {
  it('every payment lands once: reconciled from its own transaction, the network fee paid by the owner', async () => {
    const s = await setup(), p = await s.prepared(), { hash } = await s.send(p);
    expect(await s.observe(p, hash)).toEqual({ status: 'LANDED' });
    expect(await s.reconcile(p, hash)).toMatchObject({ status: 'RECONCILED', transactions: [hash] });
    expect(R.map(r => s.evm.control.tokenBalance(USDC, r))).toEqual([1_000_000n, 2_000_000n]);
  });
  it('an address no longer delegated: the transaction succeeds, pays nobody, and is never a payment', async () => {
    const s = await setup(), p = await s.prepared(), { raw, hash } = await s.signed(p);
    s.evm.control.setCode(s.address, '0x');
    await s.evm.rpc('eth_sendRawTransaction', [raw]);
    expect(await s.evm.rpc('eth_getTransactionReceipt', [hash])).toMatchObject({ status: '0x1', logs: [] });
    expect(await s.observe(p, hash)).toEqual({ status: 'MISMATCH', code: 'WALLET_BATCH_ACCOUNT_NOT_DELEGATED' });
    expect(await s.reconcile(p, hash)).toMatchObject({ status: 'UNMATCHED', code: 'WALLET_BATCH_ACCOUNT_NOT_DELEGATED' });
    expect(R.map(r => s.evm.control.tokenBalance(USDC, r))).toEqual([0n, 0n]);
  });
  it('a failing call undoes all of them: reverted, never partly paid', async () => {
    const s = await setup(), p = await s.prepared();
    s.evm.control.fundToken(s.address, USDC, 1_500_000n);
    const { hash } = await s.send(p);
    expect(await s.reconcile(p, hash)).toMatchObject({ status: 'FAILED', code: 'SUBMISSION_REVERTED' });
    expect(R.map(r => s.evm.control.tokenBalance(USDC, r))).toEqual([0n, 0n]);
  });
  it('never mined: pending until its deadline passed on chain with the number unused, then closed as never executed', async () => {
    const s = await setup(), p = await s.prepared(), { hash } = await s.send(p, true);
    expect(await s.reconcile(p, hash)).toEqual({ status: 'PENDING' });
    const deadline = Number((p.group as EvmGroupCalls).calls.flatMap(c => c.kind === 'DEADLINE_GUARD' ? [c.deadline] : [])[0]);
    s.at(new Date((deadline + 60) * 1_000));
    expect(await s.reconcile(p, hash)).toEqual({ status: 'PENDING' });
    s.at(new Date((deadline + 61) * 1_000));
    expect(await s.reconcile(p, hash)).toEqual({ status: 'FAILED', code: 'WALLET_BATCH_DEADLINE_PASSED', gasPaid: null, transactions: [], notExecuted: [hash] });
  });
  it('another transaction took its number: closed only past the calls\' deadline, by a node that proves it still indexes those blocks', async () => {
    const s = await setup(), p = await s.prepared(), { hash } = await s.send(p, true), deadline = Number((p.group as EvmGroupCalls).calls.flatMap(c => c.kind === 'DEADLINE_GUARD' ? [c.deadline] : [])[0]);
    await s.replace();
    // Until the safe head is past the deadline, a node behind another one could still be the one that answers.
    expect(await s.reconcile(p, hash)).toEqual({ status: 'PENDING' });
    s.at(new Date((deadline + 60) * 1_000)); expect(await s.reconcile(p, hash)).toEqual({ status: 'PENDING' });
    s.at(new Date((deadline + 61) * 1_000));
    // The hash FloFi sent stays named, apart from the transactions every reader takes for ones on chain.
    expect(await s.reconcile(p, hash)).toEqual({ status: 'FAILED', code: 'WALLET_BATCH_NUMBER_USED', gasPaid: null, transactions: [], notExecuted: [hash] });
    const over = (rpc: (m: string, q: readonly unknown[]) => unknown) => s.observe(p, hash, { ...s.transport, rpc: async (m: string, q: readonly unknown[]) => { const v = rpc(m, q); return v === undefined ? s.transport.rpc(m, q) : v; } } as ChainTransport);
    expect(await over((m, q) => m === 'eth_getTransactionCount' && q[1] !== 'latest' ? '0x5' : undefined)).toEqual({ status: 'PENDING' });
    expect(await over(m => m === 'eth_getTransactionByHash' ? { hash } : undefined)).toEqual({ status: 'PENDING' });
    expect(await over(m => { if (m === 'eth_getBlockByNumber') throw new Error('RPC'); return undefined; })).toEqual({ status: 'PENDING' });
    // No control: the node has no receipt for a transaction it lists in that block, lists none, or answers for another block; or the preparation's block is unknown.
    expect(await over((m, q) => m === 'eth_getTransactionReceipt' && q[0] !== hash ? null : undefined)).toEqual({ status: 'PENDING' });
    for (const block of [{ transactions: [] }, { transactions: [{ hash }] }, { transactions: [hash] }, { transactions: null }])
      expect(await over((m, q) => m === 'eth_getBlockByNumber' && q[0] !== 'safe' ? { number: q[0], ...block } : undefined), JSON.stringify(block)).toEqual({ status: 'PENDING' });
    expect(await over((m, q) => m === 'eth_getBlockByNumber' && q[0] !== 'safe' ? { number: '0x1', transactions: ['0x' + '1'.repeat(64)] } : undefined)).toEqual({ status: 'PENDING' });
    expect(await observeOwnBatch(s.transport, p.group as EvmGroupCalls, ownBatchOf(p)!, p.request as eip5792.SendCallsRequest, hash, null)).toEqual({ status: 'PENDING' });
  });
  it('MASTER-003 P02: a batch never sent can never run any more only past its deadline on the chain\'s own clock, with its number unused there and now, from one node', async () => {
    const s = await setup(), p = await s.prepared(), group = p.group as EvmGroupCalls, own = ownBatchOf(p)!, deadline = Number(callsDeadlineOf(group));
    const never = (rpc: (m: string, q: readonly unknown[]) => unknown = () => undefined) => ownBatchNeverRuns({ ...s.transport, rpc: async (m: string, q: readonly unknown[]) => { const v = rpc(m, q); return v === undefined ? s.transport.rpc(m, q) : v; } } as ChainTransport, group, own);
    s.at(new Date((deadline + 60) * 1_000)); expect(await never()).toBe(false);
    s.at(new Date((deadline + 61) * 1_000)); expect(await never()).toBe(true);
    const used = '0x' + (BigInt(own.nonce) + 1n).toString(16);
    expect(await never((m, q) => m === 'eth_getTransactionCount' && q[1] === 'latest' ? used : undefined)).toBe(false); expect(await never(m => m === 'eth_getTransactionCount' ? used : undefined)).toBe(false);
    for (const broken of ['eth_getBlockByNumber', 'eth_getTransactionCount']) expect(await never(m => { if (m === broken) throw new Error('RPC'); return undefined; }), broken).toBe(false);
    expect(await never(m => m === 'eth_getBlockByNumber' ? null : undefined)).toBe(false);
    // Calls that carry no deadline could still run in a later block.
    expect(await ownBatchNeverRuns(s.transport, { ...group, calls: group.calls.filter(c => c.kind !== 'DEADLINE_GUARD') }, own)).toBe(false);
  });
  it('a node that dropped its old transactions never closes a batch that landed: it waits, then reconciles through a provider that still has it', async () => {
    let archive = false;
    // The first provider keeps the chain's state and blocks but no transaction of that age: null, for this batch and for every other one.
    const s = await setup({ rpc: next => async (m, q, context) => /^eth_getTransaction(Receipt|ByHash)$/.test(m) && !((context as { historicalTransaction?: boolean } | undefined)?.historicalTransaction && archive) ? null : next(m, q, context) });
    const p = await s.prepared(), { hash } = await s.send(p), deadline = Number((p.group as EvmGroupCalls).calls.flatMap(c => c.kind === 'DEADLINE_GUARD' ? [c.deadline] : [])[0]);
    await s.replace();
    s.at(new Date((deadline + 86_400) * 1_000));
    // The later nonce-consuming transfer now lands on the MOCKED token, so the first payee holds the batch amount plus that unit.
    expect(R.map(r => s.evm.control.tokenBalance(USDC, r))).toEqual([1_000_001n, 2_000_000n]);
    expect(await s.reconcile(p, hash)).toEqual({ status: 'PENDING' });
    archive = true;
    expect(await s.reconcile(p, hash)).toMatchObject({ status: 'RECONCILED', transactions: [hash] });
  });
  it('a mined transaction that is not the prepared one is a mismatch, whatever its status', async () => {
    const s = await setup(), p = await s.prepared(), { hash } = await s.send(p), transport = s.deps.evm(CHAIN)!, tx = await transport.rpc('eth_getTransactionByHash', [hash]) as Record<string, unknown>;
    for (const patch of [{ from: R[0] }, { to: R[0] }, { nonce: '0x6' }, { input: '0x' }, { value: '0x1' }]) {
      const t = { ...transport, rpc: async (m: string, q: readonly unknown[]) => m === 'eth_getTransactionByHash' ? { ...tx, ...patch } : transport.rpc(m, q) } as ChainTransport;
      expect(await observeOwnBatch(t, p.group as EvmGroupCalls, ownBatchOf(p)!, p.request as eip5792.SendCallsRequest, hash, null), JSON.stringify(patch)).toEqual({ status: 'MISMATCH', code: 'RECONCILIATION_TRANSACTION_MISMATCH' });
    }
    // A node without that block's state cannot say who the account was: this batch's token transfers still show in its logs.
    const blind = { ...transport, rpc: async (m: string, q: readonly unknown[]) => m === 'eth_getCode' ? null : transport.rpc(m, q) } as ChainTransport;
    expect(await observeOwnBatch(blind, p.group as EvmGroupCalls, ownBatchOf(p)!, p.request as eip5792.SendCallsRequest, hash, null)).toEqual({ status: 'LANDED' });
    // A payment of ETH leaves no log: the address as it is now answers for it (its delegation cannot change without a transaction number), or it waits.
    const facts = ownBatchOf(p)!, request = { ...p.request as eip5792.SendCallsRequest, calls: [{ to: R[0]!, value: '0x5', data: '0x' }] } as eip5792.SendCallsRequest, input = ownBatchTransaction(facts, request).data;
    const eth = (now: string) => ({ ...transport, rpc: async (m: string, q: readonly unknown[]) => m === 'eth_getTransactionByHash' ? { ...tx, input } : m === 'eth_getCode' ? q[1] === 'latest' ? now : null : transport.rpc(m, q) }) as ChainTransport;
    expect(await observeOwnBatch(eth(SIMPLE), p.group as EvmGroupCalls, facts, request, hash, null)).toEqual({ status: 'LANDED' });
    expect(await observeOwnBatch(eth('0x'), p.group as EvmGroupCalls, facts, request, hash, null)).toEqual({ status: 'PENDING' });
  });
  it('an unsent preparation that was replaced is not kept as one the wallet may have sent', async () => {
    const p = await (await setup()).prepared(), another = Object.fromEntries(Object.entries(p).filter(([name]) => name !== 'self'));
    expect(supersede(p)).toEqual([]);
    // Another wallet's request of the same group may have been sent: it is kept, as always.
    expect(supersede(another as Prepared)).toHaveLength(1);
  });
});

describe('MASTER-002 P01, P06: ONE card\'s FloFi fee is never lost because FloFi Wallet batches', () => {
  const FLOFI = (status = 'supported') => ({ eip155: { wallet: 'FLOFI_WALLET', atomic: { [CHAIN]: status }, typedData: true } }) as WalletProfile;
  it('no fee owed, or carried by the batch: batch. Owed and not carried, or unknown: the card\'s own flow, which collects it', async () => {
    const card = await setup({ strategy: { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' } });
    const ask = (fee: unknown, wallets = FLOFI(), s = card) => floFiCardFee({ platformFee: async () => { if (fee instanceof Error) throw fee; return fee as never; } }, s.composed, s.requirement, wallets, { runId: RUN, feePayer: s.address });
    expect(await ask(null)).toBe('FREE');
    expect(await floFiCardFee({}, card.composed, card.requirement, FLOFI(), { runId: RUN, feePayer: card.address })).toBe('FREE');
    expect(await ask({ kind: 'COLLECT' })).toBe('CHARGED');
    expect(await ask({ kind: 'NOT_COLLECTED', code: 'X' })).toBe('OWN_FLOW');
    expect(await ask(new Error('PRICE'))).toBe('OWN_FLOW');
    // Not this rule's: a plain address, another wallet, a workflow of several steps (its run decides), one transfer (always its own flow).
    expect(await ask({ kind: 'NOT_COLLECTED' }, FLOFI('unsupported'))).toBeNull();
    expect(await ask({ kind: 'NOT_COLLECTED' }, { eip155: { ...FLOFI().eip155!, wallet: 'INJECTED' } })).toBeNull();
    expect(await ask({ kind: 'NOT_COLLECTED' }, FLOFI(), await setup())).toBeNull();
    expect(await ask({ kind: 'NOT_COLLECTED' }, FLOFI(), await setup({ strategy: { action: 'transfer', network: 'base', asset: 'USDC', amount: '1', recipient: R[0] } }))).toBeNull();
  });
});

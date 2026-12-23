// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P03): the server gate in front of FloFi Wallet's signature of a workflow run's own batch. It is one transaction of the owner's
 * address to itself, re-derived from the stored run: any other field, run, state, account code or transaction number is refused before Privy is
 * asked. MOCKED loopback doubles; nothing is signed here.
 */
import { describe, expect, it } from 'vitest';
import { erc4337, type eip5792 } from '@defi-workflow-engine/reference-compiler';
import { BASE_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { guarded } from '../delegation/chains.ts';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { prepareGroup, type UserFundedDeps } from '../user-funded/groups.ts';
import { delegatedCode, ownBatchOf, ownBatchTransaction } from '../user-funded/own-batch.ts';
import { isWalletBatchFlow, isWorkflowGroupFlow, SIGNING_FLOWS, walletBatchSigningContext } from '../wallet/flofi-signing.ts';
import { parseSigningRequest, resolveManagedSigning, type CircleSigningRun, type ManagedSigningDeps } from './managed-signing.ts';

const NOW = new Date('2026-12-22T12:00:00Z'), CHAIN = 'eip155:8453', RUN = 'wfr_' + 'a'.repeat(26), OTHER = 'wfr_' + 'b'.repeat(26), NO_MATCH = { ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' };
const SIMPLE = delegatedCode(erc4337.SIMPLE_7702_ACCOUNT_V0_8), R = ['2', '3'].map(x => '0x' + x.repeat(40)), hex = (v: string | number) => '0x' + BigInt(v).toString(16);
type Group = CircleSigningRun['groups'][number];

async function batch(strategy: unknown = { action: 'batch_payment', network: 'base', asset: 'USDC', recipients: R.map((recipient, i) => ({ recipient, amount: String(i + 1) })) }) {
  const evm = createEvmDouble(8453, () => Math.floor(NOW.getTime() / 1000), { profile: BASE_MAINNET_SWAP }), owner = (await evmWallet()).address.toLowerCase();
  evm.control.fundNative(owner, 10n ** 18n); evm.control.fundToken(owner, BASE_MAINNET_SWAP.usdc, 50_000_000n); evm.control.setNonce(owner, 5n); evm.control.setCode(owner, SIMPLE);
  const deps: UserFundedDeps = { chains: [CHAIN], evm: () => guarded(CHAIN, 'read', 'MOCKED', evm.rpc), bundler: () => null, solana: null, jupiter: null, now: () => NOW };
  const composed = composeWorkflow(strategy);
  if (!composed.ok) throw new Error(composed.code);
  const requirement = requirementOf(composed);
  if (!requirement.ok) throw new Error(requirement.code);
  const last = requirement.value.steps.length - 1;
  const r = await prepareGroup(deps, composed, requirement.value, { runId: RUN, groupIndex: 0, strategy: 'EVM_WALLET_BATCH', chain: CHAIN, feePayer: owner, stepFrom: 0, stepTo: last, wallet: 'FLOFI_WALLET' });
  if (!r.ok) throw new Error(r.code);
  const { prepared, validUntil } = r.value, self = ownBatchOf(prepared)!, t = ownBatchTransaction(self, prepared.request as eip5792.SendCallsRequest);
  const group: Group = { groupIndex: 0, chain: CHAIN, feePayer: owner, strategy: 'EVM_WALLET_BATCH', state: 'PREPARED', stepFrom: 0, stepTo: last, validUntil, prepared, authorization: null };
  const run: CircleSigningRun['run'] = { runId: RUN, mode: 'USER_FUNDED', state: 'RUNNING', currentStep: 0, strategy: composed.strategy, workflowHash: composed.workflowHash };
  const gate = (p: { run?: object; group?: object; code?: string | Error; nonce?: bigint; managed?: boolean; now?: number; without?: 'accountCode' | 'pendingNonce' } = {}): ManagedSigningDeps => ({
    load: async (_f, id) => { if (id !== RUN) throw new Error('WORKFLOW_RUN_NOT_FOUND'); return { run: { ...run, ...p.run }, groups: [{ ...group, ...p.group }] }; },
    managed: (ecosystem, address) => p.managed !== false && ecosystem === 'evm' && address === owner, now: () => p.now ?? NOW.getTime(),
    ...p.without === 'pendingNonce' ? {} : { pendingNonce: async () => p.nonce ?? 5n },
    ...p.without === 'accountCode' ? {} : { accountCode: async () => { if (p.code instanceof Error) throw p.code; return p.code ?? SIMPLE; } } });
  const tx = { from: owner, to: t.to, value: '0x0', data: t.data, chainId: '0x2105', nonce: hex(t.nonce), gas: hex(t.gas), maxFeePerGas: hex(t.maxFeePerGas), maxPriorityFeePerGas: hex(t.maxPriorityFeePerGas) };
  const ask = (deps = gate(), patch: Record<string, unknown> = {}, signing: unknown = walletBatchSigningContext(RUN, 8453)) => {
    const parsed = parseSigningRequest({ op: 'evm_sign_transaction', address: owner, tx: { ...tx, ...patch }, signing });
    return parsed ? resolveManagedSigning(parsed.context, parsed.request, deps) : Promise.resolve({ ok: false as const, code: 'UNPARSED' });
  };
  return { owner, prepared, self, group, gate, ask, tx, validUntil };
}

describe('MASTER-002 P01: FloFi Wallet signs a workflow run\'s own batch', () => {
  it('exactly the prepared transaction; the confirmation says what leaves, that it is all or nothing, and what the network may cost at most', async () => {
    const b = await batch(), r = await b.ask();
    if (!r.ok) throw new Error(r.code);
    expect(r.value).toMatchObject({ attempt: `base-wallet-batch:${RUN}:g0:${b.self.preparationId}`, owner: b.owner, expiresAtMs: b.validUntil.getTime() - 60_000,
      batch: { groupIndex: 0, preparationId: b.self.preparationId }, evm: { chainId: 8453 }, summary: { network: 'Base', chain: CHAIN, realFunds: true, action: 'Workflow batch' } });
    const lines = Object.fromEntries(r.value.summary.lines.map(l => [l.label, l.value]));
    expect(lines).toMatchObject({ Batch: '2 steps on Base in one transaction: all of it or nothing', 'You send': '3 USDC', 'Max network fee before the L1 data fee': expect.stringMatching(/^0\.\d+ ETH$/),
      'Payment 1': expect.stringContaining('1 USDC to 0x2222'), 'Payment 2': expect.stringContaining('2 USDC to 0x3333') });
    expect(r.value.summary.lines.length).toBeLessThanOrEqual(16);
    // Gas × the highest price, what the signature bounds: never the L1 data fee as it was when prepared, and never called a maximum with it left out.
    const signed = BigInt(b.self.gas) * BigInt(b.self.maxFeePerGas); expect(signed).toBeLessThan(BigInt((b.prepared.fee as { maxCost: string }).maxCost));
    expect(Math.round(Number(lines['Max network fee before the L1 data fee']!.split(' ')[0]) * 1e18 / 1e12)).toBe(Math.round(Number(signed) / 1e12)); expect(lines).not.toHaveProperty('Max network cost');
  });
  it('a swap and a transfer: the minimum received is said, never only a contract name', async () => {
    const b = await batch({ version: 2, steps: [{ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '10' }, { action: 'transfer', network: 'base', asset: 'USDC', amount: '1', recipient: R[0] }] }), r = await b.ask();
    if (!r.ok) throw new Error(r.code);
    const said = r.value.summary.lines.map(l => `${l.label}: ${l.value}`).join('\n');
    expect(said).toMatch(/10 USDC/); expect(said).toMatch(/WETH/); expect(said).toMatch(/1 USDC to 0x2222/);
  });
  it('any other field is refused', async () => {
    const b = await batch();
    for (const patch of [{ to: R[0] }, { value: '0x1' }, { data: b.tx.data.slice(0, -2) + 'ff' }, { data: '0x' }, { nonce: '0x6' }, { nonce: '0x4' }, { gas: hex(BigInt(b.self.gas) - 1n + '') }, { gas: hex(BigInt(b.self.gas) + 1n + '') },
      { maxFeePerGas: hex(BigInt(b.self.maxFeePerGas) + 1n + '') }, { maxPriorityFeePerGas: '0x0' }, { chainId: '0x1' }]) expect((await b.ask(b.gate(), patch)).ok, JSON.stringify(patch).slice(0, 80)).toBe(false);
  });
  it('a stored artifact whose calls, facts or summary are not one another\'s is refused', async () => {
    const b = await batch(), p = b.prepared as Record<string, unknown>, request = p.request as eip5792.SendCallsRequest, g = p.group as { calls: { kind: string; amount?: string }[] };
    const altered = (patch: object) => b.ask(b.gate({ group: { prepared: { ...p, ...patch } } }));
    expect((await altered({})).ok).toBe(true);
    expect((await altered({ request: { ...request, calls: request.calls.slice(0, -1) } })).ok).toBe(false);
    expect((await altered({ self: { ...b.self, nonce: '6' } })).ok).toBe(false);
    expect((await altered({ self: null })).ok).toBe(false);
    expect((await altered({ chainId: 1 })).ok).toBe(false);
    // Only what is shown changed: the words would no longer be the bytes'.
    expect(await altered({ group: { ...g, calls: g.calls.map(c => c.kind === 'ERC20_TRANSFER' ? { ...c, amount: '1' } : c) } })).toEqual(NO_MATCH);
  });
  it('another run, state, strategy, step, owner or time is refused', async () => {
    const b = await batch();
    for (const run of [{ state: 'HALTED' }, { state: 'CANCELLED' }, { state: 'COMPLETED' }, { mode: 'OWNER_EACH_STEP' }, { currentStep: 2 }, { runId: OTHER }]) expect(await b.ask(b.gate({ run })), JSON.stringify(run)).toEqual(NO_MATCH);
    for (const group of [{ state: 'PLANNED' }, { state: 'AUTHORIZED' }, { state: 'SUBMITTED' }, { state: 'RECONCILED' }, { strategy: 'EVM_USER_OPERATION' }, { chain: 'eip155:1' }, { feePayer: R[0] },
      { authorization: { kind: 'EVM_WALLET_BATCH', batchId: '0x1' } }]) expect(await b.ask(b.gate({ group })), JSON.stringify(group)).toEqual(NO_MATCH);
    expect(await b.ask(b.gate({ managed: false }))).toEqual(NO_MATCH);
    // It ends a minute before the calls' deadline on chain: what is signed must still be sent and mined inside it.
    for (const now of [b.validUntil.getTime(), b.validUntil.getTime() - 60_000]) expect(await b.ask(b.gate({ now }))).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_EXPIRED' });
    expect((await b.ask(b.gate({ now: b.validUntil.getTime() - 60_001 }))).ok).toBe(true);
    expect(await b.ask(b.gate(), {}, walletBatchSigningContext(OTHER, 8453))).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_UNAVAILABLE' });
    // Another flow of the same run, and the same flow on another network.
    for (const flow of ['base-circle-gas', 'base-operation-revoke', 'arbitrum-wallet-batch']) expect((await b.ask(b.gate(), {}, { flow, runId: RUN })).ok, flow).toBe(false);
  });
  it('read from the chain now: an address no longer that smart account, a number that moved, or a chain that does not answer', async () => {
    const b = await batch();
    for (const code of ['0x', delegatedCode(erc4337.DELEGATOR_IMPLEMENTATION), '0xef0100' + '12'.repeat(20)]) expect(await b.ask(b.gate({ code }))).toEqual({ ok: false, code: 'FLOFI_WALLET_BATCH_ACCOUNT_CHANGED' });
    for (const nonce of [4n, 6n]) expect(await b.ask(b.gate({ nonce }))).toEqual({ ok: false, code: 'FLOFI_WALLET_NONCE_MISMATCH' });
    for (const p of [{ code: new Error('RPC') }, { without: 'accountCode' }, { without: 'pendingNonce' }] as const) expect(await b.ask(b.gate(p))).toEqual({ ok: false, code: 'FLOFI_WALLET_NETWORK_READ_FAILED' });
  });
  it('the binding exists for the four mainnets and a workflow run only', () => {
    expect([8453, 42161, 1, 4663].map(id => walletBatchSigningContext(RUN, id)?.flow)).toEqual(['base-wallet-batch', 'arbitrum-wallet-batch', 'ethereum-wallet-batch', 'robinhood-wallet-batch']);
    for (const id of [84532, 10, 0]) expect(walletBatchSigningContext(RUN, id)).toBeNull();
    expect(walletBatchSigningContext('rhs-' + 'a'.repeat(24), 8453)).toBeNull();
    const flows = Object.keys(SIGNING_FLOWS).filter(isWalletBatchFlow);
    expect(flows).toHaveLength(4); expect(flows.every(isWorkflowGroupFlow)).toBe(true);
  });
});

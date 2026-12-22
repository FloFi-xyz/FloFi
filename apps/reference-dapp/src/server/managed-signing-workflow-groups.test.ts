// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX P05: the server gate in front of FloFi Wallet's signatures for a user-funded workflow run's own groups: the ONE transaction of a
 * due Solana Batch Payment (exactly the bytes the run prepared), and the owner's `EntryPoint.incrementNonce` that cancels an operation they signed and
 * FloFi never relayed. Each is re-derived from the stored run; another run, owner, group, network, byte or state never matches.
 * MOCKED loopback doubles; nothing is signed here (the gate decides whether Privy may be asked).
 */
import { describe, expect, it } from 'vitest';
import { createMockedSolanaTransferChain, createMockedSolanaWallet, erc4337, SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/reference-compiler';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { prepareGroup, type Prepared, type SolanaGroupTx, type UserFundedDeps } from '../user-funded/groups.ts';
import { OPERATION_REVOKE_GAS, operationRevokeSigningContext, solanaBatchSigningContext } from '../wallet/flofi-signing.ts';
import { parseSigningRequest, resolveManagedSigning, type CircleSigningRun, type ManagedSigningDeps, type ManagedSigningRequest } from './managed-signing.ts';

const NOW = new Date('2026-11-27T12:00:00.000Z'), RUN = 'wfr_' + 'a'.repeat(26), OTHER_RUN = 'wfr_' + 'b'.repeat(26), NO_MATCH = { ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' };
const value = <T,>(r: { ok: true; value: T } | { ok: false; code: string }): T => { if (!r.ok) throw new Error(r.code); return r.value; };
const fromBase64 = (text: string) => Uint8Array.from(Buffer.from(text, 'base64'));
type Group = CircleSigningRun['groups'][number];

async function solana(asset: 'SOL' | 'USDC' = 'USDC') {
  const chain = createMockedSolanaTransferChain({}), owner = createMockedSolanaWallet().owner, USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
  chain.createMint(USDC, { decimals: 6 });
  chain.fundWallet(owner, 10_000_000_000n);
  chain.fundToken(owner, USDC, 100_000_000n);
  const recipients = Array.from({ length: 3 }, () => createMockedSolanaWallet().owner);
  const composed = composeWorkflow({ action: 'batch_payment', network: 'solana', asset, recipients: recipients.map((recipient, i) => ({ recipient, amount: String(i + 1) })) });
  if (!composed.ok) throw new Error(composed.code);
  const requirement = value(requirementOf(composed));
  const deps: UserFundedDeps = { chains: [SOLANA_MAINNET_TRANSFER.chain], evm: () => null, bundler: () => null, jupiter: null, solana: chain.rpc, now: () => NOW };
  const r = value(await prepareGroup(deps, composed, requirement, { runId: RUN, groupIndex: 0, strategy: 'SOLANA_SIGN_ALL', chain: SOLANA_MAINNET_TRANSFER.chain, feePayer: owner, stepFrom: 0, stepTo: 2 }));
  const tx = (r.prepared as unknown as { transactions: readonly SolanaGroupTx[] }).transactions[0]!;
  const group: Group = { groupIndex: 0, chain: SOLANA_MAINNET_TRANSFER.chain, feePayer: owner, strategy: 'SOLANA_SIGN_ALL', state: 'PREPARED', stepFrom: 0, stepTo: 2,
    validUntil: r.validUntil, prepared: r.prepared, authorization: null };
  const run: CircleSigningRun['run'] = { runId: RUN, mode: 'USER_FUNDED', state: 'RUNNING', currentStep: 0 };
  const gate = (patch: { run?: Partial<CircleSigningRun['run']>; group?: Partial<Group>; managed?: boolean; now?: number } = {}): ManagedSigningDeps => ({
    load: async (_flow, id) => id === RUN ? { run: { ...run, ...patch.run }, groups: [{ ...group, ...patch.group }] } : (() => { throw new Error('WORKFLOW_RUN_NOT_FOUND'); })(),
    managed: (ecosystem, address) => patch.managed !== false && ecosystem === 'solana' && address === owner, now: () => patch.now ?? NOW.getTime() });
  const request = (patch: Partial<Extract<ManagedSigningRequest, { ecosystem: 'solana' }>> = {}): ManagedSigningRequest =>
    ({ ecosystem: 'solana', chain: 'solana:mainnet', address: owner, message: fromBase64(tx.message), wire: fromBase64(tx.unsignedTransaction), ...patch });
  return { owner, recipients, tx, prepared: r.prepared as Prepared, validUntil: r.validUntil.getTime(), gate, request, context: solanaBatchSigningContext(RUN)! };
}

describe('P05: FloFi Wallet signs a workflow run\'s due Solana Batch Payment', () => {
  it('exactly the run\'s one transaction, from the page\'s own request; the summary names every payment from the bytes themselves', async () => {
    for (const [asset, total] of [['USDC', '6 USDC'], ['SOL', '6 SOL']] as const) {
      const s = await solana(asset);
      expect(s.context).toEqual({ flow: 'solana-batch-payment', runId: RUN });
      const parsed = parseSigningRequest({ op: 'solana_sign_transaction', address: s.owner, chain: 'solana:mainnet', transaction: s.tx.unsignedTransaction, signing: s.context })!;
      expect(parsed.request).toMatchObject({ ecosystem: 'solana', address: s.owner });
      const r = value(await resolveManagedSigning(parsed.context, parsed.request, s.gate()));
      expect(r).toMatchObject({ attempt: `solana-batch-payment:${RUN}:g0:${s.tx.messageHash}`, owner: s.owner, expiresAtMs: s.validUntil,
        summary: { network: 'Solana', chain: 'solana:mainnet', realFunds: true, action: 'Batch payment', owner: s.owner } });
      expect(r.summary.lines.find(l => l.label === 'You send')).toEqual({ label: 'You send', value: total });
      expect(r.summary.lines.find(l => l.label === 'Payments')!.value).toBe('3 in one transaction: all of them or none');
      s.recipients.forEach((recipient, i) => expect(r.summary.lines.find(l => l.label === `Payment ${i + 1}`)!.value).toContain(recipient.slice(0, 4)));
    }
  });
  it('another byte, wallet, run or group state is never signed', async () => {
    const s = await solana(), at = (deps: ManagedSigningDeps, request = s.request(), context = s.context) => resolveManagedSigning(context, request, deps);
    expect((await at(s.gate())).ok).toBe(true);
    const changed = Uint8Array.from(fromBase64(s.tx.message)); changed[changed.length - 1]! ^= 1;
    expect(await at(s.gate(), s.request({ message: changed }))).toEqual(NO_MATCH);
    expect(await at(s.gate(), s.request({ address: createMockedSolanaWallet().owner }))).toEqual(NO_MATCH);
    expect(await at(s.gate({ managed: false }))).toEqual(NO_MATCH);
    // A group already signed, submitted, expired by the run, not due, or of a run that is over or confirms each step.
    expect(await at(s.gate({ group: { authorization: { transactions: ['AQ=='] } } }))).toEqual(NO_MATCH);
    for (const state of ['PLANNED', 'AUTHORIZED', 'SUBMITTED', 'UNCERTAIN', 'RECONCILED']) expect(await at(s.gate({ group: { state } })), state).toEqual(NO_MATCH);
    for (const run of [{ state: 'HALTED' }, { state: 'CANCELLED' }, { state: 'COMPLETED' }, { mode: 'OWNER_EACH_STEP' }, { currentStep: 3 }, { runId: OTHER_RUN }])
      expect(await at(s.gate({ run })), JSON.stringify(run)).toEqual(NO_MATCH);
    expect(await at(s.gate({ now: s.validUntil }))).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_EXPIRED' });
    // Another flow of the same run, and a run that cannot be read.
    expect(await at(s.gate(), s.request(), { flow: 'base-circle-gas', runId: RUN })).toEqual(NO_MATCH);
    expect(await at(s.gate(), s.request(), solanaBatchSigningContext(OTHER_RUN)!)).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_UNAVAILABLE' });
  });
  it('a stored artifact whose summary facts are not its bytes is never signed (a changed recipient, amount or total)', async () => {
    const s = await solana(), tx = s.tx;
    const legs = tx.legs!, other = createMockedSolanaWallet().owner;
    for (const forged of [{ ...tx, legs: [{ ...legs[0]!, recipient: other }, ...legs.slice(1)] }, { ...tx, legs: [{ ...legs[0]!, amount: '1' }, ...legs.slice(1)] },
      { ...tx, batch: { ...tx.batch!, total: '1' } }, { ...tx, legs: legs.slice(1) }])
      expect(await resolveManagedSigning(s.context, s.request(), s.gate({ group: { prepared: { ...s.prepared, transactions: [forged] } } }))).toEqual(NO_MATCH);
  });
});

describe('P05: FloFi Wallet sends the cancellation of a signed operation FloFi never relayed', () => {
  const OWNER = '0x' + '1a'.repeat(20), FEES = { maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 1_000_000n };
  const group = (patch: Partial<Group> = {}): Group => ({ groupIndex: 1, chain: 'eip155:8453', feePayer: OWNER, strategy: 'EVM_USER_OPERATION', state: 'AUTHORIZED', stepFrom: 1, stepTo: 2,
    validUntil: null, prepared: { kind: 'EVM_USER_OPERATION' }, authorization: { signature: '0x01' }, ...patch });
  const gate = (groups: readonly Group[] = [group()], run: Partial<CircleSigningRun['run']> = {}, managed = true): ManagedSigningDeps => ({
    load: async () => ({ run: { runId: RUN, mode: 'USER_FUNDED', state: 'CANCELLED', currentStep: 1, ...run }, groups }),
    managed: (ecosystem, address) => managed && ecosystem === 'evm' && address === OWNER, pendingNonce: async () => 7n, fees: async () => FEES, now: () => NOW.getTime() });
  type EvmTx = Extract<ManagedSigningRequest, { ecosystem: 'evm' }>['tx'];
  const request = (patch: Partial<EvmTx> = {}, index = 1): ManagedSigningRequest => ({ ecosystem: 'evm', tx: { from: OWNER, to: erc4337.ENTRY_POINT_V0_7.toLowerCase(), value: 0n,
    data: erc4337.incrementNonceCall(erc4337.nonceKeyOf(`${RUN}:g${index}`)), chainId: 8453n, nonce: 7n, gas: OPERATION_REVOKE_GAS[8453]!, ...FEES, ...patch } as EvmTx });
  const context = operationRevokeSigningContext(RUN, 8453)!;

  it('an ended run: exactly the group\'s own nonce key on its EntryPoint, moving no funds; once per nonce and fee', async () => {
    const r = value(await resolveManagedSigning(context, request(), gate()));
    expect(r).toMatchObject({ owner: OWNER, attempt: `base-operation-revoke:${RUN}:g1:7:${FEES.maxFeePerGas}:${FEES.maxPriorityFeePerGas}:w${NOW.getTime() / 600_000}`,
      summary: { action: 'Cancel a signed operation', network: 'Base', chain: 'eip155:8453' } });
    expect(r.summary.lines.slice(0, 2)).toEqual([{ label: 'Cancels', value: 'The operation you signed for steps 2 to 3' }, { label: 'Funds moved', value: 'None' }]);
    // Cancelled in Privy: the same request is one attempt within its window, and may be asked again in the next one (the fees did not move).
    const at = async (minutes: number) => value(await resolveManagedSigning(context, request(), { ...gate(), now: () => NOW.getTime() + minutes * 60_000 })).attempt;
    expect(await at(9)).toBe(r.attempt);
    expect(await at(10)).not.toBe(r.attempt);
    // A run halted at that group offers it too.
    expect((await resolveManagedSigning(context, request(), gate([group()], { state: 'HALTED' }))).ok).toBe(true);
  });
  it('a run that may still relay it, an operation FloFi sent, or one never signed is not cancelled from here', async () => {
    for (const state of ['PENDING', 'RUNNING', 'ATTENTION']) expect(await resolveManagedSigning(context, request(), gate([group()], { state })), state).toEqual(NO_MATCH);
    expect(await resolveManagedSigning(context, request(), gate([group()], { state: 'HALTED', currentStep: 0 }))).toEqual(NO_MATCH);
    for (const state of ['SUBMITTED', 'UNCERTAIN', 'RECONCILED']) expect(await resolveManagedSigning(context, request(), gate([group({ state })])), state).toEqual(NO_MATCH);
    // It reached the chain and failed there: it already spent its nonce, so a cancellation would only cost the owner a fee.
    expect(await resolveManagedSigning(context, request(), gate([group({ state: 'FAILED', outcome: { status: 'FAILED', transactions: ['0x' + 'ab'.repeat(32)] } })]))).toEqual(NO_MATCH);
    expect((await resolveManagedSigning(context, request(), gate([group({ state: 'FAILED', outcome: { status: 'FAILED', transactions: [] } })]))).ok).toBe(true);
    expect(await resolveManagedSigning(context, request(), gate([group({ authorization: null })]))).toEqual(NO_MATCH);
    expect(await resolveManagedSigning(context, request(), gate([group({ strategy: 'EVM_WALLET_BATCH' })]))).toEqual(NO_MATCH);
  });
  it('no other call passes: another key, contract, value, gas, network, owner, nonce or fee', async () => {
    expect(await resolveManagedSigning(context, request({}, 0), gate())).toEqual(NO_MATCH);
    for (const patch of [{ to: erc4337.ENTRY_POINT_V0_8.toLowerCase() }, { value: 1n }, { gas: OPERATION_REVOKE_GAS[8453]! + 1n }, { chainId: 1n }, { from: '0x' + '2b'.repeat(20) }, { data: '0x' }])
      expect(await resolveManagedSigning(context, request(patch), gate()), Object.keys(patch)[0]).toEqual(NO_MATCH);
    expect(await resolveManagedSigning(context, request({ nonce: 8n }), gate())).toEqual({ ok: false, code: 'FLOFI_WALLET_NONCE_MISMATCH' });
    expect(await resolveManagedSigning(context, request({ maxFeePerGas: FEES.maxFeePerGas * 100n }), gate())).toEqual({ ok: false, code: 'FLOFI_WALLET_FEE_TOO_HIGH' });
    expect(await resolveManagedSigning(context, request(), gate([group()], {}, false))).toEqual(NO_MATCH);
    expect(await resolveManagedSigning(operationRevokeSigningContext(RUN, 1)!, request(), gate())).toEqual(NO_MATCH);
    // Robinhood Chain relays no operation, so there is no cancellation flow for it.
    expect(operationRevokeSigningContext(RUN, 4663)).toBeNull();
  });
});

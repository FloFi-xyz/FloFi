// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX P05: the server gate in front of FloFi Wallet's signatures for a user-funded workflow run's own groups: the ONE transaction of a
 * due Solana Batch Payment (exactly the bytes the run prepared), and the owner's `EntryPoint.incrementNonce` that cancels an operation they signed and
 * FloFi never relayed. Each is re-derived from the stored run; another run, owner, group, network, byte or state never matches.
 * MOCKED loopback doubles; nothing is signed here (the gate decides whether Privy may be asked).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createMockedSolanaJupiter, createMockedSolanaTransferChain, createMockedSolanaWallet, erc4337, SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/reference-compiler';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { prepareGroup, type Prepared, type SolanaGroupTx, type UserFundedDeps } from '../user-funded/groups.ts';
import { koraGasFromEnv } from '../gas-abstraction/kora/runtime.ts';
import { startKoraDouble, type KoraDouble } from '../test-utils/kora-double.ts';
import { OPERATION_REVOKE_GAS, operationRevokeSigningContext, solanaBatchSigningContext, solanaStepSigningContext } from '../wallet/flofi-signing.ts';
import { translate } from '../i18n/translate.ts';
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

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): a run of two Solana steps, its second step due: PREPARED as FloFi Wallet's own one-transaction group. MOCKED
 * transfer cluster, MOCKED Jupiter and the loopback Kora double only.
 */
const doubles: KoraDouble[] = [];
afterEach(async () => { while (doubles.length) await doubles.pop()!.close(); });
async function step(kind: 'SOL' | 'USDC' | 'SWAP' | 'KORA') {
  const USDC = SOLANA_MAINNET_TOKENS.USDC.mint, SOLANA = SOLANA_MAINNET_TRANSFER.chain, wallet = createMockedSolanaWallet(), owner = wallet.owner, recipient = createMockedSolanaWallet().owner;
  let deps: UserFundedDeps = { chains: [SOLANA], evm: () => null, bundler: () => null, jupiter: null, solana: null, now: () => NOW }, signer: string | null = null;
  if (kind === 'SWAP') {
    const chain = createMockedSolanaJupiter();
    chain.fund(owner, 5_000_000_000n, { USDC: 100_000_000n });
    deps = { ...deps, solana: chain.rpc, jupiter: chain.http as unknown as NonNullable<UserFundedDeps['jupiter']> };
  } else {
    const chain = createMockedSolanaTransferChain({});
    chain.createMint(USDC, { decimals: 6 });
    if (kind === 'KORA') {
      const double = await startKoraDouble({ rpc: chain.rpc, tokens: [{ mint: USDC, decimals: 6 }] });
      doubles.push(double);
      chain.fundWallet(double.signer, 5_000_000_000n); chain.fundToken(double.payment, USDC, 0n);
      const kora = koraGasFromEnv({ FLOFI_KORA_TOKEN_GAS: 'enabled', FLOFI_PIMLICO_KORA_RPC_URL: double.url, FLOFI_KORA_SIGNER: double.signer, FLOFI_KORA_PAYMENT_ADDRESS: double.payment });
      deps = { ...deps, kora }; signer = double.signer;
    } else chain.fundWallet(owner, 10_000_000_000n);
    chain.fundToken(owner, USDC, 100_000_000n);
    deps = { ...deps, solana: chain.rpc };
  }
  const send = (asset: string, amount: string) => ({ action: 'transfer', network: 'solana', asset, amount, recipient });
  const composed = composeWorkflow({ version: 2, steps: [send('SOL', '0.1'),
    kind === 'SWAP' ? { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '5' } : kind === 'SOL' ? send('SOL', '1.5') : send('USDC', '7')] });
  if (!composed.ok) throw new Error(composed.code);
  const r = value(await prepareGroup(deps, composed, value(requirementOf(composed)), { runId: RUN, groupIndex: 1, strategy: 'SOLANA_SIGN_ALL', chain: SOLANA, feePayer: owner, stepFrom: 1, stepTo: 1,
    wallet: 'FLOFI_WALLET' }));
  const tx = (r.prepared as unknown as { transactions: readonly SolanaGroupTx[] }).transactions[0]!;
  const group: Group = { groupIndex: 1, chain: SOLANA, feePayer: owner, strategy: 'SOLANA_SIGN_ALL', state: 'PREPARED', stepFrom: 1, stepTo: 1, validUntil: r.validUntil, prepared: r.prepared, authorization: null };
  const run: CircleSigningRun['run'] = { runId: RUN, mode: 'USER_FUNDED', state: 'RUNNING', currentStep: 1 };
  const gate = (patch: { run?: Partial<CircleSigningRun['run']>; group?: Partial<Group>; others?: readonly Group[]; managed?: boolean; now?: number } = {}): ManagedSigningDeps => ({
    load: async (_flow, id) => id === RUN ? { run: { ...run, ...patch.run }, groups: [...patch.others ?? [], { ...group, ...patch.group }] } : (() => { throw new Error('WORKFLOW_RUN_NOT_FOUND'); })(),
    managed: (ecosystem, address) => patch.managed !== false && ecosystem === 'solana' && address === owner, now: () => patch.now ?? NOW.getTime() });
  const request = (patch: Partial<Extract<ManagedSigningRequest, { ecosystem: 'solana' }>> = {}): ManagedSigningRequest =>
    ({ ecosystem: 'solana', chain: 'solana:mainnet', address: owner, message: fromBase64(tx.message), wire: fromBase64(tx.unsignedTransaction), ...patch });
  return { owner, recipient, signer, tx, group, prepared: r.prepared as Prepared, validUntil: r.validUntil.getTime(), gate, request, context: solanaStepSigningContext(RUN)! };
}

describe('MASTER-002 P04: FloFi Wallet signs a workflow run\'s due Solana step, one transaction and one confirmation at a time', () => {
  it('a transfer, a swap and a transfer whose fee Kora fronts: exactly the prepared bytes, said in the step\'s own words', async () => {
    for (const [kind, action, expected] of [['SOL', 'Transfer', { 'You send': '1.5 SOL', 'Max network cost': expect.stringMatching(/^0\.0000\d+ SOL$/) }], ['USDC', 'Transfer', { 'You send': '7 USDC', 'Token mint': SOLANA_MAINNET_TOKENS.USDC.mint }],
      ['SWAP', 'Swap', { 'You pay': '5 USDC', Provider: 'Jupiter' }], ['KORA', 'Transfer', { 'You send': '7 USDC' }]] as const) {
      const s = await step(kind);
      expect(s.context).toEqual({ flow: 'solana-workflow-step', runId: RUN });
      const parsed = parseSigningRequest({ op: 'solana_sign_transaction', address: s.owner, chain: 'solana:mainnet', transaction: s.tx.unsignedTransaction, signing: s.context })!;
      const r = value(await resolveManagedSigning(parsed.context, parsed.request, s.gate())), lines = Object.fromEntries(r.summary.lines.map(l => [l.label, l.value]));
      expect(r, kind).toMatchObject({ attempt: `solana-workflow-step:${RUN}:g1:${s.tx.messageHash}`, owner: s.owner, expiresAtMs: s.validUntil,
        summary: { network: 'Solana', chain: 'solana:mainnet', realFunds: true, action, owner: s.owner } });
      expect(lines, kind).toMatchObject({ Step: '2', ...expected });
      if (kind !== 'SWAP') expect(lines.Recipient).toBe(s.recipient);
      else expect([lines['Expected to receive'], lines['Minimum received'], lines['Max slippage']].every(Boolean)).toBe(true);
      // Kora: the network fee is said in the token the owner repays it in, never as SOL they would not pay.
      expect(JSON.stringify(r.summary.lines).includes('Max network cost'), kind).toBe(kind !== 'KORA');
      expect(s.tx.gas?.feePayer ?? null).toBe(s.signer);
    }
  });
  it('another byte, wallet, run, group, step or state is never signed; nor after the preparation expired', async () => {
    const s = await step('USDC'), at = (deps: ManagedSigningDeps, request = s.request(), context = s.context) => resolveManagedSigning(context, request, deps);
    expect((await at(s.gate())).ok).toBe(true);
    const changed = Uint8Array.from(fromBase64(s.tx.message)); changed[changed.length - 1]! ^= 1;
    expect(await at(s.gate(), s.request({ message: changed }))).toEqual(NO_MATCH);
    expect(await at(s.gate(), s.request({ address: createMockedSolanaWallet().owner }))).toEqual(NO_MATCH);
    expect(await at(s.gate({ managed: false }))).toEqual(NO_MATCH);
    expect(await at(s.gate({ group: { authorization: { transactions: ['AQ=='] } } }))).toEqual(NO_MATCH);
    expect(await at(s.gate({ group: { feePayer: createMockedSolanaWallet().owner } }))).toEqual(NO_MATCH);
    for (const state of ['PLANNED', 'AUTHORIZED', 'SUBMITTED', 'UNCERTAIN', 'RECONCILED', 'FAILED']) expect(await at(s.gate({ group: { state } })), state).toEqual(NO_MATCH);
    // `currentStep: 0`: the earlier step is not reconciled yet, so this one is never signed in advance.
    for (const run of [{ state: 'HALTED' }, { state: 'CANCELLED' }, { state: 'COMPLETED' }, { mode: 'OWNER_EACH_STEP' }, { currentStep: 0 }, { currentStep: 2 }, { runId: OTHER_RUN }])
      expect(await at(s.gate({ run })), JSON.stringify(run)).toEqual(NO_MATCH);
    expect(await at(s.gate({ now: s.validUntil }))).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_EXPIRED' });
    // The run's other groups never lend their state; another flow of the same run never signs a step; a foreign run cannot be read.
    expect((await at(s.gate({ others: [{ ...s.group, groupIndex: 0, stepFrom: 0, stepTo: 0, state: 'RECONCILED' }] }))).ok).toBe(true);
    expect(await at(s.gate(), s.request(), solanaBatchSigningContext(RUN)!)).toEqual(NO_MATCH);
    expect(await at(s.gate(), s.request(), solanaStepSigningContext(OTHER_RUN)!)).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_UNAVAILABLE' });
    expect(solanaStepSigningContext('sol_' + 'a'.repeat(26))).toBeNull();
  });
  it('a group of several transactions, or without its step\'s facts, or whose words are not its bytes: never signed', async () => {
    const s = await step('USDC'), other = createMockedSolanaWallet().owner, at = (prepared: unknown) => resolveManagedSigning(s.context, s.request(), s.gate({ group: { prepared: prepared as Group['prepared'] } }));
    const { step: facts, ...bare } = s.tx, transfer = facts as Extract<NonNullable<SolanaGroupTx['step']>, { kind: 'TRANSFER' }>;
    for (const transactions of [[s.tx, s.tx], [bare], [{ ...s.tx, step: { ...transfer, recipient: other } }], [{ ...s.tx, step: { ...transfer, amount: '1' }, spend: { ...s.tx.spend, amount: '1' } }], [{ ...s.tx, stepIndex: 0 }]])
      expect(await at({ ...s.prepared, transactions })).toEqual(NO_MATCH);
    // A Batch Payment is signed through its own flow only.
    const batch = await solana();
    expect(await resolveManagedSigning(solanaStepSigningContext(RUN)!, batch.request(), batch.gate())).toEqual(NO_MATCH);
    // With Kora the person's own slot is the second one: a request that pays the fee from another signer is another transaction.
    const kora = await step('KORA');
    const withoutTerms = { ...kora.tx }; delete (withoutTerms as { gas?: unknown }).gas;
    expect(await resolveManagedSigning(kora.context, kora.request(), kora.gate({ group: { prepared: { ...kora.prepared, transactions: [withoutTerms] } } }))).toEqual(NO_MATCH);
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
  it('PRODUCT-RELIABILITY-003 P03: on Base the maximum cost says the L1 data fee is charged beside it; the other networks keep their maximum', async () => {
    const cost = async (chainId: number) => {
      const r = value(await resolveManagedSigning(operationRevokeSigningContext(RUN, chainId)!, request({ chainId: BigInt(chainId), gas: OPERATION_REVOKE_GAS[chainId]! }), gate([group({ chain: `eip155:${chainId}` })])));
      return r.summary.lines.filter(line => line.label.startsWith('Max network cost'));
    };
    expect(await cost(8453)).toEqual([{ label: 'Max network cost before the L1 data fee', value: '0.0001 ETH' }]);
    for (const [chainId, amount] of [[1, '0.0001 ETH'], [42161, '0.002 ETH'], [4663, '0.002 ETH']] as const) expect(await cost(chainId), String(chainId)).toEqual([{ label: 'Max network cost', value: amount }]);
    expect(translate('PT', 'Max network cost before the L1 data fee')).toBe('Custo máximo da rede antes da taxa de dados L1');
  });
  it('a run that may still relay it, an operation FloFi sent, or one never signed is not cancelled from here', async () => {
    for (const state of ['PENDING', 'RUNNING', 'ATTENTION']) expect(await resolveManagedSigning(context, request(), gate([group()], { state })), state).toEqual(NO_MATCH);
    expect(await resolveManagedSigning(context, request(), gate([group()], { state: 'HALTED', currentStep: 0 }))).toEqual(NO_MATCH);
    for (const state of ['SUBMITTED', 'UNCERTAIN', 'RECONCILED']) expect(await resolveManagedSigning(context, request(), gate([group({ state })])), state).toEqual(NO_MATCH);
    // It reached the chain and failed there: it already spent its nonce, so a cancellation would only cost the owner a fee.
    expect(await resolveManagedSigning(context, request(), gate([group({ state: 'FAILED', outcome: { status: 'FAILED', transactions: ['0x' + 'ab'.repeat(32)] } })]))).toEqual(NO_MATCH);
    expect((await resolveManagedSigning(context, request(), gate([group({ state: 'FAILED', outcome: { status: 'FAILED', transactions: [] } })]))).ok).toBe(true);
    // MASTER-003 P08: never included by the network, its operation hash is named apart: it could still be charged, so it can be cancelled, halted or ended.
    const left = group({ state: 'FAILED', outcome: { status: 'FAILED', transactions: [], notExecuted: ['0x' + 'cd'.repeat(32)] } });
    for (const state of ['HALTED', 'FAILED', 'CANCELLED']) expect((await resolveManagedSigning(context, request(), gate([left], { state }))).ok, state).toBe(true);
    // Its number was used after that (the owner cancelled it, or it was charged): a second cancellation would only cost the owner a fee.
    for (const code of ['CIRCLE_OPERATION_CANCELLED', 'CIRCLE_OPERATION_NUMBER_USED']) expect(await resolveManagedSigning(context, request(), gate([{ ...left, code }], { state: 'FAILED' })), code).toEqual(NO_MATCH);
    expect((await resolveManagedSigning(context, request(), gate([{ ...left, code: 'CIRCLE_OPERATION_NOT_INCLUDED' }], { state: 'FAILED' }))).ok).toBe(true);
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
    // MASTER-002 (P02): Robinhood Chain relays an address's first operation once a bundler is configured, so it can be cancelled there too; no other network.
    expect(operationRevokeSigningContext(RUN, 4663)).toEqual({ flow: 'robinhood-operation-revoke', runId: RUN });
    for (const chainId of [10, 84532]) expect(operationRevokeSigningContext(RUN, chainId)).toBeNull();
  });
});

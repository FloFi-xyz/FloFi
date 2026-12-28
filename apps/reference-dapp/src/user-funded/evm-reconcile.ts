// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: reconciliation of one user-funded EVM group from the CHAIN (never from a wallet's or bundler's claim).
 *
 *   wallet batch     every receipt the owner's wallet reported is re-read from the chain: status success, `from` = the owner (the fee payer,
 *                    S1), mined after the group was prepared, and the transactions carry EXACTLY the prepared calls (an EIP-7702
 *                    `execute(batch)` self-call decoded, or one transaction per call); gas paid = gasUsed × effectiveGasPrice
 *   user operation   the bundle transaction's receipt must carry exactly one `UserOperationEvent` of this operation's hash with sender = the
 *                    owner and paymaster = 0 (no sponsor, S1); gas paid = its `actualGasCost`, charged by the EntryPoint to the owner's
 *                    account (the bundler that sent the transaction is repaid from it)
 *
 * Per-step facts come from the ERC-20 `Transfer` logs touching the owner, in log order: each step's expected legs (what it spends exactly,
 * what it receives) are filled in step order. An owner outflow nobody expected, a wrong amount, or a swap below its signed minimum is a
 * RECONCILIATION_MISMATCH (S2): the group never counts as reconciled. Extra inflows (aTokens, variable-debt tokens) are recorded only.
 *
 *   sponsored batch  ADR-0009: when FloFi offered to sponsor the batch's network fee, the wallet may send it as an ERC-4337 operation of the
 *                    owner's account paid by the pinned paymaster: the reported transaction is then a bundle, sent by a bundler. It reconciles
 *                    only through the EntryPoint's own `UserOperationEvent` of an operation FloFi's paymaster proxy sponsored for THIS group
 *                    (its hash is on the grant; the proxy verified, before sponsoring, that the operation's calls are exactly the prepared ones,
 *                    and the hash commits to them), with sender = the owner and paymaster = the pinned one; gas paid = its `actualGasCost`,
 *                    paid by the paymaster (`sponsored`). Legs are read from that operation's own logs only, and only those logs are
 *                    returned with the reconciled receipt (another sender's operation in the same bundle is never this batch's evidence).
 *
 * P0 hotfix (E1): an Across deposit's source leg is exactly its input from the owner to its pinned SpokePool. The wallet batch's receipts (block,
 * hash, logs) are returned with the reconciliation, so the bridge's destination delivery is matched to THIS deposit (`bridge-delivery.ts`).
 *
 *   Circle-paid op   BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010): a user operation prepared with Circle's USDC paymaster reconciles from its
 *                    own EntryPoint (v0.7 or v0.8) with paymaster = the pinned Circle paymaster (never another, never for any other group). The USDC
 *                    the owner paid is read from the same receipt: USDC `Transfer`s between the owner and the paymaster in the bundle's validation
 *                    phase (before the EntryPoint's `BeforeExecution`: the permit's prefund) and in the operation's own segment (its postOp
 *                    refund or charge) — charged minus refunded, never negative, never above the signed cap. Those transfers are the fee, not
 *                    step legs; any other owner outflow is still RECONCILIATION_UNEXPECTED_OWNER_OUTFLOW. Gas: the paymaster fronted
 *                    `actualGasCost` in native units and the owner paid it back in USDC (`GasPaidFact.paidInToken`, never `sponsored`).
 *                    Review (C1): a reconciled user operation returns its own segment of the bundle as its receipt (never the whole bundle), so a
 *                    Circle-paid batch that carries an Across deposit is matched to its delivery exactly as a wallet batch is.
 */
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import type { ChainTransport } from '../delegation/chains.ts';
import { assetKey } from '../delegation/steps.ts';
import { evmCallsOf, OP_STACK_CHAIN_IDS, type EvmGroupCalls, type UserCall } from './evm-calls.ts';
import type { GasPaidFact } from './gas-payer.ts';

export const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
type Log = { readonly address: string; readonly topics: readonly string[]; readonly data: string; readonly logIndex?: string };
export type EvmReceipt = { readonly transactionHash: string; readonly status?: string; readonly from?: string; readonly to?: string | null; readonly gasUsed?: string;
  readonly effectiveGasPrice?: string; readonly blockNumber?: string; readonly blockHash?: string; readonly logs?: readonly Log[];
  /** OP Stack receipts only: the L1 data fee the sender paid on top of gasUsed × effectiveGasPrice. */ readonly l1Fee?: string };
export type ReconciledReceipt = { readonly transactionHash: string; readonly blockNumber: string; readonly blockHash: string;
  readonly logs: readonly { readonly address: string; readonly topics: readonly string[]; readonly data: string }[] };
export type StepFacts = { readonly stepIndex: number; readonly spent: readonly { readonly asset: string; readonly amount: string }[];
  readonly received: readonly { readonly asset: string; readonly amount: string }[] };
export type GroupReconciliation =
  | { readonly status: 'PENDING'; /** What it waits for, when that is a read no provider answers. */ readonly waitingFor?: string }
  | { readonly status: 'RECONCILED'; readonly steps: readonly StepFacts[]; readonly gasPaid: GasPaidFact; readonly transactions: readonly string[]; readonly blockNumber: string | null;
      /**
       * Wallet batches: each receipt's block and logs, re-read from the chain (a bridge's deposit is identified from them). A sponsored batch or
       * a user operation: its bundle transaction's block with this operation's own logs only.
       */
      readonly receipts?: readonly ReconciledReceipt[];
      /** ADR-0009: the sponsored operation's hash, when the paymaster paid. */ readonly sponsoredOperation?: string;
      /**
       * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the batch's platform fee legs, proven: each ERC-20 leg by exactly one owner Transfer of exactly its
       * amount to exactly the treasury; a native leg by the atomic batch's success (a native value transfer produces no log, as for transfers).
       */
      readonly platformFee?: PlatformFeeProof }
  | { readonly status: 'REVERTED' | 'MISMATCH'; readonly code: string; readonly gasPaid: GasPaidFact | null; readonly transactions: readonly string[]; readonly sponsoredOperation?: string };

export type PlatformFeeProof = { readonly policyId: string; readonly treasury: string; readonly legs: readonly { readonly token: string | null; readonly amount: string }[];
  readonly transaction: string; readonly verified: true };
/** The fee proof of a reconciled group (its PLATFORM_FEE calls, already matched exactly by `attributeLegs`), or undefined when it carries none. */
function platformFeeProof(group: EvmGroupCalls, transaction: string | undefined): { readonly platformFee?: PlatformFeeProof } {
  const fees = group.calls.filter((c): c is Extract<UserCall, { kind: 'PLATFORM_FEE' }> => c.kind === 'PLATFORM_FEE');
  if (!fees.length || !transaction) return {};
  const treasury = fees[0]!.to, policyId = fees[0]!.policyId;
  if (fees.some(f => f.to !== treasury || f.policyId !== policyId)) return {};
  return { platformFee: { policyId, treasury, legs: fees.map(f => ({ token: f.token, amount: f.amount })), transaction, verified: true } };
}
const topicAddress = (topic: string | undefined) => topic ? ('0x' + topic.slice(-40)).toLowerCase() : '';
const quantity = (value: unknown) => typeof value === 'string' && /^0x[0-9a-fA-F]+$/.test(value) ? BigInt(value) : 0n;
/**
 * `counterparty`: the only account an outflow may go to (an ERC-20 transfer's recipient, Aave's aToken for a repayment, the zero address for a
 * burn), absent when the protocol decides. `optional`: a protocol-side leg whose presence depends on accrued interest (Aave mints instead of
 * burning when the interest accrued since the owner's last action exceeds the amount); it may match, never be required, and has no fixed amount.
 */
type Leg = { readonly step: number; readonly token: string; readonly direction: 'OUT' | 'IN'; readonly amount: bigint | null; readonly minimum: bigint | null;
  readonly counterparty?: string; readonly optional?: true; filled: bigint | null };
const ZERO_ADDRESS = '0x' + '0'.repeat(40);

/** The ERC-20 legs each call of the group must produce for the owner, in execution order. Native value transfers produce no log. */
function expectedLegs(group: EvmGroupCalls): Leg[] {
  const legs: Leg[] = [];
  for (const step of group.steps) for (const index of step.calls) {
    const c: UserCall = group.calls[index]!;
    if (c.kind === 'UNISWAP_V3_EXACT_INPUT_SINGLE') legs.push({ step: step.stepIndex, token: c.tokenIn.toLowerCase(), direction: 'OUT', amount: BigInt(c.amountIn), minimum: null, filled: null },
      { step: step.stepIndex, token: c.tokenOut.toLowerCase(), direction: 'IN', amount: null, minimum: BigInt(c.amountOutMinimum), filled: null });
    else if (c.kind === 'AAVE_V3_SUPPLY') legs.push({ step: step.stepIndex, token: c.asset.toLowerCase(), direction: 'OUT', amount: BigInt(c.amount), minimum: null, filled: null });
    else if (c.kind === 'AAVE_V3_BORROW') legs.push({ step: step.stepIndex, token: c.asset.toLowerCase(), direction: 'IN', amount: BigInt(c.amount), minimum: null, filled: null });
    // A repayment: exactly the amount of the underlying to the reserve's aToken, and the burn of the owner's variable-debt token.
    else if (c.kind === 'AAVE_V3_REPAY') legs.push({ step: step.stepIndex, token: c.asset.toLowerCase(), direction: 'OUT', amount: BigInt(c.amount), minimum: null,
      counterparty: c.aToken.toLowerCase(), filled: null }, { step: step.stepIndex, token: c.variableDebtToken.toLowerCase(), direction: 'OUT', amount: null, minimum: null,
      counterparty: ZERO_ADDRESS, optional: true, filled: null });
    // A withdrawal: exactly the amount of the underlying to the owner, and the burn of the owner's aToken.
    else if (c.kind === 'AAVE_V3_WITHDRAW') legs.push({ step: step.stepIndex, token: c.asset.toLowerCase(), direction: 'IN', amount: BigInt(c.amount), minimum: null, filled: null },
      { step: step.stepIndex, token: c.aToken.toLowerCase(), direction: 'OUT', amount: null, minimum: null, counterparty: ZERO_ADDRESS, optional: true, filled: null });
    else if (c.kind === 'ERC20_TRANSFER' && c.to.toLowerCase() !== group.owner) legs.push({ step: step.stepIndex, token: c.token.toLowerCase(), direction: 'OUT', amount: BigInt(c.amount), minimum: null,
      counterparty: c.to.toLowerCase(), filled: null });
    // P0 hotfix (E1): an Across deposit pulls exactly its input from the owner into its pinned origin SpokePool (the delivery is on another chain).
    else if (c.kind === 'ACROSS_DEPOSIT') legs.push({ step: step.stepIndex, token: c.inputToken.toLowerCase(), direction: 'OUT', amount: BigInt(c.inputAmount), minimum: null,
      counterparty: c.spokePool.toLowerCase(), filled: null });
  }
  // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: each ERC-20 platform fee leg is a declared owner outflow of exactly its amount to exactly the treasury
  // (step -1: it belongs to no step; a native leg produces no log, like a native transfer).
  for (const c of group.calls) if (c.kind === 'PLATFORM_FEE' && c.token !== null)
    legs.push({ step: -1, token: c.token.toLowerCase(), direction: 'OUT', amount: BigInt(c.amount), minimum: null, counterparty: c.to.toLowerCase(), filled: null });
  return legs;
}

/** Attributes the owner's Transfer legs of `logs` to the group's steps (pure). */
export function attributeLegs(group: EvmGroupCalls, logs: readonly Log[]): { readonly ok: true; readonly steps: readonly StepFacts[] } | { readonly ok: false; readonly code: string } {
  const owner = group.owner.toLowerCase(), legs = expectedLegs(group);
  for (const log of logs) {
    if (log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC || log.topics.length !== 3) continue;
    const from = topicAddress(log.topics[1]), to = topicAddress(log.topics[2]), token = log.address.toLowerCase(), value = quantity(log.data);
    if (from === to) continue;
    const direction = from === owner ? 'OUT' : to === owner ? 'IN' : null;
    if (!direction) continue;
    // A transfer redirected to anyone but its prepared recipient matches no leg: an unexpected owner outflow, never a reconciled step.
    const leg = legs.find(l => l.filled === null && l.token === token && l.direction === direction && (!l.counterparty || l.counterparty === to));
    if (!leg) { if (direction === 'OUT') return { ok: false, code: 'RECONCILIATION_UNEXPECTED_OWNER_OUTFLOW' }; continue; }
    leg.filled = value;
  }
  for (const leg of legs) {
    if (leg.filled === null && leg.optional) continue;
    if (leg.filled === null) return { ok: false, code: 'RECONCILIATION_LEG_MISSING' };
    if (leg.amount !== null && leg.filled !== leg.amount) return { ok: false, code: 'RECONCILIATION_AMOUNT_MISMATCH' };
    if (leg.minimum !== null && leg.filled < leg.minimum) return { ok: false, code: 'RECONCILIATION_BELOW_SIGNED_MINIMUM' };
  }
  const steps = group.steps.map(s => {
    // Protocol-side burns are evidence only: the step's spend and receipt are its underlying legs.
    const mine = legs.filter(l => l.step === s.stepIndex && !l.optional);
    const key = (token: string) => assetKey({ chain: group.chain, address: token });
    const spent = mine.filter(l => l.direction === 'OUT').map(l => ({ asset: key(l.token), amount: l.filled!.toString() }));
    const received = mine.filter(l => l.direction === 'IN').map(l => ({ asset: key(l.token), amount: l.filled!.toString() }));
    // Native transfers and self-transfers produce no owner log: the exact authored amount moved (the batch is atomic and succeeded).
    for (const index of s.calls) {
      const c = group.calls[index]!;
      if (c.kind === 'NATIVE_TRANSFER') spent.push({ asset: assetKey({ chain: group.chain, address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' }), amount: c.amount });
      if (c.kind === 'NATIVE_TRANSFER' && c.to.toLowerCase() === owner) received.push({ asset: assetKey({ chain: group.chain, address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' }), amount: c.amount });
      if (c.kind === 'ERC20_TRANSFER' && c.to.toLowerCase() === owner) { received.push({ asset: key(c.token), amount: c.amount }); spent.push({ asset: key(c.token), amount: c.amount }); }
    }
    return { stepIndex: s.stepIndex, spent, received };
  });
  return { ok: true, steps };
}

type EvmTransaction = { readonly nonce?: string; readonly hash?: string; readonly to?: string | null; readonly input?: string; readonly value?: string };
/** Set only for a group containing a reviewed Batch Payment, including its earlier preparations. */
/** `delegationProven`: FloFi's own batch, whose account code `observeOwnBatch` already proved (it also decides when no provider keeps that block's state). */
export type ReconciliationTransport = ChainTransport & { readonly batchPayment?: true; readonly delegationProven?: true };
/** The account code that reads each batch encoding FloFi decodes. */
const READS = { execute: '0xef0100' + erc4337.DELEGATOR_IMPLEMENTATION.slice(2).toLowerCase(), executeBatch: '0xef0100' + erc4337.SIMPLE_7702_ACCOUNT_V0_8.slice(2).toLowerCase() } as const;
const sameHash = (actual: unknown, expected: string) => typeof actual === 'string' && actual.toLowerCase() === expected.toLowerCase();
const word = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
/**
 * Whether the batch's transactions carry exactly the prepared calls, in order. An EIP-7702 self-call is decoded (`execute(batch)`); a wallet
 * that sends one transaction per call is compared field by field. A self-call FloFi cannot decode must still contain every call's target,
 * value and calldata (a redirected recipient or amount is inside the calldata, so it cannot match).
 *
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (review SEC-2): that substring fallback is only for a self-call that is not an ERC-7579
 * `execute(bytes32,bytes)` at all (another account's own encoding). An `execute` in any mode other than the default batch mode (call type batch,
 * exec type revert) is never this batch: in 'try' mode a failed call does not undo the others, and a native ETH payment leaves no log that could
 * show it failed, so the bytes containing every call would read as paid. Such a call, or an `execute` FloFi cannot decode, is a calls mismatch.
 */
export function batchCarriesCalls(owner: string, txs: readonly EvmTransaction[], prepared: readonly { target: string; value: bigint; data: string }[], strictNative = false): boolean {
  const sent: { target: string; value: bigint; data: string }[] = [];
  const opaque: string[] = [];
  for (const tx of txs) {
    const to = String(tx.to ?? '').toLowerCase(), input = String(tx.input ?? '0x').toLowerCase();
    if (to === owner) {
      let decoded: readonly { target: string; value: bigint; data: string }[];
      try { decoded = erc4337.decodeBatchCallData(input); }
      catch {
        if (input.startsWith(erc4337.EXECUTE_SELECTOR)) return false;
        if (!strictNative) { opaque.push(input); continue; }
        // Native payments have no Transfer logs. Each value must be paired with its recipient in the decoded call order.
        try { decoded = erc4337.decodeSimple7702CallData(input); } catch { return false; }
      }
      sent.push(...decoded.map(c => ({ target: c.target.toLowerCase(), value: c.value, data: c.data.toLowerCase() })));
    } else sent.push({ target: to, value: quantity(tx.value), data: input });
  }
  const want = prepared.map(c => ({ target: c.target.toLowerCase(), value: c.value, data: c.data.toLowerCase() }));
  if (!opaque.length) return sent.length === want.length && sent.every((c, i) => c.target === want[i]!.target && c.value === want[i]!.value && c.data === want[i]!.data);
  const all = opaque.join('');
  return want.every(c => all.includes(word(c.target)) && (c.value === 0n || all.includes(word(c.value.toString(16)))) && (c.data === '0x' || all.includes(c.data.slice(2))));
}
/**
 * Reconciles a wallet batch from the receipts of the transaction hashes the wallet reported (re-read from the chain). `fromBlock`: the block
 * at preparation — an older transaction of the owner is not this batch.
 */
export async function reconcileWalletBatch(t: ReconciliationTransport, group: EvmGroupCalls, hashes: readonly string[], fromBlock: string | null = null,
  sponsored: SponsoredOperations | null = null): Promise<GroupReconciliation> {
  if (!hashes.length) return { status: 'PENDING' };
  const receipts: EvmReceipt[] = [];
  for (const hash of hashes) {
    const r = await t.rpc('eth_getTransactionReceipt', [hash]) as EvmReceipt | null;
    if (!r) return { status: 'PENDING' };
    if (t.batchPayment) {
      if (!sameHash(r.transactionHash, hash))
        return { status: 'MISMATCH', code: 'RECONCILIATION_TRANSACTION_MISMATCH', gasPaid: null, transactions: [...hashes] };
      if (r.status !== '0x1' && r.status !== '0x0') return { status: 'PENDING' };
    }
    receipts.push({ ...r, transactionHash: hash });
  }
  // ADR-0009: one bundle transaction (sent by a bundler, or by the owner's own self-bundling wallet to the EntryPoint) is reconciled only as an
  // operation FloFi's paymaster sponsored for this group.
  const only = receipts.length === 1 ? receipts[0]! : null;
  if (sponsored && only && (String(only.from ?? '').toLowerCase() !== group.owner || String(only.to ?? '').toLowerCase() === erc4337.ENTRY_POINT_V0_7))
    return reconcileSponsoredBatch(group, only, fromBlock, sponsored);
  let gas = 0n;
  for (const r of receipts) {
    // S1 on the chain itself: the account that sent (and paid for) every transaction of the batch is the owner.
    if (String(r.from ?? '').toLowerCase() !== group.owner) return { status: 'MISMATCH', code: 'GAS_PAYER_NOT_OWNER', gasPaid: null, transactions: [...hashes] };
    gas += quantity(r.gasUsed) * quantity(r.effectiveGasPrice) + (OP_STACK_CHAIN_IDS.has(group.chainId) ? quantity(r.l1Fee) : 0n);
  }
  if (fromBlock !== null && receipts.some(r => quantity(r.blockNumber) < BigInt(fromBlock)))
    return { status: 'MISMATCH', code: 'RECONCILIATION_TRANSACTION_BEFORE_PREPARATION', gasPaid: null, transactions: [...hashes] };
  const txs: EvmTransaction[] = [];
  for (const hash of hashes) {
    // The receipt already proved inclusion. A provider without the transaction index can now yield to an archive.
    const tx = (t.batchPayment ? await t.rpc('eth_getTransactionByHash', [hash], { historicalTransaction: true })
      : await t.rpc('eth_getTransactionByHash', [hash])) as EvmTransaction | null;
    if (!tx) return { status: 'PENDING' };
    if (t.batchPayment && !sameHash(tx.hash, hash))
      return { status: 'MISMATCH', code: 'RECONCILIATION_TRANSACTION_MISMATCH', gasPaid: null, transactions: [...hashes] };
    txs.push(tx);
  }
  // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P05, FA-17): native value (a transfer, or FloFi's own fee) leaves no log, so containing its bytes is no proof that it
  // moved: a self-call FloFi cannot decode is never such a batch, whatever kind of workflow it belongs to.
  const native = evmCallsOf(group).some(c => c.value > 0n);
  if (!batchCarriesCalls(group.owner, txs, evmCallsOf(group), native))
    return { status: 'MISMATCH', code: 'RECONCILIATION_CALLS_MISMATCH', gasPaid: null, transactions: [...hashes] };
  const gasPaid: GasPaidFact = { payer: group.owner, amount: gas.toString(), unit: 'wei', source: 'RECEIPT' };
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a batch the wallet split into several transactions (it ignored `atomicRequired`) that did not all
  // succeed executed in part. It is never FAILED (which says nothing irreversible happened): it is unmatched, observed and never resent.
  if (receipts.length > 1 && receipts.some(r => r.status === '0x1') && receipts.some(r => r.status !== '0x1'))
    return { status: 'MISMATCH', code: 'WALLET_BATCH_PARTIALLY_EXECUTED', gasPaid, transactions: [...hashes] };
  if (receipts.some(r => r.status !== '0x1')) return { status: 'REVERTED', code: 'SUBMISSION_REVERTED', gasPaid, transactions: [...hashes] };
  // A self-call to an account without code can succeed without executing any of the decoded native transfers.
  // BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (security review): for every batch with native value, not only a Batch Payment. BUILD-FLOFI-EXECUTION-RELIABILITY-004
  // (P05, FA-12): and for each of them a code nobody could read decides nothing: it waits, never settles.
  // A pinned delegate reads one of the two encodings only, and Simple7702Account accepts any other call without doing anything: a success under the wrong one of
  // them proves nothing. Another wallet's own contract keeps the exact decoded calls as its proof.
  if (native && !t.delegationProven) {
    for (const [index, tx] of txs.entries()) {
      if (tx.to?.toLowerCase() !== group.owner) continue;
      const block = receipts[index]!.blockNumber;
      if (typeof block !== 'string' || !/^0x[0-9a-f]+$/i.test(block)) return { status: 'PENDING' };
      let code = await t.rpc('eth_getCode', [group.owner, block]).catch(() => null);
      // No provider keeps that block's state. Changing the code takes one of the account's numbers: with none used since, what it has now is what it had then.
      if (typeof code !== 'string') {
        const [now, next] = await Promise.all([t.rpc('eth_getCode', [group.owner, 'latest']), t.rpc('eth_getTransactionCount', [group.owner, 'latest'])]).catch(() => [null, null]);
        if (typeof next === 'string' && typeof tx.nonce === 'string' && quantity(next) === quantity(tx.nonce) + 1n) code = now;
      }
      if (code === '0x') return { status: 'MISMATCH', code: 'RECONCILIATION_CALLS_MISMATCH', gasPaid, transactions: [...hashes] };
      if (typeof code !== 'string' || !/^0x(?:[0-9a-f]{2})+$/i.test(code)) return { status: 'PENDING', waitingFor: 'RECONCILIATION_ACCOUNT_STATE_UNAVAILABLE' };
      const reader = READS[String(tx.input).toLowerCase().startsWith(erc4337.EXECUTE_SELECTOR) ? 'execute' : 'executeBatch'];
      if (code.toLowerCase() !== reader && (Object.values(READS) as string[]).includes(code.toLowerCase()))
        return { status: 'MISMATCH', code: 'RECONCILIATION_CALLS_MISMATCH', gasPaid, transactions: [...hashes] };
    }
  }
  const attributed = attributeLegs(group, receipts.flatMap(r => r.logs ?? []));
  if (!attributed.ok) return { status: 'MISMATCH', code: attributed.code, gasPaid, transactions: [...hashes] };
  return { status: 'RECONCILED', steps: attributed.steps, gasPaid, transactions: [...hashes], blockNumber: receipts.at(-1)?.blockNumber ?? null,
    ...platformFeeProof(group, receipts.at(-1)?.transactionHash),
    receipts: receipts.map(r => ({ transactionHash: r.transactionHash.toLowerCase(), blockNumber: String(r.blockNumber ?? ''), blockHash: String(r.blockHash ?? '').toLowerCase(),
      logs: (r.logs ?? []).map(l => ({ address: l.address, topics: [...l.topics], data: l.data })) })) };
}

/** ADR-0009: the operations FloFi's paymaster proxy sponsored for a group (hashes recorded on its grant) and the paymaster pinned for the chain. */
export type SponsoredOperations = { readonly paymaster: string; readonly userOpHashes: readonly string[] };
/**
 * The logs of one operation's execution inside a bundle: after the EntryPoint's previous boundary — its `BeforeExecution` (which ends the
 * validation of every operation of the bundle) or the previous operation's `UserOperationEvent` — and before its own (at index `at`). Only
 * logs the EntryPoint itself emitted count as boundaries (an account or token could emit a look-alike topic).
 */
function operationLogs(logs: readonly Log[], at: number, entryPoint: string = erc4337.ENTRY_POINT_V0_7): readonly Log[] {
  const boundary = (l: Log) => l.address.toLowerCase() === entryPoint
    && (l.topics[0]?.toLowerCase() === erc4337.USER_OPERATION_EVENT_TOPIC || l.topics[0]?.toLowerCase() === erc4337.BEFORE_EXECUTION_TOPIC);
  const previous = logs.slice(0, at).map((l, i) => boundary(l) ? i : -1).filter(i => i >= 0).at(-1) ?? -1;
  return logs.slice(previous + 1, at);
}
/** The index of the EntryPoint's own `UserOperationEvent` of `hash` (another operation of the bundle could emit a look-alike log). */
const eventIndex = (logs: readonly Log[], hash: string, entryPoint: string = erc4337.ENTRY_POINT_V0_7) => logs.findIndex(l => l.address.toLowerCase() === entryPoint
  && l.topics[0]?.toLowerCase() === erc4337.USER_OPERATION_EVENT_TOPIC && l.topics[1]?.toLowerCase() === hash.toLowerCase());
/** A wallet batch sent as a sponsored ERC-4337 operation of the owner's account (see the module comment). */
function reconcileSponsoredBatch(group: EvmGroupCalls, r: EvmReceipt, fromBlock: string | null, sponsored: SponsoredOperations): GroupReconciliation {
  const transactions = [r.transactionHash], logs = r.logs ?? [];
  if (fromBlock !== null && quantity(r.blockNumber) < BigInt(fromBlock)) return { status: 'MISMATCH', code: 'RECONCILIATION_TRANSACTION_BEFORE_PREPARATION', gasPaid: null, transactions };
  const hash = sponsored.userOpHashes.find(h => eventIndex(logs, h) >= 0);
  // No operation this group's grant sponsored is in the bundle: not this preparation's calls (an earlier preparation's grant may hold it).
  if (!hash) return { status: 'MISMATCH', code: 'RECONCILIATION_CALLS_MISMATCH', gasPaid: null, transactions };
  const event = erc4337.userOperationEvent(logs, hash)!;
  if (event.sender.toLowerCase() !== group.owner) return { status: 'MISMATCH', code: 'GAS_PAYER_NOT_OWNER', gasPaid: null, transactions };
  if (event.paymaster.toLowerCase() !== sponsored.paymaster.toLowerCase()) return { status: 'MISMATCH', code: 'GAS_SPONSORSHIP_REFUSED', gasPaid: null, transactions };
  const gasPaid: GasPaidFact = { payer: event.paymaster.toLowerCase(), amount: event.actualGasCost.toString(), unit: 'wei', source: 'USER_OPERATION_EVENT', sponsored: true };
  if (r.status !== '0x1' || !event.success) return { status: 'REVERTED', code: 'USER_OPERATION_REVERTED', gasPaid, transactions, sponsoredOperation: hash.toLowerCase() };
  const own = operationLogs(logs, eventIndex(logs, hash)), attributed = attributeLegs(group, own);
  if (!attributed.ok) return { status: 'MISMATCH', code: attributed.code, gasPaid, transactions, sponsoredOperation: hash.toLowerCase() };
  // BUILD-FLOFI-MAINNET-EXEC-002 review (round 2): the reconciled receipt carries this operation's own logs only — a bundle also holds other
  // senders' operations, and a bridge's delivery must never match another sender's FundsDeposited (`bridge-delivery.ts`).
  return { status: 'RECONCILED', steps: attributed.steps, gasPaid, transactions, blockNumber: r.blockNumber ?? null, sponsoredOperation: hash.toLowerCase(),
    ...platformFeeProof(group, transactions.at(-1)),
    receipts: [{ transactionHash: r.transactionHash.toLowerCase(), blockNumber: String(r.blockNumber ?? ''), blockHash: String(r.blockHash ?? '').toLowerCase(),
      logs: own.map(l => ({ address: l.address, topics: [...l.topics], data: l.data })) }] };
}

/**
 * ADR-0010: a Circle-paid operation's reconciliation facts (from its prepared artifact): its EntryPoint, the pinned paymaster, USDC and the cap.
 * `delegate` (owner requirement: FloFi Wallet's first use): the operation carried the owner's EIP-7702 upgrade, so the account's code at the
 * operation's block must be exactly `0xef0100 ‖ delegate` (the pinned Simple7702Account v0.8).
 */
export type CircleReconciliation = { readonly entryPoint: string; readonly paymaster: string; readonly usdc: string; readonly cap: bigint; readonly delegate?: string };
/** MASTER-002 (P02): the same of an operation that upgraded the owner's address and whose fee the EntryPoint took from that address: no paymaster may have paid. */
export type OwnerPaidUpgrade = { readonly entryPoint: string; readonly paymaster: null; readonly delegate: string };
/**
 * The USDC the owner paid Circle for one operation, from the receipt alone: owner↔paymaster USDC transfers in the bundle's validation phase (before
 * the EntryPoint's `BeforeExecution`) and in the operation's own segment. Returns the fee and the segment's other logs (the step legs).
 */
function circleFeeOf(logs: readonly Log[], own: readonly Log[], owner: string, circle: CircleReconciliation):
  { readonly ok: true; readonly paid: bigint; readonly legs: readonly Log[] } | { readonly ok: false; readonly code: string } {
  const usdc = circle.usdc.toLowerCase(), paymaster = circle.paymaster.toLowerCase();
  const before = logs.findIndex(l => l.address.toLowerCase() === circle.entryPoint && l.topics[0]?.toLowerCase() === erc4337.BEFORE_EXECUTION_TOPIC);
  const direction = (l: Log): 'CHARGE' | 'REFUND' | null => {
    if (l.address.toLowerCase() !== usdc || l.topics[0]?.toLowerCase() !== TRANSFER_TOPIC || l.topics.length !== 3) return null;
    const from = topicAddress(l.topics[1]), to = topicAddress(l.topics[2]);
    return from === owner && to === paymaster ? 'CHARGE' : from === paymaster && to === owner ? 'REFUND' : null;
  };
  let charged = 0n, refunded = 0n;
  for (const l of before >= 0 ? logs.slice(0, before) : []) if (direction(l) === 'CHARGE') charged += quantity(l.data);
  for (const l of own) { const d = direction(l); if (d === 'CHARGE') charged += quantity(l.data); if (d === 'REFUND') refunded += quantity(l.data); }
  if (refunded > charged) return { ok: false, code: 'CIRCLE_FEE_UNRECONCILED' };
  if (charged - refunded > circle.cap) return { ok: false, code: 'CIRCLE_FEE_ABOVE_CAP' };
  return { ok: true, paid: charged - refunded, legs: own.filter(l => direction(l) === null) };
}
/**
 * Final review (P2): whether an upgrade operation's EIP-7702 delegation landed to exactly `delegate`, for an operation whose UserOperationEvent was
 * found under its delegate-bound v0.8 hash (`circleUserOpHash`). The account's code at the operation's own block decides when the node serves that
 * state (anything else there: OTHER). A node without it (non-archive RPCs keep ~128 blocks; a group is often reconciled later) refuses that
 * read, and the group must never wait on it forever. The latest code proves nothing about that block (the owner may have delegated elsewhere
 * since); the event does — EntryPoint v0.8 hashes an EIP-7702 operation with the delegate the account HAD when it validated it (and refuses an
 * account without one), so an event exists under the delegate-bound hash only if the upgrade landed exactly to `delegate`.
 */
async function delegationLanded(t: ChainTransport, owner: string, delegate: string, blockNumber: unknown): Promise<'LANDED' | 'OTHER'> {
  const expected = '0xef0100' + delegate.toLowerCase().slice(2);
  if (typeof blockNumber === 'string' && /^0x[0-9a-fA-F]{1,16}$/.test(blockNumber)) {
    let atBlock: unknown = null;
    try { atBlock = await t.rpc('eth_getCode', [owner, blockNumber]); } catch { /* the node no longer serves that block's state */ }
    if (typeof atBlock === 'string') return atBlock.toLowerCase() === expected ? 'LANDED' : 'OTHER';
  }
  return 'LANDED';
}
/**
 * Reconciles an owner user operation from its bundle transaction's receipt on the chain (`staged`: ADR-0010, a Circle-paid operation's facts; MASTER-002, a
 * first use's, paid by the owner's address itself).
 */
export async function reconcileUserOperation(t: ReconciliationTransport, group: EvmGroupCalls, userOpHash: string, transactionHash: string | null,
  staged: CircleReconciliation | OwnerPaidUpgrade | null = null, observedOnChain = false): Promise<GroupReconciliation> {
  const circle = staged && staged.paymaster !== null ? staged : null;
  if (!transactionHash) return { status: 'PENDING' };
  const params = [transactionHash];
  const r = (observedOnChain ? await t.rpc('eth_getTransactionReceipt', params, { historicalTransaction: true })
    : await t.rpc('eth_getTransactionReceipt', params)) as EvmReceipt | null;
  if (!r) return { status: 'PENDING' };
  if (t.batchPayment && (!sameHash(r.transactionHash, transactionHash) || r.status !== '0x1'))
    return { status: 'MISMATCH', code: 'RECONCILIATION_TRANSACTION_MISMATCH', gasPaid: null, transactions: [transactionHash] };
  const entryPoint = staged?.entryPoint.toLowerCase() ?? erc4337.ENTRY_POINT_V0_7;
  const event = erc4337.userOperationEvent(r.logs ?? [], userOpHash, entryPoint);
  if (!event) return { status: 'MISMATCH', code: 'USER_OPERATION_EVENT_MISSING', gasPaid: null, transactions: [transactionHash] };
  if (event.sender.toLowerCase() !== group.owner) return { status: 'MISMATCH', code: 'GAS_PAYER_NOT_OWNER', gasPaid: null, transactions: [transactionHash] };
  // The paymaster the operation was prepared with, and only it: none for an owner-paid operation, Circle's pinned one for a Circle-paid one.
  if (event.paymaster !== (circle ? circle.paymaster.toLowerCase() : '0x' + '0'.repeat(40)))
    return { status: 'MISMATCH', code: 'GAS_SPONSORSHIP_REFUSED', gasPaid: null, transactions: [transactionHash] };
  // Only the logs of this operation's execution: those before its own UserOperationEvent and after the previous one in the bundle.
  const logs = r.logs ?? [];
  // The EntryPoint's own event only: another operation of the same bundle could emit a look-alike log carrying this public hash.
  const own = operationLogs(logs, eventIndex(logs, userOpHash, entryPoint), entryPoint);
  const fee = circle ? circleFeeOf(logs, own, group.owner.toLowerCase(), circle) : null;
  if (fee && !fee.ok) return { status: 'MISMATCH', code: fee.code, gasPaid: null, transactions: [transactionHash] };
  // Owner requirement: an upgrade landed exactly to the pinned delegate (its EntryPoint validated the operation through it, so anything else is a
  // contradiction FloFi never reconciles). Read at the operation's own block when the node still serves that state.
  if (staged?.delegate) {
    if (await delegationLanded(t, group.owner, staged.delegate, r.blockNumber) === 'OTHER') return { status: 'MISMATCH', code: 'CIRCLE_DELEGATION_NOT_LANDED', gasPaid: null, transactions: [transactionHash] };
  }
  const gasPaid: GasPaidFact = circle && fee?.ok ? { payer: circle.paymaster.toLowerCase(), amount: event.actualGasCost.toString(), unit: 'wei', source: 'USER_OPERATION_EVENT',
    paidInToken: { mechanism: 'CIRCLE_USDC_PAYMASTER', token: circle.usdc.toLowerCase(), symbol: 'USDC', decimals: 6, amount: fee.paid.toString(), payee: circle.paymaster.toLowerCase() } }
    : { payer: group.owner, amount: event.actualGasCost.toString(), unit: 'wei', source: 'USER_OPERATION_EVENT' };
  // A reverted operation still paid its fee (the owner's USDC, for a Circle-paid one): recorded, never dropped.
  if (!event.success) return { status: 'REVERTED', code: 'USER_OPERATION_REVERTED', gasPaid, transactions: [transactionHash] };
  const attributed = attributeLegs(group, fee?.ok ? fee.legs : own);
  if (!attributed.ok) return { status: 'MISMATCH', code: attributed.code, gasPaid, transactions: [transactionHash] };
  // ADR-0010 review (C1): the reconciled receipt carries this operation's own logs only, as the sponsored path's does — a bridge's delivery
  // (`bridge-delivery.ts`) is matched to THIS operation's deposit, never to another sender's FundsDeposited in the same bundle.
  return { status: 'RECONCILED', steps: attributed.steps, gasPaid, transactions: [transactionHash], blockNumber: r.blockNumber ?? null,
    ...platformFeeProof(group, transactionHash),
    receipts: [{ transactionHash: transactionHash.toLowerCase(), blockNumber: String(r.blockNumber ?? ''), blockHash: String(r.blockHash ?? '').toLowerCase(),
      logs: own.map(l => ({ address: l.address, topics: [...l.topics], data: l.data })) }] };
}

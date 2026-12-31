// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P06): a Bitcoin-origin bridge as the FIRST step of a sequential workflow run, in the existing confirm-each-step
 * runtime. The step is the existing `btcx-` coordinator's run (`server/bitcoin-wallet/bridge-service.ts`): the owner reviews and signs FloFi's own deposit
 * PSBT in their proven UniSat wallet (the `bitcoin-transfer` flow), never FloFi. This module only OBSERVES it:
 *
 *   - which run: a `btcx-` run bound to the run's approval handoff (`HandoffStore.bindRuns`, done by the account-scoped Simulate of the approval's
 *     current step), created after the owner loaded the step, whose Review names this handoff and matches the step exactly (destination chain, asset,
 *     amount in sats, slippage, recipient). Once a run is recorded on the step it is pinned: no other run can settle the step (`settleOwnerStep`).
 *     Bitcoin runs belong to a FloFi account, never to a wallet principal: they are never found by listing a wallet's runs.
 *   - its verdict: RECONCILED only with the coordinator's own evidence, a final deposit and a final, order-bound destination credit verified on the
 *     destination chain (`bitcoinOriginAmounts`); the next step is then bound to that verified `destination.amount`, never to `expectedOutput` or
 *     `minimumOutput`. REFUNDED, DIVERGENT and a submitted NOT_EXECUTED end the step as FAILED (the run fails or halts; no later step runs). A
 *     submitted run still settling is UNCERTAIN (observed again, nothing retried). A run that never reached the network leaves the step open, exactly
 *     as an owner-wallet flow that failed before submission does (the owner may quote again within the run's window; otherwise the run expires).
 *
 * Nothing here signs, submits, broadcasts or chooses a wallet. Downstream steps keep their own explicit owner authorization (their own Review and
 * signature), as for every existing bridge → step sequence.
 */
import { BITCOIN_MAINNET, isBitcoinOriginBridgeNode, readBitcoinOriginBridge, type BitcoinOriginBridgeFields } from '@defi-workflow-engine/workflow-contracts';
import type { StrategySpec } from '../engine/strategy-spec';
import { NETWORK_CHAINS } from '../engine/capability-catalog';
import type { HandoffRecord, WalletRef } from '../platform/handoff-store.ts';
import type { StepVerdict } from './observe.ts';
import type { OwnerStepOutcome, RunRecord, RunStepRecord, StepOutcome } from './pg-store.ts';
import { bitcoinOriginAmounts, creditedAmounts } from './received-amounts.ts';
import { STEP_DELIVERED } from '../domain/delivery-credit.ts';

export const BITCOIN_ORIGIN_FLOW = 'bitcoin-transfer';
export const BITCOIN_BRIDGE_RUN = /^btcx-[a-f0-9]{32}$/;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Whether a step's strategy is a Bitcoin-origin bridge (native BTC funded by the owner's own Bitcoin wallet through Relay). */
export function isBitcoinOriginStrategy(strategy: StrategySpec | null | undefined): strategy is Extract<StrategySpec, { action: 'bridge' }> {
  return strategy?.action === 'bridge' && (strategy.sourceNetwork as string) === 'bitcoin';
}
/** The run wallet namespace a Bitcoin-origin step delivers to (the owner's connected wallet that runs the next step). */
export const bitcoinOriginNamespace = (strategy: Extract<StrategySpec, { action: 'bridge' }>): 'eip155' | 'solana' =>
  strategy.destinationNetwork.startsWith('solana') ? 'solana' : 'eip155';

/**
 * What a Bitcoin-origin step's run must match. From the step's own reviewed node when it can be re-composed now (`node`), else from its stored
 * strategy (destination chain, exact BTC amount, output symbol), so an in-flight deposit is always observed from its own stored facts.
 */
export type BitcoinOriginExpectation = { readonly destinationChain: string; readonly amountSats: string | null; readonly slippageBps: number | null;
  readonly output: { readonly kind: 'NATIVE' } | { readonly kind: 'TOKEN'; readonly address: string } | { readonly kind: 'SYMBOL'; readonly symbol: string } | null;
  /** The recipient the delivery must reach: the run's own destination wallet (connected), or the explicit address the step reviewed. */
  readonly recipient: string | null; readonly connected: boolean };

const satsOf = (amount: unknown): string | null => {
  if (typeof amount !== 'string' || !/^(0|[1-9][0-9]{0,7})(\.[0-9]{1,8})?$/.test(amount)) return null;
  const [whole, fraction = ''] = amount.split('.');
  const sats = BigInt(whole!) * 100_000_000n + BigInt(fraction.padEnd(8, '0'));
  return sats > 0n ? sats.toString() : null;
};
export function bitcoinOriginExpectation(run: Pick<RunRecord, 'wallets'>, strategy: Extract<StrategySpec, { action: 'bridge' }>,
  node?: { readonly nodes?: readonly unknown[] } | null): BitcoinOriginExpectation {
  const namespace = bitcoinOriginNamespace(strategy), connected = strategy.recipient === undefined;
  const recipient = connected ? run.wallets[namespace] ?? null : strategy.recipient!;
  let fields: BitcoinOriginBridgeFields | null = null;
  const first = node?.nodes?.length === 1 ? node.nodes[0] : null;
  try { if (first && isBitcoinOriginBridgeNode(first as never)) fields = readBitcoinOriginBridge(first as never); } catch { fields = null; }
  if (fields) return { destinationChain: fields.destinationChain, amountSats: fields.amountSats, slippageBps: fields.slippageBps, output: fields.outputAsset, recipient,
    connected: fields.recipient === 'CONNECTED_DESTINATION_WALLET' || fields.recipient === 'CONNECTED_OWNER' || connected };
  const symbol = typeof strategy.outputAsset === 'string' ? strategy.outputAsset : null;
  return { destinationChain: NETWORK_CHAINS[strategy.destinationNetwork as keyof typeof NETWORK_CHAINS] ?? '', amountSats: satsOf(strategy.amount),
    slippageBps: strategy.slippageBps ?? null, output: symbol ? { kind: 'SYMBOL', symbol } : null, recipient, connected };
}

/** Whether a btcx record is a run of exactly this step (its Review), bound to this run's handoff and created after the owner loaded the step. */
export function matchesBitcoinOriginStep(record: unknown, input: { readonly id: string; readonly handoffId: string; readonly since: number;
  readonly expected: BitcoinOriginExpectation }): boolean {
  const r = object(record), review = object(r?.review), destination = object(review?.destination), output = object(review?.output);
  if (!r || !review || !destination || !output || r.format !== 'flofi.bitcoin-bridge-run.v1' || r.id !== input.id || review.handoffId !== input.handoffId
      || review.network !== BITCOIN_MAINNET || typeof r.createdAt !== 'string' || !(Date.parse(r.createdAt) >= input.since)) return false;
  const e = input.expected, evm = e.destinationChain.startsWith('eip155:');
  const same = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && (evm ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (destination.chainId !== e.destinationChain || !e.recipient || !same(review.recipient, e.recipient)) return false;
  if (e.amountSats !== null && review.amountSats !== e.amountSats) return false;
  if (e.slippageBps !== null && review.slippageBps !== e.slippageBps) return false;
  if (!e.output) return false;
  if (e.output.kind === 'NATIVE') return output.kind === 'NATIVE';
  if (e.output.kind === 'TOKEN') return output.kind === 'TOKEN' && same(output.address, e.output.address);
  return typeof output.symbol === 'string' && output.symbol.toUpperCase() === e.output.symbol.toUpperCase();
}

/**
 * The reads a Bitcoin-origin step is observed with: the run ids bound to the run's approval handoff (read as the run's own claimant), and one
 * bound btcx run's durable record (on the web tier, through the signed-in account's `bitcoin-transfer` flow; on the worker, its own read-only
 * service). Absent where the deployment cannot observe Bitcoin-origin steps (the step then waits: UNAVAILABLE, never guessed).
 */
export type BitcoinOriginReader = {
  readonly boundRuns: (run: RunRecord) => Promise<readonly string[] | null>;
  readonly record: (runId: string) => Promise<Result<unknown>>;
};
/** The reader over the run's approval handoff (`forRunOwner`: a SEQUENTIAL approval's record for its claimant, in any status). */
export function bitcoinOriginReader(handoffs: { readonly forRunOwner: (handoffId: string, wallet: WalletRef) => Promise<HandoffRecord | null> },
  record: BitcoinOriginReader['record']): BitcoinOriginReader {
  return { boundRuns: async run => (await handoffs.forRunOwner(run.handoffId, run.owner))?.runIds.filter(id => BITCOIN_BRIDGE_RUN.test(id)) ?? null, record };
}

type Transaction = StepOutcome['transactions'][number];
type Seen = { readonly id: string; readonly createdAt: number; readonly record: Record<string, unknown>; readonly verdict: string; readonly submitted: boolean;
  readonly status: string; readonly error: string | null };
const BITCOIN_TXID = /^[0-9a-f]{64}$/;
const settlementHash = (chain: unknown, hash: unknown): Transaction | null => typeof chain === 'string' && typeof hash === 'string'
  && (/^eip155:[1-9][0-9]*$/.test(chain) && /^0x[0-9a-f]{64}$/.test(hash) || /^solana:[1-9A-HJ-NP-Za-km-z]+$/.test(chain) && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(hash))
  ? { chain, hash } : null;

/** One Bitcoin-origin step's verdict, in the shape every owner-signed step is settled with (`runner.ts`). */
export async function observeBitcoinOriginStep(reader: BitcoinOriginReader | null | undefined, input: { readonly run: RunRecord; readonly step: RunStepRecord;
  readonly expected: BitcoinOriginExpectation; readonly now: Date }): Promise<StepVerdict> {
  if (!reader) return { verdict: 'UNAVAILABLE', code: 'BITCOIN_ORIGIN_OBSERVATION_UNAVAILABLE' };
  const { run, step, expected } = input;
  if (!step.claimedAt) return { verdict: 'OPEN', lastError: null, runs: 0 };
  // A run already recorded on the step is the only one that can settle it.
  const pinned = step.outcome?.kind === 'OWNER_RUN' && step.outcome.flow === BITCOIN_ORIGIN_FLOW && BITCOIN_BRIDGE_RUN.test(step.outcome.executionId)
    ? step.outcome.executionId : null;
  let candidates: readonly string[];
  if (pinned) candidates = [pinned];
  else {
    const bound = await reader.boundRuns(run);
    if (bound === null) return { verdict: 'UNAVAILABLE', code: 'WORKFLOW_RUN_OBSERVATION_UNAVAILABLE' };
    candidates = [...new Set(bound)].filter(id => BITCOIN_BRIDGE_RUN.test(id)).slice(0, 16);
  }
  const since = step.claimedAt.getTime() - 1_000, seen: Seen[] = [];
  for (const id of candidates) {
    const read = await reader.record(id);
    if (!read.ok) return { verdict: 'UNAVAILABLE', code: CODE.test(read.code) ? read.code : 'WORKFLOW_RUN_OBSERVATION_UNAVAILABLE' };
    if (!matchesBitcoinOriginStep(read.value, { id, handoffId: run.handoffId, since, expected })) continue;
    const record = object(read.value)!;
    seen.push({ id, createdAt: Date.parse(String(record.createdAt)), record, verdict: String(record.verdict), submitted: typeof record.submittedAt === 'string',
      status: typeof record.status === 'string' ? record.status : 'UNKNOWN', error: typeof record.error === 'string' && CODE.test(record.error) ? record.error : null });
  }
  if (pinned && !seen.length) return { verdict: 'UNAVAILABLE', code: 'WORKFLOW_RUN_OBSERVATION_UNAVAILABLE' };
  seen.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));

  const outcomeOf = (s: Seen, settled: boolean): OwnerStepOutcome => {
    const r = s.record, source = object(r.source), destination = object(r.destination), refund = object(r.refund), evidence = object(r.evidence);
    const bundle = object(evidence?.bundle);
    const transactions: Transaction[] = [];
    if (typeof source?.txid === 'string' && BITCOIN_TXID.test(source.txid)) transactions.push({ chain: BITCOIN_MAINNET, hash: source.txid });
    const delivery = s.verdict === 'RECONCILED' ? settlementHash(destination?.chainId, destination?.transactionHash) : null;
    if (delivery) transactions.push(delivery);
    if (s.verdict === 'REFUNDED' && typeof refund?.txid === 'string' && BITCOIN_TXID.test(refund.txid) && refund.txid !== source?.txid)
      transactions.push({ chain: BITCOIN_MAINNET, hash: refund.txid });
    const amounts = settled ? bitcoinOriginAmounts(r) : { spent: [], received: [] };
    // A delivery to anyone but the run's own destination wallet is never the owner's to spend in a later step.
    const wallet = run.wallets[expected.destinationChain.startsWith('solana:') ? 'solana' : 'eip155'];
    const own = typeof amounts.recipient === 'string' && typeof wallet === 'string'
      && (expected.destinationChain.startsWith('eip155:') ? amounts.recipient.toLowerCase() === wallet.toLowerCase() : amounts.recipient === wallet);
    return { kind: 'OWNER_RUN', executionId: s.id, flow: BITCOIN_ORIGIN_FLOW, status: s.status, provenance: typeof r.provenance === 'string' ? r.provenance : 'UNKNOWN',
      transactions, evidence: evidence && typeof evidence.bundleHash === 'string' && bundle
        ? { environment: String(bundle.environment), outcome: String(bundle.outcome), bundleHash: evidence.bundleHash } : null,
      spent: amounts.spent, received: own ? amounts.received : [], observedAt: input.now.toISOString() };
  };
  const pendingOutcome = (s: Seen): OwnerStepOutcome => ({ kind: 'OWNER_RUN', executionId: s.id, flow: BITCOIN_ORIGIN_FLOW, status: s.status,
    transactions: [], evidence: null, spent: [], received: [], observedAt: input.now.toISOString() });

  // RECONCILED: the coordinator's own reconciliation with evidence, and a delivery `bitcoinOriginAmounts` proves (final, order bound, reviewed).
  const reconciled = seen.filter(s => s.verdict === 'RECONCILED' && bitcoinOriginAmounts(s.record).received.length > 0);
  if (reconciled.length) return { verdict: 'RECONCILED', outcomes: reconciled.map(s => outcomeOf(s, true)) };
  // A verdict without the proof it needs is never a completed step (and never released to the next one).
  const unproven = seen.find(s => s.verdict === 'RECONCILED');
  if (unproven) return { verdict: 'UNCERTAIN', outcome: pendingOutcome(unproven), code: 'STEP_RECONCILIATION_EVIDENCE_UNAVAILABLE' };
  // The deposit reached (or may have reached) the network and nothing is final: observed again, never retried.
  const pending = seen.find(s => s.verdict === 'PENDING' && s.submitted);
  const credited = pending && creditedAmounts(pending.record), wallet = run.wallets[expected.destinationChain.startsWith('solana:') ? 'solana' : 'eip155'];
  if (pending && credited && typeof wallet === 'string' && (expected.destinationChain.startsWith('eip155:') ? credited.recipient?.toLowerCase() === wallet.toLowerCase() : credited.recipient === wallet))
    return { verdict: 'UNCERTAIN', outcome: { ...pendingOutcome(pending), credit: credited.credit }, code: STEP_DELIVERED };
  if (pending) return { verdict: 'UNCERTAIN', outcome: pendingOutcome(pending), code: pending.error ?? 'STEP_OUTCOME_PENDING' };
  const refunded = seen.find(s => s.verdict === 'REFUNDED');
  if (refunded) return { verdict: 'FAILED', outcome: outcomeOf(refunded, false), code: 'BRIDGE_REFUNDED' };
  const divergent = seen.find(s => s.verdict === 'DIVERGENT');
  if (divergent) return { verdict: 'FAILED', outcome: outcomeOf(divergent, false), code: divergent.error ?? 'BITCOIN_BRIDGE_DIVERGENT' };
  const failed = seen.find(s => s.verdict === 'NOT_EXECUTED' && s.submitted);
  if (failed) return { verdict: 'FAILED', outcome: outcomeOf(failed, false), code: failed.error ?? 'BITCOIN_BRIDGE_NOT_EXECUTED' };
  // Nothing reached the network. A deposit handed to the wallet for signature may still be signed: it counts as a recorded run (the step is never
  // expired under it); a quote that was only reviewed, or ended unsigned, does not.
  const handedToWallet = seen.filter(s => s.verdict === 'PENDING' && s.status === 'AWAITING_SIGNATURE').length;
  const last = seen.at(-1);
  return { verdict: 'OPEN', lastError: last?.error ?? null, runs: handedToWallet };
}

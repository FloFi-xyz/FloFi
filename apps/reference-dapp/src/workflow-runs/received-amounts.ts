// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: canonical spent/received amounts from an owner-signed flow's durable record.
 *
 * Confirm-mode workflow bindings resolve min(cap, received) from these facts — the same rule delegated runs already apply.
 * Only amounts proven on the flow's own reconciled record are returned (never quotes or estimates). Native ETH uses its own
 * native asset key; native SOL follows the existing Jupiter/Orca wrapped-mint identity convention for amount bindings.
 */
import { assetKey } from '../delegation/steps.ts';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { evmNativeNetwork } from '@defi-workflow-engine/workflow-contracts';
import { consumption, type WorkflowBinding } from '../engine/workflow-bindings';
import { creditAllows, creditedRecord, creditOf, exactSpend, STEP_DELIVERED, type StepCredit } from '../domain/delivery-credit.ts';
import type { BoundResolution, RunStepRecord, StepOutcome } from './pg-store.ts';

/** BUILD-FLOFI-MAYAN-INTEGRATION-001: `MAYAN_CCTP_V2_V1` proves a Mayan delivery (the Base redemption of the run's own CCTP message) as Relay's proof does. */
/** BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: `MAYAN_SWIFT_V2_V1` proves a Mayan Swift delivery (the pinned Swift contract fulfilled the run's own order hash). */
/** BUILD-NORA-002: `LAYERZERO_OFT_V2_V1` proves a LayerZero OFT delivery (the destination OFT received the run's own message GUID, exactly the reviewed amount). */
export type DeliveryOrderProof = 'RELAY_EVM_TOKEN_V1' | 'MAYAN_CCTP_V2_V1' | 'MAYAN_SWIFT_V2_V1' | 'LAYERZERO_OFT_V2_V1';
export const isDeliveryOrderProof = (value: unknown): value is DeliveryOrderProof => value === 'RELAY_EVM_TOKEN_V1' || value === 'MAYAN_CCTP_V2_V1' || value === 'MAYAN_SWIFT_V2_V1'
  || value === 'LAYERZERO_OFT_V2_V1';
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: `RELAY_BITCOIN_ORIGIN_V1` proves a Bitcoin-origin (`btcx-`) delivery: the coordinator reconciled the run
 * (verdict RECONCILED, evidence recorded) only after the BTC deposit reached final depth AND the destination credit was verified on the destination
 * chain as final, bound to the Relay order, to the reviewed recipient and asset, at least the reviewed minimum. It is the ONLY proof a
 * `bitcoin-transfer` step's delivery is accepted with (`proofRequired`): a btcx record read by any other shape can never fund a later step.
 */
export const BITCOIN_ORIGIN_DELIVERY_PROOF = 'RELAY_BITCOIN_ORIGIN_V1';
export type BitcoinOriginDeliveryProof = typeof BITCOIN_ORIGIN_DELIVERY_PROOF;
const BITCOIN_FLOW = 'bitcoin-transfer';
/** The proof a universal route's delivery must carry: Relay's, Mayan FAST_MCTP's CCTP message, or Mayan Swift's order hash. */
export const deliveryProofOf = (route: { provider?: unknown; order?: unknown }): DeliveryOrderProof => route.provider === 'layerzero' ? 'LAYERZERO_OFT_V2_V1'
  : route.provider !== 'mayan' ? 'RELAY_EVM_TOKEN_V1'
  : isObject(route.order) && route.order.kind === 'MAYAN_SWIFT_V2' ? 'MAYAN_SWIFT_V2_V1' : 'MAYAN_CCTP_V2_V1';
export type FlowAmount = { readonly asset: string; readonly amount: string; readonly orderProof?: DeliveryOrderProof | BitcoinOriginDeliveryProof };

/** Whether a step of `flow` funds a binding of `asset` only with a delivery proof. Every delivery of a Bitcoin-origin step needs its own proof. */
export function proofRequired(flow: string | null, asset: string): boolean {
  return flow === BITCOIN_FLOW || flow === 'crosschain-universal' && /^eip155:[0-9]+\/erc20:/.test(asset);
}
/** The proof a delivery fact of `flow` must carry: a Bitcoin-origin step's own, else a universal route's (Relay or Mayan). */
const proofAccepted = (flow: string | null, proof: unknown): boolean => flow === BITCOIN_FLOW ? proof === BITCOIN_ORIGIN_DELIVERY_PROOF : isDeliveryOrderProof(proof);
export function amountsAvailable(outcome: { readonly flow: string | null; readonly received: readonly FlowAmount[] } | null | undefined, asset: string): readonly FlowAmount[] {
  if (!outcome) return [];
  const required = proofRequired(outcome.flow, asset);
  return outcome.received.filter(fact => fact.asset === asset && (!required || proofAccepted(outcome.flow, fact.orderProof)));
}

/**
 * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: what a step delivered, for the steps after it: its reconciled outcome, or the verified delivery of a bridge that is not reconciled yet. Null when nothing
 * of it may be counted on. How much a later step may take of it, and when, is `earlierStepsAllow`.
 */
export function fundingOutcome(step: Pick<RunStepRecord, 'state' | 'outcome'> | undefined): StepOutcome | null {
  if (step?.state !== 'UNCERTAIN') return step?.outcome ?? null;
  const credit = creditOf(step.outcome?.credit);
  return step.outcome && credit && credit.level !== 'LOST' ? { ...step.outcome, received: (step.outcome.credit as StepCredit).received as readonly FlowAmount[] } : step.outcome;
}
/** What a step takes of each earlier step's delivery: the exact amount (`exactSpend`), or null where it is not exact. A producer that is not named is one the step takes nothing of. */
export type Taken = ReadonlyMap<number, string | null>;
export function takenBy(action: string | undefined, bound: BoundResolution | null): Taken {
  const all = bound ? [bound, ...bound.additional ?? []] : [], taken = new Map<number, string | null>();
  for (const { amountFrom, asset, used } of all) taken.set(amountFrom, all.length > 1 || !action ? null
    : exactSpend({ action, chain: asset.chainId, address: EVM_NATIVE.test(asset.address) ? null : asset.address, amount: used }, evmNativeNetwork(asset.chainId)?.wrapped ?? null));
  return taken;
}
const EVM_NATIVE = /^0xe{40}$/i;
/**
 * Whether step `k` may be asked of its owner while an earlier bridge is not reconciled yet: every step before it is reconciled, or delivered enough for what step `k` takes. `WAIT`: a bridge
 * is still on its way there. `NO`: a step before it never ran, or failed.
 */
export function earlierStepsAllow(steps: readonly RunStepRecord[], k: number, taken: Taken, now: Date): 'YES' | 'WAIT' | 'NO' {
  const open = steps.filter(step => step.stepIndex < k && step.state !== 'RECONCILED');
  if (open.some(step => step.state !== 'UNCERTAIN')) return 'NO';
  // What the wallet holds beside a delivery is known only until something is taken of it: a later step that takes of the same one never counts as exact.
  const takenBefore = (producer: number) => steps.some(step => step.stepIndex < k && step.bound && [step.bound, ...step.bound.additional ?? []].some(b => b.amountFrom === producer));
  return open.every(step => step.code === STEP_DELIVERED && creditAllows(creditOf(step.outcome?.credit), takenBefore(step.stepIndex) ? null : taken.get(step.stepIndex) ?? null, now)) ? 'YES' : 'WAIT';
}
/** The same for a step that is not resolved yet: whether what its bindings would take now allows it. */
export function stepMayStart(composed: { readonly bindings: readonly WorkflowBinding[]; readonly steps: readonly { readonly strategy: { readonly action: string } }[] }, k: number, steps: readonly RunStepRecord[], now: Date): boolean {
  const resolutions: BoundResolution[] = [];
  for (const binding of composed.bindings.filter(b => b.step === k)) {
    const amount = resolveBoundAmount(steps, k, binding);
    if (!amount.ok) return false;
    resolutions.push({ amountFrom: binding.amountFrom, asset: binding.asset, cap: binding.cap, received: amount.received.toString(), used: amount.used.toString() });
  }
  const bound = resolutions[0] ? { ...resolutions[0], ...resolutions.length > 1 ? { additional: resolutions.slice(1) } : {} } : null;
  return earlierStepsAllow(steps, k, takenBy(composed.steps[k]?.strategy.action, bound), now) === 'YES';
}
/** The refusal of a wallet request while an earlier bridge does not allow it (any more): a wait, never a stop. */
export const DELIVERY_SETTLING = 'WORKFLOW_DELIVERY_SETTLING';
/** A step before `k` that failed after the run went past it: nothing after it is asked for, and the run stops. */
export const failedBefore = (steps: readonly RunStepRecord[], k: number): RunStepRecord | null => steps.find(s => s.stepIndex < k && s.state === 'FAILED') ?? null;
export const EARLIER_STEP_FAILED = 'WORKFLOW_EARLIER_STEP_FAILED';
export const deliverySettlingRefusal = (steps: readonly RunStepRecord[], step: Pick<RunStepRecord, 'stepIndex' | 'bound' | 'strategy'>, now: Date): string | null => failedBefore(steps, step.stepIndex) ? EARLIER_STEP_FAILED
  : steps.some(s => s.stepIndex < step.stepIndex && s.state === 'UNCERTAIN') && earlierStepsAllow(steps, step.stepIndex, takenBy(step.strategy?.action, step.bound), now) !== 'YES' ? DELIVERY_SETTLING : null;

/**
 * How much of a reconciled producer's delivery a bound step `k` takes: only the producer's reconciled RECEIVED facts that carry the proof their flow
 * requires (`amountsAvailable`: a Bitcoin-origin delivery only with its own verified, final, order-bound credit), less what earlier consumers of the
 * same delivery reserved or proved they spent, by the binding's consumption rule (`consumption`). Never a quote, an expected or a minimum output.
 */
export function resolveBoundAmount(steps: readonly RunStepRecord[], k: number, binding: Pick<WorkflowBinding, 'amountFrom' | 'asset' | 'cap' | 'exact' | 'consume' | 'bps'>):
  { readonly ok: true; readonly received: bigint; readonly used: bigint } | { readonly ok: false; readonly code: string } {
  const producer = steps[binding.amountFrom], outcome = fundingOutcome(producer);
  // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge that delivered and is not reconciled yet counts too; whether step `k` may take it now is decided on what it takes (`earlierStepsAllow`).
  if (!producer || !outcome || producer.state !== 'RECONCILED' && !(producer.state === 'UNCERTAIN' && outcome.received.length)) return { ok: false, code: 'WORKFLOW_BINDING_PRODUCER_NOT_RECONCILED' };
  const key = assetKey({ chain: binding.asset.chainId, address: binding.asset.address });
  const received = amountsAvailable(outcome, key).reduce((sum, r) => sum + BigInt(r.amount), 0n);
  // One reconciled delivery is a finite funding budget across all its consumers. Reserve an earlier consumer's approved maximum
  // unless its reconciled record proves it spent less; missing spend evidence must never unlock the owner's unrelated balance.
  const consumed = steps.filter(previous => previous.stepIndex < k && previous.bound).reduce((sum, previous) => {
    const prior = [previous.bound!, ...previous.bound!.additional ?? []].filter(resolution => resolution.amountFrom === binding.amountFrom &&
      assetKey({ chain: resolution.asset.chainId, address: resolution.asset.address }) === key);
    if (!prior.length) return sum;
    const reserved = prior.reduce((total, resolution) => total + BigInt(resolution.used), 0n);
    const facts = previous.outcome?.spent.filter(fact => fact.asset === key) ?? [];
    const spent = facts.reduce((total, fact) => total + BigInt(fact.amount), 0n);
    return sum + (facts.length && spent < reserved ? spent : reserved);
  }, 0n);
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a Batch Payment leg pays exactly its amount, never less (a new Review is needed instead).
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: the binding's consumption mode (all, a share or a fixed amount of THIS delivery) is applied here.
  const taken = consumption(binding, received, received > consumed ? received - consumed : 0n);
  return taken.ok ? { ok: true, received, used: taken.amount } : { ok: false, code: taken.code };
}

export function missingDeliveryProof(binding: Pick<BoundResolution, 'amountFrom' | 'asset'>, steps: readonly RunStepRecord[]): boolean {
  const producer = steps[binding.amountFrom], outcome = fundingOutcome(producer);
  const asset = assetKey({ chain: binding.asset.chainId, address: binding.asset.address });
  const flow = outcome?.flow ?? producer?.flow ?? null;
  return proofRequired(flow, asset) && !outcome?.received.some(fact => fact.asset === asset && proofAccepted(flow, fact.orderProof));
}

export function boundDeliveryRefusal(bound: BoundResolution | null, steps: readonly RunStepRecord[]): string | null {
  // An amount resolved from a delivery that was still settling holds only while the step before it still proves at least that much.
  const less = ({ amountFrom, asset, received }: Pick<BoundResolution, 'amountFrom' | 'asset' | 'received'>) => steps[amountFrom]?.outcome?.kind === 'OWNER_RUN' && amountsAvailable(fundingOutcome(steps[amountFrom]),
    assetKey({ chain: asset.chainId, address: asset.address })).reduce((sum, fact) => sum + BigInt(fact.amount), 0n) < BigInt(received);
  return bound && [bound, ...bound.additional ?? []].some(binding => missingDeliveryProof(binding, steps) || less(binding))
    ? 'WORKFLOW_BINDING_NOTHING_RECEIVED' : null;
}

/** What a bridge record that is not reconciled yet delivered, by the same reading as when it is; null when nothing of it may be counted on. */
export function creditedAmounts(record: unknown): (OwnerAmounts & { readonly credit: StepCredit }) | null {
  const credited = creditedRecord(record);
  if (!credited) return null;
  const amounts = credited.record.format === 'flofi.bitcoin-bridge-run.v1' ? bitcoinOriginAmounts(credited.record, true) : amountsFromOwnerRecord(credited.record);
  return amounts.received.length ? { ...amounts, credit: { ...credited.credit, received: amounts.received } } : null;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const units = (v: unknown): string | null => typeof v === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(v) ? v : null;
const tokenAddress = (token: Record<string, unknown>): string | null =>
  typeof token.address === 'string' && token.address.length > 0 ? token.address : token.kind === 'NATIVE' && typeof token.chainId === 'string'
    ? token.chainId.startsWith('eip155:') ? '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' : token.chainId.startsWith('solana:') ? SOLANA_MAINNET_TOKENS.SOL.mint : null : null;

/**
 * Public spent/received facts of one owner-signed flow run, read from its durable `status` record.
 * Empty when the record has not reconciled a delivery the binding engine can identity-match.
 */
const listAmounts = (v: unknown): FlowAmount[] | null => Array.isArray(v) && v.every(x => isObject(x) && typeof x.asset === 'string' && units(x.amount))
  ? v.map(x => ({ asset: String((x as FlowAmount).asset), amount: String((x as FlowAmount).amount) })) : null;

/** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: a bridge delivery also names its recipient (and the destination chain) so a run can verify it is its own wallet. */
export type OwnerAmounts = { readonly spent: readonly FlowAmount[]; readonly received: readonly FlowAmount[]; readonly recipient?: string; readonly recipientChain?: string | null };
export function amountsFromOwnerRecord(record: unknown): OwnerAmounts {
  if (!isObject(record)) return { spent: [], received: [] };
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin run is read ONLY by its own verdict-gated branch. Its `destination.amount` must never
  // reach the generic shapes below (the Router branch would count it without a verdict, finality or order binding).
  if (record.format === 'flofi.bitcoin-bridge-run.v1' || (typeof record.id === 'string' && /^btcx-/.test(record.id))) return bitcoinOriginAmounts(record);
  // A certified adapter selected for a Universal step must prove its own safe fill.
  if (record.format === 'flofi.router-run.v1') {
    const d = record.destination, review = record.review;
    if (record.verdict !== 'RECONCILED' || !isObject(record.source) || record.source.safe !== true ||
        !isObject(d) || d.safe !== true || !isObject(review) || !isObject(review.intent) ||
        typeof review.intent.destinationChain !== 'string' || typeof review.intent.outputToken !== 'string' ||
        typeof review.recipient !== 'string' || typeof d.recipient !== 'string' || typeof d.outputToken !== 'string' ||
        d.recipient.toLowerCase() !== review.recipient.toLowerCase() || d.outputToken.toLowerCase() !== review.intent.outputToken.toLowerCase() ||
        !units(d.transferAmount)) return { spent: [], received: [] };
    const chain = review.intent.destinationChain;
    return { spent: [], received: [{ asset: assetKey({ chain, address: d.outputToken }), amount: units(d.transferAmount)! }],
      recipient: d.recipient, recipientChain: chain };
  }
  // Explicit binding facts (flow projectors / test harness): preferred when present.
  const explicitReceived = listAmounts(record.receivedAmounts), explicitSpent = listAmounts(record.spentAmounts);
  if (explicitReceived || explicitSpent) return { spent: explicitSpent ?? [], received: explicitReceived ?? [] };
  // These are the actual owner-wallet service contracts, rather than provider quote estimates.
  if (record.verdict === 'RECONCILED' && isObject(record.review) && Array.isArray(record.observations)) {
    const review = record.review, observed = record.observations.at(-1);
    if (isObject(observed) && observed.verdict === 'RECONCILED') {
      if (typeof review.chain === 'string' && isObject(review.output) && typeof review.output.mint === 'string' && units(observed.outputReceived)) {
        const received = [{ asset: assetKey({ chain: review.chain, address: review.output.mint }), amount: units(observed.outputReceived)! }];
        const spent = isObject(review.input) && typeof review.input.mint === 'string' && units(observed.inputSpent)
          ? [{ asset: assetKey({ chain: review.chain, address: review.input.mint }), amount: units(observed.inputSpent)! }] : [];
        return { spent, received };
      }
      if ((review.borrow || review.withdraw) && typeof review.chain === 'string' && typeof review.asset === 'string' && units(observed.walletDelta))
        return { spent: [], received: [{ asset: assetKey({ chain: review.chain, address: review.asset }), amount: units(observed.walletDelta)! }] };
    }
  }
  if (isObject(record.quote) && isObject(record.outcome)) {
    const quote = record.quote, outcome = record.outcome;
    const chain = typeof quote.chainId === 'number' && Number.isSafeInteger(quote.chainId) ? `eip155:${quote.chainId}`
      : typeof quote.chainId === 'string' ? quote.chainId.startsWith('eip155:') ? quote.chainId : /^[0-9]+$/.test(quote.chainId) ? `eip155:${quote.chainId}` : null : null;
    const token = (value: unknown) => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : null;
    const output = token(quote.outputToken), input = token(quote.inputToken), received = units(outcome.outputReceived), spent = units(outcome.inputSpent);
    if (chain && output && received) return {
      received: [{ asset: assetKey({ chain, address: output }), amount: received }],
      spent: input && spent ? [{ asset: assetKey({ chain, address: input }), amount: spent }] : [] };
  }
  // Universal bridge: destination delivery amount + route token identities. BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: only a delivery the flow
  // reconciled counts (a DIVERGENT, FAILED or REFUNDED record delivered nothing a later step may spend), and the delivery's recipient is
  // reported so the run can refuse a delivery to anyone but its own wallet of the destination network.
  // A universal-router record always carries its verdict: anything but RECONCILED (pending, divergent, failed, refunded) delivered nothing a
  // step may count, and must not fall through to an older record shape below that would read its destination amount without a verdict.
  if (typeof record.received === 'string' && isObject(record.review) && isObject(record.review.route) && record.verdict !== 'RECONCILED') return { spent: [], received: [] };
  // BUILD-FLOFI-MAINNET-BRIDGE-RECONCILIATION-003 (flofi-workflow review): a universal record is recognised by its own format too, so one
  // whose delivered amount is not proven (`received: null`) never falls through to the Router shape below, which would count its
  // destination amount without a verdict or an order proof.
  if (record.format === 'flofi.universal-bridge-run.v1' && (record.verdict !== 'RECONCILED' || !units(record.received))) return { spent: [], received: [] };
  if (typeof record.received === 'string' && units(record.received) && isObject(record.review) && isObject(record.review.route)) {
    const route = record.review.route, out = isObject(route.outputToken) ? route.outputToken : null, inn = isObject(route.inputToken) ? route.inputToken : null;
    const received: FlowAmount[] = [];
    const spent: FlowAmount[] = [];
    if (out && typeof route.destinationChain === 'string') {
      const address = tokenAddress(out);
      // BUILD-NORA-002: a LayerZero delivery, like Mayan's, counts only with its own proof (on every destination, Solana included).
      const mayan = route.provider === 'mayan' || route.provider === 'layerzero', evm = route.destinationChain.startsWith('eip155:');
      const matches = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && (evm ? a.toLowerCase() === b.toLowerCase() : a === b);
      const orderVerified = !mayan && (!evm || out.kind === 'NATIVE') ||
        isObject(record.destination) && isDeliveryOrderProof(record.destination.orderProof) &&
          record.destination.orderProof === deliveryProofOf(route) && (record.destination.orderProof !== 'RELAY_EVM_TOKEN_V1') === mayan && record.destination.final === true &&
          record.destination.orderBound === true && record.destination.amount === record.received &&
          record.destination.chainId === route.destinationChain && out.chainId === route.destinationChain &&
          matches(record.destination.token, out.kind === 'NATIVE' ? 'native' : address) &&
          typeof record.review.recipient === 'string' && (evm ? /^0x[0-9a-f]{40}$/i : /^[1-9A-HJ-NP-Za-km-z]{32,44}$/).test(record.review.recipient) &&
          matches(record.destination.recipient, record.review.recipient);
      if (address && orderVerified) {
        const asset = assetKey({ chain: route.destinationChain, address });
        received.push({ asset, amount: record.received, ...(proofRequired('crosschain-universal', asset) && isObject(record.destination) && isDeliveryOrderProof(record.destination.orderProof)
          ? { orderProof: record.destination.orderProof } : {}) });
      }
    }
    if (inn && typeof route.sourceChain === 'string' && typeof route.inputAmount === 'string' && units(route.inputAmount)) {
      const address = tokenAddress(inn);
      if (address) spent.push({ asset: assetKey({ chain: route.sourceChain, address }), amount: route.inputAmount });
    }
    const recipient = typeof record.review.recipient === 'string' ? record.review.recipient : null;
    return { spent, received, ...recipient ? { recipient, recipientChain: typeof route.destinationChain === 'string' ? route.destinationChain : null } : {} };
  }
  // Jupiter / Solana swap: evidence carries the reconciled output.
  if (isObject(record.evidence)) {
    const ev = record.evidence, outAmt = units(ev.received) ?? units(ev.outputReceived);
    if (outAmt && isObject(record.review) && isObject(record.review.output) && typeof record.review.chain === 'string') {
      const address = tokenAddress(record.review.output);
      if (address) {
        const received = [{ asset: assetKey({ chain: record.review.chain, address }), amount: outAmt }];
        const spent: FlowAmount[] = [];
        const inAmt = units(ev.spent) ?? units(ev.inputSpent) ?? (isObject(record.review.input) ? units(record.review.input.amount) : null);
        if (inAmt && isObject(record.review.input)) {
          const inAddr = tokenAddress(record.review.input);
          if (inAddr) spent.push({ asset: assetKey({ chain: record.review.chain, address: inAddr }), amount: inAmt });
        }
        return { spent, received };
      }
    }
  }
  // Public EVM swap (Base Sepolia / catalog): quote + reconciled observation on the run.
  if (isObject(record.quote) && isObject(record.observation)) {
    const q = record.quote, o = record.observation, outAmt = units(o.outputReceived) ?? units(o.output);
    const chain = typeof q.chainId === 'string' ? q.chainId : typeof q.chain === 'string' ? q.chain : null;
    const outAddr = typeof q.outputToken === 'string' ? q.outputToken : isObject(q.output) ? tokenAddress(q.output) : null;
    if (chain && outAddr && outAmt) {
      const received = [{ asset: assetKey({ chain, address: outAddr }), amount: outAmt }];
      const spent: FlowAmount[] = [];
      const inAmt = units(o.inputSpent) ?? units(q.amountIn);
      const inAddr = typeof q.inputToken === 'string' ? q.inputToken : isObject(q.input) ? tokenAddress(q.input) : null;
      if (inAmt && inAddr) spent.push({ asset: assetKey({ chain, address: inAddr }), amount: inAmt });
      return { spent, received };
    }
  }
  // Cross-chain Router (certified pairs): destination transfer amount.
  if (isObject(record.destination) && units(record.destination.transferAmount ?? record.destination.amount) && isObject(record.review)) {
    const dest = record.destination, route = isObject(record.review.route) ? record.review.route : isObject(record.review.quote) ? record.review.quote : null;
    const amount = units(dest.transferAmount ?? dest.amount)!;
    const intent = isObject(record.review.intent) ? record.review.intent : null;
    const chain = intent && typeof intent.destinationChain === 'string' ? intent.destinationChain : typeof dest.chainId === 'string' ? dest.chainId : typeof dest.chain === 'string' ? dest.chain : null;
    const token = typeof dest.outputToken === 'string' ? dest.outputToken : typeof dest.token === 'string' ? dest.token
      : route && isObject(route.outputToken) ? tokenAddress(route.outputToken) : null;
    if (chain && token) return { spent: [], received: [{ asset: assetKey({ chain, address: token }), amount }] };
  }
  return { spent: [], received: [] };
}

const BITCOIN_MAINNET_CHAIN = 'bip122:000000000019d6689c085ae165831e93';
/** The binding key of a Bitcoin-origin delivery's token (`native` is the destination's native coin, by the engine's identity convention). */
const deliveredAddress = (chain: string, token: string): string | null => token !== 'native' ? token
  : chain.startsWith('eip155:') ? '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' : chain.startsWith('solana:') ? SOLANA_MAINNET_TOKENS.SOL.mint : null;
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: what a Bitcoin-origin (`btcx-`) run delivered, for a later step. Only a RECONCILED run with recorded evidence,
 * a FINAL source deposit and a FINAL destination credit that is ORDER-BOUND, on the reviewed destination chain, to the reviewed recipient, in the
 * reviewed asset and at least the reviewed minimum counts, and then exactly `destination.amount` (the credit verified on chain): never
 * `expectedOutput` or `minimumOutput`. A pending, refunded, not executed or divergent run delivered nothing a step may spend.
 */
export function bitcoinOriginAmounts(record: Record<string, unknown>, /** A verified delivery whose deposit still gains confirmations (`creditedRecord`): no evidence exists yet. */ credited = false): OwnerAmounts {
  const none: OwnerAmounts = { spent: [], received: [] };
  if (record.format !== 'flofi.bitcoin-bridge-run.v1' || record.verdict !== 'RECONCILED' || !isObject(record.review) || !isObject(record.source)
      || !isObject(record.destination) || !credited && !(isObject(record.evidence) && typeof record.evidence.bundleHash === 'string' && record.evidence.bundleHash)) return none;
  const review = record.review, source = record.source, d = record.destination;
  const destination = isObject(review.destination) ? review.destination : null, output = isObject(review.output) ? review.output : null;
  if (!destination || !output || typeof destination.chainId !== 'string' || typeof review.recipient !== 'string' || typeof d.token !== 'string'
      || typeof d.recipient !== 'string' || typeof d.chainId !== 'string') return none;
  const chain = destination.chainId, evm = chain.startsWith('eip155:');
  const same = (a: string, b: string) => evm ? a.toLowerCase() === b.toLowerCase() : a === b;
  const amount = units(d.amount), minimum = units(review.minimumOutput), sats = units(review.amountSats);
  const reviewedToken = output.kind === 'NATIVE' ? 'native' : typeof output.address === 'string' ? output.address : null;
  if (source.final !== true || d.final !== true || d.orderBound !== true || d.chainId !== chain || output.chainId !== chain || !reviewedToken || !same(d.token, reviewedToken) || !same(d.recipient, review.recipient)
      || !amount || !minimum || BigInt(amount) < BigInt(minimum)) return none;
  const address = deliveredAddress(chain, d.token);
  if (!address) return none;
  return { spent: sats ? [{ asset: `${BITCOIN_MAINNET_CHAIN}/native:BTC`, amount: sats }] : [],
    received: [{ asset: assetKey({ chain, address: evm ? address.toLowerCase() : address }), amount, orderProof: BITCOIN_ORIGIN_DELIVERY_PROOF }],
    recipient: d.recipient, recipientChain: chain };
}

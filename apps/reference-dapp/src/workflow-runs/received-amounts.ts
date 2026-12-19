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
import type { BoundResolution, RunStepRecord } from './pg-store.ts';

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

export function missingDeliveryProof(binding: Pick<BoundResolution, 'amountFrom' | 'asset'>, steps: readonly RunStepRecord[]): boolean {
  const producer = steps[binding.amountFrom];
  const asset = assetKey({ chain: binding.asset.chainId, address: binding.asset.address });
  const flow = producer?.outcome?.flow ?? producer?.flow ?? null;
  return proofRequired(flow, asset) && !producer?.outcome?.received.some(fact => fact.asset === asset && proofAccepted(flow, fact.orderProof));
}

export function boundDeliveryRefusal(bound: BoundResolution | null, steps: readonly RunStepRecord[]): string | null {
  return bound && [bound, ...bound.additional ?? []].some(binding => missingDeliveryProof(binding, steps))
    ? 'WORKFLOW_BINDING_NOTHING_RECEIVED' : null;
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
export function bitcoinOriginAmounts(record: Record<string, unknown>): OwnerAmounts {
  const none: OwnerAmounts = { spent: [], received: [] };
  if (record.format !== 'flofi.bitcoin-bridge-run.v1' || record.verdict !== 'RECONCILED' || !isObject(record.review) || !isObject(record.source)
      || !isObject(record.destination) || !isObject(record.evidence)) return none;
  const review = record.review, source = record.source, d = record.destination, evidence = record.evidence;
  const destination = isObject(review.destination) ? review.destination : null, output = isObject(review.output) ? review.output : null;
  if (!destination || !output || typeof destination.chainId !== 'string' || typeof review.recipient !== 'string' || typeof d.token !== 'string'
      || typeof d.recipient !== 'string' || typeof d.chainId !== 'string') return none;
  const chain = destination.chainId, evm = chain.startsWith('eip155:');
  const same = (a: string, b: string) => evm ? a.toLowerCase() === b.toLowerCase() : a === b;
  const amount = units(d.amount), minimum = units(review.minimumOutput), sats = units(review.amountSats);
  const reviewedToken = output.kind === 'NATIVE' ? 'native' : typeof output.address === 'string' ? output.address : null;
  if (source.final !== true || d.final !== true || d.orderBound !== true || typeof evidence.bundleHash !== 'string' || !evidence.bundleHash
      || d.chainId !== chain || output.chainId !== chain || !reviewedToken || !same(d.token, reviewedToken) || !same(d.recipient, review.recipient)
      || !amount || !minimum || BigInt(amount) < BigInt(minimum)) return none;
  const address = deliveredAddress(chain, d.token);
  if (!address) return none;
  return { spent: sats ? [{ asset: `${BITCOIN_MAINNET_CHAIN}/native:BTC`, amount: sats }] : [],
    received: [{ asset: assetKey({ chain, address: evm ? address.toLowerCase() : address }), amount, orderProof: BITCOIN_ORIGIN_DELIVERY_PROOF }],
    recipient: d.recipient, recipientChain: chain };
}

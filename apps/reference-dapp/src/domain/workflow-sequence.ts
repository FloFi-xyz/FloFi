// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CHAT-E2E-FIX-002: a workflow of several independent owner-wallet actions (e.g. Swap on Base → Bridge Base → Arbitrum) executed as an
 * ordered SEQUENCE of single-action steps, each through the existing runtime of its own action and network.
 *
 * Every owner-wallet runtime FloFi has (public catalog swap, certified Router, universal Router, Jupiter, Aave, …) serves exactly one action
 * (`*_ISOLATED_ONLY`), so before this module a two-action workflow could neither be simulated nor executed: its runtime was chosen from one
 * action, and the linter refused the whole workflow. Pure: no React, wallet, network or quote.
 *
 *   order       financial actions in dependency order (an authored `dependencies` edge), else the order they were authored in
 *   projection  step k alone: the canonical workflow with only that node (same workflow id and revision), which its runtime simulates, reviews,
 *               authorizes and reconciles exactly as a one-action workflow. Nothing about the step is changed or guessed
 *   funding     step k is FUNDED BY the latest earlier step that delivers exactly k's input asset (chain + address + decimals; a native coin
 *               has no address) to the owner's own wallet. A funded step is simulated only after its producer reconciled, and spends
 *               min(authored amount, amount the producer actually delivered) — FloFi's existing binding rule (`engine/workflow-bindings.ts`)
 *   share       a step asked to use a part of that delivery (`deliveryShare`) spends that part of the amount actually delivered, before its own Review
 *   independent a step that no earlier step funds spends its authored amount; it is still simulated and signed in order, after the step before it
 *   exact       a transfer or a deposit whose amount is locked (`node-declaration.ts`, the last step of a funding plan) is independent whatever is
 *               delivered before it: the wallet pays its exact amount, out of what it had and what arrived, or the step is refused
 *
 * Only a whole sequence of steps each runtime can serve on its own is a sequence. A workflow one of FloFi's composition runtimes serves as a
 * whole (Supply → Borrow → Swap, the Solana Swap → Orca position, the engineering graphs, anything with resource edges) keeps its existing path.
 */
import { creditAllows, type DeliveryCredit } from './delivery-credit.ts';
import { NATIVE_ETH } from './public-testnet-swap';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import { formatAssetAmount, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { isBoundComposition } from '@defi-workflow-engine/action-registry';
import { createConcentratedLiquidityNode, readConcentratedLiquidity, isLendingComposition, workflowDependencyOrder, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { Workflow } from './initial-workflow';
import { editorReducer } from './editor';
import { canvasAmountCommand } from './canvas-action-setup';
import { canonicalContent } from './step-content';
import { deliveryShare, exactAmount, withDeliveryShare, withExactAmount } from './node-declaration';

type Node = Workflow['nodes'][number];
export type SequenceAsset = { readonly chainId: string; readonly address: string | null; readonly decimals: number };
export type SequenceFunding = { readonly input: SequenceAsset & { readonly amount: string }; readonly fundedBy: number };
export type SequenceStep = {
  /** 0-based position in the sequence. */ readonly index: number; readonly nodeId: string; readonly chainId: string;
  /** What the step spends from the owner's wallet (the IR's single MAXIMUM_INPUT), in native units. */
  readonly input: (SequenceAsset & { readonly amount: string }) | null;
  /** What the step delivers, and whether to the owner's own wallet (a bridge to an explicit recipient funds nobody). */
  readonly output: SequenceAsset | null; readonly ownerReceives: boolean;
  /** The earlier step whose delivered output this step spends, or null for an independent step. */ readonly fundedBy: number | null;
  /** All token deposits funded by earlier steps (a position may consume two distinct assets). */ readonly funding: readonly SequenceFunding[];
  /** The part of its producer's delivery it was asked to use, in basis points (P03); null: its amount is its limit. */ readonly share?: number | null;
  /** The step alone, as its runtime receives it before any funding bound. */ readonly projection: Workflow;
};
export type WorkflowSequence = { readonly steps: readonly SequenceStep[] };
/** One step that already executed: the exact node it executed and what its reconciled record proves it delivered (null: not provable). */
export type CompletedStep = {
  /** What the step's record says it did, for the page alone (`step-receipt.ts` makes and reads it; opaque here). Never persisted or used as funding. */
  readonly receipt?: unknown; readonly nodeId: string; readonly node: string; readonly received: string | null; readonly runKey: string | null;
  /** The runtime that executed the step (its durable record is read back by `runKey` after a refresh; BUILD AAVE-V3-EXPANSION-001). */ readonly kind?: string;
  /** The wallet that executed it, from its own record: a later step of the sequence continues only with that wallet. */ readonly owner?: string;
  /**
   * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: set while this bridge is not reconciled: its delivery is verified, and this is what the steps after it may count on. Such a step is not completed
   * and is never shown as one; the next step runs on `received`.
   */ readonly settling?: DeliveryCredit;
  readonly allocations?: readonly { readonly fundedBy: number; readonly input: SequenceAsset; readonly used: string }[] };

const financial = (workflow: Workflow) => workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const UNITS = /^(0|[1-9][0-9]{0,77})$/;
function assetOf(value: unknown): SequenceAsset | null {
  if (!isObject(value) || typeof value.chainId !== 'string' || !Number.isSafeInteger(value.decimals)) return null;
  const address = typeof value.address === 'string' && value.address ? value.chainId.startsWith('eip155:') ? value.address.toLowerCase()
    : value.chainId.startsWith('solana:') && value.address === SOLANA_MAINNET_TOKENS.SOL.mint && value.decimals === 9 ? null : value.address : null;
  return { chainId: value.chainId, address, decimals: value.decimals as number };
}
export const sameSequenceAsset = (a: SequenceAsset, b: SequenceAsset) => a.chainId === b.chainId && a.address === b.address && a.decimals === b.decimals;

/** What a node spends (its single MAXIMUM_INPUT) and delivers (`asset-out`, to the owner unless an explicit recipient is set). */
export function stepAssets(node: Node): Pick<SequenceStep, 'input' | 'output' | 'ownerReceives'> & { readonly inputs: readonly (SequenceAsset & { readonly amount: string })[] } {
  const limits = node.userConstraints.filter(constraint => constraint.kind === 'MAXIMUM_INPUT') as unknown as readonly { readonly quantity: { readonly asset: unknown; readonly amount: unknown } }[];
  const spent = limits.length === 1 ? assetOf(limits[0]!.quantity.asset) : null, amount = limits.length === 1 ? limits[0]!.quantity.amount : null;
  const out = node.inputs.find(input => input.name === 'asset-out' && input.kind === 'ASSET');
  const recipient = node.inputs.find(input => input.name === 'recipient')?.value;
  // Borrow and Withdraw deliver their asset to the owner and spend nothing from the wallet: their MAXIMUM_INPUT bounds the amount drawn from
  // Aave, so it is never funded by (nor capped at) an earlier step's delivery (BUILD AAVE-V3-CARD-CATALOG-FIX-001).
  const draws = node.actionType === 'withdraw' || node.actionType === 'borrow';
  const inputs = draws ? [] : limits.flatMap(limit => { const asset = assetOf(limit.quantity.asset), units = limit.quantity.amount;
    return asset && typeof units === 'string' && UNITS.test(units) ? [{ ...asset, amount: units }] : []; });
  const lendingOutput = draws ? spent : null;
  return { input: !draws && spent && typeof amount === 'string' && UNITS.test(amount) ? { ...spent, amount } : null, inputs, output: assetOf(out?.value) ?? lendingOutput,
    ownerReceives: recipient === undefined || recipient === 'CONNECTED_OWNER' || recipient === 'CONNECTED_DESTINATION_WALLET' };
}
/** Financial actions in the Canvas order (`composerActions`: dependency order, else the order they were authored in). */
export function sequenceOrder(workflow: Workflow): readonly Node[] {
  try { return workflowDependencyOrder(workflow.nodes).filter(node => !node.actionType.startsWith('mock-')) as readonly Node[]; }
  catch { return financial(workflow); } // A broken dependency is the linter's to refuse; never reorder around it.
}
/** The step alone, as a one-action workflow of the same identity and revision. */
export function stepProjection(workflow: Workflow, node: Node): Workflow {
  return { ...workflow, nodes: [{ ...withDeliveryShare(withExactAmount(node, false), null), dependencies: [] }], resourceEdges: [] } as Workflow;
}
/** A workflow one of FloFi's existing composition runtimes executes as a whole (never split into steps). */
export function compositionWorkflow(workflow: Workflow): boolean {
  return workflow.resourceEdges.length > 0 || isLendingComposition(workflow as unknown as SemanticWorkflow) || isBoundComposition(workflow as unknown as SemanticWorkflow) ||
    workflow.nodes.some(node => node.nodeId === 'build009-bridge' || node.actionType === 'asset.liquidity.prepare');
}
/**
 * The workflow's sequence, or null when it is not one (one action, an existing composition, or a step its runtime cannot take alone). `lint` is
 * the authoring linter (it throws on an invalid workflow): every step must pass it alone, as its runtime receives it.
 */
export function workflowSequence(workflow: Workflow, lint: (workflow: Workflow) => unknown): WorkflowSequence | null {
  const ordered = sequenceOrder(workflow);
  if (ordered.length < 2 || compositionWorkflow(workflow)) return null;
  const steps: SequenceStep[] = [];
  for (const [index, node] of ordered.entries()) {
    const projection = stepProjection(workflow, node);
    try { lint(projection); } catch { return null; }
    const assets = stepAssets(node);
    const funding: SequenceFunding[] = [];
    for (const input of exactAmount(node) ? [] : assets.inputs) {
      if (input.amount === '0') continue;
      for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
        const producer = steps[earlier]!;
        if (producer.output && producer.ownerReceives && sameSequenceAsset(producer.output, input)) { funding.push({ input, fundedBy: earlier }); break; }
      }
    }
    steps.push({ index, nodeId: node.nodeId, chainId: node.chainId, ...assets,
      input: funding[0]?.input ?? assets.input, fundedBy: funding[0]?.fundedBy ?? null, funding, ...funding.length === 1 && deliveryShare(node) !== null ? { share: deliveryShare(node) } : {}, projection });
  }
  return { steps };
}
/**
 * The owner-wallet runtimes a sequence step may use: each one reads its workflow from the store's `runtimeWorkflow`, so it serves the current step
 * alone. Others (positions, the Solana composition, fork and engineering paths) are not offered in a sequence: the owner is told which step.
 */
export const SEQUENCE_RUNTIMES: readonly string[] = Object.freeze(['public', 'router', 'universal', 'solana-swap', 'solana-transfer', 'transfer', 'supply', 'uniswap-pool', 'solana-pool',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step (one owner-signed transaction, its own Simulate / Review / Execute).
  'solana-lending']);
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the owner-wallet runtimes of a SINGLE EVM card whose action FloFi's user-funded execution groups
 * build (`workflow-runs/execution-groups.ts` USER_FUNDED_BUILDABLE eip155): a catalog swap, a certified Router bridge, a transfer, an Aave supply /
 * borrow / repay / withdraw. Such a card is offered the Editor's one-confirmation run (its Review still decides; anything it cannot batch keeps
 * the card's own flow). The universal Router, Uniswap positions and Solana cards keep their own flow (Solana cards already sign once).
 */
export const SINGLE_CARD_RUNTIMES: readonly string[] = Object.freeze(['public', 'router', 'transfer', 'supply']);
/**
 * Whether an execution already made on this Editor's own paths holds the whole-workflow path back (`useEditorWorkflowRun` stays off): the shown
 * execution (`current`: a run of this workflow, or a run of another one still in flight), a start recorded for this workflow (`recorded`), ANY
 * run the runtime holds that is not final yet (`unfinished`, a detached run after "Create new workflow" included: its own flow refuses a second
 * request while it may still land, ATTEMPT_ALREADY_ACTIVE), or a step-by-step sequence that already began. A sequence also keeps any run its
 * runtime holds (`started`), as before (its steps run there one by one).
 *
 * Execution UX regression fixes (multiple wallet prompts for simple cards): a single card is NOT held back by a FINISHED run of another workflow
 * that its runtime still holds (`started` alone). Before, any earlier per-card execution in the tab sent every later simple card to its own flow
 * (approval, then a second Review and Authorize, then the swap: two or more prompts) instead of ONE wallet confirmation. Nothing that may still
 * execute is ever bypassed.
 *
 * PR #254 follow-up: `unfinished` is `unfinishedRunHolds` (domain/execution-result.ts). An UNRELATED workflow's run (detached) that is not final
 * holds a single card back only while it has an owner-wallet request in flight (a genuine nonce, balance or open-prompt conflict); a bridge of it
 * whose deposit is confirmed and whose delivery FloFi only observes and reconciles no longer forces the card into its multi-prompt flow. The
 * detached run keeps reconciling on its own and is never resent; its own flow's ATTEMPT_ALREADY_ACTIVE guard is unchanged.
 */
export function localExecutionHolds(input: { readonly current: boolean; readonly started: boolean; readonly unfinished: boolean; readonly recorded: boolean;
  readonly sequence: { readonly cursor: number; readonly completed: readonly unknown[] } | null }): boolean {
  return input.current || input.recorded || input.unfinished || Boolean(input.sequence) && input.started
    || Boolean(input.sequence && (input.sequence.cursor > 0 || input.sequence.completed.length > 0));
}
/**
 * Whether a single card that took the whole-workflow path goes back to its own flow: never once its run started (a started run always stays); when
 * its Review is not one grouped interaction or refuses the batch (its own flow re-checks, simulates and reviews it and shows its own errors); and
 * when the Review could not answer at all (rate limited, an RPC or server failure: final workflow review), since its own flow was always available.
 */
export function singleCardFallsBack(run: { readonly started: boolean; readonly review: { readonly mode: string; readonly refusal: unknown } | null;
  readonly stepByStep: boolean; readonly error: string | null }): boolean {
  if (run.started) return false;
  // No connected wallet is not a Review that could not answer: the existing connect reason stays where it is (never a silent flip back and forth).
  return run.review ? run.review.mode === 'STEP_BY_STEP' || run.review.refusal !== null
    : run.stepByStep || run.error !== null && run.error !== 'EVM_WALLET_REQUIRED';
}
/** Runtimes whose reconciled record proves the delivered amount a funded later step spends (`deliveredByRecord`). */
export const DELIVERY_READABLE: readonly string[] = Object.freeze(['public', 'router', 'universal', 'solana-swap', 'supply', 'workflow-run', 'solana-lending']);
/** The canonical form of a node, to prove an executed step is still exactly what the workflow holds. */
export const stepNodeKey = (node: Node) => JSON.stringify(node);
/**
 * V2-QA-019: whether two step keys (`stepNodeKey` texts) name the same step. A workflow reopened from PostgreSQL (jsonb reorders object keys) is
 * the same workflow, so the content is compared (`canonicalContent`, as V2-QA-014), never the key order; keys recorded before stay valid as they are.
 */
export function sameStepKeys(a: string, b: string): boolean {
  if (a === b) return true;
  try { return canonicalContent(JSON.parse(a)) === canonicalContent(JSON.parse(b)); } catch { return false; }
}
/** Whether a recorded step key still describes this node (an executed step changed by an edit is a new action). */
export const sameStepNode = (key: string, node: Node): boolean => sameStepKeys(key, stepNodeKey(node));
/**
 * Completed steps that still describe this workflow, in order. A change to an executed step (or a different order) ends that history here:
 * the run's records stay in the owner's history, but this workflow is no longer that sequence.
 */
export function validCompletions(sequence: WorkflowSequence | null, workflow: Workflow, completed: readonly CompletedStep[]): readonly CompletedStep[] {
  if (!sequence) return [];
  const kept: CompletedStep[] = [];
  for (const [index, done] of completed.entries()) {
    const step = sequence.steps[index], node = step && workflow.nodes.find(item => item.nodeId === step.nodeId);
    if (!step || !node || step.nodeId !== done.nodeId || !sameStepNode(done.node, node)) break;
    kept.push(done);
  }
  return kept;
}
/**
 * What a funded step spends of a delivery: its share of all that was delivered (`share`), or no more than its own amount, and never more than earlier steps left.
 * The share is applied to the proven delivery, so it can pass the amount it was quoted at; the step's own simulation, Review and signature are for this amount.
 */
function spentOf(step: Pick<SequenceStep, 'share'>, funding: SequenceFunding, completed: readonly CompletedStep[]): string | null {
  const available = availableFunding(funding, completed), delivered = completed[funding.fundedBy]?.received;
  if (available === null || !delivered) return null;
  const most = step.share ? BigInt(delivered) * BigInt(step.share) / 10_000n : BigInt(funding.input.amount);
  return BigInt(available) < most ? available : most.toString();
}
/** The amount a funded step spends: min(authored cap, delivered), or its share of the delivery; null when the step is independent or its funding is not provable. */
export function boundAmount(step: SequenceStep, completed: readonly CompletedStep[]): string | null {
  if (step.fundedBy === null || !step.input) return null;
  return spentOf(step, { fundedBy: step.fundedBy, input: step.input }, completed);
}
/** Every completed consumer reserves its bound maximum; a producer's delivery cannot fund that same maximum twice. */
function availableFunding(funding: SequenceFunding, completed: readonly CompletedStep[]): string | null {
  const delivered = completed[funding.fundedBy]?.received;
  if (delivered === null || delivered === undefined || !UNITS.test(delivered)) return null;
  const allocated = completed.flatMap(done => done.allocations ?? []).filter(item => item.fundedBy === funding.fundedBy && sameSequenceAsset(item.input, funding.input))
    .reduce((sum, item) => sum + BigInt(item.used), 0n);
  return (BigInt(delivered) > allocated ? BigInt(delivered) - allocated : 0n).toString();
}
export function fundingAllocations(step: SequenceStep, completed: readonly CompletedStep[]): NonNullable<CompletedStep['allocations']> {
  return step.funding.flatMap(funding => {
    const used = spentOf(step, funding, completed);
    return used === null ? [] : [{ fundedBy: funding.fundedBy, input: funding.input, used }];
  });
}
/**
 * The workflow the step's runtime receives: its projection, with a funded step's amount bound to what its producer delivered (re-authored through
 * the card's own amount command, so the runtime sees an ordinary validated amount). A bound of zero, or one the step's authoring refuses, is null:
 * the step cannot run and the sequence says why.
 */
export function boundProjection(step: SequenceStep, amount: string | null, context: ReviewContext, completed?: readonly CompletedStep[]): Workflow | null {
  if (step.projection.nodes[0]?.actionType === 'asset.liquidity.concentrated') {
    if (!step.funding.length) return step.projection;
    try {
      const node = step.projection.nodes[0]!, fields = readConcentratedLiquidity(node as SemanticWorkflow['nodes'][number]);
      for (const [index, funding] of step.funding.entries()) {
        const received = completed ? spentOf(step, funding, completed) : index === 0 ? amount : null;
        if (received === null || !UNITS.test(received)) return null;
        const used = !completed && BigInt(received) >= BigInt(funding.input.amount) ? funding.input.amount : received;
        if (used === '0') return null;
        const token = sameSequenceAsset(assetOf(fields.token0)!, funding.input) ? 0 :
          sameSequenceAsset(assetOf(fields.token1)!, funding.input) ? 1 : null;
        if (token === null) return null;
        if (token === 0) fields.amount0Max = used; else fields.amount1Max = used;
      }
      const changed = createConcentratedLiquidityNode(node.nodeId, fields);
      return { ...step.projection, nodes: [{ ...node, inputs: changed.inputs, userConstraints: changed.userConstraints }] } as Workflow;
    } catch { return null; }
  }
  if (step.fundedBy !== null && amount === null) return null;
  if (amount === null || !step.input || amount === step.input.amount) return step.projection;
  if (amount === '0') return null;
  const decimal = formatAssetAmount(amount, step.input.decimals);
  try {
    const state = { workflow: step.projection, error: null };
    const command = canvasAmountCommand(state, null, { [step.nodeId]: decimal }, step.nodeId, context);
    const next = editorReducer(state, command, context);
    return next.error ? null : next.workflow;
  } catch { return null; }
}

/**
 * P0 hotfix (execution continuity, production 2026-11-12): the step the sequence's runtime serves and the workflow it receives.
 *
 * `cursor` is the first step not completed yet; once every step completed it STAYS on the last step, so the last step's own run (its final
 * result) remains the runtime's record. A step's bound is always computed from the completions BEFORE it (`before`): before this, a finished
 * sequence recomputed the last step's bound with its own allocation subtracted (delivered − allocated), re-authored the step with the
 * remainder, retired its reconciled record and showed "Review required again / Workflow changed. Simulate again" after completion.
 * Pure; never authority (each runtime still re-gates its own Review and execution).
 */
export function sequenceCursor(sequence: WorkflowSequence, completed: readonly CompletedStep[]): { readonly cursor: number; readonly finished: boolean; readonly before: readonly CompletedStep[] } {
  const finished = completed.length >= sequence.steps.length;
  const cursor = Math.max(0, Math.min(completed.length, sequence.steps.length - 1));
  return { cursor, finished, before: completed.slice(0, cursor) };
}
/**
 * Whether a step whose own run reconciled counts as completed while a bridge before it still settles. `next`: the step after it. The last one never does, so a workflow is complete only once every step of it
 * is; any other hands over to a step that may have nothing to do with the delivery, which needs more than its depth on chain, and never to another bridge, whose runtime still shows the one that settles.
 */
export const mayComplete = (completed: readonly CompletedStep[], next: SequenceStep | undefined): boolean => completed.every(done => !done.settling || next !== undefined && next.projection.nodes[0]?.actionType !== 'asset.bridge' && creditAllows(done.settling, null, new Date(done.settling.at)));
/** The workflow the step's runtime receives, bound only by what the steps before it delivered (null: the bound is refused or unprovable). */
export function stepRuntimeWorkflow(step: SequenceStep, before: readonly CompletedStep[], context: ReviewContext): { readonly bound: string | null; readonly workflow: Workflow | null } {
  const bound = boundAmount(step, before);
  return { bound, workflow: boundProjection(step, bound, context, before) };
}

/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: what a reconciled workflow-run step received for exactly `output` (native units), from the run's
 * own reconciled step outcome (`received`, keyed like `delegation/steps.ts` `assetKey`: `<chain>/erc20:<address>`, `<chain>/native:ETH`,
 * `<chain>/token:<mint>`); null when nothing is proven for exactly that asset.
 */
export function deliveredByRun(received: readonly { readonly asset: string; readonly amount: string }[], output: SequenceAsset | null): string | null {
  if (!output) return null;
  const evm = output.chainId.startsWith('eip155:');
  const key = output.address === null ? evm ? `${output.chainId}/native:ETH` : null : `${output.chainId}/${output.chainId.startsWith('solana:') ? 'token' : 'erc20'}:${output.address}`;
  if (key === null) return null;
  const same = (asset: string) => evm ? asset.toLowerCase() === key.toLowerCase() : asset === key;
  const hits = received.filter(item => same(item.asset));
  return hits.length === 1 && UNITS.test(hits[0]!.amount) ? hits[0]!.amount : null;
}

/** What a step's reconciled record proves it delivered, in native units of `output`; null when nothing is proven for exactly that asset. */
export function deliveredByRecord(kind: string, record: unknown, output: SequenceAsset | null): string | null {
  if (!output || !isObject(record)) return null;
  const same = (chainId: unknown, address: unknown) => typeof chainId === 'string' && chainId === output.chainId &&
    (output.address === null ? address === null || address === undefined || chainId.startsWith('solana:') && output.decimals === 9 && address === SOLANA_MAINNET_TOKENS.SOL.mint
      : typeof address === 'string' && (output.chainId.startsWith('eip155:') ? address.toLowerCase() : address) === output.address);
  if (kind === 'public' && isObject(record.quote) && isObject(record.outcome)) {
    const quote = record.quote, units = record.outcome.outputReceived;
    // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: a native-ETH output (EIP-7528 marker) is the native asset — never WETH9 — and funds only a native-ETH input.
    return same(`eip155:${String(quote.chainId)}`, quote.outputToken === NATIVE_ETH ? null : quote.outputToken) && typeof units === 'string' && UNITS.test(units) ? units : null;
  }
  if (kind === 'universal' && record.verdict === 'RECONCILED' && isObject(record.review) && isObject(record.review.route)) {
    const token = record.review.route.outputToken, units = record.received;
    if (output.chainId.startsWith('eip155:') && output.address !== null &&
      (!isObject(record.destination) || record.destination.orderProof !== (record.review.route.provider === 'layerzero' ? 'LAYERZERO_OFT_V2_V1'
        : record.review.route.provider !== 'mayan' ? 'RELAY_EVM_TOKEN_V1'
        : isObject(record.review.route.order) && record.review.route.order.kind === 'MAYAN_SWIFT_V2' ? 'MAYAN_SWIFT_V2_V1' : 'MAYAN_CCTP_V2_V1') ||
        record.destination.orderBound !== true || record.destination.final !== true || record.destination.amount !== units ||
        !same(record.destination.chainId, record.destination.token) || !isObject(token) || token.decimals !== output.decimals ||
        typeof record.review.recipient !== 'string' || !/^0x[0-9a-f]{40}$/i.test(record.review.recipient) ||
        typeof record.destination.recipient !== 'string' || record.destination.recipient.toLowerCase() !== record.review.recipient.toLowerCase())) return null;
    return isObject(token) && same(token.chainId, token.kind === 'NATIVE' ? null : token.address) && typeof units === 'string' && UNITS.test(units) ? units : null;
  }
  if (kind === 'router' && record.verdict === 'RECONCILED' && isObject(record.destination)) {
    const fill = record.destination, units = fill.transferAmount;
    const intent = isObject(record.review) && isObject(record.review.intent) ? record.review.intent : null;
    return intent && same(intent.destinationChain, fill.outputToken) && typeof units === 'string' && UNITS.test(units) ? units : null;
  }
  if (kind === 'solana-swap' && record.verdict === 'RECONCILED' && isObject(record.review) && isObject(record.review.output) && Array.isArray(record.observations)) {
    const observation = record.observations.at(-1), token = record.review.output;
    const units = isObject(observation) && observation.verdict === 'RECONCILED' ? observation.outputReceived : null;
    return same(record.review.chain, token.mint) && token.decimals === output.decimals && typeof units === 'string' && UNITS.test(units) ? units : null;
  }
  // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: a single card's one-step workflow run (its server-proven record, `editorSingleRunRecord`).
  if (kind === 'workflow-run' && record.verdict === 'RECONCILED' && Array.isArray(record.received))
    return deliveredByRun(record.received.filter((item): item is { asset: string; amount: string } => isObject(item) && typeof item.asset === 'string'
      && typeof item.amount === 'string'), output);
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a reconciled Kamino Lend / Jupiter Lend Borrow or Withdraw states what the owner's wallet actually
  // received (`receivedAmounts`, the reconciled operation asset only, keyed `<chain>/token:<mint>`; SOL is the wSOL mint). Supply and Repay
  // deliver nothing to the wallet, so they never fund a later step.
  if (kind === 'solana-lending' && record.verdict === 'RECONCILED' && isObject(record.review) && isObject(record.review.asset) && Array.isArray(record.receivedAmounts)) {
    const asset = record.review.asset, chain = record.review.chain;
    if (typeof chain !== 'string' || typeof asset.mint !== 'string' || asset.decimals !== output.decimals || !same(chain, asset.mint)) return null;
    const key = `${chain}/token:${asset.mint}`;
    const hits = record.receivedAmounts.filter((item): item is { asset: string; amount: unknown } => isObject(item) && item.asset === key);
    return hits.length === 1 && typeof hits[0]!.amount === 'string' && UNITS.test(hits[0]!.amount) ? hits[0]!.amount : null;
  }
  if (kind === 'supply' && record.verdict === 'RECONCILED' && isObject(record.review) && (record.review.borrow || record.review.withdraw) && Array.isArray(record.observations)) {
    const observation = record.observations.at(-1), units = isObject(observation) && observation.verdict === 'RECONCILED' ? observation.walletDelta : null;
    return same(record.review.chain, record.review.asset) && typeof units === 'string' && UNITS.test(units) ? units : null;
  }
  return null;
}

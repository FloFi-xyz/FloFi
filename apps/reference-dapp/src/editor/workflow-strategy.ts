// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: the Editor's canonical Canvas workflow as the canonical strategy every FloFi surface hands to the
 * shared workflow-run flow (a v2 step list, with the typed bindings of its funded steps). Nothing is rebuilt or reinterpreted, and nothing a browser
 * says about amounts is trusted:
 *
 *   order      the Canvas sequence order (`domain/workflow-sequence.ts`): financial actions in dependency order, else the order they were authored in;
 *              a workflow one of FloFi's composition runtimes executes as a whole is not a sequence and is refused here
 *   steps      each Canvas node is read through the Canvas's own IR readers (`workflowSteps`) into the authoring command FloFi's chat produces for
 *              it, and that command becomes a StrategySpec by the engine's inverse mapping (`strategyOfCommand`, shared with the channels)
 *   bindings   a step the Canvas funds with what an earlier step delivers (`fundedBy`) carries the engine's typed binding: it spends what that step
 *              actually delivered after reconciliation, capped by its own authored amount (the rule the Canvas sequence already applies)
 *   parity     the strategy is composed by the deterministic engine and every composed step must reproduce its Canvas node EXACTLY (action, chain,
 *              inputs, constraints, protocols, failure policy, authorization class — the comparison automations use); any difference is refused
 *
 * The result's workflow hash is the engine's sequence hash, which the approval service re-derives from the strategy alone. Pure: no IO, no
 * authority; single-step workflows keep their own per-flow execution path and are refused here, unless the Editor asks for its single-card run
 * (`singleStep`, BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001).
 */
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { isBatchPaymentNode, isBitcoinBatchPaymentNode, parseArtifactBytes, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { nodeSemantics } from '../automations/binding.ts';
import { strategyOfCommand } from '../channels/core/strategy.ts';
import { sendsCollectedFees } from '../domain/collected-fees.ts';
import type { Command } from '../domain/commands';
import type { Workflow } from '../domain/initial-workflow';
import { exactAmount, withDeliveryShare, withExactAmount } from '../domain/node-declaration';
import { compositionWorkflow, sequenceOrder, stepProjection, workflowSequence } from '../domain/workflow-sequence';
import { workflowSteps, type StepDetail } from '../domain/workflow-steps';
import { composeWorkflow, dappReviewContext, operationSteps, reviewContextOf, type WorkflowComposition } from '../engine/strategy-engine';
import { editorReducer, initialEditor } from '../domain/editor';
import { loneCardRunVerdict } from '../domain/batch-run-record';
import type { StrategyInput, StrategySpec } from '../engine/strategy-spec';
import type { WorkflowBindingInput } from '../engine/workflow-bindings';

/** The Editor's workflow-run limits: 2..8 steps for a sequence (0015), and one step only on the single-card opt-in (`workflow_runs.step_count BETWEEN 1 AND 8` from migration 0032). */
export const EDITOR_RUN_MIN_STEPS = 2;
export const EDITOR_RUN_MAX_STEPS = 8;
const MAX_WORKFLOW_BYTES = 262_144;

export type EditorWorkflowStrategy = { readonly ok: true; readonly strategy: StrategyInput; readonly workflowHash: string; readonly stepCount: number;
  readonly composition: WorkflowComposition;
  /** BUILD-FLOFI-UFA-004: several balances pay for it, so its run holds them from the moment it exists (`workflow-runs/funding-reservation.ts`). */ readonly funding?: true };
/** A closed refusal; `step` (0-based) names the Canvas step that could not be represented or reproduced. */
export type EditorWorkflowRefusal = { readonly ok: false; readonly code: string; readonly step?: number };

const base = { source: 'CHAT', baseRevision: 0 } as const;
const EVM_SWAP_COMMAND = { 'Base': 'ADD_SWAP', 'Base Sepolia': 'ADD_TESTNET_SWAP', 'Ethereum Sepolia': 'ADD_ETHEREUM_SEPOLIA_SWAP' } as const;
/** The authoring command FloFi's chat produces for a step the Canvas IR readers describe, or null for a step no authoring command expresses. */
export function authoringCommandOf(detail: StepDetail): Command | null {
  switch (detail.type) {
    case 'EVM_SWAP': return { ...base, type: EVM_SWAP_COMMAND[detail.network], direction: `${detail.from}_TO_${detail.to}`, amount: detail.amount, slippage: detail.slippage } as Command;
    case 'SOLANA_SWAP': return { ...base, type: 'ADD_SOLANA_SWAP', input: detail.input } as Command;
    case 'ROUTER': return { ...base, type: 'ADD_ROUTER_BRIDGE', input: detail.input } as Command;
    case 'UNIVERSAL_BRIDGE': return { ...base, type: 'ADD_UNIVERSAL_BRIDGE', input: detail.input } as Command;
    case 'AAVE': return { ...base, type: ({ SUPPLY: 'ADD_SUPPLY', BORROW: 'ADD_BORROW', REPAY: 'ADD_REPAY' } as const)[detail.operation], input: detail.input } as Command;
    case 'AAVE_WITHDRAW': return { ...base, type: 'ADD_WITHDRAW', input: detail.input } as Command;
    case 'UNISWAP_LIQUIDITY': return { ...base, type: 'ADD_UNISWAP_LIQUIDITY', input: detail.input } as Command;
    case 'ORCA_LIQUIDITY': return { ...base, type: 'ADD_SOLANA_LIQUIDITY', input: detail.input } as Command;
    case 'CATALOG_SWAP': return { ...base, type: 'ADD_CRYPTO_ACTION', input: { selection: { action: 'swap', network: detail.network, from: detail.from, to: detail.to },
      amount: detail.amount, slippage: detail.slippage } } as Command;
    case 'CATALOG_LIQUIDITY': {
      const i = detail.input;
      return { ...base, type: 'ADD_CRYPTO_ACTION', input: { selection: { action: 'pool', network: i.network, from: i.tokenA, to: i.tokenB }, amount: i.amountA,
        secondAmount: i.amountB, slippage: i.slippage, fee: i.fee, ...i.rangeUnit === 'TICK' ? { rangeUnit: 'TICK', lower: i.lower, upper: i.upper } : {} } } as Command;
    }
    case 'TRANSFER': return { ...base, type: 'ADD_RH_TRANSFER', input: detail.input } as Command;
    case 'BATCH_PAYMENT': return { ...base, type: 'ADD_BATCH_PAYMENT', input: detail.input } as Command;
    default: return null;
  }
}

/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: the same for a Kamino Lend or Jupiter Lend card, for a plan an automation repeats. The Editor's own execution keeps running that card through its flow, so it is
 * asked for (`everyStep`) and never assumed. BUILD-FLOFI-UFA-008: so is the step a funding plan ends in, because only a run holds the balances that complete it. It is still signed in its own flow, with its own Review.
 */
function lendingCommandOf(detail: StepDetail): Command | null {
  if (detail.type !== 'SOLANA_LENDING') return null;
  const { input, details } = detail, full = input.action === 'repay' || input.action === 'withdraw';
  return { ...base, type: 'ADD_CRYPTO_ACTION', input: { selection: { action: input.action, network: 'Solana', from: details.asset.symbol, protocol: input.protocol, market: input.marketId }, amount: input.amount, slippage: '0',
    ...full ? { amountMode: input.mode ?? 'EXACT' } : {}, position: input.position ?? 'DEFAULT' } } as Command;
}
/** The Canvas workflow, validated against the canonical Semantic Workflow schema (size-bounded), or null. */
function canonicalWorkflow(input: unknown): Workflow | null {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(input));
    if (bytes.length > MAX_WORKFLOW_BYTES) return null;
    return parseArtifactBytes(bytes, 'semantic-workflow') as SemanticWorkflow as unknown as Workflow;
  } catch { return null; }
}
const financialNodes = (workflow: Pick<Workflow, 'nodes'>) => workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));

/**
 * The Editor's Canvas workflow → its canonical multi-step strategy (see the module comment), or a closed refusal.
 *
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: `singleStep` also accepts ONE financial card — the same rules as each step of a sequence (it lints
 * alone with its own network's trusted context, it is read into the authoring command FloFi's chat produces for it, and the composed step must
 * reproduce the node exactly). A one-step strategy composes to the step's own strategy and hash (the identity MCP and the Developer API use).
 * Only the Editor's single-card run asks for it, on a deployment whose database accepts one-step runs; the default refuses one step as before.
 */
export function editorWorkflowStrategy(input: unknown, options: { readonly singleStep?: boolean; readonly everyStep?: boolean } = {}): EditorWorkflowStrategy | EditorWorkflowRefusal {
  const workflow = canonicalWorkflow(input);
  if (!workflow) return { ok: false, code: 'EDITOR_WORKFLOW_INVALID' };
  // BUILD-FLOFI-PRODUCT-RELIABILITY-003 (P01): a strategy has no identity, so a run made of one would not say which collection it sends, and the same fees could be sent again beside it
  // (`claimCollected`). Such a workflow runs step by step, where each bridge names it, and is never repeated by an automation.
  if (sendsCollectedFees(workflow)) return { ok: false, code: 'EDITOR_WORKFLOW_COLLECTED_FEES' };
  const ordered = sequenceOrder(workflow);
  if (!ordered.length) return { ok: false, code: 'EDITOR_WORKFLOW_EMPTY' };
  // A workflow one of FloFi's composition runtimes executes as a whole keeps that path; it is not a sequence of independent steps.
  if (compositionWorkflow(workflow)) return { ok: false, code: 'EDITOR_WORKFLOW_COMPOSITION' };
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: a lone Batch Payment card is one operation whose run is its 2..8 payments (one atomic group), so it
  // takes the shared workflow run without the single-card opt-in. BUILD-BITCOIN-WALLET-005 (P04): a Bitcoin one is a single transaction of the native BTC
  // card, never a workflow run.
  const loneBatch = ordered.length === 1 && isBatchPaymentNode(ordered[0]!) && !isBitcoinBatchPaymentNode(ordered[0]!);
  const single = ordered.length === 1 && (options.singleStep === true || loneBatch);
  if (ordered.length < EDITOR_RUN_MIN_STEPS && !single) return { ok: false, code: 'EDITOR_WORKFLOW_SINGLE_STEP' };
  if (ordered.length > EDITOR_RUN_MAX_STEPS) return { ok: false, code: 'EDITOR_WORKFLOW_TOO_LONG' };
  // Exactly the Canvas's own sequence: every step must lint alone with its own network's trusted context, as its runtime receives it. One card
  // is its own one-step sequence (it funds nothing and nothing funds it).
  const lintAlone = (step: Workflow) => lintWorkflow(step, reviewContextOf(step));
  let steps: readonly { readonly index: number; readonly nodeId: string; readonly share?: number | null; readonly funding: readonly { readonly fundedBy: number }[] }[];
  if (single) {
    try { lintAlone(stepProjection(workflow, ordered[0]!)); } catch { return { ok: false, code: 'EDITOR_WORKFLOW_NOT_SEQUENCE' }; }
    steps = [{ index: 0, nodeId: ordered[0]!.nodeId, funding: [] }];
  } else {
    const sequence = workflowSequence(workflow, lintAlone);
    if (!sequence || sequence.steps.length !== ordered.length) return { ok: false, code: 'EDITOR_WORKFLOW_NOT_SEQUENCE' };
    steps = sequence.steps;
  }
  const context = reviewContextOf(workflow), described = new Map(workflowSteps(workflow, context).map(step => [step.nodeId, step.detail]));
  const specs: StrategySpec[] = [];
  for (const [index, step] of steps.entries()) {
    const detail = described.get(step.nodeId), command = detail ? authoringCommandOf(detail) ?? (options.everyStep || exactAmount(ordered.find(node => node.nodeId === step.nodeId)) ? lendingCommandOf(detail) : null) : null;
    const spec = command ? strategyOfCommand(command) : null;
    if (!spec) return { ok: false, code: 'EDITOR_WORKFLOW_STEP_NOT_REPRESENTABLE', step: index };
    specs.push(spec);
  }
  // The Canvas's own funding (what an earlier step delivers to the owner, spent by a later one) as the engine's typed bindings.
  const bindings = steps.flatMap(step => step.funding.map(funding => ({ step: step.index, amountFrom: funding.fundedBy, ...step.share ? { consume: 'PERCENT' as const, bps: step.share } : {} })));
  const unique = [...new Map(bindings.map(binding => [`${binding.step}:${binding.amountFrom}`, binding])).values()];
  const strategy = { version: 2, steps: specs, ...unique.length ? { bindings: unique } : {} } as StrategyInput;
  const composed = composeWorkflow(strategy);
  if (!composed.ok) return { ok: false, code: composed.code };
  // One operation per Canvas card: a Batch Payment card is its own semantic composition (its legs are the engine's verified transfers of it).
  const operations = operationSteps(composed);
  if (operations.length !== steps.length) return { ok: false, code: 'EDITOR_WORKFLOW_PARITY_FAILED' };
  // Every composed step must be exactly its Canvas node: the run executes the engine's composition, so anything else is not this workflow.
  for (const [index, step] of steps.entries()) {
    const reproduced = financialNodes(operations[index]!.workflow), node = ordered.find(candidate => candidate.nodeId === step.nodeId);
    if (!node || reproduced.length !== 1 || nodeSemantics(reproduced[0]!) !== nodeSemantics(withDeliveryShare(node, null))) return { ok: false, code: 'EDITOR_WORKFLOW_PARITY_FAILED', step: index };
  }
  return { ok: true, strategy: composed.strategy, workflowHash: composed.workflowHash, stepCount: composed.steps.length, composition: composed, ...steps.length > 1 && ordered.some(exactAmount) ? { funding: true } : {} };
}

/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (Chat → Canvas): a Chat / MCP / channel multi-step strategy as ONE Canvas workflow the Editor opens and
 * edits — built by the same editor reducer from the same authoring commands the engine composed (each step), linked in step order. It is
 * accepted only when the Canvas reads it back (`editorWorkflowStrategy`) to the SAME canonical strategy hash: the Canvas and the Chat then
 * hold one workflow, never two interpretations. Bindings are part of that check: the Canvas funds a step from an earlier step's delivered
 * asset exactly when the strategy binds it, so a strategy whose bindings differ from the Canvas's funding is refused (CANVAS_PARITY_FAILED).
 */
export type CanvasOfStrategy = { readonly ok: true; readonly workflow: Workflow; readonly workflowHash: string } | EditorWorkflowRefusal;
export function canvasWorkflowOfStrategy(input: unknown, /** BUILD-FLOFI-UFA-004: its last step takes exactly its amount from the wallet, which a strategy says only by binding nothing. */ options: { readonly exactLast?: boolean } = {}): CanvasOfStrategy {
  const composed = composeWorkflow(input);
  if (!composed.ok) return { ok: false, code: composed.code };
  if (composed.steps.length < EDITOR_RUN_MIN_STEPS) return { ok: false, code: 'EDITOR_WORKFLOW_SINGLE_STEP' };
  const context = dappReviewContext();
  let state = initialEditor();
  // One Canvas card per operation: a Batch Payment is ONE card (never one Send card per payment).
  for (const [index, step] of operationSteps(composed).entries()) {
    const before = new Set(state.workflow.nodes.map(n => n.nodeId));
    // The same authoring command, applied at the Canvas's current revision (each edit advances it).
    const next = editorReducer(state, { ...step.command, baseRevision: state.workflow.revision } as Command, context);
    if (next.error) return { ok: false, code: 'CANVAS_STEP_NOT_AUTHORABLE', step: index, detail: next.error.slice(0, 120) } as EditorWorkflowRefusal;
    const added = next.workflow.nodes.filter(n => !before.has(n.nodeId) && !n.actionType.startsWith('mock-'));
    if (added.length !== 1) return { ok: false, code: 'CANVAS_STEP_NOT_AUTHORABLE', step: index };
    state = next;
    // Order: each step after the previous one (an ordering link; the Canvas derives funding from the assets themselves).
    if (index > 0) {
      const previous = financialNodes(state.workflow).filter(n => n.nodeId !== added[0]!.nodeId).at(-1)!;
      if (!added[0]!.dependencies.includes(previous.nodeId)) {
        const linked = editorReducer(state, { source: 'CHAT', baseRevision: state.workflow.revision, type: 'CONNECT', from: previous.nodeId, to: added[0]!.nodeId } as Command, context);
        if (linked.error) return { ok: false, code: 'CANVAS_STEP_NOT_LINKABLE', step: index };
        state = linked;
      }
    }
  }
  if (options.exactLast) { const last = financialNodes(state.workflow).at(-1)!.nodeId; state = { ...state, workflow: { ...state.workflow, nodes: state.workflow.nodes.map(node => node.nodeId === last ? withExactAmount(node, true) : node) } as Workflow }; }
  // P03: a binding of a part of a delivery is that part on its card.
  const shares = new Map(((composed.strategy as { readonly bindings?: readonly WorkflowBindingInput[] }).bindings ?? []).flatMap(binding => binding.consume === 'PERCENT' && binding.bps! < 10_000 ? [[binding.step, binding.bps!] as const] : []));
  if (shares.size) { const cards = financialNodes(state.workflow).map(node => node.nodeId);
    state = { ...state, workflow: { ...state.workflow, nodes: state.workflow.nodes.map(node => withDeliveryShare(node, shares.get(cards.indexOf(node.nodeId)) ?? null)) } as Workflow }; }
  const back = editorWorkflowStrategy(state.workflow);
  if (!back.ok) return back;
  if (back.workflowHash !== composed.workflowHash) return { ok: false, code: 'CANVAS_PARITY_FAILED' };
  return { ok: true, workflow: state.workflow, workflowHash: back.workflowHash };
}

/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001 (workflow review): what a single-card run proves about ONE Canvas card — or null when the run is not
 * exactly that card's run: it must have exactly the card's steps and the canonical hash of exactly this card (`editorWorkflowStrategy` single-step;
 * the run's engine workflow carries no Canvas ids, so the card's own ids are echoed only once it is proven). `verdict` RECONCILED only for a completed
 * run whose every step reconciled; `received` is the step's reconciled delivery; `owner` the run's own EVM wallet (its group's fee payer). Pure.
 *
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (FE-BATCH-02): a lone Batch Payment card's run is its N payments (2..8 steps, one atomic group), so its
 * record is proven the same way with N steps: a completed run of exactly this card whose N steps all reconciled is this card executed, never offered
 * again. A Batch Payment delivers nothing to the owner's wallet (each payment goes to its own recipient): it proves no delivery a later step could spend.
 * The step reading is the client-safe one the Editor uses in the browser (`loneCardRunVerdict`, `domain/batch-run-record.ts`: the card's own legs); the
 * server also proves the engine composed exactly that many steps under the run's canonical hash.
 */
export type SingleRunRecord = { readonly verdict: string; readonly workflow: { readonly workflowId: string; readonly nodes: readonly { readonly nodeId: string }[] };
  readonly received: readonly { readonly asset: string; readonly amount: string }[]; readonly owner: string | null };
export function singleCardRunRecord(run: { readonly state: string; readonly stepCount: number; readonly workflowHash: string;
  readonly steps: readonly { readonly state: string; readonly outcome?: { readonly received?: readonly { readonly asset: string; readonly amount: string }[] } | null }[];
  readonly groups: readonly { readonly feePayer?: string | null }[] }, card: unknown): SingleRunRecord | null {
  const workflow = canonicalWorkflow(card);
  if (!workflow) return null;
  const nodes = financialNodes(workflow);
  if (nodes.length !== 1) return null;
  const verdict = loneCardRunVerdict(run, workflow), converted = editorWorkflowStrategy(workflow, { singleStep: true });
  if (verdict === null || !converted.ok || converted.stepCount !== run.stepCount || run.workflowHash !== converted.workflowHash) return null;
  return { verdict, workflow: { workflowId: workflow.workflowId, nodes: [{ nodeId: nodes[0]!.nodeId }] },
    received: isBatchPaymentNode(nodes[0]!) ? [] : run.steps[0]!.outcome?.received ?? [], owner: run.groups[0]?.feePayer ?? null };
}

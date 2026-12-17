// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: the read-only simulation preview shared by every surface (moved from the MCP `simulate_strategy` handler
 * without change). It runs the existing flow's own simulation (`backend/preview.ts`) for exactly one composed step and returns
 * only the allowlisted projection (`projectSimulation`): nothing is persisted, signed or sent, and the result is never
 * authorizable.
 *
 * Simulations reach public chains and providers, so ONE per-instance concurrency cap protects them for MCP, the Developer API
 * and any later surface together (best effort, never a correctness rule). A surface may add its own budget (e.g. per account),
 * consulted once a slot is granted (see `simulationAdmission`).
 */
import { refusalReason, routeRefusalsFor } from '../domain/route-refusals.ts';
import type { PreviewPlan, SimulationView } from '../mcp/simulation.ts';
import { previewPlan, projectBitcoinOriginQuote, projectJupiterMarketQuote, projectSimulation } from '../mcp/simulation.ts';
import { isBitcoinOriginBridge } from '../engine/strategy-spec';
import type { McpRuntime as EngineRuntime } from '../mcp/runtime.ts';
import type { Composition } from '../engine/strategy-engine';
import { PlatformRefusal, refuse } from './refusal.ts';
import { batchPaymentViews, composeSingleStep, composeWorkflowOrRefuse } from './strategy.ts';
import type { NetworkScope } from '../domain/network-scope';
import { networkScope } from '../server/network-scope.ts';
import { operationWalletAddress, resolveOperationWallet } from '../domain/wallet-inventory.ts';
import type { WalletRef } from './handoff-store.ts';
import { routerNetworkOf } from '../domain/router-authoring.ts';
import { bestPreparedBridge, certifiedBridgeCandidates, stopsBridgeSelection } from '../domain/bridge-selection.ts';
import { isBitcoinOriginBridgeNode, parseBitcoinAddress, readBitcoinOriginBridge, UNIVERSAL_QUOTE_SUBJECTS, universalNetworkOfChain, validateUniversalBridgeWorkflow,
  type SemanticWorkflow, type UniversalRoutingProvider } from '@defi-workflow-engine/workflow-contracts';

/**
 * P0 catalog reliability (P0-E): three simultaneous read-only MCP simulations (an Arbitrum swap, a Base → Arbitrum bridge and a Base Aave supply)
 * met a cap of 2 slots per instance that refused the third at once with SIMULATION_BUSY, although alone it took ~5.7 s. A slot here is a wait on
 * the API (remote mode) or on the embedded backend, whose own previews are paced per flow and coalesced when identical (backend/app.ts), so:
 * - the default cap is 4 per instance, configurable with `FLOFI_SIMULATION_CONCURRENCY` (1–16; anything else keeps the default);
 * - a request that finds every slot taken waits in a short FIFO (at most `FLOFI_SIMULATION_WAIT_MS`, default 5 s, 0–15 s; at most 8 waiting)
 *   and is refused with SIMULATION_BUSY only when no slot frees in time or the queue is full.
 * The caller's own budget (e.g. MCP's per-account hourly limit) is consulted once a slot is granted when one is free at once, and BEFORE queueing
 * otherwise, so a caller whose budget is spent never occupies a waiting seat (a queued request that then times out with BUSY has spent one unit).
 * A caller whose own request ends while it waits (`options.signal`, e.g. the MCP request budget) leaves the queue at once and spends nothing.
 */
export const MAX_CONCURRENT_SIMULATIONS = 4;
export const SIMULATION_SLOT_WAIT_MS = 5_000;
const MAX_WAITING_SIMULATIONS = 8;
type Env = Readonly<Record<string, string | undefined>>;
const bounded = (raw: string | undefined, minimum: number, maximum: number, fallback: number) =>
  raw !== undefined && /^[0-9]{1,6}$/.test(raw) && Number(raw) >= minimum && Number(raw) <= maximum ? Number(raw) : fallback;
/** This instance's simulation admission: concurrent slots and the longest wait for one. */
export function simulationAdmission(env: Env = process.env): { readonly slots: number; readonly waitMs: number } {
  return { slots: bounded(env.FLOFI_SIMULATION_CONCURRENCY, 1, 16, MAX_CONCURRENT_SIMULATIONS), waitMs: bounded(env.FLOFI_SIMULATION_WAIT_MS, 0, 15_000, SIMULATION_SLOT_WAIT_MS) };
}
let activeSimulations = 0;
const waitingForSlot: (() => void)[] = [];
/** Simulations running in this instance right now (all surfaces). */
export const activeSimulationCount = () => activeSimulations;
/** Requests waiting for a simulation slot right now. */
export const waitingSimulationCount = () => waitingForSlot.length;
type Admission = 'GRANTED' | 'SIMULATION_BUSY' | 'SIMULATION_RATE_LIMITED' | 'SIMULATION_CANCELLED';
/** Takes a slot (now, or after a bounded wait) and consults the caller's budget; on any answer but GRANTED no slot is held. */
async function admitSimulation(budget: PreviewOptions['budget'], signal: AbortSignal | undefined): Promise<Admission> {
  if (signal?.aborted) return 'SIMULATION_CANCELLED';
  const { slots, waitMs } = simulationAdmission();
  if (activeSimulations < slots && !waitingForSlot.length) {
    activeSimulations++;
    let allowed: boolean;
    try { allowed = !budget || await budget(); } catch (error) { releaseSimulationSlot(); throw error; }
    if (signal?.aborted) { releaseSimulationSlot(); return 'SIMULATION_CANCELLED'; }
    if (!allowed) { releaseSimulationSlot(); return 'SIMULATION_RATE_LIMITED'; }
    return 'GRANTED';
  }
  if (waitMs === 0 || waitingForSlot.length >= MAX_WAITING_SIMULATIONS) return 'SIMULATION_BUSY';
  if (budget && !await budget()) return 'SIMULATION_RATE_LIMITED';
  if (signal?.aborted) return 'SIMULATION_CANCELLED';
  // Review fix: the budget await can take a database round trip. Everything seen before it is re-checked after it: a slot that freed meanwhile is
  // taken at once (nobody would ever hand it to a waiter otherwise), and the waiting bound is enforced on the queue as it is now.
  const now = simulationAdmission();
  if (activeSimulations < now.slots && !waitingForSlot.length) { activeSimulations++; return 'GRANTED'; }
  if (waitingForSlot.length >= MAX_WAITING_SIMULATIONS) return 'SIMULATION_BUSY';
  return new Promise<Admission>(resolve => {
    const leaveQueue = () => { const at = waitingForSlot.indexOf(grant); if (at >= 0) waitingForSlot.splice(at, 1); clearTimeout(timer); signal?.removeEventListener('abort', cancelled); };
    const grant = () => { leaveQueue(); activeSimulations++; resolve('GRANTED'); };
    const cancelled = () => { leaveQueue(); resolve('SIMULATION_CANCELLED'); };
    const timer = setTimeout(() => { leaveQueue(); resolve('SIMULATION_BUSY'); }, waitMs);
    signal?.addEventListener('abort', cancelled, { once: true });
    waitingForSlot.push(grant);
    dispatchWaiters();
  });
}
/** Hands every free slot to the next waiter (first come, first served): waiters exist only while every slot is taken. */
function dispatchWaiters(): void {
  while (activeSimulations < simulationAdmission().slots && waitingForSlot.length) waitingForSlot[0]!();
}
function releaseSimulationSlot(): void {
  activeSimulations--;
  // The next waiters take the freed slots (first come, first served) while the cap allows it.
  dispatchWaiters();
}

export type PreviewRequest = { readonly strategy: unknown; readonly workflowHash: string; readonly simulationSubject?: string;
  readonly simulationSubjects?: Partial<Record<'evm' | 'solana', string>> };
export type PreviewOptions = { readonly budget?: () => Promise<boolean>;
  /** Verified wallets for which this caller may read balances. They authorize no financial action. */
  readonly simulationWallets?: readonly WalletRef[] | (() => Promise<readonly WalletRef[]>);
  /** The caller's own request ended (P0-E review): a queued preview leaves the queue and a multi-step preview starts no further step. */
  readonly signal?: AbortSignal;
  /** BUILD-FLOFI-MAINNET-PRODUCT-001: the caller's network scope (default: this server's). */
  readonly scope?: NetworkScope };
export type SimulationPreview = { readonly composition: Composition; readonly plan: PreviewPlan; readonly view: SimulationView;
  /** The public account whose balances the preview read, or null when the flow reads none. Never an owner or an authorization. */
  readonly simulationSubject: string | null };

type WalletSubject = Exclude<PreviewPlan['subject'], 'NONE'>;
const subjectEcosystem = (subject: WalletSubject) => subject === 'SOLANA' ? 'solana' as const : 'evm' as const;
async function linkedSubject(subject: WalletSubject, wallets: PreviewOptions['simulationWallets']) {
  const ns = subject === 'SOLANA' ? 'solana' : 'eip155';
  const available = typeof wallets === 'function' ? await wallets() : wallets ?? [];
  return resolveOperationWallet(subjectEcosystem(subject), available.filter(wallet => wallet.namespace === ns).map(wallet => wallet.address));
}
const requiredSubjectCode = (subject: WalletSubject) => subject === 'SOLANA' ? 'SOLANA_WALLET_REQUIRED' : 'EVM_WALLET_REQUIRED';

type SubjectBinding = { readonly address: string | null; readonly source: WorkflowStepPreview['subjectSource'] };
async function previewSubject(plan: PreviewPlan, request: PreviewRequest, options: PreviewOptions, multi: boolean): Promise<SubjectBinding> {
  const required = plan.subject;
  if (required === 'NONE') return { address: null, source: 'NONE' };
  const ecosystem = subjectEcosystem(required), explicit = request.simulationSubjects?.[ecosystem];
  const supplied = explicit ?? request.simulationSubject;
  const address = operationWalletAddress(ecosystem, supplied);
  if (address) return { address, source: 'REQUEST' };
  const oppositeJupiterSubject = plan.flow === 'jupiter-swap' && operationWalletAddress('evm', supplied) !== null;
  if (explicit !== undefined || !multi && supplied !== undefined && !oppositeJupiterSubject) return refuse('SIMULATION_SUBJECT_INVALID');
  const linked = await linkedSubject(required, options.simulationWallets);
  if (linked.kind === 'RESOLVED') return { address: linked.address, source: 'ACCOUNT_WALLET' };
  if (plan.flow === 'jupiter-swap') return { address: null, source: 'PUBLIC_QUOTE_SUBJECT' };
  return refuse(requiredSubjectCode(required));
}

/**
 * Refusals: the composition's own code (with issues), `SIMULATE_ONE_STEP_AT_A_TIME`, the preview plan's code (e.g.
 * `SIMULATION_LOCAL_FORK_ONLY`), `SIMULATION_SUBJECT_INVALID`, `SIMULATION_BUSY`, `SIMULATION_RATE_LIMITED` (the caller's budget),
 * or the flow's own classified code. A workflow with a Batch Payment is `SIMULATION_REQUIRES_OWNER_BROWSER` (review DEV-BP-4, as MCP reports it): the batch
 * is simulated only as the one atomic batch of the owner's own wallet at FloFi's signing surface, never one payment at a time.
 */
export async function simulatePreview(runtime: EngineRuntime, request: PreviewRequest, options: PreviewOptions = {}): Promise<SimulationPreview> {
  const c = composeSingleStep(request.strategy, request.workflowHash, 'SIMULATE_ONE_STEP_AT_A_TIME', options.scope ?? networkScope(), 'SIMULATION_REQUIRES_OWNER_BROWSER');
  const plan = previewPlan(c.strategy);
  if ('code' in plan) return refuse(plan.code);
  const binding = await previewSubject(plan, request, options, false);
  return previewBoundStep(runtime, c, plan, binding, request, options);
}

/** BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): a FloFi account and the external UniSat address it durably linked on FloFi (read server-side, never a request value). */
export type BitcoinOriginWallet = { readonly account: string; readonly address: string };
export type BitcoinOriginPreview = { readonly composition: Composition; readonly flow: 'bitcoin-transfer'; readonly view: SimulationView;
  /** The account's own linked UniSat address the quote was computed for (its public UTXOs). Never an owner proof or an authorization. */
  readonly simulationSubject: string };
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): a genuine read-only quote of ONE Bitcoin-origin conversion for the account's own linked UniSat wallet: the
 * `bitcoin-transfer` flow's Bitcoin-origin Simulate (`bridgeSimulate`, the existing `btcx-` coordinator: Relay's live quote for that address, then FloFi's
 * deposit plan and its Bitcoin network fee) through the runtime's preview, on per-call storage: nothing is stored, reserved, signed or sent, and the result
 * cannot be authorized. The source address comes only from `wallet` (the surface's server-side read of the account's link); a request's
 * `simulationSubject` is refused. Exact amounts only (the composed strategy's sats): a percentage, half or MAX is chosen in FloFi.
 *
 * Refusals: the composition's own code; `SIMULATION_SUBJECT_INVALID`; `BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED` (the deployment's switch, read before anything
 * else); `SIMULATION_REQUIRES_OWNER_BROWSER` with `unlinked` when the account has no linked UniSat wallet; `UNIVERSAL_DESTINATION_WALLET_REQUIRED`;
 * `SIMULATION_BUSY` / `SIMULATION_RATE_LIMITED`; or the flow's own classified code.
 */
export async function simulateBitcoinOriginPreview(runtime: EngineRuntime, request: PreviewRequest, wallet: BitcoinOriginSubject['wallet'],
  options: PreviewOptions & { readonly unlinked?: Readonly<Record<string, unknown>> } = {}): Promise<BitcoinOriginPreview> {
  const c = composeSingleStep(request.strategy, request.workflowHash, 'SIMULATE_ONE_STEP_AT_A_TIME', options.scope ?? networkScope(), 'SIMULATION_REQUIRES_OWNER_BROWSER');
  // The source is never a request value: only the account's own linked wallet.
  if (request.simulationSubject !== undefined) return refuse('SIMULATION_SUBJECT_INVALID');
  return previewBitcoinOriginStep(runtime, c, request, { wallet, unlinked: options.unlinked ?? {} }, options);
}
/** How a surface previews a Bitcoin-origin step: the server-side read of the account's linked wallet, and the extras of its refusal when there is none. */
export type BitcoinOriginSubject = { readonly wallet: () => Promise<BitcoinOriginWallet | null>; readonly unlinked: Readonly<Record<string, unknown>> };
/** One composed Bitcoin-origin step's quote (single step, or the first step of a workflow preview); the source address only from `subject.wallet`. */
async function previewBitcoinOriginStep(runtime: EngineRuntime, c: Composition, request: PreviewRequest, subject: BitcoinOriginSubject,
  options: PreviewOptions): Promise<BitcoinOriginPreview> {
  const nodes = (c.workflow as SemanticWorkflow).nodes.filter(isBitcoinOriginBridgeNode);
  if (!isBitcoinOriginBridge(c.strategy) || nodes.length !== 1) return refuse('SIMULATION_REQUIRES_OWNER_BROWSER', subject.unlinked);
  // The deployment's activation switch (operator-held); unknown here (a flow that is off answers no `info`) leaves the decision to the flow, which refuses too.
  const info = runtime.info ? await runtime.info('bitcoin-transfer') : null;
  if (info && info.bitcoinOriginBridge !== true) return refuse('BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED');
  const owner = await subject.wallet();
  if (!owner || !/^acct_[0-9a-f]{32}$/.test(owner.account) || parseBitcoinAddress(owner.address)?.type !== 'P2WPKH')
    return refuse('SIMULATION_REQUIRES_OWNER_BROWSER', subject.unlinked);
  const fields = readBitcoinOriginBridge(nodes[0]!);
  let recipient: string;
  if (fields.recipient === 'CONNECTED_DESTINATION_WALLET' || fields.recipient === 'CONNECTED_OWNER') {
    // The quote's recipient only (Relay quotes to an address): an explicit read-only subject of the destination ecosystem, or the account's linked wallet.
    const destination: WalletSubject = universalNetworkOfChain(fields.destinationChain)?.ecosystem === 'SOLANA' ? 'SOLANA' : 'EVM';
    const explicit = request.simulationSubjects?.[subjectEcosystem(destination)];
    if (explicit !== undefined) recipient = operationWalletAddress(subjectEcosystem(destination), explicit) ?? refuse('SIMULATION_SUBJECT_INVALID');
    else {
      const linked = await linkedSubject(destination, options.simulationWallets);
      if (linked.kind !== 'RESOLVED') return refuse('UNIVERSAL_DESTINATION_WALLET_REQUIRED');
      recipient = linked.address;
    }
  } else recipient = fields.recipient;
  const admission = await admitSimulation(options.budget, options.signal);
  if (admission !== 'GRANTED') return refuse(admission);
  let preview;
  try {
    preview = await runtime.preview('bitcoin-transfer', [owner.account, { owner: owner.address, destinationChain: fields.destinationChain, outputAsset: fields.outputAsset,
      amount: { kind: 'SATS', sats: fields.amountSats }, recipient, slippageBps: fields.slippageBps }], undefined, options.signal);
  } finally { releaseSimulationSlot(); }
  if (!preview.ok) return refuse(preview.code);
  const view = projectBitcoinOriginQuote(preview.value, { account: owner.account, owner: owner.address, destinationChain: fields.destinationChain,
    amountSats: fields.amountSats, recipient });
  return { composition: c, flow: 'bitcoin-transfer', view, simulationSubject: owner.address };
}

// The runtime owns the full adapter record. Selection reads only these shared preview fields.
type BridgePreview = {
  format: string; workflow: SemanticWorkflow; provenance: string; owner: string; phase: string;
  authorization: unknown; attempts: readonly unknown[];
  review: { recipient: string; selection: { selected: UniversalRoutingProvider }; intent: { slippageBps: number };
    expiresAt: string; route: { minimumOutput: string } };
};

// Compare inside the existing admission slot. Keep the authored composition and its hash intact.
// This helper performs read-only simulations. Only the runner can bind a pending step.
async function previewBridge(runtime: EngineRuntime, workflow: SemanticWorkflow, owner: string, signal?: AbortSignal) {
  const candidates = certifiedBridgeCandidates(workflow);
  const network = candidates[0] && routerNetworkOf(candidates[0].workflow);
  if (!network || !runtime.info) return null;
  const universal = 'crosschain-universal';
  const router = network === 'mainnet' ? 'crosschain-router' : `crosschain-router-${network}` as const;
  const [sourceMode, routerMode, sourceInfo, routerInfo] = await Promise.all([
    runtime.mode(universal), runtime.mode(router), runtime.info(universal), runtime.info(router),
  ]);
  if (!sourceMode || sourceMode === 'off' || sourceMode !== routerMode || !sourceInfo?.executionEnabled || !routerInfo?.executionEnabled) return null;
  const fields = validateUniversalBridgeWorkflow(workflow);
  const routes = [...fields.providers.includes('relay') ? [{ provider: 'relay' as const, workflow }] : [], ...candidates];
  const prepared: { flow: PreviewPlan['flow']; review: BridgePreview['review']; record: BridgePreview }[] = [];
  if (signal?.aborted) return refuse('SIMULATION_CANCELLED');
  const results = await Promise.allSettled(routes.map(async candidate => {
    const flow = candidate.provider === 'relay' ? universal : router;
    return { candidate, flow, result: await runtime.preview(flow, [candidate.workflow, owner], undefined, signal) } as const;
  }));
  let failure: { code: string; refusals?: unknown } | undefined;
  for (const answer of results) {
    if (signal?.aborted) return refuse('SIMULATION_CANCELLED');
    if (answer.status === 'rejected') throw answer.reason;
    const { candidate, flow, result } = answer.value;
    if (!result.ok) {
      if (stopsBridgeSelection(result.code)) return refuse(result.code);
      if (!failure || /TIMEOUT|DEADLINE_EXCEEDED/.test(result.code)) failure = result;
      continue;
    }
    const record = result.value as BridgePreview;
    if (record?.format !== (flow === universal ? 'flofi.universal-bridge-run.v1' : 'flofi.router-run.v1') ||
        record.provenance !== (sourceMode === 'live' ? 'PUBLIC_MAINNET' : 'MOCKED') ||
        record.owner !== owner || record.phase !== 'PREPARED' || record.authorization !== null || record.attempts.length ||
        record.review.recipient !== (fields.recipient === 'CONNECTED_OWNER' ? owner : fields.recipient) ||
        record.review.selection.selected !== candidate.provider || JSON.stringify(record.workflow) !== JSON.stringify(candidate.workflow))
      return refuse('UNIVERSAL_REVIEW_CHANGED');
    prepared.push({ flow, review: record.review, record });
  }
  const winner = bestPreparedBridge(workflow, prepared, Date.now());
  if (!winner) {
    const code = failure?.code ?? 'UNIVERSAL_NO_EXECUTABLE_ROUTE';
    const refusals = routeRefusalsFor(code, failure?.refusals);
    return refuse(code, refusals ? { providerRefusals: refusals, reason: refusalReason(refusals) } : {});
  }
  return winner;
}

export async function selectPendingBridge(runtime: EngineRuntime, composition: Composition, owner: string) {
  const admission = await admitSimulation(undefined, undefined);
  if (admission !== 'GRANTED') return refuse(admission);
  try { return await previewBridge(runtime, composition.workflow as SemanticWorkflow, owner); }
  finally { releaseSimulationSlot(); }
}

async function previewBoundStep(runtime: EngineRuntime, c: Composition, plan: PreviewPlan, binding: SubjectBinding,
  request: PreviewRequest, options: PreviewOptions): Promise<SimulationPreview> {
  let destination: string | null = null;
  if (plan.destinationSubject) {
    const explicit = request.simulationSubjects?.[subjectEcosystem(plan.destinationSubject)];
    if (explicit !== undefined) {
      destination = operationWalletAddress(subjectEcosystem(plan.destinationSubject), explicit);
      if (!destination) return refuse('SIMULATION_SUBJECT_INVALID');
    } else {
      const linked = await linkedSubject(plan.destinationSubject, options.simulationWallets);
      if (linked.kind !== 'RESOLVED') return refuse('UNIVERSAL_DESTINATION_WALLET_REQUIRED');
      destination = linked.address;
    }
  }
  const admission = await admitSimulation(options.budget, options.signal);
  if (admission !== 'GRANTED') return refuse(admission);
  const quote = binding.source === 'PUBLIC_QUOTE_SUBJECT', subject = binding.address;
  let preview;
  try {
    if (plan.flow === 'crosschain-universal' && plan.subject === 'EVM' && subject && !destination) {
      const winner = await previewBridge(runtime, c.workflow as SemanticWorkflow, subject, options.signal);
      if (winner) {
        const view = projectSimulation(winner.flow, winner.record);
        // The adapter's manifest commits to the projected hash, not the authored Universal step.
        return { composition: c, plan: { ...plan, flow: winner.flow }, simulationSubject: subject,
          view: winner.flow === plan.flow ? view : { ...view, canonicalArtifacts: null } };
      }
    }
    preview = quote ? await runtime.preview(plan.flow, [c.workflow, UNIVERSAL_QUOTE_SUBJECTS.SOLANA], 'QUOTE', options.signal)
      : await runtime.preview(plan.flow, subject ? [c.workflow, subject, ...destination ? [destination] : []] : [c.workflow], undefined, options.signal);
  } finally { releaseSimulationSlot(); }
  if (!preview.ok) {
    // BUILD-FLOFI-POST-257-HOTFIX-001 (P1-5): the code is unchanged; a Router no-route also says why per provider, and the one reason to tell a person.
    const refusals = routeRefusalsFor(preview.code, (preview as { refusals?: unknown }).refusals);
    return refuse(preview.code, refusals ? { providerRefusals: refusals, reason: refusalReason(refusals) } : {});
  }
  return { composition: c, plan, view: quote ? projectJupiterMarketQuote(preview.value) : projectSimulation(plan.flow, preview.value), simulationSubject: subject };
}

export type WorkflowStepPreview = { readonly index: number; readonly workflowHash: string; readonly flow: string | null;
  readonly state: 'SIMULATED' | 'AWAITING_PRODUCER_SETTLEMENT' | 'NOT_COMPLETED' | 'FAILED'; readonly code: string | null;
  readonly amountFrom: readonly number[]; readonly simulationSubject: string | null; readonly subjectSource: 'REQUEST' | 'PUBLIC_QUOTE_SUBJECT' | 'ACCOUNT_WALLET' | 'NONE';
  readonly view: SimulationView | null };
/**
 * Preview an entire canonical sequence without asking the caller to manually split it. Every supported step uses its real flow
 * preview, with the same shared admission controls. These calls read today's state: a dependent step may lack the balance that a
 * preceding transaction will deliver. That is reported as pending settlement, never fabricated as a successful simulation. The
 * durable workflow runner re-simulates the exact received amount after reconciliation and before the next Manifest/signature.
 */
export async function simulateWorkflowPreview(runtime: EngineRuntime, request: PreviewRequest,
  options: PreviewOptions & {
    /**
     * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): a surface that holds the account's linked UniSat wallet quotes a Bitcoin-origin step with it
     * (`simulateBitcoinOriginPreview`'s rules; a request's `simulationSubject` belongs to the other steps and is never its source). Absent: such a step
     * is NOT_COMPLETED (SIMULATION_REQUIRES_OWNER_BROWSER), as before.
     */
    readonly bitcoinOrigin?: BitcoinOriginSubject } = {}) {
  const workflow = composeWorkflowOrRefuse(request.strategy, request.workflowHash, options.scope ?? networkScope());
  const steps: WorkflowStepPreview[] = [];
  let budget: Promise<boolean> | undefined;
  const consumeBudget = options.budget;
  const stepOptions = { ...options, ...consumeBudget ? { budget: () => budget ??= consumeBudget() } : {} };
  const batchLeg = (index: number) => (workflow.batches ?? []).some(b => b.from <= index && index <= b.to);
  for (const [index, composition] of workflow.steps.entries()) {
    // The caller's request ended: no further step is started (its answer has already been given).
    if (options.signal?.aborted) return refuse('SIMULATION_CANCELLED');
    const dependencies = workflow.bindings.filter(b => b.step === index).map(b => b.amountFrom);
    // KAN-20: a Batch Payment's leg is never previewed on its own, whatever its network (a Solana leg is a transfer that alone previews on
    // `solana-transfer`): NOT_COMPLETED, SIMULATION_REQUIRES_OWNER_BROWSER, exactly as an EVM leg's own preview plan already answers.
    if (batchLeg(index)) {
      steps.push({ index, workflowHash: composition.workflowHash, flow: null, state: 'NOT_COMPLETED', code: 'SIMULATION_REQUIRES_OWNER_BROWSER', amountFrom: dependencies,
        simulationSubject: null, subjectSource: 'NONE', view: null });
      continue;
    }
    const plan = previewPlan(composition.strategy);
    let binding: SubjectBinding = { address: null, source: 'NONE' };
    try {
      if (options.bitcoinOrigin && isBitcoinOriginBridge(composition.strategy)) {
        const quoted = await previewBitcoinOriginStep(runtime, composition, request, options.bitcoinOrigin, stepOptions);
        binding = { address: quoted.simulationSubject, source: 'ACCOUNT_WALLET' };
        steps.push({ index, workflowHash: composition.workflowHash, flow: quoted.flow, state: 'SIMULATED', code: null, amountFrom: dependencies,
          simulationSubject: binding.address, subjectSource: binding.source, view: quoted.view });
        continue;
      }
      if ('code' in plan) throw new PlatformRefusal(plan.code);
      binding = await previewSubject(plan, request, stepOptions, true);
      const preview = await previewBoundStep(runtime, composition, plan, binding, request, stepOptions);
      const marketOnly = binding.source === 'PUBLIC_QUOTE_SUBJECT';
      steps.push({ index, workflowHash: composition.workflowHash, flow: preview.plan.flow, state: marketOnly ? 'NOT_COMPLETED' : 'SIMULATED',
        code: marketOnly ? 'SOLANA_WALLET_REQUIRED' : null, amountFrom: dependencies,
        simulationSubject: binding.address, subjectSource: binding.source, view: preview.view });
    } catch (cause) {
      const code = cause instanceof PlatformRefusal || cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? (cause as Error).message : 'SIMULATION_UNAVAILABLE';
      if (code === 'SIMULATION_BUSY' || code === 'SIMULATION_RATE_LIMITED' || code === 'SIMULATION_CANCELLED') return refuse(code);
      // The whole request's deadline (or its client leaving) ends the preview: the caller answers it, no later step is started.
      if (code === 'MCP_REQUEST_TIMEOUT' || code === 'MCP_REQUEST_CANCELLED') throw cause;
      const awaiting = dependencies.length > 0 && /INSUFFICIENT|BALANCE|NO_COLLATERAL|COLLATERAL_REQUIRED/.test(code);
      // BUILD-FLOFI-E2E-RELIABILITY-001 (MCP review): a step whose read ran out of time did not fail — it did not finish.
      const unfinished = /^(MCP_UPSTREAM_TIMEOUT|CLOUD_PREVIEW_TIMEOUT|CLOUD_API_DEADLINE_EXCEEDED|UNIVERSAL_DESTINATION_WALLET_REQUIRED|SOLANA_WALLET_REQUIRED|EVM_WALLET_REQUIRED|SIMULATION_REQUIRES_OWNER_BROWSER)$/.test(code);
      steps.push({ index, workflowHash: composition.workflowHash, flow: 'flow' in plan ? plan.flow : null,
        state: awaiting ? 'AWAITING_PRODUCER_SETTLEMENT' : unfinished ? 'NOT_COMPLETED' : 'FAILED', code, amountFrom: dependencies,
        simulationSubject: binding.address, subjectSource: binding.source, view: null });
    }
  }
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (review MCP-2, MCP-6): a Batch Payment's legs are never previewed one payment at a time (each is
  // NOT_COMPLETED, SIMULATION_REQUIRES_OWNER_BROWSER); additively, the result names the batch and how it is simulated: as ONE atomic batch with the owner's
  // own wallet at FloFi's signing surface, every payment and its fees together. `executionSimulation` keeps its published value for every workflow.
  const batchPayments = batchPaymentViews(workflow);
  return { workflowHash: workflow.workflowHash, fundsClass: workflow.fundsClass, stepCount: workflow.steps.length, steps,
    status: steps.every(step => step.state === 'SIMULATED') ? 'STEP_PREVIEWS_AVAILABLE' as const : 'INCOMPLETE' as const,
    executionSimulation: 'FRESH_PER_STEP_AFTER_PREVIOUS_RECONCILIATION' as const,
    ...batchPayments.length ? { batchPayments, batchSimulation: 'ONE_ATOMIC_BATCH_WITH_THE_OWNER_WALLET_AT_SIGNING' as const } : {},
    authorizable: false as const, persisted: false as const };
}

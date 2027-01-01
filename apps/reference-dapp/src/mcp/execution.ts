// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-MCP-002: what owner-wallet execution a composed strategy can have, and whether this deployment lets an MCP client hand
 * it to its owner. Four independent facts, always reported:
 *
 *   supportedByCode        an existing FloFi flow executes this workflow with the owner's wallet (execution capability registry
 *                          + flow mapping + execution plan; BUILD-CHAT-E2E-001: a sequence whose every step has a flow is SEQUENTIAL)
 *   enabledByDeployment    the flow is enabled here (`mode`), and its own owner-execution switch is on (`info.executionEnabled`)
 *   enabledByPolicy        the MCP handoff policy allows these funds: test funds (FLOFI_MCP_HANDOFF_TEST_FUNDS, default enabled)
 *                          and each mainnet network explicitly (FLOFI_MCP_HANDOFF_MAINNET_NETWORKS, default none); an agent
 *                          capability whose rollout awaits owner approval (`domain/agent-rollout.ts`) is refused on every surface
 *   demonstratedEvidence   what the registry records as demonstrated — reported, never a gate
 *
 * A handoff is allowed only when the first three hold; the reason is the first failing gate. Mainnet is disabled by POLICY only:
 * nothing here, in the schemas or in the database is testnet-specific, so enabling a mainnet network is configuration plus
 * evidence. Nothing here authorizes anything: the owner still proves the wallet, re-simulates, reviews and signs in FloFi.
 */
import type { EvidenceMaturity, ExecutionEnvironment } from '@defi-workflow-engine/action-registry';
import { ETHEREUM_ROUTER_NETWORKS } from '@defi-workflow-engine/action-registry';
import type { FlowName } from '../../backend/flows.ts';
import { destinationNetworkFacts, NETWORKS, reviewComposition, type Composition, type WorkflowComposition } from '../engine/strategy-engine';
import { DESTINATION_ONLY_NETWORK_IDS, isBitcoinOriginBridge, isDestinationOnlyNetwork, NETWORK_IDS, type DestinationNetworkId, type NetworkId, type StrategyAction, type StrategySpec } from '../engine/strategy-spec';
import { agentRolloutAllows, type PendingAgentCapability } from '../domain/agent-rollout';
import { delegableByCode } from '../workflow-runs/authorization-plan.ts';
import type { McpRuntime } from './runtime.ts';
import { strategyFlow } from './simulation.ts';
import { scopeOfEnv } from '../domain/network-scope';

type Env = Readonly<Record<string, string | undefined>>;
/** Composition semantics of handoffs. A handoff created under another version is re-verified and goes STALE if it no longer reproduces. */
export const ENGINE_VERSION = 'flofi-engine-2';
// Only newly proposed sequences may resolve a BEST bridge to a provider-specific step.
export const BEST_BRIDGE_ENGINE_VERSION = 'flofi-engine-2+best-bridge.1';
/** Flows that expose `info.executionEnabled` (a separate owner-execution switch). Kept equal to `backend/flows.ts` by a test. */
export const FLOWS_WITH_EXECUTION_SWITCH: readonly FlowName[] = Object.freeze(['solana-devnet-swap', 'jupiter-swap', 'orca-liquidity', 'meteora-liquidity-mainnet', 'uniswap-liquidity',
  'robinhood-transfer',
  'crosschain-router', 'crosschain-router-testnet', 'pix-payment',
  // BUILD-RH-002: the Robinhood Chain bridge routes (owner execution needs the Robinhood real-funds approval).
  'crosschain-router-base-to-robinhood', 'crosschain-router-robinhood-to-base', 'crosschain-router-arbitrum-to-robinhood', 'crosschain-router-robinhood-to-arbitrum',
  'robinhood-liquidity',
  // BUILD-BASE-001: Base mainnet liquidity (Base real-funds approval) and the Router's Arbitrum One → Base route (Router approval).
  'base-liquidity', 'arbitrum-liquidity', 'ethereum-liquidity', 'crosschain-router-arbitrum-to-base',
  ...ETHEREUM_ROUTER_NETWORKS.map(route => `crosschain-router-${route}` as const),
  // BUILD-CROSSCHAIN-UNIVERSAL-001: the universal router (its own real-funds owner-execution approval).
  'crosschain-universal',
  // The Solana Devnet composition exposes the same switch; no MCP strategy plans it (MCP integration is deferred).
  'solana-devnet-composition',
  // Orca liquidity on Solana mainnet-beta uses its existing real-funds execution switch.
  'orca-liquidity-mainnet',
  // BUILD-SOLANA-TRANSFER-UX-001: Solana transfers (mainnet real-funds opt-in; Devnet execution switch).
  'solana-transfer', 'solana-devnet-transfer',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Solana lending, each protocol with its own real-funds owner-execution approval.
  'kamino-lending', 'jupiter-lend',
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perps exposes the same switch; no MCP strategy plans it (Perps is not exposed through MCP).
  'jupiter-perps',
  // BUILD-BITCOIN-WALLET-003: native BTC transfers require the canonical wallet service execution switch.
  'bitcoin-transfer']);

/**
 * Review findings that are not defects but the owner's own pre-execution steps in FloFi: every executable flow quotes, simulates
 * and reviews before anything can be signed (the linter BLOCKs execution until then; the capability registry needs the runtime
 * facts the flow measures at Simulate). A handoff exists precisely so the owner can do that; any OTHER blocker refuses it.
 */
export const OWNER_PRE_EXECUTION_FINDINGS: ReadonlySet<string> = new Set(['LINTER:ROUTER_ROUTE_REQUIRED', 'LINTER:BRIDGE_QUOTE_REQUIRED',
  'LINTER:SOLANA_SWAP_QUOTE_REQUIRED',
  'LINTER:SUPPLY_SIMULATION_REQUIRED', 'LINTER:SOLANA_LENDING_SIMULATION_REQUIRED', 'LINTER:UNISWAP_LIQUIDITY_SIMULATION_REQUIRED', 'LINTER:SOLANA_LIQUIDITY_SIMULATION_REQUIRED',
  'LINTER:UNQUOTED_EXECUTION_UNAVAILABLE', 'CAPABILITY:RUNTIME_UNAVAILABLE']);
/** The review's BLOCK findings split into the owner's pre-execution steps and genuine blockers. */
export function handoffFindings(composition: Composition) {
  const blocks = reviewComposition(composition).findings.filter(f => f.level === 'BLOCK');
  const pre = blocks.filter(f => OWNER_PRE_EXECUTION_FINDINGS.has(`${f.source}:${f.code}`));
  return { preExecution: [...new Set(pre.map(f => f.code))], blockers: blocks.filter(f => !pre.includes(f)) };
}

export type HandoffPolicy = { readonly ok: true; readonly testFunds: boolean; readonly mainnetNetworks: readonly NetworkId[];
  /** BTC-NATIVE-001: destination-only networks a handoff may deliver to (Bitcoin); absent = none. Listed explicitly like a mainnet. */
  readonly destinationOnly?: readonly DestinationNetworkId[];
  /** Tests only: the approved agent rollouts to evaluate with. Deployments never set it; `AGENT_ROLLOUT_APPROVED` applies. */
  readonly agentRollout?: readonly PendingAgentCapability[] } | { readonly ok: false; readonly code: 'MCP_HANDOFF_POLICY_INVALID' };
/** The MCP handoff policy. Any malformed value disables every handoff (fail closed). */
export function readHandoffPolicy(env: Env): HandoffPolicy {
  const testFunds = env.FLOFI_MCP_HANDOFF_TEST_FUNDS ?? 'enabled';
  if (testFunds !== 'enabled' && testFunds !== 'disabled') return { ok: false, code: 'MCP_HANDOFF_POLICY_INVALID' };
  const listed = (env.FLOFI_MCP_HANDOFF_MAINNET_NETWORKS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  // Only mainnet networks may be listed; a testnet name here is a configuration mistake, not a permission.
  if (!listed.every(n => isDestinationOnlyNetwork(n) || (NETWORK_IDS as readonly string[]).includes(n) && NETWORKS[n as NetworkId].class === 'MAINNET'))
    return { ok: false, code: 'MCP_HANDOFF_POLICY_INVALID' };
  // Use the same effective deployment scope as gateway.ts. Public users can choose every registered mainnet without an operator
  // whitelist; the existing canonical validation, runtime enablement, wallet proof, Manifest and signing remain mandatory.
  // BTC-NATIVE-001: an operational switch for irreversible Bitcoin deliveries handed off by agents and channels (`FLOFI_HANDOFF_BITCOIN=disabled`;
  // default enabled). Any other value disables every handoff, like every malformed policy value.
  const bitcoin = env.FLOFI_HANDOFF_BITCOIN ?? 'enabled';
  if (bitcoin !== 'enabled' && bitcoin !== 'disabled') return { ok: false, code: 'MCP_HANDOFF_POLICY_INVALID' };
  if (scopeOfEnv({ ...process.env, ...env }) === 'PUBLIC_MAINNET') return { ok: true, testFunds: false,
    mainnetNetworks: Object.freeze(NETWORK_IDS.filter(n => NETWORKS[n].class === 'MAINNET')), destinationOnly: Object.freeze(bitcoin === 'enabled' ? [...DESTINATION_ONLY_NETWORK_IDS] : []) };
  return { ok: true, testFunds: testFunds === 'enabled', mainnetNetworks: Object.freeze([...new Set(listed.filter(n => !isDestinationOnlyNetwork(n)) as NetworkId[])]),
    destinationOnly: Object.freeze(bitcoin === 'enabled' ? [...new Set(listed.filter(isDestinationOnlyNetwork))] : []) };
}

export type PlanStep = { readonly index: number; readonly action: StrategyAction | 'supply' | 'borrow' | 'swap'; readonly network: DestinationNetworkId;
  readonly destinationNetwork: DestinationNetworkId | null; readonly nodeIds: readonly string[]; readonly kind: string; readonly protocol: string;
  readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS'; readonly environment: ExecutionEnvironment;
  /** The existing flow that executes this step on its own, and the hash of the step's own IR (what that flow reviews). */
  readonly flow: FlowName | null; readonly workflowHash: string };
/**
 * How the owner executes a workflow. `SINGLE_FLOW`: one action, one existing flow. `COMPOSITE_FLOW`: an existing executor that
 * runs a fixed multi-step shape (the Base Sepolia lending composition). `SEQUENTIAL` (BUILD-CHAT-E2E-001): the workflow run executes
 * the steps in order (step → fresh simulation → Review → signature → execute → reconcile → next), each through its own flow.
 * `NOT_EXECUTABLE`: with its reason.
 */
export type ExecutionPlan = { readonly kind: 'SINGLE_FLOW' | 'COMPOSITE_FLOW' | 'SEQUENTIAL' | 'NOT_EXECUTABLE'; readonly flow: FlowName | null; readonly reason: string | null;
  readonly steps: readonly PlanStep[]; readonly networks: readonly DestinationNetworkId[]; readonly networkEnvironment: ExecutionEnvironment;
  readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS' };

// BTC-NATIVE-001: a destination-only network (Bitcoin) is a mainnet but no account network; the plan's networks are the account networks it uses.
// BUILD-BITCOIN-WALLET-003: a native BTC transfer's own network is Bitcoin Mainnet, a real-funds mainnet (`destinationNetworkFacts`).
// BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: so is a Bitcoin-origin conversion's source: [bitcoin, its destination]; the policy needs both (`policyGate`).
const networksOf = (spec: StrategySpec): DestinationNetworkId[] => spec.action === 'bridge'
  ? [spec.sourceNetwork, ...isDestinationOnlyNetwork(spec.destinationNetwork) ? [] : [spec.destinationNetwork]] : [spec.network];
const fundsOf = (networks: readonly DestinationNetworkId[]) => networks.some(n => destinationNetworkFacts(n).class === 'MAINNET') ? 'REAL_FUNDS' as const : 'TEST_FUNDS' as const;
const environmentOf = (networks: readonly DestinationNetworkId[]): ExecutionEnvironment => networks.some(n => destinationNetworkFacts(n).environment === 'MAINNET') ? 'MAINNET' : 'PUBLIC_TESTNET';

/** The execution plan of a composition: its ordered steps and the existing flow (if any) that executes them with the owner's wallet. */
export function executionPlan(composition: Composition): ExecutionPlan {
  // The editor's authoring-only template node is not a step.
  const spec = composition.strategy, networks = networksOf(spec), financial = composition.steps.filter(s => s.kind !== 'TEMPLATE');
  const base = { networks, networkEnvironment: environmentOf(networks), fundsClass: fundsOf(networks) };
  const flow = spec.action === 'lending_composition' ? 'lending-composition' : strategyFlow(spec);
  const step = (index: number, action: PlanStep['action'], nodeIds: readonly string[], kind: string, protocol: string): PlanStep => ({ index, action,
    network: networks[0]!, destinationNetwork: spec.action === 'bridge' ? spec.destinationNetwork : null, nodeIds, kind, protocol,
    fundsClass: base.fundsClass, environment: base.networkEnvironment, flow, workflowHash: composition.workflowHash });
  if (spec.action === 'lending_composition') {
    const roles = ['supply', 'borrow', 'swap'] as const;
    const steps = composition.steps.map((s, i) => step(i, roles[i] ?? 'swap', [s.nodeId], s.kind, s.protocol));
    return { kind: 'COMPOSITE_FLOW', flow: 'lending-composition', reason: null, steps, ...base };
  }
  const steps = [step(0, spec.action, financial.map(s => s.nodeId), financial[0]?.kind ?? 'OTHER', financial[0]?.protocol ?? '')];
  return flow ? { kind: 'SINGLE_FLOW', flow, reason: null, steps, ...base } : { kind: 'NOT_EXECUTABLE', flow: null, reason: 'OWNER_EXECUTION_NOT_IMPLEMENTED', steps, ...base };
}

/**
 * The plan of a step-list workflow. One step is that step's plan. BUILD-CHAT-E2E-001: several steps are `SEQUENTIAL` when every step has
 * an owner-execution flow. The workflow run (`src/workflow-runs`) then executes them in order, each through its own flow, with its own
 * fresh simulation, Review and wallet signature, and each only after the previous step reconciled. A step without a flow makes the
 * sequence NOT_EXECUTABLE with that step's own reason. BUILD-CROSSCHAIN-UNIVERSAL-001: bound amounts (`bindings`) resolve from the
 * producer step's reconciled received amount in both confirm-each-step and delegated modes (min(cap, received)).
 *
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: `run` plans a ONE-step workflow as a workflow run of that one step (SEQUENTIAL, its step's own
 * flow per step), exactly as the multi-step rule plans each step. Only the Editor's own single-card run asks for it; every other caller (MCP,
 * the Developer API, channels, automations) keeps the one-step plan of its step (SINGLE_FLOW), which is their public contract.
 */
export function workflowPlan(workflow: WorkflowComposition, options: { readonly run?: boolean } = {}): ExecutionPlan {
  if (workflow.steps.length === 1 && !options.run) return executionPlan(workflow.steps[0]!);
  const plans = workflow.steps.map(executionPlan), networks = [...new Set(plans.flatMap(p => p.networks))];
  const steps = plans.map((p, index) => ({ ...p.steps[0]!, index, action: workflow.steps[index]!.strategy.action, nodeIds: p.steps.flatMap(s => s.nodeIds), flow: p.flow }));
  const missing = plans.find(p => !p.flow);
  const reason = missing ? missing.reason ?? 'OWNER_EXECUTION_NOT_IMPLEMENTED' : null;
  return { kind: reason ? 'NOT_EXECUTABLE' : 'SEQUENTIAL', flow: null, reason, steps, networks, networkEnvironment: environmentOf(networks), fundsClass: workflow.fundsClass };
}

type StepFacts = { readonly index: number; readonly flow: FlowName | null; readonly execute: boolean; readonly deploymentEnabled: boolean; readonly reason: string | null };
/** BUILD-CHAT-E2E-001: why each authorization mode of a sequence can or cannot run here (null: it can). */
export type SequenceModes = { readonly confirmEachStep: string | null; readonly delegated: string | null };
export type Gates = {
  readonly supportedByCode: { readonly execute: boolean; readonly plan: ExecutionPlan['kind']; readonly flow: FlowName | null; readonly reason: string | null;
    readonly steps?: readonly StepFacts[]; readonly modes?: SequenceModes };
  readonly enabledByDeployment: { readonly enabled: boolean; readonly flow: FlowName | null; readonly mode: string; readonly executionSwitch: boolean | null;
    readonly mockedHarness: boolean; readonly reason: string | null };
  readonly enabledByPolicy: { readonly enabled: boolean; readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS'; readonly networks: readonly DestinationNetworkId[]; readonly reason: string | null };
  readonly demonstratedEvidence: EvidenceMaturity | 'NONE_DEMONSTRATED';
  readonly handoff: { readonly allowed: boolean; readonly reason: string | null };
};

/** The policy fact alone (pure). */
export function policyGate(plan: ExecutionPlan, policy: HandoffPolicy): Gates['enabledByPolicy'] {
  const facts = { fundsClass: plan.fundsClass, networks: plan.networks };
  if (!policy.ok) return { enabled: false, ...facts, reason: policy.code };
  // Audit A9: implemented agent capabilities stay unavailable to every handoff until the owner approves their rollout.
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step needs its own protocol's rollout (its flow names the protocol).
  if (plan.steps.some(step => !agentRolloutAllows(step.action, step.network, policy.agentRollout,
    step.flow === 'kamino-lending' ? 'kamino' : step.flow === 'jupiter-lend' ? 'jupiter-lend' : undefined)))
    return { enabled: false, ...facts, reason: 'AGENT_ROLLOUT_NOT_APPROVED' };
  for (const network of plan.networks) {
    // BUILD-BITCOIN-WALLET-003: a native BTC transfer (Bitcoin is its own network) needs Bitcoin in the policy, exactly as a delivery to Bitcoin does.
    if (isDestinationOnlyNetwork(network)) { if (!(policy.destinationOnly ?? []).includes(network)) return { enabled: false, ...facts, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' }; }
    else if (NETWORKS[network].class === 'MAINNET') { if (!policy.mainnetNetworks.includes(network)) return { enabled: false, ...facts, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' }; }
    else if (!policy.testFunds) return { enabled: false, ...facts, reason: 'TEST_FUNDS_HANDOFF_DISABLED_BY_POLICY' };
  }
  // BTC-NATIVE-001: an irreversible delivery to a destination-only network (Bitcoin) needs that network in the policy too (the source alone is not enough).
  if (plan.steps.some(step => step.destinationNetwork !== null && isDestinationOnlyNetwork(step.destinationNetwork) && !(policy.destinationOnly ?? []).includes(step.destinationNetwork)))
    return { enabled: false, ...facts, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' };
  return { enabled: true, ...facts, reason: null };
}

// Preflight a registered route before the user supplies financial terms or a recipient.
// Full composition, policy and execution capability checks still run on the actual proposal.
export async function deploymentGate(plan: Pick<ExecutionPlan, 'flow' | 'networks'>, runtime: McpRuntime, bitcoinOrigin: boolean) {
  const cloud = runtime.kind === 'remote' || runtime.kind === 'embedded';
  let enabledByDeployment: Gates['enabledByDeployment'];
  if (!plan.flow) enabledByDeployment = { enabled: false, flow: null, mode: 'NONE', executionSwitch: null, mockedHarness: false, reason: 'NO_EXECUTION_FLOW' };
  else if (!cloud) enabledByDeployment = { enabled: false, flow: plan.flow, mode: 'UNKNOWN_IN_LOCAL_RUNTIME', executionSwitch: null, mockedHarness: false,
    reason: runtime.kind === 'local' ? 'MCP_CLOUD_RUNTIME_REQUIRED' : 'CLOUD_RUNTIME_NOT_CONFIGURED' };
  else {
    const mode = await runtime.mode(plan.flow) ?? 'off', on = mode === 'live' || mode === 'harness';
    const switchable = FLOWS_WITH_EXECUTION_SWITCH.includes(plan.flow);
    const info = on && switchable ? await runtime.info?.(plan.flow) : null;
    const executionSwitch = info?.executionEnabled ?? null;
    // The shared transfer flow is live if either testnet is enabled. Ask the runtime for the requested network too.
    const networkReason = on && plan.flow === 'robinhood-transfer' ? !info?.networks ? 'EXECUTION_NETWORK_UNKNOWN'
      : !plan.networks.every(n => info.networks!.includes(n)) ? 'NETWORK_NOT_ENABLED_IN_DEPLOYMENT' : null
      // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion also needs the deployment's Bitcoin-origin activation switch (operator-held).
      : on && bitcoinOrigin && info?.bitcoinOriginBridge !== true ? 'BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED'
      // BUILD-FLOFI-AVALANCHE-001: nor is a bridge handed off to a network whose owner could not sign for it here.
      : on && plan.networks.some(network => info?.closedDestinations?.sign.includes(network)) ? 'NETWORK_NOT_ENABLED_IN_DEPLOYMENT' : null;
    const reason = !on ? 'FLOW_NOT_ENABLED_IN_DEPLOYMENT' : switchable && executionSwitch === null ? 'EXECUTION_SWITCH_UNKNOWN'
      : switchable && !executionSwitch ? 'OWNER_EXECUTION_NOT_ENABLED_IN_DEPLOYMENT' : networkReason;
    enabledByDeployment = { enabled: reason === null, flow: plan.flow, mode, executionSwitch, mockedHarness: mode === 'harness', reason };
  }
  return enabledByDeployment;
}

/** All four facts for one composition on this deployment. */
export async function evaluateGates(composition: Composition, runtime: McpRuntime, policy: HandoffPolicy): Promise<Gates & { readonly plan: ExecutionPlan }> {
  const plan = executionPlan(composition), review = reviewComposition(composition);
  const implemented = plan.kind !== 'NOT_EXECUTABLE' && review.capability.executionImplementedForOwnerWallet;
  const supportedByCode = { execute: implemented, plan: plan.kind, flow: plan.flow,
    reason: implemented ? null : plan.reason ?? 'OWNER_EXECUTION_NOT_IMPLEMENTED' };
  const enabledByDeployment = await deploymentGate(plan, runtime, isBitcoinOriginBridge(composition.strategy));
  const enabledByPolicy = policyGate(plan, policy);
  const demonstratedEvidence = implemented && review.capability.evidenceCeiling ? review.capability.evidenceCeiling : 'NONE_DEMONSTRATED';
  const reason = supportedByCode.reason ?? enabledByDeployment.reason ?? enabledByPolicy.reason;
  return { plan, supportedByCode, enabledByDeployment, enabledByPolicy, demonstratedEvidence, handoff: { allowed: reason === null, reason } };
}

/**
 * The four facts for a step-list workflow. One step: exactly `evaluateGates` of that step. Several steps (BUILD-CHAT-E2E-001): each step's
 * own facts are reported; the sequence is supported by code when its plan is SEQUENTIAL and every step executes; it is enabled when every
 * step's flow is enabled here; policy covers every network of every step. No sequence evidence is claimed: each step's evidence is its own
 * flow's, and the run records which steps reconciled.
 *
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: `run` evaluates a ONE-step workflow as a workflow run of that step (`workflowPlan` with `run`):
 * the same per-step facts plus the workflow-run gate (WORKFLOW_RUNS_NOT_ENABLED), which a one-step handoff otherwise never consults.
 */
export async function evaluateWorkflowGates(workflow: WorkflowComposition, runtime: McpRuntime, policy: HandoffPolicy,
  options: { readonly run?: boolean } = {}): Promise<Gates & { readonly plan: ExecutionPlan }> {
  if (workflow.steps.length === 1 && !options.run) return evaluateGates(workflow.steps[0]!, runtime, policy);
  const owned = workflowPlan(workflow, options), each = await Promise.all(workflow.steps.map(step => evaluateGates(step, runtime, policy)));
  const steps = each.map((g, index) => ({ index, flow: g.plan.flow, execute: g.supportedByCode.execute, deploymentEnabled: g.enabledByDeployment.enabled,
    reason: g.supportedByCode.reason ?? g.enabledByDeployment.reason }));
  const facts = await runtime.sequences?.() ?? { enabled: false, delegation: null };
  // Confirm each step: every step's own flow executes and is enabled here. Delegated: every step is delegable on this deployment.
  const confirmCode = owned.reason ?? each.find(g => !g.supportedByCode.execute)?.supportedByCode.reason ?? null;
  const confirmDeployment = each.find(g => !g.enabledByDeployment.enabled)?.enabledByDeployment.reason ?? null;
  const delegated = delegableByCode(workflow, facts.delegation);
  const modes: SequenceModes = { confirmEachStep: confirmCode ?? confirmDeployment, delegated: delegated.code };
  // A sequence only a delegated run can execute (confirm blocked for another reason) is still SEQUENTIAL when delegated can run it.
  const plan: ExecutionPlan = owned.kind === 'NOT_EXECUTABLE' && confirmCode !== null && delegated.ok ? { ...owned, kind: 'SEQUENTIAL', reason: null } : owned;
  const codeReason = confirmCode === null || delegated.ok ? null : confirmCode;
  const deploymentReason = !facts.enabled ? 'WORKFLOW_RUNS_NOT_ENABLED' : modes.confirmEachStep !== null && !delegated.ok ? confirmDeployment : null;
  const enabledByPolicy = policyGate(plan, policy);
  const reason = codeReason ?? deploymentReason ?? enabledByPolicy.reason;
  return { plan, supportedByCode: { execute: codeReason === null, plan: plan.kind, flow: null, reason: codeReason, steps, modes },
    enabledByDeployment: { enabled: deploymentReason === null, flow: null, mode: 'PER_STEP', executionSwitch: null, mockedHarness: each.some(g => g.enabledByDeployment.mockedHarness),
      reason: deploymentReason }, enabledByPolicy, demonstratedEvidence: 'NONE_DEMONSTRATED', handoff: { allowed: reason === null, reason } };
}

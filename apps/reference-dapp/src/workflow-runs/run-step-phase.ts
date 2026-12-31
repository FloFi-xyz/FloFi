// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P0 hotfix (E1): where a run's step stands in the shared execution vocabulary (`domain/execution-phase.ts`), derived from the durable run view
 * alone — for the facts a batched bridge adds: its source batch confirmed while its delivery on the destination network is awaited
 * (AWAITING_DESTINATION), or not observed past its fill deadline (OUTCOME_UNKNOWN), and a reconciled step (RECONCILED). Any other state keeps its
 * surface's own words (null). "X of N steps completed" counts reconciled steps only (`workflowProgress`).
 *
 * Presentation only, client-safe (no server import): a phase is never authority, and nothing here signs, submits or retries.
 */
import { bridgeObservationPhase, workflowProgress, type ExecutionPhase } from '../domain/execution-phase';
import { STEP_DELIVERED } from '../domain/delivery-credit';
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';

/** The network a delivery lands on, by CAIP-2 chain (FloFi's EVM mainnets; anything else is shown as its chain id). */
export const networkLabel = (chain: string) => EVM_NETWORKS.of(chain)?.name ?? chain;
type DeliveryLike = { readonly step: number; readonly chain: string; readonly state: string } | null | undefined;
type RunLike = { readonly mode: string | null; readonly steps: readonly { readonly index: number; readonly state: string; readonly code?: string | null }[];
  readonly groups: readonly { readonly steps: readonly [number, number]; readonly chain: string; readonly state: string; readonly delivery?: DeliveryLike }[] };

/**
 * The delivery state the owner is shown for a group's recorded bridge progress. A group held UNCERTAIN for a reason other than "not observed past
 * its fill deadline" (a deposit or fill that disagrees with what was signed, a reorganized source or destination block) is NOT awaiting a delivery:
 * funds may have moved and the run needs attention, so it is shown as not observed (outcome unknown), never as "Waiting for delivery".
 */
export function presentedDeliveryState<S extends string>(group: { readonly state: string; readonly code: string | null }, recorded: S): S | 'NOT_OBSERVED' {
  return recorded === 'AWAITING_DESTINATION' && group.state === 'UNCERTAIN' && group.code !== null && DIVERGED_DELIVERY.test(group.code) ? 'NOT_OBSERVED' : recorded;
}
/** The closed codes of a bridge delivery that disagrees with what was signed (bridge-delivery.ts, across-route.ts). */
const DIVERGED_DELIVERY = /^(BRIDGE_DEPOSIT_EVENT_MISMATCH|ROUTER_SOURCE_REORGANIZED|ROUTER_DESTINATION_REORGANIZED|ROUTER_FILL_[A-Z_]+)$/;
/** The phase of one step, with the network its label names (`{0}`), or null when the step's own state words apply. */
export function runStepPhase(run: RunLike, step: { readonly index: number; readonly state: string; readonly code?: string | null }): { readonly phase: ExecutionPhase; readonly network: string | null } | null {
  if (step.state === 'RECONCILED') return { phase: 'RECONCILED', network: null };
  if (step.state === 'FAILED' && step.code === 'BRIDGE_REFUNDED') return { phase: 'REFUNDED', network: null };
  const observation = step.state === 'UNCERTAIN' ? bridgeObservationPhase(step.code) : null;
  if (observation) return { phase: observation, network: null };
  if (run.mode !== 'USER_FUNDED') return null;
  const group = run.groups.find(g => g.steps[0] <= step.index && step.index <= g.steps[1]);
  const delivery = group?.delivery;
  if (!group || !delivery || delivery.step !== step.index) return null;
  if (delivery.state === 'AWAITING_DESTINATION' && (step.state === 'DELEGATED' || step.state === 'UNCERTAIN')) return { phase: 'AWAITING_DESTINATION', network: networkLabel(delivery.chain) };
  if (delivery.state === 'NOT_OBSERVED' && step.state === 'UNCERTAIN') return { phase: 'OUTCOME_UNKNOWN', network: null };
  return null;
}
/** BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a bridge whose delivery arrived and only settles is not awaited any more. */
const delivered = (run: RunLike, step: number) => { const s = run.steps.find(x => x.index === step); return s?.state === 'UNCERTAIN' && s.code === STEP_DELIVERED; };
/** The group whose source batch is confirmed while its bridge's delivery is awaited: the source and destination networks, else null. */
export function awaitedDelivery(run: RunLike): { readonly source: string; readonly destination: string; readonly step: number } | null {
  const g = run.groups.find(x => x.delivery?.state === 'AWAITING_DESTINATION' && (x.state === 'SUBMITTED' || x.state === 'UNCERTAIN') && !delivered(run, x.delivery.step));
  return g?.delivery ? { source: networkLabel(g.chain), destination: networkLabel(g.delivery.chain), step: g.delivery.step } : null;
}
/** "X of N steps completed": reconciled steps only (never a group, a transaction or a submitted step). */
export function runProgress(run: RunLike): { readonly completed: number; readonly total: number } {
  return workflowProgress(run.steps.map(s => s.state === 'RECONCILED' ? 'RECONCILED' as const : 'PREPARED' as const));
}

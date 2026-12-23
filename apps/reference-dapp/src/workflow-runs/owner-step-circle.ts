// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (owner requirement: FloFi Wallet + Circle): the step moves that let a FloFi Wallet owner-step group run
 * as ONE Circle-paid operation when its owner's ETH cannot pay it — and give it back to its owner steps when that preparation is withdrawn
 * unsigned. No new state, edge or migration: only transitions both the code (`state-machine.ts`) and the database trigger already allow.
 *
 *   to the group   every step of the group must be PENDING or READY (none loaded into its own flow yet): PENDING → DELEGATED, and a READY step
 *                  READY → BLOCKED → PENDING → DELEGATED (code GAS_MECHANISM_SWITCHED, never a stop of the run). A step that moved on meanwhile
 *                  (its own flow was loaded: AWAITING_OWNER) makes the switch fail: the caller withdraws the preparation before anything was asked
 *                  of the wallet, and the owner-step path continues alone.
 *   back           only for a group whose Circle preparation was never authorized: DELEGATED → BLOCKED → PENDING (its owner steps then run exactly
 *                  as before; the run's confirm pass readies the current one again).
 *   atomic         final review (P3): the group's switch and its steps' moves are ONE store transaction (`switchOwnerStepsToCircle`,
 *                  `expireTokenGasPreparation`): a group is never PREPARED as a Circle operation while its steps are still owner steps, nor planned
 *                  as owner steps again while its steps are still the operation's — whatever fails in between, nothing of it is kept.
 * The group's strategy itself is changed by the caller (only before authorization, as every Circle preparation does; the database freezes it once
 * the group is signed).
 *
 *   asked first    /approve's user-funded start does not load such a group's first step into its own flow at once (`ownerStepCircleFirst`): the
 *                  owner's browser first asks whether Circle pays it (`prepareUserFundedGroup`); CIRCLE_NOT_NEEDED (the owner's ETH pays) or any
 *                  other answer that is not a Circle preparation, and the step is loaded exactly as before.
 *   every load     final review (P3): the same holds for EVERY load of that step (a reopened /approve's claim, resume or continue), not only the
 *                  start: such a group is planned with the code CIRCLE_ASK_FIRST, and the run's load path (`currentStep`) never loads its first
 *                  step while it carries it. The owner's browser's check removes it (`circleAnswered`: CIRCLE_NOT_NEEDED or any other final
 *                  answer that is not a Circle preparation), as does "Not now" (CIRCLE_FEE_DECLINED); an unsigned Circle preparation that
 *                  expires or is withdrawn otherwise puts it back (the group is a candidate again). No other wallet, chain or group ever
 *                  carries it.
 */
import type { GroupPatch, GroupRecord, RunRecord, RunScope, WorkflowRunStore } from './pg-store.ts';
import type { ExecutionGroup } from './execution-groups.ts';
import { plannedStrategyOf } from '../user-funded/first-use-facts.ts';

export const GAS_MECHANISM_SWITCHED = 'GAS_MECHANISM_SWITCHED';
type Store = Pick<RunScope, 'steps' | 'stepTransition'>;
type Group = Pick<GroupRecord, 'stepFrom' | 'stepTo'>;

/** Whether every step of the group is still unloaded (PENDING or READY): only then may it become one Circle-paid operation. */
export async function ownerStepsUnloaded(store: Pick<WorkflowRunStore, 'steps'>, runId: string, g: Group): Promise<boolean> {
  const steps = (await store.steps(runId)).filter(s => s.stepIndex >= g.stepFrom && s.stepIndex <= g.stepTo);
  return steps.length === g.stepTo - g.stepFrom + 1 && steps.every(s => s.state === 'PENDING' || s.state === 'READY');
}
/** Moves the group's owner steps to the group (DELEGATED). False when one of them was loaded into its own flow meanwhile (nothing is then asked). */
export async function ownerStepsToGroup(store: Store, runId: string, g: Group): Promise<boolean> {
  for (let i = g.stepFrom; i <= g.stepTo; i++) {
    if (await store.stepTransition(runId, i, ['PENDING'], 'DELEGATED', {}, GAS_MECHANISM_SWITCHED)) continue;
    if (!await store.stepTransition(runId, i, ['READY'], 'BLOCKED', { code: GAS_MECHANISM_SWITCHED }, GAS_MECHANISM_SWITCHED)) return false;
    await store.stepTransition(runId, i, ['BLOCKED'], 'PENDING', { code: null }, GAS_MECHANISM_SWITCHED);
    if (!await store.stepTransition(runId, i, ['PENDING'], 'DELEGATED', {}, GAS_MECHANISM_SWITCHED)) return false;
  }
  return true;
}
/**
 * Whether the run's CURRENT group is a FloFi Wallet owner-step group whose fee Circle may pay (this deployment's Circle chains), none of whose
 * steps was loaded yet and whose first step is due: /approve's user-funded start then leaves that step READY (not loaded), so the owner's browser
 * can ask first. False for any other wallet, chain, group or state: the step is loaded at once, exactly as before. `wallet` is what the owner's
 * browser reported; it only decides WHEN the step is loaded (every Circle artifact is still verified on the server and in FloFi Wallet's gate).
 */
export async function ownerStepCircleFirst(store: Pick<WorkflowRunStore, 'groups' | 'steps'>, run: Pick<RunRecord, 'runId' | 'mode' | 'state' | 'currentStep'>,
  wallet: 'INJECTED' | 'FLOFI_WALLET' | undefined, circleChains: readonly string[]): Promise<boolean> {
  if (wallet !== 'FLOFI_WALLET' || run.mode !== 'USER_FUNDED' || !['RUNNING', 'ATTENTION'].includes(run.state)) return false;
  const g = (await store.groups(run.runId)).find(x => x.stepFrom <= run.currentStep && run.currentStep <= x.stepTo);
  if (!g || g.strategy !== 'EVM_OWNER_STEP' || g.state !== 'PLANNED' || g.prepared !== null || g.stepFrom !== run.currentStep || !circleChains.includes(g.chain)) return false;
  return ownerStepsUnloaded(store, run.runId, g);
}
/** Gives an unsigned Circle preparation's steps back to their owner-step flows (DELEGATED → BLOCKED → PENDING); a step in any other state stays. */
export async function groupStepsToOwner(store: Store, runId: string, g: Group): Promise<void> {
  for (let i = g.stepFrom; i <= g.stepTo; i++) {
    if (await store.stepTransition(runId, i, ['DELEGATED'], 'BLOCKED', { code: GAS_MECHANISM_SWITCHED }, GAS_MECHANISM_SWITCHED))
      await store.stepTransition(runId, i, ['BLOCKED'], 'PENDING', { code: null }, GAS_MECHANISM_SWITCHED);
  }
}

/** Final review (P3): the code of a FloFi Wallet owner-step group on a Circle chain whose first step waits for the owner's browser to ask first. */
export const CIRCLE_ASK_FIRST = 'CIRCLE_ASK_FIRST';
/** Final review (P3): the closed code an owner's "Not now" leaves on the withdrawn Circle preparation (its group's history only). */
export const CIRCLE_FEE_DECLINED = 'CIRCLE_FEE_DECLINED';
/** At the user-funded start: the group's code — CIRCLE_ASK_FIRST only for a FloFi Wallet owner-step group whose fee Circle may pay (`tokenGas`). */
export const plannedGroupCode = (g: Pick<ExecutionGroup, 'strategy' | 'tokenGas'>): string | null =>
  g.strategy === 'EVM_OWNER_STEP' && g.tokenGas === 'CIRCLE_USDC_PAYMASTER' ? CIRCLE_ASK_FIRST : null;
/** Whether `stepIndex`, the first step of an unprepared FloFi Wallet Circle candidate, must not be loaded into its own flow yet. */
export const circleAskPending = (g: Pick<GroupRecord, 'state' | 'strategy' | 'prepared' | 'code' | 'stepFrom'> | undefined, stepIndex: number): boolean =>
  g?.state === 'PLANNED' && g.strategy === 'EVM_OWNER_STEP' && g.prepared === null && g.code === CIRCLE_ASK_FIRST && g.stepFrom === stepIndex;
/**
 * The code an expired or withdrawn Circle preparation leaves on its group, planned again: a FloFi Wallet owner-step group is a Circle candidate
 * again (CIRCLE_ASK_FIRST), unless the owner declined it ("Not now": its step then loads into its own flow); any other group: none.
 */
export const plannedCodeAfterCircle = (prepared: GroupRecord['prepared'], reason: string | null): string | null =>
  plannedStrategyOf(prepared) === 'EVM_OWNER_STEP' && reason !== CIRCLE_FEE_DECLINED ? CIRCLE_ASK_FIRST : null;
/**
 * The owner's browser asked (`prepareUserFundedGroup` for FloFi Wallet) and the answer was final and not a Circle preparation (CIRCLE_NOT_NEEDED: the
 * owner's ETH pays; or a refusal that asking again cannot change): the due group's first step may now be loaded into its own flow, exactly as before.
 */
export async function circleAnswered(store: Pick<WorkflowRunStore, 'groups' | 'groupTransition'>, run: Pick<RunRecord, 'runId' | 'currentStep'>, groupIndex: number): Promise<void> {
  const g = (await store.groups(run.runId))[groupIndex];
  if (!g || !circleAskPending(g, run.currentStep)) return;
  await store.groupTransition(run.runId, groupIndex, ['PLANNED'], 'PLANNED', { code: null }, 'GROUP_CIRCLE_ANSWERED', g.version);
}

/**
 * Final review (P3): switches an unloaded FloFi Wallet owner-step group to its Circle preparation (PLANNED → PREPARED, `patch` carrying the artifact
 * and the strategy) AND moves its steps to it, in one transaction. Null — nothing switched, nothing moved — when the group moved on or one of its
 * steps was loaded into its own flow meanwhile.
 */
export async function switchOwnerStepsToCircle(store: Pick<WorkflowRunStore, 'atomically'>, runId: string, groupIndex: number, patch: GroupPatch): Promise<GroupRecord | null> {
  return store.atomically(runId, async scope => {
    const moved = await scope.groupTransition(runId, groupIndex, ['PLANNED'], 'PREPARED', patch, 'GROUP_TOKEN_GAS_PREPARED');
    return moved && await ownerStepsToGroup(scope, runId, moved) ? moved : null;
  });
}
/**
 * A token-paid preparation (Circle, Kora) that can no longer be used: PREPARED → EXPIRED (`code`) — or one found EXPIRED already — gives a FloFi
 * Wallet owner-step group's steps back to their own flows, and plans the group again with the strategy it was planned with
 * (`plannedStrategyOf`) and, for such a group, CIRCLE_ASK_FIRST unless the owner declined. One transaction (final review P3): all of it or none.
 * `expectVersion`: only from exactly that row version. Null when the group moved on.
 */
export async function expireTokenGasPreparation(store: Pick<WorkflowRunStore, 'atomically'>, runId: string, g: GroupRecord, code: string,
  expectVersion: number | null = g.version): Promise<GroupRecord | null> {
  return store.atomically(runId, async scope => {
    const expired = g.state === 'EXPIRED' ? g : await scope.groupTransition(runId, g.groupIndex, ['PREPARED'], 'EXPIRED', { code }, 'GROUP_STATE', expectVersion);
    if (!expired) return null;
    const planned = plannedStrategyOf(expired.prepared);
    if (planned === 'EVM_OWNER_STEP') await groupStepsToOwner(scope, runId, expired);
    return scope.groupTransition(runId, g.groupIndex, ['EXPIRED'], 'PLANNED', { prepared: null, validUntil: null,
      code: plannedCodeAfterCircle(expired.prepared, g.state === 'EXPIRED' ? null : code), ...planned && planned !== expired.strategy ? { strategy: planned } : {} });
  });
}

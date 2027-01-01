// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P06): what the open work of ONE wallet still needs from its balances, asset by asset. An idle balance Guardian takes it away before it calls
 * anything available. SELECTs only: nothing here reserves money, and nothing is decided, approved or changed.
 *
 * What counts, each piece of work once (an approval link, its workflow run and the proposal it came from share one handoff id):
 *   workflow runs     PENDING or HALTED inside their window, RUNNING and ATTENTION always: the steps that did not end
 *   proposals         an automation's occurrence that waits for its owner, with an action, until its approval was applied (one that follows its own settlement: until that ends)
 *   approvals         a handoff this wallet claimed, inside its claim, that became no workflow run
 *   delegated work    what a delegated execution reserved and has not settled
 *
 * Amounts are the ones of the strategy itself, read by the engine that would execute it (`stepInputs`): never a symbol, never the display fields of a row. An input that an earlier
 * step will deliver does not come out of the wallet; once that step reconciled, what it delivered IS in the wallet, so the next step needs it from there. Without a binding between
 * the two, only the exact amount a withdrawal or a loan brings is counted on: what a swap or a bridge will bring is an estimate, and the rest comes out of the wallet. A step that may already
 * have been sent still counts, because nobody knows yet whether its money left: the figure can be too high for a while, and is never too low for that reason.
 *
 * Not seen from here, and to be said wherever the figure is shown: a draft that only lives in a browser, a proposal nobody claimed yet (it names no wallet), a single action already
 * handed to its own flow, and the later half of a HALTED run that another wallet of the same person started. Any work whose amounts cannot be read makes the whole answer unknown.
 */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { nativeReserveOf } from '../domain/native-reserve.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { composeStrategy, composeWorkflow, type Composition, type WorkflowComposition } from '../engine/strategy-engine.ts';
import { sameAsset, stepInputs, stepOutput, type AssetIdentity } from '../engine/workflow-bindings.ts';
import { feeOnTopOf } from '../platform-fee/networks.ts';
import { recomposeWithCatalogs } from '../platform/recompose.ts';
import { prepareHandoffCatalogs } from './binding.ts';
import type { Owner } from './store.ts';

/** `workflows`: how many separate pieces of open work need the asset. */
export type Commitment = { readonly units: bigint; readonly workflows: number };
/** `byAsset`: by the asset's key in a portfolio snapshot (`<network>:<address | native>`), in base units. An asset that is not there is needed by nothing FloFi can see. */
export type Commitments = { readonly ok: true; readonly byAsset: ReadonlyMap<string, Commitment>; /** BUILD-FLOFI-HARDENING-002: the network fees open work still has to pay in a network's own coin, by the coin's key. Only when asked for apart (`gasApart`). */ readonly gas?: ReadonlyMap<string, bigint> } | { readonly ok: false; readonly code: string };
/** What an observer is given: the reads of one wallet, already bound to this deployment's database and tenant. Never throws. */
export type CommitmentReader = (owner: { readonly namespace: string; readonly address: string }, now: Date) => Promise<Commitments>;
/**
 * BUILD-FLOFI-UFA-002: work whose money is known to have left the wallet before its record says so, by a step's `<run>:<index>` or a proposal's handoff id (`server/wallet-holds.ts`). DONE is what
 * RECONCILED will say. ON_ITS_WAY: a bridge that is still delivering, so what waits for the delivery still waits.
 */
export type LeftWork = ReadonlyMap<string, 'DONE' | 'ON_ITS_WAY'>;
export type CommitmentOptions = {
  /** Absent: a step that may have been sent still counts. */ readonly left?: LeftWork;
  /** FloFi's fee is added on top of an exact transfer while this deployment collects it (`platformFeeActivation(env).collection.active`): the wallet then needs both. */ readonly feeOnTop?: boolean;
  /** The coin's fees are not in `byAsset`, only in `gas`. Otherwise `byAsset` has the part of them that the reserve every wallet keeps for fees (`native-reserve.ts`) does not cover, so nobody leaves both. */ readonly gasApart?: boolean;
  /** Tests only: how the official catalogs a stored strategy names are loaded. */ readonly prepareCatalogs?: (strategy: unknown) => Promise<boolean | void> };

/** More open work than this in one wallet is not summed in part. */
const MAX_ITEMS = 200;
const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', WRAPPED_SOL = SOLANA_MAINNET_TOKENS.SOL.mint;
/** The engine's identity as a snapshot key. The engine names native ether by a placeholder and SOL by its wrapped mint. */
const keyOf = (asset: Pick<AssetIdentity, 'chainId' | 'address'>): string | null => {
  const network = networkIdentity(asset.chainId)?.key;
  return network ? `${network}:${asset.address === NATIVE || asset.address === WRAPPED_SOL ? 'native' : asset.address}` : null;
};
/** What open work needs of one asset of a snapshot. Native SOL and its wrapped token both answer with what SOL needs: the engine spends either under one identity. */
export const committedTo = (byAsset: ReadonlyMap<string, Commitment>, key: string): Commitment => byAsset.get(key === `solana:${WRAPPED_SOL}` ? 'solana:native' : key) ?? { units: 0n, workflows: 0 };

type Work = { readonly strategy: unknown; readonly hash: string; /** One entry per step; absent: none of it started. */ readonly steps?: readonly { readonly state: string; readonly strategy: unknown;
    /** The run went past it: a bridge that delivered and only settles. */ readonly passed?: boolean }[];
  /** BUILD-FLOFI-UFA-006: what was set aside to pay a step's network fee (`workflow-runs/run-authorization.ts`): held until that step ends. */ readonly fees?: readonly { readonly step: number; readonly asset: string; readonly units: string }[];
  /** BUILD-FLOFI-HARDENING-002: the groups of steps a wallet was given to sign, with the fee each was prepared with. */ readonly groups?: readonly PreparedGroup[] };
type PreparedGroup = { readonly from: number; readonly to: number; readonly chain: string; readonly fee: { readonly unit?: unknown; readonly maxCost?: unknown; readonly sponsorship?: unknown } | null };
const ENDED: ReadonlySet<string> = new Set(['RECONCILED', 'FAILED', 'SKIPPED', 'ON_ITS_WAY']);
/** The actions that only bring something in. Every other one takes something out of the wallet and states the most it takes (`MAXIMUM_INPUT`). */
const BRINGS: ReadonlySet<string> = new Set(['borrow', 'withdraw']);
type Limit = { readonly kind: string; readonly quantity: { readonly asset: { readonly chainId: string }; readonly amount: string } };
const limitsOf = (step: Composition): readonly Limit[] => step.workflow.nodes.flatMap(node => node.actionType.startsWith('mock-') ? [] : (node.userConstraints as unknown as readonly Limit[]).filter(limit => limit.kind === 'MAXIMUM_INPUT'));
const unreadable = (code: string): never => { throw new Error(code); };
/** What a step takes from a wallet of this namespace. The engine leaves out an input it cannot identify: here that is an amount nobody can state, never one of zero. */
function inputsOf(step: Composition, namespace: string): ReturnType<typeof stepInputs> {
  if (BRINGS.has(step.strategy.action)) return [];
  const own = (chainId: string) => chainId.startsWith(`${namespace}:`), inputs = stepInputs(step).filter(input => own(input.chainId));
  const stated = limitsOf(step);
  return stated.length && stated.filter(limit => own(limit.quantity.asset.chainId)).length === inputs.length ? inputs : unreadable('COMMITMENTS_UNREADABLE');
}
/** The exact amount a withdrawal or a loan brings in, or null for any other step: nobody knows yet what a swap or a bridge will. */
function broughtBy(step: Composition): { readonly key: string; readonly units: bigint } | null {
  const output = BRINGS.has(step.strategy.action) ? stepOutput(step) : null, key = output && keyOf(output), [limit] = limitsOf(step);
  return key && limit && /^[0-9]{1,78}$/.test(limit.quantity.amount) ? { key, units: BigInt(limit.quantity.amount) } : null;
}
/** What one piece of work takes from this wallet's own balances, by snapshot key. */
export function needsOf(work: Work, workflow: WorkflowComposition, namespace: string, feeOnTop: boolean): ReadonlyMap<string, bigint> {
  /** `coming`: what earlier steps will bring and no step has used yet. */
  const needs = new Map<string, bigint>(), sent = new Map<string, bigint>(), coming = new Map<string, bigint>(), stateOf = (step: number) => work.steps?.[step]?.state ?? 'PENDING';
  if (work.steps && work.steps.length !== workflow.steps.length) unreadable('COMMITMENTS_UNREADABLE');
  /** Whether what a step takes of its source is in the wallet. It never is for one that was stopped because its source failed. */
  const arrived = (from: number, index: number) => stateOf(from) === 'RECONCILED' || work.steps?.[from]?.passed === true && ['UNCERTAIN', 'ON_ITS_WAY'].includes(stateOf(from))
    || work.steps?.[index]?.strategy != null && !(stateOf(index) === 'BLOCKED' && stateOf(from) === 'FAILED');
  for (const [index, step] of workflow.steps.entries()) {
    if (ENDED.has(stateOf(index))) continue;
    // A step whose amount was resolved from an earlier delivery carries the exact one; the workflow itself only has the most it could be.
    const stored = work.steps?.[index]?.strategy ?? null, resolved = stored === null ? null : composeStrategy(stored);
    if (resolved && !resolved.ok) unreadable('COMMITMENTS_UNREADABLE');
    const exact = resolved?.ok ? stepInputs(resolved) : [];
    for (const input of inputsOf(step, namespace)) {
      const bound = workflow.bindings.find(item => item.step === index && sameAsset(item.asset, input));
      const key = keyOf(input) ?? unreadable('COMMITMENTS_UNREADABLE'), units = BigInt(exact.find(item => sameAsset(item, input))?.amount ?? input.amount), waits = bound !== undefined && !arrived(bound.amountFrom, index);
      const ready = bound && !waits ? 0n : coming.get(key) ?? 0n, used = ready < units ? ready : units;
      coming.set(key, (coming.get(key) ?? 0n) - used);
      // A bound step takes no more than what its own source delivers. Once its amount is resolved the delivery is in the wallet, reconciled or not.
      if (waits || used === units) continue;
      needs.set(key, (needs.get(key) ?? 0n) + units - used);
      if (step.strategy.action === 'transfer') sent.set(key, (sent.get(key) ?? 0n) + units);
    }
    const brought = broughtBy(step);
    if (brought) coming.set(brought.key, (coming.get(brought.key) ?? 0n) + brought.units);
  }
  if (feeOnTop) for (const [key, units] of sent) needs.set(key, needs.get(key)! + feeOnTopOf(units, networkIdentity(key.slice(0, key.indexOf(':')))?.chain ?? ''));
  for (const { step, asset, units } of work.fees ?? []) {
    if (!Number.isInteger(step) || typeof asset !== 'string' || typeof units !== 'string' || !/^[0-9]{1,78}$/.test(units)) unreadable('COMMITMENTS_UNREADABLE');
    if (!asset.endsWith(':native') && (asset.startsWith('solana:') ? 'solana' : 'eip155') === namespace && !ENDED.has(stateOf(step))) needs.set(asset, (needs.get(asset) ?? 0n) + BigInt(units));
  }
  return needs;
}
/**
 * BUILD-FLOFI-HARDENING-002 (P02): what the open steps of one piece of work still have to pay their network in its own coin, by the coin's key. A group a wallet was given to sign says it itself: the most it was
 * prepared with, or nothing where a token or FloFi pays it. Before that it is the estimate the run was started with. A step whose result nobody knows still counts: it can be paid yet.
 */
export function gasOf(work: Pick<Work, 'steps' | 'fees' | 'groups'>, namespace: string): ReadonlyMap<string, bigint> {
  const gas = new Map<string, bigint>(), open = (step: number) => !ENDED.has(work.steps?.[step]?.state ?? 'PENDING'), groups = work.groups ?? [];
  const add = (key: string, units: unknown) => { if (typeof units !== 'string' || !/^[0-9]{1,78}$/.test(units)) return unreadable('COMMITMENTS_UNREADABLE'); gas.set(key, (gas.get(key) ?? 0n) + BigInt(units)); };
  for (const { step, asset, units } of work.fees ?? []) if (asset.endsWith(':native') && (asset.startsWith('solana:') ? 'solana' : 'eip155') === namespace && open(step) && !groups.some(group => group.from <= step && step <= group.to)) add(asset, units);
  for (const { from, to, chain, fee } of groups) {
    const network = networkIdentity(chain)?.key;
    if (!network || !chain.startsWith(`${namespace}:`) || !fee || fee.unit === 'token' || fee.sponsorship === 'REQUIRED' || !Array.from({ length: to - from + 1 }, (_, at) => from + at).some(open)) continue;
    add(`${network}:native`, fee.maxCost);
  }
  return gas;
}
/** The stored strategy as this engine reads it. A strategy whose hash an engine update changed still says its amounts; one that cannot be composed says nothing. */
async function recomposed(work: Work, prepareCatalogs: CommitmentOptions['prepareCatalogs']): Promise<WorkflowComposition> {
  const { composed, catalogUnavailable } = await recomposeWithCatalogs(work.strategy, work.hash, prepareCatalogs ?? prepareHandoffCatalogs);
  if (composed.ok) return composed;
  const again = composed.code === 'STRATEGY_WORKFLOW_HASH_MISMATCH' ? composeWorkflow(work.strategy) : composed;
  return again.ok ? again : unreadable(catalogUnavailable ? 'ASSET_CATALOG_UNAVAILABLE' : 'COMMITMENTS_UNREADABLE');
}

const RUNS = `WITH mine AS (
    SELECT run_id FROM workflow_runs WHERE tenant_id = $1 AND owner_namespace = $2 AND owner_account = $3 AND (state IN ('RUNNING', 'ATTENTION') OR state IN ('PENDING', 'HALTED') AND expires_at > $4)
    UNION
    SELECT run_id FROM workflow_runs WHERE tenant_id = $1 AND state IN ('PENDING', 'RUNNING', 'ATTENTION') AND wallets->>$2 = $3 AND (state <> 'PENDING' OR expires_at > $4))
  SELECT r.run_id, r.handoff_id, r.strategy, r.workflow_hash, (SELECT coalesce(jsonb_agg(jsonb_build_object('state', s.state, 'passed', s.step_index < r.current_step, 'strategy', CASE WHEN s.bound IS NOT NULL THEN s.strategy END)
      ORDER BY s.step_index), '[]') FROM workflow_run_steps s WHERE s.tenant_id = r.tenant_id AND s.run_id = r.run_id) AS steps,
    (SELECT jsonb_agg(jsonb_build_object('fees', e.detail->'fees', 'changes', e.detail->'changes') ORDER BY e.event_id) FROM workflow_run_events e WHERE e.tenant_id = r.tenant_id AND e.run_id = r.run_id
      AND e.kind IN ('AUTHORIZATION_BOUND', 'AUTHORIZATION_RENEWED')) AS authorized,
    (SELECT jsonb_agg(jsonb_build_object('from', g.step_from, 'to', g.step_to, 'chain', g.chain, 'fee', g.prepared->'fee')) FROM workflow_run_groups g WHERE g.tenant_id = r.tenant_id AND g.run_id = r.run_id
      AND (g.state IN ('AUTHORIZED', 'SUBMITTED', 'UNCERTAIN') OR g.state = 'PREPARED' AND g.valid_until > $4)) AS groups
    FROM mine JOIN workflow_runs r ON r.tenant_id = $1 AND r.run_id = mine.run_id LIMIT $5`;
/** The same runs, as a condition on the row `r` of a query that binds the tenant, the namespace, the account and the time as $1 to $4. */
export const countedRun = (r: string): string => `(${r}.owner_namespace = $2 AND ${r}.owner_account = $3 AND (${r}.state IN ('RUNNING', 'ATTENTION') OR ${r}.state IN ('PENDING', 'HALTED') AND ${r}.expires_at > $4)
  OR ${r}.wallets->>$2 = $3 AND (${r}.state IN ('RUNNING', 'ATTENTION') OR ${r}.state = 'PENDING' AND ${r}.expires_at > $4))`;
/** Without the ones a workflow run took over (the run says what is left of them), and the ones the product already calls completed because their approval was applied (`service.ts`). */
const PROPOSALS = `SELECT o.occurrence_id, o.handoff_id, o.strategy, o.workflow_hash FROM automation_occurrences o WHERE o.tenant_id = $1 AND o.owner_namespace = $2 AND o.owner_account = $3
  AND o.state IN ('PENDING_OWNER', 'APPROVAL_CREATED') AND o.expires_at > $4 AND o.strategy IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM workflow_runs r WHERE r.tenant_id = o.tenant_id AND r.handoff_id = o.handoff_id)
  AND NOT EXISTS (SELECT 1 FROM mcp_handoffs h WHERE h.tenant_id = o.tenant_id AND h.handoff_id = o.handoff_id AND h.status = 'APPLIED' AND h.requester_context->>'tracksSettlement' IS DISTINCT FROM 'true') LIMIT $5`;
/** Without the ones of a funding plan: it holds what it takes from the run its claim creates, or not at all (`workflow-runs/funding-reservation.ts`), so two claims at once never refuse each other. */
const APPROVALS = `SELECT h.handoff_id, h.strategy, h.workflow_hash FROM mcp_handoffs h WHERE h.tenant_id = $1 AND h.claimed_namespace = $2 AND h.claimed_address = $3 AND h.status = 'CLAIMED' AND h.claim_expires_at > $4
  AND h.requester_context->>'funding' IS DISTINCT FROM 'true'
  AND NOT EXISTS (SELECT 1 FROM workflow_runs r WHERE r.tenant_id = h.tenant_id AND r.handoff_id = h.handoff_id) LIMIT $5`;
const RESERVED = `SELECT b.execution_id, b.asset, sum(b.reserved_amount)::text AS units, e.workflow_run_id FROM delegated_executions e JOIN delegated_budget_entries b ON b.tenant_id = e.tenant_id AND b.execution_id = e.execution_id
  WHERE e.tenant_id = $1 AND e.owner_namespace = $2 AND e.owner_account = $3 AND b.state = 'RESERVED'
    AND NOT EXISTS (SELECT 1 FROM delegated_execution_steps s WHERE s.tenant_id=b.tenant_id AND s.execution_id=b.execution_id AND s.step_index=b.step_index AND s.mechanism='EVM_PRIVY_AUTOMATION_WALLET_V1') GROUP BY b.execution_id, b.asset, e.workflow_run_id LIMIT $4`;
type Row = { readonly handoff_id: string | null; readonly strategy: unknown; readonly workflow_hash: string; readonly run_id?: string; readonly steps?: Work['steps']; readonly authorized?: readonly Authorized[] | null; readonly groups?: readonly PreparedGroup[] | null };
type Authorized = { readonly fees: Work['fees'] | null; readonly changes: readonly { readonly kind: string; readonly step: number; readonly through: number; readonly asset: string; readonly now: string }[] | null };
/** What a run's fees hold: what was set aside when it was created, and in its place what its owner agreed to since (`workflow-runs/run-authorization.ts`). */
const feesHeld = (facts: readonly Authorized[]): NonNullable<Work['fees']> => facts.reduce<NonNullable<Work['fees']>>((held, { fees, changes }) => (changes ?? []).filter(change => change.kind === 'FEE').reduce((now, { step, through, asset, now: units }) =>
  [...now.filter(item => item.step < step || item.step > through), { step: through, asset, units }], [...held, ...fees ?? []]), []);

/** What the open work of `owner` needs now, or why nobody can say. It never throws: a database that did not answer is unknown, never "nothing is needed". */
export async function commitmentsOf(db: Queryable, tenantId: string, owner: Owner, now: Date, options: CommitmentOptions = {}): Promise<Commitments> {
  const address = owner.namespace === 'eip155' ? owner.address.toLowerCase() : owner.address, bind = [tenantId, owner.namespace, address, now, MAX_ITEMS + 1];
  try {
    const runs = (await db.query<Row>(RUNS, bind)).rows, proposals = (await db.query<Row>(PROPOSALS, bind)).rows, approvals = (await db.query<Row>(APPROVALS, bind)).rows;
    const reserved = (await db.query<{ execution_id: string; asset: string; units: string; workflow_run_id: string | null }>(RESERVED, [tenantId, owner.namespace, address, MAX_ITEMS + 1])).rows;
    if ([runs, proposals, approvals, reserved].some(rows => rows.length > MAX_ITEMS)) return { ok: false, code: 'COMMITMENTS_TOO_MANY' };
    const gas = new Map<string, bigint>(), byAsset = new Map<string, Commitment>(), add = (needs: ReadonlyMap<string, bigint>) => { for (const [key, units] of needs) { const held = byAsset.get(key) ?? { units: 0n, workflows: 0 };
      byAsset.set(key, { units: held.units + units, workflows: held.workflows + 1 }); } };
    const proposed = new Set(proposals.map(row => row.handoff_id)), counted = new Set(runs.map(row => row.run_id));
    const { left } = options, stateOf = (run: string | undefined, index: number, state: string) => { const known = ENDED.has(state) ? undefined : left?.get(`${run}:${index}`); return known === 'DONE' ? 'RECONCILED' : known ?? state; };
    for (const row of [...runs, ...proposals.filter(item => item.handoff_id === null || !left?.has(item.handoff_id)), ...approvals.filter(item => !proposed.has(item.handoff_id))]) {
      const work: Work = { strategy: row.strategy, hash: row.workflow_hash, ...row.steps ? { steps: row.steps.map((step, index) => ({ ...step, state: stateOf(row.run_id, index, step.state) })) } : {}, ...row.authorized?.length ? { fees: feesHeld(row.authorized) } : {}, ...row.groups?.length ? { groups: row.groups } : {} };
      for (const [key, units] of gasOf(work, owner.namespace)) gas.set(key, (gas.get(key) ?? 0n) + units);
      add(needsOf(work, await recomposed(work, options.prepareCatalogs), owner.namespace, options.feeOnTop === true));
    }
    const executions = new Map<string, Map<string, bigint>>();
    // A delegated run is already counted by its own steps.
    for (const row of reserved) if (row.workflow_run_id === null || !counted.has(row.workflow_run_id)) {
      const [chain = '', token = ''] = row.asset.split('/'), key = keyOf({ chainId: chain, address: token.slice(token.indexOf(':') + 1) });
      if (!key || !/^[0-9]{1,78}$/.test(row.units)) return { ok: false, code: 'COMMITMENTS_UNREADABLE' };
      const needs = executions.get(row.execution_id) ?? new Map<string, bigint>();
      needs.set(key, (needs.get(key) ?? 0n) + BigInt(row.units));
      executions.set(row.execution_id, needs);
    }
    for (const needs of executions.values()) add(needs);
    if (!options.gasApart) for (const [key, units] of gas) {
      const over = units - (nativeReserveOf(key.slice(0, key.indexOf(':'))) ?? 0n), held = byAsset.get(key) ?? { units: 0n, workflows: 0 };
      if (over > 0n) byAsset.set(key, { units: held.units + over, workflows: Math.max(held.workflows, 1) });
    }
    return { ok: true, byAsset, ...options.gasApart ? { gas } : {} };
  } catch (cause) { return { ok: false, code: cause instanceof Error && /^(?:COMMITMENTS_|ASSET_CATALOG_)[A-Z_]{2,40}$/.test(cause.message) ? cause.message : 'COMMITMENTS_UNAVAILABLE' }; }
}

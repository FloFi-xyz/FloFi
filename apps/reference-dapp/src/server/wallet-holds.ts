// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-002 (P01, P03): what FloFi's own records hold of one wallet's balances, for the portfolio snapshot. SELECTs only, of one tenant and one owner, and no chain request: it reserves, releases
 * and settles nothing. Its caller proves the wallet first, because this says what its owner is doing.
 *
 *   open work   what `automations/commitments.ts` counts, by the engine that would execute it: workflow runs, proposals, approvals and delegated work
 *   asked       an operation in its own flow (`execution_runs`) that a wallet may still answer, or whose result nobody knows: the most it takes is held, and marked as maybe gone already
 *   landed      one whose money left. A balance read after it already shows that. One read before does not, so the time goes with it and the snapshot, which knows when it read, decides (`portfolio-service.ts`).
 *               A bridge that is still delivering is on its way from then on
 *
 * A step of open work is counted there, never again by its execution, and no longer there once its money left. They are told apart by the workflow id a gated step runs under, by the approval that is still open,
 * or, for a step its owner signs in an ordinary flow, by the exact workflow that was reviewed, one execution for each step. A record whose amounts cannot be read makes the whole answer unknown.
 *
 * Not seen from here: a bitcoin transfer (its own service reserves its outputs, `BitcoinHoldings`), a draft that only lives in a browser, and what an automation wallet holds, which is no wallet of a snapshot.
 */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { readConcentratedLiquidityManagement } from '@defi-workflow-engine/workflow-contracts';
import { commitmentsOf, countedRun, type CommitmentOptions, type LeftWork } from '../automations/commitments.ts';
import type { Workflow } from '../domain/initial-workflow.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import type { SnapshotHolds } from '../domain/portfolio-snapshot.ts';
import { semanticWorkflowHash } from '../engine/strategy-engine.ts';
import { platformFeeActivation } from '../platform-fee/activation.ts';
import { feeOnTopOf } from '../platform-fee/networks.ts';
import { CATALOG_NETWORK_IDS, CATALOG_NETWORKS } from './catalog-networks.ts';

export type HoldsOwner = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
/** Money that left a wallet at `at`. `to`: still on its way, to a wallet of the same person on that network (null: one FloFi has no name for). */
export type LandedMove = { readonly asset: string; readonly network: string; readonly units: string; readonly at: string; readonly to?: string | null };
export type WalletHolds = Pick<SnapshotHolds, 'code' | 'held'> & { readonly landed: readonly LandedMove[]; /** BUILD-FLOFI-HARDENING-002: the fees open work still pays in a network's own coin (`commitments.ts`). */ readonly gas?: ReadonlyMap<string, bigint> };
/** The holds of one wallet its caller proved. Never throws: records that did not answer are unknown, never "nothing is held". */
export type HoldReader = (owner: HoldsOwner, now: Date) => Promise<WalletHolds>;

type Env = Readonly<Record<string, string | undefined>>;
type Raw = Readonly<Record<string, unknown>>;
const object = (value: unknown): Raw => value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : {};
const array = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
const UNITS = /^(?:0|[1-9][0-9]{0,77})$/, WRAPPED_SOL = SOLANA_MAINNET_TOKENS.SOL.mint;
const unknown = (code: string): WalletHolds => ({ code, held: [], landed: [] });
/** More operations than this in one wallet are not summed in part. */
const MOST = 50;
/** The EVM swaps have no step between "prepared" and "sent": the wallet is asked while the attempt is PREPARED, and Base and Robinhood Chain never look again for one that has no hash. Neither does Pix. */
const SWAPS: ReadonlySet<string> = new Set(CATALOG_NETWORK_IDS.map(id => CATALOG_NETWORKS[id].flows.swap)), UNWATCHED: readonly string[] = [...SWAPS, 'pix-payment'];
/** How long a request nobody answered, and nobody watches, still holds its money; and how long one that landed can be newer than a balance (kept for 30 seconds, `wallet-portfolio.ts`). */
const UNANSWERED_MS = 60 * 60_000, LANDED_MS = 2 * 60_000;
/**
 * The owner's operations that may still take money or just did, oldest first, latest record each. `step`: the step of open work it runs for, by its own id. `steps`: the ones its owner signs in this very flow
 * now, which only the reviewed workflow can tell apart. `handoff`: the approval of a proposal an automation still follows. Each only while `commitments.ts` counts that work.
 */
const OPERATIONS = `SELECT e.flow, e.needs_observation AS observed, e.updated_at, convert_from(l.bytes, 'UTF8') AS lines,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('step', a.step, 'state', a.state)), '[]') FROM execution_attempts a WHERE a.tenant_id = e.tenant_id AND a.run_id = e.run_id) AS attempts,
    (SELECT r.run_id || ':' || s.step_index FROM workflow_runs r JOIN workflow_run_steps s ON s.tenant_id = r.tenant_id AND s.run_id = r.run_id
      WHERE e.workflow_id LIKE 'wfr\\_%-step-%' AND r.tenant_id = e.tenant_id AND r.run_id = split_part(e.workflow_id, '-step-', 1) AND s.step_index::text = split_part(e.workflow_id, '-step-', 2)
        AND ${countedRun('r')} AND s.state NOT IN ('RECONCILED', 'FAILED', 'SKIPPED')) AS step,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.run_id || ':' || s.step_index, 'hash', s.workflow_hash) ORDER BY s.claimed_at), '[]') FROM workflow_runs r JOIN workflow_run_steps s ON s.tenant_id = r.tenant_id AND s.run_id = r.run_id
      WHERE r.tenant_id = e.tenant_id AND r.wallets->>$2 = $3 AND r.state IN ('RUNNING', 'ATTENTION') AND s.flow = e.flow AND s.state IN ('AWAITING_OWNER', 'DELEGATED', 'UNCERTAIN')
        AND s.claimed_at <= e.created_at + interval '1 second') AS steps,
    (SELECT min(h.handoff_id) FROM mcp_handoffs h JOIN automation_occurrences o ON o.tenant_id = h.tenant_id AND o.handoff_id = h.handoff_id WHERE h.tenant_id = e.tenant_id AND e.run_id = ANY(h.run_ids)
      AND h.requester_context->>'tracksSettlement' = 'true' AND o.owner_namespace = $2 AND o.owner_account = $3 AND o.state IN ('PENDING_OWNER', 'APPROVAL_CREATED') AND o.expires_at > $4) AS handoff
  FROM execution_runs e JOIN LATERAL (SELECT bytes FROM execution_log_segments WHERE tenant_id = e.tenant_id AND namespace = e.namespace AND name = e.log_name ORDER BY seq DESC LIMIT 1) l ON true
  WHERE e.tenant_id = $1 AND e.owner_account = $3 AND e.provenance = 'PUBLIC_MAINNET' AND (e.needs_observation OR e.updated_at > $6
    OR e.updated_at > $7 AND e.flow = ANY($8::text[]) AND EXISTS (SELECT 1 FROM execution_attempts a WHERE a.tenant_id = e.tenant_id AND a.run_id = e.run_id
      AND a.state IN ('PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'UNKNOWN')))
  ORDER BY e.updated_at DESC, e.run_id DESC LIMIT $5`;
type Row = { readonly flow: string; readonly observed: boolean; readonly updated_at: Date | string; readonly lines: string; readonly attempts: unknown; readonly step: string | null; readonly steps: unknown; readonly handoff: string | null };

/** The key a snapshot gives an asset of a stored workflow. SOL and its wrapped token are one to the engine that spends them. Null: on no network FloFi registers. */
function keyOf(asset: unknown): { readonly key: string; readonly network: string } | null {
  const { chainId, address, nativeId } = object(asset), network = typeof chainId === 'string' ? networkIdentity(chainId) : null;
  if (!network) return null;
  const native = nativeId !== undefined || address === WRAPPED_SOL || typeof address === 'string' && /^0xe{40}$/i.test(address);
  return native ? { key: `${network.key}:native`, network: network.key } : typeof address === 'string' ? { key: `${network.key}:${address.startsWith('0x') ? address.toLowerCase() : address}`, network: network.key } : null;
}
/** The actions that only bring something in, and a change to a pool position that is open already: they state a most, and take none of it from the wallet. */
function takesNothing(node: Raw): boolean {
  if (node.actionType === 'borrow' || node.actionType === 'withdraw' || String(node.actionType).startsWith('mock-')) return true;
  return String(node.actionType).startsWith('asset.liquidity') && readConcentratedLiquidityManagement(node as never).management !== null;
}
type Spent = { readonly key: string; readonly network: string; readonly units: bigint; /** A bridge: where to, when it goes to a wallet of the same person. */ readonly to?: string | null; readonly own?: boolean };
/** The most one node takes, or null when it does not say it in a form FloFi reads. */
function spentBy(node: Raw, owner: HoldsOwner, feeOnTop: boolean): readonly Spent[] | null {
  try { if (takesNothing(node)) return []; } catch { return null; }
  const limits = array(node.userConstraints).map(object).filter(item => item.kind === 'MAXIMUM_INPUT').map(item => object(item.quantity));
  const bridge = node.actionType === 'asset.bridge', input = (name: string) => object(array(node.inputs).map(object).find(item => item.name === name));
  const recipient = input('recipient'), given = object(recipient.value).address, own = recipient.kind === 'IDENTIFIER' || typeof given === 'string' && (given.startsWith('0x') ? given.toLowerCase() : given) === owner.address;
  const spent = limits.map((quantity): Spent | null => { const asset = keyOf(quantity.asset), units = typeof quantity.amount === 'string' && UNITS.test(quantity.amount) ? BigInt(quantity.amount) : null;
    return asset && units !== null ? { ...asset, units: units + (feeOnTop && node.actionType === 'asset.transfer' ? feeOnTopOf(units, networkIdentity(asset.network)?.chain ?? '') : 0n), ...bridge ? { to: keyOf(input('asset-out').value)?.network ?? null, own } : {} } : null; });
  // Closing a perpetual position is the one operation without a most: it takes nothing.
  return spent.some(item => item === null) || !spent.length && !String(node.actionType).startsWith('perp.') ? null : spent as readonly Spent[];
}
/** The latest record of a run: its log only grows, and a segment ends with the newest line. */
const recordOf = (lines: string): Raw => { try { return object(JSON.parse(lines.trimEnd().split('\n').at(-1)!)); } catch { return {}; } };
const workflowOf = (record: Raw): Raw => [record.workflow, object(record.review).workflow, object(array(record.reviews).at(-1)).workflow, record.node ? { nodes: [record.node] } : null].map(object).find(item => Array.isArray(item.nodes)) ?? {};
const hashOf = (workflow: Raw): string | null => { try { return semanticWorkflowHash(workflow as unknown as Workflow); } catch { return null; } };

type Move = { readonly step: string; readonly state: string };
/** A request a wallet may still answer, or whose result nobody knows, by every name a flow gives one. NOT_FOUND: only while its flow still looks for it. */
const ASKED: ReadonlySet<string> = new Set(['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'SUBMITTED', 'HASH', 'UNKNOWN', 'PENDING', 'NOT_FOUND']);
/** It is on chain, as it was reviewed or not: the balance says what it did. */
const ON_CHAIN: ReadonlySet<string> = new Set(['CONFIRMED', 'RECONCILIATION_REQUIRED']);
const LENDING: ReadonlySet<string> = new Set(['SUPPLY', 'BORROW', 'REPAY', 'WITHDRAW']);
/** What the attempts of one node say: all of them when it is `alone`, and in a lending composition the ones of its own step. An approval moves nothing, and an unwrap leaves the money with its owner. */
function stateOf(node: Raw, alone: boolean, attempts: readonly Move[], row: Pick<Row, 'flow' | 'observed'>, recent: boolean): 'NONE' | 'ASKED' | 'LANDED' {
  const moves = attempts.filter(({ step }) => !/APPROV/i.test(step) && step !== 'UNWRAP'), own = !alone && moves.some(({ step }) => LENDING.has(step)) ? moves.filter(({ step }) => step === String(node.actionType).toUpperCase()) : moves;
  if (own.some(({ state }) => ON_CHAIN.has(state))) return 'LANDED';
  const unwrapping = attempts.some(({ step, state }) => step === 'UNWRAP' && ASKED.has(state));
  return unwrapping && row.observed || own.some(({ state }) => state === 'PREPARED' ? SWAPS.has(row.flow) && recent : ASKED.has(state) && (row.observed || recent && state !== 'NOT_FOUND')) ? 'ASKED' : 'NONE';
}

type Amount = { readonly units: bigint; readonly operations: number };
export type OwnerOperations = { readonly ok: true; /** On top of open work. */ readonly held: ReadonlyMap<string, Amount>; /** Of what is held, open work included: what may have left already. */ readonly sent: ReadonlyMap<string, bigint>;
  readonly landed: readonly LandedMove[]; /** The open work it did, for `commitments.ts` to count no more. */ readonly left: LeftWork } | { readonly ok: false; readonly code: string };
export async function operationsOf(db: Queryable, tenantId: string, owner: HoldsOwner, now: Date, options: Pick<CommitmentOptions, 'feeOnTop'> = {}): Promise<OwnerOperations> {
  const address = owner.namespace === 'eip155' ? owner.address.toLowerCase() : owner.address, self = { ...owner, address }, before = (ms: number) => new Date(now.getTime() - ms);
  try {
    const { rows } = await db.query<Row>(OPERATIONS, [tenantId, owner.namespace, address, now, MOST + 1, before(LANDED_MS), before(UNANSWERED_MS), UNWATCHED]);
    if (rows.length > MOST) return { ok: false, code: 'HOLDS_TOO_MANY' };
    const held = new Map<string, Amount>(), sent = new Map<string, bigint>(), landed: LandedMove[] = [], left = new Map<string, 'DONE' | 'ON_ITS_WAY'>(), taken = new Set<string>();
    // Oldest first: a step is done by the first execution of its workflow (`workflow-runs/observe.ts`), and by one only.
    for (const row of rows.toReversed()) {
      const workflow = workflowOf(recordOf(row.lines)), nodes = array(workflow.nodes).map(object), at = new Date(row.updated_at), recent = at > before(UNANSWERED_MS), attempts = array(row.attempts).map(object).map(item => ({ step: String(item.step), state: String(item.state) }));
      const states = nodes.map(node => stateOf(node, nodes.length === 1, attempts, row, recent));
      if (nodes.length ? states.every(state => state === 'NONE') : !attempts.some(({ state }) => ASKED.has(state) || ON_CHAIN.has(state))) continue;
      const spent = nodes.map((node, index) => states[index] === 'NONE' ? [] : spentBy(node, self, options.feeOnTop === true));
      if (!spent.length || spent.some(item => item === null)) return { ok: false, code: 'HOLDS_UNREADABLE' };
      const hash = array(row.steps).length ? hashOf(workflow) : null, free = (id: unknown) => typeof id === 'string' && !taken.has(id) ? id : undefined;
      // A second execution for the same step, from another tab say, is held by itself: both can still be answered.
      const work = free(row.step) ?? array(row.steps).map(object).filter(step => step.hash === hash).map(step => free(step.id)).find(Boolean) ?? free(row.handoff);
      if (work) taken.add(work);
      const unwrapped = attempts.some(({ step, state }) => step === 'UNWRAP' && ON_CHAIN.has(state)), asked = new Map<string, bigint>();
      let moving = false;
      for (const [index, items] of (spent as readonly (readonly Spent[])[]).entries()) for (const item of items) {
        // What it unwrapped is the network's own coin by now.
        const asset = unwrapped ? `${item.network}:native` : item.key;
        if (states[index] === 'ASKED') { asked.set(asset, (asked.get(asset) ?? 0n) + item.units); continue; }
        const onItsWay = item.to !== undefined && row.observed && attempts.some(({ step, state }) => state === 'CONFIRMED' && !/APPROV/i.test(step)); moving ||= onItsWay;
        landed.push({ asset, network: item.network, units: item.units.toString(), at: at.toISOString(), ...onItsWay && item.own ? { to: item.to! } : {} });
      }
      // Open work counts what the step asked for. Once that is unwrapped it is another coin, so the step's own input is done there and the coin is held here.
      const counted = work !== undefined && !unwrapped;
      if (work && (unwrapped || !states.includes('ASKED'))) left.set(work, moving || states.includes('ASKED') ? 'ON_ITS_WAY' : 'DONE');
      for (const [key, units] of asked) {
        sent.set(key, (sent.get(key) ?? 0n) + units);
        if (!counted) { const more = held.get(key); held.set(key, { units: (more?.units ?? 0n) + units, operations: (more?.operations ?? 0) + 1 }); }
      }
    }
    return { ok: true, held, sent, landed, left };
  } catch { return { ok: false, code: 'HOLDS_UNAVAILABLE' }; }
}

/** Both of them, asset by asset. What was asked for is also marked, because it may have left the balance already. */
export async function walletHoldsOf(db: Queryable, tenantId: string, owner: HoldsOwner, now: Date, options: Pick<CommitmentOptions, 'feeOnTop' | 'prepareCatalogs' | 'gasApart'> = {}): Promise<WalletHolds> {
  const own = await operationsOf(db, tenantId, owner, now, options);
  if (!own.ok) return unknown(own.code);
  const open = await commitmentsOf(db, tenantId, owner, now, { ...options, left: own.left });
  if (!open.ok) return unknown(open.code);
  const keys = [...new Set([...open.byAsset.keys(), ...own.held.keys()])].toSorted(), least = (a: bigint, b: bigint) => a < b ? a : b;
  return { code: null, landed: own.landed, ...open.gas ? { gas: open.gas } : {}, held: keys.map(asset => { const needed = open.byAsset.get(asset), more = own.held.get(asset), units = (needed?.units ?? 0n) + (more?.units ?? 0n);
    return { asset, units: units.toString(), sent: least(units, own.sent.get(asset) ?? 0n).toString(), operations: (needed?.workflows ?? 0) + (more?.operations ?? 0) }; }) };
}
/** This deployment's records, by the database every surface shares. Loaded on first use, as the portfolio readers are. */
export function deploymentHolds(env: Env = process.env): HoldReader {
  return async (owner, now) => {
    try {
      const { db, tenantId } = await (await import('./platform-state-host.ts')).platformStateHost(env);
      return await walletHoldsOf(db, tenantId, owner, now, { feeOnTop: platformFeeActivation(env).collection.active });
    } catch { return unknown('HOLDS_UNAVAILABLE'); }
  };
}

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P10): which swap was the wallet's last, from its own activity: the execution records the history lists, and the swaps completed inside workflow runs (one
 * confirmation, alone or among other steps), which have no such record. The newer of the two is the last one. Read only, of the wallet shown and under its own proof.
 */
import type { Workflow } from '../domain/initial-workflow';
import { cryptoInputOf } from '../domain/crypto-action-picker';
import { networkIdentity } from '../domain/network-registry';
import { SWAP_AMOUNT, type LastSwap, type SwapMade } from '../domain/last-swap';
import { dashboardRunTitle, object, projectDashboardRun, workflowRunId } from '../lib/dashboard/run-mapping';
import type { DashboardDetailResponse, DashboardLastSwap, DashboardSnapshot } from '../lib/dashboard/types';

const WORD = /^\S{1,64}$/;
/** The swap one card holds, as the card names it; null for any other card, and for one no button can say exactly. */
export function swapOfNode(node: unknown): SwapMade | null {
  if (!object(node)) return null;
  let input: ReturnType<typeof cryptoInputOf>;
  try { input = cryptoInputOf(node as unknown as Workflow['nodes'][number]); } catch { return null; }
  const selection = input?.selection;
  return input && selection?.action === 'swap' && selection.to && SWAP_AMOUNT.test(input.amount) && WORD.test(selection.from) && WORD.test(selection.to) && networkIdentity(selection.network)?.environment === 'MAINNET'
    ? { network: selection.network, from: selection.from, to: selection.to, amount: input.amount } : null;
}
/** The swap a run's record holds. */
export function swapOfRecord(record: unknown): SwapMade | null {
  if (!object(record)) return null;
  const workflow = [record.workflow, object(record.review) ? record.review.workflow : null].find(value => object(value) && Array.isArray(value.nodes)) as { readonly nodes: readonly unknown[] } | undefined;
  for (const node of [...workflow?.nodes ?? []].reverse()) { const swap = swapOfNode(node); if (swap) return swap; }
  return null;
}

/** At most this many pages of the history are read: beyond them nobody may say there is none. */
const PAGES_MAX = 5;
export type ActivityReads = { snapshot(address: string, cursor: string | null): Promise<DashboardSnapshot>; detail(address: string, runId: string): Promise<DashboardDetailResponse>; workflowSwap(address: string): Promise<DashboardLastSwap> };
type Recorded = { readonly runId: string; readonly at: string | null } | 'NONE' | 'UNREAD';
/** The newest completed swap that has an execution record. Workflow runs in the same list are left to `workflowSwap`. */
async function recorded(address: string, read: ActivityReads): Promise<Recorded> {
  let cursor: string | null = null;
  for (let page = 0; page < PAGES_MAX; page++) {
    const { connection, runs, hasMore, next } = await read.snapshot(address, cursor);
    if (connection !== 'CONNECTED') return 'UNREAD';
    const run = runs.find(item => !workflowRunId(item.runId) && dashboardRunTitle(item) === 'Swap' && projectDashboardRun(item).status.startsWith('Completed'));
    if (run) return { runId: run.runId, at: run.updatedAt ?? run.createdAt };
    if (!hasMore) return 'NONE';
    if (!next) break;
    cursor = next;
  }
  return 'UNREAD';
}
const instant = (at: string | null) => { const value = at ? Date.parse(at) : NaN; return Number.isFinite(value) ? value : 0; };
export async function readLastSwap(address: string, read: ActivityReads): Promise<LastSwap> {
  try {
    const [record, inRun] = await Promise.all([recorded(address, read), read.workflowSwap(address)]);
    // Either one missing could hold a newer swap: nothing is called the last one then.
    if (record === 'UNREAD' || inRun.connection !== 'CONNECTED') return { kind: 'UNREAD' };
    const own = record === 'NONE' ? null : record;
    if (!own && !inRun.swap) return { kind: 'NONE' };
    const run = inRun.swap && (!own || instant(inRun.swap.at) >= instant(own.at)) ? inRun.swap : null, at = run ? run.at : own!.at;
    const swap = run ? swapOfNode(run.node) : swapOfRecord((await read.detail(address, own!.runId)).detail?.record);
    return swap ? { kind: 'MADE', swap, at } : { kind: 'UNREADABLE', at };
  } catch { return { kind: 'UNREAD' }; }
}

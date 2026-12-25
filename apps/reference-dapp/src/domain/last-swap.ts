// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P10): "repeat my last swap". The chat showed the person's activity and, asked in other words, said it could not read it. The page reads the same activity the
 * card draws, FloFi answers from it, and no model is told any of it: it only asks for this by a closed field (`show_activity`).
 *
 * Read only, of the wallet shown and its own session. Nothing here prepares anything: the button is an ordinary request in the chat's exact grammar, with its own quote, Review and signature.
 */
import type { Workflow } from './initial-workflow';
import { cryptoInputOf } from './crypto-action-picker';
import { networkIdentity } from './network-registry';
import { DEFAULT_SLIPPAGE } from './slippage-policy';
import { dashboardRunTitle, object, projectDashboardRun, workflowRunId } from '../lib/dashboard/run-mapping';
import type { DashboardDetailResponse, DashboardSnapshot } from '../lib/dashboard/types';

export type SwapMade = { readonly network: string; readonly from: string; readonly to: string; readonly amount: string };
export type LastSwap = { readonly kind: 'MADE'; readonly swap: SwapMade; readonly at: string | null } | { readonly kind: 'PLAN'; readonly planId: string; readonly at: string | null }
  /** `UNREADABLE`: there is one, and its record keeps no amounts here. `UNREAD`: the activity could not be read, or not all of it. */
  | { readonly kind: 'UNREADABLE'; readonly at: string | null } | { readonly kind: 'NONE' | 'UNREAD' };

const AMOUNT = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/, WORD = /^\S{1,64}$/;
/** The swap a run's record holds, as its card names it; the last one when it holds several. */
export function swapOfRecord(record: unknown): SwapMade | null {
  if (!object(record)) return null;
  const workflow = [record.workflow, object(record.review) ? record.review.workflow : null].find(value => object(value) && Array.isArray(value.nodes)) as Workflow | undefined;
  for (const node of [...workflow?.nodes ?? []].reverse()) {
    let input: ReturnType<typeof cryptoInputOf>;
    try { input = cryptoInputOf(node); } catch { continue; }
    const selection = input?.selection;
    if (input && selection?.action === 'swap' && selection.to && AMOUNT.test(input.amount) && WORD.test(selection.from) && WORD.test(selection.to) && networkIdentity(selection.network)?.environment === 'MAINNET')
      return { network: selection.network, from: selection.from, to: selection.to, amount: input.amount };
  }
  return null;
}
/** The button under the answer, and the request it stands for (`swapButtonRequest`). */
export const swapButton = ({ amount, from, to, network }: SwapMade, language: 'EN' | 'PT'): string =>
  language === 'PT' ? `Trocar ${amount.replace('.', ',')} ${from} por ${to} na ${network} de novo` : `Swap ${amount} ${from} to ${to} on ${network} again`;
/** FloFi's own button, exactly as it writes it, as the sentence of the chat's exact grammar (`parseLocalCommand`); null for any other words. Never read from what a person types. */
export function swapButtonRequest(text: string): string | null {
  const match = /^(?:Swap (\S+) (\S+) to (\S+) on (.+) again|Trocar (\S+) (\S+) por (\S+) na (.+) de novo)$/.exec(text), [amount, from, to, network] = match ? match[1] ? match.slice(1, 5) : match.slice(5, 9) : [];
  const figure = match && !match[1] ? amount!.replace(',', '.') : amount;
  return figure && AMOUNT.test(figure) && networkIdentity(network!)?.environment === 'MAINNET' ? `swap ${figure} ${from} to ${to} on ${network} slippage ${DEFAULT_SLIPPAGE} bps` : null;
}

/** At most this many pages of the activity are read: beyond them nobody may say there is none. */
const PAGES_MAX = 5;
export type ActivityReads = { snapshot(address: string, cursor: string | null): Promise<DashboardSnapshot>; detail(address: string, runId: string): Promise<DashboardDetailResponse> };
/** `plans`: the plans this wallet saved, by the id of their workflow. */
export async function readLastSwap(address: string, plans: ReadonlySet<string>, read: ActivityReads): Promise<LastSwap> {
  try {
    let cursor: string | null = null;
    for (let page = 0; page < PAGES_MAX; page++) {
      const { connection, runs, hasMore, next } = await read.snapshot(address, cursor);
      if (connection !== 'CONNECTED') return { kind: 'UNREAD' };
      const run = runs.find(item => dashboardRunTitle(item) === 'Swap' && projectDashboardRun(item).status.startsWith('Completed'));
      if (run) {
        const at = run.updatedAt ?? run.createdAt, swap = workflowRunId(run.runId) ? null : swapOfRecord((await read.detail(address, run.runId)).detail?.record);
        return swap ? { kind: 'MADE', swap, at } : plans.has(run.workflowId) ? { kind: 'PLAN', planId: run.workflowId, at } : { kind: 'UNREADABLE', at };
      }
      if (!hasMore) return { kind: 'NONE' };
      if (!next) break;
      cursor = next;
    }
  } catch { /* not read */ }
  return { kind: 'UNREAD' };
}

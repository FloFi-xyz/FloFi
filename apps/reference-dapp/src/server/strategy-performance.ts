// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): how the strategies of this session's wallets did. The wallets come from the session, never from the request, and each one's facts from where the
 * automations run (`automationOperation`, which proves the owner again). The closes are of the price history this server already reads for the backtest, with the same key, quota and pauses. A figure is
 * only ever given back to the person who asked: none of it is part of a request to a model.
 */
import { priceSubjectKey } from '../automations/expression';
import { performanceOf, pricedSubjects, type Closes, type StrategiesFacts, type StrategyPerformance } from '../domain/strategy-performance';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { mapBounded, READ_FAN_OUT, SOURCE_FAN_OUT } from '../platform/bounded-reads';
import { automationOperation } from './automation-operation';
import { accountWalletPrincipals, historyPrincipals } from './history-principals';
import type { PriceHistoryPort } from './price-history';

export type OwnedPerformance = StrategyPerformance & { readonly owner: WorkflowOwner };
export type StrategiesView = { readonly strategies: readonly OwnedPerformance[]; /** How many of this session's wallets were asked. */ readonly wallets: number;
  /** Wallets that did not answer, could not be listed or were past the limit: their strategies are missing here, not gone. */ readonly unread: number; /** A wallet has more strategies than were read. */ readonly more?: true;
  /** Closes of something they hold or spent could not be read now: a value or a result may be missing for that alone. */ readonly pricesUnread?: true };
type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
/** More than these are not asked for in one read: what is past them is missing, which is said. */
export const STRATEGY_READ_LIMITS = Object.freeze({ wallets: 6, prices: 12 });
type Seams = { readonly principals?: () => Promise<readonly WorkflowOwner[]>; readonly facts?: (owner: WorkflowOwner) => Promise<Result<StrategiesFacts>>; readonly history?: PriceHistoryPort | null; readonly now?: number };

export async function readStrategies(seams: Seams = {}): Promise<Result<StrategiesView>> {
  // `historyPrincipals` goes on without the account's wallets when they cannot be listed. Here that is said: some of the person's strategies are not in the answer.
  let unlisted = 0;
  const listed = () => historyPrincipals({ account: () => accountWalletPrincipals(process.env, { unread: 'throw' }).catch((error: unknown) => { unlisted = 1; throw error; }) });
  const all = await (seams.principals ?? listed)(), asked = all.slice(0, STRATEGY_READ_LIMITS.wallets).map(({ namespace, address }): WorkflowOwner => ({ namespace, address }));
  const facts = seams.facts ?? ((owner: WorkflowOwner) => automationOperation<StrategiesFacts>('performance', [], owner));
  const reads = await mapBounded(asked, READ_FAN_OUT, async owner => ({ owner, read: await facts(owner).catch((): Result<StrategiesFacts> => ({ ok: false, code: 'AUTOMATION_UNAVAILABLE' })) }));
  const answered = reads.flatMap(({ owner, read }) => read.ok && Array.isArray(read.value?.strategies) ? read.value.strategies.map(item => ({ owner, facts: item })) : []), refused = reads.flatMap(({ read }) => !read.ok ? [read.code] : Array.isArray(read.value?.strategies) ? [] : ['AUTOMATION_UNAVAILABLE']);
  if (asked.length && refused.length === asked.length) return { ok: false, code: refused[0]! };
  const wanted = pricedSubjects(answered.map(item => item.facts)), subjects = wanted.slice(0, STRATEGY_READ_LIMITS.prices), history = !subjects.length ? null : seams.history !== undefined ? seams.history : (await import('./price-history')).deploymentPriceHistory(process.env);
  const answers = history ? await mapBounded(subjects, SOURCE_FAN_OUT, async subject => [priceSubjectKey(subject), await history.daily(subject, 'OPEN').catch(() => null)] as const) : [];
  const closes: Closes = new Map(answers.flatMap(([key, answer]) => answer?.ok ? [[key, answer.closes] as const] : [])), now = seams.now ?? Date.now();
  return { ok: true, value: { strategies: answered.map(item => ({ ...performanceOf(item.facts, closes, now), owner: item.owner })), wallets: asked.length, unread: refused.length + all.length - asked.length + unlisted,
    ...reads.some(({ read }) => read.ok && read.value.more) ? { more: true as const } : {}, ...closes.size < wanted.length ? { pricesUnread: true as const } : {} } };
}

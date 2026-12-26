// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P05): who sees a Guardian of several wallets. It is one rule, in one of them, and what it finds is worked out from all of them: the proof of one wallet is no proof of the
 * others. Whoever asks and did not prove every one (by the account that holds them, by each wallet's own session, or by the grant of a chat) gets the rule itself, so they can pause or delete it, and nothing it found:
 * no other wallet, figure, alert or check. `hidden` says so, and such a view is never what an edit starts from: it would drop the other wallets. Applied where every caller passes (`server/automation-operation.ts`). Pure.
 */
import { ownerKey, PORTFOLIO_TARGET } from './guardian.ts';
import type { OccurrenceView, OverviewView, RuleHistoryView, RuleView } from './views.ts';

export const GUARDIAN_WALLETS_NOT_PROVEN = 'GUARDIAN_WALLETS_NOT_PROVEN';
type Proven = ReadonlySet<string>;
const hidden = ({ guardian }: Pick<RuleView, 'guardian'>, proven: Proven): boolean => guardian?.scope.kind === 'PORTFOLIO' && guardian.scope.wallets.some(wallet => !proven.has(ownerKey(wallet)));
function ruleShown(rule: RuleView, proven: Proven): RuleView {
  const { guardian } = rule;
  if (!guardian || guardian.scope.kind !== 'PORTFOLIO' || !hidden(rule, proven)) return rule;
  return { ...rule, lastOutcome: rule.lastOutcome === 'GUARDIAN_WALLET_REVOKED' ? rule.lastOutcome : null, pending: 0, guardian: { ...guardian, hidden: true, scope: { ...guardian.scope, wallets: guardian.scope.wallets.filter(wallet => proven.has(ownerKey(wallet))) },
    attention: guardian.attention === 'REVOKED' ? 'REVOKED' : null, report: { asOf: rule.lastEvaluationAt ?? rule.createdAt, scan: 'UNAVAILABLE', code: GUARDIAN_WALLETS_NOT_PROVEN, targets: [], untracked: 0 } } };
}
/** An alert without its rule does not say which wallets it is about: the page reads it again with its rule. */
const alone = (alert: OccurrenceView): OccurrenceView => alert.guardian?.targets.some(target => target.network === PORTFOLIO_TARGET) ? { ...alert, guardian: { targets: [], prepare: null } } : alert;
const has = (value: object, ...keys: readonly string[]): boolean => keys.every(key => Object.hasOwn(value, key));

/** What an automation operation answers, for somebody who proved these wallets. */
export function shownTo<T>(value: T, wallets: readonly { readonly namespace: string; readonly address: string }[]): T {
  if (!value || typeof value !== 'object') return value;
  const proven: Proven = new Set(wallets.map(ownerKey));
  if (has(value, 'rules', 'pending', 'recent')) {
    const view = value as unknown as OverviewView, listed = new Set(view.rules.map(rule => rule.ruleId)), apart = new Set(view.rules.filter(rule => hidden(rule, proven)).map(rule => rule.ruleId));
    const kept = (alerts: readonly OccurrenceView[]) => alerts.flatMap(alert => apart.has(alert.ruleId) ? [] : [listed.has(alert.ruleId) ? alert : alone(alert)]);
    return { ...view, rules: view.rules.map(rule => ruleShown(rule, proven)), pending: kept(view.pending), recent: kept(view.recent) } as T;
  }
  if (has(value, 'rule', 'entries', 'occurrences')) {
    const view = value as unknown as RuleHistoryView;
    return hidden(view.rule, proven) ? { ...view, rule: ruleShown(view.rule, proven), entries: [], occurrences: [] } as T : value;
  }
  if (has(value, 'ruleId', 'executionMode')) return ruleShown(value as unknown as RuleView, proven) as T;
  return has(value, 'occurrenceId', 'dueAt') ? alone(value as unknown as OccurrenceView) as T : value;
}

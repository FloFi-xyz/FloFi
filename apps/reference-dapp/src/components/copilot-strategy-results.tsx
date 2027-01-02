// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): the chat's card for a question about how strategies did: one of them open, or every one that fits side by side, the best first. It reads what the Agents
 * page reads and draws its rows. Nothing it shows is told to a model: the conversation keeps that it was shown, and which strategy "it" is now.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { noStrategy, strategiesProblem, StrategyGaps, StrategyRows } from '../appv2/strategies';
import { WaitingLine } from '../appv2/waiting';
import { AUTOMATION_RECALL, NO_RULES, targetStrategies, type AutomationReport, type RuleMemory } from '../domain/automation-changes';
import type { ManageCall } from '../domain/automation-rules';
import { ranked } from '../domain/strategy-performance';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { useLocale } from '../i18n/locale';
import type { OwnedPerformance } from '../server/strategy-performance';
import { readStrategyPerformance, type StrategiesAnswer } from '../state/strategies';
import styles from './copilot-automation-calls.module.css';

export type CopilotStrategyResultsProps = { readonly call: ManageCall; readonly memory?: RuleMemory | undefined; readonly onReport: (report: AutomationReport) => void; readonly disabled?: boolean | undefined; readonly dismiss: () => void;
  /** A wallet is connected, whether or not it was verified. */ readonly connected?: boolean | undefined; /** The account the page was loaded for: with another one signed in, nothing is read. */ readonly scope?: string | undefined };
export function CopilotStrategyResults({ call, memory = NO_RULES, onReport, disabled = false, dismiss, connected = false, scope }: CopilotStrategyResultsProps) {
  const { t, language } = useLocale(), title = useId(), [answer, setAnswer] = useState<StrategiesAnswer | null>(null), [reads, setReads] = useState({ asked: 0, answered: -1 }), busy = reads.answered !== reads.asked, report = useRef(onReport), told = useRef(false);
  report.current = onReport;
  const view = answer?.ok ? answer.value : null, found = useMemo(() => view && targetStrategies(call.target, view.strategies, call.meant ?? null), [view, call]);
  const strategies = (found ? found.strategies.length > 1 ? ranked(found.strategies) : found.strategies : []) as readonly OwnedPerformance[];
  useEffect(() => { let live = true; const { asked } = reads; void readStrategyPerformance(scope).then(value => { if (live) { setAnswer(value); setReads(now => ({ ...now, answered: asked })); } }); return () => { live = false; }; }, [scope, reads.asked]);
  // Another wallet connected or verified: there may be something to show now.
  useEffect(() => { const changed = () => setReads(now => ({ ...now, asked: now.asked + 1 })); window.addEventListener(WALLET_PROOF_CHANGED, changed); return () => window.removeEventListener(WALLET_PROOF_CHANGED, changed); }, []);
  useEffect(() => {
    if (!found || told.current) return;
    told.current = true;
    const places = strategies.map(({ owner, strategyId }) => ({ owner: `${owner.namespace}:${owner.address}`, ruleId: strategyId }));
    report.current({ text: null, recall: found.fits && places.length || view?.unread || view?.more ? AUTOMATION_RECALL.PERFORMANCE : AUTOMATION_RECALL.NONE, ...places.length ? { memory: places.length === 1 ? { places: memory.places, last: places[0]! } : { places, last: null } } : {} });
  }, [found]);
  const failure = answer && !answer.ok ? strategiesProblem(answer.code, t, language) : null, none = view && !view.strategies.length ? noStrategy(view, connected) : null, again = () => setReads(now => ({ ...now, asked: now.asked + 1 }));
  return <section className={`automation-card copilot-automation-manager ${styles.card}`} aria-labelledby={title}>
    <h3 id={title}>{t('Strategy results')}</h3>
    {!answer && <WaitingLine>{t('Loading your strategies…')}</WaitingLine>}
    {failure && <p className={styles.problem} role="alert">{failure.text}</p>}
    {none && <p>{t(none)}</p>}
    {found && !found.fits && <p>{t('None of these fits that:')}</p>}
    {strategies.length > 1 && <p className={styles.note}>{t('Ordered by return for the time invested.')}</p>}
    {strategies.length > 0 && <StrategyRows strategies={strategies} compared={strategies.length > 1} open={strategies.length === 1} flush/>}
    {view && <StrategyGaps view={view} again={again} busy={busy} flush/>}
    <div className="automation-row-actions copilot-options">
      {failure?.again && <button type="button" className="chat-action" data-variant="primary" disabled={disabled} aria-busy={busy || undefined} aria-disabled={busy || undefined} onClick={() => { if (!busy) again(); }}>{t(busy ? 'Refreshing…' : 'Retry')}</button>}
      <a className="chat-action" data-variant="secondary" href="/app/agents#strategies">{t('Open Agents')}</a>
      <button type="button" className="chat-action" data-variant="secondary" disabled={disabled} onClick={dismiss}>{t('Close')}</button>
    </div>
  </section>;
}

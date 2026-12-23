// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): what FloFi read for a condition, as its owner sees it: before it is saved (`ConditionPreview`), on the rule's card, in its history and
 * beside a proposal (`ConditionReadings`). A figure of the owner's own wallet is shown here and nowhere else: these components are drawn on the owner's own pages only.
 *
 * Whether a value is known is its truth, never its code: a position without a debt has a code and no value, and its comparison is decided. A value that could not be read is said in
 * words, with its reason, and is never shown as a number.
 */
import { useEffect, useState } from 'react';
import { previewCondition } from '../app/automation-reads';
import type { AutomationInput } from '../automations/definition';
import { ERROR_TEXT, formatWhen, readingProblem } from '../automations/explain';
import { durationText, EXPRESSION_VERSION, expressionText, hasSustained, METRIC_LABEL, predicateText, readingText, type Expression, type Predicate, type Truth } from '../automations/expression';
import type { ConditionPreviewView, ConditionReportView } from '../automations/views';
import { conditionLeaves } from '../domain/condition-draft';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { useLocale } from '../i18n/locale';
import styles from './condition-editor.module.css';

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** The sources a reading names (`Reading.source`), as a person reads them. */
const SOURCE_NAME: Readonly<Record<string, string>> = { CHAINLINK: 'Chainlink', COINGECKO: 'CoinGecko', FLOFI_ONCHAIN: 'FloFi, from the chain', DEFILLAMA: 'DefiLlama', FLOFI_PORTFOLIO: 'FloFi, from your wallet',
  FIXTURE: 'fixture · MOCKED' };
/** "Chainlink", "Chainlink and CoinGecko": a joined code names every source of the figure. */
export function sourceText(codes: readonly string[], t: (key: string) => string): string {
  return codes.flatMap(code => code.split('+')).map(code => SOURCE_NAME[code] ? t(SOURCE_NAME[code]) : code).join(' + ');
}
const TRUTH_TEXT: Readonly<Record<Truth, string>> = { TRUE: 'Met', FALSE: 'Not met', UNKNOWN: 'Not known' };

/** Every comparison of one evaluation: what was read, whether it held, from where and when; then the parts that have to hold for a time. */
export function ConditionReadings({ expression, report, timezone, whole = true, title }: { /** The rule's condition, or null when this page cannot read it. */ expression: Expression | null; report: ConditionReportView;
  timezone: string; /** Says whether the condition as a whole was met. */ whole?: boolean; /** Names the list, as a region of its own. */ title?: string }) {
  const { t, language } = useLocale(), leaves = expression && !report.earlier ? conditionLeaves(expression) : new Map();
  return <div className={styles.report} data-condition-report={report.truth} {...title ? { role: 'region', 'aria-label': title } : {}}>
    {title && <strong>{title}</strong>}
    {report.earlier && <p className={styles.note}>{t('Read before the last edit of this automation, so these comparisons may not be the ones it makes now.')}</p>}
    <ul className={styles.readings}>{report.leaves.map(leaf => {
      const node = leaves.get(leaf.id), predicate = node?.op === 'IS' && node.metric === leaf.metric ? node as Predicate : null;
      const name = predicate ? predicateText(predicate, language) : node?.op === 'DURING' && leaf.metric === null ? expressionText({ version: EXPRESSION_VERSION, root: node, checkEveryMinutes: 15 }, language, timezone)
        : leaf.metric ? t(METRIC_LABEL[leaf.metric]) : t('Days and times');
      // Evidence whose comparison is no longer the rule's still says its own unit.
      const value = leaf.value !== null && leaf.metric ? readingText(predicate ?? { metric: leaf.metric, subject: { symbol: '' } } as unknown as Predicate, leaf.value, language) : leaf.code ? readingProblem(leaf.code, language) : null;
      return <li key={leaf.id} data-truth={leaf.truth}>
        <span className={styles.what}>{capital(name)}</span>
        <span className={styles.read}>{value && <strong>{value}</strong>}<span className={styles.truth}>{t(TRUTH_TEXT[leaf.truth])}</span></span>
        {(leaf.source || leaf.observedAt) && <span className={styles.meta}>{[leaf.source ? sourceText([leaf.source], t) : null, leaf.observedAt ? formatWhen(leaf.observedAt, timezone, language) : null].filter(Boolean).join(' · ')}</span>}
      </li>;
    })}</ul>
    {(report.sustained ?? []).map(part => {
      const held = part.since && part.seen ? Math.min(part.minutes, Math.max(0, Math.floor((Date.parse(part.seen) - Date.parse(part.since)) / 60_000))) : null;
      return <p key={part.id} className={styles.note} data-sustained={part.id}>{held === null ? t('The part that has to hold for {0} is not counting now.', durationText(part.minutes, language))
        : t('The part that has to hold for {0} has held for {1} at the checks so far, since {2}.', durationText(part.minutes, language), held ? durationText(held, language) : t('less than a minute'), formatWhen(part.since!, timezone, language))}</p>;
    })}
    {whole && <p className={styles.whole}>{t(report.truth === 'TRUE' ? 'The whole condition is met.' : report.truth === 'FALSE' ? 'The whole condition is not met.' : 'FloFi cannot say whether the whole condition is met, because a value it needs is not known.')}</p>}
  </div>;
}

/** Puts the keyboard on the first thing a condition still misses: the field it is about, or its own words where no one field is. */
export function focusConditionProblem(root: ParentNode): void {
  const problem = root.querySelector<HTMLElement>('[data-condition-editor] [data-issue]');
  (problem && [...root.querySelectorAll<HTMLElement>('[data-condition-editor] [aria-describedby]')].find(field => field.getAttribute('aria-describedby') === problem.id) || problem)?.focus();
}

/**
 * The current value of every comparison, read once by the engine's own `preview` when the review opens and again when asked. It saves nothing, and a value that cannot be read never
 * stops the person from saving: the server decides that when they create the automation.
 */
export function ConditionPreview({ owner, input, expression, timezone }: { owner: WorkflowOwner; /** What is asked: the condition alone, without the action it would prepare. */ input: AutomationInput;
  expression: Expression; timezone: string }) {
  const { t } = useLocale(), [attempt, setAttempt] = useState(0), key = JSON.stringify([owner.namespace, owner.address, input, attempt]);
  const [read, setRead] = useState<{ readonly key: string; readonly value: ConditionPreviewView | null; readonly code: string | null } | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    void previewCondition(owner, input, stop.signal).then(result => setRead({ key, value: result.ok ? result.value : null, code: result.ok ? null : result.code }), () => undefined);
    return () => stop.abort();
    // The input and the owner are rebuilt on every render: the read keys on what they say.
  }, [key]);
  const current = read?.key === key ? read : null, report = current?.value?.report ?? null, unknown = report?.leaves.filter(leaf => leaf.truth === 'UNKNOWN').length ?? 0;
  return <section className={styles.preview} aria-label={t('Values now')}>
    <div className={styles.previewHead}><strong>{t('Values now')}</strong>
      <button type="button" className={styles.quiet} disabled={!current} onClick={() => setAttempt(n => n + 1)}>{t('Read again')}</button></div>
    <div role="status">
      {!current && <p className={styles.note}>{t('Reading the values now…')}</p>}
      {current?.code && <p className={styles.problem}>{t('FloFi could not read the values now.')} {ERROR_TEXT[current.code] ? t(ERROR_TEXT[current.code]!) : t('FloFi could not complete this ({0}).', current.code)}</p>}
      {current && !current.code && !report && <p className={styles.problem}>{t('FloFi could not read the values now.')}</p>}
      {unknown > 0 && <p className={styles.problem}>{t(unknown === 1 ? 'One of these values cannot be read now.' : '{0} of these values cannot be read now.', String(unknown))} {t('You can still save. A check that cannot read a value it needs changes nothing and proposes nothing.')}</p>}
      {report?.truth === 'TRUE' && <p className={styles.note}>{t('The condition is met now. After you save, FloFi waits until it stops being met and is met again, and only then tells you.')}</p>}
    </div>
    {report && <ConditionReadings expression={expression} report={report} timezone={timezone} whole={report.truth !== 'TRUE' && !hasSustained(expression)}/>}
    {hasSustained(expression) && <p className={styles.note}>{t('A part that has to hold for a time starts counting at the first check after you save.')}</p>}
  </section>;
}

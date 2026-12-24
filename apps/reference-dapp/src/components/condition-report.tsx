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
import page from '../appv2/page.module.css';
import { Room, useSlow } from '../appv2/waiting';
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
    {report.earlier && <p className={styles.note}>{t('Read before the last edit.')}</p>}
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
    {whole && <p className={styles.whole}>{t(report.truth === 'TRUE' ? 'The whole condition is met.' : report.truth === 'FALSE' ? 'The whole condition is not met.' : 'Not known now: a value is missing.')}</p>}
  </div>;
}

/** Puts the keyboard on the first thing a condition still misses: the field it is about, or its own words where no one field is. */
export function focusConditionProblem(root: ParentNode): void {
  const problem = root.querySelector<HTMLElement>('[data-condition-editor] [data-issue]');
  (problem && [...root.querySelectorAll<HTMLElement>('[data-condition-editor] [aria-describedby]')].find(field => field.getAttribute('aria-describedby') === problem.id) || problem)?.focus();
}

/** Every comparison of a condition before its values are known: its words, and the room of what comes beside them, so the values take their place and move nothing. */
function ReadingsAwaited({ expression, timezone, sources, slow }: { readonly expression: Expression; readonly timezone: string; readonly sources: (predicate: Predicate) => readonly string[]; /** The wait is long enough to be said. */ readonly slow: boolean }) {
  const { t, language } = useLocale(), at = new Date().toISOString();
  return <div className={styles.report}><ul className={styles.readings}>{[...conditionLeaves(expression).values()].map((node, index) => <li key={node.id}>
    <span className={styles.what}>{capital(node.op === 'IS' ? predicateText(node, language) : expressionText({ version: EXPRESSION_VERSION, root: node, checkEveryMinutes: 15 }, language, timezone))}</span>
    <span className={`${styles.read} ${styles.held}`}>{slow && index === 0 && <span className={styles.truth} aria-hidden="true">{t('Reading the values now…')}</span>}<Room like={`${node.op === 'IS' ? `${readingText(node, node.value, language)} ` : ''}${t(TRUTH_TEXT.FALSE)}`}/></span>
    {node.op === 'IS' && <span className={styles.meta}><Room like={[sourceText(sources(node), t), formatWhen(at, timezone, language)].filter(Boolean).join(' · ')}/></span>}
  </li>)}</ul></div>;
}
/**
 * The current value of every comparison, read once by the engine's own `preview` when the review opens and again when asked. It saves nothing, and a value that cannot be read never
 * stops the person from saving: the server decides that when they create the automation.
 */
export function ConditionPreview({ owner, input, expression, timezone, enabled = true, sources = () => [] }: { owner: WorkflowOwner; /** What is asked: the condition alone, without the action it would prepare. */ input: AutomationInput;
  expression: Expression; timezone: string; /** False while it is not known that these values can be read here: nothing is asked yet, and the box keeps its place. */ enabled?: boolean | undefined;
  /** Where each value is read from, for the room of its line. */ sources?: ((predicate: Predicate) => readonly string[]) | undefined }) {
  const { t } = useLocale(), [attempt, setAttempt] = useState(0), key = JSON.stringify([owner.namespace, owner.address, input, attempt]);
  const [read, setRead] = useState<{ readonly key: string; readonly value: ConditionPreviewView | null; readonly code: string | null } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const stop = new AbortController();
    void previewCondition(owner, input, stop.signal).then(result => setRead({ key, value: result.ok ? result.value : null, code: result.ok ? null : result.code }), () => undefined);
    return () => stop.abort();
    // The input and the owner are rebuilt on every render: the read keys on what they say.
  }, [key, enabled]);
  const current = read?.key === key ? read : null, report = current?.value?.report ?? null, unknown = report?.leaves.filter(leaf => leaf.truth === 'UNKNOWN').length ?? 0, sustained = hasSustained(expression), slow = useSlow(enabled && !current);
  const unreadText = (count: number) => `${t(count === 1 ? 'One of these values cannot be read now.' : '{0} of these values cannot be read now.', String(count))} ${t('You can still save.')}`, metText = t('Already met now: FloFi tells you the next time it becomes true.'), notMetText = t('The whole condition is not met.');
  // One sentence about all of it, in one place: whatever it turns out to be, the line was there. A part that has to hold for a time is judged after saving, so that condition has none. One of several values
  // can be unread and the whole be decided all the same: both are said, in the room of both.
  const met = report?.truth === 'TRUE', decided = met || (report?.truth === 'FALSE' || !unknown) && !sustained, longest = [metText, notMetText].reduce((a, b) => b.length > a.length ? b : a), room = conditionLeaves(expression).size > 1 ? `${longest} ${unreadText(1)}` : [unreadText(1), longest].reduce((a, b) => b.length > a.length ? b : a);
  const verdict = !current ? <span className={page.srOnly}>{t('Reading the values now…')}</span>
    : !report ? <span className={styles.problem}>{t('FloFi could not read the values now.')}{current.code ? ` ${ERROR_TEXT[current.code] ? t(ERROR_TEXT[current.code]!) : t('FloFi could not complete this ({0}).', current.code)}` : ''}</span>
    : <span>{decided && <span className={met ? styles.note : styles.whole}>{met ? metText : notMetText}</span>}{decided && unknown > 0 && ' '}{unknown > 0 && <span className={styles.problem}>{unreadText(unknown)}</span>}</span>;
  return <section className={styles.preview} aria-label={t('Values now')}>
    <div className={styles.previewHead}><strong>{t('Values now')}</strong>
      <button type="button" className={styles.quiet} disabled={!current} onClick={() => setAttempt(n => n + 1)}>{t('Read again')}</button></div>
    {!current ? <ReadingsAwaited expression={expression} timezone={timezone} sources={sources} slow={slow}/> : report && <ConditionReadings expression={expression} report={report} timezone={timezone} whole={false}/>}
    <div role="status" className={styles.held}>{verdict}{!sustained && (!current || report) && <Room like={room}/>}</div>
    {sustained && <p className={styles.note}>{t('The time starts counting after you save.')}</p>}
  </section>;
}

// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the card of the chat for the person's SAVED automations, from a request in closed fields (`AutomationCall`). What it reads is shown at once. What would change one is here
 * with its values before and after, and the button is the only thing that does it: the server proves the wallet, the version and every value again then. An automation that fits is found among the ones of
 * every wallet the page holds; where several fit, the person picks one.
 *
 * Each result becomes a message of the conversation through `onReport`, with a line that names nothing for a transcript a model may read.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { WaitingLine } from '../appv2/waiting';
import { ERROR_TEXT, explainRuleStatus, formatWhen, ruleSummary, scheduleText } from '../automations/explain';
import { accountProblem } from '../domain/account-action-text';
import { AUTOMATION_RECALL, changeText, historyLines, NO_RULES, replaceRule, ruleDifferences, ruleRef, scheduleAfter, targetRules, waitingText, type AutomationReport, type ChangeOutcome, type ChangePick, type OwnedRule, type RuleDifference, type RuleMemory, type SavedCall } from '../domain/automation-changes';
import { browserZone, inputOfRule } from '../domain/automation-form';
import { same } from '../domain/automation-rules';
import { readableRule } from '../domain/condition-draft';
import type { PortfolioReadResult } from '../domain/copilot-conversation';
import type { WorkflowOwner } from '../domain/saved-workflow';
import { useLocale } from '../i18n/locale';
import { ANSWER_LOST, changeSaved, dismissOccurrence, openOccurrence, ownerKey, readAutomations, readHistory, replaceSchedule, replacesRule, saveRule, setRuleState, type OwnedAutomations, type OwnedOccurrence, type PageAccount } from '../state/copilot-automation-calls';
import styles from './copilot-automation-calls.module.css';
import { WalletProof, type useWalletProof } from './wallet-proof';

/** A wallet the page holds, and how it proves itself when the server asks. */
export type AutomationPrincipal = { readonly owner: WorkflowOwner; readonly proof?: ReturnType<typeof useWalletProof> | undefined };
export type CopilotAutomationCallsProps = { readonly call: SavedCall; readonly principals: readonly AutomationPrincipal[]; /** The person's own messages of this conversation: a number that is not in them is marked. */ readonly said?: readonly string[] | undefined;
  /** What "the 2nd" and "that one" mean. */ readonly memory?: RuleMemory | undefined; /** The portfolio of the connected wallets, read only when a new part of a condition is about it. */ readonly portfolio?: (() => Promise<PortfolioReadResult>) | undefined;
  readonly onReport: (report: AutomationReport) => void; readonly disabled?: boolean | undefined; readonly dismiss: () => void; /** The account the page was loaded for: with another one signed in, nothing is read or changed. */ readonly scope?: string | undefined };
const OTHER_ACCOUNT = 'ACCOUNT_SESSION_CHANGED';
type Loaded = { readonly key: string; readonly value: OwnedAutomations };
const UNAVAILABLE = 'Automations are unavailable on this deployment right now.', /** After these a write may have been done all the same: by the press whose answer was lost, or by the one before it. */ MAYBE_DONE: ReadonlySet<string> = new Set([ANSWER_LOST, 'AUTOMATION_VERSION_CONFLICT']), READS: ReadonlySet<string> = new Set(['STATUS', 'EXPLAIN', 'WHY_NOT_RUN', 'HISTORY']), STATES = { PAUSE: ['Pause', 'PAUSE_ALL', 'PAUSED'], RESUME: ['Resume', 'RESUME_ALL', 'RESUMED'], ARCHIVE: ['Archive (delete)', 'ARCHIVE_ALL', 'ARCHIVED'] } as const, STATE_AFTER = { PAUSE: 'PAUSED', RESUME: 'ACTIVE', ARCHIVE: 'ARCHIVED' } as const;
/** What one press did. `problem`: why it did not, said on the card. `now`: what is saved, read again after a write that failed. */
type Pressed = { readonly report: AutomationReport | null; readonly problem?: string; readonly done?: string; readonly now?: OwnedAutomations | null };

export function CopilotAutomationCalls({ call, principals, said = [], memory = NO_RULES, portfolio, onReport, disabled = false, dismiss, scope }: CopilotAutomationCallsProps) {
  const { t, language: shown } = useLocale(), language = shown === 'PT' ? 'PT' as const : 'EN' as const, title = useId();
  const request = useMemo(() => JSON.stringify(call), [call]), owners = principals.map(({ owner, proof }) => `${ownerKey(owner)}|${proof?.accountKey ?? ''}|${proof?.proofRevision ?? ''}|${proof?.proven ?? ''}`).join(), key = `${request}|${owners}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null), [picked, setPicked] = useState<string | null>(null), [picks, setPicks] = useState<readonly ChangePick[]>([]), [change, setChange] = useState<ChangeOutcome | null>(null), [lines, setLines] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null), [problem, setProblem] = useState<string | null>(null), [done, setDone] = useState<string | null>(null), [gone, setGone] = useState<readonly string[]>([]);
  const generation = useRef(0), lock = useRef(false), told = useRef<string | null>(null), report = useRef(onReport), head = useRef<HTMLHeadingElement>(null);
  report.current = onReport;
  const data = loaded?.key === key ? loaded.value : null, target = call.op === 'REPLACE' ? null : call.target;
  const found = useMemo(() => !data ? null : call.op === 'REPLACE' ? targetRules({ place: 1, name: null, asset: null, kind: null, state: null, all: false }, 'CHANGE', data.rules, { places: [call.rule], last: null }) : call.op === 'PENDING' ? null : targetRules(target!, call.op, data.rules, memory), [data, request]);
  const choices = found?.kind === 'MANY' && !found.all ? found.rules : found?.kind === 'NONE' ? found.other : [], many = found?.kind === 'MANY' && found.all ? found.rules : null;
  const rule = found?.kind === 'ONE' ? found.rule : choices.find(item => item.rule.ruleId === picked) ?? null, ruleId = rule?.rule.ruleId ?? null;
  const page: PageAccount = scope === undefined ? [] : [scope];
  const failed = (code: string): string => code === OTHER_ACCOUNT || code === ANSWER_LOST ? accountProblem(code === ANSWER_LOST ? 'CHANGE_UNCONFIRMED' : code, language)! : ERROR_TEXT[code] ? t(ERROR_TEXT[code]) : t('FloFi could not complete this ({0}).', code);
  /** Each thing is told once, however often it is drawn. */
  const tell = (what: string, value: AutomationReport) => { if (told.current === `${key}|${what}`) return; told.current = `${key}|${what}`; report.current(value); };
  const about = (item: OwnedRule): RuleMemory => ({ places: memory.places, last: ruleRef(item) });

  useEffect(() => {
    const current = ++generation.current;
    setLoaded(null); setPicked(null); setPicks([]); setChange(null); setLines(null); setProblem(null); setDone(null); setGone([]); setBusy(null); lock.current = false;
    if (principals.length) void readAutomations(principals.map(({ owner }) => owner), page).then(value => { if (current === generation.current) setLoaded({ key, value }); });
    return () => { generation.current++; };
  }, [key]);
  // A list is told once it is on screen: its places are what "the 2nd" means from then on.
  useEffect(() => {
    if (!data || call.op !== 'LIST' && call.op !== 'PENDING') return;
    const listed = call.op === 'PENDING' ? data.pending.flatMap(({ owner, rule }) => rule ? [{ owner, rule }] : []) : found?.kind === 'ONE' ? [found.rule] : found?.kind === 'MANY' ? found.rules : [], places = listed.map(ruleRef);
    tell('LIST', { text: null, recall: AUTOMATION_RECALL[call.op], memory: { places, last: places.length === 1 ? places[0]! : null } });
  }, [data]);
  useEffect(() => { if (data && found?.kind === 'NONE' && call.op !== 'LIST' && !data.unread.length) tell('NONE', { text: null, recall: AUTOMATION_RECALL.NONE }); }, [data]);
  useEffect(() => {
    // An answer about the automation that was picked before is not one about this: saved, it would write the one over the other.
    let live = true;
    const mine = () => live, end = () => { live = false; };
    setLines(null); setChange(null);
    if (!rule) return end;
    if (READS.has(call.op)) void readHistory(rule, page).then(history => {
      if (!mine()) return;
      setLines(history.ok && call.op === 'HISTORY' ? historyLines({ ...history.value, rule: readableRule(history.value.rule) }, language) : explainRuleStatus(history.ok ? readableRule(history.value.rule) : rule.rule, history.ok ? history.value.entries : null, history.ok ? history.value.occurrences : null, language).lines);
      tell(rule.rule.ruleId, { text: null, recall: AUTOMATION_RECALL[call.op as 'STATUS'], memory: about(rule) });
    });
    if (call.op === 'REPLACE') { const before = inputOfRule(rule.rule); const next = before ? replaceRule(before, call.input, language, { timezone: browserZone() }) : null; setChange(next?.kind === 'CHANGED' ? { ...next, notes: call.notes ?? [] } : next ?? { kind: 'REFUSED', text: changeText('PAGE', language) }); }
    if (call.op !== 'CHANGE') return end;
    if (replacesRule(rule, call.changes)) { const schedule = scheduleAfter(rule.rule.schedule!, call.changes, rule.rule.timezone); setChange(schedule && !same(schedule, rule.rule.schedule) ? null : { kind: 'REFUSED', text: changeText(schedule ? 'SAME' : 'PAGE', language) }); return end; }
    void changeSaved(rule, call.changes, picks, { language, timezone: browserZone(), said, portfolio }).then(outcome => { if (mine()) setChange(outcome ?? { kind: 'REFUSED', text: changeText('PAGE', language) }); });
    return end;
  }, [ruleId, rule?.rule.version, picks, language]);
  // The row of a proposal that was dismissed leaves with its button: the keyboard goes on from the card.
  useEffect(() => { if (gone.length && head.current && document.activeElement === document.body) head.current.focus({ preventScroll: true }); }, [gone]);

  /** One press at a time, of the conversation it was pressed in; what failed says the service's own reason and keeps the card. */
  async function press(what: string, act: () => Promise<Pressed>): Promise<void> {
    if (lock.current || disabled) return;
    const current = generation.current;
    lock.current = true; setBusy(what); setProblem(null); setDone(null);
    const { report: said, problem: failure, done: made = said?.text, now } = await act(), here = current === generation.current;
    // The write happened whatever is on screen now, so it is told; the card itself may be another one already. What failed is said once, on the card while it is there.
    if (said) report.current(failure && !here ? { ...said, text: failure } : said);
    if (!here) return;
    lock.current = false; setBusy(null);
    if (now) setLoaded({ key, value: now });
    if (failure) setProblem(failure); else if (made) setDone(made);
  }
  /**
   * What is saved now, after a write that failed: the next press is of what is there, and a change by some more is never made twice. Null when a wallet did not answer: the card stays as it was, and the server
   * refuses the version it shows if that write was done.
   */
  const again = async (): Promise<OwnedAutomations | null> => { const value = await readAutomations(principals.map(({ owner }) => owner), page); return value.unread.some(({ code }) => code !== 'WALLET_SESSION_REQUIRED') ? null : value; };
  const answered = (now: OwnedAutomations | null, owner: WorkflowOwner): now is OwnedAutomations => now !== null && !now.unread.some(item => ownerKey(item.owner) === ownerKey(owner));
  const failure = (code: string, item: OwnedRule, now: OwnedAutomations | null): Pressed => ({ report: { text: null, recall: code === ANSWER_LOST || !now && MAYBE_DONE.has(code) ? AUTOMATION_RECALL.UNKNOWN : AUTOMATION_RECALL.FAILED, memory: about(item) }, problem: failed(code), now });
  const setState = (op: keyof typeof STATES, items: readonly OwnedRule[]) => press(op, async () => {
    const results: { item: OwnedRule; result: Awaited<ReturnType<typeof setRuleState>> }[] = [];
    for (const item of items) results.push({ item, result: await setRuleState(item, op, page) });
    const now = results.every(({ result }) => result.ok) ? null : await again(), so = ({ owner, rule }: OwnedRule) => answered(now, owner) && (now.rules.find(item => item.rule.ruleId === rule.ruleId)?.rule.state ?? 'ARCHIVED') === STATE_AFTER[op];
    // Of several that failed, one with no answer may have been done: it is the one that is told, unless what is saved now says that it was.
    const each = results.map(({ item, result }) => ({ item, code: result.ok || MAYBE_DONE.has(result.code) && so(item) ? null : result.code })), saved = each.filter(({ code }) => code === null), lost = each.find(({ code }) => code === ANSWER_LOST) ?? each.find(({ code }) => code !== null), names = saved.map(({ item }) => item.rule.name).join(', ');
    if (!saved.length && lost) return failure(lost.code!, lost.item, now);
    const text = [changeText(STATES[op][2], language, names), ...lost ? [changeText('PART_DONE', language, String(saved.length), String(items.length)), failed(lost.code!)] : []].join(' ');
    return { report: { text, recall: AUTOMATION_RECALL[op], memory: { places: memory.places, last: saved.length === 1 ? ruleRef(saved[0]!.item) : null } } };
  });
  const save = (item: OwnedRule) => press('CHANGE', async () => {
    // Exactly what the card shows: a first date is never worked out again at the press.
    const schedule = replaced, result = schedule ? await replaceSchedule(item, schedule, page) : change?.kind === 'CHANGED' ? await saveRule(item, change.input, page) : null;
    if (!result) return { report: null };
    const now = result.ok ? null : await again(), sent = !schedule && change?.kind === 'CHANGED' ? change.input : null;
    // Exactly what was sent is there now: it was saved, and only its answer was lost.
    const there = !result.ok && sent && MAYBE_DONE.has(result.code) ? now?.rules.find(({ rule }) => { const is = rule.ruleId === item.rule.ruleId && inputOfRule(rule); return is && !ruleDifferences(is, sent, language).length; }) : undefined;
    if (!result.ok && !there) return failure(result.code, item, now);
    const kept = result.ok ? result.value : there!.rule;
    return { report: { text: changeText('UPDATED', language, ruleSummary(readableRule(kept), language)), recall: AUTOMATION_RECALL.CHANGE, memory: { places: memory.places, last: ruleRef({ owner: item.owner, rule: kept }) } } };
  });
  const decide = (item: OwnedOccurrence, open: boolean) => press(`${open ? 'OPEN' : 'DISMISS'}:${item.occurrence.occurrenceId}`, async () => {
    const { occurrenceId, ruleName } = item.occurrence;
    if (open) { const result = await openOccurrence(item, page); if (!result.ok) return { report: null, problem: failed(result.code), now: await again() }; window.location.assign(result.value.approvalUrl); return { report: { text: null, recall: AUTOMATION_RECALL.OPENED } }; }
    const result = await dismissOccurrence(item, page), now = result.ok ? null : await again();
    if (!result.ok && !(result.code === ANSWER_LOST && answered(now, item.owner) && !now.pending.some(({ occurrence }) => occurrence.occurrenceId === occurrenceId))) return { report: null, problem: failed(result.code), now };
    setGone(before => [...before, occurrenceId]);
    return { report: { text: null, recall: AUTOMATION_RECALL.DISMISSED }, done: changeText('DISMISSED', language, ruleName) };
  });

  const locked = busy !== null || disabled, unread = data?.unread ?? [], waiting = (data?.pending ?? []).filter(({ occurrence }) => !gone.includes(occurrence.occurrenceId)), wallet = (owner: WorkflowOwner) => `${owner.address.slice(0, 6)}…${owner.address.slice(-4)}`, wallets = new Set(principals.map(({ owner }) => ownerKey(owner))).size > 1;
  const button = (label: string, act: () => void, { what = label, main = true, off = false, danger = false } = {}) => <button key={what} type="button" className="chat-action" data-variant={danger ? 'destructive' : main ? 'primary' : 'secondary'} aria-busy={busy === what || undefined} disabled={locked || off} onClick={act}>{label}</button>;
  const replaced = rule && call.op === 'CHANGE' && change?.kind !== 'REFUSED' && replacesRule(rule, call.changes) ? scheduleAfter(rule.rule.schedule!, call.changes, rule.rule.timezone) : null, before = rule && inputOfRule(rule.rule);
  const differences: readonly RuleDifference[] = replaced && rule ? [{ label: t('Schedule'), from: scheduleText(rule.rule, language), to: scheduleText({ schedule: replaced, timezone: rule.rule.timezone }, language) }] : change?.kind === 'CHANGED' && before ? ruleDifferences(before, change.input, language) : [];
  const line = (item: OwnedRule): ReactNode => <span>{ruleSummary(item.rule, language)}{wallets && <> <small>{wallet(item.owner)}</small></>}</span>;
  const listed = call.op === 'LIST' ? found?.kind === 'ONE' ? [found.rule] : found?.kind === 'MANY' ? found.rules : [] : [], listing = call.op === 'LIST' || call.op === 'PENDING', open = !done && !listing;
  return <section className={`automation-card copilot-automation-manager ${styles.card}`} aria-labelledby={title}>
    <h3 id={title} ref={head} tabIndex={-1}>{t(call.op === 'PENDING' ? 'Waiting for you' : 'Your automations')}</h3>
    {!principals.length ? <p>{t('Connect a wallet in the wallet selector to use automations.')}</p> : !data && <WaitingLine>{t('Loading automations…')}</WaitingLine>}
    {/* Said of the page, and not of each of its wallets. */ unread.some(({ code }) => code === OTHER_ACCOUNT) ? <p className={styles.problem} role="alert">{failed(OTHER_ACCOUNT)}</p> : unread.map(({ owner, code }) => { const proof = principals.find(item => ownerKey(item.owner) === ownerKey(owner))?.proof; return code === 'WALLET_SESSION_REQUIRED' && proof ? <WalletProof key={ownerKey(owner)} namespace={owner.namespace} proof={proof} automationOwner={owner.address}/> : <p key={ownerKey(owner)} className={styles.problem} role="alert">{changeText('UNREAD', language, wallet(owner))} {ERROR_TEXT[code] ? t(ERROR_TEXT[code]) : t(UNAVAILABLE)}</p>; })}
    {data && call.op === 'LIST' && !unread.length && !listed.length && <p>{t('You have no saved automations here yet.')}</p>}
    {listed.length > 0 && <ol className={styles.items}>{listed.map((item, i) => <li key={item.rule.ruleId} className={styles.item}><span className={styles.place}>{i + 1}.</span>{line(item)}</li>)}</ol>}
    {data && call.op === 'PENDING' && !waiting.length && !unread.length && <p>{changeText('WAITING_NONE', language)}</p>}
    {call.op === 'PENDING' && waiting.length > 0 && <ul className={styles.items}>{waiting.map(item => { const { occurrence: o } = item; return <li key={o.occurrenceId}><strong>{o.ruleName}</strong><span>{waitingText(o, language)}</span><small>{changeText('WAITING', language, formatWhen(o.expiresAt, item.rule?.timezone ?? 'UTC', language))}</small>
      <div className="automation-row-actions copilot-options">{o.action && button(t('Review in FloFi'), () => void decide(item, true), { what: `OPEN:${o.occurrenceId}` })}{button(t('Dismiss'), () => void decide(item, false), { what: `DISMISS:${o.occurrenceId}`, main: false })}</div></li>; })}</ul>}
    {call.op === 'PENDING' && Boolean(data?.guardianAlerts) && <p><a href="/app/agents">{changeText('GUARDIANS', language)}</a></p>}
    {open && found?.kind === 'NONE' && !unread.length && <p>{changeText(choices.length ? 'OTHERS' : 'NONE', language)}</p>}
    {open && choices.length > 0 && <>{found?.kind === 'MANY' && <p>{changeText('WHICH_RULE', language)}</p>}<ul className={styles.items}>{choices.map(item => <li key={item.rule.ruleId} className={styles.item}><label><input type="radio" name={title} checked={ruleId === item.rule.ruleId} disabled={locked} onChange={() => { setProblem(null); setPicks([]); setPicked(item.rule.ruleId); }}/>{line(item)}</label></li>)}</ul></>}
    {open && many && <ul className={styles.items}>{many.map(item => <li key={item.rule.ruleId}>{line(item)}</li>)}</ul>}
    {open && rule && found?.kind === 'ONE' && <p>{line(rule)}</p>}
    {lines && <p className={styles.lines}>{lines.length ? lines.join('\n') : changeText('HISTORY_NONE', language)}</p>}
    {open && change?.kind === 'ASK' && <><p>{change.text}</p>{change.options.length > 0 && <div className="automation-row-actions copilot-options">{change.options.map(option => button(option.label, () => { setProblem(null); setPicks(chosen => [...chosen, option.pick]); }, { main: false }))}</div>}</>}
    {open && change?.kind === 'REFUSED' && <p role="alert">{change.text}</p>}
    {open && differences.length > 0 && <dl className={styles.rows}>{differences.map(({ label, from, to }) => <div key={label} className={styles.row}><dt>{label}</dt><dd><del>{from}</del><ins>{to}</ins></dd></div>)}</dl>}
    {open && change?.kind === 'CHANGED' && change.notes.map(note => <p key={note} className={styles.note}>{note}</p>)}
    {open && rule && differences.length > 0 && rule.rule.pending > 0 && differences.some(({ label }) => label !== t('Name')) && <p className={styles.note}>{t('Proposals still waiting from this automation ({0}) are withdrawn.', String(rule.rule.pending))}</p>}
    {problem && <p className={styles.problem} role="alert">{problem}</p>}
    {done && <p role="status">{done}</p>}
    <div className="automation-row-actions copilot-options">
      {open && call.op in STATES && (many ? button(changeText(STATES[call.op as 'PAUSE'][1], language, String(many.length)), () => void setState(call.op as 'PAUSE', many), { what: call.op, danger: call.op === 'ARCHIVE' }) : rule && button(t(STATES[call.op as 'PAUSE'][0]), () => void setState(call.op as 'PAUSE', [rule]), { what: call.op, danger: call.op === 'ARCHIVE' }))}
      {open && rule && differences.length > 0 && button(t('Save changes'), () => void save(rule), { what: 'CHANGE' })}
      <a className="chat-action" data-variant="secondary" href="/app/automations">{t('Open Automations')}</a>
      {button(t('Close'), dismiss, { main: false })}
    </div>
  </section>;
}

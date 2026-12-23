// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '../i18n/locale';
import type { ShellView } from '../components/app-shell';
import type { OwnerWorkflow, WorkflowOwner } from '../domain/saved-workflow';
import { settledWithEvidence } from '../domain/canonical-execution-status';
import type { WorkflowNavigation } from '../components/saved-workflows';
import { HistoryActions } from '../components/history-actions';
import { editPlan, repeatPlan } from './canvas-state';
import { openWorkflow } from '../app/workflow-action';
import { automationSnapshot } from '../app/automation-reads';
import { dashboardSnapshot } from '../app/dashboard-reads';
import type { RuleView } from '../automations/views';
import { Droplet, Icon, paths } from './icons';
import { routePath } from './paths';
import { WaitingLine } from './waiting';
import styles from './page.module.css';

/**
 * APPV2 — Saved plans ("/app/workflows · Planos salvos" board).
 *
 * Only what the person chose to save and name, to run again: the saved workflows of the owner's library (`saved`). The execution records
 * are not here (they are "Histórico de execuções", in Minha conta). The page reads nothing new and changes nothing: the list, its states and
 * Open / Archive / Delete are the existing page's own (`WorkflowNavigation`); what each card adds comes from existing reads, asked as they
 * are, and is left out when a read does not return it:
 * - the steps and their one-line summary: the saved plan itself (`openWorkflow`, the read that reopens it), stated by the Editor's own
 *   overview of a workflow;
 * - the automation that uses the plan and when it runs next: the owner's automations (`automationSnapshot`'s overview), matched by the plan they name;
 * - when it last ran: the wallet's listed execution records (`dashboardSnapshot`), matched by the plan's last run.
 *
 * Design gaps kept honest (owner decision 4):
 * - "No chat: …": a saved plan stores no chat instruction and the chat has no command that calls a plan by name, so no card shows one.
 *
 * The list is read in the background from the moment the app opens (`useSavedWorkflows`). Until it is known the page draws its heading and nothing under it, then everything at once
 * (owner request of 2026-12-23): neither a loading line nor the invitation, which would both move when the plans arrive. Only a read that is really slow says so.
 *
 * "Editar" restores the plan (the existing reopen) and shows it on the Canvas. "Repetir" restores it the same way and then has the Editor press
 * its own Simulate (`canvas-state.ts`, `editor.tsx`): a fresh simulation of the saved configuration, then the existing Review and the wallet
 * signature. Nothing here simulates, reviews or executes, and there is no shorter path to a signature.
 */
type Navigation = Partial<WorkflowNavigation>;
type Plans = ShellView['savedPlans'];
/** A plan's steps as the Editor's overview states them: how many, each one's action and flow, and the networks they use. */
type Detail = { readonly count: number; readonly steps: readonly { readonly action: string; readonly flow: string | null }[]; readonly networks: readonly string[] };
const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const ownerKey = (owner: WorkflowOwner) => `${owner.namespace}:${owner.address}`;

/** The saved plans already read in this page visit, by owner, plan and version: a plan is read once, and again only after it changes. */
const documents = new Map<string, Promise<Detail | null>>();
function planDetail(owner: WorkflowOwner, item: OwnerWorkflow, overview: Plans['overview']): Promise<Detail | null> {
  const key = `${ownerKey(owner)}|${item.workflowId}|${item.version ?? 0}`;
  let pending = documents.get(key);
  if (!pending) {
    pending = openWorkflow(owner, item.workflowId).then(result => {
      if (!result.ok || result.value.workflowId !== item.workflowId) return null;
      const view = overview(result.value.workflow);
      return { count: view.count, steps: view.steps.map(step => ({ action: step.action, flow: step.flow })), networks: view.networks };
    }).catch(() => null);
    // A read that failed is asked again on the next visit to the page; one that answered is kept.
    void pending.then(detail => { if (detail === null) documents.delete(key); });
    documents.set(key, pending);
  }
  return pending;
}

function usePlanFacts(owner: WorkflowOwner | null, plans: readonly OwnerWorkflow[], overview: Plans['overview'], shared?: Plans['automationRules']) {
  const key = owner ? ownerKey(owner) : null;
  const [details, setDetails] = useState<{ readonly owner: string; readonly byId: Readonly<Record<string, Detail>> } | null>(null);
  const [rules, setRules] = useState<{ readonly owner: string; readonly byPlan: ReadonlyMap<string, RuleView> } | null>(null);
  const [runs, setRuns] = useState<{ readonly owner: string; readonly at: ReadonlyMap<string, string> } | null>(null);
  const signature = plans.map(item => `${item.workflowId}@${item.version ?? 0}`).join(',');
  useEffect(() => {
    if (!owner || !key || !plans.length) return;
    let active = true;
    // A few at a time, in the order shown; each answer fills its card as it arrives.
    const queue = [...plans];
    const next = (): Promise<void> => {
      const item = queue.shift();
      if (!item || !active) return Promise.resolve();
      return planDetail(owner, item, overview).then(detail => {
        if (active && detail) setDetails(current => ({ owner: key, byId: { ...current?.owner === key ? current.byId : {}, [item.workflowId]: detail } }));
      }).then(next);
    };
    void Promise.all([next(), next(), next()]);
    return () => { active = false; };
  // `plans` is identified by `signature`; `owner` by `key`.
  }, [key, signature]);
  useEffect(() => {
    if (!owner || !key || !plans.length) return;
    let active = true;
    // Final review (AUT-3): read over the existing GET route, as the Automations page reads it: outside the page's Server Action queue (Next.js
    // runs those one at a time), so Repeat and Edit never wait behind it; abandoned when the page or its owner changes.
    const abort = new AbortController();
    const receive = (rules: readonly RuleView[]) => {
      if (!active) return;
      const byPlan = new Map<string, RuleView>();
      // The automation that runs the plan now; a paused one only when no active one names it.
      for (const rule of rules) {
        if (!rule.source || (rule.state !== 'ACTIVE' && rule.state !== 'PAUSED')) continue;
        if (rule.state === 'ACTIVE' || !byPlan.has(rule.source.workflowId)) byPlan.set(rule.source.workflowId, rule);
      }
      setRules({ owner: key, byPlan });
    };
    if (shared !== undefined) receive(shared ?? []);
    else void automationSnapshot(owner, 'overview', abort.signal).then(snapshot => {
      if (snapshot.overview?.ok) receive(snapshot.overview.value.rules);
    }, () => undefined);
    return () => { active = false; abort.abort(); };
  }, [key, signature, shared]);
  const ran = plans.some(item => item.lastRunId);
  useEffect(() => {
    if (!owner || !key || !ran) return;
    let active = true;
    const abort = new AbortController();
    void dashboardSnapshot(owner.address, null, abort.signal).then(snapshot => {
      if (!active || snapshot.connection !== 'CONNECTED') return;
      setRuns({ owner: key, at: new Map(snapshot.runs.flatMap(run => run.updatedAt ? [[run.runId, run.updatedAt] as const] : [])) });
    }, () => undefined);
    return () => { active = false; abort.abort(); };
  }, [key, ran, signature]);
  return { details: details?.owner === key ? details.byId : {}, rules: rules?.owner === key ? rules.byPlan : null, runs: runs?.owner === key ? runs.at : null };
}

/**
 * Final review (AUT-2): a rule's next time as a weekday and time in the rule's own time zone; the ISO time itself when this browser does not know
 * that zone (as the existing Automations page writes it), never an error that would take the whole page down.
 */
export function ruleMoment(iso: string, locale: string, zone?: string): string {
  try { return new Intl.DateTimeFormat(locale, { weekday: 'long', hour: '2-digit', minute: '2-digit', ...zone ? { timeZone: zone } : {} }).format(new Date(iso)); }
  catch { return iso; }
}
export function SavedPlans({ nav, plans: source, label }: { nav: Navigation; plans: Plans; label: string }) {
  const { t: tr, language } = useLocale();
  const { list = null, busy = false, loading = false, error = null, connected = true, restoring = false, verification, create, refresh, changeHistory } = nav;
  const [query, setQuery] = useState('');
  const titleId = useId();
  // A list being read again stays as it is: what changed takes its place when it arrives.
  const waiting = restoring || connected && !error && list === null;
  const plans = useMemo(() => list?.items.filter(item => item.saved) ?? [], [list]);
  const facts = usePlanFacts(source.owner, plans, source.overview, source.automationRules);
  const needle = fold(query.trim());
  const shown = needle ? plans.filter(item => fold(item.name ?? '').includes(needle)) : plans;
  const locale = language === 'PT' ? 'pt-BR' : 'en';
  const date = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));
  const moment = (iso: string, zone?: string) => ruleMoment(iso, locale, zone);
  const outcome = (item: OwnerWorkflow) => settledWithEvidence({ status: item.lastStatus ?? '', hasEvidence: item.hasEvidence }) ? 'Completed' : 'Execution recorded';

  return <main id="workspace" className={styles.main} tabIndex={-1} aria-label={label}>
    <div className={styles.column}>
      <div className={styles.head}>
        <div>
          <h1 id={titleId} className={styles.title}>{tr('Saved plans')}</h1>
          <p className={styles.lede}>{tr('Repeat a plan from here. You sign every time.')}</p>
        </div>
        <div className={styles.headActions}>
          <label className={styles.search}>
            <Icon size={16}>{paths.search}</Icon><span className={styles.srOnly}>{tr('Search plans')}</span>
            <input type="search" value={query} placeholder={tr('Search')} onChange={event => setQuery(event.target.value)}/>
          </label>
          {create && <button type="button" className={`${styles.primary} ${styles.large}`} onClick={create}>{tr('New plan')}</button>}
        </div>
      </div>

      {/* What stands between the person and their plans, said in one line; the page keeps its shape. */}
      {waiting ? <WaitingLine className={styles.strip}>{tr('Loading your saved plans…')}</WaitingLine>
        : !connected ? <p className={styles.strip}>{tr('Connect a wallet to see your saved plans.')}</p>
        : error === 'WALLET_SESSION_REQUIRED' ? <div className={`${styles.strip} ${styles.verify}`}>{verification ?? <div className="ux-notice" role="status">
          <p>{tr('This wallet is not held by a FloFi account you are signed in to. Verify it to save and reopen its workflows; the verification lasts for a limited time in this browser, signs a message only and never moves funds.')}</p>
          <button type="button" className="ux-button ux-button-small" onClick={refresh}>{tr('Retry')}</button></div>}</div>
        : error ? <p className={`${styles.strip} ${styles.stateRow}`} role="alert"><span>{tr('Your workflows are temporarily unavailable.')}</span>
          <button type="button" className={styles.outline} disabled={busy || loading} onClick={refresh}>{tr('Retry')}</button></p>
        : needle && shown.length === 0 ? <p className={styles.strip} role="status">{tr('No plan matches your search.')}</p> : null}

      {!waiting && <ul className={`${styles.grid} ${styles.arrives}`} aria-labelledby={titleId}>
        {shown.map(item => {
          const name = item.name ?? tr('Workflow'), detail = facts.details[item.workflowId], rule = facts.rules?.get(item.workflowId) ?? null;
          const ranAt = item.lastRunId ? facts.runs?.get(item.lastRunId) ?? null : null;
          return <li key={item.workflowId}><article className={styles.card} style={{ height: '100%' }}>
            <div className={styles.cardHead}>
              <h2 className={styles.cardTitle} title={name}>{name}</h2>
              {detail && <span className={styles.mono}>{tr(detail.count === 1 ? '{0} step' : '{0} steps', detail.count)}</span>}
            </div>
            {/* Its line is there from the start, so the card does not grow when the plan's steps are read. */}
            {!detail && <p className={styles.monoLine} aria-hidden="true">{'\u00a0'}</p>}
            {detail && detail.steps.length > 0 && <p className={styles.monoLine}>{[...detail.steps.map(step => step.flow ? `${tr(step.action)} ${step.flow}` : tr(step.action)),
              ...detail.networks.length ? [detail.networks.map(network => tr(network)).join(' → ')] : []].join(' · ')}</p>}
            {rule && <p className={styles.box}>{tr('Automation')}: <span>{rule.name}{rule.state === 'PAUSED' && ` · ${tr('Paused')}`}</span></p>}
            <div className={styles.cardFoot}>
              <span className={styles.footNote}>{rule?.nextEvaluationAt ? <>{tr('Next')}: <time dateTime={rule.nextEvaluationAt}>{moment(rule.nextEvaluationAt, rule.timezone)}</time></>
                : item.runCount > 0 ? <>{tr('Last time')}: {ranAt && <><time dateTime={ranAt}>{date(ranAt)}</time> · </>}{tr(outcome(item)).toLowerCase()}</>
                : tr('Not run yet')}</span>
              <div className={`${styles.cardActions} ${styles.legacy}`}>
                {changeHistory && <HistoryActions kind="workflow" change={action => changeHistory(item.workflowId, action)} changed={() => refresh?.()}/>}
                {rule && <Link className={styles.outline} href={routePath('/app/automations')}>{tr('View schedule')}</Link>}
                {/* Both restore the plan on the Canvas (the existing reopen); from there it is simulated, reviewed and signed again. */}
                <button type="button" className={styles.outline} disabled={busy} onClick={() => void editPlan(source.reopen, item.workflowId)} aria-label={tr('Edit plan: {0}', name)}>{tr('Edit')}</button>
                <button type="button" className={styles.primary} disabled={busy} onClick={() => void repeatPlan(source.reopen, item.workflowId)} aria-label={tr('Repeat plan: {0}', name)}>{tr('Repeat')}</button>
              </div>
            </div>
          </article></li>;
        })}
        {!needle && create && <li><button type="button" className={styles.dashed} style={{ height: '100%' }} onClick={create}>
          <Droplet/>
          <span className={styles.dashedTitle}>{tr('Save an operation you repeat')}</span>
          <span className={styles.dashedText}>{tr('After you sign, tap “Save plan” and give it a name.')}</span>
        </button></li>}
      </ul>}
      {list?.hasMore && <p className={styles.note}>{tr('Showing up to 100 workflows.')}</p>}
    </div>
  </main>;
}

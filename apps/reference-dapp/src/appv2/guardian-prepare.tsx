// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P03, P10, P11): "Prepare workflow", the same on the Agents page, the Portfolio and the Automations page. The server builds the workflow when it is asked and
 * never before (`prepareGuardian`); here its owner sees what it would do in steps and figures, picks when there is more than one way, and opens it in Build as a new workflow.
 *
 *   the owner's wallet   a workflow is about the wallet it was built for. While another one is connected it is not opened, and the wallet to connect is named
 *   nothing under way    while a workflow is being executed the shell refuses (`open`), so a run is never left behind by a click
 *   two steps            fees that are sent on are a collection and then a bridge of exactly what it paid; a rebalance is an exit and then a new position from what the exit delivered: each is asked for by itself, and which one it is comes from the server, every time
 *
 * Nothing is signed, approved or sent, and nothing of it is kept: closing it forgets it, and asking again computes it again.
 */
import { useEffect, useRef, useState } from 'react';
import { prepareGuardian } from '../app/guardian-action';
import { targetMark, type GuardianRecipe, type GuardianTargetView, type GuardianView } from '../automations/guardian';
import type { GuardianPrepareDetail, GuardianPrepareRequest, OccurrenceView, PreparedWorkflowView } from '../automations/views';
import { guardianLimitText } from '../domain/guardian-prepare-text';
import { refusalText, targetLine, walletKey, type GuardianEntry, type GuardianWallet } from '../domain/guardian-view';
import { shortAddress } from '../domain/wallet-portfolio';
import { useLocale } from '../i18n/locale';
import { Icon, paths } from './icons';
import { Waiting } from './waiting';
import page from './page.module.css';
import styles from './guardian-prepare.module.css';

/** What the shell gives a page that can open a prepared workflow: the wallets connected in it, and the act itself, which answers with a closed code when it did not. */
export type GuardianOpener = { readonly wallets: { readonly evm: string | null; readonly solana: string | null }; readonly open: (prepared: PreparedWorkflowView) => string | null };
/** One thing that can be prepared: for whom, and what is asked. `label` names it among others, without a figure. */
export type Preparation = { readonly key: string; readonly owner: GuardianWallet; readonly request: GuardianPrepareRequest; readonly label: string; /** The second half of a rebalance whose exit is done, or of fees that were collected to be sent on. */ readonly second: boolean };

const second = (target: Pick<GuardianTargetView, 'state' | 'network' | 'protocol' | 'positionId'>, recipe: GuardianRecipe | null): GuardianPrepareRequest | null =>
  recipe?.kind === 'REBALANCE' && target.state === 'CLOSED' && target.protocol !== null && target.positionId !== null
    ? { from: 'POSITION', network: target.network, protocol: target.protocol, positionId: target.positionId, asset: null, recipe } : null;
/** As long as an alert waits for its owner. */
const SENDING_MS = 72 * 3_600_000;
/** Whether it was told of these fees and they are no longer there: they were perhaps collected, and what that paid can be sent. The server answers only from the collection's own record. */
const collected = (target: Pick<GuardianTargetView, 'state' | 'truth'>, guardian: GuardianView | null | undefined, now: number): boolean =>
  guardian?.recipe?.kind === 'COLLECT_BRIDGE' && target.state === 'OPEN' && target.truth === 'FALSE' && guardian.toldAt !== undefined && now - Date.parse(guardian.toldAt) < SENDING_MS;
/** What an open alert can prepare: each target it told about. */
export const alertPreparations = (alert: Pick<OccurrenceView, 'occurrenceId' | 'guardian'>, owner: GuardianWallet): readonly Preparation[] => !alert.guardian?.prepare ? []
  : alert.guardian.targets.map(target => ({ key: `${walletKey(owner)}|${targetMark(target.key)}`, owner, label: targetLine(target), second: false, request: { from: 'OCCURRENCE', occurrenceId: alert.occurrenceId, target: targetMark(target.key) } }));
/**
 * Everything a Guardian can prepare now, each target once: what its open alerts are about, what its last check found to hold, and the second step of a rebalance whose position is gone. The
 * server asks the condition again before it builds anything, so an offer that is out of date is refused with its reason.
 */
export function preparations(entry: Pick<GuardianEntry, 'rules' | 'targets' | 'pending' | 'guardian'>, now = Date.now()): readonly Preparation[] {
  const recipe = entry.guardian?.mode === 'PREPARE' ? entry.guardian.recipe : null, found = new Map<string, Preparation>();
  if (!recipe) return [];
  for (const target of entry.targets) {
    const rule = entry.rules.find(item => item.ruleId === target.ruleId), key = `${walletKey(target.owner)}|${target.mark}`, exited = second(target, recipe), item = { key, owner: target.owner, label: targetLine(target) };
    if (exited) found.set(key, { ...item, second: true, request: exited });
    else if (rule?.state === 'ACTIVE' && target.state === 'OPEN' && target.truth === 'TRUE') found.set(key, { ...item, second: false, request: { from: 'RULE', ruleId: target.ruleId, target: target.mark } });
    else if (rule?.state === 'ACTIVE' && collected(target, rule.guardian, now)) found.set(key, { ...item, second: true, request: { from: 'RULE', ruleId: target.ruleId, target: target.mark } });
  }
  for (const alert of entry.pending) {
    const rule = entry.rules.find(item => item.ruleId === alert.ruleId);
    // The target's own state is newer than what the alert said of it.
    if (rule?.state === 'ACTIVE') for (const item of alertPreparations(alert, rule.owner)) if (!found.get(item.key)?.second && entry.targets.find(target => `${walletKey(target.owner)}|${target.mark}` === item.key)?.state !== 'LIQUIDATED') found.set(item.key, item);
  }
  return [...found.values()];
}

type Asked = { readonly item: Preparation; readonly busy: boolean; readonly code: string | null; readonly detail: GuardianPrepareDetail | null; readonly prepared: PreparedWorkflowView | null };
export type GuardianPrepare = {
  /** What is being prepared, or was; null: nothing. */ readonly asked: Asked | null;
  prepare(item: Preparation): void; /** The same again, with the way the owner picked. */ choose(choice: { readonly asset: string | null; readonly market: string | null }): void;
  /** Opens it in Build; says why not when it does not. */ open(): void; close(): void };
export const holdsWallet = ({ wallets }: Pick<GuardianOpener, 'wallets'>, { namespace, address }: GuardianWallet): boolean =>
  namespace === 'solana' ? wallets.solana === address : wallets.evm?.toLowerCase() === address.toLowerCase();
/** One preparation at a time for the surface that uses it. A late answer to a question that was closed or replaced is not heard. */
export function useGuardianPrepare(opener: GuardianOpener): GuardianPrepare {
  const [asked, setAsked] = useState<Asked | null>(null), turn = useRef(0);
  useEffect(() => () => { turn.current++; }, []);
  const ask = async (item: Preparation) => {
    const mine = ++turn.current;
    setAsked({ item, busy: true, code: null, detail: null, prepared: null });
    const result = await prepareGuardian({ namespace: item.owner.namespace, address: item.owner.address }, item.request).catch(() => ({ ok: false as const, code: 'GUARDIAN_PREPARE_UNAVAILABLE', detail: undefined }));
    if (mine === turn.current) setAsked({ item, busy: false, code: result.ok ? null : result.code, detail: (result.ok ? null : result.detail) ?? null, prepared: result.ok ? result.value : null });
  };
  return { asked, prepare: item => { void ask(item); },
    choose: choice => { if (asked && !asked.busy) void ask({ ...asked.item, request: { ...asked.item.request, choice } }); },
    open: () => {
      if (!asked?.prepared || !holdsWallet(opener, asked.prepared.owner)) return;
      const code = opener.open(asked.prepared);
      if (code) setAsked({ ...asked, code }); else { turn.current++; setAsked(null); }
    },
    close: () => { turn.current++; setAsked(null); } };
}

/** Said by every workflow, so by none here: what a simulation is for is the next screen's. */
const UNSAID: ReadonlySet<string> = new Set(['GUARDIAN_LIMIT_COSTS_AT_SIMULATE', 'GUARDIAN_LIMIT_SWAP_AT_SIMULATE', 'GUARDIAN_LIMIT_RATE_CHANGES']);
/** What `useGuardianPrepare` holds, in place. It draws nothing while nothing was asked. */
export function PreparedPanel({ prepare: { asked, choose, open, close }, opener }: { prepare: GuardianPrepare; opener: GuardianOpener }) {
  const { t: tr, language } = useLocale(), panel = useRef<HTMLDivElement>(null), key = asked?.item.key;
  useEffect(() => { if (key) panel.current?.focus({ preventScroll: true }); }, [key]);
  if (!asked) return null;
  const { item, busy, code, detail, prepared } = asked, figures = prepared?.figures ?? detail?.figures ?? [], words = language === 'PT' ? 'PT' as const : 'EN' as const, connected = !prepared || holdsWallet(opener, prepared.owner);
  const stage = prepared?.stage ?? (item.second ? { step: 2, of: 2 } : null), limits = (prepared?.limits ?? []).flatMap(limit => UNSAID.has(limit) ? [] : guardianLimitText(limit, language) ?? []);
  return <div ref={panel} className={styles.panel} role="group" aria-label={tr('Prepared workflow')} tabIndex={-1} aria-busy={busy || undefined}>
    <div className={styles.head}><strong>{item.label}</strong>{stage && stage.of > 1 && <span className={page.pill} data-tone="info">{tr('Step {0} of {1}', stage.step, stage.of)}</span>}
      <button type="button" className={styles.close} aria-label={tr('Close')} onClick={close}><Icon size={16}>{paths.close}</Icon></button></div>
    {busy && <p className={styles.said} role="status"><Waiting>{tr('Preparing…')}</Waiting></p>}
    {prepared && <ol className={styles.steps}>{prepared.steps.map(step => <li key={step.EN}>{step[words]}</li>)}</ol>}
    {code && <p className={styles.said} role="alert">{code === 'POSITION_WORKFLOW_EXECUTING' ? tr('A workflow is being executed. Open this one when it ends.') : refusalText(code, language)}</p>}
    {figures.length > 0 && <dl className={styles.figures}>{figures.map((figure, at) => <div key={`${figure.label.EN}:${at}`}><dt>{figure.label[words]}</dt>
      <dd title={figure.kind === 'ESTIMATE' ? tr('Estimate') : undefined}>{figure.kind === 'ESTIMATE' && !figure.value[words].startsWith('≈') && '≈ '}{figure.value[words]}{figure.kind === 'ESTIMATE' && <span className={page.srOnly}> ({tr('Estimate')})</span>}</dd></div>)}</dl>}
    {limits.length > 0 && <ul className={styles.limits}>{limits.map(text => <li key={text}>{text}</li>)}</ul>}
    {!prepared && Boolean(detail?.choices?.length) && <div className={styles.choices} role="group" aria-label={tr('Choose one')}>{detail!.choices!.map(choice => <button key={`${choice.asset}|${choice.market}`} type="button" className={styles.choice}
      onClick={() => choose({ asset: choice.asset, market: choice.market })}><span>{choice.label[words]}</span>{choice.detail && <span>{choice.detail[words]}</span>}</button>)}</div>}
    {prepared && !connected && <p className={styles.said} role="status">{tr('Connect wallet {0} to open it.', shortAddress(prepared.owner.address))}</p>}
    {prepared && <div><button type="button" className={page.primary} disabled={!connected} onClick={open}>{tr('Open in Build')}</button></div>}
  </div>;
}
/** The button, and the picker when there is more than one position to prepare for. */
export function PrepareActions({ items, prepare, disabled, className }: { items: readonly Preparation[]; prepare: GuardianPrepare; disabled: boolean; className?: string | undefined }) {
  const { t: tr } = useLocale(), [open, setOpen] = useState(false), [only] = items, several = items.length > 1, busy = disabled || Boolean(prepare.asked?.busy);
  if (!only) return null;
  return <><button type="button" className={className} disabled={busy} aria-expanded={several ? open : undefined} onClick={() => { if (several) setOpen(value => !value); else prepare.prepare(only); }}>{tr(!several && only.second ? 'Prepare step 2' : 'Prepare workflow')}</button>
    {several && open && <div className={styles.choices} role="group" aria-label={tr('Choose one')}>{items.map(item => <button key={item.key} type="button" className={styles.choice} disabled={busy} onClick={() => { setOpen(false); prepare.prepare(item); }}>
      <span>{item.label}</span>{item.second && <span>{tr('Step {0} of {1}', 2, 2)}</span>}</button>)}</div>}</>;
}

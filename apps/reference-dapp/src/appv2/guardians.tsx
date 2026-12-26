// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P10, P11): the person's Guardians. `GuardiansFirst` is the first section of the Agents page and the one place where they are managed; `PositionGuardians`
 * is what a position of the Portfolio says of them. Both draw the one copy this tab has (`state/guardians.ts`), which is the automation rules themselves: the Automations page lists the same
 * records and links here.
 *
 * One Guardian over several wallets is one row. A figure is the latest check's, with its age; one that is not known is a dash with its reason. What needs its owner comes first and is the only
 * thing in colour. Nothing here signs, approves or sends: "Prepare workflow" opens a draft in Build.
 */
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { changeGuardian, guardianHistory } from '../app/guardian-action';
import { scopeNames, type GuardianAttention } from '../automations/guardian';
import type { RuleHistoryView } from '../automations/views';
import { ProviderMark, NetworkBrandIcon } from '../components/brand-icon';
import { GuardianEdit } from '../components/copilot-guardian-card';
import type { AutomationNavigation } from '../components/automations-workspace';
import { WalletProof } from '../components/wallet-proof';
import { agoText, alertsLabel, attentionLabel, attentionText, changeProblems, checkLine, groupGuardians, guardianRefs, guardiansOfPosition, historyLines, missingText, partialText, refusalText, scopeLine, statusLabel, targetLine, typeLabel, unreadText,
  valueLine, walletKey, walletRead, type GuardedPosition, type GuardianChange, type GuardianEntry, type GuardianWallet } from '../domain/guardian-view';
import { networkIdentity } from '../domain/network-registry';
import type { PortfolioSnapshot } from '../domain/portfolio-snapshot';
import { shortAddress } from '../domain/wallet-portfolio';
import { useLocale } from '../i18n/locale';
import { useGuardians, type Guardians } from '../state/guardians';
import { loadPortfolioSnapshot } from '../state/portfolio-snapshot';
import { useProductBootstrap } from '../state/product-bootstrap';
import { Icon, paths } from './icons';
import { routePath } from './paths';
import { GuardianForm } from './guardian-form';
import { useGuardianLink } from './guardian-link';
import { preparations, PrepareActions, PreparedPanel, useGuardianPrepare, type GuardianOpener } from './guardian-prepare';
import type { WatchOption } from './guardian-draft';
import { Waiting } from './waiting';
import page from './page.module.css';
import styles from './guardians.module.css';

/** What the shell gives the Agents page for its Guardians: the wallet on screen with its proof, and the way a prepared workflow is opened. */
export type GuardiansContext = GuardianOpener & Partial<Pick<AutomationNavigation, 'owner' | 'proof' | 'restoring'>>;
export const guardianHref = (ruleId: string): string => routePath(`/app/agents?guardian=${encodeURIComponent(ruleId)}`);
/** The time figures are told against: it moves by itself, so "5 min ago" does not stay for an hour. */
const CLOCK_MS = 30_000;
export function useNowTime(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), CLOCK_MS); return () => clearInterval(timer); }, []);
  return now;
}
/** Only what its owner can do something about is in colour. A Guardian that cannot read keeps trying by itself. */
const toneOf = (attention: GuardianAttention): 'attention' | undefined => attention === 'UNREAD' ? undefined : 'attention';

/** The protocols and networks of a Guardian, each once: the ones it names, or the ones of what its last check found. */
export function marksOf({ guardian, targets }: Pick<GuardianEntry, 'guardian' | 'targets'>): { readonly protocols: readonly string[]; readonly networks: readonly string[] } {
  const scope = guardian?.scope, named = scope ? scopeNames(scope) : { protocols: [], networks: [] };
  const found = (list: readonly string[], of: readonly (string | null)[]) => list.length ? list : [...new Set(of.filter((item): item is string => item !== null))];
  return { protocols: found(named.protocols, targets.map(target => target.protocol)).slice(0, 3), networks: found(named.networks, targets.map(target => target.network)).slice(0, 3) };
}
function Marks({ entry }: { entry: Pick<GuardianEntry, 'guardian' | 'targets'> }) {
  const { protocols, networks } = marksOf(entry);
  return <span className={styles.marks} aria-hidden="true">{protocols.map(name => <span key={name} className={styles.mark}><ProviderMark provider={name} action=""/></span>)}
    {networks.map(name => <span key={name} className={styles.mark} data-network=""><NetworkBrandIcon network={networkIdentity(name)?.name ?? name}/></span>)}
    {!protocols.length && !networks.length && <span className={styles.mark}><Icon size={18}>{paths.wallet}</Icon></span>}</span>;
}
/** The latest observation in one line: what needs its owner first, and how many more there are. */
export function observationLine({ targets }: Pick<GuardianEntry, 'targets'>, language: Parameters<typeof valueLine>[1]): string {
  const [first] = targets;
  return !first ? '—' : targets.length === 1 ? valueLine(first, language) : `${first.label}: ${valueLine(first, language)} · +${targets.length - 1}`;
}

/** What it is and where it looks, without what its own name already says. */
export function placeLine(entry: Pick<GuardianEntry, 'guardian' | 'rules' | 'name'>, wallets: string, language: Parameters<typeof valueLine>[1]): string {
  const scope = entry.guardian?.scope, type = typeLabel(entry, language), named = scope?.kind === 'POSITION' && entry.name.endsWith(targetLine({ label: scope.protocol, protocol: null, network: scope.network })) || scope?.kind === 'PORTFOLIO' && entry.name.endsWith(scopeLine(entry, language));
  return [...entry.name.startsWith(type) ? [] : [type], ...named ? [] : [scopeLine(entry, language)], wallets].join(' · ');
}

/** The recorded checks and alerts of all its wallets, read when somebody looks. */
function History({ entry }: { entry: GuardianEntry }) {
  const { t: tr, language } = useLocale(), key = entry.rules.map(rule => `${rule.ruleId}:${rule.version}:${rule.lastEvaluationAt}`).join('|');
  const [read, setRead] = useState<{ readonly histories: readonly RuleHistoryView[]; readonly code: string | null } | null>(null);
  useEffect(() => {
    let current = true;
    void Promise.all(entry.rules.map(rule => guardianHistory({ namespace: rule.owner.namespace, address: rule.owner.address, ruleId: rule.ruleId }).catch(() => ({ ok: false as const, code: 'AUTOMATION_UNAVAILABLE' })))).then(results => {
      if (current) setRead(last => ({ histories: results.some(result => result.ok) ? results.flatMap(result => result.ok ? [result.value] : []) : last?.histories ?? [], code: results.flatMap(result => result.ok ? [] : [result.code])[0] ?? null }));
    });
    return () => { current = false; };
  }, [key]);
  const lines = read ? historyLines(read.histories, language) : [], when = (iso: string) => new Intl.DateTimeFormat(language === 'PT' ? 'pt-BR' : 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  return <section className={styles.history} aria-label={tr('History')}><h4>{tr('History')}</h4>
    {!read ? <p className={page.note}><Waiting>{tr('Loading the history…')}</Waiting></p> : <>
      {read.code && <p className={page.note} role="status">{refusalText(read.code, language)}</p>}
      {lines.length > 0 && <ul>{lines.map((line, at) => <li key={`${line.ruleId}:${line.at}:${at}`} data-kind={line.kind}><time dateTime={line.at}>{when(line.at)}</time><strong>{line.text}</strong>{line.details.map(text => <span key={text}>{text}</span>)}</li>)}</ul>}
      {!lines.length && !read.code && <p className={page.note}>—</p>}</>}
  </section>;
}

const ASKS = { DELETE: 'Delete this Guardian?', PAUSE: 'Pause this Guardian?', RESUME: 'Resume this Guardian?' } as const;
function Row({ entry, guardians, opener, now, open, editing, asks: linked = null, onOpen, onEdit, onDeleted, form }: { entry: GuardianEntry; guardians: Guardians; opener: GuardianOpener; now: number; open: boolean; editing: boolean; /** A change a link asks its owner to confirm here. */ asks?: Exclude<GuardianChange, 'EDIT'> | null; onOpen(open: boolean): void; onEdit(open: boolean): void; onDeleted(): void; form: ReactNode }) {
  const { t: tr, language } = useLocale(), id = useId(), [asking, setAsking] = useState<Exclude<GuardianChange, 'EDIT'> | null>(null), [failure, setFailure] = useState<readonly string[]>([]);
  const prepare = useGuardianPrepare(opener), items = preparations(entry), edit = useRef<HTMLButtonElement>(null), ask = useRef<HTMLButtonElement>(null), confirm = useRef<HTMLButtonElement>(null), cancel = useRef<HTMLButtonElement>(null), byLink = useRef(false);
  // Changed only from what this visit read, one change at a time.
  const held = guardians.busy || !guardians.read, partial = partialText(entry, language), asks = attentionText(entry, language), wallets = entry.rules.map(rule => shortAddress(rule.owner.address));
  // The answer to a question its owner asked. One that a link asks starts on Cancel: a key pressed as the page opens must not delete or silence anything.
  useEffect(() => { const at = byLink.current ? cancel.current : confirm.current; if (asking) (byLink.current && at?.disabled ? at.closest('li') : at)?.focus(); }, [asking]);
  useEffect(() => { if (linked && guardianRefs(entry, linked).length > 0) { byLink.current = true; setAsking(linked); } }, [linked]);
  const change = async (kind: Exclude<GuardianChange, 'EDIT'>) => {
    setFailure([]);
    const result = await guardians.change(() => changeGuardian(guardianRefs(entry, kind), kind)), problems = result.ok ? changeProblems(result.value, language) : [];
    setFailure(result.ok ? problems.map(item => entry.rules.length > 1 ? `${item.wallet}: ${item.text}` : item.text) : [refusalText(result.code, language)]);
    setAsking(null);
    if (kind === 'DELETE' && result.ok && !problems.length) onDeleted();
  };
  return <li id={`guardian-${entry.id}`} className={styles.row} aria-labelledby={`${id}-name`} tabIndex={-1} data-attention={entry.attention && toneOf(entry.attention)}>
    <div className={styles.main}>
      <Marks entry={entry}/>
      <div className={styles.about}>
        <span className={styles.title}><strong id={`${id}-name`}>{entry.name}</strong>
          <span className={page.pill} data-tone={entry.state === 'ACTIVE' && entry.guardian ? 'success' : undefined}>{statusLabel(entry, language)}</span>
          {entry.attention && <span className={page.pill} data-tone={toneOf(entry.attention)} title={asks ?? undefined}>{attentionLabel(entry.attention, entry.guardian?.type ?? null, language)}</span>}
          {partial && <span className={page.pill} title={partial}>{tr('Partial')}</span>}</span>
        <span className={styles.scope}>{placeLine(entry, wallets.length > 1 ? tr('In {0} wallets', wallets.length) : wallets[0]!, language)}</span>
        <span className={styles.latest}><strong title={entry.targets[0] ? unreadText(entry.targets[0], language) ?? undefined : undefined}>{observationLine(entry, language)}</strong>
          <span>{entry.lastCheckAt ? agoText(entry.lastCheckAt, now, language) : tr('Not checked yet')}</span><span className={styles.alerts}><Icon size={13}>{entry.alerts === 'NONE' ? paths.portfolio : paths.mail}</Icon>{alertsLabel(entry, language)}</span></span>
      </div>
    </div>
    <div className={styles.actions}>
      <PrepareActions items={items} prepare={prepare} disabled={held} className={page.primary}/>
      <button type="button" className={page.outline} aria-expanded={open} aria-controls={`${id}-details`} onClick={() => onOpen(!open)}>{tr(open ? 'Hide details' : 'Details')}</button>
      {guardianRefs(entry, 'EDIT').length > 0 && <button ref={edit} type="button" className={page.outline} disabled={held} aria-expanded={editing} onClick={() => onEdit(!editing)}>{tr('Edit')}</button>}
      {guardianRefs(entry, 'PAUSE').length > 0 && <button type="button" className={page.outline} disabled={held} onClick={() => void change('PAUSE')}>{tr('Pause')}</button>}
      {guardianRefs(entry, 'RESUME').length > 0 && <button type="button" className={page.outline} disabled={held} onClick={() => void change('RESUME')}>{tr('Resume')}</button>}
      {!asking ? <button ref={ask} type="button" className={page.outline} disabled={held} onClick={() => { byLink.current = false; setAsking('DELETE'); }}>{tr('Delete')}</button>
        : <span className={styles.confirm} role="group" aria-label={tr(ASKS[asking])}><span>{tr(ASKS[asking])}</span>
          <button ref={confirm} type="button" className={asking === 'DELETE' ? styles.danger : page.primary} disabled={held} onClick={() => void change(asking)}>{tr(asking === 'DELETE' ? 'Delete' : asking === 'PAUSE' ? 'Pause' : 'Resume')}</button>
          <button ref={cancel} type="button" className={page.outline} disabled={held} onClick={() => { setAsking(null); requestAnimationFrame(() => ask.current?.focus()); }}>{tr('Cancel')}</button></span>}
    </div>
    {failure.length > 0 && <div role="alert" className={styles.failure}>{failure.map(text => <p key={text}>{text}</p>)}</div>}
    <PreparedPanel prepare={prepare} opener={opener}/>
    {editing && <div className={styles.inside}>{form}</div>}
    <div id={`${id}-details`} className={styles.details} hidden={!open}>{open && <>
      {entry.guardian && <p className={styles.condition}>{`${entry.guardian.text[language === 'PT' ? 'PT' : 'EN'].replace(/^./u, letter => letter.toUpperCase())}.`}</p>}
      <p className={page.monoLine}>{checkLine(entry, now, language)}</p>
      {entry.uneven && <p className={page.note}>{tr('Its wallets have different settings. Edit it to make them the same.')}</p>}
      {entry.targets.length > 0 && <ul className={styles.targets} aria-label={tr('What it watches')}>{entry.targets.map(target => <li key={`${target.ruleId}:${target.mark}`}><span>{targetLine(target)}{entry.rules.length > 1 && ` · ${shortAddress(target.owner.address)}`}</span>
        <strong title={unreadText(target, language) ?? undefined}>{valueLine(target, language)}</strong>{(target.truth === 'TRUE' || target.alerted) && target.state === 'OPEN' && <span className={page.pill} data-tone="attention">{tr('Met')}</span>}</li>)}
        {entry.untracked > 0 && <li><span>{`+${entry.untracked}`}</span><span className={page.pill} title={partialText({ ...entry, partial: false, gaps: [] }, language) ?? undefined}>{tr('Not followed')}</span></li>}</ul>}
      <History entry={entry}/></>}</div>
  </li>;
}

/** The snapshot the form chooses from, read once a form is open: the wallets on screen first, and the server adds the account's others. */
function useFormSnapshot(enabled: boolean, wallets: readonly GuardianWallet[]): { readonly snapshot: PortfolioSnapshot | null; readonly failed: boolean } {
  const { conversationScope = null } = useProductBootstrap(), evm = wallets.find(wallet => wallet.namespace === 'eip155')?.address ?? null, solana = wallets.find(wallet => wallet.namespace === 'solana')?.address ?? null;
  const key = enabled && (evm || solana) ? JSON.stringify([conversationScope, evm, solana]) : null, [read, setRead] = useState<{ readonly key: string; readonly snapshot: PortfolioSnapshot | null } | null>(null);
  useEffect(() => {
    if (!key) return;
    let current = true;
    void loadPortfolioSnapshot(key, { evm, solana, bitcoin: null }).then(result => { if (current) setRead({ key, snapshot: result.ok ? result.snapshot : null }); }, () => { if (current) setRead({ key, snapshot: null }); });
    return () => { current = false; };
  }, [key]);
  const mine = read?.key === key ? read : null;
  return { snapshot: mine?.snapshot ?? null, failed: mine !== null && mine.snapshot === null };
}

/** The section. `read`: this visit knows what to draw in it, so what comes after it can take its place. */
export function GuardiansSection({ context, guardians }: { context: GuardiansContext; guardians: Guardians }) {
  const { t: tr, language } = useLocale(), id = useId(), asked = useSearchParams()?.get('guardian') ?? null, now = useNowTime(), heading = useRef<HTMLHeadingElement>(null), add = useRef<HTMLButtonElement>(null), shown = useRef<string | null>(null);
  const { view, read, code, off } = guardians, entries = useMemo(() => view ? groupGuardians(view) : [], [view]), owner = context.owner ?? null;
  const [chosen, setForm] = useState<string | null>(null), [open, setOpen] = useState<string | null>(null), wallets = view?.wallets ?? [], gap = view ? missingText(view, language) : null;
  // Without a list there is nobody's Guardian to write: another account (or a refusal) ends a form that was open, and nothing typed in it reaches the next one.
  const form = view ? chosen : null;
  useEffect(() => { if (!view) { setForm(null); setOpen(null); } }, [view === null]);
  const { snapshot, failed } = useFormSnapshot(form !== null, form && form !== 'new' ? entries.find(entry => entry.id === form)?.rules.map(rule => rule.owner) ?? [] : owner && wallets.some(wallet => walletKey(wallet) === walletKey(owner)) ? [owner, ...wallets] : wallets);
  // A link from an alert or from a position names one rule: its Guardian is opened and brought into view, once.
  const linked = asked ? entries.find(entry => entry.id === asked || entry.rules.some(rule => rule.ruleId === asked)) ?? null : null;
  useEffect(() => {
    if (!linked || shown.current === asked) return;
    shown.current = asked; setOpen(linked.id);
    requestAnimationFrame(() => { const row = document.getElementById(`guardian-${linked.id}`); row?.scrollIntoView({ block: 'center' }); row?.focus({ preventScroll: true }); });
  }, [linked, asked]);
  // A link from Telegram or a connected app: the form filled in, or the change it names, once this visit has read whose Guardians these are. Its owner still presses the button.
  const { link, broken, count } = useGuardianLink(), changes = link?.kind === 'CHANGE' ? link : null, meant = changes ? entries.find(entry => entry.rules.some(rule => rule.ruleId === changes.ruleId)) ?? null : null, taken = useRef(0), spent = useRef(0), ready = read && wallets.length > 0;
  useEffect(() => {
    if (!link || !ready || taken.current === count || link.kind === 'CHANGE' && !meant) return;
    taken.current = count; setForm(link.kind === 'DRAFT' ? 'new' : link.op === 'EDIT' ? meant!.id : null);
    if (meant) { setOpen(meant.id); requestAnimationFrame(() => document.getElementById(`guardian-${meant.id}`)?.scrollIntoView({ block: 'center' })); }
  }, [link, ready, count, meant]);
  const unopened = broken ? tr('That link holds nothing FloFi can open.') : changes && ready && !meant && !gap ? refusalText('AUTOMATION_NOT_FOUND', language) : null;
  const close = (back: () => HTMLElement | null | undefined) => { spent.current = count; setForm(null); requestAnimationFrame(() => back()?.focus({ preventScroll: true })); }, row = (at: string) => document.getElementById(`guardian-${at}`);
  const editor = (entry?: GuardianEntry) => entry?.guardian?.scope.kind === 'PORTFOLIO' ? <GuardianEdit key={entry.id} entry={entry} guardians={guardians} onClose={() => close(() => row(entry.id))}/> : <GuardianForm key={`${entry?.id ?? 'new'}:${count}`} guardians={guardians} entry={entry} link={spent.current === count ? null : !entry ? link?.kind === 'DRAFT' ? link.draft : null : changes?.op === 'EDIT' && meant?.id === entry.id ? changes.edit : null} snapshot={snapshot} failed={failed} wallet={owner} onClose={() => close(() => entry ? row(entry.id) : add.current)} onSaved={() => close(() => entry ? row(entry.id) : heading.current)}/>;
  // Whose wallets these are is the server's to say. The connected one is not among them until it was verified or belongs to the account.
  const unverified = read && owner && !wallets.some(wallet => walletKey(wallet) === walletKey(owner)) && !view?.omittedWallets ? owner : null, known = read || code !== null || entries.length > 0;
  const say = (text: string, more?: ReactNode) => <div className={styles.empty} role="status"><span>{text}</span>{more}</div>;
  return <section className={page.section} aria-labelledby={id} data-guardians="">
    <div className={`${page.sectionHead} ${styles.sectionHead}`}><h2 ref={heading} id={id} className={page.panelTitle} tabIndex={-1}>{tr('Guardians')}</h2>
      <span className={styles.headActions}>{gap && <span className={page.pill} title={gap}>{tr('Partial')}</span>}
        {read && wallets.length > 0 && view!.metrics.length > 0 && <button ref={add} type="button" className={page.outline} disabled={guardians.busy} aria-expanded={form === 'new'} onClick={() => setForm(value => value === 'new' ? null : 'new')}><Icon size={15}>{paths.plus}</Icon>{tr('New Guardian')}</button>}</span></div>
    {unopened && <p className={styles.stale} role="status">{unopened}</p>}
    {form === 'new' && <div className={`${page.panel} ${styles.panel} ${styles.new}`}>{editor()}</div>}
    {(form !== 'new' || entries.length > 0 || !read) && <div className={`${page.panel} ${styles.panel}`}>
      {!known ? <div className={styles.empty}><Waiting>{tr('Loading your Guardians…')}</Waiting></div>
        : off ? say(refusalText('AUTOMATIONS_NOT_ENABLED', language))
        : entries.length > 0 ? <ul className={styles.list}>{entries.map(entry => <Row key={entry.id} entry={entry} guardians={guardians} opener={context} now={now} open={open === entry.id} editing={form === entry.id} asks={changes && changes.op !== 'EDIT' && meant?.id === entry.id ? changes.op : null} form={form === entry.id ? editor(entry) : null}
          onOpen={value => setOpen(value ? entry.id : null)} onEdit={value => setForm(value ? entry.id : null)} onDeleted={() => heading.current?.focus({ preventScroll: true })}/>)}</ul>
        : code ? say(refusalText(code, language), <button type="button" className={page.outline} onClick={guardians.refresh}>{tr('Retry')}</button>)
        : unverified && context.proof ? <div className={styles.empty}><span>{refusalText('WALLET_SESSION_REQUIRED', language)}</span><span className={page.verify}><WalletProof namespace={unverified.namespace} proof={context.proof}/></span></div>
        : !wallets.length ? context.restoring ? <div className={styles.empty}><Waiting>{tr('Restoring wallet…')}</Waiting></div> : say(tr('Connect a wallet to create a Guardian.'))
        : say(tr('No Guardian yet.'))}
      {code && !off && entries.length > 0 && <p className={styles.stale} role="status">{refusalText(code, language)}</p>}
    </div>}
  </section>;
}
/** The longest the sections after it wait for the first answer of a visit: they come in with it, and are never pushed down by it. */
export const GUARDIANS_WAIT_MS = 1_500;
/** The Guardians, and then the rest of the page in the place it keeps. A later visit draws what this one read at once. */
export function GuardiansFirst({ context, children }: { context: GuardiansContext; children: ReactNode }) {
  const guardians = useGuardians({ enabled: true, wallet: context.owner ?? null }), [waited, setWaited] = useState(false), known = guardians.read || guardians.code !== null || guardians.view !== null;
  useEffect(() => { if (known) return; const timer = setTimeout(() => setWaited(true), GUARDIANS_WAIT_MS); return () => clearTimeout(timer); }, [known]);
  return <><GuardiansSection context={context} guardians={guardians}/><div className={styles.after} data-held={!known && !waited || undefined}>{children}</div></>;
}

// ── Inside a position of the Portfolio ───────────────────────────────────────────────────────────────────────────────────────────────────
/** What a card says of the Guardians of exactly its position in exactly its wallet: the line, the way to manage or make one, and what opens under it. */
export function usePositionGuardians({ guardians, opener, position, options, figure, now }: { guardians: Guardians; opener: GuardianOpener; position: GuardedPosition; /** What it can be watched for, from the same scan. */ options: readonly WatchOption[]; /** The risk or yield figure of the scan itself. */ figure: string | null; now: number }):
  { readonly line: ReactNode; readonly action: ReactNode; readonly panel: ReactNode; readonly open: boolean } {
  const { t: tr, language } = useLocale(), [form, setForm] = useState(false), add = useRef<HTMLButtonElement>(null), prepare = useGuardianPrepare(opener), { view, read, off } = guardians;
  const mine = view && !off ? guardiansOfPosition(view, position) : [], [first] = mine, entry = first && view ? groupGuardians(view).find(item => item.rules.some(rule => rule.ruleId === first.rule.ruleId)) ?? null : null;
  const target = first?.target ?? null, alone = entry && target ? { ...entry, rules: [first!.rule], targets: entry.targets.filter(item => item.ruleId === target.ruleId && item.mark === target.mark), pending: entry.pending.filter(alert => alert.ruleId === target.ruleId)
    .map(alert => alert.guardian ? { ...alert, guardian: { ...alert.guardian, targets: alert.guardian.targets.filter(item => item.key === target.key) } } : alert) } : null;
  const items = alone ? preparations(alone) : [], close = () => { setForm(false); requestAnimationFrame(() => add.current?.focus({ preventScroll: true })); };
  const observed = target ? valueLine(target, language) : figure;
  return {
    line: <span className={styles.position}>{observed && <strong title={target ? unreadText(target, language) ?? undefined : undefined}>{observed}</strong>}
      {first && <span>{statusLabel(first.rule, language)}{target && ` · ${agoText(target.asOf, now, language)}`}{mine.length > 1 && ` · +${mine.length - 1}`}</span>}
      {first?.attention && <span className={page.pill} data-tone={toneOf(first.attention)}>{attentionLabel(first.attention, first.rule.guardian?.type ?? null, language)}</span>}
      {!observed && !first && <span aria-hidden="true">{'\u00a0'}</span>}</span>,
    action: off || !view ? null : first ? <><PrepareActions items={items} prepare={prepare} disabled={!read || guardians.busy} className={page.link}/><Link className={page.link} href={guardianHref(first.rule.ruleId)}>{tr('Manage Guardian')}</Link></>
      // "None" is only said of a wallet whose Guardians were read.
      : read && walletRead(view, position.owner) && options.length > 0 && view.metrics.length > 0 ? <button ref={add} type="button" className={page.link} aria-expanded={form} disabled={guardians.busy} onClick={() => setForm(value => !value)}>{tr('Monitor position')}</button> : null,
    panel: <><PreparedPanel prepare={prepare} opener={opener}/>{form && !first && <div className={styles.inside}><GuardianForm guardians={guardians} position={options} wallet={position.owner} onClose={close} onSaved={() => setForm(false)}/></div>}</>,
    open: form && !first || prepare.asked !== null };
}

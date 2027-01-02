// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the cards of the chat about the person's own account. A change is here with everything it does, and the button is the only thing that does it: the server checks the
 * account, the wallet and every value again then. A list draws what the page holds now, so what changed since is never shown as it was. Public addresses are drawn whole.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { dashboardSnapshot } from '../app/dashboard-reads';
import { openAccount } from '../appv2/account-dialog';
import { accountConfirmView, accountLabels, accountPageLabel, accountText } from '../domain/account-action-text';
import { ACCOUNT_PAGE_AT, type AccountAsk, type AccountCard, type AccountCardRecord, type AccountPickCard } from '../domain/account-actions';
import { SAVED_RECIPIENT_ECOSYSTEM_NAME } from '../domain/saved-recipients';
import { useLocale } from '../i18n/locale';
import { projectDashboardRun } from '../lib/dashboard/run-mapping';
import type { DashboardRunView } from '../lib/dashboard/types';
import { openAddFunds } from '../state/add-funds';
import type { CopilotAccount } from '../state/copilot-account';
import type { AccountOutcome } from '../state/copilot-account-actions';
import { AccountTelegram } from './automations-workspace';
import styles from './copilot-account-card.module.css';
import { CopyValue } from './copy-value';

/** A card its owner closed (`null`), and what is said of it when its button did something. `card`: what is shown under that message. `left`: another conversation is on screen now. */
export type AccountCardChanged = (proposalId: string, card: AccountCard | null, said?: { readonly text: string; readonly recall: string; readonly card: AccountCard | null; readonly left?: true }) => void;
/** A choice pressed on a card: the same ask, about the one pressed. It is no message of the person's and is never written as one. */
export type AccountChoice = (ask: AccountAsk, picked: string) => void;
type Shared = { readonly account: CopilotAccount; readonly disabled: boolean; readonly onChoose: AccountChoice };
const RUNS_SHOWN = 5;

export function AccountCards({ records, account, disabled, onChange, onChoose, scope }: Shared & { readonly records: readonly AccountCardRecord[]; readonly onChange: AccountCardChanged; /** The account the page was loaded for: with another one signed in, Telegram is neither connected nor disconnected. */ readonly scope?: string | undefined }) {
  const { t: tr } = useLocale();
  return <>{records.map(record => { const { card, proposalId } = record, close = () => onChange(proposalId, null);
    switch (card.kind) {
      case 'LIST': return <ListCard key={proposalId} card={card} account={account} disabled={disabled} onChoose={onChoose}/>;
      case 'CONFIRM': return <ConfirmCard key={proposalId} record={record} write={card.write} account={account} disabled={disabled} onChoose={onChoose} onChange={onChange} close={close}/>;
      case 'PICK': return <PickCard key={proposalId} card={card} disabled={disabled} onChoose={onChoose}/>;
      case 'TELEGRAM': return <TelegramCard key={proposalId} op={card.op} account={account} disabled={disabled} scope={scope}/>;
      case 'FUNDS': return <div key={proposalId} className="copilot-options"><button type="button" className="chat-action" data-variant="primary" disabled={disabled} onClick={() => openAddFunds({ amount: card.amount, routeId: card.routeId })}>{tr('Add funds')}</button></div>;
      case 'PAGE': return <PageCard key={proposalId} page={card.page} account={account}/>;
    } })}</>;
}
const useAccountLanguage = () => useLocale().language === 'PT' ? 'PT' as const : 'EN' as const;
const Frame = ({ title, children }: { readonly title?: string; readonly children: ReactNode }) => { const id = useId(); return <section className={`automation-card copilot-automation-proposal ${styles.card}`} aria-labelledby={title ? id : undefined}>{title && <h3 id={id}>{title}</h3>}{children}</section>; };
const Address = ({ value }: { readonly value: string }) => <span className={styles.address}><CopyValue value={value} shown={value} label="Public address"/></span>;

function ConfirmCard({ record, write, account, disabled, onChoose, onChange, close }: Shared & { readonly record: AccountCardRecord; readonly write: Extract<AccountCard, { readonly kind: 'CONFIRM' }>['write']; readonly onChange: AccountCardChanged; close(): void }) {
  const language = useAccountLanguage(), words = accountLabels(language), view = accountConfirmView(write, language), [busy, setBusy] = useState(false), [problem, setProblem] = useState<{ readonly text: string; readonly card: AccountCard | null; readonly verify?: AccountOutcome['verify'] } | null>(null);
  const pressed = useRef(false), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  /** `instead`: the other way on, when this change cannot be made as it is. */
  async function press(instead: AccountCard | null = null) {
    if (pressed.current) return;
    pressed.current = true; setBusy(true); setProblem(null);
    const outcome = await account.press(instead ? { ...record, card: instead } : record, language).finally(() => { pressed.current = false; setBusy(false); });
    if (outcome.status === 'DONE') onChange(record.proposalId, null, { text: outcome.text, recall: outcome.recall, card: outcome.card, ...outcome.left ? { left: true as const } : {} });
    else if (outcome.status !== 'CANCELLED') setProblem({ text: outcome.text, card: outcome.card, ...outcome.verify ? { verify: outcome.verify } : {} });
  }
  /** P05: one signature for one press, then the same change under the same id. A refusal leaves the card as it was. */
  async function verifyThenPress(asked: NonNullable<AccountOutcome['verify']>) {
    if (pressed.current) return;
    pressed.current = true; setBusy(true);
    const proven = await account.verify(asked, () => mounted.current).catch(() => false).finally(() => { pressed.current = false; setBusy(false); });
    if (proven) await press(); else setProblem({ text: words.notVerified, card: null, verify: asked });
  }
  const other = problem?.card?.kind === 'CONFIRM' ? { card: problem.card, view: accountConfirmView(problem.card.write, language) } : null;
  return <Frame title={view.title}>
    {view.rows.length > 0 && <dl className={styles.rows}>{view.rows.map(({ label, value, full }, at) => <div key={at} className={styles.row}><dt>{label}</dt><dd>{full ? <Address value={value}/> : value}</dd></div>)}</dl>}
    {view.notes.map(note => <p key={note} className={styles.note}>{note}</p>)}
    {problem && <p className={styles.problem} role="alert">{problem.text}</p>}
    {problem?.card?.kind === 'LIST' && <Rows card={problem.card} account={account} disabled={disabled} onChoose={onChoose}/>}
    {problem?.card?.kind === 'PAGE' && <PageCard page={problem.card.page} account={account}/>}
    <div className="automation-row-actions copilot-options">
      <button type="button" className="chat-action" data-variant={view.danger ? 'destructive' : 'primary'} aria-busy={busy || undefined} disabled={disabled || busy} onClick={() => void (problem?.verify ? verifyThenPress(problem.verify) : press())}>{problem?.verify ? words.verify : problem ? words.again : view.button}</button>
      {other && <button type="button" className="chat-action" data-variant={other.view.danger ? 'destructive' : 'primary'} disabled={disabled || busy} onClick={() => void press(other.card)}>{other.view.button}</button>}
      <button type="button" className="chat-action" data-variant="secondary" disabled={busy} onClick={close}>{words.close}</button></div>
  </Frame>;
}
function PickCard({ card, disabled, onChoose }: { readonly card: AccountPickCard; readonly disabled: boolean; readonly onChoose: AccountChoice }) {
  const words = accountLabels(useAccountLanguage()), chosen = useRef(false);
  // One press is one choice, whatever is pressed before the chat is seen to be busy with it; when it is free again and the card is still here, it can be answered again.
  useEffect(() => { if (!disabled) chosen.current = false; }, [disabled]);
  const choose = (id: string) => { if (chosen.current) return; chosen.current = true; onChoose(card.ask, id); };
  return <div className={`copilot-options ${styles.pick}`} role="group" aria-label={words.choose}>{card.items.map(({ id, label, detail }) => <button key={id} type="button" className="chat-action" data-variant="secondary" disabled={disabled} onClick={() => choose(id)}><b>{label}</b>{detail && <small>{detail}</small>}</button>)}</div>;
}

type ListOf = Extract<AccountCard, { readonly kind: 'LIST' }>;
function ListCard(props: Shared & { readonly card: ListOf }) {
  const { card: { area }, account } = props;
  // A list that comes back with its conversation reads what it draws from; one just asked for was read already.
  useEffect(() => { account.read(area); }, [area]);
  return <Frame>{area === 'ACTIVITY' ? <Activity account={account}/> : <Rows {...props}/>}</Frame>;
}
type Line = { readonly key: string; readonly name: string; readonly marks: readonly string[]; readonly detail: string; readonly address: string | null; readonly act: { readonly label: string; readonly ask: AccountAsk } | null };
function Rows({ card: { area, only }, account: { view }, disabled, onChoose }: Shared & { readonly card: ListOf }) {
  const language = useAccountLanguage(), words = accountLabels(language);
  const lines: readonly Line[] = area === 'RECIPIENTS' ? view.recipients.recipients.map(item => ({ key: item.id, name: item.label, marks: item.status === 'EXTERNAL' ? [] : [words.yours], detail: SAVED_RECIPIENT_ECOSYSTEM_NAME[item.ecosystem], address: item.address, act: null }))
    : area === 'WALLETS' ? view.wallets.map(item => ({ key: item.key, name: item.label, marks: item.shown ? [words.inUse] : item.connected ? [words.connected] : [], detail: SAVED_RECIPIENT_ECOSYSTEM_NAME[item.ecosystem], address: item.address,
      act: item.ecosystem !== 'BITCOIN' && !item.shown ? { label: words.use, ask: { area: 'WALLETS', op: 'SELECT' } } : null }))
    : (view.plans.items ?? []).filter(item => item.saved).map(item => ({ key: item.workflowId, name: item.name ?? accountText.unnamed(language), marks: [], detail: accountText.when(item.updatedAt, language), address: null, act: { label: words.open, ask: { area: 'PLANS', op: 'OPEN' } } }));
  // The number is the one a message can say ("the 2nd"): it is of what is drawn here, and FloFi counts in the same (`shownIn`, `state/copilot-account.ts`). One shown alone has none.
  const drawn = lines.filter(item => !only || only.includes(item.key));
  // An empty list is never a box with no words: it could not be read, or there is nothing in it. While it is read, nothing is said yet.
  const { recipients: { status }, plans: { items, loading } } = view, read = area === 'RECIPIENTS' ? status === 'READY' : area !== 'PLANS' || items !== null, waits = area === 'RECIPIENTS' ? status === 'IDLE' || status === 'LOADING' : loading;
  if (!drawn.length) return read ? <p>{words.nothingYet}</p> : waits ? null : <p role="alert">{words.unread}</p>;
  return <ul className={styles.items}>{drawn.map(({ key, name, marks, detail, address, act }, index) => <li key={key}>
    <div className={styles.line}><span className={styles.name}>{(!only || only.length > 1) && <i>{index + 1}</i>}<b>{name}</b>{marks.map(mark => <em key={mark} className={styles.mark}>{mark}</em>)}<small>{detail}</small></span>
      {act && <button type="button" className="chat-action" data-variant="secondary" aria-label={`${act.label} ${name}`} disabled={disabled} onClick={() => onChoose(act.ask, key)}>{act.label}</button>}</div>
    {address && <Address value={address}/>}</li>)}</ul>;
}
/**
 * The latest runs of the wallet shown, as the history page names them. One that did not simply complete says what became of it: "In progress" is anything between sent and arrived. Nothing is drawn until they are read, and an
 * empty list is only that none is listed: a request the wallet was handed may still have been sent.
 */
function Activity({ account }: { readonly account: CopilotAccount }) {
  const { t } = useLocale(), language = useAccountLanguage(), words = accountLabels(language), address = account.view.plans.owner?.address ?? null;
  const [read, setRead] = useState<{ readonly address: string; readonly runs: readonly DashboardRunView[] | null; /** The wallet has to be proven before its history is read. */ readonly locked?: true } | null>(null);
  useEffect(() => {
    if (!address) return;
    let active = true;
    const abort = new AbortController();
    dashboardSnapshot(address, null, abort.signal).then(snapshot => { if (active) setRead({ address, runs: snapshot.connection === 'CONNECTED' ? snapshot.runs.slice(0, RUNS_SHOWN).map(run => projectDashboardRun(run)) : null, ...snapshot.connection === 'SIGN_IN_REQUIRED' ? { locked: true as const } : {} }); }, () => { if (active) setRead({ address, runs: null }); });
    return () => { active = false; abort.abort(); };
  }, [address]);
  const now = read?.address === address ? read : null;
  return <>{!now ? null : now.runs === null ? <p role="alert">{now.locked ? words.verifyWallet : words.unread}</p> : now.runs.length ? <ul className={styles.items}>{now.runs.map(({ run, title, status, message, networks }) => <li key={run.runId}><div className={styles.line}><span className={styles.name}><b>{t(title)}</b><em className={styles.mark}>{t(status)}</em>
      <small>{[...networks, ...run.updatedAt ? [accountText.when(run.updatedAt, language)] : []].join(' · ')}</small>{status !== 'Completed' && <small>{t(message)}</small>}</span></div></li>)}</ul> : <p>{words.noRuns}</p>}
    <div className="automation-row-actions copilot-options"><button type="button" className="chat-action" data-variant="secondary" onClick={() => openAccount('history')}>{words.all}</button></div></>;
}
/**
 * The one Telegram connection of the app (`AccountTelegram`), drawn here: the bot opens in the click, and the server's answer is what the button then says. `op`: what was asked for. The button never
 * does the opposite: who asked to connect and is connected, or to disconnect and is not, only sees that it is so. The read-only access to the portfolio is given on a page and is not offered here.
 */
function TelegramCard({ op, account: { view: { notifications } }, disabled, scope }: { readonly op: Extract<AccountCard, { readonly kind: 'TELEGRAM' }>['op']; readonly account: CopilotAccount; readonly disabled: boolean; readonly scope: string | undefined }) {
  const words = accountLabels(useAccountLanguage());
  return <AccountTelegram owner={notifications.owner} proof={notifications.proof} restoring={notifications.restoring} scope={scope} grant={false} render={({ state, busy, connect, disconnect, detail }) => { const on = state === 'linked' || state === 'elsewhere', offered = on ? op !== 'CONNECT_TELEGRAM' : state === 'unlinked' && op !== 'DISCONNECT_TELEGRAM';
    return <Frame title="Telegram">
      {state !== 'loading' && state !== 'verify' && state !== 'account' && <p>{state === 'unavailable' ? words.telegramNone : state === 'wallet' ? words.noWallet : on ? words.telegramOn : words.telegramOff}</p>}
      {detail && <div className={styles.detail}>{detail}</div>}
      {on && op === 'DISCONNECT_TELEGRAM' && <p className={styles.note}>{words.telegramEnds}</p>}
      {offered && <div className="automation-row-actions copilot-options"><button type="button" className="chat-action" data-variant={on ? 'destructive' : 'primary'} aria-busy={busy || undefined} disabled={disabled || busy} onClick={on ? disconnect : connect}>{on ? words.disconnect : words.connect}</button></div>}
    </Frame>; }}/>;
}
function PageCard({ page, account }: { readonly page: Extract<AccountCard, { readonly kind: 'PAGE' }>['page']; readonly account: CopilotAccount }) {
  const label = accountPageLabel(page, useAccountLanguage()), at = ACCOUNT_PAGE_AT[page];
  // A page of the workspace opens inside it. Any other has its own rules for what it may load, so it is a document of its own.
  return <div className="copilot-options">{'path' in at && !/^\/app(?:\/|$)/.test(at.path) ? <a className={`chat-action ${styles.link}`} data-variant="primary" href={at.path} {...page === 'DEVELOPERS' ? { target: '_blank', rel: 'noopener noreferrer' } : {}}>{label}</a>
    : <button type="button" className="chat-action" data-variant="primary" onClick={() => { if ('path' in at) account.navigate(at.path); else openAccount(at.section); }}>{label}</button>}</div>;
}

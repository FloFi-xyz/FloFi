// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the person's account as the chat uses it. It reads what one ask needs, has `domain/account-actions.ts` decide, does at once what needs no button
 * (`copilot-account-actions.ts`) and hands back what to say. Everything read here is the person's own and stays in this page: a model gets nothing of it, and the conversation keeps `recall` for one.
 *
 * Every read and write names the account this page was loaded for (`scope`), and the server refuses it when the browser is signed in to another one meanwhile (`accounts/account-scope.ts`).
 */
import { reservedWallets } from '../domain/wallet-context';
import { useMemo, useRef, useState } from 'react';
import { readTheme, selectTheme } from '../accounts/account-theme';
import { useFloFiPrivy } from '../accounts/privy-context';
import { accountState, bitcoinWalletList, removeAccountWallet, renameAccountWallet, type AccountState } from '../app/account-action';
import { AUTOMATIONS_OFF, automationSnapshot } from '../app/automation-reads';
import { dashboardRunDetail, dashboardSnapshot, lastWorkflowSwap } from '../app/dashboard-reads';
import { openWorkflow } from '../app/workflow-action';
import { accountAbout, ownWallets, planOwnerKey, resolveAccountAsk, type AccountAsk, type AccountCard, type AccountCardRecord, type AccountFacts, type AccountResolution, type AccountWrite, type OwnWallet, type PlanOwner } from '../domain/account-actions';
import { ACCOUNT_RECALL, accountProblem } from '../domain/account-action-text';
import type { LastSwap } from '../domain/last-swap';
import { readLastSwap } from './last-swap';
import { bitcoinToRead } from '../domain/portfolio-request';
import { ecosystemOfAddress } from '../domain/saved-recipients';
import { accountWalletContext, canonicalWalletAddress, type ActiveWallet, type WalletInventoryEntry } from '../domain/wallet-inventory';
import { useLocale } from '../i18n/locale';
import type { Language } from '../i18n/language';
import { isFloFiWalletChoice } from '../wallet/flofi-wallet-sync';
import { beginWalletSelection } from '../wallet/wallet-hint';
import { useBuild009Wallet } from './build009-wallet-store';
import { canvasUnverified, runAccountWrite, SESSION_OVER, type AccountOutcome, type AccountPorts, type AccountShell, type AccountUnread, type PlanShell, type PlanVerification } from './copilot-account-actions';
import { loadCredentials, removeSavedCredential, renameSavedCredential, saveWalletReference, useCredentials } from './credentials-store';
import { BROWSER_WALLET, invalidateAccountWallets } from './destination-wallets';
import { useJupiter } from './jupiter-store';
import { changeRecipientAddress, invalidateSavedRecipients, loadSavedRecipients, removeRecipientReference, renameRecipientReference, savedRecipientsSnapshot, saveRecipientReference, useSavedRecipients, type SavedRecipientsState } from './saved-recipients-store';
import { activateWallet } from './wallet-activation';
import { connectionSolanaChain, evmNetworkRef } from './wallet-connection';
import { useWorkflow } from './workflow-store';

/** One message's own part of an ask. `id`: what its change is asked under, and what its card's record must carry as `proposalId` (`randomBase32()`), so a second try never does it twice. */
export type AccountAskContext = Pick<AccountFacts, 'words' | 'masks' | 'tokens'> & { readonly id: string; readonly language: Language };
/** What to say. `left`: the conversation is not the one on screen any more (a new plan starts its own), so nothing is said. */
export type AccountAnswer = { readonly text: string; readonly recall: string; readonly card: AccountCard | null; /** Buttons of FloFi's own under the answer: each is an ordinary request. */ readonly options?: readonly string[]; readonly left?: true };
/** What the cards draw, as the page holds it now. */
export type AccountView = { readonly recipients: SavedRecipientsState; readonly wallets: readonly OwnWallet[]; readonly plans: PlanShell; /** Two wallets are connected, so a list of one wallet's says which. */ readonly several: boolean;
  readonly notifications: AccountShell['notifications'] };
export type CopilotAccount = {
  answer(ask: AccountAsk, context: AccountAskContext, picked?: string): Promise<AccountAnswer>;
  /** The button of a card. */ press(record: AccountCardRecord, language: Language): Promise<AccountOutcome>;
  /** Asks the wallet of the plan on the Canvas to prove it is the person's, for that plan only: false when it was refused or anything changed meanwhile. */ verify(asked: PlanVerification, mounted: () => boolean): Promise<boolean>;
  /** Reads what a list shown again after a reload draws from. */ read(area: 'RECIPIENTS' | 'WALLETS' | 'PLANS' | 'ACTIVITY'): void;
  navigate(path: string): void; readonly view: AccountView;
};

/** What each kind of ask reads, and nothing it does not need. */
export type AccountReaders = { recipients(): Promise<SavedRecipientsState>; wallets(bitcoin: boolean): Promise<AccountFacts['wallets']>; plans(): Promise<PlanShell>; bound(owner: PlanOwner): Promise<AccountFacts['plans']['bound']>; several(): boolean;
  /** The last swap of a wallet, read from its activity. */ lastSwap(owner: PlanOwner): Promise<LastSwap>;
  /** Whether money can be added here. Absent: no provider is on. */ funds?(): AccountFacts['funds'];
  readonly language: Language; theme(): 'light' | 'dark' };
const NO_CONTACTS: SavedRecipientsState = { status: 'IDLE', recipients: [], code: null };
const NO_CANVAS: AccountFacts['plans']['canvas'] = { id: '', name: null, steps: 0, settingUp: false, incomplete: false, saved: false, owner: null };
const CHANGES_A_PLAN: ReadonlySet<string> = new Set(['SAVE', 'RENAME', 'DELETE', 'OPEN', 'PREPARE', 'NEW']);
export async function accountFacts(ask: AccountAsk, { words, masks, tokens }: Pick<AccountAskContext, 'words' | 'masks' | 'tokens'>, readers: AccountReaders, last?: AccountFacts['last']): Promise<AccountFacts> {
  const { area } = ask, addressed = area === 'RECIPIENTS' && (ask.op === 'SAVE' || ask.op === 'CHANGE_ADDRESS'), planned = area === 'PLANS' || area === 'ACTIVITY';
  // The Bitcoin wallet of their own is asked for only when it can be the one meant, or the one an address would be.
  const bitcoin = area === 'WALLETS' ? ask.ecosystem !== 'EVM' && ask.ecosystem !== 'SOLANA' : addressed && ecosystemOfAddress(ask.address ?? '') === 'BITCOIN';
  const [contacts, wallets, shell] = await Promise.all([area === 'RECIPIENTS' ? readers.recipients() : null, area === 'WALLETS' || addressed ? readers.wallets(bitcoin) : null, planned ? readers.plans() : null]);
  const canvas = shell?.canvas ?? NO_CANVAS, owner = shell?.owner ?? null;
  let bound: AccountFacts['plans']['bound'] = {};
  if (area === 'PLANS' && CHANGES_A_PLAN.has(ask.op)) {
    const owners = [...new Map([owner, canvas.owner].flatMap(item => item ? [[planOwnerKey(item), item] as const] : [])).values()], read = await Promise.all(owners.map(item => readers.bound(item)));
    bound = read.some(item => item === null) ? null : Object.assign({}, ...read) as AccountFacts['plans']['bound'];
  }
  const swapped = area === 'ACTIVITY' && ask.op === 'REPEAT' && owner ? await readers.lastSwap(owner) : null;
  const { status, recipients = [] } = contacts ?? {};
  const funds = area === 'FUNDS' ? readers.funds?.() : undefined;
  return { words, masks, ...funds ? { funds } : {}, ...swapped ? { lastSwap: swapped } : {}, ...tokens ? { tokens } : {}, ...last ? { last } : {}, language: readers.language, theme: readers.theme(),
    recipients: { state: status === 'READY' || status === 'SIGNED_OUT' || status === 'UNAVAILABLE' ? status : 'UNREAD', list: status === 'READY' ? recipients : [] },
    wallets: wallets ?? { list: [], managed: false, unread: false },
    plans: { state: !owner ? 'NO_WALLET' : shell?.error === 'WALLET_SESSION_REQUIRED' ? 'VERIFY' : shell?.items ? 'READY' : 'UNREAD', owner, several: readers.several(), bound, canvas, opening: shell?.opening ?? null,
      list: (shell?.items ?? []).filter(item => item.saved).map(item => ({ id: item.workflowId, name: item.name, updatedAt: item.updatedAt })) } };
}
/** The automations that run each plan of a wallet, by the plan's id. Null: they could not be read, and nobody may say there are none. */
export async function boundPlans(owner: PlanOwner, read = (signal: AbortSignal) => automationSnapshot(owner, 'overview', signal)): Promise<AccountFacts['plans']['bound']> {
  const none = (code: string) => AUTOMATIONS_OFF.has(code) ? {} : null;
  try {
    const { overview } = await read(AbortSignal.timeout(BOUND_WAIT_MS));
    if (!overview?.ok) return none(overview?.code ?? '');
    const by: Record<string, string[]> = {};
    for (const rule of overview.value.rules) if (rule.source && (rule.state === 'ACTIVE' || rule.state === 'PAUSED')) (by[rule.source.workflowId] ??= []).push(rule.name);
    return by;
  } catch (cause) { return none(cause instanceof Error ? cause.message : ''); }
}
const ACTIVITY_WAIT_MS = 10_000, BOUND_WAIT_MS = 5_000, SETTLE_MS = 3_000, STEP_MS = 100, BITCOIN_WAIT_MS = 2_500;
/** Waits, a moment at most, while the page is still restoring the wallets or reading the plans, so an ask made as it opens is not told that there are none. */
async function until(ready: () => boolean): Promise<void> { for (let waited = 0; waited < SETTLE_MS && !ready(); waited += STEP_MS) await new Promise(resolve => setTimeout(resolve, STEP_MS)); }

type Last = Omit<NonNullable<AccountFacts['last']>, 'stale'>;
type Area = 'RECIPIENTS' | 'WALLETS' | 'PLANS';
const KIND = { RECIPIENTS: 'recipient', WALLETS: 'wallet', PLANS: 'plan' } as const, AREAS = ['RECIPIENTS', 'WALLETS', 'PLANS'] as const;
const areaOf = (area: string): Area | null => AREAS.find(known => known === area) ?? null;
/**
 * What the person can point at after an answer: "it" is the one it was about and nothing before it, or no one when it was about several or about one that is not kept yet; a number counts in what was
 * drawn. One drawn alone has no number, so it leaves the list before it as it is.
 */
export function shownIn(area: Area, decided: AccountResolution, facts: AccountFacts, listed: Last['listed'] = {}): Last {
  const card = decided.kind === 'DO' ? null : decided.card, it = { [KIND[area]]: accountAbout(decided) };
  if (card?.kind !== 'PICK' && !(card?.kind === 'LIST' && card.area === area && card.only?.length !== 1)) return it;
  const only = card.kind === 'PICK' ? card.items.map(item => item.id) : card.only;
  const all = area === 'RECIPIENTS' ? facts.recipients.list.map(item => item.id) : area === 'WALLETS' ? facts.wallets.list.map(item => item.key) : facts.plans.list.map(item => item.id);
  return { ...it, listed: { ...listed, [area]: { ids: only ?? all, whole: !only } } };
}
/** Called by the workspace shell, which hands it to the chat with the rest of what the chat may do (`ConversationBridge.account`). */
export function useCopilotAccount({ scope: verified, conversation = '', shell, addFunds = false }: { /** The opaque account the server verified for this page (`conversationScope`); null: none. */ readonly scope: string | null;
  /** Which conversation is on screen: "the last one" and "the second" are of what was said in it, never of another. */ readonly conversation?: string; readonly shell: AccountShell; /** A provider of purchases with money is on in this deployment. */ readonly addFunds?: boolean | undefined }): CopilotAccount {
  // Once known it is the page's, as for its conversations: a render that could not verify the session never makes it somebody else's.
  const known = useRef(verified);
  if (verified !== null) known.current = verified;
  const scope = known.current, privy = useFloFiPrivy(), evm = useBuild009Wallet(), solana = useJupiter(), credentials = useCredentials(), recipients = useSavedRecipients(), { language, setLanguage } = useLocale(), { state: { workflow } } = useWorkflow();
  /** The account as this page last read it for the chat, and the Bitcoin address with it. Never written anywhere, and dropped with the account it belongs to. */
  const [held, setHeld] = useState<{ readonly scope: string | null; readonly account: AccountState | null; readonly bitcoin: string | null; readonly bitcoinUnread?: boolean }>({ scope, account: null, bitcoin: null });
  const contacts = useRef<SavedRecipientsState | null>(null), heldNow = useRef(held), here = `${scope ?? ''}|${conversation}`, last = useRef<{ readonly of: string; readonly value: Last; /** The message each area was last asked about in. */ readonly said: { readonly [A in Area]?: string | undefined } }>({ of: here, value: {}, said: {} });
  const hold = (next: typeof held) => { heldNow.current = next; setHeld(next); };
  const latest = useRef({ evm, solana, shell, scope, here, language, privy, workflow, addFunds });
  latest.current = { evm, solana, shell, scope, here, language, privy, workflow, addFunds };
  const inventory = (state: AccountState | null) => {
    const { evm: first, solana: { session } } = latest.current;
    const active: ActiveWallet[] = [...first.account ? [{ ecosystem: 'evm' as const, address: first.account, providerKey: first.provider?.key ?? 'injected', providerName: first.provider?.name ?? BROWSER_WALLET, network: evmNetworkRef(first.chainId) }] : [],
      ...session ? [{ ecosystem: 'solana' as const, address: session.account.address, providerKey: session.wallet.name, providerName: session.wallet.name, network: session.chain }] : []];
    const bitcoin = heldNow.current.scope === latest.current.scope ? heldNow.current.bitcoin : null;
    return accountWalletContext(state?.availability.accounts ? state.account : null, { saved: loadCredentials().wallets, active,
      isFloFiProvider: item => isFloFiWalletChoice({ ecosystem: item.ecosystem, key: item.providerKey }) },
      [...reservedWallets(latest.current.privy?.automation),
        ...bitcoin ? [{ namespace: 'bip122' as const, address: bitcoin, origin: 'PROOF' as const, verified: true, readable: true }] : []]);
  };
  const listed = (state: AccountState | null): readonly WalletInventoryEntry[] => inventory(state).entries;
  const personal = (state: AccountState | null, withBitcoin: boolean) => {
    const { entries, wallets } = inventory(state);
    const bitcoin = withBitcoin ? wallets.find(item => item.namespace === 'bip122' && item.verified)?.canonical : null;
    return ownWallets(entries, shown(), bitcoin ?? null);
  };
  const accountHeld = () => heldNow.current.scope === latest.current.scope ? heldNow.current.account : null;
  const shown = () => { const owner = latest.current.shell.plans.owner; return owner ? owner.namespace === 'solana' ? 'solana' as const : 'evm' as const : null; };
  /** The Bitcoin address this account proved (UniSat's, else its own), read only when it is asked about. */
  async function readBitcoin(mine: string): Promise<string | null | undefined> {
    const active = latest.current.privy, session = active?.ready && active.authenticated ? await active.getAccessToken().catch(() => null) : null, list = await bitcoinWalletList(session, mine);
    if (!list.ok || active?.authenticated && !session && !list.value.external) return undefined;
    return bitcoinToRead(list.value).address;
  }
  /** `mine`: the account it is read for. Another one's is never answered, and what the page held of its own goes once the session is not its own any more. */
  async function readAccount(withBitcoin: boolean, mine: string): Promise<AccountState | AccountUnread> {
    const prior = heldNow.current.scope === mine ? heldNow.current.bitcoin : null;
    const [account, proved] = await Promise.all([accountState(mine).catch(() => null),
      withBitcoin ? Promise.race([readBitcoin(mine).catch(() => undefined), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), BITCOIN_WAIT_MS))]) : prior]);
    const read = !account || account.accountUnavailable ? 'ACCOUNT_UNCHECKED' : account.accountChanged ? 'ACCOUNT_SESSION_CHANGED' : !account.account ? 'ACCOUNT_SESSION_REQUIRED' : account, own = typeof read !== 'string';
    if (latest.current.scope === mine) hold({ scope: mine, account: own ? read : null, bitcoin: own ? proved ?? null : null, bitcoinUnread: proved === undefined });
    return read;
  }
  const remembered = (): Last => last.current.of === latest.current.here ? last.current.value : {};
  /** "It" is what the message before this one was about. After one about something else, it may be of that. */
  const lastNow = (words: readonly string[]): NonNullable<AccountFacts['last']> => { const { of, said } = last.current; return { ...remembered(), stale: of === latest.current.here ? AREAS.filter(area => said[area] !== undefined && !words.slice(-2).includes(said[area])) : [] }; };
  /** `of`: the conversation it was asked in. What ends after another one is on screen is not remembered in that one. */
  const remember = (value: Last | undefined, of = latest.current.here, said: typeof last.current.said = {}) => {
    if (value && of === latest.current.here) last.current = { of, value: { ...remembered(), ...value }, said: { ...last.current.of === of ? last.current.said : {}, ...said } };
  };
  // Built once: each of them reads the page as it is when it is called.
  const actions = useMemo(() => {
    /** Nothing of this page's account is left on it once the browser is signed in to another one, or to none. */
    const dropped = (code: string): void => { if (SESSION_OVER.has(code)) { invalidateSavedRecipients(); invalidateAccountWallets(); hold({ scope: latest.current.scope, account: null, bitcoin: null }); } };
    const told = async <T extends { readonly ok: true } | { readonly ok: false; readonly code: string }>(work: Promise<T>): Promise<T> => { const result = await work; if (!result.ok) dropped(result.code); return result; };
    /** `mine`: the account on screen when it was asked for. A change is made in that one or in none, whatever this page shows by the time it is made. */
    const portsFor = (mine: string | null): AccountPorts => ({
      recipients: { read: () => loadSavedRecipients({ scope: mine }), save: input => told(saveRecipientReference(input, mine)), rename: (id, label) => told(renameRecipientReference(id, label, mine)), remove: id => told(removeRecipientReference(id, mine)),
        change: input => told(changeRecipientAddress(input, mine)) },
      wallets: {
        find: (key, ecosystem, address) => { const entries = listed(accountHeld()), same = entries.filter(entry => entry.ecosystem === ecosystem && canonicalWalletAddress(ecosystem, entry.address) === canonicalWalletAddress(ecosystem, address)); return entries.find(entry => entry.key === key) ?? (same.length === 1 ? same[0]! : null); },
        read: async kept => { if (!mine) return kept ? 'ACCOUNT_SESSION_REQUIRED' : listed(null); const account = await readAccount(false, mine); if (typeof account !== 'string') return listed(account); dropped(account); return account; },
        rename: (id, label) => told(renameAccountWallet(id, label, mine)), remove: id => told(removeAccountWallet(id, mine)), changed: () => { invalidateAccountWallets(); if (mine) void readAccount(false, mine); },
        keepHere: wallet => { saveWalletReference(wallet); }, renameHere: (id, label) => { renameSavedCredential(id, label); }, removeHere: id => { removeSavedCredential(id); },
        select: ecosystem => beginWalletSelection(ecosystem)(), connect: ecosystems => latest.current.shell.connect(ecosystems),
        activate: entry => { const now = latest.current; return activateWallet(entry, { evm: now.evm, solana: now.solana, solanaChain: connectionSolanaChain(now.workflow.nodes.map(node => node.chainId), now.solana.walletChain) }); },
        disconnect: ecosystem => { if (ecosystem === 'evm') latest.current.evm.reset(); else void latest.current.solana.disconnect(); },
      },
      plans: () => latest.current.shell.plans, language: value => setLanguage(value), theme: selectTheme,
      // The read a plan is kept after (`keep`, `state/saved-workflows.ts`): only the server knows which wallets this browser may act for.
      verified: async (owner, id) => { const held = await openWorkflow(owner, id); return held.ok || held.code === 'WORKFLOW_NOT_FOUND' ? true : held.code === 'WALLET_SESSION_REQUIRED' ? false : null; },
    });
    /** `over`: told when an answer says that the browser is signed in to another account. */
    const readersFor = (mine: string | null, over: () => void): AccountReaders => ({ recipients: async () => { const read = await loadSavedRecipients({ ifStale: true, scope: mine }); if (read.code === 'ACCOUNT_SESSION_CHANGED') over(); return read; }, bound: owner => boundPlans(owner), language: latest.current.language, theme: readTheme,
      several: () => Boolean(latest.current.evm.account && latest.current.solana.session), funds: () => !latest.current.addFunds ? undefined : mine ? 'OFFERED' : 'SIGNED_OUT',
      lastSwap: owner => readLastSwap(owner.address, { snapshot: (address, cursor) => dashboardSnapshot(address, cursor, AbortSignal.timeout(ACTIVITY_WAIT_MS)), detail: (address, runId) => dashboardRunDetail(address, runId, AbortSignal.timeout(ACTIVITY_WAIT_MS)), workflowSwap: address => lastWorkflowSwap(address, AbortSignal.timeout(ACTIVITY_WAIT_MS)) }),
      wallets: async withBitcoin => {
        await until(() => !latest.current.evm.restoring && !latest.current.solana.restoring);
        const read = mine ? await readAccount(withBitcoin, mine) : null, account = typeof read === 'string' ? null : read, known = account ?? accountHeld();
        if (read === 'ACCOUNT_SESSION_CHANGED') over();
        return { list: personal(known, withBitcoin), managed: Boolean(known?.availability.accounts && known.availability.managedWallets), unread: mine !== null && (!account || withBitcoin && heldNow.current.bitcoinUnread === true) };
      },
      plans: async () => { await until(() => !latest.current.shell.plans.loading); return latest.current.shell.plans; } });
    const act = async (id: string, write: AccountWrite, said: Language, mine: string | null, of: string): Promise<AccountOutcome> => {
      const outcome = await runAccountWrite(id, write, portsFor(mine), said);
      remember(outcome.last, of);
      return outcome;
    };
    return {
      verify: async ({ owner, canvas }: PlanVerification, mounted: () => boolean) => {
        const same = () => { const now = latest.current.shell.plans.canvas; return mounted() && now.id === canvas && now.owner !== null && planOwnerKey(now.owner) === planOwnerKey(owner); };
        return same() && await latest.current.shell.verify?.(owner, same).catch(() => false) === true && same();
      },
      press: async ({ proposalId, card }: AccountCardRecord, said: Language): Promise<AccountOutcome> => card.kind !== 'CONFIRM' ? { status: 'CANCELLED', text: '', recall: '', card: null } : act(proposalId, card.write, said, latest.current.scope, latest.current.here),
      answer: async (ask: AccountAsk, context: AccountAskContext, picked?: string): Promise<AccountAnswer> => {
        const { here: of, scope: mine } = latest.current, area = areaOf(ask.area);
        // The choice was made: what it listed is no longer what a number counts in.
        if (picked && area && remembered().listed?.[area]?.whole === false) remember({ listed: { ...remembered().listed, [area]: undefined } });
        let over = false;
        const facts = await accountFacts(ask, context, readersFor(mine, () => { over = true; }), lastNow(context.words));
        // Nothing of the account that is signed in now is shown as this page's.
        if (over) { dropped('ACCOUNT_SESSION_CHANGED'); return { text: accountProblem('ACCOUNT_SESSION_CHANGED', context.language)!, recall: ACCOUNT_RECALL.REFUSED, card: null }; }
        const decided = resolveAccountAsk(ask, facts, context.language, picked);
        if (area) remember(shownIn(area, decided, facts, remembered().listed), of, { [area]: context.words.at(-1) });
        if (decided.kind !== 'DO') {
          // A button that saves the plan on the Canvas first would never work while its wallet is not verified here: that is said, and the button says what is lost.
          const { card } = decided, { id, owner } = facts.plans.canvas, write = card?.kind === 'CONFIRM' && 'leaves' in card.write && card.write.leaves.as === 'KEPT' ? card.write : null;
          return write && owner && await portsFor(mine).verified(owner, id).catch(() => null) === false
            ? { text: canvasUnverified(owner.address, context.language), recall: decided.recall, card: { kind: 'CONFIRM', write: { ...write, leaves: { as: 'LOST' } } } } : { text: decided.text, recall: decided.recall, card, ...'options' in decided && decided.options ? { options: decided.options } : {} };
        }
        const outcome = await act(context.id, decided.write, context.language, mine, of);
        // Nobody knows whether it was done: the same change waits on a card, under the same id, and pressing it reads what is there before it writes.
        return { text: outcome.text, recall: outcome.recall, card: outcome.status === 'UNKNOWN' ? { kind: 'CONFIRM', write: decided.write } : outcome.card, ...outcome.left ? { left: true as const } : {} };
      },
      read: (area: 'RECIPIENTS' | 'WALLETS' | 'PLANS' | 'ACTIVITY') => {
        const { scope: mine } = latest.current, now = savedRecipientsSnapshot();
        if (area === 'RECIPIENTS' && (now.status === 'IDLE' || now.scope !== mine)) void loadSavedRecipients({ ifStale: true, scope: mine });
        if (area === 'WALLETS' && mine && !accountHeld()) void readAccount(true, mine);
      },
      navigate: (path: string) => latest.current.shell.navigate(path),
    };
  }, []);
  // The device's references are read by `listed` itself; subscribing draws the list again when they change.
  void credentials;
  const mine = held.scope === scope ? held : null;
  // The contacts of this page are in the same store as those of the pages, which read whichever account is signed in. A card draws only a list that was proven to be this account's: the one there, or the
  // last that was while another read is in its place. Once the list is gone, so is that one.
  const proven = recipients.scope === scope;
  if (proven) contacts.current = recipients; else if (!recipients.recipients.length) contacts.current = null;
  const own = proven || !recipients.recipients.length ? recipients : contacts.current?.scope === scope ? contacts.current : NO_CONTACTS;
  // The wallets are put together only when a card draws them: the shell renders far more often than that.
  return { ...actions, view: { recipients: own, get wallets() { return personal(mine?.account ?? null, true); }, plans: shell.plans, several: Boolean(evm.account && solana.session), notifications: shell.notifications } };
}

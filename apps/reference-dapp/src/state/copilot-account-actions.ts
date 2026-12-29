// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: does what `domain/account-actions.ts` decided, with the client functions the pages of the account already use and nothing else, and says what became of it only
 * after they answered.
 *
 *   one at a time   a change is asked for under one id (its card's, or its message's). A second press while it runs joins it, and one after it was done answers with what was done
 *   not twice       when the answer never came, nobody knows whether it was done: what the service holds now is read first, and only what is missing is written
 *   whose           everything asked of the account names the one the page was loaded for, and the server compares it with the session before it reads or writes (`accounts/account-scope.ts`); a plan is
 *                   written under the wallet it was found in, or not at all
 */
import type { HistoryDisposition } from '@defi-workflow-engine/cloud-runtime';
import { say } from '../automations/expression';
import { accountMessage } from '../components/account/account-messages';
import type { useWalletProof } from '../components/wallet-proof';
import type { AccountCard, AccountFacts, AccountWrite, PlanLeft, PlanOwner } from '../domain/account-actions';
import { planOwnerKey } from '../domain/account-actions';
import { ACCOUNT_RECALL, accountDone, accountProblem, accountRecall } from '../domain/account-action-text';
import { walletCredentialId } from '../domain/credentials';
import type { OwnerWorkflow, WorkflowOwner } from '../domain/saved-workflow';
import { recipientLabelKey, type SavedRecipientView } from '../domain/saved-recipients';
import type { ActiveWallet, WalletInventoryEntry } from '../domain/wallet-inventory';
import type { Language } from '../i18n/language';
import { translate } from '../i18n/translate';
import type { WalletEcosystem } from '../wallet/wallet-registry';
import type { ConnectedWallet } from './wallet-connection';
import type { ActivationOutcome } from './wallet-activation';
import type { changeRecipientAddress, removeRecipientReference, renameRecipientReference, SavedRecipientsState, saveRecipientReference } from './saved-recipients-store';
import type { PlanOutcome } from './saved-workflows';

/** The person's plans as the workspace shell holds them (`components/app-shell.tsx`), and what may be done with them. */
export type PlanShell = {
  /** Whose plans the Saved plans page lists: the wallet of the selector. */ readonly owner: WorkflowOwner | null; readonly items: readonly OwnerWorkflow[] | null; readonly error: string | null; readonly loading: boolean;
  readonly opening: AccountFacts['plans']['opening']; readonly canvas: AccountFacts['plans']['canvas'];
  save(name: string): Promise<PlanOutcome>; rename(owner: PlanOwner, id: string, name: string): Promise<PlanOutcome>; /** The name shown of a plan nobody saved. */ name(name: string): void;
  copy(owner: PlanOwner, id: string | null, name: string, copyId: string): Promise<PlanOutcome>; /** Whether what is on the Canvas is now in Saved plans. */ keep(): Promise<boolean>; open(owner: PlanOwner, id: string): Promise<boolean>;
  /** Has the Editor press its own Simulate for the plan shown. */ prepare(id: string): void; startNew(): void; change(owner: PlanOwner, id: string, action: 'ARCHIVE' | 'DELETE'): Promise<HistoryDisposition | { readonly ok: false; readonly code: 'WALLET_CHANGED' }>;
};
/** What the shell gives for the person's account beside its plans (`useCopilotAccount`). */
export type AccountShell = {
  readonly plans: PlanShell; connect(ecosystems?: readonly WalletEcosystem[]): Promise<ConnectedWallet | null>; navigate(path: string): void;
  /** Proves the wallet of the plan on the Canvas, with the page's own mechanism, while `current` holds. */ readonly verify?: (owner: PlanOwner, current: () => boolean) => Promise<boolean>;
  /** The wallet the page's Telegram connection acts for, as My account reads it. */ readonly notifications: { readonly owner: WorkflowOwner | null; readonly proof: ReturnType<typeof useWalletProof>; readonly restoring: boolean };
};
type Failed = { readonly ok: false; readonly code: string };
/** Why the account of this page was not read: the browser is signed in to another one, or to none, or nobody answered. */
export type AccountUnread = 'ACCOUNT_SESSION_CHANGED' | 'ACCOUNT_SESSION_REQUIRED' | 'ACCOUNT_UNCHECKED';
/** The client functions behind each change. Every one exists on a page of the account; none of them signs. Those of the account act for the one this page was loaded for, or refuse. */
export type AccountPorts = {
  readonly recipients: { read(): Promise<SavedRecipientsState>; readonly save: typeof saveRecipientReference; readonly rename: typeof renameRecipientReference; readonly remove: typeof removeRecipientReference; readonly change: typeof changeRecipientAddress };
  readonly wallets: {
    /** The entry as the page lists it now. One the account was not read for yet has another key, so its address finds it too. */ find(key: string, ecosystem: WalletEcosystem, address: string): WalletInventoryEntry | null; /** All of them, once the account was read again, or why it was not. `kept`: about one the account keeps, which a page that is signed out cannot tell. */ read(kept: boolean): Promise<readonly WalletInventoryEntry[] | AccountUnread>;
    rename(accountId: string, label: string): Promise<{ readonly ok: true } | Failed>; remove(accountId: string): Promise<{ readonly ok: true } | Failed>; /** The list on every page is read again. */ changed(): void;
    keepHere(wallet: ActiveWallet): void; renameHere(savedId: string, label: string): void; removeHere(savedId: string): void;
    select(ecosystem: WalletEcosystem): void; activate(entry: WalletInventoryEntry): Promise<ActivationOutcome>; connect(ecosystems?: readonly WalletEcosystem[]): Promise<ConnectedWallet | null>; disconnect(ecosystem: WalletEcosystem): void };
  plans(): PlanShell; /** Whether the server lets this page act for the wallet a plan belongs to: false when that wallet has to be verified first, null when nobody answered. */ verified(owner: PlanOwner, id: string): Promise<boolean | null>;
  language(value: Language): void; theme(value: 'light' | 'dark'): void;
};
/** `CANCELLED`: the person closed what the button opened, so there is nothing to say. `card`: what to show under the message. `left`: this conversation is not the one on screen any more. */
export type AccountOutcome = { readonly status: 'DONE' | 'FAILED' | 'UNKNOWN' | 'CANCELLED'; readonly text: string; readonly recall: string; readonly card: AccountCard | null; readonly last?: NonNullable<AccountFacts['last']>; readonly left?: true;
  /** The plan on the Canvas waits only for its wallet to be verified: what is verified, for which plan. The person asks for it; nothing here signs. */ readonly verify?: PlanVerification };
export type PlanVerification = { readonly owner: PlanOwner; readonly canvas: string };

// ── One change ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type About = { readonly wallet?: string | null; readonly already?: boolean; readonly connected?: string; readonly provider?: string; readonly address?: string; readonly existing?: string };
type Result = ({ readonly status: 'DONE' } | { readonly status: 'FAILED'; readonly code: string } | { readonly status: 'UNKNOWN' } | { readonly status: 'CANCELLED' }) & { readonly about?: About; readonly card?: AccountCard; readonly last?: NonNullable<AccountFacts['last']>; readonly left?: true; readonly verify?: PlanVerification };
const DONE: Result = { status: 'DONE' }, failed = (code: string, about?: About, card?: AccountCard): Result => ({ status: 'FAILED', code, ...about ? { about } : {}, ...card ? { card } : {} });
/** Codes after which the service may have done it all the same: the request ended without its answer. */
const UNANSWERED: ReadonlySet<string> = new Set(['RECIPIENTS_REQUEST_FAILED', 'ACCOUNTS_UNAVAILABLE', 'ACCOUNT_REQUEST_FAILED', 'WORKFLOW_UNAVAILABLE']);
/** The browser is signed in to another account than this page's, or to none: what the page held of its account is dropped with it (`state/copilot-account.ts`). */
export const SESSION_OVER: ReadonlySet<string> = new Set(['ACCOUNT_SESSION_CHANGED', 'ACCOUNT_SESSION_REQUIRED', 'ACCOUNT_NOT_FOUND']);
/** What a refusal amounts to. `check`: whether what was asked is there now (null: it could not be read). */
async function refusal(code: string, check: () => Promise<boolean | null>, about?: About, card?: AccountCard): Promise<Result> {
  if (!UNANSWERED.has(code)) return failed(code, about, card);
  const there = await check().catch(() => null);
  return there ? DONE : there === false ? failed(code, about, card) : { status: 'UNKNOWN' };
}
const short = (address: string): string => `${address.slice(0, 6)}…${address.slice(-4)}`;
const shownContact = (id: string): AccountCard => ({ kind: 'LIST', area: 'RECIPIENTS', only: [id] });

async function recipient(write: Extract<AccountWrite, { readonly op: `RECIPIENT_${string}` }>, { recipients }: AccountPorts, again: boolean): Promise<Result> {
  const list = async (): Promise<readonly SavedRecipientView[] | null> => { const read = await recipients.read(); return read.status === 'READY' ? read.recipients : null; };
  const looks = (test: (found: readonly SavedRecipientView[]) => boolean) => async () => { const found = await list(); return found && test(found); };
  const named = (label: string) => (item: SavedRecipientView) => recipientLabelKey(item.label) === recipientLabelKey(label);
  if (write.op === 'RECIPIENT_SAVE') {
    const here = (item: SavedRecipientView) => item.ecosystem === write.ecosystem && item.address === write.address, there = looks(found => found.some(item => here(item) && named(write.label)(item)));
    if (again && await there()) return DONE;
    const result = await recipients.save({ label: write.label, address: write.address, ecosystem: write.ecosystem });
    if (result.ok) return { status: 'DONE', last: { recipient: result.value.id } };
    // The address is there: as it was asked for, or under a name of theirs that stays.
    if (result.existing) return named(write.label)(result.existing) ? { status: 'DONE', about: { already: true }, last: { recipient: result.existing.id } } : failed(result.code, { existing: result.existing.label }, shownContact(result.existing.id));
    return refusal(result.code, there);
  }
  if (write.op === 'RECIPIENT_RENAME') {
    const there = looks(found => found.some(item => item.id === write.id && item.label === write.label));
    if (again && await there()) return { ...DONE, last: { recipient: write.id } };
    const result = await recipients.rename(write.id, write.label);
    return result.ok ? { status: 'DONE', last: { recipient: write.id } } : refusal(result.code, there);
  }
  if (write.op === 'RECIPIENT_CHANGE_ADDRESS') {
    // The store reads what is there before it writes, so pressing again goes on from where it stopped.
    const result = await recipients.change({ id: write.id, label: write.label, address: write.address });
    // Renamed since the card was shown: it is said by the name it has now.
    if (result.ok) return { status: 'DONE', about: { existing: result.value.label }, last: { recipient: result.value.id } };
    const { code, existing } = result, done = await refusal(code, looks(found => found.some(item => item.address === write.address && named(write.label)(item))), existing ? { existing: existing.label } : undefined, existing ? shownContact(existing.id) : undefined);
    // It stopped between its steps: the new address is there under the name it carries meanwhile, and no other message may say that nothing changed.
    return done.status === 'FAILED' && existing && code !== 'RECIPIENT_EXISTS' ? failed('RECIPIENT_HALF_CHANGED', { existing: existing.label }, SESSION_OVER.has(code) ? undefined : shownContact(existing.id)) : done;
  }
  const result = await recipients.remove(write.id);
  if (!result.ok && result.code === 'RECIPIENT_NOT_FOUND') {
    // A change of address keeps the name on a new record: the one this card was about is gone, and whom the person knows by that name is still saved.
    const held = (await list())?.find(item => item.id !== write.id && named(write.label)(item));
    return held ? failed(result.code, undefined, shownContact(held.id)) : DONE;
  }
  return result.ok ? DONE : refusal(result.code, looks(found => !found.some(item => item.id === write.id)));
}

async function wallet(write: Extract<AccountWrite, { readonly op: `WALLET_${string}` }>, { wallets }: AccountPorts, again: boolean): Promise<Result> {
  if (write.op === 'WALLET_CONNECT' && write.key === null) {
    const connected = await wallets.connect(write.ecosystem ? [write.ecosystem === 'EVM' ? 'evm' : 'solana'] : undefined);
    return connected ? { status: 'DONE', about: { connected: `${connected.providerName} ${short(connected.address)}` } } : { status: 'CANCELLED' };
  }
  const address = write.address!, now = () => wallets.find(write.key!, address.startsWith('0x') ? 'evm' : 'solana', address);
  let entry = now();
  // A card that came back with its conversation can be pressed before the account was read here. What the account keeps under this address is read first: a change made only on this device would be said
  // to be made in the account.
  if (!entry?.account && (write.op === 'WALLET_RENAME' || write.op === 'WALLET_REMOVE' && !write.device)) {
    const read = await wallets.read(write.op === 'WALLET_REMOVE' || write.key.startsWith('account:')).catch((): AccountUnread => 'ACCOUNT_UNCHECKED');
    if (typeof read === 'string') return failed(read);
    entry = now();
  }
  /** Whether the account now holds what was asked; null: it could not be read. */
  const reads = (test: (list: readonly WalletInventoryEntry[]) => boolean) => async () => { const read = await wallets.read(true); return typeof read === 'string' ? null : test(read); };
  if (!entry) return again && write.op === 'WALLET_REMOVE' ? DONE : failed('WALLET_GONE');
  const last = { wallet: entry.key };
  if (write.op === 'WALLET_SELECT' || write.op === 'WALLET_CONNECT') {
    if (!entry.active) {
      if (write.op === 'WALLET_SELECT') return failed('WALLET_GONE');
      const result = await wallets.activate(entry);
      if (!result.ok) return failed(`WALLET_${result.code}`, { provider: result.providerName, ...'address' in result ? { address: result.address } : {} });
    }
    wallets.select(entry.ecosystem);
    return { status: 'DONE', last, about: { connected: `${entry.label} ${short(entry.address)}` } };
  }
  const { account, saved, active } = entry;
  if (write.op === 'WALLET_RENAME') {
    if (account) {
      const there = reads(list => list.some(item => item.account?.id === account.id && item.account.label === write.label));
      if (!again || !await there().catch(() => null)) {
        const result = await wallets.rename(account.id, write.label).catch((): Failed => ({ ok: false, code: 'ACCOUNTS_UNAVAILABLE' }));
        if (!result.ok) return refusal(result.code, there);
      }
      wallets.changed();
    }
    // The account's name is the one shown; this device's own reference follows it, as on the Wallets page. One that is only connected is kept here first: its name has nowhere else to be.
    if (!account && !saved && active) wallets.keepHere(active);
    const reference = saved?.id ?? (!account && active ? walletCredentialId(active.ecosystem, active.providerKey, active.address) : null);
    try { if (reference) wallets.renameHere(reference, write.label); } catch { if (!account) return failed('ACCOUNT_WALLET_LABEL_INVALID'); }
    return { status: 'DONE', last };
  }
  // Not in the account any more, as it was just read: what is left of it here goes too.
  if (!write.device && account) {
    if (account.origin !== 'external') return failed('ACCOUNT_WALLET_MANAGED_KEPT');
    const result = await wallets.remove(account.id).catch((): Failed => ({ ok: false, code: 'ACCOUNTS_UNAVAILABLE' }));
    if (!result.ok && result.code !== 'ACCOUNT_WALLET_NOT_FOUND') return refusal(result.code, reads(list => !list.some(item => item.account?.id === account.id)));
    wallets.changed();
  }
  if (active) wallets.disconnect(entry.ecosystem);
  if (saved) wallets.removeHere(saved.id);
  return DONE;
}

/** P05: the wallet of the plan on the Canvas is not verified here. It is verified from the same card, and the same change is then asked again. */
const unverified = (owner: PlanOwner, canvas: string): Result => ({ ...failed('CANVAS_WALLET_UNVERIFIED', { address: owner.address }), verify: { owner, canvas } });
/** Saves what is on the Canvas before another plan takes its place, or says why nothing was opened. What the button said is what is done: a plan that became unfinished since is not lost to it. */
async function clearCanvas(leaves: PlanLeft, plans: PlanShell, verified: AccountPorts['verified']): Promise<Result | null> {
  if (plans.opening === 'POSITION_WORKFLOW_EXECUTING') return failed(plans.opening);
  if (leaves.as === 'NOTHING' && plans.opening) return failed('CANVAS_CHANGED');
  if (!plans.canvas.steps) return null;
  const kept = await plans.keep().catch(() => false);
  // One that ran to its end is kept beside its record when it can be, as the chat always did; its record stays either way.
  if (kept || leaves.as !== 'KEPT') return null;
  // Pressing again would never save it while its wallet is not verified here: where that is done is said, and the page that does it for the wallet it lists is one press away.
  const { owner, id } = plans.canvas;
  return owner && await verified(owner, id).catch(() => null) === false ? unverified(owner, id) : failed('WORKFLOW_NOT_KEPT');
}
/** Why the plan on the Canvas cannot be kept, and where its wallet is verified. */
export const canvasUnverified = (address: string, language: Language): string => say(language, `The plan on the Canvas stays open. It cannot be saved until wallet ${short(address)} is verified: press “Save plan” on the Canvas.`,
  `O plano no Canvas continua aberto. Ele só pode ser salvo depois que a carteira ${short(address)} for verificada: toque em “Salvar plano” no Canvas.`);
/** The same, where the wallet can be verified from the card that says it. */
export const canvasVerifiable = (address: string, language: Language): string => say(language, `The plan stays on the Canvas. To save it, verify wallet ${short(address)}: you sign a message, and no funds move.`,
  `O plano continua no Canvas. Para salvar, verifique a carteira ${short(address)}: você assina uma mensagem e nenhum valor é movido.`);
async function plan(write: Extract<AccountWrite, { readonly op: `PLAN_${string}` }>, id: string, ports: AccountPorts, again: boolean): Promise<Result> {
  const plans = ports.plans();
  /** The wallet it went to, when that is not the one whose plans the page lists. */
  const elsewhere = (owner: PlanOwner | null) => ({ wallet: owner && plans.owner && planOwnerKey(plans.owner) !== planOwnerKey(owner) ? short(owner.address) : null });
  const outcome = (result: PlanOutcome, owner: PlanOwner | null): Result => result.ok ? { status: 'DONE', last: { plan: result.id }, about: elsewhere(owner) } : result.code === 'WORKFLOW_UNAVAILABLE' ? { status: 'UNKNOWN' }
    // The Canvas's own wallet is verified from the card. Saved plans verifies the wallet it lists.
    : result.code === 'WALLET_SESSION_REQUIRED' && owner && plans.canvas.owner && planOwnerKey(owner) === planOwnerKey(plans.canvas.owner) ? unverified(owner, plans.canvas.id)
    : result.code === 'WALLET_SESSION_REQUIRED' && owner && elsewhere(owner).wallet ? failed('CANVAS_WALLET_UNVERIFIED', { address: owner.address }) : failed(result.code, undefined, result.code === 'WALLET_SESSION_REQUIRED' ? { kind: 'PAGE', page: 'SAVED_PLANS' } : undefined);
  switch (write.op) {
    // Each of these reads the stored plan before it writes (`state/saved-workflows.ts`), so pressing again writes only what is missing.
    case 'PLAN_SAVE': return plans.canvas.id === write.id ? outcome(await plans.save(write.name), plans.canvas.owner) : failed('CANVAS_CHANGED');
    case 'PLAN_RENAME': {
      if (write.stored && write.owner) return outcome(await plans.rename(write.owner, write.id, write.name), write.owner);
      if (plans.canvas.id !== write.id) return failed('CANVAS_CHANGED');
      plans.name(write.name);
      return DONE;
    }
    // A copy of what is on the Canvas is of the plan the card named, and of no other one opened since.
    case 'PLAN_DUPLICATE': return write.id === null && plans.canvas.id !== write.canvas ? failed('CANVAS_CHANGED') : write.id === null && !plans.canvas.steps ? failed('WORKFLOW_EMPTY') : outcome(await plans.copy(write.owner, write.id, write.name, `workflow-${id}`), write.owner);
    case 'PLAN_ARCHIVE': case 'PLAN_DELETE': {
      const result = await plans.change(write.owner, write.id, write.op === 'PLAN_ARCHIVE' ? 'ARCHIVE' : 'DELETE').catch(() => null);
      return !result ? { status: 'UNKNOWN' } : result.ok ? result.disposition === 'VISIBLE' ? failed('HISTORY_READ_ONLY') : DONE : again && result.code === 'RUN_NOT_FOUND' ? DONE : failed(result.code === 'RUN_NOT_FOUND' ? 'WORKFLOW_NOT_FOUND' : result.code);
    }
    case 'PLAN_NEW': case 'PLAN_OPEN': case 'PLAN_PREPARE': {
      const there = write.op !== 'PLAN_NEW' && plans.canvas.id === write.id && plans.canvas.steps > 0;
      if (!there) {
        const refused = await clearCanvas(write.leaves, plans, ports.verified);
        // It cannot be kept for a reason nothing here can mend (another wallet ran it, the service refused it): pressing again would only say so again, so the other way on is offered with what it loses.
        if (refused) return refused.status === 'FAILED' && refused.code === 'WORKFLOW_NOT_KEPT' ? { ...refused, card: { kind: 'CONFIRM', write: { ...write, leaves: { as: 'LOST' } } } } : refused;
        // The plans are read again after a save: what the shell offers now, never what it offered before it.
        const now = ports.plans();
        if (write.op === 'PLAN_NEW') { now.startNew(); return { status: 'DONE', left: true }; }
        if (!await now.open(write.owner, write.id).catch(() => false)) return failed('WORKFLOW_NOT_OPENED');
      }
      if (write.op === 'PLAN_PREPARE') plans.prepare(write.id);
      return { status: 'DONE', last: { plan: write.id } };
    }
  }
}
async function perform(write: AccountWrite, id: string, ports: AccountPorts, again: boolean): Promise<Result> {
  switch (write.op) {
    case 'LANGUAGE': ports.language(write.value); return DONE;
    case 'THEME': ports.theme(write.value); return DONE;
    case 'RECIPIENT_SAVE': case 'RECIPIENT_RENAME': case 'RECIPIENT_CHANGE_ADDRESS': case 'RECIPIENT_REMOVE': return recipient(write, ports, again);
    case 'WALLET_SELECT': case 'WALLET_RENAME': case 'WALLET_REMOVE': case 'WALLET_CONNECT': return wallet(write, ports, again);
    default: return plan(write, id, ports, again);
  }
}

// ── What is running and what is done ─────────────────────────────────────────────────────────────────────────────────────────────────────
const KEPT = 200;
const running = new Map<string, Promise<AccountOutcome>>(), finished = new Map<string, AccountOutcome>(), unsure = new Set<string>();
/** What an answer is kept under: the id and the change itself, whatever the order its fields were read back in. One id with another change was never answered. */
const actOf = (id: string, write: AccountWrite): string => `${id} ${JSON.stringify(write, (_, value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value)}`;
const bound = (ids: { readonly size: number; keys(): Iterator<string>; delete(id: string): boolean }) => { if (ids.size > KEPT) { const first = ids.keys().next(); if (!first.done) ids.delete(first.value); } };
/** Test seam: a fresh page. */
export function forgetAccountWrites(): void { running.clear(); finished.clear(); unsure.clear(); }
/** Does one change under its id and says what became of it in `language`. The same id never does it twice: see the head of this file. */
export function runAccountWrite(id: string, write: AccountWrite, ports: AccountPorts, language: Language): Promise<AccountOutcome> {
  const act = actOf(id, write), before = finished.get(act) ?? running.get(act);
  if (before) return Promise.resolve(before);
  const work = perform(write, id, ports, unsure.has(act)).catch((): Result => ({ status: 'UNKNOWN' })).then((result): AccountOutcome => {
    const { about = {}, status } = result, extra = { card: result.card ?? null, ...result.last ? { last: result.last } : {}, ...result.left ? { left: true as const } : {}, ...result.verify ? { verify: result.verify } : {} };
    if (status === 'DONE') { const outcome = { status, text: accountDone(write, language, about), recall: accountRecall(write), ...extra }; unsure.delete(act); finished.set(act, outcome); bound(finished); return outcome; }
    if (status === 'UNKNOWN') { unsure.add(act); bound(unsure); return { status, text: accountProblem('CHANGE_UNCONFIRMED', language)!, recall: ACCOUNT_RECALL.UNKNOWN, ...extra }; }
    return status === 'CANCELLED' ? { status, text: '', recall: '', ...extra } : { status, text: result.code === 'CANVAS_WALLET_UNVERIFIED' ? result.verify ? canvasVerifiable(about.address ?? '', language) : canvasUnverified(about.address ?? '', language) : accountProblem(result.code, language, about) ?? translate(language, accountMessage(result.code)), recall: ACCOUNT_RECALL.FAILED, ...extra };
  }).finally(() => { running.delete(act); });
  running.set(act, work);
  return work;
}

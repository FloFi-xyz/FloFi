// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what a person may ask FloFi, in their own words, to do with their account: the saved contacts, the wallets, the saved plans, notifications, preferences, the
 * activity, and the pages of the app. A model names the operation in closed fields and learns nothing back; FloFi, where the person is, finds what it is about, decides whether it runs at once, needs
 * the button of a card or needs an answer, and does it with the services its own pages use (`state/copilot-account-actions.ts`).
 *
 *   the tools' arguments  ->  readAccountCall   an ask in closed fields, or which field is wrong
 *   an ask and the facts  ->  resolveAccountAsk DO (at once) | CARD (one button) | SHOW | ASK | REFUSED
 *
 * The model never sees what is resolved here, and never sends what FloFi can check: a contact comes back as the marker its name left with, or as the name the person wrote; an address must be in the
 * person's own words, and it is their spelling that is checked, never the model's. A name that fits only partly is a question with a button. Nothing here signs or moves funds: a key, a sign-in method
 * and deleting the account are pages, never operations. Pure: no I/O, no clock.
 */
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { Language } from '../i18n/language';
import { networkCatalog, OFFICIAL_CATALOG_CHAINS } from './asset-catalogs';
import { PINNED_ASSET_CATALOGS } from './asset-identity';
import { keyShapedLabel, ecosystemOfAddress, matchSavedRecipients, recipientLabelKey, reservedRecipientLabel, savedRecipientAddress, savedRecipientLabel, SAVED_RECIPIENT_ECOSYSTEMS, SAVED_RECIPIENT_ID, SAVED_RECIPIENT_LIMITS,
  SAVED_RECIPIENT_MARKER, wholeRecipients, type SavedRecipient, type SavedRecipientEcosystem, type SavedRecipientView } from './saved-recipients';
import { credentialLabel, LABEL_MAX } from './credentials';
import { solanaDisplayAsset } from './solana-asset-catalog';
import { ACCOUNT_RECALL, accountText as text } from './account-action-text';
import { answerFunds, FUNDS_AMOUNT, FUNDS_CURRENCIES, FUNDS_DIRECTIONS, FUNDS_METHODS, FUNDS_NETWORKS, FUNDS_RECALL, fundsCardOf, type FundsAsk, type FundsCard } from './funds-ask';
import { RAMP_PROVIDERS } from '../ramp/providers';
import type { WalletInventoryEntry } from './wallet-inventory';
import { figureOfAnother, type WrittenPart } from './written-number';
import { workflowOwner } from './saved-workflow';
import { swapButton, type LastSwap } from './last-swap';

// ── What can be asked ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const RECIPIENT_OPS = ['LIST', 'SAVE', 'RENAME', 'CHANGE_ADDRESS', 'REMOVE'] as const;
export const WALLET_OPS = ['LIST', 'SELECT', 'RENAME', 'REMOVE', 'CONNECT', 'CREATE', 'IMPORT', 'RECEIVE'] as const;
export const PLAN_OPS = ['LIST', 'SAVE', 'OPEN', 'RENAME', 'DUPLICATE', 'ARCHIVE', 'DELETE', 'NEW', 'PREPARE'] as const;
export const NOTIFICATION_OPS = ['STATUS', 'CONNECT_TELEGRAM', 'DISCONNECT_TELEGRAM'] as const;
/** The pages a person can be taken to. What must never be done from a conversation (a key, a sign-in method, deleting the account) is only here. */
export const ACCOUNT_PAGES = ['PORTFOLIO', 'SAVED_PLANS', 'AUTOMATIONS', 'GUARDIANS', 'ASSISTANTS', 'ACTIVITY', 'WALLETS', 'CONTACTS', 'CARDS', 'CREATE_WALLET', 'IMPORT_WALLET', 'EXPORT_KEY', 'SIGN_IN_METHODS', 'PASSKEYS',
  'NOTIFICATIONS', 'PRIVACY_AND_MEMORY', 'SETTINGS', 'DELETE_ACCOUNT', 'SUPPORT', 'DEVELOPERS'] as const;
export type AccountPage = (typeof ACCOUNT_PAGES)[number];
/** Where each one is: an address of the app, or a section of My account (`appv2/account-dialog.ts`). */
export const ACCOUNT_PAGE_AT: Readonly<Record<AccountPage, { readonly path: string } | { readonly section: 'general' | 'account' | 'wallets' | 'history' | 'notifications' | 'support' }>> = Object.freeze({
  PORTFOLIO: { path: '/app/dashboard' }, SAVED_PLANS: { path: '/app/workflows' }, AUTOMATIONS: { path: '/app/automations' }, GUARDIANS: { path: '/app/agents' }, ASSISTANTS: { path: '/app/agents' }, ACTIVITY: { section: 'history' },
  WALLETS: { path: '/app/credentials' }, CONTACTS: { path: '/app/credentials#credentials-recipients' }, CARDS: { path: '/app/credentials#credentials-cards' }, CREATE_WALLET: { path: '/onboarding/wallets?create=1' },
  IMPORT_WALLET: { path: '/app/credentials#import-wallet' }, EXPORT_KEY: { section: 'wallets' }, SIGN_IN_METHODS: { path: '/account/sign-in-methods' }, PASSKEYS: { path: '/app/passkeys' }, NOTIFICATIONS: { section: 'notifications' },
  PRIVACY_AND_MEMORY: { path: '/app/privacy' }, SETTINGS: { section: 'general' }, DELETE_ACCOUNT: { section: 'account' }, SUPPORT: { section: 'support' }, DEVELOPERS: { path: '/developers' } });

/**
 * What an ask is about, never an id. `place`: its number in the list on screen, from 1. `marker`: the number its name left with (`[#2]`), and 0 for the mark without one. `name`: as the person wrote it.
 * `which`: the one shown or open now, or the last one this conversation was about.
 */
export type AccountRef = { readonly place: number } | { readonly marker: number } | { readonly name: string } | { readonly which: 'CURRENT' | 'LAST' };
type Labelled = { readonly ref?: AccountRef; readonly label?: string };
export type AccountAsk =
  /** `ecosystem`: the kind of network the person named for the address, when they did. It is compared with the address, never used to change it. */
  | { readonly area: 'RECIPIENTS'; readonly op: (typeof RECIPIENT_OPS)[number]; readonly address?: string; readonly ecosystem?: SavedRecipientEcosystem } & Labelled
  | { readonly area: 'WALLETS'; readonly op: (typeof WALLET_OPS)[number]; readonly ecosystem?: SavedRecipientEcosystem } & Labelled
  | { readonly area: 'PLANS'; readonly op: (typeof PLAN_OPS)[number] } & Labelled
  | { readonly area: 'NOTIFICATIONS'; readonly op: (typeof NOTIFICATION_OPS)[number] }
  | { readonly area: 'PREFERENCES'; readonly op: 'LANGUAGE'; readonly value: 'EN' | 'PT' } | { readonly area: 'PREFERENCES'; readonly op: 'THEME'; readonly value: 'light' | 'dark' }
  /** REPEAT: their last swap, to be prepared again (`last-swap.ts`). */
  | { readonly area: 'ACTIVITY'; readonly op: 'LIST' | 'REPEAT' }
  | FundsAsk
  | { readonly area: 'PAGE'; readonly page: AccountPage };

/** The tools of a model (`server/copilot-account-tools.ts`), by the names it calls them. */
export const ACCOUNT_TOOL_NAMES = ['manage_recipients', 'manage_wallets', 'manage_plans', 'manage_settings', 'show_activity', 'open_page'] as const;
/** Adding funds with money: offered only where a provider of it is on (`CopilotAgentDeps.funds`), so it is no part of the list above. */
export const FUNDS_TOOL_NAME = 'add_funds';
export type AccountToolName = (typeof ACCOUNT_TOOL_NAMES)[number] | typeof FUNDS_TOOL_NAME;
export const isAccountTool = (name: unknown): name is AccountToolName => name === FUNDS_TOOL_NAME || ACCOUNT_TOOL_NAMES.some(known => known === name);
export const SETTING_OPS = ['TELEGRAM_STATUS', 'CONNECT_TELEGRAM', 'DISCONNECT_TELEGRAM', 'LANGUAGE', 'THEME'] as const;
export const SETTING_VALUES = ['EN', 'PT', 'LIGHT', 'DARK'] as const;
export const ACCOUNT_REF_MAX = 120, PLAN_NAME_MAX = 80, ADDRESS_MAX = 128;

export type AccountCallRead = { readonly ok: true; readonly call: AccountAsk } | { readonly ok: false; readonly code: 'ACCOUNT_CALL_INVALID'; readonly field: string; readonly detail: string };
type Raw = Readonly<Record<string, unknown>>;
const record = (value: unknown): value is Raw => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
class CallError extends Error { readonly field: string; constructor(field: string, detail: string) { super(detail); this.field = field; } }
const wrong = (field: string, detail: string): never => { throw new CallError(field, detail); };
const given = (raw: Raw, field: string): unknown => raw[field] === null || raw[field] === '' ? undefined : raw[field];
function among<T extends string>(raw: Raw, field: string, list: readonly T[]): T | undefined {
  const value = given(raw, field);
  return value === undefined ? undefined : list.find(known => known === value) ?? wrong(field, `use one of ${list.join(', ')}`);
}
const required = <T>(value: T | undefined, field: string, list: readonly string[]): T => value ?? wrong(field, `is missing: use one of ${list.join(', ')}`);
function words(raw: Raw, field: string, max: number): string | undefined {
  const value = given(raw, field);
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > max || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)) return wrong(field, `is text of up to ${max} characters`);
  return value.trim() || undefined;
}
const MARKER = /^\[?#([1-9]\d{0,2})\]?$/;
/** A name, the marker FloFi put in its place, or nothing. */
const namedRef = (name: string): AccountRef => { const marker = MARKER.exec(name); return marker ? { marker: Number(marker[1]) } : name === SAVED_RECIPIENT_MARKER ? { marker: 0 } : { name }; };
function refOf(raw: Raw): AccountRef | undefined {
  const name = words(raw, 'ref', ACCOUNT_REF_MAX), place = given(raw, 'place'), which = among(raw, 'which', ['CURRENT', 'LAST'] as const);
  if ([name, place, which].filter(item => item !== undefined).length > 1) return wrong('ref', 'send only one of ref, place and which');
  if (place !== undefined) return typeof place === 'number' && Number.isInteger(place) && place >= 1 && place <= 100 ? { place } : wrong('place', 'is a whole number from 1 to 100');
  return which ? { which } : name === undefined ? undefined : namedRef(name);
}
const part = <K extends string, T>(key: K, value: T | undefined): { readonly [P in K]?: T } => value === undefined ? {} : { [key]: value } as { readonly [P in K]?: T };

/** The arguments of one account tool in closed fields, or the field that is wrong and why, for the model to send again. What is missing is not an error: FloFi asks the person for it. */
export function readAccountCall(tool: AccountToolName, value: unknown): AccountCallRead {
  try {
    if (value !== undefined && value !== null && !record(value)) return wrong('arguments', 'is an object');
    const raw: Raw = record(value) ? value : {}, ecosystem = () => part('ecosystem', among(raw, 'ecosystem', SAVED_RECIPIENT_ECOSYSTEMS)), op = <T extends string>(list: readonly T[]): T => required(among(raw, 'op', list), 'op', list);
    const named = () => ({ ...part('ref', refOf(raw)), ...part('label', words(raw, 'label', ACCOUNT_REF_MAX)) });
    switch (tool) {
      case 'manage_recipients': {
        const chosen = op(RECIPIENT_OPS), address = words(raw, 'address', ADDRESS_MAX), about = named();
        // To rename, remove or show one by its address is to say which one it is.
        if (address !== undefined && chosen !== 'SAVE' && chosen !== 'CHANGE_ADDRESS') return { ok: true, call: { area: 'RECIPIENTS', op: chosen, ref: about.ref ?? namedRef(address), ...part('label', about.label) } };
        return { ok: true, call: { area: 'RECIPIENTS', op: chosen, ...about, ...part('address', address), ...ecosystem() } };
      }
      case 'manage_wallets': return { ok: true, call: { area: 'WALLETS', op: op(WALLET_OPS), ...named(), ...ecosystem() } };
      case 'manage_plans': return { ok: true, call: { area: 'PLANS', op: op(PLAN_OPS), ...named() } };
      case 'show_activity': return { ok: true, call: { area: 'ACTIVITY', op: among(raw, 'repeat', ['SWAP'] as const) ? 'REPEAT' : 'LIST' } };
      case 'open_page': return { ok: true, call: { area: 'PAGE', page: required(among(raw, 'page', ACCOUNT_PAGES), 'page', ACCOUNT_PAGES) } };
      case 'add_funds': {
        const amount = words(raw, 'amount', 20);
        if (amount !== undefined && !FUNDS_AMOUNT.test(amount)) return wrong('amount', 'is the money they pay as plain digits, such as 1000 or 50.25, or left out');
        return { ok: true, call: { area: 'FUNDS', op: op(FUNDS_DIRECTIONS), ...part('amount', amount), ...part('currency', among(raw, 'currency', FUNDS_CURRENCIES)), ...part('method', among(raw, 'method', FUNDS_METHODS)), ...part('asset', words(raw, 'asset', 20)), ...part('network', among(raw, 'network', FUNDS_NETWORKS)) } };
      }
      case 'manage_settings': {
        const chosen = op(SETTING_OPS);
        if (chosen === 'LANGUAGE') return { ok: true, call: { area: 'PREFERENCES', op: chosen, value: required(among(raw, 'value', ['EN', 'PT'] as const), 'value', ['EN', 'PT']) } };
        if (chosen === 'THEME') return { ok: true, call: { area: 'PREFERENCES', op: chosen, value: required(among(raw, 'value', ['LIGHT', 'DARK'] as const), 'value', ['LIGHT', 'DARK']) === 'DARK' ? 'dark' : 'light' } };
        return { ok: true, call: { area: 'NOTIFICATIONS', op: chosen === 'TELEGRAM_STATUS' ? 'STATUS' : chosen } };
      }
    }
  } catch (cause) { if (cause instanceof CallError) return { ok: false, code: 'ACCOUNT_CALL_INVALID', field: cause.field, detail: `${cause.field} ${cause.message}` }; throw cause; }
}
/** An ask as it travels in a turn's result, read again where it is acted on: the same closed fields, or null. */
export function accountAskOf(value: unknown): AccountAsk | null {
  if (!record(value)) return null;
  const { ref, area, op } = value, name = record(ref) && typeof ref.name === 'string' ? ref.name : undefined, marker = record(ref) && typeof ref.marker === 'number' ? ref.marker : undefined;
  const flat = { ...value, ref: marker === undefined ? name : marker ? `[#${marker}]` : SAVED_RECIPIENT_MARKER, place: record(ref) ? ref.place : undefined, which: record(ref) ? ref.which : undefined };
  const read = area === 'RECIPIENTS' ? readAccountCall('manage_recipients', flat) : area === 'WALLETS' ? readAccountCall('manage_wallets', flat) : area === 'PLANS' ? readAccountCall('manage_plans', flat) : area === 'ACTIVITY' ? readAccountCall('show_activity', op === 'REPEAT' ? { repeat: 'SWAP' } : {})
    : area === 'PAGE' ? readAccountCall('open_page', flat) : area === 'FUNDS' ? readAccountCall(FUNDS_TOOL_NAME, flat) : area === 'NOTIFICATIONS' ? readAccountCall('manage_settings', { op: op === 'STATUS' ? 'TELEGRAM_STATUS' : op }) : area === 'PREFERENCES' && typeof value.value === 'string' ? readAccountCall('manage_settings', { op, value: value.value.toUpperCase() }) : null;
  return read?.ok && read.call.area === area && (!('op' in read.call) || read.call.op === op) ? read.call : null;
}

// ── What is known where the person is ────────────────────────────────────────────────────────────────────────────────────────────────────
/** Whose plans are read or written: one wallet, as `workflowOwner` writes it. */
export type PlanOwner = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
export const planOwnerKey = ({ namespace, address }: PlanOwner): string => `${namespace}:${address}`;
export type OwnWallet = { readonly key: string; readonly ecosystem: SavedRecipientEcosystem; readonly address: string; readonly label: string; readonly provider: string;
  /** Connected in this page now, and the one the page shows. */ readonly connected: boolean; readonly shown: boolean;
  /** Where FloFi keeps it: the account (`managed`: FloFi's provider holds it for them, so it stays) and this device. Neither: only connected. */ readonly accountId: string | null; readonly managed: boolean; readonly savedId: string | null };
type ListedArea = 'RECIPIENTS' | 'WALLETS' | 'PLANS';
/** What the person was shown last to count in: the ids in the order they were drawn. `whole`: the whole list, whose card is drawn again when it changes. */
export type Listed = { readonly ids: readonly string[]; readonly whole: boolean };
export type AccountFacts = {
  /** What the person wrote in this conversation, as they wrote it, the latest last. An address and a new name must be in it. */ readonly words: readonly string[];
  /** The contacts whose names this conversation masked, in the order of their markers (`CopilotConversation.recipientMasks`). */ readonly masks: readonly SavedRecipient[];
  /** The one this conversation was last about, in each area. `stale`: the person has written about something else since, so "it" may be of that, and is asked about. */
  readonly last?: { readonly recipient?: string | undefined; readonly wallet?: string | undefined; readonly plan?: string | undefined; readonly stale?: readonly ListedArea[]; readonly listed?: { readonly [A in ListedArea]?: Listed | undefined } };
  readonly language: Language; readonly theme: 'light' | 'dark';
  readonly recipients: { readonly state: 'READY' | 'SIGNED_OUT' | 'UNAVAILABLE' | 'UNREAD'; readonly list: readonly SavedRecipientView[] };
  /** `managed`: this deployment creates and imports wallets. `unread`: the account's own could not be read, so the list may miss some. */
  readonly wallets: { readonly list: readonly OwnWallet[]; readonly managed: boolean; readonly unread: boolean };
  readonly plans: { readonly state: 'READY' | 'NO_WALLET' | 'VERIFY' | 'UNREAD'; /** Whose they are, and whether another wallet is connected too: the list then says which one it read. */ readonly owner: PlanOwner | null; readonly several: boolean;
    readonly list: readonly { readonly id: string; readonly name: string | null; readonly updatedAt: string }[];
    /** The automations that run each plan, by the plan's id. Null: not read, so none is claimed. */ readonly bound: Readonly<Record<string, readonly string[]>> | null;
    readonly canvas: { readonly id: string; /** Null: nobody named it. */ readonly name: string | null; readonly steps: number; readonly settingUp: boolean; readonly incomplete: boolean; /** Null: the saved plans of its wallet were not read, so nobody may say either. */ readonly saved: boolean | null; readonly owner: PlanOwner | null };
    /** Why another plan cannot take the place of the one on the Canvas now (`openingRefusal`), or null. */ readonly opening: 'POSITION_WORKFLOW_EXECUTING' | 'GUARDIAN_PREPARE_WORKFLOW_UNFINISHED' | null };
  /** Only when the last swap was asked for. */ readonly lastSwap?: LastSwap;
  /** Whether money can be added here, and by whom. Absent: no provider is on. */ readonly funds?: 'OFFERED' | 'SIGNED_OUT';
  /** Tokens this conversation listed or studied, beside the ones in FloFi's own catalogs. */ readonly tokens?: readonly { readonly address: string; readonly symbol: string }[];
};
const UPPER = { evm: 'EVM', solana: 'SOLANA' } as const;
/** The person's wallets as the pages list them (`walletInventory`), with the Bitcoin one this account proved. */
export function ownWallets(entries: readonly WalletInventoryEntry[], shown: 'evm' | 'solana' | null, bitcoin: string | null = null): readonly OwnWallet[] {
  return [...entries.map((entry): OwnWallet => ({ key: entry.key, ecosystem: UPPER[entry.ecosystem], address: entry.address, label: entry.label, provider: entry.providerName, connected: Boolean(entry.active), shown: Boolean(entry.active) && entry.ecosystem === shown,
    accountId: entry.account?.id ?? null, managed: entry.account ? entry.account.origin !== 'external' : entry.designation === 'privy', savedId: entry.saved?.id ?? null })),
  ...bitcoin ? [{ key: `bitcoin:${bitcoin}`, ecosystem: 'BITCOIN' as const, address: bitcoin, label: 'Bitcoin', provider: 'Bitcoin', connected: true, shown: false, accountId: null, managed: false, savedId: null }] : []];
}
/** What stands for a network's own coin where a contract is expected (`0xeee…`), and the programs every Solana token goes through: valid addresses that belong to no wallet. */
const NOBODYS: ReadonlySet<string> = new Set([`0x${'e'.repeat(40)}`, ...Object.values(JUPITER_SOLANA_MAINNET.programs)]);
/** The token whose own contract or mint an address is, when FloFi knows it: sending to it would lose the funds, and no wallet is behind it. */
export function tokenAt(address: string, listed: AccountFacts['tokens'] = []): string | null {
  const lower = address.toLowerCase(), evm = lower.startsWith('0x'), same = (other: string | null) => other !== null && (evm ? other.toLowerCase() === lower : other === address);
  // The catalog of Solana arrives with the page that needs it; the mints written in FloFi's own code are known before that.
  if (!evm) { const mint = solanaDisplayAsset(address) ?? Object.values(SOLANA_MAINNET_TOKENS).find(token => token.mint === address); if (mint) return mint.symbol; }
  for (const catalog of evm ? [...PINNED_ASSET_CATALOGS, ...OFFICIAL_CATALOG_CHAINS.flatMap(chain => networkCatalog(chain) ?? [])] : []) { const asset = catalog.assets.find(item => same(item.address)); if (asset) return asset.symbol; }
  return listed.find(token => same(token.address))?.symbol ?? null;
}

// ── What is done, and what is on a card ──────────────────────────────────────────────────────────────────────────────────────────────────
/** One change, with everything it needs and nothing left to guess. `bound`: the automations that stop until they are bound again; null when that could not be read. `leaves`: what becomes of the plan on the Canvas. */
export type AccountWrite =
  | { readonly op: 'RECIPIENT_SAVE'; readonly label: string; readonly address: string; readonly ecosystem: SavedRecipientEcosystem; /** Their own wallet of that address, by its name. */ readonly own: string | null }
  | { readonly op: 'RECIPIENT_RENAME'; readonly id: string; readonly from: string; readonly address: string; readonly label: string }
  | { readonly op: 'RECIPIENT_CHANGE_ADDRESS'; readonly id: string; readonly label: string; readonly from: string; readonly address: string; readonly ecosystem: SavedRecipientEcosystem; readonly own: string | null }
  | { readonly op: 'RECIPIENT_REMOVE'; readonly id: string; readonly label: string; readonly address: string }
  | { readonly op: 'WALLET_SELECT'; readonly key: string; readonly label: string; readonly address: string }
  | { readonly op: 'WALLET_RENAME'; readonly key: string; readonly from: string; readonly address: string; readonly label: string }
  | { readonly op: 'WALLET_REMOVE'; readonly key: string; readonly label: string; readonly address: string; /** Only this device's own reference: the account keeps the wallet. */ readonly device: boolean }
  /** `key`: exactly this one of theirs. Null: they choose it in the selector, among `ecosystem` when it is named. */
  | { readonly op: 'WALLET_CONNECT'; readonly key: string | null; readonly label: string | null; readonly address: string | null; readonly ecosystem: 'EVM' | 'SOLANA' | null }
  | { readonly op: 'PLAN_SAVE'; readonly id: string; readonly name: string; readonly bound: readonly string[] | null }
  /** `stored`: false for the plan on the Canvas that nobody saved: only the name shown changes. */
  | { readonly op: 'PLAN_RENAME'; readonly owner: PlanOwner | null; readonly id: string; readonly from: string; readonly name: string; readonly stored: boolean; readonly bound: readonly string[] | null }
  /** `canvas`: with no `id`, which plan was on the Canvas when it was asked for. Another one opened since is not the one the button names. */
  | { readonly op: 'PLAN_DUPLICATE'; readonly owner: PlanOwner; /** Null: the plan on the Canvas, as it stands there. */ readonly id: string | null; readonly canvas?: string; readonly from: string; readonly name: string }
  | { readonly op: 'PLAN_ARCHIVE' | 'PLAN_DELETE'; readonly owner: PlanOwner; readonly id: string; readonly name: string }
  | { readonly op: 'PLAN_OPEN' | 'PLAN_PREPARE'; readonly owner: PlanOwner; readonly id: string; readonly name: string; readonly leaves: PlanLeft }
  | { readonly op: 'PLAN_NEW'; readonly leaves: PlanLeft }
  | { readonly op: 'LANGUAGE'; readonly value: 'EN' | 'PT' } | { readonly op: 'THEME'; readonly value: 'light' | 'dark' };
/** The plan on the Canvas when another takes its place. `KEPT`: saved first, or nothing is opened. `LOST`: it cannot be kept, and the button says so. `settingUp`: a step whose card is still open is not part of a plan yet. */
export type PlanLeft = { readonly as: 'NOTHING' } | { readonly as: 'KEPT'; readonly name: string | null; readonly settingUp: boolean; readonly bound: readonly string[] | null } | { readonly as: 'LOST' };
export type AccountPickCard = { readonly kind: 'PICK'; readonly ask: AccountAsk; readonly items: readonly { readonly id: string; readonly label: string; readonly detail: string }[] };
export type AccountCard =
  /** Drawn from what the page holds now, never from what was read then. `only`: these of them. */
  | { readonly kind: 'LIST'; readonly area: 'RECIPIENTS' | 'WALLETS' | 'PLANS' | 'ACTIVITY'; readonly only?: readonly string[] }
  | { readonly kind: 'CONFIRM'; readonly write: AccountWrite }
  | AccountPickCard
  | { readonly kind: 'TELEGRAM'; readonly op: (typeof NOTIFICATION_OPS)[number] }
  | FundsCard
  | { readonly kind: 'PAGE'; readonly page: AccountPage };
/** A card in the conversation. `proposalId` names the act its button does, so a second press never does it twice. `key`: whose it is (`portfolioKeyOf`), so another account or wallet never sees it. */
export type AccountCardRecord = { readonly proposalId: string; readonly key: string; readonly card: AccountCard };
type Said = { readonly text: string; readonly recall: string };
export type AccountResolution = { readonly kind: 'DO'; readonly write: AccountWrite } | { readonly kind: 'CARD' | 'SHOW'; readonly card: AccountCard } & Said | { readonly kind: 'ASK' | 'REFUSED'; readonly card: AccountCard | null; /** The one it is about, when that was found: the answer to the question is of it, whatever the card shows. */ readonly about?: string;
  /** Buttons of FloFi's own: each is an ordinary request, read again when it is pressed. */ readonly options?: readonly string[] } & Said;

// ── Finding what it is about ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const PICK_MAX = 8;
type Named = { readonly id: string; readonly names: readonly string[]; readonly address?: string; readonly label: string; readonly detail: string };
type Several = { readonly some: readonly string[]; readonly how: 'PART' | 'MISSING' | 'UNKNOWN' | 'GONE' };
type Found = { readonly one: string } | Several;
/** What was meant is not there any more: any of these is offered instead. */
const gone = (list: readonly Named[]): Several => ({ some: list.map(item => item.id), how: 'GONE' });
const NONE: Several = { some: [], how: 'GONE' };
const idsOf = (masks: readonly SavedRecipient[]): readonly string[] => [...new Set(masks.map(recipient => recipient.id))];
/** The masked contact behind the mark without a number: the only one it can be, when its whole name or address is really in the words. A name written in part left the same mark, and that is a question. */
function unnumbered(facts: AccountFacts): string | null {
  const ids = idsOf(facts.masks), said = facts.words.join('\n'), whole = ids.filter(id => facts.masks.some(mask => mask.id === id && matchSavedRecipients(said, [mask]).kind === 'ONE'));
  return ids.length === 1 && whole.length === 1 ? ids[0]! : null;
}
const inside = (name: string, label: string): boolean => { const parts = label.split(' '); return name.split(' ').every(word => parts.some(item => item === word || word.length >= 3 && item.startsWith(word))); };
/** An address said by its end, as the app writes it ("0x12…ab34", "the one ending in ab34"). */
const endOf = (name: string): string | null => /^(?:[A-Za-z0-9]{2,8}(?:…|\.{3}))?([A-Za-z0-9]{4,10})$/.exec(name.trim())?.[1]?.toLowerCase() ?? null;
function find(ref: AccountRef | undefined, list: readonly Named[], facts: AccountFacts, now: { readonly current?: string | undefined; readonly last?: string | undefined; readonly stale?: boolean | undefined; readonly listed?: Listed | undefined }): Found {
  const has = (id: string | null | undefined): id is string => Boolean(id) && list.some(item => item.id === id), all = list.map(item => item.id);
  if (!ref) return { some: all, how: 'MISSING' };
  if ('place' in ref) {
    // The number is of what was drawn for them: a choice and a part of a list count their own. A whole list is drawn again when it changes, so a number that moved meanwhile may mean either one.
    const drawn = now.listed?.ids[ref.place - 1], here = now.listed && !now.listed.whole ? undefined : list[ref.place - 1]?.id, meant = [...new Set([drawn, here].filter(id => id !== undefined))], left = meant.filter(has);
    return left.length === 1 && meant.length === 1 ? { one: left[0]! } : left.length ? { some: left, how: 'PART' } : { some: all, how: meant.length ? 'GONE' : 'UNKNOWN' };
  }
  if ('which' in ref) {
    const id = ref.which === 'CURRENT' ? now.current ?? now.last : now.last;
    return !has(id) ? { some: all, how: id ? 'GONE' : 'MISSING' } : now.stale && id !== (ref.which === 'CURRENT' ? now.current : undefined) ? { some: [id], how: 'PART' } : { one: id };
  }
  if ('marker' in ref) {
    const id = ref.marker ? idsOf(facts.masks)[ref.marker - 1] ?? null : unnumbered(facts);
    if (id) return has(id) ? { one: id } : { some: all, how: 'GONE' };
    const masked = idsOf(facts.masks).filter(has);
    return { some: masked.length ? masked : all, how: 'PART' };
  }
  const key = recipientLabelKey(ref.name), whole = list.filter(item => item.names.some(name => recipientLabelKey(name) === key) || item.address !== undefined && (item.address === ref.name || item.address.toLowerCase() === ref.name.toLowerCase()));
  if (whole.length === 1) return { one: whole[0]!.id };
  if (whole.length > 1) return { some: whole.map(item => item.id), how: 'PART' };
  const end = endOf(ref.name), near = list.filter(item => key && item.names.some(name => inside(key, recipientLabelKey(name))) || end !== null && item.address?.toLowerCase().endsWith(end));
  return near.length ? { some: near.map(item => item.id), how: 'PART' } : { some: all, how: 'UNKNOWN' };
}
/** The question left when it is not one: the ones it may be, each a button, or the whole list when there are too many. */
function which(found: Several, list: readonly Named[], ask: AccountAsk, area: 'RECIPIENTS' | 'WALLETS' | 'PLANS', language: Language): AccountResolution {
  const items = list.filter(item => found.some.includes(item.id)), said = text.which(area, found.how, items, language);
  if (!items.length) return { kind: 'REFUSED', text: said, card: null, recall: ACCOUNT_RECALL.NOTHING };
  return { kind: 'ASK', text: said, recall: ACCOUNT_RECALL.CHOICE, card: items.length > PICK_MAX ? { kind: 'LIST', area } : { kind: 'PICK', ask, items: items.map(({ id, label, detail }) => ({ id, label, detail })) } };
}
/** A name the model sent, with each contact's marker back as the name the person wrote; null while a mark stands for no one in particular. */
function unmasked(label: string, facts: AccountFacts): string | null {
  const ids = idsOf(facts.masks), nameOf = (id: string | null | undefined) => id ? facts.masks.findLast(mask => mask.id === id)?.label ?? null : null;
  let open = false;
  const back = (name: string | null) => { open ||= name === null; return name ?? ''; };
  const out = label.replace(/\[#(\d{1,3})\]/g, (_, number: string) => back(nameOf(ids[Number(number) - 1]))).replaceAll(SAVED_RECIPIENT_MARKER, () => back(nameOf(unnumbered(facts))));
  return open ? null : out;
}
/** Whether the person wrote this name. One they did not is shown on a card first: FloFi never keeps a name nobody chose. */
const wrote = (name: string, facts: AccountFacts): boolean => { const key = recipientLabelKey(name); return key !== '' && ` ${recipientLabelKey(facts.words.join(' '))} `.includes(` ${key} `); };
/**
 * The person's own spelling of an address the model sent, or null when they never wrote it. It is theirs that is checked: a letter whose case was changed on the way would hide a mistyped one. One
 * that is part of something longer was cut, and is none.
 */
export function writtenAddress(address: string, words: readonly string[]): string | null {
  // Only the letters an address is written with are folded: others change length with their case ("İ"), and every place after one would be off.
  const folds = /^(?:0x|bc1)/i.test(address), fold = (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase()), wanted = folds ? fold(address) : address;
  for (const said of words.toReversed()) {
    const line = folds ? fold(said) : said;
    for (let at = line.indexOf(wanted); at >= 0; at = line.indexOf(wanted, at + 1))
      if (!/[A-Za-z0-9]/.test(said[at - 1] ?? '') && !/[A-Za-z0-9]/.test(said[at + wanted.length] ?? '')) return said.slice(at, at + wanted.length);
  }
  return null;
}
const short = (address: string): string => `${address.slice(0, 6)}…${address.slice(-4)}`;
const ask = (said: string, card: AccountCard | null = null): AccountResolution => ({ kind: 'ASK', text: said, card, recall: ACCOUNT_RECALL.ASKED });
const refuse = (said: string, card: AccountCard | null = null): AccountResolution => ({ kind: 'REFUSED', text: said, card, recall: ACCOUNT_RECALL.REFUSED });
const show = (said: string, card: AccountCard, recall: string = ACCOUNT_RECALL.SHOWN): AccountResolution => ({ kind: 'SHOW', text: said, card, recall });
const confirm = (write: AccountWrite, language: Language, said = text.confirm(write, language)): AccountResolution => ({ kind: 'CARD', text: said, card: { kind: 'CONFIRM', write }, recall: ACCOUNT_RECALL.CARD });

/** A question or a refusal about one that was found, which the next message can still mean by "it". */
const about = (answer: AccountResolution, id: string): AccountResolution => answer.kind === 'ASK' || answer.kind === 'REFUSED' ? { ...answer, about: id } : answer;
/** The one a decision is about: what its change is made to, what it shows alone, or what it asks of. None for a list, a choice, and one that is not kept yet. */
export function accountAbout(decided: AccountResolution): string | undefined {
  if (decided.kind === 'ASK' || decided.kind === 'REFUSED') return decided.about;
  const card = decided.kind === 'DO' ? null : decided.card, write = decided.kind === 'DO' ? decided.write : card?.kind === 'CONFIRM' ? card.write : null;
  if (card?.kind === 'LIST') return card.only?.length === 1 ? card.only[0] : undefined;
  return (write && ('id' in write ? write.id : 'key' in write ? write.key : null)) ?? undefined;
}

// ── Contacts ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const namedRecipient = (recipient: SavedRecipient): Named => ({ id: recipient.id, names: [recipient.label], address: recipient.address, label: recipient.label, detail: `${text.ecosystem[recipient.ecosystem]} · ${recipient.address}` });
const ownAt = ({ address, ecosystem }: Pick<OwnWallet, 'address' | 'ecosystem'>, facts: AccountFacts): string | null =>
  facts.wallets.list.find(wallet => wallet.ecosystem === ecosystem && (wallet.accountId || wallet.connected) &&
    (wallet.address === address || ecosystem === 'EVM' && wallet.address.toLowerCase() === address))?.label ?? null;
/** The address of a contact to save, or why it is none. */
function addressToSave(given: string | undefined, named: SavedRecipientEcosystem | undefined, facts: AccountFacts, language: Language): { readonly address: string; readonly ecosystem: SavedRecipientEcosystem } | AccountResolution {
  if (!given) return ask(text.askAddress(language));
  // The address of a contact leaves as its marker, like its name: it is the one saved already.
  const mark = namedRef(given), marked = 'marker' in mark ? find(mark, facts.recipients.list.map(namedRecipient), facts, {}) : null, known = marked && 'one' in marked ? facts.recipients.list.find(recipient => recipient.id === marked.one) : undefined;
  if (known) return { address: known.address, ecosystem: known.ecosystem };
  const written = marked ? null : writtenAddress(given, facts.words);
  if (!written) return ask(text.askAddressAgain(language));
  const ecosystem = ecosystemOfAddress(written);
  if (!ecosystem) return ask(text.notAnAddress(language));
  if (named && named !== ecosystem) return ask(text.otherNetwork(ecosystem, named, language));
  const address = savedRecipientAddress(ecosystem, written);
  if (!address || NOBODYS.has(address)) return ask(text.notAWallet(ecosystem, ecosystem === 'EVM' && !address && !/^0x0{40}$/i.test(written), language));
  const token = tokenAt(address, facts.tokens);
  return token ? refuse(text.isToken(token, language)) : { address, ecosystem };
}
const saved = (recipient: SavedRecipientView, language: Language): AccountResolution => show(text.alreadySaved(recipient.label, language), { kind: 'LIST', area: 'RECIPIENTS', only: [recipient.id] }, ACCOUNT_RECALL.EXISTS);
/** A name for a contact, checked by the rule every surface saves under (`savedRecipientLabel`), or the question it leaves. `own`: the contact that carries it already is the one being named. */
function contactName(given: string | undefined, own: string | null, facts: AccountFacts, language: Language): { readonly label: string } | AccountResolution {
  const back = given === undefined ? null : unmasked(given, facts);
  if (back === null) return ask(text.askName('RECIPIENTS', language));
  const label = savedRecipientLabel(back);
  if (!label) return ask(reservedRecipientLabel(back) ? text.nameReserved(back.trim(), language) : text.nameInvalid(SAVED_RECIPIENT_LIMITS.labelMax, language));
  const taken = facts.recipients.list.find(recipient => recipient.id !== own && recipientLabelKey(recipient.label) === recipientLabelKey(label));
  return taken ? ask(text.nameTaken(taken.label, language), { kind: 'LIST', area: 'RECIPIENTS', only: [taken.id] }) : { label };
}
const settled = <T extends object>(value: T | AccountResolution): value is AccountResolution => 'kind' in value;
/**
 * Whether another saved contact had this name earlier in the conversation. "Rename Ana to Ana old" and then "save 0x… as Ana" pays the name at another address, which is a change of address in two steps:
 * like that one, it waits for its button, whoever wrote the words (a message they pasted holds a name and an address too).
 */
const passedOn = (label: string, own: string | null, facts: AccountFacts): boolean => facts.masks.some(mask => mask.id !== own && recipientLabelKey(mask.label) === recipientLabelKey(label) && facts.recipients.list.some(({ id }) => id === mask.id));
/**
 * Whether the message pairs this address with another name ("save 0xA as Ana and 0xB as Bruno", with 0xB for Ana): read by the order of names and addresses alone, as payments are (`figureOfAnother`). The name
 * of another address is not known here, so the words beside it stand for one; those before the first address do where nothing follows the last one, or where they name a contact saved a moment ago.
 */
function savedCrossed(label: string, address: string, facts: AccountFacts): boolean {
  const parts = (facts.words.findLast(said => writtenAddress(address, [said])) ?? '').split(/(?<![A-Za-z0-9])([A-Za-z0-9]{26,90})(?![A-Za-z0-9])/), key = recipientLabelKey(label), holds = (text: string, name: string) => ` ${recipientLabelKey(text)} `.includes(` ${name} `);
  const last = parts.findLastIndex((part, at) => at % 2 > 0 && ecosystemOfAddress(part)), after = /\p{L}/u.test(parts.slice(last + 1).join(''));
  const row = parts.flatMap((part, at): readonly WrittenPart[] => { const ecosystem = at % 2 ? ecosystemOfAddress(part) : null;
    if (ecosystem) return [{ readings: [savedRecipientAddress(ecosystem, part) ?? part], word: '' }];
    return holds(part, key) ? [{ of: key }] : /\p{L}/u.test(part) && (at > 0 || !after || wholeRecipients(part, facts.recipients.list).length > 0) ? [{ of: `${at}` }] : []; });
  return figureOfAnother(row, [{ of: key, value: address, word: '' }]);
}
/**
 * The contacts a new name may be for, when the message names one by its whole name and the call is about another ("rename Ana to Aninha", with the mark of Mariana): a new name is written at once, so it is
 * asked first. A name inside the new one ("call her Ana Paula") names nobody, and a message that names no contact ("call her Aninha") is the model's to read.
 */
function namedInstead(target: SavedRecipientView, label: string, facts: AccountFacts): Several | null {
  const at = facts.words.at(-1) ?? '', said = at.replaceAll(label, ' '), called = wholeRecipients(said, facts.recipients.list), own = matchSavedRecipients(at, [target]).kind;
  return !called.length || own === 'CHOOSE' || own === 'ONE' && wholeRecipients(at, facts.recipients.list).some(({ id }) => id === target.id) ? null : { some: [...called.map(({ id }) => id), target.id], how: 'PART' };
}
function recipients(asked: Extract<AccountAsk, { readonly area: 'RECIPIENTS' }>, facts: AccountFacts, language: Language, picked: string | undefined): AccountResolution {
  const { state, list } = facts.recipients;
  if (state !== 'READY') return refuse(text.recipientsClosed(state, language), state === 'SIGNED_OUT' ? { kind: 'PAGE', page: 'CONTACTS' } : null);
  if (asked.op === 'SAVE') {
    const place = addressToSave(asked.address, asked.ecosystem, facts, language);
    if (settled(place)) return place;
    const held = list.find(recipient => recipient.ecosystem === place.ecosystem && recipient.address === place.address);
    if (held) {
      // Saved already: the name is what is left to change, and only by their button.
      const name = asked.label === undefined ? null : contactName(asked.label, held.id, facts, language);
      return name && !settled(name) && recipientLabelKey(name.label) !== recipientLabelKey(held.label)
        ? confirm({ op: 'RECIPIENT_RENAME', id: held.id, from: held.label, address: held.address, label: name.label }, language, text.savedAsOther(held.label, name.label, language)) : saved(held, language);
    }
    const name = contactName(asked.label, null, facts, language);
    if (settled(name)) return name;
    const write: AccountWrite = { op: 'RECIPIENT_SAVE', label: name.label, ...place, own: ownAt(place, facts) };
    return wrote(name.label, facts) && !passedOn(name.label, null, facts) && !savedCrossed(name.label, place.address, facts) ? { kind: 'DO', write } : confirm(write, language);
  }
  const named = list.map(namedRecipient);
  if (asked.op === 'LIST' && !asked.ref && !picked) return list.length ? show(text.count('RECIPIENTS', list.length, null, language), { kind: 'LIST', area: 'RECIPIENTS' }) : { kind: 'REFUSED', text: text.empty('RECIPIENTS', null, language), card: null, recall: ACCOUNT_RECALL.NOTHING };
  const found: Found = picked ? NONE : find(asked.ref, named, facts, { last: facts.last?.recipient, stale: facts.last?.stale?.includes('RECIPIENTS'), listed: facts.last?.listed?.RECIPIENTS });
  const target = list.find(recipient => recipient.id === (picked ?? ('one' in found ? found.one : null)));
  if (!target) return which('one' in found || picked ? gone(named) : found, named, asked, 'RECIPIENTS', language);
  if (asked.op === 'LIST') return show(text.here('RECIPIENTS', language), { kind: 'LIST', area: 'RECIPIENTS', only: [target.id] });
  if (asked.op === 'REMOVE') return confirm({ op: 'RECIPIENT_REMOVE', id: target.id, label: target.label, address: target.address }, language);
  if (asked.op === 'RENAME') {
    const name = contactName(asked.label, target.id, facts, language);
    if (settled(name)) return about(name, target.id);
    if (name.label === target.label) return show(text.sameName(name.label, language), { kind: 'LIST', area: 'RECIPIENTS', only: [target.id] });
    const instead = picked ? null : namedInstead(target, name.label, facts);
    if (instead) return which(instead, named, asked, 'RECIPIENTS', language);
    const write: AccountWrite = { op: 'RECIPIENT_RENAME', id: target.id, from: target.label, address: target.address, label: name.label };
    return wrote(name.label, facts) && !passedOn(name.label, target.id, facts) ? { kind: 'DO', write } : confirm(write, language);
  }
  const place = addressToSave(asked.address, asked.ecosystem, facts, language);
  if (settled(place)) return about(place, target.id);
  const held = list.find(recipient => recipient.ecosystem === place.ecosystem && recipient.address === place.address);
  if (held) return saved(held, language);
  return confirm({ op: 'RECIPIENT_CHANGE_ADDRESS', id: target.id, label: target.label, from: target.address, ...place, own: ownAt(place, facts) }, language);
}

// ── Wallets ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const namedWallet = (wallet: OwnWallet): Named => ({ id: wallet.key, names: [wallet.label, wallet.provider], address: wallet.address, label: wallet.label, detail: `${text.ecosystem[wallet.ecosystem]} · ${wallet.address}` });
const connectWallet = (ecosystem: SavedRecipientEcosystem | undefined, language: Language): AccountResolution => ecosystem === 'BITCOIN' ? show(text.bitcoinConnect(language), { kind: 'PAGE', page: 'WALLETS' })
  : confirm({ op: 'WALLET_CONNECT', key: null, label: null, address: null, ecosystem: ecosystem ?? null }, language);
const connectThis = (wallet: OwnWallet, language: Language): AccountResolution => confirm({ op: 'WALLET_CONNECT', key: wallet.key, label: wallet.label, address: wallet.address, ecosystem: wallet.ecosystem === 'SOLANA' ? 'SOLANA' : 'EVM' }, language);
function wallets(asked: Extract<AccountAsk, { readonly area: 'WALLETS' }>, facts: AccountFacts, language: Language, picked: string | undefined): AccountResolution {
  const { op, ref, ecosystem } = asked, all = facts.wallets.list, current = all.find(wallet => wallet.shown)?.key;
  const matching = ecosystem ? all.filter(wallet => wallet.ecosystem === ecosystem) : all;
  // Device-only references can be managed, but are never presented as the person's receiving addresses.
  const list = op === 'RECEIVE' ? matching.filter(wallet => wallet.connected || wallet.accountId) : matching;
  if (op === 'CREATE' || op === 'IMPORT') return facts.wallets.managed ? show(text.walletPage(op, language), { kind: 'PAGE', page: op === 'CREATE' ? 'CREATE_WALLET' : 'IMPORT_WALLET' }) : refuse(text.walletPageOff(language));
  if ((op === 'LIST' || op === 'RECEIVE') && !ref && !picked) {
    if (!list.length) return op === 'RECEIVE' && !facts.wallets.unread ? connectWallet(ecosystem, language) : { kind: 'REFUSED', text: text.empty('WALLETS', ecosystem ?? null, language, facts.wallets.unread), card: null, recall: ACCOUNT_RECALL.NOTHING };
    const only = ecosystem || op === 'RECEIVE' ? { only: list.map(wallet => wallet.key) } : {};
    return show(op === 'RECEIVE' ? text.receive([...new Set(list.map(wallet => wallet.ecosystem))], language) : text.count('WALLETS', list.length, null, language, facts.wallets.unread), { kind: 'LIST', area: 'WALLETS', ...only });
  }
  const named = list.map(namedWallet);
  let target = picked ? all.find(wallet => wallet.key === picked) : undefined;
  // The one they pressed is not there any more: never another in its place.
  if (picked && !target) return which(gone(named), named, asked, 'WALLETS', language);
  if (!target && (op === 'SELECT' || op === 'CONNECT') && !ref) {
    // "Switch wallet" and "use my Solana wallet": the connected one it can only be. Any other is chosen on the button.
    const others = list.filter(wallet => wallet.connected && wallet.ecosystem !== 'BITCOIN' && (ecosystem || wallet.key !== current));
    if (op === 'CONNECT' || !others.length) return connectWallet(ecosystem, language);
    if (others.length === 1) target = others[0];
  }
  if (!target) {
    // A number is of the list on screen, whatever kind of network was named beside it.
    const meant = find(ref, ref && 'place' in ref ? all.map(namedWallet) : named, facts, { current: named.some(({ id }) => id === current) ? current : undefined, last: facts.last?.wallet, stale: facts.last?.stale?.includes('WALLETS'), listed: facts.last?.listed?.WALLETS });
    // "My wallet", or "my Solana wallet", of the only one there is. A list that may miss some cannot say that it is the only one.
    const found: Found = !('one' in meant) && meant.how === 'MISSING' && named.length === 1 && !facts.wallets.unread ? { one: named[0]!.id } : meant;
    if (!('one' in found)) {
      // One that is not theirs yet is what connecting is for: it is chosen in the selector.
      if (!named.length && op === 'SELECT' || op === 'CONNECT' && (!named.length || found.how === 'UNKNOWN')) return connectWallet(ecosystem, language);
      // A list that may miss some cannot say that there is none like it.
      return facts.wallets.unread && (found.how === 'UNKNOWN' || found.how === 'GONE' || !named.length) ? refuse(text.walletsUnread(language)) : which(found, named, asked, 'WALLETS', language);
    }
    target = all.find(wallet => wallet.key === found.one)!;
  }
  if (op === 'RECEIVE' && !list.includes(target)) return which(gone(named), named, asked, 'WALLETS', language);
  const only: AccountCard = { kind: 'LIST', area: 'WALLETS', only: [target.key] };
  switch (op) {
    case 'LIST': return show(text.here('WALLETS', language), only);
    case 'RECEIVE': return show(text.receive([target.ecosystem], language), only);
    case 'SELECT': case 'CONNECT': return target.ecosystem === 'BITCOIN' ? show(text.bitcoinUsed(language), only) : target.shown ? show(text.inUse(target.label, language), only)
      : target.connected ? { kind: 'DO', write: { op: 'WALLET_SELECT', key: target.key, label: target.label, address: target.address } } : connectThis(target, language);
    case 'RENAME': {
      if (target.ecosystem === 'BITCOIN') return about(refuse(text.bitcoinName(language), only), target.key);
      const back = asked.label === undefined ? null : unmasked(asked.label, facts);
      if (back === null) return about(ask(text.askName('WALLETS', language)), target.key);
      const label = keyShapedLabel(back) ? null : credentialLabel(back);
      if (!label) return about(ask(text.nameInvalid(LABEL_MAX, language)), target.key);
      if (label === target.label) return show(text.sameName(label, language), only);
      const write: AccountWrite = { op: 'WALLET_RENAME', key: target.key, from: target.label, address: target.address, label };
      return wrote(label, facts) ? { kind: 'DO', write } : confirm(write, language);
    }
    case 'REMOVE': {
      if (target.managed && !target.savedId) return refuse(text.walletKept(language), { kind: 'PAGE', page: 'EXPORT_KEY' });
      if (target.ecosystem === 'BITCOIN') return show(text.bitcoinConnect(language), { kind: 'PAGE', page: 'WALLETS' });
      return target.accountId || target.savedId ? confirm({ op: 'WALLET_REMOVE', key: target.key, label: target.label, address: target.address, device: target.managed || !target.accountId }, language) : refuse(text.walletNotSaved(target.label, language), only);
    }
  }
}

// ── Saved plans ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const planName = (value: string): string | null => { const name = value.replace(/\s+/g, ' ').trim(); return name && name.length <= PLAN_NAME_MAX && name.isWellFormed() && !/\p{Cc}/u.test(name) ? name : null; };
const boundTo = (id: string, facts: AccountFacts): readonly string[] | null => facts.plans.bound === null ? null : facts.plans.bound[id] ?? [];
/** An automation bound to a plan stops when the plan changes, its name included: that is said on a card and never done at once. Not knowing is said the same way. */
const free = (bound: readonly string[] | null): boolean => bound !== null && !bound.length;
function plans(asked: Extract<AccountAsk, { readonly area: 'PLANS' }>, facts: AccountFacts, language: Language, picked: string | undefined): AccountResolution {
  const { state, owner, list, canvas, opening, several } = facts.plans, { op, ref } = asked, wallet = several && owner ? short(owner.address) : null;
  // An automation runs only a saved plan, so one bound to it settles what the list could not.
  const saved = Boolean(facts.plans.bound?.[canvas.id]?.length) || canvas.saved, canvasBound = saved === false ? [] : boundTo(canvas.id, facts);
  const leaves: PlanLeft = opening === null ? { as: 'NOTHING' } : canvas.steps && canvas.owner ? { as: 'KEPT', name: canvas.name, settingUp: canvas.settingUp, bound: canvasBound } : { as: 'LOST' };
  /** What was open when nothing is lost by it, and what a button does when something would be. */
  const taking = (write: AccountWrite): AccountResolution => opening === 'POSITION_WORKFLOW_EXECUTING' ? refuse(text.executing(language)) : leaves.as === 'NOTHING' ? { kind: 'DO', write } : confirm(write, language);
  if (op === 'NEW') return taking({ op: 'PLAN_NEW', leaves });
  const here = !picked && (ref ? 'which' in ref && ref.which === 'CURRENT' : op === 'SAVE' || op === 'DUPLICATE' && canvas.steps > 0);
  const label = (): string | null | undefined => asked.label === undefined ? undefined : unmasked(asked.label, facts);
  if (op === 'SAVE') {
    if (!canvas.steps) return refuse(canvas.settingUp ? text.planIncomplete(language) : text.planNothing(language));
    if (canvas.incomplete) return refuse(text.planIncomplete(language));
    if (!canvas.owner) return connectWallet(undefined, language);
    const asName = label(), name = asName === undefined ? canvas.name : asName === null ? null : planName(asName);
    if (name === null) return ask(asName ? text.nameInvalid(PLAN_NAME_MAX, language) : text.askName('PLANS', language));
    const write: AccountWrite = { op: 'PLAN_SAVE', id: canvas.id, name, bound: canvasBound };
    return free(canvasBound) && (asName === undefined || wrote(name, facts)) ? { kind: 'DO', write } : confirm(write, language);
  }
  // What is copied is the plan as it stands on the Canvas, so it must stand.
  if (here && canvas.steps && op === 'DUPLICATE' && canvas.incomplete) return refuse(text.planIncomplete(language));
  if (here && canvas.steps && !saved) {
    // The plan on the Canvas that nobody saved: its name is only what the page shows, and there is nothing to archive or delete.
    if (op === 'RENAME') {
      const asName = label(), name = asName ? planName(asName) : null;
      if (name === null) return ask(asName ? text.nameInvalid(PLAN_NAME_MAX, language) : text.askName('PLANS', language));
      const write: AccountWrite = { op: 'PLAN_RENAME', owner: canvas.owner, id: canvas.id, from: canvas.name ?? '', name, stored: false, bound: [] };
      return wrote(name, facts) ? { kind: 'DO', write } : confirm(write, language);
    }
    if (op === 'ARCHIVE' || op === 'DELETE' || op === 'LIST') return saved === null ? refuse(text.plansClosed(state === 'VERIFY' ? state : 'UNREAD', wallet, language), { kind: 'PAGE', page: 'SAVED_PLANS' }) : refuse(text.planNotSaved(language));
  }
  if (here && op === 'DUPLICATE' && canvas.steps && !canvas.owner) return connectWallet(undefined, language);
  if (here && op === 'OPEN') return canvas.steps ? refuse(text.planOpen(language)) : refuse(text.planNothing(language));
  if (!(here && canvas.owner && canvas.steps)) {
    if (state === 'NO_WALLET') return confirm({ op: 'WALLET_CONNECT', key: null, label: null, address: null, ecosystem: null }, language);
    if (state !== 'READY') return refuse(text.plansClosed(state, wallet, language), { kind: 'PAGE', page: 'SAVED_PLANS' });
  }
  const named = list.map((plan): Named => ({ id: plan.id, names: plan.name ? [plan.name] : [], label: plan.name ?? text.unnamed(language), detail: text.when(plan.updatedAt, language) }));
  if (op === 'LIST' && !ref && !picked) return list.length ? show(text.count('PLANS', list.length, wallet, language), { kind: 'LIST', area: 'PLANS' }) : { kind: 'REFUSED', text: text.empty('PLANS', wallet, language), card: null, recall: ACCOUNT_RECALL.NOTHING };
  const found: Found = picked ? NONE : here ? canvas.steps && canvas.owner ? { one: canvas.id } : { ...gone(named), how: 'MISSING' } : find(ref, named, facts, { last: facts.last?.plan, stale: facts.last?.stale?.includes('PLANS'), listed: facts.last?.listed?.PLANS });
  const id = picked ?? ('one' in found ? found.one : null), listed = list.find(plan => plan.id === id), whose = here ? canvas.owner : owner;
  if (!id || !whose || !listed && !here) return which('one' in found || picked ? gone(named) : found, named, asked, 'PLANS', language);
  const name = (here ? canvas.name : null) ?? listed?.name ?? text.unnamed(language), onCanvas = id === canvas.id && canvas.steps > 0;
  switch (op) {
    case 'LIST': return show(text.here('PLANS', language), { kind: 'LIST', area: 'PLANS', only: [id] });
    case 'OPEN': return onCanvas ? refuse(text.planOpen(language)) : taking({ op: 'PLAN_OPEN', owner: whose, id, name, leaves });
    // Already on the Canvas: the Editor simulates it as it stands. Any other one is opened first.
    case 'PREPARE': return onCanvas && opening === 'POSITION_WORKFLOW_EXECUTING' ? refuse(text.executing(language)) : onCanvas && (canvas.incomplete || canvas.settingUp) ? refuse(text.planIncomplete(language)) : onCanvas ? { kind: 'DO', write: { op: 'PLAN_PREPARE', owner: whose, id, name, leaves: { as: 'NOTHING' } } } : taking({ op: 'PLAN_PREPARE', owner: whose, id, name, leaves });
    case 'ARCHIVE': return confirm({ op: 'PLAN_ARCHIVE', owner: whose, id, name }, language);
    case 'DELETE': {
      // The server refuses to delete a plan an automation runs: said before a button that could not work.
      const bound = boundTo(id, facts);
      return bound?.length ? about(refuse(text.planBound(name, bound, language), { kind: 'PAGE', page: 'AUTOMATIONS' }), id) : confirm({ op: 'PLAN_DELETE', owner: whose, id, name }, language);
    }
    case 'DUPLICATE': {
      const asName = label(), copy = asName === undefined ? text.copyOf(name, PLAN_NAME_MAX, language) : asName === null ? null : planName(asName);
      if (copy === null) return about(ask(asName ? text.nameInvalid(PLAN_NAME_MAX, language) : text.askName('PLANS', language)), id);
      const write: AccountWrite = { op: 'PLAN_DUPLICATE', owner: whose, id: here ? null : id, ...here ? { canvas: canvas.id } : {}, from: name, name: copy };
      return asName === undefined || wrote(copy, facts) ? { kind: 'DO', write } : confirm(write, language);
    }
    case 'RENAME': {
      const asName = label(), next = asName ? planName(asName) : null;
      if (next === null) return about(ask(asName ? text.nameInvalid(PLAN_NAME_MAX, language) : text.askName('PLANS', language)), id);
      if (next === name) return show(text.sameName(next, language), { kind: 'LIST', area: 'PLANS', only: [id] });
      const bound = boundTo(id, facts), write: AccountWrite = { op: 'PLAN_RENAME', owner: whose, id, from: name, name: next, stored: true, bound };
      return free(bound) && wrote(next, facts) ? { kind: 'DO', write } : confirm(write, language);
    }
  }
}

/** Their last swap, to be prepared again: shown with one button that asks for the same swap (its own quote, Review and signature), or the plain reason there is none. */
function lastSwap(facts: AccountFacts, language: Language): AccountResolution {
  const last = facts.lastSwap ?? { kind: 'UNREAD' }, { owner, several } = facts.plans, wallet = several && owner ? short(owner.address) : null, activity: AccountCard = { kind: 'PAGE', page: 'ACTIVITY' };
  switch (last.kind) {
    case 'MADE': return { kind: 'ASK', text: text.lastSwap(last.swap, last.at, wallet, language), card: null, recall: ACCOUNT_RECALL.REPEAT, options: [swapButton(last.swap, language)] };
    case 'NONE': return { kind: 'REFUSED', text: text.noSwap(wallet, language), card: null, recall: ACCOUNT_RECALL.NOTHING };
    case 'UNREADABLE': return refuse(text.swapUnreadable(last.at, language), activity);
    case 'UNREAD': return refuse(text.swapUnread(language), activity);
  }
}

/**
 * What FloFi does with one ask, from what is known now. `picked`: the one the person pressed on the card that asked which. DO runs at once because the person's own words said all of it and it can be
 * taken back; a CARD waits for its one button; everything else only tells them something.
 */
export function resolveAccountAsk(asked: AccountAsk, facts: AccountFacts, language: Language, picked?: string): AccountResolution {
  switch (asked.area) {
    case 'RECIPIENTS': return recipients(asked, facts, language, picked);
    case 'WALLETS': return wallets(asked, facts, language, picked);
    case 'PLANS': return plans(asked, facts, language, picked);
    case 'NOTIFICATIONS': return { kind: asked.op === 'STATUS' ? 'SHOW' : 'CARD', text: text.telegram(asked.op, language), card: { kind: 'TELEGRAM', op: asked.op }, recall: asked.op === 'STATUS' ? ACCOUNT_RECALL.SHOWN : ACCOUNT_RECALL.CARD };
    case 'PREFERENCES': return asked.op === 'LANGUAGE' ? asked.value === facts.language ? { kind: 'REFUSED', text: text.languageIs(asked.value), card: null, recall: ACCOUNT_RECALL.ALREADY } : { kind: 'DO', write: { op: 'LANGUAGE', value: asked.value } }
      : asked.value === facts.theme ? { kind: 'REFUSED', text: text.themeIs(asked.value, language), card: null, recall: ACCOUNT_RECALL.ALREADY } : { kind: 'DO', write: { op: 'THEME', value: asked.value } };
    case 'ACTIVITY': if (asked.op === 'REPEAT' && facts.plans.owner) return lastSwap(facts, language);
      return !facts.plans.owner ? confirm({ op: 'WALLET_CONNECT', key: null, label: null, address: null, ecosystem: null }, language) : show(text.activity(facts.plans.several ? short(facts.plans.owner.address) : null, language), { kind: 'LIST', area: 'ACTIVITY' });
    case 'FUNDS': { const answer = answerFunds(asked, { state: facts.funds ?? 'OFF', words: facts.words, providers: RAMP_PROVIDERS }, language); return answer.card ? show(answer.text, answer.card, FUNDS_RECALL) : refuse(answer.text); }
    case 'PAGE': return show(text.page(asked.page, language), { kind: 'PAGE', page: asked.page }, ACCOUNT_RECALL.PAGE);
  }
}

// ── Read back ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One for each thing one message can ask for. */
export const ACCOUNT_CARDS_MAX = 4;
const KEY = /^[A-Za-z0-9._-]{1,128}$/, PLAN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const line = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/\p{Cc}/u.test(value);
const addressIn = (value: unknown): value is string => typeof value === 'string' && savedRecipientAddress(ecosystemOfAddress(value) ?? 'EVM', value) !== null;
/** A wallet's address as the pages hold it, whatever its case. */
const walletAddress = (value: unknown): value is string => typeof value === 'string' && ecosystemOfAddress(value) !== null;
const names = (value: unknown): value is readonly string[] | null => value === null || Array.isArray(value) && value.length <= 50 && value.every(name => line(name, 200));
const ownerIn = (value: unknown): PlanOwner | null => record(value) ? workflowOwner(`${String(value.namespace)}:${String(value.address)}`) : null;
function leftIn(value: unknown): PlanLeft | null {
  if (!record(value)) return null;
  if (value.as === 'NOTHING' || value.as === 'LOST') return { as: value.as };
  return value.as === 'KEPT' && (value.name === null || line(value.name, PLAN_NAME_MAX)) && typeof value.settingUp === 'boolean' && names(value.bound) ? { as: 'KEPT', name: value.name as string | null, settingUp: value.settingUp, bound: value.bound } : null;
}
function writeIn(value: unknown): AccountWrite | null {
  if (!record(value)) return null;
  const { op, id, key, label, address, from, own } = value, ecosystem = SAVED_RECIPIENT_ECOSYSTEMS.find(known => known === value.ecosystem), owner = ownerIn(value.owner), leaves = leftIn(value.leaves), bound = names(value.bound) ? value.bound : undefined;
  const ownName = own === null || line(own, 200), contact = typeof id === 'string' && SAVED_RECIPIENT_ID.test(id), plan = typeof id === 'string' && PLAN_ID.test(id), wallet = line(key, 256) && walletAddress(address);
  switch (op) {
    case 'RECIPIENT_SAVE': return savedRecipientLabel(label) === label && ecosystem && ownName && savedRecipientAddress(ecosystem, address) === address ? { op, label: label as string, address: address as string, ecosystem, own: own as string | null } : null;
    case 'RECIPIENT_RENAME': return contact && line(from, 200) && addressIn(address) && savedRecipientLabel(label) === label ? { op, id, from, address, label: label as string } : null;
    case 'RECIPIENT_CHANGE_ADDRESS': return contact && line(label, 200) && addressIn(from) && ecosystem && ownName && savedRecipientAddress(ecosystem, address) === address ? { op, id, label, from, address: address as string, ecosystem, own: own as string | null } : null;
    case 'RECIPIENT_REMOVE': return contact && line(label, 200) && addressIn(address) ? { op, id, label, address } : null;
    case 'WALLET_SELECT': return wallet && line(label, 200) ? { op, key, label, address } : null;
    case 'WALLET_RENAME': return wallet && line(from, 200) && credentialLabel(label) === label ? { op, key, from, address, label: label as string } : null;
    case 'WALLET_REMOVE': return wallet && line(label, 200) && typeof value.device === 'boolean' ? { op, key, label, address, device: value.device } : null;
    case 'WALLET_CONNECT': {
      const kind = ecosystem === 'EVM' || ecosystem === 'SOLANA' ? ecosystem : null;
      if (value.ecosystem !== null && !kind) return null;
      return key === null && label === null && address === null ? { op, key, label, address, ecosystem: kind } : wallet && line(label, 200) ? { op, key, label, address, ecosystem: kind } : null;
    }
    case 'PLAN_SAVE': return plan && line(value.name, PLAN_NAME_MAX) && bound !== undefined ? { op, id, name: value.name, bound } : null;
    case 'PLAN_RENAME': return plan && typeof from === 'string' && from.length <= 200 && line(value.name, PLAN_NAME_MAX) && typeof value.stored === 'boolean' && bound !== undefined && (owner || value.owner === null) ? { op, owner, id, from, name: value.name, stored: value.stored, bound } : null;
    case 'PLAN_DUPLICATE': return (plan || id === null) && owner && line(from, 200) && line(value.name, PLAN_NAME_MAX) && (value.canvas === undefined || typeof value.canvas === 'string' && PLAN_ID.test(value.canvas))
      ? { op, owner, id: id as string | null, ...value.canvas === undefined ? {} : { canvas: value.canvas as string }, from, name: value.name } : null;
    case 'PLAN_ARCHIVE': case 'PLAN_DELETE': return plan && owner && line(value.name, 200) ? { op, owner, id, name: value.name } : null;
    case 'PLAN_OPEN': case 'PLAN_PREPARE': return plan && owner && line(value.name, 200) && leaves ? { op, owner, id, name: value.name, leaves } : null;
    case 'PLAN_NEW': return leaves ? { op, leaves } : null;
    default: return null;
  }
}
function cardIn(value: unknown): AccountCard | null {
  if (!record(value)) return null;
  const { kind, area, only, op, page } = value;
  if (kind === 'LIST') {
    const known = (['RECIPIENTS', 'WALLETS', 'PLANS', 'ACTIVITY'] as const).find(item => item === area);
    return known && (only === undefined || Array.isArray(only) && only.length <= 100 && only.every(id => line(id, 256))) ? { kind, area: known, ...only ? { only: only as string[] } : {} } : null;
  }
  if (kind === 'CONFIRM') { const write = writeIn(value.write); return write && { kind, write }; }
  if (kind === 'TELEGRAM') { const known = NOTIFICATION_OPS.find(item => item === op); return known ? { kind, op: known } : null; }
  if (kind === 'FUNDS') return fundsCardOf(value, RAMP_PROVIDERS);
  if (kind === 'PAGE') { const known = ACCOUNT_PAGES.find(item => item === page); return known ? { kind, page: known } : null; }
  return null;
}
/** A card a stored message carries, checked in every part, or null. A choice is not kept: what it lists was true when it was read. */
export function accountCardOf(value: unknown): AccountCardRecord | null {
  if (!record(value) || typeof value.proposalId !== 'string' || !/^[a-z2-7]{26}$/.test(value.proposalId) || typeof value.key !== 'string' || !KEY.test(value.key)) return null;
  const card = cardIn(value.card);
  return card && { proposalId: value.proposalId, key: value.key, card };
}
/** What is kept of the cards with the conversation. */
export const keptAccountCards = (records: readonly AccountCardRecord[]): readonly AccountCardRecord[] => records.filter(({ card }) => card.kind !== 'PICK');
/** The cards a conversation shows when it is opened again: the ones it was left on. A later message of the person closed them, as it does live. */
export function openAccountCards(messages: readonly { readonly role: string; readonly accountCards?: readonly AccountCardRecord[] | undefined }[]): readonly AccountCardRecord[] {
  return messages[messages.findLastIndex(message => message.accountCards !== undefined || message.role === 'you')]?.accountCards ?? [];
}

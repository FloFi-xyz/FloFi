// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03, UFA-008): which Kamino Lend account a deposit or a repayment enters, decided before any money moves for it. One that names none enters the wallet's one ordinary
 * account of the market, as the simulation binds it (`simulateKaminoLending`): an empty account counts as much as a full one, and a Multiply or Leverage account is of another kind and never counts. The compiler
 * says which accounts there are and which its simulation would accept (`KaminoDepositAccounts`); this is the one rule over them, for the chat's plans, the market FloFi chooses, the Canvas and the server's own check
 * before a plan is claimed (a Guardian names the account itself, `guardian-prepare.ts`). Pure: the callers read.
 */
import { protocolKey } from './yield-comparison.ts';
import type { PortfolioSnapshot } from './portfolio-snapshot.ts';
import type { Language } from '../i18n/language.ts';
import { translate } from '../i18n/translate.ts';

/** `usable` false: its own simulation would refuse it (an elevation group, a referrer, a reserve that is closed). */
export type KaminoAccount = { readonly id: string; readonly usable: boolean };
/** `complete`: every ordinary account of the wallet is in the list. `opens`: a wallet without one can open its first through FloFi. */
export type KaminoAccounts = { readonly accounts: readonly KaminoAccount[]; readonly complete: boolean; readonly opens: boolean };
export type KaminoDestination =
  /** Exactly one place it can go. `account` null: the wallet has none, and the deposit opens its first. */ | { readonly kind: 'READY'; readonly account: string | null }
  /** The person has to say which. */ | { readonly kind: 'SEVERAL'; readonly accounts: readonly string[] }
  /** The account it would enter is one FloFi cannot act on, or is not the wallet's. */ | { readonly kind: 'UNSUPPORTED' }
  /** There is none, and what enters one needs it: a repayment opens no account. */ | { readonly kind: 'NONE' }
  /** Whether there is another one was not read. */ | { readonly kind: 'UNREAD' };

/** `named`: the account the step says it enters. `opening`: the step is a deposit, which can open the wallet's first. */
export function kaminoDestination({ accounts, complete, opens }: KaminoAccounts, named: string | null = null, opening = true): KaminoDestination {
  if (named !== null) {
    const own = accounts.find(account => account.id === named);
    return own ? own.usable ? { kind: 'READY', account: own.id } : { kind: 'UNSUPPORTED' } : { kind: complete ? 'UNSUPPORTED' : 'UNREAD' };
  }
  if (accounts.length > 1) { const usable = accounts.filter(account => account.usable).map(account => account.id); return usable.length ? { kind: 'SEVERAL', accounts: usable } : { kind: 'UNSUPPORTED' }; }
  if (!complete) return { kind: 'UNREAD' };
  const [one] = accounts;
  return one ? one.usable ? { kind: 'READY', account: one.id } : { kind: 'UNSUPPORTED' } : !opening ? { kind: 'NONE' } : opens ? { kind: 'READY', account: null } : { kind: 'UNSUPPORTED' };
}
const KAMINO = 'Kamino Lend';
/** The accounts of one wallet of a portfolio reading. Its rows only have what is in an account, so an empty one is known from the read of the protocol alone. Null: this reading did not judge them. */
export function kaminoAccountsOf(snapshot: PortfolioSnapshot, wallet: number): KaminoAccounts | null {
  const read = snapshot.coverage.protocols.find(item => item.wallet === wallet && item.network === 'solana' && item.protocol === KAMINO);
  if (read?.kamino) return read.kamino;
  // The positions of a wallet that is not proven are not read, and asking again changes nothing: the server judges it when the plan is claimed, with the wallet proven.
  if (read?.status === 'WALLET_UNVERIFIED') return null;
  // A reading that does not list them (an API from before them): what the rows show.
  const seen = new Map<string, KaminoAccount>();
  for (const row of snapshot.rows) if (row.wallet === wallet && row.network === 'solana' && row.positionId !== null && protocolKey(row.protocol ?? '') === 'kamino-lend') { const id = row.positionId.slice(row.positionId.lastIndexOf(':') + 1); seen.set(id, { id, usable: !row.readOnly && seen.get(id)?.usable !== false }); }
  return { accounts: [...seen.values()], complete: !read || read.status === 'COMPLETE' || read.accounted === true, opens: true };
}
/** The tokens in one account, for its owner to tell it from another. None: it is empty. */
export const insideAccount = (snapshot: PortfolioSnapshot, account: string): readonly string[] => [...new Set(snapshot.rows.filter(row => row.positionId?.endsWith(`:${account}`) && row.units !== '0' && (row.kind === 'SUPPLIED' || row.kind === 'DEBT')).map(row => row.asset.symbol))];
export const kaminoStepIn = (snapshot: PortfolioSnapshot, wallet: number, named: string | null = null, opening = true): KaminoDestination => { const read = kaminoAccountsOf(snapshot, wallet); return read ? kaminoDestination(read, named, opening) : { kind: 'READY', account: named }; };

/** The part of a lending read this rule needs (`solanaLendingPositionsRead`, which the page asks the server for too). */
export type KaminoDiscovery = { readonly positions: readonly { readonly protocol: string; readonly manageable: boolean; readonly view: object }[]; readonly notices: readonly { readonly protocol: string }[];
  readonly kaminoDeposits?: { readonly accounts: readonly { readonly obligation: string; readonly usable: boolean }[]; readonly complete: boolean; readonly opens: boolean } };
export const kaminoAccountsRead = ({ positions, notices, kaminoDeposits }: KaminoDiscovery): KaminoAccounts => kaminoDeposits
  ? { accounts: kaminoDeposits.accounts.map(({ obligation, usable }) => ({ id: obligation, usable })), complete: kaminoDeposits.complete, opens: kaminoDeposits.opens }
  // An API from before this build: what its positions say, and nothing is proven while it left something out.
  : { opens: true, complete: !notices.some(({ protocol }) => protocol === 'kamino-lend'),
    accounts: positions.flatMap(({ protocol, manageable, view }) => { const { obligation, tag } = view as { readonly obligation?: unknown; readonly tag?: unknown }; return protocol === 'kamino-lend' && typeof obligation === 'string' && tag === 0 ? [{ id: obligation, usable: manageable }] : []; }) };
export type KaminoRefusal = 'FUNDING_ACCOUNT_SEVERAL' | 'FUNDING_ACCOUNT_NONE' | 'FUNDING_ACCOUNT_UNSUPPORTED' | 'FUNDING_ACCOUNT_UNREAD';
export const KAMINO_REFUSAL_TEXT: Readonly<Record<KaminoRefusal, string>> = Object.freeze({
  FUNDING_ACCOUNT_SEVERAL: 'You have more than one Kamino Lend account. Prepare this plan in the FloFi app and choose one.',
  FUNDING_ACCOUNT_NONE: 'This wallet has no Kamino Lend account to repay.',
  FUNDING_ACCOUNT_UNSUPPORTED: 'FloFi cannot use this Kamino Lend account.',
  FUNDING_ACCOUNT_UNREAD: 'FloFi could not check your Kamino Lend accounts now. Try again.',
});
/** Why a step has no account it is proven to enter, or null when it has one. */
export const kaminoRefusal = ({ kind }: KaminoDestination): KaminoRefusal | null => kind === 'READY' ? null : `FUNDING_ACCOUNT_${kind}`;
/** The same in words, for the chat; empty when the step has its account. */
export const kaminoRefusalText = (language: Language, destination: KaminoDestination): string => { const why = kaminoRefusal(destination); return why ? translate(language, KAMINO_REFUSAL_TEXT[why]) : ''; };
/** What brings money to an account: a withdrawal or a loan takes it out, and meets its own simulation first. */
export const ENTERS_ACCOUNT: ReadonlySet<unknown> = new Set(['supply', 'repay']);
/** The accounts the Kamino Lend deposits and repayments of a plan say they enter, of those that wait for an earlier step: once that step ran, its money has moved. `named` null: the wallet's one account. `opening`: a deposit. */
export const accountsAfterFunding = (steps: readonly { readonly strategy: object }[]): readonly { readonly named: string | null; readonly opening: boolean }[] => steps.flatMap(({ strategy }, at) => { const { action, network, protocol, position } = strategy as Readonly<Record<string, unknown>>;
  return at > 0 && ENTERS_ACCOUNT.has(action) && network === 'solana' && protocol === 'kamino' ? [{ named: typeof position === 'string' && position !== 'DEFAULT' ? position : null, opening: action === 'supply' }] : []; });

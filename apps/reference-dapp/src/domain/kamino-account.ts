// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03, UFA-008): which Kamino Lend account a deposit enters, decided before any money moves for it. A deposit that names none enters the wallet's one ordinary account of the
 * market, as the simulation binds it (`simulateKaminoLending`): an empty account counts as much as a full one, and a Multiply or Leverage account is of another kind and never counts. One rule for the chat's plans,
 * the market FloFi chooses and the server's own check before a run is created (a Guardian names the account itself, `guardian-prepare.ts`). Pure: the callers read.
 */
import { protocolKey } from './yield-comparison.ts';
import type { PortfolioSnapshot } from './portfolio-snapshot.ts';

/** An ordinary Kamino account of a wallet in the market FloFi supports, whatever is in it. `usable` false: FloFi only shows it (an elevation group, an asset it does not register). */
export type KaminoAccount = { readonly id: string; readonly usable: boolean };
export type KaminoDestination =
  /** Exactly one place it can go. `account` null: the wallet has none, and the deposit opens its first. */ | { readonly kind: 'READY'; readonly account: string | null }
  /** The person has to say which. */ | { readonly kind: 'SEVERAL'; readonly accounts: readonly string[] }
  /** The account it would enter is one FloFi cannot act on, or is not the wallet's. */ | { readonly kind: 'UNSUPPORTED' }
  /** Whether there is another one was not read. */ | { readonly kind: 'UNREAD' };

/** `complete`: every ordinary account of the wallet is in the list. `named`: the account the deposit says it enters. */
export function kaminoDestination(accounts: readonly KaminoAccount[], complete: boolean, named: string | null = null): KaminoDestination {
  if (named !== null) {
    const own = accounts.find(account => account.id === named);
    return own ? own.usable ? { kind: 'READY', account: own.id } : { kind: 'UNSUPPORTED' } : { kind: complete ? 'UNSUPPORTED' : 'UNREAD' };
  }
  if (accounts.length > 1) { const usable = accounts.filter(account => account.usable).map(account => account.id); return usable.length ? { kind: 'SEVERAL', accounts: usable } : { kind: 'UNSUPPORTED' }; }
  if (!complete) return { kind: 'UNREAD' };
  const [one] = accounts;
  return !one ? { kind: 'READY', account: null } : one.usable ? { kind: 'READY', account: one.id } : { kind: 'UNSUPPORTED' };
}
const KAMINO = 'Kamino Lend';
/** The accounts of one wallet of a portfolio reading. Its rows only have what is in an account, so an empty one is known from the read of the protocol alone. */
export function kaminoAccountsOf(snapshot: PortfolioSnapshot, wallet: number): { readonly accounts: readonly KaminoAccount[]; readonly complete: boolean } {
  const read = snapshot.coverage.protocols.find(item => item.wallet === wallet && item.network === 'solana' && item.protocol === KAMINO);
  if (read?.accounts) return { accounts: read.accounts, complete: read.status === 'COMPLETE' || read.accounted === true };
  // A reading that does not list them (kept from before they were): what the rows show.
  const seen = new Map<string, KaminoAccount>();
  for (const row of snapshot.rows) if (row.wallet === wallet && row.network === 'solana' && row.positionId !== null && protocolKey(row.protocol ?? '') === 'kamino-lend') { const id = row.positionId.slice(row.positionId.lastIndexOf(':') + 1); seen.set(id, { id, usable: !row.readOnly && seen.get(id)?.usable !== false }); }
  return { accounts: [...seen.values()], complete: !read || read.status === 'COMPLETE' || read.accounted === true };
}
/** The tokens in one account, for its owner to tell it from another. None: it is empty. */
export const insideAccount = (snapshot: PortfolioSnapshot, account: string): readonly string[] => [...new Set(snapshot.rows.filter(row => row.positionId?.endsWith(`:${account}`) && row.units !== '0' && (row.kind === 'SUPPLIED' || row.kind === 'DEBT')).map(row => row.asset.symbol))];
export const kaminoDepositIn = (snapshot: PortfolioSnapshot, wallet: number, named: string | null = null): KaminoDestination => { const { accounts, complete } = kaminoAccountsOf(snapshot, wallet); return kaminoDestination(accounts, complete, named); };

/** The part of a lending read this rule needs (`solanaLendingPositionsRead`, which the page asks the server for too). */
export type KaminoDiscovery = { readonly positions: readonly { readonly protocol: string; readonly manageable: boolean; readonly view: object }[]; readonly notices: readonly { readonly protocol: string }[] };
export const kaminoAccountsRead = ({ positions, notices }: KaminoDiscovery): { readonly accounts: readonly KaminoAccount[]; readonly complete: boolean } => ({
  accounts: positions.flatMap(({ protocol, manageable, view }) => { const { obligation, tag } = view as { readonly obligation?: unknown; readonly tag?: unknown }; return protocol === 'kamino-lend' && typeof obligation === 'string' && tag === 0 ? [{ id: obligation, usable: manageable }] : []; }),
  complete: !notices.some(({ protocol }) => protocol === 'kamino-lend') });
export type KaminoRefusal = 'FUNDING_ACCOUNT_SEVERAL' | 'FUNDING_ACCOUNT_UNSUPPORTED' | 'FUNDING_ACCOUNT_UNREAD';
export const KAMINO_REFUSAL_TEXT: Readonly<Record<KaminoRefusal, string>> = Object.freeze({
  FUNDING_ACCOUNT_SEVERAL: 'You have more than one Kamino Lend account. Choose the one for this deposit.',
  FUNDING_ACCOUNT_UNSUPPORTED: 'FloFi cannot deposit into this Kamino Lend account.',
  FUNDING_ACCOUNT_UNREAD: 'FloFi could not check your Kamino Lend accounts now. Try again.',
});
/** Why a deposit has no account it is proven to enter, or null when it has one. */
export const kaminoRefusal = ({ kind }: KaminoDestination): KaminoRefusal | null => kind === 'READY' ? null : `FUNDING_ACCOUNT_${kind}`;
/** The accounts the Kamino Lend deposits of a plan say they enter, of those that wait for an earlier step: once that step ran, its money has moved. `null`: the wallet's one account. */
export const depositsAfterFunding = (steps: readonly { readonly strategy: object }[]): readonly (string | null)[] => steps.flatMap(({ strategy }, at) => { const { action, network, protocol, position } = strategy as Readonly<Record<string, unknown>>;
  return at > 0 && action === 'supply' && network === 'solana' && protocol === 'kamino' ? [typeof position === 'string' && position !== 'DEFAULT' ? position : null] : []; });

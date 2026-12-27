// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): the portfolio snapshot of the person using this browser, for the chat and the Portfolio page alike.
 *
 * Which wallets: the ones connected on the page, then every wallet this browser proved or its signed-in account holds, up to one snapshot's limit; what is left out is
 * counted, never dropped in silence. The session decides which are verified. A connected address nobody proved here is still read, for its public balances only, as the
 * Dashboard always did; a Bitcoin address is read only when this account proved it. The answer goes to this browser and to no AI model.
 *
 * BUILD-BITCOIN-WALLET-005 (P07): every Bitcoin wallet of the account is read, and beside each confirmed balance what of it can be spent now, by the same
 * verified read a transfer starts from. That read is slower and metered: it runs beside the snapshot, is kept five minutes and holds the snapshot back two seconds and a half at most.
 */
import { distinctWallets, walletContext } from '../domain/wallet-context';
import { headers } from 'next/headers';
import type { SnapshotWallet, WebPortfolioRequest, WebPortfolioResult } from '../domain/portfolio-snapshot';
import { withSpendable, type BitcoinHoldings } from '../domain/bitcoin-holdings';
import { MAX_BITCOIN_READ } from '../domain/portfolio-request';
import { cloudFlow } from './flow-runtime';
import { provenBitcoinWallet, type ProvenBitcoinWallet } from './bitcoin-wallet/ownership';
import { accountWalletPrincipals } from './history-principals';
import { platformStateHost } from './platform-state-host';
import { readPortfolioSnapshot, SNAPSHOT_MAX_WALLETS } from './portfolio-service';
import { deploymentHolds, type HoldReader } from './wallet-holds';
import type { MarketAdmission } from './portfolio-admission';
import { publicRequestAllowed, WEB_MARKET_LIMIT, WEB_PORTFOLIO_LIMIT, webMarketDeploymentLimit } from './public-request-limit';
import { currentWalletPrincipals, type WalletPrincipal } from './session-principal';

/** This client's market budget, then the deployment's. A refusal leaves every balance, unpriced. */
const deps = { host: () => platformStateHost(process.env) };
export const webMarketAdmission: MarketAdmission = async cost => await publicRequestAllowed(headers, WEB_MARKET_LIMIT, process.env, deps, cost)
  && await publicRequestAllowed(headers, webMarketDeploymentLimit(process.env), process.env, deps, cost);

/** Whether this client may ask for one more snapshot of wallets it has not proven. */
const snapshotAllowed = () => publicRequestAllowed(headers, WEB_PORTFOLIO_LIMIT, process.env, deps);

export type WebPortfolioSeams = { readonly proven?: () => Promise<readonly WalletPrincipal[]>; readonly account?: () => Promise<readonly WalletPrincipal[]>;
  readonly bitcoin?: (accessToken: string | null, address: string) => Promise<Pick<ProvenBitcoinWallet, 'address'> & Partial<ProvenBitcoinWallet>>; readonly spendable?: typeof readSpendable; readonly read?: typeof readPortfolioSnapshot; readonly holds?: HoldReader; readonly admit?: MarketAdmission; readonly allowed?: () => Promise<boolean> };

const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
/** How long a wallet's own read is reused. It decides what can be spent, so no longer than a page keeps its figures; and only while the wallet's balance and mempool are the ones it was read with (`fits`). */
const SPENDABLE_MS = 60_000, SPENDABLE_WAIT_MS = 2_500;
type Spendable = Parameters<typeof withSpendable>[1];
const spendables = new Map<string, { readonly value: Promise<Spendable>; readonly until: number }>();
/** What of a proven wallet its owner can spend now, from the transfer engine's own verified read (plain bitcoin no transfer holds). Never throws. */
async function readSpendable(wallet: Partial<ProvenBitcoinWallet> & { readonly address: string }, settled: boolean): Promise<Spendable> {
  if (!wallet.accountId) return { code: 'BITCOIN_SPENDABLE_NOT_READ' };
  if (wallet.wallet === 'FLOFI_EMBEDDED') return { code: 'BITCOIN_WALLET_SIGNING_UNAVAILABLE' };
  const key = `${wallet.accountId}:${wallet.address}`, hit = settled ? undefined : spendables.get(key);
  if (hit && Date.now() < hit.until) return hit.value;
  const value = (async (): Promise<Spendable> => {
    const args = wallet.publicKey ? [wallet.accountId, wallet.address, null, { publicKey: wallet.publicKey }] : [wallet.accountId, wallet.address];
    const read = await cloudFlow<{ readonly spendableSats: string; readonly reservedSats: string }>('bitcoin-transfer', 'spendable', args).catch(() => null);
    return !read ? { code: 'BITCOIN_SPENDABLE_NOT_READ' } : read.ok ? { spendableSats: read.value.spendableSats, reservedSats: read.value.reservedSats } : { code: read.code };
  })();
  spendables.set(key, { value, until: Date.now() + SPENDABLE_MS });
  void value.then(read => { if ('code' in read) spendables.delete(key); });
  while (spendables.size > 200) spendables.delete(spendables.keys().next().value!);
  return value;
}
const readWith = new WeakMap<object, string>();
/** Whether a kept read is still of this balance: the first snapshot it answers says which one that is. */
function fits(read: Spendable, item: BitcoinHoldings): boolean {
  const balance = `${item.confirmedSats}|${item.pendingSats}`, before = readWith.get(read);
  if (before === undefined) readWith.set(read, balance);
  return before === undefined || before === balance;
}
const KEYS = new Set(['evm', 'solana', 'bitcoin', 'moreBitcoin', 'accessToken', 'settled', 'idle']);
/** The browser's request, or null when it is anything else. */
export function webPortfolioRequest(value: unknown): WebPortfolioRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !KEYS.has(key))) return null;
  const { evm = null, solana = null, bitcoin = null, moreBitcoin = [], accessToken = null, settled = false, idle = false } = value as Record<string, unknown>;
  if ([evm, solana, bitcoin].some(address => address !== null && !text(address, 100)) || accessToken !== null && !text(accessToken, 8_192) || typeof settled !== 'boolean' || typeof idle !== 'boolean'
    || !Array.isArray(moreBitcoin) || moreBitcoin.length >= MAX_BITCOIN_READ || moreBitcoin.some(address => !text(address, 100)) || moreBitcoin.length > 0 && bitcoin === null) return null;
  return { evm, solana, bitcoin, accessToken, settled, ...moreBitcoin.length ? { moreBitcoin } : {}, ...idle ? { idle } : {} } as WebPortfolioRequest;
}

export async function webPortfolioSnapshot(request: WebPortfolioRequest, seams: WebPortfolioSeams = {}): Promise<WebPortfolioResult> {
  // BUILD-FLOFI-PERFORMANCE-CORE-001: a page nobody opened yet never takes prices from the people who are looking at one. The Demo plan's minute is one bucket of
  // about two dozen requests for the whole deployment, so there it is read when the person reaches for the page.
  if (request.idle && process.env.COINGECKO_API_PLAN !== 'pro') return { ok: false, code: 'PORTFOLIO_IDLE_NOT_SERVED' };
  // Read only within this request's proven account. Keep public, connected reads possible
  // on a store outage, but never present an incomplete inventory as an empty portfolio.
  const asked = request.bitcoin === null ? [] : distinctWallets([request.bitcoin, ...request.moreBitcoin ?? []]
    .map(address => ({ namespace: 'bip122' as const, address }))).map(wallet => wallet.address);
  let unavailable = false;
  const failed = () => { unavailable = true; return []; };
  const [proven, account, owned] = await Promise.all([(seams.proven ?? currentWalletPrincipals)().catch(failed), (seams.account ?? (() => accountWalletPrincipals(process.env, { unread: 'throw' })))().catch(failed),
    Promise.all(asked.map(address => (seams.bitcoin ?? provenBitcoinWallet)(request.accessToken ?? null, address).catch((error: unknown) => {
      if (!(error instanceof Error && error.message === 'BITCOIN_WALLET_PROOF_REQUIRED')) unavailable = true;
      return null;
    })))]);
  const bitcoin = owned.filter(wallet => wallet !== null);
  const context = walletContext([
    ...request.evm === null ? [] : [{ namespace: 'eip155' as const, address: request.evm, origin: 'CONNECTED' as const, readable: true }],
    ...request.solana === null ? [] : [{ namespace: 'solana' as const, address: request.solana, origin: 'CONNECTED' as const, readable: true }],
    ...bitcoin.map(wallet => ({ namespace: 'bip122' as const, address: wallet.address, origin: 'CONNECTED' as const, provider: wallet.wallet ?? 'bitcoin', verified: true, readable: true })),
    ...proven.map(wallet => ({ ...wallet, origin: 'PROOF' as const, verified: true, readable: true })),
    ...account.map(wallet => ({ ...wallet, origin: 'ACCOUNT' as const, verified: true, readable: true })),
  ], unavailable ? 'UNAVAILABLE' : 'READY');
  const wallets = context.wallets.filter(wallet => wallet.readable).map(({ namespace, address, verified, connected }): SnapshotWallet =>
    ({ namespace, address, verified, origin: connected ? 'CONNECTED' : 'ACCOUNT' }));
  if (!wallets.length && (unavailable || asked.length)) return { ok: false, code: 'PORTFOLIO_UNAVAILABLE' };
  const chosen = wallets.slice(0, SNAPSHOT_MAX_WALLETS);
  if (chosen.length && !chosen.some(wallet => wallet.verified) && !await (seams.allowed ?? snapshotAllowed)()) return { ok: false, code: 'PORTFOLIO_BUSY' };
  // Not for a page nobody opened.
  const spendable = (wallet: (typeof bitcoin)[number], settled: boolean) => (seams.spendable ?? readSpendable)(wallet, settled).catch((): Spendable => ({ code: 'BITCOIN_SPENDABLE_NOT_READ' }));
  const usable = request.idle ? [] : bitcoin.map(wallet => ({ address: wallet.address, value: spendable(wallet, request.settled === true), again: () => spendable(wallet, true) }));
  const read = await (seams.read ?? readPortfolioSnapshot)({ wallets: chosen, claims: true, holds: seams.holds ?? deploymentHolds(), admit: seams.admit ?? webMarketAdmission, ...request.settled ? { settled: true } : {} });
  if (context.state === 'UNAVAILABLE') return { ok: false, code: 'PORTFOLIO_UNAVAILABLE' };
  if (!read.ok) return read;
  // An answer that comes later is kept for the next read.
  const patience = usable.length ? new Promise<Spendable>(resolve => { setTimeout(() => resolve({ code: 'BITCOIN_SPENDABLE_NOT_READ' }), SPENDABLE_WAIT_MS).unref?.(); }) : null;
  const holdings = await Promise.all((read.snapshot.bitcoin ?? []).map(async (item): Promise<BitcoinHoldings> => {
    const own = usable.find(({ address }) => address === read.snapshot.wallets[item.wallet]?.address);
    if (!own) return item;
    const usual = await Promise.race([own.value, patience!]);
    return withSpendable(item, 'code' in usual || fits(usual, item) ? usual : await Promise.race([own.again(), patience!]));
  }));
  return { ok: true, snapshot: holdings.length ? { ...read.snapshot, bitcoin: holdings } : read.snapshot, omittedWallets: wallets.length - chosen.length,
    bitcoin: !asked.length ? 'NONE' : bitcoin.length < asked.length ? 'NOT_PROVEN' : 'READ' };
}

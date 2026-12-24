// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A07): the portfolio snapshot of the person using this browser, for the chat and the Portfolio page alike.
 *
 * Which wallets: the ones connected on the page, then every wallet this browser proved or its signed-in account holds, up to one snapshot's limit; what is left out is
 * counted, never dropped in silence. The session decides which are verified. A connected address nobody proved here is still read, for its public balances only, as the
 * Dashboard always did; a Bitcoin address is read only when this account proved it. The answer goes to this browser and to no AI model.
 */
import { headers } from 'next/headers';
import type { SnapshotWallet, WebPortfolioRequest, WebPortfolioResult } from '../domain/portfolio-snapshot';
import { provenBitcoinWallet } from './bitcoin-wallet/ownership';
import { accountWalletPrincipals } from './history-principals';
import { platformStateHost } from './platform-state-host';
import { readPortfolioSnapshot, SNAPSHOT_MAX_WALLETS } from './portfolio-service';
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
  readonly bitcoin?: (accessToken: string | null, address: string) => Promise<{ readonly address: string }>; readonly read?: typeof readPortfolioSnapshot; readonly admit?: MarketAdmission; readonly allowed?: () => Promise<boolean> };

const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const KEYS = new Set(['evm', 'solana', 'bitcoin', 'accessToken', 'settled', 'idle']);
/** The browser's request, or null when it is anything else. */
export function webPortfolioRequest(value: unknown): WebPortfolioRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !KEYS.has(key))) return null;
  const { evm = null, solana = null, bitcoin = null, accessToken = null, settled = false, idle = false } = value as Record<string, unknown>;
  if ([evm, solana, bitcoin].some(address => address !== null && !text(address, 100)) || accessToken !== null && !text(accessToken, 8_192) || typeof settled !== 'boolean' || typeof idle !== 'boolean') return null;
  return { evm, solana, bitcoin, accessToken, settled, ...idle ? { idle } : {} } as WebPortfolioRequest;
}

export async function webPortfolioSnapshot(request: WebPortfolioRequest, seams: WebPortfolioSeams = {}): Promise<WebPortfolioResult> {
  // BUILD-FLOFI-PERFORMANCE-CORE-001: a page nobody opened yet never takes prices from the people who are looking at one. The Demo plan's minute is one bucket of
  // about two dozen requests for the whole deployment, so there it is read when the person reaches for the page.
  if (request.idle && process.env.COINGECKO_API_PLAN !== 'pro') return { ok: false, code: 'PORTFOLIO_IDLE_NOT_SERVED' };
  // A session store that does not answer proves nothing: its wallets are not added and a connected one is not verified.
  const [proven, account, bitcoin] = await Promise.all([(seams.proven ?? currentWalletPrincipals)().catch(() => []), (seams.account ?? (() => accountWalletPrincipals()))().catch(() => []),
    request.bitcoin === null ? null : (seams.bitcoin ?? provenBitcoinWallet)(request.accessToken ?? null, request.bitcoin).then(wallet => wallet.address, () => null)]);
  const key = (namespace: string, address: string) => `${namespace}:${namespace === 'eip155' ? address.toLowerCase() : address}`;
  const held = new Map([...proven, ...account].map(wallet => [key(wallet.namespace, wallet.address), wallet])), wallets = new Map<string, SnapshotWallet>();
  for (const [namespace, address] of [['eip155', request.evm], ['solana', request.solana]] as const) if (address !== null)
    wallets.set(key(namespace, address), { namespace, address, verified: held.has(key(namespace, address)), origin: 'CONNECTED' });
  if (bitcoin !== null) wallets.set(key('bip122', bitcoin), { namespace: 'bip122', address: bitcoin, verified: true, origin: 'CONNECTED' });
  for (const [id, wallet] of held) if (!wallets.has(id)) wallets.set(id, { ...wallet, verified: true, origin: 'ACCOUNT' });
  const chosen = [...wallets.values()].slice(0, SNAPSHOT_MAX_WALLETS);
  if (chosen.length && !held.size && bitcoin === null && !await (seams.allowed ?? snapshotAllowed)()) return { ok: false, code: 'PORTFOLIO_BUSY' };
  const read = await (seams.read ?? readPortfolioSnapshot)({ wallets: chosen, admit: seams.admit ?? webMarketAdmission, ...request.settled ? { settled: true } : {} });
  return read.ok ? { ok: true, snapshot: read.snapshot, omittedWallets: wallets.size - chosen.length, bitcoin: request.bitcoin === null ? 'NONE' : bitcoin === null ? 'NOT_PROVEN' : 'READ' } : read;
}

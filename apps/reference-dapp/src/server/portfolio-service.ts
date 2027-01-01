// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A02): the one composer of a person's portfolio for Web chat, the Dashboard, Telegram and MCP. Read-only: it signs,
 * sends, stores and authorizes nothing, and no figure it returns may reach an AI model.
 *
 *  - It composes the existing readers and re-implements none: balances (`wallet-portfolio.ts`), tokens outside the catalog (`token-discovery.ts`), DeFi
 *    positions (`defi-positions.ts`) and a Bitcoin address's balance (`bitcoin-wallet/read.ts`). `domain/portfolio-snapshot.ts` adds up what they return.
 *  - Wallets are an INPUT the caller already authorized. Nothing here resolves, adds or remembers one. A wallet that is not proven (`verified: false`) gets
 *    its public balances only and says so for every protocol; a Bitcoin address is read only when proven.
 *  - One valuation policy (`portfolio-intelligence.ts`): the verified Chainlink feed, then CoinGecko by exact address, then, for a position asset neither can
 *    price, the protocol's own oracle. Never by symbol. All assets of a snapshot are priced together, once each, whatever wallet holds them. CoinGecko
 *    is given contracts and mints, never a wallet address, and its PnL is never asked here.
 *  - `admit` is the caller's market budget. A refusal leaves every balance in place, unpriced with PRICES_UNAVAILABLE.
 *  - Every wallet, network and protocol fails alone. The whole read has a budget, and each step gets its share of what is left of it, so a network or a protocol
 *    that hangs costs itself only: it is reported unavailable, never empty, and what answered beside it, or for another wallet, stays.
 *  - `parts: 'POSITIONS'` (BUILD-FLOFI-POSITION-GUARDIAN-001) is the same read without the wallet around the positions, for a watch that runs all day: no balance, no search
 *    for other tokens, no slot of the balances and no market request. Values come from the verified feeds and the protocols' own oracles, which is every deposit and debt and
 *    every pool of listed coins; a token only a market prices has no value there, with the reason, unless another surface asked for its price a moment ago.
 */
import { walletKey } from '../domain/wallet-context.ts';
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import { solanaLendingApyBps } from '@defi-workflow-engine/reference-compiler';
import { BITCOIN_MAINNET, isSolanaPublicKey, parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import type { PriceFeedAsset } from '../automations/price-source.ts';
import type { DefiPosition, PositionAsset, PositionScan, PositionWallet } from '../domain/defi-positions.ts';
import { nativeCoinOf, networkIdentity } from '../domain/network-registry.ts';
import { peggedAsset } from '../domain/pegged-assets.ts';
import { centsText, valueCents } from '../domain/portfolio-intelligence.ts';
import { buildPortfolioSnapshot, discoveredTokenMark, REWARD_PROTOCOLS, type PortfolioSnapshotResult, type SnapshotAsset, type SnapshotHolds, type SnapshotTransit, type SnapshotLiquidated, type SnapshotNetworkCoverage, type SnapshotProtocolRead, type SnapshotRewardsRead, type SnapshotRisk,
  type SnapshotRowInput, type SnapshotUnpriced, type SnapshotWallet } from '../domain/portfolio-snapshot.ts';
import { displayPriceAsset } from '../domain/price-assets.ts';
import { lendingPositionKey, type LendingPositionAmount } from '../domain/solana-lending-positions.ts';
import { normalizeEvmAddress, shortAddress, type PortfolioNetworkId, type WalletPortfolio } from '../domain/wallet-portfolio.ts';
import type { AaveRewardReader } from './aave-rewards.ts';
import type { AdmissionLimiter } from './admission-limiter.ts';
import { acquireSlot, portfolioLimiter, type MarketAdmission } from './portfolio-admission.ts';
import { planningPrices, portfolioIntelligence, type PortfolioIntelligence } from './portfolio-intelligence.ts';
import { discoverWalletTokens, type NetworkDiscovery, type TokenDiscoverySeams } from './token-discovery.ts';
import type { BitcoinReader } from './universal-router/bitcoin-chain.ts';
import type { HoldReader, WalletHolds } from './wallet-holds.ts';
import { cachedWalletPortfolio, EVM_NETWORKS, portfolioEvmCatalog, portfolioGate, portfolioPriceSource, portfolioSolanaCatalog, readWalletPortfolio, withBudget,
  type WalletPortfolioSeams } from './wallet-portfolio.ts';

type Env = Readonly<Record<string, string | undefined>>;
export const SNAPSHOT_MAX_WALLETS = 6;
/**
 * The time the reads have, and the most each later step (catalogs, feeds, each price request) may add. A snapshot answers within the reads' time and
 * SNAPSHOT_PRICING_MS, whatever hangs.
 */
const SNAPSHOT_BUDGET_MS = 20_000, SNAPSHOT_PRICING_MS = 10_000, STEP_MS = 6_000;
/**
 * How much of the time left a wallet's balances may take (14 s of 20 s: discovery follows them), and the last step before the end. Each reader stops a little
 * before the snapshot does, by its own budget, because only the reader can return the networks that did answer.
 */
const CLAIMS_MS = 3_000, HOLDS_MS = 3_000, BALANCES_SHARE = 0.7, LAST_SHARE = 0.95;
/** How long a snapshot or a channel's balance read waits for one of the process's two read slots before it says it is busy. */
const SLOT_WAIT_MS = 4_000;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
const codeOf = (error: unknown, fallback: string) => error instanceof Error && CODE.test(error.message) ? error.message : fallback;

// ── The canonical value of one wallet's balances (WalletPortfolio v2) ──────────────────────────────────────────────────────────────
/**
 * The snapshot of balances every surface shows is valued ONCE per read, by one policy, on `globalThis`: the Dashboard route, the MCP route and the Telegram
 * webhook can be separate bundles of one process. The raw read's cache decides how long a valuation lives.
 */
type Valuation = { readonly portfolio: WalletPortfolio; /** Every price it needed was answered: the same for whoever asks next. */ readonly settled: boolean };
const holder = globalThis as unknown as Record<symbol, WeakMap<WalletPortfolio, Promise<Valuation>> | undefined>;
const valuations = holder[Symbol.for('flofi.wallet-portfolio.valuations')] ??= new WeakMap();
/**
 * `read` valued by the policy. An unavailable quote never hides a balance or a verified feed. A valuation is shared only when it is whole: one with a price
 * refused or failed, even beside others that were answered, belongs to the caller whose budget or moment it was, and the next caller asks again for itself.
 */
export async function valueWalletPortfolio(read: WalletPortfolio, admit: MarketAdmission): Promise<WalletPortfolio> {
  const joined = valuations.get(read);
  if (joined) { const held = await joined; if (held.settled) return held.portfolio; }
  let unanswered = false;
  const work = portfolioIntelligence.valueMissing(read, admit, () => { unanswered = true; }).then(portfolio => ({ portfolio, settled: portfolio !== read && !unanswered }), () => ({ portfolio: read, settled: false }));
  valuations.set(read, work);
  const result = await work;
  if (!result.settled && valuations.get(read) === work) valuations.delete(read);
  return result.portfolio;
}
/**
 * One wallet's balances as the Dashboard values them, for a surface that reads them itself (MCP, Telegram). A recent read of the wallet is served from the
 * shared cache; an uncached one takes a slot of the shared limiter. Throws PORTFOLIO_BUSY (unknown, never empty) or a closed input code.
 */
export async function readValuedWallet(wallet: PositionWallet, options: { readonly env?: Env; readonly admit: MarketAdmission }): Promise<WalletPortfolio> {
  const env = options.env ?? process.env, input = wallet.namespace === 'eip155' ? { evm: wallet.address, solana: null } : { evm: null, solana: wallet.address };
  const cached = env === process.env ? cachedWalletPortfolio(input) : null;
  if (cached) return valueWalletPortfolio(await cached, options.admit);
  const release = await acquireSlot(portfolioLimiter(), SLOT_WAIT_MS);
  if (!release) throw new Error('PORTFOLIO_BUSY');
  try { return await valueWalletPortfolio(await readWalletPortfolio(input, env), options.admit); } finally { release(); }
}

// ── Input ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The wallets, each normalized and once (a repeated one keeps the first place; proven or connected in either copy counts). Throws a closed code. */
function snapshotWallets(input: readonly SnapshotWallet[]): readonly SnapshotWallet[] {
  if (!Array.isArray(input) || !input.length) throw new Error('PORTFOLIO_NO_ACCOUNT');
  const wallets = new Map<string, SnapshotWallet>();
  for (const wallet of input) {
    let address: string | null = null;
    if (wallet?.namespace === 'eip155') { address = normalizeEvmAddress(wallet.address); if (!address || /^0x0{40}$/.test(address)) throw new Error('PORTFOLIO_EVM_ADDRESS_INVALID'); }
    else if (wallet?.namespace === 'solana') { if (!isSolanaPublicKey(wallet.address)) throw new Error('PORTFOLIO_SOLANA_ADDRESS_INVALID'); address = wallet.address; }
    else if (wallet?.namespace === 'bip122') { address = parseBitcoinAddress(wallet.address)?.address ?? null; if (!address) throw new Error('PORTFOLIO_BITCOIN_ADDRESS_INVALID'); }
    if (address === null) throw new Error('PORTFOLIO_INPUT_INVALID');
    const key = walletKey({ namespace: wallet.namespace, address }), prior = wallets.get(key);
    wallets.set(key, { namespace: wallet.namespace, address, verified: wallet.verified === true || prior?.verified === true,
      origin: wallet.origin === 'CONNECTED' || prior?.origin === 'CONNECTED' ? 'CONNECTED' : 'ACCOUNT' });
  }
  if (wallets.size > SNAPSHOT_MAX_WALLETS) throw new Error('PORTFOLIO_TOO_MANY_WALLETS');
  return [...wallets.values()];
}
/** `work` over `items`, at most `limit` at a time, results in order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) { const index = next++; results[index] = await work(items[index]!, index); } }));
  return results;
}

// ── Bitcoin (one proven address's confirmed balance) ───────────────────────────────────────────────────────────────────────────────
type BitcoinBalance = { /** Confirmed satoshis only: what is still in the mempool is not a balance. */ readonly sats: string; /** The mempool's net effect, signed: stated apart. */ readonly pending: string; readonly observedAt: string };
const bitcoinBalances = new Map<string, { readonly value: Promise<BitcoinBalance>; until: number }>();
/**
 * The existing display reader's confirmed balance, kept 30 s: it also lists transactions, which a portfolio does not need to download every time. `settled`: an
 * operation of this address just settled, so the balance held is dropped, and an earlier read still in flight cannot put it back.
 */
function bitcoinBalance(address: string, env: Env, seams: PortfolioSnapshotSeams, settled: boolean, now: () => Date): Promise<BitcoinBalance> {
  const read = async (): Promise<BitcoinBalance> => {
    const { readBitcoinWallet } = await import('./bitcoin-wallet/read.ts');
    let reader = seams.bitcoin;
    if (!reader) { const { bitcoinIndexerUrls, createEsploraIndexer } = await import('./universal-router/bitcoin-chain.ts');
      reader = { indexers: bitcoinIndexerUrls(env.GRYLOO_BITCOIN_ESPLORA_URLS).map(url => createEsploraIndexer(url)) }; }
    const { confirmedSats, pendingDeltaSats } = await readBitcoinWallet(reader, address);
    return { sats: confirmedSats, pending: pendingDeltaSats, observedAt: now().toISOString() };
  };
  if (seams.bitcoin || env !== process.env) return read();
  if (settled) bitcoinBalances.delete(address);
  const hit = bitcoinBalances.get(address);
  if (hit && Date.now() < hit.until) return hit.value;
  const entry = { value: read(), until: Date.now() + 60_000 };
  bitcoinBalances.set(address, entry);
  entry.value.then(() => { entry.until = Date.now() + 30_000; }, () => { if (bitcoinBalances.get(address) === entry) bitcoinBalances.delete(address); });
  while (bitcoinBalances.size > 200) bitcoinBalances.delete(bitcoinBalances.keys().next().value!);
  return entry.value;
}

// ── One wallet ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type BalanceRead = { readonly balances: WalletPortfolio | null; readonly balancesCode: string | null; readonly discovery: readonly NetworkDiscovery[];
  readonly bitcoin: BitcoinBalance | null };
type WalletRead = BalanceRead & { readonly positions: readonly PositionScan[] | null };
const networkIds = (namespace: SnapshotWallet['namespace']): readonly string[] => namespace === 'eip155' ? EVM_NETWORKS : [namespace === 'solana' ? 'solana' : 'bitcoin'];

export type PortfolioSnapshotSeams = {
  /** The balance read's own seams (also used by discovery and the catalogs, so a test closes every client with one set). */ readonly wallet?: WalletPortfolioSeams;
  readonly discovery?: Pick<TokenDiscoverySeams, 'indexer' | 'budgetMs'>;
  readonly positions?: (wallet: PositionWallet) => Promise<readonly PositionScan[]>;
  readonly prices?: Pick<PortfolioIntelligence, 'references'>;
  readonly bitcoin?: Pick<BitcoinReader, 'indexers'>;
  /** What a wallet can claim on an Aave market. Default: this deployment's own reader. */ readonly rewards?: AaveRewardReader;
  readonly now?: () => Date; readonly budgetMs?: number; readonly slotWaitMs?: number;
  /** Null: not limited (tests). Default: the process's shared portfolio limiter. */ readonly limiter?: AdmissionLimiter | null;
};
const NO_BALANCES: BalanceRead = Object.freeze({ balances: null, balancesCode: null, discovery: [], bitcoin: null });
/** One wallet's balances and the tokens outside the catalog. Never throws: a failure is a code, for the wallet or for one of its networks. */
async function readBalances(wallet: SnapshotWallet, env: Env, seams: PortfolioSnapshotSeams, settled: boolean, now: () => Date, remaining: () => number): Promise<BalanceRead> {
  const none = NO_BALANCES;
  const limited = <T,>(work: () => Promise<T>, ms = remaining()) => withBudget(work, ms, 'PORTFOLIO_READ_TIMEOUT');
  if (wallet.namespace === 'bip122') {
    // A public chain, but not a public question: which address is this person's is theirs to prove first.
    if (!wallet.verified) return { ...none, balancesCode: 'WALLET_UNVERIFIED' };
    try { return { ...none, bitcoin: await limited(() => bitcoinBalance(wallet.address, env, seams, settled, now), remaining() * BALANCES_SHARE) }; }
    catch (error) { return { ...none, balancesCode: codeOf(error, 'BITCOIN_WALLET_READ_UNAVAILABLE') }; }
  }
  const input = wallet.namespace === 'eip155' ? { evm: wallet.address, solana: null } : { evm: null, solana: wallet.address };
  try {
    // A read joined from the shared cache keeps its own budget: it started earlier and with no more time than this share, so it ends in time too.
    const read = await limited(() => readWalletPortfolio(input, env, { ...seams.wallet, ...settled ? { settled } : {},
      budgetMs: Math.min(seams.wallet?.budgetMs ?? Infinity, remaining() * BALANCES_SHARE) }));
    const discovery = await limited(() => discoverWalletTokens(read, env, { ...seams.discovery, ...seams.wallet ? { wallet: seams.wallet } : {}, ...seams.now ? { now: seams.now } : {},
      budgetMs: Math.min(seams.discovery?.budgetMs ?? Infinity, remaining() * LAST_SHARE) }))
      .catch((error: unknown): readonly NetworkDiscovery[] => read.networks.map(network => ({ networkId: network.id, status: 'UNAVAILABLE', code: codeOf(error, 'DISCOVERY_UNAVAILABLE'), observedAt: null, tokens: [] })));
    return { ...none, balances: read, discovery };
  } catch (error) { return { ...none, balancesCode: codeOf(error, 'PORTFOLIO_BALANCES_UNAVAILABLE') }; }
}
/**
 * The position scans of the proven wallets, by their index in `wallets`; null: that wallet's scan did not run. Callers check ownership first (`verified`): an
 * unproven wallet's positions are never read, not merely hidden. The process scans two wallets at once, so these take turns, and each turn gets an equal part
 * of the time left: a protocol that hangs uses up its own wallet's turn and never the next one's. `until`: how long to wait for a slot instead; past it the wallet is
 * BUSY, which is no answer about its protocols.
 */
async function readPositions(wallets: readonly SnapshotWallet[], seams: PortfolioSnapshotSeams, remaining: () => number, until: number | null): Promise<ReadonlyMap<number, readonly PositionScan[] | 'BUSY' | null>> {
  const { POSITION_SCANS_AT_ONCE, readWalletPositions } = await import('./defi-positions.ts');
  const owners = wallets.flatMap((wallet, index) => wallet.verified && wallet.namespace !== 'bip122' ? [{ index, owner: { namespace: wallet.namespace, address: wallet.address } satisfies PositionWallet }] : []);
  const scans = await mapLimit(owners, POSITION_SCANS_AT_ONCE, async ({ owner }, turn) => {
    const share = () => remaining() * LAST_SHARE / Math.ceil((owners.length - turn) / POSITION_SCANS_AT_ONCE), scan = seams.positions;
    if (scan) return withBudget(() => scan(owner), share(), 'POSITION_SCAN_TIMEOUT').catch(() => null);
    // The two slots are the whole process's: another surface's scan is waited for as long as there is time to scan after it, as busy is not a failed protocol.
    for (;;) {
      try { return await readWalletPositions(owner, { budgetMs: share() }); }
      catch (error) {
        if (codeOf(error, '') !== 'POSITION_SCAN_BUSY') return null;
        if (until === null ? remaining() < 1_000 : Date.now() >= until) return until === null ? null : 'BUSY' as const;
      }
      await new Promise<void>(resolve => { setTimeout(resolve, 250); });
    }
  });
  return new Map(owners.map(({ index }, turn) => [index, scans[turn]!]));
}

type HeldWallet = WalletHolds & { readonly wallet: number };
/** What FloFi's records hold of each wallet its caller proved, two at a time, from the database alone. A wallet nobody proved is never asked about: this would say what its owner is doing. */
const heldOf = (wallets: readonly SnapshotWallet[], read: HoldReader, now: () => Date): Promise<readonly HeldWallet[]> =>
  mapLimit(wallets.flatMap(({ namespace, address, verified }, wallet) => verified && namespace !== 'bip122' ? [{ wallet, owner: { namespace, address } }] : []), 2, async ({ wallet, owner }): Promise<HeldWallet> =>
    ({ wallet, ...await withBudget(() => read(owner, now()), HOLDS_MS, 'HOLDS_TIMEOUT').catch((): WalletHolds => ({ code: 'HOLDS_UNAVAILABLE', held: [], landed: [] })) }));
/** A node can answer from the block before the newest one. */
const SETTLE_MS = 1_000;
/** Beside the balances they were read with. Money that left after a balance was read (it is kept for 30 seconds) is still in that figure, so it is held as maybe gone; money that left before is not, and a bridge's is on its way. */
export function besideBalances(wallets: readonly HeldWallet[], networks: readonly SnapshotNetworkCoverage[]): readonly SnapshotHolds[] {
  return wallets.map(({ wallet, code, held, landed }) => {
    const all = new Map(held.map(item => [item.asset, item])), inTransit: SnapshotTransit[] = [];
    for (const { asset, network, units, at, to } of landed) {
      const observedAt = networks.find(item => item.wallet === wallet && item.network === network)?.observedAt, before = all.get(asset);
      if (observedAt && Date.parse(observedAt) < Date.parse(at) + SETTLE_MS) all.set(asset, { asset, units: (BigInt(before?.units ?? 0) + BigInt(units)).toString(), sent: (BigInt(before?.sent ?? 0) + BigInt(units)).toString(), operations: (before?.operations ?? 0) + 1 });
      else if (to !== undefined) inTransit.push({ asset, units, from: network, to });
    }
    return { wallet, code, held: [...all.values()], inTransit };
  });
}

// ── Rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A row before pricing. `trusted`: FloFi's catalog, registry or a protocol FloFi reads vouches for the asset, so no liquidity floor applies. */
type Draft = { readonly row: Omit<SnapshotRowInput, 'price' | 'unpriced'>; readonly chain: string; readonly price: SnapshotRowInput['price']; readonly unpriced: SnapshotUnpriced | null;
  readonly trusted: boolean; readonly suspicious: boolean; readonly lures?: boolean; readonly mocked: boolean; readonly oracle: { readonly usd: string; readonly observedAt: string } | null;
  /** What the pool of a position holds of one of its tokens: priced with the rows to value the pool (`withPoolValues`), and never a row of the wallet. */ readonly reserve?: true;
  /** The asset whose price is this one's: an aToken paid as a reward is worth its own reserve, one for one. Absent: its own. */ readonly pricedAs?: string;
  /** A verified pool's own price, for this side of a position in it: `price` of the other token for one of the token at `base`. */ readonly pool?: PoolSide };
type PoolSide = { readonly side: number; readonly base: number; readonly price: string };
type CatalogEntry = { readonly symbol: string; readonly name: string; readonly logo: string | null };
type Catalogs = ReadonlyMap<string, ReadonlyMap<string, CatalogEntry> | null>;
const BITCOIN_ASSET: SnapshotAsset = Object.freeze({ key: 'bitcoin:native', group: 'BTC', address: null, symbol: 'BTC', name: 'Bitcoin', decimals: 8, logo: null });
/** The verified feed an exact asset follows (its own identity on that chain, never its symbol), or null. */
const priceAddress = (draft: Draft) => draft.pricedAs ?? draft.row.asset.address;
const feedOf = (chain: string, address: string | null, decimals: number): PriceFeedAsset | null => chain === BITCOIN_MAINNET ? 'BTC'
  : displayPriceAsset(address === null ? { chainId: chain, nativeId: nativeCoinOf(chain)?.symbol ?? '', decimals } : { chainId: chain, address, decimals });
function assetOf(network: string, chain: string, asset: { readonly address: string | null; readonly symbol: string; readonly name: string | null; readonly decimals: number; readonly logo: string | null }): SnapshotAsset {
  const address = asset.address === null ? null : chain.startsWith('eip155:') ? asset.address.toLowerCase() : asset.address, key = `${network}:${address ?? 'native'}`;
  return { key, group: feedOf(chain, address, asset.decimals) ?? key, address, symbol: asset.symbol, name: asset.name, decimals: asset.decimals, logo: asset.logo };
}
const positive = (units: string | null | undefined): units is string => typeof units === 'string' && /^[0-9]+$/.test(units) && BigInt(units) > 0n;

function balanceDrafts(wallet: number, read: WalletPortfolio): Draft[] {
  return read.holdings.map(holding => {
    const shown = holding.displayUnits !== null, basis = holding.displayBasis === 'RAW' || holding.displayBasis === 'STOCK_MULTIPLIER';
    return { chain: holding.chain, trusted: true, suspicious: false, mocked: holding.provenance === 'MOCKED', oracle: null, price: holding.price && holding.price.source !== 'DEXSCREENER' ? { ...holding.price, source: holding.price.source } : null,
      unpriced: !shown ? 'BALANCE_UNAVAILABLE' : !basis ? 'DISPLAY_BASIS_UNSUPPORTED' : null,
      row: { wallet, network: holding.networkId, kind: 'LIQUID', protocol: null, positionId: null, asset: assetOf(holding.networkId, holding.chain, holding), units: holding.units,
        ...holding.displayUnits !== holding.units ? { displayUnits: holding.displayUnits } : {}, ...holding.frozenUnits !== undefined ? { frozenUnits: holding.frozenUnits } : {},
        discovery: 'CATALOG', catalog: true, apyPercent: null } };
  });
}
function discoveryDrafts(wallet: number, networks: readonly NetworkDiscovery[], mocked: boolean): Draft[] {
  return networks.flatMap(network => network.tokens.map((token): Draft => ({ chain: token.chain, trusted: false, suspicious: token.suspicious, lures: token.lures, mocked, oracle: null, price: null,
    unpriced: token.displayUnits === null ? token.suspicious ? 'SUSPECTED_SPAM' : 'BALANCE_UNAVAILABLE' : token.displayBasis !== 'RAW' ? 'DISPLAY_BASIS_UNSUPPORTED' : null,
    row: { wallet, network: token.networkId, kind: token.kind, protocol: null, positionId: null, asset: assetOf(token.networkId, token.chain, { ...token, logo: null }), units: token.units,
      ...token.displayUnits !== token.units ? { displayUnits: token.displayUnits } : {}, ...token.frozenUnits !== undefined ? { frozenUnits: token.frozenUnits } : {}, discovery: token.source, catalog: false, apyPercent: null } })));
}
/** A percent APY from the APR in basis points a Solana protocol states, by the one conversion FloFi uses for it; null when it was not read. */
function apyOfApr(aprBps: number | null | undefined): string | null {
  const bps = solanaLendingApyBps(aprBps ?? null);
  if (bps === null) return null;
  const size = Math.abs(bps), fraction = String(size % 100).padStart(2, '0').replace(/0+$/, '');
  return `${bps < 0 ? '-' : ''}${Math.floor(size / 100)}${fraction ? `.${fraction}` : ''}`;
}
const positionIdOf = (scan: PositionScan, position: DefiPosition): string => position.lending ? lendingPositionKey(position.lending.ref)
  : position.type === 'LIQUIDITY' ? `${scan.chain}:${scan.protocol}:${position.id}` : `${scan.chain}:${scan.protocol}`;
/** Whether the rewards of each position of a scan were read. A protocol that states them and says nothing (an API from before this build) did not say zero. */
function rewardsRead(wallet: number, network: string, scan: PositionScan): SnapshotRewardsRead[] {
  if (!REWARD_PROTOCOLS.has(scan.protocol)) return [];
  const states = new Map<string, NonNullable<DefiPosition['rewards']> | undefined>();
  for (const position of scan.positions) { const id = positionIdOf(scan, position); states.set(id, states.get(id) ?? position.rewards); }
  return [...states].map(([positionId, rewards]) => ({ wallet, network, protocol: scan.protocol, positionId, code: rewards?.state === 'READ' ? null : rewards?.state === 'UNREAD' ? rewards.code : 'REWARDS_NOT_READ' }));
}
const LENDING_KIND = { SUPPLIED: 'SUPPLIED', VARIABLE_DEBT: 'DEBT', LIQUIDITY: 'LIQUIDITY' } as const;
function positionDrafts(wallet: number, scan: PositionScan, network: string, catalogs: Catalogs): Draft[] {
  const catalog = catalogs.get(network) ?? null, mocked = scan.provenance !== 'PUBLIC_MAINNET', solana = scan.chain.startsWith('solana:');
  const verified = (position: DefiPosition) => position.liquidity?.manageable.ok === true || scan.protocol === 'Orca Whirlpools';
  // Uniswap states its price as token0 for one token1, Orca and Meteora as token1 for one token0 (`LiquidityPositionView.price`).
  const base = scan.protocol === 'Orca Whirlpools' || scan.protocol === 'Meteora DLMM' ? 0 : 1, poolSide = (position: DefiPosition, side: number): { readonly pool?: PoolSide } => {
    const price = position.liquidity?.currentPrice;
    return verified(position) && position.assets.length === 2 && price && /^[0-9]+(?:\.[0-9]+)?$/.test(price) ? { pool: { side, base, price } } : {};
  };
  // Whoever compares a position with its pool, or with what went into it, needs the pool itself and the position's liquidity, exactly.
  const poolOf = ({ liquidity: view, pool }: DefiPosition, side: number): { readonly pool?: NonNullable<SnapshotRowInput['pool']> } => !view?.ref || !view.currentPrice || side !== 0 && side !== 1 ? {} : { pool: { address: view.ref.pool, side, liquidity: view.liquidity, base,
    price: view.currentPrice, fee: pool?.lpFeeBps === undefined ? null : { tier: view.feeTier, lpBps: pool.lpFeeBps } } };
  const draft = (position: DefiPosition, positionId: string, asset: PositionAsset, kind: SnapshotRowInput['kind'], units: string | null, apyPercent: string | null, apyRewardedPercent: string | null = null): Draft => {
    const listed = catalog?.get(solana ? asset.address : asset.address.toLowerCase()) ?? null;
    return { chain: scan.chain, mocked, suspicious: false, price: null, unpriced: null, ...position.type === 'LIQUIDITY' ? poolSide(position, position.assets.indexOf(asset)) : {},
      // A lending market lists its own assets. A liquidity position can hold any token (and anyone can send one): it counts only inside the catalog, in a
      // pool FloFi verified, or with enough liquidity behind its price.
      trusted: position.type !== 'LIQUIDITY' || listed !== null || verified(position),
      oracle: asset.oraclePriceUsd && scan.observedAt ? { usd: asset.oraclePriceUsd, observedAt: scan.observedAt } : null,
      row: { wallet, network, kind, protocol: scan.protocol, positionId, asset: assetOf(network, scan.chain, { ...asset, symbol: listed?.symbol ?? asset.symbol, name: listed?.name ?? null, logo: listed?.logo ?? null }),
        units, discovery: 'POSITION', catalog: listed !== null, apyPercent, ...apyRewardedPercent !== null ? { apyRewardedPercent } : {},
        ...kind === 'LIQUIDITY' && position.liquidity ? { rangeState: position.liquidity.rangeState } : {}, ...kind === 'LIQUIDITY' && position.pool ? { range: position.pool.range, poolTvlUsd: null } : {},
        ...kind === 'LIQUIDITY' && position.locked ? { locked: true } : {}, ...kind === 'LIQUIDITY' && verified(position) ? { poolVerified: true } : {}, ...kind === 'LIQUIDITY' ? poolOf(position, position.assets.indexOf(asset)) : {},
        ...kind === 'SUPPLIED' && (position.collateralEnabled === false || position.collateralEnabled === null) ? { collateral: position.collateralEnabled } : {}, ...position.readOnly || position.lending?.manageable === false ? { readOnly: true as const } : {} } };
  };
  /** What the protocol's own program owes the position beside the rest: each token once, and one that is owed nothing too, because that was read. */
  const rewards = (position: DefiPosition, positionId: string): Draft[] => position.rewards?.state !== 'READ' ? [] : position.rewards.items.map(({ units, recorded, waiting, ...item }) => {
    const reward = draft(position, positionId, { ...item, units, valuation: null }, 'REWARD', units, null);
    // Trusted as the other tokens of its position are: a lending market's own farm, but not a pool anyone can open to pay a token of theirs (`draft`).
    return { ...reward, row: { ...reward.row, ...recorded ? { recorded } : {}, ...waiting ? { waiting } : {} } };
  });
  return scan.positions.flatMap(position => {
    // An Aave account is one position: every supply backs every debt. A lending view or a liquidity NFT is its own.
    const positionId = positionIdOf(scan, position);
    const rates = position.lending ? position.type === 'VARIABLE_DEBT' ? position.lending.borrowed : position.lending.supplied : [];
    const rate = (asset: PositionAsset, i: number): LendingPositionAmount | undefined => rates[i]?.mint === asset.address ? rates[i] : rates.find(entry => entry.mint === asset.address);
    const rows = position.assets.map((asset, i) => { const own = position.lending ? rate(asset, i) : undefined;
      return draft(position, positionId, asset, LENDING_KIND[position.type], asset.units, position.type === 'LIQUIDITY' ? null : position.lending ? apyOfApr(own?.aprBps) : position.apyPercent ?? null,
        // Rewards a protocol pays into the deposit itself compound with it, exactly as the yield market of the same deposit states them (`yield-service.ts`).
        position.type === 'SUPPLIED' && typeof own?.aprBps === 'number' && own.rewardsAprBps ? apyOfApr(own.aprBps + own.rewardsAprBps) : null); });
    if (position.type !== 'LIQUIDITY') return [...rows, ...rewards(position, positionId)];
    // What a collection would pay now, when the protocol's own collect could be read: nothing is an answer too, and a watch needs it to know that the fees were collected. Else what
    // it already recorded as owed, marked: more can have accrued since, so an amount that is not recorded says nothing. Listed, never in gross.
    const collectable = position.liquidity?.collectable ?? null, reserves = position.pool?.reserves ?? null;
    const fees = position.assets.flatMap((asset, i): Draft[] => {
      if (collectable) return /^[0-9]+$/.test(collectable[i] ?? '') ? [draft(position, positionId, asset, 'COLLECTABLE_FEE', collectable[i]!, null)] : [];
      if (!positive(asset.recordedOwedUnits)) return [];
      const fee = draft(position, positionId, asset, 'COLLECTABLE_FEE', asset.recordedOwedUnits, null);
      return [{ ...fee, row: { ...fee.row, recorded: true } }];
    });
    return [...rows, ...fees, ...rewards(position, positionId), ...reserves ? position.assets.map((asset, i): Draft => ({ ...draft(position, positionId, asset, 'LIQUIDITY', reserves[i] ?? null, null), reserve: true })) : []];
  });
}

/**
 * What an Aave account can claim, by the reader the Guardian uses (`aave-rewards.ts`), as rows of the same position. Asked only where the wallet has a position there now, and only when the caller wants what can be
 * collected (`claims`): a rule compares none of it, and a Guardian asks the reader itself. A read that failed is said, never a zero.
 */
async function aaveRewards(wallets: readonly SnapshotWallet[], reads: readonly WalletRead[], env: Env, reader: AaveRewardReader | undefined, now: () => Date, step: () => number): Promise<{ readonly drafts: readonly Draft[]; readonly read: readonly SnapshotRewardsRead[] }> {
  const accounts = reads.flatMap((read, wallet) => (read.positions ?? []).filter(scan => scan.protocol === 'Aave V3' && scan.positions.length > 0 && scan.provenance === 'PUBLIC_MAINNET').map(scan => ({ wallet, scan, network: networkIdentity(scan.chain)!.key })));
  if (!accounts.length) return { drafts: [], read: [] };
  const ask = reader ?? (await import('./aave-rewards.ts')).deploymentAaveRewards(env);
  const found = await Promise.all(accounts.map(async ({ wallet, scan, network }): Promise<{ readonly drafts: readonly Draft[]; readonly read: readonly SnapshotRewardsRead[] }> => {
    const positionId = `${scan.chain}:${scan.protocol}`, base = { wallet, network, protocol: scan.protocol, positionId };
    const read = await withBudget(() => ask(network, wallets[wallet]!.address, now()), step(), 'AAVE_REWARDS_UNAVAILABLE').catch(() => ({ ok: false as const, code: 'AAVE_REWARDS_UNAVAILABLE' }));
    // A market without a rewards contract is nothing to miss. Anything else that did not answer is.
    if (!read.ok) return { drafts: [], read: read.code === 'AAVE_REWARDS_UNSUPPORTED' ? [] : [{ ...base, code: read.code }] };
    return { read: [{ ...base, code: null }], drafts: read.rewards.map(({ address, units, decimals, underlying }): Draft => ({ chain: scan.chain, trusted: true, suspicious: false, mocked: false, oracle: null, price: null, unpriced: null, ...underlying ? { pricedAs: underlying } : {},
      row: { ...base, kind: 'REWARD', asset: assetOf(network, scan.chain, { address, symbol: symbolOf(scan.chain, underlying ?? address, underlying !== null) ?? shortAddress(address), name: null, decimals, logo: null }), units, discovery: 'POSITION', catalog: false, apyPercent: null } })) };
  }));
  return { drafts: found.flatMap(item => item.drafts), read: found.flatMap(item => item.read) };
}
/** What a market's own registry calls one of its assets; an aToken takes the name Aave gives it. */
function symbolOf(chain: string, address: string, aToken: boolean): string | null {
  const reserve = AAVE_V3_MARKETS.find(market => market.chain === chain)?.reserves.find(item => item.asset.toLowerCase() === address.toLowerCase());
  return reserve ? `${aToken ? 'a' : ''}${reserve.symbol}` : null;
}

// ── Coverage and risk ────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Lending notices that leave no seen position out: a class of obligations not searched, or rates not read beside positions that were. */
const LIMITED_NOTICES: ReadonlySet<string> = new Set(['KAMINO_LEND_DISCOVERY_VANILLA_IDS_ONLY', 'SOLANA_LENDING_RATES_UNAVAILABLE']);
type ScanFacts = Pick<typeof import('./defi-positions.ts'), 'positionScanSources' | 'LENDING_PROTOCOLS'>;
function protocolRead(wallet: number, network: string, scan: PositionScan, lending: boolean, enabled: boolean): SnapshotProtocolRead {
  // NETWORK_UNAVAILABLE is a protocol this deployment does not serve on that network: configuration, not an outage (an outage is UNAVAILABLE). Where the
  // network itself is served, the wallet can still hold a deposit or a debt there (its share and debt tokens are left out of the balances for the scan that
  // did not run): a gap. On a network that is off, or without that market, there is nothing the snapshot covers.
  const off = scan.status === 'NETWORK_UNAVAILABLE', status = off ? 'UNSUPPORTED' : scan.status, notices = scan.notices ?? [];
  const limited = status === 'PARTIAL' && notices.length > 0 && notices.every(notice => LIMITED_NOTICES.has(notice.code));
  // Every position it found is said: each notice is about rates alone, or names a position that was liquidated. A pool scan has no notices and says it itself.
  const accounted = status === 'PARTIAL' && (scan.accounted === true || notices.length > 0 && notices.every(notice => notice.code === 'SOLANA_LENDING_RATES_UNAVAILABLE'
    || notice.position !== null && scan.liquidated?.some(key => key.endsWith(`:${notice.position}`))));
  return { wallet, network, protocol: scan.protocol, status, observedAt: scan.observedAt, lending, gap: status === 'PARTIAL' ? limited ? 'LIMITED' : 'MISSING' : off && enabled ? 'MISSING' : 'NONE',
    ...accounted ? { accounted } : {}, ...status === 'PARTIAL' && scan.otherPools ? { otherPools: true } : {}, ...scan.kamino ? { kamino: scan.kamino } : {} };
}
/** The scans a wallet would have had, when none ran: nothing on a network this deployment does not enable. */
const unscanned = (wallet: number, namespace: 'eip155' | 'solana', status: 'WALLET_UNVERIFIED' | 'UNAVAILABLE', facts: ScanFacts, enabled: (network: string) => boolean): SnapshotProtocolRead[] =>
  facts.positionScanSources(namespace).map(source => ({ wallet, network: networkIdentity(source.chain)!.key, protocol: source.protocol, status, observedAt: null,
    lending: facts.LENDING_PROTOCOLS.has(source.protocol), gap: 'MISSING' as const })).filter(scan => enabled(scan.network));
/** Aave's 18-decimal health factor with 4 places, rounded down (never safer than it is); null for anything else. */
function healthFactor(value: string): string | null {
  if (!/^\d{1,78}$/.test(value)) return null;
  const raw = BigInt(value);
  return `${raw / 10n ** 18n}.${(raw % 10n ** 18n / 10n ** 14n).toString().padStart(4, '0')}`;
}
function riskRows(wallet: number, network: string, scan: PositionScan): SnapshotRisk[] {
  const base = { wallet, network, protocol: scan.protocol };
  if (scan.risk) return [{ ...base, positionId: `${scan.chain}:${scan.protocol}`, healthFactor: healthFactor(scan.risk.healthFactor), ltvBps: scan.risk.ltvBps ?? null,
    liquidationLtvBps: Number(scan.risk.liquidationThresholdBps) }];
  const views = new Map(scan.positions.flatMap(position => position.lending ? [[lendingPositionKey(position.lending.ref), position.lending] as const] : []));
  return [...views].flatMap(([positionId, { risk, borrowed }]) => {
    if (risk.model === 'NONE' || !borrowed.some(entry => entry.units === null || positive(entry.units))) return [];
    return [{ ...base, positionId, healthFactor: null, ...risk.model === 'KAMINO_LTV' ? { ltvBps: risk.ltvBps, liquidationLtvBps: risk.liquidationLtvBps, ...risk.unread ? { unread: risk.unread } : {} }
      : { ltvBps: risk.debtRatioBps, liquidationLtvBps: risk.liquidationThresholdBps } }];
  });
}

// ── Prices ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Every draft priced by the one policy: each feed observed once, each CoinGecko asset asked once, the oracle last. */
async function price(drafts: readonly Draft[], env: Env, seams: PortfolioSnapshotSeams, admit: MarketAdmission | undefined, now: () => Date, step: () => number): Promise<readonly SnapshotRowInput[]> {
  const wants = (draft: Draft) => draft.unpriced === null && positive(draft.row.units);
  const feed = (draft: Draft) => feedOf(draft.chain, priceAddress(draft), draft.row.asset.decimals);
  // The balance read already observed the feeds of what it found: the newest of those serves every row of that asset, so one snapshot has one price for it.
  const feeds = new Map<PriceFeedAsset, NonNullable<SnapshotRowInput['price']>>();
  for (const draft of drafts) {
    const asset = feed(draft);
    if (asset && draft.price && draft.price.source !== 'COINGECKO' && Date.parse(draft.price.observedAt) > Date.parse(feeds.get(asset)?.observedAt ?? '1970-01-01T00:00:00Z')) feeds.set(asset, draft.price);
  }
  const source = portfolioPriceSource(env, seams.wallet);
  const missing = [...new Set(drafts.filter(wants).flatMap(draft => feed(draft) ?? []))].filter(asset => !feeds.has(asset) && source?.assets.includes(asset));
  await Promise.all(missing.map(async asset => {
    const result = await withBudget(() => source!.observe(asset, now()), step(), 'PRICE_TIMEOUT').catch(() => null);
    if (result?.ok) feeds.set(asset, { usd: result.observation.priceUsd, source: result.observation.source, observedAt: result.observation.observedAt });
  }));
  // Test data takes only a test price (as everywhere), and a real balance never takes a price for a harness's.
  const fromFeed = (draft: Draft) => { const asset = feed(draft), found = asset ? feeds.get(asset) : undefined; return found && (!draft.mocked || found.source === 'FIXTURE' || draft.price === found) ? found : null; };
  // A receipt counts in no total: its market is asked about only when its text looks like a lure, to tell a real share from spam.
  const receipt = (draft: Draft) => draft.row.kind === 'RECEIPT', open = drafts.filter(draft => wants(draft) && !draft.mocked && draft.chain !== BITCOIN_MAINNET && !fromFeed(draft) && (!receipt(draft) || draft.suspicious));
  // Two charges of one pass: assets FloFi knows first, so a wallet full of airdrops can never spend the budget its real balances need.
  // Rewards are in the second one: they are in no total, so they never take the place of what is.
  const first = (draft: Draft) => draft.trusted && draft.row.kind !== 'REWARD';
  // The snapshot sizes money: a rebalance, an amount written in dollars, a funding plan, an automation's condition. DEX Screener prices none of its rows.
  const { references } = seams.prices ?? planningPrices, unanswered = () => ({ unvalued: 'PRICES_UNAVAILABLE' as const });
  const ask = (list: readonly Draft[]) => withBudget(() => references(list.map(draft => ({ chain: draft.chain, address: priceAddress(draft) })), admit), step(), 'PRICE_TIMEOUT').catch(() => unanswered);
  const known = await ask(open.filter(first)), others = await ask(open.filter(draft => !first(draft)));
  return drafts.map((draft): SnapshotRowInput => {
    if (!wants(draft)) return { ...draft.row, price: null, unpriced: draft.unpriced };
    if (receipt(draft) && !draft.suspicious) return { ...draft.row, price: null, unpriced: 'NO_PRICE' };
    const verified = fromFeed(draft);
    if (verified) return { ...draft.row, price: verified, unpriced: null };
    const answer = draft.mocked || draft.chain === BITCOIN_MAINNET ? { unvalued: 'NO_PRICE' as const } : (first(draft) ? known : others)({ chain: draft.chain, address: priceAddress(draft) });
    // An answer that states no market cap for any token did not say that this one is not verified: for a token nobody else vouches for, that price was not read whole.
    const registered = peggedAsset(draft.row.network, draft.row.asset.address) !== null, quoted = 'quote' in answer ? answer.quote : null, unread = quoted?.capUnread === true && !draft.trusted && !registered && !receipt(draft);
    const foreign = quoted?.source === 'DEXSCREENER', quote = unread || foreign ? null : quoted, unknown = unread || foreign || 'unvalued' in answer && answer.unvalued === 'PRICES_UNAVAILABLE';
    // A price that could not be asked says nothing about the token: it is then unpriced for that reason, never called spam for it.
    if (!draft.trusted && !unknown) {
      const mark = discoveredTokenMark({ suspicious: draft.suspicious, priced: quote !== null, units: draft.row.units, decimals: draft.row.asset.decimals,
        priceUsd: quote?.priceUsd ?? null, reserveUsd: quote?.reserveUsd ?? null, marketCapUsd: quote?.marketCapUsd ?? null, registered, lures: draft.lures ?? false, receipt: receipt(draft) });
      if (mark) return { ...draft.row, price: null, unpriced: mark };
    }
    if (quote && !receipt(draft)) return { ...draft.row, price: { usd: quote.priceUsd, source: 'COINGECKO', observedAt: quote.freshAt! }, unpriced: null };
    if (draft.oracle && !draft.mocked) return { ...draft.row, price: { ...draft.oracle, source: 'PROTOCOL_ORACLE' }, unpriced: null };
    return { ...draft.row, price: null, unpriced: unknown ? 'PRICES_UNAVAILABLE' : 'NO_PRICE' };
  });
}
const DOLLAR_CENTS = 100n;
/** One dollar for a coin FloFi registers as a dollar coin by its exact address, or null for any other asset. */
const dollarOf = ({ network, asset }: Pick<SnapshotRowInput, 'network' | 'asset'>): string | null => peggedAsset(network, asset.address) ? '1' : null;
/** `units` of one side of a pool in cents, at the pool's own price and the USD price of the other side's token. */
function centsInPool(units: string, decimals: number, { side, base, price }: PoolSide, otherUsd: string): bigint | null {
  const [whole = '', fraction = ''] = price.split('.'), digits = BigInt(whole + fraction), scale = 10n ** BigInt(fraction.length);
  // First as an amount of the other token, with more places than either has.
  return digits === 0n ? null : side === base ? valueCents(String(BigInt(units) * digits), decimals + fraction.length, otherUsd) : valueCents(String(BigInt(units) * scale * 10n ** 18n / digits), decimals + 18, otherUsd);
}
/**
 * The rows without the pools' own holdings, each pool's position with their value: both tokens at the prices the rows use, or null when one of them has none. A side without a price says what
 * it is worth in a pool FloFi verified, up to what that pool holds of the other token: anyone can open the pool of two listed tokens that nobody uses, at a price nobody would pay. Where that limit alone
 * makes it small, what it is worth is not known. A registered dollar coin without a price here (USDG) counts as one dollar for this, and only for this.
 */
function withPoolValues(drafts: readonly Draft[], priced: readonly SnapshotRowInput[]): readonly SnapshotRowInput[] {
  const pools = new Map<string, bigint | null>(), sides = new Map<string, { readonly usd: string; readonly cents: bigint }>(), keyOf = (row: Pick<SnapshotRowInput, 'wallet' | 'positionId'>) => `${row.wallet}|${row.positionId}`;
  for (const [i, { reserve, pool }] of drafts.entries()) {
    if (!reserve) continue;
    const { units, asset, price: quote } = priced[i]!, key = keyOf(priced[i]!), before = pools.get(key);
    const cents = units === null ? null : /^0+$/.test(units) ? 0n : quote ? valueCents(units, asset.decimals, quote.usd) : null;
    pools.set(key, cents === null || before === null ? null : (before ?? 0n) + cents);
    const usd = quote?.usd ?? dollarOf(priced[i]!), held = units === null || !usd ? null : quote ? cents : valueCents(units, asset.decimals, usd);
    if (pool && usd && held !== null) sides.set(`${key}|${pool.side}`, { usd, cents: held });
  }
  return priced.flatMap((row, i) => {
    const { reserve, pool } = drafts[i]!, value = row.kind === 'LIQUIDITY' ? pools.get(keyOf(row)) : undefined;
    if (reserve) return [];
    const other = pool && row.price === null && positive(row.units) ? sides.get(`${keyOf(row)}|${1 - pool.side}`) : undefined, own = other ? centsInPool(row.units!, row.asset.decimals, pool!, other.usd) : null;
    // A dollar coin is worth its own amount, whatever its pool says.
    const dollar = pool && row.price === null && positive(row.units) ? dollarOf(row) : null, coin = dollar ? valueCents(row.units!, row.asset.decimals, dollar) : null;
    const worth = coin ?? (other && own !== null ? own < other.cents ? own : other.cents : null), limited = coin === null && own !== null && worth !== null && worth < DOLLAR_CENTS && own >= DOLLAR_CENTS;
    return [{ ...row, ...typeof value === 'bigint' ? { poolTvlUsd: centsText(value) } : {}, ...worth !== null && !limited ? { poolValueUsd: centsText(worth) } : {} }];
  });
}
/** What FloFi's execution catalog calls the assets of a network, by address; null when it could not be read (nothing is then taken as listed). */
async function catalogOf(network: PortfolioNetworkId, mode: 'live' | 'harness', seams: PortfolioSnapshotSeams): Promise<ReadonlyMap<string, CatalogEntry> | null> {
  try {
    if (network === 'solana') return new Map((await portfolioSolanaCatalog(mode, seams.wallet)).assets.map(asset => [asset.mint, { symbol: asset.symbol, name: asset.name, logo: asset.logoUrl }] as const));
    return new Map((await portfolioEvmCatalog(network, mode, seams.wallet)).assets.flatMap(asset => asset.address
      ? [[asset.address.toLowerCase(), { symbol: asset.symbol, name: asset.name, logo: asset.logoUrl }] as const] : []));
  } catch { return null; }
}

// ── The snapshot ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The market budget of the positions alone: nothing is requested. */
const NO_MARKET: MarketAdmission = async () => false;
/** Whether this deployment serves each network, by the gate the balances ask, for a read without balances. A gate that did not answer may serve it: what was not read there is a gap. */
async function servedNetworks(networks: readonly string[], env: Env, seams: PortfolioSnapshotSeams, step: () => number): Promise<ReadonlySet<string>> {
  const gate = seams.wallet?.mode ?? ((network: PortfolioNetworkId, signal?: AbortSignal) => portfolioGate(network, env, signal));
  const served = await Promise.all([...new Set(networks)].map(async network =>
    [network, await withBudget(signal => gate(network as PortfolioNetworkId, signal), step(), 'GATE_TIMEOUT').then(mode => mode !== 'off', () => true)] as const));
  return new Set(served.flatMap(([network, on]) => on ? [network] : []));
}
/**
 * The portfolio snapshot of up to SNAPSHOT_MAX_WALLETS wallets the caller authorized, the same for every surface. `ok: false` only for a closed input code
 * (PORTFOLIO_NO_ACCOUNT, PORTFOLIO_TOO_MANY_WALLETS, PORTFOLIO_INPUT_INVALID, PORTFOLIO_<NAMESPACE>_ADDRESS_INVALID) or PORTFOLIO_BUSY; every other failure is inside
 * the snapshot, on the network, protocol or price it concerns. `settled`: an operation of these wallets just settled, so their earlier balances are dropped
 * (positions are dropped where the operation is reconciled, `forgetWalletPositions`). `admit` absent: this call is not metered here. `parts`: POSITIONS reads what the
 * protocols say of the wallets and nothing else (above). PORTFOLIO_BUSY then means that the process had no room to scan any of them, so nothing was asked.
 */
export async function readPortfolioSnapshot({ wallets: input, env = process.env, seams = {}, admit, settled = false, parts = 'ALL', claims = false, holds, without = [] }: { readonly wallets: readonly SnapshotWallet[]; readonly env?: Env;
  readonly seams?: PortfolioSnapshotSeams; readonly admit?: MarketAdmission; readonly settled?: boolean; readonly parts?: 'ALL' | 'POSITIONS'; /** Also what can be claimed on Aave, which only a surface that shows it asks for. */ readonly claims?: boolean;
  /** BUILD-FLOFI-UFA-002: also what FloFi's own records hold of the proven wallets (`wallet-holds.ts`). Absent: nobody asked, and no part of a balance can be called free. */ readonly holds?: HoldReader;
  /** BUILD-FLOFI-AVALANCHE-001: networks this reader does not serve. They are read with the others, which they share every cache with, and nothing of them is in the answer: no row, total, risk or gap. */ readonly without?: readonly string[] }): Promise<PortfolioSnapshotResult> {
  let wallets: readonly SnapshotWallet[];
  try { wallets = snapshotWallets(input); } catch (error) { return { ok: false, code: codeOf(error, 'PORTFOLIO_INPUT_INVALID') }; }
  const alone = parts === 'POSITIONS', waitMs = seams.slotWaitMs ?? SLOT_WAIT_MS;
  // One slot for all the balances, however many wallets there are: they are read together, through the same paced clients. None when they are all in the cache, or not asked for.
  const cached = alone || env === process.env && !seams.wallet && !settled && wallets.every(({ namespace, address }) => namespace !== 'bip122' &&
    cachedWalletPortfolio(namespace === 'eip155' ? { evm: address, solana: null } : { evm: null, solana: address }) !== null);
  const limiter = cached ? null : seams.limiter === undefined ? portfolioLimiter() : seams.limiter;
  const release = limiter ? await acquireSlot(limiter, waitMs) : () => undefined;
  if (!release) return { ok: false, code: 'PORTFOLIO_BUSY' };
  // The positions alone wait for one of the scans' slots instead, and that wait is not taken from the time they have to be read.
  const until = alone ? Date.now() + waitMs : null, now = seams.now ?? (() => new Date()), started = until ?? Date.now();
  const remaining = () => started + (seams.budgetMs ?? SNAPSHOT_BUDGET_MS) - Date.now();
  const step = () => Math.min(STEP_MS, remaining() + SNAPSHOT_PRICING_MS);
  // Beside the balances, from the database alone.
  const holding = holds && !alone ? heldOf(wallets, holds, now) : null;
  let reads: readonly WalletRead[];
  try {
    // The slot is the balances': it goes back when they are read. The scans have their own two, and a slow protocol must not keep others from their balances.
    const [balances, positions] = await Promise.all([
      Promise.all(wallets.map(wallet => alone ? NO_BALANCES : readBalances(wallet, env, seams, settled, now, remaining))).finally(release),
      readPositions(wallets, seams, remaining, until)]);
    if (positions.size && [...positions.values()].every(read => read === 'BUSY')) return { ok: false, code: 'PORTFOLIO_BUSY' };
    reads = balances.map((read, index) => { const scans = positions.get(index); return { ...read, positions: scans && scans !== 'BUSY' ? scans : null }; });
  } catch { return { ok: false, code: 'PORTFOLIO_UNAVAILABLE' }; }

  // Loaded here, not with the module: a surface that only values balances never loads the position readers.
  const facts: ScanFacts = await import('./defi-positions.ts');
  const networks: SnapshotNetworkCoverage[] = [], protocols: SnapshotProtocolRead[] = [], risk: SnapshotRisk[] = [], liquidated: SnapshotLiquidated[] = [], rewards: SnapshotRewardsRead[] = [];
  // Asked only where the answer decides something: a scan that is off here, or a wallet that no scan answered for.
  const unsure = !alone ? [] : reads.flatMap((read, index) => {
    const { namespace } = wallets[index]!;
    if (read.positions) return read.positions.flatMap(scan => scan.status === 'NETWORK_UNAVAILABLE' ? [networkIdentity(scan.chain)!.key] : []);
    return namespace === 'bip122' ? [] : networkIds(namespace);
  });
  const served = alone ? await servedNetworks(unsure, env, seams, step) : null;
  // The catalogs only say what an address is; each is loaded once, for the networks a position was found on.
  const positioned = new Map<PortfolioNetworkId, 'live' | 'harness'>(reads.flatMap(read => (read.positions ?? []).filter(scan => scan.positions.length)
    .map(scan => [networkIdentity(scan.chain)!.key as PortfolioNetworkId, scan.provenance === 'MOCKED' ? 'harness' : 'live'] as const)));
  const claiming = claims ? aaveRewards(wallets, reads, env, seams.rewards, now, () => Math.min(step(), CLAIMS_MS)) : null;
  claiming?.catch(() => undefined);
  const catalogs: Catalogs = new Map(await Promise.all([...positioned].map(async ([network, mode]) =>
    [network, await withBudget(() => catalogOf(network, mode, seams), step(), 'CATALOG_TIMEOUT').catch(() => null)] as const)));
  const drafts = reads.flatMap((read, index): Draft[] => {
    const wallet = wallets[index]!, balances = read.balances;
    if (wallet.namespace === 'bip122') {
      if (alone) return [];
      networks.push({ wallet: index, network: 'bitcoin', status: read.bitcoin ? 'COMPLETE' : 'UNAVAILABLE', discovery: 'UNSUPPORTED', observedAt: read.bitcoin?.observedAt ?? null, code: read.balancesCode });
      return positive(read.bitcoin?.sats) ? [{ chain: BITCOIN_MAINNET, trusted: true, suspicious: false, mocked: false, oracle: null, price: null, unpriced: null,
        row: { wallet: index, network: 'bitcoin', kind: 'LIQUID', protocol: null, positionId: null, asset: BITCOIN_ASSET, units: read.bitcoin!.sats, discovery: 'CATALOG', catalog: true, apyPercent: null } }] : [];
    }
    if (balances) for (const network of balances.networks) {
      const discovery = read.discovery.find(item => item.networkId === network.id);
      networks.push({ wallet: index, network: network.id, status: network.status === 'READ' ? network.tokens === 'ALL' ? 'COMPLETE' : 'PARTIAL' : network.status,
        discovery: discovery?.status ?? 'UNAVAILABLE', observedAt: network.observedAt, code: network.code ?? discovery?.code ?? null });
    } else if (!alone) for (const network of networkIds(wallet.namespace)) networks.push({ wallet: index, network, status: 'UNAVAILABLE', discovery: 'UNAVAILABLE', observedAt: null, code: read.balancesCode });
    const enabled = (network: string) => served ? served.has(network) : balances?.networks.find(item => item.id === network)?.status !== 'NOT_ENABLED';
    if (read.positions) for (const scan of read.positions) {
      const network = networkIdentity(scan.chain)!.key;
      protocols.push(protocolRead(index, network, scan, facts.LENDING_PROTOCOLS.has(scan.protocol), enabled(network))); risk.push(...riskRows(index, network, scan));
      rewards.push(...rewardsRead(index, network, scan));
      liquidated.push(...(scan.liquidated ?? []).map(positionId => ({ wallet: index, network, protocol: scan.protocol, positionId })));
    } else protocols.push(...unscanned(index, wallet.namespace, wallet.verified ? 'UNAVAILABLE' : 'WALLET_UNVERIFIED', facts, enabled));
    return [...balances ? [...balanceDrafts(index, balances), ...discoveryDrafts(index, read.discovery, balances.networks.some(network => network.provenance === 'MOCKED'))] : [],
      ...(read.positions ?? []).flatMap(scan => positionDrafts(index, scan, networkIdentity(scan.chain)!.key, catalogs))];
  });
  const bitcoin = alone ? [] : reads.flatMap((read, wallet) => read.bitcoin ? [{ wallet, confirmedSats: read.bitcoin.sats, pendingSats: read.bitcoin.pending, spendableSats: null, reservedSats: null, protectedSats: null,
    observedAt: read.bitcoin.observedAt, code: 'BITCOIN_SPENDABLE_NOT_READ' }] : []);
  const claimed = await claiming?.catch(() => null), held = besideBalances(await holding ?? [], networks);
  if (claimed) { drafts.push(...claimed.drafts); rewards.push(...claimed.read); }
  const keptIn = <T extends { readonly network: string }>(items: readonly T[]): T[] => without.length ? items.filter(({ network }) => !without.includes(network)) : items as T[];
  const told = without.length ? drafts.filter(({ row }) => !without.includes(row.network)) : drafts;
  const rows = withPoolValues(told, await price(told, env, seams, alone ? NO_MARKET : admit, now, step));
  return { ok: true, snapshot: buildPortfolioSnapshot({ observedAt: now().toISOString(), wallets, rows, networks: keptIn(networks), protocols: keptIn(protocols), risk: keptIn(risk), liquidated: keptIn(liquidated), rewards: keptIn(rewards), bitcoin, holds: held, ...parts === 'POSITIONS' ? { parts } : {},
    mocked: told.some(draft => draft.mocked) || rows.some(row => row.price?.source === 'FIXTURE') || reads.some(read => read.balances?.mocked) }) };
}

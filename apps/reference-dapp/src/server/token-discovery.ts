// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A03): the tokens a wallet holds OUTSIDE the execution catalog, for the portfolio snapshot only. Read-only.
 *
 *   Solana                         the token accounts the wallet read already fetched (SPL and Token-2022): their mints, and the names those mints state.
 *                                  Position NFTs and every other single indivisible token (amount 1, no decimals) are not balances and are left out.
 *   Ethereum, Base, Arbitrum One   Alchemy's Token API (`alchemy_getTokenBalances`) on the deployment's existing GRYLOO_ALCHEMY_API_KEY, as a list of
 *                                  CANDIDATE ADDRESSES and nothing else: every balance, decimals, symbol and name shown is read again on chain through the
 *                                  portfolio's own Multicall3 path. Without a key: NOT_CONFIGURED, never "no other tokens".
 *   Robinhood Chain                no indexed source is configured: UNSUPPORTED.
 *
 * Nothing found here becomes executable, enters `WalletPortfolio.holdings` (pickers and percentage amounts read those) or is hidden without saying so:
 * what cannot be read makes the network PARTIAL, and a token that looks like a lure is returned with that mark.
 *
 * Names and symbols are written by whoever deployed the token: untrusted text, stripped of control, invisible and bidirectional characters and bounded.
 * Tokens whose contract answers like a receipt (an Aave-style aToken or debt token, a vault share, a lending or pool share) are RECEIPT: listed, never
 * added to a total, because they stand for a position. That answer is the contract's own word, so it can only take a token OUT of the totals.
 */
import { JUPITER_SOLANA_MAINNET, SOLANA_LENDING_SYSTEM, TOKEN_2022_EXTENSIONS, type AssetCatalog } from '@defi-workflow-engine/action-registry';
import { decodeSplMint, findProgramAddress, publicKeyBytes, readSolanaAccounts, type DecodedMint, type RawSolanaAccount } from '@defi-workflow-engine/reference-compiler';
import type { PortfolioDisplayBasis, PortfolioNetwork, PortfolioNetworkId, WalletPortfolio } from '../domain/wallet-portfolio.ts';
import { shortAddress } from '../domain/wallet-portfolio.ts';
import type { CatalogNetworkId } from './catalog-networks.ts';
import { clockUnixTimestamp, SOLANA_CLOCK_SYSVAR, token2022Display, token2022Rule } from './solana-token-amount.ts';
import { addressWord, decodeAggregate3, encodeAggregate3, MULTICALL3, outsideMints, portfolioEvmCatalog, portfolioEvmRpc, portfolioSolanaCatalog, portfolioSolanaRpc,
  POSITION_TOKENS, scopedRpc, SELECTOR, uint256, withBudget, type WalletPortfolioSeams } from './wallet-portfolio.ts';

type Env = Readonly<Record<string, string | undefined>>;
type IndexedNetwork = Exclude<CatalogNetworkId, 'robinhood'>;
export type DiscoveredToken = {
  readonly networkId: PortfolioNetworkId; readonly chain: string;
  /** Lowercase contract, or mint. */ readonly address: string;
  /** Untrusted text, stripped and bounded; the short address when the token states none. */ readonly symbol: string; readonly name: string | null;
  readonly decimals: number;
  /** The balance read on chain, in base units. */ readonly units: string;
  /** What to show for it, or null when it cannot be interpreted safely (`unavailableCode`). */
  readonly displayUnits: string | null; readonly displayBasis: PortfolioDisplayBasis; readonly unavailableCode: string | null;
  /** RECEIPT: the token stands for a position (or a debt) in some protocol: never an amount of money of its own. */ readonly kind: 'LIQUID' | 'RECEIPT';
  /** Its text reads like a link or a claim, copies the symbol of a known asset, or the contract is not a proper token. */ readonly suspicious: boolean;
  readonly source: 'ONCHAIN_ACCOUNTS' | 'INDEXER';
};
export type NetworkDiscovery = { readonly networkId: PortfolioNetworkId; readonly status: 'COMPLETE' | 'PARTIAL' | 'NOT_CONFIGURED' | 'UNSUPPORTED' | 'UNAVAILABLE';
  readonly code: string | null; readonly observedAt: string | null; readonly tokens: readonly DiscoveredToken[] };

/** Tokens identified and priced per network and read (the rest are reported: PARTIAL), and the provider pages read to list them. */
export const DISCOVERY_MAX_TOKENS = 180, DISCOVERY_PAGES = 3;
const BUDGET_MS = 9_000, PAGE = 100, CALLS_PER_TOKEN = 10, TOKENS_PER_CHUNK = 12, CHUNK_RETRIES = 8, SUSPECTS_CHECKED = 24;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, ADDRESS = /^0x[0-9a-fA-F]{40}$/, BALANCE = /^0x[0-9a-fA-F]{1,64}$/, PAGE_KEY = /^[A-Za-z0-9_\-:.=+/]{1,512}$/;
const codeOf = (error: unknown, fallback: string) => error instanceof Error && CODE.test(error.message) ? error.message : fallback;

// ── The indexer (candidate addresses only) ──────────────────────────────────────────────────────────────────────────────────────
/** Alchemy's fixed hosts of the networks it serves for this deployment's key (the History's, `wallet-activity.ts`). */
const ALCHEMY: Readonly<Record<IndexedNetwork, string>> = Object.freeze({ ethereum: 'eth-mainnet', base: 'base-mainnet', 'arbitrum-one': 'arb-mainnet' });
/** Discovery's own share of the key per minute in this server instance: the key also serves the History and the bridge's read failover. */
export const DISCOVERY_CALLS_PER_MINUTE = 60;
const calls: number[] = [];
function admitCall(now = Date.now()) {
  while (calls.length && now - calls[0]! >= 60_000) calls.shift();
  if (calls.length >= DISCOVERY_CALLS_PER_MINUTE) throw new Error('DISCOVERY_PROVIDER_BUDGET_EXCEEDED');
  calls.push(now);
}
/** One page of the ERC-20 contracts the provider has seen for `owner` (the raw `result`; `pageKey` continues it). */
export type TokenIndexer = (network: IndexedNetwork, owner: string, pageKey: string | null, signal: AbortSignal) => Promise<unknown>;
/** Fixed host per network, the key in a Bearer header (never in a URL or a log), no redirect, 8 s, 2 MiB. Null without a key. */
export function alchemyTokenIndexer(env: Env, fetcher: typeof fetch = fetch): TokenIndexer | null {
  const key = env.GRYLOO_ALCHEMY_API_KEY;
  if (!key) return null;
  return async (network, owner, pageKey, signal) => {
    admitCall();
    const response = await fetcher(`https://${ALCHEMY[network]}.g.alchemy.com/v2`, { method: 'POST', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(8_000), signal]), headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'alchemy_getTokenBalances', params: [owner, 'erc20', { maxCount: PAGE, ...pageKey ? { pageKey } : {} }] }) });
    if (response.status === 429) throw new Error('DISCOVERY_PROVIDER_RATE_LIMITED');
    if (Number(response.headers.get('content-length') ?? 0) > 2_097_152) throw new Error('DISCOVERY_PROVIDER_RESPONSE_TOO_LARGE');
    if (!/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) throw new Error('DISCOVERY_PROVIDER_INVALID');
    const text = await response.text();
    if (text.length > 2_097_152) throw new Error('DISCOVERY_PROVIDER_RESPONSE_TOO_LARGE');
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new Error('DISCOVERY_PROVIDER_INVALID'); }
    if (!response.ok || !body || typeof body !== 'object' || 'error' in body || !('result' in body)) throw new Error('DISCOVERY_PROVIDER_UNAVAILABLE');
    return (body as { result: unknown }).result;
  };
}
async function candidates(indexer: TokenIndexer, network: IndexedNetwork, owner: string, known: ReadonlySet<string>, signal: AbortSignal) {
  const found = new Set<string>();
  let pageKey: string | null = null, more = false;
  for (let page = 0; page < DISCOVERY_PAGES; page++) {
    const result = await indexer(network, owner, pageKey, signal) as { tokenBalances?: unknown; pageKey?: unknown } | null;
    if (!result || !Array.isArray(result.tokenBalances) || result.tokenBalances.length > 1_000) throw new Error('DISCOVERY_PROVIDER_INVALID');
    for (const item of result.tokenBalances as readonly ({ contractAddress?: unknown; tokenBalance?: unknown } | null)[]) {
      if (typeof item?.contractAddress !== 'string' || !ADDRESS.test(item.contractAddress)) continue;
      // Its balance only decides whether the contract is worth reading: a stated zero is skipped, anything else is read on chain.
      if (typeof item.tokenBalance === 'string' && BALANCE.test(item.tokenBalance) && BigInt(item.tokenBalance) === 0n) continue;
      const address = item.contractAddress.toLowerCase();
      if (!known.has(address)) found.add(address);
    }
    if (result.pageKey === undefined || result.pageKey === null || result.pageKey === '') return { addresses: [...found], more: false };
    if (typeof result.pageKey !== 'string' || !PAGE_KEY.test(result.pageKey)) throw new Error('DISCOVERY_PROVIDER_INVALID');
    pageKey = result.pageKey; more = true;
  }
  return { addresses: [...found], more };
}

// ── Untrusted text ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A token's own text as data: control, invisible and bidirectional characters removed, spaces collapsed, bounded; null when nothing is left. */
export function tokenText(value: string | null | undefined, max: number): string | null {
  if (typeof value !== 'string') return null;
  // Default-ignorable code points are every character a font draws as nothing (zero width, variation selectors, tags, Hangul fillers); Cf also holds the
  // bidirectional controls, Cs a surrogate half, Co private glyphs, Cc the control characters.
  const clean = value.slice(0, 512).normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}|\p{Cf}|\p{Cs}|\p{Co}/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
  const points = [...clean];
  return points.length ? points.length > max ? `${points.slice(0, max - 1).join('')}…` : clean : null;
}
const LINK = /:\/\/|\bwww\.|\bt\.me\b|\b[\p{L}\p{N}-]+\s?[.\u3002\uff0e]\s?(?:com|org|net|io|xyz|app|finance|gift|gifts|site|online|top|vip|cc|me|pro|club|live|link|info|fi|co|ru|cn|win|bet|zip|event|events|network|exchange|money|cash|fund|claims?|lat|us|dev|ink|tech|website|space|store|today)\b/iu;
const LURE = /\b(?:claim|airdrop|reward|rewards|visit|voucher|bonus|redeem|giveaway|winner|free\s+mint)\b/i;
/** Letters that draw like a Latin one (Cyrillic, Greek), and the tether sign: a copied symbol is compared as a person reads it. */
const LOOKALIKE: Readonly<Record<string, string>> = Object.freeze({ А: 'A', В: 'B', С: 'C', Е: 'E', Н: 'H', І: 'I', Ј: 'J', К: 'K', М: 'M', О: 'O', Р: 'P', Ѕ: 'S', Т: 'T', Х: 'X', У: 'Y', Α: 'A', Β: 'B',
  Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X', '₮': 'T', $: 'S', 0: 'O', 1: 'I', 5: 'S' });
const folded = (symbol: string) => [...symbol.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/^\$+/, '').toUpperCase()].map(char => LOOKALIKE[char] ?? char).join('').replace(/[^\p{L}\p{N}]/gu, '');
/** Symbols worth copying on any network, beside the network's own catalog. */
const WELL_KNOWN = new Set(['ETH', 'WETH', 'STETH', 'WSTETH', 'BTC', 'WBTC', 'CBBTC', 'SOL', 'WSOL', 'USDC', 'USDT', 'DAI', 'USDE', 'PYUSD', 'EURC', 'ARB', 'AAVE', 'UNI', 'LINK', 'JUP'].map(folded));
/**
 * Whether a token outside the catalog states text that lures or copies: a link or a claim in its symbol or name, or the symbol of a known asset at another
 * address. Only a mark: `domain/portfolio-snapshot.ts` decides with the price and the liquidity whether it is suspected spam.
 */
export function suspiciousToken(symbol: string | null, name: string | null, catalogSymbols: ReadonlySet<string>): boolean {
  if ([symbol, name].some(text => text !== null && (LINK.test(text) || LURE.test(text)))) return true;
  const own = symbol === null ? '' : folded(symbol);
  return own !== '' && (WELL_KNOWN.has(own) || catalogSymbols.has(own));
}

// ── EVM ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const word = (value: bigint) => value.toString(16).padStart(64, '0');
/** The reads of one token, all allowed to fail: balance, decimals and text, then what only a receipt contract answers. */
const tokenCalls = (owner: string): readonly string[] => [`0x${SELECTOR.balanceOf}${addressWord(owner)}`, '0x313ce567' /* decimals() */, '0x95d89b41' /* symbol() */,
  '0x06fdde03' /* name() */, '0xb16a19de' /* UNDERLYING_ASSET_ADDRESS(): Aave-style aToken or debt token */, '0x38d52e0f' /* asset() */,
  `0x07a2d13a${word(1n)}` /* convertToAssets(1): with asset(), an ERC-4626 vault share */, '0x0902f1ac' /* getReserves(): a Uniswap v2 pool share */,
  '0x6f307dc3' /* underlying(): a Compound v2 cToken */, '0xc55dae63' /* baseToken(): a Compound v3 market */];
/** An ABI `string` (or a legacy bytes32 name) as text; anything malformed or longer than 256 bytes is null. */
export function decodeTokenString(data: string | null): string | null {
  if (!data || !/^0x(?:[0-9a-fA-F]{2})*$/.test(data)) return null;
  const bytes = Buffer.from(data.slice(2), 'hex');
  let text: Buffer;
  if (bytes.length === 32) { const end = bytes.indexOf(0); text = bytes.subarray(0, end === -1 ? 32 : end); }
  else {
    if (bytes.length < 64 || BigInt(`0x${bytes.subarray(0, 32).toString('hex')}`) !== 32n) return null;
    const length = BigInt(`0x${bytes.subarray(32, 64).toString('hex')}`);
    if (length > 256n || bytes.length < 64 + Number(length)) return null;
    text = bytes.subarray(64, 64 + Number(length));
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(text) || null; } catch { return null; }
}
const isAddressWord = (result: { readonly success: boolean; readonly data: string }) => { const value = uint256(result); return value !== null && value > 0n && value >> 160n === 0n; };
type CallResult = { readonly success: boolean; readonly data: string };

async function discoverEvm(network: PortfolioNetwork, id: IndexedNetwork, owner: string, env: Env, seams: TokenDiscoverySeams, now: () => Date, signal: AbortSignal): Promise<NetworkDiscovery> {
  // The MOCKED loopback chain has no indexer, and its wallet is never sent to one.
  const indexer = network.provenance === 'MOCKED' ? null : seams.indexer === undefined ? alchemyTokenIndexer(env) : seams.indexer;
  if (!indexer) return { networkId: network.id, status: 'NOT_CONFIGURED', code: 'DISCOVERY_NOT_CONFIGURED', observedAt: null, tokens: [] };
  const catalog = await portfolioEvmCatalog(id, 'live', seams.wallet);
  const known = new Set(catalog.assets.flatMap(asset => asset.address ? [asset.address.toLowerCase()] : []));
  for (const token of POSITION_TOKENS) if (token.startsWith(`${network.chain}:`)) known.add(token.slice(network.chain.length + 1).toLowerCase());
  const listed = await candidates(indexer, id, owner, known, signal);
  const selected = listed.addresses.slice(0, DISCOVERY_MAX_TOKENS);
  const done = (tokens: readonly DiscoveredToken[], gap: string | null): NetworkDiscovery =>
    ({ networkId: network.id, status: gap ? 'PARTIAL' : 'COMPLETE', code: gap, observedAt: now().toISOString(), tokens });
  const limited = listed.more || selected.length < listed.addresses.length ? 'DISCOVERY_TOKEN_LIMIT' : null;
  if (!selected.length) return done([], limited);
  const rpc = scopedRpc(portfolioEvmRpc(id, 'live', env, seams.wallet), signal);
  if (await rpc('eth_chainId', []).then(value => typeof value !== 'string' || !BALANCE.test(value) || BigInt(value) !== BigInt(network.chainId!))) throw new Error('WRONG_PROVIDER_CHAIN');
  const block = await rpc('eth_blockNumber', []);
  if (typeof block !== 'string' || !BALANCE.test(block)) throw new Error('PORTFOLIO_RPC_RESPONSE_INVALID');
  const data = tokenCalls(owner), at = `0x${BigInt(block).toString(16)}`;
  // One hostile contract can burn a whole aggregate's gas: a failed chunk is split until that contract is alone, within a bounded number of extra calls.
  type Entry = readonly [string, readonly CallResult[]];
  let retries = CHUNK_RETRIES, unread = 0;
  const suspects: string[] = [], read: Entry[] = [];
  const aggregate = async (tokens: readonly string[], asked: readonly string[]) =>
    decodeAggregate3(await rpc('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(tokens.flatMap(target => asked.map(call => ({ target, data: call })))) }, at]), tokens.length * asked.length);
  const readChunk = async (tokens: readonly string[]): Promise<void> => {
    try {
      const results = await aggregate(tokens, data);
      tokens.forEach((token, i) => { const own = results.slice(i * CALLS_PER_TOKEN, (i + 1) * CALLS_PER_TOKEN); if (uint256(own[0]) === null) suspects.push(token); else read.push([token, own]); });
    } catch {
      if (signal.aborted) unread += tokens.length;
      else if (tokens.length === 1) suspects.push(tokens[0]!);
      else if (retries < 2) unread += tokens.length;
      else { retries -= 2; const half = Math.ceil(tokens.length / 2); await readChunk(tokens.slice(0, half)); await readChunk(tokens.slice(half)); }
    }
  };
  /**
   * A balance refused inside a batch proves nothing: a neighbour may have burned the gas. Its balance is asked again alone, where Multicall3 always keeps enough gas
   * to say that the contract refused. Such a contract states no balance a person could hold, so it is left out; without this anyone could send one and keep a
   * stranger's portfolio incomplete for good. A read that failed is still a gap.
   */
  const readAlone = async (token: string): Promise<void> => {
    try {
      const balance = uint256((await aggregate([token], data.slice(0, 1)))[0]);
      if (balance === null || balance === 0n) return;
      const own = await aggregate([token], data);
      if (uint256(own[0]) === null) unread++; else read.push([token, own]);
    } catch { unread++; }
  };
  for (let start = 0; start < selected.length; start += TOKENS_PER_CHUNK) await readChunk(selected.slice(start, start + TOKENS_PER_CHUNK));
  const checked = suspects.slice(0, SUSPECTS_CHECKED);
  unread += suspects.length - checked.length;
  for (let start = 0; start < checked.length; start += 4) await Promise.all(checked.slice(start, start + 4).map(readAlone));
  const symbols = catalogSymbols(catalog), tokens: DiscoveredToken[] = [];
  for (const [address, results] of read) {
    const balance = uint256(results[0])!, decimals = uint256(results[1]), symbolText = decodeTokenString(results[2]!.success ? results[2]!.data : null);
    if (balance === 0n) continue;
    const symbol = tokenText(symbolText, 16), name = tokenText(decodeTokenString(results[3]!.success ? results[3]!.data : null), 40);
    const proper = decimals !== null && decimals <= 36n;
    const receipt = isAddressWord(results[4]!) || isAddressWord(results[5]!) && uint256(results[6]) !== null || results[7]!.success && results[7]!.data.length === 2 + 3 * 64 ||
      isAddressWord(results[8]!) || isAddressWord(results[9]!);
    tokens.push({ networkId: network.id, chain: network.chain, address, symbol: symbol ?? shortAddress(address), name, decimals: proper ? Number(decimals) : 0, units: balance.toString(),
      displayUnits: proper ? balance.toString() : null, displayBasis: 'RAW', unavailableCode: proper ? null : 'TOKEN_DECIMALS_UNREADABLE', kind: receipt ? 'RECEIPT' : 'LIQUID',
      suspicious: !proper || suspiciousToken(tokenText(symbolText, 80), name, symbols), source: 'INDEXER' });
  }
  return done(tokens, unread ? 'DISCOVERY_TOKEN_UNCHECKED' : limited);
}
const catalogSymbols = (catalog: Pick<AssetCatalog, 'assets'> | { readonly assets: readonly { readonly symbol: string }[] }): ReadonlySet<string> => new Set(catalog.assets.map(asset => folded(asset.symbol)));

// ── Solana ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const utf8 = new TextEncoder();
const metadataAddress = (mint: string) => findProgramAddress([utf8.encode('metadata'), publicKeyBytes(SOLANA_LENDING_SYSTEM.metadata), publicKeyBytes(mint)], SOLANA_LENDING_SYSTEM.metadata);
/** Two borsh strings (name, symbol) at `at`, each at most 256 bytes; zero padding (Metaplex) removed. */
function nameAndSymbol(data: Uint8Array, at: number): { readonly name: string; readonly symbol: string } | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength), out: string[] = [];
  for (let i = 0, offset = at; i < 2; i++) {
    if (offset + 4 > data.length) return null;
    const length = view.getUint32(offset, true);
    if (length > 256 || offset + 4 + length > data.length) return null;
    try { out.push(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(offset + 4, offset + 4 + length)).replace(/\0+$/, '')); } catch { return null; }
    offset += 4 + length;
  }
  return { name: out[0]!, symbol: out[1]! };
}
/** What a mint says it is called: its own Token-2022 metadata, else its Metaplex metadata account, each only when it names this very mint. */
function mintText(mint: string, decoded: DecodedMint, metadata: RawSolanaAccount) {
  const key = publicKeyBytes(mint), names = (data: Uint8Array, at: number) => key.every((byte, i) => data[at + i] === byte);
  const own = decoded.extensions.find(extension => extension.type === TOKEN_2022_EXTENSIONS.TokenMetadata)?.value;
  if (own && own.length > 72 && names(own, 32)) return nameAndSymbol(own, 64);
  // MetadataV1: key 4, update authority (32), mint (32), then name and symbol.
  return metadata && metadata.owner === SOLANA_LENDING_SYSTEM.metadata && metadata.data.length > 73 && metadata.data[0] === 4 && names(metadata.data, 33) ? nameAndSymbol(metadata.data, 65) : null;
}
async function discoverSolana(read: WalletPortfolio, network: PortfolioNetwork, env: Env, seams: TokenDiscoverySeams, now: () => Date, signal: AbortSignal): Promise<NetworkDiscovery> {
  const outside = outsideMints(read);
  // Without the verified list no mint could be told apart (`uncheckedTokens`); a token program that did not answer leaves its mints unknown.
  if (!outside || network.tokens === 'NATIVE_ONLY') return { networkId: 'solana', status: 'UNAVAILABLE', code: network.code ?? 'DISCOVERY_UNAVAILABLE', observedAt: null, tokens: [] };
  const gap = network.tokens === 'PARTIAL' ? network.code ?? 'SOLANA_TOKEN_ACCOUNTS_UNAVAILABLE' : outside.length > DISCOVERY_MAX_TOKENS ? 'DISCOVERY_TOKEN_LIMIT' : null;
  const done = (tokens: readonly DiscoveredToken[], code: string | null): NetworkDiscovery =>
    ({ networkId: 'solana', status: code ? 'PARTIAL' : 'COMPLETE', code, observedAt: tokens.length ? now().toISOString() : network.observedAt, tokens });
  const selected = outside.slice(0, DISCOVERY_MAX_TOKENS);
  if (!selected.length) return done([], gap);
  const mode = network.provenance === 'MOCKED' ? 'harness' as const : 'live' as const, rpc = scopedRpc(portfolioSolanaRpc(mode, env, seams.wallet), signal);
  const { accounts } = await readSolanaAccounts(rpc, [...selected.map(item => item.mint), SOLANA_CLOCK_SYSVAR]);
  const clock = clockUnixTimestamp(accounts[selected.length] ?? null);
  let unread = 0;
  const shown = selected.flatMap((item, i) => {
    const account = accounts[i] ?? null, program = item.token2022 ? SOLANA_LENDING_SYSTEM.token2022 : JUPITER_SOLANA_MAINNET.programs.token;
    let decoded: DecodedMint;
    try {
      if (!account || account.owner !== program) throw new Error('SOLANA_TOKEN_MINT_MISMATCH');
      decoded = decodeSplMint(account.data, item.token2022);
      if (!decoded.initialized) throw new Error('SOLANA_TOKEN_MINT_INVALID');
    } catch { unread++; return []; }
    // A position certificate (Orca, Jupiter Lend vaults) or any other NFT: one indivisible token is not a balance.
    if (decoded.decimals === 0 && (item.amount === 1n || decoded.supply === 1n)) return [];
    return [{ item, account, decoded }];
  });
  if (!shown.length) return done([], unread ? 'DISCOVERY_TOKEN_UNCHECKED' : gap);
  const [metadata, catalog] = await Promise.all([
    // A name that cannot be read is no reason to lose the balance: the mint's short address is shown instead.
    readSolanaAccounts(rpc, shown.map(({ item }) => metadataAddress(item.mint))).then(result => result.accounts, () => [] as RawSolanaAccount[]),
    portfolioSolanaCatalog(mode, seams.wallet)]);
  const symbols = catalogSymbols(catalog);
  const tokens = shown.map(({ item, account, decoded }, i): DiscoveredToken => {
    const text = mintText(item.mint, decoded, metadata[i] ?? null), symbol = tokenText(text?.symbol, 16), name = tokenText(text?.name, 40);
    const display = item.issue ? { ok: false as const, code: item.issue } : item.token2022 ? token2022Display(item.amount, token2022Rule(account, clock))
      : { ok: true as const, units: item.amount, basis: 'RAW' as const };
    return { networkId: 'solana', chain: network.chain, address: item.mint, symbol: symbol ?? shortAddress(item.mint), name, decimals: decoded.decimals, units: item.amount.toString(),
      ...display.ok ? { displayUnits: display.units.toString(), displayBasis: display.basis, unavailableCode: null } : { displayUnits: null, displayBasis: 'RAW' as const, unavailableCode: display.code },
      kind: 'LIQUID', suspicious: suspiciousToken(tokenText(text?.symbol, 80), name, symbols), source: 'ONCHAIN_ACCOUNTS' };
  });
  return done(tokens, unread ? 'DISCOVERY_TOKEN_UNCHECKED' : gap);
}

// ── One wallet ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type TokenDiscoverySeams = {
  /** The indexed source of EVM candidates (default: Alchemy on the deployment's key); null: none configured. */ readonly indexer?: TokenIndexer | null;
  /** The wallet read's own seams (RPC clients and catalogs), so a test closes both with one set. */ readonly wallet?: WalletPortfolioSeams;
  readonly now?: () => Date; /** The time the caller has for it, at most (and by default) discovery's own. */ readonly budgetMs?: number;
};
/** Discovery belongs to one wallet read: kept as long as that snapshot is, and gone with it (expiry or a settled operation). */
const discoveries = new WeakMap<WalletPortfolio, Promise<readonly NetworkDiscovery[]>>();
/**
 * What one account holds outside the catalog, one entry per network of `read` (exactly as `readWalletPortfolio` returned it for that single account). Never
 * throws: each network reports its own status, and a failure is UNAVAILABLE, never an empty wallet.
 */
export function discoverWalletTokens(read: WalletPortfolio, env: Env = process.env, seams: TokenDiscoverySeams = {}): Promise<readonly NetworkDiscovery[]> {
  const held = discoveries.get(read);
  if (held) return held;
  const now = seams.now ?? (() => new Date()), owner = read.accounts[0]!.address;
  const work = Promise.all(read.networks.map(async (network): Promise<NetworkDiscovery> => {
    const none = (status: NetworkDiscovery['status'], code: string | null): NetworkDiscovery => ({ networkId: network.id, status, code, observedAt: null, tokens: [] });
    if (network.status === 'NOT_ENABLED') return none('UNSUPPORTED', network.code);
    if (network.status !== 'READ') return none('UNAVAILABLE', network.code);
    if (network.id === 'robinhood') return none('UNSUPPORTED', 'DISCOVERY_NETWORK_UNSUPPORTED');
    const id = network.id;
    try {
      return await withBudget(signal => id === 'solana' ? discoverSolana(read, network, env, seams, now, signal) : discoverEvm(network, id, owner, env, seams, now, signal),
        Math.min(seams.budgetMs ?? BUDGET_MS, BUDGET_MS), 'DISCOVERY_TIMEOUT');
    } catch (error) { return none('UNAVAILABLE', codeOf(error, 'DISCOVERY_UNAVAILABLE')); }
  }));
  discoveries.set(read, work);
  // A look that failed on a network that was read is not kept: the next snapshot of the same read tries again.
  void work.then(result => { if (result.some((item, i) => item.status === 'UNAVAILABLE' && read.networks[i]!.status === 'READ')) discoveries.delete(read); });
  return work;
}

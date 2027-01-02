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
import { EVM_NETWORKS, JUPITER_SOLANA_MAINNET, SOLANA_LENDING_SYSTEM, TOKEN_2022_EXTENSIONS, type AssetCatalog } from '@defi-workflow-engine/action-registry';
import { decodeSplMint, findProgramAddress, publicKeyBytes, readSolanaAccounts, type DecodedMint, type RawSolanaAccount } from '@defi-workflow-engine/reference-compiler';
import type { PortfolioDisplayBasis, PortfolioNetwork, PortfolioNetworkId, WalletPortfolio } from '../domain/wallet-portfolio.ts';
import { shortAddress } from '../domain/wallet-portfolio.ts';
import type { CatalogNetworkId } from './catalog-networks.ts';
import { clockUnixTimestamp, SOLANA_CLOCK_SYSVAR, token2022Display, token2022Rule } from './solana-token-amount.ts';
import { addressWord, decodeAggregate3, encodeAggregate3, MULTICALL3, outsideMints, portfolioEvmCatalog, portfolioEvmRpc, portfolioSolanaCatalog, portfolioSolanaRpc,
  POSITION_TOKENS, scopedRpc, SELECTOR, uint256, withBudget, type WalletPortfolioSeams } from './wallet-portfolio.ts';

type Env = Readonly<Record<string, string | undefined>>;
type IndexedNetwork = Exclude<CatalogNetworkId, 'robinhood'>;
/** Whether the provider serves this network: its profile names the provider's subdomain. */
const indexed = (network: CatalogNetworkId): network is IndexedNetwork => EVM_NETWORKS.named(network)!.rpc.alchemy !== null;
export type DiscoveredToken = {
  readonly networkId: PortfolioNetworkId; readonly chain: string;
  /** Lowercase contract, or mint. */ readonly address: string;
  /** Untrusted text, stripped and bounded; the short address when the token states none. */ readonly symbol: string; readonly name: string | null;
  readonly decimals: number;
  /** The balance read on chain, in base units. */ readonly units: string; /** The part of it in frozen accounts (`PortfolioHolding.frozenUnits`). */ readonly frozenUnits?: string;
  /** What to show for it, or null when it cannot be interpreted safely (`unavailableCode`). */
  readonly displayUnits: string | null; readonly displayBasis: PortfolioDisplayBasis; readonly unavailableCode: string | null;
  /** RECEIPT: the token stands for a position (or a debt) in some protocol: never an amount of money of its own. */ readonly kind: 'LIQUID' | 'RECEIPT';
  /** Its text reads like a link or a claim, copies the symbol of a known asset, or the contract is not a proper token. */ readonly suspicious: boolean;
  /** Its text reads like a link or a claim. */ readonly lures: boolean;
  readonly source: 'ONCHAIN_ACCOUNTS' | 'INDEXER';
};
export type NetworkDiscovery = { readonly networkId: PortfolioNetworkId; readonly status: 'COMPLETE' | 'PARTIAL' | 'NOT_CONFIGURED' | 'UNSUPPORTED' | 'UNAVAILABLE';
  readonly code: string | null; readonly observedAt: string | null; readonly tokens: readonly DiscoveredToken[] };

/** Tokens identified and priced per network and read (the rest are reported: PARTIAL), and the provider pages read to list them. */
export const DISCOVERY_MAX_TOKENS = 180, DISCOVERY_PAGES = 3;
const BUDGET_MS = 9_000, PAGE = 100, TOKENS_PER_CHUNK = 12;
/** A batch that failed is asked again this many contracts at a time, then one by one. After this many failed batches the next ones are asked for the amounts first. */
const TOKENS_APART = 3, FAILED_BATCHES = 2;
/** The calls that finding the contracts that break a batch may cost in one read, beyond one per batch: what is learnt first with them is what a person holds. */
export const DISCOVERY_EXTRA_CALLS = 96;
/**
 * The part of the budget in which a new call may still start, and the part at which the look ends whatever is still under way: what was read by then is returned as PARTIAL, instead of all
 * of it being lost to the timeout because one contract keeps a node busy.
 */
const READING_SHARE = 0.8, ANSWER_SHARE = 0.95;
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/, ADDRESS = /^0x[0-9a-fA-F]{40}$/, BALANCE = /^0x[0-9a-fA-F]{1,64}$/, PAGE_KEY = /^[A-Za-z0-9_\-:.=+/]{1,512}$/;
const codeOf = (error: unknown, fallback: string) => error instanceof Error && CODE.test(error.message) ? error.message : fallback;

// ── The indexer (candidate addresses only) ──────────────────────────────────────────────────────────────────────────────────────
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
    const response = await fetcher(`https://${EVM_NETWORKS.named(network)!.rpc.alchemy}.g.alchemy.com/v2`, { method: 'POST', cache: 'no-store', redirect: 'error',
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
/**
 * The contracts worth reading, those whose balance the provider could state first. One it could not read refuses or burns whoever asks: kept behind the others, such contracts
 * cannot take their place under the limit, nor share a batch with them more than once.
 */
async function candidates(indexer: TokenIndexer, network: IndexedNetwork, owner: string, known: ReadonlySet<string>, signal: AbortSignal) {
  const found = new Set<string>(), doubtful = new Set<string>(), listed = () => [...found, ...[...doubtful].filter(address => !found.has(address))];
  let pageKey: string | null = null, more = false;
  for (let page = 0; page < DISCOVERY_PAGES; page++) {
    const result = await indexer(network, owner, pageKey, signal) as { tokenBalances?: unknown; pageKey?: unknown } | null;
    if (!result || !Array.isArray(result.tokenBalances) || result.tokenBalances.length > 1_000) throw new Error('DISCOVERY_PROVIDER_INVALID');
    for (const item of result.tokenBalances as readonly ({ contractAddress?: unknown; tokenBalance?: unknown } | null)[]) {
      if (typeof item?.contractAddress !== 'string' || !ADDRESS.test(item.contractAddress)) continue;
      // Its balance only decides whether the contract is worth reading: a stated zero is skipped, anything else is read on chain.
      const stated = typeof item.tokenBalance === 'string' && BALANCE.test(item.tokenBalance) ? BigInt(item.tokenBalance) : null;
      if (stated === 0n) continue;
      const address = item.contractAddress.toLowerCase();
      if (!known.has(address)) (stated === null ? doubtful : found).add(address);
    }
    if (result.pageKey === undefined || result.pageKey === null || result.pageKey === '') return { addresses: listed(), more: false };
    if (typeof result.pageKey !== 'string' || !PAGE_KEY.test(result.pageKey)) throw new Error('DISCOVERY_PROVIDER_INVALID');
    pageKey = result.pageKey; more = true;
  }
  return { addresses: listed(), more };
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
const luringText = (symbol: string | null, name: string | null): boolean => [symbol, name].some(text => text !== null && (LINK.test(text) || LURE.test(text)));
export function suspiciousToken(symbol: string | null, name: string | null, catalogSymbols: ReadonlySet<string>): boolean {
  if (luringText(symbol, name)) return true;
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
const REFUSED: CallResult = Object.freeze({ success: false, data: '0x' });
const inGroups = <T>(items: readonly T[], size: number): readonly (readonly T[])[] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
/**
 * Whether a call to one contract failed for something that contract did: the node answered that the execution failed, or the answer is larger than any client takes (a contract can return a
 * megabyte where a number was asked). A node that did not answer says nothing about the contract.
 */
const refusedByContract = (error: unknown) => error instanceof Error && (error.message === 'PUBLIC_RPC_RESPONSE_TOO_LARGE' || error.message === 'PUBLIC_RPC_RESPONSE_INVALID');

async function discoverEvm(network: PortfolioNetwork, id: IndexedNetwork, owner: string, env: Env, seams: TokenDiscoverySeams, now: () => Date, signal: AbortSignal, budgetMs: number): Promise<NetworkDiscovery> {
  const began = Date.now();
  let stopped = false;
  const late = () => stopped || signal.aborted || Date.now() > began + budgetMs * READING_SHARE;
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
  // The snapshot's own client, which already knows that this endpoint answers for this network (`endpoint-memory.ts`): a check that is asked only when that is not fresh.
  const rpc = scopedRpc(portfolioEvmRpc(id, 'live', env, seams.wallet), signal);
  if (await rpc('eth_chainId', []).then(value => typeof value !== 'string' || !BALANCE.test(value) || BigInt(value) !== BigInt(network.chainId!))) throw new Error('WRONG_PROVIDER_CHAIN');
  const block = await rpc('eth_blockNumber', []);
  if (typeof block !== 'string' || !BALANCE.test(block)) throw new Error('PORTFOLIO_RPC_RESPONSE_INVALID');
  const asked = tokenCalls(owner), HOLDS = asked.slice(0, 1), NAMED = asked.slice(1, 3), HELD = asked.slice(0, 3), REST = asked.slice(3), at = `0x${BigInt(block).toString(16)}`;
  let extra = DISCOVERY_EXTRA_CALLS, unread = 0, broken = 0;
  const aggregate = async (tokens: readonly string[], questions: readonly string[]): Promise<readonly (readonly CallResult[])[]> => {
    const results = decodeAggregate3(await rpc('eth_call', [{ to: MULTICALL3, data: encodeAggregate3(tokens.flatMap(target => questions.map(call => ({ target, data: call })))) }, at]), tokens.length * questions.length);
    return tokens.map((_, i) => results.slice(i * questions.length, (i + 1) * questions.length));
  };
  /** `alone`: it was the only contract of the call, so its answer is its own. In a batch a refusal proves nothing: a neighbour may have burned the gas. */
  type Answers = ReadonlyMap<string, { readonly own: readonly CallResult[]; readonly alone: boolean }>;
  /**
   * The same questions to contracts whose batch failed: together, then three at a time, then one by one, so the one that breaks a call pays for it alone (ONCE: together and no further; APART: not
   * together, as that is known to fail). A contract that is not in the answer could not be asked: no time, no calls left, or a node that did not answer.
   */
  const isolate = async (tokens: readonly string[], questions: readonly string[], how: 'TOGETHER' | 'ONCE' | 'APART' = 'TOGETHER'): Promise<Answers> => {
    const answers = new Map<string, { own: readonly CallResult[]; alone: boolean }>();
    const step = async (group: readonly string[]): Promise<void> => {
      if (late() || extra < 1) return;
      extra--;
      try { (await aggregate(group, questions)).forEach((own, i) => answers.set(group[i]!, { own, alone: group.length === 1 })); }
      catch (error) {
        if (how === 'ONCE') return;
        if (group.length > 1) { await Promise.all(inGroups(group, group.length > TOKENS_APART ? TOKENS_APART : 1).map(step)); return; }
        if (!refusedByContract(error)) return;
        broken++;
        if (questions !== NAMED) { answers.set(group[0]!, { own: questions.map(() => REFUSED), alone: true }); return; }
        // Its decimals and its symbol are two questions: one that breaks its symbol still says how to read its balance.
        const parts = await Promise.all(NAMED.map(async question => (await isolate(group, [question])).get(group[0]!)?.own[0]));
        if (parts.every(part => part !== undefined)) answers.set(group[0]!, { own: parts, alone: true });
      }
    };
    if (tokens.length) await (how === 'APART' ? Promise.all(inGroups(tokens, TOKENS_APART).map(step)) : step(tokens));
    return answers;
  };
  const one = async (token: string, questions: readonly string[]) => (await isolate([token], questions)).get(token)?.own ?? null, positive = (result: CallResult | undefined) => (uint256(result) ?? 0n) > 0n;
  /** What each contract answered so far, in the order of `tokenCalls`; the ones that broke a question of their own; and the ones whose refusal inside a batch must still be asked about alone. */
  const read = new Map<string, readonly CallResult[]>(), apart = new Set<string>(), doubtful: string[] = [];
  /** `found`: the contract that broke the batch is already apart, or it was never asked whole, so what is left of it is asked together first. */
  type Batch = { tokens: readonly string[]; found: boolean };
  /** Keeps the contracts of a batch that hold something. In a batch, a refused balance or refused decimals is asked again: left out or called spam for a neighbour's gas, a real token would disappear in silence. */
  const settle = (batch: Batch, answers: Answers) => {
    batch.tokens = batch.tokens.filter(token => {
      const answer = answers.get(token), own = [...read.get(token) ?? [], ...answer?.own ?? []];
      read.delete(token);
      if (!answer) { unread++; return false; }
      batch.found ||= answer.alone;
      if (!answer.alone && (uint256(own[0]) === null || positive(own[0]) && own.length > 1 && uint256(own[1]) === null)) { doubtful.push(token); return false; }
      if (!positive(own[0])) return false;
      if (answer.own.includes(REFUSED)) apart.add(token);
      read.set(token, own);
      return true;
    });
  };
  /**
   * A contract in doubt, by itself: Multicall3 asks its balance first and keeps enough gas to say that the contract refused. Such a contract states no balance a person could hold, so it is
   * left out; without this anyone could send one and keep a stranger's portfolio incomplete for good. A read that failed is still a gap.
   *
   * The same holds for one that states a balance and breaks another question (its name, its decimals, or any function it does not have: early contracts do exactly that): it is listed under what
   * it answered, and what a receipt would answer stays unknown.
   */
  const byItself = async (token: string): Promise<void> => {
    const whole = await one(token, asked);
    if (whole && whole[0] !== REFUSED) { if (positive(whole[0])) read.set(token, whole); return; }
    const balance = whole && await one(token, HOLDS), named = balance && positive(balance[0]) ? await one(token, NAMED) : null;
    if (!balance || positive(balance[0]) && !named) { unread++; return; }
    if (named) { apart.add(token); read.set(token, [...balance, ...named]); }
  };
  const look = async (): Promise<void> => {
    const failed: Batch[] = [], order = new Map(selected.map((token, i) => [token, i]));
    // 1. Every contract, twelve to a call. A wallet somebody filled with contracts that break calls is asked for its amounts at once.
    for (const chunk of inGroups(selected, TOKENS_PER_CHUNK)) {
      if (late()) { unread += chunk.length; continue; }
      if (failed.length >= FAILED_BATCHES) { failed.push({ tokens: chunk, found: true }); continue; }
      const answers = await aggregate(chunk, asked).then((all): Answers => new Map(all.map((own, i) => [chunk[i]!, { own, alone: chunk.length === 1 }])), () => null);
      if (answers) settle({ tokens: chunk, found: true }, answers); else failed.push({ tokens: chunk, found: false });
    }
    // 2. Where a batch failed, first what the person holds there: balance, decimals and symbol, one call for each batch. A contract that breaks on its name or on what only a receipt answers costs its
    // neighbours nothing of that, however many such contracts were sent. One that breaks on these is looked for next.
    const hard: Batch[] = [];
    for (const batch of failed) { const answers = await isolate(batch.tokens, HELD, 'ONCE'); if (answers.size) settle(batch, answers); else hard.push(batch); }
    for (const questions of [HOLDS, NAMED]) for (const batch of hard) settle(batch, await isolate(batch.tokens, questions));
    // 3. The ones in doubt.
    for (const group of inGroups(doubtful.sort((a, b) => order.get(a)! - order.get(b)!), TOKENS_APART)) await Promise.all(group.map(byItself));
    // 4. The names and what a receipt answers, last. Where they could not be asked the token is still listed with its amount, and the network says that it was not all read.
    for (const { tokens, found } of failed) {
      const answers = await isolate(tokens, REST, found ? 'TOGETHER' : 'APART');
      for (const token of tokens) { const answer = answers.get(token); if (!answer) unread++; if (answer?.own[0] === REFUSED) apart.add(token); read.set(token, [...read.get(token)!, ...answer?.own ?? []]); }
    }
    // A broken call was taken as the contract's own doing: only a node that still answers, asked something harmless, makes that true.
    if (broken && !await aggregate([MULTICALL3], [`0x${SELECTOR.getEthBalance}${addressWord(owner)}`]).then(() => true, () => false)) unread++;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([look(), new Promise<void>(resolve => { timer = setTimeout(() => { stopped = true; unread++; resolve(); }, Math.max(0, began + budgetMs * ANSWER_SHARE - Date.now())); })]).finally(() => clearTimeout(timer));
  if (stopped && !read.size) throw new Error('DISCOVERY_TIMEOUT');
  const symbols = catalogSymbols(catalog), tokens: DiscoveredToken[] = [];
  for (const address of selected) {
    const answers = read.get(address);
    if (!answers) continue;
    // The look ended between its balance and its decimals: without them the amount cannot be read either, and it is one more that was not checked, never one called spam.
    if (answers.length < HELD.length) { unread++; continue; }
    const results = asked.map((_, i) => answers[i] ?? REFUSED), balance = uint256(results[0])!, decimals = uint256(results[1]), symbolText = decodeTokenString(results[2]!.success ? results[2]!.data : null);
    const symbol = tokenText(symbolText, 16), name = tokenText(decodeTokenString(results[3]!.success ? results[3]!.data : null), 40);
    const proper = decimals !== null && decimals <= 36n;
    const receipt = isAddressWord(results[4]!) || isAddressWord(results[5]!) && uint256(results[6]) !== null || results[7]!.success && results[7]!.data.length === 2 + 3 * 64 ||
      isAddressWord(results[8]!) || isAddressWord(results[9]!);
    tokens.push({ networkId: network.id, chain: network.chain, address, symbol: symbol ?? shortAddress(address), name, decimals: proper ? Number(decimals) : 0, units: balance.toString(),
      displayUnits: proper ? balance.toString() : null, displayBasis: 'RAW', unavailableCode: proper ? null : 'TOKEN_DECIMALS_UNREADABLE', kind: receipt ? 'RECEIPT' : 'LIQUID',
      suspicious: apart.has(address) || !proper || suspiciousToken(tokenText(symbolText, 80), name, symbols), lures: luringText(tokenText(symbolText, 80), name), source: 'INDEXER' });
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
    return { networkId: 'solana', chain: network.chain, address: item.mint, symbol: symbol ?? shortAddress(item.mint), name, decimals: decoded.decimals, units: item.amount.toString(), ...item.frozenUnits !== undefined ? { frozenUnits: item.frozenUnits } : {},
      ...display.ok ? { displayUnits: display.units.toString(), displayBasis: display.basis, unavailableCode: null } : { displayUnits: null, displayBasis: 'RAW' as const, unavailableCode: display.code },
      kind: 'LIQUID', suspicious: suspiciousToken(tokenText(text?.symbol, 80), name, symbols), lures: luringText(tokenText(text?.symbol, 80), name), source: 'ONCHAIN_ACCOUNTS' };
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
    const id = network.id;
    if (id !== 'solana' && !indexed(id)) return none('UNSUPPORTED', 'DISCOVERY_NETWORK_UNSUPPORTED');
    const budgetMs = Math.min(seams.budgetMs ?? BUDGET_MS, BUDGET_MS);
    try {
      return await withBudget(signal => id === 'solana' ? discoverSolana(read, network, env, seams, now, signal) : discoverEvm(network, id, owner, env, seams, now, signal, budgetMs), budgetMs, 'DISCOVERY_TIMEOUT');
    } catch (error) { return none('UNAVAILABLE', codeOf(error, 'DISCOVERY_UNAVAILABLE')); }
  }));
  discoveries.set(read, work);
  // A look that failed on a network that was read is not kept: the next snapshot of the same read tries again.
  void work.then(result => { if (result.some((item, i) => item.status === 'UNAVAILABLE' && read.networks[i]!.status === 'READ')) discoveries.delete(read); });
  return work;
}

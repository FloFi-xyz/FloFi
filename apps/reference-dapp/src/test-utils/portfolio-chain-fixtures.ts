// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 test fixtures (tests only): closed, in-process EVM and Solana chains for the portfolio snapshot, token discovery and the
 * wallet read, answered from plain data. Nothing here reaches a network; every figure is invented.
 */
import { base58Decode, base58Encode, findProgramAddress, publicKeyBytes, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_LENDING_SYSTEM, type AssetCatalog, type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import type { PriceFeedAsset, PriceSource } from '../automations/price-source.ts';
import type { SolanaAssetCatalog } from '../domain/solana-asset-catalog.ts';
import type { PortfolioNetworkId } from '../domain/wallet-portfolio.ts';
import { CATALOG_NETWORKS, type CatalogNetworkId } from '../server/catalog-networks.ts';
import type { Rpc } from '../server/public-testnet-service.ts';
import type { PortfolioMode, WalletPortfolioSeams } from '../server/wallet-portfolio.ts';
import { clockAccount } from './token-2022-fixtures.ts';

export const CHAIN_NOW = new Date('2026-12-23T12:00:00.000Z'), PRICED_AT = '2026-12-23T11:59:00.000Z';
export const EVM_WALLET = '0x' + 'ab'.repeat(20), EVM_OTHER = '0x' + 'cd'.repeat(20);
export const BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', ETHEREUM_USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
export const tokenAt = (n: number) => '0x' + n.toString(16).padStart(40, '0');

// ── EVM ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const word = (value: bigint) => value.toString(16).padStart(64, '0');
/** What a contract answers besides `balanceOf`: absent functions revert. */
export type FakeToken = { readonly decimals?: number; readonly symbol?: string; readonly name?: string; readonly answers?: Readonly<Record<string, string>>;
  /** It burns the gas: an aggregate of several calls with it fails as a whole, one call of it alone is answered as refused. `always` fails alone too, as a broken read does. */
  readonly hostile?: boolean | 'always' };
export type FakeEvm = { readonly native?: bigint; readonly balances?: Readonly<Record<string, bigint | 'revert'>>; readonly tokens?: Readonly<Record<string, FakeToken>>;
  readonly fail?: boolean; readonly never?: boolean };
export const abiString = (text: string) => { const hex = Buffer.from(text, 'utf8').toString('hex'); return `0x${word(32n)}${word(BigInt(hex.length / 2))}${hex.padEnd(Math.ceil(hex.length / 64) * 64, '0')}`; };
function requests(data: string): { readonly target: string; readonly data: string }[] {
  const body = data.slice(10), at = (byte: number) => Number(BigInt('0x' + body.slice(byte * 2, byte * 2 + 64))), array = at(0), base = array + 32;
  return Array.from({ length: at(array) }, (_, i) => { const tuple = base + at(base + i * 32), bytes = tuple + at(tuple + 64), length = at(bytes);
    return { target: '0x' + body.slice(tuple * 2 + 24, tuple * 2 + 64), data: '0x' + body.slice((bytes + 32) * 2, (bytes + 32 + length) * 2) }; });
}
function response(results: readonly { readonly ok: boolean; readonly data: string }[]): string {
  const tuples = results.map(({ ok, data }) => { const hex = data.slice(2); return word(ok ? 1n : 0n) + word(0x40n) + word(BigInt(hex.length / 2)) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0'); });
  let offset = tuples.length * 32;
  const offsets = tuples.map(tuple => { const at = offset; offset += tuple.length / 2; return word(BigInt(at)); });
  return '0x' + word(0x20n) + word(BigInt(results.length)) + offsets.join('') + tuples.join('');
}
export type RpcCall = { readonly network: string; readonly method: string; readonly params: readonly unknown[]; readonly signal?: AbortSignal };
/** One EVM network. Balances are per network (whatever the owner), so a wallet's holdings are what the test wrote. */
export function evmChain(network: CatalogNetworkId, chain: FakeEvm, log: RpcCall[] = []): Rpc {
  return async (method, params, context) => {
    log.push({ network, method, params, ...context?.signal ? { signal: context.signal } : {} });
    if (chain.never) return new Promise(() => undefined);
    if (chain.fail) throw new Error('PUBLIC_RPC_UNAVAILABLE');
    if (method === 'eth_chainId') return '0x' + CATALOG_NETWORKS[network].chainId.toString(16);
    if (method === 'eth_blockNumber') return '0x1234';
    if (method === 'eth_getCode') return '0x6080604052';
    if (method === 'eth_getBalance') return '0x' + (chain.native ?? 0n).toString(16);
    if (method !== 'eth_call') throw new Error('PUBLIC_RPC_METHOD_DENIED');
    const calls = requests((params[0] as { data: string }).data);
    const burns = calls.map(call => chain.tokens?.[call.target]?.hostile);
    if (burns.includes('always') || calls.length > 1 && burns.includes(true)) throw new Error('PUBLIC_RPC_OUT_OF_GAS');
    return response(calls.map(({ target, data }) => {
      const selector = data.slice(0, 10), token = chain.tokens?.[target];
      if (token?.hostile) return { ok: false, data: '0x' };
      if (selector === '0x4d2301cc') return { ok: true, data: '0x' + word(chain.native ?? 0n) };
      if (selector === '0x70a08231') { const balance = chain.balances?.[target]; return balance === 'revert' ? { ok: false, data: '0x' } : { ok: true, data: '0x' + word(balance ?? 0n) }; }
      if (selector === '0x313ce567' && token?.decimals !== undefined) return { ok: true, data: '0x' + word(BigInt(token.decimals)) };
      if (selector === '0x95d89b41' && token?.symbol !== undefined) return { ok: true, data: abiString(token.symbol) };
      if (selector === '0x06fdde03' && token?.name !== undefined) return { ok: true, data: abiString(token.name) };
      const answer = token?.answers?.[selector];
      return answer === undefined ? { ok: false, data: '0x' } : { ok: true, data: answer };
    }));
  };
}
export const wordOf = (address: string) => '0x' + address.slice(2).padStart(64, '0');
export function catalogAssetOf(network: CatalogNetworkId, symbol: string, address: string | null, decimals: number, assetClass: CanonicalAsset['assetClass'] = 'TOKEN'): CanonicalAsset {
  const { chain, chainId, name } = CATALOG_NETWORKS[network];
  return { id: address ? `${chain}/erc20:${address}` : `${chain}/slip44:60`, chain, chainId, network: name, kind: address ? 'ERC20' : 'NATIVE', assetClass: address ? assetClass : 'NATIVE', symbol,
    name: address ? `${symbol} token` : 'Ether', address, decimals, logoUrl: null, source: { provider: 'test', url: 'test', officialId: null }, stock: null };
}
export function catalogOf(network: CatalogNetworkId, tokens: readonly CanonicalAsset[]): AssetCatalog {
  const { chain, chainId, name } = CATALOG_NETWORKS[network];
  return { format: 'flofi.asset-catalog.v1', chain, chainId, network: name, assets: [catalogAssetOf(network, 'ETH', null, 18), ...tokens], featured: [], provenance: [] };
}

// ── Solana ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const mintAt = (n: number) => base58Encode(new Uint8Array(32).fill(n));
export const SOLANA_WALLET = mintAt(7), SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const TOKEN = SOLANA_LENDING_SYSTEM.token, TOKEN_2022 = SOLANA_LENDING_SYSTEM.token2022, CLOCK = 'SysvarC1ock11111111111111111111111111111111';
export type FakeMint = { readonly amount: bigint; readonly decimals: number; readonly supply?: bigint; readonly symbol?: string; readonly name?: string; readonly token2022?: boolean;
  /** The metadata account names another mint. */ readonly foreignMetadata?: boolean };
export type FakeSolana = { readonly lamports?: bigint; readonly mints?: Readonly<Record<string, FakeMint>>; readonly fail?: boolean };
const encoded = (owner: string, data: Uint8Array, lamports = 2_000_000) => ({ data: [Buffer.from(data).toString('base64'), 'base64'], executable: false, lamports, owner, rentEpoch: 0 });
function tokenAccount(mint: string, owner: string, amount: bigint, token2022: boolean): Uint8Array {
  const data = new Uint8Array(token2022 ? 170 : 165), view = new DataView(data.buffer);
  data.set(base58Decode(mint), 0); data.set(base58Decode(owner), 32); view.setBigUint64(64, amount, true); data[108] = 1;
  if (token2022) { data[165] = 2; view.setUint16(166, 7, true); }
  return data;
}
function mintAccount(fake: FakeMint): Uint8Array {
  const data = new Uint8Array(82), view = new DataView(data.buffer);
  view.setBigUint64(36, fake.supply ?? 1_000_000_000_000n, true); data[44] = fake.decimals; data[45] = 1;
  return data;
}
function metadataAccount(mint: string, fake: FakeMint): Uint8Array {
  const field = (text: string, size: number) => { const bytes = Buffer.alloc(4 + size); bytes.writeUInt32LE(size, 0); bytes.write(text, 4, 'utf8'); return bytes; };
  return Uint8Array.from(Buffer.concat([Buffer.from([4]), Buffer.alloc(32, 1), Buffer.from(base58Decode(fake.foreignMetadata ? mintAt(99) : mint)), field(fake.name ?? '', 32), field(fake.symbol ?? '', 10)]));
}
const metadataOf = (mint: string) => findProgramAddress([new TextEncoder().encode('metadata'), publicKeyBytes(SOLANA_LENDING_SYSTEM.metadata), publicKeyBytes(mint)], SOLANA_LENDING_SYSTEM.metadata);
export function solanaChain(owner: string, chain: FakeSolana, log: RpcCall[] = []): SolanaRpc {
  const mints = Object.entries(chain.mints ?? {}), metadata = new Map(mints.filter(([, fake]) => fake.symbol !== undefined).map(([mint, fake]) => [metadataOf(mint), metadataAccount(mint, fake)]));
  return async (method, params) => {
    log.push({ network: 'solana', method, params });
    if (chain.fail) throw new Error('SOLANA_RPC_UNAVAILABLE');
    if (method === 'getGenesisHash') return '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
    if (method === 'getMultipleAccounts') return { context: { slot: 400_000_001 }, value: (params[0] as string[]).map(key => {
      if (key === owner) return chain.lamports === undefined ? null : { data: ['', 'base64'], executable: false, lamports: Number(chain.lamports), owner: SOLANA_LENDING_SYSTEM.system, rentEpoch: 0 };
      if (key === CLOCK) { const clock = clockAccount(1_798_000_000n); return encoded(clock.owner, clock.data, Number(clock.lamports)); }
      const mint = chain.mints?.[key];
      if (mint) return encoded(mint.token2022 ? TOKEN_2022 : TOKEN, mintAccount(mint));
      const stated = metadata.get(key);
      return stated ? encoded(SOLANA_LENDING_SYSTEM.metadata, stated) : null;
    }) };
    if (method === 'getTokenAccountsByOwner') {
      const token2022 = (params[1] as { programId: string }).programId === TOKEN_2022;
      return { context: { slot: 400_000_001 }, value: mints.filter(([, fake]) => Boolean(fake.token2022) === token2022).map(([mint, fake], i) =>
        ({ pubkey: mintAt(150 + i), account: { ...encoded(token2022 ? TOKEN_2022 : TOKEN, tokenAccount(mint, owner, fake.amount, token2022)), space: token2022 ? 170 : 165 } })) };
    }
    throw new Error('SOLANA_RPC_METHOD_DENIED');
  };
}
export const solanaCatalogOf = (assets: readonly { readonly symbol: string; readonly mint: string; readonly decimals: number }[]): SolanaAssetCatalog =>
  ({ assets: assets.map(asset => ({ ...asset, name: `${asset.symbol} token`, native: false, logoUrl: null })), fetchedAt: CHAIN_NOW.toISOString(), source: 'test', contentSha256: '', excludedRecords: 0 });

// ── Prices and the read's seams ─────────────────────────────────────────────────────────────────────────────────────────────────
/** The deployment's verified feeds: only the assets given are served, and `observed` says which were asked. */
export function feeds(values: Partial<Record<PriceFeedAsset, string>>, id: 'chainlink' | 'fixture' = 'chainlink'): PriceSource & { readonly observed: string[] } {
  const observed: string[] = [];
  return { id, maxAgeMs: 3_600_000, assets: Object.keys(values) as PriceFeedAsset[], observed, observe: async asset => {
    observed.push(asset);
    return { ok: true, observation: { asset, priceUsd: values[asset]!, observedAt: PRICED_AT, receivedAt: CHAIN_NOW.toISOString(), source: id === 'chainlink' ? 'CHAINLINK' : 'FIXTURE',
      evidence: id === 'chainlink' ? 'PUBLIC_READ_ONLY' : 'MOCKED', provenance: {} } };
  } };
}
export type FakeWorld = { readonly evm?: Partial<Record<CatalogNetworkId, FakeEvm>>; readonly catalogs?: Partial<Record<CatalogNetworkId, readonly CanonicalAsset[]>>; readonly solana?: FakeSolana;
  readonly solanaCatalog?: SolanaAssetCatalog; readonly prices?: PriceSource | null; readonly modes?: Partial<Record<PortfolioNetworkId, PortfolioMode | 'fail'>>; readonly log?: RpcCall[]; readonly budgetMs?: number;
  readonly cache?: WalletPortfolioSeams['cache'] };
/** Networks given data are enabled (`live`); the others are off, unless `modes` says otherwise. */
export function worldSeams(world: FakeWorld): WalletPortfolioSeams {
  return {
    mode: async id => { const mode = world.modes?.[id] ?? (id === 'solana' ? world.solana ? 'live' : 'off' : world.evm?.[id] ? 'live' : 'off'); if (mode === 'fail') throw new Error('API_DOWN'); return mode; },
    evmRpc: id => evmChain(id, world.evm?.[id] ?? {}, world.log), evmCatalog: async id => catalogOf(id, world.catalogs?.[id] ?? []),
    solanaRpc: () => solanaChain(SOLANA_WALLET, world.solana ?? {}, world.log), solanaCatalog: async () => world.solanaCatalog ?? solanaCatalogOf([{ symbol: 'USDC', mint: SOLANA_USDC, decimals: 6 }]),
    prices: world.prices ?? null, now: () => CHAIN_NOW, budgetMs: world.budgetMs ?? 5_000, cache: world.cache ?? null,
  };
}

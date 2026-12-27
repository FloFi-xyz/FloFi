// SPDX-License-Identifier: AGPL-3.0-only
/** Closed portfolio snapshots for tests: invented wallets, balances and prices, added up by the real `buildPortfolioSnapshot`. No read of any kind. */
import { buildPortfolioSnapshot, type PortfolioSnapshot, type SnapshotInput, type SnapshotRowInput, type SnapshotWallet } from '../domain/portfolio-snapshot';

export const FIXTURE_EVM = '0x' + '1'.repeat(40), FIXTURE_OTHER_EVM = '0x' + '2'.repeat(40), FIXTURE_SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
export const FIXTURE_AT = '2026-12-20T12:00:00.000Z', FIXTURE_PRICED_AT = '2026-12-20T11:58:00.000Z';
export const FIXTURE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', FIXTURE_CBBTC = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf';
const wallet = (address: string, origin: SnapshotWallet['origin'], verified = true): SnapshotWallet => ({ namespace: address.startsWith('0x') ? 'eip155' : 'solana', address, verified, origin });
type RowPart = Partial<Omit<SnapshotRowInput, 'asset'>> & { readonly address?: string | null; readonly symbol: string; readonly decimals?: number; readonly usd?: string | null; readonly group?: string; readonly tokenName?: string };
export function fixtureRow({ address = null, symbol, decimals = 6, usd = null, group, tokenName, ...rest }: RowPart): SnapshotRowInput {
  const network = rest.network ?? 'base', key = `${network}:${address ?? 'native'}`;
  return { wallet: 0, network, kind: 'LIQUID', protocol: null, positionId: null, asset: { key, group: group ?? key, address, symbol, name: tokenName ?? symbol, decimals, logo: null }, units: '0',
    price: usd === null ? null : { usd, source: 'COINGECKO', observedAt: FIXTURE_PRICED_AT }, unpriced: null, discovery: 'CATALOG', catalog: true, apyPercent: null, ...rest };
}
const AAVE = 'eip155:8453:Aave V3';
/**
 * Two EVM wallets and a Solana one. In cents: wallets 100.00 USDC + 2,000.00 ETH + 50.00 SOL + 12.00 unverified; DeFi 5,000.00; debt 1,500.00. Gross 7,162.00, net 5,662.00.
 * Apart from every total: 3.20 of fees, one token that lures and one with too little market.
 */
export const fixtureInput = (change: Partial<SnapshotInput> = {}): SnapshotInput => ({ observedAt: FIXTURE_AT, mocked: false,
  wallets: [wallet(FIXTURE_EVM, 'CONNECTED'), wallet(FIXTURE_SOLANA, 'CONNECTED'), wallet(FIXTURE_OTHER_EVM, 'ACCOUNT')],
  rows: [
    fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units: '100000000', usd: '1', group: 'USDC' }),
    fixtureRow({ wallet: 2, network: 'ethereum', symbol: 'ETH', decimals: 18, units: '500000000000000000', usd: '4000', group: 'ETH' }),
    fixtureRow({ wallet: 1, network: 'solana', symbol: 'SOL', decimals: 9, units: '250000000', usd: '200', group: 'SOL' }),
    fixtureRow({ symbol: 'NOPE', address: '0x' + 'a'.repeat(40), decimals: 18, units: '12000000000000000000', usd: '1', tokenName: 'Unlisted token', catalog: false, discovery: 'INDEXER' }),
    fixtureRow({ symbol: 'USDC.CLAIM', address: '0x' + 'b'.repeat(40), units: '9990000000', tokenName: 'claim at usdc-gift.example', catalog: false, discovery: 'INDEXER', unpriced: 'SUSPECTED_SPAM' }),
    fixtureRow({ wallet: 2, symbol: 'THIN', address: '0x' + 'c'.repeat(40), units: '1000000', catalog: false, discovery: 'INDEXER', unpriced: 'LOW_LIQUIDITY' }),
    fixtureRow({ symbol: 'cbBTC', address: FIXTURE_CBBTC, decimals: 8, units: '5000000', usd: '100000', kind: 'SUPPLIED', protocol: 'Aave V3', positionId: AAVE, discovery: 'POSITION', apyPercent: '0.02' }),
    fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units: '1500000000', usd: '1', group: 'USDC', kind: 'DEBT', protocol: 'Aave V3', positionId: AAVE, discovery: 'POSITION', apyPercent: '5.1' }),
    fixtureRow({ wallet: 1, network: 'solana', symbol: 'USDC', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', units: '3200000', usd: '1', group: 'USDC', kind: 'COLLECTABLE_FEE', protocol: 'Orca Whirlpools', positionId: 'orca:1', discovery: 'POSITION' }),
  ],
  networks: [
    { wallet: 0, network: 'base', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: FIXTURE_AT, code: null },
    { wallet: 0, network: 'ethereum', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: FIXTURE_AT, code: null },
    { wallet: 1, network: 'solana', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: FIXTURE_AT, code: null },
    { wallet: 2, network: 'base', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: FIXTURE_AT, code: null },
    { wallet: 2, network: 'ethereum', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: FIXTURE_AT, code: null },
  ],
  protocols: [
    { wallet: 0, network: 'base', protocol: 'Aave V3', status: 'COMPLETE', observedAt: FIXTURE_AT, lending: true, gap: 'NONE' },
    { wallet: 1, network: 'solana', protocol: 'Kamino Lend', status: 'COMPLETE', observedAt: FIXTURE_AT, lending: true, gap: 'NONE' },
    { wallet: 1, network: 'solana', protocol: 'Orca Whirlpools', status: 'COMPLETE', observedAt: FIXTURE_AT, lending: false, gap: 'NONE' },
    { wallet: 2, network: 'base', protocol: 'Aave V3', status: 'COMPLETE', observedAt: FIXTURE_AT, lending: true, gap: 'NONE' },
  ],
  // FloFi's records were read for each of them, and nothing is held.
  holds: [0, 1, 2].map(wallet => ({ wallet, code: null, held: [], inTransit: [] })),
  risk: [{ wallet: 0, network: 'base', protocol: 'Aave V3', positionId: AAVE, healthFactor: '2.4666', ltvBps: 3000, liquidationLtvBps: 7400 }], ...change });
export const fixtureSnapshot = (change: Partial<SnapshotInput> = {}): PortfolioSnapshot => buildPortfolioSnapshot(fixtureInput(change));
/** The same person on a worse day: Ethereum did not answer for the second wallet, Aave did not answer for the first, and one balance has no price. */
export function partialFixture(): PortfolioSnapshot {
  const base = fixtureInput();
  return fixtureSnapshot({
    rows: [...base.rows.filter(row => row.network !== 'ethereum' && row.protocol !== 'Aave V3'), fixtureRow({ symbol: 'WEIRD', address: '0x' + 'd'.repeat(40), units: '7000000', unpriced: 'PRICES_UNAVAILABLE' })],
    networks: base.networks.map(network => network.wallet === 2 && network.network === 'ethereum' ? { ...network, status: 'UNAVAILABLE', discovery: 'UNAVAILABLE', observedAt: null, code: 'PORTFOLIO_RPC_UNAVAILABLE' } : network),
    protocols: base.protocols.map(protocol => protocol.wallet === 0 ? { ...protocol, status: 'UNAVAILABLE', observedAt: null, gap: 'MISSING' } : protocol), risk: [] });
}

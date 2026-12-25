// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A02): the pure aggregation of the portfolio snapshot: exact cents, what counts, and what is withheld instead of guessed. */
import { describe, expect, it } from 'vitest';
import { buildPortfolioSnapshot, countedAs, discoveredTokenMark, type SnapshotAsset, type SnapshotInput, type SnapshotNetworkCoverage, type SnapshotProtocolRead, type SnapshotRowInput } from './portfolio-snapshot';

const NOW = '2026-12-23T12:00:00.000Z', EARLIER = '2026-12-23T11:58:00.000Z', FEED = '2026-12-22T20:00:00.000Z';
const EVM = '0x' + 'ab'.repeat(20), SOL = '7EYnhQoR9YM3N7UoaKRoA44Uy8JeaZV3qyouov87awMs';
const asset = (network: string, symbol: string, decimals = 6, group?: string): SnapshotAsset => ({ key: `${network}:${symbol.toLowerCase()}`, group: group ?? `${network}:${symbol.toLowerCase()}`,
  address: symbol.toLowerCase(), symbol, name: null, decimals, logo: null });
const at = (usd: string, source: 'CHAINLINK' | 'COINGECKO' = 'CHAINLINK', observedAt = EARLIER) => ({ usd, source, observedAt });
const row = (input: Partial<SnapshotRowInput>): SnapshotRowInput => ({ wallet: 0, network: 'base', kind: 'LIQUID', protocol: null, positionId: null, asset: asset('base', 'USDC', 6, 'USDC'), units: '100000000',
  price: at('1'), unpriced: null, discovery: 'CATALOG', catalog: true, apyPercent: null, ...input });
const network = (input: Partial<SnapshotNetworkCoverage> = {}): SnapshotNetworkCoverage => ({ wallet: 0, network: 'base', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: NOW, code: null, ...input });
const scan = (input: Partial<SnapshotProtocolRead> = {}): SnapshotProtocolRead => ({ wallet: 0, network: 'base', protocol: 'Aave V3', status: 'COMPLETE', observedAt: NOW, lending: true, gap: 'NONE', ...input });
const build = (input: Partial<SnapshotInput>) => buildPortfolioSnapshot({ observedAt: NOW, wallets: [{ namespace: 'eip155', address: EVM, verified: true, origin: 'CONNECTED' }], rows: [], networks: [network()], protocols: [scan()],
  risk: [], mocked: false, ...input });
const supplied = (input: Partial<SnapshotRowInput> = {}) => row({ kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'aave', discovery: 'POSITION', apyPercent: '4.1', ...input });
const debt = (input: Partial<SnapshotRowInput> = {}) => row({ kind: 'DEBT', protocol: 'Aave V3', positionId: 'aave', discovery: 'POSITION', ...input });

describe('portfolio snapshot totals', () => {
  it('adds wallet and DeFi into gross, keeps debt apart and subtracts it once, to the exact cent', () => {
    // 0.1 + 0.2 in cents, a price with more digits than a cent, and an amount past what a double can hold.
    const snapshot = build({ rows: [row({ units: '100000' }), row({ units: '200000', asset: asset('base', 'DAI') }), row({ units: '9007199254740993000000', asset: asset('base', 'BIG'), price: at('1.000000000000000001', 'COINGECKO') }),
      supplied({ units: '50000000' }), row({ kind: 'LIQUIDITY', protocol: 'Uniswap V3', positionId: 'lp', units: '25000000' }), debt({ units: '30000000' })] });
    expect(snapshot.totals).toEqual({ walletUsd: '9007199254740993.31', defiUsd: '75.00', grossUsd: '9007199254741068.31', debtUsd: '30.00', netUsd: '9007199254741038.31', complete: true });
    expect(snapshot.rows.map(item => item.valueUsd)).toEqual(['0.10', '0.20', '9007199254740993.01', '50.00', '25.00', '30.00']);
  });

  it('never counts a receipt, collectable fees, a reward or a marked token, and lists every one of them', () => {
    const rows = [row({}), row({ kind: 'RECEIPT', asset: asset('base', 'aUSDC'), units: '900000000' }), row({ kind: 'COLLECTABLE_FEE', protocol: 'Uniswap V3', positionId: 'lp', units: '7000000' }),
      row({ kind: 'REWARD', units: '7000000' }), row({ asset: asset('base', 'VISIT'), price: at('5', 'COINGECKO'), unpriced: 'SUSPECTED_SPAM', discovery: 'INDEXER', catalog: false }),
      row({ asset: asset('base', 'THIN'), price: at('5', 'COINGECKO'), unpriced: 'LOW_LIQUIDITY', discovery: 'INDEXER', catalog: false })];
    const snapshot = build({ rows });
    expect(snapshot.rows).toHaveLength(6);
    expect(snapshot.totals).toMatchObject({ grossUsd: '100.00', walletUsd: '100.00', defiUsd: '0.00', netUsd: '100.00' });
    // The fee keeps its value to be shown; a marked token shows neither a value nor the price that nobody can vouch for.
    expect(snapshot.rows.map(item => [item.valueUsd, item.price?.usd ?? null, countedAs(item)])).toEqual([['100.00', '1', 'WALLET'], ['900.00', '1', null], ['7.00', '1', null], ['7.00', '1', null], [null, null, null], [null, null, null]]);
    expect(snapshot.coverage).toMatchObject({ unpricedCount: 0, suspectedSpamCount: 2, privateBalances: 'NOT_INCLUDED' });
    // The receipt stands for money no reader counted, so the totals are a lower bound; the marked tokens alone would not make them one.
    expect(snapshot.totals.complete).toBe(false);
    expect(build({ rows: rows.filter(item => item.kind !== 'RECEIPT') }).totals.complete).toBe(true);
  });

  it('withholds net while a debt has no price, a lending scan failed or the wallet is not proven, and says which scan could hide one', () => {
    const unpriced = build({ rows: [row({}), debt({ price: null, unpriced: 'NO_PRICE' })] });
    expect(unpriced.totals).toEqual({ walletUsd: '100.00', defiUsd: '0.00', grossUsd: '100.00', debtUsd: null, netUsd: null, complete: false });
    const partly = build({ rows: [row({}), debt({ units: '10000000' }), debt({ price: null, unpriced: 'PRICES_UNAVAILABLE' })] });
    expect(partly.totals).toMatchObject({ debtUsd: '10.00', netUsd: null });
    for (const failed of [scan({ status: 'UNAVAILABLE', observedAt: null }), scan({ status: 'PARTIAL', gap: 'MISSING' }), scan({ status: 'WALLET_UNVERIFIED', gap: 'MISSING', observedAt: null })]) {
      const snapshot = build({ rows: [row({})], protocols: [failed] });
      expect(snapshot.totals, failed.status).toEqual({ walletUsd: '100.00', defiUsd: null, grossUsd: '100.00', debtUsd: null, netUsd: null, complete: false });
      expect(snapshot.coverage.protocols).toEqual([{ wallet: 0, network: 'base', protocol: 'Aave V3', status: failed.status, observedAt: failed.observedAt, debtUnknown: true }]);
    }
    // A liquidity scan holds no debt: its failure leaves gross a lower bound and net stated.
    const liquidity = build({ rows: [row({})], protocols: [scan(), scan({ protocol: 'Uniswap V3', lending: false, status: 'UNAVAILABLE' })] });
    expect(liquidity.totals).toEqual({ walletUsd: '100.00', defiUsd: null, grossUsd: '100.00', debtUsd: '0.00', netUsd: '100.00', complete: false });
    expect(liquidity.coverage.protocols.some(item => 'debtUnknown' in item)).toBe(false);
    // A class of obligations that was not searched leaves nothing seen out: the scan is partial, net is stated.
    expect(build({ rows: [row({})], protocols: [scan({ protocol: 'Kamino Lend', status: 'PARTIAL', gap: 'LIMITED' })] }).totals).toEqual({ walletUsd: '100.00', defiUsd: '0.00', grossUsd: '100.00', debtUsd: '0.00',
      netUsd: '100.00', complete: false });
  });

  it('states a net below zero with its sign', () => {
    expect(build({ rows: [row({ units: '5000000' }), debt({ units: '12340000' })] }).totals).toMatchObject({ grossUsd: '5.00', debtUsd: '12.34', netUsd: '-7.34' });
  });

  it('never reads an outage as zero, and says zero only for what was read and empty', () => {
    const none = { walletUsd: null, defiUsd: null, grossUsd: null, debtUsd: null, netUsd: null, complete: false };
    expect(build({ networks: [network({ status: 'UNAVAILABLE', discovery: 'UNAVAILABLE', observedAt: null, code: 'PORTFOLIO_READ_TIMEOUT' })], protocols: [scan({ status: 'UNAVAILABLE', observedAt: null })] }).totals).toEqual(none);
    // Balances failed, positions were read and empty: still nothing to call a total.
    expect(build({ networks: [network({ status: 'UNAVAILABLE', discovery: 'UNAVAILABLE', observedAt: null })] }).totals).toEqual({ ...none, defiUsd: '0.00', debtUsd: '0.00' });
    // One network of two failed: an empty other one is not an empty wallet.
    expect(build({ networks: [network(), network({ network: 'ethereum', status: 'UNAVAILABLE', discovery: 'UNAVAILABLE', observedAt: null })] }).totals).toMatchObject({ walletUsd: null, grossUsd: null });
    expect(build({}).totals).toEqual({ walletUsd: '0.00', defiUsd: '0.00', grossUsd: '0.00', debtUsd: '0.00', netUsd: '0.00', complete: true });
    // A held asset without a price is not worth zero.
    expect(build({ rows: [row({ price: null, unpriced: 'NO_PRICE' })] })).toMatchObject({ totals: { walletUsd: null, grossUsd: null, netUsd: null, complete: false }, coverage: { unpricedCount: 1 } });
    expect(build({ rows: [row({ units: null })] }).rows[0]).toMatchObject({ valueUsd: null, price: null, unpriced: 'BALANCE_UNAVAILABLE' });
    // A search for tokens outside the catalog that failed or stopped short: what it did not list may be all the wallet has.
    for (const discovery of ['UNAVAILABLE', 'PARTIAL'] as const) {
      expect(build({ networks: [network({ discovery })] }).totals, discovery).toEqual({ ...none, defiUsd: '0.00', debtUsd: '0.00' });
      // Dust worth less than a cent beside that gap is not a wallet worth zero, and money that was read stays, as a lower bound.
      expect(build({ networks: [network({ discovery })], rows: [row({ units: '1' })] }).totals, discovery).toMatchObject({ walletUsd: null, grossUsd: null, netUsd: null });
      expect(build({ networks: [network({ discovery })], rows: [row({})] }).totals, discovery).toMatchObject({ walletUsd: '100.00', grossUsd: '100.00', netUsd: '100.00', complete: false });
    }
    // Without a source for them the search was never possible: the network says so, and the zero is of what this deployment reads.
    for (const discovery of ['NOT_CONFIGURED', 'UNSUPPORTED'] as const) expect(build({ networks: [network({ discovery })] }).totals, discovery).toMatchObject({ walletUsd: '0.00', complete: true });
    expect(build({ rows: [row({ units: '1' })] }).totals).toMatchObject({ walletUsd: '0.00', grossUsd: '0.00', complete: true });
    expect(build({ rows: [row({ units: '1' }), row({ price: null, unpriced: 'NO_PRICE' })] }).totals).toMatchObject({ walletUsd: null, grossUsd: null });
    expect(build({ rows: [row({}), debt({ units: '1' })], protocols: [scan({ status: 'PARTIAL', gap: 'MISSING' })] }).totals).toMatchObject({ debtUsd: null, netUsd: null });
    // The empty side of a liquidity position is exactly nothing, priced or not.
    expect(build({ rows: [row({ kind: 'LIQUIDITY', protocol: 'Uniswap V3', positionId: 'lp', units: '0', price: null, unpriced: 'NO_PRICE' })] })).toMatchObject({ rows: [{ valueUsd: '0.00', unpriced: null }], totals: { complete: true } });
  });

  it('keeps a network that is off apart from one that failed, and discovery that was never possible apart from one that broke', () => {
    const complete = (coverage: Partial<SnapshotNetworkCoverage>, protocol: Partial<SnapshotProtocolRead> = {}) => build({ rows: [row({})], networks: [network(), network({ network: 'robinhood', ...coverage })], protocols: [scan(protocol)] }).totals.complete;
    expect(complete({ status: 'NOT_ENABLED', discovery: 'UNSUPPORTED', observedAt: null })).toBe(true);
    expect(complete({ discovery: 'UNSUPPORTED' })).toBe(true);
    expect(complete({ discovery: 'NOT_CONFIGURED' })).toBe(true);
    expect(complete({}, { status: 'UNSUPPORTED', observedAt: null })).toBe(true);
    for (const coverage of [{ status: 'UNAVAILABLE' as const }, { status: 'PARTIAL' as const }, { discovery: 'PARTIAL' as const }, { discovery: 'UNAVAILABLE' as const }]) expect(complete(coverage), JSON.stringify(coverage)).toBe(false);
    // Every network off: nothing was read, so nothing is complete or zero.
    expect(build({ networks: [network({ status: 'NOT_ENABLED', discovery: 'UNSUPPORTED', observedAt: null })], protocols: [] }).totals).toMatchObject({ walletUsd: null, grossUsd: null, complete: false });
  });

  it('keeps a protocol this deployment switched off apart from one that does not exist there: a debt or a deposit in it is possible and unread', () => {
    const off = (input: Partial<SnapshotProtocolRead> = {}) => build({ rows: [row({})], protocols: [scan({ status: 'UNSUPPORTED', observedAt: null, gap: 'MISSING', ...input }), scan({ protocol: 'Uniswap V3', lending: false })] });
    const lending = off();
    expect(lending.totals).toEqual({ walletUsd: '100.00', defiUsd: null, grossUsd: '100.00', debtUsd: null, netUsd: null, complete: false });
    expect(lending.coverage.protocols[0]).toEqual({ wallet: 0, network: 'base', protocol: 'Aave V3', status: 'UNSUPPORTED', observedAt: null, debtUnknown: true, notServed: true });
    // A liquidity protocol holds no debt: net is stated, as a lower bound.
    const liquidity = off({ protocol: 'Orca Whirlpools', lending: false });
    expect(liquidity.totals).toMatchObject({ defiUsd: null, debtUsd: '0.00', netUsd: '100.00', complete: false });
    expect(liquidity.coverage.protocols[0]).not.toHaveProperty('debtUnknown');
    // No such market on the network: nothing the snapshot could have read.
    const none = off({ gap: 'NONE' });
    expect(none.totals).toEqual({ walletUsd: '100.00', defiUsd: '0.00', grossUsd: '100.00', debtUsd: '0.00', netUsd: '100.00', complete: true });
    expect(none.coverage.protocols[0]).toEqual({ wallet: 0, network: 'base', protocol: 'Aave V3', status: 'UNSUPPORTED', observedAt: null });
  });

  it('treats a Bitcoin wallet alone as a whole portfolio: no protocol to read, no debt possible', () => {
    const bitcoin = row({ network: 'bitcoin', asset: { ...asset('bitcoin', 'BTC', 8, 'BTC'), address: null }, units: '150000000', price: at('90000.5') });
    const input = { networks: [network({ network: 'bitcoin', discovery: 'UNSUPPORTED' as const })], protocols: [] };
    expect(build({ ...input, rows: [bitcoin] }).totals).toEqual({ walletUsd: '135000.75', defiUsd: null, grossUsd: '135000.75', debtUsd: '0.00', netUsd: '135000.75', complete: true });
    expect(build({ ...input, rows: [] }).totals).toMatchObject({ walletUsd: '0.00', grossUsd: '0.00', netUsd: '0.00' });
  });
});

describe('BUILD-FLOFI-POSITION-GUARDIAN-001: the positions of a wallet', () => {
  it('alone say nothing of the wallet around them: no gross, no net, no share, never complete, and a zero of theirs is still a zero', () => {
    const input = { networks: [], parts: 'POSITIONS' as const }, snapshot = build({ ...input, rows: [supplied({ units: '50000000' }), debt({ units: '20000000' })] });
    expect(snapshot.totals).toEqual({ walletUsd: null, defiUsd: '50.00', grossUsd: null, debtUsd: '20.00', netUsd: null, complete: false });
    expect(snapshot).toMatchObject({ parts: 'POSITIONS', allocation: { byNetwork: [], byAsset: [], byProtocol: [], byWallet: [] }, rows: [{ valueUsd: '50.00' }, { valueUsd: '20.00' }] });
    expect(build(input).totals).toEqual({ walletUsd: null, defiUsd: '0.00', grossUsd: null, debtUsd: '0.00', netUsd: null, complete: false });
    // The whole snapshot does not carry the mark.
    expect(build({})).not.toHaveProperty('parts');
  });
  it('carry what was liquidated and which partial scan accounted for all it found, and neither makes a total whole', () => {
    const liquidated = [{ wallet: 0, network: 'base', protocol: 'Jupiter Lend', positionId: 'v:1' }], partly = { status: 'PARTIAL', gap: 'MISSING' } as const;
    const snapshot = build({ rows: [row({})], liquidated, protocols: [scan({ protocol: 'Jupiter Lend', ...partly, accounted: true }), scan(partly)] });
    expect(snapshot.liquidated).toEqual(liquidated);
    expect(snapshot.coverage.protocols.map(item => item.accounted ?? false)).toEqual([true, false]);
    expect(snapshot.totals).toMatchObject({ netUsd: null, complete: false });
    expect(build({ liquidated: [] })).not.toHaveProperty('liquidated');
  });
  it('keep the range, what the pool holds and how a fee was read, and none of them changes a total', () => {
    const range = { lower: '2000', upper: '4000', current: '3000', base: 'WETH', quote: 'USDC', full: false }, lp = { kind: 'LIQUIDITY' as const, protocol: 'Uniswap V3', positionId: 'lp', units: '5000000' };
    const snapshot = build({ rows: [row({ ...lp, range, poolTvlUsd: '7000000.00' }), row({ ...lp, kind: 'COLLECTABLE_FEE', units: '0' }), row({ ...lp, kind: 'COLLECTABLE_FEE', recorded: true }), supplied({ collateral: false })] });
    expect(snapshot.rows).toMatchObject([{ range, poolTvlUsd: '7000000.00', valueUsd: '5.00' }, { units: '0', valueUsd: '0.00' }, { recorded: true }, { collateral: false, valueUsd: '100.00' }]);
    expect(snapshot.totals).toEqual({ walletUsd: '0.00', defiUsd: '105.00', grossUsd: '105.00', debtUsd: '0.00', netUsd: '105.00', complete: true });
  });
});

describe('portfolio snapshot allocation', () => {
  it('shares the priced gross by network, asset group, protocol and wallet, each adding up to 1000', () => {
    const wallets = [{ namespace: 'eip155' as const, address: EVM, verified: true, origin: 'CONNECTED' as const }, { namespace: 'solana' as const, address: SOL, verified: true, origin: 'ACCOUNT' as const }];
    const eth = asset('base', 'ETH', 18, 'ETH');
    const snapshot = build({ wallets, networks: [network(), network({ wallet: 1, network: 'solana' })], rows: [row({}), row({ wallet: 1, network: 'solana', asset: asset('solana', 'USDC', 6, 'USDC') }),
      supplied({ asset: eth, units: '100000000000000000', price: at('1000') }), row({ asset: asset('base', 'MEME'), price: null, unpriced: 'NO_PRICE' }), debt({ units: '40000000' })] });
    expect(snapshot.allocation).toEqual({
      byNetwork: [{ key: 'base', label: 'Base', valueUsd: '200.00', perMille: 667 }, { key: 'solana', label: 'Solana', valueUsd: '100.00', perMille: 333 }],
      // The issuer's USDC is one asset on both networks; the debt and the unpriced token have no share.
      byAsset: [{ key: 'USDC', label: 'USDC', valueUsd: '200.00', perMille: 667 }, { key: 'ETH', label: 'ETH', valueUsd: '100.00', perMille: 333 }],
      byProtocol: [{ key: 'WALLET', label: 'Wallet', valueUsd: '200.00', perMille: 667 }, { key: 'Aave V3', label: 'Aave V3', valueUsd: '100.00', perMille: 333 }],
      byWallet: [{ key: `eip155:${EVM}`, label: '0xabab…abab', valueUsd: '200.00', perMille: 667 }, { key: `solana:${SOL}`, label: '7EYn…awMs', valueUsd: '100.00', perMille: 333 }],
    });
    for (const shares of Object.values(snapshot.allocation)) expect(shares.reduce((sum, share) => sum + share.perMille, 0)).toBe(1000);
    expect(build({}).allocation).toEqual({ byNetwork: [], byAsset: [], byProtocol: [], byWallet: [] });
  });

  it('dates the snapshot by the oldest observation a figure rests on', () => {
    expect(build({ rows: [row({ price: at('1', 'CHAINLINK', FEED) })] }).oldestObservedAt).toBe(FEED);
    expect(build({ rows: [row({ price: at('1', 'CHAINLINK', FEED), unpriced: 'LOW_LIQUIDITY' })] }).oldestObservedAt).toBe(NOW);
    expect(build({ networks: [], protocols: [] }).oldestObservedAt).toBeNull();
  });
});

describe('a token outside the catalog', () => {
  const token = { suspicious: false, priced: true, units: '1000000', decimals: 6, priceUsd: '2', reserveUsd: 50_000, marketCapUsd: 90_000_000 };
  it('counts with a price and liquidity behind it, and is marked otherwise', () => {
    expect(discoveredTokenMark(token)).toBeNull();
    expect(discoveredTokenMark({ ...token, reserveUsd: 9_999 })).toBe('LOW_LIQUIDITY');
    expect(discoveredTokenMark({ ...token, reserveUsd: null })).toBe('LOW_LIQUIDITY');
    // A balance the pools could not pay out: 40,000 tokens "worth" $80,000 against $50,000 of reserves.
    expect(discoveredTokenMark({ ...token, units: '40000000000' })).toBe('LOW_LIQUIDITY');
    expect(discoveredTokenMark({ ...token, units: '25000000000' })).toBeNull();
    expect(discoveredTokenMark({ ...token, suspicious: true })).toBeNull();
    expect(discoveredTokenMark({ ...token, suspicious: true, priced: false, priceUsd: null })).toBe('SUSPECTED_SPAM');
    expect(discoveredTokenMark({ ...token, priced: false, priceUsd: null })).toBeNull();
  });
  // BUILD-FLOFI-FINANCIAL-RELIABILITY-001 (P04). KNOWN before it: whoever deploys a token sets its price and puts it in a pool on one side alone, which CoinGecko adds up as reserves of the token at that price.
  it('is worth nothing in a total by a price and reserves its own deployer can make: CoinGecko must have verified its market cap', () => {
    for (const marketCapUsd of [null, 0, Number.NaN]) {
      expect(discoveredTokenMark({ ...token, reserveUsd: 80_000_000, marketCapUsd })).toBe('NO_PRICE');
      // A known symbol alone may be a real coin nobody verified yet: it is not called spam, and the total beside it is partial. A link or a claim is spam.
      expect(discoveredTokenMark({ ...token, suspicious: true, reserveUsd: 80_000_000, marketCapUsd })).toBe('NO_PRICE');
      expect(discoveredTokenMark({ ...token, suspicious: true, lures: true, reserveUsd: 80_000_000, marketCapUsd })).toBe('SUSPECTED_SPAM');
      // FloFi's own registry vouches for a dollar coin by its address; its market still has to be there.
      expect(discoveredTokenMark({ ...token, suspicious: true, registered: true, marketCapUsd })).toBeNull(); expect(discoveredTokenMark({ ...token, registered: true, reserveUsd: 9_999, marketCapUsd })).toBe('LOW_LIQUIDITY');
      expect(discoveredTokenMark({ ...token, reserveUsd: 9_999, marketCapUsd })).toBe('LOW_LIQUIDITY');
    }
    // No balance is worth more than the whole token, however deep a pool of the token alone looks.
    expect(discoveredTokenMark({ ...token, units: '1000000000000', reserveUsd: 80_000_000, marketCapUsd: 500 })).toBe('LOW_LIQUIDITY');
    // A bridged coin shares its symbol with the listed one and is no copy: its own address is verified.
    expect(discoveredTokenMark({ ...token, suspicious: true })).toBeNull();
  });
  it('never judges a receipt by its own market: a thin pool of a vault share says nothing about the deposit', () => {
    const receipt = { ...token, receipt: true };
    for (const reserveUsd of [null, 3_000, 50_000]) expect(discoveredTokenMark({ ...receipt, units: '40000000000', reserveUsd }), String(reserveUsd)).toBeNull();
    expect(discoveredTokenMark({ ...receipt, suspicious: true, reserveUsd: 3_000 })).toBeNull();
    // Without any price, text that lures is still what it looks like.
    expect(discoveredTokenMark({ ...receipt, suspicious: true, priced: false, priceUsd: null })).toBe('SUSPECTED_SPAM');
  });
});

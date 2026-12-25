// SPDX-License-Identifier: AGPL-3.0-only
// A07: the words and figures every surface takes from one snapshot: the leading figure with its state, each wallet's part, what is missing in words, and no code anywhere.
import { describe, expect, it } from 'vitest';
import { portuguesePortfolioPage } from '../i18n/pt-portfolio-page';
import { FIXTURE_OTHER_EVM, fixtureInput, fixtureRow, fixtureSnapshot, partialFixture } from '../test-utils/portfolio-snapshot-fixture';
import { centsText, signedCents } from './portfolio-intelligence';
import { LENDING_NAMES, liquidatable, moneyText, netWithheld, riskText, rowsPart, rowsTotal, SNAPSHOT_TEXT, snapshotGaps, snapshotGroups, snapshotHeadline, snapshotLimits, snapshotParts, UNPRICED_TEXT, walletFigures, walletsLeft } from './portfolio-snapshot-text';
import { shortAddress } from './wallet-portfolio';
import { LENDING_PROTOCOLS } from '../server/defi-positions';

const words = (list: readonly { readonly text: string; readonly values: readonly string[] }[]) => list.map(item => item.text.replace(/\{(\d)\}/g, (_, i: string) => item.values[Number(i)]!));

describe('the leading figure', () => {
  it('is the net worth, complete, when everything was read and priced', () => {
    const snapshot = fixtureSnapshot();
    expect(snapshot.totals).toEqual({ grossUsd: '7162.00', walletUsd: '2162.00', defiUsd: '5000.00', debtUsd: '1500.00', netUsd: '5662.00', complete: true });
    expect(snapshotHeadline(snapshot)).toEqual({ kind: 'NET', usd: '5662.00', complete: true, why: null });
    expect(snapshotParts(snapshot)).toEqual({ wallet: { usd: '2162.00', complete: true }, defi: { usd: '5000.00', complete: true }, debt: { usd: '1500.00', complete: true } });
    expect(snapshotGaps(snapshot)).toEqual([]); expect(snapshotLimits(snapshot)).toEqual([]);
  });
  it('is never complete while a wallet of the person is not in it', () => {
    for (const left of [{ omittedWallets: 1 }, { bitcoinUnproven: true }, { bitcoinUnknown: true }, { otherBitcoin: 1 }]) {
      expect(snapshotHeadline(fixtureSnapshot(), left)).toMatchObject({ kind: 'NET', usd: '5662.00', complete: false });
      expect(Object.values(snapshotParts(fixtureSnapshot(), left)).map(part => part.complete)).toEqual([false, false, false]); expect(walletsLeft(left)).toHaveLength(1);
    }
    expect(walletsLeft({ omittedWallets: 0, bitcoinUnproven: false, bitcoinUnknown: false, otherBitcoin: 0 })).toEqual([]);
    expect(words(walletsLeft({ omittedWallets: 2, bitcoinUnknown: true, otherBitcoin: 3 }))).toEqual(['2 more wallets of your account are not in these figures.', 'FloFi could not check now whether your account has a Bitcoin wallet. If it does, it is not in these figures.', '3 other Bitcoin wallets of your account are not in these figures.']);
  });
  it('blames a price only when an asset that was read has none: a failed read is named instead', () => {
    const base = fixtureInput(), empty = { rows: [], risk: [] }, why = (change: Parameters<typeof fixtureSnapshot>[0]) => { const snapshot = fixtureSnapshot({ ...empty, ...change }); expect(snapshotHeadline(snapshot)).toMatchObject({ kind: 'NONE', usd: null, complete: false }); return words([netWithheld(snapshot)])[0]; };
    expect(why({ networks: base.networks.map(network => ({ ...network, status: 'UNAVAILABLE', discovery: 'UNAVAILABLE' })) })).toBe('No total is shown because balances could not be read: Base, Ethereum, Solana.');
    expect(why({ networks: base.networks.map(network => network.wallet === 0 ? { ...network, discovery: 'UNAVAILABLE' } : network) })).toBe('No total is shown because tokens outside FloFi’s list could not all be checked: Base (0x1111…1111), Ethereum (0x1111…1111).');
    expect(why({ protocols: base.protocols.map(protocol => protocol.lending ? protocol : { ...protocol, status: 'UNAVAILABLE', gap: 'MISSING' }) })).toBe('No total is shown because DeFi positions could not all be read: Orca Whirlpools · Solana.');
    expect(why({ protocols: [], networks: base.networks.map(network => ({ ...network, status: 'NOT_ENABLED', discovery: 'UNSUPPORTED' })) })).toBe('No total is shown because FloFi reads no network of these wallets right now.');
    expect(why({ rows: [fixtureRow({ symbol: 'X', address: '0x' + 'e'.repeat(40), units: null })] })).toBe('No total is shown because balances could not be read: X · Base.');
    // Dust has a price: then the asset without one is named, not everything.
    expect(why({ rows: [fixtureRow({ symbol: 'DUST', address: '0x' + 'd'.repeat(40), units: '1', usd: '1' }), fixtureRow({ symbol: 'X', address: '0x' + 'e'.repeat(40), units: '1' })] })).toBe('No total is shown because these assets have no verified price: X · Base.');
    // Tokens strangers sent never make a sentence as long as their number, and never hide the asset of FloFi's list that has no price.
    const sent = Array.from({ length: 30 }, (_, i) => fixtureRow({ symbol: `T${i}`, address: '0x' + (i + 16).toString(16).repeat(20), units: '1', catalog: false }));
    expect(why({ rows: [fixtureRow({ symbol: 'DUST', address: '0x' + 'd'.repeat(40), units: '1', usd: '1' }), ...sent, fixtureRow({ symbol: 'X', address: '0x' + 'e'.repeat(40), units: '1' })] })).toBe('No total is shown because these assets have no verified price: X · Base, T0 · Base, T1 · Base, ….');
  });
  it('a debt is not certain while a lending protocol was searched only in part, in the total and in the wallet it concerns', () => {
    const base = fixtureInput(), limited = (name: string) => fixtureSnapshot({ protocols: base.protocols.map(protocol => protocol.protocol === name ? { ...protocol, status: 'PARTIAL', gap: 'LIMITED' } : protocol) }), snapshot = limited('Kamino Lend');
    expect(snapshot.totals).toMatchObject({ debtUsd: '1500.00', netUsd: '5662.00', complete: false }); expect(snapshotParts(snapshot)).toMatchObject({ wallet: { complete: true }, defi: { complete: false }, debt: { usd: '1500.00', complete: false } });
    expect(walletFigures(snapshot).map(({ debtUsd, debtComplete }) => [debtUsd, debtComplete])).toEqual([['1500.00', true], [null, false], [null, true]]);
    // Liquidity owes nothing: its gap says nothing about a debt.
    expect(snapshotParts(limited('Orca Whirlpools')).debt).toEqual({ usd: '1500.00', complete: true }); expect([...LENDING_NAMES].sort()).toEqual([...LENDING_PROTOCOLS].sort());
  });
  it('is the assets, partial, while a debt could exist unread, and says which protocol', () => {
    const snapshot = partialFixture();
    expect(snapshot.totals).toMatchObject({ grossUsd: '162.00', netUsd: null, debtUsd: null, complete: false });
    expect(snapshotHeadline(snapshot)).toMatchObject({ kind: 'ASSETS', usd: '162.00', complete: false });
    expect(words([netWithheld(snapshot)])).toEqual([`Net worth is not shown because debts could not be read: Aave V3 · Base (${shortAddress(snapshot.wallets[0]!.address)}).`]);
  });
  it('says that a wallet is not verified, or that a debt has no price, instead of blaming a protocol', () => {
    const base = fixtureInput(), unverified = fixtureSnapshot({ wallets: base.wallets.map((wallet, i) => i === 2 ? { ...wallet, verified: false } : wallet),
      protocols: base.protocols.map(protocol => protocol.wallet === 2 ? { ...protocol, status: 'WALLET_UNVERIFIED', observedAt: null, gap: 'MISSING' } : protocol) });
    expect(words([netWithheld(unverified)])[0]).toBe(`Net worth is not shown because debts are read only for wallets you verified or linked. Not verified: ${shortAddress(FIXTURE_OTHER_EVM)}.`);
    expect(words(snapshotGaps(unverified))).toEqual([`DeFi positions are read only for wallets you verified or linked. Not verified: ${shortAddress(FIXTURE_OTHER_EVM)}.`]);
    const unpriced = fixtureSnapshot({ rows: base.rows.map(row => row.kind === 'DEBT' ? { ...row, price: null } : row) });
    expect(words([netWithheld(unpriced)])[0]).toBe('Net worth is not shown because a debt has no price: USDC · Base.');
    const nothing = fixtureSnapshot({ rows: [fixtureRow({ symbol: 'X', address: '0x' + 'e'.repeat(40), units: '1' })] });
    expect(snapshotHeadline(nothing)).toMatchObject({ kind: 'NONE', usd: null, complete: false }); expect(words([netWithheld(nothing)])[0]).toBe('No total is shown because nothing that was read has a verified price.');
  });
});

describe('what is missing, in words', () => {
  it('names the network and the protocol, with the wallet only when the others were read', () => {
    expect(words(snapshotGaps(partialFixture()))).toEqual([`Balances could not be read: Ethereum (${shortAddress(FIXTURE_OTHER_EVM)}).`, `DeFi positions could not be read: Aave V3 · Base (0x1111…1111).`]);
    const base = fixtureInput(), all = fixtureSnapshot({ networks: base.networks.map(network => network.network === 'ethereum' ? { ...network, status: 'UNAVAILABLE' } : network) });
    expect(words(snapshotGaps(all))).toEqual(['Balances could not be read: Ethereum.']);
  });
  it('tells a failed look for other tokens, a partial scan and a protocol that is off apart from what this deployment never looks for', () => {
    const base = fixtureInput(), snapshot = fixtureSnapshot({
      networks: base.networks.map(network => network.wallet === 1 ? { ...network, discovery: 'UNAVAILABLE' as const } : network.network === 'ethereum' ? { ...network, status: 'NOT_ENABLED' as const, discovery: 'UNSUPPORTED' as const } : { ...network, discovery: 'NOT_CONFIGURED' as const }),
      protocols: base.protocols.map(protocol => protocol.protocol === 'Kamino Lend' ? { ...protocol, status: 'UNSUPPORTED' as const, gap: 'MISSING' as const } : protocol.protocol === 'Orca Whirlpools' ? { ...protocol, status: 'PARTIAL' as const, gap: 'MISSING' as const } : protocol) });
    expect(words(snapshotGaps(snapshot))).toEqual(['Tokens outside FloFi’s list could not all be checked: Solana.', 'DeFi positions were read only in part: Orca Whirlpools · Solana.',
      'FloFi does not read these protocols right now, so a deposit or a debt there is missing: Kamino Lend · Solana.']);
    expect(words(snapshotLimits(snapshot))).toEqual(['FloFi does not read these networks right now: Ethereum.', 'On these networks FloFi looks only for the tokens on its own list: Base.']);
  });
  it('a token that stands for a position FloFi does not read is a gap, not spam', () => {
    const snapshot = fixtureSnapshot({ rows: [...fixtureInput().rows, fixtureRow({ symbol: 'vUSDC', address: '0x' + 'f'.repeat(40), units: '5', kind: 'RECEIPT', catalog: false, unpriced: 'NO_PRICE' })] });
    expect(words(snapshotGaps(snapshot))).toEqual(['These tokens stand for a position FloFi does not read, so their value is not counted: vUSDC · Base.']);
    expect(snapshotGroups(snapshot).unverified.map(row => row.asset.symbol)).toEqual(['NOPE', 'vUSDC']);
  });
  it('says every sentence in Portuguese too, and never a code', () => {
    const sentences = [...Object.values(SNAPSHOT_TEXT), ...Object.values(UNPRICED_TEXT)];
    for (const text of sentences) {
      expect(portuguesePortfolioPage[text], text).toBeTruthy(); expect(`${text} ${portuguesePortfolioPage[text]}`, text).not.toMatch(/[A-Z]{3,}_|—/);
      expect([...text.matchAll(/\{\d\}/g)].map(String).sort(), text).toEqual([...portuguesePortfolioPage[text]!.matchAll(/\{\d\}/g)].map(String).sort());
    }
  });
});

describe('the parts', () => {
  it('gives every wallet its own total, and the totals add up to the whole', () => {
    const snapshot = fixtureSnapshot(), figures = walletFigures(snapshot);
    expect(figures.map(({ assetsUsd, debtUsd, complete }) => [assetsUsd, debtUsd, complete])).toEqual([['5112.00', '1500.00', true], ['50.00', null, true], ['2000.00', null, true]]);
    expect(centsText(figures.reduce((sum, figure) => sum + signedCents(figure.assetsUsd)!, 0n))).toBe(snapshot.totals.grossUsd);
    // The wallet whose network did not answer has no figure (never zero); the one beside it is unaffected.
    expect(walletFigures(partialFixture()).map(({ assetsUsd, complete }) => [assetsUsd, complete])).toEqual([['112.00', false], ['50.00', true], [null, false]]);
  });
  it('keeps unverified tokens, suspected spam and fees apart from the listed assets', () => {
    const groups = snapshotGroups(fixtureSnapshot());
    expect(groups.listed.map(row => row.asset.symbol)).toEqual(['ETH', 'USDC', 'SOL']); expect(groups.unverified.map(row => row.asset.symbol)).toEqual(['NOPE']);
    expect(groups.marked.map(row => row.asset.symbol).sort()).toEqual(['THIN', 'USDC.CLAIM']); expect(rowsTotal(groups.collectable)).toBe('3.20'); expect(rowsTotal([])).toBeNull();
    // Fees that were read as nothing are not listed as something to collect, in any surface: they all take this list.
    const collected = fixtureSnapshot({ rows: [...fixtureInput().rows, fixtureRow({ symbol: 'USDC', address: '0x' + 'e'.repeat(40), units: '0', usd: '1', kind: 'COLLECTABLE_FEE', protocol: 'Uniswap V3', positionId: 'uni:1', discovery: 'POSITION' })] });
    expect(collected.rows.filter(row => row.kind === 'COLLECTABLE_FEE')).toHaveLength(2); expect(snapshotGroups(collected).collectable).toEqual(groups.collectable);
    // A fee without a price makes the sum of the others partial, wherever the sum is shown.
    expect(rowsPart(groups.collectable)).toEqual({ usd: '3.20', complete: true }); expect(rowsPart([...groups.collectable, { ...groups.collectable[0]!, valueUsd: null, unpriced: 'PRICES_UNAVAILABLE' }])).toEqual({ usd: '3.20', complete: false });
    expect(snapshotGroups(partialFixture()).unpriced.map(row => row.asset.symbol)).toEqual(['WEIRD']);
  });
  // BUILD-FLOFI-FINANCIAL-RELIABILITY-001 (P04). KNOWN before it: the table left out a counted token that is not on FloFi's list, so its values did not add up to the figure above it.
  it('lists in the assets table every balance a total counts, so its values add up to what is in wallets, and nothing that no total counts', () => {
    for (const snapshot of [fixtureSnapshot(), partialFixture()]) {
      const { assets } = snapshotGroups(snapshot);
      expect(rowsTotal(assets)).toBe(snapshot.totals.walletUsd);
      expect(assets.filter(row => !row.catalog && row.valueUsd === null)).toEqual([]); expect(assets.some(row => ['SUSPECTED_SPAM', 'LOW_LIQUIDITY'].includes(row.unpriced ?? ''))).toBe(false);
    }
    expect(snapshotGroups(fixtureSnapshot()).assets.map(row => [row.asset.symbol, row.catalog])).toEqual([['ETH', true], ['USDC', true], ['SOL', true], ['NOPE', false]]);
    // One without a verified price is in no total and in no table: it only makes the figure partial.
    const unverified = fixtureSnapshot({ rows: [...fixtureInput().rows, fixtureRow({ symbol: 'ODD', address: '0x' + '9'.repeat(40), units: '5', catalog: false, unpriced: 'NO_PRICE' })] });
    expect(snapshotGroups(unverified).assets.map(row => row.asset.symbol)).not.toContain('ODD'); expect(unverified.totals).toMatchObject({ walletUsd: fixtureSnapshot().totals.walletUsd, complete: false });
  });
  it('states a loan’s risk in the protocol’s own terms, and calls it past its limit only when it is', () => {
    const risk = { wallet: 0, network: 'base', protocol: 'Aave V3', positionId: null, healthFactor: '2.4666', ltvBps: 3000, liquidationLtvBps: 7400 } as const, ratio = { ...risk, healthFactor: null };
    expect(words(riskText(risk, 'EN')!)).toEqual(['Health factor 2.4666. Liquidation starts below 1.']); expect(riskText(risk, 'PT')![0]!.values).toEqual(['2,4666']);
    expect(words(riskText({ ...ratio, ltvBps: 4550 }, 'EN')!)).toEqual(['Loan to value 45.5%, with liquidation from 74%.']);
    expect(words(riskText({ ...ratio, liquidationLtvBps: null }, 'EN')!)).toEqual(['Loan to value 30%.', 'The limit could not be read.']); expect(riskText({ ...ratio, ltvBps: null }, 'EN')).toBeNull();
    expect([risk, { ...risk, healthFactor: '1.0000' }, { ...risk, healthFactor: '0.9999' }, { ...ratio, ltvBps: 7399 }, { ...ratio, ltvBps: 7400 }, { ...ratio, liquidationLtvBps: null }].map(liquidatable)).toEqual([false, false, true, false, true, false]);
  });
  it('writes signed money in both languages, an exact zero as zero and an unknown as a dash', () => {
    expect(['5662.00', '-12.34', '0.00', null].map(value => moneyText(value, 'EN'))).toEqual(['$5,662.00', '−$12.34', '$0.00', '—']);
    expect(['5662.00', '-12.34', '0.00', null].map(value => moneyText(value, 'PT'))).toEqual(['US$ 5.662,00', '−US$ 12,34', 'US$ 0,00', '—']);
  });
});

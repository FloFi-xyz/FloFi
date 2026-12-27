// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot, partialFixture } from '../test-utils/portfolio-snapshot-fixture';
import { parseVisual, type Visual } from './copilot-visuals';
import { PORTFOLIO_RECALL, portfolioConnectText, portfolioFailedText, portfolioNotHereText, portfolioPart, portfolioReportList, portfolioReportText, portfolioUnreadText, privateReport, recalledText,
  type PortfolioReport } from './portfolio-chat';
import { PORTFOLIO_ASKS, type PortfolioScopeAsk } from './portfolio-intent';
import type { PortfolioSnapshot, SnapshotHolds, SnapshotRowInput } from './portfolio-snapshot';

const reportOf = (snapshot: PortfolioSnapshot = fixtureSnapshot(), more: Partial<PortfolioReport> = {}): PortfolioReport => ({ snapshot, omittedWallets: 0, bitcoin: 'NONE', ...more });
const web = (scope: PortfolioScopeAsk, report = reportOf(), language: 'EN' | 'PT' = 'EN') => portfolioReportText(scope, report, language, 'WEB');
const telegram = (scope: PortfolioScopeAsk, report = reportOf(), language: 'EN' | 'PT' = 'EN') => portfolioReportText(scope, report, language, 'TELEGRAM');
const visuals = (text: string): Visual[] => [...text.matchAll(/```flofi\n([\s\S]*?)\n```/g)].map(match => { const read = parseVisual(match[1]!); expect(read, match[1]).not.toBeNull(); return read!; });
/** The text around the cards. */
const around = (text: string) => text.replace(/```flofi\n[\s\S]*?\n```/g, '');
type Card = Extract<Visual, { type: 'card' }>;
const card = (text: string) => visuals(text).find((visual): visual is Card => visual.type === 'card')!;
const figures = (text: string) => Object.fromEntries((card(text).items ?? []).map(item => [item.label, item.value]));
const partial = () => reportOf(partialFixture());

describe('the total', () => {
  it('is said first, with what is in wallets, in DeFi, owed and left, and the card itself says it is complete', () => {
    const text = web({ ask: 'TOTAL' });
    expect(text.split('\n')[0]).toBe('### You have $7,162.00 and owe $1,500.00: $5,662.00 net');
    expect(card(text).badge).toEqual({ tone: 'complete', text: 'Complete' });
    expect(figures(text)).toEqual({ 'Total value': 7162, 'In your wallets': 2162, 'In DeFi': 5000, Debt: 1500, 'Net worth': 5662 });
    expect(visuals(text).find(visual => visual.type === 'bar')).toMatchObject({ format: 'percent', items: [{ label: 'Base', network: 'base' }, { label: 'Ethereum' }, { label: 'Solana' }] });
  });
  it('a whole answer ends with its figures: no note about itself, on the web or in Telegram, in either language', () => {
    for (const language of ['EN', 'PT'] as const) for (const text of [web({ ask: 'TOTAL' }, reportOf(), language), telegram({ ask: 'TOTAL' }, reportOf(), language)]) {
      expect(text).not.toMatch(/private balance|saldo privado|spam|Read only|Somente leitura|Prices:|Preços:|Oldest figure|Dado mais antigo|Read Dec|Lido em|Everything FloFi|Tudo o que a FloFi/);
      expect(text).not.toMatch(/^[-·] /m);
    }
    expect(card(web({ ask: 'TOTAL' })).note).toBeUndefined();
  });
  it('the bars of a share are parts of one whole, so 71.4% never fills its track', () => {
    expect(visuals(web({ ask: 'TOTAL' })).find(visual => visual.type === 'bar')).toMatchObject({ whole: true });
  });
  it('in Portuguese, the same figures in Portuguese form', () => {
    const text = web({ ask: 'TOTAL' }, reportOf(), 'PT');
    expect(text.split('\n')[0]).toBe('### Você tem US$ 7.162,00 e deve US$ 1.500,00: US$ 5.662,00 líquidos');
    expect(card(text)).toMatchObject({ title: 'Seu portfólio', badge: { tone: 'complete', text: 'Completo' } });
    expect(figures(text)).toEqual({ 'Valor total': 7162, 'Nas suas carteiras': 2162, 'Em DeFi': 5000, 'Dívida': 1500, 'Patrimônio líquido': 5662 });
  });
  it('partial: "at least" in the sentence, "Partial" in the card, no net worth without the debts, and what was not read in words', () => {
    const text = web({ ask: 'TOTAL' }, partial());
    expect(text.split('\n')[0]).toBe('### You have at least $162.00');
    expect(card(text).badge).toEqual({ tone: 'partial', text: 'Partial' });
    expect(figures(text)).toMatchObject({ 'Total value (partial)': 162, 'In DeFi': null, Debt: null, 'Net worth': null });
    // What was not read, in one line of names, and nothing that explains it.
    expect(around(text).split('\n').filter(line => line.startsWith('- '))).toEqual(['- Could not be read now: Ethereum \\(0x2222…2222\\), Aave V3 · Base \\(0x1111…1111\\).', '- Balances without a price: 1. Ask "show what has no price".']);
    expect(card(text).note).toBeUndefined();
    expect(around(text)).not.toMatch(/PORTFOLIO_|_UNAVAILABLE|undefined|null|NaN/);
  });
  it('is not complete when a wallet was left out or the Bitcoin wallet could not be checked, and says which', () => {
    const omitted = web({ ask: 'TOTAL' }, reportOf(undefined, { omittedWallets: 2 })), bitcoin = web({ ask: 'TOTAL' }, reportOf(undefined, { bitcoin: 'NOT_PROVEN' }));
    expect(card(omitted).badge?.tone).toBe('partial');
    expect(omitted).toContain('Wallets of your account not in this answer: 2');
    expect(card(bitcoin).badge?.tone).toBe('partial');
    expect(bitcoin).toContain('Your Bitcoin wallet could not be checked now');
    // A question about Solana is not made partial by a Bitcoin wallet.
    expect(card(web({ ask: 'TOTAL', networks: ['solana'] }, reportOf(undefined, { bitcoin: 'NOT_PROVEN' }))).badge?.tone).toBe('complete');
  });
});

describe('a part of it', () => {
  it('is the snapshot\'s own rows added up again: every network\'s part makes the whole', () => {
    const whole = fixtureSnapshot(), cents = (value: string | null) => Math.round(Number(value) * 100);
    const parts = (['ethereum', 'base', 'arbitrum-one', 'robinhood', 'solana', 'bitcoin'] as const).map(network => portfolioPart(whole, { ask: 'TOTAL', networks: [network] }).snapshot.totals);
    expect(parts.reduce((sum, item) => sum + cents(item.grossUsd), 0)).toBe(cents(whole.totals.grossUsd));
    expect(portfolioPart(whole, { ask: 'TOTAL' }).snapshot).toBe(whole);
  });
  it('one network: its own total, its own debt', () => {
    expect(web({ ask: 'TOTAL', networks: ['base'] }).split('\n')[0]).toBe('### You have $5,112.00 and owe $1,500.00: $3,612.00 net · Base');
    expect(web({ ask: 'TOTAL', networks: ['solana'] }).split('\n')[0]).toBe('### You have $50.00 · Solana');
  });
  it('one asset: amount, value, where it is, its share, and what is owed of it', () => {
    const text = web({ ask: 'BALANCE', assets: ['USDC'] });
    expect(text.split('\n')[0]).toBe('### You have 100 USDC, worth $100.00');
    expect(text).toContain('You also owe 1,500 USDC');
    expect(web({ ask: 'BALANCE', assets: ['STABLECOINS'] }, reportOf(), 'PT').split('\n')[0]).toBe('### Você tem 100 USDC, que valem US$ 100,00');
    expect(web({ ask: 'BALANCE', assets: ['TSLA'] }).split('\n')[0]).toBe('### You have no TSLA');
    expect(web({ ask: 'BALANCE', assets: ['TSLA'] }, partial()).split('\n')[0]).toBe('### No TSLA was found in what could be read');
  });
  it('Bitcoin is also its wrapped forms on other networks, and it says when no Bitcoin wallet is there', () => {
    const text = web({ ask: 'BALANCE', assets: ['BTC'] });
    expect(text.split('\n')[0]).toBe('### You have 0.05 cbBTC, worth $5,000.00');
    expect(text).toContain('No Bitcoin wallet is connected or in your account');
    // BUILD-BITCOIN-WALLET-005 (P07): Telegram reads the Bitcoin wallet linked to the account, under the same grant; without one it says what the web says.
    expect(telegram({ ask: 'BALANCE', assets: ['BTC'] })).toContain('No Bitcoin wallet is connected or in your account');
  });
  it('says what of the native bitcoin waits, can be spent, is reserved or protected, only where it was asked and read', () => {
    const base = fixtureInput(), part = { observedAt: base.observedAt, code: null }, read = (over: object = {}) => reportOf(fixtureSnapshot({
      wallets: [...base.wallets, { namespace: 'bip122', address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', verified: true, origin: 'CONNECTED' }],
      rows: [...base.rows, fixtureRow({ wallet: 3, network: 'bitcoin', symbol: 'BTC', decimals: 8, units: '1000000', usd: '100000', group: 'BTC' })],
      bitcoin: [{ ...part, wallet: 3, confirmedSats: '1000000', pendingSats: '20000', spendableSats: '700000', reservedSats: '100000', protectedSats: '200000', ...over }] }), { bitcoin: 'READ' });
    for (const scope of [{ ask: 'BALANCE', assets: ['BTC'] }, { ask: 'TOTAL', networks: ['bitcoin'] }, { ask: 'AVAILABLE' }] as PortfolioScopeAsk[]) for (const say of [web, telegram]) {
      const text = say(scope, read()), pt = say(scope, read(), 'PT');
      expect(text).toContain('Native bitcoin waiting to confirm: 0.0002 BTC. It is not in these figures yet.'); expect(text).toContain('Native bitcoin you can spend now: 0.007 BTC.');
      expect(text).toContain('Reserved by your transfers in progress: 0.001 BTC.'); expect(text).toMatch(/Protected or in use, .*: 0\.002 BTC\./); expect(pt).toContain('Bitcoin nativo que você pode gastar agora: 0,007 BTC.');
    }
    expect(web({ ask: 'TOTAL' }, read())).not.toContain('Native bitcoin'); expect(web({ ask: 'BALANCE', assets: ['USDC'] }, read())).not.toContain('Native bitcoin');
    // Another network, a protocol or the other wallets are other questions.
    for (const scope of [{ ask: 'BALANCE', assets: ['BTC'], networks: ['base'] }, { ask: 'BALANCE', assets: ['BTC'], wallet: 'OTHERS' }] as PortfolioScopeAsk[]) expect(web(scope, read())).not.toContain('Native bitcoin');
    const missing = { pendingSats: '0', spendableSats: null, reservedSats: null, protectedSats: null, code: 'BITCOIN_SPENDABLE_NOT_READ' };
    expect(web({ ask: 'BALANCE', assets: ['BTC'] }, read(missing))).toContain('could not be read now'); expect(telegram({ ask: 'BALANCE', assets: ['BTC'] }, read(missing))).not.toContain('could not be read now'); expect(web({ ask: 'BALANCE', assets: ['BTC'] }, read({ ...missing, code: 'BITCOIN_WALLET_SIGNING_UNAVAILABLE' }))).not.toContain('could not be read now');
    const unread = web({ ask: 'BALANCE', assets: ['BTC'] }, read(missing)); expect(unread).not.toMatch(/can spend now|Reserved by|Protected|waiting to confirm/);
  });
  it('a token that only borrows a known symbol is never added to it, and is said', () => {
    const base = fixtureInput(), report = reportOf(fixtureSnapshot({ rows: [...base.rows, fixtureRow({ symbol: 'USDC', address: '0x' + 'e'.repeat(40), units: '900000000000', usd: '1', catalog: false, discovery: 'INDEXER' })] }));
    const text = web({ ask: 'BALANCE', assets: ['USDC'] }, report);
    expect(text.split('\n')[0]).toBe('### You have 100 USDC, worth $100.00');
    expect(text).toContain('Tokens that use the same name and that FloFi does not verify: 1. They are not counted here.');
  });
  it('a network none of the person\'s wallets is on is said, never shown as a complete zero', () => {
    const text = web({ ask: 'TOTAL', networks: ['bitcoin'] });
    expect(text).toContain('No wallet for Bitcoin is connected or in your account');
    expect(card(text).badge?.tone).toBe('partial');
  });
});

const first = (text: string) => text.split('\n')[0]!.replaceAll('\\', '');
/** The fixture's person, who also holds two priced tokens outside FloFi's list and a second contract called USDC. */
const PEPE = '0x' + 'd'.repeat(40), USDE = '0x' + 'e'.repeat(40), FAKE = '0x' + '9'.repeat(40);
const unlisted = () => { const base = fixtureInput(); return reportOf(fixtureSnapshot({ rows: [...base.rows, fixtureRow({ symbol: 'PEPE', address: PEPE, units: '5000000000', usd: '1', catalog: false, discovery: 'INDEXER' }),
  fixtureRow({ symbol: 'USDe', address: USDE, units: '3000000000', usd: '1', catalog: false, discovery: 'INDEXER' })] })); };
describe('tokens outside FloFi\'s list', () => {
  it('one the total counts is never denied: it is shown as held and not verified, with its address and value', () => {
    expect(card(web({ ask: 'TOTAL' }, unlisted())).badge?.tone).toBe('complete');
    expect(figures(web({ ask: 'TOTAL' }, unlisted()))['Total value']).toBe(15162);
    for (const say of [web, telegram]) {
      const text = say({ ask: 'BALANCE', assets: ['PEPE'] }, unlisted()).replaceAll('\\', '');
      expect(text).toContain('You have 5,000 PEPE that FloFi does not verify, worth $5,000.00');
      expect(text).toContain('not verified 0xdddd…dddd');
      expect(text).not.toContain('You have no');
    }
    expect(first(web({ ask: 'BALANCE', assets: ['USDE'] }, unlisted(), 'PT'))).toBe('### Você tem 3.000 USDe que a FloFi não verifica, que valem US$ 3.000,00');
  });
  it('a class says how many it left out and what they are worth, and never adds them', () => {
    const text = web({ ask: 'BALANCE', assets: ['STABLECOINS'] }, unlisted()).replaceAll('\\', '');
    expect(first(text)).toBe('### You have 100 USDC, worth $100.00');
    expect(text).toContain('Stablecoins that FloFi does not verify: 1, worth $3,000.00. They are not counted here.');
    expect(text).toContain('USDe (not verified 0xeeee…eeee)');
  });
  it('one that only shares a listed token\'s name stays apart, with its address and its own value', () => {
    const base = fixtureInput(), report = reportOf(fixtureSnapshot({ rows: [...base.rows, fixtureRow({ symbol: 'USDC', address: FAKE, units: '900000000000', usd: '1', catalog: false, discovery: 'INDEXER' })] })), text = web({ ask: 'BALANCE', assets: ['USDC'] }, report).replaceAll('\\', '');
    expect(first(text)).toBe('### You have 100 USDC, worth $100.00');
    expect(text).toContain('| USDC (not verified 0x9999…9999) |');
    expect(text).toContain('$900,000.00');
  });
  it('whatever the question is called, an asset named with it is answered as that asset, and never denied or taken for a verified one', () => {
    for (const ask of ['TOTAL', 'OVERVIEW', 'HOLDINGS', 'NETWORKS', 'ALLOCATION', 'WALLETS', 'AVAILABLE', 'BALANCE'] as const) {
      const held = telegram({ ask, assets: ['PEPE'] }, unlisted()), thin = telegram({ ask, assets: ['THIN'] });
      expect(held, ask).toContain('$5,000.00');
      expect(held, ask).toMatch(/not verified 0xdddd…dddd|does not verify/);
      expect(thin.split('\n')[0], ask).toBe('No THIN is counted in your portfolio');
      for (const text of [held, thin]) expect(text, ask).not.toMatch(/You have no|Nothing was found|No tokens were found/);
    }
    expect(portfolioReportList({ ask: 'HOLDINGS', assets: ['USDC'] }, reportOf())).toEqual([]);
  });
  it('two contracts of one unverified name are never one amount', () => {
    const base = fixtureInput(), twin = (address: string) => fixtureRow({ symbol: 'PEPE', address, units: '5000000', usd: '1', catalog: false, discovery: 'INDEXER' }), report = reportOf(fixtureSnapshot({ rows: [...base.rows, twin(PEPE), twin(FAKE)] }));
    expect(first(web({ ask: 'BALANCE', assets: ['PEPE'] }, report))).toBe('### You have $10.00 in PEPE that FloFi does not verify');
  });
  it('available: its value and never $0.00, with what keeps it from being used; one no total counts is named with the reason', () => {
    expect(first(web({ ask: 'AVAILABLE', assets: ['NOPE'] }))).toBe('### Outside FloFi: 12 NOPE, worth $12.00');
    for (const ask of ['BALANCE', 'AVAILABLE'] as const) {
      const text = web({ ask, assets: ['THIN'] }).replaceAll('\\', '');
      expect(first(text)).toBe('### No THIN is counted in your portfolio');
      expect(text).toContain('Too little market to trust its price');
    }
    expect(first(web({ ask: 'AVAILABLE', assets: ['TSLA'] }))).toBe('### No TSLA is in your wallets');
    expect(web({ ask: 'AVAILABLE', assets: ['CBBTC'] })).toContain('Also in DeFi positions: $5,000.00.'.replace('.00.', '.00\\.').replaceAll('\\', ''));
  });
});

describe('wallets, networks and allocation', () => {
  it('each wallet with its own assets, debt and state; the others alone when asked', () => {
    const text = web({ ask: 'WALLETS' });
    expect(text.split('\n')[0]).toBe('### 3 wallets were read');
    expect(text).toContain('| 1. | 0x1111…1111 · EVM · connected here | $5,112.00 | $1,500.00 | Complete |');
    const others = web({ ask: 'WALLETS', wallet: 'OTHERS' });
    expect(others).toContain('0x2222…2222');
    expect(others).not.toContain('0x1111…1111');
  });
  it('by network and by asset, each wallet\'s line is its part of what was asked, and the lines add up to it', () => {
    const cents = (value: string) => Math.round(Number(value.replace(/[$,]/g, '')) * 100);
    for (const scope of [{ networks: ['base'] }, { networks: ['ethereum'] }, { networks: ['solana'] }, { assets: ['USDC'] }, { assets: ['USDC'], networks: ['base'] }, { assets: ['BTC'] }, { protocols: ['Aave V3'] }, {}] as const) {
      const text = web({ ask: 'WALLETS', ...scope }).replaceAll('\\', ''), value = 'assets' in scope ? 4 : 3;
      const sum = [...text.matchAll(/^\| \d\. \|.*$/gm)].reduce((total, [line]) => total + cents(line!.split('|')[value]!.trim() || '0'), 0);
      expect(sum, JSON.stringify(scope)).toBe(cents(portfolioPart(fixtureSnapshot(), { ask: 'WALLETS', ...scope }).snapshot.totals.grossUsd!));
    }
    const text = web({ ask: 'WALLETS', assets: ['USDC'], networks: ['base'] }).replaceAll('\\', '');
    expect(first(text)).toBe('### USDC in each wallet: $100.00 · Base');
    expect(text).toContain('| 1. | 0x1111…1111 · EVM · connected here | 100 USDC | $100.00 | Complete |');
    expect(text).not.toMatch(/5,112|2,000/);
    // The ETH of the other wallet is on Ethereum: a question about Base has none of it.
    expect(web({ ask: 'WALLETS', networks: ['base'] })).not.toContain('$2,000.00');
  });
  it('a wallet that is not there: how many there are and which, never an empty total', () => {
    const text = web({ ask: 'TOTAL', wallet: 5 }).replaceAll('\\', '');
    expect(text.split('\n')[0]).toBe('There is no wallet 5 in this answer: 3 wallets were read.');
    for (const wallet of ['0x1111…1111', '7xKX…gAsU', '0x2222…2222']) expect(text).toContain(wallet);
    expect(text).not.toMatch(/not known|No total|Something is missing/);
    expect(first(web({ ask: 'TOTAL', wallet: 3 }))).toContain('$2,000.00');
  });
  it('shares are drawn as bars and also said, and never as an amount', () => {
    const text = web({ ask: 'ALLOCATION' }), bars = visuals(text).filter(visual => visual.type === 'bar');
    expect(bars).toHaveLength(2);
    expect(bars.every(bar => bar.type === 'bar' && bar.format === 'percent')).toBe(true);
    expect(web({ ask: 'NETWORKS' })).toContain('| Ethereum | $2,000.00 | 27.9% |');
  });
});

describe('positions, debt, fees and rates', () => {
  it('a debt with its collateral, its rate and its health factor, never rounded up', () => {
    const text = web({ ask: 'DEBT' }), debt = card(text);
    expect(text.split('\n')[0]).toBe('### You owe $1,500.00, with $5,000.00 deposited in the same positions');
    expect(debt).toMatchObject({ title: 'Aave V3 · Base · 0x1111…1111', items: expect.arrayContaining([expect.objectContaining({ label: 'Debt', value: 1500 }), expect.objectContaining({ label: 'Collateral', value: 5000 }),
      expect.objectContaining({ label: 'Health factor', value: 2.46 }), expect.objectContaining({ label: 'Loan to value', value: 30 })]) });
    expect(debt.note).toContain('1,500 USDC, 5.1% APY');
    expect(text).not.toMatch(/\bsafe\b/i);
  });
  it('a loan is the answer whichever side of it the asset is on, and never "no debt" to a person who has one', () => {
    const lead = (scope: Omit<PortfolioScopeAsk, 'ask'>, language: 'EN' | 'PT' = 'EN') => first(web({ ask: 'DEBT', ...scope }, reportOf(), language));
    expect(lead({ assets: ['CBBTC'] })).toBe('### You have 0.05 cbBTC ($5,000.00) deposited in positions that owe $1,500.00');
    expect(lead({ assets: ['BTC'] }, 'PT')).toBe('### Você tem 0,05 cbBTC (US$ 5.000,00) depositados em posições com dívida de US$ 1.500,00');
    expect(lead({ assets: ['USDC'] })).toBe('### You owe $1,500.00 · USDC');
    // An asset that is on neither side: the loans there are, and that it is in none of them.
    expect(lead({ assets: ['ETH'] })).toBe('### You owe $1,500.00, and no ETH is owed or deposited there');
    for (const assets of [['CBBTC'], ['BTC'], ['USDC'], ['ETH']]) for (const say of [web, telegram]) {
      const text = say({ ask: 'DEBT', assets });
      expect(text, assets[0]).not.toContain('no debt');
      expect(text, assets[0]).toContain('Health factor');
      if (text.startsWith('###')) expect(figures(text), assets[0]).toMatchObject({ Debt: 1500, Collateral: 5000, 'Health factor': 2.46 });
    }
    // Two debts in one position: only the one asked for is in the first line.
    const base = fixtureInput(), aave = base.rows.find(row => row.kind === 'DEBT')!.positionId, both = reportOf(fixtureSnapshot({ rows: [...base.rows, fixtureRow({ symbol: 'ETH', decimals: 18, units: '100000000000000000', usd: '4000', group: 'ETH', kind: 'DEBT', protocol: 'Aave V3', positionId: aave, discovery: 'POSITION' })] }));
    expect(first(web({ ask: 'DEBT', assets: ['USDC'] }, both))).toBe('### You owe $1,500.00 · USDC');
    expect(first(web({ ask: 'DEBT' }, both))).toContain('You owe $1,900.00');
    // Deposits with no loan: that nothing is owed, and what is there.
    const saver = reportOf(fixtureSnapshot({ rows: base.rows.filter(row => row.kind !== 'DEBT'), risk: [] })), saved = web({ ask: 'DEBT', assets: ['BTC'] }, saver).replaceAll('\\', '');
    expect(first(saved)).toBe('### You have no debt in the protocols FloFi reads');
    expect(saved).toContain('0.05 cbBTC');
  });
  it('what is available in a protocol is the position there and the debt that holds it, never a wallet balance of zero', () => {
    for (const say of [web, telegram]) {
      const text = say({ ask: 'AVAILABLE', protocols: ['Aave V3'] });
      expect(text).toContain('Your DeFi positions: $5,000.00, and $1,500.00 of debt');
      expect(text).toContain('A debt limits how much of its deposit can be withdrawn.');
      expect(text).not.toMatch(/Available in your wallets|\$0\.00|in no DeFi position/);
    }
    expect(first(web({ ask: 'POSITIONS', protocols: ['Aave V3'], assets: ['USDC'] }))).toBe('### You owe $1,500.00 · USDC · Aave V3');
  });
  it('a debt that could not be read is never "no debt"', () => {
    expect(web({ ask: 'DEBT' }, partial()).split('\n')[0]).toBe('### No debt was found in what could be read');
    expect(web({ ask: 'DEBT', networks: ['solana'] }).split('\n')[0]).toBe('### You have no debt in the protocols FloFi reads · Solana');
  });
  it('positions with the rate or the range each protocol states, and a dash where no one does', () => {
    const base = fixtureInput(), pool = (rangeState?: 'IN_RANGE' | 'ABOVE_RANGE') => fixtureRow({ symbol: 'ETH', units: '1000000000000000000', decimals: 18, usd: '4000', group: 'ETH', kind: 'LIQUIDITY', protocol: 'Uniswap V3', positionId: 'pool-1', discovery: 'POSITION', ...rangeState ? { rangeState } : {} });
    const text = web({ ask: 'POSITIONS' });
    expect(text).toContain('| Base · Aave V3 · Deposit · 0x1111…1111 | 0.05 cbBTC | $5,000.00 | 0.02% APY |');
    expect(web({ ask: 'POSITIONS' }, reportOf(fixtureSnapshot({ rows: [...base.rows, pool('ABOVE_RANGE')] })))).toContain('Out of range \\(above\\)');
    expect(web({ ask: 'POSITIONS' }, reportOf(fixtureSnapshot({ rows: [...base.rows, pool()] })))).toContain('| 1 ETH | $4,000.00 | — |');
  });
  it('the highest rate is an order, never advice, and pools are said not to be in it', () => {
    const text = web({ ask: 'BEST_RATE' });
    expect(text.split('\n')[0]).toContain('Highest rate among your positions now: 0.02% APY');
    expect(text).toContain('This is the order they are in now, not advice.');
    expect(text).not.toMatch(/\b(?:best|safest)\b/i);
    expect(web({ ask: 'BEST_RATE', networks: ['solana'] }).split('\n')[0]).toContain('None of your positions has a rate FloFi can read now');
  });
  it('fees to collect are apart from every total; what is available is in no position', () => {
    expect(web({ ask: 'FEES' })).toContain('They are not part of your total until you collect them.');
    expect(web({ ask: 'FEES' }).split('\n')[0]).toBe('### Fees and rewards to collect: $3.20');
    // $2,162.00 is in the wallets: $42.00 of it is the ether and the SOL left for network fees, and $12.00 a token outside FloFi's list.
    const text = telegram({ ask: 'AVAILABLE' }); expect(text.split('\n')[0]).toBe('Available in your wallets: $2,108.00');
    for (const line of ['Network fees: 0.01 ETH · Ethereum · 0x2222…2222; 0.01 SOL · Solana · 7xKX…gAsU.', 'Outside FloFi: 12 NOPE · Base · 0x1111…1111.', 'Also in DeFi positions: $5,000.00.']) expect(text).toContain(line);
  });
  describe('BUILD-FLOFI-UFA-002: what can be used', () => {
    const base = fixtureInput(), held = (units: string, sent = '0', inTransit: SnapshotHolds['inTransit'] = []): SnapshotHolds[] => [{ wallet: 0, code: null, held: [{ asset: `base:${FIXTURE_USDC}`, units, sent, operations: 1 }], inTransit }, ...base.holds!.slice(1)];
    const ask = (scope: Partial<PortfolioScopeAsk>, change: Parameters<typeof fixtureSnapshot>[0] = {}, language: 'EN' | 'PT' = 'EN') => telegram({ ask: 'AVAILABLE', ...scope }, reportOf(fixtureSnapshot(change)), language), usdc = { assets: ['USDC'], networks: ['base'] } as const;
    it('leaves out what open work holds, says why, and tells money on its way from money that is there', () => {
      const text = ask(usdc, { holds: held('40000000', '0', [{ asset: `base:${FIXTURE_USDC}`, units: '25000000', from: 'base', to: 'solana' }]) });
      expect(text.split('\n')[0]).toBe('Available in your wallets: 60 USDC, worth $60.00 · Base'); expect(text).toContain('Reserved: 40 USDC · Base'); expect(text).toContain('In transit: 25 USDC · Base → Solana.');
    });
    it('a figure that could be lower, higher or both says which, and never stands as the whole', () => {
      expect(ask(usdc, { holds: [] }).split('\n')[0]).toBe('Available in your wallets: up to 100 USDC, worth $100.00 · Base'); expect(ask(usdc, { holds: [] })).toContain('Open operations not checked.');
      const down = base.networks.map(item => item.network === 'ethereum' ? { ...item, status: 'UNAVAILABLE' as const, observedAt: null, code: 'PORTFOLIO_RPC_UNAVAILABLE' } : item), rows = base.rows.filter(row => row.network !== 'ethereum');
      expect(ask({}, { networks: down, rows }).split('\n')[0]).toBe('Available in your wallets: at least $148.00'); expect(ask({}, { networks: down, rows, holds: [] }).split('\n')[0]).toBe('Available, of what was checked: $148.00');
      expect(ask(usdc, { holds: held('40000000', '30000000') })).toContain('An operation is still being confirmed.');
      expect(ask(usdc, { holds: [], wallets: base.wallets.map(wallet => ({ ...wallet, verified: false })) })).toContain('Verify or link this wallet: 0x1111…1111.');
    });
    it('answers whether there is enough from one wallet on one network, in both languages, and never says no to what was not read', () => {
      const other = fixtureRow({ wallet: 2, network: 'ethereum', symbol: 'USDC', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', units: '50000000', usd: '1', group: 'USDC' }), change = { rows: [...base.rows.filter(row => row.kind === 'LIQUID'), other] }, first = (amount: string, more: object = {}, language: 'EN' | 'PT' = 'EN') => ask({ assets: ['USDC'], amount }, { ...change, ...more }, language).split('\n')[0];
      expect([first('80'), first('80', {}, 'PT')]).toEqual(['You can use 80 USDC: 100 USDC free on Base · 0x1111…1111', 'Você pode usar 80 USDC: 100 USDC livres em Base · 0x1111…1111']); expect(ask({ assets: ['USDC'], amount: '80' }, change)).toContain('Estimate, before fees and the simulation.');
      expect(first('120.5')).toBe('You have 120.5 USDC available, but not in one place'); expect(first('151')).toBe('You do not have 151 USDC available');
      expect(first('80', { holds: held('40000000', '40000000') })).toBe('FloFi could not confirm that you have 80 USDC available'); expect(first('80', { holds: held('40000000') })).toBe('You have 80 USDC available, but not in one place'); expect(first('80', { holds: [] })).toBe('FloFi could not confirm that you have 80 USDC available');
      // Nothing of it is there, or none a total counts: the same words as without an amount. A price is not needed to know that there is not enough.
      expect(ask({ assets: ['TSLA'], amount: '1' }, change).split('\n')[0]).toBe('No TSLA is in your wallets'); expect(ask({ assets: ['THIN'], amount: '5' }).split('\n')[0]).toBe('No THIN is counted in your portfolio');
      const unpriced = { rows: [{ ...base.rows[0]!, price: null, unpriced: 'NO_PRICE' as const }] }; expect(ask({ assets: ['USDC'], amount: '120' }, unpriced).split('\n')[0]).toBe('You do not have 120 USDC available'); expect(ask({ assets: ['USDC'] }, { ...unpriced, holds: [] }).split('\n')[0]).toBe('Available in your wallets: up to 100 USDC');
    });
    it('an amount of an asset is never answered with a wrapped form of it while the asset itself is there, and names what it answers with when it is not', () => {
      const weth = fixtureRow({ wallet: 0, network: 'base', symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18, units: '5000000000000000000', usd: '4000', group: 'ETH' }), first = (rows: readonly SnapshotRowInput[], amount: string) => ask({ assets: ['ETH'], amount }, { rows }).split('\n')[0];
      expect(first([...base.rows, weth], '1')).toBe('You do not have 1 ETH available'); expect(ask({ assets: ['ETH'], amount: '1' }, { rows: [...base.rows, weth] })).toContain('5 WETH'); expect(first([...base.rows, weth], '0.2')).toBe('You can use 0.2 ETH: 0.49 ETH free on Ethereum · 0x2222…2222'); expect(first([weth], '1')).toBe('You can use 1 WETH: 5 WETH free on Base');
    });
    it('says a bitcoin wallet that only receives, and a token by the amount it shows, never by the one that moves', () => {
      const bitcoin = { wallets: [...base.wallets, { namespace: 'bip122' as const, address: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', verified: true, origin: 'CONNECTED' as const }], rows: [fixtureRow({ wallet: 3, network: 'bitcoin', symbol: 'BTC', decimals: 8, units: '1000000', usd: '100000', group: 'BTC' })],
        bitcoin: [{ wallet: 3, confirmedSats: '1000000', pendingSats: '0', spendableSats: null, reservedSats: null, protectedSats: null, observedAt: base.observedAt, code: 'BITCOIN_WALLET_SIGNING_UNAVAILABLE' }] };
      expect(ask({}, bitcoin)).toContain('Outside FloFi: 0.01 BTC · Bitcoin'); const odd = (displayUnits: string | null) => ask({}, { rows: [...base.rows, fixtureRow({ symbol: 'SHARE', address: '0x' + '7'.repeat(40), units: '777000000', displayUnits, usd: '1', catalog: false, discovery: 'INDEXER' })] });
      expect(odd('5000000')).toContain('5 SHARE'); expect(odd(null)).toMatch(/Outside FloFi: .*SHARE · Base/); for (const text of [odd('5000000'), odd(null)]) expect(text).not.toContain('777');
    });
    it('every title of the answer is known as a report, so a model is never told it from a stored message', () => {
      const down = { networks: base.networks.map(item => item.network === 'ethereum' ? { ...item, status: 'UNAVAILABLE' as const, observedAt: null, code: 'PORTFOLIO_RPC_UNAVAILABLE' } : item), rows: base.rows.filter(row => row.network !== 'ethereum') };
      for (const language of ['EN', 'PT'] as const) for (const text of [ask({}, {}, language), ask({}, down, language), ask({}, { holds: [] }, language), ask({}, { ...down, holds: [] }, language), ask({ assets: ['NOPE'] }, {}, language), ...['1', '99999'].flatMap(amount => [ask({ assets: ['USDC'], amount }, {}, language), ask({ assets: ['USDC'], amount }, { holds: [] }, language)])]) expect(privateReport(text), text.split('\n')[0]).toBe(true);
    });
    it('no total of one name adds up two contracts, and the figures the model may know of stay none', () => {
      const twin = fixtureRow({ symbol: 'USDC', address: '0x' + 'e'.repeat(40), units: '7000000', usd: '1' }), text = ask({ assets: ['USDC'] }, { rows: [base.rows[0]!, twin] }); expect(text.split('\n')[0]).toBe('Available in your wallets: $107.00 · USDC'); expect(privateReport(text)).toBe(true);
    });
  });
  it('a figure that something is missing from says so beside it, for every question that has one', () => {
    const base = fixtureInput(), unread = (network: string | null, protocols: readonly string[]) => reportOf(fixtureSnapshot({
      networks: base.networks.map(item => item.network === network ? { ...item, status: 'UNAVAILABLE' as const, discovery: 'UNAVAILABLE' as const, observedAt: null, code: 'PORTFOLIO_RPC_UNAVAILABLE' } : item),
      protocols: base.protocols.map(item => protocols.includes(item.protocol) ? { ...item, status: 'UNAVAILABLE' as const, observedAt: null, gap: 'MISSING' as const } : item) }));
    const ethereum = unread('ethereum', []), solana = unread(null, ['Kamino Lend', 'Orca Whirlpools']);
    for (const [scope, report, expected, portuguese] of [
      [{ ask: 'BALANCE', assets: ['USDC'] }, ethereum, 'You have at least 100 USDC, worth $100.00', 'Você tem pelo menos 100 USDC, que valem US$ 100,00'], [{ ask: 'BALANCE', assets: ['STABLECOINS'] }, ethereum, 'You have at least 100 USDC, worth $100.00', 'Você tem pelo menos 100 USDC, que valem US$ 100,00'],
      [{ ask: 'WALLETS', assets: ['USDC'] }, ethereum, 'USDC in each wallet: at least $100.00', 'USDC em cada carteira: pelo menos US$ 100,00'], [{ ask: 'TOTAL' }, ethereum, 'You have at least $7,162.00', 'Você tem pelo menos US$ 7.162,00'], [{ ask: 'AVAILABLE' }, ethereum, 'Available in your wallets: at least', 'Disponível nas suas carteiras: pelo menos'],
      [{ ask: 'POSITIONS' }, solana, 'Your DeFi positions: at least $5,000.00, and at least $1,500.00 of debt', 'Suas posições DeFi: pelo menos US$ 5.000,00, e pelo menos US$ 1.500,00 de dívida'], [{ ask: 'DEBT' }, solana, 'You owe at least $1,500.00', 'Você deve pelo menos US$ 1.500,00'],
      [{ ask: 'DEBT', assets: ['BTC'] }, solana, 'positions that owe at least $1,500.00', 'com dívida de pelo menos US$ 1.500,00'], [{ ask: 'FEES' }, solana, 'Fees and rewards to collect: at least $3.20', 'Taxas e recompensas a coletar: pelo menos US$ 3,20'],
      [{ ask: 'BEST_RATE' }, solana, 'Highest rate among the positions that could be read: 0.02% APY', 'Maior taxa entre as posições que puderam ser lidas'], [{ ask: 'TOTAL' }, solana, 'and owe at least $1,500.00', 'e deve pelo menos US$ 1.500,00'],
    ] as const) for (const say of [web, telegram]) {
      expect(first(say(scope, report)), `${scope.ask}`).toContain(expected);
      expect(first(say(scope, report, 'PT')), `${scope.ask} PT`).toContain(portuguese);
      // Read whole, the same question says none of it.
      expect(first(say(scope)), `${scope.ask} whole`).not.toMatch(/at least|could be read/);
    }
    expect(first(web({ ask: 'FEES', networks: ['base'] }, unread(null, ['Aave V3'])))).toBe('### No fees or rewards were found in what could be read · Base');
    // A deposit whose rate was not read may be the highest.
    const norate = reportOf(fixtureSnapshot({ rows: [...base.rows, fixtureRow({ symbol: 'ETH', decimals: 18, units: '1000000000000000000', usd: '4000', group: 'ETH', kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'other', discovery: 'POSITION' })] }));
    expect(first(web({ ask: 'BEST_RATE' }, norate))).toContain('among the positions that could be read');
  });
  it('what no report does is said above it, and the answer is the whole', () => {
    for (const [unserved, english, portuguese] of [['EXCLUDED', 'FloFi cannot leave a part out of a total', 'A FloFi não consegue deixar uma parte fora'], ['CONVERTED', 'FloFi shows values in US dollars only.', 'A FloFi mostra valores somente em dólares dos EUA.'], ['PAST', 'This is what you have now', 'Isto é o que você tem agora']] as const) {
      expect(web({ ask: 'TOTAL', unserved }).startsWith(english), unserved).toBe(true);
      expect(telegram({ ask: 'TOTAL', unserved }, reportOf(), 'PT').startsWith(portuguese), unserved).toBe(true);
      expect(web({ ask: 'TOTAL', unserved })).toContain('You have $7,162.00');
    }
  });
  it('what has no price says why, one line each, and that it is in no total', () => {
    const text = web({ ask: 'UNPRICED' }, partial());
    expect(text.split('\n')[0]).toBe('### Without a price');
    expect(text).toContain('WEIRD');
    expect(text).toContain('None of these is in your total.');
  });
});

describe('long lists and names from contracts', () => {
  const many = () => { const base = fixtureInput(); return reportOf(fixtureSnapshot({ rows: [...base.rows, ...Array.from({ length: 30 }, (_, index) => fixtureRow({ symbol: `TK${index}`, address: `0x${(index + 256).toString(16).padStart(40, '0')}`, units: '1000000', usd: '1' }))] })); };
  it('a long list is cut, with how many more there are and what they are worth', () => {
    const text = web({ ask: 'HOLDINGS' }, many());
    expect(text).toContain('…and 19 more, worth $19.00 together.');
    expect(text.match(/^\| \d+\. \|/gm)).toHaveLength(15);
    expect(portfolioReportList({ ask: 'HOLDINGS' }, many())).toHaveLength(15);
    expect(text.length).toBeLessThan(6_000);
  });
  it('positions are cut between two of them, and what is owed is never added to what is held', () => {
    const wallets = fixtureInput().wallets, loan = (index: number) => [fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units: '1000000000', usd: '1', group: 'USDC', kind: 'SUPPLIED' as const, protocol: 'Aave V3', positionId: `p${index}`, discovery: 'POSITION' as const }),
      fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units: '500000000', usd: '1', group: 'USDC', kind: 'DEBT' as const, protocol: 'Aave V3', positionId: `p${index}`, discovery: 'POSITION' as const })];
    const five = reportOf(fixtureSnapshot({ wallets, rows: [0, 1, 2, 3, 4].flatMap(loan), risk: [] })), ten = reportOf(fixtureSnapshot({ wallets, rows: Array.from({ length: 10 }, (_, index) => loan(index)).flat(), risk: [] }));
    expect(web({ ask: 'OVERVIEW' }, five).replaceAll('\\', '')).toContain('…and 1 more position, worth $1,000.00, with $500.00 owed on it.');
    // Liquidity that was locked for good is not something the person has, so it is not in what the rest is worth.
    const locked = fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units: '1000000', usd: '1', group: 'USDC', kind: 'LIQUIDITY' as const, protocol: 'Raydium CLMM', positionId: 'z', discovery: 'POSITION' as const, locked: true });
    expect(web({ ask: 'OVERVIEW' }, reportOf(fixtureSnapshot({ wallets, rows: [...[0, 1, 2, 3, 4].flatMap(loan), locked], risk: [] }))).replaceAll('\\', '')).toMatch(/…and 2 more positions, worth \$1,000\.00 together, with \$500\.00 owed on them\.\n- Liquidity that is locked for good is in no total\./);
    // Said where it is listed too: the title does not have it.
    const alone = web({ ask: 'POSITIONS' }, reportOf(fixtureSnapshot({ wallets, rows: [locked], risk: [] }))).replaceAll('\\', ''); expect(alone).toContain('Your DeFi positions: $0.00'); expect(alone).toContain('- Liquidity that is locked for good is in no total.');
    // An asset held only there is not "you have none", and beside a balance it is said to be apart.
    const meme = { ...locked, asset: { ...locked.asset, symbol: 'MEME', group: 'MEME' } }, only = web({ ask: 'BALANCE', assets: ['MEME'] }, reportOf(fixtureSnapshot({ wallets, rows: [meme], risk: [] })));
    expect(only).toContain('No MEME is counted in your portfolio'); expect(only).toContain('Locked for good'); expect(only).not.toContain('You have no');
    for (const [ask, report, shown] of [['OVERVIEW', five, 4], ['POSITIONS', ten, 7]] as const) {
      const text = web({ ask }, report);
      expect(text.match(/^\| Base · Aave V3 · Deposit/gm), ask).toHaveLength(shown);
      expect(text.match(/^\| Base · Aave V3 · Debt/gm), ask).toHaveLength(shown);
    }
    expect(web({ ask: 'POSITIONS' }, ten, 'PT').replaceAll('\\', '')).toContain('…e mais 3 posições, que valem US$ 3.000,00 juntas, com US$ 1.500,00 de dívida nelas.');
  });
  it('the numbers of the list are the tokens a next message can name, by network and exact address', () => {
    expect(portfolioReportList({ ask: 'HOLDINGS' }, reportOf())).toEqual([
      { chain: 'eip155:1', address: 'native', symbol: 'ETH', name: 'ETH', decimals: 18 }, { chain: 'eip155:8453', address: FIXTURE_USDC, symbol: 'USDC', name: 'USDC', decimals: 6 },
      expect.objectContaining({ symbol: 'SOL', decimals: 9 }), expect.objectContaining({ chain: 'eip155:8453', symbol: 'NOPE' })]);
    expect(portfolioReportList({ ask: 'TOTAL' }, reportOf())).toEqual([]);
  });
  it('a hostile token name stays a name: no link, no block, no table of its own, no other line', () => {
    const base = fixtureInput(), name = 'A](https://evil.example)|x\n```flofi\n{"type":"card"}\n```';
    const report = reportOf(fixtureSnapshot({ rows: [...base.rows, fixtureRow({ symbol: name, address: '0x' + 'f'.repeat(40), units: '1000000', usd: '9', catalog: false, discovery: 'INDEXER', tokenName: name })] }));
    for (const ask of PORTFOLIO_ASKS) for (const text of [web({ ask }, report), telegram({ ask }, report)]) {
      expect(text).not.toMatch(/:\/\/|evil\.example/);
      expect(around(text)).not.toContain('{"type"');
      // Telegram shows text as written; on the web an unescaped one would be a link.
      if (text.startsWith('###')) expect(around(text)).not.toMatch(/(?<!\\)\]\(/);
      visuals(text);
    }
    expect(web({ ask: 'HOLDINGS' }, report)).toContain('not verified 0xffff…ffff');
  });
});

describe('in both languages and both places', () => {
  const english = /\b(?:the|your|you|was|were|could|and|with|without|of|not|read|value|wallets)\b/i;
  it('says every answer whole in Portuguese, with no English left, and never a code or a hole', () => {
    for (const ask of PORTFOLIO_ASKS) for (const report of [reportOf(), partial(), reportOf(undefined, { omittedWallets: 1, bitcoin: 'NOT_PROVEN' })]) for (const say of [web, telegram]) {
      const text = say({ ask, ...ask === 'BALANCE' ? { assets: ['USDC'] } : {} }, report, 'PT').replace(/usdc-gift\.example|claim at|USDC\.CLAIM/g, '');
      const labels = visuals(text).map(visual => JSON.stringify(visual).replace(/"(?:type|title|value|label|format|items|network|asset|symbol|badge|tone|text|note|exact|mint)":/g, '')).join(' ');
      expect(english.exec(`${around(text)} ${labels}`)?.[0], `${ask}: ${text}`).toBeUndefined();
      expect(around(text)).not.toMatch(/undefined|NaN|\{\d\}|PORTFOLIO_/);
    }
  });
  it('Telegram gets the same figures as the web, in plain lines: no Markdown, no block', () => {
    for (const ask of PORTFOLIO_ASKS) {
      const plain = telegram({ ask });
      expect(plain).not.toMatch(/```|^#|\*\*|^\|/m);
      const amounts = (text: string) => new Set(text.replaceAll('\\', '').match(/\$[\d,]+\.\d\d/g) ?? []);
      for (const value of amounts(around(web({ ask })))) expect(amounts(plain), `${ask} ${value}`).toContain(value);
    }
    expect(telegram({ ask: 'TOTAL' })).toContain('Total value: $7,162.00');
    expect(telegram({ ask: 'TOTAL' }, partial())).toContain('Total value (partial): $162.00');
  });
});

describe('what a model may read of it', () => {
  it('recognises every report FloFi writes, so one stored without its note is still never repeated', () => {
    for (const ask of PORTFOLIO_ASKS) for (const report of [reportOf(), partial()]) for (const language of ['EN', 'PT'] as const) {
      expect(privateReport(web({ ask }, report, language)), `${ask} ${language}`).toBe(true);
      expect(privateReport(telegram({ ask }, report, language))).toBe(true);
    }
  });
  it('uses the note when there is one, a note of its own for an old report, and any other text as before', () => {
    expect(recalledText({ text: web({ ask: 'TOTAL' }), recall: PORTFOLIO_RECALL.SHOWN })).toBe(PORTFOLIO_RECALL.SHOWN);
    expect(recalledText({ text: web({ ask: 'TOTAL' }) })).toBe(PORTFOLIO_RECALL.SHOWN);
    expect(recalledText({ text: 'Slippage is the gap between the quoted and the executed price.' })).toBe('Slippage is the gap between the quoted and the executed price.');
    expect(Object.values(PORTFOLIO_RECALL).join(' ')).not.toMatch(/\d|\$/);
  });
  it('does not take a public answer for a report', () => {
    for (const text of ['You have two options: Aave or Kamino.', 'You have 2 options here.', 'You have no saved contacts.', 'Você tem duas opções: Aave ou Kamino.', 'You owe nothing for this: FloFi is free to try.', 'SOL trades at $200.00.\n\nPrices: CoinGecko onchain reference, now; not executable quotes.', 'A portfolio is everything you hold.', 'Connect a wallet to see your portfolio.', 'Swap 10 USDC to ETH on Base.'])
      expect(privateReport(text), text).toBe(false);
  });
});

describe('when there is no report', () => {
  it('names what the question needs, never one network for a question about all', () => {
    expect(portfolioConnectText({ ask: 'TOTAL' }, 'EN')).toMatch(/^Connect a wallet, or sign in/);
    expect(portfolioConnectText({ ask: 'TOTAL' }, 'EN')).not.toContain('Solana');
    expect(portfolioConnectText({ ask: 'TOTAL', networks: ['solana'] }, 'EN')).toContain('Solana');
    expect(portfolioConnectText({ ask: 'TOTAL', networks: ['base'] }, 'PT')).toContain('Base');
    expect(portfolioConnectText({ ask: 'TOTAL', networks: ['bitcoin'] }, 'EN')).toContain('Bitcoin');
    expect(portfolioConnectText({ ask: 'POSITIONS', protocols: ['Kamino Lend'] }, 'EN')).toContain('Solana');
  });
  it('a failed read shows no figure and no code, in either language', () => {
    for (const code of ['PORTFOLIO_BUSY', 'PORTFOLIO_READ_TIMEOUT', 'PORTFOLIO_RPC_UNAVAILABLE', 'ANYTHING']) for (const language of ['EN', 'PT'] as const) expect(portfolioFailedText(code, language)).not.toMatch(/_|\d/);
    expect(portfolioUnreadText({ kind: 'NETWORK', name: 'Polygon' }, 'EN')).toContain('does not read balances on Polygon');
    expect(portfolioUnreadText({ kind: 'PROTOCOL', name: 'Morpho' }, 'PT')).toContain('Morpho');
    expect(portfolioNotHereText('PT')).not.toBe(portfolioNotHereText('EN'));
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (B04, B06): what FloFi writes about yield markets, over the real service on closed readers. Every rate, size and time is invented.
import { describe, expect, it } from 'vitest';
import { FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';
import { YIELD_NOW, yieldFixture, type YieldFixture } from '../test-utils/yield-chat-fixture';
import { rawYieldPoint, rawYieldRow, YIELD_ROWS as ROWS, YIELD_TOKENS } from '../test-utils/yield-provider-fixture';
import { portfolioReportText, type PortfolioReport } from './portfolio-chat';
import type { SnapshotRowInput } from './portfolio-snapshot';
import { answerYieldRead, marketsRead, type YieldScope } from './yield-chat';
import { joinedCards, yieldComparisonText, yieldHistoryText, yieldHoldingsText, yieldListText, yieldMarketText, type YieldPlace } from './yield-chat-text';
import { aaveYieldId } from './yield-market';
import { ratePercent } from './yield-text';
import type { YieldLanguage } from './yield-text';

const USDC = aaveYieldId('base', YIELD_TOKENS.baseUsdc), USDC_BASE: YieldScope = { assets: ['USDC'], networks: ['base'] };
const list = async (scope: YieldScope, options: YieldFixture = {}, language: YieldLanguage = 'EN', place: YieldPlace = 'WEB') => yieldListText(scope, await answerYieldRead(yieldFixture(options), marketsRead(scope, 20)), language, place).text;
const history = async (options: YieldFixture, language: YieldLanguage = 'EN', id = USDC) => yieldHistoryText(id, 30, false, await answerYieldRead(yieldFixture(options), { kind: 'HISTORY', id, days: 30 }), language, 'WEB').text;
const report = (rows?: readonly SnapshotRowInput[]): PortfolioReport => ({ snapshot: rows ? fixtureSnapshot({ rows, risk: [] }) : fixtureSnapshot(), omittedWallets: 0, bitcoin: 'NONE' });
const holdings = async (rows?: readonly SnapshotRowInput[], scope: YieldScope = {}, options: YieldFixture = {}) => yieldHoldingsText(scope, report(rows), await answerYieldRead(yieldFixture(options), { kind: 'HOLDINGS' }), 'EN', 'WEB').text;
const blocks = (text: string) => [...text.matchAll(/```flofi\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1]!) as { type: string; points?: { label: string; value: number; day: number }[]; rows?: { label: string; values: (number | null)[] }[] });

describe('a list of markets', () => {
  it('gives each its asset, protocol, network, kind, rate and what it is made of, size and what it measures, and what FloFi can do', async () => {
    const text = await list(USDC_BASE); for (const part of ['**USDC · Aave V3 · Base**: **4.12% APY**', '   - $12.5M supplied\n', 'Higher is not safer', 'Read on chain · Dec 20, 2026, 12:00 PM UTC', '"label":"Supply USDC to Aave on Base"']) expect(text).toContain(part);
    // Figures and short labels: a market FloFi can act on carries no note beside its button.
    expect(text).not.toMatch(/Research only|Closed now|Lending ·|recommendation/);
    const solana = await list({ assets: ['USDC'], networks: ['solana'] }); expect(solana).toContain('base 3.04% \\+ rewards 2.08%'); expect(solana).not.toContain('rewards that can end');
  });
  it('BUILD-FLOFI-PRODUCT-FIX-010 (P06): what FloFi can prepare comes first, what is only to research after it, each under its own words and in the same order of rate; the numbers go on', async () => {
    const answer = await answerYieldRead(yieldFixture({ provider: true }), marketsRead({ assets: ['USDC'] }, 20)), written = yieldListText({ assets: ['USDC'] }, answer, 'PT', 'WEB'), { text, ids } = written;
    const kinds = ids.map(id => answer.markets.markets.find(market => market.id === id)!.execution.kind), first = kinds.indexOf('RESEARCH_ONLY'); expect(first).toBeGreaterThan(0); expect(kinds.slice(first)).not.toContain('EXECUTABLE');
    const rates = (kind: string) => ids.map(id => answer.markets.markets.find(market => market.id === id)!).filter(market => market.execution.kind === kind).map(market => market.id); const found = (kind: string) => answer.markets.markets.filter(market => market.execution.kind === kind && ids.includes(market.id)).map(market => market.id);
    for (const kind of ['EXECUTABLE', 'RESEARCH_ONLY']) expect(rates(kind)).toEqual(found(kind));
    expect(text.indexOf('A FloFi prepara o depósito:')).toBeLessThan(text.indexOf('1. **')); expect(text.indexOf('Só para pesquisa:')).toBeGreaterThan(text.indexOf(`${first}. **`)); expect(text.indexOf('Só para pesquisa:')).toBeLessThan(text.indexOf(`${first + 1}. **`));
    // With one kind only there is nothing to tell apart.
    expect(await list(USDC_BASE, {}, 'PT')).not.toMatch(/A FloFi prepara o depósito:|Só para pesquisa:\n/);
  });
  it('BUILD-FLOFI-PRODUCT-FIX-010 (P06): the button of a pool is in the language of the conversation, like every other one', async () => {
    const pools = (language: YieldLanguage) => list({ networks: ['base'], categories: ['LIQUIDITY'] }, { provider: true, rows: [ROWS.uniswapBase] }, language);
    expect(await pools('EN')).toMatch(/"label":"Add liquidity \S+ and \S+ on Base fee 0\.05%"/); const pt = await pools('PT'); expect(pt).toMatch(/"label":"Adicionar liquidez \S+ e \S+ na rede Base, taxa 0,05%"/); expect(pt).not.toContain('Add liquidity');
  });
  it('says what the order is and never which is best or safest, in either language', async () => {
    for (const options of [{}, { provider: true }] as const) for (const language of ['EN', 'PT'] as const) { const text = await list({ assets: ['USDC'] }, options, language); expect(text).toContain(language === 'EN' ? 'Highest APY first. Higher is not safer.' : 'Do maior APY para o menor. APY alto não é sinônimo de segurança.');
      expect(text.replace('Higher is not safer.', '')).not.toMatch(/\b(?:best|safest|safer?|melhor|mais segur[oa]|segur[oa])\b/i); expect(text).not.toMatch(/—|–/); }
  });
  it('names DefiLlama nowhere while it is off, and credits it, with its time, while it is on', async () => {
    const off = await list({ assets: ['USDC'] }), on = await list({ assets: ['USDC'] }, { provider: true }); expect(off).not.toMatch(/llama/i); expect(on).toContain('Source: DefiLlama · Dec 20, 2026, 12:00 PM UTC');
    expect(await list({ assets: ['USDC'] }, { provider: true }, 'PT')).toContain('Fonte: DefiLlama');
  });
  it('research only says why, and a closed market says it cannot take a deposit now', async () => {
    const on = await list({ assets: ['USDC'], networks: ['base'], protocols: ['Morpho'] }, { provider: true, rows: [rawYieldRow(15, { chain: 'Base', project: 'morpho-blue', underlyingTokens: [YIELD_TOKENS.baseUsdc] })] }); expect(on).toMatch(/Research only: .+/); expect(on).not.toContain('"kind":"workflow"');
    const closed = await list(USDC_BASE, { closed: ['base:USDC'] }); expect(closed).toMatch(/supply cap|full|limit/i); expect(closed).not.toContain('"kind":"workflow"');
  });
  it('a rate nobody stated is said to be missing, never 0', async () => {
    const text = await list(USDC_BASE, { provider: true, rows: [rawYieldRow(41, { chain: 'Base', project: 'example-vault', underlyingTokens: [YIELD_TOKENS.baseUsdc], apy: null, apyBase: null, apyMean30d: null })] }); expect(text).toMatch(/2\. \*\*USDC · Example Vault · Base\*\*: \*\*rate not known\*\*/); expect(text).not.toMatch(/\b0% APY/);
  });
  it('a token nobody verified is not the asset its symbol names', async () => {
    const fake = rawYieldRow(42, { chain: 'Base', project: 'example-vault', symbol: 'USDC', underlyingTokens: ['0x' + '9'.repeat(40)], apy: 99 }), text = await list(USDC_BASE, { provider: true, rows: [fake] }); expect(text).toContain('4.12% APY'); expect(text).not.toContain('99%');
  });
  it('says in words which lending market did not answer, that the list is partial, and a provider that is down', async () => {
    const partial = await list({ assets: ['USDC'] }, { down: ['base'] }); expect(partial).toMatch(/Could not be read now: Aave V3 · Base\./); expect(partial).not.toMatch(/UNAVAILABLE/); expect(partial).toContain('Arbitrum One');
    const down = await list({ assets: ['USDC'] }, { provider: 'down' }); expect(down).toContain('4.12% APY'); expect(down).toContain('Could not be read now: DefiLlama.');
  });
  it('an older answer of the provider is said to be old, with the time it was received, in both languages', async () => {
    const answer = await answerYieldRead(yieldFixture({ provider: true }), marketsRead({ assets: ['USDC'] }, 20)), at = '2026-12-20T09:00:00.000Z', old = { ...answer, markets: { ...answer.markets, markets: answer.markets.markets.map(market => market.source === 'DEFILLAMA' ? { ...market, retrievedAt: at } : market), sources: answer.markets.sources.map(source => source.source === 'DEFILLAMA' ? { ...source, status: 'STALE' as const, retrievedAt: at } : source) } };
    const fresh = yieldListText({ assets: ['USDC'] }, answer, 'EN', 'WEB').text, stale = yieldListText({ assets: ['USDC'] }, old, 'EN', 'WEB').text; expect(fresh).not.toContain('not refreshed'); expect(stale).toContain('9:00 AM UTC · not refreshed'); expect(yieldListText({ assets: ['USDC'] }, old, 'PT', 'TELEGRAM').text).toContain('09:00 UTC');
  });
  it('two pools of one symbol are told apart by their fee', async () => { const text = await list({ networks: ['base'], categories: ['LIQUIDITY'] }, { provider: true, rows: [ROWS.uniswapBase, ROWS.uniswapOddFee] }); expect(text).toContain('\\(0.05%\\)'); expect(text).toContain('\\(0.03%\\)'); });
  it('nothing found is said, with no figure', async () => { const text = await list({ assets: ['ZORP'] }); expect(text).toContain('ZORP'); expect(text).not.toMatch(/\d%/); });
  it('Telegram has the same figures as plain lines, inside one message', async () => {
    const web = await list({ assets: ['USDC'] }), chat = await list({ assets: ['USDC'] }, {}, 'EN', 'TELEGRAM'), rates = (text: string) => text.match(/\d+(?:\.\d+)?% APY/g); expect(chat).not.toMatch(/```|\*\*|^#|\\/m); expect(rates(chat)).toEqual(rates(web)); expect((await list({}, { provider: true }, 'PT', 'TELEGRAM')).length).toBeLessThanOrEqual(4_096);
  });
});

describe('one market, and several', () => {
  it('shows the external reading apart from FloFi\'s own, never averaged into it', async () => {
    const answer = await answerYieldRead(yieldFixture({ provider: true }), { kind: 'IDS', ids: [USDC] }), { text } = yieldMarketText(answer.markets.markets[0]!, answer, 'EN', 'WEB'); expect(text).toContain('"value":4.1234'); expect(text).toContain('DefiLlama: 3.91% APY');
  });
  it('a figure one of them does not state is empty in the comparison, not 0, and one that could not be read is named', async () => {
    const answer = await answerYieldRead(yieldFixture({ provider: true }), { kind: 'IDS', ids: [USDC, 'aave-v3:arbitrum-one:' + YIELD_TOKENS.arbitrumUsdc.toLowerCase()] }), { text } = yieldComparisonText(answer, 'EN', 'WEB', { asked: 2 }); expect(blocks(text)[0]!.rows!.find(row => row.label === '30-day mean')!.values).toEqual([3.6, null]);
    const part = await answerYieldRead(yieldFixture({ aave: { 'base:USDC': null } }), { kind: 'IDS', ids: [USDC, 'solana-lending:kamino-main-usdc'] }), less = yieldComparisonText(part, 'EN', 'WEB', { asked: 2 }).text; expect(less).toContain('Read in part: Aave V3 · Base.'); expect(less).toContain('4.7% APY');
  });
});

describe('history', () => {
  it('is a line on real days with its gap open, its source and time', async () => {
    const text = await history({ provider: true }), line = blocks(text).find(block => block.type === 'line')!, days = line.points!.map(point => point.day); expect(line.points).toHaveLength(27); expect(days[0]).toBe(0); expect(days.at(-1)).toBe(29); expect(days).not.toContain(11);
    expect(text).toContain('Some days have no reading.'); expect(text).toContain('Source: DefiLlama · Dec 20, 2026, 12:00 PM UTC');
  });
  it('a day without a rate is a gap, never a zero', async () => {
    const chart = [0, 1, 2, 3].map(day => rawYieldPoint(new Date(YIELD_NOW - (3 - day) * 86_400_000).toISOString(), day === 1 ? null : 4)); const text = await history({ provider: true, chart }), line = blocks(text).find(block => block.type === 'line')!; expect(line.points!.map(point => [point.day, point.value])).toEqual([[0, 4], [2, 4], [3, 4]]); expect(text).toContain('Lowest 4%');
  });
  it('with no source enabled says so plainly and names none', async () => { for (const [language, words] of [['EN', 'Rate history is not available.'], ['PT', 'O histórico de taxas não está disponível.']] as const) { const text = await history({}, language); expect(text).toContain(words); expect(text).not.toMatch(/llama/i); expect(blocks(text).some(block => block.type === 'line')).toBe(false); } });
});

describe('what a person holds beside the markets', () => {
  const idle = (units: string) => fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units, usd: '1', group: 'USDC' });
  it('gives the difference in points and gross dollars a year, with the bridge and the costs it does not know', async () => {
    const text = await holdings([idle('100000000')]); expect(text).toContain('about \\+$4.12 a year'); expect(text).toMatch(/\*\*Kamino Lend · Solana\*\*.*\n.*needs a bridge/); expect(text).not.toMatch(/\*\*Aave V3 · Base\*\*.*\n.*bridge/); expect(text).toContain('Yearly figures are estimates at today\'s rates, before costs.');
  });
  it('says an incomplete portfolio is incomplete', async () => { const base = fixtureInput(), text = yieldHoldingsText({}, { snapshot: fixtureSnapshot({ networks: base.networks.map(item => item.network === 'ethereum' ? { ...item, status: 'UNAVAILABLE', discovery: 'UNAVAILABLE', observedAt: null, code: 'PORTFOLIO_RPC_UNAVAILABLE' } : item) }), omittedWallets: 0, bitcoin: 'NONE' }, await answerYieldRead(yieldFixture(), { kind: 'HOLDINGS' }), 'EN', 'WEB').text; expect(text).toContain('Partial'); expect(text).toMatch(/at least \$/i); expect(text).not.toContain('PORTFOLIO_RPC'); });
  it('states for a deposit the rate the portfolio report states for it: rewards paid into it are part of both', async () => {
    const earn = fixtureRow({ wallet: 1, network: 'solana', symbol: 'USDC', address: YIELD_TOKENS.solanaUsdc, units: '1000000000', usd: '1', group: 'USDC', kind: 'SUPPLIED', protocol: 'Jupiter Lend', positionId: 'jupiter-lend-earn-usdc', discovery: 'POSITION', apyPercent: '3.04', apyRewardedPercent: '5.12' });
    const aave = fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units: '1000000000', usd: '1', group: 'USDC', kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', discovery: 'POSITION', apyPercent: '4.1234' });
    const compared = await holdings([earn, aave]), best = portfolioReportText({ ask: 'BEST_RATE' }, report([earn, aave]), 'EN', 'WEB'); expect(compared).toMatch(/Jupiter Lend at 5\.12% APY/); expect(compared).toMatch(/Aave V3 at 4\.12% APY/); for (const rate of ['5.12% APY', '4.12% APY']) expect(best).toContain(rate); expect(best).not.toContain('3.04%');
  });
});

describe('what a person holds, when part of the markets could not be read', () => {
  const deposit = fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units: '1000000000', usd: '1', group: 'USDC', kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', discovery: 'POSITION', apyPercent: '4.1234' });
  const badge = (text: string) => (blocks(text).find(block => block.type === 'card') as unknown as { badge?: { tone: string; text: string } }).badge;
  it('the badge and the title say so, not a note: a market that pays more may be among the unread ones', async () => {
    const down = { aave: { 'ethereum:USDC': 9 }, down: ['ethereum'], solanaDown: ['kamino-lend', 'jupiter-lend'] }, text = await holdings([deposit], {}, down);
    expect(badge(text)).toEqual({ tone: 'partial', text: 'Partial' }); expect(text).toContain('### No higher rate among the markets read now'); expect(text).not.toContain('No higher rate for what you have deposited'); expect(text).not.toContain('No higher rate now');
    const whole = await holdings([deposit], {}, { aave: { 'ethereum:USDC': 9 } }); expect(badge(whole)).toBeUndefined(); expect(whole).toContain('### Higher rates for what you have deposited'); expect(await holdings([deposit], { networks: ['base'] }, { solanaDown: ['kamino-lend'], aave: { 'ethereum:USDC': 1, 'arbitrum-one:USDC': 1, 'base:USDC': 6 } })).toContain('No higher rate among the markets read now');
    const { text: chat } = yieldHoldingsText({}, report([deposit]), await answerYieldRead(yieldFixture(down), { kind: 'HOLDINGS' }), 'PT', 'TELEGRAM'); expect(chat).toMatch(/^Nenhuma taxa maior entre os mercados lidos agora/);
  });
  it('idle money whose only markets were not read is not said to have none', async () => {
    const text = await holdings([fixtureRow({ wallet: 1, network: 'solana', symbol: 'USDC', address: YIELD_TOKENS.solanaUsdc, units: '100000000', usd: '1', group: 'USDC' })], { assets: ['USDC'] }, { down: ['base', 'ethereum', 'arbitrum-one'], solanaDown: ['jupiter-lend'], aave: {} }); expect(text).toContain('Kamino Lend · Solana'); expect(badge(text)?.tone).toBe('partial');
    const none = await holdings([fixtureRow({ symbol: 'cbBTC', address: YIELD_TOKENS.baseUsdc.replace(/^0x.{40}$/, '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf'), units: '1000000', usd: '100000', group: 'cbBTC' })], {}, { down: ['base'] }); expect(none).toContain('### Some markets could not be read now'); expect(none).not.toContain('Nothing you hold');
  });
});

describe('tokens that are not idle, and small balances', () => {
  const staked = fixtureRow({ symbol: 'wstETH', address: '0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452', units: '1000000', usd: '4000', group: 'wstETH' });
  it('staked ETH in a wallet is not called idle, is in no idle total, and its market is still shown', async () => {
    const alone = await holdings([staked]); expect(alone).toContain('wstETH · Base · $4,000.00**: in your wallet, own yield not counted'); expect(alone).not.toMatch(/idle/i); expect(alone).toContain('### Lending markets for tokens in your wallet'); expect(alone).toContain('Aave V3 · Base');
    const both = await holdings([staked, fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units: '100000000', usd: '1', group: 'USDC' })]); expect(both).toContain('### $100.00 idle could be earning'); expect(both).toContain('"label":"Tokens that can have a yield of their own","value":4000');
  });
  it('a balance under a dollar is said to be left out, not reported as absent without a word', async () => {
    const small = fixtureRow({ symbol: 'USDC', address: FIXTURE_USDC, units: '500000', usd: '1', group: 'USDC' }); expect(await holdings([small], { assets: ['USDC'] })).toContain('Under $1, not compared: 1'); expect(await holdings([small], { assets: ['WETH'] })).not.toContain('Under $1');
  });
});

describe('an answer that finds nothing', () => {
  const small = [rawYieldRow(80, { chain: 'Base', project: 'morpho-blue', symbol: 'USDC', underlyingTokens: [YIELD_TOKENS.baseUsdc], apy: 6, tvlUsd: 800_000 })];
  it('says that small markets were left out, where they could be what is missing', async () => {
    const text = await list({ assets: ['USDC'], protocols: ['Morpho'] }, { provider: true, rows: small }); expect(text).toContain('No market for USDC was found'); expect(text).toContain('Not listed: markets under $1M'); expect(await list({ assets: ['ZORP'] })).not.toContain('Not listed'); expect(await list({ assets: ['ZORP'], protocols: ['Aave V3'] }, { provider: true })).not.toContain('Not listed');
  });
});

describe('the answers of one turn together', () => {
  const card = async (scope: YieldScope) => { const shown = yieldListText(scope, await answerYieldRead(yieldFixture(), marketsRead(scope, 8)), 'EN', 'TELEGRAM', { bare: true }); return { text: shown.text, context: { ids: shown.ids, ask: 'DISCOVER' as const, scope }, numbered: true as const }; };
  it('are numbered as one list, in the order they were asked for', async () => {
    const base = await card(USDC_BASE), sol = await card({ assets: ['SOL'], networks: ['solana'] }), joined = joinedCards([base, sol], 10_000)!; expect(joined.context.ids).toEqual([...base.context.ids, ...sol.context.ids]); expect(joined.text.match(/^\d+(?=\. )/gm)).toEqual(joined.context.ids.map((_, index) => String(index + 1))); expect(joined.context.scope).toEqual(sol.context.scope);
  });
  it('one shown alone beside a list is "this market" only when the list holds it, so every market meant has a number', async () => {
    const base = await card(USDC_BASE), alone = (id: string) => ({ text: 'x', context: { ids: [id], focus: id, ask: 'INSPECT' as const, scope: {} } }); expect(joinedCards([base, alone(USDC)], 10_000)!.context).toMatchObject({ ids: base.context.ids, focus: USDC, ask: 'INSPECT' }); expect(joinedCards([base, alone('solana-lending:kamino-main-sol')], 10_000)!.context).not.toHaveProperty('focus');
  });
  it('and refused when they are too many or too long, one alone never', async () => { const base = await card(USDC_BASE); expect(joinedCards([base], 1)).toBe(base); expect(joinedCards([base, base], 100)).toBeNull(); expect(joinedCards([base, base, base, base], 100_000)).toBeNull(); });
});

describe('a rate in words', () => {
  it('is rounded to two digits, a small one is never 0, and an unknown one stays unknown', () => { expect(ratePercent('4.125', 'EN')).toBe('4.13%'); expect(ratePercent('0.0004', 'EN')).toMatch(/under 0\.01%/); expect(ratePercent('0', 'EN')).toBe('0%'); expect(ratePercent('4.1', 'PT')).toBe('4,1%'); expect(ratePercent(null, 'EN')).toBeNull(); });
});

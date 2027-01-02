// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): what the Agents page, the Portfolio and the chat draw of how strategies did. What is not known is said, never drawn as zero.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { StrategiesView } from '../server/strategy-performance';
import type { StrategyFacts } from '../domain/strategy-performance';
import { STRATEGY_FACTS as facts, strategyFixture } from '../test-utils/strategy-fixture';

const language = vi.hoisted(() => ({ value: 'EN' as 'EN' | 'PT' }));
vi.mock('../app/automation-action', () => ({ strategiesPerformance: vi.fn() }));
vi.mock('../i18n/locale', async original => { const real = await original<typeof import('../i18n/locale')>(), { translate } = await import('../i18n/translate');
  return { ...real, useLocale: () => ({ language: language.value, t: (text: string, ...values: (string | number)[]) => translate(language.value, text, ...values) }) }; });
const { StrategiesFirst, StrategiesLine, StrategiesSection, StrategyRows, signedPercent } = await import('./strategies');

const [eth, sol, idle, pays] = [strategyFixture(facts.eth), strategyFixture(facts.sol), strategyFixture(facts.idle), strategyFixture(facts.pays)];
const view = (strategies: StrategiesView['strategies'], more: Partial<StrategiesView> = {}): StrategiesView => ({ strategies, wallets: 1, unread: 0, ...more });
const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, '\'').replace(/&lt;/g, '<').replace(/\s+/g, ' ');
const section = (value: StrategiesView | null, { read = true, code = null as string | null, connected = true } = {}) => plain(renderToStaticMarkup(<StrategiesSection connected={connected} strategies={{ view: value, read, code, busy: false, expected: true, retry: () => undefined }}/>));
const line = (value: StrategiesView | null) => plain(renderToStaticMarkup(<StrategiesLine strategies={{ view: value, read: true, code: null, busy: false, expected: true, retry: () => undefined }}/>));
const inLanguage = (value: 'EN' | 'PT', work: () => void) => { language.value = value; try { work(); } finally { language.value = 'EN'; } };

describe('the panel of the Agents page', () => {
  it('a strategy is one row with its result, and opens on what it is made of', () => {
    const text = section(view([eth]));
    // 200 dollars for 0.1 ETH at 3,000, less two network fees of 0.001 ETH at the closes of their days (2,120 before the 7th's purchase was known: 2,100 and 2,240).
    expect(text).toContain('Weekly ETH $300.00 now · $200.00 put in'); expect(text).toMatch(/\+\$95\.\d\d \+47\.\d\d%/);
    for (const figure of ['Counted assets 0.1 ETH', 'Realized result $0.00', 'Unrealized result +$100.00', 'FloFi fee $1.60', 'Bitcoin, same amounts and days +10.00%', 'Backtest of this plan', 'Close of Dec 31, 2026', 'Completed: 2 · Pending: 1 · Not carried out: 1', 'Against the quotes', 'Purchases at daily closes, before costs:', 'Return for the time invested:']) expect(text, figure).toContain(figure);
  });
  it('the same in Portuguese, with its own numbers', () => inLanguage('PT', () => {
    const text = section(view([eth, idle, pays])); expect(text).toContain('Estratégias'); expect(text).toMatch(/\$300,00 agora · \$200,00 aportados/); expect(text).toMatch(/\+47,\d\d%/); expect(text).toContain('Concluídas: 2 · Pendentes: 1 · Não executadas: 1');
    expect(text).toContain('Nada executado ainda.'); expect(text).toContain('Executada, sem um resultado que o FloFi possa medir.'); expect(text).not.toMatch(/put in|Worth now|Not carried|Backtest of/);
  }));
  it('one that did nothing, or that cannot be measured, has a sentence and no figure', () => {
    const text = section(view([idle, pays])); expect(text).toContain('Monthly BTC Nothing carried out yet.'); expect(text).toContain('Rent Paused Carried out, without a result FloFi can measure.'); expect(text).toContain('Not measured: 1 (payments, loans or liquidity).'); expect(text).not.toMatch(/\$|%/);
  });
  it('without a price there is what was put in and no result; with part of it not measured, it says it is partial', () => {
    const unpriced = section(view([strategyFixture(facts.eth, new Map())], { pricesUnread: true })); expect(unpriced).toContain('No recent price, so no current value.'); expect(unpriced).toContain('Put in $200.00'); expect(unpriced).toContain('Some prices could not be read now.'); expect(unpriced).not.toMatch(/Net result|Worth now|\+47/);
    const part = section(view([strategyFixture({ ...facts.eth, occurrences: [...facts.eth.occurrences, { id: 'x', dueAt: '2026-12-29T10:00:00Z', status: 'COMPLETED', notMeasured: 'RECORD' }] })])); expect(part).toContain('Weekly ETH Partial'); expect(part).toContain('Not measured: 1 (amounts their records do not prove).');
  });
  it('a deposit is worth what was put in until somebody states its interest: it is partial, and its fees are not drawn as a loss', () => {
    const asset = { key: 'eip155:8453/erc20:usdc', symbol: 'USDC', decimals: 6, price: null, dollar: true }, deposit: StrategyFacts = { ...facts.sol, name: 'Aave', about: { kind: 'RECURRING_DEPOSIT', assets: ['USDC'] },
      movements: [{ id: 'd', occurrenceId: 's-2026-12-10', at: '2026-12-10T10:00:00Z', kind: 'DEPOSIT', spent: [{ asset, units: '100000000' }], received: [], networkFees: [{ asset, units: '4000' }] }] };
    const html = renderToStaticMarkup(<StrategyRows strategies={[strategyFixture(deposit)]} open/>), text = plain(html); expect(text).toContain('Aave Partial'); expect(text).toContain('Interest is not counted.'); expect(text).toContain('Network fees < $0.01'); expect(html).not.toContain('data-tone="down"');
  });
  it('a network fee nobody recorded is not a fee of zero, and the result says that it is before it', () => {
    const text = section(view([strategyFixture({ ...facts.eth, movements: facts.eth.movements.map(movement => ({ ...movement, networkFees: [], networkUnknown: true as const })) })])); expect(text).toContain('Weekly ETH Partial'); expect(text).toContain('Network fees Not recorded'); expect(text).toContain('Executions without their network fee: 2.');
  });
  it('says what it does not know: still reading, no wallet, no strategy, a failed read, a wallet left out; a deployment without automations has no panel', () => {
    expect(section(null, { read: false })).toContain('Loading your strategies…'); expect(section(view([], { wallets: 0 }), { connected: false })).toBe(''); expect(section(view([], { wallets: 0 }))).toContain('Verify your wallet to see its strategies.'); expect(section(view([]))).toContain('No strategy yet.');
    const failed = section(null, { read: false, code: 'SOMETHING_ELSE' }); expect(failed).toContain('Strategies could not be read now.'); expect(failed).toContain('Retry'); expect(failed).not.toContain('SOMETHING_ELSE');
    // With a wallet unread nobody knows that there is none, and another account is not helped by asking again.
    const unread = section(view([], { unread: 1 })); expect(unread).toContain('Some wallets could not be read now. Retry'); expect(unread).not.toMatch(/No strategy yet|Connect a wallet|Verify your wallet/);
    const other = section(null, { read: false, code: 'ACCOUNT_SESSION_CHANGED' }); expect(other).toContain('signed in to another account'); expect(other).not.toContain('Retry');
    expect(section(view([eth], { unread: 1 }))).toContain('Some wallets could not be read now.'); expect(section(view([eth], { more: true }))).toContain('Some older strategies are not included.'); expect(section(null, { read: false, code: 'AUTOMATIONS_NOT_ENABLED' })).toBe('');
  });
});
it('what follows the panel keeps its place out of sight until the first answer, and never where nobody is known', () => {
  const page = (value: StrategiesView | null, expected: boolean) => renderToStaticMarkup(<StrategiesFirst connected={expected} strategies={{ view: value, read: value !== null, code: null, busy: false, expected, retry: () => undefined }}><p>Connect an agent</p></StrategiesFirst>);
  const waiting = page(null, true); expect(waiting).toContain('data-held="true"><p>Connect an agent</p>'); expect(waiting).not.toContain('Strategies'); expect(page(view([eth]), true)).not.toContain('data-held'); const nobody = page(null, false); expect(nobody).not.toContain('data-held'); expect(nobody).not.toContain('Strategies');
});
it('side by side, each also says its return for the time its money was in', () => {
  const text = plain(renderToStaticMarkup(<StrategyRows strategies={[eth, sol]} compared/>)); expect(text.match(/For the time invested: [+−]\d+\.\d\d%/g)).toHaveLength(2); expect(plain(renderToStaticMarkup(<StrategyRows strategies={[eth]}/>))).not.toContain('For the time invested:');
});
it('the Portfolio has one line of them together, which adds nothing to its totals, and none for an account where nothing was carried out', () => {
  const text = line(view([eth, sol, idle, pays])); expect(text).toContain('$390.00 now. Already in your balances, if you still hold it.'); expect(text).toContain('Not included: 1.'); expect(text).not.toContain('Partial');
  for (const more of [{ unread: 1 }, { more: true as const }, { pricesUnread: true as const }]) expect(line(view([eth], more)), JSON.stringify(more)).toContain('Strategies Partial'); expect(text).toMatch(/\+\$8\d\.\d\d Net result/);
  expect(line(view([idle]))).toBe(''); expect(line(null)).toBe(''); expect(line(view([pays]))).toContain('No result to add yet.'); expect(line(view([strategyFixture(facts.eth, new Map())], { pricesUnread: true }))).toContain('Some prices could not be read now.');
});
it('a loss has its sign, and nothing has none', () => { expect(signedPercent('-1.5', 'EN')).toBe('−1.50%'); expect(signedPercent('0', 'EN')).toBe('0.00%'); expect(signedPercent('1234.5', 'PT')).toBe('+1.234,50%'); });

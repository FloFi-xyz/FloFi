// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): what FloFi read for a condition, in words: unread is the truth "not known", never the code, and never a number. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { METRICS, type Expression, type Metric } from '../automations/expression';
import { formatWhen } from '../automations/explain';
import type { ConditionLeafView, ConditionReportView } from '../automations/views';
import { TreeHarness, treeNodes, treeText } from '../test-utils/tree-harness';
import { ConditionPreview, ConditionReadings, focusConditionProblem, sourceText } from './condition-report';

const f = vi.hoisted(() => ({ preview: vi.fn(), language: 'EN' as 'EN' | 'PT' }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../i18n/locale', async () => { const { translate } = await import('../i18n/translate'); return { useLocale: () => ({ language: f.language, t: (key: string, ...values: string[]) => translate(f.language, key, ...values) }) }; });
vi.mock('../app/automation-reads', () => ({ previewCondition: f.preview }));

const TZ = 'Europe/Lisbon', AT = '2027-01-05T10:00:00.000Z', when = formatWhen(AT, TZ, 'EN'), owner = { namespace: 'eip155' as const, address: '0x' + 'a'.repeat(40) };
const WHOLE: Expression = { version: 1, checkEveryMinutes: 15, root: { op: 'AND', id: 'g', nodes: [
  { op: 'SUSTAINED', id: 's', minutes: 30, node: { op: 'IS', id: 'eth', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } } },
  { op: 'IS', id: 'safe', metric: 'HEALTH_FACTOR', comparison: 'GT', value: '1.5', subject: { protocol: 'Aave V3', network: 'base', positionId: 'eip155:8453:Aave V3' } },
  { op: 'IS', id: 'own', metric: 'BALANCE', comparison: 'GT', value: '10', subject: { network: 'base', address: null, symbol: 'ETH', decimals: 18 } },
  { op: 'DURING', id: 'w', weekdays: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }] } };
const leaf = (id: string, metric: Metric | null, patch: Partial<ConditionLeafView> = {}): ConditionLeafView => ({ id, metric, truth: 'TRUE', value: null, code: null, observedAt: metric ? AT : null, source: metric ? 'CHAINLINK' : null, private: false, ...patch });
const report = (patch: Partial<ConditionReportView> = {}): ConditionReportView => ({ truth: 'UNKNOWN', asOf: AT, leaves: [leaf('eth', 'PRICE', { value: '2950.123' }), leaf('safe', 'HEALTH_FACTOR', { code: 'POSITION_NO_DEBT', private: true, source: 'FLOFI_PORTFOLIO' }),
  leaf('own', 'BALANCE', { truth: 'UNKNOWN', code: 'PORTFOLIO_NETWORK_UNAVAILABLE', observedAt: null, source: null, private: true }), leaf('w', null, { truth: 'FALSE' })], ...patch });
let harness: TreeHarness;
beforeEach(() => { harness = new TreeHarness(); f.language = 'EN'; f.preview.mockReset(); });
afterEach(() => harness.unmount());
const readings = (props: Partial<Parameters<typeof ConditionReadings>[0]> = {}) => harness.render(<ConditionReadings expression={WHOLE} report={report()} timezone={TZ} {...props}/>);
const rows = (tree = readings()) => treeNodes(tree).filter(node => node.type === 'li').map(node => [node.props['data-truth'], treeText(node)]);

describe('one evaluation as its owner sees it', () => {
  it('says each comparison, its value, whether it held, its source and its time; a decided one without a value says why', () => {
    expect(rows()).toEqual([['TRUE', `The ETH price is below $3,000$2,950.12MetChainlink · ${when}`],
      // POSITION_NO_DEBT carries a code and no value, and is decided: it is met, not unread.
      ['TRUE', `The health factor of your Aave V3 position on Base is above 1.5The position has no debtMetFloFi, from your wallet · ${when}`],
      ['UNKNOWN', 'Your wallet balance of ETH on Base is above 10 ETHYour wallet could not be readNot known'],
      ['FALSE', `The time is from 09:00 to 18:00, Mon to Fri (${TZ})Not met`]]);
    expect(treeText(readings())).toContain('Not known now: a value is missing.');
  });
  it('says how long a part that has to hold has held, and when nobody is counting', () => {
    const held = (since: string | null, seen: string | null) => treeText(readings({ report: report({ sustained: [{ id: 's', minutes: 30, since, seen }] }) }));
    expect(held('2027-01-05T09:40:00.000Z', AT)).toContain(`The part that has to hold for 30 minutes has held for 20 minutes at the checks so far, since ${formatWhen('2027-01-05T09:40:00.000Z', TZ, 'EN')}.`);
    expect(held(AT, AT)).toContain('has held for less than a minute'); expect(held(null, null)).toContain('The part that has to hold for 30 minutes is not counting now.');
    // Longer than it needs is still only what was asked.
    expect(held('2027-01-01T09:40:00.000Z', AT)).toContain('has held for 30 minutes');
  });
  it('evidence from before the last edit names what was measured, never today’s comparisons', () => {
    const text = treeText(readings({ report: report({ earlier: true }) }));
    expect(text).toContain('Read before the last edit.'); expect(text).toContain('Asset price$2,950.12'); expect(text).not.toContain('is below $3,000'); expect(text).toContain('Days and times');
    // The same when this page cannot read the condition at all.
    expect(treeText(readings({ expression: null }))).toContain('Asset price$2,950.12');
  });
  it('reads whole in Portuguese, and names every source of a figure', () => {
    f.language = 'PT'; const text = treeText(readings()); expect(text).toContain('O preço de ETH está abaixo de $3.000$2.950,12Atingida'); expect(text).toContain('Não se sabe'); expect(text).not.toMatch(/\bMet\b|Not known/);
    expect(sourceText(['CHAINLINK+COINGECKO'], key => key)).toBe('Chainlink + CoinGecko'); expect(sourceText(['NEW_SOURCE'], key => key)).toBe('NEW_SOURCE');
    // A value of any metric can be said without its comparison.
    for (const metric of METRICS) expect(() => readings({ expression: null, report: report({ leaves: [leaf('x', metric, { value: '1' })] }) })).not.toThrow();
  });
});
describe('the first thing a condition misses', () => {
  it('takes the keyboard: its own field, or its words where no one field is wrong', () => {
    const element = (attributes: Record<string, string>) => ({ id: attributes.id ?? '', getAttribute: (name: string) => attributes[name] ?? null, focus: vi.fn() }), problem = element({ id: 'u-c1' }), input = element({ 'aria-describedby': 'u-c1' }), other = element({ 'aria-describedby': 'u-c2' });
    const page = (fields: object[]) => ({ querySelector: () => problem, querySelectorAll: () => fields }) as unknown as ParentNode; focusConditionProblem(page([other, input])); expect(input.focus).toHaveBeenCalledOnce(); expect(problem.focus).not.toHaveBeenCalled();
    focusConditionProblem(page([other])); expect(problem.focus).toHaveBeenCalledOnce(); expect(() => focusConditionProblem({ querySelector: () => null, querySelectorAll: () => [] } as unknown as ParentNode)).not.toThrow();
  });
});
describe('a value that comes later moves nothing', () => {
  const input = { version: 1, kind: 'PRICE_TRIGGER', name: 'n', timezone: TZ, expression: WHOLE, action: null, expiresAt: null } as never, ONE = { ...WHOLE, root: { op: 'IS', id: 'eth', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } } } as Expression;
  const show = (expression: Expression, more: object = {}) => harness.render(<ConditionPreview owner={owner} input={input} expression={expression} timezone={TZ} sources={() => ['CHAINLINK']} {...more}/>), flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  const items = (tree: ReturnType<typeof show>) => treeNodes(tree).filter(node => node.type === 'li').map(node => treeText(node)), rooms = (tree: ReturnType<typeof show>) => treeNodes(tree).flatMap(node => typeof node.props['data-room'] === 'string' ? [node.props['data-room'] as string] : []);
  it('the box is whole from the start: each comparison in its words, with the room of its value, its source and the sentence about all of it, and nothing in it says a value', () => {
    f.preview.mockReturnValue(new Promise(() => undefined)); const tree = show(ONE); expect(items(tree)).toEqual(['The ETH price is below $3,000']);
    const [value, meta, verdict, ...more] = rooms(tree); expect(more).toEqual([]); expect(value).toBe('$3,000 Not met'); expect(meta).toMatch(/^Chainlink · .+/); expect(verdict).toMatch(/^(Already met now|One of these values)/); expect(treeText(tree)).not.toMatch(/Not met|Chainlink|Already met|whole condition/);
    // The same number of lines as the answer has: a day and a time have no source, and a part that has to hold for a time has no sentence of its own.
    expect(items(show(WHOLE))).toHaveLength(4); expect(rooms(show(WHOLE))).toHaveLength(7);
  });
  it('whatever the values are, one sentence is said in the room that was kept for it', async () => {
    const answers = [[report({ truth: 'FALSE', leaves: [leaf('eth', 'PRICE', { value: '3100', truth: 'FALSE' })] }), 'The whole condition is not met.'], [report({ truth: 'TRUE', leaves: [leaf('eth', 'PRICE', { value: '2950' })] }), 'Already met now: FloFi tells you the next time it becomes true.'],
      [report({ leaves: [leaf('eth', 'PRICE', { truth: 'UNKNOWN', code: 'PRICE_UNAVAILABLE' })] }), 'One of these values cannot be read now. You can still save.']] as const;
    for (const [value, sentence] of answers) {
      harness.unmount(); harness = new TreeHarness(); f.preview.mockReturnValue(new Promise(() => undefined)); const kept = rooms(show(ONE)).at(-1); harness.unmount(); harness = new TreeHarness();
      f.preview.mockResolvedValue({ ok: true, value: { report: value } }); show(ONE); await flush(); const tree = show(ONE), status = treeNodes(tree).find(node => node.props.role === 'status')!; expect(treeText(status)).toBe(sentence); expect(rooms(tree)).toEqual([kept]); expect(sentence.length).toBeLessThanOrEqual(kept!.length);
    }
  });
  it('a condition that is decided with one value unread says both, in the room that was kept for them', async () => {
    const both = { ...WHOLE, root: { op: 'OR', id: 'g', nodes: [ONE.root, { op: 'IS', id: 'btc', metric: 'PRICE', comparison: 'LT', value: '90000', subject: { asset: 'BTC' } }] } } as Expression, unread = 'One of these values cannot be read now. You can still save.';
    for (const [truth, decided, sentence] of [['TRUE', 'TRUE', `Already met now: FloFi tells you the next time it becomes true. ${unread}`], ['FALSE', 'FALSE', `The whole condition is not met. ${unread}`], ['UNKNOWN', 'FALSE', unread]] as const) {
      harness.unmount(); harness = new TreeHarness(); f.preview.mockReturnValue(new Promise(() => undefined)); const kept = rooms(show(both)).at(-1); harness.unmount(); harness = new TreeHarness();
      f.preview.mockResolvedValue({ ok: true, value: { report: report({ truth, leaves: [leaf('eth', 'PRICE', { value: '2900', truth: decided }), leaf('btc', 'PRICE', { truth: 'UNKNOWN', code: 'PRICE_UNAVAILABLE' })] }) } }); show(both); await flush();
      const tree = show(both), status = treeNodes(tree).find(node => node.props.role === 'status')!; expect(treeText(status)).toBe(sentence); expect(rooms(tree)).toEqual([kept]); expect(sentence.length).toBeLessThanOrEqual(kept!.length);
    }
  });
  it('asks for nothing until it is known that these can be read here', async () => {
    f.preview.mockResolvedValue({ ok: true, value: { report: report() } }); show(ONE, { enabled: false }); await flush(); expect(f.preview).not.toHaveBeenCalled(); show(ONE); expect(f.preview).toHaveBeenCalledOnce();
  });
});
describe('the values before saving', () => {
  const input = { version: 1, kind: 'PRICE_TRIGGER', name: 'n', timezone: TZ, expression: WHOLE, action: null, expiresAt: null } as never;
  const show = (expression: Expression = WHOLE) => harness.render(<ConditionPreview owner={owner} input={input} expression={expression} timezone={TZ}/>), text = () => treeText(show()), flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  const again = () => treeNodes(show()).find(node => node.type === 'button')!.props;
  it('are read once, and again only when asked; one that cannot be read never stops the person from saving', async () => {
    f.preview.mockResolvedValue({ ok: true, value: { report: report() } });
    expect(text()).toContain('Reading the values now…'); expect(again().disabled).toBe(true); await flush();
    expect(text()).toContain('$2,950.12'); expect(text()).toContain('One of these values cannot be read now. You can still save.');
    expect(text()).toContain('The time starts counting after you save.'); expect(f.preview).toHaveBeenCalledExactlyOnceWith(owner, input, expect.any(AbortSignal));
    (again().onClick as () => void)(); expect(text()).toContain('Reading the values now…'); expect(f.preview).toHaveBeenCalledTimes(2);
    // The first read was abandoned: its late answer is not shown as the new one.
    expect((f.preview.mock.calls[0]![2] as AbortSignal).aborted).toBe(true);
  });
  it('a failed read says why in words and shows no value; a condition already met says that FloFi waits', async () => {
    f.preview.mockResolvedValueOnce({ ok: false, code: 'AUTOMATION_PRICE_CHECK_LIMITED' }); show(); await flush();
    expect(text()).toContain('FloFi could not read the values now. Too many price checks'); expect(treeNodes(show()).some(node => node.type === 'li')).toBe(false);
    harness.unmount(); harness = new TreeHarness(); f.preview.mockResolvedValue({ ok: true, value: { report: report({ truth: 'TRUE', leaves: [leaf('eth', 'PRICE', { value: '2950' })] }) } });
    const one = { ...WHOLE, root: { op: 'IS', id: 'eth', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } } } as Expression; show(one); await flush();
    expect(treeText(show(one))).toContain('Already met now: FloFi tells you the next time it becomes true.'); expect(treeText(show(one))).not.toContain('starts counting');
  });
});

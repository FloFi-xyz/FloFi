// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05): the condition editor as a person uses it: nested groups, "not", "for a time", exact subjects, and the sentence they confirm. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { TreeHarness, treeNodes, treeText, type TreeNode } from '../test-utils/tree-harness';
import { METRICS, type Expression } from '../automations/expression';
import type { ConditionMarket } from '../app/automation-reads';
import type { PortfolioSnapshot } from '../domain/portfolio-snapshot';
import { checkDraft, draftOf, newPredicate, type DraftNode } from '../domain/condition-draft';
import { AutomationTokenPicker } from './automation-token-picker';
import { ConditionEditor } from './condition-editor';

const f = vi.hoisted(() => ({ markets: vi.fn(), portfolio: vi.fn(), language: 'EN' as 'EN' | 'PT' }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'u' }));
vi.mock('../i18n/locale', async () => { const { translate } = await import('../i18n/translate'); return { useLocale: () => ({ language: f.language, t: (key: string, ...values: string[]) => translate(f.language, key, ...values) }) }; });
vi.mock('../state/condition-sources', () => ({ useConditionMarkets: (network: string, typed: string) => f.markets(network, typed), useOwnerPortfolio: (...args: unknown[]) => f.portfolio(...args) }));
vi.mock('./automation-token-picker', () => ({ AutomationTokenPicker: () => null }));

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', AAVE = `aave-v3:base:${USDC}`, CBBTC = { network: 'base' as const, mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' };
const owner = { namespace: 'eip155' as const, address: '0x' + 'a'.repeat(40) }, TZ = 'Europe/Lisbon', NOW = Date.parse('2027-01-05T10:00:00Z');
const capabilities = { observable: ['ETH', 'BTC'], conditionMetrics: METRICS.filter(metric => metric !== 'IN_RANGE' && metric !== 'TVL_CHANGE'), tokenPrices: { source: 'coingecko', maxAgeSeconds: 900, minCheckEveryMinutes: 5 }, priceSource: 'chainlink', referencePrices: [] } as const;
const market = (patch: Partial<ConditionMarket> = {}): ConditionMarket => ({ id: AAVE, source: 'FLOFI_ONCHAIN', protocol: 'aave-v3', protocolName: 'Aave V3', network: 'base', symbol: 'USDC', note: null, apy: '4.2137', tvlUsd: '1000000', tvlBasis: 'SUPPLIED',
  observedAt: '2027-01-05T10:00:00Z', retrievedAt: '2027-01-05T10:00:00Z', executable: true, ...patch });
let harness: TreeHarness, draft: DraftNode, options: Partial<Parameters<typeof ConditionEditor>[0]>;
const listed = (patch: object = {}) => ({ status: 'ready', markets: [market()], more: false, complete: true, search: 'NONE', retry: vi.fn(), ...patch });
const screen = () => harness.render(<ConditionEditor draft={draft} onChange={next => { draft = next; }} checkEveryMinutes={15} timezone={TZ} capabilities={capabilities} owner={owner} account="acct" {...options}/>);
const nodes = (tree: ReactNode = screen()) => treeNodes(tree), text = () => treeText(screen());
/** One card of the screen, by the name a screen reader says. */
const card = (name: string) => { const found = nodes().find(node => node.props.role === 'group' && node.props['aria-label'] === name); if (!found) throw new Error(`no card ${name}: ${nodes().filter(n => n.props.role === 'group').map(n => String(n.props['aria-label'])).join(', ')}`); return found; };
/** The control inside a label with this text. */
const field = (label: string, within: ReactNode = screen()): TreeNode => { const found = treeNodes(within).find(node => node.type === 'label' && treeNodes(node.props.children).some(child => child.type === 'span' && treeText(child) === label));
  const control = found && treeNodes(found.props.children).find(node => node.type === 'select' || node.type === 'input'); if (!control) throw new Error(`no field ${label}`); return control; };
const change = (control: TreeNode, value: string | boolean) => (control.props.onChange as (event: unknown) => void)({ currentTarget: typeof value === 'boolean' ? { checked: value } : { value } });
const button = (name: string, within: ReactNode = screen()) => { const found = treeNodes(within).find(node => node.type === 'button' && (node.props['aria-label'] ?? treeText(node)) === name); if (!found) throw new Error(`no button ${name}`); return found; };
const press = (name: string, within?: ReactNode) => { const found = button(name, within); if (found.props.disabled) throw new Error(`${name} is disabled`); (found.props.onClick as () => void)(); };
const values = (control: TreeNode) => treeNodes(control.props.children).filter(node => node.type === 'option').map(node => node.props.value);
/** What the shared token search was given: it is a component of its own, tested there, so here only its answer matters. */
const tokenSearch = () => { screen(); return harness.propsOf(AutomationTokenPicker).at(-1)! as unknown as { onChange(token: object): void }; };
const sentence = () => treeText(treeNodes(nodes().find(node => node.props['aria-label'] === 'What FloFi will evaluate' || node.props['aria-label'] === 'O que o FloFi vai avaliar')!.props.children).find(node => node.type === 'p'));
beforeEach(() => {
  harness = new TreeHarness(); draft = newPredicate('c1'); options = {}; f.language = 'EN';
  f.markets.mockReset().mockReturnValue(listed()); f.portfolio.mockReset().mockReturnValue({ status: 'idle', snapshot: null, retry: vi.fn() });
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => run());
});
afterEach(() => { harness.unmount(); vi.unstubAllGlobals(); });

const SOLANA = { namespace: 'solana' as const, address: 'So11111111111111111111111111111111111111112' }, POSITION = { network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3' };
const asset = (address: string, symbol: string, decimals: number) => ({ key: address, group: symbol, address, symbol, name: null, decimals, logo: null });
const row = (patch: object) => ({ wallet: 0, network: 'base', price: null, valueUsd: null, unpriced: null, discovery: 'CATALOG', catalog: true, apyPercent: null, protocol: null, positionId: null, ...patch });
/** The owner's own wallet as FloFi read it. A price nobody has makes the totals incomplete and hides no position: only what was not read does. */
const wallet = (rows: object[], coverage: { network?: object; scan?: object } = {}): PortfolioSnapshot => ({ wallets: [{ namespace: 'eip155', address: owner.address, verified: true, origin: 'CONNECTED' }], totals: { complete: false }, rows,
  coverage: { networks: [{ wallet: 0, network: 'base', status: 'COMPLETE', discovery: 'COMPLETE', observedAt: null, code: null, ...coverage.network }], protocols: [{ wallet: 0, network: 'base', protocol: 'Aave V3', status: 'COMPLETE', observedAt: null, ...coverage.scan }] } }) as unknown as PortfolioSnapshot;
const reads = (snapshot: PortfolioSnapshot, retry = vi.fn()) => { f.portfolio.mockReturnValue({ status: 'ready', snapshot, retry }); return retry; };

describe('writing a nested condition', () => {
  it('builds groups, "not" and "for a time" step by step, and always says what FloFi will evaluate', () => {
    expect(sentence()).toBe('If …'); expect(text()).toContain('“…” marks what is still missing.');
    change(field('Threshold (USD)'), '3000'); expect(sentence()).toBe('If the ETH price is below $3,000');
    press('Add a group'); expect(draft).toMatchObject({ op: 'AND', nodes: [{ id: 'c1' }, { op: 'OR', nodes: [{}, {}] }] });
    change(field('Threshold (USD)', card('Condition 2.1')), '90000'); change(field('Asset', card('Condition 2.1')), 'BTC'); change(field('Threshold (USD)', card('Condition 2.2')), '5000'); change(field('Comparison', card('Condition 2.2')), 'GTE');
    expect(sentence()).toBe('If the ETH price is below $3,000 and (the BTC price is below $90,000 or the ETH price is at or above $5,000)');
    press('Add “not” to Condition 1'); press('Has to hold for a time: Group 2'); change(treeNodes(card('Group 2')).find(node => node.props['aria-label'] === 'Minutes Group 2 has to hold')!, '45');
    expect(sentence()).toBe('If not (the ETH price is below $3,000) and ((the BTC price is below $90,000 or the ETH price is at or above $5,000) at every check for 45 minutes)');
    // Four levels are the most a condition has: a fifth is not offered, and the card says why.
    expect(button('Add “not” to Condition 2.1').props.disabled).toBe(true); expect(treeText(card('Condition 2.1'))).toContain('at most 16 parts in 4 levels');
    change(field('How they combine', card('Group')), 'OR'); expect(sentence()).toMatch(/^If not \(the ETH price is below \$3,000\) or /);
    const check = checkDraft(draft, 15, TZ, NOW);
    expect(check.ok && check.expression.root).toMatchObject({ op: 'OR', nodes: [{ op: 'NOT', node: { op: 'IS' } }, { op: 'SUSTAINED', minutes: 45, node: { op: 'OR', nodes: [{ op: 'IS' }, { op: 'IS' }] } }] });
    expect(text()).not.toContain('marks what is still missing');
  });
  it('moves and removes a card by keyboard-reachable buttons, says so, and never leaves a group of one', () => {
    draft = draftOf({ op: 'AND', id: 'g1', nodes: (['ETH', 'BTC'] as const).map((asset, i) => ({ op: 'IS' as const, id: `c${i + 1}`, metric: 'PRICE' as const, comparison: 'LT' as const, value: '1', subject: { asset } })) });
    expect(button('Move Condition 1 up').props.disabled).toBe(true); expect(button('Move Condition 2 down').props.disabled).toBe(true);
    press('Move Condition 1 down'); expect(draft).toMatchObject({ nodes: [{ id: 'c2' }, { id: 'c1' }] });
    expect(nodes().find(node => node.type === 'p' && node.props.role === 'status' && treeText(node))).toBeTruthy(); expect(text()).toContain('Condition 1 moved to place 2 of 2.');
    press('Remove Condition 2'); expect(draft).toMatchObject({ op: 'IS', id: 'c2' }); expect(text()).toContain('Condition 2 removed.');
    // The last condition cannot be removed: there would be nothing to evaluate.
    expect(nodes().some(node => String(node.props['aria-label']).startsWith('Remove Condition'))).toBe(false);
  });
  it('stops offering what would pass the limits, and says why', () => {
    for (let n = 1; n < 8; n++) press('Add a condition');
    expect(button('Add a condition').props.disabled).toBe(true); expect(button('Add a group').props.disabled).toBe(true);
    expect(text()).toContain('at most 8 comparisons, 16 parts and 4 levels'); expect(() => press('Add a condition')).toThrow(/disabled/);
  });
  it('says what each part misses once the person tried to go on, tied to its field', () => {
    expect(nodes().some(node => node.props['data-issue'])).toBe(false);
    const check = checkDraft(draft, 15, TZ, NOW); options = { issues: check.ok ? null : check.issues };
    const input = field('Threshold (USD)'), issue = nodes().find(node => node.props['data-issue'] === 'c1')!;
    expect(input.props['aria-invalid']).toBe(true); expect(input.props['aria-describedby']).toBe(issue.props.id); expect(treeText(issue)).toBe('Condition: Enter a number.');
    // A problem about what is compared marks no number as wrong: its own words can take the focus.
    change(field('What to compare'), 'APY'); change(field('Threshold (%)'), '5'); const next = checkDraft(draft, 15, TZ, NOW); options = { issues: next.ok ? null : next.issues };
    expect(field('Threshold (%)').props['aria-invalid']).toBeUndefined(); const market = nodes().find(node => node.props['data-issue'] === 'c1')!; expect(treeText(market)).toBe('Condition: Choose the market.'); expect(market.props.tabIndex).toBe(-1);
  });
  it('a time window has days, times and "until midnight", in the automation’s own time zone', () => {
    change(field('Threshold (USD)'), '3000'); press('Add days and times');
    const window = card('Days and times 2'); expect(treeText(window)).toContain(`In this time zone: ${TZ}`);
    change(field('From', window), '22:00');
    change(treeNodes(treeNodes(card('Days and times 2')).find(node => node.type === 'label' && treeText(node) === 'Until midnight')!.props.children).find(node => node.type === 'input')!, true);
    expect(sentence()).toBe(`If the ETH price is below $3,000 and (the time is from 22:00 to 24:00, Mon, Tue, Wed, Thu, Fri (${TZ}))`);
  });
  it('a whole saved condition is drawn with every part it has, in Portuguese too', () => {
    const saved: Expression = { version: 1, checkEveryMinutes: 15, root: { op: 'NOT', id: 'n', node: { op: 'SUSTAINED', id: 's', minutes: 60, node: { op: 'OR', id: 'g', nodes: [
      { op: 'IS', id: 'a', metric: 'APY_DIFFERENCE', comparison: 'GT', value: '1', subject: { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: ['base'], except: AAVE }, right: { kind: 'MARKET', id: AAVE } },
      { op: 'IS', id: 'b', metric: 'PRICE_CHANGE', comparison: 'LTE', value: '-5', reference: '3000', subject: { asset: 'ETH' } }] } } } };
    draft = draftOf(saved.root); f.language = 'PT';
    expect(nodes().filter(node => node.props['data-modifier']).map(node => node.props['data-modifier'])).toEqual(['NOT', 'SUSTAINED']);
    expect(sentence()).toMatch(/^Se não \(\(.+\) em todas as verificações por 1 hora\)$/); expect(text()).toContain('Deixar de fora Aave V3 USDC na Base'); expect(text()).not.toContain('Leave out');
    expect(checkDraft(draft, 15, TZ, NOW)).toEqual({ ok: true, expression: saved });
  });
});
describe('what a comparison is about', () => {
  it('offers only the metrics this deployment reads; a saved one it no longer reads stays, and says so', () => {
    const offered = values(field('What to compare')); expect(offered).not.toContain('TVL_CHANGE'); expect(offered).toContain('HEALTH_FACTOR');
    options = { capabilities: { ...capabilities, conditionMetrics: ['PRICE'] } }; expect(values(field('What to compare'))).toEqual(['PRICE']);
    draft = { ...newPredicate('c1', 'APY', { kind: 'MARKET', id: AAVE }), value: '5' }; expect(values(field('What to compare'))).toEqual(['PRICE', 'APY']); expect(text()).toContain('Market APY (not read here)');
  });
  it('names the unit of its number and the source it is read from, and lets a phone type a minus sign where one can be needed', () => {
    expect(text()).toContain('Read from: Chainlink'); expect(field('Threshold (USD)').props.inputMode).toBe('decimal');
    change(field('What to compare'), 'PRICE_CHANGE'); expect(field('Threshold (%)').props.inputMode).toBe('text'); change(field('Reference price (USD)'), '3000'); change(field('Threshold (%)'), '−5'); change(field('Comparison'), 'LTE');
    expect(sentence()).toBe('If the ETH price is at least 5% below $3,000'); expect(text()).toContain('A minus sign means a fall');
    change(field('What to compare'), 'APY_DIFFERENCE'); expect(field('Threshold (percentage points)').props.value).toBe(''); expect(text()).toContain('Read from: FloFi, from the chain');
  });
  it('a token is one exact address, chosen in the shared token search', () => {
    expect(values(field('Asset'))).toEqual(['ETH', 'BTC', 'USDC', 'USDT', 'TOKEN']); change(field('Asset'), 'TOKEN'); change(field('Threshold (USD)'), '95000');
    expect(sentence()).toBe('If …');
    tokenSearch().onChange(CBBTC);
    expect(draft).toMatchObject({ subject: { asset: 'TOKEN', token: CBBTC } }); expect(sentence()).toBe('If the cbBTC (0xcb…33bf) · base price is below $95,000'); expect(text()).toContain('Read from: CoinGecko');
  });
  it('a yield market is chosen by name from the list of its network, and never called the best one', () => {
    change(field('What to compare'), 'APY'); change(field('Threshold (%)'), '5');
    expect(f.markets).toHaveBeenLastCalledWith('base', ''); expect(text()).toContain('One market on Base.'); expect(text()).toContain('4.21% APY · TVL $1,000,000');
    f.markets.mockReturnValue(listed({ markets: [market(), market({ id: 'defillama:00000000-0000-4000-8000-000000000001', source: 'DEFILLAMA', protocolName: 'Example Vaults', apy: null, tvlUsd: null })], more: true, complete: false }));
    expect(text()).toContain('2 markets on Base, the largest first. This order is not advice. There are others: write an asset or a protocol to find them. A source did not answer, so a market may be missing.'); expect(text()).toContain('APY not stated');
    change(field('Asset or protocol'), 'usdc'); screen(); expect(f.markets).toHaveBeenLastCalledWith('base', 'usdc');
    (nodes().find(node => node.props['data-market'] === AAVE)!.props.onClick as () => void)(); expect(draft).toMatchObject({ subject: { kind: 'MARKET', id: AAVE } }); expect(draft).not.toHaveProperty('subject.label');
    expect(sentence()).toBe('If the APY of Aave V3 USDC on Base is below 5%'); expect(f.markets).toHaveBeenLastCalledWith('', 'usdc');
    press('Change Market, by name'); (nodes().find(node => String(node.props['data-market']).startsWith('defillama:'))!.props.onClick as () => void)();
    expect(draft).toMatchObject({ subject: { label: 'USDC · Example Vaults' } }); expect(text()).toContain('Read from: DefiLlama');
    change(field('Market'), 'BEST_EXECUTABLE'); expect(text()).toContain('The highest APY FloFi can use'); expect(text()).toContain('it says nothing about the risk of a market'); expect(values(field('Asset to deposit'))).toContain('USDC');
  });
  it('opens the list of markets on a network the owner’s wallet uses', () => {
    options = { owner: { namespace: 'solana', address: 'So1' } }; change(field('What to compare'), 'APY'); screen(); expect(f.markets).toHaveBeenLastCalledWith('solana', ''); expect(values(field('Network'))).toEqual(['solana', 'base', 'ethereum', 'arbitrum-one', 'robinhood']);
  });
  it('a market that could not be listed is said, with a way to ask again', () => {
    const retry = vi.fn(); f.markets.mockReturnValue(listed({ status: 'unavailable', markets: [], complete: false, retry })); change(field('What to compare'), 'TVL');
    expect(text()).toContain('The markets on Base could not be read now.'); press('Try again'); expect(retry).toHaveBeenCalledOnce();
  });
  it('an asset and a position come from the owner’s own wallet, which is read only once the condition asks about it', () => {
    screen(); expect(f.portfolio).toHaveBeenLastCalledWith(owner, 'acct', false);
    const usdc = asset(USDC, 'USDC', 6), held = [row({ kind: 'LIQUID', asset: usdc, units: '1500000' }), row({ kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: usdc, units: '9' })];
    reads(wallet(held, { scan: { protocol: 'Uniswap v3', status: 'UNAVAILABLE' } }));
    change(field('What to compare'), 'BALANCE'); screen(); expect(f.portfolio).toHaveBeenLastCalledWith(owner, 'acct', true);
    expect(text()).toContain('USDC (0x83…2913) · Base · 1.5 USDC'); change(field('Asset'), `base:${USDC}`); change(field('Threshold (USDC)'), '100'); expect(sentence()).toBe('If your wallet balance of USDC (0x83…2913) on Base is below 100 USDC');
    change(field('What to compare'), 'HEALTH_FACTOR'); expect(text()).toContain('Your Aave V3 position on Base · USDC'); expect(text()).toContain('so a position may be missing here');
    change(field('Position'), 'base|Aave V3|eip155:8453:Aave V3'); change(field('Threshold'), '1.5'); expect(sentence()).toBe('If the health factor of your Aave V3 position on Base is below 1.5'); expect(text()).toContain('Read from: FloFi, from your wallet');
    // Pool fees are no figure of a lending position. Only a wallet that was read whole is said to have none.
    reads(wallet(held));
    change(field('What to compare'), 'COLLECTABLE_FEES_USD'); expect(text()).toContain('FloFi found no position in this wallet that states this value.');
  });
  it('a wallet that could not be read is not shown as empty, and a token of a network it does not use is refused', () => {
    const retry = vi.fn(); f.portfolio.mockReturnValue({ status: 'unavailable', snapshot: null, retry }); change(field('What to compare'), 'BALANCE');
    expect(text()).toContain('Your wallet could not be read now.'); press('Try again'); expect(retry).toHaveBeenCalledOnce();
    change(field('Asset'), 'OTHER'); tokenSearch().onChange({ network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'Bonk' });
    expect(text()).toContain('This wallet does not use that network.'); expect(draft).toMatchObject({ subject: null });
    tokenSearch().onChange(CBBTC); expect(draft).toMatchObject({ subject: { network: 'base', address: CBBTC.mint, decimals: 8, symbol: 'cbBTC' } });
  });
  it('a wallet read in part never reads as one without positions or assets: it says where, and asks again', () => {
    let retry = reads(wallet([], { scan: { status: 'UNAVAILABLE', debtUnknown: true } })); change(field('What to compare'), 'HEALTH_FACTOR');
    expect(text()).toContain('Part of your wallet on Base could not be read, so a position may be missing here.'); expect(text()).not.toContain('found no position'); press('Try again'); expect(retry).toHaveBeenCalledOnce();
    f.language = 'PT'; expect(text()).toContain('Parte da sua carteira na Base não pôde ser lida, então pode faltar alguma posição aqui.'); expect(text()).not.toContain('não encontrou'); f.language = 'EN';
    retry = reads(wallet([], { network: { status: 'UNAVAILABLE', discovery: 'UNAVAILABLE' } })); change(field('What to compare'), 'BALANCE');
    expect(text()).toContain('Part of your wallet on Base could not be read, so an asset may be missing here.'); press('Try again'); expect(retry).toHaveBeenCalledOnce();
    // Off on this deployment: missing too, and reading again would change nothing.
    reads(wallet([], { scan: { status: 'UNSUPPORTED', notServed: true } })); change(field('What to compare'), 'LTV'); expect(text()).toContain('FloFi does not read every protocol on Base here, so a position may be missing.'); expect(text()).not.toContain('Try again');
    reads(wallet([])); expect(text()).toContain('FloFi found no position in this wallet that states this value.'); change(field('What to compare'), 'BALANCE'); expect(text()).toContain('Only the wallet this automation belongs to is read.'); expect(text()).not.toContain('Part of your wallet');
  });
  it('a position with two deposits is not offered for its APY, which it does not have, and the reason is said', () => {
    const supplied = (address: string, symbol: string, decimals: number) => row({ kind: 'SUPPLIED', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: asset(address, symbol, decimals), units: '9' });
    reads(wallet([supplied(USDC, 'USDC', 6), supplied('0x4200000000000000000000000000000000000006', 'WETH', 18)])); change(field('What to compare'), 'POSITION_APY');
    expect(values(field('Position'))).toEqual(['']); expect(text()).toContain('A position with more than one deposit has no single APY, so it is not listed.');
    change(field('What to compare'), 'LTV'); expect(values(field('Position'))).toEqual(['', 'base|Aave V3|eip155:8453:Aave V3']); reads(wallet([supplied(USDC, 'USDC', 6)])); change(field('What to compare'), 'POSITION_APY'); expect(values(field('Position'))).toHaveLength(2);
  });
  it('a small balance is not shown as none', () => {
    reads(wallet([row({ kind: 'LIQUID', asset: asset(CBBTC.mint, 'cbBTC', 8), units: '9' })])); change(field('What to compare'), 'BALANCE'); expect(text()).toContain('cbBTC (0xcb…33bf) · Base · 0.00000009 cbBTC');
  });
  it('a comparison about the EVM wallet says so under a Solana wallet, on its card and in its choice, and another can be chosen', () => {
    options = { owner: SOLANA }; draft = { ...newPredicate('c1', 'NETWORK_ALLOCATION', { network: 'base' }), value: '10' };
    const network = field('Network'); expect(values(network)).toEqual(['', 'base', 'solana']); expect(network.props.value).toBe('base'); expect(treeText(network)).toContain('Base (not this wallet’s network)');
    expect(treeText(nodes().find(node => node.props['data-issue'] === 'c1')!)).toBe('Condition: The wallet this automation belongs to does not use that network. Choose something of this wallet, or remove this condition.');
    change(network, 'solana'); expect(draft).toMatchObject({ subject: { network: 'solana' } }); expect(text()).not.toContain('not this wallet’s network'); expect(nodes().some(node => node.props['data-issue'])).toBe(false);
    draft = { ...newPredicate('c1', 'HEALTH_FACTOR', POSITION), value: '1.5' }; expect(treeText(field('Position'))).toContain('Your Aave V3 position on Base (not this wallet’s network)');
    draft = { ...newPredicate('c1', 'BALANCE', { network: 'base', address: USDC, symbol: 'USDC', decimals: 6 }), value: '1' }; expect(treeText(field('Asset'))).toContain('USDC (0x83…2913) · Base (not this wallet’s network)');
    options = {}; expect(text()).not.toContain('not this wallet’s network');
  });
  it('a search that failed, that could not be sent or that missed something is never "no market has that name"', () => {
    change(field('What to compare'), 'APY'); const say = (words: string, patch: object) => { change(field('Asset or protocol'), words); f.markets.mockReturnValue(listed({ markets: [], more: true, ...patch })); return text(); }, retry = vi.fn();
    const failed = say('morpho', { search: 'FAILED', retry }); expect(failed).toContain('None of the markets listed on Base matches that name. FloFi could not search for other markets now.'); press('Try again'); expect(retry).toHaveBeenCalledOnce();
    const missed = say('morpho', { search: 'DONE', more: false, complete: false }); expect(missed).toContain('FloFi found no market on Base with exactly that asset or protocol.'); expect(missed).toContain('A source did not answer, so a market may be missing.'); expect(() => button('Try again')).not.toThrow();
    for (const words of ['é', 'aave/usdc']) expect(say(words, { search: 'NOT_SENT' })).toContain('None of the markets listed on Base matches that name. To find others, write at least two letters or numbers, without accents or signs.');
    // Only the whole list of a network, read whole, can say that none has the name.
    for (const patch of [{ search: 'FAILED' }, { search: 'NOT_SENT' }, { search: 'DONE' }, { more: false, complete: false }]) expect(say('x', patch), JSON.stringify(patch)).not.toContain('No market on Base matches that name.');
    expect(say('x', { more: false })).toContain('No market on Base matches that name.'); expect(text()).not.toContain('Try again');
  });
  it('a list that is not whole says that others exist and how to find them', () => {
    change(field('What to compare'), 'APY'); f.markets.mockReturnValue(listed({ more: true })); expect(text()).toContain('One market on Base. There are others: write an asset or a protocol to find them.');
    f.language = 'PT'; expect(text()).toContain('Existem outros: escreva um ativo ou um protocolo para encontrá-los.'); f.language = 'EN';
    f.markets.mockReturnValue(listed({ more: true, search: 'DONE' })); expect(text()).toContain('More markets have that name than this list shows.'); f.markets.mockReturnValue(listed()); expect(text()).not.toMatch(/There are others|More markets/);
  });
  it('every asset offered for the highest APY is one a condition can name', () => {
    draft = { ...newPredicate('c1', 'APY', { kind: 'BEST_EXECUTABLE', asset: 'USDC', networks: [], except: null }), value: '5' }; const offered = values(field('Asset to deposit')) as string[];
    expect(offered).toEqual(expect.arrayContaining(['USDC', 'WETH'])); for (const name of offered) { change(field('Asset to deposit'), name); expect(checkDraft(draft, 15, TZ, NOW).ok, name).toBe(true); }
  });
  it('a new condition starts with something this deployment reads', () => {
    options = { capabilities: { ...capabilities, observable: [], tokenPrices: null, conditionMetrics: ['APY', 'HEALTH_FACTOR'] } }; draft = { ...newPredicate('c1', 'APY', { kind: 'MARKET', id: AAVE }), value: '5' };
    press('Add a condition'); expect(draft).toMatchObject({ nodes: [{ id: 'c1' }, { metric: 'APY', subject: null }] }); press('Add a group'); expect(text()).not.toContain('not read here');
  });
});

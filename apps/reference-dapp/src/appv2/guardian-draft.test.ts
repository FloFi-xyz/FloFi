// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001: the draft behind the Guardian form. What it sends is what the server reads, nothing of a saved Guardian is lost, and nothing that cannot work is offered.
import { describe, expect, it } from 'vitest';
import { GUARDIAN_METRICS, GUARDIAN_TYPES, guardianPreset, readGuardian, targetKey, type GuardianExpression } from '../automations/guardian';
import { groupGuardians, guardedPosition, walletKey } from '../domain/guardian-view';
import type { DefiPosition, PositionScan } from '../domain/defi-positions';
import { EVM_A, EVM_B, guardianRule, guardiansView, guardianView, SOL_A } from '../test-utils/guardian-fixture';
import { addCondition, assetOptions, coinsFor, conditionParts, ENTER_NUMBER, expressionOf, metricsFor, networksFor, newDraft, ownName, percentBps, readDraft, recipesFor, savedDraft, settled, typedNumber, typesFor, watchOptionsOf, withEvery, withType, type FormContext, type GuardianDraftForm } from './guardian-draft';

const asset = (symbol: string, address: string) => ({ symbol, address, decimals: 6, units: '1', valuation: null });
const row = (over: Partial<DefiPosition>): DefiPosition => ({ id: 'x', type: 'SUPPLIED', assets: [asset('USDC', '0xAbCdefabcdefabcdefabcdefabcdefabcdefabcd')], ...over });
const aave: Pick<PositionScan, 'chain' | 'protocol'> = { chain: 'eip155:8453', protocol: 'Aave V3' }, uniswap: typeof aave = { chain: 'eip155:8453', protocol: 'Uniswap V3' };
const WETH = '0x4200000000000000000000000000000000000006', USDC_BASE = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const account = watchOptionsOf(EVM_A, aave, [row({ id: 'usdc:supply' }), row({ id: 'weth:debt', type: 'VARIABLE_DEBT', assets: [asset('WETH', WETH)] })]), pool = watchOptionsOf(EVM_A, uniswap, [row({ id: '4021', type: 'LIQUIDITY', assets: [asset('WETH', WETH), asset('USDC', '0x' + 'c'.repeat(40))] })]);
const context = (over: Partial<FormContext> = {}): FormContext => ({ metrics: GUARDIAN_METRICS, wallets: [EVM_A, EVM_B, SOL_A], options: [], ...over });
const draft = (over: Partial<GuardianDraftForm> = {}, at = context(), start: Partial<Parameters<typeof newDraft>[1]> = {}) => ({ ...newDraft(at, { timezone: 'UTC', ...start }), ...over });
/** What the server would keep of it. */
const kept = (form: GuardianDraftForm, at = context()) => { const read = readDraft(form, at, 'EN'); if (!read.ok) throw Error(JSON.stringify([...read.problems]));
  const { type, mode, scope, expression, cooldownMinutes, recovery, recipe } = read.settings, stored = readGuardian({ type, mode, scope, expression, cooldownMinutes, recovery, recipe, version: 1, id: `grd_${'a'.repeat(26)}`, account: null }); if (!stored.ok) throw Error(stored.code); return { settings: read.settings, wallets: read.wallets, guardian: stored.guardian }; };

describe('what can be watched', () => {
  it('names a position and each deposit exactly as the server’s snapshot does, from the scan on screen', () => {
    expect(account.map(item => [item.types, item.scope])).toEqual([[['LENDING'], { kind: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: null }],
      [['YIELD'], { kind: 'POSITION', network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3', asset: 'base:0xabcdefabcdefabcdefabcdefabcdefabcdefabcd' }]]);
    expect(pool).toEqual([{ key: `${walletKey(EVM_A)}|${targetKey(pool[0]!.scope)}`, owner: EVM_A, label: 'WETH/USDC · Uniswap V3 · Base', types: ['LIQUIDITY', 'REWARDS'], scope: { kind: 'POSITION', network: 'base', protocol: 'Uniswap V3', positionId: 'eip155:8453:Uniswap V3:4021', asset: null } }]);
    const named = guardedPosition(EVM_A, uniswap, { id: '4021', type: 'LIQUIDITY' }); expect(pool[0]!.scope).toMatchObject({ network: named.network, protocol: named.protocol, positionId: named.positionId });
  });
  it('offers each network’s own USDC and USDT for a peg, without a snapshot too, and keeps one that was chosen before', () => {
    const keys = assetOptions('STABLECOIN', null, [EVM_A], ['base:0x' + 'd'.repeat(40)]).map(item => item.key);
    expect(keys).toContain(USDC_BASE); expect(keys).toContain('base:0x' + 'd'.repeat(40)); expect(keys.some(key => key.startsWith('solana:'))).toBe(false); expect(assetOptions('IDLE', null, [EVM_A], [])).toEqual([]);
  });
});

describe('a new Guardian', () => {
  it.each(GUARDIAN_TYPES)('%s starts from FloFi’s own preset, whole and accepted as it is', type => {
    const at = context({ wallets: [EVM_A] }), { guardian } = kept(draft({}, at, { type }), at), preset = guardianPreset(type, { aave: true });
    expect(guardian).toMatchObject({ type, mode: 'NOTIFY', recipe: null, expression: preset.expression, cooldownMinutes: preset.cooldownMinutes, recovery: preset.recovery, scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] } });
  });
  it('of one position is about that position in its own wallet, and nothing else can be sent with it', () => {
    const at = context({ options: account }), form = draft({ wallets: [walletKey(EVM_B)], networks: ['solana'] }, at, { position: account[0]! }), sent = kept(settled(form, at), at);
    expect(sent.wallets).toEqual([EVM_A]); expect(sent.guardian.scope).toEqual(account[0]!.scope); expect(sent.settings.name).toBe('Loan Guardian · Aave V3 · Base'); expect(ownName(form, at, 'PT')).toBe('Guardian de empréstimo · Aave V3 · Base');
  });
  it('says a health factor of Aave alone: with a Solana wallet beside it, it falls back to what means the same everywhere', () => {
    const one = draft({}, context({ wallets: [EVM_A] })); expect(one.conditions[0]!.metric).toBe('HEALTH_FACTOR');
    const both = settled({ ...draft(), wallets: [walletKey(EVM_A), walletKey(SOL_A)] }, context()); expect(both.conditions.map(item => item.metric)).toEqual(['LIQUIDATION_DISTANCE']); expect(metricsFor(both, context())).not.toContain('HEALTH_FACTOR');
  });
  it('offers only what the deployment reads, and an amount of units for one asset only', () => {
    const at = context({ metrics: ['LTV', 'AVAILABLE_BALANCE', 'AVAILABLE_USD'] }); expect(typesFor(at, false)).toEqual(['LENDING', 'IDLE']); expect(draft({}, at).conditions.map(item => item.metric)).toEqual(['LTV']);
    expect(metricsFor(draft({}, at, { type: 'IDLE' }), at)).toEqual(['AVAILABLE_USD']); expect(metricsFor(draft({ assets: [USDC_BASE] }, at, { type: 'IDLE' }), at)).toEqual(['AVAILABLE_BALANCE', 'AVAILABLE_USD']);
    expect(typesFor(context({ options: pool }), true)).toEqual(['LIQUIDITY', 'REWARDS']); expect(networksFor('LENDING', [EVM_A])).toEqual(['base', 'ethereum', 'arbitrum-one']); expect(networksFor('LIQUIDITY', [EVM_A, SOL_A])).toContain('robinhood');
  });
  it('offers what can be claimed, and what an opening is needed for, only where something here states it', () => {
    const of = (form: Partial<GuardianDraftForm>, at = context()) => metricsFor(draft(form, at, { type: 'LIQUIDITY' }), at).filter(metric => ['CLAIMABLE_USD', 'IMPERMANENT_LOSS', 'FEES_EARNED_USD'].includes(metric));
    // Raydium pays rewards and FloFi opens nothing there; of Uniswap it is the other way round.
    expect(of({ wallets: [walletKey(SOL_A)], protocols: ['Raydium CLMM'] })).toEqual(['CLAIMABLE_USD']); expect(of({ protocols: ['Uniswap V3'] })).toEqual(['IMPERMANENT_LOSS', 'FEES_EARNED_USD']); expect(of({ wallets: [walletKey(EVM_A)] })).toEqual(['IMPERMANENT_LOSS', 'FEES_EARNED_USD']);
    expect(of({ wallets: [walletKey(SOL_A)] })).toHaveLength(3); const at = context({ options: pool }), one = draft({}, at, { position: pool[0]! }); expect(metricsFor(one, at)).not.toContain('CLAIMABLE_USD'); expect(addCondition(one, at).conditions.at(-1)!.metric).not.toBe('CLAIMABLE_USD');
  });
  it('offers to prepare nothing where FloFi only reads: a Raydium position, or a watch of Raydium alone', () => {
    const [raydium] = watchOptionsOf(SOL_A, { chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', protocol: 'Raydium CLMM' }, [row({ id: 'nft', type: 'LIQUIDITY', assets: [asset('SOL', 'So11111111111111111111111111111111111111112')] })]), at = context({ options: [raydium!, ...pool] });
    expect(recipesFor(draft({}, at, { position: raydium! }), at)).toEqual([]); expect(recipesFor(draft({}, at, { position: pool[0]! }), at).length).toBeGreaterThan(0);
    const wide = (protocols: GuardianDraftForm['protocols']) => recipesFor(draft({ wallets: [walletKey(SOL_A)], protocols }, at, { type: 'LIQUIDITY' }), at).length > 0; expect([wide(['Raydium CLMM']), wide(['Raydium CLMM', 'Orca Whirlpools']), wide([])]).toEqual([false, true, true]);
  });
  it('another kind starts again, with nothing of the last condition or recipe in it', () => {
    const at = context({ options: pool }), form = withType({ ...draft({}, at, { position: pool[0]! }), mode: 'PREPARE' }, 'REWARDS', at); expect(form).toMatchObject({ type: 'REWARDS', position: pool[0]!.key, mode: 'NOTIFY' }); expect(form.conditions.map(item => item.metric)).toEqual(['FEES_USD']);
  });
});

describe('the condition', () => {
  const only = (over: object) => { const form = draft({}, context({ wallets: [EVM_A] })); return { ...form, conditions: [{ ...form.conditions[0]!, ...over }] }; };
  it('takes a number in either language’s decimal mark, and says which field has none', () => {
    expect(kept(only({ value: '1,8' })).guardian.expression.root).toMatchObject({ value: '1.8' }); expect(typedNumber(' 1.234,5')).toBe('1.234,5');
    for (const value of ['', 'abc', '1.234,5']) expect(readDraft(only({ value }), context(), 'EN')).toEqual({ ok: false, problems: new Map([['c1', ENTER_NUMBER]]) });
    expect(readDraft(only({ value: '5000' }), context(), 'EN')).toEqual({ ok: false, problems: new Map([['c1', 'CONDITION_THRESHOLD_INVALID']]) });
  });
  it('a rise and a fall are changes since the first check, in the direction the person chose', () => {
    expect(kept(only({ metric: 'BORROW_APY', comparison: 'RISE', value: '2' })).guardian.expression.root).toEqual({ op: 'IS', id: 'c1', metric: 'BORROW_APY', comparison: 'GT', value: '2', change: true });
    expect(kept(only({ metric: 'COLLATERAL_USD', comparison: 'FALL', value: '10' })).guardian.expression.root).toEqual({ op: 'IS', id: 'c1', metric: 'COLLATERAL_USD', comparison: 'LT', value: '-10', change: true });
    expect(readDraft(only({ metric: 'COLLATERAL_USD', comparison: 'FALL', value: '-10' }), context(), 'EN')).toMatchObject({ ok: false });
  });
  it('several comparisons hold together or one is enough, for a time that is never shorter than the interval', () => {
    let form = addCondition(draft({}, context({ wallets: [EVM_A] })), context()); expect(form.conditions).toHaveLength(2); expect(new Set(form.conditions.map(item => item.id)).size).toBe(2);
    form = withEvery({ ...form, any: true, hold: 10, conditions: form.conditions.map(item => ({ ...item, value: '1' })) }, 60); expect(form.hold).toBe(60);
    expect(kept(form).guardian.expression).toMatchObject({ checkEveryMinutes: 60, root: { op: 'SUSTAINED', minutes: 60, node: { op: 'OR', nodes: [{ id: 'c1' }, { id: 'c2' }] } } });
    for (let i = 0; i < 5; i++) form = addCondition(form, context()); expect(form.conditions).toHaveLength(4);
  });
});

describe('what it prepares', () => {
  const prepare = (over: Partial<GuardianDraftForm['recipe']>, form = draft({}, context({ wallets: [EVM_A] }))) => ({ ...form, mode: 'PREPARE' as const, recipe: { ...form.recipe, ...over } });
  it('asks for the target of a loan and never fills it in; a health factor typed for Aave is not read as a loan-to-value elsewhere', () => {
    expect(readDraft(prepare({ kind: null }), context(), 'EN')).toMatchObject({ problems: new Map([['recipe', 'GUARDIAN_RECIPE_INVALID']]) }); expect(readDraft(prepare({ kind: 'REPAY' }), context(), 'EN')).toMatchObject({ problems: new Map([['goal', ENTER_NUMBER]]) });
    const typed = prepare({ kind: 'REPAY', goal: '2' }); expect(kept(typed).guardian.recipe).toEqual({ kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } });
    expect(settled({ ...typed, wallets: [walletKey(SOL_A)] }, context()).recipe).toMatchObject({ kind: 'REPAY', metric: 'LTV', goal: '' });
  });
  it('keeps the width or takes one, within the engine’s limits of a price difference', () => {
    const at = context({ options: pool }), form = draft({}, at, { position: pool[0]! }), read = (over: Partial<GuardianDraftForm['recipe']>) => readDraft(prepare({ kind: 'REBALANCE', ...over }, form), at, 'EN');
    expect(read({})).toMatchObject({ settings: { recipe: { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 100 } } }); expect(read({ wide: true, width: '7,5', slippage: '0.5' })).toMatchObject({ settings: { recipe: { range: { kind: 'PERCENT', percent: '7.5' }, slippageBps: 50 } } });
    expect(read({ wide: true })).toMatchObject({ problems: new Map([['width', ENTER_NUMBER]]) }); expect(read({ slippage: '9' })).toMatchObject({ problems: new Map([['slippage', 'CONDITION_THRESHOLD_INVALID']]) }); expect([percentBps('1.25'), percentBps('x')]).toEqual([125, null]);
  });
  it('converts into the issuer’s own coin of each network it looks at, never into the one it watches, and moves no deposit out of a vault', () => {
    const form = settled(prepare({ kind: 'CONVERT', coin: 'USDC' }, draft({ assets: ['ethereum:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'], wallets: [walletKey(EVM_A)] }, context(), { type: 'STABLECOIN' })), context());
    expect(coinsFor(form, context())).toEqual(['USDT']); expect(kept(form).guardian.recipe).toEqual({ kind: 'CONVERT', to: { ethereum: 'ethereum:0xdac17f958d2ee523a2206206994597c13d831ec7' }, slippageBps: 100 });
    // Base has no USDT of its issuer, so a Guardian of its USDC has nothing to convert into and is not offered it.
    const alone = settled({ ...form, assets: [USDC_BASE] }, context()); expect(recipesFor(alone, context())).toEqual([]); expect(alone.recipe.kind).toBeNull();
    const vault = { ...account[1]!, key: 'v', scope: { ...account[1]!.scope, positionId: 'solana:x:jupiter-lend:JUPITER_VAULT:1' } }; expect(recipesFor({ type: 'YIELD', position: 'v', wallets: [], networks: [], assets: [] }, { options: [vault], wallets: [] })).toEqual(['WITHDRAW']);
  });
});

describe('a saved Guardian', () => {
  const entryOf = (over: Parameters<typeof guardianView>[1], type: Parameters<typeof guardianView>[0] = 'LENDING') => groupGuardians(guardiansView([guardianRule(EVM_A, 'a', guardianView(type, over)), guardianRule(EVM_B, 'b', guardianView(type, over))]))[0]!;
  const back = (entry: ReturnType<typeof entryOf>, change: (form: GuardianDraftForm) => GuardianDraftForm = form => form) => { const { draft: form } = savedDraft(entry)!, at = context({ wallets: [EVM_A, EVM_B] }), read = readDraft(settled(change(form), at), at, 'EN'); return read.ok ? read.settings : read.problems; };
  it('opened and saved without a change is exactly what it was, whatever its ids and its kind', () => {
    for (const type of GUARDIAN_TYPES) expect(back(entryOf({}, type))).toMatchObject({ name: 'My loan', type, expression: guardianPreset(type, { aave: true }).expression, timezone: 'America/Sao_Paulo', telegram: true });
    const expression: GuardianExpression = { version: 1, checkEveryMinutes: 30, root: { op: 'SUSTAINED', id: 'held', minutes: 45, node: { op: 'OR', id: 'either', nodes: [{ op: 'IS', id: 'x', metric: 'LTV', comparison: 'GTE', value: '70' }, { op: 'IS', id: 'c1', metric: 'DEBT_USD', comparison: 'GTE', value: '5', change: true }] } } };
    const recipe = { kind: 'ADD_COLLATERAL', target: { metric: 'LTV', value: '45' } } as const; expect(back(entryOf({ expression, mode: 'PREPARE', recipe }))).toMatchObject({ expression, recipe });
  });
  it('a condition written in another shape is kept whole while the rest changes', () => {
    const expression: GuardianExpression = { version: 1, checkEveryMinutes: 15, root: { op: 'NOT', id: 'n1', node: { op: 'IS', id: 'c1', metric: 'LTV', comparison: 'LT', value: '70' } } };
    expect(conditionParts(expression)).toBeNull(); expect(back(entryOf({ expression }), form => ({ ...withEvery(form, 60), named: 'Other' }))).toMatchObject({ name: 'Other', expression: { root: expression.root, checkEveryMinutes: 60 } });
    expect(expressionOf(withType({ ...savedDraft(entryOf({ expression }))!.draft, kept: null }, 'LENDING', context({ wallets: [EVM_A] }))).root).toMatchObject({ metric: 'HEALTH_FACTOR' });
  });
  it('one that a newer FloFi saved is not opened', () => expect(savedDraft({ rules: [guardianRule(EVM_A, 'a', null)] })).toBeNull());
});

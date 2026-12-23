// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P02, P04, P05, P06, P07): the workflow each recipe prepares for a loan, a deposit, a coin and an idle balance, on every network FloFi has
 * one, through the real readers, engine, editor and gates on MOCKED chains; and every reason nothing is prepared. Pools have their own suite. No network and no real key.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { GuardianRecipe } from '../automations/guardian';
import { resetNetworkCatalogs } from '../domain/asset-catalogs';
import { amountWords, GUARDIAN_PREPARE_CODES } from '../domain/guardian-prepare-text';
import { NATIVE_FEE_RESERVE } from '../domain/native-reserve';
import { lendingPositionKey } from '../domain/solana-lending-positions';
import { aaveYieldId, solanaLendingYieldId } from '../domain/yield-market';
import { PLATFORM_FEE_BPS } from '../platform-fee/policy';
import { prepareGuardianWorkflow, type GuardianPrepareResult, type GuardianPrepareSeams } from './guardian-prepare';
import { aaveWorld, assetOf, chainOf, codeOf, drawnSteps, engineWith, EVM_OWNER, figureOf, portfolioOf, prepare, registerCatalogs, reserveKey, solanaLendingWorld, type Change,
  type EvmAccount, type EvmNetwork, type PoolNetwork, type World } from './guardian-prepare.test-harness';

type Prepared = Extract<GuardianPrepareResult, { ok: true }>['value'];
const valueOf = (result: GuardianPrepareResult): Prepared => { if (!result.ok) throw new Error(result.code); return result.value; };
const choicesOf = (result: GuardianPrepareResult) => result.ok ? [] : result.choices ?? [];
const EVM = ['ethereum', 'base', 'arbitrum-one'] as const, USD = 10n ** 8n, WETH = { price: 3_000n * USD, ltv: 8_000, threshold: 8_300 }, USDC = { price: USD };
const { SOL, USDC: SOL_USDC, USDT: SOL_USDT } = SOLANA_MAINNET_TOKENS;
const LENDING_FLOW = { ethereum: 'ethereum-aave', base: 'base-aave', 'arbitrum-one': 'arbitrum-aave' } as const;
const health = (value: string): GuardianRecipe => ({ kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value } });
const ltv = (value: string, kind: 'REPAY' | 'ADD_COLLATERAL' = 'REPAY'): GuardianRecipe => ({ kind, target: { metric: 'LTV', value } });
const off = (...flows: string[]): GuardianPrepareSeams => ({ engine: engineWith(() => [], { off: flows }) });
/** 2 WETH against 3,500 USDC: a health factor of 1.42 and a loan-to-value of 58%. */
const LOAN: EvmAccount = { reserves: { WETH, USDC }, positions: { WETH: { supplied: 2n * 10n ** 18n, collateral: true, wallet: 3n * 10n ** 18n }, USDC: { debt: 3_500_000_000n, wallet: 5_000_000_000n } } };
const loanOn = (network: EvmNetwork, change: Partial<EvmAccount> = {}): World => aaveWorld({ [network]: { ...LOAN, ...change } }, { network });
beforeAll(registerCatalogs);
beforeEach(registerCatalogs);
afterEach(() => { vi.restoreAllMocks(); });
afterAll(resetNetworkCatalogs);

describe('a loan taken to its owner\'s target', () => {
  const GOALS: readonly GuardianRecipe[] = [health('2'), health('1.75'), ltv('35.5'), { kind: 'ADD_COLLATERAL', target: { metric: 'HEALTH_FACTOR', value: '2' } }, ltv('40', 'ADD_COLLATERAL')];
  it.each(EVM.flatMap(network => GOALS.map(recipe => [network, recipe] as const)))('is one step on Aave on %s, and with it the loan is there (%o)', async (network, recipe) => {
    const world = loanOn(network), result = await prepare(world, recipe), prepared = valueOf(result), repaying = recipe.kind === 'REPAY';
    const symbol = repaying ? 'USDC' : 'WETH', token = assetOf(network, symbol), { steps: [step], steps } = drawnSteps(prepared.command);
    expect(prepared).toMatchObject({ recipe: recipe.kind, owner: EVM_OWNER, network, stage: { step: 1, of: 1 } });
    expect([steps.length, step!.action, step!.chain, step!.protocols, Object.keys(step!.takes)]).toEqual([1, repaying ? 'repay' : 'supply', chainOf(network), ['aave-v3'], [token.address]]);
    const amount = step!.takes[token.address]!, held = LOAN.positions!;
    const done = { ...held, [symbol]: repaying ? { ...held.USDC, debt: held.USDC!.debt! - amount } : { ...held.WETH, supplied: held.WETH!.supplied! + amount } };
    expect(figureOf(result, 'Amount')).toMatchObject({ kind: 'EXACT', value: amountWords(amount, token) });
    expect(codeOf(await prepare(loanOn(network, { positions: done }), recipe))).toBe('GUARDIAN_PREPARE_TARGET_REACHED');
    // A hundredth less is not enough.
    const less = repaying ? { ...held, USDC: { ...held.USDC, debt: held.USDC!.debt! - amount * 99n / 100n } } : { ...held, WETH: { ...held.WETH, supplied: held.WETH!.supplied! + amount * 99n / 100n } };
    expect(codeOf(await prepare(loanOn(network, { positions: less }), recipe))).toBe('OK');
    const metric = (recipe as Extract<GuardianRecipe, { kind: 'REPAY' | 'ADD_COLLATERAL' }>).target.metric === 'LTV' ? 'Loan-to-value' : 'Health factor';
    expect(prepared.figures.map(item => [item.label.EN, item.kind])).toEqual([[`${metric} now`, 'EXACT'], [`${metric} after`, 'ESTIMATE'], ['Amount', 'EXACT'], ...repaying ? [['Debt left', 'ESTIMATE']] : []]);
    expect(prepared.limits).toEqual([...repaying ? ['GUARDIAN_LIMIT_DEBT_LEFT'] : [], 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
  });
  it('names the obligation, the vault and the market of a Solana loan', async () => {
    const kamino = solanaLendingWorld({ kamino: [{ deposits: { 'kamino-main-sol': 20_000_000_000n }, borrows: { 'kamino-main-usdc': 700_000_000n } }], usdc: 2_000_000_000n, sol: 90_000_000_000n });
    const vault = solanaLendingWorld({ vault: { collateral: 20_000_000_000n, debt: 700_000_000n }, usdc: 2_000_000_000n, sol: 90_000_000_000n });
    for (const [world, protocol, name] of [[kamino, 'kamino-lend', 'Kamino Lend'], [vault, 'jupiter-lend', 'Jupiter Lend']] as const) {
      const [positionId] = await world.keys(protocol), target = { protocol: name, positionId: positionId! }, id = positionId!.split(':').at(-1)!;
      for (const recipe of [ltv('20'), ltv('20', 'ADD_COLLATERAL')]) {
        const prepared = valueOf(await prepare(world, recipe, { target })), repaying = recipe.kind === 'REPAY', { steps: [step] } = drawnSteps(prepared.command);
        expect(prepared.command).toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: { selection: { action: repaying ? 'repay' : 'supply', protocol, market: protocol === 'jupiter-lend' ? 'jupiter-lend-vault-1' : `kamino-main-${repaying ? 'usdc' : 'sol'}` }, position: id } });
        expect([step!.protocols, Object.keys(step!.takes)]).toEqual([[protocol], [repaying ? SOL_USDC.mint : SOL.mint]]);
      }
      // A health factor is Aave's own figure, and none is made up for another protocol.
      expect(codeOf(await prepare(world, health('2'), { target }))).toBe('GUARDIAN_PREPARE_METRIC_UNSUPPORTED');
      // SOL also pays for the network: what is kept for that is not there to be added.
      const [need] = Object.values(drawnSteps(valueOf(await prepare(world, ltv('20', 'ADD_COLLATERAL'), { target })).command).steps[0]!.takes);
      const reserve = NATIVE_FEE_RESERVE['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']!;
      const holding = (units: bigint) => ({ target, seams: { balances: async () => portfolioOf(world.owner, { solana: [{ symbol: 'SOL', address: null, decimals: 9, units }] }) } });
      expect(codeOf(await prepare(world, ltv('20', 'ADD_COLLATERAL'), holding(need! + reserve)))).toBe('OK');
      expect(codeOf(await prepare(world, ltv('20', 'ADD_COLLATERAL'), holding(need! + reserve - 1n)))).toBe('GUARDIAN_PREPARE_WALLET_SHORT');
    }
  });
  it('says what is missing when the wallet cannot pay, and finds the money nowhere else', async () => {
    const world = loanOn('base', { positions: { ...LOAN.positions, USDC: { debt: 3_500_000_000n, wallet: 10_000_000n } } }), short = await prepare(world, health('2'));
    expect(codeOf(short)).toBe('GUARDIAN_PREPARE_WALLET_SHORT');
    const words = ['Needed', 'In the wallet', 'Missing'].map(label => figureOf(short, label)!);
    expect(words.map(item => [item.kind, item.value.EN])).toEqual([['EXACT', '≈ 1,010.25 USDC'], ['EXACT', '10 USDC'], ['EXACT', '≈ 1,000.25 USDC']]);
    expect(choicesOf(short)).toEqual([]);
  });
  it('picks nothing for its owner: one that can do it is used, several are choices', async () => {
    const reserves = { WETH, USDC, GHO: { price: USD } };
    const debts = (usdc: bigint, gho: bigint): EvmAccount => ({ reserves, positions: { WETH: { supplied: 2n * 10n ** 18n, collateral: true }, USDC: { debt: 1_800_000_000n, wallet: usdc }, GHO: { debt: 1_700n * 10n ** 18n, wallet: gho } } });
    const world = (usdc: bigint, gho: bigint) => aaveWorld({ base: debts(usdc, gho) }, { network: 'base' }), many = 5_000n, both = await prepare(world(many * 10n ** 6n, many * 10n ** 18n), health('1.8'));
    expect(codeOf(both)).toBe('GUARDIAN_PREPARE_CHOOSE_ASSET');
    expect(choicesOf(both).map(choice => [choice.asset, choice.market, choice.label.EN])).toEqual(expect.arrayContaining([[reserveKey('base', 'USDC'), null, 'USDC'], [reserveKey('base', 'GHO'), null, 'GHO']]));
    for (const choice of choicesOf(both)) {
      const prepared = valueOf(await prepare(world(many * 10n ** 6n, many * 10n ** 18n), health('1.8'), { target: { asset: choice.asset! } })), { steps: [step] } = drawnSteps(prepared.command);
      expect(`base:${Object.keys(step!.takes)[0]}`).toBe(choice.asset);
      expect(choice.detail).toEqual(prepared.figures.find(item => item.label.EN === 'Amount')!.value);
    }
    // Only one of them can be paid: then there is nothing to ask.
    expect(Object.keys(drawnSteps(valueOf(await prepare(world(0n, many * 10n ** 18n), health('1.8'))).command).steps[0]!.takes)).toEqual([assetKeyAddress('base', 'GHO')]);
    const none = await prepare(world(1n, 1n), health('1.8'));
    expect([codeOf(none), choicesOf(none).length, none.ok ? 0 : none.figures!.length]).toEqual(['GUARDIAN_PREPARE_WALLET_SHORT', 2, 6]);
    // Neither debt alone is enough for a higher target, and nothing is spread over both in silence.
    expect(codeOf(await prepare(world(many * 10n ** 6n, many * 10n ** 18n), health('6')))).toBe('GUARDIAN_PREPARE_TARGET_UNREACHABLE');
    expect(codeOf(await prepare(world(many * 10n ** 6n, many * 10n ** 18n), health('1.8'), { target: { asset: reserveKey('base', 'WETH') } }))).toBe('GUARDIAN_PREPARE_TARGET_UNREACHABLE');
  });
  it('hands over what FloFi\'s fee takes too, so that what arrives is enough', async () => {
    const recipe = ltv('40', 'ADD_COLLATERAL'), world = loanOn('base'), free = drawnSteps(valueOf(await prepare(world, recipe)).command).steps[0]!.takes;
    const result = await prepare(world, recipe, { seams: { feeCollected: true } }), paid = drawnSteps(valueOf(result).command).steps[0]!.takes;
    const [net, gross] = [Object.values(free)[0]!, Object.values(paid)[0]!], fee = gross * BigInt(PLATFORM_FEE_BPS) / 10_000n;
    expect([gross - fee >= net, (gross - 1n) - (gross - 1n) * BigInt(PLATFORM_FEE_BPS) / 10_000n < net]).toEqual([true, true]);
    expect(figureOf(result, 'FloFi fee')).toMatchObject({ kind: 'EXACT', value: amountWords(fee, assetOf('base', 'WETH')) });
    // A repayment has none.
    expect(figureOf(await prepare(world, health('2'), { seams: { feeCollected: true } }), 'FloFi fee')).toBeNull();
  });
  it('adds and shows no fee where the flow that runs the step takes none', async () => {
    const collected = { seams: { feeCollected: true } }, world = solanaLendingWorld({ vault: { collateral: 20_000_000_000n, debt: 700_000_000n } }), [positionId] = await world.keys('jupiter-lend'), target = { protocol: 'Jupiter Lend', positionId: positionId! };
    const more = ltv('20', 'ADD_COLLATERAL'), balances = async () => portfolioOf(world.owner, { solana: [{ symbol: 'SOL', address: null, decimals: 9, units: 10n ** 12n }] });
    const free = await prepare(world, more, { target, seams: { balances } }), charged = await prepare(world, more, { target, seams: { balances, feeCollected: true } });
    expect(drawnSteps(valueOf(charged).command).steps[0]!.takes).toEqual(drawnSteps(valueOf(free).command).steps[0]!.takes);
    expect([figureOf(charged, 'FloFi fee'), figureOf(charged, 'Amount')]).toEqual([null, figureOf(free, 'Amount')]);
    // Nor a workflow with a bridge, nor a swap on Robinhood Chain.
    const across = aaveWorld({ base: { reserves: { USDC }, positions: { USDC: { wallet: 700_000_000n } } }, 'arbitrum-one': { reserves: { USDC } } }, { network: 'base', protocol: null, positionId: null, asset: reserveKey('base', 'USDC') });
    expect(figureOf(await prepare(across, { kind: 'SUPPLY', keep: '0' }, { ...collected, market: aaveYieldId('arbitrum-one', assetKeyAddress('arbitrum-one', 'USDC')) }), 'FloFi fee')).toBeNull();
    for (const [network, fee] of [['robinhood', false], ['base', true]] as const) {
      const [from, to] = network === 'base' ? ['DAI', 'USDC'] as const : ['USDG', 'WETH'] as const, token = assetOf(network, from), holding = { balances: async () => portfolioOf(EVM_OWNER, { [network]: [{ ...token, units: 10n ** BigInt(token.decimals + 3) }] }), feeCollected: true };
      const result = await prepare(across, { kind: 'CONVERT', to: { [network]: `${network}:${assetOf(network, to).address}` }, slippageBps: 50 }, { target: { network, asset: `${network}:${token.address}` }, seams: holding });
      expect([codeOf(result), figureOf(result, 'FloFi fee') !== null], network).toEqual(['OK', fee]);
    }
  });
  it('is worked out from the account as it is now, never from one read before the owner asked', async () => {
    const world = loanOn('base'), asked: unknown[] = [], { aave, ...seams } = world.seams;
    vi.stubGlobal('fetch', async (url: string | URL, init: { readonly body: string }) => { asked.push([new URL(url).pathname.split('/').slice(-2).join('/'), (JSON.parse(init.body) as { args: unknown }).args]);
      return Response.json({ ok: true, value: (await aave!('eip155:8453', EVM_OWNER.address) as { value: unknown }).value }); });
    const result = await prepareGuardianWorkflow({ owner: world.owner, recipe: health('2'), target: world.target, now: world.now(), env: { API_BASE_URL: 'https://api.flofi.example/', API_AUTH_TOKEN: 'token' } }, seams);
    vi.unstubAllGlobals();
    expect([codeOf(result), asked]).toEqual(['OK', [[expect.stringContaining('reserves'), ['eip155:8453', EVM_OWNER.address, true]]]]);
  });
  it('is refused, with its reason, when there is no debt, no need, no way, or no whole account', async () => {
    const asked = async (world: World, recipe: GuardianRecipe = health('2'), change: Change = {}) => codeOf(await prepare(world, recipe, change));
    expect(await asked(loanOn('base', { positions: { WETH: { supplied: 10n ** 18n, collateral: true } } }))).toBe('GUARDIAN_PREPARE_NO_DEBT');
    expect(await asked(loanOn('base'), health('1.4'))).toBe('GUARDIAN_PREPARE_TARGET_REACHED');
    expect(await asked(loanOn('base'), ltv('60'))).toBe('GUARDIAN_PREPARE_TARGET_REACHED');
    expect(await asked(loanOn('base'), ltv('0.0000001'))).toBe('GUARDIAN_PREPARE_TARGET_UNREACHABLE');
    expect(await asked(loanOn('base'), ltv('nothing'))).toBe('GUARDIAN_PREPARE_GOAL_INVALID');
    expect(await asked(loanOn('base', { eMode: 1n }))).toBe('GUARDIAN_PREPARE_EMODE');
    expect(await asked(loanOn('base', { eMode: null }))).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
    expect(await asked(loanOn('base', { positions: {} }))).toBe('GUARDIAN_PREPARE_POSITION_NOT_FOUND');
    expect(await asked(loanOn('base'), health('2'), { seams: { aave: async () => ({ ok: false, code: 'SUPPLY_RPC_RATE_LIMITED' }) } })).toBe('GUARDIAN_PREPARE_BUSY');
    expect(await asked(loanOn('base'), health('2'), { seams: { aave: async () => ({ ok: false, code: 'BASE_MAINNET_NOT_ENABLED' }) } })).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    expect(await asked(loanOn('base'), health('2'), { seams: { aave: async () => ({ ok: false, code: 'SUPPLY_SERVICE_UNAVAILABLE' }) } })).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
    for (const network of EVM) expect(await asked(loanOn(network), health('2'), { seams: off(LENDING_FLOW[network]) })).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    for (const target of [{ positionId: 'eip155:1:Aave V3' }, { protocol: 'Compound' }, { protocol: null }, { network: 'solana' }]) expect(await asked(loanOn('base'), health('2'), { target }), JSON.stringify(target)).toBe('GUARDIAN_PREPARE_TARGET_INVALID');
    // Whoever the owner is comes from the caller's proof, and the market is asked about that wallet alone.
    const aave = vi.fn(loanOn('base').seams.aave!);
    await prepare(loanOn('base'), health('2'), { owner: { namespace: 'eip155', address: EVM_OWNER.address.toUpperCase().replace('0X', '0x') }, seams: { aave } });
    expect(aave.mock.calls).toEqual([['eip155:8453', EVM_OWNER.address]]);
  });
  it('is refused for a Solana position that was liquidated, cannot be managed, is not there or was not read', async () => {
    const world = solanaLendingWorld({ vault: { collateral: 20_000_000_000n, debt: 700_000_000n } }), [positionId] = await world.keys('jupiter-lend');
    const target = { protocol: 'Jupiter Lend', positionId: positionId! }, scan = await world.scan('jupiter-lend'), { ref } = scan.positions[0]!.lending!;
    const from = async (change: object) => codeOf(await prepare(world, ltv('20'), { target, seams: { positions: async () => [{ ...scan, ...change }] } }));
    expect(lendingPositionKey(ref)).toBe(positionId);
    expect(await from({ positions: [], status: 'PARTIAL', liquidated: [positionId] })).toBe('GUARDIAN_PREPARE_POSITION_LIQUIDATED');
    // This flow can simulate while an owner's wallet may not execute yet: that is not enough.
    const funded: GuardianPrepareSeams = { balances: async () => portfolioOf(world.owner, { solana: [{ symbol: 'USDC', address: SOL_USDC.mint, decimals: 6, units: 10n ** 10n }] }) };
    expect(codeOf(await prepare(world, ltv('20'), { target, seams: funded }))).toBe('OK');
    expect(codeOf(await prepare(world, ltv('20'), { target, seams: { ...funded, engine: engineWith(() => [], { execution: false }) } }))).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    expect(await from({ positions: [] })).toBe('GUARDIAN_PREPARE_POSITION_NOT_FOUND');
    expect(await from({ positions: [], status: 'PARTIAL' })).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
    expect(await from({ positions: scan.positions.map(item => ({ ...item, lending: { ...item.lending!, manageable: false, readOnly: 'NOT_MANAGEABLE' } })) })).toBe('GUARDIAN_PREPARE_POSITION_READ_ONLY');
    expect(codeOf(await prepare(world, ltv('20'), { target, seams: { solanaMarkets: async () => { throw new Error('rpc'); } } }))).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
    expect(codeOf(await prepare(world, ltv('20'), { target, seams: { balances: async () => { throw new Error('rpc'); } } }))).toBe('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
    expect(codeOf(await prepare(world, ltv('20'), { target, seams: { balances: async () => portfolioOf(world.owner, { solana: [] }, ['solana']) } }))).toBe('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
  });
});
/** A reserve's own address, as a step names it. */
const assetKeyAddress = (network: EvmNetwork, symbol: string) => reserveKey(network, symbol).split(':')[1]!;

describe('a withdrawal', () => {
  it.each(EVM)('takes all of a deposit that backs nothing out of Aave on %s, but for the trace its rounding leaves', async network => {
    const world = aaveWorld({ [network]: { reserves: { USDC }, positions: { USDC: { supplied: 1_000_000_000n } } } }, { network });
    const prepared = valueOf(await prepare(world, { kind: 'WITHDRAW' })), { steps } = drawnSteps(prepared.command);
    expect(steps.map(step => [step.action, step.chain, step.takes])).toEqual([['withdraw', chainOf(network), { [assetKeyAddress(network, 'USDC')]: 999_999_990n }]]);
    expect(prepared.limits).toEqual(['GUARDIAN_LIMIT_DUST', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
    expect(prepared.figures.map(item => item.label.EN)).toEqual(['Amount']);
  });
  it('takes everything out of a Solana deposit in one instruction', async () => {
    const world = solanaLendingWorld({ kamino: [{ deposits: { 'kamino-main-sol': 3_000_000_000n } }], earn: { 'jupiter-lend-earn-usdt': 500_000_000n }, vault: { collateral: 2_000_000_000n, debt: 0n } });
    const [obligation] = await world.keys('kamino-lend'), others = await world.keys('jupiter-lend'), of = (kind: string) => others.find(key => key.includes(`:${kind}:`))!;
    for (const [protocol, positionId, market, position] of [['Kamino Lend', obligation!, 'kamino-main-sol', true], ['Jupiter Lend', of('JUPITER_EARN'), 'jupiter-lend-earn-usdt', false], ['Jupiter Lend', of('JUPITER_VAULT'), 'jupiter-lend-vault-1', true]] as const) {
      const prepared = valueOf(await prepare(world, { kind: 'WITHDRAW' }, { target: { protocol, positionId } }));
      expect(prepared.command).toMatchObject({ input: { selection: { action: 'withdraw', market }, amountMode: 'FULL', ...position ? { position: positionId.split(':').at(-1) } : {} } });
      expect(prepared.limits).toEqual(['GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
    }
  });
  it('leaves behind what the loan needs for FloFi\'s margin, and takes nothing when the loan has none to spare', async () => {
    const world = loanOn('base', { positions: { WETH: { supplied: 4n * 10n ** 18n, collateral: true }, USDC: { debt: 2_000_000_000n } } });
    const result = await prepare(world, { kind: 'WITHDRAW' }), amount = drawnSteps(valueOf(result).command).steps[0]!.takes[assetKeyAddress('base', 'WETH')]!;
    expect(valueOf(result).limits).toEqual(['GUARDIAN_LIMIT_MARGIN_KEPT', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
    expect(figureOf(result, 'Deposit left')).toMatchObject({ kind: 'ESTIMATE', value: amountWords(4n * 10n ** 18n - amount, assetOf('base', 'WETH')) });
    // What stays is worth, at the liquidation threshold, at least twice the debt.
    expect((4n * 10n ** 18n - amount) * 3_000n * 8_300n / 10_000n).toBeGreaterThanOrEqual(2n * 2_000n * 10n ** 18n);
    expect(codeOf(await prepare(loanOn('base'), { kind: 'WITHDRAW' }))).toBe('GUARDIAN_PREPARE_WITHDRAW_MARGIN');
  });
  it('asks which one when there are several, by whichever name SOL has', async () => {
    const world = solanaLendingWorld({ kamino: [{ deposits: { 'kamino-main-sol': 3_000_000_000n, 'kamino-main-usdc': 40_000_000n } }] }), [positionId] = await world.keys('kamino-lend');
    const target = { protocol: 'Kamino Lend', positionId: positionId! }, asked = await prepare(world, { kind: 'WITHDRAW' }, { target });
    expect(codeOf(asked)).toBe('GUARDIAN_PREPARE_CHOOSE_ASSET');
    expect(choicesOf(asked).map(choice => choice.asset).sort()).toEqual([`solana:${SOL_USDC.mint}`, `solana:${SOL.mint}`].sort());
    for (const asset of ['solana:native', `solana:${SOL.mint}`]) expect(drawnSteps(valueOf(await prepare(world, { kind: 'WITHDRAW' }, { target: { ...target, asset } })).command).steps[0]!.takes, asset).toEqual({ [SOL.mint]: expect.any(BigInt) });
    expect(codeOf(await prepare(world, { kind: 'WITHDRAW' }, { target: { ...target, asset: `solana:${SOL_USDT.mint}` } }))).toBe('GUARDIAN_PREPARE_NOTHING_TO_WITHDRAW');
  });
  it('takes only what the market can pay, and says so', async () => {
    const world = (liquidity: bigint) => aaveWorld({ base: { reserves: { USDC: { ...USDC, liquidity } }, positions: { USDC: { supplied: 1_000_000_000n } } } }, { network: 'base' });
    const part = valueOf(await prepare(world(400_000_000n), { kind: 'WITHDRAW' }));
    expect(drawnSteps(part.command).steps[0]!.takes).toEqual({ [assetKeyAddress('base', 'USDC')]: 400_000_000n });
    expect([part.limits, part.figures.map(item => item.label.EN)]).toEqual([['GUARDIAN_LIMIT_MARKET_LIQUIDITY', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE'], ['Amount', 'Deposit left']]);
    expect(codeOf(await prepare(world(0n), { kind: 'WITHDRAW' }))).toBe('GUARDIAN_PREPARE_MARKET_EMPTY');
    expect(codeOf(await prepare(aaveWorld({ base: { reserves: { USDC }, positions: { USDC: { supplied: 9n } } } }, { network: 'base' }), { kind: 'WITHDRAW' }))).toBe('GUARDIAN_PREPARE_NOTHING_TO_WITHDRAW');
  });
});

describe('a coin converted to its owner\'s own', () => {
  const convert = (network: string, to: string, slippageBps = 50): GuardianRecipe => ({ kind: 'CONVERT', to: { [network]: to }, slippageBps });
  const coin = (asset: string) => ({ protocol: null, positionId: null, asset });
  const holding = (network: PoolNetwork, symbol: string, units: bigint, partial = false): World => { const world = aaveWorld({}, { network: 'base' }), token = assetOf(network, symbol);
    return { ...world, target: { network, ...coin(`${network}:${token.address}`) }, seams: { ...world.seams, balances: async owner => portfolioOf(owner, { [network]: [{ symbol: 'ETH', address: null, decimals: 18, units: 10n ** 17n }, { ...token, units }] }, partial ? [network] : []) } }; };
  it.each([['ethereum', 'USDC', 'WETH'], ['base', 'USDbC', 'USDC'], ['base', 'DAI', 'USDC'], ['arbitrum-one', 'USDC.e', 'USDC'], ['arbitrum-one', 'DAI', 'USDC'], ['robinhood', 'USDG', 'WETH']] as const)('is one swap of all the wallet has of it on %s (%s to %s)', async (network, from, to) => {
    const token = assetOf(network, from), units = 1_234_567n * 10n ** BigInt(token.decimals) / 1_000n + 1n;
    const result = await prepare(holding(network, from, units), convert(network, `${network}:${assetOf(network, to).address}`, 30)), prepared = valueOf(result);
    const { steps } = drawnSteps(prepared.command);
    expect(steps.map(step => [step.action, step.chain, step.protocols, step.takes])).toEqual([['asset.swap.exact-input', chainOf(network), ['uniswap'], { [token.address]: units }]]);
    expect(prepared.limits).toEqual(['GUARDIAN_LIMIT_SWAP_AT_SIMULATE', 'GUARDIAN_LIMIT_OTHER_POSITION_ASSETS', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
    expect([figureOf(result, 'Amount')!.value, figureOf(result, 'Max price difference')!.value]).toEqual([amountWords(units, token), { EN: '0.3%', PT: '0,3%' }]);
  });
  it('leaves what an issuer froze where it is, on Solana', async () => {
    const world = solanaLendingWorld({});
    const wallet = (units: bigint, frozen: bigint) => ({ target: coin(`solana:${SOL_USDT.mint}`), seams: { balances: async () => portfolioOf(world.owner, { solana: [{ symbol: 'USDT', address: SOL_USDT.mint, decimals: 6, units, frozen }] }) } });
    const recipe = convert('solana', `solana:${SOL_USDC.mint}`);
    const { steps } = drawnSteps(valueOf(await prepare(world, recipe, wallet(900_000_000n, 100_000_000n))).command);
    expect(steps.map(step => [step.protocols, step.takes])).toEqual([[['jupiter'], { [SOL_USDT.mint]: 800_000_000n }]]);
    expect(codeOf(await prepare(world, recipe, wallet(5n, 5n)))).toBe('GUARDIAN_PREPARE_NOTHING_HELD');
    // The owner's coin can be SOL itself. What cannot be spent as a coin is wrapped SOL in an account of its own.
    expect(codeOf(await prepare(world, convert('solana', 'solana:native'), wallet(900_000_000n, 0n)))).toBe('OK');
    expect(codeOf(await prepare(world, convert('solana', `solana:${SOL.mint}`), wallet(900_000_000n, 0n)))).toBe('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
  });
  it('is refused when there is none, nowhere to go, or no way FloFi can build', async () => {
    const usdc = `base:${assetOf('base', 'USDC').address}`;
    const asked = async (world: World, recipe: GuardianRecipe, change: Change = {}) => codeOf(await prepare(world, recipe, change));
    const dai = holding('base', 'DAI', 10n ** 20n);
    expect(await asked(dai, convert('base', usdc))).toBe('OK');
    expect(await asked(holding('base', 'DAI', 0n), convert('base', usdc))).toBe('GUARDIAN_PREPARE_NOTHING_HELD');
    expect(await asked(holding('base', 'DAI', 0n, true), convert('base', usdc))).toBe('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
    expect(await asked(dai, convert('ethereum', usdc))).toBe('GUARDIAN_PREPARE_DESTINATION_MISSING');
    expect(await asked(holding('base', 'USDC', 10n ** 9n), convert('base', usdc))).toBe('GUARDIAN_PREPARE_SAME_ASSET');
    expect(await asked(dai, convert('base', 'base:native'))).toBe('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
    expect(await asked(dai, convert('base', `base:0x${'9'.repeat(40)}`))).toBe('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
    expect(await asked(dai, convert('base', usdc), { target: { asset: 'base:native' } })).toBe('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
    expect(await asked(dai, convert('base', usdc), { target: { asset: null } })).toBe('GUARDIAN_PREPARE_TARGET_INVALID');
    expect(await asked(dai, convert('base', usdc), { target: { asset: `ethereum:${assetOf('ethereum', 'USDC').address}` } })).toBe('GUARDIAN_PREPARE_TARGET_INVALID');
    expect(await asked(dai, convert('base', usdc), { seams: off('base-swap') })).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    // Registered as a pegged coin, and not a token this network's list lets a workflow name.
    const gho = { ...dai, target: { network: 'base', ...coin(reserveKey('base', 'GHO')) }, seams: { ...dai.seams, balances: async () => portfolioOf(EVM_OWNER, { base: [{ symbol: 'GHO', address: assetKeyAddress('base', 'GHO'), decimals: 18, units: 10n ** 20n }] }) } } as World;
    expect(await asked(gho, convert('base', usdc))).toBe('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
    expect(await asked(gho, convert('base', usdc), { seams: { prepareCatalogs: async () => false } })).toBe('GUARDIAN_PREPARE_CATALOG_UNAVAILABLE');
  });
});

describe('a deposit moved to another market', () => {
  const MIGRATE: GuardianRecipe = { kind: 'MIGRATE' };
  it('goes from Kamino to Jupiter Lend and back, paid by exactly what comes out', async () => {
    const world = solanaLendingWorld({ kamino: [{ deposits: { 'kamino-main-usdc': 900_000_000n } }], earn: { 'jupiter-lend-earn-sol': 2_000_000_000n } });
    const [obligation] = await world.keys('kamino-lend'), [earn] = await world.keys('jupiter-lend');
    for (const [protocol, positionId, mint, from, to] of [['Kamino Lend', obligation!, SOL_USDC.mint, 'kamino-lend', 'jupiter-lend'], ['Jupiter Lend', earn!, SOL.mint, 'jupiter-lend', 'kamino-lend']] as const) {
      // Kamino holds a USDC deposit of this wallet, so what arrives there joins that same position.
      const result = await prepare(world, MIGRATE, { target: { protocol, positionId, asset: `solana:${mint}` } }), prepared = valueOf(result), { steps, paidBy } = drawnSteps(prepared.command);
      expect([prepared.command.type, steps.map(step => [step.action, ...step.protocols])]).toEqual(['ADD_SEQUENCE', [['withdraw', from], ['supply', to]]]);
      expect([paidBy, steps[1]!.takes]).toEqual([[[1, 0]], steps[0]!.takes]);
      expect(prepared.figures.map(item => [item.label.EN, item.kind])).toEqual([['Amount', 'EXACT'], ['APY now', 'EXACT'], ['APY there', 'EXACT']]);
      expect(prepared.limits).toEqual(['GUARDIAN_LIMIT_RATE_CHANGES', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
      if (to === 'kamino-lend') expect(prepared.command).toMatchObject({ steps: [{}, { input: { position: obligation!.split(':').at(-1) } }] });
    }
  });
  it('crosses a bridge between Aave markets only when its owner chose the market', async () => {
    const world = aaveWorld({ base: { reserves: { USDC }, positions: { USDC: { supplied: 1_000_000_000n } } }, 'arbitrum-one': { reserves: { USDC: { ...USDC, apy: 5n } } }, ethereum: { reserves: { USDC: { ...USDC, apy: 2n } } } }, { network: 'base', asset: reserveKey('base', 'USDC') });
    const asked = await prepare(world, MIGRATE);
    expect(codeOf(asked)).toBe('GUARDIAN_PREPARE_CHOOSE_MARKET');
    expect(choicesOf(asked).map(choice => [choice.market, choice.asset, choice.label.EN, choice.detail!.PT])).toEqual(expect.arrayContaining([[aaveYieldId('arbitrum-one', assetKeyAddress('arbitrum-one', 'USDC')), null, 'Aave V3 (Arbitrum One)', '5,1271%'], [aaveYieldId('ethereum', assetKeyAddress('ethereum', 'USDC')), null, 'Aave V3 (Ethereum)', expect.stringMatching(/^2,/)]]));
    for (const network of ['arbitrum-one', 'ethereum'] as const) {
      const prepared = valueOf(await prepare(world, MIGRATE, { market: aaveYieldId(network, assetKeyAddress(network, 'USDC')) })), { steps, paidBy } = drawnSteps(prepared.command);
      expect(steps.map(step => [step.action, step.chain, step.takes])).toEqual([['withdraw', 'eip155:8453', { [assetKeyAddress('base', 'USDC')]: 999_999_990n }], ['asset.bridge', 'eip155:8453', { [assetKeyAddress('base', 'USDC')]: 999_999_990n }],
        ['supply', chainOf(network), { [assetKeyAddress(network, 'USDC')]: 999_999_990n }]]);
      expect(paidBy).toEqual([[1, 0], [2, 1]]);
      expect(prepared.limits).toEqual(['GUARDIAN_LIMIT_DUST', 'GUARDIAN_LIMIT_BRIDGE', 'GUARDIAN_LIMIT_RATE_CHANGES', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
      expect(prepared.steps[1]!.PT).toMatch(/^Levar ≈ 1\.000 USDC de Base para (?:Arbitrum One|Ethereum)$/);
    }
    expect(codeOf(await prepare(world, MIGRATE, { market: aaveYieldId('ethereum', assetKeyAddress('ethereum', 'USDC')), seams: off('crosschain-universal', 'crosschain-router', 'base-to-ethereum', 'crosschain-router-base-to-ethereum') }))).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
  });
  it('says when a loan in the new market will also rest on it, and is refused from or into an E-Mode account', async () => {
    const into = (change: Partial<EvmAccount>) => aaveWorld({ base: { reserves: { USDC }, positions: { USDC: { supplied: 1_000_000_000n } } }, 'arbitrum-one': { ...LOAN, ...change } }, { network: 'base', asset: reserveKey('base', 'USDC') });
    const market = aaveYieldId('arbitrum-one', assetKeyAddress('arbitrum-one', 'USDC'));
    expect(valueOf(await prepare(into({}), MIGRATE, { market })).limits).toContain('GUARDIAN_LIMIT_BACKS_LOAN');
    expect(valueOf(await prepare(into({ positions: {} }), MIGRATE, { market })).limits).not.toContain('GUARDIAN_LIMIT_BACKS_LOAN');
    expect(codeOf(await prepare(into({ eMode: 1n }), MIGRATE, { market }))).toBe('GUARDIAN_PREPARE_EMODE');
    const full = { reserves: { WETH, USDC: { ...USDC, supplyCap: 1_001_000n, scaledSupply: 1_000_500n * 10n ** 6n } }, positions: {} };
    expect(codeOf(await prepare(into(full), MIGRATE, { market }))).toBe('GUARDIAN_PREPARE_MARKET_CLOSED');
    expect(codeOf(await prepare(into({ reserves: { WETH, USDC: { ...USDC, frozen: true } }, positions: {} }), MIGRATE, { market }))).toBe('GUARDIAN_PREPARE_MARKET_CLOSED');
  });
  it('joins the one position the wallet has on Kamino, and is refused when that is not one FloFi can name', async () => {
    const world = solanaLendingWorld({ earn: { 'jupiter-lend-earn-usdc': 500_000_000n }, kamino: [{ deposits: { 'kamino-main-sol': 9_000_000_000n }, borrows: { 'kamino-main-usdt': 60_000_000n } }] });
    const [positionId] = await world.keys('jupiter-lend'), change = { target: { protocol: 'Jupiter Lend', positionId: positionId!, asset: `solana:${SOL_USDC.mint}` } };
    expect(valueOf(await prepare(world, MIGRATE, change)).limits).toContain('GUARDIAN_LIMIT_BACKS_LOAN');
    const [kamino, jupiter] = await world.seams.positions!(world.owner);
    const seen = async (scan: object) => codeOf(await prepare(world, MIGRATE, { ...change, seams: { positions: async () => [{ ...kamino!, ...scan }, jupiter!] } }));
    const second = kamino!.positions.map(item => ({ ...item, lending: { ...item.lending!, ref: { ...item.lending!.ref, positionId: SOL_USDT.mint } } }));
    const as = (change_: object) => kamino!.positions.map(item => ({ ...item, lending: { ...item.lending!, ...change_ } }));
    expect(await seen({ positions: [...kamino!.positions, ...second] })).toBe('GUARDIAN_PREPARE_SEVERAL_POSITIONS');
    expect(await seen({ positions: as({ manageable: false, readOnly: 'ELEVATION_GROUP' }) })).toBe('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
    // A Multiply obligation is never the one a deposit joins; a scan that may have missed one proves nothing.
    expect(await seen({ positions: as({ manageable: false, readOnly: 'OBLIGATION_TYPE' }) })).toBe('OK');
    expect(await seen({ positions: [], status: 'PARTIAL' })).toBe('GUARDIAN_PREPARE_POSITION_UNREADABLE');
  });
  it('is refused when the deposit backs a loan, or the market is not one it can go to', async () => {
    const base = (change: Partial<EvmAccount> = {}) => aaveWorld({ base: { reserves: { USDC, WETH, cbBTC: { price: 90_000n * USD } }, positions: { USDC: { supplied: 1_000_000_000n } }, ...change } }, { network: 'base', asset: reserveKey('base', 'USDC') });
    const asked = async (world: World, change: Change = {}) => codeOf(await prepare(world, MIGRATE, change));
    expect(await asked(loanOn('base'))).toBe('GUARDIAN_PREPARE_DEPOSIT_BACKS_DEBT');
    // The other networks of this deployment are off, so there is nowhere to go.
    expect(await asked(base())).toBe('GUARDIAN_PREPARE_NO_OTHER_MARKET');
    expect(await asked(base({ positions: { cbBTC: { supplied: 10n ** 7n } } }), { target: { asset: reserveKey('base', 'cbBTC') } })).toBe('GUARDIAN_PREPARE_NO_OTHER_MARKET');
    expect(await asked(base(), { market: aaveYieldId('base', assetKeyAddress('base', 'USDC')) })).toBe('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
    expect(await asked(base(), { market: aaveYieldId('ethereum', assetKeyAddress('ethereum', 'WETH')) })).toBe('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
    expect(await asked(base(), { market: 'anything' })).toBe('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
    expect(await asked(base(), { market: solanaLendingYieldId('kamino-main-usdc') })).toBe('GUARDIAN_PREPARE_OTHER_WALLET_NEEDED');
    expect(await asked(base(), { market: aaveYieldId('ethereum', assetKeyAddress('ethereum', 'USDC')) })).toMatch(/^GUARDIAN_PREPARE_(?:STEP_NOT_ENABLED|RATES_UNREADABLE)$/);
    const vault = solanaLendingWorld({ vault: { collateral: 2_000_000_000n, debt: 0n } }), [positionId] = await vault.keys('jupiter-lend');
    expect(await asked(vault, { target: { protocol: 'Jupiter Lend', positionId: positionId! } })).toBe('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
    const kamino = solanaLendingWorld({ kamino: [{ deposits: { 'kamino-main-usdc': 900_000_000n } }] }), [own] = await kamino.keys('kamino-lend'), target = { protocol: 'Kamino Lend', positionId: own! };
    expect(await asked(kamino, { target })).toBe('OK');
    expect(await asked(kamino, { target, seams: { yields: { ...kamino.seams.yields!, byId: async () => { throw new Error('provider'); } } } })).toBe('GUARDIAN_PREPARE_RATES_UNREADABLE');
    expect(await asked(kamino, { target, seams: off('jupiter-lend') })).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    const { markets } = await kamino.seams.solanaMarkets!(['jupiter-lend']);
    expect(await asked(kamino, { target, seams: { solanaMarkets: async protocols => protocols.includes('jupiter-lend') ? { markets: markets.map(item => ({ ...item, status: 'UNAVAILABLE' })) } : kamino.seams.solanaMarkets!(protocols) } })).toBe('GUARDIAN_PREPARE_MARKET_CLOSED');
  });
});

describe('an idle balance supplied', () => {
  const supply = (keep = '0'): GuardianRecipe => ({ kind: 'SUPPLY', keep }), idle = (asset: string) => ({ protocol: null, positionId: null, asset });
  const wallet = (network: EvmNetwork, units: bigint, change: Partial<EvmAccount> = {}) => aaveWorld({ [network]: { reserves: { USDC }, positions: { USDC: { wallet: units } }, ...change } }, { network, ...idle(reserveKey(network, 'USDC')) });
  const committed = (units: bigint, key: string): GuardianPrepareSeams => ({ commitments: async () => ({ ok: true, byAsset: new Map([[key, { units, workflows: 1 }]]) }) });
  it.each(EVM)('is what is free after what its owner keeps and what open work needs, on %s', async network => {
    const key = reserveKey(network, 'USDC'), result = await prepare(wallet(network, 1_000_000_000n), supply('250.5'), { seams: committed(100_000_000n, key) });
    const prepared = valueOf(result), { steps } = drawnSteps(prepared.command);
    expect(steps.map(step => [step.action, step.chain, step.protocols, step.takes])).toEqual([['supply', chainOf(network), ['aave-v3'], { [assetKeyAddress(network, 'USDC')]: 649_500_000n }]]);
    expect(prepared.figures.map(item => [item.label.EN, item.value.EN])).toEqual([['In the wallet', '1,000 USDC'], ['Kept by you', '250.5 USDC'], ['Needed by open workflows', '100 USDC'], ['Amount', '649.5 USDC'], ['APY there', expect.stringMatching(/^3\.[0-9]+%$/)]]);
    expect(prepared.limits).toEqual(['GUARDIAN_LIMIT_RATE_CHANGES', 'GUARDIAN_LIMIT_COSTS_AT_SIMULATE']);
  });
  it('keeps SOL for its own network, and goes to the market that pays the most FloFi can use', async () => {
    const world = solanaLendingWorld({ sol: 5_000_000_000n, usdc: 80_000_000n });
    const rates = async (symbol: string) => (await world.seams.yields!.markets({ networks: ['solana'] })).markets.filter(item => item.symbol === symbol).sort((a, b) => Number(b.apy) - Number(a.apy));
    for (const [asset, mint, amount, symbol] of [['solana:native', SOL.mint, 3_990_000_000n, 'SOL'], [`solana:${SOL_USDC.mint}`, SOL_USDC.mint, 79_000_000n, 'USDC']] as const) {
      const prepared = valueOf(await prepare(world, supply('1'), { target: idle(asset) })), [highest, other] = await rates(symbol), { steps } = drawnSteps(prepared.command);
      expect(steps.map(step => step.takes)).toEqual([{ [mint]: amount }]);
      expect(prepared.command).toMatchObject({ input: { selection: { action: 'supply', market: highest!.id.split(':').at(-1) } } });
      // Another market is used only when its owner names it.
      expect(valueOf(await prepare(world, supply('1'), { target: idle(asset), market: other!.id })).command).toMatchObject({ input: { selection: { market: other!.id.split(':').at(-1) } } });
    }
    // Not asked of open work is not nothing: it is said.
    expect(valueOf(await prepare(world, supply(), { target: idle('solana:native') })).limits[0]).toBe('GUARDIAN_LIMIT_OPEN_WORK_NOT_READ');
    expect(codeOf(await prepare(world, supply('4.99'), { target: idle('solana:native') }))).toBe('GUARDIAN_PREPARE_NOTHING_AVAILABLE');
    expect(codeOf(await prepare(world, supply('1'), { target: idle(`solana:${SOL.mint}`) }))).toBe('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
  });
  it('goes to another network through a bridge when its owner chose a market there', async () => {
    const world = aaveWorld({ base: { reserves: { USDC }, positions: { USDC: { wallet: 700_000_000n } } }, 'arbitrum-one': { reserves: { USDC: { ...USDC, apy: 6n } } } }, { network: 'base', ...idle(reserveKey('base', 'USDC')) });
    const prepared = valueOf(await prepare(world, supply(), { market: aaveYieldId('arbitrum-one', assetKeyAddress('arbitrum-one', 'USDC')) }));
    const { steps, paidBy } = drawnSteps(prepared.command);
    expect([steps.map(step => [step.action, step.chain]), paidBy]).toEqual([[['asset.bridge', 'eip155:8453'], ['supply', 'eip155:42161']], [[1, 0]]]);
    expect(prepared.limits).toContain('GUARDIAN_LIMIT_BRIDGE');
    // By itself it stays on its own network, whatever another one pays.
    expect(drawnSteps(valueOf(await prepare(world, supply())).command).steps.map(step => step.chain)).toEqual(['eip155:8453']);
  });
  it('goes to no market the owner\'s condition leaves out: the ones it counts are named when the highest is on another network', async () => {
    const usdc = (network: EvmNetwork) => aaveYieldId(network, assetKeyAddress(network, 'USDC')), at = { network: 'base', ...idle(reserveKey('base', 'USDC')) } as const;
    const world = aaveWorld({ base: { reserves: { USDC }, positions: { USDC: { wallet: 700_000_000n } } }, 'arbitrum-one': { reserves: { USDC: { ...USDC, apy: 6n } } }, ethereum: { reserves: { USDC: { ...USDC, apy: 9n } } } }, at);
    const counted = (networks: readonly string[], minTvlUsd: string | null = null) => ({ markets: [{ networks, minTvlUsd }] }), named = async (change: Change) => { const result = await prepare(world, supply(), change); return [codeOf(result), choicesOf(result).map(choice => choice.market)]; };
    // The condition held because of Arbitrum, so Base is not where it goes.
    expect(await named(counted(['arbitrum-one']))).toEqual(['GUARDIAN_PREPARE_CHOOSE_MARKET', [usdc('arbitrum-one')]]);
    expect(await named(counted(['arbitrum-one', 'base']))).toEqual(['GUARDIAN_PREPARE_CHOOSE_MARKET', [usdc('arbitrum-one'), usdc('base')]]);
    expect(await named({ ...counted(['arbitrum-one']), market: usdc('arbitrum-one') })).toEqual(['OK', []]);
    // Picking one it leaves out is refused too.
    for (const market of [usdc('base'), usdc('ethereum')]) expect(await named({ ...counted(['arbitrum-one']), market })).toEqual(['GUARDIAN_PREPARE_MARKET_UNSUPPORTED', []]);
    // Only the asset's own network, as without a condition.
    expect(await named(counted([]))).toEqual(['OK', []]);
    // Several comparisons: every network one of them names.
    expect(await named({ markets: [{ networks: [], minTvlUsd: null }, { networks: ['ethereum'], minTvlUsd: null }] })).toEqual(['GUARDIAN_PREPARE_CHOOSE_MARKET', [usdc('base'), usdc('ethereum')]]);
    // The highest is on Solana, where this wallet cannot go.
    const { seams: { yields }, now } = solanaLendingWorld({});
    expect(codeOf(await prepare({ ...world, now }, supply(), { ...counted(['solana']), seams: { yields: yields! } }))).toBe('GUARDIAN_PREPARE_OTHER_WALLET_NEEDED');
  });
  it('goes to no market smaller than the owner\'s minimum, whatever it pays', async () => {
    const world = solanaLendingWorld({ usdc: 80_000_000n }), at = { target: idle(`solana:${SOL_USDC.mint}`) }, { markets } = await world.seams.yields!.markets({ networks: ['solana'] });
    const [large, small] = markets.filter(item => item.symbol === 'USDC' && item.execution.kind === 'EXECUTABLE').sort((a, b) => Number(b.tvlUsd) - Number(a.tvlUsd)), counted = (minTvlUsd: string | null) => ({ ...at, markets: [{ networks: [], minTvlUsd }] });
    // The smaller one pays more here.
    const yields = { ...world.seams.yields!, byId: async (ids: readonly string[]) => { const read = await world.seams.yields!.byId(ids); return { ...read, markets: read.markets.map(item => item.id === small!.id ? { ...item, apy: '9' } : item) }; } }, seams = { yields };
    const goes = async (change: Change) => { const result = await prepare(world, supply(), { ...change, seams }); return result.ok ? (result.value.command as { input?: { selection: { market: string } } }).input!.selection.market : result.code; };
    const id = (item: typeof large) => item!.id.split(':').at(-1);
    expect([await goes(at), await goes(counted(null)), await goes(counted(large!.tvlUsd))]).toEqual([id(small), id(small), id(large)]);
    expect(await goes({ ...counted(large!.tvlUsd), market: small!.id })).toBe('GUARDIAN_PREPARE_MARKET_UNSUPPORTED');
    expect(await goes(counted('999999999999999'))).toBe('GUARDIAN_PREPARE_NO_MARKET');
  });
  it('says FloFi\'s fee while it is collected', async () => {
    const result = await prepare(wallet('base', 1_000_000_000n), supply(), { seams: { feeCollected: true } });
    expect(figureOf(result, 'FloFi fee')).toMatchObject({ kind: 'EXACT', value: { EN: '8 USDC', PT: '8 USDC' } });
  });
  it('is refused when nothing is free, nothing takes it, or what is needed elsewhere was not read', async () => {
    const asked = async (world: World, recipe: GuardianRecipe = supply(), change: Change = {}) => codeOf(await prepare(world, recipe, change)), key = reserveKey('base', 'USDC');
    expect(await asked(wallet('base', 0n))).toBe('GUARDIAN_PREPARE_NOTHING_AVAILABLE');
    expect(await asked(wallet('base', 100_000_000n), supply('100'))).toBe('GUARDIAN_PREPARE_NOTHING_AVAILABLE');
    // A finer amount than the token has is kept whole.
    expect(drawnSteps(valueOf(await prepare(wallet('base', 100_000_000n), supply('99.9999980000001'))).command).steps[0]!.takes).toEqual({ [assetKeyAddress('base', 'USDC')]: 1n });
    expect(await asked(wallet('base', 100_000_000n), supply(), { seams: committed(100_000_000n, key) })).toBe('GUARDIAN_PREPARE_NOTHING_AVAILABLE');
    expect(await asked(wallet('base', 100_000_000n), supply(), { seams: { commitments: async () => ({ ok: false, code: 'COMMITMENTS_UNREADABLE' }) } })).toBe('GUARDIAN_PREPARE_COMMITMENTS_UNREADABLE');
    expect(await asked(wallet('base', 100_000_000n), supply(), { seams: { commitments: async () => { throw new Error('db'); } } })).toBe('GUARDIAN_PREPARE_COMMITMENTS_UNREADABLE');
    expect(await asked(wallet('base', 100_000_000n), supply(), { target: idle('base:native') })).toBe('GUARDIAN_PREPARE_NO_MARKET');
    expect(await asked(wallet('base', 100_000_000n), supply(), { target: idle(`base:${assetOf('base', 'AERO').address}`) })).toBe('GUARDIAN_PREPARE_NO_MARKET');
    expect(await asked(wallet('base', 100_000_000n), supply(), { target: { asset: null } })).toBe('GUARDIAN_PREPARE_TARGET_INVALID');
    expect(await asked(wallet('base', 100_000_000n, { reserves: { USDC: { ...USDC, frozen: true } } }))).toBe('GUARDIAN_PREPARE_NO_MARKET');
    expect(await asked(wallet('base', 100_000_000n), supply(), { seams: off('base-aave') })).toBe('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
    expect(await asked(wallet('base', 100_000_000n), supply(), { seams: { balances: async () => { throw new Error('rpc'); } } })).toBe('GUARDIAN_PREPARE_BALANCE_UNREADABLE');
  });
});

describe('whatever goes wrong', () => {
  it('is a closed code, with nothing of what was read or thrown, and nothing in a log', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(name => vi.spyOn(console, name).mockImplementation(() => {})), secret = 'https://rpc.example/key-123 0xdeadbeef 1000.5';
    const boom = async (): Promise<never> => { throw new Error(secret); };
    const results = await Promise.all([prepare(loanOn('base'), health('2'), { seams: { aave: boom } }), prepare(loanOn('base'), health('2'), { seams: { engine: { ...engineWith(() => []), mode: boom } } }),
      prepare(loanOn('base'), { kind: 'NOTHING' } as never), prepare(loanOn('base'), health('2'), { seams: { prepareCatalogs: boom } })]);
    expect(results.map(codeOf)).toEqual(['GUARDIAN_PREPARE_UNAVAILABLE', 'GUARDIAN_PREPARE_UNAVAILABLE', 'GUARDIAN_PREPARE_UNAVAILABLE', 'OK']);
    for (const result of results) if (!result.ok) { expect(GUARDIAN_PREPARE_CODES as readonly string[]).toContain(result.code); expect(JSON.stringify(result)).not.toContain('rpc.example'); }
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});

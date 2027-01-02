// SPDX-License-Identifier: AGPL-3.0-only
/** Provider rows are in the real schema with invented figures (`test-utils/yield-provider-fixture.ts`); identities are FloFi's own registry's. */
import { readFileSync } from 'node:fs';
import { AAVE_V3_MARKETS, catalogPoolOn, ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY, parseArbitrumTokenList, SOLANA_LENDING_PROFILES } from '@defi-workflow-engine/action-registry';
import { afterEach, describe, expect, it } from 'vitest';
import { poolId, rawYieldRow, YIELD_ROWS, YIELD_TOKENS } from '../test-utils/yield-provider-fixture';
import { registerNetworkCatalog, resetNetworkCatalogs } from './asset-catalogs';
import { parseLocalCommand } from './commands';
import { BASE_CONTEXT } from './copilot-test-fixtures';
import { initialEditor } from './editor';
import { networkIdentity } from './network-registry';
import { aaveLendingSentence } from './supply-authoring';
import { aaveSupplyExecution, collateralOnly, executionOf, identifyYieldRow, identifyYieldRows, knownYieldMarketId, marketOfProviderRow, solanaSupplyExecution, yieldRequestWithAmounts, yieldTokenOf } from './yield-execution';
import { aaveYieldId, parseProviderRow, solanaLendingYieldId, type ProviderYieldRow, type YieldExecution } from './yield-market';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

const NOW = Date.parse('2026-12-23T12:00:00.000Z'), OWNER = '0x1111111111111111111111111111111111111111';
const row = (raw: Record<string, unknown>) => parseProviderRow(raw, NOW) as ProviderYieldRow;
const parse = (text: string) => parseLocalCommand(text, initialEditor().workflow, BASE_CONTEXT, OWNER);
const research = (reason: string) => ({ kind: 'RESEARCH_ONLY', reason });
afterEach(resetNetworkCatalogs);

describe('a provider row is a FloFi market only by exact identity', () => {
  it('proves the Aave Core reserve by its note, address and symbol', () => {
    expect(identifyYieldRow(row(YIELD_ROWS.aaveBaseUsdc))).toEqual({ id: aaveYieldId('base', YIELD_TOKENS.baseUsdc), address: AAVE_V3_MARKETS.find(market => market.network === 'Base')!.pool,
      execution: { kind: 'EXECUTABLE', action: 'supply', network: 'base', asset: 'USDC', protocol: 'aave-v3', market: null, request: 'Supply USDC to Aave on Base' } });
    // The provider writes USDT0 for Arbitrum's USDT and plain USDC for bridged USDC.e: the address decides which reserve it is.
    expect(executionOf(row(YIELD_ROWS.aaveArbitrumUsdt))).toMatchObject({ kind: 'EXECUTABLE', asset: 'USDT', request: 'Supply USDT to Aave on Arbitrum One' });
    expect(executionOf(row(YIELD_ROWS.aaveArbitrumUsdce))).toMatchObject({ kind: 'EXECUTABLE', asset: 'USDC.e' });
  });
  it('never takes another Aave instance, or a wrapper that lists the reserve\'s asset, for the Core reserve', () => {
    expect(executionOf(row(YIELD_ROWS.aaveUmbrella))).toEqual(research('MARKET_NOT_REGISTERED'));
    expect(executionOf(row(YIELD_ROWS.aavePrimeWeth))).toEqual(research('MARKET_NOT_REGISTERED'));
    // Savings GHO: Core's note, chain and underlying, and another rate.
    expect(identifyYieldRow(row(YIELD_ROWS.savingsGho))).toEqual({ id: null, address: null, execution: research('IDENTITY_UNPROVEN') });
    expect(executionOf(row(YIELD_ROWS.gho))).toMatchObject({ kind: 'EXECUTABLE', asset: 'GHO' });
    expect(executionOf(row({ ...YIELD_ROWS.aaveBaseUsdc, underlyingTokens: ['0x1111111111111111111111111111111111111111'] }))).toEqual(research('ASSET_NOT_REGISTERED'));
    expect(executionOf(row({ ...YIELD_ROWS.aaveBaseUsdc, chain: 'Robinhood Chain' }))).toEqual(research('NETWORK_NOT_SUPPORTED'));
    expect(executionOf(row({ ...YIELD_ROWS.aaveBaseUsdc, underlyingTokens: null }))).toEqual(research('IDENTITY_UNPROVEN'));
    // Base's USDC address on Ethereum is not Ethereum's USDC.
    expect(executionOf(row({ ...YIELD_ROWS.aaveBaseUsdc, chain: 'Ethereum' }))).toEqual(research('ASSET_NOT_REGISTERED'));
  });
  it('takes a note that had to be cleaned for no proof: a blank one is not Core, and one with a link is not the market it names', () => {
    for (const poolMeta of ['', '   ', 'https://app.example/prime', '\u200b']) expect(identifyYieldRow(row({ ...YIELD_ROWS.aaveBaseUsdc, poolMeta })), JSON.stringify(poolMeta)).toEqual({ id: null, address: null, execution: research('IDENTITY_UNPROVEN') });
    expect(executionOf(row({ ...YIELD_ROWS.kaminoMainUsdc, poolMeta: 'SOL/BTC Market https://app.example/other' }))).toEqual(research('IDENTITY_UNPROVEN'));
    expect(executionOf(row({ ...YIELD_ROWS.uniswapBase, poolMeta: '0.05%\u200b' }))).toEqual(research('IDENTITY_UNPROVEN'));
    // A protocol FloFi does not integrate keeps its own reason.
    expect(executionOf(row({ ...YIELD_ROWS.morphoBaseUsdc, poolMeta: '' }))).toEqual(research('PROTOCOL_NOT_INTEGRATED'));
  });
  it('refuses both rows when two claim one market', () => {
    const twin = { ...YIELD_ROWS.aaveBaseUsdc, pool: poolId(99), apy: 9 }, rows = [YIELD_ROWS.aaveBaseUsdc, twin, YIELD_ROWS.kaminoMainUsdc].map(row), found = identifyYieldRows(rows);
    expect(rows.map(item => found.get(item.pool)!.execution.kind)).toEqual(['RESEARCH_ONLY', 'RESEARCH_ONLY', 'EXECUTABLE']);
    expect(found.get(poolId(1))).toEqual({ id: null, address: null, execution: research('IDENTITY_UNPROVEN') });
  });
  it('proves Kamino\'s Main Market and Jupiter Lend Earn by mint and market name', () => {
    expect(identifyYieldRow(row(YIELD_ROWS.kaminoMainUsdc))).toMatchObject({ id: solanaLendingYieldId('kamino-main-usdc'), execution: { kind: 'EXECUTABLE', market: 'kamino-main-usdc', request: 'Supply USDC to Kamino Lend on Solana' } });
    expect(identifyYieldRow(row(YIELD_ROWS.jupiterEarnSol))).toMatchObject({ id: solanaLendingYieldId('jupiter-lend-earn-sol'), execution: { asset: 'SOL', request: 'Supply SOL to Jupiter Lend Earn on Solana' } });
    expect(executionOf(row(YIELD_ROWS.kaminoOther))).toEqual(research('MARKET_NOT_REGISTERED'));
    expect(executionOf(row({ ...YIELD_ROWS.kaminoMainUsdc, underlyingTokens: ['2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo'] }))).toEqual(research('ASSET_NOT_REGISTERED'));
  });
  it('never lists a Jupiter Lend Borrow vault as a yield offer', () => {
    expect([collateralOnly(row(YIELD_ROWS.jupiterVault)), collateralOnly(row(YIELD_ROWS.jupiterEarnSol)), collateralOnly(row(YIELD_ROWS.kaminoMainUsdc))]).toEqual([true, false, false]);
    expect(executionOf(row(YIELD_ROWS.jupiterVault))).toEqual(research('MARKET_NOT_REGISTERED'));
    expect(solanaSupplyExecution('jupiter-lend-vault-1')).toEqual(research('MARKET_NOT_REGISTERED'));
  });
  it('derives the Uniswap v3 pool itself, from catalog tokens and a fee tier FloFi uses', () => {
    const token = (symbol: string, address: string, decimals: number) => ({ symbol, address: address.toLowerCase(), decimals });
    const pool = catalogPoolOn('eip155:8453', token('WETH', YIELD_TOKENS.baseWeth, 18), token('USDC', YIELD_TOKENS.baseUsdc, 6), 500).pool;
    expect(identifyYieldRow(row(YIELD_ROWS.uniswapBase))).toEqual({ id: null, address: pool, execution: { kind: 'EXECUTABLE', action: 'liquidity', network: 'base', asset: 'WETH/USDC', protocol: 'uniswap-v3',
      market: pool, request: 'Add liquidity WETH and USDC on Base fee 0.05%' } });
    expect(executionOf(row(YIELD_ROWS.uniswapOddFee))).toEqual(research('MARKET_NOT_REGISTERED'));
    const arb = rawYieldRow(20, { chain: 'Arbitrum', project: 'uniswap-v3', symbol: 'ARB-USDC', poolMeta: '0.3%', exposure: 'multi', underlyingTokens: ['0x912CE59144191C1204E64559FE8253a0e49E6548', YIELD_TOKENS.arbitrumUsdc] });
    expect(executionOf(row(arb))).toEqual(research('ASSET_NOT_REGISTERED'));
    // The same pair once the network's official catalog is loaded.
    registerNetworkCatalog(parseArbitrumTokenList(readFileSync(new URL('../../../../packages/action-registry/test/fixtures/arbitrum-token-list-fixture.json', import.meta.url), 'utf8'), '2026-10-12T00:00:00Z'));
    expect(executionOf(row(arb))).toMatchObject({ kind: 'EXECUTABLE', asset: 'ARB/USDC', network: 'arbitrum-one' });
    expect(executionOf(row({ ...arb, underlyingTokens: ['0x1111111111111111111111111111111111111111', YIELD_TOKENS.arbitrumUsdc] }))).toEqual(research('ASSET_NOT_REGISTERED'));
    expect(executionOf(row({ ...arb, underlyingTokens: [YIELD_TOKENS.nativeEvm, YIELD_TOKENS.arbitrumUsdc] }))).toEqual(research('IDENTITY_UNPROVEN'));
  });
  it('keeps Orca to research unless the row states the one registered pool\'s address', () => {
    const pool = ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY.pool.address;
    expect(executionOf(row(YIELD_ROWS.orcaSolUsdc))).toEqual(research('IDENTITY_UNPROVEN'));
    expect(executionOf(row({ ...YIELD_ROWS.orcaSolUsdc, pool_old: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE' }))).toEqual(research('MARKET_NOT_REGISTERED'));
    expect(executionOf(row({ ...YIELD_ROWS.orcaSolUsdc, underlyingTokens: [YIELD_TOKENS.sol, YIELD_TOKENS.solanaUsdt] }))).toEqual(research('MARKET_NOT_REGISTERED'));
    expect(identifyYieldRow(row({ ...YIELD_ROWS.orcaSolUsdc, pool_old: pool }))).toMatchObject({ address: pool, execution: { kind: 'EXECUTABLE', action: 'liquidity', protocol: 'orca-dex', market: pool } });
  });
  it('lets the paid route\'s address refute a match, and recovers a registered mint it lower-cased', () => {
    const base = AAVE_V3_MARKETS.find(market => market.network === 'Base')!.reserves[0]!, earn = SOLANA_LENDING_PROFILES[1]!.markets.find(market => market.id === 'jupiter-lend-earn-sol')!;
    expect(executionOf(row({ ...YIELD_ROWS.aaveBaseUsdc, poolTokenAddress: base.aToken })).kind).toBe('EXECUTABLE');
    expect(executionOf(row({ ...YIELD_ROWS.aaveBaseUsdc, poolTokenAddress: OWNER }))).toEqual(research('IDENTITY_UNPROVEN'));
    const lowered = { ...YIELD_ROWS.jupiterEarnSol, underlyingTokens: [YIELD_TOKENS.sol.toLowerCase()], pool_old: `${(earn as { fTokenMint: string }).fTokenMint.toLowerCase()}-solana` };
    expect(identifyYieldRow(row(lowered))).toMatchObject({ id: solanaLendingYieldId('jupiter-lend-earn-sol') });
    const market = (raw: Record<string, unknown>) => marketOfProviderRow(row(raw), identifyYieldRow(row(raw)), 'now');
    expect(market(lowered).tokens).toEqual([{ address: YIELD_TOKENS.sol, symbol: 'SOL', verified: true }]);
    // Any other lower-cased mint is a wrong address: it is unknown, never shown.
    expect(market({ ...YIELD_ROWS.kaminoOther, underlyingTokens: ['2b1kv6dkpanxd5ixfnxcpjxmkwqjjaymczfhsfu24gxo'] }).tokens).toEqual([]);
  });
  it('leaves every other protocol to research, with the reason', () => {
    expect([executionOf(row(YIELD_ROWS.morphoBaseUsdc)), executionOf(row(YIELD_ROWS.lidoEth)), executionOf(row(rawYieldRow(21, { chain: 'Bitcoin', underlyingTokens: ['coingecko:bitcoin'] })))])
      .toEqual([research('PROTOCOL_NOT_INTEGRATED'), research('PROTOCOL_NOT_INTEGRATED'), research('NETWORK_NOT_SUPPORTED')]);
  });
});

describe('the request of an executable market is FloFi\'s own grammar', () => {
  // BUILD-FLOFI-AVALANCHE-001: no yield is sought there, so its reserves are research only.
  const EARNING = AAVE_V3_MARKETS.filter(({ chain }) => !whereAvalanche('eip155:43114').includes(chain));
  const executable = (execution: YieldExecution) => { if (execution.kind !== 'EXECUTABLE') throw new Error(`${execution.kind} ${execution.reason}`); return execution; };
  it('parses for every registered Aave reserve, onto exactly that reserve', () => {
    let checked = 0;
    for (const market of EARNING) for (const reserve of market.reserves) {
      const network = networkIdentity(market.chain)!.key, execution = executable(aaveSupplyExecution(network, reserve.asset)), command = parse(yieldRequestWithAmounts(execution, ['1'])!);
      expect(command, execution.request).toMatchObject({ type: 'ADD_SUPPLY', input: { network: market.network, asset: reserve.symbol, amount: '1', beneficiary: OWNER } });
      checked += 1;
    }
    expect(checked).toBe(EARNING.reduce((sum, market) => sum + market.reserves.length, 0));
    expect(checked).toBeGreaterThan(90);
  });
  it('parses for every Solana lending market a deposit earns in, onto exactly that market', () => {
    const ids = SOLANA_LENDING_PROFILES.flatMap(profile => profile.markets.filter(market => market.product !== 'JUPITER_VAULT').map(market => market.id));
    expect(ids).toHaveLength(6);
    for (const id of ids) expect(parse(yieldRequestWithAmounts(executable(solanaSupplyExecution(id)), ['0.5'])!), id).toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: { amount: '0.5', selection: { action: 'supply', network: 'Solana', market: id } } });
  });
  it('parses for a Uniswap pool with both amounts, and needs the person for an Orca range', () => {
    const uniswap = executionOf(row(YIELD_ROWS.uniswapBase));
    expect(yieldRequestWithAmounts(uniswap, ['0.004', '10'])).toBe('Add liquidity 0.004 WETH and 10 USDC on Base fee 0.05%');
    expect(parse(yieldRequestWithAmounts(uniswap, ['0.004', '10'])!)).toMatchObject({ type: 'ADD_CRYPTO_ACTION',
      input: { selection: { action: 'pool', network: 'Base', from: 'WETH', to: 'USDC' }, amount: '0.004', secondAmount: '10', fee: 500 } });
    expect(yieldRequestWithAmounts(executionOf(row({ ...YIELD_ROWS.orcaSolUsdc, pool_old: ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY.pool.address })), ['0.1', '10'])).toBeNull();
  });
  it('writes no amount the person did not give, and refuses a malformed one', () => {
    const execution = aaveSupplyExecution('base', YIELD_TOKENS.baseUsdc);
    expect(aaveLendingSentence({ action: 'supply', asset: 'USDC', network: 'Base' })).toBe('Supply USDC to Aave on Base');
    expect([yieldRequestWithAmounts(execution, []), yieldRequestWithAmounts(execution, ['1', '2']), yieldRequestWithAmounts(execution, ['1e3']), yieldRequestWithAmounts(execution, ['-1']),
      yieldRequestWithAmounts({ kind: 'CLOSED_NOW', reason: 'RESERVE_FROZEN' }, ['1'])]).toEqual([null, null, null, null, null]);
    for (const [action, sentence] of [['borrow', 'Borrow 5 USDC from Aave on Base'], ['repay', 'Repay 5 USDC to Aave on Base'], ['withdraw', 'Withdraw 5 USDC from Aave on Base']] as const) {
      expect(aaveLendingSentence({ action, asset: 'USDC', network: 'Base', amount: '5' })).toBe(sentence);
      expect(parse(sentence).type).toBe(`ADD_${action.toUpperCase()}`);
    }
  });
});

describe('rows and tokens as FloFi shows them', () => {
  it('marks a token verified only when FloFi\'s registry or catalog holds that address', () => {
    expect(yieldTokenOf('base', YIELD_TOKENS.baseUsdc, 'whatever')).toEqual({ address: YIELD_TOKENS.baseUsdc.toLowerCase(), symbol: 'USDC', verified: true });
    expect(yieldTokenOf('arbitrum-one', YIELD_TOKENS.arbitrumUsdce, 'USDC')).toEqual({ address: YIELD_TOKENS.arbitrumUsdce.toLowerCase(), symbol: 'USDC.e', verified: true });
    expect(yieldTokenOf('base', OWNER, 'USDC')).toEqual({ address: OWNER, symbol: 'USDC', verified: false });
    expect([yieldTokenOf('ethereum', null), yieldTokenOf('solana', YIELD_TOKENS.sol), yieldTokenOf('solana', '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', 'PYUSD')])
      .toEqual([{ address: null, symbol: 'ETH', verified: true }, { address: YIELD_TOKENS.sol, symbol: 'SOL', verified: true }, { address: '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', symbol: 'PYUSD', verified: false }]);
  });
  it('states what the figures are and when they were retrieved, and leaves the unknown null', () => {
    const market = (raw: Record<string, unknown>) => { const parsed = row(raw); return marketOfProviderRow(parsed, identifyYieldRow(parsed), '2026-12-23T12:00:00.000Z'); };
    expect(market(YIELD_ROWS.morphoBaseUsdc)).toMatchObject({ id: `defillama:${poolId(15)}`, source: 'DEFILLAMA', protocolName: 'Morpho Blue', network: 'base', category: 'LENDING', tvlUsd: '800000', tvlBasis: 'AVAILABLE_LIQUIDITY',
      address: null, borrowApy: null, observedAt: null, retrievedAt: '2026-12-23T12:00:00.000Z', ilRisk: false });
    expect(market(YIELD_ROWS.uniswapBase)).toMatchObject({ category: 'LIQUIDITY', tvlBasis: 'POOL', ilRisk: true, tokens: [{ symbol: 'WETH', verified: true }, { symbol: 'USDC', verified: true }] });
    expect(market({ ...YIELD_ROWS.morphoBaseUsdc, tvlUsd: null })).toMatchObject({ tvlUsd: null, tvlBasis: null });
  });
  it('knows which ids name a market', () => {
    expect([aaveYieldId('base', YIELD_TOKENS.baseUsdc), solanaLendingYieldId('kamino-main-sol'), `defillama:${poolId(1)}`].map(knownYieldMarketId)).toEqual([true, true, true]);
    expect([aaveYieldId('base', OWNER), aaveYieldId('robinhood', YIELD_TOKENS.baseUsdc), aaveYieldId('base-sepolia', '0x036cbd53842c5426634e7929541ec2318f3dcf7e'), solanaLendingYieldId('jupiter-lend-vault-1'), solanaLendingYieldId('nope'), 'x'].map(knownYieldMarketId))
      .toEqual([false, false, false, false, false, false]);
  });
});

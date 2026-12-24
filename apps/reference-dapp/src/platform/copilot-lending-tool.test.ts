// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Copilot's read-only `compare_lending_markets` tool and the web chat's lending reader. Strict arguments,
 * a bounded output with no account address, closed codes when the read is unavailable; nothing authors, signs or reads live (MOCKED ports only).
 */
import { describe, expect, it } from 'vitest';
import { SOLANA_LENDING_ASSETS } from '@defi-workflow-engine/action-registry';
import { COPILOT_TOOL_DEFINITIONS, COPILOT_TOOL_NAMES, runCopilotTool as run, TOOL_CATEGORY, type CopilotToolContext } from './copilot-tools';
import { declaredAnswers } from '../server/copilot-tool-answers.test-harness';
import { lendingReader } from '../state/copilot-lending-reads';
import { lendingQueryKey } from '../domain/solana-lending-copilot';

const USDC = SOLANA_LENDING_ASSETS.find(asset => asset.symbol === 'USDC')!, SOL = SOLANA_LENDING_ASSETS.find(asset => asset.symbol === 'SOL')!;
const ctx = (ports: CopilotToolContext['ports'] = {}, scope: CopilotToolContext['scope'] = 'PUBLIC_MAINNET'): CopilotToolContext => ({ scope, card: null, ports, language: 'EN' });
const COMPARISON = { query: { operation: 'borrow', mint: USDC.mint, collateralMint: SOL.mint, amount: null }, rule: 'LOWEST_BASE_BORROW_APR_THEN_LIQUIDITY', leader: 'jupiter-lend-vault-1',
  notes: ['INCENTIVES_EXCLUDED_FROM_RANKING', 'RATES_ARE_VARIABLE', 'PROTOCOL_UNAVAILABLE:kamino-lend:KAMINO_LEND_PUBLIC_MAINNET_NOT_ENABLED'],
  candidates: [{ protocol: 'jupiter-lend', providerLabel: 'Jupiter Lend', product: 'JUPITER_VAULT', marketId: 'jupiter-lend-vault-1', label: 'Jupiter Lend Borrow · SOL/USDC', rank: 1,
    eligible: true, reasons: [], aprBps: 640, apyBps: 661, rewardsAprBps: null, incentives: 'NONE', utilizationBps: 8000, availableLiquidity: '200000000000', capRemaining: null,
    collateralEligible: true, collateral: null, maxLtvBps: 7500, liquidationThresholdBps: 8000, liquidationPenaltyBps: null, borrowFactorPct: null, slot: 470_000_000,
    observedAt: '2026-11-29T12:00:00.000Z', ageSeconds: 12, provenance: 'MOCKED', notes: [], market: 'Vault1Config1111111111111111111111111111111' }] };

const { declared, both } = declaredAnswers(), runCopilotTool = async (...call: Parameters<typeof run>) => declared(await run(...call));

describe('compare_lending_markets', () => {
  it('is an allowlisted, strict, read-only MARKET tool within the strict-tool union budget', () => {
    expect(COPILOT_TOOL_NAMES).toContain('compare_lending_markets');
    expect(TOOL_CATEGORY.compare_lending_markets).toBe('MARKET');
    const definition = COPILOT_TOOL_DEFINITIONS.find(tool => tool.name === 'compare_lending_markets') as { strict: boolean; parameters: { required: string[] }; description: string };
    expect(definition.strict).toBe(true);
    expect(definition.parameters.required).toEqual(['operation', 'asset', 'collateralAsset']);
    expect(definition.description).toMatch(/never call a market safe/);
  });
  it('answers from the shared read, bounded, labels and figures only (no account address)', async () => {
    const queries: unknown[] = [];
    const run = await runCopilotTool('compare_lending_markets', JSON.stringify({ operation: 'borrow', asset: 'USDC', collateralAsset: 'SOL' }),
      ctx({ lendingMarkets: async query => { queries.push(query); return { ok: true, value: COMPARISON }; } }));
    expect(queries).toEqual([{ operation: 'borrow', mint: USDC.mint, collateralMint: SOL.mint }]);
    expect(run).toMatchObject({ name: 'compare_lending_markets', category: 'MARKET', outcome: 'OK', output: { ok: true, operation: 'borrow', collateral: 'SOL', asset: 'USDC',
      rule: 'LOWEST_BASE_BORROW_APR_THEN_LIQUIDITY', provenance: 'FLOFI_SOLANA_LENDING_READS' } });
    const [candidate] = (run.output.candidates as Record<string, unknown>[]);
    expect(candidate).toMatchObject({ protocol: 'Jupiter Lend', market: 'Jupiter Lend Borrow · SOL/USDC', rank: 1, baseAprPercent: 6.4, derivedApyPercent: 6.61, incentivesAprPercent: null,
      availableLiquidity: '200000', maxLtvPercent: 75, provenance: 'MOCKED' });
    expect(JSON.stringify(run.output)).not.toContain('Vault1Config');
    expect(run.output.notes).toContain('PROTOCOL_UNAVAILABLE:kamino-lend:KAMINO_LEND_PUBLIC_MAINNET_NOT_ENABLED');
  });
  it('fails closed: strict arguments, collateral only for a borrow, an absent or failing port is a closed code', async () => {
    expect((await runCopilotTool('compare_lending_markets', '{"operation":"supply","asset":"JitoSOL","collateralAsset":null}', ctx())).outcome).toBe('TOOL_ARGUMENTS_INVALID');
    expect((await runCopilotTool('compare_lending_markets', '{"operation":"supply","asset":"USDC"}', ctx())).outcome).toBe('TOOL_ARGUMENTS_INVALID');
    expect((await runCopilotTool('compare_lending_markets', '{"operation":"supply","asset":"USDC","collateralAsset":"SOL"}', ctx())).outcome).toBe('LENDING_COLLATERAL_ONLY_FOR_BORROW');
    expect((await runCopilotTool('compare_lending_markets', '{"operation":"supply","asset":"USDC","collateralAsset":null}', ctx())).outcome).toBe('LENDING_MARKETS_UNAVAILABLE');
    expect((await runCopilotTool('compare_lending_markets', '{"operation":"supply","asset":"USDC","collateralAsset":null}',
      ctx({ lendingMarkets: async () => ({ ok: false, code: 'SOLANA_LENDING_READ_TIMEOUT' }) }))).outcome).toBe('SOLANA_LENDING_READ_TIMEOUT');
    // No market to rank is an answer too.
    expect((await runCopilotTool('compare_lending_markets', '{"operation":"supply","asset":"USDC","collateralAsset":null}', ctx({ lendingMarkets: async () => ({ ok: true, value: { ...COMPARISON, candidates: [] } }) }))).output).toMatchObject({ ok: true, candidates: [] });
    both(['compare_lending_markets']);
  });
});

describe('the web chat lending reader', () => {
  it('reads positions for the connected owner and comparisons by query, keeping closed codes for what it could not read', async () => {
    const owner = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', calls: string[] = [];
    const read = lendingReader({ positions: async who => { calls.push(`positions:${who}`); return { ok: true, value: { positions: [], notices: [], complete: true } }; },
      compare: async query => { calls.push(`compare:${query.mint}`); return query.mint === USDC.mint ? { ok: true, value: COMPARISON } : { ok: false, code: 'SOLANA_LENDING_COMPARISON_FAILED' }; } });
    const positions = await read({ kind: 'POSITIONS' }, owner);
    expect(positions).toEqual({ owner, positions: { positions: [], notices: [], complete: true } });
    const both = await read({ kind: 'COMPARE', queries: [{ operation: 'supply', mint: USDC.mint }, { operation: 'supply', mint: SOL.mint }] }, owner, positions);
    expect(both.positions).toEqual(positions.positions);
    expect(both.comparisons).toEqual([{ key: lendingQueryKey({ operation: 'supply', mint: USDC.mint }), comparison: COMPARISON },
      { key: lendingQueryKey({ operation: 'supply', mint: SOL.mint }), comparison: null, unavailable: 'SOLANA_LENDING_COMPARISON_FAILED' }]);
    expect(await read({ kind: 'POSITIONS' }, null)).toEqual({ owner: null, positions: { unavailable: 'SOLANA_LENDING_OWNER_REQUIRED' } });
    expect(calls).toEqual([`positions:${owner}`, `compare:${USDC.mint}`, `compare:${SOL.mint}`]);
  });
  it('a read that does not answer in time, or answers malformed data, is unavailable — never zero, never estimated', async () => {
    const slow = lendingReader({ positions: () => new Promise(() => undefined), compare: async () => ({ ok: true, value: { nonsense: true } }) }, 20);
    expect(await slow({ kind: 'POSITIONS' }, 'owner')).toEqual({ owner: 'owner', positions: { unavailable: 'SOLANA_LENDING_READ_TIMEOUT' } });
    expect((await slow({ kind: 'COMPARE', queries: [{ operation: 'supply', mint: USDC.mint }] }, null)).comparisons).toEqual([
      { key: lendingQueryKey({ operation: 'supply', mint: USDC.mint }), comparison: null, unavailable: 'SOLANA_LENDING_READ_INVALID' }]);
  });
});

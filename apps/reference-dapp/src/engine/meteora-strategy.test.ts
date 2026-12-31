// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the protocol of a Solana position is part of a strategy, so one asked for on Meteora is never composed, run or shown as one on Orca. */
import { describe, expect, it } from 'vitest';
import { strategyOfCommand as channelStrategy } from '../channels/core/strategy';
import { executionPlan } from '../mcp/execution';
import { strategyFlow } from '../mcp/simulation';
import { composeStrategy, composeWorkflow } from './strategy-engine';

const pool = { action: 'add_liquidity', network: 'solana', maxAmounts: { SOL: '0.05', USDC: '5' }, range: { unit: 'price', lower: '118', upper: '128' }, slippageBps: 100 } as const, swap = { action: 'swap', network: 'solana', inputAsset: 'USDC', outputAsset: 'SOL', amount: '10', slippageBps: 50 } as const;
const made = (strategy: object) => { const result = composeStrategy(strategy); if (!result.ok) throw new Error(result.code); return result; };
const protocolsOf = (nodes: readonly { readonly actionType: string; readonly adapterConstraints: { readonly protocols: readonly string[] } }[]) => nodes.filter(node => node.actionType === 'asset.liquidity.concentrated').map(node => node.adapterConstraints.protocols.join());
describe('a position on Meteora as a strategy', () => {
  it('is composed on Meteora, runs in its own flow, and is another workflow than the same one on Orca', () => {
    const meteora = made({ ...pool, protocol: 'meteora-dlmm' }), orca = made(pool);
    expect([protocolsOf(meteora.workflow.nodes), protocolsOf(orca.workflow.nodes)]).toEqual([['meteora-dlmm'], ['orca-whirlpools']]); expect(meteora.workflowHash).not.toBe(orca.workflowHash);
    expect([executionPlan(meteora).flow, executionPlan(orca).flow]).toEqual(['meteora-liquidity-mainnet', 'orca-liquidity-mainnet']); expect([strategyFlow(meteora.strategy), strategyFlow(orca.strategy)]).toEqual(['meteora-liquidity-mainnet', 'orca-liquidity-mainnet']);
    // Composed again from what it became, it is the same.
    expect(made(meteora.strategy).workflowHash).toBe(meteora.workflowHash);
  });
  it('leaves what was composed before as it was: Orca named is Orca unsaid', () => { expect(made({ ...pool, protocol: 'orca-whirlpools' }).workflowHash).toBe(made(pool).workflowHash); expect(made(pool).strategy).not.toHaveProperty('protocol'); });
  it('is refused where there is no such protocol, and where one position cannot hold the range', () => {
    expect(composeStrategy({ action: 'add_liquidity', network: 'base', maxAmounts: { USDC: '10', WETH: '0.003' }, range: { unit: 'full' }, feeTier: 500, protocol: 'meteora-dlmm' })).toMatchObject({ ok: false, code: 'LIQUIDITY_PROTOCOL_UNSUPPORTED' });
    expect(composeStrategy({ ...pool, network: 'solana-devnet', maxAmounts: { SOL: '0.05', devUSDC: '5' }, protocol: 'meteora-dlmm' })).toMatchObject({ ok: false, code: 'LIQUIDITY_PROTOCOL_UNSUPPORTED' }); expect(composeStrategy({ ...pool, protocol: 'raydium-clmm' }).ok).toBe(false);
    expect(composeStrategy({ ...pool, protocol: 'meteora-dlmm', range: { unit: 'price', lower: '80', upper: '200' } })).toMatchObject({ ok: false, code: 'METEORA_PRICE_RANGE_TOO_WIDE' });
  });
  it('stays on Meteora after a swap that pays for it, and when a command of the editor becomes a strategy', () => {
    const sequence = composeWorkflow({ version: 2, steps: [swap, { ...pool, protocol: 'meteora-dlmm' }] }); if (!sequence.ok) throw new Error(sequence.code); expect(protocolsOf(sequence.steps[1]!.workflow.nodes)).toEqual(['meteora-dlmm']);
    const command = { type: 'ADD_SOLANA_LIQUIDITY', source: 'CHAT', baseRevision: 0, input: { network: 'Solana', maxSol: '0.05', maxDevUsdc: '5', rangeUnit: 'PRICE', lower: '118', upper: '128', slippage: '1', provider: 'Meteora DLMM' } } as const;
    expect(channelStrategy(command as never)).toMatchObject({ protocol: 'meteora-dlmm' }); const { provider: _provider, ...plain } = command.input; void _provider; expect(channelStrategy({ ...command, input: plain } as never)).not.toHaveProperty('protocol');
  });
});

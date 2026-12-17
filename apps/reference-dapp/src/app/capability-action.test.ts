// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02): the deployment's probes in one action. A probe that does not answer within the bound (or fails) is reported as
 * not held, so it never delays the other stores' answers (CI: a Simulate panel waited on an unrelated slow probe); its store then asks its own action.
 */
import { describe, expect, it, vi } from 'vitest';

const ok = (value: unknown) => async () => value;
vi.mock('./across-action', () => ({ acrossInfo: () => new Promise(() => undefined) }));
vi.mock('./automation-action', () => ({ automationsAvailability: ok({ enabled: true, code: null }) }));
vi.mock('./editor-workflow-execution-action', () => ({ editorWorkflowExecutionAvailability: ok({ enabled: true, code: null, singleStep: true }) }));
vi.mock('./jupiter-action', () => ({ jupiterInfo: ok({ ok: true, value: { executionEnabled: false } }) }));
vi.mock('./jupiter-perps-action', () => ({ jupiterPerpsCall: async () => { throw new Error('BETA_SIGN_IN_REQUIRED'); } }));
vi.mock('./public-testnet-action', () => ({ publicSwapAvailability: ok({ testnet: false, catalogs: {} }) }));
vi.mock('./router-action', () => ({ crossChainRouterModes: ok({ mainnet: 'off' }) }));
vi.mock('./solana-composition-action', () => ({ solanaCompositionInfo: ok({ ok: false, code: 'OFF' }) }));
vi.mock('./solana-devnet-action', () => ({ solanaDevnetInfo: ok({ ok: false, code: 'OFF' }) }));
vi.mock('./solana-lending-action', () => ({ solanaLendingCall: ok({ ok: false, code: 'OFF' }) }));
vi.mock('./solana-liquidity-action', () => ({ solanaLiquidityInfo: ok({ ok: false, code: 'OFF' }) }));
vi.mock('./solana-mainnet-liquidity-action', () => ({ solanaMainnetLiquidityInfo: ok({ ok: false, code: 'OFF' }) }));
vi.mock('./solana-transfer-action', () => ({ solanaTransferInfo: ok({ ok: false, code: 'OFF' }) }));
vi.mock('./uniswap-liquidity-action', () => ({ uniswapLiquidityMode: ok('off'), uniswapLiquidityInfo: ok({ ok: false, code: 'OFF' }), catalogLiquidityCapabilities: ok({}) }));
vi.mock('./universal-router-action', () => ({ universalRouterAvailability: ok('off'), universalInfo: ok({ ok: false, code: 'OFF' }) }));
const { deploymentCapabilities } = await import('./capability-action');

describe('P02 deploymentCapabilities', () => {
  it('answers within its bound: a hanging probe and a refused one are reported not held, every other probe keeps its own answer', async () => {
    vi.useFakeTimers();
    const pending = deploymentCapabilities();
    await vi.advanceTimersByTimeAsync(1_600);
    const all = await pending;
    vi.useRealTimers();
    expect(all.acrossInfo).toEqual({ ok: false });
    expect(all.jupiterPerpsInfo).toEqual({ ok: false });
    expect(all.editorWorkflowExecutionAvailability).toEqual({ ok: true, value: { enabled: true, code: null, singleStep: true } });
    expect(all.routerModes).toEqual({ ok: true, value: { mainnet: 'off' } });
  });
});

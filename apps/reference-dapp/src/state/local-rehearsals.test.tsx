// SPDX-License-Identifier: AGPL-3.0-only
/** MASTER-003 P13: a page whose server runs no local rehearsal asks nothing about them (seven queued Server Actions per load, and one more per edit); one that does asks as before. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HookHarness } from '../test-utils/hook-harness';
import { localRehearsals } from '../server/deployment';
import { ProductBootstrapProvider, type ProductBootstrap } from './product-bootstrap';

const f = vi.hoisted(() => ({ asked: [] as string[], workflow: { workflowId: 'w', revision: 0, nodes: [] as unknown[] } }));
const off = (name: string, value: unknown) => async () => { f.asked.push(name); return { ok: true, value }; };
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.workflow }, context: {} }) }));
vi.mock('../app/composition-action', () => ({ compositionInfo: off('composition', { available: false }) }));
vi.mock('../app/mode-b-action', () => ({ modeBInfo: off('modeB', { available: false }) }));
vi.mock('../app/liquidity-action', () => ({ liquidityStatus: off('liquidity', { available: false, reason: 'LIQUIDITY_OFF' }) }));
vi.mock('../app/mode-a-action', () => ({ modeAStatus: off('modeA', { available: false, reason: 'MODE_A_OFF' }) }));
vi.mock('../app/bridge-action', () => ({ bridgeInfo: async () => { f.asked.push('bridge'); return { ok: false, code: 'BRIDGE_OFF' }; } }));
vi.mock('../app/cow-action', () => ({ cowInfo: off('cow', { enabled: false, discovery: null, executions: [] }) }));
const { CompositionProvider, useComposition } = await import('./composition-store');
const { ModeBProvider, useModeB } = await import('./mode-b-store');
const { LiquidityProvider, useLiquidity } = await import('./liquidity-store');
const { ModeAProvider, useModeA } = await import('./mode-a-store');
const { BridgeProvider } = await import('./bridge-store');
const { CowProvider, useCow } = await import('./cow-store');

let host: HookHarness, seen: Record<string, unknown> = {};
function Probe() { seen = { composition: useComposition().info, modeB: useModeB().info, liquidity: useLiquidity().info, modeA: useModeA().info, cow: useCow().info }; return null; }
const stores = (children: ReactNode) => <CompositionProvider><ModeBProvider><LiquidityProvider><ModeAProvider><BridgeProvider><CowProvider>{children}</CowProvider></BridgeProvider></ModeAProvider></LiquidityProvider></ModeBProvider></CompositionProvider>;
const page = (rehearsals?: ProductBootstrap['localRehearsals']) => host.render(() => renderToStaticMarkup(<ProductBootstrapProvider value={{ walletHint: [], copilotMode: null, ...rehearsals ? { localRehearsals: rehearsals } : {} }}>{stores(<Probe/>)}</ProductBootstrapProvider>));
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
beforeEach(() => { host = new HookHarness(); f.asked = []; f.workflow = { workflowId: 'w', revision: 0, nodes: [] }; vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe('local rehearsal runtimes on a page', () => {
  it('are not asked for when the server runs none, on load or after an edit, and read as off at once', async () => {
    page([]); await settle();
    f.workflow = { workflowId: 'w', revision: 1, nodes: [{}] }; page([]); await settle(); page([]);
    expect(f.asked).toEqual([]);
    expect(seen).toEqual({ composition: { available: false }, modeB: { available: false }, liquidity: { available: false, reason: 'LIQUIDITY_OFF' }, modeA: { available: false, reason: 'MODE_A_OFF' },
      cow: { enabled: false, discovery: null, executions: [] } });
  });
  it('are asked for where the server runs them, and everywhere while the page was not told', async () => {
    page(['modeA', 'cow']); await settle(); expect([...new Set(f.asked)].sort()).toEqual(['cow', 'modeA']);
    host.unmount(); host = new HookHarness(); f.asked = [];
    page(); await settle(); expect([...new Set(f.asked)].sort()).toEqual(['bridge', 'composition', 'cow', 'liquidity', 'modeA', 'modeB']);
  });
  it('the server names the ones it was switched to run, never one on a hosted deployment', () => {
    const on = { GRYLOO_MODE_A: 'fork', GRYLOO_MODE_B: 'fork', GRYLOO_COMPOSITION_MODE: 'fork', GRYLOO_LIQUIDITY: 'fork', GRYLOO_BRIDGE: 'mocked', GRYLOO_COW: 'loopback' };
    expect(localRehearsals({})).toEqual([]); expect(localRehearsals({ GRYLOO_MODE_A: 'yes', GRYLOO_COW: 'fork' })).toEqual([]);
    expect([...localRehearsals(on)].sort()).toEqual(['bridge', 'composition', 'cow', 'liquidity', 'modeA', 'modeB']); expect(localRehearsals({ GRYLOO_COW: 'loopback' })).toEqual(['cow']);
    for (const hosted of [{ VERCEL: '1' }, { RAILWAY_PROJECT_ID: 'p' }, { FLOFI_DEPLOYMENT: 'hosted' }]) expect(localRehearsals({ ...on, ...hosted })).toEqual([]);
  });
});

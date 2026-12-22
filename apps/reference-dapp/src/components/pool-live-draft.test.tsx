// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03, flofi-liquidity review): what is typed on a saved pool card reaches the step with each amount on the token it was
 * typed for, once, and is never dropped in silence. The real store, history and card drafts run here; only the pool price reads are doubles.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { HookHarness } from '../test-utils/hook-harness';
import { WorkflowProvider, useWorkflow } from '../state/workflow-store';
import { TYPING_PAUSE_MS } from '../state/live-field';
import { registerNetworkCatalog, resetNetworkCatalogs } from '../domain/asset-catalogs';
import { cryptoInputOf } from '../domain/crypto-action-picker';
import { baseCatalog } from '../server/base-mainnet.test-harness';
import { CanvasCardInputsProvider, usePoolContributionInputs } from './canvas-card-inputs';
import { PoolPriceRangeProvider, usePoolPriceRange } from './pool-price-range';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../state/uniswap-liquidity-store', () => ({ useUniswapLiquidity: () => ({ price: null, priceChain: null, busy: false, fetchPrice: async () => undefined }) }));
const orca = vi.hoisted(() => ({ price: null as { price: string; network: string } | null }));
vi.mock('../state/solana-liquidity-store', () => ({ useSolanaLiquidity: () => ({ price: orca.price, busy: false, fetchPrice: async () => undefined }) }));
const initialContext = { registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry };
let host: HookHarness, store: ReturnType<typeof useWorkflow>, card: ReturnType<typeof usePoolContributionInputs>, range: ReturnType<typeof usePoolPriceRange>, node = '';
function Probe() { store = useWorkflow(); card = usePoolContributionInputs(node || undefined); range = usePoolPriceRange(node || undefined); return null; }
const render = () => { for (let pass = 0; pass < 3; pass++) host.render(() => renderToStaticMarkup(<WorkflowProvider initialContext={initialContext} initialWorkflowId="workflow-pool-1">
  <CanvasCardInputsProvider><PoolPriceRangeProvider><Probe/></PoolPriceRangeProvider></CanvasCardInputsProvider></WorkflowProvider>)); };
const step = () => cryptoInputOf(store.state.workflow.nodes[0]!)!;
/** Each token of the step with its own amount, whichever box shows it. */
const amounts = () => ({ [step().selection.from]: step().amount, [step().selection.to!]: step().secondAmount });
const shown = () => Object.fromEntries(card.values!.map(value => [value.token, value.amount]));
const pause = (times = 1) => { for (let i = 0; i < times; i++) { vi.advanceTimersByTime(TYPING_PAUSE_MS); render(); } };
const type = (box: number, text: string) => { card.edit(box, text); render(); };
const pick = (from: string, to: string) => { store.editCryptoSelection(node, { action: 'pool', network: 'Base', from, to }); render(); };
const box = (token: string) => card.values!.findIndex(value => value.token === token);

beforeAll(() => registerNetworkCatalog(baseCatalog()));
afterAll(() => resetNetworkCatalogs());
beforeEach(() => {
  vi.useFakeTimers();
  host = new HookHarness(); node = '';
  const storage = new Map<string, string>();
  const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { lang: '' } }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage, sessionStorage: localStorage, setTimeout, clearTimeout, setInterval, clearInterval }));
  render();
  const setup = store.startActionSetup('pool', { x: 10, y: 20 }); render();
  store.editCryptoSelection(setup, { action: 'pool', network: 'Base', from: 'USDC', to: 'WETH' }); render();
  const input = (store.actionSetup as Extract<typeof store.actionSetup, { action: 'pool' }>).input;
  store.editPoolSetup(setup, { ...input, maxUsdc: '100', maxWeth: '0.04' }); render();
  expect(store.applyReadyDraft!()).toBe(true);
  render(); node = store.state.workflow.nodes[0]!.nodeId; render();
  expect(amounts()).toEqual({ USDC: '100', WETH: '0.04' });
});
afterEach(() => { host.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('P03: a saved pool gets each typed amount on its own token', () => {
  it('both amounts apply once after a pause, stay as typed and are never applied again', () => {
    const revision = store.state.workflow.revision;
    type(0, '120.50'); type(1, '0.05'); pause(4);
    expect(amounts()).toEqual({ USDC: '120.5', WETH: '0.05' });
    expect(shown()).toEqual({ USDC: '120.50', WETH: '0.05' });
    expect(store.state.workflow.revision).toBe(revision + 1);
    expect(store.authoringIncomplete).toBe(false);
  });

  it('the saved pair picked the other way round is the same pool: no edit, and what is typed next goes to the token its box names', () => {
    type(0, '120'); pause(2);
    const revision = store.state.workflow.revision;
    pick('WETH', 'USDC'); pause(4);
    expect(store.state.workflow.revision).toBe(revision);
    expect(store.authoringIncomplete).toBe(false);
    expect(shown()).toEqual({ USDC: '120', WETH: '0.04' });
    type(box('WETH'), '0.05'); type(box('USDC'), '130'); pause(4);
    expect(amounts()).toEqual({ USDC: '130', WETH: '0.05' });
    expect(store.state.workflow.revision).toBe(revision + 1);
  });

  it('another pair in the other order than the step shows it waits for Simulate, which applies it once with every amount on its token', () => {
    const revision = store.state.workflow.revision;
    pick('cbBTC', 'WETH');
    type(box('cbBTC'), '0.001'); type(box('WETH'), '0.05'); pause(4);
    expect(store.state.workflow.revision).toBe(revision); // applying would exchange the two boxes under the owner's typing…
    expect(store.authoringIncomplete).toBe(true); expect(store.draftReady).toBe(true); // …so Simulate, available at once, applies it
    expect(store.applyReadyDraft!()).toBe(true); render(); pause(4);
    expect(amounts()).toEqual({ cbBTC: '0.001', WETH: '0.05' });
    expect(shown()).toEqual({ cbBTC: '0.001', WETH: '0.05' });
    expect(store.state.workflow.revision).toBe(revision + 1);
    expect(store.authoringIncomplete).toBe(false);
  });

  it('two tokens worth the same keep their own amounts too', () => {
    pick('USDT', 'USDC'); // no balance check would tell these two apart
    type(box('USDT'), '70'); type(box('USDC'), '30');
    if (store.authoringIncomplete) expect(store.applyReadyDraft!()).toBe(true);
    render(); pause(4);
    expect(amounts()).toEqual({ USDT: '70', USDC: '30' });
    expect(shown()).toEqual({ USDT: '70', USDC: '30' });
  });

  it('an amount an earlier pause applied is not a new edit when another pair is picked; the new token starts with no amount', () => {
    type(0, '120'); pause(2);
    const revision = store.state.workflow.revision;
    pick('USDC', 'cbBTC'); pause(4);
    expect(store.state.workflow.revision).toBe(revision);
    expect(shown()).toEqual({ USDC: '120', cbBTC: '' }); // an amount of WETH is not an amount of cbBTC
    expect(store.draftReady).toBe(false);
    type(box('cbBTC'), '0.002'); pause(4);
    expect(amounts()).toEqual({ USDC: '120', cbBTC: '0.002' });
  });
});

describe('P03: a pair picked and left again takes no amount to another token', () => {
  it('an undo of the pick returns the card to the saved step, with nothing left to apply', () => {
    const revision = store.state.workflow.revision;
    pick('cbBTC', 'WETH'); type(box('cbBTC'), '0.001'); type(box('WETH'), '0.05'); pause(2);
    store.undo(); render(); pause(4);
    expect(shown()).toEqual({ USDC: '100', WETH: '0.04' });
    expect(amounts()).toEqual({ USDC: '100', WETH: '0.04' }); expect(store.state.workflow.revision).toBe(revision);
    expect(store.authoringIncomplete).toBe(false);
  });
  it('the saved pair again, the other way round: each amount is still its own token\'s', () => {
    pick('cbBTC', 'USDC'); type(box('cbBTC'), '0.001'); type(box('USDC'), '70'); pause(2);
    pick('WETH', 'USDC'); pause(4);
    expect(shown()).toEqual({ USDC: '70', WETH: '0.04' });
    expect(amounts()).toEqual({ USDC: '70', WETH: '0.04' });
    expect(store.authoringIncomplete).toBe(false);
  });
  it('a picked pair exchanged: the amounts go with their tokens', () => {
    pick('cbBTC', 'WETH'); type(box('cbBTC'), '0.001'); type(box('WETH'), '0.05'); pause(2);
    pick('WETH', 'cbBTC'); pause(4);
    expect(shown()).toEqual({ WETH: '0.05', cbBTC: '0.001' });
    expect(amounts()).toEqual({ WETH: '0.05', cbBTC: '0.001' });
  });
  it('a first amount left behind by a pair no longer picked never holds or changes the step', () => {
    pick('cbBTC', 'WETH'); type(box('cbBTC'), '0.5'); type(box('WETH'), '');
    pick('USDC', 'WETH'); render();
    expect(store.amountInputs).toEqual({});
    type(box('USDC'), '100'); type(box('WETH'), '0.04'); pause(4);
    expect(store.authoringIncomplete).toBe(false); expect(amounts()).toEqual({ USDC: '100', WETH: '0.04' });
  });
});

describe('P03: an amount typed on a saved pool is applied or still on screen, never dropped', () => {
  it('typed before the other amount was finished and another pair was picked', () => {
    type(1, ''); type(0, '200'); pause(4);
    expect(amounts()).toEqual({ USDC: '100', WETH: '0.04' });
    expect(store.draftReady).toBe(false);
    pick('USDC', 'cbBTC');
    expect(shown()).toEqual({ USDC: '200', cbBTC: '' });
    type(1, '0.003'); pause(4);
    expect(amounts()).toEqual({ USDC: '200', cbBTC: '0.003' });
    expect(shown()).toEqual({ USDC: '200', cbBTC: '0.003' });
    expect(store.authoringIncomplete).toBe(false);
  });

  it('"1.50" applied as 1.5, then another pair', () => {
    type(0, '1.50'); pause(2);
    pick('USDC', 'cbBTC'); type(1, '0.003'); pause(4);
    expect(amounts()).toEqual({ USDC: '1.5', cbBTC: '0.003' });
    expect(store.authoringIncomplete).toBe(false);
  });

});

describe('P03: the price range on screen is the one Simulate uses', () => {
  it('a catalog pool, which has no reference price here, does not offer the Price view', () => { expect(range.priced).toBe(false); });

  it('an Orca pool: while its price is unknown Simulate waits and says why; Tick keeps the saved range; the price makes the shown range ready', () => {
    host.unmount(); host = new HookHarness(); node = ''; orca.price = null; render();
    const setup = store.startActionSetup('pool', { x: 10, y: 20 }); render();
    store.editCryptoSelection(setup, { action: 'pool', network: 'Solana', from: 'SOL', to: 'USDC' }); render();
    const input = (store.actionSetup as Extract<typeof store.actionSetup, { action: 'pool' }>).input;
    store.editPoolSetup(setup, { ...input, maxUsdc: '0.1', maxWeth: '20', rangeUnit: 'PRICE', lower: '100', upper: '200' }); render();
    expect(store.applyReadyDraft!()).toBe(true); render();
    node = store.state.workflow.nodes[0]!.nodeId; render();
    type(0, '0.2'); pause(2); // (also keeps the draft mounted: this harness runs no cleanup for a component that goes away)
    const saved = [step().lower, step().upper], revision = store.state.workflow.revision;
    expect(range.priced).toBe(true); expect(store.authoringIncomplete).toBe(false);
    range.show(); render(); pause(3);
    expect(store.draftReady).toBe(false); expect(store.draftIssue).toMatch(/pool price is not available yet/);
    range.reset(); render();
    expect(store.authoringIncomplete).toBe(false); expect(store.draftIssue).toBeNull();
    range.show(); render(); orca.price = { price: '150', network: 'Solana' }; render(); pause(3);
    expect([step().lower, step().upper]).toEqual(saved); // only shown, not chosen: Simulate applies it, a pause does not
    expect(store.draftReady).toBe(true); expect(store.draftIssue).toBeNull();
    expect(store.applyReadyDraft!()).toBe(true); render();
    expect(store.state.workflow.revision).toBe(revision + 1);
    const usdcPerSol = (tick?: string) => 1.0001 ** Number(tick) * 1_000; // 9 and 6 decimals
    // ±10% of 150, as shown, within the pool's own tick spacing (64 ticks, 0.64%).
    expect(Math.abs(usdcPerSol(step().lower) / 135 - 1)).toBeLessThan(0.0065); expect(Math.abs(usdcPerSol(step().upper) / 165 - 1)).toBeLessThan(0.0065);
  });
});

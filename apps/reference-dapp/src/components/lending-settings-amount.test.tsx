// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03, flofi-frontend-ux review): in the settings of a saved Aave step, an amount typed after another asset or network was
 * chosen belongs to that change. It never reaches the asset the step still has; Simulate, available at once, applies the whole change first.
 * The real store and the real forms run here; the wallet and the reserve reads are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { baseAssetRegistry, referenceRegistry } from '@defi-workflow-engine/action-registry';
import { HookHarness } from '../test-utils/hook-harness';
import { WorkflowProvider, useWorkflow } from '../state/workflow-store';
import { SettingsCardContext, TYPING_PAUSE_MS } from '../state/live-field';
import { setActiveNetworkScope } from '../domain/network-scope';
import { cryptoInputOf, type CryptoAction } from '../domain/crypto-action-picker';
import { SupplyAuthoringForm } from './supply-panel';
import { BorrowAuthoringForm } from './borrow-panel';
import { RepayAuthoringForm } from './repay-panel';
import { WithdrawAuthoringForm } from './withdraw-panel';

const OWNER = '0x1111111111111111111111111111111111111111';
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../state/build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: OWNER, chainId: null }) }));
vi.mock('./lending-reserve-status', () => ({ LendingReserveStatus: () => null, useAaveReserves: () => null, reserveOptionLabel: (reserve: { symbol: string }) => ({ label: reserve.symbol, disabled: false }) }));
const FORMS = { supply: SupplyAuthoringForm, borrow: BorrowAuthoringForm, repay: RepayAuthoringForm, withdraw: WithdrawAuthoringForm } as const;
type Action = keyof typeof FORMS;
const context = { registryId: referenceRegistry.registryId, capabilityId: referenceRegistry.capabilities[0]!.id, actionId: referenceRegistry.actions[0]!.id, assets: baseAssetRegistry };
let host: HookHarness, store: ReturnType<typeof useWorkflow>, action: Action, node = '', form: ReactNode = null, open = true;
const accepts = () => true;
const Settings = () => form = FORMS[action]({ nodeId: node, reviewFormId: 'form' });
function Probe() { store = useWorkflow(); return node ? <SettingsCardContext.Provider value={{ card: node, open, auto: true, accepts }}><Settings/></SettingsCardContext.Provider> : null; }
const render = () => { for (let pass = 0; pass < 3; pass++) host.render(() => renderToStaticMarkup(<WorkflowProvider initialContext={context} initialWorkflowId="workflow-lending-1"><Probe/></WorkflowProvider>)); };
/** The form's own control with this label, as the owner uses it. */
function control(label: RegExp, tree: ReactNode = form): { onChange?(event: unknown): void; onValueChange?(value: string): void; value: string } {
  const found = (function walk(item: ReactNode): ReactElement | null {
    if (Array.isArray(item)) { for (const child of item) { const hit = walk(child as ReactNode); if (hit) return hit; } return null; }
    if (!item || typeof item !== 'object' || !('props' in item)) return null;
    const props = item.props as { 'aria-label'?: string; children?: ReactNode };
    return props['aria-label'] && label.test(props['aria-label']) ? item : walk(props.children);
  })(tree);
  if (!found) throw Error(`NO_CONTROL ${label}`);
  return found.props as ReturnType<typeof control>;
}
const choose = (label: RegExp, value: string) => { control(label).onChange!({ target: { value } }); render(); };
const typeAmount = (value: string) => { control(/amount \(/).onValueChange!(value); render(); };
const step = () => { const { selection, amount } = cryptoInputOf(store.state.workflow.nodes[0]!)!; return { network: selection.network, asset: selection.from, amount }; };
const pause = () => { for (let i = 0; i < 4; i++) { vi.advanceTimersByTime(TYPING_PAUSE_MS); render(); } };

beforeEach(() => {
  vi.useFakeTimers();
  host = new HookHarness(); node = ''; open = true;
  const storage = new Map<string, string>();
  const localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value); }, removeItem: (key: string) => { storage.delete(key); } };
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { documentElement: { lang: '' } }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage, sessionStorage: localStorage, setTimeout, clearTimeout, setInterval, clearInterval }));
});
afterEach(() => { setActiveNetworkScope(null); host.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });
function savedStep(kind: Action) {
  action = kind; render();
  const id = store.startActionSetup(kind, { x: 10, y: 20 }, OWNER); render();
  store.editCryptoSelection(id, { action: kind as CryptoAction, network: 'Base', from: 'USDC' }, OWNER); render();
  store.editCanvasAmount(id, '5'); render();
  expect(store.applyReadyDraft!()).toBe(true); render();
  node = store.state.workflow.nodes[0]!.nodeId; render();
  expect(step()).toEqual({ network: 'Base', asset: 'USDC', amount: '5' });
}

describe('P03: supply settings, the beneficiary', () => {
  it('changing it keeps the amount on screen, applied while it was typed or not, and applies both together', () => {
    const OTHER = '0x2222222222222222222222222222222222222222';
    savedStep('supply');
    typeAmount('8'); expect(store.commitCanvasAmount(node, { pause: true })).toBeNull(); render();
    expect(step().amount).toBe('8');
    choose(/ beneficiary$/, OTHER);
    expect(control(/amount \(USDC\)/).value).toBe('8');
    typeAmount('9'); expect(step().amount).toBe('8');
    expect(store.applyReadyDraft!()).toBe(true); render();
    expect(step().amount).toBe('9'); expect(cryptoInputOf(store.state.workflow.nodes[0]!)!.beneficiary).toBe(OTHER);
    // An amount still being typed goes with the change too.
    typeAmount('10'); choose(/ beneficiary$/, OWNER);
    expect(control(/amount \(USDC\)/).value).toBe('10'); expect(store.amountInputs).toEqual({});
    expect(store.draftReady).toBe(true);
  });
});

describe.each(Object.keys(FORMS) as Action[])('P03: %s settings', kind => {
  it('another asset, then its amount: the saved asset never gets that number, and Simulate applies both together', () => {
    savedStep(kind);
    choose(/ asset$/, 'WETH');
    expect(control(/amount \(WETH\)/).value).toBe(''); // an amount of USDC is not an amount of WETH
    expect(store.draftReady).toBe(false); expect(store.applyReadyDraft!()).toBe(false);
    typeAmount('0.5'); pause();
    expect(step()).toEqual({ network: 'Base', asset: 'USDC', amount: '5' });
    expect(store.amountInputs).toEqual({});
    expect(store.authoringIncomplete).toBe(true); expect(store.draftReady).toBe(true);
    expect(store.applyReadyDraft!()).toBe(true); render(); pause();
    expect(step()).toEqual({ network: 'Base', asset: 'WETH', amount: '0.5' });
    expect(store.authoringIncomplete).toBe(false);
  });

  it('the same asset on another network keeps the amount; naming the saved step again leaves nothing to apply', () => {
    savedStep(kind);
    const revision = store.state.workflow.revision;
    choose(/ network$/, 'Arbitrum One');
    if (control(/ asset$/).value !== 'USDC') choose(/ asset$/, 'USDC');
    typeAmount('7');
    expect(step().network).toBe('Base'); expect(store.draftReady).toBe(true);
    choose(/ network$/, 'Base'); if (control(/ asset$/).value !== 'USDC') choose(/ asset$/, 'USDC');
    expect(store.authoringIncomplete).toBe(false);
    expect(control(/amount \(USDC\)/).value).toBe('5');
    expect(store.state.workflow.revision).toBe(revision);
  });

  it('a test network, which this product does not offer, is refused here as in a proposal: Simulate waits and names it', () => {
    savedStep(kind);
    setActiveNetworkScope('PUBLIC_MAINNET');
    choose(/ network$/, 'Base Sepolia'); typeAmount('1'); pause();
    expect(store.draftReady).toBe(false); expect(store.applyReadyDraft!()).toBe(false);
    expect(store.draftIssue).toMatch(/Base Sepolia/);
    expect(step().network).toBe('Base');
  });

  it('with the step\'s own asset the amount is the card\'s draft; an unfinished one never travels to another asset', () => {
    savedStep(kind);
    typeAmount('0.');
    expect(store.amountInputs[node]).toBe('0.'); expect(store.draftReady).toBe(false);
    choose(/ asset$/, 'WETH'); typeAmount('0.25');
    expect(store.amountInputs).toEqual({}); expect(store.draftReady).toBe(true);
    // Closing the settings with an unfinished change discards it: nothing off screen holds Simulate.
    typeAmount(''); open = false; render(); vi.advanceTimersByTime(1); render();
    expect(store.authoringIncomplete).toBe(false);
    expect(step()).toEqual({ network: 'Base', asset: 'USDC', amount: '5' });
  });
});

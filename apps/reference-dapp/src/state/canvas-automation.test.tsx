// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTOMATION-CANVAS-001: the Canvas's Automation card runs the existing automation engine through the Automations page's own server
// actions. These tests hold its cross-interface contract: one rule per card (no duplicate), the server's state only, the engine's lifecycle
// operations, and nothing simulated, signed or sent by creating or saving.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetRouteAction } from '../automations/assets';
import type { CapabilityView, OccurrenceView, OverviewView, RuleView } from '../automations/views';
import { CARD_ISSUE, cardCondition } from '../domain/canvas-automation';
import type { Workflow } from '../domain/initial-workflow';
import { HookHarness, deferred } from '../test-utils/hook-harness';
import { keepPage, recallPage } from './page-memory';
import { EMPTY_CANVAS_SCOPE, automationCardKey, cardProposalId, openRuleInCanvas, readAutomationCard, resetAutomationCards, useCanvasAutomationController, writeAutomationCard } from './canvas-automation';

const f = vi.hoisted(() => ({ overview: vi.fn(), steps: vi.fn(), create: vi.fn(), state: vi.fn(), replace: vi.fn(), open: vi.fn(), history: vi.fn(), editRule: vi.fn(),
  asked: [] as unknown[], live: { status: 'checking' } as { status: string; text?: string; temporary?: boolean } }));
// The live quote of a token's swap (`state/automation-tokens.ts`, tested there): here only its answer matters.
vi.mock('./automation-tokens', () => ({ useTokenRoute: (action: unknown) => { if (action) f.asked.push(action); return action ? { ...f.live, retry() {} } : { status: 'idle', retry() {} }; } }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks,
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }));
vi.mock('../app/automation-reads', () => ({ automationSnapshot: async (owner: unknown) => ({ availability: null, overview: await f.overview(owner) }) }));
vi.mock('../app/automation-action', () => ({ canvasAutomationSteps: f.steps, createAutomation: f.create, changeAutomationState: f.state, replaceAutomationSchedule: f.replace,
  openAutomationOccurrence: f.open, automationHistory: f.history, editAutomation: f.editRule }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN' }) }));

const owner = { namespace: 'eip155' as const, address: '0x' + 'a'.repeat(40) }, ownerKey = `eip155:${owner.address}`, stranger = { namespace: 'eip155' as const, address: '0x' + 'b'.repeat(40) };
const route = { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 100 } as AssetRouteAction;
const workflow = { workflowId: 'w1', revision: 1, resourceEdges: [], nodes: [{ nodeId: 'swap', dependencies: [], actionType: 'asset.swap.exact-input' }, { nodeId: 'lend', dependencies: [], actionType: 'aave.supply' }] } as unknown as Workflow;
const capabilities: CapabilityView = { priceSource: 'chainlink', priceEvidence: 'PUBLIC_READ_ONLY', observable: ['ETH', 'BTC', 'SOL'], unavailable: [],
  routes: [{ asset: 'ETH', network: 'base', networkLabel: 'Base', base: 'ETH', quote: 'USDC', executable: true, reason: null, fundsClass: 'REAL_FUNDS' }] };
const rule = (patch: Partial<RuleView> = {}): RuleView => ({ ruleId: 'rule-1', name: 'Weekly ETH', kind: 'SCHEDULED_DCA', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, version: 3, timezone: 'UTC',
  schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' }, condition: null, watch: null,
  limits: { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null },
  action: { network: 'base', side: 'BUY', amount: '10', inputAsset: 'USDC', outputAsset: 'ETH', slippageBps: 100 } as unknown as RuleView['action'], source: null,
  nextEvaluationAt: '2026-01-12T09:00:00.000Z', lastEvaluationAt: null, lastOutcome: null, lastObservation: null, armed: null, attention: null, expiresAt: null, createdAt: '2026-01-01T00:00:00.000Z', pending: 0, ...patch });
const overview = (rules: RuleView[] = [], pending: OccurrenceView[] = []): OverviewView => ({ capabilities, rules, pending, recent: [], telegram: { available: false, linked: null } });
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

let host: HookHarness, storage: Map<string, string>, assign: ReturnType<typeof vi.fn>;
const controller = (props: Partial<Parameters<typeof useCanvasAutomationController>[0]> = {}) => host.render(() => useCanvasAutomationController({ workflow, owner, enabled: true, ...props }));
/** Renders until the pending reads have settled into state. */
const settled = async (props: Partial<Parameters<typeof useCanvasAutomationController>[0]> = {}) => { controller(props); await flush(); controller(props); await flush(); return controller(props); };
beforeEach(() => {
  vi.clearAllMocks(); f.asked.length = 0; f.live = { status: 'checking' }; host = new HookHarness(); storage = new Map(); assign = vi.fn();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { assign },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value), removeItem: (key: string) => void storage.delete(key) } }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  resetAutomationCards();
  f.overview.mockResolvedValue({ ok: true, value: overview() });
  f.steps.mockResolvedValue({ ok: true, value: { steps: [{ nodeId: 'swap', route }, { nodeId: 'lend', route: null }] } });
  f.create.mockResolvedValue({ ok: true, value: { ruleId: 'rule-1' } });
  f.state.mockResolvedValue({ ok: true, value: {} });
  f.replace.mockResolvedValue({ ok: true, value: { created: { ruleId: 'rule-2' } } });
  f.open.mockResolvedValue({ ok: true, value: { approvalUrl: '/approve?automation=occ-1' } });
  f.history.mockResolvedValue({ ok: true, value: { rule: rule({ state: 'ARCHIVED' }) } });
});
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

/** A draft recurring purchase, linked to the swap card and ready to create. */
async function draft() {
  (await settled()).add({ x: 10, y: 20 });
  let c = await settled();
  c.edit({ name: 'Weekly ETH' });
  expect(c.link('swap')).toBeNull();
  c = await settled();
  expect(c.action).toMatchObject({ kind: 'create', disabled: false });
  return c;
}

describe('Canvas Automation card: a native card of the existing engine', () => {
  it('reads nothing until a card is on the Canvas, and is not offered where automations are off', async () => {
    const off = await settled({ enabled: false });
    expect(off.available).toBe(false); expect(off.card).toBeNull();
    await settled();
    expect(f.overview).not.toHaveBeenCalled(); expect(f.steps).not.toHaveBeenCalled();
  });
  it('follows the linked swap and refuses to create against the old swap while another edit is waiting', async () => {
    const c = await draft();
    c.link(null);
    c.choosePurchase({ network: 'ethereum', native: 'ETH' });
    expect((await settled()).link('swap')).toBe(CARD_ISSUE.PURCHASE_MISMATCH);
    (await settled()).choosePurchase({ network: 'base', native: 'ETH' });
    expect((await settled()).link('swap')).toBeNull();
    expect((await settled()).card?.purchase).toBeUndefined();
    const editing = await settled({ editing: id => id === 'swap' });
    expect(editing.action.disabled).toBe(true);
    editing.act(); await flush();
    expect(f.create).not.toHaveBeenCalled();
  });
  it('holds one card per Canvas, kept in this browser beside the workflow and restored on reopen', async () => {
    const c = await draft();
    c.add({ x: 500, y: 500 });
    expect(readAutomationCard('w1')).toMatchObject({ kind: 'SCHEDULED_DCA', name: 'Weekly ETH', target: 'swap', position: { x: 10, y: 20 }, ruleId: null });
    resetAutomationCards();
    expect(JSON.parse(storage.get(automationCardKey('w1'))!)).toMatchObject({ name: 'Weekly ETH', target: 'swap' });
    expect((await settled()).card).toMatchObject({ name: 'Weekly ETH', target: 'swap' });
  });
  it('keeps an empty Canvas’s card across a reload (a new empty workflow) and moves it with the workflow that gets its first step', async () => {
    const empty = (workflowId: string) => ({ ...workflow, workflowId, nodes: [] }) as unknown as Workflow;
    (await settled({ workflow: empty('first-visit') })).add({ x: 1, y: 2 });
    (await settled({ workflow: empty('first-visit') })).edit({ name: 'Kept' });
    expect(readAutomationCard(EMPTY_CANVAS_SCOPE)).toMatchObject({ name: 'Kept' });
    host.unmount(); host = new HookHarness(); resetAutomationCards();
    expect((await settled({ workflow: empty('after-reload') })).card).toMatchObject({ name: 'Kept', position: { x: 1, y: 2 } });
    // The same workflow gets a step: its card follows it. Another workflow opened in the Editor would not take it.
    expect((await settled({ workflow: { ...workflow, workflowId: 'after-reload' } as Workflow })).card).toMatchObject({ name: 'Kept' });
    expect(readAutomationCard('after-reload')).toMatchObject({ name: 'Kept' }); expect(readAutomationCard(EMPTY_CANVAS_SCOPE)).toBeNull();
    expect((await settled({ workflow })).card).toBeNull();
  });
  it('links only what the engine reproduces; a refused link changes nothing', async () => {
    const c = await draft();
    expect(c.link('lend')).toBe(CARD_ISSUE.OPERATION_UNSUPPORTED);
    expect(c.link('gone')).toBe(CARD_ISSUE.OPERATION_MISSING);
    f.steps.mockResolvedValue({ ok: false, code: 'TEST_NETWORK_NOT_AVAILABLE' });
    host.unmount(); host = new HookHarness();
    const refused = await settled();
    expect(refused.link('swap')).toBe(CARD_ISSUE.TEST_NETWORK); expect(refused.action).toMatchObject({ kind: 'create', disabled: true, note: CARD_ISSUE.TEST_NETWORK });
    f.steps.mockResolvedValue({ ok: true, value: { steps: [{ nodeId: 'swap', route }, { nodeId: 'lend', route: null }] } });
    host.unmount(); host = new HookHarness(); await settled();
    expect(readAutomationCard('w1')?.target).toBe('swap');
    c.edit({ kind: 'DAILY_WATCH', target: null });
    expect((await settled()).link('swap')).toBe(CARD_ISSUE.WATCH_NO_OPERATION);
  });
});

describe('Canvas Automation card: a swap of any token by its network and address', () => {
  const token = { network: 'base', mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' } as const;
  const tokenRoute = { asset: 'TOKEN', token, side: 'BUY', network: 'base', amount: '10', slippageBps: 50 } as const;
  const tokenCapabilities: CapabilityView = { ...capabilities, tokenPrices: { source: 'coingecko', maxAgeSeconds: 900, minCheckEveryMinutes: 5 } };
  beforeEach(() => {
    f.steps.mockResolvedValue({ ok: true, value: { steps: [{ nodeId: 'swap', route: tokenRoute }, { nodeId: 'lend', route }] } });
    f.overview.mockResolvedValue({ ok: true, value: { ...overview(), capabilities: tokenCapabilities } });
  });
  it('is created only while a live route answers for exactly that operation', async () => {
    (await settled()).add({ x: 0, y: 0 }); (await settled()).edit({ name: 'Weekly cbBTC' });
    expect((await settled()).link('swap')).toBeNull();
    let c = await settled();
    expect(f.asked.at(-1)).toEqual(tokenRoute); expect(c.action).toMatchObject({ kind: 'create', disabled: true, note: CARD_ISSUE.ROUTE_CHECKING });
    c.act(); await flush(); expect(f.create).not.toHaveBeenCalled();
    f.live = { status: 'unavailable', text: 'No liquid pool is available for this pair and amount.', temporary: false };
    c = await settled(); expect(c.action).toMatchObject({ disabled: true, note: 'No liquid pool is available for this pair and amount.' });
    c.act(); await flush(); expect(f.create).not.toHaveBeenCalled();
    f.live = { status: 'ready' };
    c = await settled(); expect(c.action).toMatchObject({ kind: 'create', disabled: false });
    c.act(); await flush();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'SCHEDULED_DCA', action: { kind: 'ROUTE', ...tokenRoute } }), expect.any(String));
  });
  it('a new card watches nothing by itself, and is created only once the person chose an asset', async () => {
    (await settled()).add({ x: 0, y: 0 });
    expect((await settled()).card!.watch).toEqual([]);
    (await settled()).edit({ kind: 'DAILY_WATCH', name: 'Round' });
    expect((await settled()).action).toMatchObject({ disabled: true, note: CARD_ISSUE.WATCH_REQUIRED });
    (await settled()).edit({ watch: ['ETH'] });
    expect((await settled()).action).toMatchObject({ kind: 'create', disabled: false });
  });
  it('a price trigger watches the token its operation trades, and a listed asset again when it is linked to one', async () => {
    (await settled()).add({ x: 0, y: 0 }); (await settled()).edit({ name: 'Dip', kind: 'PRICE_TRIGGER', threshold: '90000' });
    expect((await settled()).link('swap')).toBeNull(); expect((await settled()).card).toMatchObject({ target: 'swap', token });
    expect((await settled()).link('lend')).toBeNull();
    const c = await settled(); expect(c.card).toMatchObject({ target: 'lend', asset: 'ETH' }); expect(c.card!.token).toBeUndefined();
  });
  it('the exact token chosen before linking stays the one watched when the operation trades it, listed asset or not', async () => {
    const weth = { network: 'base', mint: '0x4200000000000000000000000000000000000006', decimals: 18, symbol: 'WETH' } as const;
    f.steps.mockResolvedValue({ ok: true, value: { steps: [{ nodeId: 'swap', route: { asset: 'WETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 100 } }, { nodeId: 'lend', route }] } });
    f.live = { status: 'ready' };
    (await settled()).add({ x: 0, y: 0 }); (await settled()).edit({ name: 'WETH dip', kind: 'PRICE_TRIGGER', threshold: '3000', token: weth });
    expect((await settled()).link('swap')).toBeNull();
    let c = await settled(); expect(c.card).toMatchObject({ target: 'swap', token: weth });
    // The other order, linked first and chosen by address after: the same card. The live route is asked for that exact token.
    c.edit({ token: undefined }); (await settled()).edit({ token: weth });
    c = await settled(); expect(c.action).toMatchObject({ kind: 'create', disabled: false });
    expect(f.asked.at(-1)).toMatchObject({ asset: 'TOKEN', token: weth, side: 'BUY', network: 'base', amount: '10' });
    c.act(); await flush();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ condition: expect.objectContaining({ asset: 'TOKEN', token: weth }), action: expect.objectContaining({ asset: 'TOKEN', token: weth }) }), expect.any(String));
  });
  it('an alert on a token needs no route, whatever wallet is connected', async () => {
    const solana = { network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'Bonk' } as const;
    (await settled()).add({ x: 0, y: 0 }); (await settled()).edit({ name: 'Bonk dip', kind: 'PRICE_TRIGGER', threshold: '0.00001', token: solana });
    const c = await settled(); expect(c.action).toMatchObject({ kind: 'create', disabled: false }); expect(f.asked).toEqual([]);
    c.act(); await flush();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ action: null, condition: expect.objectContaining({ asset: 'TOKEN', token: solana }) }), expect.any(String));
  });
});

describe('Canvas Automation card: one canonical automation, never a duplicate', () => {
  it('creates through the engine’s own create with the card’s key, without simulating, opening a review or signing', async () => {
    const c = await draft(), key = cardProposalId(readAutomationCard('w1')!);
    c.act(); await flush();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'SCHEDULED_DCA', name: 'Weekly ETH',
      action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 100 }, limits: expect.objectContaining({ maxAmountPerExecution: '10' }) }), key);
    expect(key).toMatch(/^canvas\.[a-f0-9]{24}$/);
    expect(f.open).not.toHaveBeenCalled(); expect(assign).not.toHaveBeenCalled();
    expect(readAutomationCard('w1')).toMatchObject({ ruleId: 'rule-1', owner: ownerKey });
  });
  it('starts one creation for repeated clicks, and a retry after a lost answer reuses the same key', async () => {
    const c = await draft(), pending = deferred<{ ok: false; code: string }>();
    f.create.mockReturnValueOnce(pending.promise);
    c.act(); c.act(); controller().act();
    expect(f.create).toHaveBeenCalledTimes(1);
    pending.resolve({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }); await flush();
    expect(readAutomationCard('w1')?.ruleId).toBeNull();
    (await settled()).act(); await flush();
    expect(f.create).toHaveBeenCalledTimes(2);
    expect(f.create.mock.calls[1]![2]).toBe(f.create.mock.calls[0]![2]);
  });
  it('adopts the rule the server already created for this card instead of creating again', async () => {
    await draft();
    f.overview.mockResolvedValue({ ok: true, value: overview([rule({ proposalId: cardProposalId(readAutomationCard('w1')!) })]) });
    host.unmount(); host = new HookHarness();
    const c = await settled();
    expect(readAutomationCard('w1')).toMatchObject({ ruleId: 'rule-1', owner: ownerKey });
    expect(c.action.kind).toBe('status');
    c.act(); await flush();
    expect(f.create).not.toHaveBeenCalled();
  });
  it('keeps the active rule visible when proof changes while creation is pending', async () => {
    const c = await draft(), pending = deferred<{ ok: true; value: { ruleId: string } }>();
    f.create.mockReturnValueOnce(pending.promise);
    c.act();
    const renewed = { session: 'renewed' };
    await settled(renewed);
    f.overview.mockResolvedValue({ ok: true, value: overview([rule()]) });
    pending.resolve({ ok: true, value: { ruleId: 'rule-1' } }); await flush();
    expect((await settled(renewed)).rule?.state).toBe('ACTIVE');
    expect(f.create).toHaveBeenCalledTimes(1);
  });
  it('keeps daily watch search available during proof renewal without carrying over the private overview', async () => {
    const supported: OverviewView = { ...overview([rule()]), capabilities: { ...capabilities,
      tokenPrices: { source: 'coingecko', maxAgeSeconds: 300, minCheckEveryMinutes: 5 } } };
    f.overview.mockResolvedValueOnce({ ok: true, value: supported });
    const empty = await settled();
    expect(empty.watchTokenSearch).toBe(false);
    empty.add({ x: 10, y: 20 });
    (await settled()).edit({ kind: 'DAILY_WATCH', name: 'Canvas tokens', watch: ['ETH', 'BTC'] });
    expect((await settled()).watchTokenSearch).toBe(true);

    const renewed = { session: 'renewed' };
    const loading = controller(renewed);
    expect(loading).toMatchObject({ watchTokenSearch: true, overview: null, loading: true, action: { disabled: true } });
    loading.act();
    expect(f.create).not.toHaveBeenCalled();
    // The next successful response is authoritative if discovery has been disabled.
    expect((await settled(renewed)).watchTokenSearch).toBe(false);
  });
  it('reloads both refused reads when the same wallet renews its proof without replaying creation', async () => {
    await draft();
    f.overview.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    f.steps.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    expect((await settled({ session: 'expired' })).action.kind).toBe('verify');
    expect((await settled({ session: 'renewed' })).action).toMatchObject({ kind: 'create', disabled: false });
    expect(f.create).not.toHaveBeenCalled();
  });
  it('does not create while the wallet is unverified, the engine has not answered, or editing is paused', async () => {
    const c = await draft();
    f.overview.mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    host.unmount(); host = new HookHarness();
    const unverified = await settled();
    expect(unverified.action.kind).toBe('verify');
    unverified.act(); (await settled({ paused: true })).act(); void c; await flush();
    expect(f.create).not.toHaveBeenCalled();
  });
});

describe('Canvas Automation card: the same automation in every interface', () => {
  const proposal = { occurrenceId: 'occ-1', ruleId: 'rule-1' } as unknown as OccurrenceView;
  it('opens an automation made elsewhere with the server’s own configuration, creating and changing nothing', async () => {
    const made = rule({ name: 'From Telegram', schedule: { frequency: 'DAILY', weekday: null, time: '18:30' }, timezone: 'America/Sao_Paulo' });
    f.overview.mockResolvedValue({ ok: true, value: overview([made]) });
    openRuleInCanvas(workflow, made, owner);
    const c = await settled();
    expect(c.card).toMatchObject({ ruleId: 'rule-1', owner: ownerKey, name: 'From Telegram', frequency: 'DAILY', time: '18:30', timezone: 'America/Sao_Paulo' });
    expect(c.rule).toBe(made); expect(c.action).toMatchObject({ kind: 'status', label: 'Automation active' });
    expect(f.create).not.toHaveBeenCalled(); expect(f.replace).not.toHaveBeenCalled(); expect(f.state).not.toHaveBeenCalled();
  });
  it('shows the server’s state after a change made elsewhere (paused in the chat or Telegram)', async () => {
    f.overview.mockResolvedValue({ ok: true, value: overview([rule()]) });
    openRuleInCanvas(workflow, rule(), owner);
    expect((await settled()).action.label).toBe('Automation active');
    f.overview.mockResolvedValue({ ok: true, value: overview([rule({ state: 'PAUSED', version: 4 })]) });
    window.dispatchEvent(new Event('focus'));
    expect((await settled()).action.label).toBe('Automation paused');
  });
  it('asks nothing on its interval while the tab is hidden, and once when the person comes back', async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
    vi.stubGlobal('document', page); vi.useFakeTimers();
    try {
      f.overview.mockResolvedValue({ ok: true, value: overview([rule()]) });
      openRuleInCanvas(workflow, rule(), owner);
      await settled();
      const opened = f.overview.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(f.overview).toHaveBeenCalledTimes(opened);
      // The browser tells of the return twice.
      page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(1);
      expect(f.overview).toHaveBeenCalledTimes(opened + 1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.overview).toHaveBeenCalledTimes(opened + 2);
      // The network is not back yet: the card keeps what it shows. An answer that refuses is shown.
      const again = async (answer: Error) => { f.overview.mockRejectedValueOnce(answer); await vi.advanceTimersByTimeAsync(1_000); window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(1); return controller(); };
      expect((await again(new TypeError('Failed to fetch'))).rule?.ruleId).toBe('rule-1');
      expect((await again(new Error('WALLET_SESSION_REQUIRED'))).rule).toBeNull();
    } finally { host.unmount(); vi.useRealTimers(); }
  });
  it('after a reload, waits for the page to know whether the wallet is proven: one read, and the card never empties under an open list', async () => {
    f.overview.mockResolvedValue({ ok: true, value: overview([rule()]) });
    openRuleInCanvas(workflow, rule(), owner);
    const unknown = { session: 'unknown', checking: true };
    expect(await settled(unknown)).toMatchObject({ rule: null, loading: true, action: { disabled: true } });
    expect(f.overview).not.toHaveBeenCalled();
    const proven = { session: 'proven', checking: false };
    expect((await settled(proven)).rule?.state).toBe('ACTIVE');
    for (let render = 0; render < 3; render++) expect((await settled(proven)).rule?.state).toBe('ACTIVE');
    expect(f.overview).toHaveBeenCalledTimes(1);
  });
  it('reads the server again when the Canvas comes back on screen (after the Automations page changed the rule)', async () => {
    f.overview.mockResolvedValue({ ok: true, value: overview([rule()]) });
    openRuleInCanvas(workflow, rule(), owner);
    expect((await settled()).action.label).toBe('Automation active');
    await settled({ visible: false });
    f.overview.mockResolvedValue({ ok: true, value: overview([rule({ state: 'PAUSED', version: 4 })]) });
    expect((await settled({ visible: true })).action.label).toBe('Automation paused');
  });
  it('pauses, resumes and cancels through the engine’s own state change, at the version it read', async () => {
    f.overview.mockResolvedValue({ ok: true, value: overview([rule()]) });
    openRuleInCanvas(workflow, rule(), owner);
    (await settled()).setState('PAUSE'); await flush();
    expect(f.state).toHaveBeenLastCalledWith(owner, 'rule-1', 3, 'PAUSE');
    (await settled()).setState('ARCHIVE'); await flush();
    expect(f.state).toHaveBeenLastCalledWith(owner, 'rule-1', 3, 'ARCHIVE');
    expect(readAutomationCard('w1')?.ruleId).toBe('rule-1');
  });
  it('MASTER-003 P13: a change sent from the Canvas drops what the Automations page remembers, also when its answer is lost', async () => {
    f.overview.mockResolvedValue({ ok: true, value: overview([rule()]) }); openRuleInCanvas(workflow, rule(), owner);
    for (const answer of [Promise.resolve({ ok: true, value: {} }), Promise.reject(new Error('network'))]) {
      const c = await settled(); keepPage('automations', 'w', 'rules'); f.state.mockReturnValueOnce(answer); c.setState('PAUSE'); await flush();
      expect(recallPage('automations', 'w')).toBeNull();
    }
  });
  it('saves a schedule change as the engine’s own replacement of that rule and follows the replacement', async () => {
    f.overview.mockResolvedValue({ ok: true, value: overview([rule()]) });
    openRuleInCanvas(workflow, rule(), owner);
    (await settled()).edit({ time: '10:15' });
    const c = await settled();
    expect(c.action).toMatchObject({ kind: 'save', disabled: false });
    c.act(); await flush();
    expect(f.replace).toHaveBeenCalledExactlyOnceWith(owner, 'rule-1', 3, { frequency: 'WEEKLY', weekday: 1, time: '10:15' });
    expect(f.create).not.toHaveBeenCalled();
    expect(readAutomationCard('w1')?.ruleId).toBe('rule-2');
  });
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P06): the condition of a saved trigger is changed here too, whole, at the version that was read.
  it('changes a condition with several parts as the rule\'s own edit, and keeps everything else of the rule', async () => {
    const leaf = (id: string, asset: 'ETH' | 'BTC', value: string) => ({ op: 'IS' as const, id, metric: 'PRICE' as const, comparison: 'LT' as const, value, subject: { asset } });
    const expression = { version: 1 as const, checkEveryMinutes: 15, root: { op: 'AND' as const, id: 'g', nodes: [leaf('a', 'ETH', '3000'), leaf('b', 'BTC', '90000')] } };
    const saved = rule({ kind: 'PRICE_TRIGGER', name: 'Both', schedule: null, condition: null, action: null, telegramEnabled: true, expression });
    f.overview.mockResolvedValue({ ok: true, value: overview([saved]) }); f.editRule.mockResolvedValue({ ok: true, value: { ...saved, version: 4 } });
    openRuleInCanvas(workflow, saved, owner);
    // Nothing is being changed: the card only shows the rule.
    expect((await settled()).change).toBeNull();
    (await settled()).edit(cardCondition(saved)!); expect((await settled()).change).toBeNull();
    const draft = (await settled()).card!.expression! as unknown as { nodes: object[] };
    (await settled()).edit({ expression: { ...draft, nodes: [{ ...draft.nodes[0], value: '2800' }, draft.nodes[1]] } as never });
    let c = await settled(); expect(c.action).toMatchObject({ kind: 'save', disabled: false });
    c.act(); await flush();
    expect(f.editRule).toHaveBeenCalledExactlyOnceWith(owner, 'rule-1', 3, expect.objectContaining({ kind: 'PRICE_TRIGGER', name: 'Both', action: null, expression: { ...expression, root: { ...expression.root, nodes: [leaf('a', 'ETH', '2800'), leaf('b', 'BTC', '90000')] } } }), true);
    expect(f.create).not.toHaveBeenCalled(); expect(f.replace).not.toHaveBeenCalled(); c = await settled(); expect(c.card?.expression).toBeUndefined();
  });
  it('sends no condition that does not read: the part is named and the rule stays as it is', async () => {
    const saved = rule({ kind: 'PRICE_TRIGGER', schedule: null, condition: null, action: null, telegramEnabled: true, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'a', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } } } });
    f.overview.mockResolvedValue({ ok: true, value: overview([saved]) }); openRuleInCanvas(workflow, saved, owner);
    const held = cardCondition(saved)!; (await settled()).edit({ ...held, expression: { ...held.expression, value: '' } as never });
    const c = await settled(); expect(c.change).toMatchObject({ ok: false }); expect(c.action.disabled).toBe(true); c.act(); await flush(); expect(f.editRule).not.toHaveBeenCalled();
  });
  it('opens a pending proposal on the existing review page; it signs and sends nothing itself', async () => {
    f.overview.mockResolvedValue({ ok: true, value: overview([rule({ pending: 1 })], [proposal]) });
    openRuleInCanvas(workflow, rule(), owner);
    const c = await settled();
    expect(c.pending).toEqual([proposal]); expect(c.action).toMatchObject({ kind: 'review', label: 'Review proposal' });
    c.act(); await flush();
    expect(f.open).toHaveBeenCalledExactlyOnceWith(owner, 'occ-1');
    expect(assign).toHaveBeenCalledExactlyOnceWith('/approve?automation=occ-1');
  });
  it('acts for the owning wallet only: another wallet reads and changes nothing of it', async () => {
    openRuleInCanvas(workflow, rule(), owner);
    f.overview.mockResolvedValue({ ok: true, value: overview([rule({ ruleId: 'other-wallet-rule' })]) });
    const c = await settled({ owner: stranger });
    expect(c.rule).toBeNull(); expect(c.action).toMatchObject({ kind: 'status', disabled: true, label: 'Connect the wallet that owns this automation.' });
    c.act(); c.setState('ARCHIVE'); await flush();
    expect(f.state).not.toHaveBeenCalled(); expect(f.replace).not.toHaveBeenCalled(); expect(f.history).not.toHaveBeenCalled();
  });
  it('reads a cancelled automation by its id, and says so when the server no longer knows one', async () => {
    openRuleInCanvas(workflow, rule(), owner);
    expect((await settled()).action.label).toBe('Automation cancelled');
    expect(f.history).toHaveBeenCalledWith(owner, 'rule-1');
    f.history.mockResolvedValue({ ok: false, code: 'AUTOMATION_NOT_FOUND' });
    host.unmount(); host = new HookHarness();
    expect((await settled()).action.label).toBe('This automation is no longer available.');
  });
  it('removing the card from the Canvas leaves the automation untouched', async () => {
    f.overview.mockResolvedValue({ ok: true, value: overview([rule()]) });
    openRuleInCanvas(workflow, rule(), owner);
    (await settled()).remove();
    expect(readAutomationCard('w1')).toBeNull(); expect(storage.has(automationCardKey('w1'))).toBe(false);
    expect(f.state).not.toHaveBeenCalled();
    writeAutomationCard('w1', null);
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: a rule whose condition the Canvas has no fields for', () => {
  it('is shown and can be paused, and nothing the card holds can overwrite it', async () => {
    const saved = rule({ kind: 'PRICE_TRIGGER', schedule: null, action: null, telegramEnabled: true, expression: { version: 1, checkEveryMinutes: 15, root: { op: 'NOT', id: 'n', node: { op: 'IS', id: 'c', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } } } } });
    f.overview.mockResolvedValue({ ok: true, value: overview([saved]) }); openRuleInCanvas(workflow, saved, owner); let c = await settled();
    expect(c.rule).toEqual(saved); c.edit({ threshold: '1', time: '10:15', asset: 'BTC' }); c = await settled();
    expect(c.action).toMatchObject({ kind: 'status', label: 'Automation active' }); expect(c.check).toBeNull(); c.act(); await flush(); expect(f.create).not.toHaveBeenCalled(); expect(f.replace).not.toHaveBeenCalled();
    c.setState('PAUSE'); await flush(); expect(f.state).toHaveBeenCalledExactlyOnceWith(owner, 'rule-1', 3, 'PAUSE');
  });
});

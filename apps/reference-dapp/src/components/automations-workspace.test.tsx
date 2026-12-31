// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { GuardianView } from '../automations/guardian';
import { alertOf, guardianRule, guardianView, reading, report, target, without } from '../test-utils/guardian-fixture';
import { HookHarness, deferred } from '../test-utils/hook-harness';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { AccountTelegram, forgetTelegramCodes, usePendingSignatures, AutomationInbox, AutomationsWorkspace, CreateForm, draftOfHandoff, draftOfRule, HistoryPanel, bpsToPercent, percentToBps, type RouteWallet } from './automations-workspace';
import { createTelegramLinkCode, unlinkTelegram } from '../app/automation-action';
import { AutomationTokenPicker, TokenIdentity, TokenRouteNote, WatchTokens } from './automation-token-picker';
import { ConditionPreview, ConditionReadings } from './condition-report';
import { validateAutomationInput, type AutomationInput } from '../automations/definition';
import { draftOfReuse } from '../domain/automation-form';
import { METRICS, type Expression } from '../automations/expression';
import { draftOf, type DraftNode } from '../domain/condition-draft';
import { automationHandoffPath, readAutomationHandoff } from '../domain/automation-link';
import { inTimeZone, OWN_CLOCK_ZONE } from '../domain/automation-zone';
import { portuguese } from '../i18n/pt';
import styles from './condition-editor.module.css';
import { WalletProof } from './wallet-proof';
import { ZoneChoice } from './zone-choice';
import { forgetPages, keepPage, recallPage } from '../state/page-memory';
import type { CapabilityView, OverviewView } from '../automations/views';
const f = vi.hoisted(() => ({ overview: vi.fn(), edit: vi.fn(), reuse: vi.fn(), create: vi.fn(), history: vi.fn(), enabled: true, availability: null as null | { enabled: boolean; code: string | null } | Error,
  reads: [] as string[], signals: [] as (AbortSignal | undefined)[],
  asked: [] as unknown[], privy: null as null | { ready: boolean; userId: string | null }, live: { status: 'checking' } as { status: string; text?: string; temporary?: boolean; expected?: string; symbol?: string } }));
// The live quote of a token's swap (`state/automation-tokens.ts`, tested there): here only its answer matters.
vi.mock('../state/automation-tokens', () => ({ useTokenRoute: (action: { token: unknown } | null) => { if (action) f.asked.push(action); return action ? { ...f.live, retry() {} } : { status: 'idle', retry() {} }; } }));
vi.mock('./automation-token-picker', () => ({ AutomationTokenPicker: () => null, WatchTokens: () => null, TokenRouteNote: () => null, TokenIdentity: () => null }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
// BUILD-FLOFI-LIVE-CANVAS-WALLET-ACTIVITY-001: the reads go through ONE GET (`app/automation-reads.ts`): availability (first read only) and the
// owner's overview together. This stand-in answers them from the same fixtures the Server Actions used to.
vi.mock('../app/automation-reads', () => ({ AUTOMATIONS_OFF: new Set(['AUTOMATIONS_NOT_ENABLED', 'AUTOMATION_CONFIGURATION_INVALID']),
  automationSnapshot: async (o: unknown, scope: 'all' | 'overview' | 'availability' = 'all', signal?: AbortSignal) => {
    f.reads.push(scope);
    f.signals.push(signal);
    if (scope !== 'overview' && f.availability instanceof Error) throw f.availability;
    const availability = scope !== 'overview' ? f.availability ?? { enabled: f.enabled, code: f.enabled ? null : 'AUTOMATIONS_NOT_ENABLED' } : null;
    return { availability, overview: o && scope !== 'availability' ? await f.overview(o) : null };
  } }));
vi.mock('../app/automation-action', () => ({ editAutomation: f.edit, createAutomation: f.create, reuseAutomation: f.reuse, automationHistory: f.history, automationOverview: (o: unknown) => f.overview(o),
  changeAutomationState: vi.fn(), createTelegramLinkCode: vi.fn(), dismissAutomationOccurrence: vi.fn(), openAutomationOccurrence: vi.fn(), prepareWatchProposal: vi.fn(), rebindAutomation: vi.fn(), unlinkTelegram: vi.fn() }));
vi.mock('../accounts/privy-context', () => ({ currentFloFiPrivy: () => f.privy }));
vi.mock('../app/workflow-action', () => ({ listWorkflows: async () => ({ ok: true, value: { items: [] } }) }));
vi.mock('../app/guardian-action', () => ({ prepareGuardian: vi.fn() }));
vi.mock('./wallet-proof', () => ({ WalletProof: () => null }));
vi.mock('./canvas-automation', () => ({ CanvasAutomation: () => null }));
vi.mock('./delegated-automations', () => ({ useDelegation: () => ({ refresh: vi.fn(), overview: null }), AuthorizationReview: () => null, DelegatedAuthorizations: () => null, DelegatedCreate: () => null, DELEGATION_ERROR_TEXT: { EXECUTOR_FUNDED_GAS_RETIRED: 'Automatic execution is retired.' } }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', t: (value: string, ...args: unknown[]) => value.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])) }) }));
const owner = { namespace: 'eip155' as const, address: '0x' + 'a'.repeat(40) }, other = { ...owner, address: '0x' + 'b'.repeat(40) };
const capabilities: CapabilityView = { priceSource: 'chainlink', priceEvidence: 'PUBLIC_READ_ONLY', observable: ['ETH'], unavailable: [], routes: [{ asset: 'ETH', network: 'base', networkLabel: 'Base', base: 'ETH', quote: 'USDC', executable: true, reason: null, fundsClass: 'REAL_FUNDS' },
  { asset: 'WETH', network: 'base', networkLabel: 'Base', base: 'WETH', quote: 'USDC', executable: true, reason: null, fundsClass: 'REAL_FUNDS' }] };
const overview: OverviewView = { capabilities, rules: [], pending: [], recent: [], telegram: { available: false, linked: null } };
type Props = Record<string, unknown> & { children?: ReactNode };
type Element = ReactElement<Props>;
function nodes(value: ReactNode): Element[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!isValidElement(value)) return [];
  return [value as Element, ...nodes((value as Element).props.children)];
}
function textOf(value: ReactNode): string { return Array.isArray(value) ? value.map(textOf).join('') : isValidElement(value) ? textOf((value as Element).props.children) : value == null ? '' : String(value); }
function find(tree: ReactNode, match: (e: Element) => boolean) { const target = nodes(tree).find(match); expect(target).toBeDefined(); return target!.props; }
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
let host: HookHarness;
let tab: EventTarget & { visibilityState: 'visible' | 'hidden' };
let browser: EventTarget;
beforeEach(() => {
  vi.clearAllMocks(); forgetTelegramCodes(); forgetPages(); f.privy = null; host = new HookHarness(); f.enabled = true; f.availability = null; f.reads = []; f.signals = []; f.asked.length = 0; f.live = { status: 'checking' };
  tab = Object.assign(new EventTarget(), { visibilityState: 'visible' as const });
  browser = Object.assign(new EventTarget(), { location: { search: '' } });
  vi.spyOn(browser, 'addEventListener'); vi.spyOn(browser, 'removeEventListener');
  vi.stubGlobal('document', tab); vi.stubGlobal('window', browser);
  vi.stubGlobal('requestAnimationFrame', (work: () => void) => work());
  f.overview.mockResolvedValue({ ok: true, value: overview }); f.create.mockResolvedValue({ ok: true, value: { ruleId: 'persisted-rule' } });
});
afterEach(() => { host.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const work = (wallet = owner) => host.render(() => AutomationsWorkspace({ owner: wallet }));
const focus = () => browser.dispatchEvent(new Event('focus'));
function visibility(state: typeof tab.visibilityState) {
  tab.visibilityState = state;
  tab.dispatchEvent(new Event('visibilitychange'));
}
const form = (initial: Parameters<typeof CreateForm>[0]['initial'] = { name: 'Weekly ETH', amount: '10' }, caps = capabilities) => host.render(() => CreateForm({ owner, capabilities: caps, busy: false, run: async task => (await task()).ok, initial }));
const submit = async (tree: ReactNode) => { await (find(tree, e => e.type === 'form').onSubmit as (event: { preventDefault(): void }) => Promise<void>)({ preventDefault() {} }); };
const change = (tree: ReactNode, label: string, value: string) => (find(tree, e => e.props['aria-label'] === label).onChange as (e: unknown) => void)({ currentTarget: { value } });

describe('Guided automation creation', () => {
  it('discloses action, schedule and review in order, then persists exactly once with existing defaults', async () => {
    let tree = form(); expect(textOf(tree)).toContain('What do you want to do?'); expect(textOf(tree)).not.toContain('Max amount per period'); expect(textOf(tree)).not.toContain('Create automation');
    await submit(tree); tree = form(); expect(textOf(tree)).toContain('When should it happen?'); expect(textOf(tree)).toContain('Advanced settings');
    change(tree, 'Time zone', 'Europe/Lisbon'); await submit(form()); tree = form();
    expect(textOf(tree)).toContain('Review and authorize'); expect(textOf(tree)).toContain('Every Monday at 09:00 (Europe/Lisbon)'); expect(textOf(tree)).toContain('Max price difference1%'); expect(textOf(tree)).not.toContain('bps'); expect(textOf(tree)).not.toMatch(/Ask me before|Limits bound|on-chain|manifest review|Not set|Cooldown|Max per execution|Max amount per period|Max proposals per period|Max price difference limit/i);
    await submit(tree); expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'SCHEDULED_DCA', action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 100 }, limits: expect.objectContaining({ maxAmountPerExecution: '10', cooldownMinutes: 0 }), schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' } }));
  });
  describe('KAN-114: a recurring deposit in Aave V3', () => {
    const market = (network: string, networkLabel: string, assets: readonly string[], executable = true) => ({ protocol: 'AAVE_V3' as const, network, networkLabel, assets, executable, reason: executable ? null : 'MAINNET_HANDOFF_DISABLED_BY_POLICY' });
    const able: CapabilityView = { ...capabilities, supplies: [market('ethereum', 'Ethereum', ['USDC', 'WETH'], false), market('base', 'Base', ['USDC', 'WETH', 'EURC']), market('arbitrum-one', 'Arbitrum One', ['USDC', 'ARB'])] };
    const draw = (initial: Parameters<typeof form>[0] = { name: 'Friday deposit' }) => form(initial, able), next = (tree: ReactNode) => find(tree, e => e.type === 'button' && e.props.type === 'submit').disabled, options = (tree: ReactNode, label: string) => nodes(find(tree, e => e.props['aria-label'] === label).children).filter(e => e.type === 'option').map(textOf);
    it('asks for the network, the asset and the amount, chooses none of them, and creates exactly what was chosen', async () => {
      change(draw(), 'Prepare', 'SUPPLY'); let tree = draw(); expect(textOf(tree)).toContain('Recurring deposit'); expect(nodes(tree).some(e => e.props['aria-label'] === 'Side')).toBe(false); expect(next(tree)).toBe(true);
      expect(find(tree, e => e.props['aria-label'] === 'Network').value).toBe(''); expect(options(tree, 'Network')).toEqual(['Choose a network', 'Ethereum — not available here', 'Base', 'Arbitrum One']); expect(options(tree, 'Asset')).toEqual(['Choose an asset']);
      change(tree, 'Network', 'base'); tree = draw(); expect(options(tree, 'Asset')).toEqual(['Choose an asset', 'USDC', 'WETH', 'EURC']); expect(next(tree)).toBe(true);
      change(tree, 'Asset', 'USDC'); change(draw(), 'Amount (USDC)', '100'); expect(next(draw())).toBe(false); await submit(draw());
      change(draw(), 'Day', '5'); change(draw(), 'Time', '14:30'); change(draw(), 'Time zone', 'UTC'); expect(textOf(draw())).not.toContain('Max price difference'); expect(textOf(draw())).toContain('Max per execution (USDC)');
      await submit(draw()); expect(textOf(draw())).toContain('Deposit 100 USDC in Aave V3 on Base'); expect(textOf(draw())).toContain('Every Friday at 14:30 (UTC)'); expect(textOf(draw())).not.toMatch(/→|Max price difference|buy|sell/i); expect(f.create).not.toHaveBeenCalled();
      await submit(draw()); expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, { version: 1, kind: 'SCHEDULED_DCA', name: 'Friday deposit', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'UTC' }, action: { kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount: '100' },
        limits: { maxAmountPerExecution: '100', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null });
    });
    it('another asset never keeps the amount of the one before, a network without the asset asks for it again, and a trade never lends a deposit its network', () => {
      const chosen = { name: 'x', source: 'SUPPLY' as const, network: 'base', supplyAsset: 'EURC', amount: '100', maxPerExecution: '100' };
      change(draw(chosen), 'Asset', 'WETH'); expect(find(draw(chosen), e => e.props['aria-label'] === 'Amount (WETH)').value).toBe('');
      host.unmount(); host = new HookHarness(); change(draw(chosen), 'Network', 'arbitrum-one'); expect(find(draw(chosen), e => e.props['aria-label'] === 'Asset').value).toBe(''); expect(next(draw(chosen))).toBe(true);
      host.unmount(); host = new HookHarness(); change(draw({ name: 'x', amount: '10' }), 'Prepare', 'SUPPLY'); expect(find(draw(), e => e.props['aria-label'] === 'Network').value).toBe(''); change(draw(), 'Prepare', 'ROUTE'); expect(textOf(draw())).toContain('Side');
    });
    it('is not offered where the server names no market, and one it does not hand over says why', () => {
      expect(textOf(form())).not.toContain('A deposit in Aave');
      host.unmount(); host = new HookHarness(); const tree = draw({ name: 'x', source: 'SUPPLY', network: 'ethereum', supplyAsset: 'USDC', amount: '1' }); expect(textOf(tree)).toContain('Real-funds automations are disabled on this deployment.'); expect(next(tree)).toBe(true);
    });
    it('says why it cannot be created at every step, for no market at all, and for a market without the asset', () => {
      const off = 'Real-funds automations are disabled on this deployment.', reasons = (tree: ReactNode) => nodes(tree).filter(e => e.type === 'p' && e.props.role === 'status').map(textOf), chosen = { name: 'x', source: 'SUPPLY' as const, network: 'ethereum', supplyAsset: 'USDC', amount: '100' };
      const at = (initialStep: number, initial: NonNullable<Parameters<typeof form>[0]>, caps = able) => { host.unmount(); host = new HookHarness(); return host.render(() => CreateForm({ owner, capabilities: caps, busy: false, run: async task => (await task()).ok, initial, initialStep })); };
      for (const step of [1, 2, 3]) { const tree = at(step, chosen); expect(reasons(tree), String(step)).toEqual([off]); expect(next(tree)).toBe(true); expect(reasons(at(step, { ...chosen, network: 'base' })), String(step)).toEqual([]); }
      // Nothing to choose: the server's reason is there before anything is.
      const closed = { ...able, supplies: able.supplies!.map(item => ({ ...item, executable: false, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' })) }, open = { name: 'x', source: 'SUPPLY' as const };
      expect(reasons(at(1, open, closed))).toEqual([off]); expect(reasons(at(1, open))).toEqual([]);
      for (const step of [1, 3]) { const tree = at(step, { ...chosen, network: 'arbitrum-one', supplyAsset: 'EURC' }); expect(reasons(tree), String(step)).toEqual(['FloFi cannot repeat a deposit of this asset in Aave on this network. Choose another asset.']); expect(next(tree)).toBe(true); }
    });
    it('takes no amount before its asset is chosen, so a typed number never disappears', () => {
      const amount = (tree: ReactNode, label: string) => find(tree, e => e.props['aria-label'] === label).disabled; change(draw(), 'Prepare', 'SUPPLY'); expect(amount(draw(), 'Amount')).toBe(true);
      change(draw(), 'Network', 'base'); expect(amount(draw(), 'Amount')).toBe(true); change(draw(), 'Asset', 'USDC'); expect(amount(draw(), 'Amount (USDC)')).toBe(false);
    });
    it('a link from a chat and a saved rule open it filled in; the edit keeps what was not changed', async () => {
      const input: AutomationInput = { version: 1, kind: 'SCHEDULED_DCA', name: 'Friday deposit', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'UTC' }, action: { kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount: '100' }, limits: { maxAmountPerExecution: '100', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null };
      const handed = draftOfHandoff(readAutomationHandoff(automationHandoffPath({ input })!.slice('/app/automations'.length))!); expect(handed).toMatchObject({ source: 'SUPPLY', network: 'base', supplyAsset: 'USDC', amount: '100', weekday: '5', time: '14:30', timezone: 'UTC' });
      const editing = { ...overview.rules[0]!, ruleId: 'saved', name: input.name, kind: 'SCHEDULED_DCA', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', version: 3, timezone: 'UTC', telegramEnabled: true, schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30' }, editSupply: input.action, limits: input.limits,
        action: { protocol: 'AAVE_V3', network: 'base', networkLabel: 'Base', inputAsset: 'USDC', outputAsset: 'USDC', amount: '100', slippageBps: null, side: null, fundsClass: 'REAL_FUNDS' }, authorizationId: null, condition: null, watch: null, source: null, nextEvaluationAt: null, lastEvaluationAt: null, lastOutcome: null, lastObservation: null, armed: null, attention: null, expiresAt: null, createdAt: '', pending: 0 } as OverviewView['rules'][number];
      f.edit.mockResolvedValue({ ok: true, value: editing }); const editor = () => host.render(() => CreateForm({ owner, capabilities: able, editing, initial: draftOfRule(editing), busy: false, run: async task => (await task()).ok }));
      await submit(editor()); change(editor(), 'Time', '15:00'); await submit(editor()); await submit(editor());
      expect(f.edit).toHaveBeenCalledExactlyOnceWith(owner, 'saved', 3, { ...input, schedule: { ...input.schedule, time: '15:00' } }, true); expect(f.create).not.toHaveBeenCalled();
    });
  });
  it('reviews a paused rule with saved fields and sends an edit with its original version', async () => {
    const editing: OverviewView['rules'][number] = {
      name: 'Weekly ETH', ruleId: 'original', kind: 'SCHEDULED_DCA', state: 'PAUSED', executionMode: 'CONFIRM_EACH_TIME',
      version: 7, timezone: 'Europe/Lisbon', telegramEnabled: false, schedule: { frequency: 'WEEKLY', time: '10:15', weekday: 3 },
      editRoute: { asset: 'ETH', network: 'base', kind: 'ROUTE', side: 'BUY', amount: '12', slippageBps: 75 },
      limits: { maxAmountPerExecution: '15', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 45, maxSlippageBps: null },
      action: null, authorizationId: null, condition: null, watch: null, source: null, nextEvaluationAt: null, lastEvaluationAt: null,
      lastOutcome: null, lastObservation: null, armed: null, attention: null, expiresAt: null, createdAt: '', pending: 0 };
    f.edit.mockResolvedValue({ ok: true, value: editing });
    const editor = () => host.render(() => CreateForm({ owner, capabilities, editing, initial: draftOfRule(editing), busy: false, run: async task => (await task()).ok }));
    change(editor(), 'Name', 'My ETH');
    await submit(editor()); await submit(editor());
    expect(textOf(editor())).toContain('Save changes');
    await submit(editor());
    expect(f.edit).toHaveBeenCalledExactlyOnceWith(owner, 'original', 7, expect.objectContaining({ name: 'My ETH', action: editing.editRoute,
      schedule: { ...editing.schedule, timezone: editing.timezone }, limits: editing.limits }), false);
    expect(f.create).not.toHaveBeenCalled();
  });
  it('names what a cap is counted in: of a sale the asset it sells, of a purchase the coin it spends', async () => {
    for (const [side, unit] of [['SELL', 'ETH'], ['BUY', 'USDC']] as const) {
      host.unmount(); host = new HookHarness(); const initial = { name: 'Capped', side, amount: '1', maxPerExecution: '2', periodAmount: '3' }; await submit(form(initial)); expect(textOf(form(initial))).toContain(`Max per execution (${unit})`); expect(find(form(initial), e => e.props['aria-label'] === `Max amount per period (${unit})`).value).toBe('3');
      await submit(form(initial)); expect(textOf(form(initial))).toContain(`Max per execution2 ${unit}`); expect(textOf(form(initial))).toContain(`Max amount per period3 ${unit} / week`);
    }
  });
  it('offers UTC and the named time zones where the hour is set and on the last look, and any other in its field', async () => {
    const zone = (tree: ReactNode) => nodes(tree).filter(e => e.type === ZoneChoice as unknown).map(e => e.props as { value: string; others?: boolean; onChange(timezone: string): void });
    expect(zone(form())).toEqual([]); await submit(form()); change(form(), 'Time zone', 'Asia/Tokyo'); expect(zone(form())).toEqual([expect.objectContaining({ value: 'Asia/Tokyo', others: false })]);
    await submit(form()); expect(textOf(form())).toContain('Every Monday at 09:00 (Asia/Tokyo)'); expect(zone(form())).toEqual([expect.objectContaining({ value: 'Asia/Tokyo' })]);
    zone(form())[0]!.onChange('UTC'); expect(textOf(form())).toContain('Every Monday at 09:00 (UTC)'); await submit(form());
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'UTC' } }));
  });
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P01): an ended rule is the start of a new one, reviewed like any creation; the ended one is only named.
  it('uses an archived rule again as a new one, with every step to review and one key for one creation', async () => {
    const ended: OverviewView['rules'][number] = { name: 'Weekly ETH', ruleId: 'old', kind: 'SCHEDULED_DCA', state: 'ARCHIVED', executionMode: 'CONFIRM_EACH_TIME', version: 9, timezone: 'Europe/Lisbon', telegramEnabled: true, schedule: { frequency: 'WEEKLY', time: '10:15', weekday: 3 },
      editRoute: { asset: 'ETH', network: 'base', kind: 'ROUTE', side: 'BUY', amount: '12', slippageBps: 75 }, limits: { maxAmountPerExecution: '15', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 45, maxSlippageBps: null },
      action: null, authorizationId: null, condition: null, watch: null, source: null, nextEvaluationAt: null, lastEvaluationAt: null, lastOutcome: null, lastObservation: null, armed: null, attention: null, expiresAt: '2020-01-01T00:00:00.000Z', createdAt: '', pending: 0 };
    f.reuse.mockResolvedValueOnce({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }).mockResolvedValue({ ok: true, value: { ...ended, ruleId: 'new', state: 'ACTIVE' } });
    const again = () => host.render(() => CreateForm({ owner, capabilities, reusing: ended, initial: draftOfReuse(ended, Date.now()), busy: false, run: async task => (await task()).ok }));
    await submit(again()); await submit(again()); expect(f.reuse).not.toHaveBeenCalled(); expect(textOf(again())).toContain('Every Wednesday at 10:15 (Europe/Lisbon)');
    await submit(again()); await submit(again());
    // Its old last day is over: it is not one of the new rule. A second click after a lost answer is the same creation.
    expect(f.reuse).toHaveBeenCalledTimes(2); const [first, second] = f.reuse.mock.calls; expect(first).toEqual([owner, 'old', expect.objectContaining({ name: 'Weekly ETH', action: ended.editRoute, limits: ended.limits, expiresAt: null }), expect.stringMatching(/^reuse\./)]); expect(second![3]).toBe(first![3]);
    expect(f.create).not.toHaveBeenCalled(); expect(f.edit).not.toHaveBeenCalled();
  });
  it('rejects invalid amounts using the domain validator, preserving entered data', async () => { await submit(form({ name: 'Bad amount', amount: '-1' })); await submit(form()); expect(textOf(form())).toContain('Check the fields and try again.'); expect(f.create).not.toHaveBeenCalled(); });
  it('creates a notify-only price trigger without claiming execution', async () => {
    const initial = { kind: 'PRICE_TRIGGER' as const, name: 'ETH dip', source: 'NONE' as const, threshold: '3000' };
    await submit(form(initial)); await submit(form(initial)); expect(textOf(form(initial))).toContain('Notify me only');
    expect(textOf(form(initial))).not.toMatch(/execution|manifest review|signature|wallet authorization|simulation/i);
    await submit(form(initial));
    expect(f.create).toHaveBeenCalledWith(owner, expect.objectContaining({ kind: 'PRICE_TRIGGER', action: null, condition: { asset: 'ETH', type: 'PRICE_BELOW', threshold: '3000', checkEveryMinutes: 15 } }));
  });
  it('creates a supported price watch and blocks a deployment with no feed', async () => {
    const initial = { kind: 'DAILY_WATCH' as const, name: 'ETH update' };
    await submit(form(initial)); await submit(form(initial)); await submit(form(initial)); expect(f.create).toHaveBeenCalledWith(owner, expect.objectContaining({ kind: 'DAILY_WATCH', watch: { assets: ['ETH'] } }));
  });
  it.each([{ maxPerExecution: '1' }, { maxSlippage: '50' }])('checks binding limits before exposing the final Create action: %o', patch => {
    return (async () => {
      const initial = { name: 'Bounded', amount: '10', ...patch }; await submit(form(initial)); await submit(form(initial));
      expect(textOf(form(initial))).toContain('When should it happen?'); expect(textOf(form(initial))).toContain(patch.maxPerExecution ? 'above your maximum per execution' : 'The max price difference is above your limit.'); expect(f.create).not.toHaveBeenCalled();
    })();
  });
  it('converts basis points and percent exactly, both ways, and never rounds a value with no whole basis point', () => {
    for (const [bps, percent] of [['100', '1'], ['50', '0.5'], ['125', '1.25'], ['1', '0.01'], ['0', '0'], ['10000', '100'], ['030', '0.3']] as const) expect(bpsToPercent(bps)).toBe(percent);
    for (const [percent, bps] of [['1', '100'], ['0.5', '50'], ['.5', '50'], ['1,25', '125'], ['1.', '100'], ['0.01', '1'], ['100', '10000']] as const) expect(percentToBps(percent)).toBe(bps);
    for (const invalid of ['', '.', '0.125', '1%', '-1', 'abc']) expect(percentToBps(invalid)).toBeNull();
  });
  it('shows slippage as "Max price difference" in % inside the collapsed Advanced settings and submits the same basis points', async () => {
    await submit(form()); let tree = form();
    const advanced = find(tree, e => e.type === 'details' && textOf(e).startsWith('Advanced settings'));
    expect(advanced.open).toBeUndefined(); expect(textOf(advanced.children)).toContain('Max price difference (%)'); expect(textOf(advanced.children)).toContain('Cooldown (minutes)');
    expect(find(tree, e => e.props['aria-label'] === 'Max price difference (%)').value).toBe('1');
    change(tree, 'Max price difference (%)', '0.5'); change(form(), 'Max price difference limit (%)', '0.75'); tree = form();
    expect(find(tree, e => e.props['aria-label'] === 'Max price difference (%)').value).toBe('0.5');
    await submit(tree); tree = form(); expect(textOf(tree)).toContain('Max price difference0.5%'); expect(textOf(tree)).toContain('Max price difference limit0.75%');
    await submit(tree);
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ action: expect.objectContaining({ slippageBps: 50 }), limits: expect.objectContaining({ maxSlippageBps: 75 }) }));
  });
  it('refuses a percent that has no whole basis-point value instead of rounding it', async () => {
    await submit(form()); change(form(), 'Max price difference (%)', '0.125'); await submit(form());
    expect(textOf(form())).toContain('Check the fields and try again.'); expect(f.create).not.toHaveBeenCalled();
  });
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the asset chosen is the asset traded; native ETH and WETH are distinct choices.
  it.each(['ETH', 'WETH'] as const)('a recurring buy of %s trades exactly that asset', async asset => {
    const initial = { name: `Weekly ${asset}`, amount: '10', asset };
    let tree = form(initial);
    expect(nodes(tree).filter(e => e.type === 'option').map(e => e.props.value)).toEqual(expect.arrayContaining(['ETH', 'WETH']));
    await submit(tree); tree = form(initial); change(tree, 'Time zone', 'Europe/Lisbon'); await submit(form(initial)); await submit(form(initial));
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ name: `Weekly ${asset}`, action: { kind: 'ROUTE', asset, side: 'BUY', network: 'base', amount: '10', slippageBps: 100 } }));
  });
  it('changing the asset moves the network to a route that can run, never keeping one the deployment gates off', async () => {
    // Native ETH runs only on mainnets (gated off here); WETH also runs on Base Sepolia.
    const gated = { executable: false, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' };
    const caps: CapabilityView = { ...capabilities, routes: [{ asset: 'ETH', network: 'base', networkLabel: 'Base', base: 'ETH', quote: 'USDC', fundsClass: 'REAL_FUNDS', ...gated },
      { asset: 'WETH', network: 'base', networkLabel: 'Base', base: 'WETH', quote: 'USDC', fundsClass: 'REAL_FUNDS', ...gated },
      { asset: 'WETH', network: 'base-sepolia', networkLabel: 'Base Sepolia', base: 'WETH', quote: 'USDC', executable: true, reason: null, fundsClass: 'TEST_FUNDS' }] };
    const initial = { kind: 'PRICE_TRIGGER' as const, name: 'ETH dip', asset: 'ETH' as const, amount: '100', threshold: '3000' };
    form(initial, caps); let tree = form(initial, caps);
    expect(find(tree, e => e.props['aria-label'] === 'Network').value).toBe('base');
    change(tree, 'Watched asset', 'WETH'); form(initial, caps); tree = form(initial, caps);
    expect(find(tree, e => e.props['aria-label'] === 'Network').value).toBe('base-sepolia');
    expect(find(tree, e => e.type === 'button' && textOf(e) === 'Continue').disabled).toBe(false);
  });
  it('a WETH price trigger watches ETH\'s price and trades WETH', async () => {
    const initial = { kind: 'PRICE_TRIGGER' as const, name: 'WETH dip', asset: 'WETH' as const, amount: '10', threshold: '3000' };
    await submit(form(initial)); await submit(form(initial)); await submit(form(initial));
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'PRICE_TRIGGER', condition: { asset: 'ETH', type: 'PRICE_BELOW', threshold: '3000', checkEveryMinutes: 15 },
      action: { kind: 'ROUTE', asset: 'WETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 100 } }));
  });
  it('blocks a disabled route before persistence', () => { const tree = form(undefined, { ...capabilities, routes: capabilities.routes.map(r => ({ ...r, executable: false, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' })) }); expect(find(tree, e => e.type === 'button' && textOf(e) === 'Continue').disabled).toBe(true); expect(textOf(tree)).toContain('Real-funds automations are disabled on this deployment.'); expect(f.create).not.toHaveBeenCalled(); });
});

describe('Creating an automation of any token by its network and address', () => {
  const BONK = { network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'Bonk' } as const, CBBTC = { network: 'base', mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' } as const;
  const caps: CapabilityView = { ...capabilities, tokenPrices: { source: 'coingecko', maxAgeSeconds: 900, minCheckEveryMinutes: 5 },
    tokenRoute: { network: 'solana', networkLabel: 'Solana', executable: false, reason: 'AUTOMATION_WALLET_NAMESPACE_MISMATCH', fundsClass: 'REAL_FUNDS' } };
  const button = (tree: ReactNode, text: string) => nodes(tree).find(e => e.type === 'button' && textOf(e) === text)?.props;
  const pick = (tree: ReactNode, token: object) => (find(tree, e => e.type === AutomationTokenPicker).onChange as (token: object) => void)(token);
  it('a recurring purchase continues only while a live route answers, and buys exactly the chosen token', async () => {
    const initial = { name: 'Weekly cbBTC', amount: '10' };
    let tree = form(initial, caps);
    change(tree, 'Asset', 'TOKEN'); tree = form(initial, caps);
    expect(button(tree, 'Continue')!.disabled).toBe(true); expect(nodes(tree).some(e => e.type === TokenRouteNote)).toBe(false);
    pick(tree, CBBTC); tree = form(initial, caps);
    expect(f.asked.at(-1)).toEqual({ asset: 'TOKEN', token: CBBTC, side: 'BUY', network: 'base', amount: '10', slippageBps: 100 });
    // Only a purchase repeats, and the network is the token's own.
    expect(nodes(tree).filter(e => e.type === 'option').map(e => e.props.value)).not.toContain('SELL'); expect(nodes(tree).some(e => e.props['aria-label'] === 'Network')).toBe(false);
    expect(textOf(tree)).toContain('Amount (USDC)'); expect(button(tree, 'Continue')!.disabled).toBe(true);
    f.live = { status: 'unavailable', text: 'No liquid pool is available for this pair and amount.', temporary: false };
    expect(button(form(initial, caps), 'Continue')!.disabled).toBe(true); await submit(form(initial, caps)); expect(textOf(form(initial, caps))).toContain('What do you want to do?');
    f.live = { status: 'ready', expected: '0.0001', symbol: 'cbBTC' };
    await submit(form(initial, caps)); change(form(initial, caps), 'Time zone', 'Europe/Lisbon'); await submit(form(initial, caps)); tree = form(initial, caps);
    expect(textOf(tree)).toContain('Review and authorize'); expect(textOf(tree)).toContain('Prepare 10 USDC → cbBTC on Base');
    // The last look before Create names the exact token, by its network and whole address: a symbol alone cannot tell two apart.
    expect(nodes(tree).filter(e => e.type === TokenIdentity).map(e => e.props.token)).toEqual([CBBTC]);
    await submit(tree);
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'SCHEDULED_DCA', action: { kind: 'ROUTE', asset: 'TOKEN', token: CBBTC, side: 'BUY', network: 'base', amount: '10', slippageBps: 100 } }));
  });
  it('with no route or no wallet of the token’s network, offers the price alert, which needs neither', async () => {
    const initial = { name: 'Bonk', amount: '10', asset: 'TOKEN' as const, token: BONK, threshold: '0.00001' };
    let tree = form(initial, caps);
    expect(textOf(tree)).toContain('This network needs a wallet of another kind'); expect(button(tree, 'Continue')!.disabled).toBe(true);
    (button(tree, 'Create a price alert instead')!.onClick as () => void)(); tree = form(initial, caps);
    expect(textOf(tree)).not.toContain('This network needs a wallet'); expect(button(tree, 'Continue')!.disabled).toBe(false);
    await submit(tree); await submit(form(initial, caps)); expect(textOf(form(initial, caps))).toContain('Notify me only');
    expect(nodes(form(initial, caps)).filter(e => e.type === TokenIdentity).map(e => e.props.token)).toEqual([BONK]); await submit(form(initial, caps));
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'PRICE_TRIGGER', action: null, condition: { type: 'PRICE_BELOW', asset: 'TOKEN', token: BONK, threshold: '0.00001', checkEveryMinutes: 15 } }));
  });
  it('a daily watch reports tokens of any supported network beside the listed assets, with no wallet of that network', async () => {
    const initial = { kind: 'DAILY_WATCH' as const, name: 'My round', watch: ['ETH' as const] };
    const change3 = (tree: ReactNode, tokens: object[]) => (find(tree, e => e.type === WatchTokens).onChange as (tokens: object[]) => void)(tokens);
    change3(form(initial, caps), [BONK, CBBTC]);
    await submit(form(initial, caps)); change(form(initial, caps), 'Time zone', 'Europe/Lisbon'); await submit(form(initial, caps));
    expect(nodes(form(initial, caps)).filter(e => e.type === TokenIdentity).map(e => e.props.token)).toEqual([BONK, CBBTC]); await submit(form(initial, caps));
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'DAILY_WATCH', watch: { assets: ['ETH'], tokens: [BONK, CBBTC] } }));
  });
  it('is not offered where this deployment reads no token prices, and never offers a sale it could not store', () => {
    expect(nodes(form()).filter(e => e.type === 'option').map(e => e.props.value)).not.toContain('TOKEN');
    host.unmount(); host = new HookHarness();
    const trigger = { kind: 'PRICE_TRIGGER' as const, name: 'Dip', amount: '10', asset: 'TOKEN' as const, side: 'SELL' as const, token: BONK };
    expect(textOf(form(trigger, { ...caps, tokenRoute: { ...caps.tokenRoute!, executable: true, reason: null } }))).toContain('cannot prepare a sale of this token'); expect(button(form(trigger, caps), 'Continue')!.disabled).toBe(true);
  });
  it('a token in a round is reported by name and address, with no Buy or Sell and no misleading wallet message', async () => {
    const token = { asset: 'TOKEN', token: BONK, priceUsd: '0.0000123', observedAt: '2026-12-10T12:00:00.000Z', source: 'COINGECKO', evidence: 'PUBLIC_READ_ONLY' };
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: caps, pending: [{ occurrenceId: 'occ-1', ruleId: 'rule-1', ruleName: 'My round', kind: 'WATCH', state: 'PENDING_OWNER', dueAt: '2026-12-10T12:00:00.000Z', expiresAt: '2026-12-11T12:00:00.000Z', action: null, observations: [token], notifications: [] }] } });
    work(); await flush(); work(); await flush();
    const props = nodes(work()).find(e => typeof e.type === 'function' && e.type.name === 'PendingCard')!;
    const card = new HookHarness().render(() => (props.type as unknown as (p: Props) => ReactNode)(props.props));
    expect(button(card, 'Buy')).toBeUndefined(); expect(textOf(card)).not.toContain('This network needs a wallet');
  });
  it('an asset of a round with no price says why in plain words, never its code', async () => {
    const missing = (asset: string, code: string) => ({ asset, code });
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: caps, pending: [{ occurrenceId: 'occ-1', ruleId: 'rule-1', ruleName: 'My round', kind: 'WATCH', state: 'PENDING_OWNER', dueAt: '2026-12-10T12:00:00.000Z', expiresAt: '2026-12-11T12:00:00.000Z', action: null, observations: [missing('SOL', 'PRICE_NOT_STATED'), missing('ETH', 'PRICE_STALE')], notifications: [] }] } });
    work(); await flush(); work(); await flush();
    const props = nodes(work()).find(e => typeof e.type === 'function' && e.type.name === 'PendingCard')!;
    const card = new HookHarness().render(() => (props.type as unknown as (p: Props) => ReactNode)(props.props));
    const lines = nodes(card).filter(e => typeof e.type === 'function' && e.type.name === 'Observation')
      .map(e => textOf((e.type as unknown as (p: Props) => ReactNode)(e.props)));
    expect(lines).toEqual(['SOL · There is no market price', 'ETH · The price is too old']);
  });
});

describe('Conditions with several parts (BUILD-FLOFI-DEFI-INTELLIGENCE-001, C05)', () => {
  const caps: CapabilityView = { ...capabilities, conditionMetrics: METRICS.filter(metric => metric !== 'IN_RANGE'), tokenPrices: { source: 'coingecko', maxAgeSeconds: 900, minCheckEveryMinutes: 5 } };
  const AAVE = 'aave-v3:base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', CBBTC = { network: 'base', mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' } as const;
  /** Nested as a person or the chat would write it, with everything the one price condition cannot say. */
  const WHOLE: Expression = { version: 1, checkEveryMinutes: 30, root: { op: 'AND', id: 'root', nodes: [{ op: 'IS', id: 'eth', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } },
    { op: 'SUSTAINED', id: 'held', minutes: 60, node: { op: 'OR', id: 'any', nodes: [{ op: 'IS', id: 'btc', metric: 'PRICE', comparison: 'LTE', value: '90000', subject: { asset: 'TOKEN', token: CBBTC } },
      { op: 'IS', id: 'apy', metric: 'APY', comparison: 'GT', value: '5', subject: { kind: 'MARKET', id: AAVE } }] } }] } };
  const SENTENCE = 'If the ETH price is below $3,000 and ((the cbBTC (0xcb…33bf) · base price is at or below $90,000 or the APY of Aave V3 USDC on Base is above 5%) at every check for 1 hour)';
  const AT = '2027-01-05T10:00:00.000Z';
  const saved = (patch: Partial<OverviewView['rules'][number]> = {}): OverviewView['rules'][number] => ({ name: 'My rule', ruleId: 'rule-1', kind: 'PRICE_TRIGGER', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', version: 4, timezone: 'Europe/Lisbon', telegramEnabled: true,
    schedule: null, condition: null, expression: WHOLE, watch: null, limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, action: null, authorizationId: null, source: null,
    nextEvaluationAt: '2027-01-05T10:30:00.000Z', lastEvaluationAt: AT, lastOutcome: 'CONDITION_UNKNOWN', lastObservation: null, armed: true, attention: null, expiresAt: null, createdAt: AT, pending: 0, ...patch });
  const report = { truth: 'UNKNOWN' as const, asOf: AT, leaves: [{ id: 'eth', metric: 'PRICE' as const, truth: 'TRUE' as const, value: '2950', code: null, observedAt: AT, source: 'CHAINLINK', private: false },
    { id: 'apy', metric: 'APY' as const, truth: 'UNKNOWN' as const, value: null, code: 'YIELD_SOURCE_UNAVAILABLE', observedAt: null, source: null, private: false }] };
  const button = (tree: ReactNode, text: string) => nodes(tree).find(e => e.type === 'button' && textOf(e) === text)?.props;
  /** The editor is loaded on demand and tested on its own (`condition-editor.test.tsx`): here only what the form gives it and does with its answer. */
  const editor = (tree: ReactNode) => nodes(tree).find(e => 'draft' in e.props && 'checkEveryMinutes' in e.props)?.props as { draft: DraftNode; onChange(draft: DraftNode): void; issues: ReadonlyMap<string, { text: string }> | null; owner: unknown; timezone: string; checkEveryMinutes: number } | undefined;
  const radio = (tree: ReactNode, label: string) => (nodes(nodes(tree).find(e => e.type === 'label' && textOf(e).trim() === label)!.props.children).find(e => e.type === 'input')!.props.onChange as () => void)();
  const alert = { kind: 'PRICE_TRIGGER' as const, name: 'ETH dip', source: 'NONE' as const, threshold: '3000', timezone: 'Europe/Lisbon' };
  const edit = (rule: OverviewView['rules'][number], capability = caps) => host.render(() => CreateForm({ owner, capabilities: capability, editing: rule, initial: draftOfRule(rule), busy: false, run: async task => (await task()).ok }));
  /** One component of the page drawn by itself, as its parent gives it to React. */
  const draw = (tree: ReactNode, name: string) => { const props = nodes(tree).find(e => typeof e.type === 'function' && e.type.name === name)!; return new HookHarness().render(() => (props.type as unknown as (p: Props) => ReactNode)(props.props)); };

  it('is a choice beside the one price condition, which stays the form it was; a deployment that reads none offers no choice', async () => {
    await submit(form(alert)); expect(textOf(form(alert))).not.toContain('Several conditions'); expect(find(form(alert), e => e.props['aria-label'] === 'Threshold (USD)').value).toBe('3000');
    host.unmount(); host = new HookHarness(); await submit(form(alert, caps)); const tree = form(alert, caps);
    expect(textOf(tree)).toContain('One price condition'); expect(textOf(tree)).toContain('Several conditions'); expect(find(tree, e => e.props['aria-label'] === 'Threshold (USD)').value).toBe('3000'); expect(editor(tree)).toBeUndefined();
    await submit(tree); await submit(form(alert, caps));
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ condition: { asset: 'ETH', type: 'PRICE_BELOW', threshold: '3000', checkEveryMinutes: 15 } })); expect(f.create.mock.calls[0]![1]).not.toHaveProperty('expression');
  });
  it('starts from what was typed, says what is missing before going on, and creates the expression exactly as confirmed', async () => {
    await submit(form(alert, caps)); radio(form(alert, caps), 'Several conditions'); let tree = form(alert, caps);
    expect(editor(tree)).toMatchObject({ draft: { op: 'IS', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } }, checkEveryMinutes: 15, timezone: 'Europe/Lisbon', owner, issues: null });
    expect(nodes(tree).some(e => e.props['aria-label'] === 'Threshold (USD)')).toBe(false);
    editor(tree)!.onChange({ op: 'AND', id: 'g1', nodes: [editor(tree)!.draft, { ...editor(tree)!.draft, id: 'c2', value: '' } as DraftNode] });
    vi.stubGlobal('document', Object.assign(tab, { querySelector: () => null, querySelectorAll: () => [] })); await submit(form(alert, caps)); tree = form(alert, caps);
    expect(textOf(tree)).toContain('When should it happen?'); expect(textOf(tree)).toContain('Some parts of the condition are not complete yet.'); expect([...editor(tree)!.issues!]).toEqual([['c2', { text: 'Enter a number.', field: 'value' }]]);
    change(form(alert, caps), 'Check every', '30'); editor(form(alert, caps))!.onChange(draftOf(WHOLE.root)); await submit(form(alert, caps)); tree = form(alert, caps);
    // The review says the whole sentence, reads every value once, and names each exact token.
    expect(textOf(tree)).toContain(`${SENTENCE} · checked every 30 min (Europe/Lisbon)`); expect(textOf(tree)).toContain('Notify me only'); expect(nodes(tree).filter(e => e.type === TokenIdentity).map(e => e.props.token)).toEqual([CBBTC]);
    expect(find(tree, e => e.type === ConditionPreview)).toMatchObject({ owner, expression: WHOLE, input: { kind: 'PRICE_TRIGGER', expression: WHOLE, action: null } }); expect(f.create).not.toHaveBeenCalled();
    // What is asked of the preview is itself a valid automation: the engine refuses anything else before it reads a value.
    expect(validateAutomationInput(find(tree, e => e.type === ConditionPreview).input, Date.now())).toMatchObject({ ok: true });
    await submit(tree); expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'PRICE_TRIGGER', name: 'ETH dip', timezone: 'Europe/Lisbon', expression: WHOLE, action: null })); expect(f.create.mock.calls[0]![1]).not.toHaveProperty('condition');
  });
  it('a condition about other assets can prepare a trade; the same choice back keeps both conditions as they were typed', async () => {
    const trade = { ...alert, source: 'ROUTE' as const, asset: 'WETH' as const, amount: '10' };
    await submit(form(trade, caps)); radio(form(trade, caps), 'Several conditions'); const typed = { ...editor(form(trade, caps))!.draft, subject: { asset: 'BTC' } } as DraftNode; editor(form(trade, caps))!.onChange(typed);
    radio(form(trade, caps), 'One price condition'); expect(find(form(trade, caps), e => e.props['aria-label'] === 'Threshold (USD)').value).toBe('3000'); radio(form(trade, caps), 'Several conditions'); expect(editor(form(trade, caps))!.draft).toEqual(typed);
    await submit(form(trade, { ...caps, observable: ['ETH', 'BTC'] })); await submit(form(trade, { ...caps, observable: ['ETH', 'BTC'] }));
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ expression: expect.objectContaining({ root: expect.objectContaining({ subject: { asset: 'BTC' } }) }), action: expect.objectContaining({ asset: 'WETH', amount: '10' }) }));
  });
  it('editing keeps the whole expression: a new name alone sends every part back, and one price condition is never offered in its place', async () => {
    const rule = saved(); f.edit.mockResolvedValue({ ok: true, value: rule }); change(edit(rule), 'Name', 'Renamed'); expect(nodes(edit(rule)).some(e => e.props['aria-label'] === 'Watched asset')).toBe(false);
    await submit(edit(rule)); const tree = edit(rule); expect(textOf(tree)).not.toContain('One price condition'); expect(editor(tree)).toMatchObject({ draft: draftOf(WHOLE.root), checkEveryMinutes: 30 });
    await submit(tree); await submit(edit(rule));
    expect(f.edit).toHaveBeenCalledExactlyOnceWith(owner, 'rule-1', 4, expect.objectContaining({ name: 'Renamed', expression: WHOLE, action: null }), true); expect(f.edit.mock.calls[0]![3]).not.toHaveProperty('condition');
  });
  it('is refused before saving where this deployment does not read one of its values', async () => {
    const rule = saved(), blind = { ...caps, conditionMetrics: ['PRICE'] as const }; await submit(edit(rule, blind)); await submit(edit(rule, blind));
    expect(textOf(edit(rule, blind))).toContain('FloFi cannot read one of these values here. Remove it from the condition.'); expect(textOf(edit(rule, blind))).toContain('When should it happen?'); expect(f.edit).not.toHaveBeenCalled();
  });
  it('a condition from a newer FloFi is never opened, and could not be saved as another one if it were', async () => {
    const rule = saved({ expression: null }); expect(draftOfRule(rule)).toMatchObject({ several: true, expression: null }); vi.stubGlobal('document', Object.assign(tab, { querySelector: () => null, querySelectorAll: () => [] }));
    await submit(edit(rule)); await submit(edit(rule)); expect(textOf(edit(rule))).toContain('This condition was saved by a newer version of FloFi. It cannot be edited here.'); expect(f.edit).not.toHaveBeenCalled();
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: caps, rules: [rule] } }); work(); await flush(); work(); await flush(); const card = draw(work(), 'RuleCard');
    expect(textOf(card)).toContain('This condition needs a newer version of FloFi. It is not checked'); expect(button(card, 'Edit')).toBeUndefined(); expect(button(card, 'Pause')).toBeDefined();
  });
  it('the card says the whole condition, each last value and when it was checked; pausing it is unchanged', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: caps, rules: [saved({ report })] } }); work(); await flush(); work(); await flush(); const card = draw(work(), 'RuleCard'), text = textOf(card);
    expect(text).toContain('Condition trigger'); expect(text).toContain(SENTENCE); expect(text).toContain('checked every 30 min'); expect(text).toContain('A value could not be read. Nothing changed'); expect(text).toContain('Read fromChainlink + CoinGecko + FloFi, from the chain');
    expect(find(card, e => e.type === ConditionReadings)).toMatchObject({ expression: WHOLE, report, timezone: 'Europe/Lisbon' }); expect(button(card, 'Edit')).toBeDefined(); expect(button(card, 'Archive')).toBeDefined();
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: caps, rules: [saved({ report: null })] } }); host.unmount(); host = new HookHarness(); forgetPages(); work(); await flush(); work(); await flush(); expect(textOf(draw(work(), 'RuleCard'))).toContain('FloFi has not read this condition yet.');
  });
  it('keeps the one thing at that step that is called "Condition": the select, so nothing that finds it by name meets two', async () => {
    const trade = { ...alert, source: 'ROUTE' as const, asset: 'WETH' as const, amount: '10' };
    await submit(form(trade, caps)); const tree = form(trade, caps), named = (name: string) => nodes(tree).filter(e => typeof e.type === 'string' && e.props['aria-label'] === name);
    expect(named('Condition').map(e => e.type)).toEqual(['select']); expect(named('How many conditions').map(e => e.props.role)).toEqual(['radiogroup']); expect(portuguese['How many conditions']).toBe('Quantas condições');
  });
  it('gives the choice between one and several a phone-sized target', async () => {
    await submit(form(alert, caps)); const group = nodes(form(alert, caps)).find(e => e.props['aria-label'] === 'How many conditions')!; expect(String(group.props.className).split(' ')).toContain(styles.mode); expect(styles.mode).toBeTruthy();
    const css = readFileSync(new URL('./condition-editor.module.css', import.meta.url), 'utf8'), phone = css.slice(css.indexOf('@media (max-width: 800px)'), css.indexOf('@media (max-width: 480px)')); expect(phone).toMatch(/\.mode label \{[^}]*min-height: var\(--v2-target\)/);
  });
  it('where no price is read, conditions about yields and wallets can still be created, and nothing about a price is offered', async () => {
    const blind = { ...caps, priceSource: 'off', priceEvidence: null, observable: [], tokenPrices: null, conditionMetrics: ['APY', 'TVL', 'BALANCE_USD', 'HEALTH_FACTOR'] } as unknown as CapabilityView, tile = (tree: ReactNode, name: string) => nodes(tree).find(e => e.type === 'button' && textOf(e).includes(name))!;
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: blind } }); work(); await flush(); const tree = work(); expect(tile(tree, 'Price trigger').props.disabled).toBe(false); expect(textOf(tile(tree, 'Price trigger'))).toContain('when the conditions you choose are met');
    // A daily watch says prices, so it still needs them.
    expect(nodes(tree).filter(e => e.props.className === 'automation-choice' && e.props.disabled).map(textOf)).toEqual([expect.stringContaining('A verified price source is required on this deployment.')]);
    host.unmount(); host = new HookHarness(); const start = { kind: 'PRICE_TRIGGER' as const, name: 'Rate', amount: '10', timezone: 'UTC' }, assets = nodes(form(start, blind)).find(e => e.type === 'select' && e.props['aria-label'] === 'Asset')!;
    // What a trade trades needs no price: its condition is about something else.
    expect(nodes(assets.props.children).filter(e => e.type === 'option' && !e.props.disabled).map(e => e.props.value)).toEqual(expect.arrayContaining(['ETH', 'WETH']));
    await submit(form(start, blind)); const when = form(start, blind); expect(editor(when)).toMatchObject({ draft: { op: 'IS', metric: 'APY', subject: null } }); expect(textOf(when)).not.toContain('One price condition'); expect(nodes(when).some(e => e.props['aria-label'] === 'Threshold (USD)')).toBe(false);
    editor(when)!.onChange({ ...editor(when)!.draft, value: '5', subject: { kind: 'MARKET', id: AAVE } } as DraftNode); await submit(form(start, blind)); await submit(form(start, blind));
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'PRICE_TRIGGER', expression: expect.objectContaining({ root: expect.objectContaining({ metric: 'APY' }) }), action: expect.objectContaining({ asset: 'ETH' }) }));
  });
  it('without a price and without conditions the trigger stays unavailable, as before', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: { ...capabilities, observable: [] } } }); work(); await flush();
    expect(nodes(work()).find(e => e.type === 'button' && textOf(e).includes('Price trigger'))!.props.disabled).toBe(true);
  });
  it('a condition about the EVM wallet is not created for a Solana wallet: the form goes back to it and says why', async () => {
    const solana = { namespace: 'solana' as const, address: 'So11111111111111111111111111111111111111112' }, about = { op: 'IS', id: 'c1', metric: 'NETWORK_ALLOCATION', comparison: 'LT', value: '10', subject: { network: 'base' }, right: null, reference: '', days: '7' } as DraftNode;
    const draw = () => host.render(() => CreateForm({ owner: solana, capabilities: caps, busy: false, run: async task => (await task()).ok, initial: { ...alert, several: true, expression: about }, initialStep: 3 }));
    vi.stubGlobal('document', Object.assign(tab, { querySelector: () => null, querySelectorAll: () => [] })); await submit(draw()); const tree = draw();
    expect(f.create).not.toHaveBeenCalled(); expect(textOf(tree)).toContain('When should it happen?'); expect(textOf(tree)).toContain('Some parts of the condition are not complete yet.'); expect(editor(tree)!.issues!.get('c1')).toMatchObject({ field: 'subject', text: expect.stringContaining('does not use that network') });
  });
  it('checks a condition against the wallet its trade needs, not the one shown', async () => {
    const routes = [...caps.routes, { asset: 'SOL', network: 'solana', networkLabel: 'Solana', base: 'SOL', quote: 'USDC', executable: false, reason: 'AUTOMATION_WALLET_NAMESPACE_MISMATCH', fundsClass: 'REAL_FUNDS' }] as unknown as CapabilityView['routes'], solana = { namespace: 'solana' as const, address: 'So11111111111111111111111111111111111111112' };
    const mine = { ...caps, observable: ['ETH', 'SOL'], routes } as CapabilityView, theirs = { ...mine, routes: routes.map(route => ({ ...route, executable: route.network === 'solana', reason: route.network === 'solana' ? null : 'AUTOMATION_WALLET_NAMESPACE_MISMATCH' })) } as CapabilityView; f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: theirs } });
    const about = { op: 'IS', id: 'c1', metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.5', subject: { network: 'base', protocol: 'Aave V3', positionId: 'eip155:8453:Aave V3' }, right: null, reference: '', days: '7' } as DraftNode, route: RouteWallet = { kind: 'solana', owner: solana, proof: { proven: solana.address } as RouteWallet['proof'] };
    const draw = () => host.render(() => CreateForm({ owner, capabilities: mine, busy: false, run: async task => (await task()).ok, initial: { kind: 'PRICE_TRIGGER', name: 'n', asset: 'ETH', amount: '10', several: true, expression: about }, otherWallet: route }));
    vi.stubGlobal('document', Object.assign(tab, { querySelector: () => null, querySelectorAll: () => [] })); draw(); change(draw(), 'Asset', 'SOL'); draw(); await flush(); draw(); await flush(); await submit(draw()); expect(editor(draw())!.owner).toEqual(solana);
    await submit(draw()); expect(textOf(draw())).toContain('When should it happen?'); expect(editor(draw())!.issues!.get('c1')).toMatchObject({ field: 'subject' });
    editor(draw())!.onChange({ ...about, metric: 'NETWORK_ALLOCATION', value: '10', subject: { network: 'solana' } } as DraftNode); await submit(draw()); expect(find(draw(), e => e.type === ConditionPreview).owner).toEqual(solana);
  });
  it('history keeps the evidence of each evaluation and proposal, and a waiting proposal shows what made it', async () => {
    const occurrence = { occurrenceId: 'occ-1', ruleId: 'rule-1', ruleName: 'My rule', kind: 'PRICE' as const, state: 'PENDING_OWNER' as const, dueAt: AT, expiresAt: AT, action: null, observations: [], outcome: null, decidedAt: null, approval: null, notifications: [], report };
    const history = new HookHarness().render(() => HistoryPanel({ history: { rule: saved(), occurrences: [occurrence], entries: [{ at: AT, outcome: 'ARMED', occurrenceId: null, observation: null, detail: null, report: { ...report, earlier: true } }, { at: AT, outcome: 'AUTOMATION_EDITED', occurrenceId: null, observation: null, detail: null }] }, onClose() {} }));
    expect(nodes(history).filter(e => typeof e.type === 'function' && e.type.name === 'Evidence').map(e => (e.props.report as { earlier?: true }).earlier ?? false)).toEqual([false, true]);
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: caps, rules: [saved()], pending: [occurrence] } }); work(); await flush(); work(); await flush(); const pending = draw(work(), 'PendingCard');
    expect(textOf(pending)).toContain(SENTENCE); expect(textOf(pending)).toContain('Condition trigger'); expect(find(pending, e => e.type === ConditionReadings)).toMatchObject({ expression: WHOLE, report });
  });
});

describe('Automation management server authorization', () => {
  it('enters directly after a verified server response, without assuming client proof or asking a signature', async () => { work(); await flush(); work(); await flush(); const tree = work(); expect(f.overview).toHaveBeenCalledWith(owner); expect(textOf(tree)).toContain('Wallet session verified'); expect(textOf(tree)).not.toContain('Verify wallet ownership'); expect(textOf(tree)).toContain('Recurring buy'); expect(textOf(tree)).not.toContain('What do you want to do?'); });
  // V2-QA-020: an unverified wallet opens the workspace; only its private sections and creating ask for the real ownership proof.
  it('opens the workspace for an unverified wallet and asks for real ownership verification only for its private data', async () => {
    f.overview.mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    const page = () => host.render(() => AutomationsWorkspace({ owner, proof: { proven: null } as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']> }));
    page(); await flush(); page(); await flush();
    const tree = page(), text = textOf(tree);
    expect(text).toContain('Create an automation'); expect(text).toContain('Recurring buy'); expect(text).toContain('Your automations');
    expect(text).toContain('Verify wallet ownership to see your automations.');
    expect(text).not.toContain('Wallet session verified'); expect(text).not.toContain('Waiting for you'); expect(text).not.toContain('Notification settings');
    expect(nodes(tree).filter(e => e.type === WalletProof)).toHaveLength(1);
    expect(text).not.toContain('Verify wallet ownership to use automations.'); expect(nodes(tree).some(e => e.type === CreateForm)).toBe(false);
  });
  it('asks for the proof when an unverified wallet starts creating, then opens the chosen routine once the server accepts the wallet', async () => {
    f.overview.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' }).mockResolvedValue({ ok: true, value: overview });
    const page = (proven: string | null) => host.render(() => AutomationsWorkspace({ owner, proof: { proven } as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']> }));
    page(null); await flush(); page(null); await flush();
    (find(page(null), e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).onClick as () => void)();
    const asking = page(null);
    expect(textOf(asking)).toContain('Verify wallet ownership to create an automation.'); expect(nodes(asking).some(e => e.type === CreateForm)).toBe(false);
    expect(nodes(asking).filter(e => e.type === WalletProof)).toHaveLength(1); expect(f.create).not.toHaveBeenCalled();
    page(owner.address); await flush(); page(owner.address); await flush();
    expect(f.reads).toEqual(['all', 'overview']); const opened = page(owner.address);
    expect(textOf(opened)).toContain('Wallet session verified'); expect(nodes(opened).some(e => e.type === CreateForm)).toBe(true);
  });
  it('closes a routine chosen before verification when the deployment turns out not to offer it', async () => {
    const unavailable = { ...overview, capabilities: { ...capabilities, routes: capabilities.routes.map(r => ({ ...r, executable: false, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' })) } };
    f.overview.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' }).mockResolvedValue({ ok: true, value: unavailable });
    const page = (proven: string | null) => host.render(() => AutomationsWorkspace({ owner, proof: { proven } as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']> }));
    page(null); await flush(); page(null); await flush();
    (find(page(null), e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).onClick as () => void)();
    page(owner.address); await flush(); page(owner.address); await flush(); page(owner.address); await flush();
    const tree = page(owner.address);
    expect(nodes(tree).some(e => e.type === CreateForm)).toBe(false);
    expect(find(tree, e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).disabled).toBe(true);
  });
  it('does not let a late response for another account populate the workspace', async () => { const old = deferred<unknown>(); f.overview.mockReturnValueOnce(old.promise); work(); await flush(); work(); await flush(); work(other); await flush(); expect(textOf(work(other))).toContain('Wallet session verified'); old.resolve({ ok: true, value: { ...overview, rules: [{ name: 'PRIVATE OLD OWNER RECORD' }] } }); await flush(); expect(textOf(work(other))).not.toContain('PRIVATE OLD OWNER RECORD'); });
  it('preserves the selected creation flow during a transient refresh error', async () => {
    work(); await flush(); work(); await flush();
    const tree = work(); (find(tree, e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).onClick as () => void)();
    expect(nodes(work()).some(e => e.type === CreateForm)).toBe(true);
    f.overview.mockResolvedValueOnce({ ok: false, code: 'AUTOMATION_STORE_UNAVAILABLE' });
    focus(); await flush();
    expect(nodes(work()).some(e => e.type === CreateForm)).toBe(true); expect(textOf(work())).toContain('Retry');
  });
  it('rejects an older response after the proof session changes for the same wallet', async () => {
    const old = deferred<unknown>();
    const proof = (refresh: () => Promise<void>) => ({ proven: owner.address, refresh }) as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']>;
    const first = proof(vi.fn()), next = proof(vi.fn());
    const page = (value: typeof first) => host.render(() => AutomationsWorkspace({ owner, proof: value }));
    page(first); await flush(); page(first);
    f.overview.mockReturnValueOnce(old.promise).mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    focus();
    expect(textOf(page(next))).not.toContain('Wallet session verified');
    await flush(); expect(textOf(page(next))).toContain('Verify wallet ownership');
    old.resolve({ ok: true, value: overview }); await flush();
    expect(textOf(page(next))).toContain('Verify wallet ownership');
  });
  it('aborts a same-address request on renewed proof even when the proof reader and address stay the same', async () => {
    const old = deferred<unknown>();
    work(); await flush(); work();
    f.overview.mockReturnValueOnce(old.promise);
    focus();
    browser.dispatchEvent(new CustomEvent(WALLET_PROOF_CHANGED, { detail: { namespace: 'solana' } }));
    expect(f.signals[1]?.aborted).toBe(false);
    browser.dispatchEvent(new CustomEvent(WALLET_PROOF_CHANGED, { detail: { namespace: owner.namespace } }));
    expect(f.signals[1]?.aborted).toBe(true);
    work(); await flush();
    old.resolve({ ok: true, value: { ...overview, rules: [{ name: 'STALE WALLET SESSION' }] } });
    await flush();
    expect(textOf(work())).not.toContain('STALE WALLET SESSION');
    expect(f.reads).toEqual(['all', 'overview', 'overview']);
  });
  it('keeps the manual draft and step through required verification for the same wallet', async () => {
    work(); await flush(); work(); await flush();
    (find(work(), e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).onClick as () => void)();
    let guided = find(work(), e => e.type === CreateForm);
    (guided.onDraftChange as (draft: unknown) => void)({ kind: 'SCHEDULED_DCA', name: 'Preserved routine', amount: '15', network: 'base' });
    (guided.onStepChange as (step: number) => void)(2);
    f.overview.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    focus(); await flush();
    expect(textOf(work())).toContain('Verify wallet ownership');
    const proof = { proven: owner.address } as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']>;
    host.render(() => AutomationsWorkspace({ owner, proof })); await flush();
    guided = find(host.render(() => AutomationsWorkspace({ owner, proof })), e => e.type === CreateForm);
    expect(guided.initial).toMatchObject({ name: 'Preserved routine', amount: '15' }); expect(guided.initialStep).toBe(2);
  });
  it('starts with creating: "Waiting for you" is shown at the top only while something waits (board 12)', async () => {
    const openChat = vi.fn(), page = () => host.render(() => AutomationsWorkspace({ owner, openChat }));
    page(); await flush(); page(); await flush();
    let text = textOf(page());
    expect(text).not.toContain('Waiting for you'); expect(text).toContain('Create an automation'); expect(text).toContain('Prefer to describe?Create with chat');
    (find(page(), e => e.type === 'button' && textOf(e) === 'Create with chat').onClick as () => void)(); expect(openChat).toHaveBeenCalledOnce();
    for (const label of ['Recurring buy', 'Price trigger', 'Daily watch']) expect(text).toContain(label);
    expect(text).not.toMatch(/Scheduled DCA|Price watch|bps/);
    const pending = { occurrenceId: 'occ-1', ruleId: 'rule-1', ruleName: 'Weekly ETH', kind: 'SCHEDULE', state: 'PENDING_OWNER', dueAt: '2026-11-12T09:00:00.000Z',
      expiresAt: '2026-11-12T21:00:00.000Z', action: null, observations: [], outcome: null, decidedAt: null, approval: null, notifications: [] };
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, pending: [pending] } });
    focus(); await flush();
    text = textOf(page());
    expect(text).toContain('Waiting for you'); expect(text.indexOf('Waiting for you')).toBeLessThan(text.indexOf('Create an automation'));
  });
  it('shows one "Coming soon" state, and no form or control, when automations are not enabled on the deployment', async () => {
    f.enabled = false; work(); await flush(); const tree = work(); const text = textOf(tree);
    expect(text).toContain('Coming soon'); expect(text).toContain('Automations are unavailable here.');
    // The overview is read in the same parallel request, but a deployment without automations never shows it.
    expect(nodes(tree).filter(e => e.type === 'button' || e.type === 'form' || e.type === 'input')).toHaveLength(0); expect(text).not.toContain('Wallet session verified');
  });
  it('MASTER-003 P13: a later visit draws the overview this page last read while it reads again; another account, wallet or proof starts from nothing', async () => {
    const proof = (proven: string | null, accountKey = 'did:a') => ({ proven, accountKey }) as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']>;
    const visit = (wallet = owner, session = proof(owner.address)) => { host.unmount(); host = new HookHarness(); f.reads = []; const page = () => host.render(() => AutomationsWorkspace({ owner: wallet, proof: session })); return { page, first: textOf(page()) }; };
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, rules: [{ ...overview.rules[0], ruleId: 'r1', name: 'Read first', state: 'ACTIVE', kind: 'DAILY_WATCH', executionMode: 'CONFIRM_EACH_TIME', timezone: 'UTC', limits: {}, pending: 0 } as unknown as OverviewView['rules'][number]] } });
    const opened = visit(); expect(opened.first).toContain('Loading automations…'); await flush(); expect(textOf(opened.page())).toContain('Wallet session verified');
    // The same identity: no loading state, and one read of availability and overview still runs, whose answer replaces what is shown.
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, pending: [], rules: [{ ...overview.rules[0], ruleId: 'r2', name: 'Read again', state: 'ACTIVE', kind: 'DAILY_WATCH', executionMode: 'CONFIRM_EACH_TIME', timezone: 'UTC', limits: {}, pending: 0 } as unknown as OverviewView['rules'][number]] } });
    const back = visit(); expect(back.first).not.toContain('Loading automations…'); expect(back.first).toContain('Wallet session verified'); expect(f.reads).toEqual(['all']);
    await flush(); expect(nodes(back.page()).some(e => (e.props.rule as { name?: string } | undefined)?.name === 'Read again')).toBe(true);
    // Another account, another wallet, a proof that is gone: nothing of the previous one, not even for the first frame.
    for (const [wallet, session] of [[owner, proof(owner.address, 'did:b')], [other, proof(other.address)], [owner, proof(null)]] as const) {
      const first = visit(wallet, session).first;
      expect(first).toContain('Loading automations…'); expect(first).not.toContain('Read again'); expect(first).not.toContain('Wallet session verified');
    }
  });
  it('MASTER-003 P13: nothing a visit only remembers is reviewed, changed or created before this visit read it again, a failed read included', async () => {
    const proof = { proven: owner.address, accountKey: 'did:a' } as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']>;
    const rule = { ...overview.rules[0], ruleId: 'r1', name: 'Mine', state: 'ACTIVE', kind: 'DAILY_WATCH', executionMode: 'CONFIRM_EACH_TIME', timezone: 'UTC', limits: {}, pending: 1 } as unknown as OverviewView['rules'][number];
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, rules: [rule], pending: [{ ...overview.pending[0], occurrenceId: 'o1', ruleId: 'r1' }] } });
    const visit = () => { host.unmount(); host = new HookHarness(); return () => host.render(() => AutomationsWorkspace({ owner, proof })); };
    const held = (tree: ReactNode) => nodes(tree).filter(e => typeof e.props.run === 'function').map(e => e.props.busy);
    let page = visit(); page(); await flush(); let shown = held(page()); expect(shown.length).toBeGreaterThanOrEqual(3); expect(shown.every(busy => busy === false)).toBe(true);
    page = visit(); shown = held(page()); expect(shown.length).toBeGreaterThanOrEqual(3); expect(shown.every(busy => busy === true)).toBe(true);
    await flush(); expect(held(page()).every(busy => busy === false)).toBe(true);
    // The read fails: the last one stays on screen with the existing error and its Retry, still held.
    f.overview.mockResolvedValue({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }); page = visit(); page(); await flush(); const tree = page();
    expect(held(tree).every(busy => busy === true)).toBe(true); expect(nodes(tree).some(e => e.props.role === 'alert' && textOf(e).includes('Retry'))).toBe(true);
    // And it is not kept for the visit after that one.
    expect(textOf(visit()())).toContain('Loading automations…');
  });
  describe('MASTER-003 P13: a visit that only remembers', () => {
    const proof = { proven: owner.address, accountKey: 'did:a' } as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']>;
    const visit = () => { host.unmount(); host = new HookHarness(); return () => host.render(() => AutomationsWorkspace({ owner, proof })); };
    const rule = { ...overview.rules[0], ruleId: 'r1', name: 'Mine', state: 'ACTIVE', kind: 'DAILY_WATCH', executionMode: 'CONFIRM_EACH_TIME', timezone: 'UTC', limits: {}, pending: 0 } as unknown as OverviewView['rules'][number];
    const drawn = (tree: ReactNode) => nodes(tree).some(e => (e.props.rule as { name?: string } | undefined)?.name === 'Mine');
    const button = (tree: ReactNode, label: string) => nodes(tree).filter(e => e.type === 'button' && textOf(e) === label);
    const remember = async (rules = [rule]) => { forgetPages(); f.availability = null; f.overview.mockResolvedValue({ ok: true, value: { ...overview, rules } }); const page = visit(); page(); await flush(); page(); };
    it('says that automations cannot be served now, with Retry, instead of leaving the last ones on screen without a word', async () => {
      await remember(); f.availability = { enabled: false, code: 'AUTOMATION_STORE_UNAVAILABLE' };
      const page = visit(); expect(drawn(page())).toBe(true); await flush(); const tree = page(), text = textOf(tree);
      expect(text).toContain('Automations are temporarily unavailable. This is not a change to your automations.'); expect(drawn(tree)).toBe(false); expect(text).not.toContain('Wallet session verified');
      f.availability = null; (button(tree, 'Retry')[0]!.props.onClick as () => void)(); expect(f.reads.at(-1)).toBe('all'); await flush(); expect(drawn(page())).toBe(true);
      // Nor is it kept for the visit after that one.
      f.availability = { enabled: false, code: 'AUTOMATION_UNAVAILABLE' }; const refused = visit(); refused(); await flush(); refused(); expect(textOf(visit()())).toContain('Loading automations…');
    });
    it('an access that was refused says so and leaves nothing private on screen, whichever read says it', async () => {
      const refusals = [() => { f.availability = { enabled: false, code: 'BETA_ACCESS_REQUIRED' }; }, () => { f.availability = new Error('BETA_ACCESS_REQUIRED'); }, () => { f.overview.mockResolvedValue({ ok: false, code: 'BETA_ACCESS_REQUIRED' }); }];
      for (const refuse of refusals) {
        await remember(); refuse(); const page = visit(); expect(drawn(page())).toBe(true); await flush(); const tree = page(), text = textOf(tree);
        expect(text).toContain('BETA_ACCESS_REQUIRED'); expect(drawn(tree)).toBe(false); expect(text).not.toContain('Wallet session verified');
        f.availability = null; f.overview.mockReturnValue(new Promise(() => undefined)); expect(textOf(visit()())).toContain('Loading automations…');
      }
    });
    it('says that there are no automations only once this visit read it; while it reads, or could not, it says that', async () => {
      await remember([]); let answer = deferred<unknown>(); f.overview.mockReturnValue(answer.promise);
      const page = visit(); let text = textOf(page()); expect(text).toContain('Create an automation'); expect(text).not.toContain('No automations yet'); expect(text).toContain('Loading automations…');
      answer.resolve({ ok: true, value: { ...overview, rules: [] } }); await flush(); text = textOf(page()); expect(text).toContain('No automations yet. Choose a routine above.'); expect(text).not.toContain('Loading automations…');
      answer = deferred(); f.overview.mockReturnValue(answer.promise); const failed = visit(); failed(); answer.resolve({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }); await flush(); text = textOf(failed());
      expect(text).not.toContain('No automations yet'); expect(text).toContain('Automations could not be loaded. Try again.');
    });
    it('what it draws is being read again, in the page’s own Refresh', async () => {
      await remember(); const answer = deferred<unknown>(); f.overview.mockReturnValue(answer.promise);
      const page = visit(); let tree = page(); expect(drawn(tree)).toBe(true); expect(button(tree, 'Refresh')).toHaveLength(0); expect(button(tree, 'Refreshing…')[0]?.props.disabled).toBe(true);
      answer.resolve({ ok: true, value: { ...overview, rules: [rule] } }); await flush(); tree = page(); expect(button(tree, 'Refreshing…')).toHaveLength(0); expect(button(tree, 'Refresh')[0]?.props.disabled).toBe(false);
    });
    it('remembers nothing of before a change this page sent, whether or not its answer was seen', async () => {
      await remember(); const page = visit(); page(); await flush(); const run = nodes(page()).find(e => (e.props.rule as { name?: string } | undefined)?.name === 'Mine')!.props.run as (work: () => Promise<{ ok: boolean }>) => Promise<boolean>;
      void run(() => new Promise(() => undefined)); page(); expect(textOf(visit()())).toContain('Loading automations…');
      // The read that follows a change is remembered.
      await remember(); const done = visit(); done(); await flush(); const change = nodes(done()).find(e => (e.props.rule as { name?: string } | undefined)?.name === 'Mine')!.props.run as typeof run;
      f.overview.mockResolvedValue({ ok: true, value: { ...overview, rules: [{ ...rule, name: 'After' }] } }); const sent = change(async () => ({ ok: true })); done(); await flush(); done(); await sent; done();
      expect(nodes(visit()()).some(e => (e.props.rule as { name?: string } | undefined)?.name === 'After')).toBe(true);
    });
  });
  it('MASTER-003 P13: what a visit remembered is dropped when the server refuses it, or no longer serves automations', async () => {
    const proof = { proven: owner.address, accountKey: 'did:a' } as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']>;
    const visit = () => { host.unmount(); host = new HookHarness(); return () => host.render(() => AutomationsWorkspace({ owner, proof })); };
    let page = visit(); page(); await flush(); page();
    f.enabled = false; page = visit(); page(); await flush(); let text = textOf(page());
    expect(text).toContain('Coming soon'); expect(text).not.toContain('Wallet session verified');
    f.enabled = true; page = visit(); expect(textOf(page())).toContain('Loading automations…'); await flush(); page();
    f.overview.mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    page = visit(); page(); await flush(); page(); page = visit(); text = textOf(page()); expect(text).toContain('Loading automations…');
  });
  it('reads availability and the overview in ONE request on open — no second overview when the wallet was already proven', async () => {
    const proof = { proven: owner.address } as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']>;
    const page = () => host.render(() => AutomationsWorkspace({ owner, proof }));
    page(); await flush(); page(); await flush(); page(); await flush();
    expect(f.reads).toEqual(['all']); expect(f.overview).toHaveBeenCalledOnce(); expect(textOf(page())).toContain('Wallet session verified');
  });
  it('a proof that arrives after the first read (session still checking) asks nothing more; a proof that the page waited for reads once', async () => {
    const page = (proven: string | null) => host.render(() => AutomationsWorkspace({ owner, proof: { proven } as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']> }));
    page(null); await flush(); page(null); await flush(); page(owner.address); await flush(); page(owner.address); await flush();
    expect(f.reads).toEqual(['all']);
    host.unmount(); host = new HookHarness(); f.reads = []; f.overview.mockReset();
    f.overview.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' }).mockResolvedValue({ ok: true, value: overview });
    page(null); await flush(); page(null); await flush();
    expect(textOf(page(null))).toContain('Verify wallet ownership to see your automations.');
    page(owner.address); await flush(); page(owner.address); await flush();
    expect(f.reads).toEqual(['all', 'overview']); expect(textOf(page(owner.address))).toContain('Wallet session verified');
  });
  it('a FloFi access refusal is said as such, without a Retry that cannot change it', async () => {
    f.availability = new Error('BETA_WALLET_NOT_LINKED'); work(); await flush();
    const tree = work(), text = textOf(tree);
    expect(text).not.toContain('temporarily unavailable'); expect(text).not.toContain('Coming soon');
    expect(nodes(tree).some(e => e.type === 'button' && textOf(e) === 'Retry')).toBe(false);
  });
  it('a temporary availability failure offers Retry — never the "Coming soon" disabled state — and Retry recovers', async () => {
    f.availability = new Error('AUTOMATION_UNAVAILABLE'); work(); await flush();
    let tree = work(); let text = textOf(tree);
    expect(text).toContain('Automations are temporarily unavailable.'); expect(text).not.toContain('Coming soon');
    f.availability = { enabled: false, code: 'AUTOMATION_UNAVAILABLE' }; (find(tree, e => e.type === 'button' && textOf(e) === 'Retry').onClick as () => void)(); await flush();
    tree = work(); text = textOf(tree); expect(text).toContain('Automations are temporarily unavailable.'); expect(text).not.toContain('Coming soon');
    f.availability = null; (find(tree, e => e.type === 'button' && textOf(e) === 'Retry').onClick as () => void)(); await flush(); work(); await flush();
    expect(textOf(work())).toContain('Wallet session verified');
  });
  it('disables unsupported landing choices when policy and price source are unavailable', async () => { f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: { ...capabilities, routes: [], observable: [], priceSource: 'off' } } }); work(); await flush(); work(); await flush(); const tree = work(); for (const choice of nodes(tree).filter(e => e.props.className === 'automation-choice')) expect(choice.props.disabled).toBe(true); expect(textOf(tree)).toContain('A verified price source is required'); });
});

describe('Automation overview request counts', () => {
  it('reads every 30 seconds while visible, pauses while hidden and refreshes once on each return', async () => {
    vi.useFakeTimers();
    work(); await flush(); work();
    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(30_000);
    expect(f.reads).toEqual(['all', 'overview', 'overview', 'overview', 'overview']);
    visibility('hidden'); focus();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.reads).toHaveLength(5);
    visibility('visible'); await flush(); focus();
    expect(f.reads).toHaveLength(6);
    visibility('hidden');
    tab.visibilityState = 'visible'; focus(); await flush(); visibility('visible');
    expect(f.reads).toHaveLength(7);
    await vi.advanceTimersByTimeAsync(29_999); expect(f.reads).toHaveLength(7);
    await vi.advanceTimersByTimeAsync(1); expect(f.reads).toHaveLength(8);
    host.unmount();
    visibility('hidden'); visibility('visible'); focus();
    expect(vi.getTimerCount()).toBe(0);
    expect(f.reads).toHaveLength(8);
  });

  it('coalesces slow polls and aborts an earlier request for a fresh post-mutation read', async () => {
    vi.useFakeTimers();
    work(); await flush(); work();
    const old = deferred<unknown>();
    f.overview.mockReturnValueOnce(old.promise);
    focus(); focus();
    f.signals[1]?.addEventListener('abort', () => old.reject(Error('aborted')));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.reads).toEqual(['all', 'overview']);
    (find(work(), e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).onClick as () => void)();
    const create = find(work(), e => e.type === CreateForm).run as Parameters<typeof CreateForm>[0]['run'];
    const update = vi.fn(async () => ({ ok: true }));
    const done = create(update);
    await flush();
    expect(update).toHaveBeenCalledOnce();
    expect(f.signals[1]?.aborted).toBe(true);
    expect(await done).toBe(true);
    expect(f.reads).toEqual(['all', 'overview', 'overview']);
    expect(textOf(work())).toContain('Wallet session verified');
    visibility('hidden');
    (find(work(), e => e.type === 'button' && textOf(e) === 'Refresh').onClick as () => void)();
    await flush();
    expect(f.reads).toHaveLength(4);
  });

  it('refreshes on returning even while a mutation is pending', async () => {
    work(); await flush(); work();
    (find(work(), e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).onClick as () => void)();
    const create = find(work(), e => e.type === CreateForm).run as Parameters<typeof CreateForm>[0]['run'];
    const update = deferred<{ ok: boolean }>();
    const done = create(() => update.promise);
    visibility('hidden'); visibility('visible'); focus();
    await flush();
    expect(f.reads).toEqual(['all', 'overview']);
    update.resolve({ ok: false });
    expect(await done).toBe(false);
  });
});

describe('Automation proposals notice', () => {
  it('asks availability alone while automations are not served (never the owner overview); reads the overview once they are', async () => {
    f.enabled = false;
    host.render(() => AutomationInbox({ owner, proven: true, open: vi.fn() })); await flush();
    expect(f.reads).toEqual(['availability']); expect(f.overview).not.toHaveBeenCalled();
    host.unmount(); host = new HookHarness(); f.reads = []; f.enabled = true;
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, pending: [{ id: 'p1' }] } });
    host.render(() => AutomationInbox({ owner, proven: true, open: vi.fn() })); await flush();
    expect(f.reads).toEqual(['availability', 'overview']); expect(f.overview).toHaveBeenCalledOnce();
    expect(textOf(host.render(() => AutomationInbox({ owner, proven: true, open: vi.fn() })))).toContain('1 automation proposal is waiting for you.');
  });
});

describe('BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: a route of the other wallet kind in the manual form', () => {
  const sol = { namespace: 'solana' as const, address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
  const solRoute = { asset: 'SOL' as const, network: 'solana', networkLabel: 'Solana', base: 'SOL', quote: 'USDC', fundsClass: 'REAL_FUNDS' as const };
  const mismatch = { executable: false, reason: 'AUTOMATION_WALLET_NAMESPACE_MISMATCH' };
  // What the server answers for each wallet: a route of the other kind is not executable for the shown wallet, and is for its own.
  const evmView: CapabilityView = { ...capabilities, observable: ['ETH', 'SOL'], routes: [...capabilities.routes, { ...solRoute, ...mismatch }] };
  const solView: CapabilityView = { ...evmView, routes: [...capabilities.routes.map(r => ({ ...r, ...mismatch })), { ...solRoute, executable: true, reason: null }] };
  const proofOf = (proven: string | null) => ({ proven, accountKey: '' }) as unknown as NonNullable<RouteWallet['proof']>;
  const answer = (o: { namespace: string }) => ({ ok: true, value: { ...overview, capabilities: o.namespace === 'solana' ? solView : evmView } });
  const draft = (patch: Record<string, string> = {}) => ({ name: 'Weekly SOL', amount: '1', asset: 'SOL' as const, network: 'solana', ...patch });
  const render = (shown: typeof owner | typeof sol, caps: CapabilityView, other: RouteWallet | null, initial = draft()) =>
    host.render(() => CreateForm({ owner: shown, capabilities: caps, busy: false, run: async task => (await task()).ok, initial, otherWallet: other }));
  const proofShown = (tree: ReactNode) => nodes(tree).filter(e => e.type === WalletProof).map(e => e.props.namespace);
  const continueDisabled = (tree: ReactNode) => find(tree, e => e.type === 'button' && textOf(e) === 'Continue').disabled;

  it('EVM and Solana wallets: the Solana route resolves the Solana wallet, enables Continue and is created for that wallet', async () => {
    f.overview.mockImplementation(async (o: { namespace: string }) => answer(o));
    const other: RouteWallet = { kind: 'solana', owner: sol, proof: proofOf(sol.address) };
    const form = () => render(owner, evmView, other);
    form(); await flush(); let tree = form();
    expect(f.overview).toHaveBeenCalledWith(sol);
    expect(continueDisabled(tree)).toBe(false); expect(proofShown(tree)).toEqual([]);
    await submit(tree); tree = form(); change(tree, 'Time zone', 'UTC'); await submit(form()); tree = form();
    expect(textOf(tree)).toContain('Review and authorize');
    await submit(tree);
    expect(f.create).toHaveBeenCalledExactlyOnceWith(sol, expect.objectContaining({ kind: 'SCHEDULED_DCA', action: { kind: 'ROUTE', asset: 'SOL', side: 'BUY', network: 'solana', amount: '1', slippageBps: 100 } }));
  });
  it('only an EVM wallet: the Solana route asks to connect a Solana wallet in place, keeps the draft and creates nothing', async () => {
    const other: RouteWallet = { kind: 'solana', owner: null, proof: proofOf(null) };
    const form = () => render(owner, evmView, other);
    form(); await flush(); const tree = form();
    expect(proofShown(tree)).toEqual(['solana']);
    expect(textOf(tree)).toContain('This network uses your Solana wallet. Connect or verify it to continue; your draft is kept.');
    expect(continueDisabled(tree)).toBe(true);
    expect(find(tree, e => e.props['aria-label'] === 'Name').value).toBe('Weekly SOL');
    // The Solana network is a choice, never "not available here", and the EVM wallet is not asked about it.
    expect(nodes(tree).filter(e => e.type === 'option' && e.props.value === 'solana').map(e => [e.props.disabled, textOf(e)])).toEqual([[false, 'Solana']]);
    expect(f.overview).not.toHaveBeenCalledWith(sol); expect(f.create).not.toHaveBeenCalled();
  });
  it('a connected Solana wallet without a session is verified in place, then read again and enabled', async () => {
    f.overview.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    let other: RouteWallet = { kind: 'solana', owner: sol, proof: proofOf(null) };
    const form = () => render(owner, evmView, other);
    form(); await flush(); let tree = form();
    expect(proofShown(tree)).toEqual(['solana']); expect(continueDisabled(tree)).toBe(true);
    f.overview.mockImplementation(async (o: { namespace: string }) => answer(o));
    other = { kind: 'solana', owner: sol, proof: proofOf(sol.address) };
    form(); await flush(); tree = form();
    expect(f.overview).toHaveBeenCalledTimes(2); expect(proofShown(tree)).toEqual([]); expect(continueDisabled(tree)).toBe(false);
  });
  it('only a Solana wallet: its Solana route works directly, and an EVM route asks for the EVM wallet', async () => {
    f.overview.mockImplementation(async (o: { namespace: string }) => answer(o));
    const other: RouteWallet = { kind: 'eip155', owner: null, proof: proofOf(null) };
    render(sol, solView, other); await flush(); let tree = render(sol, solView, other);
    expect(continueDisabled(tree)).toBe(false); expect(proofShown(tree)).toEqual([]); expect(f.overview).not.toHaveBeenCalled();
    const evmDraft = draft({ name: 'Weekly ETH', amount: '10', asset: 'ETH', network: 'base' });
    host.unmount(); host = new HookHarness();
    render(sol, solView, other, evmDraft); await flush(); tree = render(sol, solView, other, evmDraft);
    expect(proofShown(tree)).toEqual(['eip155']); expect(continueDisabled(tree)).toBe(true);
    expect(textOf(tree)).toContain('This network uses your EVM wallet. Connect or verify it to continue; your draft is kept.');
  });
  it('a lapsed session of the route wallet at Create asks for that wallet again in place, without marking the shown wallet', async () => {
    f.overview.mockImplementation(async (o: { namespace: string }) => answer(o));
    f.create.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    const other: RouteWallet = { kind: 'solana', owner: sol, proof: proofOf(sol.address) };
    const form = () => render(owner, evmView, other);
    form(); await flush(); let tree = form();
    await submit(tree); tree = form();
    // The owning wallet is said before the automation is created.
    expect(textOf(tree)).toContain('This automation is created for your Solana wallet 9WzDXw…AWWM.');
    change(tree, 'Time zone', 'UTC'); await submit(form()); tree = form();
    expect(textOf(tree)).toContain('Review and authorize');
    await submit(tree); await flush(); tree = form();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(sol, expect.anything());
    expect(proofShown(tree)).toEqual(['solana']);
    expect(find(tree, e => e.type === 'button' && textOf(e) === 'Create automation').disabled).toBe(true);
  });
  it('offers a recurring buy when only a route of the other wallet kind may run', async () => {
    const solOnly: CapabilityView = { ...evmView, routes: evmView.routes.map(r => r.network === 'solana' ? r : { ...r, executable: false, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' }) };
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: solOnly } });
    const page = (other: RouteWallet | null) => host.render(() => AutomationsWorkspace({ owner, otherWallet: other }));
    const recurring = (tree: ReactNode) => find(tree, e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).disabled;
    page(null); await flush(); page(null); await flush();
    expect(recurring(page(null))).toBe(true);
    expect(recurring(page({ kind: 'solana', owner: null, proof: proofOf(null) }))).toBe(false);
  });
  it('an ETH watch report offers its native ETH and WETH routes, each named', async () => {
    const report = { occurrenceId: 'occ-w', ruleId: 'rule-w', ruleName: 'ETH watch', kind: 'WATCH', state: 'PENDING_OWNER', dueAt: '2026-11-12T09:00:00.000Z', expiresAt: '2026-11-13T09:00:00.000Z',
      action: null, notifications: [], handoffId: null, approval: null,
      observations: [{ asset: 'ETH', priceUsd: '3000', previousPriceUsd: null, observedAt: '2026-11-12T09:00:00.000Z', source: 'chainlink', evidence: 'PUBLIC_READ_ONLY' }] };
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, pending: [report] } });
    const page = () => host.render(() => AutomationsWorkspace({ owner }));
    page(); await flush(); page(); await flush();
    // The card is its own component: render it with the props the workspace gives it.
    const element = nodes(page()).find(e => (e.props as { o?: { occurrenceId?: string } }).o?.occurrenceId === 'occ-w')!;
    const cardHost = new HookHarness(), card = () => cardHost.render(() => (element.type as (props: unknown) => ReactNode)(element.props));
    (find(card(), e => e.type === 'button' && textOf(e) === 'Buy').onClick as () => void)();
    const options = nodes(card()).filter(e => e.type === 'option' && typeof e.props.value === 'string' && e.props.value.includes('|'));
    cardHost.unmount();
    expect(options.map(e => [e.props.value, textOf(e)])).toEqual([['ETH|base', 'ETH · Base'], ['WETH|base', 'WETH · Base']]);
  });
  it('keeps the draft through a change of wallet, and drops it when the FloFi account changes', async () => {
    const account = (key: string) => ({ proven: null, accountKey: key }) as unknown as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']>;
    const page = (shown: typeof owner | typeof sol, key: string) => host.render(() => AutomationsWorkspace({ owner: shown, proof: account(key) }));
    f.overview.mockImplementation(async (o: { namespace: string }) => answer(o));
    page(owner, 'account-1'); await flush(); page(owner, 'account-1'); await flush();
    (find(page(owner, 'account-1'), e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).onClick as () => void)();
    (find(page(owner, 'account-1'), e => e.type === CreateForm).onDraftChange as (draft: unknown) => void)({ kind: 'SCHEDULED_DCA', name: 'Kept routine', amount: '1', asset: 'SOL', network: 'solana' });
    // Connecting the Solana wallet selects it in the header: the page now shows that wallet, and the draft is still there.
    page(sol, 'account-1'); await flush(); page(sol, 'account-1'); await flush();
    expect(find(page(sol, 'account-1'), e => e.type === CreateForm).initial).toMatchObject({ name: 'Kept routine', amount: '1', asset: 'SOL', network: 'solana' });
    // Another FloFi account signs in: nothing typed in the earlier session is kept.
    page(sol, 'account-2'); await flush();
    expect(nodes(page(sol, 'account-2')).some(e => e.type === CreateForm)).toBe(false);
  });
  it('drops the draft on sign-out and when no wallet is shown, and keeps it while the account is first being read', async () => {
    const account = (key: string | null) => ({ proven: null, accountKey: key }) as unknown as NonNullable<Parameters<typeof AutomationsWorkspace>[0]['proof']>;
    const page = (shown: typeof owner | null, key: string | null) => host.render(() => AutomationsWorkspace({ owner: shown, proof: account(key) }));
    const open = (key: string | null) => {
      (find(page(owner, key), e => e.props.className === 'automation-choice' && textOf(e).includes('Recurring buy')).onClick as () => void)();
      (find(page(owner, key), e => e.type === CreateForm).onDraftChange as (draft: unknown) => void)({ kind: 'SCHEDULED_DCA', name: 'Typed', amount: '1' });
    };
    const drafted = (key: string | null) => nodes(page(owner, key)).some(e => e.type === CreateForm);
    // Unknown first (null), then known: nothing to drop.
    page(owner, null); await flush(); page(owner, null); await flush(); open(null);
    page(owner, 'account-1'); await flush(); expect(drafted('account-1')).toBe(true);
    // Sign-out ('' after an account) drops it.
    page(owner, ''); await flush(); expect(drafted('')).toBe(false);
    // A disconnect (no wallet shown) drops it too.
    open(''); expect(drafted('')).toBe(true);
    page(null, ''); await flush(); page(owner, ''); await flush(); expect(drafted('')).toBe(false);
  });
});

describe('signature notifications from the verified overview', () => {
  const request = (id: string, state = 'PREPARED') => ({ occurrenceId: id, ruleId: 'rule', kind: 'SCHEDULE', state: 'COMPLETED', action: {},
    expiresAt: new Date(Date.now() + 120_000).toISOString(), approval: { status: 'APPLIED', runsComplete: true, runs: [{ executionId: id,
      status: 'AUTHORIZED', needsObservation: false, reviewExpiresAt: new Date(Date.now() + 10_000).toISOString(),
      attempts: [{ step: 'SWAP', state, transactionHash: null, reconciled: false }] }] } });
  const reply = (recent: unknown[]) => ({ ok: true, value: { ...overview, recent, rules: [{ ruleId: 'rule', executionMode: 'CONFIRM_EACH_TIME' }] } });
  const refresh = async () => undefined;
  const count = (wallet = owner, accountKey = 'alice') => host.render(() => usePendingSignatures(wallet, { accountKey, proven: wallet.address, refresh }, false, false)).count;
  it('keeps waiting proposals separate without a second overview read', async () => {
    const tree = host.render(() => AutomationInbox({ owner, proven: true, sharedCount: 1, open: vi.fn() }));
    await flush();
    expect(textOf(tree)).toContain('1 automation proposal is waiting for you.');
    expect(f.reads).toEqual([]);
  });
  it('opens the actual unsigned runs when overlapping applied proposals share the newest match', async () => {
    const newer = request('newer'), older = request('older');
    older.approval.runs.unshift(...newer.approval.runs);
    f.overview.mockResolvedValueOnce(reply([newer, older]));
    work(); await flush(); work(); await flush();
    expect(textOf(work())).toContain('Recent proposals');
    window.location.search = '?pending=signatures';
    const tree = work();
    expect(textOf(tree)).toContain('Pending signatures');
    expect(nodes(tree).filter(e => e.type === 'a' && textOf(e) === 'Open run').map(e => e.props.href))
      .toEqual(['/app/dashboard/runs/newer', '/app/dashboard/runs/older']);
  });
  it('deduplicates requests, clears on a wallet/account change, and expires without waiting for another read', async () => {
    vi.useFakeTimers();
    f.overview.mockResolvedValueOnce(reply([request('a'), request('a'), request('b')])).mockResolvedValueOnce(reply([request('c')]));
    expect(count()).toBe(0);
    await flush(); expect(count()).toBe(2);
    expect(count(other)).toBe(0);
    await flush(); expect(count(other)).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(count(other)).toBe(0);
    f.overview.mockResolvedValueOnce(reply([request('d')]));
    focus(); await flush(); expect(count(other)).toBe(1);
    expect(count(other, 'bob')).toBe(0);
  });
  it('refreshes on visibility, hides failed reads and excludes submitted, uncertain or declined requests', async () => {
    vi.useFakeTimers();
    f.overview.mockResolvedValueOnce(reply([])).mockImplementationOnce(async () => reply([request('a')])).mockResolvedValueOnce(reply(
      ['CANCELLED', 'EXPIRED', 'REFUSED', 'SUBMITTED', 'PENDING', 'SIGNED', 'CONFIRMED', 'UNKNOWN'].map(state => request(state, state))));
    count(); await flush(); expect(count()).toBe(0);
    await vi.advanceTimersByTimeAsync(30_000); expect(count()).toBe(1);
    visibility('hidden'); expect(count()).toBe(0);
    visibility('visible'); await flush(); expect(count()).toBe(0);
    f.overview.mockResolvedValueOnce(reply([request('x')])).mockRejectedValueOnce(Error('offline'));
    await vi.advanceTimersByTimeAsync(300); focus(); await flush(); expect(count()).toBe(1);
    await vi.advanceTimersByTimeAsync(300); focus(); await flush(); expect(count()).toBe(0);
  });
});

// BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P04, production feedback): a routine made for the person's other connected wallet (a Solana recurring
// buy while an EVM wallet is shown) belongs to that wallet. It stays listed, managed with that wallet, and a failed read is never an empty list.
describe('P04: the automations of the other connected wallet', () => {
  const solana = { namespace: 'solana' as const, address: 'So1anaWa11et' + '1'.repeat(30) };
  const rule = { ruleId: 'rule-sol', name: 'Weekly SOL', state: 'ACTIVE' } as unknown as OverviewView['rules'][number];
  const otherWallet = (proven: string | null = solana.address): RouteWallet => ({ kind: 'solana', owner: solana, proof: { proven } as RouteWallet['proof'] });
  const page = (wallet = otherWallet()) => host.render(() => AutomationsWorkspace({ owner, otherWallet: wallet }));
  const rulesPanel = (tree: ReactNode) => find(tree, e => e.type === 'section' && e.props['aria-labelledby'] === 'automation-rules');

  it('lists them with the shown wallet\'s, counts them, and manages each with its own wallet', async () => {
    f.overview.mockImplementation(async (o: { namespace: string }) => ({ ok: true, value: o.namespace === 'solana' ? { ...overview, rules: [rule] } : overview }));
    page(); await flush(); page(); await flush();
    const tree = page();
    expect(f.overview).toHaveBeenCalledWith(owner);
    expect(f.overview).toHaveBeenCalledWith(solana);
    const panel = rulesPanel(tree);
    expect(textOf(panel.children)).toContain('Your automations1');
    expect(textOf(panel.children)).not.toContain('No automations yet');
    const card = nodes(panel.children).find(e => (e.props.rule as { ruleId?: string } | undefined)?.ruleId === 'rule-sol');
    expect(card?.props.owner).toEqual(solana);
  });

  it('a failed read of the other wallet is offered again, never shown as "No automations yet"', async () => {
    f.overview.mockImplementation(async (o: { namespace: string }) => o.namespace === 'solana' ? { ok: false, code: 'AUTOMATION_UNAVAILABLE' } : { ok: true, value: overview });
    page(); await flush(); page(); await flush();
    const panel = textOf(rulesPanel(page()).children);
    expect(panel).not.toContain('No automations yet');
    expect(panel).toContain('could not be loaded. This is not a change to your automations.');
  });

  it('an unverified other wallet asks for its own proof instead of claiming it has none', async () => {
    f.overview.mockImplementation(async (o: { namespace: string }) => o.namespace === 'solana' ? { ok: false, code: 'WALLET_SESSION_REQUIRED' } : { ok: true, value: overview });
    page(otherWallet(null)); await flush(); page(otherWallet(null)); await flush();
    const tree = page(otherWallet(null)), panel = rulesPanel(tree);
    expect(textOf(panel.children)).toContain('Verify your Solana wallet');
    expect(textOf(panel.children)).not.toContain('No automations yet');
    expect(nodes(panel.children).some(e => e.type === WalletProof && e.props.namespace === 'solana')).toBe(true);
  });
});

// BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): signed in, Telegram is linked once for the FloFi account — one Notifications section stating that it
// covers every wallet of the account; only without an account (wallet-level links) does the other connected wallet show its own.
describe('P06: account-level Telegram in the Notifications section', () => {
  const solana = { namespace: 'solana' as const, address: 'So1anaWa11et' + '1'.repeat(30) };
  const otherWallet: RouteWallet = { kind: 'solana', owner: solana, proof: { proven: solana.address } as RouteWallet['proof'] };
  const notificationSections = (tree: ReactNode) => nodes(tree).filter(e => typeof e.type === 'function' && (e.type as { name?: string }).name === 'Notifications');
  const telegram = (account: OverviewView['telegram']['account']) => ({ available: true, linked: { expiresAt: '2027-03-13T23:01:17.219Z', scope: account ? 'ACCOUNT' as const : 'WALLET' as const }, account });
  const page = () => host.render(() => AutomationsWorkspace({ owner, otherWallet }));

  // The tester's two "Connect Telegram" buttons: a signed-in page whose account the server did not see was drawn as a page without an account.
  it('a signed-in person whose account could not be read is offered no wallet-level Connect: one section says so', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: { available: true, linked: null, account: null } } });
    const draw = () => host.render(() => AutomationsWorkspace({ owner, otherWallet, proof: { proven: owner.address, accountKey: 'did:privy:one' } as never }));
    draw(); await flush(); draw(); await flush();
    const tree = draw(); expect(notificationSections(tree)).toHaveLength(0);
    const sections = nodes(tree).filter(e => e.type === 'section' && e.props['aria-labelledby'] === 'automation-notifications');
    expect(sections).toHaveLength(1); expect(textOf(sections[0]!.props.children as ReactNode)).not.toContain('Connect Telegram');
  });
  it('without an account there is one Connect for two wallets; the other wallet is shown only to end a link it already has', async () => {
    const none = { ...overview, telegram: { available: true, linked: null, account: null } };
    f.overview.mockResolvedValue({ ok: true, value: none }); page(); await flush(); page(); await flush();
    expect(notificationSections(page())).toHaveLength(1);
    host.unmount(); host = new HookHarness();
    f.overview.mockImplementation(async (o: { namespace: string }) => ({ ok: true, value: o.namespace === 'solana' ? { ...overview, telegram: telegram(null) } : none }));
    page(); await flush(); page(); await flush(); expect(notificationSections(page())).toHaveLength(2);
  });

  it.each(['open', 'blocked', 'closed', 'throws'])('Connect goes straight to the bot during the click and says nothing; only a refused tab leaves its link; it refreshes on return (popup %s)', async allowed => {
    const assign = vi.fn(), replace = vi.fn(() => { if (allowed === 'throws') throw new Error(); });
    const open = vi.fn(() => allowed !== 'blocked' ? { closed: allowed === 'closed', location: { replace }, close: vi.fn() } : null);
    Object.assign(browser, { open, location: { assign } });
    const code = 'ABCD-EFGH-JKLM', command = `automations ${code}`, bot = `https://t.me/FloFiAppBot?start=auto_${code}`;
    vi.mocked(createTelegramLinkCode).mockResolvedValue({ ok: true, value: { code, command, expiresAt: new Date(Date.now() + 600_000).toISOString() } });
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: { available: true, linked: null, account: { linked: false, holdsWallet: true } } } });
    work(); await flush(); work(); await flush();
    const section = notificationSections(work())[0]!;
    const child = new HookHarness();
    const render = (el = section) => child.render(() => (el.type as (props: unknown) => ReactNode)(el.props));
    (find(render(), e => e.type === 'button' && textOf(e) === 'Connect Telegram').onClick as () => void)();
    expect(open).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
    await flush();
    if (allowed === 'open') expect(replace).toHaveBeenCalledWith(bot);
    // MASTER-002 (P11): this page is never sent to Telegram. The tab opened: nothing is said, no code and no steps. Refused: the same link, to tap.
    expect(assign).not.toHaveBeenCalled();
    const links = () => nodes(render()).filter(e => e.type === 'a').map(e => (e.props as { href: string }).href);
    expect(links()).toEqual(allowed === 'open' ? [] : [bot]);
    expect(textOf(render())).not.toContain(code);
    if (allowed === 'open') expect(textOf(render())).toMatch(/Telegram ?Connect Telegram$/);
    // Pressed again at once: the same code in a new tab, no second code, and this page still here.
    (find(render(), e => e.type === 'button' && textOf(e) === 'Connect Telegram').onClick as () => void)();
    await flush();
    expect(open).toHaveBeenCalledTimes(2);
    if (allowed === 'open') expect(replace).toHaveBeenCalledTimes(2);
    expect(assign).not.toHaveBeenCalled();
    expect(createTelegramLinkCode).toHaveBeenCalledOnce();
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: telegram({ linked: true, holdsWallet: true }) } });
    focus(); await flush();
    expect(textOf(render(notificationSections(work())[0]!))).toContain('Disconnect Telegram');
    child.unmount();
  });

  // BUILD-FLOFI-PRODUCT-FIX-004 (P01): while a code is open the persisted state is re-read every few seconds (the link happens in Telegram).
  it('polls the persisted link while a code is open, then stops once linked', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-17T16:27:15Z'));
    Object.assign(browser, { open: vi.fn(() => null), location: { assign: vi.fn() } });
    const code = 'ABCD-EFGH-JKLM', command = `automations ${code}`;
    vi.mocked(createTelegramLinkCode).mockResolvedValue({ ok: true, value: { code, command, expiresAt: '2026-12-17T16:37:15Z', scope: 'WALLET' } });
    const unlinked = { ...overview, telegram: { available: true, linked: null, account: null, heldByAccount: true } };
    f.overview.mockResolvedValue({ ok: true, value: unlinked });
    work(); await flush(); work(); await flush();
    const child = new HookHarness(), render = () => { const el = notificationSections(work())[0]!; return child.render(() => (el.type as (props: unknown) => ReactNode)(el.props)); };
    (find(render(), e => e.type === 'button' && textOf(e) === 'Connect Telegram').onClick as () => void)();
    await flush(); work(); await flush();
    expect(textOf(render())).toMatch(/Connect Telegram ?Open Telegram$/);
    const reads = f.overview.mock.calls.length;
    vi.advanceTimersByTime(4_000); await flush();
    expect(f.overview.mock.calls.length).toBeGreaterThan(reads);
    // Linked in Telegram: the next read shows it and polling stops.
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: telegram({ linked: true, holdsWallet: true }) } });
    vi.advanceTimersByTime(4_000); await flush(); work(); await flush(); render();
    expect(textOf(render())).toContain('Disconnect Telegram');
    const settled = f.overview.mock.calls.length;
    vi.advanceTimersByTime(20_000); await flush();
    expect(f.overview.mock.calls.length).toBe(settled);
    child.unmount();
  });

  it('Connect asks for a new code two minutes later, or once the old one expired, whose link is no longer offered', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date('2026-12-17T16:27:15Z'));
    Object.assign(browser, { open: vi.fn(() => null), location: { assign: vi.fn() } });
    vi.mocked(createTelegramLinkCode).mockResolvedValue({ ok: true, value: { code: 'ABCD-EFGH-JKLM', command: 'automations ABCD-EFGH-JKLM', expiresAt: '2026-12-17T16:37:15Z', scope: 'ACCOUNT' } });
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: { available: true, linked: null, account: { linked: false, holdsWallet: true } } } });
    work(); await flush(); work(); await flush();
    const child = new HookHarness(), render = () => { const el = notificationSections(work())[0]!; return child.render(() => (el.type as (props: unknown) => ReactNode)(el.props)); };
    (find(render(), e => e.type === 'button' && textOf(e) === 'Connect Telegram').onClick as () => void)();
    await flush(); work(); await flush(); render();
    const links = () => nodes(render()).filter(e => e.type === 'a').map(e => (e.props as { href: string }).href), bot = (code: string) => `https://t.me/FloFiAppBot?start=auto_${code}`;
    const press = async (code: string, expiresAt: string) => {
      vi.mocked(createTelegramLinkCode).mockResolvedValue({ ok: true, value: { code, command: `automations ${code}`, expiresAt, scope: 'ACCOUNT' } });
      (find(render(), e => e.type === 'button' && textOf(e) === 'Connect Telegram').onClick as () => void)();
      await flush(); work(); await flush();
    };
    expect(links()).toEqual([bot('ABCD-EFGH-JKLM')]);
    // The bot may have answered that the code no longer works (another device asked for one), so it is not opened for ten minutes.
    vi.advanceTimersByTime(119_000); await press('NEWC-NEWC-NEWC', '2026-12-17T16:40:15Z');
    expect(links()).toEqual([bot('ABCD-EFGH-JKLM')]); expect(createTelegramLinkCode).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1_000); await press('NEWC-NEWC-NEWC', '2026-12-17T16:39:15Z');
    expect(links()).toEqual([bot('NEWC-NEWC-NEWC')]); expect(createTelegramLinkCode).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10 * 60_000 + 1); await flush();
    expect(links()).toEqual([]);
    await press('LAST-LAST-LAST', '2026-12-17T16:59:15Z');
    expect(links()).toEqual([bot('LAST-LAST-LAST')]);
    child.unmount();
  });

  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P11): one open code for the whole page. The server keeps one unused code per account, so a second one asked for by
  // another surface (or by the same one drawn again) killed the code Telegram was about to send.
  describe('P11: the open code belongs to the page', () => {
    const unlinked = (account: OverviewView['telegram']['account'] = { linked: false, holdsWallet: true }) => ({ ok: true, value: { ...overview, telegram: { available: true, linked: null, account } } });
    const link = (code: string, scope: 'ACCOUNT' | 'WALLET' = 'ACCOUNT') => ({ ok: true as const, value: { code, command: `automations ${code}`, expiresAt: new Date(Date.now() + 600_000).toISOString(), scope } });
    type View = Parameters<Parameters<typeof AccountTelegram>[0]['render']>[0];
    /** My account's and the Canvas card's surface: what it hands its own layout to draw. */
    const surface = (harness: HookHarness, wallet = owner) => { let view!: View; harness.render(() => AccountTelegram({ owner: wallet, render: value => { view = value; return null; } })); return view; };
    /** The code of the link a surface offers when the browser refused the tab (as here), else null. */
    const offered = (view: View) => nodes(view.detail).filter(e => e.type === 'a').map(e => (e.props as { href: string }).href.replace('https://t.me/FloFiAppBot?start=auto_', ''))[0] ?? null;
    const settled = async (harness: HookHarness, wallet = owner) => { surface(harness, wallet); await flush(); surface(harness, wallet); await flush(); return surface(harness, wallet); };
    beforeEach(() => { Object.assign(browser, { open: vi.fn(() => null) }); f.privy = { ready: true, userId: 'person-1' }; f.overview.mockResolvedValue(unlinked()); });

    it('Automations, My account and the Canvas open the same code, a surface drawn again keeps it, and linking ends it everywhere', async () => {
      vi.mocked(createTelegramLinkCode).mockResolvedValueOnce(link('AAAA-AAAA-AAAA'));
      const first = new HookHarness(), second = new HookHarness();
      (await settled(first)).connect(); await flush();
      expect(offered(surface(first))).toBe('AAAA-AAAA-AAAA');
      expect(offered((await settled(second)))).toBe('AAAA-AAAA-AAAA');
      // The other surface's button opens the same code instead of replacing it.
      surface(second).connect(); await flush();
      expect(createTelegramLinkCode).toHaveBeenCalledOnce();
      first.unmount();
      const again = new HookHarness();
      expect(offered((await settled(again)))).toBe('AAAA-AAAA-AAAA');
      // Linked in Telegram: the surface that reads it first ends the code and the others read the link.
      f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: telegram({ linked: true, holdsWallet: true }) } });
      focus(); await flush(); surface(again); await flush(); surface(second); await flush();
      expect(surface(again)).toMatchObject({ state: 'linked', detail: null });
      expect(surface(second)).toMatchObject({ state: 'linked', detail: null });
      again.unmount(); second.unmount();
    });

    it('BUILD-FLOFI-AI-ORCHESTRATION-001: with the account of the page it connects and disconnects for that one alone, says when another is signed in, and leaves the portfolio grant to the pages', async () => {
      const scoped = (harness: HookHarness, more: object = {}) => { let view!: View; harness.render(() => AccountTelegram({ owner, ...more, render: value => { view = value; return null; } })); return view; };
      const ready = async (harness: HookHarness, more: object = {}) => { for (let i = 0; i < 2; i++) { scoped(harness, more); await flush(); } return scoped(harness, more); }, chat = { scope: 'page', grant: false }, one = new HookHarness();
      vi.mocked(createTelegramLinkCode).mockResolvedValueOnce({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); (await ready(one, chat)).connect(); await flush(); expect(createTelegramLinkCode).toHaveBeenLastCalledWith(owner, 'page'); expect(textOf(scoped(one, chat).detail)).toContain('This browser is now signed in to another account. Reload the page.');
      one.unmount(); f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: telegram({ linked: true, holdsWallet: true, portfolio: { enabled: false, revision: 'rev' } }) } }); const card = new HookHarness(), account = new HookHarness();
      const inChat = await ready(card, chat); expect(inChat).toMatchObject({ state: 'linked', detail: null }); expect(textOf((await ready(account)).detail)).toContain('Allow read-only portfolio access');
      vi.mocked(unlinkTelegram).mockResolvedValueOnce({ ok: true, value: { unlinked: true, linked: false } }); inChat.disconnect(); await flush(); expect(unlinkTelegram).toHaveBeenLastCalledWith(owner, 'page'); card.unmount(); account.unmount();
    });

    it('MASTER-003 P13: a link ended in My account drops what the Automations page remembers of it', async () => {
      f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: telegram({ linked: true, holdsWallet: true }) } }); vi.mocked(unlinkTelegram).mockResolvedValueOnce({ ok: true, value: { unlinked: true, linked: false } });
      const account = new HookHarness(), view = await settled(account); keepPage('automations', 'w', 'linked');
      view.disconnect(); await flush(); await flush(); expect(recallPage('automations', 'w')).toBeNull(); account.unmount();
    });

    it('a surface that has not read the disconnect yet never drops the code another one just asked for', async () => {
      vi.mocked(createTelegramLinkCode).mockResolvedValueOnce(link('AAAA-AAAA-AAAA'));
      f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: telegram({ linked: true, holdsWallet: true }) } });
      const stale = new HookHarness(), fresh = new HookHarness();
      expect(await settled(stale)).toMatchObject({ state: 'linked' });
      f.overview.mockResolvedValue(unlinked());
      (await settled(fresh)).connect(); await flush();
      expect(surface(stale)).toMatchObject({ state: 'linked' }); await flush();
      expect(offered(surface(fresh))).toBe('AAAA-AAAA-AAAA');
      stale.unmount(); fresh.unmount();
    });

    it('a code asked for before the page knows who is signed in stays with that account, and with no other', async () => {
      vi.mocked(createTelegramLinkCode).mockResolvedValueOnce(link('AAAA-AAAA-AAAA'));
      f.privy = { ready: false, userId: null } as never;
      const early = new HookHarness();
      (await settled(early)).connect(); await flush();
      f.privy = { ready: true, userId: 'person-1' };
      surface(early); await flush();
      expect(offered(surface(early))).toBe('AAAA-AAAA-AAAA');
      f.privy = { ready: true, userId: 'person-2' };
      surface(early); await flush();
      expect(surface(early).detail).toBeNull();
      early.unmount();
    });

    it('a code is never shown to another account, nor a wallet\'s own code beside another wallet', async () => {
      vi.mocked(createTelegramLinkCode).mockResolvedValueOnce(link('AAAA-AAAA-AAAA')).mockResolvedValueOnce(link('CCCC-CCCC-CCCC', 'WALLET'));
      const mine = new HookHarness();
      (await settled(mine)).connect(); await flush();
      expect(offered(surface(mine))).toBe('AAAA-AAAA-AAAA');
      f.privy = { ready: true, userId: 'person-2' };
      expect(surface(mine).detail).toBeNull();
      // Signed out: this wallet's own code, which another wallet of the page does not show.
      f.privy = { ready: true, userId: null }; f.overview.mockResolvedValue(unlinked(null as never));
      (await settled(mine)).connect(); await flush();
      expect(offered(surface(mine))).toBe('CCCC-CCCC-CCCC');
      const wallet = new HookHarness();
      expect((await settled(wallet, other)).detail).toBeNull();
      // Someone else signed in while the server answered: that code is neither shown nor opened.
      vi.mocked(createTelegramLinkCode).mockImplementationOnce(async () => { f.privy = { ready: true, userId: 'person-3' }; return link('DDDD-DDDD-DDDD'); });
      surface(wallet, other).connect(); await flush();
      expect(offered(surface(wallet, other))).toBeNull(); expect(textOf(surface(wallet, other).detail)).not.toContain('DDDD');
      mine.unmount(); wallet.unmount();
    });
    // BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P06): My account, the chat and the Canvas card offered a signed-in person a connection of the wallet's own.
    it('signed in, with the account not seen by the server, no connection is offered: it is read again, or the person signs in again', async () => {
      f.overview.mockResolvedValue(unlinked(null as never));
      const page = new HookHarness(), view = await settled(page);
      const notice = nodes(view.detail).find(e => typeof (e.props as { reload?: unknown }).reload === 'function')!, drawn = (notice.type as (props: unknown) => ReactNode)(notice.props);
      expect(view.state).toBe('account'); expect(textOf(drawn)).toContain('could not confirm your account session'); expect(textOf(drawn)).not.toContain('Connect Telegram');
      f.overview.mockResolvedValue(unlinked()); (notice.props as { reload: () => void }).reload();
      expect((await settled(page)).state).toBe('unlinked');
      page.unmount();
    });

    it('an overview slower than the repeated read still arrives: the read on its way is joined, never aborted', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
      vi.mocked(createTelegramLinkCode).mockResolvedValue(link('AAAA-AAAA-AAAA'));
      const surfaceHost = new HookHarness();
      (await settled(surfaceHost)).connect(); await flush(); surface(surfaceHost); await flush(); surface(surfaceHost);
      const slow = deferred<unknown>(), reads = f.overview.mock.calls.length;
      f.overview.mockReturnValue(slow.promise);
      vi.advanceTimersByTime(20_000); await flush();
      expect(f.overview.mock.calls.length).toBe(reads + 1);
      expect(f.signals.at(-1)!.aborted).toBe(false);
      slow.resolve({ ok: true, value: { ...overview, telegram: telegram({ linked: true, holdsWallet: true }) } });
      await flush();
      expect(surface(surfaceHost).state).toBe('linked');
      surfaceHost.unmount();
    });
  });

  // BUILD-FLOFI-PRODUCT-FIX-003 (P01): the page reported "Telegram unlinked." whatever the server removed; the result now decides what is said,
  // and the refreshed overview replaces Unlink with Connect Telegram.
  it.each([
    [{ unlinked: true, linked: false }, 'Telegram unlinked.', true],
    [{ unlinked: false, linked: false }, 'Telegram was not linked.', true],
    [{ unlinked: false, linked: true }, 'Telegram is still linked through another FloFi account. Sign in with that account to disconnect it.', false],
  ])('Unlink reports what the server confirmed (%o)', async (result, said, cleared) => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: telegram({ linked: true, holdsWallet: true }) } });
    vi.mocked(unlinkTelegram).mockImplementation(async () => {
      f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: cleared ? { available: true, linked: null, account: { linked: false, holdsWallet: true } }
        : telegram({ linked: false, holdsWallet: false }) } });
      return { ok: true, value: result };
    });
    work(); await flush(); work(); await flush();
    const section = notificationSections(work())[0]!, child = new HookHarness();
    (find(child.render(() => (section.type as (props: unknown) => ReactNode)(section.props)), e => e.type === 'button' && textOf(e) === 'Disconnect Telegram').onClick as () => void)();
    await flush(); work(); await flush(); work(); await flush();
    const tree = work(), after = notificationSections(tree)[0]!;
    expect(textOf(tree)).toContain(said);
    if (cleared) expect(textOf(tree)).not.toContain('Telegram is still linked');
    const buttons = nodes(child.render(() => (after.type as (props: unknown) => ReactNode)(after.props))).filter(e => e.type === 'button').map(textOf);
    expect(buttons).toContain(cleared ? 'Connect Telegram' : 'Disconnect Telegram');
    child.unmount();
  });

  // BUILD-FLOFI-PRODUCT-FIX-005 (P06): the Disconnect Telegram button states the link; no status sentence or notice paragraph repeats it.
  it('one section for the account, its link stated by Disconnect Telegram alone', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: telegram({ linked: true, holdsWallet: true }) } });
    page(); await flush(); page(); await flush();
    const sections = notificationSections(page());
    expect(sections).toHaveLength(1);
    const rendered = new HookHarness().render(() => (sections[0]!.type as (props: unknown) => ReactNode)(sections[0]!.props));
    expect(nodes(rendered).some(e => e.type === 'button' && textOf(e) === 'Disconnect Telegram')).toBe(true);
    expect(nodes(rendered).some(e => e.type === 'button' && textOf(e) === 'Connect Telegram')).toBe(false);
    expect(textOf(rendered)).not.toMatch(/linked to your chat|not linked\.|A notification never authorizes anything/);
  });

  it('a wallet the account does not hold is told so, with no second connection; a guest with two wallets has one', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: { available: true, linked: null, account: { linked: true, holdsWallet: false } } } });
    page(); await flush(); page(); await flush();
    const [section] = notificationSections(page());
    const rendered = new HookHarness().render(() => (section!.type as (props: unknown) => ReactNode)(section!.props));
    expect(textOf(rendered)).toContain('this wallet is not linked to your account');
    expect(nodes(rendered).some(e => e.type === 'button' && textOf(e) === 'Connect Telegram')).toBe(false);
    // MASTER-002 (P11): the account's link can be ended from here too; without it this wallet could neither use that chat nor connect another.
    vi.mocked(unlinkTelegram).mockResolvedValue({ ok: true, value: { unlinked: true, linked: false } });
    (find(rendered, e => e.type === 'button' && textOf(e) === 'Disconnect Telegram').onClick as () => void)();
    expect(unlinkTelegram).toHaveBeenCalledWith(owner);
    await flush();

    f.overview.mockResolvedValue({ ok: true, value: { ...overview, telegram: { available: true, linked: null, account: null } } });
    host.unmount(); host = new HookHarness();
    page(); await flush(); page(); await flush();
    expect(notificationSections(page())).toHaveLength(1);
  });
});

describe('An automation handed over by a chat (BUILD-FLOFI-DEFI-INTELLIGENCE-001, C07)', () => {
  const able: CapabilityView = { ...capabilities, observable: ['ETH', 'BTC'], conditionMetrics: METRICS.filter(metric => metric !== 'IN_RANGE') };
  const limits = { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
  const expression: Expression = { version: 1, checkEveryMinutes: 15, root: { op: 'OR', id: 'g1', nodes: [{ op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } },
    { op: 'NOT', id: 'n1', node: { op: 'IS', id: 'c2', metric: 'PRICE', comparison: 'GT', value: '90000', subject: { asset: 'BTC' } } }] } };
  const input = { version: 1 as const, kind: 'PRICE_TRIGGER' as const, name: 'Alert: ETH, BTC', timezone: 'Europe/Lisbon', expression, action: null, limits, expiresAt: null };
  /** Opens the page at a link; what is left in the address is what it wrote there. */
  function at(path: string) {
    const left: string[] = [];
    Object.assign(browser, { location: { search: '', pathname: '/app/automations', hash: path.slice('/app/automations'.length) }, history: { state: null, replaceState: (_: unknown, __: string, url: string) => { left.push(url); (browser as unknown as { location: { hash: string } }).location.hash = ''; } } });
    return left;
  }
  it('opens the form at its review with exactly what was understood, takes it out of the address and creates nothing', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: able } });
    const left = at(automationHandoffPath({ input })!); work(); await flush();
    const tree = work(), props = find(tree, e => e.type === CreateForm) as Parameters<typeof CreateForm>[0];
    expect(left).toEqual(['/app/automations']); expect(props).toMatchObject({ initialStep: 3, unfinished: false, initial: { kind: 'PRICE_TRIGGER', name: 'Alert: ETH, BTC', timezone: 'Europe/Lisbon', source: 'NONE', several: true, every: '15', expression: draftOf(expression.root) } });
    expect(textOf(tree)).toContain('Filled in from a link. Check it before you create it.');
    const opened = new HookHarness(), draw = () => opened.render(() => CreateForm({ ...props, run: async task => (await task()).ok }));
    draw(); await flush(); expect(textOf(draw())).toContain('If the ETH price is below $3,000 or not (the BTC price is above $90,000)');
    expect(f.create).not.toHaveBeenCalled();
    await (find(draw(), e => e.type === 'form').onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} }); await flush();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ kind: 'PRICE_TRIGGER', timezone: 'Europe/Lisbon', expression, action: null })); opened.unmount();
  });
  it('with something of the wallet to choose it opens at the condition and says so', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: able } });
    const holding = { op: 'IS', id: 'c2', metric: 'BALANCE_USD', comparison: 'LT', value: '50', subject: { network: 'base', address: null, symbol: 'ETH', decimals: 18 } } as const;
    at(automationHandoffPath({ input: { ...input, expression: { ...expression, root: { op: 'AND', id: 'g1', nodes: [expression.root.op === 'OR' ? expression.root.nodes[0]! : expression.root, holding] } } } })!); work(); await flush();
    const tree = work();
    expect(find(tree, e => e.type === CreateForm)).toMatchObject({ initialStep: 2, unfinished: true, initial: { several: true, expression: { op: 'AND', nodes: [{ metric: 'PRICE', value: '3000' }, { metric: 'BALANCE_USD', value: '50', subject: null }] } } });
    expect(textOf(tree)).toContain('Filled in from a link. Check it and choose what is missing.');
  });
  it('a second link while the form is open starts it again with what that one holds', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: able } });
    const form = () => nodes(work()).find(e => e.type === CreateForm)! as Element & { key: string | null };
    at(automationHandoffPath({ input })!); work(); await flush(); const first = form();
    const other = { ...input, expression: { version: 1 as const, checkEveryMinutes: 15, root: { op: 'IS' as const, id: 'c1', metric: 'PRICE' as const, comparison: 'LT' as const, value: '1000', subject: { asset: 'ETH' as const } } } };
    at(automationHandoffPath({ input: other })!); browser.dispatchEvent(new Event('hashchange')); work(); await flush(); const second = form();
    // The form keeps its own draft for as long as it is the same one: another key is what makes it another form.
    expect(second.props).toMatchObject({ initial: { expression: { value: '1000' } } }); expect(second.key).not.toBe(first.key);
  });
  it('waits for a wallet that has to be connected or verified, and opens then', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { ...overview, capabilities: able } }); at(automationHandoffPath({ input })!);
    const page = (who: typeof owner | null) => host.render(() => AutomationsWorkspace({ owner: who }));
    page(null); await flush(); expect(nodes(page(null)).some(e => e.type === CreateForm)).toBe(false);
    page(owner); await flush(); expect(find(page(owner), e => e.type === CreateForm)).toMatchObject({ initialStep: 3 });
  });
  it('an hour said in a chat that knows no time zone is read on the clock of whoever opens the link', async () => {
    const daily = { version: 1, kind: 'DAILY_WATCH', name: 'BTC report', schedule: { frequency: 'DAILY', weekday: null, time: '09:00', timezone: 'UTC' }, watch: { assets: ['BTC'] }, expiresAt: null } as unknown as AutomationInput;
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'America/Sao_Paulo' } as Intl.ResolvedDateTimeFormatOptions);
    try {
      for (const [path, timezone] of [[automationHandoffPath({ input: inTimeZone(daily, OWN_CLOCK_ZONE) })!, 'America/Sao_Paulo'], [automationHandoffPath({ input: daily })!, 'UTC']] as const) {
        const handed = readAutomationHandoff(path.slice('/app/automations'.length))!; expect(draftOfHandoff(handed), timezone).toMatchObject({ kind: 'DAILY_WATCH', frequency: 'DAILY', time: '09:00', timezone });
      }
    } finally { vi.restoreAllMocks(); }
  });
  it('a link FloFi did not write opens the page as usual, says so and fills nothing in', async () => {
    const left = at('/app/automations#automation=eyJ2IjoxfQ'); work(); await flush(); const tree = work();
    expect(nodes(tree).some(e => e.type === CreateForm)).toBe(false); expect(left).toEqual(['/app/automations']); expect(textOf(tree)).toContain('That link holds no automation FloFi can open.');
  });
});

// BUILD-FLOFI-POSITION-GUARDIAN-001: a Guardian is one of these rules, listed once, by its own name and state, and managed on the Agents page. Its alert offers the workflow its owner asked for, never an approval link.
describe('Guardians on the Automations page', () => {
  const guarded = (over: Partial<GuardianView> = {}) => { return without(guardianRule(owner, 'g', guardianView('LENDING', { report: report([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4', 'TRUE')] })]), ...over })), 'owner'); };
  const shown = async (view: Partial<OverviewView>) => { f.overview.mockResolvedValue({ ok: true, value: { ...overview, ...view } }); const page = () => host.render(() => AutomationsWorkspace({ owner, guardianOpener: { wallets: { evm: owner.address, solana: null }, open: () => null } })); page(); await flush(); page(); await flush(); return page(); };
  const inside = (element: Element) => new HookHarness().render(() => (element.type as (props: unknown) => ReactNode)(element.props)), links = (tree: ReactNode) => nodes(tree).filter(e => typeof e.props.href === 'string').map(e => e.props.href);
  it('lists it once, by its kind, figure and state, with a link to where it is managed and no second form', async () => {
    const rule = guarded(), tree = await shown({ rules: [rule] }), cards = nodes(tree).filter(e => (e.props.rule as { ruleId?: string } | undefined)?.ruleId === rule.ruleId); expect(cards).toHaveLength(1);
    const card = inside(cards[0]!), said = textOf(card); for (const part of ['Loan Guardian', 'Monitoring', 'Aave V3 · Base: Health factor 1.4', 'health factor is below 1.5', 'Pause']) expect(said).toContain(part);
    for (const absent of ['Notify me only', 'Edit', 'Open in Canvas']) expect(said).not.toContain(absent); expect(links(card)).toEqual([`/app/agents?guardian=${rule.ruleId}`]);
  });
  it('its alert says what it found; it prepares when its owner asked for a workflow, and is dismissed like any other', async () => {
    const recipe = { kind: 'REPAY', target: { metric: 'HEALTH_FACTOR', value: '2' } } as const, rule = guarded({ mode: 'PREPARE', recipe }), full = { ...rule, owner }, alert = alertOf(full, 'o');
    const card = async (pending: OverviewView['pending']) => { const tree = await shown({ rules: [rule], pending }); return inside(nodes(tree).find(e => (e.props.o as { occurrenceId?: string } | undefined)?.occurrenceId === alert.occurrenceId)!); }, prepares = (tree: ReactNode) => nodes(tree).flatMap(e => Array.isArray(e.props.items) ? e.props.items as { request: unknown }[] : []);
    const offered = await card([alert]); expect(nodes(offered).find(e => Array.isArray(e.props.targets))!.props.targets).toEqual(alert.guardian!.targets); expect(textOf(offered)).toContain('Dismiss'); expect(textOf(offered)).not.toContain('Review in FloFi'); expect(prepares(offered)).toMatchObject([{ request: { from: 'OCCURRENCE', occurrenceId: alert.occurrenceId } }]);
    host = new HookHarness(); forgetPages(); expect(prepares(await card([{ ...alert, guardian: { ...alert.guardian!, prepare: null } }]))).toEqual([]);
  });
});

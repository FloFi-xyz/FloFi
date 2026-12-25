// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { CopilotAutomationProposal, CopilotAutomationProposals } from './copilot-automation-proposal';
import { keepPage, recallPage } from '../state/page-memory';
import { TokenIdentity, TokenRouteNote } from './automation-token-picker';
import { ConditionPreview } from './condition-report';
import { ZoneChoice } from './zone-choice';
import { ERROR_TEXT } from '../automations/explain';
import { inTimeZone } from '../domain/automation-zone';
import type { AutomationReport } from '../domain/automation-changes';
import type { AutomationInput } from '../automations/definition';
import type { WorkflowOwner } from '../domain/saved-workflow';
import type { CapabilityView } from '../automations/views';

const f = vi.hoisted(() => ({ overview: vi.fn(), create: vi.fn(), delegation: vi.fn(), route: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'mode' }));
vi.mock('../app/automation-action', () => ({ automationOverview: f.overview, createAutomation: f.create }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (value: string, ...args: unknown[]) => value.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) }) }));
vi.mock('./wallet-proof', () => ({ WalletProof: () => null }));
vi.mock('../state/automation-tokens', () => ({ useTokenRoute: f.route }));
vi.mock('./automation-token-picker', () => ({ TokenRouteNote: () => null, TokenIdentity: () => null }));
vi.mock('./delegated-automations', () => ({ DELEGATION_ERROR_TEXT: {}, DelegatedLimitsFlow: () => null,
  useDelegationEnabled: () => true, useDelegation: f.delegation, useDelegationRunner: () => ({ busy: false, messages: null, run: vi.fn() }) }));

const wallet: WorkflowOwner = { namespace: 'eip155', address: '0x' + 'a'.repeat(40) };
const input: AutomationInput = { version: 1, kind: 'SCHEDULED_DCA', name: 'Weekly ETH',
  schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'Europe/Lisbon' },
  action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 50 },
  limits: { maxAmountPerExecution: '10', maxAmountPerPeriod: { amount: '40', period: 'MONTH' },
    maxOccurrencesPerPeriod: { count: 4, period: 'MONTH' }, cooldownMinutes: 60, maxSlippageBps: 50 }, expiresAt: '2027-01-01T00:00:00Z' };
const capabilities: CapabilityView = { priceSource: 'chainlink', priceEvidence: 'PUBLIC_READ_ONLY', observable: ['ETH'], unavailable: [],
  routes: [{ asset: 'ETH', network: 'base', networkLabel: 'Base', quote: 'USDC', base: 'ETH', executable: true, reason: null, fundsClass: 'REAL_FUNDS' },
    { asset: 'WETH', network: 'base', networkLabel: 'Base', quote: 'USDC', base: 'WETH', executable: true, reason: null, fundsClass: 'REAL_FUNDS' }] };
type Element = ReactElement<{ children?: ReactNode; disabled?: boolean; onClick?: () => Promise<void> | void }>;
function nodes(value: ReactNode): Element[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!isValidElement(value)) return [];
  return [value as Element, ...nodes((value as Element).props.children)];
}
function textOf(value: ReactNode): string {
  if (Array.isArray(value)) return value.map(textOf).join('');
  return isValidElement(value) ? textOf((value as Element).props.children) : value == null ? '' : String(value);
}
const button = (tree: ReactNode) => nodes(tree).find(node => node.type === 'button' && textOf(node) === 'Create automation')!;
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
let host: HookHarness;
beforeEach(() => {
  host = new HookHarness(); vi.resetAllMocks(); f.overview.mockResolvedValue({ ok: true, value: { capabilities } });
  f.route.mockReturnValue({ status: 'idle', retry: vi.fn() }); f.create.mockResolvedValue({ ok: true, value: { ruleId: 'persisted-rule' } }); f.delegation.mockReturnValue({ overview: null });
});
afterEach(() => host.unmount());
const read = (owner: WorkflowOwner = wallet, proof?: Parameters<typeof CopilotAutomationProposal>[0]['proof']) =>
  host.render(() => CopilotAutomationProposal({ input, owner, ...(proof ? { proof } : {}), dismiss: vi.fn() }));

describe('BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the card names the asset traded', () => {
  it('an ETH sale reads native ETH and never WETH; a WETH sale reads WETH', async () => {
    const sale = (asset: 'ETH' | 'WETH') => ({ ...input, action: { kind: 'ROUTE', asset, side: 'SELL', network: 'base', amount: '0.1', slippageBps: 50 } }) as AutomationInput;
    for (const asset of ['ETH', 'WETH'] as const) {
      host.unmount(); host = new HookHarness();
      const render = () => host.render(() => CopilotAutomationProposal({ input: sale(asset), owner: wallet, dismiss: vi.fn() }));
      render(); await flush();
      const text = textOf(render());
      expect(text).toContain(`Sell · 0.1 ${asset}`);
      if (asset === 'ETH') expect(text).not.toContain('WETH');
    }
  });
});

describe('KAN-114: the card of a recurring deposit in Aave V3', () => {
  const deposit = { ...input, name: 'USDC recurring deposit', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'UTC' }, action: { kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount: '100' },
    limits: { maxAmountPerExecution: '100', maxAmountPerPeriod: { amount: '300', period: 'MONTH' }, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null } as AutomationInput;
  const markets = (executable: boolean) => ({ ok: true, value: { capabilities: { ...capabilities, supplies: [{ protocol: 'AAVE_V3', network: 'base', networkLabel: 'Base', assets: ['USDC', 'WETH'], executable, reason: executable ? null : 'MAINNET_HANDOFF_DISABLED_BY_POLICY' }] } } });
  const draw = (owner: WorkflowOwner | null = wallet) => host.render(() => CopilotAutomationProposal({ input: deposit, owner, walletKind: 'eip155', dismiss: vi.fn() }));
  it('says a deposit, its protocol, network, amount and hour, and creates exactly that', async () => {
    f.overview.mockResolvedValue(markets(true)); draw(); await flush(); const tree = draw(), text = textOf(tree);
    for (const said of ['Recurring deposit', 'AssetUSDC', 'ActionDeposit 100 USDC', 'ProtocolAave V3', 'NetworkBase', 'Every Friday at 14:30 (UTC)', '300 USDC / month', 'REAL FUNDS']) expect(text).toContain(said);
    expect(text).not.toMatch(/buy|sell|purchase|price difference|Notify me/i); expect(nodes(tree).filter(node => node.type === 'input')).toEqual([]);
    await button(tree).props.onClick?.(); await flush(); expect(f.create).toHaveBeenCalledExactlyOnceWith(wallet, deposit);
  });
  it('cannot be created where this deployment does not hand one to its owner, and says why; without a wallet it asks for the EVM one', async () => {
    f.overview.mockResolvedValue(markets(false)); draw(); await flush(); const tree = draw(); expect(button(tree).props.disabled).toBe(true); expect(textOf(tree)).toContain('Real-funds automations are disabled on this deployment.');
    host.unmount(); host = new HookHarness(); expect(textOf(draw(null))).toContain('Connect your EVM wallet to create this automation: it makes and signs each deposit.');
  });
});

describe('what the card draws, and when', () => {
  const expression = { version: 1 as const, checkEveryMinutes: 15, root: { op: 'IS' as const, id: 'a', metric: 'PRICE' as const, comparison: 'LT' as const, value: '3000', subject: { asset: 'ETH' as const } } };
  const alert = { version: 1, kind: 'PRICE_TRIGGER', name: 'ETH', timezone: 'Europe/Lisbon', expression, action: null, expiresAt: null, limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } } as AutomationInput;
  const draw = (more: Partial<Parameters<typeof CopilotAutomationProposal>[0]> = {}) => host.render(() => CopilotAutomationProposal({ input: alert, owner: wallet, dismiss: vi.fn(), ...more })) as Element, held = (tree: Element) => (tree.props as unknown as Record<string, unknown>)['data-reading'] === true;
  const preview = (tree: ReactNode) => nodes(tree).find(node => node.type === ConditionPreview)?.props as { enabled: boolean } | undefined, labels = (tree: ReactNode) => nodes(tree).filter(node => node.type === 'dt').map(textOf);
  it('its rows are there at once, and what is below them only once it is known, so no button is pushed after it was on screen', async () => {
    const answered = deferred<unknown>(), able = { ...capabilities, conditionMetrics: ['PRICE'] } as CapabilityView; f.overview.mockReturnValue(answered.promise);
    const first = draw(), rows = labels(first); expect(held(first)).toBe(true); expect(rows).toContain('Read from'); expect(preview(first)).toMatchObject({ enabled: false });
    answered.resolve({ ok: true, value: { capabilities: able } }); await flush(); const known = draw(); expect(held(known)).toBe(false); expect(labels(known)).toEqual(rows); expect(preview(known)).toMatchObject({ enabled: true }); expect(textOf(known)).toContain('Read fromChainlink');
    // Changed in the chat, it is asked again: what is on screen stays there, and only the button waits.
    const again = deferred<unknown>(); f.overview.mockReturnValue(again.promise); const changed = draw({ input: { ...alert, name: 'Other' } as AutomationInput }); expect(held(changed)).toBe(false); expect(button(changed).props.disabled).toBe(true); expect(textOf(changed)).toContain('Read fromChainlink'); expect(preview(changed)).toMatchObject({ enabled: true });
  });
  it('a refusal, a wallet to verify, no wallet and a created one are each drawn whole', async () => {
    f.overview.mockResolvedValue({ ok: false, code: 'AUTOMATIONS_NOT_ENABLED' }); draw(); await flush(); expect(held(draw())).toBe(false); expect(preview(draw())).toBeUndefined();
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); draw({ proof: {} as never }); await flush(); expect(held(draw({ proof: {} as never }))).toBe(false);
    host.unmount(); host = new HookHarness(); expect(held(draw({ owner: null }))).toBe(false); host.unmount(); host = new HookHarness(); expect(held(draw({ createdRuleId: 'rule' }))).toBe(false);
  });
  it('a wait a person notices draws the card as it is known, and says what it waits for', async () => {
    vi.useFakeTimers();
    try { f.overview.mockReturnValue(new Promise(() => undefined)); expect(held(draw())).toBe(true); vi.advanceTimersByTime(4_000); const tree = draw(); expect(held(tree)).toBe(false); expect(button(tree).props.disabled).toBe(true); expect(textOf(tree)).toContain('Loading automations…'); } finally { vi.useRealTimers(); }
  });
  it('it reads and creates for the account of the page, when the chat gives it, and says when another one is signed in', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { capabilities, rules: [] } }); const show = () => draw({ input, scope: 'page', proposalId: 'proposal-1' }); show(); await flush(); expect(f.overview).toHaveBeenCalledExactlyOnceWith(wallet, 'page');
    f.create.mockResolvedValueOnce({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); await button(show()).props.onClick?.(); await flush(); expect(f.create).toHaveBeenCalledExactlyOnceWith(wallet, input, 'proposal-1', 'page'); expect(textOf(show())).toContain('This browser is now signed in to another account. Reload the page.');
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue({ ok: false, code: 'ACCOUNT_SESSION_CHANGED' }); show(); await flush(); expect(textOf(show())).toContain('This browser is now signed in to another account. Reload the page.'); expect(button(show()).props.disabled).toBe(true);
  });
});
describe('Chat automation uses the real owner-scoped management boundary', () => {
  it('checks the server session without prompting or signing and submits the unchanged reviewed manifest', async () => {
    expect(button(read()).props.disabled).toBe(true); await flush();
    const tree = read(); expect(button(tree).props.disabled).toBe(false); expect(f.overview).toHaveBeenCalledExactlyOnceWith(wallet);
    // Account management permission is not promoted to the independent delegated signing proof.
    expect(f.delegation).toHaveBeenLastCalledWith(null, false);
    expect(textOf(tree)).toContain('Every Monday at 09:00 (Europe/Lisbon)');
    // BUILD-FLOFI-UX-AUTOMATION-001: the owning wallet is named before Create. Owner decision of 2026-12-23: as a label with its value, and no sentence says again that nothing is authorized.
    expect(textOf(tree)).toContain('EVM wallet0xaaaa…aaaa'); expect(textOf(tree)).not.toMatch(/Ask me before|authorizes no|manifest review|signature/i);
    for (const constraint of ['40 USDC / month', '4 / month', 'Cooldown (minutes)60', 'Max price difference limit0.5%', 'Max price difference0.5%', '2027-01-01T00:00:00Z']) expect(textOf(tree)).toContain(constraint);
    await button(tree).props.onClick?.(); await flush();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(wallet, input); expect(textOf(read())).toContain('Automation created'); expect(textOf(read())).not.toContain('will ask you');
  });
  it('a limit nobody set is not listed', async () => {
    const limits = { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, plain = { ...input, limits, expiresAt: null } as AutomationInput;
    host.render(() => CopilotAutomationProposal({ input: plain, owner: wallet, dismiss: vi.fn() })); await flush(); const text = textOf(host.render(() => CopilotAutomationProposal({ input: plain, owner: wallet, dismiss: vi.fn() })));
    const lower = textOf(host.render(() => CopilotAutomationProposal({ input: { ...plain, limits: { ...limits, maxAmountPerExecution: '9' } } as AutomationInput, owner: wallet, dismiss: vi.fn() }))); expect(lower).toContain('Max per execution9 USDC');
    // A cap is counted in what each trade spends: of a sale, the asset it sells.
    const sale = textOf(host.render(() => CopilotAutomationProposal({ input: { ...plain, action: { kind: 'ROUTE', asset: 'ETH', side: 'SELL', network: 'base', amount: '0.2', slippageBps: 50 }, limits: { ...limits, maxAmountPerExecution: '0.3', maxAmountPerPeriod: { amount: '1', period: 'WEEK' } } } as AutomationInput, owner: wallet, dismiss: vi.fn() }))); expect(sale).toContain('Max per execution0.3 ETH'); expect(sale).toContain('Max amount per period1 ETH / week');
    expect(text).toContain('Recurring buy'); expect(text).toContain('Max price difference'); expect(text).not.toMatch(/Max per execution|Cooldown|Max price difference limit|per period|Expires on|—/);
  });
  it('MASTER-003 P13: an automation created in the chat drops what the Automations page remembers, also when its answer is lost', async () => {
    for (const lost of [false, true]) {
      host.unmount(); host = new HookHarness(); keepPage('automations', 'w', 'rules'); if (lost) f.create.mockRejectedValue(new Error('network'));
      read(); await flush(); const tree = read(); expect(recallPage('automations', 'w')).toBe('rules');
      await button(tree).props.onClick?.(); await flush(); expect(recallPage('automations', 'w')).toBeNull();
    }
  });
  it('requires proof when the server refuses the selected identity, then retries after proof', async () => {
    f.overview.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); read(); await flush();
    const proof = { proven: null } as unknown as Parameters<typeof CopilotAutomationProposal>[0]['proof'];
    expect(button(read(wallet, proof)).props.disabled).toBe(true); expect(f.create).not.toHaveBeenCalled();
    read(wallet, { ...proof!, proven: wallet.address }); await flush(); expect(button(read(wallet, { ...proof!, proven: wallet.address })).props.disabled).toBe(false);
  });
  it('refuses a session that expires during submit without claiming persistence or losing the draft', async () => {
    read(); await flush(); f.create.mockResolvedValueOnce({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    await button(read()).props.onClick?.(); await flush();
    const tree = read(); expect(button(tree).props.disabled).toBe(true); expect(textOf(tree)).not.toContain('Automation created.');
    expect(textOf(tree)).toContain('Every Monday at 09:00'); expect(input.action).toMatchObject({ amount: '10' });
  });
  it('ignores a late response for a different wallet and leaves unavailable price capabilities blocked', async () => {
    const old = deferred<{ ok: true; value: { capabilities: CapabilityView } }>(); f.overview.mockReturnValueOnce(old.promise);
    read();
    const other: WorkflowOwner = { ...wallet, address: '0x' + 'b'.repeat(40) };
    f.overview.mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); read(other); await flush();
    old.resolve({ ok: true, value: { capabilities } }); await flush(); expect(button(read(other)).props.disabled).toBe(true);
    expect(f.create).not.toHaveBeenCalled();
  });
  it('never creates a monitoring rule when its deployment has no observable price feed', async () => {
    const watch: AutomationInput = { version: 1, kind: 'DAILY_WATCH', name: 'ETH watch', schedule: input.schedule, watch: { assets: ['ETH'] }, expiresAt: null };
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: { ...capabilities, priceSource: 'off', observable: [] } } });
    const render = () => host.render(() => CopilotAutomationProposal({ input: watch, owner: wallet, dismiss: vi.fn() }));
    render(); await flush(); const tree = render(); expect(button(tree).props.disabled).toBe(true);
    expect(textOf(tree)).toContain('FloFi has no price source for Ethereum right now. Choose another asset.'); expect(f.create).not.toHaveBeenCalled();
  });
});

describe('owner request of 2026-12-23: the clock of a proposal is chosen on its card', () => {
  const choice = (tree: ReactNode) => nodes(tree).find(node => node.type === ZoneChoice as unknown)?.props as { value: string; disabled: boolean; onChange(timezone: string): void } | undefined;
  it('offers the time zones of every automation card, and another one is the same proposal: nothing is read again', async () => {
    const onZone = vi.fn(), render = (shown: AutomationInput) => host.render(() => CopilotAutomationProposal({ input: shown, owner: wallet, dismiss: vi.fn(), onZone }));
    render(input); await flush(); expect(choice(render(input))).toMatchObject({ value: 'Europe/Lisbon' });
    choice(render(input))!.onChange('UTC'); expect(onZone).toHaveBeenCalledExactlyOnceWith('UTC');
    const utc = inTimeZone(input, 'UTC'), tree = render(utc); expect(choice(tree)).toMatchObject({ value: 'UTC' }); expect(textOf(tree)).toContain('Every Monday at 09:00 (UTC)'); expect(textOf(tree)).not.toContain('Loading automations');
    await flush(); expect(f.overview).toHaveBeenCalledOnce(); expect(button(render(utc)).props.disabled).toBe(false);
    await button(render(utc)).props.onClick?.(); await flush(); expect(f.create).toHaveBeenCalledExactlyOnceWith(wallet, utc); expect(choice(render(utc))).toBeUndefined();
  });
  it('is fixed once Create was sent and its answer was lost, and a saved rule is shown on the clock it is on', async () => {
    const onZone = vi.fn(), onCreated = vi.fn(), render = (shown: AutomationInput) => host.render(() => CopilotAutomationProposal({ input: shown, owner: wallet, dismiss: vi.fn(), onZone, onCreated, proposalId: 'proposal-1' }));
    f.overview.mockResolvedValue({ ok: true, value: { capabilities, rules: [] } }); f.create.mockRejectedValueOnce(new Error('network')); render(input); await flush(); expect(choice(render(input))!.disabled).toBe(false);
    await button(render(input)).props.onClick?.(); await flush(); expect(choice(render(input))!.disabled).toBe(true); expect(textOf(render(input))).toContain('Automations are unavailable on this deployment right now.');
    // The same one may be sent again, exactly as it was: the server answers with the rule it saved.
    await button(render(input)).props.onClick?.(); await flush(); expect(f.create.mock.calls).toEqual([[wallet, input, 'proposal-1'], [wallet, input, 'proposal-1']]); expect(onCreated).toHaveBeenCalledExactlyOnceWith('persisted-rule');
    // Opened somewhere else, on another clock: what is saved is what the card says.
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue({ ok: true, value: { capabilities, rules: [{ ruleId: 'rule-1', proposalId: 'proposal-1', timezone: 'Europe/Lisbon' }] } });
    const utc = inTimeZone(input, 'UTC'); render(utc); await flush(); expect(textOf(render(utc))).toContain('Every Monday at 09:00 (Europe/Lisbon)'); expect(textOf(render(utc))).toContain('Automation created'); expect(choice(render(utc))).toBeUndefined();
  });
  it('is not asked where no hour is said', async () => {
    const alert = { version: 1, kind: 'PRICE_TRIGGER', name: 'ETH', timezone: 'Europe/Lisbon', condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 }, action: null,
      limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null } as AutomationInput;
    const render = () => host.render(() => CopilotAutomationProposal({ input: alert, owner: wallet, dismiss: vi.fn(), onZone: vi.fn() })); render(); await flush(); expect(choice(render())).toBeUndefined();
  });
});

describe('CG-008 a market monitoring proposal from the chat', () => {
  const BONK = { network: 'solana' as const, mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' };
  const solana: WorkflowOwner = { namespace: 'solana', address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' };
  const alert: AutomationInput = { version: 1, kind: 'PRICE_TRIGGER', name: 'BONK price alert', timezone: 'UTC',
    condition: { type: 'PRICE_ABOVE', asset: 'TOKEN', token: BONK, threshold: '0.05', checkEveryMinutes: 15 },
    action: { kind: 'ROUTE', asset: 'TOKEN', token: BONK, side: 'BUY', network: 'solana', amount: '10', slippageBps: 50 },
    limits: { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null };
  const tokenCapabilities: CapabilityView = { ...capabilities, tokenPrices: { source: 'coingecko', maxAgeSeconds: 300, minCheckEveryMinutes: 5 },
    tokenRoute: { network: 'solana', networkLabel: 'Solana', executable: true, reason: null, fundsClass: 'REAL_FUNDS' } };
  const render = (input: AutomationInput) => host.render(() => CopilotAutomationProposal({ input, owner: solana, dismiss: vi.fn() }));
  it('shows the token by symbol and exact mint, says the price is a periodic reference read, and submits the unchanged input', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: tokenCapabilities } });
    f.route.mockReturnValue({ status: 'ready', expected: '650000', symbol: 'Bonk (DezX…B263)', retry: vi.fn() });
    render(alert); await flush();
    const tree = render(alert), text = textOf(tree);
    expect(text).toContain(`BONK · ${BONK.mint}`);
    expect(text).toContain('Solana');
    expect(text).toContain('CoinGecko reference price, read at each check (not real-time)');
    expect(button(tree).props.disabled).toBe(false);
    await button(tree).props.onClick?.(); await flush();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(solana, alert);
  });
  it('offers the swap of any token only with a live route now; without one it says so and still offers the alert', async () => {
    const ask = vi.fn(), retry = vi.fn(), show = (input: AutomationInput = alert, send: typeof ask | undefined = ask) =>
      host.render(() => CopilotAutomationProposal({ input, owner: solana, dismiss: vi.fn(), ask: send }));
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: tokenCapabilities } });
    // No route is asked for before this wallet's capabilities are known.
    show(); expect(f.route).toHaveBeenLastCalledWith(null);
    await flush(); show();
    expect(f.route).toHaveBeenLastCalledWith(alert.kind === 'PRICE_TRIGGER' ? alert.action : null);
    const note = (tree: ReactNode) => nodes(tree).find(node => node.type === TokenRouteNote)!.props as { route: unknown; onAlert?: () => void };
    for (const route of [{ status: 'idle' }, { status: 'checking' }, { status: 'unavailable', code: 'JUPITER_NO_ROUTE', text: 'No route.', temporary: false }]) {
      f.route.mockReturnValue({ ...route, retry });
      const tree = show(); expect(button(tree).props.disabled, route.status).toBe(true);
      await button(tree).props.onClick?.(); expect(note(tree).route).toMatchObject(route);
    }
    expect(f.create).not.toHaveBeenCalled();
    note(show()).onAlert?.(); expect(ask).toHaveBeenCalledExactlyOnceWith(`Notify me when ${BONK.mint} on Solana rises above $0.05`);
    f.route.mockReturnValue({ status: 'ready', expected: '1', symbol: 'BONK', retry }); expect(button(show()).props.disabled).toBe(false);
    // A sale the engine cannot store, or a route this deployment does not hand off, is refused before any quote; the alert stays one step away.
    const sale = { ...alert, action: { ...(alert as { action: object }).action, side: 'SELL' } } as AutomationInput;
    show(sale); await flush(); const refused = show(sale);
    expect(textOf(refused)).toContain('FloFi cannot prepare a sale of this token from an automation yet.'); expect(button(refused).props.disabled).toBe(true);
    expect(f.route).toHaveBeenLastCalledWith(null);
    nodes(refused).filter(node => node.type === 'button').find(node => textOf(node).includes('Create a price alert instead'))!.props.onClick?.(); expect(ask).toHaveBeenCalledTimes(2);
  });
  it('an alert never waits for a route', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: tokenCapabilities } });
    const notify: AutomationInput = { ...alert, action: null, limits: { ...alert.limits, maxAmountPerExecution: null } };
    render(notify); await flush(); expect(button(render(notify)).props.disabled).toBe(false); expect(f.route).toHaveBeenLastCalledWith(null);
  });
  it('styles both actions, locks during submission and restores the server identity after a lost response', async () => {
    const proposalId = 'chat-proposal-1', ruleId = 'persisted-rule', onCreated = vi.fn();
    const input: AutomationInput = { ...alert, action: null, limits: { ...alert.limits, maxAmountPerExecution: null },
      condition: { type: 'PERCENT_DROP', asset: 'TOKEN', token: BONK, percent: '10', reference: '0.00002', checkEveryMinutes: 15 } };
    const show = (createdRuleId?: string) => host.render(() => CopilotAutomationProposal({ input, owner: solana, proposalId, onCreated, createdRuleId, dismiss: vi.fn() }));
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: tokenCapabilities, rules: [] } });
    const creation = deferred<{ ok: true; value: { ruleId: string } }>();
    f.create.mockReturnValueOnce(creation.promise);
    expect(button(show()).props.disabled).toBe(true);
    await flush();
    const tree = show();
    expect(textOf(tree)).toContain('Price falls 10% from $0.00002');
    expect(textOf(tree)).toContain('Notify me only');
    expect(textOf(tree)).not.toMatch(/execution|signature|manifest|simulation/i);
    const buttons = nodes(tree).filter(node => node.type === 'button');
    expect(buttons.map(b => b.props)).toMatchObject([
      { className: 'chat-action', 'data-variant': 'primary' }, { className: 'chat-action', 'data-variant': 'secondary' },
    ]);
    button(tree).props.onClick?.(); button(tree).props.onClick?.();
    expect(f.create).toHaveBeenCalledExactlyOnceWith(solana, input, proposalId);
    const pending = show();
    expect(textOf(pending)).toContain('Creating automation…');
    expect(nodes(pending).filter(n => n.type === 'button').every(n => n.props.disabled)).toBe(true);
    host.unmount(); host = new HookHarness();
    creation.resolve({ ok: true, value: { ruleId } }); await flush();
    expect(onCreated).not.toHaveBeenCalled();
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: tokenCapabilities, rules: [{ proposalId, ruleId }] } });
    show(); await flush();
    expect(onCreated).toHaveBeenCalledWith(ruleId);
    expect(textOf(show())).toContain('Automation created');
    expect(textOf(show())).not.toMatch(/Create automation|execution|signature/i);
    host.unmount(); host = new HookHarness();
    expect(button(show(ruleId))).toBeUndefined();
    expect(f.overview).toHaveBeenCalledTimes(2);
  });
  it('cannot be created where the deployment reads no token prices, or where the Solana swap is not handed off', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { capabilities } });
    render(alert); await flush();
    expect(button(render(alert)).props.disabled).toBe(true);
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: { ...tokenCapabilities, tokenRoute: { ...tokenCapabilities.tokenRoute!, executable: false, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' } } } });
    host.unmount(); host = new HookHarness();
    render(alert); await flush();
    const tree = render(alert);
    expect(button(tree).props.disabled).toBe(true);
    // BUILD-FLOFI-UX-AUTOMATION-001 (intentional change): the server's own reason is said, not one sentence for every cause.
    expect(textOf(tree)).toContain('Real-funds automations are disabled on this deployment.');
    expect(f.create).not.toHaveBeenCalled();
  });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: a proposal with a condition of several parts', () => {
  const expression = { version: 1 as const, checkEveryMinutes: 30, root: { op: 'OR' as const, id: 'g', nodes: [{ op: 'IS' as const, id: 'a', metric: 'PRICE' as const, comparison: 'LT' as const, value: '3000', subject: { asset: 'ETH' as const } },
    { op: 'NOT' as const, id: 'n', node: { op: 'IS' as const, id: 'b', metric: 'IDLE_USD' as const, comparison: 'GT' as const, value: '500', subject: { wallet: 'OWNER' as const } } }] } };
  const proposal: AutomationInput = { version: 1, kind: 'PRICE_TRIGGER', name: 'Mine', timezone: 'Europe/Lisbon', expression, action: null, expiresAt: null,
    limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } };
  const able = { ...capabilities, conditionMetrics: ['PRICE', 'IDLE_USD'] } as CapabilityView, show = (input: AutomationInput = proposal) => host.render(() => CopilotAutomationProposal({ input, owner: wallet, dismiss: vi.fn() }));
  it('shows the full sentence and creates exactly that expression', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: able } }); show(); await flush(); const tree = show(), text = textOf(tree);
    expect(text).toContain('Condition trigger'); expect(text).toContain('If the ETH price is below $3,000 or not (the value in your wallet outside positions is above $500)'); expect(text).toContain('30 minutes · Europe/Lisbon'); expect(text).toContain('Notify me only');
    expect(text).not.toMatch(/undefined|Price falls|Price rises/); expect(nodes(tree).some(node => node.type === 'dt' && textOf(node) === 'Asset')).toBe(false);
    await button(tree).props.onClick?.(); await flush(); expect(f.create).toHaveBeenCalledExactlyOnceWith(wallet, proposal);
  });
  it('reads every value now through the preview, saves nothing with it, and says where each comes from', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: able } }); show(); await flush(); const tree = show(), previews = () => nodes(show()).filter(node => node.type === ConditionPreview);
    expect(previews()).toHaveLength(1); expect(previews()[0]!.props).toMatchObject({ owner: wallet, expression, timezone: 'Europe/Lisbon', input: { kind: 'PRICE_TRIGGER', expression, action: null } });
    expect(textOf(tree)).toContain('Read from'); expect(textOf(tree)).toContain('Chainlink'); expect(f.create).not.toHaveBeenCalled();
    // The preview reads a condition, never its trade; one that cannot be created here is not read, and one already created is not read again.
    const trade = { ...proposal, action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 50 } } as AutomationInput; show(trade); await flush();
    expect(nodes(show(trade)).find(node => node.type === ConditionPreview)!.props).toMatchObject({ input: { action: null } });
    show(); await flush(); await button(show()).props.onClick?.(); await flush(); expect(f.create).toHaveBeenCalledOnce(); expect(previews()).toHaveLength(0);
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue({ ok: true, value: { capabilities } }); show(); await flush(); expect(previews()).toHaveLength(0);
  });
  it('one price keeps the card it always had', async () => {
    const one = { ...proposal, expression: undefined, condition: { asset: 'ETH', type: 'PRICE_BELOW', threshold: '3000', checkEveryMinutes: 15 } } as unknown as AutomationInput; delete (one as { expression?: unknown }).expression;
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: able } }); show(one); await flush(); const tree = show(one);
    expect(nodes(tree).some(node => node.type === ConditionPreview)).toBe(false); expect(textOf(tree)).not.toContain('Read from'); expect(textOf(tree)).toContain('Price falls below $3000');
  });
  it('is never offered as automatic, and is not created where one of its values is not read', async () => {
    f.delegation.mockReturnValue({ overview: { availability: { enabled: true, executor: null }, authorizations: [] } }); f.overview.mockResolvedValue({ ok: true, value: { capabilities: able } });
    const trade = { ...proposal, action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 50 } } as AutomationInput; show(trade); await flush(); expect(textOf(show(trade))).not.toContain('Automatic within limits'); expect(button(show(trade)).props.disabled).toBe(false);
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue({ ok: true, value: { capabilities } }); show(); await flush(); expect(textOf(show())).toContain('FloFi cannot read one of these values here.'); expect(button(show()).props.disabled).toBe(true); expect(f.create).not.toHaveBeenCalled();
  });
  const cbbtc = (mint: string) => ({ network: 'base' as const, mint, decimals: 8, symbol: 'cbBTC' }), REAL = '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', COPY = '0xcb000000000000000000000000000000000033bf';
  const about = (mint: string, action: object | null = null) => ({ ...proposal, action, expression: { ...expression, root: { op: 'AND' as const, id: 'g', nodes: [{ op: 'IS' as const, id: 'a', metric: 'PRICE' as const, comparison: 'LT' as const, value: '90000', subject: { asset: 'TOKEN' as const, token: cbbtc(mint) } },
    { op: 'IS' as const, id: 'b', metric: 'PRICE' as const, comparison: 'LT' as const, value: '3000', subject: { asset: 'ETH' as const } }] } } }) as AutomationInput;
  const priced = { ...able, tokenPrices: { source: 'coingecko', maxAgeSeconds: 900, minCheckEveryMinutes: 5 } } as CapabilityView;
  it('shows the whole address of every token its sentence shortens: two with one symbol and the same ends are told apart before Create', async () => {
    f.overview.mockResolvedValue({ ok: true, value: { capabilities: priced } }); const shown: unknown[] = [];
    for (const mint of [REAL, COPY]) { host.unmount(); host = new HookHarness(); const input = about(mint); show(input); await flush(); const tree = show(input); expect(textOf(tree)).toContain('cbBTC (0xcb…33bf)'); expect(button(tree).props.disabled).toBe(false);
      shown.push(nodes(tree).filter(node => node.type === TokenIdentity).map(node => (node.props as { token?: { mint: string } }).token?.mint)); }
    expect(shown).toEqual([[REAL], [COPY]]);
  });
  it('without a route for its trade it never offers an alert that would drop the condition, and says where the whole one can be kept', async () => {
    const trade = about(REAL, { kind: 'ROUTE', asset: 'TOKEN', token: cbbtc(REAL), side: 'BUY', network: 'base', amount: '10', slippageBps: 50 }), ask = vi.fn(), draw = (input: AutomationInput) => host.render(() => CopilotAutomationProposal({ input, owner: wallet, dismiss: vi.fn(), ask }));
    f.route.mockReturnValue({ status: 'unavailable', text: 'No route.', temporary: false, retry: vi.fn() }); f.overview.mockResolvedValue({ ok: true, value: { capabilities: priced } }); draw(trade); await flush(); const tree = draw(trade);
    const offered = () => [...nodes(draw(trade)).filter(node => node.type === TokenRouteNote).map(node => (node.props as { onAlert?: unknown }).onAlert), ...nodes(draw(trade)).filter(node => node.type === 'button' && textOf(node) === 'Create a price alert instead')].filter(Boolean);
    expect(offered()).toEqual([]); expect(textOf(tree)).toContain('You can still create it on the Automations page as an alert only.'); expect(button(tree).props.disabled).toBe(true);
    // The token of the trade is already named whole as its asset: it is not said twice.
    expect(textOf(tree)).toContain(REAL); expect(nodes(tree).filter(node => node.type === TokenIdentity)).toHaveLength(0);
    // Not said where the condition itself is not read here: watching it alone would be refused too.
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue({ ok: true, value: { capabilities: { ...priced, conditionMetrics: ['APY'] } } }); draw(trade); await flush(); expect(textOf(draw(trade))).toContain('FloFi cannot read one of these values here.'); expect(textOf(draw(trade))).not.toContain('as an alert only');
    // Refused by the deployment instead of by the route: the same.
    host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue({ ok: true, value: { capabilities: { ...priced, routes: priced.routes.map(route => ({ ...route, executable: false, reason: 'REAL_FUNDS_DISABLED' })) } } }); draw(trade); await flush(); expect(offered()).toEqual([]); expect(textOf(draw(trade))).toContain('as an alert only'); expect(ask).not.toHaveBeenCalled();
  });
});
describe('BUILD-FLOFI-AI-ORCHESTRATION-001: several proposals of one request', () => {
  const sol = { ...input, name: 'SOL', action: { kind: 'ROUTE', asset: 'SOL', side: 'BUY', network: 'solana', amount: '10', slippageBps: 50 } } as AutomationInput, solana: WorkflowOwner = { namespace: 'solana', address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
  it('each card has its own id, its own wallet and its own results', () => {
    const calls: unknown[] = [], tree = host.render(() => CopilotAutomationProposals({ cards: [{ proposalId: 'p1', input, notes: ['Check these numbers: 10 USDC.'] }, { proposalId: 'p2', input: sol, ruleId: 'aut_2' }], walletFor: kind => ({ owner: kind === 'solana' ? solana : wallet }), dismiss: id => calls.push(['dismiss', id]), onCreated: (id, ruleId) => calls.push(['created', id, ruleId]), onReport: (id, report) => calls.push([id, report.text]) }));
    const cards = nodes(tree).filter(node => (node.type as unknown) === CopilotAutomationProposal).map(node => node.props as unknown as Parameters<typeof CopilotAutomationProposal>[0]); expect(cards.map(card => [card.proposalId, card.owner?.namespace, card.walletKind, card.createdRuleId])).toEqual([['p1', 'eip155', 'eip155', undefined], ['p2', 'solana', 'solana', 'aut_2']]);
    cards[0]!.dismiss(); cards[1]!.onCreated!('aut_9'); cards[0]!.onReport!({ text: 'x', recall: 'y' }); expect(calls).toEqual([['dismiss', 'p1'], ['created', 'p2', 'aut_9'], ['p1', 'x']]);
  });
  it('shows what to look at, and says what its button did or why it did not', async () => {
    const reports: AutomationReport[] = [], render = () => host.render(() => CopilotAutomationProposal({ input, owner: wallet, dismiss: vi.fn(), proposalId: 'p1', notes: ['Check these numbers: 10 USDC.'], onReport: report => reports.push(report) })); f.overview.mockResolvedValue({ ok: true, value: { capabilities, rules: [] } });
    render(); await flush(); expect(textOf(render())).toContain('Check these numbers: 10 USDC.'); f.create.mockResolvedValueOnce({ ok: false, code: 'AUTOMATION_RULE_LIMIT' }); await button(render()).props.onClick?.(); await flush();
    expect(reports).toEqual([{ text: null, recall: 'Flofi could not save that. Nothing changed, and the user was told why.' }]); expect(textOf(render())).toContain('The automation was not created. You have reached the maximum number of automations.');
    await button(render()).props.onClick?.(); await flush(); expect(reports[1]).toEqual({ text: 'Automation created: Weekly ETH.', recall: 'Flofi created the automation after the user pressed the button.' }); expect(reports[1]!.recall).not.toContain('Weekly');
  });
  it('an end said in the chat is shown on the clock of the automation', () => { const until = (expiresAt: string) => textOf(host.render(() => CopilotAutomationProposal({ input: { ...input, expiresAt } as AutomationInput, owner: null, dismiss: vi.fn() }))), zone = (input as { schedule: { timezone: string } }).schedule.timezone; expect(until('2027-06-30T22:59:59Z')).toContain(`Expires on${new Intl.DateTimeFormat('en-GB', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date('2027-06-30T22:59:59Z'))} (${zone})`); });
  it('a token with no route becomes the same alert, with no words to read again', async () => {
    const token = { network: 'solana' as const, mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' }, onAlert = vi.fn(), ask = vi.fn();
    const trade = { version: 1, kind: 'PRICE_TRIGGER', name: 'BONK', timezone: 'UTC', expression: { version: 1, checkEveryMinutes: 15, root: { op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'LTE', value: '0.00001', subject: { asset: 'TOKEN', token } } }, action: { kind: 'ROUTE', asset: 'TOKEN', token, side: 'BUY', network: 'solana', amount: '10', slippageBps: 50 }, limits: { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null } as AutomationInput;
    const render = () => host.render(() => CopilotAutomationProposal({ input: trade, owner: solana, dismiss: vi.fn(), ask, onAlert })); f.overview.mockResolvedValue({ ok: true, value: { capabilities: { ...capabilities, conditionMetrics: ['PRICE'], tokenPrices: { source: 'coingecko', maxAgeSeconds: 60, minCheckEveryMinutes: 5 }, tokenRoute: { network: 'solana', networkLabel: 'Solana', executable: true, reason: null, fundsClass: 'REAL_FUNDS' } } } }); render(); await flush();
    const note = nodes(render()).find(node => node.type === TokenRouteNote as unknown)!.props as unknown as { onAlert(): void }; note.onAlert(); expect(onAlert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: null, name: 'Alert: BONK', expression: (trade as { expression: unknown }).expression })); expect(ask).not.toHaveBeenCalled();
  });
});

describe('BUILD-FLOFI-AI-ORCHESTRATION-001: one of several proposals of a conversation', () => {
  const UNCONFIRMED = 'The answer did not arrive, so it is not certain that this was done. Try again: it will not be done twice.', named = (tree: ReactNode, label: string) => nodes(tree).find(node => node.type === 'button' && textOf(node) === label)!;
  const chat = () => { const reports: AutomationReport[] = [], dismiss = vi.fn(), onCreated = vi.fn(); return { reports, dismiss, onCreated, show: () => host.render(() => CopilotAutomationProposal({ input, owner: wallet, dismiss, onCreated, proposalId: 'proposal-1', onReport: report => reports.push(report) })) as Element }; };
  beforeEach(() => { f.overview.mockResolvedValue({ ok: true, value: { capabilities, rules: [] } }); });
  it('is told apart by its name, and so is its button', async () => {
    const { show } = chat(); show(); await flush(); const tree = show(), region = tree.props as unknown as Record<string, unknown>; expect(region['aria-label']).toBe('Automation proposal: Weekly ETH'); expect(region.id).toBeTruthy(); expect((button(tree).props as unknown as Record<string, unknown>)['aria-describedby']).toBe(region.id);
  });
  it('a refusal is said once, on the card and in words; the transcript keeps its line alone', async () => {
    const { reports, show } = chat(); show(); await flush(); f.create.mockResolvedValueOnce({ ok: false, code: 'AUTOMATION_RULE_LIMIT' }); await button(show()).props.onClick?.(); await flush();
    expect(textOf(show())).toContain(ERROR_TEXT.AUTOMATION_RULE_LIMIT); expect(textOf(show())).not.toContain('AUTOMATION_RULE_LIMIT'); expect(reports).toEqual([{ text: null, recall: 'Flofi could not save that. Nothing changed, and the user was told why.' }]);
  });
  it('whose Create answer was lost says that it may be saved, and is looked for before it is dismissed', async () => {
    const lost = async () => { host.unmount(); host = new HookHarness(); f.overview.mockResolvedValue({ ok: true, value: { capabilities, rules: [] } }); f.create.mockRejectedValueOnce(new Error('network')); const card = chat(); card.show(); await flush(); await button(card.show()).props.onClick?.(); await flush(); return card; }, drop = async (card: ReturnType<typeof chat>) => { await named(card.show(), 'Dismiss proposal').props.onClick?.(); await flush(); };
    const saved = await lost(); expect(textOf(saved.show())).toContain(UNCONFIRMED); expect(saved.reports).toEqual([{ text: null, recall: 'Flofi got no answer, so it does not know whether that was saved.' }]);
    f.overview.mockResolvedValue({ ok: true, value: { capabilities, rules: [{ ruleId: 'rule-1', proposalId: 'proposal-1', timezone: 'Europe/Lisbon' }] } }); await drop(saved); expect(saved.dismiss).not.toHaveBeenCalled(); expect(saved.onCreated).toHaveBeenCalledExactlyOnceWith('rule-1'); expect(textOf(saved.show())).toContain('Automation created');
    const unread = await lost(); f.overview.mockRejectedValue(new Error('network')); await drop(unread); expect(unread.dismiss).not.toHaveBeenCalled(); expect(textOf(unread.show())).toContain('That automation may already be saved: the answer did not arrive. Try again in a moment.');
    const none = await lost(); await drop(none); expect(none.dismiss).toHaveBeenCalledOnce(); expect(none.onCreated).not.toHaveBeenCalled();
  });
  it('one that was never sent is dismissed at once', async () => { const { dismiss, show } = chat(); show(); await flush(); f.overview.mockClear(); await named(show(), 'Dismiss proposal').props.onClick?.(); expect(dismiss).toHaveBeenCalledOnce(); expect(f.overview).not.toHaveBeenCalled(); });
});

// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTOMATION-CANVAS-001: the Automation card's rules — what it can prepare (from the engine's own routes), the input it submits
// (the engine's own, valid by the engine's validator) and its one primary action (always an automation lifecycle operation).
import { describe, expect, it } from 'vitest';
import type { AssetRouteAction } from '../automations/assets';
import { validateAutomationInput } from '../automations/definition';
import type { CapabilityView, OccurrenceView, RuleView } from '../automations/views';
import { CARD_ISSUE, CARD_TIME_ZONES, cardZone, automationCardInput, automationLinkIssue, canvasUnsupported, cardOfRule, cardSchedulePatch, checkAutomationCard, newAutomationCard, projectAutomationCardAction,
  routeIsRuleAction, validAutomationCard, type AutomationCard, type CardRoutes } from './canvas-automation';
import type { Workflow } from './initial-workflow';

const NOW = Date.UTC(2026, 0, 5, 12);
const node = (nodeId: string, dependencies: string[] = []) => ({ nodeId, dependencies, actionType: 'asset.swap.exact-input' });
const flow = (nodes: ReturnType<typeof node>[], resourceEdges: { fromNodeId: string; toNodeId: string }[] = []) => ({ workflowId: 'w1', revision: 1, nodes, resourceEdges }) as unknown as Workflow;
const route: AssetRouteAction = { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 100 } as AssetRouteAction;
const capabilities: CapabilityView = { priceSource: 'chainlink', priceEvidence: 'PUBLIC_READ_ONLY', observable: ['ETH', 'BTC', 'SOL'], unavailable: [],
  routes: [{ asset: 'ETH', network: 'base', networkLabel: 'Base', base: 'ETH', quote: 'USDC', executable: true, reason: null, fundsClass: 'REAL_FUNDS' }] };
const card = (patch: Partial<AutomationCard> = {}): AutomationCard => ({ ...newAutomationCard('abcdef0123456789', 'UTC'), name: 'Weekly ETH', ...patch });
const routes = (entries: [string, AssetRouteAction | null][]): CardRoutes => new Map(entries);
const rule = (patch: Partial<RuleView> = {}): RuleView => ({ ruleId: 'rule-1', name: 'Weekly ETH', kind: 'SCHEDULED_DCA', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, version: 3, timezone: 'UTC',
  schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' }, condition: null, watch: null,
  limits: { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null },
  action: { network: 'base', side: 'BUY', amount: '10', inputAsset: 'USDC', outputAsset: 'ETH', slippageBps: 100 } as unknown as RuleView['action'], source: null,
  nextEvaluationAt: '2026-01-12T09:00:00.000Z', lastEvaluationAt: null, lastOutcome: null, lastObservation: null, armed: null, attention: null, expiresAt: null, createdAt: '2026-01-01T00:00:00.000Z', pending: 0, ...patch });
const facts = (patch: Partial<Parameters<typeof projectAutomationCardAction>[1]> = {}) => ({ sessionRequired: false, wrongWallet: false, busy: false, loading: false, rule: null, missing: false, pending: [], check: null, paused: false, ...patch });

describe('Automation card: what it can be linked to (derived from the engine)', () => {
  const workflow = flow([node('swap'), node('lend'), node('first'), node('second', ['first'])]);
  const known = routes([['swap', route], ['lend', null], ['first', route], ['second', route]]);
  it('links a standalone step the engine reproduces as a route', () => expect(automationLinkIssue(card(), workflow, 'swap', known)).toBeNull());
  it('refuses a step the engine has no route for (lending, liquidity, transfers, payments, other bridges)', () =>
    expect(automationLinkIssue(card(), workflow, 'lend', known)).toBe(CARD_ISSUE.OPERATION_UNSUPPORTED));
  it('refuses a step linked to other steps: an automation prepares exactly one operation', () => {
    expect(automationLinkIssue(card(), workflow, 'first', known)).toBe(CARD_ISSUE.OPERATION_LINKED);
    expect(automationLinkIssue(card(), workflow, 'second', known)).toBe(CARD_ISSUE.OPERATION_LINKED);
    expect(automationLinkIssue(card(), flow([node('a'), node('b')], [{ fromNodeId: 'a', toNodeId: 'b' }]), 'a', routes([['a', route]]))).toBe(CARD_ISSUE.OPERATION_LINKED);
  });
  it('refuses a step that is not on the Canvas, and never guesses while the engine has not answered', () => {
    expect(automationLinkIssue(card(), workflow, 'gone', known)).toBe(CARD_ISSUE.OPERATION_MISSING);
    expect(automationLinkIssue(card(), workflow, 'swap', null)).toBe(CARD_ISSUE.ROUTES_LOADING);
    // The engine's own refusal is said, never left as "checking": a test-network step is not prefilled onto a mainnet route.
    expect(automationLinkIssue(card(), workflow, 'swap', null, 'TEST_NETWORK_NOT_AVAILABLE')).toBe(CARD_ISSUE.TEST_NETWORK);
    expect(automationLinkIssue(card(), workflow, 'swap', null, 'WALLET_SESSION_REQUIRED')).toBe(CARD_ISSUE.SESSION_REQUIRED);
    expect(automationLinkIssue(card(), workflow, 'swap', null, 'AUTOMATIONS_UNAVAILABLE')).toBe(CARD_ISSUE.ROUTES_UNAVAILABLE);
  });
  it('gives a daily watch no operation and never relinks an automation that already exists', () => {
    expect(automationLinkIssue(card({ kind: 'DAILY_WATCH' }), workflow, 'swap', known)).toBe(CARD_ISSUE.WATCH_NO_OPERATION);
    expect(automationLinkIssue(card({ ruleId: 'rule-1', owner: 'eip155:' + 'a'.repeat(40) }), workflow, 'swap', known)).toBe(CARD_ISSUE.BOUND);
  });
});

describe('Automation card: the input it submits is the engine’s own', () => {
  const workflow = flow([node('swap')]), known = routes([['swap', route]]);
  it('a recurring purchase carries the connected route exactly, with the Automations page’s defaults and no amount cap of its own', () => {
    const checked = checkAutomationCard(card({ target: 'swap' }), workflow, known, capabilities, NOW);
    expect(checked).toMatchObject({ ok: true, input: { kind: 'SCHEDULED_DCA', name: 'Weekly ETH', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'UTC' },
      action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '10', slippageBps: 100 },
      limits: { maxAmountPerExecution: '10', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null } });
    if (!checked.ok) throw Error(checked.issue);
    expect(validateAutomationInput(checked.input, NOW).ok).toBe(true);
    expect(checked.input).not.toHaveProperty('executionMode');
    const large = { ...route, amount: '2500000' } as AssetRouteAction;
    expect(checkAutomationCard(card({ target: 'swap' }), workflow, routes([['swap', large]]), capabilities, NOW)).toMatchObject({ ok: true, input: { action: { amount: '2500000' } } });
  });
  it('a recurring purchase needs its operation; a price trigger may only notify; a daily watch has assets and no operation', () => {
    expect(checkAutomationCard(card(), workflow, known, capabilities, NOW)).toEqual({ ok: false, issue: CARD_ISSUE.OPERATION_REQUIRED });
    const trigger = checkAutomationCard(card({ kind: 'PRICE_TRIGGER', threshold: '3000' }), workflow, known, capabilities, NOW);
    expect(trigger).toMatchObject({ ok: true, route: null, input: { kind: 'PRICE_TRIGGER', timezone: 'UTC', action: null, condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 } } });
    const watch = checkAutomationCard(card({ kind: 'DAILY_WATCH', frequency: 'DAILY', watch: ['ETH', 'BTC'], target: 'swap' }), workflow, known, capabilities, NOW);
    expect(watch).toMatchObject({ ok: true, route: null, input: { kind: 'DAILY_WATCH', watch: { assets: ['ETH', 'BTC'] }, schedule: { frequency: 'DAILY', weekday: null } } });
    expect(watch.ok && 'action' in watch.input).toBe(false);
    expect(checkAutomationCard(card({ kind: 'DAILY_WATCH', watch: [] }), workflow, known, capabilities, NOW)).toEqual({ ok: false, issue: CARD_ISSUE.WATCH_REQUIRED });
  });
  it('refuses what the engine refuses: no name, a trigger on another asset’s price, an invalid price, an unsupported operation, a route this deployment does not offer', () => {
    expect(checkAutomationCard(card({ name: '  ', target: 'swap' }), workflow, known, capabilities, NOW)).toEqual({ ok: false, issue: CARD_ISSUE.NAME_REQUIRED });
    expect(checkAutomationCard(card({ kind: 'PRICE_TRIGGER', asset: 'BTC', threshold: '90000', target: 'swap' }), workflow, known, capabilities, NOW).ok).toBe(false);
    expect(checkAutomationCard(card({ kind: 'PRICE_TRIGGER', threshold: '-1' }), workflow, known, capabilities, NOW).ok).toBe(false);
    expect(checkAutomationCard(card({ target: 'swap' }), workflow, routes([['swap', null]]), capabilities, NOW)).toEqual({ ok: false, issue: CARD_ISSUE.OPERATION_UNSUPPORTED });
    expect(checkAutomationCard(card({ target: 'swap' }), workflow, known, { ...capabilities, routes: [] }, NOW).ok).toBe(false);
    expect(checkAutomationCard(card({ target: 'swap' }), workflow, known, null, NOW).ok).toBe(false);
  });
  it('builds the same input for the same card (a repeated submission carries the same digest)', () =>
    expect(automationCardInput(card({ target: 'swap' }), route)).toEqual(automationCardInput(card({ target: 'swap' }), route)));
});

describe('Automation card: an existing automation is shown as it is', () => {
  const owner = 'eip155:' + 'a'.repeat(40);
  it('mirrors a rule made anywhere (chat, Telegram, Automations) and names it, creating nothing', () => {
    const opened = cardOfRule(rule({ schedule: { frequency: 'DAILY', weekday: null, time: '18:30' }, timezone: 'America/Sao_Paulo' }), owner, 'abcdef0123456789', { x: 1, y: 2 });
    expect(opened).toMatchObject({ ruleId: 'rule-1', owner, kind: 'SCHEDULED_DCA', name: 'Weekly ETH', frequency: 'DAILY', time: '18:30', timezone: 'America/Sao_Paulo', target: null, position: { x: 1, y: 2 } });
    expect(validAutomationCard(JSON.parse(JSON.stringify(opened)))).toEqual(opened);
    const trigger = cardOfRule(rule({ kind: 'PRICE_TRIGGER', schedule: null, condition: { type: 'PERCENT_DROP', asset: 'SOL', threshold: null, reference: '200', percent: '5', effectiveThreshold: '190', checkEveryMinutes: 30 } }), owner, 'abcdef0123456789');
    expect(trigger).toMatchObject({ kind: 'PRICE_TRIGGER', asset: 'SOL', condition: 'PERCENT_DROP', reference: '200', percent: '5', every: '30' });
  });
  it('says what the Canvas cannot hold, without changing the rule', () => {
    expect(canvasUnsupported(rule())).toBeNull();
    expect(canvasUnsupported(rule({ executionMode: 'DELEGATED_WITH_LIMITS' }))).toMatch(/Automatic within limits/);
    expect(canvasUnsupported(rule({ source: { workflowId: 'w', version: 2 } }))).toMatch(/saved workflow/);
    expect(canvasUnsupported(rule({ kind: 'DAILY_WATCH', action: null as unknown as RuleView['action'], watch: { assets: [], tokens: [{ mint: 'm', symbol: 'X' }] as never } }))).toMatch(/token by address/);
  });
  it('asks only for the schedule change the engine supports, and for none on a rule it cannot change', () => {
    const shown = cardOfRule(rule(), owner, 'abcdef0123456789');
    expect(cardSchedulePatch(shown, rule())).toBeNull();
    expect(cardSchedulePatch({ ...shown, time: '10:15' }, rule())).toEqual({ frequency: 'WEEKLY', weekday: 1, time: '10:15' });
    expect(cardSchedulePatch({ ...shown, frequency: 'DAILY' }, rule())).toEqual({ frequency: 'DAILY', weekday: null, time: '09:00' });
    for (const fixed of [rule({ state: 'ARCHIVED' }), rule({ state: 'EXPIRED' }), rule({ attention: 'STRATEGY_STALE' }), rule({ executionMode: 'DELEGATED_WITH_LIMITS' }), rule({ kind: 'PRICE_TRIGGER', schedule: null })])
      expect(cardSchedulePatch({ ...shown, time: '10:15' }, fixed)).toBeNull();
  });
  it('draws the link to a Canvas step only when that step is exactly the rule’s action', () => {
    expect(routeIsRuleAction(route, rule().action)).toBe(true);
    expect(routeIsRuleAction({ ...route, amount: '11' } as AssetRouteAction, rule().action)).toBe(false);
    expect(routeIsRuleAction({ ...route, side: 'SELL' } as AssetRouteAction, rule().action)).toBe(false);
    expect(routeIsRuleAction(null, rule().action)).toBe(false);
  });
  it('drops an unreadable stored card whole', () => {
    const good = card();
    expect(validAutomationCard(good)).toEqual(good);
    for (const bad of [null, [], { ...good, version: 2 }, { ...good, kind: 'DELEGATED' }, { ...good, time: '25:00' }, { ...good, watch: ['ETH', 'ETH'] }, { ...good, ruleId: 'rule-1' }, { ...good, owner }, { ...good, key: 'x' }, { ...good, position: { x: 'a', y: 1 } }])
      expect(validAutomationCard(bad)).toBeNull();
  });
});

describe('Automation card: the primary action is always an automation lifecycle operation', () => {
  const owner = 'eip155:' + 'a'.repeat(40), bound = cardOfRule(rule(), owner, 'abcdef0123456789');
  const proposal = { occurrenceId: 'occ-1', ruleId: 'rule-1' } as unknown as OccurrenceView;
  it('a draft creates; it is disabled, with the reason, until the engine would accept it', () => {
    expect(projectAutomationCardAction(card(), facts({ check: { ok: false, issue: CARD_ISSUE.OPERATION_REQUIRED } }))).toEqual({ kind: 'create', label: 'Create automation', disabled: true, note: CARD_ISSUE.OPERATION_REQUIRED });
    expect(projectAutomationCardAction(card(), facts({ check: { ok: true, input: automationCardInput(card(), route), route } }))).toEqual({ kind: 'create', label: 'Create automation', disabled: false, note: null });
    expect(projectAutomationCardAction(card(), facts({ busy: true, check: { ok: true, input: automationCardInput(card(), route), route } }))).toMatchObject({ kind: 'create', disabled: true, label: 'Creating automation…' });
  });
  it('an existing automation saves its schedule, opens a pending proposal’s review, or states the server’s status', () => {
    expect(projectAutomationCardAction({ ...bound, time: '11:00' }, facts({ rule: rule(), pending: [proposal] }))).toMatchObject({ kind: 'save', label: 'Save changes', disabled: false });
    expect(projectAutomationCardAction(bound, facts({ rule: rule(), pending: [proposal] }))).toMatchObject({ kind: 'review', label: 'Review proposal', disabled: false });
    expect(projectAutomationCardAction(bound, facts({ rule: rule() }))).toMatchObject({ kind: 'status', label: 'Automation active', disabled: true });
    expect(projectAutomationCardAction(bound, facts({ rule: rule({ state: 'PAUSED' }) }))).toMatchObject({ kind: 'status', label: 'Automation paused' });
    expect(projectAutomationCardAction(bound, facts({ rule: rule({ state: 'ARCHIVED' }) }))).toMatchObject({ kind: 'status', label: 'Automation cancelled' });
  });
  it('never claims a state it has not read, and acts for the owning wallet only', () => {
    expect(projectAutomationCardAction(bound, facts({ loading: true }))).toMatchObject({ kind: 'status', label: 'Loading automations…', disabled: true });
    expect(projectAutomationCardAction(bound, facts())).toMatchObject({ kind: 'status', label: 'Automations are unavailable right now.' });
    expect(projectAutomationCardAction(bound, facts({ missing: true }))).toMatchObject({ kind: 'status', label: 'This automation is no longer available.' });
    expect(projectAutomationCardAction(bound, facts({ wrongWallet: true, rule: rule(), pending: [proposal] }))).toMatchObject({ kind: 'status', disabled: true, label: 'Connect the wallet that owns this automation.' });
    expect(projectAutomationCardAction(bound, facts({ sessionRequired: true }))).toMatchObject({ kind: 'verify' });
    expect(projectAutomationCardAction(card(), facts({ paused: true, check: { ok: true, input: automationCardInput(card(), route), route } }))).toMatchObject({ kind: 'status', disabled: true });
  });
  it('is never Simulate, Authorize, Sign or Execute, in any state', () => {
    const states = [facts(), facts({ rule: rule() }), facts({ rule: rule(), pending: [proposal] }), facts({ sessionRequired: true }), facts({ paused: true }), facts({ busy: true, rule: rule() })];
    for (const shown of [card(), bound, { ...bound, time: '11:00' }]) for (const state of states) {
      const action = projectAutomationCardAction(shown, state);
      expect(['create', 'save', 'review', 'verify', 'status']).toContain(action.kind);
      expect(action.label).not.toMatch(/simulat|execute|sign\b|authoriz|send/i);
    }
  });
});

describe('BUILD-FLOFI-UX-POLISH-001 (P07): the card\'s time zones', () => {
  it('offers Brazil and Lisbon, and a new card starts in the nearer one', () => {
    expect(CARD_TIME_ZONES.map(zone => zone.value)).toEqual(['America/Sao_Paulo', 'Europe/Lisbon']);
    expect(cardZone('America/Sao_Paulo')).toBe('America/Sao_Paulo');
    expect(cardZone('Europe/Lisbon')).toBe('Europe/Lisbon');
    expect(cardZone('Europe/Berlin')).toBe('Europe/Lisbon');
    expect(cardZone('Atlantic/Azores')).toBe('Europe/Lisbon');
    expect(cardZone('America/New_York')).toBe('America/Sao_Paulo');
    expect(cardZone('UTC')).toBe('America/Sao_Paulo');
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTOMATION-CANVAS-001: the Automation card's rules — what it can prepare (from the engine's own routes), the input it submits
// (the engine's own, valid by the engine's validator) and its one primary action (always an automation lifecycle operation).
import { describe, expect, it } from 'vitest';
import { routeStrategy, type AssetRouteAction, type RouteAction } from '../automations/assets';
import { nodeSemantics } from '../automations/binding';
import { validateAutomationInput } from '../automations/definition';
import type { CapabilityView, OccurrenceView, RuleView } from '../automations/views';
import { purchaseSwapEdit, CARD_ISSUE, CONDITION_IN_AUTOMATIONS, CARD_TIME_ZONES, cardZone, automationCardInput, automationLinkIssue, canvasUnsupported, cardCondition, cardOfRule, cardSchedulePatch, checkAutomationCard, newAutomationCard, projectAutomationCardAction,
  routeIsRuleAction, validAutomationCard, type AutomationCard, type CardRoutes } from './canvas-automation';
import { composeWorkflowBound } from '../engine/strategy-engine';
import { routeOfToken, TOKEN_SALE_UNAVAILABLE, type AutomationToken } from './automation-token';
import type { Workflow } from './initial-workflow';

const BONK: AutomationToken = { network: 'solana', mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'Bonk' };
const CBBTC: AutomationToken = { network: 'base', mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' };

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
    // BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P06): a condition with several parts is held whole and edited with the editor of Automations. One this page cannot read is shown, never held as one price condition.
    const expression = { version: 1 as const, checkEveryMinutes: 15, root: { op: 'NOT' as const, id: 'n', node: { op: 'IS' as const, id: 'c', metric: 'PRICE' as const, comparison: 'LT' as const, value: '3000', subject: { asset: 'ETH' as const } } } };
    for (const saved of [expression, null]) {
      const kept = rule({ kind: 'PRICE_TRIGGER', schedule: null, condition: null, action: null, telegramEnabled: true, expression: saved }), bound = cardOfRule(kept, owner, 'abcdef0123456789');
      expect(canvasUnsupported(kept)).toBe(saved ? null : CONDITION_IN_AUTOMATIONS); expect(cardCondition(kept) !== null).toBe(saved !== null); expect(bound).toMatchObject({ ruleId: 'rule-1', threshold: '', reference: '', percent: '' });
      // Nothing of the card can reach the rule: no schedule change, and a card that names a rule is never an input (even with fields somebody filled in).
      expect(cardSchedulePatch({ ...bound, time: '10:15' }, kept)).toBeNull(); expect(cardSchedulePatch({ ...bound, time: '10:15' }, { ...kept, schedule: { frequency: 'DAILY', weekday: null, time: '09:00' } })).toBeNull();
      expect(checkAutomationCard({ ...bound, threshold: '1' }, flow([node('swap')]), routes([['swap', route]]), capabilities, NOW)).toEqual({ ok: false, issue: CARD_ISSUE.BOUND });
    }
    // A token by its network and address is a subject of the card like any other: only its own fields decide what it shows.
    expect(canvasUnsupported(rule({ kind: 'DAILY_WATCH', action: null as unknown as RuleView['action'], watch: { assets: [], tokens: [BONK] } }))).toBeNull();
  });
  it('a condition written for a trigger stops nothing of another type, and what is not chosen yet is named', () => {
    const base = { ...cardOfRule(rule(), owner, 'abcdef0123456789'), ruleId: null, owner: null, name: 'Watch', kind: 'DAILY_WATCH' as const, watch: ['ETH' as const], expression: { op: 'IS', id: 'c1', metric: 'PRICE', comparison: 'LT', value: '', subject: null } as never }, check = (patch: object) => checkAutomationCard({ ...base, ...patch }, flow([node('swap')]), routes([['swap', route]]), capabilities, NOW);
    expect(check({})).toMatchObject({ ok: true }); expect(check({ kind: 'PRICE_TRIGGER' }).ok).toBe(false); expect(check({ frequency: 'CUSTOM' })).toEqual({ ok: false, issue: 'Choose at least one day.' }); expect(check({ frequency: 'BIWEEKLY' })).toEqual({ ok: false, issue: 'Choose the first date.' });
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

describe('Automation card: any token by its network and address', () => {
  const workflow = flow([node('swap')]), owner = 'eip155:' + 'a'.repeat(40);
  const unobserved: CapabilityView = { ...capabilities, tokenRoute: { network: 'solana', networkLabel: 'Solana', executable: true, reason: null, fundsClass: 'REAL_FUNDS' } };
  const caps: CapabilityView = { ...unobserved, tokenPrices: { source: 'coingecko', maxAgeSeconds: 900, minCheckEveryMinutes: 5 } };
  const buyOf = (token: AutomationToken, patch: object = {}): RouteAction => ({ asset: 'TOKEN', token, side: 'BUY', network: token.network, amount: '10', slippageBps: 50, ...patch });
  const checked = (patch: Partial<AutomationCard>, step: RouteAction | null = null, c = caps) => checkAutomationCard(card(patch), workflow, new Map([['swap', step]]), c, NOW);
  it.each([['Base', CBBTC], ['Solana', BONK]])('a recurring purchase of a %s token carries its exact network and address', (_network, token) => {
    const result = checked({ target: 'swap' }, buyOf(token));
    expect(result).toMatchObject({ ok: true, input: { kind: 'SCHEDULED_DCA', action: { kind: 'ROUTE', asset: 'TOKEN', token, side: 'BUY', network: token.network, amount: '10', slippageBps: 50 } } });
    if (result.ok) expect(validateAutomationInput(result.input, NOW).ok).toBe(true);
  });
  it('a trigger on a token prepares that token or nothing; another token, or the listed asset beside it, is refused', () => {
    const trigger = { kind: 'PRICE_TRIGGER' as const, threshold: '0.00001' };
    expect(checked({ ...trigger, token: BONK })).toMatchObject({ ok: true, input: { action: null, condition: { asset: 'TOKEN', token: BONK, threshold: '0.00001' } } });
    expect(checked({ ...trigger, token: BONK, target: 'swap' }, buyOf(BONK))).toMatchObject({ ok: true, input: { action: { asset: 'TOKEN', token: BONK } } });
    for (const [token, step] of [[BONK, buyOf(CBBTC)], [{ ...CBBTC, network: 'ethereum' as const }, buyOf(CBBTC)], [undefined, buyOf(BONK)], [BONK, route]] as const)
      expect(checked({ ...trigger, token, target: 'swap' }, step).ok).toBe(false);
    expect(checked({ ...trigger, token: null })).toEqual({ ok: false, issue: CARD_ISSUE.TOKEN_REQUIRED });
  });
  it('an exact token that is also a listed asset is prepared by that listed step, as that token; another network or token is refused', () => {
    const weth = { network: 'base' as const, mint: '0x4200000000000000000000000000000000000006', decimals: 18, symbol: 'WETH' };
    const sol = { network: 'solana' as const, mint: 'So11111111111111111111111111111111111111112', decimals: 9, symbol: 'SOL' };
    const listed = (asset: 'WETH' | 'SOL', network: 'base' | 'solana', side: 'BUY' | 'SELL' = 'BUY') => ({ asset, side, network, amount: '10', slippageBps: 50 }) as RouteAction;
    for (const [token, step] of [[weth, listed('WETH', 'base')], [sol, listed('SOL', 'solana')], [weth, listed('WETH', 'base', 'SELL')]] as const) {
      const result = checked({ kind: 'PRICE_TRIGGER', threshold: '1', token, target: 'swap' }, step);
      expect(result, token.symbol).toMatchObject({ ok: true, input: { condition: { asset: 'TOKEN', token }, action: { asset: 'TOKEN', token, side: step.side, network: token.network, amount: '10' } } });
      if (result.ok) expect(validateAutomationInput(result.input, NOW).ok).toBe(true);
      // The very same Canvas step: the engine composes one identical node from the listed asset and from the token's address.
      const own = routeOfToken(step, token)!, node = (action: RouteAction) => { const strategy = routeStrategy(action); const composed = strategy.ok ? composeWorkflowBound(strategy.strategy, undefined) : null;
        return composed?.ok ? nodeSemantics(composed.steps[0]!.workflow.nodes.find(item => !item.actionType.startsWith('mock-'))!) : null; };
      expect(node(own)).toBe(node(step)); expect(node(own)).not.toBeNull();
    }
    for (const [token, step] of [[{ ...weth, network: 'arbitrum-one' as const }, listed('WETH', 'base')], [CBBTC, listed('WETH', 'base')], [BONK, listed('SOL', 'solana')], [{ ...sol, decimals: 8 }, listed('SOL', 'solana')]] as const)
      expect(checked({ kind: 'PRICE_TRIGGER', threshold: '1', token, target: 'swap' }, step).ok).toBe(false);
  });
  it('a daily watch reports listed assets and tokens together, three at most', () => {
    const watch = { kind: 'DAILY_WATCH' as const, frequency: 'DAILY' as const };
    expect(checked({ ...watch, watch: ['ETH'], tokens: [BONK, CBBTC] })).toMatchObject({ ok: true, input: { watch: { assets: ['ETH'], tokens: [BONK, CBBTC] } } });
    expect(checked({ ...watch, watch: [], tokens: [BONK] })).toMatchObject({ ok: true, input: { watch: { assets: [], tokens: [BONK] } } });
    expect(checked({ ...watch, watch: ['ETH', 'BTC'], tokens: [BONK, CBBTC] }).ok).toBe(false);
  });
  it('refuses what this deployment cannot observe or hand over, and a sale the engine cannot store', () => {
    expect(checked({ kind: 'PRICE_TRIGGER', threshold: '1', token: BONK }, null, unobserved).ok).toBe(false);
    expect(checked({ target: 'swap' }, buyOf(BONK), { ...caps, tokenRoute: { ...caps.tokenRoute!, executable: false, reason: 'AUTOMATION_WALLET_NAMESPACE_MISMATCH' } }).ok).toBe(false);
    expect(checked({ kind: 'PRICE_TRIGGER', threshold: '1', token: BONK, target: 'swap' }, buyOf(BONK, { side: 'SELL' }))).toEqual({ ok: false, issue: TOKEN_SALE_UNAVAILABLE });
    expect(checked({ target: 'swap' }, buyOf(BONK, { side: 'SELL' }))).toEqual({ ok: false, issue: TOKEN_SALE_UNAVAILABLE });
  });
  it('shows a rule’s own token, and restores it exactly; a card stored before tokens keeps its former shape', () => {
    const trigger = cardOfRule(rule({ kind: 'PRICE_TRIGGER', schedule: null, condition: { type: 'PRICE_BELOW', asset: 'TOKEN', token: CBBTC, threshold: '90000', reference: null, percent: null, effectiveThreshold: '90000', checkEveryMinutes: 15 } }), owner, 'abcdef0123456789');
    expect(trigger.token).toEqual(CBBTC); expect(validAutomationCard(JSON.parse(JSON.stringify(trigger)))).toEqual(trigger);
    const watch = cardOfRule(rule({ kind: 'DAILY_WATCH', watch: { assets: ['ETH'], tokens: [BONK] } }), owner, 'abcdef0123456789');
    expect(watch).toMatchObject({ watch: ['ETH'], tokens: [BONK] }); expect(validAutomationCard(JSON.parse(JSON.stringify(watch)))).toEqual(watch);
    expect(validAutomationCard(card())).not.toHaveProperty('token'); expect(validAutomationCard({ ...card(), token: null })).toMatchObject({ token: null });
    for (const bad of [{ ...BONK, mint: 'nope' }, { ...CBBTC, mint: CBBTC.mint.toUpperCase() }, { ...BONK, network: 'polygon' }, { ...BONK, decimals: 1.5 }, { ...BONK, symbol: 'a\u202Eb' }, 'BONK'])
      expect(validAutomationCard({ ...card(), token: bad })).toBeNull();
    for (const tokens of [[BONK], [BONK, BONK], 'BONK']) expect(validAutomationCard({ ...card({ watch: ['ETH', 'BTC', 'SOL'] }), tokens })).toBeNull();
  });
  it('draws the link of a token rule only to a swap of the same token on the same network', () => {
    const action = { network: 'base', side: 'BUY', amount: '10', inputAsset: 'USDC', outputAsset: 'cbBTC', slippageBps: 50, token: CBBTC } as unknown as RuleView['action'];
    expect(routeIsRuleAction(buyOf(CBBTC), action)).toBe(true);
    for (const other of [buyOf(BONK), buyOf({ ...CBBTC, network: 'ethereum' }), buyOf(CBBTC, { side: 'SELL' }), buyOf(CBBTC, { amount: '11' })]) expect(routeIsRuleAction(other, action)).toBe(false);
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
  it('offers Brazil, Lisbon and UTC, and a new card starts in the nearer one', () => {
    expect(CARD_TIME_ZONES.map(zone => zone.value)).toEqual(['America/Sao_Paulo', 'Europe/Lisbon', 'UTC']);
    expect(cardZone('America/Sao_Paulo')).toBe('America/Sao_Paulo');
    expect(cardZone('Europe/Lisbon')).toBe('Europe/Lisbon');
    expect(cardZone('Europe/Berlin')).toBe('Europe/Lisbon');
    expect(cardZone('Atlantic/Azores')).toBe('Europe/Lisbon');
    expect(cardZone('America/New_York')).toBe('America/Sao_Paulo');
    expect(cardZone('UTC')).toBe('UTC');
  });
});

describe('Automation card token selection', () => {
  it('pins the exact choice until a matching swap is linked, never a sale or a twin symbol', () => {
    const picked = card({ purchase: BONK });
    expect(validAutomationCard(JSON.parse(JSON.stringify(picked)))).toEqual(picked);
    expect(validAutomationCard({ ...picked, purchase: { ...BONK, network: 'base' } })).toBeNull();
    const step: RouteAction = { asset: 'TOKEN', token: BONK, network: 'solana', side: 'BUY', amount: '1', slippageBps: 50 };
    const issue = (item: RouteAction) => automationLinkIssue(picked, flow([node('swap')]), 'swap', new Map([['swap', item]]));
    expect(issue(step)).toBeNull();
    expect(issue({ ...step, side: 'SELL' })).toBe(CARD_ISSUE.PURCHASE_MISMATCH);
    expect(issue({ ...step, token: { ...BONK, decimals: 8 } })).toBe(CARD_ISSUE.PURCHASE_MISMATCH);
    expect(issue({ ...step, network: 'base', token: { ...CBBTC, symbol: 'Bonk' } })).toBe(CARD_ISSUE.PURCHASE_MISMATCH);
  });
  it('uses the ordinary editor to change only the acquired asset of an independent linked mainnet swap', () => {
    const strategy = routeStrategy(route);
    const composed = strategy.ok && composeWorkflowBound(strategy.strategy, undefined);
    if (!composed || !composed.ok) throw new Error('test swap unavailable');
    const workflow = composed.steps[0]!.workflow as Workflow;
    const id = workflow.nodes.find(item => item.actionType === 'asset.swap.exact-input')!.nodeId;
    const weth = { network: 'base' as const, mint: '0x4200000000000000000000000000000000000006', decimals: 18, symbol: 'IGNORED' };
    expect(purchaseSwapEdit(workflow, id, route, weth)).toMatchObject({ type: 'SET_CRYPTO_ACTION', nodeId: id, baseRevision: workflow.revision,
      input: { selection: { action: 'swap', from: 'USDC', to: 'WETH', network: 'Base' }, amount: '10', slippage: '100' } });
    expect(purchaseSwapEdit(workflow, id, route, { ...weth, decimals: 12 })).toBeNull();
    expect(purchaseSwapEdit(workflow, id, route, { ...weth, network: 'ethereum' })).toBeNull();
    expect(purchaseSwapEdit(workflow, id, { ...route, side: 'SELL' }, weth)).toBeNull();
  });
});

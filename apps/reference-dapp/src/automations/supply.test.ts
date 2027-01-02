// SPDX-License-Identifier: AGPL-3.0-only
/** KAN-114: what a recurring Aave V3 deposit is, what binds, how the live state of a reserve is read, and what FloFi says of one. Every value is invented; nothing is read, signed or sent. */
import { AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { describe, expect, it, vi } from 'vitest';
import { renderSendMessage } from '../channels/telegram/render.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { aaveYieldId, type YieldExecution, type YieldMarket } from '../domain/yield-market.ts';
import { composeStrategy } from '../engine/strategy-engine';
import { portuguese } from '../i18n/pt';
import { recordableSpend, sideOf, spendOf, tradedAssetOf } from './assets.ts';
import { bindStrategy, strategyOfSavedWorkflow, verifyBinding } from './binding.ts';
import { notificationReply } from './copy.ts';
import { validateAutomationInput } from './definition.ts';
import { runsAsWorkflow } from './plan.ts';
import { explainRuleStatus, OUTCOME_LABEL, ruleKindLabel, ruleSummary } from './explain.ts';
import { routeStrategyLabel } from './labels.ts';
import type { OccurrenceRecord, RuleRecord } from './store.ts';
import { CLOSED_RESERVE, reserveReader, SUPPLY_NETWORKS, supplyOf, supplyReserve, supplyReserves, supplyStrategy, type ReserveState, type SupplyAction } from './supply.ts';
import type { RuleView } from './views.ts';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

const OWNER = '0x' + 'a1'.repeat(20), NOW = Date.parse('2026-10-08T10:00:00Z');
const ACTION: SupplyAction = { kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount: '100' }, SPEC = supplyStrategy(ACTION, OWNER);
const LIMITS = { maxAmountPerExecution: '100', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null };
const INPUT = { version: 1, kind: 'SCHEDULED_DCA', name: 'Friday deposit', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'UTC' }, action: ACTION, limits: LIMITS, expiresAt: null };

describe('what can be repeated', () => {
  it('is the registry\'s own mainnet markets and reserves, each by its exact label, and only one a proposal can record', () => {
    expect([...SUPPLY_NETWORKS].sort()).toEqual(['arbitrum-one', 'base', 'ethereum']); expect(SUPPLY_NETWORKS).toHaveLength(AAVE_V3_MARKETS.length - whereAvalanche('avalanche').length /* nothing is scheduled there */);
    for (const network of SUPPLY_NETWORKS) { const market = AAVE_V3_MARKETS.find(item => item.chain === networkIdentity(network)!.chain)!, offered = supplyReserves(network);
      expect(offered.length).toBeGreaterThan(5); for (const reserve of offered) { expect(market.reserves).toContain(reserve); expect(recordableSpend(reserve.symbol)).toBe(true); expect(composeStrategy(supplyStrategy({ ...ACTION, network, asset: reserve.symbol, amount: '1' }, OWNER)).ok, `${network} ${reserve.symbol}`).toBe(true); } }
    // A label with a digit or a point cannot be recorded by the store as it is (migration 0010): it is not offered instead of failing at every slot.
    expect(supplyReserve('arbitrum-one', 'USDC.e')).toBeNull(); expect(supplyReserve('base', 'ETH')).toBeNull(); expect(supplyReserve('base', 'usdc')).toBeNull(); expect(supplyReserve('base', 'USDC')?.decimals).toBe(6);
  });
  it('is only ever on a schedule: a price, an expression, a Guardian and a daily watch have no such action', () => {
    expect(validateAutomationInput(INPUT, NOW)).toMatchObject({ ok: true, value: { kind: 'SCHEDULED_DCA', action: ACTION, definition: { condition: null, watch: null, limits: LIMITS } } });
    const base = { version: 1, kind: 'PRICE_TRIGGER', name: 'x', timezone: 'UTC', action: ACTION, limits: LIMITS, expiresAt: null }, root = { op: 'IS', id: 'a', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } };
    for (const more of [{ condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 } }, { expression: { version: 1, checkEveryMinutes: 15, root } }, { guardian: {} }]) expect(validateAutomationInput({ ...base, ...more }, NOW)).toEqual({ ok: false, code: 'AUTOMATION_INPUT_INVALID' });
    expect(validateAutomationInput({ version: 1, kind: 'DAILY_WATCH', name: 'x', schedule: INPUT.schedule, watch: { assets: ['ETH'] }, action: ACTION, expiresAt: null }, NOW).ok).toBe(false);
  });
  it('binds by value as the engine\'s own deposit; every other lending action and market is a plan of its own', () => {
    const bound = bindStrategy(SPEC); if (!bound.ok) throw new Error(bound.code);
    expect(bound.binding.strategy).toEqual(SPEC); expect(verifyBinding(bound.binding).ok).toBe(true); expect(supplyOf(SPEC)).toEqual(SPEC);
    expect(spendOf(SPEC)).toEqual({ asset: 'USDC', amount: '100' }); expect(sideOf(SPEC)).toBeNull(); expect(tradedAssetOf(SPEC)).toBeNull();
    // BUILD-FLOFI-AUTOMATION-COMPLETE-001: they repeat through a workflow run, and never take the deposit's own flow.
    for (const strategy of [{ ...SPEC, action: 'borrow' }, { ...SPEC, action: 'repay' }, { version: 1, action: 'withdraw', network: 'base', asset: 'USDC', amount: '100' }]) {
      const other = bindStrategy(strategy); if (!other.ok) throw new Error(other.code);
      expect(other.binding.strategy).toEqual(strategy); expect(runsAsWorkflow(other.binding.strategy)).toBe(true); expect(supplyOf(other.binding.strategy as never)).toBeNull();
    }
    const kamino = bindStrategy({ version: 1, action: 'supply', network: 'solana', protocol: 'kamino', asset: 'USDC', amount: '100' });
    expect(kamino.ok && runsAsWorkflow(kamino.binding.strategy)).toBe(true);
    // Also where test networks run: this feature has none.
    expect(bindStrategy({ ...SPEC, network: 'base-sepolia' })).toEqual({ ok: false, code: 'AUTOMATION_ACTION_UNSUPPORTED' });
    expect(bindStrategy({ version: 2, steps: [SPEC, SPEC] }).ok).toBe(true); expect(bindStrategy({ ...SPEC, beneficiary: undefined }).ok).toBe(false);
  });
  it('a saved workflow with a deposit is still refused', () => {
    const composed = composeStrategy(SPEC); if (!composed.ok) throw new Error(composed.code);
    expect(strategyOfSavedWorkflow(structuredClone(composed.workflow) as SemanticWorkflow)).toEqual({ ok: false, code: 'AUTOMATION_WORKFLOW_NOT_REPRESENTABLE' });
  });
});

describe('the reserve now', () => {
  const id = aaveYieldId('base', supplyReserve('base', 'USDC')!.asset), market = (execution: YieldExecution): YieldMarket => ({ id, execution }) as YieldMarket;
  const read = (markets: readonly YieldMarket[] | Error) => { const byId = vi.fn(async () => { if (markets instanceof Error) throw markets; return { markets, total: markets.length, sources: [], observedAt: '' }; }); return { byId, state: reserveReader({ byId })({ network: 'base', asset: 'USDC', amount: '100' }) }; };
  it('is open only when the deployment\'s own chain read says so, of exactly this reserve', async () => {
    const open = read([market({ kind: 'EXECUTABLE', action: 'supply', network: 'base', asset: 'USDC', protocol: 'aave-v3', market: null, request: '' })]);
    expect(await open.state).toEqual({ state: 'OPEN' }); expect(open.byId).toHaveBeenCalledExactlyOnceWith([id]);
  });
  it('is closed with the reader\'s own reason, and any other closure is said as one', async () => {
    for (const reason of CLOSED_RESERVE) expect(await read([market({ kind: 'CLOSED_NOW', reason })]).state).toEqual({ state: 'CLOSED', code: reason });
    expect(await read([market({ kind: 'CLOSED_NOW', reason: 'SOMETHING_NEW' })]).state).toEqual({ state: 'CLOSED', code: 'RESERVE_UNAVAILABLE' }); expect(await read([market({ kind: 'RESEARCH_ONLY', reason: 'IDENTITY_UNPROVEN' })]).state).toEqual({ state: 'CLOSED', code: 'RESERVE_IDENTITY_MISMATCH' });
  });
  it('is closed for an amount above what its cap leaves, compared in the asset\'s own units, and open for one that fits or where no cap is stated', async () => {
    const execution: YieldExecution = { kind: 'EXECUTABLE', action: 'supply', network: 'base', asset: 'USDC', protocol: 'aave-v3', market: null, request: '' }, room = (depositRoom?: string) => read([{ ...market(execution), ...depositRoom === undefined ? {} : { depositRoom } }]).state;
    expect(await room('99999999')).toEqual({ state: 'CLOSED', code: 'SUPPLY_CAP_EXCEEDED' }); expect(await room('100000000')).toEqual({ state: 'OPEN' }); expect(await room()).toEqual({ state: 'OPEN' });
  });
  it('is off where this deployment does not serve that market: neither closed by Aave nor a read that failed', async () => {
    const part = (network: string, status: 'DISABLED' | 'UNAVAILABLE') => ({ protocol: 'aave-v3', network, status, code: null, observedAt: null }), byId = (...parts: ReturnType<typeof part>[]) => async () => ({ markets: [], total: 0, sources: [{ source: 'FLOFI_ONCHAIN' as const, status: 'PARTIAL' as const, code: null, retrievedAt: null, parts }], observedAt: '' });
    const ask = (...parts: ReturnType<typeof part>[]) => reserveReader({ byId: byId(...parts) })({ network: 'base', asset: 'USDC', amount: '100' });
    expect(await ask(part('base', 'DISABLED'))).toEqual({ state: 'OFF' }); expect(await ask(part('base', 'UNAVAILABLE'))).toEqual({ state: 'UNREAD' }); expect(await ask(part('ethereum', 'DISABLED'), part('base', 'UNAVAILABLE'))).toEqual({ state: 'UNREAD' });
  });
  it('is neither when the read failed, threw or answered about another market', async () => {
    const unread: ReserveState = { state: 'UNREAD' }; expect(await read([]).state).toEqual(unread); expect(await read(new Error('RPC')).state).toEqual(unread);
    expect(await read([{ ...market({ kind: 'EXECUTABLE', action: 'supply', network: 'base', asset: 'WETH', protocol: 'aave-v3', market: null, request: '' }), id: 'aave-v3:base:0x0' }]).state).toEqual(unread);
  });
});

describe('what FloFi says of it', () => {
  const never = /\b(?:buy|purchase|sell|sale|compra|comprar|venda|vender)\b/i;
  it('the notification, in both languages and as Telegram sends it: a deposit, its network, the wallet, and that nothing is authorized', () => {
    const rule = { name: 'Friday deposit', timezone: 'UTC', owner: { namespace: 'eip155', address: OWNER }, definition: { condition: null } } as unknown as RuleRecord, occurrence = { kind: 'SCHEDULE', observation: null, strategy: { ...SPEC, amount: '100.5' } } as unknown as OccurrenceRecord;
    expect(notificationReply('EN', rule, occurrence).text.split('\n')).toEqual(['FloFi automation “Friday deposit” is due.', 'Wallet: EVM 0xa1a1…a1a1 · Network: Base', 'Deposit 100.5 USDC in Aave V3 on Base (REAL FUNDS)?', 'Nothing is authorized: open FloFi, run a fresh simulation, review the Strategy Manifest and sign with your own wallet.']);
    expect(notificationReply('PT', rule, occurrence).text.split('\n').slice(0, 3)).toEqual(['Automação do FloFi “Friday deposit” chegou ao horário agendado.', 'Carteira: EVM 0xa1a1…a1a1 · Rede: Base', 'Depositar 100,5 USDC na Aave V3 da Base (FUNDOS REAIS)?']);
    for (const language of ['EN', 'PT'] as const) { const reply = notificationReply(language, rule, occurrence), sent = String(renderSendMessage({ kind: 'TELEGRAM_CHAT', value: '1' } as never, { ...reply, choices: [], link: null } as never).text); expect(sent).toContain('Aave V3'); expect(sent).not.toMatch(never); expect(sent).not.toContain(OWNER); }
    expect(routeStrategyLabel(SPEC)).toBe('Deposit 100 USDC in Aave V3 on Base');
  });
  const view = (patch: Partial<RuleView> = {}): RuleView => ({ ruleId: 'aut_a', name: 'Friday deposit', kind: 'SCHEDULED_DCA', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, version: 1, timezone: 'UTC', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30' }, condition: null, watch: null, limits: LIMITS,
    action: { protocol: 'AAVE_V3', network: 'base', networkLabel: 'Base', inputAsset: 'USDC', outputAsset: 'USDC', amount: '100', slippageBps: null, side: null, fundsClass: 'REAL_FUNDS' }, source: null, nextEvaluationAt: '2026-10-16T14:30:00.000Z', lastEvaluationAt: '2026-10-09T14:30:00.000Z', lastOutcome: 'TRIGGERED', lastObservation: null,
    armed: null, attention: null, expiresAt: null, createdAt: '2026-10-01T00:00:00.000Z', pending: 0, ...patch });
  it('its line, in both languages', () => {
    expect(ruleKindLabel(view())).toBe('Recurring deposit'); expect(ruleSummary(view(), 'EN')).toBe('Recurring deposit “Friday deposit”: Deposit 100 USDC in Aave V3 on Base · Every Friday at 14:30 (UTC) · Active · Ask me before every execution');
    expect(ruleSummary(view(), 'PT')).toMatch(/^Depósito recorrente “Friday deposit”: Depositar 100 USDC na Aave V3 da Base · .*sexta-feira às 14:30 \(UTC\)/);
  });
  it('why a slot proposed nothing: each closed state by its own reason, and a failed read as one', () => {
    const why = (outcome: string, language: 'EN' | 'PT') => explainRuleStatus(view({ lastOutcome: outcome }), [{ at: '2026-10-09T14:30:20.000Z', outcome, occurrenceId: null, observation: null, detail: null }], [], language).text;
    expect(why('RESERVE_FROZEN', 'EN')).toContain('Aave froze new deposits of this asset, so FloFi proposed no deposit.'); expect(why('RESERVE_FROZEN', 'PT')).toContain('a Aave congelou novos depósitos deste ativo, então o FloFi não propôs o depósito.');
    expect(why('RESERVE_NOT_READ', 'EN')).toContain('Aave could not be read, so FloFi proposed nothing yet and tries again.');
    expect(why('SUPPLY_CAP_EXCEEDED', 'EN')).toContain('this deposit is above what Aave still accepts of this asset, so FloFi proposed no deposit.'); expect(why('SUPPLY_CAP_EXCEEDED', 'PT')).toContain('este depósito passa do que a Aave ainda aceita deste ativo, então o FloFi não propôs o depósito.');
    // A slot that ran out of time while Aave could not be read, or where this deployment serves no Aave: FloFi was there, and says what was not.
    expect(why('MISSED_RESERVE_NOT_READ', 'EN')).toContain('Aave could not be read in time, so FloFi proposed no deposit.'); expect(why('MISSED_RESERVE_NOT_READ', 'PT')).toContain('a Aave não pôde ser lida a tempo, então o FloFi não propôs o depósito.');
    for (const code of ['RESERVE_NETWORK_OFF', 'MISSED_RESERVE_NETWORK_OFF']) { expect(why(code, 'EN')).toContain('FloFi does not use Aave on this network now, so it proposed no deposit.'); expect(why(code, 'PT')).toContain('o FloFi não usa a Aave nesta rede agora, então não propôs o depósito.'); }
    for (const code of ['MISSED_RESERVE_NOT_READ', 'RESERVE_NETWORK_OFF', 'MISSED_RESERVE_NETWORK_OFF']) { const label = OUTCOME_LABEL[code]!; expect(label).not.toMatch(/unavailable|try again/); expect(portuguese[label], code).toBeTruthy(); }
    for (const code of CLOSED_RESERVE) for (const language of ['EN', 'PT'] as const) { expect(why(code, language)).not.toContain(code); expect(why(code, language)).not.toMatch(never); }
  });
});

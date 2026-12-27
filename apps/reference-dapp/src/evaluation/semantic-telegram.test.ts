// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001 (P11): the closed semantic suite in Telegram: Channel Core, its interpreter, the server's agent loop with the channel's tools and the providers' adapters run; the provider
 * answers with the right call. Nothing of an account changes from here, whatever is said. A scripted answer is no evidence of what a model understands.
 */
import { copilotToolkitOf } from '../platform/copilot-tools';
import { combineExtraTools } from '../server/copilot-price-tool';
import { copilotYieldTools } from '../server/copilot-yield-tools';
import { allocationFixture, backtestFixture, historyOf, RESTLESS } from '../test-utils/backtest-fixture';
import { yieldFixture } from '../test-utils/yield-chat-fixture';
import { expect, it } from 'vitest';
import { scriptedProvider, type Round, type ToolCall } from './provider-double.test-harness';
import { closedSuite } from './suite.test-harness';
import { openTelegramChat } from './telegram-chat.test-harness';

closedSuite('TELEGRAM', scenario => copilotToolkitOf('PUBLIC_MAINNET', { market: combineExtraTools(copilotYieldTools({ port: yieldFixture({ provider: scenario.world?.provider === true }), place: 'TELEGRAM', admit: async () => true }), backtestFixture('TELEGRAM', scenario.world?.restless ? { history: historyOf(RESTLESS) } : {}), allocationFixture('TELEGRAM')) }));

const telegram = (script: Round[]) => { const provider = scriptedProvider(() => script.shift() ?? { text: 'Done.' }); return { provider, chat: openTelegramChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch }, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: combineExtraTools(copilotYieldTools({ port: yieldFixture(), place: 'TELEGRAM', admit: async () => true }), backtestFixture('TELEGRAM')) }) }) }; };
const FIRST = { asset: 'ETH', amount: '100', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: '09:00', days: 90 };
it('BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: a backtest made while a proposal is corrected has its own card, and the proposal says which clock it is on', async () => {
  const propose = (scenario: string): ToolCall => ['propose_automations', { rules: [{ kind: 'RECURRING_TRADE', scenario, trade: { asset: 'ETH', network: 'robinhood' } }] }], script: Round[] = [{ calls: [['backtest_recurring_buy', FIRST]] }, { calls: [propose('A')] }, { calls: [['backtest_recurring_buy', { from: 'A', spend: 'USDG' }]] }, { calls: [propose('B')] }];
  const said = await telegram(script).chat.say('try 100 USDG of ETH every Monday at 9 for the last 90 days and automate it on Robinhood Chain'); expect(script).toEqual([]); expect(said.problems).toEqual([]);
  expect(said.text).toContain('Scenario A: 100 USDC into ETH'); expect(said.text).toContain('Scenario B: 100 USDG into ETH'); expect(said.text).toContain('From scenario B of the backtest'); expect(said.text).toContain('The backtest counted the time in UTC. The automation will use your own time zone.'); expect(said.automations).toHaveLength(1);
});
it('BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: cards of backtests and of markets fit one message together, or the model hears which one is not shown', async () => {
  const variants = [{ weekday: 'WED' }, { weekday: 'FRI' }], calls: ToolCall[] = ['ETH', 'BTC', 'SOL'].map(asset => ['backtest_recurring_buy', { ...FIRST, asset, variants }]), { provider, chat } = telegram([{ calls }, { calls: [['discover_yield_markets', { asset: 'USDC' }]] }, { text: 'Here they are.' }]);
  const said = await chat.say('compare 100 USDC a week into ETH, BTC and SOL on Mondays, Wednesdays and Fridays, and where does USDC pay most?'); expect(said.problems).toEqual([]); expect(said.replies.map(reply => reply.text.length).every(length => length <= 4_096)).toBe(true);
  expect(provider.raw.join()).toContain('BACKTEST_ANSWER_FULL'); expect(said.text).toContain('Source: CoinGecko'); expect(said.text).not.toContain('into SOL');
});

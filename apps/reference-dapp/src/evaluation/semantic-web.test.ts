// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001 (P11): the closed semantic suite on the web chat. The page's own hook, the engine, the server's agent loop, the providers' adapters and the account's server actions run;
 * the provider answers with the right call. A scripted answer is no evidence of what a model understands: that is `server/copilot-agent-eval.live.test.ts`, which the owner runs with provider keys.
 */
import { expect, it } from 'vitest';
import type { AutomationInput } from '../automations/definition';
import { changeRule } from '../domain/automation-changes';
import { copilotToolkitOf } from '../platform/copilot-tools';
import { combineExtraTools } from '../server/copilot-price-tool';
import { copilotYieldTools } from '../server/copilot-yield-tools';
import { NO_LIMITS } from '../automations/limits';
import { allocationFixture, backtestFixture, historyOf, RESTLESS } from '../test-utils/backtest-fixture';
import { yieldFixture } from '../test-utils/yield-chat-fixture';
import { scriptedProvider, type Round, type ToolCall } from './provider-double.test-harness';
import { automationLine } from './closed-result';
import { closedSuite } from './suite.test-harness';
import { openWebChat } from './web-chat.test-harness';
import { timeZoneOf } from '../domain/automation-zone';
import { DEVICE_ZONE, OWN_EVM } from './world';

closedSuite('WEB', scenario => copilotToolkitOf('PUBLIC_MAINNET', { market: combineExtraTools(copilotYieldTools({ port: yieldFixture({ provider: scenario.world?.provider === true }), place: 'WEB', admit: async () => true }), backtestFixture('WEB', scenario.world?.restless ? { history: historyOf(RESTLESS) } : {}), allocationFixture('WEB')) }));

it('a proposal that is corrected starts from the backtest of the same message: its letter is known, and a new one is another letter', async () => {
  const first: ToolCall = ['backtest_recurring_buy', { asset: 'ETH', amount: '100', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: '09:00', days: 90 }], robinhood: ToolCall = ['propose_automations', { rules: [{ kind: 'RECURRING_TRADE', scenario: 'A', trade: { asset: 'ETH', network: 'robinhood' } }] }];
  const script: Round[] = [{ calls: [first] }, { calls: [robinhood] }, { calls: [['backtest_recurring_buy', { from: 'A', spend: 'USDG' }]] }, { calls: [['propose_automations', { rules: [{ kind: 'RECURRING_TRADE', scenario: 'B', trade: { asset: 'ETH', network: 'robinhood' } }] }]] }], provider = scriptedProvider(() => script.shift() ?? { text: 'Done.' });
  const page = await openWebChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch }, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: backtestFixture('WEB') }) });
  try {
    await page.say('try 100 USDG of ETH every Monday at 9 for the last 90 days and automate it on Robinhood Chain'); expect(script).toEqual([]); expect(page.chat.messages.filter(message => message.backtests).map(message => message.backtests!.scenarios.map(({ id, spend }) => `${id} ${spend}`))).toEqual([['A USDC'], ['A USDC', 'B USDG']]);
    expect(page.chat.automationCards.map(card => automationLine(card.input))).toEqual([expect.stringContaining('BUY ETH 100')]); expect(page.writes).toEqual([]);
  } finally { page.close(); }
});
it('a scenario that takes the place of another proposal is on the clock it was tested on', async () => {
  const script: Round[] = [{ calls: [['backtest_recurring_buy', { asset: 'ETH', amount: '100', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: '09:00', days: 90, variants: [{ timezone: 'Europe/Lisbon' }] }]] }, { text: 'Side by side.' }, ...['B', 'A'].map((scenario, at): Round => ({ calls: [['propose_automations', { rules: [{ kind: 'RECURRING_TRADE', scenario, trade: { asset: 'ETH', network: 'base' } }], ...at ? { replaces: true } : {} }]] }))], provider = scriptedProvider(() => script.shift() ?? { text: 'Done.' });
  const page = await openWebChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch }, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: backtestFixture('WEB') }) }), zones = () => page.chat.automationCards.map(card => timeZoneOf(card.input)).slice(-1);
  try { await page.say('100 USDC of ETH every Monday at 9 for 90 days, my time and Lisbon time'); await page.say('prepare B on Base'); expect(zones()).toEqual(['Europe/Lisbon']); await page.say('no, I prefer A'); expect(zones()).toEqual([DEVICE_ZONE]); expect(page.chat.automationCards.at(-1)!.notes?.join(' ')).toContain('From scenario A'); } finally { page.close(); }
});
it('a recurring deposit asked for at an hour UTC whose zone was dropped is another result: the hour is then the device\'s', async () => {
  const lines = async (more: object) => { const provider = scriptedProvider(() => ({ calls: [['propose_automations', { rules: [{ kind: 'RECURRING_DEPOSIT', schedule: { frequency: 'WEEKLY', weekday: 'FRI', time: '14:30' }, trade: { protocol: 'Aave V3', network: 'base', asset: 'USDC', amount: '100', spend: 'USDC' }, ...more }] }]] })), page = await openWebChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch } });
    try { await page.say('deposit 100 USDC into Aave on Base every Friday at 14:30 UTC'); return page.chat.automationCards.map(card => [automationLine(card.input), timeZoneOf(card.input)]); } finally { page.close(); } };
  expect(await lines({ timezone: 'UTC' })).toEqual([['DEPOSIT USDC 100 AAVE_V3 on base when EVERY FRI 14:30 UTC maxAmountPerExecution 100', 'UTC']]);
  expect(await lines({})).toEqual([['DEPOSIT USDC 100 AAVE_V3 on base when EVERY FRI 14:30 maxAmountPerExecution 100', DEVICE_ZONE]]);
});
it('what the chat hands the card of a saved alert is a sum or a new price: from 3000, "by 100" is 3100 and "to 100" is 100', async () => {
  const saved = { version: 1, kind: 'PRICE_TRIGGER', name: 'Alert', timezone: 'UTC', condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', checkEveryMinutes: 15 }, action: null, limits: NO_LIMITS, expiresAt: null } as unknown as AutomationInput;
  for (const [op, typed, price] of [['INCREASE', 'raise my saved ETH alert by $100', '3100'], ['SET', 'set my saved ETH alert to $100', '100']] as const) {
    const provider = scriptedProvider(() => ({ calls: [['change_automation', { target: { asset: 'ETH' }, changes: [{ type: 'VALUE', op, value: '100', unit: 'USD' }] }]] })), page = await openWebChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch } });
    try {
      await page.say(typed); const { call } = page.chat.automationCalls.at(-1)!; if (call.op !== 'CHANGE') throw new Error(call.op);
      const changed = changeRule(saved, call.changes, { language: 'EN', timezone: 'UTC', now: Date.now(), reads: { markets: false, portfolio: false, tokens: false }, owners: [{ namespace: 'eip155', address: OWN_EVM }], market: null, said: [typed] });
      if (changed.kind !== 'CHANGED') throw new Error(JSON.stringify(changed)); expect(automationLine(changed.input), typed).toBe(`ALERT when PRICE ETH < ${price}`); expect(page.writes).toEqual([]);
    } finally { page.close(); }
  }
});
it('BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: an amount nobody said is no automation of the turn that tested it: the person sees the scenario first, and then asks for it', async () => {
  const backtest: ToolCall = ['backtest_recurring_buy', { asset: 'ETH', amount: '5000', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: '09:00', days: 90 }], automation: ToolCall = ['propose_automations', { rules: [{ kind: 'RECURRING_TRADE', scenario: 'A', trade: { asset: 'ETH', network: 'base' } }] }];
  const script: Round[] = [{ calls: [backtest] }, { calls: [automation] }, { text: 'How much should each purchase use?' }, { calls: [automation] }], provider = scriptedProvider(() => script.shift() ?? { text: 'Done.' });
  const page = await openWebChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch }, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: backtestFixture('WEB') }) });
  try {
    await page.say('buy ETH every Monday at 9 on Base with whatever did well in the past'); expect(page.chat.automationCards).toEqual([]); expect(page.chat.messages.some(message => message.text.includes('Scenario A: 5,000 USDC into ETH'))).toBe(true);
    await page.say('yes, that one on Base'); expect(page.chat.automationCards.map(card => automationLine(card.input))).toEqual(['BUY ETH 5000 when EVERY MON 09:00 maxAmountPerExecution 5000']); expect(page.chat.automationCards[0]!.notes?.join(' ')).toContain('From scenario A of the backtest'); expect(page.writes).toEqual([]);
  } finally { page.close(); }
});
it('BUILD-FLOFI-STRATEGY-INTELLIGENCE-002: a button of the adjustments asks for exactly the swaps that were shown, once, and nothing is asked for before it is pressed; the model hears of no figure', async () => {
  const HALF = { assets: [{ asset: 'BTC', percent: '50' }, { asset: 'ETH', percent: '30' }, { asset: 'SOL', percent: '20' }] }, script: Round[] = [{ calls: [['rebalance_portfolio', { op: 'COMPARE', allocation: HALF }]] }, { calls: [['rebalance_portfolio', { op: 'PREPARE' }]] }, { text: 'Anything else?' }], provider = scriptedProvider(() => script.shift() ?? { text: 'Done.' });
  const page = await openWebChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch }, toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: allocationFixture('WEB') }) });
  try {
    await page.say('compare my wallet with 50% BTC, 30% ETH and 20% SOL'); expect(page.chat.guardianCards).toEqual([]); const { text } = await page.say('prepare the adjustments'), card = page.chat.guardianCards.at(-1)?.card; if (card?.kind !== 'PICK') throw new Error('no button');
    // The Ethereum list of this suite has no wrapped bitcoin, so no swap of ether into it is offered there: the server would refuse to build it.
    expect(card.items.map(({ label }) => label)).toEqual(['Base: USDC → cbBTC']); expect(text).toContain('100 USDC into cbBTC'); expect(page.prepared).toEqual([]);
    await page.turn(() => page.chat.chooseGuardian(card.items[0]!.then));
    expect(page.prepared.map(({ request }) => request)).toEqual([{ from: 'ALLOCATION', network: 'base', observedAt: expect.any(String), swaps: [{ sell: 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', buy: 'base:0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', units: '100000000' }] }]); expect(page.writes).toEqual([]);
    // The next request holds that it was shown, and the target they wrote: no balance, share, amount or address of theirs.
    await page.say('thanks'); const told = provider.raw.at(-1)!; expect(told).toContain('50% BTC'); expect(told).not.toMatch(/92\.51|2,162|100000000|1,081/);
  } finally { page.close(); }
});

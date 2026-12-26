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
import { backtestFixture } from '../test-utils/backtest-fixture';
import { yieldFixture } from '../test-utils/yield-chat-fixture';
import { scriptedProvider } from './provider-double.test-harness';
import { automationLine } from './closed-result';
import { closedSuite } from './suite.test-harness';
import { openWebChat } from './web-chat.test-harness';
import { timeZoneOf } from '../domain/automation-zone';
import { DEVICE_ZONE, OWN_EVM } from './world';

closedSuite('WEB', scenario => copilotToolkitOf('PUBLIC_MAINNET', { market: combineExtraTools(copilotYieldTools({ port: yieldFixture({ provider: scenario.world?.provider === true }), place: 'WEB', admit: async () => true }), backtestFixture('WEB')) }));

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

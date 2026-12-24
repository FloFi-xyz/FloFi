// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: agent turns that ask FloFi for several things, at the HTTP boundary of the Telegram webhook on a disposable loopback PostgreSQL (Bot API double, MOCKED owner flows, a scripted
 * model). What this proves: the messages of a turn leave once and in order around the approval link, an update delivered again and a button pressed again do nothing twice, a proposal the person took
 * back in words has no live link left, and a plan of several steps is one plan of which no step that may have run is ever proposed again.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../../packages/cloud-runtime/test/pg-harness.ts';
import { readAutomationCall } from '../../domain/automation-rules.ts';
import type { CopilotAgentRequest, CopilotAgentResult, SurfaceAsk } from '../../domain/copilot-agent.ts';
import { act } from '../../domain/copilot-session.test-harness.ts';
import { applyApproval, claimApproval } from '../../platform/index.ts';
import { approvalSurface } from '../../server/approval-surface.ts';
import { workflowCall } from '../../server/copilot-agent.ts';
import { ownerFlowRuntime } from '../../workflow-runs/workflow-run.test-harness.ts';
import type { ChannelAgent, ChannelInterpreter } from '../core/conversation.ts';
import { botApi, callbackUpdate, telegramEnv, telegramRequest, textUpdate, type BotCall } from './fixtures.test-harness.ts';
import { handleTelegramWebhook } from './handler.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });

const plan = (name: string, args: Record<string, unknown>): Pick<Extract<CopilotAgentResult, { ok: true }>, 'intent' | 'typed'> => { const read = workflowCall(name, JSON.stringify({ language: 'EN', ...args }), null);
  if (!read?.ok || read.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(read)); return { intent: read.terminal.intent, ...read.terminal.typed ? { typed: read.terminal.typed } : {} }; };
const swap = (fields: Record<string, unknown> = {}) => plan('propose_workflow_steps', { actions: [act.swap({ network: 'BASE_SEPOLIA', inputAsset: 'USDC', outputAsset: 'WETH', amount: '1', ...fields })] });
const bridge = (fields: Record<string, unknown> = {}, more: Record<string, unknown> = { placement: 'CONTINUE' }) => plan('propose_workflow_steps', { actions: [act.bridge({ sourceNetwork: 'BASE_SEPOLIA', destinationNetwork: 'ARBITRUM_SEPOLIA', asset: 'USDC', amount: '1', ...fields })], ...more });
const alert = (asset: string, value: string): SurfaceAsk => { const read = readAutomationCall({ op: 'PROPOSE', rules: [{ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'LT', value, about: { type: 'ASSET', asset } }] } }] });
  if (!read.ok) throw new Error(read.detail); return { kind: 'AUTOMATIONS', asked: read.call }; };
const NOTHING = { ok: true as const, text: '', intent: null, lifecycle: null };

async function deployment(env: Record<string, string> = {}) {
  const tenantId = `at-${randomBytes(6).toString('hex')}`;
  await t.db.query('INSERT INTO tenants (tenant_id) VALUES ($1)', [tenantId]);
  const tg = telegramEnv({ FLOFI_CHANNEL_COPILOT: 'enabled', ...env }), api = botApi(), script: CopilotAgentResult[] = [], requests: CopilotAgentRequest[] = [];
  const agent: ChannelAgent = async (request, options) => { requests.push(request); if (options?.allow && !await options.allow()) return { ok: false, code: 'COPILOT_BUSY' }; const next = script.shift(); if (!next) throw new Error('unexpected model call'); return next; };
  const interpreter: ChannelInterpreter = Object.assign(async () => ({ ok: false as const, code: 'COPILOT_UNAVAILABLE' }), { agent });
  const flows = ownerFlowRuntime(['base-sepolia-swap', 'crosschain-router-testnet'], { enabled: true, delegation: null }, () => new Date());
  const own = { ...tg.env, TENANT_ID: tenantId, FLOFI_WORKFLOW_RUNS: 'enabled' }, owner = { namespace: 'eip155' as const, address: '0x' + '1'.repeat(40) }, surface = () => approvalSurface(own, () => undefined, { host: { db: t.db, tenantId }, runtime: flows.runtime });
  /** The owner proves their wallet with the last link sent. A plan of several steps starts to run there; one step is loaded into the signing flow (`apply`). Either may have run from then on. */
  const signs = async (apply: boolean) => { const secret = decodeURIComponent(new URL(api.lastLink()!).hash.slice(1)), { workflow } = await claimApproval(await surface(), secret, [owner], true); if (apply) await applyApproval(await surface(), secret, [owner], workflow); };
  const common = { env: own, host: { db: t.db, tenantId }, runtime: flows.runtime, interpreter, sleep: async () => undefined, random: () => 0.5 };
  const post = async (update: unknown, ...answers: readonly CopilotAgentResult[]) => { script.push(...answers); const before = api.delivered().length; expect((await handleTelegramWebhook(telegramRequest(update, tg.webhookSecret), { ...common, fetch: api.fetch })).status).toBe(200);
    const calls = api.delivered().slice(before); return { calls, texts: api.texts().slice(before), links: calls.map(api.linkOf), buttons: calls.flatMap(buttons) }; };
  const handoffs = async () => (await t.db.query<{ status: string }>('SELECT status FROM mcp_handoffs WHERE tenant_id = $1 ORDER BY created_at', [tenantId])).rows.map(row => row.status);
  const outcomes = async () => (await t.db.query<{ outcome: string }>(`SELECT outcome FROM channel_events WHERE tenant_id = $1 ORDER BY received_at, event_digest`, [tenantId])).rows.map(row => row.outcome);
  /** What each approval proposes, step by step. */
  const plans = async () => (await t.db.query<{ strategy: { steps?: { action: string; amount: string }[]; action: string; amount: string } }>('SELECT strategy FROM mcp_handoffs WHERE tenant_id = $1 ORDER BY created_at', [tenantId])).rows.map(({ strategy }) => (strategy.steps ?? [strategy]).map(step => `${step.action} ${step.amount}`).join(', '));
  return { signs, plans, tenantId, requests, post, say: (text: string, ...answers: readonly CopilotAgentResult[]) => post(textUpdate(text), ...answers), tap: (id: string, ...answers: readonly CopilotAgentResult[]) => post(callbackUpdate(id), ...answers), /** Add step or Cancel under the approval message sent last. */ press: (action: 'add' | 'cancel') => post(callbackUpdate(api.delivered().flatMap(buttons).findLast(button => button.callback_data!.startsWith(`act:${action}:`))!.callback_data!)), handoffs, outcomes };
}
const buttons = (call: BotCall) => { const markup = call.params.reply_markup, keyboard = (typeof markup === 'string' ? JSON.parse(markup) : markup) as { inline_keyboard: { text: string; callback_data?: string }[][] } | undefined; return (keyboard?.inline_keyboard ?? []).flat().filter(button => button.callback_data); };

describe('agent turns in Telegram (PostgreSQL)', () => {
  it('one message, several answers: they leave in order around the approval link, and the same update delivered again changes nothing', async () => {
    const d = await deployment(), update = textUpdate('warn me if ETH drops under 3000, put 1 USDC into WETH on Base Sepolia, and what is slippage?');
    const out = await d.post(update, { ...NOTHING, ...swap(), text: 'Slippage is a price gap.', intentAt: 1, asks: [alert('ETH', '3000')] });
    expect(out.texts).toHaveLength(3); expect(out.texts[0]).toBe('Slippage is a price gap.'); expect(out.texts[1]).toMatch(/^If the ETH price is below \$3,000\./); expect(out.links[1]).toMatch(/\/app\/automations#automation=/); expect(out.links[2]).toMatch(/\/approve#flofi_chs_/);
    for (let again = 0; again < 2; again++) expect((await d.post(update)).calls).toEqual([]);
    expect(d.requests).toHaveLength(1); expect(await d.handoffs()).toEqual(['PENDING']);
    // The next turn reads one message and one line for each thing it did.
    await d.say('thanks', { ...NOTHING, text: 'Any time.' }); expect(d.requests[1]!.messages.map(message => message.role)).toEqual(['user', 'assistant', 'assistant', 'assistant', 'user']);
  });
  it('a button pressed twice proposes once, and one of an older question is never an answer to a newer one', async () => {
    const d = await deployment(), asked = await d.say('put 1 USDC into WETH', { ...NOTHING, ...swap({ network: null }) }), base = asked.buttons.find(button => button.text === 'Base Sepolia')!;
    const first = await d.tap(base.callback_data!); expect(first.links[0]).toMatch(/\/approve#flofi_chs_/); expect((await d.tap(base.callback_data!)).texts).toEqual(['That question is over. Write what you want to do.']); expect(await d.handoffs()).toEqual(['PENDING']);
    const second = await d.say('and 2 USDC into WETH', { ...NOTHING, ...swap({ network: null, amount: '2' }) }); expect(second.buttons.map(button => button.callback_data)).not.toContain(base.callback_data);
    expect((await d.tap(base.callback_data!)).texts).toEqual(['That question is over. Write what you want to do.']); expect(await d.handoffs()).toEqual(['PENDING']); expect(d.requests).toHaveLength(2);
  });
  it('"cancel that" in words withdraws the live link, and the conversation goes on', async () => {
    const d = await deployment(); await d.say('put 1 USDC into WETH on Base Sepolia', { ...NOTHING, ...swap() });
    const out = await d.say('hmm, cancel that. and warn me if BTC drops under 50000', { ...NOTHING, ...plan('remove_workflow_step', { target: { step: null, ordinal: null }, scope: 'PROPOSED' }), intentAt: 0, asks: [alert('BTC', '50000')] });
    expect(out.texts[0]).toBe('Cancelled. The previous approval link no longer works.'); expect(out.texts[1]).toMatch(/^If the BTC price is below \$50,000\./); expect(await d.handoffs()).toEqual(['REVOKED']);
    await d.say('what did I ask first?', { ...NOTHING, text: 'A swap.' }); expect(d.requests.at(-1)!.messages[0]!.text).toBe('put 1 USDC into WETH on Base Sepolia');
  });
  it('"cancel that" after Add step drops the steps kept, and says so; with nothing kept there is nothing to cancel', async () => {
    const d = await deployment(), remove = { ...NOTHING, ...plan('remove_workflow_step', { target: { step: null, ordinal: null }, scope: 'PROPOSED' }) }; await d.say('put 1 USDC into WETH on Base Sepolia', { ...NOTHING, ...swap() }); await d.press('add'); expect(await d.handoffs()).toEqual(['REVOKED']);
    expect((await d.say('cancel that', remove)).texts).toEqual(['Cancelled. The previous approval link no longer works.']); expect((await d.say('steps')).texts[0]).toBe('There are no steps yet. Tell me what you want to do.'); expect((await d.say('cancel')).texts).toEqual(['There is no pending strategy. Tell me what you want to do.']);
  });
  it('a part the delivery guard would refuse is replaced alone, and a spent allowance still answers what FloFi reads', async () => {
    const d = await deployment({ FLOFI_CHANNEL_MODEL_BUDGET_HOURLY: '1' }), out = await d.say('warn me if ETH drops under 3000 and explain', { ...NOTHING, asks: [alert('ETH', '3000')], text: `Here it is: ${'a'.repeat(260)}` });
    expect(out.texts[1]).toMatch(/^If the ETH price is below/); expect(out.texts[0]).not.toContain('aaaa'); expect(out.texts[0]).toMatch(/could not|unavailable|try again/i);
    expect((await d.say('what is slippage?')).texts[0]).toMatch(/^Slippage is/); expect((await d.say('make me a plan for all of my savings')).texts[0]).toMatch(/too many requests/); expect(d.requests).toHaveLength(3);
  });
  it('a plan of several steps is one plan: STEPS lists them, a change is of the one named, and the link is of the whole', async () => {
    const d = await deployment(); await d.say('put 1 USDC into WETH on Base Sepolia', { ...NOTHING, ...swap() }); await d.say('then take 1 USDC to Arbitrum Sepolia', { ...NOTHING, ...bridge() });
    expect((await d.say('steps')).texts).toEqual(['Workflow (2 steps):\n1. Swap 1 USDC → WETH · Base Sepolia\n2. Bridge 1 USDC · Base Sepolia → Arbitrum Sepolia']);
    await d.say('make the swap 2', { ...NOTHING, ...plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '2' } }) }); await d.say('cancel the first, keep the second', { ...NOTHING, ...plan('remove_workflow_step', { target: { step: null, ordinal: 'FIRST' }, scope: 'PROPOSED' }) });
    expect(await d.plans()).toEqual(['swap 1', 'swap 1, bridge 1', 'swap 2, bridge 1', 'bridge 1']); expect(await d.handoffs()).toEqual(['REVOKED', 'REVOKED', 'REVOKED', 'PENDING']);
    await d.press('add'); await d.say('swap 3 USDC to WETH on Base Sepolia slippage 50 bps'); await d.say('remove step 1'); expect((await d.plans()).slice(-2)).toEqual(['bridge 1, swap 3', 'swap 3']);
    await d.press('add'); expect((await d.say('link')).links[0]).toMatch(/\/approve#flofi_chs_/); expect((await d.plans()).at(-1)).toBe('swap 3'); expect((await d.handoffs()).filter(status => status === 'PENDING')).toHaveLength(1);
  });
  it('a step that is being signed is never proposed again: not by going on from it, and not by changing or taking out one beside it', async () => {
    const one = await deployment(); await one.say('put 1 USDC into WETH on Base Sepolia', { ...NOTHING, ...swap() }); await one.signs(true);
    const next = (await one.say('then take 1 USDC to Arbitrum Sepolia', { ...NOTHING, ...bridge() })).texts; expect(next).toHaveLength(2); expect(next[0]).toMatch(/^The network is FloFi's reading of the conversation/); expect(next[1]).toContain('its steps are not included again'); expect(await one.plans()).toEqual(['swap 1', 'bridge 1']);
    for (const [text, change] of [['cancel the first, keep the second', plan('remove_workflow_step', { target: { step: null, ordinal: 'FIRST' }, scope: 'PROPOSED' })], ['make the swap 2', plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '2' } })]] as const) {
      const two = await deployment(); await two.say('put 1 USDC into WETH on Base Sepolia', { ...NOTHING, ...swap() }); await two.say('then take 1 USDC to Arbitrum Sepolia', { ...NOTHING, ...bridge() }); await two.signs(false); const before = await two.plans();
      expect((await two.say(text, { ...NOTHING, ...change })).texts, text).toEqual(['That workflow is already in your FloFi signing flow, so it cannot be edited here. Describe a new action to start a separate workflow.']); expect(await two.plans(), text).toEqual(before);
    }
  });
  it('an approval that was refused leaves the whole plan as it was asked for, and no link for a "yes" to be about', async () => {
    const d = await deployment(); await d.say('put 1 USDC into WETH on Base Sepolia', { ...NOTHING, ...swap() }); await d.say('then take 1 USDC to Arbitrum Sepolia', { ...NOTHING, ...bridge() });
    let refused = null, amount = 1; const clear = () => t.db.query(`DELETE FROM mcp_rate_limits WHERE tenant_id = $1`, [d.tenantId]);
    while (!refused && amount < 40) { amount += 1; await t.db.query(`DELETE FROM mcp_rate_limits WHERE tenant_id = $1 AND bucket LIKE 'channel:%'`, [d.tenantId]); const out = await d.say(`make the swap ${amount}`, { ...NOTHING, ...plan('change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: String(amount) } }) }); refused = out.links[0] ? null : out; }
    expect(refused!.texts).toEqual(['Too many approval links in a short time — please wait and try again.']); await clear();
    expect((await d.say('yes', { ...NOTHING, text: 'There is no link yet.' })).texts).toEqual(['There is no link yet.']); await d.say('link'); expect((await d.plans()).at(-1)).toBe(`swap ${amount}, bridge 1`);
  });
  it('the language they asked for outlives the message, a command in another one and a cancelled proposal', async () => {
    const d = await deployment(), language = (asked: 'EN' | 'PT' | 'FOLLOW'): CopilotAgentResult => ({ ...NOTHING, asks: [{ kind: 'LANGUAGE', asked: { language: asked } }] });
    expect((await d.say('me responde em inglês, por favor', language('EN'))).texts).toEqual(['From now on I’ll reply in English.']); expect((await d.say('troca 1 USDC por WETH na Base Sepolia', { ...NOTHING, ...swap() })).texts[0]).toMatch(/^Swap ready/);
    expect((await d.say('etapas')).texts[0]).toMatch(/^Workflow \(1 step\)/); expect((await d.press('cancel')).texts[0]).toMatch(/^Cancelled\./); expect((await d.say('avisa se o ETH cair de 3000', { ...NOTHING, asks: [alert('ETH', '3000')] })).texts[0]).toMatch(/^If the ETH price is below/);
    expect(d.requests.at(-1)).toMatchObject({ replyLanguage: 'EN', languageAsked: true }); expect((await d.say('volta pro português', language('PT'))).texts).toEqual(['A partir de agora, respondo em português.']); expect((await d.say('steps')).texts[0]).toMatch(/^Ainda não há etapas/);
  });
  it('a proposed automation is dropped once, and what is said of it is what a chat can know', async () => {
    const d = await deployment(), drop = (...places: string[]): CopilotAgentResult => { const read = readAutomationCall({ op: 'DISMISS', places }); if (!read.ok) throw new Error(read.detail); return { ...NOTHING, asks: [{ kind: 'AUTOMATIONS', asked: read.call }] }; };
    await d.say('warn me if ETH drops under 3000 or BTC under 50000', { ...NOTHING, asks: [alert('ETH', '3000'), alert('BTC', '50000')] }); const update = textUpdate('forget the first one'), out = await d.post(update, drop('1'));
    expect(out.texts).toEqual(['Proposal dropped.\nIf the ETH price is below $3,000.\nIts link still opens the form. If you already created it, end it on the Automations page.']); expect(out.links[0]).toMatch(/\/app\/automations$/); expect((await d.post(update)).calls).toEqual([]);
    // The one left is the first now.
    expect((await d.say('and that one too', drop('1'))).texts[0]).toContain('If the BTC price is below $50,000.'); expect((await d.say('drop all of them', drop('ALL'), { ...NOTHING, text: 'There is nothing left to drop.' })).texts).toEqual(['There is nothing left to drop.']);
  });
  it('what FloFi read and the person did not write reaches them before the approval, picture or not', async () => {
    const d = await deployment(), out = await d.say('swap 1 USDC to FOOBAR on Base Sepolia', { ...NOTHING, ...swap() }); expect(out.texts[0]).toBe("WETH is FloFi's reading of the conversation, not a token you named. Check it before you apply."); expect(out.texts).toHaveLength(2); expect(out.links[1]).toMatch(/\/approve#flofi_chs_/);
  });
  it('what was left out of a message is said after the picture of what was prepared', async () => {
    const d = await deployment(), out = await d.say('swap one USDC to WETH on Base Sepolia, and separately bridge five', { ...NOTHING, ...swap(), notRun: 1 }); expect(out.links[0]).toMatch(/\/approve#flofi_chs_/); expect(out.texts[1]).toBe('The rest was not done. Ask for it after this.');
  });
});

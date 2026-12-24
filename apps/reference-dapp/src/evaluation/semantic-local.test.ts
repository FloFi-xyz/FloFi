// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001 (P11): the other side of "every message reaches the model". These are the only things a person can send that need none, because each is an action and not a sentence to be
 * understood, or because it may not leave: a button, an exact command, a bare value under FloFi's own question, a key, a private operation, a code. A sentence that only looks like one of them is the model's.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../domain/network-scope';
import { planLines } from './closed-result';
import { scriptedProvider, type Round } from './provider-double.test-harness';
import { openTelegramChat } from './telegram-chat.test-harness';
import { openWebChat, type WebChat } from './web-chat.test-harness';
import { BIA } from './world';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const SWAP: Round = { calls: [['propose_workflow_steps', { language: 'EN', actions: [{ type: 'SWAP', network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '50' }] }]] }, FLOW: Round = { calls: [['start_guided_flow', { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE' }]] };
async function web(rounds: readonly Round[], act: (page: WebChat) => Promise<unknown>) {
  const script = [...rounds], provider = scriptedProvider(() => script.shift() ?? { text: 'Hello.' }), page = await openWebChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch }, language: 'EN', solana: true });
  try { await act(page); return { asked: provider.sent.length, plan: planLines(page.workflow, page.context), authority: [...page.authority], text: page.chat.messages.at(-1)!.text, sent: JSON.stringify(provider.sent) }; } finally { page.close(); }
}
describe('on the web, without a model', () => {
  it.each(['swap 50 USDC to ETH on Base', `send 10 USDC on Base to ${BIA}`, 'Deposit 100 USDC into Kamino'])('an exact command: "%s"', async typed => { const out = await web([], page => page.say(typed)); expect(out.asked).toBe(0); expect(out.plan).toHaveLength(1); expect(out.authority).toEqual([]); });
  it('a button, and exactly the text of one that is on screen', async () => {
    for (const how of ['press', 'say'] as const) { const out = await web([SWAP], async page => { await page.say('I want to swap 50 USDC to ETH on Base'); await page[how]('Review workflow'); }); expect(out.asked, how).toBe(1); expect(out.authority, how).toEqual(['SIMULATE']); }
  });
  it('a bare figure for the question FloFi itself just asked', async () => { const out = await web([FLOW], async page => { await page.say('I want to buy native bitcoin with USDC on Base'); await page.say('20'); }); expect(out.asked).toBe(1); });
  it.each([[`my key is 0x${'a'.repeat(64)}`, 'aaaaaaaa'], ['send 10 USDC privately to Ana', 'privately'], ['ABCD-EFGH-JK23', 'EFGH']])('what may not leave: "%s"', async (typed, secret) => {
    const out = await web([], async page => { await page.say(typed); await page.say('what is slippage?'); }); expect(out.asked).toBe(1); expect(out.sent).not.toContain(secret); expect(out.plan).toEqual([]);
  });
});
describe('a sentence that only looks like one is read by the model', () => {
  it.each(['swap 50 USDC to ETH on Base, please', 'review the workflow for me, would you', 'can you explain why it costs that much', 'show my Guardians', 'quanto eu tenho?', 'where can I get the best yield for USDC?', 'me avisa quando o ETH cair de 3000', 'cancel everything', 'yes', 'no', 'help', 'ajuda', 'obrigado', 'undo that', 'abre um long de SOL com 20 USDC', 'comprar bitcoin com 100 USDC'])('"%s"', async typed => {
    const out = await web([], page => page.say(typed)); expect(out.asked).toBe(1); expect(out.text).toBe('Hello.'); expect(out.plan).toEqual([]);
  });
  it('and so is a figure beside other words, under the same question of FloFi', async () => { const out = await web([FLOW, { text: 'Hello.' }], async page => { await page.say('I want to buy native bitcoin with USDC on Base'); await page.say('hmm, what would 20 get me?'); }); expect(out.asked).toBe(2); });
});
describe('in Telegram', () => {
  const chat = async (messages: readonly string[], rounds: readonly Round[] = []) => { const script = [...rounds], provider = scriptedProvider(() => script.shift() ?? { text: 'Hello.' }), open = openTelegramChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch } }); let text = ''; for (const message of messages) ({ text } = await open.say(message)); return { asked: provider.sent.length, text }; };
  it.each(['HELP', 'NEW', 'STATUS', 'STOP', 'CANCEL', 'swap 50 USDC to ETH on Base'])('a command: "%s"', async typed => { expect((await chat([typed])).asked).toBe(0); });
  it.each(['can you help me with something?', 'what is the status of the world?', 'please stop sending long answers', 'cancela a ideia de ontem', 'swap 50 USDC to ETH on Base, please', 'show my guardians'])('and not a command: "%s"', async typed => { const out = await chat([typed]); expect(out.asked).toBe(1); expect(out.text).toContain('Hello.'); });
});

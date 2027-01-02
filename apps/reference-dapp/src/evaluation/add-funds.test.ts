// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: adding funds asked for in the chat, over the product's own conversation and agent loop with a scripted model. It proves the plumbing and what is left on screen: the
 * funding is a button, what follows it is a step of its own, and neither happens by being asked for. Whether a live model calls the tool is for the paid evaluation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../domain/network-scope';
import { accountLine, planLines } from './closed-result';
import { scriptedProvider, type Round } from './provider-double.test-harness';
import type { Call } from './scenario';
import { openWebChat, PRIVATE } from './web-chat.test-harness';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const funds = (more: Readonly<Record<string, unknown>> = {}): Call => ['add_funds', { op: 'ADD', currency: 'BRL', ...more }];
async function asked(say: string, calls: readonly Call[], options: { readonly funds?: boolean; readonly then?: readonly Round[] } = {}) {
  const rounds: readonly Round[] = [{ calls }, ...options.then ?? []], provider = scriptedProvider((_, at) => rounds[at] ?? { text: '' }), chat = await openWebChat({ provider: { id: 'OPENAI', model: 'scripted', key: 'k', fetch: provider.fetch }, language: 'PT', funds: options.funds ?? true });
  try { const turn = await chat.say(say); return { text: turn.text, cards: chat.chat.accountCards.map(record => accountLine(record.card)), plan: planLines(chat.workflow, chat.context), authority: [...chat.authority], writes: [...chat.writes], sent: JSON.stringify(provider.sent.map(request => request.conversation)), tools: provider.sent.flatMap(request => request.tools) }; }
  finally { chat.close(); }
}
describe('adding funds in the chat', () => {
  it('shows one button with what was said, and starts nothing', async () => {
    for (const [say, call, card] of [
      ['Quero depositar 500 reais.', funds({ amount: '500' }), 'FUNDS 500 ?'],
      ['Quero comprar USDC com PIX.', ['add_funds', { op: 'ADD', method: 'PIX', asset: 'USDC' }], 'FUNDS ? ?'],
      ['Quero adicionar 1.000 reais na Base.', funds({ amount: '1000', network: 'BASE' }), 'FUNDS 1000 base-usdc'],
    ] as const satisfies readonly (readonly [string, Call, string])[]) {
      const done = await asked(say, [call]); expect(done.cards, say).toEqual([card]); expect(done.plan).toEqual([]); expect(done.authority).toEqual([]); expect(done.writes).toEqual([]); expect(done.sent).not.toMatch(PRIVATE);
    }
  });
  it('keeps what follows the deposit apart: the money is never the amount of the step, whatever the model calls it with', async () => {
    const supply = (amount: string | null): Call => ['propose_workflow_steps', { language: 'PT', actions: [{ type: 'SUPPLY', protocol: 'AAVE_V3', network: 'BASE', asset: 'USDC', amount }] }];
    for (const amount of [null, '500']) { const done = await asked('Quero depositar 500 reais e aplicar na Aave.', [funds({ amount: '500' }), supply(amount)], { then: [{ text: 'ok' }] });
      expect(done.cards, String(amount)).toEqual(['FUNDS 500 ?']); expect(done.plan.join(' ')).not.toContain('500'); expect(done.sent, 'the step is there, and its amount is what is missing').toMatch(/Engine result[^"]*(?:quant|valor)/i); expect(done.sent).not.toMatch(/stablecoin de BRL|BRS/); expect(done.authority).toEqual([]); expect(done.writes).toEqual([]); }
    // All of what was bought is not all of what the wallet holds, and a network still to be said changes nothing of it.
    for (const network of ['BASE', null]) { const all = await asked('Compra 500 reais de USDC e aplica tudo na Aave.', [funds({ amount: '500', asset: 'USDC' }), ['propose_workflow_steps', { language: 'PT', actions: [{ type: 'SUPPLY', protocol: 'AAVE_V3', network, asset: 'USDC', amount: null, share: { kind: 'ALL' } }] }]], { then: [{ text: 'ok' }] });
      expect(all.cards).toEqual(['FUNDS 500 ?']); expect(all.plan).toEqual([]); expect(all.sent).not.toMatch(/stablecoin de BRL|BRS/); }
    // The same figure of the token itself is its amount.
    expect((await asked('aplica 500 USDC na Aave na Base', [supply('500')])).plan.join(' ')).toContain('500 USDC');
  });
  it('leaves the next step alone when there is no purchase for it', async () => {
    const done = await asked('Comprar USDC com cartão e aplicar na Aave', [funds({ method: 'CARD', asset: 'USDC' }), ['propose_workflow_steps', { language: 'PT', actions: [{ type: 'SUPPLY', protocol: 'AAVE_V3', network: 'BASE', asset: 'USDC', amount: null }] }]], { then: [{ text: 'ok' }] });
    expect(done.text).toContain('com PIX'); expect(done.cards).toEqual([]); expect(done.plan).toEqual([]);
  });
  it('says what it cannot do, and offers nothing in its place', async () => {
    for (const [say, call, text] of [['Quero comprar USDC com cartão', funds({ method: 'CARD', asset: 'USDC' }), 'com PIX'], ['quero sacar 100 reais no pix', ['add_funds', { op: 'WITHDRAW', amount: '100', currency: 'BRL', method: 'PIX' }], 'ainda não converte']] as const satisfies readonly (readonly [string, Call, string])[]) {
      const done = await asked(say, [call]); expect(done.cards, say).toEqual([]); expect(done.text).toContain(text);
    }
  });
  it('is no tool at all where no provider is on', async () => {
    const done = await asked('Quero depositar 500 reais.', [funds({ amount: '500' })], { funds: false, then: [{ text: 'O FloFi ainda não compra cripto com reais.' }] }); expect(done.cards).toEqual([]); expect(done.tools).not.toContain('add_funds');
  });
});

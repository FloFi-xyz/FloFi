// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-CORRECTIONS (Telegram): what a person sees in the bot — /start with its three buttons and nothing repeated later, the network
 * question as buttons, and the status button of a signed operation. Scripted models (plumbing only); WhatsApp keeps its own greeting and buttons.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CopilotAgentRequest, CopilotAgentResult } from '../../domain/copilot-agent';
import { act, intent } from '../../domain/copilot-session.test-harness';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../../domain/network-scope';
import { workflowCall } from '../../server/copilot-agent';
import { decideTurn, freshState, parseState, type ChannelAgent, type ChannelState, type TurnDecision } from '../core/conversation.ts';
import { statusAction } from '../core/status.ts';
import type { InboundContent } from '../core/types.ts';
import { choicesFitKeyboard, renderSendMessage } from './render.ts';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

beforeAll(() => registerFixtureCatalogs());
afterAll(() => resetNetworkCatalogs());
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));
afterEach(() => setActiveNetworkScope(null));

const START: InboundContent = { kind: 'TEXT', text: 'start', command: true };
function chat(language: 'EN' | 'PT', options: { surface?: 'TELEGRAM' | 'WHATSAPP'; agent?: CopilotAgentResult[]; interpreted?: unknown[] } = {}) {
  const requests: CopilotAgentRequest[] = [], marketReads: unknown[] = [], agentScript = [...options.agent ?? []], script = [...options.interpreted ?? []];
  const agent: ChannelAgent = async request => { requests.push(request); const next = agentScript.shift(); if (!next) throw new Error('unexpected model call'); return next; };
  const interpret = async () => { const next = script.shift(); if (!next) throw new Error('unexpected model call'); return { ok: true as const, intent: next as never }; };
  let state: ChannelState = freshState(language), optedOut = false;
  const turn = async (content: InboundContent): Promise<TurnDecision> => {
    const decided = await decideTurn({ content, state, optedOut, interpret, agent: options.agent ? agent : null, support: 'hello@flofi.test', privacy: 'https://flofi.test/privacy',
      surface: options.surface ?? 'TELEGRAM', market: async (read, previous) => { marketReads.push(read); return previous ?? {}; } });
    state = parseState(JSON.stringify(decided.state), language);
    return decided;
  };
  return { turn, say: (text: string) => turn({ kind: 'TEXT', text }), tap: (id: string) => turn({ kind: 'CHOICE', id, label: id }), requests, marketReads,
    /** Thirty idle minutes: the conversation's state is erased. */ expire: () => { state = freshState('EN'); }, stop: () => { optedOut = true; },
    get state() { return state; } };
}
const texts = (d: TurnDecision) => d.replies.map(reply => reply.text), labels = (d: TurnDecision) => d.replies.at(-1)!.choices.map(choice => choice.label);

describe('Telegram /start', () => {
  it('is the short introduction with three buttons in one row, in the conversation\'s language, every time it is sent', async () => {
    const c = chat('PT'), first = await c.turn(START);
    expect(texts(first)).toEqual([`Oi! Eu monto trocas, envios e alertas em ${5 + whereAvalanche('avalanche').length} redes.\nVocê revisa e assina no FloFi, nunca aqui. Nunca envie sua chave ou frase-semente.\nSuporte: hello@flofi.test`]);
    expect(renderSendMessage({ kind: 'chat', value: '1' }, first.replies[0]!)).toMatchObject({ parse_mode: 'HTML', text: expect.stringMatching(new RegExp(`^<b>Oi! Eu monto trocas, envios e alertas em ${5 + whereAvalanche('avalanche').length} redes\\.</b>\n`)),
      reply_markup: { inline_keyboard: [[{ text: 'Trocar' }, { text: 'Em alta' }, { text: 'Criar alerta' }]] } });
    // "/start" and "/steps" are English words in every language: the conversation stays Portuguese.
    await c.turn({ kind: 'TEXT', text: 'steps', command: true });
    expect(c.state.language).toBe('PT');
    expect(texts(await c.turn(START))).toEqual(texts(first));
    const en = await chat('EN').turn(START);
    expect([texts(en)[0]!.split('\n')[0], labels(en)]).toEqual([`Hi! I set up swaps, transfers and alerts on ${5 + whereAvalanche('avalanche').length} networks.`, ['Swap', 'Trending', 'Create alert']]);
  });
  it('is never repeated before another answer, not even after an idle conversation was erased; after STOP it resumes and introduces', async () => {
    const c = chat('EN');
    expect(texts(await c.say('help'))).toEqual([expect.stringMatching(/^What I can do/)]);
    c.expire();
    expect(texts(await c.say('status')).join('\n')).not.toMatch(/Hi! I set up/);
    c.stop();
    expect(texts(await c.turn(START))).toEqual(['Messages resumed.', expect.stringMatching(/^Hi! I set up/)]);
  });
  it('its buttons leave a private context: what follows is answered as asked, not handed to Cloak', async () => {
    const c = chat('EN', { agent: [] });
    await c.say('make a private payment with Cloak');
    expect(c.state.privateContext).toBe(true);
    const swap = await c.tap('start:swap:en');
    expect([swap.outcome, c.state.privateContext]).toEqual(['START_SWAP', false]);
    await c.say('make a private payment with Cloak');
    await c.tap('start:trending:en');
    expect([c.marketReads.length, c.state.privateContext]).toEqual([1, false]);
  });
  it('WhatsApp keeps its own first-contact message and no start buttons', async () => {
    const d = await chat('EN', { surface: 'WHATSAPP' }).say('help');
    expect(texts(d)).toEqual([expect.stringMatching(/^FloFi \(automated assistant\)/), expect.stringMatching(/^What I can do/)]);
    expect(d.replies.flatMap(reply => reply.choices)).toEqual([]);
  });
  it('its buttons answer in the message\'s language even after the state was erased, without a model call, and the question stays in the conversation', async () => {
    const c = chat('PT', { agent: [{ ok: true, text: 'Certo.', intent: null, lifecycle: null }] });
    const start = await c.turn(START), [swap, trending, alert] = start.replies[0]!.choices.map(choice => choice.id) as [string, string, string];
    c.expire();
    expect(texts(await c.tap(swap))).toEqual(['Quanto e quais tokens? Por exemplo: “trocar 0,1 USDC por ETH”.']);
    expect(texts(await c.tap(alert))).toEqual(['Qual token e a que preço? Por exemplo: “me avise quando ETH cair abaixo de $2.000”.']);
    expect(c.requests).toHaveLength(0);
    await c.say('btc, 90 mil');
    expect(c.requests[0]!.messages.map(message => message.text)).toEqual(['Trocar', expect.stringMatching(/^Quanto e quais tokens/), 'Criar alerta', expect.stringMatching(/^Qual token/), 'btc, 90 mil']);
    // "Trending" is FloFi's own market question: answered from its market source, never by the model.
    const market = await c.tap(trending);
    expect(c.requests).toHaveLength(1);
    expect(c.marketReads).toEqual([expect.objectContaining({ kind: 'DISCOVER' })]);
    expect([market.action, c.state.language]).toEqual(['REPLY', 'PT']);
    const en = chat('PT');
    await en.tap('start:trending:en');
    expect([en.marketReads, en.state.language]).toEqual([c.marketReads, 'EN']);
  });
});

describe('Telegram network question', () => {
  const swap = (fields: Record<string, unknown> = {}) => intent.action(act.swap({ inputAsset: 'USDC', outputAsset: 'ETH', amount: '0.1', ...fields }), 'PT');
  it('restates the swap in one line with every network that has both tokens as a button (no Solana for ETH, no Robinhood Chain for USDC), and a tap proposes on that network', async () => {
    // The model is called once: FloFi's own question is not sent back to be reworded.
    const c = chat('PT', { agent: [{ ok: true, text: '', intent: swap(), lifecycle: null }] }), asked = await c.say('trocar 0.1 usdc para eth');
    expect(texts(asked)).toEqual(['Trocar 0,1 USDC por ETH. Em qual rede?']);
    // BUILD-FLOFI-PRODUCT-FIX-010 (P11): a tap on a network without one of the tokens was refused afterwards.
    expect(labels(asked)).toEqual(['Base', 'Arbitrum One', 'Ethereum']);
    expect(choicesFitKeyboard(asked.replies[0]!.choices)).toBe(true);
    expect(c.requests).toHaveLength(1);
    const chosen = await c.tap(asked.replies[0]!.choices[0]!.id);
    expect(chosen).toMatchObject({ action: 'PROPOSE' });
    expect(JSON.stringify(chosen.command)).toMatch(/0\.1/);
  });
  it('says nothing the person did not write: without an amount FloFi asks for it as before', async () => {
    const asked = await chat('PT', { interpreted: [swap({ amount: null })] }).say('trocar usdc para eth');
    expect(texts(asked).join('\n')).not.toMatch(/Trocar .* por ETH\. Em qual rede/);
  });
  it('when the model asks "which network?" itself, the networks it named, or those FloFi can use, become buttons; any other question gets none', async () => {
    const ask = async (text: string, request: string) => labels(await chat('PT', { agent: [{ ok: true, text, intent: null, lifecycle: null }] }).say(request));
    expect(await ask('Beleza. Em qual rede?', '0.1 usdc para eth')).toEqual(['Base', 'Arbitrum One', 'Ethereum', 'Robinhood Chain', ...whereAvalanche('Avalanche')]);
    expect(await ask('Você quer na Base ou na Arbitrum? Qual rede?', '0.1 usdc para eth')).toEqual(['Base', 'Arbitrum One']);
    expect(await ask('Quanto você quer trocar?', '0.1 usdc para eth')).toEqual([]);
    expect(await ask('A rede cobra uma taxa.', 'o que é gas?')).toEqual([]);
    // A yes or no question names one network; Solana is offered neither for ETH nor for a 0x address.
    expect(await ask('Quer trocar na rede Base?', 'trocar 0.1 usdc para eth')).toEqual([]);
    expect(await ask('Em qual rede: Base, Arbitrum ou Solana?', '0.1 usdc para eth')).toEqual(['Base', 'Arbitrum One']);
    expect(await ask('Em qual rede?', `enviar 10 usdc para 0x${'a1'.repeat(20)}`)).not.toContain('Solana');
  });
  it('closing an unfinished request says that a proposal already prepared is still there', async () => {
    // With the agent the model names what ends (`remove_workflow_step`); without it FloFi reads the sentence.
    const dropped = workflowCall('remove_workflow_step', JSON.stringify({ language: 'PT', target: { step: null, ordinal: null }, scope: null, all: false }), null), said = (intent: unknown): CopilotAgentResult => ({ ok: true, text: '', intent, lifecycle: null });
    if (!dropped?.ok || dropped.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(dropped));
    for (const [c, first] of [[chat('PT', { agent: [said(swap()), said(swap({ amount: '0.2' })), said(dropped.terminal.intent)] }), 'Certo, descartei esse pedido.'], [chat('PT', { interpreted: [swap(), swap({ amount: '0.2' })] }), 'Descartei o pedido pendente.']] as const) {
      await c.tap((await c.say('trocar 0.1 usdc para eth')).replies[0]!.choices[0]!.id);
      expect(c.state.pending).toBeTruthy();
      await c.say('trocar 0.2 usdc para eth');
      expect(texts(await c.say('pode cancelar o pedido'))).toEqual([`${first}\nA proposta que eu já tinha preparado não mudou. Para cancelá-la, responda CANCELAR.`]);
      expect(c.state.pending).toBeTruthy();
    }
  });
});

describe('Telegram status button', () => {
  it('names its approval, so it asks for that one even after the state was erased, and changes nothing', async () => {
    const c = chat('EN'), id = `apr_${'a'.repeat(26)}`;
    c.expire();
    expect(await c.tap(statusAction(id))).toMatchObject({ action: 'STATUS', statusOf: id, replies: [] });
    expect(statusAction(id).length).toBeLessThanOrEqual(64);
    expect(await c.tap('act:status:apr_x')).not.toMatchObject({ action: 'STATUS' });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12, P1 §6): a Batch Payment authored and edited in the chat with the account's Saved Recipients,
 * always on the SAME Batch Payment card. Driven through the real conversation engine, exact grammar, editor and the committed official catalog
 * fixtures with scripted model answers (no model, provider, wallet or network is reached; nothing is simulated, signed or executed).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BATCH_PAYMENT_ACTION } from '@defi-workflow-engine/workflow-contracts';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { setActiveNetworkScope } from './network-scope';
import { registerFixtureCatalogs, resetNetworkCatalogs } from './intelligence/intelligence.test-harness';
import type { SavedRecipient } from './saved-recipients';
import type { AgentTyped } from './agent-typed';
import { replyLanguage as conversationReplyLanguage, restoredConversationLanguage, type ConversationLanguageState } from './conversation-language';
import { startTurn, finishAgentTurn, emptyConversation, rebindCopilot, restorableCopilot, restoredCopilot, snapshotOf, type CopilotRequestV2, type CopilotResultV2 } from './copilot-conversation';

beforeAll(registerFixtureCatalogs);
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
beforeEach(() => setActiveNetworkScope('PUBLIC_MAINNET'));

const CAIO = '0x52908400098527886e0f7030069857d2e4169ee7', DAYANE = '0x3333333333333333333333333333333333333333';
const PEDRO = '0x4444444444444444444444444444444444444444', TYPED = '0x5555555555555555555555555555555555555555';
const SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq', UNSAVED_SOL = '2CERLkG39Jq8zc8FaVkmHjkpsptwQVFMwzvWQgdtmCzb';
const saved = (label: string, address: string, ecosystem: 'EVM' | 'SOLANA', id: string): SavedRecipient =>
  ({ id: `rcp_${id.padEnd(26, 'a')}`, label, address, ecosystem, createdAt: '2026-11-15T12:00:00.000Z', updatedAt: '2026-11-15T12:00:00.000Z' });
const BOOK = [saved('Caio', CAIO, 'EVM', 'b'), saved('Dayane', DAYANE, 'EVM', 'c'), saved('Pedro', PEDRO, 'EVM', 'd')];
const session = (language: 'EN' | 'PT' = 'PT', recipients: readonly SavedRecipient[] = BOOK) => {
  const s = new CopilotSession(); s.walletChainId = 'eip155:8453'; s.interfaceLanguage = language; s.recipients = recipients; return s;
};
const base = (amount: string, recipient: string | null = null, network: string | null = 'BASE', asset = 'USDC') => act.transfer({ network, asset, amount, recipient });
/** The scripted model: records what left for it, answers `answer`. */
function model(answer: Record<string, unknown>, sent: string[]): (request: CopilotRequestV2) => CopilotResultV2 {
  return request => { sent.push(JSON.stringify(request)); return { ok: true, intent: answer }; };
}
const batchOf = (s: CopilotSession) => s.workflow.nodes.filter(node => node.actionType === BATCH_PAYMENT_ACTION);

describe('R09–R12 journey: one Batch Payment card built and edited in the chat with saved recipients', () => {
  it('"Envie 20 USDC para Caio e 30 USDC para Dayane pela Base." then "Adicione mais 10 USDC para Pedro." — the same card, 3 recipients, 60 USDC', () => {
    const s = session(), sent: string[] = [];
    const created = s.say('Envie 20 USDC para Caio e 30 USDC para Dayane pela Base.', model(intent.composition([base('20'), base('30')], 'PT'), sent))!;
    expect(created).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_BATCH_PAYMENT', input: { network: 'Base', asset: 'USDC',
      payments: [{ recipient: CAIO, amount: '20' }, { recipient: DAYANE, amount: '30' }] } } });
    // Neither a saved name nor its address ever left for the model.
    expect(sent.join(' ')).not.toMatch(/Caio|Dayane|0x5290|0x3333/i);
    expect(created.text).toContain(`1. 20 USDC → Caio · ${CAIO}`);
    s.apply();
    expect(batchOf(s)).toHaveLength(1);
    const card = batchOf(s)[0]!.nodeId;
    // The addition is resolved locally (no model call: the harness throws on one) and edits the SAME card.
    const added = s.say('Adicione mais 10 USDC para Pedro.')!;
    expect(added).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_BATCH_PAYMENT', nodeId: card, input: { network: 'Base', asset: 'USDC',
      payments: [{ recipient: CAIO, amount: '20' }, { recipient: DAYANE, amount: '30' }, { recipient: PEDRO, amount: '10' }] } } });
    expect(added.text).toMatch(/^Pedro foi adicionado\. Agora são 3 destinatários e um total de 60 USDC\./);
    s.apply();
    expect(batchOf(s)).toHaveLength(1);
    expect(batchOf(s)[0]!.nodeId).toBe(card);
  });
});

/** A saved two-payment batch (Caio 20, Dayane 30 on Base), applied: the card later edits target. */
function withBatch(language: 'EN' | 'PT' = 'PT', recipients: readonly SavedRecipient[] = BOOK) {
  const s = session(language, recipients);
  s.say(language === 'PT' ? 'Envie 20 USDC para Caio e 30 USDC para Dayane pela Base.' : 'Send 20 USDC to Caio and 30 USDC to Dayane on Base',
    model(intent.composition([base('20'), base('30')], language), []));
  s.apply();
  return { s, card: batchOf(s)[0]!.nodeId };
}
const payments = (reply: { command?: unknown } | null) => (reply?.command as { input: { payments: unknown } } | undefined)?.input.payments;

describe('R09–R12: creating one Batch Payment from saved names and addresses', () => {
  it('one amount for several recipients ("10 USDC para Caio e Pedro"): one payment each, whether the interpretation read one send or two', () => {
    for (const sends of [[base('10'), base('10')]]) {
      const s = session();
      const reply = s.say('Envie 10 USDC para Caio e Pedro na Base', model(intent.composition(sends, 'PT'), []))!;
      expect(reply, JSON.stringify(sends)).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_BATCH_PAYMENT' } });
      expect(payments(reply)).toEqual([{ recipient: CAIO, amount: '10' }, { recipient: PEDRO, amount: '10' }]);
    }
    // The interpretation's single action (not a composition) is the same request.
    const single = session().say('Envie 10 USDC para Caio e Pedro na Base', model(intent.action(base('10'), 'PT'), []))!;
    expect(payments(single)).toEqual([{ recipient: CAIO, amount: '10' }, { recipient: PEDRO, amount: '10' }]);
  });
  it('explicit addresses mix with saved names, each in the person\'s order; English works the same way', () => {
    const reply = session().say(`Envie 20 USDC para Caio e 30 USDC para ${TYPED} na Base`, model(intent.composition([base('20'), base('30', TYPED)], 'PT'), []))!;
    expect(payments(reply)).toEqual([{ recipient: CAIO, amount: '20' }, { recipient: TYPED, amount: '30' }]);
    const en = session('EN').say(`Send 5 USDC to Dayane, 7 USDC to ${TYPED} and 9 USDC to Pedro on Base`,
      model(intent.composition([base('5'), base('7', TYPED), base('9')]), []))!;
    expect(payments(en)).toEqual([{ recipient: DAYANE, amount: '5' }, { recipient: TYPED, amount: '7' }, { recipient: PEDRO, amount: '9' }]);
    expect(en.text).toContain(`1. 5 USDC → Dayane · ${DAYANE} 2. 7 USDC → ${TYPED} 3. 9 USDC → Pedro · ${PEDRO}`);
  });
  it('never invents an address: a recipient the interpretation wrote for a name, or a swapped amount, prepares nothing and FloFi asks', () => {
    for (const sends of [[base('20', '0x9999999999999999999999999999999999999999'), base('30')], [base('30'), base('20')]]) {
      const s = session();
      const reply = s.say('Envie 20 USDC para Caio e 30 USDC para Dayane pela Base.', model(intent.composition(sends, 'PT'), []))!;
      expect(reply.kind, JSON.stringify(sends)).toBe('CLARIFICATION');
      expect(reply.command).toBeUndefined(); expect(s.pending).toBeNull();
      expect(reply.text).toContain('Sua mensagem associa: 1. 20 USDC → Caio; 2. 30 USDC → Dayane.');
    }
  });
  it('several saved matches ask which one (the existing buttons, sent verbatim); the answer prepares the batch without the model', () => {
    const company = [...BOOK, saved('Carteira da empresa Base', TYPED, 'EVM', 'e'), saved('Carteira da empresa Arbitrum', '0x6666666666666666666666666666666666666666', 'EVM', 'f')];
    const s = session('PT', company);
    const asked = s.say('Envie 20 USDC para Caio e 30 USDC para carteira da empresa na Base', model(intent.composition([base('20'), base('30')], 'PT'), []))!;
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', options: ['Carteira da empresa Base', 'Carteira da empresa Arbitrum'], verbatimOptions: true });
    expect(asked.text).toBe('Qual destinatário salvo você quer usar: “Carteira da empresa Base” ou “Carteira da empresa Arbitrum”?');
    const picked = s.say('Carteira da empresa Base')!;
    expect(picked).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_BATCH_PAYMENT' } });
    expect(payments(picked)).toEqual([{ recipient: CAIO, amount: '20' }, { recipient: TYPED, amount: '30' }]);
  });
  it('a name that is not saved asks for a valid address; an invalid one is asked again ("Informe um endereço válido."), a valid one completes the batch', () => {
    const s = session();
    const asked = s.say('Envie 20 USDC para Caio e 30 USDC para Joana na Base', model(intent.composition([base('20'), base('30')], 'PT'), []))!;
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', text: 'Não encontrei “Joana” nos seus destinatários salvos. Informe o endereço completo de Joana.' });
    expect(asked.command).toBeUndefined();
    expect(s.say('0x123')).toMatchObject({ kind: 'CLARIFICATION', text: 'Informe um endereço válido.' });
    const done = s.say(TYPED)!;
    expect(done).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_BATCH_PAYMENT' } });
    expect(payments(done)).toEqual([{ recipient: CAIO, amount: '20' }, { recipient: TYPED, amount: '30' }]);
  });
  it('network-compatible resolution: a saved Solana address in a Base batch is refused with the reason (nothing prepared)', () => {
    const s = session('PT', [...BOOK, saved('Minha Solana', SOL, 'SOLANA', 'g')]);
    const reply = s.say('Envie 20 USDC para Caio e 5 USDC para Minha Solana na Base', model(intent.composition([base('20'), base('5')], 'PT'), []))!;
    expect(reply.kind).toBe('UNSUPPORTED'); expect(s.pending).toBeNull();
    expect(reply.text).toMatch(/^“Minha Solana” é um endereço Solana, e a Base precisa de um endereço EVM\./);
  });
  it('an amount with two readings ("1.000") is asked about before anything is paired', () => {
    const s = session();
    const asked = s.say('Envie 1.000 USDC para Caio e 20 USDC para Dayane na Base', model(intent.composition([base('1000'), base('20')], 'PT'), []))!;
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', options: ['1', '1000'] });
    expect(payments(s.say('1000'))).toEqual([{ recipient: CAIO, amount: '1000' }, { recipient: DAYANE, amount: '20' }]);
  });
  it('a saved name written twice is refused, never merged', () => {
    const reply = session().say('Envie 20 USDC para Caio e 30 USDC para Caio na Base', model(intent.composition([base('20'), base('30')], 'PT'), []))!;
    expect(reply.kind).toBe('UNSUPPORTED');
    expect(reply.text).toMatch(/^Caio aparece mais de uma vez\./);
  });
});

describe('R09–R12: editing the same Batch Payment card in the chat (no model call: the harness throws on one)', () => {
  it('changes one recipient\'s amount: "mude o Caio para 25" (before → after, the new total)', () => {
    const { s, card } = withBatch();
    const reply = s.say('mude o Caio para 25')!;
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_BATCH_PAYMENT', nodeId: card } });
    expect(payments(reply)).toEqual([{ recipient: CAIO, amount: '25' }, { recipient: DAYANE, amount: '30' }]);
    expect(reply.text).toMatch(/^Caio: 20 → 25 USDC\. Agora são 2 destinatários e um total de 55 USDC\./);
    const en = withBatch('EN');
    expect(en.s.say('change Dayane\'s amount to 12.5 USDC')!.text).toMatch(/^Dayane: 30 → 12\.5 USDC\. Now there are 2 recipients and a total of 32\.5 USDC\./);
  });
  it('removes and replaces a recipient on the same card', () => {
    const { s, card } = withBatch();
    s.say('Adicione mais 10 USDC para Pedro.'); s.apply();
    const removed = s.say('remova a Dayane')!;
    expect(removed).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_BATCH_PAYMENT', nodeId: card } });
    expect(payments(removed)).toEqual([{ recipient: CAIO, amount: '20' }, { recipient: PEDRO, amount: '10' }]);
    expect(removed.text).toMatch(/^Removi Dayane do pagamento\. Agora são 2 destinatários e um total de 30 USDC\./);
    s.dismiss();
    const replaced = s.say(`troque Dayane por ${TYPED}`)!;
    expect(payments(replaced)).toEqual([{ recipient: CAIO, amount: '20' }, { recipient: TYPED, amount: '30' }, { recipient: PEDRO, amount: '10' }]);
    expect(replaced.text).toMatch(/^Troquei Dayane por 0x5555…5555\./);
  });
  it('one amount for several recipients, several saved names and an address in one addition', () => {
    const { s } = withBatch('EN');
    const reply = s.say(`add 4 USDC for Pedro and ${TYPED}`)!;
    expect(payments(reply)).toEqual([{ recipient: CAIO, amount: '20' }, { recipient: DAYANE, amount: '30' }, { recipient: PEDRO, amount: '4' }, { recipient: TYPED, amount: '4' }]);
    expect(reply.text).toMatch(/^Pedro and 0x5555…5555 were added\. Now there are 4 recipients and a total of 58 USDC\./);
  });
  it('asks which saved recipient, or for the address of a name that is not saved, then edits the card', () => {
    const company = [...BOOK, saved('Carteira da empresa Base', TYPED, 'EVM', 'e'), saved('Carteira da empresa Arbitrum', '0x6666666666666666666666666666666666666666', 'EVM', 'f')];
    const { s, card } = withBatch('PT', company);
    const asked = s.say('adicione 10 USDC para carteira da empresa')!;
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', options: ['Carteira da empresa Base', 'Carteira da empresa Arbitrum'], verbatimOptions: true });
    const picked = s.say('Carteira da empresa Base')!;
    expect(picked).toMatchObject({ kind: 'PROPOSAL', command: { type: 'SET_BATCH_PAYMENT', nodeId: card } });
    expect(payments(picked)).toEqual([{ recipient: CAIO, amount: '20' }, { recipient: DAYANE, amount: '30' }, { recipient: TYPED, amount: '10' }]);
    s.dismiss();
    expect(s.say('adicione 3 USDC para Joana')).toMatchObject({ kind: 'CLARIFICATION', text: 'Não encontrei “Joana” nos seus destinatários salvos. Informe o endereço completo de Joana.' });
    expect(s.say('0xabc')).toMatchObject({ kind: 'CLARIFICATION', text: 'Informe um endereço válido.' });
    const typed = s.say('0x7777777777777777777777777777777777777777')!;
    expect(payments(typed)).toEqual([{ recipient: CAIO, amount: '20' }, { recipient: DAYANE, amount: '30' }, { recipient: '0x7777777777777777777777777777777777777777', amount: '3' }]);
  });
  it('refuses what a Batch Payment cannot do, with the reason: another asset or network, a recipient already in it, a Solana address, the person\'s own wallet', () => {
    const { s } = withBatch('PT', [...BOOK, saved('Minha Solana', SOL, 'SOLANA', 'g')]);
    const cases: readonly (readonly [string, RegExp])[] = [
      ['adicione 10 ETH para Pedro', /^Este pagamento em lote paga USDC: todos os destinatários recebem o mesmo ativo\. Nada mudou\./],
      ['adicione 10 USDC para Pedro na Arbitrum', /^Este pagamento em lote está na Base: todos os pagamentos usam a mesma rede\. Nada mudou\./],
      ['adicione 10 USDC para Caio', /^Caio já está neste pagamento\./],
      ['adicione 10 USDC para Minha Solana', /^“Minha Solana” é um endereço Solana, e a Base precisa de um endereço EVM\./],
      ['adicione 10 USDC para mim', /^Um pagamento em lote precisa do endereço de cada destinatário/],
      [`adicione 10 USDC para ${UNSAVED_SOL}`, /^Informe um endereço válido\./],
    ];
    for (const [request, message] of cases) {
      const reply = s.say(request)!;
      expect(reply.kind, request).toBe('UNSUPPORTED');
      expect(reply.text, request).toMatch(message);
      expect(s.pending, request).toBeNull();
    }
    // Removing all but one recipient is the card's own refusal (a Batch Payment pays at least two).
    expect(s.say('remova a Dayane')!.text).toMatch(/pelo menos 2 destinatários/);
  });
  it('words that are not this payment\'s recipients are read as before (the interpretation decides)', () => {
    const { s } = withBatch();
    // "mude o valor do swap para 25" names a step kind: since A03 the step-reference resolver answers it locally (no swap here), never as a batch edit.
    for (const request of ['remova o segundo passo', 'troque 1 ETH por USDC na Base']) expect(() => s.say(request), request).toThrow('unexpected model call');
    // Without a Batch Payment in the workflow an "add" is not an edit either.
    expect(() => session().say('Adicione mais 10 USDC para Pedro.')).toThrow('unexpected model call');
  });
  it('saved names and addresses never leave for the model in a later turn (FloFi\'s own messages included)', () => {
    const { s } = withBatch();
    s.say('Adicione mais 10 USDC para Pedro.'); s.apply();
    s.say('mude o Caio para 25'); s.apply();
    const sent: string[] = [];
    s.say('o que esse fluxo faz?', model(intent.question('WORKFLOW_OVERVIEW', null, 'PT'), sent));
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/Caio|Dayane|Pedro|0x5290|0x3333|0x4444/i);
  });
});

describe('web agent batch grounding', () => {
  const book = [BOOK[1]!, saved('Alrimar', CAIO, 'EVM', 'b'), BOOK[2]!];
  const request = 'envia 0.1 usdc para Alrimar e Dayane';
  const actions = (amount = '0.1', network: string | null = 'ARBITRUM') => intent.composition([base(amount, null, network), base(amount, null, network)], 'PT');
  function turn(s: CopilotSession, text: string, answer: string | Record<string, unknown>, typed?: AgentTyped) {
    const env = { ...s.env(), agent: true }, start = startTurn(s.state, text, env);
    if (start.kind === 'LOCAL') { s.state = start.next; return { reply: start.reply, messages: [] }; }
    const result = finishAgentTurn(start.turn, { ok: true, lifecycle: null, text: typeof answer === 'string' ? answer : '',
      intent: typeof answer === 'string' ? null : answer, ...typed ? { typed } : {} }, env);
    s.state = result.next;
    return { reply: result.reply, messages: start.agentRequest!.messages };
  }
  const expected = (amount = '0.1') => [{ recipient: CAIO, amount }, { recipient: DAYANE, amount }];
  it('distinguishes protected contacts in agent history without exposing labels, ids or addresses', () => {
    const s = session('PT', book);
    const first = turn(s, request, 'Em qual rede?').messages[0]!.text;
    const history = turn(s, 'Arbitrum', actions()).messages;
    expect(history[0]?.text).toBe(first);
    expect(JSON.stringify(history)).not.toMatch(/Alrimar|Dayane|rcp_|0x/i);
    expect(new Set(first.match(/\[[^\]]+\]/g)).size).toBe(2);
  });
  it.each(['Arbitrum.', 'os dois na Arbitrum', 'both on Arbitrum'])('keeps the original words through a free-text question and %s', answer => {
    const s = session('PT', book);
    turn(s, request, 'Em qual rede?');
    const { reply } = turn(s, answer, actions());
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_BATCH_PAYMENT', input: { network: 'Arbitrum One', asset: 'USDC', payments: expected() } } });
    expect(reply.text).toContain('Alrimar'); expect(reply.text).toContain('Dayane');
  });
  it('keeps the original recipients across successive free-text clarifications', () => {
    const s = session('PT', book);
    turn(s, request, 'Em qual rede?');
    turn(s, 'Arbitrum', 'Qual dos dois?');
    expect(payments(turn(s, 'os dois', actions()).reply)).toEqual(expected());
  });
  it('does not silently fall back to a shorter contact after a deletion', () => {
    const s = session('PT', [...book, saved('Alrimar Silva', TYPED, 'EVM', 'f')]);
    turn(s, request.replace('Alrimar', 'Alrimar Silva'), 'Em qual rede?');
    s.recipients = book;
    expect(turn(s, 'Arbitrum', actions()).reply.command).toBeUndefined();
  });
  it('does not multiply a total when adding recipients or replace a conflicting per-person answer', () => {
    const { s } = withBatch('PT', [...BOOK, saved('Maria', TYPED, 'EVM', 'f')]);
    expect(s.say('Adiciona 10 USDC no total para Pedro e Maria')?.kind).toBe('CLARIFICATION');
    const total = session('PT', book);
    turn(total, 'Envia 10 USDC no total para Alrimar e Dayane na Arbitrum', actions('10'));
    expect(turn(total, 'Envia 6 USDC para cada um.', actions('5')).reply.command).toBeUndefined();
  });
  it('fills one missing network across the whole engine draft', () => {
    const s = session('PT', book);
    expect(turn(s, request, actions('0.1', null)).reply.kind).toBe('CLARIFICATION');
    expect(payments(turn(s, 'arbitrum', 'unexpected model call').reply)).toEqual(expected());
  });
  it('preserves both contacts with a network before the list or after it', () => {
    for (const text of ['envia 0.1 USDC na arbitrum para Alrimar e Dayane', request + ' na Arbitrum.'])
      expect(payments(turn(session('PT', book), text, actions()).reply), text).toEqual(expected());
  });
  it.each(['Os dois.', 'Both.'])('confirms both named recipients with %s', answer => {
    const s = session('PT', book);
    turn(s, request + ' na Arbitrum', 'Qual dos dois?');
    expect(payments(turn(s, answer, actions()).reply)).toEqual(expected());
  });
  it('handles a stated per-person amount, an exact equal split and an ambiguous total separately', () => {
    const s = session('PT', book);
    turn(s, request + ' na Arbitrum', 'Quanto por pessoa?');
    expect(payments(turn(s, 'Envia 5 USDC para cada um.', actions('5')).reply)).toEqual(expected('5'));
    const split = 'Divida 10 USDC igualmente entre Alrimar e Dayane na Arbitrum.';
    expect(payments(turn(session('PT', book), split, actions('5')).reply)).toEqual(expected('5'));
    expect(turn(session('PT', book), split, actions('10')).reply.kind).toBe('CLARIFICATION');
    const total = session('PT', book);
    expect(turn(total, 'Envia 10 USDC no total para Alrimar e Dayane na Arbitrum', actions('10')).reply.kind).toBe('CLARIFICATION');
    expect(payments(turn(total, 'Envia 5 USDC para cada um.', actions('5')).reply)).toEqual(expected('5'));
  });
  it('applies each to the current card and preserves an unrelated single transfer', () => {
    const { s, card } = withBatch();
    const update = turn(s, 'Envia 5 USDC para cada um.', actions('5', 'BASE')).reply;
    expect(update.command).toMatchObject({ type: 'SET_BATCH_PAYMENT', nodeId: card, input: { payments: expected('5') } });
    const another = session('PT', book);
    turn(another, request, 'Em qual rede?');
    // BUILD-FLOFI-AI-ORCHESTRATION-001: the agent types whose wallet it is, by the number the contact has in the request; a name in the sentence chooses nobody.
    const number = book.findIndex(contact => contact.label === 'Pedro') + 1; expect(number).toBeGreaterThan(0);
    expect(turn(another, 'Envie 1 USDC na Base para Pedro', intent.action(base('1'), 'PT'), { steps: [{ recipientRef: `#${number}` }] }).reply.command)
      .toMatchObject({ type: 'ADD_RH_TRANSFER', input: { recipient: PEDRO } });
  });
  it('does not silently retarget a saved name between turns or leak it after rename', () => {
    const s = session('PT', book);
    turn(s, request, 'Em qual rede?');
    s.recipients = [book[0]!, { ...book[1]!, label: 'New name' }, saved('Alrimar', TYPED, 'EVM', 'f')];
    const changed = turn(s, 'Arbitrum', actions());
    expect(changed.reply.command).toBeUndefined();
    expect(JSON.stringify(changed.messages)).not.toMatch(/Alrimar|Dayane|New name/i);
    s.recipients = [book[0]!, { ...book[1]!, label: 'New name' }];
    expect(JSON.stringify(turn(s, 'ok', 'ok').messages)).not.toMatch(/Alrimar|Dayane|New name/i);
  });
  it('edits positions on the same batch proposal', () => {
    const { s } = withBatch();
    s.say('Adiciona 5 USDC para Pedro'); s.apply();
    expect(payments(s.say('Muda o valor do segundo para 10 USDC.'))).toEqual([{ recipient: CAIO, amount: '20' }, { recipient: DAYANE, amount: '10' }, { recipient: PEDRO, amount: '5' }]);
    expect(payments(s.say('Remove o primeiro destinatário.'))).toEqual([{ recipient: DAYANE, amount: '10' }, { recipient: PEDRO, amount: '5' }]);
  });
});

/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P08): the exact production reproduction across a reopened conversation. "enviar 0.1 usdc para alrimar e dayane" → the
 * agent asks for the network in free text (no engine draft: the request is held) → the conversation is closed and reopened (its kept state is
 * written, read back and rebound) → "arbitrum" prepares the two-recipient Batch Payment, in Portuguese, without asking again. Before the fix the
 * held request was never kept, so "arbitrum" reached the model as a new, unrelated message.
 */
describe('P08: a reopened conversation resumes its pending Batch Payment', () => {
  const book = [saved('Dayane', DAYANE, 'EVM', 'c'), saved('Alrimar', CAIO, 'EVM', 'b')];
  const request = 'enviar 0.1 usdc para alrimar e dayane';
  const actions = () => intent.composition([base('0.1', null, 'ARBITRUM'), base('0.1', null, 'ARBITRUM')], 'PT');
  function turn(s: CopilotSession, text: string, answer: string | Record<string, unknown>, spoken: ConversationLanguageState = null) {
    // As the chat does: the turn's language from the person's conversation language (restored with a reopened conversation), else the interface's.
    const replyLanguage = conversationReplyLanguage(text, s.interfaceLanguage ?? 'EN', spoken).language;
    const env = { ...s.env(), agent: true, replyLanguage }, start = startTurn(s.state, text, env);
    if (start.kind === 'LOCAL') { s.state = start.next; return { reply: start.reply, sent: '' }; }
    const result = finishAgentTurn(start.turn, { ok: true, lifecycle: null, text: typeof answer === 'string' ? answer : '', intent: typeof answer === 'string' ? null : answer }, env);
    s.state = result.next;
    return { reply: result.reply, sent: JSON.stringify(start.agentRequest ?? start.request) };
  }
  /** Close and reopen: the kept question as the server stores it (plain JSON), read back into an empty engine state and bound to this page. */
  function reopen(s: CopilotSession, recipients: readonly SavedRecipient[] = book) {
    const kept = restorableCopilot(s.state, book);
    expect(kept).not.toBeNull();
    const stored = JSON.parse(JSON.stringify(kept)) as unknown;
    expect(JSON.stringify(stored)).not.toMatch(/0x5290|0x3333/i);
    const read = restoredCopilot(stored)!;
    s.state = read.state;
    return { read, rebound: rebindCopilot(s.state, read.bound, snapshotOf({ ...s.env(), agent: true }), { ids: read.recipientIds, recipients }) };
  }

  it('"arbitrum" after reopening prepares the batch for Alrimar and Dayane (0.1 USDC each, 0.2 total) on Arbitrum One, in Portuguese', () => {
    const s = session('EN', book);
    turn(s, request, 'Em qual rede você quer enviar?');
    const { rebound } = reopen(s);
    expect(rebound).not.toBeNull();
    s.state = rebound!;
    // The reopened conversation's language comes from its own messages (the interface is English here).
    const spoken = restoredConversationLanguage([request]);
    expect(spoken).toEqual({ language: 'PT', chosen: false });
    const { reply, sent } = turn(s, 'arbitrum', actions(), spoken);
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_BATCH_PAYMENT', input: { network: 'Arbitrum One', asset: 'USDC',
      payments: [{ recipient: CAIO, amount: '0.1' }, { recipient: DAYANE, amount: '0.1' }] } } });
    expect(reply.text).toContain('Alrimar'); expect(reply.text).toContain('Dayane');
    expect(reply.text).toMatch(/Pagamento em lote|destinatários|Interpretado/);
    expect(reply.text).not.toMatch(/\bInterpreted as\b/);
    // The saved names and addresses still never left for the model.
    expect(sent).not.toMatch(/alrimar|dayane|0x5290|0x3333/i);
  });
  it('the English equivalent resumes the same way and stays in English; a chosen language holds over the interface', () => {
    const s = session('PT', book);
    turn(s, 'send 0.1 usdc to alrimar and dayane', 'Which network should I use?');
    const { rebound } = reopen(s);
    s.state = rebound!;
    const spoken = restoredConversationLanguage(['send 0.1 usdc to alrimar and dayane']);
    expect(spoken).toEqual({ language: 'EN', chosen: false });
    const { reply } = turn(s, 'arbitrum', intent.composition([base('0.1', null, 'ARBITRUM'), base('0.1', null, 'ARBITRUM')], 'EN'), spoken);
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_BATCH_PAYMENT', input: { network: 'Arbitrum One' } } });
    expect(restoredConversationLanguage(['responda em português', 'send 1 usdc', 'ok'])).toEqual({ language: 'PT', chosen: true });
    expect(restoredConversationLanguage(['arbitrum', '0,2'])).toBeNull();
    // An exact command (English grammar by design) is no evidence of the person's language, as in the live chat.
    const exact = (text: string) => text.startsWith('swap ');
    expect(restoredConversationLanguage(['quero trocar usdc', 'swap 10 USDC to WETH on Base'], exact)).toEqual({ language: 'PT', chosen: false });
  });
  it('without the kept request (the previous behavior) the same answer prepares nothing', () => {
    const s = session('EN', book);
    turn(s, request, 'Em qual rede você quer enviar?');
    s.state = { ...emptyConversation(), transcript: s.state.transcript };
    expect(turn(s, 'arbitrum', actions()).reply.command).toBeUndefined();
  });
  it('is not resumed for another wallet or once a named recipient is no longer saved', () => {
    const s = session('EN', book);
    turn(s, request, 'Em qual rede você quer enviar?');
    expect(reopen(s, [book[0]!]).rebound).toBeNull();
    // A renamed recipient is not the name the words used (the old name would go unmasked): not resumed either.
    const renamed = session('EN', book);
    turn(renamed, request, 'Em qual rede você quer enviar?');
    expect(reopen(renamed, [book[0]!, { ...book[1]!, label: 'Mom' }]).rebound).toBeNull();
    const other = session('EN', book);
    turn(other, request, 'Em qual rede você quer enviar?');
    const kept = restorableCopilot(other.state, book)!, read = restoredCopilot(JSON.parse(JSON.stringify(kept)))!;
    other.wallet = '0x9999999999999999999999999999999999999999';
    expect(rebindCopilot(read.state, read.bound, snapshotOf({ ...other.env(), agent: true }), { ids: read.recipientIds, recipients: book })).toBeNull();
  });
});

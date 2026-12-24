// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A04, A05): the person's own funds in the chat engine, with the real reading, the real engine and the real report. The portfolio read is closed:
// a snapshot of invented wallets. No model, network, wallet or execution anywhere.
import { describe, expect, it } from 'vitest';
import { fixtureSnapshot, partialFixture } from '../test-utils/portfolio-snapshot-fixture';
import type { CopilotAgentResult } from './copilot-agent';
import { asksPortfolio, finishAgentTurn, needsWallets, portfolioKeyOf, portfolioOnlyTurn, startTurn, shareAnswerIn, withRecall, yieldTurn, type CopilotEnvironment, type PortfolioReadResult, type TurnStart } from './copilot-conversation';
import { act, CopilotSession, intent } from './copilot-session.test-harness';
import { PORTFOLIO_RECALL } from './portfolio-chat';

const DEFECT = 'Quanto que eu tenho no meu portfolio?';
const report = (snapshot = fixtureSnapshot()): PortfolioReadResult => ({ ok: true, report: { snapshot, omittedWallets: 0, bitcoin: 'NONE' } });
/** The web chat's session, reading a portfolio on request; `wallet` null with no account is a person with nothing connected. */
function chat(read: () => PortfolioReadResult = report, wallet: string | null = '0x' + '1'.repeat(40)) {
  const s = new CopilotSession([], wallet);
  s.surface = 'WEB'; s.portfolioReader = read;
  s.marketReader = () => ({}); s.lendingReader = () => ({ owner: null }) as never;
  return s;
}
/** Every figure, amount, token and wallet of the fixture: none of them may be in anything a model reads. */
const PRIVATE = /7[,.]?162|5[,.]?662|1[,.]?500|2[,.]?162|5[,.]?112|cbBTC|NOPE|0x1111|0x2222|7xKX|US\$|\$\d/;
/** BUILD-FLOFI-AI-ORCHESTRATION-001: with the agent FloFi reads words only of an action (a button, one of its options, an exact command). `typed`: the person wrote them, so the model understands them. */
const agentEnv = (s: CopilotSession, typed = false): CopilotEnvironment => ({ ...s.env(), agent: true, ...typed ? {} : { structured: true } });
const local = (start: TurnStart | null) => { if (start?.kind !== 'LOCAL') throw new Error('expected FloFi\'s own answer'); return start; };
const said = (text: string, extra: Record<string, unknown> = {}): CopilotAgentResult => ({ ok: true, text, intent: null, lifecycle: null, ...extra }) as CopilotAgentResult;
/** One message in agent mode, up to the model: the read FloFi asked for is given, as the web chat gives it. */
function agentTurn(s: CopilotSession, text: string, answer?: CopilotAgentResult) {
  let start = startTurn(s.state, text, agentEnv(s));
  if (start.kind === 'LOCAL' && start.reply.portfolioRead) { s.portfolioRequests++; start = startTurn(s.state, text, { ...agentEnv(s), portfolioReport: s.portfolioReader!() }); }
  if (start.kind === 'LOCAL') { s.state = start.next; return { reply: start.reply, request: null, modelCalled: false }; }
  if (!answer) throw new Error(`the model was asked: ${text}`);
  let finished = finishAgentTurn(start.turn, answer, agentEnv(s));
  if (finished.reply.portfolioRead) { s.portfolioRequests++; finished = finishAgentTurn(start.turn, answer, { ...agentEnv(s), portfolioReport: s.portfolioReader!() }); }
  s.state = finished.next;
  return { reply: finished.reply, request: start.agentRequest!, modelCalled: true };
}

describe('the sentence of the defect', () => {
  it('with the agent: FloFi answers from one read, and no model is asked', () => {
    const s = chat(), { reply, modelCalled } = agentTurn(s, DEFECT);
    expect(modelCalled).toBe(false);
    expect(s.portfolioRequests).toBe(1);
    expect(reply).toMatchObject({ kind: 'ANSWER', markdown: true, topic: 'MARKET_DATA', portfolio: { thread: { root: { ask: 'TOTAL' }, last: { ask: 'TOTAL' } } } });
    expect(reply.text).toContain('Você tem US$ 7.162,00 e deve US$ 1.500,00: US$ 5.662,00 líquidos');
    expect(reply.command).toBeUndefined();
  });
  it('typed with the agent on, the question is the model\'s to understand: nothing is read or answered first, and its own tool gets FloFi\'s report', () => {
    for (const text of [DEFECT, 'How much do I have?', 'cuánto tengo en mi cartera?', 'what am I worth right now']) {
      const s = chat(), start = startTurn(s.state, text, agentEnv(s, true));
      if (start.kind !== 'REMOTE') throw new Error(`read without the model: ${text}`);
      const answer = said('', { portfolio: { ask: 'TOTAL' } }), asked = finishAgentTurn(start.turn, answer, agentEnv(s, true));
      expect(asked.reply.portfolioRead, text).toBe(true);
      expect(finishAgentTurn(start.turn, answer, { ...agentEnv(s, true), portfolioReport: s.portfolioReader!() }).reply.text, text).toMatch(/7[.,]162/);
    }
  });
  it('with the interpreter (agent off, or replay): the same answer, and the interpreter is not asked', () => {
    const s = chat(), reply = s.say(DEFECT)!;
    expect(s.turns.at(-1)).toMatchObject({ local: 'ENGINE', request: null });
    expect(reply.text).toContain('Você tem US$ 7.162,00');
  });
  it('with no assistant at all: the same answer', () => {
    const s = chat(), asked = local(portfolioOnlyTurn(s.state, DEFECT, s.env()));
    expect(asked.reply.portfolioRead).toBe(true);
    expect(local(portfolioOnlyTurn(s.state, DEFECT, { ...s.env(), portfolioReport: report() })).reply.text).toContain('Você tem US$ 7.162,00');
    for (const other of ['swap 10 USDC to ETH on Base', 'O que é um portfólio?', 'onde posso render meus tokens?', 'hi', '']) expect(portfolioOnlyTurn(s.state, other, s.env()), other).toBeNull();
  });
  it('with no assistant, a sentence the strict reading would leave to one is still answered, and nothing else is', () => {
    const s = chat(), alone = { ...s.env(), portfolioReport: report() };
    for (const text of ['Se eu somar tudo, quanto eu tenho?', "why can't you tell me how much I have?", 'Combien ai-je dans mon portefeuille ?']) {
      expect(asksPortfolio(s.state, text, s.env()), text).toBe(false);
      expect(asksPortfolio(s.state, text, s.env(), true), text).toBe(true);
      expect(local(portfolioOnlyTurn(s.state, text, alone)).reply.text, text).toContain('7');
    }
    for (const other of ['Can you wrap my ETH?', 'Does FloFi hold my funds?', 'I need to know the ETH price', 'Can you warn me about my health factor?', 'como faço meu dinheiro render?']) expect(portfolioOnlyTurn(s.state, other, alone), other).toBeNull();
  });
  it('in English and Portuguese, whatever language the conversation was in', () => {
    const s = chat();
    expect(agentTurn(s, 'How much do I have?').reply.text).toContain('You have $7,162.00');
    expect(agentTurn(s, 'Quanto eu tenho na minha carteira?').reply.text).toContain('Você tem US$ 7.162,00');
  });
  it('a surface reads nothing for a message that does not ask', () => {
    const s = chat();
    for (const text of ['hi', 'What is slippage?', 'What is the price of SOL?', 'swap 10 USDC to ETH on Base', 'onde posso render meus tokens?', 'Me avise quando meu portfolio chegar a 1000 dólares']) {
      expect(asksPortfolio(s.state, text, agentEnv(s)), text).toBe(false);
      const start = startTurn(s.state, text, agentEnv(s));
      expect(start.kind === 'LOCAL' && Boolean(start.reply.portfolioRead), text).toBe(false);
    }
    expect(asksPortfolio(s.state, DEFECT, agentEnv(s))).toBe(true);
  });
});

describe('when it cannot be shown', () => {
  it('no wallet and no account: asks to connect or sign in, never for one network, and offers it', () => {
    const s = chat(() => ({ ok: false, code: 'PORTFOLIO_NO_ACCOUNT' }), null), { reply } = agentTurn(s, DEFECT);
    expect(reply.text).toContain('Conecte uma carteira');
    expect(reply.text).not.toContain('Solana');
    const placed = local(startTurn(s.state, 'How much do I have?', { ...agentEnv(s), canvasDrafts: true, portfolioReport: { ok: false, code: 'PORTFOLIO_NO_ACCOUNT' } } as CopilotEnvironment));
    expect(placed.reply.options).toEqual(['Connect wallet']);
    expect(s.state.portfolio ?? null).toBeNull();
  });
  it('a failed read says so with no figure and no code; the next question reads again', () => {
    const s = chat(() => ({ ok: false, code: 'PORTFOLIO_READ_TIMEOUT' })), { reply } = agentTurn(s, 'How much do I have?');
    expect(reply.text).toBe('Your balances did not arrive in time, so FloFi shows no figure. Ask again in a moment.');
    s.portfolioReader = report;
    expect(agentTurn(s, 'How much do I have?').reply.text).toContain('$7,162.00');
    expect(s.portfolioRequests).toBe(2);
  });
  it('a partial read is partial in the sentence and in the card', () => {
    const { reply } = agentTurn(chat(() => report(partialFixture())), 'How much do I have?');
    expect(reply.text).toContain('You have at least $162.00');
    expect(reply.text).toContain('"badge":{"tone":"partial","text":"Partial"}');
  });
  it('a network or protocol FloFi does not read is said without any read', () => {
    const s = chat();
    expect(agentTurn(s, 'How much do I have on Polygon?').reply.text).toContain('does not read balances on Polygon');
    expect(s.portfolioRequests).toBe(0);
  });
});

describe('follow-ups', () => {
  it('keep the scope only: every one is a new read, and none keeps a figure', () => {
    const s = chat();
    const lead = (text: string) => agentTurn(s, text).reply.text.split('\n')[0];
    expect(lead('How much do I have?')).toContain('$7,162.00');
    expect(lead('How much of that is in Solana?')).toContain('You have $50.00 · Solana');
    expect(lead('And in Bitcoin?')).toContain('0.05 cbBTC');
    expect(lead('E quanto tenho na Base?')).toContain('Você tem US$ 5.112,00');
    expect(lead('e em stablecoins?')).toContain('Você tem 100 USDC, que valem US$ 100,00 · Base');
    expect(lead('Qual posição está rendendo mais?')).toContain('Maior taxa');
    expect(lead('e nas outras carteiras?')).toContain('carteira');
    expect(lead('mostra só o que não tem preço')).toContain('preço');
    expect(s.portfolioRequests).toBe(8);
    expect(JSON.stringify(s.state.portfolio)).not.toMatch(PRIVATE);
  });
  it('serve the next message only: another subject ends them', () => {
    const s = chat();
    agentTurn(s, 'How much do I have?');
    expect(s.state.portfolio).not.toBeNull();
    agentTurn(s, 'thanks', said('You are welcome.'));
    expect(s.state.portfolio).toBeNull();
    expect(agentTurn(s, 'na Base?', said('What would you like to do on Base?')).modelCalled).toBe(true);
  });
  it('are nobody\'s once the wallet, the Solana wallet or the account changes', () => {
    const changes: ((s: CopilotSession) => void)[] = [s => { s.wallet = '0x' + '9'.repeat(40); }, s => { s.wallet = null; }, s => { s.accountKey = 'another-account'; }, s => { s.accountKey = null; },
      s => { s.verified = { orcaPrice: null, solanaOwner: null, lendingOwner: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', orcaPositions: null, remaining: [] }; }];
    for (const change of changes) {
      const s = chat(); s.accountKey = 'account-one';
      agentTurn(s, 'What tokens do I have?');
      expect(s.state.market?.portfolio?.key).toBe(portfolioKeyOf(agentEnv(s)));
      const before = portfolioKeyOf(agentEnv(s));
      change(s);
      expect(portfolioKeyOf(agentEnv(s))).not.toBe(before);
      const next = agentTurn(s, 'e na Base?', said('What would you like to do on Base?'));
      expect(next.modelCalled).toBe(true);
      expect(s.state.market ?? null).toBeNull();
      expect(JSON.stringify(next.request)).not.toMatch(PRIVATE);
    }
  });
  it('the key says nothing of whose it is', () => {
    const s = chat(); s.accountKey = 'account-one';
    expect(portfolioKeyOf(agentEnv(s))).not.toMatch(/1111|account/);
  });
  it('the numbered list means exactly the tokens shown', () => {
    const s = chat();
    agentTurn(s, 'What tokens do I have?');
    expect(s.state.market?.list[1]).toMatchObject({ chain: 'eip155:8453', symbol: 'USDC' });
  });
});

describe('who answers', () => {
  it('a condition first, then where funds could earn, then the portfolio', () => {
    const s = chat();
    // C04: a condition about the wallet is read by FloFi itself, with no model and before any reading of the portfolio as an answer.
    for (const [text, reply] of [['Me avise quando meu portfolio chegar a 1000 dólares', { kind: 'ANSWER', text: expect.stringContaining('quer dizer acima ou abaixo') }], ['Notify me when my balance drops below 100 USDC', { kind: 'ANSWER', topic: 'AUTOMATIONS' }]] as const) {
      const turn = agentTurn(chat(), text); expect(turn, text).toMatchObject({ modelCalled: false, reply }); expect(turn.reply.portfolio, text).toBeUndefined();
    }
    for (const text of ['onde posso render meus tokens?', 'best yield for my USDC']) expect(agentTurn(s, text, said('ok')).modelCalled, text).toBe(true);
    expect(s.portfolioRequests).toBe(0);
  });
  it('the yield reader has its place: before the lending comparison and the market, and nothing yet', () => {
    const s = chat();
    expect(yieldTurn(s.state, 'onde posso render meus tokens?', agentEnv(s), 'PT')).toBeNull();
    // The person's own funds are no longer answered with a comparison of two lending protocols; one that names a protocol still is.
    const own = startTurn(s.state, 'Where can I earn the best yield on my USDC?', agentEnv(s));
    expect(own.kind).toBe('REMOTE');
    expect(local(startTurn(s.state, 'Compare Kamino and Jupiter Lend USDC supply rates', agentEnv(s))).reply.lendingRead).toBeDefined();
  });
  it('FloFi\'s open question keeps its answer: "my wallet" is one, a question in so many words is not', () => {
    const s = chat();
    s.say('swap 5 USDC for ETH', intent.action(act.swap({ inputAsset: 'USDC', outputAsset: 'ETH', amount: '5' })));
    expect(s.state.draft).not.toBeNull();
    const kept = startTurn(s.state, 'my wallet', s.env());
    expect(kept.kind === 'LOCAL' && Boolean(kept.reply.portfolioRead)).toBe(false);
    const asked = s.say('how much USDC do I have?')!;
    expect(asked.text).toContain('You have 100 USDC');
    expect(s.state.draft, 'the request stays open').not.toBeNull();
  });
  it('an order, an alert, custody and where to earn reach the model, with no read, first or after a report', () => {
    for (const text of ['Can you wrap my ETH?', 'Could you split my USDC between Aave and Kamino?', 'dividir meu USDC entre Aave e Kamino?', 'Can you warn me about my health factor?', 'Diz pra mim no dia em que meu portfolio bater 10 mil', 'Does FloFi hold my funds?', 'posso perder meu dinheiro?', 'what does my health factor mean?',
      'como faço meu dinheiro render?', "what's the best place for my idle USDC?", 'how much would my USDC make on Kamino?']) {
      const s = chat();
      expect(agentTurn(s, text, said('ok')).modelCalled, text).toBe(true);
      expect(s.portfolioRequests, text).toBe(0);
    }
    for (const text of ['now wrap 0.1 ETH', 'then DCA 50 USDC into ETH', 'ok, split 100 USDC between Aave and Kamino', 'agora passa 10 USDC pra Solana', 'and does FloFi support Arbitrum?', 'ok, and how does Aave work?', 'and the news about Solana?']) {
      const s = chat(); agentTurn(s, 'How much do I have?');
      expect(agentTurn(s, text, said('ok')).modelCalled, text).toBe(true);
      expect(s.portfolioRequests, text).toBe(1);
    }
  });
  it('an open question for an amount gets its answer: everything of the asset, said in full, fills it and is no question about the balance', () => {
    for (const text of ['tudo', 'tudo que eu tenho', 'tudo o que tenho', 'todo o USDC que eu tenho', 'all the USDC I have', 'all I have', 'everything I have']) {
      const s = chat();
      agentTurn(s, 'swap USDC to ETH on Base');
      expect(s.state.draft, 'FloFi asked how much').not.toBeNull();
      expect(shareAnswerIn(text, 'USDC'), text).toEqual({ kind: 'ALL' });
      expect(agentTurn(s, text).reply.kind, text).toBe('CLARIFICATION');
      expect(s.state.draft?.relative, text).toEqual({ kind: 'ALL' });
      expect(s.portfolioRequests, text).toBe(0);
    }
    // What says no share is the model's to read, as before, and never a report. A question asked in so many words is one, and the request stays open.
    for (const text of ['what I have', 'o que eu tenho na carteira', 'my USDC balance']) { const s = chat(); agentTurn(s, 'swap USDC to ETH on Base'); expect(agentTurn(s, text, said('How much?')).modelCalled, text).toBe(true); expect(s.portfolioRequests, text).toBe(0); }
    const s = chat(); agentTurn(s, 'swap USDC to ETH on Base');
    expect(agentTurn(s, 'quanto eu tenho?').reply.text).toContain('7.162,00');
    expect(s.state.draft).not.toBeNull();
    for (const [text, asset] of [['todo o ETH que eu tenho', 'USDC'], ['quanto eu tenho?', 'USDC'], ['all networks I have', 'USDC'], ['tudo bem', 'USDC']] as const) expect(shareAnswerIn(text, asset), text).toBeNull();
  });
  it('only an answer that reads wallets waits for them', () => {
    const s = chat();
    expect(needsWallets(s.state, 'How much do I have?', agentEnv(s))).toBe(true);
    for (const text of ['How much do I have on Polygon?', 'quanto eu tenho na Morpho?', 'what is slippage?', 'Can you wrap my ETH?']) expect(needsWallets(s.state, text, agentEnv(s)), text).toBe(false);
  });
  it('education, support and other people are not about this person\'s funds', () => {
    const s = chat();
    for (const text of ['O que é um portfólio?', 'Tenho uma dúvida', 'What is vitalik\'s portfolio?', 'my balance is not showing']) expect(agentTurn(s, text, said('ok')).modelCalled, text).toBe(true);
    expect(s.portfolioRequests).toBe(0);
  });
});

describe('what the model does with it', () => {
  it('asks FloFi to show it, in words the reading misses: FloFi reads and answers, and the model\'s part is over', () => {
    const s = chat(), { reply } = agentTurn(s, 'Combien ai-je en tout ?', said('', { portfolio: { ask: 'TOTAL' }, tools: ['show_portfolio_report'] }));
    expect(reply.text).toContain('7,162.00');
    expect(reply.agent).toBeUndefined();
    expect(s.state.transcript.map(entry => entry.text)).toEqual(['Combien ai-je en tout ?', PORTFOLIO_RECALL.SHOWN]);
  });
  it('refuses what FloFi can show: the report is shown instead, and the refusal is not kept', () => {
    const s = chat(), { reply } = agentTurn(s, 'Combien ai-je dans mon portefeuille ?', said('I cannot show your portfolio balance here. Please check your wallet.'));
    expect(reply.text).toContain('7,162.00');
    expect(JSON.stringify(s.state.transcript)).not.toMatch(/cannot show|check your wallet/);
  });
  it('the most ordinary refusal of all is replaced, in sentences the reading leaves to the model', () => {
    for (const text of ['When I look at my wallet, how much USDC do I have?', 'Se eu somar tudo, quanto eu tenho?', "why can't you tell me how much I have?"]) for (const refusal of ["I can't see your balance.", "I can't see your USDC balance here. Check your connected wallet on Base."]) {
      const s = chat(), { reply, modelCalled } = agentTurn(s, text, said(refusal));
      expect(modelCalled, text).toBe(true);
      expect(reply.text, text).toMatch(/7[.,]162|100 USDC/);
      expect(JSON.stringify(s.state.transcript), text).not.toContain('see your');
    }
  });
  it('a report it asked for is held to the person\'s words: "except" is never answered with the part left out', () => {
    const { reply } = agentTurn(chat(), 'How much do I have apart from my trading USDC?', said('', { portfolio: { ask: 'BALANCE', assets: ['USDC'] } }));
    expect(reply.text).toContain('FloFi cannot leave a part out of a total');
    expect(reply.text).toContain('You have $7,162.00');
  });
  it('a right answer that only mentions what FloFi cannot do is kept', () => {
    for (const [text, answer] of [['I would like to know how approvals work for tokens', 'An approval lets a contract move tokens up to a limit. FloFi does not have access to your wallet.'], ['Posso adicionar um token que não está na lista? Eu uso muito', 'Você não pode adicionar tokens que não estão na lista.']] as const) {
      const s = chat();
      expect(agentTurn(s, text, said(answer)).reply.text).toBe(answer);
      expect(s.portfolioRequests).toBe(0);
    }
  });
  it('any other answer of the model stands, and FloFi reads nothing for it', () => {
    const s = chat(), { reply } = agentTurn(s, 'Combien coûte un swap ?', said('It depends on the network.'));
    expect(reply).toMatchObject({ agent: true, text: 'It depends on the network.' });
    expect(s.portfolioRequests).toBe(0);
  });
  it('the interpreter files it under market data or declines it: the report, not the canned refusal', () => {
    for (const model of [intent.question('MARKET_DATA'), intent.question('OTHER'), intent.unsupported('OUT_OF_SCOPE')]) {
      const s = chat(), reply = s.say('Combien ai-je dans mon portefeuille ?', model)!;
      expect(reply.text, JSON.stringify(model)).toContain('7,162.00');
      expect(reply.text).not.toContain('no live prices');
    }
    // "I" beside a token's name is not a question about what the person has.
    for (const [text, model] of [['Quel est le prix du SOL ?', intent.question('MARKET_DATA')], ['I need to know the ETH price', intent.question('MARKET_DATA')], ['Eu queria saber o preço do ETH', intent.question('MARKET_DATA')], ['I want to know how to get a refund of tokens', intent.question('OTHER')],
      ['Can I create a token here?', intent.unsupported('OUT_OF_SCOPE')], ['Eu ouvi falar de um airdrop de tokens', intent.question('OTHER')], ['I read that ETH will go to 10k', intent.question('OTHER')]] as const) {
      const s = chat();
      expect(s.say(text, model)!.text, text).not.toMatch(/7[.,]162/);
      expect(s.portfolioRequests, text).toBe(0);
    }
  });
  it('a surface that reads no portfolio says where it is instead of an empty answer', () => {
    const s = chat(); s.portfolioReader = undefined; s.marketReader = undefined;
    const start = startTurn(s.state, 'Combien ai-je en tout ?', { ...agentEnv(s) });
    if (start.kind !== 'REMOTE') throw new Error('expected the model');
    expect(finishAgentTurn(start.turn, said('', { portfolio: { ask: 'TOTAL' } }), agentEnv(s)).reply.text).toBe('This chat cannot read your portfolio. Open Portfolio in the FloFi app to see it.');
  });
});

describe('privacy: what a model reads after a report', () => {
  it('no figure, token, network or wallet of the report is in the next request, in agent or interpreter form', () => {
    const s = chat(); s.accountKey = 'account-one';
    for (const text of ['How much do I have?', 'What tokens do I have?', 'Quanto eu devo?', 'show my DeFi positions', 'how much is in each wallet?']) agentTurn(s, text);
    const start = startTurn(s.state, 'and what is slippage?', agentEnv(s));
    if (start.kind !== 'REMOTE') throw new Error('expected the model');
    const sent = JSON.stringify([start.request, start.agentRequest]);
    expect(sent).not.toMatch(PRIVATE);
    expect(sent).not.toMatch(/USDC|Aave|cbBTC|health factor/i);
    expect(sent).toContain(PORTFOLIO_RECALL.SHOWN);
    expect(start.agentRequest!.market).toBeUndefined();
  });
  it('a lending position the page read is not in the context card either', () => {
    const s = chat();
    s.verified = { orcaPrice: null, solanaOwner: null, lendingOwner: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', orcaPositions: null, remaining: [],
      lending: { owner: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', positions: { positions: [], complete: true, notices: [], secret: 'USD 987654.32' } } } as never;
    const start = startTurn(s.state, 'what is slippage?', agentEnv(s));
    if (start.kind !== 'REMOTE') throw new Error('expected the model');
    expect(JSON.stringify([start.request, start.agentRequest])).not.toContain('987654');
  });
  it('the message is stored with its note, so a model reads the same after a reload as it did live', () => {
    const s = chat(), { reply } = agentTurn(s, 'How much do I have?');
    expect(withRecall(reply, s.state)).toMatchObject({ recall: PORTFOLIO_RECALL.SHOWN });
    expect(JSON.stringify([withRecall(reply, s.state).recall, reply.portfolio])).not.toMatch(PRIVATE);
    // A model's own reply is kept as it was written.
    const other = agentTurn(s, 'thanks', said('You are welcome.'));
    expect(withRecall(other.reply, s.state).recall).toBeUndefined();
  });
});

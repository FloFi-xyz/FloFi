// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { decidePerpsTurn, perpsPreparedText, resolvePerpsClose, type PerpsCandidate, type PerpsQuestion, type PerpsTurn } from './jupiter-perps-chat';

/** BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the deterministic EN/PT grammar of the chat's Jupiter Perps requests. */
const kind = (turn: PerpsTurn) => turn.kind;
const ask = (turn: PerpsTurn): Extract<PerpsTurn, { kind: 'ASK' }> => { if (turn.kind !== 'ASK') throw new Error(`expected ASK, got ${turn.kind}`); return turn; };
const open = (turn: PerpsTurn) => { if (turn.kind !== 'OPEN') throw new Error(`expected OPEN, got ${turn.kind}`); return turn.input; };
const SOL_LONG: PerpsCandidate = { position: 'So1LongPosition1111111111111111111111111111', market: 'SOL', side: 'long', sizeUsd: '40120000' };
const SOL_SHORT: PerpsCandidate = { position: 'So1ShortPosition111111111111111111111111111', market: 'SOL', side: 'short', sizeUsd: '60000000' };
const BTC_SHORT: PerpsCandidate = { position: 'BtcShortPosition111111111111111111111111111', market: 'BTC', side: 'short', sizeUsd: '90500000' };

describe('opening a position', () => {
  it('reads the build order\'s English examples exactly, with nothing chosen for the owner', () => {
    expect(open(decidePerpsTurn('Open a SOL long with 20 USDC collateral and 2x leverage.', null)))
      .toEqual({ operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
    expect(open(decidePerpsTurn('Open a BTC short with 20 USDC and 3x leverage.', null)))
      .toEqual({ operation: 'open', market: 'BTC', side: 'short', collateral: '20', leverage: '3', slippage: '200' });
  });
  it('reads the same requests in Portuguese (accents optional)', () => {
    expect(open(decidePerpsTurn('Abra um long de SOL com 20 USDC de colateral e alavancagem de 2x.', null)))
      .toEqual({ operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
    expect(open(decidePerpsTurn('Abrir short de BTC com 20 USDC e 3x de alavancagem', null)))
      .toEqual({ operation: 'open', market: 'BTC', side: 'short', collateral: '20', leverage: '3', slippage: '200' });
    expect(open(decidePerpsTurn('abra uma posição vendida em ETH com 50,5 USDC e alavancagem 2.5x', null)))
      .toEqual({ operation: 'open', market: 'ETH', side: 'short', collateral: '50.5', leverage: '2.5', slippage: '200' });
  });
  it('keeps a stated slippage and refuses one outside the profile', () => {
    expect(open(decidePerpsTurn('Open a SOL long with 20 USDC and 2x leverage, slippage 1%', null)).slippage).toBe('100');
    expect(kind(decidePerpsTurn('Open a SOL long with 20 USDC and 2x leverage, slippage 50%', null))).toBe('REFUSED');
  });
  it('never picks the leverage: a request without it is asked, and the answer completes it', () => {
    const first = ask(decidePerpsTurn('Open a SOL long with 20 USDC collateral', null));
    expect(first.open).toMatchObject({ kind: 'OPEN', field: 'leverage', draft: { market: 'SOL', side: 'long', collateral: '20' } });
    expect(first.text.EN).toMatch(/never picks the leverage/);
    expect(first.text.PT).toMatch(/nunca escolhe a alavancagem/);
    expect(open(decidePerpsTurn('2x', first.open))).toEqual({ operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
  });
  it('holds an answer to the same scope: unsupported wording is refused, and another request is not an answer', () => {
    const leverage = ask(decidePerpsTurn('Open a SOL long with 20 USDC', null)).open, collateral = ask(decidePerpsTurn('Open a SOL long with 2x leverage', null)).open;
    for (const answer of ['3x with a stop loss at 150', '3x on Drift', '3x on Base']) expect(kind(decidePerpsTurn(answer, leverage)), answer).toBe('REFUSED');
    for (const message of ['Send 10 USDC to Maria', 'Swap 10 USDC to ETH', 'Troque 10 USDC por ETH']) expect(kind(decidePerpsTurn(message, collateral)), message).toBe('NONE');
    expect(kind(decidePerpsTurn("I'm short of SOL for fees, swap 5 USDC to SOL", null))).toBe('NONE');
    expect(open(decidePerpsTurn('10 USDC', collateral))).toMatchObject({ market: 'SOL', side: 'long', collateral: '10', leverage: '2' });
  });
  it('never picks the direction: it is asked with Long and Short only', () => {
    const first = ask(decidePerpsTurn('Open a SOL perp with 20 USDC and 2x leverage', null));
    expect(first.open).toMatchObject({ field: 'side' });
    expect(first.options.EN).toEqual(['Long', 'Short']);
    expect(open(decidePerpsTurn('Short', first.open)).side).toBe('short');
  });
  it('asks one missing field at a time: market, then direction, then collateral, then leverage', () => {
    let question: PerpsQuestion | null = null;
    const fields: string[] = [];
    for (const message of ['open a perp position', 'BTC', 'long', '25 USDC', '4x']) {
      const turn = decidePerpsTurn(message, question);
      if (turn.kind === 'ASK') { fields.push((turn.open as Extract<PerpsQuestion, { kind: 'OPEN' }>).field); question = turn.open; continue; }
      expect(open(turn)).toEqual({ operation: 'open', market: 'BTC', side: 'long', collateral: '25', leverage: '4', slippage: '200' });
      question = null;
    }
    expect(fields).toEqual(['market', 'side', 'collateral', 'leverage']);
    expect(ask(decidePerpsTurn('open a perp position', null)).options.EN).toEqual(['SOL', 'BTC', 'ETH']);
  });
  it('asks again when two values conflict instead of choosing one', () => {
    expect(ask(decidePerpsTurn('Open a SOL long short with 20 USDC and 2x leverage', null)).open).toMatchObject({ field: 'side' });
    expect(ask(decidePerpsTurn('Open a SOL or BTC long with 20 USDC and 2x leverage', null)).open).toMatchObject({ field: 'market' });
  });
  it('takes collateral only in USDC and never reads a position size as collateral', () => {
    const other = decidePerpsTurn('Open a SOL long with 1 SOL collateral and 2x leverage', null);
    expect(other.kind).toBe('REFUSED');
    expect(other.kind === 'REFUSED' && other.text.EN).toMatch(/USDC only/);
    expect(kind(decidePerpsTurn('Open a SOL long with 1,000 USDC and 2x leverage', null))).toBe('REFUSED');
  });
  it('reads "Solana" as the network, not as the SOL market', () => {
    expect(ask(decidePerpsTurn('Open a long on Solana with 20 USDC and 2x leverage', null)).open).toMatchObject({ field: 'market' });
    expect(open(decidePerpsTurn('Abra um long de BTC na Solana com 20 USDC e 2x de alavancagem', null)).market).toBe('BTC');
  });
  it('cancels an open question and prepares nothing', () => {
    const first = ask(decidePerpsTurn('Open a SOL long with 20 USDC collateral', null));
    expect(kind(decidePerpsTurn('cancel', first.open))).toBe('CANCELLED');
    expect(kind(decidePerpsTurn('cancelar', first.open))).toBe('CANCELLED');
  });
});

describe('what is not part of this integration is refused, never approximated', () => {
  it.each([
    ['Open a SOL long with 20 USDC and 2x leverage with a limit at 150', /market positions/],
    ['Open a SOL long with 20 USDC and 2x leverage and a stop loss at 120', /market positions/],
    ['Abra um long de SOL com 20 USDC e 2x com take profit em 200', /market positions/],
    ['Open a SOL long with 20 USDC and 2x leverage on Hyperliquid', /only on Jupiter Perps/],
    ['Open a SOL long with 20 USDC and 2x leverage on Base', /only on Jupiter Perps/],
    ['Close half of my SOL long position', /full close/],
    ['Feche 50% da minha posição long de SOL', /full close/],
    ['Add 10 USDC collateral to my SOL long', /not available here/],
    ['Remova colateral da minha posição short de BTC', /not available here/],
  ])('%s', (message, expected) => {
    const turn = decidePerpsTurn(message, null);
    expect(turn.kind).toBe('REFUSED');
    expect(turn.kind === 'REFUSED' && turn.text.EN).toMatch(expected);
    expect(turn.kind === 'REFUSED' && turn.text.PT.length).toBeGreaterThan(10);
  });
});

describe('positions and closing', () => {
  it('reads a positions request in both languages', () => {
    for (const message of ['Show my open perpetual positions.', 'What perp positions do I have?', 'Mostre minhas posições perpétuas abertas', 'Quais são as minhas posições de perps?', 'my perps'])
      expect(kind(decidePerpsTurn(message, null)), message).toBe('POSITIONS');
  });
  it('leaves messages that are not perps requests to the other readers', () => {
    for (const message of ['What is a long position?', 'Swap 20 USDC to SOL', 'Send 5 USDC to Maria', 'long', 'Bridge 10 USDC to Solana', 'Show my positions on Aave'])
      expect(kind(decidePerpsTurn(message, null)), message).toBe('NONE');
  });
  it('reads a close request and resolves it only against positions the protocol reports', () => {
    const turn = decidePerpsTurn('Close my SOL long position.', null);
    expect(turn).toEqual({ kind: 'CLOSE', request: { market: 'SOL', side: 'long', slippage: '200' } });
    if (turn.kind !== 'CLOSE') return;
    expect(resolvePerpsClose(turn.request, [SOL_LONG, BTC_SHORT]))
      .toEqual({ kind: 'CLOSE_SELECTED', input: { operation: 'close', market: 'SOL', side: 'long', position: SOL_LONG.position, slippage: '200' } });
    const none = resolvePerpsClose(turn.request, []);
    expect(none.kind === 'REFUSED' && none.text.EN).toMatch(/no open positions/);
    const other = resolvePerpsClose(turn.request, [BTC_SHORT]);
    expect(other.kind === 'REFUSED' && other.text.EN).toMatch(/no open SOL Long position.*BTC Short/);
    expect(decidePerpsTurn('Feche minha posição long de SOL', null)).toEqual(turn);
  });
  it('asks which position when several match, and never picks one', () => {
    // Without a perps word the message belongs to the other readers (a liquidity or lending position may be meant).
    expect(kind(decidePerpsTurn('Close my SOL position', null))).toBe('NONE');
    const request = decidePerpsTurn('Close my SOL perp position', null);
    if (request.kind !== 'CLOSE') throw new Error(request.kind);
    expect(request.request).toEqual({ market: 'SOL', side: null, slippage: '200' });
    const question = ask(resolvePerpsClose(request.request, [SOL_LONG, SOL_SHORT, BTC_SHORT]));
    expect(question.options.EN).toEqual(['SOL Long · 40.12 USD', 'SOL Short · 60.00 USD']);
    expect(question.text.PT).toMatch(/Qual posição/);
    const selected = { kind: 'CLOSE_SELECTED', input: { operation: 'close', market: 'SOL', side: 'short', position: SOL_SHORT.position, slippage: '200' } };
    expect(decidePerpsTurn('SOL Short · 60.00 USD', question.open)).toEqual(selected);
    expect(decidePerpsTurn('2', question.open)).toEqual(selected);
    expect(decidePerpsTurn('the short', question.open)).toEqual(selected);
    // An answer that still leaves several is asked again; one that names nothing offered is not a perps answer.
    expect(kind(decidePerpsTurn('SOL', question.open))).toBe('ASK');
    expect(kind(decidePerpsTurn('3', question.open))).toBe('ASK');
  });
  it('closes the only position when the request names none', () => {
    const request = decidePerpsTurn('Close my perp position', null);
    if (request.kind !== 'CLOSE') throw new Error(request.kind);
    expect(resolvePerpsClose(request.request, [BTC_SHORT]).kind).toBe('CLOSE_SELECTED');
    expect(resolvePerpsClose(request.request, [BTC_SHORT, SOL_LONG]).kind).toBe('ASK');
  });
});

describe('the chat confirmation of a prepared step', () => {
  it('says exactly what was asked, that nothing is signed yet, and the slippage bound, in both languages', () => {
    const opened = perpsPreparedText({ operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
    expect(opened.text.EN).toBe('Prepared: open a Long on SOL-PERP with 20 USDC collateral and 2x leverage on Jupiter Perps (Solana mainnet). Nothing is signed or sent until you review it and sign in your wallet.');
    expect(opened.text.PT).toMatch(/abrir um Long em SOL-PERP com 20 USDC de colateral e alavancagem de 2x/);
    expect(opened.notes.EN[0]).toBe('Max slippage on the entry price: 2%.');
    expect(opened.notes.EN[1]).toMatch(/already hold this position, the protocol increases it/);
    const closed = perpsPreparedText({ operation: 'close', market: 'BTC', side: 'short', position: BTC_SHORT.position, slippage: '100' });
    expect(closed.text.EN).toMatch(/close your BTC-PERP Short position in full/);
    expect(closed.notes.PT[0]).toBe('Slippage máximo no preço de saída: 1%.');
  });
});

// Build 006 (production report): editing the prepared, unexecuted plan from the chat, in Portuguese and English.
describe('Build 006 editing the prepared Jupiter Perps plan', () => {
  const PLAN = { operation: 'open' as const, market: 'SOL' as const, side: 'long' as const, collateral: '20', leverage: '2', slippage: '200' };
  const edited = (turn: PerpsTurn) => { if (turn.kind !== 'OPEN' || !turn.edited) throw new Error(`expected an edited OPEN, got ${JSON.stringify(turn)}`); return turn; };
  const refused = (turn: PerpsTurn) => { if (turn.kind !== 'REFUSED') throw new Error(`expected REFUSED, got ${JSON.stringify(turn)}`); return turn; };
  it('changes the collateral only, keeping every other value ("Alterar para 1 USDC", "change the collateral to 1 USDC")', () => {
    for (const message of ['Alterar para 1 USDC', 'altere o colateral para 1', 'change the collateral to 1 USDC', 'make it 1 USDC', 'set collateral to 1']) {
      const turn = edited(decidePerpsTurn(message, null, PLAN));
      expect(turn.input, message).toEqual({ ...PLAN, collateral: '1' });
      expect(turn.edited, message).toEqual(['collateral']);
    }
  });
  it('refuses 0, a negative or an unreadable collateral with its reason and leaves the plan as it was', () => {
    expect(refused(decidePerpsTurn('Alterar para 0', null, PLAN)).text.PT).toBe('0 não é um colateral válido (precisa ser maior que 0 USDC) nem uma alavancagem válida (pelo menos 1x), então o plano não foi alterado.');
    expect(refused(decidePerpsTurn('change the collateral to 0', null, PLAN)).text.EN).toBe('The collateral must be more than 0 USDC, so the plan was not changed.');
    expect(refused(decidePerpsTurn('alterar para 0 USDC', null, PLAN)).text.EN).toBe('The collateral must be more than 0 USDC, so the plan was not changed.');
    expect(refused(decidePerpsTurn('change collateral to -5 USDC', null, PLAN)).text.EN).toBe('A negative amount is not valid here, so the plan was not changed.');
    expect(refused(decidePerpsTurn('alterar para 1.000 USDC', null, PLAN)).text.EN).toMatch(/could not read that amount safely/);
    expect(refused(decidePerpsTurn('change leverage to 0x', null, PLAN)).text.EN).toMatch(/leverage is not valid/);
    expect(refused(decidePerpsTurn('alterar para 20 USDC', null, PLAN)).text.EN).toBe('That is already the plan, so nothing changed.');
  });
  it('changes the leverage, the market and the direction, one at a time or together', () => {
    expect(edited(decidePerpsTurn('change leverage to 3x', null, PLAN)).input).toEqual({ ...PLAN, leverage: '3' });
    expect(edited(decidePerpsTurn('mude a alavancagem para 5', null, PLAN)).input).toEqual({ ...PLAN, leverage: '5' });
    expect(edited(decidePerpsTurn('change the market to BTC', null, PLAN)).input).toEqual({ ...PLAN, market: 'BTC' });
    expect(edited(decidePerpsTurn('mudar para ETH', null, PLAN)).input).toEqual({ ...PLAN, market: 'ETH' });
    expect(edited(decidePerpsTurn('switch to short', null, PLAN)).input).toEqual({ ...PLAN, side: 'short' });
    expect(edited(decidePerpsTurn('alterar para vendido', null, PLAN)).input).toEqual({ ...PLAN, side: 'short' });
    const both = edited(decidePerpsTurn('change to 5 USDC and 3x', null, PLAN));
    expect(both.input).toEqual({ ...PLAN, collateral: '5', leverage: '3' }); expect(both.edited).toEqual(['collateral', 'leverage']);
  });
  it('asks which value a bare number changes, and what to change when nothing is said; the answer completes the edit', () => {
    const which = ask(decidePerpsTurn('Alterar para 5', null, PLAN));
    expect(which.text.PT).toBe('Mudar o colateral para 5 USDC ou a alavancagem para 5x?');
    expect(which.options.EN).toEqual(['5 USDC collateral', '5x leverage']);
    expect(edited(decidePerpsTurn('5x leverage', which.open, PLAN)).input).toEqual({ ...PLAN, leverage: '5' });
    expect(edited(decidePerpsTurn('5 USDC de colateral', which.open, PLAN)).input).toEqual({ ...PLAN, collateral: '5' });
    expect(edited(decidePerpsTurn('colateral', which.open, PLAN)).input).toEqual({ ...PLAN, collateral: '5' });
    const what = ask(decidePerpsTurn('change it', null, PLAN));
    expect(what.text.EN).toMatch(/What should change in the plan/);
    expect(edited(decidePerpsTurn('BTC', what.open, PLAN)).input).toEqual({ ...PLAN, market: 'BTC' });
  });
  it('applies an answer to the plan as it is now, and drops the question when the plan is gone (review: security)', () => {
    const which = ask(decidePerpsTurn('Alterar para 5', null, PLAN));
    // The leverage was changed on the Canvas after FloFi asked: the answer keeps it.
    const now = { ...PLAN, leverage: '3' };
    expect(edited(decidePerpsTurn('colateral', which.open, now)).input).toEqual({ ...now, collateral: '5' });
    expect(kind(decidePerpsTurn('colateral', which.open, null))).toBe('NONE');
  });
  it('never reads wallet or network talk as a change of the market (review: wallet-execution)', () => {
    for (const message of ['switch to solana', 'change network to ethereum', 'mude a rede para Solana', 'switch wallet', 'trocar de carteira'])
      expect(kind(decidePerpsTurn(message, null, { ...PLAN, market: 'BTC' })), message).toBe('NONE');
    expect(edited(decidePerpsTurn('change the market to SOL', null, { ...PLAN, market: 'BTC' })).input).toEqual(PLAN);
    expect(edited(decidePerpsTurn('switch to ETH', null, PLAN)).input).toEqual({ ...PLAN, market: 'ETH' });
    const which = ask(decidePerpsTurn('Alterar para 5', null, PLAN));
    expect(kind(decidePerpsTurn('switch to solana', which.open, PLAN))).toBe('NONE');
    // A message that states a plan value stays an edit, whatever network or wallet it mentions ("on/na Solana" never names the market).
    for (const message of ['Change the collateral to 5 USDC on Solana', 'Mude o colateral para 5 USDC da minha carteira'])
      expect(edited(decidePerpsTurn(message, null, PLAN)).input, message).toEqual({ ...PLAN, collateral: '5' });
    expect(edited(decidePerpsTurn('collateral, on solana', which.open, PLAN)).input).toEqual({ ...PLAN, collateral: '5' });
    // A ticker alone does not make wallet talk an edit (review: chat).
    for (const message of ['switch to my ETH wallet', 'change wallet to the SOL one']) expect(kind(decidePerpsTurn(message, null, PLAN)), message).toBe('NONE');
  });
  it('leaves other readers\' requests alone and reads the common edit phrasings (review: chat, protocol-integrations)', () => {
    for (const message of ['Set up a weekly DCA of 10 USDC into SOL every Monday', 'Set a price alert if BTC drops below 60000', 'Crie um alerta se o SOL cair abaixo de 100',
      'Agende uma compra de 10 USDC de SOL toda semana'])
    {
      expect(kind(decidePerpsTurn(message, { kind: 'EDIT', plan: PLAN, value: null }, PLAN)), message).not.toBe('OPEN');
      expect(kind(decidePerpsTurn(message, null, PLAN)), message).not.toBe('OPEN');
    }
    expect(edited(decidePerpsTurn('troque a alavancagem para 3x', null, PLAN)).input).toEqual({ ...PLAN, leverage: '3' });
    // A relative change ("by N", "em N", "N more") is never read as the new value (review: workflow, chat). Build 005 (intentional change): it is now
    // applied to the plan's own value (collateral 20 USDC, leverage 2x here); one without a direction, a negative target or a multiplication is
    // asked or refused, never guessed.
    for (const [message, change] of [['increase the collateral by 5 USDC', { collateral: '25' }], ['aumente o colateral em 5 USDC', { collateral: '25' }],
      ['increase the leverage by 1', { leverage: '3' }], ['reduza a alavancagem em 1x', { leverage: '1' }], ['coloque 5 USDC a mais de colateral', { collateral: '25' }],
      ['change the collateral +5 USDC', { collateral: '25' }], ['make the leverage 1x higher', { leverage: '3' }], ['set the collateral 5 USDC higher', { collateral: '25' }],
      ['mude a alavancagem para 1x a mais', { leverage: '3' }], ['ajuste a alavancagem para 1x a menos', { leverage: '1' }]] as const)
      expect(edited(decidePerpsTurn(message, null, PLAN)).input, message).toEqual({ ...PLAN, ...change });
    for (const message of ['change the collateral by 5 USDC', 'mude o colateral em 5 USDC', 'mude o colateral para menos 5', 'change the collateral to minus 5 USDC', 'double the leverage'])
      expect(kind(decidePerpsTurn(message, null, PLAN)), message).toBe('REFUSED');
    // A slippage without its unit is refused with the slippage range, never offered as collateral or leverage.
    for (const message of ['set the slippage to 1', 'mude o slippage para 1']) expect(kind(decidePerpsTurn(message, null, PLAN)), message).toBe('REFUSED');
    for (const message of ['mude o slippage máximo para 1%', 'change the slippage to 1%', 'set 1% slippage', 'mude para 1% de slippage', 'set slippage: 1%', 'mude o slippage máximo de 1%'])
      expect(edited(decidePerpsTurn(message, null, PLAN)).input, message).toEqual({ ...PLAN, slippage: '100' });
    // Review (protocol-integrations): opens and closes read the same wordings, and a slippage they cannot read is refused, never the default.
    expect(open(decidePerpsTurn('Open a SOL long with 20 USDC and 2x leverage, 0.5% slippage', null)).slippage).toBe('50');
    expect(open(decidePerpsTurn('Open a SOL long with 20 USDC and 2x leverage, slippage: 0.5%', null)).slippage).toBe('50');
    expect(kind(decidePerpsTurn('Open a SOL long with 20 USDC and 2x leverage, slippage 0.5', null))).toBe('REFUSED');
    expect(decidePerpsTurn('close my SOL long with 1% slippage', null)).toMatchObject({ kind: 'CLOSE', request: { slippage: '100' } });
    expect(kind(decidePerpsTurn('change the collateral to \u27965 USDC', null, PLAN))).toBe('REFUSED');
    expect(edited(decidePerpsTurn('change the slippage to 1%', null, PLAN)).input).toEqual({ ...PLAN, slippage: '100' });
    expect(edited(decidePerpsTurn('mude para comprado', null, { ...PLAN, side: 'short' })).input).toEqual(PLAN);
    for (const message of ['change the collateral to −5 USDC', 'change the collateral to –5 USDC']) expect(kind(decidePerpsTurn(message, null, PLAN)), message).toBe('REFUSED');
    expect(ask(decidePerpsTurn('change it', null, PLAN)).text.EN).toMatch(/max slippage/);
  });
  it('final review: amounts, questions, released questions and close slippage are read exactly or refused', () => {
    // An amount is never read from inside a thousands-separated number (wallet-execution). Build 005 (intentional change): it is read whole with the
    // shared readers, so a number with one exact reading is read (1.234,56 and 12,345.67) and one with two ("1,234") is asked, never guessed.
    expect(open(decidePerpsTurn('abra um long de SOL com 1.234,56 USDC e 2x', null)).collateral).toBe('1234.56');
    expect(open(decidePerpsTurn('open a SOL long with 12,345.67 USDC and 2x', null)).collateral).toBe('12345.67');
    expect(edited(decidePerpsTurn('change collateral to 1,234.5 USDC', null, PLAN)).input).toEqual({ ...PLAN, collateral: '1234.5' });
    for (const message of ['open a SOL long with 1,234 USDC and 2x', 'abra um long de SOL com 1.234 USDC e 2x']) expect(kind(decidePerpsTurn(message, null)), message).toBe('REFUSED');
    // A question is never an answer or an edit, and a message about nothing in the plan releases an open edit question (chat).
    expect(kind(decidePerpsTurn('what is leverage?', { kind: 'EDIT', plan: PLAN, value: '5' }, PLAN))).toBe('NONE');
    expect(kind(decidePerpsTurn("what's the price of BTC?", { kind: 'EDIT', plan: PLAN, value: null }, PLAN))).toBe('NONE');
    for (const message of ['thanks', 'hello']) expect(kind(decidePerpsTurn(message, { kind: 'EDIT', plan: PLAN, value: null }, PLAN)), message).toBe('NONE');
    expect(kind(decidePerpsTurn('my perps', { kind: 'EDIT', plan: PLAN, value: null }, PLAN))).toBe('POSITIONS');
    // Close slippage: a decimal comma is a slippage, not a partial close; a named unreadable slippage is refused even after another refusal.
    expect(decidePerpsTurn('feche minha posição long de SOL com slippage de 0,5%', null)).toMatchObject({ kind: 'CLOSE', request: { slippage: '50' } });
    expect(decidePerpsTurn('close my 2 SOL long with slippage tolerance 1%', null)).toMatchObject({ kind: 'REFUSED' });
  });
  it('is never an edit without a plan, nor a new open, a close, a positions read or another kind of request', () => {
    expect(kind(decidePerpsTurn('Alterar para 1 USDC', null, null))).toBe('NONE');
    expect(open(decidePerpsTurn('Open a BTC short with 10 USDC and 3x leverage', null, PLAN))).toEqual({ ...PLAN, market: 'BTC', side: 'short', collateral: '10', leverage: '3' });
    expect(kind(decidePerpsTurn('Close my SOL long position', null, PLAN))).toBe('CLOSE');
    expect(kind(decidePerpsTurn('Show my open perpetual positions', null, PLAN))).toBe('POSITIONS');
    expect(kind(decidePerpsTurn('change it and send 5 USDC to my wallet', null, PLAN))).toBe('NONE');
    const which = ask(decidePerpsTurn('Alterar para 5', null, PLAN));
    expect(kind(decidePerpsTurn('swap 5 USDC to SOL', which.open, PLAN))).toBe('NONE');
    expect(refused(decidePerpsTurn('change to a limit order at 150', null, PLAN)).text.EN).toMatch(/only opens market positions/);
  });
});

// Build 005: the documented interpretation findings of PR #277, each on the plan FloFi would prepare (never on the reply alone).
describe('Build 005 Perps financial intent and numbers', () => {
  const PLAN = { operation: 'open' as const, market: 'SOL' as const, side: 'long' as const, collateral: '20', leverage: '2', slippage: '200' };
  const plan = (turn: PerpsTurn) => { if (turn.kind !== 'OPEN') throw new Error(`expected OPEN, got ${JSON.stringify(turn)}`); return turn; };
  const refusal = (turn: PerpsTurn) => { if (turn.kind !== 'REFUSED') throw new Error(`expected REFUSED, got ${JSON.stringify(turn)}`); return turn.text.EN; };
  const edit = (message: string, base = PLAN) => decidePerpsTurn(message, null, base, true);

  it('1. a relative collateral or leverage change is applied to the plan\'s own value, keeping every other field', () => {
    for (const [message, change] of [['add 5 USDC to the collateral', { collateral: '25' }], ['remove 2 USDC', { collateral: '18' }],
      ['remove 2 USDC from the collateral', { collateral: '18' }], ['take 2 USDC off the collateral', { collateral: '18' }], ['reduce collateral by 2 USDC', { collateral: '18' }],
      ['adicione 5 USDC ao colateral', { collateral: '25' }], ['retire 2 USDC do colateral', { collateral: '18' }], ['diminua o colateral em 2,5 USDC', { collateral: '17.5' }],
      ['add 1x to the leverage', { leverage: '3' }], ['add 0.5x to the leverage', { leverage: '2.5' }], ['suba a alavancagem em 1x', { leverage: '3' }]] as const) {
      const turn = plan(edit(message));
      expect(turn.input, message).toEqual({ ...PLAN, ...change });
      expect(turn.edited, message).toEqual([Object.keys(change)[0]]);
    }
    // An absolute value after a relative verb is that value.
    expect(plan(edit('reduce the leverage to 1.5x')).input).toEqual({ ...PLAN, leverage: '1.5' });
    expect(plan(edit('aumente o colateral para 30')).input).toEqual({ ...PLAN, collateral: '30' });
  });
  it('1. a relative change that cannot be read exactly, or would leave no collateral or an invalid leverage, is refused and the plan stays', () => {
    expect(refusal(edit('remove 20 USDC from the collateral'))).toMatch(/must be more than 0 USDC/);
    expect(refusal(edit('remove 1.5x of leverage'))).toMatch(/leverage is not valid/);
    expect(refusal(edit('double the collateral'))).toMatch(/^Say the new value/);
    expect(refusal(edit('change the collateral by 5 USDC'))).toMatch(/added or removed\?/);
    expect(refusal(edit('add 5 USDC and 1x'))).toMatch(/^Change one value at a time/);
    expect(refusal(edit('reduce the leverage'))).toMatch(/^By how much/);
    expect(refusal(edit('add 1,000 USDC to the collateral'))).toMatch(/could not read that amount/);
    expect(refusal(edit('change the collateral to minus 5 USDC'))).toMatch(/negative/);
    // Another destination, a question or an open position's margin is never an edit of the plan.
    expect(kind(edit('add 5 USDC to Aave'))).toBe('NONE');
    expect(kind(edit('can I add 5 USDC to the collateral?'))).toBe('NONE');
    expect(refusal(edit('add 5 USDC to my SOL long position'))).toMatch(/^Adding or removing collateral on an open position is not available/);
  });
  it('2. a partial close is never prepared as a full close, and a slippage is never read as a share of the position', () => {
    for (const message of ['close 50% of my SOL long', 'close half of my sol long', 'feche 50% da minha posição long de sol', 'close 50% of my sol long with 1% slippage',
      // PR #277 documented limitation: a number-first bps slippage followed by the share was prepared as a full close.
      'close my sol long with 50 bps slippage and 25%', 'close my SOL long, 1% slippage, 30%'])
      expect(refusal(decidePerpsTurn(message, null)), message).toMatch(/^Only a full close is available here/);
    expect(decidePerpsTurn('close my sol long with 1% slippage', null)).toMatchObject({ kind: 'CLOSE', request: { market: 'SOL', side: 'long', slippage: '100' } });
    expect(decidePerpsTurn('close my sol long, slippage 50 bps', null)).toMatchObject({ kind: 'CLOSE', request: { slippage: '50' } });
    expect(decidePerpsTurn('feche minha posição long de sol com slippage de 1,5%', null)).toMatchObject({ kind: 'CLOSE', request: { slippage: '150' } });
  });
  it('3. numbers: one exact reading is read, several are asked, malformed or negative ones are refused (never read as another value)', () => {
    const opened = (message: string) => plan(decidePerpsTurn(message, null)).input;
    expect(opened('open a SOL long with 1.000,50 USDC collateral and 2x').collateral).toBe('1000.5');
    expect(opened('open a SOL long with 1,000.50 USDC collateral and 2x').collateral).toBe('1000.5');
    expect(opened('abra um long de SOL com 20,5 USDC e 2,5x')).toMatchObject({ collateral: '20.5', leverage: '2.5' });
    for (const message of ['open a SOL long with 1,000 USDC collateral and 2x leverage', 'abra um long de SOL com 1.000 USDC e 2x', 'open a SOL long with 1 000 USDC and 2x'])
      expect(refusal(decidePerpsTurn(message, null)), message).toMatch(/could not read that amount safely/);
    for (const message of ['open a SOL long with 20 USDC and 2..5x', 'open a SOL long with 20 USDC and 1,000x'])
      expect(refusal(decidePerpsTurn(message, null)), message).toMatch(/leverage is not valid/);
    for (const message of ['open a SOL long with -5 USDC and 2x', 'open a sol long with 20 usdc and −2x', 'open a SOL long with –5 USDC and 2x'])
      expect(refusal(decidePerpsTurn(message, null)), message).toMatch(/^A negative amount is not valid here/);
    expect(refusal(edit('change the collateral to 20..5 USDC'))).toMatch(/could not read that amount/);
  });
  it('4. slippage: decimal percentages exactly, basis points, both languages; two different slippages are asked', () => {
    for (const [message, bps] of [['open a sol long with 20 usdc 2x slippage 1.1%', '110'], ['open a sol long with 20 usdc 2x slippage 0.5%', '50'],
      ['open a sol long with 20 usdc 2x 110 bps slippage', '110'], ['abra um long de sol com 20 usdc 2x slippage máximo de 1,5%', '150']] as const)
      expect(plan(decidePerpsTurn(message, null)).input.slippage, message).toBe(bps);
    expect(plan(edit('set slippage to 1.1%')).input).toEqual({ ...PLAN, slippage: '110' });
    expect(plan(edit('mude o slippage para 0,75%')).input).toEqual({ ...PLAN, slippage: '75' });
    expect(refusal(edit('set slippage to 1.234%'))).toMatch(/^Slippage must be between/);
    for (const turn of [decidePerpsTurn('open a sol long with 20 usdc 2x slippage 1% and slippage 2%', null), decidePerpsTurn('open a sol long with 20 usdc 2x 1% slippage, slippage 3%', null),
      edit('set slippage 1% and 2%'), decidePerpsTurn('close my sol long slippage 1% slippage 2%', null)])
      expect(refusal(turn)).toMatch(/^You named two different slippages/);
  });
  it('5. contextual edits change only the named field; questions and wallet talk never change the plan', () => {
    for (const [message, change] of [['troque para short', { side: 'short' }], ['coloque a alavancagem em 3x', { leverage: '3' }], ['coloque o colateral em 5 USDC', { collateral: '5' }],
      ['use 3x leverage instead', { leverage: '3' }], ['switch to short', { side: 'short' }], ['change it to a short', { side: 'short' }], ['mude a direção para short', { side: 'short' }],
      ['troque o mercado para BTC', { market: 'BTC' }]] as const)
      expect(plan(edit(message)).input, message).toEqual({ ...PLAN, ...change });
    for (const message of ['what if I use 3x?', 'is 3x leverage safe?', 'switch to my ETH wallet', 'use my ETH wallet', 'mude para a carteira ETH', 'use my BTC wallet',
      'troque 5 USDC por SOL'])
      expect(kind(edit(message)), message).toBe('NONE');
  });
});

// Build 006 (consolidated review, flofi-chat): a limit, a negation, a hypothetical or two changes at once never edit the plan; a slippage stated
// with a relative change is kept; other venues' positions are never Perps positions.
describe('Build 006 review corrections of the Perps reader', () => {
  const PLAN = { operation: 'open' as const, market: 'SOL' as const, side: 'long' as const, collateral: '20', leverage: '2', slippage: '200' };
  const edit = (message: string) => decidePerpsTurn(message, null, PLAN, true);
  it('never raises (or changes) the plan from a stated limit, a negation or a complaint', () => {
    for (const message of ['never use more than 2x leverage', "that's more than I'd like, max 2x leverage", '3x is higher than I want', 'não quero mais que 2x de alavancagem',
      "don't add 5 USDC to the collateral", "I don't want to use 5x leverage", 'nunca use mais de 3x']) {
      const turn = edit(message);
      expect(turn.kind, message).toBe('REFUSED');
      expect(turn.kind === 'REFUSED' && turn.text.EN, message).toMatch(/^That reads as a limit or a negation, so the plan was not changed/);
    }
    // Not phrased as a change at all: left to the other readers, and the plan stays.
    expect(kind(edit('at most 2x leverage please'))).toBe('NONE');
    // A max slippage is a value, not a limit on the plan.
    expect(edit('mude o slippage máximo de 1%')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, slippage: '100' } });
  });
  it('leaves a hypothetical to the other readers and another venue alone', () => {
    for (const message of ["if I use 5x leverage, what's my liquidation price", 'e se eu usar 5x', 'what if I add 5 USDC to the collateral', 'use 10 USDC on Kamino',
      'add 5 USDC to my staking position', 'set the Raydium position to 5 USDC'])
      expect(kind(edit(message)), message).toBe('NONE');
    for (const message of ['close my staking position', 'close my JLP position', 'show my Raydium positions', 'fechar minha posição de staking', 'show my Meteora positions'])
      expect(kind(decidePerpsTurn(message, null, null, true)), message).toBe('NONE');
  });
  it('one change at a time, and a slippage stated with a relative change is kept', () => {
    for (const message of ['add 5 USDC to the collateral and set the leverage to 3x', 'remove 5 USDC from the collateral and set leverage to 2x', 'add 5 USDC and 1x'])
      expect(edit(message)).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/^Change one value at a time/) } });
    expect(edit('add 5 USDC to the collateral, slippage 50 bps')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, collateral: '25', slippage: '50' } });
    expect(edit('remove 2 USDC from the collateral with 1% slippage')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, collateral: '18', slippage: '100' } });
    // A stated slippage is never the amount of a relative change (review: protocol-integrations).
    for (const message of ['raise the leverage with 1% slippage', 'increase the leverage, 50 bps slippage', 'aumente a alavancagem com slippage de 2%', 'add collateral with 2% slippage'])
      expect(edit(message), message).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/^By how much/) } });
    expect(edit('set slippage to 1 %')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, slippage: '100' } });
  });
  it('re-review: any negation form (typographic apostrophe, contractions, nem/evite), "take … up", "até N", and the gate only where an edit would run', () => {
    for (const message of ['I don’t want to use 5x leverage', "I can't use 5x leverage", "I didn't ask to use 5x leverage", "I wouldn't use 5x leverage",
      'nem pense em usar 5x de alavancagem', 'evite usar 5x de alavancagem'])
      expect(edit(message), message).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/^That reads as a limit or a negation/) } });
    for (const message of ['take the leverage up by 1x', 'take the collateral up by 5 USDC'])
      expect(edit(message), message).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/added or removed\?/) } });
    expect(edit('take 2 USDC off the collateral')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, collateral: '18' } });
    // Words that merely end in "nt" are not negations (final review: workflow): these common edits still apply.
    expect(edit('I want to change the leverage to 3x')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '3' } });
    expect(edit('set the collateral amount to 30 USDC')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, collateral: '30' } });
    expect(edit('change the current leverage to 3x')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '3' } });
    for (const message of ['I dont want to use 5x leverage', 'I cant use 5x leverage']) expect(edit(message), message).toMatchObject({ kind: 'REFUSED' });
    expect(edit('aumente a alavancagem até 3x')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '3' } });
    expect(edit('raise the leverage until 4x')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '4' } });
    expect(edit('aumente o colateral até 30 USDC')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, collateral: '30' } });
    // Not an edit, so not held by the edit gate: wallet talk and another reader's request keep their readers. A close mixed with a negation is refused
    // (final review: any negation fails closed) and asked to be said directly.
    expect(edit("Change of plans, I don't want the long anymore, close my SOL long")).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/^That reads as not wanting to do it/) } });
    for (const message of ['switch to my Solana wallet, not the ETH one', 'set an alert when BTC is more than 100k']) expect(kind(edit(message)), message).toBe('NONE');
  });
  it('a close that names a share, an amount or a fraction is partial (never a full close); two positions named ask for one', () => {
    for (const message of ['close 10 USDC of my SOL long', 'close 0.5 SOL of my SOL long', 'close 1.000 USDC of my SOL long', 'close 1/2 of my SOL long',
      'close a quarter of my BTC short', 'feche um terço da minha posição long de SOL', 'close some of my SOL long', 'close most of my SOL long',
      'close a portion of my SOL long', 'close a bit of my SOL long', 'feche um pouco do meu long de SOL', 'feche uma porção do long de sol'])
      expect(decidePerpsTurn(message, null), message).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/^Only a full close is available here/) } });
    expect(decidePerpsTurn('close my SOL long and my BTC long', null)).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/^Name the one position to close/) } });
    expect(decidePerpsTurn('close my sol long with 1% slippage', null)).toMatchObject({ kind: 'CLOSE', request: { market: 'SOL', side: 'long', slippage: '100' } });
  });
});

// Build 006 (final review: chat): a close or an open the owner says not to do, advice, or a negated answer never prepares a step.
describe('Build 006 final review: negated actions, advice and kept values', () => {
  const PLAN = { operation: 'open' as const, market: 'SOL' as const, side: 'long' as const, collateral: '20', leverage: '2', slippage: '200' };
  it('refuses a negated close or open and leaves advice to the other readers; polite or later instructions stay requests', () => {
    for (const message of ["don't close my SOL long", 'never close my BTC short', 'não feche meu long de SOL', 'não quero sair das minhas posições', "don't open a SOL long with 20 USDC and 2x"])
      expect(decidePerpsTurn(message, null, null, true), message).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/^That reads as not wanting to do it/) } });
    for (const message of ['should I close my SOL long?', 'how do I close a long?', 'e se eu fechar meu short de BTC?', 'should I close my positions?', 'should I open a SOL long with 20 USDC and 10x?'])
      expect(kind(decidePerpsTurn(message, null, null, true)), message).toBe('NONE');
    for (const message of ['can you close my SOL long?', 'feche meu long de SOL', 'close my sol long with 1% slippage'])
      expect(decidePerpsTurn(message, null, null, true), message).toMatchObject({ kind: 'CLOSE', request: { market: 'SOL', side: 'long' } });
    // Intentional (final review: fail-closed): any negation in a close or open refuses it, even a later instruction after a change of mind.
    expect(decidePerpsTurn("Change of plans, I don't want the long anymore, close my SOL long", null, null, true)).toMatchObject({ kind: 'REFUSED' });
    for (const message of ["I don't want a SOL long with 20 USDC and 2x", "Don't go long on SOL with 20 USDC and 2x", 'Never buy a SOL long with 20 USDC at 2x',
      'Não quero um long de SOL com 20 USDC e 2x', 'Não entre long em SOL com 20 USDC e 2x'])
      expect(decidePerpsTurn(message, null, null, true), message).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/^That reads as not wanting to do it/) } });
    for (const message of ['Is it a good idea to close my SOL long?', 'When should I close my SOL long?', 'Do you think I should close my SOL long?',
      'Você acha que devo fechar meu long de SOL?', 'Is it a good idea to open a SOL long with 20 USDC and 2x?'])
      expect(kind(decidePerpsTurn(message, null, null, true)), message).toBe('NONE');
    expect(decidePerpsTurn('could you open a SOL long with 20 USDC and 2x?', null)).toMatchObject({ kind: 'OPEN', input: { market: 'SOL', side: 'long', collateral: '20', leverage: '2' } });
    expect(decidePerpsTurn('please open a BTC short with 20 USDC and 3x', null)).toMatchObject({ kind: 'OPEN', input: { market: 'BTC', side: 'short', collateral: '20', leverage: '3' } });
  });
  it('a negated, advice or "what if" answer to "which position?" never selects that position', () => {
    const SOL_LONG = { position: 'So1Long', market: 'SOL' as const, side: 'long' as const, sizeUsd: '40120000' };
    const BTC_SHORT = { position: 'Btc1Short', market: 'BTC' as const, side: 'short' as const, sizeUsd: '60000000' };
    const which = { kind: 'CLOSE' as const, candidates: [SOL_LONG, BTC_SHORT], slippage: '200' };
    for (const message of ['not the SOL one', "don't close the SOL one", 'não feche o de SOL', 'keep SOL'])
      expect(decidePerpsTurn(message, which, null), message).toMatchObject({ kind: 'REFUSED', open: which });
    for (const message of ['should I close the SOL one?', 'what if I close the SOL one?']) expect(kind(decidePerpsTurn(message, which, null)), message).toBe('NONE');
    expect(decidePerpsTurn('the SOL one', which, null)).toMatchObject({ kind: 'CLOSE_SELECTED', input: { position: 'So1Long' } });
    expect(decidePerpsTurn('2', which, null)).toMatchObject({ kind: 'CLOSE_SELECTED', input: { position: 'Btc1Short' } });
  });
  it('a negated answer keeps the question open; "keep the leverage" asks again; informal "n" and "cannot" are negations', () => {
    const asked = { kind: 'OPEN' as const, field: 'leverage' as const, draft: { market: 'SOL' as const, side: 'long' as const, collateral: '20' } };
    for (const message of ["I don't want 5x", 'not 10x', 'não quero 5x'])
      expect(decidePerpsTurn(message, asked, null), message).toMatchObject({ kind: 'REFUSED', open: asked });
    expect(decidePerpsTurn('3x', asked, null)).toMatchObject({ kind: 'OPEN', input: { leverage: '3' } });
    // A limit instead of a value asks the same question again.
    expect(decidePerpsTurn('max 3x', asked, null)).toMatchObject({ kind: 'ASK', open: { kind: 'OPEN', field: 'leverage' } });
    const which = { kind: 'EDIT' as const, plan: PLAN, value: '5' };
    for (const message of ['keep the leverage', 'mantenha a alavancagem']) expect(kind(decidePerpsTurn(message, which, PLAN)), message).toBe('ASK');
    expect(decidePerpsTurn('5 USDC collateral', which, PLAN)).toMatchObject({ kind: 'OPEN', input: { ...PLAN, collateral: '5' } });
    for (const message of ['n quero usar 5x', 'ñ quero usar 5x', 'I cannot use 5x leverage'])
      expect(decidePerpsTurn(message, null, PLAN, true), message).toMatchObject({ kind: 'REFUSED' });
  });
});

/**
 * V2 Build 001: the interpretation findings left open in PR #278 (its "Documented limitations"), each on the turn the conversation engine acts on:
 * the prepared plan, the question FloFi asks, or that nothing is prepared. Real negations, advice and limits keep failing closed.
 */
describe('V2 Build 001: PR #278 interpretation findings', () => {
  const PLAN = { operation: 'open' as const, market: 'SOL' as const, side: 'long' as const, collateral: '20', leverage: '2', slippage: '200' };
  const FOCUS = { active: true, focus: true, offered: true } as const, ACTIVE = { active: true, offered: true } as const;
  const edit = (message: string) => decidePerpsTurn(message, null, PLAN, true);
  const text = (turn: PerpsTurn) => turn.kind === 'REFUSED' || turn.kind === 'ASK' ? turn.text.EN : `<${turn.kind}>`;
  const leverageAsked = { kind: 'OPEN' as const, field: 'leverage' as const, draft: { market: 'SOL' as const, side: 'long' as const, collateral: '20' } };

  it('Portuguese "no" is "in the", never a negation; English "no", informal negations and Portuguese negations still refuse', () => {
    expect(open(decidePerpsTurn('Abra um long no BTC com 20 USDC e 2x.', null))).toEqual({ operation: 'open', market: 'BTC', side: 'long', collateral: '20', leverage: '2', slippage: '200' });
    expect(decidePerpsTurn('Feche meu long no SOL.', null)).toMatchObject({ kind: 'CLOSE', request: { market: 'SOL', side: 'long' } });
    expect(ask(decidePerpsTurn('Quero abrir uma posição no ETH.', null, null, ACTIVE)).open).toMatchObject({ kind: 'OPEN', field: 'side', draft: { market: 'ETH' } });
    const which = { kind: 'CLOSE' as const, candidates: [SOL_LONG, BTC_SHORT], slippage: '200' };
    expect(decidePerpsTurn('no 1', which)).toMatchObject({ kind: 'CLOSE_SELECTED', input: { position: SOL_LONG.position } });
    for (const message of ['No, close my SOL long', 'no more, open a SOL long with 20 USDC and 2x', 'nah, close my SOL long', 'nope, open a BTC short with 20 USDC and 3x',
      'Não feche meu long no SOL', 'não abra um long no BTC com 20 USDC e 2x', 'n feche meu long no SOL'])
      expect(text(decidePerpsTurn(message, null, null, true)), message).toMatch(/^That reads as not wanting to do it/);
    expect(edit('nah, set the leverage to 3x')).toMatchObject({ kind: 'REFUSED', text: { EN: expect.stringMatching(/^That reads as a limit or a negation/) } });
    expect(decidePerpsTurn('nope, 5x', leverageAsked)).toMatchObject({ kind: 'REFUSED', open: leverageAsked });
  });
  it('"no máximo", "até", "up to" and "less than" in a new open are limits, never the value: that field is asked, the rest is kept', () => {
    for (const message of ['Abra um long no SOL com 20 USDC e no máximo 3x', 'Abra um long de SOL com 20 USDC e alavancagem até 3x', 'open a SOL long with 20 USDC up to 3x',
      'Open a SOL long with 20 USDC and less than 3x leverage', 'open a SOL long with 20 USDC and 3x max', 'open a SOL long with 20 USDC and at most 3x leverage']) {
      const asked = ask(decidePerpsTurn(message, null));
      expect(asked.open, message).toEqual({ kind: 'OPEN', field: 'leverage', draft: { market: 'SOL', side: 'long', collateral: '20' } });
      expect(asked.text.EN, message).toMatch(/^That is a limit, not a leverage/);
      expect(asked.text.PT, message).toMatch(/^Isso é um limite, não uma alavancagem/);
    }
    expect(ask(decidePerpsTurn('Open a SOL long with up to 50 USDC and 2x', null)).open).toEqual({ kind: 'OPEN', field: 'collateral', draft: { market: 'SOL', side: 'long', leverage: '2' } });
    // The same limit answering the question asks it again, in both languages (até / up to symmetric); a max slippage stays a value.
    for (const answer of ['até 3x', 'up to 3x', 'no máximo 3x', 'less than 3x']) expect(decidePerpsTurn(answer, leverageAsked), answer).toMatchObject({ kind: 'ASK', open: leverageAsked });
    expect(open(decidePerpsTurn('open a SOL long with 20 USDC and 2x, max slippage 1%', null)).slippage).toBe('100');
    // With a change verb both are the new value of the plan.
    expect(edit('raise the leverage up to 4x')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '4' } });
    expect(edit('aumente a alavancagem até 4x')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '4' } });
  });
  it('advice is never a request, even when polite; explicit polite requests still are', () => {
    for (const message of ['Can you tell me if I should close my SOL long?', 'could you tell me whether I should close my SOL long', 'Você acha que devo fechar minha posição?',
      'você acha que devo fechar meu long de SOL', 'Would it be better to close my SOL long?', 'is it worth closing my SOL long'])
      expect(kind(decidePerpsTurn(message, null, null, FOCUS)), message).toBe('NONE');
    for (const message of ['Would it be better to set the leverage to 3x?', 'would it be better to set the leverage to 3x', 'seria melhor colocar a alavancagem em 3x'])
      expect(kind(decidePerpsTurn(message, null, PLAN, true)), message).toBe('NONE');
    for (const message of ['can you close my SOL long?', 'você pode fechar meu long de SOL?', 'please close my SOL long', 'pode fechar ela'])
      expect(kind(decidePerpsTurn(message, null, null, FOCUS)), message).toBe('CLOSE');
    for (const message of ['can you set the leverage to 3x', 'could you change the leverage to 3x?', 'pode mudar a alavancagem para 3x'])
      expect(edit(message), message).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '3' } });
  });
  it('a condition, a time or a cancellation is never turned into an operation now', () => {
    for (const message of ['Close my SOL long if it drops.', 'Close my position tomorrow.', 'Close when SOL reaches 150.', 'feche meu long de SOL quando o SOL cair para 120',
      'Feche minha posição amanhã', 'close it once SOL hits 200', 'Abra um long de SOL com 20 USDC e 2x amanhã', 'open a SOL long with 20 USDC and 2x when BTC drops'])
      expect(text(decidePerpsTurn(message, null, null, FOCUS)), message).toMatch(/^FloFi only prepares an operation to run now/);
    expect(text(edit('set the leverage to 3x tomorrow'))).toMatch(/^FloFi only prepares an operation to run now/);
    for (const message of ['Cancel the SOL long with 20 USDC and 2x.', 'cancela o long de SOL com 20 USDC e 2x', 'forget the SOL long with 20 USDC and 2x', 'cancel the close of my SOL long'])
      expect(text(decidePerpsTurn(message, null, null, FOCUS)), message).toMatch(/^That reads as cancelling, so nothing was prepared or changed/);
    expect(text(edit('cancel the leverage change to 3x'))).toMatch(/^That reads as cancelling/);
    for (const message of ['Forget that operation.', 'esquece isso', 'cancel']) expect(kind(decidePerpsTurn(message, leverageAsked)), message).toBe('CANCELLED');
    for (const message of ["Don't open that position.", 'não feche ela', "don't close it"]) expect(text(decidePerpsTurn(message, null, null, FOCUS)), message).toMatch(/^That reads as not wanting/);
    // Never an open or a close, with or without context.
    for (const message of ['Forget that operation.', "Don't open that position."]) expect(['OPEN', 'CLOSE'], message).not.toContain(kind(decidePerpsTurn(message, null, PLAN, true)));
  });
  it('a relative edit agrees with its direction and its position, "from 5x to 3x" is one change, and "2x more" is never guessed', () => {
    expect(text(edit('increase the leverage to 1x'))).toMatch(/^The direction and the value you named disagree/);
    expect(text(edit('reduce the collateral to 30 USDC'))).toMatch(/^The direction and the value you named disagree/);
    expect(text(edit('aumente o colateral para 10 USDC'))).toMatch(/^The direction and the value you named disagree/);
    expect(edit('increase the leverage to 3x')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '3' }, edited: ['leverage'] });
    for (const message of ['add 5 USDC to the BTC short collateral', 'aumente a alavancagem do short em 1x', 'add 1x of leverage to my ETH long'])
      expect(text(edit(message)), message).toMatch(/^The prepared plan is a SOL Long, and that names another position/);
    expect(edit('add 5 USDC to the SOL long collateral')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, collateral: '25' } });
    for (const [message, change] of [['change the leverage from 2x to 3x', { leverage: '3' }], ['reduce the leverage from 2x to 1.5x', { leverage: '1.5' }],
      ['mude a alavancagem de 2x para 3x', { leverage: '3' }], ['mude o colateral de 20 para 30 USDC', { collateral: '30' }], ['increase the collateral from 20 USDC to 25 USDC', { collateral: '25' }]] as const) {
      const turn = edit(message);
      expect(turn, message).toMatchObject({ kind: 'OPEN', input: { ...PLAN, ...change } });
      expect(turn.kind === 'OPEN' && turn.edited, message).toEqual([Object.keys(change)[0]]);
    }
    expect(text(edit('change the leverage from 5x to 3x'))).toBe('The plan\'s leverage is 2x, so nothing changed. Say the new value, for example "set the leverage to 3x".');
    expect(text(edit('mude o colateral de 50 para 30 USDC'))).toMatch(/^The plan's collateral is 20 USDC, so nothing changed/);
    for (const message of ['make the leverage 2x more', 'add 3 times more collateral', 'coloque 2x mais de alavancagem', 'use 2 vezes mais colateral'])
      expect(text(edit(message)), message).toMatch(/^That could mean adding that amount or multiplying by it/);
    // Additive wordings already read exactly stay additive.
    expect(edit('make the leverage 1x higher')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '3' } });
    expect(edit('mude a alavancagem para 1x a mais')).toMatchObject({ kind: 'OPEN', input: { ...PLAN, leverage: '3' } });
  });
  it('a partial close in words or numbers is never a full close, and a slippage is never a share', () => {
    for (const message of ['Fifty percent.', 'Vinte por cento.', '50%', 'metade', 'Close partly.', 'Close half of my position.', 'Close a fraction of my position.',
      'feche uma parte da minha posição', 'close twenty five percent of it', 'fecha só metade'])
      expect(text(decidePerpsTurn(message, null, null, FOCUS)), message).toMatch(/^Only a full close is available here/);
    for (const message of ['close fifty percent of my SOL long', 'feche vinte por cento do meu long de SOL', 'close my SOL long partly', 'close a fraction of my SOL long'])
      expect(text(decidePerpsTurn(message, null)), message).toMatch(/^Only a full close is available here/);
    // Answering "which position?", the share is refused and the question stays.
    const which = { kind: 'CLOSE' as const, candidates: [SOL_LONG, SOL_SHORT], slippage: '200' };
    expect(decidePerpsTurn('Fifty percent', which)).toMatchObject({ kind: 'REFUSED', open: which });
    // A slippage written in words or with "percent" is a slippage FloFi cannot read exactly: refused with its range, never a partial close or the default.
    for (const message of ['close my SOL long with slippage of one percent', 'close my SOL long with 1 percent slippage'])
      expect(text(decidePerpsTurn(message, null)), message).toMatch(/^Slippage must be between/);
    expect(decidePerpsTurn('close my SOL long with 1% slippage', null)).toMatchObject({ kind: 'CLOSE', request: { slippage: '100' } });
  });
});

/** V2 Build 001: questions about the actual positions, and closes resolved against the conversation (the engine reads and resolves them). */
describe('V2 Build 001: contextual position questions and closes', () => {
  const text = (turn: PerpsTurn) => turn.kind === 'REFUSED' || turn.kind === 'ASK' ? turn.text.EN : `<${turn.kind}>`;
  const FOCUS = { active: true, focus: true, offered: true } as const, ACTIVE = { active: true, offered: true } as const, OFFERED = { active: false, offered: true } as const;
  it('reads the reported questions as read-only questions about the actual positions, in both languages', () => {
    for (const [message, topic] of [['Fui liquidada?', 'LIQUIDATED'], ['fui liquidado', 'LIQUIDATED'], ['Qual meu preço de liquidação?', 'LIQUIDATION_PRICE'],
      ['Estou perto de ser liquidada?', 'NEAR_LIQUIDATION'], ['Estou no lucro?', 'PNL'], ['Quanto estou ganhando?', 'PNL'], ['Quanto estou perdendo?', 'PNL'],
      ['Minha posição continua aberta?', 'OPEN_STATUS'], ['Quanto tenho de colateral?', 'COLLATERAL'], ['Qual minha alavancagem?', 'LEVERAGE'],
      ['What is my current PnL?', 'PNL'], ['Am I close to liquidation?', 'NEAR_LIQUIDATION'], ['Is my position still open?', 'OPEN_STATUS'],
      ['was I liquidated?', 'LIQUIDATED'], ["what's my entry price?", 'ENTRY']] as const)
      expect(decidePerpsTurn(message, null, null, ACTIVE), message).toEqual({ kind: 'INFO', request: { topic, market: null, side: null } });
    // A direction or Perps named is a Perps question anywhere; the position it names is kept.
    expect(decidePerpsTurn('What is my SOL long PnL?', null)).toEqual({ kind: 'INFO', request: { topic: 'PNL', market: 'SOL', side: 'long' } });
    expect(decidePerpsTurn('minha posição perps foi liquidada?', null)).toMatchObject({ kind: 'INFO', request: { topic: 'LIQUIDATED' } });
    // Outside a Perps conversation a liquidation or PnL question may be about lending: left to the other readers.
    for (const message of ['Fui liquidada?', 'What is my current PnL?', 'Am I close to liquidation?']) expect(kind(decidePerpsTurn(message, null)), message).toBe('NONE');
    // A concept, a hypothetical, an action question or another kind of position is never an answer about the position.
    for (const message of ['what is leverage?', 'qual o preço de liquidação se eu usar 5x?', 'can I add 5 USDC to the collateral?', 'what is my liquidity position PnL?', 'what is a liquidation?'])
      expect(kind(decidePerpsTurn(message, null, null, ACTIVE)), message).not.toBe('INFO');
  });
  it('resolves natural closes against the conversation: by reference only with a position just read', () => {
    for (const message of ['Remove minha posição.', 'Remove.', 'Fecha ela.', 'Fecha essa posição.', 'Quero sair dessa posição.', 'Close it.', 'Remove my position.', 'Exit this trade.',
      'remove', 'encerra', 'zera tudo'])
      expect(decidePerpsTurn(message, null, null, FOCUS), message).toEqual({ kind: 'CLOSE', request: { market: null, side: null, slippage: '200' } });
    expect(decidePerpsTurn('Encerra meu long.', null, null, FOCUS)).toMatchObject({ kind: 'CLOSE', request: { market: null, side: 'long' } });
    expect(decidePerpsTurn('fecha a de SOL', null, null, FOCUS)).toMatchObject({ kind: 'CLOSE', request: { market: 'SOL' } });
    // A Perps conversation without a fresh read: a position named closes; a reference alone ("remove", "close it") stays with the other readers
    // (it may mean the prepared step).
    expect(kind(decidePerpsTurn('Remove my position.', null, null, ACTIVE))).toBe('CLOSE');
    for (const message of ['Remove.', 'Close it.', 'fecha ela']) expect(kind(decidePerpsTurn(message, null, null, ACTIVE)), message).toBe('NONE');
    // Collateral removal or a share is never a full close; a workflow step, liquidity or lending stays with its readers.
    expect(text(decidePerpsTurn('remove collateral from my position', null, null, FOCUS))).toMatch(/^Adding or removing collateral on an open position is not available/);
    for (const message of ['remove step 2', 'remova a etapa de swap', 'remove my liquidity position', 'withdraw from my Kamino position', 'remove the recipient Maria'])
      expect(['CLOSE', 'ASK'], message).not.toContain(kind(decidePerpsTurn(message, null, null, FOCUS)));
  });
  it('asks which kind of position when nothing says, keeps the owner\'s own words, and resumes them with the answer', () => {
    const asked = ask(decidePerpsTurn('remove minha posicao', null, null, OFFERED));
    expect(asked.open).toEqual({ kind: 'TARGET', request: 'remove minha posicao', jupiter: false });
    expect(asked.options).toEqual({ EN: ['Jupiter Perps', 'Liquidity', 'Lending'], PT: ['Jupiter Perps', 'Liquidez', 'Empréstimo'] });
    expect(asked.text.PT).toMatch(/^Qual posição você quer fechar\? A FloFi pode fechar uma posição na Jupiter Perps/);
    for (const answer of ['perps', 'Perps', 'Jupiter Perps', 'na perps', 'a posição perps', 'perpetual']) expect(decidePerpsTurn(answer, asked.open), answer).toEqual({ kind: 'CLOSE', request: { market: null, side: null, slippage: '200' } });
    // "Jupiter" alone names Perps or Lend: asked, never assumed.
    const jupiter = ask(decidePerpsTurn('jupiter', asked.open));
    expect(jupiter.open).toEqual({ kind: 'TARGET', request: 'remove minha posicao', jupiter: true });
    expect(jupiter.options.EN).toEqual(['Jupiter Perps', 'Jupiter Lend']);
    expect(kind(decidePerpsTurn('Jupiter Perps', jupiter.open))).toBe('CLOSE');
    expect(decidePerpsTurn('Jupiter Lend', jupiter.open)).toEqual({ kind: 'HANDOFF', text: 'remove minha posicao (jupiter lend)' });
    expect(decidePerpsTurn('lend', jupiter.open)).toEqual({ kind: 'HANDOFF', text: 'remove minha posicao (jupiter lend)' });
    for (const [answer, handoff] of [['Liquidez', 'remove minha posicao (liquidez)'], ['Lending', 'remove minha posicao (lending)'], ['orca', 'remove minha posicao (orca)']] as const)
      expect(decidePerpsTurn(answer, asked.open), answer).toEqual({ kind: 'HANDOFF', text: handoff });
    // The kept request is checked again: a share is still partial once Perps is named.
    expect(text(decidePerpsTurn('perps', ask(decidePerpsTurn('close half of my position', null, null, OFFERED)).open))).toMatch(/^Only a full close is available here/);
    // A new request replaces the question; Perps not offered (no Solana wallet, not served) leaves the words to the other readers.
    expect(kind(decidePerpsTurn('show my perps positions', asked.open))).toBe('POSITIONS');
    expect(kind(decidePerpsTurn('cancel', asked.open))).toBe('CANCELLED');
    expect(kind(decidePerpsTurn('remove minha posicao', null, null, false))).toBe('NONE');
    expect(kind(decidePerpsTurn('remove minha posicao de liquidez', null, null, OFFERED))).toBe('NONE');
  });
});

// Build 002 (Perps natural-language intent, PR #280 findings): a margin change, a time, a half position or a hypothetical is never read as a full
// close (or an open) of the position now; supported direct closes and questions about the actual positions keep working.
describe('Build 002 Perps intent disambiguation', () => {
  const CONVERSATION = { active: true, offered: true }, READ_FOCUS = { active: true, focus: true, offered: true }, NOWHERE = { active: false, offered: true };
  const contexts = [CONVERSATION, READ_FOCUS] as const;
  const refusedWith = (turn: PerpsTurn, pattern: RegExp) => { expect(turn.kind).toBe('REFUSED'); expect(turn.kind === 'REFUSED' && turn.text.EN).toMatch(pattern); };
  it('"remove collateral from my SOL" is a margin change (not available), never a full close: EN and PT', () => {
    for (const context of contexts) for (const message of ['Remove collateral from my SOL', 'take collateral out of my SOL', 'remova colateral do meu SOL',
      'tira a garantia do meu SOL', 'retire margem do meu SOL'])
      refusedWith(decidePerpsTurn(message, null, null, context), /collateral on an open position is not available/);
    // Collateral of another kind of position stays with its own reader.
    expect(kind(decidePerpsTurn('withdraw my collateral from kamino', null, null, CONVERSATION))).toBe('NONE');
  });
  it('a close at a later time ("in an hour", "em uma hora", "after lunch", "à meia-noite") is refused as not available, never an immediate close', () => {
    for (const message of ['Close my SOL long in an hour', 'close my SOL long in half an hour', 'close my SOL long within a few minutes', 'close my SOL long after lunch',
      'fecha meu long de SOL em uma hora', 'feche minha posição de SOL dentro de meia hora', 'fecha minha posição de SOL de noite'])
      for (const context of contexts) refusedWith(decidePerpsTurn(message, null, null, context), /only prepares an operation to run now/);
    for (const message of ['close it in an hour', 'close it at midnight', 'fecha ela à meia-noite', 'fecha ela em uma hora'])
      refusedWith(decidePerpsTurn(message, null, null, READ_FOCUS), /only prepares an operation to run now/);
    // "Half an hour" is a time, not half of the position.
    refusedWith(decidePerpsTurn('close my SOL long in half an hour', null), /only prepares an operation to run now/);
  });
  it('"feche meia posição de SOL" is a partial close (not available), never a full close: EN and PT', () => {
    for (const context of contexts) for (const message of ['Feche meia posição de SOL', 'fecha meia posicao', 'feche meio long de SOL', 'close half my SOL long'])
      refusedWith(decidePerpsTurn(message, null, null, context), /Only a full close is available here/);
    expect(decidePerpsTurn('Feche meia posição de SOL', null, null, CONVERSATION).kind === 'REFUSED'
      && (decidePerpsTurn('Feche meia posição de SOL', null, null, CONVERSATION) as Extract<PerpsTurn, { kind: 'REFUSED' }>).text.PT).toMatch(/Só o fechamento total/);
  });
  it('a hypothetical is a question for the other readers: never a close, an open, a positions read or a "which position?" question', () => {
    for (const message of ['hypothetically, close my SOL long', 'suppose I close my SOL long', 'What if I closed my SOL long?', 'If I closed my SOL long, how much would I get?',
      'imagine I open a SOL long with 20 USDC and 2x', 'e se eu fechasse minha posição de SOL?', 'se eu fechar minha posição de SOL, quanto recebo?',
      'e se eu abrisse um long de SOL com 20 USDC e 2x?', 'o que acontece se eu fechar minha posição de SOL?', 'what would my PnL be if SOL dropped 10%?',
      'se o SOL cair 10%, fui liquidado?', 'if SOL drops to 100 would I be liquidated?'])
      for (const context of [false, NOWHERE, CONVERSATION, READ_FOCUS]) expect(kind(decidePerpsTurn(message, null, null, context)), `${message} ${JSON.stringify(context)}`).toBe('NONE');
    // A conditional instruction is still an instruction: said as not available, never dropped into a close now.
    for (const message of ['close my SOL long if it drops', 'if SOL drops, close my long']) refusedWith(decidePerpsTurn(message, null), /only prepares an operation to run now/);
  });
  it('keeps supported direct closes, positions reads and questions about the actual positions (read fresh by the caller)', () => {
    const close = (turn: PerpsTurn) => { expect(turn.kind).toBe('CLOSE'); return turn.kind === 'CLOSE' ? turn.request : null; };
    expect(close(decidePerpsTurn('fecha ela', null, null, READ_FOCUS))).toEqual({ market: null, side: null, slippage: '200' });
    expect(close(decidePerpsTurn('fecha minha posição', null, null, CONVERSATION))).toEqual({ market: null, side: null, slippage: '200' });
    expect(close(decidePerpsTurn('close my BTC long', null))).toEqual({ market: 'BTC', side: 'long', slippage: '200' });
    expect(close(decidePerpsTurn('feche minha posição de SOL', null, null, CONVERSATION))).toEqual({ market: 'SOL', side: null, slippage: '200' });
    for (const [message, topic] of [['what is my PnL?', 'PNL'], ['would you tell me my PnL?', 'PNL'], ['fui liquidada?', 'LIQUIDATED']] as const) {
      const turn = decidePerpsTurn(message, null, null, CONVERSATION);
      expect(turn.kind === 'INFO' && turn.request.topic, message).toBe(topic);
    }
    expect(kind(decidePerpsTurn('veja se minha posição de SOL está aberta', null, null, CONVERSATION))).toBe('POSITIONS');
  });
  it('review: lending collateral, an opening time, a value said with "let\'s say" and "por meio de" keep their meaning', () => {
    // Adding or withdrawing collateral that names only an asset stays with the other readers (it may be lending); never a Perps close.
    for (const message of ['withdraw my SOL collateral', 'add 1 SOL as collateral', 'sacar meu colateral de SOL', 'withdraw my ETH collateral from Save'])
      expect(kind(decidePerpsTurn(message, null, null, CONVERSATION)), message).toBe('NONE');
    // When the position was opened names it; it is not when to close it.
    expect(decidePerpsTurn('close the SOL short I opened this morning', null, null, READ_FOCUS)).toEqual({ kind: 'CLOSE', request: { market: 'SOL', side: 'short', slippage: '200' } });
    expect(kind(decidePerpsTurn('feche a posição que abri hoje de manhã', null, null, READ_FOCUS))).toBe('CLOSE');
    // "Let's say 20 USDC" gives a value; only "let's say that I close…" frames a hypothetical.
    expect(open(decidePerpsTurn("open a SOL long, let's say 20 USDC and 2x", null))).toMatchObject({ market: 'SOL', side: 'long', collateral: '20', leverage: '2' });
    expect(ask(decidePerpsTurn('digamos 20 USDC', { kind: 'OPEN', field: 'collateral', draft: { market: 'SOL', side: 'long' } } as PerpsQuestion)).open).toMatchObject({ field: 'leverage' });
    expect(kind(decidePerpsTurn("let's say that I close my SOL long", null, null, CONVERSATION))).toBe('NONE');
    // "Por meio da Jupiter" is how, not half; "tô meio preocupado" is a mood.
    expect(kind(decidePerpsTurn('feche minha posição de SOL por meio da Jupiter', null, null, CONVERSATION))).toBe('CLOSE');
    expect(kind(decidePerpsTurn('fecha ela, tô meio preocupado', null, null, READ_FOCUS))).toBe('CLOSE');
    // Reading or a close that returns the collateral is not a margin change; a polite question about now is still read fresh.
    for (const message of ["take a look at my SOL long's collateral", 'pull up my SOL long margin']) expect(kind(decidePerpsTurn(message, null, null, CONVERSATION)), message).toBe('NONE');
    expect(kind(decidePerpsTurn('close my SOL long and take the collateral back', null, null, CONVERSATION))).toBe('CLOSE');
    expect(decidePerpsTurn('qual seria meu PnL?', null, null, CONVERSATION)).toMatchObject({ kind: 'INFO', request: { topic: 'PNL' } });
    expect(kind(decidePerpsTurn('você poderia fechar minha posição?', null, null, NOWHERE))).toBe('ASK');
  });
  it('review: the answer to "which position?" or to an open\'s question never turns a share, a time or a margin change into that operation now', () => {
    const which: PerpsQuestion = { kind: 'CLOSE', candidates: [SOL_LONG, BTC_SHORT], slippage: '200' };
    for (const [message, pattern] of [['half of the SOL one', /Only a full close/], ['metade do SOL', /Only a full close/], ['the SOL one, 50%', /Only a full close/],
      ['SOL long in an hour', /run now/], ['o de SOL amanhã', /run now/], ['SOL long at the end of the week', /run now/]] as const) {
      const turn = decidePerpsTurn(message, which, null, READ_FOCUS);
      refusedWith(turn, pattern); expect(turn.kind === 'REFUSED' && turn.open, message).toEqual(which);
    }
    for (const message of ['the SOL one', 'o de SOL', '1', 'BTC short']) expect(kind(decidePerpsTurn(message, which, null, READ_FOCUS)), message).toBe('CLOSE_SELECTED');
    const collateral: PerpsQuestion = { kind: 'OPEN', field: 'collateral', draft: { market: 'SOL', side: 'long', leverage: '2' } };
    for (const message of ['20 USDC in an hour', '20 USDC tomorrow', '20 USDC if SOL drops', '20 USDC quando o SOL cair']) refusedWith(decidePerpsTurn(message, collateral), /run now/);
    expect(open(decidePerpsTurn('20 USDC', collateral))).toMatchObject({ collateral: '20', leverage: '2' });
  });
  it('review: a margin change or taking leverage, profit or funds out is never a full close; more ways to say a time or a hypothetical', () => {
    for (const message of ['remova a margem da minha posição alavancada de SOL', 'remove collateral from my SOL leverage position', 'remove leverage from my SOL long', 'tira a alavancagem do meu long de SOL'])
      refusedWith(decidePerpsTurn(message, null, null, CONVERSATION), /collateral on an open position is not available/);
    for (const message of ['remove the profit from my SOL long', 'tira o lucro do meu long de SOL', 'remove USDC from my SOL long', 'close my SOL long halfway'])
      refusedWith(decidePerpsTurn(message, null), /Only a full close is available here/);
    expect(kind(decidePerpsTurn('remove my SOL long', null))).toBe('CLOSE');
    // Review (chat): a full close's own proceeds are not taken out of the position — still the supported full close.
    for (const message of ['close my SOL long and take the profit', 'fecha meu long de SOL e tira o lucro', 'close my SOL long to take my profits'])
      expect(decidePerpsTurn(message, null), message).toEqual({ kind: 'CLOSE', request: { market: 'SOL', side: 'long', slippage: '200' } });
    expect(decidePerpsTurn('close it and take the money', null, null, READ_FOCUS)).toEqual({ kind: 'CLOSE', request: { market: null, side: null, slippage: '200' } });
    refusedWith(decidePerpsTurn('close my SOL long and take the leverage off', null), /collateral on an open position is not available/);
    expect(kind(decidePerpsTurn('close my SOL long and take the profit to my wallet', null))).toBe('CLOSE');
    expect(kind(decidePerpsTurn('close my SOL long and take the profit now', null))).toBe('CLOSE');
    expect(kind(decidePerpsTurn('can you close my SOL long and take the profit?', null))).toBe('CLOSE');
    // Only when the message is that close: a close in a purpose or time clause, another position or a destination keeps the refusal.
    for (const message of ['remove the profit from my SOL long to close my loan', 'take the profit from my SOL long before I close it', 'tira o lucro do meu long de SOL antes de fechar',
      'tira o lucro do meu long de SOL pra fechar o mês no positivo', 'close my SOL long and take the profit to Kamino', 'close my SOL long and take the money to my other wallet',
      'close my SOL long and take the profit out to Bob', 'fecha meu long de SOL, tira o lucro e manda pro João', 'close my SOL long, take the profit to my wallet and the rest to Bob',
      'close my SOL long and take the profit as SOL', 'close my SOL long, take the profit and go long again', 'close my SOL long, remove the size and take the money',
      'close my SOL long, remove the USDC and take the profit'])
      expect(decidePerpsTurn(message, null, null, READ_FOCUS).kind, message).toBe('REFUSED');
    for (const message of ['close my SOL long on Friday', 'close my SOL long soon', 'close my SOL long in a while', 'close my SOL long in 2h', 'close my SOL long at 15:00',
      'fecha meu long de SOL na sexta', 'fecha meu long de SOL em breve', 'fecha minha posição de SOL em 30min', 'fecha meu long de SOL no fim de semana', 'open a SOL long with 20 USDC and 2x on Friday'])
      refusedWith(decidePerpsTurn(message, null, null, READ_FOCUS), /run now/);
    for (const message of ['fecha a segunda posição', 'fecha logo minha posição de SOL', 'close my SOL long now']) expect(kind(decidePerpsTurn(message, null, null, READ_FOCUS)), message).toBe('CLOSE');
    for (const message of ['assume I close my SOL long', 'theoretically, close my SOL long', 'in theory, close my SOL long', 'vamos supor que eu feche meu long de SOL',
      'suponhamos que eu feche meu long de SOL', 'assume I open a SOL long with 20 USDC and 2x']) expect(kind(decidePerpsTurn(message, null, null, CONVERSATION)), message).toBe('NONE');
    // The prepared plan is not edited by a hypothetical, nor now by a change asked for later.
    const plan = { operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' } as const;
    expect(kind(decidePerpsTurn('hypothetically, set the leverage to 3x', null, plan, CONVERSATION))).toBe('NONE');
    refusedWith(decidePerpsTurn('change the collateral to 30 USDC in an hour', null, plan, CONVERSATION), /run now/);
    expect(kind(decidePerpsTurn('set the leverage to 3x', null, plan, CONVERSATION))).toBe('OPEN');
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P03/P05/P06): the private-request boundary and the local reader agree. A request the reader understands as
// money going into the private balance, or a look at it, is private however it is phrased; ordinary uses of "private" stay ordinary.
import { describe, expect, it } from 'vitest';
import { parseCloakIntent, privateAgentQuestion, privateFollowUp, type CloakSeed } from './cloak-intent';
import { requestsPrivacy, requestsPrivateOperation } from './copilot-conversation';

describe('private requests are recognised before any public agent sees them (PT and EN)', () => {
  it.each<[string, CloakSeed['kind'], Partial<CloakSeed>?]>([
    // The owner-reported phrase, word for word.
    ['Você pode adicionar saldo na minha Solana privada?', 'deposit'],
    ['Quero adicionar saldo à minha conta privada.', 'deposit'],
    ['Quero colocar saldo na minha Solana privada.', 'deposit'],
    ['Como deposito dinheiro na Cloak?', 'deposit'],
    ['Deposite 5 USDC no meu saldo privado.', 'deposit', { asset: 'USDC', amount: '5' }],
    ['Quanto tenho na minha carteira privada?', 'balance'],
    ['Quero enviar SOL de forma privada.', 'transfer', { asset: 'SOL' }],
    ['Quero retirar meu saldo privado.', 'withdraw'],
    ['Add funds to my private Solana account.', 'deposit'],
    ['Deposit USDC into my private balance.', 'deposit', { asset: 'USDC' }],
    ['How much do I have in my Cloak account?', 'balance'],
  ])('%s', (text, kind, fields = {}) => {
    expect(requestsPrivacy(text)).toBe(true);
    expect(parseCloakIntent(text)).toEqual({ kind, ...fields });
  });

  it.each([
    // Explanations, key material and other meanings of "private" are not private operations.
    'What is a private key?', 'O que é privacidade na blockchain?', 'Add my private key to my wallet', 'Is my data private?', 'Make this workflow private',
    'Add a private note to my workflow', 'Private equity funds are interesting', 'Keep my plan private',
    // A send to the person's own wallet, or a payee called "private", keeps its existing ordinary handling.
    'send 1 SOL to my private wallet', 'envie 10 USDC para minha carteira privada', 'pay Previdência Privada 5 USDC', 'Send 10 USDC to 0xabc with a private note',
    // Public requests.
    'Swap 1 SOL to USDC on Base', 'Withdraw 5 USDC', 'Send 5 USDC to 0x1111111111111111111111111111111111111111 on Base',
  ])('stays ordinary: %s', text => {
    expect(requestsPrivateOperation(text)).toBe(false);
    expect(requestsPrivacy(text)).toBe(false);
  });
  it.each([
    // Questions about private markets, or someone else's money, are not the person's private balance (they used to lock the chat in private mode).
    'How much SOL is in the private sale?', 'How much do private credit funds yield?', 'How much does Cloak cost on Solana?',
    'Qual o saldo da minha previdência privada?', 'Quanto rende um fundo de crédito privado?',
  ])('a balance question that is not about the person\'s private balance stays ordinary: %s', text => {
    expect(requestsPrivateOperation(text)).toBe(false);
  });
  it('money taken OUT of the private balance is never read as a deposit', () => {
    // P07 (BUILD-FLOFI-PRODUCT-EVOLUTION-001): to the person's own wallet it is the public withdrawal, proposing that wallet in Review.
    expect(parseCloakIntent('Move 5 USDC from my private balance to my wallet')).toEqual({ kind: 'withdraw', asset: 'USDC', amount: '5', ownWallet: true });
    expect(parseCloakIntent('Tire 5 USDC do meu saldo privado para a minha carteira')).toEqual({ kind: 'withdraw', asset: 'USDC', amount: '5', ownWallet: true });
    // Someone else's wallet is never read as the person's own (transfer-payments review).
    expect(parseCloakIntent('Tire 5 USDC do meu saldo privado para a carteira')).toBeNull();
    expect(parseCloakIntent('Move 5 USDC from my private balance')).toBeNull();
    expect(parseCloakIntent('Withdraw 5 USDC from my private balance')).toMatchObject({ kind: 'withdraw', asset: 'USDC', amount: '5' });
  });

  it('a definition question is not a request; the person asking about their own money is', () => {
    expect(requestsPrivateOperation('O que é depositar na Cloak?')).toBe(false);
    expect(requestsPrivateOperation('Como deposito dinheiro na Cloak?')).toBe(true);
  });
});

describe('private conversation continuity (P05): one draft, corrected in plain words', () => {
  const deposit: CloakSeed = { kind: 'deposit' };
  it('answers the open question and corrections without asking again for what is known', () => {
    const five = privateFollowUp('5 USDC.', deposit);
    expect(five).toEqual({ kind: 'deposit', asset: 'USDC', amount: '5' });
    const ten = privateFollowUp('Na verdade, 10 USDC', five!);
    expect(ten).toEqual({ kind: 'deposit', asset: 'USDC', amount: '10' });
    expect(privateFollowUp('Pode ser SOL.', ten!)).toEqual({ kind: 'deposit', asset: 'SOL', amount: '10' });
    expect(privateFollowUp('can be 12', ten!)).toEqual({ kind: 'deposit', asset: 'USDC', amount: '12' });
  });
  it('a message that names ANOTHER operation is a new request, never a correction of the draft (no amount lands on the old operation or payee)', () => {
    expect(privateFollowUp('Então quero sacar 5 USDC', { kind: 'deposit' })).toBeUndefined();
    expect(privateFollowUp('ok, deposit 10 USDC', { kind: 'transfer', recipient: 'cloak_' + '7'.repeat(60) })).toBeUndefined();
    expect(privateFollowUp('agora envie 3 SOL', { kind: 'withdraw', asset: 'SOL' })).toBeUndefined();
    // The same operation is still a correction.
    expect(privateFollowUp('Então deposite 7 USDC', { kind: 'deposit', asset: 'USDC', amount: '5' })).toEqual({ kind: 'deposit', asset: 'USDC', amount: '7' });
    // And the caller reads the new request as a private one of its own.
    expect(parseCloakIntent('Então quero sacar 5 USDC using Cloak')).toMatchObject({ kind: 'withdraw', asset: 'USDC', amount: '5' });
  });
  it('reads a balance question in its natural forms', () => {
    for (const text of ['Quanto tenho disponível?', 'Saldo disponível', 'How much do I have available?', 'What do I have available?', 'quanto tenho'])
      expect(privateFollowUp(text, deposit)).toEqual({ kind: 'balance' });
  });
  it('a new operation in plain words is read by the same local reader, as a private one', () => {
    expect(parseCloakIntent('Agora quero retirar. using Cloak')).toEqual({ kind: 'withdraw' });
    // Nothing it cannot read is guessed at: two amounts, a public network or a grouped number are refused.
    expect(privateFollowUp('5 USDC 6', deposit)).toBeNull();
    expect(privateFollowUp('10 USDC on Base', deposit)).toBeNull();
    expect(privateFollowUp('1,000 USDC', deposit)).toBeNull();
  });
  it('the only text that may leave the browser for a clarification is fixed vocabulary', () => {
    const question = privateAgentQuestion({ kind: 'deposit', asset: 'USDC' }, 'PT')!;
    expect(question.missing).toEqual(['AMOUNT']);
    expect(JSON.stringify(question.request)).not.toMatch(/USDC|Solana privada|saldo/);
  });
});

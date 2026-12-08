// SPDX-License-Identifier: AGPL-3.0-only
/** V2-UX-TRANSFERS-002: a private message's bounds, and a quoted message taken out of a chat request before the assistant reads it. */
import { describe, expect, it } from 'vitest';
import { chatTransferMessage, transferMessageKey, transferMessageProblem } from './transfer-message';

describe('private transfer message rules', () => {
  it('accepts a short personal note and refuses empty, long, control or secret-looking text', () => {
    expect(transferMessageProblem('Pagamento do seu caderno')).toBeNull();
    expect(transferMessageProblem('  ')).toBe('EMPTY');
    expect(transferMessageProblem(`${'ok '.repeat(93)}ab`)).toBe('TOO_LONG');
    expect(transferMessageProblem(`${'ok '.repeat(93)}a`)).toBeNull(); // 280 characters
    expect(transferMessageProblem('pay‮me')).toBe('CONTROL');
    expect(transferMessageProblem('abandon ability able about above absent absorb abstract absurd abuse access accident')).toBe('SECRET');
    expect(transferMessageKey('wf-1', 'n1')).toBe('wf-1:n1');
  });
  it.each([
    ["Send 10 USDC to this wallet with the message 'Pagamento do seu caderno'.", 'Send 10 USDC to this wallet.', 'Pagamento do seu caderno'],
    ['Envie 10 USDC para esta carteira com a mensagem "Pagamento do seu caderno"', 'Envie 10 USDC para esta carteira', 'Pagamento do seu caderno'],
    ['send 5 USDC to 0xabc, with the note “thanks for lunch” on Base', 'send 5 USDC to 0xabc on Base', 'thanks for lunch'],
    ["mande 1 SOL pra ele com a mensagem privada 'valeu'", 'mande 1 SOL pra ele', 'valeu'],
  ])('takes the quoted message out of %j', (written, request, message) => {
    expect(chatTransferMessage(written)).toEqual({ request, message });
  });
  it.each([
    'send 10 USDC to the message board wallet',
    'Send 10 USDC with a message', // unquoted: ambiguous, left to the person
    "Send 10 USDC with the message 'unterminated",
    "Send 10 USDC to them with the message ''",
  ])('leaves %j unchanged', written => {
    expect(chatTransferMessage(written)).toEqual({ request: written, message: null });
  });
});

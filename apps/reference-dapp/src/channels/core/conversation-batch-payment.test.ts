// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (chat review C2): on Telegram and WhatsApp a `pay` request FloFi read and refused says why, exactly as
 * FloFi's own chat does, in English and Portuguese. It never reaches the interpreter (which could author separate, non-atomic transfers) and nothing is
 * proposed or kept: the channel's pending proposal stays exactly as it was.
 */
import { describe, expect, it } from 'vitest';
import { copilotRejection } from '../../domain/copilot-authoring';
import { decideTurn, freshState, parseState, type ChannelState, type TurnDecision } from './conversation.ts';

const A = '0x2222222222222222222222222222222222222222', B = '0x3333333333333333333333333333333333333333';
const SOL_A = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', SOL_B = 'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy';
const CASES: readonly (readonly [string, string])[] = [
  [`pay 1 USDC to my wallet and 2 USDC to ${B} on Base`, 'BATCH_PAYMENT_RECIPIENT_INVALID'],
  [`pay 0.001 ETH to ${A} and 0.002 ETH to ${A} on Base`, 'BATCH_PAYMENT_DUPLICATE_RECIPIENT'],
  [`batch pay 1 USDC to ${A} and 0.002 ETH to ${B} on Base`, 'BATCH_PAYMENT_ASSET_MIXED'],
  [`pay 0 ETH to ${A} and 0.002 ETH to ${B} on Base`, 'BATCH_PAYMENT_AMOUNT_INVALID'],
  [`pay 1.1234567 USDC to ${A} and 2 USDC to ${B} on Base`, 'BATCH_PAYMENT_AMOUNT_TOO_PRECISE'],
  // KAN-20: Solana mainnet pays batches now (a positive case below); Solana Devnet stays refused, and a name is never resolved to a Solana address.
  [`batch pay 1 SOL to ${SOL_A} and 2 SOL to ${SOL_B} on Solana Devnet`, 'BATCH_PAYMENT_NETWORK_UNSUPPORTED'],
  [`pay 1 SOL to my wallet and 2 SOL to ${SOL_B} on Solana`, 'BATCH_PAYMENT_SOLANA_RECIPIENT_INVALID'],
];

/** A channel turn whose interpreter fails the test if it is ever called. */
async function turn(text: string, state: ChannelState): Promise<{ decided: TurnDecision; calls: number }> {
  let calls = 0;
  const decided = await decideTurn({ content: { kind: 'TEXT', text }, state, optedOut: false, support: 'support@flofi.test', privacy: 'https://flofi.test/privacy',
    interpret: async () => { calls += 1; throw new Error('unexpected model call'); } });
  return { decided, calls };
}

describe('chat review C2: a `pay` refusal in a channel', () => {
  for (const language of ['EN', 'PT'] as const) {
    it(`says the closed refusal in ${language}, never calls the interpreter and proposes nothing`, async () => {
      for (const [text, code] of CASES) {
        const { decided, calls } = await turn(text, freshState(language));
        expect(calls, text).toBe(0);
        expect(decided, text).toMatchObject({ action: 'REPLY', outcome: code, command: null, aiInterpreted: false });
        expect(decided.replies.at(-1)!.text, text).toBe(copilotRejection(code, language).message);
        expect(decided.state.pending, text).toBeNull();
      }
    });
  }

  it('BUILD-BITCOIN-WALLET-005: an exact Bitcoin pay list is proposed by the grammar alone, every address whole in its message, and a refused one says why', async () => {
    const A = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', B = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2';
    const { decided, calls } = await turn(`pay 0.001 BTC to ${A} and 0.002 BTC to ${B} on Bitcoin`, { ...freshState('EN'), greeted: true });
    expect(calls).toBe(0); expect(decided).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_EXACT', command: { type: 'ADD_BATCH_PAYMENT', input: { network: 'Bitcoin', asset: 'BTC', payments: [{ recipient: A, amount: '0.001' }, { recipient: B, amount: '0.002' }] } } });
    const { readyLine } = await import('./service.ts'), { canonicalWorkflow } = await import('./strategy.ts'), proposal = canonicalWorkflow([decided.command!]); if (!proposal.ok) throw new Error(proposal.code);
    for (const language of ['EN', 'PT'] as const) for (const payment of [`0.001 BTC → ${A}`, `0.002 BTC → ${B}`]) expect(readyLine(proposal.steps[0]!, language).split('\n')).toContain(payment);
    // Eight of the longest addresses fit the caption of the picture.
    expect(8 * `99.99999999 BTC → bc1p${'q'.repeat(58)}\n`.length).toBeLessThan(800);
    expect((await turn(`pay 0.001 BTC to ${A} and 0.002 BTC to ${A} on Bitcoin`, { ...freshState('EN'), greeted: true })).decided).toMatchObject({ action: 'REPLY', outcome: 'BATCH_PAYMENT_DUPLICATE_RECIPIENT' });
  });
  it('KAN-20: an exact Solana pay list is PROPOSED_EXACT from the grammar alone (the interpreter is never called), recipients verbatim', async () => {
    for (const language of ['EN', 'PT'] as const) {
      const text = language === 'EN' ? `Send 0.01 SOL to ${SOL_A} and 0.02 SOL to ${SOL_B}` : `envie 0.01 SOL para ${SOL_A} e 0.02 SOL para ${SOL_B} na Solana`;
      const { decided, calls } = await turn(text, { ...freshState(language), greeted: true });
      expect(calls, text).toBe(0);
      expect(decided, text).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_EXACT', aiInterpreted: false, command: { type: 'ADD_BATCH_PAYMENT',
        input: { network: 'Solana', asset: 'SOL', payments: [{ recipient: SOL_A, amount: '0.01' }, { recipient: SOL_B, amount: '0.02' }] } } });
    }
  });

  it('keeps the pending proposal exactly as it was (nothing is committed)', async () => {
    const proposed = await turn(`pay 1 USDC to ${A} and 2 USDC to ${B} on Base`, { ...freshState('EN'), greeted: true });
    expect(proposed.decided).toMatchObject({ action: 'PROPOSE', outcome: 'PROPOSED_EXACT', command: { type: 'ADD_BATCH_PAYMENT' } });
    const state = parseState(JSON.stringify(proposed.decided.state), 'EN');
    const { decided, calls } = await turn(`pay 1 USDC to Alice and 2 USDC to ${B} on Base`, state);
    expect(calls).toBe(0);
    expect(decided).toMatchObject({ action: 'REPLY', outcome: 'BATCH_PAYMENT_RECIPIENT_INVALID', command: null });
    expect(decided.replies).toEqual([{ text: copilotRejection('BATCH_PAYMENT_RECIPIENT_INVALID', 'EN').message, choices: [], link: null }]);
    expect(decided.state.pending).toEqual(state.pending);
  });
});

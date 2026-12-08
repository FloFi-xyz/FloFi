// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Build 005 (production report): "send USDC" → "Send all USDC to wallet" → "Solana". FloFi must keep the whole-balance intent, never ask for a
 * number it can read itself, ask the destination as an address of the chosen network, and ask each missing value once. Scripted model, the real
 * engine and planners: no network, no wallet, no execution.
 */
import { describe, expect, it } from 'vitest';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { awaitingAmount } from './copilot-conversation';

const SOLANA_RECIPIENT = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV', EVM_RECIPIENT = '0x3333333333333333333333333333333333333333';
const usdc = (fields: Record<string, unknown> = {}) => intent.action(act.transfer({ asset: 'USDC', ...fields }));

describe('Build 005 chat Send all USDC across networks', () => {
  it('completes the reported conversation on Solana: network, then a Solana destination, then the whole balance from a fresh read', () => {
    const s = new CopilotSession();
    const first = s.say('send USDC', usdc())!;
    expect(first.kind).toBe('CLARIFICATION');
    const second = s.say('Send all USDC to wallet', usdc())!;
    // The whole balance is understood: FloFi asks the network (and destination) only, never a numeric amount and never a 0x format yet.
    expect(second.kind).toBe('CLARIFICATION');
    expect(second.text).not.toMatch(/amount|0x/i);
    expect(second.text).toMatch(/network/i);
    const third = s.say('Solana', usdc({ network: 'SOLANA' }))!;
    // Only the destination is still missing, asked as a Solana address; the amount is not asked again.
    expect(third).toMatchObject({ kind: 'CLARIFICATION', text: 'Which Solana wallet should I send it to? Paste its full address.' });
    expect(awaitingAmount(s.state)).toBeNull();
    const evmAddress = s.say(EVM_RECIPIENT, usdc({ network: 'SOLANA', recipient: EVM_RECIPIENT }))!;
    expect(evmAddress.kind).toBe('CLARIFICATION');
    expect(evmAddress.text).toContain('not a valid Solana address');
    const fourth = s.say(SOLANA_RECIPIENT, usdc({ network: 'SOLANA', recipient: SOLANA_RECIPIENT }))!;
    // Now only the amount is open, and it is the person's whole USDC on Solana: the balance shortcut answers it from a fresh read (never a guess).
    expect(fourth.kind).toBe('CLARIFICATION');
    expect(awaitingAmount(s.state)).toMatchObject({ action: 'TRANSFER', asset: 'USDC', network: 'SOLANA', relative: { kind: 'ALL' } });
    expect(fourth.command).toBeUndefined();
    // The shortcut writes the exact balance it read; that answer becomes the proposal (Review, simulation and the signature still follow).
    const proposal = s.say('12.345678', usdc({ network: 'SOLANA', recipient: SOLANA_RECIPIENT, amount: '12.345678' }))!;
    expect(proposal).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER', input: { amount: '12.345678', recipient: SOLANA_RECIPIENT } } });
  });
  it('keeps the same order on an EVM network, with an EVM destination', () => {
    const s = new CopilotSession();
    s.say('send max USDC', usdc());
    const network = s.say('Arbitrum', usdc({ network: 'ARBITRUM' }))!;
    expect(network).toMatchObject({ kind: 'CLARIFICATION', text: 'Which Arbitrum One wallet should I send it to? Paste its full address.' });
    const recipient = s.say(EVM_RECIPIENT, usdc({ network: 'ARBITRUM', recipient: EVM_RECIPIENT }))!;
    expect(recipient.kind).toBe('CLARIFICATION');
    expect(awaitingAmount(s.state)).toMatchObject({ action: 'TRANSFER', asset: 'USDC', network: 'ARBITRUM', relative: { kind: 'ALL' } });
  });
  it('never turns a percentage into a token amount, even when the model reports the number (review: workflow)', () => {
    const s = new CopilotSession();
    const reply = s.say(`send 100% of my USDC on Solana to ${SOLANA_RECIPIENT}`, usdc({ network: 'SOLANA', recipient: SOLANA_RECIPIENT, amount: '100' }))!;
    expect(reply.kind).toBe('CLARIFICATION');
    expect(reply.command).toBeUndefined();
    expect(awaitingAmount(s.state)).toMatchObject({ action: 'TRANSFER', asset: 'USDC', network: 'SOLANA', relative: { kind: 'ALL' } });
    const quarter = new CopilotSession().say(`send 25% of my USDC on Arbitrum to ${EVM_RECIPIENT}`, usdc({ network: 'ARBITRUM', recipient: EVM_RECIPIENT, amount: '25' }))!;
    expect(quarter.kind).toBe('CLARIFICATION'); expect(quarter.command).toBeUndefined();
    // The same share in words (review: chat).
    for (const text of [`send 100 percent of my USDC on Arbitrum to ${EVM_RECIPIENT}`, `envie 25 por cento do meu USDC na Arbitrum para ${EVM_RECIPIENT}`]) {
      const words = new CopilotSession().say(text, usdc({ network: 'ARBITRUM', recipient: EVM_RECIPIENT, amount: text.includes('100') ? '100' : '25' }))!;
      expect(words.kind, text).toBe('CLARIFICATION'); expect(words.command, text).toBeUndefined();
    }
    // A number written as a token amount is still the amount.
    expect(new CopilotSession().say(`Please send 25 USDC on Arbitrum to ${EVM_RECIPIENT}`, usdc({ network: 'ARBITRUM', recipient: EVM_RECIPIENT, amount: '25' })))
      .toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER', input: { amount: '25' } } });
  });
  it('works in Portuguese, and a numeric Send keeps its own amount', () => {
    const pt = new CopilotSession();
    pt.say('Enviar todo o USDC', intent.action(act.transfer({ asset: 'USDC' }), 'PT'));
    const destination = pt.say('Solana', intent.action(act.transfer({ asset: 'USDC', network: 'SOLANA' }), 'PT'))!;
    expect(destination).toMatchObject({ kind: 'CLARIFICATION', text: 'Para qual carteira na Solana devo enviar? Cole o endereço completo.' });
    const numeric = new CopilotSession().say(`send 5 USDC on Solana to ${SOLANA_RECIPIENT}`, usdc({ network: 'SOLANA', amount: '5', recipient: SOLANA_RECIPIENT }))!;
    expect(numeric).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER', input: { amount: '5' } } });
  });
});

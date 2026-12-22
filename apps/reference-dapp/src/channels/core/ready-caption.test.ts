// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P07): the Telegram workflow message no longer repeats what its picture shows. With the picture: a short caption
 * (what is ready, the next action, the link's validity, and only the notes that cannot wait for FloFi's review). Without it: the complete text, as before.
 */
import { describe, expect, it } from 'vitest';
import { readyCaption, readyText, type ReadyFacts } from './copy';
import { createTelegramAdapter } from '../telegram/adapter';
import type { ChannelReply } from './types';

const facts: ReadyFacts = { lines: ['Swap 0.1 SOL → USDC on Solana (Jupiter)'], networks: ['solana'], fundsClass: 'REAL_FUNDS', notes: [], preview: { kind: 'SKIPPED' },
  intendedWallet: null, aiInterpreted: true, expiresMinutes: 15 };

describe('P07: concise workflow caption', () => {
  const caption = (language: 'EN' | 'PT', more: Partial<Parameters<typeof readyCaption>[1]> = {}) => readyCaption(language, { ...facts, actions: ['SWAP'], earlier: null, ...more });
  it('is what is ready, the next action and the link\'s validity: nothing the picture or the review shows', () => {
    expect(caption('PT')).toBe('Troca pronta. Revise e assine no FloFi. O link vale 15 minutos.');
    expect(caption('EN')).toBe('Swap ready. Review and sign in FloFi. The link is valid for 15 minutes.');
    expect(caption('PT', { actions: ['TRANSFER'] })).toMatch(/^Envio pronto\. /);
    expect(caption('PT', { actions: ['BRIDGE', 'SUPPLY'] })).toMatch(/^Fluxo pronto\. /);
    // The complete text (no picture) keeps every step and that nothing is authorized.
    const full = readyText('PT', facts);
    expect(full).toContain('1. Swap 0.1 SOL');
    expect(caption('PT').length).toBeLessThan(full.length);
  });
  it('keeps what cannot wait for the review: an earlier proposal that may have run, a failed preview, and what signing in the wallet app shares', () => {
    const earlier = 'Your previous proposal was already opened for signing in FloFi and may have run.';
    expect(caption('EN', { earlier, native: true }).split('\n').slice(1)).toEqual([earlier, 'Signing with Phantom or Solflare shares the status and receipt with this conversation.']);
    expect(caption('EN', { preview: { kind: 'FAILED', code: 'COPILOT_UNAVAILABLE' } }).split('\n')).toHaveLength(2);
    // Connecting the wallet is the review's first step, not a failure.
    for (const code of ['SOLANA_WALLET_REQUIRED', 'EVM_WALLET_REQUIRED']) expect(caption('EN', { preview: { kind: 'FAILED', code } }).split('\n')).toHaveLength(1);
  });
  it('keeps an irreversible Bitcoin destination whole', () => {
    const line = 'Buy Bitcoin 100 USDC on Base → BTC to bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
    expect(caption('EN', { lines: [line], actions: ['BRIDGE'] })).toContain(line);
  });
  it('the Telegram adapter sends the caption with the picture, and the complete text when the picture is refused', async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    let refusePhoto = false;
    const api = async (method: string, params: unknown) => {
      const fields = (params as { fields?: Record<string, unknown> }).fields ?? params as Record<string, unknown>;
      calls.push({ method, params: fields });
      if (method === 'sendPhoto' && refusePhoto) return { kind: 'ANSWER', status: 400, body: JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: wrong file' }) } as never;
      return { kind: 'ANSWER', status: 200, body: JSON.stringify({ ok: true, result: { message_id: calls.length } }) } as never;
    };
    const adapter = createTelegramAdapter('123', api as never);
    const reply: ChannelReply = { text: readyText('EN', facts), caption: caption('EN'), format: { title: 'Strategy ready:', captionTitle: 'Swap ready.' }, choices: [], link: null };
    const image = { mimeType: 'image/png' as const, bytes: new Uint8Array(100), alt: 'FloFi workflow' };
    await adapter.send({ value: '42' } as never, reply, 'cho_x', { kind: 'APPROVAL', windowOpen: true, image });
    expect(calls.at(-1)).toMatchObject({ method: 'sendPhoto', params: { parse_mode: 'HTML', caption: reply.caption!.replace('Swap ready.', '<b>Swap ready.</b>') } });
    refusePhoto = true;
    await adapter.send({ value: '42' } as never, reply, 'cho_y', { kind: 'APPROVAL', windowOpen: true, image });
    expect(calls.at(-1)).toMatchObject({ method: 'sendMessage', params: { parse_mode: 'HTML', text: reply.text.replace('Strategy ready:', '<b>Strategy ready:</b>') } });
  });
});

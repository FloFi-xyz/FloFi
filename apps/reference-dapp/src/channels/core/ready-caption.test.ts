// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-002 (P07): the Telegram workflow message no longer repeats what its picture shows. With the picture: a short caption
 * (readiness, whether funds moved, the next action, the link's validity, material warnings). Without it: the complete text, as before.
 */
import { describe, expect, it } from 'vitest';
import { readyCaption, readyText, type ReadyFacts } from './copy';
import { createTelegramAdapter } from '../telegram/adapter';
import type { ChannelReply } from './types';

const facts: ReadyFacts = { lines: ['Swap 0.1 SOL → USDC on Solana (Jupiter)'], networks: ['solana'], fundsClass: 'REAL_FUNDS', notes: [], preview: { kind: 'SKIPPED' },
  intendedWallet: null, aiInterpreted: true, expiresMinutes: 15 };

describe('P07: concise workflow caption', () => {
  it('Portuguese: ready, no funds moved, nothing authorized, link valid 15 minutes, real funds; no step list or network line', () => {
    const caption = readyCaption('PT', { ...facts, earlierMayHaveRun: false });
    expect(caption).toBe(['Fluxo pronto. Revise e assine na FloFi.', 'Nenhum fundo foi movimentado; nada está autorizado.', 'Link válido por 15 minutos, uma única vez.',
      'Usa fundos reais (mainnet).', 'Interpretado por IA; não é recomendação financeira.'].join('\n'));
    const full = readyText('PT', facts);
    expect(full).toContain('1. Swap 0.1 SOL');
    expect(caption.length).toBeLessThan(full.length);
  });
  it('never says funds did not move when an earlier proposal may have run, and keeps material notes and the native-signing consent', () => {
    const caption = readyCaption('EN', { ...facts, earlierMayHaveRun: true, native: true, notes: ['Your previous proposal was already opened for signing in FloFi and may have run.'] });
    expect(caption).toContain('This proposal has not moved any funds; nothing is authorized.');
    expect(caption).not.toContain('No funds have moved');
    expect(caption).toContain('may have run');
    expect(caption).toContain("shares this operation's status and receipt with this conversation");
  });
  it('keeps an irreversible Bitcoin destination whole, and a workflow preview with its reasons', () => {
    const line = 'Buy Bitcoin 100 USDC on Base → BTC to bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
    const caption = readyCaption('EN', { ...facts, lines: [line], earlierMayHaveRun: false });
    expect(caption).toContain('bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh');
    const preview = { kind: 'WORKFLOW', simulated: 1, total: 2, pending: 0, quotes: [], codes: ['UNIVERSAL_DESTINATION_WALLET_REQUIRED'] } as unknown as ReadyFacts['preview'];
    expect(readyCaption('EN', { ...facts, preview, earlierMayHaveRun: false })).toContain('Workflow preview: 1/2 steps simulated');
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
    const reply: ChannelReply = { text: readyText('EN', facts), caption: readyCaption('EN', { ...facts, earlierMayHaveRun: false }), choices: [], link: null };
    const image = { mimeType: 'image/png' as const, bytes: new Uint8Array(100), alt: 'FloFi workflow' };
    await adapter.send({ value: '42' } as never, reply, 'cho_x', { kind: 'APPROVAL', windowOpen: true, image });
    expect(calls.at(-1)).toMatchObject({ method: 'sendPhoto', params: { caption: reply.caption } });
    refusePhoto = true;
    await adapter.send({ value: '42' } as never, reply, 'cho_y', { kind: 'APPROVAL', windowOpen: true, image });
    expect(calls.at(-1)).toMatchObject({ method: 'sendMessage', params: { text: reply.text } });
  });
});

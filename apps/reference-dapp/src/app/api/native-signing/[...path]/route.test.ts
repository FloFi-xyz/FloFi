// SPDX-License-Identifier: AGPL-3.0-only
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startFromChannelToken } from '../../../../server/native-signing/runtime';
import { POST } from './route';

vi.mock('../../../../server/deployment', () => ({ publicOrigin: () => 'https://flofi.example' }));
vi.mock('../../../../server/native-signing/runtime', () => ({ nativeSigningEnabled: () => true, startFromChannelToken: vi.fn() }));

function start(body: BodyInit | null, headers?: HeadersInit): Promise<Response> {
  const init = { method: 'POST', body, headers: new Headers(headers), duplex: 'half' as const };
  return POST(new NextRequest('https://flofi.example/api/native-signing/start', init), { params: Promise.resolve({ path: ['start'] }) });
}

describe('channel native signing start request', () => {
  beforeEach(() => vi.resetAllMocks());

  it('accepts the existing token envelope without requiring an Origin header', async () => {
    const token = 't'.repeat(512);
    const connectUrl = 'https://wallet.example/connect';
    vi.mocked(startFromChannelToken).mockResolvedValue({ connectUrl, wallet: 'Phantom', sessionId: 'fixture', expiresAt: '2027-01-01T00:00:00Z' });
    const response = await start(JSON.stringify({ token }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, url: connectUrl, label: 'Open Phantom' });
    expect(startFromChannelToken).toHaveBeenCalledWith(process.env, token);
  });

  it('keeps the existing localized token refusal for absent and invalid JSON', async () => {
    vi.mocked(startFromChannelToken).mockRejectedValue(new Error('NATIVE_START_INVALID'));
    for (const body of [null, '{']) {
      const response = await start(body, { 'accept-language': 'pt-BR' });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, code: 'NATIVE_START_INVALID', message: expect.stringContaining('Este botão') });
    }
  });

  it('cancels a stream exceeding the parsed envelope limit before starting a wallet session', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new Uint8Array(4_096));
      controller.enqueue(new Uint8Array(1));
    }, cancel });
    const response = await start(body, { 'accept-language': 'pt-BR' });
    expect(response.status).toBe(413);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ok: false, code: 'NATIVE_START_INVALID', message: expect.stringContaining('Este botão') });
    expect(cancel).toHaveBeenCalledOnce();
    expect(startFromChannelToken).not.toHaveBeenCalled();
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { readBoundedRequestText, RequestBodyTooLargeError } from './request-body';

function streamedRequest(body: ReadableStream<Uint8Array>, headers?: HeadersInit): Request {
  const init: RequestInit & { duplex: 'half' } = { method: 'POST', duplex: 'half', body, headers: new Headers(headers) };
  return new Request('https://flofi.example', init);
}

describe('bounded request body reads', () => {
  it('decodes UTF-8 split across chunks and accepts the exact byte limit', async () => {
    const bytes = new TextEncoder().encode('Olá');
    const request = streamedRequest(new ReadableStream({ start(controller) {
      controller.enqueue(bytes.subarray(0, 3));
      controller.enqueue(bytes.subarray(3));
      controller.close();
    } }));
    await expect(readBoundedRequestText(request, 4)).resolves.toBe('Olá');
  });

  it('cancels a stream as soon as its bytes exceed the limit regardless of the declared length', async () => {
    const cancel = vi.fn();
    const request = streamedRequest(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(8));
      controller.enqueue(new Uint8Array(1));
    }, cancel }), { 'content-length': '8' });
    await expect(readBoundedRequestText(request, 8)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
    expect(cancel).toHaveBeenCalledOnce();
    expect(request.body?.locked).toBe(false);
  });

  it('rejects a declared overflow before reading and cancels an interrupted read', async () => {
    const cancel = vi.fn(), pull = vi.fn();
    const declared = streamedRequest(new ReadableStream({ pull, cancel }, { highWaterMark: 0 }), { 'content-length': '10' });
    await expect(readBoundedRequestText(declared, 8)).rejects.toBeInstanceOf(RequestBodyTooLargeError);
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();

    const controller = new AbortController(), interrupted = vi.fn();
    const request = streamedRequest(new ReadableStream({ cancel: interrupted }));
    const reading = readBoundedRequestText(request, 8, controller.signal);
    controller.abort();
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(interrupted).toHaveBeenCalledOnce();
    expect(request.body?.locked).toBe(false);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only

export class RequestBodyTooLargeError extends Error {}

/** Read the same UTF-8 text as Request.text(), with a byte limit applied before decoding. */
export async function readBoundedRequestText(request: Request, maxBytes: number, signal = request.signal): Promise<string> {
  if (Number(request.headers.get('content-length')) > maxBytes) {
    void request.body?.cancel().catch(() => undefined);
    throw new RequestBodyTooLargeError();
  }
  signal.throwIfAborted();
  if (!request.body) return '';

  const reader = request.body.getReader(), decoder = new TextDecoder();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  let bytes = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        cancel();
        throw new RequestBodyTooLargeError();
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

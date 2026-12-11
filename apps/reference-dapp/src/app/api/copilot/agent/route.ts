// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the web chat's agent turn, streamed. One JSON object per line: the answer as FloFi would show it so far
 * (`text`), the steps that are really running (`progress`), then exactly one `result`: the same `CopilotAgentResult` the `copilotAgent` server
 * action returns (`server/copilot-web.ts` runs the turn for both). Display only until then: nothing streamed is a proposal or an action, and the
 * browser's engine still validates the result. A route rather than a server action because a tab runs its server actions one at a time: a turn
 * of many seconds would hold the person's Simulate or Review behind it. Closing the request cancels the model call; an agent turn never signs,
 * submits or changes a workflow, so a cancelled turn changes nothing.
 */
import { requireFlightAccess } from '../../../../server/flight-access';
import { withBetaIdentity } from '../../../../flight/beta-context';
import { webAgentTurn } from '../../../../server/copilot-web';
import type { CopilotAgentResult, CopilotAgentStreamEvent } from '../../../../domain/copilot-agent';

export const maxDuration = 120;
/**
 * The turn's own deadline on this route (review): under `maxDuration` with room for the final answer's grace and the result line, whatever a
 * longer `FLOFI_COPILOT_AGENT_DEADLINE_MS` allows elsewhere, so the platform never cuts a turn before its billing and learning records are kept.
 */
const TURN_DEADLINE_MS = 95_000;
/** The bounded conversation, its context card and the learning options; far above any request the chat builds. */
const MAX_BYTES = 524_288;
const base = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const refuse = (code: string, status: number) => Response.json({ ok: false, code }, { status, headers: base });

export async function POST(request: Request): Promise<Response> {
  const site = request.headers.get('sec-fetch-site'), origin = request.headers.get('origin');
  let sameOrigin: boolean;
  try { sameOrigin = site ? site === 'same-origin' : origin !== null && origin === new URL(request.url).origin; } catch { sameOrigin = false; }
  if (!sameOrigin) return refuse('COPILOT_CROSS_ORIGIN_REFUSED', 403);
  let identity: Awaited<ReturnType<typeof requireFlightAccess>>;
  try { identity = await requireFlightAccess(); }
  catch (error) { return refuse(error instanceof Error && /^BETA_[A-Z_]+$/.test(error.message) ? error.message : 'BETA_ACCESS_UNAVAILABLE', 403); }
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BYTES) return refuse('COPILOT_INPUT_INVALID', 413);
  let payload: { request?: unknown; options?: unknown };
  try {
    // Read with a byte count (review): a body without a length is never held in memory past MAX_BYTES.
    const bytes = await boundedBody(request, MAX_BYTES);
    if (!bytes) return refuse('COPILOT_INPUT_INVALID', 413);
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return refuse('COPILOT_INPUT_INVALID', 400);
    payload = parsed as { request?: unknown; options?: unknown };
  } catch { return refuse('COPILOT_INPUT_INVALID', 400); }
  const encoder = new TextEncoder(), stopped = new AbortController();
  // The client closing the stream (Stop, a closed tab) cancels the turn even where the platform does not abort the request's own signal.
  const signal = AbortSignal.any([request.signal, stopped.signal]);
  return new Response(new ReadableStream<Uint8Array>({
    cancel() { stopped.abort(); },
    start(controller) {
      let open = true;
      const send = (line: CopilotAgentStreamEvent | { readonly type: 'result'; readonly result: CopilotAgentResult }) => {
        if (!open) return;
        try { controller.enqueue(encoder.encode(JSON.stringify(line) + '\n')); } catch { open = false; }
      };
      void withBetaIdentity(identity, () => webAgentTurn(payload.request, payload.options, { onEvent: send, signal, deadlineMs: TURN_DEADLINE_MS }))
        .catch((): CopilotAgentResult => ({ ok: false, code: 'COPILOT_UNAVAILABLE' }))
        .then(result => { send({ type: 'result', result }); if (open) { open = false; try { controller.close(); } catch { /* the client left */ } } });
    },
  }), { headers: { ...base, 'content-type': 'application/x-ndjson; charset=utf-8', 'x-accel-buffering': 'no' } });
}
/** The request body, or null past `max` bytes (the read stops there). */
async function boundedBody(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  return bytes;
}

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the providers' native streaming for a natural-language agent round.
 *
 * Both providers stream server-sent events. FloFi forwards only the visible answer text as it arrives (`onText`) and rebuilds, from the same
 * events, exactly the non-streamed response the transports already parse: OpenAI's terminal event carries the whole Responses object; Anthropic's
 * Messages events are folded back into the message (thinking, signatures and tool calls included, so the tool round is echoed unchanged).
 * Tool arguments are never acted on while they stream: they are read from the rebuilt response and validated as before. Every failure is a closed
 * code; a stream that ends without its terminal event is incomplete, never a success.
 */
import { CopilotServiceError } from './copilot-service.ts';

const fail = (code: string): never => { throw new CopilotServiceError(code); };
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Raw event bytes may exceed the rebuilt body (framing, repeated fields); the rebuilt body keeps the transport's own cap. */
export const STREAM_BYTES_FACTOR = 4;

/**
 * Calls `onEvent` for each complete event (`data` lines joined). Bounded by `maxBytes` of raw stream. `onChunk` is told of every chunk received
 * (P05: the transport's progress timer).
 */
export async function readServerSentEvents(response: Response, maxBytes: number, onEvent: (data: string, event: string | null) => void,
  onChunk?: () => void): Promise<void> {
  if (!response.body) return fail('COPILOT_RESPONSE_INVALID');
  const reader = response.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, buffered = '';
  const flush = (block: string) => {
    let event: string | null = null;
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('data:')) data.push(line.slice(line.startsWith('data: ') ? 6 : 5));
      else if (line.startsWith('event:')) event = line.slice(6).trim();
    }
    if (data.length) onEvent(data.join('\n'), event);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onChunk?.();
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel().catch(() => undefined); fail('COPILOT_RESPONSE_TOO_LARGE'); }
      buffered += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
      for (let end = buffered.indexOf('\n\n'); end !== -1; end = buffered.indexOf('\n\n')) {
        flush(buffered.slice(0, end));
        buffered = buffered.slice(end + 2);
      }
    }
    buffered += decoder.decode();
  } catch (cause) {
    if (cause instanceof CopilotServiceError) throw cause;
    if (cause instanceof TypeError) return fail('COPILOT_RESPONSE_INVALID');
    throw cause;
  }
  if (buffered.trim()) flush(buffered);
}

function parse(data: string): Record<string, unknown> {
  try { const value: unknown = JSON.parse(data); if (record(value)) return value; } catch { /* below */ }
  return fail('COPILOT_RESPONSE_INVALID');
}

/** OpenAI Responses API: text deltas are forwarded; the terminal event's `response` is the body. */
export function openAiStreamCollector(onText: (delta: string) => void) {
  let body: string | null = null;
  return {
    event(data: string) {
      if (data === '[DONE]') return;
      const event = parse(data);
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') { if (event.delta) onText(event.delta); return; }
      if (event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') {
        if (!record(event.response)) fail('COPILOT_RESPONSE_INVALID');
        body = JSON.stringify(event.response);
        return;
      }
      if (event.type === 'error') fail('COPILOT_UPSTREAM_UNAVAILABLE');
    },
    /** The non-streamed body; a stream cut before its terminal event never counts as an answer. */
    body(): string { return body ?? fail('COPILOT_TIMEOUT'); },
  };
}

type Block = Record<string, unknown>;
/** Anthropic Messages API: the message rebuilt from its events, block by block, exactly as the non-streamed API returns it. */
export function anthropicStreamCollector(onText: (delta: string) => void) {
  let message: Record<string, unknown> | null = null, stopped = false;
  const blocks: Block[] = [], partialJson = new Map<number, string>();
  const at = (index: unknown): Block => typeof index === 'number' && blocks[index] ? blocks[index]! : fail('COPILOT_RESPONSE_INVALID');
  return {
    event(data: string) {
      const event = parse(data);
      switch (event.type) {
        case 'ping': return;
        case 'message_start':
          if (!record(event.message)) return fail('COPILOT_RESPONSE_INVALID');
          message = { ...event.message, content: [] };
          return;
        case 'content_block_start': {
          // The next block, in order (review: an index past the blocks so far is never allocated).
          if (!message || event.index !== blocks.length || !record(event.content_block)) return fail('COPILOT_RESPONSE_INVALID');
          const block = { ...event.content_block };
          // A tool call's input arrives as JSON fragments; it is assembled whole at the block's end and only then read.
          if (block.type === 'tool_use') { partialJson.set(event.index, ''); }
          blocks[event.index] = block;
          return;
        }
        case 'content_block_delta': {
          const block = at(event.index), delta = record(event.delta) ? event.delta : fail('COPILOT_RESPONSE_INVALID');
          if (delta.type === 'text_delta' && typeof delta.text === 'string' && block.type === 'text') {
            block.text = String(block.text ?? '') + delta.text;
            if (delta.text) onText(delta.text);
          } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && block.type === 'thinking') block.thinking = String(block.thinking ?? '') + delta.thinking;
          else if (delta.type === 'signature_delta' && typeof delta.signature === 'string' && block.type === 'thinking') block.signature = delta.signature;
          else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string' && block.type === 'tool_use')
            partialJson.set(event.index as number, (partialJson.get(event.index as number) ?? '') + delta.partial_json);
          else if (delta.type === 'citations_delta' && block.type === 'text') block.citations = [...Array.isArray(block.citations) ? block.citations : [], delta.citation];
          // A delta FloFi cannot fold back would make the echoed turn differ from what the model wrote: refused, never guessed.
          else return fail('COPILOT_RESPONSE_INVALID');
          return;
        }
        case 'content_block_stop': {
          const block = at(event.index);
          if (block.type === 'tool_use') {
            const json = partialJson.get(event.index as number) ?? '';
            try { block.input = json.trim() ? JSON.parse(json) : {}; } catch { return fail('COPILOT_RESPONSE_INVALID'); }
          }
          return;
        }
        case 'message_delta':
          if (!message) return fail('COPILOT_RESPONSE_INVALID');
          if (record(event.delta)) for (const [key, value] of Object.entries(event.delta)) message[key] = value;
          if (record(event.usage)) message.usage = { ...record(message.usage) ? message.usage : {}, ...event.usage };
          return;
        case 'message_stop': stopped = true; return;
        case 'error': {
          const type = record(event.error) ? event.error.type : null;
          return fail(type === 'rate_limit_error' ? 'COPILOT_UPSTREAM_RATE_LIMITED' : type === 'overloaded_error' ? 'COPILOT_UPSTREAM_UNAVAILABLE' : 'COPILOT_UPSTREAM_UNAVAILABLE');
        }
        default: return fail('COPILOT_RESPONSE_INVALID');
      }
    },
    /** The non-streamed message body; a stream cut before `message_stop` never counts as an answer. */
    body(): string {
      if (!message || !stopped || Array.from(blocks).some(block => block === undefined)) return fail('COPILOT_TIMEOUT');
      return JSON.stringify({ ...message, content: blocks });
    },
  };
}

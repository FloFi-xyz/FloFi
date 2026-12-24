// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a model provider that answers what a test wrote, in the provider's own wire format, below the product's real adapters (`createProviderTransport`). Everything above
 * it is the product: the request is built, translated, streamed and read exactly as for a paid call.
 *
 * A scripted answer is NOT evidence of what a model understands. It proves what FloFi does once a model has answered.
 */
export type ProviderId = 'OPENAI' | 'ANTHROPIC';
export type ToolCall = readonly [name: string, args: Readonly<Record<string, unknown>>];
/** One answer of the provider: words, tool calls or both; or how the request ended without one. */
export type Round = { readonly text?: string; readonly calls?: readonly ToolCall[] } | { readonly fails: 'TIMEOUT' | 'NETWORK' | number };
/** What the product sent, whichever provider it was for. */
export type SentRequest = { readonly provider: ProviderId; readonly system: string; readonly tools: readonly string[];
  /** The conversation as the model reads it: every message, and every tool call with its answer. */ readonly conversation: readonly { readonly role: 'user' | 'assistant' | 'developer' | 'tool'; readonly text: string }[] };

type Json = Readonly<Record<string, unknown>>;
const HOSTS: Readonly<Record<string, ProviderId>> = { 'api.openai.com': 'OPENAI', 'api.anthropic.com': 'ANTHROPIC' };
export const providerOf = (url: string): ProviderId | null => HOSTS[new URL(url, 'https://flofi.invalid').host] ?? null;

/** Usage a scripted answer reports, so the arithmetic of a report can be checked: a quarter of the request's characters, and of the answer's. */
const tokens = (text: string) => Math.ceil(text.length / 4);
const lines = (events: readonly Json[]) => events.map(event => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join('');
const pieces = (text: string) => text.match(/[\s\S]{1,24}/g) ?? [];
const stream = (events: readonly Json[]) => new Response(lines(events), { headers: { 'content-type': 'text/event-stream' } });

let made = 0;
/** Letters only: a digit in a call id could be taken for a figure by a test that looks for one. */
const callId = (prefix: string) => `${prefix}${[...String(++made)].map(digit => 'abcdefghij'[Number(digit)]).join('')}`;
type Said = Extract<Round, { readonly text?: string }>;
function openAi({ text, calls = [] }: Said, request: Json, model: string): Response {
  const whole = { id: 'resp', object: 'response', status: 'completed', model, usage: { input_tokens: tokens(JSON.stringify(request)), output_tokens: tokens(`${text ?? ''}${JSON.stringify(calls)}`) }, output: [
    ...text === undefined ? [] : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }], ...calls.map(([name, args]) => ({ type: 'function_call', call_id: callId('call_'), name, arguments: JSON.stringify(args) }))] };
  return request.stream ? stream([...pieces(text ?? '').map(delta => ({ type: 'response.output_text.delta', delta })), { type: 'response.completed', response: whole }]) : Response.json(whole);
}
function anthropic({ text, calls = [] }: Said, request: Json, model: string): Response {
  const usage = { input_tokens: tokens(JSON.stringify(request)), output_tokens: tokens(`${text ?? ''}${JSON.stringify(calls)}`) }, stop = calls.length ? 'tool_use' : 'end_turn';
  const content: Json[] = [...text === undefined ? [] : [{ type: 'text', text }], ...calls.map(([name, input]) => ({ type: 'tool_use', id: callId('toolu_'), name, input }))];
  if (!request.stream) return Response.json({ id: 'msg', type: 'message', role: 'assistant', model, content, stop_reason: stop, stop_sequence: null, usage });
  return stream([{ type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } },
    ...content.flatMap((block, index): Json[] => [{ type: 'content_block_start', index, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } },
      ...pieces(block.type === 'text' ? String(block.text) : JSON.stringify(block.input)).map(piece => ({ type: 'content_block_delta', index, delta: block.type === 'text' ? { type: 'text_delta', text: piece } : { type: 'input_json_delta', partial_json: piece } })),
      { type: 'content_block_stop', index }]),
    { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } }, { type: 'message_stop' }]);
}

/** The request as both providers mean it, read back from the bytes that would have left. */
export function readRequest(provider: ProviderId, body: string): SentRequest {
  const request = JSON.parse(body) as { instructions?: string; input?: readonly Json[]; system?: readonly { text: string; cache_control?: unknown }[]; messages?: readonly { role: string; content: readonly Json[] }[]; tools?: readonly { name: string }[] };
  const tools = (request.tools ?? []).map(tool => tool.name);
  type Entry = SentRequest['conversation'][number];
  if (provider === 'OPENAI') return { provider, tools, system: request.instructions ?? '', conversation: (request.input ?? []).flatMap((item): readonly Entry[] => item.role ? [{ role: item.role as Entry['role'], text: String(item.content) }]
    : item.type === 'function_call' ? [{ role: 'assistant', text: `${String(item.name)}(${String(item.arguments)})` }] : item.type === 'function_call_output' ? [{ role: 'tool', text: String(item.output) }] : []) };
  // The instructions come first, and what else is the same in every request (an output contract) is marked for the cache; the rest was written for this one.
  const same = (block: { readonly cache_control?: unknown }, at: number) => at === 0 || block.cache_control !== undefined, fixed = (request.system ?? []).filter(same), notes = (request.system ?? []).filter((block, at) => !same(block, at));
  return { provider, tools, system: fixed.map(block => block.text).join('\n'), conversation: [...(request.messages ?? []).flatMap(message => message.content.map((block): Entry => block.type === 'tool_result' ? { role: 'tool', text: String(block.content) }
    : block.type === 'tool_use' ? { role: 'assistant', text: `${String(block.name)}(${JSON.stringify(block.input)})` } : { role: message.role as Entry['role'], text: String(block.text ?? '') })), ...notes.map(note => ({ role: 'developer' as const, text: note.text }))] };
}

/** `fetch` for a provider's host. `answer` says what the provider answers to each request; `sent` keeps every byte that would have left. */
export function scriptedProvider(answer: (request: SentRequest, at: number) => Round | Promise<Round>) {
  const sent: SentRequest[] = [], raw: string[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const provider = providerOf(String(url instanceof Request ? url.url : url));
    if (!provider) throw new TypeError(`refused: ${String(url)}`);
    const body = String(init?.body), request = readRequest(provider, body);
    sent.push(request); raw.push(body);
    const round = await answer(request, sent.length - 1);
    if ('fails' in round) {
      if (round.fails === 'TIMEOUT') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      if (round.fails === 'NETWORK') throw new TypeError('fetch failed');
      return Response.json({ error: { type: 'api_error', message: 'scripted' } }, { status: round.fails });
    }
    const parsed = JSON.parse(body) as Json;
    return provider === 'OPENAI' ? openAi(round, parsed, String(parsed.model)) : anthropic(round, parsed, String(parsed.model));
  }) as typeof fetch;
  return { fetch: fetcher, sent, raw };
}

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the browser side of a streamed agent turn (`app/api/copilot/agent`). Reads the endpoint's lines, hands
 * each display event to the chat, and returns the turn's one result: the same `CopilotAgentResult` the `copilotAgent` server action returns, which
 * the chat's deterministic engine still validates. Returns null only when the endpoint answered that it cannot serve the turn (no turn ran), so
 * the caller may ask the server action instead; a turn that may have started and was cut never runs a second time (it may have been billed).
 */
import type { CopilotAgentResult, CopilotAgentStreamEvent } from '../domain/copilot-agent';

export const COPILOT_AGENT_STREAM_PATH = '/api/copilot/agent';
/** Longest line the browser accepts from the stream (a full reply snapshot, or the result). */
const MAX_LINE_CHARS = 262_144;

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
/** Only the shapes the endpoint sends; anything else is ignored (display) or makes the turn unavailable (result). */
function displayEvent(value: Record<string, unknown>): CopilotAgentStreamEvent | null {
  if (value.type === 'text' && typeof value.text === 'string') return { type: 'text', text: value.text };
  if (value.type === 'progress' && value.step === 'WORKFLOW') return { type: 'progress', step: 'WORKFLOW' };
  if (value.type === 'progress' && value.step === 'TOOLS' && Array.isArray(value.tools) && value.tools.every(tool => typeof tool === 'string'))
    return { type: 'progress', step: 'TOOLS', tools: value.tools as string[] };
  return null;
}
function agentResult(value: unknown): CopilotAgentResult | null {
  if (!record(value) || typeof value.ok !== 'boolean') return null;
  if (!value.ok) return typeof value.code === 'string' ? value as CopilotAgentResult : null;
  return typeof value.text === 'string' ? value as CopilotAgentResult : null;
}

export async function streamCopilotAgent(request: unknown, options: unknown, handlers: { readonly onEvent: (event: CopilotAgentStreamEvent) => void;
  readonly signal: AbortSignal; readonly fetchImpl?: typeof fetch }): Promise<CopilotAgentResult | null> {
  let response: Response;
  try {
    response = await (handlers.fetchImpl ?? fetch)(COPILOT_AGENT_STREAM_PATH, { method: 'POST', cache: 'no-store', credentials: 'same-origin', signal: handlers.signal,
      headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' }, body: JSON.stringify({ request, ...options === undefined ? {} : { options } }) });
  } catch {
    // The request may have reached FloFi before the connection failed: never asked a second time (review: a second, billed turn).
    return { ok: false, code: handlers.signal.aborted ? 'COPILOT_CANCELLED' : 'COPILOT_UNAVAILABLE' };
  }
  // The endpoint answered but cannot serve this turn (absent, refused, not a stream): the server action may answer it instead.
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffered = '';
  const line = (text: string): CopilotAgentResult | null => {
    if (!text.trim()) return null;
    let value: unknown;
    try { value = JSON.parse(text); } catch { return { ok: false, code: 'COPILOT_UNAVAILABLE' }; }
    if (!record(value)) return { ok: false, code: 'COPILOT_UNAVAILABLE' };
    if (value.type === 'result') return agentResult(value.result) ?? { ok: false, code: 'COPILOT_UNAVAILABLE' };
    const event = displayEvent(value);
    if (event) handlers.onEvent(event);
    return null;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      for (let end = buffered.indexOf('\n'); end !== -1; end = buffered.indexOf('\n')) {
        const result = line(buffered.slice(0, end));
        buffered = buffered.slice(end + 1);
        if (result) { void reader.cancel().catch(() => undefined); return result; }
      }
      if (buffered.length > MAX_LINE_CHARS) { void reader.cancel().catch(() => undefined); return { ok: false, code: 'COPILOT_UNAVAILABLE' }; }
    }
    const last = line(buffered + decoder.decode());
    if (last) return last;
  } catch { /* cut below */ }
  // The turn started and its result never arrived: the person stopped it, or the connection was lost. Never asked a second time.
  return { ok: false, code: handlers.signal.aborted ? 'COPILOT_CANCELLED' : 'COPILOT_UNAVAILABLE' };
}

/** What the chat shows while a turn streams: the latest answer so far, and the step running after it (if any). */
export type CopilotStreamView = { readonly text: string; readonly progress: 'TOOLS' | 'WORKFLOW' | null; readonly tools: readonly string[] };
export function nextStreamView(view: CopilotStreamView | null, event: CopilotAgentStreamEvent): CopilotStreamView {
  if (event.type === 'text') return { text: event.text, progress: null, tools: [] };
  return { text: view?.text ?? '', progress: event.step, tools: event.step === 'TOOLS' ? event.tools : [] };
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the words a model is still writing, with each contact it calls by number ("[#2]") under the name the person knows, as the message they become has it: nothing is
 * rewritten when the answer is whole. `contacts`: the ones of the conversation, in the order they are numbered (`recipientMasks`).
 */
export function streamedNames(text: string, contacts: readonly { readonly id: string; readonly label: string }[] = []): string {
  if (!contacts.length || !text.includes('[#')) return text;
  const ids = [...new Set(contacts.map(({ id }) => id))];
  return text.replace(/\[#(\d{1,3})\]/g, (ref, number: string) => contacts.findLast(({ id }) => id === ids[Number(number) - 1])?.label ?? ref);
}
/** The step as the chat names it: only what is really running (FloFi's tools by kind, or FloFi preparing a proposal). A tool with no words of its own is FloFi working. */
export function streamProgressLabel(view: CopilotStreamView): string | null {
  if (view.progress === 'WORKFLOW') return 'Preparing the proposal…';
  if (view.progress !== 'TOOLS') return null;
  const tools = new Set(view.tools);
  if (['find_routes', 'get_quote', 'plan_goal'].some(tool => tools.has(tool))) return 'Checking routes and quotes…';
  if (tools.has('show_portfolio_yield')) return 'Comparing your assets with the markets…';
  if (tools.has('show_portfolio_report')) return 'Reading your portfolio…';
  if (tools.has('manage_guardians')) return 'Reading your Guardians…';
  if (['propose_automations', 'change_automation'].some(tool => tools.has(tool))) return 'Preparing the proposal…';
  if (['discover_yield_markets', 'compare_yield_markets', 'get_yield_history'].some(tool => tools.has(tool))) return 'Reading yield markets…';
  if (tools.has('compare_lending_markets')) return 'Comparing lending markets…';
  if (tools.has('resolve_asset')) return 'Looking up the token…';
  if (tools.has('get_wallet_context') || tools.has('get_workflow_context')) return 'Reading your workflow and wallets…';
  return 'Checking with FloFi…';
}

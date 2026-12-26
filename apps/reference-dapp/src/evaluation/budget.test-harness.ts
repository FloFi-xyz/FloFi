// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-HARNESS-002 (P09): what an evaluation with real models may spend. Every request of the run goes through here, the judge's too, and none leaves when the most it could cost no longer fits in what is left: the
 * cost of a request is set aside before it is sent and corrected with the provider's own usage once it has answered. The run also stops at the first answer that says the key or the account is not good, and after several failures
 * in a row, because asking again would only be billed or refused again.
 *
 * It counts at list prices without any discount for the prompt cache, so what it says was spent is what the provider bills or more. It is no invoice.
 */
import { modelPrice } from '../server/copilot-providers';

export type EvalPrice = { readonly inputPerMTok: number; readonly outputPerMTok: number };
export type Spent = { readonly usd: number; readonly maxUsd: number; readonly requests: number; readonly inputTokens: number; readonly cachedInputTokens: number; readonly outputTokens: number;
  /** Requests whose usage was never read: what was set aside for them stays counted. */ readonly unread: number; readonly stopped: string | null };
export type Budget = { readonly fetch: typeof fetch; /** Why nothing more may be asked, or null. */ readonly stopped: () => string | null; /** What was spent, once every answer that was being read has ended. */ readonly spent: () => Promise<Spent> };

/** A text has fewer tokens than half its bytes in every request FloFi makes (about a quarter for its JSON and prose). */
const mostInput = (body: string) => Math.ceil(Buffer.byteLength(body, 'utf8') / 2);
/** What Anthropic writes to its cache for an hour, as FloFi asks it to, costs twice the input price. */
const CACHE_WRITE = 2;
const FAILURES = 5;
type Usage = { readonly input: number; readonly written: number; readonly cached: number; readonly output: number };
const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
/** The usage an answer states, in either provider's words, streamed or whole; null when it states none. */
export function usageOf(text: string): Usage | null {
  const parts = text.trimStart().startsWith('{') ? [text] : text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5));
  let found = null as Usage | null;
  for (const part of parts) {
    if (!part.includes('"usage"')) continue;
    let event: Record<string, unknown>;
    try { event = JSON.parse(part) as Record<string, unknown>; } catch { continue; }
    const usage = ((event.response ?? event.message ?? event) as { readonly usage?: Record<string, unknown> | null }).usage;
    if (!usage) continue;
    const written = count(usage.cache_creation_input_tokens), read = count(usage.cache_read_input_tokens), inside = count((usage.input_tokens_details as { readonly cached_tokens?: unknown } | undefined)?.cached_tokens);
    // A stream of Anthropic's says the input first and the output last, and what a later event leaves out stands.
    found = { input: Math.max(found?.input ?? 0, count(usage.input_tokens) + read), written: Math.max(found?.written ?? 0, written), cached: Math.max(found?.cached ?? 0, read, inside), output: Math.max(found?.output ?? 0, count(usage.output_tokens)) };
  }
  return found;
}
/** The amount a run was given, in dollars, or null when it was given none that can be read. A run with none makes no request. */
export function maxUsdOf(value: string | undefined): number | null {
  const text = value?.trim() ?? '', usd = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : 0;
  return usd > 0 && usd <= 10_000 ? usd : null;
}

type Asked = { readonly model?: unknown; readonly max_tokens?: unknown; readonly max_output_tokens?: unknown };
/** `prices`: USD per million tokens, by model, of what FloFi lists no price of. */
export function evalBudget({ maxUsd, network, prices = {} }: { readonly maxUsd: number; readonly network: typeof fetch; readonly prices?: Readonly<Record<string, EvalPrice | null | undefined>> }): Budget {
  let usd = 0, held = 0, requests = 0, inputTokens = 0, cachedInputTokens = 0, outputTokens = 0, unread = 0, failures = 0, stopped: string | null = null;
  const reading = new Set<Promise<void>>(), stop = (why: string) => { stopped ??= why; };
  const refused = () => Object.assign(new Error(`The evaluation stopped: ${stopped ?? ''}`), { name: 'EvaluationStopped' });
  const failed = (why: string) => { failures += 1; if (failures >= FAILURES) stop(`${FAILURES} requests in a row failed (${why})`); };
  const lost = (most: number) => { held -= most; usd += most; unread += 1; };
  const guarded = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (stopped) throw refused();
    const body = typeof init?.body === 'string' ? init.body : null, asked = body === null ? {} : JSON.parse(body) as Asked, model = String(asked.model ?? '');
    const price = modelPrice(model) ?? prices[model] ?? null, longest = count(asked.max_output_tokens ?? asked.max_tokens);
    // What cannot be priced, or has no end, cannot be kept inside an amount.
    if (body === null || !price || !longest) { stop(price ? 'a request that sets no longest answer' : 'a request to a model with no known price'); throw refused(); }
    const most = (mostInput(body) * price.inputPerMTok * CACHE_WRITE + longest * price.outputPerMTok) / 1_000_000;
    if (usd + held + most > maxUsd) { stop(`the next request could cost more than what is left of $${maxUsd}`); throw refused(); }
    held += most; requests += 1;
    let response: Response;
    // A request that was cut may have been answered and billed: what was set aside for it is counted as spent.
    try { response = await network(url, init); } catch (error) { lost(most); failed('no answer'); throw error; }
    if (!response.ok) {
      held -= most;
      if ([401, 402, 403].includes(response.status)) stop(`the provider refused the key or the account (${response.status})`); else failed(String(response.status));
      return response;
    }
    failures = 0;
    const settle: Promise<void> = response.clone().text().catch(() => '').then(text => {
      const usage = usageOf(text);
      if (!usage) { lost(most); return; }
      held -= most; usd += (usage.input * price.inputPerMTok + usage.written * price.inputPerMTok * CACHE_WRITE + usage.output * price.outputPerMTok) / 1_000_000;
      inputTokens += usage.input + usage.written; cachedInputTokens += usage.cached; outputTokens += usage.output;
    }).finally(() => { reading.delete(settle); });
    reading.add(settle);
    return response;
  };
  return { fetch: guarded as typeof fetch, stopped: () => stopped, spent: async () => { await Promise.allSettled([...reading]); return { usd: Number((usd + held).toFixed(6)), maxUsd, requests, inputTokens, cachedInputTokens, outputTokens, unread, stopped }; } };
}

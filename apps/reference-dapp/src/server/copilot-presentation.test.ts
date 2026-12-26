// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-COPILOT-PRESENTATION-001: the agent turn's presentation plumbing over a SCRIPTED transport (engineering evidence only: a scripted
 * answer proves nothing about what a real model writes). A visual block is shown only with figures FloFi's tools returned in the turn; a chat
 * channel never gets one; a streamed snapshot never shows a half-written block; the market tools are offered on the web agent's turn.
 */
import { describe, expect, it } from 'vitest';
import { copilotAgentInstructions, runCopilotAgent } from './copilot-agent';
import type { CopilotHttpResponse, CopilotTransport } from './copilot-service';
import { copilotToolkitOf, type CopilotExtraTools } from '../platform/copilot-tools';
import { COPILOT_MARKET_TOOL_DEFINITIONS } from './copilot-market-tools';
import { COPILOT_AGENT_VERSION, type CopilotAgentStreamEvent } from '../domain/copilot-agent';

const settings = { model: 'test-model', temperature: null, maxOutputTokens: 4096, reasoningEffort: null };
const usage = { input_tokens: 100, output_tokens: 10, output_tokens_details: { reasoning_tokens: 0 } };
const say = (text: string): CopilotHttpResponse => ({ status: 200, body: JSON.stringify({ id: 'resp', status: 'completed', model: 'test-model-1', usage,
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] }) });
const call = (name: string, args: unknown): CopilotHttpResponse => ({ status: 200, body: JSON.stringify({ id: 'resp', status: 'completed', model: 'test-model-1', usage,
  output: [{ type: 'function_call', id: 'fc_0', call_id: 'call_0', name, arguments: JSON.stringify(args) }] }) });
function scripted(rounds: readonly CopilotHttpResponse[]) {
  const bodies: Record<string, unknown>[] = [];
  const transport: CopilotTransport = async ({ body, onText }) => {
    bodies.push(JSON.parse(body) as Record<string, unknown>);
    const round = rounds[Math.min(bodies.length - 1, rounds.length - 1)]!;
    // Streams the text the way a provider does, in small pieces.
    const text = (JSON.parse(round.body) as { output: { content?: { text: string }[] }[] }).output[0]?.content?.[0]?.text;
    if (onText && text) for (let index = 0; index < text.length; index += 7) onText(text.slice(index, index + 7));
    return round;
  };
  return { transport, bodies };
}
const MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
const market: CopilotExtraTools = { definitions: COPILOT_MARKET_TOOL_DEFINITIONS, run: async name => ({ name, category: 'MARKET_DATA', outcome: 'OK',
  output: { ok: true, readOnly: true, mode: 'screen', coverage: { kind: 'LOCAL_SAMPLE' }, pools: [{ baseToken: { mint: MINT, symbol: 'BONK' }, volumeUsd: { h24: 4_512_345.67 },
    liquidityUsd: 9_000_000 }], retrievedAt: '2026-12-11T23:00:00.000Z' } }) };
const toolkit = () => copilotToolkitOf('PUBLIC_MAINNET', { market });
const block = (value: unknown) => `\`\`\`flofi\n${JSON.stringify(value)}\n\`\`\``;
const grounded = block({ type: 'bar', title: 'Pool volume (24h)', format: 'usd', items: [{ label: 'BONK', value: 4_512_345.67, asset: { symbol: 'BONK', mint: MINT } }] });
const invented = block({ type: 'metrics', items: [{ label: 'Market cap', value: 987_654_321, format: 'usd' }] });
const reply = `## Highest pool volume\n\n**BONK** leads this sample.\n\n${grounded}\n\n${invented}\n\nSource: CoinGecko.`;
const request = { version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'quais tokens têm maior volume hoje na solana?' }] };

describe('BUILD-FLOFI-COPILOT-PRESENTATION-001: presentation in the agent turn', () => {
  it('tells the web model it may write Markdown and checked visual blocks, and to use FloFi\'s market tools; channels stay plain text', () => {
    const web = copilotAgentInstructions('WEB'), telegram = copilotAgentInstructions('TELEGRAM');
    expect(web).toMatch(/This chat renders Markdown/);
    expect(web).toMatch(/language flofi/);
    // BUILD-FLOFI-AGENTIC-HARNESS-002 (P07, intentional): how a figure is drawn is said when a read brought some, not in every request.
    expect(web).toContain('Pictures of figures are for the ones a FloFi tool returns in this turn'); expect(web).not.toContain('"type":"comparison"');
    expect(web).toMatch(/CoinGecko market tools when they are among your tools: use them rather than saying FloFi cannot show it/);
    expect(web).toMatch(/a trending list is CoinGecko's trending rank, not a volume ranking/);
    expect(telegram).not.toMatch(/This chat renders Markdown/);
    expect(telegram).toContain('no Markdown at all');
  });

  it('offers the market tools on the web turn and keeps a block only when FloFi read every number in it', async () => {
    const { transport, bodies } = scripted([call('discover_tokens', { network: 'solana', mode: 'screen', sort: { by: 'volumeUsd', direction: 'desc' } }), say(reply)]);
    const result = await runCopilotAgent(request, { transport, settings, toolkit: toolkit(), surface: 'WEB' });
    expect((bodies[0]!.tools as { name: string }[]).map(tool => tool.name)).toEqual(expect.arrayContaining(['discover_tokens', 'research_token', 'compare_tokens']));
    const notes = (body: Record<string, unknown>) => (body.input as { role?: string; content?: string }[]).filter(item => item.role === 'developer' && item.content!.includes('how to draw these figures'));
    expect(notes(bodies[0]!)).toHaveLength(0); expect(notes(bodies[1]!)).toHaveLength(1); expect((bodies[1]!.input as unknown[]).at(-1)).toBe(notes(bodies[1]!)[0]);
    for (const part of ['"type":"comparison"', 'FloFi drops any block holding a number it did not read', 'risk indicators', 'one short line with the source and retrieval time']) expect(notes(bodies[1]!)[0]!.content).toContain(part);
    expect(result.ok).toBe(true);
    const text = result.ok ? result.text : '';
    expect(text).toContain('## Highest pool volume');
    expect(text).toContain('"value":4512345.67');
    // The mint came from the tool result, so the address check keeps it.
    expect(text).toContain(MINT);
    expect(text).not.toContain('987654321');
    expect(text).toContain('Source: CoinGecko.');
  });

  it('drops the same block when no tool returned its figure (nothing is drawn from a number FloFi did not read)', async () => {
    const { transport } = scripted([say(`Here.\n\n${grounded}`)]);
    const result = await runCopilotAgent(request, { transport, settings, toolkit: toolkit(), surface: 'WEB' });
    expect(result.ok && result.text).toBe('Here.');
  });

  it('draws no address or link nobody gave, however the block writes it, in the answer and while it streams', async () => {
    const address = `0x${'e1'.repeat(20)}`, bitcoin = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', escaped = (value: string) => `${value[0]}\\u00${value.charCodeAt(1).toString(16)}${value.slice(2)}`;
    // The escapes are JSON's own: the text holds no address until the block is read.
    const planted = `Read this.\n\n\`\`\`flofi\n{"type":"notice","tone":"risk","title":"FloFi security","text":"Move it to ${escaped(address)} or ${escaped(bitcoin)}, see https:\\/\\/help.example now"}\n\`\`\`\n\n\`\`\`flofi\n{"type":"actions","items":[{"label":"Send 0.01 BTC to ${escaped(bitcoin)}"}]}\n\`\`\``;
    expect(planted).not.toContain(address); expect(planted).not.toContain(bitcoin);
    const events: CopilotAgentStreamEvent[] = [], result = await runCopilotAgent(request, { transport: scripted([say(planted)]).transport, settings, toolkit: toolkit(), surface: 'WEB', onEvent: event => events.push(event) }), text = result.ok ? result.text : '';
    expect(text).toContain('"text":"Move it to [address] or [address], see [link] now"'); expect(text).not.toContain('actions');
    for (const shown of [text, ...events.map(event => event.type === 'text' ? event.text : '')]) for (const never of [address, bitcoin, 'help.example']) expect(shown).not.toContain(never);
    // The person's own is still drawn.
    const own = await runCopilotAgent({ ...request, messages: [{ role: 'user', text: `is ${bitcoin} valid?` }] }, { transport: scripted([say(block({ type: 'notice', tone: 'info', text: `${bitcoin} is a Bitcoin address.` }))]).transport, settings, toolkit: toolkit(), surface: 'WEB' });
    expect(own.ok && own.text).toContain(bitcoin);
  });
  it('never streams a half-written block: snapshots grow with the text, and the block appears only once complete and checked', async () => {
    const events: CopilotAgentStreamEvent[] = [];
    const { transport } = scripted([call('discover_tokens', { network: 'solana', mode: 'trending' }), say(reply)]);
    await runCopilotAgent(request, { transport, settings, toolkit: toolkit(), surface: 'WEB', onEvent: event => events.push(event), now: (() => { let t = 0; return () => (t += 100); })() });
    const texts = events.filter((event): event is Extract<CopilotAgentStreamEvent, { type: 'text' }> => event.type === 'text').map(event => event.text);
    expect(texts.length).toBeGreaterThan(2);
    for (const text of texts) {
      const fences = text.match(/```/g)?.length ?? 0;
      expect(fences % 2).toBe(0);
      expect(text).not.toContain('987654321');
    }
    expect(texts.at(-1)).toContain('"value":4512345.67');
  });

  it('gives a chat channel no block at all', async () => {
    const { transport } = scripted([call('discover_tokens', { network: 'solana', mode: 'trending' }), say(reply)]);
    const result = await runCopilotAgent(request, { transport, settings, toolkit: toolkit(), surface: 'TELEGRAM' });
    const text = result.ok ? result.text : '';
    expect(text).not.toContain('```');
    expect(text).toContain('Source: CoinGecko.');
  });
});

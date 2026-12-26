// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: every tool a chat surface offers declares what it answers a model with. Here: that none is missing and none is loose, what the agent's own loop answers in FloFi's
 * place, and what is held back at run time. The real handlers are held against their declaration in their own suites (`copilot-tool-answers.test-harness.ts`), and the closed evaluation in `tool-outputs-evaluation.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { COPILOT_AGENT_VERSION, type CopilotAgentRequest } from '../domain/copilot-agent';
import type { CopilotContextCard } from '../domain/intelligence/operational-state';
import { agentSurfaceTools, agentToolDefinitions, runCopilotAgent, type CopilotAgentDeps } from '../server/copilot-agent';
import { copilotNotificationTool } from '../server/copilot-notification-tool';
import { createProviderTransport } from '../server/copilot-providers';
import { copilotToolkitOf, type CopilotExtraTools } from './copilot-tools';
import { toolEntry, toolsOn } from './tool-catalogue';
import { answerForModel, declaredCard, TOOL_OUTPUTS, toolOutputIssue } from './tool-outputs';

const CHAT = [...new Set((['WEB', 'TELEGRAM', 'WHATSAPP'] as const).flatMap(surface => [...toolsOn(surface)]))], HANDED = { ok: true, status: 'HANDED_TO_FLOFI', done: false };
const settings = { model: 'm', temperature: null, maxOutputTokens: 100, reasoningEffort: null };
type Call = readonly [name: string, args: unknown];
/** One turn in which the model makes these calls, round by round, and then answers. What it was told, by tool, and every byte that left. */
async function told(rounds: readonly (readonly Call[])[], deps: Partial<CopilotAgentDeps> = {}, sent: Partial<CopilotAgentRequest> = {}) {
  const bodies: string[] = [], fetcher = (async (_url: unknown, init?: { body?: unknown }) => { bodies.push(String(init?.body)); const calls = rounds[bodies.length - 1];
    return Response.json({ id: 'r', status: 'completed', usage: { input_tokens: 1, output_tokens: 1 }, output: calls ? calls.map(([name, args], index) => ({ type: 'function_call', call_id: `c${bodies.length}_${index}`, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }))
      : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Hello.' }] }] }); }) as typeof fetch;
  const result = await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'x' }], ...sent }, { transport: createProviderTransport('OPENAI', 'sk-test', fetcher), settings, toolkit: copilotToolkitOf('PUBLIC_MAINNET', {}), ...deps });
  const input = (JSON.parse(bodies.at(-1)!) as { input: { type?: string; call_id?: string; name?: string; output?: string }[] }).input, names = new Map(input.flatMap(item => item.type === 'function_call' ? [[item.call_id, item.name!]] : []));
  return { result, bodies, answers: input.flatMap(item => item.type === 'function_call_output' ? [[names.get(item.call_id)!, JSON.parse(item.output!) as Record<string, unknown>] as const] : []) };
}

describe('the declarations', () => {
  it('are one for each tool of a chat surface, and none for a tool no chat has', () => { expect(Object.keys(TOOL_OUTPUTS).sort()).toEqual([...CHAT].sort()); });
  it('say of what FloFi does itself only that FloFi has it, the same words for every tool', () => {
    for (const id of CHAT) if (toolEntry(id)!.returns === 'SURFACE') { expect(TOOL_OUTPUTS[id], id).toBe(TOOL_OUTPUTS.manage_recipients); expect(toolOutputIssue(id, HANDED), id).toBeNull(); }
      else expect(toolOutputIssue(id, HANDED), id).not.toBeNull();
    for (const [more, issue] of [[{ name: 'Ana' }, '/name: additionalProperties'], [{ done: true }, '/done: const'], [{ status: 'SAVED' }, '/status: const']] as const) expect(toolOutputIssue('manage_recipients', { ...HANDED, ...more })).toBe(`manage_recipients${issue}`);
  });
  it('leave no object open: a field nobody declared is not allowed at any depth', () => {
    const open: string[] = [], walk = (schema: unknown, path: string): void => { if (!schema || typeof schema !== 'object') return; const { type, additionalProperties } = schema as Record<string, unknown>;
      if (type === 'object' && additionalProperties !== false) open.push(path); for (const [key, child] of Object.entries(schema)) walk(child, `${path}.${key}`); };
    for (const [id, { done, refused }] of Object.entries(TOOL_OUTPUTS)) { walk(done, id); walk(refused, id); }
    // The one map: the figures an observation of a token's research quotes, by the research's own names for them.
    expect(open).toEqual(['research_token.properties.observations.items.properties.values']);
  });
  it('are read as they are sent, and say where an answer is not the declared one', () => {
    expect(toolOutputIssue('get_wallet_context', '{"ok":false,"code":"WALLET_CONTEXT_UNAVAILABLE"}')).toBeNull(); expect(toolOutputIssue('get_market_price', { ok: false, code: 'PRICE_UNAVAILABLE', failures: undefined })).toBeNull();
    expect(toolOutputIssue('resolve_asset', { ok: true, kind: 'FIAT', currency: 'USD', candidates: ['USDC'], network: 'Base', wallet: '0x1' })).toBe('resolve_asset/wallet: additionalProperties'); expect(toolOutputIssue('get_wallet_context', { ok: false, code: 'the wallet of Ana' })).toBe('get_wallet_context/code: pattern'); expect(toolOutputIssue('get_wallet_context', { ok: true })).toBe('get_wallet_context/wallet: required');
    expect(toolOutputIssue('get_portfolio', { ok: true })).toBe('get_portfolio: no declared answer'); expect(toolOutputIssue('constructor', {})).toContain('no declared answer'); for (const nothing of ['', 'null', undefined, null, []]) expect(toolOutputIssue('get_quote', nothing)).not.toBeNull();
  });
});

describe('what the agent\'s loop answers itself is declared too', () => {
  const good = { language: 'EN', actions: [{ type: 'SWAP', network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10' }] };
  it('a call FloFi has, one to correct, and one there was no room for, of every tool FloFi answers itself', async () => {
    const calls: readonly Call[] = [['manage_recipients', { op: 'LIST' }], ['manage_wallets', { op: 'LIST' }], ['manage_plans', { op: 'LIST' }], ['show_activity', {}], ['open_page', { page: 'nowhere' }], ['manage_settings', { op: 'X' }], ['manage_guardians', { op: 'PAUSE' }], ['manage_guardians', '{'], ['start_guided_flow', { action: 'PERPS_CLOSE' }],
      ['start_guided_flow', { action: 'BITCOIN_STATUS', about: 'FEE' }], ['propose_automations', { rules: [] }], ['change_automation', '{'], ['manage_automations', { op: 'LIST' }], ['show_portfolio_report', { ask: 'TOTAL' }], ['show_portfolio_yield', {}], ['rebalance_portfolio', { op: 'COMPARE', allocation: { assets: [{ asset: 'BTC', percent: '60' }, { asset: 'ETH', percent: '40' }] } }], ['rebalance_portfolio', { op: 'COMPARE', allocation: { assets: [{ asset: 'BTC', percent: '60' }] } }], ['set_reply_language', { language: 'ES' }], ['propose_workflow_steps', good],
      ['propose_workflow_steps', { ...good, insert: 1 }], ['change_workflow_step', { language: 'EN' }], ['remove_workflow_step', '{'], ['plan_workflow_for_goal', {}], ['manage_liquidity_position', {}], ['workflow_lifecycle', { step: 'SIGN' }], ['workflow_lifecycle', { step: 'REVIEW' }], ['open_workflow_capabilities', {}]];
    const { answers } = await told([calls]); expect(answers).toHaveLength(calls.length); for (const [name, answer] of answers) expect(toolOutputIssue(name, answer), JSON.stringify(answer)).toBeNull();
    const own = [...agentSurfaceTools('WEB'), ...agentToolDefinitions({ surface: 'WEB', workflow: true })].map(tool => String(tool.name)).filter(name => name !== 'flofi_reference'); expect(new Set([...answers.map(([name]) => name), 'open_workflow_capabilities'])).toEqual(new Set([...own, 'open_workflow_capabilities']));
    const codes = new Set(answers.map(([, answer]) => answer.code)); expect(codes).toContain('NOT_RUN'); expect(codes).toContain('ARGUMENTS_INVALID'); expect(answers.filter(([, answer]) => answer.ok === true).length).toBeGreaterThan(4);
  });
  it('a capability that is not open, one that opens them, the reference, and a read there was no room, time or tool for', async () => {
    const lean = await told([[['change_workflow_step', { language: 'EN', mode: 'EDIT', target: { step: null, ordinal: null }, changes: { amount: '20' } }], ['open_workflow_capabilities', {}], ['flofi_reference', { kind: 'CONCEPT', id: 'SLIPPAGE' }], ['flofi_reference', { kind: 'PLATFORM', id: 'nothing' }], ['flofi_reference', '{']], [['flofi_reference', { kind: 'PLATFORM', id: 'WALLETS' }], ['get_capabilities', { network: 'base' }], ['get_quote', {}], ['resolve_asset', { network: 'base', reference: 'usd' }]]], { leanStart: true, budget: { maxCallsPerRound: 3, maxToolOutputBytes: 6_000 } });
    for (const [name, answer] of lean.answers) expect(toolOutputIssue(name, answer), `${name} ${JSON.stringify(answer).slice(0, 200)}`).toBeNull();
    const codes = lean.answers.map(([, answer]) => answer.code); for (const code of ['CAPABILITY_NOT_OPEN', 'REFERENCE_NOT_FOUND', 'TOOL_BUDGET_EXHAUSTED', 'TOOL_CALL_LIMIT']) expect(codes).toContain(code); expect(lean.answers.filter(([, answer]) => answer.ok === true).map(([name]) => name)).toEqual(expect.arrayContaining(['open_workflow_capabilities', 'flofi_reference']));
  });
});

describe('at run time', () => {
  const PRIVATE = 'chat 5551234 of Ana', card: CopilotContextCard = { version: 1, revision: 3, pending: { summary: 'swap 2 USDC to ETH on Base' }, steps: [{ index: 1, kind: 'BRIDGE', network: 'Base', summary: 'Bridge 1 USDC · Base → Arbitrum One' }],
    wallet: { evm: { connected: true, network: 'Base' }, solana: { connected: false } }, request: { open: true, kind: 'ACTION', operations: ['swap'], fields: [{ step: 0, field: 'amount', value: '2', status: 'VALIDATED', verification: 'NOT_APPLICABLE' }], missing: [] },
    simulation: { status: 'CURRENT', revision: 3, expiresAt: null, steps: [{ step: 1, action: 'Bridge', input: '1 USDC', output: null, minimum: null }], costs: [{ label: 'Route fee', value: '0.02 USDC' }], platformFee: { rate: '0.80%', amounts: [], recorded: null, charged: false } } };
  const status = (output: Record<string, unknown>): CopilotExtraTools => ({ definitions: copilotNotificationTool({ principals: async () => [], overview: async () => ({ ok: false, code: 'X' }) }).definitions, run: async name => ({ name, category: 'ACCOUNT', outcome: 'OK', output }) });
  const asked: readonly Call[] = [['get_notification_status', {}]], linked = { ok: true, readOnly: true, telegram: 'CONNECTED', scope: 'ACCOUNT', note: 'Linked.' };
  it('a field the state of an account does not declare is never sent: the whole answer is withheld, and the turn goes on', async () => {
    const fine = await told([asked], { toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: status(linked) }) }); expect(fine.answers).toEqual([['get_notification_status', linked]]);
    for (const leak of [{ ...linked, chat: PRIVATE }, { ...linked, linkedUntil: PRIVATE }, { ...linked, scope: PRIVATE }, { ok: false, code: PRIVATE }, { ok: false, code: 'NOTIFICATION_STATUS_UNAVAILABLE', reasons: [PRIVATE] }]) {
      const out = await told([asked], { toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market: status(leak) }) });
      expect(out.answers).toEqual([['get_notification_status', { ok: false, code: 'TOOL_OUTPUT_WITHHELD' }]]); expect(out.bodies.join('')).not.toContain('5551234'); expect(out.result).toMatchObject({ ok: true, text: 'Hello.' });
    }
  });
  it('an automations service that fails with a sentence of its own is a failure without it', async () => {
    const market = copilotNotificationTool({ principals: async () => [{ namespace: 'eip155', address: `0x${'1'.repeat(40)}` }], overview: async () => ({ ok: false, code: PRIVATE }) }), { bodies, answers } = await told([asked], { toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market }) });
    expect(answers[0]![1]).toMatchObject({ ok: false }); expect(bodies.join('')).not.toContain('5551234');
  });
  it('nor is a field the context card does not declare, in the request\'s note or through a tool; the declared ones go as they came', async () => {
    const calls: readonly Call[] = [['get_workflow_context', {}], ['get_wallet_context', {}]], send = (context: unknown) => told([calls], {}, { context: context as CopilotContextCard });
    const whole = await send(card); expect(whole.answers.map(([, answer]) => answer)).toEqual([{ ok: true, revision: 3, steps: card.steps, pending: card.pending, request: card.request, simulation: card.simulation }, { ok: true, wallet: card.wallet }]); expect(JSON.parse(whole.bodies[0]!).input.at(-1).content).toContain(JSON.stringify(card));
    const more = { ...card, owner: PRIVATE, steps: [{ ...card.steps[0], recipient: PRIVATE }], wallet: { ...card.wallet, solana: { connected: true, lending: [{ protocol: 'Kamino Lend', market: PRIVATE, supplied: ['9,999 USDC'], borrowed: [], risk: { model: 'NONE' } }] } } }, cleaned = await send(more);
    expect(cleaned.bodies.join('')).not.toMatch(/5551234|9,999/); expect(cleaned.answers[1]![1]).toEqual({ ok: true, wallet: { evm: card.wallet.evm, solana: { connected: true } } }); expect(cleaned.answers[0]![1]).toMatchObject({ ok: true, revision: 3 });
    // One of another kind stays behind like one that is not declared, whatever is around it. The rest is the card, and the message is answered.
    for (const [broken, kept] of [[{ ...card, pending: { summary: 'x', to: PRIVATE } }, { ...card, pending: { summary: 'x' } }], [{ ...card, steps: [{ index: 1, kind: 'SEND', network: { to: PRIVATE }, summary: 'x' }] }, { ...card, steps: [{ index: 1, kind: 'SEND', summary: 'x' }] }],
      [{ ...card, request: { ...card.request, fields: [{ ...card.request.fields[0], status: PRIVATE }], missing: [{ name: PRIVATE }, 'amount'] } }, { ...card, request: { ...card.request, fields: [{ step: 0, field: 'amount', value: '2', verification: 'NOT_APPLICABLE' }], missing: ['amount'] } }]] as const) {
      expect(declaredCard(broken as never)).toEqual(kept); const out = await send(broken); expect(out.bodies.join('')).not.toContain('5551234'); expect(out.result).toMatchObject({ ok: true, text: 'Hello.' });
    }
  });
  it('a public answer is sent as it is: one that does not match is a defect for a test, never a turn without an answer', async () => {
    const odd = { ok: true, readOnly: true, asset: 'ETH', priceUsd: '3000', observedAt: null, source: 'CoinGecko', evidence: 'PUBLIC_READ_ONLY', note: 'n', added: 'later' }; expect(toolOutputIssue('get_market_price', odd)).toBe('get_market_price/added: additionalProperties'); expect(answerForModel('get_market_price', odd)).toBe(odd);
    const market: CopilotExtraTools = { definitions: [{ type: 'function', name: 'get_market_price', description: 'd', strict: false, parameters: { type: 'object', properties: {} } }], run: async name => ({ name, category: 'PRICE', outcome: 'OK', output: odd }) }; expect((await told([[['get_market_price', {}]]], { toolkit: copilotToolkitOf('PUBLIC_MAINNET', { market }) })).answers).toEqual([['get_market_price', odd]]);
    // Which tools are held back is what their row says, and what the loop refuses in their name still passes.
    for (const id of CHAT) expect(answerForModel(id, { ok: true, surprise: 1 }).code, id).toBe(['STATUS', 'CONTEXT'].includes(toolEntry(id)!.privacy) ? 'TOOL_OUTPUT_WITHHELD' : undefined); expect(answerForModel('get_wallet_context', { ok: false, code: 'TOOL_ARGUMENTS_INVALID' })).toEqual({ ok: false, code: 'TOOL_ARGUMENTS_INVALID' });
  });
});

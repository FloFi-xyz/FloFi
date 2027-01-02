// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what each surface offers a model, compared with the one catalogue, and how much of every request it takes. A tool that is
 * offered and not listed there, one listed there and never offered, or a prompt that grows past its ceiling is a failure.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setActiveNetworkScope } from '../domain/network-scope';
import { COPILOT_AGENT_VERSION } from '../domain/copilot-agent';
import { copilotToolkitOf, type CopilotExtraTools } from '../platform/copilot-tools';
import { toolsOn } from '../platform/tool-catalogue';
import { agentSurfaceTools, copilotAgentInstructions, runCopilotAgent, type CopilotAgentSurface } from './copilot-agent';
import { copilotSupportsSection } from './copilot-capabilities';
import { ALLOCATION_BACKTEST_TOOL } from './copilot-allocation-tool';
import { COPILOT_RISK_TOOL_DEFINITION } from './copilot-risk-tool';
import { COPILOT_BACKTEST_TOOL_DEFINITION } from './copilot-backtest-tool';
import { COPILOT_PRICE_HISTORY_TOOL_DEFINITION } from './copilot-price-history-tool';
import { COPILOT_KNOWLEDGE_TOOL_DEFINITION } from './copilot-knowledge-tool';
import { COPILOT_NOTIFICATION_TOOL_DEFINITION } from './copilot-notification-tool';
import { combineExtraTools } from './copilot-price-tool';
import { anthropicRequest } from './copilot-providers';
import { publicMarketTools } from './copilot-public-tools';
import { COPILOT_YIELD_TOOL_DEFINITIONS } from './copilot-yield-tools';
import { AVALANCHE_REGISTERED } from '@defi-workflow-engine/workflow-contracts';

afterEach(() => setActiveNetworkScope(null));
const SURFACES = ['WEB', 'TELEGRAM', 'WHATSAPP'] as const satisfies readonly CopilotAgentSurface[];
const set = (definitions: readonly Record<string, unknown>[]): CopilotExtraTools => ({ definitions, run: async () => ({ name: null, category: null, outcome: 'UNUSED', output: {} }) });
/** The reads a deployment adds to a surface's toolkit: the web's as `webMarketTools` combines them; Telegram's without the state of a browser session; WhatsApp none. */
const extra = (surface: CopilotAgentSurface) => surface === 'WHATSAPP' ? undefined
  : combineExtraTools(publicMarketTools({}, async () => false), set(COPILOT_YIELD_TOOL_DEFINITIONS), set([COPILOT_BACKTEST_TOOL_DEFINITION]), set([COPILOT_PRICE_HISTORY_TOOL_DEFINITION]), set([ALLOCATION_BACKTEST_TOOL]), set([COPILOT_RISK_TOOL_DEFINITION]), set([COPILOT_KNOWLEDGE_TOOL_DEFINITION]), surface === 'WEB' ? set([COPILOT_NOTIFICATION_TOOL_DEFINITION]) : null);
/** The first request of a turn, as the provider gets it. */
async function first(surface: CopilotAgentSurface, options: { readonly lean: boolean; readonly toolkit?: boolean; readonly funds?: boolean }) {
  let sent = ''; const market = extra(surface);
  await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'x' }] }, { settings: { model: 'm', temperature: null, maxOutputTokens: 100, reasoningEffort: null }, surface, leanStart: options.lean, funds: options.funds ?? true,
    ...options.toolkit === false ? {} : { toolkit: copilotToolkitOf('PUBLIC_MAINNET', market ? { market } : {}) },
    transport: async ({ body }) => { sent = body; return { status: 200, body: JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'x' }] }] }) }; } });
  const { instructions, tools } = JSON.parse(sent) as { instructions: string; tools: { name: string }[] };
  return { instructions, tools, names: tools.map(tool => tool.name), size: { instructions: instructions.length, tools: JSON.stringify(tools).length } };
}
const sorted = (names: readonly string[]) => [...names].sort();
const ON_DEMAND = ['change_workflow_step', 'remove_workflow_step', 'plan_workflow_for_goal', 'manage_liquidity_position', 'propose_automations', 'change_automation', 'plan_goal', 'validate_strategy'];
/** What the web and Telegram have beside them: a read that opens with the automations, and a target allocation. */
const onDemand = (surface: CopilotAgentSurface) => surface === 'WHATSAPP' ? ON_DEMAND : [...ON_DEMAND, 'get_price_history', 'backtest_recurring_buy', 'backtest_allocation', 'rebalance_portfolio', 'check_risks'];

describe.each(SURFACES)('the tools of %s', surface => {
  it('are the ones the catalogue lists there, each once: the opener stands for the ones it adds', async () => {
    const lean = await first(surface, { lean: true }), opened = await first(surface, { lean: false });
    expect(sorted([...new Set([...lean.names, ...opened.names])])).toEqual(sorted(toolsOn(surface)));
    for (const { names } of [lean, opened]) expect(new Set(names).size).toBe(names.length);
    expect(sorted(opened.names.filter(name => !lean.names.includes(name)))).toEqual(sorted(onDemand(surface))); expect(lean.names.filter(name => !opened.names.includes(name))).toEqual(['open_workflow_capabilities']);
  });
  it('do not lose what FloFi does for the person when the read-only toolkit is off', async () => {
    const { names } = await first(surface, { lean: true, toolkit: false });
    expect(names).toEqual([...agentSurfaceTools(surface, true).map(tool => String(tool.name)), 'flofi_reference', 'propose_workflow_steps', ...surface === 'WEB' ? ['workflow_lifecycle'] : [], 'open_workflow_capabilities']);
    for (const name of names) expect(toolsOn(surface)).toContain(name);
  });
  it('are the only ones the instructions tell it to use', () => {
    const told = copilotAgentInstructions(surface, true), everywhere = [...toolsOn('WEB'), ...toolsOn('TELEGRAM'), ...toolsOn('MCP')];
    // Named with the condition of being there, so it is told what to say without it.
    const conditional = ['get_notification_status'];
    for (const name of everywhere) if (new RegExp(`\\b${name}\\b`).test(told) && !conditional.includes(name)) expect(toolsOn(surface), name).toContain(name);
    for (const gone of ['propose_automation', 'manage_automation', 'show_guardians']) expect(told).not.toMatch(new RegExp(`\\b${gone}\\b`));
  });
  // BUILD-FLOFI-UNIVERSAL-ONRAMP-001: a deployment with no provider on offers no purchase with money, and says that there is none.
  it('has no word of adding funds with money where no provider is on', async () => {
    const off = await first(surface, { lean: true, funds: false }), on = await first(surface, { lean: true });
    expect(off.names).not.toContain('add_funds'); expect(off.instructions).toContain('fiat on-ramps and off-ramps'); expect(off.instructions).not.toMatch(/PIX|add_funds/); expect(on.instructions).not.toContain('fiat on-ramps'); expect(on.names.includes('add_funds')).toBe(surface === 'WEB');
  });
});

/**
 * Characters of the first request of a turn (its fixed prefix: instructions, then tools), just above what BUILD-FLOFI-AGENTIC-HARNESS-002 ends with: 75,668 on the web with nothing in progress (100,733 with every capability), 91,437
 * in Telegram and 63,987 in WhatsApp. Before it, main sent 70,997 (111,052), 99,919 and 71,574. The first is larger on purpose: it holds the steps of a workflow, so a swap in free words takes one request and not two. Every turn pays
 * for it, so raise one only on purpose: a rule is said once, in the instructions, in the schema of the field it is about, or beside the data it is about.
 * BUILD-FLOFI-AGENTIC-RAG-001 added `search_documents` (1,250 characters, about 290 tokens), only where a deployment turns its documents on; without them a request is what it was.
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-001 added one line of instructions on the web and in Telegram (290 characters) and `backtest_recurring_buy` with the automations it opens with (about 2,400, some 600 tokens): a first request
 * with nothing in progress carries only the line.
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 added one line of instructions (254 characters) and one of the opener on the web and in Telegram, and two tools (about 4,700 characters, some 1,200 tokens) in a set of their own: a turn that
 * starts lean, or with work in progress, does not carry them (440 and 1,170 characters more than before). WhatsApp, which shows no portfolio, is what it was to the byte.
 * BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 added one line of instructions on the web and in Telegram (92 characters) and one of the opener, `check_risks` in a set of its own, and the rule of a recurring purchase in the schema of the
 * tool it already had (about 2,000 characters more with every capability open, some 500 tokens, and 150 on a lean start). WhatsApp is what it was.
 * BUILD-FLOFI-UFA-005 added one field, `feesIncluded`, to a request of steps and to a goal: about 70 characters each on a lean start of the web and Telegram, and up to 200 in all with every capability open. Without it a limit "with the fees" would be taken as the amount, in silence.
 * BUILD-FLOFI-PRODUCT-RELIABILITY-004 added `get_price_history` to the set of `check_risks` (about 1,500 characters with every capability open) and half a line to the opener.
 */
const CEILING: Readonly<Record<CopilotAgentSurface, { readonly instructions: number; readonly lean: number; readonly opened: number }>> = {
  WEB: { instructions: 23_950, lean: 54_300, opened: 90_100 }, TELEGRAM: { instructions: 22_700, lean: 46_100, opened: 81_900 }, WHATSAPP: { instructions: 19_000, lean: 20_300, opened: 45_700 } };
/** BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001: what Avalanche adds where the build registers it, as measured: its name, its 18 Aave reserves and that only USDC arrives there. The default build keeps the ceilings above. */
const AVALANCHE_ADDS = AVALANCHE_REGISTERED ? { instructions: 340, lean: 36, opened: 72 } : { instructions: 0, lean: 0, opened: 0 };
it('the public market reads of every surface: refused by the surface\'s own admission before any source is asked', async () => {
  const asked: number[] = [], tools = publicMarketTools({}, async cost => { asked.push(cost); return false; });
  expect(tools.definitions.map(tool => tool.name)).toEqual(['discover_tokens', 'research_token', 'compare_tokens', 'get_market_price']);
  expect((await tools.run('discover_tokens', '{"network":"base","mode":"trending"}', { language: 'EN' })).outcome).toBe('MARKET_REQUEST_LIMITED'); expect(asked).toHaveLength(1);
  expect((await tools.run('send_transaction', '{}', { language: 'EN' })).outcome).toBe('TOOL_NOT_ALLOWED');
});
describe('what every request carries', () => {
  it.each(SURFACES)('%s stays under its ceiling, lean and opened', async surface => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    const lean = await first(surface, { lean: true, funds: false }), opened = await first(surface, { lean: false, funds: false });
    expect(lean.size.instructions).toBeLessThan(CEILING[surface].instructions + AVALANCHE_ADDS.instructions); expect(lean.size.tools).toBeLessThan(CEILING[surface].lean + AVALANCHE_ADDS.lean); expect(opened.size.tools).toBeLessThan(CEILING[surface].opened + AVALANCHE_ADDS.opened);
    // A turn that starts lean still knows that a scheduled deposit is one of them.
    expect(String((lean.tools.find(tool => tool.name === 'open_workflow_capabilities') as unknown as { description: string }).description)).toContain('scheduled Aave deposits');
    // One prefix for every turn of a surface, so a provider can keep it.
    expect(opened.instructions).toBe(lean.instructions);
  });
  // BUILD-FLOFI-UNIVERSAL-ONRAMP-001: only where a provider of purchases with money is on. Without one a request is what it was, to the byte.
  it.each(SURFACES)('%s with purchases on carries little more', async surface => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    const off = await first(surface, { lean: true, funds: false }), on = await first(surface, { lean: true });
    expect(on.size.instructions - off.size.instructions).toBeLessThan(surface === 'WEB' ? 620 : 120); expect(on.size.tools - off.size.tools).toBeLessThan(surface === 'WEB' ? 1_500 : 1);
  });
});

/**
 * What a provider can keep of a request between turns and between rounds: the tools and the instructions, the same bytes whoever asks and whatever they ask. Both providers read them before the
 * conversation, so one changed byte there makes a turn pay for all of it again. It says nothing of what a provider does keep: that is only in its own usage figures.
 */
describe.each([['OPENAI', true], ['ANTHROPIC', false]] as const)('the prefix %s can cache', (provider, lean) => {
  type Body = Record<string, unknown>;
  const card = (network: string) => ({ version: 1, steps: [{ index: 0, kind: 'SWAP', network, summary: 'Swap' }], pending: null, request: { open: false }, wallet: {} });
  const read = { status: 200, body: JSON.stringify({ status: 'completed', output: [{ type: 'reasoning', summary: [], encrypted_content: `flofi.anthropic.turn.v1:${JSON.stringify([{ type: 'tool_use', id: 'c1', name: 'flofi_reference', input: {} }])}` },
    { type: 'function_call', call_id: 'c1', name: 'flofi_reference', arguments: '{"kind":"CONCEPT","id":"SLIPPAGE"}' }] }) };
  const say = { status: 200, body: JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'x' }] }] }) };
  const opens = { status: 200, body: JSON.stringify({ status: 'completed', output: [{ type: 'function_call', call_id: 'c1', name: 'open_workflow_capabilities', arguments: '{}' }] }) };
  /** The requests of one turn, as the provider's adapter sends them. */
  async function sent(surface: CopilotAgentSurface, input: Record<string, unknown>, answers: readonly { status: number; body: string }[], glossary: string | null = null): Promise<Body[]> {
    const bodies: Body[] = [], market = extra(surface);
    await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'x' }], ...input }, { settings: { model: 'm', temperature: null, maxOutputTokens: 100, reasoningEffort: null }, surface, leanStart: lean, glossary,
      toolkit: copilotToolkitOf('PUBLIC_MAINNET', market ? { market } : {}), transport: async ({ body }) => { bodies.push(JSON.parse(body) as Body); return answers[Math.min(bodies.length, answers.length) - 1]!; } });
    return bodies.map(body => provider === 'ANTHROPIC' ? anthropicRequest(body) : body);
  }
  const fixed = (body: Body) => JSON.stringify([body.tools, provider === 'ANTHROPIC' ? (body.system as unknown[])[0] : body.instructions]);
  it.each(SURFACES)('%s: is the same in every language, conversation, context and round', async surface => {
    const [first] = await sent(surface, {}, [say]);
    const others = [...await sent(surface, { replyLanguage: 'PT', messages: [{ role: 'user', text: 'oi' }, { role: 'assistant', text: 'Olá!' }, { role: 'user', text: 'o que é slippage?' }] }, [read, say]), ...await sent(surface, { replyLanguage: 'EN', languageAsked: true }, [say], 'Glossary:\n"merenda" means USDC')];
    expect(others).toHaveLength(3); for (const body of others) expect(fixed(body) === fixed(first!)).toBe(true);
    const inProgress = [...await sent(surface, { context: card('BASE'), contextKey: 'c0000000000000000' }, [say]), ...await sent(surface, { context: card('SOLANA'), contextKey: 'c0000000000000001', replyLanguage: 'PT' }, [read, say])];
    for (const body of inProgress) expect(fixed(body) === fixed(inProgress[0]!)).toBe(true);
    // Anthropic keeps one tool list in every turn. OpenAI has two, the opened one from the first round when work is in progress.
    expect(fixed(inProgress[0]!) === fixed(first!)).toBe(!lean);
  });
  if (provider === 'OPENAI') it('opening the capabilities moves the turn from one of the two prefixes to the other, never to a third', async () => {
    const [before, after] = await sent('WEB', {}, [opens, say]), [opened] = await sent('WEB', { context: card('BASE'), contextKey: 'c0000000000000000' }, [say]);
    expect(fixed(after!) === fixed(opened!)).toBe(true); expect(after!.instructions).toBe(before!.instructions); expect(after!.prompt_cache_key).toBe(before!.prompt_cache_key);
    const names = (body: Body) => (body.tools as { name: string }[]).map(tool => tool.name), kept = names(before!).indexOf('open_workflow_capabilities');
    expect(names(after!).slice(0, kept)).toEqual(names(before!).slice(0, kept)); expect(kept).toBeGreaterThan(30);
  });
  else it('marks the fixed prefix for an hour and the conversation so far for five minutes', async () => {
    const [, second] = await sent('TELEGRAM', { replyLanguage: 'PT' }, [read, say]), system = second!.system as Record<string, unknown>[], turns = second!.messages as { role: string; content: Record<string, unknown>[] }[];
    expect(system[0]!.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' }); expect(system.slice(1).every(block => block.cache_control === undefined)).toBe(true);
    expect(turns.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'tool_result', cache_control: { type: 'ephemeral' } }] });
    expect(turns.slice(0, -1).flatMap(turn => turn.content).every(block => block.cache_control === undefined)).toBe(true);
  });
});
it('the fixed prefix does not depend on what this process has read: an official catalog that loads later changes nothing in it', async () => {
  const text = async (catalogs: boolean) => { vi.resetModules(); const agent = await import('./copilot-agent'); (await import('../domain/network-scope')).setActiveNetworkScope('PUBLIC_MAINNET'); if (catalogs) (await import('../domain/intelligence/intelligence.test-harness')).registerFixtureCatalogs(); return SURFACES.map(surface => agent.copilotAgentInstructions(surface)); };
  try { const cold = await text(false), warm = await text(true); expect(warm).toEqual(cold); expect(new Set(cold).size).toBe(3); } finally { vi.resetModules(); }
});
it('the capabilities of the registry reach the agent in fewer words and with nothing left out', () => {
  setActiveNetworkScope('PUBLIC_MAINNET'); vi.stubEnv('FLOFI_NETWORK_SCOPE', '');
  try {
    const told = copilotAgentInstructions('WEB'), registry = copilotSupportsSection(), line = (start: string) => registry.split('\n').find(item => item.startsWith(start))!;
    const own = (start: string) => told.split('\n').find(item => item.startsWith(start))!;
    /** The reserves of each network, by name; a dated Pendle token under its name alone. */
    const reserves = (text: string) => new Map([...text.matchAll(/(?:: |; )(Base|Arbitrum One|Ethereum): ([^;]+)/g)].map(([, network, list]) => [network, new Set(list!.replace(/ by their full name with its date$/, '').split(/, and | and |, /).map(name => name.replace(/-\d{1,2}[A-Z]{3}\d{4}$/, '')))]));
    const known = reserves(line('- SUPPLY, BORROW, REPAY, WITHDRAW on Aave V3')); expect([...known.keys()]).toEqual(['Base', 'Arbitrum One', 'Ethereum']); expect(known.get('Ethereum')!.size).toBeGreaterThan(40);
    expect(reserves(own('- SUPPLY, BORROW, REPAY, WITHDRAW on Aave V3'))).toEqual(known);
    for (const [market] of line('- SOLANA LENDING').matchAll(/(?:Kamino|Jupiter) [\w ]+?(?= ·)/g)) expect(own('- SOLANA LENDING')).toContain(market);
    expect(own('- SOLANA LENDING')).toContain('Jupiter Lend Earn with SOL, USDC and USDT (supply, withdraw)'); expect(own('- SOLANA LENDING')).toContain('Kamino Main Market with SOL, USDC and USDT (supply, borrow, repay, withdraw)');
    for (const value of line('- BRS:').match(/BRSx\w+|0x[0-9a-f]{40}|\w+ → \w+/g)!) expect(own('- BRS:')).toContain(value);
    for (const part of ['never in US dollars', 'never offer another route as the same thing', 'not affiliated with Nora', 'does not mint or redeem BRS', 'never promises its value']) expect(own('- BRS:')).toContain(part);
    expect(own('- BRIDGE')).toContain('between any two of Solana, Base, Arbitrum One, Ethereum and Robinhood Chain'); expect(own('- BRIDGE')).toContain('to Robinhood Chain arrives as USDG'); expect(own('- TRANSFER')).toContain('never to the connected wallet in its place');
    expect(own('- Networks')).toContain('Flofi runs on mainnets only and declines them'); expect(own('- Networks')).not.toContain('BASE_SEPOLIA');
  } finally { vi.unstubAllEnvs(); }
});

describe('what the model is told', () => {
  it('on every surface: understand first, one call for each thing, nothing chosen or replaced for the person, corrections on the latest state, and no word of its own on what was done', () => {
    for (const surface of SURFACES) {
      const told = copilotAgentInstructions(surface);
      for (const part of ['First understand what the user wants', 'prepares nothing', 'Make one call for each thing they ask, in their order', 'never choose a value for them', 'in the place of the one they named', 'What they exclude, deny or correct is part of the request',
        'HANDED_TO_FLOFI', 'never explain where to click for something a tool of yours does', 'Nothing was done, created, saved, changed, simulated, approved, signed or sent unless FloFi\'s own message in this conversation says so', 'beside a call write only the answer to what else they asked, or nothing', 'the language of the user\'s latest message', 'or in the one they asked for, until they ask for another']) expect(told, `${surface}: ${part}`).toContain(part);
      // Only right after a link to sign does a chat answer a "yes" by itself; elsewhere the model reads it.
      expect(told.includes('Right after FloFi sends a link to sign, it answers a bare "yes"'), surface).toBe(surface !== 'WEB'); expect(told).not.toContain('answers a bare "yes", "ok" or "go" itself as a request to authorize');
      // The former rules the typed fields replace.
      expect(told).not.toMatch(/amount null, draft false|Leave each saved recipient null|do not author them through a workflow capability|SCHEDULED_DCA/);
    }
  });
  it('and where FloFi does not show or change something, to say where it is', () => {
    expect(copilotAgentInstructions('WHATSAPP')).toContain('are not shown or changed in this chat: say that they are in the FloFi web app'); expect(copilotAgentInstructions('TELEGRAM')).toContain('kept in the FloFi web app'); expect(copilotAgentInstructions('WEB')).toContain('To simulate, review, run, execute or send the workflow, and to say what it would cost or what keeps it from going on, use workflow_lifecycle.');
  });
});

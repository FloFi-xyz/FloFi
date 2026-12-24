// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what each surface offers a model, compared with the one catalogue, and how much of every request it takes. A tool that is
 * offered and not listed there, one listed there and never offered, or a prompt that grows past its ceiling is a failure.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setActiveNetworkScope } from '../domain/network-scope';
import { COPILOT_AGENT_VERSION } from '../domain/copilot-agent';
import { copilotToolkitOf, type CopilotExtraTools } from '../platform/copilot-tools';
import { toolsOn } from '../platform/tool-catalogue';
import { agentSurfaceTools, copilotAgentInstructions, runCopilotAgent, type CopilotAgentSurface } from './copilot-agent';
import { COPILOT_NOTIFICATION_TOOL_DEFINITION } from './copilot-notification-tool';
import { combineExtraTools } from './copilot-price-tool';
import { publicMarketTools } from './copilot-public-tools';
import { COPILOT_YIELD_TOOL_DEFINITIONS } from './copilot-yield-tools';

afterEach(() => setActiveNetworkScope(null));
const SURFACES = ['WEB', 'TELEGRAM', 'WHATSAPP'] as const satisfies readonly CopilotAgentSurface[];
const set = (definitions: readonly Record<string, unknown>[]): CopilotExtraTools => ({ definitions, run: async () => ({ name: null, category: null, outcome: 'UNUSED', output: {} }) });
/** The reads a deployment adds to a surface's toolkit: the web's as `webMarketTools` combines them; Telegram's without the state of a browser session; WhatsApp none. */
const extra = (surface: CopilotAgentSurface) => surface === 'WHATSAPP' ? undefined
  : combineExtraTools(publicMarketTools({}, async () => false), set(COPILOT_YIELD_TOOL_DEFINITIONS), surface === 'WEB' ? set([COPILOT_NOTIFICATION_TOOL_DEFINITION]) : null);
/** The first request of a turn, as the provider gets it. */
async function first(surface: CopilotAgentSurface, options: { readonly lean: boolean; readonly toolkit?: boolean }) {
  let sent = ''; const market = extra(surface);
  await runCopilotAgent({ version: COPILOT_AGENT_VERSION, messages: [{ role: 'user', text: 'x' }] }, { settings: { model: 'm', temperature: null, maxOutputTokens: 100, reasoningEffort: null }, surface, leanStart: options.lean,
    ...options.toolkit === false ? {} : { toolkit: copilotToolkitOf('PUBLIC_MAINNET', market ? { market } : {}) },
    transport: async ({ body }) => { sent = body; return { status: 200, body: JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'x' }] }] }) }; } });
  const { instructions, tools } = JSON.parse(sent) as { instructions: string; tools: { name: string }[] };
  return { instructions, tools, names: tools.map(tool => tool.name), size: { instructions: instructions.length, tools: JSON.stringify(tools).length } };
}
const sorted = (names: readonly string[]) => [...names].sort();
const ON_DEMAND = ['propose_workflow_steps', 'change_workflow_step', 'remove_workflow_step', 'plan_workflow_for_goal', 'manage_liquidity_position', 'propose_automations', 'change_automation'];

describe.each(SURFACES)('the tools of %s', surface => {
  it('are the ones the catalogue lists there, each once: the opener stands for the ones it adds', async () => {
    const lean = await first(surface, { lean: true }), opened = await first(surface, { lean: false });
    expect(sorted([...new Set([...lean.names, ...opened.names])])).toEqual(sorted(toolsOn(surface)));
    for (const { names } of [lean, opened]) expect(new Set(names).size).toBe(names.length);
    expect(sorted(opened.names.filter(name => !lean.names.includes(name)))).toEqual(sorted(ON_DEMAND)); expect(lean.names.filter(name => !opened.names.includes(name))).toEqual(['open_workflow_capabilities']);
  });
  it('do not lose what FloFi does for the person when the read-only toolkit is off', async () => {
    const { names } = await first(surface, { lean: true, toolkit: false });
    expect(names).toEqual([...agentSurfaceTools(surface).map(tool => String(tool.name)), 'flofi_reference', 'open_workflow_capabilities', ...surface === 'WEB' ? ['workflow_lifecycle'] : []]);
    for (const name of names) expect(toolsOn(surface)).toContain(name);
  });
  it('are the only ones the instructions tell it to use', () => {
    const told = copilotAgentInstructions(surface), everywhere = [...toolsOn('WEB'), ...toolsOn('TELEGRAM'), ...toolsOn('MCP')];
    // Named with the condition of being there, so it is told what to say without it.
    const conditional = ['get_notification_status'];
    for (const name of everywhere) if (new RegExp(`\\b${name}\\b`).test(told) && !conditional.includes(name)) expect(toolsOn(surface), name).toContain(name);
    for (const gone of ['propose_automation', 'manage_automation', 'show_guardians']) expect(told).not.toMatch(new RegExp(`\\b${gone}\\b`));
  });
});

/**
 * Characters of the first request of a turn (its fixed prefix: instructions, then tools), a little above what this build ends with. Before it, main sent 63,749 on
 * the web (98,163 with the capabilities open), 45,882 (80,296) in Telegram and 36,119 (70,533) in WhatsApp. Raise one only on purpose.
 */
const CEILING: Readonly<Record<CopilotAgentSurface, { readonly instructions: number; readonly lean: number; readonly opened: number }>> = {
  WEB: { instructions: 30_000, lean: 56_500, opened: 103_000 }, TELEGRAM: { instructions: 27_000, lean: 48_500, opened: 95_000 }, WHATSAPP: { instructions: 23_500, lean: 13_000, opened: 59_500 } };
it('the public market reads of every surface: refused by the surface\'s own admission before any source is asked', async () => {
  const asked: number[] = [], tools = publicMarketTools({}, async cost => { asked.push(cost); return false; });
  expect(tools.definitions.map(tool => tool.name)).toEqual(['discover_solana_tokens', 'research_solana_token', 'compare_solana_tokens', 'discover_tokens', 'research_token', 'compare_tokens', 'get_market_price']);
  expect((await tools.run('discover_tokens', '{"network":"base","mode":"trending"}', { language: 'EN' })).outcome).toBe('MARKET_REQUEST_LIMITED'); expect(asked).toHaveLength(1);
  expect((await tools.run('send_transaction', '{}', { language: 'EN' })).outcome).toBe('TOOL_NOT_ALLOWED');
});
describe('what every request carries', () => {
  it.each(SURFACES)('%s stays under its ceiling, lean and opened', async surface => {
    setActiveNetworkScope('PUBLIC_MAINNET');
    const lean = await first(surface, { lean: true }), opened = await first(surface, { lean: false });
    expect(lean.size.instructions).toBeLessThan(CEILING[surface].instructions); expect(lean.size.tools).toBeLessThan(CEILING[surface].lean); expect(opened.size.tools).toBeLessThan(CEILING[surface].opened);
    // One prefix for every turn of a surface, so a provider can keep it.
    expect(opened.instructions).toBe(lean.instructions);
  });
});

describe('what the model is told', () => {
  it('on every surface: understand first, one call for each thing, nothing chosen or replaced for the person, corrections on the latest state, and no word of its own on what was done', () => {
    for (const surface of SURFACES) {
      const told = copilotAgentInstructions(surface);
      for (const part of ['First understand what the user wants', 'prepares nothing', 'Make one call for each thing they ask, in their order', 'never choose a value for them', 'in the place of the one they named', 'What they exclude, deny or correct is part of the request',
        'HANDED_TO_FLOFI', 'never explain where to click for something a tool of yours does', 'Never say that something was done', 'the language of the user\'s latest message']) expect(told, `${surface}: ${part}`).toContain(part);
      // The former rules the typed fields replace.
      expect(told).not.toMatch(/amount null, draft false|Leave each saved recipient null|do not author them through a workflow capability|SCHEDULED_DCA/);
    }
  });
  it('and where FloFi does not show or change something, to say where it is', () => {
    expect(copilotAgentInstructions('WHATSAPP')).toContain('are not shown or changed in this chat: say that they are in the FloFi web app'); expect(copilotAgentInstructions('TELEGRAM')).toContain('kept in the FloFi web app'); expect(copilotAgentInstructions('WEB')).toContain('To simulate, review, run, execute or send the workflow, and to say what it would cost or what keeps it from going on, use workflow_lifecycle.');
  });
});

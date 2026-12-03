// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PERFORMANCE-AND-ENGINEERING-OPTIMIZATION-002 (WS04): what every MCP request rebuilt although no request or principal changes it.
 * The gateway builds one server per request; the JSON Schema form of each tool's arguments (a deep copy of a module constant) and the panel's
 * HTML were built for every one of them. Counted here, never timed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMcpHandler } from '@modelcontextprotocol/server';

const panel = vi.hoisted(() => ({ renders: 0 }));
vi.mock('./app/panel.ts', async original => {
  const real = await original<typeof import('./app/panel.ts')>();
  return { ...real, panelHtml: (settings: Parameters<typeof real.panelHtml>[0]) => { panel.renders += 1; return real.panelHtml(settings); } };
});

import { PANEL_URI, PREVIOUS_PANEL_URI, panelHtml } from './app/panel.ts';
import { credential, gatewayEnv, session } from './gateway.test-harness';
import type { McpOAuthPrincipal } from './config';
import type { McpRuntime } from './runtime';
import { createFlofiMcpServer, toolSchemaJson, type ToolContext } from './tools';
import { PublicStrategyInputSchema } from '../engine/strategy-spec';

afterEach(() => { vi.restoreAllMocks(); });
/** A parsed value that is a tool's argument schema in its JSON form. */
const isArgumentSchema = (value: unknown) => !!value && typeof value === 'object' && (value as { type?: unknown }).type === 'object' && 'properties' in value;

describe('the JSON Schema form of a tool\'s arguments is made once per process, not once per request', () => {
  const alice = { principal: 'mcp-alice', token: credential(), wallets: ['0x' + '1'.repeat(40)] }, bob = { principal: 'mcp-bob', token: credential(), wallets: ['0x' + '2'.repeat(40)] };
  const env = gatewayEnv([alice, bob]);
  /** How many argument schemas one request deep-copied (JSON text parsed back into a schema object). */
  async function copies(request: () => Promise<unknown>): Promise<number> {
    const parse = vi.spyOn(JSON, 'parse');
    await request();
    const count = parse.mock.results.filter(result => result.type === 'return' && isArgumentSchema(result.value)).length;
    parse.mockRestore();
    return count;
  }

  it('later requests copy no schema (before: one deep copy per tool, for every request), and list the same tools', async () => {
    const first = session({ env, token: alice.token });
    const listed = (await first.request('tools/list')).result as { tools: { name: string; inputSchema: Record<string, unknown> }[] };
    expect(listed.tools.length).toBeGreaterThan(15);
    expect(await copies(() => session({ env, token: alice.token }).callTool('get_supported_networks', {}))).toBe(0);
    expect(await copies(() => session({ env, token: bob.token }).callTool('get_supported_networks', {}))).toBe(0);
    // The schemas a later request (and another principal) lists are the same documents: arguments are not principal data.
    let again!: typeof listed;
    expect(await copies(async () => { again = (await session({ env, token: bob.token }).request('tools/list')).result as typeof listed; })).toBe(0);
    expect(again).toEqual(listed);
    for (const tool of again.tools) expect(tool.inputSchema, tool.name).toMatchObject({ type: 'object' });
  });

  it('the shared form is the schema\'s own JSON, deeply frozen, and one object per schema', () => {
    const json = toolSchemaJson(PublicStrategyInputSchema);
    expect(json).toEqual(JSON.parse(JSON.stringify(PublicStrategyInputSchema)));
    expect(toolSchemaJson(PublicStrategyInputSchema)).toBe(json);
    const frozen = (value: unknown): boolean => !value || typeof value !== 'object' || Object.isFrozen(value) && Object.values(value).every(frozen);
    expect(frozen(json)).toBe(true);
    expect(() => { (json as Record<string, unknown>).type = 'string'; }).toThrow(TypeError);
    // Another schema object (even an equal one) has its own form.
    const other = JSON.parse(JSON.stringify(PublicStrategyInputSchema)) as typeof PublicStrategyInputSchema;
    expect(toolSchemaJson(other)).not.toBe(json);
    expect(toolSchemaJson(other)).toEqual(json);
  });

  it('a request still validates its arguments against the schema', async () => {
    const result = await session({ env, token: alice.token }).callTool('get_execution_status', { executionId: 'not an id' });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/Invalid arguments|Input validation/);
  });
});

describe('the approval panel\'s HTML is rendered when a host reads it, not for every request', () => {
  const origin = 'https://flofi.test';
  const principal: McpOAuthPrincipal = { kind: 'mcp-oauth', id: 'grant-1', tenantId: 'tenant', accountId: 'mcpacct_1', clientId: 'https://client.test/app', clientName: 'Client',
    scopes: [], wallets: [] } as unknown as McpOAuthPrincipal;
  const runtime = { kind: 'embedded', mode: async () => 'harness', preview: async () => ({ ok: false, code: 'UNUSED' }), run: async () => ({ ok: true, value: null }),
    journal: async () => ({ ok: true, value: null }), evidence: async () => ({ ok: true, value: null }) } as unknown as McpRuntime;
  const ui = { resourceUri: PANEL_URI, inFrameProbeHosts: ['claude-desktop'], frameAncestors: ['https://chatgpt.com'] };
  const context = (): ToolContext => ({ principal, runtime, ui, state: {} as never, oauth: { origin, resource: `${origin}/api/mcp` } as never });
  /** One request against a server built for it, as the gateway serves it. */
  async function ask(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const handler = createMcpHandler(() => createFlofiMcpServer(context()));
    const response = await handler.fetch(new Request(`${origin}/api/mcp`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' } }));
    const text = await response.text(), json = response.headers.get('content-type')?.startsWith('text/event-stream') ? text.split('\n').find(line => line.startsWith('data: '))?.slice(6) : text;
    await handler.close().catch(() => undefined);
    return JSON.parse(json ?? 'null') as Record<string, unknown>;
  }

  it('a tool listing or a resource listing renders nothing (before: one render per request)', async () => {
    panel.renders = 0;
    const tools = (await ask('tools/list')).result as { tools: unknown[] }, resources = (await ask('resources/list')).result as { resources: { uri: string }[] };
    expect(tools.tools.length).toBeGreaterThan(15);
    expect(resources.resources.map(resource => resource.uri)).toContain(PANEL_URI);
    expect(panel.renders).toBe(0);
  });

  it('reading the panel renders it once and serves exactly the same document, for the current and an older resource', async () => {
    const expected = panelHtml({ origin, inFrameProbeHosts: ui.inFrameProbeHosts, frameAncestors: ui.frameAncestors });
    for (const uri of [PANEL_URI, PREVIOUS_PANEL_URI]) {
      panel.renders = 0;
      const read = (await ask('resources/read', { uri })).result as { contents: { uri: string; text: string }[] };
      expect(read.contents).toHaveLength(1);
      expect(read.contents[0]).toMatchObject({ uri, text: expected });
      expect(panel.renders).toBe(1);
    }
  });
});

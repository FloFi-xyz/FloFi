// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: Agents draws the board from what the existing Agents and Connections pages read. Before any answer it claims no connection, no
// request and no link, and it never offers an action FloFi does not have.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentsPage, readAgentsEarly } from './agents';
import { assistantConnections, connectionsView } from '../app/connections-action';
import { earlyOr } from '../state/early-reads';
import { recallPage } from '../state/page-memory';

vi.mock('../app/connections-action', () => ({ assistantConnections: vi.fn(() => new Promise(() => undefined)), connectionsView: vi.fn(() => new Promise(() => undefined)),
  withdrawApproval: vi.fn() }));

describe('APPV2 agents', () => {
  const html = renderToStaticMarkup(<AgentsPage label="Agents"/>);
  it('offers the two assistants and the MCP endpoint for any other agent', () => {
    expect(html).toContain('Connect an agent');
    for (const text of ['Claude</strong>', 'ChatGPT</strong>', 'Another agent', 'https://flofi.xyz/api/mcp', 'Add the FloFi connector to Claude.', 'Add the FloFi app to ChatGPT.']) expect(html).toContain(text);
    // One wording for both: the same call to action, beside each provider's own kind of connection.
    expect(html.split('>View step-by-step guide</button>')).toHaveLength(3);
    // Each button is described by its own provider's name, which the shared wording does not say.
    for (const provider of ['Claude', 'ChatGPT']) {
      const id = html.match(new RegExp(`<strong id="([^"]+)">${provider}</strong>`))![1]!;
      expect(html.split(`aria-describedby="${id}"`)).toHaveLength(2);
    }
    // The providers' own marks, from the repository's official copies: never a redrawn or generic icon.
    for (const mark of ['/brand/providers/claude-spark.svg', '/brand/providers/openai-blossom-black.svg', '/brand/providers/openai-blossom-white.svg']) expect(html).toContain(mark);
    for (const section of ['Connect an agent', 'Requests waiting for your signature', 'Connected agents']) expect(html).toContain(section);
  });
  it('claims nothing before the connections are read, and offers no action FloFi does not have', () => {
    expect(html).toContain('Checking your assistant connection…');
    for (const absent of ['Agent connected', 'No request is waiting.', 'Withdraw request', 'Revoke', 'Review']) expect(html).not.toContain(absent);
  });
  it('BUILD-FLOFI-PERFORMANCE-CORE-001: hands over and keeps the answers read before it is opened, and never a failure as one', async () => {
    const assistants = { ok: true, value: { endpoint: 'https://flofi.xyz/api/mcp', connected: ['Claude'] } }, own = vi.fn(async () => 'own');
    vi.mocked(assistantConnections).mockResolvedValueOnce(assistants as never); vi.mocked(connectionsView).mockResolvedValueOnce({ ok: false, code: 'CONNECTIONS_UNAVAILABLE' } as never);
    readAgentsEarly('a');
    expect(await earlyOr('agents:assistants:a', own)).toEqual(assistants.value); expect(own).not.toHaveBeenCalled();
    expect(await earlyOr('agents:connections:a', own)).toBe('own'); expect(own).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(recallPage('agents', 'a')).toEqual({ assistants: assistants.value, connections: null }));
  });
});

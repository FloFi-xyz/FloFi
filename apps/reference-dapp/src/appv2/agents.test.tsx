// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: Agents draws the board from what the existing Agents and Connections pages read. Before any answer it claims no connection, no
// request and no link, and it never offers an action FloFi does not have.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentsPage } from './agents';

vi.mock('../app/connections-action', () => ({ assistantConnections: vi.fn(() => new Promise(() => undefined)), connectionsView: vi.fn(() => new Promise(() => undefined)),
  withdrawApproval: vi.fn() }));

describe('APPV2 agents', () => {
  const html = renderToStaticMarkup(<AgentsPage label="Agents"/>);
  it('offers the two assistants and the MCP endpoint for any other agent', () => {
    expect(html).toContain('Connect an agent');
    for (const text of ['<strong>Claude</strong>', '<strong>ChatGPT</strong>', 'Another agent', 'https://flofi.xyz/api/mcp', 'See the steps']) expect(html).toContain(text);
    // The providers' own marks, from the repository's official copies: never a redrawn or generic icon.
    for (const mark of ['/brand/providers/claude-spark.svg', '/brand/providers/openai-blossom-black.svg', '/brand/providers/openai-blossom-white.svg']) expect(html).toContain(mark);
    for (const section of ['Connect an agent', 'Requests waiting for your signature', 'Connected agents']) expect(html).toContain(section);
  });
  it('claims nothing before the connections are read, and offers no action FloFi does not have', () => {
    expect(html).toContain('Checking your assistant connection…');
    for (const absent of ['Agent connected', 'No request is waiting.', 'Withdraw request', 'Revoke', 'Review']) expect(html).not.toContain(absent);
  });
});

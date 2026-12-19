// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it, vi } from 'vitest';
import { failoverReadRpc } from './bridge-read-rpc';

// BUILD-NORA-002: an endpoint that refuses a 2,000-block log window (any error code) gives way to the next one; the LayerZero delivery scan is not stuck.
it('a log-range refusal from a client without read context fails over to the next endpoint', async () => {
  const { createBaseSepoliaReadRpc } = await import('./public-testnet-rpc');
  const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const { method } = JSON.parse(String((init as RequestInit).body)) as { method: string };
    if (method === 'eth_chainId') return answer({ jsonrpc: '2.0', id: 1, result: '0x2105' });
    return String(url).includes('capped') ? answer({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'Under the Free tier plan, you can make eth_getLogs requests with up to a 10 block range.' } })
      : answer({ jsonrpc: '2.0', id: 1, result: [] });
  });
  try {
    const methods = ['eth_chainId', 'eth_getLogs'];
    const rpc = failoverReadRpc([createBaseSepoliaReadRpc('https://capped.example/rpc', methods, 3_000), createBaseSepoliaReadRpc('https://full.example/rpc', methods, 3_000)], 8453);
    expect(await rpc('eth_getLogs', [{ address: '0x' + '1'.repeat(40), fromBlock: '0x1', toBlock: '0x7d0' }])).toEqual([]);
  } finally { fetchMock.mockRestore(); }
});

// SPDX-License-Identifier: AGPL-3.0-only
/** All transports below are in-process test doubles: no RPC endpoint or public network is contacted. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JUPITER_LEND_PROGRAM, KAMINO_LEND_PROGRAM, KAMINO_MAIN_MARKET } from '@defi-workflow-engine/action-registry';
import { createSolanaRpc, solanaProgramAccountsAllowed, solanaRpcOverride } from './solana-rpc';

afterEach(() => { vi.unstubAllGlobals(); });
const OWNER = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', MINT = '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D';
/** Exactly what the Kamino Lend adapter sends (reference-compiler kamino-lend.ts listKaminoObligations). */
const kamino = (owner: unknown = OWNER) => [KAMINO_LEND_PROGRAM.klend, { encoding: 'base64', commitment: 'confirmed', filters: [{ dataSize: 3344 },
  { memcmp: { offset: 32, bytes: KAMINO_MAIN_MARKET.address } }, { memcmp: { offset: 64, bytes: owner } }] }];
/** Exactly what the Jupiter Lend adapter sends for one position NFT mint (reference-compiler jupiter-lend.ts). */
const jupiter = (mint: unknown = MINT) => [JUPITER_LEND_PROGRAM.vaults, { encoding: 'base64', commitment: 'confirmed', filters: [{ dataSize: JUPITER_LEND_PROGRAM.accounts.position.size },
  { memcmp: { offset: 14, bytes: mint } }] }];

describe('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 getProgramAccounts allowlist', () => {
  it('allows exactly the two owner-scoped lending lookups', () => {
    expect(KAMINO_LEND_PROGRAM.accounts.obligation.size).toBe(3344);
    expect(JUPITER_LEND_PROGRAM.accounts.position.size).toBe(71);
    expect(solanaProgramAccountsAllowed(kamino())).toBe(true);
    expect(solanaProgramAccountsAllowed(jupiter())).toBe(true);
  });

  it('denies every other shape', () => {
    const k = kamino() as [string, { encoding: string; commitment: string; filters: unknown[] }];
    const j = jupiter() as [string, { encoding: string; commitment: string; filters: unknown[] }];
    const denied: unknown[][] = [
      [], [k[0]], [...k, {}], ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', k[1]], [JUPITER_LEND_PROGRAM.lending, j[1]], [KAMINO_LEND_PROGRAM.farms, k[1]],
      // Kamino: another market, no owner, another size or offset, extra filter, an extra config key, another encoding or commitment, a bad owner.
      [k[0], { ...k[1], filters: [k[1].filters[0], { memcmp: { offset: 32, bytes: OWNER } }, k[1].filters[2]] }],
      [k[0], { ...k[1], filters: k[1].filters.slice(0, 2) }], [k[0], { ...k[1], filters: [{ dataSize: 4664 }, ...k[1].filters.slice(1)] }],
      [k[0], { ...k[1], filters: [k[1].filters[0], k[1].filters[1], { memcmp: { offset: 96, bytes: OWNER } }] }],
      [k[0], { ...k[1], filters: [...k[1].filters, { dataSize: 3344 }] }], [k[0], { ...k[1], dataSlice: { offset: 0, length: 0 } }],
      [k[0], { ...k[1], withContext: true }], [k[0], { ...k[1], encoding: 'jsonParsed' }], [k[0], { ...k[1], commitment: 'processed' }],
      [k[0], { filters: k[1].filters }], kamino('not-a-key'), kamino(42), kamino('1'.repeat(44) + 'x'),
      [k[0], { ...k[1], filters: [k[1].filters[0], k[1].filters[1], { memcmp: { offset: 64, bytes: OWNER, encoding: 'base58' } }] }],
      [k[0], { ...k[1], filters: [{ dataSize: 3344, extra: 1 }, ...k[1].filters.slice(1)] }],
      // Jupiter Lend: another size or offset, the Kamino shape on its program, no mint filter, a bad mint.
      [j[0], { ...j[1], filters: [{ dataSize: 72 }, j[1].filters[1]] }], [j[0], { ...j[1], filters: [j[1].filters[0], { memcmp: { offset: 8, bytes: MINT } }] }],
      [j[0], k[1]], [j[0], { ...j[1], filters: [j[1].filters[0]] }], jupiter('xyz'), [j[0], { ...j[1], filters: [] }], [j[0], { ...j[1], filters: 'all' }],
    ];
    for (const params of denied) expect(solanaProgramAccountsAllowed(params), JSON.stringify(params).slice(0, 160)).toBe(false);
  });

  it('the transport sends an allowed lookup and refuses anything else before it reaches the network', async () => {
    const methods: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)) as { method: string };
      methods.push(request.method);
      return Response.json({ jsonrpc: '2.0', id: 1, result: [] });
    }));
    const rpc = createSolanaRpc('http://127.0.0.1:1/rpc', true);
    expect(await rpc('getProgramAccounts', kamino())).toEqual([]);
    expect(await rpc('getProgramAccounts', jupiter())).toEqual([]);
    await expect(rpc('getProgramAccounts', [KAMINO_LEND_PROGRAM.klend, { encoding: 'base64' }])).rejects.toThrow('SOLANA_RPC_METHOD_DENIED');
    await expect(rpc('getProgramAccounts', [JUPITER_LEND_PROGRAM.vaults])).rejects.toThrow('SOLANA_RPC_METHOD_DENIED');
    await expect(rpc('getAccountInfo', [OWNER])).rejects.toThrow('SOLANA_RPC_METHOD_DENIED');
    await expect(rpc('requestAirdrop', [OWNER, 1])).rejects.toThrow('SOLANA_RPC_METHOD_DENIED');
    expect(methods).toEqual(['getProgramAccounts', 'getProgramAccounts']);
  });

  it('keeps a custom RPC HTTPS and credential-free', () => {
    expect(solanaRpcOverride(undefined, 'X_INVALID')).toBeUndefined();
    expect(solanaRpcOverride('https://rpc.invalid/key', 'X_INVALID')).toBe('https://rpc.invalid/key');
    expect(() => solanaRpcOverride('http://rpc.invalid', 'X_INVALID')).toThrow('X_INVALID');
    expect(() => solanaRpcOverride('https://a:b@rpc.invalid', 'X_INVALID')).toThrow('X_INVALID');
  });
});

describe('BUILD-FLOFI-RELIABILITY-FIX-001 owner-signed sends are not queued behind reads', () => {
  it('a sendTransaction waits only for the request in flight, never for reads queued ahead of it; requests stay one at a time', async () => {
    const order: string[] = [];
    let release!: () => void, inFlight = 0, most = 0;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body)) as { method: string };
      order.push(request.method); most = Math.max(most, ++inFlight);
      if (request.method === 'getSlot') await gate; // a slow read holds the transport
      inFlight--;
      return Response.json({ jsonrpc: '2.0', id: 1, result: request.method === 'sendTransaction' ? 'sig' : 1 });
    }));
    const rpc = createSolanaRpc('http://127.0.0.1:1/rpc', true);
    const reads = [rpc('getSlot', []), rpc('getBlockHeight', []), rpc('getMultipleAccounts', [[]])];
    const send = rpc('sendTransaction', ['AA==', { encoding: 'base64' }]);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(order).toEqual(['getSlot']);
    release();
    expect(await send).toBe('sig');
    await Promise.all(reads);
    expect(order).toEqual(['getSlot', 'sendTransaction', 'getBlockHeight', 'getMultipleAccounts']);
    expect(most).toBe(1);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-PRIVACY-009 P01: the staging Cloak RPC route. Every upstream is an in-process test double; no RPC or public network is contacted. */
import { describe, expect, it, vi } from 'vitest';
import { address, appendTransactionMessageInstruction, compileTransaction, createNoopSigner, createTransactionMessage, getBase64EncodedWireTransaction,
  pipe, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, type Instruction } from '@solana/kit';
import { CLOAK_PROGRAM, CLOAK_RPC_BUDGET_PER_MINUTE, cloakRpcParamsAllowed, cloakTransactionAllowed, handleCloakRpc, invokedPrograms, withinBudget, type CloakRpcDeps } from './cloak-rpc';

const PAYER = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', TREE = '66Nrg51LFWD1p932GUvK6iACkbUHQ7bGfXvbQCCznoNz';
const SIGNATURE = '5'.repeat(88);
function wire(...programs: string[]) {
  let message = pipe(createTransactionMessage({ version: 0 }), m => setTransactionMessageFeePayerSigner(createNoopSigner(address(PAYER)), m),
    m => setTransactionMessageLifetimeUsingBlockhash({ blockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k' as never, lastValidBlockHeight: 1n }, m));
  for (const program of programs) message = appendTransactionMessageInstruction({ programAddress: address(program), data: new Uint8Array([1]) } as Instruction, message) as unknown as typeof message;
  return getBase64EncodedWireTransaction(compileTransaction(message as never));
}
const rpc = (method: string, params: unknown[] = [], extra: Record<string, unknown> = {}) => new Request('https://staging.flofi.test/api/privacy/solana-rpc', {
  method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...extra },
  body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) });
function deps(overrides: Partial<CloakRpcDeps> = {}, reply: () => Response = () => new Response('{"jsonrpc":"2.0","id":7,"result":{"value":18446744073709551615}}')) {
  const upstream = vi.fn<(url: string | URL | Request, init?: RequestInit) => Promise<Response>>(async () => reply());
  return { upstream, deps: { scope: async () => 'S'.repeat(32), fetch: upstream as unknown as typeof fetch, env: {}, sleep: async () => undefined, ...overrides } };
}

describe('BUILD-PRIVACY-009 staging Cloak RPC route', () => {
  it('relays an allowed read to the server-side RPC, byte for byte, without the browser origin', async () => {
    const { upstream, deps: d } = deps({ env: { GRYLOO_SOLANA_RPC_URL: 'https://rpc.example/key' } });
    const response = await handleCloakRpc(rpc('getMultipleAccounts', [[TREE], { encoding: 'base64', minContextSlot: 1 }], { origin: 'https://staging.flofi.test' }), d);
    expect(response.status).toBe(200);
    // The exact lexeme survives: a JSON.parse round trip would lose a u64.
    expect(await response.text()).toContain('18446744073709551615');
    const [url, init] = upstream.mock.calls[0]!;
    expect(url).toBe('https://rpc.example/key');
    expect(new Headers(init!.headers).has('origin')).toBe(false);
    expect(JSON.parse(String(init!.body))).toEqual({ jsonrpc: '2.0', id: 7, method: 'getMultipleAccounts', params: [[TREE], { encoding: 'base64', minContextSlot: 1 }] });
  });

  it('defaults to the registry RPC, retries an upstream failure once for reads only and never multiplies a rate limit', async () => {
    let calls = 0;
    const { upstream, deps: d } = deps({}, () => ++calls < 2 ? new Response('down', { status: 503 }) : Response.json({ jsonrpc: '2.0', id: 7, result: 'x' }));
    const response = await handleCloakRpc(rpc('getGenesisHash'), d);
    expect(response.status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(upstream.mock.calls[0]![0]).toBe('https://api.mainnet-beta.solana.com');
    const limited = deps({}, () => new Response('busy', { status: 429 }));
    expect((await handleCloakRpc(rpc('getGenesisHash'), limited.deps)).status).toBe(429);
    expect(limited.upstream).toHaveBeenCalledTimes(1);
    const send = deps({}, () => new Response('busy', { status: 503 }));
    expect((await handleCloakRpc(rpc('sendTransaction', [wire(CLOAK_PROGRAM), { encoding: 'base64' }]), send.deps)).status).toBe(502);
    expect(send.upstream).toHaveBeenCalledTimes(1);
  });

  it('caps each account at a per-minute request budget', () => {
    const scope = 'B'.repeat(32), start = 1_000_000;
    for (let i = 0; i < CLOAK_RPC_BUDGET_PER_MINUTE; i++) expect(withinBudget(scope, start)).toBe(true);
    expect(withinBudget(scope, start + 1)).toBe(false);
    expect(withinBudget('C'.repeat(32), start + 1)).toBe(true);
    expect(withinBudget(scope, start + 60_000)).toBe(true);
  });

  it('never writes requests, parameters or responses to the console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined));
    try {
      const { deps: d } = deps();
      await handleCloakRpc(rpc('getBalance', [TREE]), d);
      await handleCloakRpc(rpc('getProgramAccounts', [CLOAK_PROGRAM]), d);
      await handleCloakRpc(rpc('sendTransaction', [wire(CLOAK_PROGRAM), { encoding: 'base64' }]), deps({}, () => { throw new Error('down'); }).deps);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally { for (const spy of spies) spy.mockRestore(); }
  });

  it('answers as an absent route off staging or when signed out, and refuses cross-origin or malformed calls', async () => {
    const off = deps({ scope: async () => null });
    expect((await handleCloakRpc(rpc('getGenesisHash'), off.deps)).status).toBe(404);
    expect(off.upstream).not.toHaveBeenCalled();
    const { upstream, deps: d } = deps();
    expect((await handleCloakRpc(rpc('getGenesisHash', [], { 'sec-fetch-site': 'cross-site' }), d)).status).toBe(403);
    expect((await handleCloakRpc(new Request('https://x/api', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }), d)).status).toBe(415);
    const batch = new Request('https://x/api', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'getSlot' }]) });
    expect((await handleCloakRpc(batch, d)).status).toBe(400);
    const huge = new Request('https://x/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(20_000) });
    expect((await handleCloakRpc(huge, d)).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('allows only the SDK method set with bounded shapes', async () => {
    const { upstream, deps: d } = deps();
    for (const [method, params] of [['getProgramAccounts', [CLOAK_PROGRAM]], ['requestAirdrop', [PAYER, 1]], ['getSignaturesForAddress', [PAYER]],
      ['getMultipleAccounts', [Array(101).fill(TREE)]], ['getMultipleAccounts', [[TREE], { filters: [] }]], ['getBalance', ['not-an-address']],
      ['getTokenAccountsByOwner', [PAYER, {}]], ['getSignatureStatuses', [Array(17).fill(SIGNATURE)]], ['getTransaction', ['abc']]] as const) {
      const response = await handleCloakRpc(rpc(method, [...params]), d);
      expect(response.status, method).toBe(403);
      expect(await response.json()).toMatchObject({ id: 7, error: { message: 'CLOAK_RPC_METHOD_DENIED' } });
    }
    expect(upstream).not.toHaveBeenCalled();
    expect(cloakRpcParamsAllowed('getTokenAccountsByOwner', [PAYER, { mint: TREE }, { encoding: 'jsonParsed', commitment: 'confirmed' }])).toBe(true);
    expect(cloakRpcParamsAllowed('getSignatureStatuses', [[SIGNATURE], { searchTransactionHistory: true }])).toBe(true);
    expect(cloakRpcParamsAllowed('getLatestBlockhash', [{ commitment: 'confirmed' }])).toBe(true);
    // Simulation follows the submission policy: not a general simulation relay.
    expect(cloakRpcParamsAllowed('simulateTransaction', [wire('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), { encoding: 'base64' }])).toBe(false);
    expect(cloakRpcParamsAllowed('simulateTransaction', [wire(CLOAK_PROGRAM), { encoding: 'base64' }])).toBe(true);
  });

  it('relays only owner-signed Cloak transactions, never while execution is paused', async () => {
    expect(invokedPrograms(wire(CLOAK_PROGRAM, 'ComputeBudget111111111111111111111111111111'))).toEqual([CLOAK_PROGRAM, 'ComputeBudget111111111111111111111111111111']);
    expect(cloakTransactionAllowed(wire('ComputeBudget111111111111111111111111111111', CLOAK_PROGRAM))).toBe(true);
    // The SDK's self-funded lookup table for a deposit.
    expect(cloakTransactionAllowed(wire('AddressLookupTab1e1111111111111111111111111', '11111111111111111111111111111111'))).toBe(true);
    for (const other of [wire('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), wire('11111111111111111111111111111111'), wire(), 'not base64!', 'A'.repeat(2_000)])
      expect(cloakTransactionAllowed(other)).toBe(false);
    const { upstream, deps: d } = deps();
    expect((await handleCloakRpc(rpc('sendTransaction', [wire('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), { encoding: 'base64' }]), d)).status).toBe(403);
    const paused = deps({ env: { FLOFI_EXECUTION_PAUSED: 'true' } });
    const response = await handleCloakRpc(rpc('sendTransaction', [wire(CLOAK_PROGRAM), { encoding: 'base64' }]), paused.deps);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { message: 'EXECUTION_PAUSED' } });
    expect(paused.upstream).not.toHaveBeenCalled();
    expect((await handleCloakRpc(rpc('sendTransaction', [wire(CLOAK_PROGRAM), { encoding: 'base64' }]), d)).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it('reports upstream refusals as codes without the upstream body', async () => {
    const { deps: d } = deps({}, () => new Response('{"jsonrpc":"2.0","error":{"code":403,"message":"Access forbidden"}}', { status: 403 }));
    const response = await handleCloakRpc(rpc('getSlot'), d);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: { message: 'CLOAK_RPC_UPSTREAM_403' } });
    const invalid = deps({ env: { GRYLOO_SOLANA_RPC_URL: 'http://plain.example' } });
    expect(await (await handleCloakRpc(rpc('getSlot'), invalid.deps)).json()).toMatchObject({ error: { message: 'CLOAK_RPC_CONFIGURATION_INVALID' } });
  });
});

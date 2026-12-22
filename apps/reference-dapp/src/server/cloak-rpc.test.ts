// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-PRIVACY-009 P01: the staging Cloak RPC route. Every upstream is an in-process test double; no RPC or public network is contacted. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountRole, generateKeyPairSigner, getAddressEncoder, getProgramDerivedAddress, signTransactionMessageWithSigners, address, appendTransactionMessageInstruction, compileTransaction, createNoopSigner, createTransactionMessage, getBase64EncodedWireTransaction,
  pipe, setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash, type Instruction } from '@solana/kit';
import { CLOAK_PROGRAM, CLOAK_RPC_BUDGET_PER_MINUTE, CLOAK_RPC_PASS_READS_PER_MINUTE, cloakRpcParamsAllowed, cloakTransactionAllowed, handleCloakRpc, invokedPrograms, presignCloakTransaction, withinBudget, withinPassBudget,
  type CloakRpcDeps } from './cloak-rpc';

const genesis = vi.hoisted(() => vi.fn(async () => '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'));
vi.mock('./solana-rpc.ts', async original => ({ ...await original<typeof import('./solana-rpc.ts')>(), createSolanaRpc: () => genesis }));

const PAYER = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', TREE = '66Nrg51LFWD1p932GUvK6iACkbUHQ7bGfXvbQCCznoNz';
const SIGNATURE = '5'.repeat(88);
function wire(...programs: string[]) {
  let message = pipe(createTransactionMessage({ version: 0 }), m => setTransactionMessageFeePayerSigner(createNoopSigner(address(PAYER)), m),
    m => setTransactionMessageLifetimeUsingBlockhash({ blockhash: 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k' as never, lastValidBlockHeight: 1n }, m));
  for (const program of programs) message = appendTransactionMessageInstruction({ programAddress: address(program), data: new Uint8Array([1]) } as Instruction, message) as unknown as typeof message;
  return getBase64EncodedWireTransaction(compileTransaction(message as never));
}
const ALT = 'AddressLookupTab1e1111111111111111111111111', SYSTEM = '11111111111111111111111111111111';
const ED25519 = 'Ed25519SigVerify111111111111111111111111111', BUDGET = 'ComputeBudget111111111111111111111111111111';
const options = { encoding: 'base64' };
// Offline fixture with an ephemeral unfunded signer and invalid lifetime, never submitted.
async function lookupFixture(mismatch = false, foreign = false, { addresses = 4, version = 'legacy' as 'legacy' | 0 } = {}) {
  const payer = await generateKeyPairSigner();
  const programAddress = address(ALT), slot = new Uint8Array(8);
  const [table, bump] = await getProgramDerivedAddress({ programAddress, seeds: [getAddressEncoder().encode(payer.address), slot] });
  const accounts = [{ address: table, role: AccountRole.WRITABLE }, { address: payer.address, role: AccountRole.READONLY_SIGNER },
    { address: payer.address, role: AccountRole.WRITABLE_SIGNER }, { address: address(SYSTEM), role: AccountRole.READONLY }];
  const create = new Uint8Array(13), extend = new Uint8Array(12 + 32 * addresses);
  create[12] = mismatch ? bump ^ 1 : bump;
  extend[0] = 2; extend[4] = addresses;
  [foreign ? TREE : SYSTEM, 'SysvarS1otHashes111111111111111111111111111', 'Sysvar1nstructions1111111111111111111111111', BUDGET]
    .forEach((key, index) => extend.set(getAddressEncoder().encode(address(key)), 12 + index * 32));
  const message = pipe(createTransactionMessage({ version }), m => setTransactionMessageFeePayerSigner(payer, m),
    m => setTransactionMessageLifetimeUsingBlockhash({ blockhash: SYSTEM as never, lastValidBlockHeight: 0n }, m),
    m => appendTransactionMessageInstruction({ programAddress, accounts, data: create }, m),
    m => appendTransactionMessageInstruction({ programAddress, accounts, data: extend }, m));
  return { payer: payer.address, wire: getBase64EncodedWireTransaction(await signTransactionMessageWithSigners(message)), unsigned: getBase64EncodedWireTransaction(compileTransaction(message as never)) };
}

let pass = '';
const rpc = (method: string, params: unknown[] = [], extra: Record<string, unknown> = {}) => new Request('https://staging.flofi.test/api/privacy/solana-rpc', {
  method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin',
    ...['flofiReadPass', 'sendTransaction', 'simulateTransaction'].includes(method) ? {} : { 'x-flofi-read-pass': pass }, ...extra },
  body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) });
function deps(overrides: Partial<CloakRpcDeps> = {}, reply: () => Response = () => new Response('{"jsonrpc":"2.0","id":7,"result":{"value":18446744073709551615}}')) {
  const upstream = vi.fn<(url: string | URL | Request, init?: RequestInit) => Promise<Response>>(async () => reply());
  return { upstream, deps: { scope: async () => 'S'.repeat(32), fetch: upstream as unknown as typeof fetch, sleep: async () => undefined, ...overrides,
    env: { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging', FLOFI_SESSION_SECRET: 'T'.repeat(32), ...overrides.env } } };
}

describe('Staging Cloak RPC route', () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_781_920_000_000);
    pass = (await (await handleCloakRpc(rpc('flofiReadPass'), deps().deps)).json()).result;
  });

  it('uses the same short-lived read pass for different accounts and refuses ambient credentials and pass escalation', async () => {
    const other = deps({ scope: async () => 'different-account' });
    const passRequest = await handleCloakRpc(rpc('flofiReadPass'), other.deps);
    expect((await passRequest.json()).result).toBe(pass);
    const scope = vi.fn(async () => null);
    const { upstream, deps: d } = deps({ scope });
    expect((await handleCloakRpc(rpc('getBalance', [TREE]), d)).status).toBe(200);
    expect(scope).not.toHaveBeenCalled();
    for (const extra of [{ cookie: 'session' }, { authorization: 'bearer' }, { 'x-flofi-read-pass': 'invalid' }]) {
      expect((await handleCloakRpc(rpc('getBalance', [TREE], extra), d)).status).toBe(404);
    }
    expect((await handleCloakRpc(rpc('getBalance', [TREE]), deps({ env: { VERCEL_GIT_COMMIT_REF: 'main' } }).deps)).status).toBe(404);
    for (const method of ['flofiReadPass', 'sendTransaction', 'simulateTransaction'])
      expect((await handleCloakRpc(rpc(method, [], { 'x-flofi-read-pass': pass }), d)).status).toBe(403);
    const real = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(real + 121_000);
    try { expect((await handleCloakRpc(rpc('getBalance', [TREE]), d)).status).toBe(404); }
    finally { clock.mockRestore(); }
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(new Headers(upstream.mock.calls[0]![1]!.headers).has('x-flofi-read-pass')).toBe(false);
  });

  it('serves a session-linked read only for the account that chose it, same-origin, and never a submission', async () => {
    const scope = 'S'.repeat(32);
    const { upstream, deps: d } = deps();
    const linked = (value: string, extra: Record<string, string> = {}) => rpc('getBalance', [TREE], { 'x-flofi-read-pass': undefined as never, 'x-flofi-linked-read': value, ...extra });
    const bare = (request: Request) => { const headers = new Headers(request.headers); headers.delete('x-flofi-read-pass'); return new Request(request, { headers }); };
    // Neither a pass nor the person's choice: a read with ambient credentials alone is refused.
    expect((await handleCloakRpc(bare(rpc('getBalance', [TREE])), d)).status).toBe(403);
    expect((await handleCloakRpc(bare(linked(scope)), d)).status).toBe(200);
    // Another account's session (another tab signed in since), a legacy flag value, or a request the browser did not mark same-origin.
    expect((await handleCloakRpc(bare(linked(scope)), deps({ scope: async () => 'T'.repeat(32) }).deps)).status).toBe(403);
    expect((await handleCloakRpc(bare(linked('1')), d)).status).toBe(403);
    const unmarked = new Headers(bare(linked(scope)).headers);
    unmarked.delete('sec-fetch-site');
    expect((await handleCloakRpc(new Request(bare(linked(scope)), { headers: unmarked }), d)).status).toBe(403);
    const lookup = await lookupFixture();
    expect((await handleCloakRpc(rpc('sendTransaction', [lookup.wire, options], { 'x-flofi-linked-read': scope }),
      { ...d, ownsWallet: async () => true })).status).toBe(403);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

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
    const lookup = await lookupFixture();
    const send = deps({ ownsWallet: async payer => payer === lookup.payer }, () => new Response('busy', { status: 503 }));
    expect((await handleCloakRpc(rpc('sendTransaction', [lookup.wire, options]), send.deps)).status).toBe(502);
    expect(send.upstream).toHaveBeenCalledTimes(1);
  });

  it('caps each account at a per-minute request budget', () => {
    const scope = 'B'.repeat(32), start = 1_000_000;
    for (let i = 0; i < CLOAK_RPC_BUDGET_PER_MINUTE; i++) expect(withinBudget(scope, start)).toBe(true);
    expect(withinBudget(scope, start + 1)).toBe(false);
    expect(withinBudget('C'.repeat(32), start + 1)).toBe(true);
    expect(withinBudget(scope, start + 60_000)).toBe(true);
  });

  it('does not let one throttled source use up the pass-read ceiling every other source shares', () => {
    const start = 9_000_000_000;
    for (let i = 0; i < CLOAK_RPC_BUDGET_PER_MINUTE; i++) expect(withinPassBudget('source-a', start)).toBe(true);
    // Far more refused reads than the shared ceiling holds: none of them counts against it.
    for (let i = 0; i < CLOAK_RPC_PASS_READS_PER_MINUTE + 10; i++) expect(withinPassBudget('source-a', start + 1)).toBe(false);
    expect(withinPassBudget('source-b', start + 2)).toBe(true);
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
    expect((await handleCloakRpc(rpc('flofiReadPass'), off.deps)).status).toBe(404);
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
    expect(cloakRpcParamsAllowed('simulateTransaction', [wire(CLOAK_PROGRAM), options])).toBe(false);
    expect(cloakRpcParamsAllowed('simulateTransaction', [wire(ED25519, BUDGET, CLOAK_PROGRAM), options])).toBe(true);
  });

  it('relays only owner-signed Cloak transactions, never while execution is paused', async () => {
    expect(invokedPrograms(wire(CLOAK_PROGRAM, 'ComputeBudget111111111111111111111111111111'))).toEqual([CLOAK_PROGRAM, 'ComputeBudget111111111111111111111111111111']);
    expect(cloakTransactionAllowed(wire(ED25519, BUDGET, BUDGET, CLOAK_PROGRAM))).toBe(true);
    expect(cloakTransactionAllowed(wire(ED25519, SYSTEM, BUDGET, CLOAK_PROGRAM))).toBe(false);
    const lookup = await lookupFixture();
    const { upstream, deps: d } = deps({ ownsWallet: async payer => payer === lookup.payer });
    const badSignature = Buffer.from(lookup.wire, 'base64');
    badSignature[4] = badSignature[4]! ^ 1;
    const invalid = await lookupFixture(true);
    const foreign = await lookupFixture(false, true);
    expect((await handleCloakRpc(rpc('sendTransaction', [foreign.wire, options]), { ...d, ownsWallet: async () => true })).status).toBe(403);
    for (const other of [wire('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), wire(SYSTEM), wire(ALT, SYSTEM), wire(), 'not base64!',
      'A'.repeat(2_000), wire(CLOAK_PROGRAM), wire(ED25519, BUDGET, CLOAK_PROGRAM), badSignature.toString('base64')])
      expect((await handleCloakRpc(rpc('sendTransaction', [other, options]), d)).status).toBe(403);
    expect((await handleCloakRpc(rpc('sendTransaction', [invalid.wire, options]), { ...d, ownsWallet: async () => true })).status).toBe(403);
    expect((await handleCloakRpc(rpc('sendTransaction', [lookup.wire, options]), { ...d, ownsWallet: async () => false })).status).toBe(403);
    expect((await handleCloakRpc(rpc('sendTransaction', [lookup.wire, { ...options, skipPreflight: true }]), d)).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
    genesis.mockResolvedValueOnce('wrong-cluster');
    expect((await handleCloakRpc(rpc('sendTransaction', [lookup.wire, options]), d)).status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
    const paused = deps({ env: { FLOFI_EXECUTION_PAUSED: 'true' } });
    const response = await handleCloakRpc(rpc('sendTransaction', [lookup.wire, options]), paused.deps);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { message: 'EXECUTION_PAUSED' } });
    expect(paused.upstream).not.toHaveBeenCalled();
    expect((await handleCloakRpc(rpc('sendTransaction', [lookup.wire, options]), d)).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): FloFi Wallet signs this table too, so what bounds its cost and its owner is pinned here before any wallet is asked.
  it('lets a wallet sign only its own unsigned lookup table of at most 20 addresses, and never in place of the deposit', async () => {
    const { payer, unsigned, wire: signed } = await lookupFixture();
    const review = { id: 'a'.repeat(32), wallet: payer as string, asset: 'USDC' as const, amount: '1000000', commitment: '1'.repeat(64), expiresAt: Date.now() + 60_000, setup: true as const };
    const allowed = (wire: string, patch: Partial<typeof review> = {}, lookup = true) => presignCloakTransaction(wire, { ...review, ...patch }, lookup);
    expect(await allowed(unsigned)).toBe(true);
    const full = await lookupFixture(false, false, { addresses: 20 });
    expect(await allowed(full.unsigned, { wallet: full.payer })).toBe(true);
    for (const other of [await lookupFixture(false, false, { addresses: 21 }), await lookupFixture(false, false, { version: 0 }), await lookupFixture(true), await lookupFixture(false, true)])
      expect(await allowed(other.unsigned, { wallet: other.payer })).toBe(false);
    expect(await allowed(signed)).toBe(false);
    expect(await allowed(unsigned, { wallet: TREE })).toBe(false);
    expect(await allowed(unsigned, { expiresAt: Date.now() })).toBe(false);
    expect(await allowed(unsigned, {}, false)).toBe(false);
    genesis.mockResolvedValueOnce('wrong-cluster');
    expect(await allowed(unsigned)).toBe(false);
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

it('separates the Railway reader from protected Preview sessions, simulation and signing', async () => {
  const { handleReadService } = await import('./cloak-rpc');
  const { cloakReadOrigin } = await import('../privacy/build-gate');
  const origin = 'https://staging.example.test', secret = 'ab'.repeat(32);
  const preview = deps({ env: { FLOFI_CLOAK_READ_SECRET: secret } });
  const reader = { FLOFI_DEPLOYMENT_ENVIRONMENT: 'staging', RAILWAY_PROJECT_ID: 'test', TENANT_ID: 'pv-staging-e919a753',
    FLOFI_PUBLIC_ORIGIN: origin, FLOFI_CLOAK_READ_SECRET: secret };
  const enabled = { ...preview.deps.env, VERCEL_GIT_COMMIT_SHA: '1'.repeat(40), FLOFI_CLOAK_READ_ORIGIN: 'https://reads.example.test' };
  expect(cloakReadOrigin(enabled)).toBe(enabled.FLOFI_CLOAK_READ_ORIGIN);
  expect(cloakReadOrigin({ ...enabled, VERCEL_ENV: 'production' })).toBe('');
  expect(() => cloakReadOrigin({ ...enabled, FLOFI_CLOAK_READ_ORIGIN: 'https://example.test/?key=test' })).toThrow();
  const ticket = (await (await handleCloakRpc(rpc('flofiReadPass'), preview.deps)).json()).result;
  expect(ticket).toMatch(/^[a-zA-Z0-9_-]{43}$/);
  const call = (method: string, extra = {}, env = reader) => handleReadService(rpc(method, [], {
    origin, 'sec-fetch-site': 'cross-site', 'x-flofi-read-pass': ticket, ...extra }), env, preview.deps.fetch);
  const response = await call('getSlot');
  expect(response.status).toBe(200);
  expect(response.headers.get('access-control-allow-origin')).toBe(origin);
  expect(response.headers.has('access-control-allow-credentials')).toBe(false);
  for (const extra of [{ cookie: 'session' }, { authorization: 'bearer' }, { origin: 'https://other.example' }, { 'x-flofi-read-pass': 'x' }])
    expect((await call('getSlot', extra)).ok).toBe(false);
  for (const method of ['flofiReadPass', 'simulateTransaction', 'sendTransaction', 'getProgramAccounts'])
    expect((await call(method)).ok).toBe(false);
  expect((await call('getSlot', {}, { ...reader, TENANT_ID: 'different' })).ok).toBe(false);
  expect(preview.upstream).toHaveBeenCalledTimes(1);
  expect(preview.upstream.mock.calls[0]![1]!.headers).toEqual({ 'content-type': 'application/json' });
});

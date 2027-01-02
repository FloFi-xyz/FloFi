// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { publicReadiness, readiness, readinessProbes } from './readiness.ts';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

const database = new URL('postgres://flofi@db.internal.example:5432/flofi');
database.password = 'DBPASSWORD';
const SECRETS = { OPENAI_API_KEY: 'MODELKEY'.repeat(4), API_AUTH_TOKEN: 'APIFIXTURE'.repeat(4),
  FLOFI_SESSION_SECRET: 'SESSION'.repeat(6), DATABASE_URL: database.href,
  GRYLOO_BASE_SEPOLIA_RPC_URL: 'https://base-sepolia.g.example.com/v2/RPCKEYBASE123', GRYLOO_ETHEREUM_SEPOLIA_RPC_URL: 'https://eth-sepolia.example.com/RPCKEYETH456',
  GRYLOO_SOLANA_DEVNET_RPC_URL: 'https://devnet.example.com/RPCKEYSOL789', JUPITER_API_KEY: 'JUPITERSECRETKEY', LIFI_API_KEY: 'LIFISECRETKEY' };
const leaked = (report: unknown) => Object.values(SECRETS).flatMap(secret => [secret, ...secret.match(/[A-Z]{6,}[A-Z0-9]*/g) ?? []])
  .filter(fragment => JSON.stringify(report).includes(fragment));
/** A JSON-RPC endpoint double answering by URL; it records which hosts were asked. */
function chains(answers: Record<string, unknown | ((method: string) => unknown)>) {
  const asked: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), host = new URL(url).host, method = (JSON.parse(String(init?.body)) as { method: string }).method;
    asked.push(host);
    const answer = answers[host];
    if (answer === undefined) throw new Error('connect ECONNREFUSED ' + url);
    const result = typeof answer === 'function' ? answer(method) : answer;
    if (result === 429) return new Response('slow down', { status: 429 });
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });
  }) as typeof fetch;
  return { fetcher, asked };
}

describe('BUILD-CLOUD-PARITY-001 readiness', () => {
  it('reports a hosted deployment without a runtime as not ready, and never echoes a secret, URL or credential', async () => {
    const env = { VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'claude/build-cloud-parity-001', VERCEL_GIT_COMMIT_SHA: 'a'.repeat(40), VERCEL_REGION: 'iad1',
      FLOFI_COPILOT: 'live', ...SECRETS, DATABASE_URL: '' };
    const { fetcher } = chains({});
    const report = await readiness({ env, networks: true, fetcher });
    expect(report).toMatchObject({ ok: false, runtime: { kind: 'unconfigured', status: 'NOT_CONFIGURED' }, session: { status: 'CONFIGURED' },
      deployment: { environment: 'preview', hosted: true, commit: 'a'.repeat(40), branch: 'claude/build-cloud-parity-001', region: 'iad1' },
      copilot: { mode: 'unavailable' }, localOnly: { 'across-mocked-demo': 'ACROSS_MOCKED_DEMO_LOCAL_ONLY', 'cow-mocked-loopback': 'COW_OFF' } });
    // Every flow fails closed on an unconfigured hosted runtime.
    expect(new Set(Object.values(report.flows))).toEqual(new Set(['off']));
    expect(Object.values(report.networks!).every(n => n.status === 'UNREACHABLE')).toBe(true);
    expect(leaked(report)).toEqual([]);
    expect(JSON.stringify(report)).not.toMatch(/https?:\/\/|postgres:|ECONNREFUSED/);
  });
  it('probes exactly the endpoints the flows use and classifies chain identity, throttling and bad configuration', async () => {
    const env = { GRYLOO_BASE_SEPOLIA_RPC_URL: SECRETS.GRYLOO_BASE_SEPOLIA_RPC_URL, GRYLOO_ETHEREUM_SEPOLIA_RPC_URL: 'http://plain.example', GRYLOO_SOLANA_DEVNET_RPC_URL: SECRETS.GRYLOO_SOLANA_DEVNET_RPC_URL };
    const { fetcher, asked } = chains({
      'base-sepolia.g.example.com': (m: string) => m === 'eth_chainId' ? '0x14a34' : '0x2dc6c0',
      'sepolia-rollup.arbitrum.io': '0x1',                                   // a provider answering for another chain
      'rpc.testnet.chain.robinhood.com': 429,
      'devnet.example.com': (m: string) => m === 'getGenesisHash' ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' : 4242,
    });
    const report = await readiness({ env, networks: true, fetcher, now: (() => { let t = 0; return () => (t += 7); })() });
    expect(report.networks).toMatchObject({
      'base-sepolia': { status: 'REACHABLE', chain: 'eip155:84532', endpoint: 'DEPLOYMENT_OVERRIDE', block: 3_000_000 },
      'base-sepolia-aave': { status: 'REACHABLE', endpoint: 'DEPLOYMENT_OVERRIDE' },          // one Base Sepolia setting for every flow
      'ethereum-sepolia': { status: 'CONFIGURATION_INVALID', endpoint: 'DEPLOYMENT_OVERRIDE' }, // plain HTTP is refused, never followed
      'arbitrum-sepolia': { status: 'WRONG_CHAIN', endpoint: 'PUBLIC_DEFAULT' },
      'solana-devnet': { status: 'REACHABLE', block: 4242 },
      base: { status: 'UNREACHABLE' }, solana: { status: 'UNREACHABLE' } });
    expect(['RATE_LIMITED', 'UNREACHABLE']).toContain(report.networks!['robinhood-testnet']!.status);
    expect(asked).not.toContain('plain.example');
    expect(leaked(report)).toEqual([]);
  });
  it('lists every supported network once with its expected chain', () => {
    expect(readinessProbes({}).map(p => `${p.name}=${p.chain}`)).toEqual(['base-sepolia=eip155:84532', 'base-sepolia-aave=eip155:84532', 'ethereum-sepolia=eip155:11155111',
      'arbitrum-sepolia=eip155:421614', 'robinhood-testnet=eip155:46630', 'solana-devnet=solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'base=eip155:8453',
      'ethereum=eip155:1', 'arbitrum=eip155:42161', 'solana=solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', ...whereAvalanche('avalanche=eip155:43114')]);
  });
  it('local development is reported as such, with no flow probing through a cloud runtime', async () => {
    const report = await readiness({ env: {}, fetcher: chains({}).fetcher });
    expect(report).toMatchObject({ ok: true, runtime: { kind: 'local', status: 'LOCAL_DEVELOPMENT' }, session: { status: 'LOCAL_PROCESS_KEY' }, flows: {}, localOnly: {} });
    expect(report.networks).toBeUndefined();
  });
  it('a remote API runtime is READY only when the API answers its readiness probe', async () => {
    const env = { API_BASE_URL: 'https://api.flofi.example', API_AUTH_TOKEN: SECRETS.API_AUTH_TOKEN, VERCEL: '1', VERCEL_ENV: 'production' };
    const up = (async (input: string | URL | Request) => new Response(JSON.stringify(String(input).endsWith('/readyz') ? { ok: true } : { ok: true, value: 'live' }))) as typeof fetch;
    expect((await readiness({ env, fetcher: up })).runtime).toEqual({ kind: 'remote', status: 'READY', tenant: null, schemaVersion: null });
    const down = (async () => { throw new Error('getaddrinfo ENOTFOUND api.flofi.example'); }) as typeof fetch;
    const report = await readiness({ env, fetcher: down });
    expect(report).toMatchObject({ ok: false, runtime: { kind: 'remote', status: 'CLOUD_API_UNAVAILABLE' } });
    expect(JSON.stringify(report)).not.toContain('api.flofi.example');
  });
  it('does not contact an invalid hosted API configuration even for readiness', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const env = { VERCEL: '1', VERCEL_ENV: 'preview', API_BASE_URL: 'http://127.0.0.1:8080', API_AUTH_TOKEN: SECRETS.API_AUTH_TOKEN };
    expect(await publicReadiness({ env, fetcher })).toMatchObject({ ok: false });
    for (const token of [undefined, 'short', SECRETS.API_AUTH_TOKEN + '\n']) {
      expect(await publicReadiness({ env: { ...env, API_BASE_URL: 'https://api.flofi.example', API_AUTH_TOKEN: token }, fetcher }))
        .toMatchObject({ ok: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('P0-F: readiness names this service\'s own multi-step workflow gates', () => {
  it('reports user-funded execution enabled without workflow runs as ineffective (the 2026-11 production configuration), and never echoes a value', async () => {
    const userFunded = { FLOFI_USER_FUNDED_EXECUTION: 'enabled', FLOFI_USER_FUNDED_CHAINS: 'eip155:8453', FLOFI_USER_FUNDED_RPC_8453: 'https://base.rpc.example/v2/secret-key' };
    const off = await readiness({ env: userFunded });
    expect(off.workflows).toMatchObject({ runs: 'DISABLED', userFunded: 'INEFFECTIVE_WORKFLOW_RUNS_DISABLED', editorRuns: 'EDITOR_RUNS_NOT_ENABLED',
      simulation: { slots: 4, waitMs: 5_000 } });
    expect(JSON.stringify(off)).not.toContain('secret-key');
    const on = await readiness({ env: { ...userFunded, FLOFI_WORKFLOW_RUNS: 'enabled' } });
    expect(on.workflows).toMatchObject({ runs: 'ENABLED', userFunded: 'ENABLED' });
    expect((await readiness({ env: {} })).workflows).toMatchObject({ runs: 'DISABLED', userFunded: 'USER_FUNDED_NOT_ENABLED' });
  });
});

describe('P0 universal execution: readiness says whether each mainnet endpoint offers eth_simulateV1', () => {
  /** Endpoint double by host: `simulate` is the eth_simulateV1 answer (a JSON-RPC body or an HTTP status). */
  function endpoints(hosts: Record<string, { chainId: string; simulate: object | number }>) {
    const simulated: string[] = [];
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const host = new URL(String(input)).host, request = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
      const endpoint = hosts[host];
      if (!endpoint) throw new Error('connect ECONNREFUSED ' + String(input));
      if (request.method === 'eth_simulateV1') {
        simulated.push(host);
        // Read-only: one empty call at the latest block, nothing signed or sent.
        expect(request.params[1]).toBe('latest');
        if (typeof endpoint.simulate === 'number') return new Response('busy', { status: endpoint.simulate });
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...endpoint.simulate }), { status: 200 });
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: request.method === 'eth_chainId' ? endpoint.chainId : '0x10' }), { status: 200 });
    }) as typeof fetch;
    return { fetcher, simulated };
  }
  it('reports SUPPORTED, UNSUPPORTED (method refused) and UNKNOWN (throttled, lagging) per user-funded chain, never a URL', async () => {
    const env = { FLOFI_USER_FUNDED_EXECUTION: 'enabled', FLOFI_USER_FUNDED_CHAINS: 'eip155:1,eip155:8453,eip155:42161,eip155:4663,solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      FLOFI_USER_FUNDED_RPC_1: 'https://eth.uf.example/KEYETHSECRET', FLOFI_USER_FUNDED_RPC_8453: 'https://base.uf.example',
      FLOFI_USER_FUNDED_RPC_42161: 'https://arb.uf.example/rpc', GRYLOO_ARBITRUM_RPC_URL: 'https://arb.flow.example/KEYARBSECRET' };
    const { fetcher, simulated } = endpoints({
      'eth.uf.example': { chainId: '0x1', simulate: { result: [{ calls: [{ status: '0x1' }] }] } },
      'base.uf.example': { chainId: '0x2105', simulate: { error: { code: -32601, message: 'the method eth_simulateV1 does not exist/is not available' } } },
      'arb.uf.example': { chainId: '0xa4b1', simulate: 429 },
      'arb.flow.example': { chainId: '0xa4b1', simulate: { error: { code: -32000, message: 'header not found' } } },
    });
    const report = await readiness({ env, networks: true, fetcher });
    expect(report.networks).toMatchObject({
      'user-funded-ethereum': { chain: 'eip155:1', status: 'REACHABLE', endpoint: 'DEPLOYMENT_OVERRIDE', simulateV1: 'SUPPORTED' },
      'user-funded-base': { chain: 'eip155:8453', status: 'REACHABLE', simulateV1: 'UNSUPPORTED' },
      'user-funded-arbitrum': { chain: 'eip155:42161', status: 'REACHABLE', simulateV1: 'UNKNOWN' },
      // An opted-in chain without a read endpoint is a configuration error, never probed elsewhere.
      'user-funded-robinhood': { chain: 'eip155:4663', status: 'CONFIGURATION_INVALID' },
      // A lagging node is not "unsupported".
      arbitrum: { status: 'REACHABLE', simulateV1: 'UNKNOWN' },
    });
    // Solana and testnets are never asked for eth_simulateV1; each EVM mainnet endpoint at most once.
    expect(Object.keys(report.networks!).filter(name => name.startsWith('user-funded-'))).toEqual(['user-funded-ethereum', 'user-funded-base', 'user-funded-arbitrum', 'user-funded-robinhood']);
    expect(simulated.sort()).toEqual(['arb.flow.example', 'arb.uf.example', 'base.uf.example', 'eth.uf.example']);
    expect(report.networks!['base-sepolia']!.simulateV1).toBeUndefined();
    expect(JSON.stringify(report)).not.toMatch(/https?:\/\/|KEYETHSECRET|KEYARBSECRET|uf\.example|flow\.example/);
  });
  it('reports no user-funded endpoint when user-funded execution is off', () => {
    expect(readinessProbes({ FLOFI_USER_FUNDED_RPC_1: 'https://eth.uf.example' }).some(p => p.name.startsWith('user-funded-'))).toBe(false);
  });
  it('probes User-Funded whole-batch simulation through the same chain-bound alternatives as execution reads', async () => {
    const env = { FLOFI_USER_FUNDED_EXECUTION: 'enabled', FLOFI_USER_FUNDED_CHAINS: 'eip155:8453',
      FLOFI_USER_FUNDED_RPC_8453: 'https://base.uf.example', GRYLOO_BASE_FALLBACK_RPC_URLS: 'https://archive.uf.example/KEYFALLBACKSECRET',
      GRYLOO_RPC_READ_PROFILE: 'dedicated' };
    const { fetcher, simulated } = endpoints({
      'base.uf.example': { chainId: '0x2105', simulate: { error: { code: -32601, message: 'method not found' } } },
      'archive.uf.example': { chainId: '0x2105', simulate: { result: [{ calls: [{ status: '0x1' }] }] } },
    });
    const report = await readiness({ env, networks: true, fetcher });
    expect(report.networks?.['user-funded-base']).toMatchObject({ status: 'REACHABLE', simulateV1: 'SUPPORTED' });
    expect(simulated).toEqual(['base.uf.example', 'archive.uf.example']);
    expect(JSON.stringify(report)).not.toContain('KEYFALLBACKSECRET');
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from 'vitest';
import { declaredStage, deploymentEnvironment, deploymentTenant, isHostedDeployment, publicOrigin } from './deployment.ts';
import { cloudFlow, cloudFlowMode, cloudPreview, cloudRuns, flowRuntimeKind, observeSimulations } from './flow-runtime.ts';
import { withBetaIdentity } from '../flight/beta-context.ts';
import { flowMode } from '../../backend/flows.ts';
import { authoringCatalogLoaders, CATALOG_NETWORKS } from './catalog-networks.ts';

const VERCEL_PREVIEW = { VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'claude/build-cloud-parity-001' };
afterEach(() => { vi.restoreAllMocks(); });

describe('BUILD-CLOUD-PARITY-001 deployment identity', () => {
  it('recognises hosted deployments and keeps local development and tests local', () => {
    expect(isHostedDeployment({})).toBe(false);
    expect(isHostedDeployment({ NODE_ENV: 'production' })).toBe(false); // `next start` in the browser suites
    for (const env of [{ VERCEL: '1' }, { RAILWAY_PROJECT_ID: 'p' }, { RAILWAY_ENVIRONMENT_ID: 'e' }, { FLOFI_DEPLOYMENT: 'hosted' }]) expect(isHostedDeployment(env)).toBe(true);
    expect(deploymentEnvironment(VERCEL_PREVIEW)).toBe('preview');
    expect(deploymentEnvironment({ VERCEL: '1', VERCEL_ENV: 'production' })).toBe('production');
    expect(deploymentEnvironment({ RAILWAY_PROJECT_ID: 'p' })).toBe('production');
    expect(deploymentEnvironment({})).toBe('local');
  });
  it('gives every Preview branch its own stable tenant and keeps TENANT_ID for production and local', () => {
    const a = deploymentTenant(VERCEL_PREVIEW);
    expect(a).toMatch(/^pv-claude-build-cloud-parity-001-[0-9a-f]{8}$/);
    expect(deploymentTenant({ ...VERCEL_PREVIEW, VERCEL_DEPLOYMENT_ID: 'dpl_other' })).toBe(a);      // a redeploy shares state
    expect(deploymentTenant({ ...VERCEL_PREVIEW, VERCEL_GIT_COMMIT_REF: 'codex/build-product-ux-001' })).not.toBe(a);
    expect(deploymentTenant({ ...VERCEL_PREVIEW, VERCEL_GIT_COMMIT_REF: 'Claude/Build-Cloud-Parity-001' })).not.toBe(a); // the hash keeps case-distinct refs apart
    // A Preview ignores TENANT_ID, so a variable shared with Production can never merge their state.
    expect(deploymentTenant({ ...VERCEL_PREVIEW, TENANT_ID: 'default' })).toBe(a);
    expect(deploymentTenant({ ...VERCEL_PREVIEW, VERCEL_GIT_COMMIT_REF: 'x'.repeat(250) })).toMatch(/^[a-z0-9][a-z0-9_-]{0,62}$/);
    expect(deploymentTenant({ ...VERCEL_PREVIEW, VERCEL_GIT_COMMIT_REF: '///' })).toMatch(/^pv-branch-[0-9a-f]{8}$/);
    expect(() => deploymentTenant({ VERCEL: '1', VERCEL_ENV: 'preview' })).toThrow('PREVIEW_BRANCH_UNKNOWN');
    expect(deploymentTenant({ VERCEL: '1', VERCEL_ENV: 'production' })).toBe('default');
    expect(deploymentTenant({ TENANT_ID: 'acme' })).toBe('acme');
    expect(() => deploymentTenant({ TENANT_ID: 'Bad Tenant' })).toThrow('TENANT_ID_INVALID');
  });

  // V2-QA-017: the Railway Staging API and worker serve the Vercel `staging` branch's origin and tenant, by an explicit declaration only.
  const STAGING_ORIGIN = 'https://flofi-git-staging-team.vercel.app', STAGING_TENANT = 'pv-staging-e919a753';
  const RAILWAY_PRODUCTION = { RAILWAY_PROJECT_ID: 'p', RAILWAY_ENVIRONMENT_ID: 'e', TENANT_ID: 'default' };
  const RAILWAY_STAGING = { RAILWAY_PROJECT_ID: 'p', RAILWAY_ENVIRONMENT_ID: 'e', FLOFI_DEPLOYMENT_ENVIRONMENT: 'staging', TENANT_ID: STAGING_TENANT };
  it('V2-QA-017: a declared Railway Staging accepts its own configured origin with its own tenant; production is unchanged', () => {
    expect(declaredStage(RAILWAY_STAGING)).toBe('staging');
    expect(deploymentTenant(RAILWAY_STAGING)).toBe(STAGING_TENANT);
    // The same tenant the Vercel Preview of the `staging` branch derives, so both sides of Staging share one isolated tenant.
    expect(deploymentTenant({ VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging' })).toBe(STAGING_TENANT);
    expect(publicOrigin({ ...RAILWAY_STAGING, FLOFI_PUBLIC_ORIGIN: STAGING_ORIGIN })).toBe(STAGING_ORIGIN);
    // Every other contract keeps the production classification (wallet/card origins, provider environments, Developer live).
    expect(deploymentEnvironment(RAILWAY_STAGING)).toBe('production');
    expect(isHostedDeployment(RAILWAY_STAGING)).toBe(true);
    // Railway production without the declaration: only the canonical origin, as before.
    expect(declaredStage(RAILWAY_PRODUCTION)).toBeNull();
    expect(publicOrigin({ ...RAILWAY_PRODUCTION, FLOFI_PUBLIC_ORIGIN: STAGING_ORIGIN })).toBeNull();
    expect(publicOrigin({ ...RAILWAY_PRODUCTION, FLOFI_PUBLIC_ORIGIN: 'https://flofi.xyz' })).toBe('https://flofi.xyz');
    expect(deploymentTenant(RAILWAY_PRODUCTION)).toBe('default');
    expect(publicOrigin({ ...RAILWAY_PRODUCTION, FLOFI_DEPLOYMENT_ENVIRONMENT: '', FLOFI_PUBLIC_ORIGIN: 'https://flofi.xyz' })).toBe('https://flofi.xyz');
  });
  it('V2-QA-017: a Staging declaration never weakens anything — invalid, ambiguous or production-shaped settings fail closed', () => {
    const origin = (env: Record<string, string | undefined>) => publicOrigin({ ...RAILWAY_STAGING, FLOFI_PUBLIC_ORIGIN: STAGING_ORIGIN, ...env });
    // Not the production domain or a subdomain of it, never plain http, never a non-canonical or credentialed origin.
    for (const FLOFI_PUBLIC_ORIGIN of ['https://flofi.xyz', 'https://FLOFI.XYZ', 'https://staging.flofi.xyz', 'https://wallet.flofi.xyz', `http://flofi-staging.example`,
      'https://flofi.xyz.', 'https://staging.flofi.xyz.', 'https://flofi.xyz.:443', `${STAGING_ORIGIN}.`,
      'http://127.0.0.1:3000', `${STAGING_ORIGIN}/`, `${STAGING_ORIGIN}/app`, 'https://u:p@flofi-staging.example', 'not a url', undefined])
      expect([FLOFI_PUBLIC_ORIGIN, origin({ FLOFI_PUBLIC_ORIGIN })]).toEqual([FLOFI_PUBLIC_ORIGIN, null]);
    expect(origin({ FLOFI_PUBLIC_ORIGIN: 'https://flofi.xyz.staging.example' })).toBe('https://flofi.xyz.staging.example');
    // Staging needs its own tenant: never the production tenant, never an implicit default.
    for (const TENANT_ID of [undefined, '', 'default']) {
      expect(() => deploymentTenant({ ...RAILWAY_STAGING, TENANT_ID })).toThrow('STAGING_TENANT_REQUIRED');
      expect(origin({ TENANT_ID })).toBeNull();
    }
    expect(() => deploymentTenant({ ...RAILWAY_STAGING, TENANT_ID: 'Bad Tenant' })).toThrow('TENANT_ID_INVALID');
    // Only `staging`, only on Railway, never beside Vercel metadata: anything else has no origin and no tenant at all.
    for (const env of [{ FLOFI_DEPLOYMENT_ENVIRONMENT: 'Staging' }, { FLOFI_DEPLOYMENT_ENVIRONMENT: 'production' }, { FLOFI_DEPLOYMENT_ENVIRONMENT: 'preview' },
      { RAILWAY_PROJECT_ID: undefined, RAILWAY_ENVIRONMENT_ID: undefined }, { RAILWAY_PROJECT_ID: undefined, RAILWAY_ENVIRONMENT_ID: undefined, FLOFI_DEPLOYMENT: 'hosted' },
      { VERCEL: '1' }, { VERCEL_ENV: 'production' }, { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging' }]) {
      expect([env, declaredStage({ ...RAILWAY_STAGING, ...env })]).toEqual([env, 'INVALID']);
      expect([env, origin(env)]).toEqual([env, null]);
      expect(() => deploymentTenant({ ...RAILWAY_STAGING, ...env })).toThrow('DEPLOYMENT_ENVIRONMENT_INVALID');
    }
    // A local (non-hosted) process may not declare itself Staging either.
    expect(publicOrigin({ FLOFI_DEPLOYMENT_ENVIRONMENT: 'staging', FLOFI_PUBLIC_ORIGIN: 'http://127.0.0.1:3000' })).toBeNull();
    // Vercel deployments are classified exactly as before.
    expect(publicOrigin({ VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging', FLOFI_PUBLIC_ORIGIN: STAGING_ORIGIN })).toBe(STAGING_ORIGIN);
    expect(publicOrigin({ VERCEL: '1', VERCEL_ENV: 'production', FLOFI_PUBLIC_ORIGIN: STAGING_ORIGIN })).toBeNull();
  });
});

describe('BUILD-CLOUD-PARITY-001 flow runtime selection', () => {
  it('bounds the whole Build preview even if a transport ignores abort, without changing the general MCP policy', async () => {
    vi.useFakeTimers();
    try {
      const transport = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
      const pending = cloudPreview('base-swap', [{}], { env: { API_BASE_URL: 'https://api.example' }, transport, timeoutMs: 30_000, maxAttempts: 1 });
      await vi.advanceTimersByTimeAsync(29_999); expect(transport).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1); expect(await pending).toEqual({ ok: false, code: 'CLOUD_PREVIEW_TIMEOUT' });
      expect(transport).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it('selects remote, embedded, local or unconfigured from the environment', () => {
    expect(flowRuntimeKind({})).toBe('local');
    expect(flowRuntimeKind({ GRYLOO_SUPPLY_JOURNAL: '/tmp/x' })).toBe('local');
    expect(flowRuntimeKind({ API_BASE_URL: 'https://api.example' })).toBe('remote');
    expect(flowRuntimeKind({ ...VERCEL_PREVIEW, API_BASE_URL: 'https://api.example', DATABASE_URL: 'postgres://db/x' })).toBe('remote');
    expect(flowRuntimeKind({ ...VERCEL_PREVIEW, DATABASE_URL: 'postgres://db/x' })).toBe('embedded');
    expect(flowRuntimeKind({ FLOFI_RUNTIME: 'embedded', DATABASE_URL: 'postgres://db/x' })).toBe('embedded');
    // Locally a DATABASE_URL alone (e.g. exported for the backend) does not change how the dev server runs.
    expect(flowRuntimeKind({ DATABASE_URL: 'postgres://db/x' })).toBe('local');
    expect(flowRuntimeKind(VERCEL_PREVIEW)).toBe('unconfigured');
    expect(flowRuntimeKind({ VERCEL: '1', GRYLOO_SUPPLY_JOURNAL: '/tmp/journal' })).toBe('unconfigured');
    expect(flowRuntimeKind({ FLOFI_RUNTIME: 'embedded' })).toBe('unconfigured');
  });
  it('a hosted deployment without a runtime fails closed and never reaches a local journal', async () => {
    const env = { ...VERCEL_PREVIEW, GRYLOO_SUPPLY_JOURNAL: '/tmp/journal', GRYLOO_SUPPLY_TESTNET: 'live' };
    expect(await cloudFlow('aave-supply', 'status', ['supply-' + '0'.repeat(32)], { env })).toEqual({ ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' });
    // BUILD-FLOFI-MAINNET-PRODUCT-001: a hosted deployment is the Mainnet-only product: a test-network simulation is refused before any runtime.
    expect(await cloudFlow('aave-supply', 'simulate', [{}, '0x' + '1'.repeat(40)], { env })).toEqual({ ok: false, code: 'TEST_NETWORK_NOT_AVAILABLE' });
    expect(await cloudFlow('base-aave', 'simulate', [{}, '0x' + '1'.repeat(40)], { env })).toEqual({ ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' });
    expect(await cloudFlowMode('aave-supply', env)).toBe('off');
    expect(await cloudRuns('crosschain-router-testnet', '0x' + '1'.repeat(40), env)).toEqual({ ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' });
  });
  it('local mode leaves the call to the in-process development service', async () => {
    expect(await cloudFlow('aave-supply', 'status', ['supply-' + '0'.repeat(32)], { env: {} })).toBeNull();
    expect(await cloudFlowMode('aave-supply', {})).toBeNull();
    expect(await cloudRuns('crosschain-router-testnet', '0x' + '1'.repeat(40), {})).toBeNull();
  });
  it('shares only overlapping mode and public reserve reads, observes the next change immediately', async () => {
    const env = { API_BASE_URL: 'https://api.example', API_AUTH_TOKEN: 't'.repeat(40) };
    let value = 'live';
    const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ok: true, value }));
    const mode = () => cloudFlowMode('base-swap', env);
    const reserves = () => cloudFlow('base-aave', 'reserves', ['eip155:8453'], { env });
    await Promise.all([...Array.from({ length: 10 }, mode), ...Array.from({ length: 10 }, reserves)]);
    expect(send).toHaveBeenCalledTimes(2);
    value = 'off';
    expect(await mode()).toBe('off');
    const owner = '0x' + '1'.repeat(40);
    await Promise.all([reserves(), ...[false, true].flatMap(fresh => Array.from({ length: 2 }, () =>
      cloudFlow('base-aave', 'reserves', fresh ? ['eip155:8453', owner, true] : ['eip155:8453', owner], { env })))]);
    expect(send).toHaveBeenCalledTimes(8);
    await Promise.all(['a', 'b'].map(sessionId => withBetaIdentity({ accountId: 'account', sessionId }, mode)));
    expect(send).toHaveBeenCalledTimes(10);
    const before = mode();
    env.API_AUTH_TOKEN = 'u'.repeat(40);
    await Promise.all([before, mode(), cloudFlowMode('arbitrum-swap', env)]);
    expect(send).toHaveBeenCalledTimes(13);
    await Promise.all(['a', 'b'].map(sessionId => withBetaIdentity({ accountId: 'account', sessionId }, reserves)));
    expect(send).toHaveBeenCalledTimes(15);
    await Promise.all(['a', 'b'].map(sessionId => cloudFlow('base-aave', 'reserves', ['eip155:8453'],
      { env, betaIdentity: { accountId: 'account', sessionId } })));
    expect(send).toHaveBeenCalledTimes(17);
  });
  it('never waits on an older mode or public snapshot during a slow provider call', async () => {
    const env = { API_BASE_URL: 'https://api.example', API_AUTH_TOKEN: 't'.repeat(40) };
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ok: true, value: 'live' }));
    const read = () => Promise.all([cloudFlowMode('base-swap', env), cloudFlow('base-aave', 'reserves', ['eip155:8453'], { env })]);
    const old = read();
    now.mockReturnValue(16_000);
    await Promise.all([old, read()]);
    expect(send).toHaveBeenCalledTimes(4);
  });
  it('remote mode forwards to the configured API with the server-only token and the verified principal', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ok: true, value: 'live' }), { status: 200 }));
    const principal = '0x' + 'a'.repeat(40);
    const env = { API_BASE_URL: 'https://api.example', API_AUTH_TOKEN: 't'.repeat(40) };
    expect(await cloudFlow('crosschain-router-testnet', 'info', [], { env, principal })).toEqual({ ok: true, value: 'live' });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://api.example/v1/flows/crosschain-router-testnet/info');
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${'t'.repeat(40)}`, 'x-flofi-wallet-principal': principal });
    expect(await cloudFlowMode('crosschain-router-testnet', env)).toBe('live');
  });
  it('BUILD-FLOFI-FLIGHT-001: the simulation observer sees only successful simulations (simulate, prepare) and never changes, fails or holds the result', async () => {
    const answer = { ok: true, value: { id: 'run-1', simulated: true } };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(answer), { status: 200 }));
    const env = { API_BASE_URL: 'https://api.example', API_AUTH_TOKEN: 't'.repeat(40) }, args = [{ workflowId: 'wf' }];
    const seen: unknown[][] = [];
    try {
      observeSimulations(async (...call) => { seen.push(call); });
      expect(await cloudFlow('jupiter-swap', 'simulate', args, { env })).toEqual(answer);
      expect(await cloudFlow('jupiter-swap', 'quote', args, { env })).toEqual(answer);
      expect(await cloudFlow('base-swap', 'prepare', args, { env })).toEqual(answer);
      expect(await cloudFlow('base-swap', 'review', args, { env })).toEqual(answer);
      expect(seen).toEqual([[{ flow: 'jupiter-swap', method: 'simulate', args, value: answer.value }, env],
        [{ flow: 'base-swap', method: 'prepare', args, value: answer.value }, env]]);
      observeSimulations(() => { throw new Error('sync'); });
      expect(await cloudFlow('jupiter-swap', 'simulate', args, { env })).toEqual(answer);
      observeSimulations(async () => { throw new Error('async'); });
      expect(await cloudFlow('jupiter-swap', 'simulate', args, { env })).toEqual(answer);
      // A hanging observer holds the simulation for at most two seconds.
      vi.useFakeTimers();
      observeSimulations(() => new Promise<void>(() => {}));
      const pending = cloudFlow('jupiter-swap', 'simulate', args, { env });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await pending).toEqual(answer);
      // A failed simulation is never observed.
      vi.useRealTimers();
      seen.length = 0;
      observeSimulations(async (...call) => { seen.push(call); });
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ok: false, code: 'QUOTE_EXPIRED' }), { status: 200 }));
      expect(await cloudFlow('jupiter-swap', 'simulate', args, { env })).toEqual({ ok: false, code: 'QUOTE_EXPIRED' });
      expect(seen).toEqual([]);
    } finally { vi.useRealTimers(); observeSimulations(null); }
  });
  it('an embedded runtime with an unusable configuration fails closed with a classified code', async () => {
    expect(await cloudFlow('aave-supply', 'mode', [], { env: { ...VERCEL_PREVIEW, DATABASE_URL: 'mysql://db/x' } })).toEqual({ ok: false, code: 'DATABASE_URL_REQUIRED' });
    expect(await cloudFlow('aave-supply', 'mode', [], { env: { VERCEL: '1', VERCEL_ENV: 'preview', DATABASE_URL: 'postgres://db/x' } }))
      .toEqual({ ok: false, code: 'PREVIEW_BRANCH_UNKNOWN' });
    expect(await cloudFlow('aave-supply', 'mode', [], { env: { ...VERCEL_PREVIEW, DATABASE_URL: 'postgres://db/x', DATABASE_POOL_MAX: '500' } }))
      .toEqual({ ok: false, code: 'DATABASE_POOL_MAX_INVALID' });
    expect(await cloudFlow('aave-supply', 'mode', [], { env: { ...VERCEL_PREVIEW, DATABASE_URL: 'postgres://db/x', EVIDENCE_DIRECTORY: '/tmp/evidence' } }))
      .toEqual({ ok: false, code: 'EVIDENCE_STORE_FILESYSTEM_FORBIDDEN' });
  });
  it('a hosted deployment never points a flow at a loopback MOCKED harness', () => {
    const harness = { GRYLOO_SUPPLY_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_ROUTER_TESTNET_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_SOLANA_DEVNET_HARNESS: 'MOCKED_LOOPBACK_ONLY' };
    expect(flowMode('aave-supply', harness)).toBe('harness');
    for (const hosted of [{ VERCEL: '1' }, { RAILWAY_PROJECT_ID: 'p' }]) {
      expect(flowMode('aave-supply', { ...harness, ...hosted })).toBe('off');
      expect(flowMode('aave-supply', { ...harness, ...hosted, GRYLOO_SUPPLY_TESTNET: 'live' })).toBe('off');
      expect(flowMode('crosschain-router-testnet', { ...harness, ...hosted })).toBe('off');
      expect(flowMode('orca-liquidity', { ...harness, ...hosted })).toBe('off');
    }
    expect(flowMode('aave-supply', { VERCEL: '1', GRYLOO_SUPPLY_TESTNET: 'live' })).toBe('live');
  });
});

describe('BUILD-FLOFI-PRODUCT-RELIABILITY-003 P03: the authoring catalogs never read a loopback harness on a hosted deployment', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it.each([['base', 'GRYLOO_BASE_MAINNET', 'BASE_MAINNET_NOT_ENABLED'], ['robinhood', 'GRYLOO_ROBINHOOD_MAINNET', 'ROBINHOOD_MAINNET_NOT_ENABLED']] as const)('%s', async (id, gate, refused) => {
    const read = vi.fn(async () => new Response('down', { status: 503 })), harness = { [`${gate}_HARNESS`]: 'MOCKED_LOOPBACK_ONLY' }, { authoringCatalog } = CATALOG_NETWORKS[id];
    vi.stubGlobal('fetch', read);
    for (const host of [{ VERCEL: '1' }, { RAILWAY_PROJECT_ID: 'p' }, { FLOFI_DEPLOYMENT: 'hosted' }]) {
      await expect(authoringCatalog(null, { ...harness, ...host })).rejects.toThrow(refused);
      // Not even when the live gate is open beside it, nor when the caller already read the mode.
      await expect(authoringCatalog(null, { ...harness, ...host, [gate]: 'live' })).rejects.toThrow(refused); await expect(authoringCatalog('harness', host)).rejects.toThrow(refused);
      await expect(authoringCatalogLoaders({ ...harness, ...host })[id]()).rejects.toThrow(refused);
    }
    expect(read).not.toHaveBeenCalled();
    // A test server that is not hosted still reads its own loopback harness, and a hosted deployment its official catalog.
    await expect(authoringCatalog(null, harness)).rejects.toThrow('UNAVAILABLE'); expect(read).toHaveBeenCalledTimes(1); expect(String((read.mock.calls as unknown[][])[0]![0])).toMatch(/^http:\/\/127\.0\.0\.1:/);
    await expect(authoringCatalog(null, { VERCEL: '1', [gate]: 'live' })).rejects.toThrow('UNAVAILABLE'); expect(read).toHaveBeenCalledTimes(2); expect(String((read.mock.calls as unknown[][])[1]![0])).toMatch(/^https:/);
  });
});

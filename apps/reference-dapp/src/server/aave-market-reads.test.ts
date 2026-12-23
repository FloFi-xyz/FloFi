// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A): the shared Aave reserve read answers with the action's closed codes and loads where no Next.js request exists. */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aaveMarketReserves } from './aave-market-reads';

const APP = fileURLToPath(new URL('../..', import.meta.url));
const OWNER = '0x' + '1'.repeat(40), BASE = 'eip155:8453';
/** Every module reached through runtime imports, static and dynamic (type-only ones are erased), and every package on the way. */
function runtimeClosure(entry: string, stops: readonly string[] = []) {
  const files = new Set<string>(), packages = new Set<string>(), queue = [join(APP, entry)];
  while (queue.length) {
    const file = queue.pop()!, name = relative(APP, file);
    if (files.has(name)) continue;
    files.add(name);
    if (stops.includes(name)) continue;
    const text = readFileSync(file, 'utf8');
    for (const match of [...text.matchAll(/^(import|export)\s+(type\s)?[^;]*?from\s+'([^']+)';/gms), ...text.matchAll(/()()\bimport\(\s*'([^']+)'\s*\)/g)]) {
      if (match[2]) continue;
      const specifier = match[3]!;
      if (!specifier.startsWith('.')) { packages.add(specifier); continue; }
      const base = resolve(dirname(file), specifier), target = [base, `${base}.ts`, `${base}.tsx`].find(path => /\.tsx?$/.test(path) && existsSync(path));
      if (target) queue.push(target);
    }
  }
  return { files: [...files], packages: [...packages] };
}
const run = (code: string) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code],
  { cwd: APP, timeout: 60_000, env: { PATH: process.env.PATH ?? '', NODE_ENV: 'production' } }).then(({ stdout }) => stdout.trim());

afterEach(() => { vi.unstubAllGlobals(); });

describe('Aave market reserves, shared by every surface and the worker', () => {
  it.each(['src/server/aave-market-reads.ts', 'src/server/defi-positions.ts', 'src/server/portfolio-service.ts'])('%s reaches no server action and no Next.js request', entry => {
    const { files, packages } = runtimeClosure(entry);
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter(file => file.startsWith('src/app/') || file.endsWith('.tsx'))).toEqual([]);
    expect(packages.filter(name => /^(?:next|react)(?:\/|$)/.test(name))).toEqual([]);
  });

  it('keeps execution, wallet sessions and the database out of the read itself (its cloud path is the flow client)', () => {
    const { files, packages } = runtimeClosure('src/server/aave-market-reads.ts', ['src/server/flow-runtime.ts']);
    expect(files.filter(file => /supply-service|session-principal|wallet-session|handoff|approval|native-signing/.test(file))).toEqual([]);
    expect(packages.filter(name => /reference-executor|reference-reconciler|cloud-runtime/.test(name))).toEqual([]);
  });

  it('loads on plain Node as the worker does, with the position scan', async () => {
    expect(await run(`
      const { installSourceResolution } = await import('./backend/source-resolution.ts');
      installSourceResolution();
      const { aaveMarketReserves } = await import('./src/server/aave-market-reads.ts');
      const { readWalletPositions } = await import('./src/server/defi-positions.ts');
      console.log(typeof aaveMarketReserves, typeof readWalletPositions, JSON.stringify(await aaveMarketReserves('eip155:8453', null, { env: {} })));`))
      .toBe('function function {"ok":false,"code":"BASE_MAINNET_NOT_ENABLED"}');
  }, 60_000);

  it('answers a closed code for a chain without a market, a malformed owner, a network that is off and a deployment without a runtime', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    for (const [chain, owner] of [['eip155:4663', undefined], ['eip155:1337', undefined], ['solana:mainnet', null], [BASE, 'nope'], [BASE, '']] as const)
      expect(await aaveMarketReserves(chain, owner, { env: {} })).toEqual({ ok: false, code: 'SUPPLY_NETWORK_UNAVAILABLE' });
    expect(await aaveMarketReserves(BASE, OWNER, { env: {} })).toEqual({ ok: false, code: 'BASE_MAINNET_NOT_ENABLED' });
    // Production never falls back to an in-process read: `live` is local development only, and a hosted server asks its runtime.
    expect(await aaveMarketReserves(BASE, OWNER, { env: { GRYLOO_BASE_MAINNET: 'live', NODE_ENV: 'production' } })).toEqual({ ok: false, code: 'BASE_MAINNET_NOT_ENABLED' });
    expect(await aaveMarketReserves(BASE, OWNER, { env: { FLOFI_DEPLOYMENT: 'hosted' } })).toEqual({ ok: false, code: 'CLOUD_RUNTIME_NOT_CONFIGURED' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads the local market through its own chain-bound client, with no journal, and never invents a market it could not read', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      asked.push((JSON.parse(init.body) as { method: string }).method);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }));
    });
    // The endpoint answers for another chain: refused, not followed.
    expect(await aaveMarketReserves(BASE, null, { env: { GRYLOO_BASE_MAINNET: 'live', NODE_ENV: 'development' } })).toEqual({ ok: false, code: 'SUPPLY_WRONG_CHAIN' });
    expect(asked).toEqual(['eth_chainId']);
    vi.stubGlobal('fetch', async () => { throw new Error('getaddrinfo secret.host'); });
    expect(await aaveMarketReserves(BASE, null, { env: { GRYLOO_BASE_MAINNET: 'live', NODE_ENV: 'development' } })).toEqual({ ok: false, code: 'SUPPLY_SERVICE_UNAVAILABLE' });
  });
});

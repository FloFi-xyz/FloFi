// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: what the preparation of a workflow can reach, and that it loads where an owner asks for it: the API runs on plain Node, with the app's own files stripped of
 * their types. Nothing here opens a connection.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const APP = fileURLToPath(new URL('../..', import.meta.url)), ENTRY = 'src/server/guardian-prepare.ts';
const OWN = ['server/guardian-prepare.ts', 'server/guardian-prepare-build.ts', 'server/guardian-prepare-pools.ts', 'server/guardian-prepare-reads.ts', 'server/guardian-prepare-runs.ts', 'server/position-exit-receipt.ts', 'domain/guardian-workflow.ts', 'domain/guardian-prepare-text.ts',
  'domain/lending-restore.ts', 'domain/liquidity-rebalance.ts', 'domain/liquidity-position-choice.ts'];
const source = (file: string) => readFileSync(join(APP, file), 'utf8');
/** Without comments, which speak of what the code does not do. */
const code = (file: string) => source(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
/** Every module reached through runtime imports, static and dynamic. */
function closure(entry: string): readonly string[] {
  const files = new Set<string>(), queue = [join(APP, entry)];
  while (queue.length) {
    const file = queue.pop()!, name = relative(APP, file);
    if (files.has(name)) continue;
    files.add(name);
    for (const match of source(name).matchAll(/^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"](\.[^'"]+)['"]|\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/gm)) {
      if (match[1]) continue;
      const base = resolve(dirname(file), match[2] ?? match[3]!), found = [base, `${base}.ts`, `${base}.tsx`].find(path => /\.tsx?$/.test(path) && existsSync(path));
      if (found) queue.push(found);
    }
  }
  return [...files];
}
const run = (script: string) => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { cwd: APP, timeout: 60_000, env: { PATH: process.env.PATH ?? '', NODE_ENV: 'production' } }).then(({ stdout }) => stdout.trim());

describe('the preparation of a workflow', () => {
  it('reaches no page, no browser state and no key', () => {
    const files = closure(ENTRY);
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter(file => /^src\/(?:app|state|components|appv2|test-utils)\//.test(file) || file.endsWith('.tsx') || /owner-submission/.test(file))).toEqual([]);
    for (const file of OWN) expect(code(`src/${file}`), file).not.toMatch(/privateKey|mnemonic|signTransaction|signTypedData|createWalletClient|sendTransaction|eth_send|console\.|process\.env/);
  });
  it('computes with whole numbers alone, and never says that one choice is better than another', () => {
    for (const file of OWN) {
      const text = code(`src/${file}`);
      expect(text, file).not.toMatch(/parseFloat|toFixed|toPrecision|\bMath\.|\bNumber\((?!BigInt)|\b[0-9]+\.[0-9]+\b(?!['"`])/);
      expect(text.match(/['"`][^'"`\n]*\b(?:optimal|safest|safe|profitable|recommended|guaranteed)\b[^'"`\n]*['"`]/gi), file).toBeNull();
    }
  });
  it('loads on plain Node, and where nothing is switched on it prepares nothing and asks nobody', async () => {
    const answers = JSON.parse(await run(`
      const { installSourceResolution } = await import('./backend/source-resolution.ts');
      installSourceResolution();
      globalThis.fetch = async () => { throw new Error('NETWORK_USED'); };
      const { prepareGuardianWorkflow } = await import('./src/server/guardian-prepare.ts');
      const evm = { namespace: 'eip155', address: '0x' + '1'.repeat(40) }, solana = { namespace: 'solana', address: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D' }, now = new Date();
      const ask = (owner, recipe, target) => prepareGuardianWorkflow({ owner, recipe, target: { protocol: null, positionId: null, asset: null, ...target }, now, env: {} });
      const chain = 'eip155:8453', sol = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', usdc = 'base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
      console.log(JSON.stringify(await Promise.all([
        ask(evm, { kind: 'REPAY', target: { metric: 'LTV', value: '40' } }, { network: 'base', protocol: 'Aave V3', positionId: chain + ':Aave V3' }),
        ask(evm, { kind: 'EXIT' }, { network: 'base', protocol: 'Uniswap V3', positionId: chain + ':Uniswap V3:1' }),
        ask(solana, { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps: 50 }, { network: 'solana', protocol: 'Orca Whirlpools', positionId: sol + ':Orca Whirlpools:x' }),
        ask(solana, { kind: 'MIGRATE' }, { network: 'solana', protocol: 'Kamino Lend', positionId: sol + ':kamino-lend:KAMINO_OBLIGATION:x' }),
        ask(evm, { kind: 'SUPPLY', keep: '0' }, { network: 'base', asset: usdc }),
        ask(evm, { kind: 'CONVERT', to: { base: 'base:0x4200000000000000000000000000000000000006' }, slippageBps: 50 }, { network: 'base', asset: usdc })])));`)) as { ok: boolean; code: string }[];
    expect(answers.map(answer => [answer.ok, answer.code])).toEqual([[false, 'GUARDIAN_PREPARE_STEP_NOT_ENABLED'], [false, 'GUARDIAN_PREPARE_STEP_NOT_ENABLED'], [false, 'GUARDIAN_PREPARE_STEP_NOT_ENABLED'], [false, 'GUARDIAN_PREPARE_STEP_NOT_ENABLED'],
      [false, 'GUARDIAN_PREPARE_NO_MARKET'], [false, 'GUARDIAN_PREPARE_BALANCE_UNREADABLE']]);
  }, 60_000);
});

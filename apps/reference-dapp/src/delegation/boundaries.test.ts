// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-002: the authority boundary of delegated execution, checked on the sources.
 *
 *   1. Only the executor signs: the session-signer SIGNING half is reached from `executor-runtime.ts` → `executor.ts` → `drivers.ts` and nowhere
 *      else; owner operations (service, operations, API routes, BFF, server actions) never import the executor, the drivers or the executor
 *      runtime, and never call a signing method.
 *   2. The automation scheduler, evaluator and their worker entry never reach any delegation module that can sign.
 *   3. The network is reached only through `chains.ts`, whose read/owner purposes cannot broadcast a session-signed EVM transaction.
 *   4. The MOCKED chain doubles are never instantiated by product code; product code only names their fixed identities.
 *   5. No view carries a session-key reference; the signer providers here are not production custody (hosted deployments refuse them).
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { allowedMethods } from './chains.ts';
import { executionAvailability, readDelegationConfig } from './config.ts';

const here = dirname(fileURLToPath(import.meta.url)), src = resolve(here, '..'), app = resolve(src, '..');
const rel = (file: string) => relative(app, file).replace(/\\/g, '/');
const importsOf = (file: string) => {
  const text = readFileSync(file, 'utf8');
  return [...[...text.matchAll(/^(?:import|export)\b[^;]*?\sfrom\s+'([^']+)';/gms)].filter(m => !/^(?:import|export)\s+type\b/.test(m[0])),
    ...text.matchAll(/^import\s+'([^']+)';/gm), ...text.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)].map(m => m[1]!);
};
function resolveFile(file: string, specifier: string): string | null {
  const base = resolve(dirname(file), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) if (existsSync(candidate)) { try { readFileSync(candidate); return candidate; } catch { /* dir */ } }
  return null;
}
function closure(entry: string) {
  const files = new Set<string>(), queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const specifier of importsOf(file)) {
      if (!specifier.startsWith('.')) continue;
      const next = resolveFile(file, specifier);
      if (next && /\.(?:ts|tsx)$/.test(next)) queue.push(next);
    }
  }
  return [...files].map(rel);
}
const code = (file: string) => readFileSync(join(app, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const SOURCES = readdirSync(here).filter(f => /\.ts$/.test(f) && !/\.test\.ts$|\.test-harness\.ts$/.test(f)).map(f => rel(join(here, f)));
const SIGNS = /\.signEvmDigest\(|\.signSolanaMessage\(|signerUser\(/;
const EXECUTOR = /^src\/delegation\/(?:executor|drivers|executor-runtime|worker|http)\.ts$/;

describe('BUILD-AUTOMATION-002 delegated-authority boundary', () => {
  it('only the executor can sign; owner operations, API routes, the BFF and server actions never reach it', () => {
    const signing = SOURCES.filter(f => SIGNS.test(code(f)));
    expect(signing.sort()).toEqual(['src/delegation/drivers.ts', 'src/delegation/executor-runtime.ts']);
    const owner = ['src/delegation/service.ts', 'src/delegation/operations.ts', 'src/delegation/api.ts', 'src/server/delegation-operation.ts', 'src/app/delegation-action.ts',
      'backend/delegation-api.ts'];
    const reached = new Set(owner.flatMap(e => closure(join(app, e))));
    expect([...reached].filter(f => EXECUTOR.test(f))).toEqual([]);
    for (const file of reached) expect(code(file), file).not.toMatch(SIGNS);
    expect([...reached].filter(f => /^src\/(?:state|components)\/|owner-submission|harness\/(?:evm|solana)-double/.test(f))).toEqual([]);
  });

  it('keeps the automation scheduler, evaluator and their worker entry free of every delegation signing path', () => {
    const entries = ['src/app/api/automations/dispatch/route.ts', 'src/automations/dispatch.ts', 'src/automations/runtime.ts', 'src/automations/evaluator.ts',
      'src/automations/worker.ts', 'backend/automation-worker.ts', 'src/automations/api.ts', 'src/automations/operations.ts'];
    const reached = new Set(entries.flatMap(e => closure(join(app, e))));
    expect([...reached].filter(f => EXECUTOR.test(f) || /^src\/delegation\/(?:adapters|service|runtime)\.ts$/.test(f))).toEqual([]);
    for (const file of reached) expect(code(file), file).not.toMatch(SIGNS);
  });

  it('reaches chains only through the guarded transports; no purpose can broadcast a session-signed transaction (S1: FloFi never funds gas)', () => {
    for (const file of SOURCES.filter(f => !f.endsWith('chains.ts'))) expect(code(file), file).not.toMatch(/\bfetch\(/);
    expect(allowedMethods('eip155:84532', 'read').has('eth_sendRawTransaction')).toBe(false);
    expect(allowedMethods('eip155:84532', 'owner').has('eth_sendRawTransaction')).toBe(false);
    // BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 (intentional safety change): the executor transport lost its send methods. A session-signed
    // transaction is paid by a FloFi-controlled address, so it can never leave the process.
    for (const chain of ['eip155:1', 'eip155:8453', 'eip155:42161', 'eip155:4663', 'eip155:84532', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp']) {
      expect(allowedMethods(chain, 'executor').has('eth_sendRawTransaction')).toBe(false);
      expect(allowedMethods(chain, 'executor').has('sendTransaction')).toBe(false);
    }
    expect(allowedMethods('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'read').has('sendTransaction')).toBe(false);
    // Solana `owner` broadcasts transactions the OWNER signed (enrollment, revocation) — the owner is their fee payer.
    expect(allowedMethods('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'owner').has('sendTransaction')).toBe(true);
    for (const purpose of ['read', 'owner', 'executor'] as const) for (const forbidden of ['eth_sendTransaction', 'eth_sign', 'personal_sign', 'eth_signTypedData_v4', 'debug_traceCall'])
      expect(allowedMethods('eip155:84532', purpose).has(forbidden)).toBe(false);
    expect(code('src/delegation/service.ts')).not.toMatch(/'executor'/);
    expect(code('src/delegation/operations.ts')).not.toMatch(/'executor'/);
  });

  it('ADR-0012: only the executor can ask Privy to sign with an automation wallet, and FloFi\'s key is read nowhere else', () => {
    const maker = SOURCES.filter(f => /\bprivyWalletSigner\(/.test(code(f))), user = SOURCES.filter(f => /\.signAutomationTransaction\(/.test(code(f)));
    expect(maker.sort()).toEqual(['src/delegation/executor-runtime.ts', 'src/delegation/privy-wallet-signer.ts']); expect(user).toEqual(['src/delegation/automation-wallet-driver.ts']);
    expect(SOURCES.filter(f => /\.signAutomationMessage\(/.test(code(f)))).toEqual(['src/delegation/automation-wallet-solana-driver.ts']);
    const all = (dir: string): string[] => readdirSync(join(app, dir), { withFileTypes: true }).flatMap(e => e.isDirectory() ? all(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) && !/\.test\.|test-harness/.test(e.name) ? [`${dir}/${e.name}`] : []);
    expect([...all('src'), ...all('backend')].filter(f => code(f).includes('FLOFI_AUTOMATION_WALLET_KEY')).sort()).toEqual(['src/delegation/config.ts', 'src/delegation/executor-runtime.ts']);
    // The half of Privy that owner operations use reads and creates a policy. It has no way to sign, to add a signer or to change a policy.
    expect(code('src/delegation/privy-wallet-admin.ts')).not.toMatch(/signTransaction|signTypedData|signMessage|\.rpc\(|authorization_private_keys|exportPrivateKey|policies\(\)\.(?:update|delete)|wallets\(\)\.update/);
    expect(code('src/delegation/privy-wallet-signer.ts')).not.toMatch(/sendTransaction|signTypedData|signMessage|personal_sign|secp256k1_sign|exportPrivateKey|policies\(|\.update\(/);
    for (const entry of ['src/delegation/service.ts', 'src/delegation/operations.ts', 'src/server/delegation-operation.ts', 'src/app/delegation-action.ts', 'src/automations/worker.ts', 'src/mcp/tools.ts'])
      expect(closure(join(app, entry)), entry).not.toContain('src/delegation/privy-wallet-signer.ts');
    // Broadcasting: what the automation wallet itself pays for, and what its owner signed to take their funds back. Nothing here can ask a node to sign.
    for (const purpose of ['automation-wallet', 'automation-wallet-return'] as const) {
      expect(allowedMethods('eip155:8453', purpose).has('eth_sendRawTransaction')).toBe(true); expect(allowedMethods('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', purpose).has('sendTransaction')).toBe(true);
      for (const forbidden of ['requestAirdrop', 'signTransaction', 'sendBundle']) expect(allowedMethods('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', purpose).has(forbidden)).toBe(false);
      for (const forbidden of ['eth_sendTransaction', 'eth_sign', 'personal_sign', 'eth_signTransaction', 'eth_signTypedData_v4']) expect(allowedMethods('eip155:8453', purpose).has(forbidden)).toBe(false);
    }
    expect(code('src/delegation/service.ts') + code('src/delegation/automation-wallet-service.ts') + code('src/delegation/operations.ts')).not.toMatch(/'automation-wallet'(?!-)\)/);
  });

  it('never instantiates the MOCKED chain doubles in product code, and never exposes a session-key reference in a view', () => {
    for (const file of SOURCES) expect(code(file), file).not.toMatch(/createEvmDouble|createSolanaDouble/);
    for (const file of [...SOURCES, 'src/delegation/harness/constants.ts']) expect(code(file), file).not.toMatch(/import[^;]*harness\/(?:evm|solana)-double/);
    expect(code('src/delegation/views.ts')).not.toMatch(/sessionKeyRef|privateKey|secret/i);
    expect(code('src/delegation/service.ts').match(/sessionKeyRef/g)?.length ?? 0).toBeLessThanOrEqual(4);
  });
});

describe('BUILD-AUTOMATION-002 configuration fails closed', () => {
  // Delegated execution exists on test networks only: its configuration is certified in the engineering scope (BUILD-FLOFI-MAINNET-PRODUCT-001).
  const base = { FLOFI_DELEGATION: 'enabled', FLOFI_PUBLIC_ORIGIN: 'http://127.0.0.1:3108', FLOFI_NETWORK_SCOPE: 'ENGINEERING_TESTNETS' };
  it('is off by default and refuses anything malformed', () => {
    expect(readDelegationConfig({})).toEqual({ enabled: false, code: 'DELEGATION_NOT_ENABLED' });
    expect(readDelegationConfig({ ...base, FLOFI_DELEGATION: 'yes' })).toMatchObject({ enabled: false, code: 'DELEGATION_CONFIGURATION_INVALID' });
    expect(readDelegationConfig({ ...base, FLOFI_DELEGATED_SIGNER: 'kms' })).toMatchObject({ enabled: false, reason: 'FLOFI_DELEGATED_SIGNER' });
    expect(readDelegationConfig({ ...base, FLOFI_DELEGATED_EXECUTION: 'enabled' })).toMatchObject({ enabled: false, reason: 'FLOFI_DELEGATED_EXECUTION_WITHOUT_SIGNER' });
    expect(readDelegationConfig({ ...base, FLOFI_DELEGATED_SIGNER: 'local-disposable', FLOFI_DELEGATED_SIGNER_DIR: '/home/x' })).toMatchObject({ reason: 'FLOFI_DELEGATED_SIGNER_DIR' });
    expect(readDelegationConfig({ ...base, FLOFI_DELEGATION_RPC_84532: 'http://rpc.example' })).toMatchObject({ reason: 'FLOFI_DELEGATION_RPC_84532' });
  });
  it('a hosted deployment has no delegated execution: the Mainnet-only product (no harness, no signer, whatever its configuration says)', () => {
    const hosted = { ...base, VERCEL: '1', FLOFI_PUBLIC_ORIGIN: 'https://app.flofi.test' };
    for (const extra of [{}, { FLOFI_DELEGATION_HARNESS: 'MOCKED_LOOPBACK_ONLY', FLOFI_DELEGATION_HARNESS_URL: 'http://127.0.0.1:8560' }, { FLOFI_DELEGATED_SIGNER: 'memory' }])
      expect(readDelegationConfig({ ...hosted, ...extra })).toEqual({ enabled: false, code: 'DELEGATION_NOT_ENABLED', reason: 'MAINNET_ONLY_PRODUCT' });
    // Engineering certification of the production mode still finds no signer: production delegated signing is unavailable.
    const production = readDelegationConfig(base);
    expect(production).toMatchObject({ enabled: true, mode: 'PRODUCTION', signer: { kind: 'none' }, executor: false });
    expect(production.enabled && executionAvailability(production)).toBe('DELEGATED_SIGNER_UNAVAILABLE');
  });
  it('BUILD-FLOFI-UNIVERSAL-SINGLE-AUTH-MAINNET-001: the AWS KMS signer is the hosted production provider, region-bound and never with a harness', () => {
    const hosted = { FLOFI_DELEGATION: 'enabled', VERCEL: '1', FLOFI_PUBLIC_ORIGIN: 'https://app.flofi.test', FLOFI_PASSKEY_ORIGIN: 'https://app.flofi.test',
      FLOFI_DELEGATION_MAINNET_CHAINS: 'eip155:42161' };
    const kms = { FLOFI_DELEGATED_SIGNER: 'aws-kms', FLOFI_KMS_REGION: 'us-east-1', FLOFI_KMS_EVM_KEY_ARN: 'arn:aws:kms:us-east-1:111122223333:key/1234abcd-12ab-34cd-56ef-1234567890ab',
      AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE', AWS_SECRET_ACCESS_KEY: 'example' };
    const ok = readDelegationConfig({ ...hosted, ...kms, FLOFI_DELEGATED_EXECUTION: 'enabled' });
    expect(ok).toMatchObject({ enabled: true, mode: 'PRODUCTION', hosted: true, executor: true,
      signer: { kind: 'aws-kms', region: 'us-east-1', evmKeyArn: kms.FLOFI_KMS_EVM_KEY_ARN } });
    expect(ok.enabled && executionAvailability(ok)).toBeNull();
    // Credentials never enter the configuration object.
    expect(JSON.stringify(ok)).not.toMatch(/AKIDEXAMPLE|example"/);
    for (const [extra, reason] of [
      [{ FLOFI_KMS_REGION: 'eu-west-1' }, 'FLOFI_KMS_EVM_KEY_ARN'],
      [{ FLOFI_KMS_REGION: 'nowhere' }, 'FLOFI_KMS_REGION'],
      [{ FLOFI_KMS_EVM_KEY_ARN: kms.FLOFI_KMS_EVM_KEY_ARN.split('/')[1]! }, 'FLOFI_KMS_EVM_KEY_ARN'],
      [{ AWS_SECRET_ACCESS_KEY: '' }, 'AWS_CREDENTIALS_MISSING'],
      [{ FLOFI_DELEGATED_SIGNER: 'memory' }, 'FLOFI_DELEGATED_SIGNER_HOSTED'],
    ] as const) expect(readDelegationConfig({ ...hosted, ...kms, ...extra }), reason).toMatchObject({ enabled: false, reason });
    expect(readDelegationConfig({ ...base, ...kms, FLOFI_DELEGATION_HARNESS: 'MOCKED_LOOPBACK_ONLY', FLOFI_DELEGATION_HARNESS_URL: 'http://127.0.0.1:8560' }))
      .toMatchObject({ enabled: false, reason: 'FLOFI_DELEGATED_SIGNER_WITH_HARNESS' });
    // The remote-runtime web tier declares the API's signer; it never signs or executes itself.
    const web = readDelegationConfig({ ...hosted, API_BASE_URL: 'https://api.flofi.test', FLOFI_DELEGATED_SIGNER: 'remote-api' });
    expect(web).toMatchObject({ enabled: true, signer: { kind: 'remote-api' }, executor: false });
    expect(web.enabled && executionAvailability(web)).toBeNull();
    expect(readDelegationConfig({ ...hosted, FLOFI_DELEGATED_SIGNER: 'remote-api' })).toMatchObject({ enabled: false, reason: 'FLOFI_DELEGATED_SIGNER_REMOTE' });
    expect(readDelegationConfig({ ...hosted, API_BASE_URL: 'https://api.flofi.test', FLOFI_DELEGATED_SIGNER: 'remote-api', FLOFI_DELEGATED_EXECUTION: 'enabled' }))
      .toMatchObject({ enabled: false, reason: 'FLOFI_DELEGATED_SIGNER_REMOTE' });
  });
  it('ADR-0012: automation wallets are off by default, exact about what turns them on, and never say what a secret is', () => {
    const generated = () => randomBytes(24).toString('hex'), key = generated();
    const hosted = { FLOFI_DELEGATION: 'enabled', VERCEL: '1', FLOFI_PUBLIC_ORIGIN: 'https://app.flofi.test', FLOFI_PASSKEY_ORIGIN: 'https://app.flofi.test', FLOFI_DELEGATION_RPC_8453: 'https://rpc.example/base' };
    const wallets = { FLOFI_AUTOMATION_WALLETS: 'enabled', FLOFI_AUTOMATION_WALLET_CHAINS: 'eip155:8453', FLOFI_AUTOMATION_WALLET_SIGNER_ID: 'signer00000001', NEXT_PUBLIC_PRIVY_APP_ID: 'appflofi000000000001', PRIVY_APP_SECRET: generated() };
    expect(readDelegationConfig(hosted)).toMatchObject({ enabled: false, reason: 'MAINNET_ONLY_PRODUCT' });
    const web = readDelegationConfig({ ...hosted, ...wallets }); expect(web).toMatchObject({ enabled: true, mode: 'PRODUCTION', signer: { kind: 'none' }, executor: false, mainnetChains: [], wallets: { chains: ['eip155:8453'], signerId: 'signer00000001' } });
    // The worker needs FloFi's key and no other signer, and the configuration only knows that it is there.
    const combined = { ...hosted, ...wallets, FLOFI_DELEGATED_EXECUTION: 'enabled', FLOFI_AUTOMATION_WALLET_KEY: key };
    expect(readDelegationConfig(combined)).toMatchObject({ enabled: false, reason: 'FLOFI_AUTOMATION_WALLET_KEY' });
    const workerEnv = { ...combined, VERCEL: '', RAILWAY_ENVIRONMENT: 'production' };
    expect(readDelegationConfig(workerEnv)).toMatchObject({ enabled: false, reason: 'FLOFI_AUTOMATION_WALLET_KEY' });
    const worker = readDelegationConfig(workerEnv, 'worker');
    expect(readDelegationConfig({ ...hosted, ...wallets, FLOFI_AUTOMATION_WALLETS: 'closing' })).toMatchObject({ enabled: true, wallets: { open: false } });
    expect(worker).toMatchObject({ enabled: true, executor: true }); for (const value of [wallets.PRIVY_APP_SECRET, key]) expect(JSON.stringify([web, worker])).not.toContain(value);
    for (const [extra, reason] of [[{ FLOFI_AUTOMATION_WALLETS: 'yes' }, 'FLOFI_AUTOMATION_WALLETS'], [{ FLOFI_AUTOMATION_WALLET_CHAINS: '' }, 'FLOFI_AUTOMATION_WALLET_CHAINS'], [{ FLOFI_AUTOMATION_WALLET_CHAINS: 'eip155:10' }, 'FLOFI_AUTOMATION_WALLET_CHAINS'],
      [{ FLOFI_AUTOMATION_WALLET_CHAINS: 'eip155:8453,eip155:8453' }, 'FLOFI_AUTOMATION_WALLET_CHAINS'], [{ FLOFI_AUTOMATION_WALLET_CHAINS: 'eip155:8453,eip155:1' }, 'FLOFI_DELEGATION_RPC_1'], [{ FLOFI_AUTOMATION_WALLET_SIGNER_ID: 'x y' }, 'FLOFI_AUTOMATION_WALLET_SIGNER_ID'],
      [{ PRIVY_APP_SECRET: '' }, 'PRIVY_APP_SECRET'], [{ FLOFI_DELEGATED_EXECUTION: 'enabled' }, 'FLOFI_AUTOMATION_WALLET_KEY']] as const)
      expect(readDelegationConfig({ ...hosted, ...wallets, ...extra }), reason).toMatchObject({ enabled: false, code: 'DELEGATION_CONFIGURATION_INVALID', reason });
  });
  it('swaps are turned on apart; Solana needs both loopback doubles, even with a valid flag and RPC. Existing chains and recovery stay available', () => {
    const hosted = { FLOFI_DELEGATION: 'enabled', VERCEL: '1', FLOFI_PUBLIC_ORIGIN: 'https://app.flofi.test', FLOFI_PASSKEY_ORIGIN: 'https://app.flofi.test', FLOFI_DELEGATION_RPC_8453: 'https://rpc.example/base', FLOFI_AUTOMATION_WALLETS: 'enabled',
      FLOFI_AUTOMATION_WALLET_CHAINS: 'eip155:8453', FLOFI_AUTOMATION_WALLET_SIGNER_ID: 'signer00000001', NEXT_PUBLIC_PRIVY_APP_ID: 'appflofi000000000001', PRIVY_APP_SECRET: randomBytes(24).toString('hex') };
    const of = (extra: Record<string, string>) => { const c = readDelegationConfig({ ...hosted, ...extra }); return c.enabled ? c.wallets : c; }, solana = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
    // The configuration production runs today is read exactly as before.
    expect(of({})).toEqual({ chains: ['eip155:8453'], signerId: 'signer00000001', open: true });
    const flags = { FLOFI_AUTOMATION_WALLET_SWAPS: 'enabled', FLOFI_AUTOMATION_WALLET_SOLANA: 'enabled' };
    const locked = { ...hosted, ...flags, FLOFI_DELEGATION_RPC_SOLANA: 'https://rpc.example/solana', FLOFI_AUTOMATION_WALLET_CHAINS: 'eip155:8453,eip155:1,eip155:42161',
      FLOFI_DELEGATION_RPC_1: 'https://rpc.example/eth', FLOFI_DELEGATION_RPC_42161: 'https://rpc.example/arb' };
    for (const role of ['owner', 'worker'] as const) {
      const c = readDelegationConfig(role === 'owner' ? locked : { ...locked, VERCEL: '', RAILWAY_ENVIRONMENT: 'production', FLOFI_DELEGATED_EXECUTION: 'enabled', FLOFI_AUTOMATION_WALLET_KEY: randomBytes(24).toString('hex') }, role);
      expect(c).toMatchObject({ enabled: true, mode: 'PRODUCTION', rpc: { [solana]: locked.FLOFI_DELEGATION_RPC_SOLANA } });
      expect(c.enabled && c.wallets).toEqual({ chains: ['eip155:8453', 'eip155:1', 'eip155:42161'], signerId: hosted.FLOFI_AUTOMATION_WALLET_SIGNER_ID, open: true, swaps: true, ignored: ['FLOFI_AUTOMATION_WALLET_SOLANA'] });
    }
    const local = { ...hosted, ...base, VERCEL: '', FLOFI_DELEGATION_HARNESS: 'MOCKED_LOOPBACK_ONLY', FLOFI_DELEGATION_HARNESS_URL: 'http://127.0.0.1:8560',
      FLOFI_PRIVY_E2E: 'MOCKED_LOOPBACK_ONLY', PRIVY_API_URL: 'http://127.0.0.1:8581' };
    expect(readDelegationConfig({ ...local, ...flags })).toMatchObject({ mode: 'MOCKED_HARNESS', wallets: { chains: ['eip155:8453', solana], swaps: true } });
    expect(readDelegationConfig({ ...local, ...flags, PRIVY_API_URL: 'https://api.privy.io' })).toMatchObject({ enabled: false });
    expect(of({ FLOFI_AUTOMATION_WALLET_SWAPS: 'enabled' })).toEqual({ ...of({}), swaps: true });
    expect(of({ FLOFI_AUTOMATION_WALLET_SOLANA: 'enabled', FLOFI_DELEGATION_RPC_SOLANA: 'https://rpc.example/solana' })).toEqual({ ...of({}), ignored: ['FLOFI_AUTOMATION_WALLET_SOLANA'] });
    for (const [extra, ignored] of [[{ FLOFI_AUTOMATION_WALLET_SWAPS: 'yes' }, 'FLOFI_AUTOMATION_WALLET_SWAPS'], [{ FLOFI_AUTOMATION_WALLET_SOLANA: 'on' }, 'FLOFI_AUTOMATION_WALLET_SOLANA'], [{ FLOFI_AUTOMATION_WALLET_SOLANA: 'enabled' }, 'FLOFI_DELEGATION_RPC_SOLANA'],
      [{ FLOFI_AUTOMATION_WALLET_SOLANA: 'enabled', FLOFI_DELEGATION_RPC_SOLANA: 'http://rpc.example' }, 'FLOFI_DELEGATION_RPC_SOLANA']] as const) expect(of(extra), ignored).toEqual({ chains: ['eip155:8453'], signerId: 'signer00000001', open: true, ignored: [ignored] });
    // Turned off with its RPC still there: nothing new, and what people have can be settled, revoked and returned.
    expect(readDelegationConfig({ ...hosted, FLOFI_DELEGATION_RPC_SOLANA: 'https://rpc.example/solana' })).toMatchObject({ enabled: true, rpc: { [solana]: 'https://rpc.example/solana' }, wallets: { chains: ['eip155:8453'] } }); expect(of({ FLOFI_DELEGATION_RPC_SOLANA: 'http://rpc.example' })).toEqual({ chains: ['eip155:8453'], signerId: 'signer00000001', open: true, ignored: ['FLOFI_DELEGATION_RPC_SOLANA'] });
    // The list of EVM networks is not where Solana is turned on.
    expect(of({ FLOFI_AUTOMATION_WALLET_CHAINS: `eip155:8453,${solana}` })).toMatchObject({ enabled: false, reason: 'FLOFI_AUTOMATION_WALLET_CHAINS' });
  });
  it('the MOCKED harness is loopback only and local', () => {
    expect(readDelegationConfig({ ...base, FLOFI_DELEGATION_HARNESS: 'MOCKED_LOOPBACK_ONLY', FLOFI_DELEGATION_HARNESS_URL: 'http://evil.example:8560' }))
      .toMatchObject({ reason: 'FLOFI_DELEGATION_HARNESS_URL' });
    expect(readDelegationConfig({ ...base, FLOFI_DELEGATION_HARNESS: 'MOCKED_LOOPBACK_ONLY', FLOFI_DELEGATION_HARNESS_URL: 'http://127.0.0.1:8560', FLOFI_DELEGATED_SIGNER: 'memory',
      FLOFI_DELEGATED_EXECUTION: 'enabled' })).toMatchObject({ enabled: true, mode: 'MOCKED_HARNESS', executor: true });
  });
});

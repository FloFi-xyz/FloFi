// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the authority boundary, checked on the sources (as BUILD-CHANNELS-001 checks its own).
 *
 *   1. Nothing reachable from the scheduler (dispatch route, work handlers, evaluator, notifier) can sign, hold or derive a key,
 *      submit a transaction, run an execution flow, or claim/apply/share an approval (those are the owner's, on /approve).
 *   2. The scheduler reaches no execution service: from `src/server` it uses only deployment facts, official asset catalogs, the runtime host and the saved
 *      workflow store (read). Price and catalog reads are read-only by construction.
 *   3. The automation approval contributor and the owner's server actions never execute anything either.
 *   4. No automation module writes the generic handoff table: approvals go through the platform's handoff store.
 *   5. No automation module grants an execution mode (BUILD-AUTOMATION-002's DELEGATED_WITH_LIMITS is created only by the delegation service,
 *      with its signed authorization), and no automation variable is public.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url)), src = resolve(here, '..'), app = resolve(src, '..');
const rel = (file: string) => relative(app, file).replace(/\\/g, '/');
/** Runtime imports only: `import type` / `export type` carry no code. */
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
const SIGNING = /eth_sendTransaction|eth_signTypedData|personal_sign|sendRawTransaction|signTransaction|signMessage|privateKeyToAccount|mnemonicToAccount|fromSecretKey|Keypair\b|createWalletClient|\bprivateKey\b/;
/** Key custody and local signing primitives: nothing reachable from the scheduler may contain them. */
const KEY_HOLDING = /privateKeyToAccount|mnemonicToAccount|fromSecretKey|Keypair\.(?:generate|fromSecret)|createWalletClient|signTransaction\(|signTypedData\(|hdkey/;
const OWNER_DECISIONS = /\b(?:claimApproval|applyApproval|shareApproval)\(|runtime\.(?:run|journal)\(|callFlow\(|previewFlow\(/;

describe('BUILD-AUTOMATION-001 authority boundary', () => {
  it('gives the scheduler no way to sign, hold a key, submit, execute or approve', () => {
    const entries = ['src/app/api/automations/dispatch/route.ts', 'src/automations/dispatch.ts', 'src/automations/runtime.ts', 'src/automations/evaluator.ts', 'src/automations/notify.ts'];
    const reached = new Set(entries.flatMap(e => closure(join(app, e))));
    const own = [...reached].filter(f => f.startsWith('src/automations/') || f.startsWith('src/app/api/automations/'));
    expect(own.length).toBeGreaterThan(12);
    for (const file of own) {
      expect(code(file), file).not.toMatch(SIGNING);
      expect(code(file), file).not.toMatch(OWNER_DECISIONS);
    }
    // The scheduler also reaches the shared engine and platform (gates read flow modes), as MCP, the Developer API and Channels do; none
    // of what it reaches can hold or use a key, and no browser state, component or server action is reachable at all.
    for (const file of reached) expect(code(file), file).not.toMatch(KEY_HOLDING);
    expect([...reached].filter(f => /^src\/(?:state|components)\/|-action\.ts$|owner-submission/.test(f))).toEqual([]);
    // Scheduler code itself reaches into `src/server` only for deployment facts and the runtime host (saved workflows are read by its own query);
    // BUILD-FLOFI-MAINNET-PRODUCT-001: the network scope is a deployment fact too (an environment read, no I/O). CG-008: the CG-001 CoinGecko
    // provider, a read-only HTTP client of public market data (its key stays server-side), for token observations; everything it reaches is held
    // to the same no-signing, no-key checks above.
    const servers = own.flatMap(file => importsOf(join(app, file)).filter(s => s.startsWith('.')).map(s => rel(resolve(dirname(join(app, file)), s)).replace(/\.ts$/, '') + '.ts'))
      .filter(f => f.startsWith('src/server/'));
    // BUILD-FLOFI-DEFI-INTELLIGENCE-001: the readings of condition expressions, both loaded only when a rule needs them: the wallet snapshot of the rule's own
    // owner and the yield markets. Read-only composers: everything they reach is in `reached` above, so it is held to the same no-key checks.
    // BUILD-FLOFI-AUTOMATION-COMPLETE-001: four more read-only readings under the same checks: daily closes and pool volume (CoinGecko), what an Aave market's own contract says can be claimed, and
    // what this deployment's records say opened a position.
    // BUILD-FLOFI-MARKET-DATA-CONTINUITY-001: the count of the CoinGecko Demo month, one row it adds to; under the same checks.
    expect([...new Set(servers)].sort()).toEqual(['src/server/aave-rewards.ts', 'src/server/catalog-networks.ts', 'src/server/coingecko-onchain.ts', 'src/server/coingecko-quota.ts', 'src/server/deployment.ts',
      'src/server/flow-runtime.ts', 'src/server/market-overview.ts', 'src/server/network-scope.ts', 'src/server/pool-volume.ts', 'src/server/portfolio-service.ts', 'src/server/position-openings.ts', 'src/server/price-history.ts',
      'src/server/yield-provider-config.ts', 'src/server/yield-service.ts']);
    expect(own.filter(file => importsOf(join(app, file)).some(path => /portfolio-service|yield-service/.test(path)))).toEqual(['src/automations/runtime.ts']);
    // Reproducing a token swap on a cold worker requires its official asset catalog. The binding
    // can use the gated read-only loader only, never the registry's RPC or swap runtime.
    expect(own.filter(file => importsOf(join(app, file)).some(path => path.includes('catalog-networks')))).toEqual(['src/automations/binding.ts']);
    expect(code('src/automations/binding.ts').split('\n').filter(line => line.includes('CATALOG_NETWORKS'))).toEqual([
      "import { CATALOG_NETWORKS } from '../server/catalog-networks.ts';",
      '  const { chain, mode, catalogFor } = CATALOG_NETWORKS[network];',
    ]);
    expect(code('src/server/network-catalog.ts')).toMatch(/method: 'GET', cache: 'no-store', redirect: 'error'/);
  });

  it('gives the Railway worker’s automation entry the same zero authority, and no approval key or engine runtime', () => {
    const entries = ['backend/automation-worker.ts', 'src/automations/worker.ts'];
    const reached = new Set(entries.flatMap(e => closure(join(app, e))));
    const own = [...reached].filter(f => f.startsWith('src/automations/') || f === 'backend/automation-worker.ts' || f === 'backend/source-resolution.ts');
    expect(own).toEqual(expect.arrayContaining(['backend/automation-worker.ts', 'backend/source-resolution.ts', 'src/automations/worker.ts', 'src/automations/evaluator.ts']));
    for (const file of own) {
      expect(code(file), file).not.toMatch(SIGNING);
      expect(code(file), file).not.toMatch(OWNER_DECISIONS);
    }
    for (const file of reached) expect(code(file), file).not.toMatch(KEY_HOLDING);
    // (The worker process already runs the backend's observe-only flow services; this entry adds no browser code and no server action.)
    expect([...reached].filter(f => /^src\/(?:state|components)\/|-action\.ts$|owner-submission|^backend\/main\.ts$/.test(f))).toEqual([]);
    // It builds the work runtime only: no automation keys (no approval or link-code minting), no engine runtime, no owner service.
    for (const file of entries) expect(code(file), file).not.toMatch(/automationRuntime\(|deploymentEngineRuntime|automationKeys|createAutomationService|requestApproval|FLOFI_AUTOMATION_SECRET/);
    expect(code('src/automations/worker.ts')).toMatch(/readAutomationWorkerConfig\(env\)/);
  });

  it('gives the Railway API’s automation routes and the BFF boundary no way to sign, hold a key, submit or run a flow', () => {
    const entries = ['backend/automation-api.ts', 'src/automations/api.ts', 'src/automations/operations.ts', 'src/server/automation-operation.ts'];
    const reached = new Set(entries.flatMap(e => closure(join(app, e))));
    for (const file of reached) expect(code(file), file).not.toMatch(KEY_HOLDING);
    expect([...reached].filter(f => /^src\/(?:state|components)\/|-action\.ts$|owner-submission|^backend\/main\.ts$/.test(f))).toEqual([]);
    for (const file of entries) {
      expect(code(file), file).not.toMatch(SIGNING);
      // CRUD/state and the shared approval model only: no flow call, preview, run or journal is made by these modules.
      expect(code(file), file).not.toMatch(/\bcallFlow\(|previewFlow\(|runtime\.(?:run|journal|record|preview)\(|\.call\(|callCloudFlow|cloudFlow\(/);
    }
    // The API adds exactly two POST routes (owner operations, automation approval links); the closed operation list has no execution verb
    // (`replace` is a schedule change: create the new rule and archive the old one; `edit` and `editSchedule` change one saved rule in place; `preview` reads
    // a condition once and stores nothing. CRUD only). BUILD-FLOFI-POSITION-GUARDIAN-001: `guardianPrepare` reads the owner's position and answers with a draft for the owner's own editor; it
    // approves, runs and stores nothing of it. BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001: `performance` reads what the owner's strategies carried out; its two modules have no statement that writes.
    for (const file of ['src/automations/performance.ts', 'src/automations/movements.ts']) expect(code(file), file).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|FOR SHARE)\b|\.transaction\(/);
    expect(code('src/automations/api.ts').match(/pattern: \/\^.*?\$\//g)).toEqual(['pattern: /^\\/v1\\/automations\\/([A-Za-z]{1,40})$/', 'pattern: /^\\/v1\\/approvals\\/(view|claim|apply|share|resume)$/']);
    expect(code('src/automations/operations.ts')).toMatch(/AUTOMATION_OPERATIONS = Object\.freeze\(\['overview', 'create', 'setState', 'rebind', 'history', 'open', 'dismiss', 'prepareWatch', 'telegramLinkCode',\s+'telegramUnlink', 'telegramPortfolio', 'replace', 'edit', 'editSchedule', 'preview', 'guardianPrepare', 'reuse', 'performance'\]/);
    // What writes that draft is the only server module the operations load, and only when an owner asks for one. No check of a rule can reach it: neither the scheduler nor the worker.
    expect(importsOf(join(app, 'src/automations/operations.ts')).filter(specifier => specifier.startsWith('../server/'))).toEqual(['../server/guardian-prepare.ts']);
    expect(code('src/automations/operations.ts')).toMatch(/await import\('\.\.\/server\/guardian-prepare\.ts'\)/);
    for (const entry of ['src/automations/dispatch.ts', 'src/automations/worker.ts', 'backend/automation-worker.ts']) expect(closure(join(app, entry)).filter(file => /^src\/(?:server\/guardian-prepare|automations\/operations)/.test(file)), entry).toEqual([]);
  });

  it('keeps direct RPC calls confined to the read-only price transport, which refuses every non-read method', () => {
    for (const file of SOURCES.filter(f => !f.endsWith('price-source.ts'))) expect(code(file), file).not.toMatch(/\bfetch\(|node:https?|undici/);
    const transport = code('src/automations/price-source.ts');
    expect(transport).toMatch(/PRICE_RPC_METHODS: ReadonlySet<string> = new Set\(\['eth_chainId', 'eth_call'\]\)/);
    expect(transport).toMatch(/if \(!PRICE_RPC_METHODS\.has\(method\)\) throw new Error\('AUTOMATION_RPC_METHOD_FORBIDDEN'\)/);
  });

  it('keeps the owner actions and the /approve contributor free of execution and signing', () => {
    for (const entry of ['src/app/automation-action.ts', 'src/automations/approval.ts', 'src/automations/service.ts']) {
      if (!existsSync(join(app, entry))) continue;
      for (const file of closure(join(app, entry)).filter(f => f.startsWith('src/automations/') || f === entry)) {
        expect(code(file), file).not.toMatch(SIGNING);
        expect(code(file), file).not.toMatch(/\b(?:claimApproval|applyApproval|shareApproval)\(|callFlow\(/);
      }
    }
  });

  it('never writes the generic handoff table and never creates delegated authority (BUILD-AUTOMATION-002: the mode is named, never granted, here)', () => {
    for (const file of SOURCES) {
      expect(code(file), file).not.toMatch(/\b(?:INSERT INTO|UPDATE|DELETE FROM) mcp_handoffs\b/);
      // Automation modules may carry an explicitly created DELEGATED_WITH_LIMITS rule through (its occurrences go to the delegated executor),
      // but nothing here creates delegated authority, a session key, a signer or an automatic mode of its own.
      expect(code(file), file).not.toMatch(/AUTOMATIC_EXECUTION|SESSION_KEY|signerProvider|SignerAdmin|executionMode:\s*'(?!CONFIRM_EACH_TIME|DELEGATED_WITH_LIMITS)/);
      expect(code(file), file).not.toMatch(/NEXT_PUBLIC_/);
    }
    // The owner's automation input still has no execution-mode field: CONFIRM_EACH_TIME rules cannot be turned into delegated ones by input,
    // and the automation service never creates a delegated rule (only the delegation service does, together with its authorization).
    expect(code('src/automations/definition.ts')).not.toMatch(/executionMode|DELEGATED/);
    expect(code('src/automations/service.ts')).not.toMatch(/delegated:\s*\{/);
    const migration = readFileSync(join(app, '..', '..', 'packages/cloud-runtime/migrations/0010_automations.sql'), 'utf8');
    expect(migration).toMatch(/execution_mode text NOT NULL DEFAULT 'CONFIRM_EACH_TIME' CHECK \(execution_mode = 'CONFIRM_EACH_TIME'\)/);
    expect(migration.replace(/--.*$/gm, '')).not.toMatch(/\b(?:private_key|signature|seed|mnemonic|calldata)\b/i);
    // 0011 widens the CHECK to exactly the two explicit modes; it stores no key material either.
    const delegated = readFileSync(join(app, '..', '..', 'packages/cloud-runtime/migrations/0011_delegated_execution.sql'), 'utf8');
    expect(delegated).toMatch(/CHECK \(execution_mode IN \('CONFIRM_EACH_TIME', 'DELEGATED_WITH_LIMITS'\)\)/);
    expect(delegated.replace(/--.*$/gm, '')).not.toMatch(/\b(?:private_key|secret_key|seed|mnemonic)\b/i);
  });
});

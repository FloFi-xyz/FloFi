// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: owner-requested deletion of Kamino Lend and Jupiter Lend runs, end to end on REAL disposable PostgreSQL.
 * Records come from the production lending coordinator on the backend's cloud storage for the `kamino-lending` and `jupiter-lend` flows (projection,
 * leases, transaction claims); the chains are MOCKED and the only "wallet" is a synthetic in-process key signing in the test. Before the certified
 * 0039 every lending run is refused (the fail-safe of today); the operator command applies 0039 only on exact schema 38 and never 0029–0038 itself;
 * after it, only a never-authorized simulation is deleted — through the authenticated owner-history route — and every authorized, invalidated,
 * prepared-then-refused or reconciled run stays.
 */
import { afterEach, expect, it } from 'vitest';
import { createLogger } from '@defi-workflow-engine/cloud-runtime';
import { JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET } from '@defi-workflow-engine/action-registry';
import { createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createTestDatabase, type TestDatabase } from '../../../packages/cloud-runtime/test/pg-harness.ts';
import { createSolanaLendingWorkflowNode, type SolanaLendingInput } from '../src/domain/solana-lending-authoring.ts';
import { createSolanaLendingService } from '../src/server/solana-lending-service.ts';
import { runAdminCommand } from '../src/admin/cli-commands.ts';
import { createBackend } from './app.ts';

const NOW = Date.parse('2026-11-29T04:00:00.000Z'), SOL = 1_000_000_000n, USD = 1_000_000n;
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const workflow = (input: SolanaLendingInput, id: string): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: id, revision: 1, resourceEdges: [], nodes: [createSolanaLendingWorkflowNode('node-001', input)] });
/** The commands an owner runs, each on its own exact schema, to reach schema 37 (0029–0037; 0038 follows); 0039's command runs none of them. */
const TO_SCHEMA_37 = ['finops-migrate', 'finops-sync-migrate', 'position-purge-migrate', 'single-step-runs-migrate', 'workflow-run-purge-migrate',
  'developer-projects-migrate', 'studio-migrate', 'studio-certification-migrate', 'revenue-origins-migrate'] as const;

let t: TestDatabase | undefined;
afterEach(async () => { await t?.drop(); t = undefined; });

it('deletes only a never-authorized Kamino Lend / Jupiter Lend simulation after the certified 0039; every started or settled run is kept', { timeout: 240_000 }, async () => {
  t = await createTestDatabase();
  const ahead = process.env.FLOFI_TEST_CERTIFIED_AHEAD === '1';
  const options = { db: t.db, env: {}, tenantId: 'default', holderId: 'lending-purge-test', evidenceStore: null,
    logger: createLogger({ service: 'lending-purge-test', sink: () => undefined }) };
  const backend = createBackend(options);
  // A synthetic owner key (never a real account): the scripted wallet signs only the one settled transaction below.
  const wallet = createMockedSolanaWallet(), owner = { namespace: 'solana' as const, address: wallet.owner };
  const kaminoChain = createMockedKaminoChain();
  kaminoChain.fundWallet(wallet.owner, 5n * SOL);
  kaminoChain.fundToken(wallet.owner, USDC_MINT, 100n * USD);
  const jupiterChain = createMockedJupiterLendChain({ nowSeconds: Math.floor(NOW / 1000) });
  jupiterChain.fundWallet(wallet.owner, 10n * SOL);
  jupiterChain.fundToken(wallet.owner, USDC_MINT, 100n * USD);
  // The production coordinators on the backend's real PostgreSQL storage of their own flows (projection, leases, claims).
  const kamino = createSolanaLendingService({ storage: backend.storage('kamino-lending', 'default'), rpc: kaminoChain.rpc, profile: KAMINO_LEND_MAINNET,
    provenance: 'MOCKED', executionEnabled: true, now: () => NOW });
  const jupiter = createSolanaLendingService({ storage: backend.storage('jupiter-lend', 'default'), rpc: jupiterChain.rpc, profile: JUPITER_LEND_MAINNET,
    provenance: 'MOCKED', executionEnabled: true, ports: jupiterChain.ports, now: () => Number(jupiterChain.state.now) * 1000 });
  const remove = (id: string, who = owner) => backend.callHistory('change', ['EXECUTION_RUN', id, 'DELETE'], who);

  // 1. Never authorized: the only deletable kind (one per protocol).
  const kaminoSupply = workflow({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-sol', amount: '1' }, 'wf-kamino-unstarted');
  const unstarted = await kamino.simulate(kaminoSupply, wallet.owner);
  const earn = workflow({ protocol: 'jupiter-lend', action: 'supply', marketId: 'jupiter-lend-earn-usdc', amount: '10' }, 'wf-jlend-unstarted');
  const jlendUnstarted = await jupiter.simulate(earn, wallet.owner);
  expect([unstarted, jlendUnstarted].map(r => [r.format, r.authorization, r.attempt, r.verdict, r.evidenceClass]))
    .toEqual([['gryloo.solana-lending-run.v1', null, null, 'PENDING', 'MOCKED'], ['gryloo.solana-lending-run.v1', null, null, 'PENDING', 'MOCKED']]);
  // 2. Authorized, then invalidated by a semantic edit: an earlier snapshot carries the authorization.
  const wInvalidated = workflow({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-sol', amount: '0.5' }, 'wf-kamino-invalidated');
  const invalidated = await kamino.simulate(wInvalidated, wallet.owner);
  await kamino.review(invalidated.id, invalidated.review.commitment, wInvalidated);
  expect(await kamino.invalidate(invalidated.id)).toMatchObject({ authorization: null });
  // 3. Prepared, then the wallet refused: the owner was asked to sign (PREPARED durable first), nothing was sent.
  const wRefused = workflow({ protocol: 'jupiter-lend', action: 'supply', marketId: 'jupiter-lend-earn-usdc', amount: '5' }, 'wf-jlend-refused');
  const refused = await jupiter.simulate(wRefused, wallet.owner);
  await jupiter.review(refused.id, refused.review.commitment, wRefused);
  await jupiter.begin(refused.id, wallet.owner, wRefused);
  expect(await jupiter.walletFailure(refused.id, { stage: 'SIGN', code: 'JUPITER_LEND_WALLET_REJECTED', error: null }))
    .toMatchObject({ attempt: { state: 'CANCELLED' }, notSubmitted: true });
  // 4. Settled: the full lifecycle, signed by the scripted wallet, broadcast once and reconciled.
  const wSettled = workflow({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-usdc', amount: '10' }, 'wf-kamino-settled');
  const simulated = await kamino.simulate(wSettled, wallet.owner);
  await kamino.review(simulated.id, simulated.review.commitment, wSettled);
  const begun = await kamino.begin(simulated.id, wallet.owner, wSettled);
  await kamino.submit(simulated.id, wallet.sign(begun.unsignedTransaction));
  const settled = await kamino.observe(simulated.id);
  expect(settled).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED', reconciled: true }, evidenceClass: 'MOCKED' });

  const deletable = [unstarted.id, jlendUnstarted.id], kept = [invalidated.id, refused.id, settled.id];
  if (!ahead) {
    // Schema 28: no lending run is deletable (an explicit, fail-safe refusal).
    for (const id of [...deletable, ...kept]) expect(await remove(id), id).toMatchObject({ ok: false, code: 'RUN_DELETE_REFUSED' });
    // The operator command never applies 0029–0038 on its own: it refuses every schema below 38.
    await expect(runAdminCommand('lending-purge-migrate', {}, t.db, 'default')).rejects.toThrow('LENDING_PURGE_REQUIRES_SCHEMA_38');
    for (const [index, command] of TO_SCHEMA_37.entries()) expect(await runAdminCommand(command, {}, t.db, 'default'), command).toEqual({ applied: [29 + index] });
    await expect(runAdminCommand('lending-purge-migrate', {}, t.db, 'default')).rejects.toThrow('LENDING_PURGE_REQUIRES_SCHEMA_38');
    expect(await runAdminCommand('revenue-collection-migrate', {}, t.db, 'default')).toEqual({ applied: [38] });
    // Schema 38 (0031's predicate): still refused.
    for (const id of [...deletable, ...kept]) expect(await remove(id), id).toMatchObject({ ok: false, code: 'RUN_DELETE_REFUSED' });
    expect(await runAdminCommand('lending-purge-migrate', {}, t.db, 'default')).toEqual({ applied: [39] });
  }
  // Reruns (and the earlier commands on schema 39) apply nothing.
  expect(await runAdminCommand('lending-purge-migrate', {}, t.db, 'default')).toEqual({ applied: [] });
  expect(await runAdminCommand('revenue-collection-migrate', {}, t.db, 'default')).toEqual({ applied: [] });
  expect(await runAdminCommand('position-purge-migrate', {}, t.db, 'default')).toEqual({ applied: [] });

  // Another owner can never delete (or learn about) this owner's run.
  const stranger = { namespace: 'solana' as const, address: createMockedSolanaWallet().owner };
  expect(await remove(unstarted.id, stranger)).toEqual({ ok: false, code: 'RUN_NOT_FOUND' });
  expect(await remove(invalidated.id)).toEqual({ ok: false, code: 'RUN_DELETE_REFUSED', reason: 'AUTHORIZATION' });
  for (const id of [refused.id, settled.id]) expect(await remove(id), id).toEqual({ ok: false, code: 'RUN_DELETE_REFUSED', reason: 'EXECUTION_ACTIVITY' });
  for (const id of deletable) expect(await remove(id), id).toMatchObject({ ok: true, disposition: 'DELETED' });
  expect(await backend.callHistory('disposition', ['EXECUTION_RUN', unstarted.id], owner)).toEqual({ ok: true, disposition: 'DELETED' });
  // A new process can neither load nor recreate the deleted identities; the kept runs load unchanged.
  const otherProcess = createBackend({ ...options, db: t.open(), holderId: 'new-process' });
  await expect(otherProcess.service('kamino-lending', 'default', true).load(unstarted.id)).rejects.toThrow();
  await expect(kamino.load(unstarted.id)).rejects.toThrow();
  await expect(jupiter.load(jlendUnstarted.id)).rejects.toThrow();
  expect(await kamino.load(settled.id)).toEqual(settled);
  expect((await jupiter.load(refused.id)).attempt).toMatchObject({ state: 'CANCELLED', signature: null });
  expect((await kamino.load(invalidated.id)).authorization).toBeNull();
  const rows = await t.db.query<{ run_id: string }>(`SELECT run_id FROM execution_runs WHERE run_id = ANY($1) ORDER BY run_id`, [[...deletable, ...kept]]);
  expect(rows.rows.map(r => r.run_id)).toEqual([...kept].sort());
  // Nothing was sent by FloFi on its own: exactly the one transaction the scripted wallet signed, and none on Jupiter Lend.
  expect(kaminoChain.state.sent).toHaveLength(1);
  expect(jupiterChain.state.sent).toHaveLength(0);
});

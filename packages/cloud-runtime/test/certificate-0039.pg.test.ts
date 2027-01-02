// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the certified 0039 `lending_history_purge`, from its SHA-256-pinned file, on disposable PostgreSQL.
 * 0039 follows 0029–0038 (all certified for the v28 build) and redefines only the snapshot predicate as 0031 left it, so that an owner can delete a
 * provably unstarted Kamino Lend / Jupiter Lend simulation (`gryloo.solana-lending-run.v1`). Proven here: the exact bytes and certificate; the v28
 * build serving schema 39 only through this certificate (the certificate as it stood at 0038 refuses it); a catalog diff of exactly one redefined
 * function with unchanged privileges; every pre-existing row and log byte surviving; which lending snapshots become deletable (an unstarted
 * simulation, nothing else) and which stay protected (authorized, invalidated, prepared, cancelled, submitted, uncertain, observed, evidenced,
 * reconciled, executed-class, tampered, other owner or tenant, leased, claimed, queued); every other format deciding exactly as before; a failing
 * 0039 and a lock timeout rolling back completely; and the documented emergency reversal restoring the exact schema-38 catalog. Synthetic records
 * only; the real service's records are proven by `apps/reference-dapp/backend/solana-lending-purge.pg.test.ts`.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { assertSchemaCompatible, assertSchemaCurrent, CERTIFIED_FORWARD_MIGRATIONS, createPostgresLogStore, ensureTenant, forwardMigrationSqlUrl, loadMigrations,
  migrate, SHIPPED_MIGRATIONS, type Database, type ForwardCompatibilityCertificate, type Migration, type Projector } from '../src/index.js';
import { bytes, createTestDatabase, type TestDatabase } from './pg-harness.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const SHA_0039 = '41e7f8e0c981a69ffe1ab3513a6069e8a2386eac107ba81a9c935beb1fa9e916';
const CERTIFICATE = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
const V28 = SHIPPED_MIGRATIONS.slice(0, 28);
/** The certificate as it stood at 0038 (main before this build). A build with it must refuse schema 39. */
const PREVIOUS: ForwardCompatibilityCertificate = { ...CERTIFICATE, migrations: CERTIFICATE.migrations.slice(0, 10) };
// Synthetic base58-shaped owners (no key, no real account).
const OWNER = 'F'.repeat(44), OTHER = 'G'.repeat(44), EVM_OWNER = '0x' + '11'.repeat(20);
const opened: TestDatabase[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(t => t.drop())); });

async function forward(version: number): Promise<Migration> {
  const identity = CERTIFICATE.migrations.find(m => m.version === version)!;
  const sql = await readFile(forwardMigrationSqlUrl(identity), 'utf8');
  expect(sha(sql)).toBe(identity.sha256);
  return { ...identity, sql };
}
/** A database exactly at schema 38: the v28 build's history plus the certified 0029–0038, as their own commands apply them. */
async function schema38(): Promise<{ t: TestDatabase; chain: Migration[]; m39: Migration }> {
  const t = await createTestDatabase({ migrated: false }); opened.push(t);
  const chain = [...(await loadMigrations()).slice(0, 28)];
  for (let v = 29; v <= 38; v++) chain.push(await forward(v));
  expect(await migrate(t.db, chain)).toHaveLength(38);
  await ensureTenant(t.db, 'default'); await ensureTenant(t.db, 'tenant-b');
  return { t, chain, m39: await forward(39) };
}
async function catalog(db: Database) {
  const q = async (sql: string) => (await db.query<{ item: string }>(sql)).rows.map(r => r.item).sort();
  return {
    columns: await q(`SELECT table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') AS item
      FROM information_schema.columns WHERE table_schema = 'public'`),
    constraints: await q(`SELECT conrelid::regclass::text || ':' || conname || ':' || pg_get_constraintdef(oid) AS item FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace`),
    indexes: await q(`SELECT tablename || ':' || indexname || ':' || indexdef AS item FROM pg_indexes WHERE schemaname = 'public'`),
    functions: await q(`SELECT p.proname || ':' || md5(pg_get_functiondef(p.oid)) || ':' || coalesce(array_to_string(p.proacl, ','), 'default') AS item
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace`),
    triggers: await q(`SELECT tgrelid::regclass::text || ':' || tgname || ':' || md5(pg_get_triggerdef(oid)) AS item FROM pg_trigger WHERE NOT tgisinternal`),
    privileges: await q(`SELECT table_name || ':' || grantee || ':' || privilege_type AS item FROM information_schema.role_table_grants WHERE table_schema = 'public'`),
  };
}

type Line = Record<string, unknown>;
const COMMITMENT = 'a'.repeat(64);
const journal = (id: string, extra: Line[] = []) => ({ journalId: id, workflowId: 'wf-' + id, entries: [
  { level: 'workflow', entityId: 'wf-' + id, toState: 'DRAFT' }, { level: 'segment', entityId: 'kamino-segment', toState: 'PLANNED' },
  { level: 'step', entityId: 'kamino-supply', toState: 'PLANNED' }, { level: 'workflow', entityId: 'wf-' + id, toState: 'REVIEWED' },
  { level: 'workflow', entityId: 'wf-' + id, toState: 'SIMULATED' }, ...extra] });
/** A lending run snapshot exactly as the Solana lending coordinator stores it after Simulate (its 17 keys), unstarted. */
const lending = (id: string, patch: Line = {}): Line => ({ format: 'gryloo.solana-lending-run.v1', id, protocol: 'kamino-lend', operation: 'supply',
  workflow: { workflowId: 'wf-' + id, revision: 1, nodes: [{ id: 'node-001', actionType: 'supply' }] },
  review: { format: 'gryloo.solana-lending-review.v1', protocol: 'kamino-lend', operation: 'supply', owner: OWNER, amount: '10000000', maximumSpend: '10000000',
    unsignedTransaction: 'AQAB', messageHash: 'b'.repeat(64), lastValidBlockHeight: 900, simulationResult: { err: null, logs: [] }, commitment: COMMITMENT },
  provenance: 'MOCKED', authorization: null, attempt: null, journal: journal(id), verdict: 'PENDING', ownerInitiated: false,
  createdAt: '2026-11-29T04:00:00.000Z', observations: [], evidence: null, error: null, evidenceClass: 'MOCKED', ...patch });
const attempt = (state: string, signed = false) => ({ state, preparedAtBlockHeight: 800, messageHash: 'b'.repeat(64),
  signature: signed ? '5'.repeat(88) : null, transaction: signed ? 'AQAB' : null, reconciled: state === 'CONFIRMED' });
type Projection = { status?: string; owner?: string; needsObservation?: boolean; hasEvidence?: boolean };
function store(t: TestDatabase, tenantId: string, projections: Map<string, Projection>, namespace = 'kamino-lending') {
  const projector: Projector = name => {
    if (!name.endsWith('.jsonl')) return null;
    const runId = name.slice(0, -'.jsonl'.length), p = projections.get(runId) ?? {};
    return { run: { runId, workflowId: 'wf-' + runId, flow: namespace, status: p.status ?? 'SIMULATED', provenance: 'MOCKED', ownerAccount: p.owner ?? OWNER,
      recoveryOf: null, errorCode: null, needsObservation: p.needsObservation ?? false, hasEvidence: p.hasEvidence ?? false, attempts: [], journal: [] }, work: [] };
  };
  return createPostgresLogStore({ db: t.db, tenantId, namespace, projector });
}
const jsonl = (...lines: Line[]) => bytes(lines.map(line => JSON.stringify(line)).join('\n') + '\n');
async function purge(t: TestDatabase, id: string, owner = OWNER, tenant = 'default') {
  return (await t.db.query<{ result: { ok: boolean; code?: string; disposition?: string } }>('SELECT purge_unstarted_execution($1,$2,$3) AS result',
    [tenant, owner, id])).rows[0]!.result;
}
const fn = (sql: string) => { const from = sql.indexOf('FUNCTION disposable_execution_snapshot'); return sql.slice(from, sql.indexOf('END; $$;', from)); };

describe('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: certificate for 0039 lending_history_purge (v28 build, PostgreSQL)', { timeout: 120_000 }, () => {
  it('certifies the exact bytes after 0029–0038 for the v28 build; the predicate is 0031\'s plus exactly the lending branch; 0016/0031 stay untouched', async () => {
    expect(CERTIFICATE.base).toEqual(V28[27]);
    // BTC-NATIVE-001 (intentional): the same certificate was extended with 0040 (its assessment anchor moved to §32, which keeps §31); 0039 keeps its
    // exact identity and position (certificate-0040.pg.test.ts).
    expect(CERTIFICATE.migrations.map(m => [m.version, m.name])).toEqual([[29, 'finops_ledger'], [30, 'finops_sync'], [31, 'position_history_purge'],
      [32, 'single_step_runs'], [33, 'workflow_run_purge'], [34, 'developer_project_ownership'], [35, 'studio_integrations'], [36, 'studio_certification'],
      [37, 'execution_origins_platform_fees'], [38, 'platform_fee_authorizations'], [39, 'lending_history_purge'], [40, 'bitcoin_recipients'], [41, 'bitcoin_wallet_links'], [42, 'conversation_history'], [43, 'transfer_messages'], [44, 'account_notification_links'], [45, 'privacy_journal'], [46, 'flight_followups'], [47, 'telegram_portfolio_grants'], [48, 'automation_edits'], [49, 'bitcoin_wallet_link_types'], [50, 'knowledge'], [51, 'automation_wallets'], [52, 'scheduled_payments'], [53, 'ramp_operations']]);
    expect(CERTIFICATE.assessment).toBe('docs/deploy/SCHEMA-COMPATIBILITY.md#39-certificate-0046-convergence');
    expect(forwardMigrationSqlUrl(CERTIFICATE.migrations[10]!).pathname).toMatch(/\/packages\/cloud-runtime\/optional-migrations\/0039_lending_history_purge\.sql$/);
    const m39 = await forward(39);
    expect(m39.sha256).toBe(SHA_0039);
    // Not shipped: the ordinary deployment migration never applies it.
    expect(SHIPPED_MIGRATIONS.some(m => m.version === 39 || m.name === 'lending_history_purge')).toBe(false);
    expect((await loadMigrations()).some(m => m.version === 39)).toBe(false);
    expect(sha(await readFile(new URL('../migrations/0016_owner_history_purge.sql', import.meta.url), 'utf8'))).toBe(SHIPPED_MIGRATIONS[15]!.sha256);
    const m31 = await forward(31);
    expect(m31.sha256).toBe('c7d4a08223df2a3d5f32d70902d1d5b2efd5ec961b67f146ea20c2a4afeb898d');
    // The only statements: the lock timeout, the predicate's redefinition and its privilege (unchanged: no grant to anyone).
    expect(m39.sql.match(/^(CREATE|ALTER|DROP|GRANT|REVOKE|INSERT|UPDATE|DELETE|SET|TRUNCATE)\b[^\n]*/gm)).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      'CREATE OR REPLACE FUNCTION disposable_execution_snapshot(s jsonb, p_id text, p_owner text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$',
      'REVOKE ALL ON FUNCTION disposable_execution_snapshot(jsonb,text,text) FROM PUBLIC;']);
    // The predicate is 0031's (the latest definition), byte for byte, plus exactly the lending branch (data-privacy review).
    const branch = m39.sql.slice(m39.sql.indexOf("  ELSIF s->>'format'='gryloo.solana-lending-run.v1' THEN"), m39.sql.indexOf('  ELSE RETURN false; END IF;'));
    expect(branch.split('\n').filter(Boolean)).toHaveLength(9);
    expect(fn(m39.sql).replace(branch, '')).toBe(fn(m31.sql));
    // Everything after the predicate is 0031's too (the privilege statement).
    expect(m39.sql.slice(m39.sql.indexOf('END; $$;'))).toBe(m31.sql.slice(m31.sql.indexOf('END; $$;')));
  });

  it('serves schema 39 for the v28 build only through this certificate; the catalog diff is the one predicate; rows and logs survive; reruns change nothing', async () => {
    const { t, chain, m39 } = await schema38();
    const projections = new Map<string, Projection>(), s = store(t, 'default', projections);
    await s.create('kept-run.jsonl', jsonl(lending('kept-run')));
    const before = await catalog(t.db);
    const rows = async () => (await t.db.query(`SELECT run_id, namespace, log_name, status, owner_account FROM execution_runs ORDER BY run_id`)).rows;
    const data = await rows();

    expect(await migrate(t.db, [...chain, m39])).toEqual([39]);
    expect(await migrate(t.db, [...chain, m39])).toEqual([]);
    const after = await catalog(t.db);
    expect({ ...after, functions: undefined }).toEqual({ ...before, functions: undefined });
    const changed = after.functions.filter(f => !before.functions.includes(f)), removed = before.functions.filter(f => !after.functions.includes(f));
    expect(changed.map(f => f.split(':')[0])).toEqual(['disposable_execution_snapshot']);
    expect(removed.map(f => f.split(':')[0])).toEqual(['disposable_execution_snapshot']);
    // Privileges unchanged: still no PUBLIC execute (the ACL part of the entry is identical); still not SECURITY DEFINER.
    expect(changed[0]!.split(':').slice(2)).toEqual(removed[0]!.split(':').slice(2));
    expect((await t.db.query(`SELECT prosecdef, provolatile FROM pg_proc WHERE proname = 'disposable_execution_snapshot'`)).rows).toEqual([{ prosecdef: false, provolatile: 'i' }]);
    expect(await rows()).toEqual(data);
    expect(await s.read('kept-run.jsonl')).toEqual(jsonl(lending('kept-run')));

    // The v28 build serves 39 through this certificate; the certificate as it stood at 0038 and a strict check refuse it.
    expect(await assertSchemaCompatible(t.db, V28)).toMatchObject({ version: 39, application: 28,
      forward: CERTIFICATE.migrations.slice(0, 11).map(m => ({ version: m.version })) });
    await expect(assertSchemaCompatible(t.db, V28, [PREVIOUS])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    await expect(assertSchemaCurrent(t.db, V28)).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
    // The v28 runner (its deploy step) never changes a database ahead of it.
    expect(await migrate(t.db, (await loadMigrations()).slice(0, 28))).toEqual([]);
    // An edited 0039 is refused, never re-applied.
    await expect(migrate(t.db, [...chain, { ...m39, sql: m39.sql + '\n', sha256: sha(m39.sql + '\n') }])).rejects.toThrow('MIGRATION_HISTORY_MISMATCH');
  });

  it('deletes only a provably unstarted lending simulation; every authorized, attempted, observed, evidenced, reconciled or foreign record stays', async () => {
    const { t, chain, m39 } = await schema38();
    const projections = new Map<string, Projection>(), s = store(t, 'default', projections), j = store(t, 'default', projections, 'jupiter-lend');
    const other = store(t, 'tenant-b', projections);
    const authorized = { authorization: COMMITMENT };
    const cases: Array<[string, Uint8Array, Projection?]> = [
      ['unstarted', jsonl(lending('unstarted'))],
      ['public-read-only', jsonl(lending('public-read-only', { provenance: 'PUBLIC_MAINNET', evidenceClass: 'PUBLIC_READ_ONLY' }))],
      ['authorized', jsonl(lending('authorized'), lending('authorized', authorized)), { status: 'AUTHORIZED' }],
      // Invalidated after an authorization: an earlier snapshot was authorized, so the run is retained.
      ['invalidated', jsonl(lending('invalidated'), lending('invalidated', authorized), lending('invalidated', { error: 'KAMINO_LEND_SEMANTIC_EDIT_REQUIRES_REVIEW' }))],
      ['prepared', jsonl(lending('prepared'), lending('prepared', { ...authorized, attempt: attempt('PREPARED'), ownerInitiated: true })), { status: 'PREPARED' }],
      // The wallet refused after PREPARED: the owner was asked to sign, so the run is never "unstarted".
      ['cancelled', jsonl(lending('cancelled', { attempt: attempt('CANCELLED'), ownerInitiated: true, notSubmitted: true, error: 'KAMINO_LEND_WALLET_REJECTED' })),
        { status: 'CANCELLED' }],
      ['submitted', jsonl(lending('submitted', { ...authorized, attempt: attempt('SUBMITTING', true), ownerInitiated: true })), { status: 'SUBMITTING', needsObservation: true }],
      ['unknown', jsonl(lending('unknown', { attempt: attempt('SUBMISSION_RESULT_UNKNOWN', true), ownerInitiated: true, verdict: 'INCONCLUSIVE' })),
        { status: 'INCONCLUSIVE', needsObservation: true }],
      ['reconciled', jsonl(lending('reconciled', { ...authorized, attempt: attempt('CONFIRMED', true), ownerInitiated: true, verdict: 'RECONCILED',
        observations: [{ verdict: 'RECONCILED', reason: 'KAMINO_LEND_RECONCILED', found: true, signature: '5'.repeat(88), slot: 9 }],
        evidence: { bundleHash: 'c'.repeat(64), evidenceClass: 'PUBLIC_EXECUTED' }, evidenceClass: 'PUBLIC_EXECUTED',
        spentAmounts: [{ asset: 'solana:mainnet/token:x', amount: '10000000' }], receivedAmounts: [] })), { status: 'RECONCILED', hasEvidence: true }],
      ['not-executed', jsonl(lending('not-executed', { verdict: 'NOT_EXECUTED' }))],
      ['observation-only', jsonl(lending('observation-only', { observations: [{ verdict: 'INCONCLUSIVE', reason: 'X_WAIT', found: false, signature: null, slot: null }] }))],
      ['evidence-only', jsonl(lending('evidence-only', { evidence: { bundleHash: 'c'.repeat(64) } }))],
      ['executed-class', jsonl(lending('executed-class', { evidenceClass: 'PUBLIC_EXECUTED' }))],
      ['owner-initiated', jsonl(lending('owner-initiated', { ownerInitiated: true }))],
      ['journal-advanced', jsonl(lending('journal-advanced', { journal: journal('journal-advanced', [{ level: 'attempt', entityId: 'x.supply', toState: 'SUBMITTING' }]) }))],
      ['signed', jsonl(lending('signed', { review: { ...lending('signed').review as Line, signature: '5'.repeat(88) } }))],
      ['wallet-diagnostic', jsonl(lending('wallet-diagnostic', { walletDiagnostic: { stage: 'CONNECT', code: 'KAMINO_LEND_WALLET_UNAVAILABLE', error: null },
        notSubmitted: false, submissionError: 'KAMINO_LEND_WALLET_UNAVAILABLE' }))],
      ['extra-key', jsonl(lending('extra-key', { claim: 'x' }))],
      // A snapshot lacking one of the record's own keys (e.g. a future shape without `createdAt`) is retained, never assumed unstarted.
      ['missing-key', jsonl(Object.fromEntries(Object.entries(lending('missing-key')).filter(([key]) => key !== 'createdAt')))],
      ['wrong-protocol', jsonl(lending('wrong-protocol', { protocol: 'aave-v3' }))],
      ['null-protocol', jsonl(lending('null-protocol', { protocol: null }))],
      ['wrong-id', jsonl(lending('wrong-id', { id: 'another-run' }))],
      ['wrong-owner', jsonl(lending('wrong-owner', { review: { ...lending('wrong-owner').review as Line, owner: OTHER } }))],
      ['observed-status', jsonl(lending('observed-status')), { needsObservation: true }],
      ['evidenced-status', jsonl(lending('evidenced-status')), { hasEvidence: true }],
      ['not-json', bytes('{"format":"gryloo.solana-lending-run.v1"\n')],
    ];
    for (const [id, content, projection] of cases) { if (projection) projections.set(id, projection); await s.create(id + '.jsonl', content); }
    // A Jupiter Lend run lives in its own flow namespace; the predicate is the same.
    await j.create('jlend-unstarted.jsonl', jsonl(lending('jlend-unstarted', { protocol: 'jupiter-lend', operation: 'withdraw' })));
    await other.create('foreign.jsonl', jsonl(lending('foreign')));

    // Before 0039 (schema 38, exactly 0031's predicate) no lending run is deletable: the explicit, fail-safe refusal of today.
    for (const [id] of cases) expect(await purge(t, id), id).toEqual({ ok: false, code: 'RUN_DELETE_REFUSED' });
    expect(await purge(t, 'jlend-unstarted')).toEqual({ ok: false, code: 'RUN_DELETE_REFUSED' });
    expect(await migrate(t.db, [...chain, m39])).toEqual([39]);

    const deletable = new Set(['unstarted', 'public-read-only']);
    for (const [id] of cases) {
      const result = await purge(t, id);
      if (deletable.has(id)) expect(result, id).toMatchObject({ ok: true, disposition: 'DELETED' });
      else expect(result, id).toEqual({ ok: false, code: 'RUN_DELETE_REFUSED' });
    }
    expect(await purge(t, 'jlend-unstarted')).toMatchObject({ ok: true, disposition: 'DELETED' });
    // Tenant isolation and owner verification: a caller-supplied id never reaches another tenant's or owner's run.
    expect(await purge(t, 'foreign', OWNER, 'default')).toEqual({ ok: false, code: 'RUN_NOT_FOUND' });
    expect(await purge(t, 'foreign', OTHER, 'tenant-b')).toEqual({ ok: false, code: 'RUN_NOT_FOUND' });
    expect(await purge(t, 'kept', OTHER)).toEqual({ ok: false, code: 'RUN_NOT_FOUND' });
    // Idempotent: the tombstone answers DELETED again; the identity can never be recreated, even by a stale writer.
    expect(await purge(t, 'unstarted')).toEqual({ ok: true, disposition: 'DELETED' });
    await expect(s.create('unstarted.jsonl', jsonl(lending('unstarted')))).rejects.toThrow('EXECUTION_DELETED');
    expect((await t.db.query(`SELECT run_id FROM execution_purge_audit ORDER BY run_id`)).rows)
      .toEqual([{ run_id: 'jlend-unstarted' }, { run_id: 'public-read-only' }, { run_id: 'unstarted' }]);
    // The immutable audit and append-only protections are untouched.
    await expect(t.db.query(`DELETE FROM execution_purge_audit`)).rejects.toThrow('APPEND_ONLY_VIOLATION');
    await expect(t.db.query(`DELETE FROM execution_log_segments WHERE name = 'reconciled.jsonl'`)).rejects.toThrow('APPEND_ONLY_VIOLATION');
    expect((await t.db.query(`SELECT count(*)::int AS n FROM execution_runs`)).rows).toEqual([{ n: cases.length - 2 + 1 }]);
  });

  it('decides every other format exactly as before: transfer, position and legacy simulations stay deletable, their started runs stay kept', async () => {
    const { t, chain, m39 } = await schema38();
    const s = store(t, 'default', new Map([['transfer-authorized', { status: 'AUTHORIZED' }]]), 'solana-transfer');
    const transfer = (id: string, patch: Line = {}): Line => ({ format: 'gryloo.solana-transfer-run.v1', id, review: { owner: OWNER, commitment: COMMITMENT },
      provenance: 'MOCKED', authorization: null, attempt: null, journal: journal(id), verdict: 'PENDING', ownerInitiated: false, ...patch });
    const position = (id: string, patch: Line = {}): Line => ({ format: 'flofi.uniswap-position-run.v1', id, provenance: 'MOCKED', workflow: { workflowId: 'wf-' + id },
      owner: OWNER, request: { operation: 'EXIT' }, review: { owner: OWNER }, authorization: null, attempts: [], result: null, evidence: null, verdict: 'PENDING',
      error: null, ...patch });
    const records: Array<[string, Line[]]> = [
      ['transfer-unstarted', [transfer('transfer-unstarted')]],
      ['transfer-authorized', [transfer('transfer-authorized'), transfer('transfer-authorized', { authorization: COMMITMENT })]],
      ['position-unstarted', [position('position-unstarted')]],
      ['position-authorized', [position('position-authorized', { authorization: COMMITMENT })]],
      ['legacy-unstarted', [{ quote: { executionId: 'legacy-unstarted', ownerReview: { account: OWNER } }, workflow: { workflowId: 'wf' }, reviewedManifestHash: null,
        attempts: [], outcome: null }]],
      // A lending-shaped record under another format name is not a lending run.
      ['lending-misnamed', [lending('lending-misnamed', { format: 'gryloo.solana-lending-run.v2' })]],
    ];
    for (const [id, lines] of records) await s.create(id + '.jsonl', jsonl(...lines));
    // The predicate's answer for each snapshot, before and after 0039, is identical for every non-lending format.
    const answers = async () => Object.fromEntries(await Promise.all(records.map(async ([id, lines]) => [id, await Promise.all(lines.map(async line =>
      (await t.db.query<{ ok: boolean }>('SELECT disposable_execution_snapshot($1::jsonb,$2,$3) AS ok', [JSON.stringify(line), id, OWNER])).rows[0]!.ok))])));
    const before = await answers();
    expect(before).toEqual({ 'transfer-unstarted': [true], 'transfer-authorized': [true, false], 'position-unstarted': [true], 'position-authorized': [false],
      'legacy-unstarted': [true], 'lending-misnamed': [false] });
    expect(await migrate(t.db, [...chain, m39])).toEqual([39]);
    expect(await answers()).toEqual(before);
    for (const id of ['transfer-unstarted', 'position-unstarted', 'legacy-unstarted']) expect(await purge(t, id), id).toMatchObject({ ok: true, disposition: 'DELETED' });
    for (const id of ['transfer-authorized', 'position-authorized', 'lending-misnamed']) expect(await purge(t, id), id).toEqual({ ok: false, code: 'RUN_DELETE_REFUSED' });
    // An EVM-owned record never matches a Solana owner, and vice versa.
    expect((await t.db.query<{ ok: boolean }>('SELECT disposable_execution_snapshot($1::jsonb,$2,$3) AS ok', [JSON.stringify(lending('x')), 'x', EVM_OWNER])).rows[0]!.ok).toBe(false);
  });

  it('keeps recovery obligations: a live lease, an INTENT log naming the run or a queued work item refuses deletion', async () => {
    const { t, chain, m39 } = await schema38();
    expect(await migrate(t.db, [...chain, m39])).toEqual([39]);
    const s = store(t, 'default', new Map());
    for (const id of ['leased', 'claimed', 'queued']) await s.create(id + '.jsonl', jsonl(lending(id)));
    await t.db.query(`INSERT INTO execution_leases (tenant_id, namespace, lease_key, owner_id, fence, acquired_at, expires_at) VALUES ('default', 'kamino-lending', 'leased', 'h', 1, now(), now() + interval '1 hour')`);
    // An INTENT log naming the run (0016's rule, unchanged). The coordinator's own transaction claims are written only by `begin`, after the
    // authorization an earlier snapshot already records, so a claimed lending run is refused by the predicate in any case.
    await s.create('b'.repeat(64) + '.kamino-intent', bytes(JSON.stringify({ runId: 'claimed' }) + '\n'));
    await t.db.query(`INSERT INTO work_items (tenant_id, kind, run_id, payload, dedupe_key, state, available_at) VALUES ('default', 'reconcile', 'queued', '{}'::jsonb, 'reconcile:queued', 'READY', now())`);
    for (const id of ['leased', 'claimed', 'queued']) expect(await purge(t, id), id).toEqual({ ok: false, code: 'RUN_DELETE_REFUSED' });
  });

  it('a failing 0039 rolls back completely; the documented emergency reversal restores the exact schema-38 catalog and the previous certificate', async () => {
    const { t, chain, m39 } = await schema38();
    const before = await catalog(t.db);
    const broken = m39.sql + '\nSELECT 1/0;';
    await expect(migrate(t.db, [...chain, { ...m39, sql: broken, sha256: sha(broken) }])).rejects.toThrow();
    expect((await t.db.query('SELECT max(version) AS version FROM schema_migrations')).rows).toEqual([{ version: 38 }]);
    expect(await catalog(t.db)).toEqual(before);
    // A lock 0039 cannot take within its timeout rolls back too (the predicate is held by an open DDL transaction elsewhere).
    const blocker = t.open(1);
    await blocker.query('BEGIN');
    await blocker.query(`ALTER FUNCTION disposable_execution_snapshot(jsonb,text,text) IMMUTABLE`);
    await expect(migrate(t.db, [...chain, m39])).rejects.toThrow(/lock timeout|canceling statement/);
    await blocker.query('ROLLBACK');
    expect((await t.db.query('SELECT max(version) AS version FROM schema_migrations')).rows).toEqual([{ version: 38 }]);

    expect(await migrate(t.db, [...chain, m39])).toEqual([39]);
    const s = store(t, 'default', new Map());
    await s.create('deleted.jsonl', jsonl(lending('deleted')));
    await s.create('kept.jsonl', jsonl(lending('kept')));
    expect(await purge(t, 'deleted')).toMatchObject({ ok: true, disposition: 'DELETED' });
    const reversal = await readFile(new URL('../../../docs/deploy/RELEASE-LENDING-PURGE-0039.reversal.sql', import.meta.url), 'utf8');
    // The reversal restores 0031's predicate byte for byte (the certified 0031 file is its source) and names 0039's exact identity.
    expect(fn(reversal)).toBe(fn((await forward(31)).sql));
    expect(reversal.match(new RegExp(SHA_0039, 'g'))).toHaveLength(2);
    await t.db.query(reversal);
    expect(await catalog(t.db)).toEqual(before);
    expect((await t.db.query('SELECT max(version) AS version FROM schema_migrations')).rows).toEqual([{ version: 38 }]);
    // The build before this one (certificate through 0038) serves the database again; the deleted run stays deleted; the kept run is refused again.
    expect(await assertSchemaCompatible(t.db, V28, [PREVIOUS])).toMatchObject({ version: 38, application: 28 });
    await expect(s.create('deleted.jsonl', jsonl(lending('deleted')))).rejects.toThrow('EXECUTION_DELETED');
    expect(await purge(t, 'kept')).toEqual({ ok: false, code: 'RUN_DELETE_REFUSED' });
    // The reversal refuses to run anywhere 0039 is not the newest migration.
    await expect(t.db.query(reversal)).rejects.toThrow('NOT_CERTIFIED_0039_HEAD');
  });
});

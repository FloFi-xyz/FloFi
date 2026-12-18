// SPDX-License-Identifier: AGPL-3.0-only
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, forwardMigrationSqlUrl, loadMigrations, migrate } from '@defi-workflow-engine/cloud-runtime';
import { createTestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { collect, PRESENCE_MS } from './product-analytics';

it('observes Mainnet transitions only after consent for the signed-in linked account while the page is present, never treating pending as completed', async () => {
  const t = await createTestDatabase({ migrated: false });
  try {
    const { db } = t;
    const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
    const forward = await Promise.all(certificate.migrations.map(async m => ({ ...m, sql: await readFile(forwardMigrationSqlUrl(m), 'utf8') })));
    await migrate(db, [...await loadMigrations(), ...forward]);
    const now = Date.parse('2026-12-01T10:00:00Z'), owner = '0x' + 'ab'.repeat(20);
    const session = { accountId: 'acct_' + 'a'.repeat(32), method: 'email' as const, authenticatedAt: now / 1000,
      sessionId: 'a'.repeat(32), expiresAt: now / 1000 + 3600 };
    await db.query("INSERT INTO flofi_accounts (tenant_id, account_id) VALUES ('default', $1)", [session.accountId]);
    await db.query(`INSERT INTO flofi_account_wallets (tenant_id, account_id, ecosystem, address, origin, provider, provider_name, export, label, created_at)
      VALUES ('default', $1, 'EVM', $2, 'EXTERNAL', 'external', 'External', 'NONE', 'fixture', $3)`, [session.accountId, owner, new Date(now - 30000)]);
    for (const id of ['pending','done','different','old','rejected','swap']) {
      // 'rejected' is created while this browser was away (another browser of the same account): never claimed.
      const at = id === 'old' ? now - 10000 : id === 'rejected' ? now + 400000 : now + 1000;
      await db.query("INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', $1)", [id]);
      await db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256)
        VALUES ('default','base-swap',$1,'RUN',1,1,2,$2)`, [id, 'b'.repeat(64)]);
      await db.query(`INSERT INTO execution_runs (tenant_id, run_id, namespace, log_name, workflow_id, flow, status, provenance, owner_account,
        needs_observation, has_evidence, log_version, created_at, updated_at)
        VALUES ('default',$1,'base-swap',$1,$1,'base-swap',$2,'PUBLIC_MAINNET',$3,$4,$5,1,$6,$7)`,
      [id, id === 'pending' ? 'PENDING' : 'RECONCILED', id === 'different' ? '0x' + 'cd'.repeat(20) : owner,
        id === 'pending', id !== 'pending', new Date(at), new Date(at + 3000)]);
      await db.query(`INSERT INTO execution_origins (tenant_id,run_id,origin,basis,evidence)
        VALUES ('default',$1,'web_chat','CREATION','WEB_CHAT')`, [id]);
      if (id === 'swap') {
        await db.query(`INSERT INTO execution_attempts (tenant_id, attempt_id, run_id, step, state, transaction_hash, reconciled, created_at, updated_at)
          VALUES ('default','swap.attempt','swap','MAIN','CONFIRMED',$1,true,$2,$3)`,
          ['0x' + '1'.repeat(64), new Date(at + 1000), new Date(at + 2000)]);
        continue;
      }
      for (const [seq, state] of ['SIMULATED','AUTHORIZED','PENDING'].entries()) {
        await db.query(`INSERT INTO journal_entries (tenant_id,run_id,sequence,entry_hash,level,entity_id,to_state,recorded_at)
          VALUES ('default',$1,$2,$3,$4,$1,$5,$6)`, [id, seq, '0x' + 'b'.repeat(64), seq === 2 ? 'attempt' : 'workflow', state, new Date(at + seq * 1000)]);
      }
    }
    // Overlapping observations may resend a stage with the same deterministic uuid (PostHog deduplicates it): count distinct events.
    const seen = new Map<string, string>();
    const events = { filter: (match: (event: string) => boolean) => [...seen.values()].filter(match) };
    const ordered: string[] = [];
    const send = async (_url: unknown, init?: RequestInit) => {
      for (const event of JSON.parse(String(init?.body)).batch) {
        if (!seen.has(event.uuid)) ordered.push(event.event);
        seen.set(event.uuid, event.event);
      }
      return new Response();
    };
    let proof: string | undefined;
    const sync = async (cookie: string | undefined, at: number) => {
      const next = await collect({ secret: 'a'.repeat(32), token: 'test', host: 'https://example.invalid' },
        { db, tenantId: 'default' }, session, 'grant', cookie, { source: 'Direct' }, at, send, true, proof);
      proof = next!.proof ?? undefined;
      return next!.cursor;
    };
    const cursor = await sync(undefined, now);
    expect(ordered).toEqual(['site_visited', 'account_connected']);
    const present = await sync(cursor, now + 10000);
    // Claimed: pending, done and swap (owned, web, created while present). Never 'different' (another owner) or 'old' (before consent).
    expect(proof?.split('~')[0]?.split(',').map(entry => entry.split(':')[0]).sort()).toEqual(['done', 'pending', 'swap']);
    expect(events.filter(e => e === 'workflow_completed')).toHaveLength(2);
    for (const stage of ['simulated','authorized','submitted']) expect(events.filter(e => e === 'workflow_' + stage)).toHaveLength(3);
    // After an absence longer than the presence window, 'rejected' is neither claimed nor reported.
    await sync(present, now + 10000 + PRESENCE_MS + 400000);
    expect(proof?.split('~')[0]?.split(',').map(entry => entry.split(':')[0])).not.toContain('rejected');
    expect(events.filter(e => e === 'workflow_simulated')).toHaveLength(3);
    // A later projection write moves updated_at; the completion was already reported and is never sent again.
    const before = ordered.length;
    await db.query("UPDATE execution_runs SET updated_at = $1 WHERE tenant_id = 'default' AND run_id = 'done'", [new Date(now + 10000 + PRESENCE_MS + 450000)]);
    await sync(await sync(present, now + 10000 + PRESENCE_MS + 400000), now + 10000 + PRESENCE_MS + 460000);
    expect(ordered.slice(before)).not.toContain('workflow_completed');
  } finally { await t.drop(); }
});

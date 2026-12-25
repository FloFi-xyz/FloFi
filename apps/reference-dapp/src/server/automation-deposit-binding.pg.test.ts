// SPDX-License-Identifier: AGPL-3.0-only
/**
 * KAN-114 on a disposable loopback PostgreSQL: the approval of one due deposit is one deposit. Its run is bound before the wallet is asked, and another one only while nothing was deposited by the runs
 * before it and nothing of them may still land. Every week's deposit has the same owner and workflow, so no run is ever told apart by those. The runs are written as records; nothing is signed.
 */
import { createLogger, createPostgresWorkQueue } from '@defi-workflow-engine/cloud-runtime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { automationHarness, OWNER_A, OWNER_B, weeklyDca } from '../automations/automation.test-harness.ts';
import { dispatchAutomations } from '../automations/dispatch.ts';
import { composeStrategy } from '../engine/strategy-engine';
import { applyApproval, claimApproval, createPgHandoffStore } from '../platform/index.ts';
import { bindDepositRun } from './automation-operation';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE automation_notifications, automation_evaluations, automation_occurrences, automation_rules, work_items, mcp_handoffs, mcp_rate_limits, execution_logs, execution_runs CASCADE'); });

const strategy = (amount = '100') => { const composed = composeStrategy({ version: 1, action: 'supply', network: 'base', asset: 'USDC', amount, beneficiary: OWNER_A.address }); if (!composed.ok) throw new Error(composed.code); return composed.workflow; };
const principal = { namespace: 'eip155' as const, address: OWNER_A.address }, WEEKS = ['2026-10-09T14:30:20Z', '2026-10-16T14:30:20Z'] as const;
const step = (name: 'APPROVAL' | 'SUPPLY', state: string, more: Record<string, unknown> = {}) => ({ step: name, state, reconciled: false, transaction: {}, ...more });
const run = (n: number) => `baave-${String(n).repeat(32)}`;
/** The record of a run as the lending service stores it: its Review and its requests. */
async function stored(id: string, at: string, record: Record<string, unknown> = {}, workflow: unknown = strategy(), owner = OWNER_A.address) {
  const name = `${id}.jsonl`, hash = 'b'.repeat(64), seq = Number((await t.db.query<{ n: string }>(`SELECT count(*)::text AS n FROM execution_log_segments WHERE name = $1`, [name])).rows[0]!.n);
  const bytes = Buffer.from(JSON.stringify({ id, review: { account: owner, workflow, expiresAt: new Date(Date.parse(at) + 120_000).toISOString() }, attempts: [], ...record }) + '\n');
  await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ('default', 'wf-1') ON CONFLICT DO NOTHING`);
  await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ('default', 'base-aave', $1, 'RUN', 1, 1, 2, $2) ON CONFLICT DO NOTHING`, [name, hash]);
  await t.db.query(`INSERT INTO execution_log_segments (tenant_id, namespace, name, seq, bytes, segment_sha256, content_sha256) VALUES ('default', 'base-aave', $1, $2, $3, $4, $4)`, [name, seq, bytes, hash]);
  await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, namespace, log_name, workflow_id, flow, status, provenance, owner_account, needs_observation, has_evidence, log_version, created_at)
    VALUES ('default', $1, 'base-aave', $2, 'wf-1', 'base-aave', 'PENDING', 'PUBLIC_MAINNET', $3, false, false, 1, $4) ON CONFLICT (tenant_id, run_id) DO NOTHING`, [id, name, owner, at]);
}
/** The rule of the owner's example, each of its slots opened, claimed and applied by its owner. */
async function applied() {
  const h = automationHarness(t.db, { mainnetNetworks: ['base'], reserves: async () => ({ state: 'OPEN' }) }), wallet = [{ namespace: OWNER_A.namespace, address: OWNER_A.address }], ids: string[] = [];
  await h.service().create(OWNER_A, weeklyDca({ name: 'Friday deposit', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'UTC' }, action: { kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount: '100' },
    limits: { maxAmountPerExecution: '100', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } }));
  for (const at of WEEKS) {
    h.set(at); await dispatchAutomations(h.rt(t.db), createPostgresWorkQueue({ db: t.db, ownerId: 'w', tenantId: 'default' }), createLogger({ service: 'test', sink: () => undefined }), 'w');
    const [due] = (await h.service().overview(OWNER_A)).pending, { approvalUrl } = await h.service().open(OWNER_A, due!.occurrenceId), secret = decodeURIComponent(new URL(approvalUrl).hash.slice(1));
    const { view } = await claimApproval(h.surface(), secret, wallet, false, h.now()); await applyApproval(h.surface(), secret, wallet, strategy(), h.now()); ids.push(view.approvalId);
  }
  return ids as [string, string];
}
const bind = (approvalId: string, id: string, now = Date.parse(WEEKS[1]) + 1_000, who = principal) => bindDepositRun(t.db, 'default', who, approvalId, id, now).then(() => 'BOUND', (cause: Error) => cause.message);
const bound = async (approvalId: string) => (await createPgHandoffStore(t.db, 'default').forClaimant(approvalId, principal))!.runIds;

describe('the deposit of one approval', () => {
  it('is bound before the wallet is asked, is the same run for its approval and its deposit, and belongs to one week only', async () => {
    const [first, second] = await applied();
    const then = Date.parse(WEEKS[0]) + 1_000; await stored(run(1), WEEKS[0]); expect(await bind(first, run(1), then)).toBe('BOUND'); await stored(run(1), WEEKS[0], { attempts: [step('APPROVAL', 'CONFIRMED', { reconciled: true })] });
    // What was begun can still finish, also after its slot ended; nothing else is begun for that slot.
    expect(await bind(first, run(1))).toBe('BOUND'); await stored(run(3), WEEKS[0]); expect(await bind(first, run(3))).toBe('AUTOMATION_OCCURRENCE_NOT_OPEN');
    // The same owner, workflow and amount: the week it was bound to is its own.
    await stored(run(2), WEEKS[1]); expect(await bind(second, run(1))).not.toBe('BOUND'); expect(await bind(second, run(2))).toBe('BOUND');
    expect([await bound(first), await bound(second)]).toEqual([[run(1)], [run(2)]]);
  });
  it('is not made twice: a second run is refused once one deposited, is in the wallet, or has an unknown outcome', async () => {
    for (const attempt of [step('SUPPLY', 'CONFIRMED', { reconciled: true, transactionHash: '0x1' }), step('SUPPLY', 'SUBMITTING'), step('SUPPLY', 'SUBMISSION_RESULT_UNKNOWN'), step('SUPPLY', 'PENDING', { transactionHash: '0x1' }), step('SUPPLY', 'PREPARED')]) {
      const code = attempt.state === 'CONFIRMED' ? 'AUTOMATION_DEPOSIT_ALREADY_MADE' : 'AUTOMATION_DEPOSIT_NOT_FINAL';
      await t.db.query('TRUNCATE automation_rules, automation_occurrences, mcp_handoffs, mcp_rate_limits, execution_logs, execution_runs CASCADE');
      const [, second] = await applied(); await stored(run(1), WEEKS[1]); expect(await bind(second, run(1))).toBe('BOUND'); await stored(run(1), WEEKS[1], { attempts: [attempt] }); await stored(run(2), WEEKS[1]);
      expect(await bind(second, run(2)), attempt.state).toBe(code); expect(await bound(second)).toEqual([run(1)]);
    }
    // Another page saying that the wallet never got the request is no proof that it did not.
    await stored(run(1), WEEKS[1], { notSubmitted: true, walletDiagnostic: { invoked: false, transaction: null }, attempts: [step('SUPPLY', 'NOT_FOUND')] }); const [approvalId] = (await t.db.query<{ handoff_id: string }>('SELECT handoff_id FROM mcp_handoffs WHERE cardinality(run_ids) = 1')).rows.map(row => row.handoff_id);
    expect(await bind(approvalId!, run(2))).toBe('AUTOMATION_DEPOSIT_NOT_FINAL');
  });
  it('can be tried again after the wallet refused it, the network reverted it, or only its token approval was made', async () => {
    const over = [{ attempts: [step('APPROVAL', 'CONFIRMED', { reconciled: true, transactionHash: '0x1' })] }, { notSubmitted: true, walletDiagnostic: { invoked: true, rejectionCode: 4001 }, attempts: [step('SUPPLY', 'NOT_FOUND')] },
      { notSubmitted: true, walletDiagnostic: { invoked: false, transaction: { to: '0x1' } }, attempts: [step('SUPPLY', 'NOT_FOUND')] },
      { attempts: [step('SUPPLY', 'REVERTED', { transactionHash: '0x1', receipt: { from: OWNER_A.address } })] }, { attempts: [step('SUPPLY', 'CANCELLED')] }];
    const [, second] = await applied();
    for (const [i, record] of over.entries()) { await stored(run(i + 1), WEEKS[1]); expect(await bind(second, run(i + 1))).toBe('BOUND'); await stored(run(i + 1), WEEKS[1], record); }
    await stored(run(6), WEEKS[1]); expect(await bind(second, run(6))).toBe('BOUND'); expect(await bound(second)).toEqual([1, 2, 3, 4, 5, 6].map(run));
  });
  it('is not begun once its rule was paused or archived', async () => {
    const [, second] = await applied(); await stored(run(1), WEEKS[1]);
    for (const [state, code] of [['PAUSED', 'AUTOMATION_PAUSED'], ['ARCHIVED', 'AUTOMATION_ARCHIVED']] as const) { await t.db.query('UPDATE automation_rules SET state = $1, next_evaluation_at = NULL', [state]); expect(await bind(second, run(1))).toBe(code); }
    expect(await bound(second)).toEqual([]);
  });
  it('a proposal of an assistant for the same deposit does not keep the automation from binding its own run', async () => {
    const [, second] = await applied(); await stored(run(1), WEEKS[1]);
    // Who asked for a proposal never changes: this row stands for one that an assistant made of the same deposit.
    await t.db.query('ALTER TABLE mcp_handoffs DISABLE TRIGGER USER'); await t.db.query(`UPDATE mcp_handoffs SET requester_kind = 'CHANNEL_CONVERSATION', run_ids = ARRAY[$2::text] WHERE handoff_id <> $1`, [second, run(1)]);
    await t.db.query('ALTER TABLE mcp_handoffs ENABLE TRIGGER USER'); expect(await bind(second, run(1))).toBe('BOUND');
  });
  it('takes no run of another wallet, of another deposit or from before its approval, and answers nobody else', async () => {
    const [, second] = await applied();
    await stored(run(1), WEEKS[1], {}, strategy('200')); await stored(run(2), WEEKS[1], {}, strategy(), OWNER_B.address); await stored(run(3), WEEKS[0]);
    for (const id of [run(1), run(2), run(3), run(4)]) expect(await bind(second, id), id).toBe('HANDOFF_WORKFLOW_MISMATCH');
    await stored(run(5), WEEKS[1]); expect(await bind(second, run(5), undefined, { namespace: 'eip155', address: OWNER_B.address })).toBe('HANDOFF_WORKFLOW_MISMATCH'); expect(await bound(second)).toEqual([]);
  });
});

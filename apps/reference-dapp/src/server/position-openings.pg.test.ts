// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P05) on a disposable loopback PostgreSQL: what opened a position, from its owner's own runs and nobody else's. Records are written as their flows write them. */
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY as ORCA } from '@defi-workflow-engine/action-registry';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness.ts';
import { openingsOf, readOpening } from './position-openings.ts';

const OWNER = '0x' + 'a1'.repeat(20), OTHER = '0x' + 'b2'.repeat(20), SOL_OWNER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', MINT = 'Ob1111111111111111111111111111111111111111';
const WETH = '0x4200000000000000000000000000000000000006', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', AT = '2026-12-01T10:00:00.000Z';
const uniswap = (patch: object = {}) => ({ format: 'flofi.uniswap-liquidity-run.v1', owner: OWNER, verdict: 'RECONCILED', error: null, evidence: { observedAt: AT }, review: { chainId: 8453, observedAt: AT, token0: { address: WETH }, token1: { address: USDC } },
  position: { tokenId: '812345', owner: OWNER, liquidity: '77', amount0: '1000', amount1: '3000' }, ...patch });
const orca = (patch: object = {}) => ({ format: 'gryloo.orca-liquidity-run.v1', operation: 'OPEN', verdict: 'RECONCILED', error: null, evidence: {}, positionMint: MINT, review: { owner: SOL_OWNER, chain: ORCA.chain, observedAt: AT, operationPlan: { liquidityDelta: '55' } },
  observations: [{ verdict: 'PENDING' }, { verdict: 'RECONCILED', transactionFailed: false, effects: { depositedA: '10', depositedB: '20' } }], ...patch });
let t: TestDatabase, made = 0;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('TRUNCATE execution_runs, execution_logs CASCADE'); });
async function run(record: object, over: { readonly owner?: string; readonly flow?: string; readonly tenantId?: string } = {}) {
  const { owner = OWNER, flow = 'base-liquidity', tenantId = 'default' } = over, runId = `balp-${(made++).toString(16).padStart(32, '0')}`, bytes = Buffer.from(`${JSON.stringify(record)}\n`);
  await t.db.query('INSERT INTO tenants (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING', [tenantId]); await t.db.query(`INSERT INTO workflows (tenant_id, workflow_id) VALUES ($1, 'w') ON CONFLICT DO NOTHING`, [tenantId]);
  await t.db.query(`INSERT INTO execution_logs (tenant_id, namespace, name, kind, version, segment_count, byte_length, content_sha256) VALUES ($1, $2, $3, 'RUN', 1, 1, $4, repeat('0', 64))`, [tenantId, flow, `${runId}.jsonl`, bytes.length]);
  await t.db.query(`INSERT INTO execution_log_segments (tenant_id, namespace, name, seq, bytes, segment_sha256, content_sha256) VALUES ($1, $2, $3, 1, $4, repeat('0', 64), repeat('0', 64))`, [tenantId, flow, `${runId}.jsonl`, bytes]);
  await t.db.query(`INSERT INTO execution_runs (tenant_id, run_id, workflow_id, flow, namespace, log_name, log_version, status, provenance, owner_account, needs_observation, attention_required, has_evidence, created_at, updated_at)
    VALUES ($1, $2, 'w', $3, $3, $2 || '.jsonl', 1, 'RECONCILED', 'PUBLIC_MAINNET', $4, false, false, true, now(), now())`, [tenantId, runId, flow, owner]);
}

describe('what opened a position', () => {
  it('is the exact amounts of the run that reconciled it, under the id a portfolio gives the position', async () => {
    await run(uniswap()); await run(orca(), { owner: SOL_OWNER, flow: 'orca-liquidity-mainnet' });
    expect(await openingsOf(t.db, 'default', { namespace: 'eip155', address: OWNER })).toEqual({ ok: true, byPosition: new Map([['eip155:8453:Uniswap V3:812345', { liquidity: '77', amounts: ['1000', '3000'], tokens: [WETH, USDC], openedAt: AT }]]) });
    expect(await openingsOf(t.db, 'default', { namespace: 'solana', address: SOL_OWNER })).toEqual({ ok: true, byPosition: new Map([[`${ORCA.chain}:Orca Whirlpools:${MINT}`, { liquidity: '55', amounts: ['10', '20'], tokens: [ORCA.pool.tokenMintA, ORCA.pool.tokenMintB], openedAt: AT }]]) });
  });
  it('is never another owner\'s, another tenant\'s, or of a flow that opens nothing; a store that does not answer is not an empty one', async () => {
    await run(uniswap(), { owner: OTHER }); await run(uniswap(), { tenantId: 'other' }); await run(uniswap(), { flow: 'base-swap' }); await run(uniswap({ owner: OTHER }));
    expect(await openingsOf(t.db, 'default', { namespace: 'eip155', address: OWNER })).toEqual({ ok: true, byPosition: new Map() });
    expect(await openingsOf({ query: async () => { throw new Error('down'); } }, 'default', { namespace: 'eip155', address: OWNER })).toEqual({ ok: false, code: 'OPENINGS_UNAVAILABLE' });
  });
  it('is nothing at all when a record does not prove all of it', () => {
    for (const patch of [{ verdict: 'DIVERGENT' }, { error: 'X' }, { evidence: null }, { position: null }, { review: { chainId: 8453 } }, { position: { ...uniswap().position, amount0: 1000 } }, { position: { ...uniswap().position, owner: OTHER } }]) expect(readOpening(uniswap(patch), OWNER)).toBeNull();
    for (const patch of [{ operation: 'EXIT' }, { observations: [] }, { observations: [{ verdict: 'RECONCILED', transactionFailed: true, effects: { depositedA: '10', depositedB: '20' } }] }, { review: { ...orca().review, chain: 'solana:other' } }]) expect(readOpening(orca(patch), SOL_OWNER)).toBeNull();
  });
});

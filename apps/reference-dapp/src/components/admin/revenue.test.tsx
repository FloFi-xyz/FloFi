// SPDX-License-Identifier: AGPL-3.0-only
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, SHIPPED_MIGRATIONS, type Database } from '@defi-workflow-engine/cloud-runtime';
import { analyticsRange } from '../../admin/analytics/workflows';
import { readFinopsReport } from '../../admin/finops/report';
import { loadFeeTotals } from '../../platform-fee/ledger';
import { PLATFORM_FEE_PERCENT_LABEL } from '../../platform-fee/policy';
import { FeeKpi, Revenue } from './revenue';

vi.mock('../../admin/finops/report', () => ({ readFinopsReport: vi.fn(async () => ({ metrics: { overall: { quality: 'PARTIAL', amount: '0.12' } } })) }));

const now = new Date('2026-12-17T17:00:00Z');
const range = analyticsRange({ range: 'custom', from: '2026-12-01', to: '2026-12-16' }, now);
const eth = { chainId: 'eip155:1', address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', decimals: 18 };
const base = { ...eth, chainId: 'eip155:8453' };
const rows = [
  { state: 'COLLECTED', origin: 'web_chat', lines: [], collection: { transactions: [{ ...eth, amount: '1000000000000000001' }, { ...base, amount: '15' }] } },
  { state: 'COLLECTED', origin: null, lines: [], collection: { transactions: [{ ...eth, amount: '2' }] } },
  { state: 'DUE', origin: 'web_chat', lines: [{ ...eth, fee: '123' }] },
  { state: 'COLLECTION_FAILED', origin: 'web_chat', lines: [], collection: { attention: true, transactions: [{ ...eth, amount: '456' }] } },
];
/** A settled automatic swap (`delegation/automation-wallet-driver.ts`): its fee is in the step's own evidence, in another table. */
const swap = (amount: string) => ({ reconciliation: { evidence: { platformFee: { chain: base.chainId, address: base.address, decimals: 18, amount, policyId: 'p', treasury: '0x' + '5'.repeat(40), transactionHash: '0x' + 'e'.repeat(64), verified: true } } } });
function fixtures(fail = false, automatic: readonly unknown[] = []) {
  const query = vi.fn(async (sql: string, values: readonly unknown[] = []) => {
    if (sql.includes('schema_migrations')) return { rows: [...SHIPPED_MIGRATIONS, ...CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations)].filter(m => m.version === values[0]) };
    if (fail) throw new Error('unavailable');
    if (sql.includes('FROM delegated_execution_steps')) return { rows: automatic };
    return { rows };
  });
  const db = { query, transaction: async <T,>(read: (tx: Database) => Promise<T>) => read(db) } as unknown as Database;
  return { host: { db, tenantId: 'isolated' }, environment: 'MAINNET', now, range, language: 'EN' } as const;
}

describe('Admin revenue', () => {
  it('counts runs once and credits only verified collections by exact network, asset and channel', async () => {
    const { host } = fixtures();
    const fees = await loadFeeTotals(host.db, host.tenantId, range, 'MAINNET');
    expect(host.db.query).toHaveBeenCalledWith(expect.stringContaining('FROM platform_fee_ledger'), ['isolated', range.from, range.to, 'MAINNET']);
    expect(fees.byState.COLLECTED).toBe(2);
    expect(fees.collectedByAsset).toEqual([{ ...eth, fee: '1000000000000000003' }, { ...base, fee: '15' }]);
    expect(fees.collectedByOriginAsset).toEqual([{ ...eth, fee: '1000000000000000001', origin: 'web_chat' },
      { ...base, fee: '15', origin: 'web_chat' }, { ...eth, fee: '2', origin: 'unrecorded' }]);
    expect(fees.attentionByAsset).toEqual([{ ...eth, fee: '456' }]);
    expect(fees.dueByAsset).toEqual([{ ...eth, fee: '123', executions: 1 }]);
  });

  it('adds the fee of settled automatic swaps to the same asset, once, under their own origin', async () => {
    const props = fixtures(false, [swap('7'), swap('8')]), fees = await loadFeeTotals(props.host.db, props.host.tenantId, range, 'MAINNET');
    expect(props.host.db.query).toHaveBeenCalledWith(expect.stringContaining('FROM delegated_execution_steps'), ['isolated', range.from, range.to, false]);
    expect(fees.byState.COLLECTED).toBe(4); expect(fees.byOrigin.automation).toBe(2);
    expect(fees.collectedByAsset).toEqual([{ ...eth, fee: '1000000000000000003' }, { ...base, fee: '30' }]);
    expect(fees.collectedByOriginAsset).toContainEqual({ ...base, fee: '15', origin: 'automation' });
    expect(renderToStaticMarkup(await Revenue(props))).toContain('0.00000000000000003');
    await expect(loadFeeTotals(fixtures(false, [{ reconciliation: {} }]).host.db, 'isolated', range, 'MAINNET')).rejects.toThrow('PLATFORM_FEE_EVIDENCE_INVALID');
  });

  it('renders exact units, policy, channel and partial FinOps coverage for matching dates', async () => {
    const props = fixtures();
    const html = renderToStaticMarkup(await Revenue(props));
    expect(readFinopsReport).toHaveBeenCalledWith(props.host, { from: '2026-12-01', to: '2026-12-17' }, now);
    for (const label of ['1.000000000000000003', '0.000000000000000015', 'Unknown origin', 'Partial coverage', PLATFORM_FEE_PERCENT_LABEL, 'Bitcoin', '/admin/finops']) expect(html).toContain(label);
  });

  it('never substitutes zero for unavailable ledger data', async () => {
    expect(renderToStaticMarkup(await FeeKpi(fixtures(true)))).toContain('Unavailable');
  });
});

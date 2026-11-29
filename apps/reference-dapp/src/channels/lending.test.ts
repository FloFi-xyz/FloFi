// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Telegram wiring of the read-only lending reads. Positions are read only for a Solana wallet linked to
 * the conversation (the existing automation link); WhatsApp is not offered lending reads; with both lending flows off (the production default) the
 * shared read reports each protocol unavailable without any network read. In-memory database double; nothing is read live.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { SOLANA_LENDING_ASSETS } from '@defi-workflow-engine/action-registry';
import { forgetSolanaLendingReads } from '../server/solana-lending-reads.ts';
import { channelLendingMarkets, channelLendingReads } from './lending.ts';

const OWNER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', USDC = SOLANA_LENDING_ASSETS.find(asset => asset.symbol === 'USDC')!.mint;
/** A database double answering the link lookup with `row` and recording the query parameters. */
function host(row: { owner_namespace: string; owner_account: string } | null) {
  const calls: unknown[][] = [];
  const db = { query: async (_sql: string, params: unknown[]) => { calls.push(params); return { rows: row ? [row] : [], rowCount: row ? 1 : 0 }; } } as unknown as Database;
  return { host: { db, tenantId: 'tenant-a' }, calls };
}
afterEach(() => { vi.unstubAllGlobals(); forgetSolanaLendingReads(); });

describe('Telegram lending reads wiring', () => {
  it('reads positions only for the Solana wallet linked to the conversation; WhatsApp is not offered lending reads', async () => {
    const now = new Date('2026-11-29T12:00:00.000Z');
    const solana = host({ owner_namespace: 'solana', owner_account: OWNER }), port = channelLendingReads({}, solana.host, 'TELEGRAM')!;
    expect(await port.owner('conv-1', now)).toBe(OWNER);
    expect(solana.calls).toEqual([['tenant-a', 'conv-1', now]]);
    expect(await channelLendingReads({}, host({ owner_namespace: 'eip155', owner_account: '0x' + '1'.repeat(40) }).host, 'TELEGRAM')!.owner('conv-1', now)).toBeNull();
    expect(await channelLendingReads({}, host(null).host, 'TELEGRAM')!.owner('conv-1', now)).toBeNull();
    expect(channelLendingReads({}, solana.host, 'WHATSAPP')).toBeNull();
  });
  it('with both lending flows off, the comparison names each protocol unavailable and nothing is fetched', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const port = channelLendingReads({}, host(null).host, 'TELEGRAM')!;
    const facts = await port.read({ kind: 'COMPARE', queries: [{ operation: 'supply', mint: USDC }] }, null);
    expect(facts.comparisons).toHaveLength(1);
    expect(facts.comparisons![0]!.comparison!.notes).toEqual(expect.arrayContaining(['PROTOCOL_UNAVAILABLE:kamino-lend:KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED',
      'PROTOCOL_UNAVAILABLE:jupiter-lend:JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED']));
    // Positions need the linked owner: without one nothing is read.
    expect(await port.read({ kind: 'POSITIONS' }, null)).toEqual({ owner: null, positions: { unavailable: 'SOLANA_LENDING_OWNER_REQUIRED' } });
    const tool = await channelLendingMarkets({})({ operation: 'supply', mint: USDC });
    expect(tool).toMatchObject({ ok: true, value: { candidates: [] } });
    expect(fetched).not.toHaveBeenCalled();
  });
});

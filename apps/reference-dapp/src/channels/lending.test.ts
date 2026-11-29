// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Telegram wiring of the read-only lending comparison. A chat knows no owner wallet, so no position is ever
 * read (the automation-notification link is never an owner binding); WhatsApp is not offered lending reads; with both lending flows off (the production
 * default) the shared read reports each protocol unavailable without any network read. Nothing is read live.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SOLANA_LENDING_ASSETS } from '@defi-workflow-engine/action-registry';
import { forgetSolanaLendingReads } from '../server/solana-lending-reads.ts';
import { channelLendingMarkets, channelLendingReads } from './lending.ts';

const USDC = SOLANA_LENDING_ASSETS.find(asset => asset.symbol === 'USDC')!.mint;
afterEach(() => { vi.unstubAllGlobals(); forgetSolanaLendingReads(); });

describe('Telegram lending reads wiring', () => {
  it('is offered on Telegram only, and resolves no owner: a positions request reads nothing and keeps its closed code', async () => {
    expect(channelLendingReads({}, 'WHATSAPP')).toBeNull();
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const port = channelLendingReads({}, 'TELEGRAM')!;
    expect(Object.keys(port)).toEqual(['read']);
    expect(await port.read({ kind: 'POSITIONS' })).toEqual({ owner: null, positions: { unavailable: 'SOLANA_LENDING_OWNER_REQUIRED' } });
    expect(fetched).not.toHaveBeenCalled();
    // The wiring never reaches the automation link (consented for notifications only) nor the shared positions read.
    const source = readFileSync(new URL('./lending.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/ownerOfConversation|automations\/subscriptions|solanaLendingPositionsRead/);
  });
  it('with both lending flows off, the comparison names each protocol unavailable and nothing is fetched', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const port = channelLendingReads({}, 'TELEGRAM')!;
    const facts = await port.read({ kind: 'COMPARE', queries: [{ operation: 'supply', mint: USDC }] });
    expect(facts.owner).toBeNull();
    expect(facts.comparisons).toHaveLength(1);
    expect(facts.comparisons![0]!.comparison!.notes).toEqual(expect.arrayContaining(['PROTOCOL_UNAVAILABLE:kamino-lend:KAMINO_LENDING_PUBLIC_MAINNET_NOT_ENABLED',
      'PROTOCOL_UNAVAILABLE:jupiter-lend:JUPITER_LEND_PUBLIC_MAINNET_NOT_ENABLED']));
    const tool = await channelLendingMarkets({})({ operation: 'supply', mint: USDC });
    expect(tool).toMatchObject({ ok: true, value: { candidates: [] } });
    expect(fetched).not.toHaveBeenCalled();
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PERFORMANCE-CORE-001: a wallet's history can be read before a page shows it, so it is dropped without one too. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import type { DashboardSnapshot } from '../lib/dashboard/types';

const browser = new EventTarget(), tab = new EventTarget();
vi.stubGlobal('window', browser); vi.stubGlobal('document', tab);
const { forgetOverview, peekOverview, rememberOverview } = await import('./dashboard-overview');
const ACCOUNT = '0x' + 'a'.repeat(40), snapshot = { connection: 'CONNECTED', account: ACCOUNT, runs: [], hasMore: false } as unknown as DashboardSnapshot;
beforeEach(() => forgetOverview());

describe('the first page of a wallet\'s history', () => {
  it('is kept for that wallet only, and only a connected answer', () => {
    rememberOverview(ACCOUNT, snapshot); expect(peekOverview(ACCOUNT)).toBe(snapshot); expect(peekOverview('0x' + 'b'.repeat(40))).toBeNull(); expect(peekOverview(null)).toBeNull();
    rememberOverview(ACCOUNT, { ...snapshot, connection: 'UNAVAILABLE' } as DashboardSnapshot); expect(peekOverview(ACCOUNT)).toBeNull();
  });
  it('is dropped by a wallet proof, by coming back to the window and by leaving the tab, with no page of it on screen', () => {
    for (const [target, name] of [[browser, WALLET_PROOF_CHANGED], [browser, 'focus'], [tab, 'visibilitychange']] as const) {
      rememberOverview(ACCOUNT, snapshot); target.dispatchEvent(new Event(name)); expect(peekOverview(ACCOUNT), name).toBeNull();
    }
  });
});

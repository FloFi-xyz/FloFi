// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03, UFA-008): zero, one and several Kamino Lend accounts, the empty ones included, through the rule and what waits for it on the Canvas (the chat: `funding-plan.test.ts`). */
import { describe, expect, it } from 'vitest';
import { depositsAfterFunding, kaminoAccountsRead, kaminoDestination } from './kamino-account';
import { waitingDeposits } from '../state/kamino-deposit-account';

const A = { id: 'A', usable: true }, B = { id: 'B', usable: true }, SHOWN = { id: 'C', usable: false };
describe('which account a deposit enters', () => {
  it('none opens the first, one is it, and an empty second one makes it a question', () => {
    expect(kaminoDestination([], true)).toEqual({ kind: 'READY', account: null }); expect(kaminoDestination([A], true)).toEqual({ kind: 'READY', account: 'A' });
    expect(kaminoDestination([A, B], true)).toEqual({ kind: 'SEVERAL', accounts: ['A', 'B'] }); expect(kaminoDestination([A, SHOWN], true)).toEqual({ kind: 'SEVERAL', accounts: ['A'] });
  });
  it('one FloFi cannot act on is refused, and a list that may be short proves nothing', () => {
    expect(kaminoDestination([SHOWN], true)).toEqual({ kind: 'UNSUPPORTED' }); expect(kaminoDestination([SHOWN, { id: 'D', usable: false }], true)).toEqual({ kind: 'UNSUPPORTED' });
    for (const seen of [[], [A]]) expect(kaminoDestination(seen, false)).toEqual({ kind: 'UNREAD' });
    // Two are two, whatever else there is.
    expect(kaminoDestination([A, B], false)).toMatchObject({ kind: 'SEVERAL' });
  });
  it('a named account is used only when it is the wallet\'s and FloFi can act on it', () => {
    expect(kaminoDestination([A, B], true, 'B')).toEqual({ kind: 'READY', account: 'B' }); expect(kaminoDestination([A, B], false, 'B')).toEqual({ kind: 'READY', account: 'B' });
    expect(kaminoDestination([A, SHOWN], true, 'C')).toEqual({ kind: 'UNSUPPORTED' }); expect(kaminoDestination([A], true, 'Z')).toEqual({ kind: 'UNSUPPORTED' }); expect(kaminoDestination([A], false, 'Z')).toEqual({ kind: 'UNREAD' });
  });
  it('a lending read gives the ordinary accounts alone: a Multiply account is of another kind', () => {
    const found = (obligation: string, tag: number, manageable = true) => ({ protocol: 'kamino-lend', manageable, view: { obligation, tag } });
    expect(kaminoAccountsRead({ positions: [found('A', 0), found('M', 1, false), found('C', 0, false), { protocol: 'jupiter-lend', manageable: true, view: {} }], notices: [{ protocol: 'jupiter-lend' }] })).toEqual({ accounts: [A, SHOWN], complete: true });
    expect(kaminoAccountsRead({ positions: [], notices: [{ protocol: 'kamino-lend' }] }).complete).toBe(false);
  });
  it('only a deposit that waits for an earlier step is asked about', () => {
    const supply = (position?: string) => ({ strategy: { action: 'supply', network: 'solana', protocol: 'kamino', ...position ? { position } : {} } }), bridge = { strategy: { action: 'bridge' } };
    expect(depositsAfterFunding([supply()])).toEqual([]); expect(depositsAfterFunding([bridge, supply(), supply('A'), supply('DEFAULT')])).toEqual([null, 'A', null]); expect(depositsAfterFunding([bridge, { strategy: { action: 'supply', network: 'base' } }])).toEqual([]);
    expect(waitingDeposits(null)).toBeNull(); expect(waitingDeposits({ steps: [], cursor: 0, finished: true })).toBeNull();
  });
});

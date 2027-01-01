// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03, UFA-008): zero, one and several Kamino Lend accounts, the empty ones included, through the rule and what waits for it on the Canvas (the chat: `funding-plan.test.ts`). */
import { depositRecipient, WAITING_ACCOUNT_TEXT, waitingDeposits } from '../state/kamino-deposit-account';
import { portuguese } from '../i18n/pt';
import { KAMINO_LEND_MAINNET } from '@defi-workflow-engine/action-registry';
import { createUniversalBridgeFromInput, universalCanvasInput } from './universal-bridge-authoring';
import { createSolanaLendingWorkflowNode } from './solana-lending-authoring';
import { describe, expect, it } from 'vitest';
import { accountsAfterFunding, kaminoAccountsRead, kaminoDestination } from './kamino-account';

const A = { id: 'A', usable: true }, B = { id: 'B', usable: true }, SHOWN = { id: 'C', usable: false };
const of = (accounts: readonly { id: string; usable: boolean }[], complete: boolean, opens = true) => ({ accounts, complete, opens });
describe('which account a deposit enters', () => {
  it('none opens the first, one is it, and an empty second one makes it a question', () => {
    expect(kaminoDestination(of([], true))).toEqual({ kind: 'READY', account: null }); expect(kaminoDestination(of([A], true))).toEqual({ kind: 'READY', account: 'A' });
    expect(kaminoDestination(of([A, B], true))).toEqual({ kind: 'SEVERAL', accounts: ['A', 'B'] }); expect(kaminoDestination(of([A, SHOWN], true))).toEqual({ kind: 'SEVERAL', accounts: ['A'] });
  });
  it('one FloFi cannot act on is refused, and a list that may be short proves nothing', () => {
    expect(kaminoDestination(of([SHOWN], true))).toEqual({ kind: 'UNSUPPORTED' }); expect(kaminoDestination(of([SHOWN, { id: 'D', usable: false }], true))).toEqual({ kind: 'UNSUPPORTED' });
    for (const seen of [[], [A]]) expect(kaminoDestination(of(seen, false))).toEqual({ kind: 'UNREAD' });
    // Two are two, whatever else there is.
    expect(kaminoDestination(of([A, B], false))).toMatchObject({ kind: 'SEVERAL' });
  });
  it('a named account is used only when it is the wallet\'s and FloFi can act on it', () => {
    expect(kaminoDestination(of([A, B], true), 'B')).toEqual({ kind: 'READY', account: 'B' }); expect(kaminoDestination(of([A, B], false), 'B')).toEqual({ kind: 'READY', account: 'B' });
    expect(kaminoDestination(of([A, SHOWN], true), 'C')).toEqual({ kind: 'UNSUPPORTED' }); expect(kaminoDestination(of([A], true), 'Z')).toEqual({ kind: 'UNSUPPORTED' }); expect(kaminoDestination(of([A], false), 'Z')).toEqual({ kind: 'UNREAD' });
  });
  it('a repayment opens no account: with none there is nothing to repay', () => {
    expect(kaminoDestination(of([], true), null, false)).toEqual({ kind: 'NONE' }); expect(kaminoDestination(of([A], true), null, false)).toEqual({ kind: 'READY', account: 'A' }); expect(kaminoDestination(of([], false), null, false)).toEqual({ kind: 'UNREAD' });
  });
  it('a lending read gives the ordinary accounts alone: a Multiply account is of another kind', () => {
    const found = (obligation: string, tag: number, manageable = true) => ({ protocol: 'kamino-lend', manageable, view: { obligation, tag } });
    expect(kaminoAccountsRead({ positions: [found('A', 0), found('M', 1, false), found('C', 0, false), { protocol: 'jupiter-lend', manageable: true, view: {} }], notices: [{ protocol: 'jupiter-lend' }] })).toEqual({ accounts: [A, SHOWN], complete: true, opens: true });
    expect(kaminoAccountsRead({ positions: [], notices: [{ protocol: 'kamino-lend' }] }).complete).toBe(false);
  });
  it('only a deposit that waits for an earlier step is asked about', () => {
    const supply = (position?: string) => ({ strategy: { action: 'supply', network: 'solana', protocol: 'kamino', ...position ? { position } : {} } }), bridge = { strategy: { action: 'bridge' } };
    expect(accountsAfterFunding([supply()])).toEqual([]); expect(accountsAfterFunding([bridge, supply(), supply('A'), supply('DEFAULT')])).toEqual([null, 'A', null].map(named => ({ named, opening: true }))); expect(accountsAfterFunding([bridge, { strategy: { action: 'supply', network: 'base' } }])).toEqual([]);
    expect(waitingDeposits(null)).toBeNull(); expect(waitingDeposits({ steps: [], cursor: 0, finished: true })).toBeNull();
  });
  it('on the Canvas each one that waits is named by its step, a repayment too, and every reason has its Portuguese', () => {
    const market = KAMINO_LEND_MAINNET.markets.find(item => item.product === 'KAMINO_RESERVE' && item.asset.symbol === 'USDC')!, at = (action: 'supply' | 'repay' | 'withdraw', position?: string) => ({ projection: { nodes: [createSolanaLendingWorkflowNode('node-001', { action, protocol: 'kamino-lend', marketId: market.id, amount: '10', ...position ? { position } : {} } as never)] } }) as never;
    const steps = [at('supply'), at('withdraw'), at('repay'), at('supply', KAMINO_LEND_MAINNET.markets[0]!.address)];
    expect(waitingDeposits({ steps, cursor: 0, finished: false })).toBe(`3r:,4:${KAMINO_LEND_MAINNET.markets[0]!.address}`); expect(waitingDeposits({ steps, cursor: 3, finished: false })).toBeNull();
    // The wallet that is read is the one the bridge pays: the address written on it, else the owner's own.
    const to = KAMINO_LEND_MAINNET.markets[1]!.address, bridge = (recipient: string) => ({ projection: { nodes: [createUniversalBridgeFromInput('node-001', { ...universalCanvasInput({ source: 'base', destination: 'solana' }, '10'), recipient })] } }) as never;
    expect(depositRecipient({ steps: [bridge(to), at('supply')], cursor: 0, finished: false })).toBe(to); expect(depositRecipient({ steps: [bridge(''), at('supply')], cursor: 0, finished: false })).toBeNull(); expect(depositRecipient({ steps: [bridge(to)], cursor: 0, finished: false })).toBeNull();
    for (const text of Object.values(WAITING_ACCOUNT_TEXT)) expect(portuguese[text], text).toBeTruthy();
  });
});

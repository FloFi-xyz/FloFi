// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2-UX-TRANSFERS-002: the V2 Execution History lists the History wallet's received and sent token movements beside its records
 * (one row: All · Workflows · Needs attention · Executed · Received · Sent), only when it has a wallet, and never twice: the transactions the records carry are handed to the activity,
 * which leaves them to their record in All and marks them "FloFi workflow" in Received and Sent. The records list itself is unchanged.
 */
import { describe, expect, it, vi } from 'vitest';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { HookHarness } from '../test-utils/hook-harness';
import { activityRows, type WalletTransfer } from '../domain/wallet-activity';
import type { WorkflowNavigation } from '../components/saved-workflows';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', t: (value: string) => value }) }));
vi.mock('../components/wallet-activity', () => ({ WalletActivity: () => null }));
vi.mock('../components/saved-workflows', () => ({ LibraryRow: () => null }));
vi.mock('../components/history-actions', () => ({ HistoryActions: () => null }));
const { ExecutionHistory } = await import('./history');
const { WalletActivity } = await import('../components/wallet-activity');
const { WorkflowLibraryContext } = await import('../components/dashboard/dashboard-view');

type Props = Record<string, unknown> & { children?: ReactNode };
type Element = ReactElement<Props>;
function nodes(value: ReactNode): Element[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!isValidElement(value)) return [];
  return [value as Element, ...nodes((value as Element).props.children)];
}
const textOf = (value: ReactNode): string => Array.isArray(value) ? value.map(textOf).join('') : isValidElement(value) ? textOf((value as Element).props.children)
  : value == null || typeof value === 'boolean' ? '' : String(value);

const wallet = '0x' + 'a'.repeat(40);
const RECORDS = <p data-records="">records</p>;
function mount(nav: Partial<WorkflowNavigation>) {
  const host = new HookHarness();
  const render = () => host.render(() => ExecutionHistory({ nav: { list: { items: [], hasMore: false }, busy: false, error: null, records: RECORDS, open: () => undefined, refresh: () => undefined, ...nav } }));
  return { host, render };
}
const activity = (tree: ReactNode) => nodes(tree).find(e => e.type === WalletActivity);
/** The div directly holding `type` (the views hide these wrappers, never their contents). */
const wrapperOf = (tree: ReactNode, type: unknown) => nodes(tree).find(e => e.type === 'div' && [e.props.children].flat().some(child => isValidElement(child) && child.type === type));
const recordsWrapper = (tree: ReactNode) => wrapperOf(tree, WorkflowLibraryContext.Provider)!;
const activityWrapper = (tree: ReactNode) => wrapperOf(tree, WalletActivity);
const press = (tree: ReactNode, label: string) => {
  const button = nodes(tree).find(e => e.type === 'button' && textOf(e.props.children) === label);
  expect(button, label).toBeDefined();
  (button!.props.onClick as () => void)();
};

describe('V2 Execution History: wallet activity beside the records', () => {
  it('without the History wallet, the records are listed exactly as before and no activity is read', () => {
    const { render } = mount({ activityAccount: null });
    const tree = render();
    expect(activity(tree)).toBeUndefined();
    expect(nodes(tree).some(e => e.props['aria-label'] === 'History view')).toBe(false);
    expect(recordsWrapper(tree).props.hidden).toBe(false);
    expect(nodes(tree).some(e => e === RECORDS)).toBe(true);
  });

  it('ONE row — All · Workflows · Needs attention · Executed · Received · Sent: All lists records and activity; Received and Sent the activity only; Workflows the records only', () => {
    const { render } = mount({ activityAccount: wallet });
    let tree = render();
    // P10: it opens on FloFi's own operations; what the wallet did elsewhere is one press away and is not read before.
    expect(activity(tree)).toBeUndefined(); expect(recordsWrapper(tree).props.hidden).toBe(false);
    press(tree, 'All'); tree = render();
    // V2 UX cleanup 001 (intentional change): the records' own filters sit in this one row; the records list draws no second row.
    expect(nodes(tree).find(e => e.props['aria-label'] === 'History view')!.props.children).toHaveLength(6);
    expect(nodes(tree).filter(e => e.props.role === 'group')).toHaveLength(1);
    expect((nodes(tree).find(e => e.props['aria-label'] === 'History view')!.props.children as Element[]).map(chip => textOf(chip.props.children)))
      .toEqual(['All', 'Workflows', 'Needs attention', 'Executed', 'Received', 'Sent']);
    expect(activity(tree)!.props).toMatchObject({ account: wallet, filter: 'ALL' });
    expect(recordsWrapper(tree).props.hidden).toBe(false); expect(activityWrapper(tree)!.props.hidden).toBe(false);
    press(tree, 'Received'); tree = render();
    expect(activity(tree)!.props.filter).toBe('IN'); expect(recordsWrapper(tree).props.hidden).toBe(true);
    press(tree, 'Sent'); tree = render();
    expect(activity(tree)!.props.filter).toBe('OUT'); expect(recordsWrapper(tree).props.hidden).toBe(true);
    press(tree, 'Workflows'); tree = render();
    // The activity stays mounted (what it loaded is kept) but hidden; the records are listed.
    expect(activityWrapper(tree)!.props.hidden).toBe(true); expect(recordsWrapper(tree).props.hidden).toBe(false);
  });

  it('the records\' filters in the one row: Needs attention and Executed choose the records list\'s filter and show its counts', () => {
    const { render } = mount({ activityAccount: wallet });
    let tree = render(); press(tree, 'All'); tree = render();
    const hosted = () => (nodes(tree).find(e => e.type === WorkflowLibraryContext.Provider)!.props.value as { filter: { value: string; report: (c: Record<string, string | null>) => void } }).filter;
    expect(hosted().value).toBe('ALL');
    press(tree, 'Needs attention'); tree = render();
    expect(hosted().value).toBe('ATTENTION');
    expect(recordsWrapper(tree).props.hidden).toBe(false); expect(activityWrapper(tree)!.props.hidden).toBe(true);
    press(tree, 'Executed'); tree = render();
    expect(hosted().value).toBe('EXECUTED');
    press(tree, 'Workflows'); tree = render();
    expect(hosted().value).toBe('ALL');
    // The list reports its counts as its chips wrote them; the row shows them beside the same labels (none on All, Received or Sent).
    hosted().report({ ALL: '3', ATTENTION: '1', SAVED: '0', EXECUTED: '20+' }); tree = render();
    const chips = nodes(tree).find(e => e.props['aria-label'] === 'History view')!.props.children as Element[];
    expect(chips.map(chip => textOf(chip.props.children))).toEqual(['All', 'Workflows3', 'Needs attention1', 'Executed20+', 'Received', 'Sent']);
    expect(chips[2]!.props['data-tone']).toBe('attention'); expect(chips[3]!.props['data-tone']).toBeUndefined();
  });

  it('a transfer a FloFi record carries is handed to the activity and listed once, as that record', () => {
    const { render } = mount({ activityAccount: wallet });
    let tree = render(); press(tree, 'All'); tree = render();
    const library = nodes(tree).find(e => e.type === WorkflowLibraryContext.Provider)!.props.value as { reportTransactions(transactions: readonly string[]): void };
    const evm = '0x' + 'AB'.repeat(32), solana = '5'.repeat(40) + 'Ab'.repeat(22);
    library.reportTransactions([evm, solana]); tree = render();
    const recorded = activity(tree)!.props.recorded as ReadonlySet<string>;
    // EVM hashes compare case-insensitively; a Solana signature is exact.
    expect([...recorded]).toEqual([evm.toLowerCase(), solana]);
    // The same transactions reported again keep the same set (the activity is not re-rendered for nothing).
    library.reportTransactions([evm.toLowerCase(), solana]); tree = render();
    expect(activity(tree)!.props.recorded).toBe(recorded);
    const leg = (id: string, transaction: string): WalletTransfer => ({ id, network: 'base', networkName: 'Base', chain: 'eip155:8453', direction: 'IN', kind: 'TRANSFER', category: 'TOKEN',
      asset: { symbol: 'USDC', decimals: 6, address: null, logo: null }, amount: '1000000', counterparty: '0x' + 'b'.repeat(40), transaction, explorerUrl: null,
      timestamp: '2026-12-01T10:00:00.000Z', block: '1', status: 'CONFIRMED' });
    const fromWorkflow = leg('eip155:8453:1', evm), outside = leg('eip155:8453:2', '0x' + 'cd'.repeat(32));
    expect(activityRows([fromWorkflow, outside], 'ALL', recorded).map(row => row.transfer.id)).toEqual(['eip155:8453:2']);
    expect(activityRows([fromWorkflow, outside], 'IN', recorded).map(row => [row.transfer.id, row.flofi])).toEqual([['eip155:8453:1', true], ['eip155:8453:2', false]]);
  });

  it('Refresh re-reads the records and the activity; a wallet that still needs its proof reads the activity again once verified', () => {
    const refresh = vi.fn(), activityRefresh = vi.fn();
    const { render } = mount({ activityAccount: wallet, refresh, error: 'WALLET_SESSION_REQUIRED', verification: <p>verify</p> });
    let tree = render(); press(tree, 'All'); tree = render();
    expect(activity(tree)!.props.epoch).toBe('unverified');
    (activity(tree)!.props.refreshRef as { current: (() => void) | null }).current = activityRefresh;
    press(tree, 'Refresh');
    expect(refresh).toHaveBeenCalledTimes(1); expect(activityRefresh).toHaveBeenCalledTimes(1);
    const verified = mount({ activityAccount: wallet }); press(verified.render(), 'All'); tree = verified.render();
    expect(activity(tree)!.props.epoch).toBe('verified');
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P07): a Bitcoin-origin run in the existing runs view and on the existing receipt: its status from the
 * coordinator's verdict, what was sent, delivered or refunded (only verified values as results), fees, confirmations, the Relay order, refund and
 * evidence status, the fee obligation as recorded, and each transaction on its own explorer. MOCKED records.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { projectExecutionReceipt } from '../../domain/execution-receipt';
import { bitcoinBridgeFacts, toBitcoinBridgeRun } from '../../lib/dashboard/bitcoin-bridge-runs';
import { dashboardRunTitle, projectDashboardRun } from '../../lib/dashboard/run-mapping';
import type { BitcoinBridgeRecord } from '../../server/bitcoin-wallet/bridge-service';
import { bitcoinBridgeRecord, FIXTURE_CHAINS, FIXTURE_OUTPUTS } from '../../test-utils/bitcoin-bridge-fixture';
import { RunDetailView } from './run-detail-view';

const OWNER = '0x' + 'a'.repeat(40);
const base = { chain: FIXTURE_CHAINS.base, output: FIXTURE_OUTPUTS.baseUsdc, recipient: OWNER, expectedOutput: '951000000', minimumOutput: '946245000', delivered: '949500000' };
const viewOf = (record: BitcoinBridgeRecord) => projectDashboardRun(toBitcoinBridgeRun(record, OWNER)!);
const noop = () => undefined;

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION Bitcoin-origin runs in the runs view', () => {
  it('is titled "Bitcoin bridge" and its status follows the coordinator\'s verdict', () => {
    expect(dashboardRunTitle({ runId: 'btcx-' + 'b'.repeat(32), flow: 'bitcoin-transfer' })).toBe('Bitcoin bridge');
    expect(dashboardRunTitle({ runId: 'btctx-' + 'b'.repeat(32), flow: 'bitcoin-transfer' })).toBe('Send Bitcoin');
    expect(viewOf(bitcoinBridgeRecord(base))).toMatchObject({ title: 'Bitcoin bridge', status: 'Completed', reconciled: true, networks: ['Bitcoin', 'Base'], attention: [] });
    expect(viewOf(bitcoinBridgeRecord({ ...base, verdict: 'REFUNDED' }))).toMatchObject({ status: 'Refunded', reconciled: false });
    expect(viewOf(bitcoinBridgeRecord({ ...base, verdict: 'DIVERGENT' }))).toMatchObject({ status: 'Needs attention',
      attention: ['Needs attention: the result does not match the review'] });
    expect(viewOf(bitcoinBridgeRecord({ ...base, verdict: 'NOT_EXECUTED' }))).toMatchObject({ status: 'Failed', attention: ['Review the incomplete action'] });
    expect(viewOf(bitcoinBridgeRecord({ ...base, verdict: 'PENDING' }))).toMatchObject({ status: 'In progress', message: 'Relay is processing the order',
      attention: ['Awaiting an execution status check'] });
    expect(viewOf(bitcoinBridgeRecord({ ...base, verdict: 'PENDING' }, { status: 'UNKNOWN' }))).toMatchObject({ status: 'Unresolved' });
    expect(viewOf(bitcoinBridgeRecord({ ...base, verdict: 'PENDING' }, { attention: true })).attention)
      .toContain('Delivery is taking longer than expected. FloFi keeps checking; nothing is retried automatically.');
  });
});

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION Bitcoin-origin receipt (existing receipt projection)', () => {
  it('a reconciled run: sent, verified delivery, fees, confirmations, the Relay order, evidence, the fee obligation and both explorers', () => {
    const receipt = projectExecutionReceipt(viewOf(bitcoinBridgeRecord(base)));
    expect(receipt).toMatchObject({ title: 'Bitcoin bridge', titleIsAction: true, status: 'Completed', network: 'Bitcoin → Base', protocol: 'Relay', recipient: OWNER,
      wallet: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', provenance: 'Mocked local execution', submitted: true, notice: null,
      values: [{ label: 'You sent', value: '0.01 BTC', observed: true }, { label: 'Delivered', value: '949.5 USDC', observed: true }],
      fees: [{ label: 'Bitcoin network fee', value: '0.0000141 BTC', observed: true }, { label: 'Relay fees (inside the quote)', value: '0.000018 BTC', observed: false }],
      transaction: { hash: '1'.repeat(64), explorer: 'https://mempool.space/tx/' + '1'.repeat(64), network: 'Bitcoin', label: 'View source deposit' },
      settlementTransaction: { hash: '0x' + '3'.repeat(64), explorer: 'https://basescan.org/tx/0x' + '3'.repeat(64), network: 'Base', label: 'View destination transaction' } });
    expect(receipt.details).toEqual([{ label: 'Status', value: 'Completed and reconciled' }, { label: 'Total debit', value: '0.0100141 BTC', amount: true },
      { label: 'Bitcoin confirmations', value: '{0} (final)', valueArgs: ['6'] }, { label: 'Relay order', value: '0x' + '7'.repeat(64), copy: true },
      { label: 'Destination delivery', value: 'Verified on chain · final · bound to the Relay order' },
      { label: 'Evidence bundle', value: '0x' + 'f'.repeat(64), copy: true }, { label: 'Evidence', value: 'Recorded · its hash could not be verified' },
      { label: 'FloFi fee', value: 'Recorded as owed · {0} · not collected', valueArgs: ['0.00008 BTC'] }]);
    // The quote's estimates are never presented as results.
    expect(JSON.stringify(receipt.values)).not.toMatch(/951|946\.245/);
  });
  it('a refunded run: the verified refund, its evidence and the refund transaction; the fee is waived', () => {
    const receipt = projectExecutionReceipt(viewOf(bitcoinBridgeRecord({ ...base, verdict: 'REFUNDED' })));
    expect(receipt.values).toEqual([{ label: 'You sent', value: '0.01 BTC', observed: true }, { label: 'Refunded', value: '0.00985 BTC', observed: true }]);
    expect(receipt.settlementTransaction).toEqual({ hash: '2'.repeat(64), explorer: 'https://mempool.space/tx/' + '2'.repeat(64), network: 'Bitcoin', label: 'View refund transaction' });
    expect(receipt.details).toEqual(expect.arrayContaining([
      { label: 'Refund evidence', value: 'Verified on Bitcoin · {0} confirmations · bound to the Relay order', valueArgs: ['6'] },
      { label: 'Refund address', value: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', copy: true }, { label: 'FloFi fee', value: 'Waived: the bridge did not complete' }]));
    expect(receipt.notice?.message).toBe('Relay refunded the Bitcoin deposit. FloFi verified the refund on the Bitcoin network; nothing was delivered.');
  });
  it('a run still settling shows only the quote\'s minimum, labelled as such (never a delivered amount)', () => {
    const receipt = projectExecutionReceipt(viewOf(bitcoinBridgeRecord({ ...base, verdict: 'PENDING' })));
    expect(receipt.values).toEqual([{ label: 'You sent', value: '0.01 BTC', observed: true }, { label: 'Minimum to receive', value: '946.245 USDC', observed: false }]);
    expect(receipt.settlementTransaction).toBeNull();
    const observed = bitcoinBridgeRecord({ ...base, verdict: 'PENDING' }, { destination: { ...bitcoinBridgeRecord(base).destination!, final: false }, status: 'DESTINATION_OBSERVED' });
    expect(projectExecutionReceipt(viewOf(observed)).values).toContainEqual({ label: 'Destination amount observed · awaiting reconciliation', value: '949.5 USDC', observed: true });
    expect(bitcoinBridgeFacts(observed).delivery?.final).toBe(false);
  });
  it('renders on the existing receipt page with the Relay order, the explorers and no wallet history actions', () => {
    const view = viewOf(bitcoinBridgeRecord(base));
    const html = renderToStaticMarkup(<RunDetailView view={view} detail={null} connection="CONNECTED" loading={false} back={noop} build={noop} execute={noop}
      history={{ change: (async () => ({ ok: true })) as never, changed: noop }}/>);
    expect(html).toContain('Bitcoin bridge'); expect(html).toContain('— Completed</span>');
    expect(html).toContain('You sent'); expect(html).toContain('Delivered'); expect(html).toContain('Relay order'); expect(html).toContain('6 (final)');
    expect(html).toContain('href="https://mempool.space/tx/' + '1'.repeat(64) + '"'); expect(html).toContain('href="https://basescan.org/tx/0x' + '3'.repeat(64) + '"');
    expect(html).not.toContain('execution-receipt-history');
  });
});

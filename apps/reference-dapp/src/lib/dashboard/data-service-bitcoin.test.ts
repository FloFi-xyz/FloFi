// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P07): the signed-in account's Bitcoin-origin runs in the existing Dashboard runs view, read through the
 * account-scoped Bitcoin flow only (another account's run is never returned), and their receipts' public facts. MOCKED records.
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cloudApiBaseUrl, callCloudFlow } from '../../server/cloud-api-client';
import { currentWalletPrincipal, currentWalletPrincipals } from '../../server/session-principal';
import { bitcoinBridgeRecord, FIXTURE_CHAINS, FIXTURE_OUTPUTS } from '../../test-utils/bitcoin-bridge-fixture';
import { bitcoinBridgeFacts, bitcoinBridgeHistory, toBitcoinBridgeRun, type BitcoinBridgeReads } from './bitcoin-bridge-runs';
import { loadDashboardRunDetail, loadDashboardSnapshot } from './data-service';

vi.mock('../../server/cloud-api-client', () => ({ cloudApiBaseUrl: vi.fn(), callCloudFlow: vi.fn() }));
vi.mock('../../server/session-principal', () => ({ currentWalletPrincipal: vi.fn(), currentWalletPrincipals: vi.fn() }));
const account = '0x' + 'a'.repeat(40), other = '0x' + 'b'.repeat(40);
const response = (value: unknown, status = 200) => new Response(JSON.stringify({ ok: status === 200, value }), { status });
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });
function setup(principal: string | null = account) {
  vi.mocked(currentWalletPrincipal).mockResolvedValue(principal);
  vi.mocked(currentWalletPrincipals).mockResolvedValue(principal ? [{ namespace: 'eip155', address: principal }] : []);
  vi.mocked(cloudApiBaseUrl).mockReturnValue(new URL('http://127.0.0.1:9999/'));
}
const RECONCILED = bitcoinBridgeRecord({ id: 'btcx-' + '1'.repeat(32), chain: FIXTURE_CHAINS.base, output: FIXTURE_OUTPUTS.baseUsdc, recipient: account,
  expectedOutput: '951000000', minimumOutput: '946245000', delivered: '949500000', createdAt: '2026-12-17T10:00:00.000Z' });
const UNSIGNED = bitcoinBridgeRecord({ id: 'btcx-' + '2'.repeat(32), chain: FIXTURE_CHAINS.base, output: FIXTURE_OUTPUTS.baseUsdc, recipient: account,
  expectedOutput: '951000000', minimumOutput: '946245000', verdict: 'PENDING' }, { submittedAt: null, source: null, status: 'REVIEW_READY', error: null });
/** The signed-in account's own reads (MOCKED): its runs, and a status read that answers NOT_FOUND for any other id (another account's run). */
const readsOf = (records: readonly unknown[], spy = vi.fn()): (() => Promise<BitcoinBridgeReads>) => async () => ({
  list: async () => { spy('list'); return { ok: true, value: records as never }; },
  status: async id => { spy('status', id); const found = records.find(r => (r as { id: string }).id === id);
    return found ? { ok: true, value: found as never } : { ok: false, code: 'BITCOIN_BRIDGE_NOT_FOUND' }; } });

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION Bitcoin-origin runs: public facts', () => {
  it('a run keeps only its public facts: amounts, fees, confirmations, hashes, the Relay order, refund and evidence status, the fee obligation', () => {
    const facts = bitcoinBridgeFacts(RECONCILED);
    expect(facts).toMatchObject({ status: 'COMPLETED', verdict: 'RECONCILED', submitted: true, destination: { chainId: FIXTURE_CHAINS.base, name: 'Base', explorer: 'https://basescan.org/' },
      amountSats: '1000000', networkFeeSats: '1410', debitSats: '1001410', relayFeesSats: '1800', output: { symbol: 'USDC', decimals: 6 },
      expectedOutput: '951000000', minimumOutput: '946245000', orderId: '0x' + '7'.repeat(64), depositTxid: '1'.repeat(64),
      source: { confirmations: 6, final: true }, delivery: { transactionHash: '0x' + '3'.repeat(64), amount: '949500000', final: true, orderBound: true }, refund: null,
      evidence: { bundleHash: '0x' + 'f'.repeat(64), environment: 'MOCKED', outcome: 'RECONCILED', verified: false },
      feeObligation: { status: 'OBLIGATED', rateBps: 80, feeAmount: '8000', decimals: 8, symbol: 'BTC', collection: 'NOT_SETTLED' } });
    expect(JSON.stringify(facts)).not.toMatch(/route|psbt|memo|commitment|account/i);
    // The evidence hash is verified against the bundle itself.
    const bundle = RECONCILED.evidence!.bundle, bundleHash = '0x' + createHash('sha256').update(JSON.stringify(bundle)).digest('hex');
    expect(bitcoinBridgeFacts({ ...RECONCILED, evidence: { bundle, bundleHash } }).evidence?.verified).toBe(true);
  });
  it('a run is listed in the viewed wallet\'s history only once its deposit reached the network', () => {
    expect(bitcoinBridgeHistory([RECONCILED, UNSIGNED, { format: 'other' }, null], account).map(run => [run.runId, run.flow, run.status, run.ownerAccount, run.hasEvidence]))
      .toEqual([[RECONCILED.id, 'bitcoin-transfer', 'RECONCILED', account, true]]);
    expect(toBitcoinBridgeRun(bitcoinBridgeRecord({ chain: FIXTURE_CHAINS.base, output: FIXTURE_OUTPUTS.baseUsdc, recipient: account, expectedOutput: '1', minimumOutput: '1',
      verdict: 'PENDING' }), account)).toMatchObject({ status: 'PROVIDER_PROCESSING', needsObservation: true, errorCode: 'UNIVERSAL_PROVIDER_PROCESSING' });
  });
});

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION Bitcoin-origin runs in the Dashboard reads', () => {
  it('the first page merges the signed-in account\'s Bitcoin-origin runs (most recent first) with the wallet\'s own runs', async () => {
    setup();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(response({ items: [{ runId: 'owned-run', ownerAccount: account, flow: 'aave-supply',
      status: 'RECONCILED', hasEvidence: true, updatedAt: '2026-12-16T10:00:00.000Z' }], next: 'cursor' }))));
    const spy = vi.fn(), snapshot = await loadDashboardSnapshot(account, null, { bitcoinBridges: readsOf([RECONCILED, UNSIGNED], spy) });
    expect(snapshot).toMatchObject({ connection: 'CONNECTED', hasMore: true });
    expect(snapshot.runs.map(run => [run.runId, run.ownerAccount])).toEqual([[RECONCILED.id, account], ['owned-run', account]]);
    expect(snapshot.runs[0]!.bitcoinBridge).toMatchObject({ verdict: 'RECONCILED', delivery: { amount: '949500000' } });
    expect(spy.mock.calls).toEqual([['list']]);
    // A later page never repeats them.
    const later = vi.fn();
    expect((await loadDashboardSnapshot(account, 'cursor', { bitcoinBridges: readsOf([RECONCILED], later) })).runs.map(run => run.runId)).toEqual(['owned-run']);
    expect(later).not.toHaveBeenCalled();
  });
  it('a failed or slow Bitcoin read never fails the page, and nothing is read before the wallet is proven', async () => {
    setup();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(response({ items: [], next: null }))));
    const failing = async (): Promise<BitcoinBridgeReads> => ({ list: async () => { throw new Error('offline'); }, status: async () => ({ ok: false, code: 'X' }) });
    expect(await loadDashboardSnapshot(account, null, { bitcoinBridges: failing })).toMatchObject({ connection: 'CONNECTED', runs: [] });
    const refused = async (): Promise<BitcoinBridgeReads> => ({ list: async () => ({ ok: false, code: 'ACCOUNT_SESSION_REQUIRED' }), status: async () => ({ ok: false, code: 'X' }) });
    expect(await loadDashboardSnapshot(account, null, { bitcoinBridges: refused })).toMatchObject({ connection: 'CONNECTED', runs: [] });
    setup(other);
    const spy = vi.fn();
    expect(await loadDashboardSnapshot(account, null, { bitcoinBridges: readsOf([RECONCILED], spy) })).toMatchObject({ connection: 'SIGN_IN_REQUIRED', runs: [] });
    expect(spy).not.toHaveBeenCalled();
  });
  it('a Bitcoin-origin run\'s detail is read through the account-scoped status only; its durable record never leaves the server', async () => {
    setup();
    const transport = vi.fn(); vi.stubGlobal('fetch', transport);
    const spy = vi.fn(), detail = await loadDashboardRunDetail(account, RECONCILED.id, { bitcoinBridges: readsOf([RECONCILED], spy) });
    expect(detail).toMatchObject({ connection: 'CONNECTED', detail: { run: { runId: RECONCILED.id, flow: 'bitcoin-transfer', ownerAccount: account }, record: null, attempts: [],
      evidence: [{ bundleHash: '0x' + 'f'.repeat(64), environment: 'MOCKED', outcome: 'RECONCILED', verified: false }], recordUnavailable: false, evidenceUnavailable: false } });
    expect(spy.mock.calls).toEqual([['status', RECONCILED.id]]);
    expect(transport).not.toHaveBeenCalled(); expect(callCloudFlow).not.toHaveBeenCalled();
  });
  it('another account\'s Bitcoin-origin run is not found; an unreadable one is unavailable (never fabricated)', async () => {
    setup(); vi.stubGlobal('fetch', vi.fn());
    expect(await loadDashboardRunDetail(account, 'btcx-' + '9'.repeat(32), { bitcoinBridges: readsOf([RECONCILED]) })).toMatchObject({ connection: 'NOT_FOUND', detail: null });
    const down = async (): Promise<BitcoinBridgeReads> => ({ list: async () => ({ ok: true, value: [] }), status: async () => ({ ok: false, code: 'BITCOIN_TRANSFER_SERVICE_UNAVAILABLE' }) });
    expect(await loadDashboardRunDetail(account, RECONCILED.id, { bitcoinBridges: down })).toMatchObject({ connection: 'UNAVAILABLE', detail: null });
    setup(other);
    const spy = vi.fn();
    expect(await loadDashboardRunDetail(account, RECONCILED.id, { bitcoinBridges: readsOf([RECONCILED], spy) })).toMatchObject({ connection: 'SIGN_IN_REQUIRED', detail: null });
    expect(spy).not.toHaveBeenCalled();
  });
});

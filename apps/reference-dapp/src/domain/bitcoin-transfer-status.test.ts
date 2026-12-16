// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { BitcoinTransferRecord } from '../server/bitcoin-wallet/transfer-service';
import { bitcoinTransferPhaseLabel, bitcoinTransferView } from './bitcoin-transfer-status';

const TXID = 'ab'.repeat(32);
const NOW = Date.parse('2026-12-16T12:05:00.000Z');
function record(patch: { verdict?: BitcoinTransferRecord['verdict']; state?: NonNullable<BitcoinTransferRecord['attempt']>['state'] | null;
  progress?: Partial<NonNullable<BitcoinTransferRecord['progress']>> | null; error?: string | null }): BitcoinTransferRecord {
  const state = patch.state === undefined ? null : patch.state;
  const signed = state !== null && !['PREPARED', 'CANCELLED'].includes(state);
  return { verdict: patch.verdict ?? 'PENDING', error: patch.error ?? null, review: { expiresAt: '2026-12-16T12:10:00.000Z' },
    attempt: state ? { state, preparedAt: '2026-12-16T12:00:00.000Z', rawHex: signed ? '02' : null, txid: signed ? TXID : null, broadcasts: signed ? 1 : 0,
      reconciled: state === 'CONFIRMED' } : null,
    progress: patch.progress ? { status: 'MEMPOOL', at: '', tipHeight: 1, confirmations: 0, blockHeight: null, blockHash: null, conflictingTxid: null,
      reorganized: false, ...patch.progress } : null } as unknown as BitcoinTransferRecord;
}

describe('native Bitcoin transfer phases (from the durable record only)', () => {
  it('names each pre-submission phase without claiming anything was sent', () => {
    expect(bitcoinTransferView(record({}), 6, NOW)).toMatchObject({ phase: 'REVIEW', txid: null, observing: false, canRebroadcast: false });
    expect(bitcoinTransferView(record({ state: 'PREPARED' }), 6, NOW)).toMatchObject({ phase: 'AWAITING_SIGNATURE', observing: false });
    // An abandoned handoff past its Review's expiry can never be submitted: shown as ended, not as waiting for a signature.
    expect(bitcoinTransferView(record({ state: 'PREPARED' }), 6, Date.parse('2026-12-16T12:10:00.000Z')))
      .toMatchObject({ phase: 'CANCELLED', error: 'BITCOIN_TRANSFER_REVIEW_EXPIRED' });
    expect(bitcoinTransferView(record({ state: 'CANCELLED', error: 'BITCOIN_WALLET_REJECTED' }), 6))
      .toMatchObject({ phase: 'CANCELLED', observing: false, error: 'BITCOIN_WALLET_REJECTED' });
  });

  it('keeps observing an ambiguous broadcast and offers only the same signed bytes again', () => {
    expect(bitcoinTransferView(record({ state: 'SUBMITTING' }), 6)).toMatchObject({ phase: 'BROADCASTING', txid: TXID, observing: true, canRebroadcast: true });
    expect(bitcoinTransferView(record({ state: 'SUBMISSION_RESULT_UNKNOWN', error: 'BITCOIN_BROADCAST_UNAVAILABLE' }), 6))
      .toMatchObject({ phase: 'SUBMISSION_UNKNOWN', observing: true, canRebroadcast: true });
    // A known conflicting spend: never resend.
    expect(bitcoinTransferView(record({ state: 'SUBMISSION_RESULT_UNKNOWN', error: 'BITCOIN_TRANSFER_CONFLICT_PENDING' }), 6))
      .toMatchObject({ canRebroadcast: false, conflictPending: true });
  });

  it('tracks mempool acceptance and intermediate confirmations, and completes only when reconciled at the final depth', () => {
    expect(bitcoinTransferView(record({ state: 'PENDING', progress: { status: 'MEMPOOL' } }), 6)).toMatchObject({ phase: 'MEMPOOL', canRebroadcast: false });
    expect(bitcoinTransferView(record({ state: 'PENDING', progress: { status: 'NOT_FOUND' } }), 6)).toMatchObject({ phase: 'MEMPOOL', canRebroadcast: true });
    const confirming = bitcoinTransferView(record({ state: 'PENDING', progress: { status: 'CONFIRMED', confirmations: 3, reorganized: true } }), 6);
    expect(confirming).toMatchObject({ phase: 'CONFIRMING', confirmations: 3, observing: true, reorganized: true, canRebroadcast: false });
    expect(bitcoinTransferPhaseLabel(confirming)).toEqual({ text: '{0} of {1} Bitcoin confirmations', values: [3, 6] });
    const complete = bitcoinTransferView(record({ verdict: 'RECONCILED', state: 'CONFIRMED', progress: { status: 'CONFIRMED', confirmations: 6 } }), 6);
    expect(complete).toMatchObject({ phase: 'COMPLETE', observing: false, txid: TXID });
  });

  it('reports a final conflicting spend as not executed', () => {
    const view = bitcoinTransferView(record({ verdict: 'NOT_EXECUTED', state: 'NOT_FOUND', progress: { status: 'CONFLICTED' } }), 6);
    expect(view).toMatchObject({ phase: 'NOT_EXECUTED', observing: false, canRebroadcast: false });
    expect(bitcoinTransferPhaseLabel(view).text).toMatch(/^Not sent/);
  });
});

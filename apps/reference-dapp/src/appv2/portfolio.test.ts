// SPDX-License-Identifier: AGPL-3.0-only
// APPV2: the Portfolio draws only positions the wallet holds. What could not be read is one line, never a card per protocol or network,
// and never a confirmed "nothing held".
import { describe, expect, it, vi } from 'vitest';
import { positionScanState } from './portfolio';

vi.mock('../app/portfolio-action', () => ({ walletPortfolio: vi.fn() }));

const scans = (...status: Parameters<typeof positionScanState>[0][number]['status'][]) => status.map(value => ({ status: value }));
describe('APPV2 portfolio position scans', () => {
  it('is complete when every scanned protocol was read, whatever is not scanned for this wallet', () => {
    expect(positionScanState(scans('COMPLETE', 'COMPLETE'))).toBe('complete');
    expect(positionScanState(scans('COMPLETE', 'UNSUPPORTED'))).toBe('complete');
    expect(positionScanState([])).toBe('complete');
  });
  it('is incomplete when a part could not be read: nothing found is then not nothing held', () => {
    for (const gap of ['PARTIAL', 'UNAVAILABLE', 'NETWORK_UNAVAILABLE'] as const) expect(positionScanState(scans('COMPLETE', gap))).toBe('incomplete');
    expect(positionScanState(scans('PARTIAL'))).toBe('incomplete');
  });
  it('is unread when no protocol could be read at all', () => {
    expect(positionScanState(scans('UNAVAILABLE', 'NETWORK_UNAVAILABLE', 'UNSUPPORTED'))).toBe('unread');
  });
});

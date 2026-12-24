// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { automationsIdentity, EARLY_MS, earlyOr, forgetEarlyReads, readEarly, sessionIdentity } from './early-reads';
import { portfolioSettled } from './portfolio-changes';
import { forgetPage, forgetPages } from './page-memory';

beforeEach(() => { vi.useFakeTimers(); forgetEarlyReads(); });
afterEach(() => { vi.useRealTimers(); });

describe('a page\'s first read, started before it is opened', () => {
  it('is the page\'s one read, given once, also while it is on its way', async () => {
    const answer = Promise.withResolvers<string>(), early = vi.fn(() => answer.promise), own = vi.fn(async () => 'own');
    void readEarly('agents:a', early); void readEarly('agents:a', early);
    const page = earlyOr('agents:a', own); answer.resolve('early');
    expect(await page).toBe('early'); expect(early).toHaveBeenCalledTimes(1); expect(own).not.toHaveBeenCalled();
    // The next question (a refresh, another visit) is asked.
    expect(await earlyOr('agents:a', own)).toBe('own');
  });
  it('never answers another person, another wallet or a page that does not know who it is for', async () => {
    void readEarly('portfolio:["scope-a","user-a"]', async () => 'of a');
    expect(await earlyOr('portfolio:["scope-b","user-b"]', async () => 'own')).toBe('own'); expect(await earlyOr(null, async () => 'own')).toBe('own');
    expect(sessionIdentity('scope', { ready: false, userId: null })).toBeNull();
    expect(new Set([sessionIdentity('scope', { ready: true, userId: 'a' }), sessionIdentity('scope', { ready: true, userId: 'b' }), sessionIdentity('other', { ready: true, userId: 'a' }), sessionIdentity('scope', null)]).size).toBe(4);
    const wallet = { namespace: 'eip155', address: '0x1' };
    expect(automationsIdentity(null, null)).toBeNull();
    expect(new Set([automationsIdentity(wallet, { accountKey: 'a', proven: '0x1' }), automationsIdentity(wallet, { accountKey: 'a', proven: null }), automationsIdentity(wallet, { accountKey: 'b', proven: '0x1' }), automationsIdentity({ ...wallet, address: '0x2' }, { accountKey: 'a', proven: '0x1' })]).size).toBe(4);
  });
  it('is not used once it is old, nor after a settled operation, and is then not remembered either', async () => {
    void readEarly('old', async () => 'early'); vi.advanceTimersByTime(EARLY_MS + 1); expect(await earlyOr('old', async () => 'own')).toBe('own');
    const answer = Promise.withResolvers<string>(), remembered = readEarly('settled', () => answer.promise);
    portfolioSettled(); answer.resolve('early');
    expect(await remembered).toBeNull(); expect(await earlyOr('settled', async () => 'own')).toBe('own');
  });
  it('a change on that page drops what was read for it before, answered or not, and nothing of another page', async () => {
    void readEarly('automations:a', async () => 'before the rule'); const answer = Promise.withResolvers<string>(), remembered = readEarly('guardians:a', () => answer.promise); void readEarly('agents:connections:a', async () => 'agents');
    forgetPage('automations'); forgetPage('guardians'); answer.resolve('before the change');
    expect(await earlyOr('automations:a', async () => 'with the rule')).toBe('with the rule'); expect(await earlyOr('guardians:a', async () => 'own')).toBe('own'); expect(await remembered).toBeNull();
    expect(await earlyOr('agents:connections:a', async () => 'own')).toBe('agents');
    // Also when the page had already taken it: what it drew is not kept for the next visit.
    const taken = Promise.withResolvers<string>(), kept = readEarly('agents:connections:b', () => taken.promise), page = earlyOr('agents:connections:b', async () => 'own');
    forgetPage('agents'); taken.resolve('before the change'); expect(await page).toBe('before the change'); expect(await kept).toBeNull();
    // The last wallet disconnected: nothing of any page.
    void readEarly('agents:connections:c', async () => 'early'); void readEarly('history:c', async () => 'early'); forgetPages();
    expect([await earlyOr('agents:connections:c', async () => 'own'), await earlyOr('history:c', async () => 'own')]).toEqual(['own', 'own']);
  });
  it('a failure is not an answer: the page asks for itself, whether it failed before or after the page opened', async () => {
    expect(await readEarly('failed', async () => { throw new Error('DOWN'); })).toBeNull(); expect(await earlyOr('failed', async () => 'own')).toBe('own');
    const answer = Promise.withResolvers<string>(); void readEarly('failing', () => answer.promise);
    const page = earlyOr('failing', async () => 'own'); answer.reject(new Error('DOWN')); expect(await page).toBe('own');
    await expect(earlyOr('failing', async () => { throw new Error('ALSO_DOWN'); })).rejects.toThrow('ALSO_DOWN');
  });
});

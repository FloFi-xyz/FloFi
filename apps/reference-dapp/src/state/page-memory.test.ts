// SPDX-License-Identifier: AGPL-3.0-only
/** MASTER-003 P13: what a page showed is recalled only for exactly the identity it was read for, and a wallet proof drops everything. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';

const browser = new EventTarget(), tab = new EventTarget();
vi.stubGlobal('window', browser); vi.stubGlobal('document', tab);
const { forgetPage, forgetPages, keepPage, PAGE_KEPT_MS, recallPage } = await import('./page-memory');
beforeEach(() => forgetPages());
afterEach(() => vi.useRealTimers());

describe('page memory', () => {
  it('recalls the last answer of a page for its identity, and nothing for another account, wallet or an unknown one', () => {
    keepPage('agents', 'account-a', { connected: ['Claude'] });
    expect(recallPage('agents', 'account-a')).toEqual({ connected: ['Claude'] });
    for (const identity of ['account-b', '', null]) expect(recallPage('agents', identity)).toBeNull();
    expect(recallPage('positions', 'account-a')).toBeNull();
  });
  it('holds one identity per page: another account’s answer replaces the previous one', () => {
    keepPage('automations', 'account-a', 'rules of a'); keepPage('automations', 'account-b', 'rules of b');
    expect(recallPage('automations', 'account-a')).toBeNull(); expect(recallPage('automations', 'account-b')).toBe('rules of b');
  });
  it('drops an answer for no identity, an empty one, a page told to forget and one past its age', () => {
    vi.useFakeTimers();
    keepPage('positions', 'w', 'scan'); keepPage('positions', null, 'scan'); expect(recallPage('positions', 'w')).toBeNull();
    keepPage('positions', 'w', 'scan'); keepPage('positions', 'w', null); expect(recallPage('positions', 'w')).toBeNull();
    keepPage('positions', 'w', 'scan'); forgetPage('positions'); expect(recallPage('positions', 'w')).toBeNull();
    keepPage('positions', 'w', 'scan'); vi.advanceTimersByTime(60_001);
    expect(recallPage('positions', 'w', 60_000)).toBeNull(); expect(recallPage('positions', 'w')).toBe('scan');
    vi.advanceTimersByTime(PAGE_KEPT_MS); expect(recallPage('positions', 'w')).toBeNull(); expect(recallPage('positions', 'w', Infinity)).toBe('scan');
  });
  it('drops everything when the person comes back to this tab: another one may have signed out or changed the account', () => {
    for (const back of [() => browser.dispatchEvent(new Event('focus')), () => tab.dispatchEvent(new Event('visibilitychange'))]) {
      keepPage('agents', 'a', 1); keepPage('positions', 'w', 2); back();
      expect(recallPage('agents', 'a')).toBeNull(); expect(recallPage('positions', 'w')).toBeNull();
    }
  });
  it('drops everything when a wallet proves itself in this page', () => {
    keepPage('agents', 'a', 1); keepPage('positions', 'w', 2);
    browser.dispatchEvent(new Event(WALLET_PROOF_CHANGED));
    expect(recallPage('agents', 'a')).toBeNull(); expect(recallPage('positions', 'w')).toBeNull();
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: the tab's one copy of the person's Guardians: when it reads, what it keeps when a read fails, that an account never sees another's, and that a change is
 * over only when the list shows it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuardiansView } from '../automations/views';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { EVM_A, EVM_B, guardianRule, guardiansView, guardianView } from '../test-utils/guardian-fixture';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { forgetPages, keepPage, recallPage } from './page-memory';

const f = vi.hoisted(() => ({ privy: null as { ready: boolean; userId: string | null } | null, scope: null as string | null, read: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks, useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read() }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => f.privy }));
vi.mock('./product-bootstrap', () => ({ useProductBootstrap: () => ({ conversationScope: f.scope }) }));
vi.mock('../app/guardian-reads', () => ({ guardiansSnapshot: f.read }));
/** One window for the whole file, as in a tab: the page memory listens to it once. */
const browser = new EventTarget(), tab = Object.assign(new EventTarget(), { visibilityState: 'visible' });
vi.stubGlobal('window', browser); vi.stubGlobal('document', tab);
const { announceGuardianChange, GUARDIANS_POLL_MS, useGuardians } = await import('./guardians');
type Options = Parameters<typeof useGuardians>[0];

const rule = (name: string, owner = EVM_A) => guardianRule(owner, name === 'b' ? 'b' : 'a', guardianView(), { name });
const view = (name: string, over: Partial<GuardiansView> = {}) => guardiansView([rule(name)], over);
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const signal = (call: number) => (f.read.mock.calls[call] as [AbortSignal])[0];
const hosts: HookHarness[] = [];
/** One surface of the page. `see()` is what it draws now. */
function surface(options: Options = { enabled: true }) {
  const host = new HookHarness(); hosts.push(host);
  let given = options;
  const see = (next: Options = given) => { given = next; return host.render(() => useGuardians(given)); };
  return { see, names: () => see().view?.rules.map(item => item.name) ?? null, leave: () => { hosts.splice(hosts.indexOf(host), 1); host.unmount(); }, first: see() };
}
beforeEach(() => { vi.useFakeTimers(); forgetPages(); f.privy = { ready: true, userId: 'did:a' }; f.scope = 'scope-a'; tab.visibilityState = 'visible'; f.read.mockReset().mockImplementation(async () => view('one')); });
afterEach(() => { for (const host of hosts.splice(0)) host.unmount(); vi.useRealTimers(); });

describe('when it reads', () => {
  it('at once, then every 30 seconds while the tab is visible, and what is shown stays until the answer', async () => {
    const page = surface(); expect(page.first).toMatchObject({ view: null, read: false, code: null, off: false }); expect(f.read).toHaveBeenCalledTimes(1);
    await flush(); expect(page.see()).toMatchObject({ read: true }); expect(page.names()).toEqual(['one']);
    const next = deferred<GuardiansView>(); f.read.mockReturnValueOnce(next.promise);
    await vi.advanceTimersByTimeAsync(GUARDIANS_POLL_MS); expect(f.read).toHaveBeenCalledTimes(2); expect(page.names()).toEqual(['one']);
    // One question at a time: a slow answer is waited for, not asked again.
    await vi.advanceTimersByTimeAsync(GUARDIANS_POLL_MS); expect(f.read).toHaveBeenCalledTimes(2);
    next.resolve(view('two')); await flush(); expect(page.names()).toEqual(['two']);
    tab.visibilityState = 'hidden'; await vi.advanceTimersByTimeAsync(4 * GUARDIANS_POLL_MS); expect(f.read).toHaveBeenCalledTimes(2);
  });
  it('once when the person comes back to the tab, and never again after leaving the page', async () => {
    const page = surface(); await flush(); tab.visibilityState = 'hidden'; tab.dispatchEvent(new Event('visibilitychange')); expect(f.read).toHaveBeenCalledTimes(1);
    tab.visibilityState = 'visible'; tab.dispatchEvent(new Event('visibilitychange')); browser.dispatchEvent(new Event('focus')); expect(f.read).toHaveBeenCalledTimes(2);
    await flush(); page.leave(); browser.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(4 * GUARDIANS_POLL_MS); expect(f.read).toHaveBeenCalledTimes(2);
  });
  it('once for a change made in several wallets, after the last of them: an answer on its way was asked before it', async () => {
    const page = surface(), old = deferred<GuardiansView>(); await flush(); f.read.mockReturnValueOnce(old.promise); await vi.advanceTimersByTimeAsync(GUARDIANS_POLL_MS);
    for (const wallet of [EVM_A, EVM_B]) browser.dispatchEvent(new CustomEvent('flofi:automation-created', { detail: `${wallet.namespace}:${wallet.address}` }));
    f.read.mockImplementation(async () => view('new')); await flush(); expect(f.read).toHaveBeenCalledTimes(3); expect(signal(1).aborted).toBe(true);
    old.resolve(view('old')); await flush(); expect(page.names()).toEqual(['new']);
  });
  it('one request however many surfaces show them, and nothing where they are not wanted', async () => {
    const agents = surface(), chat = surface(), off = surface({ enabled: false }); await flush();
    expect(f.read).toHaveBeenCalledTimes(1); expect([agents.names(), chat.names(), off.names()]).toEqual([['one'], ['one'], null]);
    agents.leave(); await vi.advanceTimersByTimeAsync(GUARDIANS_POLL_MS); expect(f.read).toHaveBeenCalledTimes(2);
  });
  it('not every 30 seconds where nothing can change by itself: no Guardians on this deployment, or no wallet in this session', async () => {
    f.read.mockRejectedValue(new Error('AUTOMATIONS_NOT_ENABLED')); const page = surface(); await flush(); expect(page.see()).toMatchObject({ off: true, view: null, read: false });
    await vi.advanceTimersByTimeAsync(4 * GUARDIANS_POLL_MS); expect(f.read).toHaveBeenCalledTimes(1); page.leave();
    f.read.mockResolvedValue(guardiansView([])); const empty = surface(); await flush(); expect(empty.see()).toMatchObject({ read: true, off: false, view: { rules: [] } });
    await vi.advanceTimersByTimeAsync(4 * GUARDIANS_POLL_MS); expect(f.read).toHaveBeenCalledTimes(2);
  });
  it('asks once more for the wallet the page is about, when an answer had to leave it out', async () => {
    f.read.mockResolvedValue(view('one', { omittedWallets: 2 })); const page = surface({ enabled: true, wallet: EVM_B }); await flush(); page.see();
    expect(f.read.mock.calls.map(call => (call as unknown[])[1])).toEqual([null, { namespace: 'eip155', address: EVM_B.address }]);
    await flush(); page.see(); page.see(); expect(f.read).toHaveBeenCalledTimes(2);
    page.leave(); f.read.mockClear(); surface({ enabled: true, wallet: EVM_A }); await flush(); expect(f.read).toHaveBeenCalledTimes(1);
  });
});

describe('whose they are', () => {
  it('another account draws nothing of the last one, not even once, and a late answer of the last one is not heard', async () => {
    const page = surface(); await flush(); const late = deferred<GuardiansView>(), mine = deferred<GuardiansView>();
    f.read.mockReturnValueOnce(late.promise).mockReturnValueOnce(mine.promise); await vi.advanceTimersByTimeAsync(GUARDIANS_POLL_MS); expect(page.names()).toEqual(['one']);
    f.privy = { ready: true, userId: 'did:b' }; const seen: unknown[] = [], host = new HookHarness(); hosts.push(host);
    host.render(() => { const { view: drawn } = useGuardians({ enabled: true }); seen.push(drawn); }); expect(seen.every(drawn => drawn === null)).toBe(true);
    expect(page.see()).toMatchObject({ view: null, read: false }); expect(signal(1).aborted).toBe(true);
    late.resolve(view('of a')); await flush(); expect(page.names()).toBeNull();
    mine.resolve(view('of b')); await flush(); expect(page.names()).toEqual(['of b']);
    // Back to the first one: it starts from nothing too.
    f.privy = { ready: true, userId: 'did:a' }; f.read.mockReturnValueOnce(deferred<GuardiansView>().promise); expect(page.names()).toBeNull();
  });
  it('a wallet proof drops what was read before it: without an account it can be another person', async () => {
    f.privy = null; f.scope = null; const page = surface(); await flush(); expect(page.names()).toEqual(['one']);
    const next = deferred<GuardiansView>(); f.read.mockReturnValueOnce(next.promise); browser.dispatchEvent(new CustomEvent(WALLET_PROOF_CHANGED, { detail: { namespace: 'eip155' } }));
    expect(page.see()).toMatchObject({ view: null, read: false }); next.resolve(view('two')); await flush(); expect(page.names()).toEqual(['two']);
  });
  it('the next visit of the same account starts from what it last saw, held until it is read again; another account and a document of another one do not', async () => {
    surface().leave(); const page = surface(); await flush(); page.leave();
    const next = deferred<GuardiansView>(); f.read.mockReturnValueOnce(next.promise); const back = surface(); expect(back.first).toMatchObject({ read: false, view: { rules: [{ name: 'one' }] } });
    next.resolve(view('two')); await flush(); expect(back.see()).toMatchObject({ read: true }); expect(back.names()).toEqual(['two']); back.leave();
    f.read.mockReturnValue(deferred<GuardiansView>().promise); f.privy = { ready: true, userId: 'did:b' }; const other = surface(); expect(other.first.view).toBeNull(); other.leave();
    f.privy = { ready: true, userId: 'did:a' }; f.scope = 'scope-b'; expect(surface().first.view).toBeNull();
  });
  it('while Privy restores the session nothing is remembered as anyone’s, and the answer already asked for is kept when it is known', async () => {
    keepPage('guardians', JSON.stringify(['scope-a', 'did:a']), view('last visit')); f.privy = { ready: false, userId: null };
    const answer = deferred<GuardiansView>(); f.read.mockReturnValueOnce(answer.promise); const page = surface(); expect(page.first.view).toBeNull();
    f.privy = { ready: true, userId: 'did:a' }; page.see(); expect(page.see()).toMatchObject({ read: false, view: { rules: [{ name: 'last visit' }] } });
    answer.resolve(view('one')); await flush(); expect(page.names()).toEqual(['one']); expect(f.read).toHaveBeenCalledTimes(1);
    expect(recallPage<GuardiansView>('guardians', JSON.stringify(['scope-a', 'did:a']))?.rules[0]!.name).toBe('one');
  });
});

describe('when a read fails', () => {
  it('keeps what was read before it and says why; the next answer clears that', async () => {
    const page = surface(); await flush(); f.read.mockRejectedValueOnce(new Error('AUTOMATION_UNAVAILABLE')); await vi.advanceTimersByTimeAsync(GUARDIANS_POLL_MS);
    expect(page.see()).toMatchObject({ code: 'AUTOMATION_UNAVAILABLE', read: true, off: false }); expect(page.names()).toEqual(['one']);
    await vi.advanceTimersByTimeAsync(GUARDIANS_POLL_MS); expect(page.see().code).toBeNull();
  });
  it('a refusal ends what was shown, here and for the next visit', async () => {
    const page = surface(); await flush(); f.read.mockRejectedValue(new Error('BETA_SESSION_REQUIRED')); await vi.advanceTimersByTimeAsync(GUARDIANS_POLL_MS); expect(page.see()).toMatchObject({ view: null, code: 'BETA_SESSION_REQUIRED' });
    page.leave(); expect(surface().first.view).toBeNull();
  });
  it('a first read that fails never says there are none', async () => {
    f.read.mockRejectedValueOnce(new Error('AUTOMATION_UNAVAILABLE')); const page = surface(); await flush(); expect(page.see()).toMatchObject({ view: null, read: false, code: 'AUTOMATION_UNAVAILABLE' });
  });
  it('one wallet that did not answer keeps its Guardians in the list, named as not read', async () => {
    const both = guardiansView([rule('a'), rule('b', EVM_B)]); f.read.mockResolvedValueOnce(both); const page = surface(); await flush();
    f.read.mockResolvedValueOnce(guardiansView([rule('a')], { wallets: [EVM_A, EVM_B], unread: [{ ...EVM_B, code: 'AUTOMATION_UNAVAILABLE' }] })); await vi.advanceTimersByTimeAsync(GUARDIANS_POLL_MS);
    expect(page.names()).toEqual(['a', 'b']); expect(page.see().view!.unread).toHaveLength(1);
  });
});

describe('a change', () => {
  const paused = { ok: true as const, value: [{ ...EVM_A, ok: true, ruleId: 'aut_1', code: null }, { ...EVM_B, ok: false, ruleId: 'aut_2', code: 'AUTOMATION_VERSION_CONFLICT' }] };
  it('holds the page until the list shows it, tells every other list which wallet changed, and forgets what pages remember from before it', async () => {
    const page = surface(), told: string[] = []; await flush(); keepPage('automations', 'x', 'before'); const listen = (event: Event) => { told.push((event as CustomEvent<string>).detail); }; browser.addEventListener('flofi:automation-created', listen);
    const work = deferred<typeof paused>(), list = deferred<GuardiansView>(); let ended: unknown = null; f.read.mockReturnValueOnce(list.promise);
    const running = page.see().change(() => work.promise).then(result => { ended = result; }); expect(page.see().busy).toBe(true); expect(f.read).toHaveBeenCalledTimes(1);
    // One at a time, on every surface.
    expect(await surface().first.change(async () => paused)).toEqual({ ok: false, code: 'GUARDIAN_CHANGE_IN_PROGRESS' });
    work.resolve(paused); await flush(); expect([told, f.read.mock.calls.length, ended, page.see().busy, recallPage('automations', 'x')]).toEqual([[`eip155:${EVM_A.address}`], 2, null, true, null]);
    list.resolve(view('paused')); await running; expect([ended, page.see().busy, page.names()]).toEqual([paused, false, ['paused']]); browser.removeEventListener('flofi:automation-created', listen);
  });
  it('that fails, or is lost, frees the page with its code and reads the list again', async () => {
    const page = surface(); await flush(); expect(await page.see().change(async () => { throw new Error('offline'); })).toEqual({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
    expect([page.see().busy, f.read.mock.calls.length]).toEqual([false, 2]); expect(await page.see().change(async () => ({ ok: false, code: 'AUTOMATION_INPUT_INVALID' }))).toEqual({ ok: false, code: 'AUTOMATION_INPUT_INVALID' }); expect(f.read).toHaveBeenCalledTimes(3);
  });
  it('is over after a while even if the list is slow', async () => {
    const page = surface(); await flush(); f.read.mockReturnValueOnce(deferred<GuardiansView>().promise); let ended = false; void page.see().change(async () => paused).then(() => { ended = true; });
    await vi.advanceTimersByTimeAsync(7_000); expect([ended, page.see().busy]).toEqual([false, true]); await vi.advanceTimersByTimeAsync(1_100); expect([ended, page.see().busy]).toEqual([true, false]);
  });
  it('made by an account that left is not reported to the next one', async () => {
    const page = surface(), work = deferred<typeof paused>(); await flush(); const running = page.see().change(() => work.promise);
    f.privy = { ready: true, userId: 'did:b' }; page.see(); work.resolve(paused); expect(await running).toEqual({ ok: false, code: 'ACCOUNT_CHANGED' });
  });
  it('made elsewhere in the page is told the same way', async () => {
    surface(); await flush(); announceGuardianChange([{ ...EVM_A, ok: false }]); await flush(); expect(f.read).toHaveBeenCalledTimes(1);
    announceGuardianChange([{ ...EVM_A, ok: true }, { ...EVM_A, ok: true }]); await flush(); expect(f.read).toHaveBeenCalledTimes(2);
  });
});

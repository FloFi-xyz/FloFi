// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): whose figures are on screen. What was read for a person, a session or a wallet is never drawn for the next one, whatever the new read answers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { HookHarness } from '../test-utils/hook-harness';
import { forgetPages } from './page-memory';
import { resetSessionsForTests, sessionEnded } from './session-status';

const f = vi.hoisted(() => ({ read: vi.fn(), privy: { ready: true, userId: null as string | null }, scope: null as string | null }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../app/automation-action', () => ({ strategiesPerformance: f.read }));
vi.mock('../accounts/privy-context', () => ({ useFloFiPrivy: () => f.privy }));
vi.mock('./product-bootstrap', () => ({ useProductBootstrap: () => ({ conversationScope: f.scope }) }));
const { useStrategies } = await import('./strategies');

const A = { evm: `0x${'a'.repeat(40)}`, solana: null }, B = { evm: `0x${'b'.repeat(40)}`, solana: null }, browser = new EventTarget(), answer = (name: string) => ({ ok: true, value: { strategies: [{ name }], wallets: 1, unread: 0 } });
let host: HookHarness, wallets: { readonly evm: string | null; readonly solana: string | null }, enabled: boolean;
const see = () => { const { view, read, code } = host.render(() => useStrategies(wallets, enabled)); return { name: (view?.strategies[0] as { name: string } | undefined)?.name ?? null, read, code }; };
const settled = async () => { for (let i = 0; i < 3; i++) { see(); for (let n = 0; n < 20; n++) await Promise.resolve(); } return see(); };
const visit = () => { host.unmount(); host = new HookHarness(); };
beforeEach(() => { host = new HookHarness(); wallets = A; enabled = true; f.privy = { ready: true, userId: null }; f.scope = null; f.read.mockReset().mockResolvedValue(answer('of A')); vi.stubGlobal('window', browser); forgetPages(); resetSessionsForTests(); });
afterEach(() => { host.unmount(); vi.unstubAllGlobals(); });

describe('whose strategies are drawn', () => {
  it('another wallet, with no account signed in, starts from nothing, and stays so when its read fails', async () => {
    expect(await settled()).toEqual({ name: 'of A', read: true, code: null }); wallets = B; f.read.mockResolvedValue({ ok: false, code: 'AUTOMATION_UNAVAILABLE' });
    expect(see()).toEqual({ name: null, read: false, code: null }); expect(await settled()).toEqual({ name: null, read: false, code: 'AUTOMATION_UNAVAILABLE' });
  });
  it('a disconnected wallet leaves nothing behind for the one that comes next', async () => {
    await settled(); enabled = false; wallets = { evm: null, solana: null }; expect(see().name).toBeNull(); enabled = true; wallets = B; f.read.mockImplementation(() => new Promise(() => undefined)); expect((await settled()).name).toBeNull();
  });
  it('a session that ended, a wallet proof or another account drops it, and an answer asked for before is not heard', async () => {
    for (const change of [() => sessionEnded('eip155'), () => { browser.dispatchEvent(new Event(WALLET_PROOF_CHANGED)); }, () => { f.privy = { ready: true, userId: 'did:b' }; }]) {
      visit(); forgetPages(); f.privy = { ready: true, userId: 'did:a' }; let late: (value: unknown) => void = () => undefined; f.read.mockReset().mockImplementationOnce(() => new Promise(done => { late = done; })).mockResolvedValue(answer('after'));
      await settled(); change(); see(); late(answer('of before')); expect((await settled()).name).toBe('after');
    }
  });
  it('a failed refresh of the same wallet keeps what was read and says so; a refusal keeps nothing, here or for the next visit', async () => {
    await settled(); f.read.mockResolvedValue({ ok: false, code: 'AUTOMATION_UNAVAILABLE' }); host.render(() => useStrategies(wallets, enabled)).retry(); expect(await settled()).toEqual({ name: 'of A', read: false, code: 'AUTOMATION_UNAVAILABLE' });
    f.read.mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' }); host.render(() => useStrategies(wallets, enabled)).retry(); expect((await settled()).name).toBeNull(); visit(); expect(see().name).toBeNull();
  });
});
it('the next visit draws what the last one read for the same wallet, as remembered, and reads again', async () => {
  await settled(); visit(); expect(see()).toEqual({ name: 'of A', read: false, code: null }); expect(await settled()).toMatchObject({ read: true }); expect(f.read).toHaveBeenCalledTimes(2); visit(); wallets = B; expect(see().name).toBeNull();
});
it('there is something to wait for with a wallet, a session, or while it is not known whether there is one', () => {
  const expected = () => host.render(() => useStrategies(wallets, enabled)).expected; expect(expected()).toBe(true); wallets = { evm: null, solana: null }; expect(expected()).toBe(false);
  f.scope = 'account'; expect(expected()).toBe(true); f.scope = null; f.privy = { ready: false, userId: null }; expect(expected()).toBe(true); f.privy = { ready: true, userId: 'did:a' }; expect(expected()).toBe(true);
});
it('the first identity known is the one already asked for: one read, not two', async () => { f.privy = { ready: false, userId: null }; await settled(); f.privy = { ready: true, userId: 'did:a' }; expect(await settled()).toMatchObject({ name: 'of A', read: true }); expect(f.read).toHaveBeenCalledOnce(); });

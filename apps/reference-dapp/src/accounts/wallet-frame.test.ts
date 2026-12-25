// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P04): a new account saw Privy's "All set! Your account is secured." twice. The stand-in does what @privy-io/react-auth 3.53.1 does (read in its bundle): the
 * function `useCreateWallet` returns keeps the wallet frame of ITS render; without one it waits up to 30 seconds for the frame to load from then on, and opens that window when it does not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWalletFrame, WALLET_FRAME_WAIT_MS } from './wallet-frame';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
function privy() {
  let frame = false, waiting: ((loaded: boolean) => void) | null = null, windows = 0;
  const useCreateWallet = (address: string) => { const seen = frame; return async () => {
    await new Promise(resolve => setTimeout(resolve, 300)); // it reads the session again first
    const loaded = seen || await Promise.race([new Promise<boolean>(resolve => { waiting = resolve; }), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 30_000))]);
    waiting = null; if (!loaded) windows++;
    return address; }; };
  return { render: () => ({ evm: useCreateWallet('0xevm'), solana: useCreateWallet('solana') }), ready: () => frame, load: () => { frame = true; waiting?.(true); }, windows: () => windows };
}
const settled = async <T,>(work: Promise<T>, ms: number) => { let value: T | 'PENDING' = 'PENDING'; void work.then(done => { value = done; }); await vi.advanceTimersByTimeAsync(ms); return value; };

describe('creating the wallets of a new account', () => {
  it('Privy alone: the function kept from the sign-in opens its window once per wallet, though the frame loaded meanwhile', async () => {
    const sdk = privy(), kept = sdk.render(); sdk.load();
    expect(await settled(kept.evm().then(() => kept.solana()), 61_000)).toBe('solana'); expect(sdk.windows()).toBe(2);
  });
  it('waits for the frame and creates with the function of that render: no window at all, and no 30 seconds', async () => {
    const sdk = privy(), frame = createWalletFrame(sdk.render()), both = frame.create('evm').then(evm => frame.create('solana').then(solana => [evm, solana]));
    expect(await settled(both, 1_000)).toBe('PENDING');
    sdk.load(); frame.rendered(sdk.render(), sdk.ready());
    expect(await settled(both, 700)).toEqual(['0xevm', 'solana']); expect(sdk.windows()).toBe(0);
  });
  it('a readiness that goes away while the first wallet connects does not hold the second: the frame stays loaded', async () => {
    const sdk = privy(), frame = createWalletFrame(sdk.render()); sdk.load(); frame.rendered(sdk.render(), true); frame.rendered(sdk.render(), false);
    expect(await settled(frame.create('solana'), 400)).toBe('solana'); expect(sdk.windows()).toBe(0);
  });
  it('a frame that never reports itself is not waited for for ever: Privy is asked anyway, as before', async () => {
    const sdk = privy(), frame = createWalletFrame(sdk.render()); sdk.load(); frame.rendered(sdk.render(), false);
    const work = frame.create('evm'); expect(await settled(work, WALLET_FRAME_WAIT_MS - 1)).toBe('PENDING'); expect(await settled(work, 400)).toBe('0xevm'); expect(sdk.windows()).toBe(0);
  });
  it('nothing is created when the session it was asked for ended during the wait', async () => {
    const sdk = privy(), frame = createWalletFrame(sdk.render()); let live = true; const work = frame.create('evm', () => live).catch(cause => (cause as Error).message);
    live = false; sdk.load(); frame.rendered(sdk.render(), true); expect(await settled(work, 400)).toBe('PRIVY_SESSION_REQUIRED');
  });
  it('KAN-128: EVM ready does not release a Solana create; each ecosystem waits for its own frame', async () => {
    const sdk = privy(), frame = createWalletFrame(sdk.render());
    const solana = frame.create('solana');
    frame.rendered(sdk.render(), { evm: true, solana: false });
    expect(await settled(solana, 1_000)).toBe('PENDING');
    sdk.load(); frame.rendered(sdk.render(), { evm: true, solana: true });
    expect(await settled(solana, 400)).toBe('solana'); expect(sdk.windows()).toBe(0);
  });
});

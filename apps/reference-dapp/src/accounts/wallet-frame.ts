// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P04): creating an embedded wallet only once Privy's wallet frame is up, with the function of the page's latest render.
 *
 * BUILD-FLOFI-PRODUCT-FIX-012 (P01 / KAN-128): EVM and Solana frames load separately (`useWallets().ready` vs Solana `useWallets().ready`).
 * Waiting on EVM alone, then creating Solana after 20 s, was the first-attempt "could not prepare your wallet" on email onboarding.
 *
 * @privy-io/react-auth (3.53.1) keeps the frame inside each `createWallet` it returns. One kept from the sign-in, before the frame loaded, never sees it: it waits 30 seconds and then opens
 * Privy's own window to create the wallet, which ends in "All set! Your account is secured." FloFi creates one wallet per ecosystem, so a new account saw it twice, a minute apart.
 * `showWalletUIs` plays no part in it and stays on: every signature keeps Privy's confirmation.
 */
import type { WalletEcosystem } from '../wallet/wallet-registry';

/** How long the frame is waited for before Privy is asked anyway (its own wait and window then apply, as they did before). */
export const WALLET_FRAME_WAIT_MS = 20_000;
export type WalletCreators<T> = Readonly<Record<WalletEcosystem, () => Promise<T>>>;
/** Boolean ready still means both ecosystems (FIX-010 callers). Per-ecosystem ready waits only for that frame. */
export type WalletFrameReady = boolean | { readonly evm: boolean; readonly solana: boolean };
const ECOSYSTEMS: readonly WalletEcosystem[] = ['evm', 'solana'];
export function createWalletFrame<T>(first: WalletCreators<T>) {
  let creators = first;
  const up: Record<WalletEcosystem, boolean> = { evm: false, solana: false };
  const waiters: Record<WalletEcosystem, Array<() => void>> = { evm: [], solana: [] };
  const readyOf = (ready: WalletFrameReady, ecosystem: WalletEcosystem) => typeof ready === 'boolean' ? ready : ready[ecosystem];
  return {
    /** The functions of this render, and whether Privy says its frame is up. Once up it stays up: that readiness also goes away while a new wallet connects. */
    rendered(next: WalletCreators<T>, ready: WalletFrameReady) {
      creators = next;
      for (const ecosystem of ECOSYSTEMS) {
        if (readyOf(ready, ecosystem) && !up[ecosystem]) {
          up[ecosystem] = true;
          for (const open of waiters[ecosystem]) open();
          waiters[ecosystem] = [];
        }
      }
    },
    async create(ecosystem: WalletEcosystem, live: () => boolean = () => true): Promise<T> {
      if (!up[ecosystem]) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          new Promise<void>(resolve => { waiters[ecosystem].push(resolve); }),
          new Promise<void>(resolve => { timer = setTimeout(resolve, WALLET_FRAME_WAIT_MS); }),
        ]);
        clearTimeout(timer);
        if (!live()) throw new Error('PRIVY_SESSION_REQUIRED');
      }
      return creators[ecosystem]();
    },
  };
}

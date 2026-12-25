// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P04): creating an embedded wallet only once Privy's wallet frame is up, with the function of the page's latest render.
 *
 * @privy-io/react-auth (3.53.1) keeps the frame inside each `createWallet` it returns. One kept from the sign-in, before the frame loaded, never sees it: it waits 30 seconds and then opens
 * Privy's own window to create the wallet, which ends in "All set! Your account is secured." FloFi creates one wallet per ecosystem, so a new account saw it twice, a minute apart.
 * `showWalletUIs` plays no part in it and stays on: every signature keeps Privy's confirmation.
 */
import type { WalletEcosystem } from '../wallet/wallet-registry';

/** How long the frame is waited for before Privy is asked anyway (its own wait and window then apply, as they did before). */
export const WALLET_FRAME_WAIT_MS = 20_000;
export type WalletCreators<T> = Readonly<Record<WalletEcosystem, () => Promise<T>>>;
export function createWalletFrame<T>(first: WalletCreators<T>) {
  let creators = first, up = false, open: () => void = () => undefined;
  const loaded = new Promise<void>(resolve => { open = resolve; });
  return {
    /** The functions of this render, and whether Privy says its frame is up (`useWallets().ready`). Once up it stays up: that readiness also goes away while a new wallet connects. */
    rendered(next: WalletCreators<T>, ready: boolean) { creators = next; if (ready && !up) { up = true; open(); } },
    async create(ecosystem: WalletEcosystem, live: () => boolean = () => true): Promise<T> {
      if (!up) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([loaded, new Promise<void>(resolve => { timer = setTimeout(resolve, WALLET_FRAME_WAIT_MS); })]);
        clearTimeout(timer);
        if (!live()) throw new Error('PRIVY_SESSION_REQUIRED');
      }
      return creators[ecosystem]();
    },
  };
}

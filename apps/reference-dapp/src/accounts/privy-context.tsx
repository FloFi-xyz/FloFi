// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-PRIVY-UX-001: the light half of FloFi's Privy browser side: the `useFloFiPrivy()` interface, its React context and the
 * page registry the wallet providers read, plus Privy's error-code mapping. It imports no Privy SDK and no server action, so components that
 * only need to know whether Privy is ready (Authorize, Disconnect, the top bar) stay small and independent of the provider. The provider
 * itself (official `@privy-io/react-auth`, or the MOCKED loopback stand-in) is `privy-client.tsx`.
 */
import { createContext, useContext, useEffect } from 'react';
import type { WalletEcosystem } from '../wallet/wallet-registry';
import { usesFloFiWallet } from '../wallet/flofi-wallet-channel';

export type PrivyEmbedded = { readonly ecosystem: WalletEcosystem; readonly address: string; readonly imported: boolean };
/** Display metadata only. An SDK connection does not establish a FloFi execution session. */
export type PrivyExternalWallet = { readonly ecosystem: WalletEcosystem; readonly address: string;
  readonly name: string; readonly icon: string | null; readonly chainId: string | null;
  readonly connectionRef?: object };
export type PrivyExternalWallets = { readonly ready: Readonly<Record<WalletEcosystem, boolean>>; readonly connected: readonly PrivyExternalWallet[] };
export type PrivyLoginEvent = { readonly wasAlreadyAuthenticated: boolean };
/** An unsigned EIP-1559 transaction FloFi asks Privy to sign (every field already checked against the reviewed attempt). */
export type PrivyEvmTransaction = { readonly to: string; readonly value: string; readonly data: string; readonly chainId: number; readonly nonce: string;
  readonly gas: string; readonly maxFeePerGas: string; readonly maxPriorityFeePerGas: string;
  /** MASTER-003 (P02): the owner's signed EIP-7702 authorization on this chain: Privy then signs a type-4 transaction that carries exactly it. */
  readonly authorization?: { readonly contractAddress: string; readonly nonce: string; readonly signature: string } };
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: EIP-712 typed data FloFi asks Privy to sign (`types` declare `EIP712Domain`), already matched by
 * FloFi's server to the reviewed attempt it belongs to (a 0x Gasless trade or its gasless approval).
 */
export type PrivyTypedData = { readonly types: Readonly<Record<string, readonly { readonly name: string; readonly type: string }[]>>;
  readonly domain: Readonly<Record<string, unknown>>; readonly primaryType: string; readonly message: Readonly<Record<string, unknown>> };
/**
 * Owner requirement (FloFi Wallet + Circle): the EIP-7702 authorization tuple FloFi asks Privy to sign (a specific chain, the contract the address
 * designates, the account's nonce), already matched by FloFi's server to a reviewed Circle-paid group's upgrade after the person's consent.
 */
export type PrivyAuthorization = { readonly chainId: number; readonly contractAddress: string; readonly nonce: bigint };
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): the person's automation wallets, apart from their FloFi Wallet. The only wallets here a FloFi key is ever added to, by the
 * person, under a policy they own (`delegation/automation-wallet.ts`). They are not in `embedded`, so nothing connects to one, shows it as the person's wallet or signs a workflow with it.
 */
export type PrivyAutomationWallets = {
  /** Public addresses, the oldest first. */ readonly wallets: readonly string[];
  /** A further EVM wallet of the person. Their FloFi Wallet has to exist first (Privy numbers them). */ readonly create: () => Promise<{ readonly address: string }>;
  /** The statement of what the wallet may do, and a transaction that returns its funds: each on Privy's own confirmation screen. */
  readonly signTypedData: (address: string, typedData: PrivyTypedData, review?: PrivyReview) => Promise<string>;
  readonly signTransaction: (address: string, tx: PrivyEvmTransaction, review?: PrivyReview) => Promise<string>;
  /** Adds FloFi's key, which can then sign only what the policy allows. Never without a policy. */ readonly addSigner: (address: string, signer: { readonly signerId: string; readonly policyId: string }) => Promise<void>;
  /** Takes every key other than the person's own off the wallet. */ readonly removeSigners: (address: string) => Promise<void>;
  /** The same on Solana (BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002): signers are added and taken off by the two above. Absent where a stand-in has none. */
  readonly solana?: { readonly wallets: readonly string[]; readonly create: () => Promise<{ readonly address: string }>;
    /** The statement, as text on Privy's screen. The signature comes back as 0x-hex. */ readonly signMessage: (address: string, message: string, review?: PrivyReview) => Promise<string>;
    /** A whole transaction in base64, signed. */ readonly signTransaction: (address: string, transaction: string, review?: PrivyReview) => Promise<string> } | undefined;
};
/** What Privy's confirmation screen states about a transaction: FloFi's server-built summary of the reviewed attempt. */
export type PrivyReview = { readonly title: string; readonly action: string; readonly description: string; /** Signed now and sent on a later date (ADR-0014). */ readonly later?: boolean };
export type FloFiPrivy = {
  readonly ready: boolean;
  readonly authenticated: boolean;
  /** The Privy user id (public DID), or null while signed out. */
  readonly userId: string | null;
  /** The person's embedded wallets as Privy reports them in this browser (public addresses). */
  readonly embedded: readonly PrivyEmbedded[];
  readonly externalWallets?: PrivyExternalWallets | undefined;
  /** Whether this page can ask Privy to sign with this embedded wallet now (it is one of the person's and Privy has loaded it). */
  readonly canSign: (ecosystem: WalletEcosystem, address: string) => boolean;
  readonly getAccessToken: () => Promise<string | null>;
  /** Called after each completed Privy sign-in in this page (also after Google's redirect back). */
  readonly onLogin: (listener: (event: PrivyLoginEvent) => void) => () => void;
  readonly onLoginError: (listener: (code: string) => void) => () => void;
  readonly loginWithOAuth: (provider: 'google' | 'apple') => Promise<void>;
  readonly sendEmailCode: (email: string) => Promise<void>;
  readonly loginWithEmailCode: (code: string) => Promise<void>;
  /** Opens Privy's wallet chooser (injected EVM and Solana wallets) for Sign-In With Ethereum / Solana. */
  readonly loginWithWallet: () => void;
  readonly createWallet: (ecosystem: WalletEcosystem) => Promise<{ readonly address: string }>;
  /** Create a user-owned native SegWit wallet. The server verifies its association with the current FloFi account. */
  readonly createBitcoinWallet?: () => Promise<void>;
  readonly exportBitcoinWallet?: (address: string) => Promise<void>;
  readonly importWallet: (ecosystem: WalletEcosystem, privateKey: string) => Promise<{ readonly address: string }>;
  /** Opens Privy's own export screen (the key is shown in Privy's frame, never to FloFi). */
  readonly exportWallet: (ecosystem: WalletEcosystem, address: string) => Promise<void>;
  readonly signEvmTransaction: (address: string, tx: PrivyEvmTransaction, review?: PrivyReview) => Promise<string>;
  readonly signEvmMessage: (address: string, message: string) => Promise<string>;
  /** `eth_signTypedData_v4` with the embedded EVM wallet, Privy's confirmation showing FloFi's server summary; returns the 65-byte signature. */
  readonly signEvmTypedData: (address: string, typedData: PrivyTypedData, review?: PrivyReview) => Promise<string>;
  /**
   * Owner requirement: an EIP-7702 authorization with the embedded EVM wallet (Privy's `useSign7702Authorization`; embedded wallets only). Privy
   * 3.53.1 shows NO confirmation screen for it (it signs the authorization digest with `secp256k1_sign`, and takes no UI options): FloFi's own
   * consent step, recorded by its server, is the person's confirmation. Returns the 65-byte r ‖ s ‖ v signature of exactly the tuple asked for.
   */
  readonly signEvmAuthorization: (address: string, authorization: PrivyAuthorization) => Promise<string>;
  readonly signSolanaTransaction: (address: string, transaction: Uint8Array, review?: PrivyReview) => Promise<Uint8Array>;
  readonly signSolanaMessage: (address: string, message: Uint8Array) => Promise<Uint8Array>;
  readonly logout: () => Promise<void>;
  /** ADR-0012. Optional: a page or stand-in without it offers no automatic mode. */
  readonly automation?: PrivyAutomationWallets | undefined;
  /**
   * BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: link another sign-in method to the signed-in Privy user, on the Sign-in methods page only (the only page
   * that completes a link return). Google navigates away and back; the outcome then arrives through `onLinkResult`. The email code links in
   * place. Optional: a page or stand-in without them offers no linking. FloFi's server decides what was linked (`syncSignInMethods`).
   */
  readonly linkWithOAuth?: (provider: 'google') => Promise<void>;
  readonly sendLinkEmailCode?: (email: string) => Promise<void>;
  readonly linkWithEmailCode?: (code: string) => Promise<void>;
  readonly onLinkResult?: (listener: (result: PrivyLinkResult) => void) => () => void;
};
/** The browser's hint about a link's outcome (never authority: the server's sync decides). */
export type PrivyLinkResult = { readonly status: 'linked' } | { readonly status: 'error'; readonly code: string };

const Context = createContext<FloFiPrivy | null>(null);
/** The page's current FloFi Privy interface, for the wallet providers (they live outside React; src/wallet/flofi-privy-signer.ts). */
let current: FloFiPrivy | null = null;
export const currentFloFiPrivy = () => current;
export function Registrar() {
  const value = useContext(Context);
  useEffect(() => { current = value; return () => { if (current === value) current = null; }; }, [value]);
  return null;
}
/** Whether this deployment offers FloFi accounts (then Disconnect always ends the account session and returns to `/login`). */
const AccountsContext = createContext(false);
export const useAccountsOffered = () => useContext(AccountsContext);
/** FloFi's Privy interface, or null on a deployment without Privy (pages then say what is unavailable). */
export const useFloFiPrivy = () => useContext(Context);
export { Context as FloFiPrivyContext, AccountsContext as FloFiAccountsContext };

/**
 * What `canSign` reads (issue #149). `ready` (`usePrivy().ready`) only says Privy's session has loaded; the embedded wallets load after it.
 * `evmWalletsReady` is Privy's own EVM readiness (`useWallets().ready` of `@privy-io/react-auth`: its wallet frame is up and the
 * person's embedded EVM wallets are loaded), `solanaWalletsReady` the Solana one (`useWallets().ready` of `/solana`), and `solanaWallets`
 * the addresses of Privy's own embedded Solana wallet objects.
 */
export type PrivySigningReadiness = { readonly ready: boolean; readonly authenticated: boolean; readonly embedded: readonly PrivyEmbedded[];
  readonly evmWalletsReady: boolean; readonly solanaWalletsReady: boolean; readonly solanaWallets: readonly string[] };
/**
 * Whether the page can ask Privy to sign with `address` now: signed in, one of the person's embedded wallets, and Privy itself reports that
 * ecosystem's wallets ready. A pure function of the current readiness: the provider recomputes it whenever Privy's readiness changes, so it
 * is never "can sign" before Privy is ready and never stays "not ready" after. It decides only what the page offers; every signature still
 * goes through the signing gate and Privy's own confirmation screen.
 */
export function privyCanSign(state: PrivySigningReadiness, ecosystem: WalletEcosystem, address: string): boolean {
  if (!state.ready || !state.authenticated) return false;
  const canonical = ecosystem === 'evm' ? address.toLowerCase() : address;
  if (!state.embedded.some(wallet => wallet.ecosystem === ecosystem && wallet.address === canonical)) return false;
  return ecosystem === 'evm' ? state.evmWalletsReady : state.solanaWalletsReady && state.solanaWallets.includes(address);
}

/** Why this page cannot sign with `address` now: not one of the person's Privy wallets here, or Privy has not finished loading it. */
export function floFiPrivyWalletIssue(privy: FloFiPrivy | null, ecosystem: WalletEcosystem, address: string): string {
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): FloFi Wallet connects before Privy has loaded; a signed-in person was told to sign in again.
  if (privy && !privy.ready) return 'FLOFI_WALLET_NOT_READY';
  if (!privy?.authenticated) return 'FLOFI_WALLET_SIGN_IN_REQUIRED';
  const listed = privy.embedded.some(wallet => wallet.ecosystem === ecosystem && wallet.address === (ecosystem === 'evm' ? address.toLowerCase() : address));
  return listed ? 'FLOFI_WALLET_NOT_READY' : 'FLOFI_WALLET_ACCOUNT_MISMATCH';
}

/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): why FloFi Wallet cannot be asked to sign with `address` right now, or null (null for every other wallet). A flow reads it before it
 * creates a run or prepares a group, never after.
 */
export function floFiSignerIssue(ecosystem: WalletEcosystem, address: string | null | undefined): string | null {
  if (!address || !usesFloFiWallet(address) || current?.canSign(ecosystem, address)) return null;
  return floFiPrivyWalletIssue(current, ecosystem, address);
}

/**
 * Privy's login events, kept for the first subscriber when one comes before anyone listens: Privy reports a login it just completed (an
 * OAuth return) or a session that already existed while it initializes, which can be before the page subscribes. A lost "already
 * authenticated" event would leave a leftover session neither used nor ended; a lost completion would leave sign-in waiting.
 */
export function createLoginChannel() {
  const listeners = new Set<(event: PrivyLoginEvent) => void>();
  let pending: PrivyLoginEvent | null = null;
  return {
    emit(event: PrivyLoginEvent) {
      if (!listeners.size) { pending = event; return; }
      for (const listener of [...listeners]) listener(event);
    },
    subscribe(listener: (event: PrivyLoginEvent) => void): () => void {
      listeners.add(listener);
      if (pending) { const event = pending; pending = null; queueMicrotask(() => { if (listeners.has(listener)) listener(event); }); }
      return () => { listeners.delete(listener); };
    },
  };
}

const PRIVY_CODES: readonly [RegExp, string][] = [
  // PR #254 follow-up (Google sign-in reports): @privy-io/react-auth (3.51.0, 3.53.1) refuses to START Google OAuth inside an app's embedded browser (a React
  // Native WebView such as a wallet app's browser, or the Facebook/Instagram/Snapchat/LinkedIn browsers) and where this site cannot use local
  // storage: "It looks like you're using an in-app browser.  To log in, please try again using an external browser." It reached the person as
  // the generic "Sign-in did not complete. Try again.", and every retry failed the same way. It now says what to do instead (nothing is bypassed).
  [/in-app browser|external browser/i, 'PRIVY_OAUTH_EMBEDDED_BROWSER'],
  // BUILD-FLOFI-PRODUCT-FIX-010 (P01): the return address is not one of the app's allowed ones, matched whole. No retry changes it (docs/deploy/ENVIRONMENT.md §5j).
  [/redirect url is not allowed/i, 'PRIVY_RETURN_ADDRESS_REFUSED'],
  // Authentication UX & Login Regression Fix (P0): Privy's real SDK refuses a login while a session is already open ("Attempted to log in, but
  // user is already logged in", "User already authenticated") and an OAuth completion it no longer tracks ("no OAuth flow is in progress").
  // These used to reach the person as the generic "Sign-in did not complete"; the sign-in page now ends that session and says so.
  [/already (logged in|authenticated)|no oauth flow is in progress/i, 'PRIVY_SIGN_IN_INTERRUPTED'],
  [/exited|closed|cancel|rejected|denied|user_exited/i, 'PRIVY_USER_CANCELLED'],
  [/already has (an )?(embedded|imported)/i, 'PRIVY_WALLET_LIMIT'],
  [/invalid.*(private )?key|private key/i, 'PRIVY_PRIVATE_KEY_INVALID'],
  [/code|otp/i, 'PRIVY_EMAIL_CODE_INVALID'],
  [/not (logged|authenticated)|must be authenticated|no user/i, 'PRIVY_SESSION_REQUIRED'],
  [/network|fetch|timeout|unavailable/i, 'PRIVY_UNAVAILABLE'],
];
/** A stable FloFi code for a Privy error (never the provider's own text, which could echo input). */
export function privyErrorCode(cause: unknown, fallback = 'PRIVY_REQUEST_FAILED'): string {
  // BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: Privy's own link codes, matched exactly before any wording (the error's data, which can name the
  // other user, is never read or shown).
  const code = cause instanceof Error || (cause && typeof cause === 'object') ? (cause as { privyErrorCode?: unknown }).privyErrorCode : cause;
  if (code === 'linked_to_another_user' || code === 'account_transfer_required') return 'FLOFI_SIGN_IN_METHOD_HELD_ELSEWHERE';
  if (code === 'cannot_link_more_of_type') return 'FLOFI_SIGN_IN_METHOD_ALREADY_LINKED';
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): Privy (3.51.0, 3.53.1) wraps every failure of its Solana transaction screen, the person's own cancel included. Only that exact
  // sentence proves a cancel (the screen then holds no signature); every other wrapped failure may have signed and stays unknown.
  if (code === 'transaction_failure' && cause instanceof Error && cause.cause instanceof Error
    && /^User exited the modal before submitting the transaction\.?$/.test(cause.cause.message)) return 'PRIVY_USER_CANCELLED';
  const text = cause instanceof Error ? `${cause.message} ${(cause as { privyErrorCode?: string }).privyErrorCode ?? ''}` : typeof cause === 'string' ? cause : '';
  if (/^[A-Z][A-Z0-9_]{2,80}$/.test(text.trim())) return text.trim();
  if (/linked_to_another_user|account_transfer_required/.test(text)) return 'FLOFI_SIGN_IN_METHOD_HELD_ELSEWHERE';
  if (/cannot_link_more_of_type/.test(text)) return 'FLOFI_SIGN_IN_METHOD_ALREADY_LINKED';
  return PRIVY_CODES.find(([pattern]) => pattern.test(text))?.[1] ?? fallback;
}

/** Export surfaces consume a fixed set of codes. Never propagate provider error objects or messages. */
export function privyExportErrorCode(cause: unknown): string {
  const code = privyErrorCode(cause, 'PRIVY_WALLET_EXPORT_FAILED');
  const detail = cause instanceof Error ? cause.message : '';
  if (code === 'FLOFI_WALLET_POPUP_BLOCKED' || /popup.*block|block.*popup/i.test(detail)) return 'FLOFI_WALLET_POPUP_BLOCKED';
  if (code === 'PRIVY_USER_CANCELLED' || code === 'PRIVY_SESSION_REQUIRED' || code === 'FLOFI_WALLET_ACCOUNT_MISMATCH') return code;
  return 'PRIVY_WALLET_EXPORT_FAILED';
}

/** One SDK invocation, including a dismissal where the SDK's promise stays pending.
 * An initial closed state or a FloFi wrapper close does not end a provider session. */
export function createExportSession() {
  let session: { opened: boolean; dismiss(): void } | null = null;
  return {
    active: () => session !== null,
    observe(open: boolean) {
      if (!session) return;
      if (open) session.opened = true;
      else if (session.opened) session.dismiss();
    },
    async run(start: () => Promise<void>) {
      if (session) throw new Error('PRIVY_EXPORT_IN_PROGRESS');
      const closed = new Promise<void>((_, reject) => {
        session = { opened: false, dismiss: () => reject(new Error('User exited the modal')) };
      });
      try { await Promise.race([start(), closed]); }
      finally { session = null; }
    },
  };
}

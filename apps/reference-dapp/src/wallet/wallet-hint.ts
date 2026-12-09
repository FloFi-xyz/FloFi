// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-UX-001: which ecosystems had a wallet session the last time this browser used FloFi — only the words `evm` and/or `solana`,
 * never an address, a provider or anything that identifies the owner. The server reads it so the first frame of /app shows a neutral "restoring"
 * wallet slot instead of a false "Wallet not connected" while a remembered session reconnects. It is a presentation hint only: it grants nothing,
 * restores nothing by itself and is never trusted for authorization (each store still asks the wallet itself).
 */
export type WalletHintEcosystem = 'evm' | 'solana';
export const WALLET_HINT_COOKIE = 'flofi_wallet_hint';
export const SELECTED_WALLET_COOKIE = 'flofi_wallet_selected';
const PRIVY_SOLANA_WALLET_HINT = 'flofi.privy-solana-wallet.v1';
const NATIVE_WALLET_SELECTION = 'flofi.wallet-native-selection.v1';
const ECOSYSTEMS: readonly WalletHintEcosystem[] = ['evm', 'solana'];
const ONE_YEAR = 60 * 60 * 24 * 365;

/** The ecosystems a cookie value names (anything else is ignored). */
export function parseWalletHint(value: string | null | undefined): readonly WalletHintEcosystem[] {
  if (typeof value !== 'string' || value.length > 32) return [];
  const words = new Set(value.split(/[\s+.]+/));
  return ECOSYSTEMS.filter(ecosystem => words.has(ecosystem));
}
function currentHint(): readonly WalletHintEcosystem[] {
  return parseWalletHint(readCookie(WALLET_HINT_COOKIE));
}
function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const entry = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`));
    return entry ? decodeURIComponent(entry.slice(name.length + 1)) : null;
  } catch { return null; }
}
/** Records (or forgets, after the owner's explicit Disconnect in FloFi) that an ecosystem had a session in this browser. */
export function rememberWalletHint(ecosystem: WalletHintEcosystem, present: boolean): void {
  if (typeof document === 'undefined') return;
  try {
    const current = currentHint();
    if (current.includes(ecosystem) === present) return;
    const next = ECOSYSTEMS.filter(item => item === ecosystem ? present : current.includes(item));
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = next.length ? `${WALLET_HINT_COOKIE}=${next.join('.')}; Path=/; Max-Age=${ONE_YEAR}; SameSite=Lax${secure}`
      : `${WALLET_HINT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  } catch { /* A presentation hint only: without it the slot simply starts as "Connect Wallet". */ }
}

/** An explicit wallet choice selects a header ecosystem, independently of the workflow signer. Only the ecosystem is persisted. */
export const parseSelectedWallet = (value: string | null | undefined): WalletHintEcosystem | null => value === 'evm' || value === 'solana' ? value : null;
let selectedWallet: WalletHintEcosystem | null | undefined;
let selectionEpoch = 0;
const listeners = new Set<() => void>();
export const currentSelectedWallet = () => selectedWallet === undefined ? parseSelectedWallet(readCookie(SELECTED_WALLET_COOKIE)) : selectedWallet;
export function subscribeSelectedWallet(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function setSelectedWallet(ecosystem: WalletHintEcosystem | null): void {
  selectedWallet = ecosystem;
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${SELECTED_WALLET_COOKIE}=${ecosystem ?? ''}; Path=/; Max-Age=${ecosystem ? ONE_YEAR : 0}; SameSite=Lax${secure}`;
  } catch { /* The current page still reflects the choice. */ }
  for (const listener of listeners) listener();
}
/** Applying a successful result is safe only while it is still the person's latest explicit choice. */
export function beginWalletSelection(ecosystem: WalletHintEcosystem): () => void {
  const epoch = ++selectionEpoch;
  return () => { if (epoch === selectionEpoch) setSelectedWallet(ecosystem); };
}
export function forgetWalletSelection(ecosystem?: WalletHintEcosystem): void {
  ++selectionEpoch;
  if (!ecosystem || currentSelectedWallet() === ecosystem) setSelectedWallet(null);
  clearNativeWalletSelection();
}

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A provider hint local to this tab. The verified login address and a live, matching wallet response are still required. */
export function rememberPrivySolanaWallet(address: string, provider: string): void {
  if (!SOLANA_ADDRESS.test(address) || !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,47}$/.test(provider)) return;
  try { window.sessionStorage.setItem(PRIVY_SOLANA_WALLET_HINT, JSON.stringify({ address, provider })); }
  catch { /* The live wallet can still be displayed when browser storage is unavailable. */ }
}
export function privySolanaWalletHint(address: string): string | null {
  try {
    const hint = JSON.parse(window.sessionStorage.getItem(PRIVY_SOLANA_WALLET_HINT) ?? 'null') as { address?: unknown; provider?: unknown } | null;
    return hint?.address === address && typeof hint.provider === 'string' ? hint.provider : null;
  } catch { return null; }
}
export function forgetPrivySolanaWallet(): void {
  try { window.sessionStorage.removeItem(PRIVY_SOLANA_WALLET_HINT); } catch { /* The hint grants no permissions. */ }
}

/** Match only against the live provider and account while this tab still has the same verified login. */
export function isNativeWalletSelection(login: string, provider: string, address: string): boolean {
  return nativeWalletSelection(login, provider) === address;
}
export function nativeWalletSelection(login: string, provider: string): string | null {
  try {
    const saved: unknown = JSON.parse(window.sessionStorage.getItem(NATIVE_WALLET_SELECTION) ?? 'null');
    return Array.isArray(saved) && saved.length === 3 && saved[0] === login && saved[1] === provider && typeof saved[2] === 'string'
      ? saved[2] : null;
  } catch { return null; }
}
export function rememberNativeWalletSelection(login: string, provider: string, address: string): void {
  try { window.sessionStorage.setItem(NATIVE_WALLET_SELECTION, JSON.stringify([login, provider, address])); }
  catch { /* The connected wallet still follows the live provider in this document. */ }
}
function clearNativeWalletSelection(): void {
  try { window.sessionStorage.removeItem(NATIVE_WALLET_SELECTION); } catch { /* The hint grants no permissions. */ }
}

/** A wallet connected in this browser, as a page acts for it. */
export type SelectorWalletOwner = { readonly namespace: 'eip155' | 'solana'; readonly address: string };
/**
 * V2-UX-TRANSFERS-002 (#6): the wallet a page that is not about the Canvas plan acts for (Automations): the one the wallet selector shows — the
 * ecosystem the person chose (Switch wallet), else their sign-in wallet's, else the only wallet connected (with both connected and no choice,
 * `fallback`: the plan's) — and only while that wallet is connected in this browser (never a remembered address). Ownership is still proved and
 * checked by the page as before; this only decides which connected wallet it asks about.
 */
export function selectorWalletOwner(input: { readonly chosen: WalletHintEcosystem | null; readonly login: WalletHintEcosystem | null; readonly evm: string | null;
  readonly solana: string | null; readonly fallback: SelectorWalletOwner | null }): SelectorWalletOwner | null {
  const evm = input.evm ? { namespace: 'eip155' as const, address: input.evm } : null;
  const solana = input.solana ? { namespace: 'solana' as const, address: input.solana } : null;
  const kind = input.chosen ?? input.login;
  if (kind === 'evm') return evm;
  if (kind === 'solana') return solana;
  return evm && solana ? input.fallback ?? evm : evm ?? solana;
}

/**
 * Switch wallet: what the wallet menu's "Switch wallet" does from the wallet shown. The other ecosystem's wallet when it is connected in this
 * page (an explicit selection: it connects, signs and authorizes nothing); otherwise the existing connection flow, limited to that ecosystem
 * (the wallet asks the person, and a cancel or a refusal changes nothing). With no wallet shown, the connection flow for any ecosystem.
 */
export type WalletSwitchStep = { readonly kind: 'select'; readonly ecosystem: WalletHintEcosystem }
  | { readonly kind: 'connect'; readonly ecosystems: readonly WalletHintEcosystem[] | null };
export function walletSwitchStep(shown: WalletHintEcosystem | null, connected: readonly WalletHintEcosystem[]): WalletSwitchStep {
  if (!shown) return { kind: 'connect', ecosystems: null };
  const other: WalletHintEcosystem = shown === 'evm' ? 'solana' : 'evm';
  return connected.includes(other) ? { kind: 'select', ecosystem: other } : { kind: 'connect', ecosystems: [other] };
}

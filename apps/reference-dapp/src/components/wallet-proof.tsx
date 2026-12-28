// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-MCP-002: chain-neutral wallet proof in the browser. The owner picks the wallet in the canonical wallet selector; only
 * that wallet is asked. EVM: it signs the EIP-4361 sign-in message (`personal_sign`). Solana: it signs the Sign-In With
 * Solana message (`solana:signMessage`). The
 * server verifies the signature and sets the HttpOnly session; the browser never holds a session token. Nothing here signs a
 * transaction or moves funds.
 *
 * BUILD-SOLANA-TRANSFER-UX-001: one wallet connection per ecosystem. The proof uses the product's operational session (the shared
 * Solana session of the Solana flows, the EVM wallet of the EVM flows): an already connected wallet is proven without a second
 * connection, and a wallet connected here is the one simulation and signing use. A proof never infers ownership from an address:
 * the connected wallet still signs the server's sign-in message. Outside the product shell (`/connections`) there is no operational
 * session: the proof connects the chosen wallet directly, as before, and that connection is never reused for signing.
 *
 * Session reuse: a page that opens with a wallet already connected reads the server-verified session of exactly that wallet (`refresh`)
 * before it offers the proof. Until that read answers for the current wallet and FloFi account (`checking`), no proof is exposed and
 * consumers show a neutral state instead of the proof button, so a valid session is never re-proven by a hurried click. A read for a
 * wallet or account that is no longer the current one never applies. The server stays the authority for every action.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFloFiPrivy } from '../accounts/privy-context';
import { solanaSessionStatus, solanaSignIn, solanaSignInChallenge, walletSessionStatus, walletSignIn, walletSignInChallenge } from '../app/wallet-session-action';
import { chooseEvmWallet, injected, type EvmProvider } from '../wallet/evm-discovery';
import { connectSolanaWallet, signSolanaMessage, type SolanaSession, type SolanaWalletChain } from '../wallet/solana-wallet';
import { updateWalletPreference } from '../wallet/wallet-registry';
import { useOptionalBuild009Wallet } from '../state/build009-wallet-store';
import { useOptionalJupiter } from '../state/jupiter-store';
import { useWalletSelector } from './wallet-selector';
import { useLocale } from '../i18n/locale';
import { activeNetworkScope } from '../domain/network-scope';
import { solanaWalletErrorMessage } from '../wallet/wallet-errors';
import { floFiWalletMessage } from '../wallet/flofi-signing';

export type Namespace = 'eip155' | 'solana';
/** One proof attempt: the account the server verified (null when cancelled or failed), the error code, and the wallet chosen. */
export type ProofOutcome = { readonly account: string | null; readonly error: string | null; readonly wallet: { readonly key: string; readonly name: string } | null };
import { LEARNING_CHANGED, WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import { announceProof, outdateSessionReads, proofSession } from '../state/session-status';
import { returnedSession } from '../state/returned-identity';
export { LEARNING_CHANGED, WALLET_PROOF_CHANGED };
/** The cluster a Solana proof reuses a session on: mainnet-beta in the public product (engineering certification keeps Devnet). */
export const defaultProofChain = (): SolanaWalletChain => activeNetworkScope() === 'ENGINEERING' ? 'solana:devnet' : 'solana:mainnet';
/** Owner-facing text for a proof failure code (wallet F): never a raw code. */
export function walletProofMessage(code: string, namespace: Namespace | null): string {
  if (code === 'EMBEDDED_WALLET_SESSION_UNAVAILABLE') return 'This browser or host could not keep the isolated wallet session inside the chat. Nothing was authorized. Opening FloFi is an optional external fallback.';
  if (/_WALLET_REJECTED$|^WALLET_REQUEST_REJECTED$/.test(code)) return 'You declined the request in your wallet. Nothing was signed. Choose the button again when you are ready.';
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): FloFi Wallet names its own reason (sign in again, still loading); the sentences below are for wallets that do not.
  const floFi = floFiWalletMessage(code);
  if (floFi) return floFi;
  if (code === 'EVM_WALLET_NOT_FOUND') return 'No wallet answered. Unlock your wallet (for example MetaMask), make sure it is enabled for this site, and try again.';
  if (code === 'WALLET_SIGNATURE_INVALID' || code === 'WALLET_RESPONSE_INVALID') return 'Your wallet returned an invalid signature. Nothing was signed in. Try again.';
  if (code === 'WALLET_SIGN_IN_FAILED' || /CHALLENGE/.test(code)) return 'FloFi could not verify the sign-in. Try again.';
  if (namespace === 'solana' || code.startsWith('SOLANA_') || code.startsWith('WALLET_SOLANA_')) return solanaWalletErrorMessage(code, null);
  return 'The wallet request did not complete. Check your wallet and try again.';
}
const utf8Hex = (text: string) => '0x' + Array.from(new TextEncoder().encode(text), b => b.toString(16).padStart(2, '0')).join('');
function unwrap<T>(result: { ok: true; value: T } | { ok: false; code: string }): T { if (!result.ok) throw new Error(result.code); return result.value; }
const codeOf = (cause: unknown) => cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message
  : (cause as { code?: unknown } | null)?.code === 4001 || cause instanceof Error && /reject|declin|denied|cancel/i.test(cause.message + cause.name) ? 'WALLET_REQUEST_REJECTED'
  : 'WALLET_REQUEST_FAILED';
/**
 * Whether two addresses name the same wallet of `namespace`: EVM addresses compare case-insensitively (a checksummed address is its lowercase
 * form), Solana base58 addresses exactly. A missing address never matches.
 */
export function sameWallet(namespace: Namespace | null, a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return namespace === 'eip155' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
/** The longest a first session read keeps consumers neutral; after it they offer the explicit proof (a late answer still applies). */
export const PROOF_CHECK_TIMEOUT_MS = 10_000;

export function useWalletProof(namespace: Namespace | null, chain: SolanaWalletChain = defaultProofChain()) {
  const [proven, setProven] = useState<string | null>(null);
  const [provenNamespace, setProvenNamespace] = useState<Namespace | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** BUILD-FLOFI-AUTH-WALLETS-001: the wallet the owner chose for the last proof (display metadata only, never an identity). */
  const [wallet, setWalletState] = useState<{ readonly key: string; readonly name: string } | null>(null);
  const walletRef = useRef<{ readonly key: string; readonly name: string } | null>(null);
  const setWallet = (value: { readonly key: string; readonly name: string }) => { walletRef.current = value; setWalletState(value); };
  const [proofRevision, setProofRevision] = useState(0);
  const requestLock = useRef(false), namespaceRef = useRef(namespace); namespaceRef.current = namespace;
  const origin = useRef<object>({});
  const embedded = typeof window !== 'undefined' && window.location?.pathname === '/mcp/approve';
  const proofContext: [boolean?] = embedded ? [true] : [];
  const selector = useWalletSelector(), solana = useOptionalJupiter(), evm = useOptionalBuild009Wallet(), privy = useFloFiPrivy();
  /** Connection is a selection guard, never ownership proof. A switched wallet immediately stops exposing the previous proof. */
  const connected = namespace === 'solana' ? solana?.session?.chain === chain ? solana.session.account.address : null : namespace === 'eip155' ? evm?.account ?? null : null;
  // Another Solana wallet holding the same address is still another wallet: its session is read again (EVM wallet changes pass through no account).
  const walletName = namespace === 'solana' && connected ? solana?.session?.wallet.name ?? '' : '';
  // The signed-in FloFi account as this page observes it ('' signed out; null while unknown: Privy loading or absent). The first known value is
  // adopted; any later change (sign-in, sign-out, another account from another tab) is a new generation, so the session is read again.
  const accountKey = privy?.ready ? privy.userId ?? '' : null;
  const [observed, setObserved] = useState<{ readonly key: string | null; readonly generation: number }>({ key: accountKey, generation: 0 });
  const accountGeneration = accountKey === null || accountKey === observed.key || observed.key === null ? observed.generation : observed.generation + 1;
  if (accountKey !== null && accountKey !== observed.key) setObserved({ key: accountKey, generation: accountGeneration });
  // The scope names the wallet canonically (an EVM address in lowercase, a Solana address exactly), so a case-only change of the same EVM
  // address (a checksummed form) neither restarts the session read nor withdraws the proof; `matches` compares the same way.
  const scope = `${namespace}:${namespace === 'eip155' ? connected?.toLowerCase() ?? '' : connected ?? ''}:${chain}:${walletName}:${accountGeneration}`;
  const scopeRef = useRef(scope), connectedRef = useRef(connected), epoch = useRef(0);
  const accountRef = useRef(accountGeneration);
  scopeRef.current = scope; connectedRef.current = connected; accountRef.current = accountGeneration;
  /** The scope whose server session read has answered (or timed out). Until then this scope is `checking` and exposes no proof. */
  const [checked, setChecked] = useState<string | null>(null), checkedRef = useRef<string | null>(null);
  const checking = namespace !== null && checked !== scope;
  const matches = (account: string, selected: string | null) => !selected || sameWallet(namespace, account, selected);
  // A connected automation owner can change during the challenge or while a wallet prompt is open.
  const authority = namespace === 'eip155' ? evm?.revision : solana?.session;
  const authorityRef = useRef(authority); authorityRef.current = authority;
  const accountKeyRef = useRef(accountKey); accountKeyRef.current = accountKey;
  /** `back`: the person came back to the tab, and its one question to the server (`returned-identity.ts`) answers this too. */
  const readSession = useCallback(async (back: boolean) => {
    const current = ++epoch.current;
    const bound = setTimeout(() => { if (scopeRef.current === scope) { checkedRef.current = scope; setChecked(scope); } }, PROOF_CHECK_TIMEOUT_MS);
    try {
      const asked = back && namespace ? returnedSession(namespace) : null, answered = asked && await asked;
      const session = answered ? answered.session : namespace ? await proofSession(namespace, scope, accountKeyRef.current) : null;
      if (scopeRef.current !== scope || epoch.current !== current) return;
      setProven(session?.account ?? null);
      setProvenNamespace(namespace);
      const expiry = session?.expiresAt ? Date.parse(session.expiresAt) : NaN;
      setExpiresAt(Number.isFinite(expiry) ? expiry : null);
      checkedRef.current = scope; setChecked(scope);
    } catch {
      if (scopeRef.current === scope && epoch.current === current) { setProven(null); setExpiresAt(null); checkedRef.current = scope; setChecked(scope); }
    } finally { clearTimeout(bound); }
  }, [namespace, scope]);
  const refresh = useCallback(() => readSession(false), [readSession]);
  const refreshRef = useRef(refresh); refreshRef.current = refresh;
  useEffect(() => { setProven(null); setExpiresAt(null); void refresh(); }, [refresh]);
  useEffect(() => {
    const focused = () => { void readSession(true); };
    window.addEventListener('focus', focused);
    return () => window.removeEventListener('focus', focused);
  }, [readSession]);
  useEffect(() => {
    if (expiresAt === null) return;
    const timeout = setTimeout(() => { setProven(null); void refresh(); }, Math.min(Math.max(0, expiresAt - Date.now()), 2_147_483_647));
    return () => clearTimeout(timeout);
  }, [expiresAt, refresh]);
  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ namespace?: string; origin?: object }>).detail;
      if (detail?.namespace === namespace && detail.origin !== origin.current) void refresh().catch(() => undefined);
    };
    window.addEventListener(WALLET_PROOF_CHANGED, changed);
    return () => window.removeEventListener(WALLET_PROOF_CHANGED, changed);
  }, [namespace, refresh]);
  /**
   * BUILD-FLOFI-AUTH-WALLETS-001: resolves with this attempt's outcome (the proven account, or the error / null when the owner closed the
   * chooser), so a caller acts on exactly this proof and never on an earlier session. Existing callers ignore the value.
   */
  const attempt = useRef(0);
  async function run(action: () => Promise<string | null>): Promise<ProofOutcome> {
    if (requestLock.current) return { account: null, error: null, wallet: null }; requestLock.current = true; setBusy(true); setError(null);
    const requestedNamespace = namespace, requestedAccount = accountRef.current, mine = ++attempt.current;
    ++epoch.current;
    walletRef.current = null;
    try {
      const account = await action();
      // BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): an attempt the person abandoned (`abandon`) is ignored when its wallet answers late.
      if (mine !== attempt.current) return { account: null, error: null, wallet: null };
      // A proof finished after the FloFi account changed in this page is not shown for the new account (the server still decides every action).
      const accepted = account && namespaceRef.current === requestedNamespace && accountRef.current === requestedAccount && matches(account, connectedRef.current) ? account : null;
      if (accepted) {
        ++epoch.current;
        setProofRevision(value => value + 1); setProven(accepted); setProvenNamespace(requestedNamespace); checkedRef.current = scopeRef.current; setChecked(scopeRef.current);
        announceProof(requestedNamespace!, accepted, origin.current);
      }
      return { account: accepted, error: null, wallet: accepted ? walletRef.current : null };
    } catch (cause) {
      const code = codeOf(cause);
      if (mine !== attempt.current) return { account: null, error: null, wallet: null };
      if (namespaceRef.current === requestedNamespace) setError(code);
      return { account: null, error: code, wallet: null };
    } finally {
      if (mine === attempt.current) { requestLock.current = false; setBusy(false); }
      // This attempt superseded a first session read still in flight (or the scope moved meanwhile): read again, so no scope stays `checking`.
      if (checkedRef.current !== scopeRef.current) { outdateSessionReads(); void refreshRef.current(); }
    }
  }
  /** `another`: the owner asked to prove a different wallet, so the selector opens even when one is connected. */
  const proveEvm = (another = false, guard?: () => void) => run(async () => {
    let account = another ? null : evm?.account ?? null, provider: EvmProvider | null = null;
    if (!account) {
      const choice = await selector.choose({ ecosystems: ['evm'], title: 'Choose a wallet to prove ownership' });
      if (!choice) return null;
      setWallet({ key: choice.key, name: choice.name });
      if (evm) account = (await evm.connectWith(choice.id))?.account ?? null;
      else {
        provider = chooseEvmWallet(choice.id); if (!provider) throw new Error('EVM_WALLET_NOT_FOUND');
        const accounts = await provider.request({ method: 'eth_requestAccounts' });
        account = Array.isArray(accounts) && typeof accounts[0] === 'string' ? accounts[0].toLowerCase() : null;
      }
    }
    else if (evm?.provider) {
      setWallet({ key: evm.provider.key, name: evm.provider.name });
      if (guard) provider = evm.providerRef;
    }
    provider ??= injected();
    if (!account || !provider) throw new Error('EVM_WALLET_NOT_FOUND');
    const chainId = await provider.request({ method: 'eth_chainId' });
    if (typeof chainId !== 'string') throw new Error('EVM_WALLET_NOT_FOUND');
    const { message } = unwrap(await walletSignInChallenge(account, Number.parseInt(chainId, 16), ...proofContext));
    guard?.();
    const signature = await provider.request({ method: 'personal_sign', params: [utf8Hex(message), account] });
    if (typeof signature !== 'string') throw new Error('WALLET_SIGNATURE_INVALID');
    guard?.();
    const verified = unwrap(await walletSignIn(account, Number.parseInt(chainId, 16), signature, ...proofContext));
    guard?.();
    if (verified.expiresAt && namespaceRef.current === namespace && matches(verified.account, connectedRef.current)) setExpiresAt(Date.parse(verified.expiresAt));
    if (embedded && (await walletSessionStatus())?.account !== verified.account) throw new Error('EMBEDDED_WALLET_SESSION_UNAVAILABLE');
    return verified.account;
  });
  const proveSolana = (another = false, guard?: () => void) => run(async () => {
    let session: SolanaSession | null = !another && solana?.session?.chain === chain ? solana.session : null;
    // Wallet E: the operational wallet on the other cluster is asked for this one (same wallet, same account, no wallet chooser) before anything else.
    if (!session && !another && solana?.session) {
      const moved = await solana.switchClusterTo(chain);
      if (moved.ok) session = moved.session;
    }
    if (!session) {
      const choice = await selector.choose({ ecosystems: ['solana'], solanaChain: chain, title: 'Choose a Solana wallet to prove ownership' });
      if (!choice) return null;
      setWallet({ key: choice.key, name: choice.name });
      if (solana) session = await solana.connectWith(choice.key, chain);
      else { session = await connectSolanaWallet(choice.key, chain, 'WALLET'); updateWalletPreference({ solana: choice.key }); }
      if (!session) throw new Error('SOLANA_WALLET_REQUIRED');
    } else setWallet({ key: session.wallet.name, name: session.wallet.name });
    const { message } = unwrap(await solanaSignInChallenge(session.account.address, ...proofContext));
    guard?.();
    const signature = await signSolanaMessage(session, message, 'WALLET');
    guard?.();
    const verified = unwrap(await solanaSignIn(session.account.address, signature, ...proofContext));
    guard?.();
    if (verified.expiresAt && namespaceRef.current === namespace && matches(verified.account, connectedRef.current)) setExpiresAt(Date.parse(verified.expiresAt));
    if (embedded && (await solanaSessionStatus())?.account !== verified.account) throw new Error('EMBEDDED_WALLET_SESSION_UNAVAILABLE');
    return verified.account;
  });
  // Exposed only once this scope's own server read answered: never an earlier wallet's or account's proof, never an expired one.
  /** The connected operational account of this namespace, if any (connection only: never treated as proof). */
  const valid = !checking && proven && provenNamespace === namespace && matches(proven, connected) && (expiresAt === null || expiresAt > Date.now()) ? proven : null;
  /** `checking`: the server-verified session of the current wallet and account has not answered yet (show neither the proof nor what it unlocks). */
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the signed-in FloFi account this page observes ('' signed out, null while unknown), so a page can keep what
  // the person typed through a change of wallet and drop it only when the account changes. Display state only: it authorizes nothing.
  /**
   * BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): stop waiting for a wallet that never answers. The open request cannot be withdrawn from the wallet;
   * its late answer is ignored (nothing is accepted or announced from it), and a new proof may be asked. The server still decides every action.
   */
  const abandon = () => { ++attempt.current; ++epoch.current; requestLock.current = false; setBusy(false); };
  // Called only for a refused private automation read. A stale refusal may race a sign-in
  // elsewhere. Read the HttpOnly session before requesting a fresh ownership message.
  async function ensureAutomationOwner(address: string, active: () => boolean) {
    const current = () => active() && scopeRef.current === scope && authorityRef.current === authority
      && sameWallet(namespace, connectedRef.current, address);
    if (!namespace || !current() || requestLock.current) return false;
    const session = namespace === 'solana' ? await solanaSessionStatus() : await walletSessionStatus();
    if (!current()) return false;
    if (sameWallet(namespace, session?.account, address) && (!session?.expiresAt || Date.parse(session.expiresAt) > Date.now())) {
      await refresh();
      if (!current()) return false;
      if (valid) setProofRevision(value => value + 1);
      return true;
    }
    const guard = () => { if (!current()) throw new Error('WALLET_AUTHORITY_CHANGED'); };
    const result = await (namespace === 'solana' ? proveSolana(false, guard) : proveEvm(false, guard));
    return current() && sameWallet(namespace, result.account, address);
  }
  return { ensureAutomationOwner, proofRevision, proven: valid, checking, busy, error, connected, wallet, proveEvm, proveSolana, refresh, accountKey, abandon };
}

/** The proof buttons for one namespace, or the proven account. */
export function WalletProof({ namespace, proof, automationOwner, verifyLabel = false, onDemand = false }: { namespace: Namespace; proof: ReturnType<typeof useWalletProof>; automationOwner?: string | undefined; verifyLabel?: boolean; onDemand?: boolean }) {
  const { t: tr } = useLocale();
  if (automationOwner) return <AutomationOwnership key={JSON.stringify([namespace, automationOwner, proof.accountKey])} address={automationOwner} verifyLabel={verifyLabel} proof={proof} onDemand={onDemand}/>;
  if (proof.proven && (!proof.connected || (namespace === 'solana' ? proof.connected === proof.proven : proof.connected.toLowerCase() === proof.proven.toLowerCase())))
    return <p>{tr("Signed in as ")}<code>{proof.proven}</code> ({namespace === 'solana' ? 'Solana' : 'Ethereum'}).</p>;
  // V2-QA-013: an already connected wallet is only asked to sign the verification message (the proof reuses that connection), so the button says
  // so; the connection label stays for a wallet that is not connected, where the proof first connects one.
  if (namespace === 'eip155') return <div className="approval-actions"><button type="button" className="primary" disabled={proof.busy}
    onClick={() => void proof.proveEvm()}>{tr(proof.connected ? 'Verify wallet' : "Connect wallet and prove ownership")}</button></div>;
  return <div className="approval-actions"><button type="button" className="primary" disabled={proof.busy}
    onClick={() => void proof.proveSolana()}>{tr(proof.connected ? 'Verify wallet' : "Connect Solana wallet and prove ownership")}</button></div>;
}

/** One attempt per refused read. Refusal or cancellation leaves an explicit retry, never a prompt loop. */
export function AutomationOwnership({ address, proof, verifyLabel, onDemand = false }: { verifyLabel?: boolean; onDemand?: boolean; address: string; proof: ReturnType<typeof useWalletProof> }) {
  const { t } = useLocale();
  const [failed, setFailed] = useState(false), [requested, setRequested] = useState(!onDemand);
  const started = useRef(false), mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const start = () => {
    if (proof.busy || proof.checking || started.current) return;
    started.current = true;
    setFailed(false);
    const retry = () => { if (mounted.current) setFailed(true); };
    void proof.ensureAutomationOwner(address, () => mounted.current).then(ok => { if (!ok) retry(); }, retry);
  };
  useEffect(() => { if (requested) start(); }, [requested, proof.checking, proof.busy]);
  if (!requested) return <button type="button" className="ux-button ux-button-small" onClick={() => setRequested(true)}>{t(verifyLabel ? 'Verify wallet' : 'Show automations')}</button>;
  return failed ? <div role="alert">{t('Wallet verification was not completed. Try again.')}
    <button type="button" className="ux-button ux-button-small" disabled={proof.busy || proof.checking}
      onClick={() => { started.current = false; start(); }}>{t('Try again')}</button></div>
    : <span role="status">{t(proof.busy ? 'Waiting for wallet…' : 'Checking wallet ownership…')}</span>;
}

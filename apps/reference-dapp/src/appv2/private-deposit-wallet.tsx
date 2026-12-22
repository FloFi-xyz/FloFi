// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useFloFiPrivy } from '../accounts/privy-context';
import { linkSolanaDepositWallet, privateReauthEmail, privySignIn } from '../app/account-action';
import { usePanelFocus } from '../components/review-summary-panel';
import { useWalletProof, walletProofMessage } from '../components/wallet-proof';
import { depositWalletStatus } from '../privacy/holder';
import { isSolanaSessionActive, SOLANA_WALLET_CHAIN, type SolanaSession } from '../wallet/solana-wallet';
import type { CloakDepositWallet } from '../app/cloak-execution-action';
import { signInHere } from './paths';
import styles from './page.module.css';

type Language = 'EN' | 'PT';
/** After explicit linking, the ghost and any open draft independently re-read the server's association. */
const DEPOSIT_WALLET_LINKED = 'flofi:deposit-wallet-linked';
const STATUS_READ_MS = 15_000;
export type DepositWalletState = CloakDepositWallet | 'CHECKING' | 'MANAGED_UNLINKED' | 'UNREACHABLE';
/** Answers that are not about the wallet's link to the account: a FloFi Wallet reads them as they are, never as "not linked". */
const UNANSWERED: ReadonlySet<DepositWalletState> = new Set(['SESSION_CHANGED', 'SIGNED_OUT', 'UNAVAILABLE', 'UNREACHABLE']);

/** The unlocked wallet's deposit prerequisite. Read when a deposit is composed, on return to the tab while unresolved, and on demand. */
export function useDepositWallet(active: boolean, wallet: string, session?: SolanaSession, scope?: string) {
  const [state, setState] = useState<{ readonly wallet: string; readonly status: DepositWalletState; readonly walletName: string }>(
    { wallet, status: 'CHECKING', walletName: '' });
  const [checking, setChecking] = useState(false);
  const epoch = useRef(0);
  const check = useCallback(async () => {
    const mine = ++epoch.current;
    setChecking(true);
    type Read = Awaited<ReturnType<typeof depositWalletStatus>> | 'FAILED';
    const apply = (read: Read) => {
      if (mine !== epoch.current) return;
      // No unlocked account (locked meanwhile): nothing to answer yet, and nothing is offered. A read answered for another wallet never applies.
      const status: DepositWalletState = read === null ? 'CHECKING' : read === 'FAILED' ? 'UNREACHABLE' : read.address !== wallet ? 'UNAVAILABLE'
        : read.status !== 'LINKED' && read.managed && !UNANSWERED.has(read.status) ? 'MANAGED_UNLINKED' : read.status;
      setState({ wallet, status, walletName: read && read !== 'FAILED' ? read.walletName : '' });
      setChecking(false);
    };
    // A read that fails (a server action or code chunk that cannot be reached) is said, with "Check again": never a silent wait. One that is only
    // slow is said too, and its answer still applies when it lands, unless a newer check was asked for.
    const answer = depositWalletStatus(session && scope ? { session, scope } : undefined).catch(() => 'FAILED' as const);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const first = await Promise.race([answer.then(() => 'ANSWERED' as const), new Promise<'SLOW'>(resolve => { timer = setTimeout(() => resolve('SLOW'), STATUS_READ_MS); })]);
    clearTimeout(timer);
    if (first === 'SLOW') { apply('FAILED'); void answer.then(apply); return; }
    apply(await answer);
  }, [wallet, session, scope]);
  useEffect(() => {
    if (!active) return;
    // A wallet switch is a new prerequisite: the previous wallet's answer stops applying at once.
    setState({ wallet, status: 'CHECKING', walletName: '' });
    void check();
    return () => { epoch.current++; };
  }, [active, wallet, check]);
  const current = state.wallet === wallet ? state.status : 'CHECKING';
  useEffect(() => {
    if (!active) return;
    const linked = () => { void check(); };
    window.addEventListener(DEPOSIT_WALLET_LINKED, linked);
    return () => window.removeEventListener(DEPOSIT_WALLET_LINKED, linked);
  }, [active, check]);
  // OAuth returns focus to this tab. The server independently checks the original account before offering verification.
  useEffect(() => {
    if (!active || current === 'LINKED' || current === 'CHECKING' || session && current !== 'CONFIRM_ACCOUNT') return;
    const again = () => { void check(); };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [active, current, check, session]);
  return { status: active ? current : 'LINKED' as DepositWalletState, walletName: state.walletName, check, checking };
}

const SLOW_WALLET_MS = 30_000;


/** Words for a verification that did not link the wallet. Never a raw code; Portuguese has its own sentence for every case. */
export function verificationMessage(code: string, pt: boolean): string {
  if (/_REJECTED$|^WALLET_REQUEST_REJECTED$/.test(code)) return pt ? 'Verificação recusada. Carteira não vinculada.'
    : 'Verification declined. Wallet not linked.';
  if (code === 'WALLET_PROOF_OTHER_WALLET') return pt
    ? 'A carteira mudou de conta durante a verificação. Nada foi vinculado. Selecione na carteira a conta original e verifique de novo.'
    : 'Your wallet switched accounts during verification. Nothing was linked. Select the original account in your wallet and verify again.';
  if (code === 'WALLET_PROOF_INCOMPLETE') return pt ? 'A verificação não terminou.' : 'Verification did not finish.';
  if (code === 'ACCOUNT_WALLET_LINKED_ELSEWHERE' || code === 'ACCOUNT_IDENTITY_LINKED_ELSEWHERE') return pt
    ? 'Esta carteira pertence a outra conta FloFi. O FloFi nunca move uma carteira entre contas. Escolha outra carteira.'
    : 'This wallet belongs to another FloFi account. FloFi never moves a wallet between accounts. Choose another wallet.';
  if (code === 'ACCOUNT_SESSION_REQUIRED' || code === 'ACCOUNTS_NOT_CONFIGURED') return pt ? 'Sua sessão FloFi terminou. Entre de novo para continuar.'
    : 'Your FloFi session ended. Sign in again to continue.';
  if (code === 'CLOAK_SESSION_CHANGED') return pt ? 'Sua sessão FloFi mudou. Nada foi vinculado. Entre de novo e desbloqueie.'
    : 'Your FloFi session changed. Nothing was linked. Sign in again and unlock.';
  if (code === 'ACCOUNT_REAUTHENTICATION_REQUIRED' || code === 'WALLET_PROOF_STALE' || code === 'WALLET_SESSION_REQUIRED') return pt
    ? 'A verificação expirou. Confirme que é você e verifique a carteira de novo.' : 'The verification expired. Confirm it’s you and verify the wallet again.';
  if (code === 'ACCOUNT_WALLET_LINK_FAILED' || code === 'ACCOUNTS_UNAVAILABLE' || code === 'ACCOUNT_REQUEST_FAILED') return pt
    ? 'Não foi possível vincular a carteira. Tente de novo.' : 'Could not link this wallet. Try again.';
  return pt ? 'A verificação não foi concluída. Nada foi vinculado nem assinado. Confira a carteira e tente de novo.' : walletProofMessage(code, 'solana');
}

/**
 * Called only by the ghost for the exact account and Wallet Standard session selected at the click.
 *
 * BUILD-FLOFI-PRODUCT-FIX-009 (P05; owner, 2026-12-22): the press goes straight to the wallet. While FloFi checks the wallet's link, and while the wallet is
 * asked to prove it is this person's (its own prompt: a message, never a transaction; approving it links the wallet, declining links nothing), only the
 * ghost speaks, in one short line (`onWait`). The panel opens for what the wallet cannot answer: one short line and the one step it asks for. "Check
 * again" asks the server again: the FloFi session, private mode's own availability and this wallet's link, one check at a time. A control that goes
 * with its step hands the keyboard to the panel, never to the page.
 */
export function PrivateWalletAccess({ scope, session, language, onReady, onWait }: { scope: string; session: SolanaSession; language: Language; onReady(): void; onWait(words: string | null): void }) {
  const pt = language === 'PT', wallet = session.account.address;
  const { status, check, walletName, checking } = useDepositWallet(true, wallet, session, scope);
  const live = isSolanaSessionActive(session), root = usePanelFocus();
  // The same answer twice changes no other word on screen, so it is said when it arrives.
  const [again, setAgain] = useState(false), [asking, setAsking] = useState(false);
  useEffect(() => {
    if (status === 'LINKED' && isSolanaSessionActive(session)) onReady();
  }, [status, session, onReady]);
  const unanswered = status === 'UNAVAILABLE' || status === 'UNREACHABLE', checkingWallet = pt ? 'Verificando a carteira…' : 'Checking wallet…';
  const alert = !live || status === 'SESSION_CHANGED' ? pt ? 'A conta ou carteira mudou. Abra o modo privado novamente.' : 'Account or wallet changed. Open private mode again.'
    : status === 'MANAGED_UNLINKED' ? pt ? 'Sincronize a FloFi Wallet em Configurações → Carteiras.' : 'Sync FloFi Wallet in Settings → Wallets.' : null;
  const wait = alert ? null : status === 'CHECKING' || status === 'LINKED' ? checkingWallet
    : status === 'VERIFY' && asking ? pt ? `Confirme para vincular ${walletName}` : `Confirm to link ${walletName}` : null;
  useLayoutEffect(() => { onWait(wait); }, [wait, onWait]);
  const said = unanswered && checking ? checkingWallet
    : status === 'UNREACHABLE' ? pt ? 'O FloFi não respondeu.' : 'FloFi did not answer.'
    : status === 'UNAVAILABLE' ? again ? pt ? 'Ainda indisponível.' : 'Still unavailable.' : pt ? 'O modo privado está indisponível no momento.' : 'Private mode is unavailable right now.'
    : status === 'SIGNED_OUT' ? pt ? 'Sua sessão FloFi terminou.' : 'Your FloFi session ended.' : null;
  return <section {...root} className={styles.privateFields} data-deposit-wallet={status.toLowerCase()}>
    {alert ? <p role="alert">{alert}</p> : <>
      <p className={styles.note} role="status">{said}</p>
      {status === 'VERIFY' ? <VerifyWallet wallet={wallet} session={session} walletName={walletName} scope={scope} pt={pt} check={check} onAsk={setAsking}/>
        : status === 'CONFIRM_ACCOUNT' ? <ConfirmAccount scope={scope} pt={pt} check={check}/>
        : status === 'SIGNED_OUT' ? <a className={styles.primary} href={signInHere()}>{pt ? 'Entrar no FloFi' : 'Sign in to FloFi'}</a>
        : unanswered ? <button type="button" className={styles.outline} aria-disabled={checking || undefined} aria-busy={checking || undefined}
          onClick={() => { if (checking) return; setAgain(true); void check(); }}>{pt ? 'Verificar de novo' : 'Check again'}</button> : null}
    </>}
  </section>;
}

/** Renew only the account session. No redirect, draft serialization or wallet signature on the email path. */
function ConfirmAccount({ scope, pt, check }: { scope: string; pt: boolean; check(): Promise<void> }) {
  const privy = useFloFiPrivy(), pending = useRef(false), alive = useRef(true);
  const signedOut = useRef<(() => void) | null>(null);
  const [phase, setPhase] = useState<'start' | 'code' | 'provider'>('start');
  const [busy, setBusy] = useState(false), [error, setError] = useState(false), [code, setCode] = useState('');
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (privy?.ready && !privy.authenticated) signedOut.current?.();
  }, [privy?.ready, privy?.authenticated]);
  async function confirm() {
    if (!privy?.ready || pending.current) return;
    pending.current = true; setBusy(true); setError(false);
    try {
      if (phase === 'start') {
        const email = await privateReauthEmail(scope);
        if (!email.ok) { await check(); throw Error(); }
        if (!alive.current) return;
        if (!email.value) { setPhase('provider'); return; }
        // A refreshed provider token never supplies a new authentication time. Start a fresh Privy session.
        if (privy.authenticated) {
          // As on /login, logout can resolve before the provider reports a signed-out session.
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            await new Promise<void>((resolve, reject) => {
              signedOut.current = resolve;
              timeout = setTimeout(reject, 10_000);
              void privy.logout().catch(reject);
            });
          } finally { signedOut.current = null; clearTimeout(timeout); }
        }
        if (!alive.current) return;
        await privy.sendEmailCode(email.value);
        setPhase('code');
      } else {
        await privy.loginWithEmailCode(code);
        const token = await privy.getAccessToken();
        if (!alive.current) return;
        const result = token && await privySignIn(token, '/app', { mode: 'reauth', privateScope: scope });
        if (!result || !result.ok) {
          await privy.logout().catch(() => undefined);
          setPhase('start'); await check(); throw Error();
        }
        await check();
      }
    } catch { setError(true); }
    finally { pending.current = false; setBusy(false); setCode(''); }
  }
  return <fieldset disabled={busy}>
    {phase === 'provider' ? <>
      <a className={styles.primary} href="/login?reauth=1&privateAccess=1" target="_blank" rel="noopener noreferrer">
        {pt ? 'Confirmar com o provedor (nova janela)' : 'Confirm with provider (new window)'}</a>
      <button type="button" className={styles.outline} onClick={() => void check()}>{pt ? 'Já confirmei' : 'I’ve confirmed'}</button>
    </> : <>
      {phase === 'code' && <label>{pt ? 'Código do e-mail' : 'Email code'}
        <input className={styles.select} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code}
          onChange={event => setCode(event.target.value.replace(/\D/g, ''))}/>
      </label>}
      <button type="button" className={styles.primary} disabled={!privy?.ready || phase === 'code' && code.length !== 6}
        aria-busy={busy || undefined} onClick={() => void confirm()}>{phase === 'code' ? pt ? 'Confirmar' : 'Confirm' : pt ? 'Confirmar minha conta' : 'Confirm my account'}</button>
      {phase === 'code' && <button type="button" className={styles.outline} onClick={() => { setPhase('start'); setCode(''); setError(false); }}>
        {pt ? 'Solicitar outro código' : 'Request another code'}</button>}
    </>}
    {error && <p role="alert" className={styles.note}>{pt ? 'Não foi possível confirmar. Tente de novo.' : 'Could not confirm. Try again.'}</p>}
  </fieldset>;
}

function VerifyWallet({ wallet, session, walletName, scope, pt, check, onAsk }: { wallet: string; session: SolanaSession; walletName: string; scope: string; pt: boolean;
  check: () => Promise<void>; onAsk(asking: boolean): void }) {
  // The Cloak account is always on Solana Mainnet: the proof is asked there (never another cluster, which would move the wallet off it).
  const proof = useWalletProof('solana', SOLANA_WALLET_CHAIN);
  const [phase, setPhase] = useState<'start' | 'idle' | 'signing' | 'linking'>('start'), [error, setError] = useState<string | null>(null), [slow, setSlow] = useState(false);
  const inFlight = useRef(0);
  useEffect(() => () => { inFlight.current = 0; }, []);
  /** `ask`: the ghost's own press, which showed nothing to confirm: the wallet's prompt is the authorization, so it is always asked. */
  async function verify(ask = false) {
    // One verification at a time, decided at the click: a second click before React re-renders asks the wallet nothing.
    if (inFlight.current) return;
    const mine = inFlight.current = Date.now();
    setError(null); setSlow(false); setPhase('signing');
    const slowTimer = setTimeout(() => setSlow(true), SLOW_WALLET_MS);
    const current = () => inFlight.current === mine;
    try {
      // The browser's connected wallet must still be the one selected at entry (a switch is never verified in its place).
      if (proof.connected !== wallet || !isSolanaSessionActive(session)) throw new Error('WALLET_PROOF_OTHER_WALLET');
      const link = async (key: string, name: string) => {
        // The provider may have switched accounts meanwhile (while it was signing, before the page re-rendered): asked of the provider itself.
        if (!current() || !isSolanaSessionActive(session)) throw new Error('WALLET_PROOF_OTHER_WALLET');
        return linkSolanaDepositWallet(scope, wallet, key, name).catch(() => ({ ok: false as const, code: 'ACCOUNT_WALLET_LINK_FAILED' }));
      };
      // This browser may already hold a recent server-verified proof of exactly this wallet: it is used without a second signature on "Verify and link". The server
      // decides whether it is still good (made during this sign-in, within the step-up window, for this wallet); otherwise the wallet signs anew.
      let linked = !ask && proof.proven === wallet ? (setPhase('linking'), await link(walletName || 'Solana', walletName || 'Solana')) : null;
      if (!current()) return;
      if (!linked || (!linked.ok && ['WALLET_PROOF_STALE', 'WALLET_SESSION_REQUIRED', 'WALLET_PROOF_OTHER_WALLET'].includes(linked.code))) {
        setPhase('signing');
        const outcome = await proof.proveSolana();
        if (!current()) return;
        if (outcome.error) throw new Error(outcome.error);
        if (!outcome.account) throw new Error('WALLET_PROOF_INCOMPLETE');
        if (outcome.account !== wallet) throw new Error('WALLET_PROOF_OTHER_WALLET');
        setPhase('linking');
        const name = outcome.wallet?.name || walletName || 'Solana';
        linked = await link(outcome.wallet?.key ?? name, name);
        if (!current()) return;
      }
      if (!linked.ok) throw new Error(linked.code);
      window.dispatchEvent(new Event(DEPOSIT_WALLET_LINKED));
    } catch (cause) {
      if (!current()) return;
      const code = cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'WALLET_REQUEST_FAILED';
      setError(code);
      // The account's step-up rule may have lapsed while the wallet was asked: the step shown next is the one that is missing.
      if (['ACCOUNT_REAUTHENTICATION_REQUIRED', 'ACCOUNT_SESSION_REQUIRED', 'CLOAK_SESSION_CHANGED'].includes(code)) void check();
    } finally { clearTimeout(slowTimer); if (current()) { inFlight.current = 0; setPhase('idle'); setSlow(false); } }
  }
  /** Stop waiting for a wallet that never answered: its late answer is ignored and nothing is linked from it; Verify can be asked again. */
  function cancel() {
    inFlight.current = 0; proof.abandon(); setPhase('idle'); setSlow(false);
    setError('WALLET_PROOF_INCOMPLETE');
  }
  // The press on the ghost already asked for this: the wallet is asked once, as soon as what this browser already proved is known.
  const ready = !proof.busy && !proof.checking, begun = useRef(false);
  useEffect(() => {
    if (!ready || begun.current) return;
    const start = setTimeout(() => { begun.current = true; void verify(true); }, 0);
    return () => clearTimeout(start);
  }, [ready]);
  const asking = phase !== 'idle' && !slow;
  useLayoutEffect(() => { onAsk(asking); }, [asking, onAsk]);
  return <fieldset>
    {slow ? <>
      <p role="status" className={styles.note}>{pt ? 'Sua carteira ainda não respondeu.' : 'Your wallet has not answered yet.'}</p>
      <button type="button" className={styles.outline} onClick={cancel}>{pt ? 'Parar de esperar' : 'Stop waiting'}</button>
    </> : <>
      {error && <p role="alert" className={styles.note} data-deposit-wallet-error="">{verificationMessage(error, pt)}</p>}
      <button type="button" className={styles.primary} disabled={!ready || asking} data-deposit-wallet-verify="" onClick={() => void verify()}>{pt ? 'Verificar e vincular' : 'Verify and link'}</button>
    </>}
  </fieldset>;
}

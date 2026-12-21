// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): the deposit's wallet prerequisite, settled before the deposit is simulated.
 *
 * Three facts are never treated as one: a wallet connected in this browser, the wallet that unlocked the Cloak account, and a wallet whose
 * ownership was proven and linked to the signed-in FloFi account. Only the last may fund a public deposit (the execution gate reads the
 * account store on every request). When the unlocked wallet is not linked yet, the deposit offers no Review and no Authorize: it offers the
 * one step that is missing, here.
 *
 * Verification reuses the existing account architecture: the wallet signs FloFi's Sign-In With Solana message (`useWalletProof`, a message,
 * never a transaction), and `linkSolanaDepositWallet` saves exactly the wallet the browser expected as an external wallet of the account this
 * deposit was checked for, under the account's rules (a recent sign-in, never another account's wallet, no merge, no new account). A linked
 * wallet is never asked again, and a recent proof made during this sign-in is reused. Linking authorizes nothing: the deposit still needs
 * its own simulation and the person's explicit authorization in the wallet.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { linkSolanaDepositWallet } from '../app/account-action';
import { useWalletProof, walletProofMessage } from '../components/wallet-proof';
import { depositWalletStatus, unlockedWalletLive } from '../privacy/holder';
import { SOLANA_WALLET_CHAIN } from '../wallet/solana-wallet';
import type { CloakDepositWallet } from '../app/cloak-execution-action';
import styles from './page.module.css';

type Language = 'EN' | 'PT';
/** Every deposit card of this page re-reads its prerequisite when one of them links a wallet (one verification serves them all). */
const DEPOSIT_WALLET_LINKED = 'flofi:deposit-wallet-linked';
const STATUS_READ_MS = 15_000;
export type DepositWalletState = CloakDepositWallet | 'CHECKING' | 'MANAGED_UNLINKED';

/** The unlocked wallet's deposit prerequisite. Read when a deposit is composed, on return to the tab while unresolved, and on demand. */
export function useDepositWallet(active: boolean, wallet: string) {
  const [state, setState] = useState<{ readonly wallet: string; readonly status: DepositWalletState; readonly walletName: string; readonly scope: string }>(
    { wallet, status: 'CHECKING', walletName: '', scope: '' });
  const epoch = useRef(0);
  const check = useCallback(async () => {
    const mine = ++epoch.current;
    // A read that fails (a server action or code chunk that cannot be reached) is UNAVAILABLE, with "Check again": never a silent wait.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = await Promise.race([depositWalletStatus(), new Promise<'FAILED'>(resolve => { timer = setTimeout(() => resolve('FAILED'), STATUS_READ_MS); })])
      .catch(() => 'FAILED' as const).finally(() => clearTimeout(timer));
    if (mine !== epoch.current) return;
    // No unlocked account (locked meanwhile): nothing to answer yet, and nothing is offered. A read answered for another wallet never applies.
    const status: DepositWalletState = read === null ? 'CHECKING' : read === 'FAILED' || read.address !== wallet ? 'UNAVAILABLE'
      : read.status !== 'LINKED' && read.managed && read.status !== 'SESSION_CHANGED' && read.status !== 'UNAVAILABLE' ? 'MANAGED_UNLINKED' : read.status;
    setState({ wallet, status, walletName: read && read !== 'FAILED' ? read.walletName : '', scope: read && read !== 'FAILED' ? read.scope : '' });
  }, [wallet]);
  useEffect(() => {
    if (!active) return;
    // A wallet switch is a new prerequisite: the previous wallet's answer stops applying at once.
    setState({ wallet, status: 'CHECKING', walletName: '', scope: '' });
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
  // Back from a sign-in confirmed in another tab, or from the wallet app: read again while the prerequisite is unresolved.
  useEffect(() => {
    if (!active || current === 'LINKED' || current === 'CHECKING') return;
    const again = () => { void check(); };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [active, current, check]);
  return { status: active ? current : 'LINKED' as DepositWalletState, walletName: state.walletName, scope: state.scope, check };
}

const SLOW_WALLET_MS = 30_000;
const REAUTH_PATH = '/login?reauth=1&returnTo=%2Fapp';

/** Words for a verification that did not link the wallet. Never a raw code; Portuguese has its own sentence for every case. */
export function verificationMessage(code: string, pt: boolean): string {
  if (/_REJECTED$|^WALLET_REQUEST_REJECTED$/.test(code)) return pt ? 'Você recusou a verificação na carteira. Nada foi vinculado nem assinado.'
    : 'You declined the verification in your wallet. Nothing was linked or signed.';
  if (code === 'WALLET_PROOF_OTHER_WALLET') return pt
    ? 'A carteira mudou de conta durante a verificação. Nada foi vinculado. Selecione na carteira a conta que desbloqueou o saldo privado e verifique de novo.'
    : 'Your wallet switched accounts during verification. Nothing was linked. Select the account that unlocked the private balance in your wallet and verify again.';
  if (code === 'WALLET_PROOF_INCOMPLETE') return pt ? 'A verificação não terminou. Nada foi vinculado nem assinado. Verifique de novo.'
    : 'Verification did not finish. Nothing was linked or signed. Verify again.';
  if (code === 'ACCOUNT_WALLET_LINKED_ELSEWHERE' || code === 'ACCOUNT_IDENTITY_LINKED_ELSEWHERE') return pt
    ? 'Esta carteira pertence a outra conta FloFi. O FloFi nunca move uma carteira entre contas. Entre na outra conta para usá-la, ou deposite com uma carteira desta conta.'
    : 'This wallet belongs to another FloFi account. FloFi never moves a wallet between accounts. Sign in to that account to use it, or deposit from a wallet of this account.';
  if (code === 'ACCOUNT_SESSION_REQUIRED' || code === 'ACCOUNTS_NOT_CONFIGURED') return pt ? 'Sua sessão FloFi terminou. Entre de novo para continuar.'
    : 'Your FloFi session ended. Sign in again to continue.';
  if (code === 'CLOAK_SESSION_CHANGED') return pt ? 'Sua sessão FloFi mudou. Nada foi vinculado. Entre de novo e desbloqueie.'
    : 'Your FloFi session changed. Nothing was linked. Sign in again and unlock.';
  if (code === 'ACCOUNT_REAUTHENTICATION_REQUIRED' || code === 'WALLET_PROOF_STALE' || code === 'WALLET_SESSION_REQUIRED') return pt
    ? 'A verificação expirou. Confirme que é você e verifique a carteira de novo.' : 'The verification expired. Confirm it’s you and verify the wallet again.';
  if (code === 'ACCOUNT_WALLET_LINK_FAILED' || code === 'ACCOUNTS_UNAVAILABLE' || code === 'ACCOUNT_REQUEST_FAILED') return pt
    ? 'O FloFi não conseguiu vincular a carteira agora. Nada foi assinado. Tente de novo.' : 'FloFi could not link the wallet right now. Nothing was signed. Try again.';
  return pt ? 'A verificação não foi concluída. Nada foi vinculado nem assinado. Confira a carteira e tente de novo.' : walletProofMessage(code, 'solana');
}

/** The missing step for a deposit from a wallet the account does not hold yet. Rendered only while that step is unresolved. */
export function DepositWalletStep({ status, wallet, walletName, scope, language, onLinked, check }: { status: DepositWalletState; wallet: string; walletName: string; scope: string;
  language: Language; onLinked: () => void; check: () => Promise<void> }) {
  const pt = language === 'PT';
  if (status === 'LINKED') return null;
  // Review waits for this read: say so, quietly, instead of a disabled action with no reason.
  if (status === 'CHECKING') return <p className={styles.note} role="status" data-deposit-wallet="checking">{pt ? 'Verificando a carteira do depósito…' : 'Checking the deposit wallet…'}</p>;
  return <div className={styles.privateFields} data-deposit-wallet={status.toLowerCase()}>
    {status === 'VERIFY' || status === 'CONFIRM_ACCOUNT'
      ? <VerifyWallet confirm={status === 'CONFIRM_ACCOUNT'} wallet={wallet} walletName={walletName} scope={scope} pt={pt} onLinked={onLinked} check={check}/>
      : <div role="alert">
        <p className={styles.note}>{status === 'SESSION_CHANGED' ? pt ? 'Sua sessão FloFi mudou. Entre de novo e desbloqueie.' : 'Your FloFi session changed. Sign in again and unlock.'
          : status === 'MANAGED_UNLINKED' ? pt ? 'Esta FloFi Wallet ainda não aparece na sua conta. Abra Configurações > Carteiras para sincronizá-la e depois volte aqui.'
            : 'This FloFi Wallet is not listed in your account yet. Open Settings > Wallets to sync it, then come back here.'
          : pt ? 'Não foi possível confirmar a carteira do depósito agora. Nada foi preparado.' : 'FloFi could not check the deposit’s wallet right now. Nothing was prepared.'}</p>
        {status === 'UNAVAILABLE' && <button type="button" className={styles.outline} onClick={() => void check()}>{pt ? 'Verificar de novo' : 'Check again'}</button>}
      </div>}
  </div>;
}

function VerifyWallet({ confirm, wallet, walletName, scope, pt, onLinked, check }: { confirm: boolean; wallet: string; walletName: string; scope: string; pt: boolean;
  onLinked: () => void; check: () => Promise<void> }) {
  // The Cloak account is always on Solana Mainnet: the proof is asked there (never another cluster, which would move the wallet off it).
  const proof = useWalletProof('solana', SOLANA_WALLET_CHAIN);
  const [phase, setPhase] = useState<'idle' | 'signing' | 'linking'>('idle'), [error, setError] = useState<string | null>(null), [slow, setSlow] = useState(false);
  const [rechecking, setRechecking] = useState<'idle' | 'busy' | 'pending'>('idle');
  const inFlight = useRef(0);
  async function verify() {
    // One verification at a time, decided at the click: a second click before React re-renders asks the wallet nothing.
    if (inFlight.current) return;
    const mine = inFlight.current = Date.now();
    setError(null); setSlow(false); setPhase('signing');
    const slowTimer = setTimeout(() => setSlow(true), SLOW_WALLET_MS);
    const current = () => inFlight.current === mine;
    try {
      // The browser's connected wallet must still be the one that unlocked the private account (a switch is never verified in its place).
      if (proof.connected && proof.connected !== wallet) throw new Error('WALLET_PROOF_OTHER_WALLET');
      const link = async (key: string, name: string) => {
        // The provider may have switched accounts meanwhile (while it was signing, before the page re-rendered): asked of the provider itself.
        if (!await unlockedWalletLive(wallet)) throw new Error('WALLET_PROOF_OTHER_WALLET');
        return linkSolanaDepositWallet(scope, wallet, key, name).catch(() => ({ ok: false as const, code: 'ACCOUNT_WALLET_LINK_FAILED' }));
      };
      // This browser may already hold a recent server-verified proof of exactly this wallet: it is used without a second signature. The server
      // decides whether it is still good (made during this sign-in, within the step-up window, for this wallet); otherwise the wallet signs anew.
      let linked = proof.proven === wallet ? (setPhase('linking'), await link(walletName || 'Solana', walletName || 'Solana')) : null;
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
      onLinked();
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
  async function recheck() {
    setRechecking('busy');
    await check();
    // Still on this step after the read: the sign-in has not been confirmed yet (the component is gone once it has).
    setRechecking('pending');
  }
  const busy = phase !== 'idle' || proof.busy || proof.checking;
  return <>
    <p className={styles.note}><strong>{pt ? 'Verifique esta carteira na sua conta FloFi' : 'Verify this wallet for your FloFi account'}</strong></p>
    <p className={styles.note}>{pt
      ? 'Esta carteira desbloqueou o saldo privado, mas ainda não está vinculada à sua conta FloFi. A verificação pede uma assinatura de mensagem que comprova que a carteira é sua: ela não move fundos nem autoriza o depósito. A carteira fica salva nas carteiras da sua conta, de onde você pode removê-la. Depois, revise e autorize o depósito.'
      : 'This wallet unlocked the private balance but is not linked to your FloFi account yet. Verification asks for a message signature proving the wallet is yours: it moves no funds and does not authorize the deposit. The wallet is saved with your account’s wallets, where you can remove it. Then review and authorize the deposit.'}</p>
    {confirm ? <>
      <p className={styles.note}>{pt ? 'Por segurança, vincular uma carteira pede um login recente. Confirme que é você em uma nova aba e volte: esta etapa confere de novo sozinha.'
        : 'For your security, linking a wallet needs a recent sign-in. Confirm it’s you in a new tab and come back: this step checks again by itself.'}</p>
      <div className={styles.headActions}>
        <a className={styles.primary} href={REAUTH_PATH} target="_blank" rel="noopener noreferrer" data-deposit-wallet-reauth="">{pt ? 'Confirmar que sou eu' : 'Confirm it’s me'}<span className={styles.srOnly}>{pt ? ' (abre em nova aba)' : ' (opens in a new tab)'}</span></a>
        <button type="button" className={styles.outline} disabled={rechecking === 'busy'} aria-busy={rechecking === 'busy' || undefined} onClick={() => void recheck()}>
          {rechecking === 'busy' ? pt ? 'Verificando…' : 'Checking…' : pt ? 'Já confirmei' : 'I’ve confirmed'}</button>
      </div>
      <p role="status" className={styles.note}>{rechecking === 'pending' ? pt ? 'Ainda não confirmado. Confirme primeiro na outra aba.' : 'Not confirmed yet. Confirm in the other tab first.' : ''}</p>
    </> : <div className={styles.headActions}>
      <button type="button" className={styles.primary} disabled={busy} aria-busy={phase !== 'idle' || undefined} data-deposit-wallet-verify="" onClick={() => void verify()}>
        {phase === 'signing' ? pt ? 'Confirme na carteira…' : 'Confirm in your wallet…' : phase === 'linking' ? pt ? 'Vinculando…' : 'Linking…' : pt ? 'Verificar carteira' : 'Verify wallet'}</button>
      {slow && phase === 'signing' && <button type="button" className={styles.outline} onClick={cancel}>{pt ? 'Parar de esperar' : 'Stop waiting'}</button>}
    </div>}
    <div role="status" className={styles.note}>{slow ? pt ? 'Sua carteira ainda não respondeu. Abra a carteira para aprovar ou recusar a verificação, ou pare de esperar e verifique de novo.'
      : 'Your wallet has not answered yet. Open it to approve or decline the verification, or stop waiting and verify again.' : ''}</div>
    {error && <p role="alert" className={styles.note} data-deposit-wallet-error="">{verificationMessage(error, pt)}</p>}
  </>;
}

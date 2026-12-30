// SPDX-License-Identifier: AGPL-3.0-only
'use client';
// BUILD-PRIVACY-002…006: the optional Cloak panel. portfolio.tsx loads this module only in builds whose
// FLOFI_CLOAK_REVISION is set (next.config.ts), so every other build carries none of it or the Cloak SDK.
import { PrivateSteps } from '../components/cloak-workflow';
import { PrivateSchedules, ScheduleButton } from './private-schedules';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { useProductBootstrap } from '../state/product-bootstrap';
import { useJupiter } from '../state/jupiter-store';
import { useAccountPresence } from '../state/account-presence';
import { compatiblePrivacySession, privacyWalletIssue } from '../privacy/vault';
import { cloakAccessAction, cloakAccessReason, cloakAccessState, type CloakAccessState } from '../privacy/access';
import { signInHere } from './paths';
import { admitCloak, cloakAccountFor, executeCloak, executeCloakBatch, forgetCloakRecords, linkCloakReads, lockCloak, prepareCloak, prepareCloakBatch, refreshCloak, unlockCloak, useCloak, warmCloakCircuits } from '../privacy/holder';
import type { ExecutionStage, AmountRange, BatchItem, BatchPlan, OperationIntent, OperationPlan, PrivacyAsset, SwapOutput } from '../privacy/operations';
import type { OperationRecord, OperationState } from '../privacy/journal';
import { formatTokenAmount, parseTokenAmount } from '../domain/jupiter-authoring';
import { readCloakHandoff, withAsset, type CloakHandoff, type CloakSeed } from '../domain/cloak-intent';
import { exactTokenAmount, shortAddress } from '../domain/wallet-portfolio';
import { displayTokenAmount } from '../domain/token-amount-display';
import { ShortAmount } from '../components/token-amount-text';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import styles from './page.module.css';
import { AssetPicker } from './asset-picker';
import { Icon, paths } from './icons';
import { TokenBrandIcon } from '../components/brand-icon';
import { FLOFI_WALLET_MESSAGES } from '../wallet/flofi-signing';
import { translate } from '../i18n/translate';
import picker from './asset-picker.module.css';
import entryStyles from './private-entry.module.css';
import { revalidatePortfolio, useKeptPortfolio } from './portfolio-store';
import { holdingsOn } from './picker-balances';
import { usePrivateOperationRunning } from '../privacy/activity';
import { useDepositWallet } from './private-deposit-wallet';

type Language = 'EN' | 'PT';
export type PrivatePrices = Partial<Record<PrivacyAsset, { readonly usd: string; readonly observedAt: string }>>;
const ASSETS = ['SOL', 'USDC', 'USDT', 'BRS'] as const;
/** Cloak's private swap sells SOL for these only (SDK 0.2.26); BRS is never a swap output. */
const SWAP_OUTPUTS = ['USDC', 'USDT'] as const;
const decimalsOf = (asset: PrivacyAsset) => SOLANA_MAINNET_TOKENS[asset].decimals;
const show = (units: bigint | string, asset: PrivacyAsset, language: Language) => exactTokenAmount(String(units), decimalsOf(asset), language);
/** BUILD-FLOFI-UX-POLISH-001 (P02): a balance or a past amount as the rest of Portfolio writes it; what is about to be authorized keeps every digit (`show`). */
const Brief = ({ units, asset, language }: { units: bigint | string; asset: PrivacyAsset; language: Language }) => {
  const shown = displayTokenAmount({ units: String(units), decimals: decimalsOf(asset) }, { rounding: 'down', language });
  return shown ? <ShortAmount shown={shown}/> : <>{show(units, asset, language)}</>;
};
const cents = (value: bigint) => `$${value / 100n}.${String(value % 100n).padStart(2, '0')}`;

/** USD value of base units at a verified price, in cents; null when the price is missing. Never a zero for "unknown". */
export function privateValueUsd(units: bigint, asset: PrivacyAsset, prices: PrivatePrices): bigint | null {
  if (units === 0n) return 0n;
  const price = prices[asset]?.usd;
  if (!price || !/^(0|[1-9][0-9]*)(\.[0-9]{1,18})?$/.test(price)) return null;
  const [whole, fraction = ''] = price.split('.'), scale = 10n ** 18n;
  const exact = BigInt(whole!) * scale + BigInt(fraction.padEnd(18, '0'));
  return units * exact * 100n / (10n ** BigInt(decimalsOf(asset)) * scale);
}

type Balance = { amounts: Record<PrivacyAsset, bigint>; reserved: Record<PrivacyAsset, bigint>; pendingCount: number; diagnostics?: { readonly legacy: number } };
/** Each private unit counted once: spendable plus in flight. Null unless every held asset has a verified price. */
export function privateTotalUsd(balance: Balance, prices: PrivatePrices): bigint | null {
  let total = 0n;
  for (const asset of ASSETS) {
    const value = privateValueUsd(balance.amounts[asset] + balance.reserved[asset], asset, prices);
    if (value === null) return null;
    total += value;
  }
  return total;
}

/** P09 (BUILD-FLOFI-PRODUCT-EVOLUTION-001): the sum of the assets with a verified price, and the held assets without one (BRS has none). */
export function privatePricedSubtotal(balance: Balance, prices: PrivatePrices): { readonly subtotal: bigint; readonly unpriced: readonly PrivacyAsset[] } {
  let subtotal = 0n;
  const unpriced: PrivacyAsset[] = [];
  for (const asset of ASSETS) {
    const value = privateValueUsd(balance.amounts[asset] + balance.reserved[asset], asset, prices);
    if (value === null) unpriced.push(asset); else subtotal += value;
  }
  return { subtotal, unpriced };
}

/** Only the local, explicitly authorized scan populates this table. It never feeds shared portfolio state. */
export function PrivateHoldings({ balance, language, prices = {} }: { balance: Balance; language: Language; prices?: PrivatePrices }) {
  const pt = language === 'PT', total = privateTotalUsd(balance, prices), { subtotal, unpriced } = privatePricedSubtotal(balance, prices);
  // P09: a complete total only when every held asset is priced; otherwise the priced subtotal, named as such, and the unpriced assets.
  const held = (asset: PrivacyAsset) => balance.amounts[asset] > 0n || balance.reserved[asset] > 0n;
  const priced = ASSETS.filter(asset => !unpriced.includes(asset) && held(asset)), heldUnpriced = unpriced.filter(held);
  return <>
    {ASSETS.every(asset => !balance.amounts[asset] && !balance.reserved[asset]) && <div className={styles.panelBody}><p role="status" className={styles.note}>
      {pt ? 'Sem saldo privado disponível. Deposite ou receba um pagamento privado.' : 'No private funds available. Deposit or receive a private payment.'}</p></div>}
    <div className={styles.tableWrap} role="region" aria-label={pt ? 'Saldo privado' : 'Private balance'} tabIndex={0}>
      <table className={styles.table}>
        <thead><tr><th scope="col">{pt ? 'Ativo' : 'Asset'}</th><th scope="col" className={styles.end}>{pt ? 'Disponível' : 'Available'}</th>
          <th scope="col" className={styles.end}>{pt ? 'Em andamento' : 'In progress'}</th><th scope="col" className={styles.end}>{pt ? 'Valor' : 'Value'}</th></tr></thead>
        <tbody>{fundedFirst(balance.amounts).map(asset => {
          const value = privateValueUsd(balance.amounts[asset] + balance.reserved[asset], asset, prices);
          return <tr key={asset}><th scope="row"><span className={styles.privateAsset}><span aria-hidden="true" className={styles.privateAssetIcon}>
            <TokenBrandIcon symbol={asset} network={SOLANA_MAINNET_CHAIN} address={asset === 'SOL' ? undefined : SOLANA_MAINNET_TOKENS[asset].mint}/></span>{asset}</span></th>
            <td className={styles.end}><Brief units={balance.amounts[asset]} asset={asset} language={language}/></td>
            <td className={styles.end}><Brief units={balance.reserved[asset]} asset={asset} language={language}/></td>
            <td className={styles.end} data-valuation={value === null ? 'unavailable' : undefined}>{value === null ? pt ? 'Valor indisponível' : 'Valuation unavailable' : cents(value)}</td></tr>;
        })}</tbody>
      </table>
    </div>
    <div className={styles.panelFoot}>
      {total !== null ? <p className={styles.monoLine} data-private-total="">{pt ? 'Total privado' : 'Private total'} · {cents(total)}</p>
        : priced.length > 0 && <p className={styles.monoLine} data-private-subtotal="">{pt ? 'Subtotal com preço verificado' : 'Subtotal of priced assets'} · {cents(subtotal)}</p>}
      {total === null && priced.length > 0 && heldUnpriced.length > 0 && <p className={styles.note} data-private-unpriced="">{pt
        ? `Sem preço verificado: ${heldUnpriced.join(', ')}. ${heldUnpriced.length > 1 ? 'Os saldos aparecem, mas os valores não entram' : 'O saldo aparece, mas o valor não entra'} no subtotal.`
        : `No verified price: ${heldUnpriced.join(', ')}. ${heldUnpriced.length > 1 ? 'Their balances are shown but not included' : 'Its balance is shown but not included'} in the subtotal.`}</p>}
      {balance.pendingCount > 0 && <p className={styles.note}>{pt ? 'Pagamentos recebidos aguardando confirmação (ainda não incluídos)' : 'Incoming payments awaiting confirmation (not included yet)'} · {balance.pendingCount}</p>}
      <p className={styles.note}>{pt
        ? 'Pagamentos recentes podem demorar a aparecer. Valores em dólar são estimativas com preços públicos.'
        : 'Recent payments may take time to appear. Dollar values are estimates from public prices.'}</p>
      {(balance.diagnostics?.legacy ?? 0) > 0 && <p className={styles.note}>{pt
        ? `${balance.diagnostics!.legacy} item(ns) antigo(s) do Cloak não entram neste saldo. Eles exigem uma migração do Cloak que o FloFi não oferece.`
        : `${balance.diagnostics!.legacy} older Cloak item(s) are not counted here. They need a Cloak migration that FloFi does not offer.`}</p>}
    </div>
  </>;
}

/** The widened connect-src applies only to documents first loaded at these paths (proxy.ts). A client-side move keeps the first policy. */
export function cloakReadsAllowed(documentUrl: string | undefined): boolean {
  try { return documentUrl !== undefined && ['/app', '/app/dashboard', '/app/automations'].includes(new URL(documentUrl).pathname); } catch { return false; }
}
export const documentReady = () => typeof performance !== 'undefined' &&
  cloakReadsAllowed((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.name);

/** The signed-in FloFi profile and the connected, Cloak-compatible wallet; null hides every Cloak surface. */
export function useCloakEligibility(address: string | null) {
  const { session } = useJupiter();
  const { conversationScope, accountPresence } = useProductBootstrap();
  const { presence } = useAccountPresence(!!conversationScope && accountPresence?.signedIn === true, accountPresence);
  const active = address && cloakAccountFor(address);
  const ready = !!address && !!presence?.signedIn && !!conversationScope && !!session && session.account.address === address && compatiblePrivacySession(session);
  // Sign-out, another FloFi profile or another wallet: the keys are dropped (A01 session invalidation).
  useEffect(() => {
    if (!ready || (address && cloakAccountFor(address) && cloakAccountFor(address)?.accountId !== conversationScope)) lockCloak();
  }, [ready, conversationScope, address]);
  useEffect(() => {
    // Another wallet's proof locks the private account. BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P01): the unlocked wallet proving itself (the deposit's
    // ownership verification) changes no authority, since the keys are that wallet's: it keeps the account unlocked. A proof that names no
    // address still locks.
    const proofChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ namespace?: unknown; account?: unknown } | null>).detail;
      if (detail?.namespace === 'solana' && typeof detail.account === 'string' && cloakAccountFor(detail.account)) return;
      lockCloak();
    };
    window.addEventListener('pagehide', lockCloak);
    window.addEventListener(WALLET_PROOF_CHANGED, proofChanged);
    return () => { window.removeEventListener('pagehide', lockCloak); window.removeEventListener(WALLET_PROOF_CHANGED, proofChanged); };
  }, []);
  return ready && (!active || active.accountId === conversationScope) ? { unlock: (signal: AbortSignal) => unlockCloak(session!, conversationScope!, signal), scope: conversationScope! } : null;
}

/**
 * BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P02): where the person stands on the way to their private balance (`privacy/access.ts`), for the wallet
 * the surface shows. It reads the same facts as `useCloakEligibility` and grants nothing: the private account is still offered only by that hook.
 */
export function useCloakAccess(address: string | null): CloakAccessState {
  const { session, restoring } = useJupiter();
  const { conversationScope, accountPresence } = useProductBootstrap();
  const enabled = !!conversationScope && accountPresence?.signedIn === true;
  const { presence } = useAccountPresence(enabled, accountPresence);
  const cloak = useCloak(), active = address ? cloakAccountFor(address) : null;
  const shown = session && (!address || session.account.address === address) ? session : null;
  return cloakAccessState({
    signedIn: !enabled ? false : presence ? presence.signedIn : null, scope: conversationScope ?? null, restoring,
    wallet: shown ? { issue: privacyWalletIssue(shown) } : null,
    otherProfile: !!active && active.accountId !== conversationScope,
    cloak: { status: cloak.status, code: cloak.code, mine: !!shown && cloak.address === shown.account.address },
  });
}
/**
 * The reason a private surface cannot continue, and its one next step. Every step only opens something the person then does (FloFi's sign-in,
 * the wallet selector, the wallet's own Mainnet connection): nothing here signs, unlocks or moves funds by itself. Shown only while the wallet is
 * not eligible; once it is, each surface shows its own unlock (or the account), so this component offers no unlock or retry of its own.
 */
export function CloakAccessGuide({ state, language, className }: { state: CloakAccessState; language: Language; className?: string | undefined }) {
  const pt = language === 'PT', jupiter = useJupiter();
  // Eligibility and access read the same facts; if they ever disagree, offer the wallet step rather than an endless "checking" with no action.
  const shown: CloakAccessState = state === 'LOCKED' || state === 'UNLOCKED' ? 'RECONNECT_WALLET' : state;
  const action = cloakAccessAction(shown);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  // A failure belongs to the step that failed: another step starts clean.
  useEffect(() => { setFailed(false); }, [shown]);
  async function run(work: () => Promise<boolean>) {
    setBusy(true); setFailed(false);
    try { if (!await work()) setFailed(true); } catch { setFailed(true); } finally { setBusy(false); }
  }
  const label = action === 'SIGN_IN' ? pt ? 'Entrar no FloFi' : 'Sign in to FloFi'
    : action === 'CONNECT_SOLANA' || action === 'CHOOSE_WALLET' ? pt ? 'Conectar carteira Solana' : 'Connect Solana wallet'
    : action === 'SWITCH_NETWORK' ? pt ? 'Conectar na Solana Mainnet' : 'Connect on Solana Mainnet'
    : action === 'RECONNECT_WALLET' ? pt ? 'Conectar carteira de novo' : 'Connect wallet again' : null;
  // Only the sentences are a live region; the controls are not re-announced with them.
  return <div className={className} data-cloak-access={shown}>
    <p className={styles.note} role="status">{cloakAccessReason(shown, pt)}</p>
    {action === 'SIGN_IN' && <a className={styles.outline} href={signInHere()}>{label}</a>}
    {(action === 'CONNECT_SOLANA' || action === 'CHOOSE_WALLET' || action === 'RECONNECT_WALLET') && <button type="button" className={styles.outline} disabled={busy}
      onClick={() => void run(async () => (await jupiter.connect('solana:mainnet')) !== null)}>{label}</button>}
    {action === 'SWITCH_NETWORK' && <button type="button" className={styles.outline} disabled={busy}
      onClick={() => void run(async () => (await jupiter.switchClusterTo('solana:mainnet')).ok)}>{label}</button>}
    {failed && <p className={styles.note} role="status">{pt ? 'A carteira não conectou. Nada foi assinado. Tente de novo ou escolha outra carteira.' : 'The wallet did not connect. Nothing was signed. Try again or choose another wallet.'}</p>}
  </div>;
}

/** Why the private balance is not offered: the same sentence on every surface. */
export const notEligible = (pt: boolean) => pt ? 'Para usar o saldo privado, entre no FloFi com uma carteira Solana que assine mensagens.'
  : 'To use your private balance, sign in to FloFi with a Solana wallet that can sign messages.';
export const PRIVATE_VIEW_FLAG = 'flofi.private-view';
export function PrivateBalancePanel({ address, language, revision, prices = {} }:
  { address: string; language: Language; revision: string; prices?: PrivatePrices }) {
  const eligible = useCloakEligibility(address), access = useCloakAccess(address);
  // BUILD-PRIVACY-004: a Telegram or MCP handoff opens here with its request in the fragment. It is read by this panel, which stays mounted
  // while the wallet connects (the account below mounts only then and again per wallet), and removed from the address bar after the render:
  // a render React discards or repeats reads the same fragment (BUILD-FLOFI-PRODUCT-EVOLUTION-001: the handoff was lost that way).
  const [handoff] = useState(() => typeof location === 'undefined' ? null : readCloakHandoff(location.hash));
  useEffect(() => {
    if (handoff && readCloakHandoff(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);
  }, [handoff]);
  // P02: the precise reason and its next step, instead of one generic sentence.
  if (!eligible) return <CloakAccessGuide className={styles.state} state={access} language={language}/>;
  return <CloakPanel key={eligible.scope + address} language={language} revision={revision} prices={prices} unlock={eligible.unlock} handoff={handoff}/>;
}

export function UnlockButton({ language, unlock }: { language: Language; unlock: (signal: AbortSignal) => Promise<void> }) {
  const pt = language === 'PT', cloak = useCloak(), [allowed] = useState(documentReady);
  // Only approved product documents carry the Cloak connect-src: reload one of them, never widen another page's policy.
  if (!allowed) return <button type="button" className={styles.outline}
    onClick={() => {
      // The reload returns to the private view the person was in, once.
      try { sessionStorage.setItem(PRIVATE_VIEW_FLAG, '1'); } catch { /* the reload still works */ }
      if (['/app', '/app/dashboard', '/app/automations'].includes(location.pathname)) location.reload(); else location.assign('/app');
    }}>{pt ? 'Recarregar para continuar' : 'Reload to continue'}</button>;
  if (cloak.status === 'unlocking') return <button type="button" className={styles.outline} onClick={lockCloak}>
    {pt ? 'Cancelar desbloqueio' : 'Cancel unlock'}</button>;
  return <button type="button" className={styles.outline} onClick={() => void unlock(new AbortController().signal)}>
    {pt ? 'Desbloquear conta privada' : 'Unlock private account'}</button>;
}

/**
 * P09: the actual Cloak receiving address, shown only after the authorized unlock. BUILD-CLOAK-AUTHORIZATION-HOTFIX-001 (P03): directly in the
 * Portfolio's own container (no card of its own), one line truncated to fit, with compact icon actions: Copy (always the complete address) and
 * the QR, drawn locally on request. What the address is for is said in the panel's "What stays private" disclosure.
 */
function Receive({ address, pt }: { address: string; pt: boolean }) {
  const [qr, setQr] = useState(''), [shown, setShown] = useState(false), [status, setStatus] = useState(''), [failed, setFailed] = useState(false), title = useId(), qrId = useId();
  // The confirmation is announced, then cleared, so a second Copy is announced again.
  useEffect(() => { if (!status) return; const timer = window.setTimeout(() => setStatus(''), 3_000); return () => window.clearTimeout(timer); }, [status]);
  async function copy() {
    try { await navigator.clipboard.writeText(address); setFailed(false); setStatus(pt ? 'Endereço privado copiado' : 'Private address copied'); }
    // Said on screen too, with the whole address shown wrapped to select by hand: nobody pastes an older clipboard believing it is this one.
    catch { setFailed(true); setStatus(pt ? 'Não foi possível copiar. Selecione o endereço completo abaixo e copie manualmente.' : 'Copy failed. Select the full address below and copy it manually.'); }
  }
  async function toggleQr() {
    const next = !shown;
    setShown(next);
    if (!next || qr) return;
    try { setQr(await (await import('qrcode')).toDataURL(address, { width: 192, margin: 4 })); }
    catch { setShown(false); setFailed(false); setStatus(pt ? 'QR indisponível.' : 'QR unavailable.'); }
  }
  const copyLabel = pt ? 'Copiar endereço privado completo' : 'Copy full private address', qrLabel = shown ? pt ? 'Ocultar QR do endereço privado' : 'Hide private address QR' : pt ? 'Mostrar QR do endereço privado' : 'Show private address QR';
  return <div className={styles.privateReceive} role="group" aria-labelledby={title} data-private-receive="">
    <span className={styles.statLabel} id={title}>{pt ? 'Endereço privado para receber' : 'Private receiving address'}</span>
    <div className={styles.privateReceiveRow}>
      {/* One line: the start shrinks with an ellipsis and the last characters stay in view, so both ends can be checked. The text is the
          whole address (start + end), for copying by hand and for screen readers. */}
      <span className={styles.privateAddress} title={address} data-private-address=""><span className={styles.privateAddressHead}>{address.slice(0, -8)}</span><span>{address.slice(-8)}</span></span>
      <button type="button" className={styles.privateIconButton} aria-label={copyLabel} title={copyLabel} data-private-copy="" onClick={() => void copy()}>
        <Icon size={16}>{status === (pt ? 'Endereço privado copiado' : 'Private address copied') ? paths.check : paths.copy}</Icon></button>
      <button type="button" className={styles.privateIconButton} aria-label={qrLabel} title={qrLabel} aria-expanded={shown} aria-controls={shown ? qrId : undefined}
        data-private-qr="" onClick={() => void toggleQr()}><Icon size={16}>{paths.qr}</Icon></button>
    </div>
    <span role="status" className={failed || status === (pt ? 'QR indisponível.' : 'QR unavailable.') ? styles.note : styles.srOnly}>{status}</span>
    {failed && <p className={styles.privateAddressFull} data-private-address-full="">{address}</p>}
    {shown && qr && <img id={qrId} className={styles.privateQr} width={192} height={192} src={qr} alt={pt ? 'QR do endereço privado' : 'Private address QR'}/>}
  </div>;
}

function CloakPanel({ language, revision, prices, unlock, handoff }:
  { language: Language; revision: string; prices: PrivatePrices; unlock: (signal: AbortSignal) => Promise<void>; handoff: CloakHandoff | null }) {
  const pt = language === 'PT', title = useId(), cloak = useCloak(), [allowed] = useState(documentReady);
  const running = usePrivateOperationRunning();
  const [confirmForget, setConfirmForget] = useState<null | 'closed' | 'open'>(null);
  const busy = cloak.status === 'unlocking' || cloak.status === 'refreshing', unlocked = cloak.status === 'ready' || cloak.status === 'refreshing';
  async function forget(includeOpen: boolean) {
    setConfirmForget(null);
    try { await forgetCloakRecords(includeOpen); } catch (cause) { if (cause instanceof Error && cause.message === 'CLOAK_OPERATION_OPEN') setConfirmForget('open'); }
  }
  // Private figures (holdings, totals, availability and its validation text) are never captured by product analytics, as on Chat and Canvas.
  // P09 (BUILD-FLOFI-PRODUCT-EVOLUTION-001): an account and balance overview, as the public Portfolio. Deposits, sends, withdrawals, swaps, their
  // Reviews and authorizations happen in the private Chat and Canvas; only a channel handoff (Telegram, MCP) still opens its own card here.
  const operational = !!handoff && handoff.kind !== 'balance' && handoff.kind !== 'status';
  return <section className={`ph-no-capture ${styles.panel}`} aria-labelledby={title} data-private-portfolio="">
    <div className={styles.panelHead}>
      <h2 className={styles.panelTitle} id={title}>{pt ? 'Saldo privado' : 'Private balance'} · Cloak</h2>
      <div className={styles.headActions}>
        <span className={styles.pill} data-tone={unlocked ? 'success' : cloak.status === 'unlocking' ? 'attention' : 'info'} data-private-status={unlocked ? 'unlocked' : cloak.status === 'unlocking' ? 'unlocking' : 'locked'}>
          {unlocked ? pt ? 'Desbloqueada' : 'Unlocked' : cloak.status === 'unlocking' ? pt ? 'Desbloqueando' : 'Unlocking' : pt ? 'Bloqueada' : 'Locked'}</span>
        <span className={styles.monoLine}>Solana{cloak.address ? ` · ${shortAddress(cloak.address)}` : ''}</span>
        {unlocked && <>
          <button type="button" className={styles.outline} disabled={busy || running} onClick={() => void refreshCloak()}>{pt ? 'Atualizar' : 'Refresh'}</button>
          <button type="button" className={styles.outline} disabled={running} onClick={lockCloak}>{pt ? 'Bloquear' : 'Lock'}</button>
        </>}
      </div>
    </div>
    <div className={styles.panelBody}>
      {!unlocked && <p className={styles.note}>{!allowed ? pt ? 'Recarregue esta página para usar o saldo privado.' : 'Reload this page to use your private balance.' : pt
        ? 'Assine a mesma mensagem duas vezes para desbloquear sua conta privada neste dispositivo. Nenhum fundo será movimentado. Assine somente no FloFi: outro site que obtiver essas assinaturas poderia abrir sua conta privada.'
        : 'Sign the same message twice to unlock your private account on this device. No funds will move. Sign this only on FloFi: another site that gets these signatures could open your private account.'}</p>}
      {!unlocked && <div className={styles.headActions}><UnlockButton language={language} unlock={unlock}/></div>}
      {running && <p role="status" className={styles.note}>{pt ? 'Aguarde o resultado antes de bloquear ou atualizar.' : 'Wait for the result before locking or refreshing.'}</p>}
      {/* Announced, not kept on screen: once unlocked, the Refresh and Lock buttons already say so. */}
      <p role="status" className={cloak.status === 'ready' ? styles.srOnly : styles.note}>{cloak.status === 'unlocking' ? pt ? 'Confirme carteira privada' : 'Confirm private wallet' : busy ? pt ? 'Verificando seu saldo privado…' : 'Checking your private balance…' : cloak.status === 'ready' ? pt ? 'Conta privada desbloqueada.' : 'Private account unlocked.' : ''}</p>
      {(cloak.status === 'failed' || cloak.status === 'ready' && !cloak.scan) && <CloakFailure code={cloak.code} language={language}/>}
      {cloak.linkedReads && <p className={styles.note}>{pt ? 'As leituras da Solana usam a sua sessão até você bloquear a conta privada.' : 'Solana reads use your session until you lock the private account.'}</p>}
      {unlocked && cloak.receiveAddress && <Receive key={cloak.receiveAddress} address={cloak.receiveAddress} pt={pt}/>}
      <Boundaries pt={pt} overview={!operational}/>
    </div>
    {unlocked && cloak.scan && <PrivateHoldings balance={cloak.scan} language={language} prices={prices}/>}
    {/* A channel handoff (BUILD-PRIVACY-004) still opens the card it was created for, here where its link lands. */}
    {handoff?.kind === 'workflow' && cloak.address && <PrivateSteps editable language={language} wallet={cloak.address} seed={{ kind: 'deposit' }}/>}
    {/* Kept mounted while the balance is read again after an operation, so its Review still shows the outcome; a new Review waits for the read. */}
    {operational && unlocked && cloak.scan && cloak.address && handoff.kind !== 'workflow' && handoff.kind !== 'cancel' && handoff.kind !== 'batch' && <OperationComposer language={language} wallet={cloak.address} blocked={cloak.status === 'refreshing'}
      initial={handoff.kind === 'schedule' ? { kind: 'transfer' as const, scheduled: true } : { ...handoff, kind: handoff.kind } as ComposerSeed}/>}
    {operational && unlocked && cloak.scan && handoff.kind === 'batch' && <BatchComposer language={language} expanded blocked={cloak.status === 'refreshing'}/>}
    {operational && (handoff.kind === 'cancel' || handoff.kind === 'schedule') && cloak.address && <PrivateSchedules key={cloak.address} language={language}/>}
    {cloak.records.length > 0 && <OperationHistory records={cloak.records} language={language}/>}
    <div className={styles.panelFoot}>
      {cloak.journalMode && <p className={styles.note}>{cloak.journalMode === 'account' ? language === 'PT'
        ? 'Histórico privado criptografado na sua conta FloFi: visível em qualquer dispositivo desta carteira, ilegível para o FloFi.'
        : 'Private history is encrypted on your FloFi account: visible on any device with this wallet, unreadable by FloFi.' : language === 'PT'
        ? 'Histórico privado apenas neste dispositivo.' : 'Private history on this device only.'}</p>}
      <span className={styles.headActions}>
        {cloak.address && confirmForget === null && <button type="button" className={styles.link} disabled={running} onClick={() => setConfirmForget('closed')}>{pt ? 'Apagar histórico privado' : 'Delete private history'}</button>}
        <a className={styles.link} href={`https://github.com/FloFi-xyz/FloFi/tree/${revision}`} target="_blank" rel="noopener noreferrer">{pt ? 'Código-fonte' : 'Source code'}</a>
        <a className={styles.link} href={`https://github.com/FloFi-xyz/FloFi/blob/${revision}/THIRD_PARTY_NOTICES.md`} target="_blank" rel="noopener noreferrer">{pt ? 'Licenças' : 'Licenses'}</a>
      </span>
      {cloak.address && confirmForget !== null && <div role="group" aria-label={pt ? 'Apagar histórico privado' : 'Delete private history'}>
        <p className={styles.note}>{confirmForget === 'open' ? pt
          ? 'Há uma operação cujo resultado ainda não foi confirmado. Apagar agora impede que os dispositivos sincronizados detectem uma duplicação dela.'
          : 'An operation’s outcome is not confirmed yet. Deleting now stops synced devices from detecting a duplicate of it.' : pt
          ? 'Apaga seu histórico privado, os fluxos salvos e os dados guardados neste dispositivo. Os agendamentos não são apagados: cancele e exclua cada um separadamente. Seus fundos não são afetados: ao desbloquear com a carteira, o saldo é recuperado.'
          : 'Deletes your private history, saved workflows and the data stored on this device. Schedules are not deleted: cancel and delete them separately. Your funds are not affected: unlocking with your wallet restores the balance.'}</p>
        <div className={styles.headActions}>
          <button type="button" className={styles.outline} disabled={running} onClick={() => void forget(confirmForget === 'open')}>{pt ? 'Apagar' : 'Delete'}</button>
          <button type="button" className={styles.outline} autoFocus onClick={() => setConfirmForget(null)}>{pt ? 'Cancelar' : 'Cancel'}</button>
        </div>
      </div>}
    </div>
  </section>;
}

/** A sentence the product already says elsewhere, with the translation it already has. */
const known = (text: string): [string, string] => [text, translate('PT', text)];
const MESSAGES: Record<string, [string, string]> = {
  CLOAK_ACCOUNT_LOCKED: ['The private account is locked. Unlock it and try again.', 'A conta privada está bloqueada. Desbloqueie e tente de novo.'],
  CLOAK_BALANCE_UNAVAILABLE: ['The private balance is unavailable right now.', 'O saldo privado está indisponível agora.'],
  CLOAK_STORAGE_UNAVAILABLE: ['This browser does not allow the local storage the private account needs.', 'Este navegador não permite o armazenamento local de que a conta privada precisa.'],
  CLOAK_PUBLIC_BALANCE_INSUFFICIENT: ['The wallet’s public balance is lower than this amount.', 'O saldo público da carteira é menor que este valor.'],
  CLOAK_PUBLIC_BALANCE_UNAVAILABLE: ['The wallet’s public balance could not be read.', 'Não foi possível ler o saldo público da carteira.'],
  CLOAK_NETWORK_FEE_UNAVAILABLE: ['The wallet does not hold enough SOL for the network fees and the minimum Solana requires it to keep.',
    'A carteira não tem SOL suficiente para as taxas da rede e o mínimo que a Solana exige manter.'],
  CLOAK_DEPOSIT_BELOW_MINIMUM: ['Cloak’s minimum deposit is 0.01 SOL or 1 USDC, USDT or BRS.', 'O depósito mínimo do Cloak é 0,01 SOL ou 1 USDC, USDT ou BRS.'],
  CLOAK_PRIVATE_BALANCE_INSUFFICIENT: ['The available private balance is lower than this amount.', 'O saldo privado disponível é menor que este valor.'],
  CLOAK_CONSOLIDATION_REQUIRED: ['Your private balance is made of separate deposits and payments received. One operation can combine at most two of them: enter a smaller amount, or split this into more than one operation.',
    'Seu saldo privado é formado por depósitos e pagamentos recebidos separados. Uma operação combina no máximo dois deles: informe um valor menor ou divida em mais de uma operação.'],
  CLOAK_SLIPPAGE_INVALID: ['Enter a price tolerance from 1 to 1000 (100 = 1%).', 'Informe uma tolerância de preço de 1 a 1000 (100 = 1%).'],
  CLOAK_RECIPIENT_INVALID: ['That recipient is not valid for this operation.', 'Esse destinatário não é válido para esta operação.'],
  CLOAK_RECIPIENT_SELF: ['That is your own private address.', 'Esse é seu próprio endereço privado.'],
  CLOAK_AMOUNT_BELOW_FEE: ['The amount does not cover Cloak’s fee.', 'O valor não cobre a taxa do Cloak.'],
  CLOAK_AMOUNT_INVALID: ['Enter a valid amount.', 'Informe um valor válido.'],
  CLOAK_REVIEW_EXPIRED: ['This review expired. Review again for current fees and balances.', 'Esta revisão expirou. Revise de novo para taxas e saldos atuais.'],
  CLOAK_SCHEDULED_RUN_CLOSED: ['This scheduled payment is no longer waiting for review. Check the schedule for its next date.',
    'Este pagamento agendado não está mais aguardando revisão. Veja a próxima data no agendamento.'],
  CLOAK_REVIEW_CHANGED: ['This Review no longer matches what was prepared.', 'Esta revisão não corresponde mais ao que foi preparado.'],
  CLOAK_WALLET_NOT_LINKED: ['This wallet is not linked to your FloFi account yet. Nothing was signed. Verify the wallet, then review the deposit again.',
    'Esta carteira ainda não está vinculada à sua conta FloFi. Nada foi assinado. Verifique a carteira e depois revise o depósito de novo.'],
  CLOAK_WALLET_CHANGED: ['The wallet changed after this Review.', 'A carteira mudou depois desta revisão.'],
  CLOAK_MINIMUM: ['The fresh quote does not meet the scheduled minimum.', 'A cotação atual não atinge o mínimo agendado.'],
  CLOAK_OPERATION_DUPLICATE: ['This exact operation was already started on this device.', 'Esta mesma operação já foi iniciada neste dispositivo.'],
  CLOAK_INPUT_RESERVED: ['Another operation is still using part of this balance. Wait for it to finish.', 'Outra operação ainda está usando parte deste saldo. Aguarde a conclusão.'],
  CLOAK_SWAP_QUOTE_UNAVAILABLE: ['No swap quote is available right now. Nothing was swapped.', 'Nenhuma cotação de troca disponível agora. Nada foi trocado.'],
  CLOAK_SWAP_QUOTE_INVALID: ['The swap quote was not usable. Nothing was swapped.', 'A cotação da troca não pôde ser usada. Nada foi trocado.'],
  CLOAK_SIMILAR_OPERATION_OPEN: ['The same payment is still being confirmed, on this or another device. Wait for its outcome before repeating it.',
    'O mesmo pagamento ainda está em confirmação, neste ou em outro dispositivo. Aguarde o resultado antes de repetir.'],
  CLOAK_WALLET_DEPOSIT_UNSUPPORTED: ['Deposit validation failed before transaction approval.', 'A validação do depósito falhou antes da autorização da transação.'],
  CLOAK_LOOKUP_TABLE_REQUIRED: ['The required lookup table is unavailable. Review again later.',
    'Tabela de endereços indisponível. Revise mais tarde.'],
  CLOAK_WALLET_CHANGED_TRANSACTION: ['Your wallet changed the transaction before signing it, so it was not sent. Turn off the wallet’s transaction add-ons for this deposit, or use another wallet.',
    'A carteira alterou a transação antes de assinar, e ela não foi enviada. Desative os complementos de transação da carteira para este depósito ou use outra carteira.'],
  CLOAK_TABLE_SIGNED_DEPOSIT_NOT_SENT: ['The deposit was not sent. Your wallet signed a setup transaction for it first, which may have cost a network fee and a small rent.',
    'O depósito não foi enviado. Antes dele a carteira assinou uma transação de preparação, que pode ter custado uma taxa de rede e um pequeno aluguel.'],
  CLOAK_DEPOSIT_RESIGNED: ['Your wallet signed this deposit more than once. FloFi is confirming which one landed; do not repeat it meanwhile.',
    'A carteira assinou este depósito mais de uma vez. O FloFi está confirmando qual foi efetivado; não repita enquanto isso.'],
  CLOAK_OPERATION_REFUSED: ['Operation could not be prepared.', 'Não foi possível preparar a operação.'],
  CLOAK_REGISTRATION_FAILED: ['Cloak registration failed.', 'Falha ao registrar a conta no Cloak.'],
  CLOAK_PROOF_FAILED: ['Could not generate the private proof.', 'Não foi possível gerar a prova privada.'],
  CLOAK_PREPARATION_FAILED: ['Could not build the transaction.', 'Não foi possível montar a transação.'],
  CLOAK_QUOTE_FAILED: ['Could not verify the Cloak risk quote.', 'Não foi possível verificar a avaliação de risco do Cloak.'],
  CLOAK_SIGNED_NOT_SENT: ['Wallet response received. FloFi did not submit the deposit.', 'A carteira respondeu. O FloFi não enviou o depósito.'],
  CLOAK_SIMULATION_FAILED: ['Solana simulation failed before signing.', 'A simulação na Solana falhou antes da assinatura.'],
  CLOAK_OUTCOME_UNKNOWN: ['FloFi could not confirm the outcome. It checks again on each refresh; do not repeat this operation meanwhile.',
    'O FloFi não conseguiu confirmar o resultado. Ele verifica de novo a cada atualização; não repita esta operação enquanto isso.'],
  CLOAK_RELAY_UNVERIFIED: ['The relay response could not be verified. Check your transaction history before taking any further action. Do not repeat this operation.',
    'Não foi possível verificar a resposta do relay. Confira o histórico de transações antes de prosseguir. Não repita esta operação.'],
  CLOAK_DEPOSIT_EXPIRING: ['Solana has no record of this deposit and its time to be confirmed has passed. Refresh to check for further evidence. Do not repeat this deposit.',
    'A Solana não tem registro deste depósito e o prazo para confirmá-lo passou. Atualize para buscar novas evidências. Não repita o depósito.'],
  CLOAK_DEPOSIT_EXPIRED: ['This deposit was never confirmed and can no longer be. You can deposit again.',
    'Este depósito nunca foi confirmado e não pode mais ser. Você pode depositar de novo.'],
  CLOAK_NOT_SIGNED: ['Your wallet did not sign this operation.', 'A carteira não assinou esta operação.'],
  CLOAK_WALLET_SIGNATURE_INVALID: ['Your wallet returned a signature FloFi could not verify for this account. Nothing was sent. Check which account is active in the wallet.',
    'A carteira devolveu uma assinatura que o FloFi não conseguiu verificar para esta conta. Nada foi enviado. Confira qual conta está ativa na carteira.'],
  // A signed deposit whose send may not have reached Solana lands here too: never claim it was sent.
  CLOAK_FINALITY_PENDING: ['Solana has not confirmed it yet. Refresh checks again; do not repeat it.', 'A Solana ainda não confirmou. Atualizar verifica de novo; não repita.'],
  CLOAK_TRANSACTION_FAILED: ['Solana rejected the transaction. Fees may apply.', 'A Solana rejeitou a transação. Pode haver taxas.'],
  CLOAK_SWAP_REFUNDED: ['The swap timed out and the amount returned to your private balance, net of Cloak’s fee.', 'A troca expirou e o valor voltou ao saldo privado, menos a taxa do Cloak.'],
  CLOAK_BATCH_LINE_INVALID: ['Each recipient needs an address and an amount.', 'Cada destinatário precisa de um endereço e um valor.'],
  CLOAK_BATCH_DUPLICATE_RECIPIENT: ['A payee appears twice in this batch.', 'Um destinatário aparece duas vezes neste lote.'],
  CLOAK_BATCH_SIZE_INVALID: ['A batch has between 1 and 50 payees.', 'Um lote tem de 1 a 50 destinatários.'],
  // BUILD-PRIVACY-009 P01: each stage of unlock and recovery says what stopped, without technical detail beyond the code line.
  CLOAK_SIGNATURE_REJECTED: ["Signature declined. Try again whenever you're ready.", 'Assinatura recusada. Tente novamente quando quiser.'],
  // P10: Cloak's service did not answer before the wallet was asked (nothing was signed or sent).
  CLOAK_RELAY_UNREACHABLE: ['FloFi could not reach Cloak or the Solana network before asking your wallet. Nothing was signed or sent. Close and simulate again to retry.', 'A FloFi não conseguiu falar com o Cloak ou com a rede Solana antes de pedir a assinatura. Nada foi assinado nem enviado. Feche e simule de novo para tentar.'],
  CLOAK_SIGNATURE_FAILED: ['The wallet did not return a signature. Try again.', 'A carteira não devolveu uma assinatura. Tente de novo.'],
  CLOAK_WALLET_RESPONSE_INVALID: ['The wallet returned a signature for a different message. This wallet cannot unlock a Cloak account.',
    'A carteira devolveu uma assinatura de outra mensagem. Esta carteira não consegue desbloquear uma conta Cloak.'],
  CLOAK_SIGNATURE_INVALID: ['The wallet’s signature does not match the account message. This wallet cannot unlock a Cloak account.',
    'A assinatura da carteira não corresponde à mensagem da conta. Esta carteira não consegue desbloquear uma conta Cloak.'],
  CLOAK_SIGNATURE_NONDETERMINISTIC: ['The wallet signed the same message differently twice. Cloak needs a wallet whose signatures repeat; use another wallet.',
    'A carteira assinou a mesma mensagem de formas diferentes. O Cloak precisa de uma carteira com assinaturas repetíveis; use outra carteira.'],
  CLOAK_ACCOUNT_CONTINUITY: ['This wallet now opens a different private account than before on this device. Nothing was changed.',
    'Esta carteira agora abre uma conta privada diferente da anterior neste dispositivo. Nada foi alterado.'],
  CLOAK_JOURNAL_UNAVAILABLE: ['The private history could not be opened. Try again.', 'Não foi possível abrir o histórico privado. Tente de novo.'],
  CLOAK_SESSION_CHANGED: ['Your FloFi session changed. Sign in again and unlock.', 'Sua sessão FloFi mudou. Entre de novo e desbloqueie.'],
  CLOAK_RPC_UNAVAILABLE: ['Solana could not be read right now. Your account is unlocked: Refresh to try again.',
    'Não foi possível ler a Solana agora. Sua conta está desbloqueada: atualize para tentar de novo.'],
  CLOAK_READS_BLOCKED: ['Here FloFi can only read Solana with your sign-in attached. Your private balance stays hidden until you allow that.',
    'Aqui o FloFi só consegue ler a Solana com o seu login. O saldo privado fica oculto até você permitir.'],
  CLOAK_TREE_UNAVAILABLE: ['Cloak’s on-chain state could not be read completely. Refresh to try again.', 'O estado do Cloak na rede não pôde ser lido por completo. Atualize para tentar de novo.'],
  CLOAK_RPC_METHOD_REFUSED: ['Cloak requested something FloFi does not allow. Nothing was sent.', 'O Cloak pediu algo que o FloFi não permite. Nada foi enviado.'],
  CLOAK_NETWORK_MISMATCH: ['The network answered as something other than Solana Mainnet. Nothing is shown.', 'A rede respondeu como algo diferente da Solana Mainnet. Nada é exibido.'],
  CLOAK_POOL_MISMATCH: ['Cloak on Solana does not match the version FloFi reviewed. Nothing is shown.', 'O Cloak na Solana não corresponde à versão revisada pelo FloFi. Nada é exibido.'],
  CLOAK_SDK_MISMATCH: ['This Cloak version does not match FloFi’s reviewed one.', 'Esta versão do Cloak não corresponde à revisada pelo FloFi.'],
  CLOAK_INDEX_UNAVAILABLE: ['Cloak is not answering right now. Refresh to try again.', 'O Cloak não está respondendo agora. Atualize para tentar de novo.'],
  CLOAK_INDEX_UNREACHABLE: ['This browser could not reach Cloak (offline, or blocked by an extension or network). If you came from Settings, reload this page and unlock again.',
    'Este navegador não alcançou o Cloak (sem conexão, ou bloqueado por uma extensão ou rede). Se veio de Configurações, recarregue a página e desbloqueie novamente.'],
  CLOAK_INDEX_INVALID: ['Cloak sent data that failed FloFi’s checks. Nothing is shown.', 'O Cloak enviou dados que falharam na verificação do FloFi. Nada é exibido.'],
  CLOAK_INDEX_BEHIND: ['Cloak has not caught up with your latest activity yet. Try again in a minute.', 'O Cloak ainda não registrou sua atividade mais recente. Tente de novo em um minuto.'],
  CLOAK_SCAN_TIMEOUT: ['Reading the private balance took too long. Refresh to continue; the next read resumes where this device left off.',
    'A leitura do saldo privado demorou demais. Atualize para continuar; a próxima leitura retoma de onde este dispositivo parou.'],
  CLOAK_SCAN_INTERRUPTED: ['Reading the private balance was interrupted. Refresh to try again.', 'A leitura do saldo privado foi interrompida. Atualize para tentar de novo.'],
  CLOAK_TREE_UNVERIFIED: ['Cloak’s data does not match Solana yet. Nothing is shown until it does.', 'Os dados do Cloak ainda não conferem com a Solana. Nada é exibido até conferirem.'],
  CLOAK_BALANCE_UNVERIFIED: ['Part of your private balance failed verification. Nothing is shown.', 'Parte do seu saldo privado falhou na verificação. Nada é exibido.'],
  EXECUTION_PAUSED: ['New private operations are paused. Check History before trying again.', 'Novas operações privadas estão pausadas. Consulte o histórico antes de tentar novamente.'],
  EXECUTION_PAUSE_CONFIGURATION_INVALID: ['New private operations are unavailable. Check History before trying again.', 'Novas operações privadas estão indisponíveis. Consulte o histórico antes de tentar novamente.'],
  CLOAK_UNAVAILABLE: ['Private operations are unavailable in this session. Sign in again.', 'Operações privadas indisponíveis nesta sessão. Entre de novo.'],
  CLOAK_FEE_UNAVAILABLE: ['Cloak’s current fee could not be read. Nothing was prepared.', 'Não foi possível ler a taxa atual do Cloak. Nada foi preparado.'],
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): what FloFi Wallet itself refused before it asked for a signature.
  FLOFI_WALLET_NOT_READY: known('Your FloFi wallet is still loading in this page. Try again in a moment.'),
  FLOFI_WALLET_SIGN_IN_REQUIRED: known(FLOFI_WALLET_MESSAGES.FLOFI_WALLET_SIGN_IN_REQUIRED),
  FLOFI_WALLET_ACCOUNT_REQUIRED: known(FLOFI_WALLET_MESSAGES.FLOFI_WALLET_ACCOUNT_REQUIRED),
  FLOFI_WALLET_ACCOUNT_MISMATCH: known(FLOFI_WALLET_MESSAGES.FLOFI_WALLET_ACCOUNT_MISMATCH),
  FLOFI_WALLET_RATE_LIMITED: known('Too many reviews in a short time. Wait a few minutes and review again.'),
};
/** The stage a code belongs to, for the diagnostic line. Codes only: never values. */
export function failureStage(code: string | null): [string, string] | null {
  if (!code) return null;
  if (/^(?:CLOAK_(SIGNATURE|WALLET_RESPONSE)|FLOFI_WALLET_)/.test(code)) return ['Wallet signature', 'Assinatura da carteira'];
  if (/^CLOAK_(STORAGE|JOURNAL|ACCOUNT_CONTINUITY)/.test(code)) return ['This device', 'Este dispositivo'];
  if (/^CLOAK_(RPC|READS|TREE_UNAVAILABLE|NETWORK|POOL|SDK)/.test(code)) return ['Solana network read', 'Leitura da rede Solana'];
  if (/^CLOAK_(INDEX|SCAN)/.test(code)) return ['Cloak service', 'Serviço do Cloak'];
  if (/^CLOAK_(TREE_UNVERIFIED|BALANCE_UNVERIFIED)/.test(code)) return ['Verification', 'Verificação'];
  return null;
}
/** What stopped the last unlock or balance read, with the stage and code for support. Shared by Portfolio and Chat. */
export function CloakFailure({ code, language }: { code: string | null; language: Language }) {
  const pt = language === 'PT', stage = failureStage(code);
  if (!code) return null;
  return <div role="alert">
    <p>{failure(code, pt)}</p>
    {code === 'CLOAK_READS_BLOCKED' && <LinkedRetry pt={pt}/>}
    {stage && code !== 'CLOAK_SIGNATURE_REJECTED' && <details><summary>{pt ? 'Detalhes' : 'Details'}</summary><p className={styles.monoLine}>{pt ? 'Etapa' : 'Stage'} · {stage[pt ? 1 : 0]} · {code}</p></details>}
  </div>;
}
function LinkedRetry({ pt }: { pt: boolean }) {
  const view = useCloak();
  if (!view.address || view.status !== 'ready') return null;
  // The choice is the person's, for this unlocked account only, and nothing is remembered: without it no read carries the session cookie.
  // Reads stay linkable by network address, timing and the public addresses read either way (privacy/rpc.ts), and the text says so.
  return <>
    <p className={styles.note}>{pt
      ? 'Para continuar, o FloFi pode ler a Solana usando a sua sessão até a conta privada ser bloqueada. Com isso o servidor do FloFi vê essas leituras junto com a sua conta e consegue saber quais depósitos, envios privados e saques do Cloak são seus. Sem a sua sessão, ele ainda vê o seu endereço de rede, o horário e os endereços públicos lidos. O FloFi nunca recebe o valor nem o destinatário de um envio privado de forma legível.'
      : 'To continue, FloFi can read Solana with your signed-in session until the private account locks. FloFi’s server then sees these reads together with your account, so it can tell which Cloak deposits, private sends and withdrawals are yours. Without your session it still sees your network address, the timing and the public addresses read. FloFi never receives the amount or recipient of a private send in readable form.'}</p>
    <button className={styles.outline} type="button" onClick={() => void linkCloakReads()}>{pt ? 'Permitir até eu bloquear' : 'Allow until I lock'}</button>
  </>;
}
/** What Cloak hides and what FloFi and the chain still see, in one place the person can open at any time. */
function Boundaries({ pt, overview = false }: { pt: boolean; overview?: boolean }) {
  return <details className={styles.privateFields}>
    <summary className={styles.link}>{pt ? 'O que fica privado' : 'What stays private'}</summary>
    <ul className={styles.note}>
      {/* P03: the Portfolio's essentials, kept here instead of as paragraphs around the address (plain words, no link: a new page locks the
          account, and private mode starts only from the Chat's own Private mode control). */}
      <li>{pt ? 'O endereço privado recebe apenas envios feitos pelo Cloak, não transferências comuns da Solana.' : 'The private address receives only sends made through Cloak, not ordinary Solana transfers.'}</li>
      {overview && <>
        <li>{pt ? 'O saldo privado não entra no total público da carteira.' : 'The public wallet total excludes private balances.'}</li>
        <li data-private-operations-elsewhere="">{pt ? 'Para depositar, enviar, sacar ou trocar, abra o Chat e escolha o Modo privado. Pagamentos privados agendados ficam em Automações.'
          : 'To deposit, send, withdraw or swap, open Chat and choose Private mode. Scheduled private payments are in Automations.'}</li>
      </>}
      <li>{pt ? 'Envios privados: o valor e o destinatário não aparecem na rede. O FloFi nunca os recebe de forma legível: o histórico sincronizado e os agendamentos são criptografados com chaves que só a sua carteira desbloqueia.'
        : 'Private sends: the amount and the recipient are not shown on chain. FloFi never receives them in readable form: synced history and schedules are encrypted with keys only your wallet can unlock.'}</li>
      <li>{pt ? 'Depósitos, saques e trocas são públicos na Solana: carteira, ativo e valor ficam visíveis.' : 'Deposits, withdrawals and swaps are public on Solana: the wallet, asset and amount are visible.'}</li>
      <li>{pt ? 'O FloFi encaminha as leituras da Solana. O servidor vê o seu endereço de rede, o horário e os endereços públicos lidos, e por eles pode associar a atividade à sua conta. O FloFi não guarda nem registra o que foi lido.'
        : 'FloFi relays your Solana reads. Its server sees your network address, the timing and the public addresses read, and could link activity to your account through them. FloFi does not store or log what was read.'}</li>
      <li>{pt ? 'O serviço do próprio Cloak envia seus envios privados, saques e trocas. O FloFi não controla o que o Cloak pode ver ou guardar.' : 'Cloak’s own service submits your private sends, withdrawals and swaps. FloFi does not control what Cloak can see or keep.'}</li>
      <li>{pt ? 'As chaves da sua conta privada ficam neste navegador. O FloFi não consegue ler seu histórico privado.' : 'Your private account’s keys stay in this browser. FloFi cannot read your private history.'}</li>
    </ul>
  </details>;
}
export function failure(code: string | null, pt: boolean) {
  // FloFi Wallet signs Cloak's messages only where private mode is served for this session: its refusal of one means what CLOAK_UNAVAILABLE says.
  const text = code ? MESSAGES[code === 'FLOFI_WALLET_MESSAGE_UNSUPPORTED' ? 'CLOAK_UNAVAILABLE' : code] : undefined;
  return text ? text[pt ? 1 : 0] : pt ? 'Operação privada indisponível.' : 'Private operation unavailable.';
}

export const KIND_LABEL: Record<OperationIntent['kind'], [string, string]> = {
  deposit: ['Deposit into private balance', 'Depositar no saldo privado'], transfer: ['Send privately', 'Enviar de forma privada'],
  withdraw: ['Withdraw to a public address', 'Sacar para um endereço público'], swap: ['Swap private SOL', 'Trocar SOL privado'],
};
export type ComposerSeed = Partial<{ kind: OperationIntent['kind']; asset: PrivacyAsset; amount: string; recipient: string; output: SwapOutput; slippage: string; minimum: string; scheduled: boolean; frequency: NonNullable<CloakSeed['frequency']>; ownWallet: boolean;
  /** What the person said in dollars (`CloakSeed.usd`): the card asks for the quantity and prepares nothing from it. */ usd: string }>;

/** Composer for one operation. Chat passes a parsed intent as `initial`; nothing is prepared until the person asks for Review. */
export function fundedFirst(amounts?: Balance['amounts']) {
  return [...ASSETS].sort((a,b) => Number(!!amounts?.[b]) - Number(!!amounts?.[a]));
}

// Only display balances from the corresponding source. Opening or searching this selector makes no network request.
function AssetChoice({ language, value, source, unchosen = false, onChange }: {
  language: Language; value: PrivacyAsset; /** Nobody chose one yet: none is shown as if they had. */ unchosen?: boolean; source: 'public' | 'private' | 'output'; onChange: (asset: PrivacyAsset) => void;
}) {
  const id = useId(), dialog = useRef<HTMLDialogElement>(null), [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const [node, setNode] = useState<HTMLElement | null>(null);
  function close() {
    if (!node) { dialog.current?.close(); return; }
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open || !node) return;
    const dismiss = (event: Event) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss, true);
      document.removeEventListener('focusin', dismiss);
    };
  }, [node, open]);
  const { address, scan } = useCloak(), kept = useKeptPortfolio();
  const pt = language === 'PT', title = source === 'output' ? pt ? 'Você recebe' : 'You receive' : pt ? 'Ativo' : 'Asset';
  const amounts = source === 'private' ? scan?.amounts : undefined;
  const tokens: readonly PrivacyAsset[] = source === 'output' ? SWAP_OUTPUTS : fundedFirst(amounts);
  const rows = new Map<string, string>();
  if (amounts) for (const asset of tokens) rows.set(asset, show(amounts[asset], asset, language));
  if (source === 'public' && address && kept.solana === address && !kept.failed && Date.now() - kept.at <= 60_000) {
    const publicHoldings = holdingsOn(kept.portfolio, SOLANA_MAINNET_CHAIN);
    if (publicHoldings.state === 'ready') for (const asset of tokens) {
      const balance = publicHoldings.held.get(asset === 'SOL' ? 'native' : SOLANA_MAINNET_TOKENS[asset].mint);
      if (balance && balance.decimals === decimalsOf(asset)) rows.set(asset, show(balance.units, asset, language));
    }
  }
  // The Canvas portal keeps the picker's React context (including the public viewport revealer)
  // and inherits the private palette. Chat has no graph to pan and retains its local dialog.
  const content = open && <AssetPicker id={id + '-picker'} kind="token" symbol={value} network="Solana" networks={['Solana']} unavailable={[]}
    tokens={tokens} closing={false} localRows={rows} chooseShortcut={symbol => {
      const selected = tokens.find(token => token === symbol);
      if (selected) onChange(selected);
    }} collapse={close}/>;
  return <>
    <button ref={trigger} className={styles.outline} type="button" aria-haspopup="dialog" aria-controls={open ? id : undefined} aria-expanded={open} aria-label={title}
      onClick={event => {
        if (open) return close();
        const host = event.currentTarget.closest<HTMLElement>('.react-flow__node-privateStep');
        setNode(host);
        if (!host) dialog.current?.showModal();
        setOpen(true);
      }}>
      {unchosen ? title : <>{source === 'output' && title + ' '}{value}{rows.has(value) && ' · ' + rows.get(value)}</>} ▾
    </button>
    {node ? open && createPortal(<div ref={panel} role="dialog" id={id} aria-label={title} className={picker.privatePicker}>{content}</div>, node)
      : <dialog className={picker.localDialog} id={id} aria-label={title} ref={dialog} onClose={() => setOpen(false)}>{content}</dialog>}
  </>;
}

/**
 * BUILD-FLOFI-SOLANA-PRIVACY-001 (P03): a private Canvas card's Review, drawn as the Canvas footer's one action, as on public V2. The footer
 * button submits the card's own form (`form` attribute), so the card's own validation, availability and per-operation Review stay the only path.
 */
export type ReviewControl = { readonly form: string; readonly batch: boolean; readonly disabled: boolean; readonly busy: boolean };
export type ReviewIn = (control: ReviewControl | null) => void;
/** A Canvas card that is not the current step: its own Review is hidden and it reports nothing. */
export const HIDDEN_REVIEW: ReviewIn = () => {};
function useReviewIn(reviewIn: ReviewIn | undefined, control: ReviewControl | null) {
  const latest = useRef(reviewIn);
  latest.current = reviewIn;
  // Whether this card is the one reporting: becoming the current step (cursor advance, reopen) reports at once, even unchanged.
  const present = !!reviewIn && reviewIn !== HIDDEN_REVIEW, { form = '', batch = false, disabled = true, busy = false } = control ?? {}, shown = !!control;
  useEffect(() => {
    const report = latest.current;
    if (!report) return;
    report(shown ? { form, batch, disabled, busy } : null);
    return () => report(null);
  }, [present, shown, form, batch, disabled, busy]);
}

const percentages = [25, 50, 75, 100] as const;
type Share = typeof percentages[number];
type AmountSource = { scan: ReturnType<typeof useCloak>['scan']; wallet: string; kind: OperationIntent['kind']; asset: PrivacyAsset };
type Available = AmountSource & ({ code: string } | { range: AmountRange; portion: (share: Share) => bigint | null });

/**
 * BUILD-FLOFI-PRODUCT-POLISH-006 (P06): a mounted card reads its balances again when the person comes back to the page (another tab, the wallet
 * extension, an app switch on a phone): funds added to the public wallet elsewhere then show without recreating the card. At most once per
 * `RETURN_MIN_MS`, and only on return, never on a timer: no polling and no read while the page stays out of view.
 */
const RETURN_MIN_MS = 5_000;
function useReturnTick() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let last = Date.now();
    const back = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < RETURN_MIN_MS) return;
      last = Date.now(); setTick(value => value + 1);
    };
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, []);
  return tick;
}

// Keep the selection, never an old derived quantity, across a refreshed scan or an encrypted reopen.
function useAvailable({ scan, wallet, kind, asset }: AmountSource) {
  const [result, setResult] = useState<Available | null>(null);
  // P06: a public source balance (a deposit) is read again on return to the page; a private balance follows the account's own refresh (scan).
  const tick = useReturnTick(), returned = kind === 'deposit' ? tick : 0;
  useEffect(() => {
    const account = cloakAccountFor(wallet);
    if (!account || !scan) return;
    const controller = new AbortController();
    const source = { scan, wallet, kind, asset };
    void import('../privacy/operations').then(async ({ operationRange, percentageUnits }) => {
      if (controller.signal.aborted) return;
      const range = await operationRange(account, scan, kind, asset, controller.signal);
      account.check();
      if (!controller.signal.aborted) setResult({ ...source, range, portion: share => percentageUnits(range, share) });
    }).catch(cause => {
      if (!controller.signal.aborted) setResult({ ...source, code: cause instanceof Error ? cause.message : 'CLOAK_UNAVAILABLE' });
    });
    return () => controller.abort();
  }, [wallet, scan, kind, asset, returned]);
  // The figures shown meanwhile are the last ones read for this card: a re-read never blanks them into "Checking balance…".
  const current = result && result.wallet === wallet && result.scan === scan && result.kind === kind && result.asset === asset ? result : null;
  return { current, invalidate: (code: string) => setResult(previous => previous === current ? { scan, wallet, kind, asset, code } : previous) };
}

/**
 * BUILD-FLOFI-PRODUCT-POLISH-006 (P08): where an entered amount stands against the verified range of its card, one state at a time.
 * - `empty`: nothing entered yet; `invalid`: not an amount; `below-minimum`: under Cloak's minimum (deposits: 0.01 SOL, 1 USDC, USDT or BRS);
 * - `insufficient`: more than is available (a deposit's maximum is the public balance, less the network fees and rent its SOL must keep);
 * - `ready`: within the range, so the Review may be asked for. Without a range (still reading, or unreadable) there is no state.
 * An amount over the maximum is "insufficient" even when the maximum is itself under the minimum: the person is told what they have.
 */
export type AmountValidity = 'empty' | 'invalid' | 'below-minimum' | 'insufficient' | 'ready';
export function amountValidity(kind: OperationIntent['kind'], entered: bigint | null | undefined, range: AmountRange | null): AmountValidity | null {
  if (!range) return null;
  if (entered === null) return 'empty';
  if (entered === undefined || entered <= 0n) return 'invalid';
  if (entered > range.maximum) return 'insufficient';
  if (entered < range.minimum) return kind === 'deposit' ? 'below-minimum' : 'invalid';
  return 'ready';
}
function insufficientText(kind: OperationIntent['kind'], maximum: bigint, asset: PrivacyAsset, language: Language) {
  const pt = language === 'PT', amount = `${show(maximum, asset, language)} ${asset}`;
  if (kind === 'deposit') return asset === 'SOL'
    ? pt ? `Saldo insuficiente. Disponível: ${amount} (após taxas de rede e aluguel).` : `Insufficient balance. Available: ${amount} (after network fees and rent).`
    : pt ? `Saldo insuficiente. Disponível: ${amount}.` : `Insufficient balance. Available: ${amount}.`;
  return pt ? `Saldo privado insuficiente. Disponível: ${amount}.` : `Insufficient private balance. Available: ${amount}.`;
}
function minimumText(kind: OperationIntent['kind'], minimum: bigint, asset: PrivacyAsset, language: Language) {
  const amount = `${show(minimum, asset, language)} ${asset}`;
  if (kind !== 'deposit') return language === 'PT' ? `Valor mínimo: ${amount}.` : `Minimum amount: ${amount}.`;
  return language === 'PT' ? `Depósito mínimo: ${amount}.` : `Minimum deposit: ${amount}.`;
}

export function OperationComposer({ language, wallet, fixedKind, initial, beforeSign, onChangeSeed, blocked, onPhase, onSettled, reviewIn, reviewHost }:
  { language: Language; wallet: string; fixedKind?: boolean; initial?: ComposerSeed; onChangeSeed?: (seed: CloakSeed) => void; blocked?: boolean; onPhase?: OnPhase; beforeSign?: BeforeSign; onSettled?: (record: OperationRecord) => void;
    reviewIn?: ReviewIn | undefined;
    /** P09: where a Canvas card's Review is drawn (the private Canvas's dock); absent, the Review stays under the card's fields (Chat, Portfolio). */
    reviewHost?: HTMLElement | null | undefined }) {
  const pt = language === 'PT', id = useId(), formId = id + '-form';
  const [kind, setKind] = useState<OperationIntent['kind']>(initial?.kind ?? 'deposit');
  const [asset, setAsset] = useState<PrivacyAsset>(initial?.asset ?? 'USDC');
  const [amount, setAmount] = useState(initial?.amount ?? ''), [recipient, setRecipient] = useState(initial?.recipient
    // P07: "to my public wallet" proposes the connected wallet; Review shows it and the person can change it before authorizing.
    || (initial?.kind === 'withdraw' && (initial.recipient === undefined || initial.ownWallet) ? wallet : ''));
  const [output, setOutput] = useState<SwapOutput>(initial?.output ?? 'USDC'), [slippage, setSlippage] = useState(initial?.slippage ?? '100');
  const { address, scan, status } = useCloak();
  const running = usePrivateOperationRunning();
  const [plan, setPlan] = useState<OperationPlan | null>(null), [error, setError] = useState<string | null>(null), [preparing, setPreparing] = useState(false);
  // KAN-108: dollars are a value. Until the person says how much of the asset, the amount stays empty, and so Review stays closed. They are kept until a quantity is typed: beside a dollar coin
  // the amount is the same figure, and with another asset it is not. The coin this card shows before one is chosen was not named by anyone.
  const [dollars, setDollars] = useState(initial?.usd), [named, setNamed] = useState(initial?.asset !== undefined), unnamed = !named && initial?.usd !== undefined && kind !== 'swap';
  const usd = amount.trim() && !unnamed ? undefined : dollars ?? (unnamed ? initial?.usd : undefined);
  const fields = { kind, ...unnamed ? {} : { asset }, amount, recipient, output, slippage, ...dollars ? { usd: dollars } : {} };
  const effectiveAsset: PrivacyAsset = kind === 'swap' ? 'SOL' : asset;
  const { current: available, invalidate } = useAvailable({ wallet, scan: status === 'ready' && wallet === address ? scan : null, kind, asset: effectiveAsset });
  const ready = available && 'range' in available ? available : null;
  const share = kind === 'withdraw' && /^(max|all|tudo)$/i.test(amount.trim()) ? 100
    : kind === 'withdraw' && amount === 'half' ? 50 : percentages.find(value => amount === value + '%');
  const selected = share && ready ? ready.portion(share) : null;
  const [authorizing, setAuthorizing] = useState(false);
  const displayed = plan && authorizing ? formatTokenAmount(String(plan.amount), decimalsOf(effectiveAsset)) : !share ? amount : selected ? formatTokenAmount(String(selected), decimalsOf(effectiveAsset)) : '';
  const [reviewedScan, setReviewedScan] = useState<typeof scan>(null);
  // Once Authorize was pressed the Review owns the operation: preparing another one would unmount its live stage or its outcome.
  // Access owns wallet verification. A direct or stale card still fails closed.
  const depositWallet = useDepositWallet(kind === 'deposit' && !initial?.scheduled && (status === 'ready' || status === 'refreshing') && address === wallet, wallet);
  const walletBlocked = kind === 'deposit' && depositWallet.status !== 'LINKED';
  function changeAmount(next: string) {
    setAmount(next); setPlan(null); setError(null); setDollars(undefined);
    onChangeSeed?.({ kind, ...unnamed ? {} : { asset }, amount: next, recipient, output, slippage });
  }
  function changeAsset(next: PrivacyAsset) {
    const seed = withAsset({ ...fields }, next);
    setAsset(next); setNamed(true); setPlan(null); setError(null); setAmount(seed.amount ?? '');
    onChangeSeed?.(seed);
  }
  async function prepare() {
    if (blocked || running || authorizing || status !== 'ready' || !scan || !ready || !displayed.trim() || initial?.scheduled || walletBlocked || unnamed) return;
    setError(null); setPlan(null);
    // Basis points: "1" would be 0.01%, and "0.5" or "1%" is not a number of them. Asked for plainly instead of failing as an amount.
    if (kind === 'swap' && !/^(?:[1-9]\d{0,2}|1000)$/.test(slippage.trim())) { setError('CLOAK_SLIPPAGE_INVALID'); return; }
    setPreparing(true);
    try {
      const units = selected ?? BigInt(parseTokenAmount(displayed.trim().replace(',', '.'), decimalsOf(effectiveAsset)));
      const intent: OperationIntent = kind === 'deposit' ? { kind, asset, amount: units }
        : kind === 'transfer' ? { kind, asset, amount: units, recipient }
        : kind === 'withdraw' ? { kind, asset, amount: share === 100 ? 'max' : units, recipient }
        : { kind, amount: units, output, slippageBps: Number(slippage) };
      const { prepared, reviewedScan } = await prepareCloak(intent, { wallet, scan, ...share ? { maximum: ready.range.maximum } : {} });
      if (initial?.minimum && (!prepared.quote || prepared.outputAsset !== initial.output ||
        BigInt(prepared.quote.minOutAmount) < BigInt(parseTokenAmount(initial.minimum, decimalsOf(initial.output!))))) throw new Error('CLOAK_MINIMUM');
      setReviewedScan(reviewedScan); setPlan(prepared);
    } catch (cause) {
      const code = cause instanceof Error && /^(?:CLOAK|EXECUTION)_[A-Z_]+$/.test(cause.message) ? cause.message : 'CLOAK_AMOUNT_INVALID';
      if (['CLOAK_INPUT_RESERVED', 'CLOAK_REVIEW_CHANGED', 'CLOAK_FEE_UNAVAILABLE', 'CLOAK_PUBLIC_BALANCE_UNAVAILABLE'].includes(code) ||
          share && code === 'CLOAK_NETWORK_FEE_UNAVAILABLE')
        invalidate(code);
      else setError(code);
    }
    finally { setPreparing(false); }
  }
  // P08: the one state the entered amount is in, from verified figures only (the range read for this card), so the message and the action agree.
  const entered = (() => {
    if (selected !== null) return selected;
    const text = displayed.trim().replace(',', '.');
    if (!text) return null;
    try { return BigInt(parseTokenAmount(text, decimalsOf(effectiveAsset))); } catch { return undefined; }
  })();
  const validity = amountValidity(kind, entered, ready?.range ?? null);
  // A Review whose amount no longer fits what the wallet or the account now holds (read again on return) is withdrawn, never authorized.
  useEffect(() => {
    if (plan && !authorizing && ready && plan.kind === 'deposit' && plan.amount > ready.range.maximum) { setPlan(null); setError('CLOAK_REVIEW_CHANGED'); }
  }, [plan, ready, authorizing]);
  // A Review that is gone (closed, or withdrawn by an edit once its step was released) no longer holds the card: the next Review can start.
  // A live run is still held by `running`, by the journal's claim and by the workflow step, never by this flag alone.
  useEffect(() => { if (!plan) setAuthorizing(false); }, [plan]);
  const reviewDisabled = !!blocked || !!plan || preparing || running || authorizing || status !== 'ready' || !ready || validity !== 'ready' || walletBlocked || unnamed;
  useReviewIn(reviewIn, initial?.scheduled ? null : { form: formId, batch: false, disabled: reviewDisabled, busy: preparing });
  return <div className={styles.panelBody}>
    <form id={formId} className={styles.privateFields} aria-labelledby={id} onSubmit={event => { event.preventDefault(); void prepare(); }}>
      <fieldset disabled={preparing || running || status !== 'ready'}>
      <h3 id={id} className={styles.srOnly}>{pt ? 'Operação privada' : 'Private operation'}</h3>
      <div className={styles.headActions} data-private-amount="">
        {!fixedKind && <label><span className={styles.srOnly}>{pt ? 'Operação' : 'Operation'}</span>
          <select className={styles.select} value={kind} disabled={!!onChangeSeed || !!beforeSign} onChange={event => { const next = event.target.value as OperationIntent['kind'];
            setKind(next); setRecipient(next === 'withdraw' ? wallet : ''); setAmount(''); setError(null); setPlan(null); }}>
            {(Object.keys(KIND_LABEL) as OperationIntent['kind'][]).filter(value => !initial?.scheduled || value !== 'deposit').map(value => <option key={value} value={value}>{KIND_LABEL[value][pt ? 1 : 0]}</option>)}
          </select></label>}
        {kind !== 'swap' ? <AssetChoice language={language} value={asset} unchosen={unnamed} source={kind === 'deposit' ? 'public' : 'private'}
          onChange={changeAsset}/>
          : <AssetChoice language={language} value={output} source="output" onChange={next => {
            if (next === 'USDC' || next === 'USDT') { setOutput(next); setPlan(null); onChangeSeed?.({ ...fields, output: next }); }
          }}/>}
        <label><span className={styles.srOnly}>{pt ? 'Valor' : 'Amount'}</span>
          <input className={styles.select} inputMode="decimal" autoComplete="off" value={displayed} placeholder={kind === 'withdraw' ? pt ? 'Valor ou tudo' : 'Amount or max' : pt ? 'Valor' : 'Amount'}
            aria-describedby={id + '-available'} aria-invalid={validity === 'insufficient' || validity === 'below-minimum' || validity === 'invalid' || undefined}
            onChange={event => changeAmount(event.target.value)}/>{unnamed ? null : ` ${effectiveAsset}`}</label>
      </div>
      {usd && <p className={styles.note} role="status" data-private-usd="">{named || kind === 'swap'
        ? pt ? `Você disse US$ ${usd.replace('.', ',')}. Informe a quantidade em ${effectiveAsset}.` : `You said US$${usd}. Enter the amount in ${effectiveAsset}.`
        : pt ? `Você disse US$ ${usd.replace('.', ',')}. Escolha o ativo e informe a quantidade.` : `You said US$${usd}. Choose the asset and enter its amount.`}</p>}
      {/* P07: Cloak's swap sells private SOL for public USDC or USDT only (SDK 0.2.26: the swap pool is wSOL-locked; no reverse or BRS swap).
          SOL itself reaches the public wallet by a withdrawal, a separate operation the person chooses. */}
      {kind === 'swap' && <p className={styles.note} data-private-swap-scope="">{pt
        ? 'Troca SOL privado por USDC ou USDT públicos. Para mover SOL ao saldo público, use Saque público.'
        : 'Swaps private SOL for public USDC or USDT. To move SOL to your public balance, use Public withdrawal.'}</p>}
      <div className={styles.note} id={id + '-available'} data-private-available="" role="status">
        {ready ? validity === 'insufficient' ? <span data-private-validity="insufficient">{insufficientText(kind, ready.range.maximum, effectiveAsset, language)}</span>
          : validity === 'below-minimum' ? <span data-private-validity="below-minimum">{minimumText(kind, ready.range.minimum, effectiveAsset, language)}</span>
          : <>
          {kind === 'deposit' ? pt ? 'Disponível na carteira' : 'Available in wallet' : kind === 'withdraw' ? pt ? 'Saque líquido disponível' : 'Available after fees' : pt ? 'Saldo privado disponível' : 'Available privately'}
          {' · '}{show(ready.range.maximum, effectiveAsset, language)} {effectiveAsset}
          {validity === 'invalid' && ' · ' + failure('CLOAK_AMOUNT_INVALID', pt)}
        </> : available && 'code' in available ? <>
          {failure(available.code, pt)} {pt ? 'Atualize o saldo para tentar de novo.' : 'Refresh the balance to try again.'}
        </> : pt ? 'Verificando saldo…' : 'Checking balance…'}
      </div>
      <div className={styles.headActions} data-private-percent="">
        {percentages.map(value => <button key={value} type="button" className={styles.outline} aria-pressed={share === value}
          disabled={!ready?.portion(value)} onClick={() => changeAmount(value + '%')}>{value}%</button>)}
      </div>
      {(kind === 'transfer' || kind === 'withdraw') && <label className={styles.headActions}>
        <span>{kind === 'transfer' ? pt ? 'Endereço privado (cloak_…)' : 'Private address (cloak_…)' : pt ? 'Endereço público Solana' : 'Public Solana address'}</span>
        <input className={styles.select} autoComplete="off" spellCheck={false} value={recipient} onChange={event => { setRecipient(event.target.value); setPlan(null); onChangeSeed?.({ ...fields, recipient: event.target.value }); }}/></label>}
      {kind === 'swap' && <label className={styles.headActions}><span>{pt ? 'Tolerância de preço (100 = 1%)' : 'Price tolerance (100 = 1%)'}</span>
        <input className={styles.select} inputMode="numeric" value={slippage} onChange={event => { setSlippage(event.target.value); setPlan(null); onChangeSeed?.({ ...fields, slippage: event.target.value }); }}/></label>}
      {walletBlocked && depositWallet.status !== 'CHECKING' && <p className={styles.note} role="status">{pt
        ? 'Confirme a carteira pelo ícone do modo privado.' : 'Verify your wallet from the private mode icon.'}</p>}
      {!plan && !reviewIn && <p className={styles.note}>{disclosure(kind, pt)}</p>}
      {/* P03: on a Canvas card the Review is the Canvas footer's one action (it submits this form); in Chat and Portfolio it stays here. */}
      {!initial?.scheduled && !reviewIn && <button type="submit" className={styles.primary} disabled={reviewDisabled}>{preparing ? pt ? 'Preparando…' : 'Preparing…' : pt ? 'Revisar' : 'Review'}</button>}
      {error && <p role="alert" className={styles.note}>{failure(error, pt)}</p>}
      </fieldset>
    </form>
    {!beforeSign && <ScheduleButton expanded={!!initial?.scheduled} seed={{ ...initial?.frequency ? { frequency: initial.frequency } : {}, kind, asset: effectiveAsset, amount: displayed, recipient, output, slippage }} language={language}/>}
    {plan && (review => reviewHost ? createPortal(review, reviewHost) : review)(<OperationReview stale={reviewedScan !== scan} key={plan.id} {...beforeSign ? { beforeSign } : {}} plan={plan} language={language} onDone={record => { onSettled?.(record); }}
      onPhase={onPhase} onAuthorizing={setAuthorizing} onReviewAgain={() => void prepare()} onWalletUnlinked={() => {
        setAuthorizing(false); setPlan(null); setError('CLOAK_WALLET_NOT_LINKED');
        void depositWallet.check();
        document.querySelector<HTMLElement>('[data-private-entry]')?.focus();
      }} onCancel={() => {
        setAuthorizing(false); setPlan(null);
        // In the Canvas dock the Review disappears with its focus: the footer action that opened it takes the focus back.
        if (reviewHost) requestAnimationFrame(() => document.querySelector<HTMLElement>(`button[form="${CSS.escape(formId)}"]`)?.focus());
      }}/>)}
  </div>;
}

/**
 * What a surface claims for an operation before the wallet is asked (a scheduled run, a workflow step). It may return how to give that
 * claim back: used only when the journal says the operation provably sent nothing.
 */
export type BeforeSign = (ids: string[]) => Promise<void | (() => Promise<void>)>;

/** Material privacy facts per operation. They stay visible at composition and at Review. */
export function disclosure(kind: OperationIntent['kind'], pt: boolean) {
  switch (kind) {
    case 'deposit': return pt ? 'Depósito público: o endereço da carteira, o ativo e o valor ficam visíveis na rede. Envios privados feitos depois com esse saldo não mostram valor nem destinatário.'
      : 'A public deposit: your wallet address, the asset and the amount are visible on chain. Private sends made later from this balance do not show their amount or recipient.';
    case 'transfer': return pt ? 'Envio privado entre contas Cloak: valor e destinatário não aparecem na rede. O destinatário precisa de um endereço cloak_. Um endereço Solana comum não recebe envios privados.'
      : 'A private send between Cloak accounts: the amount and recipient are not shown on chain. The recipient needs a cloak_ address; an ordinary Solana address cannot receive privately.';
    case 'withdraw': return pt ? 'Saque público: o endereço de destino e o valor recebido ficam visíveis na rede. A taxa do Cloak sai do valor sacado.'
      : 'A public withdrawal: the destination address and amount received are visible on chain. Cloak’s fee comes out of the amount withdrawn.';
    case 'swap': return pt ? 'Seu SOL privado é vendido na Jupiter pelo serviço do Cloak. O USDC ou USDT recebido vai para a sua carteira pública e fica visível. O SOL que sobrar continua privado. Se a troca expirar, o valor volta ao saldo privado, menos a taxa do Cloak.'
      : 'Your private SOL is sold through Jupiter by Cloak’s service. The USDC or USDT you receive goes to your public wallet and is visible. Any SOL left over stays private. If the swap times out, the amount returns to your private balance, minus Cloak’s fee.';
  }
}

/** The running stage's words, and (P01) the stage itself, so a Canvas card can say when the wallet is the one being waited for. */
export type OnPhase = (text: string, stage?: ExecutionStage) => void;

export function OperationReview({ plan, language, onDone, beforeSign, onCancel, onReviewAgain, stale, onAuthorizing, onWalletUnlinked, onPhase }: { onPhase?: OnPhase | undefined; stale?: boolean; beforeSign?: BeforeSign; plan: OperationPlan; language: Language;
  /** P01: the gate refused the deposit's wallet as unlinked (nothing was asked of the wallet): the composer shows the verification step instead. */
  onWalletUnlinked?: () => void;
  /** P05: an expired Review's one action prepares a new Review from the same draft; without it, the Review only closes. */
  onReviewAgain?: () => void; onDone: (record: OperationRecord) => void; onCancel: () => void;
  /** True from Authorize until the Review is closed, or back at Review after a refusal that sent nothing. */
  onAuthorizing?: (authorizing: boolean) => void }) {
  const pt = language === 'PT', title = useId();
  const prepare = pt ? 'Preparando operação' : 'Preparing operation';
  const stages: Record<ExecutionStage,string> = {
    admission: prepare, claimed: prepare, registration: pt ? 'Verificando registro' : 'Checking registration',
    message: pt ? 'Confirme a mensagem na carteira' : 'Confirm the message in your wallet',
    registering: pt ? 'Registrando no Cloak' : 'Registering with Cloak',
    proving: pt ? 'Gerando prova privada' : 'Generating private proof',
    building: pt ? 'Montando transação' : 'Building transaction',
    quote: pt ? 'Verificando risco' : 'Checking risk quote',
    table: pt ? 'Confirme a preparação na carteira' : 'Confirm setup in wallet',
    setup: pt ? 'Preparando tabela de endereços' : 'Preparing lookup table',
    validating: pt ? 'Validando e simulando' : 'Validating and simulating',
    signing: pt ? 'Confirme na carteira' : 'Confirm in wallet',
    signed: pt ? 'Verificando assinatura' : 'Checking signature',
    submitting: pt ? 'Enviando à Solana' : 'Submitting to Solana',
    submitted: pt ? 'Enviado' : 'Submitted',
    confirming: pt ? 'Confirmando na Solana' : 'Confirming on Solana',
    settling: pt ? 'Verificando resultado' : 'Checking outcome',
    syncing: pt ? 'Atualizando saldo' : 'Refreshing balance',
  };
  const timings = useRef<Partial<Record<ExecutionStage,number>>>({});
  const [stage, setStage] = useState<'review' | 'running' | 'done'>('review'), [step, setStep] = useState(''), [record, setRecord] = useState<OperationRecord | null>(null);
  const [now, setNow] = useState(() => Date.now()), [error, setError] = useState<string | null>(null);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  const running = usePrivateOperationRunning(), { status } = useCloak();
  const expired = (stale || now > plan.expiresAt) && stage === 'review';
  // The Review appears below the form: focus goes to it once, so keyboard and screen-reader users land on what they asked for.
  const heading = useRef<HTMLHeadingElement>(null);
  // P01: the prover's pinned artifacts are fetched while this Review is read, not after Authorize (verified again when proving uses them).
  useEffect(() => { heading.current?.focus(); warmCloakCircuits(); }, []);
  // P10: one authorization at a time, decided synchronously at the click (a second click before React re-renders starts nothing).
  const inFlight = useRef(false);
  async function authorize() {
    if (inFlight.current) return;
    inFlight.current = true;
    let release: void | (() => Promise<void>) | undefined;
    let previous: ExecutionStage = 'admission', start = performance.now();
    timings.current = {};
    function measure(next?: ExecutionStage) {
      const now = performance.now();
      timings.current[previous] = (timings.current[previous] ?? 0) + Math.round(now - start);
      if (next) { previous = next; start = now; setStep(stages[next]); onPhase?.(stages[next], next); }
    }
    measure('admission');
    setStage('running'); setError(null); onAuthorizing?.(true);
    try {
      // Every refusal that needs no record comes first, so it cannot use up what `beforeSign` claims.
      if (beforeSign) await admitCloak([plan]);
      release = await beforeSign?.([plan.id]);
      const settled = await executeCloak(plan, measure);
      measure();
      if (settled.state === 'FAILED') await release?.().catch(() => undefined);
      if (settled.state === 'FINALIZED') revalidatePortfolio();
      setRecord(settled); setStage('done'); onDone(settled);
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : 'CLOAK_UNAVAILABLE';
      // Refused before the journal or any wallet prompt: this Review must not offer Authorize again while the wallet is unlinked. Nothing was
      // recorded or sent, so what `beforeSign` claimed (a workflow step, a scheduled run) is given back.
      if (code === 'CLOAK_WALLET_NOT_LINKED' && onWalletUnlinked) { await release?.().catch(() => undefined); onWalletUnlinked(); return; }
      setError(code); setStage('review'); onAuthorizing?.(false);
    }
    finally { inFlight.current = false; onPhase?.(''); }
  }
  return <section className={styles.panelBody} aria-labelledby={title}>
    <h3 id={title} ref={heading} tabIndex={-1} className={styles.panelTitle}>{pt ? 'Revisão' : 'Review'}</h3>
    <div className={styles.tableWrap}><table className={`${styles.table} ${styles.reviewTable}`}><tbody>{reviewRows(plan, language).map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td className={styles.end}>{value}</td></tr>)}</tbody></table></div>
    {/* What will happen is said before it happens; once there is an outcome, the outcome is what is shown. */}
    {!record && <p className={styles.note}>{disclosure(plan.kind, pt)}</p>}
    {!record && <p className={styles.note}>{plan.kind === 'deposit' ? pt ? 'A carteira assina o depósito e uma mensagem que registra sua conta no Cloak.'
      : 'Your wallet signs the deposit and a message that registers your account with Cloak.' : pt
      ? 'A carteira assina uma mensagem para confirmar este pedido ao Cloak. Na primeira vez, o Cloak também pode pedir uma assinatura para registrar a sua conta.'
      : 'Your wallet signs a message to confirm this request to Cloak. The first time, Cloak may also ask for a signature to register your account.'}</p>}
    {/* P09/P10: the action, its progress and its outcome stay together; in the Canvas review dock this group stays in view at its foot. */}
    <div className={styles.reviewActions} data-review-actions="">
    {stage === 'review' && <div className={styles.headActions}>
      {/* An expired Review offers the new Review it needs (the draft and its values are kept); it never authorizes the old one. */}
      {expired ? <button type="button" className={styles.primary} onClick={onReviewAgain ?? onCancel}>{onReviewAgain ? pt ? 'Simular de novo' : 'Simulate again' : pt ? 'Revisar de novo' : 'Review again'}</button>
        : <button type="button" className={styles.primary} disabled={running || status !== 'ready'} aria-busy={running || undefined} onClick={() => void authorize()}>{pt ? 'Autorizar na carteira' : 'Authorize in wallet'}</button>}
      {!expired && <button type="button" className={styles.outline} onClick={onCancel}>{pt ? 'Cancelar' : 'Cancel'}</button>}
      {/* The ticking number is for the eyes only; a screen reader hears the expiry once, when it happens. */}
      <span className={styles.monoLine} aria-hidden="true">{expired ? pt ? 'Revisão expirada' : 'Review expired' : `${pt ? 'Expira em' : 'Expires in'} ${Math.max(0, Math.ceil((plan.expiresAt - now) / 1000))} s`}</span>
      <span role="status" className={styles.srOnly}>{expired ? pt ? 'Revisão expirada. Revise de novo.' : 'Review expired. Review again.' : ''}</span>
    </div>}
    {/* P10: a refusal before the wallet was asked is said beside the action it answers, never below the outcome area. */}
    {error && <p role="alert" className={styles.note}>{failure(error, pt)}</p>}
    <div role="status">
      {stage === 'running' && <p className={styles.note}>{step}</p>}
      {record && <p><span className={styles.pill} data-tone={tone(record.state)}>{stateLabel(record.state, pt)}</span>
        {record.signature && !unconfirmedLink(record) && <> · <a className={styles.link} href={`https://solscan.io/tx/${record.signature}`} target="_blank" rel="noopener noreferrer"
          aria-label={pt ? 'Ver transação no Solscan (nova aba)' : 'View transaction on Solscan (new tab)'}>{record.signature.slice(0, 8)}…</a></>}</p>}
      {record && record.code !== 'CLOAK_SIGNATURE_REJECTED' && <details className={styles.note} data-private-timings="">
        <summary>{pt ? 'Detalhes' : 'Details'}</summary>
        {Object.entries(timings.current).map(([name, ms]) => <div key={name} data-stage={name}>{stages[name as ExecutionStage]} · {ms} ms</div>)}
        {record.code && <div>{record.code}</div>}
      </details>}
      {/* Why it ended as it did, in words: a bare "Not executed" leaves the person guessing whether to try again. */}
      {record?.code && record.state !== 'FINALIZED' && <p className={styles.note}>{failure(record.code, pt)}</p>}
    </div>
    {record && <button type="button" className={styles.outline} onClick={onCancel}>{pt ? 'Fechar' : 'Close'}</button>}
    </div>
  </section>;
}

/** Every verified figure the Review shows. Exported so Chat's card shows exactly the same rows. */
export function reviewRows(plan: OperationPlan, language: Language): [string, string][] {
  const pt = language === 'PT';
  return [
    [pt ? 'Ação' : 'Action', KIND_LABEL[plan.kind][pt ? 1 : 0]],
    [pt ? 'Rede' : 'Network', 'Solana Mainnet · Cloak'],
    [pt ? 'Valor' : 'Amount', `${show(plan.kind === 'withdraw' ? plan.gross : plan.amount, plan.asset, language)} ${plan.asset}`],
    ...plan.kind === 'withdraw' ? [[pt ? 'Recebido no destino' : 'Received at destination', `${show(plan.amount, plan.asset, language)} ${plan.asset}`] as [string, string]] : [],
    ...plan.kind === 'swap' && plan.quote ? [[pt ? 'Recebido (cotação)' : 'Received (quote)', `${show(plan.quote.outAmount, plan.outputAsset!, language)} ${plan.outputAsset}`] as [string, string],
      [pt ? 'Mínimo garantido' : 'Guaranteed minimum', `${show(plan.quote.minOutAmount, plan.outputAsset!, language)} ${plan.outputAsset}`] as [string, string],
      [pt ? 'Rota' : 'Route', `Jupiter${plan.quote.route.length ? ` · ${plan.quote.route.join(' → ')}` : ''} · ${pt ? 'impacto' : 'impact'} ${plan.quote.priceImpactPct}%`] as [string, string],
      [pt ? 'Tolerância de preço' : 'Price tolerance', `${plan.quote.slippageBps / 100}%`] as [string, string]] : [],
    [pt ? 'Taxa do Cloak' : 'Cloak fee', `${show(plan.protocolFee, plan.asset, language)} ${plan.asset}`],
    [plan.kind === 'deposit' ? pt ? 'Taxas de rede e aluguel (até)' : 'Network fees and rent (up to)' : pt ? 'Taxas de rede' : 'Network fees', plan.networkFee === 0n ? pt ? 'Pagas pelo Cloak' : 'Paid by Cloak' : `${show(plan.networkFee, 'SOL', language)} SOL`],
    ...plan.recipient ? [[pt ? 'Destino' : 'Destination', plan.recipient.startsWith('cloak_') ? `${plan.recipient.slice(0, 14)}…${plan.recipient.slice(-6)}` : plan.recipient] as [string, string]] : [],
    ...plan.change > 0n ? [[pt ? 'Troco privado' : 'Private change', `${show(plan.change, plan.asset, language)} ${plan.asset}`] as [string, string]] : [],
    ...plan.publicBalance !== undefined ? [[pt ? 'Saldo público' : 'Public balance', `${show(plan.publicBalance, plan.asset, language)} ${plan.asset}`] as [string, string]] : [],
    [pt ? 'Carteira' : 'Wallet', shortAddress(plan.wallet)],
  ];
}

/** A deposit settled from its note, or signed more than once: the recorded signature may not be the transaction that landed. */
const unconfirmedLink = (record: OperationRecord) => record.code === 'CLOAK_SETTLED_FROM_NOTE' || record.resigned === true && record.state !== 'FINALIZED';
export const tone = (state: OperationState) => state === 'FINALIZED' ? 'success' : state === 'FAILED' || state === 'CANCELLED' ? 'info' : 'attention';
export function stateLabel(state: OperationState, pt: boolean) {
  const labels: Record<OperationState, [string, string]> = {
    PREPARED: ['Prepared', 'Preparada'], AUTHORIZED: ['Authorized', 'Autorizada'], SUBMITTED: ['Submitted', 'Enviada'], FINALIZED: ['Finalized', 'Finalizada'],
    FAILED: ['Not executed', 'Não executada'], UNCERTAIN: ['Outcome being confirmed', 'Resultado em confirmação'], CANCELLED: ['Cancelled', 'Cancelada'],
    REFUNDED: ['Refunded to private balance', 'Devolvida ao saldo privado'],
  };
  return labels[state][pt ? 1 : 0];
}

export function OperationHistory({ records, language }: { records: readonly OperationRecord[]; language: Language }) {
  const pt = language === 'PT', view = useCloak();
  const [remaining,setRemaining] = useState<{ id: string; asset: PrivacyAsset; lines: string } | null>(null);
  const [notice,setNotice] = useState('');
  async function recover(id: string, asset: PrivacyAsset) {
    setRemaining(null);
    const account = view.address && cloakAccountFor(view.address);
    if (!account) return;
    try {
      const items = await account.journal.remainingBatch(id);
      account.check();
      if (!items) throw new Error();
      const lines = items.map(item => {
        const units = item.amount.padStart(decimalsOf(asset) + 1, '0');
        return item.recipient + ' ' + units.slice(0,-decimalsOf(asset)) + '.' + units.slice(-decimalsOf(asset));
      }).join('\n');
      setNotice(lines ? '' : pt ? 'Lote concluído.' : 'Batch complete.');
      if (lines) setRemaining({ id, asset, lines });
    } catch { setNotice(pt ? 'Alguns pagamentos deste lote ainda estão em confirmação. Aguarde o resultado; não repita o lote.' : 'Some payments in this batch are still being confirmed. Wait for their outcome; do not repeat the batch.'); }
  }
  return <div className={styles.panelBody}>
    <h3 className={styles.panelTitle}>{pt ? 'Histórico privado' : 'Private history'}</h3>
    <p role="status" className={styles.note}>{notice}</p>
    {remaining && <BatchComposer key={remaining.id} language={language} initialLines={remaining.lines} initialAsset={remaining.asset}
      beforeSign={async ids => {
        const account = view.address && cloakAccountFor(view.address);
        if (!account) throw new Error('CLOAK_ACCOUNT_LOCKED');
        await account.journal.claimStep('recovery-' + remaining.id,0,ids);
      }}/>}
    <ul className={styles.privateList}>{records.map((record,index) => <li key={record.id} className={styles.privateRow}>
      <span><span className={styles.pill} data-tone={tone(record.state)}>{stateLabel(record.state, pt)}</span>{' '}
        {KIND_LABEL[record.kind][pt ? 1 : 0]} · <Brief units={record.amount} asset={record.asset} language={language}/> {record.asset}{record.outputAsset ? ` → ${record.outputAsset}` : ''}
        {record.counterparty ? ` · ${record.counterparty.length > 24 ? shortAddress(record.counterparty) : record.counterparty}` : ''}</span>
      <span className={styles.note}>{new Date(record.createdAt).toLocaleString(pt ? 'pt-BR' : 'en-US', { dateStyle: 'medium', timeStyle: 'short' })}
        {record.signature && !unconfirmedLink(record) && <> · <a className={styles.link} href={`https://solscan.io/tx/${record.signature}`} target="_blank" rel="noopener noreferrer"
          aria-label={pt ? 'Ver transação no Solscan (nova aba)' : 'View transaction on Solscan (new tab)'}>{record.signature.slice(0, 8)}…</a></>}
        {record.code && record.state !== 'FINALIZED' && <> · {failure(record.code, pt)}</>}</span>
      {record.batchId && records.findIndex(r => r.batchId === record.batchId) === index &&
        <button type="button" className={styles.link} onClick={() => void recover(record.batchId!,record.asset)}>
          {pt ? 'Revisar pagamentos restantes' : 'Review remaining payments'}</button>}
    </li>)}</ul>
  </div>;
}

/**
 * BUILD-PRIVACY-005: private batch payments and confidential payroll. One line per payee: a cloak_ address (paid privately) or a public
 * Solana address (paid out from the private balance), and an amount; or one amount for everyone. Each payment is its own Cloak operation.
 */
export function parseBatchLines(text: string, equal: string, decimals: number): BatchItem[] {
  const items: BatchItem[] = [];
  for (const raw of text.split(/\n|;/).map(line => line.trim()).filter(Boolean)) {
    const match = /^((?:cloak_)?[1-9A-HJ-NP-Za-km-z]{32,120})(?:(?:\s*,\s*|\s+)(\d+(?:[.,]\d+)?))?$/.exec(raw);
    const recipient = match?.[1], amountText = equal.trim() || match?.[2];
    if (equal.trim() && match?.[2]) throw new Error('CLOAK_BATCH_LINE_INVALID');
    if (!recipient || !amountText) throw new Error('CLOAK_BATCH_LINE_INVALID');
    items.push({ recipient, amount: BigInt(parseTokenAmount(amountText.replace(',', '.'), decimals)) });
  }
  return items;
}

/** One payee row: the address and its own amount, as on the public Batch Payment card. */
type BatchRow = { readonly recipient: string; readonly amount: string };
/** The Cloak protocol's batch bound (`prepareBatch`: 1..50 payees); FloFi adds no other limit. */
const BATCH_MAX = 50;
/** Rows from the stored form (one "<address> [amount]" per line, and an optional amount for everyone), so saved drafts and schedules reopen. */
export function batchRows(lines: string, equal: string): BatchRow[] {
  // The address is the first token; the rest of the line is its amount, kept whole ("1500,75" is a decimal comma, never a third field).
  const parsed = lines.split(/\n|;/).map(line => line.trim()).filter(Boolean).map(line => {
    // A row saved with an amount and no address yet keeps its amount where it was typed.
    if (/^\d{1,30}(?:[.,]\d+)?$/.test(line)) return { recipient: '', amount: line };
    const [, recipient = '', amount = ''] = /^([^\s,]+)(?:\s*,\s*|\s+)?(.*)$/.exec(line) ?? [];
    return { recipient, amount: amount.trim() };
  });
  // An older stored batch with one amount for everyone AND an amount on some line was refused before: no amount is guessed, each is entered again.
  const mixed = !!equal.trim() && parsed.some(row => row.recipient && row.amount);
  const rows = parsed.map(row => ({ ...row, amount: mixed ? '' : row.amount || equal.trim() }));
  return rows.length ? rows : [{ recipient: '', amount: equal.trim() }];
}
/** The stored form of the rows: every row names its own amount. */
export const batchLines = (rows: readonly BatchRow[]) => rows.filter(row => row.recipient.trim() || row.amount.trim())
  .map(row => [row.recipient.trim(), row.amount.trim()].filter(Boolean).join(' ')).join('\n');
/** A cloak_ address is paid privately; an ordinary Solana address is a public withdrawal. Format only: Review checks each one again. */
export function batchDestination(recipient: string): 'private' | 'public' | 'invalid' | null {
  const text = recipient.trim();
  if (!text) return null;
  if (/^cloak_[1-9A-HJ-NP-Za-km-z]{32,120}$/.test(text)) return 'private';
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text) ? 'public' : 'invalid';
}

export function BatchComposer({ language, initialLines = '', initialAsset = 'USDC', expanded = false, beforeSign, blocked, onChangeSeed, onFinalized, initialEqual = '', scheduleOnly = false, frequency, reviewIn, reviewHost }:
  { language: Language; initialLines?: string; initialAsset?: PrivacyAsset; expanded?: boolean; beforeSign?: BeforeSign; blocked?: boolean; onChangeSeed?: (seed: CloakSeed) => void; onFinalized?: () => void; initialEqual?: string; scheduleOnly?: boolean; frequency?: CloakSeed['frequency'];
    reviewIn?: ReviewIn | undefined; reviewHost?: HTMLElement | null | undefined }) {
  const pt = language === 'PT', id = useId(), formId = id + '-form';
  const [open, setOpen] = useState(expanded || Boolean(initialLines)), [asset, setAsset] = useState<PrivacyAsset>(initialAsset);
  const [rows, setRows] = useState<BatchRow[]>(() => batchRows(initialLines, initialEqual)), [batch, setBatch] = useState<BatchPlan | null>(null);
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false), [outcomes, setOutcomes] = useState<(OperationRecord | null)[]>([]);
  const [running, setRunning] = useState<number | null>(null), [paid, setPaid] = useState<number | null>(null);
  // A field states its problem once the person left it, or once a Review was asked for: never while the address is still being typed.
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set()), [attempted, setAttempted] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const [focusRow, setFocusRow] = useState<number | null>(null), list = useRef<HTMLOListElement>(null);
  const runningOperation = usePrivateOperationRunning(), { status } = useCloak();
  const lines = batchLines(rows);
  const fields = { kind: 'batch' as const, asset, amount: '', lines };
  const decimals = decimalsOf(asset);
  const amountOf = (text: string) => { try { const units = BigInt(parseTokenAmount(text.trim().replace(',', '.'), decimals)); return units > 0n ? units : null; } catch { return null; } };
  const checks = rows.map((row, index) => ({
    destination: batchDestination(row.recipient),
    amount: row.amount.trim() ? amountOf(row.amount) : null,
    duplicate: !!row.recipient.trim() && rows.findIndex(other => other.recipient.trim() === row.recipient.trim()) !== index,
  }));
  const complete = rows.length > 0 && checks.every(check => (check.destination === 'private' || check.destination === 'public') && check.amount !== null && !check.duplicate);
  const total = complete ? checks.reduce((sum, check) => sum + check.amount!, 0n) : null;
  // After a row is removed, focus stays in the list: on the address of the row that took its place (or the new last row).
  useEffect(() => {
    if (focusRow === null) return;
    list.current?.querySelector<HTMLInputElement>(`[data-batch-row="${Math.min(focusRow, rows.length - 1) + 1}"] .batch-payment-recipient`)?.focus();
    setFocusRow(null);
  }, [focusRow, rows.length]);
  // The batch Review appears below the rows (on the Canvas, away from the footer that asked for it): focus moves to it once.
  // P01: the batch's proofs need the prover's artifacts: they are fetched while the Review is read, not after Authorize.
  useEffect(() => { if (batch) { heading.current?.focus(); warmCloakCircuits(); } }, [batch]);
  const reviewDisabled = !!blocked || busy || runningOperation || status !== 'ready' || !complete || !!batch;
  useReviewIn(reviewIn, open && !scheduleOnly ? { form: formId, batch: true, disabled: reviewDisabled, busy: busy && !batch } : null);
  if (!open) return <div className={styles.panelBody}><button type="button" className={styles.link} onClick={() => setOpen(true)}>{pt ? 'Pagamentos em lote' : 'Batch payments'}</button></div>;
  function change(next: BatchRow[]) {
    setRows(next); setBatch(null); setError(null);
    onChangeSeed?.({ ...fields, lines: batchLines(next) });
  }
  const setRow = (index: number, field: keyof BatchRow, value: string) => change(rows.map((row, i) => i === index ? { ...row, [field]: value } : row));
  async function prepare() {
    setAttempted(true);
    if (blocked || runningOperation || status !== 'ready' || scheduleOnly || !complete) return;
    setError(null); setBatch(null); setOutcomes([]); setPaid(null); setBusy(true);
    try { setBatch(await prepareCloakBatch(asset, parseBatchLines(lines, '', decimals))); }
    catch (cause) { setError(cause instanceof Error && /^[A-Z_]+$/.test(cause.message) ? cause.message : 'CLOAK_BATCH_LINE_INVALID'); }
    finally { setBusy(false); }
  }
  async function run() {
    if (!batch) return;
    setBusy(true); setError(null);
    try {
      if (beforeSign) await admitCloak(batch.plans);
      await beforeSign?.(batch.plans.map(plan => plan.id));
      // Once execution starts, only History can claim a retry of outstanding payees.
      setRows([{ recipient: '', amount: '' }]); setLeft(new Set()); setAttempted(false); setOutcomes(batch.plans.map(() => null));
      if (!beforeSign) onChangeSeed?.({ ...fields, lines: '', amount: '' });
      const results = await executeCloakBatch(batch, (index, record) => { setRunning(record ? null : index); setOutcomes(current => { const next = [...current]; next[index] = record; return next; }); });
      setOutcomes(results);
      // Even if the first leg fails, History owns the recovery. Never reopen the scheduled batch.
      if (results.some(record => record?.state === 'FINALIZED')) revalidatePortfolio();
      setPaid(results.filter(record => record?.state === 'FINALIZED').length);
      if (results.length === batch.plans.length && results.every(r => r?.state === 'FINALIZED')) onFinalized?.();
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'CLOAK_UNAVAILABLE'); }
    finally { setBusy(false); setRunning(null); }
  }
  // Each field's own problem, said under its row and read with that field only.
  const fieldProblem = (index: number, field: keyof BatchRow) => {
    const check = checks[index]!, row = rows[index]!;
    if (!attempted && !left.has(index + ':' + field)) return null;
    if (field === 'recipient') return check.destination === 'invalid' ? pt ? 'Endereço inválido: use um endereço cloak_ ou um endereço Solana.' : 'Not a valid address: use a cloak_ or a Solana address.'
      : check.duplicate ? failure('CLOAK_BATCH_DUPLICATE_RECIPIENT', pt) : null;
    return row.amount.trim() && check.amount === null ? failure('CLOAK_AMOUNT_INVALID', pt) : null;
  };
  const leave = (index: number, field: keyof BatchRow) => setLeft(current => current.has(index + ':' + field) ? current : new Set([...current, index + ':' + field]));
  const expired = batch !== null && Date.now() > batch.expiresAt;
  return <div className={styles.panelBody}>
    <form id={formId} className="composer-amount-form batch-payment-fields ph-no-capture" aria-labelledby={id}
      onSubmit={event => { event.preventDefault(); void prepare(); }}>
      <fieldset disabled={busy || runningOperation || status !== 'ready'} className={entryStyles.batchFields}>
      <h3 id={id} className={styles.panelTitle}>{pt ? 'Pagamentos em lote' : 'Batch payments'}</h3>
      <div className={styles.headActions}>
        <AssetChoice language={language} value={asset} source="private"
          onChange={next => { setAsset(next); setBatch(null); onChangeSeed?.({ ...fields, asset: next }); }}/>
      </div>
      <ol ref={list} className="batch-payment-rows">
        {rows.map((row, index) => {
          const check = checks[index]!, recipientProblem = fieldProblem(index, 'recipient'), amountProblem = fieldProblem(index, 'amount');
          const kindId = `${id}-kind-${index}`, recipientErrorId = `${id}-recipient-${index}`, amountErrorId = `${id}-amount-${index}`;
          const known = check.destination === 'private' || check.destination === 'public';
          return <li key={index} className={`batch-payment-row ${entryStyles.batchRow}`} data-batch-row={index + 1}>
            <span className="batch-payment-index numeric" aria-hidden="true">{index + 1}</span>
            <input className="composer-recipient-input numeric batch-payment-recipient" type="text" inputMode="text" autoComplete="off" autoCapitalize="none" autoCorrect="off"
              spellCheck={false} maxLength={128} placeholder={pt ? 'cloak_… ou endereço Solana' : 'cloak_… or Solana address'} value={row.recipient} title={row.recipient || undefined}
              aria-label={pt ? `Endereço do destinatário ${index + 1}` : `Recipient ${index + 1} address`} aria-invalid={!!recipientProblem || undefined}
              aria-describedby={[known ? kindId : '', recipientProblem ? recipientErrorId : ''].filter(Boolean).join(' ') || undefined}
              onBlur={() => leave(index, 'recipient')} onChange={event => setRow(index, 'recipient', event.target.value)}/>
            <input className="composer-recipient-input numeric batch-payment-amount" type="text" inputMode="decimal" autoComplete="off" maxLength={40} placeholder="0.00"
              value={row.amount} aria-label={pt ? `Valor do destinatário ${index + 1} (${asset})` : `Recipient ${index + 1} amount (${asset})`}
              aria-invalid={!!amountProblem || undefined} aria-describedby={amountProblem ? amountErrorId : undefined}
              onBlur={() => leave(index, 'amount')} onChange={event => setRow(index, 'amount', event.target.value)}/>
            <button type="button" className="composer-amount-cancel batch-payment-remove" aria-label={pt ? `Remover destinatário ${index + 1}` : `Remove recipient ${index + 1}`}
              disabled={rows.length <= 1} onClick={() => { change(rows.filter((_, i) => i !== index)); setFocusRow(index); }}>×</button>
            {/* Private or public, said per payee: a public withdrawal is never presented as a private payment. */}
            {known && <span id={kindId} className={`composer-quote-note ${entryStyles.batchKind}`} data-batch-kind={check.destination}>
              {check.destination === 'private' ? pt ? 'Envio privado' : 'Private send' : pt ? 'Saque público: destino e valor visíveis na rede' : 'Public withdrawal: destination and amount visible on chain'}</span>}
            {recipientProblem && <span id={recipientErrorId} className={`composer-amount-error ${entryStyles.batchKind}`} data-batch-problem="">{recipientProblem}</span>}
            {amountProblem && <span id={amountErrorId} className={`composer-amount-error ${entryStyles.batchKind}`} data-batch-problem="">{amountProblem}</span>}
          </li>;
        })}
      </ol>
      <div className="composer-amount-actions batch-payment-row-actions">
        <button type="button" className="composer-amount-review" disabled={rows.length >= BATCH_MAX} onClick={() => { change([...rows, { recipient: '', amount: '' }]); setFocusRow(rows.length); }}>{pt ? 'Adicionar destinatário' : 'Add recipient'}</button>
        <button type="button" className="composer-amount-cancel" disabled={!rows[0]?.amount.trim() || rows.length < 2} onClick={() => change(rows.map(row => ({ ...row, amount: rows[0]!.amount })))}>{pt ? 'Mesmo valor para todos' : 'Same amount for all'}</button>
      </div>
      <p className="composer-quote-note batch-payment-summary" data-batch-recipients={rows.length}>
        {pt ? `${rows.length} ${rows.length === 1 ? 'destinatário' : 'destinatários'}` : `${rows.length} ${rows.length === 1 ? 'recipient' : 'recipients'}`}{' · '}
        {total !== null ? `Total: ${show(total, asset, language)} ${asset}` : pt ? 'Total: preencha cada endereço e valor' : 'Total: enter every address and amount'}
      </p>
      <p className="composer-quote-note">{pt
        ? 'Pagamentos para endereços cloak_ são privados. Pagamentos para endereços Solana comuns são saques públicos: o destino e o valor ficam visíveis na rede. Os pagamentos são enviados um por vez, cada um com sua aprovação na carteira; se um não for finalizado, os seguintes não começam.'
        : 'Payments to cloak_ addresses are private. Payments to ordinary Solana addresses are public withdrawals: the destination and the amount are visible on chain. Payments are sent one at a time, each with its own wallet approval; if one is not finalized, the ones after it do not start.'}</p>
      {!scheduleOnly && !reviewIn && <button type="submit" className={styles.primary} disabled={reviewDisabled}>{busy && !batch ? pt ? 'Preparando…' : 'Preparing…' : pt ? 'Revisar lote' : 'Review batch'}</button>}
      {error && !(reviewHost && batch) && <p role="alert" className={styles.note}>{failure(error, pt)}</p>}
      </fieldset>
    </form>
    {!beforeSign && <ScheduleButton expanded={scheduleOnly} seed={{ ...frequency ? { frequency } : {}, kind: 'batch', asset, lines, amount: '' }} language={language}/>}
    {batch && (review => reviewHost ? createPortal(review, reviewHost) : review)(<section aria-label={pt ? 'Revisão do lote' : 'Batch review'}>
      <h4 ref={heading} tabIndex={-1} className={styles.panelTitle}>{pt ? 'Revisão do lote' : 'Batch review'}</h4>
      <div className={styles.tableWrap} role="region" aria-label={pt ? 'Pagamentos do lote' : 'Batch payments table'} tabIndex={0}><table className={styles.table}><thead><tr><th scope="col">{pt ? 'Destinatário' : 'Payee'}</th><th scope="col">{pt ? 'Tipo' : 'Type'}</th>
        <th scope="col" className={styles.end}>{pt ? 'Recebe' : 'Receives'}</th><th scope="col" className={styles.end}>{pt ? 'Taxa' : 'Fee'}</th><th scope="col">{pt ? 'Status' : 'Status'}</th></tr></thead>
        <tbody>{batch.plans.map((plan, i) => <tr key={plan.id}>
          <th scope="row">{plan.recipient!.startsWith('cloak_') ? `${plan.recipient!.slice(0, 12)}…` : shortAddress(plan.recipient!)}</th>
          <td>{plan.kind === 'transfer' ? pt ? 'Privado' : 'Private' : pt ? 'Público' : 'Public'}</td>
          <td className={styles.end}>{show(plan.amount, batch.asset, language)}</td><td className={styles.end}>{show(plan.protocolFee, batch.asset, language)}</td>
          <td>{outcomes[i] ? <span className={styles.pill} data-tone={tone(outcomes[i]!.state)}>{stateLabel(outcomes[i]!.state, pt)}</span> : running === i ? pt ? 'Em andamento' : 'In progress' : pt ? 'Não iniciado' : 'Not started'}</td>
        </tr>)}</tbody></table></div>
      <p className={styles.monoLine}>{pt ? 'Total aos destinatários' : 'Total to payees'} · {show(batch.principal, batch.asset, language)} {batch.asset} · {pt ? 'Taxas do Cloak' : 'Cloak fees'} · {show(batch.fees, batch.asset, language)} {batch.asset}</p>
      <div className={styles.reviewActions} data-review-actions="">
      <div className={styles.headActions}>
        <button type="button" className={styles.primary} disabled={blocked || busy || runningOperation || status !== 'ready' || expired || outcomes.length > 0} onClick={() => void run()}>{pt ? 'Autorizar pagamentos' : 'Authorize payments'}</button>
        <button type="button" className={styles.outline} disabled={busy} onClick={() => { setBatch(null); setOutcomes([]); }}>{pt ? 'Cancelar' : 'Cancel'}</button>
        {expired && !outcomes.length && <span className={styles.monoLine}>{pt ? 'Revisão expirada' : 'Review expired'}</span>}
      </div>
      {paid === null && outcomes.length > 0 && !busy && <p role="status">{pt ? 'Lote interrompido. Verifique o Histórico antes de prosseguir.' : 'Batch interrupted. Check History before continuing.'}</p>}
      {paid !== null && paid < batch.plans.length && <p role="status" className={styles.note}>{pt
        ? `${paid} de ${batch.plans.length} pagamentos finalizados. Confira o Histórico para recuperar os pagamentos restantes. Não repita o lote.`
        : `${paid} of ${batch.plans.length} payments finalized. Check History to recover outstanding payments. Do not repeat this batch.`}</p>}
      {paid !== null && paid === batch.plans.length && <p role="status" className={styles.note}>{pt ? 'Todos os pagamentos foram finalizados.' : 'Every payment was finalized.'}</p>}
      {/* In the dock the batch's own error is shown with its Review (the form it belongs to is on the Canvas card). */}
      {reviewHost && error && <p role="alert" className={styles.note}>{failure(error, pt)}</p>}
      </div>
    </section>)}
  </div>;
}

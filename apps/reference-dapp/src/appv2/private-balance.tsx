// SPDX-License-Identifier: AGPL-3.0-only
'use client';
// BUILD-PRIVACY-002…006: the staging-only Cloak panel. portfolio.tsx loads this module only in builds whose
// FLOFI_CLOAK_REVISION is set (next.config.ts), so every other build carries none of it or the Cloak SDK.
import { PrivateSteps } from '../components/cloak-workflow';
import { PrivateSchedules, ScheduleButton } from './private-schedules';
import { useEffect, useId, useState } from 'react';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { useProductBootstrap } from '../state/product-bootstrap';
import { useJupiter } from '../state/jupiter-store';
import { useAccountPresence } from '../state/account-presence';
import { compatiblePrivacySession } from '../privacy/vault';
import { cloakAccountFor, executeCloak, executeCloakBatch, forgetCloakRecords, lockCloak, prepareCloak, prepareCloakBatch, refreshCloak, unlockCloak, useCloak } from '../privacy/holder';
import type { BatchItem, BatchPlan, OperationIntent, OperationPlan, PrivacyAsset, SwapOutput } from '../privacy/operations';
import type { OperationRecord, OperationState } from '../privacy/journal';
import { parseTokenAmount } from '../domain/jupiter-authoring';
import { readCloakHandoff, type CloakSeed } from '../domain/cloak-intent';
import { exactTokenAmount, shortAddress } from '../domain/wallet-portfolio';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import styles from './page.module.css';

type Language = 'EN' | 'PT';
export type PrivatePrices = Partial<Record<PrivacyAsset, { readonly usd: string; readonly observedAt: string }>>;
const ASSETS = ['SOL', 'USDC', 'USDT'] as const;
const decimalsOf = (asset: PrivacyAsset) => SOLANA_MAINNET_TOKENS[asset].decimals;
const show = (units: bigint | string, asset: PrivacyAsset, language: Language) => exactTokenAmount(String(units), decimalsOf(asset), language);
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

/** Only the local, explicitly authorized scan populates this table. It never feeds shared portfolio state. */
export function PrivateHoldings({ balance, language, prices = {} }: { balance: Balance; language: Language; prices?: PrivatePrices }) {
  const pt = language === 'PT', total = privateTotalUsd(balance, prices);
  return <>
    <div className={styles.tableWrap} role="region" aria-label={pt ? 'Saldo privado' : 'Private balance'} tabIndex={0}>
      <table className={styles.table}>
        <thead><tr><th scope="col">{pt ? 'Ativo' : 'Asset'}</th><th scope="col" className={styles.end}>{pt ? 'Disponível' : 'Spendable'}</th>
          <th scope="col" className={styles.end}>{pt ? 'Em operação' : 'In flight'}</th><th scope="col" className={styles.end}>{pt ? 'Valor' : 'Value'}</th></tr></thead>
        <tbody>{ASSETS.map(asset => {
          const value = privateValueUsd(balance.amounts[asset] + balance.reserved[asset], asset, prices);
          return <tr key={asset}><th scope="row">{asset}</th>
            <td className={styles.end}>{show(balance.amounts[asset], asset, language)}</td>
            <td className={styles.end}>{show(balance.reserved[asset], asset, language)}</td>
            <td className={styles.end}>{value === null ? pt ? 'Sem preço' : 'Unpriced' : cents(value)}</td></tr>;
        })}</tbody>
      </table>
    </div>
    {total !== null && <p className={styles.monoLine}>{pt ? 'Total privado' : 'Private total'} · {cents(total)}</p>}
    <p className={styles.note}>{pt
      ? 'Notas verificadas no índice do Cloak, descontadas as já gastas. O índice pode estar atrasado. Preços CoinGecko dos ativos públicos da carteira.'
      : 'Verified notes from the Cloak index, net of spent notes. The index may lag. CoinGecko prices of the wallet’s public assets.'}</p>
    {balance.pendingCount > 0 && <p className={styles.panelBody}>{pt ? 'Notas recebidas aguardando verificação do índice (não incluídas)' : 'Incoming notes awaiting index verification (not included)'} · {balance.pendingCount}</p>}
    {(balance.diagnostics?.legacy ?? 0) > 0 && <p className={styles.note}>{pt
      ? `${balance.diagnostics!.legacy} nota(s) antiga(s) do Cloak não entram no saldo: exigem uma migração que o FloFi não oferece.`
      : `${balance.diagnostics!.legacy} older Cloak note(s) are not included: they need a migration FloFi does not offer.`}</p>}
  </>;
}

/** The widened connect-src applies only to documents first loaded at these paths (proxy.ts). A client-side move keeps the first policy. */
export function cloakReadsAllowed(documentUrl: string | undefined): boolean {
  try { return documentUrl !== undefined && ['/app', '/app/dashboard'].includes(new URL(documentUrl).pathname); } catch { return false; }
}
const documentReady = () => typeof performance !== 'undefined' &&
  cloakReadsAllowed((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.name);

/** The signed-in FloFi profile and the connected, Cloak-compatible wallet; null hides every Cloak surface. */
export function useCloakEligibility(address: string | null) {
  const { session } = useJupiter();
  const { conversationScope, accountPresence } = useProductBootstrap();
  const { presence } = useAccountPresence(!!conversationScope && accountPresence?.signedIn === true, accountPresence);
  const ready = !!address && !!presence?.signedIn && !!conversationScope && !!session && session.account.address === address && compatiblePrivacySession(session);
  // Sign-out, another FloFi profile or another wallet: the keys are dropped (A01 session invalidation).
  useEffect(() => {
    if (!ready || (address && cloakAccountFor(address) && cloakAccountFor(address)?.accountId !== conversationScope)) lockCloak();
  }, [ready, conversationScope, address]);
  useEffect(() => {
    window.addEventListener('pagehide', lockCloak);
    window.addEventListener(WALLET_PROOF_CHANGED, lockCloak);
    return () => { window.removeEventListener('pagehide', lockCloak); window.removeEventListener(WALLET_PROOF_CHANGED, lockCloak); };
  }, []);
  return ready ? { unlock: (signal: AbortSignal) => unlockCloak(session!, conversationScope!, signal), scope: conversationScope! } : null;
}

export function PrivateBalancePanel({ address, language, revision, prices = {}, publicTotalUsd = null }:
  { address: string; language: Language; revision: string; prices?: PrivatePrices; publicTotalUsd?: string | null }) {
  const eligible = useCloakEligibility(address);
  if (!eligible) return null;
  return <CloakPanel key={eligible.scope + address} language={language} revision={revision} prices={prices} publicTotalUsd={publicTotalUsd} unlock={eligible.unlock}/>;
}

export function UnlockButton({ language, unlock }: { language: Language; unlock: (signal: AbortSignal) => Promise<void> }) {
  const pt = language === 'PT', cloak = useCloak(), [allowed] = useState(documentReady);
  // Only /app and /app/dashboard documents carry the staging Cloak connect-src: reload one of them, never widen another page's policy.
  if (!allowed) return <button type="button" className={styles.outline}
    onClick={() => ['/app', '/app/dashboard'].includes(location.pathname) ? location.reload() : location.assign('/app')}>{pt ? 'Abrir conta privada' : 'Open private account'}</button>;
  return <button type="button" className={styles.outline} disabled={cloak.status === 'unlocking'} onClick={() => void unlock(new AbortController().signal)}>
    {cloak.status === 'unlocking' ? pt ? 'Desbloqueando…' : 'Unlocking…' : pt ? 'Desbloquear conta privada' : 'Unlock private account'}</button>;
}

function CloakPanel({ language, revision, prices, publicTotalUsd, unlock }:
  { language: Language; revision: string; prices: PrivatePrices; publicTotalUsd: string | null; unlock: (signal: AbortSignal) => Promise<void> }) {
  const pt = language === 'PT', title = useId(), cloak = useCloak(), [allowed] = useState(documentReady);
  const [confirmForget, setConfirmForget] = useState<null | 'closed' | 'open'>(null), [copied, setCopied] = useState(false);
  // BUILD-PRIVACY-004: a Telegram or MCP handoff opens here with its request in the fragment; read once, then removed from the address bar.
  const [handoff] = useState(() => {
    if (typeof location === 'undefined') return null;
    const seed = readCloakHandoff(location.hash);
    if (seed) history.replaceState(history.state, '', location.pathname + location.search);
    return seed;
  });
  const busy = cloak.status === 'unlocking' || cloak.status === 'refreshing', unlocked = cloak.status === 'ready' || cloak.status === 'refreshing';
  const privateTotal = cloak.scan ? privateTotalUsd(cloak.scan, prices) : null;
  // Combined only when both sides are fully priced; in-flight amounts are counted once, on the private side only.
  const combined = privateTotal !== null && publicTotalUsd !== null && /^\d+\.\d{2}$/.test(publicTotalUsd) ? privateTotal + BigInt(publicTotalUsd.replace('.', '')) : null;
  async function forget(includeOpen: boolean) {
    setConfirmForget(null);
    try { await forgetCloakRecords(includeOpen); } catch (cause) { if (cause instanceof Error && cause.message === 'CLOAK_OPERATION_OPEN') setConfirmForget('open'); }
  }
  return <section className={styles.panel} aria-labelledby={title}>
    <div className={styles.panelHead}>
      <h2 className={styles.panelTitle} id={title}>{pt ? 'Saldo privado' : 'Private balance'} · Cloak</h2>
      <span className={styles.monoLine}>Solana{cloak.address ? ` · ${shortAddress(cloak.address)}` : ''}</span>
    </div>
    <div className={styles.panelBody}>
      <p className={styles.note}>{pt ? 'O saldo privado não entra no total público da carteira.' : 'The public wallet total excludes private balances.'}</p>
      {!unlocked && <p className={styles.note}>{!allowed ? pt ? 'Recarregue esta página para usar o saldo privado.' : 'Reload this page to use your private balance.' : pt
        ? 'Assine a mesma mensagem duas vezes para desbloquear sua conta Cloak neste dispositivo. Nenhum fundo será movimentado. Nunca compartilhe essas assinaturas.'
        : 'Sign the same message twice to unlock your Cloak account on this device. No funds will move. Never share these signatures.'}</p>}
      <div className={styles.headActions}>
        {!unlocked ? <UnlockButton language={language} unlock={unlock}/> : <>
          <button type="button" className={styles.outline} disabled={busy} onClick={() => void refreshCloak()}>{pt ? 'Atualizar' : 'Refresh'}</button>
          <button type="button" className={styles.outline} onClick={lockCloak}>{pt ? 'Bloquear' : 'Lock'}</button>
        </>}
        <a className={styles.link} href={`https://github.com/FloFi-xyz/FloFi/tree/${revision}`} target="_blank" rel="noopener noreferrer">{pt ? 'Código-fonte' : 'Source code'}</a>
        <a className={styles.link} href={`https://github.com/FloFi-xyz/FloFi/blob/${revision}/THIRD_PARTY_NOTICES.md`} target="_blank" rel="noopener noreferrer">{pt ? 'Licenças' : 'Licenses'}</a>
      </div>
      <p role="status" className={styles.note}>{busy ? pt ? 'Lendo o índice do Cloak…' : 'Reading the Cloak index…' : cloak.status === 'ready' ? pt ? 'Conta privada desbloqueada.' : 'Private account unlocked.' : ''}</p>
      {(cloak.status === 'failed' || cloak.status === 'ready' && !cloak.scan) && <CloakFailure code={cloak.code} language={language}/>}
      {cloak.receiveAddress && <p className={styles.monoLine}>{pt ? 'Seu endereço privado' : 'Your private address'} · <span title={cloak.receiveAddress}>{cloak.receiveAddress.slice(0, 14)}…{cloak.receiveAddress.slice(-6)}</span>{' '}
        <button type="button" className={styles.link} onClick={() => { void navigator.clipboard?.writeText(cloak.receiveAddress!); setCopied(true); }}>{copied ? pt ? 'Copiado' : 'Copied' : pt ? 'Copiar' : 'Copy'}</button></p>}
    </div>
    {cloak.scan && <PrivateHoldings balance={cloak.scan} language={language} prices={prices}/>}
    {combined !== null && <p className={styles.monoLine}>{pt ? 'Público + privado' : 'Public + private'} · {cents(combined)}</p>}
    {handoff?.kind === 'workflow' && cloak.address && <PrivateSteps editable language={language} wallet={cloak.address} seed={{ kind: 'deposit' }}/>}
    {cloak.status === 'ready' && cloak.scan && cloak.address && handoff?.kind !== 'workflow' && handoff?.kind !== 'status' && handoff?.kind !== 'cancel' && <OperationComposer language={language} wallet={cloak.address}
      {...handoff?.kind === 'schedule' ? { initial: { kind: 'transfer' as const, scheduled: true } } : handoff && handoff.kind !== 'balance' && handoff.kind !== 'batch' ? { initial: { ...handoff, kind: handoff.kind } as ComposerSeed } : {}}/>}
    {cloak.status === 'ready' && cloak.scan && handoff?.kind !== 'cancel' && handoff?.kind !== 'status' && handoff?.kind !== 'workflow' && <BatchComposer language={language} expanded={handoff?.kind === 'batch'}/>}
    {cloak.address && <PrivateSchedules key={cloak.address} language={language}/>}
    {cloak.journalMode && <p className={styles.note}>{cloak.journalMode === 'account' ? language === 'PT'
      ? 'Histórico privado criptografado na sua conta FloFi: visível em qualquer dispositivo desta carteira, ilegível para o FloFi.'
      : 'Private history is encrypted on your FloFi account: visible on any device with this wallet, unreadable by FloFi.' : language === 'PT'
      ? 'Histórico privado apenas neste dispositivo.' : 'Private history on this device only.'}</p>}
    {cloak.records.length > 0 && <OperationHistory records={cloak.records} language={language}/>}
    {cloak.address && <div className={styles.panelBody}>
      {confirmForget === null && <button type="button" className={styles.link} onClick={() => setConfirmForget('closed')}>{pt ? 'Apagar registros Cloak' : 'Delete Cloak records'}</button>}
      {confirmForget !== null && <div role="alertdialog" aria-label={pt ? 'Apagar registros' : 'Delete records'}>
        <p className={styles.note}>{confirmForget === 'open' ? pt
          ? 'Há uma operação cujo resultado ainda não foi confirmado. Apagar agora impede que os dispositivos sincronizados detectem uma duplicação dela.'
          : 'An operation’s outcome is not confirmed yet. Deleting now stops synced devices from detecting a duplicate of it.' : pt
          ? 'Apaga histórico, fluxos, reservas sincronizadas e cache local. Cancele e apague agendamentos separadamente. Seus fundos não são afetados: a conta é recuperada da assinatura da carteira e do índice do Cloak.'
          : 'Deletes synced history, workflows, reservations and the local note cache. Cancel and delete schedules separately. Your funds are unaffected: the account is recovered from your wallet signature and the Cloak index.'}</p>
        <div className={styles.headActions}>
          <button type="button" className={styles.outline} onClick={() => void forget(confirmForget === 'open')}>{pt ? 'Apagar' : 'Delete'}</button>
          <button type="button" className={styles.link} onClick={() => setConfirmForget(null)}>{pt ? 'Cancelar' : 'Cancel'}</button>
        </div>
      </div>}
    </div>}
  </section>;
}

const MESSAGES: Record<string, [string, string]> = {
  CLOAK_ACCOUNT_LOCKED: ['The private account is locked. Unlock it and try again.', 'A conta privada está bloqueada. Desbloqueie e tente de novo.'],
  CLOAK_BALANCE_UNAVAILABLE: ['The private balance is unavailable right now.', 'O saldo privado está indisponível agora.'],
  CLOAK_STORAGE_UNAVAILABLE: ['This browser does not allow the local storage the private account needs.', 'Este navegador não permite o armazenamento local de que a conta privada precisa.'],
  CLOAK_PUBLIC_BALANCE_INSUFFICIENT: ['The wallet’s public balance is lower than this amount.', 'O saldo público da carteira é menor que este valor.'],
  CLOAK_PUBLIC_BALANCE_UNAVAILABLE: ['The wallet’s public balance could not be read.', 'Não foi possível ler o saldo público da carteira.'],
  CLOAK_NETWORK_FEE_UNAVAILABLE: ['The wallet does not hold enough SOL for the network fee.', 'A carteira não tem SOL suficiente para a taxa da rede.'],
  CLOAK_DEPOSIT_BELOW_MINIMUM: ['Cloak’s minimum deposit is 0.01 SOL or 1 USDC/USDT.', 'O depósito mínimo do Cloak é 0,01 SOL ou 1 USDC/USDT.'],
  CLOAK_PRIVATE_BALANCE_INSUFFICIENT: ['The spendable private balance is lower than this amount.', 'O saldo privado disponível é menor que este valor.'],
  CLOAK_CONSOLIDATION_REQUIRED: ['One operation can spend two private notes. Send part of the balance to your own private address first to combine notes.',
    'Uma operação gasta até duas notas privadas. Envie parte do saldo ao seu próprio endereço privado para combinar as notas.'],
  CLOAK_RECIPIENT_INVALID: ['That recipient is not valid for this operation.', 'Esse destinatário não é válido para esta operação.'],
  CLOAK_RECIPIENT_SELF: ['That is your own private address.', 'Esse é seu próprio endereço privado.'],
  CLOAK_AMOUNT_BELOW_FEE: ['The amount does not cover Cloak’s fee.', 'O valor não cobre a taxa do Cloak.'],
  CLOAK_AMOUNT_INVALID: ['Enter a valid amount.', 'Informe um valor válido.'],
  CLOAK_REVIEW_EXPIRED: ['This Review expired. Prepare it again for current fees and balances.', 'Esta revisão expirou. Prepare de novo para taxas e saldos atuais.'],
  CLOAK_REVIEW_CHANGED: ['This Review no longer matches what was prepared.', 'Esta revisão não corresponde mais ao que foi preparado.'],
  CLOAK_WALLET_CHANGED: ['The wallet changed after this Review.', 'A carteira mudou depois desta revisão.'],
  CLOAK_MINIMUM: ['The fresh quote does not meet the scheduled minimum.', 'A cotação atual não atinge o mínimo agendado.'],
  CLOAK_OPERATION_DUPLICATE: ['This exact operation was already started on this device.', 'Esta mesma operação já foi iniciada neste dispositivo.'],
  CLOAK_INPUT_RESERVED: ['Another operation is still using these private notes.', 'Outra operação ainda está usando estas notas privadas.'],
  CLOAK_SWAP_QUOTE_UNAVAILABLE: ['No swap quote is available right now. Nothing was swapped.', 'Nenhuma cotação de swap disponível agora. Nada foi trocado.'],
  CLOAK_SWAP_QUOTE_INVALID: ['The swap quote was not usable. Nothing was swapped.', 'A cotação do swap não pôde ser usada. Nada foi trocado.'],
  CLOAK_SIMILAR_OPERATION_OPEN: ['The same payment is still being confirmed, on this or another device. Wait for its outcome before repeating it.',
    'O mesmo pagamento ainda está em confirmação, neste ou em outro dispositivo. Aguarde o resultado antes de repetir.'],
  CLOAK_WALLET_DEPOSIT_UNSUPPORTED: ['FloFi Wallet cannot sign Cloak deposits yet. Deposit from an external wallet; FloFi Wallet can send, withdraw and swap privately.',
    'A FloFi Wallet ainda não assina depósitos do Cloak. Deposite a partir de uma carteira externa; a FloFi Wallet pode enviar, sacar e trocar de forma privada.'],
  CLOAK_BATCH_LINE_INVALID: ['Each line needs one address and one amount (or set the same amount for everyone).', 'Cada linha precisa de um endereço e um valor (ou defina o mesmo valor para todos).'],
  CLOAK_BATCH_DUPLICATE_RECIPIENT: ['A payee appears twice in this batch.', 'Um destinatário aparece duas vezes neste lote.'],
  CLOAK_BATCH_SIZE_INVALID: ['A batch has between 1 and 50 payees.', 'Um lote tem de 1 a 50 destinatários.'],
  // BUILD-PRIVACY-009 P01: each stage of unlock and recovery says what stopped, without technical detail beyond the code line.
  CLOAK_SIGNATURE_REJECTED: ['The wallet declined the signature. Nothing was unlocked.', 'A carteira recusou a assinatura. Nada foi desbloqueado.'],
  CLOAK_SIGNATURE_FAILED: ['The wallet did not return a signature. Try again.', 'A carteira não devolveu uma assinatura. Tente de novo.'],
  CLOAK_WALLET_RESPONSE_INVALID: ['The wallet returned a signature for a different message. This wallet cannot unlock a Cloak account.',
    'A carteira devolveu uma assinatura de outra mensagem. Esta carteira não consegue desbloquear uma conta Cloak.'],
  CLOAK_SIGNATURE_INVALID: ['The wallet’s signature does not match the account message. This wallet cannot unlock a Cloak account.',
    'A assinatura da carteira não corresponde à mensagem da conta. Esta carteira não consegue desbloquear uma conta Cloak.'],
  CLOAK_SIGNATURE_NONDETERMINISTIC: ['The wallet signed the same message differently twice. Cloak needs a wallet whose signatures repeat; use another wallet.',
    'A carteira assinou a mesma mensagem de formas diferentes. O Cloak precisa de uma carteira com assinaturas repetíveis; use outra carteira.'],
  CLOAK_ACCOUNT_CONTINUITY: ['This wallet now derives a different Cloak account than before on this device. Nothing was changed.',
    'Esta carteira agora gera uma conta Cloak diferente da anterior neste dispositivo. Nada foi alterado.'],
  CLOAK_JOURNAL_UNAVAILABLE: ['The private history could not be opened. Try again.', 'Não foi possível abrir o histórico privado. Tente de novo.'],
  CLOAK_SESSION_CHANGED: ['Your FloFi session changed. Sign in again and unlock.', 'Sua sessão FloFi mudou. Entre de novo e desbloqueie.'],
  CLOAK_RPC_UNAVAILABLE: ['Solana could not be read right now. Your account is unlocked: Refresh to try again.',
    'Não foi possível ler a Solana agora. Sua conta está desbloqueada: atualize para tentar de novo.'],
  CLOAK_TREE_UNAVAILABLE: ['Cloak’s on-chain state could not be read completely. Refresh to try again.', 'O estado do Cloak na rede não pôde ser lido por completo. Atualize para tentar de novo.'],
  CLOAK_RPC_METHOD_REFUSED: ['The Cloak SDK asked for a network read FloFi does not allow. Nothing was sent.', 'O SDK do Cloak pediu uma leitura que o FloFi não permite. Nada foi enviado.'],
  CLOAK_NETWORK_MISMATCH: ['The network answered as something other than Solana Mainnet. Nothing is shown.', 'A rede respondeu como algo diferente da Solana Mainnet. Nada é exibido.'],
  CLOAK_POOL_MISMATCH: ['Cloak’s pools on Solana do not match this version. Nothing is shown.', 'Os pools do Cloak na Solana não correspondem a esta versão. Nada é exibido.'],
  CLOAK_SDK_MISMATCH: ['This Cloak version does not match FloFi’s reviewed one.', 'Esta versão do Cloak não corresponde à revisada pelo FloFi.'],
  CLOAK_INDEX_UNAVAILABLE: ['Cloak’s note index is not answering right now. Refresh to try again.', 'O índice de notas do Cloak não está respondendo agora. Atualize para tentar de novo.'],
  CLOAK_INDEX_UNREACHABLE: ['This browser could not reach Cloak’s note index (offline, or blocked by an extension or network). Refresh to try again.',
    'Este navegador não alcançou o índice de notas do Cloak (sem conexão, ou bloqueado por uma extensão ou rede). Atualize para tentar de novo.'],
  CLOAK_INDEX_INVALID: ['Cloak’s note index sent data that failed verification. Nothing is shown.', 'O índice de notas do Cloak enviou dados que falharam na verificação. Nada é exibido.'],
  CLOAK_INDEX_BEHIND: ['Cloak’s note index is behind what this device already saw. Try again in a minute.', 'O índice de notas do Cloak está atrás do que este dispositivo já viu. Tente de novo em um minuto.'],
  CLOAK_SCAN_TIMEOUT: ['Reading the private balance took too long. Refresh to continue; the next read resumes where this device left off.',
    'A leitura do saldo privado demorou demais. Atualize para continuar; a próxima leitura retoma de onde este dispositivo parou.'],
  CLOAK_SCAN_INTERRUPTED: ['Reading the private balance was interrupted. Refresh to try again.', 'A leitura do saldo privado foi interrompida. Atualize para tentar de novo.'],
  CLOAK_TREE_UNVERIFIED: ['Cloak’s index does not match the on-chain tree yet. Nothing is shown until it does.', 'O índice do Cloak ainda não corresponde à árvore na rede. Nada é exibido até corresponder.'],
  CLOAK_BALANCE_UNVERIFIED: ['A private note failed verification. Nothing is shown.', 'Uma nota privada falhou na verificação. Nada é exibido.'],
  EXECUTION_PAUSED: ['FloFi has paused new operations. Nothing was signed or sent.', 'O FloFi pausou novas operações. Nada foi assinado ou enviado.'],
  EXECUTION_PAUSE_CONFIGURATION_INVALID: ['New operations are unavailable right now. Nothing was signed or sent.', 'Novas operações estão indisponíveis agora. Nada foi assinado ou enviado.'],
  CLOAK_UNAVAILABLE: ['Private operations are unavailable in this session. Sign in again.', 'Operações privadas indisponíveis nesta sessão. Entre de novo.'],
  CLOAK_FEE_UNAVAILABLE: ['Cloak’s current fee could not be read. Nothing was prepared.', 'Não foi possível ler a taxa atual do Cloak. Nada foi preparado.'],
};
/** The stage a code belongs to, for the diagnostic line. Codes only: never values. */
export function failureStage(code: string | null): [string, string] | null {
  if (!code) return null;
  if (/^CLOAK_(SIGNATURE|WALLET_RESPONSE)/.test(code)) return ['Wallet signature', 'Assinatura da carteira'];
  if (/^CLOAK_(STORAGE|JOURNAL|ACCOUNT_CONTINUITY)/.test(code)) return ['This device', 'Este dispositivo'];
  if (/^CLOAK_(RPC|TREE_UNAVAILABLE|NETWORK|POOL|SDK)/.test(code)) return ['Solana network read', 'Leitura da rede Solana'];
  if (/^CLOAK_(INDEX|SCAN)/.test(code)) return ['Cloak note index', 'Índice de notas do Cloak'];
  if (/^CLOAK_(TREE_UNVERIFIED|BALANCE_UNVERIFIED)/.test(code)) return ['Verification', 'Verificação'];
  return null;
}
/** What stopped the last unlock or balance read, with the stage and code for support. Shared by Portfolio and Chat. */
export function CloakFailure({ code, language }: { code: string | null; language: Language }) {
  const pt = language === 'PT', stage = failureStage(code);
  if (!code) return null;
  return <div role="alert">
    <p>{failure(code, pt)}</p>
    {stage && <p className={styles.monoLine}>{pt ? 'Etapa' : 'Stage'} · {stage[pt ? 1 : 0]} · {code}</p>}
  </div>;
}
export function failure(code: string | null, pt: boolean) {
  const known = code ? MESSAGES[code] : undefined;
  return known ? known[pt ? 1 : 0] : pt ? 'Operação privada indisponível.' : 'Private operation unavailable.';
}

export const KIND_LABEL: Record<OperationIntent['kind'], [string, string]> = {
  deposit: ['Deposit into private balance', 'Depositar no saldo privado'], transfer: ['Send privately', 'Enviar de forma privada'],
  withdraw: ['Withdraw to a public address', 'Sacar para um endereço público'], swap: ['Swap private SOL', 'Trocar SOL privado'],
};
export type ComposerSeed = Partial<{ kind: OperationIntent['kind']; asset: PrivacyAsset; amount: string; recipient: string; output: SwapOutput; slippage: string; minimum: string; scheduled: boolean }>;

/** Composer for one operation. Chat passes a parsed intent as `initial`; nothing is prepared until the person asks for Review. */
export function OperationComposer({ language, wallet, initial, beforeSign, onChangeSeed, blocked, onSettled }:
  { language: Language; wallet: string; initial?: ComposerSeed; onChangeSeed?: (seed: CloakSeed) => void; blocked?: boolean; beforeSign?: (ids: string[]) => Promise<void>; onSettled?: (record: OperationRecord) => void }) {
  const pt = language === 'PT', id = useId();
  const [kind, setKind] = useState<OperationIntent['kind']>(initial?.kind ?? 'deposit');
  const [asset, setAsset] = useState<PrivacyAsset>(initial?.asset ?? 'USDC');
  const [amount, setAmount] = useState(initial?.amount ?? ''), [recipient, setRecipient] = useState(initial?.recipient ?? (initial?.kind === 'withdraw' ? wallet : ''));
  const [output, setOutput] = useState<SwapOutput>(initial?.output ?? 'USDC'), [slippage, setSlippage] = useState(initial?.slippage ?? '100');
  const scan = useCloak().scan;
  const [plan, setPlan] = useState<OperationPlan | null>(null), [error, setError] = useState<string | null>(null), [preparing, setPreparing] = useState(false);
  const fields = { kind, asset, amount, recipient, output, slippage };
  const effectiveAsset: PrivacyAsset = kind === 'swap' ? 'SOL' : asset;
  async function prepare() {
    if (blocked) return;
    setError(null); setPlan(null); setPreparing(true);
    try {
      const all = kind === 'withdraw' && /^(max|all|tudo)$/i.test(amount.trim());
      const units = all ? 'max' : kind === 'withdraw' && amount === 'half' && scan ? scan.amounts[asset] / 2n : BigInt(parseTokenAmount(amount.trim().replace(',', '.'), decimalsOf(effectiveAsset)));
      const intent: OperationIntent = kind === 'deposit' ? { kind, asset, amount: units as bigint }
        : kind === 'transfer' ? { kind, asset, amount: units as bigint, recipient }
        : kind === 'withdraw' ? { kind, asset, amount: units, recipient }
        : { kind, amount: units as bigint, output, slippageBps: Number(slippage) };
      const prepared = await prepareCloak(intent);
      if (initial?.minimum && (!prepared.quote || prepared.outputAsset !== initial.output ||
        BigInt(prepared.quote.minOutAmount) < BigInt(parseTokenAmount(initial.minimum, decimalsOf(initial.output!))))) throw new Error('CLOAK_MINIMUM');
      setPlan(prepared);
    } catch (cause) { setError(cause instanceof Error && /^[A-Z_]+$/.test(cause.message) ? cause.message : 'CLOAK_AMOUNT_INVALID'); }
    finally { setPreparing(false); }
  }
  return <div className={styles.panelBody}>
    <form aria-labelledby={id} onSubmit={event => { event.preventDefault(); void prepare(); }}>
      <fieldset disabled={preparing} style={{ border: 0, padding: 0, minWidth: 0 }}>
      <h3 id={id} className={styles.panelTitle}>{pt ? 'Operação privada' : 'Private operation'}</h3>
      <div className={styles.headActions}>
        <label><span className={styles.srOnly}>{pt ? 'Operação' : 'Operation'}</span>
          <select className={styles.select} value={kind} disabled={!!onChangeSeed || !!beforeSign} onChange={event => { setKind(event.target.value as OperationIntent['kind']); setPlan(null); }}>
            {(Object.keys(KIND_LABEL) as OperationIntent['kind'][]).map(value => <option key={value} value={value}>{KIND_LABEL[value][pt ? 1 : 0]}</option>)}
          </select></label>
        {kind !== 'swap' ? <label><span className={styles.srOnly}>{pt ? 'Ativo' : 'Asset'}</span>
          <select className={styles.select} value={asset} onChange={event => { setAsset(event.target.value as PrivacyAsset); setPlan(null); onChangeSeed?.({ ...fields, asset: event.target.value as PrivacyAsset }); }}>
            {ASSETS.map(value => <option key={value}>{value}</option>)}</select></label>
          : <label>{pt ? 'Recebe' : 'Receive'} <select className={styles.select} value={output} onChange={event => { setOutput(event.target.value as SwapOutput); setPlan(null); onChangeSeed?.({ ...fields, output: event.target.value as SwapOutput }); }}>
            <option>USDC</option><option>USDT</option></select></label>}
        <label><span className={styles.srOnly}>{pt ? 'Valor' : 'Amount'}</span>
          <input className={styles.select} inputMode="decimal" autoComplete="off" value={amount} placeholder={kind === 'withdraw' ? pt ? 'Valor ou tudo' : 'Amount or max' : pt ? 'Valor' : 'Amount'}
            onChange={event => { setAmount(event.target.value); setPlan(null); onChangeSeed?.({ ...fields, amount: event.target.value }); }}/> {effectiveAsset}</label>
      </div>
      {(kind === 'transfer' || kind === 'withdraw') && <label className={styles.headActions}>
        <span>{kind === 'transfer' ? pt ? 'Endereço privado (cloak_…)' : 'Private address (cloak_…)' : pt ? 'Endereço público Solana' : 'Public Solana address'}</span>
        <input className={styles.select} autoComplete="off" spellCheck={false} value={recipient} onChange={event => { setRecipient(event.target.value); setPlan(null); onChangeSeed?.({ ...fields, recipient: event.target.value }); }}/></label>}
      {kind === 'swap' && <label className={styles.headActions}><span>{pt ? 'Tolerância de preço (bps)' : 'Price tolerance (bps)'}</span>
        <input className={styles.select} inputMode="numeric" value={slippage} onChange={event => { setSlippage(event.target.value); setPlan(null); onChangeSeed?.({ ...fields, slippage: event.target.value }); }}/></label>}
      <p className={styles.note}>{disclosure(kind, pt)}</p>
      <button type="submit" className={styles.primary} disabled={blocked || preparing || !amount.trim()}>{preparing ? pt ? 'Preparando…' : 'Preparing…' : pt ? 'Revisar' : 'Review'}</button>
      {error && <p role="alert">{failure(error, pt)}</p>}
      </fieldset>
    </form>
    {(!beforeSign || onChangeSeed) && <ScheduleButton expanded={!!initial?.scheduled} seed={{ kind, asset: effectiveAsset, amount, recipient, output, slippage }} language={language}/>}
    {plan && <OperationReview {...beforeSign ? { beforeSign } : {}} plan={plan} language={language} onDone={record => { setPlan(null); onSettled?.(record); }} onCancel={() => setPlan(null)}/>}
  </div>;
}

/** Material privacy facts per operation. They stay visible at composition and at Review. */
export function disclosure(kind: OperationIntent['kind'], pt: boolean) {
  switch (kind) {
    case 'deposit': return pt ? 'Depósito público: o endereço da carteira, o ativo e o valor ficam visíveis on-chain. O saldo resultante fica privado.'
      : 'A public deposit: the wallet address, asset and amount are visible on chain. The resulting balance is private.';
    case 'transfer': return pt ? 'Envio privado entre contas Cloak: valor e destinatário não aparecem on-chain. O destinatário precisa de um endereço cloak_. Um endereço Solana comum não serve.'
      : 'A private send between Cloak accounts: the amount and recipient are not shown on chain. The recipient needs a cloak_ address; an ordinary Solana address cannot receive privately.';
    case 'withdraw': return pt ? 'Saque público: o endereço de destino e o valor recebido ficam visíveis on-chain. A taxa do Cloak sai do valor sacado.'
      : 'A public withdrawal: the destination address and amount received are visible on chain. Cloak’s fee comes out of the amount withdrawn.';
    case 'swap': return pt ? 'SOL privado é vendido via Jupiter pelo relay do Cloak. O USDC/USDT recebido vai para a sua conta pública e fica visível. O troco em SOL continua privado. Se o swap expirar, o valor volta ao saldo privado menos a taxa.'
      : 'Private SOL is sold through Jupiter by Cloak’s relay. The USDC/USDT received goes to your public account and is visible. SOL change stays private. If the swap times out, the amount returns to your private balance net of the fee.';
  }
}

export function OperationReview({ plan, language, onDone, beforeSign, onCancel }: { beforeSign?: (ids: string[]) => Promise<void>; plan: OperationPlan; language: Language; onDone: (record: OperationRecord) => void; onCancel: () => void }) {
  const pt = language === 'PT', title = useId();
  const [stage, setStage] = useState<'review' | 'running' | 'done'>('review'), [step, setStep] = useState(''), [record, setRecord] = useState<OperationRecord | null>(null);
  const [now, setNow] = useState(() => Date.now()), [error, setError] = useState<string | null>(null);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  const expired = now > plan.expiresAt && stage === 'review';
  async function authorize() {
    setStage('running'); setError(null);
    try {
      await beforeSign?.([plan.id]);
      const settled = await executeCloak(plan, (value, detail) => setStep(value + (detail ? ` · ${detail.slice(0, 8)}…` : '')));
      setRecord(settled); setStage('done'); onDone(settled);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'CLOAK_UNAVAILABLE'); setStage('review'); }
  }
  return <section className={styles.panelBody} aria-labelledby={title}>
    <h3 id={title} className={styles.panelTitle}>{pt ? 'Revisão' : 'Review'}</h3>
    <table className={styles.table}><tbody>{reviewRows(plan, language).map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td className={styles.end}>{value}</td></tr>)}</tbody></table>
    <p className={styles.note}>{disclosure(plan.kind, pt)}</p>
    <p className={styles.note}>{plan.kind === 'deposit' ? pt ? 'A carteira assina a transação de depósito e uma mensagem de registro da chave de visualização.'
      : 'The wallet signs the deposit transaction and a viewing-key registration message.' : pt
      ? 'A carteira autentica o pedido no relay do Cloak. No primeiro uso, o Cloak também pode pedir uma assinatura para registrar a chave de visualização no próprio relay.'
      : 'The wallet authenticates the request with Cloak’s relay. On first use Cloak may also ask you to sign a viewing key registration with its relay.'}</p>
    {stage === 'review' && <div className={styles.headActions}>
      <button type="button" className={styles.primary} disabled={expired} onClick={() => void authorize()}>{pt ? 'Autorizar na carteira' : 'Authorize in wallet'}</button>
      <button type="button" className={styles.outline} onClick={onCancel}>{pt ? 'Cancelar' : 'Cancel'}</button>
      <span className={styles.monoLine}>{expired ? pt ? 'Revisão expirada' : 'Review expired' : `${Math.max(0, Math.ceil((plan.expiresAt - now) / 1000))} s`}</span>
    </div>}
    {stage === 'running' && <p role="status">{pt ? 'Executando' : 'Running'} · {step}</p>}
    {record && <p role="status"><span className={styles.pill} data-tone={tone(record.state)}>{stateLabel(record.state, pt)}</span>
      {record.signature && <> · <a className={styles.link} href={`https://solscan.io/tx/${record.signature}`} target="_blank" rel="noopener noreferrer">{record.signature.slice(0, 8)}…</a></>}</p>}
    {error && <p role="alert">{failure(error, pt)}</p>}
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
      [pt ? 'Rota' : 'Route', `Jupiter${plan.quote.route.length ? ` · ${plan.quote.route.join(' → ')}` : ''} · ${pt ? 'impacto' : 'impact'} ${plan.quote.priceImpactPct}%`] as [string, string]] : [],
    [pt ? 'Taxa do Cloak' : 'Cloak fee', `${show(plan.protocolFee, plan.asset, language)} ${plan.asset}`],
    [pt ? 'Taxa da rede (carteira, máx.)' : 'Network fee (wallet, max.)', plan.networkFee === 0n ? pt ? 'Paga pelo relay do Cloak' : 'Paid by Cloak’s relay' : `${show(plan.networkFee, 'SOL', language)} SOL`],
    ...plan.recipient ? [[pt ? 'Destino' : 'Destination', plan.recipient.startsWith('cloak_') ? `${plan.recipient.slice(0, 14)}…${plan.recipient.slice(-6)}` : plan.recipient] as [string, string]] : [],
    ...plan.change > 0n ? [[pt ? 'Troco privado' : 'Private change', `${show(plan.change, plan.asset, language)} ${plan.asset}`] as [string, string]] : [],
    ...plan.publicBalance !== undefined ? [[pt ? 'Saldo público' : 'Public balance', `${show(plan.publicBalance, plan.asset, language)} ${plan.asset}`] as [string, string]] : [],
    [pt ? 'Carteira' : 'Wallet', shortAddress(plan.wallet)],
  ];
}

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
    } catch { setNotice(pt ? 'Aguarde a expiração e a confirmação dos pagamentos. Não repita o lote.' : 'Wait for expiry and settlement. Do not repeat this batch.'); }
  }
  return <div className={styles.panelBody}>
    <h3 className={styles.panelTitle}>{pt ? 'Histórico privado' : 'Private history'}</h3>
    <p role="status">{notice}</p>
    {remaining && <BatchComposer key={remaining.id} language={language} initialLines={remaining.lines} initialAsset={remaining.asset}
      beforeSign={async ids => {
        const account = view.address && cloakAccountFor(view.address);
        if (!account) throw new Error('CLOAK_ACCOUNT_LOCKED');
        await account.journal.claimStep('recovery-' + remaining.id,0,ids);
      }}/>}
    <ul className={styles.positions}>{records.map((record,index) => <li key={record.id} className={styles.monoLine}>
      <span className={styles.pill} data-tone={tone(record.state)}>{stateLabel(record.state, pt)}</span>{' '}
      {record.batchId && records.findIndex(r => r.batchId === record.batchId) === index &&
        <button type="button" className={styles.link} onClick={() => void recover(record.batchId!,record.asset)}>
          {pt ? 'Revisar pagamentos restantes' : 'Review remaining payments'}</button>}
      {KIND_LABEL[record.kind][pt ? 1 : 0]} · {show(record.amount, record.asset, language)} {record.asset}{record.outputAsset ? ` → ${record.outputAsset}` : ''}
      {record.counterparty ? ` · ${record.counterparty.length > 24 ? shortAddress(record.counterparty) : record.counterparty}` : ''}
      {' · '}{new Date(record.createdAt).toLocaleString(pt ? 'pt-BR' : 'en-US')}
      {record.signature && <> · <a className={styles.link} href={`https://solscan.io/tx/${record.signature}`} target="_blank" rel="noopener noreferrer">{record.signature.slice(0, 8)}…</a></>}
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
    const parts = raw.split(/[\s,]+/).filter(Boolean);
    const recipient = parts.find(part => /^(cloak_)?[1-9A-HJ-NP-Za-km-z]{32,120}$/.test(part));
    const amountText = equal.trim() || parts.find(part => /^[0-9]+([.][0-9]+)?$/.test(part));
    if (!recipient || !amountText) throw new Error('CLOAK_BATCH_LINE_INVALID');
    items.push({ recipient, amount: BigInt(parseTokenAmount(amountText.replace(',', '.'), decimals)) });
  }
  return items;
}

export function BatchComposer({ language, initialLines = '', initialAsset = 'USDC', expanded = false, beforeSign, blocked, onChangeSeed, onFinalized, initialEqual = '' }:
  { language: Language; initialLines?: string; initialAsset?: PrivacyAsset; expanded?: boolean; beforeSign?: (ids: string[]) => Promise<void>; blocked?: boolean; onChangeSeed?: (seed: CloakSeed) => void; onFinalized?: () => void; initialEqual?: string }) {
  const pt = language === 'PT', id = useId();
  const [open, setOpen] = useState(expanded || Boolean(initialLines)), [asset, setAsset] = useState<PrivacyAsset>(initialAsset);
  const [lines, setLines] = useState(initialLines), [equal, setEqual] = useState(initialEqual), [batch, setBatch] = useState<BatchPlan | null>(null);
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false), [outcomes, setOutcomes] = useState<(OperationRecord | null)[]>([]);
  const fields = { kind: 'batch' as const, asset, amount: equal, lines };
  if (!open) return <div className={styles.panelBody}><button type="button" className={styles.link} onClick={() => setOpen(true)}>{pt ? 'Pagamentos privados em lote' : 'Private batch payments'}</button></div>;
  async function prepare() {
    if (blocked) return;
    setError(null); setBatch(null); setOutcomes([]); setBusy(true);
    try { setBatch(await prepareCloakBatch(asset, parseBatchLines(lines, equal, decimalsOf(asset)))); }
    catch (cause) { setError(cause instanceof Error && /^[A-Z_]+$/.test(cause.message) ? cause.message : 'CLOAK_BATCH_LINE_INVALID'); }
    finally { setBusy(false); }
  }
  async function run() {
    if (!batch) return;
    setBusy(true); setError(null);
    try { await beforeSign?.(batch.plans.map(plan => plan.id)); const results = await executeCloakBatch(batch, (index, record) => setOutcomes(current => { const next = [...current]; next[index] = record; return next; }));
      setOutcomes(results);
      if (results.length === batch.plans.length && results.every(r => r?.state === 'FINALIZED')) onFinalized?.();
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'CLOAK_UNAVAILABLE'); }
    finally { setBusy(false); }
  }
  const expired = batch !== null && Date.now() > batch.expiresAt;
  return <div className={styles.panelBody}>
    <form aria-labelledby={id} onSubmit={event => { event.preventDefault(); void prepare(); }}>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, minWidth: 0 }}>
      <h3 id={id} className={styles.panelTitle}>{pt ? 'Pagamentos privados em lote' : 'Private batch payments'}</h3>
      <div className={styles.headActions}>
        <label><span className={styles.srOnly}>{pt ? 'Ativo' : 'Asset'}</span>
          <select className={styles.select} value={asset} onChange={event => { setAsset(event.target.value as PrivacyAsset); setBatch(null); onChangeSeed?.({ ...fields, asset: event.target.value as PrivacyAsset }); }}>{ASSETS.map(value => <option key={value}>{value}</option>)}</select></label>
        <label>{pt ? 'Mesmo valor para todos (opcional)' : 'Same amount for everyone (optional)'} <input className={styles.select} inputMode="decimal" value={equal}
          onChange={event => { setEqual(event.target.value); setBatch(null); onChangeSeed?.({ ...fields, amount: event.target.value }); }}/></label>
      </div>
      <label className={styles.headActions}><span>{pt ? 'Um destinatário por linha: endereço cloak_ (privado) ou Solana (público) e valor' : 'One payee per line: a cloak_ (private) or Solana (public) address and an amount'}</span>
        <textarea className={styles.select} rows={4} spellCheck={false} value={lines} onChange={event => { setLines(event.target.value); setBatch(null); onChangeSeed?.({ ...fields, lines: event.target.value }); }}/></label>
      <p className={styles.note}>{pt
        ? 'Cada pagamento é uma operação Cloak separada, com sua própria aprovação na carteira e seu próprio resultado. O lote não é atômico: se um pagamento não for finalizado, os seguintes não começam.'
        : 'Each payment is a separate Cloak operation with its own wallet approval and outcome. The batch is not atomic: if a payment is not finalized, the next ones do not start.'}</p>
      <button type="submit" className={styles.primary} disabled={blocked || busy || !lines.trim()}>{pt ? 'Revisar lote' : 'Review batch'}</button>
      {error && <p role="alert">{failure(error, pt)}</p>}
      </fieldset>
    </form>
    {(!beforeSign || onChangeSeed) && <ScheduleButton seed={{ kind: 'batch', asset, lines, amount: equal }} language={language}/>}
    {batch && <section aria-label={pt ? 'Revisão do lote' : 'Batch review'}>
      <table className={styles.table}><thead><tr><th scope="col">{pt ? 'Destinatário' : 'Payee'}</th><th scope="col">{pt ? 'Tipo' : 'Type'}</th>
        <th scope="col" className={styles.end}>{pt ? 'Recebe' : 'Receives'}</th><th scope="col" className={styles.end}>{pt ? 'Taxa' : 'Fee'}</th><th scope="col">{pt ? 'Estado' : 'Status'}</th></tr></thead>
        <tbody>{batch.plans.map((plan, i) => <tr key={plan.id}>
          <td>{plan.recipient!.startsWith('cloak_') ? `${plan.recipient!.slice(0, 12)}…` : shortAddress(plan.recipient!)}</td>
          <td>{plan.kind === 'transfer' ? pt ? 'Privado' : 'Private' : pt ? 'Público' : 'Public'}</td>
          <td className={styles.end}>{show(plan.amount, batch.asset, language)}</td><td className={styles.end}>{show(plan.protocolFee, batch.asset, language)}</td>
          <td>{outcomes[i] ? <span className={styles.pill} data-tone={tone(outcomes[i]!.state)}>{stateLabel(outcomes[i]!.state, pt)}</span> : busy && outcomes.length === i ? pt ? 'Em execução' : 'Running' : pt ? 'Não iniciado' : 'Not started'}</td>
        </tr>)}</tbody></table>
      <p className={styles.monoLine}>{pt ? 'Principal' : 'Principal'} · {show(batch.principal, batch.asset, language)} {batch.asset} · {pt ? 'Taxas do Cloak' : 'Cloak fees'} · {show(batch.fees, batch.asset, language)} {batch.asset}</p>
      <div className={styles.headActions}>
        <button type="button" className={styles.primary} disabled={busy || expired || outcomes.length > 0} onClick={() => void run()}>{pt ? 'Autorizar pagamentos' : 'Authorize payments'}</button>
        <button type="button" className={styles.outline} disabled={busy} onClick={() => { setBatch(null); setOutcomes([]); }}>{pt ? 'Cancelar' : 'Cancel'}</button>
        {expired && <span className={styles.monoLine}>{pt ? 'Revisão expirada' : 'Review expired'}</span>}
      </div>
    </section>}
  </div>;
}

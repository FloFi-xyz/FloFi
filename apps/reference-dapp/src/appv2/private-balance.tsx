// SPDX-License-Identifier: AGPL-3.0-only
'use client';
// BUILD-PRIVACY-002: the staging-only Cloak balance panel. portfolio.tsx loads this module only in builds whose
// FLOFI_CLOAK_REVISION is set (next.config.ts), so every other build carries none of it or the Cloak SDK.
import { useEffect, useId, useRef, useState } from 'react';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { useProductBootstrap } from '../state/product-bootstrap';
import { useJupiter } from '../state/jupiter-store';
import { useAccountPresence } from '../state/account-presence';
import { compatiblePrivacySession } from '../privacy/vault';
import { subscribeSolanaSession, type SolanaSession } from '../wallet/solana-wallet';
import { exactTokenAmount, shortAddress } from '../domain/wallet-portfolio';
import { WALLET_PROOF_CHANGED } from '../domain/wallet-proof-events';
import styles from './page.module.css';

type Language = 'EN' | 'PT';

type PrivateBalance = Awaited<ReturnType<typeof import('../privacy/recovery').readPrivateBalance>>;

/** Only the local, explicitly authorized scan can populate this table. It never feeds shared portfolio state or totals. */
export function PrivateHoldings({ balance, language }: { balance: PrivateBalance; language: Language }) {
  const pt = language === 'PT';
  return <>
    <div className={styles.tableWrap} role="region" aria-label={pt ? 'Saldo privado' : 'Private balance'} tabIndex={0}>
      <table className={styles.table}>
        <thead><tr><th scope="col">{pt ? 'Ativo' : 'Asset'}</th><th scope="col" className={styles.end}>{pt ? 'Não reservado' : 'Not reserved'}</th>
          <th scope="col" className={styles.end}>{pt ? 'Reservado' : 'Reserved'}</th></tr></thead>
        <tbody>{(['SOL', 'USDC', 'USDT'] as const).map(symbol => {
          const { decimals } = SOLANA_MAINNET_TOKENS[symbol];
          const show = (value: bigint) => typeof value === 'bigint' && value >= 0n ? exactTokenAmount(value.toString(), decimals, language) : pt ? 'Indisponível' : 'Unavailable';
          return <tr key={symbol}><th scope="row">{symbol}</th><td className={styles.end}>{show(balance.amounts[symbol])}</td>
            <td className={styles.end}>{show(balance.reserved[symbol])}</td></tr>;
        })}</tbody>
      </table>
    </div>
    <p className={styles.note}>{pt
      ? 'Notas verificadas no índice do Cloak. O índice pode estar atrasado. A disponibilidade para gastos exige nova verificação.'
      : 'Verified notes from the Cloak index. The index may lag. Spending requires a fresh check.'}</p>
    {balance.pendingCount > 0 && <p className={styles.panelBody}>{pt ? 'Registros pendentes de confirmação' : 'Records awaiting confirmation'} · {balance.pendingCount}</p>}
  </>;
}

export function PrivateBalancePanel({ address, language, revision }: { address: string; language: Language; revision: string }) {
  const { session } = useJupiter();
  const { conversationScope, accountPresence } = useProductBootstrap();
  const { presence } = useAccountPresence(!!conversationScope && accountPresence?.signedIn === true, accountPresence);
  if (!presence?.signedIn || !conversationScope || !session || session.account.address !== address || !compatiblePrivacySession(session)) return null;
  return <PrivateRead key={conversationScope + address} session={session} scope={conversationScope} revision={revision} language={language}/>;
}

/** The widened connect-src applies only to documents first loaded at these paths (proxy.ts). A client-side move keeps the first policy. */
export function cloakReadsAllowed(documentUrl: string | undefined): boolean {
  try { return documentUrl !== undefined && ['/app', '/app/dashboard'].includes(new URL(documentUrl).pathname); } catch { return false; }
}

type Read = 'loading' | 'failed' | 'storage' | 'hidden' | PrivateBalance;
const VISIBLE_MS = 60_000;

function PrivateRead({ session, scope, revision, language }: { session: SolanaSession; scope: string; revision: string; language: Language }) {
  const pt = language === 'PT', title = useId();
  const [read, setRead] = useState<{ session: SolanaSession; value: Read } | null>(null);
  const [documentReady] = useState(() => cloakReadsAllowed((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.name));
  const active = useRef<AbortController | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const value = read?.session === session ? read.value : null;
  const hide = () => {
    active.current?.abort(); active.current = null;
    setRead(current => current && typeof current.value === 'object' ? { session: current.session, value: 'hidden' } : null);
  };
  useEffect(() => {
    const stop = subscribeSolanaSession(session, hide);
    const events = session.wallet.features['standard:events'] as { on(event: 'change', callback: () => void): (() => void) | undefined };
    const stopChanges = events.on('change', hide);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', hide);
    window.addEventListener(WALLET_PROOF_CHANGED, hide);
    return () => {
      active.current?.abort(); active.current = null;
      stop(); if (typeof stopChanges === 'function') stopChanges();
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener(WALLET_PROOF_CHANGED, hide);
    };
  }, [session]);
  async function reveal() {
    if (active.current || document.hidden) return;
    if (!compatiblePrivacySession(session)) { setRead({ session, value: 'failed' }); return; }
    const controller = new AbortController();
    active.current = controller;
    setRead({ session, value: 'loading' });
    try {
      if (!window.isSecureContext || !window.indexedDB || typeof navigator.storage?.persisted !== 'function') throw new Error('CLOAK_STORAGE_UNAVAILABLE');
      // Checked here as well so a refused persistence request gets its own message. No wallet prompt has happened yet.
      if (!await navigator.storage.persisted() && !await navigator.storage.persist()) {
        if (!controller.signal.aborted) { active.current = null; setRead({ session, value: 'storage' }); }
        return;
      }
      if (controller.signal.aborted) return;
      const { readPrivateBalance } = await import('../privacy/recovery');
      if (controller.signal.aborted) return;
      // readPrivateBalance bounds the whole read itself. The visibility timer starts only once values are shown.
      const balance = await readPrivateBalance(session, scope, controller.signal);
      if (controller.signal.aborted) return;
      if (document.hidden || !compatiblePrivacySession(session)) { hide(); return; }
      const timer = window.setTimeout(() => {
        if (button.current && document.activeElement && button.current.closest('section')?.contains(document.activeElement)) button.current.focus();
        hide();
      }, VISIBLE_MS);
      controller.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
      setRead({ session, value: balance });
    } catch {
      if (controller.signal.aborted) return;
      controller.abort(); active.current = null;
      setRead({ session, value: 'failed' });
    }
  }
  const visible = value !== null && typeof value === 'object';
  const status = value === 'loading' ? pt ? 'Consultando saldo privado…' : 'Reading private balance…'
    : visible ? pt ? 'Saldo privado exibido.' : 'Private balance shown.'
    : value === 'hidden' ? pt ? 'Saldo privado ocultado.' : 'Private balance hidden.' : '';
  return <section className={styles.panel} aria-labelledby={title}>
    <div className={styles.panelHead}>
      <h2 className={styles.panelTitle} id={title}>{pt ? 'Saldo privado' : 'Private balance'} · Cloak</h2>
      <span className={styles.monoLine}>Solana · {shortAddress(session.account.address)}</span>
    </div>
    <div className={styles.panelBody}>
      <p className={styles.note}>{pt ? 'O saldo privado não entra no total público da carteira.' : 'The public wallet total excludes private balances.'}</p>
      {!visible && <p className={styles.note}>{!documentReady ? pt
        ? 'Recarregue esta página para consultar o saldo privado.'
        : 'Reload this page to read your private balance.' : pt
        ? 'Assine a mesma mensagem duas vezes para desbloquear a chave de gastos do Cloak neste dispositivo e consultar o saldo. Nenhum fundo será movimentado. Nunca compartilhe essas assinaturas.'
        : 'Sign the same message twice to unlock your Cloak spending key on this device and read your balance. No funds will move. Never share these signatures.'}</p>}
      <div className={styles.headActions}>
        {!documentReady
          ? <button type="button" className={styles.outline} onClick={() => window.location.reload()}>{pt ? 'Recarregar página' : 'Reload page'}</button>
          : visible || value === 'loading'
          // The second click of a double-click on "View" must not cancel the read it just started.
          ? <button type="button" ref={button} className={styles.outline} onClick={event => { if (event.detail <= 1) hide(); }}>{visible ? pt ? 'Ocultar saldo' : 'Hide balance' : pt ? 'Cancelar' : 'Cancel'}</button>
          : <button type="button" ref={button} className={styles.outline} onClick={reveal}>{pt ? 'Consultar saldo privado' : 'View private balance'}</button>}
        <a className={styles.link} href={`https://github.com/FloFi-xyz/FloFi/tree/${revision}`} target="_blank" rel="noopener noreferrer">{pt ? 'Código-fonte' : 'Source code'}</a>
        <a className={styles.link} href={`https://github.com/FloFi-xyz/FloFi/blob/${revision}/THIRD_PARTY_NOTICES.md`} target="_blank" rel="noopener noreferrer">{pt ? 'Licenças' : 'Licenses'}</a>
      </div>
      <p role="status" className={styles.note}>{status}</p>
      {value === 'failed' && <p role="alert">{pt ? 'Saldo privado indisponível.' : 'Private balance unavailable.'}</p>}
      {value === 'storage' && <p role="alert">{pt
        ? 'Este navegador não permitiu armazenamento persistente para o FloFi, necessário para o saldo privado. Nenhuma assinatura foi solicitada.'
        : 'This browser did not allow persistent storage for FloFi, which the private balance needs. No signature was requested.'}</p>}
    </div>
    {visible && <PrivateHoldings balance={value} language={language}/>}
  </section>;
}

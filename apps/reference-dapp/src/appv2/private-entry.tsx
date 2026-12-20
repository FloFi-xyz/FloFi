// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import { useJupiter } from '../state/jupiter-store';
import { cloakAccountFor, lockCloak, useCloak } from '../privacy/holder';
import { usePrivateOperationRunning } from '../privacy/activity';
import { enterPrivateMode } from './canvas-state';
import { CloakAccessGuide, CloakFailure, documentReady, PrivateHoldings, UnlockButton, useCloakAccess, useCloakEligibility } from './private-balance';
import { Icon, paths } from './icons';
import styles from './private-entry.module.css';
import home from './start.module.css';

export default function PrivateEntry({ canvas }: { canvas?: boolean }) {
  const { t: tr, language } = useLocale(), pt = language === 'PT';
  const address = useJupiter().session?.account.address ?? null;
  const eligible = useCloakEligibility(address), access = useCloakAccess(address), view = useCloak();
  const [shown, show] = useState(false), [requested, request] = useState<string | null>(null);
  const description = useId(), busy = view.status === 'unlocking';
  const disclosure = pt ? 'Assine a mesma mensagem duas vezes só no FloFi. As assinaturas dão acesso à conta privada. Nenhum fundo será movimentado.'
    : 'Sign the same message twice only on FloFi. These signatures grant access to your private account. No funds move.';
  const identity = address && eligible ? eligible.scope + ':' + address : null;
  // A connected wallet alone never triggers signing. Only finish the request made for this exact account.
  useEffect(() => {
    if (!requested) return;
    if (identity !== requested || view.status === 'failed' || view.status === 'locked') { request(null); return; }
    const account = address && cloakAccountFor(address);
    if (!account || account.expired.aborted || access !== 'UNLOCKED') return;
    request(null);
    enterPrivateMode(account.expired);
  }, [requested, identity, view.status, access, address]);
  function start() {
    show(true);
    if (!eligible || !identity || busy || !documentReady()) return;
    request(identity);
    if (access !== 'UNLOCKED') void eligible.unlock(new AbortController().signal);
  }
  return <div className={canvas ? styles.access : styles.home} data-private-access="">
    <button type="button" className={styles.icon} data-tour={canvas ? 'private' : undefined} data-private-entry=""
      disabled={busy} aria-label={tr('Private mode')} aria-describedby={description} title={tr('Private mode') + ' · ' + disclosure} onClick={start}>
      <Icon size={20}>{paths.ghost}</Icon>
    </button>
    {eligible && access === 'LOCKED' && !shown && <span className={styles.caption}>{pt ? 'Duas assinaturas no FloFi dão acesso privado. Sem transação.' : 'Two signatures grant private access. Sign only on FloFi. No transaction.'}</span>}
    <span id={description} className={styles.hint}>{disclosure}</span>
    {shown && <div className={styles.notice}>
      {!eligible ? <CloakAccessGuide state={access} language={language}/>
        : busy || !documentReady() ? <><p>{disclosure}</p><UnlockButton language={language} unlock={eligible.unlock}/></>
        : view.status === 'failed' ? <CloakFailure code={view.code} language={language}/>
        : <button type="button" onClick={start}>{pt ? 'Desbloquear conta privada' : 'Unlock private account'}</button>}
      {!busy && <button type="button" aria-label={pt ? 'Fechar' : 'Close'} onClick={() => show(false)}><Icon size={16}>{paths.close}</Icon></button>}
    </div>}
  </div>;
}

/** Separate input memory. Only the local Cloak turn handler ever receives this text. */
export function PrivateChat({ children, ask, disabled, empty }: {
  children: ReactNode; ask(text: string): 'balance' | 'draft' | 'unknown'; disabled: boolean; empty: boolean;
}) {
  const { t: tr, language } = useLocale(), pt = language === 'PT', view = useCloak();
  const [input, write] = useState(''), [answer, setAnswer] = useState('');
  const running = usePrivateOperationRunning();
  const examples = ['Deposit 5 USDC', 'How much SOL do I have?', 'Withdraw 50%'].map(key => tr(key));
  function submit() {
    const text = input.trim();
    if (!text || disabled || running) return;
    if (/^(?:exit|sair|leave)(?: private mode| do modo privado)?[.!]?$/i.test(text)) { lockCloak(); return; }
    setAnswer(ask(text));
    write('');
  }
  return <div className={`${styles.chat} ph-no-capture`} onKeyDown={event => event.stopPropagation()}>
    <div className={home.column}>
      {empty && <div className={home.heading}>
        <h1 className={home.title}>{tr('What do you want to do privately?')}</h1>
        <p className={home.lede}>{pt ? 'Pedidos interpretados neste dispositivo. Depósitos, saques e trocas são públicos na Solana.'
          : 'Chat is interpreted on this device. Deposits, withdrawals and swaps are public on Solana.'}</p>
      </div>}
      <form className={home.composer} onSubmit={event => { event.preventDefault(); submit(); }}>
        <textarea data-private-chat="" className={home.field} aria-label={tr('Describe the operation')} autoComplete="off" spellCheck={false}
          placeholder={examples[0]} rows={2} maxLength={1024} value={input} onChange={event => write(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault(); if (!event.repeat) submit();
          }}/>
        <div className={home.toolbar}>
          <button type="button" className={home.chip} disabled={disabled || running} onClick={lockCloak}>{tr('Exit private mode')}</button>
          <button type="submit" className={home.send} disabled={!input.trim() || disabled || running} aria-label={tr('Send')}><Icon>{paths.send}</Icon></button>
        </div>
      </form>
      {empty && <div className={home.chips}>{examples.map(text => <button key={text} className={home.chip} type="button" onClick={() => write(text)}>{text}</button>)}</div>}
      <div role="log" aria-label={tr('Conversation')}>
        {answer === 'unknown' && <p role="status">{pt ? 'O pedido não alterou o rascunho privado. Nenhuma operação pública foi criada.' : 'That did not change the private draft. No public action was created.'}</p>}
        {answer === 'balance' && (view.scan ? <PrivateHoldings balance={view.scan} language={language}/> : view.status === 'refreshing' && <p role="status">{pt ? 'Verificando seu saldo privado…' : 'Checking your private balance…'}</p>)}
        {children}
      </div>
    </div>
  </div>;
}

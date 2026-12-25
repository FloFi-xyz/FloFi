// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import { useJupiter } from '../state/jupiter-store';
import { cloakAccountFor, lockCloak, preloadCloak, useCloak } from '../privacy/holder';
import { PrivateWalletAccess } from './private-deposit-wallet';
import type { SolanaSession } from '../wallet/solana-wallet';
import { usePrivateOperationRunning } from '../privacy/activity';
import type { PrivateQuestion } from '../domain/cloak-intent';
import { enterPrivateMode, openCanvas, usePrivateMode } from './canvas-state';
import { CloakAccessGuide, CloakFailure, documentReady, PrivateHoldings, UnlockButton, useCloakAccess, useCloakEligibility } from './private-balance';
import { Icon, paths } from './icons';
import styles from './private-entry.module.css';
import home from './start.module.css';

/** Leaving private mode from its ghost returns the keyboard to the public ghost that replaces it. */
let returnFocus = false;
export default function PrivateEntry({ canvas, header }: { canvas?: boolean; header?: boolean }) {
  const { t: tr, language } = useLocale(), pt = language === 'PT';
  const { session } = useJupiter(), address = session?.account.address ?? null;
  const eligible = useCloakEligibility(address), access = useCloakAccess(address), view = useCloak();
  const active = usePrivateMode(), running = usePrivateOperationRunning();
  const [shown, show] = useState(false), [requested, request] = useState<string | null>(null);
  const [checking, check] = useState<{ scope: string; session: SolanaSession } | null>(null);
  // A sign-in completed in place re-reads account presence, so eligibility is briefly unknown. Only a different
  // wallet session or a known different account is a change; the server still binds every step to `checking.scope`.
  const changed = checking && (checking.session !== session || eligible !== null && checking.scope !== eligible.scope);
  function close() { check(null); show(false); button.current?.focus(); }
  const busy = view.status === 'unlocking', button = useRef<HTMLButtonElement>(null), panel = useId();
  // BUILD-FLOFI-PRODUCT-FIX-009 (P05): what the ghost says in its own short line while FloFi or the wallet is answering; the panel is closed meanwhile.
  const [answering, setAnswering] = useState<string | null>(null);
  const onWait = useCallback((words: string | null) => {
    if (words && button.current?.parentElement?.contains(document.activeElement)) button.current.focus({ preventScroll: true });
    setAnswering(words);
  }, []);
  const identity = address && eligible ? eligible.scope + ':' + address : null;
  // A connected wallet alone never triggers signing. Only finish the request made for this exact account.
  useEffect(() => {
    if (!requested) return;
    if (identity !== requested || view.status === 'failed' || view.status === 'locked') { request(null); return; }
    const account = address && cloakAccountFor(address);
    if (!account || account.expired.aborted || access !== 'UNLOCKED') return;
    request(null); show(false);
    enterPrivateMode(account.expired);
  }, [requested, identity, view.status, access, address]);
  // BUILD-FLOFI-PRODUCT-EVOLUTION-001 (P10): once this account could enter, its unlock code loads while the page is idle (code only, nothing signs).
  const offered = Boolean(identity) && !active;
  useEffect(() => {
    if (!offered) return;
    const idle = window.requestIdleCallback ? window.requestIdleCallback(preloadCloak, { timeout: 2_000 }) : window.setTimeout(preloadCloak, 200);
    return () => { if (window.cancelIdleCallback) window.cancelIdleCallback(idle); else window.clearTimeout(idle); };
  }, [offered]);
  useEffect(() => {
    if (!returnFocus || active || canvas) return;
    returnFocus = false;
    button.current?.focus({ preventScroll: true });
  }, [active, canvas]);
  function toggle() {
    if (active) { if (!running) { returnFocus = true; lockCloak(); } return; }
    if (busy) return;
    if (!eligible || !identity || !documentReady()) { if (shown) close(); else show(true); return; }
    if (checking) { close(); return; }
    show(true);
    if (session) check({ scope: eligible.scope, session });
  }
  function unlock() {
    if (!identity || !eligible || changed || !checking) return;
    // The panel goes: whoever was using it by keyboard is back on the ghost, which now says to confirm in the wallet.
    if (button.current?.parentElement?.contains(document.activeElement)) button.current.focus({ preventScroll: true });
    check(null);
    request(identity);
    if (access !== 'UNLOCKED') void eligible.unlock(new AbortController().signal);
  }
  // Only what the wallet prompt cannot show is noted here; while it is open nothing else is drawn.
  const reason = !shown || active || busy ? null : changed ? 'changed' : checking ? 'verify' : !eligible ? 'guide' : !documentReady() ? 'reload' : view.status === 'failed' ? 'failed' : null;
  // A step completed from the note (a wallet connected) closes it: the next press of the ghost asks the wallet, nothing asks by itself.
  useEffect(() => { if (shown && !reason && !busy && !requested) show(false); }, [shown, reason, busy, requested]);
  const note = reason === 'changed' ? <p role="alert">{pt ? 'A conta ou carteira mudou. Abra o modo privado novamente.' : 'Account or wallet changed. Open private mode again.'}</p>
    : reason === 'verify' && checking ? <PrivateWalletAccess scope={checking.scope} session={checking.session} language={language} onReady={unlock} onWait={onWait}/>
    : reason === 'guide' ? <CloakAccessGuide state={access} language={language}/>
    : reason === 'reload' && eligible ? <div><UnlockButton language={language} unlock={eligible.unlock}/></div>
    : reason === 'failed' ? <CloakFailure code={view.code} language={language}/> : null;
  const label = active ? tr('Exit private mode') : tr('Private mode by Cloak');
  // Waiting for the wallet the ghost keeps its focus (aria-disabled, never disabled) and states, in one short line, where to sign.
  // BUILD-FLOFI-PRODUCT-POLISH-006 (P02): the one short line while the wallet confirms the private account (the signed message is unchanged).
  const waiting = busy ? pt ? 'Confirme carteira privada' : 'Confirm private wallet' : reason === 'verify' ? answering : null;
  return <div className={canvas ? styles.access : header ? styles.header : styles.access} data-private-access=""
    onKeyDown={event => { if (event.key === 'Escape' && note) { event.stopPropagation(); close(); } }}>
    <button ref={button} type="button" className={`${styles.icon} ${styles.ghost}`} data-tour={canvas ? 'private' : undefined} data-private-entry="" data-active={active || undefined}
      aria-expanded={active ? undefined : Boolean(note) && !waiting} aria-controls={note && !waiting ? panel : undefined}
      aria-busy={Boolean(waiting) || undefined} aria-disabled={Boolean(waiting) || active && running || undefined} aria-label={label} onClick={() => { if (!waiting && !(active && running)) toggle(); }}>
      <Icon size={20}>{paths.ghost}</Icon>
    </button>
    {(!note || waiting) && <span className={styles.tip} data-shown={Boolean(waiting) || undefined} aria-hidden="true">{waiting ?? label}</span>}
    <span className={styles.srOnly} role="status">{waiting ?? ''}</span>
    {/* BUILD-FLOFI-PRODUCT-FIX-009 (P06): what private mode needs, under its own name: the title and Close on one line, the reason and its step below. */}
    {note && <div id={panel} hidden={Boolean(waiting)} role="group" aria-labelledby={`${panel}-title`} className={`${styles.notice} ph-no-capture`} data-private-panel="">
      <div className={styles.noticeHead}>
        <p id={`${panel}-title`} className={styles.noticeTitle}>{tr('Private mode')}</p>
        <button type="button" className={styles.noticeClose} aria-label={pt ? 'Fechar' : 'Close'} onClick={close}><Icon size={16} stroke={1.9}>{paths.close}</Icon></button>
      </div>
      <div className={styles.noticeBody}>{note}</div>
    </div>}
  </div>;
}

/** What the private Chat answered: fixed words only, read on this device. Kept in memory with the draft and dropped when the account locks. */
export type PrivateReply = { readonly kind: 'balance' } | { readonly kind: 'unknown' } | { readonly kind: 'secret' } | { readonly kind: 'question'; readonly question: PrivateQuestion }
  | { readonly kind: 'draft'; readonly step: number; readonly label: string; readonly added: boolean; readonly recipient: boolean; /** The amount was said in dollars. */ readonly quantity: boolean };
export type PrivateMessage = { readonly id: number; readonly you?: string; readonly withheld?: boolean; readonly reply?: PrivateReply };

const QUESTIONS: Record<PrivateQuestion, readonly [string, string]> = {
  operation: ['Which operation: deposit, private transfer, withdrawal or swap?', 'Qual operação: depósito, transferência privada, saque ou troca?'],
  asset: ['Which asset: SOL, USDC, USDT or BRS?', 'De qual ativo: SOL, USDC, USDT ou BRS?'],
  share: ['Use 25%, 50%, 75% or 100%, or enter an exact amount.', 'Use 25%, 50%, 75% ou 100%, ou informe um valor exato.'],
  batch: ['Batch payments and payroll have no percentage shortcuts. Enter each amount.', 'Pagamentos em lote e folha não têm atalhos de porcentagem. Informe cada valor.'],
  'swap-source': ['A private swap sells SOL. Say how much of your SOL to swap.', 'A troca privada vende SOL. Diga quanto do seu SOL trocar.'],
};
function replyText(reply: PrivateReply, pt: boolean): string {
  if (reply.kind === 'question') return QUESTIONS[reply.question][pt ? 1 : 0];
  if (reply.kind === 'unknown') return pt ? 'O pedido não alterou o rascunho privado. Nenhuma operação pública foi criada.' : 'That did not change the private draft. No public action was created.';
  if (reply.kind === 'balance') return pt ? 'Saldo privado consultado.' : 'Private balance checked.';
  if (reply.kind === 'secret') return pt ? 'Isso parece uma chave ou frase de recuperação. Não foi guardado nem usado. Nunca compartilhe isso.'
    : 'That looks like a key or recovery phrase. It was not kept or used. Never share it.';
  const step = pt ? `Etapa ${reply.step} ${reply.added ? 'adicionada' : 'atualizada'}: ${reply.label}.` : `Step ${reply.step} ${reply.added ? 'added' : 'updated'}: ${reply.label}.`;
  return step + (reply.quantity ? pt ? ' Informe a quantidade do ativo no cartão.' : ' Enter the amount of the asset on the card.' : '') + (reply.recipient ? pt ? ' Informe o destinatário no cartão.' : ' Enter the recipient on the card.' : '') +
    (pt ? ' Nada é enviado sem a sua revisão e assinatura.' : ' Nothing is sent without your review and signature.');
}

function fitHeight(element: HTMLTextAreaElement | null) {
  if (!element) return;
  element.style.height = 'auto';
  element.style.height = `${element.scrollHeight}px`;
}

/**
 * BUILD-FLOFI-PRIVATE-EXPERIENCE-002 (P05, P07, P08): the private Chat in the public Chat's own layouts. With nothing asked yet and no Canvas, it
 * is the start of a conversation (`start.module.css`): title, the growing field, and "Build on the canvas" under it. Otherwise it is the
 * conversation panel (`.copilot` in `editor.module.css`): the messages scroll above, the composer stays at the bottom, beside the Canvas too.
 * Separate input memory: only the local Cloak turn handler ever receives this text, and nothing is stored.
 */
export function PrivateChat({ children, messages, send, disabled, landing }: {
  children: ReactNode; messages: readonly PrivateMessage[]; send(text: string): void; disabled: boolean; landing: boolean;
}) {
  const { t: tr, language } = useLocale(), pt = language === 'PT', view = useCloak();
  const [input, write] = useState('');
  const running = usePrivateOperationRunning(), blocked = disabled || running;
  const field = useRef<HTMLTextAreaElement>(null), line = useRef<HTMLInputElement>(null), log = useRef<HTMLDivElement>(null), refocus = useRef(false);
  const fieldId = useId();
  const lastBalance = messages.findLastIndex(message => message.reply?.kind === 'balance');
  function submit() {
    const text = input.trim();
    if (!text || blocked) return;
    if (/^(?:exit|sair|leave)(?: private mode| do modo privado)?[.!]?$/i.test(text)) { lockCloak(); return; }
    refocus.current = document.activeElement === field.current || document.activeElement === line.current;
    send(text);
    write('');
  }
  const onSubmit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); submit(); };
  const onEnter = (event: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault(); if (!event.repeat) submit();
  };
  useLayoutEffect(() => { fitHeight(field.current); }, [input, landing]);
  // The first request moves the composer from the start screen to the bottom of the conversation: the cursor goes with it.
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    (landing ? field.current : line.current)?.focus({ preventScroll: true });
  }, [landing, messages.length]);
  // Entering private mode moves the keyboard from the public ghost, now gone, to the private composer.
  useEffect(() => {
    // Not on touch screens, where focusing would open the on-screen keyboard unasked.
    if (document.activeElement && document.activeElement !== document.body || !matchMedia('(pointer: fine)').matches) return;
    (field.current ?? line.current)?.focus({ preventScroll: true });
  }, []);
  // The latest answer, and the draft's cards after it, are brought into view.
  useLayoutEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [messages.length]);

  if (landing) return <div className={`${styles.landing} ph-no-capture`} onKeyDown={event => event.stopPropagation()}>
    <div className={home.root} data-ready="">
      <div className={home.column}>
        <div className={home.heading}>
          <h2 id={`${fieldId}-title`} className={home.title}>{tr('What do you want to do privately?')}</h2>
          <p className={home.lede}>{pt ? 'Pedidos interpretados neste dispositivo. Depósitos, saques e trocas são públicos na Solana.'
            : 'Chat is interpreted on this device. Deposits, withdrawals and swaps are public on Solana.'}</p>
        </div>
        <form className={home.composer} onSubmit={onSubmit}>
          <label className={home.srOnly} htmlFor={fieldId}>{tr('Describe the operation')}</label>
          <textarea ref={field} id={fieldId} data-private-chat="" className={home.field} autoComplete="off" spellCheck={false} placeholder={tr('Deposit 5 USDC into my private wallet')}
            rows={2} maxLength={1024} value={input} onChange={event => { fitHeight(event.target); write(event.target.value); }} onKeyDown={onEnter}/>
          <div className={home.toolbar}>
            <div className={home.tools}/>
            <button type="submit" className={home.send} disabled={!input.trim() || blocked} aria-label={tr('Send')}><Icon stroke={2}>{paths.send}</Icon></button>
          </div>
        </form>
        <div className={home.shortcuts}>
          {/* BUILD-FLOFI-SOLANA-PRIVACY-001 (P05): only "Build on the canvas" under the composer, where the public start screen has its shortcuts. */}
          <div className={home.chips}>
            <button type="button" className={home.chipDashed} disabled={running} onClick={() => {
              openCanvas(); requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-canvas-close]')?.focus({ preventScroll: true }));
            }}>{tr('Build on the canvas')}</button>
          </div>
        </div>
        {/* Notes the account needs before anything is asked (a failed balance read and its Refresh, session-linked reads). */}
        {children}
      </div>
    </div>
  </div>;

  return <aside className="copilot panel ph-no-capture" aria-label={tr('Private mode')} onKeyDown={event => event.stopPropagation()}>
    <div ref={log} className="chat-messages" role="log" aria-live="polite" aria-label={tr('Conversation')}>
      {messages.map((message, index) => message.you !== undefined || message.withheld
        ? <div key={message.id} className="chat-row chat-row-you"><div className="message you"><p>{message.withheld ? pt ? 'Mensagem não exibida.' : 'Message withheld.' : message.you}</p></div></div>
        : message.reply && <div key={message.id} className="chat-row chat-row-flofi"><div className="message system flofi">
          {message.reply.kind === 'balance' && index === lastBalance
            ? view.scan ? <PrivateHoldings balance={view.scan} language={language}/> : <p role="status">{view.status === 'refreshing' ? pt ? 'Verificando seu saldo privado…' : 'Checking your private balance…' : replyText(message.reply, pt)}</p>
            : <p>{replyText(message.reply, pt)}</p>}
        </div></div>)}
      {children}
    </div>
    <form className="chat-form" onSubmit={onSubmit}>
      <label htmlFor={fieldId} className="sr-only">{tr('Describe the operation')}</label>
      <div className="chat-input">
        <input ref={line} id={fieldId} data-private-chat="" value={input} onChange={event => write(event.target.value)} onKeyDown={onEnter}
          placeholder={tr('Deposit 5 USDC into my private wallet')} maxLength={1024} autoComplete="off" spellCheck={false} enterKeyHint="send"/>
        <button type="submit" className="chat-send" aria-label={tr('Send')} title={tr('Send')} data-ready={Boolean(input.trim()) && !blocked || undefined}
          disabled={!input.trim() || blocked}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>
        </button>
      </div>
    </form>
  </aside>;
}

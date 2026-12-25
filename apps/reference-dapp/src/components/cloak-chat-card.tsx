// SPDX-License-Identifier: AGPL-3.0-only
'use client';
// BUILD-PRIVACY-004 C01/C02: a Cloak operation inside the chat, end to end without Canvas. It is the Portfolio's own composer, Review
// and holdings, on the same unlocked account. copilot-panel.tsx loads this module only where FLOFI_CLOAK_REVISION is compiled in.
import { PrivateSteps } from './cloak-workflow';
import { useJupiter } from '../state/jupiter-store';
import { useCloak } from '../privacy/holder';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePrivateOperationRunning } from '../privacy/activity';
import picker from '../appv2/asset-picker.module.css';
import styles from '../appv2/page.module.css';
import { copilotAgent } from '../app/copilot-action';
import { privateAgentQuestion, type CloakSeed } from '../domain/cloak-intent';
import { BatchComposer, CloakAccessGuide, CloakFailure, OperationComposer, PrivateHoldings, UnlockButton, disclosure, useCloakAccess, useCloakEligibility } from '../appv2/private-balance';
import { lockCloak, refreshCloak } from '../privacy/holder';

/**
 * Each time the browser would close a modal dialog (Escape, Android's back gesture) and no window above `element` takes the key: its close watchers where it has
 * them, and Escape alone elsewhere. The asset selector inside is a dialog of its own, and FloFi Wallet's window prevents the key it handles.
 */
function onCloseRequest(element: HTMLDialogElement, ask: () => void): () => void {
  const Watcher = (window as { CloseWatcher?: new () => EventTarget & { destroy(): void } }).CloseWatcher;
  if (Watcher) {
    let watcher = new Watcher();
    // One watcher serves one request: the next is ready before this one is answered.
    const answer = () => { watcher = new Watcher(); watcher.addEventListener('close', answer); ask(); };
    watcher.addEventListener('close', answer);
    return () => watcher.destroy();
  }
  const escape = (event: KeyboardEvent) => {
    const target = event.target as Element | null, here = target === document.body ? !element.querySelector('dialog[open]') : target?.closest('dialog') === element;
    if (event.key === 'Escape' && here) setTimeout(() => { if (!event.defaultPrevented) ask(); });
  };
  document.addEventListener('keydown', escape, true);
  return () => document.removeEventListener('keydown', escape, true);
}

// The public Send node remains unchanged. Only the supported symbol enters the local card, and the public editor is inert meanwhile.
// BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): a native modal covers FloFi Wallet's own window, which Privy draws in the page: from this card nothing could be
// confirmed with it. The card is a non-modal dialog that keeps what a modal gives: its backdrop, the app behind inert, the focus inside and then given back.
export function PrivateTransferDialog({ host, asset, language, close }: {
  host: HTMLElement; asset: NonNullable<CloakSeed['asset']>; language: 'EN' | 'PT'; close(): void;
}) {
  const pt = language === 'PT', dialog = useRef<HTMLDialogElement>(null), layer = useRef<HTMLDivElement>(null), running = usePrivateOperationRunning();
  const title = pt ? 'Enviar de forma privada' : 'Send privately', leave = useRef(() => {});
  leave.current = () => { if (!running) close(); };
  useLayoutEffect(() => {
    const element = dialog.current!, opener = document.activeElement;
    element.show();
    // Only what this card made inert is given back: the shell keeps parts of the app inert for its own reasons.
    const behind = [...host.children].filter((child): child is HTMLElement => child instanceof HTMLElement && child !== layer.current && !child.inert);
    for (const child of behind) child.inert = true;
    const stop = onCloseRequest(element, () => leave.current());
    // With the focus nowhere (FloFi Wallet's window just closed, or the dim was pressed) the editor behind still hears the page's keys, Delete and Escape included.
    // They stop here, except while a window outside the app is open over the card: FloFi Wallet's hears them the same way.
    const quiet = (event: KeyboardEvent) => {
      if (event.target === document.body && ![...document.querySelectorAll('[role="dialog"]')].some(other => !host.contains(other))) event.stopPropagation();
    };
    document.addEventListener('keydown', quiet, true);
    return () => {
      stop();
      document.removeEventListener('keydown', quiet, true);
      for (const child of behind) child.inert = false;
      element.close();
      if (document.activeElement === document.body && opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [host]);
  return createPortal(<div ref={layer} className={picker.overApp}><dialog data-appv2-layer="" ref={dialog} aria-modal="true" aria-label={title} className={picker.localDialog}
    onKeyDown={event => event.stopPropagation()}>
    <h2 className={styles.panelTitle}>{title}</h2>
    <p className={styles.note}>{pt
      ? 'Este envio usa seu saldo privado. O cartão público permanece no fluxo e pode ser executado separadamente. Remova-o se quiser apenas o envio privado.'
      : 'This send uses your private balance. The public card remains in the workflow and can run separately. Remove it if you only want the private send.'}</p>
    <CloakChatCard seed={{ kind: 'transfer', asset }} language={language} transferOnly/>
    <button className={styles.outline} type="button" disabled={running} onClick={close}>
      {pt ? 'Voltar ao cartão público' : 'Back to public card'}</button>
  </dialog></div>, host);
}

export function CloakChatCard({ seed, language, transferOnly, edit }: { seed: CloakSeed; language: 'EN' | 'PT'; transferOnly?: boolean;
  edit?: ((original: CloakSeed, edited: CloakSeed) => void) | undefined }) {
  const pt = language === 'PT', { session } = useJupiter(), address = session?.account.address ?? null;
  const [draft, setDraft] = useState(seed);
  const prompt = privateAgentQuestion(draft, language);
  const [question,setQuestion] = useState('');
  function change(updated: CloakSeed) {
    const next = { ...updated, ...seed.scheduled ? { scheduled: true } : {}, ...seed.frequency ? { frequency: seed.frequency } : {} };
    setDraft(next);
    setQuestion('');
    edit?.(seed, next);
  }
  const questions: Record<string,string> = {
      AMOUNT: pt ? 'Qual é o valor?' : 'What amount?',
      ASSET: pt ? 'Qual ativo, SOL, USDC, USDT ou BRS?' : 'Which asset, SOL, USDC, USDT or BRS?',
      PAYEES: pt ? 'Insira os destinatários e valores no cartão.' : 'Enter recipients and amounts in the card.',
      RECIPIENT: pt ? 'Qual é o endereço Cloak do destinatário?' : 'What is the recipient’s Cloak address?',
      PUBLIC_ADDRESS: pt ? 'Qual é o endereço público de destino na Solana?' : 'Which public Solana address should receive this withdrawal?',
      SCHEDULE: pt ? 'Escolha a frequência e a hora no cartão.' : 'Choose the frequency and time in the card.',
      NEXT_STEP: pt ? 'Qual valor será usado na etapa seguinte?' : 'How much should the next step use?',
    };
  async function clarify() {
    if (!prompt) return;
    const result = await copilotAgent(prompt.request).catch(() => null);
    const code = result?.ok && !result.intent && !result.lifecycle ? result.text.trim() : '';
    setQuestion(questions[prompt.missing.includes(code) ? code : prompt.missing[0]!]!);
  }
  const eligible = useCloakEligibility(address), access = useCloakAccess(address), cloak = useCloak(), running = usePrivateOperationRunning();
  // A chat can outlive a wallet switch. Do not mount the old recipient or amount for a different account.
  const binding = useRef<string | null>(null);
  const identity = address && eligible ? eligible.scope + ':' + address : null;
  if (binding.current === null && identity) binding.current = identity;
  if (identity && identity !== binding.current || cloak.address && cloak.address !== address) return <p role="status" className="copilot-notes">{pt
    ? 'A carteira mudou. Inicie outro pedido privado.' : 'The wallet changed. Start another private request.'}</p>;
  // BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P02/P04): the chat itself offers the step that is missing (sign in, connect a Solana wallet, Mainnet,
  // another wallet); the draft stays in the conversation meanwhile and resumes on this card once the wallet is eligible.
  if (!eligible) return <CloakAccessGuide className="copilot-notes" state={access} language={language}/>;
  const unlocked = cloak.status === 'ready' || cloak.status === 'refreshing';
  return <div className="conversation-review" role="group" aria-label={pt ? 'Operação privada' : 'Private operation'}>
    {prompt && <p className="copilot-notes">{questions[prompt.missing[0]!]}</p>}
    {prompt && !transferOnly && <details><summary>{pt ? 'Ajuda do assistente' : 'Assistant help'}</summary>
      <p>{pt ? 'Permitir que o assistente veja só o tipo de operação e quais campos faltam? Valores e endereços não são compartilhados.' : 'Let the assistant see only the operation type and which fields are missing? Amounts and addresses are not shared.'}</p>
      <button type="button" className="ux-link" onClick={() => void clarify()}>{pt ? 'Permitir uma vez' : 'Allow once'}</button>
      <span role="status">{question}</span></details>}
    {!unlocked && seed.kind !== 'balance' && seed.kind !== 'batch' && <p className="copilot-notes">{disclosure(seed.kind, pt)}</p>}
    {/* BUILD-PRIVACY-009 P01/P05: the chat shows what stopped, as Portfolio does; Refresh retries the read without new signatures. */}
    {(cloak.status === 'failed' || unlocked && !cloak.scan && cloak.code) && <CloakFailure code={cloak.code} language={language}/>}
    {/* The outcome messages say "Refresh checks again": the control is here whenever the account is unlocked. */}
    {unlocked && <button type="button" className="ux-link" disabled={running || cloak.status === 'refreshing'} onClick={() => void refreshCloak()}>{pt ? 'Atualizar' : 'Refresh'}</button>}
    {unlocked && <button type="button" className="ux-link" disabled={running} onClick={lockCloak}>{pt ? 'Bloquear' : 'Lock'}</button>}
    {unlocked && cloak.linkedReads && <p className="copilot-notes">{pt ? 'As leituras da Solana usam a sua sessão até você bloquear a conta privada.' : 'Solana reads use your session until you lock the private account.'}</p>}
    {unlocked && cloak.status === 'refreshing' && !cloak.scan && <p role="status" className="copilot-notes">{pt ? 'Verificando seu saldo privado…' : 'Checking your private balance…'}</p>}
    {!unlocked ? <><p className="copilot-notes">{pt ? 'Desbloqueie a conta privada: a carteira assina a mesma mensagem duas vezes. Nenhum fundo é movimentado.'
      : 'Unlock the private account: the wallet signs the same message twice. No funds move.'}</p><UnlockButton language={language} unlock={eligible.unlock}/></>
      : seed.kind === 'balance' ? cloak.scan && <PrivateHoldings balance={cloak.scan} language={language}/>
      : !cloak.scan ? null
      : seed.next && cloak.address ? <PrivateSteps seed={seed} wallet={cloak.address} language={language}/>
      : draft.kind === 'batch' ? <BatchComposer language={language} expanded initialEqual={draft.amount ?? ''} scheduleOnly={!!draft.scheduled} frequency={draft.frequency}
        initialAsset={draft.asset ?? 'USDC'} initialLines={draft.lines ?? ''} onChangeSeed={change}/>
      : draft.kind !== 'balance' && cloak.address && <OperationComposer language={language} wallet={cloak.address} fixedKind={!!transferOnly} onChangeSeed={change}
        initial={{ kind: draft.kind, scheduled: !!draft.scheduled, ...draft.frequency ? { frequency: draft.frequency } : {}, ...draft.asset ? { asset: draft.asset } : {}, ...draft.amount ? { amount: draft.amount } : {}, ...draft.usd ? { usd: draft.usd } : {},
          ...draft.recipient ? { recipient: draft.recipient } : draft.kind === 'withdraw' ? { recipient: '', ...draft.ownWallet ? { ownWallet: true } : {} } : {}, ...draft.output ? { output: draft.output } : {}, ...draft.slippage ? { slippage: draft.slippage } : {} }}/>}
  </div>;
}

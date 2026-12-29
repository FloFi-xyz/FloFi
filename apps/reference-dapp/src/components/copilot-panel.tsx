// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { SpokenLanguage, translate, useLocale } from '../i18n/locale';

import { conversationCopy } from '../domain/conversation-copy';
import { CanvasStepButton, ConversationWalletContext } from './canvas-step-action';
import { AccountCards } from './copilot-account-card';
import { CopilotAutomationCalls, type AutomationPrincipal } from './copilot-automation-calls';
import { CopilotAutomationProposal, CopilotAutomationProposals } from './copilot-automation-proposal';
import type { WorkflowOwner } from '../domain/saved-workflow';
import type { useWalletProof } from './wallet-proof';
import { automationWalletKind } from '../domain/copilot-automation';
import { createContext, lazy, Suspense, useContext, useEffect, useRef, type FocusEvent, type FormEvent, type ReactElement, type ReactNode } from 'react';
import type { FlofiConversation } from '../state/flofi-conversation';
import { isZoneNote, shownMessage, type ChatMessage } from '../domain/chat-message';
import { ConversationReviewCard, NetworkChoices, networkChoiceOptions } from './conversation-cards';
import { ASSIST_COPY } from '../domain/copilot-assist';
import { ChatActions, CopilotMessage, copilotIntro, copilotLabel } from './copilot-ai';
import { useFollowLatest } from './follow-latest';
import { RichReply } from './copilot-rich-text';
import { streamProgressLabel, WAITING_LINE } from '../state/copilot-agent-stream';
import { CopilotAutomationManager } from './copilot-automation-manager';
import { GuardianCards } from './copilot-guardian-card';
import { AmountShortcuts } from './amount-shortcuts';
import { BitcoinChatCard } from './dashboard/bitcoin-chat-card';
import { BitcoinBridgeChatCard } from './dashboard/bitcoin-bridge-chat-card';
import type { AwaitingAmount } from '../domain/amount-shortcuts';
import { FloFiAvatar, UserAvatar } from './flofi-avatar';
import { focusCanvasStep } from './editor-overview-panel';
// BUILD-PRIVACY-004: compiled in only where next.config.ts inlines a Cloak revision; elsewhere this is null and the
// card module, with the Cloak SDK behind it, is never referenced.
const CloakChatCard = process.env.FLOFI_CLOAK_REVISION ? lazy(() => import('./cloak-chat-card').then(module => ({ default: module.CloakChatCard }))) : null;

/**
 * APPV2 (owner decision 1, Option A): an optional presentation of the conversation panel, given by context around it. Absent (every existing
 * page), the panel renders exactly as before. Present, the panel adds one element at the end of the conversation, after its last message
 * (`after`: the plan and its existing actions, for a conversation shown without the Canvas), and with `reviews` it always shows a Review the
 * conversation holds (there is then no stage panel beside it to show that Review instead). It changes no message, answer or action.
 */
export type CopilotPresentation = { readonly after?: ReactNode; readonly executing?: boolean; readonly walletRow?: boolean; readonly hostsWallet?: boolean; readonly transactionUrls?: ReadonlySet<string>; readonly reviews?: boolean };
export const CopilotPresentationContext = createContext<CopilotPresentation | null>(null);

/**
 * BUILD-FLOFI-UX-AUTOMATION-001: where the plan card (`after`) goes. It stays with the turn that last changed the plan (the latest message marked
 * `plan`, `state/flofi-conversation.ts` markPlan): before the person's next message after it, so a later question about something else is answered
 * below the card instead of pulling it down. At the end (null) when that turn is the latest, or when no turn is marked (as before).
 */
export function planCardPlace(messages: readonly ChatMessage[]): number | null {
  const marked = messages.findLastIndex(message => message.plan === true);
  if (marked < 0) return null;
  const next = messages.findIndex((message, index) => index > marked && message.role === 'you');
  return next < 0 ? null : next;
}

/** Puts the keyboard on the newest message when the control of a card that held it is gone, unless the person is somewhere else by then. Whether there is nothing more to wait for: false while the control is still there. */
export function focusAfterCard(held: HTMLElement | null, log: HTMLElement | null, page: Document = document): boolean {
  if (!held || held.isConnected) return false;
  const message = [...log?.querySelectorAll<HTMLElement>('.message') ?? []].at(-1);
  if (message && (!page.activeElement || page.activeElement === page.body)) { message.setAttribute('tabindex', '-1'); message.focus({ preventScroll: true }); }
  return true;
}

/**
 * The FloFi chat. BUILD-FLOFI-CONVERSATIONAL-001: presentation only — the conversation lives in the workspace shell (`useFlofiConversation`), so
 * this panel can render beside any stage without losing it. Suggested answers appear only on FloFi's latest message: an older button can never
 * answer a newer question.
 */
export function CopilotPanel({ conversation, interactive = true, owner = null, proof, automation, overview, reviewInPanel = false, placeholder = 'Ask or request a change', stageNote = null, showStep }: { conversation: FlofiConversation; interactive?: boolean; owner?: WorkflowOwner | null;
  /**
   * BUILD-FLOFI-UX-AUTOMATION-001: who owns the chat's automation proposal — the wallet of its route's kind (`kind`), with that wallet's own proof;
   * null owner: that kind of wallet is not connected. Absent: the panel's owner and proof, as before.
   */
  automation?: { readonly owner: WorkflowOwner | null; readonly kind: 'solana' | 'eip155' | null; readonly proof: ReturnType<typeof useWalletProof>;
    /** The proposal was created (its wallet then also answers the chat's follow-ups about it, in the automation manager). */
    readonly onCreated?: (() => void) | undefined;
    /** BUILD-FLOFI-AI-ORCHESTRATION-001: several proposals can each need another kind of wallet (null: any), and a saved automation can be in either: every wallet of the page, with its own proof. Absent: the panel's own. */
    readonly walletFor?: ((kind: 'solana' | 'eip155' | null) => { readonly owner: WorkflowOwner | null; readonly proof?: ReturnType<typeof useWalletProof> | undefined }) | undefined;
    readonly principals?: readonly AutomationPrincipal[] | undefined } | undefined;
  /** BUILD-FLOFI-UX-EDITOR-FINOPS-001 (section 10): the composer's hint for the Editor stage (Create, Simulate or Execute). */
  placeholder?: string | undefined;
  /** A local hint for the stage (e.g. C2: the Review expired): shown beside the conversation, never sent, stored or added to it. */
  stageNote?: string | null;
  proof?: ReturnType<typeof useWalletProof>;
  /**
   * Board 06: the Editor shows the whole-workflow Review beside the cards with its one primary action (Authorize) in the footer. The chat then
   * shows no second Review card; FloFi's own text, its notes (e.g. what a requote changed) and its answers are unchanged. Presentation only: the
   * conversation keeps every message and answer.
   */
  reviewInPanel?: boolean;
  /** BUILD-FLOFI-BUILDER-UX-002: the Editor's live workflow summary (Canvas only), above the unchanged conversation and composer. */
  overview?: ReactNode;
  /** P1-03: selects a Canvas step and brings its card into view (the plan's "Show step"); default: the Canvas focus event alone. */
  showStep?: ((nodeId: string) => void) | undefined }) {
  const { t: tr, language } = useLocale();
  const { copilot, busy, input, setInput, send } = conversation, messages = conversation.messages.filter(message => !isZoneNote(message));
  const presentation = useContext(CopilotPresentationContext);
  const log = useFollowLatest(copilot.enabled || conversation.direct, messages.length, busy);
  const last = messages.at(-1);
  // A plan opened without a marked turn (e.g. a saved workflow) predates the new conversation.
  // Leave it above the first request instead of attaching it to each new answer.
  const unmarked = Boolean(presentation?.after) && !messages.some(message => message.plan);
  const firstRequest = unmarked ? messages.findIndex(message => message.role === 'you') : -1;
  const planAt = presentation?.walletRow ? null : firstRequest >= 0 ? firstRequest : presentation?.after ? planCardPlace(messages) : null;
  // Move only the current structured confirmation. Keep its message id, original
  // option, busy lock and conversation binding checks, including after a locale switch.
  const offered = last && shownMessage(last, language === 'PT' ? 'PT' : 'EN');
  const copy = conversationCopy(offered?.language ?? (language === 'PT' ? 'PT' : 'EN'));
  const confirm = conversation.question === 'CONFIRM_EXECUTION' ? copy.executeYes : conversation.question === 'CONFIRM_CONTINUE' ? copy.continueYes : conversation.question === 'CONFIRM_CONTINUE_REVIEW' ? copy.continueAccept : null;
  const wallet = presentation?.walletRow && offered && confirm && offered.options?.includes(confirm) ?
    <CanvasStepButton look={busy ? 'busy' : 'act'} signs name={confirm} kind="conversation-wallet" onClick={() => send(confirm, { pressed: true, from: offered.id })}/> : null;
  const planCard = presentation?.after ? <div key="plan-card" className="copilot-after" aria-live="off"><ConversationWalletContext.Provider value={wallet}>{presentation.after}</ConversationWalletContext.Provider></div> : null;
  // UX-02: balance shortcuts only under FloFi's latest message when it is the structured amount question the engine still waits for, unchanged.
  const sameRequest = (request: AwaitingAmount | null | undefined, asked: AwaitingAmount | undefined) => !!request && !!asked && request.question === asked.question
    && request.action === asked.action && request.asset === asked.asset && request.network === asked.network;
  // BTC-NATIVE-001: the Buy Bitcoin amount question offers the same shortcuts (its own open request, not the Copilot engine's).
  const openAmount = () => copilot.awaitingAmount?.() ?? conversation.buyBitcoinAwaiting?.() ?? null;
  // BUILD-FLOFI-AI-ORCHESTRATION-001: or one of the messages that answered the same words of the person: "swap USDC to ETH and show my balance" asks how much, and shows the balance below the question.
  const lately = (list: readonly ChatMessage[]) => { const latest = list.at(-1); return latest?.awaitingAmount ? latest : list.findLast(message => message.awaitingAmount && conversation.pressable?.(message.id)); }, asker = lately(messages);
  const awaiting = asker ? openAmount() : null;
  const shortcuts = awaiting && sameRequest(awaiting.request, asker?.awaitingAmount) ? awaiting : null;
  // Read at the moment of a pick (after any balance re-read): FloFi must still wait for exactly this amount, under its latest message.
  const stillOpen = (asked: AwaitingAmount) => () => sameRequest(openAmount()?.request, asked) && sameRequest(asked, lately(conversation.messages)?.awaitingAmount);
  // BUILD-FLOFI-AI-ORCHESTRATION-001: a button says FloFi's own words, so nothing has to interpret them. A model's suggestion is only text the person sends.
  const press = (from?: number) => (text: string) => send(text, { pressed: true, ...from === undefined ? {} : { from } });
  const suggest = (text: string) => send(text);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    setInput('');
    send(text);
  }
  const showLabels = copilot.enabled || conversation.direct;
  // BUILD-FLOFI-PRODUCT-FIX-010: the open request's two answers are read with FloFi's last message, so they are in its language: the person's, when they write in another one than the page's.
  const said = messages.findLast(message => message.role !== 'you'), pendingIn = said?.fixedLanguage && said.language ? said.language : language === 'PT' ? 'PT' : 'EN';
  /**
   * BUILD-FLOFI-AI-ORCHESTRATION-001: the cards of the conversation, each with the one button that does what it says. With a model reading, several can be open at once and each stays right below the
   * message that brought it (`at`), so a later answer is never pushed under them; otherwise they come after the last message, as before. Each is one element of the flat list below with a key of its
   * own: moved, never mounted again, so what was typed in it or is being saved stays.
   */
  const locked = busy || !interactive, shownIds = new Set(messages.map(message => message.id)), place = (proposalId: string | undefined): number | null => {
    const at = conversation.anchored && proposalId ? conversation.cardAt(proposalId) : null;
    return at !== null && shownIds.has(at) ? at : null;
  };
  const walletFor = automation?.walletFor ?? (() => ({ owner, proof })), principals = automation?.principals ?? (owner ? [{ owner, proof }] : []), { account } = conversation;
  // With a model reading, what a card reads or changes names the account of the page: with another one signed in, the server does none of it.
  const scope = conversation.anchored ? conversation.accountScope ?? undefined : undefined;
  const proposal = conversation.automationCards?.length ? conversation.automationCard?.input : conversation.automation;
  const cards: readonly { readonly at: number | null; readonly node: ReactElement }[] = [
    ...(conversation.automationCards ?? []).map(card => ({ at: place(card.proposalId), node: <CopilotAutomationProposals key={`automation:${card.proposalId}`} cards={[card]} scope={scope} walletFor={walletFor} dismiss={conversation.automationCardChanged.dismiss} ask={press()}
      onCreated={(proposalId, ruleId) => { conversation.automationCardChanged.created(proposalId, ruleId, walletFor(automationWalletKind(card.input)).owner); automation?.onCreated?.(); }} onZone={conversation.automationCardChanged.zone} onReport={(proposalId, report) => conversation.automationCardChanged.report(proposalId, report, walletFor(automationWalletKind(card.input)).owner)} onAlert={conversation.automationCardChanged.alert}/> })),
    ...(conversation.automationCalls ?? []).map(card => ({ at: place(card.proposalId), node: <CopilotAutomationCalls key={`automations:${card.proposalId}`} call={card.call} scope={scope} principals={principals} said={conversation.theirWords()} memory={conversation.ruleMemory} portfolio={copilot.portfolio} disabled={locked}
      onReport={report => conversation.automationCallChanged.report(card.proposalId, report)} dismiss={() => conversation.automationCallChanged.dismiss(card.proposalId)}/> })),
    ...(account ? conversation.accountCards ?? [] : []).map(card => ({ at: place(card.proposalId), node: <AccountCards key={`account:${card.proposalId}`} records={[card]} account={account!} scope={scope} disabled={locked} onChange={conversation.accountCardChanged} onChoose={conversation.chooseAccount}/> })),
    /* BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the Guardian cards of the last answer, each with the one button that does what it says. */
    ...conversation.guardianCards?.length ? [{ at: place(conversation.guardianCards.at(-1)?.proposalId), node: <GuardianCards key="guardian-cards" records={conversation.guardianCards} scope={scope} owner={owner} proof={proof} disabled={locked} onChange={conversation.guardianCardChanged} onChoose={conversation.chooseGuardian}/> }] : [],
  ];
  // The cards of FloFi's say what they say in the language the person asked FloFi to answer in, as its messages do. Always in the same wrapper, so a card is not mounted again when they ask.
  const shownCards = cards.map(({ at, node }) => ({ at, node: <SpokenLanguage key={node.key} language={conversation.spokenLanguage ?? null}>{node}</SpokenLanguage> }));
  /**
   * The live line of a turn, one for the whole wait: while something is running or nobody has read the message yet. With a model reading, an answer already on screen is followed by it only while the rest
   * of the turn is being done.
   */
  const running = copilot.streamed ? streamProgressLabel(copilot.streamed) : null, live = running ?? (copilot.streamed?.text || conversation.anchored && !conversation.reading ? null : WAITING_LINE);
  // The button of a card that did what it says leaves with its card: the keyboard goes on from the message that came of it.
  const held = useRef<HTMLElement | null>(null), holds = ({ target }: FocusEvent<HTMLElement>) => { held.current = target.closest('.message, .copilot-after') ? null : target; };
  useEffect(() => { if (held.current && focusAfterCard(held.current, log.current)) held.current = null; });
  // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: the FloFi Assistant — the official FloFi symbol beside the assistant's messages, a person beside the owner's.
  // The role names stay for screen readers; the avatars and bubbles carry the visual distinction.
  const row = (you: boolean, key: number | string, bubble: ReactNode) => <div key={key} className={`chat-row ${you ? 'chat-row-you' : 'chat-row-flofi'}`}>
    {you ? <>{bubble}<UserAvatar/></> : <><FloFiAvatar/>{bubble}</>}</div>;
  return <aside className="copilot panel" aria-label={tr("FloFi Assistant")} data-conversation-phase={conversation.phase ?? undefined}>
    <div className="copilot-head"><h2 className="assistant-title"><FloFiAvatar size="title"/><span>{tr("FloFi Assistant")}</span></h2></div>
    {overview}
    {/* BUILD-FLOFI-UX-AUTOMATION-001: one flat keyed list (messages, the plan card where its turn is, the live answer, the automation cards), so the
        plan card is moved, never remounted, when its place changes: the stage it holds keeps its state (an open disclosure, a typed value). */}
    <div ref={log} className="chat-messages" role="log" aria-live="polite" aria-label={tr("Conversation")} onFocus={holds}>{[...messages.flatMap((written, index) => {
      // P0 hotfix (locale contract): FloFi's deterministic messages follow the CURRENT interface language (rendered in both when written).
      const message = shownMessage(written, language === 'PT' ? 'PT' : 'EN');
      // The buttons of FloFi's latest message, and of the others that answered the same message of the person: none of them is older than another.
      const live = written === last || conversation.pressable?.(written.id) === true, pick = press(written.id);
      const offered = live && message.role !== 'you' ? message.options?.filter(option =>
        !((wallet || presentation?.hostsWallet) && written === last && option === confirm) && option !== ASSIST_COPY.EN.resumeOption && option !== ASSIST_COPY.PT.resumeOption) : undefined;
      // P0 approved UX (board 05): answers that are all networks become a list of network buttons; any other answers stay suggestion chips.
      const networks = networkChoiceOptions(offered), options = networks ? undefined : offered;
      // BUILD-FLOFI-AI-ORCHESTRATION-001: with a model reading, what was said in another language than the page's stays whole in it: its text, its notes and its buttons.
      const own = conversation.anchored && message.fixedLanguage && message.language ? message.language : null, tl: typeof tr = own ? (value, ...parameters) => translate(own, value, ...parameters) : tr;
      // P08: a message that only asks for the amount is FloFi's open question, shown in the question's own style (the structured request says so, never its wording).
      const asks = message.role === 'ai' && !message.rich && !message.review && !message.question && message.awaitingAmount?.question === message.text;
      if (presentation?.executing && written.executionNotice) return index === planAt && planCard ? [planCard] : [];
      return [...index === planAt && planCard ? [planCard] : [], row(message.role === 'you', message.id, <div className={`message ${message.role === 'flofi' ? 'system flofi' : message.role}`}>
        {(message.role === 'you' || showLabels) && <small className="sr-only">{tr(message.role === 'you' ? 'YOU' : message.role === 'flofi' || message.role === 'system' && !copilot.enabled ? 'FLOFI' : copilotLabel(message.role, copilot.mode))}</small>}
        {message.role === 'ai' || message.role === 'flofi' ? <SpokenLanguage language={own}>
          <CopilotMessage question={asks} text={message.text} steps={message.steps} notes={message.role === 'ai' || !message.review ? message.notes : undefined} options={message.review || message.question ? undefined : options} link={message.link} explorer={message.explorer?.filter(link => !presentation?.transactionUrls?.has(link.url))} verbatim={message.verbatim} rich={message.role === 'ai' && message.rich === true} actions={live} disabled={busy} onPick={pick} onAction={suggest}/>
          {/* P1-03: the card this change is about, brought into view and focused (presentation only). */}
          {/* BUILD-BITCOIN-WALLET-003: a live native BTC transfer card (every value from the server; nothing sent before Review and signature). */}
          {written.bitcoinSend && <BitcoinChatCard request={written.bitcoinSend}/>}
          {/* BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P01): a Bitcoin-origin conversion completed in the chat (Relay's quote, Review, UniSat signature, status). */}
          {written.bitcoinBridge && <BitcoinBridgeChatCard {...written.bitcoinBridge.intent === 'BRIDGE' ? { request: written.bitcoinBridge.request } : { trackLatest: true }}/>}
          {/* MASTER-003 P12: only where the conversation holds no plan card (beside the Canvas, or without a presentation): that card has its own way to the Canvas. */}
          {message.focus && !presentation?.after && <button type="button" className="quiet chat-view-in-plan" onClick={() => (showStep ?? focusCanvasStep)(message.focus!)}>{message.fixedLanguage && message.language ? translate(message.language, 'View in plan') : tr('View in plan')}</button>}
          {message.cloakCard && CloakChatCard && <Suspense fallback={null}><CloakChatCard seed={message.cloakCard} edit={conversation.editPrivate} language={(message.language ?? language) === 'PT' ? 'PT' : 'EN'}/></Suspense>}
          {message.review && (!reviewInPanel || presentation?.reviews) && <ConversationReviewCard review={message.review} language={message.language ?? language}/>}
          {message.review && message.notes && message.notes.length > 0 && <ul className="copilot-notes">{message.notes.map((note, at) => <li key={at}>{tl(note)}</li>)}</ul>}
          {message.question && <p className="conversation-question"><strong>{tl(message.question)}</strong></p>}
          {(message.review || message.question) && options && options.length > 0 && <ChatActions options={options} verbatim={message.verbatim} busy={busy} onPick={pick}/>}
          {networks && <NetworkChoices options={networks} disabled={busy} spends={written === last ? copilot.awaitingNetwork?.()?.asset ?? null : null} onPick={pick}/>}
          {written === asker && shortcuts && <AmountShortcuts key={JSON.stringify([shortcuts.evm, shortcuts.solana, shortcuts.request])} request={shortcuts.request} evm={shortcuts.evm} solana={shortcuts.solana} workflow={shortcuts.workflow}
            disabled={busy || !interactive} stillOpen={stillOpen(shortcuts.request)} onPick={amount => send(amount, { pressed: true, balance: true, from: written.id })}/>}
        </SpokenLanguage> : <p>{message.role === 'you' ? message.text : tl((index === 0 && copilot.enabled && copilotIntro(copilot.mode, conversation.direct)) || message.text, ...message.params ?? [])}</p>}
      </div>), ...shownCards.flatMap(card => card.at === written.id ? [card.node] : [])];
    }),
      /* BUILD0-UX-001: no execution report card in the chat. FloFi's own short messages announce each phase (wallet request, uncertainty, the
          result and what to do next); the Execute stage and the Dashboard keep the steps, transactions and evidence. */
      /* BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the same bubble shows the answer as it is written (display only; the finished reply replaces it). Busy for assistive technology until the reply is complete.
         BUILD-FLOFI-AI-ORCHESTRATION-001: the step really running has a line of its own below it. What is written becomes a message where it is, and the rest of the turn comes after it: nothing written
         moves, and nothing is added to it that is taken away again. */
      busy && copilot.streamed?.text && row(false, 'busy', <div className="message ai" role="status" aria-busy><small className="sr-only">{tr(copilotLabel('ai', copilot.mode))}</small><RichReply text={copilot.streamed.text} busy/></div>),
      busy && live && row(false, 'busy-line', <div className="message ai" role="status" aria-busy={copilot.streamed ? true : undefined}><small className="sr-only">{tr(copilotLabel('ai', copilot.mode))}</small><p>{conversation.spokenLanguage ? translate(conversation.spokenLanguage, live) : tr(live)}</p></div>),
      ...shownCards.flatMap(card => card.at === null ? [card.node] : []),
      proposal && <CopilotAutomationProposal key="automation-proposal" input={proposal} scope={scope} owner={automation ? automation.owner : owner}
        {...(automation ? { proof: automation.proof, walletKind: automation.kind } : proof ? { proof } : {})} dismiss={conversation.dismissAutomation} ask={press()}
        proposalId={conversation.automationCard?.proposalId} createdRuleId={conversation.automationCard?.ruleId} onZone={conversation.zoneAutomation}
        onCreated={ruleId => { conversation.createdAutomation(ruleId); automation?.onCreated?.(); }}/>,
      conversation.manage && <CopilotAutomationManager key="automation-manage" operation={conversation.manage.operation} request={conversation.manage.request}
        owner={automation ? automation.owner : owner} {...(automation ? { proof: automation.proof } : proof ? { proof } : {})}
        dismiss={conversation.dismissManage}/>,
      ...planAt === null && planCard ? [planCard] : []]}
    </div>
    {/* MASTER-003 P11: between the messages and the composer, on the composer's own measure (`.copilot-pending`). */}
    {!busy && copilot.pendingAside?.() && <div className="copilot-pending"><ChatActions options={[ASSIST_COPY[pendingIn].resumeOption, pendingIn === 'PT' ? 'Descartar pedido' : 'Discard request']} busy={!interactive} onPick={press()}/></div>}
    {stageNote && <div className="chat-row chat-row-flofi copilot-stage-note" role="note"><FloFiAvatar/><div className="message system flofi"><p>{tr(stageNote)}</p></div></div>}
    {/* P0 approved UX (board 04): the label stays for assistive technology (visually hidden); Send is an icon inside the field, neutral until
        there is text, and shows a spinner while FloFi is answering. Submitting is unchanged. */}
    <form className="chat-form" onSubmit={submit}><label htmlFor="mock-prompt" className="sr-only">{tr("Describe your flow")}</label><div className="chat-input"><input id="mock-prompt" disabled={!interactive} value={input} onChange={event => setInput(event.target.value)} placeholder={tr(placeholder)} maxLength={1024} autoComplete="off" enterKeyHint="send"/>
      {/* BUILD-FLOFI-AGENTIC-PERFORMANCE-001: while the model is answering, the same button stops its answer (nothing it does is a transaction). */}
      <button type={busy && copilot.stoppable ? 'button' : 'submit'} className="chat-send" aria-label={tr(busy && copilot.stoppable ? 'Stop answering' : 'Send message')}
        title={tr(busy && copilot.stoppable ? 'Stop answering' : 'Send message')} data-ready={Boolean(input.trim()) && !busy || undefined} aria-busy={busy || undefined}
        disabled={busy && copilot.stoppable ? false : !interactive || busy || !input.trim()} onClick={busy && copilot.stoppable ? () => copilot.stop() : undefined}>
        {busy ? <span className="chat-send-spinner" aria-hidden="true"/> : <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>}
      </button></div></form>
  </aside>;
}

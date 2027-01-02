// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CONVERSATIONAL-001: the FloFi chat's own lifecycle over BUILD → SIMULATE → REVIEW → AUTHORIZE → EXECUTE → RECONCILE. Pure: no
 * React, wallet, network, quote or execution. Conversational state is intent and presentation only. The canonical workflow, the selected
 * runtime's simulation/Review record and the durable execution record stay authoritative, and every answer applies only to the one question
 * FloFi has open. A confirmation binds the exact reviewed workflow revision and hash, the Review authority key and Strategy Manifest, the
 * wallet, its network and the quote's expiry; any change retires it. Nothing here signs, submits, approves or retries anything: the chat
 * reaches the existing Simulate, Authorize-in-wallet, Continue and observation-only Check-status controls, whose own gates re-check at the click.
 */
import { platformFeeNotChargedReason } from './platform-fee-review';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { Workflow } from './initial-workflow';
import { exactAmount } from './node-declaration';
import { composerActions, composerSummary, namedRoute } from './composer-presentation';
import { CHAT_STEP_MARKS, type ChatMessage } from './chat-message';
import { projectReview, type ReviewAuthorization, type ReviewWallet } from './review-presentation';
import { projectSimulation, type SimulationLine, type SimulationSource, type SimulationWarning } from './simulation-presentation';
import { awaitsFinalConfirmation, type ExecutionLifecycle, type LifecycleOperation } from './execution-lifecycle';
import { currentExecution, isFinalExecutionResult, projectExecutionResult } from './execution-result';
import { refundObservationMessage } from './financial-observation';
import { shellChainLabel } from './product-shell';
import { resumableRun } from './canvas-lifecycle';
import type { Command } from './commands';
import { conversationCopy } from './conversation-copy';
import { translate } from '../i18n/translate';
import type { SequencePresentation } from './sequence-presentation';
import { runReconciled, workflowPaused, type WorkflowProgressView } from './workflow-progress';
import { gaslessWalletRequests, isIncludedNetworkFee } from './gas-payment';
import { semanticWorkflowFeeBasis } from '../platform-fee/semantic-basis';
import { feeAmountText } from '../platform-fee/disclosure';
import { detectLanguage } from './conversation-language';
import { workflowSteps } from './workflow-steps';

export type ConversationLanguage = 'EN' | 'PT';
/** Conceptual chat states. They name what the conversation waits for; the runtimes' own state machines stay the source of truth. */
export type ConversationPhase = 'AUTHORING' | 'AWAITING_MISSING_FIELDS' | 'READY_TO_REVIEW' | 'SIMULATING' | 'REVIEW_AVAILABLE' | 'AWAITING_WORKFLOW_CONFIRMATION'
  | 'WORKFLOW_CONFIRMED' | 'AWAITING_EXECUTION_CONFIRMATION' | 'AWAITING_WALLET' | 'EXECUTING' | 'RECONCILING' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'UNCERTAIN' | 'REFUNDED';
/** What the chat reads from the shell: the same values the Canvas lifecycle action and the Review/Execute workspaces present. */
export type LifecycleView = {
  readonly workflow: Workflow; readonly context: ReviewContext; readonly source: SimulationSource; readonly authorization: ReviewAuthorization;
  readonly wallet: ReviewWallet; readonly progress: ExecutionLifecycle | null | undefined; readonly invalidWorkflow: boolean;
  /** BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion): the canonical workflow the FloFi fee is disclosed for (all steps), and whether it is charged. */
  readonly feeWorkflow?: Workflow; readonly feeCollection?: boolean;
  /** BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: why this feeable Review is not charged (the server's closed code), when it said so. */
  readonly feeNotCollected?: string | null;
  /**
   * BUILD-FLOFI-CHAT-E2E-FIX-002: a workflow of several independent owner-wallet actions. `workflow` (and so the Review, binding and execution
   * record) is then the CURRENT step alone; this lists every canonical action with its state, how a funded step is funded, and why a step
   * cannot run (`issue`). Null for a one-action workflow or an existing composition.
   */
  readonly sequence?: ConversationSequence | null | undefined;
  /** P0 hotfix (execution continuity): the WHOLE workflow's progress (`workflow-progress.ts`), the same numbers Execute and the Dashboard show. */
  readonly workflowProgress?: WorkflowProgressView | null | undefined;
};
export type ConversationSequence = SequencePresentation & { readonly issue: string | null; readonly awaitingDelivery: boolean };
/** Exactly what one conversational confirmation is about. */
export type ReviewBinding = {
  readonly workflowId: string; readonly revision: number; readonly workflowHash: string; readonly source: SimulationSource['kind'];
  readonly authorizationKey: string; readonly manifestHash: string | null; readonly account: string; readonly chain: string | null; readonly expiresAt: number | null;
};
export type BindingIssue = 'WORKFLOW_CHANGED' | 'REVIEW_REPLACED' | 'WALLET_CHANGED' | 'NETWORK_CHANGED' | 'QUOTE_EXPIRED' | 'REVIEW_UNAVAILABLE';
/** FloFi's one open question. Only an explicit answer to it, while its binding still holds, does anything. */
export type PendingQuestion =
  /** `executed`: asked after a final completed result (BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001), so a bare answer re-asks with those next steps. */
  | { readonly kind: 'NEXT_STEP'; readonly workflowId: string; readonly revision: number; readonly executed?: boolean }
  | { readonly kind: 'CONFIRM_WORKFLOW'; readonly binding: ReviewBinding }
  | { readonly kind: 'CONFIRM_EXECUTION'; readonly binding: ReviewBinding }
  /** The next never-attempted wallet request of a run already authorized (e.g. the swap after a confirmed approval). */
  | { readonly kind: 'CONFIRM_CONTINUE'; readonly binding: ReviewBinding; readonly runKey: string | null; readonly fingerprint: string }
  /**
   * BUILD-FLOFI-E2E-RELIABILITY-001: a fresh Review of the remaining request of a run whose earlier request already landed (the swap after its
   * confirmed approval, once the reviewed quote expired or moved materially). One explicit answer accepts this Review and opens the wallet; the
   * workflow itself was already confirmed, and the binding is checked again at the answer exactly as for CONFIRM_EXECUTION.
   */
  | { readonly kind: 'CONFIRM_CONTINUE_REVIEW'; readonly binding: ReviewBinding; readonly runKey: string | null }
  /** BUILD-FLOFI-CHAT-E2E-FIX-002: a Canvas card has a typed amount that was never applied; apply it (YES) or discard it (NO) before the Review. */
  | { readonly kind: 'RESOLVE_EDIT'; readonly nodeId: string; readonly workflowId: string; readonly revision: number; readonly draft?: string | undefined }
  /**
   * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (CTO: no mandatory Canvas navigation): a chat change that would also remove steps is held as a
   * proposal; the owner applies (YES) or discards (NO) exactly that proposed command, in the chat or on the Canvas.
   */
  | { readonly kind: 'RESOLVE_PROPOSAL'; readonly workflowId: string; readonly revision: number; readonly command: string };
export type Answer = 'YES' | 'NO' | 'UNCLEAR';

const sameAccount = (a: string, b: string) => a === b || /^0x/i.test(a) && a.toLowerCase() === b.toLowerCase();
/** The canonical semantic hash the Strategy Manifest binds (`semanticWorkflowHash`); null when the draft has no canonical form yet. */
export function workflowHash(workflow: Workflow): string | null {
  try { return hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))); } catch { return null; }
}
function manifestHash(manifest: unknown): string | null {
  if (!manifest) return null;
  try { return hashArtifactBytes('strategy-manifest', new TextEncoder().encode(JSON.stringify(manifest))); } catch { return JSON.stringify(manifest) ?? null; }
}
const actionable = (workflow: Workflow) => composerActions(workflow).length > 0;
const review = (view: LifecycleView, now: number) => projectReview(view.workflow, view.context, view.source, view.authorization, view.wallet, now, view.invalidWorkflow);

/** The binding of the Review FloFi presents now, or null when there is no approvable (or already approved) Review for this wallet. */
export function reviewBinding(view: LifecycleView, now = Date.now()): ReviewBinding | null {
  const current = review(view, now), key = view.authorization.key, account = view.wallet.account, hash = workflowHash(view.workflow);
  if (!key || !account || !hash || !(current.status === 'ready' || current.bindingValid)) return null;
  return { workflowId: view.workflow.workflowId, revision: view.workflow.revision, workflowHash: hash, source: view.source.kind, authorizationKey: key,
    manifestHash: manifestHash(view.authorization.manifest), account, chain: view.wallet.chain, expiresAt: current.expiresAt };
}
/** Why a confirmation no longer applies (checked again at every answer and before every wallet request), or null while it still holds. */
export function bindingIssue(binding: ReviewBinding, view: LifecycleView, now = Date.now()): BindingIssue | null {
  if (view.workflow.workflowId !== binding.workflowId || view.workflow.revision !== binding.revision || workflowHash(view.workflow) !== binding.workflowHash) return 'WORKFLOW_CHANGED';
  if (!view.wallet.account || !sameAccount(view.wallet.account, binding.account) || view.wallet.changed) return 'WALLET_CHANGED';
  if (view.wallet.chain !== binding.chain) return 'NETWORK_CHANGED';
  if (view.source.kind !== binding.source || view.authorization.key !== binding.authorizationKey || manifestHash(view.authorization.manifest) !== binding.manifestHash) return 'REVIEW_REPLACED';
  if (binding.expiresAt !== null && now >= binding.expiresAt) return 'QUOTE_EXPIRED';
  const current = review(view, now);
  if (current.status === 'expired') return 'QUOTE_EXPIRED';
  if (current.status === 'invalidated') return /Wallet changed/.test(current.message) ? 'WALLET_CHANGED' : /Network changed/.test(current.message) ? 'NETWORK_CHANGED' : 'WORKFLOW_CHANGED';
  if (current.status !== 'ready' && current.status !== 'approved') return 'REVIEW_UNAVAILABLE';
  return null;
}

// ── Deterministic answers (never the model) ─────────────────────────────────────────────────────────────────────────────────────────────
const normalize = (text: string) => text.normalize('NFC').trim().toLowerCase().replace(/[“”"'’]/g, '').replace(/[.!]+$/, '').replace(/\s*,\s*/g, ' ').replace(/\s+/g, ' ');
const pattern = (words: readonly string[]) => new RegExp(`^(?:${words.join('|')})$`);
const CALL_OFF = ['cancel', 'stop', 'cancelar', 'cancela', 'parar', 'pare'];
const NO_WORDS = pattern(['no', 'nope', 'not now', 'not yet', 'wait', 'dont', 'do not', 'no thanks', 'não', 'nao', 'agora não', 'agora nao', 'não agora', 'nao agora', 'ainda não',
  'ainda nao', 'espera', 'espere', 'não obrigado', 'nao obrigado', ...CALL_OFF]);
const CALLS_OFF = pattern(CALL_OFF);
const CONFIRM_WORKFLOW = pattern(['yes', 'yes please', 'confirm', 'i confirm', 'confirmed', 'yes confirm', 'yes i confirm', 'confirm workflow', 'confirm the workflow',
  'confirm this workflow', 'confirm my workflow', 'yes confirm the workflow', 'yes confirm this workflow', 'sim', 'confirmo', 'eu confirmo', 'sim confirmo', 'confirmar',
  'confirmado', 'sim confirmar', 'confirmar workflow', 'confirmar o workflow', 'confirmo o workflow', 'confirmar fluxo', 'confirmo o fluxo', 'sim confirmo o workflow',
  // P0 PT-BR copy says "fluxo": its phrasings confirm exactly like the workflow ones.
  'confirmar o fluxo', 'confirmar este fluxo', 'confirmo este fluxo', 'sim confirmo o fluxo', 'sim confirmo este fluxo']);
const CONFIRM_EXECUTION = pattern(['yes', 'yes please', 'yes execute', 'yes execute it', 'yes execute now', 'yes execute the workflow', 'yes execute this workflow', 'execute',
  'execute it', 'execute now', 'execute the workflow', 'execute this workflow', 'execute my workflow', 'yes run it', 'run it', 'run it now', 'sim', 'sim executar',
  'sim executa', 'sim execute', 'executar', 'executa', 'executar agora', 'execute agora', 'pode executar', 'sim pode executar', 'executar workflow', 'executar o workflow',
  'executar o fluxo', 'sim executar agora', 'executar fluxo', 'executar este fluxo', 'sim executar o fluxo', 'sim executar este fluxo']);
const CONTINUE = pattern(['yes', 'yes please', 'continue', 'yes continue', 'continue to wallet', 'continue to my wallet', 'yes continue to wallet', 'sim', 'continuar', 'sim continuar',
  'continua', 'pode continuar', 'continuar para a carteira', 'sim continuar para a carteira']);
const ACCEPT_CONTINUE = pattern(['accept and continue', 'yes accept and continue', 'accept', 'yes accept', 'accept it', 'accept the updated quote', 'aceitar e continuar',
  'sim aceitar e continuar', 'aceitar', 'sim aceitar', 'aceito', 'sim aceito']);
const APPLY_EDIT = pattern(['yes', 'yes please', 'apply', 'apply it', 'apply the edit', 'apply the amount', 'yes apply', 'yes apply it', 'use it', 'sim', 'aplicar', 'aplica',
  'aplicar a edição', 'aplicar a edicao', 'aplicar o montante', 'sim aplicar', 'sim aplica', 'usar']);
const DISCARD_EDIT = pattern(['discard', 'discard it', 'discard the edit', 'discard edit', 'no discard', 'drop it', 'descartar', 'descarta', 'descartar a edição',
  'descartar a edicao', 'descartar edição', 'descartar edicao', 'não descartar', 'nao descartar']);
const NEXT_REVIEW = pattern(['review', 'review workflow', 'review my workflow', 'review the workflow', 'review this workflow', 'lets review', 'let us review',
  'review it', 'simulate', 'simulate workflow', 'simulate my workflow', 'simulate the workflow', 'run simulation', 'revisar', 'revisar workflow', 'revisar o workflow',
  'revisar meu workflow', 'revisar fluxo', 'revisar o fluxo', 'revisar meu fluxo', 'revise', 'revise o workflow', 'revise meu workflow', 'vamos revisar', 'simular',
  'simular workflow', 'simular o workflow', 'simular meu workflow', 'simular fluxo', 'simular meu fluxo', 'simular o fluxo', 'revise o fluxo', 'revise meu fluxo',
  'revisar este fluxo',
  // R09–R12: "…or review the payment?" after a Batch Payment change.
  'review payment', 'review the payment', 'review the batch payment', 'revisar pagamento', 'revisar o pagamento', 'revisar o pagamento em lote']);
/** R09–R12: the Batch Payment confirmation's "add a recipient" answer (FloFi then asks who and how much). */
const NEXT_ADD_RECIPIENT = pattern(['add a recipient', 'add recipient', 'add another recipient', 'add someone', 'add someone else', 'adicionar destinatário',
  'adicionar destinatario', 'adicionar outro destinatário', 'adicionar outro destinatario', 'adicionar mais alguém', 'adicionar mais alguem', 'adicionar alguém', 'adicionar alguem']);
// BUILD-FLOFI-BRIDGE-LIVE-FIX-003: recovery after a refused start or an expired/changed quote is a fresh simulation, asked for in chat.
const REFRESH_REQUEST = pattern(['simulate again', 'simulate it again', 'retry simulation', 'try again', 'refresh quote', 'refresh the quote', 'get a new quote',
  'get a fresh quote', 'new quote', 'requote', 'simular novamente', 'simular de novo', 'tentar novamente', 'tentar de novo', 'atualizar cotação', 'atualizar cotacao',
  'atualizar a cotação', 'atualizar a cotacao', 'nova cotação', 'nova cotacao']);
const ANOTHER_ROUTE = pattern(['try another route', 'try a different route', 'another route', 'different route', 'find another route', 'use another route',
  'tentar outra rota', 'outra rota', 'buscar outra rota', 'usar outra rota']);
const NEXT_ADD = pattern(['add another action', 'add another', 'add action', 'add more', 'another action', 'adicionar outra ação', 'adicionar outra acao',
  'adicionar ação', 'adicionar acao', 'outra ação', 'outra acao', 'adicionar mais',
  // P08 (BUILD-FLOFI-PRODUCT-FIX-010): the button of a cancelled workflow.
  'start another request', 'começar outro pedido', 'comecar outro pedido']);
const EXECUTE_REQUEST = pattern(['execute', 'execute workflow', 'execute my workflow', 'execute the workflow', 'execute this workflow', 'run my workflow', 'run the workflow',
  'executar', 'executar workflow', 'executar meu workflow', 'executar o workflow', 'executar fluxo', 'executar meu fluxo', 'executar o fluxo', 'executar este fluxo',
  'executar este workflow']);
const STATUS_REQUEST = pattern(['status', 'check status', 'execution status', 'whats the status', 'what is the status', 'check execution', 'refresh status',
  'verificar status', 'ver status', 'status da execução', 'status da execucao', 'verificar execução', 'verificar execucao', 'atualizar status']);
// BUILD-FLOFI-CHAT-E2E-DASHBOARD-UX-001: after an execution, "modify this workflow" asks what to change (authoring only; nothing is simulated).
const MODIFY_REQUEST = pattern(['modify this workflow', 'modify the workflow', 'modify workflow', 'modify my workflow', 'modify it', 'edit this workflow', 'edit the workflow',
  'edit workflow', 'change this workflow', 'change the workflow', 'modificar este workflow', 'modificar o workflow', 'modificar workflow', 'modificar este fluxo',
  'modificar o fluxo', 'alterar este workflow', 'alterar o workflow', 'editar este workflow', 'editar o workflow', 'editar workflow', 'alterar este fluxo', 'alterar o fluxo',
  'editar este fluxo', 'editar o fluxo', 'editar fluxo']);
// P0 hotfix (execution continuity): "continue" with no question open asks where the workflow stands and what comes next (answered like Review).
const CONTINUE_REQUEST = pattern(['continue', 'continue workflow', 'continue the workflow', 'continue my workflow', 'continue execution', 'continue the execution', 'next step',
  'go to the next step', 'continuar', 'continuar fluxo', 'continuar o fluxo', 'continuar workflow', 'continuar o workflow', 'continuar execução', 'continuar execucao',
  'continuar a execução', 'continuar a execucao', 'próxima etapa', 'proxima etapa', 'ir para a próxima etapa', 'ir para a proxima etapa']);
const UNDO_REQUEST = pattern(['undo', 'undo that', 'undo this change', 'undo last change', 'desfazer', 'desfaz', 'desfazer isso', 'desfazer esta alteração', 'desfazer esta alteracao',
  'desfazer última alteração', 'desfazer ultima alteracao']);

/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: "cancel", alone. To a question of yes or no it is a no. Under "add another action or review?", asked right after a step was added, it is about that step: where a model
 * reads, the model takes it, and FloFi never answers "fine" and keeps the step.
 */
export const callsOff = (text: string): boolean => CALLS_OFF.test(normalize(text));
/** An explicit answer to FloFi's open question. Anything else — extra content, an edit, a hedge — is UNCLEAR and changes nothing. */
export function classifyAnswer(text: string, question: PendingQuestion['kind']): Answer {
  const value = normalize(text);
  if (question === 'RESOLVE_EDIT' || question === 'RESOLVE_PROPOSAL') return DISCARD_EDIT.test(value) ? 'NO' : APPLY_EDIT.test(value) ? 'YES' : NO_WORDS.test(value) ? 'NO' : 'UNCLEAR';
  if (NO_WORDS.test(value)) return 'NO';
  if (question === 'CONFIRM_CONTINUE_REVIEW') return ACCEPT_CONTINUE.test(value) || CONTINUE.test(value) || CONFIRM_EXECUTION.test(value) ? 'YES' : 'UNCLEAR';
  const yes = question === 'CONFIRM_WORKFLOW' ? CONFIRM_WORKFLOW : question === 'CONFIRM_EXECUTION' ? CONFIRM_EXECUTION : question === 'CONFIRM_CONTINUE' ? CONTINUE : null;
  return yes?.test(value) ? 'YES' : 'UNCLEAR';
}
/** A lifecycle request the chat handles itself, with no model: Review, Add another action, Execute, Status or Undo. */
export function lifecycleRequest(text: string): 'REVIEW' | 'REFRESH' | 'ROUTE' | 'ADD' | 'ADD_RECIPIENT' | 'MODIFY' | 'EXECUTE' | 'STATUS' | 'UNDO' | null {
  const value = normalize(text);
  return NEXT_REVIEW.test(value) || CONTINUE_REQUEST.test(value) ? 'REVIEW' : REFRESH_REQUEST.test(value) ? 'REFRESH' : ANOTHER_ROUTE.test(value) ? 'ROUTE' : NEXT_ADD.test(value) ? 'ADD'
    : NEXT_ADD_RECIPIENT.test(value) ? 'ADD_RECIPIENT' : EXECUTE_REQUEST.test(value) ? 'EXECUTE' : STATUS_REQUEST.test(value) ? 'STATUS'
    : UNDO_REQUEST.test(value) ? 'UNDO' : MODIFY_REQUEST.test(value) ? 'MODIFY' : null;
}
// BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001 (CHAT-01): natural questions about the execution itself ("Deu certo?" was answered "Não há proposta
// pendente." — a question about proposal authoring). Matched only as whole questions; a request to check ("status", "verificar status") stays the
// existing STATUS command, which reads the record again.
const ASKED_SIGNATURE = pattern(['preciso assinar novamente', 'preciso assinar de novo', 'preciso assinar outra vez', 'tenho que assinar de novo',
  'tenho que assinar novamente', 'preciso assinar mais alguma coisa', 'preciso assinar algo', 'devo assinar de novo', 'devo assinar novamente',
  'do i need to sign again', 'do i have to sign again', 'should i sign again', 'do i need to sign anything', 'do i need to sign anything else',
  'do i need to sign', 'need to sign again']);
const ASKED_RECEIVED = pattern(['recebi os tokens', 'recebi', 'recebi os fundos', 'os tokens chegaram', 'os fundos chegaram', 'chegou', 'chegaram',
  'meu bitcoin chegou', 'meu reembolso chegou', 'recebi o reembolso',
  'did i receive the tokens', 'did i receive the funds', 'did i receive them', 'did i get the tokens', 'did i get the funds', 'did the tokens arrive',
  'did the funds arrive', 'have the tokens arrived', 'have the funds arrived', 'did my bitcoin arrive', 'did my refund arrive', 'did i get my refund']);
const ASKED_OUTCOME = pattern(['deu certo', 'funcionou', 'já terminou', 'ja terminou', 'terminou', 'já acabou', 'ja acabou', 'acabou', 'foi concluída',
  'foi concluida', 'concluiu', 'já concluiu', 'ja concluiu', 'qual o status', 'qual é o status', 'qual e o status', 'qual o status da execução',
  'qual o status da execucao', 'como está a execução', 'como esta a execucao', 'a bridge foi concluída', 'a bridge foi concluida', 'a bridge terminou',
  'a ponte foi concluída', 'a ponte foi concluida', 'a transferência foi concluída', 'a transferencia foi concluida', 'deu tudo certo',
  'did it work', 'did that work', 'did it succeed', 'was it successful', 'was that successful', 'is it complete', 'is it completed', 'is it done',
  'is it finished', 'has it finished', 'has it completed', 'is the bridge complete', 'is the bridge done', 'did the bridge complete',
  'did the bridge work', 'how is the execution going']);
export type ExecutionQuestion = 'OUTCOME' | 'RECEIVED' | 'SIGNATURE';
/** A natural question about the outcome of the current execution, or null (`?` and the usual punctuation are ignored). */
export function executionQuestion(text: string): ExecutionQuestion | null {
  const value = normalize(text).replace(/[?¿]+/g, '').trim();
  return ASKED_SIGNATURE.test(value) ? 'SIGNATURE' : ASKED_RECEIVED.test(value) ? 'RECEIVED' : ASKED_OUTCOME.test(value) ? 'OUTCOME' : null;
}
/**
 * The read-only answer to an execution question, from this workflow's execution record only (the lifecycle every surface reads). It says what the
 * record proves — a reconciled result, a delivery observed on the destination with finality still being verified, a request waiting in the wallet,
 * an unknown outcome — and never more. Null when no execution of this workflow started (the caller says there is none). Pure: nothing is
 * proposed, changed, signed, sent or repeated.
 */
export function executionStatusAnswer(view: LifecycleView, asked: ExecutionQuestion, language: ConversationLanguage, readFailed = false,
  /** FloFi's open question, if any (CONFIRM_CONTINUE: the next request is already reviewed and waits only for the owner's answer). */
  open: PendingQuestion['kind'] | null = null, preparing = false):
  { readonly text: string; readonly notes: readonly string[] } | null {
  const live = currentExecution(view.progress);
  if (!live?.started) return null;
  const c = conversationCopy(language), phase = conversationPhase(view, null, false), result = projectExecutionResult(live);
  if (phase === 'REFUNDED') return { text: asked === 'SIGNATURE' ? c.signNone : translate(language, live.message), notes: [c.statusReadOnly] };
  const universal = view.source.kind === 'universal' ? view.source.state.record : null;
  const refund = universal && universal.id === live.runKey && refundObservationMessage(universal.error, universal.lastHint?.failReason);
  if (refund) return { text: asked === 'SIGNATURE' ? c.signNone : translate(language, refund),
    notes: [...readFailed ? [c.statusLastRead] : [], c.statusReadOnly] };
  const operations = live.steps.flatMap(step => step.operations), wallet = operations.filter(op => op.wallet);
  const observed = awaitsFinalConfirmation(live.label);
  const whole = view.workflowProgress && view.workflowProgress.total > 0 ? view.workflowProgress : null;
  const progress = translate(language, '{0} of {1} steps completed', whole?.completed ?? live.completed, whole?.total ?? live.steps.length);
  const step = whole?.steps.find(item => item.current) ?? null;
  const where = step ? `${progress} · ${c.stepPhase(step.number, translate(language, step.action), translate(language, step.text.key, ...step.text.args))}` : progress;
  const paused = workflowPaused(view.workflowProgress, live, resumableRun(view.source, live));
  const failure = () => c.statusFailed(translate(language, '{0}. {1}', translate(language, paused?.label ?? result?.label ?? live.label),
    [...paused ? [translate(language, paused.key, ...paused.args)] : [], translate(language, result?.message ?? live.message)].join(' ')));
  // "Yes" only for what the record proves reconciled: the whole workflow finished, or this run's every step reconciled from the chain
  // (`runReconciled`); a run whose requests confirmed before that is "confirmed, still reconciling".
  const runDone = phase === 'COMPLETED' && Boolean(result) && isFinalExecutionResult(live) && runReconciled(live);
  const done = runDone && (!whole || whole.finished);
  // Later steps of this workflow still need their own Review and wallet confirmation (this run is one step of several).
  // A bridge that delivered and only settles needs none.
  const settling = whole?.steps.filter(item => item.phase === 'DELIVERED_SETTLING').length ?? 0, later = Boolean(whole && !whole.finished && whole.completed + settling + (runDone ? 0 : 1) < whole.total);
  let text: string;
  if (asked === 'SIGNATURE') {
    text = phase === 'AWAITING_WALLET' ? c.signWallet : phase === 'UNCERTAIN' ? c.signUncertain : phase === 'FAILED' || phase === 'PARTIAL' ? c.signAfterFailure
      // The next request is being prepared (after Continue), or is reviewed and waits for the owner's answer to Continue.
      : preparing || wallet.some(op => op.state === 'preparing') ? c.signPreparing
      : open === 'CONFIRM_CONTINUE' || open === 'CONFIRM_CONTINUE_REVIEW' ? c.signContinue
      // §9.2: the observed message names what remains (network finality, or the definitive reconciliation), as the Execute panel says it.
      : observed ? later ? `${translate(language, live.label)}. ${c.signNext}` : translate(language, live.message)
      // A confirmed approval whose action was not sent yet: that action needs its own Review and confirmation (never requested automatically).
      : later || !done && wallet.some(op => op.state === 'waiting') && wallet.some(op => op.state === 'confirmed') ? c.signNext : c.signNone;
  } else if (phase === 'AWAITING_WALLET') text = c.statusWallet;
  else if (phase === 'UNCERTAIN') text = c.statusUncertain;
  else if (phase === 'FAILED' || phase === 'PARTIAL') text = failure();
  else if (done) text = c.statusDone;
  // With later steps left, the transfer is said with where the workflow stands (never "no signature needed": the next step needs its own).
  else if (observed) text = later ? `${translate(language, live.label)}. ${c.statusInProgress(where)}`
    : translate(language, '{0}. {1}', translate(language, live.label), translate(language, live.message));
  // This step reconciled while the workflow has steps left: where the workflow stands, never "yes".
  else if (phase === 'COMPLETED') text = runDone ? c.statusInProgress(where) : c.statusConfirmedReconciling;
  else text = asked === 'RECEIVED' && operations.some(op => !op.wallet) ? `${c.statusDeliveryPending} ${c.statusInProgress(where)}` : c.statusInProgress(where);
  return { text, notes: [...readFailed && !done ? [c.statusLastRead] : [], c.statusReadOnly] };
}
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A09, replaces the P0 "interface language" rule): FloFi replies in the language the person writes in,
 * whatever language the interface shows; a message that tells nothing ("ok", "0,2") keeps the language already spoken (`previous`), else the
 * interface's. The words are still understood in either language (`classifyAnswer`, `lifecycleRequest`). The chat itself also honours an explicit
 * "reply in English" (`conversation-language.ts`, `replyLanguage`).
 */
export function answerLanguage(text: string, interfaceLanguage: ConversationLanguage, previous: ConversationLanguage | null = null): ConversationLanguage {
  return detectLanguage(text) ?? previous ?? interfaceLanguage;
}

// ── Phase ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The conceptual chat state, read from FloFi's open question and the existing records (execution first: it is the financial truth). */
export function conversationPhase(view: LifecycleView, question: PendingQuestion | null, draftOpen: boolean, now = Date.now()): ConversationPhase {
  const live = currentExecution(view.progress);
  if (live) {
    if (live.bridgeSettles) return 'RECONCILING';
    const operations = live.steps.flatMap(step => step.operations);
    if (operations.some(operation => operation.state === 'wallet')) return 'AWAITING_WALLET';
    if (live.state === 'uncertain') return 'UNCERTAIN';
    if (live.state === 'complete') return 'COMPLETED';
    if (live.state === 'refunded') return 'REFUNDED';
    if (live.state === 'attention') return workflowPaused(view.workflowProgress, live, resumableRun(view.source, live)) || projectExecutionResult(live)?.label === 'Execution partially completed' ? 'PARTIAL' : 'FAILED';
    if (question?.kind === 'CONFIRM_CONTINUE' || question?.kind === 'CONFIRM_CONTINUE_REVIEW') return 'AWAITING_EXECUTION_CONFIRMATION';
    // BUILD-FLOFI-E2E-RELIABILITY-001: reconciling means a submitted request is being observed. A runtime that is merely busy (preparing the next
    // request, re-quoting) is not reconciling anything: announcing it as such repeated "0 of 1 actions completed" after every Continue.
    // A posted order (CoW) and a broadcasting transaction (a Solana signature in flight) are observed too.
    if (operations.some(operation => ['submitted', 'pending', 'settling', 'partial', 'posted', 'submitting'].includes(operation.state))) return 'RECONCILING';
    return 'EXECUTING';
  }
  if (question?.kind === 'CONFIRM_EXECUTION' || question?.kind === 'CONFIRM_CONTINUE_REVIEW') return 'AWAITING_EXECUTION_CONFIRMATION';
  if (question?.kind === 'CONFIRM_WORKFLOW') return 'AWAITING_WORKFLOW_CONFIRMATION';
  if (view.source.state.busy) return 'SIMULATING';
  if (draftOpen) return 'AWAITING_MISSING_FIELDS';
  const current = actionable(view.workflow) ? review(view, now) : null;
  if (current?.status === 'approved' && current.bindingValid) return 'WORKFLOW_CONFIRMED';
  if (current?.status === 'ready') return 'REVIEW_AVAILABLE';
  return actionable(view.workflow) ? 'READY_TO_REVIEW' : 'AUTHORING';
}

// ── Review summary (existing projections only; nothing is estimated here) ───────────────────────────────────────────────────────────────
export type ConversationReviewStep = { readonly number: number; readonly action: string; readonly input: string; readonly pair: string | null; readonly networks: string;
  readonly provider: string | null; readonly result: string | null; readonly resultLabel: string; readonly minimum: string | null; readonly slippage: string | null;
  readonly priceImpact: string | null; readonly details: readonly SimulationLine[];
  /** BUILD-FLOFI-MAINNET-EXEC-002: the full destination address (bridges, transfers), or null. */ readonly destination: string | null;
  /** Review round 2: whether that destination is one of the owner's own wallets, when the runtime knows it. */ readonly destinationOwned?: boolean };
export type ConversationReview = {
  readonly status: string; readonly label: string; readonly message: string; readonly canConfirm: boolean; readonly steps: readonly ConversationReviewStep[];
  readonly fees: readonly SimulationLine[]; readonly limits: readonly SimulationLine[]; readonly warnings: readonly SimulationWarning[];
  readonly approvals: readonly { readonly symbol: string; readonly value: string; readonly spender: string; readonly network: string }[];
  /** The wallet requests the reviewed record plans, in order (each is a separate confirmation in the wallet). Empty: not known before execution starts. */
  readonly walletRequests: readonly string[];
  /**
   * ADR-0010 (review CH3): the requests are a reviewed 0x Gasless swap's typed-data signatures, read from its reviewed fee payment (the approval
   * signature is part of the Review, never "only if needed"). Optional: absent means false.
   */
  readonly gaslessSignatures?: boolean;
  /** BUILD-FLOFI-BRIDGE-LIVE-FIX-003: what the provider executes after the wallet requests (a bridge's destination settlement): no signature. */
  readonly providerSteps: readonly string[];
  readonly account: string | null; readonly network: string | null; readonly expiresAt: number | null;
  /** Fee lines the simulation does not itemize, named so the chat says "not provided" rather than inventing a value. */
  readonly unknown: readonly string[];
  /** The simulation's own reason when it cannot be used (a failed or refused simulation), else null. */
  readonly simulationProblem: string | null;
  /** BUILD-FLOFI-CHAT-E2E-FIX-002: every canonical action of a sequence (the simulated one is `steps`), or null. */
  readonly sequence: ConversationSequence | null;
  /**
   * BUILD-FLOFI-BRIDGE-LIVE-FIX-003: the total additional payable cost. `additional`: exact per-asset sums of the estimates paid on top of the
   * amount sent (ADDITIONAL lines only); `ceilings`: exact per-asset sums of the maximums (never added to an estimate). A fee already included in
   * the quoted output, a component of such a fee and FloFi's unrecorded or obligation fee are never added; nothing is converted or estimated.
   * `excludes` names what the total cannot include (a cost the simulation does not provide, lines it cannot classify, later steps).
   */
  readonly totals: { readonly additional: readonly string[]; readonly ceilings: readonly string[];
    readonly excludes: readonly { readonly text: string; readonly parameters: readonly (string | number)[] }[] };
  /** FloFi's fee as this route actually accounts it: the recorded obligation line, or that nothing is charged or recorded. Never a guess. */
  readonly flofiFee: { readonly value: string; readonly note: string; readonly recorded: boolean; readonly charged?: boolean;
    /** Why it is not charged, in words (EN; translated where shown), when the Review's execution could not carry it. */
    readonly reason?: string };
};
/** Exact per-asset sums of decimal amounts written "<number> <symbol>"; a value that is not one is left out (and reported by the caller). */
export function sumByAsset(values: readonly string[]): { readonly sums: readonly string[]; readonly unreadable: number } {
  const totals = new Map<string, { units: bigint; scale: number }>();
  let unreadable = 0;
  for (const value of values) {
    const match = /^(\d+)(?:\.(\d+))? (\S.*)$/.exec(value.trim());
    if (!match) { unreadable += 1; continue; }
    const fraction = match[2] ?? '', symbol = match[3]!, units = BigInt(match[1]! + fraction), current = totals.get(symbol) ?? { units: 0n, scale: 0 };
    const scale = Math.max(current.scale, fraction.length);
    totals.set(symbol, { units: current.units * 10n ** BigInt(scale - current.scale) + units * 10n ** BigInt(scale - fraction.length), scale });
  }
  const sums = [...totals].map(([symbol, { units, scale }]) => {
    const padded = units.toString().padStart(scale + 1, '0'), whole = scale ? padded.slice(0, -scale) : padded, fraction = scale ? padded.slice(-scale).replace(/0+$/, '') : '';
    return `${whole}${fraction ? `.${fraction}` : ''} ${symbol}`;
  });
  return { sums, unreadable };
}
/**
 * BUILD-FLOFI-BRIDGE-LIVE-FIX-003: the payable costs of a simulation's fee lines. A line counts only by its explicit treatment — never by blindly
 * summing every displayed fee line (the live Bridge Review once added a route fee total to its own components, showing 0.008206 USDC for a
 * 0.004103 USDC route fee that was already deducted from the quoted output). `additional`: exact per-asset sums of ADDITIONAL estimates;
 * `ceilings`: exact per-asset sums of CEILING maximums (never added to an estimate); a network cost with neither is `unknown`; lines without a
 * treatment (or an unreadable amount) are counted in `unclassified` and excluded. FloFi's fee is the OBLIGATION line, or "Not charged".
 */
export function payableCosts(fees: readonly SimulationLine[]) {
  const unknown: string[] = [];
  // ADR-0010: a network fee 0x takes out of the swap (INCLUDED, shown as such) is a known network cost, never "not provided".
  if (!fees.some(line => (line.treatment === 'ADDITIONAL' || line.treatment === 'CEILING') && /network|gas|execution fee/i.test(line.label) || isIncludedNetworkFee(line)))
    unknown.push('Network cost');
  const additional = sumByAsset(fees.filter(line => line.treatment === 'ADDITIONAL').map(line => line.value));
  const ceilings = sumByAsset(fees.filter(line => line.treatment === 'CEILING').map(line => line.value));
  const unclassified = fees.filter(line => !line.treatment).length + additional.unreadable + ceilings.unreadable;
  const obligation = fees.find(line => line.treatment === 'OBLIGATION');
  const flofiFee = obligation ? { value: obligation.value, note: obligation.note ?? '', recorded: true }
    : { value: 'Not charged', note: 'FloFi\'s fee (0.80% of a completed workflow\'s feeable principal) is not charged at this time.', recorded: false };
  return { additional: additional.sums, ceilings: ceilings.sums, unknown, unclassified, flofiFee };
}
/**
 * BUILD-FLOFI-BRIDGE-LIVE-FIX-003: refusals at the execution boundary that mean the reviewed quote or chain state no longer stands (changed or
 * expired). Nothing was sent; the chat re-quotes and asks for a fresh Review instead of offering the dead one again.
 */
// BUILD-FLOFI-MAINNET-EXEC-002: FEES_CHANGED (ROUTER_/UNIVERSAL_ L1 or execution fee above the authorized maximum) is re-quoted like the rest;
// before, the chat stopped at a dead Review after ROUTER_L1_FEES_CHANGED_REVIEW_REQUIRED.
// BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: GAS_MECHANISM_CHANGED (the owner's ETH moved: native gas or 0x Gasless is now the choice) too.
export const QUOTE_MOVED = /ROUTE_CHANGED|QUOTE_CHANGED|REQUOTE|STATE_CHANGED|GAS_CHANGED|FEES_CHANGED|REVIEW_EXPIRED|QUOTE_EXPIRED|STOCK_MULTIPLIER_CHANGED|GAS_MECHANISM_CHANGED/;
/**
 * BUILD-FLOFI-E2E-RELIABILITY-001: why the next request of a run with a confirmed earlier request cannot start under its Review, in words that
 * describe that request only (the generic reasons say "nothing was sent", which is false for the run once its approval landed). Null: the
 * chat's generic continuation wording applies.
 */
export function continuationReason(code: string): string | null {
  if (/STOCK_MULTIPLIER_CHANGED/.test(code)) return 'A corporate action changed the shares per token since your Review.';
  if (/REVIEW_EXPIRED|QUOTE_EXPIRED/.test(code)) return 'The reviewed quote expired before this request could start.';
  if (/QUOTE_CHANGED|ROUTE_CHANGED|REQUOTE/.test(code)) return 'The quote moved outside the bounds of your Review.';
  if (/STATE_CHANGED|GAS_CHANGED|FEES_CHANGED/.test(code)) return 'Your wallet’s on-chain state or the network fee changed since the Review (for example its next transaction number, allowance or the fee ceiling).';
  return null;
}
/** What a fresh Review changed against the previous one of the same workflow revision: every step figure and cost line, by label (values as shown). */
export function reviewChanges(previous: ConversationReview, next: ConversationReview): readonly { readonly label: string; readonly before: string; readonly after: string }[] {
  const changes: { label: string; before: string; after: string }[] = [];
  const compare = (label: string, before: string | null | undefined, after: string | null | undefined) => {
    if ((before ?? null) !== (after ?? null)) changes.push({ label, before: before ?? '—', after: after ?? '—' });
  };
  for (const step of next.steps) {
    const old = previous.steps.find(item => item.number === step.number);
    if (!old) continue;
    compare('Expected receipt', old.result, step.result);
    compare('Minimum receipt', old.minimum, step.minimum); compare('Provider', old.provider, step.provider); compare('Max slippage', old.slippage, step.slippage);
    // BUILD-FLOFI-MAINNET-EXEC-002 (review): a fresh quote delivering to another wallet is always named, never "the same amounts".
    compare('Destination', old.destination, step.destination);
  }
  const labels = [...new Set([...previous.fees, ...next.fees].map(line => line.label))];
  for (const label of labels) compare(label, previous.fees.find(line => line.label === label)?.value, next.fees.find(line => line.label === label)?.value);
  return changes;
}
export function conversationReview(view: LifecycleView, now = Date.now()): ConversationReview {
  const simulation = projectSimulation(view.workflow, view.context, view.source, now), current = review(view, now), sequence = view.sequence ?? null;
  const steps = simulation.steps.map(step => {
    const reviewed = current.steps.find(item => item.id === step.id);
    // A sequence simulates its current step alone: number it as that step of the whole workflow.
    return { number: sequence ? sequence.current : step.number, action: step.action, input: step.input, pair: step.pair, networks: step.networks.join(' → ') || reviewed?.network || '—',
      provider: step.provider ?? reviewed?.provider ?? null, result: step.result, resultLabel: step.resultLabel, minimum: step.minimum,
      slippage: step.slippage ?? step.configuredSlippage, priceImpact: step.priceImpact, details: step.details, destination: step.destination ?? null,
      ...step.destinationOwned !== undefined ? { destinationOwned: step.destinationOwned } : {} };
  });
  const fees = simulation.fees, { additional, ceilings, unknown, unclassified, flofiFee: obligation } = payableCosts(fees);
  // One FloFi fee line for the whole execution, from the same basis the server records as the authorized cap (never a second, per-step fee).
  const feeWorkflow = view.feeWorkflow ?? view.workflow, feeAmount = feeAmountText(semanticWorkflowFeeBasis(feeWorkflow as never), feeWorkflow);
  // Charged only while this Review stands (an expired or invalidated Review signs nothing; a fresh one decides again).
  const standing = current.status !== 'expired' && current.status !== 'invalidated';
  const reason = view.feeCollection === true ? null : platformFeeNotChargedReason(view.feeNotCollected);
  const charged = view.feeCollection === true && standing;
  const flofiFee = feeAmount ? { value: feeAmount, note: '', recorded: true, charged, ...reason ? { reason } : {} }
    : obligation.recorded ? { ...obligation, note: '', charged, ...reason ? { reason } : {} }
    // The transaction carries the fee but its amount cannot be shown from the client's basis: never "Not charged" (the wallet shows the amount).
    : charged ? { value: 'Included in this transaction', note: '', recorded: true, charged: true } : { ...obligation, note: '' };
  const later = sequence ? sequence.steps.filter(step => step.state === 'NEXT').map(step => step.number) : [];
  const excludes = [...unknown.map(text => ({ text, parameters: [] })), ...unclassified ? [{ text: 'Cost lines FloFi cannot classify', parameters: [] }] : [],
    ...later.length ? [{ text: later.length === 1 ? 'Step {0} (simulated after the steps before it)' : 'Steps {0} (simulated after the steps before them)', parameters: [later.join(', ')] }] : []];
  // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: only requests the owner's wallet signs; provider settlement is observed and reconciled, never signed.
  // ADR-0010 (review CH3): a Review bound to 0x Gasless asks the wallet for its reviewed signatures (the approval, then the trade), not one "Swap".
  const gasless = view.source.kind === 'public' ? gaslessWalletRequests(view.source.state.run?.quote) : null;
  const planned = view.progress && !view.progress.started ? gasless
    ?? view.progress.steps.flatMap(step => step.operations.filter(operation => operation.wallet).map(operation => operation.title)) : [];
  const settlement = view.progress && !view.progress.started ? view.progress.steps.flatMap(step => step.operations.filter(operation => !operation.wallet).map(operation => operation.title)) : [];
  return { status: current.status, label: current.label, message: current.status === 'ready' || current.status === 'approved' ? simulation.message : current.message,
    canConfirm: current.status === 'ready' || current.bindingValid, steps, fees, limits: current.limits, warnings: [...current.warnings],
    approvals: current.approvals.map(({ symbol, value, spender, network }) => ({ symbol, value, spender, network })), walletRequests: planned, gaslessSignatures: gasless !== null, providerSteps: settlement,
    account: view.wallet.account, network: view.wallet.chain ? shellChainLabel(view.wallet.chain) : null, expiresAt: current.expiresAt, unknown,
    simulationProblem: simulation.status === 'blocked' ? simulation.message : null, sequence, totals: { additional, ceilings, excludes }, flofiFee };
}

// ── Execution progress (the durable record's projection, never chat text) ──────────────────────────────────────────────────────────────
export type ConversationExecution = {
  readonly phase: ConversationPhase; readonly label: string; readonly message: string; readonly completed: number; readonly total: number;
  readonly current: string | null;
  readonly operations: readonly (Pick<LifecycleOperation, 'id' | 'title' | 'label' | 'state' | 'hash' | 'explorer' | 'chain'> & { readonly network: string })[];
  readonly received: readonly SimulationLine[]; readonly costs: readonly SimulationLine[]; readonly final: boolean;
  /** BUILD-FLOFI-CHAT-E2E-FIX-002: the sequence step this run executes, and how many steps the workflow has (null: not a sequence). */
  readonly sequenceStep: { readonly current: number; readonly total: number; readonly action: string; readonly completed: number } | null;
};
/**
 * BUILD-FLOFI-E2E-RELIABILITY-001: what already landed and what comes next in the current run, read from the durable record's operations (never
 * from chat state): the last confirmed wallet request, whether it was a token approval (which is never the action itself), and the first wallet
 * request not attempted yet. Null when the run has no confirmed request followed by an unattempted one.
 */
export function executionContinuation(view: Pick<LifecycleView, 'progress'>): { readonly done: string; readonly approval: boolean; readonly next: string;
  /** The run and its next wallet request: a stable identity for “this continuation” (never the record's whole fingerprint). */
  readonly key: string } | null {
  const live = currentExecution(view.progress);
  if (!live) return null;
  const operations = live.steps.flatMap(step => step.operations).filter(operation => operation.wallet);
  const next = operations.findIndex(operation => operation.state === 'waiting');
  const done = next > 0 ? operations.slice(0, next).reverse().find(operation => operation.state === 'confirmed') : undefined;
  // A token approval (never a delegated-wallet permission step, which is also flagged as an approval) is named as an approval.
  return done && next > 0 ? { done: done.title, approval: done.approval && /^Approve\b/.test(done.title), next: operations[next]!.title, key: `${live.runKey}:${operations[next]!.id}` } : null;
}
/** Whether the current Review of the view has expired (the chat then says the quote expired, not merely that it is no longer valid). */
export const reviewExpired = (view: LifecycleView, now = Date.now()) => review(view, now).status === 'expired';
/**
 * BUILD-FLOFI-E2E-RELIABILITY-001: a reason shown about the NEXT request of a run whose earlier request landed. The shared reasons say “nothing
 * was sent”, true for that request but false for the run; here they say “nothing new”. Applied after translation (English and Portuguese).
 */
export function aboutNextRequest(text: string): string {
  return text.replace(/ ?Earlier confirmed requests stay recorded\./g, '').replace(/ ?Os pedidos já confirmados continuam registrados\./g, '')
    .replace(/\bso nothing was sent\b/g, 'so this request was not sent').replace(/\b([Nn])othing was (simulated or |signed or )?sent\b/g, '$1othing new was $2sent')
    .replace(/\b([Nn])ada foi (simulado nem |assinado nem )?enviado\b/g, '$1ada novo foi $2enviado');
}
export function conversationExecution(view: LifecycleView): ConversationExecution | null {
  const live = currentExecution(view.progress);
  if (!live) return null;
  const result = projectExecutionResult(live), phase = conversationPhase(view, null, false);
  const operations = live.steps.flatMap(step => step.operations).map(({ id, title, label, state, hash, explorer, chain }) => ({ id, title, label, state, hash, explorer, chain, network: shellChainLabel(chain) }));
  const received = Object.values(live.evidence?.operations ?? {}).flatMap(operation => operation.values.filter(value => /received|deposited/i.test(value.label)));
  // P0 hotfix (execution continuity): the count is the WHOLE workflow's (N = its steps; a step counts only once reconciled), never the current
  // step's own run ("0 of 1") — the same numbers Execute and the Dashboard show.
  const whole = view.workflowProgress && view.workflowProgress.total > 0 ? view.workflowProgress : null;
  return { phase, label: workflowPaused(view.workflowProgress, live, resumableRun(view.source, live))?.label ?? result?.label ?? live.label, message: result?.message ?? live.message, completed: whole?.completed ?? live.completed, total: whole?.total ?? live.steps.length,
    current: live.active ? `${live.active.number}. ${live.active.action}` : null, operations, received, costs: live.evidence?.knownCosts ?? [], final: Boolean(result),
    sequenceStep: view.sequence ? { current: view.sequence.current, total: view.sequence.total, action: view.sequence.steps[view.sequence.current - 1]?.action ?? '',
      completed: whole?.completed ?? view.sequence.steps.filter(step => step.state === 'COMPLETED').length } : null };
}

// ── Authoring changes the chat committed ────────────────────────────────────────────────────────────────────────────────────────────────
// P0 hotfix (locale contract): the shared catalog lookup (as every component), never an exact-match side table; values pass through unchanged.
const label = (language: ConversationLanguage, value: string) => translate(language, value);
/**
 * Steps a chat command would drop that the owner did not name (a linked step, or a whole workflow a composition replaces). Such a change is not
 * committed from chat: it stays the existing Canvas proposal, so nothing unrelated disappears without an explicit Apply.
 */
export function lostSteps(before: Workflow, after: Workflow, command: Command, context: ReviewContext, language: ConversationLanguage = 'EN'): string[] {
  const named = command.type === 'REMOVE' ? [command.nodeId] : command.type === 'REMOVE_MANY' ? command.nodeIds : [];
  return composerActions(before).map((node, index) => ({ node, index })).filter(({ node }) => !named.includes(node.nodeId) && !after.nodes.some(kept => kept.nodeId === node.nodeId))
    .map(({ node, index }) => translate(language, '{0}. {1}', index + 1, label(language, composerSummary(before, node, context).action)));
}
/** The provider the chat's confirmation names for a step: the one its bridge asks for, else its card's own (a router until a route is selected); null when it states none. */
const statedProvider = (node: Workflow['nodes'][number], provider: string) => namedRoute(node) ?? (provider === 'Provider not specified' ? null : provider);
/**
 * MASTER-003 P10: the steps a chat change added or edited, as the confirmation names them: each one's action and provider, for the mark beside its text. A snapshot of the change:
 * a route selected later is shown by the plan and by its Review, never written back into what was said.
 */
export function chatChangeMarks(before: Pick<Workflow, 'nodes'>, after: Workflow, context: ReviewContext): NonNullable<ChatMessage['steps']> {
  const changed = new Set(chatChangedSteps(before, after)), marks = new Map<string, { readonly action: string; readonly provider: string | null }>();
  for (const node of composerActions(after)) if (changed.has(node.nodeId)) {
    const card = composerSummary(after, node, context), provider = statedProvider(node, card.provider);
    marks.set(`${card.action}|${provider}`, { action: card.action, provider });
  }
  return [...marks.values()].slice(0, CHAT_STEP_MARKS);
}
/**
 * The chat's confirmation of a committed change, read from the stored workflow (never from the model's words). `whole`: a model read the message, so whom an edited step pays and its slippage are said
 * too when they are not what they were. A change nobody asked for is then in the sentence that says what was changed.
 */
export function describeChatChange(before: Workflow, after: Workflow, context: ReviewContext, language: ConversationLanguage, whole = false): string[] {
  const c = conversationCopy(language), lines: string[] = [];
  const detail = (workflow: Workflow, node: Workflow['nodes'][number]) => {
    const card = composerSummary(workflow, node, context), pair = card.bridgePair ?? card.detail;
    // Board 16: no chain id outside Technical details — the chat names the network ("Arbitrum"), never "Arbitrum (42161)".
    return [card.amount === 'Amount not available' ? null : card.amount, pair && !card.amount.includes(pair) ? pair : null, card.chain.replace(/ \(\d+\)$/, ''), statedProvider(node, card.provider)]
      .filter((value): value is string => Boolean(value)).map(value => label(language, value)).join(' · ');
  };
  for (const node of composerActions(after)) {
    const old = before.nodes.find(item => item.nodeId === node.nodeId), action = label(language, composerSummary(after, node, context).action);
    if (!old) lines.push(c.added(action, detail(after, node)));
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (P1-03): an edit is said as what changed, before → after ("Supply: 0,1 → 0,2 USDC").
    else if (JSON.stringify(old) !== JSON.stringify(node)) { const change = beforeAfter(before, old, after, node, context, language, whole);
      lines.push(change ? c.edited(action, change) : c.updated(action, detail(after, node))); }
  }
  for (const node of composerActions(before)) if (!after.nodes.some(item => item.nodeId === node.nodeId)) lines.push(c.removed(label(language, composerSummary(before, node, context).action)));
  return lines;
}
/** An exact amount as the language writes it (Portuguese: decimal comma); a label that is not an amount is translated as it is. */
const shownAmount = (value: string, language: ConversationLanguage) => /^\d/.test(value) ? language === 'PT' ? value.replace(/^(\d+)\.(\d+)/, '$1,$2') : value
  : label(language, value);
/**
 * P1-03: what changed in an edited step, before → after, from its card (amount, pair, network, provider): "0,1 → 0,2 USDC" when only the amount of
 * the same token changed. Null when nothing the card shows changed (e.g. only its slippage): the step is then said as updated.
 */
function beforeAfter(before: Workflow, old: Workflow['nodes'][number], after: Workflow, node: Workflow['nodes'][number], context: ReviewContext,
  language: ConversationLanguage, whole: boolean): string | null {
  const parts = (workflow: Workflow, item: Workflow['nodes'][number]) => {
    const card = composerSummary(workflow, item, context);
    return { amount: card.amount === 'Amount not available' ? null : card.amount, pair: card.bridgePair ?? card.detail ?? null,
      chain: card.chain.replace(/ \(\d+\)$/g, ''), provider: statedProvider(item, card.provider) };
  };
  const was = parts(before, old), now = parts(after, node), changes: string[] = [];
  if (was.amount && now.amount && was.amount !== now.amount) {
    const unit = (value: string) => /^\d\S*\s+(\S+)$/.exec(value)?.[1] ?? null, same = unit(was.amount) !== null && unit(was.amount) === unit(now.amount);
    changes.push(same ? `${shownAmount(was.amount.replace(/\s+\S+$/, ''), language)} → ${shownAmount(now.amount.replace(/\s+\S+$/, ''), language)} ${unit(now.amount)}`
      : `${shownAmount(was.amount, language)} → ${shownAmount(now.amount, language)}`);
  }
  for (const key of ['pair', 'chain', 'provider'] as const) {
    const from = was[key], to = now[key];
    if (from && to && from !== to) changes.push(`${label(language, from)} → ${label(language, to)}`);
  }
  if (whole) {
    const unseen = (workflow: Workflow) => {
      const detail = workflowSteps(workflow, context).find(step => step.nodeId === node.nodeId)?.detail, input = (detail && 'input' in detail ? detail.input : detail ?? {}) as { readonly recipient?: unknown; readonly beneficiary?: unknown; readonly slippage?: unknown }, paid = input.recipient ?? input.beneficiary;
      return { paid: typeof paid === 'string' && paid && paid !== 'CONNECTED_OWNER' ? paid : null, slippage: /^\d{1,5}$/.test(String(input.slippage)) ? `${Number(input.slippage) / 100}%` : null };
    };
    const from = unseen(before), to = unseen(after), whose = (address: string | null) => address ? `${address.slice(0, 6)}…${address.slice(-4)}` : label(language, 'your wallet');
    if ((from.paid ?? '').toLowerCase() !== (to.paid ?? '').toLowerCase()) changes.push(`${whose(from.paid)} → ${whose(to.paid)}`);
    if (from.slippage && to.slippage && from.slippage !== to.slippage) changes.push(`slippage ${shownAmount(from.slippage, language)} → ${shownAmount(to.slippage, language)}`);
  }
  return changes.length ? changes.join(' · ') : null;
}
/** P1-03: the visible steps a chat change added or edited (the cards the Canvas highlights), in plan order. */
export function chatChangedSteps(before: Pick<Workflow, 'nodes'>, after: Workflow): string[] {
  return composerActions(after).filter(node => { const old = before.nodes.find(item => item.nodeId === node.nodeId); return !old || JSON.stringify(old) !== JSON.stringify(node); })
    .map(node => node.nodeId);
}
/**
 * P1-03: the other steps an edit of existing steps affects, each named with what that means. A step that spends an edited step's output (its input
 * references that output, a resource edge links them, or the sequence funds it with that step's delivery) is an enforceable financial dependency:
 * its amount is recalculated at the next review. A step that only runs after it keeps its own values, so nothing is said of it (P05). Added and removed
 * steps are said by `describeChatChange` itself.
 */
export function chatChangeDependents(before: Workflow, after: Workflow, context: ReviewContext, language: ConversationLanguage, fundedBy: ReadonlyMap<string, readonly string[]> = new Map()): string[] {
  const c = conversationCopy(language), ordered = composerActions(after);
  const edited = new Set(ordered.filter(node => { const old = before.nodes.find(item => item.nodeId === node.nodeId); return old && JSON.stringify(old) !== JSON.stringify(node); })
    .map(node => node.nodeId));
  // BUILD-FLOFI-UFA-004: what completes a payment was worked out for the plan as it was. A change of one step leaves the others as they are, and the person is told so.
  const kept = before.nodes.some(exactAmount) && ordered.length > 0 && (edited.size > 0 && ordered.length > 1 || ordered.length < composerActions(before).length) ? [c.othersKept] : [];
  if (!edited.size) return kept;
  const lines: string[] = [...kept];
  for (const [index, node] of ordered.entries()) {
    if (edited.has(node.nodeId)) continue;
    const spends = [...edited].some(id => node.inputs.some(input => input.kind === 'OUTPUT_REFERENCE' && input.value.nodeId === id)
      || after.resourceEdges.some(edge => edge.fromNodeId === id && edge.toNodeId === node.nodeId) || (fundedBy.get(node.nodeId) ?? []).includes(id));
    const action = label(language, composerSummary(after, node, context).action);
    if (spends) lines.push(c.spendsOutput(index + 1, action));
  }
  return lines;
}

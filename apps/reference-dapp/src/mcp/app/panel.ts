// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MCP Apps approval wrapper. Authenticated tool metadata stays private to the UI. The wrapper can embed FloFi's existing
 * signing runtime on a fixed, trusted same-origin path, or explicitly open the minimal external signing page. It never signs.
 * Embedded signing requires host framing support and a compatible wallet provider; no vendor acceptance is inferred.
 * Status and verified receipts still come from the app-only progress tool, never from iframe messages.
 */
import { trustedFlofiUrl } from '../../platform/navigation.ts';

// BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: hosts cache a panel by its URI, so the bounded signing frame and state-aware panel ship under a
// new one (flofi-mcp review). The earlier URIs stay registered and serve the same document for existing conversations.
// Old resource URIs stay readable by existing conversations.
export const PANEL_URI = 'ui://flofi/approval-panel-chat-first-v4.html';
export const NATIVE_SIGNING_PANEL_URI = 'ui://flofi/approval-panel-chat-first-v3.html';
export const PREVIOUS_PANEL_URI = 'ui://flofi/approval-panel-chat-first-v2.html';
export const OLDER_PANEL_URI = 'ui://flofi/approval-panel-chat-first-v1.html';
export const LEGACY_PANEL_URI = 'ui://flofi/approval-panel.html';
export const PANEL_MIME = 'text/html;profile=mcp-app';
/**
 * BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: `frameAncestors` are the exact origins `/mcp/approve` accepts as ancestors (its
 * `frame-ancestors`, `server/embedded-approval.ts`). The panel compares them with its own frame chain only to fail fast with a precise, public
 * diagnostic when the host's chain cannot be allowed; the browser's own CSP check stays the authority either way.
 */
export type PanelSettings = { readonly origin: string; readonly inFrameProbeHosts: readonly string[]; readonly frameAncestors?: readonly string[] };
export type PanelLanguage = 'EN' | 'PT';
export type PanelPhase = 'REVIEW' | 'AWAITING_WALLET' | 'IN_PROGRESS' | 'COMPLETED' | 'ATTENTION' | 'ENDED' | 'UNKNOWN' | 'NOT_SHARED';
export type PanelPresentation = { readonly phase: PanelPhase; readonly heading: string; readonly notice: string; readonly badge: string;
  /** No further read can change what this panel shows (polling stops); a run that can still change is never done. */
  readonly done: boolean; readonly actionable: boolean };

/**
 * BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001 (incident 9): what the panel's heading, badge and notice say. They follow the server's own
 * canonical lifecycle (`conversationState`, `platform/conversation-state.ts`, which `get_execution_progress` returns) so the panel never words a
 * state differently from what the model and the other channels are told (flofi-mcp review). Only before the first read does it fall back to the
 * approval status. "Review …" is said only while nothing reached the owner's signing flow. Serialized into the panel
 * (`Function.prototype.toString`): self-contained, no imports, no closure over module scope.
 */
export function panelPresentation(input: { readonly status: string; readonly progress: Record<string, unknown> | null; readonly action: string | null;
  readonly language: PanelLanguage }): PanelPresentation {
  const pt = input.language === 'PT';
  const t = (en: string, ptText: string) => pt ? ptText : en;
  const progress = input.progress ?? {}, status = String(progress.status ?? input.status);
  const cs = progress.conversationState && typeof progress.conversationState === 'object' ? progress.conversationState as Record<string, unknown> : null;
  const state = cs ? String(cs.state ?? '') : '', reason = cs ? String(cs.reason ?? '') : '', final = cs?.final === true;
  const run = progress.workflowRun && typeof progress.workflowRun === 'object' ? progress.workflowRun as Record<string, unknown> : null;
  /** Whether a step of it reconciled; a run whose steps are not shared here says nothing against it. */
  const reconciled = !run || !Array.isArray(run.steps) || !run.steps.length || run.steps.some(step => (step as { state?: unknown } | null)?.state === 'RECONCILED');
  const ACTIONS: Record<string, [string, string]> = { swap: ['swap', 'troca'], bridge: ['bridge', 'ponte'], transfer: ['transfer', 'transferência'], supply: ['supply', 'depósito'],
    borrow: ['borrow', 'empréstimo'], repay: ['repayment', 'pagamento'], withdraw: ['withdrawal', 'saque'], add_liquidity: ['liquidity', 'liquidez'] };
  const named = input.action ? ACTIONS[input.action] ?? [input.action, input.action] : null;
  const open = status === 'PENDING' || status === 'CLAIMED';
  const make = (phase: PanelPhase, heading: string, notice: string, badge: string, done: boolean, actionable = false): PanelPresentation =>
    ({ phase, heading, notice, badge, done, actionable: actionable && open });
  const review = () => make('REVIEW', named ? t(`Review ${named[0]}`, `Revisar ${named[1]}`) : t('Review your operation', 'Revisar sua operação'),
    t('Nothing is authorized yet. Only your own wallet can sign, after a fresh simulation and review.',
      'Nada está autorizado ainda. Só a sua carteira pode assinar, depois de uma simulação recente e da revisão.'), t('Waiting for you', 'Aguardando você'), false, true);
  const awaiting = () => make('AWAITING_WALLET', t('Waiting for your wallet', 'Aguardando sua carteira'), t('Check the fresh simulation, then confirm in your wallet. This panel follows the recorded result.',
    'Confira a simulação recente e confirme na sua carteira. Este painel acompanha o resultado registrado.'), t('Awaiting signature', 'Aguardando assinatura'), false, true);
  const ENDED: Record<string, [string, string]> = { EXPIRED: ['Expired', 'Expirada'], SUPERSEDED: ['Replaced by a newer request', 'Substituída por um pedido mais recente'],
    REVOKED: ['Withdrawn', 'Retirada'], STALE: ['No longer reproducible', 'Não é mais reproduzível'], CANCELLED: ['Ended', 'Encerrado'] };
  const OBSERVING: Readonly<Record<string, readonly [string, string]>> = {
    UNIVERSAL_PROVIDER_PROCESSING: ['The provider is processing the operation.', 'O provedor está processando a operação.'],
    UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS: ['Awaiting Bitcoin network confirmations.', 'Aguardando confirmações da rede Bitcoin.'],
    UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED: ['The provider rejected the operation. A refund is expected.', 'O provedor recusou a operação. O reembolso é esperado.'],
    UNIVERSAL_REFUND_NOT_OBSERVED: ['The provider reported a refund. FloFi is verifying it on chain.', 'O provedor informou um reembolso. A FloFi está verificando na rede.'],
  };
  // MASTER-003 (P08): a Circle-paid operation the network left out of its time window (`userFacingError`, the same words).
  const LEFT_OUT: Readonly<Record<string, readonly [string, string]>> = {
    CIRCLE_OPERATION_NOT_INCLUDED: ['The network did not include this request before its time window ended, so its steps did not run and can no longer run. If the network still includes it, its network fee is charged in USDC.',
      'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Se a rede ainda o incluir, a taxa de rede dele é cobrada em USDC.'],
    CIRCLE_OPERATION_NOT_INCLUDED_UPGRADE: ['The network did not include this request before its time window ended, so its steps did not run and can no longer run. If the network still includes it, your address is upgraded and its network fee is charged in USDC.',
      'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Se a rede ainda o incluir, o seu endereço é atualizado e a taxa de rede é cobrada em USDC.'],
    CIRCLE_OPERATION_INCLUDED_LATE: ['The network included this request only after its time window ended, so its steps did not run and can no longer run. Its network fee was charged in USDC.',
      'A rede só incluiu este pedido depois de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. A taxa de rede dele foi cobrada em USDC.'],
    CIRCLE_OPERATION_INCLUDED_LATE_UPGRADE: ['The network included this request only after its time window ended, so its steps did not run and can no longer run. Your address was upgraded and its network fee was charged in USDC.',
      'A rede só incluiu este pedido depois de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. O seu endereço foi atualizado e a taxa de rede foi cobrada em USDC.'],
    CIRCLE_OPERATION_CANCELLED: ['The network did not include this request before its time window ended, so its steps did not run and can no longer run. You cancelled it, so its network fee can no longer be charged.',
      'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Você o cancelou, então a taxa de rede dele não pode mais ser cobrada.'],
    CIRCLE_OPERATION_NUMBER_USED: ['The network did not include this request before its time window ended, so its steps did not run and can no longer run. Since then either you cancelled it, or the network included it and charged its network fee in USDC: FloFi could not find which.',
      'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Depois disso, ou você o cancelou, ou a rede o incluiu e cobrou a taxa de rede dele em USDC: a FloFi não conseguiu descobrir qual dos dois.'],
    CIRCLE_OPERATION_NUMBER_USED_UPGRADE: ['The network did not include this request before its time window ended, so its steps did not run and can no longer run. Since then either you cancelled it, or the network included it, upgraded your address and charged its network fee in USDC: FloFi could not find which.',
      'A rede não incluiu este pedido antes de o prazo dele acabar, então as etapas dele não foram executadas e não podem mais ser. Depois disso, ou você o cancelou, ou a rede o incluiu, atualizou o seu endereço e cobrou a taxa de rede dele em USDC: a FloFi não conseguiu descobrir qual dos dois.'],
  };
  const leftOut = Object.hasOwn(LEFT_OUT, reason) ? t(...LEFT_OUT[reason]!) : null;
  if (!cs) {
    if (ENDED[status]) return make('ENDED', t(ENDED[status]![0], ENDED[status]![1]), t('This approval can no longer be authorized. Ask for a new proposal to continue.',
      'Esta aprovação não pode mais ser autorizada. Peça uma nova proposta para continuar.'), t(ENDED[status]![0], ENDED[status]![1]), true);
    return status === 'PENDING' ? review() : make('UNKNOWN', t('Checking the status', 'Verificando o status'), t('FloFi is reading the recorded status of this approval.',
      'A FloFi está lendo o status registrado desta aprovação.'), t('Checking', 'Verificando'), false, true);
  }
  switch (state) {
    case 'CONFIRMED': return make('COMPLETED', t('Completed', 'Concluído'), t('Reconciled on chain by FloFi. Nothing else needs your wallet.',
      'Reconciliado na rede pela FloFi. Nada mais precisa da sua carteira.'), t('Completed', 'Concluído'), final);
    case 'REFUNDED': return make('ENDED', t('Refunded', 'Reembolsado'), t('FloFi verified that the source funds were returned.',
      'A FloFi verificou que os fundos de origem foram devolvidos.'), t('Refunded', 'Reembolsado'), final);
    case 'SUBMITTED': case 'PENDING_CONFIRMATION': return make('IN_PROGRESS', t('Confirming on chain', 'Confirmando na rede'),
      Object.hasOwn(OBSERVING, reason) ? t(...OBSERVING[reason]!) : reason === 'WALLET_BATCH_REPORT_PENDING' ? t('Your wallet was asked to send this batch. Reopen FloFi in this browser so your wallet can report it; never sign it again.',
        'A carteira foi chamada para enviar este lote. Reabra a FloFi neste navegador para a carteira informá-lo; nunca assine de novo.')
        : t('FloFi follows the network and reconciles automatically. Nothing is sent again.', 'A FloFi acompanha a rede e reconcilia automaticamente. Nada é enviado de novo.'),
      t('In progress', 'Em andamento'), false, reason === 'WALLET_BATCH_REPORT_PENDING');
    case 'PARTIALLY_EXECUTED': return make('ATTENTION', t('Partially completed', 'Parcialmente concluído'), !reconciled
      ? t('An earlier step was already sent, and FloFi keeps checking it. Check what stopped before any other action.', 'Uma etapa anterior já foi enviada, e a FloFi continua verificando-a. Verifique o que parou antes de qualquer outra ação.') + (leftOut ? ` ${leftOut}` : '') : leftOut
      ? `${t('Some steps reconciled and stay done.', 'Algumas etapas foram reconciliadas e continuam feitas.')} ${leftOut}`
      : t('Some steps reconciled and stay done. Check what stopped before any other action.',
        'Algumas etapas foram reconciliadas e continuam feitas. Verifique o que parou antes de qualquer outra ação.'), t('Partially completed', 'Parcialmente concluído'), final, !final);
    case 'NEEDS_ATTENTION': return make('ATTENTION', t('Needs your attention', 'Precisa da sua atenção'), reason === 'BATCH_OUTCOME_UNKNOWN' || reason === 'OUTCOME_NOT_PROVEN'
      ? t('A request handed to your wallet may have executed. Check your wallet\'s activity before any other action; FloFi never sends it again.',
        'Um pedido entregue à sua carteira pode ter sido executado. Verifique a atividade da carteira antes de qualquer outra ação; a FloFi nunca o envia de novo.')
      : t('Something may already have been sent. Check the status before any other action; FloFi never sends it again.',
        'Algo pode já ter sido enviado. Verifique o status antes de qualquer outra ação; a FloFi nunca envia de novo.'), t('Needs attention', 'Precisa de atenção'), false, true);
    case 'FAILED': return make('ENDED', t('Failed', 'Falhou'), leftOut
      ?? t('This operation did not complete. Check its details before trying again.',
        'Esta operação não foi concluída. Verifique os detalhes antes de tentar de novo.'), t('Failed', 'Falhou'), final);
    case 'CANCELLED': case 'EXPIRED': { const words = ENDED[reason] ?? ENDED[state] ?? ENDED.CANCELLED!;
      return make('ENDED', t(words[0], words[1]), t('Nothing more will be requested from your wallet for this proposal. Ask for a new proposal to continue.',
        'Nada mais será pedido à sua carteira para esta proposta. Peça uma nova proposta para continuar.'), t(words[0], words[1]), final); }
    case 'AWAITING_SIGNATURE': return awaiting();
    case 'STATUS_UNKNOWN': return reason === 'NOT_SHARED'
      ? make('NOT_SHARED', t('In your FloFi signing flow', 'No seu fluxo de assinatura FloFi'), t('Status sharing is off, so this chat cannot see what ran. Open FloFi to check.',
        'O compartilhamento de status está desligado; este chat não vê o que foi executado. Abra a FloFi para verificar.'), t('Shared status off', 'Status não compartilhado'), false, true)
      : make('UNKNOWN', t('Status unknown', 'Status desconhecido'), t('The status could not be confirmed now, which is not evidence that nothing was sent. FloFi keeps checking.',
        'O status não pôde ser confirmado agora, o que não prova que nada foi enviado. A FloFi continua verificando.'), t('Unknown', 'Desconhecido'), false, true);
    default: return status === 'PENDING' ? review() : awaiting();
  }
}
/**
 * The panel's browser program. It is serialized with `Function.prototype.toString`, so it must stay self-contained: no imports,
 * no closure over module scope, only browser globals. Strings from the server are rendered with `textContent`, never as HTML.
 */
export function panelMain(settings: PanelSettings, trustedUrl: typeof trustedFlofiUrl, present: typeof panelPresentation): void {
  type Json = Record<string, unknown>;
  type Step = { index: number; action: string; network: string; destinationNetwork: string | null; protocol: string; kind: string };
  type Approval = { approvalId: string; approvalUrl?: string; workflowHash: string; expiresAt: string; status: string; networkEnvironment: string; fundsClass: string;
    steps: Step[]; authority: string; requires?: string[]; summary?: string; walletNamespace?: string; nativeSigning?: { wallets?: string[] } };
  // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the approval's native wallet signing session, as get_execution_progress reports it (public facts only).
  type WalletSigning = { wallet: string; state: string; outcome: { code?: string | null; afterSignature?: boolean; text?: { EN?: string; PT?: string } } | null };
  type WalletPanel = { sessionId: string; reviewRef: string | null; review: { lines?: { EN?: string[]; PT?: string[] } } | null };
  const isWalletPanel = (value: unknown): value is WalletPanel => !!value && typeof value === 'object' && /^nsg_[a-z2-7]{26}$/.test(String((value as Json).sessionId));
  const WALLET_NAMES: Record<string, string> = { phantom: 'Phantom', solflare: 'Solflare' };
  // Only the wallets' own official universal-link hosts (the server chose the method): anything else from a tool result is refused.
  const walletRequestUrl = (value: unknown): string | null => typeof value === 'string' && value.length <= 8_000
    && /^https:\/\/(?:phantom\.com|solflare\.com)\/ul\/v1\/[A-Za-z]{1,32}\?[A-Za-z0-9%._~=&+-]+$/.test(value) ? value : null;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timeout: ReturnType<typeof setTimeout> }>();
  type Visual = { tree: Json; width: number; height: number; alt: string };
  // BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: the signing frame's own lifecycle (never an indefinite "opening" state), the panel's
  // language (the host's locale), and the last frame diagnostic (public facts only: origins and a closed code).
  const view: { approval: Approval | null; progress: Json | null; error: string | null; host: string; opened: string | null; probe: Json | null; reported: string;
    visual: Visual | null; language: 'EN' | 'PT'; frame: 'none' | 'loading' | 'shown' | 'failed'; diagnostic: Json | null; walletSigning: WalletSigning | null; walletPanel: WalletPanel | null; walletNote: string | null } = { approval: null, progress: null, error: null,
    host: '', opened: null, probe: null, reported: '', visual: null, language: /^pt\b/i.test(navigator.language || '') ? 'PT' : 'EN', frame: 'none', diagnostic: null, walletSigning: null, walletPanel: null, walletNote: null };
  const L = (en: string, pt: string) => view.language === 'PT' ? pt : en;
  const languageOf = (locale: unknown) => typeof locale === 'string' && locale ? (/^pt\b/i.test(locale) ? 'PT' as const : 'EN' as const) : null;
  let nextId = 1, timer: ReturnType<typeof setTimeout> | null = null, polls = 0;
  let opening = false, disposed = false, reportedFor = '';
  let signingFrame: HTMLIFrameElement | null = null;
  let frameTimeout: ReturnType<typeof setTimeout> | null = null;
  const closeFrame = () => { if (frameTimeout) clearTimeout(frameTimeout); frameTimeout = null; signingFrame?.remove(); signingFrame = null;
    if (view.frame !== 'failed') view.frame = 'none'; };
  /**
   * The origins of this panel's frame chain that `/mcp/approve` does not list as ancestors (an opaque origin never matches). Chromium and WebKit
   * expose the chain (`location.ancestorOrigins`); elsewhere only the panel's own origin is known. Diagnostics and a faster, truthful failure only:
   * the frame is still created, and the browser's CSP check decides.
   */
  const frameChain = (): { readonly chain: string[]; readonly blocked: string[] } => {
    const ancestors = (location as unknown as { ancestorOrigins?: { length: number; [index: number]: string } }).ancestorOrigins;
    const chain = [location.origin, ...ancestors ? Array.from({ length: ancestors.length }, (_, index) => String(ancestors[index])) : []].slice(0, 8);
    const allowed = settings.frameAncestors ?? [];
    // flofi-security review: a masked ancestor ("null", e.g. under a no-referrer container) is unknown, not refused: only a named origin that is
    // not listed shortens the wait, so a frame the browser would allow is never torn down early.
    return { chain, blocked: allowed.length ? chain.filter(origin => origin !== 'null' && !allowed.includes(origin)) : [] };
  };
  const failFrame = (frame: HTMLIFrameElement, code: string) => {
    if (signingFrame !== frame || !frame.hidden) return;
    const chain = frameChain();
    closeFrame(); view.frame = 'failed';
    view.diagnostic = { code, frameChain: chain.chain, notAllowed: chain.blocked, host: view.host || 'unknown', checkedAt: new Date().toISOString() };
    // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the same public facts (origins and a closed code) to FloFi's logs, so the operator can allow a host's real
    // frame chain from evidence. Best effort, once per approval; nothing about the owner or the proposal.
    if (view.approval && reportedFor !== view.approval.approvalId) {
      reportedFor = view.approval.approvalId;
      void callTool('report_panel_diagnostic', { approvalId: view.approval.approvalId, code, frameChain: chain.chain, host: (view.host || 'unknown').replace(/[^A-Za-z0-9 ._-]/g, '_').slice(0, 64) })
        .catch(() => undefined);
    }
    view.error = code === 'HOST_FRAME_ORIGIN_NOT_ALLOWED'
      ? L('This chat runs the panel from an origin FloFi does not yet allow for in-chat signing, so your wallet review could not open here. Nothing was authorized.',
        'Este chat executa o painel numa origem que a FloFi ainda não permite para assinatura no chat, então a revisão da carteira não abriu aqui. Nada foi autorizado.')
      : L('This chat could not load the in-chat signing surface. Nothing was authorized by opening it.',
        'Este chat não conseguiu carregar a assinatura no chat. Nada foi autorizado ao abri-la.');
    render();
  };
  const post = (message: Json) => window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
  const request = (method: string, params: Json, waitMs = 30_000) => new Promise<unknown>((resolve, reject) => {
    const id = nextId++;
    const timeout = setTimeout(() => { if (pending.delete(id)) reject(new Error('HOST_TIMEOUT')); }, waitMs);
    pending.set(id, { resolve, reject, timeout });
    post({ id, method, params });
  });
  // A wallet step may take the server's whole write budget (simulation, Review acceptance, preparation): the panel waits for it, never past it.
  const callTool = async (name: string, args: Json, waitMs = 30_000): Promise<Json> => {
    const result = await request('tools/call', { name, arguments: args }, waitMs) as { structuredContent?: Json; isError?: boolean; _meta?: Json };
    const content = result?.structuredContent ?? {};
    if (result?.isError || content.ok !== true) throw new Error(typeof content.code === 'string' ? content.code : 'TOOL_FAILED');
    // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the wallet request and the owner's Review reach this panel only through `_meta` (never model context).
    const links = result?._meta?.['flofi/approval'], wallet = result?._meta?.['flofi/wallet'] as Json | undefined;
    const withWallet = wallet && typeof wallet === 'object' ? { ...content, walletUrl: wallet.walletUrl, walletPanel: wallet.session } : content;
    return links && typeof links === 'object' ? { ...withWallet, approvalUrl: (links as Json).approvalUrl, walletLinks: (links as Json).walletLinks } : withWallet;
  };
  const el = (tag: string, text?: string, className?: string) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (label: string, onClick: () => void, primary = false) => {
    const node = el('button', label, primary ? 'primary' : 'secondary') as HTMLButtonElement;
    node.type = 'button'; node.addEventListener('click', onClick);
    node.disabled = opening;
    return node;
  };
  // The workflow visual: only the style properties the shared layout uses, only plain values (no url(), no var(), no expressions).
  const STYLE_KEYS = new Set(['display', 'flexDirection', 'alignItems', 'justifyContent', 'height', 'width', 'lineHeight', 'fontSize', 'color', 'whiteSpace', 'overflow',
    'textOverflow', 'flexShrink', 'flexGrow', 'minWidth', 'marginLeft', 'marginRight', 'marginTop', 'marginBottom', 'padding', 'backgroundColor', 'border',
    'borderRadius', 'letterSpacing', 'fontFamily']);
  const styleValue = (value: unknown) => {
    const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value : null;
    return text !== null && /^[#a-zA-Z0-9 .,%-]{0,80}$/.test(text) ? text : null;
  };
  const paint = (node: unknown, depth = 0): HTMLElement | null => {
    const n = node as { type?: unknown; props?: { style?: unknown; children?: unknown } } | null;
    if (depth > 12 || !n || n.type !== 'div') return null;
    const out = document.createElement('div');
    for (const [key, value] of Object.entries(n.props?.style && typeof n.props.style === 'object' ? n.props.style as Json : {})) {
      const text = styleValue(value);
      if (STYLE_KEYS.has(key) && text !== null) out.style.setProperty(key.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`), text);
    }
    const children = n.props?.children;
    if (typeof children === 'string') out.textContent = children;
    else if (Array.isArray(children)) for (const child of children.slice(0, 400)) { const painted = paint(child, depth + 1); if (painted) out.append(painted); }
    return out;
  };
  const isVisual = (value: unknown): value is Visual => !!value && typeof value === 'object' && typeof (value as Json).alt === 'string'
    && typeof (value as Json).width === 'number' && typeof (value as Json).height === 'number' && !!(value as Json).tree;
  /** The visual in a frame of the panel's width: scaled down (never up), labelled with its text alternative. */
  function figure(visual: Visual, root: HTMLElement) {
    const frame = el('div', undefined, 'visual'), painted = paint(visual.tree);
    if (!painted) return;
    frame.setAttribute('role', 'img'); frame.setAttribute('aria-label', visual.alt);
    painted.setAttribute('aria-hidden', 'true'); painted.style.transformOrigin = 'top left';
    frame.append(painted); root.append(frame);
    const scale = Math.min(1, (frame.clientWidth || visual.width) / visual.width);
    painted.style.transform = `scale(${scale})`;
    frame.style.height = `${Math.ceil(visual.height * scale)}px`;
  }
  const isApproval = (value: unknown): value is Approval => !!value && typeof value === 'object' && typeof (value as Json).approvalId === 'string' &&
    /^apr_[a-z2-7]{26}$/.test(String((value as Json).approvalId)) && Array.isArray((value as Json).steps);
  const terminal = (status: unknown) => ['EXPIRED', 'SUPERSEDED', 'REVOKED', 'STALE'].includes(String(status));
  const approvalLink = (value: unknown, approvalId: string, privateLink: boolean): URL | null => {
    const url = trustedUrl(value, settings.origin);
    return url && url.href === `${settings.origin}/approve${url.hash}` && (privateLink
      ? /^#flofi_hs_[A-Za-z0-9_-]{43}$/.test(url.hash) : url.hash === `#${approvalId}`) ? url : null;
  };
  const receipt = (run: Json): string | null => {
    if (run.reconciled !== true && !(run.status === 'REFUNDED' && run.refundVerified === true) || typeof run.receiptUrl !== 'string' || typeof run.executionId !== 'string') return null;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(run.executionId)) return null;
    const url = trustedUrl(run.receiptUrl, settings.origin);
    return url?.href === `${settings.origin}/app/dashboard/runs/${encodeURIComponent(run.executionId)}` ? url.href : null;
  };

  /** Opens a FloFi URL through the host (MCP Apps `ui/open-link`; ChatGPT's `openExternal` when the standard call is refused). */
  async function openLink(url: string) {
    try { const result = await request('ui/open-link', { url }) as { isError?: boolean } | undefined;
      if (result?.isError) throw new Error('OPEN_LINK_REFUSED'); return; }
    catch {
      const openai = (window as unknown as { openai?: { openExternal?: (input: { href: string; redirectUrl: false }) => unknown } }).openai;
      if (openai?.openExternal) { await openai.openExternal({ href: url, redirectUrl: false }); return; }
      throw new Error('OPEN_LINK_REFUSED');
    }
  }
  async function connect(target: 'chat' | 'window' | 'phantom' | 'metamask') {
    if (!view.approval || opening) return;
    const approvalId = view.approval.approvalId;
    opening = true; view.error = null; render();
    try {
      const session = await callTool('open_approval_session', { approvalId });
      if (disposed || view.approval?.approvalId !== approvalId) return;
      const links = (session.walletLinks ?? {}) as Record<string, string>;
      const url = target === 'window' || target === 'chat' ? String(session.approvalUrl) : links[target];
      const approval = approvalLink(session.approvalUrl, approvalId, true);
      if (!approval || session.approvalId !== approvalId) throw new Error('APPROVAL_LINK_INVALID');
      const expected = target === 'window' || target === 'chat' ? approval.href : target === 'metamask'
        ? `https://metamask.app.link/dapp/${approval.origin.replace(/^https?:\/\//, '')}/approve${approval.hash}`
        : `https://phantom.com/ul/browse/${encodeURIComponent(approval.origin + '/approve')}?ref=${encodeURIComponent(settings.origin)}`;
      if (url !== expected) throw new Error('APPROVAL_LINK_INVALID');
      view.approval.approvalUrl = String(session.approvalUrl);
      if (target === 'chat') {
        // Derive only this fixed same-origin path from the authenticated app-only result, never a model-supplied embed URL.
        closeFrame();
        const frame = document.createElement('iframe');
        frame.title = 'Authorize with your wallet in this chat';
        frame.referrerPolicy = 'no-referrer';
        frame.sandbox.add('allow-scripts', 'allow-same-origin', 'allow-forms');
        frame.src = `${approval.origin}/mcp/approve${approval.hash}`;
        frame.className = 'signing-frame';
        frame.hidden = true;
        // The host's sandbox still applies. No popup, top navigation or delegated signing permission is requested.
        // Bounded: a document that loaded but never answered was refused framing (the browser shows its own error page); a chain FloFi cannot
        // allow fails within seconds; anything else within 25 s. Each says what happened, never an indefinite "opening" notice.
        // The waits never depend on the panel's own chain check (flofi-mcp/security reviews): it only names the failure when one happens.
        frame.addEventListener('load', () => {
          if (signingFrame !== frame || !frame.hidden) return;
          if (frameTimeout) clearTimeout(frameTimeout);
          frameTimeout = setTimeout(() => failFrame(frame, frameChain().blocked.length ? 'HOST_FRAME_ORIGIN_NOT_ALLOWED' : 'HOST_FRAME_BLOCKED'), 10_000);
        });
        document.body.insertBefore(frame, document.getElementById('app')); signingFrame = frame; view.frame = 'loading'; view.diagnostic = null;
        frameTimeout = setTimeout(() => failFrame(frame, frameChain().blocked.length ? 'HOST_FRAME_ORIGIN_NOT_ALLOWED' : 'HOST_FRAME_TIMEOUT'), 25_000);
      } else await openLink(url);
      view.opened = target;
      schedule(2_000);
    } catch (error) { view.error = error instanceof Error ? error.message : 'OPEN_FAILED'; }
    finally { opening = false; }
    render();
  }
  /**
   * BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: signing in the owner's wallet app. FloFi's server speaks the wallet's own deeplink protocol; this panel only
   * opens the wallet request the server returns (official wallet hosts only), shows the Review the server simulated, and passes on the owner's tap.
   */
  async function walletStart(wallet: string) {
    if (!view.approval || opening) return;
    const approvalId = view.approval.approvalId;
    opening = true; view.error = null; view.walletNote = null; render();
    try {
      const started = await callTool('start_wallet_session', { approvalId, wallet, language: view.language }, 55_000);
      const url = walletRequestUrl(started.walletUrl);
      if (!url || disposed || view.approval?.approvalId !== approvalId) throw new Error('WALLET_REQUEST_INVALID');
      view.walletSigning = { wallet, state: 'AWAITING_CONNECT', outcome: null };
      view.walletPanel = isWalletPanel(started.walletPanel) ? started.walletPanel : view.walletPanel;
      polls = 0; schedule(3_000);
      await openLink(url);
    } catch (error) { view.error = error instanceof Error ? error.message : 'WALLET_START_FAILED'; }
    finally { opening = false; }
    render();
  }
  async function walletConfirm() {
    const panel = view.walletPanel, approvalId = view.approval?.approvalId;
    if (!approvalId || !panel?.reviewRef || opening) return;
    opening = true; view.error = null; view.walletNote = null; render();
    try {
      // Bound to exactly the Review this panel shows (its single-use reference); a confirmation repeated returns the same wallet request.
      const confirmed = await callTool('confirm_wallet_review', { approvalId, sessionId: panel.sessionId, reviewRef: panel.reviewRef }, 55_000);
      if (disposed || view.approval?.approvalId !== approvalId) return;
      if (confirmed.refreshed === true) {
        view.walletNote = L('The terms changed since this Review, so your wallet was not asked. Check the new Review below.',
          'Os termos mudaram desde esta Revisão, então a carteira não foi chamada. Confira a nova Revisão abaixo.');
        if (confirmed.walletSigning && typeof confirmed.walletSigning === 'object') view.walletSigning = confirmed.walletSigning as unknown as WalletSigning;
        if (isWalletPanel(confirmed.walletPanel)) view.walletPanel = confirmed.walletPanel;
      } else {
        const url = walletRequestUrl(confirmed.walletUrl);
        if (!url) throw new Error('WALLET_REQUEST_INVALID');
        if (view.walletSigning) view.walletSigning = { ...view.walletSigning, state: 'AWAITING_SIGNATURE' };
        polls = 0; schedule(3_000);
        await openLink(url);
      }
    } catch (error) { view.error = error instanceof Error ? error.message : 'WALLET_CONFIRM_FAILED'; }
    finally { opening = false; }
    render();
  }
  /** The wallet request the session waits for, opened again (a dismissed link prompt, a closed wallet): the same request, never a new one. */
  async function walletReopen() {
    const panel = view.walletPanel, approvalId = view.approval?.approvalId;
    if (!approvalId || !panel || opening) return;
    opening = true; view.error = null; render();
    try {
      const again = await callTool('reopen_wallet_request', { approvalId, sessionId: panel.sessionId });
      const url = walletRequestUrl(again.walletUrl);
      if (!url || disposed || view.approval?.approvalId !== approvalId) throw new Error('WALLET_REQUEST_INVALID');
      await openLink(url);
    } catch (error) { view.error = error instanceof Error ? error.message : 'WALLET_REOPEN_FAILED'; }
    finally { opening = false; }
    render();
  }
  /** Adapter A: report what this frame can do; never request accounts, never sign. */
  function probe() {
    const w = window as unknown as { ethereum?: unknown; solana?: unknown; phantom?: unknown };
    let standardWallets = 0;
    try {
      window.addEventListener('wallet-standard:register-wallet', () => { standardWallets++; }, { once: false });
      window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register: () => { standardWallets++; return () => undefined; } } }));
    } catch { /* events may be blocked */ }
    let popups: string;
    try { const opened = window.open('about:blank', '_blank', 'noopener'); popups = opened === null ? 'BLOCKED_OR_NOOPENER' : 'ALLOWED'; } catch { popups = 'BLOCKED'; }
    const chain = frameChain();
    view.probe = { host: view.host || 'unknown', injectedEvm: typeof w.ethereum === 'object' && w.ethereum !== null, injectedSolanaLegacy: !!(w.solana || w.phantom),
      walletStandard: standardWallets, popups, origin: location.origin, frameChain: chain.chain, notAllowedForSigningFrame: chain.blocked, checkedAt: new Date().toISOString(),
      note: 'Diagnostics only: the signing surface checks its own wallet providers.' };
    render();
  }
  function schedule(delay: number) {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { void poll(); }, delay);
  }
  async function poll() {
    if (disposed || !view.approval || polls++ > 360) return;
    const approvalId = view.approval.approvalId;
    try {
      const progress = await callTool('get_execution_progress', { approvalId });
      if (disposed || view.approval?.approvalId !== approvalId) return;
      view.progress = progress;
      if (progress.statusShared === false && progress.status !== 'PENDING') {
        view.walletSigning = null;
        view.walletPanel = null;
        view.walletNote = null;
      } else {
        view.walletSigning = progress.walletSigning && typeof progress.walletSigning === 'object' ? progress.walletSigning as unknown as WalletSigning : view.walletSigning;
        view.walletPanel = isWalletPanel(progress.walletPanel) ? progress.walletPanel : view.walletPanel;
      }
      view.error = null;
      report();
    } catch (error) { view.error = error instanceof Error ? error.message : 'PROGRESS_FAILED'; }
    render();
    const runs = Array.isArray(view.progress?.runs) ? view.progress!.runs as Json[] : [];
    // BUILD-FLOFI-E2E-RELIABILITY-001: an incomplete run list (a run read failed) is never "done": an unread run may still be in flight.
    const incomplete = view.progress?.runsComplete === false;
    // The server's canonical lifecycle decides when nothing can change any more (its `final`); the older run checks remain for a response without it.
    const done = !incomplete && (view.progress?.conversationState ? presentation().done
      : terminal(view.progress?.status) && !view.progress?.workflowRun || runs.length > 0 && runs.every(r => r.reconciled === true || r.terminal === true));
    // Reconciliation continues server-side whether or not this panel is open; the panel only reads it (automatic, never a signature).
    // A wallet step still open keeps the panel reading quickly; an ended approval never does (a stale session cannot advance).
    const walletActive = !!view.walletSigning && !['SUBMITTED', 'ENDED'].includes(view.walletSigning.state) && !terminal(view.progress?.status ?? view.approval?.status);
    if (!done || walletActive) schedule(walletActive ? 3_000 : view.opened || view.frame === 'shown' ? 5_000 : 15_000);
  }
  const presentation = () => present({ status: String(view.approval?.status ?? ''), progress: view.progress, language: view.language,
    action: view.approval && view.approval.steps.length === 1 ? view.approval.steps[0]!.action : null });
  /** Status and evidence back to the conversation: public facts only (ids, states, environment, bundle hash). */
  function report() {
    const progress = view.progress;
    if (!progress) return;
    // Explicit projection: even a malformed progress response cannot smuggle a capability/payload into model context.
    const token = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(v) && !v.startsWith('flofi_') ? v : null;
    const hash = (v: unknown) => typeof v === 'string' && /^(?:0x|sha256:)[0-9a-f]{64}$/.test(v) ? v : null;
    const runs = (Array.isArray(progress.runs) ? progress.runs as Json[] : []).filter(r => r && typeof r === 'object').map(r => ({
      executionId: token(r.executionId), flow: token(r.flow), status: token(r.status), reconciled: r.reconciled === true,
      terminal: r.terminal === true, evidenceEnvironment: token(r.evidenceEnvironment), evidenceBundleHash: hash(r.evidenceBundleHash), receiptUrl: receipt(r) }));
    // BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: a run approval (one step or several) reports its run's state, next action and step states.
    const wr = progress.workflowRun && typeof progress.workflowRun === 'object' ? progress.workflowRun as Json : null;
    const workflowRun = wr ? { state: token(wr.state), nextAction: token(wr.nextAction), code: token(wr.code), halted: token(wr.halted), steps: (Array.isArray(wr.steps) ? wr.steps as Json[] : []).slice(0, 8)
      .filter(step => step && typeof step === 'object').map(step => {
        const outcome = step.outcome && typeof step.outcome === 'object' ? step.outcome as Json : null;
        const evidence = outcome?.evidence && typeof outcome.evidence === 'object' ? outcome.evidence as Json : null;
        return { index: Number.isInteger(step.index) ? step.index as number : null, action: token(step.action), state: token(stepStatus(step)),
          code: token(step.code), receiptUrl: stepReceipt(step), evidenceEnvironment: token(evidence?.environment), evidenceBundleHash: hash(evidence?.bundleHash) };
      }) } : null;
    const status = token(progress.status), runsComplete = progress.runsComplete !== false, phase = presentation().phase;
    // The canonical lifecycle the model is told to report (closed tokens only); the panel's phase is presentation.
    const csRaw = progress.conversationState && typeof progress.conversationState === 'object' ? progress.conversationState as Json : null;
    const conversationState = csRaw ? { state: token(csRaw.state), final: csRaw.final === true, completed: csRaw.completed === true, nextStep: token(csRaw.nextStep),
      reason: token(csRaw.reason) } : null;
    const ws = view.walletSigning ? { wallet: token(view.walletSigning.wallet), state: token(view.walletSigning.state), code: token(view.walletSigning.outcome?.code) } : null;
    const summary = JSON.stringify({ status, runs, runsComplete, workflowRun, conversationState, ws });
    if (summary === view.reported) return;
    view.reported = summary;
    const lines = [`FloFi approval ${view.approval?.approvalId}: ${String(status)}${conversationState ? `, conversationState ${String(conversationState.state)}${conversationState.reason ? ` (${conversationState.reason})` : ''}, final ${String(conversationState.final)}` : ''}.`, ...runs.map(r =>
      `Run ${String(r.executionId)} (${String(r.flow)}): ${String(r.status)}${r.evidenceEnvironment ? `, evidence ${String(r.evidenceEnvironment)} ${String(r.evidenceBundleHash ?? '')}` : ''}.${r.receiptUrl ? ` Receipt: ${r.receiptUrl}` : ''}`),
      ...workflowRun ? [`Workflow run: ${String(workflowRun.state)}, next ${String(workflowRun.nextAction)}${workflowRun.code ? `, code ${workflowRun.code}` : ''}${workflowRun.halted ? `, halted ${workflowRun.halted}` : ''}.`,
        ...workflowRun.steps.map(step => `Step ${String((step.index ?? 0) + 1)} (${String(step.action)}): ${String(step.state)}${step.code ? ` (${step.code})` : ''}.${step.receiptUrl ? ` Receipt: ${step.receiptUrl}` : ''}${step.evidenceBundleHash ? ` Evidence: ${step.evidenceBundleHash}` : ''}`),
        ...workflowRun.code === 'WALLET_BATCH_OUTCOME_UNKNOWN' || workflowRun.steps.some(step => step.code === 'WALLET_BATCH_OUTCOME_UNKNOWN')
          ? ['A batch handed to the owner\'s wallet may have executed: never report it as not run and never propose it again before the owner checks the wallet activity.'] : []] : [],
      ...runsComplete ? [] : ['Some runs of this approval could not be read now: their state is UNKNOWN — this is not evidence that nothing was sent.'],
      ...ws ? [`Wallet signing (${String(ws.wallet)}): ${String(ws.state)}${ws.code ? ` (${ws.code})` : ''}. The Review and every confirmation happen in the FloFi panel and the owner's wallet; never claim it executed before a reconciled run says so.`] : []];
    void request('ui/update-model-context', { content: [{ type: 'text', text: lines.join(' ') }],
      structuredContent: { flofiApproval: { approvalId: view.approval?.approvalId, status, panelPhase: phase, runs, runsComplete, ...conversationState ? { conversationState } : {},
        ...workflowRun ? { workflowRun } : {} } } }).catch(() => undefined);
  }
  /** A step's verified receipt: only FloFi's own Dashboard run page for that execution (the page itself still requires the owner's wallet). */
  function stepReceipt(step: Json): string | null {
    const outcome = step.outcome && typeof step.outcome === 'object' ? step.outcome as Json : null;
    if (!outcome || typeof outcome.receiptUrl !== 'string' || typeof outcome.executionId !== 'string') return null;
    return receipt({ reconciled: step.state === 'RECONCILED', status: outcome.status,
      refundVerified: stepStatus(step) === 'REFUNDED', receiptUrl: outcome.receiptUrl, executionId: outcome.executionId });
  }
  function stepStatus(step: Json): unknown {
    return step.state === 'FAILED' && step.code === 'BRIDGE_REFUNDED' && step.outcome != null ? 'REFUNDED' : step.state;
  }
  const STEP_STATE: Record<string, [string, string]> = { PENDING: ['Waiting', 'Aguardando'], READY: ['Ready for your wallet', 'Pronto para sua carteira'],
    AWAITING_OWNER: ['Awaiting your signature', 'Aguardando sua assinatura'], DELEGATED: ['Authorized', 'Autorizado'], RECONCILED: ['Reconciled', 'Reconciliado'],
    FAILED: ['Failed', 'Falhou'], REFUNDED: ['Refunded', 'Reembolsado'], UNCERTAIN: ['Outcome unknown: never sent again', 'Resultado desconhecido: nunca reenviado'], SKIPPED: ['Not run', 'Não executado'],
    BLOCKED: ['Blocked', 'Bloqueado'] };
  const STEP_DELIVERED: [string, string] = ['Delivered, awaiting final confirmation', 'Entregue, aguardando confirmação final'];
  // `SKIPPED` means never ran (workflow-runs/state-machine.ts), e.g. the remaining steps of an ended run.

  function render() {
    const root = document.getElementById('app')!;
    root.replaceChildren();
    document.documentElement.lang = view.language === 'PT' ? 'pt-BR' : 'en';
    const a = view.approval;
    if (!a) { root.append(el('p', view.error ? L(`FloFi could not prepare this approval (${view.error}).`, `A FloFi não conseguiu preparar esta aprovação (${view.error}).`)
      : L('Waiting for the FloFi approval…', 'Aguardando a aprovação da FloFi…'), 'muted')); return; }
    const status = String(view.progress?.status ?? a.status), shown = presentation();
    const head = el('div', undefined, 'head'), badge = el('span', shown.badge, 'badge');
    badge.dataset.phase = shown.phase; badge.title = status;
    head.append(el('span', 'FLOFI · APPROVAL', 'eyebrow'), badge);
    root.append(head);
    if (signingFrame?.hidden) root.append(el('p', L('Opening your wallet review in this chat…', 'Abrindo a revisão da carteira neste chat…'), 'notice'));
    if (!signingFrame) root.append(el('h1', shown.heading), el('p', shown.notice, 'notice'));
    if (a.fundsClass === 'REAL_FUNDS') root.append(el('p', L('Real funds: this strategy uses a mainnet.', 'Fundos reais: esta estratégia usa uma mainnet.'), 'warning'));
    if (view.visual && !signingFrame) figure(view.visual, root);
    const facts = el('dl'), technical = el('details');
    technical.append(el('summary', L('Proposal details', 'Detalhes da proposta')));
    const fact = (label: string, value: string) => { facts.append(el('dt', label), el('dd', value)); };
    fact(L('Network', 'Rede'), `${a.networkEnvironment === 'MAINNET' ? 'Mainnet' : L('Public testnet', 'Testnet pública')} · ${[...new Set(a.steps.flatMap(s => [s.network, s.destinationNetwork].filter(Boolean) as string[]))].join(' → ')}`);
    fact(L('Funds', 'Fundos'), a.fundsClass === 'REAL_FUNDS' ? L('Real funds', 'Fundos reais') : L('Test funds', 'Fundos de teste'));
    // The picture shows the steps; the plain list remains for a result without one.
    if (!view.visual) fact(L('Steps', 'Etapas'), a.steps.map(s => `${s.index + 1}. ${s.action} (${s.protocol || s.kind})`).join('  '));
    if (!signingFrame) root.append(facts);
    technical.append(el('p', `Workflow hash: ${a.workflowHash}`), el('p', a.authority));
    if (a.summary) technical.append(el('p', a.summary)); if (!signingFrame) root.append(technical);
    const runs = Array.isArray(view.progress?.runs) ? view.progress!.runs as Json[] : [];
    if (runs.length) {
      const list = el('ul', undefined, 'runs');
      for (const r of runs) {
        const row = el('li', `${String(r.flow)} · ${String(r.status)}${r.evidenceEnvironment ? ` · evidence ${String(r.evidenceEnvironment)}` : ''}`), link = receipt(r);
        if (link) row.append(button(L('View receipt', 'Ver recibo'), () => { void openLink(link).catch(() => { view.error = 'OPEN_LINK_REFUSED'; render(); }); }));
        list.append(row);
      }
      root.append(el('h2', L('Execution', 'Execução')), list);
    }
    // BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: a run approval's steps, in the run's own state vocabulary (one step included).
    const wr = view.progress?.workflowRun && typeof view.progress.workflowRun === 'object' ? view.progress.workflowRun as Json : null;
    const runSteps = wr && Array.isArray(wr.steps) ? (wr.steps as Json[]).slice(0, 8).filter(step => step && typeof step === 'object') : [];
    if (runSteps.length) {
      const list = el('ul', undefined, 'runs');
      for (const step of runSteps) {
        const status = String(stepStatus(step)), words = status === 'UNCERTAIN' && step.code === 'STEP_DELIVERED' ? STEP_DELIVERED : STEP_STATE[status];
        const row = el('li', `${L('Step', 'Etapa')} ${Number(step.index) + 1} · ${String(step.action)} · ${words ? L(words[0], words[1]) : status}`), link = stepReceipt(step);
        if (link) row.append(button(L('View receipt', 'Ver recibo'), () => { void openLink(link).catch(() => { view.error = 'OPEN_LINK_REFUSED'; render(); }); }));
        list.append(row);
      }
      root.append(el('h2', L('Execution', 'Execução')), list);
    }
    // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: the owner's wallet app, with the Review in this panel.
    const signing = view.walletSigning, wallets = (a.nativeSigning?.wallets ?? []).filter(w => WALLET_NAMES[w]);
    if (signing && !signingFrame) {
      const name = WALLET_NAMES[signing.wallet] ?? signing.wallet, box = el('div', undefined, 'notice');
      const panel = view.walletPanel, lines = panel?.review?.lines?.[view.language] ?? panel?.review?.lines?.EN ?? [];
      if (signing.state === 'REVIEW_READY' && lines.length && panel?.reviewRef) {
        for (const line of lines) box.append(el('p', line, 'review-line'));
        root.append(el('h2', L('Review', 'Revisão')), box);
        const confirm = el('div', undefined, 'actions');
        confirm.append(button(L(`Confirm in ${name}`, `Confirmar no ${name}`), () => void walletConfirm(), true));
        root.append(confirm, el('p', L('FloFi posts this operation\'s status and receipt here.', 'A FloFi mostra aqui o status e o recibo desta operação.'), 'muted'));
      } else {
        const words: Record<string, [string, string]> = { AWAITING_CONNECT: [`Approve the connection and the sign-in message in ${name}.`, `Aprove a conexão e a mensagem de login no ${name}.`],
          AWAITING_PROOF: [`Approve the sign-in message in ${name}. It authorizes no transaction.`, `Aprove a mensagem de login no ${name}. Ela não autoriza transação.`],
          PREPARING_REVIEW: ['FloFi is simulating this operation for your wallet…', 'A FloFi está simulando esta operação para a sua carteira…'],
          PREPARING_SIGNATURE: [`Preparing the exact transaction for ${name}…`, `Preparando a transação exata para o ${name}…`],
          AWAITING_SIGNATURE: [`Approve the transaction in ${name}. Only your approval there sends it.`, `Aprove a transação no ${name}. Só a sua aprovação lá a envia.`],
          SUBMITTING: ['Sending the signed transaction once…', 'Enviando a transação assinada uma única vez…'],
          SUBMITTED: ['Signed and handed to the network once (never again). FloFi follows the network and shows the verified result here.',
            'Assinado e entregue à rede uma única vez (nunca de novo). A FloFi acompanha a rede e mostra o resultado verificado aqui.'] };
        const text = signing.state === 'ENDED' ? signing.outcome?.text?.[view.language] ?? L('This wallet request ended.', 'Este pedido à carteira terminou.')
          : words[signing.state] ? L(words[signing.state]![0], words[signing.state]![1]) : L('Checking your wallet request…', 'Verificando o pedido à carteira…');
        root.append(el('p', text, signing.state === 'ENDED' ? 'warning' : 'notice'));
        // The wallet request still open (a dismissed link prompt, a closed app): the same request again, never a new one.
        if (['AWAITING_CONNECT', 'AWAITING_PROOF', 'AWAITING_SIGNATURE'].includes(signing.state) && panel) {
          const again = el('div', undefined, 'actions');
          again.append(button(L(`Open ${name} again`, `Abrir o ${name} de novo`), () => void walletReopen()));
          root.append(again);
        }
        if (signing.state === 'AWAITING_SIGNATURE' && lines.length) { for (const line of lines) box.append(el('p', line, 'review-line')); root.append(box); }
      }
      if (view.walletNote) root.append(el('p', view.walletNote, 'muted'));
    }
    // A new try is offered while the approval is open, and also after a wallet session that ended before anything was signed (the approval is then
    // already in this owner's signing flow: APPLIED). Never after a signature: that outcome is the flow's to report.
    const retry = signing?.state === 'ENDED' && signing.outcome?.afterSignature !== true;
    if (wallets.length && !terminal(status) && !signingFrame && (shown.actionable && (!signing || retry) || status === 'APPLIED' && retry)) {
      const native = el('div', undefined, 'actions');
      native.append(el('span', L('In your wallet app:', 'No app da sua carteira:'), 'muted'));
      for (const wallet of wallets) native.append(button(L(`Sign with ${WALLET_NAMES[wallet]}`, `Assinar com ${WALLET_NAMES[wallet]}`), () => void walletStart(wallet), true));
      root.append(native);
      root.append(el('p', L('FloFi shows the Review here first; then your wallet asks you to confirm the exact transaction. You do not need to open the FloFi website.',
        'A FloFi mostra a Revisão aqui primeiro; depois a sua carteira pede a confirmação da transação exata. Você não precisa abrir o site da FloFi.'), 'muted'));
    }
    if (shown.actionable && !terminal(status)) {
      const actions = el('div', undefined, 'actions');
      if (!signingFrame) actions.append(button(L('Authorize in chat', 'Autorizar no chat'), () => void connect('chat'), true));
      actions.append(button(L('Open FloFi', 'Abrir a FloFi'), () => void connect('window')));
      root.append(actions);
      const mobile = el('div', undefined, 'actions');
      // A wallet deep link opens FloFi's signing page in the wallet's own browser; it is not itself a signature request (incident 2).
      mobile.append(el('span', L('On your phone:', 'No celular:'), 'muted'), a.walletNamespace === 'solana'
        ? button(L('Open FloFi in Phantom', 'Abrir a FloFi no Phantom'), () => void connect('phantom')) : button(L('Open FloFi in MetaMask', 'Abrir a FloFi no MetaMask'), () => void connect('metamask')));
      if (!signingFrame) {
        root.append(mobile);
        root.append(el('p', L('This opens FloFi inside your wallet app\'s browser. Your wallet asks for a signature only after you check the fresh simulation there and choose Authorize in wallet. If the app opens without the review, use the private link below.',
          'Isto abre a FloFi no navegador do app da sua carteira. A carteira só pede assinatura depois que você confere a simulação recente ali e escolhe Autorizar na carteira. Se o app abrir sem a revisão, use o link privado abaixo.'), 'muted'));
        root.append(el('p', L('In-chat authorization needs a wallet that is available in this host. If your wallet is unavailable here, Open FloFi is an optional external fallback; that fallback is not completion inside the chat.',
          'A autorização no chat precisa de uma carteira disponível neste aplicativo. Se a sua carteira não estiver disponível aqui, Abrir a FloFi é uma alternativa externa opcional, que não conclui a operação dentro do chat.'), 'muted'));
      }
    }
    if (status === 'APPLIED' && view.progress?.statusShared === false) {
      // Initial tool content validates the public approval id. The mutable approval URL can carry a consumed signing secret.
      const manage = new URL(`/approve?view=receipt-sharing#${a.approvalId}`, settings.origin);
      root.append(button(L('Manage sharing in FloFi', 'Gerenciar compartilhamento na FloFi'), () => void openLink(manage.href)
        .catch(() => { view.error = 'OPEN_LINK_REFUSED'; render(); })));
    }
    if (!signingFrame && a.approvalUrl && shown.actionable && !terminal(status)) {
      const fallback = el('p', L('Or open this link in a browser with your wallet: ', 'Ou abra este link num navegador com a sua carteira: '), 'muted');
      fallback.append(el('code', a.approvalUrl));
      root.append(fallback);
      if (!a.approvalUrl.includes('flofi_')) root.append(el('p', L('Use the same browser you used to connect FloFi to your assistant.', 'Use o mesmo navegador em que você conectou a FloFi ao seu assistente.'), 'muted'));
    }
    if (view.opened && !signingFrame && shown.phase === 'REVIEW') root.append(el('p', L('Check the fresh simulation and choose Authorize in wallet, then confirm in your wallet. This panel checks the recorded result.',
      'Confira a simulação recente e escolha Autorizar na carteira; depois confirme na sua carteira. Este painel verifica o resultado registrado.'), 'muted'));
    if (!signingFrame && settings.inFrameProbeHosts.includes(view.host)) {
      root.append(button('Check this chat environment (diagnostics)', probe));
      if (view.probe) root.append(el('pre', JSON.stringify(view.probe, null, 1)));
    }
    if (view.error) {
      root.append(el('p', view.error, 'error'));
      // Public facts only (origins and a closed code): what the owner or support needs to allow this host's frame chain.
      if (view.diagnostic) { const d = el('details'); d.append(el('summary', L('Technical details', 'Detalhes técnicos')), el('pre', JSON.stringify(view.diagnostic, null, 1))); root.append(d); }
    }
    if (!shown.done || view.error) root.append(button(L('Refresh status', 'Atualizar status'), () => { polls = 0; void poll(); }));
    post({ method: 'ui/notifications/size-changed', params: { height: document.documentElement.scrollHeight } });
  }

  window.addEventListener('message', event => {
    if (signingFrame && event.source === signingFrame.contentWindow && event.origin === settings.origin
      && event.data?.type === 'flofi/approval-frame' && Number.isFinite(event.data.height)) {
      if (frameTimeout) clearTimeout(frameTimeout); frameTimeout = null;
      const first = signingFrame.hidden;
      signingFrame.hidden = false; view.frame = 'shown';
      // The "opening" notice is the panel's own: re-render once the frame answers, so it never stays on screen beside the open review.
      if (first) render();
      // Keep wallet dialogs within the visible host viewport; the signing document scrolls for longer financial reviews.
      signingFrame.style.height = `${Math.min(900, Math.max(480, Math.min(window.innerHeight, event.data.height)))}px`;
      post({ method: 'ui/notifications/size-changed', params: { height: document.documentElement.scrollHeight } });
      return;
    }
    if (event.source !== window.parent) return;
    const message = event.data as Json & { id?: number; method?: string; params?: Json; result?: unknown; error?: { message?: string } };
    if (!message || message.jsonrpc !== '2.0') return;
    if (typeof message.id === 'number' && pending.has(message.id) && !message.method) {
      const waiter = pending.get(message.id)!; pending.delete(message.id);
      clearTimeout(waiter.timeout);
      if (message.error) waiter.reject(new Error(message.error.message ?? 'HOST_ERROR')); else waiter.resolve(message.result);
      return;
    }
    if (message.method === 'ui/notifications/tool-result') {
      const content = (message.params as { structuredContent?: unknown } | undefined)?.structuredContent;
      // A missing/failed result must clear any prior CTA. The host remains responsible for delivering genuine MCP results.
      view.approval = null; view.visual = null; view.progress = null; view.walletSigning = null; view.walletPanel = null; view.walletNote = null;
      closeFrame();
      if (timer) clearTimeout(timer);
      if (message.params?.isError !== true && (content as Json | undefined)?.ok === true && isApproval(content)) {
        const privateLinks = (message.params?._meta as Json | undefined)?.['flofi/approval'] as Json | undefined;
        const visual = (message.params?._meta as Json | undefined)?.['flofi/visual'];
        const publicUrl = approvalLink(content.approvalUrl, content.approvalId, false);
        const privateUrl = privateLinks ? approvalLink(privateLinks.approvalUrl, content.approvalId, true) : null;
        if (!publicUrl || privateLinks && !privateUrl) view.error = 'APPROVAL_LINK_INVALID';
        else {
          view.approval = { ...content, approvalUrl: privateUrl?.href ?? publicUrl.href };
          view.visual = isVisual(visual) ? visual : null;
          view.error = null; view.reported = ''; polls = 0; schedule(10_000);
        }
      }
      else view.error = typeof (content as Json | undefined)?.code === 'string' ? String((content as Json).code) : 'NO_APPROVAL';
      render();
    } else if (message.method === 'ui/resource-teardown') {
      closeFrame();
      disposed = true; if (timer) clearTimeout(timer);
      for (const waiter of pending.values()) { clearTimeout(waiter.timeout); waiter.reject(new Error('APP_CLOSED')); }
      pending.clear(); if (typeof message.id === 'number') post({ id: message.id, result: {} });
    } else if (message.method === 'ui/notifications/host-context-changed') {
      const params = message.params as { theme?: string; locale?: string } | undefined, theme = params?.theme;
      if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
      const language = languageOf(params?.locale);
      if (language && language !== view.language) { view.language = language; render(); }
    } else if (typeof message.id === 'number' && message.method) {
      post({ id: message.id, error: { code: -32601, message: 'Method not found' } });
    }
  });
  window.addEventListener('resize', () => { if (view.visual) render(); });
  render();
  void request('ui/initialize', { appInfo: { name: 'flofi-approval', version: '1.0.0' }, appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
    protocolVersion: '2026-01-26' }).then(result => {
    const r = result as { hostInfo?: { name?: string }; hostContext?: { theme?: string; locale?: string } } | undefined;
    view.host = String(r?.hostInfo?.name ?? '');
    const openai = (window as unknown as { openai?: { locale?: unknown } }).openai;
    view.language = languageOf(r?.hostContext?.locale) ?? languageOf(openai?.locale) ?? view.language;
    if (r?.hostContext?.theme === 'dark' || r?.hostContext?.theme === 'light') document.documentElement.dataset.theme = r.hostContext.theme;
    post({ method: 'ui/notifications/initialized', params: {} });
    render();
  }).catch(() => { view.error = 'HOST_NOT_MCP_APPS'; render(); });
}

const STYLE = `:root{color-scheme:light dark;--bg:#ffffff;--ink:#14233a;--muted:#52627a;--line:#dce4ef;--soft:#f4f7fb;--blue:#1d5fca;--amber:#915e08;--amber-soft:#fff5de;--red:#a11c29}
:root[data-theme=dark]{--bg:#0f141b;--ink:#e8edf4;--muted:#9aa8ba;--line:#2a3442;--soft:#17202b;--blue:#6ea1ff;--amber:#f2c46b;--amber-soft:#2a2110;--red:#ff8a96}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#0f141b;--ink:#e8edf4;--muted:#9aa8ba;--line:#2a3442;--soft:#17202b;--blue:#6ea1ff;--amber:#f2c46b;--amber-soft:#2a2110;--red:#ff8a96}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}#app{padding:16px;display:grid;gap:10px;max-width:720px}
.head{display:flex;justify-content:space-between;align-items:center;gap:8px}.eyebrow{font-size:10px;font-weight:800;letter-spacing:.14em;color:var(--muted)}
.badge{border:1px solid var(--line);border-radius:6px;padding:2px 8px;font-size:11px;font-weight:700}h1{font-size:17px;margin:0}h2{font-size:14px;margin:6px 0 0}
.notice{margin:0;padding:8px 10px;background:var(--soft);border-radius:8px}.warning{margin:0;padding:8px 10px;background:var(--amber-soft);color:var(--amber);border-radius:8px;font-weight:700}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 12px;margin:0}dt{color:var(--muted);font-size:12px}dd{margin:0;overflow-wrap:anywhere;font-size:13px}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}button{min-height:40px;border-radius:8px;padding:0 14px;font:inherit;font-weight:700;cursor:pointer}
button.primary{background:var(--blue);color:#fff;border:0}button.secondary{background:var(--soft);color:var(--ink);border:1px solid var(--line)}
.muted{color:var(--muted);font-size:12px;margin:0}code{font-size:11px;overflow-wrap:anywhere}pre{font-size:11px;background:var(--soft);padding:8px;border-radius:8px;overflow:auto}
.error{color:var(--red);margin:0;font-weight:700}.runs{margin:0;padding-left:18px}.review-line{margin:0 0 4px;overflow-wrap:anywhere}
.signing-frame{display:block;width:100%;min-height:480px;border:0;background:var(--bg)}.signing-frame[hidden]{display:none}\n.visual{width:100%;max-width:482px;overflow:hidden;border-radius:12px;border:1px solid var(--line)}`;

/** The panel document: one HTML file with inline style and script, no external resource. */
export function panelHtml(settings: PanelSettings): string {
  const frameOrigin = trustedFlofiUrl(`${settings.origin}/`, settings.origin)?.origin ?? "'none'";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta http-equiv="Content-Security-Policy" content="frame-src ${frameOrigin}; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'">` +
    `<title>FloFi approval</title><style>${STYLE}</style></head><body><main id="app" aria-live="polite"></main>` +
    `<script>(${panelMain.toString()})(${JSON.stringify(settings).replace(/</g, '\\u003c')}, ${trustedFlofiUrl.toString()}, ${panelPresentation.toString()});</script></body></html>`;
}
/** MCP Apps metadata: one same-origin signing frame, no wrapper network or external resources. Existing redirect allowlist is retained. */
export function panelResourceMeta(origin: string, options: { readonly claudeDomain?: string | null } = {}) {
  // BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: Claude's dedicated sandbox host (`ui.domain`), only for a Claude client and only where the deployment turns it on.
  return { ui: { csp: { connectDomains: [], resourceDomains: [], frameDomains: [origin], baseUriDomains: [] }, prefersBorder: true,
    ...options.claudeDomain ? { domain: options.claudeDomain } : {} },
    'openai/widgetCSP': { connect_domains: [], resource_domains: [], frame_domains: [origin], redirect_domains: [origin, 'https://phantom.com', 'https://solflare.com', 'https://metamask.app.link'] },
    'openai/widgetDescription': 'FloFi approval: opens the existing signing surface inside the conversation when the host and wallet support it. External FloFi is optional. Only the wallet signs.',
    'openai/widgetPrefersBorder': true };
}

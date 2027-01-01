// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-SOLANA-TRANSFER-UX-001: the minimal FloFi signing surface a chat, MCP client or channel opens with "Authorize" (`/approve`). It is a
 * second presentation of the same workflow orchestration the Canvas uses (AppShell's runtime routing, Review binding and execution
 * controls), for every network and action: the exact requested action, the wallet that will sign, the fresh simulation's fees and limits,
 * one "Authorize in wallet" action, then the live status and the receipt. It never builds, signs or sends a transaction itself; the wallet's
 * confirmation stays mandatory and the existing runtimes keep every gate. "View on Canvas" explicitly shows the same proposal on the optional Canvas.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocale } from '../i18n/locale';
import { projectReview } from '../domain/review-presentation';
import { projectSimulation, requestIssue, requotedMessage, simulationStatusPresentation } from '../domain/simulation-presentation';
import { isFinalExecutionResult } from '../domain/execution-result';
import type { ExecutionControls, ExecutionControlsState } from '../state/execution-controls';
import { CanvasLifecycleAction } from './canvas-lifecycle-action';
import { NetworkBrandIcon } from './brand-icon';
import { ExecutionEvidenceDetails } from './execution-evidence-details';
import { ReviewTokenPermissions } from './review-workspace';
import { SimulationOutcome } from './simulation-summary';
import { networkIdentity } from '../domain/network-registry';
import { plannedSwapRequests } from '../domain/public-testnet-swap';
import { realFundsTemplate } from '../domain/network-scope';
import { TokenAmountText } from './token-amount-text';
import { ExecutionResultSummary } from './execution-result-summary';
import type { SimulationLine } from '../domain/simulation-presentation';

/**
 * BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001 (WS09): this surface is what ChatGPT, Claude and Telegram open, so its amounts follow the
 * global six-significant-digit rule exactly as the Canvas does (`simulation-summary.tsx`): a minimum rounds down, a maximum or fee ceiling up, an
 * estimate to the nearest with "≈"; the exact recorded value stays one tap away. Anything that is not an amount stays exactly as written.
 */
const limitRounding = (label: string) => /^Minimum\b/.test(label) ? 'down' as const : /^Max\b/.test(label) ? 'up' as const : 'nearest' as const;
function LineValue({ line, rounding }: { line: SimulationLine; rounding: 'down' | 'up' | 'nearest' }) {
  const { t: tr } = useLocale();
  return <>{line.amount || line.treatment || rounding !== 'nearest' ? <TokenAmountText value={line.value} rounding={line.amount ?? (line.treatment === 'CEILING' ? 'up' : rounding)}/>
    : <TokenAmountText value={line.value}/>}{line.note && <small>{tr(line.note)}</small>}</>;
}

const short = (value: string) => value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
/** The page's "Reject request": approval-handoff.tsx closes the request in this tab (nothing is signed; the link is forgotten here). */
export const APPROVAL_DECLINE_EVENT = 'flofi:approval-decline';
const SIGNING_LIMITS = ['Auction deadline', 'If unfilled, USDC refund to', 'Refund network', 'Refund fee', 'Max spend', 'Max per action', 'Max total spend', 'Max slippage', 'Minimum received', 'Max network cost', 'Max provider fees', 'Price range', 'Minimum health factor', 'Max loan-to-value'];

export type SigningSurfaceProps = ExecutionControlsState & {
  controls: ExecutionControls; workflowName: string;
  simulate: () => void | Promise<void>; simulationDisabled: boolean;
  /** Why Simulate is disabled (shown under the action), as on the Canvas. */
  simulationReason?: string | null;
  /**
   * BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001 (workflow review): a bridge handed off here (chat, MCP, a channel) whose receiving wallet is not
   * resolved says so, in the status, instead of a disabled Simulate with no reason.
   * BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: said ONCE (the status; not again under Simulate), worded for this page (it has no Bridge
   * card), with what can be done here: connect a wallet of the destination ecosystem, read the account's wallets again after a failed read; a
   * choice or a typed address goes through the Canvas ("View on Canvas"). `destinationLoading`: the wallets are still being read (continues by itself).
   */
  destinationIssue?: string | null;
  destinationLoading?: boolean;
  destinationActions?: { readonly connect: { readonly label: string; run(): Promise<boolean> } | null; readonly retry: (() => void) | null;
    /** Whether this page offers "View on Canvas" (the embedded MCP approval does not). */ readonly canvas?: boolean } | null;
  /** The proposal is not loaded for the proven wallet yet: no simulation or authorization is offered. */
  gated: boolean;
  /** Why authorization cannot proceed with the connected wallet (e.g. it is not the wallet that loaded the proposal). */
  walletIssue?: string | null;
  connectWallet?: (() => void) | undefined;
  networkAction?: { label: string; request(): void; disabled: boolean } | undefined;
  walletRequestError?: string | null;
  approvalSlot?: ((element: HTMLDivElement | null) => void) | undefined;
  /** `/approve` only: what approval-handoff.tsx says about the request on this card (absent: nothing may be rejected here). */
  request?: SigningCardRequest | undefined;
  onViewInFloFi?: (() => void) | undefined;
  startNewWorkflow?: (() => void) | undefined;
  footer?: ReactNode;
};
/**
 * V2-MCP-APPROVAL-UX-003. `declinable`: "Reject request" may close it — an unused PENDING request this tab has not claimed, with nothing in
 * flight (MCP review: once claimed, applied or running, a rejection could not be said truthfully). `agentRequest`: an AI client (MCP) or a
 * FloFi conversation sent it, so the note says "The AI suggests"; a developer app or the owner's own Editor reads the note without it.
 */
export type SigningCardRequest = { readonly declinable: boolean; readonly agentRequest: boolean };
/**
 * Frontend-UX review: "You send" only where the single step's amount is what leaves the wallet. A borrow or a withdrawal receives it, a full
 * repay or a liquidity deposit states a maximum and a position step names its position: those read the neutral "Amount".
 */
const SENDS_AMOUNT = new Set(['Swap', 'Stocks', 'Bridge', 'Send', 'Batch Payment', 'Supply']);
/** The same EVM address in any letter case; any other address (Solana base58) only exactly. */
const sameAddress = (address: string, other: string | null | undefined) => other != null
  && (address === other || /^0x/i.test(address) && address.toLowerCase() === other.toLowerCase());

export function SigningSurface(props: SigningSurfaceProps) {
  const { t: tr } = useLocale();
  const { workflow, context, source, authorization, wallet, controls: c } = props;
  const [clock, setClock] = useState(() => Date.now());
  const review = projectReview(workflow, context, source, authorization, wallet, Math.max(clock, Date.now()), props.invalidWorkflow);
  const simulation = projectSimulation(workflow, context, source, Math.max(clock, Date.now()));
  const live = c.live, result = c.result;
  // A one-second clock only while a validity window is open, so the countdown and expiry stay truthful.
  useEffect(() => {
    if (review.expiresAt === null || review.expiresAt <= Date.now() || live) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [review.expiresAt, live]);
  const seconds = review.expiresAt === null ? null : Math.max(0, Math.round((review.expiresAt - clock) / 1000));
  const networks = [...new Set(review.steps.flatMap(step => step.network.split(' → ')))].filter(Boolean);
  // Funds belong to the reviewed network, including while the wallet is on the wrong network.
  const requiredNetwork = networkIdentity(authorization.chain ?? review.manifest?.owner.chainId);
  const limits = review.limits.filter(line => SIGNING_LIMITS.includes(line.label)).filter((line, index, all) => all.findIndex(other => other.label === line.label && other.value === line.value) === index);
  const operations = live?.steps.flatMap(step => step.operations.filter(operation => operation.hash || operation.explorer
    || !operation.wallet && ['pending', 'uncertain'].includes(operation.state)).map(operation => ({ step, operation }))) ?? [];
  const renewed = 'requoted' in source.state ? (source.state as { readonly requoted?: { readonly code: string } | null }).requoted : null;
  let status: { label: string; message: string; tone: string };
  if (props.gated) status = { label: 'Connect your wallet', message: 'Connect the wallet that will sign. Nothing is authorized until you confirm in your wallet.', tone: 'neutral' };
  // The next request of a run whose Review was renewed, or that the network did not let start: nothing is in flight, and why is what matters.
  else if (live && renewed && !result) status = { label: live.label, message: requotedMessage(renewed.code), tone: 'attention' };
  else if (live) status = { label: result?.label ?? live.label, message: result?.message ?? live.message, tone: result?.tone ?? (live.state === 'complete' ? 'ready' : live.state === 'active' ? 'neutral' : 'attention') };
  else if (props.walletIssue) status = { label: 'Wallet changed', message: props.walletIssue, tone: 'blocked' };
  else if (!authorization.key && props.destinationIssue) status = props.destinationLoading ? { label: 'Checking your wallets', message: props.destinationIssue, tone: 'neutral' }
    : { label: 'Destination wallet needed', message: props.destinationIssue, tone: 'attention' };
  else if (!authorization.key) { const s = simulationStatusPresentation(simulation, Boolean(props.invalidWorkflow), source.state.busy); status = { label: s.label, message: s.message, tone: s.tone }; }
  // A Review renewed in place says why here, where it is announced: the list below then leaves it out.
  else status = { label: c.view.canExecute || review.canApprove ? 'Ready to authorize' : c.view.label, message: c.view.canExecute || review.canApprove
    ? renewed ? requotedMessage(renewed.code) : 'Check the details, then authorize. Your wallet shows the exact transaction for your confirmation.' : c.view.message, tone: c.view.canExecute || review.canApprove ? 'ready' : 'blocked' };
  const final = isFinalExecutionResult(live), issue = requestIssue({ error: source.state.error, failed: c.requestFailed, ended: Boolean(final), uncertain: Boolean(result), recorded: Boolean(live) });
  // Workflow review: also next to an expired Review whose "Simulate again" is what the destination blocks (its reason is then shown under it).
  // MCP review: only where Simulate is the action (no Review, or one that expired), never beside a Review that can still be authorized.
  const destinationShown = !props.gated && !live && !props.walletIssue && Boolean(props.destinationIssue)
    && (!authorization.key || review.status === 'expired' || review.status === 'invalidated' || review.simulationBlocked);
  // Frontend-UX review: Connect and Try again replace themselves (the reason changes), so focus moves to the status that says what happened.
  const statusRef = useRef<HTMLDivElement>(null);
  // V2-MCP-APPROVAL-UX-003 (approved "/approve e /mcp/approve · Assinar pedido do agente" board): the request as one compact card — what it is
  // and its status, what is sent and the least received, network (with its funds: Mainnet · Real funds), app, slippage and fees, anyone else
  // the funds go to, then one action. Everything else that was on this surface (wallet, the owner's own address as recipient, token
  // contracts, other limits and fees, permissions) stays one tap away under Details; nothing is estimated that the Review or the simulation
  // did not state.
  const single = review.steps.length === 1 ? review.steps[0]! : null;
  const recipients = Array.from(new Set((authorization.policy as { allowlists?: { recipients?: { address: string }[] } } | null)?.allowlists?.recipients?.map(recipient => recipient.address) ?? []));
  const reviewedOwner = authorization.owner ?? wallet.account;
  // Frontend-UX review: whoever else receives the funds (a Send's or a Batch Payment's payees) is read before signing, never collapsed.
  const payees = recipients.filter(address => !sameAddress(address, reviewedOwner)), ownRecipients = recipients.filter(address => sameAddress(address, reviewedOwner));
  const declinable = props.request?.declinable === true;
  const title = single ? [tr(single.action), single.pair ? tr(single.pair) : null].filter(Boolean).join(' · ') : props.workflowName;
  const providers = [...new Set(review.steps.map(step => step.provider).filter((value): value is string => Boolean(value)))];
  const slippage = limits.find(line => line.label === 'Max slippage') ?? null;
  const networkFees = simulation.fees.filter(line => /network/i.test(line.label) && !/FloFi/i.test(line.label));
  const floFiFees = simulation.fees.filter(line => /FloFi/i.test(line.label));
  const otherFees = simulation.fees.filter(line => !networkFees.includes(line) && !floFiFees.includes(line));
  const otherLimits = limits.filter(line => line !== slippage);
  // MASTER-003 P06/P07: how many wallet requests the Review of a swap bound (an approval and its swap are two).
  const confirmations = source.kind === 'public' ? plannedSwapRequests(source.state.run)?.length : undefined;
  // The status pill: what is happening now, in the state colours (awaiting the owner, in progress, done, needs attention, failed). A finished
  // run reads its colour from the recorded result (execution-result.ts), never a tone the result does not have: "Execution failed" (as the
  // Dashboard maps it, run-mapping.ts) is the error colour; completed, or completed with attention, partial, not submitted and refunded keep
  // the result's own tone.
  const finalPill = result?.label === 'Execution failed' ? 'error' : result ? ({ ready: 'success', attention: 'attention', neutral: 'info' } as const)[result.tone]
    : live?.state === 'complete' ? 'success' : 'attention';
  const pill = live ? final ? finalPill : 'info'
    : status.tone === 'ready' ? 'waiting' : status.tone === 'blocked' ? 'error' : status.tone === 'attention' ? 'attention' : 'info';
  return <main id="workspace" className="main signing-surface" tabIndex={-1} aria-label={tr('Authorize with your wallet')}>
    <div className="signing-column">
      {props.approvalSlot && <div className="signing-proposal" ref={props.approvalSlot}/>}
      <section className="signing-card panel" aria-label={tr('Transaction to authorize')}>
        <header className="signing-head">
          <h1>{title}</h1>
          <span className="signing-pill" data-tone={pill}><i aria-hidden="true"/>{tr(status.label)}</span>
        </header>
        {/* What is sent and the least received (single action), or each requested action; after signing, the recorded result below. */}
        <ol className={`signing-actions${single ? ' signing-amounts' : ''}`} aria-label={tr('Requested actions')}>
          {review.steps.map(step => {
            const outcome = (!live || renewed) && simulation.steps.find(value => value.id === step.id);
            return <li key={step.id}>{single ? <><span className="signing-amount-label">{tr(SENDS_AMOUNT.has(step.action) ? 'You send' : 'Amount')}</span><span className="signing-amount">{tr(step.input)}</span></>
              : <><strong>{tr(step.action)}</strong><span>{tr(step.input)}</span>{step.pair && <span>{tr(step.pair)}</span>}</>}
              <small>{tr([step.network, step.provider].filter(Boolean).join(' · '))}</small>
              {outcome && (outcome.result || outcome.minimum) && <div className="signing-outcome"><SimulationOutcome step={outcome}/></div>}
            </li>;
          })}
        </ol>
        <dl className="signing-facts signing-grid simulation-summary-values">
          {/* The reviewed network's funds stay in view, also while the wallet is on another network (solana-transfer-ux.spec.ts). */}
          {(networks.length > 0 || requiredNetwork) && <div><dt>{tr('Network')}</dt><dd className="signing-networks">{networks.map(network => <span key={network} className="simulation-summary-network"><NetworkBrandIcon network={network.replace(/ \(\d+\)$/, '')}/>{tr(network)}</span>)}
            {requiredNetwork && <span className="signing-network-environment">{tr(requiredNetwork.environment === 'MAINNET' ? 'Mainnet · Real funds' : 'Public testnet · Test funds')}</span>}</dd></div>}
          {providers.length > 0 && <div><dt>{tr('App')}</dt><dd>{tr(providers.join(' · '))}</dd></div>}
          {payees.map(address => <div key={`recipient-${address}`} className="signing-recipient"><dt>{tr('Recipient')}</dt><dd>{address}</dd></div>)}
          {slippage && <div><dt>{tr('Max slippage')}</dt><dd><LineValue line={slippage} rounding={limitRounding(slippage.label)}/></dd></div>}
          {networkFees.map((line, index) => <div key={`network-fee-${index}`}><dt>{tr(line.label)}</dt><dd><LineValue line={line} rounding="nearest"/></dd></div>)}
          {floFiFees.map((line, index) => <div key={`flofi-fee-${index}`}><dt>{tr(line.label)}</dt><dd><LineValue line={line} rounding="nearest"/></dd></div>)}
          {!live && confirmations !== undefined && <div><dt>{tr('Expected wallet confirmations')}</dt><dd>{confirmations}</dd></div>}
          {!live && seconds !== null && authorization.key && <div><dt>{tr('Valid for')}</dt><dd>{seconds > 0 ? tr('{0}s', String(seconds)) : tr('Expired')}</dd></div>}
        </dl>
        {realFundsTemplate(requiredNetwork?.chain) && <p className="signing-real-funds">{tr(...realFundsTemplate(requiredNetwork?.chain)!)}</p>}
        <div ref={statusRef} tabIndex={-1} className={`signing-status simulation-validity simulation-tone-${status.tone}`} role="status" aria-live="polite"><strong className="sr-only">{tr(status.label)}</strong><p>{tr(status.message)}</p></div>
        {destinationShown && props.destinationActions && <DestinationActions actions={props.destinationActions}
          focusStatus={() => requestAnimationFrame(() => statusRef.current?.focus())}/>}
        {!live && review.warnings.filter(w => w.message !== status.message).map((warning, index) => <p key={index} className={warning.severity === 'blocking' ? 'simulation-warning-blocking' : 'signing-risk'}>{tr(warning.message)}</p>)}
        {/* Incident 8: a token permission and the swap it enables are two transactions of ONE financial step: the approval is named as such
            ("Approve USDC"), never as a second identical "Swap · Confirmed". */}
        {operations.length > 0 && <ul className="signing-receipt" aria-label={tr('Transactions')}>
          {operations.map(({ step, operation }) => <li key={operation.id} data-operation-kind={operation.approval ? 'approval' : 'action'}>
            <span>{tr(operation.approval ? operation.title : step.action)} · {tr(operation.label, ...operation.labelArgs ?? [])}</span>
            {operation.explorer ? <a href={operation.explorer} target="_blank" rel="noreferrer">{tr('View transaction')}</a> : operation.hash && <code title={operation.hash}>{short(operation.hash)}</code>}
            {operation.providerExplorer && <a href={operation.providerExplorer} target="_blank" rel="noreferrer">{tr('View provider-reported transaction')}</a>}</li>)}
        </ul>}
        {/* Incident 10: the reconciled result (amount sent and received, recorded network cost, the transaction), the same compact receipt the
            Canvas shows (PR #254), at six significant digits; never the pre-execution estimate once the record observed the real amount. */}
        {live && <ExecutionResultSummary live={live}/>}
        {live && <details className="signing-details"><summary>{tr('Transaction and reconciliation evidence')}</summary><ExecutionEvidenceDetails progress={live}/>
          {live.runKey && <a href={`/app/dashboard/runs/${encodeURIComponent(live.runKey)}`}>{tr('View receipt and evidence')}</a>}
        </details>}
        {final && <p className="signing-return">{tr('You can return to your conversation. Its status follows this result when status sharing is on.')}</p>}
        <div className="signing-actions-row">
          {!props.gated && !final && props.connectWallet && (!wallet.account || props.walletIssue) ? <button type="button" className="primary" onClick={props.connectWallet}>{tr(props.walletIssue ? 'Use another wallet' : 'Connect Wallet')}</button>
            : !props.gated && !final && props.networkAction ? <button type="button" className="primary" disabled={props.networkAction.disabled} onClick={props.networkAction.request}>{tr(props.networkAction.label)}</button>
            : !props.gated && !final && <CanvasLifecycleAction {...props} controls={c} simulate={props.simulate} simulationDisabled={props.simulationDisabled || Boolean(props.walletIssue)}
              reasonShown={Boolean(props.simulationReason) && props.simulationReason === status.message}/>}
          {final && props.startNewWorkflow && <button type="button" className="secondary" onClick={props.startNewWorkflow}>{tr('Create new workflow')}</button>}
        </div>
        {(props.onViewInFloFi || declinable && !live) && <div className="signing-links">
          {props.onViewInFloFi && <button type="button" className="signing-link" onClick={props.onViewInFloFi}>{tr('View on Canvas')}</button>}
          {/* The request's own "Close approval" (approval-handoff.tsx): nothing is signed, and this tab forgets the link. Offered only while the
              handoff says the request is declinable (unused and unclaimed, nothing in flight there); closing unmounts this card, so it also
              waits while this card's own wallet request, authorization or simulation is in flight. */}
          {declinable && !live && <button type="button" className="signing-link signing-link-muted" disabled={c.requesting || c.authorizing || Boolean(source.state.busy)}
            onClick={() => window.dispatchEvent(new CustomEvent(APPROVAL_DECLINE_EVENT))}>{tr('Reject request')}</button>}
        </div>}
        {props.walletRequestError && <p className="simulation-warning-blocking" role="status">{tr(props.walletRequestError)}</p>}
        {issue && <p className="simulation-warning-blocking" role="status">{tr(issue)}</p>}
        {c.checkFailed && <p className="signing-risk" role="status">{tr('Unable to check execution status. The recorded result is unchanged; no transaction was resent.')}</p>}
        <details className="signing-details"><summary>{tr('Details')}</summary>
          <dl className="signing-facts simulation-summary-values">
            <div><dt>{tr('Wallet')}</dt><dd>{wallet.account ?? tr('Connect your wallet')}</dd></div>
            {authorization.owner && authorization.owner !== wallet.account && <div><dt>{tr('Reviewed sender')}</dt><dd>{authorization.owner}</dd></div>}
            {ownRecipients.map(address => <div key={address}><dt>{tr('Recipient')}</dt><dd>{address}</dd></div>)}
            {authorization.tokens.map(token => <div key={`${token.chain}:${token.address}`}><dt>{tr(token.chain.startsWith('solana:') ? 'Token mint' : 'Token contract')}</dt><dd>{token.symbol} · {token.address}</dd></div>)}
            {otherFees.map((line, index) => <div key={`fee-${index}`}><dt>{tr(line.label)}</dt><dd><LineValue line={line} rounding="nearest"/></dd></div>)}
            {otherLimits.map((line, index) => <div key={`limit-${index}`}><dt>{tr(line.label)}</dt><dd><LineValue line={line} rounding={limitRounding(line.label)}/></dd></div>)}
          </dl>
          <ReviewTokenPermissions review={review}/>
        </details>
      </section>
      <p className="signing-note">{tr(props.request?.agentRequest ? 'The AI suggests. You decide. Nothing happens without your signature.' : 'You decide. Nothing happens without your signature.')}</p>
      {props.footer}
    </div>
  </main>;
}
/**
 * BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: what /approve itself offers for a missing receiving wallet. Connect reads a wallet's public
 * address (the source wallet still signs; nothing is signed here); a connection that did not happen says so. Try again reads the account's
 * wallets once more. Neither starts a simulation, and the page does not prepare one by itself once the destination resolves (app-shell
 * `preparedAfterDestination`): the owner chooses Simulate, whose source sign-in is then the owner's own request.
 */
function DestinationActions({ actions, focusStatus }: { actions: NonNullable<SigningSurfaceProps['destinationActions']>; focusStatus: () => void }) {
  const { t: tr } = useLocale();
  const [failed, setFailed] = useState(false), [busy, setBusy] = useState(false);
  const connect = actions.connect, retry = actions.retry;
  return <div className="signing-destination-actions">
    {retry && <button type="button" className="secondary" onClick={() => { setFailed(false); retry(); focusStatus(); }}>{tr('Try again')}</button>}
    {connect && <button type="button" className="secondary" disabled={busy} onClick={() => {
      setFailed(false); setBusy(true);
      void connect.run().then(ok => setFailed(!ok), () => setFailed(true)).finally(() => { setBusy(false); focusStatus(); });
    }}>{tr(connect.label)}</button>}
    {/* One persistent live region, so a failed connection is announced when it appears. */}
    <p className="muted" role="status">{failed ? tr(actions.canvas === false ? 'No wallet was connected.' : 'No wallet was connected. You can still open the Canvas to enter its public address.') : null}</p>
  </div>;
}

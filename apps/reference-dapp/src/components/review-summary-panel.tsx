// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * P0 approved UX (board 06 "Simulate and review", board 07 "Blocked"): the Review panel beside the simulated canvas, or the blocker panel that
 * replaces it. Presentation only: every value is the existing simulation and Review projections' own (`projectSimulation`, `projectReview`), and
 * the fee-shortfall numbers are the server's own evidence (`NativeFeeShortfall`). It has NO authorize control: on Execute the one primary action
 * is the footer's lifecycle button; on Simulate (BUILD-FLOFI-UX-EDITOR-FINOPS-001, B2) the panel hosts the shell's own Simulate control (`action`),
 * never an authorization. Nothing here quotes, signs, submits or retries; a balance that arrives never re-simulates by itself.
 */
import { useTransferMessages } from '../state/transfer-message-draft';
import { transferMessageKey, transferMessageOf } from '../domain/transfer-message';
import { SimulationExpired, SimulationFacts } from './simulation-facts';
import { CONTRIBUTION, DELIVERS, RECEIPT, simulationNetworkFee, SPEND_LABEL } from '../domain/simulation-facts';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode, type RefObject } from 'react';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import { useLocale } from '../i18n/locale';
import { TokenAmountText } from './token-amount-text';
import { CopyValue } from './copy-value';
import type { Workflow } from '../domain/initial-workflow';
import { projectSimulation, REVIEW_COST_AND_RISK_DETAILS, REVIEW_NEW_POSITION_FACTS, REVIEW_STEP_FACTS, simulationStatusPresentation, type SimulationSource } from '../domain/simulation-presentation';
import { projectReview, type ReviewAuthorization, type ReviewWallet } from '../domain/review-presentation';
import { feeCoversApprovalOnly, plannedSwapRequests } from '../domain/public-testnet-swap';
import { feeShortfallView } from '../domain/approved-ux';
import { circleUnavailableReason } from '../domain/token-fee';
import { isIncludedNetworkFee, paidToPimlicoNote, SIGNATURES_LABEL } from '../domain/gas-payment';
import type { NativeFeeShortfall } from '../user-funded/groups';
import { OperationSummary, StepSummaryCard } from './operation-summary';
import { localAmount, permissionText } from '../domain/token-amount-display';
import { ReviewWalletAsks } from './review-wallet-asks';
import { liquidityPositionResultRows, positionWorkflowOf } from '../domain/liquidity-position-summary';
import { sequenceSimulationSteps, type SequencePresentation } from '../domain/sequence-presentation';
import { JUPITER_PERPS_MATERIAL_DETAILS } from '../domain/jupiter-perps-presentation';

export type ReviewSummaryPanelProps = {
  workflow: Workflow; context: ReviewContext; source: SimulationSource; authorization: ReviewAuthorization; wallet: ReviewWallet;
  invalidWorkflow?: boolean; unavailableReason?: string | null;
  /** The wallet requests the run review counted for this group; null when no review counted them (the row is then omitted, never estimated). */
  walletRequests?: number | null;
  /** The server's numbers for a native-fee shortfall (board 07), when it returned them. */
  feeShortfall?: NativeFeeShortfall | null;
  sequenceNote?: string | null;
  /** P04: a step-by-step workflow, whose simulation covers its current step alone: every step's own simulation state is said beside the result. */
  sequence?: SequencePresentation | null;
  /** The Canvas stays whole when the runtime simulates only its current step. */
  canvasWorkflow?: Workflow;
  /**
   * BUILD-FLOFI-UX-EDITOR-FINOPS-001: `simulate` (default) is the B2 Simulate panel — no authorization language, its one primary action inside
   * (`action`); `execute` is the Review the owner authorizes from the Execute stage (C1 valid, C2 expired), whose one action is the footer's.
   */
  stage?: 'simulate' | 'execute';
  /**
   * BUILD-FLOFI-WORKFLOW-STATE-ISOLATION-001: V2 shows a valid result as `facts` (`simulation-facts.tsx`) and, as `details`, everything the owner may read before
   * signing (accesses, minimum, limits, fees, confirmations), one press away beside the button that signs. `panel`: the other surfaces, as before.
   */
  view?: 'panel' | 'facts' | 'details';
  action?: ReactNode;
  /** UX-05 (Simulate): the panel's next action once the result is valid — "Continue to authorization" (navigation to Execute only). */
  next?: ReactNode;
};

function useRefreshAtExpiry(until: number | null) {
  const [, setClock] = useState(0);
  useEffect(() => {
    if (until === null || until <= Date.now()) return;
    const timer = window.setTimeout(() => setClock(Date.now()), until - Date.now() + 1);
    return () => window.clearTimeout(timer);
  }, [until]);
}

/** The props every root layout of the panel carries, so the panel (not one of its layouts) owns the owner's focus. */
type PanelRoot = { ref: RefObject<HTMLElement | null>; onFocus: () => void; onBlur: (event: FocusEvent<HTMLElement>) => void };
/**
 * BUILD-FLOFI-EDITOR-VISUAL-FIDELITY-002 (post-merge red on main dc09621, brand-ux-001 at 320 px): the panel switches between its waiting, blocker,
 * result and expired layouts as the simulation and the runtime's availability change, and each switch re-creates its root element. Focus the owner
 * had given the panel (the phone's "Review" shortcut focuses it) then fell back to the page. When the panel held focus and a switch removed the
 * focused element, focus returns to the panel's new root. Focus the owner moved elsewhere is never pulled back. Presentation only.
 */
export function usePanelFocus(): PanelRoot {
  const ref = useRef<HTMLElement | null>(null);
  const held = useRef(false);
  useLayoutEffect(() => {
    const panel = ref.current, active = document.activeElement;
    if (!held.current || !panel || (active && active !== document.body && active.isConnected)) return;
    if (!panel.hasAttribute('tabindex')) panel.tabIndex = -1;
    panel.focus({ preventScroll: true });
  });
  return { ref, onFocus: () => { held.current = true; },
    // A blur to another element, or to the page while the panel is still on screen, is the owner's own move; a removed layout's blur is not.
    onBlur: event => { if (event.currentTarget.isConnected && !event.currentTarget.contains(event.relatedTarget as Node | null)) held.current = false; } };
}

/** What a lending step leaves of the position's safety: said with the result, never only in its details. */
const ACTION_RISK_DETAILS: readonly string[] = Object.freeze(['Health factor after', 'LTV after', 'Debt ratio after']);
/** Whether the Review can be read now, accepted or still to accept: it simulated, it is of this workflow and wallet, and it has not expired. */
export const reviewReadable = (workflow: ReviewSummaryPanelProps['workflow'], context: ReviewSummaryPanelProps['context'], source: ReviewSummaryPanelProps['source'], authorization: ReviewSummaryPanelProps['authorization'],
  wallet: ReviewSummaryPanelProps['wallet'], invalid: boolean, now = Date.now()): boolean => !source.state.busy && projectSimulation(workflow, context, source, now).status !== 'blocked'
  && ['ready', 'approved'].includes(projectReview(workflow, context, source, authorization, wallet, now, invalid).status);
export function ReviewSummaryPanel(props: ReviewSummaryPanelProps) {
  // V2-UX-TRANSFERS-002: the Send cards' private message drafts (read before any early return: hook order).
  const messages = useTransferMessages();
  const { t, language } = useLocale();
  const { workflow, context, source, authorization, wallet, invalidWorkflow = false } = props;
  const stage = props.stage ?? 'simulate', view = props.view ?? 'panel';
  const root = usePanelFocus();
  const now = Date.now();
  const sim = projectSimulation(workflow, context, source, now);
  const status = simulationStatusPresentation(sim, invalidWorkflow, source.state.busy);
  const review = projectReview(workflow, context, source, authorization, wallet, now, invalidWorkflow);
  useRefreshAtExpiry(review.expiresAt);
  const busy = Boolean(source.state.busy);
  const expired = !busy && review.status === 'expired';
  const blocked = !busy && sim.status === 'blocked';
  const action = props.action ? <div className="simulation-panel-action">{props.action}</div> : null;
  // A run already underway keeps its way to Execute beside the blocker's own action (secondary: the blocker's action stays the primary one).
  const next = stage === 'simulate' && props.next ? <div className="simulation-panel-action" data-secondary="">{props.next}</div> : null;
  if (blocked && !expired) return <BlockerPanel message={props.unavailableReason ?? status.message} title={status.label} error={source.state.error ?? null}
    step={props.sequence && !props.sequence.finished && props.sequence.total > 1 ? props.sequence : null} owner={wallet.account} feeShortfall={props.feeShortfall ?? null} simulation={stage === 'simulate'} action={<>{action}{next}</>} root={root}/>;
  const ready = !busy && sim.status !== 'blocked' && (review.status === 'ready' || review.status === 'approved');
  const step = sim.steps[sim.steps.length - 1];
  const quote = source.kind === 'public' ? source.state.run?.quote : null;
  const nativeSwap = stage === 'simulate' && quote?.native === 'OUTPUT' && !quote.conversion && quote.inputSymbol === 'USDC' && step?.result ? step : null;
  const poolQuote = !busy && !expired && !invalidWorkflow && review.status !== 'invalidated' && nativeSwap?.poolQuoteOnly && (!quote?.ownerReview || ready);
  const showResult = ready || poolQuote;
  // MASTER-003 P05: a fee that covers the approval alone is named as such on every swap, never as the swap's.
  const approvalFeeOnly = feeCoversApprovalOnly(quote);
  // MASTER-003 P06/P07: a swap's Review counts the wallet requests it bound; any other count is the run review's own.
  const walletRequests = props.walletRequests ?? plannedSwapRequests(source.kind === 'public' ? source.state.run : null)?.length;
  const canvas = props.canvasWorkflow ?? workflow;
  const until = review.expiresAt !== null && review.expiresAt > now ? new Date(review.expiresAt).toLocaleTimeString(language === 'PT' ? 'pt-BR' : 'en-US', { hour: '2-digit', minute: '2-digit' }) : null;
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a position-management workflow (its canonical node's marker) states its operation's own rows — liquidity
  // removed and remaining, principal and its enforced minimum, owed tokens and fees as lower bounds, the position NFT — never a deposit's amounts.
  // The step the runtime simulates and reviews (a sequence's current step, or the whole one-step workflow) decides, never the rest of the Canvas.
  const position = positionWorkflowOf(workflow);
  const positionRows = (rowsFor: 'simulate' | 'execute') => step ? liquidityPositionResultRows(step, rowsFor).map(row =>
    <div key={row.label} data-position-row={row.label}><dt>{t(row.label)}</dt><dd className="numeric">{row.amount ? <TokenAmountText value={row.value} rounding={row.amount}/> : t(row.value)}</dd></div>) : null;
  // UX-03: the owner's wallet pays the network fee unless 0x takes it out of the swap (said beside the fee, not in a separate paragraph).
  const walletPays = !sim.fees.some(isIncludedNetworkFee);
  const walletFeeRow = sim.fees.some(line => line.treatment === 'CEILING' && !paidToPimlicoNote(line));
  // UX-01 / UX-03: each simulated step in the shared step card — its action, the amount the owner configured exactly as set (never reformatted)
  // and its simulated result, its network in a pill and a shortened recipient (full address one click away).
  const stepCard = (variant: 'icons' | 'numbered') => <StepSummaryCard variant={variant} items={sim.steps.map(s => ({ key: s.id, action: s.action, title: s.action,
    amount: s === nativeSwap ? null : <>{localAmount(t(s.input), language)}{s.result ? <>{' → '}<TokenAmountText className="numeric" value={s.result}/></> : null}</>,
    network: s.networks.length ? s.networks.join(' → ') : null,
    recipient: s.destination ? { address: s.destination, own: Boolean(s.destinationOwned) } : null,
    // V2-UX-TRANSFERS-002: a single Send's private message (the sender's own draft; never part of the workflow or the transaction).
    message: sim.steps.length === 1 && s.destination && !s.destinationOwned ? transferMessageOf(messages.get(transferMessageKey(canvas.workflowId, s.id)) ?? '') || null : null }))}/>;
  const stepStates = props.sequence && !props.sequence.finished && props.sequence.total > 1 ? <SequenceSimulationList sequence={props.sequence} result={ready ? step?.unmeasured ? 'QUOTED' : true : false}/> : null;
  // P09: the wallet that pays, beside the exact recipient its step card shows: the account this simulation or Review was prepared for.
  const payer = sim.steps.some(s => s.destination) ? wallet.account : null;
  // The rows every valid result states: each step's spend and expected result, the minimum, and the network fee; the Review adds the permissions.
  // A position-management workflow keeps its own rows; any other workflow states its steps in the step card above these rows (`stepCard`).
  const resultRows = <>
    {step?.resultLabel === 'Expected pool contribution' && step.result && step.details.filter(line => line.label === 'Maximum inputs').map(line =>
      <div key={line.label}><dt>{t(line.label)}</dt><dd className="numeric"><TokenAmountText value={line.value} rounding="up"/></dd>
        <dt>{t(step.resultLabel)}</dt><dd className="numeric"><TokenAmountText value={step.result!}/></dd></div>)}
    {payer && <div data-review-detail="From wallet"><dt>{t('From wallet')}</dt><dd className="numeric" title={payer}>{shortAccountText(payer)}<span className="sr-only">{payer}</span></dd></div>}
    {nativeSwap?.result && <>
      <div><dt>{t('You swap')}</dt><dd className="numeric">{localAmount(t(nativeSwap.input), language)}</dd></div>
      <div><dt>{t('Estimated receipt')}</dt><dd className="numeric"><TokenAmountText value={`≈ ${nativeSwap.result}`}/></dd></div>
    </>}
    {position ? positionRows(stage) : <>
      {step?.minimum && <div><dt>{t(poolQuote ? 'Estimated minimum' : 'Minimum you receive')}</dt><dd className="numeric"><TokenAmountText value={step.minimum} rounding="down"/></dd></div>}
    </>}
    {/* Jupiter Perps: the position terms the owner authorizes (market and side, size, leverage, entry and liquidation price, slippage, the
        protocol's fees) are the Review's own rows; the labels exist only on a perps step. */}
    {step?.details.filter(line => JUPITER_PERPS_MATERIAL_DETAILS.includes(line.label)).map(line =>
      <div key={line.label} data-perps-row={line.label}><dt>{t(line.label)}</dt><dd className="numeric">{t(line.value)}</dd></div>)}
    {/* V2 UX cleanup 001: what leaves the wallet (amount and FloFi fee), a spend ceiling and the risk after the step, when the simulation states them. */}
    {step?.details.filter(line => REVIEW_COST_AND_RISK_DETAILS.includes(line.label)).map(line =>
      <div key={line.label} data-review-detail={line.label}><dt>{t(line.label)}</dt><dd className="numeric">{line.amount ? <TokenAmountText value={line.value} rounding={line.amount}/> : t(line.value)}</dd></div>)}
    {/* V2 UX cleanup 001 (review: wallet-execution): the step's own material facts the chat Review keeps visible too, when the simulation states them —
        the token's mint in full (a token FloFi does not list is otherwise only a shortened symbol), a step already completed, how a step is funded. */}
    {/* Every simulated step's own facts (an earlier step already completed is said on that step), named by step when there are several. */}
    {sim.steps.flatMap((simulated, index) => simulated.details.filter(line => REVIEW_STEP_FACTS.includes(line.label) || !position && REVIEW_NEW_POSITION_FACTS.includes(line.label))
      .map(line => ({ index, line }))).map(({ index, line }) =>
      <div key={`${index}:${line.label}`} data-review-detail={line.label}><dt>{sim.steps.length > 1 ? `${t('Step {0}', String(index + 1))} · ${t(line.label)}` : t(line.label)}</dt><dd>{line.label === 'Token mint'
        ? <CopyValue value={line.value} shown={line.value} label="Token mint"/> : line.amount ? <TokenAmountText className="numeric" value={line.value} rounding={line.amount}/> : t(line.value)}</dd></div>)}
    {sim.fees.filter(line => line.treatment === 'CEILING' || line.treatment === 'ADDITIONAL').map(line => {
      // ADR-0010 §4 review UX6: a fee paid in a token to Pimlico says so beside its amount (who is paid, in which token).
      const paidTo = paidToPimlicoNote(line);
      if (line.treatment === 'CEILING' && !paidTo && !approvalFeeOnly) return <MaximumFeeRow key={`${line.label}:${line.value}`} walletPays={walletPays} priced={false}
        value={<TokenAmountText value={line.value} rounding="up"/>}/>;
      return <div key={`${line.label}:${line.value}`}><dt>{t(approvalFeeOnly ? line.treatment === 'CEILING' ? 'Max network fee for token approval' : 'Estimated network fee for token approval' : line.treatment === 'CEILING' ? 'Network fee, at most' : line.label)}</dt>{paidTo
        ? <dd><TokenAmountText className="numeric" value={line.value} rounding="up"/><small className="review-block-qualifier">{t(paidTo)}</small></dd>
        : <dd className="numeric"><TokenAmountText value={line.value} rounding={line.treatment === 'CEILING' ? 'up' : 'nearest'}/></dd>}</div>;
    })}
    {/* ADR-0010: a network fee 0x takes out of the swap is shown as such, in the swap's token (never "free", never added on top). */}
    {sim.fees.filter(isIncludedNetworkFee).map(line => <div key={`${line.label}:${line.value}`}><dt>{t(line.label)}</dt><dd className="numeric"><TokenAmountText value={line.value} rounding="up"/></dd></div>)}
    {step?.resultLabel === 'Estimated BTC' && sim.fees.filter(line => line.treatment && ['COMPONENT', 'INCLUDED', 'OBLIGATION'].includes(line.treatment)).map(line =>
      <div key={`${line.label}:${line.value}`}><dt>{t(line.label)}</dt><dd><TokenAmountText value={line.value} rounding="up"/>
        <small className="review-block-qualifier">{t(line.treatment === 'OBLIGATION' ? 'Recorded on completion. No charge in this route.'
          : line.treatment === 'COMPONENT' ? 'Part of the fees included in the quote.' : line.note || 'Included in the quoted output.')}</small></dd></div>)}
  </>;
  const notes = (shown: readonly string[]) => sim.warnings.filter(warning => shown.includes(warning.severity) && !warning.technical && !(poolQuote && warning.message === 'This is a pool quote. Network fees and exact transaction simulation are not available yet.'))
    .map((warning, index) => <p className={`review-panel-note${warning.severity === 'info' && view !== 'panel' ? '' : ' review-panel-warning'}`} key={index}>{t(warning.message)}</p>);
  const warnings = notes(['info', 'attention', 'blocking']);
  const signatures = step?.details.filter(line => line.label === SIGNATURES_LABEL) ?? [];
  /** What the wallet will be asked for: each token access with its limit and who may use it, the signatures and how many confirmations to expect. */
  const walletAsks = <>
    {/* UX-03: each token approval as "Access to <token>" — its limit and who may spend it — visible before anything is signed. */}
    {review.approvals.map((approval, index) => <div key={`${index}:${approval.symbol}:${approval.address}`} className="review-access-row" data-review-access={approval.symbol}><dt>{t('Access to {0}', approval.symbol)}</dt>
      <dd>{approval.unlimited ? t('This allowance has no spending cap. It remains available to the spender until changed or revoked.')
        : <span className="numeric">{permissionText(approval.value, language, t)}</span>}<small className="review-block-qualifier">{t('{0} can use it', t(approval.spender))}</small></dd></div>)}
    {signatures.map(line => <div key={line.label}><dt>{t(line.label)}</dt><dd>{t(line.value)}</dd></div>)}
    {!position && typeof walletRequests === 'number' && <div><dt>{t('Expected wallet confirmations')}</dt><dd>{walletRequests}</dd></div>}
  </>;
  if (view !== 'panel') {
    if (expired) return view === 'facts' ? <SimulationExpired/> : null;
    if (!showResult) return null;
    const rows = (children: ReactNode) => <dl className="review-panel-rows review-decision-rows">{children}</dl>;
    const detail = (line: { label: string; value: string; amount?: 'up' | 'down' | 'nearest' }, key: string) => <div key={key} data-review-detail={line.label}><dt>{t(line.label)}</dt><dd>{line.label === 'Token mint'
      ? <CopyValue value={line.value} shown={line.value} label="Token mint"/> : <span className="numeric">{line.amount ? <TokenAmountText value={line.value} rounding={line.amount}/> : t(line.value)}</span>}</dd></div>;
    // What only a leveraged position has: all its terms are details, and what can cost the collateral is also said beside the amounts. And what a lending step does to the risk.
    const own = (item: typeof sim.steps[number]) => item.details.filter(line => JUPITER_PERPS_MATERIAL_DETAILS.includes(line.label)), leverage = (item: typeof sim.steps[number]) => own(item).filter(line => ['Leverage', 'Liquidation price (estimated)'].includes(line.label)), risk = (item: typeof sim.steps[number]) => item.details.filter(line => ACTION_RISK_DETAILS.includes(line.label));
    const stepRows = (item: typeof sim.steps[number]) => <>
      <div><dt>{t(DELIVERS(item.action) ? 'You receive' : SPEND_LABEL[item.action.toLowerCase()] ?? 'Spends')}</dt><dd className="numeric">{localAmount(t(item.input), language)}</dd></div>
      {item.result && (RECEIPT(item.resultLabel) || CONTRIBUTION(item.resultLabel)) && <div><dt>{t(item.resultLabel)}</dt><dd className="numeric"><TokenAmountText value={item.result}/></dd></div>}
      {item.minimum && <div><dt>{t(poolQuote ? 'Estimated minimum' : 'Minimum you receive')}</dt><dd className="numeric"><TokenAmountText value={item.minimum} rounding="down"/></dd></div>}
      {(item.slippage ?? item.configuredSlippage) && <div><dt>{t('Slippage')}</dt><dd className="numeric">{item.slippage ?? item.configuredSlippage}</dd></div>}
      {item.details.filter(line => (REVIEW_COST_AND_RISK_DETAILS.includes(line.label) || ACTION_RISK_DETAILS.includes(line.label) || REVIEW_STEP_FACTS.includes(line.label) || REVIEW_NEW_POSITION_FACTS.includes(line.label) || line.label === 'Maximum inputs') && !own(item).includes(line))
        .map((line, index) => detail(line, `${index}:${line.label}`))}
      {item.destination && <div><dt>{t('Recipient')}</dt><dd><CopyValue value={item.destination} shown={item.destination} label="Recipient"/></dd></div>}
    </>;
    const feeLabel = (label: string, ceiling: boolean) => approvalFeeOnly ? ceiling ? 'Max network fee for token approval' : 'Estimated network fee for token approval' : label;
    const feeRows = <>{sim.fees.map(line => <div key={`${line.label}:${line.value}`}><dt>{t(feeLabel(line.label, line.treatment === 'CEILING'))}</dt>
      <dd><TokenAmountText className="numeric" value={line.value} rounding={line.treatment === 'ADDITIONAL' ? 'nearest' : 'up'}/>{line.note && <small className="review-block-qualifier">{t(line.note)}</small>}</dd></div>)}
      {payer && <div data-review-detail="From wallet"><dt>{t('From wallet')}</dt><dd className="numeric"><CopyValue value={payer} shown={payer} label="From wallet"/></dd></div>}</>;
    const pays = <p className="review-panel-note">{t(walletPays ? 'Your wallet pays the network fee.' : 'You sign; 0x sends the swap and takes the network fee out of it.')}</p>;
    // A position's operation has rows of its own, once: it spends nothing that a swap's words would describe.
    const allRows = position ? positionRows('execute') : sim.steps.map(item => <Fragment key={item.id}>{stepRows(item)}{own(item).map((line, index) => detail(line, `own-${index}`))}</Fragment>);
    // One step of a workflow confirmed step by step is not the whole of it: its fee says whose it is.
    const sequence = props.sequence && !props.sequence.finished && props.sequence.total > 1 ? props.sequence : null;
    if (view === 'details') return <section className="review-details" aria-label={t('What you will sign')}>
      {rows(allRows)}{rows(<>{walletAsks}{feeRows}</>)}{pays}{warnings}
    </section>;
    const fee = simulationNetworkFee(sim.fees);
    return <section {...root} className="simulation-facts" aria-label={t(poolQuote ? 'Pool quote' : 'Simulation')} data-review-state={ready ? 'ready' : 'pending'} data-position-operation={position?.management.operation}>
      {poolQuote && <p className="review-panel-note">{t('The swap transaction still needs to be simulated.')}</p>}
      <SimulationFacts fee={fee} feeLabel={fee && approvalFeeOnly ? feeLabel('', fee.kind === 'CEILING') : null} feeStep={sequence} feeDetails={<>{rows(<>{feeRows}{walletAsks}</>)}{pays}</>}
        steps={sim.steps.map((item, index) => {
          // "At least" is a floor, said as one; every other result is an estimate.
          const receipt = item.result && RECEIPT(item.resultLabel) ? <>{/at least/.test(item.resultLabel) ? '≥ ' : '≈ '}<TokenAmountText className="numeric" value={item.result}/></> : null;
          const input = item.input && item.input !== '—' ? <span className="numeric">{localAmount(t(item.input), language)}</span> : null;
          const contributed = item.result && CONTRIBUTION(item.resultLabel) ? <>≈ <TokenAmountText className="numeric" value={item.result}/></> : null;
          return { node: item.id, fromWallet: index === 0, stays: index === sim.steps.length - 1, alone: Boolean(position), details: rows(position ? allRows : <>{stepRows(item)}{own(item).map((line, at) => detail(line, `own-${at}`))}</>),
            spendLabel: contributed ? 'You supply' : SPEND_LABEL[item.action.toLowerCase()] ?? 'Spends',
            // What a position gives back, or a leveraged one closed in full, is not paid for with an amount.
            ...position || receipt && own(item).length ? { spend: position ? contributed : null, receive: receipt } : DELIVERS(item.action) ? { spend: null, receive: input } : { spend: contributed ?? input, receive: receipt } };
        })}
        chatOnly={sim.steps.some(item => risk(item).length) ? <dl className="simulation-facts-rows">{sim.steps.flatMap((item, at) => risk(item).map((line, index) => detail(line, `${at}:${index}`)))}</dl> : null}>
        {sim.steps.some(item => leverage(item).length) && <dl className="simulation-facts-rows">{sim.steps.flatMap((item, at) => leverage(item).map((line, index) => detail(line, `${at}:${index}`)))}</dl>}{notes(['attention', 'blocking'])}</SimulationFacts>
    </section>;
  }
  if (stage === 'execute') {
    // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (C2): an expired Review keeps the workflow's summary (only what the owner configured) and marks the fee and
    // the permissions as needing a refreshed Review; no stale figure is shown as current and nothing can be authorized from it.
    if (expired) return <section {...root} className="review-panel-approved review-panel-execute" aria-label={t('Review')} data-review-state="expired" data-position-operation={position?.management.operation}>
      {props.sequenceNote && <p className="review-panel-sequence" role="note">{props.sequenceNote}</p>}
      <ExpiredReviewAlert/>
      {/* BUILD-FLOFI-UX-REFINEMENT-HISTORY-001 (approved reference, expired review): one white card — the operations as configured, the fee and
          permission marked for the refreshed Review, and the wallet requests only when counted. */}
      <div className="review-expired-card">
        <OperationSummary workflow={canvas} context={context}/>
        <dl className="review-panel-rows">
          <div><dt>{t('Network fee')}</dt><dd><RefreshBadge text="Needs to be refreshed" hint="The network fee is calculated again when you refresh the review."/></dd></div>
          {/* A position operation is one Position Manager (or Whirlpools) request that spends no token: structurally no permission and one wallet
              request, whatever the refreshed figures; every amount is marked for the refreshed Review. */}
          <div><dt>{t('Token permission')}</dt><dd>{position ? t('None — this operation needs no token permission') : <RefreshBadge text="Depends on the updated review" hint="The token permission is confirmed again by the refreshed review."/>}</dd></div>
          {position ? <div><dt>{t('Wallet requests')}</dt><dd>1</dd></div>
            : typeof walletRequests === 'number' && <div><dt>{t('Wallet requests')}</dt><dd>{walletRequests}</dd></div>}
        </dl>
      </div>
    </section>;
    if (!ready) return <section {...root} className="review-panel-approved review-panel-execute" aria-label={t('Simulation')} data-review-state={busy ? 'busy' : 'pending'} data-position-operation={position?.management.operation}>
      {props.sequenceNote && <p className="review-panel-sequence" role="note">{props.sequenceNote}</p>}
      <h2>{t('Workflow simulation')}</h2>
      <p className="review-panel-status" role="status">{t(busy ? 'Simulating workflow…' : props.unavailableReason ?? 'Simulate to see the expected result and costs.')}</p>
      <OperationSummary workflow={canvas} context={context}/>
    </section>;
    const asks = review.approvals.length > 0 || signatures.length > 0 || !position && typeof walletRequests === 'number';
    // C1: the valid Review — what the owner authorizes, its costs and permissions, before any wallet request. The ONE action is the footer's.
    return <section {...root} className="review-panel-approved review-panel-execute" aria-label={t('Review')} data-review-state="ready" data-position-operation={position?.management.operation}>
      {props.sequenceNote && <p className="review-panel-sequence" role="note">{props.sequenceNote}</p>}
      {/* UX-03: the status first ("Review ready", until when), then the decision title; never "authorized" before the wallet signs. */}
      {until && <p className="review-panel-validity review-ready-status" data-tone="ready"><span className="simulation-status-dot" aria-hidden="true"/>{t('Review ready · valid until {0}', until)}</p>}
      {/* BUILD-FLOFI-EDITOR-VISUAL-FIDELITY-002 (EXE-01): a valid Review before any wallet request is reviewed, not yet being authorized. */}
      <h2>{t('Check your operation')}</h2>
      {/* P02: what the wallet will be asked for is read first. A position operation asks for no token access and states its one request in its rows. */}
      {asks && <ReviewWalletAsks>{walletAsks}</ReviewWalletAsks>}
      {!position && stepCard('numbered')}
      <dl className="review-panel-rows review-decision-rows">
        {resultRows}
        {/* A position operation asks for no token permission (its rows already state its one wallet request). */}
        {position && !review.approvals.length && <div data-position-row="Token permission"><dt>{t('Token permission')}</dt><dd>{t('None — this operation needs no token permission')}</dd></div>}
      </dl>
      {/* UX-03: "Paid by your wallet" sits beside the fee; only 0x's included fee keeps its own sentence (it changes who sends and pays). */}
      {!walletPays && <p className="review-panel-note">{t('You sign; 0x sends the swap and takes the network fee out of it.')}</p>}
      {/* Without a fee ceiling row to carry "Paid by your wallet", who pays stays said in its own sentence (flofi-security review). */}
      {walletPays && !walletFeeRow && <p className="review-panel-note">{t('Your wallet pays the network fee.')}</p>}
      {warnings}
    </section>;
  }
  // BUILD-FLOFI-UX-EDITOR-FINOPS-001 (B2): the Simulate contextual panel. Before the simulation it lists the operations, says what a simulation does
  // and holds the ONE primary action (Simulate workflow); a valid result states the expected outcome and costs with no authorization language
  // (the footer's "Review operation" leads to Execute, where the Review is authorized); an expired result shows no stale figure.
  const awaiting = !busy && !showResult && !expired;
  const title = poolQuote ? 'Pool quote' : ready ? 'Simulation result' : expired ? 'Simulation expired' : 'Simulate workflow';
  return <section {...root} className="review-panel-approved simulation-context-panel" aria-label={t(poolQuote || ready ? title : 'Simulation')} data-review-state={busy ? 'busy' : expired ? 'expired' : ready ? 'ready' : 'pending'} data-position-operation={position?.management.operation}>
    <SimulationPanelHead title={title}
      subtitle={poolQuote ? t('The swap transaction still needs to be simulated.') : ready ? until ? t('Valid until {0}.', until) : ''
        : expired ? t('Simulate again to refresh the expected result and costs. The previous values are no longer current.')
        : t('Check the expected result, costs and possible risks.')}/>
    {props.sequenceNote && <p className="review-panel-sequence" role="note">{props.sequenceNote}</p>}
    {/* UX-01: the result in the same card language as before the simulation (icons, amounts on their own line, network pill), then its costs. */}
    {showResult ? <>{!position && stepCard('icons')}<dl className="review-panel-rows simulation-result-rows review-decision-rows">{resultRows}</dl></>
      : <OperationSummary workflow={canvas} context={context} heading={null} variant="icons"/>}
    {showResult && stepStates}
    {showResult && nativeSwap && (approvalFeeOnly && !quote?.networkFee || !sim.fees.some(line => line.treatment === 'CEILING' || isIncludedNetworkFee(line))) &&
      <p className="review-panel-note">{t('The network fee is not yet available. Check it before authorizing.')}</p>}
    {showResult && warnings}
    {/* UX-05: the ONE next action of a valid result, in this panel (navigation to Execute; nothing is signed or accepted here). */}
    {/* With its own action on screen (Simulate again, a wallet or network step), the way to Execute is secondary: one primary per moment. */}
    {props.next && !busy && <div className="simulation-panel-action" data-secondary={!ready && props.action ? '' : undefined}>{props.next}</div>}
    {/* The panel's action states its own reason when it is closed; the status line covers a run in progress and a reason with no action here. */}
    {!ready && (busy || props.unavailableReason && !props.action) && <p className="review-panel-status" role="status">{t(busy ? 'Simulating workflow…' : props.unavailableReason!)}</p>}
    {awaiting && <SimulationExplainer/>}
    {!ready && action}
  </section>;
}

/** B2: the Simulate panel's title row (a flask mark, the title and one line under it). */
export function SimulationPanelHead({ title, subtitle }: { title: string; subtitle: string }) {
  const { t } = useLocale();
  return <div className="simulation-panel-head"><span className="simulation-panel-mark" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3"/><path d="M7.5 15h9"/></svg></span>
    <div><h2>{t(title)}</h2>{subtitle && <p>{subtitle}</p>}</div></div>;
}
/** B2: what a simulation does, before the owner runs it. */
export function SimulationExplainer() {
  const { t } = useLocale();
  return <div className="simulation-explainer" role="note"><span aria-hidden="true">i</span><div><strong>{t('What does the simulation do?')}</strong>
    <p>{t('It estimates the result of your operation and shows the expected costs, without moving your funds.')}</p></div></div>;
}
/** C2: the Review expired — said first, in its own surface, with what to do. */
export function ExpiredReviewAlert() {
  const { t } = useLocale();
  // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001: a soft-orange notice with a discreet warning triangle — an expiry is not a loss of funds (never alarm red).
  return <div className="review-expired-alert" role="alert"><span className="review-expired-mark" aria-hidden="true">
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M12 2.8c.7 0 1.3.4 1.7 1l8.6 15c.7 1.2-.2 2.7-1.6 2.7H3.3c-1.4 0-2.3-1.5-1.6-2.7l8.6-15c.4-.6 1-1 1.7-1Z"/><path d="M12 8.6v5.6M12 17.2v.1" stroke="var(--surface)" strokeWidth="2.2" strokeLinecap="round"/></svg></span>
    <div><strong>{t('Your review expired.')}</strong><p>{t('Refresh the simulation and check the new values before authorizing.')}</p></div></div>;
}
/**
 * UX-03 (owner guidelines of 21-11-2026): a short contextual help beside a label — an "i" button whose text opens under it on click, tap or
 * keyboard (never a hover-only tooltip) and is part of its accessible name. Presentation only.
 */
export function InfoHint({ text }: { text: string }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  // Closes with Escape (consumed only while open), and when focus leaves the hint; the text is in the button's name, never a hover-only title.
  return <span className="info-hint" data-open={open || undefined} onKeyDown={event => { if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); } }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
    <button type="button" className="info-hint-button" aria-expanded={open} aria-label={t('More information: {0}', t(text))} onClick={() => setOpen(value => !value)}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.1" strokeLinecap="round"/></svg></button>
    {open && <span className="info-hint-text" role="note">{t(text)}</span>}</span>;
}
/**
 * UX-03: the network-fee row of a Review or a simulation result — "Max network fee" on the left, its ceiling on the right (rounded UP by its
 * producer), and under it who pays it when that is the owner's wallet, with the pricing caveat as contextual help. Never a USD figure without a
 * verified price (none reaches this panel).
 */
export function MaximumFeeRow({ value, walletPays, priced, walletSets = true, valueTitle }: { value: ReactNode; walletPays: boolean; priced: boolean;
  /** False when FloFi fixed the fee (MASTER-002): the hint that the wallet sets it is then left out. */ walletSets?: boolean; valueTitle?: string | undefined }) {
  const { t } = useLocale();
  return <div className="review-fee-row"><dt>{t('Max network fee')}</dt>
    <dd><span className="review-fee-value" title={valueTitle}>{value}</span>{(walletPays || priced) && <small className="review-block-qualifier review-fee-note">
      {/* The pricing caveat stays visible ("at today's prices"); the hint says the wallet sets the final fee (flofi-security review). */}
      <span>{walletPays && priced ? t('Paid by your wallet · at today\'s prices') : walletPays ? t('Paid by your wallet') : t('At today\'s prices')}</span>
      {priced && walletSets && <InfoHint text="At today's prices; your wallet sets the final fee."/>}</small>}</dd></div>;
}
/** C2: a value that only a refreshed Review can state (never a stale figure); `hint` says why, on hover and to assistive technology. */
export function RefreshBadge({ text, hint = null }: { text: string; hint?: string | null }) {
  const { t } = useLocale();
  return <span className="review-refresh-badge" title={hint ? t(hint) : undefined}>{t(text)}{hint && <>
    <svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.1" strokeLinecap="round"/></svg>
    <span className="sr-only">. {t(hint)}</span></>}</span>;
}

const shortAccountText = (account: string) => `${account.slice(0, 6)}…${account.slice(-4)}`;
/** P04: a multi-step workflow's simulation, step by step: what this result covers, and what waits for an earlier step. */
function SequenceSimulationList({ sequence, result }: { sequence: SequencePresentation; result: boolean | 'QUOTED' }) {
  const { t } = useLocale();
  return <section className="sequence-simulation" aria-label={t('Simulation by step')}>
    <ol>{sequenceSimulationSteps(sequence, result).map(step => <li key={step.number} data-simulation-state={step.state}>
      <span>{t('Step {0}', step.number)} · {t(step.action)}</span><strong>{t(step.text.key, ...step.text.args)}</strong></li>)}</ol>
  </section>;
}

/** Board 07: what blocks the simulation, the server's own numbers when it has them, and the one next action (the footer keeps "Simulate again"). */
export function BlockerPanel({ title, message, owner, feeShortfall, simulation = false, action = null, step = null, root }: { title: string; message: string; error: string | null; owner: string | null;
  feeShortfall: NativeFeeShortfall | null; simulation?: boolean;
  /** BUILD-FLOFI-UX-EDITOR-FINOPS-001 (B2): on Simulate, the panel holds the one primary action (Simulate again) after the blocker's own actions. */
  action?: ReactNode;
  /** P08: the step that was refused, when the workflow has several. */
  step?: SequencePresentation | null;
  /** The owning panel's root props (focus kept across layouts), when the blocker is one of its layouts. */
  root?: PanelRoot }) {
  const { t } = useLocale();
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  const fee = feeShortfallView(feeShortfall);
  const address = fee?.owner ?? owner;
  const copy = async () => {
    if (!address) return;
    try { await navigator.clipboard.writeText(address); setCopied('copied'); } catch { setCopied('failed'); }
  };
  const heading = fee ? t('Not enough {0} on {1} for the network fee', fee.symbol, t(fee.network)) : t(title);
  return <section {...root} className="review-panel-approved review-panel-blocked" aria-label={t(simulation ? 'Simulation' : 'Before authorizing')} data-review-state="blocked">
    {!simulation && <p className="eyebrow">{t('BEFORE AUTHORIZING')}</p>}
    {simulation ? <><h2>{t('Workflow simulation')}</h2><h3>{heading}</h3></> : <h2>{heading}</h2>}
    {step && <p className="review-panel-step">{t('Step {0} of {1}: {2}', step.current, step.total, t(step.steps[step.current - 1]?.action ?? 'Action'))}</p>}
    {fee && <dl className="review-panel-rows">
      <div><dt>{t('You have')}</dt><dd className="numeric">{fee.balance} {fee.symbol}</dd></div>
      <div><dt>{t('The fee can reach')}</dt><dd className="numeric">{fee.fee} {fee.symbol}</dd></div>
      {fee.sends && <div><dt>{t('This request also sends')}</dt><dd className="numeric">{fee.sends} {fee.symbol}</dd></div>}
      {/* KAN-20 (a Solana Batch Payment): the token-account deposits the fee includes at most (labelled as included, so the rows add up), and the SOL
        kept as Solana's minimum balance. */}
      {fee.deposits && <div><dt>{t('Includes token-account deposits, at most')}</dt><dd className="numeric">{fee.deposits} {fee.symbol}</dd></div>}
      {fee.reserve && <div><dt>{t('Kept as Solana\'s minimum balance')}</dt><dd className="numeric">{fee.reserve} {fee.symbol}</dd></div>}
      <div data-emphasis="attention"><dt>{t('Missing, at least')}</dt><dd className="numeric">{fee.missing} {fee.symbol}</dd></div>
    </dl>}
    {(fee || t(message) !== heading) && <p className="review-panel-note">{fee ? t('Send a little {0} on the {1} network to this wallet, from an exchange or another wallet. Nothing was sent.', fee.symbol, t(fee.network)) : t(message)}</p>}
    {/* ADR-0010: paying this fee in USDC through Circle was considered for this request; why it was not available, in plain words. */}
    {fee?.alternatives?.length ? <p className="review-panel-note">{t('Paying this fee in USDC through Circle is not available: {0}.', t(circleUnavailableReason(fee.alternatives[0]!)))}</p> : null}
    <div className="review-panel-actions">
      {address && (fee || /network fee/i.test(message)) && <button type="button" className="secondary" onClick={() => void copy()}>{t('Copy address')} <span className="numeric">{`${address.slice(0, 6)}…${address.slice(-4)}`}</span></button>}
      <span role="status" className={copied ? undefined : 'sr-only'}>{copied ? t(copied === 'copied' ? 'Address copied.' : 'Address could not be copied.') : ''}</span>
    </div>
    {action}
  </section>;
}

// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { BridgeRequoteChanges } from './bridge-requote-changes';
import { requotedMessage } from '../domain/simulation-presentation';
import { slippageRangeMessage } from '../domain/slippage-policy';
import { useLocale } from '../i18n/locale';

import { useEffect, useState, type FormEvent } from 'react';
import { CommitInput, CompactOptionDetail, CompactOptionList, ROUTING_NAMES } from './compact-options';
import { editorReducer } from '../domain/editor';
import type { Command } from '../domain/commands';
import { ROUTER_MAXIMUM_SLIPPAGE_BPS, ROUTER_PHASES, type RouteChange, type RouterPhase } from '@defi-workflow-engine/workflow-contracts';
import { createRouterNode, routerChainChoices, routerDetails, routerInputForNetworks, routerInputOf, routerNetworkOfInput, ROUTER_DEFAULT_SLIPPAGE, ROUTER_NETWORK_OPTIONS,
  ROUTER_ROUTING_LABEL, routerDisabledCode, type RouterBridgeInput, type RouterDestination, type RouterNetwork, type RouterRouting, type RouterSource } from '../domain/router-authoring';
import { copilotCopy } from '../domain/copilot-messages';
import { formatTokenAmount } from '../domain/jupiter-authoring';
import { formatDisplayTokenAmount, type DisplayLanguage, type DisplayRounding } from '../domain/token-amount-display';
import { useWorkflow } from '../state/workflow-store';
import { TokenAmountInput } from './token-amount-input';
import { AppliedSlippageControls, appliedSlippageMessage, PriceDifferenceInput, SlippageChoices } from './price-difference-input';
import { appliedSlippageCommand, sameStepContent } from '../domain/applied-slippage';
import { useRouter } from '../state/router-store';
import { useBuild009Wallet } from '../state/build009-wallet-store';
import { authoringEnvironment, useExecutionEnvironment } from '../state/capability-store';
import { PendingExecutionNote } from './execution-concurrency-notes';
import { walletNonceMessage } from '../domain/wallet-nonce';
import { floFiWalletMessage } from '../wallet/flofi-signing';

/**
 * Network labels: mainnet keeps the BUILD-ROUTER-001 wording; the testnet journey names Base Sepolia / Arbitrum Sepolia; BUILD-RH-002 adds
 * the Robinhood Chain routes, whose source and destination tokens differ (USDC ⇄ USDG); BUILD-BASE-001 adds Arbitrum One → Base.
 */
type Labels = { src: string; dst: string; dstShort: string; srcScan: string; dstScan: string; token: string };
const RH_SCAN = 'Robinhood Chain explorer';
const LABELS: Readonly<Record<RouterNetwork, Labels>> = {
  mainnet: { src: 'Base', dst: 'Arbitrum One', dstShort: 'Arbitrum', srcScan: 'Basescan', dstScan: 'Arbiscan', token: 'USDC' },
  testnet: { src: 'Base Sepolia', dst: 'Arbitrum Sepolia', dstShort: 'Arbitrum Sepolia', srcScan: 'Base Sepolia explorer', dstScan: 'Arbitrum Sepolia explorer', token: 'USDC' },
  'base-to-robinhood': { src: 'Base', dst: 'Robinhood Chain', dstShort: 'Robinhood Chain', srcScan: 'Basescan', dstScan: RH_SCAN, token: 'USDC' },
  'robinhood-to-base': { src: 'Robinhood Chain', dst: 'Base', dstShort: 'Base', srcScan: RH_SCAN, dstScan: 'Basescan', token: 'USDG' },
  'arbitrum-to-robinhood': { src: 'Arbitrum One', dst: 'Robinhood Chain', dstShort: 'Robinhood Chain', srcScan: 'Arbiscan', dstScan: RH_SCAN, token: 'USDC' },
  'robinhood-to-arbitrum': { src: 'Robinhood Chain', dst: 'Arbitrum One', dstShort: 'Arbitrum', srcScan: RH_SCAN, dstScan: 'Arbiscan', token: 'USDG' },
  // BUILD-BASE-001: Base bridge IN from Arbitrum One.
  'ethereum-to-base': { src: 'Ethereum', dst: 'Base', dstShort: 'Base', srcScan: 'Etherscan', dstScan: 'Basescan', token: 'USDC' },
  'base-to-ethereum': { src: 'Base', dst: 'Ethereum', dstShort: 'Ethereum', srcScan: 'Basescan', dstScan: 'Etherscan', token: 'USDC' },
  'ethereum-to-arbitrum': { src: 'Ethereum', dst: 'Arbitrum One', dstShort: 'Arbitrum One', srcScan: 'Etherscan', dstScan: 'Arbiscan', token: 'USDC' },
  'arbitrum-to-ethereum': { src: 'Arbitrum One', dst: 'Ethereum', dstShort: 'Ethereum', srcScan: 'Arbiscan', dstScan: 'Etherscan', token: 'USDC' },
  'ethereum-to-robinhood': { src: 'Ethereum', dst: 'Robinhood Chain', dstShort: 'Robinhood Chain', srcScan: 'Etherscan', dstScan: 'Robinhood Chain explorer', token: 'USDC' },
  'robinhood-to-ethereum': { src: 'Robinhood Chain', dst: 'Ethereum', dstShort: 'Ethereum', srcScan: 'Robinhood Chain explorer', dstScan: 'Etherscan', token: 'USDG' },
  'arbitrum-to-base': { src: 'Arbitrum One', dst: 'Base', dstShort: 'Base', srcScan: 'Arbiscan', dstScan: 'Basescan', token: 'USDC' },
};
/** Whole-token bounds of a pair, e.g. "1" and "100". */
const bound = (units: string, decimals: number) => formatTokenAmount(units, decimals);
const explorerTx = (network: RouterNetwork, chain: 'source' | 'destination', hash: string) =>
  (chain === 'source' ? ROUTER_NETWORK_OPTIONS[network].profile.source.explorer : ROUTER_NETWORK_OPTIONS[network].profile.destination.explorer) + 'tx/' + hash;

/**
 * Canvas form for the canonical cross-chain bridge node (USDC → USDC, or USDC ⇄ USDG with Robinhood Chain, through the Cross-chain Router).
 * BUILD-FLOFI-UX-FIX-003: `options` is the card's compact settings for an existing bridge (recipient, routing, slippage) without protocol text; the
 * route, token and amount stay as authored (the card and the chat edit them) and go unchanged into the same validated SET_ROUTER_BRIDGE command.
 */
export function RouterForm({ nodeId, onDone, network: initialNetwork, options = false, direct = false }: { nodeId?: string; onDone?: () => void; network?: RouterNetwork; options?: boolean;
  /** APPV2: an existing bridge's settings apply as they change (`applySetting`), with no "Review bridge change". Absent, exactly as before. */
  direct?: boolean }) {
  const { t: tr } = useLocale();
  const { walletEnvironment } = useExecutionEnvironment();
  const { state, propose, dispatch, dismissProposal, context, executedNodeIds = [], amountInputs = {}, bridgeNetworkInputs = {}, editCanvasAmount, editBridgeNetworks } = useWorkflow();
  const node = state.workflow.nodes.find(n => n.nodeId === nodeId), existing = node ? routerDetails(node) : null;
  const start = ROUTER_NETWORK_OPTIONS[existing?.network ?? initialNetwork ?? 'mainnet'];
  const [input, setInput] = useState<RouterBridgeInput>(existing ? routerInputOf(existing)
    : { source: start.source, destination: start.destination, token: 'USDC', amount: '', recipient: '', slippage: ROUTER_DEFAULT_SLIPPAGE, routing: 'AUTO' });
  const [error, setError] = useState('');
  const set = (patch: Partial<RouterBridgeInput>) => {
    if (patch.amount !== undefined && nodeId) editCanvasAmount(nodeId, patch.amount);
    if (nodeId && (patch.source !== undefined || patch.destination !== undefined)) editBridgeNetworks(nodeId, {
      ...(patch.source !== undefined ? { source: patch.source } : {}), ...(patch.destination !== undefined ? { destination: patch.destination } : {}),
    });
    setInput(value => ({ ...value, ...patch, source: nodeId ? value.source : patch.source ?? value.source,
      destination: nodeId ? value.destination : patch.destination ?? value.destination, amount: nodeId ? value.amount : patch.amount ?? value.amount }));
  };
  // The wallet's environment bounds the choice; within it the chosen chains select the route (mainnet also offers the Robinhood Chain routes).
  const authoring = authoringEnvironment(walletEnvironment), environment = authoring === 'unknown' ? null : authoring;
  const chosen = { ...input, ...(nodeId ? bridgeNetworkInputs[nodeId] : {}) }, routed = routerNetworkOfInput(chosen);
  // An existing card can temporarily have an incompatible draft pair. Keep its authored labels and block Review until the draft matches a pair.
  const draftUncertified = Boolean(nodeId && (!existing || !routed));
  const network: RouterNetwork | null = !environment ? null : routed && ROUTER_NETWORK_OPTIONS[routed].environment === environment ? routed : nodeId ? null : environment;
  const displayed = nodeId ? existing && (routed ?? existing.network) : network;
  const option = displayed ? ROUTER_NETWORK_OPTIONS[displayed] : null;
  const maximumSlippageBps = option?.profile.maximumSlippageBps ?? ROUTER_MAXIMUM_SLIPPAGE_BPS;
  const choices = environment && option?.environment === environment ? routerChainChoices(environment, option.source) : null;
  const fields = option ? routerInputForNetworks({ ...input, amount: nodeId ? amountInputs[nodeId] ?? input.amount : input.amount }, option) : input;
  const destinationLabel = displayed ? LABELS[displayed].dstShort : null;
  const guidance = draftUncertified ? 'Choose matching networks' : !network ? 'Connect a wallet on a supported network to configure Bridge.' : null;
  const chooseSource = (source: RouterSource) => {
    if (!environment) return;
    const destinations = routerChainChoices(environment, source).destinations;
    set({ source, ...destinations.includes(fields.destination) ? {} : { destination: destinations[0]! } });
  };
  /**
   * APPV2 (owner request of 2026-12-06): in V2's settings an existing bridge's routing applies when it is chosen and its recipient when it is
   * committed (Enter, or focus leaving it), with no separate "Review bridge change": one ordinary edit of the APPLIED bridge with only that setting
   * changed (a draft amount or network on the card is never applied with it; the card applies those), validated as the proposal was. A step
   * already executed in this run stays a proposal the owner reviews, as its max price difference does. The new revision retires every quote,
   * simulation and Review: Simulate, Review and the wallet signature are still required.
   */
  const applies = Boolean(direct && options && nodeId && existing);
  function applySetting(patch: Partial<Pick<RouterBridgeInput, 'routing' | 'recipient'>>) {
    if (!nodeId || !existing || !node) return;
    const applied = routerInputOf(existing), next = { ...applied, ...patch };
    if (next.routing === applied.routing && next.recipient === applied.recipient) { setError(''); return; }
    const command: Command = { type: 'SET_ROUTER_BRIDGE', nodeId, input: next, source: 'CANVAS', baseRevision: state.workflow.revision };
    let unchanged: boolean;
    try {
      const rebuilt = createRouterNode(nodeId, next);
      const preview = editorReducer(state, command, context);
      if (preview.error) throw new Error(preview.error);
      unchanged = preview.workflow === state.workflow || sameStepContent(rebuilt as unknown as NonNullable<typeof node>, node);
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : 'ROUTER_INPUT_INVALID';
      // A recipient that is not an address of the destination network is named in words (the existing message of the universal bridge's field).
      setError(code === 'ROUTER_RECIPIENT_INVALID' && destinationLabel ? tr('Enter a valid {0} address.', tr(destinationLabel)) : slippageRangeMessage(code, maximumSlippageBps) ?? code);
      return;
    }
    setError('');
    // Review BRIDGE-3: the same step written another way (an address in another letter case) is no edit: nothing is applied, a pending
    // proposal stays, and a step that follows an earlier one is not counted as set again.
    if (unchanged) return;
    // Review BRIDGE-1 (reported to the owner, not changed: a fallback to the proposal would change the approved interaction): rebuilding a step
    // its settings cannot express (stricter earlier editing bounds) also changes that.
    if (executedNodeIds.includes(nodeId)) { propose(command); return; }
    dismissProposal(); dispatch(command);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (applies || !network || draftUncertified) return;
    // An existing bridge's settings apply their max price difference on their own (`commitSlippage`): this proposal carries the APPLIED limit,
    // never an older draft of it.
    const proposed = options && existing ? { ...fields, slippage: existing.slippage } : fields;
    try {
      createRouterNode(nodeId ?? 'node-preview', proposed); setError('');
      propose(nodeId ? { type: 'SET_ROUTER_BRIDGE', nodeId, input: proposed, source: 'CANVAS', baseRevision: state.workflow.revision }
        : { type: 'ADD_ROUTER_BRIDGE', input: proposed, source: 'CANVAS', baseRevision: state.workflow.revision });
      onDone?.();
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : 'ROUTER_INPUT_INVALID';
      setError(slippageRangeMessage(code, maximumSlippageBps) ?? code);
    }
  }
  /**
   * PR #254 follow-up: an existing bridge's max price difference applies at once (a preset click, or a typed value on Enter or focus leaving it),
   * like the swap card's: one ordinary edit of the APPLIED bridge with only its slippage changed (`appliedSlippageCommand`; a draft amount,
   * network, recipient or routing is never applied with it). Nothing is simulated, authorized or signed. Returns why a value cannot be applied.
   */
  function commitSlippage(slippage: string): string | null {
    if (!nodeId) return null;
    const result = appliedSlippageCommand(state, nodeId, slippage, context, { executed: executedNodeIds.includes(nodeId) });
    if ('code' in result) return appliedSlippageMessage(result.code, maximumSlippageBps);
    // Only the slippage changes: applied at once. Otherwise (the bridge cannot be rebuilt exactly) the same edit is a proposal the owner reviews.
    if (!result.exact) { propose(result.command); return null; }
    dismissProposal(); dispatch(result.command); setError('');
    return null;
  }
  const compact = options && Boolean(nodeId);
  return <form className={`inspector-fields${compact ? ' bridge-options-form' : ''}`} aria-label={tr(nodeId ? 'Edit cross-chain bridge' : network === 'testnet' ? 'Create testnet cross-chain bridge' : 'Create cross-chain bridge')} onSubmit={submit}>
    {guidance && <p className="muted">{tr(guidance)}</p>}
    {!compact && <>{network && <p className="muted">{tr(network === 'testnet' ? 'Cross-chain Router · Base Sepolia → Arbitrum Sepolia · test USDC → USDC. No real funds; any wallet can use it. A route is chosen and shown at Review.'
      : `Cross-chain Router · ${option!.sourceLabel} → ${option!.destinationLabel} · ${option!.pair.source.symbol} → ${option!.pair.destination.symbol}. Real funds on mainnet; a route is chosen and shown at Review.`)}</p>}
    <label>{tr("Network")}<select aria-label={tr("Cross-chain network")} value={environment ?? ''} disabled>
      <option value={environment ?? ''}>{tr(environment === 'mainnet' ? 'Mainnet (real funds)' : environment === 'testnet' ? 'Testnet (test USDC)' : 'Network')}</option></select></label>
    <label>{tr("Source chain")}<select aria-label={tr("Cross-chain source chain")} value={option?.source ?? ''} disabled={!choices || choices.sources.length < 2}
      onChange={e => chooseSource(e.target.value as RouterSource)}>{(choices?.sources ?? [option?.source ?? '']).map(source => <option key={source} value={source}>{tr(source || 'Network')}</option>)}</select></label>
    <label>{tr("Destination chain")}<select aria-label={tr("Cross-chain destination chain")} value={option?.destination ?? ''} disabled={!choices || choices.destinations.length < 2}
      onChange={e => set({ destination: e.target.value as RouterDestination })}>{(choices?.destinations ?? [option?.destination ?? '']).map(destination =>
        <option key={destination} value={destination}>{tr(destination === 'Arbitrum' ? 'Arbitrum One' : destination || 'Network')}</option>)}</select></label>
    <label>{tr("Token")}<select aria-label={tr("Cross-chain token")} value={fields.token} disabled={!option}><option value={fields.token}>{tr(`${fields.token} → ${option?.pair.destination.symbol ?? fields.token}`)}</option></select></label>
    <label>{tr(`Amount (${fields.token})`)}<TokenAmountInput aria-label={tr(`Cross-chain amount (${fields.token})`)} maxLength={40} value={fields.amount} onValueChange={amount => set({ amount })}/></label></>}
    <label>{tr("Recipient")}{tr(destinationLabel ? ` on ${destinationLabel}` : '')}{applies
      ? <CommitInput aria-label={tr("Cross-chain recipient")} autoComplete="off" spellCheck={false} maxLength={42} placeholder={tr("Your connected wallet")} value={input.recipient}
        applied={routerInputOf(existing!).recipient} onDraft={recipient => set({ recipient })} onCommit={recipient => applySetting({ recipient })}/>
      : <input aria-label={tr("Cross-chain recipient")} autoComplete="off" spellCheck={false} maxLength={42} placeholder={tr("Your connected wallet")} value={input.recipient}
        onChange={e => set({ recipient: e.target.value })}/>}</label>
    <label>{tr("Routing")}<select aria-label={tr("Cross-chain routing policy")} value={input.routing} onChange={e => {
      const routing = e.target.value as RouterRouting;
      set({ routing }); if (applies) applySetting({ routing });
    }}>
      {/* APPV2: brief routing names, the selected one explained under the field (`compact-options.tsx`); without V2, exactly as before. */}
      <CompactOptionList names={ROUTING_NAMES} options={(Object.keys(ROUTER_ROUTING_LABEL) as RouterRouting[]).map(k => ({ value: k, text: tr(ROUTER_ROUTING_LABEL[k]) }))}/></select></label>
    <CompactOptionDetail text={tr(ROUTER_ROUTING_LABEL[input.routing])}/>
    {compact && existing ? <AppliedSlippageControls label={tr('Max price difference (%)')} inputLabel={tr('Cross-chain max price difference (%)')} maxLength={5}
      bps={existing.slippage} maximumBps={maximumSlippageBps} onCommit={commitSlippage}/> : <>
      <label>{tr('Max price difference (%)')}<PriceDifferenceInput aria-label={tr('Cross-chain max price difference (%)')} maxLength={5} bps={input.slippage} onBpsChange={slippage => set({ slippage })}/></label>
      <SlippageChoices bps={input.slippage} maximumBps={maximumSlippageBps} onBpsChange={slippage => set({ slippage })}/></>}
    {!compact && network && option && <small>{tr(network === 'testnet' ? 'Between 0.5 and 5 test USDC per bridge (the testnet relayer has little liquidity).' : network === 'mainnet' ? 'Maximum 100 USDC per bridge in this release.'
      : `Between ${bound(option.pair.minimumAmount, option.pair.source.decimals)} and ${bound(option.pair.maximumAmount, option.pair.source.decimals)} ${option.pair.source.symbol} per bridge in this release.`)}{tr(" The minimum you receive is fixed in the reviewed deposit.")}</small>}
    {error && <p role="alert">{tr(error)}</p>}
    {!applies && <button type="submit" disabled={!network || draftUncertified}>{tr(nodeId ? 'Review bridge change' : 'Review bridge proposal')}</button>}
    {onDone && <button type="button" className="quiet" onClick={onDone}>{tr("Cancel")}</button>}
  </form>;
}

const messagesFor = (l: Labels): Record<string, string> => ({
  ETHEREUM_MAINNET_NOT_ENABLED: 'Ethereum Mainnet routing is not enabled on this server.',
  ROUTER_NOT_ENABLED: 'The Cross-chain Router is not enabled on this server.', ROUTER_TESTNET_NOT_ENABLED: 'The testnet Cross-chain Router is not enabled on this server.',
  ROUTER_STORAGE_NOT_CONFIGURED: 'Execution storage is not configured on this server.',
  ROUTER_PAIR_UNSUPPORTED: 'Choose matching networks',
  ROUTER_WALLET_REQUIRED: 'Connect a wallet first.', ROUTER_WRONG_CHAIN: `Switch your wallet to ${l.src}.`, ROUTER_WRONG_OWNER: 'Select the wallet account shown in Review.',
  ROUTER_REVIEW_REQUIRED: 'Accept the current Review first.', ROUTER_REVIEW_EXPIRED: 'This Review expired. Get a fresh route and review again.',
  ROUTE_CHANGED: 'The provider no longer offers the reviewed route. Your authorization was cleared and nothing was sent. Get a fresh route, then review it.',
  // BUILD-FLOFI-MAINNET-EXEC-002: re-quoted in place (same run, same workflow); the fresh Review needs its own authorization.
  ROUTER_REQUOTED_REVIEW_REQUIRED: 'The quote moved after your Review, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.',
  ROUTER_REQUOTE_REQUIRED: 'A fresh route and Review are required before you can authorize again.',
  ROUTER_STATE_CHANGED_REVIEW_REQUIRED: 'Chain state changed materially since Review. Your authorization was cleared and nothing was sent.',
  ROUTER_ROUTE_REVALIDATION_UNAVAILABLE: 'The routing provider could not confirm the reviewed route right now. Nothing was sent; try again shortly.',
  ROUTER_SEMANTIC_REVISION_CHANGED: 'The workflow changed. Simulate the current bridge again.', ROUTER_NO_EXECUTABLE_ROUTE: 'No allowed provider returned a route Flofi can reconcile.',
  ROUTER_INSUFFICIENT_USDC: `Your wallet needs more USDC on ${l.src} for this bridge.`, ROUTER_INSUFFICIENT_TOKEN: `Your wallet needs more ${l.token} on ${l.src} for this bridge.`,
  ROBINHOOD_MAINNET_NOT_ENABLED: 'Robinhood Chain routes are not enabled on this server.', ROUTER_INSUFFICIENT_GAS_ETH: `Your wallet needs more ETH on ${l.src} for network fees.`,
  ROUTER_SIMULATION_UNAVAILABLE: 'The network provider cannot simulate these transactions. Nothing was signed.',
  ROUTER_SIMULATION_DEPOSIT_REVERTED: 'The simulation of the bridge deposit failed. Nothing was signed.', ROUTER_UNEXPECTED_CONTRACT: 'A contract does not match its verified deployment.',
  ROUTER_OWNER_NONCE_IN_USE: 'An earlier request from this wallet is still waiting in your wallet, or its result is still being checked, and it holds the next transaction slot (nonce). Confirm or reject it in your wallet; FloFi keeps tracking it. Then simulate again.',
  ROUTER_WALLET_NONCE_MISMATCH: 'Your wallet would use a different transaction number. Let pending transactions confirm first.',
  ROUTER_ATTEMPT_ACTIVE_OBSERVE_EXISTING: 'A transaction is still being observed. Check it before continuing.',
  ROUTER_DEPOSIT_IDENTITY_IN_FLIGHT_SIMULATE_AGAIN: 'This exact deposit (the same quote) is already handled by another FloFi execution, which keeps tracking it. Get a new route for a separate deposit.',
  ROUTER_SUBMISSION_UNKNOWN_OBSERVE_EXISTING: 'The wallet result is unknown. Flofi is observing the network and will not send another request.',
  ROUTER_REJECTED: 'You declined the request in your wallet. Nothing was sent.', ROUTER_TRANSACTION_PENDING: `The transaction is pending on ${l.src}.`,
  ROUTER_TRANSACTION_NOT_OBSERVED: 'No transaction is visible yet. Observe again; nothing will be resent.',
  ROUTER_DESTINATION_PENDING: `The deposit is confirmed on ${l.src}. Waiting for the Across fill on ${l.dstShort}.`,
  ROUTER_AWAITING_FINALITY: `The fill is observed on ${l.dstShort}. Waiting for both chains to reach their safe head before success.`,
  ROUTER_FILL_DEADLINE_PASSED_REFUND_EXPECTED: `No fill arrived before the fill deadline. Across refunds the deposit to you on ${l.src}; Flofi is watching for it.`,
  ROUTER_REFUND_NOT_OBSERVED: `Waiting for the refund on ${l.src}.`, ROUTER_DEPOSIT_REVERTED: `The deposit reverted on ${l.src}; no USDC left your wallet.`,
  ROUTER_SUBMISSION_EXPIRED_NOT_EXECUTED: 'The deposit was not executed and can no longer execute. No USDC left your wallet.',
  ROUTER_NONCE_CONSUMED_BY_DIFFERENT_TRANSACTION: 'Your wallet sent a different transaction instead (for example a cancellation). No USDC was bridged.',
  ROUTER_FILL_RECIPIENT_MISMATCH: 'The destination fill does not match the reviewed recipient. The run needs your attention.',
  ROUTER_FILL_BELOW_MINIMUM: 'The destination fill is below the reviewed minimum. The run needs your attention.',
  ROUTER_TRANSACTION_MISMATCH: 'The reported transaction is not the reviewed call. The run needs your attention; nothing will be resent.',
  ROUTER_EXECUTION_NOT_ENABLED: 'Owner execution is not enabled on this server. Quotes, simulation and Review remain read-only.',
  // BUILD-JOURNEY-001: wallet session and ownership.
  WALLET_SESSION_REQUIRED: 'Sign in with your wallet first. Signing in moves no funds and authorizes no transaction.',
  RUN_OWNER_MISMATCH: 'This run belongs to another wallet. Only the wallet that created it can open or continue it.',
  WALLET_SIGNATURE_INVALID: 'The sign-in signature does not match the connected account. Nothing was changed.',
  WALLET_SIGN_IN_CHALLENGE_INVALID: 'The sign-in request expired. Sign in again.',
  ROUTER_WALLET_CHANGED_REVIEW_REQUIRED: 'The wallet account changed after Review. That authorization was cleared; review the route again before signing.',
  ROUTER_WALLET_ACCOUNT_CHANGED: 'Your wallet switched accounts. The previous account was signed out and any unused authorization it had was cleared. Sign in with the connected account.',
  ROUTER_SEMANTIC_EDIT_REQUIRES_REVIEW: 'The workflow changed after Review. That authorization was cleared; simulate and review again.',
});
const changeLabel: Record<RouteChange, string> = { CHAIN_CHANGED: 'chain', TOKEN_CHANGED: 'token', AMOUNT_CHANGED: 'amount', RECIPIENT_CHANGED: 'recipient',
  DEPOSITOR_CHANGED: 'depositor', REFUND_ADDRESS_CHANGED: 'refund address', PROVIDER_CHANGED: 'routing provider', PROTOCOL_CHANGED: 'bridge protocol',
  STEPS_CHANGED: 'route steps', FEES_OUT_OF_BOUNDS: 'fees above the reviewed amount', FEE_RECIPIENT_CHANGED: 'fee recipient', MINIMUM_OUTPUT_DECREASED: 'lower minimum received',
  SLIPPAGE_CHANGED: 'slippage', APPROVAL_CHANGED: 'approval', TRANSACTION_TARGET_CHANGED: 'transaction target', TRANSACTION_FUNCTION_CHANGED: 'transaction function',
  VALUE_CHANGED: 'transaction value', BRIDGE_CONTRACT_CHANGED: 'bridge contracts', BRIDGE_MESSAGE_CHANGED: 'destination message', CALLDATA_CHANGED: 'calldata',
  QUOTE_CHANGED: 'quote', DEADLINE_CHANGED: 'deadlines' };
/**
 * A token amount of one side of the route (its own decimals and symbol). BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R06/R07): six significant
 * digits in the reader's separators, rounded by purpose (a minimum down, a fee, ceiling or allowance up, anything else to the nearest, "≈");
 * `exact` keeps every digit where the sentence says "exactly". Presentation only: the record keeps base units.
 */
const tokenAmount = (side: { decimals: number; symbol: string }, language: DisplayLanguage) => (units: string | null | undefined, rounding: DisplayRounding | 'exact' = 'nearest') => !units ? '--'
  : rounding === 'exact' ? `${formatTokenAmount(units, side.decimals)} ${side.symbol}` : formatDisplayTokenAmount({ units, decimals: side.decimals }, { rounding, language, symbol: side.symbol, unavailable: '--' });
/** A network-fee ceiling in wei: rounded up, never below itself. */
const eth = (wei: string | null | undefined, language: DisplayLanguage) => wei ? formatDisplayTokenAmount({ units: wei, decimals: 18 }, { rounding: 'up', language, symbol: 'ETH', unavailable: 'not available' }) : 'not available';
const providerLabel = (p: string) => p === 'lifi' ? 'LI.FI' : p === 'across' ? 'Across (direct)' : p;
const LIFECYCLE: readonly RouterPhase[] = ['PREPARED', 'AUTHORIZED', 'SOURCE_SUBMITTED', 'SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED', 'RECONCILED'];
const phaseLabel = (p: RouterPhase) => p.toLowerCase().replaceAll('_', ' ');
const short = (account: string) => `${account.slice(0, 6)}…${account.slice(-4)}`;

/**
 * BUILD-JOURNEY-001: the wallet session block — connect, sign in (one message, no transaction), the signed-in account and its runs.
 * Used by the Simulate/Execute bridge panel for the owner session and durable runs.
 */
function WalletSessionBlock({ showRuns }: { showRuns: boolean }) {
  const { t: tr } = useLocale();
  const wallet = useBuild009Wallet(), router = useRouter(), l = LABELS[router.network], source = ROUTER_NETWORK_OPTIONS[router.network].profile.source.chainHex;
  const signedIn = Boolean(router.session && wallet.account === router.session.account);
  return <div aria-label={tr("Wallet session")}>
    {!wallet.account ? <button type="button" disabled={wallet.busy} onClick={() => void wallet.connect()}>{tr("Connect wallet")}</button>
      : <p>{tr("Wallet connected: ")}<span>{wallet.account}</span>{wallet.chainId !== source && <> · <button type="button" disabled={router.busy} onClick={() => void router.switchNetwork()}>{tr("Switch to ")}{tr(l.src)}</button></>}</p>}
    {wallet.account && (signedIn ? <p role="status" aria-label={tr("Signed-in wallet")}>{tr("Signed in as ")}{short(router.session!.account)}{tr(" until ")}{tr(router.session!.expiresAt)}.{tr(' ')}
      <button type="button" className="quiet" disabled={router.busy} onClick={() => void router.signOut()}>{tr("Sign out")}</button></p>
      : <p><button type="button" disabled={router.busy || !router.sessionReady} onClick={() => void router.signIn()}>{tr("Sign in with wallet")}</button>{tr(' ')}
        <small>{tr("One signature proves this wallet is yours. It moves no funds and authorizes no transaction.")}</small></p>)}
    {showRuns && signedIn && <section aria-label={tr("Your runs")}><h3>{tr("Your runs · ")}{tr(l.src)} → {tr(l.dst)}</h3>
      {router.runs.length === 0 ? <p>{tr("No runs yet for this wallet.")}</p> : <ul>{router.runs.map(run => <li key={run.runId}>
        <button type="button" className="quiet" disabled={router.busy} onClick={() => void router.open(run.runId)}>{tr("Open ")}{run.runId}</button> · {tr(run.status.toLowerCase().replaceAll('_', ' '))}
        {tr(run.hasEvidence ? ' · evidence available' : '')}{tr(" · updated ")}{tr(run.updatedAt)}</li>)}</ul>}
      <button type="button" className="quiet" disabled={router.busy} onClick={() => void router.loadRuns()}>{tr("Refresh runs")}</button></section>}
  </div>;
}

export function RouterPanel({ view }: { view: 'simulate' | 'execute' }) {
  const { t: tr, language } = useLocale();
  const { state } = useWorkflow(), router = useRouter();
  const node = state.workflow.nodes.find(n => routerDetails(n)), fields = node ? routerDetails(node) : null;
  const lang: DisplayLanguage = language === 'PT' ? 'PT' : 'EN';
  const network = router.network, l = LABELS[network], messages = messagesFor(l), message = (code: string | null | undefined) => !code ? null : walletNonceMessage(code) ?? messages[code] ?? floFiWalletMessage(code);
  // Source-side amounts (input, fees, approvals, balance, refund) and destination-side amounts (outputs, fill) in their own tokens.
  const { pair } = ROUTER_NETWORK_OPTIONS[network], usdc = tokenAmount(pair.source, lang), out = tokenAmount(pair.destination, lang);
  const record = router.record, r = record?.review, route = r?.route, last = record?.attempts.at(-1);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const fresh = r ? Math.max(0, Math.round((Date.parse(r.expiresAt) - clock) / 1000)) : 0;
  const pending = Boolean(last && record?.verdict === 'PENDING' && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(last.state));
  const settling = Boolean(record && ['SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED', 'RECOVERY_REQUIRED'].includes(record.phase) && record.verdict === 'PENDING');
  const confirmed = new Set(record?.attempts.filter(a => a.state === 'CONFIRMED').map(a => a.step));
  const nextStep = r?.calls.find(c => !confirmed.has(c.purpose === 'APPROVAL' ? 'APPROVAL' : 'DEPOSIT'))?.purpose ?? null;
  const authorized = record?.phase === 'AUTHORIZED' && record.authorization === r?.commitment;
  const canExecute = Boolean(authorized && !router.retired && !pending && fresh > 0 && router.executionEnabled && nextStep);
  const canRefresh = Boolean(record && record.verdict === 'PENDING' && !pending && ['PREPARED', 'AUTHORIZED'].includes(record.phase) &&
    !record.attempts.some(a => a.step === 'DEPOSIT' && a.state !== 'CANCELLED') && (record.requote || fresh === 0 || record.phase === 'PREPARED' && record.attempts.length > 0));
  const info = router.error ?? record?.error ?? router.notice;
  const evidenceName = network === 'testnet' ? 'flofi-crosschain-router-testnet' : network === 'mainnet' ? 'flofi-crosschain-router' : `flofi-crosschain-router-${network}`;
  const stepLabel = (purpose: 'APPROVAL' | 'BRIDGE_DEPOSIT') => purpose === 'APPROVAL' ? `Approve exactly ${usdc(route?.approval.amount, 'exact')} to ${route?.routingProvider === 'lifi' ? 'the LI.FI Diamond' : 'the Across SpokePool'}`
    : `Deposit into the bridge (${providerLabel(route?.routingProvider ?? '')} → Across)`;
  return <section className="panel" aria-label={tr("Cross-chain bridge")}><h2>{tr(view === 'simulate' ? 'Simulate cross-chain bridge' : 'Review cross-chain bridge')}</h2>
    {fields && <p>{tr("Bridge ")}{tr(fields.amount)}{tr(fields.token === 'USDG' ? ' USDG from ' : ' USDC from ')}{tr(l.src)}{tr(" to ")}{tr(l.dst)}{tr(" for ")}{tr(fields.recipientLabel)}{tr(", routing: ")}{tr(ROUTER_ROUTING_LABEL[fields.routing])}.</p>}
    <p role="note">{network === 'testnet' ? tr('Test USDC on public testnets: Base Sepolia and Arbitrum Sepolia. No real funds.') : network === 'mainnet' ? tr('Real funds: Base mainnet and Arbitrum One.') : copilotCopy(lang).routeFundsNote(ROUTER_NETWORK_OPTIONS[network])}{tr(" Flofi never signs or sends; every transaction is your wallet's, after your Review.")}</p>
    {!router.available && <p role="status">{tr(message(routerDisabledCode(network)))}</p>}
    {router.retired && <p role="alert">{tr("The workflow changed. Prior authorization is invalid. Simulate the current bridge again.")}</p>}
    {router.recovered && record && <p role="status">{tr("Recovered run ")}{record.id}{tr(". Its state comes from the server; nothing is resent automatically.")}</p>}
    <WalletSessionBlock showRuns={true}/>
    {view === 'simulate' && <button type="button" disabled={router.busy || !router.available || !fields} onClick={() => void router.simulate()}>{tr("Get route and simulate")}</button>}
    {view === 'simulate' && <PendingExecutionNote pending={pending || settling}/>}
    {record?.error === 'ROUTE_CHANGED' && record.routeChanges.length > 0 && <p role="alert">{tr("Route changed: ")}{tr(record.routeChanges.map(c => changeLabel[c]).join(', '))}.</p>}
    {router.requoted && <p className="bridge-requote-reason" role="status">{tr(requotedMessage(router.requoted.code))}</p>}
    {router.requoted && <BridgeRequoteChanges changes={router.requoted.changes}/>}
    {r && route && !router.retired && <>
      <dl className="swap-summary" aria-label={tr("Route review")}>
        <dt>{tr("Routing provider")}</dt><dd>{tr(providerLabel(route.routingProvider))}{tr(" · underlying protocol ")}{tr(route.underlyingProtocol)}</dd>
        <dt>{tr("Route")}</dt><dd><ol aria-label={tr("Route steps")}>{route.steps.map((s, i) => <li key={i}>{tr(s.kind === 'FEE_COLLECTION' ? `LI.FI fee collection on ${l.src}: ${usdc(s.amountIn)} → ${usdc(s.amountOut)}`
          : `Across bridge ${l.src} → ${l.dst}: ${usdc(s.amountIn)} → ${out(s.amountOut)}`)}</li>)}</ol></dd>
        <dt>{tr("Amount in")}</dt><dd>{tr(usdc(route.inputAmount))}{tr(" on ")}{tr(l.src)}</dd>
        <dt>{tr("Expected out")}</dt><dd>{tr(out(route.expectedOutput))}{tr(" on ")}{tr(l.dst)}</dd>
        <dt>{tr("Minimum received")}</dt><dd>{tr(out(route.minimumOutput, 'down'))}{tr(" — fixed in the reviewed deposit; a smaller fill is a mismatch")}</dd>
        <dt>{tr("Fees")}</dt><dd>{route.fees.map((f, i) => <span key={i}>{tr(f.label)}: {tr(usdc(f.amount, 'up'))}{tr(f.recipient ? ` (to ${f.recipient})` : '')}. </span>)}{tr("Total ")}{tr(usdc(route.feeTotal, 'up'))}</dd>
        <dt>{tr("Network fees (")}{tr(l.src)})</dt><dd>{tr("at most ")}{tr(eth(r.fees.totalUpperBoundWei ?? r.fees.executionFeeUpperBoundWei, lang))}{tr(" for ")}{tr(r.calls.length)}{tr(" transaction")}{tr(r.calls.length > 1 ? 's' : '')}{tr(r.fees.l1FeeUpperBoundWei === null ? ' (L1 data fee not estimated)' : '')}</dd>
        <dt>{tr("Estimated duration")}</dt><dd>{tr("about ")}{tr(route.quote.estimatedDurationSeconds)}{tr(" s after the deposit confirms (provider estimate)")}</dd>
        <dt>{tr("Approvals")}</dt><dd>{r.approvals.map((a, i) => <span key={i}>{tr(a.required ? `Exactly ${usdc(a.amount, 'exact')} to ${a.spender} (never unlimited)` : `Existing allowance ${usdc(a.currentAllowance, 'up')} is sufficient`)}. </span>)}</dd>
        <dt>{tr("Recipient")}</dt><dd>{tr(r.recipient)}{tr(" on ")}{tr(l.dst)}{tr(r.recipientKind === 'CONNECTED_OWNER' ? ' (your wallet)' : '')}{tr(r.observation.destination.recipientHasCode ? ' · this address is a contract' : '')}</dd>
        <dt>{tr("Refund")}</dt><dd>{tr("If no relayer fills by ")}{tr(new Date(r.deadlines.fillDeadline * 1000).toISOString())}{tr(", Across refunds to ")}{tr(route.refundAddress)}{tr(" on ")}{tr(l.src)}</dd>
        <dt>{tr("Quote expiry")}</dt><dd>{tr(route.quote.expiresAt)}{tr(" · Review valid ")}{tr(fresh > 0 ? `for ${fresh}s` : 'no longer — get a fresh route')}</dd>
        <dt>{tr("Wallet requests")}</dt><dd>{tr(r.calls.map(c => stepLabel(c.purpose)).join(' → '))}{tr(" — each needs its own Execute click and wallet signature")}</dd>
        <dt>{tr("Strategy Manifest")}</dt><dd>{tr("Owner ")}{tr(r.owner)}{tr(" · spends at most ")}{tr(usdc(route.inputAmount, 'up'))}{tr(" · fixed provider ")}{tr(r.artifacts.manifest.providers.kind === 'FIXED' ? r.artifacts.manifest.providers.providerId : 'none')}{tr(" · hash ")}<code>{tr(r.artifacts.hashes.manifest)}</code></dd>
      </dl>
      <details><summary>{tr("Sources: provider quote, transaction simulation, chain observation")}</summary>
        <dl aria-label={tr("Evidence sources")}>
          <dt>{tr("Provider quote (not a simulation)")}</dt><dd>{tr(providerLabel(r.quote.provider))}{tr(" quote ")}{tr(r.quote.quoteId)}{tr(" · raw response ")}{tr(r.quote.rawHash)}</dd>
          <dt>{tr("Alternatives considered")}</dt><dd>{tr(r.selection.considered.map(c => `${providerLabel(c.provider)}: ${c.outcome.toLowerCase()}${c.code ? ` (${c.code})` : ''}${c.minimumOutput ? `, minimum ${out(c.minimumOutput, 'down')}` : ''}`).join('; '))}</dd>
          <dt>{tr("Transaction simulation")}</dt><dd>{tr(r.simulation.method)}{tr(" of the exact ")}{tr(l.src)}{tr(" transactions at block ")}{tr(r.simulation.block)}{tr(": deposit to ")}{tr(r.simulation.deposit.recipient)}{tr(", output ")}{tr(out(r.simulation.deposit.outputAmount))}{tr(". Not simulated: the destination fill, relayer behaviour and refunds.")}</dd>
          <dt>{tr("Chain observation")}</dt><dd>{tr(l.src)}{tr(" block ")}{tr(r.observation.source.block.number)}, {tr(l.dstShort)}{tr(" block ")}{tr(r.observation.destination.block.number)}{tr("; balance ")}{tr(usdc(r.observation.source.usdcBalance))}{tr("; contracts match their pinned code.")}</dd>
          <dt>{tr("Route commitment")}</dt><dd><code>{tr(r.routeCommitment)}</code></dd>
          <dt>{tr("Manifest")}</dt><dd><code>{tr(r.artifacts.hashes.manifest)}</code>{tr(" (binds the route commitment and the fixed provider ")}{tr(r.artifacts.manifest.providers.kind === 'FIXED' ? r.artifacts.manifest.providers.providerId : '')})</dd>
        </dl></details>
    </>}
    {view === 'execute' && record && <>
      <ol className="lifecycle" aria-label={tr("Bridge lifecycle")}>{(ROUTER_PHASES.includes(record.phase) && !LIFECYCLE.includes(record.phase) ? [...LIFECYCLE.slice(0, LIFECYCLE.indexOf('SOURCE_CONFIRMED')), record.phase] : LIFECYCLE)
        .map(p => <li key={p} aria-current={record.phase === p ? 'step' : undefined}>{tr(phaseLabel(p))}</li>)}</ol>
      {record.phase === 'PREPARED' && !record.requote && record.verdict === 'PENDING' && !router.retired && fresh > 0 && !pending && <>
        <p>{tr("Accepting authorizes only the wallet requests listed in this Review and binds the Strategy Manifest ")}<code>{tr(r?.artifacts.hashes.manifest)}</code>{tr(". Each request still needs your signature.")}</p>
        <button type="button" disabled={router.busy} onClick={() => void router.review()}>{tr("Accept route review")}</button></>}
      {authorized && !router.executionEnabled && <p role="status">{tr(message('ROUTER_EXECUTION_NOT_ENABLED'))}</p>}
      {canExecute && nextStep && <button type="button" className="primary" disabled={router.busy} onClick={() => void router.execute()}>{tr("Execute: ")}{tr(stepLabel(nextStep))}</button>}
      {canRefresh && <button type="button" disabled={router.busy} onClick={() => void router.refresh()}>{tr("Get a fresh route and review")}</button>}
      {(pending || settling) && <button type="button" disabled={router.busy} onClick={() => void router.observe()}>{tr("Observe bridge")}</button>}
      {record.attempts.length > 0 && <ol aria-label={tr(`${l.src} transactions`)}>{record.attempts.map(a => <li key={a.attemptId}>{tr(a.step === 'APPROVAL' ? 'Approval' : 'Bridge deposit')}: {tr(a.state.toLowerCase().replaceAll('_', ' '))}
        {a.transactionHash && <> · <a href={explorerTx(network, 'source', a.replacementHash ?? a.transactionHash)} target="_blank" rel="noreferrer">{tr("view on ")}{tr(l.srcScan)}</a></>}{tr(a.note ? ` · ${message(a.note) ?? a.note}` : '')}</li>)}</ol>}
      {record.source && <p>{tr("Deposit ")}{tr(record.source.depositId)}{tr(" confirmed on ")}{tr(l.src)}{tr(record.source.safe ? ' (safe head)' : '')}: {tr(usdc(record.source.inputAmount))}{tr(" in, ")}{tr(out(record.source.outputAmount))}{tr(" owed on ")}{tr(l.dstShort)}.</p>}
      {record.destination && <p>{tr("Fill observed on ")}{tr(l.dstShort)}{tr(record.destination.safe ? ' (safe head)' : '')}: {tr(out(record.destination.outputAmount))}{tr(" to ")}{tr(record.destination.recipient)} · <a
        href={explorerTx(network, 'destination', record.destination.transactionHash)} target="_blank" rel="noreferrer">{tr("view on ")}{tr(l.dstScan)}</a></p>}
      {record.evidence && <section aria-label={tr("Bridge result")} className="swap-result"><h3>{tr("Bridge reconciled")}</h3>
        <p>{tr(out(record.evidence.destination.outputAmount))}{tr(" arrived at ")}{tr(record.evidence.recipient)}{tr(" on ")}{tr(l.dst)}{tr(" (minimum ")}{tr(out(record.evidence.minimumOutput, 'down'))}{tr("). Independently reconciled on both chains.")}</p>
        <p>{tr("Evidence: ")}{tr(record.evidence.evidenceClass)}{tr(" · bundle ")}{record.evidence.bundleHash}</p>
        <ul aria-label={tr("Evidence transactions")}>{record.evidence.transactions.map(t => <li key={t.transactionHash}>{tr(t.step.toLowerCase())} · <a href={t.explorer} target="_blank" rel="noreferrer">{t.transactionHash}</a></li>)}</ul>
        <a download={`${evidenceName}-evidence.json`} href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(record.evidence, null, 2))}>{tr("Download Evidence Bundle")}</a></section>}
      {record.refund && <p role="status">{tr("Refunded ")}{tr(usdc(record.refund.amount))}{tr(" to ")}{tr(record.refund.recipient)}{tr(" on ")}{tr(l.src)}{tr(". No USDC was delivered on ")}{tr(l.dstShort)}.</p>}
      {record.attempts.length > 0 && !record.evidence && <a download={`${evidenceName}-run.json`} href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(record, null, 2))}>{tr("Download execution record")}</a>}
    </>}
    {info && <p role="status">{tr(message(info) ?? 'Execution needs attention. Inspect technical details and observe any existing transaction.')}</p>}
    {router.busy && <p role="status">{tr("Working…")}</p>}
    <details><summary>{tr("Show technical details")}</summary><pre>{JSON.stringify({ error: info, network, run: record?.id, owner: record?.owner, phase: record?.phase, commitment: r?.commitment, routeCommitment: r?.routeCommitment,
      calls: r?.calls, attempts: record?.attempts, source: record?.source, destination: record?.destination, verdict: record?.verdict }, null, 2)}</pre></details>
  </section>;
}

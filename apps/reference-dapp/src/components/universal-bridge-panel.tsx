// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { reviewedFeeRate } from '../server/universal-router/fee-obligation';
import { BridgeRequoteChanges } from './bridge-requote-changes';
import { destinationWalletMessage, requotedMessage } from '../domain/simulation-presentation';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CommitInput, CompactOptionDetail, CompactOptionList, ROUTING_NAMES } from './compact-options';
import { editorReducer } from '../domain/editor';
import type { Command } from '../domain/commands';
import { destinationsOn, checkDestinationAddress, destinationEcosystemOf, destinationLabel } from '../domain/destination-wallet';
import { localizedProvider, retryAccountWallets, useDestinationWallets } from '../state/destination-wallets';
import { loadSavedRecipients, useSavedRecipients } from '../state/saved-recipients-store';
import type { DestinationInventory } from '../domain/destination-wallet';
import { useOptionalBuild009Wallet } from '../state/build009-wallet-store';
import { isUniversalAccountSource, ROUTER_PHASES, UNIVERSAL_NETWORKS, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS, type RouteChange, type RouterPhase, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { bridgeFailureMessage } from '../domain/bridge-failure';
import { mayanAuctionLines, nativeDestinationRefund, NATIVE_DESTINATION_REFUND_NOTE, universalRefundAsset, refundObservationMessage, relayRejectionMessage, REPORTED_DELIVERY_FINALITY_LABEL, REPORTED_DELIVERY_FINALITY_MESSAGE, reportedDeliveryAwaitsFinality } from '../domain/financial-observation';
import { bridgeEstimateRequest } from '../domain/bridge-estimate';
import { universalDiscover } from '../app/universal-router-action';
import { slippageRangeMessage } from '../domain/slippage-policy';
import { useLocale } from '../i18n/locale';
import { useWorkflow } from '../state/workflow-store';
import { useUniversalRouter } from '../state/universal-router-store';
import { createUniversalBridgeFromInput, resolveUniversalAsset, universalAssetResolves, universalBridgeDetails,
  universalFeaturedAssets, universalInputOf, universalRoutingOptions, UNIVERSAL_BRIDGE_DEFAULT_SLIPPAGE, UNIVERSAL_BRIDGE_NETWORKS, UNIVERSAL_BRIDGE_ROUTING_LABEL,
  type UniversalBridgeInput, type UniversalBridgeRouting } from '../domain/universal-bridge-authoring';
import { TokenUnitsText } from './token-amount-text';
import type { DisplayRounding } from '../domain/token-amount-display';
import { TokenAmountInput } from './token-amount-input';
import { AppliedSlippageControls, appliedSlippageMessage, PriceDifferenceInput, SlippageChoices } from './price-difference-input';
import { appliedSlippageCommand, sameStepContent } from '../domain/applied-slippage';
import { AssetSearch } from './asset-search';
import { SolanaVerifiedAssetSearch } from './solana-verified-asset-search';
import { PendingExecutionNote, SolanaWalletGuardNote } from './execution-concurrency-notes';
import type { DiscoveryCandidate } from '../server/universal-router/discovery';
import { walletNonceMessage } from '../domain/wallet-nonce';
import { floFiWalletMessage } from '../wallet/flofi-signing';

/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: the universal bridge on the Canvas — any of the five mainnets to any other, any provider-supported asset on
 * either side. The form authors the canonical node; "Find routes" asks every provider and shows each answer with its status and reason; the
 * panel simulates the exact source transaction, shows the Review (route, provider order, guaranteed minimum, every fee, signatures needed),
 * and after the owner's acceptance asks the source wallet for exactly the reviewed request. FloFi never signs.
 *
 * BUILD-FLOFI-PRODUCT-UX-001: source and destination assets are independent searchable selectors over FloFi's catalogs (parity with Swap), not a
 * three-token hard-coded list. Selecting a catalog asset never invents a route — discovery still reports executable, quote-only, no liquidity, or provider failure.
 */
/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R06/R07): every amount at six significant digits, rounded by purpose (a minimum down, a fee or a
 * ceiling up, anything else to the nearest, marked "≈"), with the exact amount one tap away. Presentation only: the record keeps base units.
 */
const amountOf = (units: string | null | undefined, decimals: number, symbol: string, rounding: DisplayRounding = 'nearest'): ReactNode => units
  ? <TokenUnitsText units={units} decimals={decimals} symbol={symbol} rounding={rounding}/> : '--';
const short = (account: string) => account.length > 14 ? `${account.slice(0, 6)}…${account.slice(-4)}` : account;
const LIFECYCLE: readonly RouterPhase[] = ['PREPARED', 'AUTHORIZED', 'SOURCE_SUBMITTED', 'SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED', 'RECONCILED'];
/** A provider still pending when the discovery window closed was not compared: its availability is unknown, never "temporarily unavailable". */
const notCompared = (result: { readonly completeness?: string; readonly pendingProviders?: readonly string[] }, provider: string) =>
  result.completeness === 'PARTIAL' && (result.pendingProviders ?? []).includes(provider);
const STATUS_LABEL: Readonly<Record<DiscoveryCandidate['status'], string>> = { INTERNAL_ERROR: 'Internal quote error', EXECUTABLE: 'Builder verified · simulation and Review still required', LIVE_QUOTE: 'Live quote only', SUPPORTED_BY_PROVIDER: 'Supported, no quote',
  TEMPORARILY_UNAVAILABLE: 'Temporarily unavailable', NO_ROUTE: 'No route', BELOW_MINIMUM: 'Below provider minimum', ABOVE_MAXIMUM: 'Above provider maximum', INSUFFICIENT_LIQUIDITY: 'Insufficient liquidity' };
const PROVIDER_LABEL: Readonly<Record<string, string>> = { relay: 'Relay', lifi: 'LI.FI', mayan: 'Mayan', across: 'Across' };
/** User-facing reasons for stable codes; anything else shows the code itself. */
const REASONS: Readonly<Record<string, string>> = {
  // BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the discovery window closed before this provider answered; it was not compared.
  RELAY_DISCOVERY_WINDOW_ELAPSED: 'Did not answer within the comparison window.', LIFI_DISCOVERY_WINDOW_ELAPSED: 'Did not answer within the comparison window.',
  MAYAN_DISCOVERY_WINDOW_ELAPSED: 'Did not answer within the comparison window.', ACROSS_DISCOVERY_WINDOW_ELAPSED: 'Did not answer within the comparison window.',
  LIFI_BRIDGE_VERIFIER_NOT_IMPLEMENTED: 'FloFi cannot yet verify this bridge\'s transactions independently, so it is shown for comparison only.',
  MAYAN_MINIMUM_BELOW_SLIPPAGE: 'Mayan\'s guaranteed minimum after its fees is below your slippage bound.',
  MAYAN_ROUTE_NOT_EXECUTABLE: 'FloFi executes Mayan only for its direct USDC bridges between Solana, Base, Arbitrum One and Ethereum (not from an EVM network to Solana), so this quote is for comparison only.',
  ACROSS_EXECUTES_ON_CERTIFIED_ROUTER_PAIRS_ONLY: 'Across executes through the certified Router for its USDC/USDG pairs only.',
  ACROSS_EXECUTES_ON_CERTIFIED_ROUTER: 'Across executes through the certified Router for its USDC/USDG pairs only.',
  ACROSS_NETWORK_UNSUPPORTED: 'Across has no route for this network.', MAYAN_NETWORK_UNSUPPORTED: 'Mayan does not serve this network.',
  RELAY_NO_ROUTE: 'The provider has no route or liquidity for this pair right now.', RELAY_AMOUNT_TOO_LOW: 'The amount is below the provider minimum.',
  RELAY_AMOUNT_TOO_HIGH: 'The amount is above the provider maximum.', UNIVERSAL_PROVIDER_UNAVAILABLE: 'The provider could not be reached. Try again shortly.',
  UNIVERSAL_PROVIDER_RATE_LIMITED: 'The provider is rate limiting requests. Try again shortly.', LIFI_NO_ROUTE: 'LI.FI has no route for this pair right now.',
  MAYAN_NO_ROUTE: 'Mayan has no route for this pair right now.',
};
const MESSAGES: Readonly<Record<string, string>> = {
  UNIVERSAL_PROVIDER_PROCESSING: 'Provider processing',
  UNIVERSAL_ROUTER_NOT_ENABLED: 'The universal Cross-chain Router is not enabled on this server.', UNIVERSAL_STORAGE_NOT_CONFIGURED: 'Execution storage is not configured on this server.',
  UNIVERSAL_EXECUTION_NOT_ENABLED: 'Owner execution is not enabled on this server. Route discovery, quotes, simulation and Review remain read-only.',
  UNIVERSAL_WALLET_REQUIRED: 'Connect your wallet first.', UNIVERSAL_SOLANA_WALLET_REQUIRED: 'Connect your Solana wallet first.',
  UNIVERSAL_WRONG_CHAIN: 'Switch your wallet to the source network.',
  UNIVERSAL_WALLET_NONCE_MISMATCH: 'Your wallet would use a different transaction number. Let pending transactions confirm first. Nothing was sent.', UNIVERSAL_WRONG_OWNER: 'Select the wallet account shown in Review.',
  UNIVERSAL_REVIEW_REQUIRED: 'Accept the current Review first.', UNIVERSAL_REVIEW_EXPIRED: 'This Review expired. Get a fresh route and review again.',
  ROUTE_CHANGED: 'The provider no longer offers the reviewed route. Your authorization was cleared and nothing was sent. Get a fresh route, then review it.',
  // BUILD-FLOFI-MAINNET-EXEC-002: re-quoted in place (same run, same workflow); the fresh Review needs its own authorization.
  UNIVERSAL_REQUOTED_REVIEW_REQUIRED: 'The quote moved after your Review, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.',
  UNIVERSAL_REQUOTE_REQUIRED: 'A fresh route and Review are required before you can authorize again.',
  UNIVERSAL_STATE_CHANGED_REVIEW_REQUIRED: 'Chain state changed materially since Review. Your authorization was cleared and nothing was sent.',
  UNIVERSAL_ROUTE_REVALIDATION_UNAVAILABLE: 'The provider could not confirm the reviewed route right now. Nothing was sent; try again shortly.',
  UNIVERSAL_NO_EXECUTABLE_ROUTE: 'No provider returned a route FloFi can verify and execute for this bridge. See the routes found for the reasons.',
  UNIVERSAL_INSUFFICIENT_TOKEN: 'Your wallet needs more of the source asset for this bridge.', UNIVERSAL_INSUFFICIENT_NATIVE: 'Your wallet needs more of the source asset for this bridge.',
  UNIVERSAL_INSUFFICIENT_GAS: 'Your wallet needs more native coin on the source network for network fees.',
  // BUILD-FLOFI-MAINNET-EXEC-002 (review): after the owner's own unwrap, a route that no longer takes ETH for this input cannot be paid.
  UNIVERSAL_UNWRAP_DONE_ROUTE_CHANGED: 'Your WETH is already unwrapped to ETH in your wallet, but the provider now quotes this bridge only for WETH. Nothing else was sent; your ETH stays in your wallet. Start a new bridge from ETH, or wrap it again.',
  UNIVERSAL_UNWRAP_REVERTED: 'The unwrap of your WETH failed on chain. Nothing was bridged; your WETH stays in your wallet.',
  UNIVERSAL_SIMULATION_UNWRAP_REVERTED: 'The simulation of the WETH unwrap failed. Nothing was signed.',
  UNIVERSAL_INSUFFICIENT_SOL_FOR_FEES: 'Your Solana wallet needs more SOL for the network fee.',
  UNIVERSAL_SIMULATION_UNAVAILABLE: 'The network provider cannot simulate this transaction right now. Nothing was signed.',
  UNIVERSAL_SIMULATION_DEPOSIT_REVERTED: 'The simulation of the bridge deposit failed. Nothing was signed.',
  UNIVERSAL_UNEXPECTED_CONTRACT: 'A bridge contract does not match its verified deployment. Nothing was signed.',
  UNIVERSAL_OWNER_NONCE_IN_USE: 'An earlier request from this wallet is still open in your wallet and holds the next transaction slot. Confirm or reject it, then try again.',
  UNIVERSAL_ORDER_IN_FLIGHT_SIMULATE_AGAIN: 'This exact provider order is already handled by another FloFi run. Get a new route for a separate bridge.',
  UNIVERSAL_COLLECTED_FEES_IN_ANOTHER_RUN: 'These collected fees are already in another bridge, so nothing was signed here. Follow it in Execution history. To bridge other funds, start a new workflow.',
  UNIVERSAL_ATTEMPT_ACTIVE_OBSERVE_EXISTING: 'A transaction is still being observed. Check it before continuing.',
  UNIVERSAL_SUBMISSION_UNKNOWN_OBSERVE_EXISTING: 'The wallet result is unknown. FloFi is observing the network and will not send another request.',
  UNIVERSAL_REJECTED: 'You declined the request in your wallet. Nothing was sent.', UNIVERSAL_WALLET_REJECTED: 'You declined the request in your wallet. Nothing was sent.',
  UNIVERSAL_SUBMISSION_CHECK_UNAVAILABLE: 'FloFi could not complete its last check, so the signed transaction was not sent. Review the bridge again.',
  UNIVERSAL_TRANSACTION_CHANGED: 'Your wallet returned a different transaction than the reviewed one. It was not broadcast.',
  UNIVERSAL_TRANSACTION_PENDING: 'The transaction is pending on the source network.', UNIVERSAL_TRANSACTION_NOT_OBSERVED: 'No transaction is visible yet. Observe again; nothing will be resent.',
  UNIVERSAL_AWAITING_SOURCE_FINALITY: 'The deposit is waiting for finality on the source network.',
  UNIVERSAL_DESTINATION_PENDING: 'The deposit is confirmed. Waiting for the delivery on the destination network.',
  // BTC-NATIVE-001
  UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS: 'BTC was sent to the Bitcoin address. Waiting for Bitcoin network confirmations before completion.',
  UNIVERSAL_BITCOIN_RECIPIENT_REQUIRED: 'Enter the Bitcoin address that receives the BTC.',
  UNIVERSAL_RPC_BITCOIN_UNAVAILABLE: 'Bitcoin network data is temporarily unavailable. FloFi keeps observing; nothing is resent.',
  UNIVERSAL_RPC_BITCOIN_INVALID: 'Bitcoin network data could not be verified. FloFi keeps observing; nothing is resent.',
  UNIVERSAL_DELIVERY_DELAYED: 'The delivery is taking longer than expected. FloFi keeps observing and will verify a late delivery or a refund.',
  UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED: 'The provider reported a failure. A refund is expected; FloFi will verify it on chain.',
  UNIVERSAL_REFUND_NOT_OBSERVED: 'Waiting for the refund to be visible on chain.', UNIVERSAL_AWAITING_FINALITY: 'The delivery is observed. Waiting for finality before success.',
  UNIVERSAL_DELIVERY_BELOW_MINIMUM: 'The delivery is below the reviewed minimum. The run needs your attention.',
  UNIVERSAL_DELIVERY_RECIPIENT_MISMATCH: 'The referenced delivery did not credit the reviewed recipient. The run needs your attention.',
  UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE: 'The delivery could not be verified independently yet. FloFi keeps observing.',
  UNIVERSAL_DELIVERY_ORDER_NOT_BOUND: 'The reported transaction could not be linked to this order. FloFi keeps observing.',
  UNIVERSAL_DEPOSIT_REVERTED: 'The deposit reverted on the source network; nothing was bridged.',
  UNIVERSAL_TRANSACTION_EXPIRED_NOT_EXECUTED: 'The transaction expired without executing. Nothing was bridged. Get a fresh route to try again.',
  WALLET_SESSION_REQUIRED: 'Sign in with your wallet first. Signing in moves no funds and authorizes no transaction.',
  RUN_OWNER_MISMATCH: 'This run belongs to another wallet. Only the wallet that created it can open or continue it.',
};
const CHANGE: Readonly<Record<RouteChange, string>> = { CHAIN_CHANGED: 'chain', TOKEN_CHANGED: 'token', AMOUNT_CHANGED: 'amount', RECIPIENT_CHANGED: 'recipient',
  DEPOSITOR_CHANGED: 'depositor', REFUND_ADDRESS_CHANGED: 'refund address', PROVIDER_CHANGED: 'provider', PROTOCOL_CHANGED: 'protocol', STEPS_CHANGED: 'route steps',
  FEES_OUT_OF_BOUNDS: 'fees', FEE_RECIPIENT_CHANGED: 'fee recipient', MINIMUM_OUTPUT_DECREASED: 'lower expected delivery', SLIPPAGE_CHANGED: 'slippage',
  APPROVAL_CHANGED: 'approval', TRANSACTION_TARGET_CHANGED: 'transaction target', TRANSACTION_FUNCTION_CHANGED: 'transaction function', VALUE_CHANGED: 'value',
  BRIDGE_CONTRACT_CHANGED: 'bridge contract', BRIDGE_MESSAGE_CHANGED: 'destination message', CALLDATA_CHANGED: 'calldata', QUOTE_CHANGED: 'quote', DEADLINE_CHANGED: 'deadline' };

/** Independent source/destination asset field: catalog search on EVM, verified Solana tokens, plus free-form `address@decimals`. */
function UniversalAssetPicker({ networkKey, value, onChange, label, inputLabel }: {
  networkKey: UniversalNetworkKey; value: string; onChange(asset: string): void; label: string; inputLabel: string;
}): ReactNode {
  const { t: tr } = useLocale();
  const network = UNIVERSAL_NETWORKS[networkKey];
  // BTC-NATIVE-001: Bitcoin has one asset, native BTC (never a token standing in for it): shown, not chosen.
  if (network.ecosystem === 'BITCOIN') return <div className="universal-asset-picker"><span>{label}</span>
    <p className="universal-asset-native"><strong>{tr('Bitcoin (BTC)')}</strong> · {tr('native BTC on the Bitcoin network')}</p></div>;
  const featured = universalFeaturedAssets(networkKey);
  const selected = (() => { try { return resolveUniversalAsset(networkKey, value).symbol; } catch { return undefined; } })();
  return <div className="universal-asset-picker">
    <label>{label}<input aria-label={inputLabel} autoComplete="off" spellCheck={false} maxLength={80} value={value}
      onChange={e => onChange(e.target.value)}/></label>
    <div className="universal-asset-shortcuts" role="group" aria-label={tr('{0} shortcuts', network.name)}>
      {featured.map(symbol => <button key={symbol} type="button" className="quiet" aria-pressed={selected === symbol}
        onClick={() => onChange(symbol)}>{symbol}</button>)}
    </div>
    {network.ecosystem === 'EVM'
      ? <AssetSearch chain={network.chain} selected={selected} onSelect={onChange} copy={{
        heading: tr('Search assets'), searchLabel: tr('Search {0} tokens', network.name), placeholder: tr('Search by symbol, name or contract…'),
        loading: tr('Loading {0} tokens…', network.name), unavailable: tr('{0} tokens are unavailable right now.', network.name),
        retry: tr('Try again'), empty: tr('No token matches this search.'), results: tr('{0} token results', network.name),
        total: count => tr('{0} tokens · type to search', count) }}/>
      : <>
        <SolanaVerifiedAssetSearch selected={selected} onSelect={onChange} copy={{
          heading: tr('Search assets'), searchLabel: tr('Search Solana tokens'), placeholder: tr('Search by symbol or mint…'),
          loading: tr('Loading Solana tokens…'), unavailable: tr('Solana tokens are unavailable right now.'),
          retry: tr('Try again'), empty: tr('No verified Solana token matches this search.'), results: tr('Solana token results'),
          excluded: count => tr('{0} entries excluded because display metadata is incomplete.', count), total: count => tr('{0} verified Solana tokens · type to search', count) }}/>
        <small>{tr('Jupiter verified tokens. Mint identity and decimals are checked on chain at Simulate. A match does not guarantee a route.')}</small>
      </>}
  </div>;
}

/**
 * Canvas form for the universal bridge node (create, or edit an existing one). BUILD-FLOFI-UX-FIX-003: `options` is the card's compact settings for
 * an existing bridge — only what the card does not edit itself (recipient, routing, slippage), with no protocol text. Every other parameter (networks,
 * assets, amount) is carried unchanged into the same validated SET_UNIVERSAL_BRIDGE command; the card and the chat edit those.
 */
export function UniversalBridgeForm({ nodeId, onDone, options = false, direct = false }: { nodeId?: string; onDone?: () => void; options?: boolean;
  /** APPV2: an existing bridge's settings apply as they change (`applySetting`), with no "Review bridge change". Absent, exactly as before. */
  direct?: boolean }) {
  const { t: tr } = useLocale();
  const { state, propose, dispatch, dismissProposal, context, executedNodeIds = [], amountInputs = {} } = useWorkflow();
  const node = state.workflow.nodes.find(n => n.nodeId === nodeId), existing = node ? universalBridgeDetails(node) : null;
  const [input, setInput] = useState<UniversalBridgeInput>(existing ? universalInputOf(existing)
    : { source: 'solana', destination: 'base', inputAsset: 'USDC', outputAsset: 'USDC', amount: '', recipient: '', slippage: UNIVERSAL_BRIDGE_DEFAULT_SLIPPAGE, routing: 'BEST' });
  const [error, setError] = useState('');
  const [auto, setAuto] = useState<{ readonly key: string; readonly pending: boolean; readonly bps: number | null; readonly expiresAt: number } | null>(null);
  const set = (patch: Partial<UniversalBridgeInput>) => setInput(value => {
    const next = { ...value, ...patch };
    // A source token change never changes the independently selected destination token.
    // Clear a token that does not exist on a new network so the owner can select one explicitly.
    // BTC-NATIVE-001: Bitcoin is a destination only; native BTC is its only asset.
    if (!isUniversalAccountSource(next.source)) next.source = UNIVERSAL_BRIDGE_NETWORKS.find(n => isUniversalAccountSource(n.key) && n.key !== next.destination)!.key;
    if (next.source === next.destination) next.destination = UNIVERSAL_BRIDGE_NETWORKS.find(n => n.key !== next.source)!.key;
    if (UNIVERSAL_NETWORKS[next.destination].ecosystem === 'BITCOIN') next.outputAsset = 'BTC';
    if (patch.source && !universalAssetResolves(next.source, next.inputAsset)) next.inputAsset = '';
    if (!universalAssetResolves(next.destination, next.outputAsset)) next.outputAsset = '';
    return next;
  });
  const cross = UNIVERSAL_NETWORKS[input.source].ecosystem !== UNIVERSAL_NETWORKS[input.destination].ecosystem;
  const destinations = destinationsOn(UNIVERSAL_NETWORKS[input.destination].chain, useDestinationWallets(useOptionalBuild009Wallet())), destinationListId = useId(), destinationInput = useRef<HTMLInputElement>(null);
  const destinationEcosystem = destinationEcosystemOf(input.destination);
  // BTC-NATIVE-001: FloFi connects no Bitcoin wallet: a Bitcoin destination is always the address the owner writes or picks (nothing resolved or
  // filled automatically). Bitcoin Address Book: the signed-in account's saved Bitcoin addresses are offered as suggestions of the field only.
  const bitcoinDestination = UNIVERSAL_NETWORKS[input.destination].ecosystem === 'BITCOIN';
  const savedRecipients = useSavedRecipients(), savedIdle = savedRecipients.status === 'IDLE';
  useEffect(() => { if (bitcoinDestination) void loadSavedRecipients({ ifStale: true }); }, [bitcoinDestination, savedIdle]);
  const savedBitcoin = bitcoinDestination ? savedRecipients.recipients.filter(recipient => recipient.ecosystem === 'BITCOIN'
    && checkDestinationAddress(input.destination, recipient.address).ok) : [];
  const destinationResolution = bitcoinDestination ? { kind: 'BITCOIN' as const } : destinationEcosystem === 'evm' ? destinations.evm : destinations.solana;
  const sessionDestination = bitcoinDestination ? null : destinations.inventory.session.find(entry => entry.ecosystem === destinationEcosystem) ?? null;
  const autoDestination = cross ? destinationResolution.kind === 'RESOLVED' ? destinationResolution.wallet : null : sessionDestination;
  // Review round 2: only addresses valid for the destination are suggested (a mislabelled saved entry never is).
  const destinationChoices = [...destinations.inventory.session, ...destinations.inventory.account, ...destinations.inventory.saved]
    .filter((entry, index, all) => !bitcoinDestination && entry.ecosystem === destinationEcosystem && checkDestinationAddress(input.destination, entry.address).ok && all.findIndex(other => other.ecosystem === entry.ecosystem &&
      (entry.ecosystem === 'evm' ? other.address.toLowerCase() === entry.address.toLowerCase() : other.address === entry.address)) === index);
  const destinationOptions = [...destinationChoices.map(choice => ({ address: choice.address, label: destinationLabel(input.destination, localizedProvider(choice, tr)) })),
    ...savedBitcoin.map(recipient => ({ address: recipient.address, label: tr('Saved recipient: {0}', recipient.label) }))];
  const destinationCheck = input.recipient.trim() ? checkDestinationAddress(input.destination, input.recipient) : null, destinationMessageId = useId();
  const destinationMessage = destinationCheck && !destinationCheck.ok ? tr(destinationCheck.code === 'DESTINATION_WRONG_ECOSYSTEM' ? 'This is not a {0} address.'
      : bitcoinDestination ? 'Enter a valid Bitcoin Mainnet address (bc1…, 1… or 3…). Testnet addresses are not accepted.' : 'Enter a valid {0} address.', UNIVERSAL_NETWORKS[input.destination].name)
    : !input.recipient && bitcoinDestination ? tr('Required: the Bitcoin address that receives the BTC (bc1…, 1… or 3…).')
    : !input.recipient && cross && destinationResolution.kind === 'CHOOSE' && !destinationResolution.unconfirmed ? tr('Choose which of your {1} wallets receives on {0}, or enter its public address.', UNIVERSAL_NETWORKS[input.destination].name, destinationEcosystem === 'solana' ? 'Solana' : 'EVM')
    : !input.recipient && cross && destinationResolution.kind === 'NONE' ? tr('Required: a wallet that can receive on {0} ({1} address). Connect one or enter its public address.', UNIVERSAL_NETWORKS[input.destination].name, destinationEcosystem === 'solana' ? 'Solana' : 'EVM')
    : !input.recipient && cross && (destinationResolution.kind === 'UNAVAILABLE' || destinationResolution.kind === 'CHOOSE' && destinationResolution.unconfirmed)
      ? tr('FloFi could not read which {1} wallets your account has for {0}. Try again, or enter its public address.', UNIVERSAL_NETWORKS[input.destination].name, destinationEcosystem === 'solana' ? 'Solana' : 'EVM')
    : !input.recipient && cross && destinationResolution.kind === 'LOADING' ? tr('Checking your wallets for {0}…', UNIVERSAL_NETWORKS[input.destination].name) : null;
  // BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: after FloFi's own retry failed, the owner may read the account's wallets again (or type the address).
  const destinationRetry = !bitcoinDestination && !input.recipient && cross && destinations.inventory.accountUnavailable && destinationResolution.kind !== 'RESOLVED';
  // BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: the same field states as the Canvas card (amber: missing or a choice; red: invalid; loading).
  const destinationState = destinationCheck && !destinationCheck.ok ? 'error' : !input.recipient && cross && (destinationResolution.kind === 'CHOOSE' || destinationResolution.kind === 'NONE'
    || destinationResolution.kind === 'UNAVAILABLE' || destinationResolution.kind === 'BITCOIN') ? 'attention'
    : !input.recipient && cross && destinationResolution.kind === 'LOADING' ? 'loading' : 'normal';
  const amount = options && nodeId ? amountInputs[nodeId] ?? input.amount : input.amount;
  // PR #254 follow-up (wallet-execution review): an existing bridge's Auto recommendation is for the APPLIED bridge it is applied to, never for
  // an amount, recipient or routing drafted on the card but not applied yet.
  const autoInput: UniversalBridgeInput = options && nodeId && existing ? universalInputOf(existing) : { ...input, amount };
  const autoSupported = autoInput.routing === 'BEST' || autoInput.routing === 'RELAY';
  const autoKey = JSON.stringify([autoInput.source, autoInput.destination, autoInput.inputAsset, autoInput.outputAsset, autoInput.amount, autoInput.recipient, autoInput.routing]);
  const currentAuto = autoSupported && auto?.key === autoKey ? auto : null;
  const autoBps = currentAuto && currentAuto.expiresAt > Date.now() ? currentAuto.bps : null;
  async function requestAuto() {
    const pending = { key: autoKey, pending: true, bps: null, expiresAt: 0 };
    setAuto(pending);
    let bps: number | null = null, expiresAt = 0;
    try {
      const node = createUniversalBridgeFromInput('node-preview', { ...autoInput, slippage: UNIVERSAL_BRIDGE_DEFAULT_SLIPPAGE });
      const request = bridgeEstimateRequest(node);
      if (request) {
        const result = await universalDiscover({ ...request, providers: ['relay'], recommendSlippage: true });
        const candidate = result.ok && result.value.candidates.find(row => row.provider === 'relay' && row.executableBy === 'UNIVERSAL_ROUTER' && row.status === 'EXECUTABLE');
        if (candidate && candidate.recommendedSlippageBps !== undefined && candidate.expiresAt && Date.parse(candidate.expiresAt) > Date.now()) {
          bps = candidate.recommendedSlippageBps; expiresAt = Date.parse(candidate.expiresAt);
        }
      }
    } catch { /* The quote cannot recommend an exact value for this draft. */ }
    setAuto(current => current === pending ? { key: autoKey, pending: false, bps, expiresAt } : current);
  }
  function changeSlippage(slippage: string) {
    set({ slippage }); setAuto(null);
  }
  function applyAutoSlippage(slippage: string) {
    // A delayed click on a quote that expired since the previous render has to fetch a new recommendation.
    if (!currentAuto || currentAuto.expiresAt <= Date.now()) {
      void requestAuto(); return;
    }
    changeSlippage(slippage);
  }
  /**
   * PR #254 follow-up: an existing bridge's max price difference applies at once (a preset or Auto click, or a typed value on Enter or focus
   * leaving it): one ordinary edit of the APPLIED bridge with only its slippage changed (`appliedSlippageCommand`; a draft amount, recipient or
   * routing is never applied with it). Nothing is simulated, authorized or signed. Returns why a value cannot be applied.
   */
  function commitSlippage(slippage: string): string | null {
    if (!nodeId) return null;
    const result = appliedSlippageCommand(state, nodeId, slippage, context, { executed: executedNodeIds.includes(nodeId) });
    if ('code' in result) return appliedSlippageMessage(result.code, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS);
    // Only the slippage changes: applied at once. Otherwise (the bridge cannot be rebuilt exactly) the same edit is a proposal the owner reviews.
    if (!result.exact) { propose(result.command); return null; }
    dismissProposal(); dispatch(result.command); setAuto(null); setError('');
    return null;
  }
  /** A delayed Auto click on a quote that expired since the previous render fetches a new recommendation instead of applying the old one. */
  const autoStillValid = () => {
    if (!currentAuto || currentAuto.expiresAt <= Date.now()) { void requestAuto(); return false; }
    return true;
  };
  /**
   * APPV2 (owner request of 2026-12-06): in V2's settings an existing bridge's routing applies when it is chosen and its destination wallet when it
   * is committed (Enter, or focus leaving it), with no separate "Review bridge change": one ordinary edit of the APPLIED bridge with only that
   * setting changed (a draft amount, network or asset on the card is never applied with it; the card applies those), validated as the proposal
   * was. A step already executed in this run stays a proposal the owner reviews, as its max price difference does. The new revision retires
   * every quote, simulation and Review: Simulate, Review and the wallet signature are still required.
   */
  const applies = Boolean(direct && options && nodeId && existing);
  function applySetting(patch: Partial<Pick<UniversalBridgeInput, 'routing' | 'recipient'>>) {
    if (!nodeId || !existing || !node) return;
    const applied = universalInputOf(existing), next = { ...applied, ...patch };
    if (next.routing === applied.routing && next.recipient === applied.recipient) { setError(''); return; }
    const command: Command = { type: 'SET_UNIVERSAL_BRIDGE', nodeId, input: next, source: 'CANVAS', baseRevision: state.workflow.revision };
    let unchanged: boolean;
    try {
      const rebuilt = createUniversalBridgeFromInput(nodeId, next);
      const preview = editorReducer(state, command, context);
      if (preview.error) throw new Error(preview.error);
      unchanged = preview.workflow === state.workflow || sameStepContent(rebuilt as unknown as NonNullable<typeof node>, node);
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : 'UNIVERSAL_BRIDGE_INPUT_INVALID';
      setError(slippageRangeMessage(code, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS) ?? code);
      return;
    }
    setError(''); setAuto(null);
    // Review BRIDGE-3: the same step written another way (an address in another letter case) is no edit: nothing is applied, a pending
    // proposal stays, and a step that follows an earlier one is not counted as set again.
    if (unchanged) return;
    // Review BRIDGE-1 (reported to the owner, not changed: a fallback to the proposal would change the approved interaction): rebuilding a step
    // its settings cannot express (a provider list that is not a routing preset) also changes that.
    if (executedNodeIds.includes(nodeId)) { propose(command); return; }
    dismissProposal(); dispatch(command);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (applies) return;
    try {
      // BUILD-FLOFI-UX-FIX-003: the compact options propose the amount the card shows (its draft, as the Router form does), never a hidden older one.
      const proposed = { ...input, amount, ...options && existing ? { slippage: existing.slippage } : {} };
      createUniversalBridgeFromInput(nodeId ?? 'node-preview', proposed); setError('');
      propose(nodeId ? { type: 'SET_UNIVERSAL_BRIDGE', nodeId, input: proposed, source: 'CANVAS', baseRevision: state.workflow.revision }
        : { type: 'ADD_UNIVERSAL_BRIDGE', input: proposed, source: 'CANVAS', baseRevision: state.workflow.revision });
      onDone?.();
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : 'UNIVERSAL_BRIDGE_INPUT_INVALID';
      setError(slippageRangeMessage(code, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS) ?? code);
    }
  }
  const compact = options && Boolean(nodeId);
  return <form className={`inspector-fields universal-bridge-form${compact ? ' bridge-options-form' : ''}`} aria-label={tr(nodeId ? 'Edit universal bridge' : 'Create universal bridge')} onSubmit={submit}>
    {!compact && <>
    <p className="muted">{tr('Universal Cross-chain Router · any FloFi mainnet to any other · real funds. Routes are discovered live; the one you authorize is shown at Review.')}</p>
    {bitcoinDestination && <p className="muted">{tr('Buy Bitcoin · native BTC on the Bitcoin network, delivered to the Bitcoin address you give. The estimated BTC, the minimum received, fees and the quote expiry come from a live quote at Review.')}</p>}
    <label>{tr('Source network')}<select aria-label={tr('Universal bridge source network')} value={input.source} onChange={e => set({ source: e.target.value as UniversalNetworkKey })}>
      {UNIVERSAL_BRIDGE_NETWORKS.filter(n => isUniversalAccountSource(n.key)).map(n => <option key={n.key} value={n.key}>{n.label}</option>)}</select></label>
    <UniversalAssetPicker networkKey={input.source} value={input.inputAsset} onChange={inputAsset => set({ inputAsset })}
      label={tr('Source asset')} inputLabel={tr('Universal bridge source asset')}/>
    <label>{tr('Destination network')}<select aria-label={tr('Universal bridge destination network')} value={input.destination}
      onChange={e => set({ destination: e.target.value as UniversalNetworkKey })}>
      {UNIVERSAL_BRIDGE_NETWORKS.filter(n => n.key !== input.source).map(n => <option key={n.key} value={n.key}>{n.label}</option>)}</select></label>
    <UniversalAssetPicker networkKey={input.destination} value={input.outputAsset} onChange={outputAsset => set({ outputAsset })}
      label={tr('Destination asset')} inputLabel={tr('Universal bridge destination asset')}/>
    <small>{tr('Any catalog asset by symbol or name, or a contract / mint written as address@decimals (identity verified on chain at Simulate). A valid asset does not guarantee a route.')}</small>
    <label>{tr('Amount')}<TokenAmountInput aria-label={tr('Universal bridge amount')} maxLength={40} value={input.amount} onValueChange={amount => set({ amount })}/></label>
    </>}
    {/* BUILD-FLOFI-MAINNET-EXEC-002: the destination wallet, filled with the owner's own wallet of the destination ecosystem (session → account →
        Credentials; several: a choice), editable to any public address of the destination network, checked as the server checks it. */}
    {/* Review round 2: the field's accessible name is its visible label; the message under it is its description; with no automatic wallet
        (several to choose from, or none) the placeholder names the kind of address, never "your connected wallet". */}
    {(() => {
      const field = { autoComplete: 'off', spellCheck: false, maxLength: 80, value: input.recipient,
        list: destinationOptions.length ? destinationListId : undefined, title: input.recipient || autoDestination?.address || undefined,
        'aria-invalid': destinationCheck && !destinationCheck.ok || undefined, 'aria-describedby': destinationMessage ? destinationMessageId : undefined,
        placeholder: autoDestination ? destinationLabel(input.destination, localizedProvider(autoDestination, tr))
          : bitcoinDestination ? tr('Bitcoin address (bc1…, 1… or 3…)') : cross ? tr(destinationEcosystem === 'solana' ? 'Solana address' : 'Address (0x…)') : tr('Your connected wallet') };
      return <label className="universal-destination" data-destination-state={destinationState}>{tr(bitcoinDestination ? 'Bitcoin address' : 'Destination wallet')}
        {applies ? <CommitInput {...field} inputRef={destinationInput} applied={existing!.recipient} onDraft={recipient => set({ recipient })} onCommit={recipient => applySetting({ recipient })}/>
          : <input ref={destinationInput} {...field} onChange={e => set({ recipient: e.target.value })}/>}</label>;
    })()}
    {destinationOptions.length > 0 && <datalist id={destinationListId}>{destinationOptions.map(option => <option key={option.address} value={option.address} label={option.label}/>)}</datalist>}
    {bitcoinDestination && !input.recipient && savedBitcoin.length > 0 && <div className="composer-destination-choices" role="group" aria-label={tr('Saved Bitcoin addresses')}>
      {savedBitcoin.map(recipient => <button key={recipient.address} type="button" className="composer-destination-choice" title={recipient.address}
        onClick={() => { set({ recipient: recipient.address }); destinationInput.current?.focus(); }}>{tr('Saved recipient: {0}', recipient.label)}</button>)}</div>}
    {destinationMessage && <small id={destinationMessageId} role="status" className={destinationState === 'error' ? 'composer-recipient-error' : destinationState === 'attention' ? 'composer-destination-warning' : undefined}>{destinationMessage}</small>}
    {destinationRetry && <button type="button" className="composer-destination-choice composer-destination-connect" onClick={() => { retryAccountWallets(); destinationInput.current?.focus(); }}>{tr('Try again')}</button>}
    <label>{tr('Routing')}<select aria-label={tr('Universal bridge routing')} value={input.routing} onChange={e => {
      const routing = e.target.value as UniversalBridgeRouting;
      set({ routing }); if (applies) applySetting({ routing });
    }}>
      {/* APPV2: brief routing names, the selected one explained under the field (`compact-options.tsx`); without V2, exactly as before. */}
      <CompactOptionList names={ROUTING_NAMES} options={universalRoutingOptions(input).map(k => ({ value: k, text: tr(UNIVERSAL_BRIDGE_ROUTING_LABEL[k]) }))}/></select></label>
    <CompactOptionDetail text={tr(UNIVERSAL_BRIDGE_ROUTING_LABEL[input.routing])}/>
    {compact && existing ? <AppliedSlippageControls label={tr('Max price difference (%)')} inputLabel={tr('Universal bridge max price difference (%)')} maxLength={5}
      bps={existing.slippage} maximumBps={UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS} onCommit={commitSlippage}
      autoBps={autoBps} {...autoSupported ? { onRequestAuto: requestAuto } : {}} canApplyAuto={autoStillValid} autoPending={currentAuto?.pending ?? false}/> : <>
      <label>{tr('Max price difference (%)')}<PriceDifferenceInput aria-label={tr('Universal bridge max price difference (%)')} maxLength={5} bps={input.slippage}
        onBpsChange={changeSlippage}/></label>
      <SlippageChoices bps={input.slippage} maximumBps={UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS} onBpsChange={changeSlippage}
        autoBps={autoBps} {...autoSupported ? { onRequestAuto: requestAuto } : {}} onApplyAuto={applyAutoSlippage} autoPending={currentAuto?.pending ?? false}/></>}
    {currentAuto && !currentAuto.pending && autoBps === null && <small role="status">{tr('Relay could not recommend a price difference for this bridge. Check the networks, assets and amount, or enter a value.')}</small>}
    {!compact && <small>{tr('The guaranteed minimum you receive is fixed in the reviewed provider order. Provider fees are listed at Review. FloFi records a 0.80% fee obligation on each completed workflow; it is not charged at this time.')}</small>}
    {error && <p role="alert">{tr(MESSAGES[error] ?? error)}</p>}
    {!applies && <button type="submit">{tr(nodeId ? 'Review bridge change' : 'Review bridge proposal')}</button>}
    {onDone && <button type="button" className="quiet" onClick={onDone}>{tr('Cancel')}</button>}
  </form>;
}

/** Every provider's answer for the authored pair, with status and reason; executable routes can be chosen as the bridge's provider. */
function RouteDiscovery() {
  const { t: tr } = useLocale();
  const router = useUniversalRouter(), { state, propose } = useWorkflow(), d = router.details;
  if (!d) return null;
  const node = state.workflow.nodes.find(n => universalBridgeDetails(n));
  const choose = (routing: UniversalBridgeRouting) => node && propose({ type: 'SET_UNIVERSAL_BRIDGE', nodeId: node.nodeId, input: { ...universalInputOf(d), routing }, source: 'CANVAS',
    baseRevision: state.workflow.revision });
  const result = router.discovery;
  return <section aria-label={tr('Routes found')}>
    <button type="button" disabled={router.busy || !router.available} onClick={() => void router.discover()}>{tr('Find routes')}</button>
    {result && <>
      {/* BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the provisional note is announced with the result it qualifies (one live region). */}
      <div role="status">
        <p>{tr('Every provider was asked about this pair. Executable routes are verified by FloFi; others are shown with the reason they cannot be executed.')}</p>
        {result.completeness === 'PARTIAL' && <p className="muted" data-discovery="provisional">{tr('Provisional comparison: {0} did not answer in time. Find routes again to compare them.',
          (result.pendingProviders ?? []).map(p => PROVIDER_LABEL[p] ?? p).join(', '))}</p>}
      </div>
      {result.quoteSubjects === 'PUBLIC_QUOTE_SUBJECT' && <p className="muted">{tr('Indicative quotes for a public address. Simulate quotes again for your own wallet.')}</p>}
      <table aria-label={tr('Route options')}><thead><tr><th>{tr('Provider')}</th><th>{tr('Bridge')}</th><th>{tr('Status')}</th><th>{tr('Expected')}</th><th>{tr('Minimum')}</th>
        <th>{tr('Time')}</th><th>{tr('Fees')}</th><th>{tr('Note')}</th><th/></tr></thead>
        <tbody>{result.candidates.map((c, i) => <tr key={`${c.provider}-${c.bridge}-${i}`} aria-current={i === result.recommended ? 'true' : undefined}>
          <td>{PROVIDER_LABEL[c.provider] ?? c.provider}</td><td>{c.bridge}</td><td>{tr(notCompared(result, c.provider) ? 'Not compared in time' : STATUS_LABEL[c.status])}{i === result.recommended ? tr(' · recommended') : ''}</td>
          <td>{amountOf(c.expectedOutput, d.outputDecimals, d.outputSymbol)}</td><td>{amountOf(c.minimumOutput, d.outputDecimals, d.outputSymbol, 'down')}</td>
          <td>{c.estimatedDurationSeconds === null ? '--' : `${c.estimatedDurationSeconds}s`}</td>
          <td>{c.fees.length ? c.fees.map((f, i) => <span key={i}>{i > 0 ? '; ' : ''}{f.label}: {amountOf(f.amount, f.decimals, f.symbol, 'up')}{f.included ? '' : ' (separate)'}</span>) : '--'}</td>
          <td>{c.reason ? tr(REASONS[c.reason] ?? bridgeFailureMessage(c.reason) ?? c.reason) : c.executableBy === 'CERTIFIED_ROUTER' ? tr('Executes on the certified Router bridge for this pair.') : ''}</td>
          <td>{c.executableBy === 'UNIVERSAL_ROUTER' && (c.provider === 'relay' || c.provider === 'mayan') && d.routing !== (c.provider === 'relay' ? 'RELAY' : 'MAYAN') &&
            <button type="button" className="quiet" disabled={router.busy} onClick={() => choose(c.provider === 'relay' ? 'RELAY' : 'MAYAN')}>{tr('Use this route')}</button>}</td></tr>)}</tbody></table>
    </>}
  </section>;
}

/**
 * Review round 2: where the Review's recipient comes from, said plainly (a saved Credentials address is the device's, not proof of control; the
 * owner checks it here before signing). EXPLICIT: a typed address, no claim.
 */
function recipientOrigin(kind: string, address: string, inventory: DestinationInventory): string {
  if (kind === 'EXPLICIT') return '';
  if (kind === 'CONNECTED_OWNER') return ' (your connected wallet)';
  const same = (entry: { readonly address: string }) => entry.address.toLowerCase() === address.toLowerCase();
  return inventory.session.some(same) ? ' (your connected wallet)' : inventory.account.some(same) ? ' (a wallet of your FloFi account)'
    : inventory.saved.some(same) ? ' (saved in Credentials on this device: check it is yours)' : ' (your destination wallet)';
}
export function UniversalBridgePanel({ view, prepare }: { view: 'simulate' | 'execute'; prepare?: () => unknown }) {
  const { t: tr } = useLocale();
  const router = useUniversalRouter(), record = router.record, r = record?.review, route = r?.route, d = router.details;
  // BTC-NATIVE-001: a purchase of native BTC is named as such (Buy Bitcoin, Estimated BTC, Minimum received), from the workflow or the reviewed route.
  const bitcoinDestination = d ? UNIVERSAL_NETWORKS[d.destination].ecosystem === 'BITCOIN' : route?.destinationChain === UNIVERSAL_NETWORKS.bitcoin.chain;
  const recipientInventory = useDestinationWallets(useOptionalBuild009Wallet()).inventory;
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const fresh = r ? Math.max(0, Math.round((Date.parse(r.expiresAt) - clock) / 1000)) : 0;
  const last = record?.attempts.at(-1);
  const pending = Boolean(last && record?.verdict === 'PENDING' && ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING'].includes(last.state));
  const settling = Boolean(record && ['SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED', 'RECOVERY_REQUIRED'].includes(record.phase) && record.verdict === 'PENDING');
  const authorized = record?.phase === 'AUTHORIZED' && record.authorization === r?.commitment;
  const canExecute = Boolean(authorized && !router.retired && !pending && fresh > 0 && router.executionEnabled);
  const canRefresh = Boolean(record && record.verdict === 'PENDING' && !pending && ['PREPARED', 'AUTHORIZED'].includes(record.phase) &&
    !record.attempts.some(a => a.step === 'DEPOSIT' && !['CANCELLED', 'NOT_FOUND'].includes(a.state)) && (record.requote || fresh === 0));
  const message = (code: string | null | undefined) => code ? destinationWalletMessage(code) ?? walletNonceMessage(code) ?? refundObservationMessage(code) ?? MESSAGES[code] ?? floFiWalletMessage(code)
    ?? slippageRangeMessage(code, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS) ?? bridgeFailureMessage(code) : null;
  const info = router.error ?? record?.error;
  const inp = route ? (u: string | null | undefined) => amountOf(u, route.inputToken.decimals, route.inputToken.symbol) : () => '--';
  const outp = route ? (u: string | null | undefined, rounding: DisplayRounding = 'nearest') => amountOf(u, route.outputToken.decimals, route.outputToken.symbol, rounding) : () => '--';
  const net = (chain: string | undefined) => Object.values(UNIVERSAL_NETWORKS).find(n => n.chain === chain)?.name ?? chain ?? '';
  const refundAsset = record?.refund && route ? universalRefundAsset(route, record.refund) : null;
  const src = r?.source, nativeFee = r ? amountOf(r.feePolicy.networkFeeUpperBound, r.feePolicy.networkFeeDecimals, r.feePolicy.networkFeeSymbol, 'up') : '--';
  const bitcoinRoute = route?.destinationChain === UNIVERSAL_NETWORKS.bitcoin.chain;
  const explorer = (chain: string, hash: string) => (Object.values(UNIVERSAL_NETWORKS).find(n => n.chain === chain)?.explorer ?? '') + 'tx/' + hash;
  return <section className="panel" aria-label={tr('Universal cross-chain bridge')}>
    <h2>{tr(bitcoinDestination ? view === 'simulate' ? 'Simulate Buy Bitcoin' : 'Review Buy Bitcoin' : view === 'simulate' ? 'Simulate universal bridge' : 'Review universal bridge')}</h2>
    {d && (bitcoinDestination ? <p>{tr('Buy Bitcoin with {0} {1} from {2}: native BTC on the Bitcoin network.', d.amount, d.inputSymbol, d.sourceLabel)}</p>
      : <p>{tr('Bridge')} {d.amount} {d.inputSymbol} {tr('from')} {d.sourceLabel} {tr('to')} {d.destinationLabel}{tr(', receiving')} {d.outputSymbol}.</p>)}
    <p role="note">{tr('Real funds. FloFi never signs: your source wallet signs every transaction after your Review. FloFi records a 0.80% fee obligation when the workflow completes; it is not charged at this time. Provider fees are shown below.')}</p>
    {!router.available && <p role="status">{tr(MESSAGES.UNIVERSAL_ROUTER_NOT_ENABLED!)}</p>}
    {router.retired && <p role="alert">{tr('The workflow changed. Prior authorization is invalid. Simulate the current bridge again.')}</p>}
    {router.recovered && record && <p role="status">{tr('Recovered run')} {record.id}{tr('. Its state comes from the server; nothing is resent automatically.')}</p>}
    <div aria-label={tr('Wallets')}>
      {/* Review round 2: once a Review exists, the wallet it bound (never the current resolution, which may have moved on). */}
      {router.owner ? <p>{tr('Source wallet:')} <code>{router.owner}</code>{(record?.review.recipientKind === 'CONNECTED_DESTINATION_WALLET' ? record.review.recipient : record ? null : router.destinationWallet) &&
        <> · {tr('destination wallet:')} <code>{record?.review.recipientKind === 'CONNECTED_DESTINATION_WALLET' ? record.review.recipient : router.destinationWallet}</code></>}</p>
        : <button type="button" disabled={router.busy} onClick={() => void router.connect()}>{tr('Connect wallets')}</button>}
      {router.owner && !router.signedIn && <p><button type="button" disabled={router.busy} onClick={() => void router.signIn()}>{tr('Sign in with source wallet')}</button>{' '}
        <small>{tr('One signature proves this wallet is yours. It moves no funds and authorizes no transaction.')}</small></p>}
      {router.ecosystem === 'EVM' && <button type="button" className="quiet" disabled={router.busy} onClick={() => void router.switchNetwork()}>{tr('Switch wallet to the source network')}</button>}
    </div>
    {view === 'simulate' && <><RouteDiscovery/>
      <button type="button" disabled={router.busy || !router.available || !d} onClick={() => void (prepare ?? router.simulate)()}>{tr('Get route and simulate')}</button>
      <PendingExecutionNote pending={pending || settling}/></>}
    {record?.error === 'ROUTE_CHANGED' && record.routeChanges.length > 0 && <p role="alert">{tr('Route changed:')} {record.routeChanges.map(c => tr(CHANGE[c])).join(', ')}.</p>}
    {router.requoted && <p className="bridge-requote-reason" role="status">{tr(requotedMessage(router.requoted.code))}</p>}
    {router.requoted && <BridgeRequoteChanges changes={router.requoted.changes}/>}
    {r && route && src && !router.retired && <dl className="swap-summary" aria-label={tr('Route review')}>
      <dt>{tr('Provider')}</dt><dd>{PROVIDER_LABEL[route.provider] ?? route.provider} · {route.protocol} · {tr('order')} <code>{route.order.orderId}</code></dd>
      <dt>{tr('Selection')}</dt><dd>{r.selection.considered.map(c => `${PROVIDER_LABEL[c.provider] ?? c.provider}: ${tr(c.outcome === 'SELECTED' ? 'selected' : c.outcome === 'AVAILABLE' ? 'available'
        : c.outcome === 'NOT_EXECUTABLE' ? 'not executable' : c.outcome === 'UNAVAILABLE' ? 'unavailable' : 'refused')}${c.code ? ` (${tr(REASONS[c.code] ?? c.code)})` : ''}`).join('; ')}</dd>
      <dt>{tr('You send')}</dt><dd>{inp(route.inputAmount)} {tr('on')} {net(route.sourceChain)}</dd>
      <dt>{tr(record?.evidence ? 'Actual received' : bitcoinRoute ? 'Estimated BTC' : 'Expected to receive')}</dt><dd>{outp(record?.evidence?.received ?? route.expectedOutput)} {tr('on')} {net(route.destinationChain)}</dd>
      <dt>{tr(bitcoinRoute ? 'Minimum received' : 'Guaranteed minimum')}</dt><dd>{outp(route.minimumOutput, 'down')} {tr('— fixed in the provider order; a smaller delivery is a mismatch')}</dd>
      <dt>{tr('Provider fees')}</dt><dd>{route.fees.some(f => f.kind !== 'SOURCE_NETWORK_FEE') ? route.fees.filter(f => f.kind !== 'SOURCE_NETWORK_FEE')
        .map((f, i) => <span key={i}>{tr(f.label)}{' · '}{amountOf(f.amount, f.decimals, f.symbol, 'up')}{tr(f.included ? ' (included in the quote)' : ' (paid separately)')}. </span>) : tr('none listed')}</dd>
      {/* BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: the rate THIS Review disclosed (a run reviewed under the earlier policy keeps 0.1%). */}
      <dt>{tr('FloFi fee')}</dt><dd>{tr(reviewedFeeRate(r.feePolicy) === 10 ? '0.1% of the completed workflow input — obligation recorded at reconciliation; not charged at this time.'
        : '0.80% of the completed workflow input — obligation recorded at reconciliation; not charged at this time.')}</dd>
      <dt>{tr('Network fees')}</dt><dd>{tr('at most')} {nativeFee} {tr('on')} {net(route.sourceChain)}{tr(' (paid separately)')}</dd>
      <dt>{tr('Estimated duration')}</dt><dd>{tr('about')} {route.quote.estimatedDurationSeconds}s {tr('after the deposit confirms (provider estimate)')}
        {bitcoinRoute && <>{tr('; completion then waits for 6 Bitcoin network confirmations (usually about an hour).')}</>}</dd>
      <dt>{tr('Signatures')}</dt><dd>{r.authorizations.sourceSignatures} {tr(r.authorizations.sourceSignatures === 1 ? 'wallet signature on the source network' : 'wallet signatures on the source network (an exact approval, then the deposit)')}{tr('; nothing to sign on the destination network.')}</dd>
      {src.ecosystem === 'EVM' && src.approvals.map((a, i) => <dd key={i}>{tr(a.required ? route.provider === 'mayan' ? 'Approve the exact amount for the Mayan Forwarder' : 'Approval: exactly the amount, never unlimited, to the Relay Depository' : 'Existing allowance is sufficient; no approval')}</dd>)}
      <dt>{tr('Recipient')}</dt><dd><code>{r.recipient}</code> {tr('on')} {net(route.destinationChain)}{tr(recipientOrigin(r.recipientKind, r.recipient, recipientInventory))}{tr(r.recipientHasCode ? ' · this address is a contract' : '')}</dd>
      {route.destinationChain === UNIVERSAL_NETWORKS.bitcoin.chain && <><dt>{tr('Bitcoin delivery')}</dt>
        <dd>{tr('Native BTC on the Bitcoin network (never a token such as WBTC or cbBTC). Complete only after 6 Bitcoin confirmations of the payment to this address. A Bitcoin payment cannot be reversed: check the address.')}
          {' '}{tr('Relay checks whether it can fill the order after deposit and does not publish a separate fill minimum.')}</dd></>}
      {route.provider === 'mayan' ? route.order.refunds.length
        ? mayanAuctionLines(route).map(line => <div key={line.label}><dt>{tr(line.label)}</dt><dd>{line.value}</dd></div>)
        : <><dt>{tr('Refunds')}</dt><dd>{tr('Direct Mayan bridges have no refund after the burn.')}</dd></>
        : <><dt>{tr('Refunds')}</dt><dd>{tr('If the order is not filled, the provider refunds to')} <code>{short(route.refundAddress)}</code> {tr('on')} {net(route.sourceChain)}.{nativeDestinationRefund(route) && <> {tr(NATIVE_DESTINATION_REFUND_NOTE)}</>}</dd></>}
      <dt>{tr('Simulation')}</dt><dd>{src.ecosystem === 'EVM' ? `eth_simulateV1 · block ${src.simulation.block}` : `simulateTransaction · slot ${src.simulation.slot}`} · {tr('debit')} {inp(src.simulation.ownerDebit)}{tr('. Not simulated: the destination delivery and refunds.')}</dd>
      <dt>{tr('Review valid')}</dt><dd>{fresh > 0 ? `${fresh}s` : tr('no longer — get a fresh route')}</dd>
      <dt>{tr('Strategy Manifest')}</dt><dd><code>{r.artifacts.hashes.manifest}</code></dd>
    </dl>}
    {/* Engineering diagnostic lifecycle (Canvas Authorize stays blocked for MOCKED): Accept / Execute / Observe on both stages. */}
    {record && !router.retired && <>
      {view === 'execute' && <ol className="lifecycle" aria-label={tr('Bridge lifecycle')}>{(ROUTER_PHASES.includes(record.phase) && !LIFECYCLE.includes(record.phase)
        ? [...LIFECYCLE.slice(0, LIFECYCLE.indexOf('SOURCE_CONFIRMED')), record.phase] : LIFECYCLE).map(p =>
        <li key={p} aria-current={record.phase === p ? 'step' : undefined}>{tr(p.toLowerCase().replaceAll('_', ' '))}</li>)}</ol>}
      {record.phase === 'PREPARED' && !record.requote && record.verdict === 'PENDING' && fresh > 0 && !pending && <>
        <p>{tr('Accepting authorizes only the wallet requests listed in this Review. Each request still needs your signature.')}</p>
        <button type="button" disabled={router.busy} onClick={() => void router.review()}>{tr('Accept route review')}</button></>}
      {authorized && !router.executionEnabled && <p role="status">{tr(MESSAGES.UNIVERSAL_EXECUTION_NOT_ENABLED!)}</p>}
      {canExecute && <button type="button" className="primary" disabled={router.busy} onClick={() => void router.execute()}>{tr('Execute with your wallet')}</button>}
      {canRefresh && <button type="button" disabled={router.busy} onClick={() => void router.refresh()}>{tr('Get a fresh route and review')}</button>}
      {(pending || settling) && <><button type="button" disabled={router.busy} onClick={() => void router.observe()}>{tr('Check status')}</button>
        <p>{tr('Checking status reads the recorded operation. No transaction is sent.')}</p></>}
      {record.attempts.length > 0 && <ol aria-label={tr('Source transactions')}>{record.attempts.map(a => <li key={a.attemptId}>{tr(a.step === 'APPROVAL' ? 'Approval' : a.step === 'UNWRAP' ? 'Unwrap' : 'Bridge deposit')}:
        {' '}{tr(a.state.toLowerCase().replaceAll('_', ' '))}{a.transactionHash && <> · <a href={explorer(record.review.route.sourceChain, a.transactionHash)} target="_blank" rel="noreferrer">{tr('view transaction')}</a></>}
        {a.note ? ` · ${tr(message(a.note) ?? a.note)}` : ''}{a.ecosystem === 'SOLANA' && <SolanaWalletGuardNote guard={a.walletGuard ?? undefined}/>}</li>)}</ol>}
      {record.source && <p>{tr('Deposit confirmed on')} {net(record.source.chainId)}{tr(record.source.final ? ' (final)' : '')}: {inp(record.source.ownerDebit)}.</p>}
      {record.verdict === 'PENDING' && !record.destination && record.lastHint?.status === 'FILLED' && record.error !== 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS' &&
        <p role="status">{reportedDeliveryAwaitsFinality(record) ? tr(REPORTED_DELIVERY_FINALITY_LABEL, net(record.review.route.destinationChain))
          : tr('Provider reports delivery · awaiting independent verification')}</p>}
      {/* BTC-NATIVE-001: a verified, order-bound Bitcoin payment that is not final yet (never success before six confirmations). */}
      {record.verdict === 'PENDING' && !record.destination && record.error === 'UNIVERSAL_BITCOIN_AWAITING_CONFIRMATIONS' && record.bitcoinDelivery && <p role="status">{tr('BTC sent to the Bitcoin address: {0} of {1} network confirmations.',
        String(record.bitcoinDelivery.confirmations), String(record.bitcoinDelivery.required))} {outp(record.bitcoinDelivery.amount)} ·
        {' '}<a href={explorer(record.review.route.destinationChain, record.bitcoinDelivery.transactionHash)} target="_blank" rel="noreferrer">{tr('view transaction')}</a></p>}
      {record.verdict === 'PENDING' && record.lastHint?.status === 'REFUNDED' && <p role="status">
        {record.lastHint.refundTxHashes.length ? tr('Refund pending verification') : tr('Refund reported · awaiting transaction reference')}</p>}
      {relayRejectionMessage(record.lastHint?.failReason) && <p>{tr(relayRejectionMessage(record.lastHint?.failReason)!)}</p>}
      {record.destination && <p>{tr('Delivery observed on')} {net(record.destination.chainId)}{tr(record.destination.final ? ' (final)' : '')}: {outp(record.destination.amount)} {tr('to')} <code>{record.destination.recipient}</code> ·
        {' '}<a href={explorer(record.destination.chainId, record.destination.transactionHash)} target="_blank" rel="noreferrer">{tr('view transaction')}</a></p>}
      {record.evidence && <section aria-label={tr('Bridge result')} className="swap-result"><h3>{tr('Bridge reconciled')}</h3>
        <p>{outp(record.evidence.received)} {tr('arrived (guaranteed minimum')} {outp(record.evidence.minimumOutput, 'down')}{tr('). Verified on both chains.')}</p>
        <p>{tr('Evidence:')} {record.evidence.evidenceClass} · {record.evidence.bundleHash}</p>
        <ul aria-label={tr('Evidence transactions')}>{record.evidence.transactions.map(t => <li key={t.transactionHash}>{t.step.toLowerCase()} · <a href={t.explorer} target="_blank" rel="noreferrer">{t.transactionHash}</a></li>)}</ul>
        <a download="flofi-crosschain-universal-evidence.json" href={'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(record.evidence, null, 2))}>{tr('Download Evidence Bundle')}</a></section>}
      {record.refund && <p role="status">{tr('Refunded')} {refundAsset && amountOf(record.refund.amount, refundAsset.decimals, refundAsset.symbol)} {tr('on')} {net(record.refund.chainId)} ·
        {' '}<a href={explorer(record.refund.chainId, record.refund.transactionHash)} target="_blank" rel="noreferrer">{tr('view transaction')}</a></p>}
    </>}
    {view === 'execute' && router.runs.length > 0 && <section aria-label={tr('Your runs')}><h3>{tr('Your universal bridge runs')}</h3><ul>{router.runs.map(run => <li key={run.runId}>
      <button type="button" className="quiet" disabled={router.busy} onClick={() => void router.open(run.runId)}>{run.runId}</button> · {tr(run.status.toLowerCase().replaceAll('_', ' '))}</li>)}</ul></section>}
    {router.correlationId && <p>{tr('Support reference')}: <code>{router.correlationId}</code></p>}
    {info && <p role="status">{tr((!router.error && record && reportedDeliveryAwaitsFinality(record) ? REPORTED_DELIVERY_FINALITY_MESSAGE : null) ?? message(info) ?? 'Execution needs attention. Inspect technical details and observe any existing transaction.')}</p>}
    {router.busy && <p role="status">{tr('Working…')}</p>}
    <details><summary>{tr('Show technical details')}</summary><pre>{JSON.stringify({ error: info, run: record?.id, owner: record?.owner, phase: record?.phase, commitment: r?.commitment,
      routeCommitment: r?.routeCommitment, order: route?.order.orderId, attempts: record?.attempts, source: record?.source, destination: record?.destination, verdict: record?.verdict }, null, 2)}</pre></details>
  </section>;
}

// SPDX-License-Identifier: AGPL-3.0-only
/** Product projections of existing records. No quoting, fee aggregation or execution decisions. */
import { displaySymbolFor } from './token-display';
import { isEvmNativeAsset, BITCOIN_MAINNET, ELEVATED_SLIPPAGE_WARNING_BPS, hashArtifactBytes, universalNetworkOfChain, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { bridgeFailureMessage } from './bridge-failure';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { useSupply } from '../state/supply-store';
import type { useLending } from '../state/lending-store';
import type { useRouter } from '../state/router-store';
import type { useUniversalRouter } from '../state/universal-router-store';
import type { usePublicTestnet } from '../state/public-testnet-store';
import type { useJupiter } from '../state/jupiter-store';
import type { useSolanaLiquidity } from '../state/solana-liquidity-store';
import type { useSolanaComposition } from '../state/solana-composition-store';
import type { useUniswapLiquidity } from '../state/uniswap-liquidity-store';
import type { useUniswapPosition } from '../state/uniswap-position-store';
import type { UniswapPositionRecord, UniswapPositionReview } from '../server/uniswap-position-service';
import type { DisplayRounding } from './token-amount-display';
import type { useRobinhoodTransfer } from '../state/robinhood-transfer-store';
import type { useSolanaTransfer } from '../state/solana-transfer-store';
import type { useSolanaLending } from '../state/solana-lending-store';
import type { useJupiterPerps } from '../state/jupiter-perps-store';
import { jupiterPerpsRefusal, jupiterPerpsReviewView } from './jupiter-perps-presentation';
import { lendingPercent, SOLANA_LENDING_OPERATION_LABELS, SOLANA_LENDING_POSITION_KINDS } from './solana-lending-review';
import type { useModeA } from '../state/mode-a-store';
import type { useModeB } from '../state/mode-b-store';
import type { useComposition } from '../state/composition-store';
import type { useLiquidity } from '../state/liquidity-store';
import type { useAcross } from '../state/across-store';
import type { Workflow } from './initial-workflow';
import { composerActions, composerSummary, routeProviderName } from './composer-presentation';
import { liquidityPositionActionLabel, liquidityPositionOperationPhrase, percentOfBps } from './liquidity-position-summary';
import { REVIEW_EXPIRED_REFRESH } from './execution-result';
import { boundRecipientOwned } from './destination-wallet';
import { feeCoversApprovalOnly, quoteDecimals, reviewedSwapRequest } from './public-testnet-swap';
import { resolveNetworkAsset } from './asset-catalogs';
import { flofiFeeAmount, reviewedFeeRate, type FloFiFeeRateBps } from '../server/universal-router/fee-obligation.ts';
import { floFiWalletMessage } from '../wallet/flofi-signing';
import { gaslessUnavailableReason, INCLUDED_NETWORK_FEE_LABEL, SIGNATURES_LABEL, ZEROX_FEE_LABEL } from './gas-payment';
import { walletNonceMessage } from './wallet-nonce';
import { basisPointsLabel, bridgeIncludedCost, HIGH_BRIDGE_COST_BASIS_POINTS } from './bridge-costs';
import { shellChainLabel } from './product-shell';
import { nativeDestinationRefund, NATIVE_DESTINATION_REFUND_NOTE } from './financial-observation';
import { AVALANCHE_C_CHAIN } from '@defi-workflow-engine/action-registry';
import { inCoinOf } from './coin-words';
import { networkIdentity } from './network-registry';
import { stockTradingRefusal } from './catalog-swap-authoring';
import { lendingView } from './supply-authoring';
import { nativeCoinOf, nativeUnitOf } from './network-registry.ts';

/** The reviewed rate of the route input, for Review disclosure (obligation; not collected here). */
const flofiFeeUnits = (inputAmount: string, rateBps: FloFiFeeRateBps): string => flofiFeeAmount(inputAmount, rateBps);

type Snapshot<T> = Pick<T, Extract<keyof T, 'record' | 'run' | 'prepared' | 'status' | 'info' | 'retired' | 'recoveryOnly' | 'busy' | 'error' | 'available' | 'availabilityKnown' | 'verifyError' | 'verified' | 'quoteExpired'>>;
export type SimulationSource =
  | { kind: 'supply'; state: Snapshot<ReturnType<typeof useSupply>> }
  | { kind: 'lending'; state: Snapshot<ReturnType<typeof useLending>> }
  | { kind: 'router'; state: Snapshot<ReturnType<typeof useRouter>> }
  | { kind: 'universal'; state: Snapshot<ReturnType<typeof useUniversalRouter>> }
  | { kind: 'public'; state: Snapshot<ReturnType<typeof usePublicTestnet>> }
  | { kind: 'solana-swap'; state: Snapshot<ReturnType<typeof useJupiter>> }
  | { kind: 'solana-pool'; state: Snapshot<ReturnType<typeof useSolanaLiquidity>> }
  | { kind: 'solana-composition'; state: Snapshot<ReturnType<typeof useSolanaComposition>> }
  /** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the mint store, or (a staged or attached position-management run) the Uniswap position store. */
  | { kind: 'uniswap-pool'; state: Snapshot<ReturnType<typeof useUniswapLiquidity>> | Snapshot<ReturnType<typeof useUniswapPosition>> }
  | { kind: 'transfer'; state: Snapshot<ReturnType<typeof useRobinhoodTransfer>> }
  | { kind: 'solana-transfer'; state: Snapshot<ReturnType<typeof useSolanaTransfer>> }
  /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step on Solana mainnet-beta. */
  | { kind: 'solana-lending'; state: Snapshot<ReturnType<typeof useSolanaLending>> }
  /** BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a Jupiter Perps step on Solana mainnet-beta. */
  | { kind: 'solana-perps'; state: Snapshot<ReturnType<typeof useJupiterPerps>> }
  | { kind: 'fork-swap'; state: Snapshot<ReturnType<typeof useModeA>> }
  | { kind: 'delegated-swap'; state: Snapshot<ReturnType<typeof useModeB>> }
  | { kind: 'composition'; state: Snapshot<ReturnType<typeof useComposition>> }
  | { kind: 'fork-pool'; state: Snapshot<ReturnType<typeof useLiquidity>> }
  | { kind: 'across'; state: Snapshot<ReturnType<typeof useAcross>> }
  | { kind: 'unavailable'; state: { error: string | null; busy: boolean | string | null } };
/**
 * BUILD-FLOFI-BRIDGE-LIVE-FIX-003: how a cost line counts. `ADDITIONAL`: an estimate paid on top of the input; `CEILING`: a maximum (never also an
 * estimate); `INCLUDED`: already deducted from the quoted output (never paid again); `COMPONENT`: one part of an included total (informative);
 * `OBLIGATION`: FloFi's fee as recorded (not collected on-chain). Totals add only ADDITIONAL lines of one asset; nothing else is ever summed.
 */
export type FeeTreatment = 'ADDITIONAL' | 'CEILING' | 'INCLUDED' | 'COMPONENT' | 'OBLIGATION';
/**
 * BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 (P03): FloFi's own fee, named with its amount wherever the reviewed transaction carries it. Until then the Canvas Review of a single step showed only the
 * budget or the total it is part of. The chat's card has this line already (`conversation-cards.tsx`), so it does not repeat it.
 */
export const CHARGED_FEE_LABEL = 'FloFi fee (0.80%)';
/**
 * V2 UX cleanup 001 (owner decision): the step detail lines that state what leaves the wallet or the risk after the step. With no Technical details in
 * the public UI, a Review shows each one as a plain row when the simulation provides it (labels and values unchanged; display only).
 */
export const REVIEW_COST_AND_RISK_DETAILS: readonly string[] = Object.freeze(['Budget', CHARGED_FEE_LABEL, 'Total from your wallet', 'Spends at most', 'Health factor after',
  'LTV after', 'Liquidation LTV', 'Debt ratio after', 'Liquidation threshold', 'FloFi limit (half of the liquidation limit)', 'Jupiter minimum before network fee', 'Transfer and FloFi fee', 'Price impact']);
/** V2 UX cleanup 001 (review: wallet-execution): a step's own material facts (the chat Review's `MATERIAL_STEP_DETAILS` shows them too). */
export const REVIEW_STEP_FACTS: readonly string[] = Object.freeze(['Token mint', 'Step status', 'Funded by', 'Bound amount']);
/** V2 UX cleanup 001 (owner decision): a new position's price range as the Review binds it (after tick rounding); never on a position-management Review. */
export const REVIEW_NEW_POSITION_FACTS: readonly string[] = Object.freeze(['Price range']);
/**
 * `amount`: BUILD-FLOFI-LIQUIDITY-RELIABILITY-GLOBAL-PRECISION-001 — the value is a token amount field (exact, as recorded) that surfaces show at six
 * significant digits with this rounding (`down` for what is guaranteed, `up` for what may be spent, `nearest` for an estimate). Absent: shown as is.
 */
export type SimulationLine = { label: string; value: string; note?: string; treatment?: FeeTreatment; amount?: DisplayRounding };
/** BUILD-FLOFI-MAINNET-EXEC-002: `technical` marks an explanatory caveat the compact Reviews do not show (V2 UX cleanup 001: the public UI has no
 * Technical details); permission, recipient, cost, risk and cross-chain delivery warnings never carry it and stay visible. */
export type SimulationWarning = { severity: 'info' | 'attention' | 'blocking'; message: string; technical?: true };
export type SimulationStep = {
  id: string; number: number; action: string; input: string; networks: string[]; pair: string | null;
  result: string | null; resultLabel: string; provider: string | null; minimum: string | null;
  /** The pool supplied indicative amounts, but the swap transaction itself has not been simulated. */
  poolQuoteOnly?: true;
  /** The step's own transaction was not simulated: only its price, or the approval before it, was. */
  unmeasured?: true;
  configuredSlippage: string | null; slippage: string | null; priceImpact: string | null; details: SimulationLine[];
  /**
   * BUILD-FLOFI-LIQUIDITY-RELIABILITY-GLOBAL-PRECISION-001 (B): a liquidity operation's short Review — only what the owner decides on (operation,
   * protocol/network/pool, position, what comes back and its guaranteed minimum, slippage, recipient, the position NFT, wallet requests). Every
   * engineering figure (raw liquidity, ticks, prices, exact amounts, contracts, deadline) stays in `details`, under Technical details.
   */
  summary?: SimulationLine[];
  /** BUILD-FLOFI-MAINNET-EXEC-002: the full destination address the reviewed step pays (bridges and transfers); absent elsewhere. */
  destination?: string | null;
  /** Review round 2: the destination is one of the owner's own wallets (bound by the Review as such), not an address typed for someone else. */
  destinationOwned?: boolean;
};
export type SimulationPresentation = {
  status: 'ready' | 'attention' | 'blocked'; message: string; expiresAt: number | null;
  steps: SimulationStep[]; fees: SimulationLine[]; warnings: SimulationWarning[];
};

export const SIGN_IN_UNREAD_MESSAGE = 'FloFi could not check your wallet sign-in. Nothing was signed or sent. Try again.';
export const SIGN_IN_ENDED_MESSAGE = 'Your wallet sign-in expired. Simulate again and sign the sign-in message; it moves no funds and authorizes no transaction. Nothing was signed or sent.';
/** Labels and visual emphasis only. The existing projection remains the readiness source. */
export function simulationStatusPresentation(view: SimulationPresentation, invalidWorkflow = false, busy?: boolean | string | null) {
  if (invalidWorkflow) return { label: 'Check workflow', message: 'Check the workflow configuration on the Canvas before continuing.', tone: 'blocked' };
  if (!view.steps.length && view.status !== 'blocked') return { label: 'No workflow', message: 'Create a workflow in the Editor first.', tone: 'neutral' };
  if (view.message === 'Updating the simulation…') return { label: typeof busy === 'string' && /review/i.test(busy) ? 'Preparing authorization…' : 'Simulating workflow…', message: 'Checking the current workflow before continuing.', tone: 'neutral' };
  if (view.message === 'Run a simulation to see the expected result.') return { label: 'No simulation yet', message: 'Run a simulation to see expected execution.', tone: 'neutral' };
  // P08: the refusal's own cause names it. A wallet sign-in that ended, a fee that is short or a network that did not answer is never an expired or a failed simulation.
  if (view.message === SIGN_IN_ENDED_MESSAGE) return { label: 'Sign in again', message: view.message, tone: 'blocked' };
  if (/^Add funds for the network fee/.test(view.message)) return { label: 'Not enough for the network fee', message: view.message, tone: 'blocked' };
  if (/^The network did not answer/.test(view.message)) return { label: 'Network not answering', message: view.message, tone: 'blocked' };
  if (/expired/i.test(view.message)) return { label: 'Simulation expired', message: 'Simulate again to refresh the result before authorization.', tone: 'blocked' };
  if (/changed/i.test(view.message)) return { label: 'Review required again', message: view.message, tone: 'blocked' };
  if (/balance.*low|Add funds for the network fee|does not hold enough/i.test(view.message)) return { label: 'Insufficient balance', message: view.message, tone: 'blocked' };
  if (/Simulation is (?:currently unavailable|not available)/i.test(view.message)) return { label: 'Simulation unavailable', message: view.message, tone: 'blocked' };
  if (view.message === EXECUTION_PAUSED_MESSAGE) return { label: 'Execution unavailable', message: view.message, tone: 'blocked' };
  if (/could not complete this simulation|rejected this transaction in simulation/i.test(view.message)) return { label: 'Simulation failed', message: view.message, tone: 'blocked' };
  if (/Connect the wallet that will sign/i.test(view.message)) return { label: 'Connect your wallet', message: view.message, tone: 'blocked' };
  if (/destination address|token details do not match|token feature FloFi cannot verify|Check the amount/i.test(view.message)) return { label: 'Check the workflow', message: view.message, tone: 'blocked' };
  if (/route is not available/i.test(view.message)) return { label: 'Route unavailable', message: view.message, tone: 'blocked' };
  if (/below the bridge provider’s minimum/.test(view.message)) return { label: 'Below the provider minimum', message: view.message, tone: 'blocked' };
  if (/No bridge route that FloFi can verify and execute/.test(view.message)) return { label: 'No executable bridge route', message: view.message, tone: 'blocked' };
  if (/does not have enough liquidity/.test(view.message)) return { label: 'Liquidity unavailable', message: view.message, tone: 'blocked' };
  if (view.status !== 'blocked' && view.steps.some(step => step.poolQuoteOnly)) {
    return { label: 'Pool quote', message: 'The swap transaction still needs to be simulated.', tone: 'attention' };
  }
  return { label: view.status === 'ready' ? 'Ready' : view.status === 'blocked' ? 'Cannot proceed' : 'Needs attention', message: view.message, tone: view.status };
}

/** Preserve token precision and very small fees; unknown and invalid quantities stay absent. */
export function simulationAmount(units: string | null | undefined, decimals: number, symbol = ''): string | null {
  if (typeof units !== 'string' || !/^(0|[1-9][0-9]*)$/.test(units) || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;
  const padded = units.padStart(decimals + 1, '0');
  const whole = decimals ? padded.slice(0, -decimals) : padded;
  const fraction = decimals ? padded.slice(-decimals).replace(/0+$/, '') : '';
  return `${whole}${fraction ? `.${fraction}` : ''}${symbol ? ` ${symbol}` : ''}`;
}
const bps = (value: number) => Number.isSafeInteger(value) && value >= 0 ? `${(value / 100).toFixed(2)}%` : null;
/** Jupiter stores a fraction; Orca stores a percentage. Shift decimal digits without rounding to zero. */
export function simulationPriceImpact(value: string, fractional: boolean): string | null {
  if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) return null;
  const negative = value.startsWith('-');
  const [whole = '0', fraction = ''] = value.replace(/^-/, '').split('.');
  const digits = `${whole}${fraction.padEnd(2, '0')}`;
  const scaled = fractional ? simulationAmount(digits.replace(/^0+(?=\d)/, ''), Math.max(0, fraction.length - 2)) : value.replace(/^-/, '');
  return scaled === null ? null : `${negative ? '-' : ''}${scaled}%`;
}
/**
 * BUILD-FLOFI-STRATEGY-RISK-INTELLIGENCE-001 (P01): what the Review says of a risk its own evidence shows, and nothing otherwise. The line is the one FloFi already draws for the slippage a person sets (3%); neither stops
 * anything. The impact is the quote's own figure, never worked out here: a quote that states none has none. Which sign a loss has
 * is the provider's to say and was not seen in a recorded quote, so its size alone decides.
 */
export const PRICE_IMPACT_WARNING = 'The quote states a price impact above 3%. Check what you receive before authorizing.';
export const SLIPPAGE_WARNING = 'Your max price difference is above 3%: you can receive well below the quote.';
/** The two, for a view that shows a Review in short and has no room for its other notes. */
export const RISK_WARNINGS: ReadonlySet<string> = new Set([PRICE_IMPACT_WARNING, SLIPPAGE_WARNING]);
const elevatedImpact = (impact: string | null): boolean => impact !== null && Math.abs(Number(impact.replace('%', ''))) * 100 > ELEVATED_SLIPPAGE_WARNING_BPS;
/** To the hundredth, unless that would read as the line itself ("3.00%"). */
const shortImpact = (impact: string): string => { const short = Number(impact.replace('%', '')).toFixed(2); return Math.abs(Number(short)) * 100 > ELEVATED_SLIPPAGE_WARNING_BPS ? `${short}%` : impact; };
export const elevatedSlippage = (workflow: Pick<Workflow, 'nodes'>): boolean => workflow.nodes.some(node => (node.actionType === 'asset.swap.exact-input' || node.actionType === 'asset.bridge') &&
  node.userConstraints.some(constraint => constraint.kind === 'MAXIMUM_SLIPPAGE_BPS' && constraint.maximumBps > ELEVATED_SLIPPAGE_WARNING_BPS));
const providerNames: Record<string, string> = {
  lifi: 'LI.FI', 'lifi.rest': 'LI.FI', across: 'Across', 'across.direct': 'Across',
  'across-v3': 'Across', ACROSS: 'Across', UNISWAP_V3: 'Uniswap V3', 'uniswap-v3': 'Uniswap V3',
  'Uniswap V3': 'Uniswap V3', 'Orca Whirlpools': 'Orca Whirlpools', 'Orca Whirlpool': 'Orca Whirlpools', Orca: 'Orca',
  Raydium: 'Raydium', 'Raydium CLMM': 'Raydium CLMM', Meteora: 'Meteora', 'Meteora DLMM': 'Meteora DLMM', Phoenix: 'Phoenix', Lifinity: 'Lifinity',
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the lending adapters (never plain "Jupiter", which is the swap aggregator).
  'kamino.klend': 'Kamino Lend', 'kamino-lend': 'Kamino Lend', 'jupiter.lend': 'Jupiter Lend', 'jupiter-lend': 'Jupiter Lend',
};
/** MASTER-003 P10: a bridge's executed route is named too (Relay, Mayan, LayerZero), not only its router. */
export const simulationProvider = (id: string) => providerNames[id] ?? routeProviderName(id);
/** Only known error meanings reach the primary UI; never echo provider responses or validation paths. */
/** Why a bridge was re-quoted in place, said once: the original refusal's reason, then what the owner does now. */
/** KAN-122: the one line a surface gives when it knows nothing about a wallet request that did not complete. */
export const REQUEST_INCOMPLETE = 'The last request could not complete. Check the recorded status before taking another action.';
/** The same before any run is recorded: there is no status to check, and a simulation sends nothing. */
export const REQUEST_NOT_RECORDED = 'The last request could not complete. Simulate again to continue.';
/**
 * KAN-122: why the last wallet request did not complete, by what is known of it: declined, expired, moved, unread or unproven are different situations with different next steps.
 * `ended`: the run already shows its final result with its reason, so nothing is added; `uncertain`: it shows that its outcome is not known, so that is not said again. `recorded`: there is a run whose status can be checked. Null when there is nothing to say.
 */
export function requestIssue({ error, failed, ended, uncertain = false, recorded = true }: { readonly error: string | null; readonly failed: boolean; readonly ended: boolean; readonly uncertain?: boolean; readonly recorded?: boolean }): string | null {
  if (ended || !failed && (!error || !recorded)) return null;
  const unknown = recorded ? REQUEST_INCOMPLETE : REQUEST_NOT_RECORDED;
  if (!error) return unknown;
  if (/SUBMISSION_RESULT_UNKNOWN|_UNKNOWN$|NOT_OBSERVED|TIMEOUT_UNPROVEN/.test(error)) return uncertain ? null : 'The wallet response did not establish whether this transaction was sent. Check its status; no transaction is repeated.';
  if (/(?:^|_)(?:AUTHORIZATION_REJECTED|WALLET_REJECTED|REQUEST_REJECTED)$/.test(error)) return 'You rejected this wallet request. Earlier confirmed transactions and costs remain recorded.';
  if (/^(?:QUOTE_EXPIRED|QUOTE_CHANGED|OWNER_STATE_CHANGED|SWAP_FEES_CHANGED)_REVIEW_REQUIRED$|^EXECUTION_BUSY$/.test(error)) return requotedMessage(error);
  // An error of any run, also of the check of one already sent: it never says whether the request was. Only a swap stopped before its wallet can (`requotedMessage`).
  if (recorded && /(?:^|_)RPC_UNAVAILABLE$/.test(error)) return 'The network did not answer the last check. Check the status again.';
  if (error === 'INSUFFICIENT_GAS_FUNDS') return 'This wallet does not have enough for the network fee. Add funds to continue.';
  if (error === 'INSUFFICIENT_INPUT') return 'This wallet no longer has enough of the token for this amount.';
  return unknown;
}
export function requotedMessage(code: string): string {
  // MASTER-003 P06: a swap whose approval is already on chain: only the swap itself was not sent, so the reason is the one the chat gives for the next request.
  if (code === 'QUOTE_EXPIRED_REVIEW_REQUIRED') return 'The reviewed quote expired before this request could start.';
  if (code === 'QUOTE_CHANGED_REVIEW_REQUIRED') return 'The quote moved outside the bounds of your Review.';
  if (code === 'PUBLIC_RPC_UNAVAILABLE') return 'The network did not answer the last check. This request was not sent. Try again.';
  if (code === 'SWAP_FEES_CHANGED_REVIEW_REQUIRED') return 'The network fee rose above the limit of your Review.';
  if (code === 'OWNER_STATE_CHANGED_REVIEW_REQUIRED') return 'Your wallet’s on-chain state or the network fee changed since the Review (for example its next transaction number, allowance or the fee ceiling).';
  // The swap only has to wait, and its Review stands.
  if (code === 'APPROVAL_NOT_RECONCILED') return simulationError(code);
  if (code === 'EXECUTION_BUSY') return 'Another request for this workflow is still in progress.';
  // BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01): a Uniswap liquidity run refreshed in place (no quote: the pool and its Review).
  if (/^UNISWAP_/.test(code)) return /REVIEW_EXPIRED/.test(code)
    ? 'Your Review expired before FloFi asked your wallet, so nothing was sent. FloFi refreshed the simulation and Review of the same position; anything already confirmed is kept and not repeated. Check it and authorize again to continue.'
    : 'The pool or the network fee changed after your Review, so nothing was sent. FloFi refreshed the simulation and Review of the same position; anything already confirmed is kept and not repeated. Check it and authorize again to continue.';
  if (/L1_FEES_CHANGED|FEES_CHANGED|GAS_CHANGED/.test(code)) return 'The network fee moved after your Review, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.';
  if (/REVIEW_EXPIRED|QUOTE_EXPIRED/.test(code)) return 'Your Review expired before the wallet request, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.';
  return 'The quote moved after your Review, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.';
}
/** ADR-0010 §4: what the owner does when the network fee cannot be paid in USDC/USDT through Pimlico's Kora fee payer (closed `KORA_*` codes). */
function koraMessage(error: string): string | null {
  if (error === 'GAS_MECHANISM_CHANGED_REVIEW_REQUIRED') return 'How the network fee is paid changed since your Review, so nothing was sent. Review it again.';
  if (error === 'KORA_FEE_TOKEN_BALANCE_INSUFFICIENT') return 'Your wallet has too little SOL for the network fee and too little USDC or USDT to pay it instead. Add SOL, USDC or USDT, then simulate again.';
  if (error === 'KORA_PAYMENT_INSUFFICIENT') return 'The network fee in USDC or USDT rose before your transaction was sent, so nothing was sent. Simulate again to review the new fee.';
  if (error === 'KORA_OPERATION_UNSUPPORTED') return 'This step cannot pay its network fee in USDC or USDT. Add SOL for the network fee, then simulate again.';
  if (/^KORA_(PROVIDER_UNAVAILABLE|UNREACHABLE|RATE_LIMITED|ERROR_UNKNOWN|RESPONSE_INVALID)$/.test(error))
    return 'Paying the network fee in USDC or USDT is unavailable right now, so nothing was sent. Try again later, or add SOL for the network fee.';
  if (/^KORA_(NOT_ENABLED|CONFIGURATION_INVALID|SIGNER_MISMATCH)$/.test(error))
    return 'Paying the network fee in USDC or USDT is not available right now, so nothing was sent. Add SOL for the network fee, then simulate again.';
  return 'The network fee could not be paid in USDC or USDT for this step, so nothing was sent. Add SOL for the network fee, then simulate again.';
}
/** PR #254 follow-up: a liquidity step whose WETH (a token, not the network-fee ETH) exceeds what the wallet holds on that network. */
export const LIQUIDITY_WETH_SHORTFALL_MESSAGE = 'Your wallet does not hold enough WETH on this step’s network for this liquidity deposit, so nothing was simulated or sent. WETH is wrapped ETH and FloFi does not wrap it for you: add WETH to this wallet on that network, or lower the WETH amount on the Canvas, then simulate again.';
export const SINGLE_SWAP_NATIVE_FEE_MESSAGE = 'Add funds for the network fee, then simulate again. This swap pays its network fee in ETH on this network; paying it in USDC is not available for a single swap yet, so nothing was signed.';
/**
 * BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: a bridge's receiving wallet (`UNIVERSAL_DESTINATION_*`, and the client-only states FloFi refuses
 * before any sign-in). The network is named where the caller knows it (`destinationIssueMessage`); here it is "the destination network".
 */
export function destinationWalletMessage(error: string): string | null {
  if (error === 'UNIVERSAL_DESTINATION_WALLET_REQUIRED') return 'Choose the wallet that receives the funds on the destination network, or enter its public address, then simulate again. Your source wallet does not need to change. Nothing was signed or sent.';
  if (error === 'UNIVERSAL_DESTINATION_WALLET_CHOICE_REQUIRED') return 'More than one of your wallets can receive on the destination network. Choose one on the Bridge card, or enter its public address, then simulate again. Nothing was signed or sent.';
  if (error === 'UNIVERSAL_DESTINATION_WALLETS_LOADING') return 'FloFi is still reading your wallets for the destination network. Try again in a moment. Nothing was signed or sent.';
  // BUILD-FLOFI-SECURITY-0016-WALLET-RECOVERY-001: the account's wallets could not be read (FloFi already retried): not "you have no wallet".
  if (error === 'UNIVERSAL_DESTINATION_WALLETS_UNAVAILABLE') return 'FloFi could not read your account’s wallets for the destination network. Try again, or enter the destination’s public address, then simulate again. Nothing was signed or sent.';
  if (error === 'UNIVERSAL_DESTINATION_WALLET_INVALID') return 'The destination wallet is not a valid address on the destination network. Check it on the Bridge card, then simulate again. Nothing was signed or sent.';
  return null;
}
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend refusals in protocol-native words (`KAMINO_LEND_*`, `JUPITER_LEND_*`, the
 * shared `SOLANA_LENDING_*`), keyed by the code's suffix. Never a health factor, never "safe"; every one says that nothing was sent.
 */
const SOLANA_LENDING_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  RISK_LIMIT_EXCEEDED: 'This action would leave more debt than FloFi allows: debt must stay at or below half of the protocol’s liquidation limit. Nothing was sent. Borrow or withdraw less, or repay first.',
  POSITION_AMBIGUOUS: 'You have more than one position in this market. Choose the position on the card, then simulate again. Nothing was sent.',
  POSITION_NOT_FOUND: 'No position of the connected wallet was found in this market, so nothing was sent. Supply first, or choose another market.',
  POSITION_NOT_OWNED: 'The connected wallet does not own this position, so nothing was sent. Connect the position’s owner, or choose another position.',
  POSITION_MARKET_MISMATCH: 'This position belongs to another market, so nothing was sent. Choose the position again on the card.',
  POSITION_LIQUIDATED: 'This position was liquidated by the protocol, so nothing was sent. Check it in your positions before preparing another operation.',
  OBLIGATION_UNSUPPORTED: 'This Kamino Lend position uses features FloFi does not manage (an elevation group, a referrer or fixed-term reserves). It is shown read-only; nothing was sent.',
  OBLIGATION_FULL: 'This Kamino Lend position already holds the most reserves the protocol allows, so nothing was sent.',
  REPAY_CEILING_BELOW_DEBT: 'Your debt is now above the most you authorized for Repay all, so nothing was sent. Raise the maximum to repay, then simulate again.',
  // Jupiter Lend vault Repay all: the ceiling must also cover the interest that can accrue before landing (the panel names the ceiling it needs).
  REPAY_CEILING_INSUFFICIENT: 'The most you authorized for Repay all does not cover your debt plus the interest that can accrue before the transaction lands, so nothing was sent. Raise the maximum to repay, then simulate again.',
  FULL_WITHDRAW_WITH_DEBT: 'Withdraw all is only possible when the position has no debt. Repay the debt first, or withdraw an exact amount. Nothing was sent.',
  NO_DEBT: 'This position has no debt to repay in this market, so nothing was sent.',
  AMOUNT_EXCEEDS_DEBT: 'Your current debt is lower than this repayment. Reduce the amount, or choose Repay all, then simulate again.',
  REPAY_EXCEEDS_DEBT: 'Your current debt is lower than this repayment. Reduce the amount, or choose Repay all, then simulate again.',
  AMOUNT_EXCEEDS_DEPOSIT: 'This withdrawal is larger than what you supplied in this market. Reduce the amount, then simulate again.',
  AMOUNT_TOO_SMALL: 'This amount is too small for the protocol to process (it rounds to nothing at the protocol’s exchange rate), so nothing was sent. Enter a larger amount, then simulate again.',
  // Kamino Lend DEFAULT binding: the owner's obligations could not be listed, so FloFi never guesses one.
  POSITION_DISCOVERY_UNAVAILABLE: 'FloFi could not list your positions in this market right now, so it did not choose one for you. Choose the position explicitly from your positions, or try again shortly. Nothing was sent.',
  BORROW_FEE_UNSUPPORTED: 'This reserve charges a borrow fee that FloFi does not include in its Review, so borrowing here is not offered. Nothing was sent.',
  // The Solana RPC could not answer (Simulate, the wallet request, the submission check or an observation): never a wrong-cluster or changed-bytes claim.
  RPC_UNAVAILABLE: 'FloFi could not reach the Solana network right now. Nothing new was sent; a transaction already submitted keeps being checked and is never resent. Try again shortly.',
  // Observation only (re-observable, never a verdict): the proof or the transaction details are not available from the network yet.
  ABSENCE_PROOF_UNAVAILABLE: 'Still confirming: the network cannot yet prove whether this transaction can still land. Observe again shortly; nothing is resent.',
  INNER_INSTRUCTIONS_UNAVAILABLE: 'Still confirming: the network has not yet returned the transaction details FloFi needs to verify it. Observe again shortly; nothing is resent.',
  NO_DEPOSIT: 'You have nothing supplied in this market to withdraw, so nothing was sent.',
  NO_COLLATERAL: 'This position has no collateral in this market to borrow against, so nothing was sent. Supply collateral first.',
  MARKET_PAUSED: 'The protocol has paused this market right now, so nothing was sent. Try again later.',
  MARKET_EMERGENCY_MODE: 'The protocol has paused this market right now, so nothing was sent. Try again later.',
  RESERVE_NOT_ACTIVE: 'The protocol has paused this market right now, so nothing was sent. Try again later.',
  BORROW_DISABLED: 'The protocol does not allow borrowing from this market right now, so nothing was sent.',
  DEPOSIT_CAP_EXCEEDED: 'This amount is above the market’s remaining protocol cap, so nothing was sent. Try a smaller amount.',
  BORROW_CAP_EXCEEDED: 'This amount is above the market’s remaining protocol cap, so nothing was sent. Try a smaller amount.',
  UTILIZATION_CAP_EXCEEDED: 'This amount is above the market’s remaining protocol cap, so nothing was sent. Try a smaller amount.',
  LIQUIDITY_INSUFFICIENT: 'The market does not have enough available liquidity for this amount right now, so nothing was sent. Try a smaller amount.',
  INSUFFICIENT_LIQUIDITY: 'The market does not have enough available liquidity for this amount right now, so nothing was sent. Try a smaller amount.',
  ORACLE_UNAVAILABLE: 'The protocol’s price oracle could not be read, so FloFi cannot check this position’s risk. Nothing was sent; try again shortly.',
  WRAPPED_SOL_ACCOUNT_PRESENT: 'Your wallet holds a wrapped SOL account. Unwrap it in your wallet, then simulate again.',
  TRANSACTION_TOO_LARGE: 'This operation does not fit in one Solana transaction for this position, so nothing was sent.',
  PROVIDER_UNAVAILABLE: 'The Jupiter Lend API did not answer, so this vault operation could not be prepared. Nothing was sent; try again shortly.',
  PROVIDER: 'The Jupiter Lend API answered with accounts or amounts FloFi could not verify, so nothing was sent. Try again later.',
});
/** A Solana lending refusal's message, or null (the general rules below apply). */
export function solanaLendingRefusal(error: string): string | null {
  const suffix = /^(?:KAMINO_LEND|JUPITER_LEND|SOLANA_LENDING)_([A-Z0-9_]+)$/.exec(error)?.[1];
  if (!suffix) return null;
  // The Jupiter Lend API port's own closed codes (JUPITER_LEND_API_*): an answer FloFi could not use, or no usable answer at all.
  if (suffix.startsWith('API_')) return /^API_RESPONSE_/.test(suffix) ? SOLANA_LENDING_REFUSALS.PROVIDER! : SOLANA_LENDING_REFUSALS.PROVIDER_UNAVAILABLE!;
  return SOLANA_LENDING_REFUSALS[suffix] ?? (suffix.startsWith('PROVIDER_') ? SOLANA_LENDING_REFUSALS.PROVIDER! : null);
}
/** V2-QA-005: execution paused on this server (the authoritative refusal of a new wallet request); labelled "Execution unavailable". */
export const EXECUTION_PAUSED_MESSAGE = 'Execution is paused on this FloFi server right now, so nothing was signed or sent. Try again later.';
export function simulationError(error: string, kind?: SimulationSource['kind']): string {
  if (error === 'SEQUENCE_BRIDGE_REFUND_UNVERIFIED') return 'The next bridge has incompatible refund terms. The swap is blocked. Check the route and simulate again.';
  if (error === 'SEQUENCE_BRIDGE_UNAVAILABLE') return 'The next bridge has no verified route for this amount. The swap is blocked. Check the route and simulate again.';
  if (error.startsWith('RELAY_BITCOIN_DUST_')) {
    const message = bridgeFailureMessage(error);
    if (message) return message;
  }
  const refusal = kind === 'public' ? stockTradingRefusal(error) : null;
  if (refusal) return refusal;
  // KAN-114: a deposit that repeats another one, or that an automation proposed.
  if (error === 'AUTOMATION_DEPOSIT_ALREADY_MADE') return 'This approval already has its deposit. The next one comes on its date.';
  if (error === 'AUTOMATION_DEPOSIT_NOT_FINAL' || error === 'ECONOMIC_EXISTING_INTENT_OBSERVE_ONLY') return 'An identical earlier request has no final result yet. Check it before making another one.';
  if (error === 'SUPPLY_REPEAT_NEEDS_WALLET_PROOF') return 'Verify this wallet in FloFi to repeat a deposit you already made.';
  if (error === 'AUTOMATION_OCCURRENCE_NOT_OPEN') return 'The time for this proposal has passed. The next one comes on its date.';
  if (/^AUTOMATION_(?:PAUSED|ARCHIVED|EXPIRED|NOT_ACTIVE)$/.test(error)) return 'This automation is not active, so nothing was started.';
  // V2-QA-005: the operator's execution pause (FLOFI_EXECUTION_PAUSED; an invalid value pauses too) refuses the wallet request after a successful
  // simulation and Review. It is said as such — never "Simulation failed" for a run the server recorded as reviewed and authorized.
  if (/^EXECUTION_PAUSE(?:D|_CONFIGURATION_INVALID)$/.test(error)) return EXECUTION_PAUSED_MESSAGE;
  // BUILD-FLOFI-E2E-RELIABILITY-001: FloFi Wallet (Privy) refusals keep their own sentence, as on the Canvas.
  const floFiWallet = /^FLOFI_WALLET_/.test(error) ? floFiWalletMessage(error) : null;
  if (floFiWallet) return floFiWallet;
  // ADR-0010 §4: paying the Solana network fee in USDC/USDT through Pimlico (only offered when the wallet's SOL cannot pay it).
  const kora = /^KORA_/.test(error) || error === 'GAS_MECHANISM_CHANGED_REVIEW_REQUIRED' ? koraMessage(error) : null;
  if (kora) return kora;
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend refusal keeps its protocol-native sentence (before the broad rules).
  const lending = solanaLendingRefusal(error);
  if (lending) return lending;
  // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: a Jupiter Perps refusal keeps its own sentence (before the broad rules).
  const perps = jupiterPerpsRefusal(error);
  if (perps) return perps;
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a position operation's own refusals (Uniswap v3 and Orca), before the broad rules below.
  if (/^(?:UNISWAP|ORCA)_POSITION_NOTHING_TO_COLLECT$/.test(error)) return 'This position has nothing to collect right now, so nothing was simulated or sent.';
  if (/^(?:UNISWAP|ORCA)_POSITION_EMPTY$/.test(error)) return 'This position has no liquidity left to remove, so nothing was simulated or sent.';
  if (/^(?:UNISWAP|ORCA)_POSITION_(?:OWNER_MISMATCH|AUTHORITY_MISMATCH)$/.test(error)) return 'The connected wallet does not own this position (it may have moved), so nothing was simulated or sent. Refresh your positions.';
  if (/^(?:UNISWAP|ORCA)_POSITION_OPERATION_IN_PROGRESS$/.test(error)) return 'Another operation on this position is still being executed or checked. Wait for it to finish; nothing was sent.';
  if (/^(?:UNISWAP|ORCA)_POSITION_OPERATION_ALREADY_CONFIRMED$/.test(error)) return 'This position operation already completed and is never repeated. Refresh your positions before preparing another.';
  if (/^(?:UNISWAP|ORCA)_POSITION_NOT_FOUND$/.test(error)) return 'This position no longer exists on this network, so nothing was simulated or sent. Refresh your positions.';
  if (/^(?:UNISWAP|ORCA)_POSITION_CHOICE_(?:REQUIRED|CHANGED)$/.test(error)) return 'Choose the position operation again from your positions. Nothing was simulated or sent.';
  if (error === 'UNISWAP_AWAITING_CONFIRMATIONS') return 'Included on chain. FloFi records it once the network\'s confirmation depth is reached; nothing will be sent again.';
  // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010): a 0x Gasless swap's own refusals and outcomes (a changed mechanism is worded above).
  if (error === 'TOKEN_GAS_MECHANISM_MISMATCH') return 'How the network fee is paid changed since your Review (your ETH balance moved), so nothing was signed or sent. Review the updated swap.';
  if (/^ZEROX_(?:SIGNER_MISMATCH|SIGNATURE_INVALID|SIGNATURE_REFUSED)$/.test(error)) return 'The signature did not match the reviewed swap, so nothing was submitted. Authorize again with the reviewed wallet.';
  if (/^ZEROX_(?:OWNER_NOT_EOA|SMART_WALLET_NOT_SUPPORTED)$/.test(error)) return 'Paying the network fee in tokens needs a standard wallet account, and this one is a smart account. Add ETH for the network fee instead. Nothing was signed.';
  if (/^ZEROX_(?:TRADE_REVERTED|TRADE_FAILED|TRADE_SIMULATION_FAILED|TRADE_NOT_EXECUTED|MARKET_MAKER_DECLINED|TRADE_REFUSED|APPROVAL_REFUSED|PENDING_TRADE_EXISTS)$/.test(error)) return 'The swap through 0x did not go through, and none of your tokens moved. Simulate again for a fresh quote.';
  if (/^ZEROX_TRADE_ALREADY_CLAIMED$/.test(error)) return 'This signed swap is already handled by another FloFi execution, which keeps tracking it. Simulate again for a fresh, separate swap.';
  if (/^ZEROX_PROVIDER_/.test(error)) return 'The 0x service did not answer, so nothing was signed or submitted. Try again shortly.';
  if (error === 'GASLESS_SIGNATURE_NOT_RECEIVED') return 'Your wallet did not return the signatures, so nothing was submitted. Authorize again when ready.';
  // P0 (2026-11-12): a provider's liquidity and minimum answers before the balance rules (`RELAY_INSUFFICIENT_LIQUIDITY` read "your balance is too
  // low", `RELAY_AMOUNT_TOO_LOW` the generic failure), bridge provider codes only (a lending BORROW_/WITHDRAW_INSUFFICIENT_LIQUIDITY keeps its own
  // wording below). Only refusals before this step was prepared: delivery outcomes such as
  // ROUTER_FILL_BELOW_MINIMUM / UNIVERSAL_DELIVERY_BELOW_MINIMUM are reconciliation results and never match here.
  if (/^(?:BRIDGE_|RELAY_|LIFI_|ACROSS_|MAYAN_|ROUTER_|UNIVERSAL_)?INSUFFICIENT_LIQUIDITY$/.test(error)) return 'The bridge provider does not have enough liquidity for this amount right now, so this step was not simulated or sent. Try a smaller amount or try again later.';
  if (/^(?:BRIDGE_|RELAY_|LIFI_|ACROSS_|MAYAN_|ROUTER_|UNIVERSAL_)?AMOUNT_TOO_LOW$|^(?:BRIDGE_)?BELOW_MINIMUM$/.test(error)) return 'The amount is below the bridge provider’s minimum for this route, so this step was not simulated or sent. Choose a larger amount, then simulate again.';
  // P0 hotfix (FIX 3, 2026-11-13): Relay answers a WETH bridge with a native-ETH order through its own router contracts, which FloFi does not verify.
  if (error === 'RELAY_WRAPPED_NATIVE_INPUT_UNSUPPORTED') return 'FloFi cannot bridge WETH on this route: the bridge provider converts it to native ETH through contracts FloFi does not verify, so this step was not simulated or sent. Bridge ETH (unwrap the WETH first) or USDC instead.';
  // BUILD-NORA-002: the LayerZero OFT's own refusals (canonical BRS only); none is fixed by simulating again unchanged.
  if (error === 'LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED') return 'FloFi cannot send BRS from Solana yet: only Base → Ethereum, Ethereum → Base and Base or Ethereum → Solana are executable. Nothing was simulated or sent.';
  if (/^LAYERZERO_(?:ASSET|ROUTE)_NOT_REGISTERED$/.test(error)) return 'The LayerZero route carries only canonical BRS to BRS between Base, Ethereum and Solana. Choose another provider for this asset or network. Nothing was simulated or sent.';
  if (/^LAYERZERO_AMOUNT_(?:HAS_DUST|OUT_OF_LIMITS)$/.test(error)) return 'This BRS amount cannot be bridged through LayerZero as written (it is outside the token\'s bridge limits or below its precision). Change the amount, then simulate again.';
  if (/^LAYERZERO_(?:OWNER|RECIPIENT)_FROZEN$/.test(error)) return 'The BRS issuer has frozen the sending wallet or the recipient, so FloFi will not bridge: the BRS would be out of reach. Nothing was simulated or sent.';
  // BUILD-NORA-002: the best route is judged on total cost; routes whose costs are in different assets, with no verified price to compare them, are not ranked.
  if (error === 'UNIVERSAL_ROUTES_NOT_COMPARABLE') return 'FloFi found more than one bridge route but cannot tell safely which one costs less: one charges a separate fee in the network\'s native coin, and no verified price is available to compare it with the amount received. Nothing was simulated or sent. Choose a provider for this bridge (for example, LayerZero), then simulate again.';
  if (/^(?:BRIDGE_|RELAY_|LIFI_|ACROSS_|MAYAN_|ROUTER_|UNIVERSAL_)?NO_EXECUTABLE_ROUTE$/.test(error)) return 'No bridge route that FloFi can verify and execute is available for this amount right now, so this step was not simulated or sent. Try again later or change the amount.';
  // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-09): a simulation never waits forever — an unanswered wallet sign-in or quote read becomes this
  // refusal (nothing was signed or sent) and the owner can simply try again.
  // BUILD-FLOFI-PRODUCT-RELIABILITY-003 (P01): the same collected fees opened twice (two tabs): one run sends them.
  if (error === 'UNIVERSAL_COLLECTED_FEES_IN_ANOTHER_RUN') return 'These collected fees are already in another bridge, so nothing was signed here. Follow it in Execution history. To bridge other funds, start a new workflow.';
  if (error === 'UNIVERSAL_WALLET_SIGNIN_TIMEOUT') return 'Your wallet did not answer the sign-in request, so this step was not simulated and nothing was signed or sent. Open your wallet and choose Review to try again.';
  if (error === 'UNIVERSAL_SIMULATION_TIMEOUT') return 'The bridge provider did not answer in time, so this step was not simulated and nothing was signed or sent. Try again in a moment.';
  if (/^ROUTER_(?:UNEXPECTED_CONTRACT|CONTRACT_CODE_MISSING|DEPLOYMENT_MISMATCH|SIMULATION_)/.test(error) ||
      /^UNIVERSAL_(?:PROVIDER_|INSUFFICIENT_|UNEXPECTED_CONTRACT$|SERVICE_UNAVAILABLE$|OPERATION_FAILED$|SIMULATION_)/.test(error) ||
      kind === 'universal' && /^(?:RELAY|MAYAN|LIFI|ACROSS)_/.test(error) && error !== 'RELAY_NO_ROUTE') {
    const explanation = bridgeFailureMessage(error);
    if (explanation) return explanation;
  }
  if (error === 'JUPITER_QUOTE_TIMEOUT') return 'Jupiter did not answer in time. Simulate again in a moment.';
  if (error === 'JUPITER_RATE_LIMITED') return 'Jupiter is limiting requests. Wait a moment and simulate again.';
  // CG-005: a token named by its exact mint is read from the chain before any route is used; each refusal says what the chain or Jupiter said.
  if (error === 'JUPITER_NO_ROUTE') return 'Jupiter has no route for this token pair and amount right now, so nothing was simulated or sent. Try another amount, or try again later.';
  if (error === 'SOLANA_TOKEN_PROGRAM_UNSUPPORTED') return 'This token uses the Token-2022 program. FloFi\'s Jupiter swap verifies classic SPL tokens only, so nothing was simulated or sent.';
  if (error === 'SOLANA_MINT_NOT_FOUND') return 'No token exists on Solana at this mint address, so nothing was simulated or sent. Check the mint.';
  if (error === 'SOLANA_MINT_INVALID') return 'This address is not a token mint FloFi can verify on Solana, so nothing was simulated or sent.';
  if (error === 'SOLANA_MINT_DECIMALS_MISMATCH') return 'This token\'s decimals on Solana differ from the ones in this workflow, so nothing was simulated or sent. Prepare the swap again.';
  if (/^(?:JUPITER|DEVNET_SWAP)_SWAP_FAILED$/.test(error)) return 'The swap failed on chain. Only the network fee was charged.';
  if (error === 'JUPITER_WRAPPED_SOL_ACCOUNT_PRESENT') return 'Your wallet holds a wrapped SOL account. Unwrap it in your wallet before swapping SOL.';
  if (/^JUPITER_(?:SLIPPAGE_MISMATCH|MINIMUM_OUTPUT_INVALID|TRANSACTION_VERSION_UNSUPPORTED)$/.test(error)) return 'The provider response could not be verified. Try another route or try again later.';
  // An Aave reserve short of liquidity (or collateral) is not the owner's balance: it keeps the lending sentence, before the balance rule.
  if (/^(?:BORROW|WITHDRAW)_INSUFFICIENT_LIQUIDITY$|LIQUIDITY_(?:UNAVAILABLE|INSUFFICIENT)|INSUFFICIENT_COLLATERAL/i.test(error)) return 'The available collateral or liquidity cannot support this action.';
  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident B): a single owner-wallet swap pays its network fee in the network's own ETH. FloFi's USDC fee
  // payment (Circle Paymaster) runs only inside multi-step workflow runs from an eligible smart account today, so it is not offered here: the
  // owner is told the real limitation instead of a bare "add funds".
  if (error === 'INSUFFICIENT_GAS_FUNDS') return SINGLE_SWAP_NATIVE_FEE_MESSAGE;
  // PR #254 follow-up: a liquidity step short of WETH (wrapped ETH, a token) is not short of ETH for the network fee, which the rule below read
  // into "WETH". FloFi never wraps ETH, swaps or bridges on the owner's behalf to cover it.
  if (error === 'UNISWAP_INSUFFICIENT_WETH') return LIQUIDITY_WETH_SHORTFALL_MESSAGE;
  if (/INSUFFICIENT.*(ETH|SOL|NATIVE|GAS)|INSUFFICIENT_GAS/i.test(error)) return 'Add funds for the network fee, then simulate again.';
  if (/INSUFFICIENT|BALANCE_TOO_LOW|exceeds.*balance/i.test(error))
    return 'Your available balance is too low for this workflow. Reduce the amount to what this wallet holds, or add funds, then simulate again.';
  if (/HEALTH_FACTOR|UNSAFE_HEALTH|UNSAFE_POSITION/i.test(error)) return 'This action would leave the lending position below its required safety limit.';
  // P0 hotfix (execution continuity): the approval is confirmed but its allowance read-back is not in yet; the swap's fresh Review waits for it.
  if (error === 'APPROVAL_NOT_RECONCILED') return 'The approval is confirmed. FloFi is still reading its allowance on the network before preparing the swap. Nothing new was sent; try again in a moment.';
  // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: a refusal at the execution boundary names what happened instead of the generic fallback below.
  if (/SUBMISSION_UNKNOWN|SUBMISSION_RESULT_UNKNOWN|OBSERVE_EXISTING|DEPOSIT_MAY_EXIST|RELAYED_EXECUTION_PENDING/i.test(error)) return 'Your wallet may already have sent this request. FloFi never sends it again; it keeps checking the network for its result.';
  // P02: a request closed by its own record before anything was sent (its submit never arrived), never a failed simulation.
  if (/_WALLET_NOT_SUBMITTED$/.test(error)) return 'This request was closed before it reached the network, so nothing was sent. Simulate again to continue.';
  if (/ROUTE_REVALIDATION_UNAVAILABLE/i.test(error)) return 'FloFi could not re-check the route with the provider just before your wallet request, so nothing was sent. Try again in a moment.';
  // BUILD-FLOFI-MAINNET-EXEC-002: the run was re-quoted in place after the quote or fee moved; the fresh Review waits for a new authorization.
  if (/_REQUOTED_REVIEW_REQUIRED$/.test(error)) return 'The quote moved after your Review, so nothing was sent. FloFi got a fresh quote for the same workflow: check what changed and authorize again.';
  // BUILD-FLOFI-MAINNET-EXEC-002: the network fee now exceeds the maximum the owner authorized (the reviewed request was not sent).
  if (/FEES_CHANGED/i.test(error)) return 'The network fee rose above the maximum in your Review, so nothing was sent. Get a fresh quote and review it again.';
  if (/ROUTE_CHANGED|QUOTE_CHANGED|REQUOTE|STATE_CHANGED|GAS_CHANGED|REVIEW_CHANGED|STOCK_MULTIPLIER_CHANGED/i.test(error)) return 'The provider quote or the on-chain state changed after your Review, so nothing was sent. Get a fresh quote and review it again.';
  // BUILD-FLOFI-E2E-RELIABILITY-001: the swap engine's own refusals at the execution boundary (they reached the owner as the generic fallback).
  if (/RECONCILIATION_MISMATCH|DIVERGENT/i.test(error)) return 'The observed on-chain result does not match the reviewed bounds, so FloFi stopped and keeps this run for review. Nothing is retried automatically.';
  if (/WALLET_AUTHORIZATION_REJECTED/i.test(error)) return 'You declined this request in your wallet, so it was not signed or sent. Earlier confirmed requests stay recorded.';
  if (/WALLET_NOT_FOUND|WALLET_CONNECTION_REJECTED/i.test(error)) return 'Connect the wallet that will sign this workflow, then simulate again.';
  if (/OWNER_REVIEW_MISMATCH/i.test(error)) return 'The connected wallet is not the wallet this Review was prepared for, so nothing was sent. Reconnect that wallet, or simulate again with this one.';
  if (/HANDOFF_NOT_AUTHORIZED/i.test(error)) return 'The reviewed request was no longer authorized when FloFi was about to open your wallet, so nothing was sent. Review it again.';
  // EXEC-01: an expired liquidity Review is refreshed in place (the run and its confirmed steps are kept), not a new simulation from scratch.
  if (error === 'UNISWAP_REVIEW_EXPIRED') return REVIEW_EXPIRED_REFRESH;
  if (/_ATTEMPT_LIMIT_SIMULATE_AGAIN$/.test(error)) return 'This run reached its limit of wallet attempts, so nothing more was sent. Simulate again to start a fresh run of the same workflow.';
  // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: a wallet-side disagreement is worded as what it is (a lagging wallet view, a pending wallet transaction,
  // or two different counts); only FloFi's own chain reads (NONCE_CHANGED) say another transaction took the slot.
  const walletNonce = walletNonceMessage(error);
  if (walletNonce) return walletNonce;
  if (error === 'UNIVERSAL_ATTEMPT_LIMIT_SIMULATE_AGAIN') return 'This run reached its limit of wallet attempts, so nothing more was sent. Simulate again to start a fresh run of the same workflow.';
  if (/NONCE_MISMATCH|NONCE_CHANGED/i.test(error)) return 'Another transaction from this wallet took the next transaction slot (nonce), so nothing was sent. Review it again.';
  if (/SEMANTIC_REVISION_CHANGED|SEMANTIC_EDIT|TRANSACTION_ARTIFACT_CHANGED/i.test(error)) return 'The workflow or its reviewed transaction changed before your wallet was asked, so nothing was sent. Review it again.';
  if (/WALLET_PROVIDER_CHANGED|WALLET_CHANGED/i.test(error)) return 'Your wallet connection changed, so nothing was sent. Reconnect the reviewed wallet and review again.';
  if (/WALLET_UNAUTHORIZED/i.test(error)) return 'Your wallet did not authorize FloFi for this account. Reconnect the wallet, then try again.';
  if (/WALLET_METHOD_UNSUPPORTED/i.test(error)) return 'This wallet cannot send this kind of request. Use another wallet, then try again.';
  // A chain head that lagged or reorganised is the network's answer, not an expired result.
  // BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: a wallet sign-in session that ended (before the broad "expired" rule below, which would call it
  // an expired result). Anchored: an account or Privy session is not a wallet sign-in.
  if (/^(?:WALLET_SESSION_(?:REQUIRED|EXPIRED|INVALID)|SIWE_SESSION_EXPIRED)$/.test(error)) return SIGN_IN_ENDED_MESSAGE;
  if (error === 'WALLET_SESSION_UNREADABLE') return SIGN_IN_UNREAD_MESSAGE;
  if (/STALE_(?:CHAIN|SOURCE)_HEAD|QUOTE_BLOCK_REORG/i.test(error)) return 'The network did not answer FloFi\'s reads, so nothing was simulated or sent. This is not a liquidity problem; try again shortly.';
  if (/EXPIRED|STALE|quote.*expired/i.test(error)) return 'This result has expired. Refresh the simulation before continuing.';
  // Issue #149 (quoter): a read the network never answered is not a missing pool, and a missing pool is not an outage.
  if (/PUBLIC_RPC_UNAVAILABLE|RPC_HISTORY_UNAVAILABLE/i.test(error)) return 'The network did not answer FloFi\'s reads, so nothing was simulated or sent. This is not a liquidity problem; try again shortly.';
  if (/POOL_UNUSABLE|NO_LIQUID_POOL/i.test(error)) return 'No pool for this pair has usable liquidity for this amount right now, so nothing was simulated or sent. Try a smaller amount or another pair.';
  if (/SERVICE_UNAVAILABLE|STORAGE_NOT_CONFIGURED|RPC_(?:ERROR|RATE_LIMITED|UNAVAILABLE)|_OFF$|_RATE_LIMITED$/i.test(error)) return 'Simulation is currently unavailable. Try again before continuing.';
  // BUILD-SOLANA-TRANSFER-UX-001: specific meanings before the broad route and fallback messages (nothing here echoes provider text).
  // BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001 (incident 2026-11, an EVM → Solana bridge with MetaMask connected): the RECEIVING wallet of a
  // bridge is not the signing wallet. Its refusals say what is missing on the destination network, before the generic "_WALLET_REQUIRED"
  // rule below (which read "Connect the wallet that will sign", a request the owner whose source wallet was connected could never satisfy).
  const destination = destinationWalletMessage(error);
  if (destination) return destination;
  if (/WALLET_SELECTION_REQUIRED|_WALLET_REQUIRED$|WALLET_NOT_CONNECTED|OWNER_REQUIRED|WALLET_PROOF_REQUIRED/i.test(error)) return 'Connect the wallet that will sign this workflow, then simulate again.';
  // P07 (BUILD-FLOFI-PRODUCT-FIX-010): a valid address that ETH is not sent to says why, never "check the address".
  if (/RECIPIENT_NOT_EOA/i.test(error)) return 'This address is a contract, not a wallet. FloFi sends ETH only to wallets on this network. Use another address.';
  if (/RECIPIENT_DELEGATION_UNVERIFIED/i.test(error)) return 'This address is a smart account (EIP-7702) whose code FloFi has not reviewed, so ETH is not sent to it. Use another address.';
  if (/RECIPIENT_CODE_CHANGED/i.test(error)) return 'The destination address changed after this review. Nothing was sent. Simulate again.';
  if (/RECIPIENT_(?:REQUIRED|INVALID|NOT_WALLET|IS_TOKEN_ACCOUNT|IS_PROGRAM|OFF_CURVE|IS_SENDER|UNSUPPORTED)/i.test(error)) return 'Check the destination address. It must be a valid wallet address on this network, not a token or program account.';
  if (/EXTENSION/i.test(error)) return 'This token uses a token feature FloFi cannot verify safely. Nothing was simulated or sent.';
  if (/MINT_(?:MISMATCH|NOT_FOUND|INVALID)|DECIMALS_MISMATCH|TOKEN_(?:METADATA|IDENTITY|PROGRAM)_MISMATCH|ASSET_IDENTITY|TOKEN_ACCOUNT_(?:MISMATCH|FROZEN)/i.test(error)) return 'The token details do not match what is on the network. Check the token on the Canvas and simulate again.';
  if (/AMOUNT_(?:TOO_SMALL|OUT_OF_RANGE|INVALID|BELOW_RENT)|BELOW_RENT_EXEMPT/i.test(error)) return 'Check the amount. It is outside what this network or token accepts.';
  if (/PARTIAL_DEBT_REQUIRED|NO_DEBT|DEBT_TOO_LOW/i.test(error)) return 'Your current debt is lower than this repayment. Reduce the amount and simulate again.';
  // HOTFIX-WORKFLOW-CONCURRENCY-001: no wallet-wide block remains; these refusals concern one transaction identity only.
  if (/DUPLICATE_TRANSACTION/i.test(error)) return 'This exact transaction is already handled by another FloFi execution, which keeps tracking it. Simulate again for a fresh, separate transaction.';
  // The swap refuses a new simulation while that transaction is open, so its text never asks for one.
  if (kind === 'public' && error === 'ATTEMPT_ALREADY_ACTIVE') return 'A transaction is already in progress. Check its result before trying again.';
  if (/EXISTING_ATTEMPT|ATTEMPT_ACTIVE|ATTEMPT_ALREADY_ACTIVE|ALREADY_ATTEMPTED/i.test(error)) return 'This execution already has a transaction, and FloFi keeps tracking it; it is never sent twice. Simulate again to start a separate execution.';
  if (/NONCE_IN_USE|NONCE_ALREADY_RESERVED/i.test(error)) return 'An earlier request from this wallet is still waiting in your wallet, or its result is still being checked, and it holds the next transaction slot (nonce). Confirm or reject it in your wallet; FloFi keeps tracking it. Then simulate again.';
  if (/DEPOSIT_IDENTITY_IN_FLIGHT/i.test(error)) return 'This exact deposit (the same quote) is already handled by another FloFi execution, which keeps tracking it. Get a new route for a separate deposit.';
  // BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001: account-specific owner refusals. MetaMask Smart Accounts (EIP-7702, reviewed delegate) swap normally.
  if (/OWNER_DELEGATION_UNVERIFIED/i.test(error)) return 'This account is upgraded to a smart account (EIP-7702) whose code FloFi has not verified, and that code could act on funds this workflow sends to it. Use a standard account or a MetaMask Smart Account. Nothing was simulated or sent.';
  // BUILD-FLOFI-7702-TRANSFER-001: MetaMask Smart Accounts transfer normally; only contract wallets (and unverified delegates, above) are refused.
  if (/TRANSFER_OWNER_NOT_EOA/i.test(error)) return 'This address is a smart contract wallet (for example a Safe), so it cannot send this transfer itself. Use a standard account or a MetaMask Smart Account. Nothing was simulated or sent.';
  if (/TRANSFER_SMART_ACCOUNT_NETWORK_UNSUPPORTED/i.test(error)) return 'MetaMask Smart Accounts can send transfers on supported mainnets. This test network does not support them; use a standard account here. Nothing was simulated or sent.';
  if (/TRANSFER_OWNER_ACCOUNT_CHANGED_REVIEW_REQUIRED/i.test(error)) return 'This wallet\'s account type changed since your Review (for example it was upgraded to a MetaMask Smart Account, or that upgrade was removed), so nothing was sent. Simulate and review again.';
  if (/OWNER_NOT_EOA/i.test(error)) return 'This address is a smart contract wallet (for example a Safe), so it cannot sign this transaction itself. Use a standard account or a MetaMask Smart Account. Nothing was simulated or sent.';
  if (/EXECUTION_NOT_ENABLED|NETWORK_UNAVAILABLE|NETWORK_UNSUPPORTED|PROFILE_UNSUPPORTED|_NOT_ENABLED$/i.test(error)) return 'This action is not available on this FloFi server right now. Nothing was simulated or sent.';
  // BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: a provider FloFi can quote but not execute is a route limitation, never a wallet problem.
  if (/^ACROSS_EXECUTES_ON_CERTIFIED_ROUTER(?:_PAIRS_ONLY)?$/.test(error))
    return 'Across runs through FloFi\'s certified Router bridge for its own supported pairs, not through this bridge. Choose Automatic routing, then simulate again. Nothing was signed or sent.';
  if (/^(?:LIFI_BRIDGE_VERIFIER_NOT_IMPLEMENTED|MAYAN_ROUTE_NOT_EXECUTABLE)$/.test(error))
    return 'The selected bridge provider is shown for comparison only: FloFi cannot verify and execute its route yet. Choose Automatic routing, then simulate again. Nothing was signed or sent.';
  // BTC-NATIVE-001: the route provider's own live answer (e.g. native SOL → BTC while Relay disables it): availability is read live, never hard-coded.
  if (/^RELAY_NO_ROUTE$/.test(error)) return 'The route provider does not offer this route for these networks and assets right now. Nothing was simulated or sent. Choose another asset or network, or try again later.';
  if (/NO_ROUTE|ROUTE_UNAVAILABLE|ROUTE_REFUSED|UNSUPPORTED/i.test(error)) return 'A route is not available for this workflow. Check its tokens and networks on the Canvas.';
  if (/APPROVAL|ALLOWANCE/i.test(error)) return 'The required token approval could not be verified. Simulate again before continuing.';
  if (/CAPACITY_EXCEEDED|INSUFFICIENT_COLLATERAL|NO_COLLATERAL|BORROW_CAPACITY|COLLATERAL_REQUIRED|RESERVE_(PAUSED|INACTIVE|FROZEN|UNAVAILABLE)|LIQUIDITY_(UNAVAILABLE|INSUFFICIENT)|INSUFFICIENT_LIQUIDITY/i.test(error)) return 'The available collateral or liquidity cannot support this action.';
  // BUILD-FLOFI-UNIFIED-WALLET-RESOLUTION-P0-001: a wallet on another network is asked to switch networks, not to reconnect.
  if (/WRONG_CHAIN|WRONG_CLUSTER/i.test(error)) return 'Your wallet is on another network than this step\'s source network. Switch your wallet to the source network, then try again. Nothing was signed or sent.';
  if (/WRONG_WALLET|WRONG_OWNER|WALLET_MISMATCH/i.test(error)) return 'Reconnect the wallet used for this workflow and simulate again.';
  if (/REJECTED|CANCELLED|USER_REFUSAL/i.test(error)) return 'The wallet request was cancelled. Try again when ready.';
  if (/SIMULATION_FAILED|SIMULATION_UNEXPECTED|SIMULATED_[A-Z_]*MISMATCH|SIMULATED_[A-Z_]*BELOW|SIMULATION_INVALID/i.test(error)) return 'The network rejected this transaction in simulation, so nothing was sent. Check the amounts and your balances, then simulate again.';
  return 'FloFi could not complete this simulation, and nothing was sent. Check the workflow on the Canvas, then simulate again.';
}
/** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a Uniswap position-management run (collect, withdrawal, exit, close), never a mint. */
export const isUniswapPositionRecord = (record: unknown): record is UniswapPositionRecord =>
  Boolean(record && typeof record === 'object' && (record as { format?: unknown }).format === 'flofi.uniswap-position-run.v1');
/** BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the position operation's words live with the Editor's position summary (one source for every stage). */
export { liquidityPositionActionLabel, liquidityPositionOperationPhrase } from './liquidity-position-summary';
/**
 * B: the short Review rows of a liquidity operation (Uniswap V3 or Orca). Amount fields stay exact here and are marked with their display rounding:
 * an estimate is shown approximately, a guaranteed minimum rounded down. `expected` null: only a lower bound exists (a collection).
 */
function liquiditySummary(s: { phrase: string; pool: string; position: string; expected: string | null; minimum: string | null; slippageBps: number | null;
  recipient: string; owner: string; /** Null for a protocol whose position is no NFT. */ nft: string | null }): SimulationLine[] {
  // "Your wallet" only when the reviewed recipient IS the owner; any other recipient is shown in full (frontend-ux review).
  const own = s.recipient.toLowerCase() === s.owner.toLowerCase();
  return [
    { label: 'Operation', value: s.phrase }, { label: 'Pool', value: s.pool }, { label: 'Position', value: s.position },
    ...s.expected !== null ? [{ label: 'You receive (estimated)', value: s.expected, amount: 'nearest' as const }] : [],
    ...s.minimum !== null ? [{ label: s.expected !== null ? 'Minimum you receive' : 'You receive, at least', value: s.minimum, amount: 'down' as const }] : [],
    ...s.slippageBps !== null ? [{ label: 'Slippage', value: percentOfBps(s.slippageBps) }] : [],
    { label: 'Recipient', value: own ? `Your wallet · ${s.recipient.length > 16 ? `${s.recipient.slice(0, 6)}…${s.recipient.slice(-4)}` : s.recipient}` : s.recipient },
    ...s.nft === null ? [] : [{ label: 'Position NFT', value: s.nft }], { label: 'Wallet requests', value: '1' },
  ];
}
const rangeStateLabel: Readonly<Record<string, string>> = { IN_RANGE: 'In range', BELOW_RANGE: 'Out of range (below)', ABOVE_RANGE: 'Out of range (above)' };
/**
 * The Review of one Uniswap position operation. `summary`: the short Review (operation, protocol · network · pool, position, estimate, the enforced
 * minimum, slippage, recipient, NFT, wallet requests). `details` (Technical details): protocol, network, position, pool and fee tier, range and
 * state, liquidity removed and remaining, expected principal and the enforced minimums with the slippage, the collected amount as a LOWER BOUND,
 * the owed tokens and fees, tokens returned as the pool's own tokens, deadline and contract. Warnings: material ones visible, explanations technical.
 */
export function uniswapPositionReviewLines(q: UniswapPositionReview): { action: string; input: string; pair: string; result: string | null; resultLabel: string;
  minimum: string | null; details: SimulationLine[]; summary: SimulationLine[]; warnings: { severity: SimulationWarning['severity']; message: string; technical?: true }[] } {
  const amount = (units: string, token: { decimals: number; symbol: string }) => simulationAmount(units, token.decimals, token.symbol) ?? '—';
  const pair = (a: string, b: string) => `${amount(a, q.token0)} + ${amount(b, q.token1)}`;
  const removing = q.liquidityToRemove !== '0', fee = `${(q.pool.fee / 10_000).toString()}%`;
  const share = q.operation === 'EXIT' ? '100%' : q.operation === 'DECREASE' && q.partBps !== null ? percentOfBps(q.partBps) : null;
  const details: SimulationLine[] = [
    { label: 'Operation', value: liquidityPositionOperationPhrase('UNISWAP_V3', q.operation, q.close) },
    { label: 'Protocol', value: 'Uniswap V3' }, { label: 'Network', value: q.network },
    { label: 'Position', value: `#${q.position.tokenId}` },
    { label: 'Pool', value: `${q.token0.symbol}/${q.token1.symbol} · ${fee}` },
    { label: 'Price range', value: `${q.position.lowerPrice}–${q.position.upperPrice} ${q.token0.symbol} per ${q.token1.symbol}` },
    { label: 'Range state', value: rangeStateLabel[q.position.state] ?? q.position.state },
    { label: 'Current price', value: `${q.pool.price} ${q.token0.symbol} per ${q.token1.symbol}` },
    ...removing ? [{ label: 'Liquidity removed', value: `${q.liquidityToRemove} of ${q.position.liquidity}${share ? ` (${share})` : ''}` },
      { label: 'Liquidity remaining', value: q.liquidityAfter }] : [{ label: 'Liquidity', value: `${q.position.liquidity} (unchanged)` }],
    ...removing ? [{ label: 'Expected principal returned', value: pair(q.expected.principal0, q.expected.principal1) },
      { label: 'Minimum principal (enforced)', value: `${pair(q.minimums.amount0Min, q.minimums.amount1Min)} · ${formatBps(q.slippageBps)}` }] : [],
    { label: 'Owed tokens and fees', value: `≥ ${pair(q.expected.owedAndFees0, q.expected.owedAndFees1)}` },
    // A floor only where it is one: for a withdrawal or exit, the chain enforces the principal minimums (the price may move within slippage until
    // inclusion) plus owed tokens and fees (which only grow); the simulated total is shown apart as expected (flofi-liquidity P2-1).
    ...removing ? [{ label: 'Collected (expected)', value: pair(q.expected.collect0, q.expected.collect1) },
      { label: 'Collected, at least', value: pair((BigInt(q.minimums.amount0Min) + BigInt(q.expected.owedAndFees0)).toString(),
        (BigInt(q.minimums.amount1Min) + BigInt(q.expected.owedAndFees1)).toString()) }]
      : [{ label: 'Collected, at least', value: pair(q.expected.collect0, q.expected.collect1) }],
    // Word-free, so no generic translation template is needed (one would half-translate unrelated English lines; flofi-frontend-ux review P3-5).
    { label: 'Tokens returned', value: `${q.token0.symbol} + ${q.token1.symbol} → ${q.recipient}` },
    { label: 'Position NFT', value: q.close ? 'Burned (closed)' : 'Stays in your wallet' },
    { label: 'Deadline', value: q.deadline === null ? 'None (collect only)' : new Date(Number(q.deadline) * 1000).toISOString() },
    { label: 'Wallet requests', value: '1' },
    { label: 'Position Manager', value: q.contracts.positionManager },
  ];
  // B: the operation itself is the summary's first row (no repeated banner); explanations of how the figures are built are Technical details.
  // What changes the meaning of the authorization stays visible: an irreversible close, an out-of-range position, real funds.
  const warnings: { severity: SimulationWarning['severity']; message: string; technical?: true }[] = [
    // A withdrawal shows an expected total and its floor apart: only "Collected, at least" is a lower bound (flofi-frontend-ux review P3-1).
    removing ? { severity: 'info', message: '"Collected, at least" adds the principal minimum the chain enforces to the owed tokens and fees read now; "Collected (expected)" can come in lower within your slippage limit. Fees accrued until execution are also collected.', technical: true }
      : { severity: 'info', message: 'The collected amount is a lower bound: you receive at least the amount shown; fees accrued until execution are also collected.', technical: true },
    { severity: 'info', message: 'Owed tokens and fees can include principal withdrawn earlier and not collected; they are not only trading fees.', technical: true },
    { severity: 'info', message: 'Tokens are returned to your wallet as the pool\'s own tokens; nothing is swapped or unwrapped.', technical: true },
    ...removing ? [{ severity: 'info' as const, message: 'The withdrawal reverts on chain if the principal returned is below the enforced minimum (your slippage limit).', technical: true as const }] : [],
    ...q.close ? [{ severity: 'attention' as const, message: 'Closing burns the position NFT. This cannot be undone.' }] : [],
    ...q.position.state !== 'IN_RANGE' ? [{ severity: 'info' as const, message: 'The position is out of range: it earns no fees until the price returns to its range.' }] : [],
    { severity: 'attention', message: 'This uses real funds. One wallet request to the Uniswap Position Manager; FloFi never signs or sends.' },
  ];
  // The short Review's minimum is only what the chain enforces (the principal minimum of decreaseLiquidity, flofi-liquidity review): owed tokens and
  // fees read now are expected on top but not enforced on chain, so they are in the estimate, never in the guaranteed floor. A collection has no
  // on-chain floor: its row is "You receive, at least" the owed amount read now (checked again before the wallet is asked).
  const atLeast = removing ? pair(q.minimums.amount0Min, q.minimums.amount1Min) : pair(q.expected.collect0, q.expected.collect1);
  const summary = liquiditySummary({ phrase: liquidityPositionOperationPhrase('UNISWAP_V3', q.operation, q.close),
    pool: `Uniswap V3 · ${q.network} · ${q.token0.symbol}/${q.token1.symbol} · ${fee}`, position: `#${q.position.tokenId}${share ? ` · ${share}` : ''}`,
    expected: removing ? pair(q.expected.collect0, q.expected.collect1) : null, minimum: atLeast, slippageBps: removing ? q.slippageBps : null, recipient: q.recipient, owner: q.owner,
    nft: q.close ? 'Burned (closed)' : 'Stays in your wallet' });
  return { summary, action: liquidityPositionActionLabel(q.operation, q.close), input: share ? `${share} · #${q.position.tokenId}` : `#${q.position.tokenId}`,
    pair: `${q.token0.symbol}/${q.token1.symbol} · ${fee}`, result: removing ? pair(q.expected.principal0, q.expected.principal1) : `≥ ${pair(q.expected.collect0, q.expected.collect1)}`,
    resultLabel: removing ? 'Expected principal returned' : 'Collected, at least', minimum: removing ? pair(q.minimums.amount0Min, q.minimums.amount1Min) : null, details, warnings };
}
const formatBps = (value: number) => `${percentOfBps(value)} slippage`;
const iso = (value: string) => Date.parse(value);
const seconds = (value: string | number) => Number(value) * 1000;
const live = (provenance: string) => ['PUBLIC_MAINNET', 'PUBLIC_TESTNET', 'PUBLIC_DEVNET', 'FORK_REPRODUCED', 'LIVE_READ_ONLY'].includes(provenance);
const decimals = (symbol: string) => symbol === 'USDC' ? 6 : 18;
const solanaSymbol = (symbol: string, cluster: string) => cluster === 'devnet' && symbol === 'USDC' ? 'devUSDC' : symbol;
const routeNetwork = (chain: string) => networkIdentity(chain)?.name ?? shellChainLabel(chain);

/** The Simulate panel's line while a runtime's availability has not answered yet (unknown, not "not available"). */
export const SIMULATION_AVAILABILITY_CHECKING = 'Checking whether simulation is available on this network…';
/** The chain a result is about: the one its own review names, or the only one the workflow runs on. */
function chainOfResult(workflow: Workflow, source?: SimulationSource): string | null {
  const state = (source?.state ?? {}) as { readonly record?: { readonly review?: { readonly chain?: unknown; readonly route?: { readonly sourceChain?: unknown } } } | null; readonly run?: { readonly quote?: { readonly chainId?: unknown } } | null };
  const named = state.record?.review?.chain ?? state.record?.review?.route?.sourceChain ?? state.run?.quote?.chainId;
  if (typeof named === 'string') return named.includes(':') ? named : `eip155:${named}`;
  if (typeof named === 'number') return `eip155:${named}`;
  const chains = new Set(workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).map(node => node.chainId));
  return chains.size === 1 ? [...chains][0]! : null;
}
/** What a simulation shows, in the coin of its network: the texts are written for ether, and a network that pays in another coin says its own. */
export function projectSimulation(workflow: Workflow, context: ReviewContext, source?: SimulationSource, now = Date.now()): SimulationPresentation {
  const view = projectInEther(workflow, context, source, now), chain = chainOfResult(workflow, source);
  if (inCoinOf(chain, 'ETH') === 'ETH') return view;
  return { ...view, message: inCoinOf(chain, view.message), warnings: view.warnings.map(warning => ({ ...warning, message: inCoinOf(chain, warning.message) })),
    fees: view.fees.map(fee => ({ ...fee, ...fee.note === undefined ? {} : { note: inCoinOf(chain, fee.note) } })), steps: view.steps.map(step => step.provider === 'WETH9' ? { ...step, provider: inCoinOf(chain, step.provider) } : step) };
}
function projectInEther(workflow: Workflow, context: ReviewContext, source?: SimulationSource, now = Date.now()): SimulationPresentation {
  const steps: SimulationStep[] = composerActions(workflow).map((node, index) => {
    const card = composerSummary(workflow, node, context);
    const constraint = node.userConstraints.find(c => c.kind === 'MAXIMUM_SLIPPAGE_BPS');
    return { id: node.nodeId, number: index + 1, action: card.action,
      input: card.amount === 'Amount not available' ? '—' : card.amount, networks: card.chain.split(' → ').filter(name => !/^(eip155:|solana:|mock:)/.test(name) && !/mock/i.test(name)), pair: card.bridgePair ?? card.detail ?? null,
      result: null, resultLabel: 'Expected output', provider: null, minimum: null,
      configuredSlippage: constraint?.kind === 'MAXIMUM_SLIPPAGE_BPS' ? bps(constraint.maximumBps) : null,
      slippage: null, priceImpact: null, details: [] };
  });
  const view: SimulationPresentation = { status: 'attention', message: 'Run a simulation to see the expected result.', expiresAt: null, steps, fees: [], warnings: [] };
  if (!source) return view;
  const warn = (severity: SimulationWarning['severity'], message: string, technical = false) => view.warnings.push({ severity, message, ...technical ? { technical: true as const } : {} });
  const stop = (message: string) => { view.status = 'blocked'; view.message = message; warn('blocking', message); return view; };
  if (source.state.busy) { view.message = 'Updating the simulation…'; return view; }
  if (source.kind === 'solana-swap' && source.state.record?.attempt?.state === 'REVERTED' &&
      /^(?:JUPITER|DEVNET_SWAP)_SWAP_FAILED$/.test(source.state.record.error ?? '')) return stop(simulationError(source.state.record.error!));
  // KAN-143: the provider did not answer the re-check made just before the wallet. The accepted quote is untouched and nothing was sent, so it stays on screen with
  // its amounts, fees and validity, and can be tried again; the checks below still decide whether it is this workflow's and still in time.
  // Of the requests made so far only two kinds leave nothing open: one proven unsent under an earlier Review, and a confirmed approval or unwrap.
  const held = source.kind === 'universal' && source.state.error === 'UNIVERSAL_ROUTE_REVALIDATION_UNAVAILABLE' ? source.state.record : null;
  const unchecked = Boolean(held && held.phase === 'AUTHORIZED' && held.authorization === held.review.commitment && held.attempts.every(a => !a.transactionHash && a.state === 'CANCELLED'
    && a.reviewCommitment !== held.review.commitment || a.step !== 'DEPOSIT' && a.state === 'CONFIRMED' && a.reconciled));
  if (source.state.error && !unchecked) return stop(simulationError(source.state.error, source.kind));
  if (unchecked) warn('attention', simulationError(source.state.error!, source.kind));
  // BUILD-FLOFI-MAINNET-EXEC-002 (review P1): a bridge re-quoted in place after a refusal shows its fresh, authorizable Review — with why the earlier
  // one could not run (visible, never technical) — instead of blocking it.
  const requoted = 'requoted' in source.state ? (source.state as { readonly requoted?: { readonly code: string } | null }).requoted : null;
  if (requoted) warn('attention', requotedMessage(requoted.code));
  if ('retired' in source.state && source.state.retired) return stop('The workflow or wallet has changed. Simulate again before continuing.');
  if ('recoveryOnly' in source.state && source.state.recoveryOnly) return stop('A previous run needs attention before a new simulation can proceed.');
  // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001 (post-merge red on main 0ea35d5): until a runtime's availability has answered it is unknown, never "not
  // available" (the chat already waits for it, `runtimeChecking`). Presenting it as a blocker made the Simulate panel switch from its blocker layout
  // to its normal layout once the answer arrived; the Simulate control stays closed meanwhile (`simulationDisabled`), so nothing can run early.
  // Only while nothing is recorded yet: a recovered run or record (a prepared Review) keeps the old stop, so its binding, verdict and expiry
  // checks below can never be skipped while availability is still unknown (flofi-security review).
  const recorded = ('record' in source.state && Boolean(source.state.record)) || ('run' in source.state && Boolean(source.state.run));
  if (steps.length && !recorded && 'availabilityKnown' in source.state && source.state.availabilityKnown === false) {
    view.message = SIMULATION_AVAILABILITY_CHECKING; return view;
  }
  if (steps.length && (('available' in source.state && source.state.available === false) ||
    ('info' in source.state && source.state.info?.available === false))) return stop('Simulation is not available for this workflow on the current network.');
  if ('record' in source.state && source.state.record) {
    const record = source.state.record;
    if ('verdict' in record && ['DIVERGENT', 'FAILED', 'INCONCLUSIVE', 'NOT_EXECUTED', 'REFUNDED'].includes(record.verdict)) return stop('The previous result cannot be used to continue. Simulate again before continuing.');
    if ('status' in record && ['FAILED', 'RECOVERY_REQUIRED', 'PAUSED', 'PARTIALLY_COMPLETED'].includes(record.status)) return stop('The previous run needs attention before continuing.');
  }
  if (source.kind === 'unavailable') return view;
  const same = (saved: SemanticWorkflow) => {
    try { return hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(saved))) ===
      hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))); }
    catch { return false; }
  };
  const boundHash = (hash: string, revision: number) => {
    try { return revision === workflow.revision && hash === hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))); }
    catch { return false; }
  };
  const guard = (bound: boolean, provenance: string, expiry: number, error?: string | null, chainTime = false): boolean => {
    if (!bound) { stop('The workflow has changed. Simulate again before continuing.'); return false; }
    if (error) { stop(simulationError(error, source.kind)); return false; }
    if (!live(provenance)) return false;
    view.expiresAt = !chainTime && Number.isFinite(expiry) ? expiry : null;
    if (!Number.isFinite(expiry) || !chainTime && now >= expiry) { stop('This result has expired. Refresh the simulation before continuing.'); return false; }
    view.status = 'ready'; view.message = 'Current simulation. Checks run again before continuing.';
    if (chainTime) warn('attention', 'Validity is checked against the current local-fork block before continuing.');
    return true;
  };
  const step = (id?: string) => id ? steps.find(s => s.id === id) : steps.length === 1 ? steps[0] : undefined;
  const result = (s: SimulationStep | undefined, input: string | null, output: string | null, provider: string, minimum?: string | null, slippage?: number) => {
    if (!s) return;
    s.input = input ?? s.input; s.result = output; s.provider = provider; s.minimum = minimum ?? null;
    if (slippage !== undefined) s.slippage = bps(slippage);
  };
  /** The network a step runs on, as the step itself declares it (a bridge's is its source): the coin its fee is paid in follows from that. */
  const chainOf = (nodeId: string) => (workflow.nodes.find(node => node.nodeId === nodeId) ?? workflow.nodes.find(node => nativeCoinOf(node.chainId)))?.chainId ?? '';
  const nativeFee = (chain: string, label: string, units: string | null, note: string | undefined, treatment: FeeTreatment) => { const coin = nativeUnitOf(chain); fee(label, units, coin.decimals, coin.symbol, note, treatment); };
  const fee = (label: string, units: string | null, decimalPlaces: number, symbol: string, note: string | undefined, treatment: FeeTreatment) => {
    const value = simulationAmount(units, decimalPlaces, symbol);
    if (value !== null) view.fees.push({ label, value, ...(note ? { note } : {}), treatment });
  };
  /**
   * ADR-0010 §4 (Pimlico Kora): who pays, in which token — "Network fee, at most 0.0031 USDC · Paid from your USDC to Pimlico." The fee payer and
   * the payment address are protocol details: under Technical details (non-material step details), never a banner.
   */
  const koraFee = (s: SimulationStep | undefined, gas: { amount: string; feePayer: string; paymentAddress: string; token: { symbol: string; decimals: number } }) => {
    fee('Network fee', gas.amount, gas.token.decimals, gas.token.symbol, `Paid from your ${gas.token.symbol} to Pimlico.`, 'CEILING');
    if (s) s.details.push({ label: 'Network fee payer (Pimlico)', value: gas.feePayer }, { label: 'Network fee payment address', value: gas.paymentAddress });
  };
  const networkFees = (chain: string, f: { totalUpperBoundWei: string | null; executionFeeUpperBoundWei: string; l1FeeUpperBoundWei: string | null }) => {
    if (f.totalUpperBoundWei !== null) nativeFee(chain, 'Maximum network fee', f.totalUpperBoundWei, 'Includes execution and L1 data fees.', 'CEILING');
    else { nativeFee(chain, 'Maximum execution fee', f.executionFeeUpperBoundWei, undefined, 'CEILING'); warn('attention', 'The L1 data fee is not available; the network fee total is incomplete.'); }
  };
  const health = (s: SimulationStep | undefined, value: string | undefined) => {
    if (!s || value === undefined) return;
    const formatted = value === ((1n << 256n) - 1n).toString() ? '∞' : simulationAmount(value, 18);
    if (formatted !== null) s.details.push({ label: 'Health factor after', value: formatted });
  };
  const range = (s: SimulationStep | undefined, r: { lowerPrice: string; upperPrice: string; state: string }, unit: string) => {
    if (!s) return;
    if (/^\d+(\.\d+)?$/.test(r.lowerPrice) && /^\d+(\.\d+)?$/.test(r.upperPrice)) s.details.push({ label: 'Price range', value: `${r.lowerPrice}–${r.upperPrice} ${unit}` });
    if (r.state !== 'IN_RANGE') warn('attention', 'The position starts outside the active price range.');
  };
  switch (source.kind) {
    case 'supply': {
      const r = source.state.record; if (!r) break;
      const q = r.review;
      if (!guard(same(q.workflow), r.provenance, iso(q.expiresAt), r.error)) break;
      const reserve = lendingView(q.chain, q.asset), s = step(), amount = simulationAmount(q.amount, reserve.decimals, reserve.asset);
      result(s, amount, amount ? `${s?.action ?? 'Supply'} ${amount}` : null, 'Aave V3');
      if (s) s.resultLabel = 'Expected action';
      for (const budget of q.manifest.gasBudgets) if (isEvmNativeAsset(budget.asset) && 'nativeId' in budget.asset) fee('Maximum network fee', budget.maximumAmount, budget.asset.decimals, budget.asset.nativeId, undefined, 'CEILING');
      health(s, q.borrow?.expectedPostHealthFactor ?? q.repay?.expectedPostHealthFactor ?? q.withdraw?.expectedPostHealthFactor);
      if (q.borrow) warn('attention', 'Borrowing creates variable-rate debt and changes your collateral risk.');
      // The reserve's own configuration, as Review read it: its loan-to-value is the lowest 16 bits.
      else if (q.chain === AVALANCHE_C_CHAIN.chain && !q.repay && !q.withdraw && q.state.reserveConfiguration !== undefined && (BigInt(q.state.reserveConfiguration) & 0xffffn) === 0n) warn('attention', 'This deposit doesn’t count as collateral, so you can’t borrow against it.');
      break;
    }
    case 'lending': {
      const r = source.state.record, q = r?.reviews.at(-1); if (!r || !q) break;
      if (!guard(same(q.workflow), r.provenance, iso(q.expiresAt), r.error)) break;
      const supply = steps.find(s => s.action === 'Supply'), borrow = steps.find(s => s.action === 'Borrow'), swap = steps.find(s => s.action === 'Swap');
      const supplied = simulationAmount(q.fields.supplyAmount, 6, 'USDC'), borrowed = simulationAmount(q.fields.borrowAmount, 6, 'USDC');
      result(supply, supplied, supplied ? `Supply ${supplied}` : null, 'Aave V3');
      result(borrow, borrowed, borrowed ? `Borrow ${borrowed}` : null, 'Aave V3');
      if (supply) supply.resultLabel = 'Expected action'; if (borrow) borrow.resultLabel = 'Expected action';
      result(swap, borrowed, simulationAmount(q.route.expectedOut, 18, 'WETH'), 'Uniswap V3', simulationAmount(q.route.minimumOut, 18, 'WETH'), q.fields.slippageBps);
      health(borrow, q.projected.afterBorrow.aave.borrow?.healthFactor);
      for (const [s, id] of [[supply, 'SUPPLY'], [borrow, 'BORROW'], [swap, 'SWAP']] as const) {
        if (s && q.completed.includes(id)) s.details.push({ label: 'Step status', value: 'Already completed' });
      }
      for (const budget of q.manifest.gasBudgets) if ('nativeId' in budget.asset && budget.asset.nativeId === 'ETH') fee('Maximum network fee', budget.maximumAmount, budget.asset.decimals, 'ETH', 'Workflow ceiling, including L1 data fees.', 'CEILING');
      warn('attention', 'Borrowing creates variable-rate debt. Completed steps are not automatically reversed if a later step fails.');
      for (const uncertainty of q.simulation.uncertainty) {
        if (uncertainty.code === 'NON_ATOMIC_LENDING') warn('attention', 'Debt remains if the swap fails. The simulated health factor does not protect against future liquidation.');
        if (uncertainty.code === 'VARIABLE_INTEREST_AND_L1_FEES') warn('attention', 'Future borrowing interest is not capped. Network fees may differ from these estimates.');
      }
      break;
    }
    case 'router': {
      const r = source.state.record; if (!r) break; const q = r.review;
      if (!guard(same(r.workflow) && boundHash(q.workflowHash, q.revision), r.provenance, Math.min(iso(q.expiresAt), iso(q.quote.expiresAt), q.deadlines.depositMustLandBy * 1000), r.error ?? (r.requote ? 'REQUOTE' : null))) break;
      const route = q.route, s = step(q.nodeId);
      const chosen = [simulationProvider(q.selection.selected), simulationProvider(route.underlyingProtocol)].filter((name, i, all) => name && all.indexOf(name) === i).join(' · ');
      result(s, simulationAmount(route.inputAmount, route.inputToken.decimals, route.inputToken.symbol), simulationAmount(q.quote.expectedOutput, route.outputToken.decimals, route.outputToken.symbol), chosen || '—', simulationAmount(q.quote.minimumOutput, route.outputToken.decimals, route.outputToken.symbol), route.slippageBps);
      if (s) {
        s.resultLabel = 'Quoted destination output';
        for (const segment of route.steps ?? []) {
          if (segment.protocol) s.details.push({ label: 'Route segment', value: `${segment.protocol} · ${routeNetwork(segment.fromChain)} → ${routeNetwork(segment.toChain)}` });
        }
      }
      networkFees(chainOf(q.nodeId), q.fees);
      const feeLabels = { INTEGRATOR: 'Provider fee', BRIDGE_RELAYER_CAPITAL: 'Bridge relayer fee', BRIDGE_DESTINATION_GAS: 'Destination delivery fee', BRIDGE_LP: 'Bridge liquidity fee', BRIDGE_OTHER: 'Bridge fee' };
      for (const f of route.fees) if (f.chainId === route.inputToken.chainId && f.token.toLowerCase() === route.inputToken.address.toLowerCase() && BigInt(f.amount) > 0n) {
        fee(feeLabels[f.kind], f.amount, route.inputToken.decimals, route.inputToken.symbol, 'Included in the route fee total.', 'COMPONENT');
      }
      fee('Route fee total', q.quote.feeTotal, route.inputToken.decimals, route.inputToken.symbol, 'Included in the quoted output; network fees are separate.', 'INCLUDED');
      if (s) s.destination = q.recipient;
      warn('attention', 'The delivery is quoted, not simulated.');
      break;
    }
    case 'universal': {
      // BUILD-CROSSCHAIN-UNIVERSAL-001: the reviewed route; the provider order guarantees the minimum, delivery and refunds are not simulated.
      const r = source.state.record; if (!r) break; const q = r.review, route = q.route;
      if (!guard(same(r.workflow) && boundHash(q.workflowHash, q.revision), r.provenance, Math.min(iso(q.expiresAt), iso(route.quote.expiresAt)), r.error ?? (r.requote ? 'REQUOTE' : null))) break;
      const s = step(q.nodeId), provider = { relay: 'Relay', lifi: 'LI.FI', mayan: 'Mayan', across: 'Across', layerzero: 'LayerZero' }[route.provider] ?? route.provider;
      const bitcoin = route.destinationChain === BITCOIN_MAINNET;
      result(s, simulationAmount(route.inputAmount, route.inputToken.decimals, route.inputToken.symbol), simulationAmount(route.expectedOutput, route.outputToken.decimals, route.outputToken.symbol),
        provider, simulationAmount(route.minimumOutput, route.outputToken.decimals, route.outputToken.symbol), route.slippageBps);
      if (s) {
        s.resultLabel = bitcoin ? 'Estimated BTC' : 'Quoted destination output';
        for (const segment of route.steps ?? []) {
          if (segment.protocol) s.details.push({ label: 'Route segment', value: `${segment.protocol} · ${routeNetwork(segment.fromChain)} → ${routeNetwork(segment.toChain)}` });
        }
      }
      fee('Maximum network fee', q.feePolicy.networkFeeUpperBound, q.feePolicy.networkFeeDecimals, q.feePolicy.networkFeeSymbol, 'Paid on the source network, separate from the route.', 'CEILING');
      // BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident E): when every included provider fee is in the input token, its total and share of the
      // amount sent are exact; the fees then read as parts of that one included total (as the Router's do), so nothing is counted twice.
      const includedCost = bridgeIncludedCost(route);
      for (const f of route.fees) if (f.included && BigInt(f.amount) > 0n) fee(f.label, f.amount, f.decimals, f.symbol, includedCost ? 'Part of the fees included in the quote.' : 'Included in the quoted output.', includedCost ? 'COMPONENT' : 'INCLUDED');
      for (const f of route.fees) if (!f.included && BigInt(f.amount) > 0n && f.kind !== 'SOURCE_NETWORK_FEE') fee(f.label, f.amount, f.decimals, f.symbol, 'Paid separately, on top of the amount sent.', 'ADDITIONAL');
      // BUILD-NORA-002: a LayerZero send carries its messaging fee as value, with a bounded headroom the endpoint refunds in the same transaction; the source
      // confirmation is never the delivery (the destination OFT's receipt of the message is).
      if (route.provider === 'layerzero' && route.source.ecosystem === 'EVM') {
        fee('Maximum LayerZero messaging fee sent', route.source.deposit.value, universalNetworkOfChain(route.sourceChain)?.native.decimals ?? 18,
          universalNetworkOfChain(route.sourceChain)?.native.symbol ?? 'ETH', 'Sent with your transaction; LayerZero refunds the part the delivery does not need to your address in the same transaction.', 'CEILING');
        warn('info', 'Your source transaction confirms first. The BRS arrive only when LayerZero delivers the message on the destination network; FloFi shows the bridge as complete only after it sees that delivery on chain.');
      }
      if (includedCost) {
        const share = basisPointsLabel(includedCost.basisPoints);
        fee('Provider fees included in the quote', includedCost.units.toString(), includedCost.decimals, includedCost.symbol,
          'About {0} of the amount you send. Already taken out of the expected amount; never charged again.'.replace('{0}', share), 'INCLUDED');
        if (includedCost.basisPoints >= HIGH_BRIDGE_COST_BASIS_POINTS) warn('attention',
          'Provider fees take about {0} of the amount you send. Fixed costs weigh more for small amounts. Review the amounts before you continue.'.replace('{0}', share));
      }
      // BUILD-P0-MAINNET-EXECUTION-RELIABILITY (Incident C): a Solana recipient without a token account for this token gets one on delivery.
      if (q.destination.recipientTokenAccount === 'MISSING') warn('info', route.provider === 'layerzero'
        ? 'The recipient’s Solana wallet has no {0} account yet. LayerZero’s executor creates it at delivery; its rent is part of the LayerZero messaging fee paid on the source network.'
          .replace('{0}', route.outputToken.symbol)
        : 'The recipient’s Solana wallet has no {0} account yet. The bridge provider creates it at delivery; its one-time cost is part of the provider’s destination fee, already included in the quote.'
          .replace('{0}', route.outputToken.symbol));
      // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001: the rate this Review disclosed (80 bps; a Review made under the earlier policy keeps 10 bps).
      // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion): one concise line; the Review's cost summary shows it once for the whole execution.
      if (reviewedFeeRate(q.feePolicy) === 10) fee('FloFi fee (0.1%)', flofiFeeUnits(route.inputAmount, 10), route.inputToken.decimals, route.inputToken.symbol, '', 'OBLIGATION');
      else fee('FloFi fee (0.80%)', flofiFeeUnits(route.inputAmount, 80), route.inputToken.decimals, route.inputToken.symbol, '', 'OBLIGATION');
      // BUILD-FLOFI-MAINNET-EXEC-002: the owner's asset identity changes on the way (material, always visible): WETH is unwrapped 1:1 into ETH first.
      const unwrapping = route.source.ecosystem === 'EVM' && route.source.unwrap !== undefined;
      if (unwrapping) warn('attention', 'The provider is paid in ETH: your {0} is first unwrapped 1:1 into ETH in your wallet (its own wallet request), then deposited. A refund, if any, arrives as ETH.'
        .replace('{0}', route.inputToken.symbol));
      else if (q.authorizations.sourceSignatures > 1) warn('info', 'This bridge needs two wallet signatures on the source network: an exact approval, then the deposit.');
      if (nativeDestinationRefund(route)) warn('info', NATIVE_DESTINATION_REFUND_NOTE);
      // Review round 2: the Review bound the recipient as the owner's own wallet (connected owner, or their destination wallet) or as an explicit address.
      // Review round 3: a destination wallet counts as the owner's only when it is connected in this session or on the FloFi account; one resolved
      // from the device's saved Credentials addresses is shown in full without that claim (the bridge panel asks the owner to check it).
      if (s) {
        const own = 'ownDestinations' in source.state ? (source.state as { readonly ownDestinations?: readonly string[] }).ownDestinations ?? [] : [];
        s.destination = q.recipient; s.destinationOwned = boundRecipientOwned(q.recipientKind, q.recipient, own);
      }
      if (route.destinationChain === AVALANCHE_C_CHAIN.chain) warn('attention', 'To use this USDC on Avalanche, the receiving wallet needs AVAX for network fees. FloFi can’t bridge AVAX yet.');
      if (bitcoin) warn('info', 'The delivery is quoted, not simulated, and the provider sets no separate minimum for it.');
      // BUILD-NORA-002: a LayerZero send has no provider order: its own notice above says delivery is confirmed only on the destination chain.
      else if (route.provider !== 'layerzero') warn('attention', 'The provider\'s order sets the minimum you receive. The delivery is not simulated.');
      break;
    }
    case 'public': {
      const r = source.state.run; if (!r) break; const q = r.quote;
      // BUILD-RH-002: a catalog quote carries its own provenance (PUBLIC_MAINNET, or MOCKED for the loopback harness) and decimals.
      if (!guard(same(r.workflow) && boundHash(q.workflowHash, q.revision), q.provenance ?? 'PUBLIC_TESTNET', iso(q.expiresAt))) break;
      const s = step(q.nodeId), din = quoteDecimals(q, 'input'), dout = quoteDecimals(q, 'output');
      // BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 (ADR-0010): a Review that binds 0x Gasless shows 0x's amounts (net of every fee), who pays the
      // network fee and in which token, and the signatures; 0x's Settler, route, trade hash and approval go under Technical details.
      const zx = q.gas?.mechanism === 'ZEROX_GASLESS_SWAP' ? q.gas.zeroEx : null;
      if (zx) {
        result(s, simulationAmount(q.amountIn, din, q.inputSymbol), simulationAmount(q.expectedOut, dout, q.outputSymbol), '0x', simulationAmount(q.minimumOut, dout, q.outputSymbol), q.slippageBps);
        const side = (token: string) => token === q.inputToken ? { decimals: din, symbol: q.inputSymbol } : { decimals: dout, symbol: q.outputSymbol };
        const gasSide = side(zx.gasFee.token);
        fee(INCLUDED_NETWORK_FEE_LABEL, zx.gasFee.amount, gasSide.decimals, gasSide.symbol, `Paid from your ${gasSide.symbol}: 0x takes it out of the swap, so no ETH is needed. The amounts you receive are after this fee.`, 'INCLUDED');
        if (zx.zeroExFee) { const feeSide = side(zx.zeroExFee.token); fee(ZEROX_FEE_LABEL, zx.zeroExFee.amount, feeSide.decimals, feeSide.symbol, 'The provider\'s own fee, taken out of the swap.', 'INCLUDED'); }
        if (s) {
          s.resultLabel = 'Quoted output';
          if (zx.approval) s.details.push({ label: SIGNATURES_LABEL, value: '2 (token approval, then the trade)' });
          s.details.push({ label: 'Executed by', value: `0x Settler ${zx.settler}` }, { label: 'Route sources', value: zx.sources.join(', ') || '0x' },
            { label: 'Trade hash', value: zx.trade.hash }, { label: 'Signed trade valid until', value: new Date(zx.trade.deadline * 1000).toISOString() });
          if (zx.approval) s.details.push({ label: 'Token approval by signature', value: zx.approval.unlimited ? `Permit2 ${zx.permit2} may spend any amount of ${q.inputSymbol}`
            : `Permit2 ${zx.permit2} may spend at most ${simulationAmount(zx.approval.value, din, q.inputSymbol)}` });
          // ADR-0010 §5 (review Z3): 0x's quote beside FloFi's own on-chain Uniswap v3 quote of the same swap, and the least 0x's minimum could be.
          const out = (units: string) => simulationAmount(units, dout, q.outputSymbol) ?? '—', reference = zx.reference as typeof zx.reference | undefined;
          s.details.push({ label: '0x quote', value: `Expected ${out(zx.buyAmount)}, at least ${out(zx.minBuyAmount)}` });
          if (reference) s.details.push({ label: 'FloFi reference (Uniswap v3)', value: `Expected ${out(reference.expectedOut)}, at least ${out(reference.minimumOut)}` },
            { label: 'Lowest 0x minimum FloFi accepts', value: `${out(reference.floor)} (FloFi's minimum less 0x's fees)` });
        }
        for (const stock of q.stocks ?? []) warn('attention', `${stock.symbol}: ${simulationAmount(stock.multiplierWad, 18)} underlying shares per token (Robinhood corporate-action multiplier).`);
        if (q.stocks?.length) warn('attention', 'Stock Tokens are not offered to US persons or in restricted jurisdictions.');
        if (zx.approval?.unlimited) warn('attention', `This approval lets Permit2 spend any amount of ${q.inputSymbol} from this wallet until you change or revoke it.`);
        warn('info', 'This swap is executed by 0x\'s settlement contract along 0x\'s quoted route, not the Uniswap pool. You sign; 0x\'s relayer sends it and takes the network fee from the swap.', true);
        break;
      }
      result(s, simulationAmount(q.amountIn, din, q.inputSymbol), simulationAmount(q.expectedOut, dout, q.outputSymbol), q.conversion ? 'WETH9' : 'Uniswap V3', simulationAmount(q.minimumOut, dout, q.outputSymbol), q.slippageBps);
      for (const stock of q.stocks ?? []) warn('attention', `${stock.symbol}: ${simulationAmount(stock.multiplierWad, 18)} underlying shares per token (Robinhood corporate-action multiplier).`);
      if (q.stocks?.length) warn('attention', 'Stock Tokens are not offered to US persons or in restricted jurisdictions.');
      if (s) s.resultLabel = q.conversion ? 'Exact output' : 'Quoted output';
      // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the FloFi fee deducted from the amount entered, inside this same transaction (as for Jupiter): the
      // budget is what leaves the wallet (and what the approval covers), the swap spends the operation amount shown as its input above.
      if (s && q.platformFee) s.details.push({ label: 'Budget', value: simulationAmount((BigInt(q.amountIn) + BigInt(q.platformFee.amount)).toString(), din, q.inputSymbol) ?? '—',
        amount: 'up' }, { label: CHARGED_FEE_LABEL, value: simulationAmount(q.platformFee.amount, din, q.inputSymbol) ?? '—', amount: 'up' },
        { label: 'Operation amount', value: simulationAmount(q.amountIn, din, q.inputSymbol) ?? '—', amount: 'down' });
      // P05: a quote that measured the exact swap (alone, or right after its approval) is more than the pool's price.
      const approvalOnly = feeCoversApprovalOnly(q), measured = !approvalOnly && Boolean(q.ownerReview || q.networkFee), owned = reviewedSwapRequest(r);
      if (s && q.native === 'OUTPUT' && q.inputSymbol === 'USDC' && !q.conversion && !measured) s.poolQuoteOnly = true;
      // P04: the pool's price, or the approval alone, was measured: the swap itself was not simulated.
      if (s && !q.conversion && !measured) s.unmeasured = true;
      // A conversion has its own terms; a swap that spends ETH pays its fee from the same balance (MASTER-003 P12: said alone, without explaining ETH).
      if (q.conversion) warn('info', q.conversion === 'WRAP' ? 'Wrap through WETH9: exactly 1:1, no pool, no price impact and no slippage. Your wallet sends the ETH with the request; the network fee is paid separately from the same ETH balance.'
        : 'Unwrap through WETH9: exactly 1:1, no pool, no price impact and no slippage. WETH9 pays you native ETH; the network fee is paid separately.');
      else if (q.native === 'INPUT') warn('info', 'The network fee is paid separately from the same ETH balance.');
      // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: the pool fee is part of the quoted price (never paid again); the owner-bound gas budget is a ceiling for
      // the wallet requests the Review binds only.
      if (Number.isSafeInteger(q.fee) && q.fee > 0) view.fees.push({ label: 'Pool fee', value: `${(q.fee / 10_000).toFixed(2)}%`, note: 'Uniswap v3 fee tier, already reflected in the quoted output.', treatment: 'INCLUDED' });
      // MASTER-003 P06: a Review that also bound the swap after the approval states what both wallet requests can cost together; after the approval, the swap's own.
      if (owned) nativeFee(chainOf(q.nodeId), 'Maximum network fee', owned.next ? (BigInt(owned.feeBudgetWei) + BigInt(owned.next.feeBudgetWei)).toString() : owned.feeBudgetWei, owned.next
        ? 'Covers the token approval and the swap. Fee ceiling, not an additional charge.' : owned.step === 'approval'
        ? 'Ceiling for the token approval request; the swap\'s own network fee is checked after the approval confirms.' : 'Ceiling for this wallet request, separate from the swap output.', 'CEILING');
      // ADR-0010: a quote made for the owner on Robinhood Chain knows the native path's worst-case fee, and says before anything is signed when the
      // wallet's ETH does not cover it and why paying it in tokens is not available.
      else if (q.gas?.native.worstCaseWei) nativeFee(chainOf(q.nodeId), 'Maximum network fee', q.gas.native.worstCaseWei, 'Paid in ETH by your wallet, separate from the swap output.', 'CEILING');
      // MASTER-003 P05: on Base, what this Review's wallet requests are estimated to cost and the most they can: the gas limits and fees the wallet is asked for,
      // plus the bound of the L1 data fee. What is actually paid is read from each receipt.
      else if (q.networkFee) {
        nativeFee(chainOf(q.nodeId), 'Estimated network fee', q.networkFee.estimatedWei, undefined, 'ADDITIONAL');
        nativeFee(chainOf(q.nodeId), 'Maximum network fee', q.networkFee.maximumWei, approvalOnly ? 'Ceiling for the token approval request.' : q.networkFee.requests.length > 1
          ? 'Covers the token approval and the swap. Fee ceiling, not an additional charge.' : 'Fee ceiling, not an additional charge.', 'CEILING');
        if (approvalOnly) warn('attention', 'The network fee shown covers only the token approval. The swap\'s own fee is not available yet; your wallet shows it before you confirm the swap.');
      }
      if (q.gas?.nativeShort) {
        warn('attention', 'This wallet does not have enough ETH for the network fee of this swap. Add ETH on this network before you authorize.');
        for (const reason of q.gas.unavailable) warn('attention', gaslessUnavailableReason(reason.code));
      }
      if (!q.ownerReview && !q.gas && !q.networkFee) warn('attention', 'This is a pool quote. Network fees and exact transaction simulation are not available yet.');
      break;
    }
    case 'solana-swap': {
      const r = source.state.record; if (!r) break; const q = r.review;
      if (!guard(same(q.workflow), r.provenance, iso(q.expiresAt), r.error)) break;
      // P07: an unlisted mint's verified symbol instead of its short mint (display only; the review keeps the exact mint).
      const s = step(), tokenIn = displaySymbolFor(q.input.mint, solanaSymbol(q.input.symbol, q.cluster)), tokenOut = displaySymbolFor(q.output.mint, solanaSymbol(q.output.symbol, q.cluster));
      result(s, simulationAmount(q.simulationResult.inputSpent, q.input.decimals, tokenIn), simulationAmount(q.simulationResult.outputReceived, q.output.decimals, tokenOut), q.format === 'gryloo.jupiter-review.v1' ? 'Jupiter' : 'Orca Whirlpools', simulationAmount(q.quote.otherAmountThreshold, q.output.decimals, tokenOut), q.slippageBps);
      if (s) {
        s.resultLabel = 'Simulated output'; s.priceImpact = simulationPriceImpact(q.quote.priceImpactPct, q.format === 'gryloo.jupiter-review.v1');
        if (elevatedImpact(s.priceImpact)) { s.details.push({ label: 'Price impact', value: shortImpact(s.priceImpact!) }); warn('attention', PRICE_IMPACT_WARNING); }
        if (q.format === 'gryloo.jupiter-review.v1') s.details.push({ label: 'Aggregator', value: 'Jupiter' });
        const providers = [...new Set(q.quote.routePlan.map(p => simulationProvider(p.label)).filter(Boolean))];
        if (providers.length) s.details.push({ label: 'Route pools', value: providers.join(' · ') });
        // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the FloFi fee is deducted from the amount entered, inside this same transaction: the budget is
        // what leaves the wallet, the swap spends the rest.
        const leg = q.format === 'gryloo.jupiter-review.v1' ? q.platformFee : undefined;
        if (leg) s.details.push({ label: 'Budget', value: simulationAmount(q.amount, q.input.decimals, tokenIn) ?? '—', amount: 'up' },
          { label: CHARGED_FEE_LABEL, value: simulationAmount(leg.amount, q.input.decimals, tokenIn) ?? '—', amount: 'up' },
          { label: 'Operation amount', value: simulationAmount(q.quote.inAmount, q.input.decimals, tokenIn) ?? '—', amount: 'down' });
      }
      // ADR-0010 §4: with Pimlico's Kora fee payer the owner pays no SOL; the network fee is the exact token amount it repays (its ceiling).
      const kora = q.format === 'gryloo.jupiter-review.v1' ? q.gas : undefined;
      if (kora) {
        koraFee(s, kora);
        // Jupiter enforces a gross output floor. Kora then debits a fixed amount, possibly from the same token account.
        if (s && kora.token.mint === q.output.mint && s.minimum) {
          const net = BigInt(q.quote.otherAmountThreshold) - BigInt(kora.amount);
          s.resultLabel = 'Simulated output before network fee';
          s.details.push({ label: 'Jupiter minimum before network fee', value: s.minimum, amount: 'down' });
          s.minimum = net < 0n ? null : simulationAmount(net.toString(), q.output.decimals, tokenOut);
          if (net < 0n) s.details.push({ label: 'Spends at most', value: simulationAmount((-net).toString(), q.output.decimals, tokenOut)!, amount: 'up' });
        }
        if (s && kora.token.mint === q.input.mint) {
          const total = BigInt(q.amount) + BigInt(kora.amount);
          s.details.push({ label: 'Total from your wallet', value: simulationAmount(total.toString(), q.input.decimals, tokenIn)!, amount: 'up' });
        }
      } else {
        fee('Estimated network fee', q.estimatedFeeLamports, 9, 'SOL', undefined, 'ADDITIONAL');
        if (BigInt(q.simulationResult.accountCreationLamports) > 0n) fee('Account deposits', q.simulationResult.accountCreationLamports, 9, 'SOL', 'Account rent, separate from network fees.', 'ADDITIONAL');
      }
      if (q.format === 'gryloo.orca-devnet-review.v1') {
        const trade = q.simulatedTrade;
        for (const [label, amount] of [['Liquidity provider fee', trade.lpFee], ['Protocol fee', trade.protocolFee], ['Input transfer fee', trade.inputTransferFee]] as const) {
          if (BigInt(amount) > 0n) fee(label, amount, q.input.decimals, tokenIn, 'Already reflected in the simulated output.', 'INCLUDED');
        }
        if (BigInt(trade.outputTransferFee) > 0n) fee('Output transfer fee', trade.outputTransferFee, q.output.decimals, tokenOut, 'Already reflected in the simulated output.', 'INCLUDED');
      }
      break;
    }
    case 'uniswap-pool': {
      const r = source.state.record; if (!r) break;
      if (isUniswapPositionRecord(r)) {
        // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a position operation — never presented as a deposit (no maxima, no approvals).
        const q = r.review;
        if (!guard(same(r.workflow) && boundHash(q.workflowHash, q.revision), r.provenance, Math.min(iso(q.expiresAt), q.deadline === null ? Infinity : seconds(q.deadline)), r.error)) break;
        const s = step(q.nodeId), lines = uniswapPositionReviewLines(q);
        if (s) {
          Object.assign(s, { action: lines.action, input: lines.input, pair: lines.pair, networks: [q.network], result: lines.result, resultLabel: lines.resultLabel,
            provider: 'Uniswap V3', minimum: lines.minimum, details: lines.details, summary: lines.summary, configuredSlippage: bps(q.slippageBps), slippage: lines.minimum ? bps(q.slippageBps) : null });
        }
        networkFees(chainOf(q.nodeId), q.fees);
        for (const w of lines.warnings) warn(w.severity, w.message, w.technical === true);
        break;
      }
      const q = r.review;
      if (!guard(same(r.workflow) && boundHash(q.workflowHash, q.revision), r.provenance, Math.min(iso(q.expiresAt), seconds(q.deadline)), r.error)) break;
      const s = step(q.nodeId);
      const amounts = [simulationAmount(q.simulation.mint.amount0, q.token0.decimals, q.token0.symbol), simulationAmount(q.simulation.mint.amount1, q.token1.decimals, q.token1.symbol)];
      result(s, null, amounts.every(Boolean) ? amounts.join(' + ') : null, 'Uniswap V3', null, q.intent.slippageBps);
      if (s) s.resultLabel = 'Expected pool contribution';
      // The range is token0 per token1 (the pool's own order; WETH is token0 on Base and Arbitrum One), never a fixed "USDC per WETH".
      range(s, q.range, `${q.token0.symbol} per ${q.token1.symbol}`); networkFees(chainOf(q.nodeId), q.fees);
      break;
    }
    case 'solana-pool': {
      const r = source.state.record; if (!r) break; const q = r.review;
      if (!guard(same(q.workflow), r.provenance, iso(q.expiresAt), r.error)) break;
      const s = step(q.nodeId), sim = q.simulationResult, opening = q.operation === 'OPEN';
      // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: COLLECT moves fees only (liquidity unchanged); a withdrawal returns principal and collects fees.
      const operation: string = q.operation, collecting = operation === 'COLLECT';
      const meteora = q.format === 'flofi.meteora-liquidity-review.v1', protocol = meteora ? 'METEORA' as const : 'ORCA' as const, provider = meteora ? 'Meteora DLMM' : 'Orca Whirlpools';
      const sym0 = solanaSymbol(q.token0.symbol, q.cluster), sym1 = solanaSymbol(q.token1.symbol, q.cluster);
      const amounts = collecting ? [simulationAmount(sim.collectedFeesA, q.token0.decimals, sym0), simulationAmount(sim.collectedFeesB, q.token1.decimals, sym1)]
        : [simulationAmount(opening ? sim.depositedA : sim.withdrawnPrincipalA, q.token0.decimals, sym0), simulationAmount(opening ? sim.depositedB : sim.withdrawnPrincipalB, q.token1.decimals, sym1)];
      result(s, null, amounts.every(Boolean) ? `${collecting ? '≥ ' : ''}${amounts.join(' + ')}` : null, provider, null, q.intent.slippageBps);
      if (s) s.resultLabel = opening ? 'Expected pool contribution' : collecting ? 'Fees collected, at least' : 'Expected withdrawal';
      if (s && !opening) {
        const share = operation === 'EXIT' ? '100%' : q.partBps !== null ? percentOfBps(q.partBps) : null, mint = q.accounts.positionMint;
        s.action = liquidityPositionActionLabel(operation, operation === 'EXIT');
        s.input = share ? `${share} · ${mint}` : mint; s.networks = [q.cluster === 'devnet' ? 'Solana Devnet' : 'Solana'];
        const min = [simulationAmount(q.operationPlan.tokenA, q.token0.decimals, sym0), simulationAmount(q.operationPlan.tokenB, q.token1.decimals, sym1)];
        // A Meteora withdrawal carries no minimum in its instruction: none is stated, and the Review says what can change instead.
        if (!collecting && !meteora && min.every(Boolean)) s.minimum = min.join(' + ');
        // The Editor's Simulate result and Execute Review state the network and what happens to the position NFT (an Orca exit always closes it).
        s.details.push({ label: 'Operation', value: liquidityPositionOperationPhrase(protocol, operation, operation === 'EXIT') }, { label: 'Protocol', value: provider },
          { label: 'Network', value: s.networks[0]! }, { label: 'Position', value: mint }, { label: 'Pool', value: `${sym0}/${sym1} · ${q.pool.feeRate / 10_000}%` },
          ...collecting ? [] : [{ label: 'Liquidity removed', value: `${q.expected.liquidity}` }, { label: 'Liquidity remaining', value: q.expected.positionLiquidityAfter }],
          { label: 'Fees collected, at least', value: `${simulationAmount(sim.collectedFeesA, q.token0.decimals, sym0) ?? '—'} + ${simulationAmount(sim.collectedFeesB, q.token1.decimals, sym1) ?? '—'}` },
          ...meteora ? [] : [{ label: 'Position NFT', value: operation === 'EXIT' ? 'Closed (account rent refunded)' : 'Stays in your wallet' }],
          { label: 'Wallet requests', value: '1' });
        // B: the operation is the summary's first row; how the figures are built is a Technical detail; real funds stay visible.
        const fees = `${simulationAmount(sim.collectedFeesA, q.token0.decimals, sym0) ?? '—'} + ${simulationAmount(sim.collectedFeesB, q.token1.decimals, sym1) ?? '—'}`;
        const units = (values: readonly string[]) => values.every(v => /^\d+$/.test(v)) ? values.reduce((total, v) => total + BigInt(v), 0n).toString() : null;
        const sum = (a: readonly string[], b: readonly string[]) => {
          const shownA = simulationAmount(units(a), q.token0.decimals, sym0), shownB = simulationAmount(units(b), q.token1.decimals, sym1);
          return shownA && shownB ? `${shownA} + ${shownB}` : null;
        };
        s.summary = liquiditySummary({ phrase: liquidityPositionOperationPhrase(protocol, operation, operation === 'EXIT'),
          pool: `${provider} · ${s.networks[0]!} · ${sym0}/${sym1} · ${q.pool.feeRate / 10_000}%`,
          position: `${mint.length > 12 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint}${share ? ` · ${share}` : ''}`,
          // Like Uniswap: the estimate is the principal plus the fees collected in the same transaction; the guaranteed floor is only the principal
          // minimum the chain enforces (decrease_liquidity token minima).
          expected: collecting ? null : sum([sim.withdrawnPrincipalA, sim.collectedFeesA], [sim.withdrawnPrincipalB, sim.collectedFeesB]),
          minimum: collecting ? fees : s.minimum,
          slippageBps: collecting || meteora ? null : q.intent.slippageBps, recipient: q.owner, owner: q.owner,
          nft: meteora ? null : operation === 'EXIT' ? 'Closed (account rent refunded)' : 'Stays in your wallet' });
        if (meteora && !collecting) warn('info', 'Meteora pays each price of your position in its own token, so how much of this is SOL and how much is USDC can change until it lands. The program enforces no minimum.');
        warn('info', 'The collected amount is a lower bound: you receive at least the amount shown; fees accrued until execution are also collected.', true);
        warn('info', 'Tokens are returned to your wallet as the pool\'s own tokens; wrapped SOL is closed back to SOL in the same transaction.', true);
        if (q.cluster !== 'devnet') warn('attention', 'This uses real funds. One wallet request; FloFi never signs or sends.');
      }
      if (opening) {
        range(s, q.range, `${sym1} per SOL`);
        const { amount0Max, amount1Max } = q.intent;
        const maxima = [simulationAmount(amount0Max, q.token0.decimals, sym0), simulationAmount(amount1Max, q.token1.decimals, sym1)];
        if (maxima.every(Boolean)) s?.details.push({ label: 'Maximum inputs', value: maxima.join(' + ') });
        if (BigInt(q.ownerBalances.lamports) < BigInt(amount0Max) || BigInt(q.ownerBalances.tokenB ?? '0') < BigInt(amount1Max))
          warn('attention', 'Your wallet balance is below a requested maximum. Check the estimated contribution before signing.');
        if (BigInt(sim.depositedA) * 10n < BigInt(amount0Max) * 9n || BigInt(sim.depositedB) * 10n < BigInt(amount1Max) * 9n)
          warn('info', 'The pool ratio and your limits reduce the deposit. Unused amounts stay in your wallet.');
      }
      else if (s && /^\d+(\.\d+)?$/.test(q.range.lowerPrice) && /^\d+(\.\d+)?$/.test(q.range.upperPrice)) s.details.push({ label: 'Price range', value: `${q.range.lowerPrice}–${q.range.upperPrice} ${sym1} per SOL` });
      fee('Estimated network fee', q.estimatedFeeLamports, 9, 'SOL', undefined, 'ADDITIONAL');
      if (BigInt(sim.rentPaidLamports) > 0n) fee('Account deposits', sim.rentPaidLamports, 9, 'SOL', 'Account rent, separate from network fees.', 'ADDITIONAL');
      // KAN-163: the most the wallet may set as the fee. The deposits are a line of their own.
      if ('maximumFeeLamports' in q && q.maximumFeeLamports) fee('Max network fee', q.maximumFeeLamports, 9, 'SOL', undefined, 'CEILING');
      if (!opening && BigInt(sim.rentRefundedLamports) > 0n && s) {
        const rent = { label: 'Account rent refunded', value: simulationAmount(sim.rentRefundedLamports, 9, 'SOL') ?? '—', amount: 'down' as const };
        s.details.push({ label: rent.label, value: rent.value });
        // B: money that comes back to the owner is part of the short Review, beside what happens to the position NFT.
        if (s.summary) { const nft = s.summary.findIndex(line => line.label === 'Position NFT'); s.summary.splice(nft < 0 ? s.summary.length : nft, 0, rent); }
      }
      break;
    }
    case 'solana-composition': {
      const v = source.state.record; if (!v) break; const q = v.record.review, lp = q.liquidity;
      if (['FAILED', 'NOT_EXECUTED', 'ATTENTION', 'EXPIRED'].includes(v.phase)) { stop('The previous result cannot be used to continue. Simulate again before continuing.'); break; }
      // Before the swap the composed Review is the result; after it, the position's fresh Review (when prepared).
      const position = v.phase === 'CONSUMING' && v.liquidity && !v.liquidity.attempt ? v.liquidity.review : null, planned = ['SIMULATED', 'AUTHORIZED'].includes(v.phase);
      const provenance = v.record.provenance === 'MOCKED' ? 'MOCKED' : 'PUBLIC_DEVNET';
      if (!planned && !position) {
        if (!same(q.workflow)) { stop('The workflow has changed. Simulate again before continuing.'); break; }
        view.status = 'attention'; view.message = v.phase === 'BOUND' ? 'The swap is reconciled. Prepare the position with the received amount.' : 'This run has finished. Simulate again to start a new one.';
      } else if (!guard(same(q.workflow), provenance, iso(position?.expiresAt ?? q.expiresAt), null)) break;
      const swapStep = step(q.swap.nodeId), poolStep = step(lp.nodeId), token = (t: 0 | 1) => t === 0 ? 'SOL' : 'devUSDC', dec = (t: 0 | 1) => t === 0 ? 9 : 6;
      const inToken = q.swap.input.symbol === 'SOL' ? 0 : 1;
      result(swapStep, simulationAmount(q.swap.amount, dec(inToken), token(inToken)), simulationAmount(v.record.binding?.received ?? q.swap.expectedOutput, dec(lp.boundToken), token(lp.boundToken)),
        'Orca Whirlpools', simulationAmount(q.swap.minimumOutput, dec(lp.boundToken), token(lp.boundToken)), q.swap.slippageBps);
      if (swapStep) swapStep.resultLabel = v.record.binding ? 'Reconciled output' : 'Simulated output';
      const contribution = position ? [position.expected.amountA, position.expected.amountB] : [lp.expected.amount0, lp.expected.amount1];
      const amounts = [simulationAmount(contribution[0], 9, 'SOL'), simulationAmount(contribution[1], 6, 'devUSDC')];
      result(poolStep, null, amounts.every(Boolean) ? amounts.join(' + ') : null, 'Orca Whirlpools', null, lp.slippageBps);
      if (poolStep) {
        poolStep.resultLabel = position ? 'Expected pool contribution' : 'Projected pool contribution';
        poolStep.details.push({ label: 'Funded by', value: lp.capIsFullOutput ? '100% of the swap’s reconciled output' : `The swap’s reconciled output, up to ${simulationAmount(lp.cap, dec(lp.boundToken), token(lp.boundToken))}` });
        if (v.record.binding) poolStep.details.push({ label: 'Bound amount', value: simulationAmount(v.record.binding.bound, dec(lp.boundToken), token(lp.boundToken)) ?? '—' });
      }
      range(poolStep, position?.range ?? { lowerPrice: lp.lowerPrice, upperPrice: lp.upperPrice, state: lp.expected.state }, 'devUSDC per SOL');
      fee('Estimated swap network fee', v.swap.review.estimatedFeeLamports, 9, 'SOL', undefined, 'ADDITIONAL');
      if (position) fee('Estimated position network fee', position.estimatedFeeLamports, 9, 'SOL', undefined, 'ADDITIONAL');
      for (const check of lp.preflight) if (!check.ok && !check.blocking) warn('attention', 'With this range, the position would not use any of the swap output.');
      warn('attention', 'The swap and the position are separate transactions. If the position is not opened, the swapped tokens stay in your wallet; the swap is never repeated.');
      if (!position && planned) warn('info', 'Position amounts are a projection. The position is simulated with the actual swap output and reviewed again after the swap.');
      break;
    }
    case 'transfer': {
      const r = source.state.record; if (!r) break; const q = r.review;
      if (!guard(same(q.workflow), r.provenance, iso(q.expiresAt), r.error)) break;
      // BUILD-RH-002: a token transfer is shown in its own asset and decimals; an explicit recipient is named.
      const coin = nativeUnitOf(q.chain), symbol = q.asset ? resolveNetworkAsset(q.chain, { address: q.asset.token })?.symbol ?? 'Token' : coin.symbol;
      const amount = simulationAmount(q.value, q.asset?.decimals ?? coin.decimals, symbol), s = step(), self = q.recipient === q.account;
      result(s, amount, amount ? self ? `Send ${amount} to your wallet` : `Send ${amount} to ${q.recipient}` : null, 'Wallet send');
      if (s) { s.resultLabel = 'Expected action'; s.destination = q.recipient; }
      nativeFee(q.chain, 'Estimated network fee', q.expectedFee, undefined, 'ADDITIONAL'); nativeFee(q.chain, 'Maximum network fee', q.feeBudget, 'Fee ceiling, not an additional charge.', 'CEILING');
      if (q.asset?.multiplierWad) warn('attention', `${symbol}: ${simulationAmount(q.asset.multiplierWad, 18)} underlying shares per token (Robinhood corporate-action multiplier).`);
      if (!self) warn('attention', 'Funds go to an address other than the signing wallet. Confirm it belongs to the intended recipient.');
      warn('info', self && !q.asset ? 'Sending to the same wallet returns the funds; only the network fee is spent.' : 'Only the reviewed amount moves; the network fee is paid in ETH.'); break;
    }
    case 'solana-transfer': {
      // BUILD-SOLANA-TRANSFER-UX-001: the exact amount to the explicit recipient, the reviewed fee and any recipient token-account deposit.
      const r = source.state.record; if (!r) break; const q = r.review;
      if (!guard(same(q.workflow), r.provenance, iso(q.expiresAt), r.error)) break;
      const symbol = q.asset.mint === null ? 'SOL' : q.asset.symbol === 'SPL token' ? `${q.asset.mint.slice(0, 4)}…${q.asset.mint.slice(-4)}` : q.asset.symbol;
      const amount = simulationAmount(q.amount, q.asset.decimals, symbol), s = step();
      result(s, amount, amount ? `Send ${amount} to ${q.recipient}` : null, 'Wallet send');
      if (s) { s.resultLabel = 'Expected action'; s.destination = q.recipient; if (q.asset.mint) s.details.push({ label: 'Token mint', value: q.asset.mint }); }
      // BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the FloFi fee is collected in this same transaction, on top: the recipient still receives exactly the
      // amount, and the wallet sends the amount plus the fee (both bound into the reviewed bytes).
      if (s && q.platformFee) {
        const separateToken = q.gas && q.gas.token.mint !== q.asset.mint;
        const total = BigInt(q.amount) + BigInt(q.platformFee.amount) + (q.gas && !separateToken ? BigInt(q.gas.amount) : 0n);
        const debit = simulationAmount(total.toString(), q.asset.decimals, symbol);
        s.details.push({ label: 'Recipient receives', value: amount ?? '—' }, { label: CHARGED_FEE_LABEL, value: simulationAmount(q.platformFee.amount, q.asset.decimals, symbol) ?? '—', amount: 'up' },
          { label: separateToken ? 'Transfer and FloFi fee' : 'Total from your wallet', value: debit ?? '—', amount: 'up' });
      }
      // ADR-0010 §4: with Pimlico's Kora fee payer the owner pays no SOL (Kora also advances any recipient account rent, inside the token fee).
      if (q.gas) koraFee(s, q.gas);
      else {
        fee('Estimated network fee', q.estimatedFeeLamports, 9, 'SOL', undefined, 'ADDITIONAL');
        if (BigInt(q.accountCreationLamports) > 0n) fee('Recipient token account deposit', q.accountCreationLamports, 9, 'SOL', 'Opens the recipient\'s token account; paid once, separate from the network fee.', 'ADDITIONAL');
        else if (q.token) fee('Maximum token account deposit', q.maximumAccountCreationLamports, 9, 'SOL', 'Only paid if the recipient token account must be recreated before this transfer lands.', 'CEILING');
      }
      if (!q.asset.verified) warn('attention', 'This token is not on FloFi\'s verified list. Its mint, decimals and token program were checked on chain; confirm it is the token you intend to send.');
      if (q.token?.program === 'token-2022') warn('info', 'Token-2022 token: only extensions FloFi can verify were found, and the recipient receives exactly the amount sent.');
      warn('attention', 'Funds go to an address other than the signing wallet. Confirm it belongs to the intended recipient.');
      break;
    }
    case 'solana-lending': {
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the exact operation, its owner-authorized bound, protocol-native risk (never a health factor), the
      // SOL network fee ceiling and any one-time account rent. A MOCKED run (closed replay) is never presented as a result (`guard`).
      const r = source.state.record; if (!r) break; const q = r.review;
      if (!guard(same(q.workflow), r.provenance, iso(q.expiresAt), r.error)) break;
      const s = step(), operation = SOLANA_LENDING_OPERATION_LABELS[q.operation], symbol = q.asset.symbol;
      const spends = q.operation === 'supply' || q.operation === 'repay';
      const moved = simulationAmount(q.simulatedAmount, q.asset.decimals, symbol), bound = spends ? simulationAmount(q.maximumSpend, q.asset.decimals, symbol)
        : q.minimumReceive !== '0' ? simulationAmount(q.minimumReceive, q.asset.decimals, symbol) : null;
      result(s, spends ? moved : null, moved ? `${operation} ${moved}` : null, q.providerLabel, spends ? null : bound);
      if (s) {
        s.resultLabel = 'Expected action';
        s.details.push({ label: 'Market', value: q.marketLabel }, { label: 'Position', value: SOLANA_LENDING_POSITION_KINDS[q.position.kind] },
          { label: q.position.created ? 'New position (created by this transaction)' : 'Existing position', value: q.position.address ?? '—' });
        if (spends && bound) s.details.push({ label: 'Spends at most', value: bound, amount: 'up' });
        const after = q.after;
        if (after.model === 'KAMINO_OBLIGATION') s.details.push({ label: 'LTV after', value: lendingPercent(after.ltvBps) }, { label: 'Max LTV', value: lendingPercent(after.maxLtvBps) },
          { label: 'Liquidation LTV', value: lendingPercent(after.liquidationLtvBps) });
        else if (after.model === 'JUPITER_VAULT') s.details.push({ label: 'Debt ratio after', value: lendingPercent(after.debtRatioBps) },
          { label: 'Max LTV (collateral factor)', value: lendingPercent(after.collateralFactorBps) }, { label: 'Liquidation threshold', value: lendingPercent(after.liquidationThresholdBps) });
        if (q.risk.applies && q.risk.model !== 'NONE') s.details.push({ label: 'FloFi limit (half of the liquidation limit)', value: lendingPercent(q.risk.limitBps) });
      }
      fee('Estimated network fee', q.estimatedFeeLamports, 9, 'SOL', undefined, 'ADDITIONAL');
      // The Review's ceiling covers the network fee and the one-time account rent together.
      fee('Maximum network fee and account rent', q.maximumNetworkCostLamports, 9, 'SOL', 'Ceiling for the fee and any one-time account rent, not an additional charge.', 'CEILING');
      if (BigInt(q.accountCreationLamports) > 0n) fee('Account deposits', q.accountCreationLamports, 9, 'SOL', 'One-time account rent, separate from network fees.', 'ADDITIONAL');
      if (q.operation === 'borrow') warn('attention', 'Borrowing creates variable-rate debt and changes your collateral risk.');
      if (q.risk.applies) warn('info', 'FloFi keeps debt at or below half of the protocol’s liquidation limit; the protocol re-checks its own limits on chain.');
      if (q.product === 'JUPITER_EARN' && q.operation === 'supply') warn('info', 'Not collateral: a Jupiter Lend Earn deposit cannot back a loan.');
      if (q.mode === 'FULL' && q.operation === 'repay') warn('info', 'Repay all spends at most the amount shown. Whether any debt is left is confirmed after the transaction lands.');
      warn('info', 'Rates are variable and read on chain; they can change after this Review.');
      break;
    }
    case 'solana-perps': {
      // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the position terms and the protocol's own fees (deducted from the collateral, never paid on top), the
      // SOL network fee, and the liquidation risk. Every figure is the protocol's quote or the read-only simulation of its transaction: an estimate
      // until reconciled. A MOCKED run (closed replay) is never presented as a result (`guard`).
      const r = source.state.record; if (!r) break; const q = r.review;
      if (!guard(same(q.workflow), r.provenance, iso(q.expiresAt), r.error)) break;
      const s = step(), shown = jupiterPerpsReviewView(q);
      result(s, shown.input, shown.result, q.providerLabel, shown.minimum);
      if (s) { s.action = shown.action; s.resultLabel = q.operation === 'close' ? 'Expected output' : 'Expected action'; s.details.push(...shown.details); }
      fee('Estimated network fee', q.networkCost.feeLamports, 9, 'SOL', undefined, 'ADDITIONAL');
      fee('Maximum network fee and account rent', q.networkCost.maximumNetworkCostLamports, 9, 'SOL', 'Ceiling for the fee and any one-time account rent, not an additional charge.', 'CEILING');
      for (const warning of shown.warnings) warn(warning.severity, warning.message);
      break;
    }
    case 'fork-swap': {
      const q = source.state.prepared; if (!q) break;
      if (!guard(same(q.workflow), q.environment, Math.min(seconds(q.quoteExpiresAt), seconds(q.deadline)), source.state.verifyError, true)) break;
      result(step(q.nodeId), simulationAmount(q.amountIn, q.decimalsIn, q.symbolIn), simulationAmount(q.quotedOut, q.decimalsOut, q.symbolOut), 'Uniswap V3', simulationAmount(q.minimumOut, q.decimalsOut, q.symbolOut), q.slippageBps);
      for (const budget of q.artifacts.manifest.gasBudgets) if ('nativeId' in budget.asset && budget.asset.nativeId === 'ETH') fee('Maximum network fee', budget.maximumAmount, budget.asset.decimals, 'ETH', undefined, 'CEILING');
      warn('info', 'Results come from the current local-fork simulation.');
      for (const finding of q.findings) warn(finding.severity === 'BLOCK' ? 'blocking' : 'attention', ['ZERO_SLIPPAGE', 'ELEVATED_SLIPPAGE', 'SLIPPAGE_ABOVE_REVIEW_LIMIT'].includes(finding.code) ? 'Review the configured slippage limit before continuing.' : 'Check the simulation before continuing.');
      if (!source.state.verified['step-approve'] || !source.state.verified['step-swap']) warn('blocking', 'The simulation transactions could not be verified. Simulate again before continuing.');
      break;
    }
    case 'delegated-swap': {
      const q = source.state.status?.prepared; if (!q) break;
      if (!guard(boundHash(q.workflowHash, q.revision), 'FORK_REPRODUCED', seconds(q.quoteExpiresAt), source.state.quoteExpired ? 'QUOTE_EXPIRED' : null, true)) break;
      const tokenIn = q.direction === 'USDC_TO_WETH' ? 'USDC' : 'WETH', tokenOut = tokenIn === 'USDC' ? 'WETH' : 'USDC';
      result(step(), simulationAmount(q.amountIn, decimals(tokenIn), tokenIn), simulationAmount(q.quotedOut, decimals(tokenOut), tokenOut), 'Uniswap V3', simulationAmount(q.minimumOut, decimals(tokenOut), tokenOut));
      warn('info', 'Results come from the current local-fork simulation.'); break;
    }
    case 'composition': {
      const q = source.state.status?.prepared; if (!q) break;
      if (!guard(boundHash(q.workflowHash, q.revision), source.state.info?.environment ?? 'MOCKED', Math.min(seconds(q.quoteExpiresAt), seconds(q.terms.mintDeadline)), null, true)) break;
      const swap = steps.find(s => s.action === 'Swap'), pool = steps.find(s => s.action === 'Pool / Liquidity');
      result(swap, simulationAmount(q.terms.swap.amountIn, 6, 'USDC'), simulationAmount(q.quoteOut, 18, 'WETH'), 'Uniswap V3', simulationAmount(q.minimumOut, 18, 'WETH'));
      if (pool) { pool.provider = 'Uniswap V3'; pool.details.push({ label: 'Tick range', value: `${q.terms.tickLower}–${q.terms.tickUpper}` }); }
      warn('attention', 'Pool contribution amounts are not available. A successful swap is not automatically reversed if the pool step fails.');
      warn('info', 'Results come from the current local-fork simulation.'); break;
    }
    case 'fork-pool': {
      const q = source.state.prepared; if (!q) break;
      if (!guard(boundHash(q.workflowHash, q.revision), source.state.info?.available ? source.state.info.environment : 'MOCKED', seconds(q.deadline), null, true)) break;
      const a = simulationAmount(q.composition.amount0, 18, 'WETH'), b = simulationAmount(q.composition.amount1, 6, 'USDC');
      const s = step();
      result(s, null, q.operation === 'MINT' || q.operation === 'INCREASE' ? a && b ? `${a} + ${b}` : null : null, 'Uniswap V3');
      if (s) s.resultLabel = 'Expected pool contribution';
      if (q.operation !== 'MINT' && q.operation !== 'INCREASE') warn('attention', 'The current simulation covers one position transaction. A full position result is not available.');
      if (!source.state.verified) warn('blocking', 'The simulation transaction could not be verified. Simulate again before continuing.');
      warn('info', 'Results come from the current local-fork simulation.'); break;
    }
    case 'across': {
      const r = source.state.run; if (!r) break; const q = r.quote;
      if (!guard(same(r.workflow), q.provenance, iso(q.quoteExpiresAt))) break;
      const s = step();
      result(s, simulationAmount(q.inputAmount, 6, 'USDC'), simulationAmount(q.expectedOutput, 6, 'USDC'), 'Across', simulationAmount(q.minimumOutput, 6, 'USDC'));
      if (s) s.resultLabel = 'Quoted destination output';
      fee('Maximum bridge fee', q.feeMaximum, 6, 'USDC', undefined, 'CEILING'); fee('Maximum network fee', q.maximumGasCostWei, 18, 'ETH', undefined, 'CEILING');
      warn('attention', 'A route quote is available. Exact transaction and destination delivery simulation are not available.'); break;
    }
  }
  // Wrapping and unwrapping ETH is 1:1, whatever limit the step carries.
  if (elevatedSlippage(workflow) && steps.some(s => s.result !== null && s.resultLabel !== 'Exact output')) warn('attention', SLIPPAGE_WARNING);
  if (view.warnings.some(w => w.severity === 'blocking')) view.status = 'blocked';
  else if (view.warnings.some(w => w.severity === 'attention') || !steps.length || steps.some(s => s.result === null)) view.status = 'attention';
  if (view.status === 'attention' && steps.some(s => s.result !== null)) view.message = 'Review the attention items before continuing.';
  if (view.status === 'blocked' && !view.warnings.some(w => w.message === view.message)) view.message = 'Resolve the blocking items before continuing.';
  return view;
}

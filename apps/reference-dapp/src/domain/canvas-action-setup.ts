// SPDX-License-Identifier: AGPL-3.0-only
import { liquidityDetails, type ReviewContext } from '@defi-workflow-engine/reference-linter';
import type { Workflow } from './initial-workflow';
import type { Command } from './commands';
import { createUniswapLiquidityNode, uniswapLiquidityDetails, uniswapLiquidityInputOf, type UniswapLiquidityInput, type UniswapLiquidityNetwork } from './uniswap-liquidity-authoring';
import { createSolanaLiquidityNode, solanaLiquidityDetails, solanaLiquidityInputOf } from './solana-liquidity-authoring';
import { canvasAddCommand } from './canvas-authoring';
import { createLiquidityNode, type LiquidityInput } from './liquidity-authoring';
import { formatHumanAmount, swapDetails, inputSymbol, directionLabel, SWAP_DEFAULT_SLIPPAGE_BPS, type Direction } from './swap-authoring';
import { ROBINHOOD_NETWORK } from './asset-catalogs';
import { networkIdentity } from './network-registry';
import { createRouterNode, routerDetails, routerInputForNetworks, routerInputOf, routerTokensOf, ROUTER_NETWORK_OPTIONS, type RouterBridgeInput } from './router-authoring';
import { createBridgeNode, bridgeDetails } from './bridge-authoring';
import { shellChainLabel } from './product-shell';
import { editorReducer, type EditorState } from './editor';
import { createAuthoredSupply, createAuthoredBorrow, createAuthoredRepay, createAuthoredWithdraw, supplyDetails, borrowDetails, repayDetails, withdrawDetails } from './supply-authoring';
import { lendingDetails, lendingNodeInput } from './lending-authoring';
import { createAuthoredTransfer, transferDetails } from './robinhood-transfer-authoring';
import { singleAmountProposalTarget } from './composer-presentation';
import { createCryptoActionNode, cryptoInputOf, cryptoProfile, canSelectCryptoAssets, defaultPoolRange, type CryptoSelection, type CryptoSelections, type CryptoActionInput, type FollowOnSelection } from './crypto-action-picker';
import { robinhoodFullRange, ROBINHOOD_LIQUIDITY_DEFAULT_FEE } from './robinhood-liquidity-authoring';
import { checkRecipient } from './recipient-address';
import { checkDestinationAddress } from './destination-wallet';
import { UNIVERSAL_NETWORKS, whereAvalanche, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { DEFAULT_SLIPPAGE } from './slippage-policy';
import { solanaLendingMarketOption } from './solana-lending-authoring';
import { canonicalContent } from './step-content';
import { abbreviatedAssetReference, createUniversalBridgeFromInput, universalBridgeDetails, universalCanvasInput, universalCanvasPair, universalInputOf, resolveUniversalAsset, universalKeyOfCanvasLabel, UNIVERSAL_CANVAS_LABEL } from './universal-bridge-authoring';

/** Required-field authoring only, never an executable node or alternate workflow. */
/** `cryptoRecipient` (UX-001): the Send card's typed "To" text, committed only as the transfer's canonical `recipient` on Apply. */
/** `chat` (BUILD-FLOFI-PRODUCT-FIX-004): the card was drafted by the chat's plan (`EditorHistory.queuedSetups`); authoring only, like every other field. */
export type CanvasActionSetup = { readonly id: string; readonly amount: string; readonly chat?: true; readonly cryptoSelection?: CryptoSelection; readonly cryptoBeneficiary?: string; readonly cryptoRecipient?: string; readonly followOnIssue?: FollowOnSelection['issue'] } &
  /** `fee` (BUILD-FLOFI-PRODUCT-FIX-006, P03): the Uniswap v3 fee tier chosen for a catalog-network pool (the default tier when absent). */
  ({ readonly action: 'pool'; readonly input: UniswapLiquidityInput; readonly fee?: number } |
  /** `stocks`: a Robinhood Chain catalog swap between a Stock Token and USDG. */
  { readonly action: 'swap'; readonly direction?: Direction; readonly stocks?: true } | { readonly action: 'bridge'; readonly networks?: CanvasBridgeNetworks } | { readonly action: 'withdraw' | 'transfer' } | { readonly action: 'supply' | 'borrow' | 'repay'; readonly beneficiary: string });
/**
 * Bridge drafts keep each network's asset reference independently. Assets outside certified fixed routes require a reviewed Universal Router proposal.
 */
/**
 * BTC-NATIVE-001: 'Bitcoin' as a destination is a Buy Bitcoin card on the universal router. BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): 'Bitcoin' as
 * a source is a Bitcoin-origin bridge (native BTC through Relay, the verified matrix only), run on the native BTC transfer flow, never the
 * account-wallet universal router.
 */
export type CanvasBridgeNetworks = { source: RouterBridgeInput['source'] | 'Solana' | 'Bitcoin'; destination: RouterBridgeInput['destination'] | 'Solana' | 'Bitcoin'; inputAsset?: string; outputAsset?: string };
const routerNetworks = (networks: CanvasBridgeNetworks): Pick<RouterBridgeInput, 'source' | 'destination'> => {
  if (networks.source === 'Solana' || networks.source === 'Bitcoin' || networks.destination === 'Solana' || networks.destination === 'Bitcoin') throw new Error('ROUTER_PAIR_UNSUPPORTED');
  return { source: networks.source, destination: networks.destination };
};
export type CanvasBridgeNetworkInputs = Readonly<Record<string, CanvasBridgeNetworks>>;
/** Reverse both asset identities with their networks. Input amounts remain authored input; estimates are never promoted to inputs by an inversion.
 *  (BUILD-FLOFI-BETA-UX-INTELLIGENCE-001: a card connected after a step may START from that step's estimate as an editable draft the person applies;
 *  domain/workflow-propagation.ts.) */
export function invertCanvasBridgeNetworks(networks: CanvasBridgeNetworks): CanvasBridgeNetworks | null {
  const tokens = routerTokensOf(networks);
  const pair = universalCanvasPair(networks), defaults = pair ? universalCanvasInput(pair, '1', networks) : null;
  const inputAsset = networks.outputAsset ?? tokens?.destinationToken ?? defaults?.outputAsset;
  const outputAsset = networks.inputAsset ?? tokens?.token ?? defaults?.inputAsset;
  const reversed = { source: networks.destination, destination: networks.source,
    ...inputAsset ? { inputAsset } : {}, ...outputAsset ? { outputAsset } : {} };
  return universalCanvasPair(reversed) || Object.values(ROUTER_NETWORK_OPTIONS).some(o => o.source === reversed.source && o.destination === reversed.destination)
    ? reversed as CanvasBridgeNetworks : null;
}
/** UX-001: an authored Send card's edited "To" text (like an amount draft); Apply commits it to that node's canonical `recipient`. */
export type CanvasRecipientInputs = Readonly<Record<string, string>>;
/** Certified Router endpoints plus Solana (universal Bridge cards only; an authored Router card's picker never lists it). */
export const CANVAS_BRIDGE_NETWORK_OPTIONS = {
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P02): Bitcoin (native BTC through Relay) is a universal source too.
  source: [...Object.values(ROUTER_NETWORK_OPTIONS).map(option => option.source), 'Solana' as const, 'Bitcoin' as const],
  // BTC-NATIVE-001: Bitcoin (native BTC, Buy Bitcoin) is a universal destination only.
  // BUILD-FLOFI-AVALANCHE-001: so is Avalanche, where the build registers it.
  destination: [...Object.values(ROUTER_NETWORK_OPTIONS).map(option => option.destination), 'Solana' as const, 'Bitcoin' as const, ...whereAvalanche('Avalanche' as const)],
} as const;
/** "USDC → USDC", or (BUILD-RH-002) "USDC → USDG" into Robinhood Chain; Solana pairs use the universal stablecoin defaults; anything else stays neutral USDC. */
export function bridgePairLabel(networks: CanvasBridgeNetworks): string {
  // Universal first: `routerNetworks` refuses Solana, and a half-chosen draft must never crash the Canvas.
  if (networks.inputAsset || networks.outputAsset) return `${bridgeAssetLabel(networks.source, networks.inputAsset ?? routerTokensOf(networks)?.token ?? 'USDC')} → ${bridgeAssetLabel(networks.destination, networks.outputAsset ?? routerTokensOf(networks)?.destinationToken ?? 'USDC')}`;
  const universal = universalCanvasPair(networks);
  if (universal) { const input = universalCanvasInput(universal, '1'); return `${input.inputAsset} → ${input.outputAsset}`; }
  const tokens = routerTokensOf(networks);
  return tokens ? `${tokens.token} → ${tokens.destinationToken}` : 'USDC → USDC';
}
/** Display metadata never substitutes for the selected network-bound identity. FIX-06: an asset the loaded catalogs cannot name shows a
 * truthful abbreviated reference (never the full contract overflowing the card, never a guessed symbol). */
export function bridgeAssetLabel(network: string, reference: string): string {
  const abbreviated = (value: string) => { const explicit = /^([^@\s]+)@([0-9]{1,2})$/.exec(value.trim());
    return explicit ? abbreviatedAssetReference(explicit[1]!, Number(explicit[2])) : value; };
  try { const { symbol } = resolveUniversalAsset(universalKeyOfCanvasLabel(network)!, reference); return symbol === 'TOKEN' ? abbreviated(reference) : symbol; }
  catch { return abbreviated(reference); }
}
export function universalCanvasNetworks(details: NonNullable<ReturnType<typeof universalBridgeDetails>>): CanvasBridgeNetworks {
  const input = universalInputOf(details);
  return { source: UNIVERSAL_CANVAS_LABEL[input.source], destination: UNIVERSAL_CANVAS_LABEL[input.destination], inputAsset: input.inputAsset, outputAsset: input.outputAsset } as CanvasBridgeNetworks;
}
export function bridgeSetupNetworks(setup: Extract<CanvasActionSetup, { action: 'bridge' }>): CanvasBridgeNetworks {
  return setup.networks ?? { source: ROUTER_NETWORK_OPTIONS.testnet.source, destination: ROUTER_NETWORK_OPTIONS.testnet.destination };
}
export function canvasAmountReviewValue(amount: string | undefined, networks?: CanvasBridgeNetworks) {
  return networks && amount !== undefined ? JSON.stringify([amount, networks.source, networks.destination, networks.inputAsset, networks.outputAsset]) : amount;
}
export function setupReviewValue(setup: CanvasActionSetup) { return setup.action === 'pool' ? JSON.stringify(setup.fee === undefined ? setup.input : { ...setup.input, fee: setup.fee }) : setup.action === 'swap' && setup.direction ? JSON.stringify([setup.amount, setup.direction]) : setup.action === 'bridge' ? canvasAmountReviewValue(setup.amount, setup.networks)! : setup.amount; }
export function cryptoSetupInput(setup: CanvasActionSetup): CryptoActionInput {
  if (!setup.cryptoSelection) throw new Error('ACTION_SELECTION_REQUIRED');
  return { selection: setup.cryptoSelection, amount: setup.action === 'pool' ? setup.input.maxUsdc : setup.amount,
    slippage: setup.action === 'pool' ? setup.input.slippage : setup.action === 'swap' ? String(SWAP_DEFAULT_SLIPPAGE_BPS) : DEFAULT_SLIPPAGE, ...(setup.cryptoBeneficiary ? { beneficiary: setup.cryptoBeneficiary } : 'beneficiary' in setup ? { beneficiary: setup.beneficiary } : {}),
    ...(setup.cryptoSelection.action === 'transfer' && setup.cryptoRecipient !== undefined ? { recipient: setup.cryptoRecipient } : {}),
    ...(setup.action === 'pool' ? { secondAmount: setup.input.maxWeth, rangeUnit: setup.input.rangeUnit, lower: setup.input.lower, upper: setup.input.upper,
      ...(setup.fee !== undefined && networkIdentity(setup.cryptoSelection.network)?.catalog ? { fee: setup.fee } : {}) } : {}) };
}
export function actionReviewValue(setup: CanvasActionSetup | null, id: string, amount: string | undefined, bridge?: CanvasBridgeNetworks, selection?: CryptoSelection, recipient?: string) {
  if (setup?.id === id) return setup.cryptoSelection ? JSON.stringify(cryptoSetupInput(setup)) : setupReviewValue(setup);
  const value = selection ? JSON.stringify([amount, selection]) : canvasAmountReviewValue(amount, bridge);
  // A reviewed proposal is current only for the exact typed destination too.
  return recipient === undefined || value === undefined ? value : JSON.stringify([value, recipient]);
}
/** UX-001: the canonical recipient an edited "To" text authors on `network`; an empty or malformed destination never reaches a command. */
function recipientEdit(network: string, text: string | undefined): { recipient?: string } {
  if (text === undefined) return {};
  const check = checkRecipient(network, text);
  if (!check.ok) throw new Error(check.code);
  return { recipient: check.recipient };
}
export type CanvasAmountInputs = Readonly<Record<string, string>>;

/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P04): a step the chat drafted for the Canvas before its amount is known: the same required-field authoring card the
 * toolbox starts (`CanvasActionSetup`), without an id until the Editor takes it. Never an executable node: it becomes a step only when the owner
 * applies it with a positive amount, and while one exists nothing can be simulated (`canvasAuthoringIncomplete`).
 */
type WithoutId<T> = T extends unknown ? Omit<T, 'id' | 'chat'> : never;
export type CanvasSetupDraft = WithoutId<CanvasActionSetup>;
/** Bounds of a stored or received draft: an amount as the cards type it, short labels, at most a workflow's steps. */
const DRAFT_TEXT = /^\P{Cc}{1,128}$/u, DRAFT_AMOUNT = /^(?:0|[1-9][0-9]{0,29})(?:\.[0-9]{1,30})?$/;
export const CANVAS_SETUP_DRAFT_LIMIT = 8;
/** The network of the fixed USDC ⇄ WETH swap command (`ADD_SWAP`), as the cards name it. Drafts exist in the public Mainnet-only product alone, where that swap is Base's. */
export const FIXED_SWAP_NETWORK = 'Base';
const draftText = (value: unknown): value is string => typeof value === 'string' && DRAFT_TEXT.test(value);
const optionalText = (value: unknown) => value === undefined || value === '' || draftText(value);
/**
 * The draft a chat-planned step leaves on the Canvas, or null when a card cannot hold it exactly (a pool, a legacy route, a stated slippage,
 * provider, position or another recipient of a bridge): FloFi then asks instead of dropping what the person said. `amount` is the person's own
 * amount, or '0' (the card's "no amount yet"): never a number FloFi chose. `second`: the same for a pool's other token.
 */
export function setupDraftOfCommand(command: Command, amount: string, second = '0'): CanvasSetupDraft | null {
  if (!DRAFT_AMOUNT.test(amount) || !DRAFT_AMOUNT.test(second)) return null;
  if (command.type === 'ADD_UNIVERSAL_BRIDGE') {
    const input = command.input;
    if (input.recipient !== '' || input.routing !== 'BEST' || input.slippage !== DEFAULT_SLIPPAGE) return null;
    return { action: 'bridge', amount, networks: { source: UNIVERSAL_CANVAS_LABEL[input.source], destination: UNIVERSAL_CANVAS_LABEL[input.destination],
      inputAsset: input.inputAsset, outputAsset: input.outputAsset } as CanvasBridgeNetworks };
  }
  if (command.type === 'ADD_ROUTER_BRIDGE') {
    const input = command.input;
    return input.recipient !== '' || input.routing !== 'AUTO' || input.slippage !== DEFAULT_SLIPPAGE || routerTokensOf(input)?.token !== input.token ? null
      : { action: 'bridge', amount, networks: { source: input.source, destination: input.destination } };
  }
  // Base's fixed USDC ⇄ WETH swap: the same pair on the card's own pickers (default slippage, as the card applies it).
  if (command.type === 'ADD_SWAP') {
    if (command.slippage !== String(SWAP_DEFAULT_SLIPPAGE_BPS)) return null;
    const [from, to] = command.direction === 'USDC_TO_WETH' ? ['USDC', 'WETH'] : ['WETH', 'USDC'];
    const selection: CryptoSelection = { action: 'swap', network: FIXED_SWAP_NETWORK, from, to };
    return cryptoProfile(selection) ? { action: 'swap', amount, cryptoSelection: selection } : null;
  }
  // A Solana swap: the card's own network and token pickers hold it (the person stated no slippage, so the card's default applies when they apply it).
  if (command.type === 'ADD_SOLANA_SWAP') {
    const selection: CryptoSelection = { action: 'swap', network: command.input.network, from: command.input.from, to: command.input.to };
    return cryptoProfile(selection) ? { action: 'swap', amount, cryptoSelection: selection } : null;
  }
  // An Aave V3 step and a send: the same selection the card's own pickers hold (network, asset; the beneficiary or the typed recipient).
  if (command.type === 'ADD_SUPPLY' || command.type === 'ADD_BORROW' || command.type === 'ADD_REPAY') {
    const action = command.type === 'ADD_SUPPLY' ? 'supply' : command.type === 'ADD_BORROW' ? 'borrow' : 'repay';
    return { action, amount, beneficiary: command.input.beneficiary, cryptoSelection: { action, network: command.input.network, from: command.input.asset } };
  }
  if (command.type === 'ADD_WITHDRAW') return { action: 'withdraw', amount, cryptoSelection: { action: 'withdraw', network: command.input.network, from: command.input.asset } };
  if (command.type === 'ADD_RH_TRANSFER') {
    const input = command.input;
    return input.recipient === 'CONNECTED_OWNER' || input.decimals !== undefined || input.program !== undefined ? null
      : { action: 'transfer', amount, cryptoRecipient: input.recipient, cryptoSelection: { action: 'transfer', network: input.network, from: input.asset } };
  }
  if (command.type !== 'ADD_CRYPTO_ACTION') return null;
  const { selection, beneficiary, recipient, slippage } = command.input, action = selection.action;
  // BUILD-FLOFI-PRODUCT-FIX-010 (P09): a pool of two tokens on a network of the token catalogs, as the toolbox's own pool card holds it: both amounts, the fee tier and the range.
  if (action === 'pool') {
    const chain = networkIdentity(selection.network)?.catalog ? networkIdentity(selection.network)!.chain : null, { fee, lower, upper, rangeUnit } = command.input;
    if (!chain || !selection.to || command.input.position !== undefined || (rangeUnit ?? 'TICK') !== 'TICK' || (lower === undefined) !== (upper === undefined)) return null;
    const full = robinhoodFullRange(fee ?? ROBINHOOD_LIQUIDITY_DEFAULT_FEE, chain);
    return validSetupDraft({ action, amount: '0', cryptoSelection: selection, ...fee === undefined ? {} : { fee },
      input: { ...POOL_CARD, maxUsdc: amount, maxWeth: second, lower: lower ?? String(full.tickLower), upper: upper ?? String(full.tickUpper), slippage } });
  }
  if (command.input.amountMode !== undefined || command.input.position !== undefined || command.input.secondAmount !== undefined) return null;
  if (slippage !== (action === 'swap' ? String(SWAP_DEFAULT_SLIPPAGE_BPS) : DEFAULT_SLIPPAGE)) return null;
  const kept = { amount, cryptoSelection: selection, ...(beneficiary ? { cryptoBeneficiary: beneficiary } : {}), ...(recipient !== undefined ? { cryptoRecipient: recipient } : {}) };
  return action === 'supply' || action === 'borrow' || action === 'repay' ? { ...kept, action, beneficiary: beneficiary ?? '' } : { ...kept, action };
}
/** What the toolbox's own pool card starts with: its selection names the network, so the form's fixed pair is never read. */
const POOL_CARD = { network: 'Base Sepolia', rangeUnit: 'TICK' } as const;
const POOL_FEES: readonly unknown[] = [100, 500, 3000, 10000], TICK = /^-?(?:0|[1-9][0-9]{0,5})$/;
/** A pool draft (`validSetupDraft`): the selection the catalogs know, both amounts, a range in whole ticks and a standard fee tier. */
function validPoolDraft(v: Record<string, unknown>): CanvasSetupDraft | null {
  const s = v.cryptoSelection as Record<string, unknown> | undefined, i = v.input as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object' || s.action !== 'pool' || !draftText(s.network) || !draftText(s.from) || !draftText(s.to) || !i || typeof i !== 'object' || v.fee !== undefined && !POOL_FEES.includes(v.fee)) return null;
  const amount = (value: unknown): value is string => typeof value === 'string' && DRAFT_AMOUNT.test(value), tick = (value: unknown): value is string => typeof value === 'string' && TICK.test(value);
  if (!amount(i.maxUsdc) || !amount(i.maxWeth) || i.rangeUnit !== 'TICK' || !tick(i.lower) || !tick(i.upper) || Number(i.lower) >= Number(i.upper) || typeof i.slippage !== 'string' || !/^[1-9][0-9]{0,3}$/.test(i.slippage)) return null;
  const selection = { action: 'pool', network: s.network, from: s.from, to: s.to } as CryptoSelection;
  if (!networkIdentity(s.network)?.catalog || !cryptoProfile(selection)) return null;
  return { action: 'pool', amount: '0', cryptoSelection: selection, ...v.fee === undefined ? {} : { fee: v.fee as number }, input: { ...POOL_CARD, maxUsdc: i.maxUsdc, maxWeth: i.maxWeth, lower: i.lower, upper: i.upper, slippage: i.slippage } };
}
/** A draft read back from this browser's storage, or null: only the fields a card holds, each bounded; nothing here is authority for anything. */
export function validSetupDraft(value: unknown): CanvasSetupDraft | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.amount !== 'string' || !DRAFT_AMOUNT.test(v.amount) || !optionalText(v.cryptoBeneficiary) && v.cryptoBeneficiary !== '' || !(v.cryptoRecipient === undefined || v.cryptoRecipient === '' || draftText(v.cryptoRecipient))) return null;
  if (v.action === 'pool') return validPoolDraft(v);
  const kept = { amount: v.amount, ...(typeof v.cryptoBeneficiary === 'string' && v.cryptoBeneficiary ? { cryptoBeneficiary: v.cryptoBeneficiary } : {}),
    ...(typeof v.cryptoRecipient === 'string' ? { cryptoRecipient: v.cryptoRecipient } : {}) };
  if (v.action === 'bridge') {
    const n = v.networks as Record<string, unknown> | undefined;
    if (!n || typeof n !== 'object' || v.cryptoSelection !== undefined) return null;
    if (!(CANVAS_BRIDGE_NETWORK_OPTIONS.source as readonly unknown[]).includes(n.source) || !(CANVAS_BRIDGE_NETWORK_OPTIONS.destination as readonly unknown[]).includes(n.destination)
      || !optionalText(n.inputAsset) || !optionalText(n.outputAsset)) return null;
    return { action: 'bridge', amount: v.amount, networks: { source: n.source, destination: n.destination, ...(n.inputAsset ? { inputAsset: n.inputAsset } : {}),
      ...(n.outputAsset ? { outputAsset: n.outputAsset } : {}) } as CanvasBridgeNetworks };
  }
  if (!(['swap', 'withdraw', 'transfer', 'supply', 'borrow', 'repay'] as readonly unknown[]).includes(v.action)) return null;
  const s = v.cryptoSelection as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object' || s.action !== v.action || !draftText(s.network) || !draftText(s.from) || !optionalText(s.to) || !optionalText(s.protocol) || !optionalText(s.market)) return null;
  const selection = { action: s.action, network: s.network, from: s.from, ...(s.to ? { to: s.to } : {}), ...(s.protocol ? { protocol: s.protocol } : {}),
    ...(s.market ? { market: s.market } : {}) } as CryptoSelection;
  // The selection must be one the catalogs know today: a stored card never names a network or asset the product no longer has.
  if (!cryptoProfile(selection)) return null;
  if (v.action === 'supply' || v.action === 'borrow' || v.action === 'repay')
    return typeof v.beneficiary === 'string' && (v.beneficiary === '' || draftText(v.beneficiary)) ? { ...kept, cryptoSelection: selection, action: v.action, beneficiary: v.beneficiary } : null;
  return v.action === 'swap' || v.action === 'withdraw' || v.action === 'transfer' ? { ...kept, cryptoSelection: selection, action: v.action } : null;
}

/**
 * A drafted card as this browser keeps it: the card's own fields, with an amount still being typed ("", "1.") kept as "none yet" so a reload never
 * drops the plan's other cards. Null when the card holds something storage does not keep.
 */
export function storableSetupDraft(card: CanvasSetupDraft): CanvasSetupDraft | null {
  const typed = (value: string) => DRAFT_AMOUNT.test(value) ? value : '0';
  if (card.action === 'pool') return validSetupDraft({ ...card, input: { ...card.input, maxUsdc: typed(card.input.maxUsdc), maxWeth: typed(card.input.maxWeth) } });
  const kept = { ...card, amount: DRAFT_AMOUNT.test(card.amount) ? card.amount : '0' };
  // A recipient still being typed or pasted with stray characters is not kept; the card is (one dropped card would reorder the plan).
  return validSetupDraft(kept) ?? (card.cryptoRecipient !== undefined ? validSetupDraft({ ...kept, cryptoRecipient: '' }) : null);
}

export function amountCommandTarget(command: Command, workflow?: Workflow, preferredId?: string) {
  if (command.type === 'SET_CRYPTO_ACTION') return { id: command.nodeId, amount: command.input.amount };
  if (command.type === 'SET_SWAP_AMOUNT') return { id: command.nodeId, amount: command.amount };
  if (command.type === 'SET_ROUTER_BRIDGE' || command.type === 'SET_BRIDGE' || command.type === 'SET_UNIVERSAL_BRIDGE') return { id: command.nodeId, amount: command.input.amount };
  if (command.type === 'SET_SUPPLY' || command.type === 'SET_BORROW' || command.type === 'SET_REPAY' || command.type === 'SET_WITHDRAW' || command.type === 'SET_RH_TRANSFER') return { id: command.nodeId, amount: command.input.amount };
  if (command.type === 'AUTHOR_LENDING' && workflow) {
    const id = singleAmountProposalTarget(workflow, command, preferredId);
    if (id) return { id, amount: id === 'lending-supply' ? command.input.supply : command.input.borrow };
  }
  return null;
}

export function canvasAuthoringIncomplete(setup: CanvasActionSetup | null, inputs: CanvasAmountInputs) {
  return setup !== null || Object.keys(inputs).length > 0;
}

/** BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: the Aave cards whose ordinary amount edit applies on Enter, exactly like Swap and Bridge. */
export const DIRECT_AMOUNT_LENDING_ACTIONS: readonly string[] = Object.freeze(['supply', 'borrow', 'repay', 'withdraw']);
/**
 * P0 workflow execution: the Canvas cards whose amount, reserve/network pick and (for a Send) recipient apply directly — Enter, leaving the card,
 * or a pause after typing — exactly like Swap and Bridge, whether the card was just added from the toolbox or is already a step.
 */
export const DIRECT_EDIT_ACTIONS: readonly string[] = Object.freeze([...DIRECT_AMOUNT_LENDING_ACTIONS, 'asset.transfer']);
/**
 * Whether a Canvas card's edit needs a reviewed proposal instead of applying directly (`commitCanvasAmount`). P0 workflow execution: only an
 * EXTERNAL proposal already waiting for this card (one the chat or a channel proposed) keeps its own Review/Apply — the owner's own typing, a
 * reserve or network picked on the card, and a Send's amount or recipient apply directly. A reserve change cannot re-denominate silently: picking
 * another asset clears the amount (`editor-history` EDIT_CRYPTO_SELECTION), so the owner types the amount in the new asset before it applies.
 * Every direct edit is one COMMAND through the history guard: a new workflow revision, a stale Simulation and Review, nothing signed or sent.
 */
export function amountEditNeedsReview(_actionType: string, edit: { readonly reserveDraft?: boolean; readonly proposalPending: boolean }): boolean {
  return edit.proposalPending;
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): a typed amount that is complete, so it is applied automatically after a pause (Enter is never required). An
 * unfinished text ("", "1.", "1,234") waits for the rest of it, and an invalid one is never applied (the card shows why). The field keeps the
 * owner's own text while they are in it ("1.50" stays "1.50" after it is applied as 1.5).
 */
export const COMPLETE_TYPED_AMOUNT = /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

/** What the owner typed or chose on a saved pool card and its settings, over the saved step (absent: as saved). Authoring text only. */
export type PoolEdit = { readonly amount?: string; readonly secondAmount?: string; readonly network?: UniswapLiquidityNetwork; readonly rangeUnit?: 'PRICE' | 'TICK';
  readonly lower?: string; readonly upper?: string; readonly slippage?: string; readonly fee?: number;
  /** The BUILD-006 Base position's own fields (minimums, ticks, recipient). */ readonly position?: Partial<LiquidityInput> };
/** P03: a saved position's bounds are never read again in the other unit (a tick is not a price): they are typed anew, or the saved ones return. */
export const otherUnitBounds = (saved: { readonly rangeUnit?: string | undefined; readonly lower?: string | undefined; readonly upper?: string | undefined }, rangeUnit: string) =>
  rangeUnit === (saved.rangeUnit ?? 'TICK') ? { lower: saved.lower ?? '', upper: saved.upper ?? '' } : { lower: '', upper: '' };
/** A saved Base position (`asset.liquidity.uniswap-v3`) as its settings form edits it, or null for any other step. */
export function savedLiquidityInput(node: Workflow['nodes'][number], context: ReviewContext): LiquidityInput | null {
  const saved = liquidityDetails(node, context);
  return saved && { weth: formatHumanAmount(saved.amountWeth, 'WETH', context), usdc: formatHumanAmount(saved.amountUsdc, 'USDC', context),
    minimumWeth: formatHumanAmount(saved.minimumWeth, 'WETH', context), minimumUsdc: formatHumanAmount(saved.minimumUsdc, 'USDC', context),
    tickLower: String(saved.tickLower), tickUpper: String(saved.tickUpper), recipient: saved.recipient };
}
/**
 * BUILD-FLOFI-PRODUCT-FIX-006 (P03): the one edit that makes a saved pool step exactly what its card and settings show: both maxima, the range, the
 * slippage, the fee tier and (`selection`) a pair or network picked on the card. Built from the saved step, so whatever was not touched stays as it
 * is; the position's own constructor validates it here and the editor validates it again. Throws the constructor's code when a field is not valid yet.
 */
export function poolEditCommand(workflow: Workflow, id: string, edit: PoolEdit, context: ReviewContext, selection?: CryptoSelection): Command {
  const node = workflow.nodes.find(item => item.nodeId === id);
  if (!node) throw new Error('Select an editable action.');
  const { amount, secondAmount, network, fee, position, ...settings } = edit;
  const base = { nodeId: id, source: 'CANVAS' as const, baseRevision: workflow.revision };
  const uniswap = selection ? null : uniswapLiquidityDetails(node), orca = selection || uniswap ? null : solanaLiquidityDetails(node);
  if (uniswap) {
    const input = { ...uniswapLiquidityInputOf(uniswap), ...settings, ...network ? { network } : {}, ...amount !== undefined ? { maxUsdc: amount } : {}, ...secondAmount !== undefined ? { maxWeth: secondAmount } : {} };
    createUniswapLiquidityNode('node-preview', input);
    return { ...base, type: 'SET_UNISWAP_LIQUIDITY', input };
  }
  if (orca) {
    const input = { ...solanaLiquidityInputOf(orca), ...settings, ...amount !== undefined ? { maxSol: amount } : {}, ...secondAmount !== undefined ? { maxDevUsdc: secondAmount } : {} };
    createSolanaLiquidityNode('node-preview', input);
    return { ...base, type: 'SET_SOLANA_LIQUIDITY', input };
  }
  const base006 = selection ? null : savedLiquidityInput(node, context);
  if (base006) {
    const input = { ...base006, ...position, ...amount !== undefined ? { weth: amount } : {}, ...secondAmount !== undefined ? { usdc: secondAmount } : {} };
    createLiquidityNode('node-preview', input, context);
    return { ...base, type: 'SET_LIQUIDITY', input };
  }
  const saved = cryptoInputOf(node);
  if (!saved || saved.selection.action !== 'pool') throw new Error('Select an editable action.');
  const next = selection ?? saved.selection, { fee: savedFee, ...kept } = saved, moved = next.network !== saved.selection.network;
  const tier = fee ?? (moved ? undefined : savedFee);
  const input: CryptoActionInput = { ...kept, ...moved ? defaultPoolRange(next.network) : {}, ...settings, selection: next, amount: amount ?? kept.amount,
    ...secondAmount !== undefined ? { secondAmount } : {}, ...tier !== undefined && networkIdentity(next.network)?.catalog ? { fee: tier } : {} };
  createCryptoActionNode('node-preview', input);
  return { ...base, type: 'SET_CRYPTO_ACTION', input };
}

export function canEditCanvasAmount(node: Workflow['nodes'][number], context: ReviewContext, workflow?: Workflow) {
  if (node.lockedParameters.length) return false;
  if (workflow && canSelectCryptoAssets(node, workflow)) return true;
  if (workflow && lendingDetails(workflow) && ['lending-supply', 'lending-borrow'].includes(node.nodeId)) return true;
  return Boolean(supplyDetails(node as Parameters<typeof supplyDetails>[0]) || borrowDetails(node as Parameters<typeof borrowDetails>[0]) || repayDetails(node as Parameters<typeof repayDetails>[0]) || withdrawDetails(node as Parameters<typeof withdrawDetails>[0]) || swapDetails(node, context) || routerDetails(node) ||
    (bridgeDetails(node) && !node.inputs.some(input => input.kind === 'OUTPUT_REFERENCE')) || universalBridgeDetails(node));
}

export function canvasAmountCommand(state: EditorState, setup: CanvasActionSetup | null, inputs: CanvasAmountInputs, id: string, context: ReviewContext, bridgeNetworks: CanvasBridgeNetworkInputs = {}, cryptoSelections: CryptoSelections = {}, recipients: CanvasRecipientInputs = {}) {
  let command: Command;
  /** Set when an amount-only edit is rebuilt from the action's own crypto input: everything but the amount must come back unchanged. */
  let amountOnly: { readonly before: Workflow['nodes'][number]; readonly input: CryptoActionInput } | null = null;
  if (setup?.id === id) {
    if (setup.followOnIssue) throw new Error('FOLLOW_ON_SELECTION_REQUIRED');
    if (setup.cryptoSelection) {
      const input: CryptoActionInput = cryptoSetupInput(setup);
      // A Send to a recipient-capable network requires its typed destination; owner-only networks stay CONNECTED_OWNER.
      if (setup.cryptoSelection.action === 'transfer') {
        const check = checkRecipient(setup.cryptoSelection.network, setup.cryptoRecipient);
        if (!check.ok) throw new Error(check.code);
        delete input.recipient;
        if (check.recipient !== 'CONNECTED_OWNER') input.recipient = check.recipient;
      }
      createCryptoActionNode('node-preview', input);
      command = { type: 'ADD_CRYPTO_ACTION', input, source: 'CANVAS', baseRevision: state.workflow.revision };
    } else {
    command = setup.action === 'pool'
      ? { type: 'ADD_UNISWAP_LIQUIDITY', input: setup.input, source: 'CANVAS', baseRevision: state.workflow.revision }
      : canvasAddCommand(setup.action, state.workflow.revision, 'beneficiary' in setup ? setup.beneficiary : null, setup.amount);
    if (command.type === 'ADD_SWAP' && setup.action === 'swap' && setup.direction) command = { ...command, direction: setup.direction };
    // Preserve certified routes; a different network or asset pair explicitly authors a new Universal Router proposal.
    const universal = setup.action === 'bridge' ? universalCanvasPair(bridgeSetupNetworks(setup)) : null;
    if (universal && setup.action === 'bridge') command = { type: 'ADD_UNIVERSAL_BRIDGE', input: { ...universalCanvasInput(universal, setup.amount, bridgeSetupNetworks(setup)),
      recipient: bridgeDestination(universal.destination, recipients[id], '') }, source: 'CANVAS', baseRevision: state.workflow.revision };
    else if (command.type === 'ADD_ROUTER_BRIDGE' && setup.action === 'bridge') {
      const input = routerInputForNetworks(command.input, routerNetworks(bridgeSetupNetworks(setup))), key = universalKeyOfCanvasLabel(input.destination);
      command = { ...command, input: { ...input, recipient: key ? bridgeDestination(key, recipients[id], input.recipient) : input.recipient } };
    }
    }
  }
  else {
    const node = state.workflow.nodes.find(item => item.nodeId === id);
    if (!node || !canEditCanvasAmount(node, context, state.workflow) || inputs[id] === undefined) throw new Error('Select an editable action.');
    const amount = inputs[id];
    // An amount cleared for a new asset (BUILD AAVE-V3-CARD-CATALOG-FIX-001) asks for an amount, never "cannot be combined".
    if (!amount.trim()) throw new Error('AMOUNT_REQUIRED');
    const base = { nodeId: id, source: 'CANVAS' as const, baseRevision: state.workflow.revision };
    const lending = lendingDetails(state.workflow);
    const router = routerDetails(node), bridge = bridgeDetails(node), supply = lending ? null : supplyDetails(node as Parameters<typeof supplyDetails>[0]), borrow = lending ? null : borrowDetails(node as Parameters<typeof borrowDetails>[0]), repay = repayDetails(node as Parameters<typeof repayDetails>[0]), withdraw = withdrawDetails(node as Parameters<typeof withdrawDetails>[0]);
    const transfer = transferDetails(node as Parameters<typeof transferDetails>[0]);
    // P0 catalog reliability (2026-11-07, Arbitrum WETH → USDC 0.0012): an amount-only edit of a catalog or Solana action (no pair or network change
    // on the card) used to fall through to the legacy SET_SWAP_AMOUNT, which only knows the Base reference pair, and failed with INVALID_SWAP_NODE
    // ("cannot be combined"). Such an action is edited through its own crypto input: same pair, network and slippage, the new amount only.
    const own = cryptoInputOf(node);
    const legacyAmountOnly = !transfer && !(lending && (id === 'lending-supply' || id === 'lending-borrow')) && !borrow && !repay && !withdraw && !supply &&
      !router && !universalBridgeDetails(node) && !bridge;
    const selection = cryptoSelections[id] ?? (own && legacyAmountOnly && !swapDetails(node, context) ? own.selection : null);
    const cryptoInput = selection ? own : null;
    if (own && !cryptoSelections[id] && selection) amountOnly = { before: node, input: own };
    command = cryptoInput && selection ? { ...base, type: 'SET_CRYPTO_ACTION', input: { ...solanaLendingKept(cryptoInput, selection), selection, amount,
      ...(cryptoInput.selection.action === 'pool' && cryptoInput.selection.network !== selection.network ? defaultPoolRange(selection.network) : {}),
      ...(cryptoInput.selection.action === 'transfer' ? recipientEdit(selection.network, recipients[id]) : {}) } }
      : transfer ? { ...base, type: 'SET_RH_TRANSFER', input: { ...transfer, amount, ...recipientEdit(transfer.network, recipients[id]) } }
      : lending && (id === 'lending-supply' || id === 'lending-borrow')
      ? { type: 'AUTHOR_LENDING', input: lendingNodeInput(state.workflow, id, amount), source: 'CANVAS', baseRevision: state.workflow.revision }
      : borrow ? { ...base, type: 'SET_BORROW', input: { ...borrow, amount } }
      : repay ? { ...base, type: 'SET_REPAY', input: { ...repay, amount } }
      : withdraw ? { ...base, type: 'SET_WITHDRAW', input: { ...withdraw, amount } }
      : supply ? { ...base, type: 'SET_SUPPLY', input: { ...supply, amount } }
      // BUILD-FLOFI-MAINNET-EXEC-002: a re-pointed Router card keeps its recipient only within the same ecosystem (a 0x address cannot receive on
      // Solana); across ecosystems it delivers to the owner's destination wallet unless one is typed on the card (`bridgeDestination`).
      : router && universalCanvasPair(bridgeNetworks[id] ?? router) ? (() => { const pair = universalCanvasPair(bridgeNetworks[id] ?? router)!;
        return { ...base, type: 'SET_UNIVERSAL_BRIDGE' as const, input: { ...universalCanvasInput(pair, amount, bridgeNetworks[id]),
          recipient: bridgeDestination(pair.destination, recipients[id], keptBridgeRecipient({ source: universalKeyOfCanvasLabel(router.source), destination: universalKeyOfCanvasLabel(router.destination),
            recipient: router.recipient }, pair.source, pair.destination)), slippage: router.slippage } }; })()
      : router ? (() => { const input = routerInputForNetworks({ ...routerInputOf(router), amount }, routerNetworks(bridgeNetworks[id] ?? router)), key = universalKeyOfCanvasLabel(input.destination);
        return { ...base, type: 'SET_ROUTER_BRIDGE' as const, input: { ...input, recipient: key ? bridgeDestination(key, recipients[id], input.recipient) : input.recipient } }; })()
      : universalBridgeDetails(node) ? (() => { const details = universalBridgeDetails(node)!, draft = bridgeNetworks[id];
        const source = draft ? universalKeyOfCanvasLabel(draft.source)! : details.source, destination = draft ? universalKeyOfCanvasLabel(draft.destination)! : details.destination;
        const kept = keptBridgeRecipient(details, source, destination);
        return { ...base, type: 'SET_UNIVERSAL_BRIDGE' as const, input: { ...universalInputOf(details), ...(draft ? { source, destination, inputAsset: draft.inputAsset!, outputAsset: draft.outputAsset! } : {}), amount,
          recipient: bridgeDestination(destination, recipients[id], kept) } }; })()
      : bridge ? { ...base, type: 'SET_BRIDGE', input: { amount, slippageBps: String(bridge.slippageBps) } }
        : { ...base, type: 'SET_SWAP_AMOUNT', amount };
  }
  if (command.type === 'ADD_UNISWAP_LIQUIDITY') createUniswapLiquidityNode('node-preview', command.input);
  // P0 catalog reliability: an edited catalog action's field error (e.g. more decimals than its asset has) is named, not reduced to INVALID_COMMAND.
  if (command.type === 'SET_CRYPTO_ACTION') createCryptoActionNode('node-preview', command.input);
  // Surface the existing constructor's field error before the command guard reduces it to INVALID_COMMAND.
  if (command.type === 'ADD_ROUTER_BRIDGE' || command.type === 'SET_ROUTER_BRIDGE') createRouterNode('node-preview', command.input);
  if (command.type === 'SET_BRIDGE') createBridgeNode('node-preview', command.input);
  if (command.type === 'ADD_UNIVERSAL_BRIDGE' || command.type === 'SET_UNIVERSAL_BRIDGE') createUniversalBridgeFromInput('node-preview', command.input);
  if (command.type === 'SET_SUPPLY' || command.type === 'ADD_SUPPLY') createAuthoredSupply('node-preview', command.input);
  if (command.type === 'SET_BORROW' || command.type === 'ADD_BORROW') createAuthoredBorrow('node-preview', command.input);
  if (command.type === 'SET_REPAY' || command.type === 'ADD_REPAY') createAuthoredRepay('node-preview', command.input);
  if (command.type === 'SET_WITHDRAW' || command.type === 'ADD_WITHDRAW') createAuthoredWithdraw('node-preview', command.input);
  if (command.type === 'SET_RH_TRANSFER' || command.type === 'ADD_RH_TRANSFER') createAuthoredTransfer('node-preview', command.input);
  const preview = editorReducer(state, command, context);
  if (preview.error) throw new Error(preview.error);
  if (amountOnly) {
    // Review guard: an amount-only edit rebuilt from the action's own input must keep its network, adapter, protocols, pair, slippage and range.
    // Anything the input does not carry would be lost on rebuild, so a difference refuses the edit instead of silently changing the action.
    // V2-QA-014: compared by content (`canonicalContent`), never by raw key order: a workflow restored from PostgreSQL (a saved plan's jsonb
    // column) has its object keys reordered, and was refused here ("cannot be applied without changing other settings") although nothing differed.
    // V2-QA-014 (security review): the stored step must also be exactly its own input's construction (content, links aside). Then the rebuild with
    // the new amount can only change amount-derived fields, for every action; a step stored with anything else (e.g. a liquidity minimum that
    // is not the constructor's) is refused, never silently reset to the constructor's value.
    const own = (() => { try { return createCryptoActionNode(id, amountOnly.input); } catch { return null; } })();
    if (!own || canonicalContent({ ...own, dependencies: [] }) !== canonicalContent({ ...amountOnly.before, dependencies: [] })) throw new Error('ACTION_EDIT_CHANGES_SETTINGS');
    const after = preview.workflow.nodes.find(item => item.nodeId === id), rebuilt = after ? cryptoInputOf(after) : null;
    const settings = (value: CryptoActionInput | null) => value ? canonicalContent({ ...value, amount: null }) : null;
    // A swap is compared whole: every field but its exact input amount (and the matching MAXIMUM_INPUT cap) must be byte-identical, so asset
    // identities (address, decimals, native id, official id), outputs, capabilities, policies and bounds can never be silently rewritten.
    // A WETH9 wrap/unwrap guarantees exactly its input (1:1), so a minimum equal to the node's own input amount is amount-derived too.
    const swapShape = (node: Workflow['nodes'][number]) => {
      const amountIn = node.inputs.find(input => input.name === 'amount-in' && input.kind === 'QUANTITY') as { value: { amount: string } } | undefined;
      return canonicalContent({ ...node,
        inputs: node.inputs.map(input => input.name === 'amount-in' && input.kind === 'QUANTITY' ? { ...input, value: { ...input.value, amount: null } } : input),
        userConstraints: node.userConstraints.map(c => c.kind === 'MAXIMUM_INPUT' ? { ...c, quantity: { ...c.quantity, amount: null } } : c),
        expectedOutputs: node.expectedOutputs.map(output => amountIn && output.minimumAmount === amountIn.value.amount ? { ...output, minimumAmount: 'AMOUNT_IN' } : output),
        // The amount's editing ceiling is max(amount, the constructor's constant): amount-derived for a very large amount (review fix).
        editableBounds: node.editableBounds.map(bound => bound.parameterName === 'amount-in' ? { ...bound, maximumAmount: null } : bound) });
    };
    if (after && after.actionType === 'asset.swap.exact-input' && swapShape(after) !== swapShape(amountOnly.before)) throw new Error('ACTION_EDIT_CHANGES_SETTINGS');
    if (!after || after.chainId !== amountOnly.before.chainId || after.actionType !== amountOnly.before.actionType ||
        canonicalContent(after.adapterConstraints) !== canonicalContent(amountOnly.before.adapterConstraints) ||
        canonicalContent(after.userConstraints.filter(c => c.kind !== 'MAXIMUM_INPUT')) !== canonicalContent(amountOnly.before.userConstraints.filter(c => c.kind !== 'MAXIMUM_INPUT')) ||
        settings(rebuilt) !== settings(amountOnly.input)) throw new Error('ACTION_EDIT_CHANGES_SETTINGS');
  }
  // An unfinished new card must never silently replace already-authored actions on acceptance.
  if (setup?.id === id && state.workflow.nodes.some(node => !node.actionType.startsWith('mock-') &&
    !preview.workflow.nodes.some(candidate => candidate.nodeId === node.nodeId))) throw new Error('ACTION_REQUIRES_SEPARATE_WORKFLOW');
  return command;
}

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending card re-pointed to another protocol or market keeps its amount mode (FULL repay /
 * withdraw stays the owner's choice) but never an explicit position: a Kamino obligation or a Jupiter Lend vault position belongs to its own
 * market, so the new market starts from the owner's DEFAULT position (resolved and bound at Simulate). A card moved off Solana lending (an Aave
 * network) keeps neither: FULL and a position exist only on a Solana lending step, so carrying them would make the Aave edit fail.
 */
export function solanaLendingKept(input: CryptoActionInput, selection: CryptoSelection): CryptoActionInput {
  const leaves = selection.protocol === undefined, moved = leaves || input.selection.protocol !== selection.protocol || input.selection.market !== selection.market;
  if (!moved || (input.position === undefined && (!leaves || input.amountMode === undefined))) return input;
  const kept: CryptoActionInput = { ...input };
  delete kept.position;
  if (leaves) delete kept.amountMode;
  return kept;
}
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending step's Settings change of its amount mode (`FULL`, or null for EXACT) or its
 * position (an explicit base58 address, or null for the owner's DEFAULT position in that market), as the input of one ordinary SET_CRYPTO_ACTION.
 * An address that is not base58 is refused here with a closed code the Settings form explains; ownership and market are checked at Simulate.
 */
export function solanaLendingSettingsInput(input: CryptoActionInput, change: { readonly amountMode: 'FULL' | null } | { readonly position: string | null }): CryptoActionInput {
  const next: CryptoActionInput = { ...input };
  if ('amountMode' in change) { if (change.amountMode) next.amountMode = change.amountMode; else delete next.amountMode; return next; }
  const position = change.position?.trim() ?? '';
  if (!position) { delete next.position; return next; }
  if (!SOLANA_POSITION.test(position)) throw new Error('SOLANA_LENDING_POSITION_INVALID');
  next.position = position;
  return next;
}
const SOLANA_POSITION = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const FOLLOW_ON_SELECTION_MESSAGES = {
  network: 'The previous step delivers to a network this action does not support. Choose a supported network.',
  asset: 'This action cannot use the previous step’s output asset. Choose a supported asset.',
  ambiguous: 'More than one step could come before this action. Choose its network and asset.',
} as const;

/** P0 catalog reliability: what an owner can do when a Canvas edit is refused (the card's Cancel button or Escape, and its Settings button). */
const KEEP_OR_SETTINGS = 'Your workflow was not changed. Press Cancel to keep the current amount, or open the action\u2019s Settings.';
/**
 * `network`: the card's network name, when it has one (BUILD-BASE-001: a catalog network names its own token list). Every message is a catalog key
 * (`i18n/pt-catalog-reliability.ts`); the one carrying a support reference is the `{0}` template, so its code stays visible in every language.
 */
const sameEcosystem = (a: UniversalNetworkKey, b: UniversalNetworkKey) => UNIVERSAL_NETWORKS[a].ecosystem === UNIVERSAL_NETWORKS[b].ecosystem;
/**
 * BUILD-FLOFI-MAINNET-EXEC-002 (review round 2): the one rule the card's destination field and the applied command share for a bridge whose
 * networks change: its explicit recipient stays only while the destination stays in the same ecosystem AND the bridge stays same- or
 * cross-ecosystem as before; otherwise '' (the owner's destination wallet, resolved automatically). Before, the card and Apply could disagree.
 */
export function keptBridgeRecipient(original: { readonly source: UniversalNetworkKey | null | undefined; readonly destination: UniversalNetworkKey | null | undefined;
  readonly recipient: string }, source: UniversalNetworkKey | null | undefined, destination: UniversalNetworkKey | null | undefined): string {
  if (!original.source || !original.destination || !source || !destination) return '';
  return sameEcosystem(destination, original.destination) && sameEcosystem(source, destination) === sameEcosystem(original.source, original.destination) ? original.recipient : '';
}
/**
 * BUILD-FLOFI-MAINNET-EXEC-002: a bridge's recipient from its card. No typed text keeps `fallback` ('' = the owner's wallet of the destination
 * ecosystem, resolved and bound at Review); an emptied field returns to that automatic destination; anything else must be an address of the
 * destination network (`checkDestinationAddress`), or the edit is refused with its code.
 */
function bridgeDestination(destination: UniversalNetworkKey, typed: string | undefined, fallback: string): string {
  if (typed === undefined) return fallback;
  if (!typed.trim()) return '';
  const check = checkDestinationAddress(destination, typed);
  if (!check.ok) throw new Error(check.code);
  return check.address;
}
export function canvasAmountMessage(cause: unknown, network?: string | null) {
  const raw = cause instanceof Error ? cause.message : '';
  // The Universal Router's own asset/network codes carry a `UNIVERSAL_` prefix; they mean the same as the Canvas codes below.
  const code = raw.startsWith('UNIVERSAL_') ? raw.slice('UNIVERSAL_'.length) : raw;
  if (code === 'FOLLOW_ON_SELECTION_REQUIRED') return 'Choose a compatible network and asset for this action.';
  if (code === 'TRANSFER_RECIPIENT_REQUIRED') return 'Enter the recipient address.';
  // BUILD-FLOFI-MAINNET-EXEC-002: a bridge's destination wallet typed for its destination network.
  if (raw === 'DESTINATION_REQUIRED') return 'Enter the destination wallet address.';
  if (raw === 'DESTINATION_WRONG_ECOSYSTEM') return 'This address is for another kind of network. Enter an address of the destination network.';
  if (raw === 'DESTINATION_INVALID' || code === 'RECIPIENT_INVALID' || code === 'RECIPIENT_REQUIRED_ACROSS_ECOSYSTEMS') return 'Enter a valid address for the destination network.';
  if (code === 'TRANSFER_RECIPIENT_INVALID') return 'Enter a valid recipient address for this network.';
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step's own closed codes.
  if (code === 'SOLANA_LENDING_POSITION_INVALID') return 'Enter a valid Solana position address (a Kamino Lend obligation or a Jupiter Lend vault position).';
  if (code === 'SOLANA_LENDING_POSITION_UNSUPPORTED') return 'A Jupiter Lend Earn deposit has no position to choose. Use your connected wallet’s Earn deposit.';
  if (code === 'SOLANA_LENDING_FULL_UNSUPPORTED') return 'Only Repay and Withdraw can use the whole position. Enter an exact amount.';
  if (code === 'SOLANA_LENDING_MARKET_UNSUPPORTED' || code === 'SOLANA_LENDING_OPERATION_UNSUPPORTED') return 'This market is not available for this action. Choose another market.';
  // KAN-40: an amount with more decimals than its token allows (1.3375123 USDC) is refused as such, never as "not greater than 0", and is never
  // rounded: the owner removes the extra digits (the field may show the amount shortened, so the reason must be explicit).
  if (/(^|_)AMOUNT_PRECISION$/.test(code)) return 'The amount has more decimal places than the token supports.';
  if (/AMOUNT|PRECISION/.test(code)) return 'Enter a valid amount greater than 0.';
  if (code === 'ACTION_SELECTION_LOCKED') return 'This step cannot change to another kind of action. Remove it and add the new action instead.';
  if (/LOCK|PROTECTED/.test(code)) return 'This amount is protected.';
  if (/STALE|BASE_REVISION_CONFLICT/.test(code)) return 'The workflow changed. Review this amount again.';
  if (code === 'ACTION_REQUIRES_SEPARATE_WORKFLOW' || code === 'COMPOSITION_UNSUPPORTED' || code === 'ONE_LIQUIDITY_POSITION_ONLY' || code === 'POSITION_WORKFLOW_HAS_OTHER_STEPS')
    return 'This action cannot be combined with the current workflow. Check its settings or use a separate workflow.';
  if (code === 'NODE_LIMIT') return 'This workflow already has the maximum number of steps.';
  if (code === 'ACTION_EDIT_CHANGES_SETTINGS') return 'This amount cannot be applied without changing other settings of the action. ' + KEEP_OR_SETTINGS;
  if (code === 'SWAP_NETWORK_MISMATCH') return 'The swap and its linked step are on different networks. Choose the same network for both.';
  if (code === 'ROUTER_PAIR_UNSUPPORTED' || code === 'SAME_NETWORK') return 'Choose matching bridge networks.';
  if (/^(ASSET_UNKNOWN|ASSET_REFERENCE_AMBIGUOUS|ASSET_ADDRESS_INVALID|ASSET_DECIMALS_MISMATCH|INVALID_ASSET|ACTION_ASSETS_UNSUPPORTED|ASSET_REQUIRED|OUTPUT_ASSET_REQUIRED)$/.test(code))
    return 'This asset is not available for this action on this network. Choose another asset.';
  if (/^(ACTION_NETWORK_UNSUPPORTED|CATALOG_SWAP_NETWORK_UNSUPPORTED)$/.test(code)) return 'This action is not available on this network. Choose another network.';
  if (code === 'SWAP_NATIVE_ASSET_UNSUPPORTED') return 'This swap does not support the native asset on this network. Choose the wrapped asset.';
  if (code === 'INVALID_SLIPPAGE') return 'Enter a valid slippage percentage.';
  if (code === 'LIQUIDITY_RANGE_INVALID') return 'Enter a valid price range: the lower bound must be below the upper bound.';
  if (code === 'ASSET_CATALOG_UNAVAILABLE') {
    const catalog = networkIdentity(network);
    return catalog?.catalog && catalog.name !== ROBINHOOD_NETWORK ? `${catalog.name} tokens are unavailable right now. Try again in a moment.`
      : 'Robinhood Stock Tokens are unavailable right now. Try again in a moment.';
  }
  if (code === 'INVALID_ASSET_PAIR') return 'Choose two different assets.';
  // Any other code is a defect or an unexpected state, not a composition conflict: say so, with the reference support can trace.
  return /^[A-Z][A-Z0-9_]{2,80}$/.test(raw) ? `This change could not be applied (reference ${raw}). ${KEEP_OR_SETTINGS}` : `This change could not be applied. ${KEEP_OR_SETTINGS}`;
}

/** Known authoring choices, without manufacturing a temporary canonical action. */
export function setupSummary(setup: CanvasActionSetup, context: ReviewContext) {
  if (setup.action === 'swap' && setup.stocks && setup.cryptoSelection) return { action: 'Stocks', provider: 'Uniswap', chain: setup.cryptoSelection.network,
    amount: `${setup.amount || '0'} ${setup.cryptoSelection.from}`, detail: `${setup.cryptoSelection.from} → ${setup.cryptoSelection.to}`, bridgePair: undefined, linked: false, risk: undefined };
  if (setup.cryptoSelection) {
    const selection = setup.cryptoSelection, profile = cryptoProfile(selection)!;
    return { action: selection.action === 'pool' ? 'Pool / Liquidity' : selection.action === 'transfer' ? 'Send' : selection.action[0]!.toUpperCase() + selection.action.slice(1), provider: profile.provider, chain: selection.network,
      amount: `${setup.action === 'pool' ? setup.input.maxUsdc : setup.amount || '0'} ${selection.from}`,
      ...(setup.action === 'pool' ? { liquidityValues: [{ amount: setup.input.maxUsdc, token: selection.from }, { amount: setup.input.maxWeth, token: selection.to! }] } : {}),
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a new Kamino Lend / Jupiter Lend card names its market (e.g. "Jupiter Lend Earn · SOL").
      detail: selection.action === 'swap' ? `${selection.from} → ${selection.to}` : selection.market && setup.action !== 'pool' && setup.action !== 'bridge' && setup.action !== 'swap' && setup.action !== 'transfer'
        ? solanaLendingMarketOption(selection.market, setup.action)?.label : undefined, bridgePair: undefined, linked: false, risk: undefined };
  }
  if (setup.action === 'pool') return { action: 'Pool / Liquidity', provider: 'Uniswap v3', chain: 'Base Sepolia',
    amount: `${setup.input.maxUsdc} USDC + ${setup.input.maxWeth} WETH`,
    liquidityValues: [{ amount: setup.input.maxUsdc, token: 'USDC' }, { amount: setup.input.maxWeth, token: 'WETH' }],
    detail: undefined, bridgePair: undefined, linked: false, risk: undefined };
  const bridge = setup.action === 'bridge' ? bridgeSetupNetworks(setup) : null;
  const universal = bridge ? universalCanvasPair(bridge) : null;
  return { action: setup.action === 'swap' ? 'Swap' : setup.action === 'bridge' ? 'Bridge' : setup.action === 'transfer' ? 'Send' : setup.action[0]!.toUpperCase() + setup.action.slice(1),
    provider: setup.action === 'swap' ? 'Uniswap' : setup.action === 'bridge' ? (universal ? 'Universal Router' : 'Router') : 'Aave V3',
    chain: setup.action === 'swap' ? shellChainLabel(context.assets.USDC.asset.chainId) : bridge ? `${bridge.source} → ${bridge.destination}` : 'Base Sepolia',
    amount: `${setup.amount || '0'} ${setup.action === 'swap' ? inputSymbol(setup.direction ?? 'USDC_TO_WETH') : bridge ? (universal ? bridgeAssetLabel(bridge.source, universalCanvasInput(universal, setup.amount || '0', bridge).inputAsset) : routerTokensOf(bridge)?.token) ?? 'USDC' : 'USDC'}`,
    detail: setup.action === 'swap' ? directionLabel(setup.direction ?? 'USDC_TO_WETH') : undefined,
    bridgePair: bridge ? bridgePairLabel(bridge) : undefined, linked: false, risk: undefined };
}

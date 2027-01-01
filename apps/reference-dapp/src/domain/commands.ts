import {createAuthoredLending,lendingDetails,type LendingInput} from './lending-authoring';
// SPDX-License-Identifier: AGPL-3.0-only
import { createBaseSepoliaReviewContext, createEthereumSepoliaReviewContext, type ReviewContext } from '@defi-workflow-engine/reference-linter';
import { actionKinds, type ActionKind } from './mock-actions';
import type { Workflow } from './initial-workflow';
import { SWAP_ACTION, directionLabel, parseHumanAmount, parseSlippage, swapDetails, type Direction } from './swap-authoring';
import { type LiquidityInput } from './liquidity-authoring';
import type { CompositionInput } from './composition-authoring';
import { BRIDGE_ACTION, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { bridgeDetails, parseBridgeAmount, type BridgeInput } from './bridge-authoring';
import type { BridgeSwapInput } from './bridge-swap-authoring';
import type { CrossChainLiquidityInput } from './cross-chain-liquidity';
import { liquidityDetails, parseTick } from '@defi-workflow-engine/reference-linter';

import { createAuthoredTransfer, transferDetails, type RobinhoodTransferInput, isSolanaTransferNetwork } from './robinhood-transfer-authoring';
import { BATCH_PAYMENT_BITCOIN_NETWORK, BATCH_PAYMENT_NETWORKS, BATCH_PAYMENT_SOLANA_NETWORK, createAuthoredBatchPayment, SOLANA_BATCH_PAYMENT_ASSETS, type BatchPaymentInput } from './batch-payment-authoring';
import { formatBtc, parseBitcoinAmount } from './bitcoin-amount';
import { parseSolanaTransferChat } from './solana-transfer-authoring';
import { createAuthoredSupply, supplyDetails, createAuthoredBorrow, borrowDetails, createAuthoredRepay, repayDetails, createAuthoredWithdraw, withdrawDetails, lendingProfileFor, LENDING_NETWORKS, type WithdrawInput, type SupplyInput } from './supply-authoring';
import { createSolanaSwapNode, parseSolanaSwapChat, solanaSwapDetails, solanaSwapLabels, type SolanaSwapInput } from './jupiter-authoring';
import { liquidityPositionChoiceValid, type LiquidityPositionChoice, type LiquidityPositionToken } from './liquidity-positions';
import { createSolanaLiquidityNode, parseSolanaCompositionChat, parseSolanaLiquidityChat, solanaLiquidityDetails, type SolanaLiquidityInput } from './solana-liquidity-authoring';
import { createUniswapLiquidityNode, parseUniswapLiquidityChat, uniswapLiquidityDetails, type UniswapLiquidityInput } from './uniswap-liquidity-authoring';
import { createRouterNode, parseRouterChat, routerDetails, ROUTER_ROUTING_LABEL, type RouterBridgeInput } from './router-authoring';
import { createUniversalBridgeFromInput, parseUniversalChat, universalBridgeDetails, type UniversalBridgeInput } from './universal-bridge-authoring';
import { createCryptoActionNode, cryptoInputOf, type CryptoActionInput } from './crypto-action-picker';
import { parseSolanaLendingChat } from './solana-lending-commands';
import { createJupiterPerpsWorkflowNode, type JupiterPerpsInput } from './jupiter-perps-authoring';
import { solanaLendingDetails } from './solana-lending-authoring';
import { DEFAULT_SLIPPAGE } from './slippage-policy';
import { validShare } from './node-declaration';
import { BASE_CHAIN, authoringAssetSymbol } from './asset-catalogs';
import { catalogSwapDetails } from './catalog-swap-authoring';
import { parseCatalogLiquidityChat, robinhoodLiquidityDetails } from './robinhood-liquidity-authoring';
import { wrappedSymbolOf } from './coin-words';
import { CATALOG_CHAT_NETWORKS, CATALOG_NETWORK_IDENTITIES, NETWORKS, catalogNetworkOfChatName, copilotNetworksMentioned, nativeUnitOf, networkIdentity, networkOfCopilot, type NetworkIdentity } from './network-registry';

type Base = { readonly baseRevision: number; readonly source: 'CHAT' | 'CANVAS' };
/**
 * The verified position's pool as the canonical node describes it: the pool's own token order, fee tier and exact ticks, the principal the
 * position held when it was read (raw units; the node's maxima are descriptive — a management operation never deposits) and the slippage
 * bound for any decrease.
 */
export type LiquidityPositionPoolInput = { readonly token0: LiquidityPositionToken; readonly token1: LiquidityPositionToken; readonly feeTier: number;
  readonly tickLower: number; readonly tickUpper: number; readonly amount0: string; readonly amount1: string; readonly slippageBps: number };
const lendingChatNetworks = LENDING_NETWORKS.map(name => networkIdentity(name)?.chatName?.source ?? name).map(name => `(?:${name})`).join('|');
const lendingNetwork = (text: string): SupplyInput['network'] => {
  const name = catalogNetworkOfChatName(text)?.name ?? text;
  const network = LENDING_NETWORKS.find(item => item.toLowerCase() === name.toLowerCase());
  if (!network) throw new Error('SUPPLY_DEPLOYMENT_UNSUPPORTED');
  return network;
};
const assetReference = '([^\\x00-\\x1f\\x7f]{1,160}?)';
/**
 * KAN-20: one Solana payment clause ("0.01 SOL to <base58>"): amount, symbol, recipient. The address class is wider than base58 (it also takes `O`,
 * `I` and `l`) so a mistyped address is refused by the authoring as an invalid Solana recipient instead of falling to another grammar; `0` stays out,
 * so a 0x address never matches.
 */
const SOLANA_PAY_CLAUSE = String.raw`([0-9]+(?:\.[0-9]+)?)\s+(SOL|USDC|USDT|BRS)\s+(?:to|para)\s+([1-9A-Za-z]{32,44})`;
const SOLANA_PAY_LIST = new RegExp(String.raw`^(?:batch\s+)?(?:pay|send|transfer|pague|pagar|envie|enviar|transfira|transferir)\s+(${SOLANA_PAY_CLAUSE}(?:\s*(?:,\s*(?:and\s+|e\s+)?|\s+and\s+|\s+e\s+)${SOLANA_PAY_CLAUSE})+)(?:\s+(?:on|na|em)\s+Solana)?\s*[.!]?$`, 'i');
/** BUILD-BITCOIN-WALLET-005 (P04): a native BTC pay list, each amount in BTC or whole satoshis. */
const BITCOIN_PAY_CLAUSE = String.raw`([0-9]+(?:\.[0-9]+)?)\s+(BTC|sats?|satoshis?)\s+(?:to|para)\s+([1-9A-Za-z][0-9A-Za-z]{24,89})`;
const BITCOIN_PAY_LIST = new RegExp(String.raw`^(?:batch\s+)?(?:pay|send|transfer|pague|pagar|envie|enviar|transfira|transferir)\s+(${BITCOIN_PAY_CLAUSE}(?:\s*(?:,\s*(?:and\s+|e\s+)?|\s+and\s+|\s+e\s+)${BITCOIN_PAY_CLAUSE})+)(?:\s+(?:on|na|em|no)\s+Bitcoin)?\s*[.!]?$`, 'i');
/** Each catalog network's own coin and its wrapped form, for the 1:1 conversion between them. */
const WRAP_PAIRS: readonly { readonly chain: string; readonly sides: readonly string[] }[] = CATALOG_NETWORK_IDENTITIES.map(({ chain }) => ({ chain, sides: [nativeUnitOf(chain).symbol, wrappedSymbolOf(chain)] }));
const WRAP_SIDES = [...new Set(WRAP_PAIRS.flatMap(pair => pair.sides))].join('|');
/** Where a request continues with another step ("…, then bridge", "… and then …", "… e depois …"). */
const SEQUENCED = /[,;]|\b(?:and|then|after|afterwards|next|e|depois|ent[aã]o)\b/i;
/**
 * Whether the network a native-ETH swap is on has native-ETH swaps: the text before any next step is a catalog network's chat name, or names
 * only catalog networks ("Base mainnet", "base with 1% slippage"). A test network or an unknown name there keeps the deterministic refusal.
 */
function nativeSwapNetwork(tail: string): boolean {
  const head = tail.split(SEQUENCED)[0]!.trim();
  if (catalogNetworkOfChatName(head)) return true;
  const named = copilotNetworksMentioned(head);
  return named.length > 0 && named.every(id => networkOfCopilot(id).catalog);
}
const lendingAsset = (network: SupplyInput['network'], text: string): SupplyInput['asset'] =>
  lendingProfileFor(network, text).symbol;
/**
 * The registry network a chat sentence names after "on", as a whole (a catalog chat name, a display name or alias in any case, a Copilot mention,
 * or a network FloFi only names), or null for a name FloFi does not know.
 */
function namedNetwork(text: string): NetworkIdentity | null {
  const name = text.trim(), lower = name.toLowerCase();
  return catalogNetworkOfChatName(name) ?? NETWORKS.find(n => n.name.toLowerCase() === lower || n.aliases.some(alias => alias.toLowerCase() === lower)
    || (n.mention !== null && new RegExp(`^(?:${n.mention.source})$`, 'i').test(name))) ?? networkIdentity(name);
}
/**
 * BUILD-FLOFI-INTELLIGENCE-001: the authoring commands a goal plan may combine into one `ADD_SEQUENCE` (each step is an independent single-action
 * runtime step of a reviewed sequence, `domain/workflow-sequence.ts`).
 */
export const SEQUENCE_STEP_COMMANDS: readonly string[] = Object.freeze(['ADD_CRYPTO_ACTION', 'ADD_SWAP', 'ADD_TESTNET_SWAP', 'ADD_ETHEREUM_SEPOLIA_SWAP', 'ADD_SOLANA_SWAP', 'ADD_ROUTER_BRIDGE', 'ADD_UNIVERSAL_BRIDGE', 'ADD_SUPPLY',
  'ADD_RH_TRANSFER', 'ADD_BORROW', 'ADD_REPAY', 'ADD_WITHDRAW', 'ADD_UNISWAP_LIQUIDITY', 'ADD_SOLANA_LIQUIDITY', 'ADD_LIQUIDITY']);
/** P03: a pool spends up to its own maxima, never a part of a delivery. */
const poolStep = (step: unknown): boolean => { const { type, input } = (step ?? {}) as { readonly type?: string; readonly input?: { readonly selection?: { readonly action?: string } } };
  return /LIQUIDITY/.test(String(type)) || type === 'ADD_CRYPTO_ACTION' && input?.selection?.action === 'pool'; };
/** The step a funding plan ends in: a payment, a deposit, a repayment or a bridge, whose amount can be exact (`node-declaration.ts`). */
const exactStep = (step: unknown): boolean => { const { type, input } = (step ?? {}) as { readonly type?: string; readonly input?: { readonly selection?: { readonly action?: string } } };
  return type === 'ADD_RH_TRANSFER' || type === 'ADD_SUPPLY' || type === 'ADD_REPAY' || type === 'ADD_UNIVERSAL_BRIDGE' || type === 'ADD_ROUTER_BRIDGE'
    || type === 'ADD_CRYPTO_ACTION' && (input?.selection?.action === 'supply' || input?.selection?.action === 'repay'); };
/** BUILD-FLOFI-RELIABILITY-FIX-001 (P05): a sequence may add a whole workflow (8 steps, `EDITOR_RUN_MAX_STEPS`); it was 4, so a fifth requested step failed. */
export const MAX_SEQUENCE_STEPS = 8;
export type Command = Base & (
  /** BUILD-FLOFI-INTELLIGENCE-001: several authoring steps applied in order as one change (one review of the proposal, one undo). */
  | { readonly type: 'ADD_SEQUENCE'; readonly steps: readonly Command[];
    /** BUILD-FLOFI-UFA-004: a funding plan. The last step, a transfer or a deposit, takes exactly its amount from the wallet, never what an earlier step delivered of it. */ readonly exactLast?: true;
    /** BUILD-FLOFI-PRODUCT-RELIABILITY-001 (P03): by step, the part of an earlier step's delivery it uses, in basis points; null for a step whose amount is its limit. */ readonly shares?: readonly (number | null)[] }
  | { readonly type: 'ADD_CRYPTO_ACTION'; readonly input: CryptoActionInput }
  /**
   * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: one Jupiter Perps step (a market Long/Short, or the full close of one position the owner holds). It is
   * its workflow's only financial step: a perps step already there is replaced; any other financial step refuses the command.
   */
  | { readonly type: 'AUTHOR_PERP'; readonly input: JupiterPerpsInput }
  | { readonly type: 'SET_CRYPTO_ACTION'; readonly nodeId: string; readonly input: CryptoActionInput }
  | {readonly type:'AUTHOR_LENDING';readonly input:LendingInput}
  | { readonly type: 'ADD_RH_TRANSFER'; readonly input: RobinhoodTransferInput }
  | { readonly type: 'SET_RH_TRANSFER'; readonly nodeId: string; readonly input: RobinhoodTransferInput }
  /** BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: one Batch Payment card (several recipients, one asset, one EVM mainnet). */
  | { readonly type: 'ADD_BATCH_PAYMENT'; readonly input: BatchPaymentInput }
  | { readonly type: 'SET_BATCH_PAYMENT'; readonly nodeId: string; readonly input: BatchPaymentInput }
  | { readonly type: 'ADD_WITHDRAW'; readonly input: WithdrawInput }
  | { readonly type: 'SET_WITHDRAW'; readonly nodeId: string; readonly input: WithdrawInput }
  | { readonly type: 'ADD_REPAY'; readonly input: SupplyInput }
  | { readonly type: 'SET_REPAY'; readonly nodeId: string; readonly input: SupplyInput }
  | { readonly type: 'ADD_BORROW'; readonly input: SupplyInput }
  | { readonly type: 'SET_BORROW'; readonly nodeId: string; readonly input: SupplyInput }
  | { readonly type: 'ADD_SUPPLY'; readonly input: SupplyInput }
  | { readonly type: 'ADD_SOLANA_SWAP'; readonly input: SolanaSwapInput }
  | { readonly type: 'SET_SOLANA_SWAP'; readonly nodeId: string; readonly input: SolanaSwapInput }
  | { readonly type: 'ADD_SOLANA_LIQUIDITY'; readonly input: SolanaLiquidityInput }
  | { readonly type: 'SET_SOLANA_LIQUIDITY'; readonly nodeId: string; readonly input: SolanaLiquidityInput }
  /** A position funded by a Solana Devnet swap's output: the new swap (`swap`) or an existing swap step (`from`), added and linked exactly as the Canvas does. */
  | { readonly type: 'ADD_SOLANA_COMPOSITION'; readonly swap: SolanaSwapInput | null; readonly from: string | null; readonly liquidity: SolanaLiquidityInput }
  /** Prepares one verified FloFi position for removal or exit: the workflow becomes that position's isolated step; the owner still simulates, reviews and signs. */
  | { readonly type: 'MANAGE_SOLANA_POSITION'; readonly input: SolanaLiquidityInput; readonly positionMint: string; readonly operation: 'DECREASE_PARTIAL' | 'EXIT';
      readonly partBps: number | null }
  /**
   * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: prepares one verified mainnet position (Uniswap v3 on a catalog network, Orca on Solana) for a management
   * operation. The workflow becomes that position's isolated pool step (its exact pair, tier and range); the operation travels with the staged
   * choice into Simulate and Review. Nothing is removed until the owner reviews, confirms and signs in their wallet.
   */
  | { readonly type: 'MANAGE_LIQUIDITY_POSITION'; readonly choice: LiquidityPositionChoice; readonly pool: LiquidityPositionPoolInput }
  | { readonly type: 'ADD_UNISWAP_LIQUIDITY'; readonly input: UniswapLiquidityInput }
  | { readonly type: 'SET_UNISWAP_LIQUIDITY'; readonly nodeId: string; readonly input: UniswapLiquidityInput }
  | { readonly type: 'ADD_ROUTER_BRIDGE'; readonly input: RouterBridgeInput }
  | { readonly type: 'SET_ROUTER_BRIDGE'; readonly nodeId: string; readonly input: RouterBridgeInput }
  /** BUILD-CROSSCHAIN-UNIVERSAL-001: the universal bridge across the five mainnets (any provider-supported asset on either side). */
  | { readonly type: 'ADD_UNIVERSAL_BRIDGE'; readonly input: UniversalBridgeInput }
  | { readonly type: 'SET_UNIVERSAL_BRIDGE'; readonly nodeId: string; readonly input: UniversalBridgeInput }
  | { readonly type: 'SET_SUPPLY'; readonly nodeId: string; readonly input: SupplyInput }
  | { readonly type: 'ADD'; readonly kind: ActionKind }
  | { readonly type: 'SET_AMOUNT'; readonly nodeId: string; readonly amount: string }
  | { readonly type: 'LOCK'; readonly nodeId: string; readonly locked: boolean }
  | { readonly type: 'CONNECT'; readonly from: string; readonly to: string }
  | { readonly type: 'DISCONNECT'; readonly from: string; readonly to: string }
  | { readonly type: 'REMOVE'; readonly nodeId: string }
  | { readonly type: 'REMOVE_MANY'; readonly nodeIds: readonly string[] }
  | { readonly type: 'ADD_SWAP'; readonly direction: Direction; readonly amount: string; readonly slippage: string }
  | { readonly type: 'ADD_TESTNET_SWAP'; readonly direction: Direction; readonly amount: string; readonly slippage: string }
  | { readonly type: 'ADD_ETHEREUM_SEPOLIA_SWAP'; readonly direction: Direction; readonly amount: string; readonly slippage: string }
  | { readonly type: 'ADD_COW_SWAP'; readonly direction: Direction; readonly amount: string; readonly slippage: string }
  | { readonly type: 'SET_SWAP_AMOUNT'; readonly nodeId: string; readonly amount: string }
  | { readonly type: 'SET_SLIPPAGE'; readonly nodeId: string; readonly slippage: string }
  | { readonly type: 'AUTHOR_COMPOSITION'; readonly safe: string; readonly input: CompositionInput }
  | { readonly type: 'ADD_BRIDGE'; readonly input: BridgeInput }
  | { readonly type: 'AUTHOR_BRIDGE_SWAP'; readonly input: BridgeSwapInput }
  | { readonly type: 'AUTHOR_ACROSS'; readonly input: BridgeInput }
  | { readonly type: 'AUTHOR_CROSS_CHAIN_LIQUIDITY'; readonly input: CrossChainLiquidityInput }
  | { readonly type: 'SET_BRIDGE'; readonly nodeId: string; readonly input: BridgeInput }
  | { readonly type: 'ADD_LIQUIDITY'; readonly input: LiquidityInput }
  | { readonly type: 'SET_LIQUIDITY'; readonly nodeId: string; readonly input: LiquidityInput }
);

export const HELP = 'Try “swap 2 USDC to WETH on Base slippage 50 bps”, “set node-002 amount 3”, “set node-002 slippage 100 bps”, “add read”, or “explain”. No model or network service is connected.';
export const BRIDGE_HELP = 'Try “bridge 5 USDC from Base to Arbitrum”, “bridge 1 USDC from Base to Optimism slippage 50 bps”, “swap 2 USDC to WETH on Base slippage 50 bps”, “set node-002 amount 3”, “set node-002 slippage 100 bps”, “add read”, or “explain”. No model or network service is connected.';
export function parseMockCommand(text: string, baseRevision: number): Command {
  const input = text.trim();
  const add = /^add (read|transform|condition)$/.exec(input);
  if (add) return { type: 'ADD', kind: add[1] as ActionKind, source: 'CHAT', baseRevision };
  const set = /^set (node-\d+) amount (0|[1-9][0-9]{0,77})$/.exec(input);
  if (set) return { type: 'SET_AMOUNT', nodeId: set[1]!, amount: set[2]!, source: 'CHAT', baseRevision };
  throw new Error(HELP);
}
export function parseLocalCommand(text: string, workflow: Workflow, context: ReviewContext, defaultBeneficiary?: string | null): Command {
  if (typeof text !== 'string' || text.length > 1024) throw new Error('INPUT_TOO_LARGE');
  const input = text.trim();
  const lending=/^compose supply ([0-9]+(?:\.[0-9]+)?) USDC to Aave then borrow ([0-9]+(?:\.[0-9]+)?) USDC then swap borrowed USDC to WETH on Base Sepolia slippage ([0-9]+) bps(?: owner (0x[0-9a-fA-F]{40}))?$/i.exec(input);
  if(lending){const owner=lending[4]??defaultBeneficiary;if(!owner)throw Error('LENDING_OWNER_REQUIRED');const fields={supply:lending[1]!,borrow:lending[2]!,slippage:lending[3]!,owner};createAuthoredLending(workflow.workflowId,workflow.revision+1,fields);return {type:'AUTHOR_LENDING',input:fields,source:'CHAT',baseRevision:workflow.revision};}
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend / Jupiter Lend on Solana ("supply 100 USDC to Kamino Lend on Solana", "borrow 50 USDC from
  // Jupiter Lend vault SOL/USDC", "repay all USDC to Kamino Lend at most 50.1"), read before the Aave sentences, whose asset reference is permissive.
  const solanaLending = parseSolanaLendingChat(input);
  if (solanaLending) { createCryptoActionNode('node-preview', solanaLending); return { type: 'ADD_CRYPTO_ACTION', input: solanaLending, source: 'CHAT', baseRevision: workflow.revision }; }
  // "set node-002 amount 5" on a Kamino Lend / Jupiter Lend step: the same card command with only its amount changed (protocol, market, mode and
  // position kept exactly: a "repay all" / "withdraw all" step stays FULL with 5 as its new ceiling / expected amount). "… amount 5 exact" makes it EXACT.
  const lendingEdit = /^set (node-\d+) amount ([0-9]+(?:\.[0-9]+)?)( exact(?:ly)?)?$/i.exec(input);
  const lendingNode = lendingEdit ? workflow.nodes.find(n => n.nodeId === lendingEdit[1]) : undefined;
  if (lendingEdit && lendingNode && solanaLendingDetails(lendingNode)) {
    const current = cryptoInputOf(lendingNode);
    if (!current) throw new Error('SOLANA_LENDING_NODE_INVALID');
    const updated: CryptoActionInput = { ...current, amount: lendingEdit[2]! };
    if (lendingEdit[3]) delete updated.amountMode;
    createCryptoActionNode(lendingNode.nodeId, updated);
    return { type: 'SET_CRYPTO_ACTION', nodeId: lendingNode.nodeId, input: updated, source: 'CHAT', baseRevision: workflow.revision };
  }
  // Aave V3: each network has exactly one verified asset (Base Sepolia USDC, Ethereum Sepolia WBTC; BUILD-BASE-001 Base mainnet USDC, real
  // funds). The pair is checked against the profile, so a symbol can never carry one network's asset onto another.
  const withdraw = new RegExp(String.raw`^withdraw ([0-9]+(?:\.[0-9]+)?) ${assetReference} from Aave on (${lendingChatNetworks})$`, 'i').exec(input);
  if(withdraw){const fields:WithdrawInput={network:lendingNetwork(withdraw[3]!),asset:lendingAsset(lendingNetwork(withdraw[3]!), withdraw[2]!),amount:withdraw[1]!,recipient:'CONNECTED_OWNER'};createAuthoredWithdraw('node-preview',fields);return {type:'ADD_WITHDRAW',input:fields,source:'CHAT',baseRevision:workflow.revision};}
  const repay = new RegExp(String.raw`^repay ([0-9]+(?:\.[0-9]+)?) ${assetReference}(?: to Aave)? on (${lendingChatNetworks})(?: (?:beneficiary|on behalf of) (0x[0-9a-fA-F]{40}))?$`, 'i').exec(input);
  if (repay) {
    const beneficiary=repay[4]??defaultBeneficiary;
    if(!beneficiary)throw new Error('REPAY_BENEFICIARY_REQUIRED');
    const fields:SupplyInput={network:lendingNetwork(repay[3]!),asset:lendingAsset(lendingNetwork(repay[3]!), repay[2]!),amount:repay[1]!,beneficiary};
    createAuthoredRepay('node-preview',fields);
    return {type:'ADD_REPAY',input:fields,source:'CHAT',baseRevision:workflow.revision};
  }
  const borrow = new RegExp(String.raw`^borrow ([0-9]+(?:\.[0-9]+)?) ${assetReference}(?: from Aave)? on (${lendingChatNetworks})(?: (?:beneficiary|on behalf of) (0x[0-9a-fA-F]{40}))?$`, 'i').exec(input);
  if (borrow) {
    const beneficiary=borrow[4]??defaultBeneficiary;
    if(!beneficiary)throw new Error('BORROW_BENEFICIARY_REQUIRED');
    const fields:SupplyInput={network:lendingNetwork(borrow[3]!),asset:lendingAsset(lendingNetwork(borrow[3]!), borrow[2]!),amount:borrow[1]!,beneficiary};
    createAuthoredBorrow('node-preview',fields);
    return {type:'ADD_BORROW',input:fields,source:'CHAT',baseRevision:workflow.revision};
  }
  const supply = new RegExp(String.raw`^(?:supply|deposit|quero colocar) ([0-9]+(?:\.[0-9]+)?) ${assetReference}(?: (?:to|into|no) Aave)? (?:on|na|da) (${lendingChatNetworks})(?: (?:beneficiary|on behalf of) (0x[0-9a-fA-F]{40}))?$`, 'i').exec(input);
  if (supply) {
    const beneficiary = supply[4] ?? defaultBeneficiary;
    if (!beneficiary) throw new Error('SUPPLY_BENEFICIARY_REQUIRED');
    const fields: SupplyInput = { network: lendingNetwork(supply[3]!), asset: lendingAsset(lendingNetwork(supply[3]!), supply[2]!), amount: supply[1]!, beneficiary };
    createAuthoredSupply('node-preview', fields);
    return { type: 'ADD_SUPPLY', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  // BUILD-RH-002: Robinhood Chain (real funds) — catalog swaps, transfers and positions over the official asset catalog. Symbols resolve only
  // in the validated catalog (USDG, WETH, Stock Tokens); an unknown or ambiguous symbol fails closed, never maps to something nearby.
  // BUILD-BASE-001: the same sentences on every catalog network (Base: pinned USDC/WETH and the validated token list); a symbol takes the
  // catalog's own spelling (cbbtc → cbBTC). Base's USDC ⇄ WETH swap keeps its BUILD-002 sentence and command (handled below).
  const SYMBOL = assetReference;
  // BUILD-FLOFI-CHAT-E2E-FIX-002 / BUILD-FLOFI-BRIDGE-LIVE-FIX-003: ETH and WETH are different assets. Native ETH swaps on a catalog network (Base,
  // Arbitrum One, Ethereum, Robinhood Chain) are their own catalog swaps below; elsewhere a native-ETH swap is refused, never authored as WETH.
  // P0 hotfix (FIX 1, production 2026-11-13): the refusal names the network the swap is ON — the first one named, before any next step. "swap 1 usdc
  // to eth on base and then bridge to arbitrum" is Base (native-ETH swaps exist) followed by another step, never one network called "base and then
  // bridge to arbitrum": it falls through to the Copilot's sequence authoring, which authors Base's native-ETH swap and asks what the bridge needs.
  const nativeSwap = /^swap [0-9]+(?:\.[0-9]+)? (\S+) (?:for|to) (\S+) on (.+?)(?: (?:with )?slippage [0-9]+ bps)?$/i.exec(input);
  if (nativeSwap && [nativeSwap[1], nativeSwap[2]].some(asset => /^eth$/i.test(asset!)) && !/solana/i.test(nativeSwap[3]!) && !nativeSwapNetwork(nativeSwap[3]!))
    throw new Error('SWAP_NATIVE_ASSET_UNSUPPORTED');
  // "wrap 0.01 ETH [to WETH] on Base" / "unwrap 0.01 WETH [to ETH] on Ethereum": a 1:1 WETH9 conversion of the network's own WETH9 (no slippage).
  const wrap = new RegExp(`^(wrap|unwrap) ([0-9]+(?:\\.[0-9]+)?) (${WRAP_SIDES})(?: (?:to|into|for) (${WRAP_SIDES}))?(?: on (${CATALOG_CHAT_NETWORKS}))?$`, 'i').exec(input);
  if (wrap) {
    // The pair is the network's own coin and its wrapped form (ETH and WETH, or AVAX and WAVAX), so it is judged once the network is known; without one, by the coin named.
    const network = wrap[5] ? catalogNetworkOfChatName(wrap[5]) : null, unwrapping = /^unwrap$/i.test(wrap[1]!), own = WRAP_PAIRS.find(pair => network ? pair.chain === network.chain : pair.sides.includes(wrap[3]!.toUpperCase())) ?? WRAP_PAIRS[0]!;
    const [coin, wrapped] = own.sides as [string, string], from = unwrapping ? wrapped : coin, to = unwrapping ? coin : wrapped;
    if (wrap[3]!.toUpperCase() !== from || (wrap[4] && wrap[4].toUpperCase() !== to)) throw new Error('INVALID_ASSET_PAIR');
    if (!network) throw new Error('WRAP_NETWORK_REQUIRED');
    const fields: CryptoActionInput = { selection: { action: 'swap', network: network.name, from, to }, amount: wrap[2]!, slippage: DEFAULT_SLIPPAGE };
    createCryptoActionNode('node-preview', fields);
    return { type: 'ADD_CRYPTO_ACTION', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  // A swap without an amount is asked for, never guessed ("swap ETH to USDC on Ethereum").
  if (new RegExp(`^swap (?![0-9])${SYMBOL} (?:for|to) ${SYMBOL} on (${CATALOG_CHAT_NETWORKS})(?: (?:with )?slippage ([0-9]+) bps)?$`, 'i').test(input)) throw new Error('SWAP_AMOUNT_REQUIRED');
  const catalogSwap = new RegExp(`^swap ([0-9]+(?:\\.[0-9]+)?) ${SYMBOL} (?:for|to) ${SYMBOL} on (${CATALOG_CHAT_NETWORKS})(?: (?:with )?slippage ([0-9]+) bps)?$`, 'i').exec(input);
  const swapNetwork = catalogSwap ? catalogNetworkOfChatName(catalogSwap[4]!) : null;
  const symbolOn = (chain: string, text: string) => authoringAssetSymbol(chain, text);
  const referencePair = (from: string, to: string) => new Set([from, to].map(s => s.toUpperCase())).size === 2 && [from, to].every(s => ['USDC', 'WETH'].includes(s.toUpperCase()));
  if (catalogSwap && swapNetwork && !(swapNetwork.chain === BASE_CHAIN && referencePair(catalogSwap[2]!, catalogSwap[3]!))) {
    const fields: CryptoActionInput = { selection: { action: 'swap', network: swapNetwork.name, from: symbolOn(swapNetwork.chain, catalogSwap[2]!),
      to: symbolOn(swapNetwork.chain, catalogSwap[3]!) }, amount: catalogSwap[1]!, slippage: catalogSwap[5] ?? DEFAULT_SLIPPAGE };
    createCryptoActionNode('node-preview', fields);
    return { type: 'ADD_CRYPTO_ACTION', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  // BUILD-BITCOIN-WALLET-003: "send 0.001 BTC on Bitcoin to <Bitcoin address>" (or "send 0.001 BTC to <address> on Bitcoin"): native BTC on Bitcoin
  // Mainnet, an exact amount in BTC and an explicit Bitcoin address; never wrapped bitcoin, never another network.
  const bitcoinTransfer = /^(?:transfer|send) ([0-9]+(?:\.[0-9]{1,8})?) BTC (?:on Bitcoin to (\S+)|to (\S+) on Bitcoin)$/i.exec(input);
  if (bitcoinTransfer) {
    const fields: RobinhoodTransferInput = { network: 'Bitcoin', asset: 'BTC', amount: bitcoinTransfer[1]!, recipient: bitcoinTransfer[2] ?? bitcoinTransfer[3]! };
    createAuthoredTransfer('node-preview', fields);
    return { type: 'ADD_RH_TRANSFER', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  // BUILD-SOLANA-TRANSFER-UX-001: "send 0.5 SOL to <Solana address> on Solana [Devnet]" — always an explicit recipient, never a self-send.
  const testTransfer = /^(?:transfer|send) ([0-9]+(?:\.[0-9]+)?) ETH on (Ethereum Sepolia|Robinhood(?: Chain)? Testnet)$/i.exec(input);
  if (testTransfer) {
    const fields: RobinhoodTransferInput = { network: /^Ethereum/i.test(testTransfer[2]!) ? 'Ethereum Sepolia' : 'Robinhood Chain Testnet',
      asset: 'ETH', amount: testTransfer[1]!, recipient: 'CONNECTED_OWNER' };
    createAuthoredTransfer('node-preview', fields);
    return { type: 'ADD_RH_TRANSFER', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  const solanaTransfer = parseSolanaTransferChat(input);
  if (solanaTransfer) {
    const fields: RobinhoodTransferInput = { network: solanaTransfer.network, asset: solanaTransfer.asset, amount: solanaTransfer.amount, recipient: solanaTransfer.recipient };
    createAuthoredTransfer('node-preview', fields);
    return { type: 'ADD_RH_TRANSFER', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  // KAN-20: a Solana pay list: 2..8 "<amount> SOL|USDC|USDT|BRS to <base58>" clauses, one asset, optional " on Solana" (mainnet only; base58 recipients name
  // Solana, as the single Solana send already infers). Recipients exactly as typed (validated case-sensitively by the authoring), never lower-cased.
  // The `i` flag covers the verbs, prepositions and symbols; the captured address is the original text. No decimal comma here (it would be ambiguous
  // with the list separator: such a request reaches the Copilot, which asks). "on Solana Devnet" does not match and stays the closed refusal below.
  const solanaPay = SOLANA_PAY_LIST.exec(input);
  if (solanaPay) {
    const lines = [...solanaPay[1]!.matchAll(new RegExp(SOLANA_PAY_CLAUSE, 'gi'))];
    const symbols = new Set(lines.map(line => line[2]!.toUpperCase()));
    if (symbols.size !== 1) throw new Error('BATCH_PAYMENT_ASSET_MIXED');
    const fields: BatchPaymentInput = { network: BATCH_PAYMENT_SOLANA_NETWORK, asset: [...symbols][0]!, payments: lines.map(line => ({ recipient: line[3]!, amount: line[1]! })) };
    createAuthoredBatchPayment('node-preview', fields);
    return { type: 'ADD_BATCH_PAYMENT', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  // BUILD-BITCOIN-WALLET-005 (P04): "pay 0.001 BTC to bc1… and 20000 sats to 3…" (optional "on Bitcoin"): ONE native BTC Batch Payment, each address and
  // amount exactly as written, in order. An address FloFi cannot verify, or named twice, is refused by the authoring, never corrected or merged.
  const bitcoinPay = BITCOIN_PAY_LIST.exec(input);
  if (bitcoinPay) {
    const lines = [...bitcoinPay[1]!.matchAll(new RegExp(BITCOIN_PAY_CLAUSE, 'gi'))];
    const fields: BatchPaymentInput = { network: BATCH_PAYMENT_BITCOIN_NETWORK, asset: 'BTC', payments: lines.map(line => {
      const sats = /^s/i.test(line[2]!) ? parseBitcoinAmount(line[1]!, 'SATS') : null;
      if (/^s/i.test(line[2]!) && !sats) throw new Error('BATCH_PAYMENT_AMOUNT_INVALID');
      return { recipient: line[3]!, amount: sats ? formatBtc(sats) : line[1]! };
    }) };
    createAuthoredBatchPayment('node-preview', fields);
    return { type: 'ADD_BATCH_PAYMENT', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: "pay 25 USDC to 0x… and 50 USDC to 0x… on Base" (also "batch pay …", commas between payments): ONE Batch
  // Payment, every recipient and amount exactly as written, in order; one asset for all of them. A recipient written twice is refused, never merged.
  const batchPay = new RegExp(`^(?:batch )?pay (.+) on (${CATALOG_CHAT_NETWORKS})$`, 'i').exec(input);
  const batchNetwork = batchPay ? catalogNetworkOfChatName(batchPay[2]!) : null;
  if (batchPay && batchNetwork) {
    const parts = batchPay[1]!.split(/\s*(?:,|\band\b)\s*/i).filter(Boolean);
    const lines = parts.map(part => new RegExp(`^([0-9]+(?:\\.[0-9]+)?) ${SYMBOL} to (0x[0-9a-fA-F]{40})$`, 'i').exec(part.trim()));
    if (lines.length >= 2 && lines.every(Boolean)) {
      const symbols = new Set(lines.map(line => symbolOn(batchNetwork.chain, line![2]!)));
      // Chat review M2: one asset pays every recipient. Two assets are a closed refusal, never left to an interpretation that could turn them into
      // separate (non-atomic) transfers.
      if (symbols.size !== 1) throw new Error('BATCH_PAYMENT_ASSET_MIXED');
      // Chat review H1: each recipient exactly as typed. `createAuthoredBatchPayment` applies the EIP-55 rule (a mixed-case address must be its exact
      // checksum encoding) and lower-cases it in the node; lower-casing it here first would have accepted a mistyped checksum.
      const fields: BatchPaymentInput = { network: batchNetwork.name as BatchPaymentInput['network'], asset: [...symbols][0]!,
        payments: lines.map(line => ({ recipient: line![3]!, amount: line![1]! })) };
      createAuthoredBatchPayment('node-preview', fields);
      return { type: 'ADD_BATCH_PAYMENT', input: fields, source: 'CHAT', baseRevision: workflow.revision };
    }
  }
  // Chat review C3: a request that is clearly a pay list ("(batch) pay <amount> <asset> to <x>, … on <network>", two or more payments, a network FloFi
  // knows) is only ever one Batch Payment. On a network Batch Payment does not pay (a test network, Solana, a network FloFi only names), or with a
  // recipient that is not an explicit 0x address ("my wallet", a name: never resolved by this grammar), it is a closed refusal, never left to an
  // interpretation that could author separate, non-atomic transfers. BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (R09–R12): the product chat hands a
  // list naming one of the account's saved recipients to the conversation engine, which resolves it locally into ONE Batch Payment.
  const payList = /^(?:batch )?pay (.+) on (.+)$/i.exec(input);
  const payNetwork = payList ? namedNetwork(payList[2]!) : null;
  if (payList && payNetwork) {
    const lines = payList[1]!.split(/\s*(?:,|\band\b)\s*/i).filter(Boolean).map(part => new RegExp(`^[0-9]+(?:\\.[0-9]+)? ${SYMBOL} to (\\S.*)$`, 'i').exec(part.trim()));
    if (lines.length >= 2 && lines.every(Boolean)) {
      if (!(BATCH_PAYMENT_NETWORKS as readonly string[]).includes(payNetwork.name)) throw new Error('BATCH_PAYMENT_NETWORK_UNSUPPORTED');
      // KAN-20: on Solana every recipient is one base58 wallet key, exactly as written ("my wallet", a name or a 0x address is never resolved).
      if (payNetwork.name === BATCH_PAYMENT_SOLANA_NETWORK) {
        if (lines.some(line => !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(line![2]!.trim()))) throw new Error('BATCH_PAYMENT_SOLANA_RECIPIENT_INVALID');
        // Only SOL, USDC, USDT and BRS of the verified registry (never a mint, a Token-2022 or another token): a closed refusal, never an interpretation.
        if (lines.some(line => !SOLANA_BATCH_PAYMENT_ASSETS.includes(line![1]!.trim().toUpperCase()))) throw new Error('BATCH_PAYMENT_ASSET_UNSUPPORTED');
      }
      // A Bitcoin list the grammar above did not take: another asset, or a recipient that is not an address.
      else if (payNetwork.name === BATCH_PAYMENT_BITCOIN_NETWORK)
        throw new Error(lines.every(line => /^(?:btc|bitcoins?|sats?|satoshis?)$/i.test(line![1]!.trim())) ? 'BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID' : 'BATCH_PAYMENT_ASSET_UNSUPPORTED');
      // A recipient that names no full address at all. One that holds an address with more words ("0x… on Base") is not this grammar: it is read as
      // before (the interpretation must still pair every payment exactly as written).
      else if (lines.some(line => !/0x[0-9a-fA-F]{40}/.test(line![2]!))) throw new Error('BATCH_PAYMENT_RECIPIENT_INVALID');
    }
  }
  const catalogTransfer = new RegExp(`^(?:transfer|send) ([0-9]+(?:\\.[0-9]+)?) ${SYMBOL} on (${CATALOG_CHAT_NETWORKS})(?: to (0x[0-9a-fA-F]{40}))?$`, 'i').exec(input);
  const transferNetwork = catalogTransfer ? catalogNetworkOfChatName(catalogTransfer[3]!) : null;
  if (catalogTransfer && transferNetwork) {
    const fields: RobinhoodTransferInput = { network: transferNetwork.name as RobinhoodTransferInput['network'], asset: symbolOn(transferNetwork.chain, catalogTransfer[2]!),
      amount: catalogTransfer[1]!, recipient: catalogTransfer[4]?.toLowerCase() ?? 'CONNECTED_OWNER' };
    createAuthoredTransfer('node-preview', fields);
    return { type: 'ADD_RH_TRANSFER', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  const rhLiquidity = parseCatalogLiquidityChat(input);
  if (rhLiquidity) {
    const fields: CryptoActionInput = { selection: { action: 'pool', network: rhLiquidity.network, from: rhLiquidity.tokenA, to: rhLiquidity.tokenB }, amount: rhLiquidity.amountA,
      secondAmount: rhLiquidity.amountB, slippage: rhLiquidity.slippage, fee: rhLiquidity.fee,
      ...rhLiquidity.rangeUnit === 'TICK' ? { rangeUnit: 'TICK' as const, lower: rhLiquidity.lower!, upper: rhLiquidity.upper! } : {} };
    createCryptoActionNode('node-preview', fields);
    return { type: 'ADD_CRYPTO_ACTION', input: fields, source: 'CHAT', baseRevision: workflow.revision };
  }
  const router = parseRouterChat(input);
  if (router) { createRouterNode('node-preview', router); return { type: 'ADD_ROUTER_BRIDGE', input: router, source: 'CHAT', baseRevision: workflow.revision }; }
  // BUILD-CROSSCHAIN-UNIVERSAL-001: every other bridge between the five mainnets (Solana in or out, another asset, a chosen destination asset or provider).
  const universal = parseUniversalChat(input);
  if (universal) { createUniversalBridgeFromInput('node-preview', universal); return { type: 'ADD_UNIVERSAL_BRIDGE', input: universal, source: 'CHAT', baseRevision: workflow.revision }; }
  const uniswapLiquidity = parseUniswapLiquidityChat(input);
  if (uniswapLiquidity) { createUniswapLiquidityNode('node-preview', uniswapLiquidity); return { type: 'ADD_UNISWAP_LIQUIDITY', input: uniswapLiquidity, source: 'CHAT', baseRevision: workflow.revision }; }
  // A Solana Devnet swap whose output funds an Orca position: "swap … then add liquidity all swapped devUSDC and 0.05 SOL …", or the output of an
  // existing swap step. The editor adds and links the steps exactly as the Canvas does.
  const composed = parseSolanaCompositionChat(input);
  if (composed) {
    if (composed.swap) createSolanaSwapNode('node-preview', composed.swap);
    else {
      const step = workflow.nodes.find(node => node.nodeId === composed.from), producer = step ? solanaSwapDetails(step) : null;
      if (!producer || producer.network !== 'Solana Devnet') throw new Error('UNKNOWN_SOLANA_SWAP_NODE');
      if (producer.to !== composed.bound) throw new Error('COMPOSITION_TOKEN_MISMATCH');
    }
    createSolanaLiquidityNode('node-preview', composed.liquidity);
    return { type: 'ADD_SOLANA_COMPOSITION', swap: composed.swap, from: composed.from, liquidity: composed.liquidity, source: 'CHAT', baseRevision: workflow.revision };
  }
  const solanaLiquidity = parseSolanaLiquidityChat(input);
  if (solanaLiquidity) { createSolanaLiquidityNode('node-preview', solanaLiquidity); return { type: 'ADD_SOLANA_LIQUIDITY', input: solanaLiquidity, source: 'CHAT', baseRevision: workflow.revision }; }
  const solana = parseSolanaSwapChat(input);
  if (solana) { createSolanaSwapNode('node-preview', solana); return { type: 'ADD_SOLANA_SWAP', input: solana, source: 'CHAT', baseRevision: workflow.revision }; }
  const solanaEdit = /^set (node-\d+) (amount|slippage) (\S+?)(?: bps)?$/i.exec(input);
  const solanaNode = solanaEdit && workflow.nodes.find(n => n.nodeId === solanaEdit[1]);
  const solanaFields = solanaNode && solanaSwapDetails(solanaNode);
  if (solanaEdit && solanaFields) {
    const updated = { ...solanaFields, [solanaEdit[2]!.toLowerCase()]: solanaEdit[3]! };
    createSolanaSwapNode(solanaNode!.nodeId, updated);
    return { type: 'SET_SOLANA_SWAP', nodeId: solanaNode!.nodeId, input: updated, source: 'CHAT', baseRevision: workflow.revision };
  }
  const supplyEdit = /^set (node-\d+) amount (\S+)$/i.exec(input);
  if (supplyEdit) {
    const node = workflow.nodes.find(n => n.nodeId === supplyEdit[1]);
    const withdrawn=node&&withdrawDetails(node as Parameters<typeof withdrawDetails>[0]);
    if(withdrawn){const updated={...withdrawn,amount:supplyEdit[2]!};createAuthoredWithdraw(node!.nodeId,updated);return {type:'SET_WITHDRAW',nodeId:node!.nodeId,input:updated,source:'CHAT',baseRevision:workflow.revision};}
    const fields = node && (repayDetails(node as Parameters<typeof repayDetails>[0]) ?? borrowDetails(node as Parameters<typeof borrowDetails>[0]) ?? supplyDetails(node as Parameters<typeof supplyDetails>[0]));
    if (fields) { const updated = { ...fields, amount: supplyEdit[2]! }; (node!.actionType==='repay'?createAuthoredRepay:node!.actionType==='borrow'?createAuthoredBorrow:createAuthoredSupply)(node!.nodeId, updated);
      return { type: node!.actionType==='repay'?'SET_REPAY':node!.actionType==='borrow'?'SET_BORROW':'SET_SUPPLY', nodeId: node!.nodeId, input: updated, source: 'CHAT', baseRevision: workflow.revision }; }
  }
  const crossChain = /^bridge ([0-9]+(?:\.[0-9]+)?) USDC from Base to Arbitrum via (LI\.FI|Across) and create Uniswap liquidity ticks (-?[0-9]+) to (-?[0-9]+) recipient (0x[0-9a-fA-F]{40})(?: without swap)?$/i.exec(input);
  if (crossChain) {
    parseBridgeAmount(crossChain[1]!); parseTick(`tick:${crossChain[3]}`); parseTick(`tick:${crossChain[4]}`);
    return { type: 'AUTHOR_CROSS_CHAIN_LIQUIDITY', source: 'CHAT', baseRevision: workflow.revision,
      input: { amount: crossChain[1]!, bridgeSlippageBps: '50', swapSlippageBps: '50',
        tickLower: crossChain[3]!, tickUpper: crossChain[4]!, recipient: crossChain[5]!.toLowerCase(),
        provider: crossChain[2]!.toLowerCase() === 'across' ? 'across.direct' : 'lifi.rest',
        noSwap: / without swap$/i.test(input) } };
  }
  const bridgeSwap = /^compose bridge ([0-9]+(?:\.[0-9]+)?) USDC from Base to Arbitrum slippage ([0-9]+) bps then swap to WETH slippage ([0-9]+) bps$/i.exec(input);
  if (bridgeSwap) { parseBridgeAmount(bridgeSwap[1]!); parseSlippage(bridgeSwap[2]!); parseSlippage(bridgeSwap[3]!);
    return { type: 'AUTHOR_BRIDGE_SWAP', input: { amount: bridgeSwap[1]!, slippageBps: bridgeSwap[2]!, swapSlippageBps: bridgeSwap[3]! }, source: 'CHAT', baseRevision: workflow.revision }; }
  const bridge = /^(bridge|set (node-\d+) bridge) ([0-9]+(?:\.[0-9]+)?) USDC from Base to Optimism slippage ([0-9]+) bps$/i.exec(input);
  if (bridge) { parseBridgeAmount(bridge[3]!); parseSlippage(bridge[4]!);
    const value = { amount: bridge[3]!, slippageBps: bridge[4]! };
    return bridge[2] ? { type: 'SET_BRIDGE', nodeId: bridge[2], input: value, source: 'CHAT', baseRevision: workflow.revision }
      : { type: 'ADD_BRIDGE', input: value, source: 'CHAT', baseRevision: workflow.revision }; }
  const composition = /^compose swap ([0-9]+(?:\.[0-9]+)?) USDC to WETH slippage ([0-9]+) bps then mint maximum ([0-9]+(?:\.[0-9]+)?) WETH and ([0-9]+(?:\.[0-9]+)?) USDC minimum ([0-9]+(?:\.[0-9]+)?) WETH and ([0-9]+(?:\.[0-9]+)?) USDC ticks (-?[0-9]+) to (-?[0-9]+) safe (0x[0-9a-fA-F]{40})$/i.exec(input);
  if (composition) {
    parseHumanAmount(composition[1], 'USDC', context); parseSlippage(composition[2]);
    parseHumanAmount(composition[3], 'WETH', context); parseHumanAmount(composition[4], 'USDC', context);
    parseTick(`tick:${composition[7]}`); parseTick(`tick:${composition[8]}`);
    const safe = composition[9]!.toLowerCase();
    return { type: 'AUTHOR_COMPOSITION', safe, input: { swapUSDC: composition[1]!, slippageBps: composition[2]!,
      mint: { weth: composition[3]!, usdc: composition[4]!, minimumWeth: composition[5]!, minimumUsdc: composition[6]!,
        tickLower: composition[7]!, tickUpper: composition[8]!, recipient: safe } }, source: 'CHAT', baseRevision: workflow.revision };
  }
  const liquidity = /^(add liquidity|set (node-\d+) liquidity) ([0-9]+(?:\.[0-9]+)?) WETH and ([0-9]+(?:\.[0-9]+)?) USDC minimum ([0-9]+(?:\.[0-9]+)?) WETH and ([0-9]+(?:\.[0-9]+)?) USDC ticks (-?[0-9]+) to (-?[0-9]+) recipient (0x[0-9a-fA-F]{40})$/i.exec(input);
  if (liquidity) {
    parseHumanAmount(liquidity[3], 'WETH', context); parseHumanAmount(liquidity[4], 'USDC', context);
    parseTick(`tick:${liquidity[7]}`); parseTick(`tick:${liquidity[8]}`);
    const details: LiquidityInput = { weth: liquidity[3]!, usdc: liquidity[4]!, minimumWeth: liquidity[5]!, minimumUsdc: liquidity[6]!, tickLower: liquidity[7]!, tickUpper: liquidity[8]!, recipient: liquidity[9]!.toLowerCase() };
    return liquidity[2] ? { type: 'SET_LIQUIDITY', nodeId: liquidity[2], input: details, source: 'CHAT', baseRevision: workflow.revision }
      : { type: 'ADD_LIQUIDITY', input: details, source: 'CHAT', baseRevision: workflow.revision };
  }
  const swap = /^swap ([0-9]+(?:\.[0-9]+)?) (USDC|WETH) to (USDC|WETH) on (Base|Base Sepolia|Ethereum Sepolia) slippage ([0-9]+) bps$/i.exec(input);
  if (swap) {
    const from = swap[2]!.toUpperCase(), to = swap[3]!.toUpperCase();
    if (from === to) throw new Error('INVALID_ASSET_PAIR');
    const direction: Direction = from === 'USDC' && to === 'WETH' ? 'USDC_TO_WETH' : from === 'WETH' && to === 'USDC' ? 'WETH_TO_USDC' : (() => { throw new Error('INVALID_ASSET_PAIR'); })();
    const network = swap[4]!.toLowerCase(), testnet = network === 'base sepolia', ethereum = network === 'ethereum sepolia';
    // Each network's own trusted assets bound the amount; a symbol never borrows another network's identity.
    parseHumanAmount(swap[1], from as 'USDC' | 'WETH', ethereum ? createEthereumSepoliaReviewContext() : testnet ? createBaseSepoliaReviewContext() : context);
    parseSlippage(swap[5]);
    return { type: ethereum ? 'ADD_ETHEREUM_SEPOLIA_SWAP' : testnet ? 'ADD_TESTNET_SWAP' : 'ADD_SWAP', direction, amount: swap[1]!, slippage: swap[5]!, source: 'CHAT', baseRevision: workflow.revision };
  }
  const amount = /^set (node-\d+) amount (\S+)$/i.exec(input);
  if (amount && workflow.nodes.find(n => n.nodeId === amount[1])?.actionType === SWAP_ACTION) {
    const node = workflow.nodes.find(n => n.nodeId === amount[1])!;
    const details = swapDetails(node, context);
    if (!details) throw new Error('INVALID_SWAP_NODE');
    parseHumanAmount(amount[2], details.from, context);
    return { type: 'SET_SWAP_AMOUNT', nodeId: amount[1]!, amount: amount[2]!, source: 'CHAT', baseRevision: workflow.revision };
  }
  const slippage = /^set (node-\d+) slippage (\S+) bps$/i.exec(input);
  if (slippage) {
    parseSlippage(slippage[2]);
    return { type: 'SET_SLIPPAGE', nodeId: slippage[1]!, slippage: slippage[2]!, source: 'CHAT', baseRevision: workflow.revision };
  }
  return parseMockCommand(input.toLowerCase(), workflow.revision);
}
const plainFields = (fields: unknown, keys: readonly string[], max: number) => !!fields && typeof fields === 'object' && !Array.isArray(fields) &&
  Object.getPrototypeOf(fields) === Object.prototype && Reflect.ownKeys(fields).sort().join() === [...keys].sort().join() &&
  Object.values(fields).every(v => typeof v === 'string' && v.length <= max);
function solanaSwapInputValid(fields: unknown): boolean {
  // 48: an exact `mint@decimals` side (CG-005: a token from market data) is at most 44 + 1 + 3 characters.
  if (!plainFields(fields, ['network', 'from', 'to', 'amount', 'slippage'], 48)) return false;
  try { createSolanaSwapNode('node-preview', fields as SolanaSwapInput); return true; } catch { return false; }
}
function solanaLiquidityInputValid(fields: unknown): boolean {
  const base = ['network', 'maxSol', 'maxDevUsdc', 'rangeUnit', 'lower', 'upper', 'slippage'];
  if (!plainFields(fields, base, 40) && !plainFields(fields, [...base, 'provider'], 40)) return false;
  try { createSolanaLiquidityNode('node-preview', fields as SolanaLiquidityInput); return true; } catch { return false; }
}
export function commandIsValid(input: unknown): input is Command {
  try {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.getPrototypeOf(input) !== Object.prototype) return false;
  const keys = Reflect.ownKeys(input);
  if (keys.some(key => typeof key !== 'string' || (() => {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    return !descriptor || !descriptor.enumerable || !('value' in descriptor);
  })())) return false;
  const command = input as Record<string, unknown>;
  if (!Number.isSafeInteger(command.baseRevision) || (command.baseRevision as number) < 0
      || !['CHAT', 'CANVAS'].includes(command.source as string)) return false;
  const fields: Record<string, string[]> = {
    ADD_SEQUENCE: ['steps'], ADD_CRYPTO_ACTION: ['input'], SET_CRYPTO_ACTION: ['nodeId', 'input'], AUTHOR_PERP: ['input'],
    AUTHOR_LENDING:['input'], ADD_RH_TRANSFER: ['input'], SET_RH_TRANSFER: ['nodeId','input'], ADD_BATCH_PAYMENT: ['input'], SET_BATCH_PAYMENT: ['nodeId','input'], ADD_WITHDRAW: ['input'], SET_WITHDRAW: ['nodeId','input'], ADD_REPAY: ['input'], SET_REPAY: ['nodeId','input'], ADD_BORROW: ['input'], SET_BORROW: ['nodeId','input'], ADD_SUPPLY: ['input'], SET_SUPPLY: ['nodeId','input'], ADD_SOLANA_SWAP: ['input'], SET_SOLANA_SWAP: ['nodeId','input'], ADD_SOLANA_LIQUIDITY: ['input'], SET_SOLANA_LIQUIDITY: ['nodeId','input'], ADD_SOLANA_COMPOSITION: ['swap', 'from', 'liquidity'], MANAGE_SOLANA_POSITION: ['input', 'positionMint', 'operation', 'partBps'], MANAGE_LIQUIDITY_POSITION: ['choice', 'pool'], ADD_UNISWAP_LIQUIDITY: ['input'], SET_UNISWAP_LIQUIDITY: ['nodeId','input'], ADD_ROUTER_BRIDGE: ['input'], SET_ROUTER_BRIDGE: ['nodeId','input'], ADD_UNIVERSAL_BRIDGE: ['input'], SET_UNIVERSAL_BRIDGE: ['nodeId','input'], ADD: ['kind'], AUTHOR_CROSS_CHAIN_LIQUIDITY: ['input'], AUTHOR_BRIDGE_SWAP: ['input'], AUTHOR_ACROSS: ['input'], ADD_BRIDGE: ['input'], SET_BRIDGE: ['nodeId', 'input'], SET_AMOUNT: ['nodeId', 'amount'], LOCK: ['nodeId', 'locked'], AUTHOR_COMPOSITION: ['safe', 'input'], ADD_LIQUIDITY: ['input'], SET_LIQUIDITY: ['nodeId', 'input'],
    CONNECT: ['from', 'to'], DISCONNECT: ['from', 'to'], REMOVE: ['nodeId'], REMOVE_MANY: ['nodeIds'], ADD_SWAP: ['direction', 'amount', 'slippage'], ADD_TESTNET_SWAP: ['direction', 'amount', 'slippage'], ADD_ETHEREUM_SEPOLIA_SWAP: ['direction', 'amount', 'slippage'], ADD_COW_SWAP: ['direction', 'amount', 'slippage'],
    SET_SWAP_AMOUNT: ['nodeId', 'amount'], SET_SLIPPAGE: ['nodeId', 'slippage'],
  };
  if (command.type === 'ADD_SEQUENCE') fields.ADD_SEQUENCE = ['steps', ...['exactLast', 'shares'].filter(name => Object.hasOwn(command, name))];
  if (typeof command.type !== 'string' || !fields[command.type]
      || (keys as string[]).sort().join() !== ['type', 'source', 'baseRevision', ...fields[command.type]!].sort().join()) return false;
  const id = (value: unknown) => typeof value === 'string' && /^node-\d{3,16}$/.test(value);
  const nodeRef = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
  switch (command.type) {
    // Two to eight authoring steps of the same source, each itself a valid command of a sequence-step type; never nested.
    case 'ADD_SEQUENCE': return Array.isArray(command.steps) && Object.getPrototypeOf(command.steps) === Array.prototype && command.steps.length >= 2 &&
      command.steps.length <= MAX_SEQUENCE_STEPS && Reflect.ownKeys(command.steps).length === command.steps.length + 1 &&
      command.steps.every(step => !!step && typeof step === 'object' && SEQUENCE_STEP_COMMANDS.includes((step as { type?: unknown }).type as string) &&
        (step as { source?: unknown }).source === command.source && commandIsValid(step)) &&
      (!Object.hasOwn(command, 'exactLast') || command.exactLast === true && !Object.hasOwn(command, 'shares') && exactStep(command.steps.at(-1))) &&
      (!Object.hasOwn(command, 'shares') || Array.isArray(command.shares) && command.shares.length === command.steps.length && command.shares[0] === null &&
        command.shares.some(share => share !== null) && command.shares.every((share, at) => share === null || validShare(share) && !poolStep((command.steps as unknown[])[at])));
    case 'ADD_CRYPTO_ACTION':
    case 'SET_CRYPTO_ACTION': {
      if (command.type === 'SET_CRYPTO_ACTION' && !id(command.nodeId)) return false;
      try { createCryptoActionNode('node-preview', command.input as CryptoActionInput); return true; } catch { return false; }
    }
    case 'AUTHOR_LENDING': {try{createAuthoredLending('lending-preview',0,command.input as LendingInput);return true;}catch{return false;}}
    case 'AUTHOR_PERP': {
      // A closed input: exactly the fields of an open or of a close, all short strings; the contract re-checks every value.
      const fields = command.input as Record<string, unknown> | null;
      if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.getPrototypeOf(fields) !== Object.prototype) return false;
      const expected = fields.operation === 'open' ? 'collateral,leverage,market,operation,side,slippage' : fields.operation === 'close' ? 'market,operation,position,side,slippage' : null;
      if (!expected || Reflect.ownKeys(fields).sort().join() !== expected || !Object.values(fields).every(v => typeof v === 'string' && v.length <= 64)) return false;
      try { createJupiterPerpsWorkflowNode('node-preview', fields as unknown as JupiterPerpsInput); return true; } catch { return false; }
    }
    case 'ADD_RH_TRANSFER':
    case 'SET_RH_TRANSFER': {
      if(command.type==='SET_RH_TRANSFER'&&!id(command.nodeId))return false;
      const fields=command.input;
      // BUILD-RH-002: a recipient may be an explicit 42-character address on Robinhood Chain (BUILD-BASE-001: and Base).
      // BUILD-SOLANA-TRANSFER-UX-001: a Solana SPL token named by mint also states its decimals and token program (no other optional field).
      const keys=Reflect.ownKeys(fields??{}).sort().join(), base=['network','asset','amount','recipient'].sort().join(), mint=['network','asset','amount','recipient','decimals','program'].sort().join();
      if(!fields||typeof fields!=='object'||Array.isArray(fields)||Object.getPrototypeOf(fields)!==Object.prototype||(keys!==base&&!(keys===mint&&isSolanaTransferNetwork(String((fields as {network?:unknown}).network))))||!Object.values(fields).every(v=>typeof v==='string'&&v.length<=64))return false;
      try{createAuthoredTransfer('node-preview',fields as RobinhoodTransferInput);return true;}catch{return false;}
    }
    case 'ADD_BATCH_PAYMENT':
    case 'SET_BATCH_PAYMENT': {
      if (command.type === 'SET_BATCH_PAYMENT' && !id(command.nodeId)) return false;
      const fields = command.input as unknown;
      // A closed input: network, asset and 2..8 payments of exactly {recipient, amount}, all short strings.
      if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.getPrototypeOf(fields) !== Object.prototype) return false;
      const f = fields as { network?: unknown; asset?: unknown; payments?: unknown };
      if (Reflect.ownKeys(f).sort().join() !== 'asset,network,payments' || typeof f.network !== 'string' || typeof f.asset !== 'string' || f.asset.length > 64 ||
          !Array.isArray(f.payments) || f.payments.length > 8 || !f.payments.every(p => p && typeof p === 'object' && !Array.isArray(p) &&
            Reflect.ownKeys(p).sort().join() === 'amount,recipient' && typeof (p as { recipient: unknown }).recipient === 'string' &&
            typeof (p as { amount: unknown }).amount === 'string' && (p as { amount: string }).amount.length <= 64 && (p as { recipient: string }).recipient.length <= 64)) return false;
      try { createAuthoredBatchPayment('node-preview', fields as BatchPaymentInput); return true; } catch { return false; }
    }
    case 'ADD_WITHDRAW':
    case 'SET_WITHDRAW': {
      if(command.type==='SET_WITHDRAW'&&!id(command.nodeId))return false;
      const fields=command.input;
      if(!fields||typeof fields!=='object'||Array.isArray(fields)||Object.getPrototypeOf(fields)!==Object.prototype||Reflect.ownKeys(fields).sort().join()!==['network','asset','amount','recipient'].sort().join()||!Object.values(fields).every(v=>typeof v==='string'&&v.length<=80))return false;
      try{createAuthoredWithdraw('node-preview',fields as WithdrawInput);return true;}catch{return false;}
    }
    case 'ADD_REPAY':
    case 'SET_REPAY':
    case 'ADD_BORROW':
    case 'SET_BORROW':
    case 'ADD_SUPPLY':
    case 'SET_SUPPLY': {
      if ((command.type === 'SET_SUPPLY'||command.type==='SET_BORROW'||command.type==='SET_REPAY') && !id(command.nodeId)) return false;
      const fields = command.input;
      if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.getPrototypeOf(fields) !== Object.prototype ||
          Reflect.ownKeys(fields).sort().join() !== ['network','asset','amount','beneficiary'].sort().join() ||
          !Object.values(fields).every(v => typeof v === 'string' && v.length <= 80)) return false;
      try { (command.type==='ADD_REPAY'||command.type==='SET_REPAY'?createAuthoredRepay:command.type==='ADD_BORROW'||command.type==='SET_BORROW'?createAuthoredBorrow:createAuthoredSupply)('node-preview', fields as SupplyInput); return true; } catch { return false; }
    }
    case 'ADD_SOLANA_SWAP':
    case 'SET_SOLANA_SWAP': {
      if (command.type === 'SET_SOLANA_SWAP' && !id(command.nodeId)) return false;
      return solanaSwapInputValid(command.input);
    }
    case 'ADD_SOLANA_LIQUIDITY':
    case 'SET_SOLANA_LIQUIDITY': {
      if (command.type === 'SET_SOLANA_LIQUIDITY' && !id(command.nodeId)) return false;
      return solanaLiquidityInputValid(command.input);
    }
    case 'ADD_SOLANA_COMPOSITION':
      return (command.swap === null ? id(command.from) : command.from === null && solanaSwapInputValid(command.swap)) && solanaLiquidityInputValid(command.liquidity);
    case 'MANAGE_LIQUIDITY_POSITION': {
      const pool = command.pool as Partial<LiquidityPositionPoolInput> | undefined, units = /^(0|[1-9][0-9]{0,77})$/;
      const token = (t: unknown) => !!t && typeof t === 'object' && typeof (t as LiquidityPositionToken).symbol === 'string' &&
        typeof (t as LiquidityPositionToken).address === 'string' && Number.isSafeInteger((t as LiquidityPositionToken).decimals);
      return liquidityPositionChoiceValid(command.choice) && !!pool && typeof pool === 'object' && token(pool.token0) && token(pool.token1) &&
        Number.isSafeInteger(pool.feeTier) && Number.isSafeInteger(pool.tickLower) && Number.isSafeInteger(pool.tickUpper) && pool.tickLower! < pool.tickUpper! &&
        typeof pool.amount0 === 'string' && units.test(pool.amount0) && typeof pool.amount1 === 'string' && units.test(pool.amount1) &&
        Number.isSafeInteger(pool.slippageBps) && pool.slippageBps! >= 1 && pool.slippageBps! <= 10_000;
    }
    case 'MANAGE_SOLANA_POSITION':
      return solanaLiquidityInputValid(command.input) && typeof command.positionMint === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(command.positionMint) &&
        (command.operation === 'EXIT' ? command.partBps === null
          : command.operation === 'DECREASE_PARTIAL' && Number.isSafeInteger(command.partBps) && (command.partBps as number) >= 1 && (command.partBps as number) <= 9_999);
    case 'ADD_UNISWAP_LIQUIDITY':
    case 'SET_UNISWAP_LIQUIDITY': {
      if (command.type === 'SET_UNISWAP_LIQUIDITY' && !id(command.nodeId)) return false;
      const fields = command.input;
      if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.getPrototypeOf(fields) !== Object.prototype ||
          Reflect.ownKeys(fields).sort().join() !== ['network','maxUsdc','maxWeth','rangeUnit','lower','upper','slippage'].sort().join() ||
          !Object.values(fields).every(v => typeof v === 'string' && v.length <= 40)) return false;
      try { createUniswapLiquidityNode('node-preview', fields as UniswapLiquidityInput); return true; } catch { return false; }
    }
    case 'ADD_ROUTER_BRIDGE':
    case 'SET_ROUTER_BRIDGE': {
      if (command.type === 'SET_ROUTER_BRIDGE' && !id(command.nodeId)) return false;
      const fields = command.input;
      if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.getPrototypeOf(fields) !== Object.prototype ||
          Reflect.ownKeys(fields).sort().join() !== ['source','destination','token','amount','recipient','slippage','routing'].sort().join() ||
          !Object.values(fields).every(v => typeof v === 'string' && v.length <= 80)) return false;
      try { createRouterNode('node-preview', fields as RouterBridgeInput); return true; } catch { return false; }
    }
    case 'ADD_UNIVERSAL_BRIDGE':
    case 'SET_UNIVERSAL_BRIDGE': {
      if (command.type === 'SET_UNIVERSAL_BRIDGE' && !id(command.nodeId)) return false;
      const fields = command.input;
      if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.getPrototypeOf(fields) !== Object.prototype ||
          Reflect.ownKeys(fields).sort().join() !== ['source','destination','inputAsset','outputAsset','amount','recipient','slippage','routing'].sort().join() ||
          !Object.values(fields).every(v => typeof v === 'string' && v.length <= 80)) return false;
      try { createUniversalBridgeFromInput('node-preview', fields as UniversalBridgeInput); return true; } catch { return false; }
    }
    case 'ADD': return actionKinds.includes(command.kind as ActionKind);
    case 'SET_AMOUNT': return id(command.nodeId) && typeof command.amount === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(command.amount);
    case 'LOCK': return id(command.nodeId) && typeof command.locked === 'boolean' && command.source === 'CANVAS';
    case 'CONNECT':
    case 'DISCONNECT': return [command.from, command.to].every(value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value));
    // BUILD-SOLANA-MAINNET-001 (requirement D): any action can be deleted, whatever its identifier (authored, Copilot, lending or BUILD-009 ids).
    case 'REMOVE': return nodeRef(command.nodeId);
    // The Canvas selection, or "remove both" in the chat (a proposal the person still applies).
    case 'REMOVE_MANY': return Array.isArray(command.nodeIds)
      && command.nodeIds.length > 0 && command.nodeIds.length <= 1024
      && command.nodeIds.every(nodeRef) && new Set(command.nodeIds).size === command.nodeIds.length;
    case 'AUTHOR_COMPOSITION': {
      if (typeof command.safe !== 'string' || !/^0x[0-9a-f]{40}$/.test(command.safe)) return false;
      const value = command.input;
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype ||
          Reflect.ownKeys(value).sort().join() !== ['swapUSDC', 'slippageBps', 'mint'].sort().join()) return false;
      const v = value as Record<string, unknown>;
      if (typeof v.swapUSDC !== 'string' || v.swapUSDC.length > 80 || typeof v.slippageBps !== 'string' || v.slippageBps.length > 5) return false;
      const mint = v.mint;
      return !!mint && typeof mint === 'object' && !Array.isArray(mint) && Object.getPrototypeOf(mint) === Object.prototype &&
        Reflect.ownKeys(mint).sort().join() === ['weth', 'usdc', 'minimumWeth', 'minimumUsdc', 'tickLower', 'tickUpper', 'recipient'].sort().join() &&
        Object.values(mint).every(item => typeof item === 'string' && item.length <= 80);
    }
    case 'AUTHOR_CROSS_CHAIN_LIQUIDITY': {
      const value = command.input;
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype ||
          Reflect.ownKeys(value).sort().join() !== ['amount','bridgeSlippageBps','swapSlippageBps','tickLower','tickUpper','recipient','provider','noSwap'].sort().join()) return false;
      const v = value as Record<string, unknown>;
      return ['amount','bridgeSlippageBps','swapSlippageBps','tickLower','tickUpper','recipient'].every(key => typeof v[key] === 'string' && (v[key] as string).length <= 80)
        && ['lifi.rest','across.direct'].includes(v.provider as string) && typeof v.noSwap === 'boolean';
    }
    case 'AUTHOR_BRIDGE_SWAP': {
      const value = command.input;
      return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
        && Reflect.ownKeys(value).sort().join() === ['amount','slippageBps','swapSlippageBps'].sort().join()
        && Object.values(value).every(item => typeof item === 'string' && item.length <= 40);
    }
    case 'AUTHOR_ACROSS':
    case 'ADD_BRIDGE':
    case 'SET_BRIDGE': {
      if (command.type === 'SET_BRIDGE' && !id(command.nodeId)) return false;
      const value = command.input;
      return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
        && Reflect.ownKeys(value).sort().join() === ['amount','slippageBps'].sort().join()
        && Object.values(value).every(item => typeof item === 'string' && item.length <= 40);
    }
    case 'ADD_LIQUIDITY':
    case 'SET_LIQUIDITY': {
      if (command.type === 'SET_LIQUIDITY' && !id(command.nodeId)) return false;
      const value = command.input;
      return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
        && Reflect.ownKeys(value).sort().join() === ['weth', 'usdc', 'minimumWeth', 'minimumUsdc', 'tickLower', 'tickUpper', 'recipient'].sort().join()
        && Object.values(value).every(item => typeof item === 'string' && item.length <= 80);
    }
    case 'ADD_SWAP':
    case 'ADD_TESTNET_SWAP':
    case 'ADD_ETHEREUM_SEPOLIA_SWAP':
    case 'ADD_COW_SWAP': return ['USDC_TO_WETH', 'WETH_TO_USDC'].includes(command.direction as string)
      && typeof command.amount === 'string' && command.amount.length <= 80
      && typeof command.slippage === 'string' && command.slippage.length <= 5;
    case 'SET_SWAP_AMOUNT': return id(command.nodeId) && typeof command.amount === 'string' && command.amount.length <= 80;
    case 'SET_SLIPPAGE': return id(command.nodeId) && typeof command.slippage === 'string' && command.slippage.length <= 5;
    default: return id(command.nodeId);
  }
  } catch { return false; }
}
export function amountOf(node: Workflow['nodes'][number]): string {
  const input = node.inputs.find(p => p.name === (node.actionType === SWAP_ACTION || node.actionType === BRIDGE_ACTION ? 'amount-in' : 'amount'));
  return input?.kind === 'QUANTITY' ? input.value.amount : '';
}
export function summarize(workflow: Workflow, context?: ReviewContext): string {
  const lending=lendingDetails(workflow as SemanticWorkflow);
  if(lending)return `Revision ${workflow.revision}. Supply ${lending.supply} Aave USDC → HF ≥ 2.0 checkpoint → Borrow ${lending.borrow} Aave USDC → Swap exactly the borrowed Aave USDC to WETH on Base Sepolia; slippage ${lending.slippage} bps; owner ${lending.owner}. Debt remains after Swap.`;
  // BUILD-SOLANA-TRANSFER-UX-001: template units (`mock-*`, `mock:local`, sample units) are never described as user actions.
  return `Revision ${workflow.revision}. ` + workflow.nodes.filter(node => !node.actionType.startsWith('mock-')).map(node => {
    const solana = solanaSwapDetails(node);
    if (solana) return `${node.nodeId}: Swap ${solana.amount} ${solana.from} to ${solana.to} on ${solana.network} via ${solanaSwapLabels(solana.network).provider}, ${solana.slippage} bps, quote required.`;
    const transfer=transferDetails(node as Parameters<typeof transferDetails>[0]);
    // BUILD-SOLANA-TRANSFER-UX-001: a Solana transfer always names its recipient; mainnet-beta moves real funds, Devnet test tokens.
    // BUILD-BITCOIN-WALLET-003: native BTC to an explicit Bitcoin address, signed in the owner's own Bitcoin wallet.
    if(transfer&&transfer.network==='Bitcoin')return `${node.nodeId}: Send ${transfer.amount} BTC on Bitcoin to ${transfer.recipient}; native BTC, real funds, simulation, review and your Bitcoin wallet signature required.`;
    if(transfer&&isSolanaTransferNetwork(transfer.network))return `${node.nodeId}: Send ${transfer.amount} ${transfer.decimals===undefined?transfer.asset:`SPL token ${transfer.asset}`} on ${transfer.network} to ${transfer.recipient}; ${transfer.network==='Solana'?'real funds':'test tokens'}, simulation and review required.`;
    if(transfer&&networkIdentity(transfer.network)?.environment==='MAINNET')return `${node.nodeId}: Transfer ${transfer.amount} ${transfer.asset} on ${transfer.network} to ${transfer.recipient==='CONNECTED_OWNER'?'the connected owner':transfer.recipient}; real funds, simulation and review required.`;
    if(transfer)return `${node.nodeId}: Self-transfer ${transfer.amount} test ETH on ${transfer.network} to the connected owner; chain execution proof, not DeFi.`;
    const catalogSwap=catalogSwapDetails(node);
    if(catalogSwap)return `${node.nodeId}: Swap ${catalogSwap.amount} ${catalogSwap.from} to ${catalogSwap.to} on ${catalogSwap.network} via Uniswap v3, ${catalogSwap.slippage} bps; real funds, quote required.`;
    const rhPool=robinhoodLiquidityDetails(node);
    if(rhPool)return `${node.nodeId}: Concentrated liquidity on ${rhPool.network} via ${rhPool.provider}, up to ${rhPool.amountA} ${rhPool.tokenA} and ${rhPool.amountB} ${rhPool.tokenB}, ${rhPool.fullRange?'full range':`${rhPool.lowerPrice}–${rhPool.upperPrice} ${rhPool.priceUnit}`} (ticks ${rhPool.tickLower} to ${rhPool.tickUpper}, fee ${rhPool.fee/10_000}%), ${rhPool.slippage} bps; real funds, simulation required.`;
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Kamino Lend / Jupiter Lend step names its protocol, market, amount mode and position.
    const lent = solanaLendingDetails(node);
    if (lent) {
      const verb = { supply: 'Supply', borrow: 'Borrow', repay: 'Repay', withdraw: 'Withdraw' }[lent.action], where = `${lent.providerLabel} (${lent.label}) on ${lent.network}`;
      const amount = lent.mode === 'FULL' ? lent.action === 'repay' ? `all (spending at most ${lent.amount} ${lent.asset.symbol})` : `all (expected ${lent.amount} ${lent.asset.symbol})`
        : `${lent.amount} ${lent.asset.symbol}`;
      const position = lent.position === 'DEFAULT' ? lent.product === 'JUPITER_EARN' ? 'the connected owner\'s Earn deposit' : 'the connected owner\'s position in this market'
        : `position ${lent.position}`;
      return `${node.nodeId}: ${verb} ${amount} ${lent.action === 'supply' || lent.action === 'repay' ? 'to' : 'from'} ${where}, ${position}; real funds, simulation and review required.`;
    }
    const withdrawn=withdrawDetails(node as Parameters<typeof withdrawDetails>[0]);
    if(withdrawn)return `${node.nodeId}: Withdraw ${withdrawn.amount} ${withdrawn.asset} from Aave V3 on ${withdrawn.network}, recipient connected owner at Review.`;
    const repaid=repayDetails(node as Parameters<typeof repayDetails>[0]);
    if(repaid)return `${node.nodeId}: Repay ${repaid.amount} ${repaid.asset} to Aave V3 on ${repaid.network}, variable debt mode 2, onBehalfOf ${repaid.beneficiary}.`;
    const uni = uniswapLiquidityDetails(node);
    if (uni) return `${node.nodeId}: Concentrated liquidity on ${uni.network} via ${uni.provider}, up to ${uni.maxUsdc} USDC and ${uni.maxWeth} WETH, ${uni.lowerPrice}–${uni.upperPrice} USDC per WETH (ticks ${uni.tickLower} to ${uni.tickUpper}, fee 0.05%), ${uni.slippage} bps, simulation required.`;
    const orca = solanaLiquidityDetails(node);
    if (orca) return `${node.nodeId}: Concentrated liquidity on ${orca.network} via ${orca.provider}, up to ${orca.maxSol} SOL and ${orca.maxDevUsdc} ${orca.tokenB}, ${orca.lowerPrice}–${orca.upperPrice} ${orca.tokenB} per SOL (ticks ${orca.tickLower} to ${orca.tickUpper}), ${orca.slippage} bps, simulation required.${orca.source ? ` The ${orca.source.token === 1 ? 'devUSDC' : 'SOL'} maximum is capped by the actual reconciled output of ${orca.source.nodeId}${orca.source.fullOutput ? ' (100% of it)' : ''}.` : ''}`;
    const borrowed = borrowDetails(node as Parameters<typeof borrowDetails>[0]);
    if(borrowed)return `${node.nodeId}: Borrow ${borrowed.amount} ${borrowed.asset} from Aave V3 on ${borrowed.network}, variable rate, borrower ${borrowed.beneficiary}.`;
    const supply = supplyDetails(node as Parameters<typeof supplyDetails>[0]);
    if (supply) return `${node.nodeId}: Supply ${supply.amount} ${supply.asset} to Aave V3 on ${supply.network}, beneficiary ${supply.beneficiary}.`;
    const routed = routerDetails(node);
    if (routed) return `${node.nodeId}: Cross-chain bridge ${routed.amount} ${routed.token} from ${routed.source} to ${routed.destination}${routed.destinationToken !== routed.token ? ` (delivered as ${routed.destinationToken})` : ''}, recipient ${routed.recipientLabel}, ${routed.slippage} bps, routing ${ROUTER_ROUTING_LABEL[routed.routing]}; quote, simulation and route review required.`;
    // P0 catalog reliability: a Universal Router bridge also matches the legacy reader below (its text is the BUILD-008 Base bridge): checked first.
    const universal = universalBridgeDetails(node);
    if (universal) return `${node.nodeId}: Cross-chain bridge ${universal.amount} ${universal.inputSymbol} from ${universal.sourceLabel} to ${universal.destinationLabel}` +
      `${universal.outputSymbol !== universal.inputSymbol ? ` (delivered as ${universal.outputSymbol})` : ''}, ${universal.slippage} bps; route, simulation and route review required.`;
    const bridge = bridgeDetails(node);
    if (bridge) return `${node.nodeId}: Base to ${node.expectedOutputs[0]?.asset.chainId === 'eip155:42161' ? 'Arbitrum' : 'Optimism'} USDC bridge, ${bridge.amount} USDC, ${bridge.slippageBps} bps, unquoted.`;
    const position = context && liquidityDetails(node, context);
    if (position) return `${node.nodeId}: Uniswap v3 Base WETH/USDC position, ${position.amountWeth} WETH units and ${position.amountUsdc} USDC units maximum, minimums ${position.minimumWeth} WETH and ${position.minimumUsdc} USDC units, ticks ${position.tickLower} to ${position.tickUpper}, recipient ${position.recipient}.`;
    const details = context && swapDetails(node, context);
    if (details) return `${node.nodeId}: ${directionLabel(details.from === 'USDC' ? 'USDC_TO_WETH' : 'WETH_TO_USDC')}, ${details.amount} ${details.from}, ${details.slippage} bps, unquoted on Base.`;
    return `${node.nodeId}: ${node.actionType} on ${networkIdentity(node.chainId)?.name ?? node.chainId}`
      + `${node.lockedParameters.length ? ', amount locked' : ''}`
      + `${node.dependencies.length ? ', after ' + node.dependencies.join(', ') : ''}.`;
  }).join(' ');
}

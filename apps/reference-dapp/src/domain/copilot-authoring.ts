// SPDX-License-Identifier: AGPL-3.0-only
import { AGENT_COPY, quoteDiffers, quotedIn, slipOf, type AgentShare, type AgentStep } from './agent-typed';
import { jupiterPerpsCodeText } from './jupiter-perps-presentation';
import { relativeAmountIn } from './relative-amount';
import { amountReadings, canonicalDecimal, spokenNumbers } from './written-number';
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import { parseLocalCommand, type Command } from './commands';
import type { Workflow } from './initial-workflow';
import { ROUTER_DEFAULT_SLIPPAGE, ROUTER_NETWORK_OPTIONS } from './router-authoring';
import { formatTokenAmount, isSolanaTokenReference } from './jupiter-authoring';
import { displayTokenAmount, type DisplayRounding } from './token-amount-display';
import { DEFAULT_SLIPPAGE, bpsToPercent } from './slippage-policy';
import { UNISWAP_LIQUIDITY_DEFAULT_SLIPPAGE } from './uniswap-liquidity-authoring';
import { ROBINHOOD_LIQUIDITY_DEFAULT_SLIPPAGE } from './robinhood-liquidity-authoring';
import { SOLANA_LIQUIDITY_DEFAULT_SLIPPAGE } from './solana-liquidity-authoring';
import type { SolanaSwapInput } from './jupiter-authoring';
import { priceBoundsAround } from './pool-price-bounds';
import { catalogPercentRange, catalogPoolView, catalogPriceRange, catalogTickRange, orcaPercentRange, orcaPriceRange, orcaTickRange, METEORA_MAINNET_POOL, ORCA_MAINNET_POOL, poolMissing, poolRetryable,
  poolReadFor, percentValue, type CatalogPoolView, type PoolPriceRead, type PoolRef, type ResolvedRange } from './pool-range';
import { COPILOT_FEE_TIERS, COPILOT_LIMITS, CopilotIntentError, parseCopilotIntent, safeCopilotProse, type CopilotAction, type CopilotAsset, type CopilotBridgeAction,
  type CopilotLegacyAsset, type CopilotLendingAction, type CopilotLiquidityAction, type CopilotMissingField, type CopilotNetwork, type CopilotSwapAction,
  type CopilotTransferAction } from './copilot-intent';
import { copilotCopy, type CopilotCopy, type CopilotLanguage, type NetworkSubject, type Subject } from './copilot-messages';
import { AAVE_V3_AMOUNT_POLICY, assetDisplayName, isNoraBrs, NORA_BRS, ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY, registeredStablecoinCurrency, SOLANA_MAINNET_TOKENS, solanaTransferAsset,
  type CanonicalAsset } from '@defi-workflow-engine/action-registry';
import { solanaTransferProfileFor } from './solana-transfer-authoring';
import { copilotNetworksFor, lendingOffers, routeLabels, type StrategyAction } from './authoring-capabilities';
import { lendingProfileFor, lendingReservesFor } from './supply-authoring';
import { agentRolloutAllows, type PendingAgentCapability } from './agent-rollout';
import { solanaDisplayCatalogLoaded } from './solana-asset-catalog';
import { withoutIdentifiers, destinationAmounts, explicitInputAsset, explicitOutputAsset, explicitOutputAssets, groundExplicitAssets, withoutDestinationAmounts, type DestinationAmount } from './copilot-asset-intent';
import { catalogReserveAlias, resolveAssetReference } from './asset-catalogs';
import { canonicalStablecoin } from './price-assets';
import { correctTypos } from './copilot-assist';
import { COPILOT_NETWORK_IDS, copilotNetworksMentioned, catalogNetworkOfChatName, networkIdentity, networkOfCopilot, type CopilotNetworkId } from './network-registry';
import { routerNetworksOf } from './router-authoring';
import { checkRecipient } from './recipient-address';
import { defaultUniversalOutput, resolveUniversalAsset, universalAssetReference, universalChatSentence, UNIVERSAL_CANVAS_LABEL, universalCanvasPair, type UniversalBridgeRouting } from './universal-bridge-authoring';
import { inCoinOf, wrappedSymbolOf } from './coin-words';
import { AVALANCHE_REGISTERED, DIRECT_SWAP_MAXIMUM_SLIPPAGE_BPS, isSolanaPublicKey, UNIVERSAL_NETWORKS, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS, UNIVERSAL_SOURCE_NETWORK_KEYS, whereAvalanche, type UniversalNetworkKey } from '@defi-workflow-engine/workflow-contracts';
import { lexiconAssets, lexiconNamedNetworkIds, lexiconNetworks, targetEnvironment, type LexiconEntry } from './copilot-lexicon';
import { fiatCandidates, fiatReference, lookupAsset, writtenRegisteredCurrency } from './intelligence/asset-resolution';
import { activeNetworkScope, TEST_NETWORK_NOT_AVAILABLE } from './network-scope';
import { intelligenceCopy } from './intelligence/copy';
import { solanaLendingMarketOption, solanaLendingMarketOptions, solanaLendingSymbols, SOLANA_LENDING_PROTOCOL_IDS, SOLANA_LENDING_PROTOCOL_LABELS,
  type SolanaLendingAction, type SolanaLendingMarketOption, type SolanaLendingProtocolId } from './solana-lending-authoring';
import { solanaLendingSentence } from './solana-lending-commands';
import { holdingAmount, holdingOption, lendingAmountForm, lendingAmountFormWritten, lendingCopy, lendingAssetsWritten, lendingExactWritten, lendingHoldings, lendingMarketWords, lendingProtocolsWritten, positionsFor,
  solanaLendingCodeText, lendingFullRepayMinimum,
  solCollateralPositions, type CopilotLendingFacts, type CopilotLendingRead, type LendingHolding } from './solana-lending-copilot';
import { buysWith, purchaseBeside } from './funds-ask';

/**
 * BUILD-COPILOT-001: the deterministic boundary between an untrusted AI intent and the existing authoring path.
 * An intent becomes a proposal only by rendering one canonical exact-grammar sentence from validated, grounded fields
 * and parsing it with `parseLocalCommand`, so the Copilot can never author anything a user could not type.
 * Grounding: every amount, slippage, range bound and address must appear in the user's own words; every asset must be
 * named; a mainnet must be named explicitly with no test-network wording. Anything else becomes a clarification.
 *
 * BUILD-COPILOT-002: the planners take a grounding context. Besides the open request's text it may name fields whose
 * values Flofi itself carried from a resolved referent (a canonical step, the visible pending proposal or an earlier
 * proposal); those values have deterministic provenance and skip the text check, and nothing else does. It also selects
 * the reply language and whether a network may default (V1) or must be asked for (V2).
 *
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001 (ADR-0011): on an agent turn the text check above does not hold for every field. The model's typed
 * arguments fill what the user left unsaid (`carried` counts them), and never override what the user wrote (`reallyCarried`, `networkCarried`);
 * an address, a raw token identity, slippage, the Solana lending protocol and the bridge provider stay the user's own words. Everything after grounding
 * (catalogs, the exact grammar, limits, the proposal the user applies) is the same on both paths.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: on an agent turn no planner reads a word to fill, replace or route a value. A null is a question; which protocol,
 * provider, share of the balance or wallet is meant comes typed (`Grounding.typed`, `domain/agent-typed.ts`). The words are still read to refuse: an
 * address, a number or a protocol nobody wrote, and a network or a token that is not the one they name, are asked about.
 */
export type CopilotAuthoringMissing = CopilotMissingField | 'inputAsset' | 'outputAsset';
export type CopilotOutcome =
  | { readonly kind: 'PROPOSAL'; readonly command: Command; readonly sentence: string; readonly notes: readonly string[] }
  | { readonly kind: 'CLARIFICATION'; readonly missing: readonly CopilotAuthoringMissing[]; readonly question: string; readonly options: readonly string[];
      /** PR B: the pool token whose maximum the question asks for, so a bare amount can answer it. */ readonly deposit?: string;
      /** BUILD-P1: a closed code for what is missing (analytics only), and the pool whose price FloFi must read before it can continue. */
      readonly code?: string; readonly pool?: PoolRef;
      /** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the read FloFi needs first (the owner's lending positions), and the choices its buttons settle. */
      readonly lendingRead?: CopilotLendingRead; readonly lendingChoices?: readonly { readonly label: string; readonly choice: LendingChoice }[] }
  | { readonly kind: 'UNSUPPORTED'; readonly message: string; readonly missing?: readonly CopilotAuthoringMissing[]; readonly code?: string }
  | { readonly kind: 'REJECTED'; readonly code: string; readonly message: string; readonly missing?: readonly CopilotAuthoringMissing[] };
export type CopilotConversion = { readonly userText: string; readonly workflow: Workflow; readonly context: ReviewContext; readonly wallet: string | null };
export const COPILOT_AUTOMATION_AUTHORING_INTENT = 'AUTOMATION' as const;
/** Automation authoring uses a separate typed draft, never a workflow/execution Command. */
/** The only Command types an AI interpretation can produce: new authoring proposals, never edits, removals or execution. */
export const COPILOT_AUTHORING_COMMANDS = Object.freeze(['ADD_SWAP', 'ADD_TESTNET_SWAP', 'ADD_ETHEREUM_SEPOLIA_SWAP', 'ADD_SOLANA_SWAP', 'ADD_ROUTER_BRIDGE', 'ADD_SUPPLY', 'ADD_BORROW',
  'ADD_REPAY', 'ADD_WITHDRAW', 'ADD_UNISWAP_LIQUIDITY', 'ADD_SOLANA_LIQUIDITY', 'AUTHOR_LENDING',
  // BUILD-BASE-001: catalog-network swaps and positions (the Canvas action command) and catalog-network transfers, as the exact grammar authors them.
  'ADD_CRYPTO_ACTION', 'ADD_RH_TRANSFER',
  // BUILD-CROSSCHAIN-UNIVERSAL-001: the universal bridge between the five mainnets.
  'ADD_UNIVERSAL_BRIDGE',
  // PR B: a Solana Devnet swap's output funding an Orca position, added and linked exactly as the Canvas does.
  'ADD_SOLANA_COMPOSITION',
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: one Batch Payment (several sends of one asset on one mainnet), as the chat's grammar authors it.
  'ADD_BATCH_PAYMENT'] as const);
export type CopilotAuthoringCommand = (typeof COPILOT_AUTHORING_COMMANDS)[number];
export const COPILOT_CAPABILITIES = copilotCopy('EN').capabilities;

/**
 * How the planners treat unstated networks and which language they reply in. `catalog` (BUILD-BASE-001, CopilotIntentV2): the catalog networks
 * (Base, Robinhood Chain) with their catalog tokens, transfers, Base mainnet Aave and every Router route; V1 keeps its original vocabulary.
 */
export type PlanningPolicy = { readonly language: CopilotLanguage; readonly networkDefaults: boolean; readonly catalog?: boolean;
  /** Tests only: approved agent rollouts (audit A9). Product planning uses `AGENT_ROLLOUT_APPROVED`. */
  readonly agentRollout?: readonly PendingAgentCapability[] };
export const V1_POLICY: PlanningPolicy = Object.freeze({ language: 'EN', networkDefaults: true });
/** A field whose value Flofi carried from a resolved referent rather than read from the open request. */
export type CarriedField = 'network' | 'sourceNetwork' | 'destinationNetwork' | 'inputAsset' | 'outputAsset' | 'asset' | 'amount' | 'supplyAmount' | 'borrowAmount'
  | 'slippage' | 'recipient' | 'beneficiary' | 'routing' | 'protocol' | 'range' | 'feeTier' | `deposit:${string}` | `asset:${string}`;
/**
 * The swap whose actual output funds a position ("with these tokens"), resolved by FloFi from its own state: a swap proposal not yet applied (it is
 * authored again with the position) or an existing swap step (the position links to it).
 */
export type SwapSource = { readonly kind: 'NEW'; readonly input: SolanaSwapInput } | { readonly kind: 'STEP'; readonly nodeId: string; readonly input: SolanaSwapInput };
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: what the person settled by one of FloFi's own buttons for a Solana lending step (deterministic provenance):
 * the protocol, the registry market and the explicit position (with the holding FloFi read, when the button named one).
 */
export type LendingChoice = { readonly protocol?: SolanaLendingProtocolId; readonly marketId?: string; readonly position?: string | null; readonly holding?: number;
  /** The step being edited is a "repay all" / "withdraw all" (FULL): an edit keeps it unless the person asks for an exact amount. */ readonly mode?: 'FULL';
  /** Which of "half" / "all" and a written amount the person meant, when the request wrote both (FloFi's button). */ readonly form?: 'HALF' | 'FULL' | 'EXACT' };
export type Grounding = { readonly text: string; readonly carried: ReadonlySet<CarriedField>; readonly policy: PlanningPolicy;
  /** V2: the latest user message alone, so an explicit answer to Flofi's own question can settle a choice the request left open. */
  readonly latest?: string;
  /** V2: verified Solana Devnet context FloFi read itself — the Orca pool price for percentage ranges, and the swap a position may be funded by. */
  readonly solana?: { readonly price: string | null; readonly swap: SwapSource | null };
  /**
   * BUILD-P1 pool conversational reliability: pool prices the surface read for this turn (`pool-range.ts`), whether it can read one on request
   * (the web chat: a question carrying `pool` makes it read that pool and replay the turn), and the time the reads are judged fresh against.
   * A mainnet range is never computed from any other price (never Devnet's, never the model's).
   */
  readonly pools?: readonly PoolPriceRead[]; readonly poolReads?: boolean; readonly now?: number;
  /**
   * BUILD-CHAT-LEARNING-001: learned vocabulary (`copilot-lexicon.ts`). It only widens which networks and tokens the user *named*: the user's
   * own meanings (this conversation's, or saved for their verified identity) name networks and tokens; FloFi's reviewed glossary names test
   * networks only. It never grounds an amount, a slippage, a range, a fee or an address.
   */
  readonly lexicon?: readonly LexiconEntry[];
  /**
   * BUILD-FLOFI-INTELLIGENCE-001: false for the steps of a goal plan. Their assets were grounded per goal field; a role read from the whole message
   * ("to Aave", "receive SOL") describes the goal, not each step, so it must not overwrite a step's own planned asset.
   */
  readonly explicitAssets?: boolean;
  /**
   * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: on an agent turn `carried` counts every non-address field as settled (the model's typed reading). This is
   * the set FloFi really carried from a step. The checks that protect a number the user WROTE still use it: a written "1.000" with two readings is
   * asked about, and "50%" is never taken as the amount 50, whatever the model typed. Absent: `carried`, as before.
   */
  readonly settled?: ReadonlySet<CarriedField>;
  /**
   * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the user's own words of the whole conversation, where an agent turn's address must appear (the open
   * request alone may be a short answer such as "yes, send it there"). Absent: `text`, as before.
   */
  readonly addressText?: string;
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: what the agent typed for this step beside the action (its share, the words of its amount, whose wallet it pays), and the asset the step spends. */
  /** The plan on screen, and the request or step an agent's one replaces, as text to find a token or a network in (`writtenInstead`). */ readonly plan?: string; readonly before?: string; /** What the agent's other calls of this answer are about, as text. */ readonly beside?: string;
  /** What was put to the person right before their newest message (the model's own words, FloFi's options): a protocol named there is one they can say yes to. */ readonly offered?: string;
  /** The percentages the agent's answer uses for something else (a share, a change, an alert): none of them is the slippage. */ readonly percents?: ReadonlySet<string>;
  /** BUILD-FLOFI-UFA-008: the surface reads the person's positions to answer where a repayment or a withdrawal is (`lending-choice.ts`). */ readonly placeReads?: boolean;
  readonly typed?: AgentStep; readonly spends?: string | null; readonly spendsOn?: CopilotNetwork | null;
  /** The newest message of the person that writes an amount: "could I do 50?", answered in words, is the amount now, whatever the open request said before. */ readonly newestAmounts?: string;
  /**
   * BUILD-FLOFI-PRODUCT-FIX-004 (P04): a step of the agent's multi-step request whose own identity establishes its network. One request may name a
   * network for another step only ("swap my SOL for USDC, bridge it to Base"). `assetNetwork` is the network FloFi itself derives for this step:
   * the one network where its coin is native (SOL: Solana; ETH is native on several networks and establishes none), or the network where the
   * earlier step of the same request delivers the asset this step spends. `requestNetworks` is every network the request's steps use. The agent's
   * typed network is kept only when it IS `assetNetwork` and the person's words name no network the request leaves unused; anything else must be
   * named or carried, as before. The catalog still decides whether the step's tokens exist there.
   */
  readonly requestNetworks?: readonly (CopilotNetwork | null)[];
  readonly assetNetwork?: CopilotNetwork;
  /**
   * P04: the step is being laid out as an editable Canvas draft card, not proposed. Its network is the agent's reading on a card whose network the
   * owner can still change and must apply themselves, so it is kept under the request-wide rule alone (the person's words name no network the
   * request leaves unused). Never set for a step that is proposed.
   */
  readonly draftCard?: true;
  /**
   * BUILD-FLOFI-UX-FIX-003: the request is a new action (not an edit or repeat of a step), so an amount written after "to"/"receive" ("bridge ETH to
   * 1 USDC") is what the user wants to receive. Absent: no destination-amount reading (edits, V1, goal steps).
   */
  readonly receiving?: boolean;
  /**
   * BUILD-FLOFI-UNIFIED-COPILOT-001: public addresses FloFi itself resolved from a Saved Recipient the user named exactly in this request
   * (`saved-recipients.ts`). They ground a destination like a typed address (and are re-checked for the network like one); nothing else.
   */
  readonly saved?: readonly string[];
  /**
   * BUILD-P1: the bare number the user answered to FloFi's own percentage question ("10" after "Which percentage…?"), read by FloFi itself. It is the
   * only way a number without "%" grounds a percentage; a bare number answering any other question never does.
   */
  readonly answeredPercent?: string;
  /** BUILD-P1: FloFi already asked this request for its range (COPILOT_RANGE_REQUIRED): only the answer decides whether a range was written. */
  readonly rangeAsked?: boolean;
  /**
   * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the connected Solana mainnet owner, the lending facts the surface read for it this turn, whether the
   * surface can read them on request, the choice the person's button settled for this step, and the other actions of the same request (a Jupiter
   * Lend vault deposit takes the vault of the debt its following borrow names).
   */
  readonly solanaOwner?: string | null; readonly lending?: CopilotLendingFacts; readonly lendingReads?: boolean; readonly lendingChoice?: LendingChoice;
  readonly peers?: readonly CopilotAction[];
  /** A chat channel (Telegram, WhatsApp): it knows no owner wallet and never reads positions. */ readonly lendingChat?: boolean;
  /** The Solana lending steps already planned earlier in the same request (a "withdraw my collateral" after a repay keeps the repay's position). */
  readonly lendingSteps?: readonly { readonly action: SolanaLendingAction; readonly marketId: string; readonly position: string | null }[] };
const NOTHING_CARRIED: ReadonlySet<CarriedField> = new Set();
const ORCA_WHIRLPOOLS_MAINNET_TICK_SPACING = ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY.pool.tickSpacing;

type Network = Exclude<CopilotNetwork, 'OTHER'>;
// BUILD-BASE-001: the network vocabulary (identifiers, names, environment, family, how a message names a network) is the network registry's.
type Family = string;
const NETWORK_IDS: readonly Network[] = COPILOT_NETWORK_IDS;
const FAMILY: Readonly<Record<Network, Family>> = Object.freeze(Object.fromEntries(NETWORK_IDS.map(id => [id, networkOfCopilot(id).family])) as Record<Network, Family>);
/** Display labels from the network registry (Base, Arbitrum One, Robinhood Chain, …). */
export const COPILOT_NETWORK_LABEL: Readonly<Record<Network, string>> = Object.freeze(Object.fromEntries(NETWORK_IDS.map(id => [id, networkOfCopilot(id as CopilotNetworkId).name])) as
  Record<Network, string>);
// Explicit Ethereum names ground Mainnet; Sepolia/test wording never grants Mainnet authority.
// BUILD-BASE-001: real-funds networks come from the network registry (Base, Arbitrum One, Ethereum, Solana, Robinhood Chain).
const MAINNETS: ReadonlySet<CopilotNetwork> = new Set(NETWORK_IDS.filter(id => networkOfCopilot(id as CopilotNetworkId).environment === 'MAINNET'));
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P04): the one mainnet where this coin is the native asset, by the networks' own registry (SOL: Solana), or null when
 * it is native on none or on several (ETH). Asset identity only: it says where the coin exists, never that an action is available there.
 */
export function nativeAssetNetwork(asset: string | null | undefined): CopilotNetwork | null {
  if (!asset) return null;
  const symbol = asset.trim().toUpperCase();
  const homes = [...MAINNETS].filter(id => { const key = networkOfCopilot(id as CopilotNetworkId).key;
    return Object.hasOwn(UNIVERSAL_NETWORKS, key) && UNIVERSAL_NETWORKS[key as UniversalNetworkKey].native.symbol.toUpperCase() === symbol; });
  return homes.length === 1 ? homes[0]! : null;
}
/** The catalog networks (official asset catalog) and their CAIP-2 chains. */
const isCatalogNetwork = (network: Network) => networkOfCopilot(network as CopilotNetworkId).catalog;
/**
 * BUILD-BASE-001 (owner addendum): where an action can be authored comes from the shared capability truth (`authoring-capabilities.ts`),
 * never from a Copilot list. CopilotIntent V1 is a frozen protocol that cannot name catalog tokens: on a catalog network it keeps only the
 * one action it always expressed, the BUILD-002 Base USDC ⇄ WETH reference swap.
 */
const V1_REFERENCE_SWAP: Network = 'BASE';
function actionNetworks(action: StrategyAction, g: Grounding): Network[] {
  return copilotNetworksFor(action, g.policy.agentRollout).filter(id => g.policy.catalog === true || !isCatalogNetwork(id) || (action === 'swap' && id === V1_REFERENCE_SWAP));
}
const chainOf = (network: Network) => networkOfCopilot(network as CopilotNetworkId).chain;
// Any test-network or test-token wording rules out a mainnet (real funds) interpretation.
export const TESTNET_WORDS = /\b(?:sepolia|devnet|testnets?|test\s?net(?:work)?|test\s+(?:usdc|tokens?|funds?|sol|eth)|dev\s?usdc|teste|testes|de\s+teste)\b/i;
const ASSET_MENTIONS: Readonly<Record<Exclude<CopilotLegacyAsset, 'OTHER'>, { test(text: string): boolean }>> = {
  // `\busdc` does not match inside "devUSDC": there is no word boundary between "v" and "U".
  USDC: /\busdc\b/i, DEVUSDC: /\b(?:dev\s?usdc|test\s?usdc)\b/i, WETH: /\bw?eth\b|\bether\b/i, ETH: /\bw?eth\b|\bether\b/i,
  // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (beta incident: "Quero trocar Solana por USDC na Solana", then "0.001"): people name SOL by its
  // network's name exactly as they name ETH "ethereum"; a coin-position "solana" grounds SOL (read lazily: the rule is defined below).
  SOL: { test: (text: string) => /\bsol\b/i.test(text) || SOLANA_AS_COIN.test(text) }, USDT: /\b(?:usdt|tether)\b/i, WBTC: /\bwbtc\b/i,
};

/** P0 hotfix (FIX 1): native ETH on a catalog network is grounded only by the user's own "ETH"/"ether" — "WETH" is a different asset and never
 * makes a model-reported ETH native (`ASSET_MENTIONS.ETH` also accepts "weth", for the test networks' WETH-only swaps). */
const NATIVE_ETH_WORDS = /\beth\b|\bether\b/i;
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: people also name the coin by its network's name ("trocar ethereum por usdc na arbitrum", "swap ethereum to
 * usdc on arbitrum one"). "Ethereum" is the coin only in a coin position: after an amount ("1 ethereum"), after a trade verb ("swap/trocar
 * (o) ethereum"), or before "por/for/to/into <token>". Anywhere else it is the network. A coin-position "ethereum" never names the Ethereum
 * network (`mentionedNetworks` removes it), so "trocar 1 ethereum por usdc" still asks which network: one word never grounds both.
 */
const COIN_VERBS = String.raw`(?:swap|trade|buy|sell|convert|exchange|troca|trocar|troque|compra|comprar|compre|vende|vender|venda|converte|converter|converta)`;
const ETHEREUM_AS_COIN_SOURCE = String.raw`(?:(?<=\b\d[\d.,]*\s*)|(?<=\b${COIN_VERBS}\s+(?:(?:o|a|os|as|my|meu|meus|minha|the|all|todo|tudo|some|um|uma)\s+)?))ethereum\b`
  + String.raw`|(?<!\b(?:on|in|at|na|no|em|from|da|do|de|to|para|pra|network|rede|chain|mainnet)\s+(?:(?:the|a|o)\s+)?)`
  + String.raw`\bethereum(?=\s+(?:por|for|to|into|em|pra|para)\s+(?:usdc(?:\.e)?|usdt|weth|wbtc|btc|sol|dai|arb|eth|ether)\b)`
  // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-04): "ethereum" as the RECEIVED side of an exchange. "por"/"for" is the exchange preposition
  // itself ("trocar USDC por ethereum", "swap USDC for ethereum"), so it is always the coin — unless a network word follows ("por ethereum
  // mainnet" names the network). A directional "to/into/para/pra ethereum" is a bridge or transfer destination network unless another NAMED
  // network follows ("swap USDC to ethereum on Arbitrum"), which only an asset can precede: one sentence never puts two networks in one slot.
  // The follower must be a network name (not "at 9am", "em 5 minutos"), so scheduled transfers keep their destination network.
  + String.raw`|(?<=\b(?:por|for)\s+(?:(?:o|a|the)\s+)?)ethereum\b(?!\s+(?:network|rede|chain|mainnet)\b)`
  + String.raw`|(?<=\b(?:to|into|para|pra)\s+(?:(?:o|a|the)\s+)?)ethereum(?=\s+(?:on|in|at|na|no|em)\s+(?:(?:the|a|o)\s+)?(?:(?:network|rede|chain)\s+)?(?:base|arbitrum|arb|ethereum|solana|robinhood)\b)`;
const ETHEREUM_AS_COIN = new RegExp(ETHEREUM_AS_COIN_SOURCE, 'i');
const ETHEREUM_AS_COIN_ALL = new RegExp(ETHEREUM_AS_COIN_SOURCE, 'gi');
const NATIVE_ETH_NAMED = { test: (text: string) => NATIVE_ETH_WORDS.test(text) || ETHEREUM_AS_COIN.test(text) };
/**
 * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: "Solana" is the coin SOL in the same coin positions as "ethereum" above — after an amount ("0.5 solana"),
 * after a trade verb ("trocar (a) solana", "swap solana"), before "por/for/to/into <token>", or after the exchange preposition "por/for" — and the
 * Solana network anywhere else ("na Solana", "on Solana"). One word never grounds both: a coin-position "solana" is removed before networks are read.
 */
const SOLANA_AS_COIN_SOURCE = String.raw`(?:(?<=\b\d[\d.,]*\s*)|(?<=\b${COIN_VERBS}\s+(?:(?:o|a|os|as|my|meu|meus|minha|minhas|the|all|todo|toda|tudo|some|um|uma)\s+)?))solana\b(?!\s+(?:devnet|network|rede|chain|mainnet)\b)`
  + String.raw`|(?<!\b(?:on|in|at|na|no|em|from|da|do|de|to|para|pra|network|rede|chain|mainnet)\s+(?:(?:the|a|o)\s+)?)`
  + String.raw`\bsolana(?=\s+(?:por|for|to|into|em|pra|para)\s+(?:usdc|usdt|eth|weth|wbtc|btc|jup|bonk)\b)`
  + String.raw`|(?<=\b(?:por|for)\s+(?:(?:o|a|the)\s+)?)solana\b(?!\s+(?:devnet|network|rede|chain|mainnet)\b)`
  + String.raw`|(?<=\b(?:to|into|em|para|pra)\s+(?:(?:o|a|the)\s+)?)solana(?=\s+(?:on|in|at|na|no|em)\s+(?:(?:the|a|o)\s+)?(?:solana|base|arbitrum|ethereum|robinhood)\b)`;
const SOLANA_AS_COIN = new RegExp(SOLANA_AS_COIN_SOURCE, 'i');
const SOLANA_AS_COIN_ALL = new RegExp(SOLANA_AS_COIN_SOURCE, 'gi');
/** WETH as people write it ("weth", "w-eth", "wrapped ether"): removed before native ETH is looked for (its catalog name "Ether" is inside it). */
const WRAPPED_ETH_WORDS = /\bweth\b|\bw[\s-]+eth\b|\bwrapped[\s-]+eth(?:er)?\b/gi;
/** Networks the user named, in any language that uses the network names (each by its network registry `mention`). */
export function mentionedNetworks(raw: string): Network[] {
  const text = raw.replace(ETHEREUM_AS_COIN_ALL, ' ').replace(SOLANA_AS_COIN_ALL, ' ');
  return copilotNetworksMentioned(text).filter(id => {
    const identity = networkOfCopilot(id);
    // Catalog names can equal a chain alias (ARB is named Arbitrum). Asset context alone cannot choose a mainnet. A NATIVE coin's verified
    // alias ("Ethereum" names native ETH) is not such a collision: the coin reading is handled by the coin-position rules above, and treating
    // it as one would strip ordinary network mentions ("via Ethereum") the registry always accepted.
    const collision = identity.catalog && [identity.name, ...identity.aliases].some(label => {
      const found = resolveAssetReference(identity.chain, label);
      return found.kind === 'FOUND' && found.asset.kind !== 'NATIVE';
    });
    if (!collision || !identity.chatName) return true;
    // FIX-03: every preposition people put before a network name counts ("na/em/in/at/pra arbitrum"); the list mirrors the coin-position one.
    const explicit = new RegExp(`(?:^|\\b(?:on|in|at|na|no|em|da|de|do|from|to|para|pra|network|rede|chain)\\s+(?:(?:the|a|o)\\s+)?)(?:${identity.chatName.source})(?![A-Za-z0-9])`, 'im');
    return explicit.test(text);
  });
}
/** BUILD-CHAT-LEARNING-001: networks the user named — by the registry's own names, or through a lexicon term allowed to ground one. */
function namedNetworks(g: Grounding): Network[] {
  const named = [...new Set([...mentionedNetworks(g.text), ...typedByName(g)])];
  if (!g.lexicon?.length) return named;
  return [...new Set([...named, ...lexiconNamedNetworkIds(g.text, g.lexicon).filter((id): id is Network => Object.hasOwn(FAMILY, id))])];
}
/** An agent turn: the values are typed, and the words are read only to refuse what contradicts them. */
const typedTurn = (g: Grounding): boolean => g.settled !== undefined;
/**
 * The networks an agent typed whose own name the request writes, whatever word comes before it ("desde Arbitrum", "hacia Arbitrum"): a name that is a token's
 * too is told apart by a preposition for the readers above, and here the network is already stated.
 */
function typedByName(g: Grounding): Network[] {
  if (!typedTurn(g)) return [];
  const typed = (g.peers ?? []).flatMap(action => action.type === 'BRIDGE' ? [action.sourceNetwork, action.destinationNetwork] : [action.network]), text = g.text.replace(ETHEREUM_AS_COIN_ALL, ' ').replace(SOLANA_AS_COIN_ALL, ' ');
  return typed.flatMap(value => { const name = value && value !== 'OTHER' ? networkOfCopilot(value).chatName : null; return name && new RegExp(`(?<![A-Za-z0-9])(?:${name.source})(?![A-Za-z0-9])`, 'i').test(text) ? [value as Network] : []; });
}
/**
 * Test-network wording, including a lexicon term for a test network ("arb sep"): it rules out a real-funds reading just like "Sepolia". On an agent turn
 * the network is typed and its environment is compared, never a word ("quero fazer um teste" is not a test network).
 */
const testWording = (g: Grounding): boolean => !typedTurn(g) && TESTNET_WORDS.test(g.text) ||
  (!!g.lexicon?.length && lexiconNetworks(g.text, g.lexicon).some(match => targetEnvironment(match.entry.target) === 'TESTNET'));
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001 (workflow review): what FloFi really carried from a step. On an agent turn `carried` also counts the model's
 * typed reading, which may fill what the user left unsaid but must never override what the user WROTE. Every guard that protects the user's own
 * written value (a fee tier, a range, a reserve, half versus an amount, a received amount) asks this, not `carried`.
 */
const reallyCarried = (g: Grounding, field: CarriedField): boolean => (g.settled ?? g.carried).has(field);
/** The user's own words: the open request, and on an agent turn everything they wrote in this conversation (a choice stated earlier still counts). */
const userWords = (g: Grounding): string => g.addressText ? `${g.text}\n${g.addressText}` : g.text;
/**
 * A network counts as carried when FloFi carried it, or (agent turn) when the model typed it and the user's words do not contradict it: the open
 * request names no network this action leaves out. "Swap on Arbitrum" typed as Base is a contradiction and is asked about, never proposed; "bridge
 * from Arbitrum" with a destination the model read from earlier in the conversation is not.
 */
function networkCarried(g: Grounding, field: CarriedField, value: CopilotNetwork | null, used: readonly (CopilotNetwork | null)[] = [value]): boolean {
  if (value === null || value === 'OTHER') return false;
  // P04: a step of the agent's multi-step request. Its typed network is kept without being named only where the step's own identity establishes it
  // (its native coin, or the earlier step's delivery), and only while every network the person did name is used by some step of the request.
  if (g.requestNetworks && !reallyCarried(g, field)) {
    const requested = g.requestNetworks, names = namedNetworks(g);
    // The step's own identity says where it starts (its network, a bridge's source), never where a bridge delivers.
    const known = g.draftCard === true || g.assetNetwork === value && field !== 'destinationNetwork'
      // BUILD-FLOFI-AI-ORCHESTRATION-001: or the person named it, here or earlier in the conversation, or this request names no network at all (said on the proposal).
      || typedTurn(g) && (names.includes(value) || !names.length || mentionedNetworks(userWords(g)).includes(value));
    return known && names.every(network => used.includes(network) || requested.includes(network));
  }
  if (!g.carried.has(field)) return false;
  if (!g.settled || g.settled.has(field)) return true;
  const named = namedNetworks(g);
  return named.includes(value) || named.every(network => used.includes(network));
}
const PROVIDER_WORDS: Readonly<Record<string, RegExp>> = Object.freeze({ LIFI: /li\.?\s?fi/i, ACROSS: /\bacross\b/i, RELAY: /\brelay\b/i, MAYAN: /\bmayan\b/i });
/** The bridge provider is the user's choice: named in the open request, or (agent turn) earlier in the conversation when the open request names none. */
function providerSaid(g: Grounding, routing: string): boolean {
  const own = PROVIDER_WORDS[routing];
  if (!own) return false;
  if (own.test(g.text)) return true;
  if (!g.addressText || Object.values(PROVIDER_WORDS).some(other => other.test(g.text))) return false;
  return own.test(g.addressText);
}
/**
 * Agent turn: the one Solana lending protocol the user named in this conversation, when it is the model's. Two named protocols, or none, is no
 * choice: FloFi asks.
 */
function protocolSaidEarlier(g: Grounding, reported: SolanaLendingProtocolId | null): boolean {
  if (!g.settled || reported === null) return false;
  // Named in this request: the typed one stands, also beside another the person named to rule it out or for another step.
  if (protocolsSpelled(g.text).protocols.includes(reported)) return true;
  if (!g.addressText) return false;
  const named = protocolsSpelled(g.addressText).protocols;
  return named.length === 1 && named[0] === reported || protocolOffered(g, reported);
}
/** "Kamino pays more now. Use it?", "yes": the protocol is the one of the message they answer, and theirs names no other. */
const protocolOffered = (g: Grounding, reported: SolanaLendingProtocolId): boolean => { const own = protocolsSpelled(g.text); return !own.aave && !own.protocols.length && lendingProtocolsWritten(g.offered ?? '').protocols.includes(reported); };
/** The names of FloFi's protocols that are long enough to be told apart with one letter wrong, one word each ("Kamino Lend" by "kamino"). */
const PROTOCOL_NAMES: readonly string[] = [...new Set([...Object.values(SOLANA_LENDING_PROTOCOL_LABELS), 'Aave', 'Uniswap', 'Orca', ...Object.keys(PROVIDER_WORDS)].map(name => name.split(' ')[0]!.toLowerCase()))].filter(name => name.length >= 5);
/** Whether two different words are one typing error apart: a letter left out, added, changed, or swapped with the one beside it. */
function oneSlip(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (a === b || long.length - short.length > 1) return false;
  let at = 0;
  while (at < short.length && short[at] === long[at]) at += 1;
  return short.slice(at) === long.slice(at + 1) || short.length === long.length && (short.slice(at + 1) === long.slice(at + 1) || short[at] === long[at + 1] && short[at + 1] === long[at] && short.slice(at + 2) === long.slice(at + 2));
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the lending protocols a request names, also through one typing error ("kamno", "kmaino"): a word of five letters or more, one slip away from exactly one of FloFi's
 * protocols. The agent read the name already; this only tells whether the one it typed is one the person wrote.
 */
export const protocolsSpelled = (text: string): ReturnType<typeof lendingProtocolsWritten> => lendingProtocolsWritten(text.replace(/\p{L}{5,}/gu, word => {
  const own = word.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase(), near = PROTOCOL_NAMES.includes(own) ? [] : PROTOCOL_NAMES.filter(name => oneSlip(own, name));
  return near.length === 1 ? near[0]! : word;
}));
/** A pinned token the user named through their own (session or saved) term, e.g. "dólar digital" for USDC. */
const lexiconNamesAsset = (g: Grounding, value: string): boolean =>
  !!g.lexicon?.length && lexiconAssets(g.text, g.lexicon).some(match => match.asset === value.toUpperCase());
// Build 005: the shared readers of a written number now live in `written-number.ts` (the Perps chat reads its numbers with them too).
export { amountReadings, canonicalDecimal } from './written-number';
type Reading = { readonly value: string; readonly negative: boolean; readonly percent: boolean };
/**
 * QA-001/011: an amount written in words, read only when a unit follows it — a currency word or a token symbol — so it names a quantity of that
 * unit: "half a dollar", "meio dólar", "metade de um dólar", "a quarter of a dollar", "um quarto de um USDC", "two dollars", "três USDC". Never read:
 * a bare "half"/"metade" (it may mean half of a balance, which stays a relative amount), "metade de USDC", "half of my USDC", "um pouco".
 */
/** The unit after a word amount: a currency word (any case) or a token symbol as written, in capitals (WETH, SOL, USDC). */
const unitWord = (word: string) => /^(?:d[oó]lar(?:es)?|dollars?|bucks?|usd[ct]?|reais|real|euros?)$/iu.test(word) || /^[A-Z][A-Z0-9]{1,9}$/.test(word);
const WORD_NUMBERS: Readonly<Record<string, string>> = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  um: '1', uma: '1', dois: '2', duas: '2', 'três': '3', tres: '3', quatro: '4', cinco: '5', seis: '6', sete: '7', oito: '8', nove: '9', dez: '10' };
const NEXT = String.raw`\s+(\p{L}[\p{L}\d]*)`;
const WORD_AMOUNTS: readonly (readonly [RegExp, (match: RegExpMatchArray) => string])[] = [
  [new RegExp(String.raw`(?<![\p{L}])(?:half\s+(?:a|an|one)|mei[oa]|metade\s+de\s+(?:um|uma))${NEXT}`, 'giu'), () => '0.5'],
  [new RegExp(String.raw`(?<![\p{L}])(?:a\s+quarter\s+of\s+(?:a|an|one)|um\s+quarto\s+de\s+(?:um|uma))${NEXT}`, 'giu'), () => '0.25'],
  [new RegExp(String.raw`(?<![\p{L}])(${Object.keys(WORD_NUMBERS).join('|')})${NEXT}`, 'giu'), match => WORD_NUMBERS[match[1]!.toLowerCase()]!],
];
function wordAmounts(text: string): Reading[] {
  return WORD_AMOUNTS.flatMap(([pattern, value]) => [...text.matchAll(pattern)].filter(match => unitWord(match.at(-1)!))
    .map(match => ({ value: value(match), negative: false, percent: false })));
}
/**
 * Words after a number that make it something other than an amount of a token (review): ordinals, multipliers, basis points, gas units, large-
 * number shorthands and units of time ("in 5 minutes", "30 bps", "2x", "10 mil", "2nd").
 */
const NOT_AN_AMOUNT = new Set(['x', 'st', 'nd', 'rd', 'th', 'bps', 'bp', 'basis', 'gwei', 'wei', 'k', 'm', 'mil', 'thousand', 'million', 'milhao', 'milhoes',
  's', 'sec', 'secs', 'second', 'seconds', 'segundo', 'segundos', 'min', 'mins', 'minute', 'minutes', 'minuto', 'minutos', 'h', 'hr', 'hrs', 'hour', 'hours', 'hora',
  'horas', 'day', 'days', 'dia', 'dias', 'week', 'weeks', 'semana', 'semanas', 'month', 'months', 'mes', 'meses', 'year', 'years', 'ano', 'anos', 'am', 'pm', 'block',
  'blocks', 'bloco', 'blocos', 'times', 'vez', 'vezes', 'step', 'steps', 'passo', 'passos', 'etapa', 'etapas']);
/** Words before a number that make it a label, not an amount ("option 2", "the step 3", "nº 2", "#2"). */
const LABEL_BEFORE = /(?:\b(?:option|opcao|step|passo|etapa|number|numero|item|choice|escolha|route|rota|card)|\bn[o\u00ba\u00b0]|#)\s*$/;
/**
 * BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the amounts a request itself states. Every number counts ("bridge 10 to Arbitrum", "make it 20", "USDC 10"),
 * except digits inside EVM and Solana addresses, a time ("10:30"), a percentage, a number followed by a unit that is not a token
 * (NOT_AN_AMOUNT) and a number labelled as something else (LABEL_BEFORE). Number words the engine reads ("ten USDC") count too, unless `words` is false:
 * "vinte e cinco usdc" ends in one it reads, and it is not five.
 */
function writtenAmounts(text: string, words = true, offered = ''): string[] {
  const clean = withoutStepNumbers(withoutIdentifiers(text), offered).replace(/\b\d{1,2}:\d{2}\b/g, ' ');
  const folded = clean.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const out = new Set<string>(words ? wordAmounts(clean).map(reading => reading.value) : []);
  for (const match of folded.matchAll(/(?<![\p{L}\d_.,-])(\d(?:[\d.,]*\d)?)(?![.,]?\d)(?!\s*(?:%|por\s*cento|percent))(?:\s*(\p{L}[\p{L}\d]*))?/gu)) {
    if (match[2] && NOT_AN_AMOUNT.has(match[2])) continue;
    if (LABEL_BEFORE.test(folded.slice(Math.max(0, match.index - 12), match.index))) continue;
    for (const value of amountReadings(match[1]!)) out.add(value);
  }
  return [...out];
}
/**
 * KAN-158: numbers that say which steps are meant: "steps 1 to 4", "passos 1, 2 e 3", "as 4 primeiras etapas". FloFi itself offers "build only steps 1 to 4 for now", and the answer was read as the amounts
 * 1 and 4. After a plural only ("change step 2 to 10" is an amount), and never a figure with its token ("steps 1 and 2, 10 USDC"). `offered`: what FloFi last said: a range it numbered there may be answered
 * without the word ("1 a 4").
 */
const STEP_WORDS = String.raw`(?:steps|passos|etapas)`, TO = String.raw`(?:[-\u2013\u2014]|to|through|ao?|at[e\u00e9](?:\s+[ao])?|\u00e0)`, NUMBER = String.raw`\d{1,2}[\u00ba\u00aa\u00b0]?`;
const STEP_RANGE = new RegExp(String.raw`(?<![\p{L}\d.,])(?<!(?<!\b(?:from|d[oae])\s+)(?:step|passo|etapa)\s+)(\d{1,2})[\u00ba\u00aa\u00b0]?\s*${TO}\s*(\d{1,2})[\u00ba\u00aa\u00b0]?(?![.,]?\d)(?!\s*%)(\s*\p{L}[\p{L}\d]*)?`, 'giu');
const STEP_LIST = new RegExp(String.raw`(?<![\p{L}\d])(${STEP_WORDS}\s+)(${NUMBER}(?:\s*${TO}\s*${NUMBER}|(?:\s*,\s*${NUMBER})*(?:\s*,?\s*(?:e|and|&)\s*${NUMBER})?))(?![.,]?\d)(?!\s*[%$\u20ac\u00a3])(\s*\p{L}[\p{L}\d]*)?`, 'giu');
const FROM_STEP = new RegExp(String.raw`(?<![\p{L}\d])((?:from|d[oae])\s+(?:step|passo|etapa)\s+)${NUMBER}\s*${TO}\s*(?:(?:step|passo|etapa)\s+)?${NUMBER}(?![.,]?\d)(?!\s*[%$\u20ac\u00a3])(\s*\p{L}[\p{L}\d]*)?`, 'giu');
const FIRST_STEPS = new RegExp(String.raw`(?<![\p{L}\d.,])\d{1,2}(?=\s+(?:primeir[ao]s|[u\u00fa]ltim[ao]s)\s+${STEP_WORDS})`, 'giu');
function withoutStepNumbers(text: string, offered: string): string {
  const shouted = text === text.toUpperCase(), token = (word: string | undefined) => word !== undefined && (!shouted && unitWord(word.trim()) || GLUED_NAMES.has(word.trim().toLowerCase()));
  const numbered = new Set([...offered.matchAll(STEP_LIST)].flatMap(match => [...match[2]!.matchAll(STEP_RANGE)].map(range => `${Number(range[1])}-${Number(range[2])}`)));
  return text.replace(FROM_STEP, (all: string, from: string, after?: string) => token(after) ? all : `${from} ${after ?? ''}`).replace(STEP_LIST, (all: string, word: string, list: string, after?: string) => {
    // Steps are named in order. A comma alone goes on only to the next one: "steps 1, 2, 10 each" names two.
    const numbers = [...list.matchAll(/\d{1,2}/g)], ranged = numbers.length === 2 && !/,|\b(?:e|and)\b|&/i.test(list), joined = /(?:\b(?:e|and)\b|&)\s*\d{1,2}[\u00ba\u00aa\u00b0]?$/i.test(list);
    let named = numbers.findIndex((number, i) => i > 0 && (Number(number[0]) <= Number(numbers[i - 1]![0]) || !ranged && !(joined && i === numbers.length - 1) && Number(number[0]) !== Number(numbers[i - 1]![0]) + 1));
    if (named < 0) named = numbers.length;
    // The last one has its token: it is the amount, and the ones before it are still steps.
    if (named === numbers.length && token(after)) named--;
    return named === numbers.length ? `${word} ${after ?? ''}` : named ? `${word} ${list.slice(numbers[named]!.index)}${after ?? ''}` : all;
  }).replace(FIRST_STEPS, ' ').replace(STEP_RANGE, (all: string, from: string, to: string, after?: string) => numbered.has(`${Number(from)}-${Number(to)}`) && !token(after) ? ` ${after ?? ''}` : all);
}
/** Whether a message writes an amount in digits. */
export const writesAmount = (text: string): boolean => writtenAmounts(text, false).length > 0;
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the words that make a written `value` another number ("10 mil", "1.5k", "in 10 days"), when the person wrote it no other
 * way: an agent that typed 10 for "10 mil" dropped the thousand. Null when it is written as an amount somewhere, or not written at all. A new line ends a message.
 */
function writtenAsAnother(text: string, value: string): string | null {
  const clean = withoutIdentifiers(text).normalize('NFD').replace(/\p{Diacritic}/gu, ''), wanted = canonicalDecimal(value);
  const found = [...clean.matchAll(/(?<![\p{L}\d_.,-])(\d(?:[\d.,]*\d)?)(?![.,]?\d)(?:[^\S\n]*(\p{L}[\p{L}\d]*))?/gu)].filter(match => amountReadings(match[1]!).includes(wanted));
  return found.length && found.every(match => match[2] && NOT_AN_AMOUNT.has(match[2].toLowerCase())) && !writtenAmounts(text).includes(wanted) ? found[0]![0].trim() : null;
}
/** The amounts of `asset` a message writes in digits ("10 USDC"), beside a share of the balance typed for it: "swap 10 USDC" is not everything the wallet holds. */
export function amountsBesideShare(text: string, asset: string, share: AgentShare): string[] {
  const own = share.kind === 'ALL_EXCEPT' ? canonicalDecimal(share.value.replace(/%$/, '')) : null, symbol = asset.split('@')[0]!.toUpperCase();
  return [...withoutIdentifiers(text).matchAll(/(?<![\p{L}\d_.,/-])(\d(?:[\d.,]*\d)?)\s*(\p{L}[\p{L}\d.]*)/gu)].filter(match => match[2]!.replace(/\.+$/, '').toUpperCase() === symbol)
    .flatMap(match => { const readings = amountReadings(match[1]!); return own !== null && readings.includes(own) ? [] : [match[1]!]; }).filter((value, index, all) => all.indexOf(value) === index);
}
/** Whether a message says an amount of `asset` in words the engine reads ("half a USDC" is 0.5 of it, never half of the balance). */
export const amountInWords = (text: string, asset: string): boolean => wordAmounts(text.replace(/\p{L}[\p{L}\d]*/gu, word => word.toUpperCase() === asset.toUpperCase() ? asset.toUpperCase() : word)).length > 0;
/**
 * BUILD-FLOFI-PRODUCT-FIX-003 (P03): names a number can be glued to that make it part of an identifier, never an amount: the asset symbols,
 * protocols and networks FloFi speaks about ("usdc2", "aave3", "arbitrum1"). Version and layer markers are excluded by shape (`GLUED_IDENTIFIER`).
 */
const GLUED_NAMES = new Set(['usdc', 'usdt', 'eth', 'weth', 'sol', 'wsol', 'btc', 'wbtc', 'cbbtc', 'aave', 'link', 'uni', 'jup', 'arb', 'op', 'pol', 'dai', 'hood',
  'uniswap', 'aerodrome', 'kamino', 'jupiter', 'orca', 'raydium', 'meteora', 'relay', 'mayan', 'cctp', 'across', 'base', 'ethereum', 'arbitrum', 'solana',
  'robinhood', 'mainnet', 'sepolia', 'devnet', 'testnet', 'layer', 'chain', 'version', 'pool', 'tier', 'step', 'passo', 'etapa', 'token', 'wallet', 'carteira']);
/** A name followed by a version marker ("uniswapv3", "aavev3"); a lone letter before a number ("v3", "L2", "x2") never reaches the glued reader. */
const gluedIdentifier = (word: string) => { const lower = word.toLowerCase(); return GLUED_NAMES.has(lower) || (lower.endsWith('v') && GLUED_NAMES.has(lower.slice(0, -1))); };
function numbersIn(text: string): Reading[] {
  // Digits inside addresses and other hex strings are not amounts.
  // Nor are the numbers of the steps they name: "steps 1 to 4" vouches for no amount of 4.
  const clean = withoutStepNumbers(withoutIdentifiers(text), '').replace(/0x[0-9a-f]*/gi, ' ');
  const out: Reading[] = [...wordAmounts(clean)];
  for (const match of clean.matchAll(/(?<![A-Za-z0-9_.,])\d(?:[\d.,]*\d)?/g)) {
    const before = clean[match.index - 1], after = clean.slice(match.index + match[0].length);
    for (const value of amountReadings(match[0])) out.push({ value, negative: before === '-' || before === '−', percent: /^\s*%/.test(after) });
  }
  // P03: a number written without a space after an ordinary word ("de1 usdc", "troca0.1 SOL", "por2usdc") is still the number the person wrote.
  // Only a lowercase or capitalised word of two or more letters counts, never an all-caps ticker ("ETH2"), a version or layer marker ("v3", "L2"),
  // or a name FloFi uses for an asset, protocol or network ("usdc2", "aave3", "uniswapv3"). Hex identifiers ("0x…") were removed above.
  for (const match of clean.matchAll(/(?<![\p{L}\d_])(\p{L}{2,})(\d(?:[\d.,]*\d)?)(?![\d_])/gu)) {
    const word = match[1]!, digits = match[2]!, after = clean.slice(match.index + match[0].length);
    if (word === word.toUpperCase() || gluedIdentifier(word)) continue;
    for (const value of amountReadings(digits)) out.push({ value, negative: false, percent: /^\s*%/.test(after) });
  }
  return out;
}
/** Review (workflow): `value` appears in `text` only as a percentage ("25%", "100% of my USDC"): a share of a balance, never a token amount. */
export function percentOnlyAmount(text: string, value: string): boolean {
  // "100 percent of my USDC" and "25 por cento do meu USDC" are the same share as "100%" (review: chat), as `relativeAmountIn` reads them.
  // The same digits in a slippage limit do not also state a token quantity.
  const amounts = SLIPPAGE_FORMS.reduce((remaining, form) => remaining.replace(form, ' '), text);
  const wanted = canonicalDecimal(value), readings = numbersIn(amounts.replace(/(\d)\s*(?:por\s*cento|percent)\b/gi, '$1%')).filter(reading => reading.value === wanted);
  return readings.length > 0 && readings.every(reading => reading.percent);
}
/**
 * The simple changes a person makes to an amount they already gave, each with the words that ask for it (EN/PT): double or triple it, half,
 * a third, a quarter or three quarters of it. Review (security): a change counts only when the person's own words ask for it, so a model that
 * doubles a written 10 to 20 is asked about, never proposed.
 */
const AMOUNT_CHANGES: readonly { readonly factor: number; readonly asked: RegExp }[] = [
  { factor: 2, asked: /\b(?:double|doubled|twice|dobro|dobra|dobrar|duplica\w*|2x|x2)\b(?!-)/ },
  { factor: 3, asked: /\b(?:triple|tripled|triplo|tripla|triplica\w*|3x|x3)\b/ },
  { factor: 1 / 2, asked: /\b(?:half|halve|metade)\b|(?<!\bpor )\bmeio\b/ },
  { factor: 1 / 3, asked: /\b(?:third|terco|um terco)\b/ },
  { factor: 1 / 4, asked: /\b(?:quarter|um quarto)\b/ },
  { factor: 3 / 4, asked: /\b(?:three quarters|tres quartos)\b/ },
];
/** "30% of", "30 por cento do": a share the person wrote of an amount (never a slippage, which is not followed by "of"). */
const SHARE_OF = /(?<![\w.,])(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:%|por\s*cento|percent)\s+(?:of|de|do|da|dos|das)\s+(?!(?:slippage|deslizamento|desvio|price|preco|impacto|taxa|fee)\b)/g;
/**
 * `value` follows from a number in `base` by a change the person asked for in `asked` ("double it", "half of 3", "30% of 200"), compared to nine
 * significant digits. Never a share of a balance (that is `relativeAmountIn`'s, answered by FloFi's balance read).
 */
export function derivedAmount(base: string, value: string, asked: string = base): boolean {
  const wanted = Number(canonicalDecimal(value));
  if (!Number.isFinite(wanted) || wanted <= 0) return false;
  const words = asked.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  const factors = [...AMOUNT_CHANGES.filter(change => change.asked.test(words)).map(change => change.factor),
    ...[...words.matchAll(SHARE_OF)].map(match => Number(match[1]!.replace(',', '.')) / 100).filter(share => share > 0 && share <= 1)];
  if (!factors.length) return false;
  return numbersIn(base).some(reading => !reading.percent && !reading.negative && factors.some(factor => {
    const changed = Number(reading.value) * factor;
    return Math.abs(changed - wanted) <= Math.abs(changed) * 1e-9;
  }));
}
export function groundedAmount(text: string, value: string): boolean {
  const wanted = canonicalDecimal(value);
  return numbersIn(text).some(reading => reading.value === wanted);
}
export function groundedSigned(text: string, value: string): boolean {
  const negative = value.startsWith('-'), wanted = canonicalDecimal(negative ? value.slice(1) : value);
  return numbersIn(text).some(reading => reading.value === wanted && reading.negative === negative);
}
const percentToBps = (value: string): string | null => {
  const [whole, fraction = ''] = value.split('.');
  return fraction.length > 2 ? null : String(BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0')));
};
/**
 * Basis points written as such ("50 bps", "slippage 50") or as a percentage ("0.5%"), only when the user mentions slippage at all.
 * In strict mode only a number written as bps or next to a slippage phrase ("slippage 1%", "0.5% max slippage") counts. A range
 * band ("±5%") or token amount ("500 USDC") never grounds a slippage limit.
 */
export function groundedBps(text: string, value: string, strict = false): boolean {
  if (strict) return slippageWritten(text, value);
  if (!/slippage|slip|bps|basis\s+points?|pontos?\s+base|deslizamento|toler|%/i.test(text)) return false;
  return numbersIn(text).some(reading => !reading.negative && (reading.value === value || (reading.percent && percentToBps(reading.value) === value)));
}
const SLIPPAGE_WORD = String.raw`(?:slippage|slip|deslizamento|derrapagem|toler(?:ance|[aâ]ncia)|max(?:imum)?\s+price\s+difference|diferen[çc]a\s+m[aá]xima\s+de\s+pre[çc]o)`;
/** What may stand between a slippage word and its value: "slippage of up to 0.5%", "max slippage: 50 bps", "deslizamento de até 0,5%". */
const SLIPPAGE_GAP = String.raw`(?:\s*(?:(?:of|de|do|da|at|em|is|é|max(?:imum)?|m[aá]xim[oa]|up to|até|at most|no m[aá]ximo|tolerance|toler[aâ]ncia)(?![\p{L}])|[:=]))*\s*`;
const BPS_UNIT = String.raw`(?:bps|bp|basis\s+points?|pontos?\s+(?:de\s+)?base)`;
const UNSIGNED_SLIPPAGE = String.raw`(?<![\d.,])(?<![-−]\s*)\d+(?:[.,]\d+)?`;
const SLIPPAGE_FORMS = [
  new RegExp(String.raw`${SLIPPAGE_WORD}${SLIPPAGE_GAP}(${UNSIGNED_SLIPPAGE})\s*(%|${BPS_UNIT})?`, 'giu'),
  new RegExp(String.raw`(${UNSIGNED_SLIPPAGE})\s*(%|${BPS_UNIT})?\s*(?:(?:of|de)\s+)?(?:(?:max(?:imum)?|m[aá]xim[oa])\s+)?(?:de\s+)?${SLIPPAGE_WORD}`, 'giu'),
  new RegExp(String.raw`(${UNSIGNED_SLIPPAGE})\s*(${BPS_UNIT})(?![\p{L}])`, 'giu'),
];
function slippageWritten(text: string, value: string): boolean {
  // A range band ("±5%", "5% around the price") is never the slippage.
  const own = withoutExamples(text).replace(BAND_PERCENT, ' ');
  const bps = (amount: string, unit: string | undefined) => {
    const written = canonicalDecimal(amount.replace(',', '.'));
    return unit === '%' ? percentToBps(written) : /^\d+$/.test(written) ? written : null;
  };
  if (SLIPPAGE_FORMS.some(form => [...own.matchAll(form)].some(match => bps(match[1]!, match[2]) === value))) return true;
  // A percentage or bps written shortly after a slippage word ("set the slippage to 2%", "change the slippage from 1% to 2%"); a bare number counts
  // only right after the word (above), so a deposit amount nearby never does.
  return [...own.matchAll(new RegExp(SLIPPAGE_WORD, 'giu'))].some(word => [...own.slice(word.index, word.index + word[0].length + 40)
    .matchAll(new RegExp(String.raw`(${UNSIGNED_SLIPPAGE})\s*(%|${BPS_UNIT})`, 'giu'))].some(match => bps(match[1]!, match[2] === '%' ? '%' : undefined) === value));
}
/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (chat review H2): the payments a person's own words pair, in their order: each explicit clause
 * "<amount> <asset> to <0x address>" ("para" / "pra" in Portuguese), or (KAN-20) "<amount> <asset> to <base58 Solana address>", on one mainnet.
 * `groundedAmount` and `groundedAddress` only show that a value appears somewhere in the request; they never show which amount belongs to which
 * recipient. A Batch Payment is proposed only when the interpreted sends are exactly these clauses (`readings`: every exact reading of the written
 * amount).
 */
export type WrittenPayment = { readonly written: string; readonly readings: readonly string[]; readonly asset: string; readonly recipient: string };
const PAYMENT_CLAUSE = /(?<![A-Za-z0-9_.,])(\d(?:[\d.,]*\d)?)\s*([A-Za-z][A-Za-z0-9.-]{0,23})\s+(?:to|para|pra)\s+(0x[0-9a-fA-F]{40})(?![0-9a-fA-F])/gi;
// KAN-20: a Solana clause. No `i` flag: the base58 address is matched and kept exactly as written (letter case is part of the key); only the
// prepositions accept either case. A 0x address can never match it (`0` is not base58).
const SOLANA_PAYMENT_CLAUSE = /(?<![A-Za-z0-9_.,])(\d(?:[\d.,]*\d)?)\s*([A-Za-z][A-Za-z0-9.-]{0,23})\s+(?:[Tt][Oo]|[Pp][Aa][Rr][Aa]|[Pp][Rr][Aa])\s+([1-9A-HJ-NP-Za-km-z]{32,44})(?![0-9A-Za-z])/g;
export function writtenPayments(text: string): WrittenPayment[] {
  return [...text.matchAll(PAYMENT_CLAUSE), ...text.matchAll(SOLANA_PAYMENT_CLAUSE)].sort((a, b) => a.index! - b.index!)
    .map(match => ({ written: match[1]!, readings: amountReadings(match[1]!), asset: match[2]!, recipient: match[3]! }));
}
export function groundedAddress(text: string, address: string): boolean {
  if (!address.startsWith('0x')) return [...text.matchAll(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/g)].some(match => match[0] === address);
  return [...text.matchAll(/(?<![0-9a-fA-Fx])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)].some(match => match[0].toLowerCase() === address.toLowerCase());
}
/** The distinct addresses of one kind (EVM, or Solana) written in `text`, as first written (EVM compared case-insensitively). */
export function addressesWritten(text: string, evm: boolean): string[] {
  const found = evm ? [...text.matchAll(/(?<![0-9a-fA-Fx])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)] : [...text.matchAll(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])/g)];
  const seen = new Map<string, string>();
  for (const match of found) { const key = evm ? match[0].toLowerCase() : match[0]; if (!seen.has(key)) seen.set(key, match[0]); }
  return [...seen.values()];
}
/** UX-001: a grounded address exactly as the user typed it (its EIP-55 case is validated); the interpreted value when it was carried. */
function typedAddress(text: string, address: string): string {
  return [...text.matchAll(/(?<![0-9a-fA-Fx])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)].map(match => match[0]).find(match => match.toLowerCase() === address.toLowerCase()) ?? address;
}
/** The fixed-vocabulary key of a token in any case ("devusdc", "DevUSDC" → DEVUSDC); null for catalog symbols. */
const legacyAsset = (asset: string): Exclude<CopilotLegacyAsset, 'OTHER'> | null => {
  // "Solana" reported as a token is the native coin SOL (its grounding still requires a coin-position "solana" or "SOL" in the user's words).
  const key = asset.toUpperCase() === 'TESTUSDC' ? 'DEVUSDC' : asset.toUpperCase() === 'SOLANA' ? 'SOL' : asset.toUpperCase();
  return Object.hasOwn(ASSET_MENTIONS, key) ? key as Exclude<CopilotLegacyAsset, 'OTHER'> : null;
};
const assetNamed = (text: string, asset: Exclude<CopilotAsset, 'OTHER'>) => { const key = legacyAsset(asset); return key ? ASSET_MENTIONS[key].test(text) : symbolNamed(text, asset); };
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A catalog symbol written as a word (case-insensitive): "cbbtc" grounds cbBTC; "ETHx" does not ground ETH. `whole` (an agent's typed token): nor does "USDC.e" name USDC. */
const symbolNamed = (text: string, symbol: string, whole = false) => new RegExp(`(?<![A-Za-z0-9.])${escapeRegExp(symbol)}(?![A-Za-z0-9]${whole ? '|\\.[A-Za-z0-9]' : ''}|\\s+(?:network|rede)\\b)`, 'i').test(text);
/** The catalog's display name written in full ("Coinbase Wrapped BTC", "Tesla"); never a fragment of it. */
const nameNamed = (text: string, asset: CanonicalAsset) => {
  const alias = catalogReserveAlias(asset);
  if (alias && symbolNamed(text, alias)) return true;
  const name = assetDisplayName(asset).trim();
  if (name.length < 3) return false;
  const matches = [...text.matchAll(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`, 'gi'))];
  // A token name equal to a network label (e.g. ARB's name Arbitrum) must occur in asset context, not only after 'on'. FIX-03 review (F1):
  // this exclusion mirrors the collision filter's preposition list exactly, so one word never grounds both the network and the token.
  return matches.some(match => !(networkIdentity(name) || catalogNetworkOfChatName(name)) || !/(?:\b(?:on|in|at|na|no|em|da|de|do|from|to|para|pra|network|rede|chain))\s+(?:(?:the|a|o)\s+)?$/i.test(text.slice(0, match.index)));
};

/** Explicit field: reachable from the plain-Node admin CLI (type stripping refuses parameter properties). */
class Stop { readonly outcome: CopilotOutcome; constructor(outcome: CopilotOutcome) { this.outcome = outcome; } }
const ask = (missing: CopilotAuthoringMissing[], question: string, options: readonly string[] = [], deposit?: string, extra: { readonly code?: string; readonly pool?: PoolRef;
  readonly lendingRead?: CopilotLendingRead; readonly lendingChoices?: readonly { readonly label: string; readonly choice: LendingChoice }[] } = {}): never => {
  throw new Stop({ kind: 'CLARIFICATION', missing, question, options, ...deposit ? { deposit } : {}, ...extra.code ? { code: extra.code } : {}, ...extra.pool ? { pool: extra.pool } : {},
    ...extra.lendingRead ? { lendingRead: extra.lendingRead } : {}, ...extra.lendingChoices ? { lendingChoices: extra.lendingChoices } : {} });
};
const refuse = (message: string, code?: string, missing?: CopilotAuthoringMissing[]): never => { throw new Stop({ kind: 'UNSUPPORTED', message, ...code ? { code } : {}, ...missing ? { missing } : {} }); };
const reject = (code: string, message: string, missing?: CopilotAuthoringMissing[]): never => { throw new Stop({ kind: 'REJECTED', code, message, ...missing ? { missing } : {} }); };
const labels = (networks: readonly Network[]) => networks.map(n => COPILOT_NETWORK_LABEL[n]);
const copyOf = (g: Grounding): CopilotCopy => copilotCopy(g.policy.language);
/** A decimal lending amount as the reader writes numbers (PT 1.234,56), at six significant digits: `up` for the most that is authorized, down for what is held. The authored value stays canonical and exact. */
const readerAmount = (g: Grounding, decimal: string, rounding: DisplayRounding = 'down'): string => displayTokenAmount(decimal, { rounding, marker: false, language: g.policy.language === 'PT' ? 'PT' : 'EN' })?.text ?? decimal;
const stillNeeds = (m: CopilotCopy, missing: readonly CopilotAuthoringMissing[], subject: Subject) => m.stillNeeds(m.subject[subject], missing.map(field => m.field[field]));

/** A network can only default when it is the action's single, test-token deployment and the user named no other network of that family. */
function defaultNetwork(supported: readonly Network[], g: Grounding): Network | null {
  const only = supported.length === 1 ? supported[0]! : null;
  return only && !MAINNETS.has(only) && !namedNetworks(g).some(n => FAMILY[n] === FAMILY[only]) ? only : null;
}
/** BUILD-FLOFI-AVALANCHE-001: ether and WETH are not on Avalanche, loaded catalog or not, so a request for them is not offered it. */
const etherAway = (network: Network, asset: string | null): boolean => network === 'AVALANCHE' && (asset === 'ETH' || asset === 'WETH');
function resolveNetwork(value: CopilotNetwork | null, supported: readonly Network[], g: Grounding, subject: NetworkSubject, notes: string[], assets: readonly (string | null)[] = []): Network {
  const offered = supported.filter(id => assets.every(asset => !etherAway(id, asset)));
  const m = copyOf(g), what = m.networkSubject[subject], named = namedNetworks(g), options = labels(offered);
  const carried = networkCarried(g, 'network', value);
  if (value === 'OTHER') return ask(['network'], m.networkOnlyOn(what, options), options);
  // A model cannot reinterpret an explicitly named Ethereum Mainnet as Sepolia.
  if (named.includes('ETHEREUM') && !named.includes('ETHEREUM_SEPOLIA') && !carried && value === 'ETHEREUM_SEPOLIA')
    return ask(['network'], m.realFundsWhichNetwork(COPILOT_NETWORK_LABEL.ETHEREUM), options);
  let network: Network | null = value;
  if (network === null && !typedTurn(g)) { const candidates = supported.filter(n => named.includes(n)); network = candidates.length === 1 ? candidates[0]! : null; }
  if (network === null) {
    const fallback = g.policy.networkDefaults ? defaultNetwork(supported, g) : null;
    if (!fallback) return ask(['network'], m.whichNetwork(what), options);
    notes.push(m.defaultNetworkNote(what, COPILOT_NETWORK_LABEL[fallback]));
    return fallback;
  }
  if (!supported.includes(network)) return ask(['network'], m.networkOnlyOn(what, options), options);
  if (MAINNETS.has(network)) {
    // Real funds are never inferred: the user must name the mainnet (or it is carried from a step they authored) and use no test-network wording.
    // FIX-02: test-network wording keeps the explicit real-funds explanation; an ungrounded mainnet is a plain confirmation (Mainnet-only product).
    if (testWording(g)) return ask(['network'], m.testWordingWhichNetwork(COPILOT_NETWORK_LABEL[network]), options);
    if (!named.includes(network) && !carried) return ask(['network'], m.realFundsWhichNetwork(COPILOT_NETWORK_LABEL[network]), options);
    return network;
  }
  if (named.includes(network) || carried) return network;
  if (!g.policy.networkDefaults || defaultNetwork(supported, g) !== network) return ask(['network'], m.whichNetwork(what), options);
  notes.push(m.defaultNetworkNote(what, COPILOT_NETWORK_LABEL[network]));
  return network;
}
/**
 * BUILD-FLOFI-INTELLIGENCE-001: the written number behind an amount when it has several exact readings ("1,000" is 1 or 1000; "1.000" too) and the
 * request writes it in no unambiguous form: FloFi asks instead of choosing. "0,0001" and "1,5" have one reading and never ask.
 */
export function ambiguousAmount(text: string, value: string): { readonly written: string; readonly readings: readonly string[] } | null {
  const wanted = canonicalDecimal(value), clean = withoutIdentifiers(text).replace(/0x[0-9a-f]*/gi, ' ');
  const tokens = [...clean.matchAll(/(?<![A-Za-z0-9_.,])\d(?:[\d.,]*\d)?/g)].map(match => ({ written: match[0], readings: amountReadings(match[0]) }))
    .filter(token => token.readings.includes(wanted));
  if (!tokens.length || tokens.some(token => token.readings.length === 1)) return null;
  return { written: tokens[0]!.written, readings: tokens[0]!.readings };
}
/**
 * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: "todo o USDC que tenho" names its amount relative to a balance FloFi can only read once the network and
 * the token are settled, so those are asked first; the amount question comes last, where the balance shortcut can answer it (never a guess).
 */
function deferRelativeAmount(missing: string[], g: Grounding, alsoMissing = 0): void {
  // `alsoMissing`: slots a planner asks after these (a Send's destination), which the amount must wait for too.
  if (missing.length + alsoMissing > 1 && missing.includes('amount') && (typedTurn(g) ? g.typed?.share : relativeAmountIn(g.text))) missing.splice(missing.indexOf('amount'), 1);
}
/** Whether the words the agent quoted for an amount are the person's own and say that number: in this request, or earlier when this request writes no amount. */
type Quoted = { readonly kind: 'READ' } | { readonly kind: 'DIFFERS'; readonly written: string } | null;
function quotedAmount(g: Grounding, value: string): Quoted {
  const quote = g.typed?.amountSaid;
  if (!quote || !typedTurn(g)) return null;
  if (!quotedIn(g.text, quote) && (writtenAmounts(g.text, false, g.offered).length || !quotedIn(userWords(g), quote))) return null;
  // Words with no figure of their own do not vouch for a slip of one the request writes ("bridge 10 USDC" read as 100), unless that figure is another step's.
  const wanted = canonicalDecimal(value), others = new Set((g.peers ?? []).flatMap(peer => peer.type !== 'LIQUIDITY' && peer.amount !== null ? [canonicalDecimal(peer.amount)] : []));
  const differs = quoteDiffers(quote, value, g.spends ?? null) ?? (/\d/.test(quote) ? null : writtenAmounts(g.text, false, g.offered).find(written => slipOf(written, wanted) && !others.has(written)) ?? null);
  return differs === null ? { kind: 'READ' } : { kind: 'DIFFERS', written: differs };
}
/**
 * The person's words an agent's amount was read from, when they are not that number in digits: the proposal shows them beside the figure ("mil" → 1,000 USDC).
 * Null: the number is written as such, or nothing they wrote was quoted.
 */
export const amountQuote = (g: Grounding, value: string | null): string | null =>
  value !== null && !groundedAmount(g.text, value) && quotedAmount(g, value)?.kind === 'READ' ? g.typed!.amountSaid! : null;
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: "$100 of my ETH", "100 dollars of ETH" and "a hundred dollars" are money, never a hundred ETH: a number the person wrote only
 * as money (a currency's sign or name beside it, or in the words quoted for it) is no amount of a token that is not that money. FloFi quotes a fixed input and
 * converts nothing by itself, so the amount is asked. A stablecoin is its own money alone: "$500" may be 500 USDC, and "500 reais" never is (BUILD-FLOFI-UNIVERSAL-ONRAMP-001).
 */
function moneyNotTokens(g: Grounding, value: string): boolean {
  if (!g.spends || !typedTurn(g)) return false;
  const found = g.spendsOn && g.spendsOn !== 'OTHER' ? lookupAsset(networkOfCopilot(g.spendsOn).key, g.spends) : null;
  const symbol = found?.kind === 'FOUND' ? found.identity.symbol : g.spends;
  const own = found?.kind === 'FOUND' && found.identity.address && canonicalStablecoin(found.identity.chain, found.identity.address, found.identity.decimals) || /usd/i.test(symbol) ? 'USD' : /eur/i.test(symbol) ? 'EUR' : /brl|brs/i.test(symbol) ? 'BRL' : null;
  /** Another money than the token's own. For one that is no money's, any is. */
  const other = (currency: string | null): boolean => currency !== null && currency !== own, written = figuresWritten(g.text, value, g.spends, g.spendsOn ?? null, g.lexicon);
  if (written.length) return written.every(({ money, token }) => !(own !== null && token) && other(money));
  const said = g.typed?.amountSaid;
  return said !== undefined && (other(signMoney(/us\$|r\$|[$€£]/i.exec(said)?.[0])) || said.split(/[^\p{L}]+/u).some(word => other(fiatReference(word))));
}
const signMoney = (sign: string | undefined): string | null => sign === undefined ? null : sign === '£' ? 'GBP' : fiatReference(sign);
/**
 * Each place where the message writes this figure: the money right beside it, and whether the token's name comes right after it. The word after a figure says more than a sign ("$500 reais"), and a sign may
 * come after it too ("100€", "100 R$"). "100 real USDC" is real USDC; "100 real" is money.
 */
function figuresWritten(text: string, value: string, asset: string | null, network: CopilotNetwork | null, lexicon: readonly LexiconEntry[] = []): readonly { readonly money: string | null; readonly token: boolean }[] {
  const symbol = asset === null ? null : (knownToken(asset, network) ?? asset).toUpperCase(), wanted = canonicalDecimal(value);
  const names = (word: string | undefined) => word !== undefined && asset !== null && fiatReference(word) === null && (word.toUpperCase() === symbol || !exactToken(asset) && tokenNamed(asset, network, word, lexicon));
  return [...withoutIdentifiers(text).matchAll(/(?:(us\$|r\$|[$€£]|(?<![\p{L}\d])(?:brl|eur|usd))\s*|(?<![\p{L}\d.,]))(\d(?:[\d.,]*\d)?)(?=(?:\s*(us\$|r\$|[$€£])(?![\p{L}\d]))?(?:\s*(\p{L}[\p{L}\d]*))?(?:\s+(\p{L}[\p{L}\d]*))?)/giu)].filter(match => amountReadings(match[2]!).includes(wanted))
    .map(([, before, , after, word, next]) => { const real = word?.toLowerCase() === 'real' && names(next); return { money: (real || !word ? null : fiatReference(word) ?? fiatReference(`${word} ${next ?? ''}`)) ?? signMoney(after) ?? signMoney(before), token: real || names(word) }; });
}
/** How many times the message writes this figure with the token's own name ("500 USDC"). */
export const writtenWithToken = (text: string, value: string, asset: string | null, network: CopilotNetwork | null, lexicon: readonly LexiconEntry[] = []): number => figuresWritten(text, value, asset, network, lexicon).filter(({ token }) => token).length;
/** Whether the message writes this figure as dollars, wherever else it writes it. */
export const writtenInDollars = (text: string, value: string): boolean => figuresWritten(text, value, null, null).some(({ money }) => money === 'USD');
/** Whether an amount of this token is written only as another money ("R$ 500" of USDC). */
export const writtenAsOtherMoney = (text: string, value: string, asset: string, network: CopilotNetwork | null): boolean => moneyNotTokens({ text, spends: asset, spendsOn: network, typed: {}, carried: new Set(), policy: { language: 'EN', networkDefaults: false, catalog: true } }, value);
/**
 * BUILD-FLOFI-UFA-003: whether the message writes this figure as dollars alone: "$50 of SOL", "50 dólares de SOL com USDC". Then it is a value, also where the token it is paid with is a dollar one.
 * "$50 USDC" is fifty USDC.
 */
export function writtenAsDollars(text: string, value: string): boolean {
  const written = [...withoutIdentifiers(text).matchAll(/(us\$|r\$|[$€£])?\s*(?<![\p{L}\d.,])(\d(?:[\d.,]*\d)?)(?:\s*(\p{L}[\p{L}\d]*))?/giu)].filter(match => amountReadings(match[2]!).includes(canonicalDecimal(value)));
  return written.length > 0 && written.every(match => fiatReference(match[3]) === 'USD' || fiatReference(match[3]) === null && /^(?:us)?\$$/i.test(match[1] ?? '') && !/^(?:[A-Z][A-Z0-9]{2,}|usd[a-z])$/.test(match[3] ?? ''));
}
/** Whether the message writes this figure as an amount of a token: of the one that is spent, of a dollar token or of a network's own coin. "30 USDC" is no value in dollars. */
export const writtenAsToken = (text: string, value: string, asset: string | null): boolean => figuresOf(text, canonicalDecimal(value))
  .some(match => match[2] !== undefined && (/^(?:usd[cgt]|w?eth|sol|w?btc)$/i.test(match[2]) || match[2].toUpperCase() === asset?.toUpperCase()));
/** The figure of a change as the message writes it, when that is a percentage and an amount was typed, or an amount and a percentage was typed. Null: the same, or not written. */
function otherUnit(text: string, value: string, unit: 'TOKEN' | 'PERCENT', asset: string | null): string | null {
  if (unit === 'TOKEN') return percentOnlyAmount(text, value) ? `${value}%` : null;
  const found = [...withoutIdentifiers(text).matchAll(/(?<![\p{L}\d.,-])(\d(?:[\d.,]*\d)?)(?![.,]?\d)(\s*%)?(?:\s*(\p{L}[\p{L}\d]*))?/gu)].filter(match => amountReadings(match[1]!).includes(canonicalDecimal(value)));
  // Any word after it but the token may be the percentage said in another way ("10 por ciento").
  return found.length && found.every(match => !match[2] && (!match[3] || match[3].toUpperCase() === asset?.toUpperCase())) ? value : null;
}
/** The check of one amount of an agent outside a plan (what an edit changes by, a payment of a list): the same provenance, and FloFi's question when it has none. */
export function checkedAmount(value: string, said: { readonly text: string; readonly addressText: string; readonly language: CopilotLanguage; readonly step: AgentStep;
  /** The amount before and after a change: "double it" says the change in words the reader knows. */ readonly from?: string; readonly result?: string;
  /** The token the amount is of, and where: "$100 more" is no 100 more ETH. */ readonly spends?: string | null; readonly spendsOn?: CopilotNetwork | null;
  /** What a change is counted in: "10% more" is not 10 more, and "10 more" is not 10%. */ readonly unit?: 'TOKEN' | 'PERCENT' }):
  { readonly ok: true } | { readonly ok: false; readonly question: string; readonly options: readonly string[] } {
  const written = said.unit ? otherUnit(said.text, value, said.unit, said.spends ?? null) : null;
  if (written) return { ok: false, question: copilotCopy(said.language).amountDiffers([written], said.unit === 'PERCENT' ? `${value}%` : value), options: [] };
  if (said.from !== undefined && said.result !== undefined && derivedAmount(said.from, said.result, said.text)) return { ok: true };
  try {
    amountOf(value, { text: said.text, addressText: said.addressText, typed: said.step, spends: said.spends ?? null, spendsOn: said.spendsOn ?? null, carried: new Set(['amount']), settled: NOTHING_CARRIED, policy: { language: said.language, networkDefaults: false, catalog: true } }, 'request');
    return { ok: true };
  } catch (cause) {
    if (!(cause instanceof Stop) || cause.outcome.kind !== 'CLARIFICATION') throw cause;
    return { ok: false, question: cause.outcome.question, options: cause.outcome.options };
  }
}
function amountOf(value: string | null, g: Grounding, subject: Subject, field: CarriedField = 'amount'): string {
  const m = copyOf(g);
  if (value !== null && !reallyCarried(g, field) && moneyNotTokens(g, value)) value = null;
  // BUILD-FLOFI-AGENTIC-PERFORMANCE-001 (PR #284 gap: "bridge 10 USDC" read as 100 still became a proposal, with a note): an amount the user wrote
  // in this request is theirs. A model number that is neither one of them nor plain arithmetic on one ("half of 3", "30% of 200") is asked about, the
  // written amounts as the answers (a misread 10 as 100 is never arithmetic). With no amount in this request, the model's number must be one the
  // user wrote earlier in the conversation or a simple change of one ("double it", "use half"): anything else is a number nobody wrote, never a
  // proposal. A proposal whose amount is not written in the request still says it is FloFi's reading.
  // BUILD-FLOFI-AI-ORCHESTRATION-001: a number said in words ("mil", "a couple hundred") stands on the words themselves, which the agent quotes and the
  // proposal shows. A quote that is another number is asked about like any written one.
  const quoted = value === null || reallyCarried(g, field) || groundedAmount(g.text, value) ? null : quotedAmount(g, value);
  const another = value !== null && typedTurn(g) && !reallyCarried(g, field) && groundedAmount(g.text, value) ? writtenAsAnother(g.text, value) : null;
  if (value !== null && another) return ask(['amount'], m.amountDiffers([another], value));
  // "10% of 500" quotes the number it is taken from: plain arithmetic the person asked for is not another number.
  if (value !== null && quoted?.kind === 'DIFFERS' && !(!g.requestNetworks && derivedAmount(g.text, value))) return ask(['amount'], m.amountDiffers([quoted.written], value), [...new Set([...amountReadings(quoted.written), value])]);
  if (value !== null && !quoted && g.settled && !g.settled.has(field) && !groundedAmount(g.text, value)) {
    // In a request of several steps "half" is said of one of them: arithmetic there needs the words quoted for the step.
    const computed = (base: string, asked?: string) => !g.requestNetworks && derivedAmount(base, value, asked);
    const written = writtenAmounts(g.text, false, g.offered);
    if (written.length && !computed(g.text) && !(g.newestAmounts && groundedAmount(g.newestAmounts, value) && writtenAsAnother(g.newestAmounts, value) === null)) return ask(['amount'], m.amountDiffers(written, value), [...written, value]);
    if (!groundedAmount(userWords(g), value) && !computed(userWords(g), g.text)) return ask(['amount'], m.amountNotFound(value));
  }
  if (value === null) return ask(['amount'], stillNeeds(m, ['amount'], subject));
  if (!g.carried.has(field) && !groundedAmount(g.text, value)) return ask(['amount'], m.amountNotFound(value));
  const ambiguous = (g.settled ?? g.carried).has(field) || g.policy.catalog !== true ? null : ambiguousAmount(g.text, value);
  if (ambiguous) return ask(['amount'], intelligenceCopy(g.policy.language).amountAmbiguous(ambiguous.written, ambiguous.readings), ambiguous.readings);
  return value;
}
/**
 * BUILD-FLOFI-INTELLIGENCE-001: a test network the user named, in the public product, is said to be one — never offered a mainnet in its place
 * (the user names the mainnet and amount they want; FloFi never moves test funds to real funds).
 */
function testNetworkGuard(action: CopilotAction, g: Grounding): void {
  if (g.policy.catalog !== true || activeNetworkScope() !== 'PUBLIC_MAINNET') return;
  const networks = action.type === 'BRIDGE' ? [action.sourceNetwork, action.destinationNetwork] : [action.network];
  const named = namedNetworks(g);
  for (const network of networks) if (network && network !== 'OTHER' && networkOfCopilot(network).environment === 'TESTNET' && named.includes(network))
    refuse(intelligenceCopy(g.policy.language).goalGaps.TEST_NETWORK_NOT_AVAILABLE(COPILOT_NETWORK_LABEL[network]), TEST_NETWORK_NOT_AVAILABLE);
}
/**
 * BUILD-FLOFI-INTELLIGENCE-001: a currency the user wrote where a token belongs ("swap 1 usd to eth on base") is asked about, with the network's own
 * stablecoins of that currency as the options; FloFi never turns USD into USDC by itself. Only a reference the user actually wrote is checked.
 */
function fiatGuard(action: CopilotAction, g: Grounding): void {
  if (g.policy.catalog !== true) return;
  const slots: [string, CopilotAsset | null, CopilotNetwork | null, CopilotAuthoringMissing][] = action.type === 'SWAP'
    ? [['inputAsset', action.inputAsset, action.network, 'inputAsset'], ['outputAsset', action.outputAsset, action.network, 'outputAsset']]
    : action.type === 'BRIDGE' ? [['asset', action.asset, action.sourceNetwork, 'asset'], ['outputAsset', action.outputAsset ?? null, action.destinationNetwork, 'outputAsset']]
      : action.type === 'LIQUIDITY' ? action.deposits.map(deposit => ['deposit', deposit.asset, action.network, 'asset'] as [string, CopilotAsset, CopilotNetwork | null, CopilotAuthoringMissing])
        : [['asset', action.asset, action.network, 'asset']];
  const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '');
  for (const [, value, network, missing] of slots) {
    const currency = fiatReference(value);
    if (!value || !currency || !symbolNamed(plain(g.text), plain(value)) && !/(?:^|\s)(?:us\$|\$|r\$|€)/i.test(g.text)) continue;
    const identity = network && network !== 'OTHER' ? networkOfCopilot(network) : null;
    const candidates = identity ? fiatCandidates(identity.key, currency) : [];
    ask([missing], intelligenceCopy(g.policy.language).fiatAmbiguous(value, currency, identity?.name ?? null, candidates), candidates);
  }
  // BUILD-NORA-001: the user wrote a currency ("R$ 100") and the proposal names that currency's registered stablecoin (BRS) although the user never
  // wrote its symbol or name: that is a currency turned into a token amount at its nominal peg, so FloFi asks, exactly as for a written currency slot.
  const written = writtenRegisteredCurrency(g.text);
  if (written) for (const [, value, network, missing] of slots) {
    if (!value || fiatReference(value) || !network || network === 'OTHER') continue;
    const identity = networkOfCopilot(network), found = lookupAsset(identity.key, value);
    if (found.kind !== 'FOUND' || registeredStablecoinCurrency(found.identity.chain, found.identity.address, found.identity.decimals) !== written.currency) continue;
    const name = isNoraBrs(found.identity.chain, found.identity.address) ? NORA_BRS.name : null;
    if (symbolNamed(plain(g.text), found.identity.symbol) || (name && plain(g.text).toUpperCase().includes(name.toUpperCase()))) continue;
    const candidates = fiatCandidates(identity.key, written.currency);
    ask([missing], intelligenceCopy(g.policy.language).fiatAmbiguous(written.written, written.currency, identity.name, candidates), candidates);
  }
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: whether this request writes the typed slippage as a percentage ("0,5% de deslizamiento", "half a percent") that nothing else of the agent's answer uses. A percentage
 * the request leaves unused while its amount is open, or was computed, may be the share of it, and is asked about.
 */
function percentLeft(g: Grounding, bps: string): boolean {
  if (!typedTurn(g) || !g.percents) return false;
  const text = withoutIdentifiers(g.text), said = spokenNumbers(text).filter(number => number.percent && percentToBps(number.value) === bps).map(number => number.value);
  return said.some(value => !g.percents!.has(value)) && !(g.peers ?? []).some(step => step.type === 'LIQUIDITY' || step.amount === null || !reallyCarried(g, 'amount') && !groundedAmount(g.text, step.amount) && !groundedAmount(userWords(g), step.amount));
}
function slippageOf(value: string | null, fallback: string, g: Grounding, notes: string[], maximum?: number, strict = false): string {
  const m = copyOf(g);
  if (value === null) { notes.push(m.defaultSlippageNote(fallback)); return fallback; }
  if (!reallyCarried(g, 'slippage') && !groundedBps(userWords(g), value, strict)) {
    if (!percentLeft(g, value)) return ask(['slippage'], m.slippageNotFound(value));
    // Read from a percentage that no word calls slippage: said, as an amount read from words is.
    const percent = `${bpsToPercent(value)}%`;
    notes.push(AGENT_COPY[g.policy.language].read(g.policy.language === 'PT' ? percent.replace('.', ',') : percent, 'slippage'));
  }
  if (maximum !== undefined && Number(value) > maximum) return reject('COPILOT_SLIPPAGE_OUT_OF_RANGE', m.slippageAtMost(maximum));
  return value;
}
/**
 * `sent`: the asset a catalog transfer sends, already resolved to its catalog identity (BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001). Its token is a catalog
 * symbol, never an address the person typed, so "send 25 USDC to 0x… on Base" names a recipient, not a token: only that token's own address can collide.
 */
function addressOf(value: string | null, g: Grounding, field: 'beneficiary' | 'recipient', notFound = copyOf(g).addressNotFound(field),
  sent?: { readonly address?: string | null }): string | null {
  if (value !== null && field === 'recipient' && g.saved?.includes(value)) return value;
  if (value !== null && !g.carried.has(field)) {
    const assetAddresses = sent ? sent.address ? [sent.address.toLowerCase()] : []
      : [explicitInputAsset(g.text), explicitOutputAsset(g.text)].flatMap(asset => asset && /^0x/i.test(asset) ? [asset.split('@')[0]!.toLowerCase()] : []);
    const mentions = [...g.text.matchAll(/0x[0-9a-fA-F]{40}/g)].filter(match => match[0].toLowerCase() === value.toLowerCase());
    if (assetAddresses.includes(value.toLowerCase()) && mentions.length === 1) return ask([field], copyOf(g).addressIsAsset);
  }
  if (value !== null && !g.carried.has(field) && !groundedAddress(g.addressText ?? g.text, value)) return ask([field], notFound);
  // BUILD-FLOFI-AGENTIC-PERFORMANCE-001 (PR #284 gap): an address from an earlier message is taken without asking only when it is the one address of
  // its kind the user wrote in this conversation ("send it there"). When they wrote several, the earlier one the model chose is asked about, every
  // address they wrote as the answers: an unrelated address from the history is never selected silently.
  if (value !== null && !g.carried.has(field) && g.settled && g.addressText && !groundedAddress(g.text, value)) {
    const written = addressesWritten(g.addressText, value.startsWith('0x'));
    if (written.length > 1) return ask([field], copyOf(g).addressWhich, written);
  }
  return value;
}
function needAsset(value: CopilotAsset | null, g: Grounding, subject: Subject, field: CarriedField): Exclude<CopilotAsset, 'OTHER'> {
  const m = copyOf(g);
  const missing = g.policy.catalog && (field === 'inputAsset' || field === 'outputAsset') ? field : 'asset';
  if (value === null) return ask([missing], stillNeeds(m, [missing], subject));
  if (value === 'OTHER') return refuse(m.tokenUnsupported(m.tokenSubject[subject]));
  if (!g.carried.has(field) && !assetNamed(g.text, value) && !lexiconNamesAsset(g, value)) return ask([missing], m.tokenNotFound(value));
  return value;
}
/**
 * BUILD-BASE-001: a token on a catalog network, resolved by FloFi through the shared resolver in that network's validated catalog, never
 * by the model (owner addendum: the symbol in any case, or the whole token or company name of exactly one asset — "Tesla" is TSLA on
 * Robinhood Chain and nothing on Base). The user must have written that symbol or name (or it was carried from a step). Several assets
 * sharing a name are asked about; an unknown token is refused; an unloaded catalog fails closed. `ERC20`: swaps and pools take ERC-20s, so
 * "ETH" is the wrapped token, said in `ether`. A name is never silently replaced: `notes` (when given) tells which catalog asset it is.
 */
function catalogToken(value: CopilotAsset | null, network: Network, g: Grounding, subject: Subject, field: CarriedField, kinds: 'ERC20' | 'ANY',
  notes?: string[]): { readonly asset: CanonicalAsset; readonly ether: boolean } {
  const m = copyOf(g), label = COPILOT_NETWORK_LABEL[network], chain = chainOf(network);
  const missing = g.policy.catalog && (field === 'inputAsset' || field === 'outputAsset') ? field : 'asset';
  if (value === null) return ask([missing], stillNeeds(m, [missing], subject));
  if (value === 'OTHER') return refuse(m.tokenUnsupported(m.tokenSubject[subject]));
  // FIX-04: "ETH", "Ether" and a coin-position "Ethereum" are the same native coin (normalized to the catalog's ETH); WETH stays distinct.
  const nativeWord = /^(?:eth|ether|ethereum)$/i.test(value);
  const ether = nativeWord && kinds === 'ERC20';
  const found = resolveAssetReference(chain, ether ? 'WETH' : nativeWord ? 'ETH' : value);
  if (found.kind === 'INVALID_REFERENCE' || found.kind === 'DECIMALS_MISMATCH') {
    const code = found.kind === 'INVALID_REFERENCE' ? 'ASSET_ADDRESS_INVALID' : 'ASSET_DECIMALS_MISMATCH';
    return refuse(m.universalAssetInvalid(value, label, code), code, [missing]);
  }
  if (found.kind === 'UNAVAILABLE') return reject('ASSET_CATALOG_UNAVAILABLE', m.catalogUnavailable(label), [missing]);
  if (found.kind === 'UNKNOWN') return refuse(m.catalogTokenUnknown(value, label), 'ASSET_UNKNOWN', [missing]);
  if (found.kind === 'AMBIGUOUS') {
    const options = found.assets.map(asset => asset.symbol).slice(0, COPILOT_LIMITS.maxOptions);
    return ask([missing], m.catalogTokenAmbiguous(value, label), options);
  }
  const asset = found.asset;
  if (kinds === 'ERC20' && asset.kind !== 'ERC20') return refuse(m.catalogTokenUnknown(value, label), 'ASSET_UNKNOWN', [missing]);
  // Native ETH is grounded only by the user's ETH/Ether or a coin-position "Ethereum", never by their WETH and never by "Ethereum" written as a
  // network (FIX 1 review + FIX-04: ETH and WETH stay distinct; one word never grounds both an asset and a network).
  const text = nativeWord && !ether ? g.text.replace(WRAPPED_ETH_WORDS, ' ') : g.text;
  const grounded = g.carried.has(field) || lexiconNamesAsset(g, value) || (nativeWord ? NATIVE_ETH_NAMED.test(text)
    : ((found.by === 'SYMBOL' || found.by === 'ADDRESS') && symbolNamed(text, value)) || nameNamed(text, asset));
  if (!grounded) return ask([missing], m.tokenNotFound(value));
  if (found.by === 'NAME' && notes) notes.push(m.catalogNameNote(value, asset.symbol, assetDisplayName(asset), label));
  return { asset, ether };
}

export type Plan = { readonly sentence: string; readonly expect: CopilotAuthoringCommand; readonly notes: string[]; /** The amount FloFi worked out from a position of the person: no model is told it. */ readonly derived?: string };

/**
 * V2: devUSDC exists only on Solana Devnet, so a request that names devUSDC (in any case) and no network is Solana Devnet, with a note. Test-token
 * wording never resolves to a mainnet; any named network still goes through `resolveNetwork`.
 */
const impliesDevnet = (g: Grounding, assets: readonly (CopilotAsset | null)[]) => g.policy.catalog === true &&
  assets.some(asset => asset !== null && legacyAsset(asset) === 'DEVUSDC') && ASSET_MENTIONS.DEVUSDC.test(g.text);
function devnetByAsset(g: Grounding, notes: string[]): Network { notes.push(copyOf(g).devUsdcNetworkNote); return 'SOLANA_DEVNET'; }

/** Whether a swap on this network can name the token. Not known (its catalog did not load, several tokens share the name) is not a no: the network stays offered. */
function swapsOn(network: Network, asset: string): boolean {
  if (network === 'SOLANA') return isSolanaTokenReference(asset) || Object.values(SOLANA_MAINNET_TOKENS).some(token => token.symbol === (legacyAsset(asset) ?? asset.toUpperCase()));
  if (etherAway(network, asset)) return false;
  const { key, catalog } = networkOfCopilot(network);
  return !catalog || lookupAsset(key, asset).kind !== 'UNKNOWN';
}
function planSwap(a: CopilotSwapAction, g: Grounding): Plan {
  const m = copyOf(g), notes: string[] = [];
  const supported = actionNetworks('swap', g);
  // Ethereum and Ethereum Sepolia are grounded independently through the shared network registry.
  const named = namedNetworks(g);
  const devnetImplied = !typedTurn(g) && a.network === null && !named.length && impliesDevnet(g, [a.inputAsset, a.outputAsset]);
  const missing: CopilotAuthoringMissing[] = [...(a.amount === null ? ['amount' as const] : []), ...(a.inputAsset === null ? [g.policy.catalog ? 'inputAsset' as const : 'asset' as const] : []), ...(a.outputAsset === null ? [g.policy.catalog ? 'outputAsset' as const : 'asset' as const] : []),
    ...(a.network === null && !devnetImplied && (typedTurn(g) || !supported.some(n => named.includes(n)) && !named.includes('ETHEREUM')) ? ['network' as const] : [])];
  deferRelativeAmount(missing, g);
  // P11 (BUILD-FLOFI-PRODUCT-FIX-010): only the networks where both tokens exist are offered: Solana was a button for a swap to ETH, beside a text that said it has none.
  const both = supported.filter(network => [a.inputAsset, a.outputAsset].every(asset => asset === null || asset === 'OTHER' || swapsOn(network, asset)));
  if (missing.length) ask(missing, stillNeeds(m, missing, 'swap'), missing.length === 1 && missing[0] === 'network' ? labels(both.length ? both : supported) : []);
  const network = devnetImplied ? devnetByAsset(g, notes) : resolveNetwork(a.network, supported, g, 'swap', notes, [a.inputAsset, a.outputAsset]);
  // BUILD-FLOFI-CHAT-E2E-FIX-002 / BUILD-FLOFI-BRIDGE-LIVE-FIX-003: ETH and WETH are different assets. On a catalog network native ETH is its own
  // asset (a native swap, or a WETH9 wrap/unwrap against WETH); elsewhere (test networks: USDC ⇄ WETH only) it is refused, never authored as WETH.
  const catalogNetwork = g.policy.catalog && isCatalogNetwork(network);
  if (!catalogNetwork && !/^SOLANA/.test(network) && [a.inputAsset, a.outputAsset].some(asset => typeof asset === 'string' && /^eth$/i.test(asset))) refuse(m.nativeSwapUnavailable, 'SWAP_NATIVE_ASSET_UNSUPPORTED');
  // BUILD-BASE-001: on a catalog network any two catalog assets; Base's USDC ⇄ WETH keeps its BUILD-002 sentence and command.
  if (catalogNetwork) {
    const input = catalogToken(a.inputAsset, network, g, 'swap', 'inputAsset', 'ANY', notes), output = catalogToken(a.outputAsset, network, g, 'swap', 'outputAsset', 'ANY', notes);
    if (input.asset.id === output.asset.id) reject('INVALID_ASSET_PAIR', m.differentTokens);
    const amount = amountOf(a.amount, g, 'swap');
    const slippage = slippageOf(a.slippageBps, DEFAULT_SLIPPAGE, g, notes, DIRECT_SWAP_MAXIMUM_SLIPPAGE_BPS, true);
    const from = input.asset.symbol, to = output.asset.symbol, label = COPILOT_NETWORK_LABEL[network];
    // MASTER-003 P12: only a WETH9 conversion needs a note (the slippage of its sentence never applies). An ETH swap names ETH itself; it is not explained.
    const chain = networkOfCopilot(network).chain;
    if ([from, to].includes(inCoinOf(chain, 'ETH')) && [from, to].includes(wrappedSymbolOf(chain))) notes.push(inCoinOf(chain, m.wrapNote));
    if (network === 'BASE' && [from, to].every(symbol => symbol === 'USDC' || symbol === 'WETH'))
      return { sentence: `swap ${amount} ${from} to ${to} on Base slippage ${slippage} bps`, expect: 'ADD_SWAP', notes };
    // BUILD-FLOFI-PRODUCT-POLISH-006 (P01): a swap's answer no longer repeats who signs (the Review and the wallet request say it, for this
    // transaction); it keeps the interpreted operation, its slippage and any note about an asset or network FloFi resolved for the person.
    return { sentence: `swap ${amount} ${from} to ${to} on ${label} slippage ${slippage} bps`, expect: 'ADD_CRYPTO_ACTION', notes };
  }
  const input = needAsset(a.inputAsset, g, 'swap', 'inputAsset'), output = needAsset(a.outputAsset, g, 'swap', 'outputAsset');
  const amount = amountOf(a.amount, g, 'swap');
  const slippage = slippageOf(a.slippageBps, DEFAULT_SLIPPAGE, g, notes, DIRECT_SWAP_MAXIMUM_SLIPPAGE_BPS, true);
  if (FAMILY[network] === 'base' || FAMILY[network] === 'ethereum') {
    const evm = (written: string) => { const asset = written.toUpperCase(); return asset === 'USDC' ? 'USDC' : asset === 'WETH' || asset === 'ETH' ? 'WETH' : refuse(m.evmSwapTokens); };
    const from = evm(input), to = evm(output);
    if (from === to) reject('INVALID_ASSET_PAIR', m.differentTokens);
    if (input.toUpperCase() === 'ETH' || output.toUpperCase() === 'ETH') notes.push(m.wethNote);
    return { sentence: `swap ${amount} ${from} to ${to} on ${COPILOT_NETWORK_LABEL[network]} slippage ${slippage} bps`,
      expect: network === 'BASE_SEPOLIA' ? 'ADD_TESTNET_SWAP' : network === 'ETHEREUM_SEPOLIA' ? 'ADD_ETHEREUM_SEPOLIA_SWAP' : 'ADD_SWAP', notes };
  }
  const devnet = network === 'SOLANA_DEVNET';
  // CG-005: an exact `mint@decimals` (a token from market data, carried by FloFi) stays exactly as written on mainnet; Simulate verifies the mint.
  const solana = (written: string) => { if (!devnet && isSolanaTokenReference(written)) return written;
    const asset = legacyAsset(written) ?? written.toUpperCase();
    return asset === 'SOL' ? 'SOL' : devnet ? (asset === 'DEVUSDC' || asset === 'USDC' ? 'devUSDC' : refuse(m.devnetSwapTokens))
      // BUILD-NORA-001: the listed Solana mainnet SPL tokens (USDC, USDT, BRS) by their registry symbol; never another symbol.
      : Object.values(SOLANA_MAINNET_TOKENS).some(token => !token.native && token.symbol === asset) ? asset : refuse(m.solanaSwapTokens); };
  const from = solana(input), to = solana(output);
  if (from === to) reject('INVALID_ASSET_PAIR', m.differentTokens);
  return { sentence: `swap ${amount} ${from} to ${to} on ${devnet ? 'Solana Devnet' : 'Solana'} slippage ${slippage} bps`, expect: 'ADD_SOLANA_SWAP', notes };
}

/**
 * BUILD-BASE-001: every Router route beyond the original two pairs (Arbitrum One → Base and the four Robinhood Chain routes), generically
 * from the route registry. All are real funds: both networks must be named (or carried) and no test-network wording may appear. The token is
 * the route's source token (USDC, or USDG out of Robinhood Chain); the destination token is shown by the route itself.
 */
function routeCopilot(label: string): Network | null { return (networkIdentity(label)?.copilot ?? null) as Network | null; }
const EXTENDED_ROUTES = routerNetworksOf('mainnet').filter(key => key !== 'mainnet').map(key => {
  const option = ROUTER_NETWORK_OPTIONS[key];
  return { key, option, src: routeCopilot(option.sourceLabel)!, dst: routeCopilot(option.destinationLabel)!, token: option.pair.source.symbol };
});
const extendedRoute = (a: CopilotBridgeAction, g: Grounding) => g.policy.catalog === true && (a.sourceNetwork === 'ROBINHOOD' || a.destinationNetwork === 'ROBINHOOD' ||
  a.sourceNetwork === 'ETHEREUM' || a.destinationNetwork === 'ETHEREUM' || a.sourceNetwork === 'ARBITRUM' || a.destinationNetwork === 'BASE' || /^usdg$/i.test(a.asset ?? '') || namedNetworks(g).includes('ROBINHOOD'));
function planRoute(a: CopilotBridgeAction, g: Grounding): Plan {
  const m = copyOf(g), notes: string[] = [];
  const named = [...namedNetworks(g), ...(['sourceNetwork', 'destinationNetwork'] as const).flatMap(field => {
    const value = a[field]; return value !== null && value !== 'OTHER' && networkCarried(g, field, value, [a.sourceNetwork, a.destinationNetwork]) ? [value] : []; })];
  // A side counts only when the user named that network (or it was carried): a mainnet is never inferred.
  const side = (value: CopilotNetwork | null): Network | null | 'OTHER' => value === null ? null : value === 'OTHER' ? 'OTHER' : named.includes(value) ? value : null;
  const source = side(a.sourceNetwork), destination = side(a.destinationNetwork);
  if (source === 'OTHER' || destination === 'OTHER') return refuse(m.routerRoutesAll(routeLabels()));
  // BUILD-FLOFI-UX-FIX-003: in the public product an unnamed side is asked among every mainnet (the universal bridge's question), whichever source.
  if (publicScope() && (source === null || destination === null)) return planUniversalBridge(a, g);
  const touching = EXTENDED_ROUTES.filter(r => (source === null || r.src === source) && (destination === null || r.dst === destination) &&
    (source !== null || destination !== null || named.includes(r.src) || named.includes(r.dst)));
  const options = touching.map(r => `${r.option.sourceLabel} → ${r.option.destinationLabel}`);
  const missing: CopilotMissingField[] = [...(a.amount === null ? ['amount' as const] : []), ...(a.asset === null ? ['asset' as const] : []),
    ...(source === null ? ['sourceNetwork' as const] : []), ...(destination === null ? ['destinationNetwork' as const] : [])];
  deferRelativeAmount(missing, g);
  if (missing.length) ask(missing, stillNeeds(m, missing, 'bridge'), source === null || destination === null ? options : []);
  const route = EXTENDED_ROUTES.find(r => r.src === source && r.dst === destination);
  if (!route) return ask(['sourceNetwork', 'destinationNetwork'], m.whichRoute, EXTENDED_ROUTES.filter(r => r.src === source || r.dst === destination)
    .map(r => `${r.option.sourceLabel} → ${r.option.destinationLabel}`));
  if (testWording(g)) ask(['sourceNetwork', 'destinationNetwork'], m.routeRealFunds(`${route.option.sourceLabel} → ${route.option.destinationLabel}`), options);
  const reference = needAsset(a.asset, g, 'bridge', 'asset');
  // Known symbols retain the route-specific refusal; whole names resolve within the route's source catalog.
  const asset = g.policy.catalog && !/^[A-Za-z][A-Za-z0-9.]{0,15}$/.test(reference)
    ? catalogToken(reference, route.src, g, 'bridge', 'asset', 'ANY', notes).asset.symbol : reference;
  // BUILD-CROSSCHAIN-UNIVERSAL-001: another asset on a mainnet route is a universal bridge (no artificial token restriction).
  if (asset.toUpperCase() !== route.token) return planUniversalBridge(a, g);
  const amount = amountOf(a.amount, g, 'bridge');
  const slippage = slippageOf(a.slippageBps, ROUTER_DEFAULT_SLIPPAGE, g, notes, route.option.profile.maximumSlippageBps);
  const routingNamed = reallyCarried(g, 'routing');
  if ((a.routing === 'LIFI' || a.routing === 'ACROSS') && !routingNamed && !providerSaid(g, a.routing)) ask([], m.whichRouting, m.routingOptions);
  const routing = a.routing === 'LIFI' ? 'LI.FI' : a.routing === 'ACROSS' ? 'Across' : 'auto';
  if (routing === 'auto') notes.push(m.autoRoutingNote);
  const recipient = addressOf(a.recipient, g, 'recipient');
  if (!recipient) notes.push(m.connectedRecipientNote);
  notes.push(m.routeFundsNote(route.option));
  return { sentence: `bridge ${amount} ${route.token} from ${route.option.source} to ${route.option.destination}${recipient ? ' to ' + recipient : ''} via ${routing} slippage ${slippage} bps`,
    expect: 'ADD_ROUTER_BRIDGE', notes };
}

/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001: a bridge between any two of the five mainnets that the certified Router does not serve exactly — Solana
 * in or out, another asset, a chosen destination asset ("receive SOL") or a named provider (Relay, Mayan) — is a universal bridge (V2 only:
 * CopilotIntent V1 is frozen). As everywhere, both networks must be named (or carried), real funds are never inferred, values come only from
 * the user's own words, and a destination asset FloFi proposes is stated. The route itself is chosen at Simulate and shown at Review.
 */
const UNIVERSAL_OF: Readonly<Partial<Record<Network, UniversalNetworkKey>>> = { SOLANA: 'solana', BASE: 'base', ARBITRUM: 'arbitrum-one', ETHEREUM: 'ethereum', ROBINHOOD: 'robinhood', ...(AVALANCHE_REGISTERED ? { AVALANCHE: 'avalanche' as const } : {}) };
/** The destination asset the message names ("receive SOL"); never for a goal plan's step, whose own planned asset (or the default) stands. */
const receivedAsset = (text: string, g?: Grounding) => g?.explicitAssets === false || g && typedTurn(g) ? null : explicitOutputAsset(text);
const universalWanted = (a: CopilotBridgeAction, g: Grounding) => {
  if (!g.policy.catalog) return false;
  if (a.sourceNetwork === 'SOLANA' || a.destinationNetwork === 'SOLANA' || a.sourceNetwork === 'AVALANCHE' || a.destinationNetwork === 'AVALANCHE' || namedNetworks(g).includes('SOLANA') ||
    ['BEST', 'RELAY', 'MAYAN'].includes(a.routing ?? '') || !typedTurn(g) && /\b(?:relay|mayan)\b/i.test(g.text)) return true;
  const src = a.sourceNetwork && a.sourceNetwork !== 'OTHER' ? UNIVERSAL_OF[a.sourceNetwork] : undefined;
  const dst = a.destinationNetwork && a.destinationNetwork !== 'OTHER' ? UNIVERSAL_OF[a.destinationNetwork] : undefined;
  return !!src && !!dst && !!universalCanvasPair({ source: UNIVERSAL_CANVAS_LABEL[src], destination: UNIVERSAL_CANVAS_LABEL[dst],
    ...a.asset ? { inputAsset: a.asset } : {}, ...a.outputAsset ?? receivedAsset(g.text, g) ? { outputAsset: (a.outputAsset ?? receivedAsset(g.text, g))! } : {} });
};
function planUniversalBridge(a: CopilotBridgeAction, g: Grounding): Plan {
  const m = copyOf(g), notes: string[] = [], text = g.text;
  const named = [...namedNetworks(g), ...(['sourceNetwork', 'destinationNetwork'] as const).flatMap(field => {
    const value = a[field]; return value !== null && value !== 'OTHER' && networkCarried(g, field, value, [a.sourceNetwork, a.destinationNetwork]) ? [value] : []; })];
  const side = (value: CopilotNetwork | null): Network | null | 'OTHER' => value === null ? null : value === 'OTHER' ? 'OTHER' : named.includes(value) ? value : null;
  const source = side(a.sourceNetwork), destination = side(a.destinationNetwork);
  // BTC-NATIVE-001: the any-pair bridge offers the five account networks; Bitcoin is reached through the Buy Bitcoin journey (explicit address).
  const labelsAll = UNIVERSAL_SOURCE_NETWORK_KEYS.map(key => UNIVERSAL_NETWORKS[key].name);
  // BUILD-FLOFI-AVALANCHE-001: Avalanche only receives. It is offered as a destination and refused as the place a bridge starts.
  const destinations = [...labelsAll, ...whereAvalanche('Avalanche')];
  if (source === 'AVALANCHE') return refuse(m.universalOnlyArrives('Avalanche'));
  if (source === 'OTHER' || destination === 'OTHER' || (source !== null && !UNIVERSAL_OF[source]) || (destination !== null && !UNIVERSAL_OF[destination]))
    return refuse(m.universalNetworks(labelsAll));
  const missing: CopilotMissingField[] = [...(a.amount === null ? ['amount' as const] : []), ...(a.asset === null ? ['asset' as const] : []),
    ...(source === null ? ['sourceNetwork' as const] : []), ...(destination === null ? ['destinationNetwork' as const] : [])];
  deferRelativeAmount(missing, g);
  const known = source ?? destination;
  // BUILD-FLOFI-UX-FIX-003: the public product asks one network side at a time, offering only the mainnets the universal bridge serves (a button then
  // answers exactly that side); the asset and the amount follow. Whether a live route exists between the two is decided at Simulate, never here.
  if (publicScope() && (source === null || destination === null)) {
    const offered = (source === null ? labelsAll : destinations).filter(label => known === null || label !== UNIVERSAL_NETWORKS[UNIVERSAL_OF[known]!].name);
    if (source === null) ask(['sourceNetwork'], m.bridgeSourceQuestion(a.asset && a.asset !== 'OTHER' ? assetLabel(a.asset, null) : null), offered);
    ask(['destinationNetwork'], m.bridgeDestinationQuestion(UNIVERSAL_NETWORKS[UNIVERSAL_OF[source!]!].name), offered);
  }
  if (missing.length) ask(missing, stillNeeds(m, missing, 'bridge'), source === null || destination === null
    ? labelsAll.filter(label => known === null || label !== UNIVERSAL_NETWORKS[UNIVERSAL_OF[known]!].name) : []);
  if (source === destination) return ask(['destinationNetwork'], m.universalSameNetwork, destinations.filter(label => label !== UNIVERSAL_NETWORKS[UNIVERSAL_OF[source!]!].name));
  const src = UNIVERSAL_OF[source!]!, dst = UNIVERSAL_OF[destination!]!, srcName = UNIVERSAL_NETWORKS[src].name, dstName = UNIVERSAL_NETWORKS[dst].name;
  const route = `${srcName} → ${dstName}`;
  if (testWording(g)) ask(['sourceNetwork', 'destinationNetwork'], m.routeRealFunds(route));
  const written = isCatalogNetwork(source as Network) && !reallyCarried(g, 'asset') && !a.asset?.includes('@') ? catalogToken(a.asset, source as Network, g, 'bridge', 'asset', 'ANY', notes).asset.symbol : needAsset(a.asset, g, 'bridge', 'asset');
  const reference = (key: UniversalNetworkKey, value: string, network: string) => {
    try { return universalAssetReference(key, value); } catch (cause) {
      const code = cause instanceof Error ? cause.message : 'UNIVERSAL_ASSET_UNKNOWN';
      const field = key === src ? 'asset' : 'outputAsset';
      if (code === 'UNIVERSAL_ASSET_UNKNOWN' && key === 'solana' && !solanaDisplayCatalogLoaded()) return reject('ASSET_CATALOG_UNAVAILABLE', m.catalogUnavailable(network), [field]);
      if (code === 'UNIVERSAL_ASSET_AMBIGUOUS') return ask([field], m.catalogTokenAmbiguous(value, network));
      return refuse(code === 'UNIVERSAL_ASSET_UNKNOWN' || code === 'ASSET_CATALOG_UNAVAILABLE' ? m.universalAssetUnknown(value, network) : m.universalAssetInvalid(value, network, code), code, [field]);
    }
  };
  const asset = reference(src, written, srcName), wantedOutput = a.outputAsset ?? receivedAsset(text, g);
  // Destination values have their own grounding and catalog. They can never change the source asset.
  if (wantedOutput !== null) {
    if (isCatalogNetwork(destination as Network) && !reallyCarried(g, 'outputAsset') && !wantedOutput.includes('@')) catalogToken(wantedOutput, destination as Network, g, 'bridge', 'outputAsset', 'ANY', notes);
    else needAsset(wantedOutput, g, 'bridge', 'outputAsset');
  }
  let outputAsset: string;
  if (wantedOutput !== null) outputAsset = reference(dst, wantedOutput, dstName);
  // BUILD-FLOFI-AVALANCHE-001: only USDC arrives there, so the question has one answer and the button is it.
  else if (dst === 'avalanche' && asset !== 'USDC' && asset !== 'USDG') return ask(['outputAsset'], m.universalOutputOnly(dstName, 'USDC'), ['USDC']);
  else {
    try { outputAsset = defaultUniversalOutput(src, resolveUniversalAsset(src, asset).symbol, dst); } catch { return ask(['outputAsset'], m.universalOutputQuestion(dstName)); }
    notes.push(m.universalDefaultOutputNote(outputAsset, dstName));
  }
  const amount = amountOf(a.amount, g, 'bridge');
  const slippage = slippageOf(a.slippageBps, DEFAULT_SLIPPAGE, g, notes, UNIVERSAL_ROUTER_MAXIMUM_SLIPPAGE_BPS);
  const routingNamed = reallyCarried(g, 'routing');
  if (a.routing && a.routing !== 'AUTO' && a.routing !== 'BEST' && !routingNamed && !providerSaid(g, a.routing)) ask([], m.whichRouting, m.routingOptions);
  // An agent types the provider: a provider named to rule it out ("but not through Mayan") chooses nothing.
  const worded = (name: RegExp) => !typedTurn(g) && name.test(text);
  const routing: UniversalBridgeRouting = a.routing === 'RELAY' || worded(/\brelay\b/i) ? 'RELAY' : a.routing === 'MAYAN' || worded(/\bmayan\b/i) ? 'MAYAN'
    : a.routing === 'LIFI' && (routingNamed || providerSaid(g, 'LIFI')) ? 'LIFI' : a.routing === 'ACROSS' && (routingNamed || providerSaid(g, 'ACROSS')) ? 'ACROSS' : 'BEST';
  if (routing === 'BEST') notes.push(m.universalBestRoutingNote);
  const destinationEcosystem = UNIVERSAL_NETWORKS[dst].ecosystem === 'SOLANA' ? 'Solana' : 'EVM';
  const solanaRecipient = () => {
    if (a.recipient !== null && /^0x/i.test(a.recipient)) return refuse(m.universalRecipientFormat(dstName, destinationEcosystem));
    if (a.recipient !== null && g.saved?.includes(a.recipient) && isSolanaPublicKey(a.recipient)) return a.recipient;
    // The wallet the step that is changed already pays is FloFi's own, not one to look for in the words.
    if (a.recipient !== null && typedTurn(g) && reallyCarried(g, 'recipient') && isSolanaPublicKey(a.recipient)) return a.recipient;
    const outputIdentity = resolveUniversalAsset(dst, outputAsset).asset;
    // An agent turn's recipient the user wrote earlier in the conversation ("send it there"): theirs, and never the token's own mint.
    if (a.recipient !== null && g.addressText !== undefined && isSolanaPublicKey(a.recipient) && groundedAddress(g.addressText, a.recipient)
      && (outputIdentity.kind !== 'TOKEN' || a.recipient !== outputIdentity.address)) return a.recipient;
    // Explicit token references and the selected token mint are asset identities, never implicit recipient wallets.
    // An agent that left the destination out is asked about an address in the message it answers, never given one.
    const keys = [...new Set([...(typedTurn(g) ? g.typed?.recipientRef ? '' : g.latest ?? text : text).matchAll(/(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9@])/g)].map(match => match[0])
      .filter(isSolanaPublicKey).filter(key => outputIdentity.kind !== 'TOKEN' || key !== outputIdentity.address))];
    if (keys.length > 1 || typedTurn(g) && keys.length) return ask(['recipient'], m.universalRecipientWhich, keys);
    // One an agent typed that nobody wrote is asked about, as on any other network: it never becomes the person's own wallet.
    if (typedTurn(g) && a.recipient !== null) return ask(['recipient'], outputIdentity.kind === 'TOKEN' && a.recipient === outputIdentity.address ? m.addressIsAsset : m.addressNotFound('recipient'));
    return keys[0] ?? '';
  };
  const recipient = destinationEcosystem === 'EVM' ? addressOf(a.recipient, g, 'recipient')?.toLowerCase() ?? '' : solanaRecipient();
  if (!recipient) notes.push(UNIVERSAL_NETWORKS[src].ecosystem === UNIVERSAL_NETWORKS[dst].ecosystem ? m.connectedRecipientNote : m.universalDestinationWalletNote(destinationEcosystem));
  notes.push(m.universalFundsNote(route));
  return { sentence: universalChatSentence({ source: src, destination: dst, inputAsset: asset, outputAsset, amount, recipient, slippage, routing }), expect: 'ADD_UNIVERSAL_BRIDGE', notes };
}
function planBridge(a: CopilotBridgeAction, g: Grounding): Plan {
  if (g.policy.catalog && g.explicitAssets !== false) a = groundExplicitAssets(a, g.latest ?? g.text, g.lexicon, g.receiving === true) as CopilotBridgeAction;
  if (g.policy.catalog && a.outputAsset && a.destinationNetwork && a.destinationNetwork !== 'OTHER' && !reallyCarried(g, 'outputAsset')) {
    if (isCatalogNetwork(a.destinationNetwork) && !a.outputAsset.includes('@')) catalogToken(a.outputAsset, a.destinationNetwork, g, 'bridge', 'outputAsset', 'ANY');
    else needAsset(a.outputAsset, g, 'bridge', 'outputAsset');
  }
  if (universalWanted(a, g)) return planUniversalBridge(a, g);
  if (extendedRoute(a, g)) return planRoute(a, g);
  const m = copyOf(g), notes: string[] = [];
  const carriedSide = (value: CopilotNetwork | null, field: CarriedField): Network[] =>
    value !== null && value !== 'OTHER' && networkCarried(g, field, value, [a.sourceNetwork, a.destinationNetwork]) ? [value] : [];
  const named = [...namedNetworks(g), ...carriedSide(a.sourceNetwork, 'sourceNetwork'), ...carriedSide(a.destinationNetwork, 'destinationNetwork')];
  // A side is the network the user named in that family; an unnamed test network is only a candidate, an unnamed mainnet is dropped.
  const side = (value: CopilotNetwork | null, family: Family): Network | null | 'OTHER' | 'CONFLICT' => {
    const inFamily = [...new Set(named.filter(n => FAMILY[n] === family))];
    if (value === null) return inFamily.length === 1 ? inFamily[0]! : inFamily.length > 1 ? 'CONFLICT' : null;
    if (value === 'OTHER' || FAMILY[value] !== family) return 'OTHER';
    if (inFamily.includes(value)) return value;
    if (inFamily.length) return 'CONFLICT';
    return MAINNETS.has(value) ? null : value;
  };
  // BUILD-FLOFI-UX-FIX-003: the public product never offers the engineering test-network pair (Base Sepolia → Arbitrum Sepolia).
  const pairs = (publicScope() ? [ROUTER_NETWORK_OPTIONS.mainnet] : [ROUTER_NETWORK_OPTIONS.testnet, ROUTER_NETWORK_OPTIONS.mainnet])
    .map(option => `${option.sourceLabel} → ${option.destinationLabel}`);
  let source = side(a.sourceNetwork, 'base'), destination = side(a.destinationNetwork, 'arbitrum');
  if (source === 'OTHER' || destination === 'OTHER') refuse(g.policy.catalog ? m.routerRoutesAll(routeLabels()) : m.routerRoutes);
  if (source === 'CONFLICT' || destination === 'CONFLICT') ask(['sourceNetwork', 'destinationNetwork'], m.whichRoute, pairs);
  // An unnamed side is asked among every mainnet the bridge serves (not only the Router's Base → Arbitrum One pair); the certified Router still
  // authors Base → Arbitrum One USDC once both sides are named.
  if (publicScope() && g.policy.catalog && (source === null || destination === null)) {
    // A side the user did name (read from their words even when the model left it out) is kept: only the unnamed side is asked.
    const named = (value: typeof source): value is Network => value !== null && value !== 'OTHER' && value !== 'CONFLICT';
    return planUniversalBridge({ ...a, ...named(source) ? { sourceNetwork: source } : {}, ...named(destination) ? { destinationNetwork: destination } : {} }, g);
  }
  // V1: a test-network pair may complete itself; a mainnet side never implies the other one. V2 asks instead.
  if (g.policy.networkDefaults && source === null && destination === 'ARBITRUM_SEPOLIA') { source = 'BASE_SEPOLIA'; notes.push(m.routerSourceNote); }
  if (g.policy.networkDefaults && destination === null && source === 'BASE_SEPOLIA') { destination = 'ARBITRUM_SEPOLIA'; notes.push(m.routerDestinationNote); }
  const missing: CopilotMissingField[] = [...(a.amount === null ? ['amount' as const] : []), ...(a.asset === null ? ['asset' as const] : []),
    ...(source === null ? ['sourceNetwork' as const] : []), ...(destination === null ? ['destinationNetwork' as const] : [])];
  deferRelativeAmount(missing, g);
  // Only the counterpart that forms a supported pair is offered.
  if (missing.length) ask(missing, stillNeeds(m, missing, 'bridge'), source === null && destination === null ? pairs
    : source === null ? [destination === 'ARBITRUM_SEPOLIA' ? 'Base Sepolia' : 'Base'] : destination === null ? [source === 'BASE_SEPOLIA' ? 'Arbitrum Sepolia' : 'Arbitrum One'] : []);
  const src = source as Network, dst = destination as Network;
  const network = src === 'BASE' && dst === 'ARBITRUM' ? 'mainnet' : src === 'BASE_SEPOLIA' && dst === 'ARBITRUM_SEPOLIA' ? 'testnet' : null;
  if (!network) return ask(['sourceNetwork', 'destinationNetwork'], m.routerMixed, pairs);
  if (network === 'mainnet' && (!named.includes('BASE') || !named.includes('ARBITRUM') || testWording(g))) ask(['sourceNetwork', 'destinationNetwork'], m.routerRealFunds, pairs);
  if (network === 'testnet' && !named.includes(src) && !named.includes(dst)) ask(['sourceNetwork', 'destinationNetwork'], m.whichRoute, pairs);
  const asset = g.policy.catalog && network === 'mainnet' ? catalogToken(a.asset, src, g, 'bridge', 'asset', 'ANY', notes).asset.symbol : needAsset(a.asset, g, 'bridge', 'asset');
  if (asset !== ROUTER_NETWORK_OPTIONS[network].pair.source.symbol) return g.policy.catalog && network === 'mainnet' ? planUniversalBridge(a, g) : refuse(m.routerUsdcOnly);
  const amount = amountOf(a.amount, g, 'bridge');
  const profile = ROUTER_NETWORK_OPTIONS[network].profile;
  const slippage = slippageOf(a.slippageBps, ROUTER_DEFAULT_SLIPPAGE, g, notes, profile.maximumSlippageBps);
  const routingNamed = reallyCarried(g, 'routing');
  if ((a.routing === 'LIFI' || a.routing === 'ACROSS') && !routingNamed && !providerSaid(g, a.routing)) ask([], m.whichRouting, m.routingOptions);
  const routing = a.routing === 'LIFI' ? 'LI.FI' : a.routing === 'ACROSS' ? 'Across' : 'auto';
  if (routing === 'auto') notes.push(m.autoRoutingNote);
  const recipient = addressOf(a.recipient, g, 'recipient');
  if (!recipient) notes.push(m.connectedRecipientNote);
  if (network === 'mainnet') notes.push(m.mainnetFundsNote);
  return { sentence: `bridge ${amount} USDC from ${src === 'BASE' ? 'Base' : 'Base Sepolia'} to ${dst === 'ARBITRUM' ? 'Arbitrum' : 'Arbitrum Sepolia'}` +
    `${recipient ? ' to ' + recipient : ''} via ${routing} slippage ${slippage} bps`, expect: 'ADD_ROUTER_BRIDGE', notes };
}

/**
 * BUILD-BASE-001: a transfer on a catalog network (real funds): native ETH or a catalog token, to the connected owner or a typed address.
 * The network must be named; the sentence is the exact grammar's (`transfer 0.01 ETH on Base to 0x…`).
 */
/** UX-001: the user names the connected owner as the destination, in the request or as the answer to "Which wallet should I send it to?". */
/** "To me" / "para minha carteira": the connected owner wallet (also read by the conversation: a saved name never replaces it). */
export const SELF_RECIPIENT = /\b(?:to|into)\s+(?:me|myself|my(?:\s+own)?(?:\s+connected)?\s+wallet)\b|\b(?:para|pra)\s+(?:mim(?:\s+mesm[oa])?|(?:a\s+)?minha(?:\s+própria)?\s+carteira)(?![\p{L}\p{N}])/iu;
const SELF_ANSWER = /^(?:(?:to\s+)?(?:me|myself|my(?:\s+own)?(?:\s+connected)?\s+wallet)|(?:para\s+)?(?:mim(?:\s+mesm[oa])?|(?:a\s+)?minha(?:\s+própria)?\s+carteira))[.!]?$/iu;
function planTransfer(input: CopilotTransferAction, g: Grounding): Plan {
  const m = copyOf(g), notes: string[] = [];
  // Review (workflow): a number the user wrote only as a percentage ("send 100% of my USDC") is never the Send's amount, whatever the model reported:
  // the amount stays unstated, so FloFi asks it last and the balance shortcut answers it from a fresh read the owner picks.
  const a: CopilotTransferAction = input.amount !== null && !(g.settled ?? g.carried).has('amount') && percentOnlyAmount(g.text, input.amount) ? { ...input, amount: null } : input;
  if (!g.policy.catalog) return refuse(m.cannotAuthor);
  const TRANSFER_COPILOT_NETWORKS = actionNetworks('transfer', g);
  const named = namedNetworks(g);
  // UX-001: the destination is a required slot. It is a typed address, or the connected owner only when the user says so ("to me",
  // "to my own wallet", "para mim"); otherwise Flofi asks — it never defaults a Send to the connected wallet.
  const self = a.recipient === null && (typedTurn(g) ? g.typed?.recipientRef === 'SELF' : SELF_RECIPIENT.test(g.text) || SELF_ANSWER.test((g.latest ?? '').trim()));
  const missing: CopilotMissingField[] = [...(a.amount === null ? ['amount' as const] : []), ...(a.asset === null ? ['asset' as const] : []),
    ...(a.network === null && (typedTurn(g) || !TRANSFER_COPILOT_NETWORKS.some(n => named.includes(n))) ? ['network' as const] : [])];
  // Chat "Send all USDC" (Build 005): a whole-balance amount waits for the destination too, so the amount question (answered from a fresh balance
  // read of that network's wallet) comes last; before, answering only the network asked for the amount again.
  // The destination counts while it is not yet checked against the network (absent, or typed but still to be validated).
  deferRelativeAmount(missing, g, self ? 0 : 1);
  const relative = a.amount === null && !missing.includes('amount');
  // One combined question when other slots are missing too; a lone missing destination is asked once the asset and network resolve.
  if (missing.length) ask(a.recipient === null && !self ? [...missing, 'recipient'] : missing, stillNeeds(m, a.recipient === null && !self ? [...missing, 'recipient'] : missing, 'transfer'),
    missing.length === 1 && missing[0] === 'network' ? labels(TRANSFER_COPILOT_NETWORKS.filter(id => !etherAway(id, a.asset))) : []);
  const network = resolveNetwork(a.network, TRANSFER_COPILOT_NETWORKS, g, 'transfer', notes, [a.asset]), label = COPILOT_NETWORK_LABEL[network];
  if (network === 'SOLANA' || network === 'SOLANA_DEVNET') {
    const profile = solanaTransferProfileFor(network === 'SOLANA' ? 'Solana' : 'Solana Devnet');
    const token = a.asset && solanaTransferAsset(profile, a.asset);
    if (!token) return refuse(m.tokenUnsupported(m.tokenSubject.transfer));
    if (!g.carried.has('asset') && !symbolNamed(g.text, a.asset!)) return ask(['asset'], m.tokenNotFound(a.asset!));
    // A whole-balance Send settles its Solana destination before its amount (the amount is then read from that wallet's balance).
    const recipientCheck = () => checkRecipient(label, addressOf(a.recipient, g, 'recipient', m.sendRecipientNotFound));
    const early = relative ? recipientCheck() : null;
    if (early && !early.ok) return ask(['recipient'], early.code === 'TRANSFER_RECIPIENT_REQUIRED' ? m.sendRecipientQuestionOn(label) : m.sendRecipientInvalid(label));
    const amount = amountOf(a.amount, g, 'transfer');
    const check = early ?? recipientCheck();
    if (!check.ok) return ask(['recipient'], check.code === 'TRANSFER_RECIPIENT_REQUIRED' ? m.sendRecipientQuestionOn(label) : m.sendRecipientInvalid(label));
    return { sentence: `send ${amount} ${token.symbol} to ${check.recipient} on ${label}`, expect: 'ADD_RH_TRANSFER', notes };
  }
  if (network === 'ETHEREUM_SEPOLIA' || network === 'ROBINHOOD_TESTNET') {
    const asset = needAsset(a.asset, g, 'transfer', 'asset');
    if (asset.toUpperCase() !== 'ETH' || a.recipient !== null) return refuse(m.cannotAuthor);
    if (!self) return ask(['recipient'], m.sendRecipientQuestion);
    const amount = amountOf(a.amount, g, 'transfer');
    notes.push(m.connectedRecipientNote);
    return { sentence: `transfer ${amount} ETH on ${label}`, expect: 'ADD_RH_TRANSFER', notes };
  }
  const token = catalogToken(a.asset, network, g, 'transfer', 'asset', 'ANY', notes).asset;
  // The Canvas "To" field's own network-aware check: the same canonical recipient whichever surface authored it. A whole-balance Send settles
  // it before its amount (Build 005), as on Solana.
  const recipientCheck = () => {
    const typed = self ? null : addressOf(a.recipient, g, 'recipient', m.sendRecipientNotFound, { address: (token as { readonly address?: string | null }).address ?? null });
    return self ? { ok: true as const, recipient: 'CONNECTED_OWNER' } : checkRecipient(label, typed === null ? null : typedAddress(g.addressText ?? g.text, typed));
  };
  const early = relative ? recipientCheck() : null;
  const amount = early && !early.ok ? '' : amountOf(a.amount, g, 'transfer');
  const check = early ?? recipientCheck();
  if (!check.ok) return check.code === 'TRANSFER_RECIPIENT_REQUIRED' ? ask(['recipient'], m.sendRecipientQuestionOn(label))
    : check.code === 'TRANSFER_RECIPIENT_INVALID' ? ask(['recipient'], m.sendRecipientInvalid(label)) : refuse(m.cannotAuthor);
  if (check.recipient === 'CONNECTED_OWNER') notes.push(m.connectedRecipientNote);
  notes.push(m.catalogFundsNote(label));
  return { sentence: `transfer ${amount} ${token.symbol} on ${label}${check.recipient === 'CONNECTED_OWNER' ? '' : ' to ' + check.recipient}`, expect: 'ADD_RH_TRANSFER', notes };
}

const LENDING_SUBJECT = { SUPPLY: 'supply', BORROW: 'borrow', REPAY: 'repay', WITHDRAW: 'withdraw' } as const;
/** BUILD-BASE-001: the Aave networks of an asset, from the shared capability truth (V1: no catalog, hence no real-funds, network). */
function lendingNetworks(asset: CopilotAsset | null, g: Grounding): Network[] {
  // A market lists many reserves (BUILD AAVE-V3-EXPANSION-001): each network once, in offer order.
  return [...new Set(lendingOffers().filter(offer => (asset === null || offer.asset === asset) && offer.network.copilot !== null && actionNetworks('supply', g).includes(offer.network.copilot))
    .map(offer => offer.network.copilot as Network))];
}
/**
 * A reserve label written as a whole token: never as part of a longer label ("USDC" inside "USDC.e", "USDe" inside "PT-USDe-5FEB2026"). A dot
 * continues a label only when a letter or digit follows it, so a sentence-final period ("supply 10 GHO.") still names the reserve.
 */
const reserveLabelWritten = (text: string, label: string) => new RegExp(`(?<![A-Za-z0-9._-])${escapeRegExp(label)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`, 'i').test(text);
/** Other reserve labels of the same market that contain `asset` and that the user wrote in full (for example USDC.e when the model said USDC). */
function longerReservesWritten(asset: string, network: Network, g: Grounding): string[] {
  const wanted = asset.toLowerCase();
  return lendingReservesFor(COPILOT_NETWORK_LABEL[network]).map(reserve => reserve.symbol)
    .filter(label => label.toLowerCase() !== wanted && label.toLowerCase().includes(wanted) && reserveLabelWritten(g.text, label));
}
/** The Aave reserve of `network`'s market the user named by its label (grounded in their words or carried), or null. Identity, not symbol. */
function aaveReserveNamed(value: CopilotAsset | null, network: Network, g: Grounding): string | null {
  if (value === null || value === 'OTHER') return null;
  if (!g.carried.has('asset') && !reserveLabelWritten(g.text, value) && !(legacyAsset(value) && assetNamed(g.text, value))) return null;
  try { return lendingProfileFor(COPILOT_NETWORK_LABEL[network], value).symbol; } catch { return null; }
}
// ── BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend and Jupiter Lend on Solana ─────────────────────────────────────────────────────────────
const LENDING_ACTION: Readonly<Record<CopilotLendingAction['type'], SolanaLendingAction>> = { SUPPLY: 'supply', BORROW: 'borrow', REPAY: 'repay', WITHDRAW: 'withdraw' };
const INTENT_PROTOCOL: Readonly<Partial<Record<string, SolanaLendingProtocolId>>> = { KAMINO_LEND: 'kamino-lend', JUPITER_LEND: 'jupiter-lend' };
const EVM_NETWORK = (network: Network) => !networkOfCopilot(network as CopilotNetworkId).chain.startsWith('solana:');
/** A lending action is a Solana lending request when the person (or the model, for a protocol they named) points at Kamino Lend, Jupiter Lend or Solana. */
function solanaLendingRequest(a: CopilotLendingAction, g: Grounding): boolean {
  if (g.policy.catalog !== true) return false;
  // BUILD-FLOFI-AI-ORCHESTRATION-001: an agent types each step's protocol and network. "Aave on Base; my other funds are in Kamino" is Aave on Base, and in a
  // request of two lending steps each goes where it was typed.
  if (typedTurn(g)) return a.protocol !== null && a.protocol !== 'AAVE_V3' || a.network === 'SOLANA' || a.protocol === null && a.network === null && (g.lendingChoice?.protocol !== undefined || onSolanaByWords(a, g));
  const written = lendingProtocolsWritten(g.text), named = namedNetworks(g);
  // Aave named and no Solana protocol: the Aave planner, unless the step itself is on Solana — or Solana is the only network the words name, where
  // FloFi says Aave V3 is not on Solana ("Bridge 10 USDC from Solana to Base and supply 10 USDC on Aave" supplies on Aave).
  if (written.aave && !written.protocols.length && a.network !== 'SOLANA' && (a.network !== null || !named.includes('SOLANA') || named.some(network => network !== 'SOLANA'))) return false;
  // The request's other steps on Solana ("borrow USDC against my SOL and swap it on Solana"), or SOL named as the collateral ("against my SOL"). A
  // bridge's funds end on its destination, so a bridge is "on Solana" only when it delivers there.
  return written.protocols.length > 0 || a.network === 'SOLANA' || (a.network === null && namedNetworks(g).includes('SOLANA')) || g.lendingChoice?.protocol !== undefined
    || (a.protocol !== null && a.protocol !== 'AAVE_V3' && (reallyCarried(g, 'protocol') || protocolSaidEarlier(g, INTENT_PROTOCOL[a.protocol] ?? null))) || (a.network === null && (peerOnSolana(a, g) || SOL_COLLATERAL.test(g.text)));
}
const peerOnSolana = (a: CopilotLendingAction, g: Grounding): boolean => (g.peers ?? []).some(peer => peer !== a && (peer.type === 'BRIDGE' ? peer.destinationNetwork : peer.network) === 'SOLANA');
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a lending step an agent typed with no protocol and no network, where what the person wrote is on Solana all the same: another step there, the network itself (not only as
 * where a bridge starts), or SOL beside a loan of something else. Which of Solana's protocols is then asked, never answered with Aave.
 */
const onSolanaByWords = (a: CopilotLendingAction, g: Grounding): boolean => !lendingProtocolsWritten(g.text).aave && (peerOnSolana(a, g)
  || namedNetworks(g).includes('SOLANA') && !(g.peers ?? []).some(peer => peer.type === 'BRIDGE' && peer.sourceNetwork === 'SOLANA') || a.type === 'BORROW' && a.asset?.toUpperCase() !== 'SOL' && ASSET_MENTIONS.SOL.test(g.text));
const SOL_COLLATERAL = /(?<![\p{L}])(?:against|contra|com|using|usando)\s+(?:my\s+|meu\s+|minha\s+|o\s+)?SOL(?:\s+(?:collateral|colateral|como\s+garantia))?(?![\p{L}\p{N}])/iu;
const lendingText = (g: Grounding, en: string, ...values: readonly string[]) => lendingCopy(g.policy.language, en, ...values);
/** "Repay half", "withdraw everything": the two parts of a position a Solana lending step can be. Any other share is asked as an amount. */
function typedLendingForm(share: AgentStep['share'], action: SolanaLendingAction): 'HALF' | 'FULL' | null {
  if (!share || action !== 'repay' && action !== 'withdraw') return null;
  return share.kind === 'ALL' || share.kind === 'PERCENT' && canonicalDecimal(share.value) === '100' ? 'FULL'
    : share.kind === 'PERCENT' && canonicalDecimal(share.value) === '50' || share.kind === 'FRACTION' && share.value === '1/2' ? 'HALF' : null;
}
/** The lending positions FloFi read for the connected owner, or a read request / a question when they are needed and missing. */
function lendingPositions(g: Grounding, purpose: 'amount' | 'protocol') {
  const read = positionsFor(g.lending, g.solanaOwner ?? null);
  if (read && 'positions' in read) return read;
  // A chat channel knows no owner wallet: it never reads positions (they are in the Portfolio and in FloFi's web chat).
  if (!g.solanaOwner && g.lendingChat) return ask([purpose === 'amount' ? 'amount' : 'protocol'], purpose === 'amount'
    ? lendingText(g, 'This chat does not read your lending positions (see them in Portfolio → DeFi positions). Tell me the exact amount.')
    : lendingText(g, 'This chat does not read your lending positions (see them in Portfolio → DeFi positions). Which protocol: Kamino Lend or Jupiter Lend?'), purpose === 'protocol' ? lendingProtocolOptions(rolledOut(g)) : []);
  if (!g.solanaOwner) return ask([purpose === 'amount' ? 'amount' : 'protocol'], purpose === 'amount'
    ? lendingText(g, 'Connect your Solana wallet so FloFi can read your position, or tell me the exact amount.')
    : lendingText(g, 'Connect your Solana wallet so FloFi can read your positions, or name the protocol: Kamino Lend or Jupiter Lend.'), purpose === 'protocol' ? lendingProtocolOptions(rolledOut(g)) : []);
  if (!read && g.lendingReads) return ask([purpose === 'amount' ? 'amount' : 'protocol'], lendingText(g, 'Reading your Kamino Lend and Jupiter Lend positions…'), [], undefined,
    { code: 'COPILOT_LENDING_READ_REQUIRED', lendingRead: { kind: 'POSITIONS' } });
  return ask([purpose === 'amount' ? 'amount' : 'protocol'], purpose === 'amount'
    ? lendingText(g, 'FloFi could not read your lending position here. Tell me the exact amount.')
    : lendingText(g, 'FloFi could not read your lending positions here. Which protocol: Kamino Lend or Jupiter Lend?'), purpose === 'protocol' ? lendingProtocolOptions(rolledOut(g)) : []);
}
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the agent rollout names each protocol (strategy spelling `kamino`, `jupiter-lend`). */
const ROLLOUT_PROTOCOL: Readonly<Record<SolanaLendingProtocolId, string>> = { 'kamino-lend': 'kamino', 'jupiter-lend': 'jupiter-lend' };
/** Whether the agent rollout approves this protocol's lending on Solana (the Copilot never authors a protocol it has not approved). */
const rolloutAllows = (protocol: SolanaLendingProtocolId, g: Grounding, action: SolanaLendingAction = 'supply') =>
  agentRolloutAllows(action, 'solana', g.policy.agentRollout, ROLLOUT_PROTOCOL[protocol]);
const rolledOut = (g: Grounding, action: SolanaLendingAction = 'supply') => SOLANA_LENDING_PROTOCOL_IDS.filter(protocol => rolloutAllows(protocol, g, action));
const lendingProtocolOptions = (protocols: readonly SolanaLendingProtocolId[] = SOLANA_LENDING_PROTOCOL_IDS) => protocols.map(protocol => SOLANA_LENDING_PROTOCOL_LABELS[protocol]);
const askLending = (missing: CopilotAuthoringMissing[], question: string, choices: readonly { readonly label: string; readonly choice: LendingChoice }[], code: string): never =>
  ask(missing, question, choices.map(choice => choice.label), undefined, { code, lendingChoices: choices });
/**
 * One Supply / Borrow / Repay / Withdraw on Kamino Lend or Jupiter Lend: the protocol and the market only as the person wrote them (or chose them
 * with FloFi's buttons, or as their single existing position shows them); an amount only as written, or — for "all", "my debt", "half" — from the
 * verified position. The canonical sentence names the protocol, the registry market and Solana, and is re-read by the exact grammar.
 */
/**
 * "Repay half of my 100 USDC Kamino loan": the shared explicit-asset reading keeps everything after the amount ("USDC Kamino loan"). A lending asset
 * followed only by the request's own lending words is that asset; anything else is kept as written (and refused as not offered).
 */
const LENDING_ASSET_PHRASE = /^(SOL|USDC|USDT)(?:\s+(?:on|in|at|na|no|da|do|de|em)?\s*(?:kamino(?:\s+lend)?|klend|jupiter\s+lend|jup\s+lend|jlend|lending|loans?|debts?|borrow(?:ed|ing)?|deposits?|positions?|collateral|d[íi]vidas?|empr[ée]stimos?|dep[óo]sitos?|posi[çc](?:[ãa]o|[õo]es)|colateral|garantia))+$/iu;
const lendingAsset = (asset: CopilotLendingAction['asset']): CopilotLendingAction['asset'] => {
  const phrase = asset ? LENDING_ASSET_PHRASE.exec(asset.trim()) : null;
  return phrase ? phrase[1]!.toUpperCase() as CopilotLendingAction['asset'] : asset;
};
function planSolanaLending(written: CopilotLendingAction, g: Grounding): Plan {
  const a: CopilotLendingAction = { ...written, asset: lendingAsset(written.asset) };
  const m = copyOf(g), notes: string[] = [], action = LENDING_ACTION[a.type], latest = g.latest ?? g.text, choice = g.lendingChoice ?? {};
  if (a.beneficiary !== null) refuse(lendingText(g, 'On Solana the wallet that signs owns the lending position: FloFi takes no beneficiary for Kamino Lend or Jupiter Lend.'));
  if (testWording(g)) refuse(lendingText(g, 'Kamino Lend and Jupiter Lend run on Solana mainnet-beta only (real funds); FloFi offers no test network for them.'));
  const agent = typedTurn(g), named = agent ? mentionedNetworks(latest) : namedNetworks(g), evm = (g.requestNetworks && agent ? [] : named).filter(EVM_NETWORK);
  // A planned goal step is on Solana because the protocol the person named is (FloFi's provenance): their other network is where the funds start.
  if (evm.length && !named.includes('SOLANA') && !(a.network === 'SOLANA' && (agent ? reallyCarried(g, 'network') || (g.peers?.length ?? 0) > 1 : networkCarried(g, 'network', a.network)))) refuse(lendingText(g, 'Kamino Lend and Jupiter Lend are on Solana only. On {0}, FloFi lends through Aave V3.', COPILOT_NETWORK_LABEL[evm[0]!]));
  const words = agent ? { aave: a.protocol === 'AAVE_V3', protocols: [] as readonly SolanaLendingProtocolId[] }
    : lendingProtocolsWritten(latest).protocols.length ? lendingProtocolsWritten(latest) : lendingProtocolsWritten(g.text);
  if (words.aave && !words.protocols.length && !choice.protocol)
    refuse(lendingText(g, 'Aave V3 is not on Solana in FloFi. On Solana you can lend with Kamino Lend or Jupiter Lend; Aave V3 is on Ethereum, Base and Arbitrum One.'));
  // The agent rollout (owner approval per protocol): a protocol it has not approved is never authored here, named or not.
  const approved = rolledOut(g, action);
  const unapproved = [...choice.protocol ? [choice.protocol] : [], ...words.protocols].find(protocol => !approved.includes(protocol));
  if (unapproved) refuse(lendingText(g, '{0} is not offered in FloFi\'s chat yet. You can still use it from its card on the Canvas.', SOLANA_LENDING_PROTOCOL_LABELS[unapproved]),
    'AGENT_ROLLOUT_NOT_APPROVED');
  if (!approved.length) refuse(lendingText(g, 'Kamino Lend and Jupiter Lend are not offered in FloFi\'s chat yet. You can still use them from their cards on the Canvas.'), 'AGENT_ROLLOUT_NOT_APPROVED');
  // The protocol: the person's own words (their latest words first), their button, or a protocol FloFi carried — never the model's guess.
  const reported = a.protocol ? INTENT_PROTOCOL[a.protocol] ?? null : null;
  let protocols: readonly SolanaLendingProtocolId[] = choice.protocol ? [choice.protocol] : words.protocols.length ? words.protocols
    : reported && (reallyCarried(g, 'protocol') || protocolSaidEarlier(g, reported)) && approved.includes(reported) ? [reported] : [];
  if (!choice.protocol && !words.protocols.length && reported && !reallyCarried(g, 'protocol') && protocols.length === 1 && !(agent ? protocolsSpelled(g.text) : lendingProtocolsWritten(g.text)).protocols.includes(reported))
    notes.push(lendingText(g, agent && !protocolsSpelled(g.addressText ?? '').protocols.includes(reported) ? '{0} is the protocol offered in the message before yours.' : '{0} is the protocol you named earlier in this conversation.', SOLANA_LENDING_PROTOCOL_LABELS[reported]));
  const marketWords = lendingMarketWords(`${g.text}
${latest}`);
  // "Repay half of my 100 USDC loan": "half" / "all" and a written amount are two answers; FloFi asks which one is meant (never picks one).
  const typedForm = agent && a.amount === null ? typedLendingForm(g.typed?.share, action) : null;
  const explicitForm = agent ? null : lendingAmountFormWritten(latest, action), writtenAmount = a.amount !== null && !reallyCarried(g, 'amount') && groundedAmount(g.text, a.amount);
  if (explicitForm && writtenAmount && choice.form === undefined) {
    // The asset shown with the amount: the lending asset the person wrote (SOL, USDC or USDT), never a phrase the model returned as an asset.
    const writtenAsset = (a.asset ? lendingAssetsWritten(a.asset).find(symbol => symbol === a.asset!.toUpperCase()) : undefined) ?? lendingAssetsWritten(latest)[0];
    const shown = `${canonicalDecimal(a.amount!)}${writtenAsset ? ` ${writtenAsset}` : ''}`;
    askLending(['amount'], explicitForm === 'HALF' ? lendingText(g, 'You wrote half and also an amount ({0}). Which one should this {1} use?', shown, action)
      : lendingText(g, 'You wrote all and also an amount ({0}). Which one should this {1} use?', shown, action),
    [{ label: explicitForm === 'HALF' ? lendingText(g, 'Half of what FloFi reads in the position') : lendingText(g, 'All of what FloFi reads in the position'), choice: { form: explicitForm } },
      { label: lendingText(g, 'Exact amount: {0}', shown), choice: { form: 'EXACT' } }], 'COPILOT_LENDING_AMOUNT_FORM_REQUIRED');
  }
  const form = choice.form === 'EXACT' ? null : choice.form ?? (agent ? typedForm : a.amount !== null && (reallyCarried(g, 'amount') || groundedAmount(g.text, a.amount)) ? null
    : lendingAmountForm(latest, action) ?? lendingAmountForm(g.text, action));
  if (protocols.length > 1) askLending(['protocol'], lendingText(g, 'You named Kamino Lend and Jupiter Lend. Which one should this {0} use? FloFi does not choose for you.', action),
    protocols.map(protocol => ({ label: SOLANA_LENDING_PROTOCOL_LABELS[protocol], choice: { protocol } })), 'COPILOT_LENDING_PROTOCOL_REQUIRED');
  // A market FloFi's button settled fixes its asset (FloFi's provenance); otherwise the asset the person wrote (or FloFi carried). An edit or repeat
  // whose latest words name another lending asset ("make it USDT") plans that asset from the words, never the carried one.
  const chosenAsset = choice.marketId ? solanaLendingMarketOption(choice.marketId, action)?.asset.symbol ?? null : null;
  const latestAssets = lendingAssetsWritten(latest);
  const carriedOther = !agent && !chosenAsset && reallyCarried(g, 'asset') && a.asset !== null && latestAssets.length > 0 && !latestAssets.includes(a.asset.toUpperCase() as never);
  if (carriedOther && latestAssets.length > 1) ask(['asset'], lendingText(g, 'Which asset should this {0} use: {1}?', action, latestAssets.join(', ')), latestAssets);
  // Agent turn: an asset the model typed never replaces a lending asset the user wrote in this request; FloFi asks which one.
  const requestAssets = agent && g.requestNetworks ? [] : lendingAssetsWritten(agent ? latest : g.text);
  if (!chosenAsset && g.settled && !reallyCarried(g, 'asset') && a.asset !== null && a.asset !== 'OTHER' && requestAssets.length > 0 && !requestAssets.includes(a.asset.toUpperCase() as never)) {
    const options = [...new Set([...requestAssets, ...['SOL', 'USDC', 'USDT'].includes(a.asset.toUpperCase()) ? [a.asset.toUpperCase()] : []])];
    ask(['asset'], lendingText(g, 'Which asset should this {0} use: {1}?', action, options.join(', ')), options);
  }
  const assetWritten = chosenAsset ?? (carriedOther ? latestAssets[0]! : a.asset !== null && a.asset !== 'OTHER' && (g.carried.has('asset') || lendingAssetsWritten(g.text).includes(a.asset.toUpperCase() as never) || assetNamed(g.text, a.asset))
    ? a.asset.toUpperCase() : null);
  if (!chosenAsset && !carriedOther && a.asset !== null && a.asset !== 'OTHER' && !['SOL', 'USDC', 'USDT'].includes(a.asset.toUpperCase()) && (g.carried.has('asset') || assetNamed(g.text, a.asset) || symbolNamed(g.text, a.asset)))
    refuse(lendingText(g, '{0} is not offered for Kamino Lend or Jupiter Lend in FloFi. On Solana they lend SOL, USDC and USDT.', assetLabel(a.asset, 'SOLANA')));
  // "Borrow USDC against my SOL": with no protocol named, the person's existing SOL collateral position decides, only when there is exactly one.
  let holding: LendingHolding | null = null, position: string | null = choice.position ?? null, marketId: string | null = choice.marketId ?? null;
  if (!protocols.length && action === 'borrow' && marketWords.collateral || !protocols.length && action === 'borrow' && /(?<![\p{L}])(?:against|contra|com\s+(?:meu|minha))\s+(?:my\s+|meu\s+|minha\s+|o\s+)?SOL\b/iu.test(g.text)) {
    const read = lendingPositions(g, 'protocol'), debt = assetWritten ?? 'USDC', found = solCollateralPositions(read, debt).filter(item => approved.includes(item.protocol));
    if (found.length === 1) {
      protocols = [found[0]!.protocol]; marketId = found[0]!.marketId; position = found[0]!.position;
      notes.push(lendingText(g, 'Using your existing SOL collateral position: {0} ({1}), the only one FloFi found.', found[0]!.label, SOLANA_LENDING_PROTOCOL_LABELS[found[0]!.protocol]));
    } else if (found.length > 1) askLending(['protocol'], lendingText(g, 'You have SOL collateral on more than one position. Which one should this borrow use?'),
      found.map(item => ({ label: `${item.label} (${SOLANA_LENDING_PROTOCOL_LABELS[item.protocol]})`, choice: { protocol: item.protocol, marketId: item.marketId, position: item.position } })),
      'COPILOT_LENDING_POSITION_REQUIRED');
  }
  // "Repay my loan" / "withdraw all": the person's own positions decide the protocol only when exactly one holds what they asked for.
  if (!protocols.length && form && (action === 'repay' || action === 'withdraw')) {
    const read = lendingPositions(g, 'protocol'), held = withdrawable(lendingHoldings(read, action, undefined, assetWritten ?? undefined), action, marketWords, g)
      .filter(item => approved.includes(item.protocol));
    const owners = [...new Set(held.map(item => item.protocol))];
    if (owners.length === 1) protocols = owners;
    else if (!held.length) refuse(action === 'repay' ? lendingText(g, 'FloFi found no Kamino Lend or Jupiter Lend debt to repay in your connected Solana wallet.')
      : lendingText(g, 'FloFi found no Kamino Lend or Jupiter Lend deposit to withdraw in your connected Solana wallet.'));
  }
  if (!protocols.length) {
    const offering = approved.filter(protocol => assetWritten === null || solanaLendingSymbols(protocol, action).includes(assetWritten));
    askLending(['protocol'], lendingText(g, 'Which lending protocol on Solana: Kamino Lend or Jupiter Lend? FloFi does not choose for you; ask me to compare their rates first if you like.'),
      offering.map(protocol => ({ label: SOLANA_LENDING_PROTOCOL_LABELS[protocol], choice: { protocol } })), 'COPILOT_LENDING_PROTOCOL_REQUIRED');
  }
  const protocol = protocols[0]!, label = SOLANA_LENDING_PROTOCOL_LABELS[protocol], offered = solanaLendingSymbols(protocol, action);
  if (assetWritten && !offered.includes(assetWritten))
    refuse(lendingText(g, '{0} does not {1} {2} in FloFi. It offers {3} for this; Kamino Lend lends SOL, USDC and USDT.', label, action, assetWritten, offered.join(', ')));
  // The amount: as written; or the person's "half" / "all" read from the verified position (never estimated).
  if (form && (action === 'repay' || action === 'withdraw')) {
    const read = lendingPositions(g, 'amount');
    let held = withdrawable(lendingHoldings(read, action, protocol, assetWritten ?? undefined), action, marketWords, g);
    if (marketId) held = held.filter(item => item.marketId === marketId && (!position || item.position === position));
    else if (marketWords.id || marketWords.earn || marketWords.vault) held = held.filter(item => marketMatches(solanaLendingMarketOption(item.marketId, action)!, marketWords));
    if (choice.holding !== undefined && held[choice.holding]) held = [held[choice.holding]!];
    if (!held.length) refuse(action === 'repay' ? lendingText(g, 'FloFi found no {0} debt to repay in your connected Solana wallet.', label)
      : lendingText(g, 'FloFi found no {0} deposit to withdraw in your connected Solana wallet.', label));
    if (held.length > 1) askLending(['amount'], action === 'repay' ? lendingText(g, 'You have more than one {0} debt. Which one?', label) : lendingText(g, 'You have more than one {0} deposit. Which one?', label),
      held.map((item, index) => ({ label: holdingOption(item, action, g.policy.language), choice: { protocol, marketId: item.marketId, position: item.position, holding: index } })),
      'COPILOT_LENDING_POSITION_REQUIRED');
    holding = held[0]!; marketId = holding.marketId; position = holding.position;
  }
  const asset = holding?.symbol ?? assetWritten;
  if (!asset) ask(['asset'], lendingText(g, 'Which asset should this {0} on {1} use?', action, label), offered);
  // The market: the person's id, vault or Earn words, their button, a held position, or the protocol's only market for this asset.
  const found = marketId ? solanaLendingMarketOption(marketId, action) : lendingMarket(protocol, action, asset!, marketWords, g);
  const option = found && found.protocol === protocol && found.asset.symbol === asset ? found : refuse(lendingText(g, 'That market does not {0} {1} on {2}.', action, asset!, label));
  if (marketWords.collateral && action === 'supply' && !option.collateralEligible)
    refuse(lendingText(g, 'A Jupiter Lend Earn deposit is never collateral. To borrow against SOL on Jupiter Lend, supply it to a Borrow vault (SOL/USDC or SOL/USDT).'));
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: an edit of a "repay all" / "withdraw all" step keeps it whole — its new amount is the new ceiling (repay)
  // or expected amount (withdraw) — unless the person explicitly asks for an exact amount; "half" / "all" again are read from the position as above.
  const keptFull = choice.mode === 'FULL' && (action === 'repay' || action === 'withdraw') && !holding && !form && !lendingExactWritten(latest);
  let amount: string;
  try {
    amount = holding ? holdingAmount(holding, action as 'repay' | 'withdraw', form!) : a.amount === null
      // The choice FloFi made from the owner's single position is said with the question, so it is never silent.
      ? ask(['amount'], [...notes, lendingText(g, 'How much {0} should this {1} on {2} use?', asset!, action, label)].join(' ')) : amountOf(a.amount, g, LENDING_SUBJECT[a.type]);
  } catch (cause) {
    // Half of a position too small to split is said as itself (never a generic conversion failure).
    if (cause instanceof Error && cause.message === 'SOLANA_LENDING_AMOUNT_TOO_SMALL') reject(cause.message, solanaLendingCodeText(cause.message, g.policy.language)!, ['amount']);
    throw cause;
  }
  notes.push(m.catalogFundsNote('Solana'), lendingText(g, '{0} on Solana: {1}.', label, option.label));
  if (holding && form === 'FULL') notes.push(action === 'repay'
    ? lendingText(g, 'Repay all: FloFi read a debt of {0} {1}; you authorize at most {2} {1} (room for interest until it lands). Whether any debt is left is reported after it lands.',
      readerAmount(g, formatTokenAmount(holding.amount, holding.decimals)), holding.symbol, readerAmount(g, amount, 'up'))
    : lendingText(g, 'Withdraw all: expected {0} {1}, your whole deposit as read; it runs only when the position has no debt.', readerAmount(g, amount), holding.symbol));
  if (keptFull) notes.push(action === 'repay'
    ? lendingText(g, 'Still repay all: you authorize at most {0} {1}. Whether any debt is left is reported after it lands. Say "exactly" for an exact amount instead.', readerAmount(g, amount, 'up'), asset!)
    : lendingText(g, 'Still withdraw all: expected {0} {1}; it runs only when the position has no debt. Say "exactly" for an exact amount instead.', readerAmount(g, amount), asset!));
  if (keptFull && action === 'repay') notes.push(...ceilingWarning(g, protocol, option.marketId, position, amount));
  if (holding && form === 'HALF') notes.push(lendingText(g, 'Half of the {0} {1} FloFi read, rounded down: {2} {1}.', readerAmount(g, formatTokenAmount(holding.amount, holding.decimals)), holding.symbol,
    // What will be repaid is never said to be less than it is.
    displayTokenAmount(amount, { rounding: action === 'repay' ? 'up' : 'down', language: g.policy.language === 'PT' ? 'PT' : 'EN' })?.text ?? amount));
  if (option.product === 'JUPITER_EARN' && action === 'supply') notes.push(lendingText(g, 'A Jupiter Lend Earn deposit earns yield and is never collateral for a loan.'));
  if (option.product !== 'JUPITER_EARN' && !position)
    notes.push(lendingText(g, 'Position: your connected Solana wallet\'s single position in this market, bound at Review.'));
  return { sentence: solanaLendingSentence({ protocol, action, marketId: option.marketId, amount, ...form === 'FULL' && holding || keptFull ? { mode: 'FULL' as const } : {},
    ...position ? { position } : {} }), expect: 'ADD_CRYPTO_ACTION', notes, ...holding ? { derived: amount } : {} };
}
/**
 * "Withdraw my collateral": only deposits that back a loan (a Kamino Lend obligation deposit, a Jupiter Lend Borrow vault's collateral — never an Earn
 * deposit); after a repay planned in the same request, the deposits of the position that repay pays first.
 */
function withdrawable(held: readonly LendingHolding[], action: SolanaLendingAction, words: ReturnType<typeof lendingMarketWords>, g: Grounding): readonly LendingHolding[] {
  if (action !== 'withdraw' || !words.collateral) return held;
  const collateral = held.filter(item => solanaLendingMarketOption(item.marketId, 'withdraw')?.collateralEligible === true);
  const repaid = (g.lendingSteps ?? []).filter(step => step.action === 'repay' && step.position !== null).map(step => step.position);
  const same = collateral.filter(item => item.position !== null && repaid.includes(item.position));
  return same.length ? same : collateral;
}
/**
 * The owner decision of 2026-11-29 (FULL edit): a "repay all" ceiling below what the protocol needs for the debt FloFi read is said in the chat (Review
 * still refuses it), with FloFi's own proposed ceiling. Nothing is said without a position read.
 */
function ceilingWarning(g: Grounding, protocol: SolanaLendingProtocolId, marketId: string, position: string | null, amount: string): readonly string[] {
  const read = positionsFor(g.lending, g.solanaOwner ?? null);
  if (!read || !('positions' in read)) return [];
  const debt = lendingHoldings(read, 'repay', protocol).find(item => item.marketId === marketId && (!position || item.position === position));
  if (!debt) return [];
  const raw = rawUnits(amount, debt.decimals), minimum = lendingFullRepayMinimum(protocol, BigInt(debt.amount));
  if (raw === null || raw >= minimum) return [];
  return [lendingText(g, 'This ceiling is below what a repay all needs: FloFi read a debt of {0} {1}, which needs at least {2} {1} (the debt plus room for interest). Review refuses a lower ceiling; FloFi proposes {3} {1}.',
    readerAmount(g, formatTokenAmount(debt.amount, debt.decimals)), debt.symbol, readerAmount(g, formatTokenAmount(minimum.toString(), debt.decimals), 'up'), readerAmount(g, holdingAmount(debt, 'repay', 'FULL'), 'up'))];
}
/** A canonical decimal amount in raw units of `decimals`, or null when it has more decimals or is not a decimal. */
function rawUnits(amount: string, decimals: number): bigint | null {
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(amount);
  if (!match || (match[2]?.length ?? 0) > decimals) return null;
  return BigInt(match[1]!) * 10n ** BigInt(decimals) + BigInt((match[2] ?? '').padEnd(decimals, '0') || '0');
}
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: whether a Solana lending step's own protocol and market still hold for an edit or repeat — the latest words
 * name no other protocol (`protocol`), and no other asset or market (`market`: its market, position and "all" too).
 */
export function lendingWordsKeep(latest: string, step: { readonly protocol: SolanaLendingProtocolId; readonly marketId: string; readonly action: SolanaLendingAction;
  readonly symbol: string }): { readonly protocol: boolean; readonly market: boolean } {
  const protocols = lendingProtocolsWritten(latest).protocols;
  if (protocols.length > 0 && !(protocols.length === 1 && protocols[0] === step.protocol)) return { protocol: false, market: false };
  const assets = lendingAssetsWritten(latest), words = lendingMarketWords(latest), option = solanaLendingMarketOption(step.marketId, step.action);
  const otherAsset = assets.length > 0 && !assets.includes(step.symbol as never);
  const otherMarket = (words.id !== null || words.earn || words.vault || words.debt !== null || words.vaultNumber !== null) && (!option || !marketMatches(option, words));
  return { protocol: true, market: !otherAsset && !otherMarket };
}
/** Whether a market is what the person's market words say (a registry id, Earn, a vault and its debt or number). */
function marketMatches(option: SolanaLendingMarketOption, words: ReturnType<typeof lendingMarketWords>): boolean {
  if (words.id) return option.marketId === words.id;
  if (words.earn && option.product !== 'JUPITER_EARN') return false;
  if ((words.vault || words.debt || words.vaultNumber) && option.product !== 'JUPITER_VAULT') return false;
  if (words.debt && option.debt?.symbol !== words.debt) return false;
  if (words.vaultNumber && option.marketId !== `jupiter-lend-vault-${words.vaultNumber}`) return false;
  return true;
}
/** The registry market for an asset: the person's words narrow the protocol's markets; several left is a question (with each market's button). */
function lendingMarket(protocol: SolanaLendingProtocolId, action: SolanaLendingAction, asset: string, words: ReturnType<typeof lendingMarketWords>, g: Grounding): SolanaLendingMarketOption {
  const all = solanaLendingMarketOptions(protocol, action).filter(option => option.asset.symbol === asset);
  // A registry id the person wrote is checked by the caller (its protocol and asset must be the request's): never replaced by another market.
  if (words.id) return solanaLendingMarketOption(words.id, action) ?? refuse(lendingText(g, 'That market does not {0} {1} on {2}.', action, asset, SOLANA_LENDING_PROTOCOL_LABELS[protocol]));
  let options = all.filter(option => marketMatches(option, words));
  // "Deposit SOL as collateral and borrow USDC on Jupiter Lend": the vault whose debt the request's own borrow (or repay) names.
  if (options.length > 1 && (words.collateral || action === 'supply' || action === 'withdraw')) {
    const debts = (g.peers ?? []).flatMap(peer => (peer.type === 'BORROW' || peer.type === 'REPAY') && peer.asset ? [peer.asset.toUpperCase()] : []);
    const vaults = options.filter(option => option.product === 'JUPITER_VAULT' && debts.includes(option.debt?.symbol ?? ''));
    if (vaults.length === 1) options = vaults;
    else if (words.collateral) options = options.filter(option => option.collateralEligible);
  }
  if (options.length === 1) return options[0]!;
  if (!options.length) return refuse(words.earn && action !== 'supply' && action !== 'withdraw'
    ? lendingText(g, 'Jupiter Lend Earn only takes deposits and withdrawals; borrowing on Jupiter Lend uses a Borrow vault (SOL/USDC or SOL/USDT).')
    : lendingText(g, 'That market does not {0} {1} on {2}.', action, asset, SOLANA_LENDING_PROTOCOL_LABELS[protocol]));
  return askLending(['asset'], lendingText(g, '{0} has more than one market for {1} {2}. Which one? (A Jupiter Lend Earn deposit is never collateral.)', SOLANA_LENDING_PROTOCOL_LABELS[protocol], action, asset),
    options.map(option => ({ label: option.label, choice: { protocol, marketId: option.marketId } })), 'COPILOT_LENDING_MARKET_REQUIRED');
}
function planLending(a: CopilotLendingAction, g: Grounding, wallet: string | null): Plan {
  if (solanaLendingRequest(a, g)) return planSolanaLending(a, g);
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: words that name Kamino Lend or Jupiter Lend never become an Aave step (and nothing names Compound & co.).
  // Of an agent's steps, only the message they answer counts, only when Aave is not named beside them, and only for a protocol that no step of the request was typed with.
  const latestNames = lendingProtocolsWritten(g.latest ?? g.text), left = latestNames.protocols.filter(protocol => !(g.peers ?? []).some(peer => 'protocol' in peer && peer.protocol && INTENT_PROTOCOL[peer.protocol] === protocol));
  if (typedTurn(g) ? left.length && !latestNames.aave && !reallyCarried(g, 'protocol') : lendingProtocolsWritten(g.text).protocols.length) refuse(lendingCopy(g.policy.language, 'Kamino Lend and Jupiter Lend are on Solana only; on Ethereum, Base and Arbitrum One FloFi lends through Aave V3.'));
  const m = copyOf(g), notes: string[] = [], subject = LENDING_SUBJECT[a.type];
  // All or half of a debt or a deposit nobody placed is of the protocol that holds it, which decides what can be done with it: where, before how much.
  if (g.placeReads && (a.type === 'REPAY' || a.type === 'WITHDRAW') && g.typed?.share && a.amount === null && a.network === null && a.protocol === null && a.asset !== null && a.asset !== 'OTHER')
    ask(['network'], stillNeeds(m, ['network'], LENDING_SUBJECT[a.type]), labels([...lendingNetworks(lendingOffers().find(offer => offer.asset.toLowerCase() === a.asset!.toLowerCase())?.asset ?? 'USDC', g), 'SOLANA']));
  const amountPolicy = a.type === 'REPAY' ? AAVE_V3_AMOUNT_POLICY.repay : a.type === 'WITHDRAW' ? AAVE_V3_AMOUNT_POLICY.withdraw : null;
  if (amountPolicy === 'PARTIAL_ONLY' && typedTurn(g) ? g.typed?.share?.kind === 'ALL' && a.amount === null : amountPolicy === 'PARTIAL_ONLY' && /\b(?:all|full|max(?:imum)?|entire|tudo|todos?|total|integral|máximo|maximo)\b/i.test(g.latest ?? g.text))
    refuse(m.partialLendingOnly(a.type === 'REPAY' ? 'repay' : 'withdraw'));
  const missing: CopilotMissingField[] = [...(a.amount === null ? ['amount' as const] : []), ...(a.asset === null ? ['asset' as const] : [])];
  deferRelativeAmount(missing, g);
  // BUILD-ETHEREUM-001: each Aave asset has its own deployments (USDC on Base Sepolia — and, BUILD-BASE-001, Base mainnet — WBTC on Ethereum
  // Sepolia), so the asset bounds the network.
  // BUILD AAVE-V3-EXPANSION-001: the asset options are the named market's first reserves (its original verified asset first).
  const reserveOptions = a.network === null || a.network === 'OTHER' ? ['USDC', 'WETH', 'WBTC'] : lendingReservesFor(COPILOT_NETWORK_LABEL[a.network]).slice(0, 4).map(reserve => reserve.symbol);
  if (missing.length) ask(missing, stillNeeds(m, missing, subject), !missing.includes('asset') ? [] : reserveOptions.length ? reserveOptions : ['USDC', 'WBTC']);
  const namedCatalog = g.policy.catalog && namedNetworks(g).some(isCatalogNetwork);
  // Without a named catalog network, the networks are those whose market lists a reserve with exactly this label (USDC when none does).
  const wanted = a.asset && a.asset !== 'OTHER' ? lendingOffers().find(offer => offer.asset.toLowerCase() === a.asset!.toLowerCase())?.asset ?? null : null;
  // When no network this conversation may use lists that reserve, the original default networks answer (and refuse the asset there).
  const preferred = wanted ? lendingNetworks(wanted, g) : [];
  const supported = lendingNetworks(namedCatalog ? null : preferred.length ? wanted : a.asset === 'WBTC' ? 'WBTC' : 'USDC', g);
  const network = resolveNetwork(a.network, supported, g, 'aave', notes, [a.asset]);
  const catalog = g.policy.catalog && isCatalogNetwork(network);
  // A known unsupported reserve can be refused from protocol profiles even before the token catalog is available.
  const legacy = a.asset === null ? null : legacyAsset(a.asset);
  if (catalog && legacy && !lendingOffers(subject).some(offer => offer.network.copilot === network && offer.asset === legacy)) refuse(m.aaveOnlyCatalog);
  // The market's own reserve, named by the user (its label, grounded in their words) and identity-checked against the catalog when loaded;
  // otherwise the official catalog resolves the token, which must then be one of the market's reserves.
  // BUILD-FLOFI-AVALANCHE-001: as ether below, AVAX is no reserve, and WAVAX is offered in its place, never taken for it.
  if (network === 'AVALANCHE' && a.asset === 'AVAX') ask(['asset'], inCoinOf(networkOfCopilot(network).chain, m.aaveNativeEth), ['WAVAX']);
  const asset = (catalog ? aaveReserveNamed(a.asset, network, g) : null)
    ?? (catalog ? catalogToken(a.asset, network, g, subject, 'asset', 'ERC20', notes).asset.symbol : needAsset(a.asset, g, subject, 'asset'));
  if (!lendingOffers(subject).some(offer => offer.network.copilot === network && offer.asset === asset))
    refuse(g.policy.catalog ? m.aaveOnlyCatalog : m.aaveOnly);
  // BUILD AAVE-V3-EXPANSION-001: the user's words name a longer reserve of this market that contains the model's asset (USDC.e vs USDC,
  // PT-USDe-… vs USDe) and never the asset on its own: FloFi asks which reserve instead of choosing one.
  const longer = reallyCarried(g, 'asset') ? [] : longerReservesWritten(asset, network, g);
  if (longer.length && !reserveLabelWritten(g.text, asset)) ask(['asset'], m.tokenNotFound(asset), [asset, ...longer]);
  // Native ETH is never an Aave reserve: "supply my ETH" is not silently turned into WETH (which the wallet may not hold); FloFi asks.
  if (!reallyCarried(g, 'asset') && /^weth$/i.test(asset) && !reserveLabelWritten(g.text, asset) && !/\bwrapped\s+eth(?:er)?\b/i.test(g.text) && /\b(?:eth|ether)\b/i.test(g.text))
    ask(['asset'], m.aaveNativeEth, ['WETH']);
  const amount = amountOf(a.amount, g, subject), on = COPILOT_NETWORK_LABEL[network];
  if (MAINNETS.has(network)) notes.push(m.catalogFundsNote(on));
  if (a.type === 'WITHDRAW') {
    if (a.beneficiary !== null) refuse(m.withdrawToWallet);
    notes.push(m.connectedRecipientNote);
    return { sentence: `withdraw ${amount} ${asset} from Aave on ${on}`, expect: 'ADD_WITHDRAW', notes };
  }
  const beneficiary = addressOf(a.beneficiary, g, 'beneficiary');
  if (!beneficiary && !wallet) ask(['beneficiary'], stillNeeds(m, ['beneficiary'], subject));
  if (!beneficiary) notes.push(m.beneficiaryNote(wallet!));
  const suffix = beneficiary ? ` beneficiary ${beneficiary}` : '';
  return a.type === 'SUPPLY' ? { sentence: `supply ${amount} ${asset} to Aave on ${on}${suffix}`, expect: 'ADD_SUPPLY', notes }
    : a.type === 'BORROW' ? { sentence: `borrow ${amount} ${asset} from Aave on ${on}${suffix}`, expect: 'ADD_BORROW', notes }
    : { sentence: `repay ${amount} ${asset} to Aave on ${on}${suffix}`, expect: 'ADD_REPAY', notes };
}

export const COPILOT_POOLS = Object.freeze({
  UNISWAP_V3: { network: 'BASE_SEPOLIA' as const, base: 'WETH', quote: 'USDC', first: 'USDC', second: 'WETH', expect: 'ADD_UNISWAP_LIQUIDITY' as const,
    slippage: UNISWAP_LIQUIDITY_DEFAULT_SLIPPAGE, symbol: (asset: string) => { const a = asset.toUpperCase(); return a === 'USDC' ? 'USDC' : a === 'WETH' || a === 'ETH' ? 'WETH' : null; } },
  ORCA: { network: 'SOLANA_DEVNET' as const, base: 'SOL', quote: 'devUSDC', first: 'SOL', second: 'devUSDC', expect: 'ADD_SOLANA_LIQUIDITY' as const,
    slippage: SOLANA_LIQUIDITY_DEFAULT_SLIPPAGE, symbol: (asset: string) => { const a = legacyAsset(asset) ?? asset.toUpperCase(); return a === 'SOL' ? 'SOL' : a === 'DEVUSDC' || a === 'USDC' ? 'devUSDC' : null; } },
});
function planLiquidity(a: CopilotLiquidityAction, g: Grounding): Plan {
  const m = copyOf(g), notes: string[] = [], text = g.text;
  const named = (source: string) => (['UNISWAP_V3', 'ORCA', 'METEORA'] as const).filter(p => (p === 'UNISWAP_V3' ? /uniswap/i : p === 'METEORA' ? /\bmeteora\b/i : /\borca\b|whirlpool/i).test(source) ||
    (g.carried.has('protocol') && a.protocol === p));
  const answered = g.latest === undefined ? [] : named(g.latest);
  const namedProtocols = answered.length === 1 ? answered : named(text);
  if (namedProtocols.length > 1) ask(['protocol'], m.whichPool, m.poolOptions);
  // The protocol is trusted only when the user named it or the named network determines it. Uniswap v3 runs on two test
  // networks (BUILD-ETHEREUM-001), so it never defaults to one of them.
  // BUILD-BASE-001: Uniswap v3 also runs on the catalog networks (Base, Robinhood Chain: real funds), which are always named.
  // The pool networks come from the capability truth; Orca serves its own network and Uniswap v3 every other one.
  const pools = actionNetworks('add_liquidity', g), orca = pools.filter(n => n === 'SOLANA' || n === 'SOLANA_DEVNET'), uniswap = pools.filter(n => !orca.some(value => value === n));
  const supported: Network[] = namedProtocols.length ? namedProtocols[0] === 'UNISWAP_V3' ? uniswap : namedProtocols[0] === 'METEORA' ? orca.filter(n => n === 'SOLANA') : orca : pools;
  const devnetImplied = a.network === null && namedProtocols[0] !== 'UNISWAP_V3' && namedProtocols[0] !== 'METEORA' && !namedNetworks(g).length && impliesDevnet(g, a.deposits.map(d => d.asset));
  const network = devnetImplied ? devnetByAsset(g, notes) : resolveNetwork(a.network, supported, g, 'liquidity', notes);
  if (g.policy.catalog && isCatalogNetwork(network)) {
    if (a.protocol === 'ORCA' || a.protocol === 'METEORA' || namedProtocols[0] === 'ORCA' || namedProtocols[0] === 'METEORA') ask(['protocol'], m.whichPool, m.poolOptions);
    return planCatalogLiquidity(a, g, network, notes);
  }
  // Two protocols have the pair on Solana. Meteora is used only when the person named it; the model's own choice of it is never enough.
  const meteora = network === 'SOLANA' && namedProtocols[0] === 'METEORA';
  const protocol = network === 'SOLANA' || network === 'SOLANA_DEVNET' ? 'ORCA' : 'UNISWAP_V3';
  // BUILD-SOLANA-MAINNET-001: the mainnet pool quotes in USDC; BUILD-P1: every question names that pool's own unit (never devUSDC on mainnet).
  const pool = network === 'SOLANA' ? { ...COPILOT_POOLS.ORCA, quote: 'USDC', second: 'USDC',
    symbol: (asset: string) => asset.toUpperCase() === 'SOL' ? 'SOL' : asset.toUpperCase() === 'USDC' ? 'USDC' : null } : COPILOT_POOLS[protocol];
  if (a.feeTier) ask(['range'], m.rangeNotFound(pool.quote, pool.base));
  if (a.protocol !== null && a.protocol !== (meteora ? 'METEORA' : protocol)) ask(['protocol'], m.whichPool, m.poolOptions);
  const deposits = new Map<string, string>();
  for (const deposit of a.deposits) {
    const symbol = pool.symbol(deposit.asset);
    if (!symbol) refuse(m.poolTokens(pool.first, pool.second));
    if (deposits.has(symbol!)) reject('COPILOT_DUPLICATE_DEPOSIT', m.poolTokenOnce(pool.first, pool.second));
    // "The same tokens" carries the token names from a swap step (`asset:`); the amounts must still be the user's own words.
    needAsset(deposit.asset, g, 'liquidity', g.carried.has(`asset:${symbol}`) ? `asset:${symbol}` : `deposit:${symbol}`);
    deposits.set(symbol!, amountOf(deposit.maxAmount, { ...g, spends: deposit.asset, spendsOn: a.network }, 'liquidity', `deposit:${symbol}`));
  }
  // A percentage is offered only where FloFi reads a verified price for the pool: Orca, and on mainnet only on a surface that reads pools (the web
  // chat; a channel cannot); the Uniswap test pools take prices or ticks.
  const percentOffered = protocol === 'ORCA' && (network !== 'SOLANA' || !!g.poolReads);
  const units = { quote: pool.quote, base: pool.base }, openRange = rangeQuestion(a, units, m, percentOffered);
  // BUILD-P1: FloFi asks only for what is still missing, one slot at a time once the deposits are known (a bare answer then fills exactly that slot).
  if (deposits.size === 0 && openRange) ask(['amount', 'range'], m.liquidityNeeds(pool.first, pool.second, pool.quote, pool.base));
  if (deposits.size === 1) { const other = [pool.first, pool.second].find(token => !deposits.has(token))!; ask(['amount'], m.depositNeeded(other), [], other, { code: 'COPILOT_DEPOSIT_REQUIRED' }); }
  if (deposits.size === 0) ask(['amount'], m.depositsNeeded(pool.first, pool.second), [], undefined, { code: 'COPILOT_DEPOSIT_REQUIRED' });
  // Orca positions in FloFi always have a finite range (the exact grammar takes prices or ticks): the full range is never substituted silently.
  if (a.rangeUnit === 'FULL') ask(['range'], m.fullRangeUnavailable(pool.quote, pool.base, percentOffered), [], undefined, { code: 'COPILOT_RANGE_UNSUPPORTED' });
  if (a.rangeUnit === 'PERCENT' && protocol !== 'ORCA') ask(['range'], m.percentRangeOrcaOnly, [], undefined, { code: 'COPILOT_RANGE_UNSUPPORTED' });
  if (openRange) ask(['range'], openRange.question, [], undefined, { code: openRange.code });
  const range = network === 'SOLANA' ? orcaMainnetRange(a, g, notes, meteora ? 'METEORA' : 'ORCA') : protocol === 'ORCA' ? orcaRange(a, g, notes, pool.quote) : (() => {
    const lower = a.lower!, upper = a.upper!;
    const grounded = g.carried.has('range') ? true : a.rangeUnit === 'PRICE' ? !lower.startsWith('-') && !upper.startsWith('-') && groundedAmount(text, lower) && groundedAmount(text, upper)
      : /^-?\d+$/.test(lower) && /^-?\d+$/.test(upper) && groundedSigned(text, lower) && groundedSigned(text, upper);
    if (!grounded) ask(['range'], m.rangeNotFound(pool.quote, pool.base), [], undefined, { code: 'COPILOT_RANGE_NOT_FOUND' });
    return a.rangeUnit === 'PRICE' ? `from ${lower} to ${upper} ${pool.quote} per ${pool.base}` : `ticks ${lower} to ${upper}`;
  })();
  const slippage = slippageOf(a.slippageBps, pool.slippage, g, notes, undefined, true);
  return { sentence: `add ${meteora ? 'meteora ' : ''}liquidity ${deposits.get(pool.first)} ${pool.first} and ${deposits.get(pool.second)} ${pool.second} ${range} on ` +
    `${COPILOT_NETWORK_LABEL[network]} slippage ${slippage} bps`, expect: pool.expect, notes };
}

// ── BUILD-P1 pool conversational reliability: ranges from the user's words and verified pool reads ───────────────────────────────────
type Units = { readonly quote: string; readonly base: string };
type GoodRead = Extract<PoolPriceRead, { ok: true }>;
/** FloFi's own question for whatever part of the range is still missing; null when the range is complete. */
function rangeQuestion(a: CopilotLiquidityAction, units: Units, m: CopilotCopy, percent = true): { readonly question: string; readonly code: string } | null {
  if (a.rangeUnit === null) return { question: m.rangeNeeded(units.quote, units.base, percent), code: 'COPILOT_RANGE_REQUIRED' };
  if (a.rangeUnit === 'FULL') return null;
  if (a.rangeUnit === 'PERCENT') return a.upper === null && a.lower === null ? { question: m.percentNeeded, code: 'COPILOT_RANGE_PERCENT_REQUIRED' } : null;
  if (a.lower === null && a.upper === null) return { question: m.rangeBoundsNeeded(a.rangeUnit, units.quote, units.base), code: 'COPILOT_RANGE_REQUIRED' };
  if (a.lower === null || a.upper === null)
    return { question: m.rangeOtherBound(a.lower !== null ? 'LOWER' : 'UPPER', (a.lower ?? a.upper)!, a.rangeUnit, units.quote, units.base), code: 'COPILOT_RANGE_BOUND_REQUIRED' };
  return null;
}
/** The pool's price unit for FloFi's range questions (quote per base); null when the pool is not known yet. */
export function liquidityUnits(a: CopilotLiquidityAction): Units | null {
  const network = a.network;
  if (network === 'SOLANA' || (network === null && (a.protocol === 'ORCA' || a.protocol === 'METEORA') && publicScope())) return { quote: 'USDC', base: 'SOL' };
  if (network === 'SOLANA_DEVNET' || (network === null && a.protocol === 'ORCA')) return { quote: COPILOT_POOLS.ORCA.quote, base: COPILOT_POOLS.ORCA.base };
  if (network === null || network === 'OTHER') return null;
  if (!isCatalogNetwork(network)) return { quote: COPILOT_POOLS.UNISWAP_V3.quote, base: COPILOT_POOLS.UNISWAP_V3.base };
  const chain = chainOf(network), tokens = a.deposits.map(deposit => {
    const found = resolveAssetReference(chain, /^eth$/i.test(deposit.asset) ? 'WETH' : deposit.asset);
    return found.kind === 'FOUND' && found.asset.kind === 'ERC20' && found.asset.address ? { symbol: found.asset.symbol, address: found.asset.address, decimals: found.asset.decimals } : null;
  });
  if (tokens.length !== 2 || !tokens[0] || !tokens[1]) return null;
  try { const view = catalogPoolView(chain, tokens[0], tokens[1], FEE_BPS[a.feeTier ?? '0.3'] ?? 3000); return { quote: view.quote, base: view.base }; } catch { return null; }
}
const FEE_BPS: Readonly<Record<string, number>> = { '0.01': 100, '0.05': 500, '0.3': 3000, '1': 10000 };
/** Words that state a range (a percentage band, bounds, ticks), in English or Portuguese; "full range" is not one of them. */
const RANGE_WORDS = new RegExp([
  String.raw`(?:±|\+\s*\/\s*-|\+-|plus or minus|mais ou menos)\s*\d`,
  String.raw`\d+(?:[.,]\d+)?\s*(?:%|percent|per\s?cent|por\s?cento)\s*,?\s*(?:range|band|wide|width|spread|around|each|either|on each|on either|on both|both|above and below|below and above|within|faixa|em torno|ao redor|para cada|pra cada|de cada|dos dois|nos dois|acima e abaixo|abaixo e acima)`,
  String.raw`-\s*\d+(?:[.,]\d+)?\s*%\s*(?:to|a|até|and|e)\s*\+?\s*\d`,
  String.raw`\b(?:within|dentro de)\s+\d+(?:[.,]\d+)?\s*(?:%|percent|por\s?cento)`,
  String.raw`\b(?:range|faixa|intervalo)\s+(?:of\s+|from\s+|de\s+)?\$?-?\d`,
  String.raw`\b(?:between|entre)\s+\$?\d[\d.,]*\s*\S*\s+(?:and|e)\s+\$?\d`,
  String.raw`\b(?:from|de)\s+\$?-?\d[\d.,]*\s*(?:[\p{L}$]+\s+)?(?:to|a|até)\s+\$?-?\d`,
  String.raw`(?<![\p{L}\p{N}.,])\$?\d+(?:[.,]\d+)?\s*[-–]\s*\$?\d+(?:[.,]\d+)?(?![\p{L}\p{N}%])`,
  String.raw`\b(?:lower|upper|inferior|superior)\s+(?:price|bound|pre[cç]o)?\s*\$?\d`,
  // "max 10 USDC" is a deposit maximum (FloFi's own question asks for maximum amounts): min/max name a bound only with a range noun.
  String.raw`\b(?:min(?:imum)?|max(?:imum)?|m[ií]nim[oa]|m[aá]xim[oa])\s+(?:price|bound|tick|pre[cç]o)\s*\$?-?\d`,
  String.raw`\bticks?\s+(?:from\s+|range\s+|of\s+)?-?\d`,
].join('|'), 'iu');
/** The user asked for the full range itself ("full range", "faixa completa"). */
const FULL_WORDS = /\b(?:full(?:[- ]price)?[- ]range|whole range|entire range|infinite range)\b|faixa (?:completa|inteira|toda|total)|toda a faixa|range (?:completo|total|inteiro)/i;
/** A bare answer that is the full range ("full", "the whole one", "completa") — only as the whole latest message. */
const FULL_ANSWER = /^\s*(?:the\s+|a\s+)?(?:full|whole|entire|completa|inteira|toda)\s*[.!]?\s*$/i;
/** What follows a percentage written as the range band ("10% around the price", "10%, on either side"). */
const RANGE_AFTER = String.raw`\s*,?\s*(?:range|band|wide|width|spread|around|each|either|on each|on either|on both|both|above|below|from|of|within|faixa|em torno|ao redor|para cada|pra cada|de cada|dos dois|nos dois|do pre[cç]o|acima|abaixo)\b`;
/** A model option's example the user clicked ("A percentage range (for example, ±10%)") is the model's example, never the user's value. */
const withoutExamples = (text: string): string => text.replace(/\((?:for example|for instance|e\.g\.|por exemplo|ex\.)[^)]*\)/gi, ' ');
/** A deposit amount with its token ("10 USDC", "0,004 ETH") is that deposit, never a range bound or a range word's number. */
function withoutDeposits(text: string, deposits: readonly { readonly asset: string; readonly maxAmount: string }[]): string {
  const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase() || (/^w?eth$/i.test(a) && /^w?eth$/i.test(b));
  return text.replace(/(?<![\d.,])(\d+(?:[.,]\d+)*)(\s*)([A-Za-z][A-Za-z0-9.]{0,11})(?![A-Za-z0-9])/g, (all, amount: string, _space: string, symbol: string) =>
    deposits.some(d => same(d.asset, symbol) && amountReadings(amount).includes(canonicalDecimal(d.maxAmount))) ? ' ' : all);
}
/**
 * A range the user wrote in `text`: range wording, or a percentage that cannot be the fee tier or the slippage (a bare "10%" answering a range
 * question), so a range the interpreter dropped is asked for instead of becoming the full range.
 */
function rangeWritten(text: string, deposits: readonly { readonly asset: string; readonly maxAmount: string }[] = []): boolean {
  const own = withoutDeposits(withoutExamples(text), deposits);
  if (RANGE_WORDS.test(own)) return true;
  return [...own.replace(OTHER_FIELD_PERCENT, ' ').matchAll(new RegExp(WRITTEN_PERCENT, 'gi'))]
    .some(match => !COPILOT_FEE_TIERS.some(tier => canonicalDecimal(tier) === percentOf(match[0])));
}
/**
 * A symmetric percentage of a PERCENT range ("±10%": upper "10"; a model's lower "-10" or "10" beside it is the same band); null when asymmetric or
 * one-sided: a lone lower bound ("10% below the price") never becomes a band whose other side the user did not give.
 */
function symmetricPercent(a: CopilotLiquidityAction): string | null {
  const upper = a.upper;
  if (upper === null || upper.startsWith('-')) return null;
  return a.lower === null || canonicalDecimal(a.lower.replace(/^-/, '')) === canonicalDecimal(upper) ? upper : null;
}
/** The percentage is the user's own: written as one ("10%", "10 percent"), or the bare number answering FloFi's own percentage question. */
const percentGrounded = (g: Grounding, percent: string) => g.carried.has('range') || groundedPercent(g.text, percent)
  || (g.answeredPercent !== undefined && canonicalDecimal(g.answeredPercent) === canonicalDecimal(percent));
/**
 * The ±percentage of a PERCENT range, checked: symmetric, the user's own, and not a percentage that names one side of the price only. Otherwise FloFi
 * asks (the request stays open).
 */
function bandPercent(a: CopilotLiquidityAction, g: Grounding, units: Units): string {
  const m = copyOf(g), percent = symmetricPercent(a), side = percent ?? (a.upper ?? a.lower)?.replace(/^-/, '') ?? null;
  // Answered: carried, the number FloFi asked for, or the same percentage stated as a band in the latest message ("±10%" after a one-sided question).
  const latestBand = side !== null && g.latest !== undefined && g.latest !== g.text && groundedPercent(g.latest, side);
  const answered = reallyCarried(g, 'range') || latestBand || (side !== null && g.answeredPercent !== undefined && canonicalDecimal(g.answeredPercent) === canonicalDecimal(side));
  if (side !== null && !answered && oneSidedPercent(g.text, side))
    return ask(['range'], m.percentOneSided(canonicalDecimal(side), units.quote, units.base), [], undefined, { code: 'COPILOT_RANGE_PERCENT_ONE_SIDED' });
  if (percent === null) return ask(['range'], m.rangeNotFound(units.quote, units.base), [], undefined, { code: 'COPILOT_RANGE_NOT_FOUND' });
  if (!percentGrounded(g, percent)) return ask(['range'], m.percentNotFound(percent), [], undefined, { code: 'COPILOT_RANGE_PERCENT_NOT_FOUND' });
  return percent;
}
/**
 * How many of the user's written numbers equal `value` and are not already claimed by another field (a deposit maximum, the other bound): a number
 * written once grounds one field only ("2800 USDC and 1 WETH" never grounds a 1–2800 range by itself).
 */
function unclaimed(text: string, value: string, claimed: readonly string[], signed: boolean): boolean {
  const negative = signed && value.startsWith('-'), wanted = canonicalDecimal(negative ? value.slice(1) : value);
  const written = numbersIn(text).filter(reading => !reading.percent && reading.value === wanted && (!signed || reading.negative === negative)).length;
  return written > claimed.filter(item => canonicalDecimal(item.replace(/^-/, '')) === wanted && item.startsWith('-') === negative).length;
}
function decimalCompare(a: string, b: string): number {
  const [ai = '0', af = ''] = a.split('.'), [bi = '0', bf = ''] = b.split('.'), n = Math.max(af.length, bf.length);
  const x = BigInt(ai + af.padEnd(n, '0')), y = BigInt(bi + bf.padEnd(n, '0'));
  return x < y ? -1 : x > y ? 1 : 0;
}
/** Explicit bounds as the user wrote them: grounded in their words (or carried), in order, and ticks on the pool's spacing. */
function explicitBounds(a: CopilotLiquidityAction, g: Grounding, units: Units, spacing: number): { readonly lower: string; readonly upper: string } {
  const m = copyOf(g), lower = a.lower!, upper = a.upper!, text = withoutExamples(g.text), price = a.rangeUnit === 'PRICE';
  // Each bound needs its own written number: one already used as a deposit maximum, the slippage (written in bps), or the other bound does not
  // count twice, for prices and ticks alike; a written percentage (a fee tier, a slippage) is never a bound.
  const deposits = a.deposits.map(deposit => deposit.maxAmount);
  const slippage = a.slippageBps !== null && new RegExp(String.raw`(?<![\d.,])${a.slippageBps}\s*(?:bps|basis\s+points?|pontos?\s+(?:de\s+)?base)|(?:slippage|deslizamento)\s*(?:of|de|:)?\s*${a.slippageBps}(?![\d.,%])`, 'i').test(text)
    ? [a.slippageBps] : [];
  const own = (value: string, other: string) => unclaimed(text, value, [...deposits, ...slippage, other], !price);
  const grounded = g.carried.has('range') ? true : (price ? !lower.startsWith('-') && !upper.startsWith('-') && groundedAmount(text, lower) && groundedAmount(text, upper)
    : /^-?\d+$/.test(lower) && /^-?\d+$/.test(upper) && groundedSigned(text, lower) && groundedSigned(text, upper)) && own(lower, upper) && own(upper, lower);
  if (!grounded) ask(['range'], m.rangeNotFound(units.quote, units.base), [], undefined, { code: 'COPILOT_RANGE_NOT_FOUND' });
  const ordered = price ? !lower.startsWith('-') && !upper.startsWith('-') && decimalCompare(canonicalDecimal(lower), canonicalDecimal(upper)) < 0 : Number(lower) < Number(upper);
  if (!ordered) ask(['range'], m.rangeOrder(lower, upper, price ? 'PRICE' : 'TICK'), [], undefined, { code: 'COPILOT_RANGE_ORDER_INVALID' });
  if (!price && (Number(lower) % spacing !== 0 || Number(upper) % spacing !== 0)) ask(['range'], m.rangeTicksInvalid(spacing), [], undefined, { code: 'COPILOT_RANGE_TICKS_INVALID' });
  return { lower, upper };
}
/**
 * The verified read of `ref` for this turn. Without one FloFi asks: the web chat reads the pool and replays the turn (the question carries the
 * pool); a surface that cannot read says exactly what it could not confirm. A percentage range is never computed from any other price.
 */
function requiredRead(ref: PoolRef, g: Grounding, label: string): GoodRead {
  const m = copyOf(g), read = poolReadFor(ref, g.pools, g.now ?? Date.now());
  if (read?.ok) return read;
  if (read && poolMissing(read.code)) return ask(['range'], m.poolNotFound(label, ref.kind === 'UNISWAP_V3'), [], undefined, { code: 'COPILOT_POOL_NOT_FOUND' });
  if (!read && g.poolReads) return ask(['range'], m.poolPriceReading, [m.retryOption], undefined, { code: 'COPILOT_POOL_PRICE_REQUIRED', pool: ref });
  // "Try again" only where the surface can read the pool again (the web chat) and another read could succeed; elsewhere FloFi says what it could
  // not confirm. FloFi's own read failures (a timeout, an unbound or malformed answer) keep their code, so the turn metrics tell them apart.
  const retry = !!g.poolReads && (!read || poolRetryable(read.code));
  const code = read && /^COPILOT_POOL_(?:READ_|IDENTITY_)/.test(read.code) ? read.code : 'COPILOT_POOL_PRICE_UNAVAILABLE';
  return ask(['range'], m.poolPriceUnavailable(label, retry), retry ? [m.retryOption] : [], undefined, { code });
}
/** A read used only to tell where an explicit range sits against the current price: a failed read never blocks it, a missing pool does. */
function advisoryRead(ref: PoolRef, g: Grounding, label: string): GoodRead | null {
  const m = copyOf(g), read = poolReadFor(ref, g.pools, g.now ?? Date.now());
  if (read && !read.ok && poolMissing(read.code)) return ask(['range'], m.poolNotFound(label, ref.kind === 'UNISWAP_V3'), [], undefined, { code: 'COPILOT_POOL_NOT_FOUND' });
  if (read) return read.ok ? read : null;
  if (g.poolReads) ask(['range'], m.poolPriceReading, [m.retryOption], undefined, { code: 'COPILOT_POOL_PRICE_REQUIRED', pool: ref });
  return null;
}
/** A conversion's closed failures become FloFi's question about the range (the request stays open). */
function converted<T>(g: Grounding, label: string, run: () => T): T {
  const m = copyOf(g);
  try { return run(); } catch (cause) {
    const code = cause instanceof Error ? cause.message : '';
    if (code === 'METEORA_PRICE_RANGE_TOO_WIDE') return ask(['range'], m.meteoraRangeTooWide, [], undefined, { code: 'COPILOT_RANGE_UNSUPPORTED' });
    if (code === 'COPILOT_RANGE_OUT_OF_RANGE') return ask(['range'], m.percentRangeInvalid, [], undefined, { code });
    if (code === 'COPILOT_POOL_PRICE_UNAVAILABLE') return ask(['range'], m.poolPriceUnavailable(label, !!g.poolReads), g.poolReads ? [m.retryOption] : [], undefined, { code });
    return ask(['range'], m.rangeConversionInvalid, [], undefined, { code: 'COPILOT_RANGE_CONVERSION_INVALID' });
  }
}
/** What the person sees before approving: the effective (aligned) range, when and where the price was read, and where the price sits. */
function rangeNotes(m: CopilotCopy, r: ResolvedRange, units: Units, read: GoodRead | null, at: 'SLOT' | 'BLOCK'): string[] {
  return [m.effectiveRange(r.lowerPrice, r.upperPrice, units.quote, units.base, r.tickLower, r.tickUpper, r.poolOrder ?? null), ...read ? [m.priceReadAt(at, read.at)] : [],
    ...r.position ? [m.rangePosition(r.position, r.onlyToken)] : []];
}
/**
 * BUILD-P1: the Orca SOL/USDC range on Solana mainnet-beta. A percentage is ±that percent around the mainnet pool's verified price, through the
 * same bounds as the Canvas range control; explicit prices or ticks are the user's own. The aligned (effective) range is always shown.
 */
function orcaMainnetRange(a: CopilotLiquidityAction, g: Grounding, notes: string[], kind: 'ORCA' | 'METEORA' = 'ORCA'): string {
  const m = copyOf(g), units = { quote: 'USDC', base: 'SOL' }, label = `${kind === 'METEORA' ? 'Meteora' : 'Orca'} SOL/USDC (${COPILOT_NETWORK_LABEL.SOLANA})`;
  const place = kind === 'METEORA' ? METEORA_MAINNET_POOL : ORCA_MAINNET_POOL;
  if (a.rangeUnit === 'PERCENT') {
    const percent = bandPercent(a, g, units);
    converted(g, label, () => percentValue(percent));
    const read = requiredRead(place, g, label), r = converted(g, label, () => orcaPercentRange(read, percent));
    notes.push(m.percentRangeIn(canonicalDecimal(percent), r.reference!, units.quote, units.base), ...rangeNotes(m, r, units, read, 'SLOT'));
    return `from ${r.lower} to ${r.upper} USDC per SOL`;
  }
  const { lower, upper } = explicitBounds(a, g, units, kind === 'METEORA' ? 1 : ORCA_WHIRLPOOLS_MAINNET_TICK_SPACING);
  const read = advisoryRead(place, g, label);
  const r = converted(g, label, () => a.rangeUnit === 'PRICE' ? orcaPriceRange(lower, upper, read, kind) : orcaTickRange(Number(lower), Number(upper), read, kind));
  notes.push(...rangeNotes(m, r, units, read, 'SLOT'));
  return a.rangeUnit === 'PRICE' ? `from ${lower} to ${upper} USDC per SOL` : `ticks ${lower} to ${upper}`;
}

/** A written percentage: "10%", "10 %", "10 percent", "10 por cento". */
const WRITTEN_PERCENT = String.raw`\d+(?:[.,]\d+)?\s*(?:%|percent\b|per\s?cent\b|por\s?cento\b)`;
/** Words that make a written percentage the fee tier ("the 1% pool", "fee 0.05%") or the slippage ("slippage 1%", "1% de slippage"). */
const FEE_OR_SLIPPAGE = String.raw`fees?|tier|taxa|tarifa|pool|slippage|slip|deslizamento|derrapagem|toler[aâ]ncia|tolerance`;
const ONE_SIDE = String.raw`above|below|higher|lower|acima|abaixo`;
/**
 * A percentage that belongs to another field: one written number grounds one field only, so the fee tier's or the slippage's percentage never grounds
 * the range band as well.
 */
const fieldPercent = (words: string) => new RegExp(String.raw`\b(?:${words})(?:\s+tier)?${SLIPPAGE_GAP}${WRITTEN_PERCENT}`
  + String.raw`|${WRITTEN_PERCENT}(?=\s*(?:(?:de|of)\s+)?(?:(?:max(?:imum)?|m[aá]xim[oa])\s+)?(?:de\s+)?(?:${words})\b)`, 'giu');
const OTHER_FIELD_PERCENT = fieldPercent(FEE_OR_SLIPPAGE);
/** A percentage written as the slippage ("slippage 1%", "0.5% max slippage", "slippage de até 0,5%"): never a fee tier or a range band. */
const SLIPPAGE_PERCENT = fieldPercent(String.raw`slippage|slip|deslizamento|derrapagem|toler[aâ]ncia|tolerance`);
/** A percentage that names one side of the price only ("10% below", "5% acima"), unless both sides follow ("10% above and below"). */
const SIDE_LINK = String.raw`\s*(?:and|or|to|e|ou|a|até|&|\/)\s*(?:\d+(?:[.,]\d+)?\s*%\s*)?`;
const ONE_SIDED_PERCENT = new RegExp(String.raw`(?<!(?:${ONE_SIDE})${SIDE_LINK})(${WRITTEN_PERCENT})(?=\s*(?:${ONE_SIDE})\b(?!${SIDE_LINK}(?:${ONE_SIDE})\b))`, 'gi');
const percentOf = (written: string): string => canonicalDecimal(written.replace(/[^\d.,]/g, '').replace(',', '.'));
/** A percentage written as the range band: signed ("±10%") or followed by range wording ("10% around the price"). */
const BAND_PERCENT = new RegExp(String.raw`(?:±|\+\s*\/\s*-|\+-|plus or minus|mais ou menos)\s*${WRITTEN_PERCENT}|${WRITTEN_PERCENT}(?=${RANGE_AFTER})`, 'gi');
/** A percentage written as the fee tier: after a fee word ("fee 0.05%", "taxa de 0,05%") or before one ("the 1% pool", "0.3% fee tier"). */
const FEE_PERCENT = new RegExp(String.raw`\b(?:fee(?:\s+tier)?|tier|taxa|tarifa)\s+(?:(?:of|de|do|da)\s+)?(${WRITTEN_PERCENT})|(${WRITTEN_PERCENT})(?=\s*(?:fee|tier|pool|taxa|tarifa)\b)`, 'gi');
/** A percentage written as such for the range: not the fee tier's or the slippage's, and not one side of the price only. */
function groundedPercent(text: string, percent: string): boolean {
  const wanted = canonicalDecimal(percent), band = withoutExamples(text).replace(OTHER_FIELD_PERCENT, ' ').replace(ONE_SIDED_PERCENT, ' ');
  return numbersIn(band).some(reading => reading.value === wanted && reading.percent && !reading.negative) ||
    new RegExp(`(?<![\\d.,])${escapeRegExp(wanted)}\\s*(?:percent|per\\s?cent|por\\s?cento)\\b`, 'i').test(band);
}
const oneSidedPercent = (text: string, percent: string): boolean =>
  [...withoutExamples(text).replace(OTHER_FIELD_PERCENT, ' ').matchAll(ONE_SIDED_PERCENT)].some(match => percentOf(match[1]!) === canonicalDecimal(percent));
/**
 * The Orca SOL/devUSDC range as exact-grammar words. A percentage ("a 10% range") is ±that percent around the verified pool price FloFi read itself
 * (`g.solana.price`), through the same bounds as the Canvas range control; without a verified price nothing is proposed.
 */
function orcaRange(a: CopilotLiquidityAction, g: Grounding, notes: string[], quote = COPILOT_POOLS.ORCA.quote): string {
  const m = copyOf(g), pool = { ...COPILOT_POOLS.ORCA, quote }, text = g.text;
  if (a.rangeUnit === 'PERCENT') {
    const percent = bandPercent(a, g, { quote: pool.quote, base: pool.base });
    const value = Number(percent), bps = Math.round(value * 100);
    if (!Number.isFinite(value) || bps < 1 || bps > 9_000) return reject('COPILOT_RANGE_OUT_OF_RANGE', m.percentRangeInvalid);
    const price = g.solana?.price ?? null;
    if (!price) return reject('COPILOT_POOL_PRICE_UNAVAILABLE', m.priceUnavailable);
    const bounds = priceBoundsAround(price, -value, value);
    notes.push(m.percentRangeNote(canonicalDecimal(percent), price, bounds.lower, bounds.upper));
    return `from ${bounds.lower} to ${bounds.upper} ${pool.quote} per ${pool.base}`;
  }
  if (a.rangeUnit === null || a.rangeUnit === 'FULL' || a.lower === null || a.upper === null) return ask(['range'], m.rangeNotFound(pool.quote, pool.base), [], undefined, { code: 'COPILOT_RANGE_NOT_FOUND' });
  const lower = a.lower, upper = a.upper;
  const grounded = g.carried.has('range') ? true : a.rangeUnit === 'PRICE' ? !lower.startsWith('-') && !upper.startsWith('-') && groundedAmount(text, lower) && groundedAmount(text, upper)
    : /^-?\d+$/.test(lower) && /^-?\d+$/.test(upper) && groundedSigned(text, lower) && groundedSigned(text, upper);
  if (!grounded) ask(['range'], m.rangeNotFound(pool.quote, pool.base), [], undefined, { code: 'COPILOT_RANGE_NOT_FOUND' });
  return a.rangeUnit === 'PRICE' ? `from ${lower} to ${upper} ${pool.quote} per ${pool.base}` : `ticks ${lower} to ${upper}`;
}

/**
 * A position funded by a Solana Devnet swap's actual output (PR A's executable composition): a new swap in the same request, or the swap FloFi
 * resolved for "these tokens" (`g.solana.swap`). The swapped token's maximum is 100% of the actual reconciled output unless the user named a cap; a
 * pre-existing balance of it is never used. The other pool token needs an explicit maximum. Both steps stay separately simulated, reviewed and signed.
 */
function planSolanaComposition(swapAction: CopilotSwapAction | null, a: CopilotLiquidityAction, g: Grounding): Plan {
  const m = copyOf(g), notes: string[] = [], pool = COPILOT_POOLS.ORCA, source = swapAction ? null : g.solana?.swap ?? null;
  if (a.protocol === 'UNISWAP_V3' || (a.network !== null && a.network !== 'SOLANA_DEVNET') || a.rangeUnit === 'FULL' || a.feeTier) return refuse(m.swapOutputUnsupported);
  let swap: Pick<SolanaSwapInput, 'from' | 'to'>, swapSentence: string | null = null;
  if (swapAction) {
    const planned = planSwap(swapAction, g), words = /^swap \S+ (SOL|devUSDC) to (SOL|devUSDC) on Solana Devnet /.exec(planned.sentence);
    if (planned.expect !== 'ADD_SOLANA_SWAP' || !words) return refuse(m.swapOutputUnsupported);
    notes.push(...planned.notes);
    swap = { from: words[1] as 'SOL', to: words[2] as 'SOL' }; swapSentence = planned.sentence;
  } else if (source) {
    if (source.input.network !== 'Solana Devnet') return refuse(m.swapOutputUnsupported);
    swap = source.input;
    if (source.kind === 'NEW') swapSentence = `swap ${source.input.amount} ${source.input.from} to ${source.input.to} on Solana Devnet slippage ${source.input.slippage} bps`;
  } else return refuse(m.noSwapForTokens);
  const bound = swap.to === 'SOL' ? 'SOL' : 'devUSDC', other = bound === 'SOL' ? 'devUSDC' : 'SOL';
  let cap = 'all', otherMax: string | null = null;
  for (const deposit of a.deposits) {
    const symbol = pool.symbol(deposit.asset);
    if (!symbol) refuse(m.poolTokens(pool.first, pool.second));
    needAsset(deposit.asset, g, 'liquidity', g.carried.has(`asset:${symbol}`) ? `asset:${symbol}` : `deposit:${symbol}`);
    const value = amountOf(deposit.maxAmount, { ...g, spends: deposit.asset, spendsOn: a.network }, 'liquidity', `deposit:${symbol}`);
    if (symbol === bound) cap = value; else otherMax = value;
  }
  if (otherMax === null) return ask(['amount'], m.otherTokenMaximum(other, bound), [], other);
  const range = orcaRange(a, g, notes);
  const slippage = slippageOf(a.slippageBps, pool.slippage, g, notes, undefined, true);
  notes.push(cap === 'all' ? m.swapOutputNote(bound) : m.swapOutputCapNote(bound, cap), m.twoTransactionsNote);
  return swapSentence ? { sentence: `${swapSentence} then add liquidity ${cap} swapped ${bound} and ${otherMax} ${other} ${range} slippage ${slippage} bps`,
    expect: 'ADD_SOLANA_COMPOSITION', notes }
    : { sentence: `add liquidity ${cap} ${bound} from ${(source as Extract<SwapSource, { kind: 'STEP' }>).nodeId} and ${otherMax} ${other} ${range} on Solana Devnet slippage ${slippage} bps`,
      expect: 'ADD_SOLANA_COMPOSITION', notes };
}

/** "0.05%" written as a fee percentage (the tier must be the user's own words, or carried). */
/**
 * The fee tier as the user wrote it: next to a fee word ("fee 0.05%", "the 1% pool"), or a written percentage that is not the range band ("±1%",
 * "1% around the price"): one written percentage never grounds both the fee tier and the range.
 */
const groundedFee = (text: string, fee: string) => {
  const wanted = canonicalDecimal(fee), own = withoutExamples(text);
  if ([...own.matchAll(FEE_PERCENT)].some(match => percentOf(match[1] ?? match[2]!) === wanted)) return true;
  return numbersIn(own.replace(BAND_PERCENT, ' ').replace(SLIPPAGE_PERCENT, ' ')).some(reading => reading.percent && !reading.negative && reading.value === wanted);
};
/**
 * BUILD-BASE-001: a Uniswap v3 position on a catalog network — any two catalog ERC-20s the user named, a standard fee tier (0.3% unless the
 * user named another) and the full range unless the user gave a range. The sentence is the exact grammar's
 * (`add liquidity 100 USDC and 0.04 WETH on Base fee 0.05% slippage 100 bps`).
 * BUILD-P1: a range is ticks in the IR. Ticks the user gave are kept; a price range (quote per base, e.g. USDC per WETH) and a percentage around the
 * pool's verified on-chain price become ticks aligned outward to the pool's spacing, in the token order of the pool, and the effective range is shown.
 * A percentage is never turned into the full range or any other default.
 */
function planCatalogLiquidity(a: CopilotLiquidityAction, g: Grounding, network: Network, notes: string[]): Plan {
  const m = copyOf(g), text = g.text, label = COPILOT_NETWORK_LABEL[network];
  if (a.deposits.length < 2) ask(['amount'], m.catalogLiquidityNeeds(label));
  const tokens = a.deposits.map(deposit => {
    const token = catalogToken(deposit.asset, network, g, 'liquidity', `deposit:${deposit.asset}` as CarriedField, 'ERC20', notes);
    return { symbol: token.asset.symbol, address: token.asset.address, decimals: token.asset.decimals, ether: token.ether,
      amount: amountOf(deposit.maxAmount, { ...g, spends: deposit.asset, spendsOn: a.network }, 'liquidity', `deposit:${deposit.asset}` as CarriedField) };
  });
  if (tokens[0]!.address === tokens[1]!.address) reject('COPILOT_DUPLICATE_DEPOSIT', m.poolTokenOnce(tokens[0]!.symbol, tokens[1]!.symbol));
  const fee = a.feeTier ?? null;
  // BUILD-P1: "at 10% around the price" / "at 10%, on either side" is a range, not a fee tier; "fee 0.05%" / "taxa de 0,05%" always names the fee.
  const feeWords = new RegExp(String.raw`\b(?:fee(?: tier)?|taxa)\s+(?:(?:of|de)\s+)?([0-9]+(?:[.,][0-9]+)?)\s*%|\bat\s+([0-9]+(?:[.,][0-9]+)?)\s*%(?!${RANGE_AFTER})`, 'i')
    .exec((g.latest ?? text).replace(SLIPPAGE_PERCENT, ' '));
  const writtenFee = (feeWords?.[1] ?? feeWords?.[2])?.replace(',', '.');
  if (writtenFee && !COPILOT_FEE_TIERS.some(tier => canonicalDecimal(tier) === canonicalDecimal(writtenFee)))
    refuse(m.catalogFeeUnsupported(COPILOT_FEE_TIERS));
  if (writtenFee && fee === null && !reallyCarried(g, 'feeTier')) ask(['range'], m.feeNotFound(writtenFee));
  if (fee !== null && !g.carried.has('feeTier') && !groundedFee(text, fee)) ask(['range'], m.feeNotFound(fee));
  // Agent turn: a tier the model typed never replaces the one the user wrote.
  if (fee !== null && writtenFee && !reallyCarried(g, 'feeTier') && canonicalDecimal(fee) !== canonicalDecimal(writtenFee)) ask(['range'], m.feeNotFound(fee));
  let range = '';
  if (a.rangeUnit === 'PERCENT' || a.rangeUnit === 'PRICE' || a.rangeUnit === 'TICK') {
    let view: CatalogPoolView;
    try {
      const token = (t: (typeof tokens)[number]) => ({ symbol: t.symbol, address: t.address!, decimals: t.decimals });
      view = catalogPoolView(chainOf(network), token(tokens[0]!), token(tokens[1]!), FEE_BPS[fee ?? '0.3']!);
    } catch { return refuse(m.catalogFeeUnsupported(COPILOT_FEE_TIERS)); }
    const units = { quote: view.quote, base: view.base }, poolName = `Uniswap v3 ${view.base}/${view.quote} ${fee ?? '0.3'}% (${label})`;
    const open = rangeQuestion(a, units, m, !!g.poolReads);
    if (open) ask(['range'], open.question, [], undefined, { code: open.code });
    let resolved: ResolvedRange, read: GoodRead | null;
    if (a.rangeUnit === 'PERCENT') {
      const percent = bandPercent(a, g, units);
      converted(g, poolName, () => percentValue(percent));
      const verified = requiredRead(view.ref, g, poolName);
      read = verified; resolved = converted(g, poolName, () => catalogPercentRange(view, verified, percent));
      notes.push(m.percentRangeIn(canonicalDecimal(percent), resolved.reference!, units.quote, units.base));
    } else {
      const { lower, upper } = explicitBounds(a, g, units, view.profile.tickSpacing);
      read = advisoryRead(view.ref, g, poolName);
      const current = read;
      resolved = converted(g, poolName, () => a.rangeUnit === 'PRICE' ? catalogPriceRange(view, lower, upper, current) : catalogTickRange(view, Number(lower), Number(upper), current));
    }
    notes.push(...rangeNotes(m, resolved, units, read, 'BLOCK'));
    range = ` ticks ${resolved.tickLower} to ${resolved.tickUpper}`;
  } else {
    // BUILD-P1: the full range is the default only when the user said nothing about a range, or asked for the full range itself. A range they wrote
    // (a percentage, bounds) that the interpreter did not report, or reported as the full range, is asked for, never replaced by the full range.
    // The full range counts as the user's only when written as a range ("full range", "faixa completa", or a bare "full" answering FloFi's
    // question) and not alongside another range in the same message ("not the full range, ±10%"); a later message's range replaces it.
    const latest = withoutExamples(g.latest ?? ''), deposits = a.deposits;
    const fullLatest = (FULL_WORDS.test(latest) || FULL_ANSWER.test(latest)) && !rangeWritten(latest.replace(new RegExp(FULL_WORDS.source, 'gi'), ' '), deposits);
    // Once FloFi has asked for the range, the answer decides it: words written before the question are not asked about again (no question loop).
    const written = rangeWritten(latest, deposits) || (!g.rangeAsked && rangeWritten(text, deposits));
    // Agent turn: the model's FULL is its reading only while the user wrote no other range.
    const full = a.rangeUnit === 'FULL' && (reallyCarried(g, 'range') || fullLatest || (FULL_WORDS.test(withoutExamples(text)) && !rangeWritten(latest, deposits)) ||
      (g.settled !== undefined && !written));
    if (!full && written) {
      const token = (t: (typeof tokens)[number]) => ({ symbol: t.symbol, address: t.address!, decimals: t.decimals });
      let units: Units = { quote: tokens[0]!.symbol, base: tokens[1]!.symbol };
      try { const view = catalogPoolView(chainOf(network), token(tokens[0]!), token(tokens[1]!), FEE_BPS[fee ?? '0.3']!); units = { quote: view.quote, base: view.base }; } catch { /* the pair's own order */ }
      ask(['range'], m.catalogRangeNeeded(units.quote, units.base, !!g.poolReads), [], undefined, { code: 'COPILOT_RANGE_REQUIRED' });
    }
    notes.push(m.fullRangeNote);
  }
  const slippage = slippageOf(a.slippageBps, ROBINHOOD_LIQUIDITY_DEFAULT_SLIPPAGE, g, notes, undefined, true);
  if (fee === null) notes.push(m.defaultFeeNote('0.3'));
  if (tokens.some(token => token.ether)) notes.push(m.wethNote);
  notes.push(m.catalogFundsNote(label));
  return { sentence: `add liquidity ${tokens[0]!.amount} ${tokens[0]!.symbol} and ${tokens[1]!.amount} ${tokens[1]!.symbol} on ${label}` +
    `${fee !== null ? ` fee ${fee}%` : ''}${range} slippage ${slippage} bps`, expect: 'ADD_CRYPTO_ACTION', notes };
}

function planComposition(actions: readonly CopilotAction[], g: Grounding, wallet: string | null): Plan {
  const m = copyOf(g);
  if (g.policy.catalog && actions.map(a => a.type).join('>') === 'SWAP>LIQUIDITY') return planSolanaComposition(actions[0] as CopilotSwapAction, actions[1] as CopilotLiquidityAction, g);
  if (actions.map(a => a.type).join('>') !== 'SUPPLY>BORROW>SWAP') return refuse(m.compositionUnsupported);
  const [supply, borrow, swap] = actions as [CopilotLendingAction, CopilotLendingAction, CopilotSwapAction];
  const notes: string[] = [];
  const missing: CopilotMissingField[] = [...(supply.amount === null || borrow.amount === null ? ['amount' as const] : []),
    ...(supply.asset === null || borrow.asset === null || swap.outputAsset === null ? ['asset' as const] : [])];
  if (missing.length) ask(missing, stillNeeds(m, missing, 'composition'));
  for (const network of new Set([supply.network, borrow.network, swap.network])) resolveNetwork(network, actionNetworks('lending_composition', g), g, 'composition', notes);
  if (needAsset(supply.asset, g, 'composition', 'asset').toUpperCase() !== 'USDC' || needAsset(borrow.asset, g, 'composition', 'asset').toUpperCase() !== 'USDC' ||
    (swap.inputAsset !== null && needAsset(swap.inputAsset, g, 'composition', 'inputAsset').toUpperCase() !== 'USDC')) refuse(m.compositionUnsupported);
  if (!['WETH', 'ETH'].includes(needAsset(swap.outputAsset, g, 'composition', 'outputAsset').toUpperCase())) refuse(m.compositionUnsupported);
  const supplied = amountOf(supply.amount, g, 'composition', 'supplyAmount'), borrowed = amountOf(borrow.amount, g, 'composition', 'borrowAmount');
  if (swap.amount !== null && canonicalDecimal(swap.amount) !== canonicalDecimal(borrowed)) refuse(m.swapUsesBorrowed);
  const slippage = slippageOf(swap.slippageBps, DEFAULT_SLIPPAGE, g, notes);
  const owners = [...new Set([supply.beneficiary, borrow.beneficiary].filter((v): v is string => v !== null).map(v => addressOf(v, g, 'beneficiary')!))];
  if (owners.length > 1) reject('COPILOT_OWNER_CONFLICT', m.sameOwner);
  if (!owners.length && !wallet) ask(['beneficiary'], stillNeeds(m, ['beneficiary'], 'composition'));
  if (!owners.length) notes.push(m.ownerNote(wallet!));
  if (swap.outputAsset?.toUpperCase() === 'ETH') notes.push(m.compositionWethNote);
  notes.push(m.debtNote);
  return { sentence: `compose supply ${supplied} USDC to Aave then borrow ${borrowed} USDC then swap borrowed USDC to WETH on Base Sepolia slippage ${slippage} bps` +
    `${owners.length ? ' owner ' + owners[0] : ''}`, expect: 'AUTHOR_LENDING', notes };
}

/** BUILD-FLOFI-UX-FIX-003: the Router amount ranges of the networks in scope (the public product names the mainnet route only). */
const routerRanges = () => (publicScope() ? ['mainnet'] as const : ['testnet', 'mainnet'] as const).map(network => {
  const option = ROUTER_NETWORK_OPTIONS[network], decimals = option.pair.source.decimals;
  return `${option.sourceLabel} → ${option.destinationLabel} ${formatTokenAmount(option.pair.minimumAmount, decimals)}–${formatTokenAmount(option.pair.maximumAmount, decimals)} USDC`;
}).join('; ');
/** A closed rejection code with deterministic copy; unknown codes are named, never explained by the model. */
export function copilotRejection(code: string, language: CopilotLanguage = 'EN'): Extract<CopilotOutcome, { kind: 'REJECTED' }> {
  const m = copilotCopy(language);
  return { kind: 'REJECTED', code, message: m.rejection[code] ?? solanaLendingCodeText(code, language) ?? jupiterPerpsCodeText(code, language)
    ?? (code === 'ROUTER_AMOUNT_OUT_OF_RANGE' ? m.routerAmountRange(routerRanges()) : m.couldNotPrepare) };
}

const publicScope = () => activeNetworkScope() === 'PUBLIC_MAINNET';
/** A written asset as the network's catalog spells it ("eth" → ETH on Base); as written when the network or the asset is not known. */
function assetLabel(value: string, network: CopilotNetwork | null | undefined): string {
  const found = network && network !== 'OTHER' ? lookupAsset(networkOfCopilot(network).key, value) : null;
  if (found?.kind === 'FOUND') return found.identity.symbol;
  return /^[a-z]{2,6}$/.test(value) ? value.toUpperCase() : value;
}
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001 (swap, bridge and lending reviews): on an agent turn the model's asset is its reading of the conversation, and
 * the existing literal reader (`copilot-asset-intent.ts`: a token written after its amount, or in the receiving role) is evidence of what the user
 * wrote. It never rewrites the model's reading. A written currency ("usd") stays a currency (the fiat question follows); a written token that
 * resolves on the action's network to a different token than the model typed is asked about; one the model left out is filled in. Words the
 * reader cannot resolve to a token are ignored: there the model's reading stands.
 */
function writtenAssetsKept(action: CopilotAction, g: Grounding): CopilotAction {
  if (g.policy.catalog !== true || action.type === 'LIQUIDITY') return action;
  // The steps of one request are checked together (`requestAssetLeftOut`): the asset written for one of them is not another's.
  if (g.requestNetworks) return action;
  const lending = action.type !== 'SWAP' && action.type !== 'BRIDGE' && action.type !== 'TRANSFER';
  const text = g.latest ?? g.text, m = copyOf(g);
  const input = explicitInputAsset(text, g.receiving === true, null);
  const outputs = action.type === 'SWAP' || action.type === 'BRIDGE' ? explicitOutputAssets(text, g.receiving === true, null) : [], output = outputs[0] ?? null;
  const slots: [key: string, field: CarriedField, written: string | null, network: CopilotNetwork | null, missing: CopilotAuthoringMissing][] = action.type === 'SWAP'
    ? [['inputAsset', 'inputAsset', input, action.network, 'inputAsset'], ['outputAsset', 'outputAsset', output, action.network, 'outputAsset']]
    : action.type === 'BRIDGE' ? [['asset', 'asset', input, action.sourceNetwork, 'asset'], ['outputAsset', 'outputAsset', output, action.destinationNetwork, 'outputAsset']]
      : [['asset', 'asset', input, action.network, 'asset']];
  let out = action as unknown as Record<string, unknown>;
  for (const [key, field, written, network, missing] of slots) {
    const typed = out[key] as string | null | undefined;
    // "Swap 10 USDC to ETH on Base and supply 50 USDC to Aave on Base": what the step receives is written as such, and the later one is another request's.
    if (key === 'outputAsset' && typed && outputs.some(other => sameToken(other, typed, network))) continue;
    if (!written || reallyCarried(g, field) || lexiconNamesAsset(g, written) || (typed && typed.toLowerCase() === written.toLowerCase())) continue;
    // "I want 0.01 ETH, about 25 USDC": what is spent is the token written right after the amount that is typed, whichever figure comes first.
    if (key !== 'outputAsset' && typed && action.amount !== null && figuresOf(text, canonicalDecimal(action.amount)).some(match => match[2] && !fiatReference(match[2]) && tokenNamed(typed, network, match[2], g.lexicon ?? []))) continue;
    // Native ETH on a lending step has its own question (Aave takes WETH, which the wallet must hold).
    if (lending && typed && /^weth$/i.test(typed) && /^(?:eth|ether)$/i.test(written)) continue;
    // "50 dólares em ETH, pagando com USDC": the currency says how much, and the token they pay with is written too.
    // "Deposit 500 reais and put it in Aave": the money was the funding's, which another call of this answer is, and says nothing of what the step spends.
    const currency = fiatReference(written);
    if (currency) { if ((!typed || !symbolNamed(text, typed)) && !(key !== 'outputAsset' && buysWith(currency) && purchaseBeside(g.beside)?.currency === currency.toLowerCase())) out = { ...out, [key]: written }; continue; }
    if (network === null || network === 'OTHER') continue;
    const identity = (value: string) => { const found = lookupAsset(networkOfCopilot(network).key, value); return found?.kind === 'FOUND' ? found.identity.symbol : null; };
    const known = identity(written);
    if (!known) continue;
    if (!typed) continue;
    const mine = typed === 'OTHER' ? null : identity(typed) ?? typed;
    if (mine !== null && mine.toUpperCase() === known.toUpperCase()) continue;
    ask([missing], m.tokenNotFound(typed), [...new Set([known, ...mine ? [mine] : []])]);
  }
  return out as unknown as CopilotAction;
}
/** Whether two ways to write a token are one on this network: the same letters in any case, or the same token of its catalog. */
const sameToken = (one: string, other: string, network: CopilotNetwork | null): boolean => { const symbol = (value: string) => { const found = network && network !== 'OTHER' ? lookupAsset(networkOfCopilot(network).key, value) : null; return (found?.kind === 'FOUND' ? found.identity.symbol : value).toUpperCase(); };
  return symbol(one) === symbol(other); };
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the same check for a request of several steps: a token of the fixed vocabulary (USDC, USDT, ETH, SOL…) the person wrote right
 * after an amount, that no step uses, with the tokens the steps do use. Null when every one is used.
 */
export function requestAssetLeftOut(actions: readonly CopilotAction[], text: string): { readonly written: string; readonly used: readonly string[] } | null {
  const written = [...new Set([...withoutIdentifiers(text).matchAll(/(?<![\w@.])\d+(?:[.,]\d+)*\s*([A-Za-z]{3,8})(?![\w.])/g)].flatMap(match => legacyAsset(match[1]!) ?? []))];
  if (!written.length) return null;
  const sides = actions.flatMap(action => action.type === 'LIQUIDITY' ? action.deposits.map(deposit => [deposit.asset, action.network] as const)
    : action.type === 'SWAP' ? [[action.inputAsset, action.network], [action.outputAsset, action.network]] as const
      : action.type === 'BRIDGE' ? [[action.asset, action.sourceNetwork], [action.outputAsset ?? action.asset, action.destinationNetwork]] as const : [[action.asset, action.network]] as const);
  const symbol = (value: string, network: CopilotNetwork | null) => { const found = network && network !== 'OTHER' ? lookupAsset(networkOfCopilot(network).key, value) : null; return found?.kind === 'FOUND' ? found.identity.symbol : null; };
  const used = [...new Set(sides.flatMap(([asset, network]) => asset && asset !== 'OTHER' ? [symbol(asset, network) ?? asset] : []))];
  // A token named by its contract may be any of them, and a side with no token yet is asked for by itself.
  if (used.some(asset => asset.includes('@')) || sides.some(([asset]) => !asset)) return null;
  const left = written.flatMap(asset => sides.map(([, network]) => symbol(asset, network)).find(value => value !== null) ?? []).find(known => !used.some(asset => asset.toUpperCase() === known.toUpperCase()));
  return left ? { written: left, used } : null;
}
/** The coins that go by the name of their network. */
export const COINS_OF: Readonly<Record<string, readonly string[]>> = { ETHEREUM: ['ETH', 'WETH'], SOLANA: ['SOL'], ARBITRUM: ['ARB'] };
const COIN_NETWORKS: readonly CopilotNetwork[] = NETWORK_IDS.filter(id => MAINNETS.has(id) && id !== 'ROBINHOOD');
const WORDS = /(?<![\p{L}\p{N}@._-])\p{L}[\p{L}\p{N}.]{1,23}(?![\p{L}\p{N}@_-])/gu;
const wordsOf = (text: string): readonly string[] => [...new Set((withoutIdentifiers(text).match(WORDS) ?? []).map(word => word.replace(/\.+$/, '')))];
/** What the person wrote and a typed request has something else in the place of: a token, or a network. */
export type WrittenInstead = { readonly kind: 'ASSET' | 'NETWORK'; readonly field: CopilotAuthoringMissing; readonly written: string; readonly typed: string };
/** The symbol FloFi's registry has for a token on a network, or null when it has none there. */
const knownToken = (value: string, network: CopilotNetwork | null): string | null => { const found = network && network !== 'OTHER' ? lookupAsset(networkOfCopilot(network).key, value) : null; return found?.kind === 'FOUND' ? found.identity.symbol : null; };
/** A token by its contract, or one from FloFi's own lists: nothing to compare with a word. */
const exactToken = (value: string): boolean => value.includes('@') || value.startsWith('0x') || value.length > 24;
/** One typed token, and where it is. `kept`: FloFi's own, from what is being changed. */
export type TypedToken = { readonly value: string | null | undefined; readonly network: CopilotNetwork | null; readonly kept?: boolean };
type SaidElsewhere = { readonly lexicon?: readonly LexiconEntry[]; /** The plan on screen, as text. */ readonly plan?: string; /** What the typed one takes the place of, as text: its token may be named to say that it goes. */ readonly before?: string;
  /** What another call of the same answer is about, as text: a token named for that one was not left out of this. */ readonly beside?: string };
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the typed token that stands in the place of one the person wrote, for a step of the plan, a goal, an alert or an automatic purchase alike. Both have to hold: a typed
 * token is written nowhere in the conversation and is not on screen, and the newest message writes one FloFi's registry knows that nothing typed uses. `also`: names the caller knows beside the registry.
 */
export function tokenInstead(typed: readonly TypedToken[], latest: string, said: string, { lexicon = [], plan = '', before = '', beside = '', lending = false, also = () => null }: SaidElsewhere & { readonly lending?: boolean; readonly also?: (word: string) => string | null } = {}): { readonly written: string; readonly typed: string; readonly at: number } | null {
  const used = new Set(typed.flatMap(({ value, network }) => value ? [(knownToken(value, network) ?? also(value) ?? value).toUpperCase()] : []));
  const left = tokensWritten(latest, typed.map(({ network }) => network), { lending, also }).find(symbol => !used.has(symbol.toUpperCase()) && !symbolNamed(before, symbol) && !symbolNamed(beside, symbol) && !(lending && symbol.toUpperCase() === 'ETH' && used.has('WETH')));
  if (left === undefined) return null;
  for (const [at, { value, network, kept }] of typed.entries()) {
    if (!value || value === 'OTHER' || kept || exactToken(value) || fiatReference(value)) continue;
    const symbol = knownToken(value, network) ?? also(value) ?? value;
    if (!tokenSaid(symbol, network, said, lexicon) && !symbolNamed(plan, symbol, true)) return { written: left, typed: symbol, at };
  }
  return null;
}
/** The tokens a message writes, by the symbol FloFi's registry has for each: on `places` first and then on any other network, as one that is not there ("link", on Base) was written all the same. */
function tokensWritten(text: string, places: readonly (CopilotNetwork | null)[], { lending = false, also = () => null }: { readonly lending?: boolean; readonly also?: (word: string) => string | null } = {}): readonly string[] {
  // A stock's ticker is often a word ("on", "now", "run"): there only one written as a ticker, or a token of the fixed vocabulary, is a token.
  const ticker = (word: string, network: CopilotNetwork | null) => network !== 'ROBINHOOD' || /^[A-Z0-9.]+$/.test(word) || Object.hasOwn(ASSET_MENTIONS, word.toUpperCase());
  const everywhere = [...new Set([...places, ...COIN_NETWORKS])];
  return wordsOf(text).flatMap(word => also(word) ?? (copilotNetworksMentioned(word).length || lending && lendingProtocolWord(word) ? [] : everywhere.flatMap(network => ticker(word, network) ? knownToken(word, network) ?? [] : []).slice(0, 1)));
}
/** Whether the words name a network, in any of the ways FloFi's registry knows it, a typing error of its name included. */
export const networkSaid = (network: CopilotNetwork, said: string, lexicon: readonly LexiconEntry[] = []): boolean =>
  [said, correctTypos(said).text].some(text => (copilotNetworksMentioned(text) as readonly string[]).includes(network)) || lexicon.length > 0 && (lexiconNamedNetworkIds(said, lexicon) as readonly string[]).includes(network);
/** Whether the words name a token typed for a network, by any name it is known by. One by its contract is checked where an address is. */
export const tokenNamed = (value: string, network: CopilotNetwork | null, said: string, lexicon: readonly LexiconEntry[] = []): boolean => exactToken(value) || tokenSaid(knownToken(value, network) ?? value, network, said, lexicon);
/** Whether two references are one token of these networks. */
export const oneToken = (one: string, on: CopilotNetwork | null, other: string, there: CopilotNetwork | null): boolean => (knownToken(one, on) ?? one).toUpperCase() === (knownToken(other, there) ?? other).toUpperCase();
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: a goal whose result is the very token the person holds, beside another token they wrote and the goal uses nowhere ("I have 50 USDC on Base and want SOL on Solana",
 * typed with USDC as what they want). Null when there is none.
 */
export function goalTokenLeft(held: TypedToken, wanted: TypedToken, latest: string, { before = '', beside = '', lending = false }: SaidElsewhere & { readonly lending?: boolean } = {}): string | null {
  if (!held.value || !wanted.value || exactToken(held.value) || exactToken(wanted.value) || !oneToken(held.value, held.network, wanted.value, wanted.network)) return null;
  return tokensWritten(latest, [wanted.network, held.network], { lending }).find(symbol => !oneToken(symbol, wanted.network, wanted.value!, wanted.network) && !symbolNamed(before, symbol) && !symbolNamed(beside, symbol)) ?? null;
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: nothing typed stands in the place of what the person wrote, however they said it ("flip 50 usdc into eth", "cambia 50 usdc a eth", "na real quero link"): the check of
 * `tokenInstead` for the steps of a request, and the same of their networks. It reads the registry and no sentence, so it is the same in every language. A token left out in whose place nothing stands
 * ("I also hold USDT"), and one read from another name ("dollars", "bitcoin", "the second one"), ask nothing. `kept`: the fields FloFi itself carried from the step that is changed. `before`: the request or
 * the step this one takes the place of, as text: what it had may be named to say that it goes ("the coin of Coinbase rather than ether").
 */
export function writtenInstead(actions: readonly CopilotAction[], latest: string, said: string, { kept = () => false, ...elsewhere }: SaidElsewhere & { readonly kept?: (field: CarriedField) => boolean } = {}): WrittenInstead | null {
  type Side = readonly [field: CarriedField & CopilotAuthoringMissing, value: string | null | undefined, network: CopilotNetwork | null];
  const sides = actions.flatMap((action): Side[] => action.type === 'LIQUIDITY' ? [] : action.type === 'SWAP' ? [['inputAsset', action.inputAsset, action.network], ['outputAsset', action.outputAsset, action.network]]
    : action.type === 'BRIDGE' ? [['asset', action.asset, action.sourceNetwork], ['outputAsset', action.outputAsset, action.destinationNetwork]] : [['asset', action.asset, action.network]]);
  const routes = actions.flatMap((action): Side[] => action.type === 'BRIDGE' ? [['sourceNetwork', action.sourceNetwork, action.sourceNetwork], ['destinationNetwork', action.destinationNetwork, action.destinationNetwork]] : [['network', action.network, action.network]]);
  const lending = actions.some(action => action.type === 'SUPPLY' || action.type === 'BORROW' || action.type === 'REPAY' || action.type === 'WITHDRAW');
  const instead = tokenInstead(sides.map(([field, value, network]) => ({ value, network, kept: kept(field) })), latest, said, { ...elsewhere, lending });
  if (instead) return { kind: 'ASSET', field: sides[instead.at]![0], written: instead.written, typed: instead.typed };
  const used = new Set(sides.flatMap(([, value, network]) => value ? [(knownToken(value, network) ?? value).toUpperCase()] : [])), { plan = '' } = elsewhere;
  // The same of a network. What the readers above find as one they compare themselves; a coin with its network's name is the coin where the request uses it.
  const readable = mentionedNetworks(latest);
  const away = copilotNetworksMentioned(latest).find(network => !readable.includes(network) && !routes.some(([, value]) => value === network) && !COINS_OF[network]?.some(coin => used.has(coin)));
  if (away !== undefined) for (const [field, value] of routes) {
    if (!value || value === 'OTHER' || kept(field) || copilotNetworksMentioned(`${said}\n${plan}`).includes(value as Network)) continue;
    return { kind: 'NETWORK', field, written: COPILOT_NETWORK_LABEL[away], typed: COPILOT_NETWORK_LABEL[value as Network] };
  }
  return null;
}
const lendingProtocolWord = (word: string): boolean => { const { aave, protocols } = lendingProtocolsWritten(word); return aave || protocols.length > 0; };
/** Whether the person called a token anything it is known by: its symbol, its name, their own word for it, the coin it wraps when that is bitcoin, or the currency it stands for. */
function tokenSaid(symbol: string, network: CopilotNetwork | null, said: string, lexicon: readonly LexiconEntry[]): boolean {
  if (symbolNamed(said, symbol, true) || symbol === 'ETH' && (NATIVE_ETH_NAMED.test(said) || /\bethereum\b/i.test(said)) || symbol === 'SOL' && ASSET_MENTIONS.SOL.test(said) || symbol === 'USDT' && ASSET_MENTIONS.USDT.test(said)
    || symbol === 'WETH' && /\bwrapped\b/i.test(said) || /BTC/i.test(symbol) && /\b(?:btc|bitcoin)\b/i.test(said) || lexicon.length > 0 && lexiconAssets(said, lexicon).some(match => match.asset === symbol.toUpperCase())) return true;
  if (network === null || network === 'OTHER') return false;
  const key = networkOfCopilot(network).key, found = resolveAssetReference(networkOfCopilot(network).chain, symbol);
  if (found.kind === 'FOUND' && nameNamed(said, found.asset)) return true;
  return [...wordsOf(said).filter(word => !copilotNetworksMentioned(word).length), ...['$', '€', 'R$'].filter(sign => said.includes(sign))].some(word => { const meant = lookupAsset(key, word);
    return meant.kind === 'FOUND' && meant.identity.symbol === symbol || (meant.kind === 'FIAT' || meant.kind === 'AMBIGUOUS') && meant.candidates.includes(symbol); });
}
/** BUILD-FLOFI-UX-FIX-003: the amount a single bridge or swap request says the user wants to receive, from the request's own words. */
function receivedAmount(action: CopilotAction, g: Grounding): DestinationAmount | null {
  if (g.policy.catalog !== true || (g.explicitAssets === false && g.settled === undefined) || g.receiving !== true || (action.type !== 'BRIDGE' && action.type !== 'SWAP')) return null;
  return destinationAmounts(g.text, sentAsset(action)).at(-1) ?? null;
}
const sentAsset = (action: CopilotAction): string | null => action.type === 'SWAP' ? action.inputAsset : action.type === 'LIQUIDITY' ? null : action.asset;
function exactInputNote(wanted: DestinationAmount, action: CopilotAction, g: Grounding): string {
  const output = action.type === 'BRIDGE' ? action.outputAsset ?? null : action.type === 'SWAP' ? action.outputAsset : null;
  const network = action.type === 'BRIDGE' ? action.destinationNetwork : action.type === 'SWAP' ? action.network : null;
  // The token the user settled on ("usdc" after FloFi asked what "usd" meant), else the one written with the amount.
  const asset = output && output !== 'OTHER' && !fiatReference(output) ? output : wanted.asset;
  // A number with one reading is shown canonically; one with several ("1,000") exactly as written, never a reading FloFi chose.
  const readings = amountReadings(wanted.written);
  return copyOf(g).exactInputNote(readings.length === 1 ? readings[0]! : wanted.written, assetLabel(asset, network));
}
/**
 * The amount question of a bridge or swap names the asset sent ("How much ETH would you like to send?") once everything else is known (public
 * product), and is preceded by the exact-input explanation when the request stated an amount to receive.
 */
function amountQuestion(outcome: CopilotOutcome, action: CopilotAction, wanted: DestinationAmount | null, g: Grounding): CopilotOutcome {
  if (outcome.kind !== 'CLARIFICATION' || !outcome.missing.includes('amount') || (action.type !== 'BRIDGE' && action.type !== 'SWAP')) return outcome;
  const m = copyOf(g), sent = action.type === 'BRIDGE' ? action.asset : action.inputAsset, network = action.type === 'BRIDGE' ? action.sourceNetwork : action.network;
  let question = outcome.question;
  // Only FloFi's generic "still needs the amount" question is reworded; an ambiguity or not-found question keeps its own explanation.
  const subject = action.type === 'SWAP' ? 'swap' : 'bridge';
  if (publicScope() && outcome.missing.length === 1 && sent && sent !== 'OTHER' && !fiatReference(sent) && outcome.question === stillNeeds(m, ['amount'], subject))
    question = m.howMuchToSend(assetLabel(sent, network), subject);
  return { ...outcome, question: wanted ? `${exactInputNote(wanted, action, g)} ${question}` : question };
}

/** Where a text writes an amount in digits, each time with the word right after it ("USDC.e" is one word, and the dot that ends a sentence is none of it). */
const figuresOf = (text: string, amount: string) => [...withoutIdentifiers(text).matchAll(/(?<![\p{L}\d.,$€£])(\d(?:[\d.,]*\d)?)(?:[^\S\n]*(\p{L}[\p{L}\d]*(?:\.[\p{L}\d]+)*))?/gu)].filter(match => amountReadings(match[1]!).includes(amount));
/** The parts of a whole people name, by how many of them make it, and "1/4". What stands before one says how many, as before "horas" ("dois terços", "dos tercios", "three quarters"). */
const PART = /(?<![\p{L}\d./])(\d{1,2})\s?\/\s?(\d{1,2})(?![\p{L}\d./])|(?:(?<![\p{L}\d])([\p{L}\d]+)\s+)?(?<![\p{L}\d]|\bpor )(?:(half|halve|metade|meia|meio|mitad|media|medio)|(third|terco|tercio)|(quarter|quarto|cuarto))s?(?![\p{L}\d]|\s+(?:a\s+|one\s+)?(?:percent|por\s?(?:cento|ciento))\b)/gu;
const partsWritten = (text: string): readonly number[] => [...text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().matchAll(PART)].flatMap(([, over, under, many = '', half, third]) => {
  const of = under ? Number(under) : half ? 2 : third ? 3 : 4, count = over ? Number(over) : Number(spokenNumbers(`${many} horas`).at(-1)?.value ?? (/^\d+$/.test(many) ? many : 1));
  return count > 0 && count < of ? [100 * count / of] : [];
});
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: whether the person wrote the percentage a call was typed with, in figures or in words ("50%", "half", "um terço", "cincuenta por ciento", or a figure on its own): in this
 * request, or earlier in the conversation when the request writes none. A figure that counts something else ("50 USDC") is no percentage.
 */
export function percentWritten(value: string, request: string, said: string): boolean {
  // A third has no exact percentage: 33, 33.3 and 33.33 are all it.
  const writes = (text: string) => spokenNumbers(text).some(number => number.percent && number.value === value) || partsWritten(text).some(part => Math.abs(part - Number(value)) < (Number.isInteger(part * 100) ? 1e-9 : 1)) || figuresOf(text, value).some(match => !match[2] || match[2].toLowerCase() === 'pct');
  return writes(request) || !spokenNumbers(request).some(number => number.percent) && !partsWritten(request).length && writes(said);
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the token the person wrote right after the figure of a typed amount ("50 usdc", "0.1 ETH") where the step spends another one: the two sides were read the other way round, or
 * the figure is what they want to receive. It looks at a figure and the word beside it, and at no sentence. The word has to be the token the step receives, one of the fixed vocabulary, or a ticker written
 * as one; a figure that also stands alone, or beside what the step spends, says nothing.
 */
function amountOfAnother(action: CopilotAction, g: Grounding): { readonly figure: string; readonly written: string; readonly typed: string; readonly receives: boolean } | null {
  const typed = sentAsset(action);
  if (action.type === 'LIQUIDITY' || action.amount === null || !typed || typed === 'OTHER' || exactToken(typed) || reallyCarried(g, 'amount')) return null;
  const network = action.type === 'BRIDGE' ? action.sourceNetwork : action.network, output = action.type === 'SWAP' || action.type === 'BRIDGE' ? action.outputAsset ?? null : null, amount = canonicalDecimal(action.amount);
  // "On Base, pay with tether", after "swap 100 USDC to ETH": the token of a later message stands.
  const written = g.newestAmounts ?? g.latest ?? g.text;
  if (g.latest && g.latest !== written && tokenNamed(typed, network, g.latest, g.lexicon ?? [])) return null;
  const beside = figuresOf(written, amount);
  const tokens = beside.map(match => { const word = match[2] ?? '', symbol = knownToken(word, network) ?? (Object.hasOwn(ASSET_MENTIONS, word.toUpperCase()) ? word.toUpperCase() : null);
    return symbol && !fiatReference(word) && (output && oneToken(symbol, network, output, network) || Object.hasOwn(ASSET_MENTIONS, symbol.toUpperCase()) || /^[A-Z0-9]{3,}$/.test(word)) ? { figure: match[1]!, word, symbol } : null; });
  const [first] = tokens;
  if (!first || tokens.includes(null) || beside.some(match => match[2] && tokenNamed(typed, network, match[2], g.lexicon ?? []))) return null;
  // Aave takes WETH for the ETH they name: that has its own question.
  if (action.type !== 'SWAP' && action.type !== 'BRIDGE' && action.type !== 'TRANSFER' && /^W?ETH$/i.test(typed) && /^W?ETH$/i.test(first.symbol)) return null;
  return { figure: `${first.figure} ${first.symbol}`, written: first.symbol, typed: knownToken(typed, network) ?? typed, receives: output !== null && tokenNamed(output, network, first.word, g.lexicon ?? []) };
}

/**
 * One validated action (or the lending composition) → the canonical sentence Flofi would type, or the clarification,
 * refusal or rejection that stops it. Pure. Values come only from the grounding context.
 */
export function planCopilotActions(actions: readonly CopilotAction[], composition: boolean, g: Grounding, wallet: string | null):
  { readonly kind: 'PLAN'; readonly plan: Plan } | Exclude<CopilotOutcome, { kind: 'PROPOSAL' }> {
  if (typedTurn(g) && actions.length === 1) g = { ...g, spends: sentAsset(actions[0]!), spendsOn: actions[0]!.type === 'BRIDGE' ? actions[0]!.sourceNetwork : actions[0]!.network };
  try {
    for (const candidate of actions) { testNetworkGuard(candidate, g); fiatGuard(candidate, g); }
    if (composition) return { kind: 'PLAN', plan: planComposition(actions, g, wallet) };
    let action = g.policy.catalog && g.explicitAssets !== false ? groundExplicitAssets(actions[0]!, g.latest ?? g.text, g.lexicon, g.receiving === true) : actions[0]!;
    if (g.settled) action = writtenAssetsKept(action, g);
    // Whatever the words around it: a token or a network the person wrote is never exchanged for one they did not.
    const instead = typedTurn(g) && g.policy.catalog === true ? writtenInstead([action], g.latest ?? g.text, userWords(g), { kept: field => reallyCarried(g, field), lexicon: g.lexicon ?? [], plan: g.plan ?? '', before: g.before ?? '', beside: g.beside ?? '' }) : null;
    if (instead) ask([instead.field], instead.kind === 'ASSET' ? copyOf(g).tokenNotFound(instead.typed) : copyOf(g).realFundsWhichNetwork(instead.typed), [instead.written, instead.typed]);
    fiatGuard(action, g);
    // A percentage alone never grounds a model-supplied token quantity. A subsequent exact answer can have the same digits.
    if ((action.type === 'SWAP' || action.type === 'BRIDGE' || action.type === 'SUPPLY' || typedTurn(g) && action.type !== 'LIQUIDITY') && action.amount !== null &&
      !reallyCarried(g, 'amount') && percentOnlyAmount(g.text, action.amount)) action = { ...action, amount: null };
    if (g.policy.catalog && action.type === 'LIQUIDITY' && action.funding === 'SWAP_OUTPUT') return { kind: 'PLAN', plan: planSolanaComposition(null, action, g) };
    // BUILD-FLOFI-UX-FIX-003: "bridge ETH to 1 USDC" states what the user wants to receive. That number is never the amount sent (every provider
    // FloFi uses quotes the amount sent), so FloFi asks for the amount to send and says why it cannot target the received amount exactly.
    const wanted = receivedAmount(action, g);
    if (wanted && (action.type === 'BRIDGE' || action.type === 'SWAP') && action.amount !== null && !reallyCarried(g, 'amount') &&
      !groundedAmount(withoutDestinationAmounts(g.text, sentAsset(action)), action.amount)) action = { ...action, amount: null };
    const other = !wanted && typedTurn(g) && g.policy.catalog === true ? amountOfAnother(action, g) : null, copy = AGENT_COPY[g.policy.language];
    if (other) ask([action.type === 'SWAP' ? 'inputAsset' : 'asset'], other.receives ? copy.paysOrReceives(other.figure) : copy.whichToken([other.written, other.typed]), other.receives ? [] : [other.written, other.typed]);
    try {
      const plan = action.type === 'SWAP' ? planSwap(action, g) : action.type === 'BRIDGE' ? planBridge(action, g)
        : action.type === 'LIQUIDITY' ? planLiquidity(action, g) : action.type === 'TRANSFER' ? planTransfer(action, g) : planLending(action, g, wallet);
      return { kind: 'PLAN', plan: wanted ? { ...plan, notes: [exactInputNote(wanted, action, g), ...plan.notes] } : plan };
    } catch (stop) {
      if (stop instanceof Stop) throw new Stop(amountQuestion(stop.outcome, action, wanted, g));
      throw stop;
    }
  } catch (cause) {
    if (cause instanceof Stop) return cause.outcome as Exclude<CopilotOutcome, { kind: 'PROPOSAL' }>;
    return copilotRejection('COPILOT_CONVERSION_FAILED', g.policy.language);
  }
}
/** The canonical sentence → the exact grammar → the planned authoring Command at the current revision, or a rejection. */
export function proposalFromPlan(plan: Plan, input: Omit<CopilotConversion, 'userText'>, language: CopilotLanguage = 'EN'): CopilotOutcome {
  let command: Command;
  try { command = parseLocalCommand(plan.sentence, input.workflow, input.context, input.wallet); }
  catch (cause) {
    const code = cause instanceof Error && /^[A-Z][A-Z0-9_]{2,80}$/.test(cause.message) ? cause.message : 'COPILOT_SENTENCE_UNMATCHED';
    return copilotRejection(code, language);
  }
  // Defense in depth: the sentence must have produced exactly the planned authoring command at the current revision.
  if (command.type !== plan.expect || command.source !== 'CHAT' || command.baseRevision !== input.workflow.revision) return copilotRejection('COPILOT_COMMAND_MISMATCH', language);
  return { kind: 'PROPOSAL', command, sentence: plan.sentence, notes: [...new Set(plan.notes)] };
}

/**
 * Untrusted intent → existing typed `Command`, or a clarification / unsupported / rejected outcome. Pure: it reads the
 * workflow only for its revision and the existing grammar's checks, and never mutates state. `userText` is the user's
 * own messages in the current clarification thread, used for grounding.
 */
export function copilotIntentToCommand(raw: unknown, input: CopilotConversion): CopilotOutcome {
  let intent;
  try { intent = parseCopilotIntent(raw); } catch (cause) { return copilotRejection(cause instanceof CopilotIntentError ? cause.message : 'COPILOT_INTENT_INVALID'); }
  const text = typeof input.userText === 'string' ? input.userText : '';
  const m = copilotCopy('EN');
  if (intent.kind === 'UNSUPPORTED') return { kind: 'UNSUPPORTED', message: safeCopilotProse(intent.reason) ?? m.cannotAuthor };
  if (intent.kind === 'CLARIFICATION_REQUIRED') return { kind: 'CLARIFICATION', missing: intent.missing,
    question: safeCopilotProse(intent.question) ?? stillNeeds(m, intent.missing.length ? intent.missing : ['amount'], 'request'),
    options: intent.options.flatMap(option => safeCopilotProse(option) ?? []) };
  const planned = planCopilotActions(intent.kind === 'COMPOSITION' ? intent.actions : [intent.action], intent.kind === 'COMPOSITION',
    { text, carried: NOTHING_CARRIED, policy: V1_POLICY }, input.wallet);
  return planned.kind === 'PLAN' ? proposalFromPlan(planned.plan, input) : planned;
}

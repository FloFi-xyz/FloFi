// SPDX-License-Identifier: Apache-2.0
import { Ajv, type ValidateFunction } from "ajv";
import { parseJsonBytes } from "@defi-workflow-engine/workflow-contracts";
import type {
  AuthorizationMode,
  ExecutionKind,
} from "./capabilities.js";
import { actionRegistrySchema, type ActionRegistry } from "./schemas.js";

export { actionRegistrySchema } from "./schemas.js";
export { referenceRegistry } from "./reference-registry.js";
export { baseAssetRegistry } from "./base-assets.js";
export { NORA_BRS, NORA_BRS_CHAINS, NORA_BRS_SOURCE, isNoraBrs, registeredStablecoinCurrency } from "./nora-brs.js";
export type { StablecoinCurrency } from "./nora-brs.js";
export { LAYERZERO_V2_ENDPOINT, LAYERZERO_V2_EIDS, LAYERZERO_V2_SOLANA_ENDPOINT, LAYERZERO_V2_SOURCE, NORA_BRS_OFT_DEPLOYMENTS, NORA_BRS_OFT_ENFORCED_OPTIONS, NORA_BRS_OFT_PEERS,
  NORA_BRS_OFT_ROUTES, OFT_MSG_TYPE_SEND, layerZeroOftRefusal, noraBrsOftRoute } from "./nora-brs-oft.js";
export type { NoraBrsEvmOft, NoraBrsOftDeployment, NoraBrsOftRoute, NoraBrsSolanaOft } from "./nora-brs-oft.js";
export { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS, solanaTokenByMint } from "./jupiter-solana.js";
export type { SolanaToken, SolanaTokenSymbol } from "./jupiter-solana.js";
export { ORCA_WHIRLPOOLS_DEVNET, SOLANA_DEVNET_CHAIN, SOLANA_DEVNET_TOKENS, solanaDevnetTokenByMint } from "./solana-devnet.js";
export type { SolanaDevnetToken, SolanaDevnetTokenSymbol } from "./solana-devnet.js";
export { SOLANA_SWAP_RUNTIMES, SOLANA_TOKEN_MAXIMUM_AMOUNT, solanaMintLabel, solanaSwapRuntime, solanaSwapTokenOn, solanaTokenOn } from "./solana-swap-runtimes.js";
export type { SolanaSwapRuntime, SolanaSwapToken } from "./solana-swap-runtimes.js";
export { SAFE_ACCOUNT_EXTENSIONS, SAFE_MINT_EXTENSIONS, SOLANA_DEVNET_TRANSFER, SOLANA_MAINNET_TRANSFER, SOLANA_TRANSFER_PROFILES, TOKEN_2022_EXTENSIONS,
  solanaTransferAsset, solanaTransferProfile } from "./solana-transfer.js";
export type { SolanaTransferAsset, SolanaTransferProfile } from "./solana-transfer.js";
export { SOLANA_BATCH_PAYMENT, solanaBatchPaymentAsset, solanaBatchPaymentComputeCap } from "./solana-batch-payment.js";
export { capabilityDeclares } from "./capabilities.js";
export { CROSSCHAIN_ROUTER_BASE_ARBITRUM, CROSSCHAIN_ROUTER_BASE_SEPOLIA_ARBITRUM_SEPOLIA, CROSSCHAIN_ROUTER_PROFILES, routerProfileFor,
  CROSSCHAIN_ROUTER_BASE_ROBINHOOD, CROSSCHAIN_ROUTER_ROBINHOOD_BASE, CROSSCHAIN_ROUTER_ARBITRUM_ROBINHOOD, CROSSCHAIN_ROUTER_ROBINHOOD_ARBITRUM,
  CROSSCHAIN_ROUTER_ARBITRUM_BASE } from "./crosschain-router.js";
export type { CrossChainRouterProfile, RouterProfile } from "./crosschain-router.js";
export { ROBINHOOD_CHAIN_MAINNET, ROBINHOOD_CHAIN_TESTNET, ROBINHOOD_NETWORKS, ROBINHOOD_PROTOCOL_AVAILABILITY,
  robinhoodNetwork, robinhoodDeploymentStatus, robinhoodAddChainParameters, robinhoodExpectedCode, ROBINHOOD_TESTNET_TRANSFER, ROBINHOOD_MAINNET_TRANSFER } from "./robinhood-chain.js";
export type { RobinhoodNetwork, RobinhoodNetworkKey, RobinhoodContract, RobinhoodDeploymentStatus,
  RobinhoodProtocolAvailability } from "./robinhood-chain.js";
export { COMPOSITION_BINDINGS, SOLANA_DEVNET_SWAP_LIQUIDITY, compositionBindingFor, readBoundComposition, isBoundComposition, bindCompositionConsumer,
  unbindCompositionConsumer, projectCompositionProducer, projectCompositionConsumer, compositionCap } from "./composition-bindings.js";
export type { CompositionBinding, BoundComposition } from "./composition-bindings.js";
export { executionCapabilityRegistry, executionEnvironments, capabilityDimensions,
  resolveNodeCapability, resolveWorkflowCapability } from "./execution-capabilities.js";
export type { ExecutionCapabilityProfile, ExecutionEnvironment, CapabilityDimension, CapabilityFlags,
  CapabilityBlocker, CapabilityBlockerCode, CapabilityRequirement, CapabilityRuntime,
  CapabilityRequest, NodeCapability, WorkflowCapability, EvidenceMaturity } from "./execution-capabilities.js";
export type { ActionRegistry } from "./schemas.js";
export type { ActionDefinition } from "./actions.js";
export type {
  AuthorizationMode,
  CapabilityDeclaration,
  ExecutionKind,
} from "./capabilities.js";

type DeepReadonly<T> = T extends readonly (infer Element)[]
  ? readonly DeepReadonly<Element>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
    : T;

export type ImmutableActionRegistry = DeepReadonly<ActionRegistry>;

// BUILD-FLOFI-PERFORMANCE-001: compiled on first use and kept, not at import (every server function reaching the registry paid it). Same
// options and schema; a schema Ajv refuses fails closed at every validation (each attempt builds a fresh Ajv, which checks the schema again),
// and test/registry.test.ts validates through it.
let compiledStructure: ValidateFunction<ActionRegistry> | undefined;
const validateStructure = (value: unknown): value is ActionRegistry => (compiledStructure ??= new Ajv({
  strict: true,
  allErrors: true,
  coerceTypes: false,
  removeAdditional: false,
  useDefaults: false,
}).compile<ActionRegistry>(actionRegistrySchema))(value);

function uniqueNames(values: readonly { name: string }[]): boolean {
  return new Set(values.map((value) => value.name)).size === values.length;
}

/**
 * Validates an existing object. This API cannot detect duplicates discarded by
 * an earlier JSON parser; untrusted serialized input must use the byte API.
 */
export function validateActionRegistry(value: unknown): value is ActionRegistry {
  if (!validateStructure(value)) return false;

  if (
    new Set(value.actions.map((action) => action.id)).size !==
      value.actions.length ||
    new Set(value.capabilities.map((capability) => capability.id)).size !==
      value.capabilities.length
  ) {
    return false;
  }

  for (const action of value.actions) {
    const capability = value.capabilities.find(
      (candidate) =>
        candidate.id === action.requiredCapability.id &&
        candidate.version === action.requiredCapability.version,
    );

    if (
      capability === undefined ||
      !uniqueNames(action.inputs) ||
      !uniqueNames(action.outputs) ||
      action.executionKinds.some(
        (kind) => !capability.executionKinds.includes(kind),
      ) ||
      action.authorizationModes.some(
        (mode) => !capability.authorizationModes.includes(mode),
      )
    ) {
      return false;
    }

    const { minInputAmountUnits, maxInputAmountUnits } = action.constraints;
    if (
      minInputAmountUnits !== undefined &&
      maxInputAmountUnits !== undefined &&
      BigInt(minInputAmountUnits) > BigInt(maxInputAmountUnits)
    ) {
      return false;
    }
  }

  return true;
}

function freezeRecursively<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeRecursively(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}

/** Raw duplicate-key and Unicode guards run before Ajv/object validation. */
export function parseActionRegistryBytes(
  bytes: Uint8Array,
): ImmutableActionRegistry {
  const value = parseJsonBytes(bytes);
  if (!validateActionRegistry(value)) {
    throw new Error("Invalid action registry");
  }
  return freezeRecursively(value);
}

export function getActionDefinition(
  registry: ImmutableActionRegistry,
  actionId: string,
): ImmutableActionRegistry["actions"][number] | undefined {
  return registry.actions.find((action) => action.id === actionId);
}

export interface ActionCompatibilityRequest {
  readonly actionId: string;
  readonly actionVersion: string;
  readonly capabilityId: string;
  readonly capabilityVersion: string;
  readonly executionKind: ExecutionKind;
  readonly authorizationMode: AuthorizationMode;
}

export type CompatibilityIssue =
  | "UNKNOWN_ACTION"
  | "ACTION_VERSION_MISMATCH"
  | "CAPABILITY_MISMATCH"
  | "UNSUPPORTED_EXECUTION_KIND"
  | "UNSUPPORTED_AUTHORIZATION_MODE";

export interface ActionCompatibilityResult {
  readonly compatible: boolean;
  readonly issues: readonly CompatibilityIssue[];
  readonly enforcement: "NOT_ENFORCED";
  readonly executable: false;
}

/** Checks declarations only; a compatible result grants no execution authority. */
export function checkActionCompatibility(
  registry: ImmutableActionRegistry,
  request: ActionCompatibilityRequest,
): ActionCompatibilityResult {
  const issues: CompatibilityIssue[] = [];
  const action = getActionDefinition(registry, request.actionId);

  if (action === undefined) {
    issues.push("UNKNOWN_ACTION");
  } else {
    if (action.version !== request.actionVersion) {
      issues.push("ACTION_VERSION_MISMATCH");
    }

    const capability = registry.capabilities.find(
      (candidate) =>
        candidate.id === request.capabilityId &&
        candidate.version === request.capabilityVersion,
    );

    if (
      capability === undefined ||
      action.requiredCapability.id !== request.capabilityId ||
      action.requiredCapability.version !== request.capabilityVersion
    ) {
      issues.push("CAPABILITY_MISMATCH");
    }

    if (
      !action.executionKinds.includes(request.executionKind) ||
      (capability !== undefined &&
        !capability.executionKinds.includes(request.executionKind))
    ) {
      issues.push("UNSUPPORTED_EXECUTION_KIND");
    }

    if (
      !action.authorizationModes.includes(request.authorizationMode) ||
      (capability !== undefined &&
        !capability.authorizationModes.includes(request.authorizationMode))
    ) {
      issues.push("UNSUPPORTED_AUTHORIZATION_MODE");
    }
  }

  return Object.freeze({
    compatible: issues.length === 0,
    issues: Object.freeze(issues),
    enforcement: "NOT_ENFORCED",
    executable: false,
  });
}

export * from './aave-v3-testnet.js';
export * from './aave-v3-reserves.generated.js';
export * from './aave-v3-reserves-avalanche.generated.js';
export * from './orca-liquidity-devnet.js';
export * from './orca-liquidity-mainnet.js';
export * from './orca-liquidity-profiles.js';
export * from './meteora-liquidity-mainnet.js';
export * from './uniswap-v3-base-sepolia.js';

export * from './lending-base-sepolia.js';
export * from './ethereum-sepolia.js';
export * from './native-transfer.js';
export * from './uniswap-v3-ethereum-sepolia.js';
export * from './uniswap-liquidity-profiles.js';
export * from './asset-registry.js';
export * from './robinhood-stock-tokens.js';
export * from './uniswap-v3-robinhood.js';
export * from './base-chain.js';
export * from './base-token-list.js';
export * from './arbitrum-chain.js';
export * from './avalanche-chain.js';
export * from './ethereum-chain.js';
export * from './ethereum-token-list.js';
export * from './arbitrum-token-list.js';
export * from './avalanche-token-list.js';
export * from './uniswap-token-list.js';
export * from './token-list-networks.js';
export * from './evm-network-profiles.js';
export * from './network-capabilities.js';
export * from './capability-discovery.js';
export * from './asset-logos.js';
export * from './asset-logo-rules.js';
export * from './uniswap-v3-catalog.js';
export * from './uniswap-v3-base.js';
export * from './uniswap-catalog-networks.js';
export * from './uniswap-v3-arbitrum.js';
export * from './uniswap-v3-avalanche.js';

export * from './uniswap-v3-ethereum.js';

export { ETHEREUM_ROUTER_DEPLOYMENTS, ETHEREUM_ROUTER_NETWORKS, type EthereumRouterNetwork } from './crosschain-router.js';
export { RELAY_ROUTER_V3_2, RELAY_SETTLEMENT_EXECUTORS, UNIVERSAL_ROUTER_DEPLOYMENT, universalEvmDeployment, type UniversalEvmDeployment, type UniversalRouterDeployment, type UniversalSolanaDeployment } from './universal-router.js';
export * from './solana-lending.js';
// BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perpetuals on Solana mainnet-beta (official Perps API, owner-signed).
export * from './jupiter-perps.js';

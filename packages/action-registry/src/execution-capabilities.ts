// SPDX-License-Identifier: Apache-2.0
import {AVALANCHE_REGISTERED,BITCOIN_MAINNET,isLendingComposition,readLendingComposition} from '@defi-workflow-engine/workflow-contracts';
import {AAVE_V3_BASE_SEPOLIA as lendingAave} from './aave-v3-testnet.js';
import {LENDING_BASE_SEPOLIA as lendingUni} from './lending-base-sepolia.js';
/** BUILD-011D-1: execution support is distinct from declarative action compatibility. */
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import type { AuthorizationMode, ExecutionKind } from './capabilities.js';
import { robinhoodDeploymentStatus } from './robinhood-chain.js';
import { isBoundComposition } from './composition-bindings.js';

export const executionEnvironments = ['MOCK', 'LOCAL_FORK', 'PUBLIC_TESTNET', 'MAINNET'] as const;
export type ExecutionEnvironment = typeof executionEnvironments[number];
export const capabilityDimensions = ['AUTHOR', 'QUOTE_OR_READ', 'SIMULATE', 'REVIEW', 'AUTHORIZE', 'EXECUTE', 'RECONCILE', 'RECOVER', 'EVIDENCE'] as const;
export type CapabilityDimension = typeof capabilityDimensions[number];
export type EvidenceMaturity = 'MOCKED' | 'FORK_REPRODUCED' | 'TESTNET_EXECUTED' | 'MAINNET_EXECUTED';
export type CapabilityBlockerCode = 'UNKNOWN_ACTION' | 'ADAPTER_NOT_AVAILABLE' | 'ADAPTER_VERSION_UNSUPPORTED' |
  'CHAIN_NOT_SUPPORTED' | 'ENVIRONMENT_NOT_SUPPORTED' | 'ACTION_TEMPLATE_ONLY' | 'PUBLIC_EXECUTION_NOT_ENABLED' |
  'MAINNET_EXECUTION_NOT_ENABLED' | 'RUNTIME_UNAVAILABLE' | 'AUTHORIZATION_MODE_UNSUPPORTED' |
  'WALLET_NOT_CONNECTED' | 'WRONG_WALLET_CHAIN' | 'ARTIFACTS_MISSING' | 'ARTIFACTS_STALE' |
  'SIMULATION_REQUIRED' | 'AUTHORIZATION_REQUIRED' | 'CAPABILITY_NOT_IMPLEMENTED' | 'PROTOCOL_NOT_DEPLOYED' | 'COMPOSITION_UNSUPPORTED';
export type CapabilityBlocker = { readonly nodeId: string; readonly dimension: CapabilityDimension; readonly code: CapabilityBlockerCode };
export type CapabilityFlags = Readonly<Record<CapabilityDimension, boolean>>;
export type CapabilityRequirement = 'FORK_RUNTIME' | 'INJECTED_WALLET' | 'QUOTE_PROVIDER' | 'REVIEWED_ARTIFACTS';
export type ExecutionCapabilityProfile = {
  readonly actionType: string; readonly adapterId: string; readonly adapterVersion: string;
  readonly chainId: string; readonly environment: ExecutionEnvironment;
  readonly executionKind: ExecutionKind | null; readonly authorizationModes: readonly AuthorizationMode[];
  readonly capabilities: CapabilityFlags; readonly requirements: readonly CapabilityRequirement[];
  /** Demonstrated ceiling for this exact path, never inferred from the implementation flags. */
  readonly evidenceMaturity: EvidenceMaturity | null;
};
type DeepReadonly<T> = T extends readonly (infer U)[] ? readonly DeepReadonly<U>[] :
  T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;
type Node = DeepReadonly<SemanticWorkflow['nodes'][number]>;
type WorkflowLike = { readonly nodes: readonly Node[]; readonly resourceEdges?: readonly DeepReadonly<SemanticWorkflow['resourceEdges'][number]>[] };
const flags = (enabled: readonly CapabilityDimension[]): CapabilityFlags => Object.freeze(Object.fromEntries(
  capabilityDimensions.map(dimension => [dimension, enabled.includes(dimension)])) as Record<CapabilityDimension, boolean>);
const author = flags(['AUTHOR']);
const mock = flags(['AUTHOR', 'QUOTE_OR_READ', 'SIMULATE', 'REVIEW', 'AUTHORIZE', 'EXECUTE', 'RECONCILE', 'RECOVER', 'EVIDENCE']);
const mockNoQuote = flags(['AUTHOR', 'SIMULATE', 'REVIEW', 'AUTHORIZE', 'EXECUTE', 'RECONCILE', 'RECOVER', 'EVIDENCE']);
const mockReadOnly = flags(['AUTHOR', 'QUOTE_OR_READ', 'SIMULATE', 'REVIEW']);
const fork = flags(['AUTHOR', 'QUOTE_OR_READ', 'SIMULATE', 'REVIEW', 'AUTHORIZE', 'EXECUTE', 'RECONCILE', 'RECOVER', 'EVIDENCE']);
const preparation = flags(['AUTHOR', 'QUOTE_OR_READ', 'SIMULATE', 'REVIEW', 'EVIDENCE']);
const templateKinds = new Set(['mock-read', 'mock-transform', 'mock-condition', 'mock-bridge', 'mock-pool', 'mock-supply', 'mock-lending', 'mock-borrow']);
const definedActions = new Set(['asset.transfer', 'asset.transfer.batch', 'withdraw', 'repay', 'borrow', 'supply', 'asset.swap.exact-input', 'asset.bridge', 'asset.liquidity.uniswap-v3', 'asset.liquidity.concentrated', 'asset.liquidity.prepare', 'perp.position.open', 'perp.position.close', ...templateKinds]);
const adapterVersions: Readonly<Record<string, string>> = Object.freeze({
  'aave-v3': '1.0.0', 'kamino.klend': '1.0.0', 'jupiter.lend': '1.0.0', 'uniswap.v3': '1.0.0', 'weth9.wrap': '1.0.0', 'cow.protocol': '1.0.0', 'lifi.rest': '1.0.0', 'across.direct': '1.0.0',
  'gryloo.calculated-split': '1.0.0', 'gryloo.template': '1.0.0', 'jupiter.swap-v2': '1.0.0',
  'orca.whirlpools-devnet': '1.0.0', 'orca.whirlpools-devnet-liquidity': '1.0.0', 'orca.whirlpools-mainnet-liquidity': '1.0.0', 'meteora.dlmm-mainnet-liquidity': '1.0.0', 'evm.native-transfer': '1.0.0',
  'flofi.router': '1.0.0', 'flofi.router.universal': '1.0.0', 'evm.token-transfer': '1.0.0', 'solana.system-transfer': '1.0.0', 'solana.spl-transfer': '1.0.0',
  'evm.batch-payment': '1.0.0', 'solana.batch-payment': '1.0.0', 'jupiter.perps': '1.0.0', 'bitcoin.p2wpkh-transfer': '1.0.0',
  'bitcoin.batch-payment': '1.0.0',
});
const rows: ExecutionCapabilityProfile[] = [];
function add(actionType: string, adapterId: string, chainId: string, environment: ExecutionEnvironment,
  capabilities: CapabilityFlags, evidenceMaturity: EvidenceMaturity | null, executionKind: ExecutionKind | null,
  requirements: readonly CapabilityRequirement[] = [], authorizationModes: readonly AuthorizationMode[] = ['A', 'B']) {
  rows.push(Object.freeze({ actionType, adapterId, adapterVersion: adapterVersions[adapterId]!, chainId,
    environment, capabilities, evidenceMaturity, executionKind, requirements: Object.freeze([...requirements]),
    authorizationModes: Object.freeze([...authorizationModes]) }));
}
for (const chain of ['eip155:8453', 'eip155:42161']) {
  add('asset.swap.exact-input', 'lifi.rest', chain, 'MOCK', mock, 'MOCKED', 'DIRECT_TRANSACTION');
  add('asset.liquidity.uniswap-v3', 'uniswap.v3', chain, 'MOCK', mockNoQuote, 'MOCKED', 'DIRECT_TRANSACTION');
}
add('asset.bridge', 'lifi.rest', 'eip155:8453', 'MOCK', mock, 'MOCKED', 'DIRECT_TRANSACTION', ['QUOTE_PROVIDER'], ['A']);
add('asset.bridge', 'across.direct', 'eip155:8453', 'MOCK', mock, 'MOCKED', 'DIRECT_TRANSACTION', [], ['A']);
add('asset.swap.exact-input', 'uniswap.v3', 'eip155:8453', 'MOCK', mockReadOnly, null, 'DIRECT_TRANSACTION');
add('asset.swap.exact-input', 'uniswap.v3', 'eip155:8453', 'LOCAL_FORK', fork, 'FORK_REPRODUCED', 'DIRECT_TRANSACTION', ['FORK_RUNTIME', 'INJECTED_WALLET', 'REVIEWED_ARTIFACTS']);
add('asset.swap.exact-input', 'uniswap.v3', 'eip155:84532', 'PUBLIC_TESTNET', fork, 'TESTNET_EXECUTED', 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
add('asset.swap.exact-input', 'cow.protocol', 'eip155:8453', 'MOCK', mock, 'MOCKED', 'SIGNED_INTENT', ['INJECTED_WALLET'], ['A']);
add('asset.liquidity.uniswap-v3', 'uniswap.v3', 'eip155:8453', 'LOCAL_FORK', fork, 'FORK_REPRODUCED', 'DIRECT_TRANSACTION', ['FORK_RUNTIME', 'INJECTED_WALLET', 'REVIEWED_ARTIFACTS']);
add('asset.liquidity.prepare', 'gryloo.calculated-split', 'eip155:42161', 'MOCK', preparation, 'MOCKED', null, [], ['A']);
for (const kind of templateKinds) add(kind, 'gryloo.template', 'mock:local', 'MOCK', author, null, null, [], []);
// RH-DEMO-001: a native test-ETH self-transfer on Robinhood Testnet, owner-executed in 0xdadc1fd5…f4a498 and independently
// reconciled (docs/builds/RH-DEMO-001-VERIFICATION.json). A chain execution proof only; no DeFi capability on Robinhood.
add('asset.transfer', 'evm.native-transfer', 'eip155:46630', 'PUBLIC_TESTNET', fork, 'TESTNET_EXECUTED', 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
add('withdraw', 'aave-v3', 'eip155:84532', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
add('repay', 'aave-v3', 'eip155:84532', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
add('borrow', 'aave-v3', 'eip155:84532', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
add('supply', 'aave-v3', 'eip155:84532', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// Jupiter routes only Solana mainnet-beta liquidity. Owner execution is implemented; no execution is demonstrated yet.
add('asset.swap.exact-input', 'jupiter.swap-v2', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-SOLANA-TRANSFER-UX-001: direct transfers to another wallet — native SOL (System Program) and SPL / safe Token-2022 tokens
// (TransferChecked) — on mainnet-beta (real funds) and Devnet (test tokens). Owner execution is implemented; no execution is demonstrated yet.
for (const adapter of ['solana.system-transfer', 'solana.spl-transfer']) {
  add('asset.transfer', adapter, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
  add('asset.transfer', adapter, 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
}
// BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Solana mainnet-beta lending through two independent adapters, Kamino Lend (KLend Main Market) and
// Jupiter Lend (Earn and isolated Borrow vaults), on the same lending actions as Aave. Signed only by the owner's wallet and gated by an
// explicit deployment opt-in. Owner execution is implemented; none is demonstrated yet, so no evidence ceiling is claimed.
for (const adapter of ['kamino.klend', 'jupiter.lend'])
  for (const action of ['supply', 'borrow', 'repay', 'withdraw'])
    add(action, adapter, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: Jupiter Perpetuals on Solana mainnet-beta (open a market long or short, close a position in full),
// built by the official Perps API, verified by FloFi, signed only by the owner's wallet and submitted through Jupiter's own execute endpoint.
// Gated by an explicit deployment opt-in. Owner execution is implemented; none is demonstrated yet, so no evidence ceiling is claimed.
for (const action of ['perp.position.open', 'perp.position.close'])
  add(action, 'jupiter.perps', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-BITCOIN-WALLET-003: native BTC transfers on Bitcoin Mainnet from a proven address (P2WPKH; BUILD-BITCOIN-WALLET-005: P2SH-P2WPKH and
// key-path P2TR too, under the same adapter id, which saved workflows carry): verified plain-BTC outpoints only (an asset-bearing outpoint classifier is
// required), a PSBT signed only by the owner's own Bitcoin wallet (UniSat, Xverse or Leather), the exact verified bytes broadcast once and
// reconciled at six confirmations (the `bitcoin-transfer` flow). A same-chain transfer only: Bitcoin stays destination-only for every bridge and
// route (`universal-router-networks.ts`). Gated by an explicit deployment opt-in; none is demonstrated yet, so no evidence ceiling is claimed.
add('asset.transfer', 'bitcoin.p2wpkh-transfer', BITCOIN_MAINNET, 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// Orca Whirlpools on Solana Devnet with valueless test tokens. Owner execution is implemented; none is demonstrated yet.
add('asset.swap.exact-input', 'orca.whirlpools-devnet', 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// The canonical concentrated-liquidity action on Solana Devnet via Orca Whirlpools (valueless test tokens). Owner execution is implemented; none is demonstrated yet.
add('asset.liquidity.concentrated', 'orca.whirlpools-devnet-liquidity', 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-SOLANA-MAINNET-001: the same action on Solana mainnet-beta via Orca Whirlpools (SOL/USDC 0.30%, real funds), signed only by the owner's
// wallet and gated by an explicit deployment opt-in. Owner execution is implemented; none is demonstrated yet, so no evidence ceiling is claimed.
add('asset.liquidity.concentrated', 'orca.whirlpools-mainnet-liquidity', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: Meteora DLMM on the same cluster, one verified SOL/USDC pool. No evidence is claimed for it here.
add('asset.liquidity.concentrated', 'meteora.dlmm-mainnet-liquidity', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-UNISWAP-LIQUIDITY-PUBLIC: the canonical concentrated-liquidity action on Base Sepolia via Uniswap v3, signed and sent
// by the owner's browser wallet. Owner execution is implemented; none is demonstrated yet, so no evidence ceiling is
// claimed. The BUILD-006 `asset.liquidity.uniswap-v3` LOCAL_FORK row keeps its FORK_REPRODUCED evidence unchanged.
add('asset.liquidity.concentrated', 'uniswap.v3', 'eip155:84532', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-ROUTER-001: the canonical bridge through the Cross-chain Router, Base USDC → Arbitrum USDC (LI.FI or direct Across,
// underlying Across), signed and sent only by the owner's browser wallet on Base mainnet. Owner execution is implemented and
// gated by an explicit deployment opt-in; none is demonstrated yet, so no evidence ceiling is claimed.
add('asset.bridge', 'flofi.router', 'eip155:8453', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-JOURNEY-001: the same router on public testnets (Base Sepolia → Arbitrum Sepolia, test USDC) for the permissionless
// external-user journey. Owner execution is implemented; none is demonstrated yet, so no evidence ceiling is claimed.
add('asset.bridge', 'flofi.router', 'eip155:84532', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-ETHEREUM-001: Ethereum Sepolia (eip155:11155111), a public testnet. Aave V3 WBTC Supply/Borrow/Repay/Withdraw and a
// native test-ETH self-transfer, each signed and sent only by the owner's browser wallet. Owner execution is implemented;
// none is demonstrated yet, so no evidence ceiling is claimed. Mainnet capabilities have independent profiles below.
for (const action of ['supply', 'borrow', 'repay', 'withdraw'])
  add(action, 'aave-v3', 'eip155:11155111', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
add('asset.transfer', 'evm.native-transfer', 'eip155:11155111', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// Uniswap v3 USDC ↔ WETH exact-input swap on Ethereum Sepolia (0.3% pool), owner wallet only; no execution demonstrated yet.
add('asset.swap.exact-input', 'uniswap.v3', 'eip155:11155111', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// The canonical concentrated-liquidity action on Ethereum Sepolia via Uniswap v3 (USDC/WETH 0.3%), owner wallet only; none demonstrated yet.
add('asset.liquidity.concentrated', 'uniswap.v3', 'eip155:11155111', 'PUBLIC_TESTNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-RH-002: Robinhood Chain mainnet (eip155:4663) as a first-class network. Uniswap v3 swap and concentrated liquidity
// over the official asset catalog (Stock Tokens, USDG, WETH), the transfer engine (native ETH and catalog ERC-20s) and the
// Cross-chain Router (Robinhood USDG ↔ Base/Arbitrum USDC, WETH ↔ WETH, sourced on either side). Real funds: owner execution
// is implemented, signed and sent only by the owner's wallet and gated by an explicit deployment opt-in; none is
// demonstrated, so no evidence ceiling is claimed.
for (const [action, adapter] of [['asset.swap.exact-input', 'uniswap.v3'], ['asset.liquidity.concentrated', 'uniswap.v3'],
  ['asset.transfer', 'evm.native-transfer'], ['asset.transfer', 'evm.token-transfer'], ['asset.bridge', 'flofi.router']] as const)
  add(action, adapter, 'eip155:4663', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// The router on Arbitrum One as a source (Arbitrum USDC → Robinhood USDG, WETH → WETH); Base already has its MAINNET row.
add('asset.bridge', 'flofi.router', 'eip155:42161', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-BASE-001: Base mainnet (eip155:8453) as a first-class network on the same engines: Uniswap v3 swap and concentrated liquidity over
// the Base asset catalog, the transfer engine (native ETH and catalog ERC-20s, OP Stack L1 fee bounded at Review) and Aave V3 USDC
// (Supply/Borrow/Repay/Withdraw). The router already has its Base and Arbitrum One MAINNET rows (Arbitrum → Base reuses the latter).
// Real funds: owner execution is implemented, signed and sent only by the connected owner's wallet and gated by an explicit
// deployment-wide opt-in; none is demonstrated, so no evidence ceiling is claimed.
for (const [action, adapter] of [['asset.swap.exact-input', 'uniswap.v3'], ['asset.liquidity.concentrated', 'uniswap.v3'],
  ['asset.transfer', 'evm.native-transfer'], ['asset.transfer', 'evm.token-transfer'],
  ['supply', 'aave-v3'], ['borrow', 'aave-v3'], ['repay', 'aave-v3'], ['withdraw', 'aave-v3']] as const)
  add(action, adapter, 'eip155:8453', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-ARB-001 phase 2: shared owner-wallet swaps and transfers; no demonstrated mainnet execution.
for (const [action, adapter] of [['asset.swap.exact-input', 'uniswap.v3'], ['asset.transfer', 'evm.native-transfer'], ['asset.transfer', 'evm.token-transfer']] as const)
  add(action, adapter, 'eip155:42161', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-ARB-001 phase 4: existing catalog Uniswap v3 mint path, owner wallet only; no demonstrated public execution.
add('asset.liquidity.concentrated', 'uniswap.v3', 'eip155:42161', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-ARB-001 phase 5: the shared one-reserve Aave runtime; connected owner wallet, gates default off.
for (const action of ['supply', 'borrow', 'repay', 'withdraw'] as const)
  add(action, 'aave-v3', 'eip155:42161', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// Ethereum L1: shared catalog swap/transfer; evidence remains undemonstrated and execution stays deployment-gated.
for (const [action, adapter] of [['asset.swap.exact-input', 'uniswap.v3'], ['asset.transfer', 'evm.native-transfer'], ['asset.transfer', 'evm.token-transfer'], ['asset.bridge', 'flofi.router'], ['asset.liquidity.concentrated', 'uniswap.v3'],
  ['supply', 'aave-v3'], ['borrow', 'aave-v3'], ['repay', 'aave-v3'], ['withdraw', 'aave-v3']] as const)
  add(action, adapter, 'eip155:1', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: Batch Payment (one source wallet, one asset, several recipients) on the four EVM mainnets with a
// transfer profile that pays explicit recipients. Executed only as ONE atomic owner-wallet authorization of its transfer legs (EIP-5792 atomic batch
// or the owner's own smart-account operation), on deployments that enable user-funded execution for the chain; none is demonstrated on mainnet, so no
// evidence ceiling is claimed. Solana has its own atomic adapter below.
for (const chain of ['eip155:4663', 'eip155:8453', 'eip155:42161', 'eip155:1'] as const)
  add('asset.transfer.batch', 'evm.batch-payment', chain, 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// KAN-20 (BUILD-FLOFI-ADMIN-ANALYTICS-AND-SOLANA-BATCH-001 WS02): Batch Payment on Solana mainnet-beta (SOL, USDC, USDT), executed as ONE atomic
// owner-signed v0 transaction of System / SPL transfer legs (solana-batch-payment.ts). Mainnet only: no Devnet row. Owner execution is implemented;
// none is demonstrated, so no evidence ceiling is claimed.
add('asset.transfer.batch', 'solana.batch-payment', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-BITCOIN-WALLET-005 (P04): Batch Payment in native BTC, ONE owner-signed transaction with one output per payment, on the same `bitcoin-transfer`
// flow and gates as the single transfer. Owner execution is implemented; none is demonstrated, so no evidence ceiling is claimed.
add('asset.transfer.batch', 'bitcoin.batch-payment', BITCOIN_MAINNET, 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-FLOFI-BRIDGE-LIVE-FIX-003: native ETH ⇄ WETH9 conversions (deposit / withdraw on each network's verified WETH9, exactly 1:1) on the
// four catalog mainnets, in the same owner-wallet swap runtime; native-ETH pool swaps stay `uniswap.v3`. None is demonstrated on mainnet.
for (const chain of ['eip155:4663', 'eip155:8453', 'eip155:42161', 'eip155:1'] as const)
  add('asset.swap.exact-input', 'weth9.wrap', chain, 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-CROSSCHAIN-UNIVERSAL-001: the universal Cross-chain Router, sourced on any of the five FloFi mainnets (destination any other one),
// executed through Relay's Depository with FloFi-built source transactions; signed only by the owner's wallet (EVM: sent by the wallet;
// Solana: wallet-signed bytes verified and broadcast once by FloFi) and gated by an explicit deployment opt-in. None is demonstrated,
// so no evidence ceiling is claimed.
for (const chain of ['solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'eip155:8453', 'eip155:42161', 'eip155:1', 'eip155:4663'])
  add('asset.bridge', 'flofi.router.universal', chain, 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the universal bridge funded in native BTC through Relay only (`isBitcoinOriginBridgeNode`), run on the
// native BTC transfer flow (`btcx-` runs): FloFi's own deposit PSBT signed only by the owner's proven Bitcoin wallet, broadcast once, settlement verified
// on the destination chain. Gated by GRYLOO_BITCOIN_ORIGIN_BRIDGE and the native BTC execution opt-in; none is demonstrated, so no ceiling is claimed.
add('asset.bridge', 'flofi.router.universal', BITCOIN_MAINNET, 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
// BUILD-FLOFI-AVALANCHE-001: Avalanche C-Chain, in the existing engines. Sends, Uniswap v3 swaps and the WAVAX conversion, and Aave V3 are checked with `eth_call` and `eth_estimateGas`, which its
// nodes have. A bridge that starts there, a liquidity position and a batch are simulated with `eth_simulateV1`, which no endpoint read had, so they have no row. Nothing was run with real
// funds, so no evidence ceiling is claimed.
if (AVALANCHE_REGISTERED) for (const [action, adapter] of [['asset.transfer', 'evm.native-transfer'], ['asset.transfer', 'evm.token-transfer'], ['asset.swap.exact-input', 'uniswap.v3'], ['asset.swap.exact-input', 'weth9.wrap'],
  ['supply', 'aave-v3'], ['borrow', 'aave-v3'], ['repay', 'aave-v3'], ['withdraw', 'aave-v3']] as const)
  add(action, adapter, 'eip155:43114', 'MAINNET', fork, null, 'DIRECT_TRANSACTION', ['INJECTED_WALLET', 'QUOTE_PROVIDER', 'REVIEWED_ARTIFACTS'], ['A']);
export const executionCapabilityRegistry: readonly ExecutionCapabilityProfile[] = Object.freeze(rows);

export type CapabilityRuntime = {
  readonly forkAvailable?: boolean; readonly forkEvidence?: 'MOCKED' | 'FORK_REPRODUCED';
  readonly quoteProviderAvailable?: boolean; readonly walletConnected?: boolean; readonly walletChainId?: string | null;
  readonly artifacts?: 'CURRENT' | 'MISSING' | 'STALE'; readonly simulationReady?: boolean;
  readonly authorizationReady?: boolean; readonly lendingCompositionViable?: boolean;
};
export type CapabilityRequest = { readonly environment: ExecutionEnvironment | string; readonly runtime?: CapabilityRuntime };
export type NodeCapability = { readonly nodeId: string; readonly actionType: string; readonly adapterId: string | null;
  readonly profile: ExecutionCapabilityProfile | null; readonly capabilities: CapabilityFlags;
  readonly evidenceCeiling: EvidenceMaturity | null; readonly blockers: readonly CapabilityBlocker[] };
export type WorkflowCapability = { readonly environment: ExecutionEnvironment | string;
  readonly nodes: readonly NodeCapability[]; readonly capabilities: CapabilityFlags;
  /** Runtime support is separate from submission readiness. */
  readonly executionSupported: boolean; readonly executionReady: boolean;
  readonly blockers: readonly CapabilityBlocker[]; readonly evidenceCeiling: EvidenceMaturity | null };

function selectedAdapter(node: Node): { id: string; version: string } | null {
  const adapters = node.adapterConstraints.adapters;
  if (adapters.length > 1) return null;
  if (adapters.length === 1) return adapters[0]!;
  if (templateKinds.has(node.actionType)) return { id: 'gryloo.template', version: '1.0.0' };
  if (node.actionType === 'asset.liquidity.prepare') return { id: 'gryloo.calculated-split', version: '1.0.0' };
  if (node.actionType === 'asset.liquidity.uniswap-v3') return node.adapterConstraints.protocols.includes('uniswap-v3') ? { id: 'uniswap.v3', version: '1.0.0' } : null;
  if (node.actionType === 'asset.liquidity.concentrated') {
    if (node.adapterConstraints.protocols.length !== 1) return null;
    if (node.adapterConstraints.protocols[0] === 'orca-whirlpools') return { id: node.chainId === 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' ? 'orca.whirlpools-mainnet-liquidity' : 'orca.whirlpools-devnet-liquidity', version: '1.0.0' };
    if (node.adapterConstraints.protocols[0] === 'meteora-dlmm') return { id: 'meteora.dlmm-mainnet-liquidity', version: '1.0.0' };
    return node.adapterConstraints.protocols[0] === 'uniswap-v3' ? { id: 'uniswap.v3', version: '1.0.0' } : null;
  }
  if (node.actionType === 'asset.swap.exact-input') {
    if (node.adapterConstraints.protocols.length === 1 && node.adapterConstraints.protocols[0] === 'jupiter') return { id: 'jupiter.swap-v2', version: '1.0.0' };
    if (node.adapterConstraints.protocols.length === 1 && node.adapterConstraints.protocols[0] === 'orca-whirlpools') return { id: 'orca.whirlpools-devnet', version: '1.0.0' };
    if (node.adapterConstraints.protocols.includes('cow-protocol')) return { id: 'cow.protocol', version: '1.0.0' };
    if (node.adapterConstraints.protocols.includes('uniswap')) return { id: 'uniswap.v3', version: '1.0.0' };
    if (node.adapterConstraints.protocols.length === 1 && node.adapterConstraints.protocols[0] === 'weth9') return { id: 'weth9.wrap', version: '1.0.0' };
  }
  return null;
}
function failure(node: Node, adapterId: string | null, code: CapabilityBlockerCode, capabilities: CapabilityFlags = author): NodeCapability {
  return { nodeId: node.nodeId, actionType: node.actionType, adapterId, profile: null, capabilities: code === 'UNKNOWN_ACTION' ? flags([]) : capabilities,
    evidenceCeiling: null, blockers: [{ nodeId: node.nodeId, dimension: 'EXECUTE', code }] };
}
function rank(evidence: EvidenceMaturity): number { return ['MOCKED', 'FORK_REPRODUCED', 'TESTNET_EXECUTED', 'MAINNET_EXECUTED'].indexOf(evidence); }
function lower(a: EvidenceMaturity | null, b: EvidenceMaturity | null): EvidenceMaturity | null {
  return a && b ? rank(a) <= rank(b) ? a : b : null;
}
export function resolveNodeCapability(node: Node, request: CapabilityRequest): NodeCapability {
  if (!definedActions.has(node.actionType)) return failure(node, null, 'UNKNOWN_ACTION');
  const adapter = selectedAdapter(node);
  if (!adapter || !(adapter.id in adapterVersions)) return failure(node, adapter?.id ?? null, 'ADAPTER_NOT_AVAILABLE');
  if (adapterVersions[adapter.id] !== adapter.version) return failure(node, adapter.id, 'ADAPTER_VERSION_UNSUPPORTED');
  if (templateKinds.has(node.actionType) && request.environment !== 'MOCK')
    return failure(node, adapter.id, 'ACTION_TEMPLATE_ONLY');
  const matching = executionCapabilityRegistry.filter(row => row.actionType === node.actionType && row.adapterId === adapter.id);
  // A recognized network whose protocol has no canonical deployment says so rather than reporting a generic chain gap.
  if (!matching.some(row => row.chainId === node.chainId)) return failure(node, adapter.id,
    robinhoodDeploymentStatus(node.chainId, adapter.id) === 'NO_CANONICAL_DEPLOYMENT' ? 'PROTOCOL_NOT_DEPLOYED' : 'CHAIN_NOT_SUPPORTED');
  const profile = matching.find(row => row.chainId === node.chainId && row.environment === request.environment);
  if (!profile) return failure(node, adapter.id, request.environment === 'PUBLIC_TESTNET' ? 'PUBLIC_EXECUTION_NOT_ENABLED' :
    request.environment === 'MAINNET' ? 'MAINNET_EXECUTION_NOT_ENABLED' : 'ENVIRONMENT_NOT_SUPPORTED',
    flags(['AUTHOR', ...matching.some(row => row.chainId === node.chainId && row.capabilities.SIMULATE) ? ['SIMULATE', 'REVIEW'] as const : []]));
  const blockers: CapabilityBlocker[] = [];
  const block = (dimension: CapabilityDimension, code: CapabilityBlockerCode) => blockers.push({ nodeId: node.nodeId, dimension, code });
  if (templateKinds.has(node.actionType)) block('EXECUTE', 'ACTION_TEMPLATE_ONLY');
  if (node.requiredAuthorizationClass !== 'NONE' && !profile.authorizationModes.includes(node.requiredAuthorizationClass.slice(5) as AuthorizationMode))
    block('AUTHORIZE', 'AUTHORIZATION_MODE_UNSUPPORTED');
  if (profile.requirements.includes('FORK_RUNTIME') && !request.runtime?.forkAvailable) block('EXECUTE', 'RUNTIME_UNAVAILABLE');
  if (profile.requirements.includes('QUOTE_PROVIDER') && request.runtime?.quoteProviderAvailable === false) block('QUOTE_OR_READ', 'RUNTIME_UNAVAILABLE');
  const evidenceCeiling = profile.evidenceMaturity && request.environment === 'LOCAL_FORK' && request.runtime?.forkEvidence === 'MOCKED'
    ? lower(profile.evidenceMaturity, 'MOCKED') : profile.evidenceMaturity;
  return { nodeId: node.nodeId, actionType: node.actionType, adapterId: adapter.id, profile,
    capabilities: profile.capabilities, evidenceCeiling, blockers };
}
/** All financial nodes must support execution. A calculated split is a modeled non-financial step. */
export function resolveWorkflowCapability(workflow: WorkflowLike, request: CapabilityRequest): WorkflowCapability {
  const nodes = workflow.nodes.map(node => resolveNodeCapability(node, request));
  const isDerived = (node: NodeCapability) => node.actionType === 'asset.liquidity.prepare' && Boolean(node.profile?.capabilities.SIMULATE);
  // Authoring templates can coexist with isolated financial actions. They never
  // gain execution authority and do not become required financial steps.
  const financial = nodes.filter(node => !node.actionType.startsWith('mock-') && !isDerived(node));
  const operational = financial.length ? nodes.filter(node => !node.actionType.startsWith('mock-')) : nodes;
  const capabilities = flags(capabilityDimensions.filter(dimension => operational.length > 0 && operational.every(node =>
    isDerived(node) && ['AUTHORIZE', 'EXECUTE', 'RECONCILE', 'RECOVER'].includes(dimension) ? true : node.capabilities[dimension])));
  const blockers = nodes.flatMap(node => node.blockers);
  const lending=isLendingComposition(workflow);
  if(lending){let exact:boolean;try{const f=readLendingComposition(workflow as unknown as SemanticWorkflow);exact=f.chain===lendingAave.chain&&f.collateral.address===lendingAave.asset&&f.borrowed.address===lendingAave.asset&&f.output.address===lendingUni.weth;}catch{exact=false;}
    if(!exact||!request.runtime?.lendingCompositionViable)blockers.push({nodeId:nodes[0]!.nodeId,dimension:'EXECUTE',code:'RUNTIME_UNAVAILABLE'});
  }
  // A Solana action runs in isolation unless the exact pair is a registered bound composition (composition-bindings.ts):
  // any other combination is authorable but never presented as executable.
  const financialNodes = workflow.nodes.filter(node => !node.actionType.startsWith('mock-') && node.actionType !== 'asset.liquidity.prepare');
  const compositionBlocked = financialNodes.length > 1 && financialNodes.some(node => node.chainId.startsWith('solana:')) && !isBoundComposition(workflow as never);
  if (compositionBlocked) blockers.push({ nodeId: financialNodes[1]!.nodeId, dimension: 'EXECUTE', code: 'COMPOSITION_UNSUPPORTED' });
  const executionSupported = !compositionBlocked && financial.length > 0 && financial.every(node => node.capabilities.EXECUTE &&
    !node.blockers.some(blocker => ['AUTHORIZATION_MODE_UNSUPPORTED', 'RUNTIME_UNAVAILABLE', 'ACTION_TEMPLATE_ONLY'].includes(blocker.code)));
  for (const node of financial) {
    if (!node.capabilities.EXECUTE && !node.blockers.some(blocker => blocker.dimension === 'EXECUTE'))
      blockers.push({ nodeId: node.nodeId, dimension: 'EXECUTE', code: 'CAPABILITY_NOT_IMPLEMENTED' });
    if (!node.profile?.requirements.includes('INJECTED_WALLET')) continue;
    if (!request.runtime?.walletConnected) blockers.push({ nodeId: node.nodeId, dimension: 'EXECUTE', code: 'WALLET_NOT_CONNECTED' });
    else if (request.runtime.walletChainId !== (request.environment === 'LOCAL_FORK' ? 'eip155:31337' : node.profile.chainId))
      blockers.push({ nodeId: node.nodeId, dimension: 'EXECUTE', code: 'WRONG_WALLET_CHAIN' });
  }
  if (executionSupported) for (const node of financial) {
    if (request.runtime?.artifacts === 'STALE') blockers.push({ nodeId: node.nodeId, dimension: 'EXECUTE', code: 'ARTIFACTS_STALE' });
    else if (node.profile?.requirements.includes('REVIEWED_ARTIFACTS') && request.runtime?.artifacts !== 'CURRENT')
      blockers.push({ nodeId: node.nodeId, dimension: 'EXECUTE', code: 'ARTIFACTS_MISSING' });
    if (node.capabilities.SIMULATE && request.runtime?.simulationReady === false)
      blockers.push({ nodeId: node.nodeId, dimension: 'EXECUTE', code: 'SIMULATION_REQUIRED' });
    if (node.capabilities.AUTHORIZE && request.runtime?.authorizationReady === false)
      blockers.push({ nodeId: node.nodeId, dimension: 'EXECUTE', code: 'AUTHORIZATION_REQUIRED' });
  }
  const evidenceCeiling = lending ? 'MOCKED' : operational.length && operational.every(node => node.evidenceCeiling) ? operational.reduce<EvidenceMaturity | null>(
    (ceiling, node) => lower(ceiling, node.evidenceCeiling), operational[0]!.evidenceCeiling) : null;
  const requiredIds = new Set(operational.map(node => node.nodeId));
  return { environment: request.environment, nodes, capabilities, executionSupported, executionReady: executionSupported &&
    !blockers.some(blocker => requiredIds.has(blocker.nodeId) && (blocker.dimension === 'EXECUTE' || blocker.dimension === 'AUTHORIZE')),
    blockers, evidenceCeiling };
}

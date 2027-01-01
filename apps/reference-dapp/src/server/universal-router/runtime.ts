// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CROSSCHAIN-UNIVERSAL-001 runtime configuration, shared by the in-process server actions and the cloud backend flow.
 * Read-only RPC clients (allowlisted methods; no send or sign method on any EVM client; Solana `sendTransaction` exists only on the
 * owner-signed submit path), provider transports and the explicit deployment gates:
 *  - `GRYLOO_UNIVERSAL_ROUTER=live`: route discovery, quotes, simulation and Review on the five mainnets (read-only);
 *  - `GRYLOO_UNIVERSAL_ROUTER_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`: additionally allows `begin` — the owner's wallet still signs every
 *    transaction (EVM: the wallet sends; Solana: FloFi broadcasts the verified owner-signed bytes once). Real funds;
 *  - `GRYLOO_UNIVERSAL_ROUTER_HARNESS=MOCKED_LOOPBACK_ONLY`: the loopback MOCKED harness (tests); it always wins over `live`.
 * Optional HTTPS RPC overrides reuse the existing variables (`GRYLOO_BASE_RPC_URL`, `GRYLOO_ARBITRUM_RPC_URL`, `GRYLOO_ETHEREUM_RPC_URL`,
 * `GRYLOO_ROBINHOOD_RPC_URL`, `GRYLOO_SOLANA_RPC_URL`); the provider keys stay server-side: `RELAY_API_KEY` (Relay quotes nothing without it) and the optional `LIFI_API_KEY`.
 * BTC-NATIVE-001: Bitcoin deliveries are read from public Esplora indexers (mempool.space and blockstream.info; all must agree);
 * `GRYLOO_BITCOIN_ESPLORA_URLS` (comma-separated HTTPS URLs) may replace them. Read-only: there is no Bitcoin key or send path.
 */
import { AVALANCHE_C_CHAIN, UNIVERSAL_ROUTER_DEPLOYMENT, type UniversalRouterDeployment } from '@defi-workflow-engine/action-registry';
import type { SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { chainBoundRpc, createBaseSepoliaReadRpc } from '../public-testnet-rpc.ts';
import type { Rpc } from '../public-testnet-service.ts';
import { robinhoodRpcUrl } from '../robinhood-mainnet.ts';
import { routerRpcUrl } from '../router-runtime.ts';
import { bridgeReadRpc } from '../bridge-read-rpc.ts';
import { evmRpcOverride } from '../evm-rpc-configuration.ts';
import { createSolanaRpc, solanaRpcOverride } from '../solana-rpc.ts';
import { createUniversalHttp, type UniversalHttp } from './http.ts';
import { bitcoinIndexerUrls, createBitcoinReader, type BitcoinReader } from './bitcoin-chain.ts';
import { mockedUniversalDeployment, UNIVERSAL_HARNESS_PORT } from './mock-deployment.ts';
import type { UniversalProvenance } from './types.ts';

export type UniversalRouterMode = 'live' | 'harness' | 'off';
type Env = Readonly<Record<string, string | undefined>>;
export function universalRouterMode(env: Env): UniversalRouterMode {
  if (env.GRYLOO_UNIVERSAL_ROUTER_HARNESS === 'MOCKED_LOOPBACK_ONLY') return 'harness';
  return env.GRYLOO_UNIVERSAL_ROUTER === 'live' ? 'live' : 'off';
}
export const universalOwnerExecutionEnabled = (mode: 'live' | 'harness', env: Env) => mode === 'harness' || env.GRYLOO_UNIVERSAL_ROUTER_OWNER_EXECUTION === 'MAINNET_OWNER_APPROVED';
export const UNIVERSAL_EVM_RPC_METHODS = Object.freeze(['eth_chainId', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_getCode', 'eth_getStorageAt', 'eth_call', 'eth_getBalance',
  'eth_getTransactionCount', 'eth_maxPriorityFeePerGas', 'eth_gasPrice', 'eth_estimateGas', 'eth_simulateV1', 'eth_getTransactionReceipt', 'eth_getTransactionByHash', 'eth_getLogs', 'trace_transaction', 'debug_traceTransaction']);
export type UniversalRouterTransport = { readonly evmRpcs: Readonly<Record<string, Rpc>>; readonly solanaRpc: SolanaRpc; readonly http: UniversalHttp;
  /** Absent when the Bitcoin indexer configuration is invalid: Bitcoin destinations are then refused, every other route keeps working. */
  readonly bitcoin?: BitcoinReader;
  readonly apis: { readonly relay?: string; readonly lifi?: string; readonly mayan?: string; readonly across?: string } };
export type UniversalRouterRuntime = UniversalRouterTransport & { readonly provenance: UniversalProvenance; readonly executionEnabled: boolean; readonly destinationOpen: (chain: string, use: 'REVIEW' | 'SIGN') => boolean;
  readonly mockedDeployment?: UniversalRouterDeployment; readonly keys: { readonly relay?: string; readonly lifi?: string } };
export function universalRouterTransport(mode: 'live' | 'harness', env: Env): UniversalRouterTransport {
  const D = UNIVERSAL_ROUTER_DEPLOYMENT, loop = `http://127.0.0.1:${UNIVERSAL_HARNESS_PORT}`;
  const evmRpcs = Object.fromEntries(Object.values(D.evm).map(d => {
    const url = mode === 'harness' ? `${loop}/evm/${d.chainId}` : d.chainId === 4663 ? robinhoodRpcUrl(evmRpcOverride(d.chainId, env)) : routerRpcUrl(evmRpcOverride(d.chainId, env), d.rpc);
    const client = createBaseSepoliaReadRpc(url, UNIVERSAL_EVM_RPC_METHODS);
    return [d.chain, mode === 'harness' ? chainBoundRpc(client, d.chainId) : bridgeReadRpc(d.chainId, url, UNIVERSAL_EVM_RPC_METHODS, env, Boolean(evmRpcOverride(d.chainId, env)))];
  }));
  const solanaRpc = createSolanaRpc(mode === 'harness' ? `${loop}/solana` : solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, 'UNIVERSAL_RPC_CONFIGURATION_INVALID') ?? D.solana.rpc,
    mode === 'harness');
  let bitcoin: BitcoinReader | undefined;
  try {
    bitcoin = createBitcoinReader(mode === 'harness' ? [`${loop}/bitcoin`] : bitcoinIndexerUrls(env.GRYLOO_BITCOIN_ESPLORA_URLS),
      { finalConfirmations: D.bitcoin.finalConfirmations, proofOfWork: mode === 'harness' ? 'MOCKED' : 'MAINNET' });
  } catch { bitcoin = undefined; }
  return { evmRpcs, solanaRpc, ...bitcoin ? { bitcoin } : {}, http: createUniversalHttp(),
    apis: mode === 'harness' ? { relay: `${loop}/relay`, lifi: `${loop}/lifi`, mayan: `${loop}/mayan`, across: `${loop}/across` } : {} };
}
/**
 * BUILD-FLOFI-AVALANCHE-001: a bridge that delivers on Avalanche C-Chain also needs that network's own gates: the same two as its sends, swaps and lending, so money never arrives where the deployment
 * does not let its owner move it. Every other destination follows the router's gates alone, as before.
 */
export const universalDestinationOpen = (mode: 'live' | 'harness', env: Env) => (chain: string, use: 'REVIEW' | 'SIGN'): boolean => chain !== AVALANCHE_C_CHAIN.chain || mode === 'harness' ||
  env.GRYLOO_AVALANCHE_MAINNET === 'live' && (use === 'REVIEW' || env.GRYLOO_AVALANCHE_OWNER_EXECUTION === 'MAINNET_OWNER_APPROVED');
export function universalRouterRuntime(mode: 'live' | 'harness', env: Env, transport: UniversalRouterTransport = universalRouterTransport(mode, env)): UniversalRouterRuntime {
  return { ...transport, provenance: mode === 'harness' ? 'MOCKED' : 'PUBLIC_MAINNET', executionEnabled: universalOwnerExecutionEnabled(mode, env), destinationOpen: universalDestinationOpen(mode, env),
    ...mode === 'harness' ? { mockedDeployment: mockedUniversalDeployment() } : {},
    keys: mode === 'live' ? { ...env.RELAY_API_KEY ? { relay: env.RELAY_API_KEY } : {}, ...env.LIFI_API_KEY ? { lifi: env.LIFI_API_KEY } : {} } : {} };
}

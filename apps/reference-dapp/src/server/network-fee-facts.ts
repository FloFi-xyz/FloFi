// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-005: what the chat needs to say how a network fee can be paid and what it is about: which token-paid ways this deployment has on, and the gas price of each network it already reads.
 * No wallet, amount or person is in the request or the answer, and no address, key or endpoint leaves the server. One read per network, shared by the process for `KEPT_MS`: a network that does not
 * answer in time is left out, and its fee is unknown.
 */
import { AVALANCHE_C_CHAIN } from '@defi-workflow-engine/action-registry';
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { configuredEvmReadRpc } from './bridge-read-rpc';
import { CATALOG_NETWORKS } from './catalog-networks';
import type { NetworkFeeFacts } from '../domain/network-fees';
import { readKoraGasConfig } from '../gas-abstraction/config';
import { readUserFundedConfig } from '../user-funded/config';
import { userFundedFactsOf } from '../user-funded/runtime';

type Env = Readonly<Record<string, string | undefined>>;
const KEPT_MS = 15_000, WAIT_MS = 2_000, METHODS = Object.freeze(['eth_chainId', 'eth_gasPrice']);
export type GasPriceRead = (chain: string) => Promise<unknown>;

async function gasPrices(chains: readonly string[], read: GasPriceRead): Promise<Readonly<Record<string, string>>> {
  const found: Record<string, string> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reads = chains.map(async chain => { const value = await read(chain).catch(() => null); if (typeof value === 'string' && /^0x[1-9a-f][0-9a-f]{0,15}$/i.test(value)) found[chain] = BigInt(value).toString(); });
  await Promise.race([Promise.all(reads), new Promise<void>(done => { timer = setTimeout(done, WAIT_MS); })]).finally(() => clearTimeout(timer));
  return { ...found };
}
/** The facts of one environment, read now. `read`: tests. */
export async function readNetworkFeeFacts(env: Env, read?: GasPriceRead): Promise<NetworkFeeFacts> {
  const offered = userFundedFactsOf(env), config = readUserFundedConfig(env), kora = readKoraGasConfig(env), rpc = config.enabled ? config.rpc : {};
  const price: GasPriceRead = read ?? (chain => configuredEvmReadRpc(Number(chain.slice('eip155:'.length)), rpc[chain]!, METHODS, env, fetch).read('eth_gasPrice', []));
  // BUILD-FLOFI-AVALANCHE-001: no group is signed there, so it is not among the chains above. Its fee still has to be known for a plan that ends there.
  const apart: readonly string[] = whereAvalanche(AVALANCHE_C_CHAIN.chain).filter(() => CATALOG_NETWORKS.avalanche.mode(env) !== 'off');
  const known: GasPriceRead = chain => !read && apart.includes(chain) ? CATALOG_NETWORKS.avalanche.rpc(CATALOG_NETWORKS.avalanche.mode(env) as 'live' | 'harness', env)('eth_gasPrice', []) : price(chain);
  return { gasPrice: await gasPrices([...offered.chains.filter(chain => chain.startsWith('eip155:') && Object.hasOwn(rpc, chain)), ...apart], known), circle: offered.tokenGasChains ?? [], kora: kora.enabled ? kora.feeTokens.map(token => token.symbol) : [],
    gasless: offered.gaslessSwapChains ?? [], bridges: offered.bridgeRoutes ?? [] };
}
let kept: { readonly at: number; readonly facts: Promise<NetworkFeeFacts> } | null = null;
/** The deployment's own, for `KEPT_MS`: many conversations share one read. */
export function networkFeeFacts(): Promise<NetworkFeeFacts> {
  if (kept && Date.now() - kept.at < KEPT_MS) return kept.facts;
  const facts = readNetworkFeeFacts(process.env), entry = { at: Date.now(), facts };
  facts.catch(() => { if (kept === entry) kept = null; });
  return (kept = entry).facts;
}

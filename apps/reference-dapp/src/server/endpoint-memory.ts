// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AVALANCHE-RPC-FEE-ALIGNMENT-001 (P02): what the display reads of one endpoint need not ask it again. The wallet snapshot, token discovery and the position scan each asked the same node which
 * chain it is and for the same contract code, on every visit.
 *
 *   the chain      that the endpoint answers for its network, for `CHAIN_MS`. Only for reads that show something: a Review, a signature, an execution and a reconciliation ask for themselves, always, and
 *                  another endpoint is another key, so a change of provider is verified before its first read.
 *   the contracts  the code of the contracts named by the caller, all of them immutable (no proxy, never an account), as long as `DeploymentFactCache` keeps its facts (`public-testnet-service.ts`). One with a
 *                  pinned hash is kept only when it matches, and whoever asked still checks it. An EIP-7702 designator is never kept: an account can change it.
 *
 * A failure is never kept, nor is an answer for another chain or no code. Balances, allowances, prices, quotes and blocks are not here. `GRYLOO_DEPLOYMENT_FACT_CACHE=off` turns this off too.
 */
import { createHash } from 'node:crypto';
import type { Rpc } from './public-testnet-service.ts';

type Env = Readonly<Record<string, string | undefined>>;
/** Multicall3: the same address on every EVM chain that has it, with no owner and no upgrade. */
export const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
/** About one visit: the snapshot, its discovery and its positions, and whoever reads the same network beside it. */
const CHAIN_MS = 60_000;
const CONTRACT_MS = 600_000, ENDPOINTS = 64;
/** Lowercase address → the SHA-256 its code must have, or null where its presence is the fact. */
export type ImmutableContracts = Readonly<Record<string, string | null>>;
type Memory = Map<string, { readonly at: number; readonly value: unknown }>;
const process_ = new Map<string, Memory>();
/** The process environment's clients of one endpoint share what it said; any other environment (tests) keeps its own. */
function memoryOf(env: Env, endpoint: string, chainId: number): Memory {
  if (env !== process.env) return new Map();
  const key = JSON.stringify([chainId, endpoint]), held = process_.get(key) ?? new Map() as Memory;
  process_.delete(key); process_.set(key, held);
  while (process_.size > ENDPOINTS) process_.delete(process_.keys().next().value!);
  return held;
}
const immutable = (code: unknown, pin: string | null): boolean => typeof code === 'string' && /^0x(?:[0-9a-fA-F]{2})+$/.test(code) && !code.toLowerCase().startsWith('0xef0100') &&
  (pin === null || createHash('sha256').update(Buffer.from(code.slice(2), 'hex')).digest('hex') === pin);

/** `rpc`, bound to one endpoint of one chain, without the questions above. `chain`: only for a client whose reads are shown and never authorize anything. */
export function rememberingRpc(rpc: Rpc, of: { readonly chainId: number; readonly endpoint: string; readonly contracts: ImmutableContracts; readonly chain?: boolean }, env: Env, now: () => number = Date.now): Rpc {
  if (env.GRYLOO_DEPLOYMENT_FACT_CACHE === 'off') return rpc;
  const memory = memoryOf(env, of.endpoint, of.chainId);
  return async (method, params, context) => {
    const ask = () => context ? rpc(method, params, context) : rpc(method, params);
    const contract = method === 'eth_getCode' && typeof params[0] === 'string' ? params[0].toLowerCase() : null;
    const isChain = method === 'eth_chainId' && of.chain === true;
    if (!isChain && (contract === null || !Object.hasOwn(of.contracts, contract))) return ask();
    const key = isChain ? 'chain' : contract!, held = memory.get(key), at = now();
    if (held && at >= held.at && at - held.at < (isChain ? CHAIN_MS : CONTRACT_MS)) return held.value;
    memory.delete(key);
    const value = await ask();
    if (isChain ? typeof value === 'string' && /^0x[0-9a-fA-F]{1,16}$/.test(value) && BigInt(value) === BigInt(of.chainId) : immutable(value, of.contracts[contract!]!)) memory.set(key, { at, value });
    return value;
  };
}

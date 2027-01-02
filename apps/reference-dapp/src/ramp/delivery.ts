// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: finding a bought asset on the network. Read-only, over the endpoints this deployment already configures for the chain.
 *
 * A candidate is a transfer of exactly this asset into exactly this wallet, after the purchase was written down, as deep as FloFi asks of its own transactions (finalized on Solana), in a transaction the
 * wallet neither sent nor paid anything with: the output of the person's own swap is not a delivery. The provider's sending address and the amount are not known in advance, so two candidates are two, and
 * the caller decides nothing by guessing between them (`service.ts`).
 */
import { EVM_NETWORKS, JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { associatedTokenAddress, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { evmRpcOverride } from '../server/evm-rpc-configuration.ts';
import { logScanRpc } from '../server/log-scan-rpc.ts';
import { createBaseSepoliaReadRpc, logRangeRefused, pacedReadRpc, readPacingFor } from '../server/public-testnet-rpc.ts';
import { createSolanaRpc, solanaRpcOverride } from '../server/solana-rpc.ts';
import type { RampRoute } from './providers.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type EvmRead = (method: string, params: readonly unknown[]) => Promise<unknown>;
export type Delivery = { readonly tx: string; readonly index: number; readonly amount: string };
/** `through`: the last block that was read whole, for the next read to go on from. Null where the network is not read by block. */
export type DeliveryRead = { readonly found: readonly Delivery[]; readonly through: number | null };
export type DeliveryWatch = { readonly wallet: string; /** The first block that may hold it. */ readonly from: number | null; readonly since: Date };
export type DeliveryReader = {
  /** Where the network is now, for what is written down before a payment; null where time is enough. */ readonly position: (route: RampRoute) => Promise<number | null>;
  readonly read: (route: RampRoute, watch: DeliveryWatch) => Promise<DeliveryRead>;
};

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', HASH = /^0x[0-9a-f]{64}$/, WORD = /^0x[0-9a-f]{64}$/;
const invalid = (): never => { throw new Error('RAMP_NETWORK_ANSWER_INVALID'); };
const quantity = (value: unknown): number => { const n = typeof value === 'string' && /^0x[0-9a-fA-F]{1,13}$/.test(value) ? Number(BigInt(value)) : NaN; return Number.isSafeInteger(n) ? n : invalid(); };
const tag = (block: number) => `0x${block.toString(16)}`, topic = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
/** Blocks asked for at once (fewer where a provider takes fewer), and how many such questions one read makes: the rest is read the next time. */
const WINDOW = 2_000, LEAST_WINDOW = 10, QUESTIONS = 16;

export async function readEvmDeliveries(rpc: EvmRead, route: RampRoute, { wallet, from }: DeliveryWatch): Promise<DeliveryRead> {
  const profile = EVM_NETWORKS.of(route.network);
  if (!profile || from === null) return invalid();
  const safe = quantity(await rpc('eth_blockNumber', [])) - profile.confirmations + 1, mine = topic(wallet), seen = new Map<string, Delivery[]>();
  let through = from - 1;
  for (let at = from, asked = 0, width = WINDOW; at <= safe && asked < QUESTIONS; asked++) {
    const to = Math.min(at + width - 1, safe);
    const logs = await rpc('eth_getLogs', [{ address: route.asset, fromBlock: tag(at), toBlock: tag(to), topics: [TRANSFER, null, mine] }]).catch((cause: unknown) => { if (logRangeRefused(cause) && to - at + 1 > LEAST_WINDOW) return null; throw cause; });
    if (logs === null) { width = Math.max(LEAST_WINDOW, Math.floor((to - at + 1) / 4)); continue; }
    for (const entry of Array.isArray(logs) ? logs : invalid()) {
      const log = object(entry), topics = Array.isArray(log.topics) ? log.topics.map(String) : invalid(), tx = String(log.transactionHash).toLowerCase(), amount = String(log.data).toLowerCase(), block = quantity(log.blockNumber);
      // A node that answers about another token, wallet or block is not believed at all.
      if (log.removed === true || String(log.address).toLowerCase() !== route.asset || topics.length !== 3 || topics[0]!.toLowerCase() !== TRANSFER || topics[2]!.toLowerCase() !== mine || !HASH.test(tx) || !WORD.test(amount) || block < at || block > to) return invalid();
      if (BigInt(amount) > 0n) seen.set(tx, [...seen.get(tx) ?? [], { tx, index: quantity(log.logIndex), amount: BigInt(amount).toString() }]);
    }
    through = to; at = to + 1;
    // One that is found is settled before more is read.
    if (seen.size) break;
  }
  const found: Delivery[] = [];
  for (const [tx, credits] of seen) {
    const receipt = object(await rpc('eth_getTransactionReceipt', [tx])), logs = Array.isArray(receipt.logs) ? receipt.logs.map(object) : invalid();
    if (receipt.status !== '0x1' || String(receipt.transactionHash).toLowerCase() !== tx) return invalid();
    const spent = logs.some(log => Array.isArray(log.topics) && log.topics.length >= 3 && String(log.topics[0]).toLowerCase() === TRANSFER && String(log.topics[1]).toLowerCase() === mine);
    if (String(receipt.from).toLowerCase() !== wallet && !spent) found.push(...credits);
  }
  return { found, through };
}

/** Transactions looked into at one read, and how far the clock of a block may be from ours. */
const SIGNATURES = 50, LOOKS = 12, SKEW_SECONDS = 90;
export async function readSolanaDeliveries(rpc: SolanaRpc, route: RampRoute, { wallet, since }: DeliveryWatch): Promise<DeliveryRead> {
  const { token, associatedToken } = JUPITER_SOLANA_MAINNET.programs, account = associatedTokenAddress(wallet, route.asset, token, associatedToken), from = Math.floor(since.getTime() / 1000) - SKEW_SECONDS;
  const list = await rpc('getSignaturesForAddress', [account, { limit: SIGNATURES, commitment: 'finalized' }]);
  const recent = (Array.isArray(list) ? list : invalid()).map(object).filter(item => item.err === null && Number.isSafeInteger(item.blockTime) && (item.blockTime as number) >= from);
  const found: Delivery[] = [];
  // The oldest first: what came right after the payment is looked into before what came later.
  for (const { signature } of recent.reverse().slice(0, LOOKS)) {
    if (typeof signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)) return invalid();
    const value = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
    if (value === null) continue;
    const answer = object(value), meta = object(answer.meta), body = object(answer.transaction), keys = object(body.message).accountKeys;
    if (!Array.isArray(body.signatures) || body.signatures[0] !== signature || !Array.isArray(keys) || meta.err !== null) return invalid();
    // A transaction the wallet signed is its own.
    if (keys.map(object).some(key => key.pubkey === wallet && key.signer === true)) continue;
    const held = (rows: unknown, mint: string | null) => (Array.isArray(rows) ? rows.map(object) : []).filter(row => row.owner === wallet && (mint === null || row.mint === mint)).reduce((sum, row) => { const units = object(row.uiTokenAmount).amount;
      return sum + (typeof units === 'string' && /^\d{1,20}$/.test(units) ? BigInt(units) : invalid()); }, 0n);
    const amount = held(meta.postTokenBalances, route.asset) - held(meta.preTokenBalances, route.asset);
    if (amount > 0n) found.push({ tx: signature, index: 0, amount: amount.toString() });
  }
  return { found, through: null };
}

const METHODS = Object.freeze(['eth_chainId', 'eth_blockNumber', 'eth_getLogs', 'eth_getTransactionReceipt']);
/** The reader of this deployment. Endpoints: `GRYLOO_<NETWORK>_RPC_URL` and its fallbacks, as everywhere else. */
export function deploymentDeliveries(env: Env): DeliveryReader {
  const evm = new Map<string, EvmRead>();
  let solana: SolanaRpc | null = null;
  const evmOf = (route: RampRoute): EvmRead => {
    const held = evm.get(route.network), profile = EVM_NETWORKS.of(route.network) ?? invalid();
    if (held) return held;
    const own = evmRpcOverride(route.network, env), url = own || profile.rpc.endpoint;
    const rpc = logScanRpc(pacedReadRpc(createBaseSepoliaReadRpc(url, METHODS), readPacingFor(env, Boolean(own))), profile.chainId, url, env) as EvmRead;
    evm.set(route.network, rpc);
    return rpc;
  };
  const chain = async (route: RampRoute, rpc: EvmRead) => { if (quantity(await rpc('eth_chainId', [])) !== EVM_NETWORKS.of(route.network)!.chainId) throw new Error('WRONG_PROVIDER_CHAIN'); return rpc; };
  return {
    async position(route) { return route.ecosystem === 'evm' ? quantity(await (await chain(route, evmOf(route)))('eth_blockNumber', [])) : null; },
    async read(route, watch) {
      if (route.ecosystem === 'evm') return readEvmDeliveries(await chain(route, evmOf(route)), route, watch);
      solana ??= createSolanaRpc(solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, 'RAMP_RPC_CONFIGURATION_INVALID') ?? JUPITER_SOLANA_MAINNET.rpc, false);
      return readSolanaDeliveries(solana, route, watch);
    },
  };
}

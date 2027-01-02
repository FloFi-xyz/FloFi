// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-ONRAMP-001: finding a bought asset on the network. Read-only, over the endpoints this deployment already configures for the chain.
 *
 * A candidate is a transfer of exactly this asset into exactly this wallet, after the purchase was written down, as deep as FloFi asks of its own transactions (finalized on Solana), in a transaction the
 * wallet neither sent nor paid anything with: the output of the person's own swap is not a delivery. (What another wallet of theirs sends, an automation's for one, cannot be told from a stranger's.) The provider's sending address and the exact amount are not known in advance. `fits` leaves out what
 * cannot be this purchase (dust, or far more than was paid), and where two are left they are two: the caller decides nothing by guessing between them (`service.ts`).
 */
import { EVM_NETWORKS, JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { associatedTokenAddress, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { otherReadUrls } from '../server/bridge-read-rpc.ts';
import { evmRpcOverride } from '../server/evm-rpc-configuration.ts';
import { logScanRpc } from '../server/log-scan-rpc.ts';
import { createBaseSepoliaReadRpc, logRangeRefused, pacedReadRpc, readPacingFor } from '../server/public-testnet-rpc.ts';
import { createSolanaRpc, solanaRpcOverride } from '../server/solana-rpc.ts';
import { RAMP_PROVIDERS, type RampRoute } from './providers.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type EvmRead = (method: string, params: readonly unknown[]) => Promise<unknown>;
/** `index`: which transfer of the transaction (its log on EVM, the credited token account on Solana). `position`: its block or slot. */
export type Delivery = { readonly tx: string; readonly index: number; readonly amount: string; readonly position: number };
/** `through`: the last block or slot that is sure to have been read, for the next read to go on from. `found`: what fits, with what a good stretch after the first of them holds. */
export type DeliveryRead = { readonly found: readonly Delivery[]; readonly through: number };
export type DeliveryWatch = { readonly wallet: string; /** The first block or slot that may hold it. */ readonly from: number;
  /** Whether an amount, in the asset's smallest units, can be this purchase, or its transaction is the one the provider named. Nothing else is looked into. */ readonly fits: (units: bigint, tx: string) => boolean };
export type DeliveryReader = {
  /** Where the network is now, for what is written down before a payment. */ readonly position: (route: RampRoute) => Promise<number>;
  readonly read: (route: RampRoute, watch: DeliveryWatch) => Promise<DeliveryRead>;
  /** The networks this process has no endpoint to search: the public one of an EVM network answers no question about transfers. */ readonly blind?: readonly string[];
};

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', HASH = /^0x[0-9a-f]{64}$/, WORD = /^0x[0-9a-f]{64}$/;
/** `UserOperationEvent(userOpHash, sender, paymaster, …)` of ERC-4337: an operation of a smart wallet, which somebody else sends. */
const USER_OPERATION = '0x49628fd1471006c1482da88028e9ce4dbb080b815c9b0344d39e5a8e6ec1419f';
const invalid = (): never => { throw new Error('RAMP_NETWORK_ANSWER_INVALID'); };
const quantity = (value: unknown): number => { const n = typeof value === 'string' && /^0x[0-9a-fA-F]{1,13}$/.test(value) ? Number(BigInt(value)) : NaN; return Number.isSafeInteger(n) ? n : invalid(); };
const tag = (block: number) => `0x${block.toString(16)}`, topic = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
/**
 * Blocks asked for at once (fewer where a provider takes fewer), and how many such questions one read makes: the rest is read the next time. With a candidate in hand it goes on for longer, because
 * another one may follow it: what is not reached even then came days later, and is not waited for. `RECEIPTS`: how many transactions one read looks into. `RECENT`: the newest blocks are read and never counted as read, since a node behind the others answers that they hold nothing.
 */
const WINDOW = 2_000, LEAST_WINDOW = 10, QUESTIONS = 16, QUESTIONS_HOLDING = 64, RECENT = 60, RECEIPTS = 24;

export async function readEvmDeliveries(rpc: EvmRead, route: RampRoute, { wallet, from, fits }: DeliveryWatch): Promise<DeliveryRead> {
  const profile = EVM_NETWORKS.of(route.network);
  if (!profile) return invalid();
  const safe = quantity(await rpc('eth_blockNumber', [])) - profile.confirmations + 1, mine = topic(wallet), seen = new Map<string, Delivery[]>();
  let through = from - 1;
  for (let at = from, asked = 0, width = WINDOW; at <= safe && asked < (seen.size ? QUESTIONS_HOLDING : QUESTIONS); asked++) {
    const to = Math.min(at + width - 1, safe);
    const logs = await rpc('eth_getLogs', [{ address: route.asset, fromBlock: tag(at), toBlock: tag(to), topics: [TRANSFER, null, mine] }]).catch((cause: unknown) => { if (logRangeRefused(cause) && to - at + 1 > LEAST_WINDOW) return null; throw cause; });
    if (logs === null) { width = Math.max(LEAST_WINDOW, Math.floor((to - at + 1) / 4)); continue; }
    for (const entry of Array.isArray(logs) ? logs : invalid()) {
      const log = object(entry), topics = Array.isArray(log.topics) ? log.topics.map(String) : invalid(), tx = String(log.transactionHash).toLowerCase(), amount = String(log.data).toLowerCase(), block = quantity(log.blockNumber);
      // A node that answers about another token, wallet or block is not believed at all.
      if (log.removed === true || String(log.address).toLowerCase() !== route.asset || topics.length !== 3 || topics[0]!.toLowerCase() !== TRANSFER || topics[2]!.toLowerCase() !== mine || !HASH.test(tx) || !WORD.test(amount) || block < at || block > to) return invalid();
      if (BigInt(amount) > 0n && fits(BigInt(amount), tx)) seen.set(tx, [...seen.get(tx) ?? [], { tx, index: quantity(log.logIndex), amount: BigInt(amount).toString(), position: block }]);
    }
    through = to; at = to + 1;
  }
  const found: Delivery[] = [], first = (credits: readonly Delivery[]) => Math.min(...credits.map(({ position }) => position));
  for (const [at, [tx, credits]] of [...seen].sort(([, a], [, b]) => first(a) - first(b)).entries()) {
    if (at >= RECEIPTS) { through = Math.min(through, first(credits) - 1); break; }
    const receipt = object(await rpc('eth_getTransactionReceipt', [tx])), logs = Array.isArray(receipt.logs) ? receipt.logs.map(object) : invalid();
    if (receipt.status !== '0x1' || String(receipt.transactionHash).toLowerCase() !== tx) return invalid();
    const about = (event: string, at: number) => logs.some(log => Array.isArray(log.topics) && log.topics.length >= 3 && String(log.topics[0]).toLowerCase() === event && String(log.topics[at]).toLowerCase() === mine);
    // The wallet sent it, paid with a token in it, or asked for it through somebody who sends its operations: its own act, and no delivery.
    if (String(receipt.from).toLowerCase() !== wallet && !about(TRANSFER, 1) && !about(USER_OPERATION, 2)) found.push(...credits);
  }
  return { found, through: Math.min(through, safe - RECENT) };
}

/** Transactions listed at once (the most the network gives) and how many such lists, and how many of them are looked into: the rest is, the next time. With a candidate in hand more are. */
const SIGNATURES = 1_000, LISTS = 5, LOOKS = 12, LOOKS_HOLDING = 48;
export async function readSolanaDeliveries(rpc: SolanaRpc, route: RampRoute, { wallet, from, fits }: DeliveryWatch): Promise<DeliveryRead> {
  const { token, associatedToken } = JUPITER_SOLANA_MAINNET.programs, account = associatedTokenAddress(wallet, route.asset, token, associatedToken);
  const slotOf = (item: Record<string, unknown>): number => Number.isSafeInteger(item.slot) ? item.slot as number : invalid();
  // The oldest first, and on from there the next time.
  const listed: Record<string, unknown>[] = [];
  for (let lists = 0, before: unknown; ; lists++) {
    const list = await rpc('getSignaturesForAddress', [account, { limit: SIGNATURES, commitment: 'finalized', ...before === undefined ? {} : { before } }]), page = (Array.isArray(list) ? list : invalid()).map(object);
    // Nothing at all before a transaction it listed: this node does not know that one, which is no end of the list.
    if (before !== undefined && !page.length) return invalid();
    listed.push(...page);
    if (page.length < SIGNATURES || slotOf(page.at(-1)!) < from) break;
    // More than can be listed is not read at all.
    if (lists + 1 >= LISTS) return invalid();
    before = page.at(-1)!.signature;
  }
  const recent = listed.filter(item => slotOf(item) >= from && item.err === null).sort((a, b) => slotOf(a) - slotOf(b)), found: Delivery[] = [];
  let at = 0;
  for (; at < recent.length && at < (found.length ? LOOKS_HOLDING : LOOKS); at++) {
    const { signature, slot } = recent[at]!;
    if (typeof signature !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)) return invalid();
    const value = await rpc('getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 1 }]);
    // Listed, and this node does not have it yet: it may be the very one, so this read ends here and the next one begins with it.
    if (value === null) break;
    const answer = object(value), meta = object(answer.meta), body = object(answer.transaction), keys = object(body.message).accountKeys;
    if (!Array.isArray(body.signatures) || body.signatures[0] !== signature || !Array.isArray(keys) || meta.err !== null) return invalid();
    // A transaction the wallet signed is its own.
    if (keys.map(object).some(key => key.pubkey === wallet && key.signer === true)) continue;
    const held = (rows: unknown, mint: string) => (Array.isArray(rows) ? rows.map(object) : []).filter(row => row.owner === wallet && row.mint === mint).reduce((sum, row) => { const units = object(row.uiTokenAmount).amount;
      return sum + (typeof units === 'string' && /^\d{1,20}$/.test(units) ? BigInt(units) : invalid()); }, 0n);
    const amount = held(meta.postTokenBalances, route.asset) - held(meta.preTokenBalances, route.asset);
    if (amount <= 0n || !fits(amount, signature)) continue;
    // One transaction may pay several wallets of FloFi: the account that was credited tells which.
    const credited = (Array.isArray(meta.postTokenBalances) ? meta.postTokenBalances.map(object) : []).find(row => row.owner === wallet && row.mint === route.asset)?.accountIndex;
    found.push({ tx: signature, index: Number.isSafeInteger(credited) && (credited as number) >= 0 ? credited as number : invalid(), amount: amount.toString(), position: slot as number });
  }
  const next = recent[at];
  return { found, through: Math.max(from - 1, next ? slotOf(next) - 1 : recent.length ? slotOf(recent.at(-1)!) : 0) };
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
  const solanaOf = (): SolanaRpc => solana ??= createSolanaRpc(solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, 'RAMP_RPC_CONFIGURATION_INVALID') ?? JUPITER_SOLANA_MAINNET.rpc, false);
  const chain = async (route: RampRoute, rpc: EvmRead) => { if (quantity(await rpc('eth_chainId', [])) !== EVM_NETWORKS.of(route.network)!.chainId) throw new Error('WRONG_PROVIDER_CHAIN'); return rpc; };
  const searchable = ({ network, ecosystem }: RampRoute): boolean => { if (ecosystem !== 'evm') return true; const own = evmRpcOverride(network, env), profile = EVM_NETWORKS.of(network); return Boolean(own) || profile !== undefined && profile !== null && otherReadUrls(profile.chainId, profile.rpc.endpoint, env).length > 0; };
  return {
    blind: RAMP_PROVIDERS.flatMap(({ routes }) => routes.filter(route => !searchable(route)).map(({ network }) => network)),
    async position(route) {
      if (route.ecosystem === 'evm') return quantity(await (await chain(route, evmOf(route)))('eth_blockNumber', []));
      const slot = await solanaOf()('getSlot', [{ commitment: 'confirmed' }]);
      return Number.isSafeInteger(slot) && (slot as number) > 0 ? slot as number : invalid();
    },
    async read(route, watch) {
      if (route.ecosystem === 'evm') return readEvmDeliveries(await chain(route, evmOf(route)), route, watch);
      return readSolanaDeliveries(solanaOf(), route, watch);
    },
  };
}

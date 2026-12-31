// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: the chain reads behind a delivery's credit (`domain/delivery-credit.ts`). Read-only, and only for a delivery its
 * bridge already verified. A read that fails leaves the credit as it was, time included, so that it soon allows nothing (`CREDIT_FRESH_MS`).
 */
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';
import { CREDIT_REREAD_MS, type DeliveryCredit } from '../domain/delivery-credit.ts';

type Rpc = (method: string, params: readonly unknown[]) => Promise<unknown>;
const NODE_INTERFACE = '0x00000000000000000000000000000000000000c8', HASH = /^0x[0-9a-f]{64}$/, ADDRESS = /^0x[0-9a-f]{40}$/;
const quantity = (value: unknown): bigint => { if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(value)) throw new Error('PUBLIC_RPC_RESPONSE_INVALID'); return BigInt(value); };
const tag = (n: bigint) => `0x${n.toString(16)}`;
/** How many Ethereum blocks confirm the batch that holds this Arbitrum-chain block; 0 while no batch holds it (`NodeInterface.getL1Confirmations`). */
export const nitroL1Confirmations = async (rpc: Rpc, blockHash: string): Promise<bigint> =>
  quantity(await rpc('eth_call', [{ to: NODE_INTERFACE, data: `0xe5ca238c${blockHash.slice(2)}` }, 'latest']));
const heldAt = async (rpc: Rpc, owner: string, token: string | null, at: bigint): Promise<bigint> => quantity(token === null ? await rpc('eth_getBalance', [owner, tag(at)])
  : await rpc('eth_call', [{ to: token, data: `0x70a08231${owner.slice(2).padStart(64, '0')}` }, tag(at)]));

/**
 * The same reads with the network's newest block where a verifier asks for `safe`: a verifier that only looks at final blocks then checks everything it always checks about a
 * delivery that is not final yet. What it finds is only ever a credit's evidence, never the bridge's own.
 */
export const newestAsSafe = (rpc: Rpc): Rpc => (method, params) => rpc(method, method === 'eth_getBlockByNumber' && params[0] === 'safe' ? ['latest', ...params.slice(1)] : params);

/**
 * Whether a block has the depth FloFi asks of its own transactions on that network. A delivery is recorded only from there on: its record names one block and never changes, so a
 * delivery written down too early would end as divergent when the network merely moved it to the next block.
 */
export async function evmDeepEnough(rpc: Rpc, chain: string, blockNumber: number): Promise<boolean> {
  const profile = EVM_NETWORKS.of(chain);
  return !profile || quantity(await rpc('eth_blockNumber', [])) - BigInt(blockNumber) + 1n >= BigInt(profile.confirmations);
}

export type VerifiedEvmDelivery = { readonly chain: string; readonly recipient: string; /** Null: the network's own coin. */ readonly token: string | null; readonly amount: string;
  readonly blockNumber: number; readonly blockHash: string };
/**
 * The credit of a verified EVM delivery now, or null while it has none. `final`: the bridge already found its block at or below `safe`. What the wallet held just before the
 * delivery and at the `safe` block counts too: funds that left it since would be there again if the network went back.
 */
export async function evmDeliveryCredit(rpc: Rpc, delivery: VerifiedEvmDelivery, prior: DeliveryCredit | null, final: boolean, now: Date): Promise<DeliveryCredit | null> {
  const profile = EVM_NETWORKS.of(delivery.chain), recipient = delivery.recipient.toLowerCase(), token = delivery.token?.toLowerCase() ?? null, at = now.toISOString();
  if (prior?.level === 'LOST') return prior;
  if (final) return prior?.level === 'FINAL' ? prior : { level: 'FINAL', others: prior?.others ?? null, at };
  if (!profile || !HASH.test(delivery.blockHash) || !ADDRESS.test(recipient) || token !== null && !ADDRESS.test(token)) return prior;
  const landed = BigInt(delivery.blockNumber), head = quantity(await rpc('eth_blockNumber', []));
  if (head - landed + 1n < BigInt(profile.confirmations)) return prior;
  // A posted credit needs nothing more until the bridge reconciles, except that its block is still there.
  const settled = prior?.level === 'POSTED';
  const held = settled || token === null ? null : await heldBeside(rpc, { ...delivery, recipient, token }, landed, head, prior?.others ?? null).then(units => ({ units }), () => null);
  const others = held ? held.units : prior?.others ?? null;
  const posted = settled || profile.fees.model === 'NITRO' && await nitroL1Confirmations(rpc, delivery.blockHash).then(count => count >= BigInt(EVM_NETWORKS.named('ethereum')!.confirmations), () => false);
  // Read last, so that every read above was of a chain that still held the delivery.
  const block = await rpc('eth_getBlockByNumber', [tag(landed), false]) as { readonly hash?: unknown; readonly timestamp?: unknown } | null;
  const canonical = String(block?.hash).toLowerCase();
  if (canonical !== delivery.blockHash) return prior && HASH.test(canonical) ? { ...prior, level: 'LOST', at } : prior;
  const level = posted ? 'POSTED' as const : 'CONFIRMED' as const;
  // Each new time is a new line of the bridge's record, so on a network whose `safe` block stands still they end: the step then waits for the next level.
  const recent = now.getTime() / 1000 - Number(block?.timestamp) <= REREAD_SECONDS;
  if (prior?.level === level && prior.others === others) return level === 'CONFIRMED' && held && recent && now.getTime() - Date.parse(prior.at) >= CREDIT_REREAD_MS ? { ...prior, at } : prior;
  // The balance could not be read now: what was known of it keeps the time it was read at.
  return { level, others, at: level === 'CONFIRMED' && others !== null && !held && prior ? prior.at : at };
}
const REREAD_SECONDS = 30 * 60;
/** The most the wallet held of the token beside the delivery, now and before it. A balance that does not even hold the delivery says nothing: a node that is behind, or funds that moved on. */
async function heldBeside(rpc: Rpc, delivery: VerifiedEvmDelivery & { readonly token: string }, landed: bigint, head: bigint, prior: string | null): Promise<string | null> {
  const beside = await heldAt(rpc, delivery.recipient, delivery.token, head) - BigInt(delivery.amount);
  if (prior !== null) return beside > BigInt(prior) ? beside.toString() : prior;
  if (beside < 0n) return null;
  const safe = quantity((await rpc('eth_getBlockByNumber', ['safe', false]) as { readonly number?: unknown } | null)?.number);
  const before = await Promise.all([landed - 1n, ...safe < landed - 1n ? [safe] : []].map(block => heldAt(rpc, delivery.recipient, delivery.token, block)));
  return before.reduce((most, units) => units > most ? units : most, beside).toString();
}

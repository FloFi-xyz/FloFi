// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-004 (P05): a plan that several balances pay for holds them from the moment its run exists, and two plans never hold the same money.
 *
 * The hold is the run itself: every surface already counts what an open run still needs as reserved (`automations/commitments.ts`), until the run ends or each step settles, and nothing else releases it.
 * What was missing is the check. It is made inside the transaction that creates the run, under one lock per wallet that EVERY run creation takes (`pg-store.ts`), so of two plans that want the same
 * balance the second one sees the first. A plan the balances do not cover is not created, and nothing of it was signed.
 *
 * The balances come from the chain, read for this check and before the lock with the token catalogs the open work names, so no request to a network is made while it is held. What left a wallet after that read is still in it, and is counted as gone.
 * Whatever could not be read refuses the plan. It reserves nothing on chain: something signed outside FloFi can still spend the money, so each step is simulated and reviewed on the balance it finds.
 */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';
import { needsOf, type CommitmentOptions } from '../automations/commitments.ts';
import type { FundingRefusal } from '../domain/editor-run.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { nativeReserveOf } from '../domain/native-reserve.ts';
import { canonicalStablecoin, issuerAsset } from '../domain/price-assets.ts';
import type { WorkflowComposition } from '../engine/strategy-engine';
import { stepInputs, stepOutput, toppedUpSteps, type AssetIdentity } from '../engine/workflow-bindings';
import { walletHoldsOf } from '../server/wallet-holds.ts';
import type { WalletSet } from './pg-store.ts';

/** The balances of the run's wallets, by snapshot key (`base:0x…`, `solana:native`), each with the time it was read. A key that is not there was read as none only when its network is in `networks`. */
export type FundingBalances = { readonly units: ReadonlyMap<string, bigint>; readonly networks: ReadonlyMap<string, string> };
export type FundingBalanceReader = (wallets: WalletSet) => Promise<FundingBalances>;
const refuse = (code: FundingRefusal): never => { throw new Error(code); };

const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
const keyOf = ({ chainId, address }: Pick<AssetIdentity, 'chainId' | 'address'>): string | null => { const network = networkIdentity(chainId)?.key; return network ? `${network}:${address === NATIVE || address === WRAPPED_SOL ? 'native' : address}` : null; };
const issuerOf = ({ chainId, address }: AssetIdentity): string | null => address === NATIVE ? 'ETH' : issuerAsset(networkIdentity(chainId)?.key ?? '', address);
const kindOf = (asset: AssetIdentity): string | null => asset.address !== NATIVE && canonicalStablecoin(asset.chainId, asset.address, asset.decimals) ? 'USD' : issuerOf(asset);
const slippageOf = (workflow: WorkflowComposition, at: number): bigint => { const bps = (workflow.strategy as { readonly steps?: readonly { readonly slippageBps?: unknown }[] }).steps?.[at]?.slippageBps; return typeof bps === 'number' && Number.isInteger(bps) && bps >= 0 && bps < 10_000 ? BigInt(bps) : 0n; };
/**
 * What the earlier steps are sure to bring of the token a last step takes an exact amount of: what each sends, in its units, less the slippage it accepts. A step whose token is not of the same kind can bring
 * any amount, and says nothing here: the last step then rests on its own simulation, as it always did. Dollar tokens of two issuers are let differ by one percent.
 */
function incoming(workflow: WorkflowComposition): ReadonlyMap<string, bigint | null> {
  const brought = new Map<string, bigint | null>(), last = toppedUpSteps(workflow.steps, workflow.bindings);
  for (const index of last) for (const input of stepInputs(workflow.steps[index]!)) {
    const key = keyOf(input); if (!key) continue;
    for (const [at, step] of workflow.steps.slice(0, index).entries()) {
      const output = stepOutput(step), sent = stepInputs(step)[0];
      if (!output || keyOf(output) !== key || !sent) continue;
      const kind = kindOf(sent), units = sent.decimals <= output.decimals ? BigInt(sent.amount) * 10n ** BigInt(output.decimals - sent.decimals) : BigInt(sent.amount) / 10n ** BigInt(sent.decimals - output.decimals) + 1n;
      const same = issuerOf(sent) !== null && issuerOf(sent) === issuerOf(output), sure = kind === null || kind !== kindOf(output) ? null : units * (10_000n - slippageOf(workflow, at)) / 10_000n * (same ? 100n : 101n) / 100n, before = brought.get(key);
      brought.set(key, before === null || sure === null ? null : (before ?? 0n) + sure);
    }
  }
  return brought;
}

/** Refuses a run whose approval ended while it was being claimed (`revokeForRequester` with `unstarted`): its row stays locked until this transaction ends, so one of the two always sees the other. */
export async function assertClaimed(tx: Queryable, tenantId: string, handoffId: string): Promise<void> {
  const status = (await tx.query<{ status: string }>('SELECT status FROM mcp_handoffs WHERE tenant_id = $1 AND handoff_id = $2 FOR UPDATE', [tenantId, handoffId])).rows[0]?.status;
  if (status !== 'CLAIMED' && status !== 'APPLIED') throw new Error('APPROVAL_REVOKED');
}

/**
 * Refuses the run just written in this transaction when the wallets do not have what it takes beside everything else that is open. Its caller holds the lock of every wallet of the run, and rolls back on a refusal.
 */
export async function assertFunded(tx: Queryable, tenantId: string, wallets: WalletSet, workflow: WorkflowComposition, balances: FundingBalances, now: Date, options: Pick<CommitmentOptions, 'feeOnTop'> = {}): Promise<void> {
  const brought = incoming(workflow);
  for (const [namespace, address] of Object.entries(wallets) as ['eip155' | 'solana', string][]) {
    const own = needsOf({ strategy: workflow.strategy, hash: workflow.workflowHash }, workflow, namespace, options.feeOnTop === true);
    if (!own.size) continue;
    const holds = await walletHoldsOf(tx, tenantId, { namespace, address }, now, { ...options, prepareCatalogs: async () => false });
    if (holds.code !== null) refuse('FUNDING_RESERVATION_UNAVAILABLE');
    for (const [key, needed] of own) {
      const network = key.slice(0, key.indexOf(':')), readAt = balances.networks.get(network);
      if (!readAt) refuse('FUNDING_BALANCE_UNREAD');
      const units = balances.units.get(key) ?? 0n, reserve = key.endsWith(':native') ? nativeReserveOf(network) ?? refuse('FUNDING_BALANCE_UNREAD') : 0n;
      // What is held already counts this run: the rest of it is everybody else's. Money that left after the balance was read is still in that figure.
      const held = BigInt(holds.held.find(item => item.asset === key)?.units ?? '0'), gone = holds.landed.filter(item => item.asset === key && Date.parse(readAt!) < Date.parse(item.at) + 1_000).reduce((sum, item) => sum + BigInt(item.units), 0n);
      const others = (held > needed ? held - needed : 0n) + gone, more = brought.get(key);
      if (more === null) continue;
      const wanted = needed > (more ?? 0n) ? needed - (more ?? 0n) : 0n, have = units > reserve ? units - reserve : 0n;
      if (have < wanted) refuse('FUNDING_BALANCE_SHORT');
      if (have < wanted + others) refuse('FUNDING_BALANCE_RESERVED');
    }
  }
}

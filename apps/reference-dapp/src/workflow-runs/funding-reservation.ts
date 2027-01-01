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
 *
 * BUILD-FLOFI-UFA-006 (P05): a plan is whole only with its network fees. Each step must have a way to pay its own from what the wallets hold now, in the order the steps run, or there is no run. What a token has
 * to pay is held with the rest of the plan until its step ends (`feeHolds`), so a second plan cannot spend it first.
 *
 * BUILD-FLOFI-HARDENING-002 (P02): so is what the network's own coin has to pay, at its estimate until the step is prepared and at the prepared figure from then on (`commitments.ts`). It is taken out of the reserve
 * every wallet keeps for fees (`native-reserve.ts`) first, and out of the rest of the coin only beyond it: the two are never left both.
 */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';
import { needsOf, type CommitmentOptions } from '../automations/commitments.ts';
import type { FundingRefusal } from '../domain/editor-run.ts';
import { feesInOrder, type FeeAction, type FeePrices, type FeeStep, type FeeWallet, type NetworkFeeFacts } from '../domain/network-fees.ts';
import { networkIdentity, type NetworkIdentity } from '../domain/network-registry.ts';
import { nativeReserveOf } from '../domain/native-reserve.ts';
import { canonicalStablecoin, issuerAsset } from '../domain/price-assets.ts';
import type { WorkflowComposition } from '../engine/strategy-engine';
import { stepInputs, stepOutput, toppedUpSteps, type AssetIdentity } from '../engine/workflow-bindings';
import type { AuthorizationTerms } from '../domain/authorization-terms.ts';
import { feeOnTopOf } from '../platform-fee/networks.ts';
import { walletHoldsOf } from '../server/wallet-holds.ts';
import type { WalletSet } from './pg-store.ts';

/** The balances of the run's wallets, by snapshot key (`base:0x…`, `solana:native`), each with the time it was read. A key that is not there was read as none only when its network is in `networks`. */
export type FundingBalances = { readonly units: ReadonlyMap<string, bigint>; readonly networks: ReadonlyMap<string, string> };
export type FundingBalanceReader = (wallets: WalletSet) => Promise<FundingBalances>;
/** How network fees can be paid here now, and what the coins that pay them are worth. Null facts, or a price that is not there, were not read. */
export type FundingFees = { readonly facts: NetworkFeeFacts | null; readonly prices: FeePrices };
/** What a step's fee takes of a token or of the network's own coin, held until that step ends. */
export type FeeHold = { readonly step: number; readonly asset: string; readonly units: string };
const least = (a: bigint, b: bigint) => a < b ? a : b;
const refuse = (code: FundingRefusal): never => { throw new Error(code); };

const NATIVE = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
const keyOf = ({ chainId, address }: Pick<AssetIdentity, 'chainId' | 'address'>): string | null => { const network = networkIdentity(chainId)?.key; return network ? `${network}:${address === NATIVE || address === WRAPPED_SOL ? 'native' : address}` : null; };
const issuerOf = ({ chainId, address }: AssetIdentity): string | null => issuerAsset(networkIdentity(chainId)?.key ?? '', address === NATIVE ? null : address);
const slippageOf = (workflow: WorkflowComposition, at: number): bigint => { const bps = (workflow.strategy as { readonly steps?: readonly { readonly slippageBps?: unknown }[] }).steps?.[at]?.slippageBps; return typeof bps === 'number' && Number.isInteger(bps) && bps >= 0 && bps < 10_000 ? BigInt(bps) : 0n; };
/**
 * What the earlier steps are sure to bring of the token a last step takes an exact amount of. BUILD-FLOFI-HARDENING-002 (P03): the least the quote its owner agreed to guarantees, and no request that brings less is
 * handed to a wallet before they agree to that too (`run-authorization.ts`). Without a quote, a token of the same issuer brings what is sent less the slippage it accepts, and any other brings nothing that can be
 * counted on: two dollars of two issuers, or two tokens of one symbol, are not the same money. The same issuer never brings more than what is sent.
 */
type Incoming = { /** By asset, in all. */ readonly brought: ReadonlyMap<string, bigint>; /** By the step that takes it first: money arrives once, however many steps after it spend the same token. */ readonly at: ReadonlyMap<number, bigint> };
function incoming(workflow: WorkflowComposition, terms: AuthorizationTerms | null): Incoming {
  const brought = new Map<string, bigint>(), first = new Map<number, bigint>(), counted = new Set<string>(), last = toppedUpSteps(workflow.steps, workflow.bindings);
  for (const index of last) for (const input of stepInputs(workflow.steps[index]!)) {
    const key = keyOf(input); if (!key) continue;
    for (const [at, step] of workflow.steps.slice(0, index).entries()) {
      const output = stepOutput(step), sent = stepInputs(step)[0];
      if (!output || keyOf(output) !== key || !sent || counted.has(`${at}|${key}`)) continue;
      counted.add(`${at}|${key}`);
      const units = sent.decimals <= output.decimals ? BigInt(sent.amount) * 10n ** BigInt(output.decimals - sent.decimals) : BigInt(sent.amount) / 10n ** BigInt(sent.decimals - output.decimals) + 1n;
      const same = issuerOf(sent) !== null && issuerOf(sent) === issuerOf(output), shown = terms?.steps[at]?.brings, quoted = shown?.asset === key && shown.least !== null ? BigInt(shown.least) : null;
      const sure = quoted !== null ? same ? least(quoted, units) : quoted : same ? units * (10_000n - slippageOf(workflow, at)) / 10_000n : 0n;
      brought.set(key, (brought.get(key) ?? 0n) + sure); first.set(index, (first.get(index) ?? 0n) + sure);
    }
  }
  return { brought, at: first };
}

/** Refuses a run whose approval ended while it was being claimed (`revokeForRequester` with `unstarted`): its row stays locked until this transaction ends, so one of the two always sees the other. */
export async function assertClaimed(tx: Queryable, tenantId: string, handoffId: string): Promise<void> {
  const status = (await tx.query<{ status: string }>('SELECT status FROM mcp_handoffs WHERE tenant_id = $1 AND handoff_id = $2 FOR UPDATE', [tenantId, handoffId])).rows[0]?.status;
  if (status !== 'CLAIMED' && status !== 'APPLIED') throw new Error('APPROVAL_REVOKED');
}

const ACTIONS: Readonly<Record<string, FeeAction>> = { swap: 'SWAP', bridge: 'BRIDGE', transfer: 'TRANSFER' };
/**
 * The steps as `network-fees.ts` reads them, in the order they run. `asks`: what the route that was shown charges of the coin beside its gas, which no balance or gas price says. `arriving`: what arrives of the token a step takes an exact amount of.
 */
function feeSteps(workflow: WorkflowComposition, balances: FundingBalances, arriving: Incoming['at'], terms: AuthorizationTerms | null, feeOnTop: boolean): readonly FeeStep[] {
  const topped = new Set(toppedUpSteps(workflow.steps, workflow.bindings)), assetOf = ({ address, decimals }: AssetIdentity, chainId: string) => ({ chainId, address: address === NATIVE || address === WRAPPED_SOL ? null : address, decimals });
  return workflow.steps.map((step, index) => {
    // A step that takes nothing from the wallet (a withdrawal, a loan) still pays its network.
    const [input] = stepInputs(step), output = stepOutput(step), of = input ?? output, network = of && networkIdentity(of.chainId), ends = output && networkIdentity(output.chainId);
    if (!of || !network) return refuse('FUNDING_FEE_UNREAD');
    const spends = assetOf(of, network.chain), units = input ? BigInt(input.amount) : 0n, action = ACTIONS[step.strategy.action] ?? 'SUPPLY', crosses = Boolean(ends && ends.key !== network.key), gathered = topped.has(index);
    const brings = output && !crosses ? assetOf(output, network.chain) : undefined, routing = (step.strategy as { readonly routing?: string }).routing, shown = terms?.fees[index], said = shown?.most != null ? BigInt(shown.most) : undefined;
    return { action, network, spends, amount: feeOnTop && action === 'TRANSFER' ? units + feeOnTopOf(units, network.chain) : units, inPlan: true, gathered, ...gathered ? { arrives: arriving.get(index) ?? 0n } : {},
      ...crosses ? { to: ends!.chain, grouped: routing === undefined || routing === 'auto' || routing === 'across' } : {}, ...shown?.way === 'TOKEN' && said !== undefined ? { agreed: said } : {}, ...shown?.asks ? { asks: BigInt(shown.asks) } : {},
      ...brings && action === 'SWAP' ? { brings, opensAccount: network.chain.startsWith('solana:') && brings.address !== null && !balances.units.has(keyOf(output!)!) } : {} };
  });
}
/**
 * How each step pays its network from what is free now, and what has to be held for it. Refuses a plan with a step that has no way, or one nobody can tell. The coin of a network must hold the
 * estimate of every step it pays, one after another.
 */
function feeHolds(workflow: WorkflowComposition, balances: FundingBalances, others: ReadonlyMap<string, bigint>, gas: ReadonlyMap<string, bigint>, arriving: Incoming['at'], fees: FundingFees, terms: AuthorizationTerms | null, feeOnTop: boolean): readonly FeeHold[] {
  const free = (key: string) => { const units = balances.units.get(key) ?? 0n, held = (others.get(key) ?? 0n) + (gas.get(key) ?? 0n); return units > held ? units - held : 0n; };
  const walletOn = (network: NetworkIdentity): FeeWallet => ({ native: balances.networks.has(network.key) ? free(`${network.key}:native`) : null,
    tokens: [...balances.units.keys()].flatMap(key => { const address = key.slice(key.indexOf(':') + 1), symbol = key.startsWith(`${network.key}:`) && address !== 'native' ? canonicalStablecoin(network.chain, address, 6) : null; return symbol ? [{ address, symbol, decimals: 6, free: free(key) }] : []; }) });
  const steps = feeSteps(workflow, balances, arriving, terms, feeOnTop), left = new Map<string, bigint | null>();
  return feesInOrder(steps, walletOn, fees.facts, fees.prices).flatMap(({ way }, step): readonly FeeHold[] => {
    const { key } = steps[step]!.network, { spends, amount, arrives = 0n } = steps[step]!, coin = left.has(key) ? left.get(key)! : walletOn(steps[step]!.network).native, there = coin === null ? null : coin + (spends.address === null ? arrives : 0n), after = there === null ? null : spends.address === null ? there > amount ? there - amount : 0n : there;
    if (way.kind === 'NONE') return refuse('FUNDING_FEE_UNPAID');
    if (way.kind === 'UNKNOWN') return refuse('FUNDING_FEE_UNREAD');
    if (way.kind === 'NATIVE') {
      if (!way.sure && way.native === null) return refuse('FUNDING_FEE_UNREAD');
      if (!way.sure && (after === null || after < way.native!)) return refuse('FUNDING_FEE_UNPAID');
      left.set(key, after === null ? null : after - least(after, way.native ?? 0n));
      return way.native ? [{ step, asset: `${key}:native`, units: way.native.toString() }] : [];
    }
    left.set(key, after);
    // Out of the trade itself: the quote decides it, and no balance pays it.
    if (way.keep === null || way.address === null) return [];
    return [{ step, asset: `${key}:${way.address}`, units: way.keep.toString() }];
  });
}

/**
 * Refuses the run just written in this transaction when the wallets do not have what it takes beside everything else that is open, its network fees included. Its caller holds the lock of every wallet of the
 * run, and rolls back on a refusal. Returns what has to be held for those fees, which its caller writes with the run (`run-authorization.ts`): from then on `commitments.ts` counts it like the rest.
 */
export async function assertFunded(tx: Queryable, tenantId: string, wallets: WalletSet, workflow: WorkflowComposition, balances: FundingBalances, now: Date,
  options: Pick<CommitmentOptions, 'feeOnTop'> & { readonly fees?: FundingFees; readonly terms?: AuthorizationTerms | null } = {}): Promise<readonly FeeHold[]> {
  const { brought, at: arriving } = incoming(workflow, options.terms ?? null), gas = new Map<string, bigint>(), feeOnTop = options.feeOnTop === true, needs = new Map<string, bigint>(), others = new Map<string, bigint>();
  for (const [namespace, address] of Object.entries(wallets) as ['eip155' | 'solana', string][]) {
    const own = needsOf({ strategy: workflow.strategy, hash: workflow.workflowHash }, workflow, namespace, feeOnTop);
    const holds = await walletHoldsOf(tx, tenantId, { namespace, address }, now, { feeOnTop, gasApart: true, prepareCatalogs: async () => false });
    if (holds.code !== null) refuse('FUNDING_RESERVATION_UNAVAILABLE');
    // This run has written none of its own yet: all of it is of the others.
    for (const [key, units] of holds.gas ?? []) gas.set(key, (gas.get(key) ?? 0n) + units);
    for (const [key, units] of own) needs.set(key, (needs.get(key) ?? 0n) + units);
    // What is held already counts this run: the rest of it is everybody else's. Money that left after the balance was read is still in that figure.
    for (const key of new Set([...holds.held.map(item => item.asset), ...holds.landed.map(item => item.asset)])) {
      const readAt = balances.networks.get(key.slice(0, key.indexOf(':'))), held = BigInt(holds.held.find(item => item.asset === key)?.units ?? '0'), mine = own.get(key) ?? 0n;
      const gone = readAt ? holds.landed.filter(item => item.asset === key && Date.parse(readAt) < Date.parse(item.at) + 1_000).reduce((sum, item) => sum + BigInt(item.units), 0n) : 0n;
      others.set(key, (held > mine ? held - mine : 0n) + gone);
    }
  }
  for (const key of needs.keys()) if (!balances.networks.has(key.slice(0, key.indexOf(':')))) refuse('FUNDING_BALANCE_UNREAD');
  /** What the plan itself pays of a network's own coin. */
  const paid = new Map<string, bigint>(), over = (units: bigint, covered: bigint) => units > covered ? units - covered : 0n;
  const check = () => { for (const [key, needed] of needs) {
    const reserve = key.endsWith(':native') ? nativeReserveOf(key.slice(0, key.indexOf(':'))) ?? refuse('FUNDING_BALANCE_UNREAD') : 0n, units = balances.units.get(key) ?? 0n, arrives = brought.get(key) ?? 0n, fees = paid.get(key) ?? 0n;
    // The reserve is for fees: only what they take above it, and above what arrives beyond the plan's own payments, comes out of the rest. A wallet that holds less than the reserve is asked for none of it when
    // the money arrives; whether each step can pay its network by then is `feeHolds`' to say.
    const wanted = over(needed, arrives), have = over(units, reserve), covered = reserve + over(arrives, needed);
    if (have < wanted + over(fees, covered)) refuse('FUNDING_BALANCE_SHORT');
    if (have < wanted + (others.get(key) ?? 0n) + over(fees + (gas.get(key) ?? 0n), covered)) refuse('FUNDING_BALANCE_RESERVED');
  } };
  check();
  const holds = feeHolds(workflow, balances, others, gas, arriving, options.fees ?? { facts: null, prices: {} }, options.terms ?? null, feeOnTop);
  for (const { asset, units } of holds) { const to = asset.endsWith(':native') ? paid : needs; to.set(asset, (to.get(asset) ?? 0n) + BigInt(units)); }
  if (holds.length) check();
  return holds;
}

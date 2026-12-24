// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P01): what a grouped step that already ran is RECORDED as: the strategy it executed (its bound amount fixed to
 * what it spent), that strategy's hash, and what it took from which earlier delivery. The database keeps no RECONCILED step without them (0015).
 *
 * The chain has decided such a step. How FloFi would compose the workflow today says nothing about it, so recording it never waits for, and never fails on,
 * the catalogs, the rules or the engine of the process that happens to observe it. Until this build it did: a worker without the network's official token
 * list could not compose a swap of a listed token (ASSET_CATALOG_UNAVAILABLE), threw the observed bridge delivery away and called the run stale for ever.
 * The identity of each step comes from the first of:
 *
 *   PREPARED    frozen in the group's own prepared artifact, which the owner's wallet was given and the database never changes once it is authorized
 *               (`freezeStepIdentities`), for exactly the amount that was spent
 *   COMPOSED    the run's own workflow composed again to its own hash, with the official catalogs it names loaded on demand; or, once a deploy changed the
 *               canonical bytes, composed without that binding
 *   ARTIFACT    neither (an artifact from before this build, and a token no longer listed, or a list that cannot be read now): the run's stored strategy,
 *               which is what the owner approved and never changes, with the amount and asset the prepared group spent. A step that still composes on
 *               its own keeps its ordinary hash; any other is identified within its run (`flofi-recorded-step`), never by a hash it does not have
 *
 * This is for steps that RAN. Nothing here is asked before something is prepared, authorized or sent: those paths compose the workflow to its hash, under
 * today's catalogs and rules, exactly as before.
 */
import { createHash } from 'node:crypto';
import { aaveMarketReserves, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { resolveNetworkAsset } from '../domain/asset-catalogs';
import { destinationChainOf } from '../engine/capability-catalog';
import { composeWorkflowBound, strategyNetwork, type WorkflowComposition } from '../engine/strategy-engine';
import { isStrategySpec, type StrategyInput, type StrategySpec } from '../engine/strategy-spec';
import { boundStrategy, decimalOf, type AssetIdentity } from '../engine/workflow-bindings';
import { recomposeWithCatalogs } from '../platform/recompose.ts';
import type { RunRecord } from './pg-store.ts';

export type StepBinding = { readonly amountFrom: number; readonly asset: AssetIdentity; readonly cap: string };
export type StepIdentity = { readonly strategy: StrategySpec; readonly workflowHash: string; readonly bindings: readonly StepBinding[];
  readonly source: 'PREPARED' | 'COMPOSED' | 'ARTIFACT' };
/** What the prepared artifact says a step spends: its amount (native units) and asset key (`delegation/steps.ts` `assetKey`). */
export type StepSpend = { readonly amount: string; readonly asset: string | null };
type Frozen = { readonly stepIndex: number; readonly spent: string; readonly strategy: StrategySpec; readonly workflowHash: string; readonly bindings: readonly StepBinding[] };
const HASH = /^0x[0-9a-f]{64}$/, UNITS = /^(0|[1-9][0-9]{0,77})$/;

function composedIdentity(composed: WorkflowComposition, index: number, spent: string | null): Omit<StepIdentity, 'source'> | null {
  const base = composed.steps[index]?.strategy;
  if (!base) return null;
  const bindings = composed.bindings.filter(b => b.step === index), first = bindings[0];
  const strategy = first && spent ? boundStrategy(base, BigInt(spent), first.asset.decimals, first.inputAsset) : base;
  const alone = composeWorkflowBound(strategy, undefined);
  return alone.ok ? { strategy, workflowHash: alone.workflowHash, bindings: bindings.map(b => ({ amountFrom: b.amountFrom, asset: b.asset, cap: b.cap })) } : null;
}

/** The identities a group's steps will be recorded with, kept in its prepared artifact while the workflow still composes. */
export function freezeStepIdentities(composed: WorkflowComposition, stepFrom: number, stepTo: number, spendOf: (index: number) => StepSpend | null): readonly Frozen[] {
  const out: Frozen[] = [];
  for (let stepIndex = stepFrom; stepIndex <= stepTo; stepIndex++) {
    const spent = spendOf(stepIndex)?.amount;
    if (!spent || !UNITS.test(spent) || spent === '0') continue;
    const identity = composedIdentity(composed, stepIndex, spent);
    if (identity) out.push({ stepIndex, spent, ...identity });
  }
  return out;
}
function frozenIdentity(prepared: unknown, index: number, spent: string | null): StepIdentity | null {
  const list = (prepared as { readonly stepIdentities?: unknown } | null)?.stepIdentities;
  if (!Array.isArray(list) || spent === null) return null;
  // Another amount is another preparation's (a batch that ran from an earlier one): its strategy would name an amount that was not spent.
  const found = (list as Partial<Frozen>[]).find(x => x?.stepIndex === index && x.spent === spent);
  return found?.strategy && typeof found.workflowHash === 'string' && HASH.test(found.workflowHash) && Array.isArray(found.bindings)
    ? { strategy: found.strategy, workflowHash: found.workflowHash, bindings: found.bindings, source: 'PREPARED' } : null;
}

/** The run's executable steps as its stored strategy names them (a Batch Payment is one transfer per recipient), and where each written step starts. */
function storedSteps(strategy: StrategyInput): { readonly steps: readonly StrategySpec[]; readonly start: readonly number[] } {
  const written = 'steps' in strategy ? strategy.steps : [strategy], steps: StrategySpec[] = [], start: number[] = [];
  for (const step of written) {
    start.push(steps.length);
    const spec = { ...step, version: 1 } as StrategySpec;
    if (spec.action !== 'batch_payment') { steps.push(spec); continue; }
    for (const line of spec.recipients) steps.push({ version: 1, action: 'transfer', network: spec.network, asset: spec.asset, amount: line.amount, recipient: line.recipient } as StrategySpec);
  }
  return { steps, start };
}
/** The identity of an asset key from what this process knows for certain about its contract (its pinned or loaded assets), or null. */
function assetOf(key: string | null): AssetIdentity | null {
  const [, chainId, kind, address] = /^([^/]+)\/([a-z0-9]+):(.+)$/.exec(key ?? '') ?? [];
  if (!chainId || !address) return null;
  if (kind === 'native') return { chainId, address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', decimals: 18 };
  if (chainId.startsWith('solana:')) {
    const token = Object.values(SOLANA_MAINNET_TOKENS).find(t => t.mint === address);
    return token ? { chainId, address, decimals: token.decimals } : null;
  }
  const decimals = resolveNetworkAsset(chainId, { address })?.decimals ?? aaveMarketReserves(chainId).find(r => r.asset.toLowerCase() === address)?.decimals;
  return decimals === undefined ? null : { chainId, address, decimals };
}
function unitsOf(amount: unknown, decimals: number): string | null {
  const [, whole, fraction = ''] = typeof amount === 'string' ? /^(\d{1,60})(?:\.(\d{1,36}))?$/.exec(amount) ?? [] : [];
  return whole === undefined || fraction.length > decimals ? null : BigInt(whole + fraction.padEnd(decimals, '0')).toString();
}
/**
 * From the approved strategy and the prepared group alone, which must say the same thing: a strategy of the contract, on the chain the group spent on, for the
 * amount it spent. Null when they do not agree or do not say enough: the step is then left as it is, never guessed.
 */
function artifactIdentity(run: Pick<RunRecord, 'strategy' | 'workflowHash' | 'stepCount'>, index: number, spend: StepSpend | null): StepIdentity | null {
  const { steps, start } = storedSteps(run.strategy), base = steps[index];
  if (!base || !spend || steps.length !== run.stepCount || !isStrategySpec(base) || spend.asset?.split('/')[0] !== destinationChainOf(strategyNetwork(base))) return null;
  const asset = assetOf(spend.asset), cap = asset && 'amount' in base ? unitsOf(base.amount, asset.decimals) : null;
  const written = start.findLastIndex(from => from <= index);
  const from = ('steps' in run.strategy ? run.strategy.bindings ?? [] : []).filter(b => b.step === written);
  let strategy = base;
  const bindings: StepBinding[] = [];
  if (from.length) {
    // A bound step's record says what it took from which delivery: a later consumer of it is funded only by what is left (`resolveBoundAmount`).
    if (from.length !== 1 || !asset || cap === null || BigInt(spend.amount) > BigInt(cap)) return null;
    strategy = { ...base, amount: decimalOf(BigInt(spend.amount), asset.decimals) } as StrategySpec;
    bindings.push({ amountFrom: start[from[0]!.amountFrom]!, asset, cap });
  } else if (cap !== null && cap !== spend.amount) return null;
  const alone = composeWorkflowBound(strategy, undefined);
  const workflowHash = alone.ok ? alone.workflowHash : '0x' + createHash('sha256').update(JSON.stringify({ contract: 'flofi-recorded-step', version: 1, workflowHash: run.workflowHash,
    step: index, strategy })).digest('hex');
  return { strategy, workflowHash, bindings, source: 'ARTIFACT' };
}

/**
 * The identities of the steps `spends` names, each from the first source above that has it. `prepareCatalogs`: how this process loads the official catalogs
 * a strategy names (asked only when an artifact does not carry its own identities). A step missing from the answer cannot be recorded.
 */
export async function stepIdentities(run: Pick<RunRecord, 'strategy' | 'workflowHash' | 'stepCount'>, prepared: unknown, spends: ReadonlyMap<number, StepSpend | null>,
  prepareCatalogs: ((strategy: unknown) => Promise<boolean | void>) | undefined): Promise<{ readonly of: ReadonlyMap<number, StepIdentity>;
    /** The workflow had to be composed and did not compose to the run's hash: `composes` says whether it still does without it (for the log). */
    readonly unbound: { readonly composes: boolean } | null }> {
  const out = new Map<number, StepIdentity>();
  for (const [index, spend] of spends) { const found = frozenIdentity(prepared, index, spend?.amount ?? null); if (found) out.set(index, found); }
  if (out.size === spends.size) return { of: out, unbound: null };
  const bound = await recomposeWithCatalogs(run.strategy, run.workflowHash, prepareCatalogs).then(r => r.composed, () => null);
  const composed = bound?.ok ? bound : composeWorkflowBound(run.strategy, undefined);
  for (const [index, spend] of spends) {
    if (out.has(index)) continue;
    const found = composed.ok ? composedIdentity(composed, index, spend?.amount ?? null) : null;
    const identity = found ? { ...found, source: 'COMPOSED' as const } : artifactIdentity(run, index, spend);
    if (identity) out.set(index, identity);
  }
  return { of: out, unbound: bound?.ok ? null : { composes: composed.ok } };
}

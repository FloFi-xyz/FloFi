// SPDX-License-Identifier: AGPL-3.0-only
import { canonicalUniversalAddress, isUniversalQuoteSubject, UNIVERSAL_NETWORKS, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { conversionPaths } from './goal-planner';
import { commandIsValid, parseLocalCommand, type Command } from '../commands';
import { editorReducer } from '../editor';
import { isEmptyDraft, type Workflow } from '../initial-workflow';
import { parseTokenAmount } from '../jupiter-authoring';
import { sameSequenceAsset, stepAssets, stepProjection, workflowSequence, type SequenceAsset } from '../workflow-sequence';
import { resolveUniversalAsset, universalChatSentence } from '../universal-bridge-authoring';
import { displayPriceAsset } from '../price-assets';
import type { DisplayPrices } from '../usd-estimate';
import type { CopilotEnvironment } from '../copilot-conversation';
import type { BuildEstimate } from '../build-estimate';

type Reader = (workflow: SemanticWorkflow, owner: string, destinationWallet: string, signal: AbortSignal) => Promise<BuildEstimate | null>;
type Leg = { quote: BuildEstimate; interactions: number; expected: bigint; minimum: bigint; expires: number; asset: SequenceAsset };
type Candidate = { first: Leg; second?: Leg; command: Command; sentence: string };
const scale = (decimals: number) => 10n ** BigInt(decimals);

/** Only separately payable native gas. The provider has already deducted relayer, destination and conversion costs.
 * The workflow fee has the same independently contributed principal for every path. Never charge the funded step again. */
function gasInOutput(leg: Leg, output: SequenceAsset, prices: DisplayPrices, now: number): bigint | null {
  const { bridge } = leg.quote;
  const gas = bridge?.discovery.candidates[bridge.selected]?.fees.filter(fee => !fee.included);
  if (!gas?.length) return null;
  const network = Object.values(UNIVERSAL_NETWORKS).find(n => n.chain === leg.quote.chain);
  if (!network || !gas.every(fee => fee.chainId === network.chain && fee.symbol === network.native.symbol && fee.decimals === network.native.decimals)) return null;
  const native = network.native, amount = gas.reduce((sum, fee) => sum + BigInt(fee.amount), 0n);
  const target = displayPriceAsset({ chainId: output.chainId, decimals: output.decimals,
    ...output.address ? { address: output.address } : { nativeId: output.chainId.startsWith('eip155:') ? 'ETH' : 'SOL' } });
  if (target === native.symbol) return amount * scale(output.decimals) / scale(native.decimals);
  if (!target || native.symbol !== 'SOL' && native.symbol !== 'ETH') return null;
  const from = prices[native.symbol], to = prices[target];
  if (!from || !to || from.validUntil <= now || to.validUntil <= now || from.evidence !== 'PUBLIC_READ_ONLY' || to.evidence !== 'PUBLIC_READ_ONLY') return null;
  if (Number(from.priceUsd) <= 0 || Number(to.priceUsd) <= 0) return null;
  const denominator = scale(native.decimals) * BigInt(parseTokenAmount(to.priceUsd, 8));
  return (amount * scale(output.decimals) * BigInt(parseTokenAmount(from.priceUsd, 8)) + denominator - 1n) / denominator;
}

/** A downstream minimum applies only at the quoted input. Its scaled downside is a planning estimate.
 * Prefer the independent path only when its downside beats the direct expected amount after comparable costs. */
function choose(candidates: Candidate[], prices: DisplayPrices, now: number) {
  const live = candidates.filter(({ first, second }) => first.expires > now && (!second || second.expires > now));
  const outcomes = live.map(candidate => {
    const { first, second } = candidate, last = second ?? first;
    const cost = gasInOutput(first.quote.bridge ? first : last, last.asset, prices, now);
    const interactions = first.interactions + (second?.interactions ?? 0);
    const downside = second ? second.minimum * first.minimum / first.expected : first.minimum;
    return { candidate, cost, expected: last.expected, downside, interactions };
  }).filter(item => item.downside > (item.cost ?? 0n));
  const direct = outcomes.find(item => !item.candidate.second);
  // Compare only like-for-like fee observations. A third provider missing a fee should never erase
  // a valid cost comparison between two others. An equal result stays on the single settlement.
  const independent = outcomes.filter(item => {
    if (!item.candidate.second) return false;
    const comparable = item.cost != null && direct?.cost != null;
    return !direct || item.downside - (comparable ? item.cost! : 0n) > direct.expected - (comparable ? direct.cost! : 0n);
  });
  const comparable = independent.every(item => item.cost !== null);
  return independent.map(item => {
    const cost = comparable ? item.cost! : 0n;
    return { ...item, expected: item.expected - cost, downside: item.downside - cost };
  }).sort((a, b) => {
    if (a.downside !== b.downside) return a.downside > b.downside ? -1 : 1;
    if (a.expected !== b.expected) return a.expected > b.expected ? -1 : 1;
    return a.interactions - b.interactions;
  })[0]?.candidate;
}

/** Compare a new standalone holding goal before it becomes a draft. Never reinterpret an explicit sequence, an edit,
 * an authorized run or a provider pin. All candidates use the same exact-input budget and the same recipient. */
export async function bestHoldingSequence(command: Command, env: CopilotEnvironment, read: Reader, prices: () => Promise<DisplayPrices>) {
  if (command.type !== 'ADD_UNIVERSAL_BRIDGE' || !isEmptyDraft(env.workflow) || command.baseRevision !== env.workflow.revision) return null;
  const universal: Extract<Command, { type: 'ADD_UNIVERSAL_BRIDGE' }> = command, input = universal.input, paths = conversionPaths(input);
  const wallet = (key: string) => key === 'solana' ? env.verified?.solanaOwner : env.wallet?.toLowerCase();
  const owner = wallet(input.source), recipient = input.recipient || wallet(input.destination);
  if (!paths.length || !owner || !recipient || isUniversalQuoteSubject(owner) || isUniversalQuoteSubject(recipient)) return null;
  try {
    canonicalUniversalAddress(UNIVERSAL_NETWORKS[input.source], owner);
    canonicalUniversalAddress(UNIVERSAL_NETWORKS[input.destination], recipient);
  } catch { return null; }
  const apply = (workflow: Workflow, step: Command) => {
    const result = editorReducer({ workflow, error: null }, step, env.context);
    if (result.error) throw Error('GOAL_STEP_INVALID');
    return result.workflow;
  };
  const draft = apply(env.workflow, command), goal = stepAssets(draft.nodes.at(-1)!);
  const deadline = AbortSignal.timeout(8_000);
  async function quote(workflow: Workflow): Promise<Leg> {
    const node = workflow.nodes.at(-1)!, projected = stepProjection(workflow, node);
    lintWorkflow(projected, env.context);
    const { input: spent, output: asset } = stepAssets(node), bridge = node.actionType === 'asset.bridge';
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(bridge ? 5_000 : 3_000)]);
    const q = await read(projected as SemanticWorkflow, owner!, recipient!, signal);
    const route = q?.bridge?.discovery.candidates[q.bridge.selected];
    if (!asset || !q?.minimum || signal.aborted || bridge && (q.bridge?.execution !== 'SIMULATION_AND_REVIEW_REQUIRED' ||
        q.bridge.discovery.quoteSubjects !== 'OWNER' || route?.status !== 'EXECUTABLE' || route.executableBy !== 'UNIVERSAL_ROUTER')) throw Error('GOAL_QUOTE_UNAVAILABLE');
    const expected = BigInt(parseTokenAmount(q.expected, asset.decimals)), minimum = BigInt(parseTokenAmount(q.minimum, asset.decimals));
    if (minimum <= 0n || minimum > expected) throw Error('GOAL_QUOTE_INVALID');
    // One source interaction per step plus a possible approval for an ERC-20 input.
    // The allowance is not read during route discovery. Review determines the exact signing plan.
    const interactions = node.chainId.startsWith('eip155:') && spent?.address ? 2 : 1;
    return { quote: q, interactions, expected, minimum, asset, expires: Date.parse(q.expiresAt) };
  }
  async function plan({ swapFirst, intermediate }: typeof paths[number]): Promise<Candidate> {
    const network = UNIVERSAL_NETWORKS[swapFirst ? input.source : input.destination];
    const swapBps = Math.floor(Number(input.slippage) / 2);
    const bridge = (amount: string, workflow: Workflow): Command => ({ ...universal, baseRevision: workflow.revision,
      input: { ...input, ...swapFirst ? { inputAsset: intermediate } : { outputAsset: intermediate }, amount, slippage: String(Number(input.slippage) - swapBps) } });
    // Catalog swaps expect a symbol. The identity check below rejects any alias resolving to another contract.
    const side = swapFirst ? input.inputAsset : input.outputAsset;
    const asset = network.ecosystem === 'EVM' ? resolveUniversalAsset(network.key, side).symbol : side;
    const sentence = (amount: string) => `swap ${amount} ${swapFirst ? asset : intermediate} to ${swapFirst ? intermediate : asset} on ${network.name} slippage ${swapBps} bps`;
    const swap = (amount: string, workflow: Workflow) => parseLocalCommand(sentence(amount), workflow, env.context, env.wallet);
    const firstStep = (swapFirst ? swap : bridge)(input.amount, env.workflow);
    const start = apply(env.workflow, firstStep);
    const first = await quote(start);
    // The indicative amount is a visible upper cap. Only a reconciled delivery can fund the next simulation.
    const cap = first.quote.expected;
    const secondStep = (swapFirst ? bridge : swap)(cap, start);
    const steps = [firstStep, secondStep];
    const joined: Command = { type: 'ADD_SEQUENCE', steps, source: 'CHAT', baseRevision: command.baseRevision };
    if (!commandIsValid(joined)) throw Error('GOAL_SEQUENCE_INVALID');
    const combined = apply(env.workflow, joined), sequence = workflowSequence(combined, w => lintWorkflow(w, env.context));
    const [a, b] = sequence?.steps ?? [];
    if (!a?.input || !b?.input || !b.output || b.fundedBy !== 0 || !goal.input || !goal.output ||
        !sameSequenceAsset(a.input, goal.input) || a.input.amount !== goal.input.amount || !sameSequenceAsset(b.output, goal.output) ||
        b.input.amount !== String(first.expected) || sequence?.steps.length !== 2) throw Error('GOAL_SEQUENCE_MISMATCH');
    const second = await quote(combined);
    return { first, second, command: joined, sentence: steps.map(step => step.type === 'ADD_UNIVERSAL_BRIDGE'
      ? universalChatSentence(step.input) : sentence(swapFirst ? input.amount : cap)).join(' then ') };
  }
  const direct = quote(draft).then(first => ({ first, command, sentence: universalChatSentence(input) }));
  const [results, values] = await Promise.all([Promise.allSettled([direct, ...paths.map(plan)]), prices().catch(() => ({}))]);
  const winner = choose(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []), values, Date.now());
  return winner?.second ? winner : null;
}

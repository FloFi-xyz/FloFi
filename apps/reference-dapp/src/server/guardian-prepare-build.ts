// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001: from the steps of a recipe (`domain/guardian-workflow.ts`) to the one command an owner can open. Every recipe of `guardian-prepare.ts`
 * ends here, and a command is offered only after it was
 *   composed   by the engine every other surface uses, and compared with what was asked for: the same tokens by address, amounts, market, range, slippage and wallet
 *   drawn      by the editor's own reducer on an empty Canvas, where each step must be paid by exactly the step it is bound to
 *   allowed    step by step, by the flows this deployment has switched on for an owner's wallet
 * so a workflow that could only run in part is never shown as a whole one. It reads no chain, and stores, approves, signs and sends nothing.
 */
import { SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { readConcentratedLiquidity } from '@defi-workflow-engine/workflow-contracts';
import type { AllocationSwap, GuardianRecipe, MarketChoice } from '../automations/guardian.ts';
import type { PreparedWorkflowView } from '../automations/views.ts';
import { commandIsValid, type Command } from '../domain/commands.ts';
import type { PositionWallet } from '../domain/defi-positions.ts';
import { editorReducer, initialEditor } from '../domain/editor.ts';
import { amountsWords, amountWords, preparedFigure, type BothLanguages, type GuardianLimitCode, type PreparedFigure } from '../domain/guardian-prepare-text.ts';
import { draftStrategy, type Draft, type DraftStep, type DraftToken, type LendingPlace } from '../domain/guardian-workflow.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { workflowSequence } from '../domain/workflow-sequence.ts';
import { composeWorkflowBound, dappReviewContext, reviewContextOf, type Composition, type WorkflowComposition } from '../engine/strategy-engine.ts';
import { sameAsset, stepInputs, stepOutput } from '../engine/workflow-bindings.ts';
import { workflowFeeBasis } from '../platform-fee/principal.ts';
import { evaluateGates, type HandoffPolicy } from '../platform/index.ts';
import { refuse, type PrepareReads } from './guardian-prepare-reads.ts';

/** One thing of the owner's wallet, as a Guardian names it (`GuardianSubject`). The `asset` of a loan or a deposit also answers GUARDIAN_PREPARE_CHOOSE_ASSET. */
export type GuardianPrepareTarget = { readonly network: string; readonly protocol: string | null; readonly positionId: string | null; readonly asset: string | null };
/** One preparation: the verified wallet, what was asked, and the reads made for it. `chain`: the target's CAIP-2 chain. */
export type Preparation = { readonly owner: PositionWallet; readonly recipe: GuardianRecipe; readonly target: GuardianPrepareTarget; readonly market: string | null;
  /** The markets each comparison of the owner's condition counts. */ readonly markets: readonly MarketChoice[];
  /** ALLOCATE: exactly what is swapped, by the assets' keys. */ readonly swaps: readonly AllocationSwap[]; /** COLLECT_BRIDGE: only its second half may be built. */ readonly second: boolean;
  readonly now: Date; readonly chain: string; readonly reads: PrepareReads };
export const recipeOf = <K extends GuardianRecipe['kind']>({ recipe }: Preparation, ...kinds: readonly K[]): Extract<GuardianRecipe, { readonly kind: K }> =>
  (kinds as readonly string[]).includes(recipe.kind) ? recipe as Extract<GuardianRecipe, { readonly kind: K }> : refuse('GUARDIAN_PREPARE_TARGET_INVALID');
/** A network as a person knows it. */
export const networkName = (chain: string): string => networkIdentity(chain)?.name ?? refuse('GUARDIAN_PREPARE_TARGET_INVALID');
/** Base units as a reader states them, or null for anything else. */
export const unitsOf = (text: string | null | undefined): bigint | null => typeof text === 'string' && /^[0-9]{1,78}$/.test(text) ? BigInt(text) : null;
/** Loads the official token list of the target's own network, for a symbol to be looked up in it. Whether it could be read. */
export const listTokens = ({ reads, target }: Preparation): Promise<boolean> => reads.prepareCatalogs({ version: 2, steps: [{ network: target.network }] }).catch(() => false);

// ── The engine's answer against what was asked ───────────────────────────────────────────────────────────────────────────────────────────
type Node = Composition['workflow']['nodes'][number];
function nodeOf(step: Composition): Node | null {
  const nodes = step.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
  return nodes.length === 1 ? nodes[0]! : null;
}
/** The most a step can move, which a withdrawal states too although it takes nothing from the wallet. */
function mostOf(node: Node): string | null {
  const limit = node.userConstraints.find(item => item.kind === 'MAXIMUM_INPUT') as { readonly quantity?: { readonly amount?: unknown } } | undefined, amount = limit?.quantity?.amount;
  return typeof amount === 'string' ? amount : null;
}
/** What a step is asked with, beside its tokens and amounts, and must still say once it is built. */
const TERMS = ['slippageBps', 'market', 'position', 'mode', 'beneficiary'] as const;
const identity = (token: DraftToken) => ({ chainId: token.chain, address: token.address, decimals: token.decimals });
function faithful(step: Composition, asked: DraftStep, owner: PositionWallet): boolean {
  const node = nodeOf(step), output = stepOutput(step), made = step.strategy as unknown as Readonly<Record<string, unknown>>;
  if (!node || made.action !== asked.strategy.action || made.beneficiary !== undefined && made.beneficiary !== owner.address) return false;
  if (TERMS.some(term => asked.strategy[term] !== undefined && made[term] !== asked.strategy[term])) return false;
  if (asked.delivers !== null && (output === null || !sameAsset(output, identity(asked.delivers)))) return false;
  if (made.action === 'withdraw') return mostOf(node) === asked.moves[0]!.units.toString();
  const inputs = stepInputs(step), named = asked.moves.every(({ token, units }) => inputs.some(input => sameAsset(input, identity(token)) && input.amount === units.toString()));
  if (!named || inputs.length !== asked.moves.length) return false;
  if (!asked.range) return true;
  const pool = readConcentratedLiquidity(node as Parameters<typeof readConcentratedLiquidity>[0]), { tickLower, tickUpper, feeTier } = asked.range;
  return pool.tickLower === tickLower && pool.tickUpper === tickUpper && pool.feeTier === feeTier && pool.slippageBps === asked.strategy.slippageBps;
}
/** What an empty Canvas holds after this command, or null when the editor does not take it. */
export function drawn(command: Command) {
  const editor = commandIsValid(command) ? editorReducer(initialEditor(), command, dappReviewContext()) : null;
  return editor && !editor.error ? editor.workflow : null;
}
/** The one command that puts these steps on an empty Canvas, once the Canvas pays each step from exactly the step it is bound to and leaves the others to the wallet. */
function commandOf({ steps }: WorkflowComposition, { bindings }: Draft): Command {
  const one = steps.length === 1, command: Command = one ? steps[0]!.command : { type: 'ADD_SEQUENCE', source: 'CHAT', baseRevision: 0, steps: steps.map(step => step.command) };
  const workflow = drawn(command) ?? refuse('GUARDIAN_PREPARE_STEP_UNSUPPORTED');
  if (one) return command;
  const paid = workflowSequence(workflow, item => lintWorkflow(item, reviewContextOf(item)))?.steps.flatMap(step => step.funding.map(({ fundedBy }) => `${step.index}<${fundedBy}`));
  return paid?.length === bindings.length && bindings.every(({ step, amountFrom }) => paid.includes(`${step}<${amountFrom}`)) ? command : refuse('GUARDIAN_PREPARE_STEP_UNSUPPORTED');
}
/** Only what the code and this deployment can run is asked. The other gate is about handing a workflow over to its owner, and here the owner is the one who asks. */
const NO_HANDOFF: HandoffPolicy = { ok: false, code: 'MCP_HANDOFF_POLICY_INVALID' };
export type Checked = { readonly composed: WorkflowComposition; readonly command: Command };
/** Builds the draft with the engine, or refuses with the part that is missing. */
export async function check({ reads, owner }: Preparation, draft: Draft): Promise<Checked> {
  const strategy = draftStrategy(draft), listed = await reads.prepareCatalogs(strategy).catch(() => false), composed = composeWorkflowBound(strategy, undefined);
  if (!composed.ok) return refuse(!/^ASSET_/.test(composed.code) ? 'GUARDIAN_PREPARE_STEP_UNSUPPORTED'
    : !listed || /^ASSET_CATALOG_/.test(composed.code) ? 'GUARDIAN_PREPARE_CATALOG_UNAVAILABLE' : 'GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
  if (composed.steps.length !== draft.steps.length || !composed.steps.every((step, i) => faithful(step, draft.steps[i]!, owner))) return refuse('GUARDIAN_PREPARE_ASSET_UNSUPPORTED');
  const command = commandOf(composed, draft);
  for (const step of composed.steps) {
    const { supportedByCode, enabledByDeployment } = await evaluateGates(step, reads.engine, NO_HANDOFF);
    if (!supportedByCode.execute) return refuse('GUARDIAN_PREPARE_STEP_UNSUPPORTED');
    if (!enabledByDeployment.enabled) return refuse('GUARDIAN_PREPARE_STEP_NOT_ENABLED');
  }
  return { composed, command };
}

// ── What its owner is shown ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type Said = { readonly figures: readonly PreparedFigure[]; readonly limits: readonly GuardianLimitCode[]; readonly observedAt: string; readonly stage?: PreparedWorkflowView['stage'] };
export function viewOf({ owner: { namespace, address }, recipe, target }: Preparation, command: Command, steps: readonly BothLanguages[], said: Said): PreparedWorkflowView {
  const { figures, limits, observedAt, stage = { step: 1, of: 1 } } = said;
  return { recipe: recipe.kind, owner: { namespace, address }, network: target.network, command, stage, steps, figures, limits: [...new Set(limits)], observedAt };
}
/** One workflow, checked in every part, with what is said of it. */
export async function built(context: Preparation, draft: Draft, said: Said): Promise<PreparedWorkflowView> {
  const { composed, command } = await check(context, draft);
  return viewOf(context, command, draft.steps.map(step => step.words), { ...said, figures: [...said.figures, ...feeOf(context, composed, draft)] });
}
/** What a wallet needs of a token, what it has, what of that is not free, and what is missing. */
export const shortOf = (token: DraftToken, needed: bigint, held: bigint, { KEPT_FOR_FEES = 0n, COMMITTED = 0n }: { readonly KEPT_FOR_FEES?: bigint; readonly COMMITTED?: bigint } = {}): readonly PreparedFigure[] => {
  const taken = KEPT_FOR_FEES + COMMITTED, free = held > taken ? held - taken : 0n;
  return ([['NEEDED', needed], ['HELD', held], ['KEPT_FOR_FEES', KEPT_FOR_FEES], ['COMMITTED', COMMITTED], ['MISSING', needed - free]] as const).flatMap(([label, units]) => units > 0n || label === 'HELD' ? [preparedFigure(label, amountWords(units, token), 'EXACT')] : []);
};
/** The networks whose swap carries FloFi's fee: Jupiter's, and the router FloFi verified for it (`public-testnet-service.ts`; Robinhood Chain's is not). */
const FEE_IN_SWAP: ReadonlySet<string> = new Set(['eip155:1', 'eip155:8453', 'eip155:42161', SOLANA_MAINNET_CHAIN]);
/** FloFi's fee, in basis points, where what runs the step takes it, and 0 where it does not: nothing is added for a fee that nobody takes. */
export const swapFeeBps = ({ reads, chain }: Preparation): bigint => FEE_IN_SWAP.has(chain) ? reads.feeBps : 0n;
/** A deposit into Aave can carry it. The flow of a Solana lending market has none. */
export const supplyFeeBps = ({ reads }: Preparation, protocol: LendingPlace['protocol']): bigint => protocol === 'aave-v3' ? reads.feeBps : 0n;
/** FloFi's own fee, as its ledger computes it, where it is collected: on the capital that enters the workflow, once. A workflow with a bridge carries none, since what it sends can still come back. */
export function feeOf(context: Preparation, composed: WorkflowComposition, draft: Draft): readonly PreparedFigure[] {
  const taken = draft.steps.map(({ strategy: { action, protocol } }) => action === 'swap' ? swapFeeBps(context) : action === 'supply' && protocol === undefined ? supplyFeeBps(context, 'aave-v3') : 0n);
  if (draft.steps.some(step => step.strategy.action === 'bridge') || taken.every(bps => bps === 0n)) return [];
  const tokens = draft.steps.flatMap(step => step.moves.map(move => move.token)), lines = workflowFeeBasis(composed).lines.flatMap(line => {
    const token = tokens.find(item => item.chain === line.chainId && item.address === line.address);
    return token ? [{ units: BigInt(line.fee), token }] : [];
  });
  return lines.length ? [preparedFigure('FLOFI_FEE', amountsWords(lines), 'EXACT')] : [];
}

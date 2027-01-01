// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P02, P03): an operation FloFi already prepares by hand, repeated by a rule: a lending action on Aave V3, Kamino Lend or Jupiter Lend, a transfer, a Batch
 * Payment, a bridge, a liquidity deposit, or a workflow of several of them. It is the engine's own strategy, whole: nothing here rebuilds a route, a recipient or an amount.
 *
 *   readPlan          the strategy an owner sent, by the engine's own schema, or a refusal that names the step a rule cannot repeat. Asked before anything is saved, on every surface
 *   runsAsWorkflow    whether a bound action is executed as a workflow run of its approval (`workflow-runs`): one approval, one run, each step at most once. A trade, a native Bitcoin route and an
 *                     Aave V3 deposit alone keep the flow they always had
 *   movedOf           what one occurrence takes from the wallet, where it is one amount of one asset: the only thing an amount limit can count
 *
 * A step a rule cannot repeat refuses the whole plan. It is never dropped, and a plan is never turned into a single operation. Pure: no engine, no I/O; the server composes it (`binding.ts`).
 */
import { networkIdentity } from '../domain/network-registry.ts';
import { isStrategySpec, isStrategyWorkflow, strategyInputIssues, type StrategyInput, type StrategySpec } from '../engine/strategy-spec.ts';
import { bitcoinRoute, spendOf } from './assets.ts';
import { AMOUNT_SCALE, formatScaled, parseScaled } from './decimal.ts';
import { supplyOf } from './supply.ts';
import type { Spend } from './limits.ts';
import type { Language } from '../i18n/language.ts';

export type PlanAction = { readonly kind: 'PLAN'; readonly strategy: StrategyInput };
/** What the database keeps of a bound strategy (migration 0010). */
export const PLAN_MAX_BYTES = 4_096;
/** `step`: which one, from 0; null when it is not about one step. */
export type PlanRefusal = { readonly ok: false; readonly code: PlanRefusalCode; readonly step: number | null };
export const PLAN_REFUSALS = ['AUTOMATION_PLAN_INVALID', 'AUTOMATION_PLAN_TOO_LONG', 'AUTOMATION_PLAN_STEP_UNSUPPORTED', 'AUTOMATION_PLAN_BITCOIN_PAYMENT', 'AUTOMATION_PLAN_BITCOIN_SOURCE', 'AUTOMATION_PLAN_RECIPIENT_REQUIRED'] as const;
export type PlanRefusalCode = (typeof PLAN_REFUSALS)[number];

/** The steps of a strategy, in order, as they were written. */
export const stepsOf = (strategy: StrategyInput): readonly StrategySpec[] => isStrategyWorkflow(strategy) ? strategy.steps as readonly StrategySpec[] : [strategy];
const sourceOf = (step: StrategySpec): string => step.action === 'bridge' ? step.sourceNetwork : step.network;
const solana = (network: string): boolean => network.startsWith('solana');
/** The kind of wallet that signs a step. */
export const stepNamespace = (step: StrategySpec): 'eip155' | 'solana' => solana(sourceOf(step)) ? 'solana' : 'eip155';
/** Every kind of wallet a plan needs; the first one owns the rule and claims its approvals. */
export const planNamespacesOf = (strategy: StrategyInput): readonly ('eip155' | 'solana')[] => [...new Set(stepsOf(strategy).map(stepNamespace))];

/** A bound action that keeps the flow of its own it always had here: a trade, a native Bitcoin route, or one Aave V3 deposit. */
const ownFlow = (strategy: StrategyInput): boolean => !isStrategyWorkflow(strategy) && (strategy.action === 'swap' || bitcoinRoute(strategy) !== null || supplyOf(strategy) !== null);
/** Whether a bound action is executed as a workflow run of its approval. */
export const runsAsWorkflow = (strategy: StrategyInput | null): strategy is StrategyInput => strategy !== null && !ownFlow(strategy);
/** What a bound action takes per occurrence, for its limits and its record. */
export const bindingSpend = (strategy: StrategyInput | null): Spend | null => strategy === null ? null : ownFlow(strategy) ? spendOf(strategy as StrategySpec) : movedOf(strategy);

/** BUILD-FLOFI-AVALANCHE-001: whether an action runs on Avalanche C-Chain or delivers there. No rule repeats one: nothing that schedules is certified for that network. */
export const onAvalanche = (step: StrategySpec): boolean => [(step as { network?: unknown }).network, (step as { sourceNetwork?: unknown }).sourceNetwork, (step as { destinationNetwork?: unknown }).destinationNetwork].includes('avalanche');
/** Why a rule cannot repeat this step, or null. */
function stepRefusal(step: StrategySpec): PlanRefusalCode | null {
  if (onAvalanche(step)) return 'AUTOMATION_PLAN_STEP_UNSUPPORTED';
  // Native BTC is signed in the owner's Bitcoin wallet, which no automation belongs to. Its recurring purchase and sale are routes of their own.
  if ((step.action === 'transfer' || step.action === 'batch_payment') && step.network === 'bitcoin') return 'AUTOMATION_PLAN_BITCOIN_PAYMENT';
  if (step.action === 'bridge' && step.sourceNetwork === 'bitcoin') return 'AUTOMATION_PLAN_BITCOIN_SOURCE';
  if (step.action === 'lending_composition') return 'AUTOMATION_PLAN_STEP_UNSUPPORTED';
  // Where a repeated payment goes is always written down, never the wallet that happens to sign.
  return step.action === 'transfer' && !step.recipient ? 'AUTOMATION_PLAN_RECIPIENT_REQUIRED' : null;
}
/** A plan as its owner sent it, or what stops it and at which step. Whether this deployment executes each step is the server's to say (`evaluateWorkflowGates`). */
export function readPlan(value: unknown): { readonly ok: true; readonly strategy: StrategyInput } | PlanRefusal {
  const refused = (code: PlanRefusalCode, step: number | null = null): PlanRefusal => ({ ok: false, code, step });
  if (!value || typeof value !== 'object' || strategyInputIssues(value).length) return refused('AUTOMATION_PLAN_INVALID');
  const strategy = value as StrategyInput, steps = stepsOf(strategy);
  for (const [i, step] of steps.entries()) { if (!isStrategySpec({ ...step, version: 1 })) return refused('AUTOMATION_PLAN_INVALID', i); const code = stepRefusal(step); if (code) return refused(code, i); }
  return new TextEncoder().encode(JSON.stringify(strategy)).length > PLAN_MAX_BYTES ? refused('AUTOMATION_PLAN_TOO_LONG') : { ok: true, strategy };
}

const sumOf = (amounts: readonly string[]): string | null => { const units = amounts.map(amount => parseScaled(amount, AMOUNT_SCALE)); return units.some(unit => unit === null) ? null : formatScaled(units.reduce<bigint>((sum, unit) => sum + unit!, 0n), AMOUNT_SCALE); };
/** The one asset and amount a step moves, or null for a liquidity deposit, which has two. */
function amountOf(step: StrategySpec): Spend | null {
  switch (step.action) {
    case 'swap': return { asset: step.inputAsset, amount: step.amount };
    case 'batch_payment': { const amount = sumOf(step.recipients.map(line => line.amount)); return amount === null ? null : { asset: step.asset, amount }; }
    case 'add_liquidity': case 'lending_composition': return null;
    default: return { asset: step.asset, amount: step.amount };
  }
}
/**
 * What one occurrence moves: of one operation, its amount; of several, everything the wallet itself puts in, where that is one asset. A step paid with what an earlier one delivered takes nothing
 * more from it, and what a loan or a withdrawal brings in is no spending of a longer plan. Null: no single amount says it, so nothing can be counted against an amount limit.
 */
export function movedOf(strategy: StrategyInput): Spend | null {
  const steps = stepsOf(strategy), [only] = steps;
  if (steps.length === 1) return amountOf(only!);
  const funded = new Set((isStrategyWorkflow(strategy) ? strategy.bindings ?? [] : []).map(binding => binding.step));
  const taken = steps.flatMap((step, i) => funded.has(i) || step.action === 'borrow' || step.action === 'withdraw' ? [] : [amountOf(step)]);
  if (!taken.length || taken.some(item => item === null) || new Set(taken.map(item => item!.asset)).size > 1) return null;
  const amount = sumOf(taken.map(item => item!.amount));
  return amount === null ? null : { asset: taken[0]!.asset, amount };
}
/** The one operation of a plan whose amount is a single number of a single asset, or null: what "make it 25" can be said of. */
export function operationOf(strategy: StrategyInput): (Spend & { readonly step: StrategySpec }) | null {
  const steps = stepsOf(strategy), [step] = steps, moved = steps.length === 1 && step ? amountOf(step) : null;
  // A withdrawal of everything takes everything, whatever number is written beside it.
  return moved && 'amount' in step! && !(step.action === 'withdraw' && 'mode' in step && step.mode === 'FULL') ? { ...moved, step: step! } : null;
}
/** The same operation with another amount; the server composes it again, and refuses one the asset does not divide into. */
export const withAmount = (step: StrategySpec, amount: string): StrategySpec => ({ ...step, amount } as StrategySpec);
/** The largest price difference any step accepts, or null when none has one. */
export const planSlippage = (strategy: StrategyInput): number | null => stepsOf(strategy).reduce<number | null>((most, step) => 'slippageBps' in step && typeof step.slippageBps === 'number' ? Math.max(most ?? 0, step.slippageBps) : most, null);

// ── In words ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const NAMES: Readonly<Record<StrategySpec['action'], readonly [en: string, pt: string]>> = { swap: ['recurring swap', 'troca recorrente'], bridge: ['recurring bridge', 'bridge recorrente'], supply: ['recurring deposit', 'depósito recorrente'], borrow: ['recurring loan', 'empréstimo recorrente'],
  repay: ['recurring repayment', 'pagamento de dívida recorrente'], withdraw: ['recurring withdrawal', 'saque recorrente'], add_liquidity: ['recurring liquidity', 'liquidez recorrente'], transfer: ['recurring transfer', 'envio recorrente'],
  batch_payment: ['recurring batch payment', 'pagamento em lote recorrente'], lending_composition: ['recurring workflow', 'fluxo recorrente'] };
const LENDER: Readonly<Record<string, string>> = { kamino: 'Kamino Lend', 'jupiter-lend': 'Jupiter Lend' };
export const lenderOf = (step: StrategySpec): string | null => step.action === 'supply' || step.action === 'borrow' || step.action === 'repay' || step.action === 'withdraw' ? 'protocol' in step && typeof step.protocol === 'string' ? LENDER[step.protocol] ?? step.protocol : 'Aave V3' : null;
export const placeOf = (network: string): string => networkIdentity(network)?.name ?? network;
const short = (address: string): string => address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
/** An asset by its symbol; one named by its mint or contract alone is shortened, and its whole address is in `planDetails`. */
export const named = (asset: string): string => { const [mint] = asset.split('@'); return /^(?:0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(mint ?? '') ? short(mint!) : asset; };
/** One step in a sentence. `masked`: for a text a model may read, which holds no address of a payment and no amount: one of them may have come from a balance (a Max button, a whole position), and nothing here knows which.
 * `'PAYEE'`: for a message of the person's own chat, without the address alone. */
export function stepText(step: StrategySpec, language: Language, hidden: boolean | 'PAYEE' = false): string {
  const masked = hidden === true, pt = language === 'PT', at = placeOf(sourceOf(step)), lender = lenderOf(step), whole = 'mode' in step && step.mode === 'FULL', sum = (amount: string, asset: string) => masked ? asset : `${amount} ${asset}`;
  switch (step.action) {
    case 'swap': return pt ? `Trocar ${sum(step.amount, named(step.inputAsset))} por ${named(step.outputAsset)} na ${at}` : `Swap ${sum(step.amount, named(step.inputAsset))} for ${named(step.outputAsset)} on ${at}`;
    case 'bridge': { const got = step.outputAsset && step.outputAsset !== step.asset ? named(step.outputAsset) : null, to = placeOf(step.destinationNetwork);
      return pt ? `Levar ${sum(step.amount, named(step.asset))} da ${at} para a ${to}${got ? ` e receber ${got}` : ''}` : `Bridge ${sum(step.amount, named(step.asset))} from ${at} to ${to}${got ? `, receiving ${got}` : ''}`; }
    case 'supply': return pt ? `Depositar ${sum(step.amount, step.asset)} no ${lender} na ${at}` : `Deposit ${sum(step.amount, step.asset)} in ${lender} on ${at}`;
    case 'borrow': return pt ? `Tomar ${sum(step.amount, step.asset)} emprestado no ${lender} na ${at}` : `Borrow ${sum(step.amount, step.asset)} from ${lender} on ${at}`;
    case 'repay': if (whole && masked) return pt ? `Pagar toda a dívida em ${step.asset} no ${lender} na ${at}` : `Repay the whole ${step.asset} debt to ${lender} on ${at}`;
      return pt ? `Pagar ${whole ? 'toda a dívida, até ' : ''}${sum(step.amount, step.asset)} no ${lender} na ${at}` : `Repay ${whole ? 'the whole debt, up to ' : ''}${sum(step.amount, step.asset)} to ${lender} on ${at}`;
    case 'withdraw': if (whole && masked) return pt ? `Sacar toda a posição em ${step.asset} do ${lender} na ${at}` : `Withdraw the whole ${step.asset} position from ${lender} on ${at}`;
      return pt ? `Sacar ${whole ? 'toda a posição, cerca de ' : ''}${sum(step.amount, step.asset)} do ${lender} na ${at}` : `Withdraw ${whole ? 'the whole position, about ' : ''}${sum(step.amount, step.asset)} from ${lender} on ${at}`;
    case 'add_liquidity': { const parts = Object.entries(step.maxAmounts).map(([asset, amount]) => sum(amount, named(asset))).join(pt ? ' e ' : ' and ');
      return pt ? `Adicionar liquidez na ${at}: ${masked ? '' : 'até '}${parts}` : `Add liquidity on ${at}: ${masked ? '' : 'up to '}${parts}`; }
    case 'transfer': return pt ? `Enviar ${sum(step.amount, named(step.asset))} na ${at}${hidden ? '' : ` para ${short(step.recipient ?? '')}`}` : `Send ${sum(step.amount, named(step.asset))} on ${at}${hidden ? '' : ` to ${short(step.recipient ?? '')}`}`;
    case 'batch_payment': { const total = masked ? '' : `: ${amountOf(step)?.amount ?? ''} ${named(step.asset)} ${pt ? 'no total' : 'in all'}`, paid = masked ? pt ? ` em ${named(step.asset)}` : ` in ${named(step.asset)}` : ''; return pt ? `Pagar ${step.recipients.length} destinatários${paid} na ${at}${total}` : `Pay ${step.recipients.length} recipients${paid} on ${at}${total}`; }
    case 'lending_composition': return step.action;
  }
}
/** The whole plan: one sentence, or its steps in order. */
export const planText = (strategy: StrategyInput, language: Language, masked: boolean | 'PAYEE' = false): string => { const steps = stepsOf(strategy); return steps.length === 1 ? stepText(steps[0]!, language, masked) : steps.map((step, i) => `${i + 1}. ${stepText(step, language, masked)}`).join(' · '); };
/** A plan in two or three words, for the name of its rule. */
export function planName(strategy: StrategyInput, language: Language): string {
  const steps = stepsOf(strategy), [step] = steps, pt = language === 'PT';
  if (steps.length > 1 || !step) return pt ? 'Fluxo recorrente' : 'Recurring workflow';
  const [en, own] = NAMES[step.action], moved = amountOf(step);
  // "USDC recurring transfer", "Envio recorrente de USDC": as the names of the other automations.
  const words = !moved ? pt ? own : en : pt ? `${own} de ${named(moved.asset)}` : `${named(moved.asset)} ${en}`;
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 80);
}
/** Every address of a plan, whole, for the last look before it is saved: where each payment goes, and a token known only by its contract. */
export function planDetails(strategy: StrategyInput): readonly { readonly step: number; readonly address: string; readonly amount: string | null }[] {
  return stepsOf(strategy).flatMap((step, i) => step.action === 'batch_payment' ? step.recipients.map(line => ({ step: i, address: line.recipient, amount: `${line.amount} ${named(step.asset)}` }))
    : (step.action === 'transfer' || step.action === 'bridge') && step.recipient ? [{ step: i, address: step.recipient, amount: `${step.amount} ${named(step.asset)}` }] : []);
}
/** What stops a plan, for its owner: which step, in its own words, and why. */
export function planRefusalText(refusal: Pick<PlanRefusal, 'code' | 'step'>, strategy: unknown, language: Language): string {
  const pt = language === 'PT', step = refusal.step === null ? null : (() => { try { return stepsOf(strategy as StrategyInput)[refusal.step!] ?? null; } catch { return null; } })();
  const where = step && refusal.step !== null ? `${pt ? 'Etapa' : 'Step'} ${refusal.step + 1} (${stepText(step, language)}): ` : '';
  const why: Readonly<Record<PlanRefusalCode, readonly [string, string]>> = {
    AUTOMATION_PLAN_INVALID: ['FloFi cannot read this operation.', 'o FloFi não consegue ler esta operação.'], AUTOMATION_PLAN_TOO_LONG: ['this workflow is too long to repeat. Split it into two automations.', 'este fluxo é longo demais para repetir. Divida em duas automações.'],
    AUTOMATION_PLAN_STEP_UNSUPPORTED: ['this operation cannot be repeated by an automation.', 'esta operação não pode ser repetida por uma automação.'],
    AUTOMATION_PLAN_BITCOIN_PAYMENT: ['a native Bitcoin payment cannot be repeated: it is signed in your Bitcoin wallet, which has no automations.', 'um pagamento em Bitcoin nativo não pode ser repetido: ele é assinado na sua carteira Bitcoin, que não tem automações.'],
    AUTOMATION_PLAN_BITCOIN_SOURCE: ['native BTC cannot start a repeated workflow. A recurring BTC sale by itself can.', 'BTC nativo não pode iniciar um fluxo repetido. Uma venda recorrente de BTC, sozinha, pode.'],
    AUTOMATION_PLAN_RECIPIENT_REQUIRED: ['say where it goes: a repeated transfer needs a written recipient.', 'diga para onde vai: um envio repetido precisa de um destinatário escrito.'],
  };
  const text = why[refusal.code][pt ? 1 : 0];
  return where ? `${where}${text}` : text.charAt(0).toUpperCase() + text.slice(1);
}

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-006 (P01, P04): what the owner agreed to, kept with the run it started, and what is prepared later compared with it.
 *
 *   bound      the terms (`domain/authorization-terms.ts`) the server built again from the workflow when the plan was started, and found equal to what the page had shown (`editor/approval.ts`). They travel in
 *              the approval's own context, which the server writes once and the database never changes. The run writes them, with what its network fees hold, as an append-only fact in the transaction that
 *              creates it, and only for the very wallets they name
 *   compared   each group the wallet is asked to sign together, when it was prepared from fresh quotes and before it is stored or handed to anybody. One that is worse than what was agreed is neither: the owner
 *              reads what changed
 *   renewed    the new bound they agree to is one more append-only fact, and the group is prepared again and compared with it
 *
 * A run without terms (another requester, or one started before this) keeps the rules it had. A step its owner signs in its own flow has its own Review of the live quote, which is its own approval.
 * This grants nothing: it can only withhold.
 */
import { createHash } from 'node:crypto';
import { changesOf, termKey, termNetwork, termsText, withChanges, type AuthorizationTerms, type PreparedTerms, type TermAmount, type TermChange, type TermFee, type TermStep } from '../domain/authorization-terms.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import { canonicalStablecoin } from '../domain/price-assets.ts';
import { composeWorkflowBound } from '../engine/strategy-engine';
import { requirementOf } from '../delegation/steps.ts';
import type { HandoffRecord } from '../platform/handoff-store.ts';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { AssetAmountFact, EvmGroupCalls } from '../user-funded/evm-calls.ts';
import { plannedSteps } from '../user-funded/planned.ts';
import type { FeeHold } from './funding-reservation.ts';
import type { GroupRecord, RunRecord, RunEvent, WalletSet } from './pg-store.ts';

export const AUTHORIZATION_BOUND = 'AUTHORIZATION_BOUND', AUTHORIZATION_RENEWED = 'AUTHORIZATION_RENEWED';
export const AUTHORIZATION_CODES = Object.freeze({ changed: 'AUTHORIZATION_REVIEW_CHANGED', wallet: 'AUTHORIZATION_WALLET_CHANGED', renewal: 'AUTHORIZATION_RENEWAL_REQUIRED', mismatch: 'AUTHORIZATION_PLAN_MISMATCH' } as const);
/** The approval context and an event both take this much (migrations 0006 and 0015). */
const MOST_BYTES = 4_096;
/**
 * The terms as they are kept: every asset once, and the rest by position, so that the longest plan (8 steps) fits. Written and read here alone, and what is read is exactly what was agreed (`termsText`).
 */
type Amount = readonly [asset: number, symbol: string, decimals: number, units: string];
export type KeptTerms = { readonly format: AuthorizationTerms['format']; readonly wallets: AuthorizationTerms['wallets']; readonly assets: readonly string[]; readonly asks: number; readonly cost: string | null; readonly routes: Amount | null; readonly limit: readonly [...Amount, most: string] | null;
  readonly steps: readonly (readonly [TermStep['action'], string, string | null, readonly Amount[], boolean, readonly [number, string, number, string | null, string | null] | null, string | null, readonly number[]])[]; readonly budget: readonly Amount[];
  readonly fees: readonly (readonly [TermFee['way'], number | null, string | null, string | null, string | null])[] };
export function keptTerms({ format, wallets, steps, budget, fees, cost, routes, limit, walletAsks }: AuthorizationTerms): KeptTerms {
  const assets: string[] = [], place = (asset: string) => { const at = assets.indexOf(asset); return at < 0 ? assets.push(asset) - 1 : at; }, amount = ({ asset, symbol, decimals, units }: TermAmount): Amount => [place(asset), symbol, decimals, units];
  return { format, wallets, assets, asks: walletAsks, cost, routes: routes && amount(routes), limit: limit && [...amount(limit), limit.most],
    steps: steps.map(step => [step.action, step.network, step.to, step.spends.map(amount), step.exact, step.brings && [place(step.brings.asset), step.brings.symbol, step.brings.decimals, step.brings.expected, step.brings.least], step.recipient, step.uses]), budget: budget.map(amount),
    fees: fees.map(fee => [fee.way, fee.asset === null ? null : place(fee.asset), fee.symbol, fee.most, fee.usd]) };
}
/** The terms that were kept, or null for anything else. */
function readTerms(value: unknown): AuthorizationTerms | null {
  const kept = value as KeptTerms | null | undefined;
  if (kept?.format !== 'flofi.authorization-terms.v1' || !Array.isArray(kept.steps) || !Array.isArray(kept.assets)) return null;
  const amount = ([asset, symbol, decimals, units]: readonly [number, string, number, string, ...string[]]): TermAmount => ({ asset: kept.assets[asset]!, symbol, decimals, units });
  return { format: kept.format, wallets: kept.wallets, walletAsks: kept.asks, cost: kept.cost, routes: kept.routes && amount(kept.routes), limit: kept.limit && { ...amount(kept.limit), most: kept.limit[4] }, budget: kept.budget.map(amount),
    steps: kept.steps.map(([action, network, to, spends, exact, brings, recipient, uses]) => ({ action, network, to, spends: spends.map(amount), exact, brings: brings && { asset: kept.assets[brings[0]]!, symbol: brings[1], decimals: brings[2], expected: brings[3], least: brings[4] }, recipient, uses })),
    fees: kept.fees.map(([way, asset, symbol, most, usd]) => ({ way, asset: asset === null ? null : kept.assets[asset]!, symbol, most, usd })) };
}
/** Whether these terms, with what a run writes beside them, fit where they are kept. */
export const termsFit = (terms: AuthorizationTerms): boolean => Buffer.byteLength(JSON.stringify(keptTerms(terms)), 'utf8') <= MOST_BYTES - 1_024;
export const termsDigest = (terms: AuthorizationTerms): string => `0x${createHash('sha256').update(`flofi.authorization-terms.v1\n${termsText(terms)}`).digest('hex')}`;

/** The terms the server wrote with this approval, or null when it was made without. */
export const termsOf = (h: Pick<HandoffRecord, 'requesterContext'>): AuthorizationTerms | null => readTerms(h.requesterContext.authorization);
/** Whether the wallets a run is bound to are the ones that were agreed: every one of the terms, and no other. */
export function sameWallets(terms: AuthorizationTerms, wallets: WalletSet): boolean {
  return (['eip155', 'solana'] as const).every(namespace => (terms.wallets[namespace] ?? null) === (namespace === 'eip155' ? wallets.eip155?.toLowerCase() : wallets.solana) || terms.wallets[namespace] === undefined && wallets[namespace] === undefined);
}
/** What a run writes when it is created. `terms` null: only what its fees hold. */
export const boundDetail = (terms: AuthorizationTerms | null, fees: readonly FeeHold[]): Readonly<Record<string, unknown>> => ({ digest: terms && termsDigest(terms), terms: terms && keptTerms(terms), fees });

/** What the owner agreed to for this run so far, from its own append-only facts (`authorizationFacts`), oldest first. Null: it was started without terms. */
export function agreedTerms(facts: readonly Pick<RunEvent, 'kind' | 'detail'>[]): AuthorizationTerms | null {
  const bound = readTerms(facts.find(fact => fact.kind === AUTHORIZATION_BOUND)?.detail?.terms);
  return bound && facts.reduce((terms, { kind, detail }) => kind === AUTHORIZATION_RENEWED && Array.isArray(detail?.changes) ? withChanges(terms, detail!.changes as readonly TermChange[]) : terms, bound);
}

/** The key the terms use for an asset of a run (`eip155:8453/erc20:0x…`). Null: on no network FloFi registers. */
function keyOf(asset: string): string | null {
  const [chain = '', token = ''] = asset.split('/'), network = networkIdentity(chain)?.key, address = token.slice(token.indexOf(':') + 1);
  return !network ? null : termKey(network, token.startsWith('native') || /^0xe{40}$/i.test(address) || address === SOLANA_MAINNET_TOKENS.SOL.mint ? null : address);
}
type PreparedFee = { readonly maxCost?: unknown; readonly unit?: unknown; readonly token?: unknown; readonly sponsorship?: unknown };
/** The most the group's network fee takes. Circle names its token by address, and Kora by symbol (ADR-0010). One FloFi's paymaster must pay is no cost of the owner's. */
function feeOf(network: string, fee: PreparedFee | undefined): PreparedTerms['fee'] {
  if (typeof fee?.maxCost !== 'string' || !/^\d{1,78}$/.test(fee.maxCost) || fee.sponsorship === 'REQUIRED') return null;
  if (fee.unit !== 'token') return { asset: termKey(network, null), most: fee.maxCost, token: false };
  const symbol = fee.token && typeof fee.token === 'object' ? (fee.token as { readonly symbol?: unknown }).symbol : null, mint = symbol === 'USDC' || symbol === 'USDT' ? SOLANA_MAINNET_TOKENS[symbol].mint : null;
  return { asset: typeof fee.token === 'string' ? termKey(network, fee.token) : mint ? termKey(network, mint) : `${network}:unknown`, most: fee.maxCost, token: true };
}
/**
 * What this group would do, in the words of the terms. Null: its artifact says nothing here to compare. A Solana group says it transaction by transaction: what each spends and the least a swap brings. Whom it
 * pays is fixed by the run's strategy, and is verified on the exact bytes (`user-funded/groups.ts`).
 */
export function preparedTerms(run: Pick<RunRecord, 'strategy' | 'workflowHash'>, g: Pick<GroupRecord, 'prepared' | 'chain'>): PreparedTerms | null {
  const prepared = g.prepared as { readonly group?: EvmGroupCalls; readonly fee?: PreparedFee } | null, network = networkIdentity(g.chain)?.key;
  if (!prepared || !network) return null;
  if (!prepared.group) {
    const transactions = (prepared as { readonly transactions?: readonly { readonly stepIndex?: unknown; readonly kind?: unknown; readonly spend?: AssetAmountFact; readonly minimumOut?: AssetAmountFact | null }[] }).transactions;
    // One transaction can carry a whole Batch Payment, whose total is of no single step: its own Review compares it.
    if (!Array.isArray(transactions) || transactions.some(item => !Number.isInteger(item?.stepIndex) || item.kind === 'BATCH_PAYMENT')) return null;
    const fact = (value: AssetAmountFact | null | undefined) => { const asset = value ? keyOf(value.asset) : null; return value && asset ? { asset, units: value.amount } : null; };
    return { steps: transactions.map(item => ({ index: item.stepIndex as number, minimum: fact(item.minimumOut), recipient: null, spend: fact(item.spend) })), fee: feeOf(network, prepared.fee) };
  }
  const composed = composeWorkflowBound(run.strategy, run.workflowHash), requirement = composed.ok ? requirementOf(composed) : null;
  if (!requirement?.ok) return null;
  const amount = (value: { readonly asset: string; readonly units: string } | null) => { const asset = value && keyOf(value.asset); return value && asset ? { asset, units: value.units } : null; };
  return { steps: [...plannedSteps(requirement.value, prepared.group)].map(([index, step]) => ({ index, minimum: amount(step.minimum), recipient: step.recipient, spend: amount(step.spend) })), fee: feeOf(network, prepared.fee) };
}
/**
 * Where this group, as it was just prepared, is worse than what was agreed. Each change carries the bound that is asked for, a little beyond the figure itself, so that a quote that moves by a hair while the
 * owner reads does not ask them twice. It is the bound that is shown, agreed to and kept, never the figure behind it.
 */
export function renewalOf(run: Pick<RunRecord, 'strategy' | 'workflowHash'>, g: Pick<GroupRecord, 'prepared' | 'chain'>, terms: AuthorizationTerms): readonly TermChange[] | 'MISMATCH' {
  const prepared = preparedTerms(run, g), changes = prepared ? changesOf(terms, prepared) : [];
  return changes === 'MISMATCH' ? changes : changes.map(change => ({ ...change, now: rounded(BigInt(change.now), change.kind === 'FEE' ? 2 : 4, change.kind === 'FEE').toString() }));
}
/** To this many figures: down for what is received, up for what is paid. */
function rounded(units: bigint, figures: number, up: boolean): bigint {
  const step = 10n ** BigInt(Math.max(0, units.toString().length - figures)), down = units / step * step;
  return up && down < units ? down + step : down;
}
/** The bounds an owner's page sent as agreed, when they are ones these terms can take: the same asset of a step, and looser than what is there. Null: something else. */
export function agreedChanges(value: unknown, terms: AuthorizationTerms): readonly TermChange[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 2 * terms.steps.length) return null;
  const changes = value.map((item: Partial<TermChange> | null): TermChange | null => {
    const step = Number.isInteger(item?.step) ? terms.steps[item!.step!] : undefined, now = typeof item?.now === 'string' && /^[1-9]\d{0,77}$/.test(item.now) ? BigInt(item.now) : null;
    if (!step || now === null) return null;
    if (item!.kind === 'MINIMUM') return step.brings && item!.asset === step.brings.asset && (step.brings.least === null || now < BigInt(step.brings.least))
      ? { step: item!.step!, kind: 'MINIMUM', agreed: step.brings.least, now: now.toString(), asset: step.brings.asset, symbol: step.brings.symbol, decimals: step.brings.decimals } : null;
    const network = termNetwork(String(item!.asset)), native = item!.asset === termKey(network, null), token = networkIdentity(network) && !native ? canonicalStablecoin(networkIdentity(network)!.chain, String(item!.asset).slice(network.length + 1), 6) : null;
    const fee = terms.fees[item!.step!];
    if (item!.kind !== 'FEE' || network !== step.network || !fee || !native && !token || fee.asset === item!.asset && fee.most !== null && now <= BigInt(fee.most)) return null;
    return { step: item!.step!, kind: 'FEE', agreed: fee.most, now: now.toString(), asset: String(item!.asset), symbol: token ?? (network === 'solana' ? 'SOL' : 'ETH'), decimals: token ? 6 : network === 'solana' ? 9 : 18 };
  });
  return changes.every(change => change !== null) ? changes as readonly TermChange[] : null;
}

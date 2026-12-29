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
import { agreedFee, changesOf, feeAsset, termKey, termNetwork, termsText, withChanges, type AuthorizationTerms, type PreparedTerms, type TermAmount, type TermChange, type TermFee, type TermStep } from '../domain/authorization-terms.ts';
import { networkIdentity } from '../domain/network-registry.ts';
import type { StepRequirement } from '../delegation/steps.ts';
import type { HandoffRecord } from '../platform/handoff-store.ts';
import { SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import type { AssetAmountFact, EvmGroupCalls } from '../user-funded/evm-calls.ts';
import { plannedSteps } from '../user-funded/planned.ts';
import type { FeeHold } from './funding-reservation.ts';
import type { GroupRecord, RunEvent, WalletSet } from './pg-store.ts';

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
  readonly fees: readonly (readonly [TermFee['way'], number | null, string | null, string | null, string | null, string | null])[] };
export function keptTerms({ format, wallets, steps, budget, fees, cost, routes, limit, walletAsks }: AuthorizationTerms): KeptTerms {
  const assets: string[] = [], place = (asset: string) => { const at = assets.indexOf(asset); return at < 0 ? assets.push(asset) - 1 : at; }, amount = ({ asset, symbol, decimals, units }: TermAmount): Amount => [place(asset), symbol, decimals, units];
  return { format, wallets, assets, asks: walletAsks, cost, routes: routes && amount(routes), limit: limit && [...amount(limit), limit.most],
    steps: steps.map(step => [step.action, step.network, step.to, step.spends.map(amount), step.exact, step.brings && [place(step.brings.asset), step.brings.symbol, step.brings.decimals, step.brings.expected, step.brings.least], step.recipient, step.uses]), budget: budget.map(amount),
    fees: fees.map(fee => [fee.way, fee.asset === null ? null : place(fee.asset), fee.symbol, fee.most, fee.usd, fee.asks]) };
}
/** The terms that were kept. Null: there were none. Something else in their place is refused: a run is never taken for one that has no terms because nobody could read them. */
function readTerms(value: unknown): AuthorizationTerms | null {
  if (value === null || value === undefined) return null;
  const kept = value as KeptTerms;
  if (kept.format !== 'flofi.authorization-terms.v1' || !Array.isArray(kept.steps) || !Array.isArray(kept.assets)) throw new Error(AUTHORIZATION_CODES.mismatch);
  const amount = ([asset, symbol, decimals, units]: readonly [number, string, number, string, ...string[]]): TermAmount => ({ asset: kept.assets[asset]!, symbol, decimals, units });
  return { format: kept.format, wallets: kept.wallets, walletAsks: kept.asks, cost: kept.cost, routes: kept.routes && amount(kept.routes), limit: kept.limit && { ...amount(kept.limit), most: kept.limit[4] }, budget: kept.budget.map(amount),
    steps: kept.steps.map(([action, network, to, spends, exact, brings, recipient, uses]) => ({ action, network, to, spends: spends.map(amount), exact, brings: brings && { asset: kept.assets[brings[0]]!, symbol: brings[1], decimals: brings[2], expected: brings[3], least: brings[4] }, recipient, uses })),
    fees: kept.fees.map(([way, asset, symbol, most, usd, asks]) => ({ way, asset: asset === null ? null : kept.assets[asset]!, symbol, most, usd, asks })) };
}
/** Whether these terms, with what a run writes beside them, fit where they are kept. */
export const termsFit = (terms: AuthorizationTerms): boolean => storedBytes(keptTerms(terms)) <= MOST_BYTES - 1_024;
/** How long PostgreSQL writes this as text (`jsonb::text`), which is what its limit counts: a space after every comma and colon. */
function storedBytes(value: unknown): number {
  if (Array.isArray(value)) return 2 + value.reduce<number>((sum, item) => sum + storedBytes(item), 0) + 2 * Math.max(0, value.length - 1);
  if (!value || typeof value !== 'object') return Buffer.byteLength(JSON.stringify(value), 'utf8');
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  return 2 + entries.reduce((sum, [key, item]) => sum + Buffer.byteLength(JSON.stringify(key), 'utf8') + 2 + storedBytes(item), 0) + 2 * Math.max(0, entries.length - 1);
}
export const termsDigest = (terms: AuthorizationTerms): string => `0x${createHash('sha256').update(`flofi.authorization-terms.v1\n${termsText(terms)}`).digest('hex')}`;

/** The terms the server wrote with this approval, or null when it was made without. */
export const termsOf = (h: Pick<HandoffRecord, 'requesterContext'>): AuthorizationTerms | null => readTerms(h.requesterContext?.authorization);
/** Whether the wallets a run is bound to are the ones that were agreed: every one of the terms, and no other. */
export function sameWallets(terms: AuthorizationTerms, wallets: WalletSet): boolean {
  return (['eip155', 'solana'] as const).every(namespace => (terms.wallets[namespace] ?? null) === (namespace === 'eip155' ? wallets.eip155?.toLowerCase() : wallets.solana) || terms.wallets[namespace] === undefined && wallets[namespace] === undefined);
}
/** Of the wallets a page proved, the ones the terms name and the others of a namespace they say nothing of. Null: one they name is not there, so no run of theirs starts, and the approval stays open for it. */
export function agreedWallets<T extends { readonly namespace: string; readonly address: string }>(terms: AuthorizationTerms | null, wallets: readonly T[]): readonly T[] | null {
  if (!terms) return wallets;
  const named = (wallet: T) => { const own = terms.wallets[wallet.namespace as 'eip155' | 'solana']; return own === undefined || own === (wallet.namespace === 'eip155' ? wallet.address.toLowerCase() : wallet.address); }, kept = wallets.filter(named);
  return Object.keys(terms.wallets).every(namespace => !wallets.some(wallet => wallet.namespace === namespace) || kept.some(wallet => wallet.namespace === namespace)) ? kept : null;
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
 * What this group would do, in the words of the terms. Null: a part of it cannot be said in them, and what cannot be compared was not agreed. A Solana group says it transaction by transaction: what each spends and the least a swap brings. Whom it
 * pays is fixed by the run's strategy, and is verified on the exact bytes (`user-funded/groups.ts`).
 */
export function preparedTerms(requirement: { readonly steps: readonly StepRequirement[] }, g: Pick<GroupRecord, 'prepared' | 'chain'>): PreparedTerms | null {
  const prepared = g.prepared as { readonly group?: EvmGroupCalls; readonly fee?: PreparedFee; readonly platformFee?: { readonly legs?: readonly { readonly token?: unknown; readonly amount?: unknown }[] } } | null, network = networkIdentity(g.chain)?.key;
  if (!prepared || !network) return null;
  if (!prepared.group) {
    const transactions = (prepared as { readonly transactions?: readonly { readonly stepIndex?: unknown; readonly kind?: unknown; readonly spend?: AssetAmountFact; readonly minimumOut?: AssetAmountFact | null }[] }).transactions;
    // One transaction can carry a whole Batch Payment, whose total is of no single step: a plan with terms has none.
    if (!Array.isArray(transactions) || !transactions.length || transactions.some(item => !Number.isInteger(item?.stepIndex) || item.kind === 'BATCH_PAYMENT' || [item.spend, item.minimumOut].some(value => value && !keyOf(value.asset)))) return null;
    const fact = (value: AssetAmountFact | null | undefined) => value ? { asset: keyOf(value.asset)!, units: value.amount } : null;
    return { steps: transactions.map(item => ({ index: item.stepIndex as number, minimum: fact(item.minimumOut), recipient: null, spend: fact(item.spend) })), fee: feeOf(network, prepared.fee) };
  }
  const amount = (value: { readonly asset: string; readonly units: string } | null) => value ? { asset: keyOf(value.asset)!, units: value.units } : null, planned = [...plannedSteps(requirement, prepared.group)];
  if (!planned.length || planned.some(([, step]) => [step.spend, step.minimum].some(value => value && !keyOf(value.asset)))) return null;
  const legs = prepared.platformFee?.legs ?? [];
  if (!Array.isArray(legs) || legs.some(leg => typeof leg?.amount !== 'string' || !/^\d{1,78}$/.test(leg.amount) || leg.token != null && typeof leg.token !== 'string')) return null;
  const platform = [...legs.reduce<Map<string, bigint>>((sum, leg) => { const asset = termKey(network, leg.token ?? null); return sum.set(asset, (sum.get(asset) ?? 0n) + BigInt(leg.amount)); }, new Map())].map(([asset, units]) => ({ asset, units: units.toString() }));
  return { ...platform.length ? { platform } : {}, steps: planned.map(([index, step]) => ({ index, minimum: amount(step.minimum), recipient: step.recipient, spend: amount(step.spend) })), fee: feeOf(network, prepared.fee) };
}
/**
 * Where this group, as it was just prepared, is worse than what was agreed. Each change carries the bound that is asked for, beyond the figure itself (a quarter of a percent of what arrives, a quarter of a
 * fee), so that a quote or a gas price that moves while the owner reads does not ask them twice. It is the bound that is shown, agreed to and kept, never the figure behind it.
 */
export function renewalOf(requirement: { readonly steps: readonly StepRequirement[] }, g: Pick<GroupRecord, 'prepared' | 'chain'>, terms: AuthorizationTerms): readonly TermChange[] | 'MISMATCH' {
  const prepared = preparedTerms(requirement, g), changes = prepared ? changesOf(terms, prepared) : 'MISMATCH';
  return changes === 'MISMATCH' ? changes : changes.map(change => { const now = BigInt(change.now); return { ...change, now: (change.kind === 'FEE' ? rounded(now * 5n / 4n + 1n, 2, true) : rounded(now - now / 400n, 4, false)).toString() }; });
}
/** To this many figures: down for what is received, up for what is paid. */
function rounded(units: bigint, figures: number, up: boolean): bigint {
  const step = 10n ** BigInt(Math.max(0, units.toString().length - figures)), down = units / step * step;
  return up && down < units ? down + step : down;
}
/** How many times the owner of a run can agree to new bounds. Each is a record nobody can delete, and a run that asks more often than this is not the plan that was agreed. */
export const MOST_RENEWALS = 24;
/**
 * The bounds an owner's page sent as agreed for one group, when they are ones these terms can take: of a step of that group, and of the asset it has. One that is not looser than what is there was agreed already
 * (another tab), so it is left out. Null: something else.
 */
export function agreedChanges(value: unknown, terms: AuthorizationTerms, { stepFrom, stepTo }: Pick<GroupRecord, 'stepFrom' | 'stepTo'>): readonly TermChange[] | null {
  if (!Array.isArray(value) || !value.length || value.length > stepTo - stepFrom + 2) return null;
  const changes: TermChange[] = [];
  for (const item of value as readonly (Partial<TermChange> | null)[]) {
    const step = Number.isInteger(item?.step) && item!.step! >= stepFrom && item!.step! <= stepTo ? terms.steps[item!.step!] : undefined, now = typeof item?.now === 'string' && /^[1-9]\d{0,77}$/.test(item.now) ? BigInt(item.now) : null, asset = String(item?.asset);
    if (!step || now === null) return null;
    if (item!.kind === 'MINIMUM') {
      if (!step.brings || asset !== step.brings.asset) return null;
      const { least, symbol, decimals } = step.brings;
      if (least === null || now < BigInt(least)) changes.push({ step: item!.step!, through: item!.step!, kind: 'MINIMUM', agreed: least, now: now.toString(), asset, symbol, decimals });
      continue;
    }
    // A fee is one for the whole group, and the group is on one network.
    const named = termNetwork(asset) === step.network ? feeAsset(asset) : null, agreed = named && agreedFee(terms, stepFrom, stepTo, asset);
    if (item!.kind !== 'FEE' || item!.step !== stepFrom || !named) return null;
    if (agreed === null || now > agreed) changes.push({ step: stepFrom, through: stepTo, kind: 'FEE', agreed: agreed?.toString() ?? null, now: now.toString(), asset, ...named });
  }
  return changes;
}

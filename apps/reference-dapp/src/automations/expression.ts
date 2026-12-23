// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C01-C03): a versioned condition expression, evaluated by FloFi and never by a model. A rule that carries one stores it
 * in `definition.expression` and keeps `definition.condition` null: rules saved before it keep their exact shape and meaning.
 *
 * Three-valued (Kleene): AND is FALSE when any part is FALSE, otherwise UNKNOWN when any part is UNKNOWN; OR is TRUE when any part is TRUE, otherwise
 * UNKNOWN when any part is UNKNOWN; NOT UNKNOWN is UNKNOWN. A missing, stale, failed or unparsable reading is UNKNOWN. UNKNOWN changes no trigger state,
 * creates no proposal and authorizes nothing.
 */
import type { MarketToken, ObservedAsset } from './trigger.ts';

export const EXPRESSION_VERSION = 1 as const;
export const EXPRESSION_LIMITS = Object.freeze({ predicates: 8, nodes: 16, depth: 4, sustainedMinutes: 10_080 });
export type Truth = 'TRUE' | 'FALSE' | 'UNKNOWN';
export type Comparison = 'LT' | 'LTE' | 'GT' | 'GTE';
export type PriceSubject = { readonly asset: ObservedAsset | 'USDC' | 'USDT' } | { readonly asset: 'TOKEN'; readonly token: MarketToken };
/** A yield market by its exact id (`domain/yield-market.ts`), or the best executable market for one exact asset. */
export type YieldSubject = { readonly kind: 'MARKET'; readonly id: string }
  | { readonly kind: 'BEST_EXECUTABLE'; readonly asset: string; readonly networks: readonly string[]; /** Excluded so a comparison never finds itself. */ readonly except: string | null };
/** An asset the rule's own wallet holds, by network and address (`null`: the native asset). */
export type HoldingSubject = { readonly network: string; readonly address: string | null; readonly symbol: string; readonly decimals: number };
export type PositionSubject = { readonly protocol: string; readonly network: string; readonly positionId: string | null };
/** Every predicate names its metric, its unit (fixed by the metric) and one threshold: the person's own number, as an exact decimal string. */
export type Predicate = { readonly op: 'IS'; readonly id: string; readonly comparison: Comparison; readonly value: string } & (
  /** USD. */ | { readonly metric: 'PRICE'; readonly subject: PriceSubject }
  /** Signed percent from `reference` (USD). */ | { readonly metric: 'PRICE_CHANGE'; readonly subject: PriceSubject; readonly reference: string }
  /** Percent of `right`'s price: (left − right) / right. */ | { readonly metric: 'PRICE_DIFFERENCE'; readonly subject: PriceSubject; readonly right: PriceSubject }
  /** Absolute percent away from 1 USD. */ | { readonly metric: 'PEG_DEVIATION'; readonly subject: { readonly asset: 'USDC' | 'USDT' } }
  /** Percent APY. */ | { readonly metric: 'APY' | 'APY_BASE' | 'APY_REWARD'; readonly subject: YieldSubject }
  /** Percentage points: left − right. */ | { readonly metric: 'APY_DIFFERENCE'; readonly subject: YieldSubject; readonly right: YieldSubject }
  /** USD. */ | { readonly metric: 'TVL'; readonly subject: { readonly kind: 'MARKET'; readonly id: string } }
  /** Signed percent over `days`. */ | { readonly metric: 'TVL_CHANGE'; readonly subject: { readonly kind: 'MARKET'; readonly id: string }; readonly days: number }
  /** Whole units of the asset, in the wallet and not in a position. */ | { readonly metric: 'BALANCE'; readonly subject: HoldingSubject }
  /** USD. */ | { readonly metric: 'BALANCE_USD'; readonly subject: HoldingSubject }
  /** Percent of the wallet's priced gross assets. */ | { readonly metric: 'ASSET_ALLOCATION'; readonly subject: HoldingSubject }
  | { readonly metric: 'NETWORK_ALLOCATION'; readonly subject: { readonly network: string } }
  /** USD. */ | { readonly metric: 'IDLE_USD' | 'DEFI_USD' | 'DEBT_USD' | 'NET_USD'; readonly subject: { readonly wallet: 'OWNER' } }
  /** Aave's own ratio. */ | { readonly metric: 'HEALTH_FACTOR'; readonly subject: PositionSubject }
  /** Percent. */ | { readonly metric: 'LTV' | 'LIQUIDATION_DISTANCE' | 'POSITION_APY'; readonly subject: PositionSubject }
  /** USD. */ | { readonly metric: 'POSITION_USD' | 'COLLECTABLE_FEES_USD'; readonly subject: PositionSubject }
  /** 1 in range, 0 out of range: `LT 1` reads "out of range". */ | { readonly metric: 'IN_RANGE'; readonly subject: PositionSubject });
export type Metric = Predicate['metric'];
/** True while the evaluation instant falls inside the window, in the rule's own time zone. It has no reading and is never UNKNOWN. */
export type TimeWindow = { readonly op: 'DURING'; readonly id: string; readonly weekdays: readonly number[]; readonly from: string; readonly to: string };
export type ConditionNode = Predicate | TimeWindow
  | { readonly op: 'AND' | 'OR'; readonly id: string; readonly nodes: readonly ConditionNode[] }
  | { readonly op: 'NOT'; readonly id: string; readonly node: ConditionNode }
  /** TRUE once `node` was TRUE at every check for `minutes`. A gap longer than two checks restarts the clock: downtime is not proof. */
  | { readonly op: 'SUSTAINED'; readonly id: string; readonly minutes: number; readonly node: ConditionNode };
export type Expression = { readonly version: typeof EXPRESSION_VERSION; readonly root: ConditionNode; readonly checkEveryMinutes: number };

/** One metric read for one evaluation: an exact decimal in the metric's unit, or the closed code that says why it is unknown. */
export type Reading = { readonly ok: true; readonly value: string; readonly observedAt: string; readonly source: string; readonly evidence: 'PUBLIC_READ_ONLY' | 'MOCKED' }
  | { readonly ok: false; readonly code: string };
export type SustainClock = { readonly since: number; readonly seen: number };
/** Reads every predicate of one rule once, for one instant. It never throws: a failure is a Reading with its code. Keyed by predicate id. */
export interface ConditionObserver {
  readonly observe: (input: { readonly owner: { readonly namespace: string; readonly address: string }; readonly predicates: readonly Predicate[]; readonly now: Date }) => Promise<ReadonlyMap<string, Reading>>;
  /** The metrics this deployment can read now; the others are shown as unavailable and refused at creation. */ readonly metrics: () => ReadonlySet<Metric>;
}
export type ExpressionEvidence = { readonly kind: 'EXPRESSION'; readonly version: typeof EXPRESSION_VERSION; readonly truth: Truth; readonly asOf: string;
  readonly leaves: readonly { readonly id: string; readonly truth: Truth; readonly value: string | null; readonly code: string | null; readonly observedAt: string | null; readonly source: string | null }[] };

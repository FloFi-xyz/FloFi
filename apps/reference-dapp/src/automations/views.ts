// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: what the Automations workspace receives from the server — plain data, no server code, safe for the browser
 * bundle. No view carries an approval secret, a key, a signature, calldata or another owner's data.
 */
export type ObservedAssetView = 'ETH' | 'BTC' | 'SOL';
/** BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the asset a route trades; native ETH and WETH are distinct (WETH follows ETH's price). */
export type TradedAssetView = 'ETH' | 'WETH' | 'BTC' | 'SOL';
export type ActionView = { readonly destinationNetwork?: string; readonly recipient?: string; readonly network: string; readonly networkLabel: string; readonly inputAsset: string; readonly outputAsset: string; readonly amount: string;
  readonly slippageBps: number | null; readonly side: 'BUY' | 'SELL' | null; readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS';
  /** The exact token the swap trades, when the owner chose one by network and address (its symbol is display only). */
  readonly token?: MarketTokenView;
  /** KAN-114: a deposit in this protocol and no trade. `inputAsset` is what it deposits, and there is no side and no price difference. */ readonly protocol?: 'AAVE_V3';
  /** An operation or workflow repeated whole (`plan.ts`), which every surface says through `planText`. `inputAsset` and `amount` are what one occurrence moves, empty where no single amount says it. */
  readonly plan?: import('../engine/strategy-spec').StrategyInput } | null;
/** CG-008: a token by exact network and address (display symbol only). */
export type MarketTokenView = import('./trigger').MarketToken;
export type ObservationView = { readonly asset: string; readonly priceUsd: string; readonly observedAt: string; readonly source: string; readonly evidence: string;
  readonly previousPriceUsd?: string | null; readonly previousObservedAt?: string | null;
  /** CG-008: the token observed by mint, and CoinGecko's attribution (provider, its answer time is `observedAt`, the token's last trade). */
  readonly token?: MarketTokenView; readonly provider?: string; readonly lastTradeAt?: string | null }
  | { readonly asset: string; readonly code: string; readonly token?: MarketTokenView };
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001: what one evaluation of a condition expression read. `leaves` holds every comparison and time window in reading order. `value` is
 * the exact figure in the metric's unit (`expression.ts` readingText formats it); a leaf with `private: true` is a figure of the owner's own wallet: for the owner's
 * screen only, never for a notification, a tool result or any text a model may read (`publicReport`). A leaf that was read can still have a `code` and no `value`: the
 * position has no debt, so its health factor has no limit (POSITION_NO_DEBT). Whether it is unknown is its `truth`, not its code.
 */
export type ConditionLeafView = { readonly id: string; readonly metric: import('./expression').Metric | null; readonly truth: import('./expression').Truth; readonly value: string | null; readonly code: string | null;
  readonly observedAt: string | null; readonly source: string | null; readonly private: boolean };
export type ConditionReportView = { readonly truth: import('./expression').Truth; readonly asOf: string; readonly leaves: readonly ConditionLeafView[];
  /** Each "at every check for N minutes": since when it holds (null: it does not, or nobody knows). Only on the rule's own latest report. */
  readonly sustained?: readonly { readonly id: string; readonly minutes: number; readonly since: string | null; readonly seen: string | null }[];
  /** Recorded before the rule was last edited: its leaf ids may name other comparisons than the rule's expression has now. */ readonly earlier?: true };
/** A condition read once before it is saved: nothing was created or changed. */
export type ConditionPreviewView = { readonly expression: import('./expression').Expression | null; readonly text: Readonly<Record<'EN' | 'PT', string>> | null; readonly condition: RuleView['condition'];
  readonly report: ConditionReportView | null; readonly action: ActionView; readonly checkEveryMinutes: number | null;
  /** A Guardian read once before it is saved: what it would watch now, target by target, and what already holds (`truth: 'TRUE'`). Absent for every other condition. */
  readonly guardian?: import('./guardian').GuardianView };
export type RuleView = {
  /** Absent until the versioned edit migration has been applied. */
  readonly telegramEnabled?: boolean;
  readonly editRoute?: Extract<import('./definition').ActionRequest, { kind: 'ROUTE' }>;
  /** The operation or workflow an edit starts from. */ readonly editPlan?: Extract<import('./definition').ActionRequest, { kind: 'PLAN' }>;
  /** The deposit an edit starts from, in the place of `editRoute`. */ readonly editSupply?: Extract<import('./definition').ActionRequest, { kind: 'SUPPLY' }>;
  /** Its token list could not be read just now, so what an edit starts from cannot be written yet. */ readonly editWaits?: true;
  readonly proposalId?: string;
  readonly ruleId: string; readonly name: string; readonly kind: 'SCHEDULED_DCA' | 'PRICE_TRIGGER' | 'DAILY_WATCH'; readonly state: 'ACTIVE' | 'PAUSED' | 'EXPIRED' | 'ARCHIVED';
  readonly executionMode: 'CONFIRM_EACH_TIME' | 'DELEGATED_WITH_LIMITS'; readonly authorizationId: string | null; readonly version: number; readonly timezone: string;
  readonly schedule: import('./schedule').ScheduleShape | null;
  readonly condition: { readonly type: string; readonly asset: string; readonly threshold: string | null; readonly reference: string | null; readonly percent: string | null;
    readonly effectiveThreshold: string; readonly checkEveryMinutes: number; readonly token?: MarketTokenView } | null;
  /** A condition expression (then `condition` is null). Null: the stored one belongs to a newer FloFi and is not evaluated here. Absent for every other rule. */
  readonly expression?: import('./expression').Expression | null;
  /** The whole expression in words, exact, in both languages. */ readonly expressionText?: Readonly<Record<'EN' | 'PT', string>>;
  /** The latest evaluation of the expression; right after a creation or an edit, the first reading made then. */ readonly report?: ConditionReportView | null;
  readonly watch: { readonly assets: readonly string[]; readonly tokens?: readonly MarketTokenView[] } | null;
  readonly limits: { readonly maxAmountPerExecution: string | null; readonly maxAmountPerPeriod: { readonly amount: string; readonly period: string } | null;
    readonly maxOccurrencesPerPeriod: { readonly count: number; readonly period: string } | null; readonly cooldownMinutes: number; readonly maxSlippageBps: number | null };
  readonly action: ActionView; readonly source: { readonly workflowId: string; readonly version: number } | null;
  readonly nextEvaluationAt: string | null; readonly lastEvaluationAt: string | null; readonly lastOutcome: string | null;
  readonly lastObservation: ObservationView | null; readonly armed: boolean | null; readonly attention: 'WORKFLOW_CHANGED' | 'STRATEGY_STALE' | null;
  readonly expiresAt: string | null; readonly createdAt: string; readonly pending: number;
  /** BUILD-FLOFI-POSITION-GUARDIAN-001: what makes this rule a Guardian. Null: a newer FloFi saved it and it is not evaluated here. Absent for every other rule. */
  readonly guardian?: import('./guardian').GuardianView | null;
};
/** Issue #149: one recorded wallet request of a run (public facts only: no calldata, nonce or signature). */
export type RunAttemptView = { readonly step: string; readonly state: string; readonly transactionHash: string | null; readonly reconciled: boolean };
export type RunView = { readonly reviewExpiresAt?: string; readonly executionId: string; readonly status: string; readonly reconciled: boolean; readonly terminal: boolean; readonly errorCode: string | null;
  readonly evidenceEnvironment: string | null; readonly evidenceOutcome: string | null; readonly evidenceBundleHash: string | null;
  /**
   * Issue #149: the run's recorded attempts and observation flag, so the History distinguishes a simulation, a refusal, a submission, an
   * onchain confirmation (an approval alone included) and reconciliation. `null` when the run could not be read.
   */
  readonly needsObservation: boolean | null; readonly attempts: readonly RunAttemptView[] | null };
export type OccurrenceView = {
  readonly occurrenceId: string; readonly ruleId: string; readonly ruleName: string; readonly kind: 'SCHEDULE' | 'PRICE' | 'WATCH';
  readonly state: 'PENDING_OWNER' | 'APPROVAL_CREATED' | 'COMPLETED' | 'DISMISSED' | 'EXPIRED' | 'DELEGATED'; readonly dueAt: string; readonly expiresAt: string;
  readonly action: ActionView; readonly observations: readonly ObservationView[]; readonly outcome: string | null; readonly decidedAt: string | null;
  /** What made an expression rule's condition true (the immutable evidence of this occurrence). */ readonly report?: ConditionReportView;
  /** `runsComplete` false: a run read failed, so the listed runs may not be all of them (never "no runs"). */
  readonly approval: { readonly status: string; readonly runs: readonly RunView[]; readonly runsComplete: boolean;
    /** Older runs of the wallet were not examined: with no run listed, never "no run of this proposal". */
    readonly runsTruncated?: boolean;
    /** The one workflow run of a repeated operation (`plan.ts`), step by step, once its owner claimed the approval. `runs` is then empty: each step's own run is the workflow run's. */
    readonly workflow?: { readonly state: string; readonly current: number; readonly code: string | null; readonly steps: readonly { readonly state: string; readonly transactionHash: string | null }[] } } | null;
  readonly notifications: readonly { readonly channel: string; readonly status: string; readonly code: string | null }[];
  /** A Guardian's alert: the targets it was about, as they were then, and what can be prepared for them. */
  readonly guardian?: { readonly targets: readonly import('./guardian').GuardianTargetView[]; readonly prepare: import('./guardian').GuardianRecipe['kind'] | null };
};
export type HistoryEntryView = { readonly at: string; readonly outcome: string; readonly occurrenceId: string | null; readonly observation: ObservationView | null;
  readonly detail: Readonly<Record<string, unknown>> | null; /** The evidence of an expression rule's evaluation. */ readonly report?: ConditionReportView;
  /** The targets a Guardian's entry is about. */ readonly targets?: readonly import('./guardian').GuardianTargetView[] };
export type RouteCapability = { readonly side?: 'BUY' | 'SELL'; readonly bitcoinSource?: string; readonly asset: TradedAssetView; readonly network: string; readonly networkLabel: string; readonly quote: string; readonly base: string;
  readonly executable: boolean; readonly reason: string | null; readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS' };
/** KAN-114: an Aave V3 market a recurring deposit can use, and the labels of its reserves. Whether one takes a deposit now is read when a rule is created and when it is due. */
export type SupplyCapability = { readonly protocol: 'AAVE_V3'; readonly network: string; readonly networkLabel: string; readonly assets: readonly string[]; readonly executable: boolean; readonly reason: string | null };
export type CapabilityView = {
  readonly accountHeld?: boolean;
  readonly priceSource: 'off' | 'chainlink' | 'fixture'; readonly priceEvidence: 'PUBLIC_READ_ONLY' | 'MOCKED' | null; readonly observable: readonly ObservedAssetView[];
  readonly routes: readonly RouteCapability[]; readonly unavailable: readonly { readonly asset: TradedAssetView; readonly code: string }[];
  /** Whether this deployment repeats an operation or a workflow whole (`plan.ts`), and why not. Absent: one that does not know them. */ readonly plans?: { readonly executable: boolean; readonly reason: string | null };
  /** Absent: this deployment does not repeat deposits. */ readonly supplies?: readonly SupplyCapability[];
  /** The metrics a condition expression can use on this deployment; every other one is refused at creation (CONDITION_METRIC_UNAVAILABLE). */
  readonly conditionMetrics?: readonly import('./expression').Metric[];
  /** What a Guardian can read on this deployment. Absent: this deployment does not serve Guardians. */ readonly guardianMetrics?: readonly import('./guardian').GuardianMetric[];
  /** The `observable` assets without a Chainlink feed here, read from CoinGecko. */
  readonly referencePrices?: readonly ObservedAssetView[];
  /** CG-008: whether Solana tokens by exact mint can be observed here (CoinGecko), how stale a price may be, and how often a rule may check. */
  readonly tokenPrices?: { readonly source: 'coingecko' | 'fixture'; readonly maxAgeSeconds: number; readonly minCheckEveryMinutes: number } | null;
  /** CG-008: the route a token swap uses (the Solana mainnet Jupiter swap) and whether this deployment hands it to its owner. */
  readonly tokenRoute?: { readonly network: string; readonly networkLabel: string; readonly executable: boolean; readonly reason: string | null;
    readonly fundsClass: 'TEST_FUNDS' | 'REAL_FUNDS' } | null;
};
/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): `linked.scope` says whether this wallet's notifications reach the chat through the FloFi
 * account's link (every wallet the account verifiably holds) or through this wallet's own link. `account` (the signed-in FloFi account, once
 * 0044 is applied; null otherwise): whether it has linked a chat, and whether it holds this wallet (a wallet it does not hold is not covered).
 */
export type TelegramView = { readonly available: boolean; readonly linked: { readonly expiresAt: string; readonly scope?: 'WALLET' | 'ACCOUNT' } | null;
  readonly account?: { readonly linked: boolean; readonly holdsWallet: boolean; readonly portfolio?: { readonly enabled: boolean; readonly revision: string } } | null;
  /** P01 (BUILD-FLOFI-PRODUCT-FIX-004): without an account session, whether this verified wallet belongs to a FloFi account (its code would link
   *  this wallet only; signing in links every wallet of the account). Absent with a session. */
  readonly heldByAccount?: boolean };
export type OverviewView = { readonly rules: readonly RuleView[]; readonly pending: readonly OccurrenceView[]; readonly recent: readonly OccurrenceView[];
  readonly capabilities: CapabilityView; readonly telegram: TelegramView };
export type RuleHistoryView = { readonly rule: RuleView; readonly entries: readonly HistoryEntryView[]; readonly occurrences: readonly OccurrenceView[];
  /** Of a Guardian: its latest `GUARDIAN_LIFECYCLE` steps, read by themselves. The entries keep the latest records of any kind, so a step that leaves them says how many findings came after it. */ readonly steps?: readonly HistoryEntryView[] };
export type OpenedView = { readonly approvalUrl: string; readonly expiresAt: string };
/** A schedule change by replacement: the new rule (same action, limits, expiry and mode) and the archived one it replaced. */
export type ReplacedView = { readonly created: RuleView; readonly archived: RuleView };
/** The schedule part an owner may change by replacement; the time zone stays the rule's. */
export type SchedulePatchView = import('./schedule').ScheduleShape;
/** P01 (BUILD-FLOFI-PRODUCT-FIX-004): `scope` says what the code links — every wallet of the signed-in account, or this wallet only. */
export type LinkCodeView = { readonly code: string; readonly expiresAt: string; readonly command: string; readonly scope?: 'ACCOUNT' | 'WALLET' };

// ── BUILD-FLOFI-POSITION-GUARDIAN-001 ────────────────────────────────────────────────────────────────────────────────────────────────────
/** A Guardian's rule in one wallet, as an owner's change names it: compare-and-set on `version`. */
export type GuardianRuleRef = { readonly namespace: 'eip155' | 'solana'; readonly address: string; readonly ruleId: string; readonly version: number };
/** Every Guardian rule of the wallets this session may read (proved here, or held by the signed-in account), at most `GUARDIAN_LIMITS.wallets`. One Guardian over several wallets is several rules with one `guardian.id`. */
export type GuardiansView = { readonly wallets: readonly { readonly namespace: 'eip155' | 'solana'; readonly address: string; /** This wallet's own alerts reach a linked Telegram chat. Absent: not read. */ readonly telegram?: boolean }[]; readonly rules: readonly (RuleView & { readonly owner: { readonly namespace: 'eip155' | 'solana'; readonly address: string } })[];
  readonly pending: readonly OccurrenceView[]; /** Wallets that did not answer: their Guardians are missing here, not gone. */ readonly unread: readonly { readonly namespace: 'eip155' | 'solana'; readonly address: string; readonly code: string }[];
  readonly omittedWallets: number; /** The account's own list of wallets could not be read: it may hold others. */ readonly walletsUnknown?: true; readonly metrics: readonly import('./guardian').GuardianMetric[];
  /** Some wallet's alerts reach a chat; each wallet says whether its own do. */ readonly telegramLinked: boolean };
/** What a change did, wallet by wallet: a Guardian over several wallets can change in some and not in others, and each says so. */
export type GuardianChangeView = readonly { readonly namespace: 'eip155' | 'solana'; readonly address: string; readonly ok: boolean; readonly ruleId: string | null; readonly code: string | null }[];
/**
 * What to prepare. From an alert or a Guardian (its own recipe, for one of its targets: `target` is a `targetMark`), or asked for directly for one position. The owner is
 * always the verified wallet of the call, and the position is read again from the server's own scan: a request can only choose among what that wallet holds.
 */
export type GuardianPrepareRequest = ({ readonly from: 'OCCURRENCE'; readonly occurrenceId: string; readonly target: string | null } | { readonly from: 'RULE'; readonly ruleId: string; readonly target: string }
  | { readonly from: 'POSITION'; readonly network: string; readonly protocol: string; readonly positionId: string; readonly asset: string | null; readonly recipe: import('./guardian').GuardianRecipe }
  /** The swaps the owner was shown and pressed, for their portfolio to reach a target: exactly these, in this wallet, or none. `observedAt`: when what they were worked out from was read. */
  | { readonly from: 'ALLOCATION'; readonly network: string; readonly swaps: readonly import('./guardian').AllocationSwap[]; readonly observedAt: string }) & {
  /** What the owner picked when there was more than one way (a loan with two debts, a deposit with several other markets): a token of the position, another market, or both. Of an allocation, the wallet and network
   *  to swap in, as `market`. Absent: nothing was picked. */
  readonly choice?: { readonly asset: string | null; readonly market: string | null } };
/**
 * Why nothing was prepared, beside the code, on the owner's own screen only: what is missing, and the ways there are when the owner has to pick one (the same request is then sent again with
 * `choice`). `detail`: what that way takes. A refusal without it only has its code.
 */
export type GuardianPrepareDetail = { /** Of a refused plan (`plan.ts`): which of its steps, from 0. */ readonly step?: number; readonly figures?: PreparedWorkflowView['figures']; readonly choices?: readonly { readonly asset: string | null; readonly market: string | null;
  readonly label: { readonly EN: string; readonly PT: string }; readonly detail: { readonly EN: string; readonly PT: string } | null }[] };
/** A workflow built now, from figures read now. It is a draft: the owner simulates, reviews and signs it in the ordinary flow, and nothing was created, approved or sent. */
export type PreparedWorkflowView = { readonly recipe: import('./guardian').GuardianRecipe['kind']; readonly owner: { readonly namespace: 'eip155' | 'solana'; readonly address: string }; readonly network: string;
  /** The authoring command for a NEW workflow of the owner's draft. */ readonly command: import('../domain/commands').Command;
  /** The collection whose fees it sends (`domain/collected-fees.ts`), kept in the identity of the workflow it starts. */ readonly collection?: string;
  /** A rebalance is two workflows: the exit, then the new position from what the exit delivered. */ readonly stage: { readonly step: 1 | 2; readonly of: 1 | 2 };
  /** Each step in words, in order. */ readonly steps: readonly { readonly EN: string; readonly PT: string }[];
  /** Figures for the owner's screen. `kind` ESTIMATE: computed from the pool or the oracle, not a quote; Simulate gives the executable one. */
  readonly figures: readonly { readonly label: { readonly EN: string; readonly PT: string }; readonly value: { readonly EN: string; readonly PT: string }; readonly kind: 'EXACT' | 'ESTIMATE' }[];
  /** Closed codes of what this workflow does not do (dust left, residual tokens, costs unknown until Simulate, a bridge). */ readonly limits: readonly string[]; readonly observedAt: string };

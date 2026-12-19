// SPDX-License-Identifier: AGPL-3.0-only
import { COPILOT_FEE_TIERS, COPILOT_LIMITS, COPILOT_LIQUIDITY_PROTOCOLS, COPILOT_MISSING_FIELDS, COPILOT_SYMBOL, COPILOT_V2_ROUTING, COPILOT_V1_PARTS, COPILOT_V2_NETWORKS, COPILOT_V2_RANGE_UNITS,
  CopilotIntentError, type CopilotAction, type CopilotAsset, type CopilotDeposit, type CopilotFeeTier, type CopilotMissingField, type CopilotNetwork,
  type CopilotRouting } from './copilot-intent';
import { parseAutomationDraft, AUTOMATION_DRAFT_SCHEMA, type AutomationDraft } from './copilot-automation';
import { COPILOT_LANGUAGES, type CopilotLanguage } from './copilot-messages';
import { GOAL_PREFERENCES, GOAL_USES, type GoalPreference, type GoalUse } from './intelligence/goal-vocabulary';

/**
 * BUILD-COPILOT-002: the versioned successor of CopilotIntentV1 for a bounded conversation. The model still only reports
 * what the user said. It may now point at an existing step, but only by kind and ordinal ("the swap", "the second
 * step", "it"), never by node id; Flofi resolves that against the canonical workflow. It may ask Flofi a read-only
 * question by topic; Flofi writes the answer from its own state. Actions are the V1 shapes. Nothing here can execute,
 * sign, quote, carry calldata or name a chain id, nonce, key or signature.
 */
export const COPILOT_INTENT_V2_VERSION = '2';
/** BUILD-BASE-001: TRANSFER steps (catalog-network transfers) can be referred to like every other step. */
export const COPILOT_STEP_KINDS = ['SWAP', 'BRIDGE', 'SUPPLY', 'BORROW', 'REPAY', 'WITHDRAW', 'LIQUIDITY', 'TRANSFER'] as const;
/** BUILD-FLOFI-PRODUCT-FIX-002 (P02): every position of the eight-step workflow limit, plus LAST. */
export const COPILOT_ORDINALS = ['FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH', 'SIXTH', 'SEVENTH', 'EIGHTH', 'LAST'] as const;
export const COPILOT_REUSE_FIELDS = ['network', 'asset', 'amount', 'destination', 'recipient', 'slippage'] as const;
export const COPILOT_QUESTION_TOPICS = ['WORKFLOW_OVERVIEW', 'STEP_COUNT', 'STEP_DETAIL', 'PROTOCOLS', 'NETWORKS', 'APPROVALS', 'EXECUTION_FLOW',
  'EXECUTION_BLOCKERS', 'MANIFEST', 'SIMULATION', 'FAILURE', 'PROPOSAL', 'REVIEW_FINDINGS', 'CAPABILITIES', 'MARKET_DATA', 'OTHER',
  // BUILD-FLOFI-UNIFIED-COPILOT-001: a DeFi concept ("o que é colateral?"), how FloFi's automations behave ("e se eu não tiver saldo?"), and how to
  // use or configure FloFi itself ("como conecto minha Phantom?"). FloFi answers each from its own copy; the model only classifies.
  'CONCEPT', 'AUTOMATIONS', 'PLATFORM'] as const;
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: managing the user's SAVED automations. The model only names the operation; which automation, its current
 * state and any new schedule are read by FloFi (the owner's own records and the user's words). LIST/STATUS/EXPLAIN/WHY_NOT_RUN are reads;
 * PAUSE/RESUME/ARCHIVE/RESCHEDULE are only PREPARED here — each changes nothing until the owner confirms it through FloFi's authorized action.
 */
export const COPILOT_AUTOMATION_OPERATIONS = ['LIST', 'STATUS', 'EXPLAIN', 'WHY_NOT_RUN', 'PAUSE', 'RESUME', 'ARCHIVE', 'RESCHEDULE'] as const;
export type CopilotAutomationOperation = (typeof COPILOT_AUTOMATION_OPERATIONS)[number];
export const COPILOT_V2_MISSING_FIELDS = [...COPILOT_MISSING_FIELDS, 'inputAsset', 'outputAsset', 'target'] as const;
/**
 * Managing the owner's existing liquidity positions (BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: per-position workflow actions the owner asks for, each
 * prepared for Review). LIST and INSPECT are reads FloFi answers from its own verified facts. COLLECT collects owed tokens and fees only; DECREASE
 * removes a share of the liquidity; EXIT removes all of it (an Orca exit also closes the position); CLOSE is an exit that also closes (burns) the
 * position, or closes an emptied one. The model never names which position: FloFi selects it from the connected wallets' verified positions.
 */
export const COPILOT_POSITION_OPERATIONS = ['LIST', 'INSPECT', 'COLLECT', 'DECREASE', 'EXIT', 'CLOSE'] as const;
export type CopilotPositionOperation = (typeof COPILOT_POSITION_OPERATIONS)[number];
export const COPILOT_V2_LIMITS = Object.freeze({ ...COPILOT_LIMITS, maxDeposits: 2, maxReuseFields: COPILOT_REUSE_FIELDS.length,
  maxTranscriptMessages: 16, maxUserTurns: 8, maxSegmentUserTurns: 6, maxClarifications: 3, maxReferents: 4, maxRequestCharacters: 12_000,
  /** BUILD-FLOFI-INTELLIGENCE-001: a model-written explanation (QUESTION/GOAL `answer`), shown only when grounded (`intelligence/grounding.ts`). */
  maxAnswerLength: 900 });

/** Prefixes of the transcript entries Flofi writes; a replayed answer is keyed by the user turns after the last non-question entry. */
export const COPILOT_TRANSCRIPT = Object.freeze({ proposed: 'Flofi proposed: ', asked: 'Flofi asked: ', declined: 'Flofi declined: ',
  /** BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: a journey step the agent started at the user's request (the surface ran it). */ started: 'Flofi started: ' });

export type CopilotStepKind = (typeof COPILOT_STEP_KINDS)[number];
export type CopilotOrdinal = (typeof COPILOT_ORDINALS)[number];
/** The zero-based index each counted ordinal names (LAST is resolved against the list it picks from). */
export const COPILOT_ORDINAL_INDEX: Readonly<Record<Exclude<CopilotOrdinal, 'LAST'>, number>> = Object.freeze({ FIRST: 0, SECOND: 1, THIRD: 2, FOURTH: 3, FIFTH: 4,
  SIXTH: 5, SEVENTH: 6, EIGHTH: 7 });
export type CopilotReuseField = (typeof COPILOT_REUSE_FIELDS)[number];
export type CopilotQuestionTopic = (typeof COPILOT_QUESTION_TOPICS)[number];
export type CopilotV2MissingField = (typeof COPILOT_V2_MISSING_FIELDS)[number];
/** Both null: "it", "this", "that" — the most recent referent. */
export type CopilotTarget = { readonly step: CopilotStepKind | null; readonly ordinal: CopilotOrdinal | null };
/** Only the fields the user asked to change are set; everything else stays as the target has it. */
export type CopilotChanges = {
  readonly amount: string | null; readonly slippageBps: string | null; readonly network: CopilotNetwork | null; readonly destinationNetwork: CopilotNetwork | null;
  readonly inputAsset: CopilotAsset | null; readonly outputAsset: CopilotAsset | null; readonly recipient: string | null; readonly routing: CopilotRouting | null;
  readonly deposits: readonly CopilotDeposit[]; readonly rangeUnit: (typeof COPILOT_V2_RANGE_UNITS)[number] | null; readonly lower: string | null; readonly upper: string | null;
  /** BUILD-BASE-001: a new catalog-pool fee tier; absent when the model's shape omits it. */ readonly feeTier?: CopilotFeeTier | null;
};
export type CopilotReuse = { readonly from: CopilotTarget; readonly fields: readonly CopilotReuseField[] };
/**
 * BUILD-FLOFI-INTELLIGENCE-001 (goal-to-workflow): an outcome the user described without naming every step ("I have USDC on Base and want SOL on
 * Solana", "supply my USDC on Aave"). Every value is what the user said (null when unstated); FloFi plans the steps from its registries
 * (`intelligence/goal-planner.ts`), grounds each value in the user's words and authors each step through the exact grammar.
 */
export type CopilotGoal = {
  readonly source: { readonly network: CopilotNetwork | null; readonly asset: CopilotAsset | null; readonly amount: string | null };
  readonly target: { readonly network: CopilotNetwork | null; readonly asset: CopilotAsset | null; readonly use: GoalUse };
  readonly preference: GoalPreference | null;
  /** The most a later, funded step of another asset may spend, only when the user stated it. */ readonly cap: string | null;
  /** An address the user typed for the goal's final step (a supply's beneficiary, a bridge's recipient); absent in older answers. */ readonly recipient?: string | null;
  /** User-stated position parameters; retained while FloFi plans its conversion and funding steps. */
  readonly liquidity?: Extract<CopilotAction, { type: 'LIQUIDITY' }> | null;
};
/**
 * Which of the owner's positions the user described, in their own words only: "the second one" (an ordinal), "my WETH/USDC position" (the pair's
 * symbols). Never an id, a mint, a token id or an address: FloFi resolves the position against its own verified facts.
 */
export type CopilotPositionSelect = { readonly ordinal: CopilotOrdinal | null; readonly assets: readonly string[] };
/** "Remove 50% of my liquidity", "exit my position": FloFi selects the position from the connected wallets' verified positions. */
export type CopilotPositionRequest = { readonly operation: CopilotPositionOperation; readonly protocol: (typeof COPILOT_LIQUIDITY_PROTOCOLS)[number] | null;
  readonly network: CopilotNetwork | null;
  /** DECREASE only: the percentage the user wrote; null for every other operation. */ readonly percent: string | null;
  /** Absent in recorded (older) answers. */ readonly select?: CopilotPositionSelect | null };
type Common = { readonly version: '2'; readonly language: CopilotLanguage };
export type CopilotIntentV2 = Common & (
  | { readonly kind: 'AUTOMATION'; readonly draft: AutomationDraft }
  /**
   * `draft` (BUILD-FLOFI-PRODUCT-FIX-004, agent only): the person asked FloFi to lay the steps out now and set the missing amounts themselves. The steps
   * whose amount is not known become editable Canvas cards instead of questions; it never supplies an amount and authorizes nothing.
   */
  | { readonly kind: 'ACTION'; readonly action: CopilotAction; readonly reuse: CopilotReuse | null; readonly draft?: true }
  | { readonly kind: 'COMPOSITION'; readonly actions: readonly CopilotAction[]; readonly draft?: true }
  | { readonly kind: 'EDIT'; readonly target: CopilotTarget; readonly changes: CopilotChanges }
  | { readonly kind: 'REPEAT'; readonly target: CopilotTarget; readonly changes: CopilotChanges }
  | { readonly kind: 'REMOVE'; readonly target: CopilotTarget }
  | { readonly kind: 'INSERT'; readonly position: 'BEFORE' | 'AFTER'; readonly anchor: CopilotTarget; readonly action: CopilotAction }
  | { readonly kind: 'QUESTION'; readonly topic: CopilotQuestionTopic; readonly target: CopilotTarget | null;
      /** BUILD-FLOFI-INTELLIGENCE-001: the model's explanation from FloFi's tool facts (absent in older answers); shown only when grounded. */ readonly answer?: string | null }
  | { readonly kind: 'GOAL'; readonly goal: CopilotGoal; readonly answer?: string | null }
  | ({ readonly kind: 'POSITION' } & CopilotPositionRequest)
  | { readonly kind: 'AUTOMATION_MANAGE'; readonly operation: CopilotAutomationOperation }
  | { readonly kind: 'CLARIFICATION_REQUIRED'; readonly missing: readonly CopilotV2MissingField[]; readonly question: string; readonly options: readonly string[] }
  | { readonly kind: 'UNSUPPORTED'; readonly reason: string });

const { exact, list, oneOf, nullableOneOf, text, amount, bps, transferAddress, parseActionV2: parseAction, signedDecimal, percentBound, depositAmount, fail, symbol } = COPILOT_V1_PARTS;
const CHANGE_KEYS = ['amount', 'slippageBps', 'network', 'destinationNetwork', 'inputAsset', 'outputAsset', 'recipient', 'routing', 'deposits', 'rangeUnit',
  'lower', 'upper'] as const;

function parseTarget(value: unknown): CopilotTarget {
  const v = exact(value, ['step', 'ordinal']);
  return { step: nullableOneOf(COPILOT_STEP_KINDS, v.step), ordinal: nullableOneOf(COPILOT_ORDINALS, v.ordinal) };
}
function parseChanges(value: unknown, requireOne: boolean): CopilotChanges {
  const withTier = !!value && typeof value === 'object' && Object.hasOwn(value, 'feeTier');
  const v = exact(value, withTier ? [...CHANGE_KEYS, 'feeTier'] : CHANGE_KEYS);
  const deposits = list(v.deposits, COPILOT_V2_LIMITS.maxDeposits).map(item => {
    const d = exact(item, ['asset', 'maxAmount']);
    return { asset: symbol(d.asset) ?? fail(), maxAmount: depositAmount(d.maxAmount) };
  });
  const changes: CopilotChanges = { amount: amount(v.amount), slippageBps: bps(v.slippageBps), network: nullableOneOf(COPILOT_V2_NETWORKS, v.network),
    destinationNetwork: nullableOneOf(COPILOT_V2_NETWORKS, v.destinationNetwork), inputAsset: symbol(v.inputAsset),
    outputAsset: symbol(v.outputAsset), recipient: transferAddress(v.recipient), routing: nullableOneOf(COPILOT_V2_ROUTING, v.routing), deposits,
    rangeUnit: nullableOneOf(COPILOT_V2_RANGE_UNITS, v.rangeUnit), lower: v.rangeUnit === 'PERCENT' ? percentBound(v.lower) : signedDecimal(v.lower),
    upper: v.rangeUnit === 'PERCENT' ? percentBound(v.upper) : signedDecimal(v.upper),
    ...withTier ? { feeTier: nullableOneOf(COPILOT_FEE_TIERS, v.feeTier) } : {} };
  // A range is one change: unit and both bounds together (the full range has none), or none of them.
  const range = [changes.rangeUnit, changes.lower, changes.upper].filter(item => item !== null).length;
  // A percentage range is the unit and the percent (in `upper`) only.
  if (changes.rangeUnit === 'FULL' ? range !== 1 : changes.rangeUnit === 'PERCENT' ? range !== 2 || changes.lower !== null : range !== 0 && range !== 3) return fail();
  if (requireOne && !CHANGE_KEYS.some(key => key === 'deposits' ? deposits.length > 0 : changes[key] !== null) && !changes.feeTier) return fail();
  return changes;
}
/** A position the user described by ordinal or pair: symbols only (a token id, mint or address never fits `COPILOT_SYMBOL`), at most the pair's two. */
function parseSelect(value: unknown): CopilotPositionSelect | null {
  if (value === null) return null;
  const v = exact(value, ['ordinal', 'assets']);
  const assets = list(v.assets, 2).map(item => typeof item === 'string' && COPILOT_SYMBOL.test(item) && item.toUpperCase() !== 'OTHER' ? item : fail());
  if (new Set(assets.map(asset => asset.toUpperCase())).size !== assets.length) return fail();
  return { ordinal: nullableOneOf(COPILOT_ORDINALS, v.ordinal), assets };
}
/** An optional model explanation: absent, null, or bounded safe text (grounding is checked where the facts are known). */
const answerOf = (value: unknown): string | null => value === undefined || value === null ? null : text(value, COPILOT_V2_LIMITS.maxAnswerLength);
function parseGoal(value: unknown): CopilotGoal {
  const withRecipient = !!value && typeof value === 'object' && Object.hasOwn(value, 'recipient');
  const withLiquidity = !!value && typeof value === 'object' && Object.hasOwn(value, 'liquidity');
  const v = exact(value, ['source', 'target', 'preference', 'cap', ...withRecipient ? ['recipient'] : [], ...withLiquidity ? ['liquidity'] : []]);
  const source = exact(v.source, ['network', 'asset', 'amount']), target = exact(v.target, ['network', 'asset', 'use']);
  const liquidity = withLiquidity && v.liquidity !== null ? parseAction(v.liquidity) : null;
  if (liquidity && liquidity.type !== 'LIQUIDITY') return fail();
  return { source: { network: nullableOneOf(COPILOT_V2_NETWORKS, source.network), asset: symbol(source.asset), amount: amount(source.amount) },
    target: { network: nullableOneOf(COPILOT_V2_NETWORKS, target.network), asset: symbol(target.asset), use: oneOf(GOAL_USES, target.use) },
    preference: nullableOneOf(GOAL_PREFERENCES, v.preference), cap: amount(v.cap), ...withRecipient ? { recipient: transferAddress(v.recipient) } : {},
    ...withLiquidity ? { liquidity: liquidity as Exclude<CopilotGoal['liquidity'], undefined> } : {} };
}
const common = (v: Record<string, unknown>): Common => {
  oneOf([COPILOT_INTENT_V2_VERSION], v.version);
  return { version: '2', language: oneOf(COPILOT_LANGUAGES, v.language) };
};

/** The optional `draft` flag: present only as exactly `true` (the interpreter's recorded answers never carry it). */
const draftKey = (value: unknown): readonly string[] => {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'draft')) return [];
  return (value as { draft?: unknown }).draft === true ? ['draft'] : fail();
};

/** Strict validation of one V2 intent. Throws `CopilotIntentError` with a closed code; never repairs or guesses. */
export function parseCopilotIntentV2(value: unknown): CopilotIntentV2 {
  const kind = value && typeof value === 'object' ? (value as Record<string, unknown>).kind : undefined;
  const keys = (rest: readonly string[]) => exact(value, ['version', 'language', 'kind', ...rest]);
  switch (kind) {
    case 'AUTOMATION': { const v = keys(['draft']); return { ...common(v), kind, draft: parseAutomationDraft(v.draft) }; }
    case 'ACTION': {
      const v = keys(['action', 'reuse', ...draftKey(value)]);
      let reuse: CopilotReuse | null = null;
      if (v.reuse !== null) {
        const r = exact(v.reuse, ['from', 'fields']);
        const fields = list(r.fields, COPILOT_V2_LIMITS.maxReuseFields).map(item => oneOf(COPILOT_REUSE_FIELDS, item));
        if (!fields.length || new Set(fields).size !== fields.length) return fail();
        reuse = { from: parseTarget(r.from), fields };
      }
      return { ...common(v), kind, action: parseAction(v.action), reuse, ...v.draft === true ? { draft: true as const } : {} };
    }
    case 'COMPOSITION': {
      const v = keys(['actions', ...draftKey(value)]);
      // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: sends only (a payment to several recipients, one Batch Payment) may name up to its 8 recipients.
      const sendsOnly = Array.isArray(v.actions) && v.actions.every(a => a && typeof a === 'object' && (a as { type?: unknown }).type === 'TRANSFER');
      const limit = sendsOnly ? COPILOT_LIMITS.maxPaymentActions : COPILOT_LIMITS.maxActions;
      if (Array.isArray(v.actions) && v.actions.length > limit) return fail('COPILOT_TOO_MANY_ACTIONS');
      const actions = list(v.actions, limit).map(parseAction);
      if (actions.length < 2) return fail();
      return { ...common(v), kind, actions, ...v.draft === true ? { draft: true as const } : {} };
    }
    case 'EDIT': case 'REPEAT': {
      const v = keys(['target', 'changes']);
      return { ...common(v), kind, target: parseTarget(v.target), changes: parseChanges(v.changes, kind === 'EDIT') };
    }
    case 'REMOVE': { const v = keys(['target']); return { ...common(v), kind, target: parseTarget(v.target) }; }
    case 'INSERT': {
      const v = keys(['position', 'anchor', 'action']);
      return { ...common(v), kind, position: oneOf(['BEFORE', 'AFTER'] as const, v.position), anchor: parseTarget(v.anchor), action: parseAction(v.action) };
    }
    case 'QUESTION': {
      const answered = !!value && typeof value === 'object' && Object.hasOwn(value, 'answer');
      const v = keys(answered ? ['topic', 'target', 'answer'] : ['topic', 'target']);
      return { ...common(v), kind, topic: oneOf(COPILOT_QUESTION_TOPICS, v.topic), target: v.target === null ? null : parseTarget(v.target),
        ...answered ? { answer: answerOf(v.answer) } : {} };
    }
    case 'GOAL': {
      const answered = !!value && typeof value === 'object' && Object.hasOwn(value, 'answer');
      const v = keys(answered ? ['goal', 'answer'] : ['goal']);
      return { ...common(v), kind, goal: parseGoal(v.goal), ...answered ? { answer: answerOf(v.answer) } : {} };
    }
    case 'POSITION': {
      const selected = !!value && typeof value === 'object' && Object.hasOwn(value, 'select');
      const v = keys(selected ? ['operation', 'protocol', 'network', 'percent', 'select'] : ['operation', 'protocol', 'network', 'percent']);
      const operation = oneOf(COPILOT_POSITION_OPERATIONS, v.operation), percent = amount(v.percent);
      // A percentage belongs to a partial removal only: a collection, an exit or a read never carries one.
      if (percent !== null && operation !== 'DECREASE') return fail();
      return { ...common(v), kind, operation, protocol: nullableOneOf(COPILOT_LIQUIDITY_PROTOCOLS, v.protocol), network: nullableOneOf(COPILOT_V2_NETWORKS, v.network), percent,
        ...selected ? { select: parseSelect(v.select) } : {} };
    }
    case 'AUTOMATION_MANAGE': { const v = keys(['operation']); return { ...common(v), kind, operation: oneOf(COPILOT_AUTOMATION_OPERATIONS, v.operation) }; }
    case 'CLARIFICATION_REQUIRED': {
      const v = keys(['missing', 'question', 'options']);
      const missing = list(v.missing, COPILOT_V2_MISSING_FIELDS.length).map(item => oneOf(COPILOT_V2_MISSING_FIELDS, item));
      if (new Set(missing).size !== missing.length) return fail();
      return { ...common(v), kind, missing, question: text(v.question, COPILOT_LIMITS.maxQuestionLength),
        options: list(v.options, COPILOT_LIMITS.maxOptions).map(option => text(option, COPILOT_LIMITS.maxOptionLength)) };
    }
    case 'UNSUPPORTED': { const v = keys(['reason']); return { ...common(v), kind, reason: text(v.reason, COPILOT_LIMITS.maxReasonLength) }; }
    default: return fail();
  }
}
/** The structured-output root: `{ "intent": … }`. */
export function parseCopilotOutputV2(value: unknown): CopilotIntentV2 {
  return parseCopilotIntentV2(exact(value, ['intent']).intent);
}
export const isCopilotIntentError = (cause: unknown): cause is CopilotIntentError => cause instanceof CopilotIntentError;
/** Missing fields that V1 conversion understands; `target` is answered by Flofi's own step question. */
export const v1MissingFields = (missing: readonly CopilotV2MissingField[]): CopilotMissingField[] =>
  missing.filter((field): field is CopilotMissingField => field !== 'target');

// Strict structured-output schema. Only conservative keywords; lengths, patterns, counts and the range rule are enforced above.
const { string, nullableString, constant, choice, nullableChoice, object, actionsV2: actionSchemas, symbolText, networkV2Text } = COPILOT_V1_PARTS.schema;
const AMOUNT_TEXT = 'Exactly the number the user wrote in the current request, digits with "." as decimal separator; null if not stated.';
const TARGET = object({
  step: nullableChoice(COPILOT_STEP_KINDS, 'The kind of step the user referred to ("the swap", "a bridge", "o supply"); null if none was named.'),
  ordinal: nullableChoice(COPILOT_ORDINALS, 'The position the user named ("the second step", "o último passo"); null if none. Both null means "it/this/that".'),
});
const CHANGES = object({
  amount: nullableString(AMOUNT_TEXT),
  slippageBps: nullableString('New maximum slippage in basis points only if the user stated it (0.5% = "50"); null otherwise.'),
  network: nullableChoice(COPILOT_V2_NETWORKS, 'New network (for a bridge: new source) only if the user named it; null otherwise. ' + networkV2Text),
  destinationNetwork: nullableChoice(COPILOT_V2_NETWORKS, 'New bridge destination only if the user named it; null otherwise.'),
  inputAsset: nullableString('New input token only if the user named it; null otherwise. ' + symbolText),
  outputAsset: nullableString('New output token only if the user named it; null otherwise. ' + symbolText),
  recipient: nullableString('A new recipient or beneficiary address (EVM 0x or case-sensitive Solana base58) only if the user typed it exactly; null otherwise.'),
  routing: nullableChoice(COPILOT_V2_ROUTING, 'New bridge provider preference only if the user named a provider or automatic routing; null otherwise.'),
  deposits: { type: 'array', description: 'New liquidity maximum for each token the user named (at most 2); empty if unchanged.',
    items: object({ asset: string(symbolText), maxAmount: string(AMOUNT_TEXT) }) },
  rangeUnit: nullableChoice(COPILOT_V2_RANGE_UNITS, 'PRICE or TICK (with both bounds), FULL (no bounds) or PERCENT (the percent in upper, lower null) for a new liquidity range; null if unchanged.'),
  lower: nullableString('New lower range bound exactly as written; null if unchanged.'), upper: nullableString('New upper range bound exactly as written; null if unchanged.'),
  feeTier: nullableChoice(COPILOT_FEE_TIERS, 'New catalog-pool fee tier in percent only if the user named it; null otherwise.'),
});
const head = (kind: string) => ({ version: constant(COPILOT_INTENT_V2_VERSION),
  language: choice(COPILOT_LANGUAGES, 'Language of the latest user message: PT for Portuguese (also mixed Portuguese and English), EN otherwise.'), kind: constant(kind) });
const ACTION = { anyOf: actionSchemas };
const ANSWER = nullableString('Optional: a short explanation in the user\'s language written ONLY from facts FloFi\'s tools returned in this turn and the user\'s own words. ' +
  'No amount, fee, price, rate or status that a tool did not return; never claim anything was done. Null when no tool facts support one.');
const GOAL_NETWORK = (role: string) => nullableChoice(COPILOT_V2_NETWORKS, `${role} only if the user named it; null otherwise. ` + networkV2Text);
const GOAL = object({
  source: object({ network: GOAL_NETWORK('The network the user holds the asset on'), asset: nullableString('The asset the user holds or wants to spend. ' + symbolText),
    amount: nullableString(AMOUNT_TEXT) }),
  target: object({ network: GOAL_NETWORK('The network the user wants to end up on'), asset: nullableString('The asset the user wants to end up with, only if named. ' + symbolText),
    use: choice(GOAL_USES, 'HOLD: just have the asset there. SUPPLY: supply it on Aave. LIQUIDITY: provide liquidity with it.') }),
  preference: nullableChoice(GOAL_PREFERENCES, 'Only if the user asked for the cheapest/minimal cost, the fastest, or a certified route; null otherwise.'),
  cap: nullableString('Only when FloFi asked how much a later step may use and the user answered: exactly that number; null otherwise.'),
  recipient: nullableString('An address (EVM 0x or case-sensitive Solana base58) the user typed exactly, for whom the outcome is (beneficiary or recipient); null otherwise.'),
  liquidity: { anyOf: [actionSchemas.find(schema => (schema as { properties?: { type?: { enum?: string[] } } }).properties?.type?.enum?.includes('LIQUIDITY'))!, { type: 'null' }],
    description: 'For a LIQUIDITY goal: the position parameters the user stated, retaining deposits, range and fee tier while FloFi plans the preceding swap or bridge. Null for other goals.' },
});
export const COPILOT_OUTPUT_SCHEMA_V2 = Object.freeze(object({ intent: { anyOf: [
  object({ ...head('AUTOMATION'), draft: AUTOMATION_DRAFT_SCHEMA }),
  object({ ...head('ACTION'), action: ACTION, reuse: { anyOf: [object({ from: TARGET, fields: { type: 'array', items: choice(COPILOT_REUSE_FIELDS,
    'A value the user explicitly asked to reuse from an earlier step ("the same network", "a mesma rede").') } }), { type: 'null' }],
    description: 'Only when the user said "same …" about an earlier step; null otherwise.' } }),
  object({ ...head('COMPOSITION'), actions: { type: 'array', description: 'Two to eight dependent steps in order, every step the user asked for; or two to eight TRANSFER actions when the user ' +
    'pays several recipients (each with its own recipient and amount exactly as written; FloFi makes them one Batch Payment).', items: ACTION } }),
  object({ ...head('EDIT'), target: TARGET, changes: CHANGES }),
  object({ ...head('REPEAT'), target: TARGET, changes: CHANGES }),
  object({ ...head('REMOVE'), target: TARGET }),
  object({ ...head('INSERT'), position: choice(['BEFORE', 'AFTER'], 'Where the new step goes relative to the anchor.'), anchor: TARGET, action: ACTION }),
  object({ ...head('POSITION'), operation: choice(COPILOT_POSITION_OPERATIONS, 'The user\'s EXISTING liquidity positions: LIST to show them (also "which are in range?"), ' +
    'INSPECT one position\'s details or what it can collect, COLLECT only its fees and owed tokens (liquidity unchanged), DECREASE part of its liquidity, EXIT to remove all of it, ' +
    'CLOSE when the user explicitly asks to close (burn) the position.'),
    protocol: nullableChoice(COPILOT_LIQUIDITY_PROTOCOLS, 'The pool protocol only if the user named it; null otherwise.'),
    network: nullableChoice(COPILOT_V2_NETWORKS, 'The network only if the user named it; null otherwise.'),
    percent: nullableString('For DECREASE only: the percentage to remove exactly as written ("50" for 50%, "50" for half); null if not stated, and always null for every other operation.'),
    select: { anyOf: [object({ ordinal: nullableChoice(COPILOT_ORDINALS, 'Only if the user picked a position by order ("the first one", "a segunda", "o último"); null otherwise.'),
      assets: { type: 'array', description: 'The pair\'s token symbols only if the user named them ("my WETH/USDC position"); empty otherwise. Never an id, mint or address.',
        items: string('Token symbol.') } }), { type: 'null' }],
    description: 'Which position the user described, by order or pair; null when they did not. FloFi selects the position itself.' } }),
  object({ ...head('QUESTION'), topic: choice(COPILOT_QUESTION_TOPICS, 'What the read-only question is about.'),
    target: { anyOf: [TARGET, { type: 'null' }], description: 'The step the question is about, if any.' }, answer: ANSWER }),
  object({ ...head('GOAL'), goal: GOAL, answer: ANSWER }),
  object({ ...head('AUTOMATION_MANAGE'), operation: choice(COPILOT_AUTOMATION_OPERATIONS, 'What the user wants to do with automations they ALREADY saved: LIST them ' +
    '("quais automações eu tenho?"), STATUS or EXPLAIN one, WHY_NOT_RUN ("por que não rodou?"), PAUSE, RESUME, ARCHIVE (delete/cancel), or RESCHEDULE ("muda para sexta"). ' +
    'FloFi reads which automation and the new schedule from the user\'s own words and records; never put them here.') }),
  object({ ...head('CLARIFICATION_REQUIRED'), missing: { type: 'array', items: choice(COPILOT_V2_MISSING_FIELDS, 'Missing field.') },
    question: string('One short question in the user\'s language.'), options: { type: 'array', description: 'Up to 4 short answer options.', items: string('Option.') } }),
  object({ ...head('UNSUPPORTED'), reason: string('One short sentence in the user\'s language.') }),
] } }));

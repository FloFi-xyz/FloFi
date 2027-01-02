// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what each tool of a chat surface answers a model with, beside its row (`tool-catalogue.ts`). One entry for every tool WEB, TELEGRAM or WHATSAPP offers: `done`
 * is the answer of a call that was served and `refused` of one that was not. Every field is declared and nothing else is allowed, so a field somebody adds to a handler is either declared here,
 * where its privacy is decided, or a test failure (the handlers' own suites, `tool-outputs.test.ts` and `tool-outputs-evaluation.test.ts`).
 *
 * What is private is held back at run time too. A tool whose row says STATUS or CONTEXT speaks of the person's own account: an answer with anything undeclared in it is not sent (`answerForModel`),
 * and the context card, which goes with every request, takes its declared fields alone (`declaredCard`). A public answer that does not match is a defect for a test to find, never a reason to leave
 * the person without one.
 *
 * Plain JSON Schema, as the inputs of these tools are. None of it is sent to a provider. Pure: no I/O.
 */
import type { CopilotContextCard } from '../domain/intelligence/operational-state';
import { ONCHAIN_WINDOWS } from '../domain/onchain-market';
import { compileSchema } from '../engine/strategy-spec';
import { toolEntry } from './tool-catalogue.ts';
import { NEXT } from './tool-recovery.ts';

// ── Words ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Schema = { readonly type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null'; readonly anyOf?: readonly Schema[]; readonly items?: Schema; readonly properties?: Fields; readonly required?: readonly string[];
  readonly additionalProperties?: Schema | false; readonly const?: string | boolean | number; readonly enum?: readonly string[]; readonly pattern?: string };
type Fields = Readonly<Record<string, Schema>>;
const optional = new WeakSet<Schema>();
/** A field that may be missing. */
const opt = (schema: Schema): Schema => { const own = { ...schema }; optional.add(own); return own; };
const shape = (properties: Fields): Schema => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties).filter(key => !optional.has(properties[key]!)) });
const either = (...anyOf: readonly Schema[]): Schema => ({ anyOf }), maybe = (schema: Schema): Schema => either(schema, { type: 'null' }), list = (items: Schema): Schema => ({ type: 'array', items });
const one = (...values: readonly string[]): Schema => ({ type: 'string', enum: values }), only = (value: string | boolean | number): Schema => ({ type: typeof value === 'number' ? 'integer' : typeof value as 'string' | 'boolean', const: value });
const text: Schema = { type: 'string' }, flag: Schema = { type: 'boolean' }, number: Schema = { type: 'number' }, whole: Schema = { type: 'integer' }, texts = list(text), figure = maybe(number), said = maybe(text);
const YES = only(true), NO = only(false), CODE: Schema = { type: 'string', pattern: '^[A-Z][A-Z0-9_]{2,80}$' }, DECIMAL: Schema = { type: 'string', pattern: '^-?[0-9]+(?:\\.[0-9]+)?$' };

type ToolAnswer = { readonly done: Schema; readonly refused: Schema };
/**
 * `more`: what else the tool says of a call it did not serve, beside its closed code. FloFi's loop refuses with the code alone (no room, no time, not a tool of this turn). `field` and `detail` name an argument that does not
 * fit and what it takes, and `next` is one of FloFi's fixed sentences (`tool-recovery.ts`), whichever the tool.
 */
const answer = (done: Schema, more: Fields = {}): ToolAnswer => Object.freeze({ done, refused: shape({ ok: NO, code: CODE, field: opt(text), detail: opt(text), next: opt(one(...Object.values(NEXT))), ...more }) });

// ── What FloFi does itself ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** All a model ever hears of these: FloFi has the request, or what is wrong with the call. Never what came of it. */
const HANDED: ToolAnswer = answer(shape({ ok: YES, status: only('HANDED_TO_FLOFI'), done: NO, hint: opt(text) }), { field: opt(text), detail: opt(text), hint: opt(text) });

// ── The context card ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Every field of a part of the card, by its type: one that is added there is a type error here until somebody decides whether a model may read it. */
type Declared<Part, Hidden extends keyof Part = never> = Readonly<Record<Exclude<keyof Part, Hidden>, Schema>>;
type Card = CopilotContextCard; type Simulation = NonNullable<Card['simulation']>;
const CARD = {
  version: only(1), revision: whole, pending: maybe(shape({ summary: text } satisfies Declared<NonNullable<Card['pending']>>)),
  steps: list(shape({ index: whole, kind: text, network: said, summary: text } satisfies Declared<Card['steps'][number]>)),
  request: shape({ open: flag, kind: said, operations: texts, missing: texts, fields: list(shape({ step: whole, field: text, value: said, status: one('VALIDATED', 'CARRIED', 'CORRECTED', 'MISSING'),
    verification: one('VERIFIED', 'AWAITING_VERIFICATION', 'NOT_APPLICABLE') } satisfies Declared<Card['request']['fields'][number]>)) } satisfies Declared<Card['request']>),
  // `lending`, the positions of the connected wallet, is FloFi's own to show: the card for a model is built without it (`copilot-conversation.ts`), and one that has it loses it here.
  wallet: shape({ evm: shape({ connected: flag, network: said } satisfies Declared<Card['wallet']['evm']>), solana: shape({ connected: flag } satisfies Declared<Card['wallet']['solana'], 'lending'>) } satisfies Declared<Card['wallet']>),
  simulation: opt(shape({ status: text, revision: whole, expiresAt: said, steps: list(shape({ step: whole, action: text, input: text, output: said, minimum: said } satisfies Declared<Simulation['steps'][number]>)),
    costs: list(shape({ label: text, value: text } satisfies Declared<Simulation['costs'][number]>)), platformFee: shape({ rate: text, amounts: texts, recorded: said, charged: flag } satisfies Declared<Simulation['platformFee']>) } satisfies Declared<Simulation>)),
} satisfies Declared<Card>;
const CONTEXT_CARD = shape(CARD);

// ── Routes, assets and plans ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const ROUTE = shape({ provider: text, bridge: text, status: text, executable: flag, recommended: flag, expectedOutput: said, guaranteedOutput: said, estimatedDurationSeconds: figure, reason: said,
  fees: list(shape({ label: text, amount: said, symbol: text, includedInAmount: flag })) });
const COMPARED = { comparison: one('PROVISIONAL', 'COMPARED'), notCompared: texts }, OBSERVED = { provenance: text, observedAt: text, freshness: text };
const CAPABILITY = shape({ action: text, supportedByCode: shape({ simulate: flag, review: flag, execute: flag, demonstratedEvidence: text }), limitations: texts, certifiedRoutes: opt(list(shape({ destination: text, asset: text }))),
  requiredParameters: opt(texts), deployment: opt(text), assets: opt(either(shape({ source: only('OFFICIAL_CATALOG'), loaded: flag, examples: texts }), shape({ source: only('REGISTRY'), symbols: texts }))) });
const ALTERNATIVES = list(shape({ code: text, network: said }));
const LENDING_MARKET = shape({ protocol: text, market: text, marketId: text, product: text, rank: figure, eligible: flag, reasons: texts, baseAprPercent: figure, derivedApyPercent: figure, incentivesAprPercent: figure, incentives: text,
  utilizationPercent: figure, availableLiquidity: said, collateralEligible: flag, maxLtvPercent: figure, liquidationThresholdPercent: figure, slot: figure, observedAt: said, ageSeconds: figure, provenance: text });

// ── Market data ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const READ = { ok: YES, readOnly: YES }, SOURCE = shape({ provider: text, api: text, dataset: text, url: text }), WINDOWS = shape(Object.fromEntries(ONCHAIN_WINDOWS.map(window => [window, figure])));
/** A token by its network and exact contract or mint, without `strategyAsset`: a token's identity for a workflow comes from the market memory or the person. */
const TOKEN = { network: opt(text), chain: text, mint: opt(text), address: opt(text), symbol: said, name: said, decimals: figure, tokenProgram: opt(one('SPL Token', 'Token-2022')), jupiterSwap: opt(one('SUPPORTED', 'UNSUPPORTED_TOKEN_PROGRAM')), /** Of a token listed on Robinhood Chain: its official registry has this contract. */ official: opt(flag) };
const SIDE = one('base', 'quote'), BUYS = shape({ buys: figure, sells: figure });
const POOL = { address: text, name: said, dex: maybe(shape({ id: text, name: said })), baseToken: maybe(shape(TOKEN)), quoteToken: maybe(shape(TOKEN)), baseTokenPriceUsd: figure, quoteTokenPriceUsd: figure, liquidityUsd: figure, fdvUsd: figure,
  marketCapUsd: figure, priceChangePercentage: WINDOWS, volumeUsd: WINDOWS, transactions24h: maybe(shape({ buys: figure, sells: figure, buyers: figure, sellers: figure })), createdAt: said, ageHours: opt(figure), sources: opt(texts), uncheckedCriteria: opt(texts) };
const RANGE = opt(shape({ min: opt(number), max: opt(number), window: opt(text) }));
/** The filters and the order as the call named them. */
const ASKED = shape({ pages: whole, limit: whole, query: opt(text), sort: opt(shape({ by: text, direction: opt(text), window: opt(text) })),
  criteria: opt(shape({ liquidityUsd: RANGE, fdvUsd: RANGE, marketCapUsd: RANGE, volumeUsd: RANGE, priceChangePercentage: RANGE, poolAgeHours: RANGE, keepUnstated: opt(flag) })) });
const DISCOVERY = shape({ ...READ, mode: one('trending', 'new', 'search', 'screen'), outcome: one('OK', 'EMPTY'), network: opt(text), chain: text, request: ASKED, pools: list(shape(POOL)),
  tokens: list(shape({ ...TOKEN, pools: list(shape({ address: text, role: SIDE })) })),
  coverage: shape({ kind: one('PROVIDER_FILTERED', 'LOCAL_SAMPLE', 'UNFILTERED_LIST'), comprehensive: flag, appliedLocally: texts, providerFiltering: text, morePages: flag, meaning: text }),
  counts: shape({ scanned: whole, matched: whole, returned: whole, excludedByCriteria: whole, excludedForUnstated: whole }),
  sources: list(shape({ source: text, page: whole, outcome: text, reason: said, status: figure, retrievedAt: said, stale: flag, pools: whole, omitted: whole })),
  retrievedAt: text, stale: flag, degraded: flag, source: SOURCE, notes: texts, shown: opt(shape({ pools: whole, of: whole })) });
const BUCKETS = maybe(list(shape({ bucket: text, percentage: figure }))), YES_NO = maybe(flag);
const SECURITY = maybe(shape({ gtVerified: YES_NO, gtScore: figure, gtScoreDetails: maybe(shape({ pool: figure, transaction: figure, creation: figure, info: figure, holders: figure })), mintAuthority: YES_NO, freezeAuthority: YES_NO, honeypot: said,
  developerHoldingPercentage: figure, launchpad: maybe(shape({ graduationPercentage: figure, completed: YES_NO })), meaning: text }));
const PART = shape({ shown: whole, of: whole });
const RESEARCH = shape({ ...READ, outcome: one('OK', 'PARTIAL'), complete: flag, plan: said, token: shape(TOKEN),
  market: maybe(shape({ priceUsd: figure, marketCapUsd: figure, fdvUsd: figure, totalReserveUsd: figure, volume24hUsd: figure, level: only('TOKEN') })), security: SECURITY,
  holders: maybe(shape({ count: figure, distribution: BUCKETS, distributionUpdatedAt: said, top: maybe(shape({ lastUpdatedAt: said, omitted: whole,
    concentration: shape({ holdersListed: whole, top1Percentage: figure, top10Percentage: figure, listedPercentage: figure, consistent: flag }),
    listed: list(shape({ rank: whole, address: text, label: said, percentage: figure, valueUsd: figure })) })) })),
  pools: maybe(shape({ source: text, transactions24h: BUYS, pagesRead: whole, morePages: flag, omitted: whole, top: list(shape({ side: SIDE, ...POOL })),
    dexDistribution: list(shape({ dexId: text, dexName: said, pools: whole, liquidityUsd: figure, liquiditySharePercentage: figure, volume24hUsd: figure, unstatedLiquidityPools: whole })) })),
  history: maybe(shape({ source: text, poolAddress: said, timeframe: text, aggregate: whole, omitted: whole,
    summary: shape({ candles: whole, from: said, to: said, open: figure, close: figure, changePercentage: figure, high: figure, low: figure, volumeUsd: figure }),
    candles: list(shape({ time: text, open: number, high: number, low: number, close: number, volumeUsd: number })) })),
  trades: maybe(shape({ source: text, poolAddress: said, morePages: flag, omitted: whole,
    summary: shape({ trades: whole, buys: whole, sells: whole, volumeUsd: figure, buyVolumeUsd: figure, sellVolumeUsd: figure, unstatedVolumeTrades: whole, uniqueTraders: whole, anomalous: whole, from: said, to: said, largestTradeUsd: figure }),
    recent: list(shape({ side: one('buy', 'sell'), volumeUsd: figure, tokenAmount: figure, tokenPriceUsd: figure, timestamp: text, poolAddress: said, txHash: said, anomalous: YES_NO })) })),
  // The figures an observation quotes are the research's own, by the name it gives them.
  observations: list(shape({ code: text, text: said, values: { type: 'object', additionalProperties: either(number, text, flag, { type: 'null' }) } })), limitations: list(shape({ code: text, text })),
  sections: list(shape({ section: text, endpoint: said, outcome: text, reason: said, status: figure, retrievedAt: said, stale: flag })), retrievedAt: text, stale: flag, source: SOURCE, notes: texts,
  shown: opt(shape({ holders: PART, pools: PART, candles: PART, trades: PART })) });
/** One of the tokens a comparison asked for: its figures, or why there are none. */
const COMPARED_TOKEN = either(
  shape({ outcome: one('OK', 'PARTIAL'), token: shape(TOKEN), security: SECURITY, retrievedAt: text, stale: flag, unavailableSections: list(shape({ section: text, reason: said })),
    figures: shape({ priceUsd: figure, marketCapUsd: figure, fdvUsd: figure, totalReserveUsd: figure, volume24hUsd: figure, holdersCount: figure, top10HolderPercentage: figure, priceChangePercentage: figure,
      priceHistory: maybe(shape({ source: text, from: said, to: said })), transactions24h: maybe(BUYS), poolsRead: whole }) }),
  shape({ outcome: text, token: opt(shape({ network: text, address: text })), code: CODE }));
const MARKET_REFUSAL = { issue: opt(text), reason: opt(text), provider: opt(text), retryAfterMs: opt(figure), network: opt(text), address: opt(text), tokens: opt(list(COMPARED_TOKEN)) };

// ── Yields ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const RATE = maybe(DECIMAL);
const YIELD_MARKET = shape({ market: text, asset: said, nameWithheld: opt(YES), protocol: said, protocolWithheld: opt(YES), network: text, kind: one('LENDING', 'LIQUIDITY', 'STAKING', 'VAULT', 'OTHER'), poolFeePercent: opt(DECIMAL), noteWithheld: opt(YES),
  apyPercent: RATE, apyBasePercent: RATE, apyMean30dPercent: opt(RATE), sizeUsd: RATE, sizeMeasures: maybe(one('SUPPLIED', 'AVAILABLE_LIQUIDITY', 'POOL')), flags: list(one('OUTLIER', 'LOW_TVL', 'TVL_UNKNOWN', 'REWARD_SHARE')),
  source: one('FLOFI_ONCHAIN', 'DEFILLAMA'), observedAt: text, flofi: one('EXECUTABLE', 'CLOSED_NOW', 'RESEARCH_ONLY'), reason: opt(text), testData: opt(YES) });
const YIELDS = { ...READ, markets: list(YIELD_MARKET), complete: flag, broadDiscovery: flag, notRead: texts, notes: texts, shortened: opt(YES) };

// ── Backtests ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A scenario by its letter, as it was said, and what past prices give for it or why they give nothing. `timeNotSaid`: FloFi filled it in; a time zone nobody said is the device's, and is not named. */
const SCENARIO = { scenario: text, asset: text, address: opt(text), network: opt(text), amount: DECIMAL, spend: text, frequency: one('WEEKLY', 'BIWEEKLY'), weekday: text, time: text, timeNotSaid: opt(YES), timezone: opt(text), firstDate: opt(text), start: text, end: text, notTested: opt(YES), changed: opt(texts),
  // What a date buys when it is not always the amount, and the capital there is for it.
  rule: opt(shape({ metric: text, side: text, value: DECIMAL, days: opt(whole), amount: opt(DECIMAL), times: opt(DECIMAL), otherwise: one('USUAL', 'SKIP') })), budget: opt(DECIMAL), budgetNotSaid: opt(YES) };
const RULED = { ruleDates: opt(whole), ruleHeld: opt(whole) };
const BOUGHT = { count: whole, capitalUsd: DECIMAL, investedUsd: DECIMAL, uninvestedUsd: DECIMAL, largestFallPercent: DECIMAL, volatilityPercent: maybe(DECIMAL), quantity: DECIMAL, averagePriceUsd: DECIMAL, valueUsd: DECIMAL, resultUsd: DECIMAL, resultPercent: DECIMAL };
const BACKTEST = shape({ ...READ, scenarios: list(either(shape({ ...SCENARIO, status: only('TESTED'), ...BOUGHT, ...RULED, fallFrom: opt(text), fallTo: opt(text), capitalRanOut: opt(text), automation: opt(text), dates: texts, valuedAtClose: text, valuationPriceUsd: DECIMAL, feeEstimateUsd: opt(DECIMAL) }), shape({ ...SCENARIO, ...RULED, status: only('NO_PURCHASES') }),
  shape({ ...SCENARIO, status: only('PRICES_MISSING'), count: whole, missingPurchases: texts, missingForRule: opt(texts), missingFinalValue: flag, supportedPeriod: maybe(shape({ start: text, end: text, purchases: whole })) }))),
  compared: opt(one('SAME_TOTAL', 'SAME_AMOUNT')), lumpSum: opt(shape({ date: text, ...BOUGHT, assumes: text })), history: shape({ source: text, granularity: text, firstClose: text, lastClose: text, daysWithoutClose: texts }), costs: text,
  notes: texts });

/** Past daily prices, or a figure of them over a rolling window. The points are on FloFi's card. */
const PRICE_HISTORY = shape({ ...READ, metric: one('PRICE', 'VOLATILITY', 'EWMA_VOLATILITY', 'BETA'), asset: text, against: opt(text), windowDays: opt(whole), days: whole, daysAsked: opt(whole), start: text, end: text, first: number, last: number, lowest: number, highest: number, changePercent: opt(number),
  daysWithFigure: whole, daysWithout: texts, history: shape({ source: text, granularity: text }), notes: texts });

/** An allocation by its number, on past prices. What the model reads is public prices and the person's own percentages: nothing of what they hold. */
const WEIGHTS = list(shape({ asset: text, network: opt(text), address: opt(text), percent: DECIMAL })), COLUMN = { allocation: whole, assets: WEIGHTS, rebalance: one('HOLD', 'MONTHLY') };
const ALLOCATION_BACKTEST = shape({ ...READ, hypothetical: YES, capitalUsd: DECIMAL, capitalNotSaid: opt(YES), start: text, end: text, columns: list(either(
  shape({ ...COLUMN, status: only('TESTED'), finalUsd: DECIMAL, resultUsd: DECIMAL, resultPercent: DECIMAL, capitalUsd: DECIMAL, largestFallPercent: DECIMAL, fallFrom: opt(text), fallTo: opt(text), volatilityPercent: maybe(DECIMAL), driftPoints: DECIMAL, largestDriftPoints: DECIMAL, rebalances: texts, tradedUsd: DECIMAL,
    finalShares: list(shape({ asset: text, percent: DECIMAL })), boughtAtClose: text, valuedAtClose: text, days: whole, daysWithoutClose: whole }),
  shape({ ...COLUMN, status: only('PRICES_MISSING'), missing: list(shape({ asset: text, close: text, of: one('START', 'REBALANCE', 'END') })), supportedPeriod: maybe(shape({ start: text, end: text })) }))),
  history: shape({ source: text, granularity: text, firstClose: text, lastClose: text, daysWithoutClose: texts }), costs: text, notes: texts });

// ── Risk ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One item for each thing known or not known, never a score. The figures are the item's own, by the name it gives them, and `means` says what it stands for. */
const RISK = shape({ ...READ, asset: text, network: opt(text), address: opt(text), evidence: list(shape({ kind: one('FACT', 'ESTIMATE', 'UNAVAILABLE'), code: text, means: text, source: said, asOf: said, stale: opt(YES), values: opt(shape({ coin: opt(text), present: opt(flag), flagged: opt(flag), completed: opt(flag), percent: opt(number), orderUsd: opt(number), largestPoolUsd: opt(number), from: opt(text), to: opt(text), high: opt(text), low: opt(text),
  percentPerYear: opt(number), days: opt(whole), collateral: opt(flag), listed: opt(flag), open: opt(flag), isolated: opt(flag), reserve: opt(text), known: opt(flag), maxLtvPercent: opt(number), liquidationThresholdPercent: opt(number), atMaxLtvPercent: opt(number) })) })), testData: opt(YES), notes: texts });

/** The answer of every tool a chat surface offers. */
export const TOOL_OUTPUTS: Readonly<Record<string, ToolAnswer>> = Object.freeze({
  get_capabilities: answer(shape({ ok: YES, scope: text, networks: list(shape({ network: text, name: text, availability: text, realFunds: flag, universalBridge: flag, actions: list(CAPABILITY) })),
    assets: opt(shape({ symbols: texts, aliases: list(shape({ alias: text, symbol: text })), catalog: text, route: text, count: whole, truncated: flag })) })),
  resolve_asset: answer(either(shape({ ok: YES, kind: only('FOUND'), network: text, symbol: text, native: flag, actions: texts, route: text, decimals: whole, by: text, note: text }),
    shape({ ok: YES, kind: only('AMBIGUOUS'), candidates: texts, network: text }), shape({ ok: YES, kind: only('FIAT'), currency: text, candidates: texts, network: text })), { network: opt(text) }),
  find_routes: answer(shape({ ok: YES, ...OBSERVED, status: text, ...COMPARED, quoteSubjects: text, receive: text, candidates: list(ROUTE), certifiedRouteAssets: texts }), { certifiedRouteAssets: opt(texts) }),
  // Between two networks, or of a swap on one.
  get_quote: answer(either(shape({ ok: YES, ...OBSERVED, receive: text, quote: ROUTE, ...COMPARED }), shape({ ok: YES, network: text, inputAsset: text, outputAsset: text, amount: DECIMAL, provenance: text, route: text, provider: text, expected: text,
    minimum: text, expiresAt: text, slippageBps: whole })), { certifiedRouteAssets: opt(texts), status: opt(text), observedAt: opt(text), comparison: opt(COMPARED.comparison), notCompared: opt(texts) }),
  get_workflow_context: answer(shape({ ok: YES, revision: CARD.revision, steps: CARD.steps, pending: CARD.pending, request: CARD.request, simulation: CARD.simulation })),
  get_wallet_context: answer(shape({ ok: YES, wallet: CARD.wallet })),
  validate_strategy: answer(either(shape({ ok: YES, valid: YES, workflowHash: text, fundsClass: text, stepCount: whole, reviewSummary: shape({ block: whole, warning: whole }), authority: text }),
    shape({ ok: YES, valid: NO, code: CODE, issues: list(shape({ path: text, rule: text })) }))),
  plan_goal: answer(either(
    shape({ ok: YES, kind: only('PLAN'), steps: list(shape({ action: text, network: text, destinationNetwork: said, inputAsset: text, outputAsset: said, amount: text, fundedBy: figure, routing: said })), reasons: texts, alternatives: ALTERNATIVES,
      composition: either(shape({ valid: YES, workflowHash: text }), shape({ valid: NO, code: CODE })), authoring: text }),
    shape({ ok: YES, kind: only('NEEDS'), field: text, options: texts, step: opt(whole), asset: opt(text) }), shape({ ok: YES, kind: only('UNSUPPORTED'), code: CODE, network: said, options: texts, alternatives: ALTERNATIVES }),
    shape({ ok: YES, kind: only('LIQUIDITY'), network: text }), shape({ ok: YES, kind: only('NOTHING_TO_DO'), network: text, asset: text }))),
  explain_failure: answer(shape({ ok: YES, code: CODE, explanation: text })),
  compare_lending_markets: answer(shape({ ok: YES, operation: one('supply', 'borrow'), collateral: opt(text), provenance: text, rule: said, asset: text, candidates: list(LENDING_MARKET), notes: texts, guidance: text })),
  flofi_reference: answer(either(shape({ ok: YES, source: text, concept: text, explanation: text, advanced: text, inFlofi: said }), shape({ ok: YES, source: text, topic: text, text, page: maybe(shape({ path: text, label: text })) })),
    { concepts: opt(texts), platformTopics: opt(texts) }),
  // A passage the turn already gave comes back as its ref alone.
  search_documents: answer(shape({ ok: YES, passages: list(either(shape({ ref: text, title: text, section: opt(text), from: text, updated: opt(text), checked: text, replacedBy: opt(text), stale: opt(YES), text }), shape({ ref: text, givenBefore: YES }))),
    nothingFor: opt(texts), notInDocuments: opt(texts), note: text }), { notInDocuments: opt(texts) }),
  discover_tokens: answer(DISCOVERY, MARKET_REFUSAL), research_token: answer(RESEARCH, MARKET_REFUSAL),
  compare_tokens: answer(shape({ ...READ, complete: flag, tokens: list(COMPARED_TOKEN), source: SOURCE, notes: texts }), MARKET_REFUSAL),
  get_market_price: answer(shape({ ...READ, asset: text, priceUsd: DECIMAL, observedAt: said, source: text, evidence: text, note: text, usdAmount: opt(DECIMAL), assetNeeded: opt(DECIMAL), assetAmount: opt(DECIMAL), usdValue: opt(DECIMAL) }),
    { readOnly: opt(YES), asset: opt(text), failures: opt(list(shape({ source: text, code: CODE }))), note: opt(text), detail: opt(text) }),
  discover_yield_markets: answer(shape({ ...YIELDS, order: one('APY', 'TVL'), shown: whole, matching: whole })), compare_yield_markets: answer(shape({ ...YIELDS, missing: texts })),
  get_yield_history: answer(shape({ ...READ, days: whole, now: opt(YIELD_MARKET), history: maybe(list(shape({ at: text, apyPercent: RATE }))), stale: opt(flag), reason: opt(text), notes: texts })),
  get_price_history: answer(PRICE_HISTORY, { closes: opt(whole), window: opt(whole) }), backtest_recurring_buy: answer(BACKTEST), backtest_allocation: answer(ALLOCATION_BACKTEST), check_risks: answer(RISK),
  // Whether a chat is linked, until when, and how to link one. Never which chat, which wallet or which account.
  get_notification_status: answer(either(
    shape({ ...READ, telegram: one('SIGN_IN_REQUIRED', 'NOT_AVAILABLE_ON_THIS_DEPLOYMENT'), note: text }), shape({ ...READ, telegram: only('NOT_CONNECTED'), howToConnect: text, note: text }),
    shape({ ...READ, telegram: only('CONNECTED'), scope: one('WALLET', 'ACCOUNT'), linkedUntil: opt({ type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,12}Z$' }), note: text })),
    { readOnly: opt(YES), reason: opt(CODE), reasons: opt(list(CODE)), note: opt(text) }),
  open_workflow_capabilities: answer(shape({ ok: YES, added: texts })),
  // Requests FloFi takes to where the person is.
  show_portfolio_report: HANDED, show_portfolio_yield: HANDED, show_activity: HANDED, open_page: HANDED, add_funds: HANDED, manage_recipients: HANDED, manage_wallets: HANDED, manage_plans: HANDED, manage_settings: HANDED, manage_guardians: HANDED, rebalance_portfolio: HANDED,
  propose_automations: HANDED, change_automation: HANDED, manage_automations: HANDED, set_reply_language: HANDED, propose_workflow_steps: HANDED, change_workflow_step: HANDED, remove_workflow_step: HANDED, plan_workflow_for_goal: HANDED,
  manage_liquidity_position: HANDED, start_guided_flow: HANDED, workflow_lifecycle: HANDED,
});

/** Where an answer is not the one its tool declares, as a path and a rule; null when it is. `output` as it is sent (JSON), or the value it comes from. */
export function toolOutputIssue(id: string, output: unknown): string | null {
  const declared = Object.hasOwn(TOOL_OUTPUTS, id) ? TOOL_OUTPUTS[id]! : null;
  if (!declared) return `${id}: no declared answer`;
  let value: unknown;
  try { value = JSON.parse(typeof output === 'string' ? output : JSON.stringify(output)); } catch { return `${id}: not JSON`; }
  const schema = (value as { ok?: unknown } | null)?.ok === false ? declared.refused : declared.done;
  // Of a tool with several answers, the one this is nearest to; in it, the deepest place.
  const [issues] = (schema.anyOf ?? [schema]).map(option => compileSchema(option as unknown as Parameters<typeof compileSchema>[0]).issues(value)).sort((a, b) => a.length - b.length), nearest = issues!.toSorted((a, b) => b.path.split('/').length - a.path.split('/').length)[0];
  return nearest ? `${id}${nearest.path}: ${nearest.rule}` : null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** What of a value is declared, each field of its kind; undefined when none of it is. A field that is missing is not this function's to say. */
function declaredPart(schema: Schema, value: unknown): unknown {
  if (schema.anyOf) { const parts = schema.anyOf.map(option => declaredPart(option, value)).filter(part => part !== undefined); return parts.find(part => same(part, value)) ?? parts[0]; }
  const each = (items: readonly (readonly [string, unknown])[], of: (key: string) => Schema | undefined) => items.flatMap(([key, item]) => { const child = of(key), part = child && declaredPart(child, item); return part === undefined ? [] : [[key, part] as const]; });
  switch (schema.type) {
    case 'object': return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(each(Object.entries(value), key => schema.properties && Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined)) : undefined;
    case 'array': return Array.isArray(value) ? each(Object.entries(value), () => schema.items).map(([, item]) => item) : undefined;
    case 'null': return value === null ? null : undefined;
    case 'integer': case 'number': return typeof value === 'number' && (schema.type === 'number' || Number.isInteger(value)) && (schema.const === undefined || schema.const === value) ? value : undefined;
    default: return typeof value === schema.type && (schema.const === undefined || schema.const === value) && (!schema.enum || schema.enum.includes(value as string)) && (!schema.pattern || new RegExp(schema.pattern).test(value as string)) ? value : undefined;
  }
}
/** The card as a request may take it to a provider: what it declares, and nothing else the page put in it (another version of the page, or a mistake in this one). */
export const declaredCard = (card: CopilotContextCard): CopilotContextCard => declaredPart(CONTEXT_CARD, card) as CopilotContextCard;
/** What a provider is sent of a tool's answer. Of the person's own account, only what is declared: an answer with anything else in it is withheld whole. */
export function answerForModel(id: string, output: Record<string, unknown>): Record<string, unknown> {
  const privacy = toolEntry(id)?.privacy, declared = TOOL_OUTPUTS[id];
  if (privacy !== 'STATUS' && privacy !== 'CONTEXT') return output;
  return declared && same(declaredPart(either(declared.done, declared.refused), output), output) ? output : { ok: false, code: 'TOOL_OUTPUT_WITHHELD' };
}

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-DEVELOPER-001: the Developer API v1 contract as TypeBox schemas. Request schemas are closed (an unknown field is refused,
 * never echoed); response schemas type every public view (`views.ts`), generate the OpenAPI document and pin the SDK's types. A
 * strategy is exactly FloFi's StrategySpec (`StrategyInputSchema`): no second strategy language. Nothing here carries calldata, a
 * transaction, a signature or a wallet secret.
 */
import { Type, type Static, type TLiteral, type TSchema, type TUnion } from '@sinclair/typebox';
import { DESTINATION_ONLY_NETWORK_IDS, NETWORK_IDS, PublicStrategyInputSchema, STRATEGY_ACTIONS, StrategyInputSchema } from '../engine/strategy-spec';
import { DEVELOPER_EVENT_TYPES } from './store.ts';

const strict = { additionalProperties: false } as const;
const id = (prefix: string, description: string) => Type.String({ pattern: `^${prefix}_[a-z2-7]{26}$`, description });
const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);
type LiteralTuple<T extends readonly string[]> = { -readonly [K in keyof T]: TLiteral<T[K] & string> };
/** A union of string literals that keeps its exact literal type (so `Static` is `'a' | 'b'`, not `string`). */
const literals = <const T extends readonly string[]>(values: T, description?: string): TUnion<LiteralTuple<T>> =>
  Type.Union(values.map(v => Type.Literal(v)) as unknown as LiteralTuple<T>, description ? { description } : {}) as TUnion<LiteralTuple<T>>;

export const StrategyId = id('str', 'A FloFi Developer strategy id.');
export const ApprovalId = id('apr', 'A FloFi approval id.');
export const EndpointId = id('whe', 'A webhook endpoint id.');
export const WorkflowHash = Type.String({ pattern: '^0x[0-9a-f]{64}$', description: 'The semantic workflow hash FloFi computed for the strategy.' });
export const ExecutionId = Type.String({ pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$', description: 'A FloFi execution (run) id. It is a lookup key, not an access grant.' });
export const EventType = literals(DEVELOPER_EVENT_TYPES);
const Timestamp = Type.String({ description: 'RFC 3339 timestamp.' });
const Environment = literals(['sandbox', 'production'] as const, 'The credential environment. Production is available when enabled by a FloFi release.');
const FundsClass = literals(['TEST_FUNDS', 'REAL_FUNDS'] as const);
const Authority = Type.Literal('NONE', { description: 'What this object authorizes: nothing. Only the owner\'s wallet, in FloFi, can sign.' });
const Codes = Type.Array(Type.String({ pattern: '^[A-Z][A-Z0-9_]{2,80}$' }));

// ── Requests ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const CapabilitiesQuery = Type.Object({ network: Type.Optional(literals([...NETWORK_IDS, ...DESTINATION_ONLY_NETWORK_IDS] as const)), action: Type.Optional(literals(STRATEGY_ACTIONS)) }, strict);
export const CreateStrategyRequest = Type.Object({ strategy: StrategyInputSchema }, { ...strict, description: 'A FloFi StrategySpec: a version 1 strategy or a version 2 step list.' });
/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the request as the public product documents it (mainnet networks only). The server validates the full
 * contract and the shared platform refuses a test network with TEST_NETWORK_NOT_AVAILABLE, so engineering certification keeps its sandbox.
 */
export const PublicCreateStrategyRequest = Type.Object({ strategy: PublicStrategyInputSchema }, { ...strict, description: 'A FloFi StrategySpec on mainnets: a version 1 strategy or a version 2 step list.' });
export const ValidateStrategyRequest = Type.Object({}, strict);
export const SimulateStrategyRequest = Type.Object({
  simulationSubject: Type.Optional(Type.String({ pattern: '^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$',
    description: 'A public address for a wallet-specific simulation. Omit it for market quotes.' })),
  simulationSubjects: Type.Optional(Type.Object({
    evm: Type.Optional(Type.String({ pattern: '^0x[0-9a-fA-F]{40}$' })),
    solana: Type.Optional(Type.String({ pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$' })),
  }, { ...strict, description: 'Public simulation addresses by ecosystem. They can supply a bridge destination for preview only and carry no execution authority.' })),
}, strict);
export type SimulateStrategyRequestBody = Static<typeof SimulateStrategyRequest>;
export const CreateApprovalRequest = Type.Object({ strategyId: StrategyId, workflowHash: Type.String({ pattern: '^0x[0-9a-f]{64}$',
  description: 'The workflowHash of that strategy, as returned when it was created. A different hash is refused (STRATEGY_CHANGED).' }),
  returnTarget: Type.Optional(Type.Object({
    url: Type.String({ minLength: 10, maxLength: 2048, description: 'Public HTTPS return URL without credentials, query or fragment.' }),
    state: Type.String({ pattern: '^[A-Za-z0-9_-]{16,128}$', description: 'Non-secret correlation value bound to the caller’s session.' }),
  }, strict)),
}, strict);
export const CreateWebhookEndpointRequest = Type.Object({ url: Type.String({ minLength: 10, maxLength: 2048, description: 'An https URL on port 443.' }),
  events: Type.Optional(Type.Array(EventType, { maxItems: DEVELOPER_EVENT_TYPES.length, uniqueItems: true, description: 'Event types to receive; omitted or empty = all.' })) }, strict);

// ── Responses ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const PlanStepView = Type.Object({ index: Type.Integer(), action: Type.String(), network: Type.String(), destinationNetwork: Nullable(Type.String()), kind: Type.String(),
  protocol: Type.String(), fundsClass: FundsClass, environment: Type.String(), stepWorkflowHash: WorkflowHash }, strict);
const PlanView = Type.Object({ kind: literals(['SINGLE_FLOW', 'COMPOSITE_FLOW', 'SEQUENTIAL', 'NOT_EXECUTABLE'] as const), reason: Nullable(Type.String()),
  steps: Type.Array(PlanStepView) }, strict);
const Finding = Type.Object({ level: literals(['BLOCK', 'WARNING', 'INFORMATION'] as const), code: Type.String(), source: Type.String(), message: Type.String() }, strict);
const Counts = Type.Object({ block: Type.Integer(), warning: Type.Integer(), information: Type.Integer() }, strict);
const ValidationView = Type.Object({ valid: Type.Boolean({ description: 'No review finding blocks handing this strategy to its owner.' }), summary: Counts,
  findings: Type.Array(Finding), blockers: Codes, preExecution: Type.Array(Type.String(), { description: 'What FloFi\'s own flow does with the owner before anything can be signed.' }) }, strict);
const AvailabilityView = Type.Object({ approvable: Type.Boolean(), reason: Nullable(Type.String()), supportedByCode: Type.Boolean(), enabledByDeployment: Type.Boolean(),
  enabledByPolicy: Type.Boolean(), demonstratedEvidence: Type.String(), mockedHarness: Type.Boolean({ description: 'This deployment runs the flow against MOCKED chains.' }) }, strict);

export const CapabilityView = Type.Object({ object: Type.Literal('capability'), action: Type.String(), network: Type.String(), destinationNetwork: Nullable(Type.String()),
  fundsClass: FundsClass, networkEnvironment: Type.String(), executionPlan: Type.Object({ kind: Type.String(), steps: Type.Integer() }, strict),
  operations: Type.Object({ compose: Type.Object({ available: Type.Boolean(), reason: Nullable(Type.String()) }, strict),
    simulate: Type.Object({ available: Type.Boolean(), reason: Nullable(Type.String()) }, strict),
    approve: Type.Object({ available: Type.Boolean(), reason: Nullable(Type.String()) }, strict),
    execute: Type.Object({ available: Type.Literal(false), reason: Type.Literal('OWNER_WALLET_IN_FLOFI_ONLY') }, strict) }, strict),
  availability: Type.Object({ supportedByCode: Type.Boolean(), enabledByDeployment: Type.Boolean(), enabledByPolicy: Type.Boolean(), demonstratedEvidence: Type.String(),
    mockedHarness: Type.Boolean() }, strict),
  exampleStrategy: Type.Record(Type.String(), Type.Unknown(), { description: 'A valid version 1 strategy for this row.' }) }, strict);
const PublishedIntegration = Type.Object({
  projectId: id('prj', 'The publishing developer project.'), slug: Type.String({ pattern: '^[a-z][a-z0-9-]{1,49}$' }),
  version: Type.Integer({ minimum: 1 }), revision: Type.String({ pattern: '^(0|[1-9][0-9]{0,18})$', description: 'The publication revision.' }),
  manifestSha256: Type.String({ pattern: '^[a-f0-9]{64}$', description: 'SHA-256 of the certified, normalized package.' }),
  name: Type.String(), kind: Type.String(), architecture: Type.String(), chainRef: Type.String({ description: 'CAIP-2 chain identifier.' }),
  deploymentRef: Type.Optional(Type.String()), capabilities: Type.Array(literals(['network.read', 'vault.read'] as const)),
  visibility: literals(['PUBLIC', 'PRIVATE'] as const),
}, { ...strict, description: 'Certified mainnet metadata. It adds no operation and carries no execution authority.' });
export const CapabilityList = Type.Object({ object: Type.Literal('list'), environment: Environment, data: Type.Array(CapabilityView),
  publishedIntegrations: Type.Optional(Type.Array(PublishedIntegration, {
    description: 'Certified Studio metadata visible to this project. These entries carry no financial execution authority.',
  })),
  ownerExecution: Type.Literal('IN_FLOFI_WITH_THE_OWNER_WALLET_ONLY') }, strict);

export const StrategyView = Type.Object({ id: StrategyId, object: Type.Literal('strategy'), environment: Environment,
  strategy: Type.Record(Type.String(), Type.Unknown(), { description: 'The canonical, normalized StrategySpec FloFi stored (immutable).' }), workflowHash: WorkflowHash,
  engineVersion: Type.String(), fundsClass: FundsClass, networkEnvironment: Type.String(), executionPlan: PlanView, validation: ValidationView, availability: AvailabilityView,
  summary: Type.String(), explanation: Type.Array(Type.String()), notes: Type.Array(Type.String()), createdAt: Timestamp, authority: Authority }, strict);
export const StrategyValidationView = Type.Object({ object: Type.Literal('strategy_validation'), strategyId: StrategyId, workflowHash: WorkflowHash,
  engineVersion: Type.String(), reproducible: Type.Literal(true), validation: ValidationView, availability: AvailabilityView, executionPlan: PlanView, checkedAt: Timestamp,
  authority: Authority }, strict);
export const SimulationView = Type.Object({ object: Type.Literal('simulation'), strategyId: StrategyId, workflowHash: WorkflowHash, kind: Type.String(),
  provenance: Type.String(), observedAt: Nullable(Type.String()), expiresAt: Nullable(Type.String()), simulationSubject: Nullable(Type.String()),
  subjectRole: Type.Literal('SIMULATION_SUBJECT_ONLY_NOT_AN_OWNER_OR_AUTHORIZATION'), preview: Type.Literal(true), persisted: Type.Literal(false),
  authorizable: Type.Literal(false), evidenceLevel: literals(['MOCKED_SIMULATION_PREVIEW', 'SIMULATION_PREVIEW_NOT_EXECUTION', 'MARKET_QUOTE_ONLY'] as const),
  facts: Type.Record(Type.String(), Type.Unknown()), canonicalArtifacts: Nullable(Type.Record(Type.String(), Type.Unknown())), notes: Type.Array(Type.String()),
  authority: Authority }, strict);

const EvidenceSummary = Type.Object({ environment: Type.String(), outcome: Type.String(), bundleHash: Type.String() }, strict);
export const WorkflowSimulationView = Type.Object({
  object: Type.Literal('workflow_simulation'), strategyId: StrategyId, workflowHash: WorkflowHash,
  status: literals(['STEP_PREVIEWS_AVAILABLE', 'INCOMPLETE'] as const),
  steps: Type.Array(Type.Object({ index: Type.Integer(), workflowHash: WorkflowHash,
    state: literals(['SIMULATED', 'AWAITING_PRODUCER_SETTLEMENT', 'NOT_COMPLETED', 'FAILED'] as const), reason: Nullable(Type.String()),
    amountFrom: Type.Array(Type.Integer()), simulationSubject: Nullable(Type.String()),
    subjectSource: literals(['REQUEST', 'PUBLIC_QUOTE_SUBJECT', 'ACCOUNT_WALLET', 'NONE'] as const),
    provenance: Nullable(Type.String()), observedAt: Nullable(Timestamp), expiresAt: Nullable(Timestamp),
    facts: Nullable(Type.Record(Type.String(), Type.Unknown())) }, strict)),
  executionSimulation: Type.Literal('FRESH_PER_STEP_AFTER_PREVIOUS_RECONCILIATION'),
  authorizable: Type.Literal(false), persisted: Type.Literal(false), authority: Authority,
}, strict);

export const ApprovalExecutionView = Type.Object({ id: ExecutionId, status: Type.String(), reconciled: Type.Boolean(), terminal: Type.Boolean(), errorCode: Nullable(Type.String()),
  evidence: Nullable(EvidenceSummary), updatedAt: Timestamp }, strict);
export const ApprovalWorkflowRunView = Type.Object({
  id: Type.String(), state: Type.String(), mode: Nullable(Type.String()), errorCode: Nullable(Type.String()),
  updatedAt: Timestamp, steps: Type.Array(Type.Object({ index: Type.Integer(), state: Type.String(), errorCode: Nullable(Type.String()),
    executionId: Nullable(ExecutionId), evidence: Nullable(Type.Object({ environment: Type.String(), outcome: Type.String(), bundleHash: Nullable(Type.String()) }, strict)),
    submissions: Type.Array(Type.Object({ chain: Type.String(), hash: Type.String() }, strict)) }, strict)),
  groups: Type.Array(Type.Object({ index: Type.Integer(), chain: Type.String(), state: Type.String(), errorCode: Nullable(Type.String()) }, strict)),
}, strict);
export const ApprovalView = Type.Object({ id: ApprovalId, object: Type.Literal('approval'), environment: Environment, strategyId: StrategyId, workflowHash: WorkflowHash,
  status: literals(['PENDING', 'CLAIMED', 'APPLIED', 'EXPIRED', 'SUPERSEDED', 'REVOKED', 'STALE'] as const),
  approvalUrl: Nullable(Type.String({ description: 'The FloFi link to send to the end user (its secret is in the fragment). Returned on creation; never stored by FloFi.' })),
  approvalUrlExpiresAt: Nullable(Timestamp), expiresAt: Timestamp, networkEnvironment: Type.String(), fundsClass: FundsClass, executionPlan: PlanView,
  walletNamespace: literals(['eip155', 'solana'] as const), requires: Type.Array(Type.String()), claimed: Type.Boolean(), applied: Type.Boolean(),
  statusShared: Type.Boolean({ description: 'The owner chose to share run status and evidence with this project (off by default).' }),
  workflowRun: Type.Optional(Nullable(ApprovalWorkflowRunView)), executions: Type.Array(ApprovalExecutionView), executionsVisible: Type.Boolean(), note: Nullable(Type.String()), createdAt: Timestamp, authority: Authority }, strict);
const Attempt = Type.Object({ attemptId: Nullable(Type.String()), step: Nullable(Type.String()), state: Nullable(Type.String()), transactionHash: Nullable(Type.String()),
  reconciled: Nullable(Type.Boolean()), updatedAt: Nullable(Type.String()) }, strict);
const NullableString = Nullable(Type.String()), NullableInteger = Nullable(Type.Integer());
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the receipt of a Bitcoin-origin conversion (native BTC through Relay to an account network), copied from FloFi's
 * durable record: a delivery or a refund appears only once verified on its own chain.
 */
const BitcoinBridgeReceiptView = Type.Object({ provider: Type.Literal('relay'), orderId: NullableString, status: NullableString, verdict: NullableString,
  destination: Type.Object({ network: NullableString, name: NullableString, chainId: NullableString }, strict), recipient: NullableString,
  amountSats: NullableString, output: Type.Object({ symbol: NullableString, decimals: NullableInteger, address: NullableString }, strict),
  expectedOutput: NullableString, minimumOutput: NullableString,
  fees: Type.Object({ bitcoinNetworkFeeSats: NullableString, totalDebitSats: NullableString, provider: Type.Array(Type.Object({ kind: NullableString, label: NullableString,
    symbol: NullableString, decimals: NullableInteger, amount: NullableString, included: Nullable(Type.Boolean()) }, strict)) }, strict),
  source: Nullable(Type.Object({ txid: Type.String(), confirmations: NullableInteger, final: Type.Boolean(), blockHeight: NullableInteger, explorerUrl: Type.String() }, strict)),
  delivery: Nullable(Type.Object({ transactionHash: Type.String(), amount: NullableString, recipient: NullableString, final: Type.Boolean(), orderBound: Type.Boolean(),
    blockHeight: NullableInteger, explorerUrl: NullableString }, strict)),
  refund: Nullable(Type.Object({ txid: Type.String(), amountSats: NullableString, confirmations: NullableInteger, final: Type.Boolean(), orderBound: Type.Boolean(),
    explorerUrl: Type.String() }, strict)) }, { ...strict, description: 'A Bitcoin-origin conversion only: its source and destination transactions, actual amounts, fees, ' +
    'confirmations, Relay order id and verified refund, as FloFi recorded them.' });
export const ExecutionView = Type.Object({ id: ExecutionId, object: Type.Literal('execution'), approvalId: ApprovalId, status: Type.String(), provenance: Type.String(),
  reconciled: Type.Boolean(), terminal: Type.Boolean(), errorCode: Nullable(Type.String()), attentionRequired: Nullable(Type.Boolean()),
  owner: Type.String({ description: 'The wallet that claimed the approval and signed (shared by its owner).' }), attempts: Type.Array(Attempt), createdAt: Nullable(Type.String()),
  updatedAt: Nullable(Type.String()), accessBasis: Type.Literal('OWNER_SHARED_WITH_PROJECT'), bitcoinBridge: Type.Optional(BitcoinBridgeReceiptView) }, strict);
export const EvidenceView = Type.Object({ object: Type.Literal('evidence'), executionId: ExecutionId, approvalId: ApprovalId, status: Type.String(), provenance: Type.String(),
  evidence: Nullable(Type.Object({ bundleHash: Type.String(), environment: Type.String({ description: 'Copied from the Evidence Bundle (MOCKED, TESTNET_EXECUTED, …); never upgraded.' }),
    outcome: Type.String(), canonical: Type.Boolean(), bundle: Nullable(Type.Record(Type.String(), Type.Unknown())) }, strict)),
  reason: Nullable(Type.Literal('NO_RECONCILED_EVIDENCE_YET')), accessBasis: Type.Literal('OWNER_SHARED_WITH_PROJECT') }, strict);
export const WebhookEndpointView = Type.Object({ id: EndpointId, object: Type.Literal('webhook_endpoint'), environment: Environment, url: Type.String(),
  events: Type.Array(EventType, { description: 'Empty = every event type.' }), status: literals(['ACTIVE', 'DELETED'] as const),
  secret: Nullable(Type.String({ description: 'The signing secret (`whsec_…`), returned once at creation; null on an idempotent replay.' })),
  secretAlreadyIssued: Type.Boolean(), createdAt: Timestamp }, strict);
export const DeletedView = Type.Object({ id: EndpointId, object: Type.Literal('webhook_endpoint'), deleted: Type.Literal(true) }, strict);
export const ErrorView = Type.Object({ error: Type.Object({ code: Type.String(), reason: Type.String(), message: Type.String(),
  issues: Type.Optional(Type.Array(Type.Object({ path: Type.String(), rule: Type.String() }, strict))), requestId: Type.String() }, strict) }, strict);
/** The webhook payload (`POST` to the endpoint, signed per Standard Webhooks). `data` is a hint; fetch the resource for its current state. */
export const WebhookEventView = Type.Object({ id: Type.String({ pattern: '^evt_[a-z2-7]{26}$' }), object: Type.Literal('event'), type: EventType, apiVersion: Type.Literal('v1'),
  environment: Environment, createdAt: Timestamp, data: Type.Record(Type.String(), Type.Unknown()) }, strict);

export type CapabilityListBody = Static<typeof CapabilityList>;
export type CapabilityBody = Static<typeof CapabilityView>;
export type StrategyBody = Static<typeof StrategyView>;
export type StrategyValidationBody = Static<typeof StrategyValidationView>;
export type SimulationBody = Static<typeof SimulationView>;
export type WorkflowSimulationBody = Static<typeof WorkflowSimulationView>;
export type ApprovalBody = Static<typeof ApprovalView>;
export type CreateApprovalRequestBody = Static<typeof CreateApprovalRequest>;
export type ExecutionBody = Static<typeof ExecutionView>;
export type EvidenceBody = Static<typeof EvidenceView>;
export type WebhookEndpointBody = Static<typeof WebhookEndpointView>;
export type DeletedBody = Static<typeof DeletedView>;
export type ErrorBody = Static<typeof ErrorView>;
export type WebhookEventBody = Static<typeof WebhookEventView>;

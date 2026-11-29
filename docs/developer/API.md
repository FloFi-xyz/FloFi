# FloFi Developer API v1 — Reference

Base path: `https://<deployment>/api/developer/v1`. The machine-readable contract is [openapi.json](openapi.json) (OpenAPI 3.1,
generated from the server's own TypeBox schemas; a unit test fails if it drifts). Walkthrough: [QUICKSTART.md](QUICKSTART.md).
Notifications: [WEBHOOKS.md](WEBHOOKS.md).

> An API key authenticates an **integration**, never a wallet and never a person. No endpoint signs, submits, approves a
> Review or moves funds, because no such endpoint exists. Execution needs the end user, in FloFi, with their own wallet.

## Conventions

- **Server-side only.** A request with an `Origin` or `Sec-Fetch-Site` header is refused (`403 FORBIDDEN`,
  `BROWSER_ORIGIN_FORBIDDEN`) before the key is read. No CORS headers are ever sent.
- **JSON** in and out (`Content-Type: application/json`); bodies at most 64 KiB (`413`). Request schemas are closed: an unknown
  field, an unknown or repeated query parameter, a body on a route that takes none, or a query on a POST is `400 INVALID_REQUEST`.
- **Amounts** are decimal strings. **Ids** are typed: `str_`, `apr_`, `whe_`, `evt_`, `req_` + 26 base32 characters. Execution ids
  are FloFi run ids.
- Every response carries `request-id: req_…`, `cache-control: no-store` and `x-content-type-options: nosniff`.
- Strategies, simulations and approvals carry `authority: "NONE"`.
- **Versioning:** breaking changes go to `/v2`; fields may be added to v1 responses. Ignore fields you do not know.

## Authentication

```
Authorization: Bearer flofi_sk_test_<43 base64url characters>
Authorization: Bearer flofi_sk_live_<43 base64url characters>
```

Use the prefix for your environment. The Developer Console issues scoped keys for eligible account-owned projects.
The operator CLI issues sandbox keys for legacy projects. FloFi shows each key once and stores its HMAC digest.
The key is looked up on every request. Missing, malformed, unknown, revoked and disabled-project keys answer
`401 UNAUTHORIZED` with `WWW-Authenticate: Bearer realm="flofi-developer"`. A deployment with live access disabled
answers `403 FORBIDDEN` (`LIVE_MODE_DISABLED`) for the live prefix.

## Environments

| Environment | Key prefix | In this release |
| --- | --- | --- |
| `sandbox` | `flofi_sk_test_` | Issued. Test-funds strategies only; every mainnet is off. A strategy touching a mainnet is refused at creation (`403 MAINNET_DISABLED`, `SANDBOX_TEST_FUNDS_ONLY`). |
| `production` | `flofi_sk_live_` | Requires explicit production activation and an account-owned project. Only eligible mainnet workflows can be handed off for per-step wallet review and signing in FloFi. |

Hosted FloFi (including Vercel Preview) is mainnet-only. Its public OpenAPI describes public inputs and does not grant
operation eligibility. Any valid key can discover capabilities. Hosted test-network strategies return `400 INVALID_STRATEGY`
(`TEST_NETWORK_NOT_AVAILABLE`). Mainnet strategies submitted with a sandbox key return `403 MAINNET_DISABLED`
(`SANDBOX_TEST_FUNDS_ONLY`). Use the local engineering sandbox for the test-network examples in the [Quickstart](QUICKSTART.md).
Confirm live availability on your deployment before using the [mainnet integration](QUICKSTART.md#mainnet-integration).

Responses carry `environment`. When a deployment runs a flow against MOCKED chains, capabilities and validations report
`mockedHarness: true`, simulations `provenance: "MOCKED"`, and evidence `environment: "MOCKED"`.

## Scopes

| Scope | Routes |
| --- | --- |
| *(any valid key)* | `GET /capabilities` |
| `strategies` | `POST /strategies`, `POST /strategies/{id}/validate`, `POST /strategies/{id}/simulate`, `POST /strategies/{id}/simulate-workflow` |
| `approvals` | `POST /approvals`, `GET /approvals/{id}` |
| `executions` | `GET /executions/{id}`, `GET /executions/{id}/evidence` |
| `webhooks` | `POST /webhook-endpoints`, `DELETE /webhook-endpoints/{id}` |

The project owner selects scopes in the Console. The legacy operator CLI defaults to all four. A missing scope is
`403 FORBIDDEN` (`INSUFFICIENT_SCOPE`). No scope can execute, sign, submit or approve a Review.

## Endpoints

| Method and path | Scope | Success | Purpose |
| --- | --- | --- | --- |
| `GET /capabilities?network=&action=` | any | 200 `list` of `capability` | What FloFi can compose, simulate and hand off per action × network on this deployment, and why not |
| `POST /strategies` | `strategies` | 201 `strategy` | Store an immutable canonical StrategySpec; returns hash, plan, inline validation and availability |
| `POST /strategies/{id}/validate` | `strategies` | 200 `strategy_validation` | Re-check against the current engine and deployment |
| `POST /strategies/{id}/simulate` | `strategies` | 200 `simulation` | FloFi's read-only simulation preview |
| `POST /strategies/{id}/simulate-workflow` | `strategies` | 200 `workflow_simulation` | Read-only per-step previews and unresolved dependencies |
| `POST /approvals` | `approvals` | 201 `approval` | Hand the strategy to its owner: returns the FloFi approval link |
| `GET /approvals/{id}` | `approvals` | 200 `approval` | The approval's current state and the executions the owner shares |
| `GET /executions/{id}` | `executions` | 200 `execution` | A shared execution's status and attempts |
| `GET /executions/{id}/evidence` | `executions` | 200 `evidence` | Its canonical Evidence Bundle |
| `POST /webhook-endpoints` | `webhooks` | 201 `webhook_endpoint` | Register a signed endpoint; the secret is returned once |
| `DELETE /webhook-endpoints/{id}` | `webhooks` | 200 `{ id, object: "webhook_endpoint", deleted: true }` | Retire an endpoint and its secret |

### `GET /capabilities`

Optional filters `network` (a public network ID such as `base`, or `base-sepolia` on a local engineering deployment) and `action` (`bridge`, `swap`, `supply`, …). Each row:
`action`, `network`, `destinationNetwork`, `fundsClass`, `networkEnvironment`, `executionPlan {kind, steps}`,
`operations {compose, simulate, approve}` each `{available, reason}`, `operations.execute` always
`{available: false, reason: "OWNER_WALLET_IN_FLOFI_ONLY"}`, `availability {supportedByCode, enabledByDeployment, enabledByPolicy,
demonstratedEvidence, mockedHarness}` and `exampleStrategy`. Internal flow names, adapters and editor commands are never exposed.

On `solana`, each lending action (`supply`, `borrow`, `repay`, `withdraw`) has **two rows**, one per lending protocol: Kamino Lend and Jupiter
Lend. They share `action` and `network`; tell them apart by `exampleStrategy.protocol` (`kamino` or `jupiter-lend`). Each row's facts are that
protocol's own (its enablement on this deployment can differ). Ethereum, Base and Arbitrum One lending rows are Aave V3 and carry no `protocol`.

Without filters, the list may also carry `publishedIntegrations`: Studio packages that an independent FloFi operator certified on a
mainnet and published PUBLIC, or PRIVATE to this key's project. Each entry has `projectId` (the publisher's project), `slug`,
`version`, `revision`, `manifestSha256`, `name`, `kind`, `architecture`, `chainRef` (CAIP-2), an optional `deploymentRef`,
`capabilities` (`network.read` or `vault.read`) and `visibility`. The field is omitted when it would be empty, when a filter is set,
or when the deployment has no certification records. Entries are read-only metadata: they add no action, network or operation to the
rows above and carry no execution authority, for sandbox and production keys alike. RPC URLs, sources, evidence and audiences are
never returned. The list holds at most 250 entries.

### `POST /strategies`

Body: `{ "strategy": <StrategySpec> }` — a version 1 strategy or `{ "version": 2, "steps": [ … ] }` (1–8 steps). This is the same
contract FloFi's app and MCP gateway use; there is no second strategy language.

Response fields: `id`, `strategy` (canonical, normalized — store this), `workflowHash`, `engineVersion`, `fundsClass`,
`networkEnvironment`, `executionPlan {kind, reason, steps[]}` (each step: `index`, `action`, `network`, `destinationNetwork`,
`kind`, `protocol`, `fundsClass`, `environment`, `stepWorkflowHash`), `validation {valid, summary {block, warning, information},
findings[] {level, code, source, message}, blockers[], preExecution[]}`, `availability {approvable, reason, supportedByCode,
enabledByDeployment, enabledByPolicy, demonstratedEvidence, mockedHarness}`, `summary`, `explanation[]`, `notes[]`, `createdAt`.

- The strategy is immutable: there is no update endpoint and the database refuses changes. A changed intent is a new strategy.
- `executionPlan.kind`: `SINGLE_FLOW` (one action, one FloFi flow), `COMPOSITE_FLOW` (the Base Sepolia lending composition),
  `SEQUENTIAL` (steps executed in order by a workflow run, including eligible one-step live handoffs),
  `NOT_EXECUTABLE` with its reason (e.g. a step without an owner flow, or `DEPENDENT_AMOUNT_SOURCE_NOT_IMPLEMENTED` for a bound amount).
- `validation.preExecution` lists what FloFi's own flow does with the owner before anything can be signed (for example a fresh
  route quote); these are not blockers.
- Unreferenced strategies are deleted after 90 days.

#### Solana lending strategies (Kamino Lend, Jupiter Lend)

`{ "action": "supply" | "borrow" | "repay" | "withdraw", "network": "solana", "protocol": "kamino" | "jupiter-lend", "asset": "SOL" | "USDC" | "USDT",
"amount": "<decimal>", "market"?: "<registry market id>", "position"?: "DEFAULT" | "<base58 position>", "mode"?: "EXACT" | "FULL" }` (`mode` on
`repay` and `withdraw` only). There is no `beneficiary`: the Solana wallet that signs owns the position. Name the protocol the person chose; FloFi
never picks one. `market` is required when the protocol has several markets for the asset and action (Jupiter Lend SOL supply: `jupiter-lend-earn-sol`,
`jupiter-lend-vault-1` or `jupiter-lend-vault-2`); the canonical strategy always names it. Solana lending is mainnet only (real funds), so a sandbox
key cannot create these strategies (`403 MAINNET_DISABLED`, `SANDBOX_TEST_FUNDS_ONLY`).

Refusals (`400 INVALID_STRATEGY`, the code as `reason`): `SOLANA_LENDING_MARKET_REQUIRED` (several markets take this asset: name one),
`SOLANA_LENDING_MARKET_UNSUPPORTED` (not a registry market for this action), `SOLANA_LENDING_MARKET_PROTOCOL_MISMATCH` (the market belongs to the
other protocol), `SOLANA_LENDING_MARKET_ASSET_MISMATCH` (the market does not take this asset), `SOLANA_LENDING_ASSET_UNSUPPORTED` (the protocol
does not take this asset for this action), `SOLANA_LENDING_POSITION_UNSUPPORTED` (a Jupiter Lend Earn deposit has no position to name),
`SOLANA_LENDING_AMOUNT_INVALID` (not a positive amount) and `SOLANA_LENDING_AMOUNT_PRECISION` (more decimals than the asset has). An explicit
`position` is checked against the signing wallet and the market at Simulate, not at composition.
A missing `protocol` or `network` is `STRATEGY_SCHEMA_INVALID` with its `issues`.

### `POST /strategies/{id}/validate`

Body: `{}` or none. Re-composes the stored strategy with the current engine: `reproducible: true` and fresh `validation`,
`availability`, `executionPlan`, `checkedAt`. `409 STRATEGY_STALE` if the engine no longer reproduces the stored hash.

### `POST /strategies/{id}/simulate`

Send `{}` for a wallet-independent preview. For wallet-specific reads, pass `simulationSubject` with a public EVM address or
Solana public key. You can also pass `simulationSubjects` with `evm` and `solana` addresses. These inputs grant no authority.
The response carries `kind`, `provenance`, `observedAt`, `expiresAt`, `facts`, `canonicalArtifacts`, `notes`, and
`evidenceLevel`. Jupiter can return `MARKET_QUOTE_ONLY` without a Solana address. Every response also includes the
constants `preview: true`, `persisted: false`, `authorizable: false`,
`subjectRole: "SIMULATION_SUBJECT_ONLY_NOT_AN_OWNER_OR_AUTHORIZATION"`. One step at a time: a multi-step strategy is
`422 CAPABILITY_NOT_SUPPORTED` (`SIMULATE_ONE_STEP_AT_A_TIME`). Never calldata, unsigned transactions or signatures.

A Kamino Lend or Jupiter Lend step reads the position of one Solana wallet, so its preview needs a Solana subject: pass `simulationSubject`
(a Solana public key) or `simulationSubjects.solana`. Without one, and with no Solana wallet linked to the caller, the preview is
`400 INVALID_REQUEST` (`SOLANA_WALLET_REQUIRED`); an EVM address there is `SIMULATION_SUBJECT_INVALID`. The subject is only read: the wallet
that later signs in FloFi owns the position, and FloFi simulates again with it before anything is authorized.

### `POST /strategies/{id}/simulate-workflow`

Uses the same request body as `simulate` and returns one entry per step of the canonical workflow. Each entry reports its
workflow hash, state, amount dependencies and the public simulation subject and its source. If a wallet-specific step requires
a different wallet family, the entry is `NOT_COMPLETED` and identifies the required wallet. A cross-ecosystem bridge preview
uses the recipient in the strategy or the destination ecosystem's entry in `simulationSubjects`. The overall status is
`STEP_PREVIEWS_AVAILABLE` when all steps simulated or `INCOMPLETE` when any step could not be simulated, including when a
step awaits a previous step's settlement. FloFi runs a fresh simulation with the owner's actual wallet and reconciled amounts
before authorizing each live step. The preview is read-only and carries `authority: "NONE"`.

### `POST /approvals`

Body: `{ "strategyId": "str_…", "workflowHash": "0x…" }` (the SDK also accepts `{ strategy }`). FloFi re-composes the stored
strategy, requires the same hash (`409 STRATEGY_CHANGED` otherwise; `409 STRATEGY_STALE` if the engine changed), evaluates the
four availability facts (`422 CAPABILITY_NOT_SUPPORTED` with the reason) and the Strategy Review (`422 REVIEW_BLOCKED`, with each
blocker as an `issues` entry `{ "path": "/strategy", "rule": "<finding code>" }`).

Supply an optional `returnTarget` object with `url` and `state` to show a return link after the user applies the proposal.
Use a public HTTPS URL without credentials, a query or a fragment. FloFi adds the opaque `approvalId` and your non-secret
correlation `state` to the link. Store this state with the requesting user's session and verify both values when the user
returns. Use the backend's credential to fetch the latest status.

Response: `id`, `strategyId`, `workflowHash`, `status`, `approvalUrl` (`https://<deployment>/approve#flofi_dhs_…`, secret in the
fragment), `approvalUrlExpiresAt`, `expiresAt` (15 minutes), `networkEnvironment`, `fundsClass`, `executionPlan`,
`walletNamespace` (`eip155` or `solana`), `requires[]`, `claimed`, `applied`, `statusShared`, `executions[]`,
`executionsVisible`, `note`, `createdAt`.

- FloFi never stores the link. `GET /approvals/{id}` returns `approvalUrl: null`. An idempotent replay returns a fresh 5-minute
  session link for the same PENDING or CLAIMED approval. An APPLIED approval is returned without a link. Terminal approvals return `410 APPROVAL_EXPIRED`.
- Approvals for the same strategy never supersede each other (many users may share one strategy).
- At most 100 open (PENDING or CLAIMED) approvals per project and environment, and 60 created per hour.
- The database binds each approval to its strategy and exact workflow hash; the owner's FloFi workflow must hash exactly to it
  before the proposal is applied.

### `GET /approvals/{id}`

Always computed fresh (lapsed approvals are expired on read). `status`: `PENDING` → `CLAIMED` (a wallet proved ownership) →
`APPLIED` (the proposal is in the owner's FloFi workflow); terminal `EXPIRED`, `SUPERSEDED`, `REVOKED`, `STALE`. While the owner
shares status (`statusShared: true`, off by default), `executions[]` lists the runs whose reviewed workflow hashes **exactly** to
this approval's: `{id, status, reconciled, terminal, errorCode, evidence {environment, outcome, bundleHash} | null, updatedAt}`.
For production approvals, `workflowRun` reports the exact linked run and its per-step state, submissions and evidence summaries
while sharing is enabled. A pending execution or submission can require reconciliation. Use the execution and evidence routes
for the authoritative recorded result. FloFi excludes executions of edited workflows.

### `GET /executions/{id}` and `GET /executions/{id}/evidence`

Only executions of your approvals that their owner shares. Absent, unshared and other projects' executions are all
`404 NOT_FOUND`. Execution: `status`, `provenance`, `reconciled`, `terminal`, `errorCode`, `attentionRequired`, `owner` (the wallet
that claimed and signed), `attempts[] {attemptId, step, state, transactionHash, reconciled, updatedAt}`, timestamps,
`accessBasis: "OWNER_SHARED_WITH_PROJECT"`. `terminal` follows FloFi's canonical run lifecycle: completed, failed and refunded
runs are final, as is a wallet request the owner declined before anything was sent. A run that needs owner or operator
intervention is not terminal. `reconciled` is true only for a completed run with recorded evidence. Evidence: `evidence {bundleHash, environment, outcome, canonical, bundle} | null`
with `reason: "NO_RECONCILED_EVIDENCE_YET"` until reconciliation. `environment` is copied from FloFi's Evidence Bundle and never
upgraded. Never calldata, nonces, Review commitments or journal internals.

### `POST /webhook-endpoints` and `DELETE /webhook-endpoints/{id}`

Body: `{ "url": "https://…", "events"?: [ … ] }` (omitted or empty = every type). The response includes `secret` (`whsec_…`)
**once**; an idempotent replay returns `secret: null, secretAlreadyIssued: true`. At most five active endpoints per project
(`403 FORBIDDEN`, `WEBHOOK_ENDPOINT_LIMIT`). URL rules, signatures and rotation: [WEBHOOKS.md](WEBHOOKS.md). Deleting an endpoint
stops its pending deliveries; its secret is never used again.

## Idempotency

Send `Idempotency-Key: <UUID>` on `POST /strategies`, `POST /approvals` and `POST /webhook-endpoints` (the SDK does this for you).
The header is required with production credentials. Keys are scoped to your project, environment and operation and kept for
24 hours. Persist your own key when a logical request can be retried across SDK calls or process restarts.

| Case | Answer |
| --- | --- |
| Same key, same body | The stored response, with header `idempotent-replayed: true` |
| Same key, different body | `409 IDEMPOTENCY_CONFLICT` |
| Same key while the first request runs | `409 IDEMPOTENCY_IN_PROGRESS` with `Retry-After` (retryable) |
| The first request failed | The key is released; retry freely |

Secrets are never stored in idempotency records: approval links and webhook secrets are omitted, as described above.
`DELETE` is naturally idempotent.

## Limits (plan `free`)

| Limit | Value | When exceeded |
| --- | --- | --- |
| Requests per project and environment | 300 / minute | `429 RATE_LIMITED`, `REQUESTS_PER_MINUTE` |
| Simulations | 30 / hour, plus a per-instance concurrency cap shared by every FloFi surface | `429` `SIMULATIONS_PER_HOUR`; `503 SERVICE_UNAVAILABLE` `SIMULATION_BUSY` |
| Approval creations | 60 / hour | `429` `APPROVALS_PER_HOUR` |
| Open approvals | 100 | `429` `PENDING_APPROVALS` |
| Webhook endpoints | 5 active | `403` `WEBHOOK_ENDPOINT_LIMIT` |

Every `429` and `503 SIMULATION_BUSY` carries `Retry-After` (seconds).

## Errors

```json
{ "error": { "code": "STRATEGY_CHANGED", "reason": "WORKFLOW_HASH_MISMATCH", "message": "…", "requestId": "req_…" } }
```

`code` is a small, stable set. `reason` is the classified engine, gate or limit code behind it. `issues` (when present) are
`{path, rule}` pairs — never your values. Error bodies never contain stack traces, provider responses, SQL, host names, URLs or
secrets.

| HTTP | `code` | Typical `reason` |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | `SCHEMA_INVALID`, `MALFORMED_JSON`, `CONTENT_TYPE_NOT_JSON`, `QUERY_NOT_ALLOWED`, `BODY_NOT_ALLOWED`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID`, `RETURN_TARGET_INVALID`, `SIMULATION_SUBJECT_INVALID`, `SOLANA_WALLET_REQUIRED`, `EVM_WALLET_REQUIRED`, `WEBHOOK_URL_*` |
| 413 | `INVALID_REQUEST` | `REQUEST_TOO_LARGE` |
| 400 | `INVALID_STRATEGY` | `STRATEGY_SCHEMA_INVALID`, engine refusal codes (for example the `SOLANA_LENDING_*` codes above), `TEST_NETWORK_NOT_AVAILABLE` on a public deployment |
| 401 | `UNAUTHORIZED` | `API_KEY_REQUIRED`, `API_KEY_INVALID` |
| 403 | `FORBIDDEN` | `BROWSER_ORIGIN_FORBIDDEN`, `INSUFFICIENT_SCOPE`, `LIVE_MODE_DISABLED`, `WEBHOOK_ENDPOINT_LIMIT` |
| 403 | `MAINNET_DISABLED` | `SANDBOX_TEST_FUNDS_ONLY`, `MAINNET_HANDOFF_DISABLED_BY_POLICY` |
| 404 | `NOT_FOUND` | `RESOURCE_NOT_FOUND`, `STRATEGY_NOT_FOUND`, `APPROVAL_NOT_FOUND`, `EXECUTION_NOT_FOUND`, `WEBHOOK_ENDPOINT_NOT_FOUND`, `ROUTE_NOT_FOUND`, `DEVELOPER_API_NOT_ENABLED` |
| 405 | `METHOD_NOT_ALLOWED` | — (with `Allow`) |
| 409 | `STRATEGY_CHANGED` | `WORKFLOW_HASH_MISMATCH` |
| 409 | `STRATEGY_STALE` | `STRATEGY_STALE` |
| 409 | `IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS` | — |
| 410 | `APPROVAL_EXPIRED` | `APPROVAL_EXPIRED`, `APPROVAL_REVOKED`, `APPROVAL_STALE`, `APPROVAL_SUPERSEDED` |
| 422 | `CAPABILITY_NOT_SUPPORTED` | `WORKFLOW_RUNS_NOT_ENABLED`, `DEPENDENT_AMOUNT_SOURCE_NOT_IMPLEMENTED`, `OWNER_EXECUTION_NOT_IMPLEMENTED`, `FLOW_NOT_ENABLED_IN_DEPLOYMENT`, `SIMULATE_ONE_STEP_AT_A_TIME`, `SIMULATION_LOCAL_FORK_ONLY`, `AGENT_ROLLOUT_NOT_APPROVED` |
| 422 | `REVIEW_BLOCKED` | `REVIEW_BLOCKED` (blockers in `issues`) |
| 422 | `SIMULATION_FAILED` | the flow's classified code |
| 429 | `RATE_LIMITED` | `REQUESTS_PER_MINUTE`, `SIMULATIONS_PER_HOUR`, `APPROVALS_PER_HOUR`, `PENDING_APPROVALS` |
| 500 | `INTERNAL_ERROR` | `INTERNAL_ERROR`, `OUTPUT_GUARD` |
| 503 | `SERVICE_UNAVAILABLE` | `DEVELOPER_STORE_UNAVAILABLE`, `DEVELOPER_CONFIGURATION_INVALID`, `CLOUD_RUNTIME_NOT_CONFIGURED`, `SIMULATION_BUSY` |

Absent ids and ids that belong to another project or deployment get the same `404` body (only `requestId` differs). A
malformed id answers like an absent resource.

## Not in v1 yet

Documented in the build plan and deferred: key introspection (`GET /me`), flat network and asset lists, strategy retrieval, strategy and approval
listing, approval revocation and standalone fresh-link endpoints, event browsing, webhook endpoint listing, in-place secret rotation,
test events and delivery browsing, a usage API, OAuth client credentials and publishable keys.

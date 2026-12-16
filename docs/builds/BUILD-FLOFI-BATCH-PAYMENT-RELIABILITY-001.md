# BUILD-FLOFI-BATCH-PAYMENT-RELIABILITY-001

Draft for owner review on `build/batch-payment-reliability-001`, based on `637be170` (#287). Scope is the existing Batch Payment path. No synchronization with the parallel UX Automation work.

## Incident and findings

The reported conversation lost USDC and the recipient list after a network question. The original code replaced both names with the same model-facing marker. It also closed the local request segment after a free-text agent reply, failed to apply a network answer across an engine draft of transfers, and missed a network placed between the asset and the names. The marker alone does not explain the failure.

Scripted web-agent tests use fixture contacts named Alrimar and Dayane. The request “envia 0.1 usdc para Alrimar e Dayane”, followed by “Arbitrum” and “os dois”, produces one Arbitrum One USDC batch in written order. The mocked Arbitrum execution test credits 100,000 units to each fixture account, for 200,000 units (0.2 USDC) of principal. Fees are separate and use the existing engine. The report of production execution failures had no transaction evidence identifying a specific root cause.

## Changes and execution behavior

- Chat uses distinct conversation-local markers for saved contacts. The model supplies transfer fields and leaves private recipients unset. The existing resolver binds the user's words to the current address book. A stale identity cannot silently fall back to a shorter name. Compatible follow-ups retain the bounded request and its workflow and wallet context.
- Composition handles a common amount, separate amounts, mixed addresses and names, per-person changes and ordinal edits. An equal split must match the total exactly. Ambiguous totals prompt for the distribution.
- Review checks token transfer results, including the existing Ethereum USDT empty return. When whole-batch simulation is unavailable, independent calls alone could reuse the same balance. The fallback now checks cumulative funds and each token call at one block. It still records that whole-batch simulation was unavailable. Arbitrum uses the existing Nitro gas calculation. Required sponsorship must survive preparation.
- Existing wallet authorization remains mandatory. Atomic wallet batches use the existing group ID, cross-tab attempt checks and Web Locks where supported. Rejection, an unknown answer, and a mismatched status have different recovery paths. A missing answer is recovered by observation. Partial or conflicting outcomes require attention. There is no automatic conversion to separate payments.
- Reconciliation binds hashes and execution evidence to the prepared group, uses historical transaction lookup after inclusion, and checks native self-call encoding and code at the receipt block. An incomplete receipt cannot finalize a payment. Every leg must agree before the group advances. Owner-only summaries separate planned principal from observed transfers. Mocked receipts do not link to public explorers.
- The Solana path retains its existing atomic transaction and owner signature. The fee shortfall label uses SOL for lamports. There are no new networks, assets, signing methods, fee policies or production settings.

## Verification

| Check | Result |
| --- | --- |
| Focused Vitest | 121 tests passed across the saved-recipient conversation and three wallet/browser suites. Another 113 passed across Arbitrum preparation, EVM reconciliation, run recovery and Editor presentation. The additional exact-amount Arbitrum case passed alongside both existing recovery variants. |
| Disposable PostgreSQL | The recovered run passed 40 tests across five suites. After the execution edits, 28 tests passed across the four affected EVM, Solana, Editor and MCP approval suites. Counts overlap. |
| Headless Chromium | All five Batch Payment card tests passed. A new browser case passed with the existing Base double. It checked the 0.2 USDC Review before any send, a single atomic wallet request, both encoded calls and recipient balances, and two reconciled payments after reload without another send. |
| Governance | Engineering inventory and impact checked with no unmapped files. Governance-lite and 23 self-tests passed. The staged scan flagged two pre-existing literal test URLs with fake credentials. The fixture now constructs the same invalid URL through the URL API. Its 24 tests and lint passed. |
| Repository gate | Typecheck, lint, production build and 11 schema exports passed. The full unit stage of `pnpm check` exited nonzero with 13,199 passed, 2 skipped and 1 timeout in `mcp/request-facts.test.ts` (repeated swap review). The isolated rerun passed all 9 tests in 5.85 s at the unchanged 30 s timeout. No MCP code changed. |

The initial sandboxed Next.js build received empty TypeScript subprocess output. The same configuration read and build succeeded outside that sandbox. The card tests used bounded local connection probes. The wallet test ran in a separate loopback-only network with PostgreSQL and the synthetic Anvil harness because closed host ports timed out. No browser assertion or repository gate changed for these workarounds. The standalone fork suite and full integrated certification were not run.

## Evidence and limits

The team recovered the prior diffs and tests in place. Chat, transfer payments, wallet execution, workflow, security and frontend specialists reviewed the affected paths across the two sessions. Their findings informed the regressions. Codex reviews are advisory and have no Claude hook ledger.

The tests use scripted responses, disposable PostgreSQL, local wallets and chain doubles. They cannot establish live model behavior, real wallet support, RPC availability, or public settlement. Web Locks coordinate compatible same-origin tabs only. Local storage retains the approval and batch identifiers needed to prevent duplicate prompts after dismissal. A missing historical read can leave a payment unresolved.

No real funds, public transaction, production changes, merge or deployment. Final synchronization and integrated CircleCI certification await owner authorization after the parallel build merges.

# BUILD-BITCOIN-WALLET-002 progress

## Current checkpoint (2026-12-03, session 5)

Branch `build/bitcoin-wallet-002` on `origin/main` `4b546b43` (unchanged upstream). All work is committed in logically separated commits; the
final gates run on the head before the push. One PR will be opened from this branch.

| Workstream | State | Remaining |
| --- | --- | --- |
| A. Purchase reliability | Relay admission/dust/supply checks at authorize, EVM handoff and Solana prepare; no post-signing Solana re-quote (a signed deposit is never discarded). | CircleCI. |
| B. Refund lifecycle and receipts | Distinct refund/observation states; Refunded (not Failed) everywhere; receipts name native BTC purchases "Buy Bitcoin". Review fixes: destination-chain universal refunds settle workflow steps; router refunds no longer claim finality-verified wording; partial outcomes are never announced as "Refunded"; channel "verifying" wording only while observed; MCP observation states aligned with the channels. | CircleCI. |
| C. MCP receipts | Claim-time same-account default; applied-approval consent page; withdrawals use the claimant's proof; strangers learn a taken proposal at once. | CircleCI. Pre-existing gap (owner decision): a user-funded run never applies its handoff; after the 600 s claim window the handoff is EXPIRED and immutable (trigger `MCP_HANDOFF_TERMINAL`), so its consent cannot be repaired without a lifecycle change or a migration. |
| D. Icons and layout | Local Bitcoin SVG; one-line receipt network row; Buy Bitcoin naming. | CircleCI. |
| E. KAN-32 | `649d5ce2`; storage 15/15 and six consecutive failover runs 5/5 on the final code. | CircleCI. |
| F. Native wallet | 0041 Release A (AGPL header, digest `135b284c…`, ledger pin `8e23f265…`); links used only with the runtime grants; fresh sign-in for durable links; wallet actions behind the beta gate. | Spending/BTC-origin blockers unchanged (below). |

Evidence before the batch-2 fixes: `pnpm check` green; PostgreSQL migrations/certificates/privileges 19 files/109 tests and application 38 files/308
tests; browser default-product-2 114/114, universal-bridge 13/13, mcp-in-chat 26/26, mcp-embedded-signing 5/5, default-product-1 87 passed with 2
`build009` failures that need a live LI.FI quote (the private namespace has no internet). After the batch-2 fixes: channel/platform/domain/
dashboard unit suites 3,738 passed; migration suites 26/26; workflow-run suites 47/47 (incl. destination-chain refund). Final-head gates: see
the PR.

Specialist reviews on the committed head: flofi-security (3 low, fixed), flofi-bridge (3 low: 2 fixed, dust-on-expected-output documented),
flofi-mcp (low fixed; medium pre-existing gap documented), flofi-data-privacy (4 low, fixed), flofi-channels (1 medium + 3 low, fixed),
flofi-workflow (2 medium + 3 low: fixed except "unshared run reads FAILED", a privacy wording choice left for the owner).

Blockers (Workstream F spending): no verified inscription/rune-bearing output classifier is configured (needs an owner decision on a provider and
production configuration), durable outpoint reservations and a reviewed broadcast/reconciliation lifecycle are not built, and hosted Privy
Bitcoin provisioning/export and UniSat extension acceptance are unverified. BTC-origin routes depend on the same send path and stay unavailable.

Next exact step: final-head gates, push, open the PR, certify its exact head on CircleCI, and read every failing job before any further push.

## Earlier checkpoints

## Current continuation matrix

Branch `build/bitcoin-wallet-002`, HEAD `649d5ce2` at recovery, empty index. GitHub confirmed `main` at `4b546b43` with passing CircleCI certification and no remote build branch or PR. The isolated main-source export and baseline MCP reproduction are available locally. No previous test runner appeared in the task sandbox. A later host check confirmed two earlier disposable PostgreSQL instances. This run uses its own loopback instance.

| Workstream | Implementation and evidence | Remaining work or blocker |
| --- | --- | --- |
| A. Purchase reliability | `f5c1f53c` and pending router edits enforce Relay quote admission, exact reviewed input and script-specific dust. The incident fixture passed and preserves independent finality. Structured amount limits and explicit refund impossibility are mapped. | Relay quantifies neither the historical fill decision nor an authoritative future fill threshold. `/quote/v3` requires authenticated provider integration before the February 2027 v2 retirement. |
| B. Refund lifecycle | Working router, workflow and receipt changes distinguish pending delivery, Relay processing, refund reports and confirmed refunds. The retry-to-pending replay now returns to attention when overdue. Workflow settlement requires the matching terminal state, source finality and a valid refund reference. | Complete browser verification and review final-commit evidence. |
| C. MCP receipts | Unchanged main reproduction was recovered. Working changes preserve explicit opt-outs, verify requester and proof scope, and persist the receipt-only page's consent update. Full affected MCP PostgreSQL run passed 26 cases before the latest stale-proof hardening. | Recheck current PostgreSQL and browser profiles. Hosted cross-site Flight and OAuth cookies still require a top-level receipt handoff when unavailable in the iframe. Historical recovery requires the originating OAuth browser cookie. |
| D. Icons and layout | Existing local Bitcoin SVG now resolves for native BTC and Bitcoin. A mobile receipt regression uses the real presentation components. | Run the guarded browser fixtures on the refreshed bundle. An earlier browser start hit a busy loopback port. |
| E. KAN-32 | `649d5ce2` corrects advisory-before-row ordering. Independent review correlated PostgreSQL `40P01` with lease release and retained owner/fence protection. Recovered PostgreSQL evidence has 20 passing cases and five consecutive failover runs. | Exact PR-head certification. |
| F. Native wallet | Current Dashboard can prove a UniSat Native SegWit payment address, display its QR, address, balance and history, or request a user-controlled Privy wallet. Optional 0041 adds unique external wallet association. Disposable PostgreSQL verified schema 40 compatibility, schema 41 proof replay, tenant and account isolation, and deletion. Eligible-output reading, bounded PSBT planning and signed artifact verification have offline fixtures. | Hosted provisioning, export and browser-extension acceptance remain unverified. No verified tip-bound classifier for asset-bearing outputs is available. Spending also needs durable outpoint reservations, a reviewed signing/broadcast lifecycle, independent settlement and route-by-route BTC-origin integration. Those routes remain unavailable. |

The focused unit reruns passed 83 and 20 cases. CI tooling passed 347 self-tests. Ownership and diff checks passed. The previous full run reached unit tests and exposed 12 failures. The fixes cover those failures, and the next full run found one unused prop, now corrected. The current local gates are running. No production configuration, migration, fee policy or funds were changed. Optional 0041 is Release A and leaves schema 40 operational. Release B needs owner-managed activation and a reviewed least-privilege policy. Next, finish the guarded browser profiles on the new build and record the single PR and CircleCI revision.

### Resumed checkpoint

Branch `build/bitcoin-wallet-002` at `649d5ce2` with 85 unstaged tracked files and 10 untracked files. GitHub compares `main` as identical to `4b546b43` and reports no build ref or PR. The CircleCI ledger passed on `main`. Schema 0040 remains the latest migration. The existing main source export and local test logs are available in `/tmp`. No previous process was visible in the task sandbox.

| Workstream | Recovered implementation and evidence | Remaining work |
| --- | --- | --- |
| A. Purchase reliability | `f5c1f53c` and pending router edits validate Relay quote admissions, exact deposit input and recipient-script dust. Existing fixture evidence covers an exact deposit followed by provider refusal and verified refund. | Relay documents separate quote and fill thresholds without exposing its historical solver decision. Review admission checks and run browser certification. |
| B. Refund lifecycle | Working changes cover independent delivery, confirmations and refund evidence in the router and receipt surfaces. The recovered logs show focused unit and PostgreSQL passes. | Review identified generic attention state for known pending workflow phases and incorrect MCP panel status for batch refunds. Fix those projections and run browser checks. |
| C. MCP receipts | The clean main replay passed its regression reproduction. The working patch passed 13 targeted PostgreSQL tests, and a later channel run passed 21 PostgreSQL tests. | Verify applied approval recovery with partitioned wallet proof and both consent paths in browser. |
| D. Icons and layout | Shared local Bitcoin SVG, Buy Bitcoin labels and responsive receipt rows are wired. Recovered asset and channel checks passed. | Run desktop and mobile browser checks. |
| E. KAN-32 | `649d5ce2` aligns renewal and release with the purge guard lock order. Recovered evidence includes PostgreSQL `40P01`, repeated API failover success and an injected release-abort regression. | Specialist is verifying the recovered fix on a disposable database. |
| F. Native wallet | The Dashboard supports one proven Native SegWit payment address at a time, address QR, individual confirmed/pending balances and history. The code has PSBT planning and verification primitives. | Durable association, independent eligible UTXO reads, reservations, reviewed signing and broadcast, independent finality, BTC-origin routing and surface parity remain unfinished. Hosted Privy/UniSat acceptance is outstanding. |

The ownership guard passed. The previous `pnpm check` passed typecheck and lint, then Next.js failed to read TypeScript configuration. The same compiler emits valid JSON when invoked directly, whereas even a minimal Node child capture returns empty output under the sandbox. The ordinary check is running outside that sandbox with the repository’s gates intact. No production configuration, migration, fee policy or funds were changed. Next, resolve pending workflow presentation and applied MCP receipt recovery findings while the gates run.

### Active checkpoint

Branch `build/bitcoin-wallet-002` at `649d5ce2` with working changes. GitHub confirmed `main` at `4b546b43` and no remote ref or PR for this build. The prior checks for `main` are recorded below. A fresh baseline was exported from that SHA to `/tmp` without another Git worktree. Schema 0040 remains the latest migration. No migration, production configuration or fee-policy changes were made.

| Workstream | Verified implementation and evidence | Remaining work |
| --- | --- | --- |
| A. Purchase reliability | Commit `f5c1f53c` and follow-up checks enforce Relay quote admission, exact reviewed input, and dust on the quoted output for the recipient script. EVM handoff and Solana pre-broadcast refresh can refuse a changed quote without sending. The fixture reproduced the incident refund after the exact input was paid. | Provider documentation confirms separate quote and fill refusal codes. The incident's internal solver decision and any unpublished minimum need Relay evidence. Relay has scheduled `/quote/v2` retirement for February 23, 2027. |
| B. Refund lifecycle | Universal lifecycle now separates processing, source finality, observed BTC and confirmation count, expected/reported/refund pending, and verified refund. Specialist checks passed 277 focused bridge/lifecycle/receipt cases and 100 authoring/Canvas/channel cases after the `processing` scope fix. Two PostgreSQL workflow cases proved a refund records source and refund hashes, supplies no funding for a successor and cannot reopen the signed step. | Browser checks and exact-head certification. |
| C. MCP receipts | Unchanged `main` application source on loopback showed that an unchecked choice before requester resolution persisted after the same account resolved and the run reconciled. The signing digest was consumed on apply and the attempted consent change returned `HANDOFF_NOT_FOUND`. The branch passed 13 PostgreSQL cases including scoped consent, both tools, the verified direct EVM swap fee, and no new sends. Existing user-funded groups carry gas at group level. | Browser coverage for cookie-present and wallet-proof plus explicit consent/opt-out. Historical single-flow results retain their existing summary and receipt link. Exact approval binding is required before adding detailed disclosures to the legacy fallback matching. |
| D. Icons and layout | Shared BTC and Bitcoin identity uses the existing local SVG. Buy Bitcoin copy and receipt network layout are updated. Focused asset and authoring checks passed. | Run visual browser regression and record mobile evidence. |
| E. KAN-32 | Commit `649d5ce2` aligns expiry updates with the purge guard's advisory lock and retains owner/fence checks. Recovered log confirms PostgreSQL `40P01`, 15 storage cases and five consecutive failover runs. An additional injected-abort case passed on disposable PostgreSQL 18.6. | Exact-head certification. |
| F. Native wallet | Bitcoin Mainnet Native SegWit wallet UI provides verified UniSat session association, Privy provisioning/export through the pinned SDK, and address/QR/balance/history. External account or chain changes hide the previously connected receive address. The reviewed PSBT planner and verifier are local primitives and have no spending entry point. | Hosted Privy provisioning/export and UniSat extension acceptance, durable association and outpoint reservation, eligible read and asset-bearing outpoint protection, reviewed signing and broadcast, independent reconciliation, supported BTC-origin routes and full surface parity. |

Specialists reproduced refund projection and presentation errors, stale proof and consent issues, a disconnected-wallet receive-address issue and a bounded coin-selection gap. Corrections landed in the working tree. `agent_guard.py check` passed with no unmapped maintained sources. The next steps are the normal application gates, the guarded browser profiles for Bitcoin and MCP, specialist review at final code, and delivery from the existing branch.

### Continuation checkpoint

Branch `build/bitcoin-wallet-002` at `649d5ce2`. The index was empty with 78 modified tracked files and nine untracked files. GitHub still reports `main` at `4b546b43`, which includes PRs #269 and #270 and has a passing CircleCI ledger. The build branch has neither a remote ref nor a PR. The previous detached baseline path no longer exists, and no previous test process is visible. Schema 0040 remains the latest migration on main. No production changes were made.

| Workstream | Recovered implementation and evidence | Remaining work and blockers |
| --- | --- | --- |
| A. Purchase reliability | `f5c1f53c` adds Relay quote refusal and Bitcoin output policy. The recovered bridge review recorded 84 focused tests and identified a false refusal when expected output is standard but the slippage floor is below dust. | Resolve the false refusal, verify provider input minima and retain the evidence limit on Relay's internal fill-time decision. |
| B. Refund lifecycle | Working changes cover Relay status, independent observations, scheduling, canonical states, Canvas, receipts, chat and channel copy. | Verify refund links, amounts, fees, state consistency and browser behavior against the working changes. |
| C. MCP receipts | Working changes add refreshed requester identity, an applied-approval sharing action, receipt evidence and PostgreSQL cases. The recovered application typecheck failed on this area. | Fix compilation, reproduce against main, verify embedded vs top-level consent and requester isolation, then exercise both MCP tools. |
| D. Icons and layout | Working changes use the existing local SVG in shared identities and adjust network rows, purchase copy and browser assertions. | Check remaining direct fallbacks and mobile receipt layouts. |
| E. KAN-32 | `649d5ce2` corrects PostgreSQL lock ordering. The prior session reproduced `40P01` and stale lease ownership on main, then passed all 15 storage cases and five consecutive API failover runs on disposable PostgreSQL. | Review the committed fix and cover the eventual PR head through CircleCI. |
| F. Native wallet | Working changes implement Privy and UniSat account plumbing, address/QR/balance/history UI, proof and read tests, plus disconnected PSBT planner/verifier source. | Verify wallet boundaries. Spending still lacks eligible UTXO reads, durable reservation, broadcast, reconciliation and surface integration. BTC-origin routing remains disabled. No wallet migration has been allocated. |

The ownership check found two unassigned spending source files. Bridge, MCP and wallet-execution reviews are in progress. The next steps are to restore typecheck, reproduce the consent regression using main source, and run focused PostgreSQL and wallet checks.

### Recovered checkpoint

The existing branch is `build/bitcoin-wallet-002`. At takeover, HEAD was `f5c1f53c` on `4b546b43`. GitHub confirmed `main` at `4b546b43`, including PRs #269 and #270. The existing CircleCI workflow on that SHA passed. GitHub returned no PR for this build branch. The index was empty, with 35 unstaged tracked files and no untracked source files. A clean detached baseline already exists at `/tmp/flofi-002-main-baseline` on `4b546b43`.

| Workstream | Recovered implementation and evidence | Remaining work |
| --- | --- | --- |
| A. Purchase reliability | `f5c1f53c` validates Relay quote input and recipient-script dust. Inherited router edits add refund-status cases. Existing Relay docs and read-only probe script were recovered. | Verify provider minimum semantics and incident attribution, and test the review and signing boundaries. |
| B. Refund lifecycle | Inherited changes span router service, canonical lifecycle, Canvas, receipts, chat, channels, MCP and localized copy. | Check claims against independent evidence, finish pacing and receipt coverage, and run browser tests. |
| C. MCP receipts | Inherited MCP/platform edits describe refunds. Baseline approval UI and sharing logic are unchanged. The signing-session digest is consumed at apply, while the chat checkbox still relies on it. | Reproduce on the baseline and repair scoped consent updates and stale default handling. Verify canonical receipts via both existing tools. |
| D. Icons and layout | A licensed local Bitcoin SVG exists and the Address Book already uses it. Shared BTC and Bitcoin identity resolution and receipt layout remain unfinished. | Wire the shared asset, verify identity/receipt layouts, and check localized action labels. |
| E. KAN-32 | No inherited lease edits. Jira identifies contention after concurrent `begin`. The lease update's row-before-advisory order can deadlock against the acquire transaction's advisory-before-row order. | Prove the cycle in PostgreSQL, align lock ordering, and repeat failover checks. |
| F. Native wallet | Repository capability remains Bitcoin destination-only. No wallet implementation was recovered. | Validate provider capability, then implement the supported wallet and execution paths with ownership and spend controls. |

`agent_guard.py check` passed before edits. The impact report was recorded and selected bridge, MCP and infrastructure reviewers began. The previous session left a disposable PostgreSQL cluster and log. No previous test pass for the dirty build tree was verified. The branch has no CircleCI certification evidence. Schema 0040 remains the latest migration in the verified repository. No production changes were made.

The next step is to reproduce the MCP signing-session consent failure on the existing baseline while the PostgreSQL lease investigation proceeds.

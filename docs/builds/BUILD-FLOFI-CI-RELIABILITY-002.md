# BUILD-FLOFI-CI-RELIABILITY-002

Base `da33956e` includes #397 (CI reliability), #398 (execution consistency) and #399 (UFA-007). No checkout, gate, job, profile, dependency, approval, runtime setting, migration, transaction or fee change. Normal release only.

## December 29 reports

- **KAN-159.** A plan and Guardian CREATE shared a turn. Discovery ran before the new position existed and separate model prose could promise a follow-up. Matching liquidity and fee calls now explain in EN/PT that monitoring is absent and must be requested after deposit. The owner must confirm the new card. FEES_USD and COLLECT support fee monitoring and preparing collection. Bridge and swap require separate requests. No stored follow-up or recipe change. Standalone discovery still handles missing positions.
- **Orca.** A 1 USDC maximum with 0.001 SOL could use about 0.0955 USDC at the reported price and range. The compact cards lacked the comparison. Review shows both limits and simulated deposits, warns when the simulation wallet cannot cover a limit and explains a reduction above 10% on either side. The wallet snapshot is not a reservation-adjusted balance. UFA checks and fee reserves remain separate. No live transaction replay.
- **Execution.** Reproduced a failed manual observation overlapping the post-signature follow. A later same-run reconciliation left the store error visible. Read failures now belong to unresolved runs and request refusals to their Review key. Independent errors and authoritative results remain. No production trace to identify the precise failed call in the screenshot.
- **KAN-160.** The cross-visit history pointer treated a completed conversation as an explicit reopen. Retire that pointer on completion. Keep the local Canvas and evidence available behind Home. Explicit Recents, links, reload, logout, pending and unverified recovery retain their paths. Old pointers written before this update can still be read once.

## Browser inventory

Compared the e2e spec basenames with runner arguments and referenced Playwright testMatch lists. All 62 remain on disk. Classifications refer to the current regression value of each file, without claiming every historical assertion is equivalent. No wholesale activation or deletion.

| Classification | Evidence and disposition | Files without .spec.ts |
| --- | --- | --- |
| Critical and unique | Moved the compatible assertions into release-financial-provenance in five existing profiles. Check the borrowed output reference, all five calls and limits, swap quote terms, Orca simulated amounts against both caps, and exact bridge approval and expiry. The older execution portions expect MOCKED authorization, which the app refuses. | `lending-composition`, `jupiter`, `solana-devnet`, `solana-liquidity`, `router` |
| Covered | release-provenance and release-financial-provenance exercise the corresponding economic projections and refusal to authorize. Original simulated execution scripts are historical. | `supply`, `withdraw`, `cloud-runtime`, `ethereum-sepolia-transfer`, `robinhood-transfer` |
| Covered | uniswap-liquidity-continuation and liquidity-position-management cover approval and position lifecycle. cross-chain-liquidity and its recovery spec cover funding. | `uniswap-liquidity` |
| Covered | acceptance-workflows, auth-wallets, execution-continuity and universal-bridge cover wallet changes, isolation, lost responses and bridge authoring. | `bridge`, `journey` |
| Covered | canvas-ux, canvas-corrections, canvas-workflow-ux, amount-shortcuts, build-roundtrip and contextual-proposals cover editing, setup and pending proposals. | `build-identity`, `build-ux-001`, `canvas-action-setup`, `card-amount-review`, `contextual-proposal`, `workflow-composer` |
| Covered | simulate-review-acceptance, simulate-panel-disclosure and chat-review-overflow cover approval terms, disclosure and wrapping. | `simulate-product-workspace`, `simulate-review-polish` |
| Redundant | Repeated layout and cleanup checks overlap editor-redesign, visual-shell, canvas-ux and ux-polish-004. | `composer-product-cleanup`, `dark-product-palette`, `simulate-cleanup`, `token-pill-containment` |
| Obsolete | Assertions depend on former Build geometry, Dashboard, drawer, stage navigation, mascot or header controls replaced in V2. | `build-empty-mascot`, `build-layout`, `dashboard-foundation`, `narrow-conversation-plan`, `navigation-drawer`, `secondary-workspaces`, `settings-ambient-light`, `shell-cleanup`, `shell-navigation-refinement`, `simulate-shell`, `stage-workspace-layout`, `workflow-save-environment` |
| Exploratory or manual | Local timing, diagnostic or screenshot capture. | `ci-layout-diagnostic`, `history-receipt-evidence`, `loading-performance`, `navigation-performance`, `ux-refinement-evidence` |
| Exploratory or manual | Isolated fork and worker exercises. Preserve adverse and lost-response assertions for controlled investigation. CI uses synthetic-fork-provenance, composition-provenance and fork suites. | `composition-adversarial`, `composition-fork`, `composition-recovery`, `liquidity-fork`, `liquidity-recovery`, `mode-a-adversarial`, `mode-a-fork`, `mode-a-recovery`, `mode-b-adversarial`, `mode-b-fork` |
| Unstable, requires correction | Historical selectors, header, network and card assumptions need V2 fixtures before reactivation. Keep provider rebinding, amount invalidation and picker assertions. | `canvas-navigator`, `card-numeric-entry`, `simulate-workflow-canvas`, `stocks-pool-authoring`, `theme-amount-display`, `token-picker`, `wallet-provider`, `wallet-selector` |
| Unstable, requires correction | Recovery or chain-change cases rely on an older executable testnet Review. Port the unique cases to an execution-capable closed fixture. | `ethereum-sepolia-supply`, `supply-recovery` |

## Coverage and cost

KAN-158 stays open. Strengthened three-step lending, EVM bridge, Solana swap and Orca Review checks, compound authoring, failed observation and completed visit recovery. Existing chat-sequence, wallet, Guardian, automation and delegated profiles continue. Mixed recipient journeys, every wallet/entry combination, live model interpretation, hosted history and two consecutive unaided beta runs remain team acceptance. No new Bitcoin or UFA browser journey.

#397 measured 14.3 min on one green revision. The unchanged balancer estimates 488–489 seconds across twelve shards. New assertions reuse existing journeys. No new browser startups or timing extrapolation. CircleCI duration and measured spread belong to the PR revision after publication.

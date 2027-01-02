# FloFi engineering agents and regression contracts

This is repository engineering infrastructure. The 19 custom Codex agents review
changes; they do not participate in end-user transactions. Deterministic tests
remain the product evidence, and CircleCI remains the certification authority.
Claude Code uses 19 generated Read-only twins (no shell) of the same roles and
contracts; see [the Claude Code guide](CLAUDE-CODE.md).

Resolve current capability claims from the source, runtime gates and regression
contracts. An earlier cross-domain audit and its evidence are in the
[Agent Evolution build report](BUILD-FLOFI-AGENT-EVOLUTION-001-REPORT.md). The
historical expansion to 29 reference skills is in
[BUILD-FLOFI-SKILLS-EXPANSION-002](BUILD-FLOFI-SKILLS-EXPANSION-002-REPORT.md).

The [maintenance report](BUILD-FLOFI-ENGINEERING-MAINTENANCE-001.md) covers the current 32 reference skills, review selection and local handoff format.

## Application map

Paths below are relative to [apps/reference-dapp](../../apps/reference-dapp).
Use the live V2 components for visual decisions, including spacing, type, icons
and focus states. Ignore historical boards, screenshots and rollback snapshots.

| Boundary | Start here |
| --- | --- |
| Web | `/` landing, `/login` Privy, `/app` Chat. `src/app/(product)/layout.tsx` selects `src/appv2/shell.tsx`. Use `src/appv2/tokens.css`, `src/appv2/icons.tsx`, colocated modules, `src/appv2/locale.tsx` and `src/i18n/pt-appv2.ts`. Check both themes and the sidebar drawer at ≤900px. |
| Authoring | `src/appv2/start.tsx` and `src/appv2/editor.tsx` present the conversation and optional Canvas. Add step uses the shared `src/components/workflow-canvas.tsx`. Keep Chat, Canvas and MCP on the same workflow and review lifecycle. |
| Assistant | `src/server/copilot-agent.ts` runs the model. `src/platform/tool-catalogue.ts` has one row for each tool, with its surfaces, confirmation and privacy, and `src/platform/tool-outputs.ts` what each chat tool answers a model. `src/domain/agent-typed.ts`, `automation-rules.ts`, `guardian-spec.ts`, `account-actions.ts` and `guided-flows.ts` read its calls. `src/state/flofi-conversation.ts` and `src/channels/core/conversation.ts` perform them. Rules: [ADR-0011](../adr/ADR-0011-agentic-conversation.md) and the [ai-orchestration skill](../../skills/engineering/ai-orchestration/SKILL.md). |
| Assistant's documents | `src/knowledge` keeps published documentation in PostgreSQL (`sources.ts` lists the pages, `notes.ts` is FloFi's own text), `backend/knowledge-worker.ts` reads it, `src/server/copilot-knowledge-tool.ts` searches it and `src/domain/document-citations.ts` checks what a reply cites. Off without `FLOFI_KNOWLEDGE`: [build record](../builds/BUILD-FLOFI-AGENTIC-RAG-001.md). |
| Accounts and activity | Sidebar wallet and Settings, `/app/dashboard` Portfolio and history, `/app/workflows` saved plans, `/app/automations` rules. `src/accounts` manages sessions. Keep consent and Cloak controls scoped to the current identity. |
| Proposals | See `src/domain`, `src/engine`, `src/automations` and `src/channels`. Telegram and Chat can prepare proposals. Scheduling or opening one never grants wallet approval. `/approve`, `/mcp/approve` and `/connections` have their own presentation outside V2, except an automation proposal's review on `/approve`, which V2 draws. |
| Providers | Start with the capability registry and deployment gates. Check Bitcoin separately from EVM, Nora Finance in `src/domain/nora-brs.test.ts`, Cloak in `src/privacy` and the [CoinGecko guide](../../README.md#coingecko-and-solana-market-intelligence) for market data. Observations convey no execution rights. |
| Services | Vercel serves Next.js. The embedded backend or separate Railway API handles requests. Railway worker handles durable jobs. See `backend/`, [cloud runtime](../../packages/cloud-runtime) and [cloud runbook](../deploy/CLOUD.md) for Neon PostgreSQL, migrations and environment separation. Never edit applied migrations. |
| Networks | Who each EVM network is, what it can run and how to add one: [NETWORK-ONBOARDING.md](NETWORK-ONBOARDING.md) |
| Portfolio, yields and conditions | One snapshot for every surface, yield markets and nested conditions: [DEFI-INTELLIGENCE.md](DEFI-INTELLIGENCE.md) |
| Backtests | A recurring purchase on past prices, compared and changed in the chat, then proposed as it was tested. Start at `src/server/copilot-backtest-tool.ts` and `src/domain/backtest.ts`: [build record](../builds/BUILD-FLOFI-STRATEGY-INTELLIGENCE-001.md) |
| Spendable balance | What can be used of each balance and why the rest cannot. Start at `src/domain/spendable-balance.ts` and `src/server/wallet-holds.ts`: [build record](../builds/BUILD-FLOFI-UFA-002.md) |
| Where a request is paid from | A request with no network, token or in dollars, and the one balance that covers it. Start at `src/domain/financial-intent.ts` and `resolveSourceAsked` in `src/domain/copilot-conversation.ts`: [build record](../builds/BUILD-FLOFI-UFA-003.md) |
| Several balances for one request | The plan that completes a payment, deposit, swap or bridge, and the run that holds it. Start at `src/domain/funding-plan.ts` and `src/workflow-runs/funding-reservation.ts`: [build record](../builds/BUILD-FLOFI-UFA-004.md) |
| What a plan is held to | The terms its owner agreed to, kept with the run, and the question when a step becomes worse. Start at `src/domain/authorization-terms.ts` and `src/workflow-runs/run-authorization.ts`: [build record](../builds/BUILD-FLOFI-UFA-006.md) |
| Target allocations | A portfolio against the owner's percentages: compared, tested on past prices, rebalanced with swaps and watched. Start at `src/domain/portfolio-allocation.ts` and `src/server/copilot-allocation-tool.ts`: [build record](../builds/BUILD-FLOFI-STRATEGY-INTELLIGENCE-002.md) |
| Position Guardians | Loans, pools, stablecoins, yields, idle balances and fees watched one by one, and prepared workflows: [POSITION-GUARDIAN.md](POSITION-GUARDIAN.md) |
| Buying crypto with money | Add funds with PIX through a provider, followed until the transfer is on the network. Off by default. Start at `src/ramp/providers.ts` and `src/ramp/service.ts`: [RAMP.md](../deploy/RAMP.md) |
| Delivery | [CircleCI](CI.md) certifies PR heads and actual main commits independently. GitHub Actions syncs certified main to staging. Deployment, staging sync and the [V2 rollback](../deploy/RELEASE-V2-OFFICIAL.md) are separate from implementation authority. |

## Ownership and review

[COVERAGE.md](COVERAGE.md) is the generated module/owner/dependency/test matrix.
[coverage.json](coverage.json) enumerates each maintained source file, primary
owner, known domain dependencies, representative suites and explicit evidence
gaps. Static assets, migrations, route entry points, scripts and platform configs
are included. Documentation, test fixtures and vendored legal material are
outside the production inventory; existing governance/tests still protect them.
Published machine-readable API/security contracts under docs/ are included too.
Unknown new roots are included by default, so adding a new API/service cannot
silently inherit a permissive directory ownership rule.

The specialties cover swap, bridge, lending, liquidity, transfers/payment journeys,
workflow, chat, MCP, channels, wallet/execution, security, developers, automations,
frontend UX, admin/analytics, data/privacy, infrastructure/CI, protocol integrations
and payments/billing. MCP protocol/authentication and channel delivery have distinct
owners. Adjacent responsibilities are coordinated through the module dependencies.

In a trusted Codex project, start a new session at the repo root:

```sh
python3 scripts/agent_guard.py check
python3 scripts/agent_guard.py impact --base origin/main
```

Ask: “Review this change with the affected FloFi specialists from the impact
report. Include flofi-workflow for shared core; keep at most three subagents
active. Return reproducible defects and evidence gaps.” Codex can spawn the
named project agents. Batch reviews when there are more affected domains than
slots. Do not launch 19 reviews for every edit. Assign disjoint file ownership
before authorizing edits; the main agent resolves integration conflicts.

For each selected specialist, provide the merge base, its relevant changed
paths and diff, and `python3 scripts/agent_guard.py domain <domain> --base origin/main`.
That report is focused on the change (why the domain is selected, its tier, the
touched modules with their suites and gaps, and totals for the rest); `--full`
adds the complete contract. `impact` splits the selected domains into `must-review`
and `dependency-only` tiers. One round reviews the first tier and the `requiredBoundaries`
in parallel; the `optional` ones join only when the diff changes something they use. A coverage.json edit selects only
the module records that differ from the base revision's manifest; when that
cannot be bounded every module is selected and the reasons say
`manifest fallback:`. Details: [Claude Code guide](CLAUDE-CODE.md).
Send only the selected guidance and suites needed for that review. CircleCI publishes the
[Agent Evolution](AGENT-EVOLUTION.md) report of every PR: mention in the PR only a stale claim or an open gap it led to.

Read `directOwners`, `requiredBoundaries`, `sharedFinancialSources`, the tier reasons and `unlinkedTests` together.
A source selects the primary owner and the module's explicit dependencies once. Shared financial core still
expands across actions and consumers. The six Jupiter Perpetuals package files have dedicated owners and
integration reviewers. A shared IR or registry change still gets the wider review.

A mapped test keeps the module's full review assignments by default. A reviewed list in
`suites.<id>.reviewers` narrows dependencies to those specific readers (for example transfers for a
Batch Payment receipt), keeping all primary owners and linked isolation and authority boundaries. Shared
financial tests also reach workflow, security and wallet execution. The focused test-only report lists
the changed suites. Unlinked tests remain visible, including test harnesses. Check a matching source
sibling or ask infrastructure to route a missing owner. Assign additional specialists when the diff
shows a boundary outside the mapping. Only the full deterministic suite establishes test results.

Skill guidance travels with its manifest. `impact` and `domain` give direct guidance paths and just
the IDs of related skills. The standalone skill selector lists potential readers. Use the impact
report for review assignments. An instruction file, or what all 19 role definitions share, selects by its
[changed lines](CLAUDE-CODE.md), never all 19 for an administrative edit.
The impact command compares the explicit
base's merge-base to the working tree, including new untracked files; it never
fetches or changes branches. It is advisory selection, never a CI test filter.
CI continues to run the existing complete required suites on every PR.

These definitions follow the officially supported
[project-scoped custom-agent format](https://learn.chatgpt.com/docs/agent-configuration/subagents).
They inherit the parent model, permissions and tool configuration. Project config
bounds concurrent subagents to three. Root AGENTS.md requests selective delegation;
nested Next.js instructions and CLAUDE.md remain applicable.

Validate the installed harness, separately from CI:

```sh
codex --version
python3 scripts/verify_codex_agents.py
```

The probe uses a disposable Codex home and a rejecting loopback endpoint. It
inspects the actual spawn tool schema for all 19 names/descriptions, without a
model response, external AI service, credentials or financial operations. The
CLI's intentional HTTP rejection is not an agent/model test. The command fails
if the installed CLI cannot discover the roles. Verified with Codex 0.170.0.
Project trust/managed settings can restrict availability; do not weaken them.

## Resume a build across assistants

Use one build ID throughout a dedicated branch. Set `FLOFI_REVIEW_BUILD` and, for another comparison
ref, `FLOFI_REVIEW_BASE` before starting Claude so hooks see them. Defaults are the branch and
`origin/main`. Run from the same worktree. Keep local snapshots private because they name files and sessions.

```sh
umask 077
handoff=$(mktemp)
python3 scripts/agent_guard.py handoff --base origin/main > "$handoff"
```

Add `--session ID` for each relevant Claude ledger if needed. Fill the JSON `notes` arrays with the
approved scope, completed work, independent reviews and their reviewed commits, test commands and results,
open findings, PR URL and certification SHA/status, and exact remaining steps. Keep credentials, prompts,
raw logs and personal data out. Give the next local session the file path. Do not publish this file.

```sh
git status --short --branch
git diff --stat
git diff --cached --stat
python3 scripts/agent_guard.py handoff --base origin/main --resume "$handoff" > "$handoff.next"
```

Refresh into a different private file. The command checks worktree, branch, build and merge base,
recomputes Git state, reviewer bindings and gates, then carries forward only session references and
manual notes. Investigate changed files even when their names are unchanged. If scope changed, take
a new snapshot and reconcile notes manually. Verify the PR and CI against the actual head before
acting. Codex findings are recorded as manual notes. They never become hook-observed Claude reviews.
Run the normal checks on the final candidate. [Evidence rules](CLAUDE-CODE.md#lifecycle-ledger)

## Engineering skills

[skills/](../../skills/README.md) holds versioned network, protocol, operation and engineering knowledge. `impact`
and `domain` list skills for changed paths. Main gives each read-only specialist the relevant `SKILL.md` paths and
its focused domain report. `skill_registry.py select --task "MCP authentication regression"` can select guidance before work
creates a diff. `check` validates the shared reference registry offline, and `skill_registry.py check-upstream --fetch`
observes changes in the linked public sources for normal review.
The [weekly maintenance procedure](AGENT-EVOLUTION.md) combines those results with
the local inventory, coverage gaps and twin parity.

## Maintaining the contract

When adding or moving a maintained file, explicitly update its module's `sources`
in coverage.json. Review its primary domain and dependencies. Add exact suite
paths with their existing certification stage, or describe the missing coverage
in `gaps`. A new domain concern must receive deliberate ownership; do not blindly
auto-generate assignments. Deletion of a mapped source or suite also requires a
reviewed inventory update. A file cannot have multiple primary owners.

For new required regression contracts, add the suite ID to `requiredUnitSuites`
or `requiredPostgresSuites`; keep these suites unconditional and free of owner/provider
credentials. Regenerate the readable matrix and run the guards:

```sh
python3 scripts/agent_guard.py report > docs/engineering/COVERAGE.md
python3 scripts/agent_guard.py check
python3 -m unittest discover -s scripts -p 'test_ci_*.py'
python3 -m unittest discover -s scripts -p 'test_governance_lite.py'
python3 scripts/governance_lite.py
```

Run only the Vitest suites and browser specs the change affects during development.
CircleCI runs typecheck, lint, build, schema drift and the complete suites on every
PR and verifies the required ones over their shard reports (`verify-results
--shard-report`). Use disposable loopback PostgreSQL and the closed replay, fork and
guarded browser runners to diagnose a concrete failure. Never substitute public
providers or wallet funds for a missing local fixture.

## Automatic protection and evidence limits

| Mechanism | Runs automatically | What it establishes |
| --- | --- | --- |
| Agent TOML and ownership guard/self-tests | Existing Governance/Contracts CI | Exact 19-agent schema, bounded pool, complete explicit maintained-file inventory, valid dependencies, extant suites/gaps and current matrix |
| Registry regression | Existing unit run | Every registered public execution capability retains wallet/network/artifact/simulation/authorization boundaries; unsupported identities fail; readiness never promotes evidence |
| Cross-surface regression | Existing unit run | Scripted EN/PT clarification, actual Canvas reducer, channel canonicalization, direct engine and MCP share current hashes and native ETH/WETH identity; stale hashes and public testnets refuse |
| Agent Evolution | CircleCI governance report and local command | Flags changed capability and regression surfaces, knowledge, ownership, gaps and parity for human review |
| Required suite result verifier | Existing Unit/contract and PostgreSQL stages | Each designated suite appears exactly once, contains cases, and every case passed; skipped/todo/missing/failed cases fail the stage |
| Existing PostgreSQL/fork/browser/security gates and ledger | Unchanged complete CI | Existing durability, isolation, browser, fork, dependency/audit/SBOM and certification requirements |
| Claude twin parity, settings and hook self-tests | Existing Governance/Contracts CI | 19 generated read-only Claude agents match their Codex roles, exact hook settings, no local Claude state, guard and ledger behavior |
| Selective specialist review | Active Codex or Claude session | Advisory domain/integration review with concrete defects and test evidence; no deterministic pass |
| Claude lifecycle ledger | Claude Code hooks, locally | Which specialists actually started and completed, their structured result, guard denials and recorded gates; not certification |
| Owner/provider/real-wallet acceptance | Explicit manual acceptance | Real extension/device behavior, external OAuth clients/provider delivery and actual supported public execution |

Standalone result verification trusts its input report; it does not bind an
arbitrary report to a Git revision or prove freshness. CI produces and verifies
each report in the same fail-fast stage. No standalone report replaces the ledger.

The ownership guard is structural coverage, not measured line/branch coverage or
a guarantee that every module has a dedicated behavioral test. Suite pointers
are representative and module gaps remain visible. It prevents silent unowned
additions and lost mapped suites; it does not infer business behavior or make
PR-controlled code tamper-proof. Owner review and owner-managed branch protection
are still required. All old certification stages and guarded browser profiles
remain required. Existing optional owner-only fork cases may skip; they remain
explicit limitations and are not designated required unit regressions.

Capabilities must be resolved from `executionCapabilityRegistry` and applicable
runtime gates. Discovery/reference catalogs are not evidence of execution.
Developer keys are sandbox (test funds only) or production; a production key is
refused unless the deployment's live mode and project ownership hold. WhatsApp
is fixture-only; automation proposals do not imply production delegated signing.
Payment provider support is conditional and Mercado Pago does not charge. The
platform fee is 80 bps, collected inside the execution the owner signs, and off
unless collection is explicitly activated; universal bridge fee obligations are
recorded `NOT_SETTLED`. Respect the [policy identity](../../apps/reference-dapp/src/platform-fee/policy.ts)
and the applicable Review whenever economics change.
The specialists never activate fee collection.

Offline fixtures, replay, scripted model answers, injected wallets and disposable forks establish their
stated test behavior only. They do not establish public-chain settlement, live
model understanding, external ChatGPT/Claude acceptance, Neon production
operations, full accessibility/LGPD compliance or arbitrary action composition.
See the [engineering report](BUILD-FLOFI-AGENTS-001-REPORT.md) for actual results.

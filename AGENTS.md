# FloFi engineering (Codex and Claude)

Follow current owner instructions. Read the [scope guard](docs/SCOPE_GUARD.md)
and applicable nested instructions once. Use a named branch and one PR per scope.
CircleCI certifies a revision. Only the owner decides to merge. Never merge, enable
auto-merge, deploy, change hosted settings or credentials, or operate funds.

## Product

Develop and test V2 at /app (Chat → Build on the canvas → Add step), the only
product and design reference. Use apps/reference-dapp/src/appv2 components,
tokens.css, CSS modules, icons, themes and PT/EN catalogs. Check mobile and
desktop. Historical screenshots and the legacy rollback shell are never design
references. Keep Canvas optional. Vercel Web uses the embedded or Railway API
runtime. API and worker share PostgreSQL state. See the
[engineering map](docs/engineering/README.md).

Preserve public mainnet scope, registry capabilities, workflow continuity,
privacy, tenant and wallet isolation, fee gates and explicit wallet authorization.
AI can propose only: this covers financial execution and security-sensitive
authority, not the account changes below. No signing delegation, custody,
transaction agents or real submissions. Fail closed and preserve reconciliation
and recovery. One exception, approved on 2026-12-26 and off by default: an
[automation wallet](docs/adr/ADR-0012-automation-wallets.md), only as that ADR limits
it. Widening it needs the owner's approval.
Never request, print or commit secrets. Disposable keys belong in 0600 files
under /tmp. Never invent action or network support. A skipped test is not a
pass. Browser and fork tests use closed replay and loopback only.

## AI orchestration

- The model is the primary interpreter of what a person writes. Never add a regex,
  phrase list or keyword route for understanding. FloFi's readers serve exact
  commands, answers to its own questions, validation and turns without a model.
  They never override what the model understood.
- Deterministic services resolve, validate, calculate and evaluate every financial
  structure. A value nobody gave is asked for.
- Tools of the [catalogue](apps/reference-dapp/src/platform/tool-catalogue.ts) may make
  authorized non-financial account changes, with server ownership checks and the
  confirmation in their row. Say it is done only after the service answered.
- Financial authority does not change: proposal, simulation, Review and the owner's
  wallet signature. The chat never grants, resumes or widens an automation wallet. Never take consent from conversation.
- Never silently substitute a protocol, asset, network, amount, recipient or
  operation. Ask, or say what FloFi cannot do.
- Privacy and authorization limits are mandatory. The chat sends its model provider
  no balance, position, saved contact or amount derived from them.
- Evaluate every new user-facing capability for the chat: a catalogue row and its
  tool, or a gap in the build record.
- Test the intent, tool and resulting state, never the reply's wording. A scripted
  model proves plumbing. Report live-model acceptance separately from CI.

## UX Copy & Communication Governance

For every new or changed user-facing message follow [UX copy](docs/engineering/UX_COPY.md).
Use the shortest accurate wording in natural, consistent PT/EN. Lead with the next
action. Say each thing once per context. Skip repeated titles, button instructions,
obvious explanations, routine AI commentary and empty success messages. Keep
engineering jargon, internals and documentation out of the main view. Expand
optional detail on demand. Check mobile and accessibility from the start. Keep
financial facts, risks and consent visible and precise before each decision.

## Work

- State a brief plan and proceed. Ask only about material ambiguity, unauthorized
  behavior, irreversible actions or relevant risk. List work outside the scope.
- Before editing run `python3 scripts/agent_guard.py check`. On the diff run
  `python3 scripts/agent_guard.py impact --base origin/main` and read only the skills
  it names. Avoid repeated scans, long logs and re-reading unchanged files.
- Map new maintained sources in docs/engineering/coverage.json with owner,
  dependencies and suites or explicit gaps. After Codex role edits review
  `python3 scripts/agent_guard.py claude-agents` then apply with --overwrite.

## Review

- One round per stable scope: the reviewers the impact report requires, in parallel,
  at most three running, no grandchildren. Always include flofi-workflow and the changed
  actions for shared financial core, flofi-security for authorization or identity,
  and affected channel, MCP and developer boundaries. Otherwise UI needs only
  flofi-frontend-ux and plain text none. Instruction files (AGENTS.md, CLAUDE.md,
  docs/SCOPE_GUARD.md and nested ones) are governance, not plain text: they always
  need every reviewer the impact report requires. It reads their changed lines:
  infrastructure and security for any edit, the specialist of each authority they
  name, and all of them when it cannot tell.
- Reviews are read-only. Confirm a finding before fixing it, follow up only on it.
  Main owns shared files and integrates.

## Validate

- CircleCI runs every full suite on each PR. Do not repeat them locally. Before
  pushing run once the unit tests and browser specs the change affects, more for
  money, wallet, security, privacy and migrations.
- Preserve dependency, license and security gates. Never delete, skip or weaken a
  test or gate to pass. Scan staged blobs with `python3 scripts/secret_scan.py --staged`.
- Open the PR promptly with a concise summary: change, risk, skipped checks
  and gaps from `python3 scripts/agent_guard.py review --base origin/main`. AI advice
  and local tests cannot certify.
- Follow the [CI lifecycle](docs/engineering/CI.md#pipeline-lifecycle).
  Consolidate all failing jobs before pushing. No duplicate pipelines. Only one
  failed-jobs rerun on the same SHA for proven transients. Stop when the
  requested scope is certified.

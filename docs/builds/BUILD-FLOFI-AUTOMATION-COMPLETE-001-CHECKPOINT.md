# Checkpoint: what is left of BUILD-FLOFI-AUTOMATION-COMPLETE-001

Written 2026-12-25 for whoever continues; it replaces the earlier one. Delete this file in the last commit before certification.

- Pull request: [FloFi-xyz/FloFi#370](https://github.com/FloFi-xyz/FloFi/pull/370), branch `build/automation-complete-001`, base `main` `a3e25ac` (certified).
- What was built and its limits: [the build report](BUILD-FLOFI-AUTOMATION-COMPLETE-001.md). Paths below are relative to `apps/reference-dapp/src`.
- What the owner asked: P01 to P06 in this one PR, reviewer findings resolved before the final CI, HEAD certified in CircleCI, then stop. After the PR was opened they asked to keep fixing the findings in it.
  **The owner merges**: the merge permission given for PR 368 does not cover this one. The "Automatic within limits" choice stays as it is. No delegated execution, signing power, contract, network, service, dependency,
  fee, OAuth scope, real transaction, real wallet, key or paid model.

## 1. Done since the last checkpoint

All 20 findings of the last reviewers were read against the code and changed. No reviewer has looked at these changes.

| Finding | What changed | Test |
|---|---|---|
| One approval in two browsers could pay twice | One wallet request per step, claimed under a lock; `submit` is held too for automations. `workflow-runs/external-step.ts` `claimStepRequest`, `backend/app.ts` | `automations/plan.pg.test.ts` |
| A decline blocked the payment for good | A prompt without a transaction binds nothing; a refusal is read from the flow's own record. `workflow-runs/observe.ts`, `runner.ts` | same |
| An unknown request must still hold the next one | `unsettled()` also reads the step's own runs. `automations/pg-store.ts` | same |
| Nonce of a loan, withdrawal or repayment that was never sent | Takeover moved before the refusal. `server/supply-service.ts` | `server/borrow-service.test.ts` |
| Upfront signature opened the gate; patience at the lapse | `workflow-runs/automation-gate.ts`, `user-funded-pass.ts` | none of its own |
| False texts in status, History and Telegram | `automations/explain.ts` `workflowRunText`, `automations/copy.ts`, `components/automations-workspace.tsx` | `explain.test.ts`, `copy.test.ts` |
| Plan with a condition on the wallet became an alert | `domain/automation-rules.ts` `PLAN_OWN` | `automation-rules.test.ts` |
| Guardian figures and steps that can never be read | `domain/guardian-spec.ts` `NOT_READ_THERE`, `automations/service.ts` | `guardian-spec.test.ts` |
| MCP token identity and wording; dropped plan's link | `mcp/automations.ts`, `mcp/tools.ts`, `domain/automation-channel.ts` | existing suites |
| Form and Canvas findings | `components/schedule-fields.tsx`, `automation-plan.tsx`, `canvas-automation-card.tsx`, `automations-workspace.tsx`, `approval-handoff.tsx`, `domain/schedule-fields.ts`, `domain/canvas-automation.ts` | their suites, and the new `automation-plan.test.tsx` |

Left as it was, on purpose: "One price condition" on the Canvas still drops the condition that was written; the Automations form keeps it.

## 2. What is left, in order

1. **CI on the last commit.** On the commit before it `governance` failed: new files were missing from the path routing of `skills/engineering/automations` and `market-intelligence`. They were added, and `test_ci_skill*.py`,
   `test_governance_lite.py`, `governance_lite.py` and `skill_registry.py verify` pass locally. Read the new result first.
2. **Type check and lint** are clean on the code of this commit (the whole tree was linted with one error, fixed in its file and linted again there).
3. **One pass of the affected unit suites.** Every suite named above passed after its own change, as did `workflow-runs`, the Aave services and `i18n`. `server`, `app`, `state` and `components` as whole folders were not run after the last changes.
4. **PostgreSQL.** `workflow-runs`, `developer/console-store` and five `backend/*-cloud` suites passed after the money fixes; `automations/plan.pg` passed last. The other automation suites were not repeated after `pg-store.ts` changed.
5. **Browser profiles**, never run for this build: `automations`, `canvas-automation-ux`, `chat-automations`, `approve-workflow-run`, with `node scripts/guarded-release-browser.mjs profile <name>` after a production build with
   `scripts/ci-build-sentinels.sh`. Look at the first-date field on the Canvas card (`.automation-card-date`), which got its first style rule without being seen.
6. **A last review** of `claimStepRequest`, `observe.ts` and the `supply-service.ts` order by flofi-wallet-execution and flofi-security: they are shared financial core and new. Marked must-review and never run on their own: admin-analytics,
   channels, infrastructure-ci, liquidity.
7. Bring the description of the pull request up to date, delete this file, certify HEAD in CircleCI (`governance` and `certification`), tell the owner, stop.

## 3. Useful facts

- `git diff --check $(git merge-base origin/main HEAD) HEAD`, `python3 scripts/agent_guard.py check` and `python3 scripts/secret_scan.py --staged` before a push.
- After changing `docs/engineering/coverage.json`: `python3 scripts/agent_guard.py report > docs/engineering/COVERAGE.md`.
- A local PostgreSQL 16 fails three suites that need 18, which CI has: `forward-compatibility.pg`, `certificate-0041.pg`, `database-privileges.pg`. `*.live.test.ts` and `*.remote.test.ts` need a key or a deployment and are not part of `pnpm test`.
- Tool sizes have ceilings in `server/copilot-agent-tools.test.ts`, `copilot-automation-tools.test.ts` and `copilot-guardian-tool.test.ts`, and sit a few bytes under: shorten wording, never raise the number.
- Reviewers can read only files that Git does not ignore.

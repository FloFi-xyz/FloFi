# Checkpoint: what is left of BUILD-FLOFI-AUTOMATION-COMPLETE-001

Written 2026-12-25 for whoever continues. Delete this file in the commit that closes the last item.

- Pull request: [FloFi-xyz/FloFi#370](https://github.com/FloFi-xyz/FloFi/pull/370), branch `build/automation-complete-001`, base `main` `a3e25ac` (certified).
- What was built and its limits: [the build report](BUILD-FLOFI-AUTOMATION-COMPLETE-001.md). Paths below are relative to `apps/reference-dapp/src`.
- What the owner asked: P01 to P06 in this one PR, the findings of the reviewers resolved before the final CI, HEAD certified in CircleCI, then stop. **The owner merges**; the merge permission given for PR 368 does not cover this one.
  The "Automatic within limits" choice stays exactly as it is. No delegated execution, signing power, contract, network, service, dependency, fee, OAuth scope, real transaction, real wallet, key or paid model.
- The owner also asked to open the PR as it was, before the findings below were fixed. They were then asked whether to fix them here and answered only with the request for this checkpoint.

## 1. Findings still open

From the last review round, read by tracing the code. None was confirmed by a test and none is fixed. Confirm each before changing it.

### Money and execution (flofi-wallet-execution)

1. **High, may pay twice.** `workflow-runs/external-step.ts:137` accepts any `executionId` while the step is AWAITING_OWNER, and `submit` is not gated (`backend/app.ts:187`). The same approval of a Solana owner step opened in two
   browsers makes two runs, and both can be signed and sent. Suggested: claim the step for one `executionId` atomically at `begin`, check the claim again at `submit`.
2. **High, blocks for good.** The step is pinned UNCERTAIN while the wallet prompt is open; the owner then declines. `workflow-runs/runner.ts:241` ends only AWAITING_OWNER steps, so it never ends, and `unsettled()` refuses every later occurrence.
   Suggested: when the pinned run's own record proves a wallet refusal, settle the step FAILED with nothing sent.
3. Medium. `workflow-runs/observe.ts:86`: EVM transfers and Aave record a refusal as NOT_FOUND, which is not in `UNSENT_ATTEMPT`, so a quick decline keeps the first step open. Use the recorded `rejectionCode`; do not just add NOT_FOUND.
4. Medium. `server/supply-service.ts:332` throws before the nonce takeover at `:351` for borrow, repay and withdraw. Only a deposit reaches it.
5. Medium. `workflow-runs/automation-gate.ts:17`: `started` counts any AUTHORIZED group, also a user operation signed upfront for a later group. Count AUTHORIZED only for EVM_WALLET_BATCH.
6. Low. `workflow-runs/user-funded-pass.ts:218`: for a lapsed run the one-hour patience counts from `validUntil`, so one failed read marks the batch as unknown. Count it from the lapse.

### What is said of a repeated operation (flofi-mcp, Telegram)

7. **High.** `automations/explain.ts` `occurrenceLines` and `components/automations-workspace.tsx` `HistoryPanel` ignore `approval.workflow`, so a payment that was sent reads "No run of it is recorded yet". An occurrence DISMISSED with
   EXECUTION_EXPIRED or EXECUTION_FAILED also reads "You dismissed the proposal".
8. **High.** `automations/copy.ts` `notificationReply` knows only a swap, a bridge and an Aave deposit: any other plan says "This automation only notifies you", without the footer. A bridge without `outputAsset` may print "undefined".
9. Medium. `domain/automation-rules.ts`, the FORM branch of `compiled`: a RECURRING_PLAN with a condition on the person's own wallet, in Telegram, links to an alert and drops the plan without saying so.
10. Medium. `domain/guardian-spec.ts` `guardianNowhere` and `automations/service.ts` `firstWatch`: CLAIMABLE_USD outside Aave and IMPERMANENT_LOSS on Raydium are accepted and can never be read. Raydium with PREPARE is offered and always refused.
11. Low. `mcp/automations.ts`: `marketOf` leaves out the token of the price-history metrics; `marketMonitoring` and the description in `mcp/tools.ts` still say only daily or weekly.
12. Low. `domain/automation-channel.ts`: a dropped plan says its link opens the form, and it has none. PLAN_KEPT names the Canvas in a chat without one.

### Screens (flofi-frontend-ux)

13. **High.** `components/schedule-fields.tsx` `FirstDateInput`: `min` is today, so a started two-week rule cannot be edited or used again without changing its first date.
14. Medium. `domain/canvas-automation.ts`: `card.expression` is checked for every kind, so changing the type after "Several conditions" blocks Create with a message about a field that is not shown.
15. Medium. `ScheduleOutlook` computes "Next" from now. After a period was taken up, or on a paused rule, the server's date is another one.
16. Medium. `components/automation-plan.tsx`: the answer of the workflow check writes over what was typed meanwhile; a failed list reads as an empty one; a refused workflow cannot be tried again.
17. Medium. `domain/canvas-automation.ts` `connected`: a workflow of several steps, unverified or still loading, gets a false reason. Test `routes` and `refusal` first.
18. Medium. `domain/schedule-fields.ts` `readCalendar`: a cleared extra time (`''`) makes the stored card unreadable, and the draft is lost on reload.
19. Medium. `components/automations-workspace.tsx`: amount limits stay when another workflow is chosen, and can have no field to remove them.
20. Low. No day chosen says only "Check the fields and try again"; the message does not name the limit of 12 days; "days 5" for one day; an invalid zone is said as an expiry; step 1 shows the old amount and a raw token address;
    `/approve` offers "Use another wallet" for an expired or paused automation; focus is lost on the Canvas card when a button removes itself. `.automation-card-date` has no style rule that the reviewer could find.

## 2. State of the checks

- Type check: one error on the first commit of the PR, a missing `type Slot` import in `automations/schedule.test.ts`. The import was added in the commit that adds this file; the type check was not run again.
- Unit: `automations`, `mcp`, `channels`, `platform`, `workflow-runs`, `i18n`, `editor`, `domain`, `state`, `components`, `appv2` pass, counting separate runs of the suites that were fixed after the full pass. The last pass over `server`,
  `app`, `developer` and `evaluation` had not reported when this was written; an earlier pass over `server` and `app` had its failures fixed.
- PostgreSQL: the automation suites pass. `workflow-runs`, `channels`, `mcp`, `server`, `platform` and `app` passed before the last fixes to `workflow-runs/user-funded-pass.ts` and `automations/pg-store.ts`.
- ESLint: six errors were found and fixed; the changed files pass. The whole tree was not linted again.
- Not run: browser specs (`automations`, `chat-automations`, `canvas-automation-ux`, `approve-workflow-run` are the affected profiles) and fork suites.
- CircleCI on the PR had not finished. `governance` and `certification` on the last commit are what certifies.
- Reviewers run: workflow, security, lending, automations, protocol-integrations, chat, wallet-execution, frontend-ux, mcp. Marked must-review and not run on their own: admin-analytics, channels, infrastructure-ci, liquidity.

## 3. Useful facts

- A local PostgreSQL 16 fails three suites that need 18, which CI has: `forward-compatibility.pg`, `certificate-0041.pg`, `database-privileges.pg`. `*.live.test.ts` and `*.remote.test.ts` need a key or a deployment and are not part of `pnpm test`.
- Tool sizes have ceilings in `server/copilot-agent-tools.test.ts`, `copilot-automation-tools.test.ts` and `copilot-guardian-tool.test.ts`. They sit a few bytes under: shorten wording, never raise the number.
- Reviewers can read only files that Git does not ignore.
- After changing `docs/engineering/coverage.json`: `python3 scripts/agent_guard.py report > docs/engineering/COVERAGE.md`.
- When an item is fixed, remove it from section 2.1 of the build report and from the description of the pull request.

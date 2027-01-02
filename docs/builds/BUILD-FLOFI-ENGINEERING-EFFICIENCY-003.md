# BUILD-FLOFI-ENGINEERING-EFFICIENCY-003

The red `main` after #424, leaner review selection for Claude and Codex, and CI time. Base `9f48a9ad` (#424, unchanged). No product behaviour, network, fee,
dependency, migration, hosted setting, runner or parallelism change. Guides: [CI](../engineering/CI.md), [specialists](../engineering/CLAUDE-CODE.md).

## P00. `certification-unit` on `main` (job 13600, shard 2/2)

- **Failure.** One assertion of 11,540: `packages/developer-sdk/test/webhooks.test.ts` expected `WEBHOOK_TIMESTAMP_OUT_OF_RANGE` and received `VERIFIED`.
- **Cause.** The test signed a webhook 301 seconds ahead of the real clock, and `verifyWebhook` read the clock again. A second ended in between, so the
  difference was exactly 300 seconds, which the tolerance accepts. The verifier is right. #424 did not touch it, and its own run passed by timing.
- **Reproduced** with a controlled clock: refused within the same second, `VERIFIED` one millisecond later in the next one.
- **Fix.** The test signs and verifies on one clock. Every assertion stays, and the exact limits (±300 accepted, ±301 refused) are now checked. No SDK change, retry or timeout.

## P01. Review selection

Required reviewers for one edit, from `agent_guard.py impact`:

| Change | Before | After |
| --- | --- | --- |
| The Next.js block of `apps/reference-dapp/AGENTS.md` | 19 | 2 |
| Any other text of a nested `AGENTS.md` or `CLAUDE.md` | 19 | 6 |
| Shared text of the 19 roles, or of their generated twins | 19 | 6 |
| Claude hook and settings, browser timings, agent probes | 4 | 2 |
| Tests of the hook and of Agent Evolution | 4 | 2 |
| Tests of `agent_guard.py` | 5, and 11 optional | 4 |
| Administrative sections of `AGENTS.md`, `CLAUDE.md` and the scope guard | 2 | 2, and the specialist of an authority a line names |
| Their other sections (product, AI authority, review, safety) | 2 | 6 |
| `AGENTS.override.md`, `CLAUDE.local.md` | 0 | 6 |
| `agent_guard.py`, CircleCI configuration, secret scanner, Dockerfile | 4 | 4 |
| Every other maintained source, and the 1,237 product suites | unchanged | unchanged (compared one by one) |

Two are flofi-infrastructure-ci and flofi-security. Six adds workflow, wallet execution, data privacy and billing. An import, a code fence, a comment, a link or
unreadable text selects all 19. The first version recognised authority by its words, and two reviewers showed sentences it missed in silence. Now only text
known to be administrative is narrowed, so an unknown sentence asks more people, never fewer.

- **Hooks.** The PreToolUse guard ran Python for every call and blocked the main session when Python or the hook file failed. The main session no longer
  depends on either (37 ms to 4 ms per call on the development machine). A subagent's call is refused whenever the guard cannot answer. Recording can no
  longer hold a subagent that is finishing.
- **Codex.** `agent_guard.py review`, which AGENTS.md asks of both, stopped without a Claude session. It now lists the reviewers as `not-observed`, and `--strict` still fails.
- **Evidence that binds.** The guide asked main to hand diffs over in an untracked folder, and any untracked file marked the reviewed commit as unclean, so no review
  could be bound to it. Files in `.flofi-review/` named after the current commit are now left out of that state. Anything else there still counts.
- **Less paperwork.** No local Agent Evolution run or disposition for a PR without a finding: CircleCI publishes the report.

## P02. CI time

18 green pipelines, #414 to #424, from CircleCI's own step times:

| Part of the critical path | Median |
| --- | --- |
| Until governance and the build end | 215 s (governance alone 173 s) |
| Longest browser job | 652 s (average of the twelve: 588 s) |
| `certification` | 22 s |
| Whole pipeline | 904 s |

- **Browser balance.** `execution-continuity-1` (+58 s), `automations` (+47 s) and `universal-bridge` (+32 s) had outgrown their recorded times, in jobs 4, 12 and 8.
  Timings refreshed from 19 revisions. Learned on the first nine and applied to the next ten, the new placement shortens the longest job by 23 s in the median. All 72 profiles still run once.
- **Build.** Next.js wrote 600 MB of cache that the artifact leaves out and nothing restores: 10.7 to 12.2 s in every build inspected. CircleCI's builds skip it. Two builds with
  it and two without hold the same number of files and differ among themselves as much as across the setting.
- **Measured and left alone.** Installing takes 24 s in each browser job and package builds 35 s in four containers: sharing them needs an executable cache or a wait longer than the
  work. Checkout is 11 s. A profile's server takes about 2 s. The unit shards differ by 44 s, off the critical path.

The durations of this PR's pipeline are in the PR. One run is an observation, not a trend.

## Limits

- A rule can be written into an administrative section in words the list does not know. Infrastructure and security review every such edit, as they did for the root files.
- `docs/adr/ADR-0012-automation-wallets.md`, which limits automation wallets, selects no reviewer, as before. Changing that is a decision for the owner.
- The hook decides who is calling from `agent_id` and `agent_type` in Claude Code's event. If a version stopped sending them, the previous guard would not have recognised a reviewer either.
- Scanning the introduced commits for credentials, with its tests, grew from about 43 to 75 s since #420. It is off the critical path in the median. Joining its cases would change security assertions.
- The role preamble still asks Codex to read CLAUDE.md. Changing it edits all 38 role files, which the rules in force on this base send to 19 reviewers.

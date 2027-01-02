# FloFi engineering specialists in Claude Code

The 19 Claude Code specialists in `.claude/agents/` are read-only reviewers for
repository changes, with no shell: their only review tool is Read (plus Claude Code's report hand-back in auto mode; see
Read-only guard). They are development infrastructure, not end-user or runtime
transaction agents. They are generated twins of the Codex roles in
`.codex/agents/` and share one source of truth:

| Contract | Single source | Consumed by |
| --- | --- | --- |
| Domain identifiers | `DOMAINS` in `scripts/agent_guard.py`, Codex role names | Codex roles, Claude twins, coverage.json, snapshot allowlists |
| Ownership, dependencies, suites, required regressions, gaps | `docs/engineering/coverage.json` | `agent_guard.py impact`/`domain`/`review`, both assistants |
| Shared instructions and financial invariants | The identical preamble of every Codex role | Copied verbatim into each Claude twin |
| Domain specialty and description | The Codex role | Copied verbatim into its Claude twin |
| Engineering reference skills and selection | `skills/registry.json` and `scripts/skill_registry.py` | Both assistants through `agent_guard.py impact` and `domain` |

No Claude file lists owned paths. The main session runs
`python3 scripts/agent_guard.py domain <name> --base origin/main` and hands the live
report to the specialist, which can also Read `docs/engineering/coverage.json`.
The read guard refuses paths outside the repository and Git-ignored ones. Write the
focused diff (`git diff -U2 origin/main -- <paths>`) to `.flofi-review/` in the
repository, named after the commit it shows (`$(git rev-parse --short=12 HEAD)-security.diff`, or `.json` for a domain report). Name the files in
the prompt and delete the folder before staging (`check` refuses it). Only the current commit's files leave it clean for the
ledger: after another commit, write them again. A
specialist without a readable diff reads whole specs instead, at many times the cost.

With `--base` the report is focused on the change: `selectedBecause`, `tier`, the
changed paths in the domain's scope, the touched modules (owned ones with their
suites and gaps, dependency ones as IDs grouped by primary owner, touched shared
financial core) and `totals` for everything left out. Add `--full` for the complete
contract (every owned module and suite) plus the same changed paths. Without `--base`
the command prints the whole inventory, as before.

`impact` reports `tiers`: `must-review` domains own a changed path, a changed mapped
suite, an explicit suite boundary, a changed manifest record or an agent definition; `dependency-only` domains
are selected only through a module dependency or shared financial core. `review` expects every must-review
domain and every selected boundary (`requiredBoundaries`: security, workflow, wallet execution, data privacy and
billing), plus the financial actions when a shared financial source changed. The other dependency-only domains are listed as `optional`: ask one when the diff changes something it uses.

A `docs/engineering/coverage.json` edit is compared with the base revision's manifest
(`manifest.mode: diff`): only modules whose record, suite contract or required-set
membership changed are selected, through their previous and current owner and
dependencies, plus flofi-infrastructure-ci. When the base manifest is unreadable or
malformed, or another top-level field changed, every module is selected and each
reason starts with `manifest fallback:`. Editing an existing
textual `basis` description alone reaches infrastructure. Changing only suite reviewers selects
the previous and new reviewers plus infrastructure.

Instruction files (AGENTS.md, CLAUDE.md, their override and local forms, in any folder, and docs/SCOPE_GUARD.md) are compared with the base
too, whether root or nested:

| Changed lines, added or removed | Reviewers |
| --- | --- |
| Only administrative text: the sections in `ADMINISTRATIVE_SECTIONS` (AGENTS.md "UX Copy", "Work" and "Validate", CLAUDE.md, the scope guard's "Checks and history") and the block `next dev` writes into an application's AGENTS.md | flofi-infrastructure-ci and flofi-security, and the specialist of an authority a line names (`INSTRUCTION_TOPICS`, English and Portuguese) |
| Anything else: another or new section, a heading, any other nested text | Also every authority reviewer: flofi-workflow, flofi-wallet-execution, flofi-data-privacy and flofi-payments-billing |
| An `@import`, a code fence, an HTML comment, or text that cannot be read (a link, another encoding, no base) | Every module, with the reason `instruction fallback:` |

Safety does not rest on the words: they only add reviewers to administrative text. Ask another specialist when the text concerns its domain.
What all 19 roles share (the Codex preamble, or the generated text of the twins) counts as "anything else" once, not as 19 role changes
(`shared role contract`). A role whose own name, description or specialty changed, or a twin that is not the generated one,
is still reviewed by its domain.
See [selection and handoffs](README.md#ownership-and-review).

## Codex and Claude differences

| Concern | Codex (`.codex/`) | Claude Code (`.claude/`) |
| --- | --- | --- |
| Definition | TOML role, parent model/tools/permissions | Markdown + YAML frontmatter, `model: inherit` |
| Read-only review | Instruction; edits allowed when main assigns disjoint files | Enforced: `tools: Read`; `disallowedTools` removes Agent, Bash, Edit, Write, NotebookEdit, Grep, Glob, web and MCP tools; the PreToolUse guard denies every other tool and applies a path rule to Read; main runs every command, search and test and owns all edits |
| Concurrency (max 3) | Enforced by `.codex/config.toml` | Claude Code has no project setting; CLAUDE.md instructs it and `review` reports the observed peak |
| No grandchildren | Instruction | Enforced: no Agent tool in specialists |
| Discovery probe | `verify_codex_agents.py` (spawn-tool schema, rejecting endpoint) | `verify_claude_agents.py` (scripted loopback model, full spawn) |
| Observed invocation | Not recorded | Hook ledger (SubagentStart/SubagentStop) |

Specialists cannot search, list directories, diff or run tests. That is deliberate:
iterative hardening of a shell-command allowlist kept surfacing bypasses (abbreviated
options, ugrep/bfs extensions, quoting, implicit `git diff --no-index`), so command
execution moved entirely to the main session. Grep and Glob (absent from 2.1.314 and
2.1.316 anyway) are excluded too: their filters can override `.gitignore`.

## Setup

- Claude Code 2.1.295 or later (`onFailure` hook field). Verified with 2.1.314, 2.1.316 and 2.1.327.
- Accept the workspace trust dialog; interactive sessions hold back project hooks
  until then. `-p`/SDK sessions treat the folder as trusted and run them.
- Claude Code watches `.claude/agents/` only when the directory existed at session
  start. A session started before this directory existed must be restarted (or a
  new `claude -p` used) before the agents appear. Edits to existing agent files and
  hook settings are then picked up live.
- `claude agents` manages background sessions; it is not an agent-definition list.
  Discovery is shown by the `init` event of `claude -p --output-format stream-json
  --verbose` (`agents`) and checked by the probe below.

## Pre-PR review procedure

From the repository root on the working branch:

```sh
git status --short && git diff --stat origin/main...HEAD
python3 scripts/agent_guard.py check
python3 scripts/agent_guard.py impact --base origin/main
```

Ask the main session, for example: "Review this branch against origin/main with
the must-review specialists and required boundaries of the impact report, in one
round, in parallel, at most three running. Give each the base, the changed
paths, the relevant diff and the output of
`agent_guard.py domain <name> --base origin/main`." The domain report includes a `skills` list (BUILD-FLOFI-EXECUTION-PERFORMANCE-001):
hand those `SKILL.md` paths to the specialist as well. Specialists Read the
files they need and return any search, diff or test they want as a request. The main
session answers those and runs the tests the change directly affects. CircleCI runs the
complete gates. A later round covers only confirmed findings and the code changed for them. Then:

```sh
python3 scripts/agent_guard.py review --base origin/main \
  --skip flofi-payments-billing="No billing source or contract changed"
```

`review` defaults to `$CLAUDE_CODE_SESSION_ID`; pass `--session <id>` (repeatable)
for other sessions. Without a Claude session, as in Codex, it lists the expected reviewers and gaps and marks each review `not-observed`:
record those in the PR. Use `--stream-json <file>` to take headless sessions, their
discovered agents (`init`) and failed specialists with the API error type,
`--unit-report`/`--postgres-report` to verify fresh Vitest JSON reports and `--json`
for machine output. It prints changed domains and why, expected versus actually
invoked specialists, completion, structured results and the reviewed commit, guard
denials, recorded gates, coverage gaps, skips, problems and warnings.

`--strict` exits 1 on any problem: an expected specialist missing, failed,
incomplete, blocked or completed without a valid result line (unless skipped with a
reason), a recorded gate whose latest run failed, more than three reviewers at once,
invalid ledger rows, an unmapped maintained file, a failing required-suite report or
uncommitted changes in the worktree when `review` runs, or a HEAD or worktree state
it cannot determine.
Only a matching start and stop for the same specialist, session, review scope and clean commit
can bind a structured result. `exact` means that commit is HEAD. For `unchanged inputs` it must
be an ancestor since the same merge base, with no change to the review boundary, relevant module,
direct dependencies, suite contracts, referenced guidance or shared governance inputs. Git or scope
uncertainty requires fresh evidence. Older unscoped events and other builds are counted separately
and ignored. A historical result cannot be forced current with `--accept-stale`. Findings still need
explicit disposition. A later exact review can resolve a dated earlier blocked attempt. The review
command remains advisory and a dirty tree remains a problem even with an exact commit binding.
A ledger that reached its 1 MiB size limit is a problem.

A repeatable headless variant (uses your Claude account; never in CI). The stream
holds the whole conversation, so keep it private and delete it after summarizing:

```sh
stream="$(umask 077 && mktemp "${TMPDIR:-/tmp}/flofi-review.XXXXXX")"
claude -p --output-format stream-json --verbose \
  --allowedTools="Agent,Read,Bash(git diff:*),Bash(git log:*),Bash(git show:*),Bash(git status:*),Bash(git grep:*),Bash(rg:*),Bash(grep:*),Bash(find:*),Bash(ls:*),Bash(cat:*),Bash(head:*),Bash(tail:*),Bash(wc:*),Bash(sed -n:*),Bash(python3 scripts/agent_guard.py:*)" \
  "Read-only pre-PR review of this branch against origin/main using the flofi-swap, flofi-mcp and flofi-workflow subagents in parallel. Do not edit files. Run git diff and agent_guard.py impact/domain yourself and give each specialist the changed paths, relevant diff and its domain report; they can only Read. Summarize each specialist's findings and FLOFI_REVIEW_RESULT line." \
  > "$stream"
python3 scripts/agent_guard.py review --base origin/main --stream-json "$stream"
rm -f "$stream"
```

## Read-only guard

A small shell command runs on every PreToolUse (`onFailure: block`). An event without `agent_id` or `agent_type` is the main session's
and goes on at once. Any other event goes to `.claude/hooks/flofi_agent_hooks.py guard` (`python3 -I`), and the call is refused (exit 2) when that cannot answer. The guard ignores non-FloFi agents. For any agent
named `flofi-*` it denies every tool except Read and the report hand-back below, and
allows a Read only when the path:

- is a non-empty file path without `~` or a `..` component as written;
- resolves (following symlinks) inside the repository;
- is not inside `.git` (any case), not Git-ignored (`git check-ignore`; an error
  also refuses) and has no secret-like component in the written or resolved path
  (`.env*` except `.env.example`, `*.pem`, `*.key`, `id_rsa`, credentials files,
  `.mode-a`, `.public-testnet`, the agent ledger).

Report hand-back (issue #149): in auto mode Claude Code appends `SubagentHandback` to
every subagent, whatever its `tools`, and then delivers only a report sent through it
(plain final text is dropped and the caller is told no report was delivered). The guard
used to deny it, so every specialist report was lost in auto-mode sessions such as
Claude Code on the web. It is now the one extra tool a specialist may call, with exactly
one non-empty text `message` and nothing else; it writes, runs and fetches nothing, so the
specialists stay Read-only. The frontmatter still grants only Read (`check` refuses
`tools: Read, SubagentHandback`); `SendMessage` and every other tool stay denied.

There is no command parser and no search: a specialist cannot run anything. Claude
Code normalizes Read paths before PreToolUse, so the rule applies to the canonical
path; a `..` that stays inside the repository is an ordinary repository Read.

Any internal guard error or unreadable hook input is an explicit deny. On 2.1.314,
`onFailure: block` was also verified to block a guard that is missing, exits 1 or
times out. A broken guard therefore blocks every subagent, and a session started with `--agent`. The main session does not
depend on Python or on the hook file, so it can restore them from Git. The recording hooks never fail: without them nothing is recorded.

Limits: hooks are skipped with `--bare`, `disableAllHooks` or an untrusted
interactive folder; the frontmatter `tools: Read` and `disallowedTools` still leave
specialists without Bash, write, search, agent, web and MCP tools, but Read is then
unguarded. Untracked, non-ignored files are readable, so keep local secrets ignored.
`python3` and `git` come from `PATH`; the hook runs from the checked-out branch and
its content is protected by review, not pinned. The guard is a review boundary, not
a sandbox for hostile code.

## Lifecycle ledger

`record` appends to `.claude/flofi-agent-runs/<session>.jsonl` (Git-ignored;
excluded from Cloud Build uploads). Every write re-applies mode 0600/0700 and refuses
symlinks, hard-linked or foreign-owned files; `review` re-validates every row on read
and refuses a symlinked ledger directory:

| Event | Stored fields |
| --- | --- |
| `session_start` | source; Git HEAD; SHA-256 prefix of each `flofi-*.md` present (defined) |
| `subagent_start` / `subagent_stop` | agent name, agent ID, Git HEAD and whether the worktree had uncommitted changes (the reviewed state); validated `FLOFI_REVIEW_RESULT` (result, count, highest severity) or null |
| `guard_deny` | agent name, agent ID, tool name |
| `handback` | agent name, agent ID and the hand-back's validated `FLOFI_REVIEW_RESULT` or null (written by `guard` when it allows a `SubagentHandback`; the report text is never stored). `review` uses the first hand-back of a run as that specialist's result, because its last assistant text then holds no trailer; a hand-back alone completes nothing |
| `test` | gate IDs from a fixed list, run identity per gate (`run-` plus a 12-hex HMAC of the gate, working directory, `cd` target and filtering arguments, keyed by an owner-only `.scope-key` beside the ledger; `legacy` for rows written before identities, `unknown` without a key), pass/fail/unknown, exit code, pipeline flag, agent, repository-relative test file paths |
| `session_end` | reason |

Version 3 rows carry an opaque SHA-256 `scope` over the branch, build identifier and merge-base
commit, as well as `v` and UTC timestamp `t`. Start Claude with the same environment described in the
[handoff guide](README.md#resume-a-build-across-assistants). An unavailable scope never establishes review. Prompts,
commands, tool output, transcripts, findings text, environment values, file names
from `git status`, wallet data and conversations are never stored. Files stay until
you delete them (one per session; writing stops once a file reaches 1 MiB, so it can
exceed that by one row); nothing uploads them. A start without a stop means the
specialist failed, was interrupted or is still running; hooks cannot tell which, but
a headless stream can (for example `rate_limit` when the account's usage limit ends a
specialist). A result trailer must be self-consistent (`no-findings` is 0/`none`). Delete the directory at any
time; set `FLOFI_AGENT_TELEMETRY=off` to stop recording. A gate's status is the
shell exit status, recorded only when the line is a single command or an all-`&&`
chain that succeeded; pipelines, `;`, `||` and `&` record "not observed", and a failure
of a multi-command line is not attributed to any gate; splitting respects quotes.
`--strict` counts each gate run by its exact identity, in time order: only a later
pass of the same identity clears a failure. A different, narrower, legacy or unknown
run never does; `guarded-release-browser.mjs list` is not recorded as a gate. Only `verify-results` on a fresh report checks required
suites, and only CircleCI certifies a release.

## Maintenance and verification

Edit a Codex role, then `python3 scripts/agent_guard.py claude-agents` (diff) and
`--overwrite` to apply; `--write` only creates missing twins and never replaces a
differing file. `agent_guard.py check` fails on drift, extra or missing agents,
broader tools, changed hook settings, local `.claude/` state or nested `.claude/`
configuration. A new domain needs a Codex role, `DOMAINS`, coverage ownership, a
twin and both allowlists (`.gcloudignore`, snapshot).

```sh
python3 scripts/agent_guard.py check
python3 -m unittest discover -s scripts -p 'test_ci_*.py'
python3 scripts/verify_claude_agents.py   # optional, needs the claude CLI
```

The probe starts the installed CLI with a disposable config directory and a scripted
loopback Messages API: the main session spawns each of the 19 specialists; each Reads
a repository file and attempts Bash and Reads outside the repository, escaping
through `..` and of a secret-named file. The probe checks discovery, exact
descriptions, that the resolved tool set is exactly Read, system prompts, that Bash
never runs, guard denials and the ledger. The Auto Mode handback phase requires
each specialist to resolve to exactly Read and `SubagentHandback`, main to receive
each report and the ledger to record each result.

In Claude Code 2.1.327, the server-side Auto Mode classifier cannot evaluate
actions in the isolated loopback session and can abort before any specialist
starts. The handback subprocess keeps `CLAUDE_CODE_SENDMESSAGE_HANDBACK=1` and
sets `CLAUDE_CODE_AUTO_MODE_SERVER=0` in its disposable environment. Run the
verification command as shown above. Both phases exercise the project hooks against
the scripted loopback endpoint. On failure with empty stderr, the probe
summarizes recognized structured errors without printing the stdout transcript.
These results verify installed harness wiring with zero live model responses.

## Evidence levels

| Level | Mechanism | Establishes |
| --- | --- | --- |
| Automatic CI | `agent_guard.py check`, governance suites (existing jobs) | Definitions (Read-only), parity, settings, guard path rule and ledger contracts |
| Model-driven delegation | CLAUDE.md, agent descriptions | A request, not a guarantee, that Claude delegates |
| Observed delegation | Hook ledger, `agent_guard.py review` | What actually started, completed and returned |
| Manual acceptance | `verify_claude_agents.py`, real-model sessions, owner review | Installed-harness behavior and advisory findings |

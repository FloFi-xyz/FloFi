"""Claude Code hook contracts and offline verification probe wiring.

Runs in every existing governance job; uses a disposable Git repository and never
starts Claude Code, a model, the network or a financial operation.
"""

import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import verify_claude_agents as probe

HOOK = Path(__file__).resolve().parents[1] / ".claude/hooks/flofi_agent_hooks.py"
SPEC = importlib.util.spec_from_file_location("flofi_agent_hooks", HOOK)
hooks = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(hooks)
SESSION = "0f6c7a52-3b1e-4a7e-9d61-6d5f1c2b9a10"


class Repository(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name, "repo")
        self.outside = Path(scratch.name, "outside")
        self.outside.mkdir()
        (self.outside / "secret.txt").write_text("outside\n")
        files = {".gitignore": ".env*\n!.env.example\n.mode-a/\nnode_modules/\nlocal-state/\n.claude/flofi-agent-runs/\n",
                 "CLAUDE.md": "rules\n", "src/a.ts": "export const a = 1;\n", "src/b.test.ts": "test\n",
                 ".env.example": "EXAMPLE=1\n", ".env.local": "LOCAL=1\n", ".mode-a/journal": "state\n",
                 "local-state/notes": "ignored\n", "node_modules/pkg/index.js": "module\n",
                 "scripts/agent_guard.py": "# guard\n", ".claude/agents/flofi-swap.md": "---\nname: flofi-swap\n---\n"}
        for path, body in files.items():
            (self.root / path).parent.mkdir(parents=True, exist_ok=True)
            (self.root / path).write_text(body)
        (self.root / "src/link.ts").symlink_to(self.outside / "secret.txt")
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)

    def guard(self, tool="Bash", agent="flofi-swap", **tool_input):
        return hooks.guard_reason({"agent_type": agent, "tool_name": tool, "tool_input": tool_input,
                                   "cwd": str(self.root)}, self.root)


class ReadOnlyGuard(Repository):
    """Specialists have no shell: only Read, under a fail-closed path rule."""

    def read(self, path, agent="flofi-swap"):
        return self.guard("Read", agent=agent, file_path=path)

    def test_main_session_and_other_agents_are_never_restricted(self):
        for agent in [None, "", "Explore", "general-purpose", "security-reviewer"]:
            with self.subTest(agent=agent):
                self.assertIsNone(self.guard(agent=agent, command="git push origin HEAD"))
                self.assertIsNone(self.guard("Edit", agent=agent, file_path="src/a.ts"))

    def test_every_tool_except_read_is_denied_to_specialists(self):
        for tool in ["Bash", "Grep", "Glob", "Edit", "Write", "NotebookEdit", "Agent", "Task", "WebFetch", "WebSearch",
                     "SendMessage", "EnterWorktree", "Monitor", "ToolSearch", "Skill", "mcp__github__create_pull_request",
                     "mcp__claude_ai_Flofi__authenticate", None, ""]:
            with self.subTest(tool=tool):
                self.assertIn("not available to FloFi reviewers", self.guard(tool, command="git status", file_path="src/a.ts"))

    def test_the_report_hand_back_is_the_one_extra_tool_and_carries_only_a_message(self):
        # Claude Code appends SubagentHandback to every subagent in auto mode and then delivers only a report sent
        # through it: denying it lost every specialist report (issue #149). It writes and runs nothing.
        report = 'No concrete findings.\nFLOFI_REVIEW_RESULT {"domain":"flofi-swap","result":"no-findings","findings":0,"highest":"none"}'
        self.assertIsNone(self.guard("SubagentHandback", message=report))
        self.assertIsNone(self.guard("SubagentHandback", agent="flofi-security", message="x"))
        for tool_input in [{}, {"message": ""}, {"message": " \n "}, {"message": 5}, {"message": None},
                           {"message": "report", "file_path": "src/a.ts"}, {"message": "report", "command": "git push"},
                           {"report": "x"}]:
            with self.subTest(tool_input=tool_input):
                self.assertIn("exactly one non-empty text message", self.guard("SubagentHandback", **tool_input))
        for tool_input in [None, [], "report"]:
            with self.subTest(tool_input=tool_input):
                self.assertIsNotNone(hooks.guard_reason({"agent_type": "flofi-swap", "tool_name": "SubagentHandback",
                                                         "tool_input": tool_input}, self.root))
        # Only that exact tool name: look-alikes stay denied.
        for tool in ["subagenthandback", "SubagentHandback ", "SubagentHandbackV2", "SendMessage"]:
            with self.subTest(tool=tool):
                self.assertIn("not available to FloFi reviewers", self.guard(tool, message=report))

    def test_read_is_allowed_for_repository_files(self):
        for path in [str(self.root / "src/a.ts"), "src/a.ts", "CLAUDE.md", ".env.example", str(self.root / "src"),
                     str(self.root / "src" / "." / "a.ts")]:
            with self.subTest(path=path):
                self.assertIsNone(self.read(path))

    def test_read_outside_scope_is_denied(self):
        (self.root / "src/inner-link.ts").symlink_to(self.root / ".env.local")
        (self.root / "docs").mkdir()
        (self.root / "docs/.GIT").mkdir()
        for path in ["/etc/hostname", str(self.outside / "secret.txt"), "../outside/secret.txt",
                     str(self.root / ".." / "outside" / "secret.txt"), str(self.root / "src/../.env.local"),
                     "~/.ssh/id_rsa", "~", ".env.local", str(self.root / ".env.local"), ".git/config", ".GIT/config",
                     "docs/.GIT/x", ".mode-a/journal", "local-state/notes", "node_modules/pkg/index.js", "src/link.ts",
                     "src/inner-link.ts", "deploy/key.pem", "keys/id_ed25519", ".claude/flofi-agent-runs/s.jsonl",
                     "", None, 5, "a\0b"]:
            with self.subTest(path=path):
                self.assertIsNotNone(self.read(path))

    def test_overlong_or_odd_paths_are_decided_without_crashing(self):
        for path in ["a" * 300, "/".join(["b" * 255] * 20), str(self.root) + "/" + "c" * 5000]:
            with self.subTest(length=len(path)):
                self.read(path)

    def test_internal_errors_and_unreadable_input_deny_without_relying_on_onfailure(self):
        original = hooks.guard_reason
        self.addCleanup(setattr, hooks, "guard_reason", original)

        def broken(*_args):
            raise OSError("simulated")
        hooks.guard_reason = broken
        decision = hooks.guard({"agent_type": "flofi-swap", "tool_name": "Read", "tool_input": {"file_path": "x"}}, self.root)
        self.assertEqual(decision["hookSpecificOutput"]["permissionDecision"], "deny")
        hooks.guard_reason = original
        for event in [None, [], "text"]:
            self.assertEqual(hooks.guard(event, self.root)["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_cli_returns_a_deny_decision_only_for_flofi_reviewers(self):
        def run(event):
            return subprocess.run([sys.executable, "-I", str(HOOK), "guard"], input=json.dumps(event), text=True,
                                  capture_output=True, timeout=15)
        denied = run({"agent_type": "flofi-security", "tool_name": "Bash", "tool_input": {"command": "git status"}})
        self.assertEqual(denied.returncode, 0)
        decision = json.loads(denied.stdout)["hookSpecificOutput"]
        self.assertEqual((decision["hookEventName"], decision["permissionDecision"]), ("PreToolUse", "deny"))
        self.assertIn("FloFi read-only review guard", decision["permissionDecisionReason"])
        allowed = run({"tool_name": "Bash", "tool_input": {"command": "git push"}})
        self.assertEqual((allowed.returncode, allowed.stdout), (0, ""))
        handback = run({"agent_type": "flofi-security", "tool_name": "SubagentHandback", "tool_input": {"message": "report"}})
        self.assertEqual((handback.returncode, handback.stdout), (0, ""))

    def test_cli_denies_malformed_input_explicitly(self):
        for body in ["", "{broken", "[]"]:
            with self.subTest(body=body):
                result = subprocess.run([sys.executable, "-I", str(HOOK), "guard"], input=body, text=True,
                                        capture_output=True, timeout=15)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["hookSpecificOutput"]["permissionDecision"], "deny")

    def test_the_command_parsing_layer_is_gone(self):
        for name in ["pipeline_words", "parse_options", "segment_reason", "bash_reason", "COMMANDS", "GIT"]:
            self.assertFalse(hasattr(hooks, name), name)


class LifecycleLedger(Repository):
    def ledger(self, session=SESSION):
        path = self.root / hooks.RUNS / f"{session}.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def record(self, **event):
        hooks.record({"session_id": SESSION, "transcript_path": "/home/user/.claude/projects/x.jsonl",
                      "cwd": str(self.root), **event}, self.root)

    def test_session_start_records_defined_agents_with_private_permissions(self):
        self.record(hook_event_name="SessionStart", source="startup")
        row = self.ledger()[0]
        self.assertEqual((row["event"], row["source"], list(row["definitions"])), ("session_start", "startup", ["flofi-swap"]))
        runs = self.root / hooks.RUNS
        self.assertEqual(stat.S_IMODE(runs.stat().st_mode) & 0o077, 0)
        self.assertEqual(stat.S_IMODE((runs / f"{SESSION}.jsonl").stat().st_mode) & 0o077, 0)

    def test_subagent_lifecycle_keeps_only_validated_identity_and_result(self):
        secret = "seed phrase abandon ability able about above absent absorb abstract absurd abuse access accident"
        message = (f"Findings mention {secret} and the user prompt.\n```\nFLOFI_REVIEW_RESULT "
                   '{"domain":"flofi-swap","result":"findings","findings":2,"highest":"high"}\n```')
        self.record(hook_event_name="SubagentStart", agent_type="flofi-swap", agent_id="a1b2c3", prompt=secret)
        self.record(hook_event_name="SubagentStop", agent_type="flofi-swap", agent_id="a1b2c3",
                    agent_transcript_path="/home/user/secret.jsonl", last_assistant_message=message)
        start, stop = self.ledger()
        self.assertEqual({k: start[k] for k in ("event", "agent", "agentId")},
                         {"event": "subagent_start", "agent": "flofi-swap", "agentId": "a1b2c3"})
        self.assertEqual(stop["review"], {"result": "findings", "findings": 2, "highest": "high"})
        raw = (self.root / hooks.RUNS / f"{SESSION}.jsonl").read_text()
        for leaked in [secret, "user prompt", "secret.jsonl", "/home/user", "transcript"]:
            self.assertNotIn(leaked, raw)

    def test_untrusted_result_trailers_are_never_promoted(self):
        for message in [None, "", "No trailer here.", 'FLOFI_REVIEW_RESULT {"domain":"flofi-mcp","result":"no-findings","findings":0,"highest":"none"}',
                        'FLOFI_REVIEW_RESULT {"domain":"flofi-swap","result":"certified","findings":0,"highest":"none"}',
                        'FLOFI_REVIEW_RESULT {"domain":"flofi-swap","result":"no-findings","findings":true,"highest":"none"}',
                        'FLOFI_REVIEW_RESULT {"domain":"flofi-swap","result":"no-findings","findings":-1,"highest":"none"}',
                        'FLOFI_REVIEW_RESULT {"domain":"flofi-swap","result":"no-findings","findings":7,"highest":"critical"}',
                        'FLOFI_REVIEW_RESULT {"domain":"flofi-swap","result":"findings","findings":0,"highest":"high"}',
                        'FLOFI_REVIEW_RESULT {"domain":"flofi-swap","result":"findings","findings":2,"highest":"none"}',
                        'FLOFI_REVIEW_RESULT {"result":"no-findings","findings":0,"highest":"none"}',
                        'FLOFI_REVIEW_RESULT {broken']:
            with self.subTest(message=message):
                self.assertIsNone(hooks.review_result("flofi-swap", message))

    def test_invalid_identifiers_never_choose_the_path_or_reach_the_ledger(self):
        for session in ["../../escape", "a/b", "", None, "x" * 200]:
            hooks.record({"session_id": session, "hook_event_name": "SessionStart"}, self.root)
        self.assertFalse((self.root / hooks.RUNS).exists() and any((self.root / hooks.RUNS).iterdir()))
        self.assertFalse(any(self.root.parent.glob("escape*")))
        self.record(hook_event_name="SubagentStart", agent_type="flofi swap; rm -rf", agent_id="../x")
        self.assertEqual({k: self.ledger()[0][k] for k in ("agent", "agentId")}, {"agent": "other", "agentId": None})

    def test_internal_agents_without_a_type_are_not_reported_as_specialists(self):
        self.record(hook_event_name="SubagentStop", agent_type="", agent_id="internal", last_assistant_message="x")
        self.assertEqual(self.ledger(), [])

    def test_test_gates_are_classified_without_storing_commands(self):
        marker = "synthetic-redaction-probe"
        database = "postgres://" + f"owner:{marker}@db.invalid/flofi"
        cases = [
            ("pnpm check", ["pnpm-check"], False, True),
            ("cd /repo && pnpm check 2>&1", ["pnpm-check"], False, True),
            # A pipeline, ||, ; or & hides the gate's own status (flofi-infrastructure-ci finding 2).
            ("cd /repo && pnpm check 2>&1 | tail -20", ["pnpm-check"], True, None),
            ("pnpm test || true", ["pnpm-test"], False, None),
            ("pnpm test; echo done", ["pnpm-test"], False, None),
            ("pnpm test & wait", ["pnpm-test"], False, None),
            ("pnpm test 2>&1 && echo done", ["pnpm-test"], False, True),
            (f"DATABASE_URL={database} pnpm test:postgres", ["pnpm-test-postgres"], False, True),
            ("pnpm test --reporter=default --reporter=json --outputFile=/tmp/u.json", ["pnpm-test"], False, True),
            ("pnpm exec vitest run packages/a/test/x.test.ts apps/b/src/y.test.tsx", ["vitest-focused"], False, True),
            ("python3 scripts/agent_guard.py check && python3 scripts/governance_lite.py", ["agent-guard-check", "governance-lite"], False, True),
            ("python3 -m unittest discover -s scripts -p 'test_ci_*.py'", ["governance-unittests"], False, True),
            ("node scripts/guarded-release-browser.mjs critical", ["guarded-browser"], False, True),
        ]
        for command, gates, piped, ok in cases:
            with self.subTest(command=command):
                entry = hooks.gate_record({"hook_event_name": "PostToolUse", "tool_name": "Bash",
                                           "tool_input": {"command": command}, "tool_response": {"stdout": "ok", "interrupted": False}})
                self.assertEqual((entry["gates"], entry["piped"], entry["ok"], entry["exit"]),
                                 (gates, piped, ok, 0 if ok else None))
                self.assertNotIn("command", entry)
                self.assertNotIn(marker, json.dumps(entry))
        vitest = "pnpm exec vitest run packages/a/test/x.test.ts apps/b/src/y.test.tsx"
        entry = hooks.gate_record({"hook_event_name": "PostToolUse", "tool_input": {"command": vitest}, "tool_response": {}})
        self.assertEqual(entry["suites"], ["apps/b/src/y.test.tsx", "packages/a/test/x.test.ts"])
        def scope(command, cwd=None):
            entry = hooks.gate_record({"hook_event_name": "PostToolUse", "tool_input": {"command": command},
                                       "tool_response": {}, "cwd": cwd or str(self.root)}, self.root)
            return list(entry["scopes"].values())[0]
        self.assertEqual(scope("pnpm test"), scope("pnpm test --reporter=json --outputFile=/tmp/u.json"))
        self.assertEqual(scope("pnpm test:fork"), scope("pnpm test:fork --testTimeout=30000"))
        self.assertEqual(scope("python3 scripts/agent_guard.py verify-results /tmp/a.json"),
                         scope("python3 scripts/agent_guard.py verify-results /tmp/b.json"))
        distinct = [scope("pnpm typecheck"), scope("cd src && pnpm typecheck"), scope("pnpm typecheck", str(self.root / "src")),
                    scope("pnpm test -t name"), scope("pnpm test -t other"), scope("pnpm test:fork -t x"),
                    scope("node scripts/guarded-release-browser.mjs critical"),
                    scope("node scripts/guarded-release-browser.mjs profile wallet-isolation"),
                    scope("node scripts/guarded-release-browser.mjs profile canvas"),
                    scope("node scripts/guarded-release-browser.mjs extended --shard 1/4"),
                    scope("pnpm --filter a exec vitest run x.test.ts"), scope("pnpm --filter b exec vitest run x.test.ts"),
                    scope("python3 -m unittest discover -s scripts -p 'test_governance_lite.py'"),
                    scope("python3 scripts/agent_guard.py verify-results /tmp/u.json"),
                    scope("python3 scripts/agent_guard.py verify-results --stage postgres /tmp/p.json")]
        self.assertEqual(len(set(distinct)), len(distinct), distinct)
        self.assertTrue(all(re.fullmatch(r"run-[0-9a-f]{12}", s) for s in distinct))
        key = self.root / hooks.RUNS / ".scope-key"
        self.assertEqual((stat.S_IMODE(key.stat().st_mode) & 0o077, key.stat().st_size), (0, 32))
        other = Path(self.outside, "other-repo")
        (other / ".claude").mkdir(parents=True)
        self.assertNotEqual(hooks.gate_scope("pnpm-test", ["pnpm", "test"], ".", other),
                            hooks.gate_scope("pnpm-test", ["pnpm", "test"], ".", self.root))  # keyed per checkout
        self.assertIsNone(hooks.gate_record({"hook_event_name": "PostToolUse", "tool_input": {
            "command": "node scripts/guarded-release-browser.mjs list"}, "tool_response": {}}, self.root))
        self.assertNotIn("asus", json.dumps(hooks.gate_record({"hook_event_name": "PostToolUse", "tool_input": {
            "command": "pnpm exec vitest run /home/asus/x.test.ts"}, "tool_response": {}})))
        self.assertEqual(hooks.gate_record({"hook_event_name": "PostToolUse", "tool_input": {
            "command": "pnpm lint # first && pnpm test"}, "tool_response": {}})["gates"], ["pnpm-lint"])
        command = (f"pnpm exec vitest run {self.root}/src/b.test.ts /home/someone/other/x.test.ts "
                   f"../escape/y.test.ts {'a' * 300}.test.ts")
        entry = hooks.gate_record({"hook_event_name": "PostToolUse", "tool_input": {"command": command}, "tool_response": {}}, self.root)
        self.assertEqual(entry["suites"], ["src/b.test.ts"])
        self.assertNotIn("someone", json.dumps(entry))
        for command in ["ls", "git status", "echo pnpm check", "pnpm install", "rm -rf node_modules",
                        "grep -e 'x && pnpm test ' a.txt", "echo 'pnpm check; pnpm test'", "ls # && pnpm test"]:
            self.assertIsNone(hooks.gate_record({"hook_event_name": "PostToolUse", "tool_input": {"command": command}}))

    def test_failed_interrupted_and_background_gates_are_not_reported_as_passing(self):
        failed = hooks.gate_record({"hook_event_name": "PostToolUseFailure", "tool_input": {"command": "pnpm test"},
                                    "error": "Exit code 1\nFAIL packages/a/test/x.test.ts"})
        self.assertEqual((failed["ok"], failed["exit"]), (False, 1))
        for command in ["pnpm test | tail", "pnpm test && echo after", "pnpm test; true"]:
            unknown = hooks.gate_record({"hook_event_name": "PostToolUseFailure", "tool_input": {"command": command},
                                         "error": "Exit code 1"})
            self.assertEqual((unknown["ok"], unknown["exit"]), (None, None), command)
        interrupted = hooks.gate_record({"hook_event_name": "PostToolUse", "tool_input": {"command": "pnpm test"},
                                         "tool_response": {"interrupted": True}})
        self.assertEqual((interrupted["ok"], interrupted["exit"]), (False, None))
        background = hooks.gate_record({"hook_event_name": "PostToolUse", "tool_input": {
            "command": "pnpm test", "run_in_background": True}, "tool_response": {}})
        self.assertEqual((background["ok"], background["exit"]), (None, None))
        self.record(hook_event_name="PostToolUseFailure", tool_name="Bash", agent_type="flofi-swap",
                    tool_input={"command": "pnpm check"}, error="Exit code 2")
        self.assertEqual({k: self.ledger()[0][k] for k in ("event", "gates", "ok", "exit", "agent")},
                         {"event": "test", "gates": ["pnpm-check"], "ok": False, "exit": 2, "agent": "flofi-swap"})

    def test_symlinked_ledger_directory_and_disabled_telemetry_write_nothing(self):
        (self.root / hooks.RUNS).symlink_to(self.outside, target_is_directory=True)
        self.record(hook_event_name="SessionStart", source="startup")
        self.assertEqual(sorted(p.name for p in self.outside.iterdir()), ["secret.txt"])
        (self.root / hooks.RUNS).unlink()
        os.environ["FLOFI_AGENT_TELEMETRY"] = "off"
        self.addCleanup(os.environ.pop, "FLOFI_AGENT_TELEMETRY", None)
        self.record(hook_event_name="SessionStart", source="startup")
        self.assertFalse((self.root / hooks.RUNS).exists())

    def test_existing_loose_or_linked_ledgers_are_tightened_or_refused(self):
        runs = self.root / hooks.RUNS
        runs.mkdir(mode=0o755)
        os.chmod(runs, 0o755)
        (runs / f"{SESSION}.jsonl").write_text("")
        os.chmod(runs / f"{SESSION}.jsonl", 0o644)
        self.record(hook_event_name="SessionStart", source="startup")
        self.assertEqual(stat.S_IMODE(runs.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((runs / f"{SESSION}.jsonl").stat().st_mode), 0o600)
        os.link(self.outside / "secret.txt", runs / "hardlinked.jsonl")
        (runs / "symlinked.jsonl").symlink_to(self.outside / "secret.txt")
        for session in ["hardlinked", "symlinked"]:
            with self.subTest(session=session):
                try:
                    hooks.record({"session_id": session, "hook_event_name": "SessionStart"}, self.root)
                except OSError:
                    pass
        self.assertEqual((self.outside / "secret.txt").read_text(), "outside\n")

    def test_fifo_and_oversized_ledgers_neither_hang_nor_grow(self):
        runs = self.root / hooks.RUNS
        runs.mkdir(mode=0o700)
        os.mkfifo(runs / "fifo.jsonl")
        hooks.record({"session_id": "fifo", "hook_event_name": "SessionStart"}, self.root)  # must return, not block
        (runs / f"{SESSION}.jsonl").write_bytes(b"x" * (hooks.LEDGER_LIMIT + 1))
        os.chmod(runs / f"{SESSION}.jsonl", 0o600)
        self.record(hook_event_name="SessionEnd", reason="other")
        self.assertEqual((runs / f"{SESSION}.jsonl").stat().st_size, hooks.LEDGER_LIMIT + 1)

    def test_session_start_binds_the_ledger_to_the_reviewed_commit(self):
        subprocess.run(["git", "add", "CLAUDE.md"], cwd=self.root, check=True)
        subprocess.run(["git", "-c", "user.email=f@example.invalid", "-c", "user.name=f", "commit", "-qm", "fixture"],
                       cwd=self.root, check=True)
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=self.root, capture_output=True, text=True).stdout.strip()
        self.record(hook_event_name="SessionStart", source="startup")
        self.assertEqual(self.ledger()[0]["head"], head)

    def test_specialist_rows_record_the_reviewed_commit_and_uncommitted_state(self):
        subprocess.run(["git", "add", "CLAUDE.md"], cwd=self.root, check=True)
        subprocess.run(["git", "-c", "user.email=f@example.invalid", "-c", "user.name=f", "commit", "-qm", "fixture"],
                       cwd=self.root, check=True)
        head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=self.root, capture_output=True, text=True).stdout.strip()
        self.record(hook_event_name="SubagentStart", agent_type="flofi-swap", agent_id="a1")
        self.record(hook_event_name="SubagentStop", agent_type="flofi-swap", agent_id="a1", last_assistant_message="")
        start, stop = self.ledger()
        self.assertEqual((start["head"], stop["head"], stop["dirty"]), (head, head, True))  # fixture has untracked files

    def test_the_review_hand_off_is_readable_and_leaves_the_commit_clean(self):
        git = lambda *args: subprocess.run(["git", "-c", "user.email=f@example.invalid", "-c", "user.name=f", *args], cwd=self.root, check=True)
        git("add", "-A")
        git("commit", "-qm", "x")
        self.assertIs(hooks.worktree_state(self.root)["dirty"], False)
        (self.root / hooks.HANDOFF).mkdir()
        head = hooks.worktree_state(self.root)["head"][:12]
        for name in (f"{head}-security.diff", f"{head}-security.json"):
            (self.root / hooks.HANDOFF / name).write_text("diff\n")
        self.assertIs(hooks.worktree_state(self.root)["dirty"], False)
        self.assertIsNone(self.guard("Read", file_path=f"{hooks.HANDOFF}/{head}-security.diff"))
        # Only this commit's hand-off: one of another commit, instructions in the folder or any other file leave the state unclean.
        for path in (f"{hooks.HANDOFF}/{'f' * 12}-security.diff", f"{hooks.HANDOFF}/security.diff", f"{hooks.HANDOFF}/CLAUDE.md",
                     f"{hooks.HANDOFF}/{head}-rules.md", f"{hooks.HANDOFF}-2/{head}-a.diff", f"src/{hooks.HANDOFF}/{head}-a.diff", "src/new.ts"):
            with self.subTest(path=path):
                (self.root / path).parent.mkdir(exist_ok=True)
                (self.root / path).write_text("x\n")
                self.assertIs(hooks.worktree_state(self.root)["dirty"], True)
                (self.root / path).unlink()

    def test_hook_scope_matches_guard_and_never_records_build_label(self):
        import agent_guard
        subprocess.run(["git", "add", "CLAUDE.md"], cwd=self.root, check=True)
        subprocess.run(["git", "-c", "user.email=f@example.invalid", "-c", "user.name=f", "commit", "-qm", "base"],
                       cwd=self.root, check=True)
        head = hooks.worktree_state(self.root)["head"]
        with unittest.mock.patch.dict(os.environ, {"FLOFI_REVIEW_BASE": "HEAD", "FLOFI_REVIEW_BUILD": "private-label"}):
            self.record(hook_event_name="SubagentStart", agent_type="flofi-swap", agent_id="a1")
            row = self.ledger()[0]
            self.assertEqual(row["scope"], agent_guard.review_identity(head, root=self.root)["scope"])
            self.assertNotIn("private-label", str(row))
            self.assertNotEqual(row["scope"], agent_guard.review_identity(head, "other", self.root)["scope"])

    def test_worktree_state_is_unknown_not_clean_when_git_fails(self):
        self.assertEqual(hooks.worktree_state(self.outside), {"head": None, "dirty": None})
        original = hooks.subprocess.run
        self.addCleanup(setattr, hooks.subprocess, "run", original)

        def slow(*_args, **_kwargs):
            raise hooks.subprocess.TimeoutExpired("git", 5)
        hooks.subprocess.run = slow
        self.assertEqual(hooks.worktree_state(self.root), {"head": None, "dirty": None})
        hooks.subprocess.run = original
        self.record(hook_event_name="SubagentStart", agent_type="flofi-swap", agent_id="a1")
        self.assertEqual(self.ledger()[0]["event"], "subagent_start")  # the row is never dropped

    def test_session_start_without_git_still_records_the_row(self):
        hooks.record({"session_id": SESSION, "hook_event_name": "SessionStart", "source": "startup"}, self.root)
        self.assertEqual((self.ledger()[0]["event"], self.ledger()[0]["head"]), ("session_start", None))

    def test_symlinked_claude_directory_writes_nothing(self):
        moved = Path(self.outside, "claude")
        (self.root / ".claude").rename(moved)
        (self.root / ".claude").symlink_to(moved, target_is_directory=True)
        self.record(hook_event_name="SessionStart", source="startup")
        self.assertFalse((moved / "flofi-agent-runs").exists())

    def test_guard_denials_record_only_agent_identity_and_tool(self):
        decision = hooks.guard({"session_id": SESSION, "agent_type": "flofi-security", "agent_id": "a1",
                                "tool_name": "Read", "tool_input": {"file_path": ".env.local-SECRET=abc"},
                                "cwd": str(self.root)}, self.root)
        self.assertEqual(decision["hookSpecificOutput"]["permissionDecision"], "deny")
        hooks.guard({"session_id": SESSION, "agent_type": "flofi-security", "agent_id": "a1", "tool_name": "Bash",
                     "tool_input": {"command": "echo SECRET"}}, self.root)
        rows = self.ledger()
        self.assertEqual(set(rows[0]), {"v", "t", "scope", "event", "agent", "agentId", "tool"})
        self.assertEqual([(r["event"], r["agent"], r["tool"]) for r in rows],
                         [("guard_deny", "flofi-security", "Read"), ("guard_deny", "flofi-security", "other")])
        self.assertNotIn("SECRET", (self.root / hooks.RUNS / f"{SESSION}.jsonl").read_text())
        self.assertIsNone(hooks.guard({"session_id": SESSION, "tool_name": "Edit", "tool_input": {}}, self.root))

    def test_a_delivered_hand_back_records_only_identity_and_its_validated_result(self):
        secret = "seed phrase abandon ability able about above absent absorb abstract absurd abuse access accident"
        report = (f"Finding quotes {secret} and src/a.ts:1.\nFLOFI_REVIEW_RESULT "
                  '{"domain":"flofi-security","result":"findings","findings":1,"highest":"medium"}')
        event = {"session_id": SESSION, "agent_type": "flofi-security", "agent_id": "a1", "cwd": str(self.root),
                 "tool_name": "SubagentHandback", "tool_input": {"message": report}}
        self.assertIsNone(hooks.guard(event, self.root))
        rows = self.ledger()
        self.assertEqual(rows[0]["event"], "handback")
        self.assertEqual(set(rows[0]), {"v", "t", "scope", "event", "agent", "agentId", "review"})
        self.assertEqual(rows[0]["review"], {"result": "findings", "findings": 1, "highest": "medium"})
        raw = (self.root / hooks.RUNS / f"{SESSION}.jsonl").read_text()
        for leaked in [secret, "src/a.ts", "Finding quotes"]:
            self.assertNotIn(leaked, raw)
        # Another domain's trailer is never promoted; a refused hand-back and other agents' hand-backs write no row.
        self.assertIsNone(hooks.guard({**event, "tool_input": {"message": report.replace("flofi-security", "flofi-swap")}}, self.root))
        self.assertIsNone(self.ledger()[1]["review"])
        self.assertIsNotNone(hooks.guard({**event, "tool_input": {"message": ""}}, self.root))
        self.assertIsNone(hooks.guard({**event, "agent_type": "general-purpose"}, self.root))
        self.assertEqual([row["event"] for row in self.ledger()], ["handback", "handback", "guard_deny"])
        # A ledger that cannot be written never turns the allowed hand-back into a denial.
        (self.root / hooks.RUNS / f"{SESSION}.jsonl").unlink()
        (self.root / hooks.RUNS / f"{SESSION}.jsonl").symlink_to(self.outside / "secret.txt")
        self.assertIsNone(hooks.guard(event, self.root))
        self.assertEqual((self.outside / "secret.txt").read_text(), "outside\n")

    def test_every_row_has_exactly_the_documented_fields(self):
        common = {"v", "t", "scope", "event"}
        reviewed = common | {"agent", "agentId", "head", "dirty"}
        agent = {"agent_type": "flofi-security", "agent_id": "a1"}
        for event, fields in [
                ({"hook_event_name": "SessionStart", "source": "startup"}, common | {"definitions", "head", "source"}),
                ({"hook_event_name": "SubagentStart", **agent}, reviewed), ({"hook_event_name": "SubagentStop", **agent}, reviewed | {"review"}),
                ({"hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_input": {"command": "pnpm lint"}, "tool_response": {}},
                 common | {"gates", "piped", "suites", "scopes", "agent", "ok", "exit"}),
                ({"hook_event_name": "SessionEnd", "reason": "clear"}, common | {"reason"})]:
            with self.subTest(event=event["hook_event_name"]):
                self.record(**event, prompt="private", last_assistant_message="private", reason_detail="private")
                self.assertEqual(set(self.ledger()[-1]), fields)
        raw = (self.root / hooks.RUNS / f"{SESSION}.jsonl").read_text()
        for leaked in ("private", str(self.root), "transcript"):
            self.assertNotIn(leaked, raw)

    def test_record_cli_never_blocks_or_prints(self):
        env = {**os.environ, "FLOFI_AGENT_TELEMETRY": "off"}
        for body in ["", "{broken", "[]", json.dumps({"hook_event_name": "SubagentStop", "session_id": SESSION})]:
            with self.subTest(body=body):
                result = subprocess.run([sys.executable, str(HOOK), "record"], input=body, text=True,
                                        capture_output=True, timeout=15, env=env)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))


class ProjectWiring(unittest.TestCase):
    def test_docker_build_context_excludes_claude_development_state(self):
        rules = (HOOK.parents[2] / ".dockerignore").read_text().splitlines()
        self.assertIn("**/.claude", rules)
        self.assertIn(hooks.HANDOFF, rules)

    def test_settings_route_every_hook_to_an_implemented_mode(self):
        settings = json.loads((HOOK.parents[1] / "settings.json").read_text())
        script = "${CLAUDE_PROJECT_DIR}/.claude/hooks/flofi_agent_hooks.py"
        for event, groups in settings["hooks"].items():
            for group in groups:
                for hook in group["hooks"]:
                    self.assertEqual(hook["type"], "command")
                    self.assertEqual((hook["command"], hook["args"][0], hook["args"][-1]), ("sh", "-c", script))
                    self.assertIn("guard || exit 2" if event == "PreToolUse" else "record 2>/dev/null || exit 0", hook["args"][1])
        guard = settings["hooks"]["PreToolUse"][0]
        self.assertEqual((guard["matcher"], guard["hooks"][0]["onFailure"]), ("*", "block"))


class GuardDispatch(unittest.TestCase):
    """The hook commands exactly as the settings hold them. Exit 2 blocks a PreToolUse call, whatever `onFailure` says."""

    MAIN = {"session_id": SESSION, "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {"command": "git push"}}

    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.shell_only = Path(scratch, "bin")
        self.shell_only.mkdir()
        for name in ("sh", "cat"):
            (self.shell_only / name).symlink_to(shutil.which(name))
        self.hooks = json.loads((HOOK.parents[1] / "settings.json").read_text())["hooks"]

    def run_hook(self, event, root=HOOK.parents[2], path=None, name="PreToolUse"):
        hook = self.hooks[name][0]["hooks"][0]
        args = [arg.replace("${CLAUDE_PROJECT_DIR}", str(root)) for arg in hook["args"]]
        env = {**os.environ, "FLOFI_AGENT_TELEMETRY": "off", **({"PATH": str(path)} if path else {})}
        return subprocess.run([hook["command"], *args], input=event if isinstance(event, str) else json.dumps(event), text=True,
                              capture_output=True, timeout=hook["timeout"], env=env)

    def broken(self):
        return {"no hook file": {"root": "/nonexistent"}, "no python": {"path": self.shell_only}}

    def test_an_administrative_failure_never_blocks_the_main_session(self):
        # Text that looks like a reviewer's event is escaped inside a value, and a key that only ends like one is not one.
        quoted = {**self.MAIN, "tool_input": {"command": json.dumps({"agent_type": "flofi-swap"})}}
        spawning = {**self.MAIN, "tool_name": "Agent", "tool_input": {"subagent_type": "flofi-swap", "prompt": "x"}}
        large = {**self.MAIN, "tool_name": "Write", "tool_input": {"content": "é\"\n\\" * 200_000}}
        for case, where in {"healthy": {}, **self.broken()}.items():
            for event in (self.MAIN, quoted, spawning, large):
                with self.subTest(case=case, tool=event["tool_name"]):
                    result = self.run_hook(event, **where)
                    self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))

    def test_a_subagent_is_never_allowed_by_a_guard_that_cannot_answer(self):
        for identity in ({"agent_type": "flofi-security", "agent_id": "a1"}, {"agent_type": "flofi-security"}, {"agent_id": "a1"},
                         {"agent_type": "Explore", "agent_id": "a1"}):
            for tool, tool_input in (("Bash", {"command": "git push"}), ("Read", {"file_path": "AGENTS.md"}), ("Edit", {"file_path": "a"})):
                # The identity may come before or after the tool's fields.
                for event in ({**self.MAIN, **identity, "tool_name": tool, "tool_input": tool_input},
                              {**identity, **self.MAIN, "tool_name": tool, "tool_input": tool_input}):
                    for case, where in self.broken().items():
                        with self.subTest(identity=identity, tool=tool, case=case):
                            self.assertEqual(self.run_hook(event, **where).returncode, 2)

    def test_recording_never_holds_a_session_or_a_finishing_subagent(self):
        # Python exits 2 when it cannot open its script, and a SubagentStop hook that exits 2 keeps the subagent from stopping.
        for name in self.hooks.keys() - {"PreToolUse"}:
            event = {"session_id": SESSION, "hook_event_name": name, "agent_type": "Explore", "agent_id": "a1", "tool_name": "Bash"}
            for case, where in {"healthy": {}, **self.broken()}.items():
                for body in (event, "", "{broken"):
                    with self.subTest(event=name, case=case, body=str(body)[:8]):
                        result = self.run_hook(body, name=name, **where)
                        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", ""))

    def test_a_working_guard_still_decides_every_reviewer_call(self):
        reviewer = {**self.MAIN, "agent_type": "flofi-security", "agent_id": "a1"}
        for tool, tool_input, denied in [("Bash", {"command": "git status"}, True), ("Edit", {"file_path": "AGENTS.md"}, True),
                                         ("Read", {"file_path": "/etc/hostname"}, True), ("Read", {"file_path": ".env.local"}, True),
                                         ("Read", {"file_path": "AGENTS.md"}, False), ("SubagentHandback", {"message": "report"}, False)]:
            with self.subTest(tool=tool, tool_input=tool_input):
                result = self.run_hook({**reviewer, "tool_name": tool, "tool_input": tool_input})
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual('"permissionDecision": "deny"' in result.stdout, denied)
        explore = self.run_hook({**self.MAIN, "agent_type": "Explore", "agent_id": "a1"})
        self.assertEqual((explore.returncode, explore.stdout), (0, ""))

    def test_input_that_names_nobody_is_refused(self):
        for body in ("", "{broken", "[]", "{}", '{"session_id":"s"}'):
            with self.subTest(body=body):
                self.assertEqual(self.run_hook(body).returncode, 2)


class OfflineProbe(unittest.TestCase):
    def setUp(self):
        scratch = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(probe, "ROOT", Path(scratch)))
        server = self.enterContext(patch.object(probe.http.server, "ThreadingHTTPServer"))
        server.return_value.__enter__.return_value.server_port = 4321
        self.enterContext(patch.object(probe.threading, "Thread"))
        self.version = self.enterContext(patch.object(probe.subprocess, "check_output", return_value="2.1.327"))
        self.claude = self.enterContext(patch.object(probe.subprocess, "run"))

    def test_only_auto_mode_handback_subprocess_receives_compatibility_flags(self):
        def init_result(argv, **_kwargs):
            session_id = argv[argv.index("--session-id") + 1]
            init = {"type": "system", "subtype": "init", "session_id": session_id}
            return subprocess.CompletedProcess(argv, 0, json.dumps(init), "")

        self.claude.side_effect = init_result
        parent = {"CLAUDE_CODE_AUTO_MODE_SERVER": "1", "CLAUDE_CODE_SENDMESSAGE_HANDBACK": "parent"}
        with patch.dict(os.environ, parent), patch.object(probe, "DOMAINS", ()):
            probe.read_only_phase()
            probe.handback_phase()
            self.assertEqual({key: os.environ[key] for key in parent}, parent)

        default, handback = self.claude.call_args_list
        self.assertNotIn("--permission-mode", default.args[0])
        self.assertEqual(handback.args[0][-3:-1], ["--permission-mode", "auto"])
        for call in (default, *self.version.call_args_list):
            for key in parent:
                self.assertNotIn(key, call.kwargs["env"])
        self.assertEqual(handback.kwargs["env"]["CLAUDE_CODE_AUTO_MODE_SERVER"], "0")
        self.assertEqual(handback.kwargs["env"]["CLAUDE_CODE_SENDMESSAGE_HANDBACK"], "1")
        self.assertEqual(handback.kwargs["env"]["ANTHROPIC_BASE_URL"], "http://127.0.0.1:4321")

    def test_empty_stderr_reports_only_allowlisted_structured_error_details(self):
        event = {"type": "result", "subtype": "error_during_execution", "is_error": True,
                 "errors": ["Auto mode could not check permission. private-message", "aborted_tools"],
                 "result": "private-result", "session_id": "private-session"}
        stdout = "\n".join(["private-banner", '{"private-malformed"', json.dumps(event)])
        self.claude.return_value = subprocess.CompletedProcess([], 1, stdout, "  ")
        with self.assertRaises(RuntimeError) as failure:
            probe.run_claude(None, SESSION)
        self.assertEqual(str(failure.exception), "Claude Code probe run failed (exit 1): structured result "
                         "error_during_execution, error count 2, Auto Mode permission check failed, aborted_tools, "
                         "malformed stream JSON")

    def test_stderr_remains_preferred_and_unknown_stdout_fields_are_omitted(self):
        event = {"type": "result", "subtype": "private-subtype", "is_error": True,
                 "errors": ["private-message"], "stop_reason": "private-reason"}
        stdout = json.dumps(event)
        self.claude.return_value = subprocess.CompletedProcess([], 1, stdout, "CLI error\n")
        with self.assertRaisesRegex(RuntimeError, r"\(exit 1\): CLI error$"):
            probe.run_claude(None, SESSION)
        self.claude.return_value = subprocess.CompletedProcess([], 1, stdout, "")
        with self.assertRaisesRegex(RuntimeError, r"\(exit 1\): structured result unknown error subtype, error count 1$"):
            probe.run_claude(None, SESSION)

    def test_malformed_stream_fails_even_with_successful_exit_and_init(self):
        init = {"type": "system", "subtype": "init", "session_id": SESSION}
        stdout = json.dumps(init) + '\n{"private-malformed"'
        self.claude.return_value = subprocess.CompletedProcess([], 0, stdout, "")
        with self.assertRaisesRegex(RuntimeError, r"\(exit 0\): no structured error in stdout, malformed stream JSON$"):
            probe.run_claude(None, SESSION)


if __name__ == "__main__":
    unittest.main()

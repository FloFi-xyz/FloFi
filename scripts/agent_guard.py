#!/usr/bin/env python3
"""Repository-owned ownership and regression evidence contracts (no AI/network).

Ownership is an explicit file inventory, not a permissive directory glob. Relevant
suite references describe coverage, not execution. Only verify-results checks a
fresh test report; CircleCI still owns complete release certification.
"""

import argparse
from collections import Counter, defaultdict
import difflib
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tomllib
import unicodedata


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = "docs/engineering/coverage.json"
DOMAINS = tuple("flofi-" + name for name in (
    "swap", "bridge", "lending", "liquidity", "transfer-payments", "workflow",
    "chat", "mcp", "channels", "wallet-execution", "security", "developers",
    "automations", "frontend-ux", "admin-analytics", "data-privacy",
    "infrastructure-ci", "protocol-integrations", "payments-billing",
))
# Claude Code twins of the Codex roles. They are generated from the Codex
# definitions, read-only and bounded by the project hook; see CLAUDE-CODE.md.
CLAUDE_SETTINGS = ".claude/settings.json"
CLAUDE_HOOK = ".claude/hooks/flofi_agent_hooks.py"
CLAUDE_RUNS = ".claude/flofi-agent-runs"
# Main's untracked diffs for the specialists, named after the commit they show. Those of the current commit neither select a reviewer nor make it
# unclean; an older one or any other file does. `check` refuses the folder until it is deleted.
REVIEW_HANDOFF = ".flofi-review"
CLAUDE_AGENTS = frozenset(f".claude/agents/{domain}.md" for domain in DOMAINS)
CLAUDE_FILES = CLAUDE_AGENTS | {CLAUDE_SETTINGS, CLAUDE_HOOK}
# Specialists have no shell: Read is their only tool. Main runs every command for them.
# Claude Code (auto mode) appends its report hand-back to every subagent whatever `tools` says, and then delivers only
# a report sent through it. The guard allows exactly that one extra tool (one non-empty message, no side effects).
CLAUDE_HANDBACK = "SubagentHandback"
CLAUDE_FRONTMATTER = {"tools": "Read", "model": "inherit",
                      "disallowedTools": "Agent, Bash, Edit, Write, NotebookEdit, Grep, Glob, WebFetch, WebSearch, mcp__*"}
_HOOK_PATH = "${CLAUDE_PROJECT_DIR}/" + CLAUDE_HOOK
# Recording is observation only: without Python or the hook file it does nothing. Python's own exit 2 would hold a subagent that is finishing.
CLAUDE_RECORD_DISPATCH = 'python3 -I "$1" record 2>/dev/null || exit 0'
_RECORD = [{"hooks": [{"type": "command", "command": "sh", "args": ["-c", CLAUDE_RECORD_DISPATCH, "flofi-review-record", _HOOK_PATH],
                       "timeout": 10}]}]
_RECORD_BASH = [{"matcher": "Bash", **_RECORD[0]}]
# Claude Code marks a subagent's event, and a session started as an agent, with these keys. Quotes inside a longer value are escaped, so quoted
# text does not look like one. Without them it is the main session, which goes on without Python or the hook file. Any other event needs the
# guard's answer: exit 2 refuses the call.
CLAUDE_GUARD_DISPATCH = """event=$(cat)
case $event in
*'"agent_type"'*|*'"agent_id"'*) printf %s "$event" | python3 -I "$1" guard || exit 2 ;;
'{'*'"tool_name"'*'}') ;;
*) echo 'FloFi review guard: unreadable hook input' >&2; exit 2 ;;
esac"""
CLAUDE_SETTINGS_CONTENT = {"hooks": {
    "SessionStart": _RECORD, "SubagentStart": _RECORD, "SubagentStop": _RECORD, "SessionEnd": _RECORD,
    "PreToolUse": [{"matcher": "*", "hooks": [{"type": "command", "command": "sh",
                                               "args": ["-c", CLAUDE_GUARD_DISPATCH, "flofi-review-guard", _HOOK_PATH],
                                               "timeout": 10, "onFailure": "block"}]}],
    "PostToolUse": _RECORD_BASH, "PostToolUseFailure": _RECORD_BASH,
}}
FINANCIAL_ACTIONS = frozenset({"flofi-swap", "flofi-bridge", "flofi-lending", "flofi-liquidity", "flofi-transfer-payments"})
SHARED_CORE_DOMAINS = frozenset({
    "flofi-workflow", "flofi-security", "flofi-swap", "flofi-bridge", "flofi-lending", "flofi-liquidity",
    "flofi-transfer-payments", "flofi-wallet-execution", "flofi-mcp", "flofi-developers", "flofi-chat",
    "flofi-frontend-ux", "flofi-data-privacy", "flofi-channels", "flofi-automations",
})
# Changes to a suite do not change every consumer of each module citing it.
# Retain its primary owners and explicitly linked authority and isolation reviewers.
BOUNDARIES = frozenset({"flofi-security", "flofi-workflow", "flofi-wallet-execution", "flofi-data-privacy",
                        "flofi-payments-billing"})
TEST_PATH = re.compile(r"(?:\.(?:test|spec|test-harness)\.[^/]+$|^scripts/test_.*\.py$|^tests/|/(?:test|e2e|test-utils)/)")
MAX_CONCURRENT_REVIEWS = 3
LEDGER_LIMIT = 1 << 20  # the hook stops appending at this size
# Instruction files change how work is done, not a product domain: their owner and security review every edit. Only text known to be administrative
# stops there. Every other edit also asks each authority reviewer (BOUNDARIES), and one that may bring text the diff does not show asks everybody.
# An earlier review never survives one (`unchanged_review`). The manifest is compared with its base revision instead.
# ADR-0012 is one of them: AGENTS.md and the scope guard leave the limits of automation wallets to it.
GOVERNANCE_PATHS = frozenset({"AGENTS.md", "CLAUDE.md", "docs/SCOPE_GUARD.md", "docs/adr/ADR-0012-automation-wallets.md"})
INSTRUCTION_NAMES = frozenset({"AGENTS.md", "AGENTS.override.md", "CLAUDE.md", "CLAUDE.local.md"})
GOVERNANCE_REVIEWERS = ("flofi-infrastructure-ci", "flofi-security")
# `## ` sections; "" is the text before the first heading. A heading itself is never administrative: it decides what this list means.
ADMINISTRATIVE_SECTIONS = {
    "AGENTS.md": frozenset({"UX Copy & Communication Governance", "Work", "Validate"}),
    "CLAUDE.md": frozenset({"", "Working style"}),
    "docs/SCOPE_GUARD.md": frozenset({"Checks and history"}),
}
# Any Markdown heading, and the line that turns the one above it into a heading.
HEADING = re.compile(r" {0,3}(?:(#{1,6})(?:\s+(.*?))?[\s#]*|=+\s*|-{2,}\s*)")
LIST_ITEM = re.compile(r"\s*(?:[-*+]|\d+[.)])\s")
# An administrative paragraph or list item can still name an authority. English and Portuguese stems, without accents. They only add reviewers.
INSTRUCTION_TOPICS = {name: re.compile(rf"\b(?:un|re|co|pre|non|multi)?-?(?:{stems})", re.I) for name, stems in {
    "flofi-workflow": r"workflow|financ|money|dinheiro|fund(?:s|ed|os?)?\b|amount|valor|quantia|asset|ativo|balance|saldo|swap|bridge|lend|borrow"
                      r"|emprest|liquid|transfer|transac|execu|simul|reconcil|recover|recupera|settle|mainnet|protocol|recipient|destinat|slippage"
                      r"|payload|deposit|withdraw|saque|irrevers",
    "flofi-wallet-execution": r"wallet|carteira|sign(?:s|ed|ing|atures?|ers?)?\b|assin|custod|approv|aprov|authoriz|autoriz|transac|execu|mainnet"
                              r"|seed|mnemonic|private key|chave|delega|allowance|spend|broadcast|payload|consent|permiss|submit|submiss|envia"
                              r"|confirm|irrevers|limit|funded|automations?\b|automac|review (?:step|card|screen)|ADR-0012",
    "flofi-data-privacy": r"privac|privad|personal|pessoa[il]|tenant|isola|consent|retain|retention|retenc|delet|erase|apaga|exclu[ia]|database"
                          r"|postgres|migra|telemetr|contact|contato|transcri|conversa|user data|dados|PII\b|LGPD|GDPR|legal hold",
    "flofi-payments-billing": r"fees?\b|taxas?\b|tarifa|bill(?:ing|ed)?\b|payment|paid\b|pagament|pagar|charg|cobra|pric(?:e|ing)|precos?\b"
                              r"|invoic|fatura|refund|reembols|subscri|moneti[zs]|bps\b|platform.?fee",
}.items()}
# Claude Code loads `@path` from an instruction file, and a code fence or an HTML comment decides if the text around it counts.
HIDDEN_REACH = re.compile(r"(?<![\w`])@\S|^\s*(?:```|~~~)|<!--|-->")
MANIFEST_DIFF_KEYS = frozenset({"modules", "suites", "requiredUnitSuites", "requiredPostgresSuites"})
MANIFEST_OWNER = "flofi-infrastructure-ci"
# A domain selected only for these reasons is a dependency-only reviewer; any other reason makes it must-review. `review` expects every
# must-review domain, every selected boundary (BOUNDARIES: security, workflow, wallet, privacy, billing) and, for a shared financial source, the
# financial actions; another dependency-only domain is asked only when the diff changes something it uses.
DEPENDENCY_ONLY_REASONS = frozenset({"dependency", "shared financial core"})


def git_paths(root=ROOT):
    result = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        cwd=root, check=True, capture_output=True,
    )
    return sorted(set(p.decode() for p in result.stdout.split(b"\0") if p))


def handoff_pathspec(head):
    """Everything but the review hand-off of this commit."""
    return ["--", ".", *(f":(exclude,glob){REVIEW_HANDOFF}/{head[:12]}-*.{kind}" for kind in ("diff", "json") if head)]


def maintained(path):
    """Conservative universe: unknown new roots/files are included by default.

    Documentation, vendored legal material and test fixtures are not production
    modules. Their tests/governance remain in the existing certification gates.
    Agent definitions are checked separately against the exact 19-domain set.
    """
    p = PurePosixPath(path)
    if path.startswith("docs/"):
        # Published schemas and machine-consumed policy are maintained contracts.
        # Build reports and this guard's own manifest are validated separately.
        return (not path.startswith(("docs/builds/", "docs/engineering/"))
                and p.suffix in {".json", ".yaml", ".yml", ".sql", ".toml"})
    if path.startswith(("tests/", "third_party/", "prompts/", "LICENSES/", ".codex/agents/", ".claude/agents/")):
        return False
    if p.suffix == ".md" or p.name in {"LICENSE", "NOTICE", ".DS_Store"}:
        return False
    if any(part in {"test", "e2e", "test-utils", "__pycache__"} for part in p.parts):
        return False
    return not (".test." in p.name or ".spec." in p.name or ".test-harness." in p.name
                or p.name.startswith("test_") or p.suffix == ".pyc")


def safe_path(path):
    return (isinstance(path, str) and bool(path) and "\\" not in path
            and not PurePosixPath(path).is_absolute()
            and all(part not in {".", ".."} for part in path.split("/")))


def load(root=ROOT):
    return json.loads((root / MANIFEST).read_text())


def codex_contract(agent):
    """Split a Codex role into the shared preamble and its one-line specialty."""
    lines = agent["developer_instructions"].strip().split("\n")
    if not lines[-1].startswith("Specialty: ") or any(line.startswith("Specialty:") for line in lines[:-1]):
        raise ValueError(f"{agent['name']}: Codex instructions must end with one Specialty line")
    return "\n".join(lines[:-1]).strip(), lines[-1].removeprefix("Specialty: ").strip()


def claude_agent_text(agent):
    """Deterministic Claude Code twin of one Codex role (no ownership copy)."""
    name = agent["name"]
    shared, specialty = codex_contract(agent)
    description = (f"{agent['description']} Use proactively for read-only FloFi engineering review when "
                   f"`agent_guard.py impact` selects {name}. Returns structured findings; never edits, "
                   "commits, deploys or signs.")
    front = [("name", name), ("description", json.dumps(description)),
             *((key, CLAUDE_FRONTMATTER[key]) for key in ("tools", "disallowedTools", "model"))]
    return "\n".join(["---", *(f"{key}: {value}" for key, value in front), "---", "",
        f"# {name} — FloFi engineering review specialist", "",
        f"Generated from `.codex/agents/{name}.toml` by `python3 scripts/agent_guard.py claude-agents --overwrite`.",
        "Main owns all edits. This Claude reviewer always has Read only, even when Codex permits assigned edits.", "",
        shared, "", "## Specialty", "", specialty, "",
        f"Use the focused `agent_guard.py domain {name} --base <ref>` report from main. Check changed ownership, dependencies, suites",
        "and gaps against `docs/engineering/coverage.json`. Check required unit and PostgreSQL cases stay unconditional.",
        "Ask main for missing diffs, searches and test results. Never spawn agents, edit, run commands or read secrets.",
        f"The guard in `{CLAUDE_HOOK}` confines Read to permitted repository files. Report denials to main.",
        "The only extra tool allowed in auto mode delivers your report to main.", "",
        "## Findings contract", "",
        "Deliver one report to main, most severe first:",
        "- Each finding: severity (critical, high, medium or low), concrete defect, impacted `file:line` or",
        "  symbol, reproduction or test command with its actual result or \"not run\", affected domains and",
        "  evidence limits.",
        "- Coverage gaps and checks you could not perform.",
        "- \"No concrete findings\" when that is the honest result.", "",
        "End the report with exactly one final line and nothing after it:", "",
        "FLOFI_REVIEW_RESULT {\"domain\":\"" + name + "\",\"result\":\"<findings|no-findings|blocked>\","
        "\"findings\":<count>,\"highest\":\"<critical|high|medium|low|none>\"}", "",
        "Use `blocked` when the review could not be completed.", "",
        f"Delivery: when `{CLAUDE_HANDBACK}` is among your tools, your last step is one call to it with the whole",
        "report, that final line included, as `message`; only that call reaches main (plain text after it is not",
        "delivered). Without it, end your final message with the report.", ""])


def parse_claude_agent(text):
    """Strict YAML subset: exact keys in order, plain scalars, JSON-quoted description."""
    match = re.fullmatch(r"---\n((?:[A-Za-z]+: [^\n]+\n)+)---\n(.+)", text, re.S)
    if not match:
        raise ValueError("frontmatter must open on line 1 and close with ---")
    fields = dict(line.split(": ", 1) for line in match[1].splitlines())
    if list(fields) != ["name", "description", "tools", "disallowedTools", "model"]:
        raise ValueError("frontmatter fields must be name, description, tools, disallowedTools, model")
    description = json.loads(fields["description"])
    if not isinstance(description, str) or not description.strip():
        raise ValueError("description must be a non-empty quoted string")
    for key in ("name", "tools", "disallowedTools", "model"):
        if not re.fullmatch(r"[A-Za-z0-9_*-]+(?:, [A-Za-z0-9_*-]+)*", fields[key]):
            raise ValueError(f"{key} must be a plain scalar")
    return {**fields, "description": description}, match[2]


def claude_errors(root, paths, codex):
    """Exact 19 generated read-only twins, bounded settings and no local Claude state."""
    errors = []
    for path in paths:
        parts = PurePosixPath(path).parts
        if ".claude" in parts[1:]:
            errors.append(f"{path}: nested Claude project configuration is not allowed")
        elif parts[0] == ".claude" and path not in CLAUDE_FILES:
            errors.append(f"{path}: unexpected project Claude file (keep local state ignored)")
    agents_dir = root / ".claude/agents"
    present = {str(p.relative_to(root)) for p in agents_dir.rglob("*")} if agents_dir.is_dir() else set()
    for path in sorted(present - CLAUDE_AGENTS):
        errors.append(f"{path}: Claude agent definitions must cover exactly the 19 FloFi domains")
    for path in sorted(CLAUDE_AGENTS):
        target, name = root / path, PurePosixPath(path).stem
        if agents_dir.is_symlink() or target.is_symlink() or not target.is_file():
            errors.append(f"{path}: missing or non-regular Claude agent")
            continue
        text = target.read_text()
        try:
            fields, _ = parse_claude_agent(text)
            if fields["name"] != name or any(fields[k] != v for k, v in CLAUDE_FRONTMATTER.items()):
                errors.append(f"{path}: name, read-only tools or model inheritance changed")
        except ValueError as exc:
            errors.append(f"{path}: invalid frontmatter: {exc}")
        if name in codex:
            try:
                if text != claude_agent_text(codex[name]):
                    errors.append(f"{path}: out of sync with .codex/agents/{name}.toml; "
                                  "run python3 scripts/agent_guard.py claude-agents")
            except ValueError as exc:
                errors.append(str(exc))
    shared = set()
    for agent in codex.values():
        try:
            shared.add(codex_contract(agent)[0])
        except ValueError:
            pass
    if len(shared) > 1:
        errors.append("Codex agents must share one identical contract preamble")
    settings, hook = root / CLAUDE_SETTINGS, root / CLAUDE_HOOK
    try:
        if settings.is_symlink() or json.loads(settings.read_text()) != CLAUDE_SETTINGS_CONTENT:
            errors.append(f"{CLAUDE_SETTINGS}: must contain exactly the FloFi lifecycle and read-only guard hooks")
    except (OSError, ValueError):
        errors.append(f"{CLAUDE_SETTINGS}: missing or invalid project Claude settings")
    if hook.is_symlink() or not hook.is_file():
        errors.append(f"{CLAUDE_HOOK}: missing or non-regular hook")
    return errors


def validate(data, paths, root=ROOT):
    errors = []
    if data.get("version") != 1:
        errors.append("Unsupported coverage manifest version")
    definitions = {}
    for path in sorted((root / ".codex/agents").glob("*.toml")):
        try:
            agent = tomllib.loads(path.read_text())
            if set(agent) != {"name", "description", "developer_instructions"}:
                errors.append(f"{path.name}: unexpected/missing agent fields")
            for key in ("name", "description", "developer_instructions"):
                if not isinstance(agent.get(key), str) or not agent[key].strip():
                    errors.append(f"{path.name}: invalid {key}")
            name = agent.get("name")
            if name in definitions or path.stem != name:
                errors.append(f"{path.name}: duplicate name or filename mismatch")
            definitions[name] = agent
        except (ValueError, OSError) as exc:
            errors.append(f"{path.name}: {exc}")
    if set(definitions) != set(DOMAINS):
        errors.append("Agent definitions must cover exactly the 19 FloFi domains")
    errors.extend(claude_errors(root, paths, {
        name: agent for name, agent in definitions.items() if name in DOMAINS
        and all(isinstance(agent.get(key), str) for key in ("name", "description", "developer_instructions"))}))
    config = tomllib.loads((root / ".codex/config.toml").read_text())
    if config != {"agents": {"max_concurrent_threads_per_session": 3}}:
        errors.append("Project Codex configuration must retain the bounded agent pool")
    suites = data.get("suites", {})
    for name, suite in suites.items():
        reviewers = suite.get("reviewers", [])
        if (not isinstance(reviewers, list) or not all(r in DOMAINS for r in reviewers)
                or len(reviewers) != len(set(reviewers))):
            errors.append(f"{name}: invalid suite reviewers")
        path = suite.get("path")
        if not safe_path(path) or not (root / path).is_file() or (root / path).is_symlink():
            errors.append(f"{name}: missing or unsafe suite {path}")
        if suite.get("stage") not in {"unit", "postgres", "fork", "browser", "governance"}:
            errors.append(f"{name}: unknown certification stage")
        elif isinstance(path, str):
            stage = suite["stage"]
            valid = {
                "unit": (path.startswith(("packages/", "apps/reference-dapp/src/", "apps/reference-dapp/backend/"))
                         and path.endswith((".test.ts", ".test.tsx"))
                         and not any(marker in path for marker in (".pg.", ".fork.", ".live.", ".remote."))),
                "postgres": path.endswith(".pg.test.ts"),
                "fork": path.endswith(".fork.test.ts"),
                "browser": path.startswith("apps/reference-dapp/e2e/") and path.endswith(".spec.ts"),
                "governance": path.startswith("scripts/test_") and path.endswith(".py"),
            }[stage]
            if not valid:
                errors.append(f"{name}: suite path is outside the {stage} runner's selection")
    required = data.get("requiredUnitSuites", [])
    for stage, key in (("unit", "requiredUnitSuites"), ("postgres", "requiredPostgresSuites")):
        selected = data.get(key, [])
        if not selected or len(set(selected)) != len(selected):
            errors.append(f"Required {stage} regression suite list is empty or duplicated")
        for name in selected:
            if name not in suites or suites[name].get("stage") != stage:
                errors.append(f"{name}: required regression suite must belong to the {stage} stage")
    owned, module_ids, primaries = {}, set(), set()
    for module in data.get("modules", []):
        name = module.get("id")
        if not isinstance(name, str) or not name or name in module_ids:
            errors.append(f"Duplicate or invalid module {name}")
        module_ids.add(name)
        primary = module.get("primary")
        primaries.add(primary)
        if primary not in DOMAINS:
            errors.append(f"{name}: unknown primary domain {primary}")
        dependencies = module.get("dependencies", [])
        if (not isinstance(dependencies, list) or not dependencies
                or len(set(dependencies)) != len(dependencies)
                or primary in dependencies or set(dependencies) - set(DOMAINS)):
            errors.append(f"{name}: invalid cross-domain dependencies")
        tests, gaps = module.get("suites", []), module.get("gaps", [])
        if not tests and not gaps:
            errors.append(f"{name}: tests or explicit coverage gap required")
        if set(tests) - set(suites):
            errors.append(f"{name}: unknown suite references {set(tests) - set(suites)}")
        if any(not isinstance(gap, str) or not gap.strip() for gap in gaps):
            errors.append(f"{name}: empty coverage gap")
        sources = module.get("sources", [])
        if not sources:
            errors.append(f"{name}: module has no sources")
        for path in sources:
            if not safe_path(path) or not (root / path).is_file() or (root / path).is_symlink():
                errors.append(f"{name}: missing or unsafe source {path}")
            if path in owned:
                errors.append(f"{path}: multiple primary owners")
            owned[path] = module
    if primaries != set(DOMAINS):
        errors.append(f"Domains without primary ownership: {sorted(set(DOMAINS) - primaries)}")
    required_domains = {module["primary"] for module in data.get("modules", [])
                        if set(module.get("suites", [])) & set(required)}
    # Infrastructure is deterministically checked by the existing Python
    # governance/parity suites and the mandatory inventory command itself.
    missing = set(DOMAINS) - {"flofi-infrastructure-ci"} - required_domains
    if missing:
        errors.append(f"Domains without required unit regressions: {sorted(missing)}")
    errors.extend(f"{path}: delete the review hand-off before staging" for path in paths if path.split("/")[0] == REVIEW_HANDOFF)
    actual = {path for path in paths if maintained(path) and path.split("/")[0] != REVIEW_HANDOFF}
    for path in sorted(actual - set(owned)):
        errors.append(f"Unmapped maintained source: {path}")
    for path in sorted(set(owned) - actual):
        errors.append(f"Stale/non-production inventory entry: {path}")
    return errors


def previous_manifest(revision, root=ROOT):
    """coverage.json at a revision, or None when it cannot be read; impact then selects every module."""
    try:
        data = json.loads(subprocess.check_output(["git", "show", f"{revision}:{MANIFEST}"], cwd=root,
                                                  stderr=subprocess.DEVNULL))
    except (OSError, ValueError, subprocess.CalledProcessError):
        return None
    return data if isinstance(data, dict) else None


def is_instruction(path):
    return path in GOVERNANCE_PATHS or PurePosixPath(path).name in INSTRUCTION_NAMES


def is_role(path):
    return path.startswith((".codex/agents/", ".claude/agents/"))


def codex_role(path):
    return f".codex/agents/{PurePosixPath(path).stem}.toml"


def governance_texts(revision, changed, root=ROOT):
    """(base text, working text) of each changed instruction or role file, and of the Codex role behind a changed twin.

    "" where the file does not exist, None where it cannot be read.
    """
    paths = {path for path in changed if is_instruction(path) or is_role(path)}
    paths |= {codex_role(path) for path in paths if is_role(path)}
    texts = {}
    for path in sorted(paths):
        try:
            entry = subprocess.check_output(["git", "ls-tree", "-z", revision, "--", path], cwd=root, stderr=subprocess.DEVNULL).decode()
            if entry and not entry.startswith("100"):
                raise ValueError("not a regular file")
            before = subprocess.check_output(["git", "show", f"{revision}:{path}"], cwd=root,
                                             stderr=subprocess.DEVNULL).decode() if entry else ""
            target = root / path
            if target.is_symlink() or target.exists() and not target.is_file():
                raise ValueError("not a regular file")
            texts[path] = (before, target.read_bytes().decode() if target.exists() else "")
        except (OSError, ValueError, subprocess.CalledProcessError):  # includes UnicodeDecodeError
            texts[path] = None
    return texts


def administrative_lines(path, lines):
    """The indexes of the lines known to hold only working instructions."""
    known, section = set(), ""
    for index, line in enumerate(lines):
        heading = HEADING.fullmatch(line)
        if heading and len(heading[1] or "#") < 3:
            section = heading[2] if heading[1] == "##" else None  # only a `## ` section can be on the list
        if not heading and section in ADMINISTRATIVE_SECTIONS.get(path, ()):
            known.add(index)
    return known


def whole_item(lines, index):
    """The paragraph or list item a line belongs to, as one line: a sentence can name its authority on a line that did not change."""
    start = end = index
    while start and lines[start - 1].strip() and not LIST_ITEM.match(lines[start]) and not HEADING.fullmatch(lines[start - 1]):
        start -= 1
    while end + 1 < len(lines) and lines[end + 1].strip() and not LIST_ITEM.match(lines[end + 1]) and not HEADING.fullmatch(lines[end + 1]):
        end += 1
    return unicodedata.normalize("NFKD", " ".join(line.strip() for line in lines[start:end + 1])).encode("ascii", "ignore").decode()


def instruction_reach(path, pair):
    """(specialists an instruction edit needs beside its owner and security, None), or (None, why) when the diff does not show its reach."""
    if pair is None:
        return None, "its text is unreadable"
    before, after = (text.splitlines() for text in pair)
    touched = []
    for tag, *spans in difflib.SequenceMatcher(None, before, after, autojunk=False).get_opcodes():
        if tag != "equal":
            touched += [(before, index) for index in range(*spans[:2])] + [(after, index) for index in range(*spans[2:])]
    touched = [(lines, index) for lines, index in touched if lines[index].strip()]
    if any(HIDDEN_REACH.search(lines[index]) for lines, index in touched):
        return None, "it changes an import, a code fence or a comment"
    known = {id(lines): administrative_lines(path, lines) for lines in (before, after)}
    if not all(index in known[id(lines)] for lines, index in touched):
        return set(BOUNDARIES), None
    items = {whole_item(lines, index) for lines, index in touched}
    return {name for name, stems in INSTRUCTION_TOPICS.items() if any(stems.search(item) for item in items)}, None


def shared_role_edit(path, texts):
    """True when a role file changed only in what all 19 share: the Codex preamble, or the generated text around an unchanged role."""
    codex = codex_role(path)
    if not texts.get(path) or not texts.get(codex):
        return False
    try:
        before, after = (tomllib.loads(text) for text in texts[codex])
        own = [(agent["name"], agent["description"], codex_contract(agent)[1]) for agent in (before, after)]
        return own[0] == own[1] and (path == codex or path in CLAUDE_AGENTS and texts[path][1] == claude_agent_text(after))
    except (ValueError, KeyError, TypeError, AttributeError):
        return False


def _module_index(manifest):
    """Module records by id, or None when a revision is not shaped like a manifest (never guess a diff from it)."""
    modules, suites = manifest.get("modules"), manifest.get("suites")
    lists = ("dependencies", "sources", "suites")
    if not isinstance(modules, list) or not isinstance(suites, dict) or any(
            not isinstance(manifest.get(key, []), list) or any(not isinstance(item, str) for item in manifest.get(key, []))
            for key in ("requiredUnitSuites", "requiredPostgresSuites")):
        return None
    index = {}
    for module in modules:
        if (not isinstance(module, dict) or not isinstance(module.get("id"), str) or module["id"] in index
                or not isinstance(module.get("primary"), str)
                or any(not isinstance(module.get(key), list) or any(not isinstance(item, str) for item in module[key])
                       for key in lists)):
            return None
        index[module["id"]] = module
    return index


def manifest_delta(previous, data):
    """Module and suite records that differ between two manifests.

    Returns (delta, None), or (None, reason) when the difference cannot be bounded and every module is selected:
    an unreadable or malformed revision, or a changed top-level field other than modules, suites and required sets.
    """
    if not isinstance(previous, dict):
        return None, "the base revision's manifest is unreadable"
    missing = object()
    other = sorted(key for key in previous.keys() | data.keys() if key not in MANIFEST_DIFF_KEYS
                   and previous.get(key, missing) != data.get(key, missing)
                   and not (key == "basis" and all(isinstance(m.get(key), str) for m in (previous, data))))
    if other:
        return None, f"top-level manifest field changed ({', '.join(other)})"
    before, after = _module_index(previous), _module_index(data)
    if before is None or after is None:
        return None, "a manifest revision is malformed"
    suites = {key for key in previous["suites"].keys() | data["suites"].keys()
              if previous["suites"].get(key) != data["suites"].get(key)}
    # Updating only the explicit reviewer list does not change all modules citing the test.
    contracts = {key for key in suites if key not in previous["suites"] or key not in data["suites"]
                 or any(not isinstance(m["suites"][key], dict) for m in (previous, data))
                 or {k: v for k, v in previous["suites"][key].items() if k != "reviewers"}
                 != {k: v for k, v in data["suites"][key].items() if k != "reviewers"}}
    for field in ("requiredUnitSuites", "requiredPostgresSuites"):
        contracts |= set(previous.get(field, [])) ^ set(data.get(field, []))
    suites |= contracts
    modules = {}
    for key in before.keys() | after.keys():
        why = set()
        if before.get(key) != after.get(key):
            why.add("manifest record changed")
        if any(contracts.intersection(record["suites"]) for record in (before.get(key), after.get(key)) if record):
            why.add("manifest suite contract changed")
        if why:
            modules[key] = {"before": before.get(key), "after": after.get(key), "why": sorted(why)}
    return {"modules": modules, "suites": sorted(suites)}, None


def _record_change(before, after, suites):
    """What differs in one module record, without repeating unchanged lists."""
    if before is None or after is None:
        return {"record": "added" if before is None else "removed"}
    change = {}
    for key in sorted(before.keys() | after.keys()):
        old, new = before.get(key), after.get(key)
        if old == new:
            continue
        if key != "gaps" and all(isinstance(side, list) and all(isinstance(item, str) for item in side) for side in (old, new)):
            change[key] = {"added": sorted(set(new) - set(old)), "removed": sorted(set(old) - set(new))}
        else:
            change[key] = "changed" if key == "gaps" else {"from": old, "to": new}
    contracts = sorted(set(suites).intersection(before["suites"] + after["suites"]))
    return {**change, **({"suiteContracts": contracts} if contracts else {})}


def _selection(data, changed, previous=None, texts=None):
    """The review plan, and per touched module why it is touched (read by the focused domain report)."""
    texts = texts or {}
    owners = {path: module for module in data["modules"] for path in module["sources"]}
    modules, domains, suites, unmapped, reasons, touched, blanket, manifest = {}, set(), set(), [], {}, {}, [], None

    def mark(names, reason):
        for name in names:
            domains.add(name)
            reasons.setdefault(name, set()).add(reason)

    def select(module, primary, other=None):
        mark([module["primary"]], primary)
        mark(module["dependencies"], other or "dependency")
        if module.get("sharedFinancialCore"):
            mark(SHARED_CORE_DOMAINS, other or "shared financial core")

    def touch(records, key, value=None):
        row = touched.setdefault(records[-1]["id"], {"records": records, "sources": set(), "suites": set(), "manifest": None})
        if key == "manifest":
            row["records"], row["manifest"] = records, value
        else:
            row[key].add(value)

    tests, unlinked, direct, core = set(), set(), set(), set()
    # A governance suite tests the repository's own tooling. With a reviewed assignment it is no regression of the modules that cite it.
    tooling = {suite["path"] for suite in data["suites"].values() if suite.get("stage") == "governance" and suite.get("reviewers")}
    for path in changed:
        # A skill's guidance is reviewed with its digest-bearing manifest.
        source = path.removesuffix("SKILL.md") + "skill.json" if path.startswith("skills/") and path.endswith("/SKILL.md") else path
        affected = [owners[source]] if source in owners else [
            module for module in data["modules"]
            if any(data["suites"][suite]["path"] == path for suite in module["suites"])
        ]
        if source not in owners and (affected or TEST_PATH.search(path)):
            reviewers = {name for suite in data["suites"].values() if suite["path"] == path
                         for name in suite.get("reviewers", [])}
            mark(reviewers, "suite boundary")
            tests.add(path)
            if not affected:
                unlinked.add(path)
                # Keep unmapped regressions visible even when there is no corresponding source.
                sibling = re.sub(r"(?:\.(?:pg|fork|remote|live))?\.(?:test|spec)\.", ".", path)
                if sibling in owners:
                    affected = [owners[sibling]]
                else:
                    mark([MANIFEST_OWNER], "unlinked test")
        shared_role = is_role(path) and shared_role_edit(path, texts)
        if is_instruction(path) or shared_role:
            mark(GOVERNANCE_REVIEWERS, "shared role contract" if shared_role else "governance change")
            named, unknown = instruction_reach(path, texts.get(path))
            if unknown:
                # Never under-select silently: the reason every module is selected travels with each domain.
                blanket.append(f"instruction fallback: {path}: {unknown}")
            else:
                mark(named, "authority in the changed instructions")
        elif path == MANIFEST:
            delta, fallback = manifest_delta(previous, data)
            if delta is None:
                # Never under-select silently: the reason every module is selected travels with each domain.
                blanket.append(f"manifest fallback: {fallback}")
                manifest = {"mode": "blanket", "fallback": fallback}
            else:
                manifest = {"mode": "diff", "modules": sorted(delta["modules"]), "suites": delta["suites"]}
                mark([MANIFEST_OWNER], "coverage manifest changed")
                for suite in delta["suites"]:
                    for inventory in (previous, data):
                        mark(inventory["suites"].get(suite, {}).get("reviewers", []), "suite boundary")
                for key, row in sorted(delta["modules"].items()):
                    records = [record for record in (row["before"], row["after"]) if record is not None]
                    for record in records:  # previous and current owner and dependencies both review the change
                        for reason in row["why"]:
                            select(record, reason)
                        suites.update(suite for suite in record["suites"] if suite in data["suites"])
                    modules[key] = records[-1]
                    touch(records, "manifest", _record_change(row["before"], row["after"], delta["suites"]))
        if is_role(path) and not shared_role:
            domain = PurePosixPath(path).stem
            mark([domain if domain in DOMAINS else "flofi-infrastructure-ci", "flofi-infrastructure-ci"],
                 "agent definition")
        for module in affected:
            modules[module["id"]] = module
            direct.add(module["primary"])
            if path in tests:
                mark([module["primary"]], "unlinked sibling test" if path in unlinked else "mapped suite changed")
                # Narrow only for suites with reviewed assignments. Unlinked sibling
                # tests and suites without assignments retain all module dependencies.
                if not reviewers:
                    mark(module["dependencies"], "dependency")
                    if module.get("sharedFinancialCore"):
                        mark(SHARED_CORE_DOMAINS, "shared financial core")
                elif path in tooling:
                    mark(["flofi-security"], "suite boundary")
                else:
                    mark(BOUNDARIES.intersection(module["dependencies"]), "dependency")
                if module.get("sharedFinancialCore") and path not in tooling:
                    mark(["flofi-workflow", "flofi-security", "flofi-wallet-execution"], "financial regression")
                suites.update(key for key in module["suites"] if data["suites"][key]["path"] == path)
            else:
                select(module, "primary owner")
                if module.get("sharedFinancialCore"):
                    core.add(path)
                suites.update(module["suites"])
            touch([module], "suites" if path in tests else "sources", path)
        if not affected and maintained(path):
            unmapped.append(path)
    for reason in dict.fromkeys(blanket):
        for module in data["modules"]:
            modules[module["id"]] = module
            select(module, reason, reason)
            suites.update(module["suites"])
    tiers = {"must-review": sorted(name for name in domains if reasons[name] - DEPENDENCY_ONLY_REASONS),
             "dependency-only": sorted(name for name in domains if not reasons[name] - DEPENDENCY_ONLY_REASONS)}
    plan = {"directOwners": sorted(direct), "unaffected": sorted(set(DOMAINS) - domains),
            "testOnly": bool(tests) and tests == set(changed), "unlinkedTests": sorted(unlinked),
            "sharedFinancialSources": sorted(core),
            "requiredBoundaries": sorted(domains & BOUNDARIES),
            "domains": sorted(domains), "tiers": tiers, "modules": sorted(modules), "suites": sorted(suites),
            "unmapped": sorted(unmapped), "maxConcurrentSubagents": MAX_CONCURRENT_REVIEWS,
            "reasons": {name: sorted(items) for name, items in sorted(reasons.items())},
            "gaps": {name: row["gaps"] for name, row in sorted(modules.items()) if row.get("gaps")},
            **({"manifest": manifest} if manifest else {}),
            # A shared financial source concerns every action it computes: each of them is reviewed or skipped with a reason.
            "optional": sorted(set(tiers["dependency-only"]) - BOUNDARIES - (FINANCIAL_ACTIONS if core else frozenset())),
            "note": "Review selection only. Existing full CI coverage is never filtered by this plan. One round: must-review "
                    "specialists, the required boundaries and, for shared financial sources, the actions. Ask an optional one only when the diff changes something it uses."}
    return plan, {"touched": touched, "blanket": list(dict.fromkeys(blanket))}


def impact(data, changed, previous=None, texts=None):
    """Specialists to ask for these changed paths.

    `previous` is the base revision's manifest. With it, a coverage.json edit selects only the module records that
    differ; without it (or when the difference cannot be bounded) every module is selected and the reasons say so.
    `texts` is `governance_texts`: without an instruction file's text, that file selects every module too.
    """
    return _selection(data, changed, previous, texts)[0]


def review_tier(plan, domain):
    return next((tier for tier, names in plan.get("tiers", {}).items() if domain in names), None)


def domain_contract(data, domain, changed=None, focused=False, previous=None, texts=None):
    """One domain's live view of coverage.json, shared by its Codex and Claude roles.

    Without `changed` this is the whole inventory. With it, the complete contract plus the changed paths; `focused`
    replaces the complete lists with the modules this change touches and totals for the rest (the CLI default).
    """
    if domain not in DOMAINS:
        raise ValueError(f"Unknown domain {domain}")
    required = set(data["requiredUnitSuites"]) | set(data["requiredPostgresSuites"])
    owned = [m for m in data["modules"] if m["primary"] == domain]
    suite_ids = sorted({suite for module in owned for suite in module["suites"]})
    result = {"domain": domain, "codexAgent": f".codex/agents/{domain}.toml", "claudeAgent": f".claude/agents/{domain}.md"}
    review_of = sorted(m["id"] for m in data["modules"] if domain in m["dependencies"])
    if changed is None or not focused:
        result.update({
            "ownedModules": [{"id": m["id"], "files": len(m["sources"]), "dependencies": m["dependencies"],
                              "sharedFinancialCore": bool(m.get("sharedFinancialCore")), "suites": m["suites"],
                              "gaps": m["gaps"]} for m in owned],
            "dependencyReviewOf": review_of,
            "dependsOn": sorted({name for module in owned for name in module["dependencies"]}),
            "suites": {suite: data["suites"][suite] for suite in suite_ids},
            "requiredSuites": sorted(set(suite_ids) & required),
        })
    if changed is None:
        return result
    plan, detail = _selection(data, changed, previous, texts)
    owners = {path: module for module in data["modules"] for path in module["sources"]}
    suite_paths = {data["suites"][suite]["path"] for suite in suite_ids}
    paths = {
        "owned": sorted(p for p in changed if p in owners and owners[p]["primary"] == domain),
        "dependency": sorted(p for p in changed if p in owners and domain in owners[p]["dependencies"]),
        "sharedFinancialCore": sorted(p for p in changed if domain in SHARED_CORE_DOMAINS and p in owners and owners[p].get("sharedFinancialCore")),
        "mappedSuites": sorted(p for p in changed if p in suite_paths),
    }
    if focused:
        paths["mappedSuites"] = sorted({p for row in detail["touched"].values() for p in row["suites"]
                                        if any(domain == r["primary"] or domain in r["dependencies"] for r in row["records"])})
        paths["mappedSuites"] = sorted(set(paths["mappedSuites"]) | {
            row["path"] for row in data["suites"].values() if row["path"] in changed and domain in row.get("reviewers", [])})
    because, tier = plan["reasons"].get(domain, []), review_tier(plan, domain) or "not-selected"
    if not focused:
        return {**result, "changedPaths": paths, "selectedBecause": because, "tier": tier}
    touched_owned, touched_dependency, dependency_changes, touched_core = [], {}, [], []
    for key, row in sorted(detail["touched"].items()):
        records, module = row["records"], row["records"][-1]
        if any(record["primary"] == domain for record in records):
            touched_owned.append({
                "id": key, "dependencies": module["dependencies"], "sharedFinancialCore": bool(module.get("sharedFinancialCore")),
                "changed": sorted(row["sources"]), **({"changedSuites": sorted(row["suites"])} if row["suites"] else {}),
                **({"manifestChange": row["manifest"]} if row["manifest"] else {}),
                "suites": module["suites"], "gaps": module.get("gaps", [])})
        elif any(domain in record["dependencies"] for record in records):
            touched_dependency.setdefault(module["primary"], []).append(key)
            if row["manifest"]:
                dependency_changes.append(key)
        elif domain in SHARED_CORE_DOMAINS and any(record.get("sharedFinancialCore") for record in records):
            touched_core.append(key)
    if plan["testOnly"]:
        for row in touched_owned:
            row["suites"] = sorted(set(row["suites"]) & set(plan["suites"]))
    owned_suites = sorted({suite for row in touched_owned for suite in row["suites"] if suite in data["suites"]})
    return {
        **result, "report": "focused", "selectedBecause": because, "tier": tier, "changedPaths": paths,
        **({"allModulesSelected": detail["blanket"]} if detail["blanket"] else {}),
        "touchedModules": {"owned": touched_owned, "dependencyByPrimaryOwner": touched_dependency,
                           **({"dependencyRecordsChanged": dependency_changes} if dependency_changes else {}),
                           "sharedFinancialCore": touched_core},
        "suites": {suite: data["suites"][suite] for suite in owned_suites},
        "requiredSuites": sorted(set(owned_suites) & required),
        "totals": {"ownedModules": len(owned), "ownedSuites": len(suite_ids),
                   "ownedRequiredSuites": len(set(suite_ids) & required), "dependencyReviewOf": len(review_of),
                   "dependsOn": len({name for module in owned for name in module["dependencies"]})},
        "note": "Touched modules only; Read coverage.json for a dependency module's record. --full: whole contract.",
    }


def review_fields(value):
    """Same self-consistency rule as the hook: no-findings is 0/none, findings is at least 1."""
    if not isinstance(value, dict):
        return None
    result, findings, highest = value.get("result"), value.get("findings"), value.get("highest")
    if (type(findings) is not int or not 0 <= findings <= 999
            or highest not in {"critical", "high", "medium", "low", "none"}
            or result not in {"findings", "no-findings", "blocked"}
            or (result == "no-findings" and (findings, highest) != (0, "none"))
            or (result == "findings" and (findings == 0 or highest == "none"))):
        return None
    return {"result": result, "findings": findings, "highest": highest}


def ledger_row(row):
    """Re-validate a local ledger row on read; a field that fails validation fails the row."""
    if not isinstance(row, dict):
        return None
    event = row.get("event")
    if not isinstance(event, str):
        return None
    name = (lambda value: value if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,64}", value) else "other")
    head, stamp = row.get("head"), row.get("t")
    if (head is not None and not (isinstance(head, str) and re.fullmatch(r"[0-9a-f]{40}", head))) or (
            stamp is not None and not (isinstance(stamp, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", stamp))):
        return None
    version = row.get("v") if type(row.get("v")) is int else 1
    clean = {"event": event, "t": stamp, "v": version}
    if version >= 3:
        scope = row.get("scope")
        if version != 3 or scope is not None and not (isinstance(scope, str) and re.fullmatch(r"[a-f0-9]{64}", scope)):
            return None
        clean["scope"] = scope
    if event in {"subagent_start", "subagent_stop", "guard_deny", "handback"}:
        agent_id = row.get("agentId")
        clean.update(agent=name(row.get("agent")), agentId=agent_id if isinstance(agent_id, str)
                     and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", agent_id) else None)
    if event in {"subagent_start", "subagent_stop"}:
        if row.get("dirty") not in (True, False, None):
            return None
        clean.update(head=head, dirty=row.get("dirty"))  # None: unknown, never treated as clean
    if event in {"subagent_stop", "handback"}:
        clean["review"] = review_fields(row.get("review"))
    elif event == "guard_deny":
        clean["tool"] = row.get("tool") if row.get("tool") in {"Read", "Grep", "Glob", "Bash"} else "other"
    elif event == "session_start":
        definitions = row.get("definitions") if isinstance(row.get("definitions"), dict) else {}
        clean["definitions"] = {key: value for key, value in definitions.items() if key in DOMAINS
                                and isinstance(value, str) and re.fullmatch(r"[0-9a-f]{16}", value)}
        clean["head"] = head
        clean["source"] = row.get("source") if row.get("source") in {
            "startup", "resume", "clear", "compact", "fork"} else "other"
    elif event == "test":
        gates, suites, scopes = row.get("gates"), row.get("suites"), row.get("scopes")
        if (scopes is None or version < 2) and isinstance(gates, list):
            scopes = {gate: "legacy" for gate in gates}  # earlier scope meanings never clear anything
        if not isinstance(gates, list) or not gates or not all(
                isinstance(gate, str) and re.fullmatch(r"[a-z0-9-]{1,40}", gate) for gate in gates):
            return None
        if not isinstance(scopes, dict) or any(not isinstance(key, str) or key not in gates or not isinstance(value, str)
                                               or not re.fullmatch(r"[a-z0-9-]{1,40}", value)
                                               for key, value in scopes.items()):
            return None
        ok = row.get("ok")
        if not (ok is True or ok is False or ok is None):  # 0/1 compare equal to booleans but are not results
            return None
        clean.update(gates=gates, ok=ok,
                     exit=row.get("exit") if type(row.get("exit")) is int else None, piped=row.get("piped") is True,
                     scopes=scopes, agent=name(row.get("agent")),
                     suites=[s for s in suites if isinstance(s, str) and re.fullmatch(r"[A-Za-z0-9_./@-]{1,220}", s)
                             and safe_path(s)][:20]
                     if isinstance(suites, list) else [])
    elif event not in {"subagent_start", "session_end", "handback"}:
        return None
    return clean


def read_runs(session, root=ROOT):
    """Hook-recorded lifecycle for one Claude session; never contains prompts or output.

    Read under the writer's rules: no symlinks, a regular owner-only file with one link.
    """
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", session):
        raise ValueError("Invalid Claude session id")
    runs = root / CLAUDE_RUNS
    events, malformed, found, full, data = [], 0, False, False, b""
    if not runs.parent.is_symlink() and not runs.is_symlink() and runs.is_dir():
        try:
            descriptor = os.open(runs / f"{session}.jsonl", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except OSError:
            descriptor = None
        if descriptor is not None:
            try:
                info = os.fstat(descriptor)
                if stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.geteuid():
                    found, full = True, info.st_size >= LEDGER_LIMIT
                    with os.fdopen(os.dup(descriptor), "rb") as stream:
                        data = stream.read(LEDGER_LIMIT * 2)
            finally:
                os.close(descriptor)
    for line in data.splitlines():
        try:
            row = ledger_row(json.loads(line.decode("utf-8")))
        except (ValueError, TypeError, RecursionError):  # includes UnicodeDecodeError
            row = None
        if row:
            events.append(row)
        else:
            malformed += 1
    return {"session": session, "found": found, "events": events, "malformed": malformed, "full": full}


def stream_sessions(stream_text):
    """Discovered agents and failed subagent tasks in `claude -p --output-format stream-json` output.

    Only agent names, task IDs and the API error type are kept, never message text.
    """
    sessions = {}
    for line in stream_text.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict) or not isinstance(event.get("session_id"), str):
            continue
        session = sessions.setdefault(event["session_id"], {"agents": [], "failed": {}})
        patch = event.get("patch") if isinstance(event.get("patch"), dict) else {}
        if event.get("subtype") == "init" and isinstance(event.get("agents"), list):
            session["agents"] = sorted(a for a in event["agents"] if isinstance(a, str))
        elif (event.get("subtype") == "task_updated" and patch.get("status") in {"failed", "killed"}
              and isinstance(event.get("task_id"), str)):
            error = re.search(r"error type ([a-z_]{1,40})", str(patch.get("error", "")))
            session["failed"][event["task_id"]] = error[1] if error else patch["status"]
    return {key: value for key, value in sessions.items() if value["agents"] or value["failed"]}


def review_identity(merge_base, build=None, root=ROOT):
    branch = subprocess.check_output(["git", "symbolic-ref", "--short", "HEAD"], cwd=root, text=True).strip()
    build = build or os.environ.get("FLOFI_REVIEW_BUILD") or branch
    scope = hashlib.sha256(f"{branch}\0{build}\0{merge_base}".encode()).hexdigest()
    return {"branch": branch, "build": build, "mergeBase": merge_base, "scope": scope}


def unchanged_review(data, plan, domain, start, head, root=ROOT):
    """Prove an ancestor review still covers this domain. Unknown inputs require another review."""
    if not start or not head or not plan.get("scope") or not plan.get("mergeBase"):
        return False
    try:
        for older, newer in ((plan["mergeBase"], start), (start, head)):
            subprocess.run(["git", "merge-base", "--is-ancestor", older, newer], check=True, cwd=root,
                           capture_output=True, timeout=10)
        delta = subprocess.check_output(["git", "diff", "--name-only", "--no-renames", "-z", start, head],
                                        cwd=root, timeout=10).decode().split("\0")
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return False
    paths = set(filter(None, delta))
    # Changes to selection rules, inventory, build inputs or guidance are conservative invalidators.
    if paths & (GOVERNANCE_PATHS | {"skills/registry.json", CLAUDE_HOOK, CLAUDE_SETTINGS, ".codex/config.toml",
                                    "scripts/agent_guard.py", "scripts/skill_registry.py"}) or any(
            PurePosixPath(path).name in INSTRUCTION_NAMES | {
                "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json", "vitest.config.ts"}
            for path in paths):
        return False
    delta_plan = impact(data, paths, previous_manifest(start, root) if MANIFEST in paths else None)
    if domain in delta_plan["domains"] or delta_plan["unmapped"] or delta_plan["unlinkedTests"]:
        return False
    # Cover the full source and suite inputs of each reviewed module and its immediate dependency domains.
    # A dependency of an unrelated module is not a reason to repeat this review.
    inputs = {domain}
    assigned_suites = {key for key in plan["suites"] if domain in data["suites"][key].get("reviewers", [])}
    for module in data["modules"]:
        if module["id"] in plan["modules"] and (domain == module["primary"] or domain in module["dependencies"]
                or assigned_suites.intersection(module["suites"])
                or module.get("sharedFinancialCore") and domain in SHARED_CORE_DOMAINS):
            inputs.update([module["primary"], *module["dependencies"]])
    if any(module["primary"] in inputs and module["id"] in delta_plan["modules"] for module in data["modules"]):
        return False
    if MANIFEST in paths:
        before = previous_manifest(start, root)
        if not before or any(m["primary"] in inputs and m["id"] in delta_plan["modules"] for m in before["modules"]):
            return False
    if any(path.startswith("skills/") for path in paths):
        # A skill can inform reviewers outside its primary coverage module.
        registry = skill_registry(root)
        if not registry:
            return False
        _, skills = registry.load(root)
        for key, skill in skills.items():
            if any(path.startswith(f"skills/{key}/") for path in paths) and inputs.intersection(skill["domains"]):
                return False
    return True


def handoff(data, plan, changed, sessions, root=ROOT):
    """Emit a local snapshot. Human notes are deliberately separate from observed evidence."""
    summary = review_summary(data, plan, [read_runs(session, root) for session in sessions], root=root)
    status = subprocess.check_output(["git", "status", "--short", "--untracked-files=all"], cwd=root, text=True)
    return {**{k: plan[k] for k in ("build", "branch", "mergeBase", "scope")},
            "worktree": str(root.resolve()), "head": summary["head"], "uncommitted": status.splitlines(),
            "changed": changed, "sessions": sessions, "reviews": {
                row["domain"]: {"status": row["status"], "binding": row["binding"], "commits": row["reviewedCommits"],
                                "results": row["reviews"], "failures": row["failures"]}
                for row in summary["specialists"]},
            "recordedGates": summary["tests"], "problems": summary["problems"], "warnings": summary["warnings"],
            "notes": {field: [] for field in ("approvedScope", "completed", "independentReviews", "tests",
                                               "openFindings", "prAndCertification", "remaining")}}


def review_summary(data, plan, runs, skips=None, reports=(), root=ROOT, streams=None, accepted=None):
    """Combine expected specialists with what hooks actually observed. Advisory only."""
    skips, streams, accepted = skips or {}, streams or {}, accepted or {}
    agents, tests, denials, definitions, peak = {}, [], Counter(), [], 0
    excluded, invalid = 0, []
    for run in runs:
        running, session_head = set(), None
        for number, row in enumerate(run["events"]):
            if plan.get("scope") and row.get("scope") != plan["scope"]:
                excluded += 1
                continue
            agent_id = row.get("agentId")
            key = f"{run['session']}/{agent_id}" if agent_id else None
            if row["event"] == "session_start" and isinstance(row.get("definitions"), dict):
                definitions.append((run["session"], row["definitions"]))
                session_head = row.get("head")
            elif row["event"] == "subagent_start":
                key = key or f"{run['session']}/#{number}"
                if key in agents:
                    invalid.append(f"Duplicate reviewer start in {run['session']} at event {number}")
                    continue
                failure = streams.get(run["session"], {}).get("failed", {}).get(agent_id)
                legacy = row.get("v", 1) < 2  # only rows written before per-review binding use the session HEAD
                agents[key] = {"agent": row.get("agent"), "status": "failed" if failure else "started",
                               "review": None, "error": failure, "session": run["session"],
                               "start": row.get("head") or (session_head if legacy else None),
                               "startDirty": row.get("dirty"), "began": row.get("t")}
                if str(row.get("agent")).startswith("flofi-"):
                    running.add(key)
                    peak = max(peak, len(running))
            elif row["event"] == "handback":
                # The report the specialist delivered to main (SubagentHandback, auto mode). Only the first counts,
                # as in Claude Code; it completes nothing by itself: SubagentStop still records the reviewed state.
                if key is None:
                    key = next((k for k, a in agents.items() if a["session"] == run["session"]
                                and a["agent"] == row.get("agent") and a["status"] == "started"), None)
                if key not in agents or agents[key]["agent"] != row.get("agent") or agents[key]["status"] != "started":
                    invalid.append(f"Unmatched reviewer handback in {run['session']} at event {number}")
                elif "handback" not in agents[key]:
                    agents[key]["handback"] = row.get("review")
            elif row["event"] == "subagent_stop":
                if key is None:  # match the oldest open start of the same agent in this session
                    key = next((k for k, a in agents.items() if a["session"] == run["session"]
                                and a["agent"] == row.get("agent") and a["status"] == "started"),
                               f"{run['session']}/#{number}")
                entry = agents.get(key)
                if not entry or entry["agent"] != row.get("agent") or entry["status"] == "completed":
                    invalid.append(f"Unmatched reviewer stop in {run['session']} at event {number}")
                    continue
                if entry["status"] != "failed":  # a reported termination is never upgraded
                    legacy = row.get("v", 1) < 2  # v2 rows record the stop HEAD; unknown stays unknown
                    # A delivered hand-back is the report main received; plain final text is not delivered then.
                    review = entry["handback"] if isinstance(entry.get("handback"), dict) else row.get("review")
                    entry.update(status="completed", review=review, ended=row.get("t"),
                                 stop=row.get("head") or (entry["start"] if legacy else None), stopDirty=row.get("dirty"))
                running.discard(key)
            elif row["event"] == "test":
                tests.append((row.get("t") or "", len(tests), row))
            elif row["event"] == "guard_deny":
                denials[row.get("agent")] += 1
    current = {}
    for path in sorted(CLAUDE_AGENTS):
        target = root / path
        current[PurePosixPath(path).stem] = (hashlib.sha256(target.read_bytes()).hexdigest()[:16]
                                              if target.is_file() and not target.is_symlink() else None)
    try:
        head_now = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True,
                                  timeout=10).stdout.strip() or None
    except (OSError, subprocess.SubprocessError):
        head_now = None
    rows, problems, warnings = [], invalid, []
    if excluded:
        warnings.append(f"Ignored {excluded} events from other or unknown review scopes")
    for domain in plan["domains"]:
        seen = [a for a in agents.values() if a["agent"] == domain]
        done = [a for a in seen if a["status"] == "completed"]
        failed = sorted({a["error"] for a in seen if a["status"] == "failed"})
        reviews = [a["review"] for a in done if isinstance(a["review"], dict)]
        status = ("completed" if done else "failed" if failed else "incomplete" if seen
                  else "skipped" if domain in skips else "optional" if domain in plan.get("optional", [])
                  else "not-invoked" if runs else "not-observed")
        reviewed = sorted({commit_label(a) for a in done})
        clean = [a for a in done if a.get("start") and a.get("start") == a.get("stop")
                 and a.get("startDirty") is False and a.get("stopDirty") is False
                 and isinstance(a["review"], dict) and a["review"].get("result") != "blocked"]
        exact = any(a["start"] == head_now for a in clean)
        reused = not exact and any(unchanged_review(data, plan, domain, a["start"], head_now, root) for a in clean)
        current_review = exact or reused
        binding = "exact" if exact else "unchanged inputs" if reused else "unverified"
        rows.append({"domain": domain, "tier": review_tier(plan, domain),
                     "selectedBecause": plan.get("reasons", {}).get(domain, []),
                     "reviewedCommits": reviewed, "binding": binding,
                     "defined": current.get(domain) is not None,
                     "discovered": any(domain in s["agents"] for s in streams.values()) if streams else None,
                     "failures": failed,
                     "status": status, "invocations": len(seen), "completed": len(done),
                     "reviews": reviews, "unstructured": len(done) - len(reviews),
                     "skipReason": skips.get(domain), "guardDenials": denials.get(domain, 0)})
        if status == "failed":
            problems.append(f"{domain}: specialist failed ({', '.join(failed)}) without a review result")
        elif status == "incomplete":
            problems.append(f"{domain}: started without a recorded completion (failed, interrupted or still running)")
        elif status == "not-invoked":
            problems.append(f"{domain}: expected specialist not invoked and no skip justification")
        elif status == "not-observed":
            problems.append(f"{domain}: no Claude session to observe this review; record it in the PR")
        if done and not reviews:
            problems.append(f"{domain}: completed without a valid FLOFI_REVIEW_RESULT")
        if any(review.get("result") == "blocked" for review in reviews):
            # A later clean result resolves an earlier refusal only with ordered evidence.
            blocked = [a for a in done if (a["review"] or {}).get("result") == "blocked"]
            resolved = exact and all(a.get("ended") and any(
                b["start"] == head_now and (b.get("began") or "") > a["ended"] for b in clean) for a in blocked)
            (warnings if resolved else problems).append(f"{domain}: specialist reported its review as blocked"
                                                        + (" (subsequently reviewed)" if resolved else ""))
        if done and head_now and not current_review:
            stale = f"{domain}: reviewed {', '.join(reviewed)}, not the current clean HEAD {head_now[:12]}"
            if domain in accepted and not plan.get("scope"):
                warnings.append(f"{stale}; accepted: {accepted[domain]}")
            else:
                problems.append(stale)
    # Time order (second resolution), then the order rows were read.
    tests = [row for _stamp, _index, row in sorted(tests, key=lambda item: item[:2])]
    latest, failed_once = {}, set()
    for test in tests:
        # A failure counts until a later pass of the exact same run identity; a different, narrower,
        # legacy or unknown run never clears it.
        for gate in test.get("gates", []):
            key = (gate, test.get("scopes", {}).get(gate, "legacy"))
            clears = test.get("ok") is True and key[1] not in {"legacy", "unknown"}
            if clears or test.get("ok") is False or key not in latest:
                latest[key] = test.get("ok")
            if test.get("ok") is False:
                failed_once.add(key)
    describe = (lambda key: f"{key[0]} ({key[1]})")
    superseded = sorted(describe(key) for key in failed_once if latest.get(key) is True)
    if superseded:
        warnings.append(f"Earlier gate failures later passed: {', '.join(superseded)}")
    problems.extend(f"Recorded gate failed: {describe(key)}" for key, ok in sorted(latest.items()) if ok is False)
    try:
        status = subprocess.run(["git", "--no-optional-locks", "status", "--porcelain", "--untracked-files=all",
                                 *handoff_pathspec(head_now)], cwd=root,
                                capture_output=True, text=True, timeout=10)
        dirty_now = status.stdout.strip() if status.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        dirty_now = None
    if head_now is None and any(a["status"] == "completed" for a in agents.values()):
        problems.append("Could not determine HEAD, so no review can be bound to the current commit")
    if head_now and dirty_now is None:
        problems.append("Could not determine whether the worktree has uncommitted changes")
    elif head_now and dirty_now:
        problems.append("The worktree has uncommitted changes; reviews cover commits only")
    if peak > MAX_CONCURRENT_REVIEWS:
        problems.append(f"Observed {peak} concurrent flofi-* reviewers; the limit is {MAX_CONCURRENT_REVIEWS}")
    problems.extend(f"Unmapped maintained source: {path}" for path in plan["unmapped"])
    problems.extend(f"Ledger {run['session']}: {run['malformed']} rows failed validation"
                    for run in runs if run["malformed"])
    problems.extend(f"Ledger {run['session']} reached its size limit; later events may be missing"
                    for run in runs if run.get("full"))
    verified = []
    for stage, path in reports:
        errors = verify_results(data, json.loads(Path(path).read_text()), root, stage)
        verified.append({"stage": stage, "report": Path(path).name, "errors": errors})  # no local paths
        problems.extend(errors)
    changed_definitions = {}
    for session, recorded in definitions:  # every SessionStart (startup, compact, resume) is a baseline
        changed_definitions.setdefault(session, set()).update(
            name for name, digest in recorded.items() if current.get(name) != digest)
    changed_definitions = {session: sorted(names) for session, names in changed_definitions.items()}
    warnings.extend(f"{len(names)} agent definitions changed since session {session}"
                    for session, names in changed_definitions.items() if names)
    return {
        "base": plan.get("base"), "sessions": [{"session": r["session"], "found": r["found"],
                                                "events": len(r["events"]), "malformed": r["malformed"]} for r in runs],
        "documentationOnly": not plan["domains"] and not plan["modules"] and not plan["unmapped"],
        "specialists": rows, "discoveryObserved": sorted(s for s, v in streams.items() if v["agents"]),
        "unexpectedAgents": sorted({str(a["agent"]) for a in agents.values()} - set(plan["domains"])),
        "definitionsAtSessionStart": {session: len(recorded) for session, recorded in reversed(definitions)},
        "definitionsChangedSince": {session: names for session, names in changed_definitions.items() if names},
        "peakConcurrentReviewers": peak, "tests": tests, "reports": verified,
        "gaps": plan["gaps"], "problems": problems, "warnings": warnings, "head": head_now,
        "evidence": ("Hook-observed lifecycle only. Delegation is model-driven and advisory; recorded gates are "
                     "shell exit statuses, not certification. CircleCI remains the certification authority."),
    }


def commit_label(agent):
    """start..stop when the HEAD moved during the review; +uncommitted/+unknown worktree state."""
    start, stop = agent.get("start") or "unrecorded", agent.get("stop") or "unrecorded"
    label = stop[:12] if start == stop else f"{start[:12]}..{stop[:12]}"
    states = {agent.get("startDirty"), agent.get("stopDirty")}
    return label + ("+uncommitted" if True in states else "+unknown-worktree" if None in states else "")


def review_markdown(summary):
    lines = ["# FloFi Claude review summary", "", summary["evidence"], "",
             f"Base: `{summary['base']}`. Sessions: " + (", ".join(
                 f"`{s['session']}` ({s['events']} events{'' if s['found'] else ', no ledger'})"
                 for s in summary["sessions"]) or "none") + ".", ""]
    if summary["documentationOnly"]:
        lines += ["No maintained source, suite or governance contract changed: documentation-only, "
                  "specialist review not required.", ""]
    lines += ["## Changed domains and specialists", "",
              "Must-review specialists and required boundaries are expected: review them or skip them with a reason. "
              "`optional` ones are selected only through a dependency.", "",
              "| Domain | Tier | Selected because | Defined | Discovered | Status | Result |",
              "| --- | --- | --- | --- | --- | --- | --- |"]
    for row in summary["specialists"]:
        result = "; ".join(f"{r.get('result')} ({r.get('findings')} findings, highest {r.get('highest')})"
                           for r in row["reviews"]) or ("unstructured" if row["unstructured"] else "")
        if row["status"] == "skipped":
            result = "Skipped: " + row["skipReason"]
        elif row["status"] == "failed":
            result = "Failed: " + ", ".join(row["failures"])
        if row["guardDenials"]:
            result += f"; {row['guardDenials']} guard denials"
        if row["reviewedCommits"]:
            result += " @ " + ", ".join(row["reviewedCommits"]) + " (" + row["binding"] + ")"
        seen = {True: "yes", False: "no", None: "not observed"}
        lines.append(f"| {row['domain']} | {row.get('tier') or '—'} | {', '.join(row['selectedBecause'])} | {seen[row['defined']]} | "
                     f"{seen[row['discovered']]} | {row['status']} | {result or '—'} |")
    lines += ["", f"Agents invoked outside the plan: {', '.join(summary['unexpectedAgents']) or 'none'}.",
              f"Peak concurrent flofi-* reviewers: {summary['peakConcurrentReviewers']} (limit {MAX_CONCURRENT_REVIEWS}).",
              "Claude agent definitions recorded at session start: " + (", ".join(
                  f"{count} in `{session}`" for session, count in summary["definitionsAtSessionStart"].items()) or "none")
              + "; changed since: " + ("; ".join(f"{len(names)} since `{session}`"
                                                for session, names in summary["definitionsChangedSince"].items()) or "none")
              + ".", "", "## Tests recorded by hooks", ""]
    for test in summary["tests"]:
        state = {True: "passed", False: "failed", None: "result not observed"}[test.get("ok")]
        notes = (" (pipeline)" if test.get("piped") else "") + (
            f"; suites: {', '.join(test['suites'])}" if test.get("suites") else "")
        scopes = ", ".join(f"{gate} [{scope}]" for gate, scope in test.get("scopes", {}).items())
        lines.append(f"- {scopes or ', '.join(test.get('gates', []))} by {test.get('agent', 'main')}: {state}"
                     + (f", exit {test['exit']}" if test.get("exit") is not None else "") + notes)
    if not summary["tests"]:
        lines.append("- None recorded in these sessions.")
    for report in summary["reports"]:
        lines.append(f"- Required {report['stage']} suites in `{report['report']}`: "
                     + ("PASS" if not report["errors"] else "FAIL: " + "; ".join(report["errors"])))
    gaps = summary["gaps"]
    lines += ["", "## Coverage gaps in affected modules", ""]
    if len(gaps) > 15:
        lines.append(f"{len(gaps)} affected modules declare gaps: {', '.join(gaps)}. Full text: `--json`.")
    else:
        lines += [f"- {module}: {'; '.join(items)}" for module, items in gaps.items()] or ["- None."]
    lines += ["", "## Problems and unresolved reviews", ""]
    lines += [f"- {problem}" for problem in summary["problems"]] or ["- None."]
    lines += ["", "## Warnings (not counted by --strict)", ""]
    lines += [f"- {warning}" for warning in summary["warnings"]] or ["- None."]
    return "\n".join(lines) + "\n"


def claude_sync(root=ROOT, write=False, overwrite=False):
    """Generate missing Claude twins; never replace a differing file without --overwrite."""
    drift, messages = False, []
    for domain in DOMAINS:
        path = f".claude/agents/{domain}.md"
        expected = claude_agent_text(tomllib.loads((root / f".codex/agents/{domain}.toml").read_text()))
        target = root / path
        if target.is_symlink():
            raise ValueError(f"{path}: symlink refused")
        current = target.read_text() if target.is_file() else None
        if current == expected:
            continue
        if current is not None and not overwrite:
            drift = True
            messages.extend(difflib.unified_diff(current.splitlines(), expected.splitlines(),
                                                 f"{path} (current)", f"{path} (generated)", lineterm=""))
            messages.append(f"{path}: differs from the generated twin; not overwritten. Move intended text into "
                            "the Codex definition or generator, or pass --overwrite after reviewing the diff.")
        elif write or overwrite:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(expected)
            messages.append(f"Wrote {path}")
        else:
            drift = True
            messages.append(f"{path}: missing")
    return drift, messages


def skill_registry(root=ROOT):
    """BUILD-FLOFI-EXECUTION-PERFORMANCE-001: the multichain engineering skills registry (scripts/skill_registry.py), or None when absent."""
    if not (root / "skills/registry.json").is_file():
        return None
    spec = importlib.util.spec_from_file_location("flofi_skill_registry", Path(__file__).with_name("skill_registry.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def skill_selection(changed, domain=None, root=ROOT):
    """Skills the specialists should Read for these changed paths (reference knowledge only; never authority or a test filter)."""
    registry = skill_registry(root)
    if registry is None:
        return None
    selected = registry.select(root, paths=changed, domains_filter=[domain] if domain else None)
    # Dependency guidance remains available on demand via skill_registry.py select.
    direct = [row for row in selected["skills"] if any(r.startswith("path ") for r in row["reasons"])]
    return {"related": [row["id"] for row in selected["skills"] if row not in direct],
            "skills": [{key: row[key] for key in ("id", "guidance", "verified", "reasons")} for row in direct],
            "note": "Optional guidance. Use impact domains for assignments. Related skills are available on demand."}


def changed_paths(base, root=ROOT, *, include_renamed_sources=False):
    merge_base = subprocess.check_output(["git", "merge-base", "HEAD", base], cwd=root, text=True).strip()
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    rename_options = ["--no-renames"] if include_renamed_sources else []
    changed = subprocess.check_output(["git", "diff", *rename_options, "--name-only", "-z", merge_base], cwd=root).decode().split("\0")
    changed += subprocess.check_output(["git", "ls-files", "--others", "--exclude-standard", "-z", *handoff_pathspec(head)],
                                       cwd=root).decode().split("\0")
    return merge_base, sorted(set(filter(None, changed)))


def merge_shards(reports):
    """One report from every Vitest shard of a run; a test file that two shards ran is a broken partition."""
    rows = [row for report in reports for row in report.get("testResults", [])]
    names = [row.get("name") for row in rows]
    if not all(report.get("testResults") for report in reports) or len(set(names)) != len(names):
        raise ValueError("shard reports must be non-empty and disjoint")
    return {"success": all(report.get("success") is True for report in reports), "testResults": rows}


def verify_results(data, report, root=ROOT, stage="unit"):
    """Reject absent, zero-test, skipped, failed or duplicate required suites."""
    errors = []
    if report.get("success") is not True:
        errors.append(f"{stage} report did not succeed")
    rows = report.get("testResults", [])
    required = data[{"unit": "requiredUnitSuites", "postgres": "requiredPostgresSuites"}[stage]]
    if not required:
        errors.append(f"Required {stage} suite list is empty")
    # Each reported path is resolved once. Resolving every row again for every required suite took 40 seconds on a workstation; this takes 0.2.
    reported = defaultdict(list)
    for row in rows:
        reported[Path(row.get("name", "")).resolve()].append(row)
    for suite_id in required:
        path = data["suites"][suite_id]["path"]
        matches = reported.get((root / path).resolve(), [])
        if len(matches) != 1:
            errors.append(f"{path}: required suite missing or repeated")
            continue
        suite = matches[0]
        cases = suite.get("assertionResults", [])
        if (suite.get("status") != "passed" or not cases
                or any(case.get("status") != "passed" for case in cases)):
            errors.append(f"{path}: required cases failed, skipped, pending or absent")
    return errors


def coverage_report(data):
    lines = ["# FloFi ownership and coverage inventory", "",
             "Generated by `python3 scripts/agent_guard.py report`. Suite references are coverage",
             "pointers, not claims of passing tests or public availability. See README.md for limitations.", "",
             "| Module | Primary owner | Dependencies | Files | Suite IDs | Gaps |",
             "| --- | --- | --- | ---: | --- | --- |"]
    for m in data["modules"]:
        lines.append(f"| {m['id']} | {m['primary']} | {', '.join(m['dependencies'])} | {len(m['sources'])} | "
                     f"{', '.join(m['suites']) or 'None'} | {'; '.join(m['gaps']) or 'See evidence limits'} |")
    lines += ["", "Every maintained source file is enumerated in coverage.json under its module.",
              "Uncovered files cause `check` to fail; modules without suites below are explicit gaps.", ""]
    gaps = [m["id"] for m in data["modules"] if not m["suites"]]
    lines.append("Modules with no mapped deterministic suite: " + (", ".join(gaps) or "None") + ".")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["check", "impact", "report", "verify-results", "domain", "review", "handoff", "claude-agents"])
    parser.add_argument("result_file", nargs="?", help="verify-results: Vitest JSON report; domain: domain ID")
    parser.add_argument("--base", help="Explicit Git ref to compare using merge-base; no network fetch")
    parser.add_argument("--build", help="review/handoff: build identifier, defaults to FLOFI_REVIEW_BUILD or branch")
    parser.add_argument("--resume", type=Path, help="handoff: refresh a private snapshot and carry forward only its manual notes")
    parser.add_argument("--full", action="store_true",
                        help="domain --base: print the complete contract instead of the modules this change touches")
    parser.add_argument("--stage", choices=["unit", "postgres"], default="unit", help="Test report's existing certification stage")
    parser.add_argument("--shard-report", action="append", default=[], metavar="JSON",
                        help="verify-results: one Vitest JSON report per shard of the run, instead of the single report")
    parser.add_argument("--session", action="append", help="review: Claude session ID (default $CLAUDE_CODE_SESSION_ID)")
    parser.add_argument("--skip", action="append", default=[], metavar="DOMAIN=REASON", help="review: justified skipped specialist")
    parser.add_argument("--unit-report", help="review: fresh Vitest JSON report to verify for required unit suites")
    parser.add_argument("--postgres-report", help="review: fresh Vitest JSON report for required PostgreSQL suites")
    parser.add_argument("--stream-json", action="append", default=[], help="review: claude -p stream-json output (discovery and session ID)")
    parser.add_argument("--accept-stale", action="append", default=[], metavar="DOMAIN=REASON",
                        help="legacy flag, cannot override scoped review freshness")
    parser.add_argument("--json", action="store_true", help="review: print JSON instead of Markdown")
    parser.add_argument("--strict", action="store_true", help="review: exit 1 on unresolved reviews or failures")
    parser.add_argument("--write", action="store_true", help="claude-agents: create missing generated agents")
    parser.add_argument("--overwrite", action="store_true", help="claude-agents: also replace differing agents")
    # Python 3.12.3 (CircleCI) otherwise leaves the optional result positional
    # unconsumed in `verify-results --stage postgres report.json`.
    args = parser.parse_intermixed_args()
    if args.resume and args.command != "handoff":
        parser.error("--resume is only for handoff")
    if args.command == "claude-agents":
        drift, messages = claude_sync(write=args.write, overwrite=args.overwrite)
        print("\n".join(messages or ["Claude agents: 19 generated twins match their Codex definitions"]))
        return int(drift)
    data = load()
    if args.command == "verify-results":
        if bool(args.result_file) == bool(args.shard_report):
            parser.error("verify-results requires the fresh Vitest JSON report path, or one --shard-report per shard")
        reports = [json.loads(Path(path).read_text()) for path in args.shard_report or [args.result_file]]
        errors = verify_results(data, merge_shards(reports) if args.shard_report else reports[0], stage=args.stage)
    elif args.command in {"impact", "domain", "review", "handoff"}:
        if args.command != "domain" and not args.base:
            parser.error(f"{args.command} requires an explicit --base ref")
        if args.command == "domain" and not args.result_file:
            parser.error("domain requires a FloFi domain ID")
        merge_base, changed = changed_paths(args.base, include_renamed_sources=True) if args.base else (None, None)
        # Only a manifest edit needs the base revision's manifest; an unreadable one selects every module.
        previous = previous_manifest(merge_base) if changed and MANIFEST in changed else None
        texts = governance_texts(merge_base, changed or [])
        if args.command == "domain":
            contract = domain_contract(data, args.result_file, changed, focused=not args.full, previous=previous, texts=texts)
            skills = skill_selection(changed or [], args.result_file)
            print(json.dumps({**contract, **({"skills": skills} if skills is not None else {})}, indent=2))
            return 0
        result = impact(data, changed, previous, texts)
        if args.command == "impact":
            skills = skill_selection(changed)
            print(json.dumps({**result, **({"skills": skills} if skills is not None else {})}, indent=2))
            return int(bool(result["unmapped"]))
        result.update(review_identity(merge_base, args.build), base=f"{args.base} ({merge_base[:12]})")
        if args.command == "handoff":
            sessions = args.session or ([os.environ["CLAUDE_CODE_SESSION_ID"]] if os.getenv("CLAUDE_CODE_SESSION_ID") else [])
            prior = json.loads(args.resume.read_text()) if args.resume else None
            if args.resume:
                if not isinstance(prior, dict) or prior.get("scope") != result["scope"] or prior.get("worktree") != str(ROOT):
                    parser.error("handoff scope changed. Inspect the new branch, worktree, build or merge base separately.")
                sessions = list(dict.fromkeys([*prior["sessions"], *sessions]))
            current = handoff(data, result, changed, sessions)
            if prior:
                current["notes"] = {key: prior["notes"][key] for key in current["notes"]}
                current["previousHead"] = prior["head"]
                current["warnings"].append("Carried notes are historical. Recheck uncommitted content and exact-head CI.")
            print(json.dumps(current, indent=2))
            return 0
        streams = {}
        for path in args.stream_json:
            streams.update(stream_sessions(Path(path).read_text()))
        # Codex has no Claude ledger: the report still lists the reviewers and gaps, and observes none of them.
        sessions = list(dict.fromkeys(filter(None, args.session or sorted(streams) or [os.environ.get("CLAUDE_CODE_SESSION_ID")])))
        skips = dict(item.split("=", 1) for item in args.skip if "=" in item and item.split("=", 1)[1].strip())
        if len(skips) != len(args.skip) or set(skips) - set(DOMAINS):
            parser.error("--skip takes DOMAIN=REASON with a known domain and a non-empty reason")
        accepted = dict(item.split("=", 1) for item in args.accept_stale if "=" in item and item.split("=", 1)[1].strip())
        if len(accepted) != len(args.accept_stale) or set(accepted) - set(DOMAINS):
            parser.error("--accept-stale takes DOMAIN=REASON with a known domain and a non-empty reason")
        reports = [(stage, path) for stage, path in (("unit", args.unit_report), ("postgres", args.postgres_report)) if path]
        summary = review_summary(data, result,
                                 [read_runs(session) for session in sessions], skips, reports, streams=streams,
                                 accepted=accepted)
        print(json.dumps(summary, indent=2) if args.json else review_markdown(summary), end="\n" if args.json else "")
        return int(args.strict and bool(summary["problems"]))
    elif args.command == "report":
        print(coverage_report(data), end="")
        return 0
    else:
        errors = validate(data, git_paths())
        registry = skill_registry()
        if registry is not None:
            errors.extend(registry.validate(ROOT, domains=DOMAINS))
        report = ROOT / "docs/engineering/COVERAGE.md"
        if not report.is_file() or report.read_text() != coverage_report(data):
            errors.append("Stale coverage report: python3 scripts/agent_guard.py report > docs/engineering/COVERAGE.md")
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    if args.command == "verify-results":
        key = "requiredUnitSuites" if args.stage == "unit" else "requiredPostgresSuites"
        print(f"Engineering {args.stage} results: PASS ({len(data[key])} required suites; every case passed)")
        return 0
    counts = Counter(m["primary"] for m in data["modules"])
    print(f"Engineering {args.command}: PASS ({len(counts)} domains, {len(data['modules'])} modules; "
          "structural/test-result evidence only, not release certification)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, KeyError, TypeError, subprocess.CalledProcessError) as exc:
        print(f"Engineering guard failed: {exc}", file=sys.stderr)
        sys.exit(1)

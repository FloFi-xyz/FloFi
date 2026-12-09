#!/usr/bin/env python3
"""Scan staged files, a commit range, or explicitly selected artifacts offline."""

import argparse
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile

import public_evidence


VERSION = "8.30.1"
CONFIG = Path(__file__).with_name("gitleaks.toml").resolve()
FINDINGS = 42
SCAN_ENV = {"PATH": os.defpath, "LC_ALL": "C"}
GIT_ENV = {**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0", "GIT_NO_REPLACE_OBJECTS": "1"}


class ScanError(Exception):
    """Errors carry only predefined, safe diagnostic text."""


class ScanArguments(argparse.ArgumentParser):
    def error(self, _message):
        raise ScanError("Invalid arguments. Use --help for the supported modes")


def git(*args):
    result = subprocess.run(["git", *args], env=GIT_ENV, capture_output=True, check=False)
    if result.returncode or result.stderr:
        raise ScanError("Git could not read the requested index, hooks path, or revisions")
    return result.stdout


def scanner(executable):
    path = shutil.which(executable)
    if path is None:
        raise ScanError(f"Gitleaks {VERSION} is required")
    path = Path(path).resolve(strict=True)
    version = subprocess.run([path, "--version"], env=SCAN_ENV, capture_output=True, timeout=10)
    if version.returncode or version.stderr or version.stdout.strip() != f"gitleaks version {VERSION}".encode():
        raise ScanError(f"Gitleaks {VERSION} is required")
    return path


def changed_blobs(*args):
    raw = git("diff", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff", "-z", *args, "--")
    records = raw.split(b"\0")
    if records.pop() != b"" or len(records) % 2:
        raise ScanError("Git change metadata was incomplete")
    for metadata, path in zip(records[::2], records[1::2]):
        fields = metadata.split()
        if len(fields) != 5:
            raise ScanError("Git change metadata was invalid")
        _, mode, _, oid, status = fields
        if status == b"D":
            continue
        if status not in {b"A", b"M", b"T"} or mode not in {b"100644", b"100755", b"120000"}:
            raise ScanError("Resolve the unmerged index or review the unsupported Git entry")
        yield path, oid.decode("ascii")


def commit_blobs(base, tip):
    if git("rev-parse", "--is-shallow-repository").strip() != b"false":
        raise ScanError("Commit range requires a non-shallow checkout")
    base, tip = (
        git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
        for revision in (base, tip)
    )
    git("merge-base", "--is-ancestor", base, tip)
    commits = git("rev-list", "--parents", "--reverse", "--topo-order", f"{base}..{tip}").decode().splitlines()
    if not commits:
        raise ScanError("Commit range is empty")
    for entry in commits:
        commit, *parents = entry.split()
        if not parents:
            raise ScanError("Commit range does not have a known parent")
        yield from changed_blobs(parents[0], commit)


def snapshot(input_root, entries, artifacts):
    entries = dict.fromkeys(entries)
    file_count = 0
    for index, (raw, oid) in enumerate(entries, start=1):
        relative = Path(os.fsdecode(raw))
        if relative.is_absolute() or ".." in relative.parts or not relative.name:
            raise ScanError("Git path could not be isolated safely")
        target = input_root / f"{index:06d}" / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        # A Git symlink's blob is ordinary text here. The link is never followed.
        with target.open("wb") as stream:
            result = subprocess.run(["git", "cat-file", "blob", oid], env=GIT_ENV, stdout=stream, stderr=subprocess.PIPE)
        if result.returncode or result.stderr:
            raise ScanError("Git could not read a selected blob")
        validate_public_evidence(target, relative)
        file_count = index

    for path in artifacts:
        if path.is_symlink() or not path.is_file():
            raise ScanError("Each artifact must be an explicit regular file")
        file_count += 1
        target = input_root / f"{file_count:06d}" / path.name
        target.parent.mkdir()
        shutil.copyfile(path, target)
        validate_public_evidence(target, path)
    return file_count


def validate_public_evidence(target, relative):
    try:
        public_evidence.validate_selected(relative, target)
    except public_evidence.EvidenceError as error:
        raise ScanError(str(error)) from None
    except (ValueError, RecursionError):
        raise ScanError("Selected public evidence requires a valid classified summary") from None


def run_scan(executable, entries, artifacts):
    with tempfile.TemporaryDirectory(prefix="flofi-secret-scan-", dir="/tmp") as directory:
        root = Path(directory)
        inputs = root / "inputs"
        inputs.mkdir()
        ignore = root / "empty-ignore"
        ignore.touch()
        report = root / "report.json"
        file_count = snapshot(inputs, entries, artifacts)
        if not file_count:
            print("Credential scan: no new or changed file blobs selected.")
            return 0

        # Equals syntax matters for Gitleaks boolean flags. Confine its cwd even
        # if a future command-line parsing change ignores the explicit target.
        result = subprocess.run(
            [executable, "dir", ".", f"--config={CONFIG}", f"--gitleaks-ignore-path={ignore}",
             "--ignore-gitleaks-allow", "--redact=100", f"--exit-code={FINDINGS}", "--no-banner",
             "--no-color", "--log-level=warn", "--max-archive-depth=2", "--max-decode-depth=1",
             "--report-format=json", f"--report-path={report}", "--timeout=80"],
            cwd=inputs, env=SCAN_ENV, capture_output=True, timeout=90,
        )
        if result.stdout or result.returncode not in {0, FINDINGS} or not report.is_file():
            raise ScanError("Gitleaks did not complete cleanly")
        findings = json.loads(report.read_bytes())
        if not isinstance(findings, list) or bool(findings) != (result.returncode == FINDINGS):
            raise ScanError("Gitleaks returned inconsistent scan results")
        # A skipped or damaged archive can produce a warning with exit zero.
        # The pinned scanner's finding-count summary is the only expected log.
        expected = rb"[0-9]{1,2}:[0-9]{2}(?:AM|PM) WRN leaks found: " + str(len(findings)).encode()
        if result.stderr and not (findings and re.fullmatch(expected, result.stderr.strip())):
            raise ScanError("Gitleaks reported an incomplete scan")
        if findings:
            print(f"Credential scan blocked publication: {len(findings)} finding(s) across {file_count} selected blob(s).",
                  file=sys.stderr)
            # Only numeric locations are emitted. Filenames, match text and
            # scanner diagnostics can themselves contain credential material.
            locations = set()
            for finding in findings:
                if not isinstance(finding, dict):
                    raise ScanError("Gitleaks returned invalid scan results")
                file = finding.get("File")
                line = finding.get("StartLine")
                match = re.match(r"^(?:\./)?([0-9]+)(?:/|$)", file) if isinstance(file, str) else None
                if match and 1 <= int(match[1]) <= file_count and type(line) is int and line > 0:
                    locations.add((int(match[1]), line))
            for index, line in sorted(locations):
                print(f"  input {index}, line {line}", file=sys.stderr)
            return 1
        print(f"Credential scan passed: {file_count} selected blob(s).")
        return 0


def install_hook():
    root = os.fsdecode(git("rev-parse", "--show-toplevel").rstrip(b"\n"))
    hook = Path(os.fsdecode(git("rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit").rstrip(b"\n")))
    # Linked worktrees can share their hook directory. Enable scanning only in
    # this worktree and leave every existing hook (including symlinks) in place.
    command = "#!/bin/sh\nset -eu\nroot=$(git rev-parse --show-toplevel)\n"
    command += f'if [ "$root" = {shlex.quote(root)} ]; then\n'
    command += '  exec python3 "$root/scripts/secret_scan.py" --staged\nfi\n'
    hook.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="flofi-hook-", dir=hook.parent) as scratch:
        pending = Path(scratch) / "pre-commit"
        pending.write_text(command)
        pending.chmod(0o700)
        try:
            os.link(pending, hook)
        except FileExistsError:
            raise ScanError("Existing pre-commit hook preserved. Add the staged scan command to it explicitly") from None
    print("Credential scan enabled for commits from this worktree.")
    return 0


def main(argv=None):
    parser = ScanArguments(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--staged", action="store_true", help="scan the Git index, including partial staging")
    mode.add_argument("--range", nargs=2, metavar=("BASE", "TIP"), help="scan changed blobs in each new commit")
    mode.add_argument("--artifact", action="append", type=Path, help="scan an explicit generated file; repeatable")
    mode.add_argument("--install-hook", action="store_true", help="opt in without replacing an existing hook")
    parser.add_argument("--gitleaks", default="gitleaks", help="path to the approved scanner binary")
    try:
        options = parser.parse_args(argv)
        executable = scanner(options.gitleaks)
        if options.install_hook:
            if options.gitleaks != "gitleaks":
                raise ScanError("Hook installation requires the pinned Gitleaks binary on PATH")
            return install_hook()
        if options.artifact:
            return run_scan(executable, (), options.artifact)
        entries = changed_blobs("--cached") if options.staged else commit_blobs(*options.range)
        return run_scan(executable, entries, ())
    except ScanError as error:
        print(f"Credential scan failed: {error}.", file=sys.stderr)
    except (OSError, ValueError, subprocess.SubprocessError):
        print("Credential scan failed while reading inputs or executing Gitleaks.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

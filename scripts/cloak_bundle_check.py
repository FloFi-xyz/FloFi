#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""BUILD-PRIVACY-012: certify all bundle variants of the Cloak integration.

`absent APP`: the production-equivalent build (the default release and public browser jobs) contains no
Cloak panel, SDK or GPLv3 proving code, in client chunks or server chunks.

`staging APP` or `production APP`: the selected enabled build (FLOFI_CLOAK_REVISION compiled in) contains the panel, the SDK and the exact
revision of its source offer, and passes the same serverless-package and client-artifact gates as the production build.
Markers are fixed strings that only those modules carry; file names are reported, never contents.
"""
import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

PANEL = (b"Saldo privado",)
SDK = (b"note-index/v1/head", b"buildPoseidon")
REVISION = re.compile(r"^[0-9a-f]{40}$")


def chunks(app):
    root = Path(app) / ".next"
    for sub in ("static", "server"):
        base = root / sub
        if base.is_dir():
            yield from (path for path in base.rglob("*.js") if path.is_file() and not path.is_symlink())


def holding(app, markers):
    found = []
    for path in chunks(app):
        data = path.read_bytes()
        if any(marker in data for marker in markers):
            found.append(path)
    return found


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("mode", choices=("absent", "staging", "production"))
    parser.add_argument("app")
    args = parser.parse_args(argv)
    if not (Path(args.app) / ".next").is_dir():
        print("cloak bundle check: no build output", file=sys.stderr)
        return 1
    if args.mode == "absent":
        leaked = holding(args.app, PANEL + SDK)
        if leaked:
            print(f"cloak bundle check: {len(leaked)} disabled chunk(s) carry Cloak code: " +
                  ", ".join(sorted(p.name for p in leaked)[:10]), file=sys.stderr)
            return 1
        print("cloak bundle check: the disabled build carries no Cloak code")
        return 0
    revision = os.environ.get("VERCEL_GIT_COMMIT_SHA", "")
    if args.mode == "production":
        if (os.environ.get("VERCEL_ENV") != "production" or os.environ.get("VERCEL_GIT_COMMIT_REF") != "main"
                or os.environ.get("FLOFI_CLOAK_PRODUCTION") != "enabled" or not REVISION.fullmatch(revision)):
            print("cloak bundle check: expected enabled production on main with exact SHA", file=sys.stderr)
            return 1
    elif os.environ.get("VERCEL_ENV") != "preview" or os.environ.get("VERCEL_GIT_COMMIT_REF") != "staging" or not REVISION.fullmatch(revision):
        print("cloak bundle check: the staging variant needs VERCEL_ENV=preview, VERCEL_GIT_COMMIT_REF=staging and a 40-hex SHA", file=sys.stderr)
        return 1
    static = [p for p in chunks(args.app) if "/static/" in p.as_posix()]
    missing = [label for label, markers in (("panel", PANEL), ("SDK", SDK)) if not any(m in p.read_bytes() for p in static for m in markers)]
    if not any(revision.encode() in p.read_bytes() for p in static):
        missing.append("source revision")
    if missing:
        print(f"cloak bundle check: the {args.mode} build lacks " + ", ".join(missing), file=sys.stderr)
        return 1
    for gate in (["scripts/function_traces.py", args.app], ["scripts/client_artifact_scan.py", args.app]):
        result = subprocess.run([sys.executable, *gate])
        if result.returncode:
            return result.returncode
    print(f"cloak bundle check: the {args.mode} build carries the Cloak panel, SDK and source revision, within the artifact gates")
    return 0


if __name__ == "__main__":
    sys.exit(main())

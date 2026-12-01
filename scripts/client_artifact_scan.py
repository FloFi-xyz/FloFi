#!/usr/bin/env python3
"""BUILD-FLOFI-SECURITY-HARDENING-001: production-build gate for credentials in client-delivered artifacts.

Scans everything a browser can receive from a Next.js production build of the app: `.next/static/**` (every chunk, including the
dynamically imported and signed-in-only ones, which the build emits whether or not a page links them), prerendered documents and React
Server Component payloads (`.next/server/{app,pages}/**/*.{html,rsc,body,meta,json}`) and `public/**`. Server bundles are not delivered to
browsers and are not scanned.

It fails on:
- a shipped source map, or a `sourceMappingURL` reference in a delivered script;
- a credential-shaped value of a known family (provider API keys, database URLs with a password, bot tokens, payment tokens, keyed RPC URLs,
  complete private-key blocks, private keys or recovery phrases in an assignment);
- the actual value of any server-secret environment variable present while scanning (raw, JSON-escaped, URL-encoded or base64), so a CI
  or operator run with synthetic sentinel values proves that bundling and RSC serialization of a server secret are caught.

It never prints a matched value: findings name the file, the family and the byte offset. A PEM header without a key payload (code that
parses keys) is counted, not failed. Intentionally public identifiers (NEXT_PUBLIC_* values, Mercado Pago public keys, addresses, public
keys, transaction hashes, wordlists) do not match any family.

  python3 scripts/client_artifact_scan.py <app dir> [--sentinel NAME ...]
"""

import base64
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import quote

# Formats that are credentials by construction. Each requires enough structure that minified library code does not produce it.
FAMILIES = {
    "OpenAI API key": r"\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}",
    "Anthropic API key": r"\bsk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{32,}",
    "Stripe secret key": r"\b(?:sk|rk)_live_[A-Za-z0-9]{20,}",
    "Mercado Pago access token": r"\b(?:APP_USR|TEST)-\d{10,20}-\d{6}-[0-9a-f]{32}-\d{6,12}\b",
    "Woovi application id": r"\bQ2xpZW50X0lkXz[A-Za-z0-9+/=]{40,}",
    "Resend API key": r"\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}\b",
    "Telegram bot token": r"\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b",
    "GitHub token": r"\bgh[pousr]_[A-Za-z0-9]{36,}\b",
    "AWS access key": r"\bAKIA[0-9A-Z]{16}\b",
    "Slack token": r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b",
    "Google API key": r"\bAIza[0-9A-Za-z_-]{35}\b",
    "PostgreSQL URL with password": r"\bpostgres(?:ql)?://[^\s:@/\"'`]{1,64}:[^\s@/\"'`]{6,}@[A-Za-z0-9.-]+",
    "keyed RPC URL": r"(?:alchemy\.com/v2/[A-Za-z0-9_-]{20,}|infura\.io/v3/[0-9a-f]{32}|quiknode\.pro/[0-9a-f]{32,}"
                     r"|helius-rpc\.com/?\?api-key=[0-9a-f-]{32,}|\bpim_[A-Za-z0-9]{20,})",
    "URL credential parameter": r"[?&](?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token)=[A-Za-z0-9_-]{24,}",
    "private key block": r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----\s*(?:[A-Za-z0-9+/=]{16,}\s*){4,}",
    "private key assignment": r"(?i)\b(?:private[_-]?key|secret[_-]?key|privkey|api[_-]?private[_-]?key)[\"']?\s*[:=]\s*[\"'](?:0x)?[0-9a-fA-F]{64}[\"']",
    "recovery phrase assignment": r"(?i)\b(?:mnemonic|seed[_-]?phrase|recovery[_-]?phrase)[\"']?\s*[:=]\s*[\"']((?:[a-z]{3,8}\s+){11,23}[a-z]{3,8})[\"']",
    "JSON Web Token": r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}",
}
PEM_MARKER = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")
SOURCE_MAP_REFERENCE = re.compile(r"[#@]\s*sourceMappingURL=(?!data:)")
# Server-only configuration whose VALUE must never reach a browser. NEXT_PUBLIC_* is public by definition and never checked.
SECRET_NAME = re.compile(r"(?:SECRET|TOKEN|PASSWORD|PRIVATE_KEY|API_KEY|ACCESS_KEY|APP_ID|DATABASE_URL|_RPC_URL|RPC_URL_)")
TEXT_SUFFIXES = {".js", ".mjs", ".cjs", ".css", ".json", ".html", ".htm", ".rsc", ".txt", ".body", ".meta", ".svg", ".xml", ".webmanifest", ".map"}
MIN_SENTINEL = 16


def delivered_files(app):
    """Every client-deliverable file of the production build at `app` (an app directory containing `.next`)."""
    next_dir = app / ".next"
    if not (next_dir / "static").is_dir():
        raise SystemExit(f"CLIENT_SCAN_NO_BUILD: {next_dir / 'static'} is missing (run the production build first)")
    roots = [next_dir / "static", next_dir / "server" / "app", next_dir / "server" / "pages", app / "public"]
    for root in roots:
        if not root.is_dir():
            continue
        for path in sorted(root.rglob("*")):
            if not path.is_file() or path.is_symlink():
                continue
            server = root.parent.name == "server"
            if server and path.suffix not in {".html", ".rsc", ".body", ".meta", ".json"}:
                continue  # server bundles (.js) are not delivered to browsers
            if server and path.suffix == ".json" and path.name.endswith(".nft.json"):
                continue  # function trace manifests stay on the server
            yield path


def sentinels(names):
    """Server-secret values to look for: named explicitly, or any non-public secret-like variable set while scanning."""
    chosen = {}
    for name, value in os.environ.items():
        explicit = name in names
        if not explicit and (name.startswith("NEXT_PUBLIC_") or not SECRET_NAME.search(name)):
            continue
        if len(value) < MIN_SENTINEL or len(set(value)) < 6:
            if explicit:
                raise SystemExit(f"CLIENT_SCAN_SENTINEL_TOO_WEAK: {name}")
            continue
        chosen[name] = value
    for name in names:
        if name not in chosen:
            raise SystemExit(f"CLIENT_SCAN_SENTINEL_MISSING: {name}")
    return chosen


def encodings(value):
    raw = value.encode()
    forms = {value, json.dumps(value)[1:-1], json.dumps(json.dumps(value))[3:-3], quote(value, safe=""),
             base64.b64encode(raw).decode().rstrip("="), base64.urlsafe_b64encode(raw).decode().rstrip("=")}
    return {form for form in forms if len(form) >= MIN_SENTINEL}


def scan(app, names=()):
    findings, counts = [], {"files": 0, "bytes": 0, "pem_markers_without_key": 0}
    secrets = {name: encodings(value) for name, value in sentinels(set(names)).items()}
    patterns = {family: re.compile(pattern) for family, pattern in FAMILIES.items()}
    for path in delivered_files(app):
        relative = path.relative_to(app).as_posix()
        if path.suffix == ".map":
            findings.append(f"{relative}: source map shipped to browsers")
        if path.suffix and path.suffix not in TEXT_SUFFIXES:
            continue
        data = path.read_bytes()
        counts["files"] += 1
        counts["bytes"] += len(data)
        text = data.decode("utf-8", errors="ignore")
        if path.suffix in {".js", ".mjs", ".cjs"} and SOURCE_MAP_REFERENCE.search(text):
            findings.append(f"{relative}: sourceMappingURL reference in a delivered script")
        for family, pattern in patterns.items():
            for match in pattern.finditer(text):
                findings.append(f"{relative}:{match.start()}: possible {family}")
        blocks = len(patterns["private key block"].findall(text))
        counts["pem_markers_without_key"] += max(0, len(PEM_MARKER.findall(text)) - blocks)
        for name, forms in secrets.items():
            for form in forms:
                at = text.find(form)
                if at >= 0:
                    findings.append(f"{relative}:{at}: value of server secret {name}")
                    break
    return findings, counts, sorted(secrets)


def main(argv):
    if not argv or argv[0].startswith("-"):
        print(__doc__.strip().splitlines()[-1].strip(), file=sys.stderr)
        return 64
    app, names = Path(argv[0]).resolve(), []
    rest = argv[1:]
    while rest:
        if rest[0] == "--sentinel" and len(rest) > 1:
            names.append(rest[1]); rest = rest[2:]
        else:
            print(f"CLIENT_SCAN_ARGUMENT_INVALID: {rest[0]}", file=sys.stderr)
            return 64
    findings, counts, checked = scan(app, names)
    summary = (f"client artifact scan: {counts['files']} files, {counts['bytes']} bytes, {len(FAMILIES)} credential families, "
               f"{len(checked)} server-secret values checked ({', '.join(checked) or 'none present'}), "
               f"{counts['pem_markers_without_key']} PEM headers without a key payload")
    if findings:
        print("\n".join(findings), file=sys.stderr)
        print(f"{summary}: {len(findings)} finding(s); no value is printed", file=sys.stderr)
        return 1
    print(f"{summary}: passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

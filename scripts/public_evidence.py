#!/usr/bin/env python3
"""Project reviewed operational capture formats into public evidence summaries."""

import argparse
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import re
import sys


QUOTE = "flofi.hosted-estimate-summary.v1"
MIGRATION = "flofi.migration-rehearsal-summary.v1"
QUOTE_CAPTURE = "PUBLIC_READ_ONLY_HOSTED_REAL_BROWSER"
MIGRATION_CAPTURE = "ISOLATED_EMPTY_RELEASE_DATABASE"
TRACKED = {
    "docs/builds/P0-SHARED-ESTIMATES/hosted-live-estimates.json": QUOTE,
    "docs/builds/P0-SHARED-ESTIMATES/hosted-schema16-cold-start.json": QUOTE,
    "docs/builds/P0-SHARED-ESTIMATES/migration0016-rehearsal.json": MIGRATION,
}
NETWORKS = {"Arbitrum", "Base", "Ethereum", "Robinhood Chain", "Solana"}
ASSETS = {"ETH", "SOL", "USDC", "USDG", "WETH"}
BRIDGE_EXECUTION = {"QUOTE_ONLY", "SIMULATION_AND_REVIEW_REQUIRED"}
ADMIN_EVIDENCE = "BUILD-FLOFI-ADMIN-OPS-UX-REDESIGN-001"
EDITOR_FINOPS_EVIDENCE = "BUILD-FLOFI-UX-EDITOR-FINOPS-001"
VISUAL_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp", ".tif", ".tiff",
                     ".svg", ".pdf", ".zip"}
INCIDENT_LINK = re.compile(rb"/admin/support/incident\?(?:[^\s`)>#&]*&)*(?:amp;)?id=[^\s`)>#&]+", re.I)

# Reviewed loopback fixture captures. Match exact bytes so an image replacement
# or a metadata change needs review even when the filename is unchanged.
FIXTURE_SCREENSHOTS = {
    "21decc57b2879463e4e439eb376ff2dd4c683ba2cc32b2cfe6aeff6f4656837c",  # after-finops-desktop.png
    "9b7ad054d55502029a1af163456154a286cccea20993c4596f2b3dbc6d772a7e",  # after-finops-import-mobile.png
    "631baebb92939d699751da0ff14a92eb5e5f6823d2656843c17e92c716c599fb",  # after-finops-mobile.png
    "5a5695a90b06ac0dc6c5ef9f45a22c80542164b4ae49541fce5ceceadfdabf7c",  # after-history-dialog-desktop.png
    "543c211a2233fbca03e144040b87c4cb3d3c87895e57d91b0da840bf4989a226",  # after-history-dialog-mobile.png
    "085d53c1b9b72cbd5377329be40d5389ec62466de6bacf5178b0fcb3b98c1b99",  # after-history-mobile.png
    "3496a45873629b0524960b671383a3dc6234c887c49063060fbd3584a9ce03ce",  # after-navigation-mobile.png
    "e943d75041a60523c06f5a876546a2ed99da7852381917a9de43ba3f54fe6af3",  # after-overview-desktop.png
    "6debe23d15715d5cf155ee79ee5c0041c8e72cfa0eb6fde00e17aeb993efa3a0",  # after-overview-mobile.png
    "6244af36dec9f2956bfd5504630e534509e1f06f64b170f89a14b79ccc2640f5",  # after-support-desktop.png
    "d774195af8bb9cdc7a8bb5a949bac6009d7448c586b3085038267f9cab414a8b",  # after-support-mobile.png
    "1bfd115261e0546d51531438d52194b416dd2aadc13f7f7e44d4dfb5778c951b",  # before-finops-desktop.png
    "a8aa29bfbba0cb95f05b85c0a3aba9029c992bdff6aa9f6abf4b86b50e830d4a",  # before-finops-mobile.png
    "874f0c5b1d56d881512c999d86c4bae9e240dbce7ab48a3e099ec10d469cd039",  # before-history-dialog-mobile.png
    "45a1ecf4c4d5e08bc5882a240e6b5b8ced36bb2c072d0c97947629973439b4c8",  # before-history-mobile.png
    "84bbf4a2bfdbf3b9c25bab64a01393cece35e1e4b332e8a73206774bb7570793",  # before-overview-desktop.png
    "6e5d7908a1967c303ddac0c506ef4d1b422b02bead5083aa0c983a5fc078b300",  # before-overview-mobile.png
    "9b2119d7ae787c6265b6d1aa6c396b426ec7cd2219d64f737d6afd8e221f8926",  # before-support-desktop.png
    "2af510cc2bf004059689f2748ac27ee2dd243fc0f8c0981301dd3e22eb803e01",  # before-support-mobile.png
    "92a98290a78e9ab16f382b8820f7d3b2507b2b9e317d73a4459012915a25247d",  # finops-desktop-EN-finops-overview.png
    "eb8cf8a2852b4d69e1b248ccb405f6058ecdc23b62bb5fa19b5b1c77488a757b",  # finops-desktop-PT-finops-ai.png
    "5eb32bf35572a4e012715d762c4c7e77fda7d9b0d4908b3223e727b882b9f4d6",  # finops-desktop-PT-finops-growth.png
    "066e8dc534b548b01b50cfcafeab11eaf412d603a0d0d13f07d4ec29cb4e4c37",  # finops-desktop-PT-finops-integrations.png
    "3d344b3fdd3784ef5fdac852e8756635ad2c25db4d9041500319b6394ff0bd9e",  # finops-desktop-PT-finops-overview.png
    "21fab2931cd9312e544040b0335d5b424d717042c48128e99dbab975ec47ac6f",  # finops-mobile-PT-finops-overview.png
}


class EvidenceError(ValueError):
    """Public diagnostics contain fixed messages only."""


class EvidenceArguments(argparse.ArgumentParser):
    def error(self, _message):
        raise EvidenceError("Invalid arguments")


def require(condition):
    if not condition:
        raise EvidenceError("Unsupported or invalid public evidence")


def members(value, *names, exact=True):
    require(isinstance(value, dict))
    require(set(names) == set(value) if exact else set(names) <= set(value))


def one_of(value, choices):
    require(isinstance(value, str) and value in choices)
    return value


def integer(value, minimum=0, maximum=2**53 - 1):
    require(type(value) is int and minimum <= value <= maximum)
    return value


def flag(value):
    require(type(value) is bool)
    return value


def digest(value, digits):
    require(isinstance(value, str) and re.fullmatch(rf"[0-9a-f]{{{digits}}}", value))
    return value


def number(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9]{1,32}(?:\.[0-9]{1,40})?", value))
    require(Decimal(value) > 0)
    return value


def objects(value, transform):
    require(isinstance(value, list))
    return [transform(item) for item in value]


def parse(raw):
    def unique(pairs):
        require(len(pairs) == len(dict(pairs)))
        return dict(pairs)

    def nonfinite(_value):
        raise EvidenceError("Unsupported number in evidence")

    return json.loads(raw, object_pairs_hook=unique, parse_constant=nonfinite)


def public_case(case):
    members(case, "kind", "source", "destination", "input", "output", "amount")
    return {
        "kind": one_of(case["kind"], {"bridge", "swap"}),
        "source": one_of(case["source"], NETWORKS),
        "destination": one_of(case["destination"], NETWORKS),
        "input": one_of(case["input"], ASSETS),
        "output": one_of(case["output"], ASSETS),
        "amount": number(case["amount"]),
    }


def public_observation(row, raw=False):
    if raw:
        members(row, "index", "case", "httpStatus", "body", exact=False)
    else:
        members(row, "index", "case", "httpStatus", "quoted", "result")
    case = public_case(row["case"])
    result = {
        "index": integer(row["index"]),
        "case": case,
        "httpStatus": integer(row["httpStatus"], 100, 599),
    }
    if raw:
        body = row["body"]
        members(body, "ok", exact=False)
        quoted = flag(body["ok"])
        if quoted:
            members(body, "estimate", exact=False)
            estimate = body["estimate"]
            members(estimate, "expected", "minimum", "slippageBps", exact=False)
            readiness = None
            if case["kind"] == "bridge":
                members(estimate, "bridge", exact=False)
                members(estimate["bridge"], "execution", exact=False)
                readiness = estimate["bridge"]["execution"]
            value = {
                "expected": estimate["expected"],
                "minimum": estimate["minimum"],
                "slippageBps": estimate["slippageBps"],
                "bridgeReadiness": readiness,
                "displayMatchesExpected": row.get("displayed") == estimate["expected"],
            }
        else:
            value = {"code": body.get("code")}
    else:
        quoted, value = flag(row["quoted"]), row["result"]
    if quoted:
        members(value, "expected", "minimum", "slippageBps", "bridgeReadiness", "displayMatchesExpected")
        expected, minimum = number(value["expected"]), number(value["minimum"])
        require(Decimal(expected) >= Decimal(minimum))
        readiness = value["bridgeReadiness"]
        if case["kind"] == "bridge":
            one_of(readiness, BRIDGE_EXECUTION)
        else:
            require(readiness is None)
        integer(value["slippageBps"], 0, 10000)
        flag(value["displayMatchesExpected"])
    else:
        members(value, "code")
        one_of(value["code"], {"BRIDGE_SUPPORTED_BY_PROVIDER"})
    return {**result, "quoted": quoted, "result": value}


def quote_data(data, raw):
    members(data, "commit", "transactions", "observations", "errors" if raw else "captureErrors", exact=not raw)
    observations = objects(data["observations"], lambda row: public_observation(row, raw))
    require(observations and len({row["index"] for row in observations}) == len(observations))
    if raw:
        require(isinstance(data["errors"], list))
    return {
        "commit": digest(data["commit"], 40),
        "transactions": integer(data["transactions"], 0, 0),
        "captureErrors": len(data["errors"]) if raw else integer(data["captureErrors"]),
        "observations": observations,
    }


def migration_state(state, raw):
    members(state, "version", "application", "forward")

    def certificate(delta):
        members(delta, "version", "sha256", exact=not raw)
        return {"version": integer(delta["version"], 1), "sha256": digest(delta["sha256"], 64)}

    return {
        "version": integer(state["version"], 1),
        "application": integer(state["application"], 1),
        "forward": objects(state["forward"], certificate),
    }


def migration_data(data, raw):
    flags = ("oldMigratorNoOp", "newMigratorNoOp")
    counts = ("existingTablesUnchanged", "durationMs", "runs")
    fields = (*flags, *counts, "applied", "rollback", "current", "sha256")
    members(data, *fields, exact=not raw)
    return {
        "applied": objects(data["applied"], lambda version: integer(version, 1)),
        "sha256": digest(data["sha256"], 64),
        "rollback": migration_state(data["rollback"], raw),
        "current": migration_state(data["current"], raw),
        **{key: integer(data[key]) for key in counts},
        **{key: flag(data[key]) for key in flags},
    }


def project(raw):
    capture = parse(raw)
    members(capture, "classification", exact=False)
    classification = one_of(capture["classification"], {QUOTE_CAPTURE, MIGRATION_CAPTURE})
    format, transform = (QUOTE, quote_data) if classification == QUOTE_CAPTURE else (MIGRATION, migration_data)
    return {
        "format": format,
        "classification": classification,
        "sourceSha256": hashlib.sha256(raw).hexdigest(),
        **transform({key: value for key, value in capture.items() if key != "classification"}, raw=True),
    }


def check(raw):
    data = parse(raw)
    members(data, "format", "classification", "sourceSha256", exact=False)
    format = one_of(data["format"], {QUOTE, MIGRATION})
    classification, transform = (QUOTE_CAPTURE, quote_data) if format == QUOTE else (MIGRATION_CAPTURE, migration_data)
    require(data["classification"] == classification)
    digest(data["sourceSha256"], 64)
    transform({key: value for key, value in data.items() if key not in {"format", "classification", "sourceSha256"}}, raw=False)
    return data


def publication_formats(path):
    name = path.as_posix()
    for relative, format in TRACKED.items():
        if name == relative or name.endswith("/" + relative):
            return {format}
    return {QUOTE, MIGRATION} if path.name.lower().endswith(".public-evidence.json") else set()


def is_scoped_screenshot(path):
    parts = path.parts
    admin = ADMIN_EVIDENCE in parts[:-1]
    finops = EDITOR_FINOPS_EVIDENCE in parts[:-1] and path.name.lower().startswith("finops-")
    named_capture = path.stem.lower().endswith((".admin-screenshot", ".finops-screenshot"))
    return (admin or finops or named_capture) and path.suffix.lower() in VISUAL_EXTENSIONS


def validate_selected(path, snapshot):
    """Check selected publication bytes, using the original Git or artifact path."""
    parts = tuple(part.lower() for part in path.parts)
    if "private-evidence" in parts or re.search(r"\.private-evidence(?:\.|$)", parts[-1]):
        raise EvidenceError("Private operational evidence must stay outside publication")
    if is_scoped_screenshot(path):
        if hashlib.sha256(snapshot.read_bytes()).hexdigest() not in FIXTURE_SCREENSHOTS:
            raise EvidenceError("Admin or FinOps screenshot needs exact-byte fixture review")
        return
    formats = publication_formats(path)
    if formats:
        require(check(snapshot.read_bytes())["format"] in formats)
    elif parts[-1].endswith(".public-evidence.md") or (
        path.suffix.lower() == ".md" and any(parts[i:i + 2] == ("docs", "builds") for i in range(len(parts) - 1))
    ):
        if INCIDENT_LINK.search(snapshot.read_bytes()):
            raise EvidenceError("Operator incident links with record identifiers require restricted storage")
    elif path.suffix.lower() == ".json":
        # A renamed capture still carries the producer's classification.
        raw = snapshot.read_bytes()
        try:
            data = json.loads(raw)
        except (ValueError, RecursionError):
            return  # Unrelated JSON stays within the credential scanner's normal scope.
        if isinstance(data, dict) and data.get("classification") in (QUOTE_CAPTURE, MIGRATION_CAPTURE):
            check(raw)


def main(argv=None):
    parser = EvidenceArguments(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--project", type=Path, help="write the public summary of a private capture to stdout")
    mode.add_argument("--check", type=Path, help="validate a public summary")
    parser.add_argument("--source", type=Path, help="with --check, reproduce the summary from the private original")
    try:
        options = parser.parse_args(argv)
        require(not options.source or options.check is not None)
        if options.project:
            payload = json.dumps(project(options.project.read_bytes()), indent=2) + "\n"
            check(payload)
            sys.stdout.write(payload)
        else:
            result = check(options.check.read_bytes())
            if options.source:
                require(result == project(options.source.read_bytes()))
            print("Public evidence validation passed.")
    except (OSError, ValueError, RecursionError):
        print("Public evidence could not be validated. Check the capture format and reviewed fields.", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

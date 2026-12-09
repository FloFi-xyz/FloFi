"""Verify that public summaries retain test facts without copying raw evidence."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import public_evidence
import secret_scan


ROOT = Path(__file__).resolve().parents[1]
SENSITIVE = "sensitive fixture content kept outside the public summary"


def quote_capture():
    return {
        "classification": public_evidence.QUOTE_CAPTURE,
        "transactions": 0,
        "origin": "https://internal.example.invalid",
        "commit": "e3" * 20,
        "errors": [{"detail": SENSITIVE}],
        "observations": [{
            "index": 4,
            "case": {"kind": "bridge", "source": "Base", "destination": "Arbitrum",
                     "input": "USDC", "output": "WETH", "amount": "1"},
            "httpStatus": 200,
            "displayed": "0.001",
            "correlationId": SENSITIVE,
            "userEmail": SENSITIVE,
            "cookies": [SENSITIVE],
            "message": SENSITIVE,
            "body": {"ok": True, "estimate": {"expected": "0.001", "minimum": "0.0009",
                                             "slippageBps": 100, "bridge": {"execution": "QUOTE_ONLY",
                                                                            "discovery": [SENSITIVE]}}},
        }],
    }


def raw(capture):
    return json.dumps(capture).encode()


class PublicEvidence(unittest.TestCase):
    def test_quote_retains_public_verification_facts_without_private_fields(self):
        private = raw(quote_capture())
        summary = public_evidence.project(private)
        public = raw(summary)
        self.assertEqual(public_evidence.check(public), summary)
        self.assertEqual(summary["sourceSha256"], hashlib.sha256(private).hexdigest())
        self.assertEqual(summary["captureErrors"], 1)
        self.assertEqual(summary["observations"][0]["result"], {
            "expected": "0.001", "minimum": "0.0009", "slippageBps": 100,
            "bridgeReadiness": "QUOTE_ONLY", "displayMatchesExpected": True,
        })
        self.assertNotIn(SENSITIVE.encode(), public)
        self.assertNotIn(b"internal.example.invalid", public)

    def test_classification_is_closed_at_every_level(self):
        for field in ("commit", "classification", "sourceSha256", "unexpected"):
            with self.subTest(field=field):
                summary = public_evidence.project(raw(quote_capture()))
                summary[field] = SENSITIVE
                with self.assertRaises(public_evidence.EvidenceError):
                    public_evidence.check(raw(summary))
        summary = public_evidence.project(raw(quote_capture()))
        summary["observations"][0]["case"]["output"] = SENSITIVE
        with self.assertRaises(public_evidence.EvidenceError):
            public_evidence.check(raw(summary))
        capture = quote_capture()
        capture["transactions"] = 1
        with self.assertRaises(public_evidence.EvidenceError):
            public_evidence.project(raw(capture))
        with self.assertRaises(public_evidence.EvidenceError):
            public_evidence.check(b'{"format":"unexpected","format":"duplicate"}')

    def test_migration_preserves_certificate_digest_and_removes_database_ids(self):
        certificate = {"version": 16, "name": "owner_history_purge", "sha256": "e3" * 32}
        private = raw({
            "classification": public_evidence.MIGRATION_CAPTURE,
            "branch": SENSITIVE, "project": SENSITIVE, "applied": [16], "sha256": certificate["sha256"],
            "rollback": {"version": 16, "application": 15, "forward": [certificate]},
            "current": {"version": 16, "application": 16, "forward": []},
            "existingTablesUnchanged": 65, "runs": 0, "durationMs": 1,
            "oldMigratorNoOp": True, "newMigratorNoOp": True,
        })
        summary = public_evidence.project(private)
        self.assertEqual(public_evidence.check(raw(summary)), summary)
        self.assertEqual(summary["rollback"]["forward"], [{"version": 16, "sha256": certificate["sha256"]}])
        self.assertNotIn(SENSITIVE.encode(), raw(summary))

    def test_registered_tracked_evidence_and_unreviewed_capture_block_artifact_scanning(self):
        for relative, format in public_evidence.TRACKED.items():
            path = Path(relative)
            self.assertEqual(public_evidence.publication_formats(path), {format})
            self.assertEqual(public_evidence.publication_formats(ROOT / path), {format})
            self.assertEqual(public_evidence.check((ROOT / path).read_bytes())["format"], format)
        with self.assertRaises(secret_scan.ScanError):
            live_capture = ROOT / next(path for path, kind in public_evidence.TRACKED.items() if kind == public_evidence.QUOTE)
            migration_summary = next(path for path, kind in public_evidence.TRACKED.items() if kind == public_evidence.MIGRATION)
            secret_scan.validate_public_evidence(live_capture, Path(migration_summary))
        with tempfile.TemporaryDirectory() as scratch:
            work = Path(scratch)
            staged = work / "inputs"
            staged.mkdir()
            candidate = work / "capture.public-evidence.json"
            candidate.write_bytes(raw(quote_capture()))
            with self.assertRaises(secret_scan.ScanError) as error:
                secret_scan.snapshot(staged, (), (candidate,))
            self.assertNotIn(SENSITIVE, str(error.exception))
            candidate = work / "summary.public-evidence.json"
            candidate.write_bytes(raw(public_evidence.project(raw(quote_capture()))))
            valid_inputs = work / "valid-inputs"
            valid_inputs.mkdir()
            self.assertEqual(secret_scan.snapshot(valid_inputs, (), (candidate,)), 1)

    def test_cli_rejects_summary_changes_that_do_not_match_private_source(self):
        with tempfile.TemporaryDirectory() as scratch:
            base = Path(scratch)
            source = base / "private.json"
            source.write_bytes(raw(quote_capture()))
            summary_path = base / "summary.public-evidence.json"
            summary = public_evidence.project(source.read_bytes())
            command = [sys.executable, "-B", ROOT / "scripts/public_evidence.py",
                       "--check", summary_path, "--source", source]
            summary_path.write_bytes(raw(summary))
            good = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(good.returncode, 0)
            summary["captureErrors"] += 1
            summary_path.write_bytes(raw(summary))
            bad = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(bad.returncode, 2)
            self.assertNotIn(SENSITIVE, bad.stdout + bad.stderr)

    def test_scoped_screenshots_require_reviewed_bytes(self):
        builds = ROOT / "docs/builds"
        fixtures = list((builds / public_evidence.ADMIN_EVIDENCE).glob("*.png"))
        fixtures += list((builds / public_evidence.EDITOR_FINOPS_EVIDENCE).glob("finops-*.png"))
        self.assertEqual({hashlib.sha256(path.read_bytes()).hexdigest() for path in fixtures},
                         public_evidence.FIXTURE_SCREENSHOTS)
        for path in fixtures:
            with self.subTest(path=path.name):
                secret_scan.validate_public_evidence(path, path)
        with tempfile.TemporaryDirectory() as scratch:
            candidate = Path(scratch) / "replacement.png"
            candidate.write_bytes(fixtures[0].read_bytes() + SENSITIVE.encode())
            for path in (fixtures[0], Path("capture.admin-screenshot.webp"), Path("capture.finops-screenshot.png")):
                with self.subTest(path=path.name), self.assertRaises(secret_scan.ScanError) as error:
                    secret_scan.validate_public_evidence(candidate, path)
                self.assertNotIn(SENSITIVE, str(error.exception))
            secret_scan.validate_public_evidence(candidate, Path("docs/design/onboarding.png"))

    def test_cli_argument_errors_omit_input_labels(self):
        command = [sys.executable, "-B", ROOT / "scripts/public_evidence.py", "--" + SENSITIVE]
        result = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)
        self.assertNotIn(SENSITIVE, result.stdout + result.stderr)

    def test_build_evidence_blocks_incident_identifiers_and_allows_reference_urls(self):
        private_link = b"https://flofi.example.invalid/admin/support/incident?mode=read&amp;id=fixture-record"
        public_links = (
            b"https://flofi.example.invalid/admin/support/incident\n"
            b"https://basescan.example.invalid/tx/" + b"0xab" + b"aa" * 31
        )
        with tempfile.TemporaryDirectory() as scratch:
            candidate = Path(scratch) / "notes.md"
            candidate.write_bytes(private_link)
            for path in (Path("docs/builds/report.md"), Path("report.public-evidence.md")):
                with self.subTest(path=path.name), self.assertRaises(secret_scan.ScanError) as error:
                    secret_scan.validate_public_evidence(candidate, path)
                self.assertNotIn("fixture-record", str(error.exception))
            candidate.write_bytes(public_links)
            secret_scan.validate_public_evidence(candidate, Path("docs/builds/report.md"))

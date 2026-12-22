# SPDX-License-Identifier: Apache-2.0
"""BUILD-PRIVACY-007: the Cloak bundle gate refuses a leaked non-staging build and an incomplete staging build."""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cloak_bundle_check as check  # noqa: E402

SHA = "a" * 40


class CloakBundle(unittest.TestCase):
    def app(self, files):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: __import__("shutil").rmtree(root))
        for name, body in files.items():
            path = root / ".next" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(body)
        return str(root)

    def test_absent_passes_only_without_any_marker(self):
        self.assertEqual(check.main(["absent", self.app({"static/chunks/a.js": b"plain"})]), 0)
        for leak in (b"x Saldo privado", b"note-index/v1/head", b"buildPoseidon"):
            for where in ("static/chunks/a.js", "server/chunks/ssr/b.js"):
                with self.subTest(leak=leak, where=where):
                    self.assertEqual(check.main(["absent", self.app({where: leak})]), 1)
        self.assertEqual(check.main(["absent", str(Path(tempfile.mkdtemp()))]), 1)

    def test_staging_requires_its_environment_panel_sdk_and_revision(self):
        full = {"static/chunks/p.js": b"Saldo privado " + SHA.encode(), "static/chunks/s.js": b"buildPoseidon"}
        env = {"VERCEL_ENV": "preview", "VERCEL_GIT_COMMIT_REF": "staging", "VERCEL_GIT_COMMIT_SHA": SHA}
        with mock.patch.dict(os.environ, env), mock.patch.object(check.subprocess, "run", return_value=mock.Mock(returncode=0)) as gates:
            self.assertEqual(check.main(["staging", self.app(full)]), 0)
            self.assertEqual([call.args[0][1] for call in gates.call_args_list], ["scripts/function_traces.py", "scripts/client_artifact_scan.py"])
            for drop in full:
                with self.subTest(drop=drop):
                    self.assertEqual(check.main(["staging", self.app({k: v for k, v in full.items() if k != drop})]), 1)
            self.assertEqual(check.main(["staging", self.app({**full, "static/chunks/p.js": b"Saldo privado"})]), 1)
        with mock.patch.dict(os.environ, {**env, "VERCEL_GIT_COMMIT_REF": "main"}):
            self.assertEqual(check.main(["staging", self.app(full)]), 1)
        with mock.patch.dict(os.environ, env), mock.patch.object(check.subprocess, "run", return_value=mock.Mock(returncode=3)):
            self.assertEqual(check.main(["staging", self.app(full)]), 3)


class CloakBrowserStage(unittest.TestCase):
    """BUILD-PRIVACY-010 P10: the staging variant's browser journeys stay inside the 'Cloak staging bundle' stage of every CI definition."""

    ROOT = Path(__file__).resolve().parents[1]

    def test_the_stage_script_builds_gates_runs_the_journeys_and_restores_the_ordinary_build(self):
        script = (self.ROOT / "scripts/ci-cloak-bundle.sh").read_text()
        ordered = ["set -euo pipefail", "production) output=cloak-production ;;", "staging) output=cloak ;;", "exit 64", "chrome-headless-shell",
                   "trap restore EXIT", "unset FLOFI_CLOAK_PRODUCTION",
                   "VERCEL_ENV=production VERCEL_GIT_COMMIT_REF=main", "FLOFI_CLOAK_PRODUCTION=enabled", "else",
                   "VERCEL_ENV=preview VERCEL_GIT_COMMIT_REF=staging", "source scripts/ci-build-sentinels.sh", "pnpm build",
                   'python3 scripts/cloak_bundle_check.py "$variant" "$app"', "unset FLOFI_CLIENT_SCAN_SENTINELS",
                   "pnpm --filter @defi-workflow-engine/reference-dapp exec playwright test --config playwright.cloak.config.ts --forbid-only"
                   ' --output "test-results/$output"']
        cursor = 0
        for line in ordered:
            cursor = script.index(line, cursor) + len(line)
        # Nothing may turn a failing journey into a passing stage.
        for tolerated in ("|| true", "set +e", "|| :", "--pass-with-no-tests"):
            self.assertNotIn(tolerated, script)
        spec = (self.ROOT / "apps/reference-dapp/e2e/cloak.staging.ts").read_text()
        self.assertNotIn("test.only", spec)
        self.assertNotIn("test.skip", spec)
        self.assertNotIn("test.fixme", spec)
        self.assertEqual(spec.count("transactions: 0"), spec.count("expect(stats())"))

    def test_an_unknown_or_missing_variant_stops_before_anything_runs(self):
        for args in ([], ["both"], ["Production"]):
            with self.subTest(args=args):
                result = subprocess.run(["bash", "scripts/ci-cloak-bundle.sh", *args], cwd=self.ROOT, capture_output=True, text=True, timeout=30)
                self.assertEqual((result.returncode, result.stdout), (64, ""))
                self.assertIn("Usage: ci-cloak-bundle.sh production|staging", result.stderr)

    def test_every_ci_definition_prepares_the_database_and_the_browser_before_both_stages(self):
        circle = (self.ROOT / ".circleci/config.yml").read_text()
        for variant, after, artifacts in (("production", "certification-cloak-staging", "cloak-production"),
                                          ("staging", "certification-checks", "cloak")):
            with self.subTest(variant=variant):
                job = circle[circle.index(f"\n  certification-cloak-{variant}:"):circle.index(f"\n  {after}:")]
                call = f"bash scripts/ci-cloak-bundle.sh {variant}\n"
                self.assertIn("executor: certification\n", job)
                self.assertEqual(circle.count(call), 1)
                self.assertLess(job.index("- wait-for-postgres"), job.index(call))
                self.assertLess(job.index("- bootstrap-browser"), job.index(call))
                self.assertLess(job.index(f"source scripts/ci-observe.sh 'Cloak {variant} bundle'"), job.index(call))
                self.assertIn(f"path: apps/reference-dapp/test-results/{artifacts}\n", job)
                for name in (".github/workflows/contracts.yml", "scripts/gcp-ci-full.sh"):
                    text = (self.ROOT / name).read_text()
                    self.assertEqual(text.count(call), 1, name)
                    self.assertLess(text.index("bootstrap-playwright.py"), text.index(call), name)

    def test_the_journeys_can_only_run_on_enabled_variants_and_never_as_a_guarded_browser_profile(self):
        config = (self.ROOT / "apps/reference-dapp/playwright.cloak.config.ts").read_text()
        self.assertIn("throw Error('CLOAK_ENABLED_BROWSER_ONLY')", config)
        self.assertIn("testMatch: 'cloak.staging.ts'", config)
        # The guarded shards certify the production-equivalent build, which carries no Cloak: this file is not one of their specs.
        self.assertNotIn("cloak.staging", (self.ROOT / "scripts/guarded-release-browser.mjs").read_text())


if __name__ == "__main__":
    unittest.main()

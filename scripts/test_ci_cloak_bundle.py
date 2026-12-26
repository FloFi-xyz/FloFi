# SPDX-License-Identifier: Apache-2.0
"""BUILD-PRIVACY-007: the Cloak bundle gate refuses a leaked non-staging build and an incomplete staging build."""
import contextlib
import hashlib
import importlib.util
import io
import json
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
                   'python3 scripts/bootstrap-cloak-circuits.py "$FLOFI_CLOAK_TEST_CIRCUITS"',
                   # BUILD-FLOFI-PERFORMANCE-CORE-001: the packages are built before any variable of the variant exists.
                   "pnpm exec turbo run build --filter='./packages/*'",
                   "trap restore EXIT", "unset FLOFI_CLOAK_PRODUCTION",
                   "VERCEL_ENV=production VERCEL_GIT_COMMIT_REF=main", "FLOFI_CLOAK_PRODUCTION=enabled", "else",
                   "VERCEL_ENV=preview VERCEL_GIT_COMMIT_REF=staging", "source scripts/ci-build-sentinels.sh",
                   "pnpm exec turbo run build --only --force --filter=@defi-workflow-engine/reference-dapp",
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

    def test_only_environment_independent_package_outputs_are_shared_and_only_inside_one_machine(self):
        """BUILD-FLOFI-PERFORMANCE-CORE-001: the packages compile without any variant's environment; the application never reuses a build."""
        script = (self.ROOT / "scripts/ci-cloak-bundle.sh").read_text()
        packages = next(line for line in script.splitlines() if "--filter='./packages/*'" in line)
        application = next(line for line in script.splitlines() if "--only --force --filter=@defi-workflow-engine/reference-dapp" in line)
        variant = ("VERCEL_ENV", "VERCEL_GIT_COMMIT_REF", "VERCEL_GIT_COMMIT_SHA", "FLOFI_CLOAK_PRODUCTION", "FLOFI_CLOAK_READ_ORIGIN")
        for name in variant:
            self.assertIn(f"-u {name} ", packages)
            self.assertNotIn(name, application)
        turbo = json.loads((self.ROOT / "turbo.json").read_text())
        # Turbo's strict environment passes a task only what is declared, and hashes it: a variant's application build can never be a cache hit
        # of another variant or revision, and a hosted build's packages stay bound to its environment (its remote cache is shared).
        # BUILD-FLOFI-INFRA-HARDENING-001: the branch and the commit key the application alone. They never reach the packages (`tsc` only, below),
        # so a package that did not change is reused by the next commit of the same environment, never by another environment.
        commit = {"VERCEL_GIT_COMMIT_REF", "VERCEL_GIT_COMMIT_SHA"}
        self.assertLessEqual(set(variant) - commit, set(turbo["globalEnv"]))
        self.assertFalse(commit & set(turbo["globalEnv"]))
        self.assertLessEqual(commit, set(turbo["tasks"]["@defi-workflow-engine/reference-dapp#build"]["env"]))
        self.assertEqual([name for name, task in turbo["tasks"].items() if commit & set(task.get("env", []))], ["@defi-workflow-engine/reference-dapp#build"])
        self.assertNotIn("envMode", turbo)
        self.assertNotIn("globalPassThroughEnv", turbo)
        # The key of an unchanged package no longer needs the commit, so it is known before a merge: a hosted Production build reads no cache at all.
        build = (self.ROOT / "deploy/vercel/build.sh").read_text().splitlines()
        self.assertEqual([line for line in build if "turbo run" in line], ["pnpm exec turbo run build $fresh --filter='@defi-workflow-engine/reference-dapp...'"])
        choice = [line for line in build if "fresh=" in line]
        self.assertEqual(len(choice), 1)
        for environment, flag in (("preview", ""), ("production", "--force"), ("development", "--force"), ("", "--force")):
            chosen = subprocess.run(["sh", "-c", choice[0] + '; printf %s "$fresh"'], env={"PATH": os.environ["PATH"], "VERCEL_ENV": environment}, capture_output=True, text=True)
            self.assertEqual(chosen.stdout, flag, environment)
        for manifest in sorted((self.ROOT / "packages").glob("*/package.json")):
            build = json.loads(manifest.read_text())["scripts"]["build"]
            self.assertRegex(build, r"^tsc -p tsconfig(\.build)?\.json$", manifest.parent.name)
        for name in (".circleci/config.yml", ".github/workflows/contracts.yml", "scripts/gcp-ci-full.sh", "scripts/ci-cloak-bundle.sh"):
            text = (self.ROOT / name).read_text()
            self.assertNotRegex(text, r"TURBO_TOKEN|TURBO_TEAM|--remote-cache|TURBO_API", name)
        circle = (self.ROOT / ".circleci/config.yml").read_text()
        # No circuit, package output or variant build is in a CircleCI cache or workspace, and the two jobs still start together.
        self.assertNotRegex(circle, r"cloak-circuits|flofi-cloak")
        for name in ("production", "staging"):
            self.assertRegex(circle, rf"- certification-cloak-{name}:\n          requires:\n            - governance\n      - ")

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


class CloakCircuits(unittest.TestCase):
    """BUILD-FLOFI-PERFORMANCE-CORE-001: circuit bytes are used only with their pinned size and SHA-256, wherever they came from."""

    def setUp(self):
        spec = importlib.util.spec_from_file_location("bootstrap_cloak_circuits", Path(__file__).with_name("bootstrap-cloak-circuits.py"))
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.files = {"transaction_js/transaction.wasm": b"wasm bytes", "transaction_final.zkey": b"zkey bytes"}
        self.module.CIRCUITS = tuple((path, len(data), hashlib.sha256(data).hexdigest()) for path, data in self.files.items())
        self.asked = []
        self.fetch = self.module.download
        self.module.download = lambda path, size: lambda output: (self.asked.append(path), output.write(self.files[path]))

    def stage(self, parent, name):
        destination = Path(parent) / name
        destination.mkdir()
        with mock.patch.dict(os.environ, {"FLOFI_CI_ARCHIVE_CACHE": str(Path(parent) / "run")}), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self.module.main([str(destination)]), 0)
        self.assertEqual({path: (destination / path).read_bytes() for path in self.files}, self.files)
        self.assertEqual(sorted(p.name for p in destination.iterdir()), ["transaction_final.zkey", "transaction_js"])

    def test_the_second_variant_of_a_run_takes_the_first_ones_files_and_a_changed_copy_is_fetched_again(self):
        with tempfile.TemporaryDirectory() as parent:
            self.stage(parent, "production")
            self.assertEqual(self.asked, list(self.files))
            self.stage(parent, "staging")
            self.assertEqual(self.asked, list(self.files))
            (Path(parent) / "run/transaction.wasm").write_bytes(b"WASM bytes")
            self.stage(parent, "third")
            self.assertEqual(self.asked, [*self.files, "transaction_js/transaction.wasm"])

    def test_a_download_with_other_bytes_is_refused(self):
        self.files["transaction_final.zkey"] = b"zkey BYTES"
        with tempfile.TemporaryDirectory() as parent, mock.patch.dict(os.environ, {"FLOFI_CI_ARCHIVE_CACHE": str(Path(parent) / "run")}):
            destination = Path(parent) / "staging"
            destination.mkdir()
            with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(RuntimeError):
                self.module.main([str(destination)])
            self.assertFalse((destination / "transaction_final.zkey").exists())

    def test_a_download_is_bounded_as_a_whole_and_pauses_before_it_asks_again(self):
        module, clock, pauses = self.module, [0.0], []

        class Slow(io.BytesIO):
            def read(self, size=-1):
                clock[0] += 61
                return b"x"
        opener = mock.Mock(open=mock.Mock(side_effect=lambda url, timeout: Slow()))
        with mock.patch.object(module.time, "monotonic", lambda: clock[0]), mock.patch.object(module.time, "sleep", pauses.append), \
                mock.patch.object(module.urllib.request, "build_opener", return_value=opener), contextlib.redirect_stdout(io.StringIO()), \
                self.assertRaises(TimeoutError):
            self.fetch("transaction_js/transaction.wasm", 1000)(io.BytesIO())
        self.assertEqual(opener.open.call_count, module.ATTEMPTS)
        self.assertEqual(pauses, [2, 4])

    def test_the_pins_are_the_ones_reviewed_with_the_sdk(self):
        source = Path(__file__).with_name("bootstrap-cloak-circuits.py").read_text()
        for pin in ("circuits/0.2.0/", "02ec02e954ae3932827ad9de51afa597ca95569aa97fec8410879c937a58aa2b",
                    "9da7db8cb1370fc497d36a0365f1f107ab0b0c13ca66fa9f0287e5f96ee68d25", "https://storage.googleapis.com/"):
            self.assertIn(pin, source)


if __name__ == "__main__":
    unittest.main()

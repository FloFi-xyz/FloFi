"""Acceptance and negative safety cases for owner-controlled governance."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from governance_lite import (STAGING_SYNC, CIRCLECI, CONTRACTS, DEPENDENCY_POLICY, GOVERNANCE, SBOM_SCRIPT, SECRET_LITERALS, SECRET_PATTERNS, SECRET_SCAN_FILES,
                             control_errors, release_age_errors, secret_errors, secret_scan_control_errors, validate)

ROOT = Path(__file__).resolve().parents[1]


def safety_files():
    paths = [STAGING_SYNC, GOVERNANCE, CONTRACTS, "scripts/guarded-release-browser.mjs", "scripts/governance_lite.py", "scripts/test_governance_lite.py",
             "scripts/bootstrap-ci.py", "AGENTS.md", "CLAUDE.md", "docs/SCOPE_GUARD.md", "package.json",
             "pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", DEPENDENCY_POLICY, SBOM_SCRIPT,
             "scripts/dependency_security.py", "scripts/sbom_verify.py", "scripts/function_traces.py",
             "scripts/client_artifact_scan.py", "scripts/ci-build-sentinels.sh", "LICENSES/Apache-2.0.txt", "LICENSES/AGPL-3.0-only.txt",
             CIRCLECI, *SECRET_SCAN_FILES]
    return {path: (ROOT / path).read_text() for path in paths}


class GovernanceLite(unittest.TestCase):
    def setUp(self):
        self.files = safety_files()

    def assert_passes(self, files=None, branch="codex/future-product"):
        self.assertEqual(validate(files or self.files, branch), [])

    def test_circleci_credential_scan_cannot_be_removed_or_ignored(self):
        self.assertEqual(secret_scan_control_errors(self.files), [])
        command = 'python3 scripts/secret_scan.py --range "$base" HEAD'
        for replacement in ("echo skipped", command + " || true", "exit 0\n            " + command,
                            "if false; then\n            " + command + "\n            fi"):
            altered = self.files | {CIRCLECI: self.files[CIRCLECI].replace(command, replacement)}
            self.assertTrue(secret_scan_control_errors(altered))
        loose = self.files["scripts/gitleaks.toml"].replace("useDefault = true", "useDefault = false")
        self.assertTrue(secret_scan_control_errors(self.files | {"scripts/gitleaks.toml": loose}))

    def test_a_normal_product_changes_without_path_manifest(self):
        for path in ("packages/reference-compiler/src/ir.ts", "apps/reference-dapp/src/server/service.ts",
                     "apps/reference-dapp/src/components/product.tsx"):
            self.files[path] = "export const changed = true;\n"
        self.assert_passes()

    def test_b_new_adapter_file_without_amendment(self):
        self.files["packages/action-registry/src/new-adapter.ts"] = "export const adapter = {};\n"
        self.assert_passes()

    def test_c_test_assertion_without_byte_update(self):
        path = "packages/reference-compiler/test/supply.test.ts"
        self.files[path] = "expect(amount).toEqual('100');\n"
        self.assert_passes()
        self.files[path] = "expect(amount).toEqual('101');\n"
        self.assert_passes()

    def test_d_single_shallow_commit_with_no_old_history_or_network(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            for path, body in self.files.items():
                target = root / path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(body)
            def git(*args):
                return subprocess.check_output(["git", "-C", scratch, *args], text=True, stderr=subprocess.DEVNULL)
            git("init", "-b", "codex/offline-product")
            git("add", ".")
            git("-c", "user.name=Governance test", "-c", "user.email=test@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "-m", "Single current snapshot")
            (root / ".git/shallow").write_text(git("rev-parse", "HEAD"))
            self.assertEqual(git("rev-list", "--count", "HEAD").strip(), "1")
            env = {**os.environ, "GOVERNANCE_BRANCH": "codex/offline-product", "GOVERNANCE_EVENT": "local"}
            result = subprocess.run([sys.executable, "scripts/governance_lite.py"], cwd=root,
                                    env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            git("diff", "--check")
            git("show", "--format=", "--check", "HEAD")
            # The same entrypoint rejects a newly introduced secret and redacts it.
            value = "0x" + "913ad742e805bc6f" * 4
            (root / "new-product.ts").write_text("const privateKey = '" + value + "';\n")
            rejected = subprocess.run([sys.executable, "scripts/governance_lite.py"], cwd=root,
                                      env=env, capture_output=True, text=True)
            self.assertEqual(rejected.returncode, 1)
            self.assertIn("possible credential assignment", rejected.stderr)
            self.assertNotIn(value, rejected.stderr)

    def test_e_secret_families_fail_without_exposing_value(self):
        values = [
            "privateKey = '" + "0x" + "913ad742e805bc6f" * 4 + "'",
            "api_key = '" + "zQ7mP9vX2tK5nL8" * 2 + "'",
            "-----BEGIN " + "RSA PRIVATE KEY-----",
            "gh" + "p_" + "aB4cD7eF9" * 4,
            "AK" + "IA" + "9AB3CD5EF7GH2JK4",
            "xo" + "xb-" + "9876543210-abcd",
            "s" + "k-" + "aB4cD7eF9" * 3,
            "seed_phrase = '" + " ".join(["word" + letter for letter in "abcdefghijkl"]) + "'",
        ]
        for value in values:
            with self.subTest(value_index=values.index(value)):
                self.files["new-product.ts"] = value
                errors = validate(self.files, "codex/product")
                self.assertTrue(any("possible" in error for error in errors))
                self.assertFalse(any(value in error for error in errors))

    def test_files_skipped_by_literal_text_could_never_match_their_pattern(self):
        # Every pattern names the texts its matches must contain; the samples cover each family, in other letter cases where the pattern ignores case.
        self.assertEqual(set(SECRET_LITERALS), set(SECRET_PATTERNS))
        self.assertFalse([text for family, texts in SECRET_LITERALS.items() if SECRET_PATTERNS[family].startswith("(?i") for text in texts if "i" in text])
        samples = {
            "credential assignment": ["PRIVATE_KEY = '" + "zQ7mP9vX2tK5nL8" * 2 + "'", "\u017fecret: '" + "aB4cD7eF9" * 3 + "'"],
            "private key PEM": ["-----BEGIN " + "PRIVATE KEY-----", "-----BEGIN " + "EC PRIVATE KEY-----"],
            "GitHub token": ["gh" + kind + "_" + "aB4cD7eF9" * 4 for kind in "pousr"], "AWS access key": ["AK" + "IA" + "9AB3CD5EF7GH2JK4"],
            "Slack token": ["xo" + "xp-" + "9876543210-abcd"], "API token": ["s" + "k-" + "aB4cD7eF9" * 3],
            "seed phrase": [name + " = '" + " ".join("word" + letter for letter in "abcdefghijkl") + "'" for name in ("Mnemonic", "SEED-PHRASE", "mnemon\u0131c", "MNEMON\u0130C")],
            "Anthropic API key": ["sk" + "-ant-admin01-" + "Q" * 24], "Stripe secret key": [kind + "k" + "_live_" + "Q" * 24 for kind in "sr"],
            "Mercado Pago access token": [kind + "-1234567890123456-123456-" + "a" * 32 + "-1234567890" for kind in ("APP" + "_USR", "TE" + "ST")],
            "Resend API key": ["re" + "_Abcdefgh12_" + "Q" * 24], "Telegram bot token": ["123456789" + ":AA" + "Q" * 33],
            "Google API key": ["AI" + "za" + "Q" * 35],
            "database URL with password": ["postgres" + kind + "://app:" + "Q" * 20 + "@ep-x.neon.tech/db" for kind in ("", "ql")],
            "keyed RPC URL": [host + "Q" * 32 for host in ("alchemy" + ".com/v2/", "infura" + ".io/v3/", "quiknode" + ".pro/", "helius-rpc" + ".com/?api-key=",
                                                          "helius-rpc" + ".com?api-key=")]}
        self.assertEqual(set(samples), set(SECRET_PATTERNS))
        for family, values in samples.items():
            for index, value in enumerate(values):
                with self.subTest(family=family, index=index):
                    self.assertRegex(value, SECRET_PATTERNS[family])
                    self.assertTrue(any(error.endswith("possible " + family) for error in secret_errors("src/config.ts", value)))

    def test_documented_placeholders_and_generated_fixtures_pass(self):
        for value in ("YOUR_API_KEY_HERE", "REPLACE_ME_WITH_A_KEY", "EXAMPLE_NOT_A_CREDENTIAL", "<private-key>"):
            self.assertEqual(secret_errors(".env.example", "api_key = '" + value + "'"), [])
        self.files["packages/example/test/fixture.ts"] = "const privateKey = generateDisposableTestKey();\n"
        self.assert_passes()

    def test_f_deleted_or_commented_safety_command_fails(self):
        for command in ("python3 scripts/governance_lite.py",
                        "python3 -m unittest discover -s scripts -p 'test_governance_lite.py'"):
            for replacement in ("", "# " + command, "echo '" + command + "'", command + " || true"):
                files = dict(self.files)
                files[GOVERNANCE] = files[GOVERNANCE].replace(command, replacement)
                self.assertTrue(control_errors(files))

    def test_f_skipped_or_ignored_safety_step_fails(self):
        for condition in ("if: false", "if: failure()", "continue-on-error: true"):
            files = dict(self.files)
            files[GOVERNANCE] = files[GOVERNANCE].replace(
                "      - name: Governance-lite self-tests and safety check\n",
                "      - name: Governance-lite self-tests and safety check\n        " + condition + "\n")
            self.assertTrue(control_errors(files))
        files[GOVERNANCE] = self.files[GOVERNANCE].replace("set -euo pipefail", "set +e")
        self.assertTrue(control_errors(files))
        for bypass in ("exit 0", "set +e"):
            files[GOVERNANCE] = self.files[GOVERNANCE].replace(
                "          python3 scripts/governance_lite.py", "          " + bypass + "\n          python3 scripts/governance_lite.py")
            self.assertTrue(control_errors(files))

    def test_f_required_file_removal_fails(self):
        for path in (GOVERNANCE, CONTRACTS, "scripts/governance_lite.py", "scripts/test_governance_lite.py",
                     "AGENTS.md", "CLAUDE.md", "docs/SCOPE_GUARD.md"):
            files = dict(self.files)
            del files[path]
            self.assertTrue(control_errors(files), path)

    def test_g_future_build012b_ir_adapter_dapp_and_tests(self):
        for path in ("packages/workflow-contracts/src/borrow-ir.ts", "packages/action-registry/src/aave-borrow.ts",
                     "apps/reference-dapp/src/server/borrow-service.ts", "apps/reference-dapp/src/state/borrow-store.tsx",
                     "apps/reference-dapp/e2e/borrow.spec.ts", "packages/reference-executor/test/borrow.test.ts"):
            self.files[path] = "// Legitimate product change subject to tests and owner review.\n"
        self.assert_passes(branch="codex/build-012b")

    def test_local_main_and_detached_branch_fail_but_post_merge_ci_passes(self):
        for branch in ("main", "master", "", "HEAD"):
            self.assertTrue(validate(self.files, branch))
        self.assertTrue(validate(self.files, "main", "pull_request"))
        self.assertEqual(validate(self.files, "main", "push"), [])

    def test_auto_merge_commands_fail(self):
        for command in (" ".join(("gh", "pr", "merge", "42")),
                        "enablePullRequestAuto" + "Merge", "curl /repos/example/pulls/42/" + "merge"):
            files = dict(self.files)
            files["scripts/merge.sh"] = command
            self.assertTrue(any("automated merge" in e for e in control_errors(files)))

    def test_provider_credential_formats_are_secrets_and_test_hosts_are_not(self):
        # BUILD-FLOFI-SECURITY-HARDENING-001: assembled at run time so this file holds no credential-shaped literal.
        samples = {"Anthropic API key": "sk" + "-ant-api03-" + "Q" * 40, "Stripe secret key": "sk" + "_live_" + "Q" * 24,
                   "Mercado Pago access token": "APP" + "_USR-1234567890123456-123456-" + "a" * 32 + "-1234567890",
                   "Resend API key": "re" + "_Abcdefgh12_" + "Q" * 24, "Telegram bot token": "123456789" + ":AA" + "Q" * 33,
                   "Google API key": "AI" + "za" + "Q" * 35, "database URL with password": "postgres" + "://app:" + "Q" * 20 + "@ep-x.neon.tech/db",
                   "keyed RPC URL": "https://base-mainnet.g.alchemy" + ".com/v2/" + "Q" * 32}
        for family, value in samples.items():
            with self.subTest(family=family):
                self.assertTrue(any(family in error for error in secret_errors("src/config.ts", f'const v = "{value}";')))
        for host in ("127.0.0.1:5432", "localhost", "db.internal.example:5432", "ci.test", "x.invalid"):
            with self.subTest(host=host):
                self.assertEqual(secret_errors("x.test.ts", "postgres" + f"://flofi:{'Q' * 20}@{host}/flofi"), [])

    def test_ci_dependency_test_browser_and_evidence_gates_remain(self):
        for command in ("pnpm typecheck", "pnpm lint", "pnpm build", "pnpm schemas:check", "python3 scripts/agent_guard.py check",
                        'pnpm test --reporter=default --reporter=json --outputFile="$RUNNER_TEMP/flofi-agent-unit.json"',
                        'python3 scripts/agent_guard.py verify-results "$RUNNER_TEMP/flofi-agent-unit.json"',
                        "pnpm install --frozen-lockfile --ignore-scripts", "pnpm audit --prod --audit-level low",
                        "python3 scripts/dependency_security.py verify", "bash scripts/ci-sbom.sh",
                        "python3 scripts/function_traces.py apps/reference-dapp",
                        # BUILD-FLOFI-SECURITY-HARDENING-001: the client artifact credential gate.
                        "python3 scripts/client_artifact_scan.py apps/reference-dapp", "source scripts/ci-build-sentinels.sh",
                        "node scripts/guarded-release-browser.mjs critical",
                        "node scripts/guarded-release-browser.mjs extended",
                        "node scripts/guarded-release-browser.mjs composition"):
            files = dict(self.files)
            files[CONTRACTS] = files[CONTRACTS].replace("          " + command + "\n", "")
            self.assertTrue(control_errors(files), command)
        contracts = self.files[CONTRACTS]
        for marker in ("verifyTranscriptDocument", "verifyLiquidityTranscript", "verifyCompositionTranscript"):
            self.assertIn(marker, contracts)
        for marker in ("pnpm sbom --sbom-format cyclonedx", "--lockfile-only", "python3 scripts/sbom_verify.py"):
            self.assertIn(marker, self.files[SBOM_SCRIPT])
        browser = self.files["scripts/guarded-release-browser.mjs"]
        for marker in ("'playwright', 'test'", "release-provenance.spec.ts", "release-fork-provenance.spec.ts",
                       "release-composition-provenance.spec.ts", "release-financial-provenance.spec.ts",
                       "cow-recovery.spec.ts", "simulate-review-acceptance.spec.ts",
                       "execute-product-workspace.spec.ts", "if (result.status !== 0) process.exit"):
            self.assertIn(marker, browser)

    def test_staging_write_permission_is_bound_to_exact_file_and_path(self):
        workflow = self.files[STAGING_SYNC]
        self.assertIn("contents: write", workflow)
        self.assertIn("base=staging", workflow)
        self.assertTrue(control_errors(self.files | {STAGING_SYNC: workflow.replace("base=staging", "base=main")}))
        self.assertTrue(control_errors(self.files | {".github/workflows/copy.yml": workflow}))

    def test_privileged_workflows_fail(self):
        for before, after in (("contents: read", "contents: write"),
                              ("  pull_request:", "  pull_request" + "_target:"),
                              ("${{ github.token }}", "${{ secrets." + "WALLET_KEY }}")):
            files = dict(self.files)
            files[GOVERNANCE] = files[GOVERNANCE].replace(before, after)
            self.assertTrue(control_errors(files))

    def test_disabled_package_test_or_dependency_controls_fail(self):
        manifest = json.loads(self.files["package.json"])
        for command in ("echo green", "vitest run || true", "vitest run --passWithNoTests"):
            manifest["scripts"]["test"] = command
            files = dict(self.files)
            files["package.json"] = json.dumps(manifest)
            self.assertTrue(control_errors(files))
        for path, line in ((".npmrc", "ignore-scripts=true"), (".npmrc", "registry=https://registry.npmjs.org/"),
                           ("pnpm-workspace.yaml", "strictPeerDependencies: true"), ("pnpm-workspace.yaml", "minimumReleaseAge: 0")):
            files = dict(self.files)
            files[path] = files[path].replace(line, "")
            self.assertTrue(control_errors(files), line)

    def test_license_copy_mismatch_fails(self):
        self.files["packages/example/package.json"] = json.dumps({"license": "Apache-2.0"})
        self.files["packages/example/LICENSE"] = self.files["LICENSES/Apache-2.0.txt"]
        self.assert_passes()
        self.files["packages/example/LICENSE"] = "Wrong license\n"
        self.assertTrue(control_errors(self.files))

    def test_checkout_fetches_only_current_revision_and_immediate_parents(self):
        body = self.files[GOVERNANCE]
        fetches = [line.strip() for line in body.splitlines() if " fetch " in line]
        self.assertEqual(len(fetches), 1)
        self.assertTrue(fetches[0].endswith('fetch --depth=2 origin "$REVISION"'))
        self.assertNotIn("SCOPE_BASE", body)

    def test_no_release_age_gate_or_waiver_mechanism(self):
        self.assertEqual(release_age_errors(self.files), [])
        workspace = self.files["pnpm-workspace.yaml"]
        self.assertEqual(workspace.splitlines().count("minimumReleaseAge: 0"), 1)
        for label, body in (("restored seven days", workspace.replace("minimumReleaseAge: 0", "minimumReleaseAge: 10080")),
                            ("shorter gate", workspace.replace("minimumReleaseAge: 0", "minimumReleaseAge: 60")),
                            ("pnpm's hidden 1440-minute default", workspace.replace("minimumReleaseAge: 0\n", "")),
                            ("waiver list", workspace + "minimumReleaseAgeExclude:\n  - left-pad@1.3.0\n")):
            with self.subTest(change=label):
                files = {**self.files, "pnpm-workspace.yaml": body}
                self.assertTrue(control_errors(files))
        self.assertFalse((ROOT / "docs/security/COLOSSEUM-DEPENDENCY-AGE-WAIVER.json").exists())

    def test_dependency_policy_cannot_weaken_itself(self):
        policy = json.loads(self.files[DEPENDENCY_POLICY])
        for label, mutate in (("release age", lambda p: p["release_age"].update(minimum_minutes=10080)),
                              ("advisories", lambda p: p["vulnerabilities"].update(block_at_or_above="critical")),
                              ("signatures", lambda p: p["registry_signatures"].update(required=False)),
                              ("exception for a vulnerability", lambda p: p["exceptions"][0].update(resolves=["vulnerability"])),
                              ("GPL allowed", lambda p: p["licenses"]["allowed"].append("GPL-3.0-only"))):
            with self.subTest(weakening=label):
                weakened = json.loads(json.dumps(policy))
                mutate(weakened)
                self.assertTrue(control_errors({**self.files, DEPENDENCY_POLICY: json.dumps(weakened)}))
        files = dict(self.files)
        del files[DEPENDENCY_POLICY]
        self.assertTrue(control_errors(files))

    def test_shared_sbom_gate_cannot_be_disabled(self):
        script = self.files[SBOM_SCRIPT]
        for label, body in (("validator removed", script.replace("python3 scripts/sbom_verify.py", "echo")),
                            ("failure ignored", script.replace('"$RUNNER_TEMP/flofi-dependency-evidence.json"',
                                                               '"$RUNNER_TEMP/flofi-dependency-evidence.json" || true')),
                            ("fail fast off", script.replace("set -euo pipefail", "set +e")),
                            ("early exit", script.replace("pnpm sbom", "exit 0\npnpm sbom"))):
            with self.subTest(bypass=label):
                self.assertTrue(control_errors({**self.files, SBOM_SCRIPT: body}))

    def test_workspace_advisory_ignores_and_build_allowances_fail(self):
        for addition in ("auditConfig:\n  ignoreGhsas:\n    - GHSA-aaaa-bbbb-cccc\n", "onlyBuiltDependencies:\n  - esbuild\n",
                         "dangerouslyAllowAllBuilds: true\n", "registry: https://mirror.example/\n"):
            with self.subTest(addition=addition.split(":")[0]):
                self.assertTrue(control_errors({**self.files, "pnpm-workspace.yaml": self.files["pnpm-workspace.yaml"] + addition}))

if __name__ == "__main__":
    unittest.main()

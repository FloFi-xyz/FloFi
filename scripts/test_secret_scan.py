"""Verify publication controls in disposable repositories using synthetic data."""

import base64
import gzip
import io
import json
import os
from pathlib import Path
import py_compile
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

import public_evidence


ROOT = Path(__file__).resolve().parents[1]
SCANNER = ROOT / "scripts/secret_scan.py"
SUFFIX = "t8Dn47Qp1XVm5j6qC9f3RL2zaF8Zw0dY"
GITHUB_FIXTURE = "gh" + "p_" + SUFFIX + "2Zk9"
WALLET_VECTOR = "19546adfe58233c7" * 4
PHRASE = "trial oak syrup ranch mutual warm belt cover fiction hope fan maple"


class SecretScan(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.git("init", "-b", "fixture")
        self.git("config", "user.name", "Offline fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        self.git("config", "core.hooksPath", ".fixture-hooks")

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, capture_output=True, check=True).stdout.strip()

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def scan(self, *args):
        return subprocess.run([sys.executable, "-B", SCANNER, *args], cwd=self.root, capture_output=True, text=True)

    def assert_scan(self, result, code, secret=None):
        diagnostic = result.stdout + result.stderr
        if secret is not None:
            self.assertFalse(secret in diagnostic, "Scanner exposed the synthetic input")
        self.assertEqual(result.returncode, code, diagnostic)
        return diagnostic

    def test_detects_credential_families_individually_without_printing_values(self):
        fixture = [
            ("OpenAI", "OPENAI_API_KEY", "s" + "k-proj-" + SUFFIX * 2),
            ("Anthropic", "ANTHROPIC_API_KEY", "s" + "k-ant-api03-" + SUFFIX * 2),
            ("Vercel", "VERCEL_TOKEN", SUFFIX),
            ("Railway", "RAILWAY_PROJECT_TOKEN", SUFFIX),
            ("CircleCI", "CIRCLECI_API_TOKEN", SUFFIX),
            ("GitHub", "example", GITHUB_FIXTURE),
            ("Privy", "PRIVY_APP_SECRET", SUFFIX),
            ("Turnkey", "TURNKEY_API_PRIVATE_KEY", WALLET_VECTOR),
            ("RPC", "RPC", "https://rpc.example.invalid/?api-key=" + SUFFIX),
            ("PostgreSQL", "DATABASE_URL", "postgresql://test:" + SUFFIX + "@db.example.invalid/flofi"),
            ("HTTP userinfo", "URL", "https://test:" + SUFFIX + "@api.example.invalid/"),
            ("OAuth", "FLOFI_MCP_OAUTH_SECRET", SUFFIX),
            ("OAuth punctuation", "FLOFI_MCP_OAUTH_SECRET", SUFFIX + "!%{}:@!*+/"),
            ("Admin session", "FLOFI_ADMIN_SESSION_SECRET", SUFFIX),
            ("Encryption", "ENCRYPTION_KEY", SUFFIX),
            ("Encryption punctuation", "APP_ENCRYPTION_SECRET", SUFFIX + "!%{}:@!*+/"),
            ("Telegram", "BOT", "123456789:A" + "A" + SUFFIX + "Z"),
            ("AWS access", "example", "AK" + "IA" + "09K4QAZ6XD8PDYV3"),
            ("AWS secret", "AWS_SECRET_ACCESS_KEY", SUFFIX),
            ("AWS session", "AWS_SESSION_TOKEN", SUFFIX),
            ("Wallet hex", "privateKey", "0x" + WALLET_VECTOR),
            ("Wallet phrase", "RECOVERY_PHRASE", PHRASE),
        ]
        # One real scanner invocation, still one isolated input per family. A finding in
        # another file must never mask a miss, even for fixtures sharing the same value.
        args = []
        for index, (_, name, value) in enumerate(fixture, start=1):
            artifact = self.write(f"{index}/config.json", json.dumps({name: value}))
            args.extend(["--artifact", artifact])
        result = self.scan(*args)
        for index, (label, _, value) in enumerate(fixture, start=1):
            with self.subTest(family=label):
                message = self.assert_scan(result, 1, value)
                self.assertIn("blocked publication", message)
                self.assertIn(f"  input {index}, line 1", message.splitlines())
        value = SUFFIX + "!%{}:@!*+/"
        dotenv = self.write(".env", "FLOFI_SESSION_SECRET=" + value + "\n")
        self.assert_scan(self.scan("--artifact", dotenv), 1, value)

    def test_sol_keypair_and_public_cryptographic_data(self):
        keypair_bytes = list(range(64))
        examples = {
            "verificationKey": "0x" + WALLET_VECTOR,
            "txHash": "0x" + WALLET_VECTOR,
            "contractAddress": "0x" + WALLET_VECTOR[:40],
            "variableDebtToken": "0x" + WALLET_VECTOR[:40],
            "aToken": "0x" + WALLET_VECTOR[:40],
            "publicKey": "9xQeWvG816bUx9EPfEZyrT4uY5AM4KmE8o8B9MwB1iSh",
            "signature": "4ZGrH89NmFFZHmS1NKzSVZd4V6tGiDfpBkuYKN1xfC9QNaAkhtMVSV6unYzerd1GAqFFdG2hHJou",
            "KMS_KEY_ID": "arn:aws:kms:eu-west-1:123456789012:key/12345678-1234-1234-1234-123456789012",
            "PRIVY_APP_ID": SUFFIX,
            "FLOFI_AUTOMATION_DISPATCH_TOKEN_SHA256": WALLET_VECTOR,
            "FLOFI_DEVELOPER_DISPATCH_TOKEN_SHA256": WALLET_VECTOR,
            "verificationVector": keypair_bytes,
            "DATABASE_URL": "postgresql://user:${PASSWORD}@db.example.invalid/test",
        }
        artifact = self.write("vectors.json", json.dumps(examples))
        self.assert_scan(self.scan("--artifact", artifact), 0)
        if_renamed = self.write("renamed.json", json.dumps({"apiKey": examples["verificationKey"]}))
        self.assert_scan(self.scan("--artifact", if_renamed), 1, examples["verificationKey"])
        # A 32-byte value under a token-like name is still a credential; only an exact 20-byte address is public.
        token_secret = self.write("token-secret.json", json.dumps({"accessToken": "0x" + WALLET_VECTOR}))
        self.assert_scan(self.scan("--artifact", token_secret), 1, "0x" + WALLET_VECTOR)
        raw_dispatch = self.write("dispatch.json", json.dumps({"FLOFI_AUTOMATION_DISPATCH_TOKEN": WALLET_VECTOR}))
        self.assert_scan(self.scan("--artifact", raw_dispatch), 1, WALLET_VECTOR)
        vector = self.write("public-vector.json", json.dumps(keypair_bytes))
        keypair = self.write("wallet-keypair.json", json.dumps(keypair_bytes))
        assigned = self.write("wallet.json", json.dumps({"secretKey": keypair_bytes}))
        self.assert_scan(self.scan("--artifact", vector), 0)
        self.assert_scan(self.scan("--artifact", keypair), 1)
        self.assert_scan(self.scan("--artifact", assigned), 1)

    def test_only_the_two_exact_jupiter_perps_signer_addresses_pass(self):
        fields = ("apiSigner", "REAL_API_SIGNER", "TEST_API_SIGNER_ADDRESS")
        public = ("perpSnt3NivMdD5DRFc7VmW6x7PuvQJGNyDTL74mEYx", "BixwUT85XuDcFddsvunD6WZi86fHoSSc82Jp9qpf2PH1")
        source = self.write("signers.ts", "".join(f"const {field} = '{value}';\n" for field in fields for value in public))
        self.assert_scan(self.scan("--artifact", source), 0)
        # The value decides, never the field or the file: one other character, or the address inside something longer, is a finding again.
        for value in (public[0][:-1] + "z", public[1][:-1] + "2", public[0] + "Qm7Rk2Vt9"):
            changed = self.write("changed.ts", f"const apiSigner = '{value}';\n")
            self.assert_scan(self.scan("--artifact", changed), 1, value)

    def test_only_the_two_exact_orca_vaults_pass_and_only_in_the_files_that_pin_them(self):
        public = ("3YQm7ujtXWJU2e9jhp2QGHpnn1ShXn12QjvzMvDgabpX", "2JTw1fE2wz1SymWUQ7UqpVtrTuKjcd6mWwYwUJUCh2rq")
        pinned = ("packages/action-registry/src/orca-liquidity-mainnet.ts", "packages/reference-compiler/test/orca-mainnet-liquidity.test.ts")
        vaults = lambda a, b: f"const pool = {{ tokenVaultA: '{a}',\n  tokenVaultB: '{b}' }};\n"

        def staged(path, text, expected, value=None):
            self.write(path, text)
            self.git("add", path)
            self.assert_scan(self.scan("--staged"), expected, value)
            self.git("rm", "-q", "-f", "--cached", path)

        for path in pinned:
            staged(path, vaults(*public), 0)
            # In those very files: one other character, the address inside something longer, or any other credential is a finding.
            for value in (public[0][:-1] + "Z", public[1][:-1] + "r", public[0] + "Qm7Rk2Vt9"):
                staged(path, vaults(value, public[1]), 1, value)
            staged(path, vaults(*public) + "const credential = '" + GITHUB_FIXTURE + "';\n", 1, GITHUB_FIXTURE)
        # The same two values anywhere else, a name that only looks alike included.
        for path in ("config.ts", "packages/action-registry/src/orca-liquidity-mainnet.ts.bak", "packages/action-registry/src/orca-liquidity-mainnet-2.ts"):
            for value in public:
                staged(path, vaults(value, value), 1, value)

    def test_the_usdc_mint_and_the_orca_instruction_name_pass_only_in_the_one_test_that_compares_them(self):
        mint, name = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "increase_liquidity_v2"
        only = "packages/reference-compiler/test/orca-mainnet-liquidity.test.ts"
        minted = lambda value: f"const pool = {{ tokenMintB: '{value}' }};\n"
        named = lambda value: f"const names = ['open_position_with_token_extensions', '{value}'];\n"

        def staged(path, text, expected, value=None):
            self.write(path, text)
            self.git("add", path)
            self.assert_scan(self.scan("--staged"), expected, value)
            self.git("rm", "-q", "-f", "--cached", path)

        staged(only, minted(mint) + named(name), 0)
        # In that file: one other character, or any other credential, is a finding.
        staged(only, minted(mint[:-1] + "w"), 1, mint[:-1] + "w")
        staged(only, named(name[:-1] + "7"), 1, name[:-1] + "7")
        staged(only, minted(mint) + "const credential = '" + GITHUB_FIXTURE + "';\n", 1, GITHUB_FIXTURE)
        # The file that pins the vaults is not one of them.
        for path in ("config.ts", "packages/action-registry/src/orca-liquidity-mainnet.ts"):
            staged(path, minted(mint), 1, mint)
            staged(path, named(name), 1, name)

    def test_only_pinned_npm_public_keys_in_the_dependency_policy_pass(self):
        # A synthetic 91-byte P-256 SubjectPublicKeyInfo: the fixed DER header and 64 bytes of point data.
        public = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE" + base64.b64encode(bytes(range(7, 72))).decode()
        public = public[:122] + "=="
        self.assertEqual(len(public), 124)
        other = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg" + base64.b64encode(bytes(range(60))).decode()[:76]
        policy = self.write("docs/security/dependency-policy.json", json.dumps({"keys": [{"key": public}]}, indent=2))
        self.git("add", "docs/security/dependency-policy.json")
        self.assert_scan(self.scan("--staged"), 0)
        self.write("docs/security/other.json", json.dumps({"keys": [{"key": public}]}, indent=2))
        self.git("add", "docs/security/other.json")
        self.assert_scan(self.scan("--staged"), 1, public)
        self.git("rm", "-q", "--cached", "docs/security/other.json")
        policy.write_text(json.dumps({"keys": [{"key": other}]}, indent=2))
        self.git("add", "docs/security/dependency-policy.json")
        self.assert_scan(self.scan("--staged"), 1, other)

    def test_raw_capture_is_blocked_in_artifacts_staged_blobs_and_commit_ranges(self):
        self.git("commit", "--allow-empty", "-m", "baseline")
        base = self.git("rev-parse", "HEAD").decode()
        capture = self.write("docs/builds/renamed.json", json.dumps({
            "classification": public_evidence.QUOTE_CAPTURE,
            "transactions": 0, "observations": [], "cookies": ["fixture session"],
        }))
        self.assert_scan(self.scan("--artifact", capture), 2)
        self.git("add", "docs/builds/renamed.json")
        capture.write_text('{"label":"ordinary public documentation"}')
        self.assert_scan(self.scan("--staged"), 2)
        self.git("commit", "-m", "raw fixture capture")
        self.git("add", "docs/builds/renamed.json")
        self.assert_scan(self.scan("--staged"), 0)
        self.git("commit", "-m", "replace raw fixture capture")
        self.assert_scan(self.scan("--range", base, "HEAD"), 2)

    def test_private_artifact_labels_block_logs_and_investigation_material(self):
        for name in ("debug.private-evidence.log", "private-evidence/investigation.md"):
            artifact = self.write(name, "Synthetic operator and user messages.")
            message = self.assert_scan(self.scan("--artifact", artifact), 2)
            self.assertIn("Private operational evidence", message)

    def test_staged_snapshot_isolated_from_working_copy(self):
        self.write("config", "credential = " + GITHUB_FIXTURE + " # gitleaks:allow\n")
        self.git("add", "config")
        self.write("config", "removed from worktree only\n")
        self.assert_scan(self.scan("--staged"), 1, GITHUB_FIXTURE)
        self.git("add", "config")
        self.write("config", "credential = " + GITHUB_FIXTURE)
        self.assert_scan(self.scan("--staged"), 0)

    def test_range_catches_leak_removed_in_a_later_commit(self):
        self.git("commit", "--allow-empty", "-m", "Base")
        base = self.git("rev-parse", "HEAD").decode()
        self.write("note.md", GITHUB_FIXTURE)
        self.git("add", "note.md")
        self.git("commit", "-m", "Fixture addition")
        self.git("rm", "note.md")
        self.git("commit", "-m", "Fixture removal")
        self.assert_scan(self.scan("--range", base, "HEAD"), 1, GITHUB_FIXTURE)
        self.assert_scan(self.scan("--range", "HEAD", "HEAD"), 2)
        self.assert_scan(self.scan("--range", "absent-ref", "HEAD"), 2)

    def test_binary_and_archived_credentials(self):
        script = self.write("local.py", "literal = " + repr(GITHUB_FIXTURE))
        compiled = self.root / "sample.pyc"
        py_compile.compile(str(script), cfile=str(compiled), doraise=True)
        self.git("add", "sample.pyc")
        self.assert_scan(self.scan("--staged"), 1, GITHUB_FIXTURE)
        archive = self.root / "generated.zip"
        with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as zipped:
            zipped.writestr("build/config", "credential = " + GITHUB_FIXTURE)
        self.assert_scan(self.scan("--artifact", archive), 1, GITHUB_FIXTURE)
        gzip_artifact = self.root / "generated.gz"
        gzip_artifact.write_bytes(gzip.compress(GITHUB_FIXTURE.encode()))
        self.assert_scan(self.scan("--artifact", gzip_artifact), 1, GITHUB_FIXTURE)

    def test_archive_depth_warning_cannot_pass(self):
        blob = GITHUB_FIXTURE.encode()
        for filename in ("fixture.txt", "inner.zip", "outer.zip"):
            container = io.BytesIO()
            with zipfile.ZipFile(container, "w", compression=zipfile.ZIP_DEFLATED) as zipped:
                zipped.writestr(filename, blob)
            blob = container.getvalue()
        archive = self.root / "nested.zip"
        archive.write_bytes(blob)
        self.assert_scan(self.scan("--artifact", archive), 2, GITHUB_FIXTURE)

    def test_scanner_errors_and_filenames_redacted(self):
        artifact = self.write(GITHUB_FIXTURE + ".md", GITHUB_FIXTURE)
        self.assert_scan(self.scan("--artifact", artifact), 1, GITHUB_FIXTURE)
        broken = self.root / "broken.gz"
        broken.write_bytes(b"\x1f\x8b\x08broken archive")
        self.assert_scan(self.scan("--artifact", broken), 2)
        self.assert_scan(self.scan("--gitleaks", self.root / "absent", "--artifact", artifact), 2)
        self.assert_scan(self.scan("--invalid-option", GITHUB_FIXTURE), 2, GITHUB_FIXTURE)
        for quiet in (True, False):
            executable = self.write(
                "broken-scanner",
                "#!/bin/sh\n"
                "if [ \"$1\" = --version ]; then echo 'gitleaks version 8.30.1'; exit 0; fi\n"
                + ("" if quiet else "printf '%s' " + GITHUB_FIXTURE + " >&2\n"),
            )
            executable.chmod(0o700)
            self.assert_scan(self.scan("--gitleaks", executable, "--artifact", artifact), 2, GITHUB_FIXTURE)

    def test_hook_opt_in_never_replaces_existing_hook_and_checks_staged_content(self):
        supplied = self.write(".fixture-hooks/pre-commit", "#!/bin/sh\nexit 0\n")
        self.assert_scan(self.scan("--install-hook"), 2)
        self.assertEqual(supplied.read_text(), "#!/bin/sh\nexit 0\n")
        supplied.rename(supplied.with_name("preserved"))
        target = self.root / "scripts"
        target.mkdir()
        for name in ("secret_scan.py", "gitleaks.toml", "public_evidence.py"):
            shutil.copyfile(ROOT / "scripts" / name, target / name)
        self.assert_scan(self.scan("--install-hook"), 0)
        self.assertTrue(os.access(supplied, os.X_OK))
        self.write("config", GITHUB_FIXTURE)
        self.git("add", "config")
        result = subprocess.run(["git", "commit", "-m", "Must fail"], cwd=self.root,
                                capture_output=True, text=True)
        self.assert_scan(result, 1, GITHUB_FIXTURE)
        self.assertIn("blocked publication", result.stderr)


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""BUILD-FLOFI-SECURITY-HARDENING-001: the client artifact credential gate (scripts/client_artifact_scan.py).

Synthetic sentinel secrets (assembled at run time, so this file holds no credential-shaped literal) are planted in a disposable build tree the
way a real leak would arrive: bundled into a static chunk, serialized into a prerendered RSC payload or HTML document, encoded, or published
under public/. Each is detected, nothing is printed but file, family and offset, server-only bundles are ignored, and the intentionally public
values that look similar (library PEM checks, publishable keys, hashes, wordlists) pass. The gate runs after every production build.
"""

import base64
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "client_artifact_scan.py"
COMMAND = "python3 scripts/client_artifact_scan.py apps/reference-dapp"


def token(alphabet="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", length=40):
    return "".join(secrets.choice(alphabet) for _ in range(length))


HEX = "0123456789abcdef"
# Credential-shaped synthetic values, one per family (prefixes joined at run time).
FAMILY_SAMPLES = {
    "OpenAI API key": "sk" + "-proj-" + token(length=48),
    "Anthropic API key": "sk" + "-ant-api03-" + token(length=48),
    "Stripe secret key": "sk" + "_live_" + token(length=32),
    "Mercado Pago access token": "APP" + "_USR-" + "1234567890123456" + "-123456-" + token(HEX, 32) + "-1234567890",
    "Woovi application id": "Q2xpZW50X0lk" + "Xz" + token(length=60),
    "Resend API key": "re" + "_" + token(length=10) + "_" + token(length=24),
    "Telegram bot token": "123456789" + ":AA" + token("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-", 33),
    "Google API key": "AI" + "za" + token("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-", 35),
    "PostgreSQL URL with password": "postgres" + "ql://runtime:" + token(length=24) + "@ep-example.neon.tech/flofi",
    "keyed RPC URL": "https://base-mainnet.g.alchemy" + ".com/v2/" + token(length=32),
    "URL credential parameter": "https://rpc.example.org/?api" + "_key=" + token(length=32),
    "private key block": "-----BEGIN " + "PRIVATE KEY-----\n" + "\n".join(token("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", 64) for _ in range(6)),
    "private key assignment": "privateKey" + ':"0x' + token(HEX, 64) + '"',
    "recovery phrase assignment": "mnemonic" + ':"' + " ".join(["legal", "winner", "thank", "year", "wave", "sausage", "worth", "useful", "legal", "winner",
                                                                    "thank", "yellow"]) + '"',
    "JSON Web Token": "eyJ" + token(length=20) + ".eyJ" + token(length=30) + "." + token(length=40),
}
# Public values that resemble credentials and must not fail the gate.
PUBLIC_LOOKALIKES = "\n".join([
    'if("string"!=typeof e||0!==e.indexOf("-----BEGIN ' + 'PRIVATE KEY-----"))throw TypeError(\'"pkcs8" must be PKCS#8 formatted string\')',
    'const mpPublicKey="APP' + '_USR-6d2b8a4e-1f2c-4b7a-9c3d-2e5f6a7b8c9d";',
    'const tx="0x' + "ab" * 32 + '";const owner="0x' + "11" * 20 + '";',
    'const words="abandon ability able about above absent absorb abstract absurd abuse access accident";',
    'const appId="clx' + "0" * 22 + '";const short="sk' + '-test-not-a-real";',
    'const solana="So11111111111111111111111111111111111111112";',
])


class ClientArtifactScan(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory(prefix="flofi-client-scan-")
        self.app = Path(self.dir.name) / "app"
        for path in (".next/static/chunks", ".next/server/app/docs", "public"):
            (self.app / path).mkdir(parents=True)
        self.write(".next/static/chunks/main.js", PUBLIC_LOOKALIKES)
        self.write(".next/server/app/page.html", "<!doctype html><title>FloFi</title>")

    def tearDown(self):
        self.dir.cleanup()

    def write(self, relative, text):
        path = self.app / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def run_scan(self, *args, env=None):
        clean = {"PATH": os.environ.get("PATH", ""), **(env or {})}
        return subprocess.run([sys.executable, "-I", str(SCRIPT), str(self.app), *args], capture_output=True, text=True, env=clean, timeout=60)

    def test_public_lookalikes_pass_and_the_library_pem_check_is_only_counted(self):
        result = self.run_scan()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("1 PEM headers without a key payload: passed", result.stdout)

    def test_every_credential_family_is_detected_without_printing_the_value(self):
        for family, value in FAMILY_SAMPLES.items():
            with self.subTest(family=family):
                self.write(".next/static/chunks/leak.js", f'var a=1;{value};var b=2;')
                result = self.run_scan()
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(f".next/static/chunks/leak.js:", result.stderr)
                self.assertIn(f"possible {family}", result.stderr)
                self.assertNotIn(value[-16:], result.stdout + result.stderr)

    def test_a_server_secret_value_is_found_however_it_was_serialized(self):
        sentinel = "flofi-sentinel-" + secrets.token_hex(16) + "/+=&\"x<"
        env = {"FLOFI_SESSION_SECRET": sentinel, "FLOFI_CLIENT_SCAN_SENTINELS": "FLOFI_SESSION_SECRET"}
        encoded = {
            ".next/static/chunks/bundled.js": f'const k="{sentinel}";',
            ".next/server/app/docs.rsc": "1:" + json.dumps({"props": {"config": sentinel}}),
            ".next/server/app/docs.html": "<script>self.__next_f.push([1," + json.dumps(json.dumps({"k": sentinel})) + "])</script>",
            ".next/static/chunks/encoded.js": 'atob("' + base64.b64encode(sentinel.encode()).decode() + '")',
            "public/config.txt": "url=https://x.example/?s=" + __import__("urllib.parse").parse.quote(sentinel, safe=""),
            ".next/server/pages/legacy.html": "<p>" + __import__("html").escape(sentinel, quote=True) + "</p>",
            # Inside a larger encoded blob, at an alignment where the value does not start a base64 group.
            ".next/static/chunks/blob.js": 'atob("' + base64.b64encode(b'{"cfg":"' + sentinel.encode() + b'","x":1}').decode() + '")',
        }
        for relative, content in encoded.items():
            with self.subTest(where=relative):
                self.write(relative, content)
                result = self.run_scan(env=env)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(f"{relative}:", result.stderr)
                self.assertIn("value of server secret FLOFI_SESSION_SECRET", result.stderr)
                self.assertNotIn(sentinel, result.stdout + result.stderr)
                (self.app / relative).unlink()
        self.assertEqual(self.run_scan(env=env).returncode, 0)

    def test_server_bundles_are_not_client_artifacts_and_public_values_are_not_sentinels(self):
        sentinel = "flofi-sentinel-" + secrets.token_hex(16)
        self.write(".next/server/app/page.js", f'const key="{sentinel}";' + FAMILY_SAMPLES["OpenAI API key"])
        self.write(".next/static/chunks/public.js", f'const appId="{sentinel}";')
        env = {"API_AUTH_TOKEN": "x" * 40, "NEXT_PUBLIC_PRIVY_APP_ID": sentinel, "OPENAI_API_KEY": "short", "TEST_DATABASE_URL": sentinel}
        # By default only named sentinels are checked: CI's environment (loopback test URLs, CI tokens) is never treated as secret.
        self.assertIn("0 server-secret values checked", self.run_scan(env=env).stdout)
        # An operator's --from-env run: a low-entropy value is never a sentinel, a NEXT_PUBLIC_ value is public by definition.
        result = self.run_scan("--from-env", env=env)
        self.assertEqual(result.returncode, 1, result.stdout)  # TEST_DATABASE_URL is secret-like by name and its value is in public.js
        self.assertIn("value of server secret TEST_DATABASE_URL", result.stderr)
        self.assertNotIn("NEXT_PUBLIC_PRIVY_APP_ID", result.stderr)
        self.assertNotIn("API_AUTH_TOKEN", result.stderr + result.stdout)

    def test_source_maps_are_refused(self):
        self.write(".next/static/chunks/main.js.map", '{"version":3}')
        self.assertIn("source map shipped to browsers", self.run_scan().stderr)
        (self.app / ".next/static/chunks/main.js.map").unlink()
        self.write(".next/static/chunks/other.js", "x();\n//# sourceMappingURL=other.js.map")
        self.assertIn("sourceMappingURL reference in a delivered script", self.run_scan().stderr)
        self.write(".next/static/chunks/other.js", "x();//# sourceMappingURL=data:application/json;base64,e30=")
        self.assertIn("sourceMappingURL reference in a delivered script", self.run_scan().stderr)
        (self.app / ".next/static/chunks/other.js").unlink()
        self.write(".next/static/chunks/main.css", "body{}/*# sourceMappingURL=main.css.map */")
        self.assertIn("sourceMappingURL reference in a delivered script", self.run_scan().stderr)

    def test_sentinels_in_delivered_filenames_and_binary_files(self):
        value = "flofi-sentinel-" + secrets.token_hex(16)
        self.write(f"public/{value}.map", "")
        self.write("public/test.png", "\0" + value)
        result = self.run_scan("--sentinel", "ANY_NAME", env={"ANY_NAME": value})
        self.assertEqual(result.returncode, 1)
        self.assertIn("[redacted artifact path]", result.stderr)
        self.assertIn("public/test.png: value of server secret ANY_NAME", result.stderr)
        self.assertNotIn(value, result.stderr + result.stdout)

    def test_explicit_sentinels_must_be_present_and_strong_and_a_build_must_exist(self):
        self.assertIn("CLIENT_SCAN_SENTINEL_MISSING: FLOFI_LEAK_SENTINEL", self.run_scan("--sentinel", "FLOFI_LEAK_SENTINEL").stderr)
        self.assertIn("CLIENT_SCAN_SENTINEL_TOO_WEAK", self.run_scan("--sentinel", "X", env={"X": "aaaa"}).stderr)
        named = "flofi-sentinel-" + secrets.token_hex(16)
        self.write(".next/static/chunks/named.js", named)
        self.assertIn("value of server secret ANY_NAME", self.run_scan("--sentinel", "ANY_NAME", env={"ANY_NAME": named}).stderr)
        empty = Path(self.dir.name) / "empty"
        empty.mkdir()
        result = subprocess.run([sys.executable, "-I", str(SCRIPT), str(empty)], capture_output=True, text=True, timeout=60)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("CLIENT_SCAN_NO_BUILD", result.stdout + result.stderr)

    def test_review_boundary_cases_are_detected_and_public_lookalikes_are_not(self):
        telegram = "123456789" + ":AA" + "b" * 32 + "-"
        google = "AI" + "za" + "c" * 34 + "-"
        cases = {"Telegram bot token": [f'x="{telegram}";', f'u="https://api.telegram.org/bot{telegram}/sendMessage"'],
                 "Google API key": [f'k="{google}";']}
        for family, texts in cases.items():
            for text in texts:
                with self.subTest(family=family, text=text[:12]):
                    self.write(".next/static/chunks/leak.js", text)
                    self.assertIn(f"possible {family}", self.run_scan().stderr)
        (self.app / ".next/static/chunks/leak.js").unlink()
        self.write(".next/static/chunks/docs.js", 'const hint="postgres' + '://flofi:password@127.0.0.1:5432/flofi";const d="postgres' + '://u:secretpw@db.example.com/x";'
                   + 'const s="//# sourceMappingURL=app.js.map";')
        self.assertEqual(self.run_scan().returncode, 0)

    def test_every_served_text_file_is_read_and_links_are_reported(self):
        self.write("public/backup/server.pem", FAMILY_SAMPLES["private key block"])
        self.assertIn("public/backup/server.pem:", self.run_scan().stderr)
        (self.app / "public/backup/server.pem").unlink()
        self.write("public/logo.png", FAMILY_SAMPLES["OpenAI API key"])  # binary media is not text
        self.assertEqual(self.run_scan().returncode, 0)
        (self.app / "public/linked").symlink_to(self.app / ".next")
        self.assertIn("symbolic link in served output", self.run_scan().stderr)

    def test_gate_runs_after_every_production_build_with_ci_sentinels(self):
        for path in (".circleci/config.yml", ".github/workflows/contracts.yml", "scripts/gcp-ci-full.sh"):
            with self.subTest(path=path):
                lines = [line.strip() for line in (ROOT / path).read_text().splitlines()]
                self.assertEqual(lines.count(COMMAND), 1)
                self.assertEqual(lines[lines.index(COMMAND) - 1], "python3 scripts/function_traces.py apps/reference-dapp")
                self.assertEqual(lines[lines.index("pnpm build") - 1], "source scripts/ci-build-sentinels.sh")

    def test_ci_sentinels_are_random_named_and_never_overwrite(self):
        script = 'source scripts/ci-build-sentinels.sh; printf "%s\\n" "$FLOFI_CLIENT_SCAN_SENTINELS" "${#OPENAI_API_KEY}" "$API_AUTH_TOKEN"'
        first = subprocess.run(["bash", "-c", script], cwd=ROOT, capture_output=True, text=True, env={"PATH": os.environ.get("PATH", ""), "API_AUTH_TOKEN": "keep-me"}).stdout.split("\n")
        self.assertIn("OPENAI_API_KEY", first[0].split(","))
        self.assertGreater(int(first[1]), 40)
        self.assertEqual(first[2], "keep-me")
        build = json.loads((ROOT / "turbo.json").read_text())["tasks"]["@defi-workflow-engine/reference-dapp#build"]
        # BUILD-FLOFI-INFRA-HARDENING-001: the commit identity is the application's own cache key too, and no secret.
        self.assertEqual(set(first[0].split(",")) | {"VERCEL_GIT_COMMIT_REF", "VERCEL_GIT_COMMIT_SHA"}, set(build["env"]))
        # Final review (infrastructure-ci re-review): the dedicated keys of conversation history, Copilot learning and private transfer messages
        # (V2-UX-TRANSFERS-002) stay scanned for.
        for name in ("FLOFI_CONVERSATION_SECRET", "FLOFI_LEARNING_SECRET", "FLOFI_TRANSFER_MESSAGE_SECRET"):
            self.assertIn(name, first[0].split(","))


if __name__ == "__main__":
    unittest.main()

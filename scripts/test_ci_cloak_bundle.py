# SPDX-License-Identifier: Apache-2.0
"""BUILD-PRIVACY-007: the Cloak bundle gate refuses a leaked non-staging build and an incomplete staging build."""
import os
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


if __name__ == "__main__":
    unittest.main()

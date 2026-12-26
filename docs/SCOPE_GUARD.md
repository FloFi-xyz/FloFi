# Scope guard — GOVERNANCE-LITE

The human owner is the repository authorization boundary. The normal flow is:
branch → code → focused tests → PR → CI → owner review → owner merge.

## Repository changes

Work on a named branch, never directly on main. Open a PR and leave merge to
the human owner; agents must not merge or enable auto-merge. Any legitimate
repository path may change as needed for the requested work. Keep changes
focused and explain meaningful risks and blockers.

No build-specific path allowlist, exact create/modify manifest, governance
amendment, historical permission baseline, reviewed source byte pin or duplicate
authorization phase is required. Owner instructions authorize implementation;
PR review and ordinary CI protect the resulting change.

## Safety remains required

- Do not expose secrets, credentials, private keys or seed phrases. Documented
  placeholders and generated non-secret test fixtures are allowed.
- Preserve lockfile integrity, the approved package manager/toolchain, the automatic
  dependency security policy (`docs/security/dependency-policy.json`), license
  obligations, peer controls and security audits. There is no release-age gate
  (DEC-0057); routine dependency changes that pass the policy need no approval.
- Preserve typecheck, lint, build, schema compatibility, unit and relevant browser
  tests. Do not delete failing tests or silently bypass security checks to get
  green CI. Explain intentional changes to safety controls in the PR.
- Preserve explicit owner wallet authorization, no private key custody, no
  automatic owner signing, no silent mainnet execution, bounded authorization,
  fail-closed execution, recovery, reconciliation and evidence semantics. The one
  approved exception to signing by hand is an automation wallet: the owner's own second
  wallet, funded by them, under a policy only they can change and limits they signed
  ([ADR-0012](adr/ADR-0012-automation-wallets.md)). It covers nothing that ADR does not list.
- Agents must not autonomously send real-money transactions. Public execution
  using owner funds or signatures requires explicit human action in the reviewed
  wallet flow. A build request, PR or passing CI grants no transaction authority.
- Report skipped/failed checks and evidence honestly; a mock or local fork is
  not public execution. Keep fork/browser acceptance on closed replay/loopback.

## Checks and history

Before publishing changes, scan the staged blobs with
`python3 scripts/secret_scan.py --staged`. Use the
[local scanner and hook guide](engineering/CI.md#local-credential-scanning)
for generated artifacts, a commit range, or opt-in commit checks.

The CircleCI `governance` job runs one lightweight safety gate and its
focused self-tests. It scans the current tree for secret indicators, detects
obvious CI bypass/auto-merge changes, checks policy files and license copies,
and checks whitespace. CircleCI scans introduced commits in the selected range using
a full checkout. The local validator remains offline. The CircleCI certification jobs retain product, dependency, audit, fork, browser and SBOM checks. GitHub Actions retains inactive backup workflows and active certified-main staging sync.

Self-tests surface obvious disabling changes; they cannot make PR-controlled
code tamper-proof. Owner review and owner-managed branch protection remain
necessary. Main pushes are checked after owner merge; CI cannot establish who
performed a merge from a source checkout alone.

BUILD-012A and earlier plans, reports, decisions and evidence remain historical
records of the old model. Their path lists and governance procedures are not
requirements for future builds. [Migration notes](GOVERNANCE_LITE.md) record the
baseline and preserved controls. Implementation scope does not expand any
historical financial execution permission or evidence claim.

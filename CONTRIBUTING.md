# Contributing to FloFi

Thank you for helping improve FloFi. We welcome reproducible bug reports, documentation fixes, accessibility improvements, tests, and scoped changes to the open-source infrastructure.

## Before starting

- Browse [open issues](https://github.com/FloFi-xyz/FloFi/issues) and existing pull requests. For substantial changes, discuss the proposed scope in an issue before implementation.
- Read [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md), the [scope guard](docs/SCOPE_GUARD.md), and any applicable nested instructions.
- Check the [license map](docs/LICENSE_MAP.md) and [code of conduct](CODE_OF_CONDUCT.md). The repository is multi-licensed; do not assume that one license covers every path.
- Report security concerns using [SECURITY.md](SECURITY.md), not a public issue.

## Local development

Use the pinned Node.js and pnpm versions in [package.json](package.json). The [README](README.md#run-flofi-locally) is the authoritative quickstart.

```sh
git clone https://github.com/FloFi-xyz/FloFi.git
cd FloFi
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm --filter @defi-workflow-engine/reference-dapp dev
```

Local authoring does not require funds. Keep credentials outside Git, use only documented environment configuration, and never use production secrets in a local reproduction. Do not send real transactions as part of testing a contribution.

## Submit a change

1. Fork the repository or work on a named branch; never commit directly to upstream main.
2. Keep the diff focused. Preserve existing tests, license boundaries, dependency integrity and authorization rules.
3. Run relevant checks. For code changes, follow the engineering guard and review procedures in AGENTS.md. For normal certification, consult [the CI guide](docs/engineering/CI.md).
4. Before publishing, run the repository's staged credential scanner as documented in the CI guide.
5. Open a pull request explaining the problem, scope, evidence, and checks actually run. Link an issue where appropriate.
6. Maintainers review the change and decide whether to merge. Existing CI gates remain authoritative.

Useful commands from the repository root:

```sh
pnpm check
python3 scripts/governance_lite.py
python3 scripts/secret_scan.py --staged
git diff --check
```

The scanner and additional suites require the pinned tooling documented in the CI guide. If a check cannot run, report that limitation rather than claiming success.

## Financial and evidence boundaries

AI proposals, API keys and chat messages never authorize funds. Preserve wallet ownership, explicit applicable signatures, fresh review, fail-closed execution, and honest reconciliation. Use synthetic fixtures or closed loopback/fork tests for reproducible changes. Keep local, mocked, public read-only and executed evidence distinct; see [evidence levels](docs/EVIDENCE_LEVELS.md).

Do not add unsupported action/network claims or enable production features as part of an unrelated contribution.

## Licensing

Original contributions must be compatible with the classification of their destination paths. Do not copy third-party code or assets without verifying their rights and attribution. See [LICENSE](LICENSE), [the license map](docs/LICENSE_MAP.md), [third-party notices](THIRD_PARTY_NOTICES.md) and [trademarks](TRADEMARKS.md).

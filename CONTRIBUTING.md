# Contributing to FloFi

Thank you for helping improve open-source financial workflow infrastructure. Contributions are welcome, including documentation, reproducible bug reports, integration improvements and focused regression tests.

## Start here

- [Project overview](README.md) and [product documentation](https://flofi.xyz/docs)
- [Engineering map](docs/engineering/README.md), [repository instructions](AGENTS.md) and [scope guard](docs/SCOPE_GUARD.md)
- [Open issues](https://github.com/FloFi-xyz/FloFi/issues) and [developer documentation](docs/developer/README.md)

Search existing issues before opening a new one. Use the issue templates for reproducible bugs or feature requests. Keep proposals focused on a clear user or engineering need. Report suspected security or privacy vulnerabilities privately using [SECURITY.md](SECURITY.md), not a public issue.

## Local development

Use the pinned Node.js and pnpm versions from [package.json](package.json).

```bash
git clone https://github.com/FloFi-xyz/FloFi.git
cd FloFi
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm --filter @defi-workflow-engine/reference-dapp dev
```

Open `http://127.0.0.1:3000/app`. A standard local run can author workflows without a wallet. Provider, simulation, account and execution capabilities require documented configuration; see the [environment guide](docs/deploy/ENVIRONMENT.md). Never use production credentials, real user funds or live transactions in contribution tests. Use isolated local engineering deployments, disposable fixtures and the existing loopback/fork harnesses.

## Pull requests

1. Start a dedicated branch from current `main` and limit the change to one scope.
2. Follow the established architecture, contracts, conventions and repository instructions. Include regression coverage appropriate to the change.
3. Run focused tests and the staged credential scanner described in the [CI guide](docs/engineering/CI.md#local-credential-scanning). Do not duplicate the full certification pipeline locally.
4. Open a PR describing the change, impact, test evidence, untested paths and any operator action required.
5. CircleCI certifies the exact revision. The repository owner decides whether to merge; a green check alone is not release or financial execution authority.

## Non-negotiable boundaries

- Preserve wallet-owner authorization, fail-closed validation, tenant and wallet isolation, privacy, evidence levels and reconciliation.
- Keep secrets out of issues, logs, screenshots, commits and test fixtures.
- Do not weaken tests, bypass CI, introduce undocumented provider claims or confuse mocked/fixture evidence with live-chain execution.
- Preserve the licenses and attribution for every affected path. Review the [license map](docs/LICENSE_MAP.md) and [third-party notices](THIRD_PARTY_NOTICES.md) before introducing third-party code or assets.

For questions, use the [project issues](https://github.com/FloFi-xyz/FloFi/issues) or the [FloFi community](https://discord.gg/36rEhdUa).

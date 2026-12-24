# Security policy

FloFi is a public mainnet beta. The platform is designed around explicit wallet-owner authorization, scoped access, deterministic financial validation and reconciled execution evidence. A passing automated test or CI certification is not an independent security audit.

For the technical security boundaries, consult the [security model](docs/SECURITY_MODEL.md), [authority matrix](docs/AUTHORITY_MATRIX.md) and [evidence levels](docs/EVIDENCE_LEVELS.md).

## Report a vulnerability privately

Please email **[flofi.xyz@gmail.com](mailto:flofi.xyz@gmail.com)** with the subject `Security report — FloFi`. Do not open a public issue or post details in public community channels for a suspected vulnerability.

A useful report includes:

- The affected component, feature, network and version, commit or deployment, if known.
- A concise description of the unexpected behavior and its potential impact.
- Reproduction steps using an isolated local or test environment, or sanitized read-only evidence.
- The reporter's preferred contact method, and any suggested mitigation.

Never include private keys, recovery phrases, real credentials, production secrets, personal data or unredacted authorization artifacts. If sensitive material is needed, first contact the team to arrange an appropriate private exchange. Do not send funds or execute a financial transaction to demonstrate a vulnerability.

## Coordinated disclosure

Please allow the FloFi maintainers a reasonable opportunity to investigate and coordinate remediation before public disclosure. Do not access other people's data or wallets, disrupt services, bypass permissions or test with real funds. Stop testing if an unexpected security boundary is crossed and report the minimum necessary information privately.

The active public deployment and latest development revision are the primary focus of triage. Reports on older versions are welcome, but fixes and backports are assessed case by case. No bug-bounty program, guaranteed response deadline or authorization for intrusive testing is offered by this policy.

For ordinary bugs or feature requests that do not involve security or privacy vulnerabilities, use [GitHub Issues](https://github.com/FloFi-xyz/FloFi/issues).

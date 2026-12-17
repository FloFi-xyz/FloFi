# Security policy

FloFi is a non-custodial financial workflow platform. Its public beta can interact with real funds. Open-source code, simulation and automated testing are not a guarantee of security or financial outcomes.

See the [security model](docs/SECURITY_MODEL.md), [authority matrix](docs/AUTHORITY_MATRIX.md) and [evidence levels](docs/EVIDENCE_LEVELS.md).

## Scope

Report suspected vulnerabilities in the current FloFi repository or hosted application, including authorization, wallet isolation, workflow validation, execution, reconciliation, and sensitive data handling. Include the affected commit or release and deployment context when known. Historical versions are not guaranteed ongoing security maintenance.

## Responsible disclosure

- Do not open a public issue containing vulnerability details, exploit instructions, credentials, private keys, recovery phrases, personal data or private transaction artifacts.
- If the repository offers **Report a vulnerability** under its [Security advisories](https://github.com/FloFi-xyz/FloFi/security/advisories), use that private reporting option.
- If private reporting is unavailable, contact a maintainer through an official channel linked in the [README](README.md) to request a private reporting route. Share no sensitive details until an appropriate private channel is confirmed.

A useful report includes a concise impact description, affected revision, sanitized reproduction steps, expected and actual behavior, and relevant evidence from an isolated test environment. Include suggested mitigations if available.

Do not access other users' accounts or data, disrupt services, or execute real-money transactions to demonstrate a vulnerability. Prefer local fixtures and closed loopback reproductions. Public mainnet actions require the applicable owner's explicit authorization.

Coordinate disclosure with maintainers before publishing details that could put users at risk. No bug bounty, safe-harbor agreement, guaranteed response deadline or security audit is implied by this policy.

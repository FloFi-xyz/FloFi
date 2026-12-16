# BUILD-PRIVACY-002/003/004/005/006/007 — Consolidated staging checkpoint

**Blocked for admission and release.** Staging base `79c2f43f5aa34a16a4a30fd0f568115c13ff542f`.
No public action, endpoint, wallet prompt, transaction preparation or submission is enabled.

| Phase | Result | Remaining |
| --- | --- | --- |
| A · 002 | Partial internal foundation | Dependency admission, canonical registration, wallet unlock, verified recovery and durable reconciliation |
| B · 003 | Blocked by A | All financial operations, private balance and Mainnet acceptance |
| C · 004 | Protective refusals only | Chat authoring and cards, Canvas, Portfolio, MCP, Telegram preparation and history |
| 005 | Blocked | Batch and payroll. SDK 0.2.26 TransactBatchResult reports independent outcomes and potentially multiple approvals. No atomicity guarantee. |
| 006 | Blocked | Automated preparation, worker reconciliation and notifications. No delegated spending authority established. |
| 007 | Blocked | Engineering certification, staging admission and owner financial acceptance |

Recovered nine staged files, no unstaged changes and no branch commits. Staging
remained at the original base. The candidate SDK and lockfile stay in the
unmerged review branch so the admission failure can be reproduced.

## Recovery and SDK review

Reviewed [PR 55](https://github.com/FloFi-xyz/FloFi/pull/55) through
`42df1d630fbd9c8d9fc0682357b00601d795dd1e`, including checkpoint
`ee4d629342f4340e9b49005f3fc823bfd95d65f0`, its tests and admission evidence.
Adapted the SDK identity check, wallet-change latch, authenticated note checkpoints,
strict IndexedDB add transactions and input reservations. Dropped the LOCAL application,
owner proof routes, residual approvals, historic workflow extensions, manual proving,
request digests, swap/refund observer and broadcast code. Their assumptions about key
ownership, challenges and settlement need fresh review before financial use.

[Registry release](https://registry.npmjs.org/@cloak.dev%2fsdk/0.2.26) and npm latest
on 2026-12-16 agreed on 0.2.26. The exact app pin is a candidate under review.
See the shipped README, CHANGELOG and declarations alongside the
[official guide](https://docs.cloak.ag/), [Kit integration](https://docs.cloak.ag/sdk/kit-integration)
and [request authentication](https://docs.cloak.ag/sdk/request-authentication).
The SDK ships ESM and CJS for Node 22+ and supports browsers with limitations.
It brings its own Kit 8.3.0 alongside FloFi's 8.5.0. The boundary uses addresses
and canonical token metadata. No extra wallet adapter or direct prover dependency.

| SDK operation in scope | Mainnet pool or direction | Implemented in FloFi | Certified |
| --- | --- | --- | --- |
| Deposit | SOL, USDC, USDT | No | No |
| Private transfer | Same mint in those pools | No | No |
| Withdrawal | Same mint to public address | No | No |
| Swap | SOL to public USDC or USDT account | No | No |
| Balance | Verified unspent notes for those pools | No | No |
| Recovery | SDK scan of recoverable notes for those pools | No | No |

The internal provider reads FloFi's action-registry chain, mints, genesis and RPC.
It never registers an executable capability. Web chat and the channel conversation reject recognized EN/PT privacy constraints
before public authoring. This is a limited safeguard for explicit wording. It cannot
establish privacy for arbitrary paraphrases or third-party MCP interpretation.
No privacy tools, approvals, balances or history are exposed. Future execution must go through canonical workflow validation,
simulation, manifest review, wallet approval and reconciliation.

The [published SDK README](https://unpkg.com/@cloak.dev/sdk@0.2.26/README.md)
documents Jupiter routing via the relay, private SOL change and public swap output.
No live route, quote, fee or refund behavior was verified. Private transfers require
the recipient’s UTXO and viewing public keys. An ordinary saved Solana address
alone does not supply these. Public deposits, payouts and swap outputs can expose
addresses and amounts.

The 0.2.6 ownership change requires the long-lived owner UTXO keypair for spends.
Legacy notes can be spendable with the viewing base. Do not import them or share
viewing keys. The SDK requires viewing-key registration with a signed challenge.
Deposits use a relay risk quote and wallet transaction. Private spends authenticate
the sender and submit through the relay. The browser needs allowed relay origins,
verified Groth16 circuit assets (cloak-transaction-0.2.0), worker resources and
a compatible relay tree source. Browser on-chain tree rebuild is unavailable.
Wallet Standard feature checks cover message signing, legacy and v0 transactions
and account events. FloFi Wallet currently restricts messages to sign-in and
transactions to v0. Extension compatibility still requires explicit verification
of exact challenge bytes, signature behavior and approved payloads.

## State boundaries

The internal vault requires a current Solana session, tenant, account, manifest
owner, expiry signal and an explicitly unlocked SDK owner public key with separate
nonextractable Web Crypto AES-GCM and HMAC keys. No unlock flow is wired.
Never pass this context or SDK scan results to a server, model, channel or tool.
The encrypted cache keeps leaf, commitment, amount and blinding only. No signing
or viewing secret is persisted. Repeated equal records are safe. SDK index results
marked at risk or requiring request keys are excluded. Pending discoveries,
unverified signatures and local cache presence cannot prove settlement.

The preflight checks the exact connected session and rejects copied sessions.
Malformed journal hashes, duplicate inputs and noncanonical commitment fields
are rejected before writing. Strict browser storage is required. Reopening requires the same keys and identity.
A manifest, plan and supplied input commitments are reserved atomically before
any future attempt. Missing, disputed or pending evidence grants no retry.
These reservations only protect the same intact local store and key namespace.
There is no release path, recovery guarantee across devices, or inference of
spendability. Before financial use establish wallet-bound unlock and key continuity,
fresh SDK index and nullifier verification, legacy isolation, durable cross-device
duplicate prevention and finalized journal reconciliation under uncertainty.

## Staging verification

Existing Vercel preview, Railway staging tenant separation, Neon and CircleCI need
no new configuration, infrastructure, backend storage or migration. No environment
variables were added. With workspace packages built, run from apps/reference-dapp
using pinned Node and the installed SDK.

```sh
node --input-type=module -e "import {inspectCloakMainnet} from './src/privacy/provider.ts'; console.log(await inspectCloakMainnet())"
```

Local public RPC observation on 2026-12-16 at finalized slot 482044273 matched
genesis `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d` and executable program
`zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW`. The program owned all six
SDK-derived pool and tree accounts. This checks account metadata only.
No hosted deployment, relay availability, proof or settlement is established.

| Asset | Pool | Merkle tree |
| --- | --- | --- |
| SOL | XJ63J8R5Bgb7eEg6UehcF96yLXUV5Sgs2fnhTHKuTH8 | 66Nrg51LFWD1p932GUvK6iACkbUHQ7bGfXvbQCCznoNz |
| USDC | CtnHAR6cqWpeRKbtBrfj2AFPcSu6NwhDWVw5p26FHpSC | tFbxRVCREcaLfTUS5os5Lhyxue7xJgo3ZdJxEvqqjY7 |
| USDT | BDGJ96eazxQuCjyWVqmmWZomJzVU6D5nY3JHD1Gzo8Kv | EY4DML9VzZKrMgqJnYXqiW62UUsbATm9tssMBWanf2Bh |

## P00 · Upstream requirement

All 63 [published releases](https://registry.npmjs.org/@cloak.dev%2fsdk)
examined on 2026-12-16 directly require snarkjs, circomlibjs and ffjavascript.
59 specify 0.7.6, 0.1.7 and ^0.3.0 respectively. Four specify ^0.7.4,
^0.1.7 and ^0.3.0. Even the latest individual releases (0.8.0, 0.1.7,
0.4.0) declare GPL-3.0. Only the package root is exported. Selecting fewer
functions cannot change the mandatory install graph. The [integration index](https://docs.cloak.ag/llms.txt)
directs browser and server integrations to this same SDK. Registry searches
found no separate Mainnet module. The devnet package is outside scope.

Resume when Cloak publishes an officially supported Mainnet package with a
policy-compatible proving and note stack, no advisory-bearing paths below,
and license evidence for every locked release. Replacing the jsonpath path
could resolve both underscore and esprima. Evidence for esprima alone cannot
resolve prohibited licenses or advisories. Re-run admission before enabling
execution. No workaround or policy change was applied.

## Admission decision

`python3 scripts/dependency_security.py verify --base-ref origin/staging`
returned BLOCK under policy 1.1.0. All 645 registry signatures verified.
504 identities are unchanged. The verifier classified 90 as added and 51 as downgraded. Of 645 identities, 630 passed,
14 blocked and one requires review. The previous frozen inventory findings no
longer apply. Unlicense is accepted under current policy. No exceptions added.

- Eleven prohibited GPL-3.0 identities include @iden3/bigarray 0.0.2,
  @iden3/binfileutils 0.0.12, circomlibjs 0.1.7, fastfile 0.0.20,
  ffjavascript 0.2.63, 0.3.0 and 0.3.1, r1csfile 0.0.48, snarkjs 0.7.6,
  wasmbuilder 0.0.16 and wasmcurves 0.2.2.
- esprima 1.2.5 lacks registry license metadata. Installed LICENSE.BSD SHA-256
  `0e74697a68cebdcd61502c30fe80ab7f9e341d995dcd452023654d57133534b1`
  matches the prior evidence. An authorized review or upstream replacement is required.
- `pnpm audit --audit-level low` found five advisories. Through circomlibjs and
  ethers, elliptic 6.6.1 has [GHSA-848j-6mx2-7j84](https://github.com/advisories/GHSA-848j-6mx2-7j84)
  with no published fix, and @ethersproject/providers 5.8.0 pins ws 8.18.0
  (GHSA-58qx-3vcg-4xpx, GHSA-96hv-2xvq-fx4p, GHSA-37g9-w4hg-h9qr).
  Through snarkjs and bfj, jsonpath 1.3.0 pins underscore 1.13.6
  (GHSA-qpx9-hpmf-5gmw). Patched ws 8.23.0 and underscore 1.13.8 fall outside
  the exact pins. These production paths cannot use development containment.

Require an official policy-compatible graph, successful normal gates and exact
staging PR certification before merge and staging verification. No change to
security policy, audit threshold, existing overrides or production configuration.

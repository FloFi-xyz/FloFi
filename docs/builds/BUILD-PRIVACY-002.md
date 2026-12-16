# BUILD-PRIVACY-002/003/004/005/006/007 — Consolidated staging checkpoint

**Dependency admission passes under scoped policy 1.2.0. Release remains blocked.**
Staging base `79c2f43f5aa34a16a4a30fd0f568115c13ff542f`.
No public action, endpoint, transaction preparation or submission is enabled.
The only wallet prompt is the staging Portfolio's read-only balance unlock:
two message signatures, never a transaction.

| Phase | Result | Remaining |
| --- | --- | --- |
| A · 002 | Internal foundation, scoped admission and wallet-bound local unlock | Canonical registration, cross-device recovery and durable reconciliation |
| B · 003 | Read-only private balance on staging Portfolio | All financial operations and Mainnet acceptance |
| C · 004 | Protective refusals and the staging balance panel | Chat authoring and cards, Canvas, MCP, Telegram preparation and history |
| 005 | Blocked | Batch and payroll. SDK 0.2.26 TransactBatchResult reports independent outcomes and potentially multiple approvals. No atomicity guarantee. |
| 006 | Blocked | Automated preparation, worker reconciliation and notifications. No delegated spending authority established. |
| 007 | Blocked | Engineering certification, staging admission and owner financial acceptance |

The first checkpoint recovered nine staged files and recorded a failed admission.
Following the owner's instruction to scope licensing changes to legally compatible,
explicitly reviewed components, the follow-up admits the Cloak graph only under the
conditions in [Admission decision](#admission-decision). Staging remains at the
original base until the owner merges the reviewed PR.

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
| Balance | Verified unspent notes for those pools | Read-only, staging Portfolio | No |
| Recovery | SDK scan of recoverable notes for those pools | No | No |

The internal provider reads FloFi's action-registry chain, mints, genesis and RPC.
It never registers an executable capability. Web chat and the channel conversation reject recognized EN/PT privacy constraints
before public authoring. This is a limited safeguard for explicit wording. It cannot
establish privacy for arbitrary paraphrases or third-party MCP interpretation.
The matcher accepts only phrases that constrain an action, such as "privately", "private
balance/transfer/USDC", "using Cloak", "shield 1 SOL", "saldo privado" and "de forma
privada". Recipient and company names, "my private wallet", private messages and notes,
and general questions such as "are transactions private?" stay ordinary requests.
Tests cover each of these. The refusal creates nothing and discards nothing. Earlier
proposals, open questions, drafts and the Copilot conversation remain, as with the
existing secret refusal. Mentions of viewing or spending keys use the existing secret path.
Chat, MCP and channels expose no privacy tools, approvals, balances or history.
Only the staging Portfolio shows a read-only balance. Future execution must go through canonical workflow validation,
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
nonextractable Web Crypto AES-GCM and HMAC keys. The staging balance read is the
only unlock flow. FloFi Wallet sessions are refused because that wallet signs
through FloFi's relay.
Never pass this context or SDK scan results to a server, model, channel or tool.
The encrypted cache keeps leaf, commitment, amount and blinding per note, reservations
and the owner UTXO public key for the continuity pin. No signing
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

No upstream alternative exists, so the follow-up keeps the SDK's own graph,
removes the advisory-bearing paths and admits the GPLv3 releases only inside
the AGPL-3.0-only application. Re-run admission on every SDK change and before
enabling any execution.

## Admission decision

The first run under policy 1.1.0 returned BLOCK: eleven GPL-3.0 identities,
esprima 1.2.5 without registry license metadata, and five advisories through
circomlibjs → ethers (elliptic 6.6.1 [GHSA-848j-6mx2-7j84](https://github.com/advisories/GHSA-848j-6mx2-7j84),
ws 8.18.0 GHSA-58qx-3vcg-4xpx, GHSA-96hv-2xvq-fx4p, GHSA-37g9-w4hg-h9qr) and
snarkjs → bfj → jsonpath (underscore 1.13.6 GHSA-qpx9-hpmf-5gmw).

The follow-up resolves each finding inside the Cloak graph only.

- **Advisories.** Two selector-scoped overrides apply only to Cloak's parents.
  `circomlibjs@0.1.7>ethers: '-'` removes ethers, elliptic and ws 8.18.0. The
  GPLv3 [entry-point patch](../../patches/circomlibjs@0.1.7.patch) exposes only
  `buildPoseidon`, the sole function the SDK imports.
  `jsonpath@1.3.0>underscore: 1.13.8` uses the patched release.
- **GPL-3.0.** Policy 1.2.0 adds `cloak_section_13`. It does not add GPL to the
  allowed list, and `GPL-` remains prohibited everywhere else. The verifier accepts
  an identity only when it is one of the eleven pinned archives with matching integrity,
  and every dependent path leads to `@cloak.dev/sdk@0.2.26`. That SDK must be a direct
  production dependency of the private AGPL-3.0-only app. No workspace package may link
  that app. The patch and GPLv3 text must match their recorded digests, and ethers must
  stay out of the circomlibjs closure. Any other consumer, archive, patch or importer
  falls back to BLOCK. `policy_errors` rejects any edit that widens the scope or changes
  the reviewed SDK integrity or patch digest.
- **esprima 1.2.5.** Accepted as BSD-2-Clause only for the exact archive integrity
  and the exact `LICENSE.BSD` bytes preserved in `third_party/licenses/`.

`python3 scripts/dependency_security.py verify --base-ref origin/staging` on
2026-12-16 returned **PASS** under policy 1.2.0. All 601 registry signatures
verified, with 0 advisories and 0 review or block decisions. 504 identities are
unchanged. The verifier reported 47 added and 50 downgraded, which are the SDK's own
Kit 8.3.0 tree beside FloFi's 8.5.0. Against the staging lockfile no locked identity
was removed and no existing importer or snapshot entry changed. The sole existing
entry that changed gains `@cloak.dev/sdk`. No exception, containment, audit
threshold, existing override or production configuration changed.

Before serving the combined application, including on staging, meet the
[source distribution obligations](../../THIRD_PARTY_NOTICES.md#cloak-source-distribution).
The staging panel links the exact source revision and license register.

## Staging read-only balance

The Cloak code is compiled only into a Vercel Preview build of the `staging` branch
with a 40-hex commit. That Preview has its own `pv-staging-*` tenant. `next.config.ts`
inlines `FLOFI_CLOAK_REVISION` from `cloakBuildRevision`. The value is empty for every
other build, and Portfolio then never references `appv2/private-balance.tsx`. Production
and every other build therefore ship no Cloak panel, SDK or GPLv3 code. A local build
without the staging variables showed no Cloak code under `.next/static` or `.next/server`.
A build with them included the panel, the SDK and the pinned revision. The server action
`currentPrivacyScope` and the CSP widening are also gated on that runtime environment.
Only `/app` and `/app/dashboard` documents add `https://api.cloak.ag/note-index/v1/` and
the existing public Solana RPC to `connect-src`. A staging document opened at `/app`
keeps that widened `connect-src` during client-side navigation to other app pages.

The read happens only after explicit consent in a secure context with persistent storage.
The account message is signed twice and verified locally with Ed25519, and the two
signatures must derive the same spend key. The first owner key is pinned to the
account and wallet profile. SDK 0.2.26 downloads the shared note-index pages, which
are identical for every user, and drops spent notes locally against the nullifiers
those pages publish. Index requests carry only an epoch and page number. The RPC
wrapper allows a single finalized read of the public tree accounts and refuses every
other method, so owned nullifiers never reach a public RPC. Counted notes must lie
inside the verified tree frontier. "Unspent" holds as of the index watermark. Results that
are at risk, have warnings, skipped or conflicting entries, or an unverified tree
frontier make the panel unavailable. Indexed, locally reserved and pending records are
shown separately and never enter the public wallet total or shared state. Any wallet
change, tab hide or 60-second timeout hides the values. Signature, spend-key and nk byte
arrays are zeroed after use. JavaScript cannot clear the base64 signature string, the
bigint private key or SDK note objects, so they remain until garbage collection.

Known limitations for owner review:

- Wallets that send the tab to the background while signing, such as mobile app
  switching, cannot finish the read. A wallet account switch hides the panel until reconnection.
- Each read caches note records. Nothing deletes them on sign-out or account deletion,
  and the store has no retention limit. The data stays encrypted under wallet-derived
  keys. Deletion and retention controls are required before production.
- `navigator.storage.persist()` applies to the whole origin. Once granted, existing
  origin storage also becomes non-evictable. It requires the user's click and only
  happens on staging.
- The profile record name is an unkeyed hash of the scope and address. A person with
  access to the device and both values can confirm that this browser used Cloak.

- The panel offers the read only in a document first loaded at `/app` or `/app/dashboard`.
  After client-side navigation from another page, it asks for a reload instead of
  failing under the narrower policy. The 60-second visibility limit starts only when
  values are shown. The SDK read has its own 120-second bound. A refused persistence
  request gets its own message before any signature. The panel appears after the
  existing Portfolio sections, so a late wallet restore never moves them.
- The build gate trusts the Vercel branch name. A fork PR from a branch named
  `staging` could compile the panel if the owner authorizes that fork deployment.
- Channel messages, including refused privacy requests, stay in the existing
  short-lived encrypted event payload, as before. Web chat stores none of them.

## Build cache and certification

`turbo.json` adds `VERCEL_ENV` and `VERCEL_GIT_COMMIT_REF` to `globalEnv`. Strict mode
already passed these through to tasks without hashing them, as a local probe confirmed.
Without them, a staging and a non-staging build of the same tree shared one cache key.
Now they differ, and existing builds see the same environment as before. The commit SHA
is not hashed. A cache hit therefore reuses only a staging build of an identical tree,
whose linked revision has identical source. The app task's `env` list remains the CI
server-secret sentinel list.

CircleCI certification builds only the non-staging variant. It does not exercise the
Cloak bundle. On 2026-12-16 a local staging-variant build ran with the CI sentinels.
`function_traces.py` passed: the largest of 120 functions is 53.9 MB against the 64 MB
budget. `client_artifact_scan.py` passed for 788 files. The patched circomlibjs exports
only `buildPoseidon` through both ESM and CommonJS, and the SDK loads both ways.
`pnpm audit --prod --audit-level low` found no vulnerabilities.

Still required: merge by the owner, exact staging PR certification, staging
verification by the owner with a real wallet, and separate approval before any
financial operation.

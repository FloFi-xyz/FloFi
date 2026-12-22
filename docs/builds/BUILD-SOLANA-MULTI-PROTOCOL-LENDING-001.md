# BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 — plan and engineering contract

Native Solana Mainnet lending through two independent protocol adapters, **Kamino Lend (KLend)** and **Jupiter Lend**,
on the existing Supply / Borrow / Repay / Withdraw cards, workflow sequences, Chat, Editor, Dashboard, MCP, Telegram and
Developer API. Aave V3 on Ethereum, Base and Arbitrum One is unchanged (its node bytes, flows, services and copy are not touched).

This file is the contract every implementation stage follows. The final report is appended at the end.

## 1. Verified protocol facts (2026-11-29, read-only)

Sources: official docs (docs.kamino.com, developers.jup.ag, docs.jup.ag), official GitHub (Kamino-Finance/klend, jup-ag/jupiter-lend
@7960a14a), official npm tarballs (`@kamino-finance/klend-sdk` 14.0.1 IDL v1.25.0, `@jup-ag/lend` 1.0.0, `@jup-ag/lend-read` 0.0.14) read
as data only, read-only mainnet-beta JSON-RPC and the official read-only REST endpoints. No transaction was signed, simulated with a
signature or sent.

| Item | Address | On-chain check |
| --- | --- | --- |
| KLend program | `KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD` | executable, BPF upgradeable, programData `9uSbGW1y…`, deploy slot 472935074 |
| Kamino Farms program | `FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr` | executable |
| Kamino Main Market ("SOL/BTC Market", isPrimary) | `7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF` | 4664 B, disc `f6723262489d1c78`, authority PDA `9DrvZvyW…` bump 248 |
| Main market lookup table | `FGMSBiyVE8TvZcdQnZETAAKw28tkQJ2ccZy6pyp95URb` | 254 addresses |
| Jupiter Lend Liquidity | `jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC` | executable |
| Jupiter Lend Lending (Earn) | `jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9` | executable |
| Jupiter Lend Vaults (Borrow) | `jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi` | executable |
| Jupiter Lend Oracle | `jupnw4B6Eqs7ft6rxpzYLJZYSnrpRgPcr589n5Kv4oc` | executable |
| Jupiter Lend Rewards Rate Model | `jup7TthsMgcR9Y3L277b8Eo9uboVSmu1utkuXHNUKar` | executable |

Account layouts, instruction discriminators, ordered account lists, PDA seeds and rate/risk formulas were verified against live
accounts and live mainnet transactions; the decoded live values match the official REST data (Kamino reserve APYs, Jupiter Earn
`totalRate`, a Jupiter vault position's supply/borrow/dust). They are pinned in `packages/action-registry/src/solana-lending.ts` with the
slot they were read at, and in committed PUBLIC_READ_ONLY fixtures.

**Jupiter Lend has two products that are never mixed**: *Earn* (Lending program, deposit → jlToken shares; never collateral) and
*Borrow* (isolated Vaults: one collateral, one debt, position NFT). An Earn deposit cannot back a loan (docs: architecture; the vault
`operate` account list references only the vault's own supply position). FloFi models them as two products of one adapter.

## 2. Scope (pinned registry)

The registry offers exactly the verified Solana asset set FloFi already supports (SOL, USDC, USDT — also the only Solana platform-fee
settlement assets, so the existing FEEABLE Supply policy is collectable):

| Market id | Protocol / product | Operations | Asset(s) |
| --- | --- | --- | --- |
| `kamino-main-sol` | Kamino Lend, Main Market reserve `d4A2prbA…` | supply, borrow, repay, withdraw | SOL (wSOL) |
| `kamino-main-usdc` | Kamino Lend, Main Market reserve `D6q6wuQS…` | supply, borrow, repay, withdraw | USDC |
| `kamino-main-usdt` | Kamino Lend, Main Market reserve `H3t6qZ1J…` | supply, borrow, repay, withdraw | USDT |
| `jupiter-lend-earn-sol` | Jupiter Lend Earn, jlWSOL | supply, withdraw | SOL (wSOL) |
| `jupiter-lend-earn-usdc` | Jupiter Lend Earn, jlUSDC | supply, withdraw | USDC |
| `jupiter-lend-earn-usdt` | Jupiter Lend Earn, jlUSDT | supply, withdraw | USDT |
| `jupiter-lend-vault-1` | Jupiter Lend Borrow vault 1 | supply/withdraw SOL collateral, borrow/repay USDC | SOL / USDC |
| `jupiter-lend-vault-2` | Jupiter Lend Borrow vault 2 | supply/withdraw SOL collateral, borrow/repay USDT | SOL / USDT |

Out of scope (documented limitations, never silently substituted): other Kamino markets and reserves, Kamino Multiply/Leverage/fixed-term
obligations and elevation groups (read-only display only), Jupiter `ethena` market, smart vaults (T2–T4), jlToken-collateral vaults,
referrers, incentives claiming, migrations/refinancing, Kora token-fee gas.

## 3. Naming contract (all layers use exactly these)

| Concept | Kamino | Jupiter Lend |
| --- | --- | --- |
| node protocol (`adapterConstraints.protocols[0]`) | `kamino-lend` | `jupiter-lend` |
| adapter id (`adapters[0].id`, version `1.0.0`) | `kamino.klend` | `jupiter.lend` |
| required capability | `kamino-lend.<op>` | `jupiter-lend.<op>` |
| provider label (UI, preserved value) | `Kamino Lend` | `Jupiter Lend` |
| backend flow name | `kamino-lending` | `jupiter-lend` |
| run id prefix (`^<p>-[a-f0-9]{32}$`) | `kamino` | `jlend` |
| error code prefix | `KAMINO_LEND_` | `JUPITER_LEND_` (shared core: `SOLANA_LENDING_`) |
| strategy spec `protocol` | `kamino` | `jupiter-lend` |
| Copilot intent protocol | `KAMINO_LEND` | `JUPITER_LEND` |
| Dashboard `PositionProtocol` | `Kamino Lend` | `Jupiter Lend` |
| flow mode env | `GRYLOO_KAMINO_LENDING=live` | `GRYLOO_JUPITER_LEND=live` |
| loopback harness env | `GRYLOO_KAMINO_LENDING_HARNESS=MOCKED_LOOPBACK_ONLY` | `GRYLOO_JUPITER_LEND_HARNESS=MOCKED_LOOPBACK_ONLY` |
| owner execution opt-in | `GRYLOO_KAMINO_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` | `GRYLOO_JUPITER_LEND_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` |
| local journal | `GRYLOO_KAMINO_LENDING_JOURNAL` | `GRYLOO_JUPITER_LEND_JOURNAL` |

`jupiter` alone remains the Jupiter **swap** aggregator everywhere; no swap branch may match a lending node.

## 4. Semantic node (`packages/workflow-contracts/src/solana-lending.ts`)

`actionType` stays `supply | borrow | repay | withdraw` (fee policy, bindings and definedActions apply unchanged). Inputs (closed set,
canonical byte equality like every other reader):

- `amount` QUANTITY `{asset:{chainId, address: mint, decimals}, amount}` — native SOL is the wSOL mint `So111…112`, 9 decimals.
- `market` ACCOUNT `{chainId, address}` — the registry market address (Kamino reserve, Jupiter Lending PDA, Jupiter vault config PDA).
- `token-program` IDENTIFIER `spl-token | token-2022`.
- `position` IDENTIFIER — `DEFAULT` (the connected owner's single position in that market, resolved and bound at Review) or the base58
  address of an explicit position (Kamino obligation; Jupiter vault Position PDA). Earn has no position (`DEFAULT` only).
- `amount-mode` IDENTIFIER `EXACT | FULL` — `FULL` only for repay and withdraw; for repay `amount` is the owner's spending ceiling, for
  withdraw it is the expected amount (the protocol sentinel withdraws everything; only when the position has no debt).
- `owner` IDENTIFIER `CONNECTED_OWNER` — owner binding is session state; no authored wallet address, no third-party beneficiary.

`userConstraints: [{kind:'MAXIMUM_INPUT', quantity}]`, MODE_A, ABORT, no locks/bounds/dependencies. `readSupplyNode` & co. keep refusing
these nodes (base58), and `readSolanaLendingNode` refuses Aave nodes.

## 5. Execution model

One owner-signed v0 transaction per operation; the owner pays the network fee and any account rent in SOL (no Kora). Every
transaction carries its own `SetComputeUnitPrice` (200,000 µlamports/CU, the transfer profile's reviewed value) so wallets do not rewrite
it. Pipeline (identical to Solana Transfer / Orca): `simulate` (read-only: cluster genesis, chain facts, exact message, compute probe,
final `simulateTransaction` with post-states, fee) → `review` (commitment = hash of review) → `begin` (claim message hash, PREPARED) →
wallet `solana:signTransaction` → `submit` (exact bytes or reviewed + Lighthouse guard, ed25519, expiry, claim signature, SUBMITTING,
`sendTransaction` once) → `observe` (finalized; absent after `lastValidBlockHeight` ⇒ NOT_EXECUTED; else reconcile). Unknown submission
is observe-only; nothing is ever resent; reconciliation needs no signature.

- **Kamino** (FloFi-encoded V2 instructions from the official IDL): `[CU limit, CU price, ATA CreateIdempotent | wSOL wrap (create,
  transfer, SyncNative), init_user_metadata?, init_obligation(tag 0,id 0)?, init_obligation_farms_for_reserve?, refresh_reserve × (obligation
  reserves except action) , refresh_reserve(action), refresh_obligation, <deposit|borrow|repay|withdraw>_v2, CloseAccount(wSOL)?]` with the
  market lookup table (contents read from chain). Withdraw takes cToken units (`ceil(liquidity × rate)`); `u64::MAX` = withdraw-all.
  **Deviation (reviewed):** a FULL repay passes the owner's ceiling, not `u64::MAX`: KLend `calculate_repay` settles `min(amount, debt)`, so the
  whole debt is repaid and never more than the reviewed ceiling is taken (`KAMINO_LEND_REPAY_CEILING_BELOW_DEBT` when the refreshed debt
  exceeds it). Supply takes `ceil(floor(amount·m/T)·T/m)` (amount or amount − 1); the reconciler accepts exactly that one-unit rounding,
  never above the ceiling. Obligations with an elevation group, a referrer, or fixed-term/hidden reserves are shown read-only and never
  managed. `DEFAULT` binds the owner's single vanilla Main Market obligation (ids 0..3, plus any other tag-0 obligation getProgramAccounts
  lists); several ⇒ `KAMINO_LEND_POSITION_AMBIGUOUS`.
- **KLend restricted programs (verified 2026-11-29, `programs/klend/src/utils/consts.rs` on Kamino-Finance/klend master):**
  `RESTRICTED_PROGRAMS = [jupr81YtYssSyPt8jbnGuiWon5f6x9TcDEFxYe3Bdzi]` (Jupiter Lend Vaults) is checked by `repay_obligation_liquidity_v2`.
  Lighthouse (Phantom's wallet guard) is not restricted, so a guarded repay lands; Kamino and Jupiter Lend vault instructions never share a
  transaction (one transaction per operation, and the reconciler refuses the other protocol's programs). KLend also refuses an
  advance-nonce instruction unless the market disables the nonce block; FloFi uses a recent blockhash only.
- **Jupiter Lend Earn** (FloFi-encoded): `deposit(assets)` / `withdraw(amount)` / `redeem(shares)` (full exit = redeem of the exact share
  balance), 17/18 fixed accounts of deterministic PDAs, plus FloFi's own ATA/wSOL instructions.
- **Jupiter Lend Vaults**: the official Jupiter Lend API `POST /lend/v1/borrow/operate-instructions` (existing `api.jup.ag` provider and
  `JUPITER_API_KEY`, no new provider) builds `init_position?` + `operate` (tick/branch accounts need the live tick math). FloFi never trusts it:
  program allowlist, discriminators, decoded `new_col`/`new_debt` (i128, `i128::MIN` = full) must equal the intent, every deterministic PDA
  re-derived (vault config/state, position, position mint, position token account, reserves, rate models, vault supply/borrow positions,
  liquidity vault ATAs), oracle = VaultConfig.oracle, ALT = VaultMetadata.lookup_table, placeholder optionals = program id, then FloFi adds
  compute budget, ATAs and wSOL wrap/unwrap and simulates; the economic effect is proven by owner deltas and the position post-state.
  `deposit`/`payback` round up by one base unit at the exchange price (`docs/borrow/cpi.md` §1): an EXACT vault supply or repay asks the
  program for `amount − 1`, so the owner spends `amount − 1` or `amount` and `maximumSpend = amount` (owner decision 2026-11-29: rounding
  tolerance exists only in reconciliation and never permits spending above the authorized amount). A FULL vault repay (`i128::MIN`) needs a
  ceiling ≥ debt + 1 + interest at the protocol's maximum storable borrow rate (u16 rate + i16 magnifier, 983.02% APR) over 600 s, so the
  payback cannot exceed the ceiling within the transaction's validity; otherwise `JUPITER_LEND_REPAY_CEILING_INSUFFICIENT`. An INIT-tick position (supply-only, or fully repaid)
  uses tick id 0 as the official SDK does. Vault position discovery requires `getProgramAccounts` (Position by mint); the server RPC
  allows exactly that filter shape; when the RPC refuses it, Earn positions are still shown and vault discovery is reported unavailable.

### Repay outcome (owner decision 2026-11-29)

A FULL repay is reported as fully repaid only when a position read at or after the landed slot shows no debt left in the repaid
reserve or vault (`repayOutcome: FULLY_REPAID`). Debt still owed (interest accrued past the ceiling, or a later borrow) is reconciled as
executed and reported with the residual amount (`<X>_REPAID_WITH_RESIDUAL_DEBT`, `repayOutcome: RESIDUAL_DEBT`); without such a read the
outcome is `NOT_CONFIRMED`. The evidence bundle states either limitation, and a "fully repaid" observation without a verified zero-debt
read is refused. Surfaces propose "Repay all" with `solanaLendingFullRepayCeiling` (twice the adapter's minimum headroom), shown as the
maximum the owner authorizes.

## 6. Risk policy (no fabricated health factor)

Each protocol's own limits are enforced on chain. FloFi additionally keeps the same 2× liquidation margin as its Aave rule
(health factor ≥ 2.0), stated in protocol-native terms and shown with native labels:

- Kamino: after a borrow or a withdraw with debt, `borrow-factor-adjusted debt ≤ ½ × liquidation limit (unhealthyBorrowValue)`; Review shows
  LTV, max LTV (borrow limit) and liquidation LTV.
- Jupiter Lend vault: after a borrow or a withdraw with debt, `debt ratio ≤ ½ × liquidation threshold` at the oracle operate price; Review
  shows debt ratio, max LTV (collateral factor), liquidation threshold and liquidation max limit.
- Earn: no debt, no collateral, no risk metric (shown as such).

Unknown or unreadable risk state refuses (fail closed). Prices are protocol oracle values at the reviewed slot, labelled as such.

## 7. Rates and comparison

Rates are computed from on-chain state with the verified formulas (Kamino curve + take rate; Jupiter liquidity rate + vault magnifiers;
Earn rewards stream separately) and shown as **APR** (normalized base) with the slot/observedAt; incentives are listed separately
(Kamino farm incentives: not read → "not included"). The comparison (`compare` read on each flow, Copilot tool `compare_lending_markets`,
deterministic chat answer) is deterministic and explainable: eligible markets for the asked asset/operation only, ordered by the user's
stated objective (highest supply APR, lowest borrow APR, named protocol), with protocol differences (Earn is not collateral, isolated vault
vs cross-collateral obligation) stated, never "safe" or guaranteed. Unverified data is disclosed, never synthesized.

Implemented as `compareSolanaLendingMarkets` (compiler): supply ranks eligible markets by the highest base supply APR, borrow by the lowest
base borrow APR (ties: larger available liquidity, then market id); incentives are reported beside the base rate and never change the order;
APY is derived (e^APR − 1) and labelled as such; stale (> 120 s), unavailable, non-chain, capped or illiquid markets are listed with closed
reasons and never ranked; a Jupiter Lend vault deposit is collateral, listed but not ranked against yield deposits.

## 8. Layers and files

| Layer | Files |
| --- | --- |
| contracts | `packages/workflow-contracts/src/solana-lending.ts` |
| registry | `packages/action-registry/src/solana-lending.ts`, `execution-capabilities.ts` rows (evidenceMaturity null) |
| compiler | `solana-lending.ts` (shared envelope, artifacts, guards), `kamino-lend.ts`, `jupiter-lend.ts`, mocks `kamino-lend-mock.ts`, `jupiter-lend-mock.ts` |
| linter | `solana-lending.ts`; dispatch before the Aave branch in `validation.ts` and `rules.ts` |
| executor / reconciler | `solana-lending.ts` each |
| app server | `server/solana-lending-service.ts`, `server/defi-positions-solana-lending.ts`, flows in `backend/flows.ts`, `backend/preview.ts` |
| app client | `app/solana-lending-action.ts`, `state/solana-lending-store.tsx`, `state/solana-lending-reads.ts`, `components/solana-lending-panel.tsx` |
| domain / cards | `domain/solana-lending-authoring.ts`, protocol selector in `crypto-action-picker.ts` / `composer-card.tsx`, guards in Aave readers, runtime selection |
| chat | `solana-lending-commands.ts` + `commands.ts` (exact EN/PT grammar, authored through the Canvas card's `ADD_CRYPTO_ACTION` / `SET_CRYPTO_ACTION`), Copilot V2 protocol enum, `planSolanaLending`, `compare_lending_markets` tool |
| surfaces | `engine/strategy-spec.ts` Solana member, `strategy-examples.ts`, MCP `simulation.ts`/`execution.ts`, channels `strategy.ts`, `workflow-visual.ts`, agent rollout |
| dashboard | `PositionProtocol`, per-position `lending` view, contextual actions |
| i18n | `i18n/pt-solana-lending.ts`, preserved values |

## 9. Evidence levels

Implemented; tested with deterministic MOCKED fixtures; verified against live Mainnet state (read-only); mainnet transaction execution
**not** verified (requires the wallet owner's explicit action through the reviewed flow with real funds); registry `evidenceMaturity` stays
`null` until a reconciled owner-executed run exists.

**Fixture addresses (data privacy).** The PUBLIC_READ_ONLY fixtures (`packages/reference-compiler/test/fixtures/kamino-mainnet-*.json`,
`jupiter-lend-mainnet-*.json`, `jupiter-lend-official-instructions.json`, `solana-lending-mainnet-replays.json`) hold public on-chain data only:
program, market, reserve, vault and PDA accounts, and a handful of public third-party mainnet wallet addresses (owners of existing Kamino
obligations, signers of finalized public transactions, the replay owners and the official Jupiter Lend SDK's public simulation payer). Those wallets
were chosen only as funded public owners so read-only simulations and decoders have real state to read; no off-chain identity is linked to them,
nothing about them is inferred or recorded beyond the public account bytes, and nothing was ever signed or sent for them. MOCKED and browser
owners are synthetic keys (`createMockedSolanaWallet`: a random disposable ed25519 key per test process; the e2e wallet "Gryloo MOCKED Solana
wallet"). Checked on 2026-11-29: none of the fixture wallet addresses appears anywhere under `apps/reference-dapp/e2e` (`rg -a` over every file,
binaries included), and this build adds no lending PNG baseline there. Removal path: rewrite the fixture (re-record the affected account bytes or
scenario with another public funded owner, or a MOCKED chain seeded with a synthetic owner), update the tests that name the address
(`kamino-lend.test.ts`, the replay suite) and commit the rewritten file. A rewrite removes the addresses from HEAD only: Git history and pushed
PR refs keep the original bytes, and erasing them from history is a separate owner decision. **Owner acceptance item:** the legal basis and
minimization (LGPD/GDPR) for these public pseudonymous fixture addresses, and for the erasure path of lending records via migration 0039.

## 10. Activation notes (owner/operator actions; nothing here is done by this build)

- **Owner deletion of lending runs needs migration 0039.** Until it is applied, a never-authorized Kamino Lend / Jupiter Lend simulation cannot
  be deleted from History (`RUN_DELETE_REFUSED`, its Review data kept). Hosted activation of `GRYLOO_KAMINO_LENDING` / `GRYLOO_JUPITER_LEND`
  therefore requires 0039 applied first: `lending-purge-migrate` on exact schema 38, then the schema-39 least-privilege policy
  ([RELEASE-LENDING-PURGE-0039.md](../deploy/RELEASE-LENDING-PURGE-0039.md), [SCHEMA-COMPATIBILITY.md §31](../deploy/SCHEMA-COMPATIBILITY.md#31-certificate-0039_lending_history_purge)).
- **Release order.** Enable lending only after the API, the worker and the web all run this build. Before a rollback to a build without these
  flows, turn lending off in this order: remove the owner-execution opt-ins (nothing new is signed or sent; observation continues), let every
  SUBMITTING / SUBMISSION_RESULT_UNKNOWN / PENDING lending run settle, then set the flow flags off (with a flow off the worker only postpones its
  observation) and roll back. A build that does not know a flow dead-letters its `reconcile` items (`WORK_PAYLOAD_INVALID`), which neither the sweep nor Admin Support's "Resume transaction check" re-arms (that stop reason is classed as needing an engineering fix), so never leave unsettled lending runs while any component runs such a build; if it happens anyway, the owner re-opening the run in FloFi re-checks the signature read-only (nothing is resent). Details: [ENVIRONMENT.md](../deploy/ENVIRONMENT.md) (lending rows and release order).

## 11. Delivery decisions and surface scope

References written "BUILD §n" or "BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 §n" in code comments and tests point to the owner's BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 specification, not to this document's section numbers (§7
comparison, §8 composition, §9 Chat/Copilot, §10 Dashboard, §11 MCP/Telegram/Developer API, §12 integrity, §13 Solana security, §14
reconciliation), of which this document is the engineering contract.

- **Agent surfaces (BUILD §11 instruction).** `kamino-lending-mainnet` and `jupiter-lend-mainnet` are in `PENDING_AGENT_CAPABILITIES` and
  `AGENT_ROLLOUT_APPROVED` (`domain/agent-rollout.ts`), exactly as the Orca mainnet entry, so MCP, Telegram and the Developer API can author,
  simulate and hand off Solana lending once a deployment enables the flows. Removing an entry withdraws that protocol from every agent surface;
  the Canvas is unaffected. **Owner review:** merging approves agent handoffs of real-funds lending while `evidenceMaturity` is still null; the
  flows stay off until the deployment flags are set.
- **Telegram scope (lead decision, reversible).** Telegram supports lending authoring, Review, the existing wallet-direct native signing and the
  lending **comparison** (public market data). Wallet-specific **position** reads are not offered in Telegram: the only available owner binding
  there is the automation-notification link, which was consented for notifications only; positions stay in FloFi Chat and the Dashboard. WhatsApp
  and Discord gain nothing.
- **Naming the protocol implies Solana Mainnet.** "Supply 100 USDC on Kamino" authors a Solana mainnet-beta step (Kamino Lend and Jupiter Lend
  exist only there in FloFi); test-network wording or another named network is refused, and every proposal and Review states Solana and real funds.
- **In-chat wallet signing.** `kamino-lending` / `jupiter-lend` are native-signing flows (the Solana transfer pattern): a single-step lending
  handoff can be approved directly in Phantom / Solflare with the same exact-bytes, claim, single-send and observation guarantees.
- **FloFi Wallet** is refused for lending before any attempt is prepared (`FLOFI_WALLET_FLOW_NOT_SUPPORTED`); enabling it is a separate decision. BUILD-FLOFI-PRODUCT-FIX
  (P05, 2026-12-21) enabled it: each request is re-derived from the reviewed run before FloFi Wallet signs.
- **Known limitations.** Kamino farm incentives are not read ("not included"); MCP `plan_strategy` supply goals stay Aave V3 (single lending steps
  and the Copilot goal planner support both protocols); a Telegram proposal previews only after a Solana wallet is connected (the Review happens in
  the native signing session or in FloFi); the Jupiter vault oracle price in market reads is simulated with the official SDK's public payer
  (fails closed as unavailable); live lending needs an RPC that serves the two allowlisted `getProgramAccounts` shapes, otherwise Kamino DEFAULT
  Simulate fails closed (`KAMINO_LEND_POSITION_DISCOVERY_UNAVAILABLE`, an explicit position still works), Kamino discovery is limited to vanilla ids
  0..3 and Jupiter vault discovery reports unavailable.

## 12. Final report (2026-11-29)

The pull request, its exact head commit and the CircleCI certification run are recorded in the PR description (this document cannot name its own
commit). Program IDs, markets and official sources: §1–§2.

### Implemented capabilities

| Protocol | Market (registry id) | Supply | Borrow | Repay | Withdraw |
| --- | --- | --- | --- | --- | --- |
| Kamino Lend (KLend V2) | Main Market SOL / USDC / USDT (`kamino-main-*`) | exact | exact | exact, all (owner ceiling) | exact, all |
| Jupiter Lend Earn | SOL / USDC / USDT (`jupiter-lend-earn-*`; never collateral) | exact | — | — | exact, all (redeem) |
| Jupiter Lend Borrow vaults | vault 1 SOL/USDC, vault 2 SOL/USDT (`jupiter-lend-vault-1/2`) | collateral, exact | exact | exact, all (owner ceiling) | collateral, exact, all |

Surfaces: Supply / Borrow / Repay / Withdraw cards with a protocol and market choice on Solana (EVM cards unchanged); deterministic comparison
(§7); reviewed sequences for the BUILD §8 compositions; FloFi Chat / Copilot (EN, PT) for the eight BUILD §9 requests; Dashboard position
discovery (positions opened outside FloFi included) with protocol-native risk and contextual Add supply / Borrow / Repay / Withdraw; MCP
(ChatGPT, Claude), Telegram (authoring, comparison, Review, wallet-direct native signing; positions not read there, §11) and the Developer API
through the existing capability, strategy, simulation and handoff contracts (no new endpoint, OAuth or authentication).

### Evidence levels

- **Implemented:** both protocols, every operation above.
- **Tested with deterministic fixtures:** MOCKED closed-replay chains and loopback harness; PUBLIC_READ_ONLY mainnet account and transcript
  fixtures replayed offline (`solana-lending-mainnet-replay.test.ts`, strict request matching, exact Review incl. `messageHash`).
- **Verified against live Mainnet state (read-only, 2026-11-29):** live market reads of all pinned markets and the comparison (supply USDC:
  Kamino 4.08% base APR ranked over Jupiter Lend Earn 3.95% with its 0.26% incentive shown separately; borrow USDC against SOL: Jupiter Lend vault 1
  4.99% over Kamino 5.62%); `simulateTransaction` (sigVerify off, nothing signed or sent) of FloFi-built transactions for public funded owners
  accepted by the live programs: Kamino USDC borrow against an obligation opened outside FloFi (90,746 CU), Kamino SOL supply opening an obligation
  (slot 475,357,434) and with an existing empty wSOL account (475,357,459), Jupiter Lend Earn SOL supply (75,118 CU), Jupiter Lend vault 1 SOL
  supply opening a position (475,357,478) and withdraw from an existing position (475,357,510); correct refusals for an ambiguous owner, a position
  beyond FloFi's 2× margin and insufficient balance. Three adapter defects found this way were fixed and re-verified (§5).
- **Mainnet transaction execution verified:** **no.** No real transaction was signed or sent by this build.
- **Awaiting wallet-owner acceptance:** an owner-executed, reconciled mainnet run per protocol through the reviewed wallet flow with real funds
  (registry `evidenceMaturity` stays `null` until then).

### Certification (local, on the final commits; CircleCI is the authority)

`pnpm check` (typecheck, lint, build, schema drift, unit tests: 903 files / 11,832 tests, on 86c70907); governance-lite and its unit tests; 336 CI script tests;
`agent_guard.py check`; dependency security (no dependency change); PostgreSQL suites on a disposable loopback PostgreSQL 18 (1,135/1,136, the one
pinned tool count updated for the new read-only Copilot tool, then 5/5); browser profiles in an isolated loopback namespace: solana-lending-cards
(new), solana-transfer-ux, review-execute-recovery-components, solana-wallet-refusal, supply-provenance, canvas-corrections,
unsafe-lending-simulations, copilot-solana passed; copilot-learning and mcp-in-chat need PostgreSQL on 5432 inside the namespace and were left to CI.

### Specialist reviews

flofi-lending, flofi-security, flofi-wallet-execution, flofi-workflow, flofi-protocol-integrations, flofi-infrastructure-ci, flofi-chat,
flofi-mcp, flofi-channels, flofi-developers, flofi-frontend-ux, flofi-data-privacy, flofi-admin-analytics: no blocker; every confirmed finding was
fixed (or documented where noted). flofi-security, flofi-wallet-execution, flofi-workflow, flofi-data-privacy and flofi-admin-analytics re-reviewed
the final code (their last findings fixed in the last two commits); the others reviewed earlier commits and their findings are fixed and covered by
tests. Not invoked, owning no changed file: flofi-automations, flofi-bridge, flofi-liquidity, flofi-payments-billing, flofi-swap,
flofi-transfer-payments. Once, four reviewers ran at the same time (the limit is three).

### Database

No shipped migration. Optional operator migration **0039** (`lending_history_purge`, §10) lets an owner delete never-authorized lending
simulations; applied by no deployment.

### Owner decisions and actions

1. Approve or revert the agent-rollout entries (§11) — merging approves agent handoffs of real-funds lending once the flags are set.
2. Telegram position reads stay off unless the owner approves a dedicated consent for the notification link (§11).
3. Kamino "repay all" passes the owner's ceiling (approved 2026-11-29); Jupiter vault deposits / exact paybacks ask amount − 1 (owner rule).
4. Activation (§10): every consumer on this build → 0039 rehearsal and application → least-privilege policy → `GRYLOO_KAMINO_LENDING` /
   `GRYLOO_JUPITER_LEND=live` → separately the owner-execution opt-ins. Live lending needs an RPC that serves the two allowlisted
   `getProgramAccounts` shapes and a history-complete ledger.
5. LGPD/GDPR acceptance for the public fixture addresses and the lending-record erasure path (§9).
6. Owner-executed mainnet acceptance runs (above).

### Limitations (documented, not silent)

Kamino farm incentives not read; MCP `plan_strategy` supply goals stay Aave V3; FloFi Wallet cannot sign lending; a FULL withdraw tolerates at most
1 bp of chain-clock lag; absence of a dropped transaction relies on the RPC's signature history (§5 security notes); the theoretical cluster-halt
case for a Jupiter vault "repay all" (§5).

### Unrelated functionality

Aave V3 contracts, linter and compiler (zero-line diff), swap, bridge, transfer, liquidity, Orca, Raydium and Jupiter Swap execution, fee policy,
billing, authentication, wallets and accounts, navigation, CI providers and dependencies are unchanged. Aave readers only gained guards that return
null for Solana lending nodes; a few pinned tests changed because the capability truth, migration chain or tool count grew (each stated in its commit).
One unrelated test fix: `e2e/privacy-notice.spec.ts` polls the privacy-notice cookie instead of reading it once, because the page's
`document.cookie` write reaches the browser cookie store asynchronously (a pre-existing CI flake, seen on main 47f142ec and on this PR).

# BUILD-PRIVACY-009 — Cloak operational readiness (staging)

Base `origin/staging` `0591a4570fb67d800a616eb6d844fe1a5105958d` (PRs #310, #311, #312). Target: `staging`.
No dependency, lockfile, license scope, migration, production setting, CI stage or ordinary signing rule changes.
No transaction was built, signed or broadcast by this build. Every Mainnet financial outcome remains the owner's to execute.

## P01 · Reported unlock failure: root cause

Report: an external Wallet Standard wallet (shown as "other") approved both account signatures, then FloFi showed
"The private balance is unavailable right now". That text is the `CLOAK_BALANCE_UNAVAILABLE` code, which only
`scanAccount` produced, and only after both signatures passed local Ed25519 verification and derived the same key.
`scanAccount` collapsed every failure into that one code.

Two independent defects, both reproduced:

1. **The browser could not read Solana at all.** Every Cloak read went from the browser to
   `https://api.mainnet-beta.solana.com`. On 2026-12-18 that endpoint answered **HTTP 403 `Access forbidden`** to every
   request carrying an `Origin` header: `getGenesisHash`, `getSlot` and `getMultipleAccounts`, for any origin tried
   (`https://staging.flofi.xyz`, `https://flofi.xyz`, `http://localhost:3000`, `https://example.org`). The same requests
   without an `Origin` succeeded. The CORS preflight succeeds, so the browser sees a readable 403 for each request. The scan's
   first read (`getGenesisHash` in `inspectCloakMainnet`) failed, so every unlock ended in "unavailable". Prepare,
   deposit, withdraw, swap and reconciliation read the same endpoint and could not work either. FloFi's other Solana
   features were unaffected because they read Solana on the server (`server/solana-rpc.ts`).
2. **Every funded account would have been refused anyway.** `totalRecovered` refused the whole balance if any note's
   leaf was `>= cursor.trees[mint].frontier.nextIndex`. In SDK 0.2.26 that frontier is the leaf stream up to the cursor's
   resume page, `floor(complete_pages / 8) * 8`, not the verified tree. Live Mainnet index on 2026-12-18 had 5 pages
   (4,857 items, 1.54 MB), so the resume page and every pool's frontier were **0**: any owned note made the balance
   "unavailable". It also refused globally on conditions the SDK documents as non-fatal (`skipped`, `conflicts`,
   `dropped`, `warnings`, an empty index), which a single public index entry could trigger for every user.

Hypotheses checked and excluded: CSP (the policy allowed the endpoint; the endpoint refused), SDK incompatibility
(the pinned SDK recovered the live index from a non-browser client), stale index state (no skipped or conflicting entries,
`mismatch: false`), and wallet signature behavior (the observed code is only reachable after signature verification).
Load-balanced RPC lag (`minContextSlot`) is a real secondary risk on the fixed path and is retried (P02).

## P01/P02 · Fix

- **Same-origin RPC route** `POST /api/privacy/solana-rpc` (`server/cloak-rpc.ts`). It forwards one JSON-RPC request to the deployment's server-side
  Solana RPC (`GRYLOO_SOLANA_RPC_URL`, else the registry's public endpoint, which serves non-browser clients). It reuses `solanaRpcOverride` and
  the execution pause. The route answers 404 unless the request is a signed-in staging session (`currentPrivacyScope`) and the call is
  same-origin. It accepts no batches. Allowed methods: the 14 the pinned SDK's deposit, send, withdraw, swap, fee, recovery and settlement paths
  use, with bounded shapes. There is no program scan, signature history, airdrop or filter. `sendTransaction` relays only bytes the owner's
  wallet already signed, and only when they invoke the Cloak program or only build its deposit lookup table (ALT, ComputeBudget, System).
  It is sent once and refused while `FLOFI_EXECUTION_PAUSED` is set. `simulateTransaction` follows the same transaction policy.
  Reads get two 10 s attempts (5xx/transport only) and a submission one 20 s attempt, inside the 30 s function limit. A rate limit is not
  retried at the route. Each account has a budget of 240 requests per minute per instance. Nothing is stored or logged (a test asserts no
  console output), the upstream response is relayed byte for byte (exact u64 lexemes), and errors are codes only.
- **Pause before any prompt.** Private sends, withdrawals and swaps are submitted by Cloak's relay, not through the route. Every
  operation therefore asks `cloakExecutionGate` (staging session and `FLOFI_EXECUTION_PAUSED`) before it records anything or opens a
  wallet prompt.
- **Browser** (`privacy/rpc.ts`): every Cloak RPC client points at that route. `retryRead` retries safe reads only (transport, rate limit,
  `minContextSlot` not reached), never a submission or a prompt. CSP for `/app` and `/app/dashboard` no longer lists the public RPC.
- **Scan privacy is unchanged.** Discovery still sends exactly one identical read of the three public tree accounts per scan. Every other
  method on the scan connection is refused. Owned nullifiers never leave the browser during a scan.
- **Acceptance aligned with the SDK trust model** (`privacy/recovery.ts`). A returned note opened under the account's keys, reproduces its
  commitment under the account's owner key and sits at a chain-authenticated leaf. Spends keep the SDK's on-chain nullifier preflight.
  Still refused: a pool tree missing or disproved by the chain (`CLOAK_TREE_UNVERIFIED`), and any note that is not a canonical, owner-held,
  known-mint note with a unique commitment and leaf (`CLOAK_BALANCE_UNVERIFIED`). Legacy-exposed notes are reported, never counted.
  An empty verified account shows **zero**.
- **Stage diagnostics.** Unlock: `CLOAK_SIGNATURE_REJECTED | _FAILED | _INVALID | _NONDETERMINISTIC`, `CLOAK_STORAGE_UNAVAILABLE`,
  `CLOAK_ACCOUNT_CONTINUITY`, `CLOAK_JOURNAL_UNAVAILABLE`, `CLOAK_SESSION_CHANGED`. Scan: `CLOAK_RPC_UNAVAILABLE`, `CLOAK_TREE_UNAVAILABLE`,
  `CLOAK_NETWORK_MISMATCH`, `CLOAK_POOL_MISMATCH`, `CLOAK_INDEX_UNAVAILABLE | _UNREACHABLE | _INVALID | _BEHIND`,
  `CLOAK_SCAN_TIMEOUT | _INTERRUPTED`, `CLOAK_TREE_UNVERIFIED`, `CLOAK_BALANCE_UNVERIFIED`. Portfolio and Chat show a plain message plus
  "Stage · <stage> · <code>". No signature, key, note, balance, address or payment value is logged or sent.
- **Retry without re-signing.** If only the scan fails, the account stays unlocked (same idle, wallet-change and page-hide locks) and Refresh
  retries the scan. Balances from an earlier scan are never shown as current after a failed one. Composers require a fresh scan.
- **Recovery.** A head behind this device's cursor (stale CDN edge) is retried once with the same cursor. At unlock and refresh, every
  open operation gets one status read. Before this build, a 30-read loop under a 20 s abort could fail the whole unlock. The operation
  just executed keeps the long finality wait. A failed read never decides an outcome: the record stays `UNCERTAIN` and its inputs stay
  reserved. A concurrent reconciler (another tab, device or Refresh) no longer turns a submitted operation into an error: the stored
  state wins.
- **Defense in depth.** A returned note at or past the finalized on-chain leaf count is shown as pending verification, never counted or
  offered for spending. The SDK already returns only notes below the chain-authenticated prefix.

## Privacy trade-off for owner decision

The note-index scan keeps its privacy property: one read, identical for every user. The **operations** now reach FloFi's server,
tied to the signed-in session:
- the owner's public balance;
- the SDK's spend-time nullifier preflight;
- the relay signature's status.

FloFi's server (and any log drain or APM on that function) could therefore link a FloFi account to its Cloak spends. Amounts and private
recipients are still not revealed: they are not on chain. Before this build these reads went, unworkably, from the browser to a
third-party RPC tied to the person's IP. The code stores and logs none of it.

Alternatives for BUILD-PRIVACY-010:
- serve the per-user reads from a CORS-capable provider directly in the browser with a browser-scoped key;
- confirm that no Vercel log drain or tracing captures `/api/privacy/*` on staging.

Until that decision, record this processing in the privacy review.

## P07 · Performance

| Measure (2026-12-18, live Mainnet index, non-browser client) | Before | After |
| --- | --- | --- |
| Unlock → balance in a browser | Never completed (403 on first read) | One index download + 1 tree read |
| First scan of the full index (5 pages, 4,857 items, 1.54 MB) | n/a | 2.1–2.2 s |
| Network identity check | Every scan | Once per page load, plus one `getSlot` floor per scan |
| Resume from sealed cursor | Not persisted | 1.1–1.6 s; still 5 pages today |

The cursor (sealed under the account keys, device-only, never synced, cleared by "Delete Cloak records") resumes from the SDK's
8-page-aligned page. With fewer than 8 complete pages that page is 0, so **it gives no download saving yet**. It starts saving
once the index passes 8 complete pages. Bundle size, SDK chunk loading and proof time were not re-measured. The SDK still loads
only behind the existing lazy imports, and proving was not exercised (no transaction built).

## P03 · Wallet compatibility (actual)

| Wallet | Unlock / balance | Deposit | Private send, withdraw, swap | Verified with a real wallet |
| --- | --- | --- | --- | --- |
| Phantom, Solflare, Backpack, other Wallet Standard wallets with `solana:signMessage` and `solana:signTransaction` (legacy + v0) | Implemented; fixed by this build | Implemented | Implemented | **No** (owner acceptance) |
| Wallets signing an off-chain message envelope instead of the raw message | Refused, `CLOAK_SIGNATURE_INVALID` | — | — | No |
| Wallets with non-deterministic message signatures | Refused, `CLOAK_SIGNATURE_NONDETERMINISTIC` | — | — | No |
| FloFi Wallet (Privy), desktop and mobile | Implemented (message-only mode, BUILD-PRIVACY-008) | **Unavailable**: its transaction signing accepts only server-reviewed FloFi runs; SDK-built deposit bytes have no such context | Implemented | No |
| Hardware wallets without message signing | Unsupported (account is derived from a message signature) | — | — | — |
| Mobile app switching (MWA) | No visibility abort since 003; locks on unload, wallet change, idle | Same | Same | No |

The reported "other" adapter label is only the wallet's display classification. Any wallet that reached two approved
signatures hit the shared root cause above. Completing FloFi Wallet deposits needs a reviewed managed-signing context for
Cloak deposit bytes (program, accounts and amount checks), which is not added here.

## P04 · Financial operations (Solana Mainnet, SOL/USDC/USDT)

| Operation | Implemented | Engineering evidence | Executed on Mainnet |
| --- | --- | --- | --- |
| Balance (spendable, in flight, pending verification) | Yes | Real SDK recovery against SDK-encoded pages; live index, fresh account → verified zero | Read-only only |
| Deposit (min 0.01 SOL / 1 USDC / 1 USDT) | Yes; RPC path fixed | Route allowlist and transaction policy unit tests | **No: owner** |
| Private send (`cloak_` address) | Yes; RPC path fixed | Existing digest/batch tests | **No: owner** |
| Withdraw (amount or Max) with live PoolConfig fee | Yes; fee read now retried, `CLOAK_FEE_UNAVAILABLE` | Existing | **No: owner** |
| Swap private SOL → public USDC/USDT, proof-bound minimum | Yes | Existing; quote needs staging `JUPITER_API_KEY` | **No: owner** |
| Batch / payroll (≤ 50, independent outcomes) | Yes (005) | Existing | **No: owner** |
| Reconciliation, interrupted recovery, refunds | Yes (003/008); hardened read failure path | Existing + this build | **No: owner** |

## P05/P06 · Product, payroll and automations

Unchanged from BUILD-PRIVACY-003–008: Portfolio, Chat (EN/PT, no Canvas needed), Canvas private panel, encrypted history, Telegram/MCP
handoffs, batches and payroll, and review-only private schedules (no unattended execution: Cloak offers no delegated spend authority).
This build fixes what blocked them: every one depended on the unlock and RPC path above. Chat now shows the failure stage and a Refresh
action, where it previously showed only the unlock button again. Unlimited public/private interleaving and unattended private execution
remain unsupported, as recorded in 008.

## P08 · Certification

- New suites: `app.privacy.recovery` (real SDK `recoverNotesFromIndex`: funded account with its note past the cursor frontier, empty
  account → zero, cursor resume, reserved notes, 403 → `CLOAK_RPC_UNAVAILABLE` without a retry storm, relay 503, unauthenticated tree →
  `CLOAK_TREE_UNVERIFIED`) and `app.server.cloak-rpc` (gate, origin, allowlist, shapes, retries, sendTransaction policy, execution pause,
  exact relaying). Updated `app.privacy.foundation` (acceptance rules) and `app.accounts.account-csp`.
- Operator-only live evidence: `apps/reference-dapp/src/privacy/recovery.live.test.ts` (`FLOFI_CLOAK_LIVE=1`; excluded from CI) runs the
  browser scan through the real route handler against Mainnet. It passed on 2026-12-18.
- Not covered: no CI browser job runs the staging Cloak variant with a wallet. The staging bundle remains certified by
  `scripts/cloak_bundle_check.py`. A browser suite needs a staging-variant build in a browser job plus loopback fixtures for
  `api.cloak.ag`; recorded as a coverage gap.

## Environment

No new variable is required. Recommended for staging: set `GRYLOO_SOLANA_RPC_URL` to a provider RPC (the same one the Portfolio uses on
staging, if any). Without it, Cloak reads use the public endpoint from Vercel's servers, which is rate-limited. No migration; 0043–0045 unchanged.

Migration divergence for BUILD-PRIVACY-010: staging `0045` is `privacy_journal` while main `0045` is `flight_followups` (Admin V2,
PR #330). Neither ledger nor any applied file was modified here. Controlled integration with main belongs to BUILD-PRIVACY-010.

## Specialist review (advisory)

Three read-only reviewers were run: flofi-security, flofi-data-privacy and flofi-wallet-execution. All found no added signing
authority and no secret reaching the server.

Fixed:
- unlock-time reconciliation wait (medium);
- concurrent-reconciler error;
- pause coverage for relay-submitted operations;
- simulation relay;
- route time budget and 429 multiplication;
- per-account budget;
- cursor retention (now its own database, deleted with the records);
- FloFi Wallet rejection code;
- chain leaf-count defense;
- comments that overstated the route's privacy.

Accepted and documented:
- the session ↔ spend linkage above (owner decision);
- `sendTransaction` accepts Cloak transactions carrying other instructions, because the relay-supplied risk-quote instruction's program is
  not pinned in SDK 0.2.26. The bytes are owner-signed, so no authority is added;
- a deposit the route refuses after signing stays `UNCERTAIN` (fail-closed) until the person deletes the records. The pause is now
  checked before signing.

## Owner Mainnet acceptance (staging)

Categories: **implemented** (code present), **engineering-certified** (CI + suites above), **real-wallet verified** (none yet),
**awaiting owner execution** (every financial operation).

1. Open `/app` on the staging Preview at the certified commit. With an external wallet, unlock (two prompts). Expect a balance (zero if
   unfunded) or a stage line. Report the stage line if anything fails.
2. Repeat with Solflare or Backpack, then FloFi Wallet (unlock only), on desktop and mobile.
3. Deposit 1 USDC. Confirm the two wallet prompts, the finalized state and the refreshed private balance.
4. Withdraw a small amount to the same wallet. Compare the received amount with the Review.
5. Private send to a second account's `cloak_` address. Confirm receipt there after Refresh.
6. Swap a small SOL amount to USDC (needs `JUPITER_API_KEY`). Confirm public USDC and private SOL change.
7. Two-payee batch; reload during an operation; confirm reconciliation and no second submission.
8. Ask the chat "Deposit 1 USDC into my private balance" and "saldo privado". Check the Telegram/MCP links carry no financial fields.
9. Delete Cloak records, unlock again, confirm recovery.

Production and `main` are untouched: no merge, deployment, production configuration or main-branch change.

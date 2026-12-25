# BUILD-BITCOIN-WALLET-005: native Bitcoin wallets, batches, fees and recovery, with two orchestration residuals

Branch `build/bitcoin-wallet-005`, from `origin/main` `288d674e` ([BUILD-FLOFI-PRODUCT-FIX-010](BUILD-FLOFI-PRODUCT-FIX-010.md) included). Scope is P01 to P10 of the
owner's request and nothing else. No new dependency, service, bridge provider or network. Fees, custody, permissions and every signing confirmation are as they were. Paths
are relative to `apps/reference-dapp/src`.

Pull request: [FloFi-xyz/FloFi#368](https://github.com/FloFi-xyz/FloFi/pull/368). CircleCI `governance` and `certification` on its last commit certify this build; that commit
is the certified HEAD, and no local result here stands in for it.

## 1. Status

| | Item | State | Where |
|---|---|---|---|
| P01 | One Bitcoin wallet adapter | Done. UniSat moved behind it unchanged. Account linking, UTXO classifier, reservations, planner, broadcaster and reconciler are the existing ones | `components/dashboard/bitcoin-connectors.ts`, `server/bitcoin-wallet/ownership.ts` |
| P02 | Xverse and Leather | Done against their published provider APIs, with no SDK added. Live extensions not exercised (section 6) | same |
| P03 | Script types | Done: P2WPKH kept, P2SH-P2WPKH and Taproot key path added | `server/bitcoin-wallet/owner-script.ts`, `sighash.ts`, `signed-transfer.ts` |
| P04 | Native BTC Batch Payment | Done on the existing Batch Payment operation: 2 to 8 recipients, one transaction | `packages/workflow-contracts/src/batch-payment.ts`, `server/bitcoin-wallet/transfer-plan.ts` |
| P05 | Network fees | Done: Economy, Standard, Priority, or 1 to 10,000 sat/vB | `domain/bitcoin-fee.ts`, `components/dashboard/bitcoin-fee-picker.tsx` |
| P06 | RBF and CPFP | Done for FloFi's own native transfers. Relay deposits refused | `server/bitcoin-wallet/transfer-service.ts` |
| P07 | Portfolio | Done on the existing snapshot for the page, the chat and Telegram. MCP and profit or loss are limits (section 5) | `domain/bitcoin-holdings.ts`, `server/portfolio-web.ts` |
| P08 | Existing surfaces | Done. Coverage in section 3 | |
| P09 | Solana key leak | Fixed at the shared boundary | `domain/exported-keys.ts` |
| P10 | Stranded Telegram turns | The schedule did not exist. It is now declared; it runs once the owner sets one secret (section 4) | `apps/reference-dapp/vercel.json` |

Reused, not rebuilt: receiving, confirmed balance and history (BTC-001 to 004), Relay route matrix and its gates, automations and Guardian, durable reconciliation (366),
the agent's guided tools (365), the channel dispatch, its lease and its idempotency.

## 2. Wallets, scripts and recovery

| Wallet | How it is reached | Address FloFi uses | Signs |
|---|---|---|---|
| UniSat | `window.unisat` | The active one: `bc1q`, `3` or `bc1p` | PSBT |
| Xverse | `XverseProviders.BitcoinProvider` | The payment address, never the Ordinals one | PSBT, each input named |
| Leather | `LeatherProvider` | The Native SegWit payment address, never the Taproot one kept for Ordinals | PSBT, each input named |
| FloFi's own (Privy) | | Receives only: its SDK offers no reviewed PSBT signing | Refused |

| Source | Send | Batch | Bridge from Bitcoin | Raise the fee | Kept with the account |
|---|---|---|---|---|---|
| P2WPKH `bc1q` | Yes | Yes | Yes | Yes | Yes |
| P2SH-P2WPKH `3` | Yes | Yes | Yes | Yes | After migration 0049; until then per browser session |
| P2TR key path `bc1p` | Yes | Yes | Yes | Yes | After migration 0049; until then per browser session |
| Any other script, multisig, script path | Refused | Refused | Refused | Refused | No |

| Recovery | When it is offered | What it keeps |
|---|---|---|
| RBF | FloFi's own unconfirmed transfer, replaceable, with change that can pay, nothing built on it | Same inputs, same recipients and amounts. Only the change is less |
| CPFP | The transfer is in the mempool as signed and its own change is unspent | Spends only that verified change, back to the owner |
| Send again | A version the network did not take | The same signed bytes |
| None | Relay deposits, confirmed or conflicted transfers, no change, evidence that cannot be read | The reason is said |

Every version of a payment spends the same inputs, so at most one can confirm. Each needs its own Review and wallet approval; nothing signs, raises or replaces by itself.
Evidence is read at Review, before the wallet opens and before the one broadcast. An indexer that merely answers "unconfirmed" is not evidence: Esplora says that of
transactions it never saw, so the bytes must be served. A missing answer never means that nothing was sent.

## 3. Where a person finds it

| Surface | Send one | Batch | Choose the fee | Raise the fee | Balance parts |
|---|---|---|---|---|---|
| Wallets (Bitcoin panel) | Yes | Shows it | Yes | Yes | Spendable, reserved |
| Portfolio | | | | | Confirmed, waiting, spendable, reserved, protected |
| Chat | Yes | Yes | Yes | Yes | Same, when asked about bitcoin |
| Canvas | Yes | Yes | In its Review | In its Review | |
| Approval link | Yes | Yes | Yes | Yes | |
| Runs and receipts | Yes | Every payment | Yes | Links the versions | |
| Telegram | Prepares; signed in FloFi | Prepares; signed in FloFi | Answers: in FloFi | Answers: in FloFi | Confirmed and waiting |
| MCP, Developer API | `transfer` | `batch_payment` on `bitcoin` | Chosen by the owner in the Review | Owner only | Not read (section 5) |

Chat evaluation: the existing guided tool gained closed fields for a list of payments, a fee and "raise the fee". The agent never fills an amount, address or rate nobody wrote.
Gap: it does not edit a Bitcoin step already on the Canvas; the person edits the card.

## 4. The two residuals

**P09.** A Solana secret key and a transaction signature are both 64 bytes, and nothing in the text tells them apart. The earlier rule looked at the last byte and let 129 of
2,000 generated keys through. Now:

- Every unbroken run that long is withheld, on the agent and non-agent paths, in both provider adapters, in history and in Telegram's store.
- A key written in pieces is recognised by its own proof: its second half is the public key of its first. This covers halves, small groups and invisible separators. A text
  made to need hundreds of such proofs is withheld from there on.
- Addresses, lists of them and hashes stay as they are. A private Cloak address (`cloak_…`, 69 bytes) is still taken by the chat, which reads it on the page; before a provider
  it is withheld like any long run. FloFi names a transaction to a model by its structured context, never by a raw signature.
- Evidence (`domain/exported-keys.test.ts`): 2,000 generated keys recognised, including the class that failed; for that class, no 12-character piece of a key is in the request
  either provider receives. Fixtures are generated in the test and hold nothing.
- The last check, before a provider, reads what the conversation and the tools said. FloFi's own fixed instructions and tool list, most of each request, are not read again.
- Limit: a key whose halves are sent in two separate messages, or joined by whole words, is not recognised.

**P10.** `/api/channels/dispatch` existed with its bearer, lease and idempotency, and nothing called it in production. One path was added: a Vercel cron, once a minute. The
Railway worker does not sweep the channels, and a test keeps it so. Evidence:

- `channels/core/dispatch.pg.test.ts` (PostgreSQL): a turn whose processing was lost runs on the next sweep, once, in order, with no other message; the sweep after it finds
  nothing; concurrent sweeps send each message once; a wrong bearer gets `401`, and without the digest there is no endpoint.
- A sweep takes only a message that has waited ten seconds, so a new one stays with its webhook, which has five minutes for it where a sweep has one. An approval link still
  being written is left to its own turn.
- `channels/dispatch-schedule.test.ts`: the declared schedule, method and time limit.
- Vercel accepted the per-minute schedule when it built this branch. The hosted run itself is only visible in Production.

## 5. Limits, said as they are

- **The chat's Bitcoin tool was reworded, not tested on a live model.** Several payments and a fee had to fit the size its requests already allow, so its descriptions are
  shorter, with the same rules. What each field accepts is checked by code as before.
- **MCP does not report a Bitcoin balance.** Its consent names wallets one by one and has no Bitcoin one. Widening it is a consent change of its own.
- **No profit or loss for Bitcoin.** FloFi has no verified cost basis, and the page says so.
- **Spendable, reserved and protected** appear on the web only, and only when they were read in time. A part that was not read is left out, never shown as zero.
- **MCP quotes a bridge from Bitcoin** only for a linked `bc1q` wallet. Other types are quoted in FloFi, where their key is proven.
- **A bridge approval can still be quoted and signed again after it was paid**, as before this build. Native transfers no longer can. Closing it needs a rule for refunded
  orders, which is the bridge's own scope.
- **Raising a fee needs change.** A transfer of the whole balance has none, so FloFi refuses; if the owner's wallet raises it instead, FloFi follows what was really paid.
- An approval holds at most 16 runs. Estimates of a transfer no longer count, and quotes of a bridge leave room for the one that is signed.

## 6. Evidence, and what it does not show

Simulated (this build): disposable keys sign real PSBTs for the three script types; stand-ins answer as the three wallets' published APIs; Esplora is in memory. The chain,
the wallets, Relay and the classifier are never live in a test. Two things were read from outside: the wallets' official packages and documentation, and how two public
Esplora indexers answer for an unknown transaction.

Not shown by any of it: a real extension or a Ledger behind Xverse; relay of a real replacement or child; a Mainnet broadcast; a real model choosing the new chat fields.

**Owner acceptance on Mainnet, small amounts.** In this order, stopping at the first surprise:

1. UniSat: send about 5,000 sats to an address of yours. This is the path that existed before this build.
2. Xverse: connect, check that the address is the payment one, send about 5,000 sats. With a Ledger, repeat.
3. Leather: the same.
4. A batch of two small payments to addresses of yours.
5. Send at Economy, then raise the fee before it confirms. Only one version must confirm.
6. After the cron runs: a long question in Telegram gets its answer without a second message.

## 7. Reviews

One round, while the code was being written, three reviewers at a time: flofi-security, flofi-wallet-execution, flofi-workflow, flofi-transfer-payments, flofi-data-privacy,
flofi-channels, flofi-chat, flofi-frontend-ux, flofi-bridge, flofi-mcp (with the Developer API) and flofi-infrastructure-ci. Every finding was checked in the code before it was
fixed, and each fix has a regression unless section 5 says it is left as it was. The ones that mattered most:

- An approval for one payment could be signed for a list with the same first recipient and total.
- An approval already paid could be paid again, from other coins or another tab. Now it has one place, taken before any wallet is asked.
- "Unconfirmed" from an indexer was read as "in the mempool" for a transaction nobody had.
- A payment that another transaction had made was reported as cancelled, with a new request as the next step.
- A changed Review could still be authorized on the server for ten minutes.
- After a declined fee raise, a card for one payment could open its form again while that payment was on its way.
- A partner was told a payment failed when the owner's wallet had made it with another fee.
- After a lost answer, a bridge card offered a second deposit while the first was on its way.
- A key broken into halves, or by characters nobody sees, still reached the provider; and two Bitcoin addresses on two lines were taken for a key.
- With a sweep every minute, one could take a message its webhook had just recorded and give it a fifth of the time.

Not asked, with the reason: flofi-swap, flofi-lending and flofi-liquidity (nothing of theirs changed), flofi-payments-billing (no fee, price or provider payment changed),
flofi-admin-analytics (one operator command, reviewed with the migration), flofi-automations (wording and one read, reviewed with privacy and channels),
flofi-protocol-integrations (the snapshot's new facts, reviewed with privacy).

## 8. For ReleaseOps, after the merge

Nothing here was changed by the build. Secrets are the owner's alone.

1. **Order.** Merging publishes the web, the API and the worker. While they differ, the older API refuses a batch, a chosen fee and a raise; it never pays them differently.
2. **P10, required for it to work.** On Vercel Production: `CRON_SECRET` (a random value, at least 16 characters) and `FLOFI_CHANNEL_DISPATCH_TOKEN_SHA256` (its SHA-256).
   `channels-admin.ts dispatch-token` makes both. The digest is exactly 64 hex characters: a malformed one (quotes included) switches the whole channel off, webhook included. After the redeploy, `/api/channels/health` with the bearer must
   answer `200`. If the digest is already set for another token, set `CRON_SECRET` to that same token. Then redeploy and look at Cron Jobs:
   the answer must be `200`. Steps: [CHANNELS-OWNER-E2E.md](../deploy/CHANNELS-OWNER-E2E.md) section 8.
3. **Migration 0049, optional.** It keeps `3` and `bc1p` wallets with the account, which Telegram's balance and BTC sale automations need. Only after web, API and worker run this
   build, on schema 48, with a backup: `bitcoin-wallet-link-types-migrate`. Until then, connecting a `3` or `bc1p` wallet removes the account's earlier `bc1q` link, so its BTC sale
   automations and Telegram's bitcoin balance stop until a `bc1q` wallet is connected again: apply it soon after the release if either is in use. No new grant. Rollback only to builds that accept 49.
   [SCHEMA-COMPATIBILITY.md](../deploy/SCHEMA-COMPATIBILITY.md), last section.
4. **Unchanged.** `GRYLOO_BITCOIN_TRANSFER`, `GRYLOO_BITCOIN_TRANSFER_OWNER_EXECUTION`, `GRYLOO_BITCOIN_ORIGIN_BRIDGE` and the classifier key keep their meaning. No new variable.

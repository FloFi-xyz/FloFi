# Scheduled Solana payments: turning them on

[ADR-0014](../adr/ADR-0014-solana-presigned-payments.md) says what this is and what enforces each limit. This page is what the owner of the deployment does. Nothing here is done by a build, a PR or CI. Until every step is done nothing is offered and
nothing is sent.

## Steps, in this order

1. **Deploy** the certified build on web, API and worker. Nothing changes.
2. **Database.** Back up, then run `admin-cli scheduled-payments-migrate` with the migration role on schema 51 ([0052](SCHEMA-COMPATIBILITY.md#scheduled-payments-0052)), and the updated [privileges policy](DATABASE-LEAST-PRIVILEGE.md).
3. **Key.** `openssl rand -base64 32`, straight into the secret store of the API and the worker as `FLOFI_SCHEDULED_PAYMENTS_KEY`. The same value on both, never on the web server, in a file, a ticket or a chat.
4. **RPC.** `GRYLOO_SOLANA_RPC_URL` (https, the deployment's own provider) on the API and the worker. There is no public one to fall back to.
5. **Worker first**: `FLOFI_SCHEDULED_PAYMENTS=enabled`. Its log says `scheduled_payment.worker_enabled`. If it says `scheduled_payment.worker_disabled`, the reason names the variable, or the missing migration.
6. **Then the API**: `FLOFI_SCHEDULED_PAYMENTS=enabled`. The web server needs no variable. The section "Scheduled payments on Solana" appears on Automations for a Solana wallet. Never the API without the worker: plans would be signed and nobody would send them.
7. **One real plan, by the owner**, with a small amount: two payments a day apart, from Phantom, then Solflare, then FloFi Wallet. Check the deposit, the first payment, pause, resume, and cancel with the deposit back.

**Your decision, before step 5: privacy.** The notice has to say that FloFi keeps payments the person signed, encrypted, until they are due, and the plan itself (addresses, amount, dates) while its deposits are out and for
90 days after it is over. The 90 days are `KEPT_DAYS` in `src/scheduled-payments/runner.ts`: change them if your policy says another period. Deleting a FloFi account erases the signed payments of that account and of the
wallets linked to it. A plan made without an account belongs to its wallet alone.

## Stopping

- Everything FloFi sends, at once: `FLOFI_EXECUTION_PAUSED` on the worker and the API. Payments wait inside their windows and are missed after them. It also holds the
  transaction with which owners void their payments and take deposits back: cancelling still erases FloFi's copy at once. If signed payments may have leaked together with the key, do not leave this pause on.
- Only this: unset `FLOFI_SCHEDULED_PAYMENTS` on the API first, then on the worker. Never the worker alone: people would go on signing payments nobody sends. Plans that are open cannot be cancelled in FloFi while the API has it off, so tell
  their owners first. Their deposits are theirs: any tool
  that withdraws from a nonce account under the owner's authority returns them.
- Do not change or lose the key while plans are open. Payments sealed with another key are not made (`SCHEDULED_PAYMENT_KEY_CHANGED`); no money is lost, and their owners cancel and sign again.

## What to watch

`scheduled_payment.step` with `MISSED`, `FAILED` or `UNCERTAIN`, and any `SCHEDULED_PAYMENT_*` or `NETWORK_UNAVAILABLE` code. The lines have the plan's id and place, never an address, an amount or a transaction.
`UNCERTAIN` is a payment that was sent and never seen again by the RPC, 24 hours after its window: look at its signature on the explorer before telling anyone it was not made.

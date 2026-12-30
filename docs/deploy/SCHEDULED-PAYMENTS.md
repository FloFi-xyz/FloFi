# Scheduled Solana payments: turning them on

[ADR-0014](../adr/ADR-0014-solana-presigned-payments.md) says what this is and what enforces each limit. This page is what the owner of the deployment does. Nothing here is done by a build, a PR or CI. New scheduling is off by default. Existing plans remain accessible to their owners.

## Steps, in this order

1. **Deploy** the certified build on web, API and worker. Keep new scheduling disabled during the rollout.
2. **Database.** Back up, then run `admin-cli scheduled-payments-migrate` with the migration role on schema 51 ([0052](SCHEMA-COMPATIBILITY.md#scheduled-payments-0052)), and the updated [privileges policy](DATABASE-LEAST-PRIVILEGE.md).
3. **Key.** `openssl rand -base64 32`, straight into the secret store of the API and the worker as `FLOFI_SCHEDULED_PAYMENTS_KEY`. The same value on both, never on the web server, in a file, a ticket or a chat.
4. **RPC.** `GRYLOO_SOLANA_RPC_URL` (https, the deployment's own provider) on the API and the worker. There is no public one to fall back to.
5. **Worker first.** Set `FLOFI_SCHEDULED_PAYMENTS=enabled`. Its log says `scheduled_payment.worker_enabled`. If it says `scheduled_payment.worker_disabled`, the reason names the variable, or the missing migration.
   The API and worker must share the same PostgreSQL database, tenant and key. Keep the existing privileges on `execution_leases`. A successful worker pass checks Solana mainnet and the clock account, then advertises availability for 150 seconds using database time. A clean stop or failed pass withdraws it when PostgreSQL is reachable. After a crash the signal expires. The next healthy pass restores it. A startup log alone proves no availability.
6. **Then the API.** Set `FLOFI_SCHEDULED_PAYMENTS=enabled`. Hosted web uses the existing remote API connection (`API_BASE_URL` and `API_AUTH_TOKEN`). Keep the scheduling key off the web server. The section "Scheduled payments on Solana" appears on Automations for a Solana wallet. Check that scheduling is available after a healthy worker pass. Keep `FLOFI_EXECUTION_PAUSED` unset or `false` on both for normal operation. Existing plans can still appear during an outage.
7. **One real plan, by the owner**, with a small amount: two payments a day apart, from Phantom, then Solflare, then FloFi Wallet. Check the deposit, the first payment, pause, resume, and cancel with the deposit back.

**Privacy notice, needed before step 5: published.** `/privacy` (PT and EN, "Scheduled payments on Solana") says, as you decided, that FloFi keeps payments the person signed, encrypted, until they are due, and the plan itself (addresses, amount, dates) while its deposits are out and for
90 days after it is over. The 90 days are `KEPT_DAYS` in `src/scheduled-payments/pg-store.ts`: change them if your policy says another period. Deleting a FloFi account erases the signed payments of that account and of the
wallets linked to it. A plan made without an account belongs to its wallet alone.

## Stopping

- Set `FLOFI_EXECUTION_PAUSED=true` on the worker and API for the global emergency stop. This blocks new submissions including owner withdrawals. Cancelling still deletes FloFi’s stored authorizations. A transaction already broadcast can still settle.
- To stop scheduling alone, disable `FLOFI_SCHEDULED_PAYMENTS` on the API first and then on every worker. Turning off only the API leaves previously scheduled sends active on enabled workers. Keep the regular worker service running for retention. Re-enabling the worker can send outstanding valid payments in their windows.
- Keep the migrated database and owner sessions available. Listing and cancelling require neither the encryption key nor a live payment worker. To invalidate the on-chain authorizations and reclaim the nonce deposits, keep the API’s mainnet RPC configured and have the owner sign the return in their wallet. Check its confirmation. Deleting the stored copies by itself does not invalidate bytes held elsewhere.
- Do not change or lose the key while plans are open. Payments sealed with another key are not made (`SCHEDULED_PAYMENT_KEY_CHANGED`); no money is lost, and their owners cancel and sign again.

## What to watch

`scheduled_payment.step` with `MISSED`, `FAILED` or `UNCERTAIN`, and any `SCHEDULED_PAYMENT_*` or `NETWORK_UNAVAILABLE` code. The lines have the plan's id and place, never an address, an amount or a transaction.
`UNCERTAIN` is a payment that was sent and never seen again by the RPC, 24 hours after its window: look at its signature on the explorer before telling anyone it was not made.

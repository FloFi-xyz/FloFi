# Buying crypto with money (on-ramp)

Add funds (Adicionar fundos) sends a person to a licensed provider, follows the purchase and says that funds arrived only when the
transfer is on the network. FloFi never holds the money, never sees the PIX payment or an identity document, and charges no fee of its own.

Off by default, in every environment.

## What exists

| | |
| --- | --- |
| Provider | MoonPay, through Privy's on-ramp (`privy-moonpay`) |
| Money and method | BRL by PIX, and nothing else |
| Arrives as | USDC on Base or Solana, in a wallet of the person's FloFi account |
| Shown before the payment | Amount, asset, network and wallet. MoonPay's page shows the rate, its fees and the final amount |
| Where | Wallet menu, Portfolio and Chat |

The list is the registry (`apps/reference-dapp/src/ramp/providers.ts`). A combination in it is still offered only after the provider answers,
for that exact purchase, that it takes PIX. There is no other method in PIX's place.

## Before it can be turned on

State on 2 January 2027: **blocked outside this repository**. FloFi's production Privy app answers `fiat_on_ramp_enabled: false`, so Privy
quotes nothing and PIX could not be confirmed. Owner steps:

1. **Privy dashboard**, Funding: turn on card on-ramps for the app. BRL goes through MoonPay by default.
2. **Ask Privy in writing**, and keep the answer:
   - whether PIX is offered for BRL on this app. Its guides list BRL and MoonPay and never mention PIX; only its SDK has PIX, as a payment method of a quote;
   - whether these routes may be called from our own screen: `PUT /api/v1/onramp/fiat/quotes`, `POST .../provider_session_url` and `GET .../status`. Privy's SDK calls them and its
     packages publish their types, but no guide documents them;
   - prices, limits for each person, the countries served and who answers a complaint or a refund.
3. **Legal review** of the provider's terms, of the notice on the form and of `/privacy`, which then needs a new version date. Its section 5 lists who data is shared with, and the new section adds MoonPay to it. Somebody who links Telegram agrees to
   "automation notifications", and the message that a purchase arrived is not one: decide whether those words change first. The provider does the identity check. That does not remove every duty of FloFi.
4. **Database.** Back up, deploy builds that accept schema 53, run `ramp-migrate` on schema 52, then the privilege policy
   ([SCHEMA-COMPATIBILITY.md](SCHEMA-COMPATIBILITY.md#purchases-with-fiat-money-0053)).
5. **Sandbox first**, on a preview with its own Privy app: `FLOFI_RAMP_PRIVY_MOONPAY=sandbox` on web. The form says test mode, and a test payment ends when it is confirmed: no network is read, so the worker has
   nothing to do. A Railway worker counts as production, also a staging one, and never takes `sandbox`.
6. **RPC**, on the worker and on web: `GRYLOO_BASE_RPC_URL`, or `GRYLOO_BASE_FALLBACK_RPC_URLS`, or the Alchemy key, and `GRYLOO_SOLANA_RPC_URL`. The public Base endpoint answers no question about transfers.
   Web without one leaves Base to the worker. A worker without one finds nothing there, and its log says `no_rpc_for`. For the Telegram message the worker also needs the Channels variables ([ENVIRONMENT.md](ENVIRONMENT.md)).
7. **Production**, after the owner's approval: `FLOFI_RAMP_PRIVY_MOONPAY=production` on the worker, then on web. The worker's log says `ramp.worker_enabled`, and `messages: TELEGRAM` when it can tell people.
   Make one small real purchase on each network before telling anybody.

| `FLOFI_RAMP_PRIVY_MOONPAY` | Production deployment | Any other |
| --- | --- | --- |
| absent, `disabled` or any other value | off | off |
| `sandbox` | off | test payments |
| `production` | on | off |

The notice on `/privacy` appears with the variable. To stop: set `disabled` on web and worker. Nothing new starts, and people still see, follow and
cancel the purchases they have. Do not unset it: that hides them, and the notice, while records are still kept. No secret is involved: the
browser uses the person's own Privy session, and the public app id.

## How a purchase goes

`CREATED` → `AWAITING_PAYMENT` → `PROCESSING` → `PAID` → `DELIVERED`, or `EXPIRED`, `CANCELLED`, `FAILED`, `REFUNDED`.

- One press is one purchase (an idempotency key). One wallet has one open purchase for each asset, so two can never claim one transfer.
- The browser asks the provider for the status and reports it. That is a hint: it can end a purchase or start the search, never deliver one.
- After `PAID` the server reads the network for a transfer of that asset to that wallet, after the block where the purchase began, from a transaction the
  wallet neither sent nor paid for. If the provider named a transaction of that network, only that one is the delivery. If not, an amount has to be believable for what was paid (2.50 to 25 reais for
  each USDC, fees included: a filter, not a rate). One that fits is the delivery. With several, FloFi says that it cannot tell, and points to the Portfolio.
- A transaction that a node lists and does not have yet is read again, and so are the newest 60 blocks of Base. Once one fits, FloFi looks on for a good stretch (about three days of Base with a wide RPC) before it
  calls it the only one. What comes later than that is not waited for.
- The search waits 15 s, then longer, up to 30 min, for a day. A network that does not answer is asked for a week. The page and the worker share one lease, so each read is made once. A page gets its answer first and the network is read after it.
- On delivery the Portfolio and the unified balance are read again, and a Telegram chat linked to the account (not to one wallet alone) hears of it once, without the amount. A chat that was idle hears it in the language of `FLOFI_CHANNEL_LANGUAGE`. Until then the purchase has a line of its own and is in no balance.

## Limits to know

- **No webhook.** Privy documents none for this on-ramp, and its status needs the person's session. Somebody who pays and never comes back is not told by FloFi.
  The funds still arrive and the Portfolio shows them. On the next visit FloFi asks again, for fourteen days.
- **No rate, fee, net amount or limit** in Privy's answer, so none is shown or estimated.
- **Another deposit can be taken for the purchase** when it is of a similar amount, arrives between the start and the delivery, and the provider named no transaction. Whether Privy's `transaction_id` is the
  network's is not documented: ask with step 2. The balance is right either way.
- **What the person's own automation wallet sends to their main wallet** looks like a deposit from anybody else, and can be taken the same way.
- The reader needs an RPC that answers log queries of hundreds of blocks. One that takes only ten may not reach a payment made hours after the purchase began.
- A legal hold over the tenant keeps purchases from a privacy erasure. The automatic cleaning after 180 days cannot see holds, as with scheduled payments: export the rows first if they must outlive it.
- A wallet has to be linked to the FloFi account, and one kept only for export is not offered. With several and none of them connected, the person chooses: FloFi picks none. MoonPay may refuse a person, a country or an amount on its own page.
- Purchase records are kept for 180 days after their last change, and go with the account. An account with one is never merged as an empty duplicate.

## Nora: prepared, not integrated

Nothing of Nora is in the registry, the chat or the screen. BRS is not offered. What a later build needs, read from Nora's public API documents on 2 January 2027 and never called:

| FloFi | Nora |
| --- | --- |
| A row in `RAMP_PROVIDERS` with `status: 'SERVER'` and its own flag | `https://api.nora.finance/v2`, `https://sandbox.api.nora.finance/v2`, header `X-API-Key` (server only, IP allow-list, always expires) |
| `start` and `bind`: amount, route, wallet, reference | `POST /intents/onramp` (`amountCents` from 500, `destinationWallet`, `chainId`, `clientReference`), header `idempotency-key`. Answers with a PIX code and its expiry |
| The operation's id | `clientReference`, unique for ever. The intent's id is our `reference` |
| `AWAITING_PAYMENT` | `created`, `requires_compliance`, `awaiting_fiat_payment` |
| `PROCESSING` | `fiat_received`, `minting`, `awaiting_onchain_transfer` |
| `PAID`, then the network | `completed` |
| `EXPIRED`, `CANCELLED`, `REFUNDED` | `expired`, `canceled`, `refunded` |
| No signal: it stays as it was | `refunding`, until `refunded`, and `failed`: Nora says that it can still change |
| A signal from a webhook instead of the browser | `payin.*`, HMAC-SHA256 over `webhook-id`, `webhook-timestamp` and the body, repeated up to 8 times: check the signature and the age, keep the id once |
| A wallet step before the first purchase | `POST /wallets` with prepare, submit and sync: each wallet is allowed on chain first |
| Money out (`OFF`) | `POST /intents/offramp`, prepare-burn and approve-burn. The person signs the burn. PIX keys only of the organisation's own CNPJ today |

BRS arrives with 6 decimals. Turning it into USDC is a separate step the person signs, with FloFi's existing swap: on Solana through Jupiter. No route
for it on Base or Ethereum is executable in FloFi. It is never part of the purchase.

Missing before any of it: credentials, production access after Nora's legal review, prices and limits (not published), who does the identity check, and a PIX payment screen that shows only a code Nora returned.

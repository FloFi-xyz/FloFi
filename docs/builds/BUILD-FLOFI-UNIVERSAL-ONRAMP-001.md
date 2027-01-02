# BUILD-FLOFI-UNIVERSAL-ONRAMP-001

The first on-ramp: adding funds with money of a country, starting with PIX through Privy and MoonPay. Base `11a9bf68` (#425). Off in every environment.
Operation, owner steps and the Nora preparation: [RAMP.md](../deploy/RAMP.md).

## P00. What is really there

| Question | Answer, and how it was found |
| --- | --- |
| Can FloFi buy through Privy today? | **No.** The public configuration of the production Privy app says `fiat_on_ramp_enabled: false`. Only the owner can change it |
| Is PIX supported through Privy? | **Not confirmed.** Its guides list BRL and MoonPay and never mention PIX. Its SDK (3.53.1) knows PIX as the payment method of a quote. MoonPay taking PIX by itself proves nothing about Privy |
| What does a quote say? | The provider and the payment method. No rate, fee, net amount or limit |
| Can a server follow a payment? | No. The status asks for an allowed origin and the person's Privy token. No webhook is documented |
| Why not Privy's own screen? | Its hook changes to another payment method by itself, and returns only "submitted" or "confirmed", with no reference, refund or failure. PIX could be replaced in silence, and nothing could be recovered after a reload |

So FloFi calls the three routes Privy's SDK calls, from the person's browser and session, and takes only a direct MoonPay quote whose method is PIX. They are typed in Privy's packages and not documented:
a written confirmation from Privy is an owner step before production.

## What was built

- **Ramp layer** (`src/ramp`): a registry of providers and what each has, one flag for each, an operation with closed states, an idempotent store (migration 0053), and delivery read on the network.
- **Add funds**: one dialog, from the wallet menu, the Portfolio and the chat. Pending money has its own line and is in no balance.
- **Chat**: `add_funds`, offered only where a provider is on. With "deposit 500 reais and put it in Aave", the deposit is a button and the supply is a step with no amount: reais are not the amount of USDC that arrives. "All of it" is not all of what the wallet holds either, so that is asked too. What belongs to the purchase is taken out of the request once, before anything reads it, so one step, several, an edit and a later answer agree. Without a purchase, a figure right beside another currency ("500 reais", "R$ 500", "100€", "BRL 100") is no amount of USDC; one further from its currency ("500 em reais") is still read as before. "Buy 100 reais of USDC and swap 100 of my USDC" is asked about once: the second 100 could be either.
- **Worker**: finishes what its owner left and sends one Telegram message. No new queue, schedule or pipeline.
- **Privacy**: a notice where it is on, 180 days kept, access and erasure requests, deletion with the account.

## Decisions

- **The provider's word never delivers.** A browser reports it, so it only starts the search. The transfer on the network, to the chosen wallet and in the chosen asset, is the delivery.
- **Nothing is guessed.** If the provider names a transaction of the network, only that one counts. If not, the amount has to be believable for what was paid, and two that fit leave the purchase undecided.
  A purchase that is over never stands in the way of the next one.
- **No FloFi fee, no estimate.** The form says that MoonPay shows the rate, the fees and the final amount.
- **Telegram and WhatsApp** say that it is in the web app. Nothing is bought from a chat there.

## Evidence

Everything below ran with stand-ins for Privy, MoonPay and the networks. **No payment was made.**

- States, provider choice, delivery on both networks, the browser adapter: `src/ramp/ramp.test.ts`.
- On PostgreSQL: one press sent three times, two accounts, refused combinations, late, failed, refunded and expired payments, an unreadable network, one transfer for two purchases, one
  Telegram message, dust, a named transaction, two payments for one transfer, the limit of open purchases, erasure, legal hold and pruning: `src/ramp/ramp.pg.test.ts`. Who may call what: `src/app/ramp-action.test.ts`. Migration and privileges: `certificate-0053.pg.test.ts`, `database-privileges.pg.test.ts`.
- Page and dialog: `src/state/add-funds.test.ts`, `src/appv2/add-funds.test.tsx`. Looked at on 375 and 900 px, light and dark, PT and EN, before the review's last changes to it.
- Chat with a scripted model: `src/evaluation/add-funds.test.ts`. With the flag off, a request to the model is what it was.

## Not verified

- PIX through Privy and MoonPay, in sandbox or production. It needs the owner's dashboard steps.
- Whether a live model calls the tool. That is the paid evaluation.
- How the dialog looks after the review's changes (the wallet's name in the list, the line under a purchase, signing in again), and what a screen reader says.
- The dialog inside a signed-in application, on a real phone, and the return from a bank's app.
- Legal and regulatory fitness. That is the owner's review.

# BUILD-FLOFI-PRODUCT-RELIABILITY-004

Five reliability items on certified main `6ff08f46` (after #419). One PR, no new
network, provider, dependency, migration, environment variable or fee change.
Every test here uses invented data, replay or loopback. No real transaction was
sent, and no ticket is closed by a test in this record.

| Item | Cause | Proven by |
| --- | --- | --- |
| P01 KAN-163 Orca + Phantom | The Orca mainnet profile asked for no priority fee, so Phantom added its own and the guard refused the changed message, every time | The observed message, replayed |
| P02 KAN-122 network notice | The header read the first network of the whole workflow, whatever step was current, done or restored | Code and a rendered regression |
| P02 Base USDC → WETH request | A quote renewed by the server and a last check the network did not answer both became one generic error that hid a valid Review | The real swap service on a mocked chain. The tester's own case is not proven (see below) |
| P03 UFA-008 Kamino account | An empty account has no row in the portfolio, so the plan saw one account where the simulation later found two | Code and doubles of the lending read |
| P04 KAN-116 market history | The chat had no tool for daily closes, pairs or rolling figures. A long token research dropped to 14 of 90 days | Unit tests over the existing engine |
| P05 Admin batches | Four batches never ran, and an identical payment was made apart from each. The panel said only "unknown" | Read-only queries and chain reads |

## P01 Orca + Phantom

- The Orca profile uses the priority price already reviewed for Solana transfers,
  batches and lending. No new number was chosen.
- The Review shows the estimated network fee, the account rent, and the most the
  wallet may set as the fee: the profile's compute limit at the reviewed price.
  The simulation proves the wallet can pay that ceiling, with its SOL reserve.
- A wallet may change only the two Compute Budget values, only while the whole
  fee stays within the ceiling. A change of instruction, account, asset, amount
  or authority is refused as before, and nothing is sent.
- Over the ceiling, the chat, the Canvas and Execute say so and ask for a new
  Review. The receipt keeps the fee the network charged.
- Old recorded Reviews have no ceiling and keep the old, exact rule when they are
  sent, followed and reconciled. One made in the minute before the deploy, and not
  yet accepted, asks for a new simulation.

Limits: the values Phantom proposed in the ticket (375,000 micro-lamports per
unit) are inside or outside the ceiling depending on the unit limit it asks for;
both cases are tested. **Meteora's mainnet profile still asks for no priority
fee and probably has the same defect. It is outside this scope.**

## P02 Continuity

- The header asks for the network of the step that needs its owner now. It asks
  for none when the steps are done, while a saved run is still being checked, or
  in a grouped run. In V2 the conversation and the Canvas already have the
  step's own button, so the header does not repeat it there.
- The request notice says what is known: expired, moved, fee above the limit,
  declined, not read, not proven, or not enough balance. When a check of a sent
  transaction is not answered, it never says that the transaction was not sent. It is not shown beside a final result that
  already explains itself.
- When the server renewed the quote, the new one is shown for a new
  authorization, unless a Base bridge that follows cannot serve its new minimum:
  then it asks for another simulation, as before. When the network did not answer the last check, or the run was
  busy, the accepted Review stays and the same button tries again. Neither sent
  anything, and an open or uncertain request still blocks another one.
- A status that could not be read is reported as that, and no longer replaces
  the request's own reason.

Limits: a stock multiplier or a gas payment that changed still ends in an error
that asks for a new simulation. The tester's exact refusal was not in any record that could be read, so
which of these causes they met is not proven.

## P03 Kamino account

- The lending read now lists every ordinary account, the empty ones too, and says
  which the deposit's own simulation would accept. It judges as that simulation
  does: referrer, elevation group, closed reserves. The first four accounts are
  also read by address, because the network's list can be behind. Tests compare
  the read with the simulation.
- One rule (`domain/kamino-account.ts`): none opens the first account, one is
  used, several are asked about, a repayment needs one, one FloFi cannot use is refused, and an
  incomplete list proves nothing. Multiply accounts do not count.
- It covers deposits and repayments that wait for a bridge or a swap, before
  money moves, in three places: the chat's plan, the Canvas step by step, and
  the server before a plan is claimed. The last one is for every kind of
  requester, on the web and on the API that claims an automation's occurrence. A
  refusal leaves the approval open.
- With several, the chat asks which account and names it in the step. No model is
  told the accounts or what is in them. A change of the request before the answer
  is asked about again.
- When FloFi chooses the market itself, it skips Kamino if the account is not
  proven.

Limits: on the Canvas, a swap that comes before the bridge can run before any Solana
wallet is known; the bridge then stops at its own question about the destination.
Where the RPC refuses the full account list, a deposit funded from another
network is refused until the list is read, as its own simulation would. The Canvas
reads the accounts once per plan: one opened elsewhere while the page stays open
is seen after a reload. The chat offers four accounts at most. **Telegram does not
ask which account**: its approval link refuses such a plan and says to prepare it in
the app. A recurring rule that names no account is refused at each occurrence once
the wallet has a second one, until its owner edits the rule.

## P04 Market history

- `get_price_history` (web and Telegram, read only): the price of an asset, one
  asset in another, volatility, EWMA volatility or a rolling beta, from the daily
  closes the automations already read, with the same cache. A new read counts as
  browsing, so the chat never spends the monthly share the automations need.
- FloFi draws the chart and writes the figures. The card says the source, the
  period, one close a day at 00:00 UTC, how many days have a figure and which do
  not. A missing day breaks the line. A shorter history gives fewer days, never
  a shorter window.
- WETH is read at the price of ETH, and the card says so.
- cbBTC/WETH is the ratio of two dollar prices of the same instant, and the card
  says it is not a pool price.
- SOL by the hour: the integrated source gives this path one price a day. The
  card says so. Nothing is interpolated.
- The chat keeps what a card was about, so "and over 60 days?" works. A number with
  decimals the tool did not give is removed from the model's words.
- A token research shortens trades and pools before the days that were asked for.

Limits: windows and periods go up to 90 days, what the current plan is asked for.
No CI job calls the provider, so real coverage of cbBTC and WETH on Base, and a
live model choosing the tool, are still to be checked. The tool's schema raised
the size budget of a request with every capability open by about 1,300
characters. A request that starts lean stays inside its old budget.

## P05 Admin batches

- Panel and database agree: five groups carry the outcome code, and the fifth was
  proven not executed on 28/12 and left the panel.
- For the four in the panel, the chain proves that the batch never ran. It also
  shows one identical payment made by the same account outside the batch within
  its window. Three of the four share a single payment, which can stand for one
  of them at most.
- The lost-answer check now records that finding, and Admin names it: "Wallet
  batch did not run; a matching call was made separately". It stays open,
  waiting for its owner. Nothing is marked as executed. An answer of the wallet
  that contradicts it brings the question back, on the incident and on its panel.
- The incident no longer suggests that the person try again: that could have led
  to a second payment.
- No production record was changed, no request was sent again, no state was forced.

What is missing: only the owner of that account can say whether the separate
payment replaced the request. The production identifiers are not in this public
repository.

Known and unchanged: the operator's check does not say whether that separate
payment already belongs to another FloFi execution. The three groups above were
compared by hand, and it is in none.

## Configuration, deploy order and rollback

No variable, migration or setting changes.

- Deploy the worker, then the API, then the web. A worker from before this build
  cannot read an Orca attempt whose fee the wallet changed: it stops following it
  and marks it for attention. A web ahead of its API keeps the old behaviour of the
  Kamino check on an automation's link.
- Before a rollback, look for Orca runs whose attempt has `walletGuard.fee`. The
  old code refuses that record, and with it every later Orca action of its owner,
  exit included. If there is one, fix forward, or turn off new Orca execution with
  the existing switch.

## Review and checks

Fifteen reviewers read the change once. Every confirmed finding was fixed or is a
limit above. The ones that mattered most:

- The new notice said "not sent, try again" about a check of a transaction that
  could already be on chain. It now makes no such claim.
- The price card did not appear in a new conversation.
- The question about the Kamino account already carried the first account.
- The account list could read as complete while the network's index was behind.
- A plan waiting for a Kamino account could hide a bridge already sent or refunded.
  A request that was made, and its result, are now always shown.

Browser: eight local profiles, with a new case for past prices on a computer and a
phone. Two `build009` cases need the live LI.FI quote and could not finish on a
machine without network: only CI proves them. The Orca Review and the Kamino
waiting line were checked by tests, not by eye.

## Risks

- P01 raises the fee of every Orca mainnet action from no priority fee to the
  reviewed one: at most 90,000 lamports (0.00009 SOL) in all to open a position.
- P03 can refuse a plan that would have worked when the account list is
  incomplete. It refuses before any signature.

## Secret scanner

The scanner read four public values in two Orca files as API keys. The owner
approved each on 2027-01-01: two pool vaults, the USDC mint and the name of an
instruction. They pass by exact value, in the generic rule, only in the files that
use them. Tests prove that any other value there, and these elsewhere, stay blocked.

## Product retests before closing

1. KAN-163: open SOL/USDC on Orca with Phantom, reload, check the receipt's fee.
2. KAN-122: MetaMask, Base → Arbitrum → Aave, supply and withdraw, with a reload
   at each step. Then a Base USDC → WETH swap left until its quote expires.
3. UFA-008: a wallet with a full and an empty Kamino account, funded from Base.
4. KAN-116: cbBTC/WETH 30 days, SOL by the hour, and a rolling beta against BTC,
   in Portuguese and English.
5. Admin: the four incidents, after the owner answers about the payments.

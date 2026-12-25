# BUILD-FLOFI-FINANCIAL-RELIABILITY-001: one payment per approval, dollars as a value, recurring Aave deposits, traceable totals

Branch `claude/funny-darwin-jfcp1k`, from `origin/main` `6ffb1f5e` ([BUILD-BITCOIN-WALLET-005](BUILD-BITCOIN-WALLET-005.md), PR 368, included). Scope is P01 to P04 of the
owner's request and nothing else. No new dependency, service, network, migration or setting. Fees, custody, permissions and every signing confirmation are as they were. Paths are
relative to `apps/reference-dapp/src`.

CircleCI `governance` and `certification` on the pull request's last commit certify this build. No local result here stands in for it.

## 1. Status

| | Item | State | Where |
|---|---|---|---|
| P01 | One approval of a bridge from Bitcoin is one payment | Done, enforced where the payment is claimed | `server/bitcoin-wallet/transfer-service.ts`, `bridge-service.ts` |
| P02 | Amounts said in dollars (KAN-108) | Done in the private flow. The public flow already refused and is now pinned | `domain/cloak-intent.ts`, `appv2/private-balance.tsx`, `evaluation/wrong-calls.ts` |
| P03 | Recurring Aave V3 deposit (KAN-114) | Done on the existing schedule, worker, approval and Aave execution, with one defect of that execution fixed (section 4) | `automations/supply.ts`, `automations/evaluator.ts`, `domain/automation-rules.ts`, `server/supply-service.ts` |
| P04 | Portfolio totals that their own rows explain | Done on the shared snapshot | `domain/portfolio-snapshot.ts`, `server/portfolio-service.ts`, `appv2/portfolio.tsx` |

## 2. P01: a bridge approval is paid once

**Reproduced.** The report of PR 368 (section 5) said a paid approval could be quoted and signed again. Four of the five first tests failed on `main`: after a payment was sent,
delivered, refunded or left uncertain, the same approval gave a new quote and a second signature.

**Cause.** The transfer engine takes an atomic claim per approval before any wallet is asked, but a bridge's deposit never said which approval it pays, so the claim skipped it.

**Now.**

- The deposit names its approval, and `begin` takes the same claim a native transfer takes: one per approval across tabs, accounts and replicas.
- A used approval gives no new quote. The card opens on the payment that exists and goes on reconciling it.
- An uncertain or in-flight payment keeps the approval. It is free again only when nothing was signed, or when the network proves that the payment reached nobody.
- **A refund does not give the approval back.** Converting again is a new request, with its own Review and signature. Nothing retries by itself.
- A quote left ready by the earlier release takes the claim too, and a deposit that release already sent is found through the account's own transfers.
- If the wallet itself replaces a deposit and funds the same Relay order with less, the order's own marker shows it, and the approval stays used.

Valid first payments, a new quote before signing, sequential workflows that begin with a bridge, automation sales and native transfers are as they were, with their suites unchanged.

**Limits.** The protection is complete once every API replica runs this release: an older replica still running beside it does not read the claim. A bridge opened from the Canvas or
the chat without an approval can be quoted again after a reload, each time with its own full Review and signature, as a native transfer can.

## 3. P02: dollars are a value, not a quantity

**Reproduced.** The reported "5 USD became the maximum" does not happen on `main`: the whole balance is used only when the person says or presses it. What did happen was as wrong:
"send $5 of SOL privately" prepared 5 SOL, and correcting a draft to "5 dólares" kept the old amount without a word.

**Now**, read on the device as before, with no model involved:

- Dollars of SOL, of BRS, or of no named asset fill in no amount. The card says what was said and asks for the quantity, and Review stays closed until there is one.
- Dollars of USDC or USDT, when the person named the coin, are that many of it. A purchase of bitcoin already has this rule. USD alone never means USDC.
- Changing the asset afterwards does not carry the figure over: "$5 in USDC", then "actually SOL", asks how much SOL.
- Reais, euros and other money are never read as dollars or as a quantity. "5 mil", "$5k", "1,000", "5-10" and "1 500" are asked for again, never read in part.
- A correction in money to a list of payments changes nothing and says so.

There is no conversion from dollars to SOL here. FloFi has a price for display, not a quote bound to the private Review, so it asks.

**Public flow.** Played with scripted model calls on the web and in Telegram, in Portuguese and English: a whole balance for "5 USD", 5 ETH for "$5 of ETH", and USDC for a bare "5 USD" are
all refused, and "$5 USDC" gives 5 USDC. Three of these are now permanent cases of the evaluation set. No public code changed.

## 4. P03: recurring Aave V3 deposit

"Deposit 100 USDC into Aave V3 on Base every Friday at 14:30 UTC" can be created in the chat and in Automations, and in Telegram through its usual link to the filled form.

| Requirement | How it is met |
|---|---|
| Exact network, asset, amount, day, time, time zone | Nothing is chosen for the person. A network, asset or amount nobody said is asked for. Base, Arbitrum One and Ethereum, with the registry's own reserves |
| The wallet's own funds | The credited wallet is always the rule's verified owner. A request has no field for another one |
| One proposal per occurrence | The existing slot key. Three concurrent dispatches and a retry make one occurrence and one approval |
| Checked when due | The worker reads the reserve through the yield reader it already has. Closed, or with less room under its cap than the amount: no proposal, and history gives the reason. Not readable, or a network switched off: tried again for six hours, then recorded as such, never as FloFi being down |
| Simulation, Review, signature | The Aave flow of a deposit made by hand. No delegation: a delegated rule refuses it |
| Pause, edit, archive, dismiss, history, notifications | The existing ones. Pausing or archiving also stops an approval that was already open, until its deposit was begun |
| Other operations | Borrow, repay, withdraw, other protocols, test networks and price conditions are refused. Kamino is refused by its name, never replaced by Aave |

**A defect in the Aave execution had to be fixed for the second week to work.** FloFi reserves every Aave transaction by its content, without the nonce, and never released it. A second deposit
of the same amount, by the same wallet, was refused for good, by hand as well, and the refusal left the wallet's next Aave request on that network blocked. A deposit now follows an identical one
only when that one is proven over: completed once, reverted as the owner's own transaction, never handed to the wallet, or refused by the wallet and absent from the owner's Aave position for a day.
One that may still land keeps blocking, and the refusal no longer reserves a nonce. Only the wallet's proven owner can repeat a deposit: anyone can name an address, and a run nobody signs would
hold its place for good. Borrow, repay and withdraw keep the old rule.

That old reservation was also, by accident, the only thing that stopped the page of an approval already used from depositing again. So **one approval is now one deposit by rule**: the server binds
the run to its approval before the wallet is asked, and refuses another one once a deposit was made or may still land. It can be tried again when the wallet refused it or the network reverted
it, while its slot is open and the rule is active. The history and the page of each week show only its own run.

**The Review named USDC for every reserve.** On `main`, a deposit of 0.5 WETH reads "500000000000 USDC" where the owner authorizes it, and the token approval says USDC too. The transaction was
right, the words were not. Asset and decimals now come from the reviewed reserve, for deposits, borrows, repayments and withdrawals.

**Limits.**

- The worker does not read the wallet's balance. Simulation refuses an amount the wallet does not have.
- Reserves whose label has a digit, dot or hyphen (USDC.e, 1INCH, BTC.b, PT tokens) are not offered: the stored occurrence cannot record them, and that takes a migration.
- Weekly and daily only, as every schedule. A monthly one is not supported.
- If one week's request was left open in the wallet, or was replaced there by another one, FloFi may never prove what became of it. The next deposit of the same amount then stays blocked, and
  a different amount works.
- Opening the approval's page uses the occurrence, as for a recurring purchase. A page closed before the deposit is not offered again, and the next one comes on its date.
- If a deposit was declined and the wallet sent nothing on that network since, the next one continues from the browser where it was declined. Another device is told that the nonce is reserved.

## 5. P04: every dollar in the total is a row

**Reproduced** with a synthetic wallet: a token outside FloFi's list, with a price and pool reserves its own deployer can write, added thousands to "In wallets" and to net worth.
PR 363 had removed the page's list of such tokens, so the total counted money that no row showed.

**Cause.** CoinGecko's reserve figure for a token includes the token's own side of the pool, at the token's own price. A price and a deep reserve prove nothing.

**Now.**

- A token outside FloFi's list counts only when CoinGecko also states its market cap for that exact address, which it does only for tokens it verified, or when FloFi itself registers that
  address as a dollar coin. Its market must still be deep enough, and no balance may exceed the token's own market cap.
- Any other priced token is in no total. The total says it is partial, and the reason reads "No verified price".
- The asset table lists every balance the wallet total counts. A test keeps the sum of the rows equal to the total. An unlisted token that shares a symbol shows its contract.
- An answer from CoinGecko without the market cap field is a price that was not read, not a token that lost its value.
- DeFi, debt, Bitcoin, listed assets and the layout are unchanged. Being shown grants no action.

**What it costs.** A small, legitimate token that CoinGecko has not verified leaves the total, and the figure is marked partial. An automation condition over such a token, or over a total that
included one, reads the lower figure from the first check after the release. It can propose, never sign.

**Not shown here.** The token behind the owner's own report was not identified: no wallet of a real account was read for this build.

## 6. Evidence, and what it does not show

Every defect above was reproduced with a failing test before it was changed, and the reviews ran while each part was being written.

| | Proven by tests | Not proven here |
|---|---|---|
| P01 | Unit suites of the Bitcoin wallet and bridge on scripted chains, with concurrent and earlier-release cases | No real Bitcoin or Relay order was paid |
| P02 | Parser, card, conversation and scripted public calls | No live model. No real Cloak operation |
| P03 | PostgreSQL suites of rules, slots, approvals and limits. Aave execution on scripted networks, three weeks in a row | No real Aave deposit, no real wallet, no live model |
| P04 | Snapshot, page, chat, MCP and automation suites on a synthetic wallet | The owner's own portfolio was not read |

**Seen and left alone**, because it is outside these four items: "deposit in my private balance every Friday" opens a one-time private card without saying that the day was dropped, as on `main`.
The approval link of a deposit shows the wallet it credits to whoever holds the link, as a deposit proposed through MCP does. If an assistant and an automation propose the same deposit at the
same time, the assistant's status can show the automation's run.

**Two decisions for the owner.**

1. A request left open in the wallet blocks later identical deposits, because nothing on the chain can prove that it will never land. FloFi could let the owner state that it was not sent. That
   would be the owner's word and not a proof, so it was not added.
2. An Aave action can be prepared for an address without proving its wallet, as on `main`. It moves nothing, but whoever does it can hold the wallet's next nonce in FloFi, or a first deposit of a
   given amount, and so get in the owner's way. Asking for the proof always would add a sign-in to every Aave action made by hand.

## 7. Production

Nothing here was deployed or switched on. No migration and no new variable.

1. Release the Railway API and worker before the web. A worker of the earlier release would propose a recurring deposit without asking Aave first, and an API of the earlier release does not
   protect a Bitcoin bridge approval.
2. A recurring deposit on a mainnet needs that network in `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS`, as recurring purchases do.
3. The worker needs the Aave read configuration that yield conditions already use. Without it a due deposit is not proposed.
4. Rules over a portfolio total may read a lower figure at the first check, where a token without a verified market used to count (section 5).

For the owner's acceptance with a real wallet: one small recurring deposit over two occurrences, one bridge from Bitcoin opened again after payment, "$5 of SOL" in private mode, and the
Portfolio total against its rows.

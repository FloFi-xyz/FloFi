# BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001

Base `e72f4156` (main after [#412](https://github.com/FloFi-xyz/FloFi/pull/412), green). The strategy: buy SOL with USDC, provide liquidity on Meteora, collect what it earns from time to time, and send that to Arbitrum as ETH.
No new dependency, table, migration, provider or signing authority. Paths are relative to `apps/reference-dapp/src` unless they begin with a root folder.

| Evidence | What it proves |
| --- | --- |
| **Local** (fixtures, MOCKED chains, isolated PostgreSQL, loopback browser) | the code does what it says on closed data |
| **Read-only, mainnet** (`evidence/*-2026-12-31.json`) | the same engine against the real programs, by simulation and public reads. Nothing was signed or sent |
| **Pending: real acceptance** | an owner's own signed transactions, and a live model. None was made |

## P01 · Meteora DLMM on Solana

One registered pool, SOL/USDC with a 0.20% base fee (`packages/action-registry/src/meteora-liquidity-mainnet.ts`). The engine (`packages/reference-compiler/src/meteora-dlmm.ts`) builds every instruction from the published IDL and
shares Orca's lifecycle: exact message, simulation, Review, journal, one owner signature, reconciliation. Chat, Canvas, Portfolio, Review and MCP use what they had for Orca.

- **Open, withdraw a part, close, collect.** A position covers up to 70 prices, about 7% on each side. A wider range is refused, never narrowed in silence.
- **Principal, fees and rewards are three things.** A pool that starts paying rewards is refused until FloFi models them.
- **What the program does not promise is said.** Its withdrawal has no minimum, so the Review says so instead of showing one.
- **Refused:** a paused pool, another operator or fee owner, a locked position, a wallet that already has a wrapped SOL account (as on Orca), an amount that would enter as nothing.
- **Canvas.** A liquidity step on Solana chooses Orca or Meteora in its settings, and keeps the choice when anything else of it changes.
- **Protocol in the strategy.** `add_liquidity` on Solana takes `protocol`. Without it a Meteora step was composed as Orca when a workflow became a strategy. Orca keeps its old hash.
- **Mainnet, read-only:** five deposits simulated and two refused as they should be, and the three operations on two real positions; a third owner was refused for its wrapped SOL account. Fees by FloFi's own math equal the program's every time.

Two defects found beside it, both fixed: the engine used the old token-account rent (2,039,280 lamports; mainnet now charges 754,475), which would have refused an Orca collection that creates the USDC account; and a trade
between the read and the simulation looked like a balance mismatch on Meteora, so both are made again, up to three times.

## P02 · What can be claimed

`domain/claim-capabilities.ts` is the one list, shown in the Portfolio and in MCP `get_capabilities`.

| Protocol | Networks | It pays | FloFi |
| --- | --- | --- | --- |
| Uniswap v3 | Ethereum, Base, Arbitrum One, Robinhood Chain | fees | collects |
| Orca, Meteora | Solana | fees | collects, and can send them on |
| Raydium | Solana | fees, rewards | shows only |
| Aave V3 | Ethereum, Base, Arbitrum One | interest, in the balance; rewards | shows a reward, claims none |
| Kamino Lend | Solana | interest, in the balance; rewards | shows a reward, claims none |
| Jupiter Lend | Solana | interest and rewards, in the balance | nothing to claim |

No lending claim was built, because there is nothing to claim: of 204 tokens in Aave's three rewards controllers none has an active program, and the farms of FloFi's three Kamino reserves pay nothing. Read on 2026-12-31.

**Orca fees were wrong.** FloFi showed only what the program had *recorded*, and it records when a position is touched. Of 14 real positions 13 had recorded nothing and were owed something, up to 2.33 SOL. So "tell me at $2" could
never fire on a position nobody touched. `orcaPositionFees` works them out from the ticks of the range; the 14 equal the program's own result to the last unit. Where the ticks cannot be read, the recorded amount is still called a minimum.

## P03 · Collect, bridge, ETH

The Guardian recipe `COLLECT_BRIDGE` (`server/guardian-prepare-send.ts`), for Orca and Meteora positions. It checks as often as its owner says and waits for the amount they name. Two workflows, each opened and signed by the owner:

1. The collection. Offered only when the bridge could be built now and costs at most half of the fees.
2. One bridge for each token, for exactly what that collection's reconciled record paid. The router delivers ETH, so nothing is signed on Arbitrum.

- **Not offered twice.** A bridge on its way, one that left, a swap of a coin, or a balance that no longer holds it all ends the offer. One refunded on Solana whole and in the same coin does not. A record that cannot be read refuses.
- **Declared before it is saved:** each occurrence asks for one signature on Solana for the collection and one for each token sent, and the ETH goes to the Ethereum wallet the owner connects. No Solana signature is automatic. Privy's authority and KMS are as they were.
- **Pause, revocation, expiry and the 72-hour window** are the Guardian's own.

## P04 · KAN-159

The amounts and the contradictory notice were already fixed in [#400](https://github.com/FloFi-xyz/FloFi/pull/400) and are unchanged. That card kept bridges out of its own scope; this build's instruction asks for them.

The Guardian asked for in the message that opens the position is now kept as it was asked. FloFi says that it is not created, what it kept, and what will have to be signed. When the deposit completes, the confirmation offers a button; it opens the card, and only
the card's button creates it. It survives a reload and belongs to the same account and wallets. No earlier transaction is repeated.

## P05 · A bot over MCP

`FLOFI_MCP_EXTERNAL_CLIENTS` is a closed list of clients the operator checked: identity, exact return addresses and the most each may have. Dynamic registration stays off. The consent page promised a disconnect on FloFi that did not
exist; `/connections` now lists connected apps and ends one at once, for that person alone: an account bound to a FloFi account opens only while that account is signed in, and then from any browser.
The page also says that a wallet linked earlier for another app can be read by the new one, because links belong to the account. The example ([flofi-bot.mjs](../developer/examples/flofi-bot.mjs), [instructions](../developer/EXTERNAL-BOTS.md)) runs in CI against the
real OAuth and MCP handlers: consent, refused consent, forged `state` and `iss`, wrong return address, scope limits, two accounts, a reused refresh token, expiry, and an end by its person, its operator or time.

## Switches

| Variable | Where | Effect |
| --- | --- | --- |
| `GRYLOO_METEORA_MAINNET=live` | web, API, worker | Meteora read, simulated and reviewed |
| `GRYLOO_METEORA_MAINNET_OWNER_EXECUTION=MAINNET_OWNER_APPROVED` | web, API | owners can sign Meteora operations |
| `FLOFI_MCP_EXTERNAL_CLIENTS` | web | the bot can connect ([format](../deploy/MCP.md)) |

All three are off until set. No key is needed. `GRYLOO_SOLANA_RPC_URL` must be a provider that answers `getProgramAccounts`; the public endpoint refuses it at times. P02, P04 and the Orca half of P03 need no switch beyond the ones already on.

**Turn on:** deploy; set the first on a preview and open a wallet with a Meteora position; then the second, and make one small deposit, collection and exit; then the third. **Roll back:** unset the variable. Runs already made stay
readable. An older worker answers `CONDITION_UNSUPPORTED` to a `COLLECT_BRIDGE` Guardian and evaluates nothing wrong.

## Review

One round, read-only: security, workflow and liquidity. No blocker. 22 findings, checked one by one against the code; the confirmed ones are fixed with a test, or listed below as limits.
The ones that mattered: a partial refund would have offered the full amount again; an old unproven collection blocked later ones; `/connections` did not check who is signed in; a node without inner instructions made a good Meteora
transaction look divergent; one locked position blocked the owner's others. Not changed: the local (not hosted) Meteora action needs only its journal and its execution switch, exactly as Orca's.

## One dependency patch

Two high advisories against `ws` (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525) began to block the supply-chain job while this build was being certified. They reach main as well. The three existing overrides move from 8.23.2 to the patched
8.23.4; nothing else of the lockfile changes, and the policy and the audit pass again.

## What is not here

- One Meteora pool. Positions in others are not listed, and FloFi says so when asked.
- FloFi Wallet and automation wallets do not sign for Meteora: that would widen their authority, which is the owner's decision.
- No new range (`REBALANCE`), impermanent loss or total earned for Meteora, because no opening record is kept for it.
- Step 2 opened in two tabs before either is signed is two bridges if the owner signs both. Each is its own Review, as for a rebalance.
- Two positions that pay the same coins share the answer to "was it sent?": sending the fees of one ends the offer for the other. The money stays in the wallet.
- A connection allowed while signed out of FloFi is ended from that browser, by the app's own logout, or by its 30 days.
- When one of the two bridges of step 2 fails, the other is not offered again by the Guardian; the first is resumed from its own workflow.
- An Orca simulation can still say `ORCA_LIQUIDITY_BALANCE_MISMATCH` when somebody trades at that moment, as before. Simulating again is enough.
- Telegram keeps no Guardian for later: it says to ask again after the deposit.
- CodeGraph is not in this repository or its environment, so the impact came from `agent_guard.py`.

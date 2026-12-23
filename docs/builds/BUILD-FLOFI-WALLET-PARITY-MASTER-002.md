# BUILD-FLOFI-WALLET-PARITY-MASTER-002

Advanced execution for FloFi Wallet (the account's own wallet, powered by Privy), four interface corrections and the Telegram connection, at base
`ca5361b` (PR 358 included). It continues [MASTER-001](BUILD-FLOFI-WALLET-PARITY-MASTER-001.md): what that report says and this one does not change still holds.

Everything below is proven by automated tests on mocked chains and closed doubles of Privy, bundlers and Telegram. **No live wallet, real transaction,
contract deployment or production change was used.** Every "yes" still needs live wallet acceptance (last section).

## Status

| Item | Status | Now |
|---|---|---|
| P01 EIP-5792 and atomic batches | done for upgraded addresses | FloFi Wallet answers `wallet_getCapabilities`, `wallet_sendCalls` and `wallet_getCallsStatus`. A reviewed group is one transaction: all of it or nothing |
| P02 EIP-7702 | done without an SDK upgrade | An upgraded address runs any reviewed batch. A plain address upgrades only with recorded consent, inside its first Batch Payment |
| P03 ERC-4337 | done where a bundler exists | A plain address without USDC for Circle makes its first Batch Payment as one operation paid in its own ETH. Robinhood Chain needs a bundler the owner configures |
| P04 Several Solana transactions | done on `/approve` | one confirmation per transaction; each is sent and confirmed before the next is prepared |
| P05 Gas and confirmations | done for the items below | Aave pays the network's own tip; an approval and its action are one confirmation where a batch runs |
| P06 Capabilities | done | one reader of what a wallet can do. FloFi Wallet's answer is a known yes or no, checked on chain again before every signature |
| P07 to P10 Interface | done | one Notifications card; equal agent buttons; the product's own wallet dropdown in Portfolio; Import wallet beside Add wallet |
| P11 Telegram connection | FloFi's defects fixed | one step belongs to Telegram and cannot be controlled or seen (below) |

## Capability matrix: FloFi Wallet and external wallets

Rows of MASTER-001 that are not here did not change. Paths are relative to `apps/reference-dapp/src/`.

| Capability | External wallets | FloFi Wallet before | FloFi Wallet now | Limit that stays | Source |
|---|---|---|---|---|---|
| Atomic EVM group from an address that is already a smart account (Base, Arbitrum One, Ethereum, Robinhood Chain) | EIP-5792 wallets | no, one confirmation per step | yes: one confirmation, one transaction, paid in ETH | only the two reviewed delegates | `user-funded/own-batch.ts`, `server/managed-signing.ts` (`walletBatchSigning`) |
| Approval and swap, or approval and supply, in one confirmation | EIP-5792 wallets | no | yes, same address condition | up to 16 calls; native ETH swaps and WETH wrapping keep their own flow | `workflow-runs/execution-groups.ts` |
| Batch Payment on Base, Arbitrum One, Ethereum | EIP-5792 wallets | yes, fee in USDC through Circle | yes: in ETH from an upgraded address; through Circle as before; and from a plain address Circle cannot serve, one operation paid in ETH | | `user-funded/groups.ts` |
| Batch Payment on Robinhood Chain | EIP-5792 wallets | no | from an upgraded address, yes; from a plain address only with `FLOFI_BUNDLER_RPC_4663` set to a bundler that serves EntryPoint v0.8 | | `user-funded/groups.ts` |
| A plain address, any other EVM group | `ready` wallets upgrade inside their own confirmation | one confirmation per step | unchanged | FloFi never proposes an upgrade except for a Batch Payment | |
| Several Solana steps on `/approve` | one request for all | each step through its own flow | one confirmation per transaction, in order, from one Review | Privy signs one transaction per request | `user-funded/solana-step.ts` |
| Several Solana steps in the Editor | step by step | step by step | unchanged, for every wallet | see "Solana" | |
| Solana Batch Payment | one transaction | one transaction | unchanged | | |
| Gas in a token | Circle, Kora, 0x Gasless | the same | unchanged; an upgraded address short of ETH may still pay a group through Circle | 0x Gasless refuses an upgraded address on Robinhood Chain | `gas-abstraction/` |
| Aave network fee on Base and Ethereum | legacy request, unchanged | tip equal to the maximum: always paid twice the gas price | block fee plus the network's tip, same maximum | | `wallet/flofi-lending-transaction.ts` |
| Bitcoin send and bridge | UniSat | no | no | Privy signs only an opaque hash; unchanged and not enabled | MASTER-001 |

"Atomic" is said only of one transaction (or one operation) whose calls all happen or none do. Solana steps and per-step workflows are said to run one after another.

## How FloFi Wallet's batch works

- An address delegated (EIP-7702) to a reviewed smart account can call itself. The group becomes one ordinary EIP-1559 transaction of the address to
  itself, signed by the owner's key and paid in the owner's ETH. No bundler, paymaster, relayer, new address or new contract.
- The reviewed delegates are `Simple7702Account` v0.8 (the one FloFi installs with consent) and MetaMask's DeleGator v1.3.
- The server fixes the calls, gas, fees and transaction number, and derives the call data. The browser rebuilds it, and the signing gate compares
  every field with the run's own preparation. Privy's screen lists every movement.
- A self-call to an address without code succeeds and does nothing. So the gate reads the address's code before the signature, and reconciliation
  reads it again at the transaction's block. A success status alone never counts as executed.
- FloFi writes the transaction hash in the run before it sends, and sends once. A lost answer, a closed tab or a stopped process loses nothing.
- After a cancel the batch can be asked again at once, on the same transaction number: two signatures of one number can never both land. If another
  transaction used that number meanwhile, the batch is prepared on the next one.
- The batch is sent only up to 60 seconds before its on-chain deadline. Later, it could revert and still cost gas.
- A batch is closed as "never ran" only with proof, and only after its on-chain deadline: its number is still unused, or another transaction used it and
  the same node proves that it still keeps the transactions of those blocks. A node that lost that history never decides, because the owner
  would be told that nothing ran and could pay twice. Without proof the batch stays pending and the other providers are asked.

## The first Batch Payment of a plain address, paid in ETH

- Used only for a Batch Payment, and only where Circle itself cannot carry it (not offered on that chain, or no USDC for its fee). Circle is always asked first.
- The owner agrees to the upgrade in FloFi, then signs two things: the EIP-7702 authorization and the operation. Both are bound to this preparation,
  address, chain and account number. The delegate is the same `Simple7702Account` v0.8 FloFi already installs through Circle.
- The operation carries no paymaster. The bundler estimates it with the signed authorization, and it never needs more than the maximum the owner agreed to:
  above it, nothing is sent and FloFi asks again.
- **Cost to know.** EntryPoint takes the maximum fee first and keeps what it did not use as that address's own deposit. It does not return to the
  wallet, FloFi's later batches do not use it, and FloFi does not withdraw it. The consent card says so before the person agrees. To keep it small, the
  maximum is one and a half times the gas price, not two.
- After the upgrade the address sends its own batches (above), without a bundler. A payment planned before the upgrade follows, because the chain is read when
  it is prepared.
- A request the network never included closes once a finalized block is past its deadline: its payments can no longer run. If it is included later,
  it can only cost its network fee.

## Platform fee

The policy did not change. A step of an open workflow run is never charged by its own flow on the deployed runtimes (`backend/integrated-fee.ts`), so
grouping steps loses no fee. One card run on the Canvas is charged by its own flow: it becomes a batch only when the batch carries the same fee or none is
owed. A development runtime that charges each step keeps each step in its own flow.

## Solana

- **Why one by one.** Privy shows one confirmation per transaction and returns the signature only when its screen closes. A blockhash lives about a
  minute, so several signatures collected first would expire in the person's hands.
- **After a cancel** the same step can be asked again once the chain proves that the earlier request expired and never landed (about 60 to 80 seconds). If it
  landed, or that cannot be proven, the run stops and is never repeated.
- **Why steps are not merged into one transaction.** Each builder returns a whole reviewed transaction with its own blockhash, compute budget and
  simulation, and reconciliation credits the owner's whole balance change to one step. Merging would need a new closed decoder, manifest and per-step
  reconciliation within 1,232 bytes and 1.4M compute units. Several payments of one asset already have that: Batch Payment.
- **Why the Editor stays step by step.** Its Review and signing accept only Batch Payment transactions on Solana, for every wallet.
- Legacy and v0 transactions and Cloak's own signing are unchanged.

## Telegram (P11)

**What happened in production on 2026-12-22.** FloFi issued two connection codes (21:42:55 and 21:58:44 UTC) and Telegram never called FloFi's webhook
after either one, not even with a request that was refused. The same path had linked chats on 12-17 and 12-21, 5 to 9 seconds after the code. So the
attempt stopped before the bot. The exact step that failed on that computer is not proven.

**The limit that belongs to Telegram.** START BOT on the `t.me` page only opens `tg://`, which needs an installed Telegram app. Telegram sends the message
only when the person taps Start inside the chat. FloFi can neither control nor observe those two steps.

**What was FloFi's, and is fixed.**

| Defect | Now |
|---|---|
| A second press sent the FloFi page itself to Telegram: the page and an unfinished automation were lost | Connect always opens a new tab; if the browser refuses it, the link stays on the page |
| Automations, My account and the Canvas card each asked for a code, and each new code killed the previous one | one open code for the page, in memory only; two minutes later Connect asks for a new one |
| A slow overview was aborted by every 4-second read, so a finished link never showed | a read in flight is joined |
| The page showed a code and instructions | Connect goes straight to the bot and the page shows the link by itself. Only when the browser refuses the new tab does it show "Open Telegram" |
| A stopped chat (`/stop`) that sent an invalid code broke its own turn and blocked the next valid one for minutes | it is answered, and the next code links |
| The same code pressed again in the chat it had just linked answered "not valid" | "already connected", for that chat only |
| A damaged Start link fell into the ordinary welcome | the bot says how to connect; a plain `/start` keeps its welcome |
| A linked account whose shown wallet it does not hold could neither disconnect nor reconnect | Disconnect is offered |
| Connecting switched the chat to English | the person's language stays |

Codes stay single-use, signed, account-bound and valid for 10 minutes. The bot, its menu, the webhook and its configuration did not change.

## Provider limitations that stay

| Provider | Limitation, verified on 2026-12-22 | Effect |
|---|---|---|
| Privy (react-auth 3.51.0, installed) | does not pass an EIP-7702 authorization list to its signer: a type-4 transaction cannot be signed. 3.52.0 and later forward it (read in the published packages, not tested) | a plain address cannot upgrade itself in a transaction it pays for |
| Privy | no `sendCalls` in the browser SDK, also in 3.54.0; the server one shows no confirmation and installs another delegate (Kernel) | FloFi builds the batch itself |
| Privy | one Solana transaction per confirmation, also in 3.54.0 | several steps are signed one by one |
| Privy | no screen for an EIP-7702 authorization | FloFi's own recorded consent is the confirmation |
| Privy smart wallets | a different address, dashboard configuration and a bundler | not used: they would move the person to a new address |
| Circle Paymaster | no evidence that it serves Robinhood Chain | network fees there are paid in ETH |
| Robinhood Chain | supports EIP-7702 and has EntryPoint v0.8 in its published list. The delegate's code there is known from third parties only; the public RPC was not reachable from the build environment | FloFi reads the chain before each use and refuses if the code is missing |
| Privy Bitcoin | opaque-hash signing only | unchanged: not enabled |

## Requirements to ship

| Item | |
|---|---|
| Database migrations | none (schema 48 stays) |
| New environment variables, contracts, paid services, dependencies, SDK upgrades | none |
| Production activation | none. Each flow keeps its own existing gate |
| Optional, owner's choice | `FLOFI_BUNDLER_RPC_4663`, only for the first Batch Payment of a plain address on Robinhood Chain. Not needed for anything else here |

## Needs the owner's authorization, not done

1. **Privy SDK 3.52.0 or later.** It would let a plain address upgrade and run its first batch in one transaction it pays in ETH, on the four networks and without a bundler.
2. **A bundler for Robinhood Chain** (`FLOFI_BUNDLER_RPC_4663`): a provider account and its cost. Item 1 would make it unnecessary.
3. **Review validity of swaps and liquidity (60 seconds).** With FloFi Wallet it often forces a second Review. 120 seconds would help, with an older displayed price.
4. **Approval confirmations.** Waiting for inclusion instead of final depth would save about 24 seconds on Ethereum.
5. **The second request after an approval** needs a click in FloFi. Opening it automatically would break the rule that every submission starts from a click.

## Found, not changed

- The Base swap Review does not show the network fee ("not available yet"); FloFi Wallet's screen does. Showing it needs a new bound field in the Review.
- Swaps on Arbitrum One and Ethereum ask for a second Review after the approval.
- A Batch Payment paid through Circle that also upgrades the address asks for three signatures. The Editor counts three, but one line says two.
- A Circle operation the network never includes keeps its run open. The new ETH operation closes (above); Circle's rule was not changed.
- External wallets receive Aave's request as a legacy transaction at twice the gas price, and probably pay all of it on Base and Ethereum.
- An expired multi-transaction Solana group of an external wallet is prepared again without proof that the earlier one never landed.
- A delayed group is planned as a user operation for any smart account that reports atomic batches, and refused later unless it is MetaMask's.
- Refresh in DeFi positions hides the wallet selector until the wallet list is read again. The rollback shell keeps its native selector.
- If another tab or device asks for a new Telegram code, Connect in the first tab may open the old one for up to two minutes. The bot says it is not valid.
- A wallet without an account that presses Start twice more than about a minute apart gets "not valid" the second time, although it is connected.
- A Telegram code pasted alone after a long silence is answered in the bot's default language.
- A tab opened before this deployment may have an Aave signature refused until it is reloaded. Nothing is signed or sent.
- `docs/deploy/AUTOMATIONS.md` says both that Vercel needs and that it does not need the automation variables.

## Live acceptance still needed

Each with small amounts and the owner's explicit approval:

1. From an address that already paid a fee in USDC through Circle: a Batch Payment, then an approval and swap from the Canvas. One confirmation each, in ETH.
2. Cancel that batch in Privy and authorize it again at once.
3. From a plain address with ETH and no USDC beyond the payments: a first Batch Payment on Base. Read the deposit notice, then compare the fee and the EntryPoint deposit.
4. An approval link with two Solana steps: confirm the first, cancel the second, wait a minute, confirm it.
5. Aave on Base: compare the fee paid with the maximum shown.
6. Telegram from a computer with the app, from one without it (Telegram Web), and from a phone; then disconnect and connect again.

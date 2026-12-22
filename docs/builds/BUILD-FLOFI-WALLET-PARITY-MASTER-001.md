# BUILD-FLOFI-WALLET-PARITY-MASTER-001

FloFi Wallet (the account's own wallet, powered by Privy) compared with every supported external wallet, on public mainnet, at base `c75924c`.

Everything below is proven by automated tests on mocked chains and closed doubles of Privy, UniSat and the relays. **No live wallet, real
transaction or hosted deployment was used.** Every "yes" in the matrix still needs live wallet acceptance (last section).

## Capability matrix

- **Before**: at the base commit. **Now**: after this build.
- **Status**: `implemented` (this build), `supported` (worked before; unchanged or only its wording changed), `blocked` (provider limit, verified in
  official sources), `MASTER-002` (reserved).
- External wallets work for every row unless the row says otherwise, and keep their exact behaviour.
- Paths are relative to `apps/reference-dapp/src/`.

### EVM networks

| Network | Protocol | Operation | External | Before | Now | Limit that stays | Source | Tests | Status |
|---|---|---|---|---|---|---|---|---|---|
| Base, Arbitrum One, Ethereum | Uniswap v3 | Swap with its approval, FloFi fee collected | yes | approval refused; Privy showed less than the owner pays | yes, exact gross amount and the fee named | Review time (note 1) | `server/managed-signing.ts` | `server/evm-swap-platform-fee.test.ts` | implemented |
| All four | Uniswap v3, WETH9 | Swap without a FloFi fee, wrap, unwrap | yes | yes | yes | note 1 | `state/public-testnet-store.tsx` | `server/base-swap.test.ts`, `state/public-swap-follow.test.tsx` | supported |
| Robinhood Chain | 0x Gasless | Swap, network fee in the sold token | yes | yes | yes | none | `server/zeroex-gasless/` | `server/zeroex-gasless/robinhood-gasless.test.ts` | supported |
| Ethereum | Transfer | ETH, ERC-20 | refused at Simulate | refused at Simulate | yes, every wallet | note 1 | `packages/reference-executor/src/native-transfer.ts` | `server/ethereum-runtime.test.ts` | implemented |
| Base, Arbitrum One, Robinhood Chain | Transfer | ETH, ERC-20, Stock Tokens | yes | yes | yes | note 1 | `state/robinhood-transfer-store.tsx` | `state/robinhood-transfer-store.test.tsx` | supported |
| Base, Arbitrum One, Ethereum | Transfer, swap | From an address FloFi upgraded to pay a network fee in USDC | not affected | refused as an unverified smart account | yes | only the two reviewed delegates | `packages/reference-compiler/src/account-code.ts` | `server/smart-account-transfer.test.ts`, `server/arbitrum-runtime.test.ts` | implemented |
| Base, Arbitrum One, Ethereum | Aave V3 | Supply, borrow, repay, withdraw, approvals | yes | yes | yes | none | `state/supply-store.tsx` | `server/managed-signing-flows.test.ts` | supported |
| Robinhood Chain | Aave V3 | any | no | no | no | Aave is not deployed there | | | protocol limit |
| All four | Uniswap v3 | Open, collect, partial withdrawal, exit, close | yes | yes | yes | none | `state/uniswap-liquidity-store.tsx`, `state/uniswap-position-store.tsx` | `server/managed-signing-flows.test.ts` | supported |
| Base, Arbitrum One, Ethereum | Batch Payment | One asset, several recipients | EIP-5792 wallets | yes, as one Circle-paid operation | yes, and Privy's screen now lists every step | always pays the fee in USDC | `server/managed-signing.ts` | `server/managed-signing-circle.test.ts` | implemented (text) |
| Robinhood Chain | Batch Payment | One asset, several recipients | EIP-5792 wallets | no | no, said before Simulate | needs atomic batching | `workflow-runs/execution-groups.ts` | `workflow-runs/execution-groups.test.ts` | MASTER-002 |
| Base, Arbitrum One, Ethereum, Robinhood Chain | Certified Router (LI.FI, Across) | Approval, deposit, 12 routes | yes | yes | yes | note 1 | `state/router-store.tsx` | `state/flofi-wallet-evm-stores.test.tsx` | supported |
| From any EVM network | Universal router (Relay, Mayan, LayerZero for BRS), native BTC included | Approval, unwrap, deposit | yes | yes | yes | note 1 | `state/universal-router-store.tsx` | `server/managed-signing-flows.test.ts` | supported |

Note 1: FloFi is the only sender for this wallet and never sends a confirmation made after the Review expired. The person has at least 20 seconds
to confirm. See "Decisions for the owner".

### Solana

| Protocol | Operation | External | Before | Now | Limit that stays | Source | Tests | Status |
|---|---|---|---|---|---|---|---|---|
| Any | Legacy and v0 transactions, a foreign fee payer, a co-signer that signed first | yes | v0 only; the signer slot was assumed and the signature not verified | both formats, exact signer slot, every other byte and signature kept, signature verified | version 1 and Devnet refused; one transaction per request | `wallet/flofi-solana-wallet.ts`, `wallet/flofi-privy-signer.ts`, `packages/reference-compiler/src/solana.ts` | `packages/reference-compiler/test/solana-message.test.ts`, `wallet/flofi-privy-signer.test.ts` | implemented |
| Jupiter Perps | Open or increase long and short, close (SOL, BTC, ETH) | yes | refused | yes | the transaction lives about 30 seconds | `server/managed-signing.ts`, `state/jupiter-perps-store.tsx` | `server/managed-signing-perps.test.ts`, `state/jupiter-perps-store.test.tsx` | implemented |
| Jupiter Swap | Swap, fee in SOL or in a token (Kora) | yes | yes | yes | none | `state/jupiter-store.tsx` | `server/managed-signing-kora.test.ts` | supported |
| Transfer | SOL and tokens, Kora included | yes | yes, FloFi fee not shown by Privy | yes, fee shown | none | `state/solana-transfer-store.tsx` | `server/solana-transfer-platform-fee.test.ts` | supported |
| Kamino Lend, Jupiter Lend | Supply, borrow, repay, withdraw | yes | yes | yes | none | `state/solana-lending-store.tsx` | `server/managed-signing-flows.test.ts` | supported |
| Orca | Open, partial withdrawal, collect, exit | yes | yes | yes | none | `state/solana-liquidity-store.tsx` | `server/managed-signing-flows.test.ts` | supported |
| Relay, Mayan | Bridge from Solana, native BTC included | yes | yes | yes | none | `state/universal-router-store.tsx` | `server/managed-signing-universal.test.ts` | supported |
| Batch Payment | One transaction, 2 to 8 recipients | yes | refused when FloFi had connected the wallet by itself | yes | none | `components/user-funded-browser.ts` | `components/editor-workflow-run.solana-batch.test.ts` | implemented |
| Several steps | One prompt for all | yes | one prompt per step | one prompt per step | multi-transaction signing | `workflow-runs/execution-groups.ts` | `workflow-runs/execution-groups.test.ts` | MASTER-002 |

### Cloak (Solana)

| Operation | External | Before | Now | Limit that stays | Source | Tests | Status |
|---|---|---|---|---|---|---|---|
| Unlock, private balance, history, recovery, encrypted journal, another device | yes | yes; a refusal lost its reason | yes, the wallet's own reason | none | `privacy/account.ts` | `privacy/flofi-wallet-standard.test.ts` | supported |
| Private transfer, withdrawal, private swap | yes | yes, except "Send privately" on the Send card: Privy's window opened behind it | yes | none | `components/cloak-chat-card.tsx` | `privacy/operations.test.ts`, `e2e/cloak.staging.ts` | implemented |
| Deposit (SOL, USDC, USDT, BRS) | yes | yes; a cancel read as a failure, and a page update could waste the one signature | yes | one Review, one signature | `privacy/operations.ts`, `app/flofi-wallet-action.ts` | `privacy/operations.test.ts`, `server/cloak-deposit.test.ts` | implemented |
| Token deposit when Cloak's relay cannot supply its lookup table | yes | refused | yes, one extra confirmation whose cost the Review counted | only with enough SOL for it | `app/flofi-wallet-action.ts` (`floFiDepositSetupGate`) | `privacy/operations.test.ts`, `server/cloak-deposit.test.ts` | implemented |
| Wallet switching, private schedules | yes | one failed session read disconnected the wallet and locked the account | yes; only a real sign-out does | none | `app/flofi-wallet-action.ts` | `wallet/flofi-wallet-sync.test.ts` | implemented |

Keys, note secrets and Cloak's own signatures stay in the browser, as before. The server gates receive the public deposit fields only.

### Bitcoin

| Operation | External (UniSat) | Before | Now | Limit that stays | Source | Tests | Status |
|---|---|---|---|---|---|---|---|
| Create, receive, balance, export | yes | yes; the limit was said only after creating | yes; the limit is said before creating and before funding | none | `components/dashboard/bitcoin-wallet.tsx` | `components/dashboard/bitcoin-wallet.test.tsx` | implemented (text) |
| Send and bridge after exporting the key to UniSat | yes | hidden for the exported address | yes | the key is held by UniSat | `components/dashboard/bitcoin-wallet.tsx` | `components/dashboard/bitcoin-wallet.test.tsx` | implemented |
| Send BTC from FloFi Wallet | yes | no | no | Privy signs only an opaque hash | `server/bitcoin-wallet/transfer-service.ts` | `server/bitcoin-wallet/transfer-service.test.ts` | blocked |
| Bitcoin-origin bridge from FloFi Wallet | yes | no | no, said on every card | depends on the row above | `components/approval-bitcoin-bridge.tsx` | `components/approval-bitcoin-bridge.test.tsx` | blocked |

### Surfaces

| Surface | Before | Now | Status |
|---|---|---|---|
| Chat, Canvas, Editor, Execute, Dashboard, Portfolio actions | same stores and gate; refusal reasons lost in transfers, Jupiter, Solana bridges and Batch Payment | the wallet's own reason everywhere; a Review with too little time left reserves nothing | implemented |
| Approval links (Telegram, ChatGPT, Claude, automations) | FloFi Wallet had to be picked again each time, and signed-out people were told to install an extension | the wallet this browser already used comes back by itself; sign-in returns to the proposal | implemented |
| Telegram and MCP | propose only, no key and no signature | unchanged | supported |
| Inside a ChatGPT or Claude frame | not offered | not offered: the page opens FloFi instead | intentional |
| Execution status | a swap could stay "in progress" on the web after Telegram reported it | every surface reads the same record and stops at the final state | implemented |

## Execution status (P11): the causes

A 0.1 USDC swap on Base was reported by Telegram while its card stayed "Execution in progress".

1. The page stopped following at the first read that failed or at the end of its schedule, and nothing read the record again.
2. When the worker recorded the result first, the page's next check answered an error, and the card never moved.
3. A confirmed swap whose balances could not be read yet was treated as finished without a result.
4. A page that lost the answer to FloFi's own broadcast knew no hash, and a swap on Base binds no transaction number to find it by.
5. A reverted swap recorded no error code, so its Telegram message and its workflow step never ended.

All run stores now share one schedule and one rule for the durable record (`domain/settlement-sync.ts`, `state/settlement-sync.ts`): read while the
page is visible, never replace a newer state with an older one, stop at the final state, never send anything. FloFi records the hash of a swap it
broadcasts. Old rows are not migrated: opening them settles them. A step whose result is not known stays withheld through those reads, also after it is
edited and the edit undone.

## Bitcoin: the provider limit

Checked on 2026-12-22 in the SDKs pinned here, in the newest published ones (`@privy-io/react-auth` 3.54.0, `@privy-io/js-sdk-core` 0.83.0,
`@privy-io/node` 0.43.0) and in the live documentation.

- Privy lists Bitcoin as Tier 1, signature only: `https://docs.privy.io/wallets/overview/chains`. The one signature these wallets give is over an
  opaque hash (`https://docs.privy.io/api-reference/wallets/raw-sign`). Privy does not decode the transaction, shows no confirmation and has no policy
  for it.
- Its PSBT provider refuses TEE wallets (`unsupported_wallet_type`), which these are.
- Signing that hash would be blind signing, so FloFi keeps `BITCOIN_WALLET_SIGNING_UNAVAILABLE`. `server/provider-boundary.test.ts` fails if any
  module starts naming those calls.

**What unblocks it**: Privy ships PSBT signing with a confirmation screen for `bitcoin-segwit` TEE wallets. Existing addresses stay. Then:
`accounts/privy-context.tsx` and `privy-client.tsx` get a `signBitcoinTransaction(address, psbt, review)`; `transfer-service.ts` drops its refusal and
stores the proven wallet kind instead of the literal `UNISAT`; `bridge-service.ts` and `app/bitcoin-transfer-action.ts` accept it; the send and bridge
cards take either signer. The engine already verifies any returned PSBT against its Review before the only broadcast.

## Differences kept on purpose

| Difference | Why |
|---|---|
| Legacy gas, access lists, blob fields, unknown wallet methods and personal messages other than FloFi's own are refused | exact Review binding; no live flow needs them, and Aave's legacy request is converted |
| One signature per reviewed attempt; a cancel needs a new simulation | single-use claim |
| After a failed signature Privy's own "Retry" signs another blockhash, which is dropped | provider behaviour; nothing is sent |
| A Solana signature arrives only when Privy's success screen is closed | provider behaviour; the screen now says so |
| "Sign with Phantom or Solflare" inside Telegram | a deeplink to a wallet app, which Privy does not have; the approval link is this wallet's path |

## MASTER-002 handoff

- **Where batching is decided.** `components/user-funded-browser.ts` (`walletProfile`) reports FloFi Wallet as `atomic: {}` and `signMultiple: false`.
  `workflow-runs/execution-groups.ts` plans from that: `EVM_WALLET_BATCH` and `SOLANA_SIGN_ALL` are never planned for it.
- **EIP-5792.** `wallet/flofi-evm-provider.ts` refuses `wallet_sendCalls` and `wallet_getCapabilities`. A batch needs its own flow in `SIGNING_FLOWS`, a
  resolver that matches every call of the group, and one claim for the whole group.
- **Upgraded addresses.** FloFi installs `Simple7702Account` v0.8 inside the first Circle-paid operation. Verified delegates are the closed list
  `EIP7702_DELEGATE_NAMES`; the allowlist is by address. Privy signs the authorization with no screen of its own, so FloFi's recorded consent is the
  confirmation (`evm_sign_authorization`).
- **Circle.** Base, Arbitrum One and Ethereum only: Robinhood Chain has no pinned contracts, so a Batch Payment there needs atomic batching.
- **Several Solana transactions.** Privy signs one per request. `parseSolanaWire` and `solanaSignerSlot` already read any legacy or v0 transaction;
  `requestThroughPrivy` handles one transaction and one claim.
- **Fees of a group.** A grouped run never carries the FloFi fee on a swap step.
- **Kora** serves a swap and a transfer, not a group of transactions.

## Requirements to ship

| Item | |
|---|---|
| New environment variables | none |
| SDK upgrades | none |
| Privy dashboard changes | none |
| Database migrations | none |
| New dependencies | none |
| Production activation | none: the existing gates of each flow apply |

Aave, bridges, swaps and transfers keep their existing deployment gates. What is on in production was not read.

## Security

- The signing gate got stricter: Solana bytes are parsed (slots, signer, version, trailing bytes) and compared whole; a returned signature is verified
  before it leaves the signer.
- New signing authority: Jupiter Perps, for the exact bytes its own service prepared after the Review was accepted; and Cloak's one lookup table, whose layout,
  owner and cost are pinned, once per Review that counted it.
- `/approve` reconnects only a FloFi Wallet this browser already used or proved, always one of the signed-in account's own. The last choice of a Solana
  wallet is remembered by name, so a second account on the same browser gets its own wallet back. It shares a public address with the page and signs nothing.
- After FloFi Wallet's session ends, the page never falls back to another wallet by itself.
- `safeReturnPath` accepts two more exact paths, `/approve` and `/connections`, without query or fragment.

## Fixed on the owner's request while certifying

The Canvas Automation card read its rules before the page knew whether the wallet was proven, then threw that answer away and read again. Right after a
reload the card emptied and closed a list the person had just opened (`automations.spec.ts` failed on it, also before this build). It now waits for that
check and reads once (`state/canvas-automation.tsx`). What it may show, and to whom, is unchanged.

## Pending, not in this build

- **A tab closed on Privy's screen keeps the transaction number reserved.** Affects FloFi Wallet transfers, bridges, Aave and Uniswap liquidity: a new
  request of that kind on that network is refused until another transaction uses the number. A cancel in Privy, and a confirmation made after the
  Review expired, do release it.
- Copy left as it was: the waiting notice says "you can navigate", which is wrong for this wallet; phone hints name only MetaMask and Phantom.
- At 390 px the compact `/approve` header cuts off "Sign in again to use your FloFi wallet." Its button stays visible.
- The V2 Editor hides the other Authorize reasons (for example a wallet still loading), as before; only "Sign in again" shows there.

## Decisions for the owner

1. Send a confirmation signed in time but received shortly after the Review expired? An external wallet's still goes out. Not done.
2. For every wallet: after a declined transfer, another transfer on that network is refused until the same one is sent or another transaction uses its
   number. The same holds after a declined swap on Arbitrum One and Ethereum. Existing rule, not changed.

## Live acceptance still needed

Each with small amounts and the owner's explicit approval:

1. Jupiter Perps: open and close, then cancel one request in Privy.
2. A swap with the FloFi fee on Base: approval, then the swap. Compare the amounts on Privy's screen.
3. An Ethereum transfer, and a transfer from an address that already paid a fee in USDC.
4. Solana Batch Payment right after signing in, without picking the wallet.
5. An approval link from Telegram: signed out, then signed in with the wallet used before.
6. Cloak: send privately, deposit and cancel.
7. Bitcoin: export an unfunded wallet's key to UniSat and check that the address is the same.

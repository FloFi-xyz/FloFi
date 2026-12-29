# BUILD-FLOFI-EXECUTION-CONSISTENCY-001

The operation a person reviewed, authorized and signs is always the same run. Base: `8db65fb0`. The race was found in
[BUILD-FLOFI-CI-RELIABILITY-001](BUILD-FLOFI-CI-RELIABILITY-001.md#5-for-the-owner).

Client stores only. No server, migration, dependency, fee, network, permission, CI or wording changed. Nothing to activate in production.

## 1. Root cause

A store keeps one run on screen and wrote every answer about any run into that place. Three moments could bring an answer about another run:

| | Moment | Effect before |
| --- | --- | --- |
| A | The saved run is read when the page opens, and the person reviews again before the answer | The old run took the new one's place |
| B | An edit withdraws a Review, and the person reviews again before the answer | The withdrawn run took the new one's place |
| C | The wallet is open, which frees the page, and another operation is reviewed | The first run's hash, refusal or error took its place |

**Confirmed** (reproduced against the previous stores, no real funds or signatures):

- A in ten stores, B in eight and C in eight. The Solana composition has the same code as Solana liquidity for C: corrected, its case not reproduced.
- Lending asked the wallet to sign a Review that had been replaced on the server.
- The Uniswap position store asked the wallet to sign a run no longer shown, from an Execute left over from the previous Review of the same operation.
- Router, Uniswap position and the public swap asked the wallet to sign a plan edited while the request was being prepared.
- Solana liquidity submitted a transaction signed after the connected wallet changed, and a late first position erased the second one's position key.
- Solana swap, transfer and liquidity submitted a signature given for a run already replaced by a new simulation of the same plan.
- 0x Gasless submitted a signed swap after it was edited or simulated again, and let another swap be prepared while the first was being relayed.
- Aave saved a confirmed approval's hash as the hash of the Supply that follows it, so a reload could report the wrong transaction.

**Theoretical.** Next runs Server Actions one at a time per page. A plain read sent when the page opens is normally answered before a later simulation, so A needs a
chained read (a saved hash is reported first, or Across asks for its capability first) or a navigation that jumps the queue. No case is known in production.
The server refused, and still refuses, a Review that is not the authorized one of its own run.

## 2. Correction

The same convention in each store, with the ids the stores already had. No new state machine or module.

- The store knows which run it shows. The saved run is adopted only when none was accepted since the page opened.
- The answer that withdraws a Review applies only to that Review.
- An execution's answers and errors reach the screen only while its run is the one shown. They always reach the server.
- Execute refuses a run that is no longer shown. Immediately before the wallet the store checks the run and the plan again, beside the account and network checks it had.
- Where the page submits what the wallet signed (Solana, 0x Gasless), it checks again after the signature. A newer simulation still on its way counts as a replacement.
- The public swap, and a bridge handed to the Router, wait for the saved run's read only while that read is still on its way: the same operation may be in flight.
- A request declined after the same plan was simulated again still holds the wallet's nonce. The next "Simulate again" continues it (Aave and EVM transfer).
  Only its run id is added to the entry this browser already keeps, so a reload does not lose it.
- The hash that only this browser holds is no longer erased by a later read that does not know it yet.

A refusal uses the codes and texts the stores already had, and leads to the existing "Simulate again".

| Store | A | B | C |
| --- | --- | --- | --- |
| Uniswap position, Uniswap liquidity, Solana liquidity, Solana composition, Aave supply, EVM transfer, Lending | Fixed | Fixed | Fixed |
| Across | Fixed | Not applicable | Not applicable |
| Router | Fixed | Late error only | Fixed for a bridge taken over from the bridge card |
| Universal Router | Already safe | Fixed | Fixed (late re-quote) |
| Jupiter swap, Solana transfer | Already safe | Already safe | Fixed |
| Public swap (test networks, mainnet catalogs, 0x Gasless) | Fixed | Not applicable | Fixed |

**Read and not affected:** Solana lending, Jupiter Perps, the workflow run of the Editor, settlement sync, and the two local modes, which save no run.

**Not changed:** `bridge-store`, `liquidity-store`, `cow-store`, `bridge-swap-store` and `composition-store`. They are local rehearsals and never run in the public product.

## 3. Tests

- `state/execution-revision.test.tsx` runs the same cases on eight stores with one scripted server: a saved run read late (same wallet, and another wallet connected
  meanwhile), a normal recovery, a late withdrawal, and Lending at the wallet.
- The suites of the stores gained the cases that need their real services: late hash and late refusal, an edit during the hand-off, a leftover Execute, another wallet
  connected while the first one signs, a second position accepted meanwhile, and a request declined, continued and sent once, also after a reload.
- 88 of these cases fail with the stores of `main`. The rest hold recovery and the ordinary path, which did not change.
- `gas-payment.test.ts` reads the public swap store's source: only the name of the variable it looks for changed.
- They wait for the event, not for a time. All run in the existing unit job.

## 4. For the person

Nothing new to confirm or read. The ordinary path makes the same requests. The two waits exist only right after a reload, while the saved run is still being read.
An edit during an open Router or bridge request used to repeat the withdrawal on every answer; it no longer does.

Two things behave differently:

- If another operation was reviewed while the wallet was open, the first one's result is no longer shown over it. It stays in the Dashboard and is reconciled there.
- On Solana and with 0x Gasless, a signature given after the plan, the run or the wallet changed is not submitted. The card asks for a new Review.

## 5. Limits

- The page keeps one saved run per store in the browser. When a newer Review takes its place, the earlier one is followed from the Dashboard, not from the card.
- Two tabs of the same store are not coordinated by the page. The server's lease and the authorized Review decide.
- A wallet that sends the transaction itself (EVM) can still send an earlier request confirmed late. It is recorded on its own run and followed there.
- An EVM request stopped or declined keeps its nonce reserved for the same plan, as before. A different plan waits until the wallet uses that nonce.
- Lending composition (Base Sepolia only) records a stop after the hand-off as unknown, not as unsent. Changing that needs the server.
- If the report of a stopped public swap is lost, its attempt stays open, as a lost refusal already did.
- The live wallets were not exercised: the suites use scripted ones.

## 6. For the owner

Found by the review, older than this build and with another cause, so not changed: after an ordinary decline of an EVM transfer, "Simulate again" prepares a transfer
that cannot begin (`TRANSFER_NONCE_ALREADY_RESERVED`) until the wallet uses that nonce. Nothing is sent. Aave already continues the declined request in that case;
the same rule in `robinhood-transfer-store.tsx` (`simulate`) would solve it.

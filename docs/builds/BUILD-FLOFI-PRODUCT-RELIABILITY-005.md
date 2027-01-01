# BUILD-FLOFI-PRODUCT-RELIABILITY-005

Five reliability items on main `2514ced0` (after #421). One PR, no new network,
provider, dependency, migration, environment variable or fee rule. Every test here
uses invented data, replay or loopback. No real transaction was sent, and no ticket
is closed by a test in this record. Production identifiers stay out of this public
repository.

| Item | Cause | Proven by |
| --- | --- | --- |
| P00 browser job 11 of #421 | A test ended with a request still inside its own route. The context's teardown broke it, and the next test took the error | CI logs and trace, and a directed reproduction |
| P01 KAN-164 Phantom alert | The bridge handed Phantom a transaction another key had already signed. Phantom asks to sign first | The composition and Phantom's documentation. That it was the only reason is **not proven** |
| P02 KAN-163, KAN-122 receipts | After a reload the record that proves a step was read and its link and fee dropped. One Aave deposit was shown as two amounts | Unit and rendered tests over real service records |
| P03 Aave withdrawal | The health factor rule of collateral was applied to assets that back no debt | Compiler, reconciler and batch tests for every registered reserve |
| P04 Meteora + Phantom | The same zero priority fee #420 fixed for Orca | The same wallet change, replayed on the Meteora service |

## P00 Certification of main

- The failing job ran the `chat-agent` profile. The error, `route.fetch: Request
  context disposed`, was reported on the UFA-005 test, whose own screenshots were all
  made. It came from the route of the test before it, UFA-008, which fetches the real
  page answer and changes the gas price in it.
- Reproduced with a slow answer at the end of UFA-008: without the change the next test
  fails with the same message, with it both pass.
- UFA-008 now leaves the page and waits for the requests of its own route before it
  ends. An error inside the route still fails the test. No assertion, retry or time
  limit changed.
- Product code was not involved. Other specs fetch inside a route too. None was seen
  to fail, so none was changed.

## P01 The bridge from Solana

What the records show: that wallet had one bridge from Solana to Arbitrum that day.
It was prepared, signed, submitted, delivered and reconciled, and the ticket was
opened while the delivery was pending. The alert belongs to the operation that
completed, not to another request. The amount and the network fee match the Review,
and the wallet added nothing to the transaction.

- The route was Mayan direct, whose transaction has two signers: the owner, and a
  one-use account that carries Circle's message. FloFi's server made that key and
  signed with it at Review, so Phantom received a partly signed transaction. The swap
  and the Orca position made minutes before, where Phantom signs first, had no alert
  reported.
- The key is now made in the browser. It cannot be exported, signs once and is never
  stored. The server receives only its address, compiles and simulates with it, and
  hands the wallet a transaction nobody has signed.
- After the wallet, the key signs only the reviewed message, or that message plus the
  Lighthouse checks FloFi already accepts elsewhere. Anything else is refused and
  nothing is sent. The server and the settlement proof check both signatures over the
  bytes that were sent.
- The server says that it takes the key, and the page sends it only then. It refuses an
  address that already has an account on chain.
- After a reload, or in another tab, the key is gone. Authorize then shows a fresh
  Review of the same run and does not open the wallet.
- Relay, Mayan Swift, Across, LI.FI and LayerZero are unchanged. Reviews made before
  this change, and callers without a browser key, keep the former rule.

Known limit: a wallet that signs first could also change the network fee, and this
deposit authorizes no change, so it would be refused and nothing sent. In the last 30
days of production records no wallet changed the fee of a Solana transaction that
already carried a priority price, as this one does. No new fee rule was added.

Not proven, and needed to close the ticket: the text of the alert (a screenshot), or
Phantom's own reason for that domain and transaction. Phantom also warns when it
cannot predict a result, and by domain reputation. If the alert appears again with
this change, the next step is Phantom's review form with the new transaction. FloFi
does not tell anyone to ignore it.

## P02 Receipts

- A completed step opened again shows its transaction, the network fee the chain
  charged and its amounts, as in the visit that ran it. They come from the reconciled
  record that proves the step, and only the wallet that ran it sees them.
- This covers every step-by-step runtime, a workflow of one action included. A card run
  with one confirmation keeps its own record and links, as before.
- The fee is the one the owner paid. Gas a relayer paid, and an account cost of zero, are
  no longer listed as a cost.
- "You supplied" and "Position change" are one movement. The second is now under "View
  details", in Execute, in the chat's plan and in the saved receipt.
- The chat ends with what was done ("Supply completed. You supplied 0.00005 WETH to
  Aave on Arbitrum One.") when the record proves it: Aave operations and added
  liquidity. Other actions keep the status sentence they had. The model that reads the
  conversation still receives no amount.
- The Orca fee loop (#420) was not touched. The network notice of the current step was
  read again in code and no difference was found.

## P03 Withdrawal of an asset that is not collateral

- The compiler asked for a health factor of 2 before and after every withdrawal. An
  asset that is not collateral does not enter that calculation, so the rule now applies
  only where the asset backs the debt. The policy, the reconciler and the one-signature
  batch follow the same test.
- If the collateral state cannot be read, the asset counts as collateral.
- Unchanged: the limit of 2 for borrowing and for collateral, liquidity, balance, debt,
  simulation and the authorized amounts. Aave's own checks still run in the simulation.
- Every registered Aave reserve is covered by the shared compiler. Avalanche is covered
  when it is registered, and stays off.
- A Guardian's own proposal to withdraw keeps its more careful rule. Its refusal still
  says that the deposit backs the loan, which is not true of this kind of deposit.

## P04 Meteora + Phantom

- Reproduced: the profile asked for no priority fee, and a fee set by the wallet was
  refused every time.
- Meteora uses the price reviewed in #420 and the same ceiling rule. The Review shows
  the estimate and the most the wallet may set: 0.00029 SOL to open a position. Above
  it nothing is sent and a new Review is asked for.
- All other instructions are checked as before. Meteora's execution switch is not
  changed.

Limits: a wallet short of SOL for a collection or an exit still gets the general
simulation error, as on Orca. The compute Meteora really uses was not measured on
mainnet, and the ceiling uses the profile's limit. Collecting and closing also need
about 0.00029 SOL available. Meteora's estimated cost rises by the priority fee in
yield comparisons.

## Deploy

No configuration is needed. Deploy the worker, then the API, then the web: an older
API refuses the new argument of a bridge simulation, and an older worker cannot verify
a deposit signed in the new order. An older worker that reads one marks the
bridge as divergent for good, although the money arrives. To go back, reverse the order,
and only after the open Mayan deposits and Aave withdrawals have reconciled.

## Review and checks

Eleven specialists read the change once: security, workflow, bridge, lending,
liquidity, wallet execution, frontend, chat, infrastructure, swap and automations. Every
confirmed finding was fixed or is a limit above. The ones that mattered most:

- After a withdrawal on Orca the chat would have said "You deposited 0 and 0".
- A bridge between Solana and an EVM network still had no receipt after a reload.
- A relayed swap showed the relayer's gas as the owner's fee.
- The chat lost the warning about an allowance left after a Uniswap deposit.

Tests: the unit suites of every changed file and of what imports them, types, lint and
the affected browser cases on loopback. CI runs every suite.

## Out of scope, found here

- A Uniswap collection, withdrawal or exit that completed cannot be proven again after a
  reload once another step is added: the step stays "not confirmed". It fails closed and
  predates this build.

## Product retests before closing

1. KAN-164: a small USDC bridge from Solana to Arbitrum with Phantom. Keep a screenshot
   if any alert appears.
2. KAN-163: open a position on Orca, reload, and check its link and network fee.
3. KAN-122: a small WETH deposit on Aave. One operation at the end, the position under
   "View details", and the sentence in the chat. Then the network notice at each step.
4. P03: withdraw an asset that is not collateral from an account with a loan below 2.
5. P04: only after the owner enables Meteora: open, collect and close with Phantom.

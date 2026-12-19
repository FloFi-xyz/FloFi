# BUILD-PRIVACY-010 — Cloak native experience, FloFi Wallet deposits and privacy completion (staging)

Base `origin/staging` `82a18baaafeb7002fd80f1b8092475bcb1be1f50` (PR #334, BUILD-PRIVACY-009). Target: `staging`.
No dependency, lockfile, license scope, migration or production setting changes. Cloak stays compiled in only on the staging Preview.
No transaction was built for submission, signed or broadcast by this build. Every Mainnet financial outcome remains the owner's to execute.

Evidence levels used below: **implemented** (code present), **engineering-certified** (unit, PostgreSQL and browser suites on fixtures),
**read-only Mainnet evidence** (public chain data read by an operator-only test), **real-wallet verified** (none in this build),
**awaiting owner execution** (every financial operation).

## Completion matrix

| | Scope | Status | What is not done |
| --- | --- | --- | --- |
| P01 | Public/private choice | Implemented, browser-certified | No "send privately instead" switch inside the public transfer card: the public cards are unchanged |
| P02 | Portfolio and private balances | Implemented, browser-certified | Asset choice is a native select with balances, not the token selector dialog |
| P03 | Chat | Implemented, unit- and browser-certified | Parsing is a local grammar by design; unusual phrasings fall to "unavailable", never to a public action |
| P04 | Canvas | Presentation aligned; behaviour as delivered in 008 | Private steps are a panel beside the public canvas, not cards in the public workflow (see P04) |
| P05 | Batches, payroll, automations | Implemented, PostgreSQL- and browser-certified | No unattended private execution: Cloak has no delegated spend authority |
| P06 | Wallet, onboarding, mobile, FloFi Wallet deposits | Implemented, unit-certified | No real wallet or device was used; FloFi Wallet deposit has no browser journey (see P10) |
| P07 | RPC privacy and submission policy | Implemented, unit-, browser- and read-only-Mainnet-certified | On the protected staging Preview cookie-free reads are blocked by Vercel (see the decision below) |
| P08 | Performance | Measured on fixtures | The deployed staging app was not profiled with this build (it is not deployed) |
| P09 | Design consistency | Applied to every Cloak surface | — |
| P10 | Browser certification of the staging variant | Four journeys in CI's `Cloak staging bundle` stage | Proof generation, relay submission and any signed transaction are outside fixtures |

## P01 · Public or private, chosen in place

- **Portfolio** opens on the public balance, exactly as before. Beside it is one choice, `Public balance | Private balance`. Nothing private
  loads or is asked for until the person chooses it. The earlier Cloak section below the positions is gone.
- **Operations** are chosen where they happen: Deposit into private balance, Send privately, Withdraw to a public address, Swap private SOL.
  Each states its boundary in one sentence at composition and again at Review (a deposit and a withdrawal are public; a private send hides
  amount and recipient and needs a `cloak_` address; a swap pays out to the public account).
- **What stays private** is one click away in the panel: what Cloak hides, what Solana shows, what FloFi's server can see, where the keys are.
- **No silent conversion.** A request that asks for privacy never becomes a public card. A private swap towards anything but USDC or USDT is
  refused instead of being read as USDC. A public request is never made private.

## P02 · Portfolio

- States: signed out or no compatible wallet, locked (what the two signatures do), unlocking, reading, verified zero, funded, read failed
  (the account stays unlocked; Refresh retries without new signatures), reads blocked by a sign-in wall (see P07), locked again.
- Balances per asset: available, in progress, value at verified public prices or "Unpriced". The private total is shown only when every held
  asset has a verified price. It is never added to the public total: the combined figure of 008 was removed because the two reads refresh at
  different moments around a deposit or a withdrawal and could count an amount twice.
- Asset options show the available balance and list funded assets first. Receive shows the `cloak_` address with copy and a QR generated in
  the browser. Refresh, Lock and "Delete private history" are in the panel.
- Locking, a wallet change, sign-out, another FloFi profile or leaving the page drops the keys and the balance from the screen.

## P03 · Chat

Private requests are read by a local grammar, never by a model, and are not written to the transcript. Added in English and Portuguese:
balance questions ("Qual é o meu saldo privado?"), swaps ("Troque meu SOL privado por USDC"), several payees with one amount each,
recurring payments ("every month", "semanal"), corrections of the open draft ("actually 7", "na verdade 7,5", a pasted address).

- One actionable private draft per conversation: a correction replaces the card instead of stacking a second one. A balance question
  asked while a draft is open answers below it and ends nothing: the draft and private mode stay, so the next message is still private. While an operation is
  executing, its card is never replaced or removed: a correction or "exit" is answered "A private operation is still in progress…".
- In private mode a message the draft cannot take is answered "That did not change the private draft…" and is not passed on as a public
  request. "exit" / "sair" leaves private mode; public chat then behaves as before. A balance answer starts no private mode.
- Nothing the person wrote is guessed at: a grouped number ("1,000"), two numbers in a correction, a swap that sells anything but SOL, a
  withdrawal towards a `cloak_` or EVM address and a payment "to my vendor" are refused or read as what they are, never as a smaller
  amount, a reversed sale or a payout to the person's own wallet. A schedule is created only when one is asked for ("schedule…",
  "every week", "mensalmente"); "my monthly salary" is an ordinary payment.
- On staging, a private request FloFi cannot read is answered with what can be asked for, instead of "unavailable".
- The card speaks the language of the reply. Preparation, Review, wallet authorization and the outcome all happen in the card.
- The optional "Assistant help" still sends only the operation type and the names of missing fields, after an explicit click.

## P04 · Canvas

The private workflow panel of 008 (ordered private steps, a deposit that waits for the public steps of the same Canvas to settle, encrypted
save and open) is unchanged in behaviour and now uses the product's buttons, selects, notes and surface tokens.

Private steps are not cards of the public workflow, and that is deliberate: the public workflow document is stored and sent to FloFi's
server, and a private step's amount and recipient must not be in it. Putting private cards on the same canvas needs a client-only overlay of
the canvas model. Remediation: a build that adds client-held nodes to the canvas renderer without adding them to `SemanticWorkflow`.

## P05 · Batches, payroll and scheduled private payments

- Batch lines: one address and at most one amount per line, decimal comma accepted, an equal amount excludes per-line amounts; an ambiguous
  line is refused instead of guessed. Each payment keeps its own Review, approval and outcome; the Review stays on screen with its result.
  After a run the form lists only the payments that did not finalize, so reviewing again cannot pay a finalized payee twice.
- Schedules: create, edit (`reschedule`, which dismisses a pending run and never offers again a period the person already signed for;
  neither does a resume), pause, resume, cancel and delete. A run is authorized only after every refusal that needs no record (pause,
  expired Review, an input in use, the same payment still open), and is offered again inside its window when its payment provably sent
  nothing (a declined wallet prompt). Daily, weekly (by weekday name) and monthly. A due run is a reminder with a six-hour window; the
  payment is prepared, reviewed and signed by the person each time. Without Telegram linked to the account there is no notice: the run
  waits in the list, and the copy says so.
- A batch line with an ordinary Solana address is a public withdrawal. The batch form now says so in words, not only in the Review's
  "Public" cell.
- Automations page: a "Private payments" section loads the same list and the scheduling form on demand.
- Telegram reminders link to the private status view and carry no amount, asset, recipient or schedule id. Telegram can tell that a FloFi
  review is pending, at the schedule's cadence. The server keeps frequency, time and time zone in clear; the payload is sealed.
- Unattended private execution is not offered. Verified in the pinned SDK 0.2.26: every spend needs the owner's keys in the browser and a
  wallet signature that authenticates the relay request; there is no delegated or session authority. Remediation requires an upstream
  delegation primitive.

## P06 · Wallets, onboarding and mobile

- **FloFi Wallet deposits (the 009 gap) are implemented** for SOL, USDC and USDT. See "FloFi Wallet deposit" below.
- Unlock explains the two signatures and that no funds move; failures name the stage. An operation that did not complete now says why
  (nothing sent, wallet changed the transaction, lookup table unavailable, outcome being confirmed) instead of a bare state.
- A Review's deadline is the browser's clock. The server now tolerates one minute of difference instead of refusing every Review of a device
  whose clock runs ahead. FloFi Wallet's confirmation screen shows the deadline.
- Phone layout: the panel, composer, Review and schedules fit 390 px without sideways scrolling (browser-certified).

### Deposit lifecycle corrected (found in review)

Before this build's review fixes, an external-wallet deposit could be recorded "Not executed" after a signed deposit had already been sent:
the SDK signs again after an expired blockhash or a transport error, and a refusal or a declined second prompt was read as "nothing sent".
Now:
- a deposit ends FAILED only while no signed deposit has left the signer (then nothing can have been sent, whatever stopped it);
- the deposit's signature is written to the journal before the signed bytes go anywhere, so reconciliation can follow that transaction even
  if the tab dies; a re-signed deposit replaces the recorded signature;
- reconciliation also settles a deposit from its note in a verified scan when the recorded signature never appears;
- a second signature is given only for the same proof and public inputs (the chain lets those nullifiers land once); anything else is
  refused and left to reconciliation;
- a deposit that was signed more than once is marked: one signature failing on chain no longer ends it "Not executed" (that is what an
  earlier signature landing looks like); only its note in a verified scan settles it;
- a wallet that returns other bytes than it was given is told so before anything is sent;
- if the wallet signed the SDK's lookup-table transaction and the deposit was not sent, the record says so;
- an unknown outcome is explained as unknown, never by the refusal that interrupted it; a concurrent reconciler's stored outcome wins;
- on Portfolio the Review now stays on screen with the outcome and its reason while the balance is read again (it used to unmount).

### Operations that can no longer complete now conclude (second review pass)

Before, a record that was left open stayed open for good, kept its inputs reserved and refused the same payment again until the person
deleted the private history. Now:
- **Nothing signed.** Every record of this build is written before any signature leaves the browser: a deposit's transaction signature,
  and for a spend the first message signature (Cloak's relay accepts a spend only with one; verified in SDK 0.2.26). So a record that is
  still "Authorized" five minutes after its Review deadline had nothing sent: a closed tab, a reload or a lock during proving or at the
  wallet prompt ends "Not executed" and releases what it reserved. A spend that failed before the wallet signed anything ends "Not
  executed" at once (it used to be "Outcome being confirmed" for every error but a wallet rejection).
- **Signed once, never landed.** The record keeps a block height after which the deposit's transaction cannot land (the chain's height
  when the wallet was asked, plus the 150-block blockhash lifetime, plus 150 for a lagging node). It ends "Not executed" only on two
  readings: the finalized chain is past that height while no node knows the transaction, and then a verified scan started at least 30
  seconds later still lacks the note while the transaction is still unknown.
- **Signed more than once.** The journal itself marks the record (a sticky field, no longer only the explanation code), and a
  reconciler's decision is bound to the signature it read: a stale reader cannot write over a record that meanwhile holds another
  signature. The executing tab can still record a further signature after a reconciler called the outcome unknown.
- A signature returned by the wallet is verified against the account's key before it is recorded or sent.
- A deposit settled from its note is not linked to a transaction that may not be the one that landed.

Residual: a deposit that was signed more than once and of which nothing landed, a spend whose tab died after the wallet authenticated
it, and a deposit whose height could not be read when it was signed stay "Outcome being confirmed" until the person deletes the private
history. Records left open by 008/009 are not concluded by these rules (they were written without the guarantee).

## P07 · Privacy architecture decision and actual guarantees

**Decision.** Reads no longer carry the FloFi session; a submission must be signed by the account's wallet and have the pinned deposit
layout. The reviewed amount, asset and commitment are bound before signing (enforced by a single-use claim for FloFi Wallet; for an
external wallet the server's check precedes the prompt and the wallet's own signature is the authority).

1. **Read pass.** A signed-in request obtains `flofiReadPass`: an HMAC over the tenant and the current minute, identical for everyone
   signed in during that minute, valid for two minutes, with no submission authority. Every read then leaves the browser without cookies
   (`credentials: 'omit'`, no referrer, one fixed JSON-RPC id) carrying the pass. The route resolves no session for a read.
2. **Budgets.** Pass reads are limited per network source (a keyed hash per minute; the address is not kept) and by a per-instance ceiling.
   Account budgets (pass issuance, linked reads, reviews, submissions) are a separate table.
3. **Submission policy.** `sendTransaction` and `simulateTransaction` always use the session and require: canonical bytes, one signer, a
   valid signature by the fee payer, the fee payer being the account's sign-in or linked Solana wallet, and either the pinned deposit layout
   (`server/cloak-deposit.ts`) or the SDK's own two-instruction lookup-table transaction for that payer. The 009 rule ("any transaction
   that invokes the Cloak program") is gone. Pause, exact options, one submission attempt and the response bound are kept.
4. **Review before the wallet.** An external wallet's unsigned deposit is checked by the server before the prompt: layout, wallet, asset,
   amount, commitment, a simulation and the exact debits.

**What FloFi can still observe.** The pass request carries the session and comes from the same network address shortly before the reads.
The route sees that address, the timing and the RPC parameters. Some parameters identify the account by themselves: the owner's public
address in a balance read is a wallet FloFi has on record. The SDK's spend-time preflight reads nullifier accounts, and status reads name a
transaction. So FloFi's server can link an account to its Cloak deposits, private sends and withdrawals. **This build keeps the session
cookie out of read requests. It does not make reads unlinkable and promises no anonymity.** The amount and the recipient of a private send
are never sent to FloFi. FloFi's code stores and logs none of the reads (asserted by a test; errors are codes).

**The staging Preview today.** Verified on 2026-12-19: `POST /api/privacy/solana-rpc` without Vercel's cookie on the staging alias is
answered by Vercel Authentication with HTTP 401 before it reaches FloFi. Cookie-free reads therefore cannot work on the protected Preview.
The client reports this as its own state (`CLOAK_READS_BLOCKED`), explains what a session-linked read lets FloFi see, and reads with the
session only after "Allow until I lock", for that unlocked account, until it locks. The server refuses a linked read whose session is not
that account's. **On staging the working mode is therefore the session-linked one of 009, now with an explicit choice at each unlock.**

Alternatives compared:

| Alternative | Result |
| --- | --- |
| Browser-direct public RPC | Not viable: the public endpoint answers browser origins with 403 (009) |
| Provider with a browser-restricted key | Viable and stronger against FloFi; needs an owner-provisioned key, a CSP change and trust in that provider instead. Not provisioned |
| Separate user-independent from per-operation reads | Done for the scan since 009 (one identical tree read); per-operation reads are inherent to preparing and reconciling |
| Read pass without session (this build) | Implemented; limited as stated above |
| A read origin outside Vercel's sign-in wall | Would let the default mode work on staging: a Deployment Protection exception for the staging domain, or serving the route from the Railway API with CORS. Owner decision |
| Official Cloak guidance | The SDK expects the integrator's RPC; it gives no private-read facility. Its own guard refuses loopback RPCs in production builds |

Not verified: whether a Vercel log drain or tracing captures `/api/privacy/*` on staging (hosted configuration; open since 009). Acceptance
of this processing under LGPD/GDPR is an owner decision and is not implied by certification.

### Deposit policy validated against Mainnet

`validateCloakDeposit` pins the SDK 0.2.26 deposit: Ed25519 risk quote, optional vault token-account creation, compute limit, optional
compute price, then the Cloak instruction with its exact accounts, writability, 581-byte data and one recovery note; every address used,
every lookup table verified. The operator-only `cloak-deposit.live.test.ts` (read-only, excluded from CI) ran it on 2026-12-19 against the
300 most recent Cloak program transactions, twice: the first run accepted 15 finalized deposits (13 SOL, 2 USDC) and refused 61 other
shapes; the second, capped at four deposits per asset, accepted 11 (4 SOL, 4 USDC, 3 USDT) and refused 255 other shapes (relay-submitted
spends, v1 messages, pools FloFi does not offer). Observed wallet cost besides the amount: 130,000 to 1,123,950 lamports, the upper figure
being exactly the Review's estimate (fees plus the rent of three accounts at today's rent).
One v1 deposit on chain carried wallet-appended Lighthouse instructions: a wallet that does this to a v0 deposit is refused before sending
and told why. The real pre-sign simulation of an unsigned deposit has not run against an RPC: the live test replays recorded balances.

## FloFi Wallet deposit

Status: **implemented, not executed with a real wallet.** Unit-certified: the deposit layout and receipt (`cloak-deposit.test.ts`), the
route's policy (`cloak-rpc.test.ts`) and the lifecycle classification (`operations.test.ts`). The server gate that grants the single
signature (`floFiDepositSigningGate`) and the pre-sign gate of external wallets have no unit test of their own.

- At Review the browser sends only the deposit's public fields (id, wallet, asset, amount, output commitment, deadline). The server checks
  the session, the staging origin and that the wallet is one of this account's Privy Solana wallets, and returns an HMAC receipt bound to
  tenant, origin, account, session, program and those fields. The note salt, viewing key and account signature never leave the browser.
- At authorization the browser first decrypts the recovery note in the SDK's bytes and checks it is the reviewed note. The server then
  validates the exact unsigned bytes (layout, wallet, asset, amount, commitment, simulation, debit ceiling), claims the single signature
  attempt of that review and returns the text Privy shows. Privy signs those bytes; the browser verifies the same message and the signature.
- No generic signing endpoint exists: this path can sign one validated deposit of one review, once. FloFi Wallet's ordinary Wallet Standard
  adapter stays message-only for Cloak.
- Not available for FloFi Wallet: the SDK's self-funded lookup table (refused with its own message) and creating a pool's vault account.
- Account derivation is unchanged, so previously deposited funds stay reachable.

## Wallet compatibility (actual)

| Wallet | Unlock, balance | Deposit | Private send, withdraw, swap | Real wallet used |
| --- | --- | --- | --- | --- |
| Wallet Standard with `solana:signMessage` and `solana:signTransaction` (legacy + v0): Phantom, Solflare, Backpack | Implemented; browser-certified with a fixture wallet registered as Wallet Standard | Implemented; server review before the prompt; returned bytes compared | Implemented | **No** |
| A wallet that rewrites the deposit (adds instructions or fees) | — | Refused before sending, with a message | — | No |
| FloFi Wallet (Privy) | Implemented (008) | **Implemented in this build** | Implemented (008) | No |
| Wallets with non-repeatable or enveloped message signatures | Refused with a named reason (009) | — | — | No |

## P08 · Performance

Measured in the browser suite on the staging-variant build (decoded JavaScript loaded so far, fixture data, 2026-12-19):

| Moment | JavaScript loaded | Note |
| --- | --- | --- |
| Portfolio, public balance | 8,214,863 bytes | No Cloak code |
| After choosing "Private balance" | +85,349 bytes | The panel; before this build it loaded on every Portfolio visit |
| After unlocking | +3,012,310 bytes | The Cloak SDK, loaded only here (Portfolio, Chat card, Canvas panel and Automations all defer it) |
| Refresh of a funded account (index download, tree check, reconciliation) | 230 ms on fixtures | Not a Mainnet figure |

Also changed: the deposit fee estimate reads rent from the chain (three identical-for-everyone reads) instead of assuming it; the
Automations page loads the private module only when its section is opened. Not measured: proof generation time and memory (no proof is
generated on fixtures), mobile devices, and the deployed staging application with this build.

## P09 · Design

Cloak surfaces use the page's own classes and tokens: panel head, padded body and footer, pill buttons, table, notes, links, status pills.
From the UX review: the Review's labels and values wrap on a phone instead of pushing the figures off screen; the Review takes focus when
it appears, hears its expiry once instead of a ticking number, keeps one status region for progress, outcome and reason, and can be
closed; the disclosure is shown at composition and at Review but never twice at once; the swap tolerance says "100 = 1%" and is checked
before anything is prepared; one eligibility sentence on every surface; the reload the panel asks for returns to the private view; dates
use one format; text-styled controls have a larger target; history is one column with each entry's reason.
Fixed: notes that sat outside the panel's padding, unstyled buttons and headings in schedules and the Canvas panel, system-colour surface in
the Canvas panel, monospace option text in selects. Copy was shortened and de-jargoned in both languages ("notes" and "index" no longer
appear in the balance view; three assertions of `portfolio.test.ts` changed for the new labels "Available" and "In progress"). Attribution ("· Cloak"), source code and licence links, and
every risk disclosure are kept.

## P10 · Browser certification of the staging variant

`apps/reference-dapp/e2e/cloak.staging.ts` (config `playwright.cloak.config.ts`) runs inside the existing `Cloak staging bundle` stage,
right after the staging variant is built and its artifact gates pass, and before the production-equivalent build output is restored.
CircleCI `certification-static` now has PostgreSQL and the headless shell; the GitHub and GCP definitions follow.

Four journeys, all with the pinned SDK doing the real derivation, index recovery, tree verification and preparation:

1. Portfolio: public view unchanged and nothing private loaded; choose private; unlock (2 prompts); Solana unavailable, then Refresh with
   no new prompt; verified zero; funded account; "What stays private"; receive with QR; Review of deposit, private send and withdrawal with
   figures and boundary text; schedule create, edit, pause, cancel; two-payee batch review; public and back; lock, unlock; wallet removed.
2. Sign-in wall: the blocked state, the explanation, no linked read before the choice, linked reads after it, and the wall again after lock.
3. Phone (390 × 844): the same panel, a withdrawal Review, no sideways scrolling.
4. Chat and Canvas: a private send that is never echoed to the transcript, a correction, a pasted recipient, Review, an unrecognized message
   in private mode, Portuguese balance and schedule requests, "exit", a public request handled as before, the Canvas private workflow
   saved encrypted and reopened.

Every journey asserts the wallet was asked only for the account message and that no transaction was ever requested. Evidence:
`docs/builds/evidence/privacy-010/`.

CI contract tests (`scripts/test_ci_cloak_bundle.py`) pin the stage: the script still builds, gates, runs the journeys with
`--forbid-only` and restores the ordinary build; no definition tolerates a failure; the database and the headless shell precede the stage
in CircleCI, GitHub and GCP; the journeys assert "no transaction requested" in every test.

**How it is isolated.** The Cloak note index and FloFi's RPC path are answered by fixtures built with the SDK's own encoders; every other
HTTP origin is aborted and every WebSocket closed in the browser; the web server processes refuse TCP connections that are not to
loopback. The journeys run at
`https://cloak.flofi.test`, a name Chromium maps to 127.0.0.1 behind a loopback TLS front, because two safety checks point in opposite
directions: the pinned SDK refuses a Solana RPC served by this machine, and FloFi serves every non-loopback name as https with `Secure`
cookies. FloFi's Privy stand-in is accepted on a loopback host only, so sign-in happens there and the test delivers that single sign-in
call under the journeys' host. No product check was relaxed.

Not covered in a browser: proof generation, relay submission, any signed transaction, and FloFi Wallet (its stand-in cannot run off
loopback, and the SDK cannot run on it). Those remain unit-certified and awaiting owner execution. This is fixture evidence, not Mainnet
evidence.

## Checks

| Check | Result |
| --- | --- |
| App typecheck | Pass |
| Lint (`pnpm lint`) and schema drift (`pnpm schemas:check`) | Pass |
| Unit suites (`pnpm test`, local, without a database) | 13,699 passed, 2 skipped (skips that exist on the base; `.pg`, `.fork`, `.live` and `.remote` suites are excluded from this command), 0 failed |
| PostgreSQL: `privacy-journal-store.pg.test.ts` on a loopback database | Pass (6 tests, including `reschedule`, `resume` and `release`) |
| Governance: `governance_lite.py`, `scripts/test_*.py` (425 tests), `agent_guard.py check` | Pass |
| Staging-variant build, function traces, client artifact scan, Cloak bundle check | Pass |
| Cloak browser journeys on that build | 4 of 4 pass |
| Operator-only live deposit policy test | Pass (read-only Mainnet) |

These are local results on the working tree. CircleCI is the certification authority: the certified commit and its pipeline are in the PR.
The other PostgreSQL suites and the existing browser profiles were not run locally.

## Specialist review (advisory)

Two passes. The first, on the working tree before it was committed, is described next. The second, on commit `2ba110f3` (certified
green by CircleCI), re-ran flofi-security, flofi-wallet-execution and flofi-workflow on the fixes of the first: no high finding, 20
findings (7 medium, 13 low). Its fixes are the section "Operations that can no longer complete now conclude" and the list below.

Read-only reviewers were run in batches of at most three: flofi-security, flofi-wallet-execution, flofi-data-privacy; then
flofi-workflow, flofi-chat, flofi-infrastructure-ci; then flofi-frontend-ux and flofi-automations. The first batch could not open the
diffs (they were outside the worktree) and reviewed the working tree instead. No reviewer could read the SDK in `node_modules`; the SDK
behaviours their findings depend on (re-signing after an expired blockhash or a transport error, the same proof on re-sign, the options of
`sendTransaction`, one v3 note per deposit) were checked by hand in SDK 0.2.26.

Fixed from their findings:
- wrong "Not executed" after a signed deposit was sent (high), with the journal and reconciliation changes above;
- zero clock tolerance on the Review deadline, and no deadline in FloFi Wallet's screen;
- read budgets sharing a table with account budgets; no budget on the FloFi Wallet review;
- the linked-read choice was bound to the account only in the browser;
- returned wallet bytes not compared on the external path;
- consent and comment wording that implied reads are unlinkable without the session;
- schedule copy ("prepares" → "reminds"), and tenant and account ids returned to the browser with the schedule list;
- the lookup-table branch now checks the invoked program itself; a deposit must leave the wallet its rent-exempt minimum;
- workflow: re-signature bound to the same proof, the re-signed marker, tolerant outcome transitions, the Review kept mounted on
  Portfolio, a stale scheduled review closed with its own message;
- chat: the executing card kept, whole verbs only, grouped numbers and reversed sales refused, schedules only when asked for, a withdrawal
  never defaulted to the own wallet for a `cloak_` or EVM destination, the staging-specific "could not prepare" reply, the restored
  transcript no longer points at a missing card;
- CI: contract tests for the stage, `--forbid-only`, the build's secret sentinels kept out of the journeys' server, the headless shell
  checked before the build, the PostgreSQL schedule suite registered and required, reserved ports, WebSockets closed;
- automations: a reschedule no longer offers a period already signed for and leaves an expired run to the sweep; the edit form validates
  the day and does not save an unchanged schedule; the reminder copy states what happens without Telegram;
- UX and copy: the dead-end "combine notes" message, the missing public-payout disclosure of batches, the overflowing Review, absolute
  "never sent to FloFi" claims (schedules and synced history are stored encrypted), Cloak's own service named in "What stays private",
  jargon removed ("notes", "index", "relay", "viewing key", "lookup table" no longer appear in messages), Brazilian Portuguese forms.

Fixed from the second pass:
- records that could never leave "Authorized" or "Outcome being confirmed" (above); the re-signed mark that a stale reconciler could
  erase, after which a landed deposit could be written "Not executed"; an unverified wallet signature journaled before it was refused;
- a scheduled run consumed before the payment was even recorded (now authorized after the refusals that need no record, and released
  when the payment provably sent nothing); the same paid-period rule on resume; pause and cancel no longer relabel an expired run;
- a partly run batch whose "Review batch" planned the finalized payees again; the batch status column one row off while a payment ran;
- a balance question inside private mode that silently removed the draft and ended private mode (the next message then went to the
  public assistant); the executing card dropped on a wallet change;
- the pass-read ceiling that one throttled source could use up for everyone; the submission's policy check now bounded (8 s) so the
  function cannot be killed after the upstream accepted a deposit; FloFi Wallet's deadline in the person's own clock, not bare UTC;
- history now lists an operation that just ended even when the balance read after it failed.

Accepted from the second pass: Cloak's server actions and RPC route are gated by the staging build and the account session, as since
003, and not by the Flight grant (`withFlightAccess`) that the FloFi Wallet actions add: an owner decision whether to add it; the
server's pre-sign debit ceiling (0.00281656 SOL, plus the vault account's rent for an external wallet) is higher than the Review's
"up to" figure and is what Privy's screen shows; a Review that unmounts when the read after an operation fails (its outcome is in
History); other surfaces than Portfolio do not block a new Review during that read (it fails closed with "input in use"); a recovery
step's claim is not given back; the second Authorize of a reviewed batch after a refusal fails with a generic message; Refresh and
Lock stay enabled while an operation runs.

Accepted and recorded from the first pass: the residual UNCERTAIN cases above; in device-only history mode (no account journal) a re-signature can overwrite a
concurrent tab's terminal state, which the next read corrects; privacy wording the public grammar does not recognise ("deposit to Cloak",
kept as an ordinary request by an existing test) still reaches the public path; an unresolved named destination of a withdrawal
("para a Maria") is still pre-filled with the person's own wallet and shown in the Review; the Automations private section has no
error boundary of its own; pending private runs are in no inbox count; a batch of many payees shares one two-minute Review window and
can expire part-way (each payment waits for finality), with the remaining payments recoverable from history; "Confidential payroll"
keeps its name on Canvas although a payroll line with an ordinary address is a public payout (the form says so); the Telegram link
reveals that the pending review is a private one; the deposit
policy accepts any risk-quote signer because the pinned program enforces its own and the pre-sign simulation must succeed; deposit
execution and the pre-sign gates have no unit test of their own beyond the classification, the layout and the route.

## Remaining operational requirements

1. Decide the read origin for staging (Deployment Protection exception, the Railway API, or keep the per-unlock choice).
2. Confirm no log drain or tracing captures `/api/privacy/*` on staging.
3. Recommended since 009: `GRYLOO_SOLANA_RPC_URL` set to a provider RPC on staging. The pre-sign simulation now also runs on it.
4. No new environment variable, no migration. Migrations 0043–0045 are untouched. The divergence with `main` (`0045 privacy_journal` on
   staging, `0045 flight_followups` on main) is unchanged and belongs to BUILD-PRIVACY-011.
5. Processor inventory: the configured Solana RPC now sees a deposit's simulation before signing, and Privy sees the deposit bytes and a
   summary (amount, asset, wallet, review id) for FloFi Wallet deposits. Both are public once the deposit lands.

## Owner acceptance checklist (staging, after deployment)

1. Portfolio → Private balance → unlock with Phantom. On the protected Preview expect the sign-in wall message; choose "Allow until I lock";
   expect a balance (zero if unfunded). Lock and confirm the choice is asked again.
2. Deposit 1 USDC from Phantom: one server review, one or two wallet prompts, finalized state, refreshed balance. If the wallet reports
   "changed the transaction", note the wallet and version.
3. Repeat the deposit with Solflare or Backpack, then with FloFi Wallet (0.01 SOL): Privy's screen must show the amount, the wallet, the fee
   ceiling and the deadline.
4. Private send to a second account's `cloak_` address; withdraw a small amount; swap a small SOL amount (needs `JUPITER_API_KEY`).
5. Two-payee batch; reload during an operation; confirm reconciliation and no second submission.
6. Chat: "Deposit 1 USDC into my private balance", "actually 2", "Qual é o meu saldo privado?", "exit", then a public request.
7. Schedule a weekly private payment, edit it to daily, pause, cancel. With Telegram linked, confirm the reminder link has no financial field.
8. Canvas: Private workflow → add a step → Save → Open.
9. A phone: unlock with a mobile wallet (app switch), review a withdrawal.
10. Delete private history, unlock again, confirm recovery.

Production and `main` are untouched: no merge, deployment, production configuration or main-branch change.

# Automation wallets: turning on "Automatic within limits"

[ADR-0012](../adr/ADR-0012-automation-wallets.md) says what it is and what enforces each limit. This page is what the owner of the deployment does.
Nothing here is done by a build, a PR or CI. Until every step is done, the option is shown disabled with its reason and FloFi asks every time.

## 1. Before anything

1. **Privy, Wallets → Advanced: the app must run embedded wallets in the TEE.** Signers and policies need it. Moving an app from on-device to TEE
   cannot be undone, so read Privy's migration notes first if it is not there yet.
2. Apply migration `0051_automation_wallets` with `admin-cli automation-wallets-migrate` ([SCHEMA-COMPATIBILITY.md](SCHEMA-COMPATIBILITY.md) §0051), and
   the database privileges policy that goes with it.
3. Obtain the owner's approval for the privacy notice and retention terms covering unattended execution and Privy policies before activation. For Solana it also has to cover Jupiter, which receives the
   automation wallet, where the owner is paid, the pair, the amount and the slippage of each run, and the Solana RPC, which receives both wallets.

## 2. FloFi's authorization key

In Privy's dashboard create one **authorization key** for this app. Privy shows its private key once and gives the key an id.

- The private key goes to the worker's secret store as `FLOFI_AUTOMATION_WALLET_KEY`, and nowhere else. Never to Vercel, the API, a file, a ticket or a chat.
- The id is public: `FLOFI_AUTOMATION_WALLET_SIGNER_ID`, the same value everywhere.
- Use a separate Privy app, key and id for every environment. An environment that already runs #379 keeps its key and id: swaps need no new one.

## 3. Variables

Keep [Automations](AUTOMATIONS.md) configured and enabled on each runtime, including during shutdown. The owner operations require its configuration and the original tenant, database and RPCs. The local harness requires both the chain and Privy emulators on loopback.

| Variable | Web | API | Worker |
| --- | --- | --- | --- |
| `FLOFI_DELEGATION=enabled` | yes | yes | yes |
| `FLOFI_AUTOMATION_WALLETS=enabled` | yes | yes | yes |
| `FLOFI_AUTOMATION_WALLET_CHAINS` (e.g. `eip155:8453`) | yes | yes | yes |
| `FLOFI_AUTOMATION_WALLET_SIGNER_ID` | yes | yes | yes |
| `FLOFI_DELEGATION_RPC_<chainId>` for each network, https | yes | yes | yes |
| `NEXT_PUBLIC_PRIVY_APP_ID`, `PRIVY_APP_SECRET` (**secret**) | already set | yes | yes |
| `FLOFI_PASSKEY_ORIGIN` (the exact origin people use) | yes | yes | yes |
| `FLOFI_AUTOMATION_WALLET_KEY` (**secret**) | **never** | **never** | yes |
| `FLOFI_DELEGATED_EXECUTION=enabled` | **never** | **never** | yes |

### Rollout for build 003

| Part | Switch | State |
| --- | --- | --- |
| Sends and Aave deposits on Base, Ethereum, Arbitrum One (#379) | `FLOFI_AUTOMATION_WALLETS`, `FLOFI_AUTOMATION_WALLET_CHAINS` | Unchanged. Depends on neither switch below nor on the fee settings |
| Swaps on the same networks | `FLOFI_AUTOMATION_WALLET_SWAPS`, off by default | Can be turned on after §4 "Before turning on swaps" passed on a real app, for every network in the list |
| Solana | `FLOFI_AUTOMATION_WALLET_SOLANA` | **Blocked in code.** The switch works only with both loopback doubles. §4 says what is missing |

The API and worker warn with `delegation.automation_wallet_variable_ignored` and the name of a refused switch or an invalid RPC. Neither an approval in chat nor a successful CI job lifts the Solana block.
The table above applies to embedded Web. A forwarding Web uses its existing API connection and client login configuration.

| In order | Settings and prerequisites | Check after each step |
| --- | --- | --- |
| 1. Railway worker | Same revision, database, tenant, origin, price sources and Privy app as the API. Apply the worker column above. Keep `FLOFI_AUTOMATIONS=enabled`. Only here set the existing environment's authorization key and `FLOFI_DELEGATED_EXECUTION=enabled`. Leave `FLOFI_DELEGATED_SIGNER` unset. | `automation.worker_enabled` and `delegation.worker_enabled`. No ignored variables. Check queue consumption, unresolved submissions and occurrence history. |
| 2. Railway API | API column above and existing [Automations settings](AUTOMATIONS.md#2-setup-standard-production), including approval links. Same server-side RPCs and public signer ID. No worker key. | `automation.api_enabled`, `delegation.api_enabled`, no ignored variables. These only say the routes loaded: a wrong value shows in what follows. In an authenticated delegation overview check `availability.automationWallet` for exactly the selected EVM chains, `swaps` as intended, and `unavailable: null`. |
| 3. Web | With `API_BASE_URL`, keep existing URL and API authentication. In embedded mode use the API column, common tenant and database. Never set worker-only variables. | At /app check Ask every time, the swap option as intended, the disabled Solana option, history, pause, revoke and owner return. Check the existing EVM choices on desktop and mobile. |

Turn swaps on in the same order, worker first, with the same fee settings already in place on all three. No log says that they differ: compare them one by one, or every swap with a fee stops at its first due run. Leave `FLOFI_AUTOMATION_WALLET_SOLANA` unset or `disabled`. Never list Solana in `FLOFI_AUTOMATION_WALLET_CHAINS`.
Keep the RPCs for outstanding authorizations. Never roll back past a version that can read them.

| Network | Entry in EVM list | HTTPS variable on the worker, API and embedded Web | Checks before permission |
| --- | --- | --- | --- |
| Base | `eip155:8453` | `FLOFI_DELEGATION_RPC_8453` | `eth_chainId=0x2105`, finalized receipts including L1 fee, posting cost oracle |
| Ethereum | `eip155:1` | `FLOFI_DELEGATION_RPC_1` | `eth_chainId=0x1`, finalized receipts, pending and finalized nonce |
| Arbitrum One | `eip155:42161` | `FLOFI_DELEGATION_RPC_42161` | `eth_chainId=0xa4b1`, finalized receipts and posting cost in the gas estimate |
| Solana | none | `FLOFI_DELEGATION_RPC_SOLANA` for recovery | Mainnet genesis and the read checklist below. All new Solana operations remain blocked. |

For each EVM RPC check contract code and registry addresses, balances, allowance, gas estimates, nonce, simulation and finality. Prefer `eth_simulateV1` for approval plus swap. Record fallback gas if unavailable.
For Solana reuse the **endpoint** of `GRYLOO_SOLANA_RPC_URL` only after checking it from each serving runtime. The manual client's method list differs.
Use the secret store's reference feature without copying values to logs. Require HTTPS without userinfo. Verify `getGenesisHash` against `JUPITER_SOLANA_MAINNET.genesisHash`,
`getAccountInfo`, `getMultipleAccounts`, `getBalance`, `getLatestBlockhash`, `getBlockHeight`, finalized `getEpochInfo` with both slot and block height,
unsigned v0 `simulateTransaction` with returned accounts and lookup tables, and history via `getSignatureStatuses(searchTransactionHistory=true)` and
`getTransaction` (finalized, base64, version 0, token balances). Confirm submission support with the provider without broadcasting a probe.
Only then bind the reference to `FLOFI_DELEGATION_RPC_SOLANA`. No automatic fallback. For future swap acceptance reuse the same environment's `JUPITER_API_KEY` on worker and serving API/embedded Web.
Check the existing Jupiter build endpoint, quotas and `JUPITER_KEY_REFUSED` handling. No key or RPC was verified against a hosted runtime in this build.

The existing fee settings must be the same on the worker, the API and embedded Web before swaps are turned on. Nothing new is configured. Check `FLOFI_PLATFORM_FEE_ACCOUNTING_FROM`,
`FLOFI_PLATFORM_FEE_COLLECTION=on`, both `FLOFI_PLATFORM_FEE_TREASURY_EVM` and `FLOFI_PLATFORM_FEE_TREASURY_SOLANA`, `FLOFI_PLATFORM_FEE_POLICY_APPROVAL` and schema 0038.
Do not toggle these global settings to test delegation. They affect manual transactions too.

| Fee settings | A new automatic swap | One already authorized |
| --- | --- | --- |
| Collecting | Carries 0.80%, signed by the owner with the treasury and the amounts | Runs while policy and treasury are the ones signed |
| Not collecting (switch off, not started, incomplete) | Has no fee, as a manual swap | With a fee: stops with "the FloFi fee is no longer the one you accepted". Without one: runs, and is never charged |
| Another treasury or fee policy | Is signed with the new one | With a fee: stops until its owner sets it up again |

So `FLOFI_PLATFORM_FEE_COLLECTION=off` is also a stop for every automatic swap that carries a fee. A worker without these settings, or with other ones, sends none of them.
A run signed and not yet sent when they change is not sent either: it waits as uncertain with its budget held (`SUBMISSION_WITHHELD`), and after 10 minutes it is never sent, whatever the settings say by then. Its owner
ends it by returning funds from that wallet. A swap already sent is settled, and its fee counted, for what was signed.

One wrong or missing value of the first table turns the whole feature off (`DELEGATION_CONFIGURATION_INVALID`, with the name of the variable and never its value). Start with
one network. Without the worker's two variables people can authorize, and nothing executes.

## 4. Check on a real app before people use it

**Owner acceptance only.** Use a separate approved TEE app, existing test authorization key, isolated account, second wallet and official SDK. Keep production and staging unchanged.
The policy cases below only ask for signatures. Use a wallet that holds nothing and never held anything, because what Privy signs is a valid transaction, and broadcast none of it. Runs with funds are a separate step of the owner.
Keep only the revision, network, SDK version, policy hash, UTC time, case ID and allow/deny outcome. Never retain signed bytes, credentials or provider requests.
A malformed request, insufficient funds, RPC error or expired blockhash does not count as a policy denial. Change one field at a time against the positive control.

1. Setting up an automation shows Privy's own window for the statement, and the wallet then lists exactly one signer with exactly one policy.
2. The policy's owner is the wallet's owner, and changing the policy with the app secret alone is refused.
3. With FloFi's key, Privy refuses: another recipient, a larger amount, another token, another network, native value, `approve`, `transferFrom`, typed data
   and a message. This is the check that matters most. The addresses in the policy are checksummed because Privy compares text by case.
4. A due run pays and appears as settled, with the automation wallet as the sender.
5. After its last day the policy refuses to sign.
6. Revoking removes the signer, and the screen says revoked only after that. Returning the funds works.
7. `PRIVY_APP_SECRET` alone cannot sign with the wallet.

### Before turning on swaps

No run of this section exists yet. It is the owner's step, once per network (Base, Ethereum, Arbitrum One), and swaps stay off until it passes on each network that will have them.

1. Print the policy and the cases. The command reads no variable, no key and no network. Install and build first (`pnpm install --frozen-lockfile && pnpm build`). Do it once selling a token and once selling `ETH`, each into its own file:

   ```
   cd apps/reference-dapp
   node --experimental-strip-types src/delegation/automation-wallet-acceptance.ts <chain> <sold token, or ETH> <bought token> <amount> <minimum> <owner> <treasury> <last instant> > /tmp/flofi-acceptance-<case>.json
   ```

   The files have the owner's and the treasury's addresses in them: keep them out of the repository and delete them at the end.

   For 100 USDC it must say `swapped` 99200000 and `fee.amount` 800000. The treasury is `FLOFI_PLATFORM_FEE_TREASURY_EVM`, copied exactly.
2. Create that `policy` in the test app, owned by the test wallet's owner, and add the test key to the wallet as its one signer with that one policy. Read the policy back and compare it. **Privy documents no
   limit for the number of conditions of a rule (27 here) or the size of a policy (about 30 KB here, for an ABI under its 200 entries). If it refuses the policy, stop: swaps stay off.**
3. Send each case with `eth_signTransaction` through the official SDK, with any nonce, gas and fees. Every `ALLOW` must be signed and every `DENY` refused by policy. The good one comes first: a list in which nothing is signed proves nothing.
   The cases change each word of the call by one, in both directions, and try the same calls in the usual layout, the swap without its fee, an empty list, the fee alone, ETH to the treasury, another network, contract, value and spender.
4. Repeat `swap-with-fee` after the policy's last instant: refused.
5. Only then, with the owner's own authorization and small funds, one run of each kind: the swap and the fee are in one transaction, the treasury received at least the fee, the history shows it, Admin → Revenue counts it once under Automation,
   and restarting the worker changes neither.

### Before turning on Solana

The questions are a command, for a test app and an **empty** wallet of it. It prints the policy and every unsigned transaction with the expected answer, and needs no variable, key or network. From `apps/reference-dapp`, for 25 USDC:

```bash
node --experimental-strip-types src/delegation/automation-wallet-solana-acceptance.ts send <wallet> USDC 25000000 <recipient> 2026-12-31T00:00:00Z
```

`swap <wallet> <sold> <bought> <amount> <minimum> <slippage in basis points> <owner's wallet> <last instant>` prints the same for a swap. Give the wallet `policy` and ask Privy to sign each case; give it `expiredPolicy` for the case that says so.
Only sign: never send. Their blockhash is no block's, so nothing Privy signs can be executed. Solana can be considered only if every case answers as `expect` says, **the ones with `decides` included** (`solanaAccepted`). An error, a limit or no answer is `FAILED` there, never a refusal. The command writes one route, through one pool and with no lookup table, so the other venues and the lookup table of step 4 are asked by hand.

1. Confirm Solana embedded wallets are enabled and the policy is accepted. a swap carries about 50 KB of instruction definitions, under Privy's limits of 32 KB each and 128 KB in all.
2. Privy **signs** the exact send of SOL, of USDC to a wallet that never had it (this opens its account) and of USDC to one that has it. The one-byte instructions (opening an account, Compute Budget) are the ones its documentation shows no example of. If any is refused, leave Solana off.
3. Privy **refuses**: another recipient, another mint, a larger amount, `Approve`, `SetAuthority`, closing an account to another wallet, a durable nonce, an extra transfer beside the right one, and a bid above the ceiling.
4. For swaps, that it **signs** a route through each of the four venues, and **refuses** a lower quote, more slippage, another destination, another bought mint, and a needed address left in a lookup table.
5. A due send and a due swap settle, and the return brings back the token first and then the SOL.

6. **The deciding case.** Put two sends in one message, each valid alone, that together exceed one run. Repeat with two swaps, a repeated compute instruction and one more valid instruction. Privy has to refuse each before a signature.
   Privy documents that it evaluates each instruction by itself, and offers no condition on how many there are or what they add up to. Its aggregations cover EVM signatures only, over windows of 1 to 72 hours, and are updated after signing.
   So these are expected to be **signed**, which is why Solana is blocked. FloFi's own check refuses them before it asks, and that is not enough: a stolen key does not go through it.
7. What would unblock it: a condition of Privy's on the whole transaction (number of instructions, or an exact message), or another way to hold one run. [ADR-0013](../adr/ADR-0013-solana-reserved-runs.md) compares them and proposes one.
   It is not approved and not built. A test reads the Privy SDK that FloFi has installed and fails when an upgrade brings a total for Solana signatures, another kind of condition or another field of the Solana ones, which is when to ask again.
   The FloFi fee on Solana then needs its own proof as in "Before turning on swaps". No real provider result exists for either family in build 003.

**Reserved runs (ADR-0013, option A2), only to decide on the proposal.** Nothing in the product uses this. With a Privy test app and three wallets that hold nothing, from `apps/reference-dapp`:

```bash
node --experimental-strip-types src/delegation/automation-wallet-solana-reserved-acceptance.ts <automation wallet> <main wallet> USDC 25000000 <recipient> <time now, as 2026-12-30T12:00:00Z>
```

Give the wallet `policy` within the half hour the open window lasts, and ask Privy to sign each case; send none. `ALLOW` must be signed and `DENY` refused for the policy. A `CHAIN` case may be signed: the token program refuses it. Repeat `the-run-that-is-due` after the window ends, and after the signer is removed: both must be refused. So must every other way of signing (a message made of a transaction's bytes among them). `reservedAccepted` says whether the first pass is enough. An error, a limit or no answer is `FAILED`, never a refusal. Ask also how many runs one policy takes, which Privy does not document.

If a #380 signer was ever attached, inventory pending enrollments as well as active grants. Blocking a feature does not remove a permission at Privy.
The owner should pause, remove the signer and verify its absence there, reconcile outstanding bytes, and recover funds before reauthorizing under a future policy.

## 5. Stopping

- One automation: its owner pauses or revokes it. A run already signed is not sent once the pause or the revocation is stored.
- To stop everything that signs or sends in a process at once, `FLOFI_EXECUTION_PAUSED=true` on the worker, and on the API and Web for what people sign themselves. What was already sent still settles.
- To stop only swaps or only Solana, remove its variable or set it to `disabled`, the worker first. New authorizations and runs of that part stop. Everything else of those wallets goes on: settlement of what was
  sent, balance, revocation and return. For Solana that needs `FLOFI_DELEGATION_RPC_SOLANA` to stay set, so remove it only when nobody has such a wallet.
- To shut down everything, set `FLOFI_AUTOMATION_WALLETS=closing` across the deployment, starting with the worker. Keep the remaining configuration. New grants, signatures, resumes and automatic broadcasts stop. Reconciliation, balance reads, revocation and owner-signed returns remain available. Let owners revoke and recover before removing any configuration. The emergency execution pause also holds broadcasts.
- Before deleting an account, return funds and finish revoking with Privy. Account deletion stops local authority and requests removal in the same transaction. It cannot remove a signer at Privy, recover funds, or undo a broadcast.
- FloFi's key leaked: delete the authorization key in Privy. That removes its access from every wallet at once. Then create a new one; people have to
  authorize their automations again.

While the account is accessible, the owner can return funds after revocation until the wallet is reused. Return the token first and then ETH (or SOL). Confirm the network fee, especially when replacing a pending transaction.

## 6. Limits of it

- What can be automatic is in `src/delegation/automation-wallet.ts`; the reasons people read are in `src/domain/automatic-mode.ts`.
- Notices go to the linked Telegram chat with the result only, never an amount, an address or a balance. Nothing can be approved,
  renewed, resumed or widened from Telegram, MCP or the chat.
- What is bought or sold on Ethereum, Base and Arbitrum One is a token with a market in the Aave V3 registry, or ETH as what is sold. On Solana: SOL, USDC, USDT and BRS.
- An automatic swap carries the FloFi fee its owner signed, in the same transaction, or none. Nothing is charged for a run that failed, and no earlier permission is charged afterwards.
- If a token pauses transfers or blacklists the wallet, the simulation fails, nothing is sent and the owner is told.

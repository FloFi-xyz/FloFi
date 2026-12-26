# Checkpoint: how to continue BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001

Written on 2026-12-26 so that another session can finish the build. **Delete this file before the pull request is ready.** The owner has the original request (P01 to P06): ask for it, it binds. Read
[ADR-0012](../adr/ADR-0012-automation-wallets.md) and the [build record](BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001.md) first. Paths are relative to `apps/reference-dapp/src`.

## 1. Where it stands

| Commit | State |
|---|---|
| `d166338` | **The last one that works.** The whole feature: engine, screens, notices, docs, migration 0051. Results in section 5 |
| the commit after it, with this file | **Does not work yet.** Fixes for the reviews, stopped halfway. It does not typecheck, and 21 of 34 tests of `automation-wallet.pg.test.ts` and `boundaries.test.ts` fail, 20 with `PRIVY_TOKEN_INVALID` (section 2, items 1 to 4) |

Off by default everywhere. Nothing was applied, activated, created at Privy or sent. CircleCI has not run: these commits carry `[skip ci]`. The next ordinary commit starts it.

**What the owner decided:** the mechanism is the automation wallet, one per automation, created at Privy, funded by the owner, paying its own gas. ERC-20 transfers and Aave V3 deposits first. Swaps stay refused until a policy is
proved to read struct arguments. The owner creates FloFi's authorization key later. Still open with the owner: whether the Privy app runs in the TEE.

**What must not be done:** merge, enable auto-merge, deploy, apply a migration, turn on a flag, create a key, change Privy or move funds. No test weakened, no confirm-each-time rule changed into automatic, no authority for chat, MCP or Telegram.

## 2. First, make the tree work again

1. `delegation/executor.ts` uses three names it does not have: import `executionRefusal` (`server/execution-guard.ts`) and `prepareBoundCatalog` (`automations/binding.ts`), and add `passkeyById` to `delegation/pg-store.ts` (only `passkey(owner, id)` exists).
2. `prepare` in `delegation/automation-wallet-service.ts` must take the person's Privy access token and pass it as `accessToken` to `prepareEnrollment`. `components/automatic-setup.tsx` must send it (`currentFloFiPrivy().getAccessToken()`). Never log or store it.
3. `delegation/automation-wallet.test-harness.ts` must answer what the server now asks: `/v1/apps/<id>/jwks.json`, `/v1/users/<did>` with `wallet_index`, and a signed ES256 token. `e2e/privy-emulator.ts` already serves these and lists the wallets with their index.
4. `config.wallets` has a new field `open`. Add it to the literals in the tests. A process that is not the executor may no longer hold `FLOFI_AUTOMATION_WALLET_KEY`.
5. New codes need words in `domain/automatic-mode.ts`: `SUBMISSION_REPLACED`, `SUBMISSION_UNCONFIRMED`, `SUBMISSION_STALE`, `SUBMISSION_WITHHELD`, `AUTOMATION_WALLETS_OFF` as a reason a run stopped, `EXECUTION_PAUSE_CONFIGURATION_INVALID`, `PRIVY_TOKEN_INVALID`, `PRIVY_UNAVAILABLE`.

## 3. Review findings

Five of the ten required reviewers read `d166338` or the tree just after it. No finding lets FloFi's key sign outside the policy. **Half** means written in the last commit and not tested. **Open** means nothing is written.

### Money and execution

| Finding | State |
|---|---|
| A payment that landed can be recorded as failed when two nodes are a block apart, and its budget comes back. Now a replacement needs a finalized nonce and a second look at the receipt | Half: `automation-wallet-driver.ts` `replaced` |
| The deployment's pause signed due runs and left them stuck. Now they stop before the simulation and before the signature | Half: `executor.ts` `held` |
| A run whose first broadcast failed never asked for its owner | Half: `enterUncertain`, `NEEDS_OWNER` |
| A second worker could release the budget of a run whose bytes another one had stored | Half: `stopBefore` |
| A crash between the step's end and the run's end stuck the automation for good | Half: `endBlocked`, `endReverted` |
| A transaction the network does not take was never told, and its owner could not replace it | Half: the notice. **Open:** `returnPrepare` has to use the `latest` nonce with fees above the stuck one (`store.openSubmissions` is there for it) |
| A deposit half landed (approval replaced or alone) needs two more transactions of the wallet to settle, and nothing says so | **Open:** say on the card "return the token, then ETH" |
| USDT on Ethereum refuses a second approval over one that was not used | Half: with an allowance that covers it, the deposit goes alone |
| A reused wallet with bytes still outstanding asked Privy to sign every 15 seconds | Half: the executor reads the wallet's highest nonce. **Open:** `prepare` should refuse such a wallet, and the setup should try the next one |
| A rate limit was read as a failed simulation; one lost read while confirming said "needs you" | Half: `patient`, and the retry in reconcile |
| A transaction that never ran was reported as run and paid for | Half: the code. **Open:** its words, and the sentence in `docs/deploy/AUTOMATIONS.md` section 8 |

### Authority and identity

| Finding | State |
|---|---|
| `prepare` did not check that the wallet belongs to the person signed in, so a stranger could occupy somebody's free wallet | Half: `privy-wallet-admin.ts` `person`, and the adapter. Finished by items 2 and 3 above |
| The server did not refuse the person's main FloFi Wallet when the owner is another wallet | Half: the same change (generated, index above 0) |
| Turning the feature off cut people off from their funds and from revoking | Half: `FLOFI_AUTOMATION_WALLETS=closing` in `config.ts`, and the executor. **Open:** `unavailable`, `read`, `create`, review and sign must refuse while `open` is false; funds, return and revoke must not; the docs must call it the way to turn it off |
| An unfinished setup under one owner blocked another owner of the same person | Half: the unique violation is `AUTOMATION_WALLET_IN_USE`. **Open:** the sweep should end old unsigned grants; a test with two owners |
| Resume accepts a wallet that the account holds without its own session | **Open.** Suggested: a delegation operation `automationWalletResume` (it needs the wallet session), and `setState` RESUME refused for automatic rules |
| A passkey revoked while a run is being signed did not stop it | Half: `stillAllowed` |
| **Deleting the FloFi account leaves the automation paying** (`accounts/account-store.ts` `deleteAccount`); removing the owner's external wallet too | **Open, and required before activation.** Revoke its automation-wallet authorizations, pause the rules and request the revocation in the same transaction; warn about funds first; refuse `removeWallet` while such a grant is live |

### Notices, texts and the assistant

| Finding | State |
|---|---|
| **No Telegram notice of a run can be queued:** the outbox key must be lower case, and `:DONE` is not (`automations/notify.ts`) | **Open.** Use `event.toLowerCase()`, and add the case to `notify.pg.test.ts` |
| Transfers of catalog tokens failed in a process that had not read the catalog | Half: the executor. **Open:** `authorizationReview`, and price rules in `automations/evaluator.ts` |
| Automatic creation skips two checks of the ordinary one: the price source can observe the asset, the amount fits the automation's own limits | **Open:** `read()` in `automation-wallet-service.ts` |
| When the engine changes, an automatic rule offers "rebind", which is refused, and says nothing | **Open:** `automations/explain.ts`. For a deposit whose reserve is closed, let the executor stop it so that a notice goes out |
| MCP: a due automatic run is told as "FloFi created a proposal"; the state lines claim a permission nobody checked; two descriptions in `mcp/tools.ts` still say retired; the platform guide sends people to Credentials to revoke; some answers of `list_automation_types` exclude the mode; nothing says that it may be off | **Open.** MCP gained no write and no scope |
| `docs/deploy/AUTOMATIONS.md` still says at the top that nothing trades automatically | **Open** |
| The published privacy policy (`app/privacy/page.tsx`) says every operation is signed by hand and does not say what Privy receives in a policy; no retention paragraph for 0051; `admin/privacy-ops.ts` does not count these runs | **Open.** The policy text needs the owner |

### Screens

All open. In order of weight:

1. A revoke that stops halfway still shows "Active", and "Finish revoking" does not appear: refresh the delegation overview on failure too, and answer `AUTOMATION_SIGNER_NOT_REMOVED`.
2. The passkey step has no way on after its five minutes or a lost answer: read the overview again, then continue as signed or open a new review.
3. Adding the first passkey with a wallet session older than 15 minutes has no button to verify the wallet again.
4. A failed read of the overview looks like "off", and the section with revoke and funds disappears. Show the error and "Try again".
5. After authorizing from the chat, a reload offers "Create automation" again: pass the rule's id through `onAuthorized`. On the page, "Back" should be "Close".
6. `AUTOMATION_WALLET_FEE_LOW` has no words where funds are returned, and the reason "Return ETH" is disabled is only a tooltip.
7. A revoked card still asks for a deposit, and can show and empty the wallet of a newer automation that reuses it.
8. Keyboard focus is lost at each stage.
9. Wrong sentences: "Resume" on one never signed; the button "Show automations" after "verify this wallet"; "checked on-chain" for a Privy permission; the first check uses a last day 90 days ahead.
10. Portuguese: "Revogar para o FloFi na hora" → "Ao revogar, o FloFi para na hora"; "Liquidada" → "Concluída"; European forms in `i18n/pt-delegation.ts`; the last day in the app's language and the automation's time zone. Measure the long address at 360 px.

## 4. After that

1. Reviewers not asked yet: `flofi-automations`, `flofi-chat`, `flofi-infrastructure-ci`, `flofi-admin-analytics`. They cannot open ignored files, so point them at sources. Then one follow-up on confirmed findings with the five above.
2. Tests the reviews asked for: two nodes a block apart, the pause, failed then stale, stuck in the mempool, a half-landed deposit, a crash between the two ends, overlapping workers after the signature, a leftover allowance, two owners and one wallet, account deletion.
3. Update the build record: it describes `d166338`.
4. `python3 scripts/agent_guard.py check`, the affected suites, lint, secret scan, an ordinary commit, CircleCI, then mark the pull request ready.

## 5. What was run on `d166338` or just before it, on this machine

| Check | Result |
|---|---|
| Typecheck, by the application build | passed |
| `src/delegation` (unit and PostgreSQL) | 156 passed |
| `src/automations` | 1261 passed, 2 failed: a translation of mine replaced an existing one. Fixed after, and that file passes |
| `src/components`, `domain`, `state`, `i18n`, MCP | 9966 passed |
| `src/accounts` | 231 passed, 17 skipped, 4 failed: the SDK stand-in lacked `useSigners`. Fixed after, and that file passes |
| Migration certificates and compatibility | 63 passed |
| `backend/database-privileges.pg.test.ts` | **6 failed.** The local PostgreSQL is 16 and the file uses the `MAINTAIN` privilege, which needs 17. Not proved: look at it in CircleCI |
| Browser, `delegated-execution`: the new journey | passed: sign in, limits, wallet, passkey, deposit, a run with no signature, pause, resume, return of funds, revoke |
| Browser, the three older tests of that file | 2 passed. The chat one failed on a sentence that changed, its expectation was updated, and it was **not run again** |
| Live Privy, live network, fork | nothing |

The browser profile needs a build (`npm run build` in `apps/reference-dapp`), the pinned anvil (`scripts/bootstrap-anvil.py`), a loopback `TEST_DATABASE_URL` and the variables of `delegated-execution` in
`scripts/guarded-release-browser.mjs`. `FLOFI_E2E_SHOTS=enabled` keeps screenshots of each stage on a desktop and a phone.

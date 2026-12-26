# Automation wallets: turning on "Automatic within limits"

[ADR-0012](../adr/ADR-0012-automation-wallets.md) says what it is and what enforces each limit. This page is what the owner of the deployment does.
Nothing here is done by a build, a PR or CI. Until every step is done, the option is shown disabled with its reason and FloFi asks every time.

## 1. Before anything

1. **Privy, Wallets → Advanced: the app must run embedded wallets in the TEE.** Signers and policies need it. Moving an app from on-device to TEE
   cannot be undone, so read Privy's migration notes first if it is not there yet.
2. Apply migration `0051_automation_wallets` with `admin-cli automation-wallets-migrate` ([SCHEMA-COMPATIBILITY.md](SCHEMA-COMPATIBILITY.md) §0051), and
   the database privileges policy that goes with it.
3. Obtain the owner's approval for the privacy notice and retention terms covering unattended execution and Privy policies before activation.

## 2. FloFi's authorization key

In Privy's dashboard create one **authorization key** for this app. Privy shows its private key once and gives the key an id.

- The private key goes to the worker's secret store as `FLOFI_AUTOMATION_WALLET_KEY`, and nowhere else. Never to Vercel, the API, a file, a ticket or a chat.
- The id is public: `FLOFI_AUTOMATION_WALLET_SIGNER_ID`, the same value everywhere.
- Use a separate Privy app, key and id for every environment.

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

One wrong or missing value turns the whole feature off (`DELEGATION_CONFIGURATION_INVALID`, with the name of the variable and never its value). Start with
one network. Without the worker's two variables people can authorize, and nothing executes.

## 4. Check on a real app before people use it

CI proves this against doubles. These are the assumptions about Privy that only a real app proves. Use a test app, a test person and a few dollars of
your own, through the product:

1. Setting up an automation shows Privy's own window for the statement, and the wallet then lists exactly one signer with exactly one policy.
2. The policy's owner is the wallet's owner, and changing the policy with the app secret alone is refused.
3. With FloFi's key, Privy refuses: another recipient, a larger amount, another token, another network, native value, `approve`, `transferFrom`, typed data
   and a message. This is the check that matters most. The addresses in the policy are checksummed because Privy compares text by case.
4. A due run pays and appears as settled, with the automation wallet as the sender.
5. After its last day the policy refuses to sign.
6. Revoking removes the signer, and the screen says revoked only after that. Returning the funds works.
7. `PRIVY_APP_SECRET` alone cannot sign with the wallet.

Record the date, the network and the transaction hashes in the build record. Until then the status is: **implemented and tested against doubles, never run live**.

## 5. Stopping

- One automation: its owner pauses or revokes it. A run already signed is not sent once the pause or the revocation is stored.
- To shut down, set `FLOFI_AUTOMATION_WALLETS=closing` across the deployment, starting with the worker. Keep the remaining configuration. New grants, signatures, resumes and automatic broadcasts stop. Reconciliation, balance reads, revocation and owner-signed returns remain available. Let owners revoke and recover before removing any configuration. The emergency execution pause also holds broadcasts.
- Before deleting an account, return funds and finish revoking with Privy. Account deletion stops local authority and requests removal in the same transaction. It cannot remove a signer at Privy, recover funds, or undo a broadcast.
- FloFi's key leaked: delete the authorization key in Privy. That removes its access from every wallet at once. Then create a new one; people have to
  authorize their automations again.

While the account is accessible, the owner can return funds after revocation until the wallet is reused. Return the token first and then ETH. Confirm the network fee, especially when replacing a pending transaction.

## 6. Limits of it

- What can be automatic is in `src/delegation/automation-wallet.ts`; the reasons people read are in `src/domain/automatic-mode.ts`.
- Notices go to the linked Telegram chat with the result only, never an amount, an address or a balance. Nothing can be approved,
  renewed, resumed or widened from Telegram, MCP or the chat.
- If a token pauses transfers or blacklists the wallet, the simulation fails, nothing is sent and the owner is told.

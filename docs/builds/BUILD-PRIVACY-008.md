# BUILD-PRIVACY-008 — Cloak staging integration

Base `9a99c156` includes the certified #311 head. No dependency, license, production setting, signing policy for ordinary transactions or CI stage changes.

## Execution and privacy boundaries

- The existing Canvas renders a private workflow panel. It uses SemanticWorkflow nodes, ordered dependencies and the same browser Review components as chat and Portfolio. Only fixed action types and dependencies enter the private IR. The general-purpose public adapter registry cannot execute these nodes. Save and Open inside the panel use wallet-encrypted drafts. The standard public simulation and workflow library do not handle Cloak payloads.
- A Solana public prefix can precede a deposit. The binding requires the exact public workflow, revision and reconciled steps. No inferred output amount, resource conversion or automatic signing. Private steps run sequentially after fresh preparation. More general public/private interleaving is unsupported.
- Chat resolves EN/PT requests and follow-ups locally in the active conversation. Type “exit” or “sair” to return to ordinary chat. Optional agent help sends only fixed action and missing-field labels with per-turn consent. Model prose, actions and lifecycle commands are discarded. Saved public Solana addresses can be withdrawal destinations only. Repeating a draft uses current conversation context, not a reconstruction of past payments.
- Telegram and staging MCP handoffs carry a closed destination enum. Enter confidential fields in FloFi. Telegram reminders use existing linked accounts and never authorize anything. Production MCP discovery remains unchanged.
- FloFi Wallet supports the pinned Solana message paths through client Privy confirmation. A cold Cloak SDK may register the viewing key with Cloak's own relay. The FloFi server receives only a registration marker for that challenge. Deposit transactions require the managed wallet's server-reviewed transaction context, unavailable for SDK-generated deposit bytes. Use a compatible external wallet for deposits. Live device and account recovery acceptance is outstanding.

## Operations

Apply the optional [0045 certificate](../deploy/SCHEMA-COMPATIBILITY.md#37-certificate-0045_privacy_journal) only on staging after all consumers support it and the owner has ended the current test session. No deployment or migration is implicit. Schema 44 keeps device-only journals. On 45 historical records import once, then the synced store is authoritative. A failed connection blocks access. Recovery requires the same origin, session-derived account scope and deterministic wallet key. No cross-origin or lost-key recovery is promised.

Concurrent devices contend for one transactional reservation, including equal deposits across separate reviews. State transitions compare the previous ciphertext. Missing inputs and elapsed time alone never prove settlement. A matching deposit commitment or finalized signature is required. A missing proof of settlement can keep a run blocked indefinitely. Expired batch plans can offer a new Review of unfinished rows after known outcomes. A partially completed workflow does not automatically advance after a separate recovery batch.

Private schedules use the existing automation sweep. Only cadence, lifecycle, timestamps, account scope, random identifiers and ciphertext are stored. Daily, weekly and monthly (days 1–28) triggers produce single-use requests expiring after six hours. The worker never generates quotes or proofs. For swaps an optional minimum output is checked against the fresh protected quote at Review. This is a scheduled check, not a continuously monitored price trigger. A consumed request records the start of wallet authorization. Settlement appears separately in encrypted history. A rejected or interrupted prompt never automatically reopens a request. Cancelled schedules can be deleted separately. Closed occurrence history and cancelled schedules expire after 90 days.

## Owner staging acceptance

1. Confirm production bundle absence and staging bundle presence at the exact candidate revision. Verify schema compatibility and runtime grants before applying 0045.
2. Unlock the same account and wallet in two profiles. Verify another account and another wallet cannot read the records. Test deletion, reload, duplicate deposit exclusion and interrupted signing.
3. Save, reopen and edit a private sequence. Check prerequisites, fee and public output disclosures, refusal of unsupported swaps and independent batch outcomes.
4. Test corrections in both languages and inspect the optional agent request. Check Telegram and MCP links contain no financial fields.
5. Exercise schedule creation, pause, resume, cancellation, expiry, linked notification and rejection. Confirm no worker execution, stale quote reuse or duplicate approval.
6. Verify external and managed wallets on desktop and mobile, including cold registration and recovery. Mainnet financial acceptance belongs exclusively to the owner.

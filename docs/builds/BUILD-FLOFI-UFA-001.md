# BUILD-FLOFI-UFA-001 — Universal Account & Wallet Abstraction

Base `a66bc5fe` (PR #386). P01–P06 only. No schema, dependency, environment, fee, custody or rollout changes.

## Identity and wallet references

`domain/wallet-inventory.ts` projects one authenticated AccountView, its existing provider entries and any additional evidence admitted for that session. `domain/wallet-context.ts` groups public references for a single request. A canonical key combines namespace and address. EVM uses lowercase, Solana preserves case and Bitcoin uses the mainnet parser. A key is local to the already authenticated scope. It must never be a tenant key, a login credential or a cache key on its own.

The inventory keeps provider references for management and emits one display entry per ordinary identity. Saved addresses alone confer no ownership. An automation address identified by Privy or its grant remains separate even if another provider lists it. Each surface reads only the inputs it already had permission to read. Neither the context nor the grant projection is serialized into a new API response or model request.

## Selection and execution

- Wallet Parity and Privy retain their existing account, provider, connection and proof boundaries. The operation resolver checks the registry network, deployment decision, candidate role and explicit or reviewed binding. Absence, unreadable state, disconnection, ambiguity and disabled operations are distinct. A signer result still requires Review and the existing owner ceremony.
- Chat and Canvas use the existing typed orchestration, saved recipients and destination tiers. Provider aliases remain selectable for management. A device reference cannot be presented as an owned receiving address. The model has no new tool or authority. The existing account, transfer, portfolio and simulation tools retain their scopes. Scripted harness evidence says nothing about live model acceptance.
- Portfolio and DeFi Intelligence keep the existing snapshot, per-network rows, coverage and unknown values. Telegram deduplicates within its grant before limiting the list and resolves a percentage from one authorized address. MCP consented link outages propagate. Developer API previews and approval policies retain their existing subjects and project checks.
- Approval and workflow runs require unambiguous server proofs. The run's existing exact wallet checks, fee gates, durable dispatch, reconciliation and recovery remain authoritative. EVM batch dispatch rechecks the selected provider and chain. Solana transfers recheck the issued Wallet Standard session and signing feature. Bitcoin Wallet 005 keeps its own proof, connector, PSBT, outpoint and explicit destination rules.
- Delegation availability comes from the owner's overview. Pausing, revoking and returning funds remain separate from starting or resuming an automation. Only the existing policy engine may authorize execution. Production Solana delegation stays blocked. Cloak keeps its own privacy and deployment checks.

## Handoff for UFA-002

Join an authorized wallet to Portfolio Snapshot by canonical key within the same tenant, account and current session. Preserve the snapshot's wallet index, network, exact asset identity, observation time, omissions, provenance and coverage. Keep Bitcoin reservations and unknown spendability separate. A disconnected account, an unread network, a partial position scan and a confirmed zero are different states. Strategy Intelligence and reconciliation consumers should keep using their current readers. Never infer a spendable amount from a valuation total or from a grant. No cross-network balance or funding computation ships here.

## Verification limits

Focused tests use synthetic providers, disposable PostgreSQL and closed browser replay. Live Privy, hardware wallets, model providers, Telegram delivery, external MCP hosts and public settlement are outside this evidence. CircleCI certifies the PR revision. Merge remains with the owner.

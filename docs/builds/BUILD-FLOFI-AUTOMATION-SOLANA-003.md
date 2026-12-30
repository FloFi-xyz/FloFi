# BUILD-FLOFI-AUTOMATION-SOLANA-003 — scheduled Solana payments, signed in advance

Date: 2026-12-30. Decision: [ADR-0014](../adr/ADR-0014-solana-presigned-payments.md), accepted. **Off by default. Nothing here turns it on**: [the owner's steps](../deploy/SCHEDULED-PAYMENTS.md).

## What it does

On Automations, with a Solana wallet: write a payment (SOL, USDC, USDT or BRS), once or up to 12 times, up to 400 days ahead. The wallet sets the deposits aside, then signs every payment together. The worker sends each one on its day.
Pause, resume, cancel, and take the deposits back. FloFi has no key that can sign a payment.

## What was asked and where it is proved

| Asked | Result | Proof |
|---|---|---|
| Phantom, Solflare | 12 payments signed in one request, returned unchanged. Phantom warns and asks twice | [real extensions, empty wallet](evidence/automation-solana-003/WALLETS.md) |
| FloFi Wallet | One confirmation for each payment, through a server gate that knows the plan | code and types only: **no real Privy app was used** |
| Many payments signed in advance | Up to 12, all or none | `scheduled-payments.pg.test.ts`, browser suite |
| Amount, recipient, window, revocation on chain | Every attempt to change, repeat, send early or late, or use after cancelling is refused | [real program bytes, local](evidence/automation-solana-003/product.json) |
| Encrypted storage | AES-256-GCM bound to owner, plan and place; erased when over. The database itself refuses to keep one longer | `payment.test.ts`, `certificate-0052.pg.test.ts` |
| Paid once | Nonce on chain; recorded before sending; two workers, lost answers and copied bytes tried | `scheduled-payments.pg.test.ts` |
| Deposits back | Same step ends a cancelled, finished, half-open or account-deleted plan | the same, and the browser suite |
| Simple to use | Two confirmations to create, one to cancel | [review](evidence/automation-solana-003/screen-review.png), [phone](evidence/automation-solana-003/screen-plan-phone.png) |

## Not included

Automatic swaps, lending and price triggers on Solana stay blocked: a quote signed days before is not the one of the day. The EVM automation, the main wallet's other flows and the Solana block of automation wallets are unchanged.

## Review

One round, three read-only reviewers (security with privacy, workflow, wallets). None found a way to pay twice, redirect or raise a payment, or act for another owner. Their confirmed findings are fixed, each with a test where the code changed:

- A plan older than 50 newer ones left the list and could not be cancelled. Every plan that is not over is listed now.
- A re-send could follow a cancellation the worker had not seen. It is checked in the database before every send.
- A node that is behind could close a plan with its deposits still out, or say that a payment was not made. An absence counts only from a later slot, and "not made" only by that node's own clock.
- Two last payments ending together left the plan active. A plan made in an account, with a wallet never linked to it, survived the account's deletion. The owner's signature was stored in clear before it was sent.
- Ended plans were kept for ever: they are deleted after 90 days, with the account, or by a privacy request.
- The page: SOL needed for fees and for a recipient's token account, what is not known said as a failure, two tabs, reloads, and plans hidden when Automations are off.

Kept on purpose: FloFi's global pause also holds the return of deposits, as it holds every transaction. The page says so before asking the wallet, and the runbook says when not to use it.

## Gaps

- Nothing was sent on the public network. The first real plan is the owner's, with a small amount.
- FloFi Wallet with a real Privy app, phones and hardware wallets were not tried.
- Phantom's warning cannot be removed from here. It may put people off. Why it also warned about a transaction that simulates well was not established.
- A payment that is missed or fails is shown on Automations only. Nobody is notified.
- The assistant cannot schedule a Solana payment or read these plans: there is no row in the tool catalogue. A gap, recorded here as the engineering rules ask.
- The network fee is fixed when it is signed. On a very busy day a payment may not land in its 12 hours.
- With the API on and the worker off, payments are signed and not sent. The page says that one is late and until when it can still go out, and the runbook orders the switches; no code refuses new plans then.
- 90 days for ended plans is a proposal. The owner decides it with the privacy notice, before turning this on.

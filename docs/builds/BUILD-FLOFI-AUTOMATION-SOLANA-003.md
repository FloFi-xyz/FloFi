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

## Gaps

- Nothing was sent on the public network. The first real plan is the owner's, with a small amount.
- FloFi Wallet with a real Privy app, phones and hardware wallets were not tried.
- Phantom's warning cannot be removed from here. It may put people off. Why it also warned about a transaction that simulates well was not established.
- A payment that is missed or fails is shown on Automations only. Nobody is notified.
- The assistant cannot schedule a Solana payment or read these plans: there is no row in the tool catalogue. A gap, recorded here as the engineering rules ask.
- The network fee is fixed when it is signed. On a very busy day a payment may not land in its 12 hours.
- With the API on and the worker off, payments are signed and not sent. The runbook turns the worker on first; no code checks it.

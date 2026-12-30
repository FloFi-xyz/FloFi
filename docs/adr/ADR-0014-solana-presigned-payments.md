# ADR-0014 — Scheduled Solana payments signed one by one, in advance, by the main wallet

Date: 2026-12-30. **Status: accepted.** The owner authorized the implementation on 2026-12-30, for scheduled payments only, "sem ativar em produção antes da certificação e da minha aprovação". It is built and **off by default**:
turning it on is the owner's ([steps](../deploy/SCHEDULED-PAYMENTS.md)). Option A2 of [ADR-0013](./ADR-0013-solana-reserved-runs.md) is not used: its limits rest partly on Privy, and leaving out the ownership proof is one Privy cannot refuse.
[ADR-0012](./ADR-0012-automation-wallets.md) and the EVM automation stay as they are.

## The idea

No key is delegated and there is no automation wallet. At setup the owner's main wallet signs **every payment of the plan, whole and exact**: recipient, token, amount, network fee and the time it is valid. FloFi keeps those signed bytes
and sends each one when it is due. It cannot change, add or repeat one, because it holds no key.

Each signed payment has, in this order: `AdvanceNonceAccount` of its own nonce account (System Program), the two Compute Budget instructions, "not before" and "not after" (Lighthouse), the proof that the recipient still owns the paid account, and the payment.

**The seal.** A wallet may rewrite what it is asked to sign, and a rewritten payment would fail on its day. Solflare did, in our test: it reordered the accounts. Both wallets leave a transaction that already has a signature as it is.
So FloFi makes a key for that one request, signs each transaction with it first, and throws it away. It is a read-only signer of the "not before" check: it holds nothing and authorizes nothing. FloFi then accepts only the exact bytes it
asked for, with both signatures, or none. It costs 0.000005 SOL per payment.

[Lighthouse](https://github.com/Jac0xb/lighthouse) is an existing program that fails a transaction when a condition does not hold. Read from mainnet on 2026-12-30: it has **no upgrade authority**, so nobody can change it. No program of FloFi's is needed.

## What holds each limit

Run on the real bytes of the System, Token, Associated Token and Lighthouse programs, in a local virtual machine without network or funds. `presigned` tries what an attacker would; `product` runs the transactions FloFi's own code
builds, for a plan of 12 ([scripts and results](../builds/evidence/automation-solana-003)):

| Has to be refused | What refuses it | Result |
|---|---|---|
| the same run again, also after the wallet is topped up | the nonce was used | nothing moved |
| another amount or recipient, a second payment added, the ownership proof or the window left out | the main wallet's signature | nothing moved |
| before or after its time | Lighthouse | nothing moved |
| a recipient who handed the token account to somebody else | the ownership proof, which cannot be left out | nothing moved |
| after the owner revokes | the owner advanced the nonce | nothing moved |
| burning, approving, closing, another program | there is no key to sign it with | does not exist |

A SOL payment arrives as SOL, not as wrapped SOL.

## What the owner approved

1. The main wallet signs future payments, up to 12 in a plan and 400 days ahead. FloFi keeps them encrypted (AES-256-GCM, bound to the owner, the plan and the place) until they are due, and erases each one as soon as it is over or cancelled. The plan itself (addresses, amount, dates) stays while its deposits are out, and 90 days after it is over.
2. One nonce account for each payment, opened by the owner's wallet, with a deposit of 0.00144768 SOL that it gets back. Its address comes from the owner's own, so no other key exists for it.
3. **Pause** stops FloFi only. **Cancel** erases what FloFi has not sent, at once, and then one transaction of the owner's wallet closes every nonce account: what was signed can never be used, by anybody, and the deposits return.

## How it runs

- A payment may go out from its time until 12 hours later. Then the network refuses it and FloFi says it was not made, and why. Nothing is caught up later.
- Before sending, the worker opens the stored payment, checks that it is exactly what its row says, that its nonce is untouched and that the network runs it without failing. On the real network a failed one spends its nonce and its fee, so one that
  would fail is not sent: it is looked at again until its window ends.
- It is recorded as sent before it is sent. After that only the same bytes can be sent again, and the network takes them once. Two workers, a lost answer or a copy of the bytes cannot make it two payments.
- Classic tokens FloFi lists (USDC, USDT, BRS) and SOL, on Solana mainnet, to a wallet.

## What it does not do

- **Money is not set aside.** The wallet must hold the amount and the fee on the day.
- **Swaps, lending and price triggers do not fit.** A quote and a route signed days before are not the ones of the day. They stay blocked, and this decision does not solve them.
- The network fee is fixed at signing (0.000022 SOL at most, two signatures and a bid). If the network asks for more that day, the payment may not land in its window.
- A payment to somebody without an account of that token opens it, for 0.00203928 SOL of the owner's. A recipient who closes it between payments makes that happen again. FloFi says so before signing.
- Whoever takes the signed bytes and FloFi's key can send a payment early in its window, or waste it by sending it when it would fail. They cannot redirect, raise or repeat it.
- Lighthouse, Solana's durable nonces and the wallets are other people's. If Solana retires durable nonces, open plans stop paying and their deposits are taken back.

## Wallets

[Real Phantom and Solflare](../builds/evidence/automation-solana-003/WALLETS.md) signed 12 payments in one request and returned them unchanged. **Phantom warns that it could not simulate them and calls them unsafe**, with a second confirmation: before
its date a payment is meant to be refused. FloFi says so before asking. FloFi Wallet asks once for each payment (Privy signs one at a time); that path is covered by code and tests, not yet by a real Privy app.

## Compared with A2

| | A2 | This one |
|---|---|---|
| Who can sign | the automation wallet, under Privy's policy | only the main wallet |
| Two runs together, another recipient, burning a run | Privy alone | not possible to sign |
| Leaving out the ownership proof | possible with a stolen key | not possible |
| Money reserved from the first day | all of it | none |
| SOL arrives as | wrapped SOL | SOL |
| Deposit per run | 0.00203928 SOL | 0.00144768 SOL |

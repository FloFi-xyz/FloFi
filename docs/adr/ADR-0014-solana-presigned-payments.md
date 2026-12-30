# ADR-0014 — Scheduled Solana payments signed one by one, in advance, by the main wallet

Date: 2026-12-30. **Status: proposed. Not approved, not implemented, nothing here can be turned on.** It is the on-chain alternative to option A2 of [ADR-0013](./ADR-0013-solana-reserved-runs.md), whose limits rest partly on Privy.
[ADR-0012](./ADR-0012-automation-wallets.md) and the EVM automation stay as they are.

## The idea

No key is delegated and there is no automation wallet. At setup the owner's main wallet signs **every payment of the plan, whole and exact**: recipient, token, amount, network fee and the time it is valid. FloFi keeps those signed bytes
and sends each one when it is due. It cannot change, add or repeat one, because it holds no key.

Each signed payment has, in this order: `AdvanceNonceAccount` of its own nonce account (System Program), the two Compute Budget instructions, "not before" and "not after" (Lighthouse), the proof that the recipient still owns the paid account, and the payment.

[Lighthouse](https://github.com/Jac0xb/lighthouse) is an existing program that fails a transaction when a condition does not hold. Read from mainnet on 2026-12-30: it has **no upgrade authority**, so nobody can change it. No program of FloFi's is needed.

## What holds each limit

Run on the real bytes of the System, Token, Associated Token and Lighthouse programs, in a local virtual machine without network or funds ([script and result](../builds/evidence/automation-solana-003)):

| Has to be refused | What refuses it | Result |
|---|---|---|
| the same run again, also after the wallet is topped up | the nonce was used | nothing moved |
| another amount or recipient, a second payment added, the ownership proof or the window left out | the main wallet's signature | nothing moved |
| before or after its time | Lighthouse | nothing moved |
| a recipient who handed the token account to somebody else | the ownership proof, which cannot be left out | nothing moved |
| after the owner revokes | the owner advanced the nonce | nothing moved |
| burning, approving, closing, another program | there is no key to sign it with | does not exist |

A SOL payment arrives as SOL, not as wrapped SOL.

## What the owner would approve

1. The main wallet signs future payments. Today each signature is sent at once. FloFi would keep signed transactions, encrypted, until they are due.
2. A setup transaction that opens one nonce account per payment, each with a deposit of 0.00144768 SOL that the owner takes back.
3. Revoking is a transaction of the main wallet. Pausing at FloFi stops FloFi; a copy of a signed payment that somebody took stays valid inside its window, to its own recipient, until the revocation lands.

## What it does not do

- **Money is not set aside.** A payment fails when the wallet does not hold the amount and the fee. A failed one uses its nonce and pays the fee on the real network (the local machine does not do that), so FloFi has to simulate before it sends.
- Whoever takes the signed bytes can waste a run by sending it outside its time. They cannot redirect it.
- The network fee is fixed at signing. If the network asks for more that day, the payment may not land in its window.
- **Swaps, lending and price triggers do not fit.** A quote and a route signed days before are not the ones of the day. They stay blocked.
- Not proved: that each wallet (Phantom, Solflare, FloFi Wallet) signs a list of such transactions unchanged. Some add instructions of their own; FloFi would refuse bytes that are not the ones it showed.

## Compared with A2

| | A2 | This one |
|---|---|---|
| Who can sign | the automation wallet, under Privy's policy | only the main wallet |
| Two runs together, another recipient, burning a run | Privy alone | not possible to sign |
| Leaving out the ownership proof | possible with a stolen key | not possible |
| Money reserved from the first day | all of it | none |
| SOL arrives as | wrapped SOL | SOL |
| Deposit per run | 0.00203928 SOL | 0.00144768 SOL |

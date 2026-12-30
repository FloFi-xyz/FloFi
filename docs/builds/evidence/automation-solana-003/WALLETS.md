# Real wallets, 2026-12-30

Sign only: a throwaway empty wallet on both, invented nonce accounts, an https page of its own (not localhost, where Phantom behaves differently). Nothing was sent.
Asked in one `solana:signTransaction` request: 12 payments (6 SOL, 6 USDC) built by `payment.ts`, for days still to come.

| Wallet | With the seal | Without it |
|---|---|---|
| Phantom 26.49.0 (Chrome) | 12 of 12 returned unchanged, both signatures valid | 12 of 12 returned unchanged |
| Solflare 2.46.1 (Chrome) | 12 of 12 returned unchanged, both signatures valid | **0 of 12**: it reordered the accounts, with the same meaning |

- **Phantom warns.** It says it could not simulate the request, calls it unsafe and asks for a second confirmation ([screen](phantom-warning.png)). It showed the same warning for a transaction with the seal that the
  public RPC simulated without error, so the warning is not only about the date. Why was not established: the same transaction without the seal could not be read before the test wallet was cleaned up.
- **Solflare** shows one screen with every payment and "Unknown" for the balance changes ([screen](solflare-request.png)). One "Approve" signs all.
- Phantom was not seen adding instructions here. Its documentation says it may, and that it leaves a transaction that already has a signature as it is.
- Not tried on a real wallet: opening and returning the deposits (they need funds), Phantom and Solflare on a phone, hardware wallets, and FloFi Wallet with a real Privy app.

# Connect your own bot to FloFi

A bot can read markets, read the wallets you link, compose and simulate strategies, and propose them. You review and sign in FloFi. It never holds a key, and FloFi accepts no key, seed phrase or calldata from it.

*Em português: o robô consulta, simula e propõe; você confere e assina no FloFi. Os passos são os mesmos abaixo.*

## 1. Ask for a client id

The operator of FloFi adds each bot by hand ([MCP.md section 2.1](../deploy/MCP.md)); no bot registers itself. Send the name people should see and the return address. For a program on your own computer the address is
`http://127.0.0.1/callback`. You get an id such as `flofi_ext_kuka-bot`. It is not a secret, and there is no other credential to keep.

## 2. Connect

[`examples/flofi-bot.mjs`](examples/flofi-bot.mjs) is one file for Node 22 or later, with no dependency.

```bash
export FLOFI_CLIENT_ID=flofi_ext_kuka-bot
```

```bash
node flofi-bot.mjs login
```

Sign in to FloFi first, so that you can end the connection later from any browser where you are signed in. The browser then opens FloFi's consent page. Allow it. In the same browser open `https://flofi.xyz/connections`,
prove your wallet and press **Link**. A link belongs to your FloFi connection account, not to one app: a wallet you already linked for Claude or ChatGPT can be read by the bot at once, and one you link for the bot, by them.
For the same reason an app you allowed to ask for approvals also sees, and can cancel, the requests of the others.

```bash
node flofi-bot.mjs demo
```

## 3. What it can do

| You want | Tool |
| --- | --- |
| Rates and pools | `discover_yield_markets`, `compare_yield_markets`, `discover_tokens` |
| What can be claimed, by protocol and network | `get_capabilities`, field `claims` |
| Your balances and positions | `get_portfolio` (only wallets you linked, for 30 days) |
| A strategy, checked | `compose_strategy`, `validate_strategy`, `simulate_strategy` |
| A Meteora position | `add_liquidity` on `solana` with `"protocol": "meteora-dlmm"` |
| Your signature | `request_user_approval` returns a link; `get_approval_status` follows it |
| An automation | `draft_guardian` returns a link with the form filled in; only your button there creates it |

Buying SOL, opening the Meteora position and having its fees watched is three calls: a `swap`, an `add_liquidity`, and `draft_guardian` with `"mode": "PREPARE"`, a `FEES_USD` condition and `"prepare": {"step": "COLLECT_BRIDGE"}`.
`demo` makes the first and the last. A new Solana position cannot be simulated outside FloFi, because its one-time key is made in your browser: ask for the approval link instead.

## 4. What stops it

- You: `/connections` → **Connected apps** → Disconnect, or `node flofi-bot.mjs logout`. It stops at its next request. A connection you allowed while signed out of FloFi can be ended there only from that browser, and only
  until you sign in there and connect another app; after that, use `logout`, or it ends by itself.
- Time: an access token lasts 15 minutes and is renewed by itself; the consent lasts 30 days at most.
- The operator: taking the client off the list stops it for everybody.
- A refresh token used again more than 10 seconds later ends the connection, because one of the two was not yours. Run one copy of the bot for each token file.

An answer `{"ok": false, "code": …}` is an answer. `MCP_INSUFFICIENT_SCOPE` means that you did not allow what the tool needs; HTTP 429 means wait. Never send a password, a private key or a seed phrase to any tool.

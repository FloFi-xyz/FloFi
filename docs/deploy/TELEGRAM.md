# FloFi conversational channels: the Telegram adapter (BUILD-CHANNELS-001)

A plain Telegram bot (Bot API over HTTPS, a webhook; no Mini App, no inline mode, no groups) connected to FloFi's Channel Core. Like
every channel it has **zero financial authority**: a message composes a proposal and FloFi hands it to the wallet owner on
`/approve`, where the owner proves the wallet, FloFi simulates again, the owner reviews the Strategy Manifest and signs with their
own wallet. "Yes", "confirm" or "execute" in the chat authorizes nothing, and a Telegram user id is never a wallet.

**Status: implemented and configurable; READY FOR THE OWNER'S REAL END-TO-END TEST.** Verified against a Bot API double (unit,
PostgreSQL and browser suites); no real bot has been contacted by the build. The step-by-step owner test is
[CHANNELS-OWNER-E2E.md](CHANNELS-OWNER-E2E.md).

## 1. Policy

Telegram's [Bot Platform Developer Terms](https://telegram.org/tos/bot-developers) apply to the bot; the blockchain-specific
guidelines concern Mini Apps, which FloFi does not use. Before any public use the owner reviews those terms (including the clauses
on regulated goods and services) and the regulatory classification of chat-originated DeFi proposals. Until then keep the bot to the
owner's own allowlisted account, test funds only (`FLOFI_CHANNEL_HANDOFF_MAINNET_NETWORKS` empty).

## 2. Configuration

All server-only; enter secrets in the deployment's secret store, never in Git or a chat. Full table: [ENVIRONMENT.md §5e](ENVIRONMENT.md).

| Variable | Value |
| --- | --- |
| `FLOFI_TELEGRAM` | `enabled` |
| `TELEGRAM_BOT_TOKEN` | the token @BotFather gave for the bot |
| `TELEGRAM_WEBHOOK_SECRET` | `openssl rand -hex 32` (the secret token Telegram will echo) |
| `FLOFI_TELEGRAM_ALLOWED_USERS` | digests of allowed Telegram user ids (`channels-admin.ts telegram-whoami` / `allowlist-digest`) |
| Channel Core | `FLOFI_CHANNEL_SECRET`, `FLOFI_PUBLIC_ORIGIN`, `FLOFI_CHANNEL_SUPPORT_CONTACT`, `FLOFI_CHANNEL_PRIVACY_URL`, `FLOFI_CHANNEL_DISPATCH_TOKEN_SHA256`, optional `FLOFI_CHANNEL_COPILOT`/`_SIMULATION`/`_LANGUAGE` |

Webhook: `https://<FLOFI_PUBLIC_ORIGIN host>/api/channels/telegram`, registered with the operator CLI (below). Telegram requires a
public HTTPS URL (ports 443, 80, 88 or 8443); a Vercel deployment qualifies once Vercel Authentication does not block it.

## 3. Operator CLI (`backend/channels-admin.ts`, plain Node, reads secrets from your shell only)

```sh
CLI='node apps/reference-dapp/backend/channels-admin.ts'
read -rs TELEGRAM_BOT_TOKEN && export TELEGRAM_BOT_TOKEN        # paste the token; nothing is echoed
$CLI telegram-me                       # the bot's id and username: the token works
$CLI telegram-whoami                   # BEFORE the webhook: user ids + allowlist digests of people who wrote to the bot
read -rs TELEGRAM_WEBHOOK_SECRET && export TELEGRAM_WEBHOOK_SECRET
export FLOFI_PUBLIC_ORIGIN=https://<deployment host>
$CLI telegram-set-webhook              # registers <origin>/api/channels/telegram, secret token, message/callback_query/my_chat_member, drops pending updates
$CLI telegram-webhook-info             # url, pending updates, Telegram's last delivery error (if any)
$CLI telegram-set-commands             # the bot's command menu in private chats (/start, /new, /status, /help), in English and Portuguese
$CLI telegram-delete-webhook           # unregister
$CLI dispatch-token --token-file ~/.flofi-cron-secret   # scheduler token in a new mode-0600 file; prints only its SHA-256
```

## 4. How the adapter behaves (as implemented)

| Concern | Behaviour |
| --- | --- |
| Authenticity | `X-Telegram-Bot-Api-Secret-Token` must equal `TELEGRAM_WEBHOOK_SECRET` (constant-time) before the body is parsed; 1 MiB bound; POST only |
| Scope | private chats with people only; groups, channels, bots, edits and inline queries are acknowledged and ignored |
| Inbound | text → TEXT (bot commands keep their word: `/start`, `/help`, `/status`, `/link`, `/new`, `/stop`; a `/start` payload is never read); photos, voice, documents… → "I can only read text"; a tap on FloFi's button → CHOICE, acknowledged with `answerCallbackQuery`; blocking the bot → opt-out (the live link is withdrawn, nothing is sent) |
| Identity | the numeric user id (private chat id = user id), stored only as a keyed digest plus an encrypted chat id |
| Deduplication | `update_id` (keyed digest): Telegram's redeliveries never repeat a turn |
| First contact | `/start` answers with a two-sentence introduction, the support contact (`FLOFI_CHANNEL_SUPPORT_CONTACT`) and three buttons: **Swap / Trending / Create alert** (PT: Trocar / Em alta / Criar alerta). It is sent only for `/start`; every other message is answered with its answer. A new conversation starts in the language of the person's Telegram app when that is Portuguese or English |
| Outbound | `sendMessage`, link previews off; the approval link as one URL button (**Review and sign** / Revisar e assinar); up to 6 short choices as callback buttons, so "which network?" is answered with a tap. Plain text, or Telegram HTML when FloFi sets a bold heading or monospaced price lines: only FloFi writes the tags, and every character of the text is escaped |
| One-tap actions | BUILD-FLOFI-UNIVERSAL-CHANNELS-001: under an approval message, after its URL button, callback buttons **Add step / Cancel** (PT: Adicionar passo / Cancelar). **Check status** (Ver status) comes with the status messages of an operation that was signed and is not over, and names that approval. Each runs exactly its typed command (ADD STEP, CANCEL, STATUS; STEPS stays a typed command) in the conversation's language; none authorizes anything. A proposal already in the owner's signing flow (APPLIED, or a claimed multi-step run) is never re-proposed, edited, re-linked or reported cancelled from the chat; a later request is a new, separate proposal and says so |
| Workflow picture | a proposal is one `sendPhoto` (BUILD-WORKFLOW-VISUAL-PRESENTATION-001): FloFi's workflow PNG uploaded as bytes (multipart, never a URL), a short caption (what is ready, the link's validity, and only what cannot wait for FloFi's review), the complete proposal text when there is no picture, the same URL button. A photo Telegram itself rejects (400 other than an unknown chat, 413) is replaced by the text message in the same attempt; every other answer keeps its class below. The picture is presentation only; the link is the handoff |
| Window | none: a bot may write to a user who started it, until the user blocks it; the user must send `/start` first (Telegram's rule) |
| Delivery status | the Bot API reports nothing after accepting a message: SENT means accepted; there are no delivered/read receipts |
| Failures | 429 → retried after `retry_after`; 403 (blocked/deactivated) → final; 401/404 (bad token) → final; 400 (chat not found, invalid button) → final; 5xx with the API's error body → retried; a timeout, lost connection or 5xx without body → **never resent** (Telegram cannot confirm it), an approval link then withdrawn with "send LINK" |
| Rate limits | sends of one conversation go in order; a throttled message holds the ones after it (never an approval link) |
| Data | inbound text exists only as transient ciphertext until the turn records its outcome; the chat id is erased 48 hours after the last inbound message, at once on STOP or block |

## 5. Live provider check (owner-run)

`pnpm test:channels-live` with `FLOFI_TELEGRAM_LIVE=SEND_ONE_MESSAGE`, `TELEGRAM_BOT_TOKEN`, `FLOFI_TELEGRAM_LIVE_CHAT_ID=<your user
id>` and optionally `FLOFI_PUBLIC_ORIGIN`: checks the token, the registered webhook and sends one plain message to your own chat
through the production adapter. It never runs in `pnpm test` or CI and touches no database or wallet.

## 5a. Portfolio, yields and conditions in the chat (BUILD-FLOFI-DEFI-INTELLIGENCE-001)

| Question | What answers | Needs |
| --- | --- | --- |
| "How much do I have?", "minhas dívidas" | the shared portfolio snapshot, as plain text | the portfolio grant of this chat (Automations → Notifications). Checked again at delivery: revoked means not sent |
| "Where can I earn on USDC?" | the shared yield service, on chain rates | nothing: public figures, within the chat's market limits |
| "Where can my assets earn?" | both of the above | the portfolio grant |
| "Show my Guardians", "which positions need attention?", "how is my loan Guardian?", "its history" | the account's Guardians, read as the FloFi app reads them (`channels/guardians.ts`) | the portfolio grant. Checked again at delivery |
| "Notify me when my health factor falls below 1.5", "create a Guardian for my pools" | the Guardian in words and a link to the form filled in on the Agents page | nothing: only the person's own words are in it |
| "Pause my loan Guardian", "change it to 1.8", "delete it", "prepare a rebalance" | one short answer with a link where the owner confirms | nothing. With the grant the Guardian is named and the change is ready to confirm |
| "Notify me if ETH falls below $3,000 and ..." | the condition as one sentence and a link to the filled-in form | nothing: the person creates it in the app with their wallet |

No figure of a person's money reaches the model or stays in the conversation. Of Guardians it keeps the rule ids and kinds of the last list, for the next message only and under the same grant.
Nothing said in a chat changes a Guardian: whoever holds the phone could otherwise silence the alert of a loan. All of this works with no model configured. WhatsApp has none of these. No new variable.

With the agent on (`FLOFI_COPILOT=live`, `FLOFI_CHANNEL_COPILOT` not `disabled`, `FLOFI_COPILOT_AGENT` not `off`) the model reads what the person typed first, in any language, and names what they asked in closed fields.
FloFi then answers from the same sources, with the same grants. One message can ask for several things: they are answered in order, and at most one of them is a proposal. The agent also has the public
market, price and yield tools of the web. Contacts, wallets, saved plans and settings stay in the web app, and the chat says so. A saved automation is answered with the link to its page. Opt-out, codes, secrets, exact commands and FloFi's
own buttons never need the model. When the provider fails, the readers behind the table above answer once, and only for a read.
- **Buttons belong to the approval they were sent with.** Cancel and Add step under an older approval message never touch the newer proposal: the chat says that proposal is over. When the older one
  is already being signed, it says where to stop or edit it.
- **"Answer me in English"** is kept for the conversation, through CANCEL and NEW, until the state is erased after 30 idle minutes. It covers what FloFi writes, not only what the model writes.
- **"Drop both alerts"** forgets the proposals in the chat and does not kill their links. FloFi never learns whether an automation was created from one, so the answer names what was dropped, says that the
  link still opens the form and gives the page where a created one is ended.
- **Contacts are not read here.** A contact's name reaches the model as the person wrote it. A payment needs the address in the message, and so does an Aave deposit, loan or repayment.
- **What did not run is named**, in its own message after an approval link: "Não fiz: uma automação. Peça de novo."

A turn has to end before its function does. One that no longer fits waits, whole and with no attempt counted, for the next dispatch or the person's next message, and the log says
`channel.drain.waits`. So the once-a-minute scheduler has to run ([CHANNELS-OWNER-E2E.md](CHANNELS-OWNER-E2E.md) §8): without it such a message waits for the person to write again. One dispatch lasts 55 s at most and
starts a turn only with 42 s left, so a backlog clears a few messages a minute, and a message older than 15 minutes is answered as late. No platform limit or provider timeout was raised
(`channels/core/turn-time.ts`).

## 6. Wallet and mobile limitations

The URL button opens the link in Telegram's or the phone's browser, which has no injected wallet: copy it into a wallet's in-app
browser, or open it on a desktop with a wallet extension. The link works once for 15 minutes; send `LINK` for a fresh one.

## 7. Public access (BUILD-TELEGRAM-PUBLIC-001)

With `FLOFI_TELEGRAM_ACCESS_MODE=public` anyone who opens the bot in a **private chat** can use it: no allowlist, sign-up or manual
approval. Groups, channels and bots are still ignored, and the allowlist remains the default (unset or `allowlist`). Public access
changes who may *talk* to the bot, never what the bot may do: it still has zero financial authority. A proposal becomes a one-time
`/approve` link to `FLOFI_PUBLIC_ORIGIN`; there the person proves **their own** wallet (only the wallet named in their request may claim
it), FloFi simulates again, they review the Strategy Manifest and sign in their wallet. Telegram never signs or moves funds.

Enabling public mode is the owner's decision after the review in §1 (Telegram's bot terms, regulated-services clauses, and the
classification of chat-originated DeFi proposals). Keep `FLOFI_CHANNEL_HANDOFF_MAINNET_NETWORKS` empty to keep proposals on test networks.

| Variable | Value |
| --- | --- |
| `FLOFI_TELEGRAM_ACCESS_MODE` | `public` (exact, lower case; anything else fails closed) |
| `FLOFI_TELEGRAM_PUBLIC_GLOBAL_LIMIT` | updates admitted per 10 minutes across all senders (default `300`) |
| `FLOFI_TELEGRAM_PUBLIC_SENDER_LIMIT` | updates admitted per 10 minutes per sender (default `30`, at most the global limit). The conversation's own limiter (20 per 10 min) answers "busy" first; this backstop drops silently |
| `FLOFI_CHANNEL_MODEL_BUDGET_HOURLY` / `_DAILY` | model calls across every conversation, channel and instance (defaults `300` / `2000`). Per conversation: 30/hour and 100/day. When spent, natural language is answered "busy" and exact commands keep working |
| `FLOFI_CHANNEL_COPILOT` | `enabled` (default) |
| `FLOFI_COPILOT`, `OPENAI_API_KEY`, `OPENAI_COPILOT_MODEL` | `live`, the key, the model: the conversational Copilot (without them: exact commands only) |

All limits are PostgreSQL fixed windows (`mcp_rate_limits`), atomic across instances, checked **before** a conversation, an encrypted
payload, a model call or an approval is allocated. A limited update is acknowledged (HTTP 200), so Telegram never retries it.
Duplicate deliveries never run a second turn. Logs are content-free (`channel.public_rate_limited` with `kind: sender|global` only).

**Owner-run steps (credentials stay in your shell and Vercel; never in Git or a chat):**

1. In Vercel → Production, set the §2 variables plus the table above, and redeploy. Vercel Authentication must not cover
   `/api/channels/telegram`.
2. In your shell: `$CLI telegram-me` (token OK), then `$CLI telegram-set-webhook` and `$CLI telegram-webhook-info` (no delivery error).
3. Acceptance with **two Telegram accounts**, at least one never used with FloFi before. For each, in a private chat with the bot:
   `/start` (introduction and three buttons), then a natural request (e.g. "I want to earn yield on 5 USDC on Base Sepolia"), then the guided
   answers until the proposal ("… ready"). Open the button on the device, connect **that person's own** wallet, and confirm that FloFi
   simulates, shows the Strategy Manifest and asks for the wallet signature. Confirm each account sees only its own conversation and
   that "yes" in the chat authorizes nothing.
4. Watch `telegram-webhook-info` (no `last_error_message`) and the logs for `channel.public_rate_limited`.

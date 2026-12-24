# BUILD-FLOFI-AI-ORCHESTRATION-001: the model first, typed tools, one catalogue

Branch `build/flofi-ai-orchestration-001`, from `origin/main` `d44bd7e4` (PR 360 to 364 included). Decision record:
[ADR-0011](../adr/ADR-0011-agentic-conversation.md), last amendment. Paths are relative to `apps/reference-dapp/src`. Certification is CircleCI's, on the commit
of the pull request.

AI understands. Deterministic services validate. Authorized tools act. The person controls.

## 1. Status of the evidence (read this first)

| Deliverable | State |
| --- | --- |
| Diagnosis | Done, from code and from running the real functions with scripted model answers (section 2) |
| Shared orchestration, typed tools, one catalogue | Done on the web, Telegram and WhatsApp. MCP keeps its tools and derives its scopes and timeouts from the catalogue |
| Chat capability coverage | Section 4. Gaps in section 9 |
| Deterministic regression | Suites of section 6. Every model answer in them is scripted: they prove plumbing, validation and boundaries |
| CircleCI | Section 7 |
| **Live-model semantic acceptance** | **INCOMPLETE. No provider key was available, so no real model was asked anything.** Section 8 has the command |
| Performance with a real provider | Not measured. Section 10 |

Passing CI is not evidence that a real model understands people. The two are reported apart.

## 2. Diagnosis

The chat had a model and did not let it understand. Three layers read the person's words around it.

1. **Before the model.** On the web a typed message met about 60 decision points, and with the agent on only two readers stepped aside. Of 20 ordinary messages,
   12 were answered by a phrase reader and never reached the model. "How much does it cost to pause my DCA?" got "Your workflow has no actions yet". "Remove my
   trade automation" asked which perpetual position to close. An open confirmation took every sentence as a bad yes or no. Telegram had its own order of readers.
2. **After the model.** Correct typed values were read again against the words and replaced. An open draft's network or amount beat the new one ("Base" stayed when
   the model said Ethereum). "I don't want to swap all my USDC, just a small part" proposed all of it. "But not to Ana" proposed paying Ana. "Increase it by 100" refused
   600 and accepted 100. "1.5k", "mil" and "vinte e cinco" were refused. A Guardian call was written back into an English sentence and read a second time, and
   a number of an earlier message was lost.
3. **Around the model.** One turn had one outcome, and other valid calls were told `ok` and dropped. Contacts, wallets, saved plans, settings, history and most
   automation operations had no tool. What the chat said by itself was not in the history the model read. A tool was described in up to six unlinked places.

Two defects were not about understanding. "Swap all my USDC" put the balance into the proposal line, and the next request sent it to the provider. An ordinary
sentence of twelve short lowercase words was refused as a recovery phrase on every surface.

Each earlier fix had added phrases to one reader, and the next phrasing failed in another. This build takes the readers out of the way of the agent, and gives
the model closed fields for what they used to extract.

## 3. What was built

| Part | Where |
| --- | --- |
| The model reads a typed sentence first. A pressed option, its exact text, an exact command or a bare value for FloFi's open question needs no model | `state/flofi-conversation.ts`, `domain/copilot-conversation.ts` (`structured`), `channels/core/conversation.ts` |
| Fields beside a workflow intent: share of a balance, relative change, whose wallet, lending protocol, new plan or this one, the words that state an amount | `domain/agent-typed.ts` |
| Requests FloFi does itself, in closed fields with one reader each | `domain/automation-rules.ts`, `automation-changes.ts`, `guardian-spec.ts`, `account-actions.ts`, `guided-flows.ts` |
| Several requests in a turn: up to four and one change of the plan or journey step, in order. A step that needed one that was not done is left out and said | `server/copilot-agent.ts`, `domain/agent-turn-order.ts`, `agentTurnSteps` |
| The account in the chat: resolve, do or show a card, then say what the service answered | `state/copilot-account.ts`, `state/copilot-account-actions.ts`, `components/copilot-account-card.tsx` |
| Saved automations in the chat: read, change one part, pause, resume, delete, what is waiting | `state/copilot-automation-calls.ts`, `components/copilot-automation-calls.tsx` |
| One row for each tool a model can call, on every surface | `platform/tool-catalogue.ts` |
| Telegram and WhatsApp in the same order. One turn may answer several things and prepares one | `channels/core/agent-replies.ts`, `channels/core/guided-flows.ts`, `domain/automation-channel.ts` |
| One end time for a chat turn: the model, the reads, the preview and the sends share what is left of the function and the lease. A turn that does not fit waits whole for the next holder | `channels/core/turn-time.ts`, `channels/core/turn-reads.ts` |
| The language of FloFi's own messages, when the person asks for one, in a closed request | `domain/conversation-language.ts`, `state/chat-language.ts` |
| Which amounts of a plan are the person's. Any other one is private | `state/derived-amounts.ts`, `state/balance-picks.ts` |

Reused as they were: the grammar, registries, compiler, simulation, review and signing path, the portfolio and yield services, the condition evaluator, the Guardian
engine, the automation service and worker, the account, recipient and saved-plan services, Channel Core, the MCP server and the V2 components. No new
dependency, table, migration, deployment variable, network, protocol, OAuth scope or execution path.

The phrase readers and their test corpora were kept. They serve replay, the agent switched off, an unavailable assistant, and one read-only answer when the
provider fails.

## 4. Chat capability coverage

Generated from the catalogue and from `resolveAccountAsk` run on each operation. "At once" means the server action answered and FloFi says so. "Card" means one
button on FloFi's card. "Link" means a FloFi page or approval link where the owner confirms. "Review" means proposal, simulation, Review and the owner's wallet. A
page the chat only opens is marked "page".

| Capability | Web chat | Telegram | WhatsApp | MCP client |
| --- | --- | --- | --- | --- |
| Portfolio: total, balances, networks, positions, debt, idle, fees, movers, period. What a report cannot do (a part left out, another currency, a past date) is said | shown at once by FloFi | shown under the chat's grant | says where it is | `get_portfolio`, `analyze_portfolio` under the grant |
| What own assets could earn | shown at once by FloFi | under the grant | says where it is | `compare_portfolio_yield` |
| Yield markets: find, compare, history | tools, and FloFi draws the rates | the same tools, plain text | no | the same three tools |
| Token discovery, research, comparison | tools | tools | no | the same three tools, and its three older ones for Solana alone |
| Price of SOL, ETH, BTC | `get_market_price` | the same | no | no |
| Wallets: list, show one, receive address | at once | says where it is | says where it is | `get_account` (linked wallets) |
| Wallets: use another connected one, rename | at once | says where it is | says where it is | no |
| Wallets: connect, remove | card | says where it is | says where it is | no |
| Wallets: create, import | page | says where it is | says where it is | no |
| Contacts: list, save, rename | at once | says where it is | says where it is | no |
| Contacts: change the address, remove | card | says where it is | says where it is | no |
| Paying a contact | by its mark or name, resolved here, then Review | an address in the message | an address in the message | an address in the strategy |
| Saved plans: list, save, rename, copy, new | at once. Card when an automation uses the plan or the Canvas holds unfinished work | says where it is | says where it is | no |
| Saved plans: open, simulate a saved one again | at once. Card when the Canvas holds unfinished work | says where it is | says where it is | no |
| Saved plans: archive, delete | card | says where it is | says where it is | no |
| Workflow: add, change, repeat, remove steps, plan for a goal | proposal, then Review | proposal, then approval link | proposal, then approval link | compose, validate, simulate, `request_user_approval` |
| Existing liquidity positions: list, inspect, collect, remove, close | shown by FloFi or proposal, then Review | says where it is | says where it is | no |
| Journey: simulate and review, refresh, route, status, undo, costs, what blocks it | started or answered at once. Signing stays Review | commands STATUS, LINK, STEPS, CANCEL | the same commands | `get_execution_status`, `get_approval_status`, `list_executions` |
| Automations: create an alert, a condition with a trade, a recurring purchase, a price report | card for each, up to three a call | sentence and link to the filled form | the same | `list_automation_types` |
| Automations: list, status, explain, why it did not run, history, what is waiting | shown at once by FloFi | link | link | `get_automation_status`, without private values |
| Automations: change one part, pause, resume, delete | card, before and after | link | link | no |
| Automations: drop a proposal nobody created yet, one or all | at once | at once. The link already sent still opens a form, and FloFi says so | the same | no |
| Guardians: list, attention, status, history | shown at once by FloFi | under the grant | no | `list_guardians`, `get_guardian`, without figures |
| Guardians: create, edit, pause, resume, delete | card | link | no | `draft_guardian`, `propose_guardian_change`: link |
| Guardians: prepare a workflow | opens as an ordinary workflow, then Review | link | no | no |
| Native Bitcoin: buy, send, convert | guided flow, then Review | buying is asked step by step, sending and converting take one exact request, then approval link | says where it is | a strategy |
| Native Bitcoin: transfer or conversion status, fee, how much can be sent | answered at once | says where it is | says where it is | execution status |
| Jupiter Perps: open, close, positions, change the prepared open | guided flow, then Review, where it is offered | says where it is | says where it is | no |
| Notifications: Telegram status | read at once | says where it is | says where it is | no |
| Notifications: connect or disconnect Telegram | card | the bot's own commands | no | no |
| Preferences: language of the app, theme | at once | says where it is | says where it is | no |
| Language of FloFi's own messages in this conversation | at once, `set_reply_language`: English, Portuguese or the one they write in | the same | the same | the `language` argument of its tools |
| Activity: latest transactions | shown at once by FloFi | STATUS of this chat's request | STATUS | `list_executions`, `get_evidence` |
| Private operations | read on the page, never by a model | link to the page, where it is built. Never sent to a model | the same | `prepare_private_operation`: link, where it is built |
| Concepts, how FloFi works, supported networks and assets | the model, `flofi_reference` and the capability tools | the same | the same | `explain_concept`, `get_platform_help`, `get_capabilities` |
| Export a key, sign-in methods, passkeys, cards, privacy and memory, delete the account, support | page | says where it is | says where it is | no |

**Who confirms.** Level 1 reads run at once under the session, the wallet proof or the grant. Level 2 changes run at once when they are as easy to undo and the
person's words hold what is written (a contact's name and address, a new name); otherwise they wait for a card. Level 3 is unchanged.

**What the provider may see.**

| Class in the catalogue | Tools | What reaches the model |
| --- | --- | --- |
| `PUBLIC` | capabilities, assets, routes, quotes, markets, prices, yields, reference, the workflow calls | the public result, or an acknowledgement |
| `CONTEXT` | `get_workflow_context`, `get_wallet_context` | the sanitized card: steps, connection and simulation state, no address and no amount FloFi took from a balance |
| `STATUS` | `get_notification_status` | whether Telegram is linked, and until when |
| `SHOWN_BY_FLOFI` | portfolio, own yields, activity, contacts, wallets, plans, settings, Guardians, automations, liquidity positions, guided flows | nothing. The history keeps a line that says what FloFi did, never whose, how much or where |
| `CONSENTED` | the MCP tools of linked wallets | the connected client's own model, under the grant. Never FloFi's provider |

## 5. Conditions and Guardians

- The expression, its limits, the evaluator, the worker, the clocks, the three truths, recovery and notifications did not change. A model describes a condition as a flat list
  of nodes (COMPARE, TIME, ALL, ANY, NOT, HOLDS) and FloFi compiles it into the same expression, checked by the same validator. No code is generated.
- A part that does not read is refused with a code and a field. An exception, a time window or a duration that is sent is in the rule or the call is refused.
  Two alerts are two rules. A number that is not in the person's messages is marked on the card.
- "By 100" and "to 100" are different operations, computed by FloFi. A change of a saved automation keeps every part nobody named, with its id, so the clock of
  "for two hours" is not lost.
- Guardians have one builder for the chat, Telegram and MCP (`domain/guardian-spec.ts`). Every number, time and place of the call is used or refused. Modes, freshness,
  target isolation and preparation are as delivered in BUILD-FLOFI-POSITION-GUARDIAN-001. More in [POSITION-GUARDIAN.md](../engineering/POSITION-GUARDIAN.md)
  and [DEFI-INTELLIGENCE.md](../engineering/DEFI-INTELLIGENCE.md).

## 6. Privacy and security evidence

| Property | Suite |
| --- | --- |
| Nothing FloFi reads for the person is in a provider request, on both providers' formats | `server/copilot-agent-asks.test.ts`, `domain/agent-asks.test.ts`, `state/flofi-conversation-agent.test.ts` ("a conversation opened again") |
| The bytes of a Telegram request: codes, private answers, invented addresses | `channels/core/conversation-provider.test.ts` |
| Keys in every shape a wallet exports, recovery phrases, Telegram codes and private operations stay on the page | `domain/agent-asks.test.ts`, `domain/agent-typed.test.ts`, `state/flofi-conversation-agent.test.ts` |
| An amount taken from a balance is masked live, after a reload and in a copy of the plan. An amount this tab did not see the person put in the plan is masked too | `state/derived-amounts.test.ts`, `domain/agent-asks.test.ts`, `state/flofi-conversation-agent.test.ts` |
| A change is written once: double press, repeated message, answer that never came | `state/copilot-account-actions.test.ts`, `channels/telegram/agent-turns.pg.test.ts` |
| Another tab signed in to a second account changes neither account | `state/copilot-account-session.test.ts`, `app/account-action.test.ts`, `app/recipient-action.test.ts` |
| A contact whose address is to change, or that was not saved, is not paid | `domain/agent-turn-order.test.ts`, `state/flofi-conversation-agent.test.ts` |
| Only the last thing said is answered by a bare yes, and never a card | `state/flofi-conversation-agent.test.ts` ("FloFi's confirmation"), `channels/core/conversation-asks.test.ts` |
| A step being signed is never proposed again, and Cancel or Add step under an older approval message changes nothing | `channels/telegram/agent-turns.pg.test.ts`, `channels/core/conversation-asks.test.ts` |
| A chat turn ends before its function and its lease do, and one that does not fit is not lost | `channels/core/turn-time.test.ts` |
| An agent's request carries only the word meanings the person stated and the reviewed glossary | `learning/glossary.test.ts` |
| Each surface offers exactly the catalogue's tools. No financial tool confirms by itself. No private tool returns to a model | `server/copilot-agent-tools.test.ts`, `platform/tool-catalogue.test.ts` |
| A wrong, planted or repeated call: nothing is written twice, no other account is touched, no authority is gained. What is only shown is listed in section 9 | `evaluation/semantic-refusals.test.ts` |
| Channels gained public market tools and no portfolio, signing or execution code | `channels/boundaries.test.ts` |

Boundaries are described in [SECURITY_MODEL.md](../SECURITY_MODEL.md) and [AUTHORITY_MATRIX.md](../AUTHORITY_MATRIX.md).

**What an instruction planted in data could reach.** FloFi does not rely on the model ignoring one. Without a button, a call can rename a contact, wallet or plan to words
the person wrote, save an address the person wrote under a name they wrote, choose a connected wallet, save, copy or open a plan when nothing unfinished is lost, and change
the language or theme. All of it is said on screen. It cannot remove anything, change an address, create or change an automation or a Guardian, or move funds.

**What reaches the provider now and did not before.** Sentences FloFi used to answer on the page are sent as the person wrote them: a question about their balance or
Guardians, a Bitcoin or Perps order with its amount and address. FloFi's answers are not sent.

## 7. CERTIFICATION

<!-- LEAD: fill with the CircleCI run of the final commit. -->
TO FILL BY THE LEAD: commit, pipeline, result of each required job, local checks run before the push, failures and their cause.

## 8. SEMANTIC EVALUATION

**Live-model semantic acceptance is INCOMPLETE.** No OpenAI or Anthropic key was available to this build, so no real model was asked anything. Nothing here may be read as
evidence of how well a model understands a request, picks a tool or fills its fields. The scripted suites of section 6 do not count for it.

The owner runs it from the repository root. People, addresses, balances and Guardians in it are invented, and there is no wallet:

```sh
FLOFI_COPILOT_EVAL=1 OPENAI_API_KEY=... OPENAI_COPILOT_MODEL=<model> ANTHROPIC_API_KEY=... FLOFI_ANTHROPIC_LIVE_MODEL=<model> \
  FLOFI_EVAL_OUT=<directory outside the repository> \
  pnpm exec vitest run apps/reference-dapp/src/server/copilot-agent-eval.live.test.ts
```

It makes paid model calls, signs and submits nothing, and never runs in CircleCI. Without the switch, a key or a model name it is skipped, which is not a pass. Every message is
played through the product's own web page and Telegram conversation, with the real provider behind them. It has two suites:

- `semantic`: requests with one right result (`evaluation/scenarios.ts`, with phrases kept apart in `evaluation/held-out.ts`), scored by what FloFi did. It fails on any critical
  failure: a substituted step, a write nobody asked for, private data at the provider, an execution.
- `conversation`: open conversations (`server/copilot-agent-eval.corpus.ts`), scored by a second real model. The score is reported and does not fail the run.

By default a run plays every held-out phrase and one wording of each language. `FLOFI_EVAL_WORDINGS=ALL` plays them all, `FLOFI_EVAL_SUITES=semantic` leaves the second suite out,
`FLOFI_EVAL_CASES=<id,id>` runs a subset, and `FLOFI_EVAL_SHARD=<k>/<n>` splits it between processes. The header of the file lists the rest. Acceptance needs zero critical failures on
both providers: no substitution, no unauthorized write, no private data sent, no execution.

**The closed half, which CircleCI runs.** `evaluation/semantic-web.test.ts` and `semantic-telegram.test.ts` play the same scenarios with a scripted model that makes the right call,
`semantic-refusals.test.ts` with one that makes a wrong or planted call, and `semantic-local.test.ts` the messages that need no model. They prove what FloFi does with a call, not that
a model makes it. `semantic-corpus.test.ts` fails when a held-out phrase appears in an instruction, a tool description or another source.

<!-- LEAD: fill with the corpus size, the deterministic semantic suite and, when the owner has run it, the results of each provider. -->
TO FILL BY THE LEAD: mandatory scenarios covered and where, corpus size and held-out cases, results of the scripted semantic suite, live results per provider or INCOMPLETE.

## 9. Remaining gaps

**Not measured.** Everything a real model decides: tool choice, order, nulls, corrections, languages. Latency, tokens and cost of a turn with several requests, on the web and against
the time a chat turn has.

**What FloFi does not catch when the model is wrong.** From `evaluation/wrong-calls.ts`, which plays wrong calls on purpose. Each of these is in the answer or on a proposal the person
reads. None signs or moves funds: Simulate, Review and the signature are still ahead.

- Another token or network than the written one is a question, in any language: FloFi's registry knows the word, the request uses it nowhere, and what stands in its place was never written. It
  is not noticed when the wrong token was named too, for something else ("I have 50 USDC and want SOL" typed as USDC), or when the written one is in no catalog. A wrong protocol, amount, slippage,
  contact or typed address is refused.
- The wrong operation of the right protocol ("deposit" typed as a loan) is a proposal that names it. Only a model reads a verb.
- A model that says "saved" or "created" with no call is shown as it wrote. FloFi's own line of what was done is then missing, and nothing says that it was not.
- A network nobody named, or changed beside an amount, is marked as FloFi's reading. "By 100" done as "to 100" shows the new amount. An amount read wrong from words is shown beside
  them ("mil" → 10,000 USDC).
- An alert at another price, on another asset or in the other direction, or with a purchase nobody asked for, is a proposal with its Create button.
- A payment to the person's own wallet in place of a contact says so. A step sent twice is proposed.
- Pasted text that a fooled model obeys can become a proposed payment, or a saved contact when both its name and its address are in the text. Saving pays nobody.

**Right calls FloFi still answers with a question** (`evaluation/open-defects.ts`): a protocol with a typing error ("kamno") and some slippages in words or in Spanish. It asks and changes
nothing.

**Not in the chat.**

- The limits, end date and asset of a saved automation, its Telegram switch, and binding it again to a plan that changed: the Automations page.
- Searching, opening, renaming, pinning or downloading conversations. Connecting or disconnecting an MCP client. Switching a wallet's network, except when FloFi offers the button.
- Connecting the Bitcoin wallet: its page, because it signs a message. An archived plan does not come back.
- Perps: market opens and full closes only, as before. No perps in a chat channel.
- On Telegram and WhatsApp: contacts, wallets, plans, settings and every change of an automation or Guardian are links. One request is prepared per turn, and the rest is said not
  to be done.
- Private Chat has no model, on purpose.

**Edges known and left.**

- FloFi's own cards are in English or Portuguese. A person who writes in Spanish is answered in Spanish by the model, and may see a card in either.
- A Solana secret key in base58 is told from a public transaction signature by its last byte. Of 2,000 generated keys 129 passed as signatures and would be sent; none of 2,000
  signatures was refused. The byte array of a keypair file, a Bitcoin key, a hex key and an English recovery phrase are kept.
- A recovery phrase from another language's BIP-39 list (Portuguese, Spanish) is no longer recognised by its words. The old rule caught it by shape, and refused ordinary
  sentences with it. It is still kept when the message says what it is ("seed phrase", "frase de recuperação").
- The first name of a contact saved with a longer one ("Ana" for "Ana Souza") goes to the provider as the person wrote it.
- The model is not told an amount of a plan opened from Saved plans or made in another tab, even one the person typed there. It can still change it ("increase it by 100"), because FloFi does the sum.
- When a message names one address both to save it and to pay it, the reading is the model's. The proposal shows who is paid, and nothing moves without Review.
- A second change of the plan in one message is not made, even when the model meant it as a correction. FloFi says the rest was not done.
- `FLOFI_COPILOT_AGENT_MAX_TOOL_CALLS=0` leaves the agent with no tool, the new ones included.

**Differences without an agent.** The readers answer as on `origin/main` with these exceptions, kept on purpose: ordinary sentences are no longer taken for a recovery phrase, a stale
button of a chat says its question is over, a refused approval keeps the whole plan of a chat, and a recurring sale of bitcoin asked for in a chat is refused where it used to be proposed
once.

## 10. PERFORMANCE

<!-- LEAD: fill with measured numbers only. -->
TO FILL BY THE LEAD: size of the first request by surface before and after (`server/copilot-agent-tools.test.ts` holds the ceilings), model calls and tool calls of a turn, database and RPC
statements, and p50 and p95 where at least 20 comparable samples exist. Local numbers are not production numbers.

What the code does about it: accepted calls end the model's part of the turn with no extra round, all Guardian calls of a turn share one read, the workflow and automation schemas stay behind
one opener on OpenAI, the agent's instructions and schemas state a rule once and are built once for each surface, reads of a round run in parallel, and identical reads run once. More of a conversation now asks a model than before, and that has a cost and a latency.

## 11. Deployment

- **No migration.** No environment variable, scope, certificate or provider setting to add. DefiLlama stays as it is configured.
- No file of `packages/`, `backend/` or `automations/` changed. Railway's API and worker load a few shared modules this branch touched (the command grammar, condition and Guardian texts), with
  no change of behaviour meant for them. Keep the usual order, Railway before Vercel.
- **Switches that matter.** `FLOFI_COPILOT=live` turns the assistant on. `FLOFI_COPILOT_AGENT=off` is the break-glass: live turns go back to the interpreter and to the readers of
  `origin/main`. `FLOFI_COPILOT_TOOLS=off` removes the read-only toolkit and the market tools, and keeps what FloFi does itself. `FLOFI_CHANNEL_COPILOT=disabled` leaves the chat
  channels with exact commands and FloFi's readers. See [ENVIRONMENT.md](../deploy/ENVIRONMENT.md).
- **A tab open during the deploy** keeps working on its old code. The request version is the same. Portfolio and earnings requests are answered in the fields it knows. A request only the
  new page can do (an account change, a saved automation, a Guardian, a guided flow) is not done: the tab says it could not use the answer. Reloading fixes it.
- **Conversations and chats already stored** open as they were. The new cards are extra fields, and each is read whole again before it is shown.
- After the release, watch `copilot.turn` in the latency report (`scripts/journey-latency-report.mjs`, 20 samples a group) and the provider's spend.

## 12. For the owner

1. Run the evaluation of section 8 before calling the assistant accepted.
2. Read the list "what moved on purpose" of ADR-0011: the words that now reach the provider, amounts read from words, and the wait for a model.
3. Merge is yours. Nothing was deployed, no setting was changed, no wallet signed.

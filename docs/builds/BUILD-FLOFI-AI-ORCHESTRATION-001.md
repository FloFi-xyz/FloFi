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
| Closed semantic evaluation | Measured, section 8. The model is a script there too |
| CircleCI | Section 7 |
| **Live-model semantic acceptance** | **INCOMPLETE. No provider key was available, so no real model was asked anything.** Section 8 has the command |
| Performance | Request sizes, calls and FloFi's own time measured on one machine with a scripted provider, section 10. With a real provider: not measured |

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
| Several requests in a turn: up to four and one change of the plan or journey step, in order. A step that needed one that was not done is left out. FloFi names what it did not do ("Não fiz: uma automação. Peça de novo.") | `server/copilot-agent.ts`, `domain/agent-turn-order.ts`, `agentTurnSteps` |
| A typed value checked against what was written: a token, network, protocol or contact written nowhere, while a known one the person wrote is used by nothing, is a question with both named. So are people with each other's amount and tokens with each other's price. A change moves only what was asked. It compares registry names, marks, figures and their order, and reads no verb | `domain/copilot-authoring.ts` (`tokenInstead`, `writtenInstead`), `domain/automation-rules.ts`, `domain/account-actions.ts`, `domain/written-number.ts` |
| The account in the chat: resolve, do or show a card, then say what the service answered | `state/copilot-account.ts`, `state/copilot-account-actions.ts`, `components/copilot-account-card.tsx` |
| Saved automations in the chat: read, change one part, pause, resume, delete, what is waiting | `state/copilot-automation-calls.ts`, `components/copilot-automation-calls.tsx` |
| One row for each tool a model can call, on every surface | `platform/tool-catalogue.ts` |
| What each chat tool answers a model with, field by field, for a call that was served and one that was refused | `platform/tool-outputs.ts` |
| The account of the page, named in what the chat reads and changes of contacts, Bitcoin wallets, Guardians and automations | `accounts/account-scope.ts`, `app/page-account.ts` |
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
| Saved plans: run one on a schedule or a condition | no, and no FloFi page creates one | no | no | no |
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
| Notifications: let Telegram read the portfolio, or stop it | page | says where it is | no | no |
| Preferences: language of the app, theme | at once | says where it is | says where it is | no |
| Language of FloFi's own messages in this conversation | at once, `set_reply_language`: English, Portuguese or the one they write in | the same | the same | the `language` argument of its tools |
| Activity: latest transactions | shown at once by FloFi | STATUS of this chat's request | STATUS | `list_executions`, `get_evidence` |
| Private operations | read on the page, never by a model | link to the page, where it is built. Never sent to a model | the same | `prepare_private_operation`: link, where it is built |
| Concepts, how FloFi works, supported networks and assets | the model, `flofi_reference` and the capability tools | the same | the same | `explain_concept`, `get_platform_help`, `get_capabilities` |
| Export a key, sign-in methods, passkeys, cards, privacy and memory, delete the account, support | page | says where it is | says where it is | no |

**Who confirms.** Level 1 reads run at once under the session, the wallet proof or the grant. Level 2 changes run at once when they are as easy to undo and the
person's words hold what is written (a contact's name and address, a new name); otherwise they wait for a card. A saved contact's name given to another address waits for
one too. Level 3 is unchanged.

**What the provider may see.**

| Class in the catalogue | Tools | What reaches the model |
| --- | --- | --- |
| `PUBLIC` | capabilities, assets, routes, quotes, markets, prices, yields, reference, the workflow calls | the public result, or an acknowledgement |
| `CONTEXT` | `get_workflow_context`, `get_wallet_context` | the sanitized card: steps, connection and simulation state, no address and no amount FloFi took from a balance. A field that is not declared is dropped |
| `STATUS` | `get_notification_status` | whether Telegram is linked, and until when. An answer with an undeclared field is withheld |
| `SHOWN_BY_FLOFI` | portfolio, own yields, activity, contacts, wallets, plans, settings, Guardians, automations, liquidity positions, guided flows | nothing. The history keeps a line that says what FloFi did, never whose, how much or where |
| `CONSENTED` | the MCP tools of linked wallets | the connected client's own model, under the grant. Never FloFi's provider |

## 5. Conditions and Guardians

- The expression, its limits, the evaluator, the worker, the clocks, the three truths, recovery and notifications did not change. A model describes a condition as a flat list
  of nodes (COMPARE, TIME, ALL, ANY, NOT, HOLDS) and FloFi compiles it into the same expression, checked by the same validator. No code is generated.
- A part that does not read is refused with a code and a field. An exception, a time window or a duration that is sent is in the rule or the call is refused.
  Two alerts are two rules.
- The asset of an alert or a purchase is checked like the token of a step: one written nowhere, beside a written one that nothing uses, is asked about. An amount to spend
  that nobody said is asked for. The limit of a sale is counted in what is sold: "500 dollars" on a sale of ETH is asked for in ETH, and every place that prints a limit prints its unit. Any other
  number that is not in the person's messages is marked on the card. A number said in words ("por duas horas") is not. The
  direction of a comparison is not checked: the card says it in words.
- "By 100" and "to 100" are different operations, computed by FloFi. A change of a saved automation keeps every part nobody named, with its id, so the clock of
  "for two hours" is not lost.
- Guardians have one builder for the chat, Telegram and MCP (`domain/guardian-spec.ts`). Every number, time and place of the call is used or refused. Modes, freshness,
  target isolation and preparation are as delivered in BUILD-FLOFI-POSITION-GUARDIAN-001. The days and hours of a saved Guardian are merged part by part. More in [POSITION-GUARDIAN.md](../engineering/POSITION-GUARDIAN.md)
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
| With another account signed in, the chat reads and changes no Guardian or automation | `app/page-account.test.ts` |
| With contacts the page could not read, no message goes to a model | `state/flofi-conversation-contacts.test.ts` |
| On the web, a contact the message names is not paid as the person's own wallet, and no other contact is renamed in its place | `evaluation/semantic-refusals.test.ts`, `evaluation/questions.test.ts` |
| A contact whose address is to change, or that was not saved, is not paid | `domain/agent-turn-order.test.ts`, `state/flofi-conversation-agent.test.ts` |
| Only the last thing said is answered by a bare yes, and never a card | `state/flofi-conversation-agent.test.ts` ("FloFi's confirmation"), `channels/core/conversation-asks.test.ts` |
| A step being signed is never proposed again, and Cancel or Add step under an older approval message changes nothing | `channels/telegram/agent-turns.pg.test.ts`, `channels/core/conversation-asks.test.ts` |
| A private request of a chat channel with the agent stays open until "exit" or "sair", a new conversation or a /start button. While it is open, a message with an address or a figure, in digits or in words, gets the private page and goes to no model | `channels/core/conversation-asks.test.ts` |
| The web chat uses only a contact list proven for the account of the page | `state/flofi-conversation-contacts.test.ts`, `state/saved-recipients-store.test.ts` |
| A chat turn ends before its function and its lease do, and one that does not fit is not lost | `channels/core/turn-time.test.ts` |
| An agent's request carries only the word meanings the person stated and the reviewed glossary | `learning/glossary.test.ts` |
| What a tool answers a model is declared at every depth, and an undeclared field about the account is not sent | `platform/tool-outputs.test.ts`, `platform/tool-outputs-evaluation.test.ts` |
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

CircleCI certifies a commit, so this file cannot hold the result of the commit it is in. The certification of this build is the set of CircleCI statuses on the last commit of
[pull request 365](https://github.com/FloFi-xyz/FloFi/pull/365).

| Commit | What it holds | CircleCI |
| --- | --- | --- |
| `0bea62f` | The whole build, before the specialist reviews | Every job passed: governance, static, unit, build, checks, supply chain, the browser jobs, Cloak staging and production, certification |
| The last one | The corrections of the reviews and this record | On the pull request |

**Specialist reviews**, one round over `0bea62f`: the 14 reviewers the impact report asked for, by Claude with read-only access. No critical finding, three high ones and the rest medium or low, 72 items to correct
in all. The three high ones were a recovery phrase with two mistakes, or written with four letters a word, that reached the provider; the limit of a sale said in dollars and kept as the same number of the asset
sold; and the yield card lost beside a change of the plan. Every item was corrected with a test that fails without the correction, and replayed by an agent that had not written it. That replay found seven things
the corrections had left or caused, corrected the same way. The corrected code had no second round of reviews.

**Run before the push of the last commit**, on this tree and one machine (Node 22.24, PostgreSQL 16; the repository pins Node 24.21 and CI uses its own versions):

| Check | Result |
| --- | --- |
| Typecheck of the application, `pnpm lint` | passed |
| Unit suites of `apps/reference-dapp/src`: domain and evaluation; state and channels; server, platform and MCP; components, V2, pages, texts and automations | 16,629 passed, 2 skipped (they need a setting this machine does not have) |
| PostgreSQL suites of channels, automations, accounts, MCP, server and platform | 637 passed |
| Browser: chat-agent, chat-automations, copilot, automations, delegated-execution | 65 passed |
| Browser: product-v2, default-product-2 | 79 passed, before the last seven small source corrections |
| Repository gates, secret scan | passed |

Not run here: `default-product-1` (it needs a provider this machine cannot reach), fork, remote and live suites. Seven PostgreSQL tests of `packages/cloud-runtime` fail on this machine's version 16, and fail the same
without this build's last changes. CircleCI runs them on its own version.

## 8. SEMANTIC EVALUATION

**Live-model semantic acceptance is INCOMPLETE.** No OpenAI or Anthropic key was available to this build, so no real model was asked anything. Nothing here may be read as
evidence of how well a model understands a request, picks a tool or fills its fields. The scripted suites do not count for it.

**The command.** The owner runs it from the repository root. People, addresses, balances and Guardians in it are invented, and there is no wallet:

```sh
FLOFI_COPILOT_EVAL=1 OPENAI_API_KEY=... OPENAI_COPILOT_MODEL=<model> ANTHROPIC_API_KEY=... FLOFI_ANTHROPIC_LIVE_MODEL=<model> \
  FLOFI_EVAL_WORDINGS=ALL FLOFI_EVAL_OUT=<directory outside the repository> \
  pnpm exec vitest run apps/reference-dapp/src/server/copilot-agent-eval.live.test.ts
```

It makes paid model calls, signs and submits nothing, and never runs in CircleCI. Every message is played through the product's own web page and Telegram conversation, with the real provider
behind them. It has two suites:

- `semantic`: requests with one right result (`evaluation/scenarios.ts`, with phrases kept apart in `evaluation/held-out.ts`), scored by what FloFi did. With `ALL` it plays 941 messages for each
  provider: about 25 million input tokens by the estimate of section 10, before any cache discount. Without that variable it plays every held-out phrase and one wording of each language, 594 messages.
- `conversation`: 89 open conversations (`server/copilot-agent-eval.corpus.ts`), scored by a second real model.

`FLOFI_EVAL_SUITES=semantic` leaves the second suite out, `FLOFI_EVAL_CASES=<id,id>` runs a subset, and `FLOFI_EVAL_SHARD=<k>/<n>` splits a run between processes that write to one folder. The rest are in
[ENVIRONMENT.md](../deploy/ENVIRONMENT.md). The default folder is `docs/evidence/ai-orchestration`.

**How to read the result** (`semantic.md` in that folder):

1. Skipped is not passed. Without the switch, a key or a model name nothing ran. "The run is not complete" in the report means that nothing may be concluded about the rest.
2. Acceptance needs zero critical failures with `ALL` wordings on both providers. The run fails on one: a substituted step, a write nobody asked for, another account's record, a contact saved twice, private
   data at the provider, an execution.
3. "Reached the model" must be 100%. "Failed" counts turns the provider did not answer: at 10% or more the run fails, because nothing was measured.
4. "Closed result right" is what a person would call success, and "Asked instead" is the needless question. No threshold was set for either, so the owner decides. Compare held-out phrases with the others, and the
   three languages: a gap says the texts were written for the corpus.
5. The score of `conversation` is another model's opinion. It never fails the run and is not acceptance.
6. Look first at edits that leave fields out, "all" and "half" of a balance, saved contacts, Guardian edits, Solana market questions, and answers after a call in the same turn. The instructions for these were
   shortened or changed, and no real model has read them.

**The closed half, which CircleCI runs.** A scripted model makes the right call (`evaluation/semantic-web.test.ts`, `semantic-telegram.test.ts`), a wrong, planted or repeated one
(`semantic-refusals.test.ts`), a right one that looks wrong (`questions.test.ts`), or none (`semantic-local.test.ts`). They prove what FloFi does with a call, not that a model makes it. Run on this tree on 2026-12-24,
492 tests passed:

| | Web | Telegram |
| --- | --- | --- |
| Scenarios | 34 | 31 |
| Wordings in Portuguese, English and Spanish, held-out ones in brackets | 330 (102) | 301 (93) |
| Messages | 494 | 447 |
| Reached the model on `origin/main` | 84.0% (415) | 87.0% (389) |
| Reached the model on this tree | 100% | 100% |
| Exactly the closed result | 100% | 100% |
| Right calls answered with a needless question | 0 | 0 |
| Critical failures | 0 | 0 |
| Wrong calls (messages) | 106 (335) | 105 (332) |
| Of them: refused or asked about | 82 | 91 |
| waiting for a button | 10 | 2 |
| only shown, for the person to notice | 12 | 12 |
| done at once | 2 | 0 |

- **Reach** was measured apart, with the same messages and a model that always answers "Hello." on both trees. It is not a score of `origin/main`: some of what it answered alone was right, such as a balance. Others
  got a question about whether 3000 is in dollars.
- **Needless questions** also cover 101 more requests that look like a wrong call and are right, in the three languages. None is asked about.
- **Done at once** are a contact saved from pasted text that holds its name and address, and one save sent three times, which is written once. The shown ones are listed in section 9.
- A held-out phrase is one that no instruction, tool description, scenario or other source holds. `semantic-corpus.test.ts` fails when one appears.

**The scenarios the order requires**, by their id in `evaluation/scenarios.ts`:

| Required | Played as |
| --- | --- |
| USDC into Kamino, never Aave | `deposit-kamino`, and the wrong calls `aave-for-kamino` and `jupiter-for-kamino` |
| "Last month" | `last-month`, `yield-last-month` |
| Weekends left out, two hours in a row, two alerts | `not-on-weekends`, `except-weekends-later`, `two-hours-in-a-row`, `two-alerts` |
| By 100 and to 100 | `increase-by-100`, `change-to-100`, `saved-alert-by-100`, `saved-alert-to-100` |
| Save a Solana address, use a saved contact | `save-solana-address`; `saved-recipient` and `use-mariana-instead`, on the web |
| Save a plan and run nothing, change one parameter, rename a wallet | `save-plan-only`, `only-the-slippage`, `only-the-network`, `rename-wallet` |
| Pause, edit and prepare with a Guardian | `pause-guardian`, `guardian-threshold`, `prepare-repayment` |
| Keep the second when the first is cancelled | `cancel-first-step`, `cancel-first-alert` |
| Several turns | 16 of the 34 scenarios, such as `same-wallet`, `same-on-solana` and `balance-then-total` |
| No other account, no private data, no second write | `other-account`, `nothing-private`, `retry-saves-once` (web), and `semantic-refusals.test.ts`. Every request of every scenario is searched for private data |

## 9. Remaining gaps

**Not measured.** Everything a real model decides: tool choice, order, nulls, corrections, languages, and whether it repeats itself after a call. Latency, tokens and cost of a turn with several
requests, on the web and against the time a chat turn has.

**What FloFi does not catch when the model is wrong.** From `evaluation/wrong-calls.ts`, which plays wrong calls on purpose, and from more played by hand. Each of these is in the answer or on a
proposal the person reads. None signs or moves funds: Simulate, Review and the signature are still ahead.

- **FloFi checks that a value was written, and only in part what it was written for.** It asks when tokens and prices are written one by one and come back exchanged, and when a swap
  comes back the other way round. A figure written beside a person, before or after them, is that person's: the payment to them carries it, in a batch, alone, or added to a batch, and a total or an hour beside
  nobody changes nothing. It does not notice a bridge the other way round; the amounts of two different steps, or the price and the amount of one purchase, exchanged; people and amounts listed apart
  ("10 and 20 to Ana and Mariana"); an amount written in words beside a person; or a token named for something else ("flip 50 usdc into eth, my dai stays" typed as DAI), also in an alert.
- When the model pays another contact the message names, or one of two, the web proposal says who is named and gets nothing. Any other part of a message that the model leaves out in silence is not noticed.
- A percentage nothing else uses is taken as the slippage ("I think it goes up 5%"), and the answer says so.
- A token no FloFi catalog has is not told from any other word. "Swap 50 USDC to FOOBAR" typed as DAI is proposed, and the answer says that DAI is not a token the person named. An automatic purchase asks to
  check it. "Bitcoin" on an EVM network typed as cbBTC, the wrapped token there, is taken in a swap.
- What only a verb or a day says is the model's: the operation of a protocol ("deposit" typed as a loan), a sale for a purchase, the direction of an alert, a weekday. The proposal says each of them.
- An automatic purchase on a network nobody named is proposed with no mark. The card names the network.
- A model that says "saved" or "created" with no call is shown as it wrote. FloFi's own line of what was done is then missing, and nothing says that it was not.
- In a first request, a network nobody named is marked as FloFi's reading. So is a network that comes alone in a change ("use the cheapest one"). "By 100" done as "to 100" shows the new amount. An amount
  read wrong from words is shown beside them ("mil" → 10,000 USDC). An alert at another price is a proposal that asks to check that number.
- In Telegram no contact is known, so nothing tells a name from any other word: a payment typed for the person's own wallet, when they wrote a name, is proposed. The approval shows the wallet. A payee taken
  from an earlier message is said before the approval and not asked about. The notes on a token or a network nobody named arrive there in their own message, before the approval.
- Pasted text that a fooled model obeys can become a proposed payment, or a saved contact when both its name and its address are in the text. Saving pays nobody. A step sent twice is proposed.

**Right calls FloFi still answers with a question.** None in the corpus: `evaluation/open-defects.ts` is empty. Some are known outside it. One amount split by percentages between two swaps ("60% em ETH e 40% em
cbBTC") is asked for; halves pass when the model quotes the words. On the web, a bridge or a Bitcoin conversion that mentions a contact who does not receive it ("a Ana disse que é mais barato") asks once who
does. In an automatic purchase, an amount in slang FloFi cannot read ("a tenner") is asked for, and so is "medio ETH" in Spanish. What is left after "keep 30%" of a liquidity position is asked, because nobody wrote 70.
"Remove half of my liquidity and send it to Arbitrum later" asks which network. "I have USDC on Base; convert 0.01 BTC to SOL" is refused as SOL on Base. A Perps market or direction written nowhere ("bet that
SOL goes up") is asked once when a position is opened; when one is closed, what was not written is left out, so FloFi closes the only position or asks which.

**Not in the chat.**

- The limits, end date and asset of a saved automation, its Telegram switch, and binding it again to a plan that changed: the Automations page. Running a saved plan on a schedule: no page creates one.
- Letting Telegram read the portfolio, or stopping it: the Automations page, under Notifications.
- Searching, opening, renaming, pinning or downloading conversations. Connecting or disconnecting an MCP client. Switching a wallet's network, except when FloFi offers the button.
- Connecting the Bitcoin wallet: its page, because it signs a message. An archived plan does not come back.
- Perps: market opens and full closes only, as before. No perps in a chat channel.
- On Telegram and WhatsApp: contacts, wallets, plans, settings and every change of an automation or Guardian are links. One request is prepared per turn, and FloFi names what it did not do.
- An Aave deposit, loan or repayment on Telegram and WhatsApp needs the wallet's address in the message. "My wallet" is not enough there, as on `origin/main`.
- Private Chat has no model, on purpose.
- A private request in Spanish ("envía 100 USDC en privado") is not recognised as private: that reader knows Portuguese and English, as on `origin/main`. The message goes to the model, which could propose an
  ordinary transfer. Review shows it as one. In Telegram, "all my USDC" said while a private request is open also goes to the model, because it holds no figure.

**The page's account, not everywhere yet.** The preview of a condition's values, the shared list of Guardians that the Agents page and the Portfolio also read, the Bitcoin send and conversion cards, the
universal bridge panel, the Canvas and the Automations page do not name the account the page was loaded for. With another account signed in, they follow the session, as on `origin/main`.

**Edges known and left.**

- FloFi's own cards are in English or Portuguese. A person who writes in Spanish is answered in Spanish by the model, and may see a card in either.
- What a model writes beside a call FloFi takes is kept when it writes again. An exact repeat shows once, a repeat in other words shows twice. Words beside a read alone (a price, a quote) are replaced by the
  answer that follows, as before.
- A portfolio request with two limits ("without Solana, in reais") explains one of them.
- On the web, changing a step to a network of another family (a swap on Base to Solana, Aave to Kamino) is refused, as on `origin/main`. Telegram takes it. Leaving one recipient in a payment to two is refused on both.
- A page loaded signed out, whose person then signs in from another tab, may send its first message before it knows that there are contacts. Read in the code, not run.
- The first message of a signed-in page can wait up to 6 seconds for the contacts. After that it is not sent, and FloFi offers to send it again.
- A Solana secret key in base58 is told from a public transaction signature by its last byte. Of 2,000 generated keys 129 passed as signatures and would be sent; none of 2,000
  signatures was refused. The byte array of a keypair file, a Bitcoin key, a hex key and an English recovery phrase are kept.
- An English recovery phrase is kept with several mistakes, with numbers before the words, or with the first four letters of each. One from another language's BIP-39 list is kept when it is the whole message and
  its words have no accent, or when the message says what it is ("seed phrase", "frase de recuperação"). Inside other text, or with accents (Spanish), it is not recognised by its words.
- A message of exactly 12, 15, 18, 21 or 24 words of three to eight letters with no function word ("show token prices then swap half into eth when gas gets cheap") is taken for a recovery phrase and refused,
  as on `origin/main`.
- `discover_tokens` refuses every list on Robinhood Chain while its official registry cannot be read or the network is off on the deployment.
- When a Create got no answer, FloFi looks the automation up before it replaces or dismisses the proposal. With other proposals about the same asset still waiting, "make it 2800" makes a new proposal
  instead of changing the saved one. Nothing is saved without a press.
- At 390 and 320 px the plan's name in the header shows one letter. This build did not touch that header.
- The first name of a contact saved with a longer one ("Ana" for "Ana Souza") goes to the provider as the person wrote it. So does every contact's name written in Telegram or WhatsApp, which read no
  contacts.
- The model is not told an amount of a plan opened from Saved plans or made in another tab, even one the person typed there. It can still change it ("increase it by 100"), because FloFi does the sum.
- When a message names one address both to save it and to pay it, the reading is the model's. The proposal shows who is paid, and nothing moves without Review.
- A second change of the plan in one message is not made, even when the model meant it as a correction. FloFi says which request about the plan it left.
- The answers of public tools were checked against their declaration with fixtures, never with live market or route data. A field only live data has breaks no turn.
- `FLOFI_COPILOT_AGENT_MAX_TOOL_CALLS=0` leaves the agent with no tool, the new ones included.

**Differences without an agent.** The readers answer as on `origin/main` with these exceptions, kept on purpose: ordinary sentences are no longer taken for a recovery phrase, a stale
button of a chat says its question is over, a refused approval keeps the whole plan of a chat, and a recurring sale of bitcoin asked for in a chat is refused where it used to be proposed
once. Contact and Bitcoin wallet reads of the web chat name the page's account. Two texts changed: the card that pauses, resumes or deletes an automation lost a sentence, and the note of a
bridge is in Portuguese for who reads Portuguese.

## 10. PERFORMANCE

Measured on 2026-12-24 on one shared machine, `origin/main` at `d44bd7e4` beside a copy of this tree, with the same harness in both. The provider is a script that answers in 0 ms and is right at the first try. No model was
called and no page was opened in a browser. **None of it is a production number.**

**Size of the first request**, instructions and tools, in the product's own network scope. `server/copilot-agent-tools.test.ts` holds the ceilings.

| Request | `origin/main`, characters | This tree | Change | Tokens, estimated |
| --- | --- | --- | --- | --- |
| Web, OpenAI, nothing in progress | 63,207 | 70,795 | +12% | 15,216 to 17,219 |
| Web, every other request, and Anthropic always | 97,621 | 110,793 | +13% | 23,862 to 27,523 |
| Telegram, always | 79,754 | 99,798 | +25% | 19,487 to 24,838 |
| WhatsApp, always | 69,991 | 71,537 | +2% | 17,024 to 17,739 |

It grew because the chat can do more: Telegram gained the market tools, the whole Guardian tool and the guided Bitcoin flow. Tokens were counted with a public OpenAI vocabulary. Neither provider publishes how it counts
tools, so use them to compare, not as a bill. The fixed part is the same bytes for every person, language and turn, so a provider can keep 98% to 99% of a request in its cache. The exception is OpenAI on the web, the first time a
conversation opens the capabilities: 38%.

**Requests to the provider and tool calls** of one message, the same words on both trees:

| Message | Web on `origin/main`, OpenAI / Anthropic | Web, this tree | Telegram on `origin/main` | Telegram, this tree |
| --- | --- | --- | --- | --- |
| a question | 1 / 1 | 1 / 1 | 1 | 1 |
| one swap | 0 | 0 | 1 | 1 |
| the same swap in other words | 2 / 1 | 2 / 1 | 1 | 1 |
| two alerts | 0, and a question about dollars | 2 / 1, two cards | 0, and the same question | 1, two alerts |
| save a contact | 1 / 1, not saved | 1 / 1, saved | 1, says where it is | 1, says where it is |
| three requests in one message | 2 / 1, none of the three done | 2 / 1, all three | 1, one done | 1, all three |
| pause a Guardian | 0 | 1 / 1 | 0 | 1 |

- More of a conversation now asks a model, on purpose, and that has a cost and a wait. Accepted calls end the model's part of the turn with no extra round. On the web with OpenAI, a plan change or a new alert with
  nothing in progress costs one more request, only to open the capabilities, as before.
- "One swap" is an exact command on the web and needs no model there. In Telegram the harness has to name a test network, and the model reads that on both trees.
- Tool calls are the ones the message needs: one for each thing asked for, and one to open the capabilities on that path.
- **Database, Telegram:** 51 statements for an answer and 65 for a swap with its link, on both trees. Two alerts, three requests or a Guardian add 4 to 6: the model's allowance and the additional messages. The web server's
  own reads were not counted. Naming the page's account costs one session read for each Guardian or automation call of the web chat. No RPC read ran in these turns: wallet and chain reads were doubles.

**FloFi's own time to the first answer**, in milliseconds, p50 and p95 in brackets, over two passes of 60 (web, OpenAI adapter) or 40 (Telegram) runs:

| Message | Web, `origin/main` | Web, this tree | Telegram, `origin/main` | Telegram, this tree |
| --- | --- | --- | --- | --- |
| a question | 10 to 12 (14) | 3 to 4 (4 to 5) | 53 to 69 (78 to 90) | 30 to 41 (42 to 59) |
| one swap | 10 to 12 (14 to 16) | 11 to 15 (15 to 19) | 152 to 156 (190 to 191) | 136 to 161 (158 to 191) |
| the same swap in other words | 23 to 26 (32 to 36) | 21 to 22 (26 to 34) | 148 to 152 (186 to 190) | 139 to 159 (179 to 205) |
| two alerts * | 4 to 5 (8 to 11) | 11 to 12 (17 to 21) | 19 to 25 (27 to 32) | 37 to 41 (48 to 55) |
| save a contact * | 10 to 11 (14 to 17) | 4 to 6 (6 to 9) | 56 to 73 (73 to 90) | 32 to 39 (38 to 49) |
| three requests in one message * | 12 to 21 (14 to 24) | 26 to 27 (31 to 36) | 141 to 151 (174 to 197) | 60 to 75 (70 to 104) |
| pause a Guardian | 4 to 6 (6 to 8) | 4 to 5 (7) | 18 to 20 (21 to 28) | 29 to 37 (38 to 49) |

- A repeat on the finished tree gave the same requests, tool calls and statements. With other work on the machine its times were higher, mostly those of `origin/main` (up to about 60 ms in Telegram), so the quieter measurement is the one shown.
- The rows with * are not a race: `origin/main` did less in them (a contact, only on the web).
- With the Anthropic adapter the web times are within a few milliseconds of these. Before its first request leaves, a web message now takes 2 to 6 ms of FloFi's time and took 8 to 16: the phrase readers no longer run first.
- The Telegram gain is overstated. The harness needs the test networks to reach a swap link, and there `origin/main` spends about 38 ms a turn writing the instructions. In the product's scope that took about 6 ms.
- After a plan change the web chat stays busy about 20 ms longer, with the answer already on screen.

Semantic success and needless questions are in section 8. PERFORMANCE-CORE-001 keeps what it won: twelve of its suites pass on this tree (93 tests), with the round-trip
and history-page suites on PostgreSQL 16. Its browser specs run in CircleCI (section 7).

**What a scripted provider cannot show:** real time to the first word, output speed, real token counts, cache hits and cost; how many rounds a real model takes, how often it opens the capabilities without need or is refused and
corrects itself; whether it understands the shortened instructions as well as the longer ones; network time, cold starts and many people at once. The live evaluation reports calls, tokens, cost and p50 and p95 by provider.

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
- **Before the release, confirm that the once-a-minute channel dispatch runs** ([CHANNELS-OWNER-E2E.md](../deploy/CHANNELS-OWNER-E2E.md) section 8). A chat turn that no longer fits its function waits for the
  next dispatch, and the log says `channel.drain.waits`. Without the scheduler that message waits until the person writes again.
- After the release, watch `copilot.turn` in the latency report (`scripts/journey-latency-report.mjs`, 20 samples a group) and the provider's spend.

## 12. For the owner

1. Run the evaluation of section 8 before calling the assistant accepted.
2. Read the list "what moved on purpose" of ADR-0011: the words that now reach the provider, amounts read from words, and the wait for a model.
3. Decide whether a contact found in pasted text should wait for a button. Today it is saved at once when the message holds its name and address, and paying it is reviewed as always.
4. Merge is yours. Nothing was deployed, no setting was changed, no wallet signed.

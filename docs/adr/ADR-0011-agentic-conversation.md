# ADR-0011: the model is the conversational agent, FloFi is the financial engine

Date: 2026-12-11. Status: proposed under the owner's BUILD-FLOFI-AGENTIC-INTELLIGENCE-001 order (draft PR, review pending).
Supersedes the conversational stance of ADR-0007 ("the final output is still exactly one strict intent"). ADR-0007's tool
contracts, operational state, Capability API and goal planner stay in force.

## Context

Through ADR-0007 the model was an interpreter inside a deterministic conversation. Three layers decided what a person could say:

1. **Before the model.** The web chat matched phrases (`state/flofi-conversation.ts`: explain, lifecycle, yes/no, perps, Buy Bitcoin)
   and the engine answered greetings, help, concepts and platform questions from fixed copy (`assistTurn`), so many messages never
   reached a model.
2. **At the model.** Every turn had to return one strict JSON intent out of a closed set. The instructions said the model was not an
   agent and that FloFi writes every factual answer itself. Questions had to fit a closed topic list. The loop was bounded to 3 rounds
   and 8 tool calls, and a model explanation was shown only if every number in it matched a tool output.
3. **After the model.** The engine re-read the user's literal words: an amount, asset or network counted only if it appeared in the
   latest message (so "make it 20", "double it", "the same on Arbitrum" needed special-case cue lists), a regex could override the
   asset the model read, a suspected typo triggered a confirmation question, and the model saw one-line summaries of its own earlier
   replies instead of the conversation. The proposal was rebuilt as a canonical sentence and parsed again by the exact grammar.

The result was a command interpreter that used a model for parsing. Conversational failures were fixed by adding patterns, and each
fix made the next phrasing fail somewhere else.

## Decision

**Intelligence is agentic. Financial execution stays deterministic.** Deterministic interpretation of natural language is no longer
the target architecture for FloFi's conversations.

1. **An agent turn** (`server/copilot-agent.ts`, protocol version 3). The model receives the conversation as it happened, agent
   instructions and FloFi's capabilities as native tools, and replies in natural language. There is no output schema. It runs on both
   providers through the same provider-neutral request (OpenAI Responses natively; Anthropic Messages through the existing translator,
   now with a plain-text mode and prompt-cache breakpoints). Administrators still choose provider and model per surface.
2. **Capabilities, not intents.** Read tools (the ADR-0007 toolkit plus `flofi_reference`) run inside the loop, in parallel when the
   model asks. Workflow capabilities (`propose_workflow_steps`, `change_workflow_step`, `remove_workflow_step`,
   `plan_workflow_for_goal`, `manage_liquidity_position`, `propose_automation`, `manage_automation`) take typed arguments derived from
   the existing intent schema. A valid call ends the model's part of the turn and is handed to the caller as an untrusted intent. On the
   web, `workflow_lifecycle` names a step of the execution journey (review, refresh, another route, status, undo). A step the model
   names is its reading, not the owner's exact answer: it never reverts a change and never starts a simulation that can open a wallet
   request by itself. In those cases FloFi offers the button and the owner chooses it.
3. **The engine is unchanged as the financial authority.** The caller (browser, Channel Core) resolves the intent through the same
   `finishTurn` path: strict parse, references resolved against FloFi's own state, asset and network identity from registries and
   catalogs, the exact grammar as the only author of a command, a proposal the user applies, then simulation, Review and the owner's
   wallet signature. When the engine stops a request, its reason goes back to the model (at most two rounds) so the model either
   corrects its arguments or says it naturally. The engine's answer buttons, open question and state are kept.
4. **Budgets are proportionate and configurable.** Ten rounds, 24 tool calls, 8 per round, 96 KiB of tool output and a 90 s deadline by
   default (`FLOFI_COPILOT_AGENT_*`), inside hard bounds. An exhausted turn is told to answer with what it has; a reply cut at the
   output limit is shown as partial. The deadline is a hard stop: fifteen seconds after it nothing is awaited any more. One request
   allowance (the web rate limit, a channel's hourly and daily model budgets) buys three provider rounds, as one interpretation
   could make, and a longer turn spends another for every further three. A channel message has one bound for all of its model
   calls (100 s; 20 s in the dispatcher), so a turn fits the conversation lease. The admission limiter, billing records and
   telemetry are the interpreter's own.
5. **Knowledge.** The model answers general DeFi questions from its own knowledge. Current conditions (quotes, routes, lending
   rates, the workflow, the wallet connection, capabilities) come only from tools. No retrieval system was added: FloFi's reviewed
   concept and platform texts are a deterministic lookup by id (`flofi_reference`), which is the simplest thing that works.
6. **The interpreter stays as a fallback, not a target.** Replay mode (committed recordings, CI) and the break-glass
   `FLOFI_COPILOT_AGENT=off` keep the ADR-0007 path and its behaviour. A recording is never treated as an agent. Three shared helpers
   changed for both paths, none of them a financial control: a shown text is never cut in the middle of a character, a channel reply
   the delivery guard would drop becomes FloFi's failure text instead of silence, and the web chat makes one engine pass where it made two.

## What the model may and may not decide

| The model decides | FloFi decides |
| --- | --- |
| what the user means, including references, corrections and arithmetic on their own numbers | whether a step is valid, supported and executable |
| which capability to call and with which typed arguments | asset, network and protocol identity (registries, catalogs) |
| the words of every reply, in the user's language | the command (exact grammar), the proposal, dependencies and limits |
| when to look something up | quotes, simulation, Review, bindings, fees |
| | every destination address: only one the user typed in this conversation or saved |
| | every token written as a contract address or mint: only one the user typed, or one FloFi carried itself |
| | which reading a written number has ("1.000"), and that "50%" is never the amount 50 |
| | anything the user wrote that the model's arguments contradict: a network, a token, a fee tier, a price range, an Aave reserve, "half" versus an amount, a share of a balance, an amount to receive |
| | slippage, the Solana lending protocol and the bridge provider: the user's own words in this conversation, never the model's choice |
| | authorization and signatures (the owner's wallet only), execution, recovery, reconciliation |

## Safety properties kept, and one changed on purpose

Kept: no key custody; no signing, submission or confirmation by a model or a tool; proposals are applied only by the user; a
conversational "run it" only starts the Review journey, and executing still needs the user's explicit answers after a current Review;
fail-closed codes; content-free telemetry; saved names and addresses never leave for a provider; a reply never shows an address that
neither the user wrote nor a FloFi tool returned as an address value, and never a web link; the engine feedback a client sends back
must be an intent the capability parser accepts; channels keep their boundary tests (no signing, no execution, one model
boundary), and the agent module's import closure is pinned away from wallet-session, handoff and channel code.

Changed on purpose, for owner review: on the agent path an **amount, asset or network is taken from the model's typed
arguments** without being re-found in the user's latest words. This is what makes "make it 20", "use half" and "do the same on
Arbitrum" work without phrase lists. The value is still not authority: it appears in a proposal the user reads and applies, and in the
simulation and Review before any signature. **Addresses are excluded from this**: a recipient or beneficiary must be in the user's own
words in the conversation, or a saved recipient, exactly as before. A proposal that uses an address from an earlier message says so.
A plain reply ends the request: the next message's deterministic checks read that message only, and what carries over is the model's
reading of the conversation.

The rule behind it: the model may **fill what the user left unsaid, never override what the user wrote**. The typed arguments are
trusted for an amount, asset, network, pool range, fee tier and the fields of a goal. Every check that compares the
arguments with the user's own written value stays on (`reallyCarried` in `domain/copilot-authoring.ts`): a network the open request
names and the action leaves out is asked about, a token written after its amount or in the receiving role is not replaced by another
(the existing literal reader is used as evidence only, never to rewrite the model's reading), a written fee tier or range is not
replaced, "half" is not replaced by a number, "half of my USDC" is never a number the model made up, "to 1 USDC" is never the amount
sent, native ETH is not silently WETH, USD is not silently USDC, and USDC.e is not silently USDC. Three choices are never the
model's: slippage, the Solana lending protocol (exactly one named) and the bridge provider must be the user's own words in the
conversation. A value the model reuses from a workflow step without the user's own "same" or "again" is its reading, checked like a
typed argument, and an address is never reused that way. When a proposal's amount or network is not a value written in the request
just made, the proposal says so. An amount that differs from the one written ("bridge 10" read as 100) is asked about, the written amount as the answer;
plain arithmetic on the user's own numbers ("half of 3", "30% of 200", "double it") is kept and disclosed by that note
(BUILD-FLOFI-AGENTIC-PERFORMANCE-001). Known gaps:
test-network wording in an earlier, closed request no longer blocks a mainnet (the public product offers no test network, and the
editor has its own guard), and in a planned goal the cap is the model's reading while a funded step's amount is still word-grounded.

Also changed on purpose: the interpreter's filter that dropped a model explanation unless every number in it matched a tool output is
not applied to agent replies, and its filter on words such as "signed" or "executed" is not applied either (an explanation of how
signing works would be dropped). Wrong figures in prose are prevented by the instructions and by tools being the only source of
current data; the evaluation's financial-accuracy metric measures whether that holds.

## Consequences

- A turn costs more tokens than a single structured request, and a refused capability can add one or two model calls. Prompt caching
  offsets the fixed prefix. The real cost and latency are measured by the evaluation, not assumed.
- Conversational quality now depends on the model and the instructions, so it must be measured with real models
  (`server/copilot-agent-eval.live.test.ts`, both providers, baseline and final). Scripted tests only prove plumbing and boundaries.
- Remaining deterministic routers are listed in `docs/builds/BUILD-FLOFI-AGENTIC-INTELLIGENCE-001.md` with the reason each was left.

## Amendment: streamed turns and model-opened capabilities (BUILD-FLOFI-AGENTIC-PERFORMANCE-001)

- **Streaming.** A natural-language round streams from the provider (OpenAI Responses events, Anthropic Messages events). FloFi forwards the
  visible answer as it arrives and rebuilds, from the same events, the exact non-streamed response the agent already parses, so tool calls are
  validated and thinking blocks echoed as before. What the person sees while a turn runs is the reply cleaned exactly as the final one (never a
  half-written address or link) and the steps that are really running; the turn's result is still the only thing the engine acts on. The web
  chat reads the turn from `/api/copilot/agent` rather than a server action, because a browser tab runs its server actions one at a time and a
  long turn would hold the person's Simulate or Review. Stopping a turn cancels the model call; an agent turn never signs or submits.
- **Capabilities on demand.** A turn whose FloFi state shows no workflow work in progress starts with the read-only tools, the reference, the
  journey step and `open_workflow_capabilities`; the model adds the workflow capabilities when it decides it needs them. The decision is the
  model's or FloFi's own state's, never a reading of the user's words. A capability that was not offered is never run.
- **Caching.** The fixed prefix is cached for an hour on Anthropic and keyed per surface on OpenAI.
- **Addresses.** An address from an earlier message is used without asking only when it is the one address of its kind the user wrote.

## Amendment: the model first, typed requests, several in a turn (BUILD-FLOFI-AI-ORCHESTRATION-001)

Date: 2026-12-24. Status: proposed under the owner's BUILD-FLOFI-AI-ORCHESTRATION-001 order (review pending).

**Why.** The decision above made the model the agent, but the code still read the person's words around it. On the web, FloFi's phrase readers ran before the
agent and answered in its place (12 of 20 ordinary messages of the audit never reached the model). After it, readers looked at the same words again and
replaced correct typed values: an open draft's network or amount won over the new one, "not all my USDC" became all of it, a written "1.5k" was refused.
Most of the account had no tool, and one turn could do one thing.

**What changed.**

- **The model reads first.** With the agent on, a typed sentence goes to the model. Four things need none: a pressed option or its exact text, an exact
  command, a bare value for FloFi's own open question, and what must not be sent (keys, recovery phrases, Telegram codes, private operations). The readers were
  not removed. They serve replay, the agent switched off and an unavailable assistant, and once more when the provider fails, where only a read is shown.
- **Typed requests.** A workflow change carries its own fields beside the intent (`domain/agent-typed.ts`): a share of the balance, a relative change, whose
  wallet, the lending protocol, new plan or this one, the words that state an amount. What FloFi does itself is a `SurfaceAsk` in closed fields: the
  portfolio, what assets could earn, Guardians, automations, the account, a guided flow. Every field is read by the server and read again where it is acted on. The
  interpreter's schema and the replay fixtures did not change. `propose_automations`, `change_automation`, `manage_automations` and `manage_guardians` replace
  `propose_automation`, `manage_automation` and `show_guardians`.
- **A null is a question.** The agent's call is the request as it stands now. A field it leaves empty is asked, never filled from an older draft. This replaces
  the merge of an open draft for agent turns.
- **Several requests a turn.** A turn holds up to four asks and one change of the plan or journey step, in the order the model named them. FloFi
  takes each from the state the one before it left. A step that needed one that was not done is left out, and FloFi names what it did not do ("Não fiz: uma
  automação. Peça de novo."). The model hears `HANDED_TO_FLOFI` or a refusal it can correct, never a result.
- **A typed value stands only where the person could have meant it.** When a typed token, network, protocol or contact is written nowhere and a known one
  the person did write is used by nothing, FloFi asks and names both. A change moves only what was asked. An amount to spend that nobody said is asked for.
  The check compares registry names, marks, figures and the order they are written in. It reads no verb, so it is the same in every language, and it never
  decides what the message means.
- **Confirmation follows the operation, not the tool's caller.** What is as easy to undo as it was to do runs at once: save a contact whose name and address the
  person wrote, rename, choose a connected wallet, save, copy or open a plan, language and theme. Everything else on the account waits for the button of a card.
  In a chat channel an account change is a link. Financial steps keep proposal, simulation, Review and signature. The table is in `domain/account-actions.ts` and
  the catalogue.
- **One catalogue.** `platform/tool-catalogue.ts` has one row for each tool a model can call on the web, Telegram, WhatsApp and MCP. MCP scopes, timeouts and
  the telemetry categories are derived from it. A tool without a row, or a row nobody offers, fails a test. `platform/tool-outputs.ts` declares what each chat
  tool answers a model with. What speaks of the person's account is checked in production too, and an undeclared field is not sent.
- **Words before cards.** What the model writes beside its calls is shown before FloFi's own answers of the same turn, so the last word on screen is
  the verified result, and a bare "yes" still answers the confirmation that is last. Words already shown beside a call FloFi took are kept when a later round
  writes more.
- **The page's account.** A tab keeps the account it was loaded for. What the chat reads or changes of contacts, Bitcoin wallets, Guardians and automations names
  it, and the server refuses when another account is signed in. A page that could not read the contacts sends no message to a model.
- **Language.** The model writes in the language of the person's message. FloFi's own cards are in English or Portuguese, and "answer in English" is a closed
  request too (`set_reply_language`), kept for the conversation.
- **Unknown is private.** In an agent conversation an amount of a plan is told to the model only when this tab saw the person put it there. One FloFi took from a
  balance, and one that came with a saved plan or from another tab, is masked.

**What did not change.** The grammar is the only author of a command. Addresses, registries, checksums, capabilities, bounds, limits, quotes, simulation, Review,
authorization, execution and reconciliation are FloFi's. Slippage, the bridge provider and the lending protocol are the person's to state. Delegation,
keys, sign-in methods and deleting the account are not tools.

**What moved on purpose, for owner review.**

- Requests FloFi used to answer by itself on the page now reach the provider as the person wrote them: questions about their funds and Guardians, Bitcoin and
  Perps orders with the address or amount typed in them. FloFi's answers and the figures behind them still do not.
- An amount is accepted when the person wrote it, when it follows from their numbers, or when the model quotes the words that state it and those words are in the
  conversation. The reading is shown on the proposal ("mil" → 1,000 USDC).
- A message that used to be answered at once now waits for a model, with its cost and latency.

**Not known.** How well a real model fills these fields. Every test of this change scripts the model's answer. See the build record.

## Amendment: BUILD-FLOFI-AGENTIC-HARNESS-002 (2026-12-26)

**Decision.** The harness stays one loop. What changes is what it offers first, what it says after a refusal and what a reply may claim.

- **Tools come in sets.** Each catalogue row may name one (`PLAN`, `AUTOMATIONS`). Where a turn starts lean, proposing steps is always there, an opener brings the rest, and a call to a closed tool opens its set. Where a provider binds its reasoning
  to the tools of the request, every tool is sent every time. No request may need more model calls than before to save tokens.
- **A refusal is something to act on.** It names the field and what the field takes, and carries one fixed sentence on what comes next. It never repeats what the model wrote. Reads may be asked once more, changes never.
- **A reply claims what a tool did.** Words that say something was saved, created, sent or signed, when nothing in the turn did it, are sent back once. If they come again, FloFi answers that nothing was done. This reads the model's words, never the
  person's, and asks no second model. A correction cannot change the account.
- **Evidence has a kind.** A tool declares whether it answers with a document, live state, a capability or the account's own data. Only live state and account data ground a figure. This is where a documentary source would plug in.
- **An evaluation has a budget.** A run with real models makes no request without an amount, and none that could pass it.

**Not known.** How a real model behaves with any of this. See the build record.

## Amendment: BUILD-FLOFI-AGENTIC-RAG-001 (2026-12-26)

**Decision.** The agent researches in its own loop, with one more read-only tool over documents FloFi keeps in its own PostgreSQL.

- **No second agent.** `search_documents` is a row of the catalogue whose evidence is a `DOCUMENT`. The model decides when to read, words its queries in the language of the documents, reads again and stops. No model classifies, translates, ranks or checks.
- **A registry of sources, by license.** A page is read only when it is listed, from its publisher's repository, and only when its license lets FloFi keep and quote it. What another license holds is said in FloFi's own words, with the commit it was checked against.
- **FloFi writes the sources.** The model marks a statement with the id of a passage. FloFi removes a mark of nothing it read, takes it from a statement whose percentage the passage lacks, drops quotation marks around words the passage does not have, and writes
  the list with links and dates. That proves the citation. It does not prove the conclusion.
- **A document is not authority.** It grounds no figure of now, no address and no capability, and once one was read in a turn no change of the account runs without the person. Proposal, simulation, Review and the owner's signature are as they were.
- **PostgreSQL's own search, ranked by BM25.** Embeddings, `pgvector` and a reranker were not added: the measured result did not ask for them.

**Not known.** How a provider's model uses it in the product. See the build record.

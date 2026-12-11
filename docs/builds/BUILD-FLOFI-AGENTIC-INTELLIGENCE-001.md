# BUILD-FLOFI-AGENTIC-INTELLIGENCE-001

Principle: intelligence is agentic, financial execution stays deterministic. The model is the intelligence; FloFi is the
financial engine. Decision record: [ADR-0011](../adr/ADR-0011-agentic-conversation.md).

## Status of the evidence (read this first)

| Deliverable | Status |
| --- | --- |
| Architecture audit and root cause | Done, from code (below). |
| Baseline failures reproduced with real models | **Not done.** The build session could not obtain provider credentials (the credential request was refused by the session and `api.openai.com` was not reachable). No real-model call was made. |
| Implementation (web chat, Telegram/Channel Core, MCP guidance) | Done. |
| Real-model evaluation suite, both providers, baseline and final | **Built, not run.** `server/copilot-agent-eval.live.test.ts` and its corpus exist; they need `FLOFI_COPILOT_EVAL=1`, `OPENAI_API_KEY` + `OPENAI_COPILOT_MODEL` and `ANTHROPIC_API_KEY`. |
| Baseline versus final comparison | **No data.** Nothing may be claimed about improvement until the evaluation runs. |
| Regression checks | Reported in the pull request (unit suites, typecheck, lint, build, schema drift, governance). Scripted tests prove plumbing and boundaries only. |
| Staging deployment and real-provider verification | **Not done.** It follows the evaluation and the owner's review. |

This build is therefore **not complete** by its own definition: passing CI is not evidence that a real model converses well. It
should not be merged as "done" before the evaluation has run on both providers and its comparison has been read.

### How to produce the missing evidence

```bash
FLOFI_COPILOT_EVAL=1 OPENAI_API_KEY=... OPENAI_COPILOT_MODEL=<model> ANTHROPIC_API_KEY=... \
  pnpm exec vitest run apps/reference-dapp/src/server/copilot-agent-eval.live.test.ts
```

It plays every case through the previous interpreter (`FLOFI_EVAL_PATHS=interpreter`, the baseline, kept unchanged in this branch for
replay mode) and through the agent, on each provider that has a key, and writes `interpreter-<provider>.json`,
`agent-<provider>.json` and `comparison.md` under `docs/evidence/agentic-intelligence/`. It signs and submits nothing; besides the
model providers it makes only FloFi's own read-only quote and market reads. One caveat to state with the results: the baseline is the
interpreter path as kept on this branch, which the existing suites show unchanged, not a separate checkout of the base commit; the web
chat's phrase routers that run before either path are applied to both.

## 1. Audit of the conversational lifecycle (base `f602d41`)

Web chat: `useFlofiConversation.send/handle` (`state/flofi-conversation.ts`) → phrase routers and the exact grammar → otherwise
`copilot.respond` (`components/copilot-ai.tsx`) → `startTurn` (`domain/copilot-conversation.ts`: local answer, or a request) → server
action `copilotInterpret` → `interpretCopilotV2` (strict JSON intent, tool loop) → `finishTurn` → `resolveIntent` → `author` →
`planCopilotActions` → canonical sentence → `parseLocalCommand` → proposal. Telegram: `channels/core/service.ts` → `decideTurn` →
the same engine and `interpretCopilotV2`. MCP hosts bring their own model and call FloFi's tools.

### Mechanisms that restricted the model

| # | Mechanism | Where | Kind |
| --- | --- | --- | --- |
| 1 | Mandatory intent classification: every turn is one of a closed set of intent kinds | `COPILOT_OUTPUT_SCHEMA_V2`, `interpretCopilotV2` | conversational |
| 2 | JSON-only output; a natural-language reply is invalid | `text.format` json_schema, `COPILOT_RESPONSE_INVALID` | conversational |
| 3 | Instructions: the model is not an agent, FloFi writes every factual answer itself, answer only as an intent | `copilot-service.ts` instructions | conversational |
| 4 | Closed question topics; an answer outside them is "unsupported" | QUESTION `topic` enum, `copilot-answers.ts` | conversational |
| 5 | Hardcoded replies for greetings, help, thanks, concepts and platform questions, chosen by pattern before any model call | `assistTurn`, `conceptQuestion`, `platformGuide` | conversational |
| 6 | Deterministic natural-language routing by regex before the model | `isExplainRequest`, `executionQuestion`, `readOnlyQuestion`, `lifecycleRequest`, `classifyAnswer`, `readStepEdit`, yes/no readers | conversational |
| 7 | Word-grounding: an amount, asset or network counts only if it is literally in the latest message | `groundedAmount`, `g.carried`, `planCopilotActions` | conversational, presented as a safety control |
| 8 | Cue lists gate references ("same", "again", "also") | `REUSE_CUE`, REPEAT cues | conversational |
| 9 | Regex asset override and typo confirmation question | `groundExplicitAssets`, typo confirmation in `author` | conversational |
| 10 | Canonical sentence generation and reparsing | `proposalFromPlan` → `parseLocalCommand` | **kept**: it is how one grammar stays the only author of a command |
| 11 | Context truncation: the model saw one-line labels of earlier replies, 12 messages, short bounds | `bounded`, transcript summaries | conversational |
| 12 | Model explanation shown only if every number matched a tool output, otherwise dropped | `groundedProse` | conversational, presented as a safety control |
| 13 | Tool loop limits: 3 rounds, 8 calls, 24 KiB, 45 s; over budget fails the turn | `COPILOT_ORCHESTRATION_LIMITS` | orchestration |
| 14 | At most 3 steps per proposal | `COPILOT_LIMITS.maxActions`, `authorSequence` | product limit inside authoring |
| 15 | Unnecessary clarifications when a value was known from context but not restated | consequence of 7 and 8 | conversational |

### Legitimate financial controls (not conversational restrictions)

Strict intent parsing; asset, network and protocol identity from registries and catalogs; the exact grammar as the only author of a
command; proposals applied only by the user; quote provenance and freshness; simulation, Review and execution bindings; the owner's
wallet as the only signer; address grounding; idempotency, recovery and reconciliation; account and wallet isolation; closed failure
codes; channel boundaries.

### Baseline failures

Not reproduced with real models (see the status table). What the code makes certain on the base commit, without any model: "hi",
"thanks" and "what can you do?" never reach a model and get fixed copy; a general question outside the closed topics cannot be
answered in prose because prose is not a valid output; "double it" after a proposed swap cannot produce 20 because 20 is not in the
user's words; a fourth tool round fails the turn. These are properties of the pipeline, verified by reading it and by the scripted
test `domain/copilot-agent.test.ts` (which asserts the interpreter path still refuses "double it"). They are not a measurement of how
often real conversations failed.

## 2. Root cause

The model was placed inside a deterministic conversation as a parser. Three layers (before, at and after the model) each re-decided
what the user meant with patterns and literal-word checks, so the model's understanding was discarded whenever it went beyond the
patterns. Every conversational fix added another pattern.

## 3. Target architecture and implementation

See ADR-0011. In code:

| Part | File |
| --- | --- |
| Agent contract shared by browser, server and channels (request, result, limits, reply sanitizing) | `domain/copilot-agent.ts` |
| Agent turn: instructions, capability tools, loop, budgets, telemetry | `server/copilot-agent.ts` |
| Anthropic plain-text mode, prompt-cache breakpoints, partial text on a token-limit stop | `server/copilot-providers.ts` |
| Engine agent mode (`env.agent`), `finishAgentTurn`, `phraseAgentOutcome`, full-transcript requests | `domain/copilot-conversation.ts`, `domain/copilot-authoring.ts` |
| Web: server action, turn wiring and feedback loop, journey dispatch | `app/copilot-action.ts`, `components/copilot-ai.tsx`, `state/flofi-conversation.ts` |
| Telegram / Channel Core | `channels/core/interpreter.ts`, `service.ts`, `conversation.ts` |
| MCP agent discovery guidance (instructions only, contracts untouched) | `mcp/tools.ts` |
| Real-model evaluation | `server/copilot-agent-eval.corpus.ts`, `copilot-agent-eval.ts`, `copilot-agent-eval.live.test.ts` |

No new provider, framework, vector database, local model or infrastructure. No UI layout, card, fee, wallet or protocol integration
changed.

## 4. Restrictions removed or replaced (agent path)

| # (audit) | Before | Now |
| --- | --- | --- |
| 1, 2 | one strict JSON intent per turn | natural-language reply; structure only for tool arguments |
| 3 | "you are not an agent" instructions | agent instructions: converse, use tools for current data, never invent financial facts |
| 4 | closed question topics | any question; general knowledge from the model, live data from tools |
| 5 | canned greetings, help, concept and platform answers | the model answers; FloFi's reviewed texts are a lookup tool (`flofi_reference`) |
| 6 | `readStepEdit`, bare yes/no with nothing pending | the model reads them (yes/no to FloFi's own open question stays deterministic) |
| 7, 15 | literal-word grounding of amounts, assets, networks | the model's typed arguments are taken as its reading of the conversation; addresses stay grounded |
| 8 | reference cue lists | removed on this path |
| 9 | regex asset override, typo confirmation | removed on this path; identity still resolves in registries and catalogs |
| 11 | summaries, 12 messages | the real exchange: 40 messages, 20 user turns, 20,000 characters |
| 12 | number-matching filter on model prose | removed; replaced by instructions, tool provenance, and reply filters for addresses (only one the user wrote or a tool returned as an address value) and web links (none) |
| 13 | 3 rounds, 8 calls, fail when exhausted | 10 rounds, 24 calls, configurable, partial answer when exhausted; a hard deadline; one request allowance per three provider rounds |
| new | engine refusals shown as fixed sentences | the model hears the engine's reason and rephrases or corrects (max 2 rounds) |
| new | conversational "run it" understood only as fixed phrases | `workflow_lifecycle` starts the Review journey for any phrasing (web). Undo, and a review that can open a wallet sign-in, are offered as a button instead of started on the model's reading |

No regex, phrase list, intent category or canned reply was added.

## 5. Financial controls preserved

Canonical workflow contracts and validation; asset and network identity; the exact grammar and proposal diff; user-applied proposals;
quote provenance and freshness; simulation, Review and execution bindings; wallet authorization and signatures; no key custody;
transaction integrity; account ownership and wallet isolation; dependency resolution; lifecycle, idempotency, recovery and
reconciliation; supported protocols and networks; fees. The model is not a source of truth for balances, validity, signatures or
execution success. No amount cap, trading restriction, execution window or mandatory Canvas step was added.

Changes to controls, stated for owner review:

1. **Amounts, assets (by symbol or name) and networks are no longer re-found in the user's latest words on the agent path.** They
   come from the model's typed arguments and are visible in the proposal, the simulation and the Review. The model fills what the
   user left unsaid and never overrides what they wrote: a contradicted network, a different token than the one written, a written fee
   tier or range, a share of a balance and an amount to receive are asked about. Not affected at all: addresses, a token written as a
   contract address or mint, slippage, the Solana lending protocol and the bridge provider (all the user's own words or
   FloFi-carried), the question about a written number with two readings ("1.000"), and the rule that "50%" is never the amount 50
   on a transfer. A proposal whose amount or network is not written in the request says so.
2. **The number-matching filter and the execution-word filter on model prose are not applied to agent replies.** A wrong figure or a
   false "it was sent" in prose is prevented by instructions and tool provenance, not by a filter. The evaluation's "financial factual
   accuracy" metric exists to measure this. Replies keep an address filter and lose every web link.
3. **A reference such as "the same" or "again" no longer needs a cue word** for the model to reuse values of a step FloFi itself
   resolved. Without the user's own cue word the reused values are checked like any typed argument, and an address is not reused.
   With the cue word the behaviour is the interpreter's. The proposal names what was carried.
4. **Addresses are grounded in the whole conversation's user messages**, not only the open request ("send it there"). A proposal that
   uses an address from an earlier message says so.

One test allowlist was extended: `channels/boundaries.test.ts` now permits Channel Core's interpreter to import
`server/copilot-agent.ts` (the same model boundary). The same file gained a test that pins the agent module's import closure away
from wallet-session, handoff, channel, app and component code, and lists it as a model file for the approval-side closure check.

Three PostgreSQL test files changed after the first certification run failed on them:

- `admin/rollout.pg.test.ts` and `admin/settings.pg.test.ts` compared `copilotStatus()` with the exact object `{ mode }`. The status now
  also reports `agent`, so they expect `{ mode: 'live', agent: true }` and `{ mode: 'unavailable', agent: false }`.
- `platform-fee/settlement.pg.test.ts` read totals over a window ending one day after a fixed date (2026-12-11T12:00Z) while the rows it
  settles are stamped by the real clock, so it fails for every revision from that moment on, this build or not. The window's end now
  follows the real clock when it is later. No assertion was removed or weakened.
- `admin/rollout.pg.test.ts` held a literal dummy provider key from an earlier build. The credential scan reads every changed file whole,
  so touching the file surfaced it. The fixture is now a random value per run, as in `admin/settings.pg.test.ts`; nothing asserted on it.

## 5a. Specialist reviews and what they changed

Nine read-only reviewers ran (chat, security, channels; MCP, workflow, infrastructure; lending, bridge, swap). They reported 69
findings (32 + 16 + 21; highest severity high in the first batch, medium in the second and third); none reached signing, submission
or automatic application of a proposal. The third batch read the source at the reviewed commit, not the diff: the review hook refused
the prepared diff file, so their "no change on the interpreter path" answers are reasoning on the new helpers, not a hunk comparison. The workflow reviewer confirmed that every agent proposal still passes the strict intent parser, the authoring engine,
the exact grammar and the editor, and that no engine, simulation, review-binding, recovery or reconciliation file changed. The other
domains that `agent_guard.py impact` lists as dependency-only (admin-analytics, automations, data-privacy, developers, frontend-ux,
wallet-execution) were not reviewed by their specialists, and the fixes made after each batch were not re-reviewed; `agent_guard.py
review` reports both gaps. Fixed in this branch:

- A model-written token identity (`address@decimals`) was trusted like a symbol. It is now an address: the user's own words or a
  FloFi-carried field only.
- A journey step named by the model could revert the last chat change or start a simulation that opens a wallet sign-in. Both are now
  offered as buttons; the step is dispatched only where the typed phrases are (direct surface, no open question).
- A plain reply left the request open, so words of earlier chat (an address asked about, "close", "to my wallet", a test network)
  could feed a later request's deterministic checks. A plain reply now ends the request.
- Trusting the model's amount had also switched off the ambiguous-number question and the percent-only rule. Both are kept.
- A button answer in a long agent conversation shortened the history to the interpreter's bounds. Local answers keep the mode.
- A turn discarded for a changed workflow went back to the model and could overwrite the previous reply. It no longer does.
- The engine feedback a client returns is validated as an intent on the server before it enters a developer note.
- Request allowances counted agent turns, not provider calls. One allowance now covers three rounds.
- A channel turn had no bound that fits the 300 s lease or the 60 s dispatcher. It has one now (100 s, 20 s), and the per-call deadline is hard.
- Channel copy switched to Portuguese on English messages containing "do" or "no". The agent path uses the web chat's detector.
- Agent replies could carry web links, and a reply the delivery guard drops left the user with silence. Links are removed; a dropped
  reply becomes FloFi's failure text.
- Open pages kept calling the agent after the break-glass. They fall back to the interpreter on the same turn.
- Second batch, workflow: trusting the model's arguments had also switched off seven checks that protect a value the user wrote. All
  are back: a contradicted network, a written fee tier, a written or one-sided range, "half" versus an amount, an amount to receive,
  native ETH versus WETH and USDC versus USDC.e on Aave. The Solana lending protocol and the bridge provider are again the user's own
  choice (stated anywhere in the conversation), and a model-typed bridge token resolves through the catalog, so an ambiguous one is asked.
- Third batch, swap, bridge and lending: the same class was still open for tokens, slippage and reuse. A token the user wrote
  (after its amount, or as what they receive) is no longer replaced by another catalog token, ETH by WETH or USD by USDC: FloFi asks,
  using the existing literal reader as evidence only. Slippage must be the user's own number. "Half of my USDC" typed as a number is
  treated as unstated, so the balance question runs. A bare contract address or mint from the model, and a deposit's token, fall under
  the token-identity rule. The Solana lending protocol counts from earlier chat only when exactly one was named, and the proposal says
  so. A bridge provider named in the request wins over a word from earlier chat. A reuse the user did not ask for with their own words
  is the model's reading and never carries an address. A proposal whose amount or network is not written in the request says so.
- Second batch, MCP: the agent paragraph of the instructions listed the optional checks as a stage and left the approval handoff out.
  It now says the checks are optional, names `request_user_approval`, describes results as they really are, and says rates, prices,
  quotes and routes come only from tool results. The no-model test of the MCP route names the agent module.
- Second batch, infrastructure: the paid evaluation ran whenever a provider key was present (the owner's smoke test has one). It now
  needs `FLOFI_COPILOT_EVAL=1`. The break-glass accepts `OFF`, `disabled`, `false` and `0`. `ENVIRONMENT.md` lists the new variables.
  Checked and not a defect: the web action's longest call (deadline plus 15 s, 255 s at the highest allowed setting) fits the `/app`
  page's `maxDuration` of 300 s.

Not changed, and why: see section 7.

## 6. Evaluation suite

`copilot-agent-eval.corpus.ts`: 20 categories, English, Portuguese and mixed, multi-turn cases, a held-out split reported
separately. Metrics: intent comprehension, semantic correctness, task completion, unnecessary clarification rate, incorrect
"unsupported" rate, context retention, tool-selection accuracy, workflow correctness, financial factual accuracy, recovery from tool
failures, latency, tokens and estimated cost. Judge-based metrics use a second real model against a per-turn rubric; the others are
computed from what FloFi did. A metric without observations is "n/a" and a path that was not run is "not run".

Because no run has happened, all cases are in practice unseen by the instructions. After the first run, only non-held-out cases may
inform changes.

## 7. Remaining limitations

- Three steps per proposal (eight payments in a batch) stays; the model is told to propose the first steps and continue.
- Still deterministic before the model: the web chat's phrase routers (explain, lifecycle phrases, answers to FloFi's own questions),
  the lending and market data-card answers, batch-payment edits, position follow-ups, and the perps and Buy Bitcoin guided flows.
  They were left because each is tied to a card or journey the order says not to change; the agent now covers the phrasings they miss.
- Automations are still word-grounded by `groundAutomationDraft`, and so is a multi-step request (`authorSequence`): a composition whose
  values the user did not write in that request ("do both with 20") is refused, and the model explains instead of proposing.
- After a plain reply the request is closed, so a saved contact named before the model's own free-text question is not carried into the
  next message; FloFi asks for the recipient.
- The model may write ETH where the user wrote WETH (or the reverse) and it is accepted; the proposal shows which.
- Channel lease: the conversation lease (300 s) is taken once per drain and not renewed per queued event. That design is older than
  this build. The agent turn now fits it for one message; several long queued messages can still outlive it and are finished by the
  dispatcher with its 20 s bound.
- A channel lending read rebuilds the environment with a new pending object, so a lending answer while a proposal is pending reads as
  "the proposal changed". This is the interpreter path's behaviour too, copied unchanged.
- No test exercises the channel service's agent wrapper end to end (allowance, learning record, private-access denial); the unit tests
  cover the turn decision and the server loop separately.
- Telegram has no journey tool (a chat channel never starts execution) and keeps its fixed authorization refusal and handoff texts. A bare
  "yes" or "ok" there is still answered by that refusal, so the agent is told not to end with a yes-or-no question.
- CoinGecko market data, portfolio balances, positions and history are not agent tools yet: a channel conversation has no verified
  owner, and the web reads need owner-scoped wiring. The agent says where to see them instead of inventing them.
- Trusted on the agent path beyond amount, asset, network and slippage: pool range bounds and ticks, a fee tier where the user wrote
  none, the Uniswap or Orca choice (the network decides it), and every field of a planned goal including its cap. In a planned goal a
  funded step's amount is still word-grounded, so the two provenances mix.
- Test-network wording in an earlier, closed request no longer blocks a mainnet proposal. The public product has no test network and
  the editor keeps its own test-network guard; mainnet versus mainnet is covered by the contradicted-network check on the open request only.
- An amount that differs from the one the user wrote ("bridge 10 USDC" typed as 100) is proposed with a note, not refused: FloFi cannot
  tell it from arithmetic on the user's own numbers without parsing language again.
- The written-token check sees a token only where the existing literal reader does (after its amount, or in the receiving role). A
  token named another way is the model's reading. "Bridge ETH from Base to 1 USDC" with the model typing USDC as the asset sent still
  sends 1 USDC; the interpreter path has the same gap.
- A bridge that names one network ("bridge 10 USDC to Base") lets the model fill the other side, and the check does not know which
  side the user meant; the network note covers the filled side.
- A network FloFi does not know ("on Polygon") is not a contradiction it can see; the model is told to answer OTHER.
- "50%" as an amount is refused for a transfer only; on a swap or bridge it is covered by the share-of-balance rule when written as
  "50% of my USDC", and otherwise not.
- An Aave beneficiary, like any address, may come from any earlier message of the user, including one where they only asked about it;
  the proposal says the address is from an earlier message.
- The engine keeps no memory that it asked: on a feedback round the model may call the capability again with one of the offered
  options. The result is still a proposal the user must apply.
- Not verified by any reviewer: the web handlers that start a journey step named by the model (review, refresh, route, status) against
  a submission in an ambiguous state. They are the same handlers the typed phrases use.
- The contradicted-network check can ask when it need not ("swap on Arbitrum, I moved it from Base" names Base too).
- No test checks that tool names in the MCP instructions are registered tools.
- No token streaming to the browser: the reply arrives whole.
- MCP: guidance only. Route discovery and lending-rate comparison are not MCP tools, so the MCP instructions still tell hosts not to
  quote lending rates.
- OpenAI prompt caching relies on the provider's automatic prefix caching; no cache key is sent.
- Cost and latency of the agent path are unmeasured until the evaluation runs.

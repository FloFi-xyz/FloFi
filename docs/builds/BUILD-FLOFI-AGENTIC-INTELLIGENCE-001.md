# BUILD-FLOFI-AGENTIC-INTELLIGENCE-001

Principle: intelligence is agentic, financial execution stays deterministic. The model is the intelligence; FloFi is the
financial engine. Decision record: [ADR-0011](../adr/ADR-0011-agentic-conversation.md).

## Status of the evidence (read this first)

| Deliverable | Status |
| --- | --- |
| Architecture audit and root cause | Done, from code (below). |
| Baseline failures reproduced with real models | **Not done.** The build session could not obtain provider credentials (the credential request was refused by the session and `api.openai.com` was not reachable). No real-model call was made. |
| Implementation (web chat, Telegram/Channel Core, MCP guidance) | Done. |
| Real-model evaluation suite, both providers, baseline and final | **Built, not run.** `server/copilot-agent-eval.live.test.ts` and its corpus exist; they need `OPENAI_API_KEY` + `OPENAI_COPILOT_MODEL` and `ANTHROPIC_API_KEY`. |
| Baseline versus final comparison | **No data.** Nothing may be claimed about improvement until the evaluation runs. |
| Regression checks | Reported in the pull request (unit suites, typecheck, lint, build, schema drift, governance). Scripted tests prove plumbing and boundaries only. |
| Staging deployment and real-provider verification | **Not done.** It follows the evaluation and the owner's review. |

This build is therefore **not complete** by its own definition: passing CI is not evidence that a real model converses well. It
should not be merged as "done" before the evaluation has run on both providers and its comparison has been read.

### How to produce the missing evidence

```bash
OPENAI_API_KEY=... OPENAI_COPILOT_MODEL=<model> ANTHROPIC_API_KEY=... pnpm test:copilot-live -- copilot-agent-eval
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
| 12 | number-matching filter on model prose | removed; replaced by instructions, tool provenance and an address filter on replies |
| 13 | 3 rounds, 8 calls, fail when exhausted | 10 rounds, 24 calls, configurable, partial answer when exhausted |
| new | engine refusals shown as fixed sentences | the model hears the engine's reason and rephrases or corrects (max 2 rounds) |
| new | conversational "run it" understood only as fixed phrases | `workflow_lifecycle` starts the Review journey for any phrasing (web) |

No regex, phrase list, intent category or canned reply was added.

## 5. Financial controls preserved

Canonical workflow contracts and validation; asset and network identity; the exact grammar and proposal diff; user-applied proposals;
quote provenance and freshness; simulation, Review and execution bindings; wallet authorization and signatures; no key custody;
transaction integrity; account ownership and wallet isolation; dependency resolution; lifecycle, idempotency, recovery and
reconciliation; supported protocols and networks; fees. The model is not a source of truth for balances, validity, signatures or
execution success. No amount cap, trading restriction, execution window or mandatory Canvas step was added.

Two changes to controls, stated for owner review:

1. **Amounts, assets, networks and slippage are no longer re-found in the user's latest words on the agent path.** They come from the
   model's typed arguments and are visible in the proposal, the simulation and the Review. Addresses are not affected.
2. **The number-matching filter on model prose is not applied to agent replies.** A wrong figure in prose is now prevented by
   instructions and tool provenance, not by a filter. The evaluation's "financial factual accuracy" metric exists to measure this.

One test allowlist was extended: `channels/boundaries.test.ts` now permits Channel Core's interpreter to import
`server/copilot-agent.ts` (the same model boundary; it imports no execution or signing module).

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
- Automations are still word-grounded by `groundAutomationDraft`.
- Telegram has no journey tool (a chat channel never starts execution) and keeps its fixed authorization refusal and handoff texts.
- CoinGecko market data, portfolio balances, positions and history are not agent tools yet: a channel conversation has no verified
  owner, and the web reads need owner-scoped wiring. The agent says where to see them instead of inventing them.
- No token streaming to the browser: the reply arrives whole.
- MCP: guidance only. Route discovery and lending-rate comparison are not MCP tools, so the MCP instructions still tell hosts not to
  quote lending rates.
- OpenAI prompt caching relies on the provider's automatic prefix caching; no cache key is sent.
- Cost and latency of the agent path are unmeasured until the evaluation runs.

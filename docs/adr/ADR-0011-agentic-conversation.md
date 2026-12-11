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
   web, `workflow_lifecycle` names a step of the execution journey (review, refresh, another route, status, undo).
3. **The engine is unchanged as the financial authority.** The caller (browser, Channel Core) resolves the intent through the same
   `finishTurn` path: strict parse, references resolved against FloFi's own state, asset and network identity from registries and
   catalogs, the exact grammar as the only author of a command, a proposal the user applies, then simulation, Review and the owner's
   wallet signature. When the engine stops a request, its reason goes back to the model (at most two rounds) so the model either
   corrects its arguments or says it naturally. The engine's answer buttons, open question and state are kept.
4. **Budgets are proportionate and configurable.** Ten rounds, 24 tool calls, 8 per round, 96 KiB of tool output and a 90 s deadline by
   default (`FLOFI_COPILOT_AGENT_*`), inside hard bounds. An exhausted turn is told to answer with what it has; a reply cut at the
   output limit is shown as partial. The admission limiter, per-conversation channel allowances, billing records and telemetry are
   the interpreter's own.
5. **Knowledge.** The model answers general DeFi questions from its own knowledge. Current conditions (quotes, routes, lending
   rates, the workflow, the wallet connection, capabilities) come only from tools. No retrieval system was added: FloFi's reviewed
   concept and platform texts are a deterministic lookup by id (`flofi_reference`), which is the simplest thing that works.
6. **The interpreter stays as a fallback, not a target.** Replay mode (committed recordings, CI) and the break-glass
   `FLOFI_COPILOT_AGENT=off` keep the ADR-0007 path byte for byte. A recording is never treated as an agent.

## What the model may and may not decide

| The model decides | FloFi decides |
| --- | --- |
| what the user means, including references, corrections and arithmetic on their own numbers | whether a step is valid, supported and executable |
| which capability to call and with which typed arguments | asset, network and protocol identity (registries, catalogs) |
| the words of every reply, in the user's language | the command (exact grammar), the proposal, dependencies and limits |
| when to look something up | quotes, simulation, Review, bindings, fees |
| | every destination address: only one the user typed in this conversation or saved |
| | authorization and signatures (the owner's wallet only), execution, recovery, reconciliation |

## Safety properties kept, and one changed on purpose

Kept: no key custody; no signing, submission or confirmation by a model or a tool; proposals are applied only by the user; a
conversational "run it" only starts the Review journey, and executing still needs the user's explicit answers after a current Review;
fail-closed codes; content-free telemetry; saved names and addresses never leave for a provider; a reply never shows an address that
neither the user nor a FloFi tool produced; channels keep their boundary tests (no signing, no execution, one model boundary).

Changed on purpose, for owner review: on the agent path an **amount, asset, network or slippage is taken from the model's typed
arguments** without being re-found in the user's latest words. This is what makes "make it 20", "use half" and "do the same on
Arbitrum" work without phrase lists. The value is still not authority: it appears in a proposal the user reads and applies, and in the
simulation and Review before any signature. **Addresses are excluded from this**: a recipient or beneficiary must be in the user's own
words in the conversation, or a saved recipient, exactly as before.

## Consequences

- A turn costs more tokens than a single structured request, and a refused capability can add one or two model calls. Prompt caching
  offsets the fixed prefix. The real cost and latency are measured by the evaluation, not assumed.
- Conversational quality now depends on the model and the instructions, so it must be measured with real models
  (`server/copilot-agent-eval.live.test.ts`, both providers, baseline and final). Scripted tests only prove plumbing and boundaries.
- Remaining deterministic routers are listed in `docs/builds/BUILD-FLOFI-AGENTIC-INTELLIGENCE-001.md` with the reason each was left.

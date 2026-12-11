# BUILD-FLOFI-AGENTIC-PERFORMANCE-001: transaction responsiveness, streamed agent turns, leaner context

Status: merged as PR #285 (`6ccc4f4`) and deployed to production on the owner's authorization of 2026-12-11; Staging was fast-forwarded to
the certified `e47a891` first. Real-model evaluation complete for both providers; it found an Anthropic-only regression in the lean start (section 5). No transaction was submitted.

Builds on PR #284 (BUILD-FLOFI-AGENTIC-INTELLIGENCE-001, ADR-0011). The financial engine, protocol integrations, fees, networks, wallet
authorization, Developer API and UI layout are unchanged.

## 1. Production evidence and what it turned out to mean

The owner's measurements of 2026-12-11 were treated as leads. Each was traced to code before anything changed.

| Observation | Verified cause | Evidence |
|---|---|---|
| Base transfer `observe` 17 requests, avg 34.9 s, max 38.0 s | For a Smart Account (EIP-7702) owner, observe runs the relay duplicate scan. Public Base refuses its `eth_getLogs` (-32011, recorded in the 2026-12-09 incident). The shared paced transport retried that read 6 times with backoff, 0.5+1+2+4+8+16 = **31.5 s**, inside the one-at-a-time queue, while observe held the run lease. The scan then ended "incomplete, stay pending" anyway. | `public-testnet-service.ts` `relayedExecutions`, `public-testnet-rpc.ts` `pacedReadRpc`, `evm-catalog-runtime.ts` (public pacing in production). The existing tests used unpaced providers, so the cost never showed. |
| Base transfer report 5.2 s, invalidate 5.3 s | Both need the run lease. While observe held it, `callFlow` retried BUSY up to 12 times (9.5 s budget). 5.2 s fits 7 to 8 retries. | `backend/app.ts` `callFlow`, `packages/cloud-runtime/src/leases.ts`. Exact share per request is a hypothesis: confirm with `flow.refused code=TRANSFER_BUSY` logs. |
| Simulate Flow "pending indefinitely", slow execution | (1) **Regression of 2026-12-04 (`8886662`)**: User-Funded Review reads, always on operator-configured endpoints, moved from parallel unpaced reads to the public one-at-a-time 250 ms queue, shared by every request of the process. A Review makes 20 to 30 reads. (2) Next.js 16 runs a tab's server actions **one at a time**: a 35 s observe, or a long chat turn, holds a Simulate click behind it. (3) Since `81d9607` (2026-12-09) the page follow kept starting observations behind ones still running past their 30 s bound. (4) `wallet_getCapabilities` had no timeout: a silent wallet left the Review "reviewing" until reload. | `bridge-read-rpc.ts`, `user-funded/runtime.ts` (diff of `8886662`), `node_modules/next/dist/client/components/app-router-instance.js` (action queue), `observation-schedule.ts`, `user-funded-browser.ts`. |
| Agent turns 19.6 s and 11.8 s with no external tool calls | Not reproducible offline (no provider keys). The fixed prompt was 56 KB (42 KB tool schemas). With no Admin effort set, Sonnet 5.5 runs its default effort `high` with adaptive thinking; thinking time is the likeliest cost of a tool-free turn. | Measured request sizes (section 4). The effort hypothesis needs the evaluation. |
| ~24,000 input tokens per request, single messages included | The agent telemetry's `inputTokens` for Anthropic is input + cache writes + cache reads. The fixed prefix (instructions 12.7 KB, 19 tools 42 KB) is that size on its own. | `copilot-providers.ts` `responsesBodyFromAnthropic`, measured bodies. |
| Workflow listing 2.4 s, Arbitrum swap preview 2.1 s | Not investigated in depth in this build; not changed. | |

PR #284 touched no simulation, execution, backend or engine file. The transaction regression predates it.

## 2. Changes

### P0: transaction path
- **Relay scan reads** pass `RpcContext.retries = 1` (`RELAY_SCAN_READ_RETRIES`). A refused scan still ends incomplete and the attempt stays
  pending, read again by the page follow and the worker; duplicate-execution protection is unchanged (the scan never reports complete
  without covering the window). Any other read keeps the transport's six retries. `pacedReadRpc` and the dedicated variant take the lower of
  the transport's and the caller's retries.
- **User-Funded reads** get a bounded parallel profile again: starts 25 ms apart, at most 6 in flight (the dedicated profile still applies
  when `GRYLOO_RPC_READ_PROFILE=dedicated`). One read pool per endpoint list per process, so its chain binding and its failover preference
  outlive one request.
- **Page follow** never starts an observation while the previous one is still running.
- **Wallet capabilities** wait at most 5 s, then count as unknown (the meaning a failed request already had).
- **Chat turns leave the server-action queue** (streaming endpoint below), so a turn no longer delays Simulate or Review in the same tab.
  Explicit Simulate and Execute never waited for an LLM; this was confirmed in the click path.

### Streaming (web chat)
- Provider transports stream a natural-language round when asked (`stream: true`): OpenAI's terminal event carries the whole Responses
  object; Anthropic's events are folded back into the message (thinking signatures, text, tool calls assembled from `input_json_delta` and
  parsed only at block stop). Unknown deltas, error events, broken JSON and a stream cut before its terminal event are closed failures.
  Raw stream bytes are capped at 4x, the rebuilt body at 1x the existing response cap.
- `POST /api/copilot/agent` (same-origin, Flight access, 512 KiB body) streams NDJSON: `text` snapshots, `progress` (`TOOLS` with the tool
  names really running, `WORKFLOW` when the engine takes over), then exactly one `result`: the same `CopilotAgentResult` the server action
  returns. Both run `server/copilot-web.ts` `webAgentTurn`, so keys, limits, billing, learning and codes cannot differ.
- Snapshots are `agentReplyText` of the round's text up to its last whitespace: the same cleaning as the final reply, so a half-written
  address or link is never shown, and an invented address shows as `[address]`. Display only; proposals still come from the result through
  the browser's engine.
- The chat shows the text in the existing "Interpreting your message…" bubble, plus the running step ("Checking routes and quotes…",
  "Preparing the proposal…", PT included). While a streamed turn runs, the send button stops it; a stopped turn says and changes nothing.
  The server action remains the fallback when the endpoint cannot be used; a turn that started and was cut is never asked twice.

### Telegram
- Channel adapters may offer a best-effort `working` signal. Telegram's is `sendChatAction(typing)`, sent when an agent turn starts and
  refreshed every 4.5 s until it ends. Telegram's Bot API has no partial-message streaming suited to this flow, so the reply itself is sent
  whole, as before.

### Context and tokens
- A turn whose FloFi state shows no workflow work in progress (no steps, no open proposal, no request FloFi was still completing before this
  message, no engine result) starts with the read-only tools, the reference, the journey step and `open_workflow_capabilities`. "Still
  completing" travels as `awaiting` in the agent request, computed from the conversation before the new message (the card cannot say it: the
  message being answered is always in its segment). **Follow-up fix:** the lean start applies to OpenAI only (`agentLeanStart`); on Anthropic
  and on the chat channels every turn has every capability from the first round, one tool list for the whole turn (section 5). The model adds the seven workflow capabilities when
  it decides it needs them; nothing is inferred from the user's words. A capability that was not offered is never run
  (`CAPABILITY_NOT_OPEN`). A turn with work in progress has every capability from the first round.
- Anthropic: the fixed prefix (tools, instructions) is cached with a one-hour TTL; the conversation keeps the five-minute entry.
  OpenAI: one `prompt_cache_key` per surface.
- Unchanged and already in place: identical route discoveries are read once per turn (`turnToolkit`), independent reads run in parallel.
- Not done: no prose or schema rewrite of the instructions or capability schemas (no evaluation to prove it harmless), no context
  compaction (single-turn requests are not where the tokens are).

### Model settings
- Verified: the agent uses the Admin-resolved provider, model, `maxOutputTokens`, `reasoningEffort` and timeout per request
  (`copilot-runtime.ts` → `webAgentTurn` and the channel interpreter). Nothing was overridden.
- Observation for the owner, not changed: with no effort set in Admin, Sonnet 5.5 uses its default `high`. Anthropic's guidance for chat is
  `low` or `medium`. Setting it in Admin is a product decision that the evaluation should inform.

### PR #284 gaps (agent turns, at the proposal boundary)
- An amount written in the request is the user's: a number beside a token or currency ("10 USDC", "$10", "ten USDC"), or a reply that is
  just a number; never digits inside an address, a percentage, an ordinal, bps or a time. A model amount that is neither one of them nor
  arithmetic the user asked for ("half of 3", "30% of 200") is asked about, offering the written amounts and the model's. "Bridge 10 USDC" read as 100 was a proposal with a note; it is now
  that question. With no amount in the request, the model's amount must be one the user wrote earlier or a simple change of one (double,
  triple, half, a third, a quarter, three quarters) that the request asks for in words: "double it", "use half", "make it 20", "the same
  amount" work; a number nobody wrote, or a change nobody asked for (a written 10 turned into 20), does not. Balance-relative amounts ("half of my USDC", "use the rest") keep FloFi's balance read.
- An address from an earlier message is used without asking only when it is the one address of its kind the user wrote; with several,
  FloFi asks which, listing each.
- Factual claims: unchanged by design. Balances, quotes, fees, simulation results and execution status come only from tools and FloFi's own
  messages (instructions, tool grounding, address grounding); no prose filter was restored. The evaluation's financial-accuracy metric is
  the measure, and it has not run.

### Telemetry (content-free)
Agent turn records add `firstTextMs` (first visible text), `modelMs` (provider time), `toolMs` (FloFi tool time), `cachedInputTokens` and
`cacheWriteTokens`. No text, address or wallet. Not added: per-request DB, RPC and simulation timings for the transaction path (the
existing `flow.call` spans remain the source there).

## 3. Removed or replaced restrictions, preserved controls

Replaced: the user-funded read path's public pacing (restored to bounded parallel reads); the relay scan's six-retry backoff (one retry);
"amount differs from the written one → note" (now a question).

Preserved: canonical workflow contracts, engine validation, asset and network identity, quote provenance and freshness, simulation,
review bindings, wallet authorization and signatures, transaction integrity, account ownership, run leases and fencing, idempotency,
recovery, reconciliation (including the duplicate-execution scan's completeness rule), finality requirements, fees, supported networks and
protocols. No amount cap, trading restriction, execution window or Canvas step was added.

## 4. Measurements (before → after)

All of the following are offline measurements on mocked transports and in-memory nodes. They are not production latency.

| Path | Before | After | Method |
|---|---|---|---|
| Relay scan with a refusing node (observe) | ~32.2 s | ~0.8 s | Production-shaped `pacedReadRpc`, 80 ms node latency, backoff measured on a scaled clock and reported at full scale; matches the 34.9 s production average. Test: `agentic-performance.test.ts`. |
| 24 Review reads, 80 ms each | 5.85 s | 0.67 s | Old public pacing vs `USER_FUNDED_READ_PACING`, real timers. |
| Request size, one-message turn, no work in progress | 56.2 KB | 24.7 KB (-56%) | Serialized request (OpenAI shape; Anthropic within 1%). Tool schemas 42.4 KB → 11.0 KB. Token counts need `count_tokens` with a key; by size, roughly 24k → 10-11k tokens. |
| Request size, work in progress | 56.2 KB | 56.2 KB | Unchanged by design. |

**Not measured:** production p50/p95 after the change, time to first visible text with real providers, real token and cache counts. No
sample sizes can be reported for those. The new telemetry fields exist to measure them once deployed.

## 5. Real-model evaluation

Run on 2026-12-11 after the owner provided keys, against commit `e47a891` (the merged revision's code), with the PR #284 harness and corpus
unchanged (`server/copilot-agent-eval.live.test.ts`): 84 cases, 102 turns, played turn by turn through FloFi's real engine and read-only tools
on two paths: the previous interpreter (baseline) and the agent (final). A second real model scores each turn against the case's rubric.
Nothing replayed, recorded or mocked; nothing signed or submitted. Evidence: `docs/builds/evidence/agentic-performance/` (per-run JSON and
`comparison.md`).

**OpenAI** (`gpt-6-luna`; judge: Anthropic `claude-sonnet-5-5`), all cases:

| Metric | Interpreter (baseline) | Agent (final) |
|---|---|---|
| Intent comprehension (judge) | 68.1% | 86.8% |
| Semantic correctness (judge) | 50.5% | 75.5% |
| Task completion (judge) | 44.6% | 72.5% |
| Natural, user-language reply (judge) | 52.0% | 71.1% |
| Unnecessary clarification rate | 35.5% | 16.1% |
| Incorrect "unsupported" rate | 30.6% | 7.1% |
| Context retention (judge) | 38.9% | 76.5% |
| Tool selection accuracy | 28.6% | 42.9% |
| Workflow correctness | 59.4% | 75.0% |
| Financial factual accuracy (no invented figure) | 91.2% | 93.1% |
| Recovery from tool failures (judge) | 50.0% | 90.0% |
| Latency p50 / p95 (model turns, n = 102) | 2,624 / 7,376 ms | 2,318 / 6,154 ms |
| Input tokens per model turn | 19,093 | 15,206 |
| Model calls per model turn | 1.00 | 1.10 |

Held-out cases (48 turns) move the same way (comprehension 59.4% → 83.3%, task completion 36.5% → 69.8%). Weaker or flat for the agent:
SWAP_TRANSFER (100% → 80% semantic), REFERENCE (57.1% → 42.9%), PORTFOLIO (87.5% → 62.5%), PERCENTAGE and LIQUIDITY (flat, low). The
per-category table is in `comparison.md`.

**Anthropic** (`claude-sonnet-5-5`, judged by the same model; finished after the merge), all cases:

| Metric | Interpreter (baseline) | Agent (final) |
|---|---|---|
| Intent comprehension (judge) | 68.6% | 75.5% |
| Semantic correctness (judge) | 53.4% | 66.2% |
| Task completion (judge) | 48.0% | 65.2% |
| Unnecessary clarification rate | 32.3% | 19.4% |
| Incorrect "unsupported" rate | 27.6% | 17.3% |
| Context retention (judge) | 50.0% | 72.2% |
| Workflow correctness | 59.4% | **37.5%** |
| Financial factual accuracy (no invented figure) | 93.1% | 90.2% |
| Turns that failed | 2.9% | **20.6%** |
| Latency p50 / p95 (model turns, n = 102) | 2,004 / 5,994 ms | **4,678 / 12,053 ms** |
| Input tokens per model turn | 36,470 | 18,594 |
| Estimated cost per model turn | $0.0756 | $0.0423 |

**Regression found by this run (Anthropic only).** All 21 failed agent turns are `COPILOT_UPSTREAM_REJECTED`: Anthropic refused the second
model request of the turn. They are action requests in a conversation with no workflow work in progress, the case where the lean start adds
the workflow capabilities after the model calls `open_workflow_capabilities`. Claude Sonnet 5.5 binds its thinking blocks to the request
prefix, which starts with the tool list; a tool list that changes between rounds while those blocks are echoed is refused. Turns whose tools
stay the same (read-tool continuations, turns with work in progress) succeed, and neither OpenAI nor the interpreter shows it. Workflow
correctness and the failure rate above are mostly these refusals. The lean start shipped to production in PR #285; the fix keeps the tool
list fixed for the whole turn on Anthropic (follow-up PR).

Caveats: one run per path, no repeated sampling; the judge is a model, and on the Anthropic side it judges its own provider; OpenAI's cost line shows "no listed price" because `gpt-6-luna` is not in FloFi's price table. Latency here is the model turn measured by the harness, not the
streamed time to first visible text in the web chat (the production telemetry measures that).

## 6. Intentional test changes (for owner review)

- `domain/copilot-agent.test.ts`: the case that pinned "bridge 10 USDC read as 100 → proposal with a note" now expects the question; new
  cases cover "double it", "half of 3", "30% of 200", an invented amount, and the several-addresses question.
- `server/copilot-agent.test.ts`: tests that called a workflow capability in a turn with no work in progress now open the capabilities
  first; a new test covers the lean start, the opener and `CAPABILITY_NOT_OPEN`.
- `server/copilot-agent-providers.test.ts`: the fixed prefix's cache entry is now `{ type: 'ephemeral', ttl: '1h' }`.
No test was deleted or skipped.

## 7. Specialist reviews

`agent_guard.py impact` selected twelve reviewers. Following CLAUDE.md (impact-based selection, at most three at once, no redundant
investigation), six ran, chosen by what the diff actually touches; the rest are listed under limitations.

| Batch | Reviewer | Findings | Outcome |
|---|---|---|---|
| 1 | flofi-security | 5 (medium: a derived amount accepted without the user asking for the change; low: Stop after the result, unbounded body read without Content-Length, route `maxDuration` under the operator's longest deadline, text shown before a provider refusal) | all fixed except the last (display only; the result replaces it) |
| 1 | flofi-wallet-execution | 4 (medium: a follow waiting on a never-answered observation forever; low: no pause after a one-attempt refusal, retry cap dropped by context-rebuilding wrappers, non-finite cap) | all fixed; `backend/app.ts` `untilAborted` left as is (its transport type carries only a signal, and previews never run the relay scan) |
| 1 | flofi-chat | 6 (high: lean start never triggered on engine-built requests; medium: numbers that are not amounts treated as written amounts, number words failing closed; low: address rule edge cases, streamed vs final text, Stop) | high and both mediums' first part fixed; number words outside the engine's word list and "double it" on a step the user never typed now ask instead of proposing (fail closed, listed below) |
| 2 | flofi-protocol-integrations | 4 low (a capped read sharing a coalesced envelope, not reachable today; `withReadScope` still drops `historicalTransaction`/`primaryOnly` (pre-existing); Infura's -32005 rate limit now halves the scan window after one retry; a 500 ms pause after a refused bridge read) | none changed; listed below |
| 2 | flofi-channels | 4 low (a synchronous throw could leak the typing interval; a synchronous provider throw; no upper bound on the signal; kept channel steps not visible to the opener check) | first three fixed; the fourth listed below |
| 2 | flofi-chat (re-review of the fixes) | 3 (medium: written-amount detection missed "bridge 10 to Arbitrum", "make it 20", "USDC 10"; low: a slippage percentage and "double-check" read as amount changes; low: `awaiting` misses the model's own text question) | the medium and the first low fixed; the second low listed below |

Confirmed safe by the reviews: the relay scan's retry cap cannot produce a false "complete" or "no duplicate"; lease fencing, idempotency,
recovery and finality code is unchanged; the capabilities timeout only affects the reported `atomic` map; CSRF, identity scoping and
server-action exposure of the new route; streamed text is plain React text cleaned like the final reply.

## Remaining limitations

- Real-model evaluation and staging verification with real providers: not run (section 5).
- Production p50/p95 after the change: unknown until deployed with the new telemetry.
- Number words beyond the engine's list ("twenty", "cem", "a hundred") and "double it" on a step whose amount the user never typed now get
  FloFi's amount question instead of a proposal with a note.
- An address the user wrote earlier for another purpose (a token contract) still counts as a written address: with one, it may be used as a
  recipient with a note (as in PR #284); with several, it is one of the offered answers.
- Text written by the model before tool calls is shown, then replaced by the final reply; text streamed before a provider refusal is shown
  briefly.
- After the model asks a question in plain text ("Which network?"), the answer starts lean and costs one extra round to open the
  capabilities; the same after a step was kept on Telegram (the channel card does not show it). Time only.
- Infura's -32005 is both a rate limit and a range limit; with one retry, a short throttle now halves the relay scan window, so a scan is
  more often incomplete (it stays pending and is read again: fail closed).
- A dated or labelled number in a request ("on 12 December") still counts as a written amount and makes FloFi ask (never propose).
- Workflow listing (2.4 s) and Arbitrum swap preview (2.1 s) were not investigated.
- `wallet_getCapabilities` at Execute time (`sendWalletBatch`) still has no timeout (pre-existing; it decides sponsorship).
- Reviewers not run: flofi-admin-analytics, flofi-automations, flofi-bridge, flofi-liquidity, flofi-swap, flofi-transfer-payments,
  flofi-workflow. Two of them own changed files: `server/bridge-read-rpc.ts` (flofi-bridge) and `domain/observation-schedule.ts`
  (flofi-workflow); those changes were reviewed by flofi-wallet-execution and flofi-protocol-integrations instead, not by their owners.

## 8. Results

Local gates (this container; CircleCI remains the certification authority):
- `pnpm check` on `53d5b1e`'s tree: typecheck, lint, build and the 11 schema exports passed; unit tests 13,125 passed, 2 skipped, **1 failed**
  (`coingecko-onchain.test.ts`, a 1 ms real-clock race unrelated to this build, also present on main). Fixed in `6471dc6`, which also
  passes on its own (25/25).
- After the gate: focused suites for every file changed since (domain, state, channels, app, copilot server, CoinGecko, P0 tests):
  4,626 passed.
- `governance_lite.py` passed; `agent_guard.py check` PASS (19 domains, 202 modules); staged secret scan passed on every commit.
- Not run here: PostgreSQL suites, fork suite, Playwright browser journeys (CI runs them), real-model evaluation, staging.

`agent_guard.py review --base origin/main` is advisory and hook-based. In this session it also counts PR #284's reviews, because both
builds ran in the same session. For this build: six specialists ran, listed in section 7; seven selected reviewers did not run, listed
under limitations. `agent_evolution.py --base origin/main` reports `review-required` for the changed domains. Its ownership and suite links
for the new modules and suites were added to `coverage.json`, and the role guidance needs no change for these behaviours.

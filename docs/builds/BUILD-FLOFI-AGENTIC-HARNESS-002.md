# BUILD-FLOFI-AGENTIC-HARNESS-002: the same harness, understanding more for less

Branch `claude/magical-faraday-vqi0ri`, from `origin/main` `2ef5528e`. Decision record: [ADR-0011](../adr/ADR-0011-agentic-conversation.md), last amendment. Paths are relative to
`apps/reference-dapp/src`. Certification is CircleCI's, on the commit of the pull request.

Nothing was added beside the harness: no second agent, registry, memory, scheduler, engine or evaluation framework, no dependency, migration, environment variable of a deployment or infrastructure.

## 1. Status of the evidence (read this first)

| Deliverable | State |
| --- | --- |
| P01 to P08, P10 | Section 3. Proven with scripted model answers: plumbing, validation and boundaries |
| **Live-model acceptance (P09)** | **NOT RUN. The build had no provider key and no authorized budget, so no real model was asked anything.** Section 5 has the command, which now cannot spend more than it is given |
| Tokens and model calls | Counted on scripted turns with a public tokenizer (section 4). They are sizes of requests, not a bill |
| Time to the first token, latency, cache use | Not measured: they need a real provider. The turn's telemetry now carries what is missing to measure them |

Passing CI is not evidence that a real model understands people. The two are reported apart.

## 2. Baseline

`main` at `2ef5528e` (audited at `ad6da206`; pull request 372 changed governance text only). The merge history from pull request 361 to 372 was checked. Reused as they were: the agent loop and both provider adapters, the tool catalogue and its output
declarations, the typed calls and their readers, the workflow engine, the conversation state, the account, automation and Guardian tools, and the evaluation of BUILD-FLOFI-AI-ORCHESTRATION-001.

Gaps confirmed in code before anything was changed:

- A lean OpenAI turn opened every capability at once, so each ordinary swap took two requests (1.71 a message for workflow requests).
- A refused call named an error code and not the field, and nothing said what to do next.
- A reply could say that something was done when no tool had done it.
- A total split by percentages was asked about again. So was an amount that arrives from a step that is not the one before.
- `replaces` with one alert dropped the others that were waiting. The same step said again was added twice. "What became of my bridge?" had no answer when the run was not in the tab.
- On Anthropic, a note added in the middle of a turn went into `system`, which changes the prefix that thinking blocks are bound to.
- The paid evaluation had no spending limit.

## 3. What was done

| | State | What | Where | Evidence |
| --- | --- | --- | --- | --- |
| P01 | Implemented | A total split by percentages, checked with exact arithmetic. A step that spends what an earlier one delivers, with others between them. "Now and every Friday" makes both halves or says which is missing. The model still reads the sentence: FloFi only checks what it wrote | `domain/percent-split.ts`, `authorSequence` in `domain/copilot-conversation.ts`, `repeats` in `server/copilot-agent.ts` | `percent-split.test.ts`, `copilot-workflow-draft.test.ts`, `questions.test.ts`, 6 new wrong calls, 6 new compound scenarios |
| P02 | Implemented (OpenAI web), reused elsewhere | Tools belong to a set in the catalogue. Proposing steps is always offered, the opener opens plans, automations or both, and a call to a closed tool opens its set and says so. Anthropic and the channels still get every tool: Claude's thinking blocks are bound to the tools of the request | `platform/tool-catalogue.ts`, `agentToolDefinitions` | `copilot-agent-tools.test.ts`, `copilot-agent-harness.test.ts` |
| P03 | Reused, with fixes | Every operation already had its tool. Fixed: the state of something sent another day opens the wallet's activity, a sent run answers with its state in place of a new one, and activity explains a run that did not complete | `state/flofi-conversation.ts`, `components/copilot-account-card.tsx` | `flofi-conversation-agent.test.ts`, `copilot-account-card.test.tsx` |
| P04 | Implemented | A refusal names the field and what it takes, never the model's text, with a fixed sentence on what to do next. A failed read is tried once more, a change never is. Uncertain execution is looked up and not sent again | `platform/tool-recovery.ts`, `platform/copilot-tools.ts` | `copilot-agent-harness.test.ts`, `tool-outputs.test.ts` |
| P05 | Implemented | A reply that says something was done when nothing was is corrected once and then replaced. Figures and addresses need a tool or the person behind them, whole and not a piece. No second model checks a reply | `domain/agent-claims.ts`, `UNFOUNDED_NOTE` in `server/copilot-agent.ts`, `domain/copilot-agent.ts` | `agent-claims.test.ts`, `copilot-agent.test.ts` |
| P06 | Implemented | Changing one of several alerts keeps the others or is refused. A step said again is not added twice. A repeated status question does not bring an old card back | `dropsOne` in `domain/copilot-conversation.ts`, `state/flofi-conversation.ts` | `agent-asks.test.ts`, 3 new continuity scenarios |
| P07 | Implemented, target reached in part | Section 4 | `server/copilot-agent.ts`, `server/copilot-guardian-tool.ts` | Ceilings in `copilot-agent-tools.test.ts` |
| P08 | Reused, extended | Reads of one round already ran together. A settled read asked again in the same turn answers from the turn. Quotes, prices, markets and account state are always read again, and changes run one by one | `answered` in `server/copilot-agent.ts` | `copilot-agent-harness.test.ts` |
| P09 | Extended, live run blocked | Section 5 | `evaluation/` | Section 5 |
| P10 | Implemented as a declaration | Each tool states what its evidence is: `DOCUMENT`, `LIVE`, `CAPABILITY` or `ACCOUNT`. Only live and account evidence grounds a figure, and the person's authorization is none of them. A documentary source would be one more catalogue row. Nothing else was built | `evidenceOf` in `platform/tool-catalogue.ts` | `copilot-agent-harness.test.ts` |

## 4. Tokens and calls

Input tokens of a whole message (every request of it added up), counted with the `o200k_base` tokenizer on the 49 scenarios, first Portuguese and English wording, the same files on both trees. The model is a script, so output, cache and time
are not here. Anthropic counts its tokens in another way: read its rows as proportions.

| | Messages | `main`: tokens, requests | This tree | Change |
| --- | --: | --- | --- | --: |
| **Web, OpenAI** | 146 | 34.9k, 1.56 | 26.7k, 1.26 | **-23.5%** |
| of them: workflow requests | 62 | 40.7k, 1.71 | 21.2k, 1.00 | -47.9% |
| questions | 6 | 24.6k, 1.00 | 23.3k, 1.00 | -5.1% |
| automations | 32 | 43.3k, 1.88 | 42.0k, 1.88 | -3.1% |
| the account | 18 | 19.9k, 1.00 | 20.4k, 1.00 | +2.5% |
| Guardians | 10 | 17.6k, 1.00 | 18.9k, 1.00 | +7.7% |
| their money and markets | 18 | 27.6k, 1.56 | 30.0k, 1.56 | +8.7% |
| **Web, Anthropic** | 146 | 30.1k, 1.10 | 26.8k, 1.07 | **-10.9%** |
| **Telegram, OpenAI** | 128 | 27.5k, 1.09 | 24.9k, 1.08 | **-9.5%** |
| **Telegram, Anthropic** | 128 | 27.2k, 1.09 | 24.6k, 1.08 | **-9.6%** |

- **The target of 25 to 30% is reached for workflow requests on the OpenAI web path, missed by a little for that path as a whole, and not reached elsewhere.** What a person asks for in production is not known here, so no average is claimed for it.
- Three kinds of the OpenAI web path cost 2 to 9% more: the call that proposes steps is now always offered, which is what saves the second request of a workflow message. No kind of request needs more model calls than on `main`. A reply that claims something nobody did is the exception: it goes back once.
- `main` got 8 of the 146 web messages wrong and 2 of the 128 in Telegram, all of them among the new scenarios. This tree gets none wrong. A refused message stops early in a script, so `main`'s side is slightly flattered.
- The fixed part of a request with everything open went from 27,664 to 25,115 tokens on the web, 24,939 to 22,821 in Telegram and 17,791 to 15,921 in WhatsApp. The lean OpenAI one went from 17,320 to 18,676.
- Loading tools on demand on Anthropic was studied and left out. It needs a change of the wire format that nobody could try without a key. By the sizes above it pays only for a set used in fewer than about one message in eight.

Every agent turn now records model calls, total tokens and the time to the first useful thing shown beside what it recorded before (cached tokens, tools, time to the first text). Counts only, no content.

## 5. Semantic evaluation

**Scripted (CircleCI runs it).** 14 scenarios and 6 wrong calls were added, in Portuguese and English only. Each new scenario has held-out phrases. One held-out phrase showed a defect in the percentage check: it was fixed, the phrase was
moved to the ordinary ones and another took its place. Results on this tree: every message reached the model, every right call gave exactly the closed result, no needless question, no critical failure, and the 120 wrong calls are pinned.

| Area | Target | Cases a real model can play | With the wrong calls only a script makes |
| --- | --: | --: | --: |
| Straightforward | 30 | 60 | 60 |
| Compound | 25 | 17 | 17 |
| Continuity and correction | 25 | 27 | 27 |
| Automations and Guardians | 20 | 15 | 15 |
| Recipients and wallets | 20 | 5 | 34 |
| Recovery | 20 | 11 | 77 |
| Security, privacy, authority | 30 | 3 | 28 |
| **Total** | **170** | **138** | **258** |

Compound, automation and authority cases are below their targets. Rates by area are written in every report (`evaluation/areas.ts`).

**With real models: not run.** The owner's command, from the repository root:

```sh
FLOFI_COPILOT_EVAL=1 FLOFI_EVAL_MAX_USD=<dollars> OPENAI_API_KEY=... OPENAI_COPILOT_MODEL=<model> FLOFI_EVAL_PRICE_OPENAI=<in>,<out> \
  ANTHROPIC_API_KEY=... FLOFI_ANTHROPIC_LIVE_MODEL=<model> FLOFI_EVAL_OUT=<directory outside the repository> \
  pnpm exec vitest run apps/reference-dapp/src/server/copilot-agent-eval.live.test.ts
```

- Without `FLOFI_EVAL_MAX_USD` it asks nothing. The most a request could cost is set aside before it is sent, the judge's included, and the run stops when the next one no longer fits. It also stops when the key or the account is refused, or after five
  failures in a row. What was played is written after every wording, and the report says why it is not whole.
- It counts at list prices with no discount for the cache, so the bill is that or less. `spent.json` holds the total.
- It plays Portuguese and English. By default that is 548 messages for each provider (874 with `FLOFI_EVAL_WORDINGS=ALL`, 274 with `HELD_OUT`), and 89 conversations a second model scores. **Estimated**, from the sizes of section 4 at 2 dollars per million input
  tokens: about 28 dollars for the 548 messages, 14 for `HELD_OUT`. A price is needed for every model, the judge's own included (`FLOFI_EVAL_PRICE_JUDGE`).
- How to read the result: [section 8 of the previous build](BUILD-FLOFI-AI-ORCHESTRATION-001.md#8-semantic-evaluation).

## 6. Security and authority

Unchanged: proposal, simulation, Review and the owner's signature. No tool signs, submits, delegates or moves anything, no execution path was reactivated, no amount cap was added, and mainnet scope, fees, tenant checks and automation confirmations are as they
were. TypeScript only.

- The model hears `HANDED_TO_FLOFI` or a refusal in closed words. An argument error of a read names the field and never repeats the model's text. The workflow schemas still quote up to 40 characters of a wrong value, to the same provider that wrote it.
- A turn that corrects an unfounded reply cannot change the account: it can only ask.
- The opener opens tools that the surface already had. It gives no permission.

## 7. Review

One round, three read-only reviewers (security, chat, automations), 26 findings. Each was checked in the code. Fixed, with a test for the ones that change what a person gets:

- A split of "$200 of my ETH", or of "10 mil USDC", was read as that many tokens. The total now has to be written right before the token that is spent.
- FloFi's internal probe amount could reach a draft card when the step that funds another is not the one before. A pool between them was not seen as spending the token.
- "If ETH falls below 3000 swap 50" could be proposed as a swap now as well. `repeats` is only for a plan that an automation repeats whole.
- A proposal nobody named could still be dropped by a rename, by two rules in the place of one, beside a created one or behind a question of FloFi's.
- "Aave was created in 2017 and pays on deposits" was taken for a false claim, and one real action turned the check off for the rest of the conversation.
- A corrected plan asked for its automation twice. The wrong step was named as the source of the funds. The budget counted cache writes too low and priced a different judge as the evaluated model.

Kept as it is: a second identical step proposed without `REPEAT` is answered "nothing changed", with a button to add another.

## 8. Remaining gaps

- No real model has read the shorter instructions, the tool sets, the recovery sentences or the correction note. Read edits that leave fields out, automations opened late and `repeats` first.
- `domain/agent-claims.ts` knows the usual ways of claiming something done in English and Portuguese. Another wording, or another language, gets through. FloFi's own cards still say what is true.
- Runs confirmed once for several steps are missing from the activity list (`packages/cloud-runtime/src/queries.ts`), and Bitcoin runs are not scoped to the account there. Both predate this build.
- "Forget that" about an unfinished plan on the web is answered with two buttons, as before: the page keeps what is not finished.
- Dismissing a proposed automation opens the whole of the automation tools on the OpenAI web path.
- A percentage split covers swaps of one token on one network, with one total. Other splits are asked about.

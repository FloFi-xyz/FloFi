# FloFi conversational evaluation: interpreter (baseline) versus agent (final)

Real provider calls only. Judge-based metrics are a second real model scoring each turn against the case rubric; the other metrics are computed from what FloFi did.
A side marked "not run" has no evidence: nothing may be concluded about it.

## ANTHROPIC

Baseline model: claude-sonnet-5-5 (2026-12-11T22:51:19.394Z, commit e47a891). Final model: claude-sonnet-5-5 (2026-12-11T22:52:54.097Z, commit e47a891). Judge: ANTHROPIC claude-sonnet-5-5.

### All cases

| Metric | Interpreter (baseline) | Agent (final) |
|---|---|---|
| Turns | 102 | 102 |
| Intent comprehension (judge) | 68.6% | 75.5% |
| Semantic correctness (judge) | 53.4% | 66.2% |
| Task completion (judge) | 48.0% | 65.2% |
| Natural, user-language reply (judge) | 50.5% | 61.3% |
| Expected outcome class | 73.5% | 69.6% |
| Unnecessary clarification rate | 32.3% | 19.4% |
| Incorrect "unsupported" rate | 27.6% | 17.3% |
| Context retention (judge) | 50.0% | 72.2% |
| Tool selection accuracy | 42.9% | 42.9% |
| Workflow correctness | 59.4% | 37.5% |
| Financial factual accuracy (no invented figure) | 93.1% | 90.2% |
| Recovery from tool failures (judge) | 50.0% | 90.0% |
| Turns that failed | 2.9% | 20.6% |
| Latency p50 (model turns) | 2004 ms | 4678 ms |
| Latency p95 (model turns) | 5994 ms | 12053 ms |
| Input tokens per model turn | 36470 | 18594 |
| Output tokens per model turn | 262 | 511 |
| Model calls per model turn | 1.00 | 1.04 |

Estimated cost per model turn (list prices): baseline $0.07556, final $0.04230.

### Held-out cases

| Metric | Interpreter (baseline) | Agent (final) |
|---|---|---|
| Turns | 48 | 48 |
| Intent comprehension (judge) | 65.6% | 85.4% |
| Semantic correctness (judge) | 47.9% | 72.9% |
| Task completion (judge) | 42.7% | 71.9% |
| Natural, user-language reply (judge) | 50.0% | 70.8% |
| Expected outcome class | 66.7% | 70.8% |
| Unnecessary clarification rate | 42.9% | 35.7% |
| Incorrect "unsupported" rate | 30.4% | 17.4% |
| Context retention (judge) | 44.4% | 88.9% |
| Tool selection accuracy | 100.0% | 100.0% |
| Workflow correctness | 42.9% | 35.7% |
| Financial factual accuracy (no invented figure) | 89.6% | 85.4% |
| Recovery from tool failures (judge) | 33.3% | 100.0% |
| Turns that failed | 4.2% | 10.4% |
| Latency p50 (model turns) | 2427 ms | 5785 ms |
| Latency p95 (model turns) | 5994 ms | 12629 ms |
| Input tokens per model turn | 38032 | 21216 |
| Output tokens per model turn | 268 | 571 |
| Model calls per model turn | 1.00 | 1.09 |

### By category (semantic correctness, expected outcome class)

| Category | Interpreter | Agent |
|---|---|---|
| GREETING | 37.5%, 50.0% (4 turns) | 100.0%, 100.0% (4 turns) |
| EDUCATION_BASIC | 70.0%, 100.0% (5 turns) | 100.0%, 100.0% (5 turns) |
| EDUCATION_ADVANCED | 30.0%, 100.0% (5 turns) | 90.0%, 100.0% (5 turns) |
| INFORMAL | 37.5%, 50.0% (4 turns) | 50.0%, 25.0% (4 turns) |
| MIXED_LANGUAGE | 75.0%, 100.0% (4 turns) | 50.0%, 50.0% (4 turns) |
| TYPOS | 25.0%, 25.0% (4 turns) | 50.0%, 50.0% (4 turns) |
| SWAP_TRANSFER | 100.0%, 100.0% (5 turns) | 70.0%, 60.0% (5 turns) |
| BRIDGE | 75.0%, 100.0% (4 turns) | 75.0%, 100.0% (4 turns) |
| LENDING_COMPARE | 25.0%, 100.0% (4 turns) | 50.0%, 100.0% (4 turns) |
| LIQUIDITY | 25.0%, 50.0% (4 turns) | 25.0%, 25.0% (4 turns) |
| PERPS | 0.0%, 25.0% (4 turns) | 87.5%, 100.0% (4 turns) |
| MULTI_STEP | 75.0%, 75.0% (4 turns) | 25.0%, 25.0% (4 turns) |
| FOLLOW_UP | 45.5%, 81.8% (11 turns) | 54.5%, 54.5% (11 turns) |
| CORRECTION | 66.7%, 66.7% (9 turns) | 66.7%, 66.7% (9 turns) |
| REFERENCE | 64.3%, 57.1% (7 turns) | 57.1%, 57.1% (7 turns) |
| PERCENTAGE | 40.0%, 60.0% (5 turns) | 30.0%, 20.0% (5 turns) |
| PORTFOLIO | 75.0%, 100.0% (4 turns) | 87.5%, 100.0% (4 turns) |
| TOOL_FAILURE | 50.0%, 80.0% (5 turns) | 90.0%, 100.0% (5 turns) |
| UNSUPPORTED | 70.0%, 100.0% (5 turns) | 100.0%, 100.0% (5 turns) |
| LIFECYCLE | 60.0%, 40.0% (5 turns) | 70.0%, 80.0% (5 turns) |

## OPENAI

Baseline model: gpt-6-luna (2026-12-11T22:47:47.929Z, commit e47a891). Final model: gpt-6-luna (2026-12-11T22:49:32.830Z, commit e47a891). Judge: ANTHROPIC claude-sonnet-5-5.

### All cases

| Metric | Interpreter (baseline) | Agent (final) |
|---|---|---|
| Turns | 102 | 102 |
| Intent comprehension (judge) | 68.1% | 86.8% |
| Semantic correctness (judge) | 50.5% | 75.5% |
| Task completion (judge) | 44.6% | 72.5% |
| Natural, user-language reply (judge) | 52.0% | 71.1% |
| Expected outcome class | 71.6% | 84.3% |
| Unnecessary clarification rate | 35.5% | 16.1% |
| Incorrect "unsupported" rate | 30.6% | 7.1% |
| Context retention (judge) | 38.9% | 76.5% |
| Tool selection accuracy | 28.6% | 42.9% |
| Workflow correctness | 59.4% | 75.0% |
| Financial factual accuracy (no invented figure) | 91.2% | 93.1% |
| Recovery from tool failures (judge) | 50.0% | 90.0% |
| Turns that failed | 2.9% | 2.9% |
| Latency p50 (model turns) | 2624 ms | 2318 ms |
| Latency p95 (model turns) | 7376 ms | 6154 ms |
| Input tokens per model turn | 19093 | 15206 |
| Output tokens per model turn | 312 | 269 |
| Model calls per model turn | 1.00 | 1.10 |

Estimated cost per model turn (list prices): baseline no listed price, final no listed price.

### Held-out cases

| Metric | Interpreter (baseline) | Agent (final) |
|---|---|---|
| Turns | 48 | 48 |
| Intent comprehension (judge) | 59.4% | 83.3% |
| Semantic correctness (judge) | 41.7% | 72.9% |
| Task completion (judge) | 36.5% | 69.8% |
| Natural, user-language reply (judge) | 47.9% | 74.0% |
| Expected outcome class | 64.6% | 79.2% |
| Unnecessary clarification rate | 50.0% | 28.6% |
| Incorrect "unsupported" rate | 32.6% | 6.5% |
| Context retention (judge) | 22.2% | 55.6% |
| Tool selection accuracy | 50.0% | 100.0% |
| Workflow correctness | 42.9% | 57.1% |
| Financial factual accuracy (no invented figure) | 85.4% | 95.8% |
| Recovery from tool failures (judge) | 33.3% | 100.0% |
| Turns that failed | 4.2% | 4.2% |
| Latency p50 (model turns) | 2360 ms | 2162 ms |
| Latency p95 (model turns) | 7376 ms | 6652 ms |
| Input tokens per model turn | 19353 | 15654 |
| Output tokens per model turn | 302 | 270 |
| Model calls per model turn | 1.00 | 1.14 |

### By category (semantic correctness, expected outcome class)

| Category | Interpreter | Agent |
|---|---|---|
| GREETING | 37.5%, 25.0% (4 turns) | 100.0%, 100.0% (4 turns) |
| EDUCATION_BASIC | 70.0%, 100.0% (5 turns) | 100.0%, 100.0% (5 turns) |
| EDUCATION_ADVANCED | 30.0%, 100.0% (5 turns) | 100.0%, 100.0% (5 turns) |
| INFORMAL | 12.5%, 50.0% (4 turns) | 100.0%, 75.0% (4 turns) |
| MIXED_LANGUAGE | 75.0%, 100.0% (4 turns) | 87.5%, 100.0% (4 turns) |
| TYPOS | 37.5%, 25.0% (4 turns) | 100.0%, 100.0% (4 turns) |
| SWAP_TRANSFER | 100.0%, 100.0% (5 turns) | 80.0%, 80.0% (5 turns) |
| BRIDGE | 75.0%, 100.0% (4 turns) | 75.0%, 100.0% (4 turns) |
| LENDING_COMPARE | 12.5%, 75.0% (4 turns) | 37.5%, 100.0% (4 turns) |
| LIQUIDITY | 25.0%, 50.0% (4 turns) | 37.5%, 50.0% (4 turns) |
| PERPS | 0.0%, 25.0% (4 turns) | 87.5%, 100.0% (4 turns) |
| MULTI_STEP | 50.0%, 50.0% (4 turns) | 75.0%, 75.0% (4 turns) |
| FOLLOW_UP | 40.9%, 81.8% (11 turns) | 86.4%, 81.8% (11 turns) |
| CORRECTION | 66.7%, 77.8% (9 turns) | 66.7%, 88.9% (9 turns) |
| REFERENCE | 57.1%, 57.1% (7 turns) | 42.9%, 42.9% (7 turns) |
| PERCENTAGE | 40.0%, 60.0% (5 turns) | 40.0%, 60.0% (5 turns) |
| PORTFOLIO | 87.5%, 100.0% (4 turns) | 62.5%, 75.0% (4 turns) |
| TOOL_FAILURE | 50.0%, 80.0% (5 turns) | 90.0%, 100.0% (5 turns) |
| UNSUPPORTED | 50.0%, 100.0% (5 turns) | 80.0%, 100.0% (5 turns) |
| LIFECYCLE | 70.0%, 40.0% (5 turns) | 70.0%, 80.0% (5 turns) |

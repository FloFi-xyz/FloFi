# BUILD-FLOFI-AGENTIC-RAG-001: published documentation the assistant can search and cite

Branch `claude/funny-fermat-zobs3i`, from `origin/main` `dbcc98c` (after pull request 373). Decision record: [ADR-0011](../adr/ADR-0011-agentic-conversation.md), last amendment. Paths are relative to `apps/reference-dapp/src`
unless they start with `backend/`, `packages/` or `docs/`. Certification is CircleCI's, on the commit of the pull request.

## 1. Status of the evidence (read this first)

| | State |
| --- | --- |
| In production | **Nothing is on.** The migration, the ingestion and the switch `FLOFI_KNOWLEDGE` wait for the owner (section 8). Without the switch the agent sends the model what it sent before |
| Search quality | Measured on the real pages with a local PostgreSQL (section 5) |
| Boundaries, citations, plumbing | Automated tests with scripted model answers |
| **A provider's model in the product** | **NOT RUN: no provider key and no budget.** Section 6 has a check with an assistant model outside the product, on 24 questions. It is an indication and no certification |
| Time to the first useful answer, end-to-end time, cache use | Not measured: they need a provider |

## 2. Baseline and gaps

Reused as they were: the agent loop and both provider adapters, the tool catalogue with its outputs and recovery sentences, evidence kinds, the check of figures and addresses, optional migrations with certificates, the privilege policy, the Railway worker, the evaluation's judge and spending limit.

What was missing: the agent answered from memory about any protocol's rules, limits and risks. It had 20 fixed explanations, no published source, no version or date, and no citation.

## 3. Delivery

| | State | What | Where |
| --- | --- | --- | --- |
| P01 Knowledge base | Implemented | 102 published pages, 7 notes and 20 explanations in two languages: 149 documents, 1,489 passages | `knowledge/sources.ts`, `notes.ts` |
| P02 Ingestion and provenance | Implemented | Registry with publisher, license, repository and revision. Fixed hosts, no redirect, bounded size and time. Every passage is a slice of the stored text, with digests | `knowledge/publisher.ts`, `document.ts`, `ingest.ts` |
| P03 Retrieval | Implemented, without embeddings | BM25 in PostgreSQL, several queries joined by place, addresses matched exactly, English and Portuguese | `knowledge/store.ts`, `search.ts` |
| P04 Agentic research | Implemented | One read-only tool in the agent's own loop. It words its queries, reads beside a passage, searches again and stops | `server/copilot-knowledge-tool.ts` |
| P05 Evidence and citations | Implemented. Claim support is judged, not proven | FloFi checks each mark, figure and quote, and writes the sources | `domain/document-citations.ts` |
| P06 Freshness and versions | Implemented | Checked every 7 to 90 days by kind, 12 versions kept, only a changed page is written again | `knowledge/store.ts`, `backend/knowledge-worker.ts` |
| P07 Unified intelligence | Implemented by composition | Documents beside live rates, prices and FloFi's capabilities in one turn, each with its own evidence kind | `server/copilot-agent.ts` |
| P08 Portfolio | Partial by rule | The rules are explained beside FloFi's own report. The person's figures never reach the model, so it does not reason over them | `server/copilot-agent-research.test.ts` |
| P09 Grounded replies | Implemented | Sources with links and dates on the web, in plain text on Telegram | `components/copilot-rich-text.tsx`, `channels/core/conversation.ts` |
| P10 Efficiency | Implemented | Section 7 | `knowledge/search.ts` |
| P11 Automations and Guardian | Reused | They work as before beside a document. After one was read, no change of the account runs at once | `server/copilot-agent.ts` |
| P12 Evaluation | Implemented. The run in the product is blocked by the missing key | 96 questions, half held out, search scores, citation and support judged apart | `evaluation/knowledge-*.ts`, `research-run.*` |

WhatsApp and MCP do not have the tool.

## 4. Sources

| Publisher | Pages | License |
| --- | --: | --- |
| ethereum.org | 31 | MIT |
| Uniswap | 24 | MIT |
| Solana | 22 | GPL-3.0 |
| Orca | 8 | Apache-2.0, pinned at the last commit before the license changed |
| Chainlink | 5 | MIT |
| ERCs | 4 | CC0 |
| Bitcoin proposals | 4 | BSD-2-Clause or public domain |
| Circle | 3 | Apache-2.0 |
| Raydium | 1 | Apache-2.0 |

- **Not read, because their license does not allow it or is missing:** Aave, Kamino and Across (Business Source License), Arbitrum and Optimism documentation. FloFi has its own notes on the first three, in its own words, each with the commit and the day it was checked against.
- **Thin:** Jupiter has only FloFi's explanation. There is no source for governance votes or security disclosures.

## 5. Search

The 96 questions are in English and Portuguese: 80 with an answer, 10 without and 6 that need a question back. An assistant model that saw neither the labels nor the results wrote the search calls. Pages of 2026-12-26, five passages.

| | Hit | Recall | MRR | nDCG | Complete |
| --- | --: | --: | --: | --: | --: |
| **Held out (39)** | 0.974 | 0.923 | 0.876 | 0.869 | 0.872 |
| Not held out (41) | 0.927 | 0.902 | 0.743 | 0.766 | 0.878 |
| **All (80)** | 0.950 | 0.913 | 0.808 | 0.816 | 0.875 |
| All, PostgreSQL's `ts_rank_cd`, first query | 0.575 | 0.513 | 0.444 | 0.433 | 0.450 |
| All, BM25 with the queries joined into one | 0.963 | 0.913 | 0.833 | 0.827 | 0.863 |
| All, the person's words as they are, English | 0.700 | 0.644 | 0.544 | 0.550 | 0.588 |
| All, the person's words as they are, Portuguese | 0.388 | 0.350 | 0.238 | 0.260 | 0.313 |

- **What helps is BM25 and the model's own wording.** Portuguese needs the model to ask in English, which it does in the call it makes anyway.
- **Joining the lists by place (RRF) is not better than one joined query.** It is level over all questions and behind on the held-out ones (Complete 0.872 against 0.949). It stays because it says which query found nothing and keeps the best passage of each fact.
- **No embeddings and no `pgvector`.** The result is above the target without them, and there is no key to measure what they would add.
- One reader labelled the questions. A few comparison questions count as complete with one good passage.
- A search takes 20 to 25 ms at the median and 30 to 75 ms at the 95th percentile, on a local PostgreSQL. Neon was not measured.

## 6. Research, outside the product

An assistant model was given the product's instructions, the tool and the real pages, and answered 24 held-out questions. FloFi's own code checked the marks. Another one judged each statement against the passages.

| | Result |
| --- | --- |
| Marks of a passage that was really read | 85 of 85 |
| Marks that FloFi's check kept | 83. The two others stood beside a percentage that their passage does not state |
| Statements supported by their source | 83 of 84, and one in part |
| Right outcome | 23 of 24: 18 of 18 answers, 3 of 4 abstentions, 2 of 2 questions back |
| By language | 12 of 12 in Portuguese, 11 of 12 in English |

- **The miss:** asked about Meteora, which no document covers, it said so and then answered from memory. The tool's note now forbids that. The case was not played again.
- Nine exact rules in four replies had no source.
- This is neither provider path of the product. To measure those, from the repository root:

```sh
FLOFI_KNOWLEDGE_EVAL=1 FLOFI_EVAL_MAX_USD=<dollars> FLOFI_EVAL_OUT=<directory outside the repository> \
  OPENAI_API_KEY=... OPENAI_COPILOT_MODEL=<model> FLOFI_EVAL_PRICE_OPENAI=<in>,<out> \
  pnpm exec vitest run apps/reference-dapp/src/evaluation/knowledge.live.test.ts
```

## 7. Cost and security

**Cost.** Counted with the `o200k_base` tokenizer. The tool's definition adds 293 tokens to a request, and nothing while the switch is off. An answer holds 1,197 tokens at the median and 1,927 at most. No model call is added to a request that does not research. One that does makes at least one more.

**Unchanged.** Proposal, simulation, Review and the owner's signature, mainnet scope, fee gates and privacy. The tables hold no tenant, account or wallet, and no question is stored.

**One review round, three reviewers** (security, data and privacy, workflow). Confirmed in the code and fixed, each with a test:

- A short text in brackets could hang the web process, and a hostile page the worker. Both now take a time in proportion to the length.
- Taking a citation mark out could put a blocked address or link back together. Both are looked for once more in the final words.
- A rate of now worded without "APY", a yearly amount, a quote of two sentences and the person's own number could pass as documented.
- A page's title could carry an address into FloFi's own source line. A mark inside a drawn block was shown raw. A true figure could erase a reply that also read rates.
- A rule that did not change could be told as replaced, and a date that was missing stayed missing.

**Accepted.** `set_reply_language` still runs after a document. A second save of one document at the same moment fails and is tried again. An exact address is searched in every protocol's documents.

## 8. Activation

Nothing here was done. In this order:

1. Deploy this build to web, API and workers. **An older build refuses a database on schema 50.**
2. Back up the database.
3. On schema 49, with `DATABASE_MIGRATION_URL` set: `node apps/reference-dapp/backend/admin-cli.ts knowledge-migrate --tenant default`.
4. Run the updated [privilege policy](../deploy/DATABASE-LEAST-PRIVILEGE.md), which now requires schema 50.
5. Set `FLOFI_KNOWLEDGE=enabled` on the Railway worker. The first fill takes about two hours. The log says `knowledge.registered`, then `knowledge.ingested` with `ready` and `failing`.
6. When `ready` reaches `documents`, set `FLOFI_KNOWLEDGE=enabled` on Vercel and redeploy.

To stop, unset it. No extension, service or credential is needed.

## 9. The external reference files

Read as ideas. **No code of theirs was copied, translated or run.**

| Technique | Decision | Why |
| --- | --- | --- |
| Joining several queries by place (RRF), without weights | Adapted | Section 5 |
| Keeping the best result of each query | Adapted | A fact that one query finds is not lost |
| Cutting by section and sentence, neighbours, hashes, versions, no text twice, a budget of words | Adapted | Written for PostgreSQL. A neighbour is of the same document and version |
| Checking quotes and source data | Adapted | Extended to figures. Support is judged apart |
| Separate questions, Hit, Recall, MRR, nDCG, Complete, latency, questions without an answer | Adopted as method | On FloFi's own evaluation |
| Detection of exact codes | Replaced | Addresses by network, with their letter case, and never an amount |
| Rebuilding the whole index | Rejected | Only what changed is written |
| Embeddings, their normalization and integrity | Not applicable | None are used |
| Python, SQLite, LSA, PyTorch, scikit-learn, E5, a reranker, a separate CLI or MCP | Rejected | Excluded by the owner and not needed |

## 10. What is weak or was not checked

- No provider's model was run in the product, so whether it searches when it should is unknown.
- Search on Neon, and the worker against GitHub from Railway, were not run.
- FloFi's notes are checked by a person. Nobody is told when the original changes.
- Reviewers of the other affected domains (chat, channels, payments, wallet execution, infrastructure, frontend) were not called: the limit is three.

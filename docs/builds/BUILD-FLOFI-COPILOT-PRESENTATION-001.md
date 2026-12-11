# BUILD-FLOFI-COPILOT-PRESENTATION-001: rich AI replies, compact cookie notice, CoinGecko market tools for the agent

Status: candidate branch, PR open for owner review. Not merged. No transaction was submitted; no real model or public provider was called.

Exactly three improvements. The agent architecture, model reasoning and provider selection, streaming architecture, context and token
optimization, financial engine, workflow composition, simulation, review, execution, wallet authorization, reconciliation, protocol
integrations, networks, fees, MCP tool contracts, Telegram, Developer API, infrastructure, database schemas and the dashboard, editor and
navigation layouts are unchanged, apart from the minimal integration points listed below.

## 1. Rich rendering of AI replies in the Web Chat

- **Markdown.** An agent reply (`CopilotReply.agent`, carried to the chat as `ChatMessage.rich`) is rendered by
  `components/copilot-rich-text.tsx`: headings, bold, italic, strikethrough, ordered and unordered lists (one nested level), tables with
  alignment, separators, quotes, inline code and code blocks. It is parsed into React elements; no HTML string is rendered, so text the model
  writes can never become markup or script. FloFi's own deterministic messages are not marked and render exactly as before (`<p>`).
- **Links.** The existing server control stays: `withoutLinks` removes every absolute URL from a reply (anti-phishing). The renderer makes a
  link clickable only when it is a FloFi page (a relative path such as `/privacy`); anything else is shown as its words.
- **Streaming.** The same renderer draws every streamed snapshot. The server never streams a half-written visual block (it is cut until its
  fence closes), so a block appears only once complete and checked.
- **Visual blocks, chosen by the model.** A reply may hold fenced blocks in the `flofi` language with one JSON object each: `card`,
  `comparison`, `metrics`, `bar`, `line`, `progress`, `notice` (info, risk, highlight) and `actions`. There are no templates and no routing:
  the instructions describe the vocabulary (`WEB_PRESENTATION` in `server/copilot-agent.ts`) and the model decides whether a picture helps.
- **Grounded figures (`domain/copilot-visuals.ts`).** On the web, `groundedVisuals` keeps a block only when its shape is valid (closed
  vocabulary, exact keys, bounded strings without `<`/`>`, finite numbers) and **every number in it is one FloFi already has in the
  conversation**: a tool result of this turn, the person's own words, FloFi's context card, or a block FloFi checked earlier. The tolerance is
  0.5% (rounding); a share written as a fraction or a percentage of the same figure counts as that figure. A block with any other number is
  dropped whole, so a chart is never drawn from a figure FloFi did not read. `null` is shown as "not available". Chat channels (Telegram,
  WhatsApp) get no blocks at all (`withoutVisuals`).
- **Logos.** Named, never linked: an asset by symbol (and exact Solana mint, kept only if the reply's address check kept it) through the
  existing `TokenBrandIcon`; a protocol through `ProtocolBrandIcon` (the landing's reviewed local marks for Aave, Jupiter, Orca and Uniswap,
  else a generated monogram). No image URL is accepted.
- **Quick actions.** An `actions` block renders the chat's existing answer-button style. Pressing one sends exactly its label as the person's
  next message through the existing send path: the same as typing it, through the same conversation, workflow and review. A bare
  confirmation ("yes", "ok", "go", "sim", "confirm", "approve", "sign", "execute"…) is refused as a label. No capability or execution path
  was added.
- **Reply length.** The web display bound is 6,000 characters (was 4,000) to leave room for blocks; the transcript bound (2,000) is unchanged.
- **Theme.** `copilot-rich-text.module.css` uses the V2 Design System tokens inside the V2 frame and the existing tokens elsewhere, so light
  and dark follow the page. Tables and comparisons scroll inside their frame on narrow screens.

## 2. Compact cookie notice

- `components/cookie-notice.tsx`: a small card fixed at the bottom right (16 px; 12 px margins on a phone), no backdrop, no modal, no
  full-width banner, under the product's own dialogs. Concise text, links to the existing **Privacy Policy** (`/privacy`) and its Cookies
  section as the **Cookie Policy** (`/privacy#privacy-10`; FloFi has no separate cookie page), and **Reject all** / **Accept all**.
- The answer is kept in a versioned first-party cookie (`domain/cookie-choice.ts`: `flofi_cookie_choice=1.ACCEPTED|1.REJECTED`, a year,
  `Path=/`, `SameSite=Lax`, `Secure` over HTTPS), as the Privacy & Memory notice keeps its answer. The root layout does not render the
  notice for a visitor who answered (no flash); the browser checks again after loading. Never on the embedded card entry frame.
- What the choice governs, honestly: FloFi sets only the cookies it needs (session, language, these answers) and none for advertising. No
  optional measurement exists in the code today, so "Accept all" enables nothing new yet; any future optional measurement must check the
  answer first.
- Browser suites visit as a returning visitor who already answered (`answeredCookieNotice` in `e2e/app-origin.ts`), so no suite's controls
  are covered by the card; `e2e/cookie-notice.spec.ts` starts without it.

## 3. CoinGecko Market Intelligence for the agent (native tool calling)

Production bug: the agent replied that FloFi does not show volume rankings or real-time market data, because the web agent had no market
tool. The questions the deterministic CG-004 router recognizes were already answered by FloFi; anything else reached a model without the data.

- `server/copilot-market-tools.ts` exposes `discover_solana_tokens`, `research_solana_token` and `compare_solana_tokens` to the web agent.
  **No second integration**: the inputs are the MCP's own `MarketSchemas` (CG-007), the reads are the deployment's existing CG-002 / CG-003
  services (`deploymentMarketPort`), and the outputs are the MCP's own builders (`discoveryOutput`, `researchOutput`, `comparisonEntry`).
  Coverage (`PROVIDER_FILTERED` / `LOCAL_SAMPLE` / `UNFILTERED_LIST` with its meaning), pool-level versus token-level figures, retrieval time,
  stale and degraded flags, plan limits (`PLAN_REQUIRED` sections) and exact mints reach the model as they reach an MCP client. Only the
  MCP-specific notes (compose_strategy, request_user_approval) are replaced by the chat's own; a trending result adds that trending is
  CoinGecko's rank, not an order by volume.
- Agent-specific bounds: discovery returns 10 pools by default (20 at most); outputs stay within 24 KB by listing fewer pools or shortening
  lists, always saying so (`shown`, a note). 20 s per read.
- **Limits.** Every read is admitted first by the chat's own market limits (per client, then the deployment's shared budget) at the most
  CoinGecko requests it can make (`marketDiscoveryCost`, `marketResearchCost`, moved unchanged from the chat's action so both charge the
  same). A refused read answers `MARKET_REQUEST_LIMITED` and asks nothing upstream. Failures are closed codes (`MARKET_DATA_<reason>`,
  `MARKET_TOKEN_NOT_FOUND`, `MARKET_REQUEST_INVALID`); no key, header or upstream text appears.
- **Shared architecture.** One set of function definitions for OpenAI and Anthropic (the existing provider translation). They join the
  shared toolkit only through a new optional port (`CopilotToolPorts.market`) that `webAgentTurn` adds; Telegram, WhatsApp, Channel Core and
  the interpreter offer exactly the tools they offered before. The tools are in the turn's tool list from its first round, so the list never
  changes mid-turn (Anthropic, PR #286).
- **Instructions (minimal).** One rule: Solana market data comes from these tools when they are offered; use them instead of saying FloFi
  cannot show it, and report coverage (trending ≠ volume ranking; pool ≠ token totals; a sample is not the whole market), retrieval time and
  what was unavailable. The mint rule now also allows a mint a FloFi tool returned (one symbol can be several tokens).
- **Not changed (decision for review).** The deterministic CG-004 router still answers the market questions it recognizes before the agent,
  and CG-005 market execution keeps relying on its listed tokens. Moving those questions to the agent would change the market execution path,
  which is outside this build.
- Read only: nothing here composes, simulates, signs or submits. A market token becomes a workflow step only through FloFi's existing
  authoring, simulation and the owner's review.

## 4. Verification

- Unit: `domain/copilot-visuals.test.ts` (vocabulary, refusals, grounding, streaming cut, channels), `server/copilot-presentation.test.ts`
  (scripted agent turns: market tools offered on the web, grounded block kept, ungrounded dropped, no half-written block streamed, no block
  in a channel), `server/copilot-market-tools.test.ts` (real CG-001 provider and CG-002/CG-003 services over fixture HTTP: contracts, coverage,
  pool-level notes, volume screen, limits before upstream, invalid arguments, not found and unavailable codes, size trimming, toolkit
  wiring), `components/copilot-rich-text.test.tsx` (Markdown, links, no markup, every block, quick actions, formatting, plain FloFi
  messages), `domain/cookie-choice.test.ts`, plus assertions added to the agent and persistence suites.
- Browser, local, loopback only (`next dev` with a placeholder key; the browser's `/api/copilot/agent` request answered by a scripted NDJSON
  stream, so no model or provider was called): desktop 1440×900 light and dark and phone 390×844. No raw Markdown left, all seven visual block
  types rendered, the FloFi link clickable, no horizontal overflow, a quick action sent its label as the next message. Cookie notice: 16 px
  from the right and bottom on desktop, 12 px margins on a phone, the answer kept after reload, Portuguese copy.
- CI: `e2e/cookie-notice.spec.ts` added to the `default-product-2` browser profile (recorded in `scripts/test_ci_optimization.py`).
- Not proven here: how real models use the visual vocabulary and the market tools (no real-model evaluation was run, by the owner's scope),
  and live CoinGecko answers in production.

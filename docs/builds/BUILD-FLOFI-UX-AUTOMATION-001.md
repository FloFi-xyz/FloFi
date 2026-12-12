# BUILD-FLOFI-UX-AUTOMATION-001: chat UX refinements and working automations

Status: candidate branch, PR open for owner review. Not merged. No transaction was submitted, no real model was called and no production
configuration was changed. The production configuration changes below are proposed for owner approval.

Exactly the seven owner-approved improvements. The agent architecture, model and provider selection, streaming architecture, PR #285
performance work, financial engine, workflow composition and execution, simulation, wallet authorization and custody, reconciliation, protocol
integrations, networks, assets, fees, MCP contracts, Telegram, Developer API, the PR #287 cookie notice and the dashboard, landing, navigation
and Editor layouts are unchanged.

## 1. Percentage and amount spacing

The V2 conversation draws suggested answers as `inline-flex` buttons with no gap, so "25%" and "0,360446 USDC" touched. One rule in
`appv2/editor.module.css` adds a 6px gap to the amount shortcut buttons only (`.chat-action.amount-shortcut`). Calculations, precision,
rounding, selection and the responsive grid are untouched.

## 2. Plan card association with its message

- **Root cause.** The V2 plan card (`CopilotPresentation.after`, one live element holding the stage and its footer) was always drawn after the
  last message, so any later answer, even about something else, appeared above it. A workflow with no steps still got a card when a stage
  other than Create was selected.
- **Fix.** The conversation marks the FloFi message of the turn in which the plan changed (`ChatMessage.plan`): its content (workflow or
  revision), a step forward in its lifecycle (simulated and reviewed, executing, finished; `planStage` in `state/flofi-conversation.ts`) or the
  stage the V2 editor shows. The last appended message is tracked synchronously, because FloFi's confirmation is appended before the render
  that shows the change; while the person's message is still the last one, FloFi's next message carries the mark. The panel draws the card
  before the person's next message after the latest marked turn, else at the end, as before (`planCardPlace`). A question FloFi closes because
  the person asked something else, or a Review that lapses, is not a step forward and marks nothing.
- **Reload and history.** The mark is kept with the message (`storedMessage` accepts `plan: true` on FloFi's messages only), so a reload or a
  reopened conversation draws the card where it was. Messages read back as history are never marked again (a plan hydrated after a reload
  changes nothing).
- **Empty plans.** No card for a workflow with no steps, unless an execution of it is being followed (Execute keeps its records).
- When a stage opens, the conversation scrolls to the card, not blindly to the bottom.
- Nothing about simulation, review, execution, reconciliation or authorization changed; an existing workflow is never reset by a change of topic.

## 3. Chat typography

Measured in the browser before the change: the person's words and FloFi's plain answers 15px/22.5px, agent paragraphs 14px/21.7px (the older
chat's `.copilot .message p { font-size: 14px }` reached the rich reply's paragraphs), table cells 13.95px, table headers 12.8px, and the
automation proposal's title 17.55px. Now, in the V2 conversation: every reply paragraph and list item 15px/1.5 (streaming, completed and
restored alike), rich tables 14px with 13px headers, and the chat automation proposal reads like the conversation's other cards (title
16px/600 like a Review step, rows like the compact Review). Headings keep their hierarchy. FloFi's plain multi-line answers keep their line
breaks (`white-space: pre-line`). Verified desktop light and dark and 390×844.

## 4. Automation conversational context

- **Root cause (the attached conversation).** The model carried the schedule across turns, but FloFi grounded the model's draft only against
  the open request's own lines, and the weekday and frequency only in one exact accented phrase ("todo sábado", "toda semana"). The first
  message ("compra recorrente de sol toda sábado as 12:00") was answered as an aside, which closes the request, so its words never counted;
  "toda sábado" (gender), "sabado" (no accent) and "por semana" were not recognized; each refusal spent the clarification budget until the
  request ended. Only the isolated line "sábado" after "toda semana" matched.
- **Fix, without a phrase router.** The model's draft now carries `frequency`, `weekday` and `timezone` (it reads them from the whole
  conversation, the latest change winning: "muda para domingo", "prefiro às 15h", "faz isso diariamente"). FloFi only checks that each value is
  the person's own: their words in this conversation (their earlier messages and the open request) name it, in any usual spelling (accents,
  plurals, "toda/todo/cada", "aos", 12h, 15h30, 3pm, meio-dia). A weekly schedule still needs the person's own sign that it repeats (a weekly
  word, "every/toda Saturday", a plural, "recorrente"); an excluded weekday, an unsupported rhythm ("a cada duas semanas") or two weekdays in the
  latest schedule message are asked, never narrowed. A value the person never stated is still refused. With no frequency from the model, the
  person's words alone decide when they say one thing. The agent's tool description asks it to fill every field from the whole conversation.
- **Intentional test change.** `copilot-automation.test.ts` asserted that a later "Buy ETH every day" could not reuse values from an earlier,
  already proposed request. By the owner's instruction those values are not asked again; the assertion now checks that a value the person
  never stated (25) is still refused.
- Explicit confirmation before creating an automation is unchanged.

## 5. Automation time zone

- **Finding.** The web chat sends the browser's own time zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`) and the proposal used it;
  nothing in the code derives a zone from the language. "America/Sao_Paulo" in the attached proposal is the zone that browser reported.
- **Fix.** An explicitly requested zone is respected: the draft's `timezone` (IANA, validated) is used when the person's words ask for it (the
  zone id, its place, a distinctive word of its English or Portuguese name such as "Brasília" or "Portugal", or a cue such as "horário de",
  "fuso", "UTC"); otherwise the device's zone. It stays through later turns (the model carries it), is persisted with the rule and shown in the
  proposal. The scheduler already follows the rule's IANA zone, including daylight saving (`automations/schedule.ts`, unchanged).

## 6. Automations in production

- **Root cause of the disabled button (code).** The chat proposal was created for the plan's wallet. In the attached session that was the EVM
  wallet (0x… on Base), while a SOL purchase on Solana is a Solana swap that only a Solana wallet can own: the API marks that route not
  executable for an EVM owner (`AUTOMATION_WALLET_NAMESPACE_MISMATCH`), and the card showed one generic sentence for every cause ("This action
  is not enabled on this deployment").
- **Fix.** The chat proposal now belongs to the wallet of its route's kind (`automationWalletKind`): the Solana session for a Solana route, the
  EVM wallet for Base or Ethereum, with that wallet's own session proof. With that kind of wallet not connected, the card says which one to
  connect. A route the deployment does not hand off states the server's own reason (`ERROR_TEXT`, for example "Real-funds automations are
  disabled on this deployment"). The server re-verifies the owner and every limit on create, as before. After creation the card says where the
  automation is listed (the Automations page acts for the wallet selected in the wallet selector).
- **Production configuration (read as variable names and startup logs only; no value was read).** The API logs `automation.api_enabled`
  and the worker `automation.worker_enabled` (scheduler on). The worker has `FLOFI_AUTOMATION_CHAINLINK_FEEDS` and
  `FLOFI_AUTOMATION_CHAINLINK_RPC_URL`; the API has neither. Because the API's configuration is valid, its `FLOFI_AUTOMATION_PRICE_SOURCE` must
  be off (chainlink without feeds would fail its startup check), so price alerts, price-triggered purchases and daily watches of ETH, BTC and
  SOL cannot be created (`PRICE_ASSET_NOT_OBSERVABLE`). Scheduled purchases do not need a price source.
- **Proposed changes, not applied (owner approval required), Railway project `enthusiastic-illumination`, environment `production`, service
  `flofi-api` only:**
  - `FLOFI_AUTOMATION_PRICE_SOURCE=chainlink`
  - `FLOFI_AUTOMATION_CHAINLINK_FEEDS=${{flofi-worker.FLOFI_AUTOMATION_CHAINLINK_FEEDS}}` (the worker's verified Base mainnet feeds, by reference)
  - `FLOFI_AUTOMATION_CHAINLINK_RPC_URL=${{flofi-worker.FLOFI_AUTOMATION_CHAINLINK_RPC_URL}}`
  - `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS=base,ethereum,solana`: the mainnet networks of the existing routes (USDC ⇄ WETH on Base and
    Ethereum, USDC ⇄ SOL on Solana). The variable exists; its current value was not read. If it already lists these networks, leave it.
  No other variable changes. The API restarts with the change; its log must say `automation.api_enabled` again.
- The execution boundary is unchanged: creating an automation authorizes no spending; each occurrence still needs a fresh simulation, Review,
  explicit approval and the owner's wallet signature; delegated execution stays retired.

## 7. Native chat responses

- **Root cause.** CG-004's market answers (web only) were written as lines joined by line breaks and drawn as one plain paragraph, so ten
  numbered entries with mints, volumes and prices ran together. The list always held up to ten rows (`MARKET_ROWS`), whatever was asked.
- **Fix.** Those answers are now FloFi's own Markdown, drawn by the PR #287 renderer (`CopilotReply.markdown` → `ChatMessage.rich`):
  - a discovery is a heading, a table of the rows (token and shortened mint, 24h volume, 24h change, liquidity, pool; FDV, market cap or pool
    age only when the question was about them), then the notes;
  - research shows the full mint in its heading, token-level figures as a list and the pools read as a table;
  - a comparison is one column per token and one row per figure.
  Pool-level versus token-level, trending versus volume ranking, sample versus network-wide coverage, sources, retrieval time and the
  "not a recommendation" notice are kept. CoinGecko's names are escaped (`markdownText`), and the renderer now honors standard backslash
  escapes, so a name is always text, never formatting, a link, a table column or a visual block. The full mints stay in the conversation for
  follow-ups ("research the 2nd") and any supported operation.
- **Requested counts.** "os 5 tokens", "top 3" or "cinco moedas" next to what is listed shows that many rows (at most ten, the provider view
  FloFi reads) and only those can be referred to; fewer matches are said ("Only 4 matched among the pools read; you asked for 8"), and nothing
  is invented.
- FloFi's other plain answers keep their line breaks. The agent remains free to present its own replies.

## Verification

- Focused suites (new and updated): automation grounding and the attached conversation's reproduction, the acceptance examples and the time
  zone rules; the conversation's plan marks (chat change, side answer, Review, hydrated history); the panel's card placement; the stored
  mark; market tables, counts and escaping; renderer escapes; the proposal's server reasons.
- Browser, local `next dev` with scripted agent replies (loopback only): the card stays with its turn after an unrelated question; the
  typography measurements above; a weekly SOL proposal shows "Every Saturday at 12:00 (Europe/Lisbon)" with the browser's zone set to Lisbon and
  asks for the Solana wallet when none is connected; market tables render without raw Markdown and without page overflow on desktop and
  390×844 (a wide table scrolls inside its own frame); light and dark.
- Gates: see the PR for `pnpm check`, governance and certification results.

## Limitations

- Real-model behavior with the new draft fields, the live CoinGecko answers and an end-to-end automation in production were not exercised
  from this build; they need the production acceptance test after the configuration change.
- The Automations page lists rules for the wallet selected in the wallet selector; a Solana automation is listed with the Solana wallet
  selected.
- Timezone grounding accepts the model's zone when the person's words carry an explicit time-zone cue; the proposal always shows the zone for
  review before creation.

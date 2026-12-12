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
  stage the V2 editor shows. The last appended message is tracked synchronously (FloFi's confirmation is appended before the render that shows
  the change) and marked at once; FloFi's next message of that turn is written with the mark too, so the account history, which appends each
  message once, keeps it; the person's next message ends the turn. The conversation is one flat keyed list, so the card is moved, never
  remounted, when its place changes (the stage it holds keeps its state). The panel draws the card
  before the person's next message after the latest marked turn, else at the end, as before (`planCardPlace`). A question FloFi closes because
  the person asked something else, or a Review that lapses, is not a step forward and marks nothing.
- **Reload and history.** The mark is kept with the message (`storedMessage` accepts `plan: true` on any message, the person's own included:
  it is the turn's latest message until FloFi answers), so a reload or a reopened conversation draws the card where it was. A mark added to
  messages already kept does not extend this tab's 24-hour retention. Messages read back as history are never marked again (a plan hydrated after a reload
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
- **Fix, without a phrase router.** The model's draft now carries `frequency`, `weekday` and `timezone` (it reads them from the conversation,
  the latest change winning: "muda para domingo", "prefiro às 15h", "faz isso diariamente"). FloFi only checks that each value is the person's
  own. The schedule's weekday, time and time zone may come from the person's messages since FloFi's last proposal (so the aside answered
  before the request opened counts); the asset, side, amount, network and conditions come only from the open request, or, for a change to the
  proposal FloFi just showed (not a new request, by the rule `rescheduleDraft` already uses), from that proposal's own values. No copy of the
  person's words is kept in the conversation state for this. A request FloFi already proposed lends nothing to a new one, and an aside never
  lends an amount ("quanto vale 1000 USDC?") or a generic sign of recurrence ("pode repetir?"); "toda/every Saturday" names its own weekday. Spellings: accents, plurals,
  "toda/todo/cada", "aos", 12h, 15h30, 3pm, meio-dia. A weekly schedule still needs the person's own sign that it repeats (a weekly word,
  "every/toda Saturday", a plural, "recorrente"). The latest message that states a schedule or a time is the schedule: a value the model kept
  after the person changed it is asked again, as are "Monday and/or Tuesday", "every day except Sunday" and unsupported rhythms ("a cada duas
  semanas"). Exclusions (an excluded weekday, a rhythm, test-network words, a trade word in a watch request) are read from the latest message
  or the open request, so an earlier word never blocks a request for good. With no frequency from the model, only the open request's words
  decide. A value the person never stated is still refused. The agent's tool description asks it to fill every field from the conversation.
- Explicit confirmation before creating an automation is unchanged.

## 5. Automation time zone

- **Finding.** The web chat sends the browser's own time zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`) and the proposal used it;
  nothing in the code derives a zone from the language. "America/Sao_Paulo" in the attached proposal is the zone that browser reported.
- **Fix.** An explicitly requested zone is respected: the draft's `timezone` (IANA, validated) is used only when the person's words name that
  zone (its id; a common English or Portuguese name of its place such as "Lisboa" or "Tóquio"; its place or localized name as a time, "horário de
  Lima", "New York time"; its abbreviation; "UTC"/"GMT" for UTC). A mere mention of time zones ("no meu fuso") keeps the device's zone, and
  Etc/GMT±N zones, whose signs are inverted, are refused. It stays through later turns (the model carries it), is persisted with the rule and shown in the
  proposal. The scheduler already follows the rule's IANA zone, including daylight saving (`automations/schedule.ts`, unchanged).

## 6. Automations in production

- **Root cause of the disabled button (code).** The chat proposal was created for the plan's wallet. In the attached session that was the EVM
  wallet (0x… on Base), while a SOL purchase on Solana is a Solana swap that only a Solana wallet can own: the API marks that route not
  executable for an EVM owner (`AUTOMATION_WALLET_NAMESPACE_MISMATCH`), and the card showed one generic sentence for every cause ("This action
  is not enabled on this deployment").
- **Fix.** The chat proposal now belongs to the wallet of its route's kind (`automationWalletKind`): the Solana session for a Solana route, the
  EVM wallet for Base or Ethereum, with that wallet's own session proof. With that kind of wallet not connected, the card says which one to
  connect, and the card names the wallet that will own the rule before Create; follow-ups about an automation created in the conversation
  ("muda para domingo") read that same wallet's rules. A route the
  deployment does not hand off states the server's own reason (`ERROR_TEXT`, for example "Real-funds automations are
  disabled on this deployment"). The server re-verifies the owner and every limit on create, as before. After creation the card says where the
  automation is listed (the Automations page acts for the wallet selected in the wallet selector).
- **Production configuration (read as variable names and startup logs only; no value was read).** The API logs `automation.api_enabled`
  and the worker `automation.worker_enabled` (scheduler on). The worker has `FLOFI_AUTOMATION_CHAINLINK_FEEDS` and
  `FLOFI_AUTOMATION_CHAINLINK_RPC_URL`; the API has neither. Because the API's configuration is valid, its `FLOFI_AUTOMATION_PRICE_SOURCE` must
  be off (chainlink without feeds would fail its startup check), so price alerts, price-triggered purchases and daily watches of ETH, BTC and
  SOL cannot be created (`PRICE_ASSET_NOT_OBSERVABLE`). Scheduled purchases do not need a price source.
- **Proposed change A, not applied (owner approval required): price alerts and daily watches.** Railway project `enthusiastic-illumination`,
  environment `production`, service `flofi-api` only:
  - `FLOFI_AUTOMATION_PRICE_SOURCE=chainlink`
  - `FLOFI_AUTOMATION_CHAINLINK_FEEDS=${{flofi-worker.FLOFI_AUTOMATION_CHAINLINK_FEEDS}}` (the worker's verified Base mainnet feeds, by reference)
  The API only reads from this which assets are observable; it never queries a price (`docs/deploy/AUTOMATIONS.md` §2; the display-only USD
  estimates run on Vercel), so no RPC URL is needed on the API and the worker's keyed RPC is not shared. No other variable changes. The API
  restarts; its log must say `automation.api_enabled` again.
- **Proposed change B, a separate owner decision: real-funds proposals.** `FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS=base,ethereum,solana` on
  `flofi-api`: the mainnet networks of the existing routes (USDC ⇄ WETH on Base and Ethereum, USDC ⇄ SOL on Solana). The variable exists; its
  current value was not read. If it already lists these networks, nothing changes. Without `solana` listed, a Solana purchase still shows
  "Real-funds automations are disabled on this deployment". `docs/deploy/AUTOMATIONS.md` §7 asks for the owner's explicit decision and the legal
  review Channels and MCP require before listing mainnet networks.
- The execution boundary is unchanged: creating an automation authorizes no spending; each occurrence still needs a fresh simulation, Review,
  explicit approval and the owner's wallet signature; delegated execution stays retired.

## 7. Native chat responses

- **Root cause.** CG-004's market answers (web only) were written as lines joined by line breaks and drawn as one plain paragraph, so ten
  numbered entries with mints, volumes and prices ran together. The list always held up to ten rows (`MARKET_ROWS`), whatever was asked.
- **Fix.** Those answers are now FloFi's own Markdown, drawn by the PR #287 renderer (`CopilotReply.markdown` → `ChatMessage.rich`):
  - a discovery is a heading, a table of the rows (token and mint, 24h volume, 24h change, liquidity, pool age, pool; FDV or market cap when
    the question was about them; pool age left out only for a screen by other figures), then the notes. Mints are shortened, except in the
    list of a name's matches (a search, or a pick to research one) and whenever two rows share a symbol or a shortened mint, where they are
    shown in full;
  - research shows the full mint in its heading, token-level figures as a list and the pools read as a table;
  - a comparison is one column per token and one row per figure.
  Pool-level versus token-level, trending versus volume ranking, sample versus network-wide coverage, sources, retrieval time and the
  "not a recommendation" notice are kept. CoinGecko's names are escaped (`markdownText`), and the renderer now honors standard backslash
  escapes, so a name is always text, never formatting, a link, a table column or a visual block. The full mints stay in the conversation for
  follow-ups ("research the 2nd") and any supported operation.
- **Requested counts.** "os 5 tokens", "top 3" or "cinco moedas" next to what is listed shows that many rows (at most ten, the provider view
  FloFi reads) and only those can be referred to; fewer results are said ("Only 4 results are available among the pools read; you asked for
  8"), and nothing is invented. An article, a time, a share or a filter's number is no count ("pesquise um token chamado BONK", "as 12:00",
  "top 3%", "more than 3 pools"), and the list of a name's matches is never shortened (tokens can share a name; FloFi never picks one).
- **Tables.** A comparison's first column is row headers; a table wider than the reply scrolls inside a region the keyboard can reach. Long names
  are shortened in tables only (research shows them in full).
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

## Intentional test changes

- `copilot-automation-proposal.test.tsx`: a route the deployment does not hand off now shows the server's reason ("Real-funds automations are
  disabled on this deployment") instead of the generic sentence.
- `market-intelligence-chat.test.ts`: assertions follow the Markdown format (a table row per token with its shortened mint; the full mint in
  research and in the conversation's list).
- `e2e/market-intelligence.spec.ts` and `e2e/market-monitoring.spec.ts`: the browser journeys read the same answers as tables. A list where
  two rows share a symbol (the harness's two WOJAK mints) shows every full mint, and the journeys check each `Symbol · mint`; a list without
  such a collision shows `DezX…B263`-style mints and the note pointing to research, which still shows the full mint in its heading. Filters,
  coverage, pool-level and token-level wording, the refusal to pick a shared symbol and the read-only checks are unchanged.
- `e2e/market-monitoring.spec.ts`: the conditional Solana swap proposed to an owner with only an EVM wallet now asks for the Solana wallet
  ("Connect your Solana wallet to create this automation…") instead of the generic "This action is not enabled on this deployment."; Create
  stays disabled and no second rule is written, as before.

## Limitations

- Real-model behavior with the new draft fields, the live CoinGecko answers and an end-to-end automation in production were not exercised
  from this build; they need the production acceptance test after the configuration change.
- The Automations page lists rules for the wallet selected in the wallet selector, and the stages' automation notice follows the plan's wallet;
  a Solana automation is listed with the Solana wallet selected.
- A plan mark added to a message the account history already holds reaches it through FloFi's next message of that turn; if FloFi writes none
  before the person's next message, a conversation reopened from the account history places the card at the previous mark (this tab's copy
  is exact).
- Timezone grounding accepts the model's zone when the person's words carry an explicit time-zone cue; the proposal always shows the zone for
  review before creation.

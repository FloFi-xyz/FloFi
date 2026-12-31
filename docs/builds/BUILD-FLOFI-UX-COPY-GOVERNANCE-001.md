# BUILD-FLOFI-UX-COPY-GOVERNANCE-001

V2 copy review against `b05832a9`, including UFA-008 and the MCP host fix.
[Editorial guide](../engineering/UX_COPY.md) · [Screenshots](evidence/ux-copy-governance-001/)

## Inventory

The table measures **62 changed message pairs in 14 groups**, 61 distinct English
keys. Login and Settings share an account notice. Each cell gives words and
characters, before → after. Words are whitespace-separated, characters include
spaces and template slots. Counts use the English literals and corresponding
PT-BR catalog values, once per changed message per group. These are source
counts, including conditional states, independent of visit frequency. They
exclude code-only fallbacks, hidden duplicates, generated replies and unchanged
text. The editor group includes V2 replacements of existing service messages.
The verification notice is counted once under saved plans even when reused.

| Group | EN words/chars | PT-BR words/chars |
| --- | --- | --- |
| Start, Chat, saved shortcuts | 120/690 → 84/519 | 118/682 → 94/561 |
| Tour and Canvas onboarding | 51/312 → 35/227 | 53/321 → 41/251 |
| Login | 29/179 → 20/123 | 31/193 → 18/116 |
| Wallets, settings, privacy, notifications, Telegram | 144/854 → 104/664 | 146/903 → 107/708 |
| Agents and assistant setup | 71/445 → 48/312 | 72/442 → 46/308 |
| Token picker | 8/60 → 7/42 | 8/65 → 7/37 |
| Editor, simulation, Review, execution, recovery | 173/1122 → 108/811 | 186/1239 → 129/918 |
| History | 26/162 → 16/101 | 26/170 → 20/119 |
| Saved plans and wallet verification | 60/307 → 43/242 | 55/318 → 42/259 |
| Portfolio | 45/274 → 25/187 | 48/309 → 27/205 |
| Bitcoin overview | 14/71 → 8/59 | 13/77 → 10/72 |
| Market Insights | 25/154 → 15/106 | 31/183 → 18/120 |
| Automations | 7/47 → 4/33 | 8/60 → 3/30 |
| Guardians | 7/47 → 4/31 | 7/52 → 3/29 |
| Total | 780/4724 → 521/3457 | 802/5014 → 565/3733 |

Word counts fell 33.2% in English and 29.6% in Portuguese for these pairs.
The 13 messages originally over 15 English words went from 282 to 202 words
in English and 270 to 215 in Portuguese. The subset includes financial and
privacy disclosures. No product-wide reduction is inferred.

### Availability and verification messages

A second pass followed the imports of `/app` and `/login`. It found 67 more
messages that explained a disabled feature by “deployment”, “this server” or
“app instance” (56) or a result by “reconciled” (11). They are outside the table.
EN 737 words/4731 characters → 497/3418. PT-BR 823/5336 → 526/3663.
Two Copilot availability replies were shortened in both languages as well.

`CONCISE_TEXT` reached only the editor. `AppV2Locale` applies it now, so
Portfolio, Settings, Automations, Saved plans and login use the same wording.
Codes, conditions and the product catalog stay as they were.

## What changed

- “Say it in one sentence. FloFi builds the steps and simulates. Nothing happens
  without your signature.” → “FloFi simulates your plan. Nothing runs without
  your signature.”
- “Verificando o status” → “Resultado ainda não confirmado” for an uncertain
  result. A paused flow remains unfinished. No retry is inferred.
- “Guardians are not available on this deployment.” → “Guardians are unavailable
  here.” The measured set drops 21 uses of deployment and three of reconciliation.
- Three duplicate explanations addressed. Start keeps one recovery instruction,
  the assistant guide carries its own signature notice while open, and a Review
  blocker omits the body when the translated heading already says it.
- Public approvals now explain missing links, wrong account context, unknown
  status and unconfirmed sharing changes. Unknown market errors no longer
  print their code. An asset without a price says why in plain words. Diagnostic
  codes stay in their existing data paths. No new advanced disclosures.
- The separate Chat and Canvas retain their own context. Swap and bridge card
  details, liquidity positions, payment schedules, lending limits, external and
  embedded wallet choices, execution progress, refunds and signature controls
  retain their underlying facts. Real funds, simulation limits and fee shortfalls
  stay visible. Keep names like CoinGecko, Bitcoin, Cloak and MCP where users
  need to identify the service, asset or connection. No unit conversions.
- No new chat capability. The build changes presentation and review tooling.
  It leaves UFA-008 routing, providers, calculation, storage, authorization,
  transaction submission and recovery decisions untouched.

## Reviews

Codex reviewers ran before the first commit. The eight must-review specialists
and the wallet boundary then reviewed `80feaaf2`. Workflow had no findings. The
others reported 23, with repeats. All were confirmed in source and fixed: definite approval refusals
shown as unconfirmed, a sign-in error that could deny an open session, a daily
watch that lost its reason, a Portuguese line that claimed all funds were in
the wallet, a guard rule that refused a repeated placeholder, and wording.

## Costs and limits

Both production builds emitted 215 static JavaScript files. Their combined
size changed from 16,724,550 to 16,732,203 bytes (+7,653). Gzip per file
changed from 5,170,820 to 5,173,109 bytes (+2,289). This measures the whole
static output, not a single visit. The guard ran locally in about 0.02 s on
this diff. No new dependencies, network requests or CI jobs.

Screenshots use loopback Chromium and fixtures. The initial capture predates
the base refresh (`90d0ea55`). Neither merge changed the pictured V2 components.
The size comparison uses the refreshed base. Conditional text, dynamic
responses and the presence of feedback across independent surfaces still need
human review. Device screen readers, physical keyboards on phones, live models,
hosted providers and real transactions are outside the local evidence.

Wording left as is: `/approve` and `/mcp/approve` still show “reconciled” in the
run panel, because they use the product catalog. `/__engineering`, testnet
panels and the FloFi Wallet window were not edited. Shared components changed
their wording in the rollback shell too. A few automation reasons composed
outside the page’s translator still say “deployment”, and so do the Telegram
and WhatsApp replies. A chat
card shown in another language than the page keeps the longer wording.

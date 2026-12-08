# FloFi V2 official release: V2 is the application at `/app`

Owner-authorized on 2026-12-07. FloFi V2 (PR #274, Builds 01–14) stops being a presentation reviewed beside the product and becomes the
product. This page records what changed for the release, how the routes behave, and how to roll back.

## Routes

| Address | Behaviour |
| --- | --- |
| `/app`, `/app/workflows`, `/app/automations`, `/app/agents`, `/app/dashboard`, `/app/dashboard/runs/<id>`, `/app/credentials`, `/app/passkeys`, `/app/privacy` | FloFi V2, served by these routes themselves. No redirect and no rewrite. |
| `/app/v2` and every address under it | `307` to the same page under `/app`, query kept (the browser keeps the fragment). Never served. |
| `/login`, `/onboarding/*`, `/account/*` | Unchanged. A sign-in returns to `/app` (or to the `/app/...` page it was started from). |
| `/approve`, `/connections`, `/mcp/approve` | Unchanged: the existing approval and connections pages, with the workspace they always had. Their links into `/app/...` open V2. |
| `/api/*`, `/oauth/*`, `/.well-known/*`, MCP, Telegram, WhatsApp, Developer API | Unchanged. Links they send (`/approve`, `/app/dashboard/runs/<id>`) keep working. |

How: `/app` and `/approve` share one layout (`src/app/(product)/layout.tsx`), as before V2. That layout now draws every `/app` page with V2's
presentation of the workspace and the other pages with the previous one (`src/appv2/surface.tsx`, by the browser's address); V2 no longer has
a route group of its own. Every `/app` page is never framed and never cached (`next.config.ts`, `src/proxy.ts`), as V2's routes were under
`/app/v2`.

## What did not change

One workspace, engine, wallet layer, orchestration, server and database for both presentations. No migration ships with this release: the
build still ships schema 28 with the certified forward migrations 29–42, so it serves the production ledger as it is. Conversation history
(0042) stays dark until its own owner-run activation ([RELEASE-CONVERSATION-HISTORY-0042.md](RELEASE-CONVERSATION-HISTORY-0042.md)); until
then Recentes lives in the page of the current visit.

## Rollback

In order of preference:

1. **Previous deployment.** Promote the previous production deployment in Vercel (Instant Rollback). It serves the previous build as it was
   (legacy `/app`, V2 unknown). No database step: this release applies no migration. The Railway API and worker need no rollback for a
   presentation problem; if they must follow, redeploy their previous deployment.
2. **Rollback switch, same build.** Set `FLOFI_APP_SURFACE=legacy` on the Vercel production environment and redeploy. The layout then
   renders the previous presentation alone on every page, exactly the tree it rendered before the release, with the framing rule it always
   had. Nothing is rewritten or redirected. Everything else of the release stays. Remove the variable and redeploy to return to V2.
3. **Revert.** Revert the merge commit on `main` through a pull request and let certification run.

The switch is also what the browser certification uses: every browser suite's server sets `FLOFI_APP_SURFACE=legacy`
(`e2e/app-origin.ts`), so the suites certify the shared engine and exactly the surface the switch restores. V2's presentation is covered by
its unit and component suites (`src/appv2`) and by Staging acceptance; no browser profile drives it yet.

## Configuration this release needs in production

| Variable | Where | Note |
| --- | --- | --- |
| `COINGECKO_API_KEY`, `COINGECKO_API_PLAN` | Vercel | Start-screen market cards and the token selector's market preview. The plan must match the key (`pro` for a Pro key). Without them the cards say "Unavailable"; nothing else is affected. |
| `FLOFI_APP_SURFACE` | Vercel | Leave unset. |
| `FLOFI_CONVERSATION_SECRET` | Vercel | Only with the 0042 activation. Never copy the Staging value. |
| `FLOFI_TRANSFER_MESSAGE_SECRET` | Vercel | Only with the 0043 activation (private transfer messages, [runbook](./RELEASE-TRANSFER-MESSAGES-0043.md)). Generated fresh; never copy the Staging value. |

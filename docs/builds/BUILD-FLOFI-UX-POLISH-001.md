# BUILD-FLOFI-UX-POLISH-001

Execute without a redundant box, one way to write an amount, a Portfolio that draws what it already knows, every section at phone, tablet and desktop width, and the state of
Solana's automatic runs. Branch `build/flofi-ux-polish-001` from `main` after PR #407. No new dependency, migration, variable, network or execution path. Fees, limits, policies and
every wallet confirmation are as they were: no server route or financial engine changed.

## What changed

| Item | Cause | Now |
|---|---|---|
| P01 Execute | The sign-in notice repeated what the wallet itself asks | The box is gone from the Canvas card and is still said to a screen reader. The wallet's own request is untouched. The card is at the top right, at most 300 px wide, and its links share one left edge. |
| P02 Amounts | The plan rows, Execute's fee, the private balance and what the chat's own readers write skipped the shared rule | Six significant digits (`domain/token-amount-display.ts`), never a small amount as zero, ceilings rounded up and holdings down. The exact value is one press away, and the details of a Review stay exact. Nothing calculated uses the short form. |
| P03 Chat | Each row set its own insets | "View transaction" links share one edge, and the plan's cards one spacing. |
| P04 Sections | The assets table was cut at its quantity and value on a phone; the figures stood one per row; a wallet's menu fell to its own line in Credentials; Automations had another width and title | An asset is two lines on a phone; the figures are two by two; one line for a wallet's state, button and menu from 390 px; Automations starts like every other section. |
| P05 Portfolio | The balances waited for the execution history, then for four seconds without the whole portfolio | Each part is drawn when its own read answers, and says what it is. "Needs you" and "Current execution" are gone; both are in their workflow and in Execution history ("Needs attention"), linked at the end of the page. |

## Portfolio, before and after

`e2e/portfolio-loading.spec.ts` (manual), production builds of `9eb68bb3` and of this branch on the same computer, median of five loads. The answers are delayed by the harness: balances
0.4 s, positions 1.5 s, history 2.5 s, whole portfolio 6 s.

| | Before | After |
|---|---|---|
| Structure on screen | 2.08 s | 1.52 s |
| Balances on screen | 6.11 s | **2.05 s** |
| Whole portfolio on screen | 8.23 s | 7.64 s |
| Balances after the structure (range of five) | 4.02–4.05 s | 0.44–0.53 s |

Only the balances' wait is this build's doing. The structure and the whole portfolio vary by a second or more between loads, so their difference proves nothing. These are not production times.

Reads per load are the same: one each of balances, whole portfolio, history and Guardians. Two are repeated. Positions are two questions, the list and the scan. The wallet session and the Editor's
availability are read twice in the shared shell; neither holds the page back, and the first confirms who is there once the wallet connects, so it was left. The other sections already draw from what the visit
remembers for the same account and wallet (FLOFI-PRODUCT-FIX-013); no further blocking wait was found by reading them, and they were not measured again.

| | Before | After |
|---|---|---|
| Portfolio, 390 px | ![](evidence/ux-polish-001/before-portfolio-phone.png) | ![](evidence/ux-polish-001/after-portfolio-phone.png) |
| Credentials, 390 px | ![](evidence/ux-polish-001/before-credentials-phone-dark.png) | ![](evidence/ux-polish-001/after-credentials-phone-dark.png) |

After only: [Execute](evidence/ux-polish-001/after-execute.png), [an executed step in the chat](evidence/ux-polish-001/after-chat-executed.png).

## Jira

| Item | Already on `main` | Done here |
|---|---|---|
| KAN-110 | A new conversation carries nothing of an earlier one (#370, #407) | A browser test of the exact case: the automation's card stays in its own conversation. "Automatic within limits" is not offered where it cannot be used; the reason is said instead. No authority changed. |
| KAN-109 | The whole plan is reviewed from the chat (#367) | A browser test of the exact journey: two Aave V3 deposits on Base and Ethereum, then "mantém os dois e simula". Both stay, the simulation starts from the chat and the Canvas stays closed. The harness has no simulation provider for that pair, so it answers "unavailable" with a way to repeat. The turn is scripted: it does not prove the live model's reading. |
| KAN-122 | One action per state, consistent states, no second transaction (#404 to #407) | Alignment, amounts and widths above. |
| KAN-154 | An ended session says "Sign in to see your saved conversations" in the sidebar, and signing in brings them back (#395, #396) | A read that failed was shown as nothing. It now says so, that nothing was deleted, and offers "Try again". |

## Solana automations: blocked, one decision for the owner

Nothing about Solana can be turned on by this build. [ADR-0013](../adr/ADR-0013-solana-reserved-runs.md) has the proof, the requirements, the four changes of authority and the costs.

- Option A was run against the real token program in a local virtual machine, without network or funds ([script and result](evidence/ux-polish-001/solana-reserved-runs)). It **fails**: a refilled account pays again,
  closing a SOL account pays its excess, and there is nothing to revoke on chain.
- A variant, **A2**, holds all of those: each run's account stays with the main wallet, which delegates exactly one run to the automation wallet. Three refusals still rest on Privy alone: two runs in one
  transaction, another recipient, and burning a run.
- **Not proved:** any real answer of Privy. The policy and the unsigned questions are a command ([runbook](../deploy/AUTOMATION-WALLETS.md)); it needs a Privy test app of the owner's. The double used in the tests follows
  Privy's documentation and is no proof. One wrong answer keeps Solana blocked.

## Tests

Unit tests of the changed parts; a new unit suite of the reserved-run questions; `responsive-sections.spec.ts`, added to the `automations` CI profile (six sections, five widths, two themes). It adds about a minute to that
profile. Three tests that required a disabled "Automatic within limits" now require that it is not offered, with the same reason.

## Review

One round: flofi-workflow, flofi-security and flofi-frontend-ux. They read the source, not the diff, which was outside what they may open. Nobody found a way to sign without the wallet's own request, a leak between accounts, or anything of PR #407 undone.

- Fixed, each checked in the code first: "View transaction" too dark to read in the dark theme, and on two different edges; a long reason could squeeze a token's name on a phone; exact amounts of the private balance and of "Available" reachable only by
  hovering, or not at all; a repay-all ceiling and a half repay that could read lower than they are; a hidden "Automatic within limits" that came back by itself after another edit; "0 workflows executed" beside a run that needs its owner; a guest told that their
  conversations could not be read; the assets table's roles for a screen reader; the age of a net worth whose refresh failed; the button that said "Preparing" while the wallet was already asking.
- In the Solana proposal: the proof that the recipient still owns the account that is paid was missing, and is back. Without it the real token program paid whoever held the account. Seven refusals were missing from the questions for Privy, burning a run among them.
- The responsive test now asks the boxes that hide what overflows, and checks the dark theme in Portuguese.
- Not changed, already so on `main`: a Portfolio that keeps failing announces it again on each automatic read; private balance values in USD use a point also in Portuguese; the Canvas automation's note can lead to Automations where that step cannot be automatic.

## Limits

- A run that needs its owner is signalled in its workflow and in Execution history, not on Home, the sidebar or the Portfolio, as asked.
- At 320 px the wallet menu in Credentials still takes a line of its own.
- The Notifications panel was seen inside Automations only, without Telegram connected.
- The responsive test sees sections with little in them; long lists and the Canvas are covered by their own suites, not by it.

# BUILD-FLOFI-PRODUCT-RELIABILITY-001

Corrections to execution recovery, chat edits, percentages, analytics, the chat's text and the plan card. Base `8d60caaf`. No new network, protocol, dependency,
contract, signing power, fee or migration. The lockfile moves `ua-parser-js`, which Privy brings in, to 1.0.42 for GHSA-xmcr-vgrj-vxj8. No production change.

## 1. Result

| Scope | Cause | Change |
|---|---|---|
| P01 (KAN-126) execution continuity | After a reload, a step whose record could not be read said "Step 2 not confirmed" and offered "It did not run". The bridge's record opened only with a new wallet sign-in, even for an account already signed in. | The record is read for the wallets of the signed-in account first. A sign-in is asked only when that cannot open it, or when the record will not end by itself. "It did not run" is gone: only the step's own record, proving that its run is over and moved nothing, releases it. The Canvas shows a withheld step as not confirmed, never as waiting. A step edited, reloaded and edited back is still the one that may have run. |
| P02 (KAN-130) discard a change | A bridge still without its amount was offered for discard as if it were an edit, and discarding it removed the step. | It is not an edit: the chat asks for its amount. Discarding a real edit puts back the whole workflow, with that bridge still there. The required data is checked as before. |
| P03 percentage of a delivery | "50% of what I received" was turned into a figure from the quote. What arrived differently was not halved. | The step keeps the share. In a step-by-step run it is worked out on the proven delivery, before that step's own Review. An absolute limit stays an absolute limit. A run signed at once never spends above the amount it showed. |
| P04 (KAN-155) analytics | The team's visits before sign-in counted as anonymous people. Instagram and LCC had no source of their own, and links opened from phone apps lost theirs. | A browser where a team account signed in is marked, only with analytics consent, and its visits are linked to that account. Reports leave the team out with the lists that already existed. Instagram, LCC, WhatsApp and LinkedIn are named. A visit with no evidence stays "Other" or unknown. |
| P05 chat text | Each change repeated the routing, the interpretation, the chaining and the quote. | A change says the action, the slippage, the FloFi fee ("up to 0.80%": the Review says if it is charged) and the sending wallet, when each applies, and the recipient when it is someone else. Relevant warnings stay, and so do the costs of a plan paid from several balances. "View in plan" is gone. |
| P06 first simulation | See section 2. | The first press simulates. |
| P07 signing panel | A boxed status, a minimum height and large margins. | One line for the status and the links. On a phone the signing button stays on the step's line. |
| P08 repeated card | The Simulate panel listed the steps the card above it already shows. | The list appears only with a result, which has new information. The card above now names a Send's recipient, which only the list had. |

## 2. The first simulation

"Review required again. The workflow or wallet has changed." had two causes in the page, not in the person's workflow:

- **A Review that never existed was retired.** On restoring a workflow, the page marked its Review as out of date even when there was none to retire. It now retires only one that exists.
- **The press was lost.** For a workflow that runs step by step, the first press asked for a Review of the whole. When the answer was "step by step", nothing went on to simulate the first step. Now the same press does, for the same plan and the same wallets, only while the person stays on Simulate and nothing else is asked first.

It was reproduced on the base revision with that message, in the two-step plan of a second conversation. The same test passes now. A changed workflow, another wallet and an expired Review still ask for a new one.

## 3. Rules

- **Release of a step.** Expired, cancelled before the wallet was asked, reverted, or refunded on the network it was spent on, as its own record says. A refusal reported by the wallet does not count, nor a relayed transaction that reverted, a prepared request, a record that was not read or one of another workflow. The step then needs its own simulation, Review and signature.
- **Share.** Changing the amount by hand drops it. Changing the slippage does not. A pool step takes no share. On Telegram and WhatsApp it is kept in the proposal and its hash, also when another step is added or a later one is removed.
- **Analytics.** Nothing is recorded without consent. No old event was deleted or rewritten.
- **Chat.** No new capability and no phrase list. The full address of a recipient is shown, because it is what the person checks first.

## 4. After the merge

- Vercel: `FLOFI_ANALYTICS_TEAM_ACCOUNT_IDS` and `FLOFI_ANALYTICS_TEAM_WALLETS` must both be filled and complete (`none` when a list is empty). With one of them missing or badly written, no visit is recorded, as before, and the acquisition report is now hidden until it is fixed.
- Each person of the team signs in once, with analytics accepted, in each browser they use.
- Links: `utm_source=instagram`, `lcc`, `whatsapp` or `linkedin`. Links already sent with `utm_source=other` stay "Other".
- Check in PostHog, with one test visit, that the visits before sign-in were joined to the account.

## 5. Limits

- The production case of KAN-126 was not reproduced with its own record. The cause is inferred from the code and the ticket.
- A step whose wallet reported a refusal, and whose page closed before it was shown, stays withheld. "Check status" opens its own run, where it can go on. Editing the step makes it a new action.
- A refund smaller than what was sent releases the step. Its new Review shows the real amount.
- A share is kept in hundredths of a percent: a third is 33.33%.
- On Telegram and WhatsApp, removing or moving a step that comes before the share drops it, and the message shows the step's highest amount without the percentage. A run approved there, or signed at once, never spends above that amount, also when more arrives.
- On a shared browser, the visits before a team member's sign-in count as the team's.
- Team visits from a browser where nobody of the team signed in cannot be told apart.
- No live model and no real transaction were used.

## 6. Evidence

Local, on closed replay and loopback only. CircleCI certifies the revision.

- **Unit.** The suites of the workflow store, sequence, chat, channels, analytics and panels that the change touches, with new cases for each correction.
- **Browser.** The first simulation of a two-step plan, a bridge already sent and opened again without its wallet's session, sequences signed step by step, new visits, chat authoring in PT and EN, positions, the panels and the rollback shell. Seen rendered at 1440 px and 390 px. The last margins, the recipient on the plan card and the percentage on it were checked by tests, not looked at.
- **Review.** Data and privacy, workflow, security, wallet execution, UX and channels, once each. No finding let anything be sent without its own Review and signature. The confirmed ones were fixed, apart from those listed as limits.

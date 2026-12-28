# FLOFI-PRODUCT-FIX-013 — session continuity, performance and Privacy & memory

Branch `build/flofi-product-fix-013` from `main` `796c63ef`. Another build shares the number: [BUILD-FLOFI-PRODUCT-FIX-013](BUILD-FLOFI-PRODUCT-FIX-013.md) (KAN-143 to 146). Paths are relative to
`apps/reference-dapp/src`. Certification is CircleCI's, on the commit of the pull request.

No dependency, migration, variable, protocol, fee, strategy, delegation or session lifetime was changed. No signature or gate was removed. A wallet connection alone is still never proof.

## P01. One verification, reused

| Cause | Now |
| --- | --- |
| When several extensions are installed they announce in any order. If another one was read before the wallet the person last chose, its account looked like a change of account and the valid session was **ended on the server**: the next page asked for a signature again | The session waits, unused, until its own wallet answers, and is then resumed without a signature. The server is asked again before it is resumed or ended. A real change of account, or signing in with the other wallet, ends it as before (`state/router-store.tsx`) |
| Each part of the page read the session for itself, and a sign-in made in one (a bridge, the Portfolio) was not told to the others | One place reads and announces sessions (`state/session-status.ts`). A read in flight is shared only for the same wallet, account and moment; an answer is never kept as proof |
| Automations, Notifications and Saved plans threw away an answer the server had already given and read it again when the proof was seen locally | A proof that arrives re-reads only what had been refused for want of it. One that ends, or another FloFi account, re-reads all |

Telegram, saved recipients, Automations, Saved plans, Credentials and Privacy & memory use the session that exists. The server decides on every read and action.

## P02. Pages keep what they showed

Every return to the tab dropped what the pages remembered, and a wallet's own window takes the focus and gives it back, so each signature made every page start empty. Now what is remembered is
held back, not drawn, until one request (`GET /api/account/return`) says that the account and both wallet sessions are the same (`state/returned-identity.ts`). Anything else, or no answer, drops it, and nothing
is remembered again until the account is confirmed. The proofs of the page take their session from that same answer. My account is read by GET, outside the queue of Server Actions, and remembered by the
same rules. Loading states, partial totals and provider failures were already handled by earlier builds and were left as they are.

Measured with `e2e/navigation-performance.spec.ts` (manual, not a CI profile) on production builds of `796c63ef` and of this branch: a verified wallet, the automations harness, 150 ms added to
every data request, median of three. Times vary by up to 20 % between runs; the counts do not.

| Page | Cold load: data requests | of which repeated | wallet session reads | Drawn 100 ms after opening it, once back in the tab |
| --- | --- | --- | --- | --- |
| Portfolio | 23 → 20 | 5 → 2 | 5 → 3 | 8 % → 92 % |
| Automations | 22 → 18 | 7 → 3 | 6 → 3 | 2 % → 92 % |
| Agents | 22 → 19 | 5 → 2 | 5 → 3 | 76 % → 94 % |
| Credentials | 19 → 16 | 5 → 2 | 5 → 3 | 100 % → 100 % |
| Saved plans | 19 → 16 | 5 → 2 | 5 → 3 | 100 % → 100 % |

The last column is the share of the words of the settled page already there before any answer can arrive. Its first figure is this branch with the confirmation refused, which drops what was remembered
as `main` did on every return; `main` itself was not run for it. Cold load times did not change beyond the noise (about 1.1 to 1.3 s), nor did the time until every background read ends. My account was
measured after a full load only, where nothing is remembered: 223 ms → 222 ms.

## P03. Privacy & memory

What the web chat uses today: the conversation, the kept conversations (the person's choice), the reviewed glossary and the meanings a person saved. The agent reads the words itself: no meaning is inferred
from its turns, and a learned one is not sent to it ([LEARNING-PRIVACY §5](../security/LEARNING-PRIVACY.md)). None of this is RAG, and FloFi's own knowledge is not personal memory.

| Mechanism | Decision |
| --- | --- |
| Learn from how I use the Copilot | Not offered where the agent answers. A consent still recorded stays shown to be withdrawn. Under legitimate interest the switch stays, so the objection can come first |
| Shared glossary | Not offered where the agent answers. A contribution still on can be withdrawn |
| First-access notice | No longer asks consent for learning the agent does not do, and the server stores no observation from it |
| Saved meanings | Kept: the agent uses them. List, forget, pause |
| "Observed, not used", stored languages, "I agree" button, the explanation repeated on the page | Removed from the page. The data is in the download and in Delete everything |
| Conversation history, download, deletion, withdrawal of the notice's agreement | Kept |

With `FLOFI_COPILOT_AGENT=off` (the operator's break-glass) the chat learns again and both choices are offered as before, so the engine, its tables and the `MEMORY` commands of Telegram and WhatsApp could not be
removed. No stored data was deleted. The page has one title, and its controls are the rows, switches and buttons of the other settings.

## Limits

- Two wallets of one ecosystem still share one session: going from A to B and back asks for A's signature again. Session lifetimes (8 hours a wallet, 12 an account) are an owner's decision.
- Each return to the tab costs one request when something is remembered or a wallet is connected. It replaces the session reads of the proofs.
- `editor-execution` is still read twice on a cold load with a wallet: it belongs to the execution core and was left alone.
- The public privacy policy (`app/privacy/page.tsx`) still says that agreeing to the notice turns learning on under consent. Its wording is the owner's and counsel's.
- The agent's version of Privacy & memory is covered by unit tests. The browser profile runs in replay, where the chat still learns.

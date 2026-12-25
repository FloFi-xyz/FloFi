# BUILD-FLOFI-PRODUCT-FIX-010

The 13 problems the owner reported from the test of 2026-12-24, and nothing else. Branch `build/flofi-product-fix-010` from `main` after
[BUILD-FLOFI-EXECUTION-RECONCILIATION-003](BUILD-FLOFI-EXECUTION-RECONCILIATION-003.md). No new dependency, migration, variable or execution path; fees, custody,
permissions, registries and every signing confirmation are as they were.

The numbers are the report's. "Cause" is what was found, not what was first supposed.

| # | Problem | Cause | Now |
|---|---|---|---|
| 1 | Google sign-in failed while joining accounts | Privy matches the return address whole, query included. FloFi let the SDK use the page's own address, so every start outside the bare `/login` was refused: `/login?move=1`, `/login?returnTo=…` (the app's own links), a re-authentication, and linking from Sign-in methods. | One return address, `<origin>/login`. What the sign-in was for is kept in the tab and resumed there (`accounts/oauth-return.ts`). The refusal has its own code and message. |
| 2 | The joining page did not say how | The page used the wallet creation copy | "Sign in with email or Google", only the methods the other account has, the 15-minute limit, and Cancel |
| 3 | Stuck in joining | The joining mode survived with no way out | Cancel and sign in normally, or use another method |
| 4 | "All set! Your account is secured." twice | Privy's SDK keeps its wallet frame inside each `createWallet` it returns. The one FloFi kept from the sign-in never saw the frame, waited 30 seconds and opened Privy's own window, once per wallet. `showWalletUIs` has no part in it. | FloFi waits for the frame and calls the function of the latest render (`accounts/wallet-frame.ts`). No window, no wait. Confirmations of signatures are untouched. |
| 5 | "Complete" above "Some scans could not be completed" | Two reads at different times, each with its own answer | The page gives the more careful one, naming what was not read. In the wallet card, a wallet read whole that holds nothing is worth zero instead of a dash. |
| 6 | Pool list in two languages, executable pools in the middle | The pool button had no Portuguese form; the list was one order | The button follows the conversation. What FloFi prepares comes first and what is only research after it, each in the order asked for. |
| 7 | ETH refused to a MetaMask smart account | Any recipient with code was refused as a contract | A delegation (EIP-7702) to a delegate FloFi already reviewed is accepted, and its code is bound into the Review and checked again at the handoff. Any other says why. |
| 8 | After cancelling, the canvas stayed on Simulate in red | The stage did not follow an emptied workflow | Back to Build, and the chat says what was cancelled, with Start another request and Undo |
| 9 | The chat offered a pool to be filled later, then refused | A draft could not hold an amount that is still open | The card is placed with the amounts to fill. On Solana, where no card holds one, FloFi asks. |
| 10 | "Repeat my last swap": two answers by spelling | No tool could say it, so the model answered from its instructions | FloFi reads the wallet's activity and offers the same swap as a button. None found, one that cannot be read back and an activity that did not answer are three different sentences. |
| 11 | Solana offered for a swap to ETH; no word about the balance | The options were every swap network | Only networks where both tokens exist. The page shows what the wallet holds on each and says when it holds none, from the portfolio it already read. |
| 12 | The chat could not simulate or review | It only pointed at the button | It starts the same whole-workflow review as the button and reports how it ended. "View in plan" opens the step. |
| 13 | A connected Telegram told to connect | One sentence for two states | Connected without the permission is a state of its own, with a link to the page that has it |

## What a model learns

Nothing new. The last swap, the balances beside the network question and the position scans are read and written by FloFi; the model's history keeps one fixed line
for each. `show_activity` gained one closed field (`repeat: SWAP`).

## Evidence

Each regression was seen failing for its own reason before the change. New suites: `accounts/oauth-return`, `accounts/wallet-frame`, `components/account/sign-in-return`,
`domain/last-swap`, `domain/network-funds`. Tests whose expectation changed on purpose, each with its reason beside it: the network buttons of a swap to ETH no longer
include Solana, and places in a yield list moved because executable markets come first.

The cause of 1 was measured on the public site, without signing in and with the navigation to Google blocked. The cause of 4 was read in the published bundle of
`@privy-io/react-auth` 3.53.1; the regression reproduces that behaviour with a stand-in.

## Gaps

- Live Google sign-in, linking and wallet creation on a new account are the owner's acceptance after the deploy: the suites use the loopback stand-in for Privy.
- A new preview origin needs its own `/login` in Privy's dashboard (`docs/deploy/ENVIRONMENT.md` §5j).
- A last swap made inside a group whose plan was not saved cannot be read back: its record keeps no amounts for the page. FloFi says so and asks.
- Fork tests need Anvil and run in CircleCI, as do the browser specs.

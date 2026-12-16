# BUILD-FLOFI-AUTOMATION-MULTICHAIN-001: Arbitrum One and Robinhood Chain automations

Scope: the existing automation engine serves Arbitrum One (`arbitrum-one`) and Robinhood Chain (`robinhood`) with the automation types it already
has (scheduled DCA, price-triggered purchases and sales, daily watches, price alerts and conditional proposals). No new automation type, network,
protocol, limit, fee or interface.

## Routes and assets

| Network | Purchase | Sale | Swap flow | Price observation |
| --- | --- | --- | --- | --- |
| Arbitrum One | USDC → WETH | WETH → USDC | `arbitrum-swap` (shared Uniswap v3 catalog swap) | ETH/USD, existing Chainlink feed |
| Robinhood Chain | USDG → WETH | WETH → USDG | `robinhood-swap` (shared Uniswap v3 catalog swap) | ETH/USD, existing Chainlink feed |

- Assets are the networks' pinned catalog identities (Arbitrum: Circle USDC, canonical WETH; Robinhood Chain: USDG and WETH from the official
  Token Contracts page). USDC is never mapped to USDG or back: a purchase that names another stablecoin than the network's route is refused.
- Robinhood Chain's USDG/WETH Uniswap v3 pool (0.01%) is the one recorded as verified onchain in `uniswap-v3-robinhood.ts`; the shared swap
  service quotes the network's pools at Simulate, so a missing or thin pool fails closed there.
- ETH triggers and watches read the same ETH/USD price on every network, as Base and Ethereum routes already did. No feed, mapping or market
  data was added. BTC still has no route; Solana tokens by mint (CoinGecko) stay Solana-only; Robinhood Stock Tokens have no price source in
  automations and are not offered.
- Scheduled purchases read no price.
- "Sell ETH" is the route's WETH sale, as on Base and Ethereum; the proposal names WETH, and simulation fails closed without a WETH balance.

## Changes

- `automations/assets.ts`: the two ETH routes in `EXECUTION_ROUTES` (the single route catalog the service, Canvas and chat read).
- `automations/definition.ts`: the route action accepts both network ids.
- `automations/binding.ts`: a saved single-swap workflow on eip155:42161 or eip155:4663 binds by exact identity, like Ethereum, and only when
  it is a route's own pair (USDC ⇄ WETH, USDG ⇄ WETH): a Stock Token, native ETH, a wrap or a token-list asset is not bound there. Ethereum's
  existing catalog binding is unchanged.
- `domain/copilot-automation.ts`: the chat automation draft names networks with the registry's own vocabulary (Robinhood Chain included),
  accepts USDG as a spend asset and reads each network's purchase stablecoin from the route catalog; a network the person did not name is never
  inferred, and test-network wording is asked about on every mainnet.
- `components/canvas-automation.tsx`, `components/copilot-automation-proposal.tsx`: network labels and the stablecoin shown when capabilities
  are not loaded yet.
- `delegation/automation-source.ts`: delegated execution ("Automatic within limits") keeps its own networks; a route on Arbitrum One or Robinhood
  Chain is refused there with the existing `DELEGATION_NOT_APPLICABLE` and stays owner-confirmed.
- `docs/deploy/AUTOMATIONS.md`: route list.

Execution is unchanged: an occurrence creates a proposal; the owner opens it, the AUTOMATION_RULE hand-off carries no authority, only the owner's
proven EVM wallet can claim it, and the owner simulates, reviews and signs the exact canonical swap in the existing flow, which reconciles it.

## Verification

- `automations/domain.test.ts`: routes and their composition on the canonical engine, side and observed asset, binding and saved-workflow
  identity on both networks, definition validation.
- `automations/multichain.pg.test.ts` (PostgreSQL): per network, the hand-off policy keeps it closed until listed; Solana wallets cannot own it;
  weekly DCA → due slot → occurrence → hand-off to the network's own swap flow → claim by the owner only (another owner, a Solana wallet and an
  edited trade are refused) → the exact workflow applied → completed in the history; price-triggered
  purchase and sale, one occurrence per crossing; pause, resume and archive; Base, Ethereum and Solana routes preserved.
- `docs/engineering/coverage.json`: the new suite is mapped to the automations module and the required PostgreSQL regressions.
- `domain/copilot-automation.test.ts`: chat grounding on both networks (weekly, daily, price-triggered buy and sell, USDG, refusals, schedule
  change of a shown proposal).

## Intentional test change

- `copilot-automation.test.ts` "refuses a named unsupported network": it used Arbitrum, which is now supported; the same refusal is now shown
  with Arbitrum Sepolia and a network outside the catalog (Optimism).

## Production configuration (after the merged build is deployed)

Railway, project `enthusiastic-illumination`, environment `production`, service `flofi-api` only:
`FLOFI_AUTOMATION_HANDOFF_MAINNET_NETWORKS=base,ethereum,solana,arbitrum-one,robinhood`. The ids are the repository's `NETWORK_IDS`; the
startup check refuses any other value. Proposals for a network also need that network's existing owner-execution gate on the API.

## Limitations

- No real transaction was made; the owner-wallet execution and reconciliation of `arbitrum-swap` and `robinhood-swap` are covered by their
  existing suites, not re-run against public networks here.
- Whether a proposal on these networks is executable in production also depends on each network's existing owner-execution gate on the API,
  which this build does not change.

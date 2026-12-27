# BUILD-FLOFI-UFA-002: Universal Spendable Balance

Base `3475cf28` (PR #387). P01 to P07 only. No schema, dependency, environment variable, fee, permission, custody or rollout change.

## Status

| Part | State | Where |
| --- | --- | --- |
| P01 Balance context | Done | `domain/portfolio-snapshot.ts` carries `holds` beside the rows it had. Each source keeps wallet index, network, exact contract, mint or native coin, base units, decimals, origin and observation time |
| P02 Classification | Done | `domain/spendable-balance.ts`: one class per amount |
| P03 Engine | Done | `balanceSources`, `spendCheck`, and the records in `server/wallet-holds.ts` |
| P04 Networks | Done | `assetBalances` joins networks only where `issuerAsset` proves the issuer |
| P05 Questions | Done | `show_portfolio_report` takes an optional amount for AVAILABLE. The Intent Compiler and routing are untouched |
| P06 Surfaces | Done | Chat, Telegram, Portfolio page and MCP `get_portfolio`. Canvas and Developer API have no balance read of their own, so nothing changed there |
| P07 Precision, security, performance | Done | Integers and cents only, bounds instead of guesses, database reads only for proven wallets |

## How a balance is split

`units = free + reserved + networkFees + frozen + protected + unusable + unknown`, per wallet, network and asset.

| Part | Source of the evidence |
| --- | --- |
| reserved | `automations/commitments.ts` (workflow runs, proposals, claimed approvals, delegated work) and operations a wallet was asked for whose result is not known, by each flow's own states. Bitcoin: the outputs its transfers reserved |
| networkFees | `domain/native-reserve.ts`, the amount a Max already leaves |
| frozen | Token accounts the issuer froze |
| protected | Bitcoin outputs that carry another asset, are in use, or could not be told plain |
| unusable | Tokens outside FloFi's list and wallets that only receive |
| unknown | Balances that move by rules of their own, and Bitcoin whose outputs were not read |

Deposits, pools, debt, rewards and fees to collect, liquidity locked for good and money on its way between networks are classes of their
own and are never sources. In transit means the source transfer is confirmed and the delivery is not: the amount left the balance, so it
is held from none and counted in no total.

An operation goes through three states. Asked: its most is held and marked as maybe gone, so the least and the most that is free differ.
Landed: the balance shows it, and a workflow step is needed no more even before its run says so. Landed after the balance was read (reads
are kept for 30 seconds): it is held as asked, because that balance does not show it yet. A step of a workflow is counted once, by the
run or by its execution, and one execution stands for one step.

A failed read is never zero. Without the balance there is no figure. Without FloFi's records the figure is an upper bound and says so
("up to" in the chat, Partial on the page, `least` and `most` in MCP). Without a network it is a lower bound ("at least"), and so is a value without a price. An
amount needs no price.

## Reused

Wallet Context and its keys, Portfolio Snapshot with its coverage and prices, `commitmentsOf`, `nativeReserveOf`, `issuerAsset`,
the Bitcoin holdings reader, `platformFeeAmount`, the canonical workflow hash, the existing report tool and its catalogue row, the page's
cards and table. The idle balance Guardian now uses the same subtraction (`freeOf`) with the same results.

## Security and privacy

- Holds are read only for wallets whose ownership the caller proved, inside one tenant. An address that is only connected gets its
  public balances, no holds and the reason.
- What is reserved is a sum by asset. It carries no approval, automation or run id, and no recipient.
- MCP and Telegram use the wallets and consents they had. No scope, permission or tool was added.
- The model gets no figure. It may pass the amount the person typed, a plain decimal kept for that question alone.
- Automation wallets and Cloak balances are in no snapshot and stay out.

## Performance

No new RPC or model call for EVM and Solana. Per proven wallet, the snapshot adds one SELECT and the four `commitmentsOf` already had,
beside the balance reads, two wallets at a time and at most three seconds. `commitmentsOf` can load an official token catalog, as it does
for the Guardian, when a stored strategy names a token this process has not seen. A failure costs the certainty of the figure, never the
snapshot. The automation worker does not ask for it. The tool text stayed under its ceilings.

One read is asked for more often: what of a Bitcoin wallet can be spent was reused for five minutes and is now reused for one, and read
again when the wallet's balance or mempool changed. It used to inform and now decides the figure, and a page keeps its own for a minute.

## Limits

- The figure is an estimate before the network fee. Nothing here reserves, locks or authorizes, and nothing replaces the checks before a signature.
- A swap or Pix request that nobody answered and FloFi does not watch stops holding its amount after one hour.
- A Bitcoin transfer that was only just started in another tab can take up to a minute to show as reserved.
- What a workflow step just received can count as free until the next step is prepared, except where the next step is bound to it.
- A draft that lives only in a browser holds nothing. A bridge from Bitcoin is not shown as in transit.
- An operation whose record does not state its amounts, or more than 50 unsettled ones, make that wallet's holds unknown.
- Amount shortcuts such as Max keep their own rule, balance less the network fee reserve.
- Cross-network equivalence covers ETH, WETH, USDC and USDT, the assets the registry proves. Everything else stays apart by contract.
- `allocation.byAsset` groups by price reference and measures exposure. It is not a spendable figure.

## Activation

None. The figures appear where portfolio reads are already on.

## Handoff for UFA-003

Use `balanceSources` for eligibility: one source is the most a single operation can take from. Rank by `least`, never by `free` or by
value, and treat `most > least` as not executable until it settles. SPLIT means that the amount exists over several sources and that no
funding path was assumed. A funding plan needs its own route, fees and approvals, must read the balances again before each signature, and
must count what it plans to spend so that two plans do not claim the same source. `inTransit` is information, not collateral.

## Verification limits

Unit tests with hand-worked figures and 400 generated balances, disposable PostgreSQL with workflows composed by the real engine, and
closed browser replay. No live wallet, provider, model or settlement was exercised. CircleCI certifies the PR revision. The owner decides the merge.

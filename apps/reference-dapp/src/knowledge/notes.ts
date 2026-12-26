// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P01): the documents FloFi writes itself, in its own words: what the documentation it may not copy establishes (`sources.ts` says why), and the general mechanisms of
 * yield and stablecoins. Each note about a protocol names the exact file and commit it was checked against. A rule that changed keeps its history, so an answer can say which version it is about.
 * FloFi's concept explanations (`domain/intelligence/concepts.ts`) are read here too, in both languages, instead of being written twice.
 *
 * To change one: read the current original, correct the text, `basis` and `checkedOn` together. Pure: no I/O.
 */
import { answerConcept, CONCEPT_IDS, type ConceptId } from '../domain/intelligence/concepts.ts';
import type { KnowledgeNetwork, KnowledgeProtocol, KnowledgeSource, KnowledgeTopic } from './sources.ts';

export type FlofiDocument = { readonly source: KnowledgeSource; readonly title: string; readonly markdown: string; /** The day a person compared it with `basis`. */ readonly checkedOn: string; /** The commit of the original it was checked against. */ readonly basis: string | null };
type Note = { readonly id: string; readonly title: string; readonly topic: KnowledgeTopic; readonly protocol?: KnowledgeProtocol; readonly network?: KnowledgeNetwork; readonly checkedOn: string;
  readonly basis?: { readonly repository: string; readonly revision: string; readonly path: string }; readonly text: string };
const AAVE = { repository: 'aave-dao/aave-v3-origin', revision: '86f4239f036fc63919038e353bdbc8d8121f8b4f' }, KLEND = { repository: 'Kamino-Finance/klend', revision: '412225a7feb01dde9eca7bb282279b21228ae595' };
const DEPLOYED = 'Aave governance decides when each network moves to a version. This note does not say which one a market runs today.';

const NOTES: readonly Note[] = [
  { id: 'aave/liquidations', title: 'Aave V3 liquidations', topic: 'LENDING', protocol: 'aave', checkedOn: '2026-12-26', basis: { ...AAVE, path: 'docs/3.3/Aave-v3.3-features.md' }, text: `
## When a position can be liquidated

A position on Aave V3 can be liquidated when its health factor is below 1. The health factor compares the collateral, each asset weighted by its liquidation threshold, with the whole debt. It falls when collateral loses value, when the borrowed asset gains value, and as interest adds to the debt. A liquidator repays part or all of a debt and receives collateral worth that amount plus the liquidation bonus, so the borrower loses more collateral than the debt that was repaid.

## How much can be liquidated at once (close factor)

Since version 3.3 the close factor has two levels. By default a liquidator can repay up to 50% of the whole debt of the position. The limit is 100% when any of these is true: the health factor is 0.95 or lower, the collateral being taken is worth less than 2,000 dollars, or the debt being repaid is worth less than 2,000 dollars. Small positions can therefore be liquidated whole even with a health factor just under 1.

A liquidation may not leave a small remainder. Unless the debt or the collateral of that asset ends at exactly zero, at least 1,000 dollars of each must remain.

## What changed in version 3.3

Before 3.3 the 50% limit applied to each borrowed asset separately. A position with three debts of 3,000 dollars could lose 1,500 dollars of one debt in a liquidation. From 3.3 it applies to the whole position, so one of those debts can be repaid in full. The rule for positions under 2,000 dollars was also added in 3.3.

## Bad debt

Since version 3.3, when a liquidation takes all the collateral and debt remains, the remaining debt is burned and recorded as a deficit of that reserve. Such a debt no longer grows with interest. The deficit is covered separately, through Aave's Umbrella module.

## Liquidations when a layer 2 sequencer stops

Up to version 3.6, markets on layer 2 networks could block borrowing and liquidations while the sequencer was down and during a grace period after it, except for positions with a health factor below 0.95. Version 3.7 removed that check. Borrowing and liquidations are no longer held back by the state of the sequencer. A liquidation grace period set for a reserve still applies.

## Which version applies

${DEPLOYED} The figures here are the constants of the 3.7 code. Version 3.7 kept the 50% and 100% limits and the 0.95 and 2,000 dollar thresholds of 3.3.` },
  { id: 'aave/collateral-and-emode', title: 'Aave V3 collateral, efficiency modes and isolation', topic: 'LENDING', protocol: 'aave', checkedOn: '2026-12-26', basis: { ...AAVE, path: 'docs/3.7/Aave-v3.7-changelog.md' }, text: `
## Loan to value and liquidation threshold

Each collateral has a loan to value (LTV), which limits how much can be borrowed against it, and a higher liquidation threshold, which decides when the position can be liquidated. The space between them is the margin a position has right after borrowing the most it can.

## Efficiency modes (eMode)

An efficiency mode groups assets whose prices move together and gives them a higher LTV and liquidation threshold. Since version 3.2 an asset can belong to several modes and the user chooses which one to enter. Each mode says which assets count as collateral and which can be borrowed in it. A higher LTV leaves less room before liquidation if the prices stop moving together.

Since version 3.6 the settings of a mode are independent of the asset's general settings. An asset can be collateral, or borrowable, only inside a mode.

## Isolated eMode in version 3.7

A mode can be marked isolated. In an isolated mode only the collateral listed in it gives borrowing power. Someone with other collateral enabled cannot enter it, and inside it no other asset can be enabled as collateral.

## Isolation mode and siloed borrowing were removed

Isolation mode limited a user to one collateral with a debt ceiling. Siloed borrowing kept some assets from being borrowed together with others. Version 3.7 removed both. Restricted efficiency modes take their place. Guides that describe debt ceilings or isolated collateral are about versions before 3.7.

## Assets with an LTV of zero

Collateral with an LTV of zero gives no borrowing power and cannot be newly enabled as collateral. A position that holds it together with other collateral must withdraw the zero LTV collateral first.

## When collateral is enabled by itself

Supplying an asset still enables it as collateral when the rules allow it. Since version 3.6, aTokens received by a transfer or by liquidating someone are not enabled as collateral automatically. The holder has to enable them.

## Which version applies

${DEPLOYED}` },
  { id: 'aave/version-changes', title: 'What changed between Aave V3 versions', topic: 'LENDING', protocol: 'aave', checkedOn: '2026-12-26', basis: { ...AAVE, path: 'docs/3.7/Aave-v3.7-changelog.md' }, text: `
## Stable rate borrowing (version 3.2)

Version 3.2 removed the stable borrow rate. All debt on Aave V3 has a variable rate, which moves with how much of the reserve is borrowed. Version 3.2 also introduced efficiency modes that an asset can share (liquid eModes).

## Liquidation rules and bad debt (version 3.3)

Version 3.3 applied the 50% close factor to the whole position, allowed small positions to be liquidated in full and began to write off debt that is left with no collateral.

## GHO, multicall and position managers (version 3.4)

Version 3.4 made GHO work as the other assets do and ended the discount on GHO borrowing. It added multicall, which joins several actions in one transaction, and position managers: an address the user approves, which can enable or disable collateral and change the efficiency mode for them. The approval can be revoked. The unused portals feature (unbacked supply) was removed.

## Rounding (version 3.5)

Version 3.5 rounds every balance in the protocol's favour: supplied balances down, debt up. A balance can differ from what was sent by the smallest unit of the token.

## Independent eMode settings (version 3.6)

Version 3.6 separated the settings of efficiency modes from the general settings of an asset and stopped enabling as collateral the aTokens a user receives by transfer.

## Isolation, siloed borrowing and the sequencer check (version 3.7)

Version 3.7 removed isolation mode, siloed borrowing and the layer 2 sequencer check for borrowing and liquidations. It added isolated efficiency modes.

## Which version applies

${DEPLOYED}` },
  { id: 'kamino/lending-rules', title: 'Kamino Lend: borrowing limits and liquidations', topic: 'LENDING', protocol: 'kamino', network: 'solana', checkedOn: '2026-12-26', basis: { ...KLEND, path: 'programs/klend/src/state/liquidation_operations.rs' }, text: `
## How Kamino measures a position

Kamino Lend is a lending program on Solana. A position is called an obligation. Kamino measures it by its loan to value (LTV): the debt divided by the collateral. It has no health factor like Aave's. The debt is weighted by the borrow factor of each borrowed asset: a borrow factor above 100% makes a volatile asset count for more than its value. The position can be liquidated when this LTV reaches its liquidation LTV, which comes from the liquidation thresholds of its collateral.

## How much is liquidated at once

By default a liquidator can repay up to 20% of the total debt in one liquidation, and at most 500,000 dollars. When the LTV is above 95% the whole debt can be repaid. A debt worth less than 2 dollars is closed in full. These are the defaults of the program: each lending market can set its own.

Kamino therefore closes a position in smaller steps than Aave, whose liquidations reach 50% or 100% of the debt. Several liquidations can follow one another while the position stays above its limit.

## The liquidation bonus

The bonus grows with the distance between the LTV and the liquidation LTV. It stays between a minimum and a maximum that each reserve sets. Near the point where debt equals collateral the bonus shrinks, so a liquidation does not create more bad debt. The liquidator must repay the debt with the highest borrow factor and take the collateral with the lowest liquidation LTV first.

## Elevation groups

An elevation group is Kamino's efficiency mode. It allows a higher LTV for assets that move together, with its own liquidation threshold. Inside a group the borrow factor is 100%, and each group has one asset that can be borrowed.

## Auto-deleveraging and debt with an end date

A lending market can reduce positions that are not over their liquidation LTV. With auto-deleveraging on, when the deposits or the debt of a reserve pass their limit, positions can be reduced over time with a bonus that rises each day. A reserve can also have a maturity date, and a loan a term. After it the debt can be liquidated when the market has that rule turned on.` },
  { id: 'across/intents-and-relayers', title: 'Across: how a transfer between networks is filled', topic: 'BRIDGES', protocol: 'across', checkedOn: '2026-12-26', basis: { repository: 'across-protocol/contracts', revision: '1cf673d8df1b8c5d46a15953e598010987028b54', path: 'contracts/spoke-pools/SpokePool.sol' }, text: `
## Deposits, relayers and the hub

Across moves tokens with contracts called SpokePools, one on each network, and a central HubPool on Ethereum. A person deposits in the SpokePool of the source network and says how much should arrive. A relayer sends its own tokens to the recipient on the destination network. It is paid back later, from the deposit, after a challenge window in the HubPool, less a system fee. The liquidity in the HubPool backs these repayments.

## What the user depends on

The transfer is quick when a relayer finds it worth filling: the difference between what is deposited and what arrives has to pay the relayer and the system fee. A deposit has a deadline on the destination network. After it no relayer can fill the deposit. Details that do not match the deposit exactly are not repaid to a relayer, so a relayer that fills it wrongly bears the loss.

## Who can change the contracts

The SpokePools can be upgraded. Their administrator is the HubPool, so its owner on Ethereum can change the code of every SpokePool. This is a trust assumption of the bridge, beside the security of the networks themselves.` },
  { id: 'yield/where-it-comes-from', title: 'Where a DeFi yield comes from', topic: 'YIELD', checkedOn: '2026-12-26', text: `
## Interest paid by borrowers

In a lending market the yield of a deposit is the interest borrowers pay, less the part the protocol keeps (the reserve factor). It rises with utilization, the share of the deposits that is borrowed. Above a level set by the market, the optimal utilization or kink, rates rise steeply to attract deposits and repayments. With utilization near 100% there may be too little free liquidity to withdraw at once.

## Trading fees

A liquidity position earns a share of the fees of the swaps that use it. The income depends on volume, on the fee tier and, in concentrated liquidity, on the price staying in the range. It can be less than the impermanent loss.

## Staking

Staking rewards come from a network's issuance and transaction fees. A liquid staking token holds the claim on staked coins. Its price can fall below that of the coin when many people sell it or withdrawals are slow, and slashing can reduce what backs it.

## Incentives

Reward tokens are paid on top by a protocol to attract deposits. They can stop or lose value at any time. A yield made mostly of incentives is less stable than one made of interest or fees, so compare the base rate and the reward rate separately.

## Why a yield changes

The rate of a deposit moves when borrowing demand changes, when large deposits or withdrawals change utilization, when governance changes the rate model or the reserve factor, or when incentives start, end or lose value. To know which one happened, history of the rate, utilization and rewards is needed. A rate that moved at the same time as something else was not necessarily moved by it.

## APY and APR

APR is the rate without compounding. APY includes compounding. The two are not comparable until they are written the same way.` },
  { id: 'stablecoins/risks', title: 'Stablecoins: mechanisms and risks', topic: 'STABLECOINS', checkedOn: '2026-12-26', text: `
## Backed by reserves at an issuer

USDC and USDT are issued by companies that hold reserves off the blockchain. Their price stays near one dollar because approved customers can redeem them with the issuer. The risks are the quality and custody of the reserves, the solvency of the issuer and its banks, a pause of redemptions, and the issuer's power to freeze addresses or pause the token.

## Backed by crypto collateral

DAI, USDS and GHO are created against collateral worth more than the debt. The risks are a fast fall of the collateral, liquidations that do not keep up, errors in price oracles, and decisions of governance. Part of the backing can be another stablecoin, which passes on that coin's risk.

## Synthetic and algorithmic

A synthetic dollar holds an asset and a short position that offsets its price, and depends on exchanges, custody and funding rates. An algorithmic stablecoin with little or no collateral depends on confidence in a second token, and has failed when that confidence was lost.

## Losing the peg

A stablecoin loses its peg when more people want to leave than redemptions or pools can serve at one dollar. The price in pools can fall before any official statement. As collateral for a loan, a coin under its peg lowers the health of the position. As debt, a coin over its peg raises what is owed.

## Concentration

Holding everything in one stablecoin concentrates the risk of one issuer or mechanism. Holding several spreads it only when they do not depend on the same reserves, bank or collateral. A bridged version adds the risk of its bridge: it is another token from the one its issuer creates on that network.` },
];

const pageOf = ({ repository, revision, path }: NonNullable<Note['basis']>) => `https://github.com/${repository}/blob/${revision}/${path}`;
const own = { kind: 'FLOFI', publisher: 'FloFi', license: 'AGPL-3.0-only', refresh: 'FIXED', format: 'MARKDOWN', origin: null } as const;
/** Which protocol, network and topic a concept is about, where it is about one. */
const CONCEPT_OF: Partial<Record<ConceptId, { readonly protocol?: KnowledgeProtocol; readonly network?: KnowledgeNetwork; readonly topic?: KnowledgeTopic }>> = {
  AAVE: { protocol: 'aave', topic: 'LENDING' }, UNISWAP: { protocol: 'uniswap', topic: 'SWAPS' }, JUPITER: { protocol: 'jupiter', network: 'solana', topic: 'SWAPS' }, ORCA: { protocol: 'orca', network: 'solana', topic: 'LIQUIDITY' }, COLLATERAL: { topic: 'LENDING' }, LENDING_BORROWING: { topic: 'LENDING' },
  LTV: { topic: 'LENDING' }, HEALTH_FACTOR: { topic: 'LENDING' }, LIQUIDATION: { topic: 'LENDING' }, APY_APR: { topic: 'YIELD' }, SLIPPAGE: { topic: 'SWAPS' }, IMPERMANENT_LOSS: { topic: 'LIQUIDITY' }, LIQUIDITY_POOL: { topic: 'LIQUIDITY' }, CONCENTRATED_LIQUIDITY: { topic: 'LIQUIDITY' }, GAS_FEES: { topic: 'FEES' },
  BRIDGE: { topic: 'BRIDGES' }, WRAPPED_TOKEN: { topic: 'TOKENS' }, TOKEN_APPROVAL: { topic: 'WALLETS' }, WALLET_SECURITY: { topic: 'WALLETS' } };
/** What each is called in a list of sources, in English and in Portuguese. */
const CONCEPT_TITLES: Readonly<Record<ConceptId, readonly [string, string]>> = { LIQUIDITY_POOL: ['Liquidity pool', 'Pool de liquidez'], COLLATERAL: ['Collateral', 'Colateral'], LENDING_BORROWING: ['Lending and borrowing', 'Empréstimos em DeFi'], AAVE: ['Aave', 'Aave'], UNISWAP: ['Uniswap', 'Uniswap'], JUPITER: ['Jupiter', 'Jupiter'], ORCA: ['Orca', 'Orca'],
  LTV: ['Loan-to-value (LTV)', 'Loan-to-value (LTV)'], HEALTH_FACTOR: ['Health factor', 'Health factor'], LIQUIDATION: ['Liquidation', 'Liquidação'], APY_APR: ['APY and APR', 'APY e APR'], SLIPPAGE: ['Slippage', 'Slippage'], IMPERMANENT_LOSS: ['Impermanent loss', 'Perda impermanente (impermanent loss)'],
  CONCENTRATED_LIQUIDITY: ['Concentrated liquidity', 'Liquidez concentrada'], GAS_FEES: ['Gas fees', 'Taxas de rede (gas)'], BRIDGE: ['Bridge', 'Bridge'], WRAPPED_TOKEN: ['Wrapped token', 'Token wrapped'], TOKEN_APPROVAL: ['Token approval', 'Aprovação de token'], WALLET_SECURITY: ['Wallet security', 'Segurança da carteira'], AUTOMATION_DELEGATION: ['Automations', 'Automações'] };
/** The day FloFi's concept explanations were last reviewed as documents. */
const CONCEPTS_CHECKED = '2026-12-26';
function conceptDocument(id: ConceptId, language: 'EN' | 'PT'): FlofiDocument {
  const [standard, advanced] = (['STANDARD', 'ADVANCED'] as const).map(level => answerConcept(id, { language, level })), about = CONCEPT_OF[id] ?? {};
  return { source: { ...own, id: `flofi/concept/${language.toLowerCase()}/${id.toLowerCase().replaceAll('_', '-')}`, language, url: null, protocol: about.protocol ?? null, network: about.network ?? null, topic: about.topic ?? 'FLOFI' }, title: CONCEPT_TITLES[id][language === 'PT' ? 1 : 0],
    markdown: [standard!.text, advanced!.text, ...standard!.notes].join('\n\n'), checkedOn: CONCEPTS_CHECKED, basis: null };
}
/** Every document FloFi writes itself. They ship with the code, so what is indexed is what this build says. */
export const flofiDocuments = (): readonly FlofiDocument[] => [
  ...NOTES.map(({ id, title, topic, protocol = null, network = null, checkedOn, basis, text }): FlofiDocument => ({ source: { ...own, id: `flofi/${id}`, language: 'EN', url: basis ? pageOf(basis) : null, protocol, network, topic }, title, markdown: text.trim(), checkedOn, basis: basis?.revision ?? null })),
  ...(['EN', 'PT'] as const).flatMap(language => CONCEPT_IDS.map(id => conceptDocument(id, language)))];

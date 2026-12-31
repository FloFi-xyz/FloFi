// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-008 (P04): the network of a pool position its owner asked for by its two tokens and not its network. The pair, both amounts, the range and the fee tier are theirs and stay as they were said: this only
 * finds where the wallet that signs already has both sides and can pay the network. Nothing is converted or bridged for it, and a deposit to earn is never turned into a pool (`deposit-choice.ts`).
 *
 * One such network is that one. Several are asked about, with only those as answers: which pool is deeper there was not read, so nothing says one is better. None leaves the engine's own question. Pure.
 */
import { copilotNetworksFor } from './authoring-capabilities';
import type { Signers } from './financial-intent';
import { feePrices, feeWalletIn, type FeeContext } from './funding-plan';
import { lookupAsset } from './intelligence/asset-resolution';
import { feeWay, wayRank } from './network-fees';
import { networkOfCopilot, type CopilotNetworkId } from './network-registry';
import type { PortfolioSnapshot } from './portfolio-snapshot';
import { amountUnits, balanceSources } from './spendable-balance';

export type PoolAsk = { /** As the person named them, with the most of each. */ readonly deposits: readonly { readonly asset: string; readonly amount: string }[] };
/** The networks where FloFi enters pools and this wallet has both sides whole, of what is certain to be free, with something that pays the network. */
export function poolNetworks({ deposits }: PoolAsk, snapshot: PortfolioSnapshot, signers: Signers, fees: FeeContext): readonly CopilotNetworkId[] {
  if (snapshot.mocked || deposits.length !== 2) return [];
  const sources = balanceSources(snapshot), prices = feePrices(snapshot, fees.prices);
  return copilotNetworksFor('add_liquidity').filter(id => {
    const network = networkOfCopilot(id), solana = network.chain.startsWith('solana:'), signer = solana ? signers.solana : signers.evm;
    if (network.environment !== 'MAINNET' || !signer) return false;
    // An EVM pool holds wrapped ether, which is what has to be in the wallet.
    const sides = deposits.map(({ asset, amount }) => { const found = lookupAsset(network.key, !solana && /^eth(?:er)?$/i.test(asset) ? 'WETH' : asset), units = found.kind === 'FOUND' ? amountUnits(amount, found.identity.decimals) : null; return found.kind === 'FOUND' && units ? { key: `${network.key}:${found.identity.address ?? 'native'}`, units, identity: found.identity } : null; });
    if (sides.some(side => side === null) || sides[0]!.key === sides[1]!.key) return false;
    const has = sides.every(side => sources.some(source => { const { address } = snapshot.wallets[source.wallet]!; return source.asset.key === side!.key && (solana ? address === signer : address.toLowerCase() === signer.toLowerCase()) && source.least >= side!.units && (source.gap === null || source.least === source.most); }));
    // A pool costs its network about what a deposit in a market does. What it really costs is in its simulation.
    const { address, decimals } = sides[0]!.identity;
    return has && wayRank(feeWay({ action: 'SUPPLY', network, spends: { chainId: network.chain, address, decimals }, amount: 0n, inPlan: false }, feeWalletIn(network, snapshot, signers), fees.facts, prices)) < 3;
  });
}
export const POOL_COPY = Object.freeze({ EN: { which: 'You have both tokens on more than one network. Which one?', where: (network: string) => `Where: ${network}, where you have both tokens` }, PT: { which: 'Você tem os dois tokens em mais de uma rede. Qual delas?', where: (network: string) => `Onde: ${network}, onde você tem os dois tokens` } });

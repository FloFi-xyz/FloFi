// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-FLOFI-AVALANCHE-001: Avalanche C-Chain mainnet (43114). Read 2027-01-01 from https://build.avax.network/docs/rpcs/c-chain (chain id 43114, AVAX, the public RPC below); that RPC and a
 * second, independent one both answered `eth_chainId` 0xa86a. Only the C-Chain: the X- and P-Chains and the Fuji test network are other networks and are not registered.
 *
 * AVAX is not ether. It has 18 decimals too, and its own SLIP-44 number (9005, "Avalanche C-Chain"; 9000 is the X-Chain's).
 *
 * Fees: an L1 with EIP-1559 fees and no posting to Ethereum, so a receipt has no L1 part. Since ACP-194 the chain charges at least HALF of a transaction's gas limit: on 45 mainnet receipts read
 * the same day none was below half and 16 were exactly half. A limit above twice the gas a call needs therefore costs more than the call, and no margin here may pass 200%.
 *
 * Registration enables nothing. Reads, simulation and Review need `GRYLOO_AVALANCHE_MAINNET=live`; the owner's signature also needs `GRYLOO_AVALANCHE_OWNER_EXECUTION=MAINNET_OWNER_APPROVED`.
 */
export const AVALANCHE_C_CHAIN = Object.freeze({
  name: 'Avalanche', chain: 'eip155:43114', chainId: 43114, chainHex: '0xa86a', environment: 'MAINNET', funds: 'REAL_FUNDS',
  nativeCurrency: Object.freeze({ name: 'Avalanche', symbol: 'AVAX', decimals: 18 } as const),
  rpc: 'https://api.avax.network/ext/bc/C/rpc', explorer: 'https://snowtrace.io',
  officialSource: 'https://build.avax.network/docs/rpcs/c-chain',
} as const);
/** EIP-3085 parameters, offered to a wallet only after it says it does not know the chain (4902). */
export function avalancheAddChainParameters() {
  return Object.freeze({ chainId: AVALANCHE_C_CHAIN.chainHex, chainName: 'Avalanche C-Chain', nativeCurrency: AVALANCHE_C_CHAIN.nativeCurrency,
    rpcUrls: Object.freeze([AVALANCHE_C_CHAIN.rpc]), blockExplorerUrls: Object.freeze([AVALANCHE_C_CHAIN.explorer]) });
}
/** Native AVAX and catalog ERC-20 sends through the shared owner-wallet engine. 150% of the estimate is below the 200% from which the chain would charge for unused gas. */
export const AVALANCHE_C_CHAIN_TRANSFER = Object.freeze({
  network: AVALANCHE_C_CHAIN.name, chain: AVALANCHE_C_CHAIN.chain, chainId: AVALANCHE_C_CHAIN.chainId, chainHex: AVALANCHE_C_CHAIN.chainHex,
  rpc: AVALANCHE_C_CHAIN.rpc, explorer: AVALANCHE_C_CHAIN.explorer, officialSource: AVALANCHE_C_CHAIN.officialSource,
  adapterId: 'evm.native-transfer', action: 'asset.transfer', maximumValueWei: (2n ** 256n - 1n).toString(), defaultValueWei: '1000000000000',
  reviewTtlSeconds: 60, gasLimitMarginPercent: 150, maxFeeMultiplier: 2, minimumConfirmations: 2, reestimateBeforeSubmission: true,
  settlement: 'L1' as const, recipients: 'ANY' as const, contractRecipients: true, tokenAdapterId: 'evm.token-transfer', environment: 'MAINNET' as const,
});

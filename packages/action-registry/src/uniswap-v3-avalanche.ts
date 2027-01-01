// SPDX-License-Identifier: Apache-2.0
import { DIRECT_SWAP_MAXIMUM_SLIPPAGE_BPS } from '@defi-workflow-engine/workflow-contracts';
import { AVALANCHE_C_CHAIN } from './avalanche-chain.js';
/**
 * BUILD-FLOFI-AVALANCHE-001: Uniswap v3 on Avalanche C-Chain, for swaps only. Identities from https://developers.uniswap.org/deployments.json, read on the chain at block 104571051
 * (2027-01-01): router, quoter and position manager report this factory and WAVAX as `WETH9()`, the four fee tiers are enabled, and the code hashes are the ones below. The factory is not at the
 * address it has on Ethereum and Arbitrum One. `weth` is the field's name in the shared engine; here it holds WAVAX.
 *
 * There is no liquidity profile: adding or changing a position is simulated with `eth_simulateV1`, which no Avalanche endpoint read offered.
 */
export const UNISWAP_V3_AVALANCHE = Object.freeze({
  network: AVALANCHE_C_CHAIN.name, chain: AVALANCHE_C_CHAIN.chain, chainId: AVALANCHE_C_CHAIN.chainId, chainHex: AVALANCHE_C_CHAIN.chainHex,
  rpc: AVALANCHE_C_CHAIN.rpc, explorer: AVALANCHE_C_CHAIN.explorer, officialSource: 'https://developers.uniswap.org/deployments.json',
  protocol: 'uniswap-v3', adapterId: 'uniswap.v3', providerLabel: 'Uniswap v3',
  factory: '0x740b1c1de25031c31ff4fc9a62f554a55cdc1bad', router: '0xbb00ff08d01d300023c629e8ffffcb65a5a578ce',
  quoter: '0xbe0f5544ec67e9b3b2d979aaa43f18fd87e6257f',
  positionManager: '0x655c406ebfa14ee2006250925e54ec43ad184f8b',
  weth: '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7', usdc: '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e',
  poolInitCodeHash: '0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54',
  feeTiers: Object.freeze([Object.freeze({ fee: 100, tickSpacing: 1 }), Object.freeze({ fee: 500, tickSpacing: 10 }),
    Object.freeze({ fee: 3000, tickSpacing: 60 }), Object.freeze({ fee: 10000, tickSpacing: 200 })]),
  codeSha256: Object.freeze({
    factory: '8e2e7189ed878d23159e2f650684b91220a4a69e433c59cf298653302b813b1b',
    router: 'c9228da0e53c86c3e08c271336b1795ecff772213be6b5d6f5ebcd8dcbd83c9a',
    quoter: '6f618c4a9c74b14e9fd62d974476fd5cb7a004e22e75235832efe243c562a9ef',
    positionManager: 'ac2c9e3e04aac9762a47c9a9d45290b96eebe6986dfcca7b79aec17aa1ecf585',
    usdc: 'ccab4c280b0a8e99df4bf4e2e5032339dd13caf00a881dafaed08a91fef6041b',
    weth: 'cf07f3aad9dd1b07fe152671800a0e0aaf0ee5b6ff79f22e99a1bd2af30ddf7b',
  }),
  reviewTtlSeconds: 60, defaultSlippageBps: 100, maximumSlippageBps: DIRECT_SWAP_MAXIMUM_SLIPPAGE_BPS,
});

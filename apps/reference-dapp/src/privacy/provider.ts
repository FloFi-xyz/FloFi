// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS, type SolanaTokenSymbol } from '@defi-workflow-engine/action-registry';

export type PrivacyOperation = 'deposit' | 'transfer' | 'withdrawal' | 'swap' | 'balance' | 'recovery';
export type PrivacyCapability = Readonly<{ supported: boolean; implemented: boolean; certified: boolean }>;
const assets = Object.freeze(['SOL', 'USDC', 'USDT'] as const);
const operations: readonly PrivacyOperation[] = Object.freeze(['deposit', 'transfer', 'withdrawal', 'swap', 'balance', 'recovery']);
const program = 'zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW';

// Internal discovery only. No entry in executable actions, workflow schemas or public discovery.
export const privacyProviders = Object.freeze({
  cloak: Object.freeze({ chain: SOLANA_MAINNET_CHAIN, program, sdkVersion: '0.2.26', assets, operations,
    capability(chain: string, operation: PrivacyOperation, mint: string, outputMint?: string): PrivacyCapability {
      const known = assets.some(symbol => SOLANA_MAINNET_TOKENS[symbol].mint === mint);
      const swap = mint === SOLANA_MAINNET_TOKENS.SOL.mint &&
        (outputMint === SOLANA_MAINNET_TOKENS.USDC.mint || outputMint === SOLANA_MAINNET_TOKENS.USDT.mint);
      return Object.freeze({ supported: chain === SOLANA_MAINNET_CHAIN && known && operations.includes(operation) &&
        (operation === 'swap' ? swap : outputMint === undefined), implemented: false, certified: false });
    },
    requireExecution(): never { throw new Error('CLOAK_EXECUTION_UNAVAILABLE'); },
  }),
});

export function privacyMint(asset: SolanaTokenSymbol) {
  if (!assets.includes(asset)) throw new Error('CLOAK_ASSET_UNSUPPORTED');
  return SOLANA_MAINNET_TOKENS[asset].mint;
}

// Fixed public reads only. Never initialize a client with a wallet or call relay services here.
export async function inspectCloakMainnet() {
  const { CLOAK_PROGRAM_ID, getShieldPoolPDAs, toAddress, createCloakRpc, NATIVE_SOL_MINT } = await import('@cloak.dev/sdk');
  if (CLOAK_PROGRAM_ID !== program || NATIVE_SOL_MINT !== privacyMint('SOL')) throw new Error('CLOAK_SDK_MISMATCH');
  const rpc = createCloakRpc(JUPITER_SOLANA_MAINNET.rpc);
  const abortSignal = AbortSignal.timeout(15000);
  const genesis = await rpc.getGenesisHash().send({ abortSignal });
  if (genesis !== JUPITER_SOLANA_MAINNET.genesisHash) throw new Error('CLOAK_NETWORK_MISMATCH');
  const pools = await Promise.all(assets.map(async asset => ({
    asset, ...await getShieldPoolPDAs(CLOAK_PROGRAM_ID, toAddress(privacyMint(asset))),
  })));
  const { context, value: [executable, ...accounts] } = await rpc.getMultipleAccounts(
    [CLOAK_PROGRAM_ID, ...pools.flatMap(p => [p.pool, p.merkleTree])],
    { commitment: 'finalized', encoding: 'base64', dataSlice: { offset: 0, length: 0 } }).send({ abortSignal });
  if (!executable?.executable || accounts.length !== pools.length * 2 ||
      accounts.some(account => account?.owner !== program || account.executable)) throw new Error('CLOAK_POOL_MISMATCH');
  return { genesis, program, slot: context.slot.toString(), pools: pools.map(({ asset, pool, merkleTree }) => ({ asset, pool, merkleTree })) };
}

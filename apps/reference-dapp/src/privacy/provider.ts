// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS, type SolanaTokenSymbol } from '@defi-workflow-engine/action-registry';

export type PrivacyOperation = 'deposit' | 'transfer' | 'withdrawal' | 'swap' | 'balance' | 'recovery';
export type PrivacyCapability = Readonly<{ supported: boolean; implemented: boolean; certified: boolean }>;
// BUILD-FLOFI-SOLANA-PRIVACY-001 (P02): Nora's BRS has its own Cloak pool (SDK 0.2.26 `CLOAK_TOKENS.BRS`, live on Mainnet since 2026-10-15,
// served by Cloak's relay). Its swap is not offered: the SDK's private swap sells SOL only, for USDC or USDT.
const assets = Object.freeze(['SOL', 'USDC', 'USDT', 'BRS'] as const);
export type PrivacyAssetSymbol = typeof assets[number];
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
  if (!assets.some(supported => supported === asset)) throw new Error('CLOAK_ASSET_UNSUPPORTED');
  return SOLANA_MAINNET_TOKENS[asset].mint;
}

type CloakRpc = import('@cloak.dev/sdk').CloakRpc;
type Retry = <T>(read: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
const once: Retry = read => read();
// The pinned network identity and pool accounts never change for a deployment: one successful check per page load is enough.
let inspected: Promise<CloakMainnet> | undefined;
export type CloakMainnet = { genesis: string; program: string; slot: string; pools: { asset: SolanaTokenSymbol; pool: string; merkleTree: string }[] };

/**
 * Fixed public reads only. Never initialize a client with a wallet or call relay services here. The browser passes FloFi's same-origin
 * RPC (privacy/rpc.ts); a server or the documented operator command uses the registry's public endpoint, which serves non-browser clients.
 * Errors are stage codes: CLOAK_RPC_UNAVAILABLE (could not read), CLOAK_NETWORK_MISMATCH, CLOAK_POOL_MISMATCH, CLOAK_SDK_MISMATCH.
 */
// A sign-in wall in front of FloFi's route (privacy/rpc.ts) keeps its own code; everything else is "unavailable".
const readFailure = (cause: unknown) => cause instanceof Error && cause.message === 'CLOAK_READS_BLOCKED' ? cause.message : 'CLOAK_RPC_UNAVAILABLE';
export async function inspectCloakMainnet(rpc?: CloakRpc, retry: Retry = once): Promise<CloakMainnet> {
  const { CLOAK_PROGRAM_ID, getShieldPoolPDAs, toAddress, createCloakRpc, NATIVE_SOL_MINT } = await import('@cloak.dev/sdk');
  if (CLOAK_PROGRAM_ID !== program || NATIVE_SOL_MINT !== privacyMint('SOL')) throw new Error('CLOAK_SDK_MISMATCH');
  const client = rpc ?? createCloakRpc(JUPITER_SOLANA_MAINNET.rpc);
  const abortSignal = AbortSignal.timeout(15000);
  const read = async <T>(call: () => Promise<T>) => { try { return await retry(call, abortSignal); } catch (cause) { throw new Error(readFailure(cause), { cause }); } };
  const genesis = await read(() => client.getGenesisHash().send({ abortSignal }));
  if (genesis !== JUPITER_SOLANA_MAINNET.genesisHash) throw new Error('CLOAK_NETWORK_MISMATCH');
  const pools = await Promise.all(assets.map(async asset => ({
    asset, ...await getShieldPoolPDAs(CLOAK_PROGRAM_ID, toAddress(privacyMint(asset))),
  })));
  const { context, value: [executable, ...accounts] } = await read(() => client.getMultipleAccounts(
    [CLOAK_PROGRAM_ID, ...pools.flatMap(p => [p.pool, p.merkleTree])],
    { commitment: 'finalized', encoding: 'base64', dataSlice: { offset: 0, length: 0 } }).send({ abortSignal }));
  if (!executable?.executable || accounts.length !== pools.length * 2 ||
      accounts.some(account => account?.owner !== program || account.executable)) throw new Error('CLOAK_POOL_MISMATCH');
  return { genesis, program, slot: context.slot.toString(), pools: pools.map(({ asset, pool, merkleTree }) => ({ asset, pool: String(pool), merkleTree: String(merkleTree) })) };
}
/** The browser's cached check: the pinned identity once per page, and a fresh finalized slot floor on every call after the first. */
export async function inspectCloakMainnetCached(rpc: CloakRpc, retry: Retry): Promise<CloakMainnet> {
  const first = inspected ??= inspectCloakMainnet(rpc, retry).catch(cause => { inspected = undefined; throw cause; });
  const identity = await first;
  try {
    const slot = await retry(() => rpc.getSlot({ commitment: 'finalized' }).send({ abortSignal: AbortSignal.timeout(15000) }));
    return { ...identity, slot: BigInt(slot) > BigInt(identity.slot) ? slot.toString() : identity.slot };
  } catch (cause) { throw new Error(readFailure(cause), { cause }); }
}

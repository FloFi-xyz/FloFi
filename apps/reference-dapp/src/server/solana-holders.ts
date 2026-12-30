// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-DATA-CONTINUITY-001 (P03) — a Solana token's largest holders read from the chain itself, where CoinGecko's `top_holders` (a paid plan)
 * is not available: the mint's 20 largest token accounts (`getTokenLargestAccounts`, all a node states), their owners and the mint's supply. Read only.
 *
 * - The deployment's own RPC only (`GRYLOO_SOLANA_RPC_URL`): the public endpoint refuses this method. Without one, or under the market harness, nothing is read.
 * - Accounts of one owner are added together. The holders are therefore those of the 20 largest accounts, never "all holders", and labels (exchange, pool)
 *   are not known here: null, never guessed. Shares are of the supply read together with the accounts, in exact integers.
 */
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { decodeSplMint, decodeSplTokenAccount, readSolanaAccounts, SOLANA_TOKEN_2022_PROGRAM_ID, SOLANA_TOKEN_PROGRAM_ID, verifySolanaCluster, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import type { TopHolders } from '../domain/onchain-activity.ts';
import { onchainTokenIdentity } from '../domain/onchain-market.ts';
import type { OnchainRead, OnchainSource } from './coingecko-onchain.ts';
import { createSolanaRpc, solanaRpcOverride } from './solana-rpc.ts';

type Env = Readonly<Record<string, string | undefined>>;
const FRESH_MS = 10 * 60_000, FAILED_MS = 2 * 60_000, ENTRIES = 200, TIMEOUT_MS = 8_000;
const SOURCE: OnchainSource = Object.freeze({ provider: 'solana-rpc', api: 'rpc', endpoint: 'top_holders', network: 'solana' });
export type SolanaHolderReader = (address: string, limit: number) => Promise<OnchainRead<TopHolders>>;

export function createSolanaHolderReader(rpc: () => SolanaRpc | null, { now = Date.now, genesisHash = JUPITER_SOLANA_MAINNET.genesisHash }: { readonly now?: () => number; readonly genesisHash?: string } = {}): SolanaHolderReader {
  const held = new Map<string, { readonly read: Promise<OnchainRead<TopHolders>>; until: number }>();
  let verified: Promise<void> | null = null;
  async function read(client: SolanaRpc, mint: string): Promise<OnchainRead<TopHolders>> {
    await (verified ??= verifySolanaCluster(client, genesisHash).catch(error => { verified = null; throw error; }));
    const answer = await client('getTokenLargestAccounts', [mint, { commitment: 'confirmed' }]) as { value?: unknown } | null;
    const listed = Array.isArray(answer?.value) ? answer.value.map(item => (item as { address?: unknown } | null)?.address) : null;
    if (!listed || listed.length > 20 || listed.some(address => typeof address !== 'string') || new Set(listed).size !== listed.length) throw new Error('SOLANA_RPC_INVALID');
    // The accounts and the mint at one slot, so a share compares amounts and supply of the same moment.
    const { accounts } = await readSolanaAccounts(client, [mint, ...listed as string[]]), [mintAccount, ...holders] = accounts;
    const token2022 = mintAccount?.owner === SOLANA_TOKEN_2022_PROGRAM_ID;
    if (!mintAccount || !token2022 && mintAccount.owner !== SOLANA_TOKEN_PROGRAM_ID) return { kind: 'NOT_FOUND', source: SOURCE };
    const { supply, decimals } = decodeSplMint(mintAccount.data, token2022), owners = new Map<string, bigint>();
    let omitted = 0;
    for (const account of holders) {
      // An account closed or reassigned since the list was made is left out and counted.
      const held = account?.owner === mintAccount.owner ? decodeSplTokenAccount(account.data, token2022) : null;
      if (!held || held.mint !== mint) omitted += 1;
      else if (held.amount > 0n) owners.set(held.owner, (owners.get(held.owner) ?? 0n) + held.amount);
    }
    const ranked = [...owners].sort((a, b) => a[1] === b[1] ? a[0] < b[0] ? -1 : 1 : a[1] > b[1] ? -1 : 1), at = new Date(now()).toISOString();
    return { kind: 'OK', source: SOURCE, retrievedAt: at, ageMs: 0, dated: false, stale: false, staleReason: null, data: { lastUpdatedAt: at, omitted,
      holders: ranked.map(([address, amount], index) => ({ rank: index + 1, address, label: null, amount: Number(amount) / 10 ** decimals,
        percentage: supply > 0n && amount <= supply ? Number(amount * 1_000_000n / supply) / 10_000 : null, valueUsd: null })) } };
  }
  return async (address, limit) => {
    const mint = onchainTokenIdentity(SOLANA_MAINNET_CHAIN, address)?.address, client = rpc();
    if (!mint) return { kind: 'UNSUPPORTED', reason: 'INVALID_ADDRESS' };
    if (!client) return { kind: 'UNAVAILABLE', reason: 'NOT_CONFIGURED', status: null, retryAfterMs: null, source: SOURCE };
    let entry = held.get(mint);
    if (!entry || entry.until <= now()) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const work = read(client, mint), late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('TIMEOUT')), TIMEOUT_MS); });
      const settled = Promise.race([work, late]).catch((error: unknown): OnchainRead<TopHolders> => { const code = error instanceof Error ? error.message : '';
        return { kind: 'UNAVAILABLE', reason: code === 'TIMEOUT' ? 'TIMEOUT' : code === 'SOLANA_RPC_RATE_LIMITED' ? 'RATE_LIMITED' : 'UPSTREAM_ERROR', status: null, retryAfterMs: FAILED_MS, source: SOURCE }; }).finally(() => clearTimeout(timer));
      work.catch(() => undefined);
      const created = { read: settled, until: Number.POSITIVE_INFINITY };
      void settled.then(result => { created.until = now() + (result.kind === 'UNAVAILABLE' ? FAILED_MS : FRESH_MS); });
      held.delete(mint); held.set(mint, created); entry = created;
      while (held.size > ENTRIES) held.delete(held.keys().next().value!);
    }
    const result = await entry.read;
    return result.kind === 'OK' ? { ...result, ageMs: Math.max(0, now() - Date.parse(result.retrievedAt)), data: { ...result.data, holders: result.data.holders.slice(0, limit) } } : result;
  };
}
let shared: SolanaRpc | null | undefined;
/** The deployment's reader over its own RPC. A malformed override reads nothing here; the flows that need it say so themselves. */
export const deploymentSolanaHolders = (env: Env): SolanaHolderReader => createSolanaHolderReader(() => {
  if (env.FLOFI_COINGECKO_HARNESS === 'MOCKED_LOOPBACK_ONLY') return null;
  if (shared === undefined) { try { const url = solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, 'SOLANA_RPC_CONFIGURATION_INVALID'); shared = url ? createSolanaRpc(url, false) : null; } catch { shared = null; } }
  return shared;
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P05): the token program of Solana mints, read on chain with ONE batched `getMultipleAccounts` per call
 * (the mint account's owner), through the same allowlisted read transport and mainnet RPC as the wallet reads (`createSolanaRpc`), after the
 * cluster is verified. A mint's program never changes, so a read is kept for the process (bounded).
 *
 * Read only and fail-soft: a mint that could not be read, or is not owned by a token program, is simply absent from the answer (never classified
 * as unsupported). The browser tests' market harness (`FLOFI_COINGECKO_HARNESS`) reads nothing: offline tests never reach a public RPC.
 */
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { readSolanaAccounts, verifySolanaCluster, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { isSolanaPublicKey } from '@defi-workflow-engine/workflow-contracts';
import { mintProgramOfOwner, type MintProgram } from '../domain/market-token-program';
import { createSolanaRpc, solanaRpcOverride } from './solana-rpc.ts';

type Env = Readonly<Record<string, string | undefined>>;
export type MintProgramReader = (mints: readonly string[]) => Promise<ReadonlyMap<string, MintProgram>>;
/** The most mints one read classifies (a market list or comparison is at most 20), and the process cache's bound. */
export const MINT_PROGRAM_LIMITS = Object.freeze({ maxMints: 40, cache: 4_096, timeoutMs: 6_000 });

const cache = new Map<string, MintProgram>();
let verified: Promise<void> | null = null;
const remember = (mint: string, program: MintProgram) => {
  if (cache.size >= MINT_PROGRAM_LIMITS.cache) cache.delete(cache.keys().next().value!);
  cache.set(mint, program);
};
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  work.catch(() => undefined);
  try { return await Promise.race([work, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms); })]); }
  finally { clearTimeout(timer); }
}

/** The reader over `rpc` (tests inject a loopback double). Never throws. */
export function createMintProgramReader(rpc: () => SolanaRpc, options: { readonly genesisHash?: string; readonly shared?: boolean } = {}): MintProgramReader {
  const known = options.shared === false ? new Map<string, MintProgram>() : cache;
  let ownVerified: Promise<void> | null = null;
  return async mints => {
    const wanted = [...new Set(mints.filter(mint => typeof mint === 'string' && isSolanaPublicKey(mint)))].slice(0, MINT_PROGRAM_LIMITS.maxMints);
    const out = new Map<string, MintProgram>();
    for (const mint of wanted) { const hit = known.get(mint); if (hit) out.set(mint, hit); }
    const unread = wanted.filter(mint => !out.has(mint));
    if (!unread.length) return out;
    try {
      const client = rpc();
      const check = () => verifySolanaCluster(client, options.genesisHash ?? JUPITER_SOLANA_MAINNET.genesisHash);
      // The cluster is checked once (per process for the shared reader); a failed check is tried again on the next read.
      const gate = options.shared === false ? (ownVerified ??= check()) : (verified ??= check());
      const read = await within(gate.then(() => readSolanaAccounts(client, unread)), MINT_PROGRAM_LIMITS.timeoutMs);
      if (!read) return out;
      read.accounts.forEach((account, index) => {
        const program = account ? mintProgramOfOwner(account.owner) : null;
        if (!program) return;
        out.set(unread[index]!, program);
        if (known === cache) remember(unread[index]!, program); else known.set(unread[index]!, program);
      });
    } catch {
      if (options.shared === false) ownVerified = null; else verified = null;
    }
    return out;
  };
}

/** The deployment's reader: mainnet (or the operator's HTTPS override); none under the browser tests' market harness. */
export function deploymentMintPrograms(env: Env = process.env): MintProgramReader {
  if (env.FLOFI_COINGECKO_HARNESS === 'MOCKED_LOOPBACK_ONLY') return async () => new Map();
  return createMintProgramReader(() => createSolanaRpc(solanaRpcOverride(env.GRYLOO_SOLANA_RPC_URL, 'SOLANA_RPC_CONFIGURATION_INVALID') ?? JUPITER_SOLANA_MAINNET.rpc, false));
}

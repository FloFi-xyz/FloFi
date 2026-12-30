// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): what scheduled payments read from Solana mainnet, and the one way they send: bytes the owner's wallet signed, never changed. */
import { JUPITER_SOLANA_MAINNET } from '@defi-workflow-engine/action-registry';
import { readSolanaAccounts, rpcContextValue, solanaNonce, verifySolanaCluster, type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { guarded, httpRpc } from '../delegation/chains.ts';

export type { SolanaRpc } from '@defi-workflow-engine/reference-compiler';
export const SOLANA_CHAIN = JUPITER_SOLANA_MAINNET.chain;
export const scheduledPaymentRpc = (url: string, mocked: boolean, fetchImpl?: typeof fetch): SolanaRpc => guarded(SOLANA_CHAIN, 'scheduled-payment', mocked ? 'MOCKED' : 'PUBLIC', httpRpc(url, fetchImpl)).rpc;
export const onMainnet = (rpc: SolanaRpc) => verifySolanaCluster(rpc, JUPITER_SOLANA_MAINNET.genesisHash);

export type NonceNow = { readonly value: string; readonly authority: string; readonly lamports: bigint };
/** Each nonce account as it is now; null: not there, or not one. */
export async function noncesNow(rpc: SolanaRpc, accounts: readonly string[]): Promise<readonly (NonceNow | null)[]> {
  if (!accounts.length) return [];
  return (await readSolanaAccounts(rpc, [...accounts])).accounts.map(a => { if (!a) return null; try { const state = solanaNonce.decodeNonceAccount(a.data, a.owner); return { value: state.nonce, authority: state.authority, lamports: a.lamports }; } catch { return null; } });
}
export async function latestBlockhash(rpc: SolanaRpc): Promise<string> {
  const { blockhash } = rpcContextValue(await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }]));
  return typeof blockhash === 'string' ? blockhash : (() => { throw new Error('SOLANA_RPC_INVALID'); })();
}
/** Why this signed transaction would fail now, or null. A failed one still pays its fee, and with a durable nonce it also spends the payment: so nothing is sent that does not pass here first. */
export async function wouldFail(rpc: SolanaRpc, raw: string): Promise<{ readonly err: unknown } | null> {
  const { err } = rpcContextValue(await rpc('simulateTransaction', [raw, { encoding: 'base64', sigVerify: true, replaceRecentBlockhash: false, commitment: 'confirmed' }]));
  if (err === undefined) throw new Error('SOLANA_RPC_INVALID');
  return err === null ? null : { err };
}
export const send = (rpc: SolanaRpc, raw: string) => rpc('sendTransaction', [raw, { encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 5 }]);
export type Landed = { readonly failed: boolean; readonly final: boolean };
/** What the network knows of a signature, in its whole history. */
export async function landed(rpc: SolanaRpc, signature: string): Promise<Landed | null> {
  const answer = await rpc('getSignatureStatuses', [[signature], { searchTransactionHistory: true }]) as { value?: unknown } | null;
  if (!Array.isArray(answer?.value) || answer.value.length !== 1) throw new Error('SOLANA_RPC_INVALID');
  const found = answer.value[0] as { err?: unknown; confirmationStatus?: unknown } | null;
  return found ? { failed: found.err !== null && found.err !== undefined, final: found.confirmationStatus === 'finalized' } : null;
}

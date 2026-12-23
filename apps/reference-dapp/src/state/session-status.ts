// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-004 (P02): the router and universal-router stores each read the wallet session when they mount — identical server actions
 * queued one after another on every page load. Only those simultaneous mount reads use this (a wallet switch never joins a read started before it). Identical reads that are IN FLIGHT at the same time share one request; an answer is
 * never kept after it arrives (the next read asks the server again), so no session state outlives the request that verified it.
 */
import { pageRead } from '../app/page-reads';
import { solanaSessionStatus, walletSessionStatus } from '../app/wallet-session-action';

let evm: ReturnType<typeof walletSessionStatus> | null = null, solana: ReturnType<typeof solanaSessionStatus> | null = null;
export function sharedWalletSession(): ReturnType<typeof walletSessionStatus> {
  if (evm) return evm;
  const work = pageRead('wallet-session', walletSessionStatus).finally(() => { if (evm === work) evm = null; });
  evm = work;
  return work;
}
export function sharedSolanaSession(): ReturnType<typeof solanaSessionStatus> {
  if (solana) return solana;
  const work = pageRead('solana-session', solanaSessionStatus).finally(() => { if (solana === work) solana = null; });
  solana = work;
  return work;
}

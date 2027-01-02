// SPDX-License-Identifier: AGPL-3.0-only
/**
 * KAN-158: the network fee a bridge's Solana deposit authorizes. The Review shows it as the maximum ("Maximum network fee"), its commitment binds it, and the wallet may choose its own
 * Compute Budget values under it (Phantom raises the limit to fit the checks it adds). The same rule as Orca's (KAN-163): the reviewed price on the most units this deposit is ever
 * simulated with. Never more than the owner's SOL can pay beside the deposit, so a deposit that could be sent before is never refused for it. Pure: the server and the browser read it.
 */
import type { SolanaFeeAuthorization } from '@defi-workflow-engine/reference-compiler';

/** Solana charges this for each signature, whatever the priority. */
const BASE_FEE_LAMPORTS = '5000';
/** `estimated`: the fee of the reviewed message. `affordable`: the owner's SOL less everything else this deposit takes of it. */
export const bridgeFeeCeiling = (ceiling: bigint, estimated: bigint, affordable: bigint): bigint => { const most = ceiling < affordable ? ceiling : affordable; return most > estimated ? most : estimated; };
/** Null for a Review made before there was a ceiling: its fee may not change at all. */
export const bridgeFeeAuthorization = (source: { readonly ecosystem: string; readonly maximumFeeLamports?: string | undefined } | null | undefined): SolanaFeeAuthorization | null =>
  source?.ecosystem === 'SOLANA' && source.maximumFeeLamports !== undefined ? { maximumFeeLamports: source.maximumFeeLamports, baseFeeLamports: BASE_FEE_LAMPORTS } : null;

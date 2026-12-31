// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The native coin FloFi leaves in a wallet for network fees, per network (base units). A leaf module: the amount shortcuts of every surface, and the Guardian that says how
 * much of a balance is free (`automations/guardian-assets.ts`), use the one table without loading the editor.
 *
 * Deliberately above a normal fee there. An EVM mainnet's is stated in its profile (`EVM_NETWORKS` in action-registry), in its own coin; Solana's 0.01 SOL covers fees, priority and new
 * token-account rent. A network without one has no reserve FloFi can state: no Max is offered there, and no part of its coin is called free.
 */
import { EVM_NETWORKS } from '@defi-workflow-engine/action-registry';
import { networkIdentity } from './network-registry.ts';

export const NATIVE_FEE_RESERVE: Readonly<Record<string, bigint>> = Object.freeze({
  ...Object.fromEntries(EVM_NETWORKS.profiles.flatMap(({ chain, fees }) => fees.reserve === null ? [] : [[chain, fees.reserve]])),
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': 10_000_000n,
});
/** The reserve of a network by its registry key ("base"), or null where none is stated. */
export const nativeReserveOf = (network: string): bigint | null => { const chain = networkIdentity(network)?.chain; return chain !== undefined && Object.hasOwn(NATIVE_FEE_RESERVE, chain) ? NATIVE_FEE_RESERVE[chain]! : null; };

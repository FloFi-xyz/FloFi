// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001 (P02): what each protocol pays the owner of a position, where it is, and what FloFi does about it. One closed list for the Portfolio, the guides and the
 * apps connected by MCP, so that none of them offers a claim that does not exist.
 *
 *   FEES      trading fees of a pool, apart from the liquidity. FloFi collects them where `action` says so
 *   REWARDS   what the protocol's own program owes beside them. FloFi reads it, and claims none: see `why`
 *   BALANCE   interest. It is in the deposit already and is withdrawn with it: there is nothing to claim, and FloFi never shows it as a reward
 *
 * The networks come from the registries. That a lending market pays no reward is a fact of a day (`checkedAt`), read on chain; a position's own reward is read every time it is shown.
 */
import { AUTOMATION_AAVE_MARKETS } from './automation-markets.ts';
import { POOLS_OF } from '../automations/guardian.ts';
import type { PositionProtocol } from './defi-positions.ts';
import { networkIdentity } from './network-registry.ts';

export type ClaimKind = 'FEES' | 'REWARDS' | 'BALANCE';
export type ClaimReason = 'IN_THE_BALANCE' | 'NO_ACTIVE_PROGRAM' | 'IN_THE_RATE' | 'READ_ONLY_PROTOCOL' | 'POOL_PAYS_NONE';
export type ClaimCapability = { readonly protocol: PositionProtocol; readonly networks: readonly string[]; readonly kind: ClaimKind; /** What FloFi prepares, reviewed and signed by the owner; null: nothing. */ readonly action: 'COLLECT' | null;
  /** Whether a Guardian can also send what was collected to Arbitrum One as ETH. */ readonly sentOn: boolean; /** Why there is no action. */ readonly why: ClaimReason | null; /** The day a fact of the market was read on chain. */ readonly checkedAt?: string };
/** Aave: the rewards controllers of the three markets named 204 tokens and no emission that had not ended. Kamino: the farms of FloFi's three reserves paid nothing and had nothing to pay. */
export const REWARDS_CHECKED_AT = '2026-12-31';
const AAVE = [...new Set(AUTOMATION_AAVE_MARKETS.flatMap(market => networkIdentity(market.chain)?.environment === 'MAINNET' ? networkIdentity(market.chain)!.key : []))], SOLANA = ['solana'] as const;
const pool = (protocol: PositionProtocol, networks: readonly string[]): ClaimCapability => ({ protocol, networks, kind: 'FEES', action: 'COLLECT', sentOn: POOLS_OF.COLLECT_BRIDGE!.includes(protocol), why: null });
const none = (protocol: PositionProtocol, networks: readonly string[], kind: ClaimKind, why: ClaimReason, checkedAt?: string): ClaimCapability => ({ protocol, networks, kind, action: null, sentOn: false, why, ...checkedAt ? { checkedAt } : {} });
export const CLAIM_CAPABILITIES: readonly ClaimCapability[] = Object.freeze([
  pool('Uniswap V3', ['ethereum', 'base', 'arbitrum-one', 'robinhood']), pool('Orca Whirlpools', SOLANA), pool('Meteora DLMM', SOLANA), none('Meteora DLMM', SOLANA, 'REWARDS', 'POOL_PAYS_NONE'),
  none('Raydium CLMM', SOLANA, 'FEES', 'READ_ONLY_PROTOCOL'), none('Raydium CLMM', SOLANA, 'REWARDS', 'READ_ONLY_PROTOCOL'),
  none('Aave V3', AAVE, 'BALANCE', 'IN_THE_BALANCE'), none('Aave V3', AAVE, 'REWARDS', 'NO_ACTIVE_PROGRAM', REWARDS_CHECKED_AT), none('Kamino Lend', SOLANA, 'BALANCE', 'IN_THE_BALANCE'), none('Kamino Lend', SOLANA, 'REWARDS', 'NO_ACTIVE_PROGRAM', REWARDS_CHECKED_AT),
  none('Jupiter Lend', SOLANA, 'BALANCE', 'IN_THE_BALANCE'), none('Jupiter Lend', SOLANA, 'REWARDS', 'IN_THE_RATE'),
]);
/** Catalog sentences: `translate` them. */
export const CLAIM_REASON_TEXT: Readonly<Record<ClaimReason, string>> = Object.freeze({
  IN_THE_BALANCE: 'Interest grows inside the balance. There is nothing to claim.', NO_ACTIVE_PROGRAM: 'FloFi shows a reward when the protocol owes one and does not claim it: no program was paying when this was checked.',
  IN_THE_RATE: 'Rewards are paid inside the deposit. There is nothing to claim.', READ_ONLY_PROTOCOL: 'FloFi shows it and does not collect it. Collect it on the protocol.', POOL_PAYS_NONE: 'This pool pays trading fees and no reward.' });
export const claimsOf = (protocol: string): readonly ClaimCapability[] => CLAIM_CAPABILITIES.filter(item => item.protocol === protocol);
/** Why what a position is owed has no button here, or null where it has one or there is nothing of the kind. */
export const claimNote = (protocol: string, kind: ClaimKind): string | null => { const found = claimsOf(protocol).find(item => item.kind === kind); return found?.why ? CLAIM_REASON_TEXT[found.why] : null; };

// SPDX-License-Identifier: Apache-2.0
import { whereAvalanche } from '@defi-workflow-engine/workflow-contracts';
import { ROBINHOOD_MAINNET_TRANSFER, ROBINHOOD_TESTNET_TRANSFER } from './robinhood-chain.js';
import { ETHEREUM_SEPOLIA_TRANSFER } from './ethereum-sepolia.js';
import { ARBITRUM_ONE_TRANSFER } from './arbitrum-chain.js';
import { AVALANCHE_C_CHAIN_TRANSFER } from './avalanche-chain.js';
import { ETHEREUM_MAINNET_TRANSFER } from './ethereum-chain.js';
import { BASE_MAINNET_TRANSFER } from './base-chain.js';
/**
 * The transfer profiles: the native test-ETH self-transfers on public testnets (RH-DEMO-001, BUILD-ETHEREUM-001), Robinhood Chain mainnet
 * since BUILD-RH-002 and Base mainnet since BUILD-BASE-001 (native ETH and catalog ERC-20s, explicit recipients allowed).
 */
export type NativeTransferProfile = typeof ROBINHOOD_TESTNET_TRANSFER | typeof ETHEREUM_SEPOLIA_TRANSFER | typeof ROBINHOOD_MAINNET_TRANSFER | typeof BASE_MAINNET_TRANSFER | typeof ARBITRUM_ONE_TRANSFER | typeof ETHEREUM_MAINNET_TRANSFER | typeof AVALANCHE_C_CHAIN_TRANSFER;
export const NATIVE_TRANSFER_PROFILES: readonly NativeTransferProfile[] = Object.freeze([ROBINHOOD_TESTNET_TRANSFER, ETHEREUM_SEPOLIA_TRANSFER, ROBINHOOD_MAINNET_TRANSFER,
  BASE_MAINNET_TRANSFER, ARBITRUM_ONE_TRANSFER, ETHEREUM_MAINNET_TRANSFER, ...whereAvalanche(AVALANCHE_C_CHAIN_TRANSFER)]);
/** Explicit recipients and ERC-20 transfers are a profile capability (the mainnet profiles: Robinhood Chain and Base). */
export const transferAllowsRecipients = (profile: NativeTransferProfile) => 'recipients' in profile && profile.recipients === 'ANY';
/** Value-only sends can target code when the profile binds that code into Review and checks the exact owner debit. */
export const transferAllowsContractRecipients = (profile: NativeTransferProfile) => 'contractRecipients' in profile && profile.contractRecipients === true;
export const transferAllowsTokens = (profile: NativeTransferProfile) => 'tokenAdapterId' in profile;
/** The deployment environment of a transfer profile. */
export const transferEnvironment = (profile: NativeTransferProfile): 'PUBLIC_TESTNET' | 'MAINNET' => 'environment' in profile ? profile.environment : 'PUBLIC_TESTNET';
/** BUILD-BASE-001: the OP Stack GasPriceOracle of a profile whose receipts carry a separate `l1Fee` (Base), or null (no L1 data fee). */
export const transferL1FeeOracle = (profile: NativeTransferProfile): string | null => 'l1DataFee' in profile && profile.l1DataFee ? profile.gasPriceOracle : null;
export function nativeTransferProfile(chain: string): NativeTransferProfile {
  const profile = NATIVE_TRANSFER_PROFILES.find(item => item.chain === chain);
  if (!profile) throw new Error('TRANSFER_NETWORK_UNSUPPORTED');
  return profile;
}

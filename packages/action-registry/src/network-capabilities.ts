// SPDX-License-Identifier: Apache-2.0
/**
 * BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001: `executionCapabilityRegistry` read by network. It is the one record of what FloFi can run, action by action and adapter by adapter, so
 * a list of "the networks with lending" or "with swaps" is asked here and never written again. A network without a row for an action does not have it, whatever its profile, its
 * catalog or a provider's quote says. This is still only what is implemented: the deployment's gates and the wallet's own lists decide what may run.
 */
import { executionCapabilityRegistry, type ExecutionCapabilityProfile, type ExecutionEnvironment } from './execution-capabilities.js';

type Rows = readonly ExecutionCapabilityProfile[];
/** The rows of one exact chain in one environment. An unknown chain has none. */
export const networkCapabilities = (chain: string, environment: ExecutionEnvironment = 'MAINNET', rows: Rows = executionCapabilityRegistry): Rows =>
  rows.filter(row => row.chainId === chain && row.environment === environment);
/** Whether a mainnet has a row that executes this action, through this adapter when one is named. */
export const networkExecutes = (chain: string, actionType: string, adapterId?: string, rows: Rows = executionCapabilityRegistry): boolean =>
  networkCapabilities(chain, 'MAINNET', rows).some(row => row.actionType === actionType && row.capabilities.EXECUTE && (adapterId === undefined || row.adapterId === adapterId));

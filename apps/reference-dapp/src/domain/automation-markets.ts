// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The Aave V3 markets that rules, Guardians and the search for yield know. BUILD-FLOFI-AVALANCHE-001: Avalanche C-Chain's is not one of them: its four lending actions are certified, and nothing that
 * watches, schedules or ranks a market there is. Adding it is a decision of its own.
 */
import { AAVE_V3_MARKETS, AVALANCHE_C_CHAIN } from '@defi-workflow-engine/action-registry';

export const AUTOMATION_AAVE_MARKETS = Object.freeze(AAVE_V3_MARKETS.filter(market => market.chain !== AVALANCHE_C_CHAIN.chain));

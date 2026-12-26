// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001 (P11): the closed semantic suite in Telegram: Channel Core, its interpreter, the server's agent loop with the channel's tools and the providers' adapters run; the provider
 * answers with the right call. Nothing of an account changes from here, whatever is said. A scripted answer is no evidence of what a model understands.
 */
import { copilotToolkitOf } from '../platform/copilot-tools';
import { combineExtraTools } from '../server/copilot-price-tool';
import { copilotYieldTools } from '../server/copilot-yield-tools';
import { backtestFixture } from '../test-utils/backtest-fixture';
import { yieldFixture } from '../test-utils/yield-chat-fixture';
import { closedSuite } from './suite.test-harness';

closedSuite('TELEGRAM', scenario => copilotToolkitOf('PUBLIC_MAINNET', { market: combineExtraTools(copilotYieldTools({ port: yieldFixture({ provider: scenario.world?.provider === true }), place: 'TELEGRAM', admit: async () => true }), backtestFixture('TELEGRAM')) }));

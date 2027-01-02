// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-NETWORK-ONBOARDING-001 (P04/P05): the capability matrix of `docs/engineering/NETWORK-ONBOARDING.md`, made from the certified rows and the explicit lists, so the document cannot
 * say more than the code does. When it differs, the expected text is in the failure.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVM_NETWORK_KEYS, EVM_NETWORKS, executionCapabilityRegistry, networkCapabilities, SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { BITCOIN_MAINNET } from '@defi-workflow-engine/workflow-contracts';
import { expect, it } from 'vitest';
import { AUTOMATION_WALLET_CHAINS } from './delegation/automation-wallet';
import { CIRCLE_GAS_CHAINS } from './gas-abstraction/config';
import { TOKEN_GAS_BY_CHAIN } from './gas-abstraction/mechanism';
import { SPONSORABLE_EVM_CHAINS } from './gas-sponsorship/config';
import { INTEGRATED_FEE_NETWORKS } from './platform-fee/integrated-leg';
import { USER_FUNDED_MAINNET_CHAINS } from './user-funded/config';
import { FLOFI_WALLET_EVM_CHAIN_IDS } from './wallet/flofi-signing';

// The document states the default build, so Avalanche has no column in it until the network is part of the product.
const NETWORKS = [...EVM_NETWORK_KEYS.filter(key => key !== 'avalanche').map(key => ({ name: EVM_NETWORKS.named(key)!.name, chain: EVM_NETWORKS.named(key)!.chain })), { name: 'Solana', chain: SOLANA_MAINNET_CHAIN as string }, { name: 'Bitcoin', chain: BITCOIN_MAINNET as string }];
const row = (name: string, has: (chain: string) => boolean) => `| ${name} | ${NETWORKS.map(({ chain }) => has(chain) ? 'yes' : '–').join(' | ')} |`;
const head = (first: string) => [`| ${first} | ${NETWORKS.map(({ name }) => name).join(' | ')} |`, `| --- |${' --- |'.repeat(NETWORKS.length)}`];
const evm = (list: ReadonlySet<number> | readonly number[]) => (chain: string) => [...list].some(id => chain === `eip155:${id}`);
/** The certified rows: an action through an adapter, on every network that executes it. */
const actions = [...new Map(executionCapabilityRegistry.filter(item => item.environment === 'MAINNET').map(item => [`\`${item.actionType}\` · ${item.adapterId}`, item] as const))].sort(([a], [b]) => a < b ? -1 : 1);
const matrix = [...head('Action · adapter'), ...actions.map(([name, { actionType, adapterId }]) => row(name, chain => networkCapabilities(chain).some(item => item.actionType === actionType && item.adapterId === adapterId && item.capabilities.EXECUTE))), '',
  ...head('Wallet or provider'),
  row('FloFi Wallet signs (EVM)', evm(FLOFI_WALLET_EVM_CHAIN_IDS)), row('One confirmation for a group of steps', chain => USER_FUNDED_MAINNET_CHAINS.includes(chain)),
  row('Automation wallet (EVM; ADR-0012, off by default)', chain => AUTOMATION_WALLET_CHAINS.includes(chain)), row('Fee in USDC through Circle', chain => CIRCLE_GAS_CHAINS.includes(chain)),
  row('Fee in a token by any mechanism', chain => Object.hasOwn(TOKEN_GAS_BY_CHAIN, chain)), row('Sponsorship (EVM)', evm(SPONSORABLE_EVM_CHAINS)), row('FloFi fee inside the transaction', chain => Object.hasOwn(INTEGRATED_FEE_NETWORKS, chain))].join('\n');

it('is what the document says', () => {
  const text = readFileSync(join(import.meta.dirname, '../../../docs/engineering/NETWORK-ONBOARDING.md'), 'utf8'), block = /<!-- matrix:start -->\n([\s\S]*?)\n<!-- matrix:end -->/.exec(text)?.[1];
  expect(block).toBe(matrix);
});

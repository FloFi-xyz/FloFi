// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-CHANNELS-001: a channel proposal is exactly what every other FloFi surface produces. For every supported action and network,
 * the command FloFi's own chat authors for a sentence becomes a StrategySpec whose shared-platform composition reproduces the same
 * command, the same canonical IR (byte-identical) and the same workflow hash as the platform, MCP and the DApp chat. Anything that
 * does not round-trip is refused, never approximated.
 */
import { describe, expect, it } from 'vitest';
import { parseLocalCommand, type Command } from '../../domain/commands';
import { editorReducer, initialEditor } from '../../domain/editor';
import { composeWorkflow, operationSteps, dappReviewContext, semanticWorkflowHash } from '../../engine/strategy-engine';
import { STRATEGY_EXAMPLES } from '../../engine/strategy-examples';
import { composeWorkflowOrRefuse } from '../../platform/index.ts';
import { canonicalStrategy, canonicalWorkflow, intendedWalletOf, movedShares, oneProposal, stepCommands, stepShares, sameCommand, strategyOfCommand } from './strategy.ts';

const OWNER = '0x0000000000000000000000000000000000000001';
/** The DApp chat sentence of every capability example (the engine's own parity table). */
const SENTENCES: Readonly<Record<string, string>> = {
  // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: one Batch Payment, in the chat's (and Telegram's) exact grammar. Its payees are the examples' own
  // (`strategy-examples.ts` EXAMPLE_PAYEES): the former 0x…02 / 0x…03 are precompile addresses a Batch Payment now refuses as payees (nobody holds
  // their keys), so the parity sentences name the same ordinary addresses the examples do.
  'batch-payment-robinhood': 'pay 1 USDG to 0x1234567890abcdef1234567890abcdef12345678 and 2 USDG to 0xabcdef0123456789abcdef0123456789abcdef01 on Robinhood Chain',
  'batch-payment-base': 'pay 25 USDC to 0x1234567890abcdef1234567890abcdef12345678 and 50 USDC to 0xabcdef0123456789abcdef0123456789abcdef01 on Base',
  'batch-payment-arbitrum': 'pay 5 USDC to 0x1234567890abcdef1234567890abcdef12345678, 10 USDC to 0xabcdef0123456789abcdef0123456789abcdef01 on Arbitrum One',
  'batch-payment-ethereum': 'batch pay 5 USDC to 0x1234567890abcdef1234567890abcdef12345678 and 10 USDC to 0xabcdef0123456789abcdef0123456789abcdef01 on Ethereum',
  // KAN-20: the Solana Batch Payment example (`strategy-examples.ts` EXAMPLE_SOLANA_PAYEES), recipients exactly as written (base58 is case-sensitive).
  'batch-payment-solana': 'pay 1 USDC to CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH and 2 USDC to 92yJ8DJi8fbWhAjeK39QZWR1skhE39MzE4etRiWMzntw on Solana',
  // BUILD-BITCOIN-WALLET-005 (P04): native BTC, one transaction to every recipient. It has no legs: the batch is the composition itself.
  'batch-payment-bitcoin': 'pay 0.001 BTC to bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq and 0.002 BTC to bc1qcg3j7eq9qdj7ymd8wcw35jeasdjk63sud6lyk8 on Bitcoin',
  'bridge-base-sepolia-arbitrum-sepolia': 'bridge 5 USDC from Base Sepolia to Arbitrum Sepolia via auto slippage 100 bps',
  'bridge-base-arbitrum-one': 'bridge 5 USDC from Base to Arbitrum via auto slippage 100 bps',
  'swap-base': 'swap 2 USDC to WETH on Base slippage 50 bps',
  'swap-base-sepolia': 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps',
  'swap-ethereum-sepolia': 'swap 1 USDC to WETH on Ethereum Sepolia slippage 50 bps',
  'swap-solana': 'swap 1 USDC to SOL on Solana slippage 50 bps',
  'swap-solana-devnet': 'swap 1 devUSDC to SOL on Solana Devnet slippage 50 bps',
  'transfer-bitcoin': 'send 0.001 BTC on Bitcoin to bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq',
  'transfer-solana': 'send 1 USDC to CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH on Solana',
  'transfer-solana-devnet': 'send 0.01 SOL to CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH on Solana Devnet',
  'transfer-ethereum-sepolia': 'transfer 0.000001 ETH on Ethereum Sepolia',
  'transfer-robinhood-testnet': 'transfer 0.000001 ETH on Robinhood Chain Testnet',
  'supply-base-sepolia': `supply 1 USDC to Aave on Base Sepolia beneficiary ${OWNER}`,
  'supply-ethereum-sepolia': `supply 0.001 WBTC to Aave on Ethereum Sepolia beneficiary ${OWNER}`,
  'borrow-base-sepolia': `borrow 1 USDC from Aave on Base Sepolia beneficiary ${OWNER}`,
  'borrow-ethereum-sepolia': `borrow 0.001 WBTC from Aave on Ethereum Sepolia beneficiary ${OWNER}`,
  'repay-base-sepolia': `repay 1 USDC to Aave on Base Sepolia beneficiary ${OWNER}`,
  'repay-ethereum-sepolia': `repay 0.001 WBTC to Aave on Ethereum Sepolia beneficiary ${OWNER}`,
  'withdraw-base-sepolia': 'withdraw 1 USDC from Aave on Base Sepolia',
  'withdraw-ethereum-sepolia': 'withdraw 0.001 WBTC from Aave on Ethereum Sepolia',
  'add-liquidity-base-sepolia': 'add liquidity 10 USDC and 0.005 WETH ticks 189960 to 200040 on Base Sepolia slippage 100 bps',
  'add-liquidity-ethereum-sepolia': 'add liquidity 10 USDC and 0.005 WETH ticks 189960 to 200040 on Ethereum Sepolia slippage 100 bps',
  'add-liquidity-solana-devnet': 'add liquidity 0.01 SOL and 0.3 devUSDC ticks -29952 to -25600 on Solana Devnet slippage 100 bps',
  'add-liquidity-solana': 'add liquidity 0.01 SOL and 0.3 USDC ticks -29952 to -25600 on Solana slippage 100 bps',
  'add-liquidity-solana-meteora': 'add meteora liquidity 0.01 SOL and 1 USDC from 118 to 128 USDC per SOL on Solana slippage 100 bps',
  'lending-composition-base-sepolia': `compose supply 10 USDC to Aave then borrow 2 USDC then swap borrowed USDC to WETH on Base Sepolia slippage 100 bps owner ${OWNER}`,
  // BUILD-RH-002: Robinhood Chain (real funds).
  'bridge-base-robinhood': 'bridge 5 USDC from Base to Robinhood via auto slippage 100 bps',
  'bridge-robinhood-base': 'bridge 5 USDG from Robinhood to Base via auto slippage 100 bps',
  'bridge-arbitrum-robinhood': 'bridge 5 USDC from Arbitrum to Robinhood via auto slippage 100 bps',
  'bridge-robinhood-arbitrum': 'bridge 5 USDG from Robinhood to Arbitrum via auto slippage 100 bps',
  'swap-robinhood': 'swap 10 USDG for WETH on Robinhood slippage 50 bps',
  'add-liquidity-robinhood': 'add liquidity 10 USDG and 0.003 WETH on Robinhood fee 0.01% full range slippage 100 bps',
  'transfer-robinhood': 'transfer 1 USDG on Robinhood',
  // BUILD-BASE-001: Base mainnet (real funds) as a catalog network, and the Router's Arbitrum One → Base route.
  'bridge-arbitrum-base': 'bridge 5 USDC from Arbitrum to Base via auto slippage 100 bps',
  'add-liquidity-base': 'add liquidity 10 USDC and 0.003 WETH on Base fee 0.05% full range slippage 100 bps',
  'transfer-base': 'transfer 1 USDC on Base',
  'supply-base': `supply 1 USDC to Aave on Base beneficiary ${OWNER}`,
  'borrow-base': `borrow 1 USDC from Aave on Base beneficiary ${OWNER}`,
  'repay-base': `repay 1 USDC to Aave on Base beneficiary ${OWNER}`,
  'withdraw-base': 'withdraw 1 USDC from Aave on Base',
  // BUILD-ARB-001 Phase 6: append the seven completed canonical examples; previous sentences remain unchanged.
  'swap-arbitrum': 'swap 10 USDC to WETH on Arbitrum One slippage 50 bps',
  'transfer-arbitrum': 'transfer 5 USDC on Arbitrum One',
  'add-liquidity-arbitrum': 'add liquidity 10 USDC and 0.003 WETH on Arbitrum One fee 0.05% full range slippage 100 bps',
      'supply-ethereum': 'supply 1 USDC to Aave on Ethereum beneficiary 0x0000000000000000000000000000000000000001',
      'borrow-ethereum': 'borrow 1 USDC from Aave on Ethereum beneficiary 0x0000000000000000000000000000000000000001',
      'repay-ethereum': 'repay 1 USDC to Aave on Ethereum beneficiary 0x0000000000000000000000000000000000000001',
      'withdraw-ethereum': 'withdraw 1 USDC from Aave on Ethereum',
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: Kamino Lend and Jupiter Lend on Solana, as the chat's exact grammar writes them (no beneficiary).
      'supply-solana-kamino': 'supply 1 USDC to Kamino Lend on Solana',
      'borrow-solana-kamino': 'borrow 1 USDC from Kamino Lend on Solana',
      'repay-solana-kamino': 'repay 1 USDC to Kamino Lend on Solana',
      'withdraw-solana-kamino': 'withdraw 1 USDC from Kamino Lend on Solana',
      'supply-solana-jupiter-lend': 'supply 1 USDC to Jupiter Lend Earn on Solana',
      'borrow-solana-jupiter-lend': 'borrow 1 USDC from Jupiter Lend vault SOL/USDC',
      'repay-solana-jupiter-lend': 'repay 1 USDC to Jupiter Lend vault SOL/USDC on Solana',
      'withdraw-solana-jupiter-lend': 'withdraw 1 USDC from Jupiter Lend on Solana',
      'swap-ethereum': 'swap 10 USDC to WETH on Ethereum slippage 50 bps',
      'transfer-ethereum': 'transfer 5 USDC on Ethereum',
      'add-liquidity-ethereum': 'add liquidity 10 USDC and 0.003 WETH on Ethereum fee 0.05% slippage 100 bps',
      'bridge-ethereum-base': 'bridge 5 USDC from Ethereum to Base via auto slippage 100 bps',
      'bridge-base-ethereum': 'bridge 5 USDC from Base to Ethereum via auto slippage 100 bps',
      'bridge-ethereum-arbitrum': 'bridge 5 USDC from Ethereum to Arbitrum via auto slippage 100 bps',
      'bridge-arbitrum-ethereum': 'bridge 5 USDC from Arbitrum to Ethereum via auto slippage 100 bps',
      'bridge-ethereum-robinhood': 'bridge 5 USDC from Ethereum to Robinhood Chain via auto slippage 100 bps',
      // P0 catalog reliability: the Universal Router's EVM ⇄ Solana directions, now in the shared catalog.
      'bridge-solana-base': 'bridge 5 USDC from Solana to Base via best slippage 100 bps',
      'bridge-base-solana': 'bridge 5 USDC from Base to Solana via best slippage 100 bps',
      'bridge-solana-arbitrum-one': 'bridge 5 USDC from Solana to Arbitrum via best slippage 100 bps',
      'bridge-arbitrum-one-solana': 'bridge 5 USDC from Arbitrum to Solana via best slippage 100 bps',
      'bridge-solana-ethereum': 'bridge 5 USDC from Solana to Ethereum via best slippage 100 bps',
      'bridge-ethereum-solana': 'bridge 5 USDC from Ethereum to Solana via best slippage 100 bps',
      'bridge-solana-robinhood': 'bridge 5 USDC from Solana to Robinhood via best slippage 100 bps',
      'bridge-robinhood-solana': 'bridge 5 USDG from Robinhood to Solana via best slippage 100 bps',
      'bridge-robinhood-ethereum': 'bridge 5 USDG from Robinhood Chain to Ethereum via auto slippage 100 bps',
  'supply-arbitrum': 'supply 1 USDC to Aave on Arbitrum One beneficiary 0x0000000000000000000000000000000000000001',
  'borrow-arbitrum': 'borrow 1 USDC from Aave on Arbitrum One beneficiary 0x0000000000000000000000000000000000000001',
  'repay-arbitrum': 'repay 1 USDC to Aave on Arbitrum One beneficiary 0x0000000000000000000000000000000000000001',
  'withdraw-arbitrum': 'withdraw 1 USDC from Aave on Arbitrum One',
  // BUILD-FLOFI-POST-257-HOTFIX-001 (P0-3): the Universal Bridge between EVM mainnets with its own destination asset.
  ...Object.fromEntries((['base', 'arbitrum-one', 'ethereum', 'robinhood'] as const).flatMap(source => (['base', 'arbitrum-one', 'ethereum', 'robinhood'] as const)
    .filter(destination => destination !== source).map(destination => {
      const name = { base: 'Base', 'arbitrum-one': 'Arbitrum One', ethereum: 'Ethereum', robinhood: 'Robinhood Chain' }, output = destination === 'robinhood' ? 'USDG' : 'USDC';
      return [`bridge-${source}-${destination}-native-to-stable`, `bridge 0.001 ETH from ${name[source]} to ${name[destination]} receive ${output} via best slippage 100 bps`];
    }))),
  // BTC-NATIVE-001: Buy Bitcoin (native BTC to an explicit Bitcoin address), authored by the same universal grammar the Buy Bitcoin journey writes.
  ...Object.fromEntries(([['base', 'Base', 'USDC', '50'], ['arbitrum-one', 'Arbitrum One', 'USDC', '50'], ['ethereum', 'Ethereum', 'USDC', '50'],
    ['robinhood', 'Robinhood Chain', 'ETH', '0.01'], ['solana', 'Solana', 'USDC', '50']] as const).map(([key, name, asset, amount]) => [`buy-bitcoin-${key}-${asset.toLowerCase()}`,
    `bridge ${amount} ${asset} from ${name} to Bitcoin receive BTC to bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq via relay slippage 100 bps`])),
  // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion, the same universal grammar (Relay only; the connected destination wallet).
  ...Object.fromEntries(([['base', 'Base', 'ETH'], ['arbitrum-one', 'Arbitrum One', 'ETH'], ['ethereum', 'Ethereum', 'ETH'], ['robinhood', 'Robinhood Chain', 'ETH'],
    ['solana', 'Solana', 'SOL']] as const).map(([key, name, output]) => [`bitcoin-origin-${key}-${output.toLowerCase()}`,
    `bridge 0.001 BTC from Bitcoin to ${name} receive ${output} via relay slippage 100 bps`])),
};
const base = initialEditor().workflow, context = dappReviewContext();
const chat = (sentence: string) => parseLocalCommand(sentence, base, context, null);
const dappWorkflow = (command: Command) => {
  const after = editorReducer({ workflow: base, error: null }, command, context);
  if (after.error) throw new Error(after.error);
  return after.workflow;
};

describe('BUILD-CHANNELS-001 canonical strategy parity', () => {
  it('covers every capability example', () => {
    expect(Object.keys(SENTENCES).sort()).toEqual(STRATEGY_EXAMPLES.map(e => e.id).sort());
  });

  for (const example of STRATEGY_EXAMPLES) {
    it(`${example.id}: channel command → StrategySpec → platform = the same command, IR and hash as MCP and the DApp chat`, () => {
      const command = chat(SENTENCES[example.id]!), result = canonicalStrategy(command);
      if (!result.ok) throw new Error(result.code);
      const platform = composeWorkflowOrRefuse(example.strategy, undefined), mcp = composeWorkflow(example.strategy);
      if (!mcp.ok) throw new Error(mcp.code);
      expect(result.workflowHash).toBe(platform.workflowHash);
      expect(result.workflowHash).toBe(mcp.workflowHash);
      // A Batch Payment is one operation executed as its legs: the DApp's card is its semantic composition (the batch node and its own hash).
      const operation = operationSteps(platform)[0]!;
      if (example.strategy.action === 'batch_payment' && example.strategy.network !== 'bitcoin') expect(platform.batches![0]!.composition.workflowHash).toBe(semanticWorkflowHash(dappWorkflow(command)));
      else expect(result.workflowHash).toBe(semanticWorkflowHash(dappWorkflow(command)));
      expect(JSON.stringify(operation.workflow)).toBe(JSON.stringify(dappWorkflow(command)));
      expect(result.spec).toEqual(platform.strategy);
      expect(sameCommand(result.command, command)).toBe(true);
    });
  }

  it('maps every authoring command type and refuses anything else', () => {
    const types = new Set(Object.values(SENTENCES).map(s => chat(s).type));
    // BUILD-RH-002: Robinhood Chain catalog swaps and positions (ADD_CRYPTO_ACTION) and transfers (ADD_RH_TRANSFER).
    expect([...types].sort()).toEqual(['ADD_BATCH_PAYMENT', 'ADD_BORROW', 'ADD_CRYPTO_ACTION', 'ADD_ETHEREUM_SEPOLIA_SWAP', 'ADD_REPAY', 'ADD_RH_TRANSFER', 'ADD_ROUTER_BRIDGE', 'ADD_SOLANA_LIQUIDITY',
      'ADD_SOLANA_SWAP', 'ADD_SUPPLY', 'ADD_SWAP', 'ADD_TESTNET_SWAP', 'ADD_UNISWAP_LIQUIDITY', 'ADD_UNIVERSAL_BRIDGE', 'ADD_WITHDRAW', 'AUTHOR_LENDING']);
    expect(strategyOfCommand({ type: 'ADD', kind: 'read', source: 'CHAT', baseRevision: 0 } as Command)).toBeNull();
    expect(canonicalStrategy({ type: 'REMOVE', nodeId: 'node-002', source: 'CHAT', baseRevision: 0 } as Command)).toEqual({ ok: false, code: 'CHANNEL_COMMAND_NOT_AUTHORING' });
  });

  it('fails closed when the platform would not reproduce the command', () => {
    const command = chat(SENTENCES['supply-base-sepolia']!) as Command & { input: Record<string, string> };
    // A command the grammar never produces (an amount the canonical decimal grammar refuses) is not approximated.
    expect(canonicalStrategy({ ...command, input: { ...command.input, amount: '01' } } as Command)).toMatchObject({ ok: false, code: 'STRATEGY_SCHEMA_INVALID' });
    // An edit-style command at another revision is not an authoring proposal of the initial state.
    expect(canonicalStrategy({ ...command, baseRevision: 3 } as Command)).toEqual({ ok: false, code: 'CHANNEL_STRATEGY_PARITY_FAILED' });
  });

  it('treats a mixed-case typed address as the same strategy, stored lower-case', () => {
    const mixed = '0xAbCdEf0123456789abcdef0123456789ABCDEF01', result = canonicalStrategy(chat(`supply 1 USDC to Aave on Base Sepolia beneficiary ${mixed}`));
    if (!result.ok) throw new Error(result.code);
    expect(result.spec).toMatchObject({ beneficiary: mixed.toLowerCase() });
    expect(result.intendedWallet).toEqual({ namespace: 'eip155', address: mixed.toLowerCase() });
  });

  it('names the intended wallet only for strategies that name an address', () => {
    const intended = (id: string) => { const r = canonicalStrategy(chat(SENTENCES[id]!)); if (!r.ok) throw new Error(r.code); return intendedWalletOf(r.spec); };
    expect(intended('lending-composition-base-sepolia')).toEqual({ namespace: 'eip155', address: OWNER });
    expect(intended('borrow-base-sepolia')).toEqual({ namespace: 'eip155', address: OWNER });
    expect(intended('swap-base-sepolia')).toBeNull();
    expect(intended('bridge-base-sepolia-arbitrum-sepolia')).toBeNull();
    expect(intended('withdraw-base-sepolia')).toBeNull();
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the signing Solana wallet owns a Kamino Lend / Jupiter Lend position; it is bound by the Solana wallet
    // proof at claim, never named as an eip155 wallet.
    for (const id of ['supply-solana-kamino', 'borrow-solana-jupiter-lend', 'repay-solana-kamino', 'withdraw-solana-jupiter-lend']) expect(intended(id)).toBeNull();
  });
});

it('BUILD-FLOFI-PRODUCT-RELIABILITY-001 (P03): a part of a delivery is the binding of its step, also once another step joins the proposal', () => {
  const swap = (from: string, to: string, amount: string): Command => {
    return { ...parseLocalCommand(`swap ${amount} ${from} to ${to} on Base slippage 100 bps`, base, context), baseRevision: 0 } as Command;
  };
  const asked = { type: 'ADD_SEQUENCE', source: 'CHAT', baseRevision: 0, steps: [swap('USDC', 'WETH', '10'), swap('WETH', 'USDC', '0.002')], shares: [null, 5_000] } as Command;
  const bindings = (command: Command) => { const made = canonicalWorkflow([command]); if (!made.ok) throw new Error(made.code); return (made.spec as { bindings?: unknown }).bindings; };
  expect(bindings(asked)).toEqual([{ step: 1, amountFrom: 0, consume: 'PERCENT', bps: 5_000 }]);
  const whole = oneProposal([asked, swap('USDC', 'WETH', '1')])!;
  expect(whole).toMatchObject({ shares: [null, 5_000, null] });
  expect(bindings(whole)).toEqual([{ step: 1, amountFrom: 0, consume: 'PERCENT', bps: 5_000 }, { step: 2, amountFrom: 1 }]);
  // Taking the third step out leaves the second as it was asked; without the first, or after another one, there is nothing it is a part of.
  const shares = stepShares([whole]), all = stepCommands([whole]);
  expect(oneProposal(all.slice(0, 2), movedShares(shares, [0, 1]))).toMatchObject({ shares: [null, 5_000] });
  expect(movedShares(shares, [1, 2])).toEqual([null, null]); expect(movedShares(shares, [0, 2, 1])).toEqual([null, null, null]); expect(movedShares(shares, [1, 0, 2])).toEqual([null, null, null]);
});

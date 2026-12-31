// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { parseLocalCommand } from '../domain/commands';
import { editorReducer, initialEditor } from '../domain/editor';
import { composeBound, composeStrategy, dappReviewContext, reviewComposition, type Composition } from './strategy-engine';
import { STRATEGY_EXAMPLES } from './strategy-examples';
import type { StrategySpec } from './strategy-spec';

const OWNER = '0x1111111111111111111111111111111111111111';
const composed = (spec: unknown): Composition => { const result = composeStrategy(spec); if (!result.ok) throw new Error(result.code); return result; };
const refused = (spec: unknown) => { const result = composeStrategy(spec); if (result.ok) throw new Error('composed'); return result; };
/** The DApp chat path: the same sentence a user types, through the exact grammar and the same reducer. */
function dappChat(sentence: string) {
  const state = initialEditor(), context = dappReviewContext();
  const after = editorReducer(state, parseLocalCommand(sentence, state.workflow, context, null), context);
  if (after.error) throw new Error(after.error);
  return after.workflow;
}

describe('BUILD-MCP-001 deterministic engine facade', () => {
  it('composes the owner example: 5 USDC Base Sepolia → Arbitrum Sepolia, auto routing', () => {
    const c = composed({ action: 'bridge', sourceNetwork: 'base-sepolia', destinationNetwork: 'arbitrum-sepolia', asset: 'USDC', amount: '5', routing: 'auto' });
    expect(c.workflow.revision).toBe(1);
    expect(c.workflow.nodes).toHaveLength(1);
    expect(c.workflow.nodes[0]).toMatchObject({ actionType: 'asset.bridge', chainId: 'eip155:84532', requiredAuthorizationClass: 'MODE_A' });
    expect(c.strategy).toEqual({ version: 1, action: 'bridge', sourceNetwork: 'base-sepolia', destinationNetwork: 'arbitrum-sepolia', asset: 'USDC', amount: '5',
      routing: 'auto', slippageBps: 100 });
    expect(c.workflowHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(c.fundsClass).toBe('TEST_FUNDS');
    expect(c.notes).toContain('Default slippage 1% (100 bps) applied.');
    expect(c.explanation.join('\n')).toMatch(/Base Sepolia USDC → Arbitrum Sepolia USDC/);
    expect(c.steps.map(s => s.kind)).toEqual(['BRIDGE']);
  });

  it('is byte-identical to the DApp chat authoring for every supported action and network', () => {
    const sentences: Record<string, string> = {
      'bridge-base-sepolia-arbitrum-sepolia': 'bridge 5 USDC from Base Sepolia to Arbitrum Sepolia via auto slippage 100 bps',
      'bridge-base-arbitrum-one': 'bridge 5 USDC from Base to Arbitrum via auto slippage 100 bps',
      'swap-base': 'swap 2 USDC to WETH on Base slippage 50 bps',
      'swap-base-sepolia': 'swap 1 USDC to WETH on Base Sepolia slippage 50 bps',
      'swap-ethereum-sepolia': 'swap 1 USDC to WETH on Ethereum Sepolia slippage 50 bps',
      'swap-solana': 'swap 1 USDC to SOL on Solana slippage 50 bps',
      'swap-solana-devnet': 'swap 1 devUSDC to SOL on Solana Devnet slippage 50 bps',
      'transfer-solana': 'send 1 USDC to CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH on Solana',
      'transfer-solana-devnet': 'send 0.01 SOL to CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH on Solana Devnet',
      'transfer-ethereum-sepolia': 'transfer 0.000001 ETH on Ethereum Sepolia',
      'transfer-robinhood-testnet': 'transfer 0.000001 ETH on Robinhood Chain Testnet',
      'supply-base-sepolia': 'supply 1 USDC to Aave on Base Sepolia beneficiary 0x0000000000000000000000000000000000000001',
      'supply-ethereum-sepolia': 'supply 0.001 WBTC to Aave on Ethereum Sepolia beneficiary 0x0000000000000000000000000000000000000001',
      'borrow-base-sepolia': 'borrow 1 USDC from Aave on Base Sepolia beneficiary 0x0000000000000000000000000000000000000001',
      'borrow-ethereum-sepolia': 'borrow 0.001 WBTC from Aave on Ethereum Sepolia beneficiary 0x0000000000000000000000000000000000000001',
      'repay-base-sepolia': 'repay 1 USDC to Aave on Base Sepolia beneficiary 0x0000000000000000000000000000000000000001',
      'repay-ethereum-sepolia': 'repay 0.001 WBTC to Aave on Ethereum Sepolia beneficiary 0x0000000000000000000000000000000000000001',
      'withdraw-base-sepolia': 'withdraw 1 USDC from Aave on Base Sepolia',
      'withdraw-ethereum-sepolia': 'withdraw 0.001 WBTC from Aave on Ethereum Sepolia',
      'add-liquidity-base-sepolia': 'add liquidity 10 USDC and 0.005 WETH ticks 189960 to 200040 on Base Sepolia slippage 100 bps',
      'add-liquidity-ethereum-sepolia': 'add liquidity 10 USDC and 0.005 WETH ticks 189960 to 200040 on Ethereum Sepolia slippage 100 bps',
      'add-liquidity-solana-devnet': 'add liquidity 0.01 SOL and 0.3 devUSDC ticks -29952 to -25600 on Solana Devnet slippage 100 bps',
      'add-liquidity-solana': 'add liquidity 0.01 SOL and 0.3 USDC ticks -29952 to -25600 on Solana slippage 100 bps',
      'add-liquidity-solana-meteora': 'add meteora liquidity 0.01 SOL and 1 USDC from 118 to 128 USDC per SOL on Solana slippage 100 bps',
      'lending-composition-base-sepolia': 'compose supply 10 USDC to Aave then borrow 2 USDC then swap borrowed USDC to WETH on Base Sepolia slippage 100 bps owner 0x0000000000000000000000000000000000000001',
      // BUILD-RH-002: Robinhood Chain (real funds) — the bridge routes in and out, a catalog swap, a position and a transfer.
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
      'transfer-bitcoin': 'send 0.001 BTC on Bitcoin to bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq',
      'transfer-base': 'transfer 1 USDC on Base',
      'supply-base': `supply 1 USDC to Aave on Base beneficiary 0x0000000000000000000000000000000000000001`,
      'borrow-base': `borrow 1 USDC from Aave on Base beneficiary 0x0000000000000000000000000000000000000001`,
      'repay-base': `repay 1 USDC to Aave on Base beneficiary 0x0000000000000000000000000000000000000001`,
      'withdraw-base': 'withdraw 1 USDC from Aave on Base',
      // BUILD-ARB-001: append Phase 2/4/5 examples; every earlier sentence remains unchanged.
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
      // BUILD-FLOFI-POST-257-HOTFIX-001 (P0-3): the Universal Bridge between EVM mainnets with its own destination asset, as the chat writes it.
      ...Object.fromEntries((['base', 'arbitrum-one', 'ethereum', 'robinhood'] as const).flatMap(source => (['base', 'arbitrum-one', 'ethereum', 'robinhood'] as const)
        .filter(destination => destination !== source).map(destination => {
          const name = { base: 'Base', 'arbitrum-one': 'Arbitrum One', ethereum: 'Ethereum', robinhood: 'Robinhood Chain' }, output = destination === 'robinhood' ? 'USDG' : 'USDC';
          return [`bridge-${source}-${destination}-native-to-stable`, `bridge 0.001 ETH from ${name[source]} to ${name[destination]} receive ${output} via best slippage 100 bps`];
        }))),
      // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001: one Batch Payment, written as the chat's exact grammar. Its payees are the examples' own
      // (`strategy-examples.ts` EXAMPLE_PAYEES): the former 0x…02 / 0x…03 are precompile addresses a Batch Payment now refuses as payees.
      'batch-payment-robinhood': 'pay 1 USDG to 0x1234567890abcdef1234567890abcdef12345678 and 2 USDG to 0xabcdef0123456789abcdef0123456789abcdef01 on Robinhood Chain',
      'batch-payment-base': 'pay 25 USDC to 0x1234567890abcdef1234567890abcdef12345678 and 50 USDC to 0xabcdef0123456789abcdef0123456789abcdef01 on Base',
      'batch-payment-arbitrum': 'pay 5 USDC to 0x1234567890abcdef1234567890abcdef12345678, 10 USDC to 0xabcdef0123456789abcdef0123456789abcdef01 on Arbitrum One',
      'batch-payment-ethereum': 'batch pay 5 USDC to 0x1234567890abcdef1234567890abcdef12345678 and 10 USDC to 0xabcdef0123456789abcdef0123456789abcdef01 on Ethereum',
      // KAN-20: the Solana Batch Payment example, recipients exactly as written (base58 is case-sensitive).
      'batch-payment-bitcoin': 'pay 0.001 BTC to bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq and 200000 sats to bc1qcg3j7eq9qdj7ymd8wcw35jeasdjk63sud6lyk8 on Bitcoin',
      'batch-payment-solana': 'pay 1 USDC to CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH and 2 USDC to 92yJ8DJi8fbWhAjeK39QZWR1skhE39MzE4etRiWMzntw on Solana',
      // BTC-NATIVE-001: Buy Bitcoin (native BTC to an explicit Bitcoin address) is the same universal grammar.
      ...Object.fromEntries(([['base', 'Base', 'USDC', '50'], ['arbitrum-one', 'Arbitrum One', 'USDC', '50'], ['ethereum', 'Ethereum', 'USDC', '50'],
        ['robinhood', 'Robinhood Chain', 'ETH', '0.01'], ['solana', 'Solana', 'USDC', '50']] as const).map(([key, name, asset, amount]) => [`buy-bitcoin-${key}-${asset.toLowerCase()}`,
        `bridge ${amount} ${asset} from ${name} to Bitcoin receive BTC to bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq via relay slippage 100 bps`])),
      // BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: a Bitcoin-origin conversion is the same universal grammar (Relay only; the connected destination wallet).
      ...Object.fromEntries(([['base', 'Base', 'ETH'], ['arbitrum-one', 'Arbitrum One', 'ETH'], ['ethereum', 'Ethereum', 'ETH'], ['robinhood', 'Robinhood Chain', 'ETH'],
        ['solana', 'Solana', 'SOL']] as const).map(([key, name, output]) => [`bitcoin-origin-${key}-${output.toLowerCase()}`,
        `bridge 0.001 BTC from Bitcoin to ${name} receive ${output} via relay slippage 100 bps`])),
    };
    expect(Object.keys(sentences).sort()).toEqual(STRATEGY_EXAMPLES.map(e => e.id).sort());
    for (const example of STRATEGY_EXAMPLES) {
      const c = composed(example.strategy);
      expect(JSON.stringify(c.workflow), example.id).toBe(JSON.stringify(dappChat(sentences[example.id]!)));
    }
  });

  it('is deterministic: the same spec (and its normalized form) yields the same IR and hash', () => {
    for (const example of STRATEGY_EXAMPLES) {
      const a = composed(example.strategy), b = composed(structuredClone(example.strategy)), n = composed(a.strategy);
      expect(b.workflowHash).toBe(a.workflowHash);
      expect(n.workflowHash).toBe(a.workflowHash);
      expect(JSON.stringify(n.workflow)).toBe(JSON.stringify(a.workflow));
    }
    // Address case never changes the IR.
    const lower = composed({ action: 'supply', network: 'base-sepolia', asset: 'USDC', amount: '1', beneficiary: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd' });
    const upper = composed({ action: 'supply', network: 'base-sepolia', asset: 'USDC', amount: '1', beneficiary: '0xABCDEFABCDEFABCDEFABCDEFABCDEFABCDEFABCD' });
    expect(upper.workflowHash).toBe(lower.workflowHash);
  });

  it('fails closed on unsupported combinations instead of guessing', () => {
    const bridge = { action: 'bridge', sourceNetwork: 'base-sepolia', destinationNetwork: 'arbitrum-sepolia', asset: 'USDC', amount: '5' };
    expect(refused({ ...bridge, destinationNetwork: 'arbitrum-one' }).code).toBe('ROUTER_PAIR_UNSUPPORTED');
    expect(refused({ ...bridge, amount: '50' }).code).toMatch(/AMOUNT/);
    expect(refused({ ...bridge, amount: '0' }).code).toMatch(/AMOUNT/);
    // Whole-name/symbol references are schema-valid; supported assets remain a canonical route decision.
    expect(refused({ ...bridge, asset: 'ETH' }).code).toBe('ROUTER_PAIR_UNSUPPORTED');
    expect(refused({ ...bridge, slippageBps: 0 }).code).toBe('ROUTER_SLIPPAGE_OUT_OF_RANGE');
    expect(refused({ ...bridge, slippageBps: 5000 }).code).toMatch(/SLIPPAGE/);
    expect(refused({ ...bridge, recipient: '0x0000000000000000000000000000000000000000' }).code).toBe('ROUTER_RECIPIENT_INVALID');
    expect(refused({ action: 'supply', network: 'ethereum-sepolia', asset: 'USDC', amount: '1', beneficiary: OWNER }).code).toBe('SUPPLY_DEPLOYMENT_UNSUPPORTED');
    expect(refused({ action: 'supply', network: 'base-sepolia', asset: 'USDC', amount: '1', beneficiary: '0x0000000000000000000000000000000000000000' }).code).toMatch(/INVALID/);
    expect(refused({ action: 'swap', network: 'base-sepolia', inputAsset: 'SOL', outputAsset: 'WETH', amount: '1' }).code).toBe('SWAP_ASSET_PAIR_UNSUPPORTED');
    expect(refused({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'USDC', amount: '1' }).code).toBe('INVALID_ASSET_PAIR');
    expect(refused({ action: 'swap', network: 'solana', inputAsset: 'devUSDC', outputAsset: 'SOL', amount: '1' }).code).toBe('SOLANA_MINT_UNSUPPORTED');
    expect(refused({ action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '1.1234567' }).code).toBe('AMOUNT_PRECISION');
    expect(refused({ action: 'add_liquidity', network: 'base-sepolia', maxAmounts: { SOL: '1', devUSDC: '1' }, range: { unit: 'tick', lower: '0', upper: '10' } }).code)
      .toBe('LIQUIDITY_ASSET_PAIR_UNSUPPORTED');
    expect(refused({ action: 'add_liquidity', network: 'base-sepolia', maxAmounts: { USDC: '1', WETH: '0.001' }, range: { unit: 'tick', lower: '10', upper: '5' } }).code)
      .toBe('UNISWAP_LIQUIDITY_RANGE_INVALID');
    expect(refused({ action: 'lending_composition', network: 'base-sepolia', asset: 'USDC', supplyAmount: '10', borrowAmount: '2', outputAsset: 'WETH', owner: OWNER,
      slippageBps: 1000 }).code).toBe('LENDING_INPUT_INVALID');
  });

  it('rejects malformed, extended or injected input by schema, without echoing values', () => {
    const base = { action: 'bridge', sourceNetwork: 'base-sepolia', destinationNetwork: 'arbitrum-sepolia', asset: 'USDC', amount: '5' };
    const key = '0x' + 'ab'.repeat(32), words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima';
    const cases: [unknown, string][] = [
      [{ ...base, amount: '1e3' }, '/amount'], [{ ...base, amount: '-5' }, '/amount'], [{ ...base, amount: 5 }, '/amount'],
      [{ ...base, sourceNetwork: 'optimism' }, '/sourceNetwork'], [{ ...base, asset: '0x123' }, '/asset'],
      [{ ...base, calldata: '0xa9059cbb' }, '/calldata'], [{ ...base, to: OWNER, data: '0x' }, '/to'], [{ ...base, chainId: 'eip155:1' }, '/chainId'],
      [{ ...base, privateKey: key }, '/privateKey'], [{ ...base, mnemonic: words }, '/mnemonic'], [{ ...base, [key]: 1 }, '/'],
      [{ ...base, recipient: key }, '/recipient'], [{ ...base, version: 2 }, '/version'],
      [{ action: 'send_transaction', to: OWNER, data: '0x' }, '/action'], [{ action: 'sign', message: words }, '/action'],
      [null, '/action'], ['bridge 5 USDC', '/action'], [[base], '/action'],
    ];
    for (const [input, path] of cases) {
      const result = refused(input);
      expect(result.code).toBe('STRATEGY_SCHEMA_INVALID');
      expect(result.issues.some(issue => issue.path.startsWith(path)), JSON.stringify(result.issues)).toBe(true);
      const echoed = JSON.stringify(result);
      expect(echoed).not.toContain(key);
      expect(echoed).not.toContain('alpha bravo');
      expect(echoed).not.toContain('1e3');
    }
  });

  it('binds later calls to the composed hash: a changed strategy is a conflict, never a silent replacement', () => {
    const spec: StrategySpec = { action: 'bridge', sourceNetwork: 'base-sepolia', destinationNetwork: 'arbitrum-sepolia', asset: 'USDC', amount: '5' };
    const first = composed(spec);
    expect(composeBound(spec, first.workflowHash)).toMatchObject({ ok: true, workflowHash: first.workflowHash });
    expect(composeBound({ ...spec, amount: '4' }, first.workflowHash)).toEqual({ ok: false, code: 'STRATEGY_WORKFLOW_HASH_MISMATCH', issues: [] });
    expect(composeBound({ ...spec, recipient: OWNER }, first.workflowHash)).toMatchObject({ ok: false, code: 'STRATEGY_WORKFLOW_HASH_MISMATCH' });
    expect(composeBound(spec, undefined).ok).toBe(true);
  });

  it('reviews deterministically and never approves', () => {
    const testnet = reviewComposition(composed(STRATEGY_EXAMPLES[0]!.strategy));
    expect(testnet.environment).toBe('PUBLIC_TESTNET');
    expect(testnet.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ level: 'BLOCK', code: 'ROUTER_ROUTE_REQUIRED', source: 'LINTER' }),
      expect.objectContaining({ level: 'INFORMATION', code: 'WALLET_NOT_CONNECTED', source: 'CAPABILITY' }),
      expect.objectContaining({ level: 'INFORMATION', code: 'OWNER_APPROVAL_REQUIRED' })]));
    expect(testnet.capability).toMatchObject({ executionImplementedForOwnerWallet: true, evidenceCeiling: null });
    const mainnet = reviewComposition(composed({ action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '5', recipient: OWNER }));
    expect(mainnet.findings.map(f => f.code)).toEqual(expect.arrayContaining(['REAL_FUNDS', 'EXPLICIT_RECIPIENT']));
    // BUILD-BASE-001 (intentional change): Base mainnet Uniswap is an owner-wallet capability (real funds, quote required, deployment-gated);
    // nothing is demonstrated, so no evidence ceiling is claimed.
    const swap = reviewComposition(composed({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '2' }));
    expect(swap.findings).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'WARNING', code: 'REAL_FUNDS' }),
      expect.objectContaining({ level: 'BLOCK', code: 'UNQUOTED_EXECUTION_UNAVAILABLE' })]));
    expect(swap.capability).toMatchObject({ executionImplementedForOwnerWallet: true, evidenceCeiling: null });
    const lending = reviewComposition(composed(STRATEGY_EXAMPLES.find(e => e.id === 'lending-composition-base-sepolia')!.strategy));
    expect(lending.findings.map(f => f.code)).toContain('DEBT_REMAINS');
  });
});

describe('BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: the coin named by its network (ChatGPT / Claude MCP)', () => {
  it.each(['Solana', 'sol', 'SOL'])('a Solana swap of %s is a swap of native SOL', written => {
    const c = composed({ action: 'swap', network: 'solana', inputAsset: written, outputAsset: 'usdc', amount: '0.001' });
    // Canonical in the published strategy (MCP review F1): one meaning, one strategy and one workflow hash.
    expect(c.strategy).toMatchObject({ action: 'swap', network: 'solana', inputAsset: 'SOL', outputAsset: 'USDC', amount: '0.001' });
    expect(c.workflowHash).toBe(composed({ action: 'swap', network: 'solana', inputAsset: 'SOL', outputAsset: 'USDC', amount: '0.001' }).workflowHash);
    expect(c.steps.map(step => step.kind)).toEqual(['SWAP']);
  });
  it('devnet keeps its exact runtime keys (MCP review F2) and a mainnet devUSDC stays refused', () => {
    expect(refused({ action: 'swap', network: 'solana', inputAsset: 'devUSDC', outputAsset: 'SOL', amount: '1' }).code).toBe('SOLANA_MINT_UNSUPPORTED');
    expect(refused({ action: 'swap', network: 'solana', inputAsset: 'solanas', outputAsset: 'USDC', amount: '1' }).code).toBe('SOLANA_MINT_UNSUPPORTED');
  });
  it('"Solana" as a bridge asset is native SOL, never a verified SPL token with that display name', async () => {
    const { resolveUniversalAsset } = await import('../domain/universal-bridge-authoring');
    expect(resolveUniversalAsset('solana', 'Solana')).toEqual({ asset: { kind: 'NATIVE', decimals: 9 }, symbol: 'SOL' });
  });
});

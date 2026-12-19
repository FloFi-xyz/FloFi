// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION: the Bitcoin-origin conversion as a strategy (MCP, channels, the Developer API all send it): `bitcoin` is a
 * bridge source composed into the canonical universal bridge node (Relay only, the verified route matrix, an explicit recipient or the connected
 * destination wallet), it can only start a workflow, and the four sequential compositions bind the next step to what the bridge actually delivered.
 */
import { describe, expect, it } from 'vitest';
import { isBitcoinOriginBridgeNode, readBitcoinOriginBridge, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { composeStrategy, composeWorkflow, type Composition } from './strategy-engine';
import { compileSchema, PublicStrategyInputSchema } from './strategy-spec';
import { workflowPlan } from '../mcp/execution';
import { isBitcoinApproval } from '../platform/approvals';

const compose = (spec: unknown): Composition => { const c = composeStrategy(spec); if (!c.ok) throw new Error(c.code); return c; };
const EVM = '0x1111111111111111111111111111111111111111', SOLANA = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH';
const btc = (patch: Record<string, unknown> = {}) => ({ action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: 'base', asset: 'BTC', outputAsset: 'USDC', amount: '0.01', ...patch });
type IrNode = SemanticWorkflow['nodes'][number];
const node = (c: Composition): IrNode[] => (c.workflow as unknown as SemanticWorkflow).nodes.filter(n => !n.actionType.startsWith('mock-'));

describe('a Bitcoin-origin conversion composes to the canonical universal bridge node', () => {
  it('forces Relay whatever the routing default, and leaves the recipient to the connected destination wallet', () => {
    for (const routing of [undefined, 'auto', 'best', 'relay'] as const) {
      const c = compose(btc(routing ? { routing } : {}));
      expect(c.strategy).toEqual({ version: 1, action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: 'base', asset: 'BTC', outputAsset: 'USDC', amount: '0.01',
        routing: 'relay', slippageBps: 100 });
      const [bridge] = node(c);
      expect(isBitcoinOriginBridgeNode(bridge!)).toBe(true);
      expect(readBitcoinOriginBridge(bridge!)).toEqual({ nodeId: bridge!.nodeId, destinationChain: 'eip155:8453',
        outputAsset: { kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' }, outputDecimals: 6, amountSats: '1000000',
        recipient: 'CONNECTED_DESTINATION_WALLET', slippageBps: 100 });
      expect(c.fundsClass).toBe('REAL_FUNDS');
    }
    // One meaning, one hash: the default and the explicit Relay policy are the same strategy.
    expect(compose(btc()).workflowHash).toBe(compose(btc({ routing: 'relay' })).workflowHash);
    expect(compose(btc()).notes.join(' ')).toMatch(/sign the deposit in FloFi; no agent, chat or channel can sign it/);
  });

  it('defaults to the destination native coin and keeps an explicit recipient in the destination format', () => {
    expect(compose(btc({ destinationNetwork: 'solana', outputAsset: undefined })).strategy).toMatchObject({ outputAsset: 'SOL' });
    expect(compose(btc({ destinationNetwork: 'robinhood', outputAsset: undefined })).strategy).toMatchObject({ outputAsset: 'ETH' });
    expect(compose(btc({ recipient: EVM.toUpperCase().replace('0X', '0x') })).strategy).toMatchObject({ recipient: EVM });
    expect(compose(btc({ destinationNetwork: 'solana', outputAsset: 'USDT', recipient: SOLANA })).strategy).toMatchObject({ recipient: SOLANA });
    expect(readBitcoinOriginBridge(node(compose(btc({ recipient: EVM })))[0]!).recipient).toBe(EVM);
    // The exact contract@decimals of a verified output, or "Solana" written for SOL, is that same canonical asset (one meaning, one hash).
    expect(compose(btc({ outputAsset: '0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913@6' })).workflowHash).toBe(compose(btc()).workflowHash);
    expect(compose(btc({ destinationNetwork: 'solana', outputAsset: 'solana' })).strategy).toMatchObject({ outputAsset: 'SOL' });
    expect(composeStrategy(btc({ outputAsset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913@18' }))).toMatchObject({ ok: false, code: 'BITCOIN_BRIDGE_ROUTE_UNSUPPORTED' });
    // A verified output the loaded catalog does not name by its symbol is named by its exact contract (never another token's symbol), the same node either way.
    const usdt = compose(btc({ destinationNetwork: 'arbitrum-one', outputAsset: 'USDT' }));
    expect(usdt.strategy).toMatchObject({ outputAsset: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9@6' });
    expect(compose(btc({ destinationNetwork: 'arbitrum-one', outputAsset: '0xFD086BC7CD5C481DCC9C85EBE478A1C0B69FCBB9@6' })).workflowHash).toBe(usdt.workflowHash);
    expect(readBitcoinOriginBridge(node(usdt)[0]!).outputAsset).toEqual({ kind: 'TOKEN', address: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9' });
  });

  it('refuses anything outside the verified route matrix, another provider, another asset or a non-account destination', () => {
    const refused = (patch: Record<string, unknown>) => { const c = composeStrategy(btc(patch)); return c.ok ? 'COMPOSED' : c.code; };
    expect(refused({ outputAsset: 'USDT' })).toBe('BITCOIN_BRIDGE_ROUTE_UNSUPPORTED');              // Base: ETH and USDC only
    expect(refused({ destinationNetwork: 'robinhood', outputAsset: 'USDC' })).not.toBe('COMPOSED');
    for (const routing of ['lifi', 'mayan', 'across']) expect(refused({ routing })).toBe('UNIVERSAL_BITCOIN_SOURCE_PROVIDER_UNSUPPORTED');
    expect(refused({ asset: 'WBTC' })).toBe('UNIVERSAL_ASSET_UNKNOWN');
    expect(refused({ destinationNetwork: 'bitcoin', outputAsset: 'BTC' })).not.toBe('COMPOSED');
    expect(refused({ destinationNetwork: 'arbitrum-sepolia' })).toBe('BITCOIN_BRIDGE_DESTINATION_UNSUPPORTED');
    expect(refused({ amount: '0.000000001' })).toBe('UNIVERSAL_AMOUNT_INVALID');                      // below one satoshi
    expect(refused({ recipient: SOLANA })).toBe('UNIVERSAL_RECIPIENT_INVALID');                        // a Solana key for Base
    expect(refused({ recipient: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq' })).toBe('UNIVERSAL_RECIPIENT_INVALID');
  });

  it('is part of the public contract (MCP, Developer API) as a bridge source', () => {
    const publicInput = compileSchema(PublicStrategyInputSchema);
    expect(publicInput.check(btc())).toBe(true);
    expect(publicInput.check({ action: 'transfer', network: 'bitcoin', asset: 'BTC', amount: '0.001', recipient: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq' })).toBe(true);
    expect(publicInput.check({ action: 'swap', network: 'bitcoin', inputAsset: 'BTC', outputAsset: 'USDC', amount: '1' })).toBe(false);
  });

  it('is one Bitcoin approval (the native BTC flow), as a native BTC transfer is; a composition is a sequence', () => {
    const one = composeWorkflow(btc());
    if (!one.ok) throw new Error(one.code);
    const plan = workflowPlan(one);
    expect(plan).toMatchObject({ kind: 'SINGLE_FLOW', flow: 'bitcoin-transfer', fundsClass: 'REAL_FUNDS', networks: ['bitcoin', 'base'],
      steps: [{ action: 'bridge', network: 'bitcoin', destinationNetwork: 'base', flow: 'bitcoin-transfer' }] });
    expect(isBitcoinApproval(plan)).toBe(true);
    const transfer = composeWorkflow({ action: 'transfer', network: 'bitcoin', asset: 'BTC', amount: '0.001', recipient: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq' });
    if (!transfer.ok) throw new Error(transfer.code);
    expect(isBitcoinApproval(workflowPlan(transfer))).toBe(true);
    // A transfer whose stored plan predates `destinationNetwork` still reads as a Bitcoin approval.
    const legacy = workflowPlan(transfer);
    expect(isBitcoinApproval({ ...legacy, steps: legacy.steps.map(step => Object.fromEntries(Object.entries(step).filter(([key]) => key !== 'destinationNetwork'))) } as unknown as typeof legacy))
      .toBe(true);
    const run = workflowPlan(one, { run: true });
    expect(run.kind).toBe('SEQUENTIAL');
    expect(isBitcoinApproval(run)).toBe(false);
  });
});

describe('sequential compositions spend what the Bitcoin-origin bridge actually delivered', () => {
  const SEQUENCES = {
    'BTC → USDC on Base → Aave supply': [btc(), { action: 'supply', network: 'base', asset: 'USDC', amount: '500', beneficiary: EVM }],
    'BTC → USDC on Arbitrum → transfer': [btc({ destinationNetwork: 'arbitrum-one' }), { action: 'transfer', network: 'arbitrum-one', asset: 'USDC', amount: '500', recipient: EVM }],
    'BTC → SOL on Solana → Jupiter swap': [btc({ destinationNetwork: 'solana', outputAsset: 'SOL' }), { action: 'swap', network: 'solana', inputAsset: 'SOL', outputAsset: 'USDC', amount: '5' }],
    'BTC → SOL on Solana → Kamino supply': [btc({ destinationNetwork: 'solana', outputAsset: 'SOL' }), { action: 'supply', network: 'solana', protocol: 'kamino', asset: 'SOL', amount: '5' }],
    'BTC → USDC on Ethereum → swap': [btc({ destinationNetwork: 'ethereum' }), { action: 'swap', network: 'ethereum', inputAsset: 'USDC', outputAsset: 'WETH', amount: '500' }],
  } as const;
  for (const [name, steps] of Object.entries(SEQUENCES)) it(name, () => {
    const w = composeWorkflow({ version: 2, steps, bindings: [{ step: 1, amountFrom: 0, consume: 'ALL' }] });
    if (!w.ok) throw new Error(`${name}: ${w.code}`);
    const delivered = readBitcoinOriginBridge(node(w.steps[0]!)[0]!);
    // The binding names exactly the asset the bridge delivers on the destination network; the step's own amount is only its cap.
    expect(w.bindings).toHaveLength(1);
    expect(w.bindings[0]).toMatchObject({ step: 1, amountFrom: 0, consume: 'ALL', asset: { chainId: delivered.destinationChain, decimals: delivered.outputDecimals } });
    if (delivered.outputAsset.kind === 'TOKEN') expect(w.bindings[0]!.asset.address.toLowerCase()).toBe(delivered.outputAsset.address.toLowerCase());
    expect(w.notes.join(' ')).toMatch(/Step 2 spends all of what step 1 actually delivers \(after reconciliation\)/);
    const plan = workflowPlan(w);
    expect(plan).toMatchObject({ kind: 'SEQUENTIAL', fundsClass: 'REAL_FUNDS' });
    expect(plan.steps[0]).toMatchObject({ action: 'bridge', network: 'bitcoin', flow: 'bitcoin-transfer' });
    expect(plan.steps[1]!.flow).not.toBeNull();
    expect(isBitcoinApproval(plan)).toBe(false);
  });

  it('never binds to an explicit recipient\'s delivery, and a Bitcoin-origin conversion only starts a workflow', () => {
    const toOther = composeWorkflow({ version: 2, steps: [btc({ recipient: EVM }), SEQUENCES['BTC → USDC on Base → Aave supply'][1]], bindings: [{ step: 1, amountFrom: 0 }] });
    expect(toOther).toMatchObject({ ok: false, code: 'WORKFLOW_BINDING_PRODUCER_UNSUPPORTED' });
    const later = composeWorkflow({ version: 2, steps: [{ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '1' }, btc()] });
    expect(later).toMatchObject({ ok: false, code: 'BITCOIN_ORIGIN_BRIDGE_FIRST_STEP_ONLY', issues: [{ path: '/steps/1' }] });
    // A native BTC transfer stays isolated.
    const transfer = { action: 'transfer', network: 'bitcoin', asset: 'BTC', amount: '0.001', recipient: 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq' };
    expect(composeWorkflow({ version: 2, steps: [btc(), transfer] })).toMatchObject({ ok: false, code: 'BITCOIN_TRANSFER_ISOLATED_ONLY' });
  });

  it('the canonical node of a composition step is the same node as a single conversion (one hash per step)', () => {
    const w = composeWorkflow({ version: 2, steps: SEQUENCES['BTC → USDC on Ethereum → swap'], bindings: [{ step: 1, amountFrom: 0 }] });
    if (!w.ok) throw new Error(w.code);
    expect(w.steps[0]!.workflowHash).toBe(compose(btc({ destinationNetwork: 'ethereum' })).workflowHash);
    expect((w.steps[0]!.workflow as SemanticWorkflow).nodes.filter(isBitcoinOriginBridgeNode)).toHaveLength(1);
  });
});

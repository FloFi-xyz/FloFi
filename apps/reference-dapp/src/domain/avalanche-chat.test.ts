// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AVALANCHE-001: asking for Avalanche C-Chain in the chat, with a scripted model. It proves the plan and its refusals, not what a real model understands. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { process.env.NEXT_PUBLIC_FLOFI_AVALANCHE = 'on'; });
import { parseLocalCommand } from './commands';
import { editorReducer, initialEditor } from './editor';
import { act, CopilotSession, intent } from './copilot-session.test-harness';
import { feeOnTopFor } from './amount-shortcuts';
import { feeOnTopOf } from '../platform-fee/networks';
import { platformFeeFacts } from './assistant-facts';
import { capabilityText } from './authoring-capabilities';
import { setActiveNetworkScope } from './network-scope';
import { portfolioIntent } from './portfolio-intent';
import { copilotSupportsSection } from '../server/copilot-capabilities';
import { composeStrategy, dappReviewContext } from '../engine/strategy-engine';
import { AVALANCHE_EXAMPLES } from '../engine/strategy-examples';

const CHAIN = 'eip155:43114', WAVAX = '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7', USDC = '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e', OWNER = '0x0000000000000000000000000000000000000001';
beforeAll(() => { setActiveNetworkScope('PUBLIC_MAINNET'); }); afterAll(() => { setActiveNetworkScope(null); });
const typed = (sentence: string) => { const state = initialEditor(), context = dappReviewContext(), after = editorReducer(state, parseLocalCommand(sentence, state.workflow, context, null), context); if (after.error) throw new Error(after.error); return after.workflow; };
const asked = (text: string, model: Record<string, unknown>) => { const session = new CopilotSession(); session.walletChainId = CHAIN; session.say(text, model); return { session, turn: session.turns.at(-1)!, nodes: () => { if (session.pending) session.apply(); return session.workflow.nodes; } }; };

describe('one plan, whoever writes it', () => {
  const sentences: Readonly<Record<string, string>> = { 'swap-avalanche': 'swap 10 USDC to WAVAX on Avalanche slippage 50 bps', 'supply-avalanche': `supply 1 USDC to Aave on Avalanche beneficiary ${OWNER}`, 'borrow-avalanche': `borrow 1 USDC from Aave on Avalanche beneficiary ${OWNER}`,
    'repay-avalanche': `repay 1 USDC to Aave on Avalanche beneficiary ${OWNER}`, 'withdraw-avalanche': 'withdraw 1 USDC from Aave on Avalanche', 'transfer-avalanche': 'transfer 0.1 AVAX on Avalanche',
    ...Object.fromEntries([['base', 'Base', 'USDC'], ['arbitrum-one', 'Arbitrum One', 'USDC'], ['ethereum', 'Ethereum', 'USDC'], ['robinhood', 'Robinhood Chain', 'USDG'], ['solana', 'Solana', 'USDC']].map(([key, name, asset]) => [`bridge-${key}-avalanche`, `bridge 5 ${asset} from ${name} to Avalanche receive USDC via best slippage 100 bps`])) };
  const examples = AVALANCHE_EXAMPLES;
  it('has a sentence for every example', () => { expect(examples.map(({ id }) => id).sort()).toEqual(Object.keys(sentences).sort()); });
  it.each(examples)('$id', ({ id, strategy }) => {
    const composed = composeStrategy(strategy); if (!composed.ok) throw new Error(composed.code);
    expect(JSON.stringify(composed.workflow)).toBe(JSON.stringify(typed(sentences[id]!))); expect(composed.fundsClass).toBe('REAL_FUNDS');
  });
});

describe('in a conversation', () => {
  it('wraps and unwraps its own coin, and never ether there', () => {
    const wrap = typed('wrap 0.1 AVAX to WAVAX on Avalanche'); expect(JSON.stringify(wrap.nodes[0])).toContain(WAVAX); expect(JSON.stringify(wrap.nodes[0])).not.toMatch(/"ETH"/);
    expect(JSON.stringify(typed('unwrap 0.1 WAVAX to AVAX on Avalanche').nodes[0])).toContain(WAVAX); expect(() => typed('wrap 0.1 ETH to WETH on Avalanche')).toThrow(); expect(() => typed('wrap 0.1 AVAX to WAVAX on Base')).toThrow();
  });
  it('plans a swap, a bridge to Avalanche and a deposit there as one workflow of three steps', () => {
    const { nodes } = asked('Swap 0.01 ETH to USDC on Arbitrum, bridge 20 USDC to Avalanche and supply 19 USDC on Aave', intent.composition([act.swap({ network: 'ARBITRUM', inputAsset: 'ETH', outputAsset: 'USDC', amount: '0.01' } as never),
      act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'AVALANCHE', asset: 'USDC', outputAsset: 'USDC', amount: '20', routing: 'BEST' } as never), act.lending('SUPPLY', { network: 'AVALANCHE', asset: 'USDC', amount: '19' } as never)]) as never);
    expect(nodes().map(({ actionType, chainId }) => [actionType, chainId])).toEqual([['asset.swap.exact-input', 'eip155:42161'], ['asset.bridge', 'eip155:42161'], ['supply', CHAIN]]); expect(JSON.stringify(nodes()[2])).toContain(USDC);
  });
  it('refuses a bridge that starts on Avalanche and a batch of payments there, with nothing added', () => {
    for (const destinationNetwork of ['BASE', 'ETHEREUM', 'ROBINHOOD']) for (const routing of [null, 'AUTO', 'RELAY']) {
      const { session, turn } = asked(`Bridge 20 USDC from Avalanche to ${destinationNetwork === 'BASE' ? 'Base' : destinationNetwork === 'ETHEREUM' ? 'Ethereum' : 'Robinhood Chain'}`, intent.action(act.bridge({ sourceNetwork: 'AVALANCHE', destinationNetwork, asset: 'USDC', amount: '20', routing })));
      expect(turn.reply?.kind, destinationNetwork).toBe('UNSUPPORTED'); expect(session.pending).toBeNull(); expect(session.workflow.nodes).toEqual([]);
    }
    expect(() => typed(`pay 5 USDC to 0x1234567890abcdef1234567890abcdef12345678, 10 USDC to 0xabcdef0123456789abcdef0123456789abcdef01 on Avalanche`)).toThrow('BATCH_PAYMENT_NETWORK_UNSUPPORTED');
  });
  it('is among the networks asked about for a coin it has, and not for ether', () => {
    const options = (asset: string) => { const { turn } = asked(`Swap 5 USDC to ${asset}`, intent.action(act.swap({ inputAsset: 'USDC', outputAsset: asset, amount: '5' } as never)) as never); return turn.reply && 'options' in turn.reply ? turn.reply.options : []; };
    expect(options('LINK')).toContain('Avalanche'); for (const asset of ['ETH', 'WETH']) { expect(options(asset)).toContain('Base'); expect(options(asset)).not.toContain('Avalanche'); }
  });
  it('asks what should arrive when the asset is not USDC, and never changes it in silence', () => {
    const { session, turn } = asked('Bridge 0.01 ETH from Base to Avalanche', intent.action(act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'AVALANCHE', asset: 'ETH', amount: '0.01' } as never)) as never);
    expect(turn.reply).toMatchObject({ kind: 'CLARIFICATION', options: ['USDC'] }); expect(session.pending).toBeNull(); expect(session.workflow.nodes).toEqual([]);
  });
  it('asks where a bridge to Avalanche starts, among the networks it can', () => {
    for (const routing of [null, 'AUTO', 'BEST']) expect(asked('Bridge 10 USDC to Avalanche', intent.action(act.bridge({ destinationNetwork: 'AVALANCHE', asset: 'USDC', amount: '10', routing }))).turn.reply)
      .toMatchObject({ kind: 'CLARIFICATION', options: ['Solana', 'Base', 'Arbitrum One', 'Ethereum', 'Robinhood Chain'] });
  });
  it('offers WAVAX for a deposit of AVAX, and never takes one for the other', () => {
    const { session, turn } = asked('Supply 1 AVAX on Aave on Avalanche', intent.action(act.lending('SUPPLY', { network: 'AVALANCHE', asset: 'AVAX', amount: '1' }))); expect(turn.reply).toMatchObject({ kind: 'CLARIFICATION', options: ['WAVAX'] }); expect(session.pending).toBeNull();
  });
  it('tells a model what runs there, what only arrives, and nothing of pools', () => {
    const said = copilotSupportsSection('PUBLIC_MAINNET').split('\n'), line = (start: string) => said.find(item => item.startsWith(start))!;
    expect(line('- SWAP:')).toContain('Avalanche'); expect(line('- TRANSFER:')).toContain('AVAX or any official catalog token on Avalanche'); expect(line('- BRIDGE (universal')).toContain('to Avalanche, where only USDC arrives, never from it');
    expect(line('- SUPPLY, BORROW')).toContain('Avalanche: '); expect(line('- LIQUIDITY') ?? '').not.toContain('Avalanche'); expect(capabilityText('PT')).toContain('para a Avalanche, onde só chega USDC');
  });
  it('keeps no FloFi fee aside from a Max there, and the same one as before elsewhere', () => {
    expect([CHAIN, 'eip155:8453', 'eip155:4663', null].map(chain => feeOnTopFor({ action: 'TRANSFER' }, chain))).toEqual([false, true, true, true]);
  });
  it('holds no FloFi fee back from a payment there, wherever its amount is worked out', () => {
    expect([feeOnTopOf(1_000_000n, CHAIN), feeOnTopOf(1_000_000n, 'eip155:8453'), feeOnTopOf(1_000_000n, 'eip155:4663'), feeOnTopOf(1_000_000n, 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')]).toEqual([0n, 8_000n, 8_000n, 8_000n]);
  });
  it('announces no FloFi fee for a swap there, where none is collected, and the same one as before elsewhere', () => {
    const fee = (sentence: string) => platformFeeFacts(typed(sentence) as never, dappReviewContext()).status;
    expect(fee('swap 10 USDC to WAVAX on Avalanche slippage 50 bps')).toBe('NOT_APPLICABLE'); expect(fee('swap 10 USDC to WETH on Base slippage 50 bps')).toBe('FEEABLE');
  });
  it('reads what is held on Avalanche as that network, and its coin as a coin', () => {
    expect(portfolioIntent('How much do I have on Avalanche?')).toMatchObject({ networks: ['avalanche'] }); expect(portfolioIntent('Quanto tenho na Avalanche?')).toMatchObject({ networks: ['avalanche'] });
  });
});

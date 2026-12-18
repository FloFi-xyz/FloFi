// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-NORA-002: BRS bridging through the shared authoring and discovery infrastructure — Canvas, Web Chat, MCP and Telegram author the same
 * universal bridge node; the automatic route asks LayerZero only for a registered BRS pair (every other bridge keeps its providers and hash);
 * discovery lists LayerZero only where it applies, with its reason when it cannot execute; the Copilot capability text states the six directions.
 */
import { describe, expect, it, vi } from 'vitest';
import { NORA_BRS } from '@defi-workflow-engine/action-registry';
import { UNIVERSAL_NETWORKS, type UniversalRoute, type UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { createUniversalBridgeFromInput, parseUniversalChat, universalBridgeDetails, universalBridgeFields, universalChatSentence, universalRoutingOptions,
  type UniversalBridgeInput } from './universal-bridge-authoring';
import { createUniversalDiscovery } from '../server/universal-router/discovery';
import { layerZeroRequestRefusal, type LayerZeroOftAdapter } from '../server/universal-router/layerzero-oft';
import { copilotSupportsSection } from '../server/copilot-capabilities';

const BRS = NORA_BRS.evm['eip155:8453']!, MINT = NORA_BRS.solana.mint;
const input = (patch: Partial<UniversalBridgeInput>): UniversalBridgeInput => ({ source: 'base', destination: 'ethereum', inputAsset: 'BRS', outputAsset: 'BRS', amount: '500',
  recipient: '', slippage: '50', routing: 'BEST', ...patch });

describe('BUILD-NORA-002: authoring a BRS bridge', () => {
  it.each([['base', 'ethereum'], ['ethereum', 'base'], ['base', 'solana'], ['ethereum', 'solana'], ['solana', 'base'], ['solana', 'ethereum']] as const)(
    '%s → %s: the automatic route also asks LayerZero, for canonical BRS on both sides', (source, destination) => {
      const fields = universalBridgeFields(input({ source, destination }));
      expect(fields.providers).toEqual(['relay', 'lifi', 'mayan', 'across', 'layerzero']);
      expect(fields).toMatchObject({ selection: 'BEST_MINIMUM_OUTPUT', amount: '500000000',
        inputAsset: { kind: 'TOKEN', address: source === 'solana' ? MINT : BRS, decimals: 6 }, outputAsset: { kind: 'TOKEN', address: destination === 'solana' ? MINT : BRS, decimals: 6 },
        recipient: (source === 'solana') !== (destination === 'solana') ? 'CONNECTED_DESTINATION_WALLET' : 'CONNECTED_OWNER' });
    });
  it('leaves every other bridge exactly as before, and refuses LayerZero alone for anything but BRS', () => {
    expect(universalBridgeFields(input({ inputAsset: 'USDC', outputAsset: 'USDC' })).providers).toEqual(['relay', 'lifi', 'mayan', 'across']);
    expect(universalBridgeFields(input({ destination: 'arbitrum-one', outputAsset: 'USDC' })).providers).toEqual(['relay', 'lifi', 'mayan', 'across']);
    expect(() => universalBridgeFields(input({ inputAsset: 'USDC', outputAsset: 'USDC', routing: 'LAYERZERO' }))).toThrow('LAYERZERO_ASSET_NOT_REGISTERED');
    expect(universalBridgeFields(input({ routing: 'LAYERZERO' }))).toMatchObject({ providers: ['layerzero'], selection: 'PREFERENCE_ORDER' });
  });
  it('offers LayerZero as a routing choice only for an executable BRS pair', () => {
    expect(universalRoutingOptions(input({}))).toEqual(['BEST', 'RELAY', 'LIFI', 'MAYAN', 'ACROSS', 'LAYERZERO']);
    // A Solana-source pair is registered but not executable: the automatic route states it; LayerZero alone is neither offered nor authored.
    expect(universalRoutingOptions(input({ source: 'solana', destination: 'base' }))).not.toContain('LAYERZERO');
    expect(() => universalBridgeFields(input({ source: 'solana', destination: 'base', routing: 'LAYERZERO' }))).toThrow('LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED');
    expect(universalRoutingOptions(input({ inputAsset: 'USDC', outputAsset: 'USDC' }))).toEqual(['BEST', 'RELAY', 'LIFI', 'MAYAN', 'ACROSS']);
    expect(universalRoutingOptions(input({ inputAsset: 'not-a-token' }))).not.toContain('LAYERZERO');
  });
  it('round-trips through the node, the Canvas details and the chat sentence', () => {
    const node = createUniversalBridgeFromInput('n1', input({ destination: 'solana' })), details = universalBridgeDetails(node)!;
    expect(details).toMatchObject({ inputSymbol: 'BRS', outputSymbol: 'BRS', routing: 'BEST', amount: '500' });
    const sentence = universalChatSentence(input({ destination: 'solana' }));
    expect(sentence).toBe('bridge 500 BRS from Base to Solana receive BRS via best slippage 50 bps');
    expect(universalBridgeFields(parseUniversalChat(sentence)!).providers).toContain('layerzero');
    const pinned = universalChatSentence(input({ routing: 'LAYERZERO' }));
    expect(pinned).toBe('bridge 500 BRS from Base to Ethereum receive BRS via LayerZero slippage 50 bps');
    expect(parseUniversalChat(pinned)).toMatchObject({ routing: 'LAYERZERO' });
  });
  it('tells the agent which BRS directions execute, which do not yet, and what they cost', () => {
    const section = copilotSupportsSection('PUBLIC_MAINNET');
    expect(section).toContain('FloFi executes Base → Ethereum, Ethereum → Base, Base → Solana and Ethereum → Solana as a universal bridge of BRS to BRS');
    expect(section).toContain('Solana → Base and Solana → Ethereum are verified on chain but FloFi cannot execute them yet');
    expect(section).toContain('LayerZero messaging fee');
    expect(section).not.toMatch(/does not mint, redeem or bridge/);
    expect(section).not.toMatch(/free|zero[- ]cost|guaranteed 1:1/i);
  });
});

describe('BUILD-NORA-002: LayerZero in route discovery', () => {
  const token = (key: 'base' | 'ethereum' | 'solana' | 'arbitrum-one', address: string): UniversalToken =>
    ({ chainId: UNIVERSAL_NETWORKS[key].chain, kind: 'TOKEN', address, decimals: 6, symbol: 'BRS' });
  const http = { get: vi.fn(async () => { throw new Error('UNIVERSAL_PROVIDER_UNAVAILABLE'); }), post: vi.fn(async () => { throw new Error('UNIVERSAL_PROVIDER_UNAVAILABLE'); }) };
  const route = { expectedOutput: '500000000', minimumOutput: '500000000', quote: { expiresAt: '2999-01-01T00:00:00.000Z', estimatedDurationSeconds: 32, id: 'layerzero:30184:30101:1' },
    fees: [{ kind: 'MESSAGING_FEE', label: 'LayerZero messaging fee (DVNs, executor, destination execution)', chainId: 'eip155:8453', token: 'native', decimals: 18, symbol: 'ETH',
      amount: '1849186136040638', included: false, recipient: null }] } as unknown as UniversalRoute;
  const adapter: LayerZeroOftAdapter = { id: 'layerzero', refusal: layerZeroRequestRefusal, quote: vi.fn(async () => route) };
  const discover = (source: 'base' | 'solana', destination: 'ethereum' | 'base' | 'arbitrum-one', input: UniversalToken, output: UniversalToken) =>
    createUniversalDiscovery({ http, layerzero: adapter }).discover({ source: UNIVERSAL_NETWORKS[source], destination: UNIVERSAL_NETWORKS[destination], inputToken: input, outputToken: output,
      amount: '500000000', slippageBps: 50 }, ['layerzero']);
  it('quotes a registered BRS pair as an executable universal-router route with its messaging fee, never as free', async () => {
    const result = await discover('base', 'ethereum', token('base', BRS), token('ethereum', BRS));
    expect(result.candidates).toEqual([expect.objectContaining({ provider: 'layerzero', bridge: 'layerzero-oft', status: 'EXECUTABLE', executableBy: 'UNIVERSAL_ROUTER',
      minimumOutput: '500000000', fees: [expect.objectContaining({ label: expect.stringContaining('LayerZero messaging fee'), amount: '1849186136040638', included: false })] })]);
    expect(result.recommended).toBe(0);
  });
  it('states why a registered Solana-source pair cannot run, and lists nothing for an asset LayerZero does not carry', async () => {
    const solana = await discover('solana', 'base', token('solana', MINT), token('base', BRS));
    expect(solana.candidates).toEqual([expect.objectContaining({ provider: 'layerzero', status: 'NO_ROUTE', reason: 'LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED' })]);
    const usdc = await discover('base', 'arbitrum-one', token('base', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'), token('arbitrum-one', '0xaf88d065e77c8cc2239327c5edb3a432268e5831'));
    expect(usdc.candidates).toEqual([]);
    expect(adapter.quote).not.toHaveBeenCalled();
  });
});

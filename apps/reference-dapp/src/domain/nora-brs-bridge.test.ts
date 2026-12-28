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
import { createUniversalDiscovery, discoveryRecommendation, type DiscoveryCandidate } from '../server/universal-router/discovery';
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
  it('recommends beside LayerZero only a route that dominates on total cost; otherwise no automatic recommendation', () => {
    const c = (provider: 'relay' | 'layerzero', minimumOutput: string, fees: [string, boolean, string?][]): DiscoveryCandidate => ({ provider, bridge: provider, status: 'EXECUTABLE',
      executableBy: 'UNIVERSAL_ROUTER', expectedOutput: minimumOutput, minimumOutput, estimatedDurationSeconds: 30, reason: null, quoteId: 'q',
      fees: fees.map(([amount, included, symbol]) => ({ label: 'fee', amount, symbol: symbol ?? 'ETH', decimals: 18, included, chainId: 'eip155:8453' })) });
    const base = UNIVERSAL_NETWORKS.base, lz = c('layerzero', '500000000', [['1849186136040638', false]]);
    expect(discoveryRecommendation([lz], base)).toBe(0);
    expect(discoveryRecommendation([c('relay', '499000000', [['30000', false]]), lz], base)).toBe(-1);
    expect(discoveryRecommendation([lz, c('relay', '600000000', [['30000', false]])], base)).toBe(1);
    expect(discoveryRecommendation([lz, c('relay', '600000000', [['3', false, 'BRS']])], base)).toBe(-1);
    // A LayerZero route is never recommended while another provider was still answering when the window closed.
    expect(discoveryRecommendation([lz], base, ['relay'])).toBe(-1);
    expect(discoveryRecommendation([c('relay', '1', [])], base, ['mayan'])).toBe(0);
    // Without LayerZero, the first executable candidate (highest minimum) as before.
    expect(discoveryRecommendation([c('relay', '1', [['9', false, 'BRS']]), c('relay', '0', [])], base)).toBe(0);
  });
  it('states why a registered Solana-source pair cannot run, and lists nothing for an asset LayerZero does not carry', async () => {
    const solana = await discover('solana', 'base', token('solana', MINT), token('base', BRS));
    expect(solana.candidates).toEqual([expect.objectContaining({ provider: 'layerzero', status: 'NO_ROUTE', reason: 'LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED' })]);
    const usdc = await discover('base', 'arbitrum-one', token('base', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'), token('arbitrum-one', '0xaf88d065e77c8cc2239327c5edb3a432268e5831'));
    expect(usdc.candidates).toEqual([]);
    expect(adapter.quote).not.toHaveBeenCalled();
  });
});

// BUILD-NORA-002 continuation: what the person reads when routes cannot be compared, and a LayerZero run's evidence (no allowance, the fee paid).
describe('BUILD-NORA-002: route comparison and LayerZero evidence wording', () => {
  it('states that the routes could not be compared safely, in EN and PT, on every surface', async () => {
    const { simulationError } = await import('./simulation-presentation');
    const { userFacingError } = await import('../platform/conversation-state');
    const { portuguese } = await import('../i18n/pt');
    const web = simulationError('UNIVERSAL_ROUTES_NOT_COMPARABLE', 'universal');
    expect(web).toMatch(/cannot tell safely which one costs less.*no verified price.*Nothing was simulated or sent.*LayerZero/);
    expect(portuguese[web]).toMatch(/não consegue saber com segurança qual custa menos/);
    expect(userFacingError('UNIVERSAL_ROUTES_NOT_COMPARABLE')).toMatchObject({ EN: expect.stringMatching(/Nothing was signed or sent/), PT: expect.stringMatching(/Nada foi assinado/) });
  });
  it('a LayerZero run shows no allowance and its messaging fee as paid when isolated, otherwise as at most the value sent', async () => {
    const { projectExecutionEvidence } = await import('./execution-evidence');
    const { portuguese } = await import('../i18n/pt');
    const route = { provider: 'layerzero', sourceChain: 'eip155:8453', destinationChain: 'eip155:1', inputAmount: '100000000', expectedOutput: '100000000', minimumOutput: '100000000',
      inputToken: { chainId: 'eip155:8453', kind: 'TOKEN', address: BRS, decimals: 6, symbol: 'BRS' }, outputToken: { chainId: 'eip155:1', kind: 'TOKEN', address: BRS, decimals: 6, symbol: 'BRS' },
      order: { orderId: '0x' + 'ab'.repeat(32) }, source: { ecosystem: 'EVM' },
      fees: [{ kind: 'MESSAGING_FEE', chainId: 'eip155:8453', token: 'native', decimals: 18, symbol: 'ETH', amount: '1000', included: false }] };
    const record = (messagingFee: unknown, attempts: unknown[] = []) => ({ owner: '0x1111111111111111111111111111111111111111', attempts, verdict: 'PENDING',
      review: { route, commitment: 'c', source: { ecosystem: 'EVM', calls: [{ purpose: 'BRIDGE_DEPOSIT' }] } },
      allowanceObservation: undefined, source: messagingFee ? { ownerDebit: '100000000', final: false, messagingFee } : null, destination: null, refund: null });
    const evidence = (r: unknown) => projectExecutionEvidence({ kind: 'universal', state: { record: r } } as never, { steps: [] } as never);
    const pending = JSON.stringify(evidence(record(null)));
    expect(pending).toContain('A LayerZero send needs no token approval');
    expect(pending).not.toMatch(/allowance/i);
    expect(portuguese['The source send has not been requested. A LayerZero send needs no token approval; nothing has left your wallet.']).toBeTruthy();
    const deposit = [{ ecosystem: 'EVM', step: 'DEPOSIT', state: 'CONFIRMED', transactionHash: '0x' + '12'.repeat(32), receipt: null, attemptId: 'a', reviewCommitment: 'c' }];
    expect(JSON.stringify(evidence(record({ quoted: '1000', sent: '1100', paid: '990' }, deposit)))).toContain('LayerZero messaging fee paid (derived from your balance)');
    expect(JSON.stringify(evidence(record({ quoted: '1000', sent: '1100', paid: null }, deposit)))).toContain('Not derived');
  });
});

// BUILD-NORA-002 review round (MCP, chat, channels): the same BRS bridge from every surface, LayerZero pinned from MCP, and actionable wording.
describe('BUILD-NORA-002: surfaces after review', () => {
  it('MCP composes routing "layerzero" for a BRS pair, notes the total-cost rule for best, and refuses it for anything else', async () => {
    const { composeStrategy } = await import('../engine/strategy-engine');
    const { strategyOfCommand } = await import('../channels/core/strategy');
    const pinned = composeStrategy({ action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'ethereum', asset: 'BRS', amount: '100', routing: 'layerzero' });
    if (!pinned.ok) throw new Error(pinned.code);
    expect(pinned.command.type).toBe('ADD_UNIVERSAL_BRIDGE');
    expect((pinned.workflow as unknown as { nodes: { fields?: unknown; parameters?: unknown }[] }).nodes.length).toBe(1);
    // The channel reverse map reproduces the same strategy (same command, same hash).
    const again = composeStrategy(strategyOfCommand(pinned.command as never)!);
    expect(again.ok && again.workflowHash).toBe(pinned.workflowHash);
    const best = composeStrategy({ action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'solana', asset: 'BRS', amount: '100', recipient: 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq' });
    if (!best.ok) throw new Error(best.code);
    expect(best.notes.join(' ')).toMatch(/compared on total cost/);
    const solana = composeStrategy({ action: 'bridge', sourceNetwork: 'solana', destinationNetwork: 'base', asset: 'BRS', amount: '100' });
    expect(solana.ok && solana.notes.join(' ')).toMatch(/LayerZero cannot send BRS from Solana yet/);
    expect(composeStrategy({ action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'ethereum', asset: 'USDC', amount: '100', routing: 'layerzero' }))
      .toMatchObject({ ok: false, code: 'LAYERZERO_ASSET_NOT_REGISTERED' });
  });
  it('MCP display lines show the LayerZero messaging fee paid separately, rounded up, in EN and PT', async () => {
    const { previewDisplay } = await import('../mcp/financial-display');
    const brs = (chainId: string) => ({ chainId, kind: 'TOKEN', address: BRS, decimals: 6, symbol: 'BRS' });
    const lines = previewDisplay('CROSS_CHAIN_ROUTE', { quote: { provider: 'layerzero', inputAmount: '100000000', expectedOutput: '100000000', minimumOutput: '100000000',
      inputToken: brs('eip155:8453'), outputToken: brs('eip155:1') },
      providerFees: [{ kind: 'MESSAGING_FEE', label: 'LayerZero messaging fee', chainId: 'eip155:8453', symbol: 'ETH', decimals: 18, amount: '1787047471614456', included: false }] }, 'PUBLIC_MAINNET');
    expect(lines!.EN.join('\n')).toMatch(/LayerZero messaging fee \(paid separately[^:]*\): 0\.00178705 ETH/);
    expect(lines!.PT.join('\n')).toMatch(/Taxa de mensagem da LayerZero/);
  });
  it('web Simulate names each LayerZero refusal, and a LayerZero Review never claims a guaranteed provider order', async () => {
    const { simulationError } = await import('./simulation-presentation');
    const { userFacingError } = await import('../platform/conversation-state');
    const { portuguese } = await import('../i18n/pt');
    for (const code of ['LAYERZERO_SOLANA_SOURCE_NOT_IMPLEMENTED', 'LAYERZERO_ASSET_NOT_REGISTERED', 'LAYERZERO_AMOUNT_OUT_OF_LIMITS', 'LAYERZERO_RECIPIENT_FROZEN']) {
      const text = simulationError(code, 'universal');
      expect(text).not.toMatch(/could not complete this simulation/);
      expect(portuguese[text], code).toBeTruthy();
      expect(userFacingError(code).EN).not.toMatch(/Try again or adjust/);
    }
    expect(userFacingError('UNIVERSAL_DELIVERY_DELAYED').EN).toMatch(/source transaction is confirmed.*never resubmits/);
    const source = (await import('node:fs')).readFileSync(new URL('./simulation-presentation.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/else if \(route\.provider !== 'layerzero'\) warn\('attention', 'The provider\\'s order sets the minimum/);
  });
});

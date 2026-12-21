// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseArbitrumTokenList } from '@defi-workflow-engine/action-registry';
import { resetNetworkCatalogs } from '../domain/asset-catalogs';
import { prepareCatalogsForText } from '../platform/catalogs';
import type { CopilotToolPorts } from '../platform/copilot-tools';
import { readBuildEstimate } from './build-estimate';
import { copilotToolkit } from './copilot-toolkit';
import { createRobinhoodMockChain, mockCatalogRuntime } from './robinhood-mainnet.test-harness';

const env = { NODE_ENV: 'development', GRYLOO_ARBITRUM_MAINNET: 'live' };
const network = 'arbitrum-one';

// The standard test uses the same catalog parser, quote reader and tool dispatch with local chain reads.
function replay(): CopilotToolPorts {
  const tokens = JSON.parse(readFileSync(new URL('../../../../packages/action-registry/test/fixtures/arbitrum-token-list-fixture.json', import.meta.url), 'utf8'));
  tokens.tokens.push({ chainId: 42161, address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', name: 'USDT0', symbol: 'USDT0', decimals: 6 });
  const catalog = parseArbitrumTokenList(JSON.stringify(tokens), new Date().toISOString());
  const chain = createRobinhoodMockChain(catalog, { now: Date.now });
  const address = (symbol: string) => catalog.assets.find(a => a.symbol === symbol)!.address!;
  const input = address('USDT0'), output = address('WBTC');
  chain.addPool(input, output, { fee: 3000, liquidity: 10n ** 20n, rate: { [input]: 10n ** 15n, [output]: 10n ** 21n } });
  return {
    prepareCatalogs: (text, intent) => prepareCatalogsForText(text, { [network]: async () => catalog }, intent),
    estimateSwap: (request, signal) => readBuildEstimate(request, env, { prices: null, signal, rpc: chain.rpc, catalog: mockCatalogRuntime(catalog) }),
  };
}

it('reads public quote, no wallet', async () => {
  // Explicit local operator mode exercises the public read-only providers. CI always uses loopback.
  const live = !process.env.CI && process.env.FLOFI_ARBITRUM_QUOTE_PROBE === 'live';
  const toolkit = copilotToolkit(env, live ? undefined : replay())!;
  const context = { card: null, language: 'PT' as const };
  try {
    const first = await toolkit.run('get_capabilities', JSON.stringify({ network, action: 'swap' }), context);
    expect(first.output.assets).toMatchObject({ catalog: 'VALIDATED', aliases: expect.arrayContaining([{ alias: 'USDT', symbol: 'USDT0' }]) });
    const quote = await toolkit.run('get_quote', JSON.stringify({
      sourceNetwork: network, destinationNetwork: network, inputAsset: 'USDT', outputAsset: 'WBTC', amount: '200',
    }), context);
    expect(quote.output.ok).toBe(true);
    expect(quote.output).toMatchObject({ inputAsset: 'USDT0', outputAsset: 'WBTC', amount: '200', provider: 'Uniswap V3', route: 'QUOTED_SIMULATION_REQUIRED' });
    expect(Number(quote.output.minimum)).toBeGreaterThan(0);
    expect(Number(quote.output.minimum)).toBeLessThan(Number(quote.output.expected));
  } finally { resetNetworkCatalogs(); }
}, 120_000);

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001 read-only route matrix: native BTC on Bitcoin Mainnet from each FloFi source network and asset, asked through FloFi's own
 * discovery and Relay adapter (the code the product runs: order hash recomputed, source transaction rebuilt, recipient checked), plus the
 * two Bitcoin indexers' best-chain agreement.
 *
 * Read-only by construction: public quote APIs (Relay's v3 quote needs `RELAY_API_KEY`, sent to Relay only and never printed) with FloFi's fixed public quote subjects (sha256-derived addresses for which no
 * private key is known) and public Esplora GETs. No wallet, no key, no signing, no transaction, no simulation with anyone's funds. A quote
 * is not an execution: nothing here is evidence of a public execution or delivery.
 *
 * Usage: node scripts/bitcoin-route-matrix.mjs output.json   (Node 24 strips the TypeScript types of the imported product modules)
 */
import { writeFile } from 'node:fs/promises';
import { UNIVERSAL_NETWORKS, UNIVERSAL_SOURCE_NETWORK_KEYS } from '../packages/workflow-contracts/dist/index.js';
import { createUniversalDiscovery } from '../apps/reference-dapp/src/server/universal-router/discovery.ts';
import { parseDiscoveryRequest } from '../apps/reference-dapp/src/server/universal-router/requests.ts';
import { createUniversalHttp } from '../apps/reference-dapp/src/server/universal-router/http.ts';
import { bitcoinTip, createBitcoinReader, DEFAULT_BITCOIN_INDEXERS } from '../apps/reference-dapp/src/server/universal-router/bitcoin-chain.ts';

const [outputPath] = process.argv.slice(2);
if (!outputPath) throw Error('Usage: node scripts/bitcoin-route-matrix.mjs output.json');
// Without it every row would read as an outage of Relay.
if (!process.env.RELAY_API_KEY) throw Error('RELAY_API_KEY is required: Relay answers no v3 quote without a key');
const sleep = ms => new Promise(resolve => globalThis.setTimeout(resolve, ms));
/** Each source network's native coin and its catalog dollar stablecoin(s) (amounts ≈ USD 50–100). */
const SOURCES = {
  ethereum: [['ETH', { kind: 'NATIVE' }, '20000000000000000'], ['USDC', { kind: 'TOKEN', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6, symbol: 'USDC' }, '100000000']],
  base: [['ETH', { kind: 'NATIVE' }, '20000000000000000'], ['USDC', { kind: 'TOKEN', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6, symbol: 'USDC' }, '100000000']],
  'arbitrum-one': [['ETH', { kind: 'NATIVE' }, '20000000000000000'], ['USDC', { kind: 'TOKEN', address: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', decimals: 6, symbol: 'USDC' }, '100000000'],
    ['USDT', { kind: 'TOKEN', address: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9', decimals: 6, symbol: 'USDT' }, '100000000']],
  robinhood: [['ETH', { kind: 'NATIVE' }, '20000000000000000'], ['USDG', { kind: 'TOKEN', address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6, symbol: 'USDG' }, '100000000']],
  solana: [['SOL', { kind: 'NATIVE' }, '500000000'], ['USDC', { kind: 'TOKEN', address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, symbol: 'USDC' }, '100000000'],
    ['USDT', { kind: 'TOKEN', address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 6, symbol: 'USDT' }, '100000000']],
};
const discovery = createUniversalDiscovery({ http: createUniversalHttp(), keys: { relay: process.env.RELAY_API_KEY } });
const rows = [];
for (const source of UNIVERSAL_SOURCE_NETWORK_KEYS) for (const [symbol, inputToken, amount] of SOURCES[source]) {
  const request = parseDiscoveryRequest({ source, destination: 'bitcoin', inputToken, outputToken: { kind: 'NATIVE' }, amount, slippageBps: 100, providers: ['relay'] });
  const result = await discovery.discover(request, ['relay']);
  const relay = result.candidates.find(c => c.provider === 'relay');
  rows.push({ source: UNIVERSAL_NETWORKS[source].name, asset: symbol, amount, status: relay?.status ?? 'NO_ROUTE', executableBy: relay?.executableBy ?? null,
    reason: relay?.reason ?? null, expectedSatoshis: relay?.expectedOutput ?? null, minimumSatoshis: relay?.minimumOutput ?? null,
    estimatedDurationSeconds: relay?.estimatedDurationSeconds ?? null });
  process.stdout.write(`${UNIVERSAL_NETWORKS[source].name} ${symbol} → BTC: ${relay?.status} ${relay?.expectedOutput ?? relay?.reason ?? ''}\n`);
  await sleep(1_500);
}
const reader = createBitcoinReader(DEFAULT_BITCOIN_INDEXERS, { finalConfirmations: 6 });
const tips = await Promise.all(reader.indexers.map(async i => ({ indexer: i.name, tip: Number(await i.get('/blocks/tip/height')) })));
await writeFile(outputPath, JSON.stringify({ format: 'flofi.bitcoin-route-matrix.v1', generatedAt: new Date().toISOString(), evidence: 'PUBLIC_READ_ONLY_QUOTES',
  certification: 'NOT_AN_EXECUTION', destination: 'Bitcoin Mainnet (native BTC)', provider: 'relay', quoteSubjects: 'PUBLIC_QUOTE_SUBJECT',
  bitcoinIndexers: { tips, agreedTip: await bitcoinTip(reader) }, rows }, null, 2) + '\n');

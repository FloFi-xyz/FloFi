#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-NORA-002: READ-ONLY check that the configured Base and Ethereum RPC endpoints serve the `eth_getLogs` calls LayerZero delivery
 * reconciliation makes (layerzero-oft.ts `findEvmDelivery`; service.ts `discoverLayerZeroSend`): one 2,000-block window on the BRS OFT, filtered
 * by the `OFTReceived` topic and a GUID, and by the `OFTSent` topic and a sender. It also reads the same window with the topic alone, so a
 * `[]` answer can be told apart from an endpoint that does not index logs (BRS has activity on both chains).
 *
 * It checks the same endpoints the universal router uses, in order: `GRYLOO_<CHAIN>_RPC_URL` (or the public default), then
 * `GRYLOO_<CHAIN>_FALLBACK_RPC_URLS`, then Alchemy when `GRYLOO_ALCHEMY_API_KEY` is set. It prints each endpoint's HOST only, never its path or
 * query (where API keys live). No wallet, no key, no signature, no transaction. Run it where the production variables are set:
 *   node scripts/nora-brs-rpc-logs-check.mjs
 * Exit code 0 only when every chain has at least one endpoint that serves all three calls.
 */
const BRS = '0x0000006238e3c7797ae71827da303560bae1b125';
const OFT_SENT = '0x85496b760a4b7f8d66384b9df21b381f5d1b1e79f229a47aaf4c232edc2fe59a';
const OFT_RECEIVED = '0xefed6d3500546b29533b128a29e3a94d70788727f0507505ac12eaf2e578fd9c';
const WINDOW = 2_000;
const CHAINS = [
  { name: 'BASE', chainId: 8453, fallback: 'https://mainnet.base.org', alchemy: 'base-mainnet' },
  { name: 'ETHEREUM', chainId: 1, fallback: 'https://ethereum-rpc.publicnode.com', alchemy: 'eth-mainnet' },
];
const env = process.env;
const host = url => { try { return new URL(url).host; } catch { return 'invalid-url'; } };
let id = 0;
async function rpc(url, method, params) {
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
  const text = await response.text();
  let body; try { body = JSON.parse(text); } catch { throw new Error(`HTTP ${response.status}, not JSON`); }
  if (body.error) throw new Error(`RPC error ${body.error.code ?? ''} ${String(body.error.message ?? '').slice(0, 120)}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return body.result;
}
const tag = n => '0x' + n.toString(16);
async function check(chain, url) {
  const out = { endpoint: host(url) };
  try {
    if (Number(BigInt(await rpc(url, 'eth_chainId', []))) !== chain.chainId) return { ...out, ok: false, reason: 'WRONG_CHAIN' };
    const safe = Number(BigInt((await rpc(url, 'eth_getBlockByNumber', ['safe', false])).number));
    const fromBlock = tag(safe - WINDOW + 1), toBlock = tag(safe), owner = '0x' + '0'.repeat(24) + '1111111111111111111111111111111111111111';
    const all = await rpc(url, 'eth_getLogs', [{ address: BRS, fromBlock, toBlock, topics: [[OFT_SENT, OFT_RECEIVED]] }]);
    const byGuid = await rpc(url, 'eth_getLogs', [{ address: BRS, fromBlock, toBlock, topics: [OFT_RECEIVED, '0x' + 'ab'.repeat(32)] }]);
    const bySender = await rpc(url, 'eth_getLogs', [{ address: BRS, fromBlock, toBlock, topics: [OFT_SENT, null, owner] }]);
    if (![all, byGuid, bySender].every(Array.isArray)) return { ...out, ok: false, reason: 'NOT_AN_ARRAY' };
    return { ...out, ok: true, safeHead: safe, window: WINDOW, oftEventsInWindow: all.length };
  } catch (cause) { return { ...out, ok: false, reason: cause instanceof Error ? cause.message.slice(0, 160) : 'FAILED' }; }
}
const report = [];
for (const chain of CHAINS) {
  const primary = env[`GRYLOO_${chain.name}_RPC_URL`] || chain.fallback;
  const extra = (env[`GRYLOO_${chain.name}_FALLBACK_RPC_URLS`] ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const keyed = env.GRYLOO_ALCHEMY_API_KEY ? [`https://${chain.alchemy}.g.alchemy.com/v2/${encodeURIComponent(env.GRYLOO_ALCHEMY_API_KEY)}`] : [];
  const results = [];
  for (const url of [...new Set([primary, ...extra, ...keyed])]) results.push(await check(chain, url));
  report.push({ chain: chain.name, configuredPrimary: Boolean(env[`GRYLOO_${chain.name}_RPC_URL`]), results, served: results.some(r => r.ok) });
}
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), report }, null, 2));
process.exit(report.every(r => r.served) ? 0 : 1);

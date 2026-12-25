// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-RECONCILIATION-003 (P03): log reads of the catalog networks' read client over the providers this deployment already configures.
 *
 * Production (2026-12-09 … 2026-12-17), sanitized: a confirmed Base transfer of a Smart Account stayed PENDING (TRANSFER_RELAY_SCAN_UNAVAILABLE) through 1,500
 * observations, and its journal gained neither a cursor nor a line. The transfer's read client asks one provider only; measured again on 2026-12-24, public Base
 * refuses EVERY `eth_getLogs` (HTTP 429, -32011 "request limit reached", even for one block), so no scan could ever read its first window, while other
 * providers of the same deployment answered. A keyed provider that answers a range refusal with HTTP 400 stopped it the same way: its reason was dropped
 * with the body and the window never narrowed.
 *
 * MOCKED loopback providers (`fetch` double); nothing reaches a network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CATALOG_NETWORKS } from './catalog-networks';
import { relayedExecutions } from './public-testnet-service';

const PUBLIC = 'https://mainnet.base.org', OPERATOR = 'https://operator.test/base', ARCHIVE = 'https://archive.test/base', OWNER = '0x' + '11'.repeat(20);
const P = { chainId: 8453, l1DataFee: true }, call = { account: OWNER, tx: { to: '0x' + '22'.repeat(20), data: '0xa9059cbb', value: '0x0' } }, none = async () => false;
type Provider = { readonly head: number; readonly chainId?: number; readonly logs: (from: number, to: number) => { readonly status?: number; readonly result?: unknown; readonly error?: { code: number; message: string } } };
let providers: Record<string, Provider> = {}, asked: { url: string; method: string; span: number }[] = [];
const hex = (n: number) => '0x' + n.toString(16);
const limited: Provider['logs'] = () => ({ status: 429, error: { code: -32011, message: 'request limit reached' } });
/** A provider that answers at most `blocks` per request, as Alchemy's Free plan does on Base (HTTP 400, -32600). */
const capped = (blocks: number): Provider['logs'] => (from, to) => to - from + 1 > blocks ? { status: 400, error: { code: -32600,
  message: `Under the Free tier plan, you can make eth_getLogs requests with up to a ${blocks} block range.` } } : { result: [] };
const spans = (url: string) => asked.filter(a => a.url === url && a.method === 'eth_getLogs').map(a => a.span);

beforeEach(() => {
  asked = [];
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body) as { method: string; params: { fromBlock: string; toBlock: string }[] }, provider = providers[url];
    if (!provider) throw new Error('UNEXPECTED_PROVIDER ' + url);
    const from = Number(params[0]?.fromBlock ?? 0), to = Number(params[0]?.toBlock ?? 0);
    asked.push({ url, method, span: method === 'eth_getLogs' ? to - from + 1 : 0 });
    const { status = 200, ...answer } = method === 'eth_getLogs' ? provider.logs(from, to) : { result: method === 'eth_chainId' ? hex(provider.chainId ?? 8453) : hex(provider.head) };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...answer }), { status, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => { vi.unstubAllGlobals(); });
const reader = (env: Record<string, string> = {}) => CATALOG_NETWORKS.base.rpc('live', { GRYLOO_RPC_READ_PROFILE: 'dedicated', ...env });

describe('BUILD-FLOFI-EXECUTION-RECONCILIATION-003 log reads over the configured providers', () => {
  it('a provider that refuses every log query no longer stops the scan: another configured provider of the same chain answers it', async () => {
    for (const env of [{ GRYLOO_BASE_FALLBACK_RPC_URLS: ARCHIVE }, { FLOFI_USER_FUNDED_RPC_8453: ARCHIVE }, { FLOFI_DELEGATION_RPC_8453: ARCHIVE }]) {
      providers = { [PUBLIC]: { head: 30_000, logs: limited }, [ARCHIVE]: { head: 30_000, logs: () => ({ result: [] }) } }; asked = [];
      expect(await relayedExecutions(reader(env), P, call, 1_000, none, 400)).toMatchObject({ complete: true, cleanThrough: 30_000, verified: [] });
      // The refusing provider is not asked again for every window.
      expect(spans(PUBLIC).length).toBeLessThanOrEqual(2);
    }
  });
  it('with no other provider configured the scan stays unread, exactly as before (never a verdict)', async () => {
    providers = { [PUBLIC]: { head: 30_000, logs: limited } };
    const scan = await relayedExecutions(reader(), P, call, 1_000, none, 400);
    expect(scan).toMatchObject({ complete: false, unavailable: true, verified: [] });
    expect(scan.cleanThrough).toBeUndefined();
  });
  it('a range refusal answered with HTTP 400 narrows the window instead of ending the scan', async () => {
    providers = { [OPERATOR]: { head: 1_200, logs: capped(10) } };
    expect(await relayedExecutions(reader({ GRYLOO_BASE_RPC_URL: OPERATOR }), P, call, 1_000, none, 400)).toMatchObject({ complete: true, cleanThrough: 1_200 });
    // One request per narrower window (5,000, 2,500, … as far as the head allows): a refused range is an answer about the range, never an outage to repeat.
    const refused = spans(OPERATOR).filter(span => span > 10);
    expect(refused.length).toBeLessThanOrEqual(9);
    expect(refused).toEqual([...refused].sort((a, b) => b - a));
  });
  it('the widest window any provider answers is used before narrowing', async () => {
    providers = { [OPERATOR]: { head: 30_000, logs: capped(10) }, [ARCHIVE]: { head: 30_000, logs: () => ({ result: [] }) } };
    expect(await relayedExecutions(reader({ GRYLOO_BASE_RPC_URL: OPERATOR, GRYLOO_BASE_FALLBACK_RPC_URLS: ARCHIVE }), P, call, 1_000, none, 400)).toMatchObject({ complete: true });
    expect(spans(OPERATOR)).toHaveLength(1);
    expect(Math.min(...spans(ARCHIVE).slice(0, -1))).toBe(5_000);
  });
  it('an empty answer is never taken from a provider that has not reached the window, nor from another chain', async () => {
    providers = { [PUBLIC]: { head: 30_000, logs: limited }, [ARCHIVE]: { head: 4_000, logs: () => ({ result: [] }) } };
    expect(await relayedExecutions(reader({ GRYLOO_BASE_FALLBACK_RPC_URLS: ARCHIVE }), P, call, 1_000, none, 400)).toMatchObject({ complete: false, unavailable: true });
    expect(spans(ARCHIVE)).toEqual([]);
    providers = { [PUBLIC]: { head: 30_000, logs: limited }, [ARCHIVE]: { head: 30_000, chainId: 1, logs: () => ({ result: [] }) } }; asked = [];
    expect(await relayedExecutions(reader({ GRYLOO_BASE_FALLBACK_RPC_URLS: ARCHIVE }), P, call, 1_000, none, 400)).toMatchObject({ complete: false, unavailable: true });
    expect(spans(ARCHIVE)).toEqual([]);
  });
  it('a malformed alternative is ignored, and every other read stays on the network\'s own provider', async () => {
    providers = { [PUBLIC]: { head: 30_000, logs: limited }, [ARCHIVE]: { head: 30_000, logs: () => ({ result: [] }) } };
    const rpc = reader({ GRYLOO_BASE_FALLBACK_RPC_URLS: `http://plain.test,not a url,${ARCHIVE}` });
    expect(await rpc('eth_blockNumber', [])).toBe(hex(30_000));
    expect(asked.map(a => a.url)).toEqual([PUBLIC]);
    expect(await relayedExecutions(rpc, P, call, 29_000, none, 400)).toMatchObject({ complete: true });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): the read-only Bitcoin-origin preview (`PREVIEW_METHODS['bitcoin-transfer'] = 'bridgeSimulate'`). It runs the
 * existing `btcx-` coordinator's Simulate on the per-call preview storage and the flow's observe-only transport: it reads the owner's UTXOs and asks Relay
 * for a quote, and it never touches the database (an untouchable one fails the test), reserves, signs or broadcasts anything. The deployment's switch
 * (GRYLOO_BITCOIN_ORIGIN_BRIDGE) still decides, and a verified Flight identity binds the preview to its own account. MOCKED loopback only: in-memory
 * Esplora, UniSat and Relay stand-ins behind a stubbed fetch, a synthetic key, no network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, HttpError, type Database } from '@defi-workflow-engine/cloud-runtime';
import { fixtureBitcoinSigner, fixtureEsplora, fixtureFunding, FIXTURE_PRIMARY, FIXTURE_SECONDARY, FIXTURE_TIP_HASH, FIXTURE_TIP_HEIGHT } from '../src/test-utils/bitcoin-chain-fixture.ts';
import { UNIVERSAL_HARNESS_PORT } from '../src/server/universal-router/mock-deployment.ts';
import { BETA_ACCOUNT_HEADER, BETA_SESSION_HEADER } from '../src/flight/beta-context.ts';
import { createBackend } from './app.ts';

const quiet = createLogger({ service: 'test', sink: () => undefined });
/** A database that fails the test if anything reads or writes it: a preview persists nothing. */
const untouchable = { query: async () => { throw new Error('DB_TOUCHED'); }, close: async () => undefined } as unknown as Database;
const HARNESS = 'http://127.0.0.1:8552', RELAY = `http://127.0.0.1:${UNIVERSAL_HARNESS_PORT}`;
// A placeholder bearer value for the in-memory UniSat stand-in (never a credential).
const KEY = 'fixture'.repeat(4);
const ENV = { GRYLOO_BITCOIN_TRANSFER_HARNESS: 'MOCKED_LOOPBACK_ONLY', GRYLOO_BITCOIN_UNISAT_API_KEY: KEY };
const ACCOUNT = 'acct_' + 'a'.repeat(32), OTHER = 'acct_' + 'b'.repeat(32);
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', RECIPIENT = '0x' + '5a'.repeat(20);
afterEach(() => { vi.unstubAllGlobals(); });

/** The harness's Esplora indexers and UniSat classifier (the native BTC flow's loopback URLs) and a Relay stand-in that declines to quote. */
function chainBehindFetch() {
  const signer = fixtureBitcoinSigner(), funding = fixtureFunding(signer.scriptPubKey, ['150000', '50000']);
  const chain = fixtureEsplora(signer.owner, [funding]);
  const seen: string[] = [], relay: Record<string, unknown>[] = [];
  const unisat = (url: URL, init?: RequestInit) => {
    if ((init?.headers as Record<string, string> | undefined)?.Authorization !== `Bearer ${KEY}`) return new Response('', { status: 401 });
    const envelope = (data: unknown) => Response.json({ code: 0, msg: 'ok', data });
    const path = url.pathname.replace(/^\/unisat/, '');
    if (path === '/v1/indexer/blockchain/info') return envelope({ chain: 'BITCOIN_MAINNET', blocks: FIXTURE_TIP_HEIGHT, headers: FIXTURE_TIP_HEIGHT, bestBlockHash: FIXTURE_TIP_HASH });
    if (path === `/v1/indexer/address/${signer.owner}/available-utxo-data`) {
      const list = funding.rows.map(row => ({ txid: row.txid, vout: row.vout, satoshi: row.value, scriptPk: signer.scriptPubKey, height: funding.height, inscriptions: [],
        address: signer.owner }));
      return envelope({ cursor: 0, total: list.length, totalConfirmed: list.length, totalUnconfirmed: 0, utxo: list });
    }
    if (path === '/v1/indexer/check/utxo/unlock') return envelope((JSON.parse(String(init?.body)) as unknown[]).map(() => false));
    return new Response('', { status: 404 });
  };
  vi.stubGlobal('fetch', (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    seen.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`);
    if (url.origin === RELAY && url.pathname === '/relay/quote/v2') {
      relay.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ message: 'No routes found', errorCode: 'NO_SWAP_ROUTES_FOUND' }, { status: 400 });
    }
    if (url.origin !== HARNESS) throw new Error(`unexpected network access: ${url.origin}`);
    if (url.pathname.startsWith('/unisat/')) return unisat(url, init);
    const secondary = url.pathname.startsWith('/bitcoin-secondary');
    const rest = url.pathname.replace(/^\/bitcoin(-secondary)?/, '') + url.search;
    return chain.fetcher(`${secondary ? FIXTURE_SECONDARY : FIXTURE_PRIMARY}${rest}`, init);
  }) as typeof fetch);
  return { signer, chain, seen, relay };
}
const backend = (env: Record<string, string>) => createBackend({ db: untouchable, env, logger: quiet, tenantId: 'default', holderId: 'test', evidenceStore: null, busyRetries: 1 });
const request = (owner: string) => ({ owner, destinationChain: 'eip155:8453', outputAsset: { kind: 'TOKEN', address: USDC }, amount: { kind: 'SATS', sats: '100000' },
  recipient: RECIPIENT, slippageBps: 100 });

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION read-only Bitcoin-origin preview', () => {
  it('runs the coordinator\'s Simulate on per-call storage: reads the owner\'s UTXOs, asks Relay for this address, persists, reserves and sends nothing', async () => {
    const { signer, chain, seen, relay } = chainBehindFetch();
    const api = backend({ ...ENV, GRYLOO_BITCOIN_ORIGIN_BRIDGE: 'enabled' });
    // Relay declines in this stand-in: the classified provider code comes back as the preview's refusal (no run, no partial record).
    const first = await api.previewFlow('bitcoin-transfer', [ACCOUNT, request(signer.owner)]);
    expect(first.ok).toBe(false);
    expect((first as { code: string }).code).toMatch(/^(RELAY|UNIVERSAL)_[A-Z0-9_]+$/);
    // Relay was asked for exactly the account's own source address, the exact sats and the reviewed recipient.
    expect(relay).toHaveLength(1);
    expect(relay[0]).toMatchObject({ user: signer.owner, amount: '100000', recipient: RECIPIENT });
    // Read-only on Bitcoin: no POST /tx (broadcast) ever; the database was never touched (the untouchable one would have failed the call).
    expect(chain.posted).toEqual([]);
    expect(seen.filter(line => line.startsWith('POST') && !line.endsWith('/relay/quote/v2') && !line.includes('/unisat/'))).toEqual([]);
    // Nothing persisted between previews: the same preview again starts from nothing (no reservation or run of the first one is seen).
    const again = await api.previewFlow('bitcoin-transfer', [ACCOUNT, request(signer.owner)]);
    expect(again).toEqual(first);
    expect(relay).toHaveLength(2);
  });

  it('the deployment\'s Bitcoin-origin switch off refuses before any read; the flow off refuses with its own code', async () => {
    const { signer, seen } = chainBehindFetch();
    expect(await backend(ENV).previewFlow('bitcoin-transfer', [ACCOUNT, request(signer.owner)])).toEqual({ ok: false, code: 'BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED' });
    expect(await backend({ GRYLOO_BITCOIN_ORIGIN_BRIDGE: 'enabled' }).previewFlow('bitcoin-transfer', [ACCOUNT, request(signer.owner)]))
      .toEqual({ ok: false, code: 'BITCOIN_TRANSFER_NOT_ENABLED' });
    expect(seen).toEqual([]);
  });

  it('a verified Flight identity binds the preview to its own account (as callFlow does), on the API route too; malformed arguments are refused', async () => {
    const { signer, seen } = chainBehindFetch();
    const api = backend({ ...ENV, GRYLOO_BITCOIN_ORIGIN_BRIDGE: 'enabled' });
    const identity = { accountId: ACCOUNT, sessionId: 'c'.repeat(32) };
    expect(await api.previewFlow('bitcoin-transfer', [OTHER, request(signer.owner)], 'SIMULATION', { betaIdentity: identity }))
      .toEqual({ ok: false, code: 'ACCOUNT_SESSION_MISMATCH' });
    const route = api.routes.find(r => r.name === 'preview')!, path = '/v1/previews/bitcoin-transfer', match = route.pattern.exec(path)!;
    const call = async (body: unknown) => {
      try { return (await route.handler({ method: 'POST', path, query: new URLSearchParams(), headers: { [BETA_ACCOUNT_HEADER]: identity.accountId,
        [BETA_SESSION_HEADER]: identity.sessionId }, body, requestId: 'r' }, match)).body; }
      catch (error) { if (error instanceof HttpError) return `HTTP_${error.status}_${error.message}`; throw error; }
    };
    expect(await call({ args: [OTHER, request(signer.owner)] })).toEqual({ ok: false, code: 'ACCOUNT_SESSION_MISMATCH' });
    expect(await call({ args: [request(signer.owner)] })).toBe('HTTP_400_ARGUMENTS_INVALID');
    expect(await call({ args: [ACCOUNT, { ...request(signer.owner), amount: { kind: 'PERCENT', percent: 50 }, extra: true }] })).toBe('HTTP_400_ARGUMENTS_INVALID');
    expect(await call({ args: [ACCOUNT, request(signer.owner)], purpose: 'QUOTE' })).toEqual({ ok: false, code: 'PREVIEW_QUOTE_NOT_AVAILABLE' });
    expect(seen).toEqual([]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003 (P01): the asset-bearing outpoint classifier behind `readSpendableBitcoinOutputs`.
 *
 * Provider: the UniSat Open API (https://open-api.unisat.io, an API key sent as `Authorization: Bearer`). Documented behaviour used here
 * (api-docs.unisat.io, read 2026-12-16):
 *  - `GET /v1/indexer/blockchain/info` reports the indexed chain (`blocks`, `headers`, `bestBlockHash`);
 *  - `GET /v1/indexer/address/{address}/available-utxo-data?cursor&size&withLowFee` lists the outputs UniSat considers spendable BTC: outputs carrying
 *    inscriptions, Runes, Alkanes or other recognized protocol assets are excluded, so are outputs below 600 sat and, for an address holding a
 *    protocol without mempool recognition, unconfirmed outputs;
 *  - a user may "unlock" an asset-bearing output through UniSat's UTXO tool, after which that list returns it; `POST /v1/indexer/check/utxo/unlock`
 *    reports, per outpoint, whether it is in that manual unlock history.
 *
 * FloFi classifies an outpoint PLAIN_BTC only when every one of these holds at the exact chain point FloFi read from its own indexers:
 *  - UniSat's indexed tip is that block (same height and hash, headers fully indexed), before and after the listing;
 *  - the outpoint is in the available list, confirmed at or below that height, with the same value and script and no inscription;
 *  - it was never manually unlocked.
 * An outpoint carrying a listed inscription, or manually unlocked, is ASSET_BEARING; any other outpoint is UNKNOWN. A transport, envelope or
 * synchronization failure is an error: nothing becomes spendable on an incomplete answer. UniSat's coverage is what its documentation states
 * (inscriptions, Runes, Alkanes and the protocols it recognizes); FloFi does not claim more.
 */
import { BITCOIN_TXID } from '@defi-workflow-engine/reference-compiler';
import { BITCOIN_MAXIMUM_SATOSHIS, parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import type { BitcoinUtxoAssetState, BitcoinUtxoChainPoint, ClassifyBitcoinUtxos } from './spendable.ts';

export const UNISAT_MAINNET_API = 'https://open-api.unisat.io';
const PAGE_SIZE = 100;
/** The same bound as the outpoint scan: MAX is never computed from a truncated listing. */
const MAX_AVAILABLE_OUTPUTS = 500;
const RESPONSE_LIMIT = 2_000_000;

const fail = (code: string): never => { throw new Error(code); };
const invalid = () => fail('BITCOIN_UTXO_CLASSIFIER_RESPONSE_INVALID');

/** One UniSat Open API call: the `data` of a `{ code: 0 }` envelope. */
export type UniSatApi = (path: string, body?: unknown) => Promise<unknown>;

export function createUniSatApi(apiKey: string, options: { base?: string; fetcher?: typeof fetch; timeoutMs?: number } = {}): UniSatApi {
  if (typeof apiKey !== 'string' || !/^[A-Za-z0-9._~+/=-]{16,256}$/.test(apiKey)) fail('BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED');
  let root: URL;
  try { root = new URL(options.base ?? UNISAT_MAINNET_API); } catch { return fail('BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED'); }
  const loopback = ['127.0.0.1', 'localhost'].includes(root.hostname);
  if ((root.protocol !== 'https:' && !loopback) || root.username || root.password || root.search || root.hash) fail('BITCOIN_UTXO_CLASSIFIER_NOT_CONFIGURED');
  const prefix = root.toString().replace(/\/+$/, ''), fetcher = options.fetcher ?? fetch, timeoutMs = options.timeoutMs ?? 15_000;
  return async (path, body) => {
    if (!/^\/v1\/indexer\/[A-Za-z0-9/._-]{1,160}(?:\?[A-Za-z0-9=&]{1,80})?$/.test(path)) fail('BITCOIN_UTXO_CLASSIFIER_PATH_INVALID');
    let response: Response;
    try {
      response = await fetcher(prefix + path, { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}`, ...body === undefined ? {} : { 'Content-Type': 'application/json' } },
        ...body === undefined ? {} : { body: JSON.stringify(body) } });
    } catch { return fail('BITCOIN_UTXO_CLASSIFIER_UNAVAILABLE'); }
    if (response.status === 429) fail('BITCOIN_UTXO_CLASSIFIER_RATE_LIMITED');
    if (response.status === 401 || response.status === 403) fail('BITCOIN_UTXO_CLASSIFIER_NOT_AUTHORIZED');
    if (!response.ok) fail('BITCOIN_UTXO_CLASSIFIER_UNAVAILABLE');
    const text = await response.text().catch(() => fail('BITCOIN_UTXO_CLASSIFIER_UNAVAILABLE'));
    if (text.length > RESPONSE_LIMIT) invalid();
    let envelope: unknown;
    try { envelope = JSON.parse(text); } catch { return invalid(); }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return invalid();
    const { code, data } = envelope as { code?: unknown; data?: unknown };
    // UniSat reports application errors inside an HTTP 200 envelope.
    if (code !== 0) return fail('BITCOIN_UTXO_CLASSIFIER_REFUSED');
    return data;
  };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return invalid();
  return value;
}

async function indexedTip(api: UniSatApi): Promise<BitcoinUtxoChainPoint> {
  const info = object(await api('/v1/indexer/blockchain/info'));
  const blocks = integer(info.blocks, 1, 0xffffffff), headers = integer(info.headers, 1, 0xffffffff);
  if (typeof info.bestBlockHash !== 'string' || !BITCOIN_TXID.test(info.bestBlockHash)) return invalid();
  // A header-only lead means block contents (and their protocol assets) are not indexed yet.
  if (headers !== blocks) fail('BITCOIN_UTXO_CLASSIFIER_SYNCING');
  return { height: blocks, blockHash: info.bestBlockHash };
}

type Listed = { readonly satoshi: number; readonly scriptPk: string; readonly height: number; readonly inscribed: boolean };

async function availableOutputs(api: UniSatApi, address: string): Promise<ReadonlyMap<string, Listed>> {
  const listed = new Map<string, Listed>();
  for (let cursor = 0, total = Infinity; cursor < total;) {
    const page = object(await api(`/v1/indexer/address/${address}/available-utxo-data?cursor=${cursor}&size=${PAGE_SIZE}&withLowFee=false`));
    total = integer(page.total, 0, Number.MAX_SAFE_INTEGER);
    if (total > MAX_AVAILABLE_OUTPUTS) fail('BITCOIN_WALLET_UTXO_SCAN_LIMIT');
    if (!Array.isArray(page.utxo) || page.utxo.length > PAGE_SIZE || (page.utxo.length === 0 && cursor < total)) return invalid();
    for (const raw of page.utxo) {
      const row = object(raw);
      if (typeof row.txid !== 'string' || !BITCOIN_TXID.test(row.txid) || typeof row.scriptPk !== 'string' || !/^(?:[0-9a-fA-F]{2}){1,10000}$/.test(row.scriptPk) ||
          !Array.isArray(row.inscriptions)) return invalid();
      const vout = integer(row.vout, 0, 0xfffffffe), key = `${row.txid}:${vout}`;
      if (listed.has(key)) return invalid();
      // An unconfirmed or otherwise unplaced output carries a height FloFi cannot bind; it is recorded as height 0 and never classified plain.
      const height = typeof row.height === 'number' && Number.isSafeInteger(row.height) && row.height > 0 ? row.height : 0;
      listed.set(key, { satoshi: integer(row.satoshi, 0, Number(BITCOIN_MAXIMUM_SATOSHIS)), scriptPk: row.scriptPk.toLowerCase(), height,
        inscribed: row.inscriptions.length > 0 });
    }
    cursor += page.utxo.length;
  }
  return listed;
}

async function manuallyUnlocked(api: UniSatApi, outpoints: readonly { readonly txid: string; readonly vout: number }[]): Promise<readonly boolean[]> {
  if (!outpoints.length) return [];
  const flags = await api('/v1/indexer/check/utxo/unlock', outpoints.map(({ txid, vout }) => ({ txid, index: vout })));
  if (!Array.isArray(flags) || flags.length !== outpoints.length || flags.some(flag => typeof flag !== 'boolean')) return invalid();
  return flags as boolean[];
}

/**
 * Classifies the verified outpoints of one owner address at FloFi's own chain point. The owner address is bound at construction: every
 * outpoint must pay its script, and UniSat is asked only about that address.
 */
export function createUniSatClassifier(api: UniSatApi, ownerAddress: string): ClassifyBitcoinUtxos {
  const owner = parseBitcoinAddress(ownerAddress);
  if (!owner) fail('BITCOIN_WALLET_ADDRESS_INVALID');
  return async ({ tip, utxos }) => {
    if (utxos.some(utxo => utxo.scriptPubKey !== owner!.scriptPubKey)) fail('BITCOIN_UTXO_CLASSIFIER_SCRIPT_MISMATCH');
    const before = await indexedTip(api);
    if (before.height !== tip.height || before.blockHash !== tip.blockHash) fail('BITCOIN_UTXO_CLASSIFIER_SYNCING');
    const [listed, unlocked] = await Promise.all([availableOutputs(api, owner!.address), manuallyUnlocked(api, utxos)]);
    const after = await indexedTip(api);
    // A block indexed during the listing could have moved an asset onto (or off) an output: the whole answer is discarded.
    if (after.height !== before.height || after.blockHash !== before.blockHash) fail('BITCOIN_UTXO_CLASSIFIER_SYNCING');
    const results = utxos.map((utxo, index): { txid: string; vout: number; state: BitcoinUtxoAssetState } => {
      const row = listed.get(`${utxo.txid}:${utxo.vout}`);
      if (unlocked[index] || row?.inscribed) return { txid: utxo.txid, vout: utxo.vout, state: 'ASSET_BEARING' };
      const plain = row && row.satoshi.toString() === utxo.valueSats && row.scriptPk === utxo.scriptPubKey && row.height > 0 && row.height <= tip.height;
      return { txid: utxo.txid, vout: utxo.vout, state: plain ? 'PLAIN_BTC' : 'UNKNOWN' };
    });
    return { tip, results };
  };
}

/** The deployment's classifier factory, or null when no provider is configured (spending then stays unavailable). */
export function bitcoinClassifierFrom(env: Readonly<Record<string, string | undefined>>, fetcher?: typeof fetch): ((owner: string) => ClassifyBitcoinUtxos) | null {
  const key = env.GRYLOO_BITCOIN_UNISAT_API_KEY?.trim();
  if (!key) return null;
  const api = createUniSatApi(key, { base: env.GRYLOO_BITCOIN_UNISAT_API_URL?.trim() || UNISAT_MAINNET_API, ...fetcher ? { fetcher } : {} });
  return owner => createUniSatClassifier(api, owner);
}

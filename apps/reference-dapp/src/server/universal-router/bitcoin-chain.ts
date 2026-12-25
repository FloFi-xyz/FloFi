// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BTC-NATIVE-001: read-only Bitcoin Mainnet observation for deliveries of the universal router.
 *
 * FloFi runs no Bitcoin node and holds no Bitcoin key. It reads public Esplora indexers (mempool.space and blockstream.info by default,
 * two independent operators) and proves a delivery itself:
 *  - the raw transaction bytes hash to the claimed txid, an output pays the reviewed recipient's script at least the reviewed minimum,
 *    and exactly one OP_RETURN carries the reviewed order id (reference-compiler `relayBitcoinFill`);
 *  - the containing block's header hashes to the block hash, carries realistic mainnet proof of work, and the transaction's Merkle
 *    branch reaches its Merkle root;
 *  - every configured indexer names the same block at that height (best-chain agreement), and the depth below the lowest indexer tip
 *    is at least the deployment's final confirmations (6).
 * Any disagreement, gap or transport failure keeps the run waiting (`UNIVERSAL_RPC_BITCOIN_*` codes are temporary observation failures);
 * nothing here can sign, send or move funds.
 */
import { createHash } from 'node:crypto';
import { bitcoinHeaderProofOfWork, parseBitcoinHeader, parseBitcoinTransaction, relayBitcoinFill, verifyBitcoinMerkleBranch, BITCOIN_TXID } from '@defi-workflow-engine/reference-compiler';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';

const fail = (code: string): never => { throw new Error(code); };
const LIMIT = 1_000_000;
/** One Esplora-compatible indexer: the response text of a GET, or null when the resource does not exist (HTTP 404). */
export type BitcoinIndexer = { readonly name: string; readonly get: (path: string) => Promise<string | null> };
/** The first indexer serves data; every indexer must agree on the containing block and its depth. */
export type BitcoinReader = { readonly indexers: readonly BitcoinIndexer[]; readonly finalConfirmations: number;
  /** `MOCKED`: the loopback harness's synthetic headers carry no real work; accepted only on MOCKED runs (the service enforces it). */
  readonly proofOfWork: 'MAINNET' | 'MOCKED' };
export const DEFAULT_BITCOIN_INDEXERS = Object.freeze(['https://mempool.space/api', 'https://blockstream.info/api']);

export function createEsploraIndexer(base: string, fetcher: typeof fetch = fetch, timeoutMs = 15_000): BitcoinIndexer {
  let root: URL;
  try { root = new URL(base); } catch { return fail('UNIVERSAL_BITCOIN_INDEXER_INVALID'); }
  if (root.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(root.hostname) || root.username || root.password || root.search || root.hash)
    fail('UNIVERSAL_BITCOIN_INDEXER_INVALID');
  const prefix = root.toString().replace(/\/+$/, '');
  // A public indexer is named by its host (distinct operators). The MOCKED loopback harness serves several indexers from one host, told apart
  // by port and path (BUILD-BITCOIN-WALLET-003: its two Esplora stand-ins are `/bitcoin` and `/bitcoin-secondary` on 127.0.0.1:8552).
  const loopback = root.hostname === '127.0.0.1' || root.hostname === 'localhost';
  return Object.freeze({ name: loopback ? `${root.host}${root.pathname.replace(/\/+$/, '')}` : root.hostname, get: async (path: string) => {
    // Address reads preserve Base58 case. Only the history endpoint accepts a transaction cursor.
    const addressRead = /^\/address\/[a-zA-Z0-9]{1,90}(?:\/utxo|\/txs(?:\/chain\/[a-f0-9]{64}|\?after_txid=[a-f0-9]{64})?)?$/;
    if (!/^\/[a-z0-9/-]{1,120}$/.test(path) && !addressRead.test(path)) fail('UNIVERSAL_BITCOIN_PATH_INVALID');
    let response: Response;
    try {
      response = await fetcher(prefix + path, { headers: { Accept: 'text/plain, application/json', 'User-Agent': 'Flofi/BTC-NATIVE-001' }, cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs) });
    } catch { return fail('UNIVERSAL_RPC_BITCOIN_UNAVAILABLE'); }
    if (response.status === 404) return null;
    if (response.status === 429) fail('UNIVERSAL_RPC_BITCOIN_RATE_LIMITED');
    if (!response.ok) fail('UNIVERSAL_RPC_BITCOIN_UNAVAILABLE');
    if (Number(response.headers.get('content-length') ?? '0') > LIMIT) fail('UNIVERSAL_RPC_BITCOIN_INVALID');
    // Read at most LIMIT bytes even when the indexer sends no length (a chunked answer is never buffered past the bound).
    const reader = response.body?.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        let next: ReadableStreamReadResult<Uint8Array>;
        try { next = await reader.read(); } catch { return fail('UNIVERSAL_RPC_BITCOIN_UNAVAILABLE'); }
        if (next.done) break;
        size += next.value.length;
        if (size > LIMIT) { void reader.cancel().catch(() => undefined); return fail('UNIVERSAL_RPC_BITCOIN_INVALID'); }
        chunks.push(next.value);
      }
    }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); } catch { return fail('UNIVERSAL_RPC_BITCOIN_INVALID'); }
  } });
}
/** The reader of a deployment: explicit HTTPS indexer URLs (comma-separated override) or the two public defaults. */
export function createBitcoinReader(urls: readonly string[], options: { finalConfirmations: number; proofOfWork?: 'MAINNET' | 'MOCKED'; fetcher?: typeof fetch }): BitcoinReader {
  if (urls.length < 1 || urls.length > 4 || new Set(urls).size !== urls.length) fail('UNIVERSAL_BITCOIN_INDEXER_INVALID');
  // Indexer agreement is what proves depth and best-chain membership on a public run: at least two HTTPS operators on distinct hosts.
  if ((options.proofOfWork ?? 'MAINNET') === 'MAINNET') {
    const hosts = urls.map(url => { try { const u = new URL(url); return u.protocol === 'https:' ? u.hostname : null; } catch { return null; } });
    if (hosts.length < 2 || hosts.some(h => h === null) || new Set(hosts).size !== hosts.length) fail('UNIVERSAL_BITCOIN_INDEXER_INVALID');
  }
  if (!Number.isSafeInteger(options.finalConfirmations) || options.finalConfirmations < 1 || options.finalConfirmations > 100) fail('UNIVERSAL_BITCOIN_INDEXER_INVALID');
  return Object.freeze({ indexers: Object.freeze(urls.map(url => createEsploraIndexer(url, options.fetcher))), finalConfirmations: options.finalConfirmations,
    proofOfWork: options.proofOfWork ?? 'MAINNET' });
}
export function bitcoinIndexerUrls(override: string | undefined): readonly string[] {
  if (!override?.trim()) return DEFAULT_BITCOIN_INDEXERS;
  const urls = override.split(',').map(url => url.trim()).filter(Boolean);
  for (const url of urls) createEsploraIndexer(url);
  return urls;
}

const json = (text: string | null, code = 'UNIVERSAL_RPC_BITCOIN_INVALID'): Record<string, unknown> => {
  if (text === null) return fail(code);
  try { const v = JSON.parse(text) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : fail(code); } catch { return fail(code); }
};
const height = (text: string | null): number => {
  const n = text === null ? NaN : Number(text.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : fail('UNIVERSAL_RPC_BITCOIN_INVALID');
};
const blockHash = (text: string | null): string => {
  const h = text?.trim() ?? '';
  return /^[0-9a-f]{64}$/.test(h) ? h : fail('UNIVERSAL_RPC_BITCOIN_INVALID');
};
/** The lowest best-chain height every indexer reports (the depth FloFi can rely on). */
export async function bitcoinTip(reader: BitcoinReader): Promise<number> {
  const tips = await Promise.all(reader.indexers.map(async i => height(await i.get('/blocks/tip/height'))));
  return Math.min(...tips);
}

export type BitcoinCredit =
  | { readonly ok: true; readonly txid: string; readonly amount: bigint; readonly blockHeight: number; readonly blockHash: string; readonly timestamp: number;
      readonly confirmations: number; readonly orderBound: true; readonly contentHash: string }
  | { readonly ok: false; readonly reason: 'INVALID_HASH' | 'NOT_FOUND' | 'NOT_CANONICAL' }
  /** A transaction that is not a fill of this order for the reviewed recipient, with its depth (0 = mempool): divergence is decided only at final depth. */
  | { readonly ok: false; readonly reason: 'NO_CREDIT' | 'UNBOUND' | 'BELOW_MINIMUM'; readonly confirmations: number };
export type BitcoinPending = { readonly ok: false; readonly reason: 'UNCONFIRMED' | 'AWAITING_CONFIRMATIONS'; readonly txid: string; readonly amount: bigint;
  readonly confirmations: number };
/**
 * Proves a candidate delivery transaction for an order. `AWAITING_CONFIRMATIONS` / `UNCONFIRMED`: a verified, order-bound payment to the
 * recipient that is not yet final (its depth is reported); only `ok: true` (final depth, every check passed) may become evidence.
 */
export async function verifyBitcoinCredit(reader: BitcoinReader, x: { readonly txid: string; readonly recipient: string; readonly minimum: bigint;
  readonly orderId: string }): Promise<BitcoinCredit | BitcoinPending> {
  if (!BITCOIN_TXID.test(x.txid)) return { ok: false, reason: 'INVALID_HASH' };
  const recipient = parseBitcoinAddress(x.recipient) ?? fail('UNIVERSAL_RECIPIENT_INVALID');
  const [primary] = reader.indexers;
  const raw = await primary!.get(`/tx/${x.txid}/hex`);
  if (raw === null) return { ok: false, reason: 'NOT_FOUND' };
  let tx: ReturnType<typeof parseBitcoinTransaction>;
  try { tx = parseBitcoinTransaction(raw.trim()); } catch { return fail('UNIVERSAL_RPC_BITCOIN_INVALID'); }
  const fill = relayBitcoinFill(tx, { txid: x.txid, orderId: x.orderId, recipientScript: recipient.scriptPubKey, minimum: x.minimum });
  if (!fill.ok && fill.reason === 'TXID_MISMATCH') fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  const status = json(await primary!.get(`/tx/${x.txid}/status`));
  if (status.confirmed !== true) return fill.ok ? { ok: false, reason: 'UNCONFIRMED', txid: x.txid, amount: fill.amount, confirmations: 0 }
    : { ok: false, reason: fill.reason as 'NO_CREDIT' | 'UNBOUND' | 'BELOW_MINIMUM', confirmations: 0 };
  const at = Number(status.block_height), hash = blockHash(String(status.block_hash ?? ''));
  if (!Number.isSafeInteger(at) || at < 1) fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  // Every indexer must place the same block at that height (best-chain agreement); a reorganization or a lying indexer is never final.
  const named = await Promise.all(reader.indexers.map(async i => { const h = await i.get(`/block-height/${at}`); return h === null ? null : blockHash(h); }));
  if (named.some(h => h !== hash)) return { ok: false, reason: 'NOT_CANONICAL' };
  const rawHeader = (await primary!.get(`/block/${hash}/header`))?.trim() ?? fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  let header: ReturnType<typeof parseBitcoinHeader>;
  try { header = parseBitcoinHeader(rawHeader); } catch { return fail('UNIVERSAL_RPC_BITCOIN_INVALID'); }
  if (header.hash !== hash || reader.proofOfWork === 'MAINNET' && !bitcoinHeaderProofOfWork(header)) fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  const proof = json(await primary!.get(`/tx/${x.txid}/merkle-proof`));
  if (proof.block_height !== at || !Array.isArray(proof.merkle) || !verifyBitcoinMerkleBranch(x.txid, proof.merkle as string[], Number(proof.pos), header.merkleRoot))
    fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  const confirmations = await bitcoinTip(reader) - at + 1;
  if (confirmations < 1) return { ok: false, reason: 'NOT_CANONICAL' };
  if (!fill.ok) return { ok: false, reason: fill.reason as 'NO_CREDIT' | 'UNBOUND' | 'BELOW_MINIMUM', confirmations };
  if (confirmations < reader.finalConfirmations) return { ok: false, reason: 'AWAITING_CONFIRMATIONS', txid: x.txid, amount: fill.amount, confirmations };
  const contentHash = '0x' + createHash('sha256').update(JSON.stringify({ txid: x.txid, raw: raw.trim(), header: header.hash, merkleRoot: header.merkleRoot, at })).digest('hex');
  return { ok: true, txid: x.txid, amount: fill.amount, blockHeight: at, blockHash: hash, timestamp: header.time, confirmations, orderBound: true, contentHash };
}

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-003 (P03/P05): Bitcoin Mainnet network operations of a native BTC transfer, over the same public Esplora indexers as the
 * read-only observation (`universal-router/bitcoin-chain.ts`):
 *  - live fee rates (`/fee-estimates`), the most conservative rate of every configured indexer for the confirmation target;
 *  - the broadcast of one verified, owner-signed transaction (`POST /tx`) — the only write FloFi ever makes to Bitcoin, called by the
 *    transfer coordinator alone and never by a worker;
 *  - the observation of that exact transaction: mempool acceptance, its block (best-chain agreement of every indexer, header proof of work,
 *    Merkle inclusion), its depth, a reorganization, and a conflicting spend of any of its inputs.
 * Nothing here selects coins or builds transactions, and no observation ever leads to a new transaction.
 */
import { createHash } from 'node:crypto';
import { bitcoinHeaderProofOfWork, BITCOIN_TXID, parseBitcoinHeader, parseBitcoinTransaction, verifyBitcoinMerkleBranch } from '@defi-workflow-engine/reference-compiler';
import { bitcoinTip, createEsploraIndexer, type BitcoinReader } from '../universal-router/bitcoin-chain.ts';

const fail = (code: string): never => { throw new Error(code); };
/** Bitcoin Core's own `-maxfeerate` default is 0.1 BTC/kvB (10,000 sat/vB): a rate above it is a broken estimate, never a price. */
const MAX_SANE_FEE_RATE = 10_000;
export const BITCOIN_FEE_TARGET_BLOCKS = 3;

function json(text: string | null, code: string): unknown {
  if (text === null) return fail(code);
  try { return JSON.parse(text) as unknown; } catch { return fail(code); }
}
function record(value: unknown, code: string): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(code);
}

/**
 * The fee rate (whole sat/vB, rounded up) every configured indexer expects to confirm within `targetBlocks`: the highest of their estimates, so a
 * transaction that cannot be replaced (no RBF in this build) is not priced by the most optimistic source. An indexer without an estimate for that
 * target answers with its nearest faster target.
 */
export async function bitcoinFeeRate(reader: Pick<BitcoinReader, 'indexers'>, targetBlocks = BITCOIN_FEE_TARGET_BLOCKS): Promise<number> {
  if (!Number.isSafeInteger(targetBlocks) || targetBlocks < 1 || targetBlocks > 144) fail('BITCOIN_FEE_TARGET_INVALID');
  const rates = await Promise.all(reader.indexers.map(async indexer => {
    const estimates = record(json(await indexer.get('/fee-estimates'), 'BITCOIN_FEE_ESTIMATE_UNAVAILABLE'), 'BITCOIN_FEE_ESTIMATE_UNAVAILABLE');
    const targets = Object.keys(estimates).map(Number).filter(target => Number.isSafeInteger(target) && target >= 1 && target <= targetBlocks).sort((a, b) => b - a);
    const value = targets.length ? estimates[String(targets[0])] : undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_SANE_FEE_RATE) return fail('BITCOIN_FEE_ESTIMATE_UNAVAILABLE');
    return Math.max(1, Math.ceil(value));
  }));
  return Math.max(...rates);
}

export type BitcoinBroadcastOutcome =
  /** At least one indexer accepted the exact transaction (or already knew it). */
  | { readonly kind: 'ACCEPTED'; readonly indexers: readonly string[] }
  /** Every indexer answered with a refusal: the reasons are node messages reduced to a closed code. The transaction may still exist elsewhere. */
  | { readonly kind: 'REJECTED'; readonly code: string }
  /** No conclusive answer (transport failure, timeout, unexpected reply): only observation can tell. */
  | { readonly kind: 'UNKNOWN'; readonly code: string };
export type BitcoinBroadcaster = (rawHex: string, txid: string) => Promise<BitcoinBroadcastOutcome>;

/** Closed codes for the node's refusal messages FloFi distinguishes; anything else is generic. */
function refusalCode(message: string): string {
  const text = message.toLowerCase();
  if (/already[- ]known|already in (?:the )?(?:block ?chain|mempool)|txn-already-in-mempool|txn-already-known|transaction already in block chain/.test(text)) return 'ALREADY_KNOWN';
  if (/missingorspent|missing-inputs|bad-txns-inputs-missingorspent|txn-mempool-conflict|insufficient fee.*replace|conflict/.test(text)) return 'BITCOIN_BROADCAST_INPUTS_CONFLICT';
  if (/min relay fee not met|mempool min fee not met|insufficient fee/.test(text)) return 'BITCOIN_BROADCAST_FEE_TOO_LOW';
  if (/dust/.test(text)) return 'BITCOIN_BROADCAST_DUST';
  if (/non-mandatory-script-verify-flag|mandatory-script-verify-flag|bad-witness|signature/.test(text)) return 'BITCOIN_BROADCAST_SCRIPT_INVALID';
  return 'BITCOIN_BROADCAST_REJECTED';
}

/** Esplora `POST /tx` on every configured indexer at once (the same validated HTTPS endpoints as the reads). */
export function createEsploraBroadcaster(urls: readonly string[], fetcher: typeof fetch = fetch, timeoutMs = 20_000): BitcoinBroadcaster {
  // Validate every URL exactly as the read client does (HTTPS or loopback, no credentials, query or fragment).
  for (const url of urls) createEsploraIndexer(url, fetcher);
  if (urls.length < 1) fail('BITCOIN_BROADCAST_NOT_CONFIGURED');
  const roots = urls.map(url => ({ name: new URL(url).hostname, endpoint: `${url.replace(/\/+$/, '')}/tx` }));
  return async (rawHex, txid) => {
    if (typeof rawHex !== 'string' || !/^(?:[0-9a-f]{2}){60,400000}$/.test(rawHex) || !BITCOIN_TXID.test(txid)) fail('BITCOIN_BROADCAST_INVALID');
    const answers = await Promise.all(roots.map(async ({ name, endpoint }) => {
      let response: Response;
      try {
        response = await fetcher(endpoint, { method: 'POST', body: rawHex, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
          headers: { 'Content-Type': 'text/plain', Accept: 'text/plain', 'User-Agent': 'Flofi/BITCOIN-WALLET-003' } });
      } catch { return { name, kind: 'UNKNOWN' as const, code: 'BITCOIN_BROADCAST_UNAVAILABLE' }; }
      const text = (await response.text().catch(() => '')).slice(0, 2_000).trim();
      if (response.ok) return text.toLowerCase() === txid ? { name, kind: 'ACCEPTED' as const } : { name, kind: 'UNKNOWN' as const, code: 'BITCOIN_BROADCAST_RESULT_MISMATCH' };
      if (response.status === 429 || response.status >= 500) return { name, kind: 'UNKNOWN' as const, code: 'BITCOIN_BROADCAST_UNAVAILABLE' };
      const code = refusalCode(text);
      return code === 'ALREADY_KNOWN' ? { name, kind: 'ACCEPTED' as const } : { name, kind: 'REJECTED' as const, code };
    }));
    const accepted = answers.filter(answer => answer.kind === 'ACCEPTED').map(answer => answer.name);
    if (accepted.length) return { kind: 'ACCEPTED', indexers: accepted };
    const unknown = answers.find(answer => answer.kind === 'UNKNOWN');
    if (unknown && 'code' in unknown) return { kind: 'UNKNOWN', code: unknown.code };
    const rejected = answers.find(answer => answer.kind === 'REJECTED');
    return { kind: 'REJECTED', code: rejected && 'code' in rejected ? rejected.code : 'BITCOIN_BROADCAST_REJECTED' };
  };
}

export type BitcoinTransferObservation =
  /** Not in any indexer's mempool or chain, and every input is still unspent: not propagated yet, dropped, or never accepted. */
  | { readonly status: 'NOT_FOUND'; readonly tipHeight: number }
  /** In a mempool, unconfirmed. */
  | { readonly status: 'MEMPOOL'; readonly tipHeight: number }
  /** In a best-chain block every indexer agrees on, with verified header and Merkle inclusion; `final` at the deployment's depth. */
  | { readonly status: 'CONFIRMED'; readonly tipHeight: number; readonly blockHeight: number; readonly blockHash: string; readonly blockTime: number;
      readonly confirmations: number; readonly final: boolean; readonly contentHash: string }
  /** Another transaction spends one of this transaction's inputs; `final` when that spend is buried at the deployment's depth. */
  | { readonly status: 'CONFLICTED'; readonly tipHeight: number; readonly conflictingTxid: string; readonly confirmations: number; readonly final: boolean };

type Input = { readonly txid: string; readonly vout: number };

async function canonicalBlock(reader: BitcoinReader, height: number, blockHash: string): Promise<boolean> {
  const named = await Promise.all(reader.indexers.map(async indexer => (await indexer.get(`/block-height/${height}`))?.trim() ?? null));
  return named.every(name => name === blockHash);
}

/**
 * Observes the exact transaction `txid` (whose reviewed inputs are `inputs`). Indexers only ever supply data FloFi checks: the raw bytes must hash to
 * the txid, the block must be named by every indexer at its height, its header must carry mainnet proof of work (unless the loopback harness), and
 * the Merkle branch must reach that header. A malformed or disagreeing answer throws (observation then simply retries).
 */
/** The outpoints a serialized transaction spends (its structure and txid are verified by `parseBitcoinTransaction` first). */
function spentOutpoints(rawHex: string): readonly string[] {
  const bytes = Buffer.from(rawHex, 'hex');
  let at = 4;
  if (bytes[at] === 0 && bytes[at + 1] === 1) at += 2;
  const varint = (): number => {
    const first = bytes[at++]!;
    if (first < 0xfd) return first;
    const size = first === 0xfd ? 2 : first === 0xfe ? 4 : 8, value = Number(bytes.readUIntLE(at, Math.min(size, 6)));
    at += size;
    return value;
  };
  const count = varint(), out: string[] = [];
  for (let i = 0; i < count; i++) {
    const prev = Buffer.from(bytes.subarray(at, at + 32)).reverse().toString('hex'), vout = bytes.readUInt32LE(at + 32);
    at += 36;
    at += varint() + 4;
    out.push(`${prev}:${vout}`);
  }
  return out;
}

/**
 * The exact transaction `txid` in the block every indexer names at `height`: raw bytes hashing to the txid, the header hashing to the block hash with
 * mainnet proof of work (unless the loopback harness) and a Merkle branch reaching its root. Throws on anything else (observation then retries).
 */
async function verifiedInclusion(reader: BitcoinReader, txid: string, height: unknown, hash: unknown) {
  if (typeof height !== 'number' || !Number.isSafeInteger(height) || height < 1 || typeof hash !== 'string' || !BITCOIN_TXID.test(hash)) fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  const blockHeight = height as number, blockHash = hash as string;
  // A block not named by every indexer is a reorganization in progress or a lying indexer: never progress, keep observing.
  if (!await canonicalBlock(reader, blockHeight, blockHash)) fail('BITCOIN_TRANSFER_BLOCK_NOT_CANONICAL');
  const primary = reader.indexers[0]!;
  const [raw, headerHex, proofText] = await Promise.all([primary.get(`/tx/${txid}/hex`), primary.get(`/block/${blockHash}/header`), primary.get(`/tx/${txid}/merkle-proof`)]);
  if (raw === null || headerHex === null) fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  const rawHex = raw!.trim().toLowerCase();
  if (parseBitcoinTransaction(rawHex).txid !== txid) fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  const header = parseBitcoinHeader(headerHex!.trim()), proof = record(json(proofText, 'UNIVERSAL_RPC_BITCOIN_INVALID'), 'UNIVERSAL_RPC_BITCOIN_INVALID');
  if (header.hash !== blockHash || (reader.proofOfWork === 'MAINNET' && !bitcoinHeaderProofOfWork(header)) || proof.block_height !== blockHeight ||
      typeof proof.pos !== 'number' || !Array.isArray(proof.merkle) || !verifyBitcoinMerkleBranch(txid, proof.merkle as string[], proof.pos, header.merkleRoot))
    fail('UNIVERSAL_RPC_BITCOIN_INVALID');
  return { blockHeight, blockHash, header, rawHex };
}

/**
 * Observes the exact transaction `txid` (whose reviewed inputs are `inputs`). Indexers only ever supply data FloFi checks: the raw bytes must hash to
 * the txid, the block must be named by every indexer at its height, its header must carry mainnet proof of work (unless the loopback harness), and
 * the Merkle branch must reach that header. A malformed or disagreeing answer throws (observation then simply retries).
 */
export async function observeBitcoinTransfer(reader: BitcoinReader, txid: string, inputs: readonly Input[]): Promise<BitcoinTransferObservation> {
  if (!BITCOIN_TXID.test(txid) || !inputs.length) fail('BITCOIN_TRANSFER_OBSERVATION_INVALID');
  const tipHeight = await bitcoinTip(reader);
  const statuses = await Promise.all(reader.indexers.map(async indexer => {
    const text = await indexer.get(`/tx/${txid}/status`);
    return text === null ? null : record(json(text, 'UNIVERSAL_RPC_BITCOIN_INVALID'), 'UNIVERSAL_RPC_BITCOIN_INVALID');
  }));
  const confirmed = statuses.find(status => status?.confirmed === true);
  if (confirmed) {
    const { blockHeight, blockHash, header, rawHex } = await verifiedInclusion(reader, txid, confirmed.block_height, confirmed.block_hash);
    const confirmations = tipHeight - blockHeight + 1;
    if (confirmations < 1) fail('BITCOIN_TRANSFER_BLOCK_NOT_CANONICAL');
    const contentHash = '0x' + createHash('sha256').update(JSON.stringify({ txid, raw: rawHex, header: header.hash, merkleRoot: header.merkleRoot,
      at: blockHeight })).digest('hex');
    return { status: 'CONFIRMED', tipHeight, blockHeight, blockHash, blockTime: header.time, confirmations, final: confirmations >= reader.finalConfirmations, contentHash };
  }
  if (statuses.some(status => status?.confirmed === false)) return { status: 'MEMPOOL', tipHeight };
  // Unknown to every indexer: a spend of any input by another transaction proves this one can no longer land once that spend is final.
  for (const input of inputs) {
    const spends = await Promise.all(reader.indexers.map(async indexer =>
      record(json(await indexer.get(`/tx/${input.txid}/outspend/${input.vout}`), 'UNIVERSAL_RPC_BITCOIN_INVALID'), 'UNIVERSAL_RPC_BITCOIN_INVALID')));
    const spent = spends.filter(spend => spend.spent === true);
    if (!spent.length) continue;
    for (const spend of spent) if (typeof spend.txid !== 'string' || !BITCOIN_TXID.test(spend.txid)) fail('UNIVERSAL_RPC_BITCOIN_INVALID');
    if (spent.some(spend => spend.txid === txid)) return { status: 'MEMPOOL', tipHeight };
    const conflictingTxid = spent[0]!.txid as string;
    // A conflict becomes final only when EVERY indexer names the same spender, its own bytes spend this outpoint, and it is included (verified header
    // and Merkle branch) in a block every indexer agrees on, buried at the deployment's depth. Anything less is a pending conflict: keep observing.
    const agreed = spent.length === spends.length && spent.every(spend => spend.txid === conflictingTxid);
    const status = spent[0]!.status && typeof spent[0]!.status === 'object' ? spent[0]!.status as Record<string, unknown> : {};
    if (!agreed || status.confirmed !== true) return { status: 'CONFLICTED', tipHeight, conflictingTxid, confirmations: 0, final: false };
    const inclusion = await verifiedInclusion(reader, conflictingTxid, status.block_height, status.block_hash);
    if (!spentOutpoints(inclusion.rawHex).includes(`${input.txid}:${input.vout}`)) fail('UNIVERSAL_RPC_BITCOIN_INVALID');
    const confirmations = Math.max(0, tipHeight - inclusion.blockHeight + 1);
    return { status: 'CONFLICTED', tipHeight, conflictingTxid, confirmations, final: confirmations >= reader.finalConfirmations };
  }
  return { status: 'NOT_FOUND', tipHeight };
}

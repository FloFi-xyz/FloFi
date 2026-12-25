// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The shapes a wallet exports a private key in, other than hex and recovery phrases: a Bitcoin key in its wallet-import form, the byte array of a
 * Solana keypair file, and a Solana secret key in base58.
 *
 * BUILD-BITCOIN-WALLET-005 (P09): 64 bytes in base58 are a Solana secret key or the signature of a transaction, and nothing in the text tells which.
 * The earlier rule read the last byte (a signature's is at most 0x10) and took about one key in fifteen for a signature. There is no safe reading of
 * free text, so every run that long is a key here. FloFi names a transaction to a model by its own structured context, never by its raw signature.
 */
import { isSolanaSecretKey } from '@defi-workflow-engine/reference-compiler';
import { parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';

const DIGIT = '[1-9A-HJ-NP-Za-km-z]', alone = (shape: string): string => `(?<!${DIGIT})(?:${shape})(?!${DIGIT})`;
/** Longer than any address (44) and any Bech32 address (62): the shortest that 64 bytes can be written in. A hash in hex that happens to hold no zero is not base58. */
const LONG_RUN = `(?!x?[0-9a-fA-F]{64}(?!${DIGIT}))${DIGIT}{64,}`;
const EXPORTED = `${alone(`[59]${DIGIT}{50}|[KLc]${DIGIT}{51}|${LONG_RUN}`)}|\\[\\s*(?:\\d{1,3}\\s*,\\s*){31,}\\d{1,3}\\s*\\]`;
/** Pieces of one run a terminal or a phone broke over lines: base58 with nothing but spaces between them. */
const BROKEN_RUN = new RegExp(`(?<![A-Za-z0-9])${DIGIT}{16,}(?:\\s+${DIGIT}{16,})+(?![A-Za-z0-9])`, 'g');
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Whether a run is a 32-byte address. A key may break into two halves that both read as one: `provenKeys` tells it from a list of addresses. */
function isAddress(run: string): boolean {
  if (run.length < 32 || run.length > 44) return false;
  let value = 0n;
  for (const digit of run) value = value * 58n + BigInt(ALPHABET.indexOf(digit));
  const zeros = /^1*/.exec(run)![0].length, bytes = value === 0n ? 0 : Math.ceil(value.toString(16).length / 2);
  return zeros + bytes === 32;
}
const brokenKey = (run: string): boolean => {
  const pieces = run.split(/\s+/);
  return pieces.join('').length >= 64 && !pieces.every(piece => isAddress(piece) || parseBitcoinAddress(piece) !== null);
};
/**
 * Every key written in pieces, however short and whatever short thing stands between them (spaces, line breaks, quotes, "+", characters nobody sees). A Solana key proves
 * itself: its last 32 bytes are the public key of its first 32. So nothing else is ever taken for one, and lists of addresses stay. Only a run a random key could be is computed.
 */
const PIECE = /[A-Za-z0-9]+/g, MAX_GAP = 8, /** Ordinary text costs almost none; one made to cost many is withheld from there on. */ MAX_PROOFS = 400, KEY_LENGTH = { min: 84, max: 88 }, ALL_BASE58 = new RegExp(`^${DIGIT}+$`);
function provenKeys(text: string): readonly { readonly start: number; readonly end: number }[] {
  if (text.length < KEY_LENGTH.min) return [];
  const pieces = [...text.matchAll(PIECE)].map(match => ({ run: match[0], start: match.index, end: match.index + match[0].length, base58: match[0].length <= KEY_LENGTH.max && ALL_BASE58.test(match[0]) }));
  const found: { start: number; end: number }[] = []; let proofs = 0;
  for (let i = 0; i < pieces.length; i++) {
    for (let joined = '', j = i; j < pieces.length; j++) {
      const piece = pieces[j]!;
      if (!piece.base58 || j > i && piece.start - pieces[j - 1]!.end > MAX_GAP) break;
      joined += piece.run;
      if (joined.length > KEY_LENGTH.max) break;
      if (joined.length >= KEY_LENGTH.min && /[1-9]/.test(joined) && (joined.match(/[A-Z]/g)?.length ?? 0) >= 8) {
        if (++proofs > MAX_PROOFS) return [...found, { start: pieces[i]!.start, end: text.length }];
        if (!isSolanaSecretKey(joined)) continue;
         found.push({ start: pieces[i]!.start, end: piece.end }); i = j; break; }
    }
  }
  return found;
}

/** A Bech32 address is read whole, by its checksum: a piece of it between a "0" and an "l" may have the shape of a key. */
const SCAN = `(?<![A-Za-z0-9])[bB][cC]1[02-9ac-hj-np-zAC-HJ-NP-Z]{8,87}(?![A-Za-z0-9])|${EXPORTED}`;
const isKey = (match: string): boolean => !/^bc1/i.test(match) || parseBitcoinAddress(match) === null && new RegExp(EXPORTED).test(match);
/** Whether a text holds a private key in one of these shapes, or something that cannot be told from one. */
export const holdsExportedKey = (text: string): boolean => [...text.matchAll(new RegExp(SCAN, 'g'))].some(([match]) => isKey(match)) || [...text.matchAll(BROKEN_RUN)].some(([run]) => brokenKey(run)) || provenKeys(text).length > 0;

/**
 * The same for what a person types: a private receiving address of Cloak (`cloak_` and 69 bytes in base58) is for others to pay to, and is no key. 64 bytes never take
 * more than 88 characters, so a longer run after that prefix is not one; a key written after it still is. Only the chat's own reading asks this: before a provider the
 * address is withheld like any other long run, for it is private.
 */
const CLOAK_ADDRESS = new RegExp(`(?<![A-Za-z0-9])cloak_${DIGIT}{90,120}(?![A-Za-z0-9])`, 'g');
export const typesExportedKey = (text: string): boolean => holdsExportedKey(text.replace(CLOAK_ADDRESS, 'cloak_'));

export const WITHHELD_KEY = '[withheld]';
/** The same text without any of them. */
export const withoutExportedKeys = (text: string): string => provenKeys(text).reduceRight((kept, { start, end }) => kept.slice(0, start) + WITHHELD_KEY + kept.slice(end), text)
  .replace(new RegExp(SCAN, 'g'), match => isKey(match) ? WITHHELD_KEY : match).replace(BROKEN_RUN, run => brokenKey(run) ? WITHHELD_KEY : run);

/**
 * The last check before a model provider, shared by both adapters: a request whose conversation or tool answers still hold such a key leaves without
 * it. The surfaces refuse the message earlier; this covers a tab open on older code, a stored transcript and a tool answer. The provider's own
 * reasoning is echoed as it came. Null: something in it looks like a key and it is not the request FloFi builds, so it is not sent.
 */
export function withoutKeysForProvider(body: string): string | null {
  // Line breaks are written `\\n` in JSON: read as spaces here, so a key broken over lines is seen.
  const holds = (text: string): boolean => holdsExportedKey(text) || holdsExportedKey(text.replace(/\\+[nrt]/g, ' '));
  let request: unknown = null;
  try { request = JSON.parse(body); } catch { /* not a request: read as the text it is, below */ }
  const input = request && typeof request === 'object' ? (request as { input?: unknown }).input : null;
  if (!Array.isArray(input)) return holds(body) ? null : body;
  // All that a person, a tool or a stored transcript said is in `input`. The instructions and the tools are FloFi's own fixed text, most of every request.
  if (!holds(JSON.stringify(input))) return body;
  // A tool answer is JSON inside a string, where a line break is written `\\n` too and joins the key's first piece: what is still seen once those are
  // read as spaces cannot be cut out piece by piece, so the whole string goes.
  const cleanText = (text: string): string => { const kept = withoutExportedKeys(text); return holdsExportedKey(kept.replace(/\\+[nrt]/g, ' ')) ? WITHHELD_KEY : kept; };
  const clean = (value: unknown): unknown => typeof value === 'string' ? cleanText(value) : Array.isArray(value) ? value.map(clean)
    : value && typeof value === 'object' ? (value as { type?: unknown }).type === 'reasoning' ? value
      : Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, clean(inner)])) : value;
  return JSON.stringify({ ...request as object, input: input.map(clean) });
}

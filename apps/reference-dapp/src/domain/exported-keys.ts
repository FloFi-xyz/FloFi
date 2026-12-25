// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The shapes a wallet exports a private key in, other than hex and recovery phrases: a Bitcoin key in its wallet-import form, the byte array of a
 * Solana keypair file, and a Solana secret key in base58.
 *
 * BUILD-BITCOIN-WALLET-005 (P09): 64 bytes in base58 are a Solana secret key or the signature of a transaction, and nothing in the text tells which.
 * The earlier rule read the last byte (a signature's is at most 0x10) and took about one key in fifteen for a signature. There is no safe reading of
 * free text, so every run that long is a key here. FloFi names a transaction to a model by its own structured context, never by its raw signature.
 */
const DIGIT = '[1-9A-HJ-NP-Za-km-z]', alone = (shape: string): string => `(?<!${DIGIT})(?:${shape})(?!${DIGIT})`;
/** Longer than any address (44) and any Bech32 address (62): the shortest that 64 bytes can be written in. */
const LONG_RUN = `${DIGIT}{64,}`;
const EXPORTED = `${alone(`[59]${DIGIT}{50}|[KLc]${DIGIT}{51}|${LONG_RUN}`)}|\\[\\s*(?:\\d{1,3}\\s*,\\s*){31,}\\d{1,3}\\s*\\]`;
/** Pieces of one run a terminal or a phone broke over lines: base58 with nothing but spaces between them. */
const BROKEN_RUN = new RegExp(`(?<![A-Za-z0-9])${DIGIT}{16,}(?:\\s+${DIGIT}{16,})+(?![A-Za-z0-9])`, 'g');
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Whether a run is a 32-byte address: addresses listed one under another are not the pieces of a key. (A key broken into two halves that both read as addresses is not told from such a list.) */
function isAddress(run: string): boolean {
  if (run.length < 32 || run.length > 44) return false;
  let value = 0n;
  for (const digit of run) value = value * 58n + BigInt(ALPHABET.indexOf(digit));
  const zeros = /^1*/.exec(run)![0].length, bytes = value === 0n ? 0 : Math.ceil(value.toString(16).length / 2);
  return zeros + bytes === 32;
}
const brokenKey = (run: string): boolean => {
  const pieces = run.split(/\s+/);
  return pieces.join('').length >= 64 && !pieces.every(isAddress);
};

/** Whether a text holds a private key in one of these shapes, or something that cannot be told from one. */
export const holdsExportedKey = (text: string): boolean => new RegExp(EXPORTED).test(text) || [...text.matchAll(BROKEN_RUN)].some(([run]) => brokenKey(run));

export const WITHHELD_KEY = '[withheld]';
/** The same text without any of them. */
export const withoutExportedKeys = (text: string): string => text.replace(new RegExp(EXPORTED, 'g'), WITHHELD_KEY)
  .replace(BROKEN_RUN, run => brokenKey(run) ? WITHHELD_KEY : run);

/**
 * The last check before a model provider, shared by both adapters: a request whose conversation or tool answers still hold such a key leaves without
 * it. The surfaces refuse the message earlier; this covers a tab open on older code, a stored transcript and a tool answer. The provider's own
 * reasoning is echoed as it came. Null: something in it looks like a key and it is not the request FloFi builds, so it is not sent.
 */
export function withoutKeysForProvider(body: string): string | null {
  // Line breaks are written `\\n` in JSON: read as spaces here, so a key broken over lines is seen.
  if (!holdsExportedKey(body) && !holdsExportedKey(body.replace(/\\+[nrt]/g, ' '))) return body;
  let request: unknown;
  try { request = JSON.parse(body); } catch { return null; }
  const input = request && typeof request === 'object' ? (request as { input?: unknown }).input : null;
  if (!Array.isArray(input)) return null;
  // A tool answer is JSON inside a string, where a line break is written `\\n` too and joins the key's first piece: what is still seen once those are
  // read as spaces cannot be cut out piece by piece, so the whole string goes.
  const cleanText = (text: string): string => { const kept = withoutExportedKeys(text); return holdsExportedKey(kept.replace(/\\+[nrt]/g, ' ')) ? WITHHELD_KEY : kept; };
  const clean = (value: unknown): unknown => typeof value === 'string' ? cleanText(value) : Array.isArray(value) ? value.map(clean)
    : value && typeof value === 'object' ? (value as { type?: unknown }).type === 'reasoning' ? value
      : Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, clean(inner)])) : value;
  return JSON.stringify({ ...request as object, input: input.map(clean) });
}

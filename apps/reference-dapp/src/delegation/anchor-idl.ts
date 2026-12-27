// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-002 (ADR-0012): reads a Solana instruction against an Anchor IDL (0.30 format), as Privy documents its `solana_instruction_data` conditions: the
 * instruction whose discriminator begins the data, its arguments by name and its accounts by their position. FloFi reads what it is about to ask a signature for with the same IDL its policy carries,
 * so a route the policy could not decode is never asked for. Every byte has to be accounted for; anything else is null.
 */
type Json = Readonly<Record<string, unknown>>;
export type AnchorIdl = { readonly instructions: readonly { readonly name: string; readonly discriminator: readonly number[]; readonly accounts: readonly { readonly name: string }[]; readonly args: readonly { readonly name: string; readonly type: unknown }[] }[];
  readonly types: readonly { readonly name: string; readonly type: unknown }[] };
export type AnchorValue = bigint | boolean | string | readonly AnchorValue[] | { readonly [field: string]: AnchorValue } | null;
export type AnchorCall = { readonly name: string; readonly args: Readonly<Record<string, AnchorValue>>; readonly accounts: Readonly<Record<string, string>> };
const fail = (): never => { throw new Error('ANCHOR_DATA_INVALID'); };

export function readAnchor(idl: AnchorIdl, ix: { readonly data: Uint8Array; readonly accounts: readonly { readonly pubkey: string }[] }): AnchorCall | null {
  const found = idl.instructions.find(i => i.discriminator.every((byte, at) => ix.data[at] === byte) && ix.data.length >= i.discriminator.length);
  if (!found || ix.accounts.length < found.accounts.length) return null;
  let at = found.discriminator.length;
  const take = (n: number): Uint8Array => { if (at + n > ix.data.length) fail(); const out = ix.data.subarray(at, at + n); at += n; return out; };
  const uint = (bytes: number): bigint => take(bytes).reduceRight((n, byte) => n << 8n | BigInt(byte), 0n);
  const size = () => { const n = Number(uint(4)); return n > ix.data.length ? fail() : n; };
  const fields = (list: unknown): AnchorValue => Object.fromEntries((Array.isArray(list) ? list : []).map((f, i) => { const named = f as { name?: string; type?: unknown }; return [named.name ?? String(i), named.type === undefined ? read(f) : read(named.type)]; }));
  function read(type: unknown): AnchorValue {
    if (typeof type === 'string') {
      const width = /^u(8|16|32|64|128)$/.exec(type);
      if (width) return uint(Number(width[1]) / 8);
      if (type === 'bool') { const b = take(1)[0]!; return b > 1 ? fail() : b === 1; }
      return fail();
    }
    const t = type as Json, defined = t.defined as { name?: string } | undefined;
    if (defined) return read(idl.types.find(x => x.name === defined.name)?.type ?? fail());
    if ('vec' in t) return Array.from({ length: size() }, () => read(t.vec));
    if ('option' in t) { const some = take(1)[0]!; return some > 1 ? fail() : some ? read(t.option) : null; }
    if ('array' in t) { const [of, n] = t.array as [unknown, number]; return Array.from({ length: n }, () => read(of)); }
    if (t.kind === 'struct') return fields(t.fields);
    if (t.kind === 'enum') { const variant = (t.variants as readonly { name: string; fields?: unknown }[])[take(1)[0]!] ?? fail(); return { [variant.name]: fields(variant.fields) }; }
    return fail();
  }
  try {
    const args = Object.fromEntries(found.args.map(a => [a.name, read(a.type)]));
    return at === ix.data.length ? { name: found.name, args, accounts: Object.fromEntries(found.accounts.map((a, i) => [a.name, ix.accounts[i]!.pubkey])) } : null;
  } catch { return null; }
}

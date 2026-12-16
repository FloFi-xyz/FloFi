// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-004 C01: a private request read locally, in English or Portuguese, into the fields of a Cloak card. It is
 * never sent to a model: a private request's amounts and counterparties stay in the browser. The card's Review and the
 * operations engine decide what is executable; this only pre-fills what the person wrote. No SDK import (safe in every build).
 */
export type CloakSeed = { readonly kind: 'deposit' | 'transfer' | 'withdraw' | 'swap' | 'balance' | 'batch'; readonly asset?: 'SOL' | 'USDC' | 'USDT';
  readonly amount?: string; readonly recipient?: string; readonly output?: 'USDC' | 'USDT';
  /** BUILD-PRIVACY-005: a private batch, one "<cloak_ address> <amount>" per line. */
  readonly lines?: string };

const AMOUNT = String.raw`([0-9]+(?:[.,][0-9]+)?|max|all|tudo)`, ASSET = String.raw`(SOL|USDC|USDT)`;
const CLOAK_ADDRESS = /\bcloak_[1-9A-HJ-NP-Za-km-z]{40,120}\b/, SOLANA_ADDRESS = /(?:^|\s)([1-9A-HJ-NP-Za-km-z]{32,44})(?=\s|[.!?]?$)/;
const amountAsset = new RegExp(String.raw`\b${AMOUNT}\s*${ASSET}\b`, 'i'), assetOnly = new RegExp(String.raw`\b${ASSET}\b`, 'i');

const BALANCE = /\b(?:show|what(?:'s| is)|how much|check)\b.*\bprivate\s+balance\b|\bprivate\s+balance\s*\?|\bquanto\b.*\bsaldo\s+privado\b|\b(?:mostrar?|ver|consultar)\b.*\bsaldo\s+privado\b/i;
const DEPOSIT = /\b(?:deposit|shield|add|put|move)\b.*\b(?:private\s+balance|cloak|privately)\b|\b(?:shield)\b|\b(?:coloc|coloqu|deposit|adicion|mov|guard)\w*\b.*\bsaldo\s+privado\b/i;
const WITHDRAW = /\b(?:withdraw|unshield|cash\s+out)\b|\b(?:sac|saqu|retir|resgat)\w*\b/i;
const SWAP = /\b(?:swap|trade|convert|troc|convert\w*)\w*\b/i;
const SEND = /\b(?:send|pay|transfer)\b.*\b(?:privately|private(?:ly)?\s+(?:transfer|payment)|using\s+cloak|via\s+cloak)\b|\b(?:envi|pag|transfer)\w*\b.*\b(?:de\s+forma\s+privada|privadamente|com\s+privacidade|usando\s+(?:o\s+)?cloak)\b/i;

export function parseCloakIntent(text: string): CloakSeed | null {
  const t = text.normalize('NFKC').trim();
  if (!t || t.length > 400) return null;
  const pair = t.match(amountAsset), asset = (pair?.[2] ?? t.match(assetOnly)?.[1])?.toUpperCase() as CloakSeed['asset'] | undefined;
  const amount = pair?.[1]?.replace(',', '.').toLowerCase();
  if (BALANCE.test(t)) return { kind: 'balance' };
  if (SWAP.test(t) && /\b(?:cloak|private|privad[oa]|privately|privadamente)\b/i.test(t)) {
    // Cloak's swap sells private SOL for public USDC or USDT; nothing else is offered.
    const output = /\bUSDT\b/i.test(t) ? 'USDT' : 'USDC';
    const sol = t.match(new RegExp(String.raw`\b${AMOUNT}\s*SOL\b`, 'i'))?.[1];
    return { kind: 'swap', ...sol && !/^(max|all|tudo)$/i.test(sol) ? { amount: sol.replace(',', '.') } : {}, output };
  }
  if (WITHDRAW.test(t)) {
    const recipient = t.match(SOLANA_ADDRESS)?.[1];
    return { kind: 'withdraw', ...asset ? { asset } : {}, ...amount ? { amount } : {}, ...recipient ? { recipient } : {} };
  }
  if (SEND.test(t)) {
    // Several private payees: "send 20 USDC to cloak_a and 30 USDC to cloak_b privately" becomes a batch, one line per payee.
    const payees = [...t.matchAll(new RegExp(String.raw`\b${AMOUNT}\s*${ASSET}\s+(?:to|para)\s+(cloak_[1-9A-HJ-NP-Za-km-z]{40,120})`, 'gi'))];
    if (payees.length > 1) return { kind: 'batch', asset: payees[0]![2]!.toUpperCase() as NonNullable<CloakSeed['asset']>,
      lines: payees.map(match => `${match[3]} ${match[1]!.replace(',', '.')}`).join('\n') };
    const recipient = t.match(CLOAK_ADDRESS)?.[0];
    return { kind: 'transfer', ...asset ? { asset } : {}, ...amount && !/^(max|all|tudo)$/.test(amount) ? { amount } : {}, ...recipient ? { recipient } : {} };
  }
  if (DEPOSIT.test(t)) return { kind: 'deposit', ...asset ? { asset } : {}, ...amount && !/^(max|all|tudo)$/.test(amount) ? { amount } : {} };
  return null;
}

const SEED_KINDS: readonly CloakSeed['kind'][] = ['deposit', 'transfer', 'withdraw', 'swap', 'balance'];
const toBase64Url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/**
 * BUILD-PRIVACY-004 C05/C06: the FloFi page that opens this request's Cloak card. The request rides in the URL fragment, which browsers
 * never send to a server, so FloFi's logs hold no amount or counterparty. Telegram and MCP hosts get a link, never authority.
 */
export function cloakHandoffUrl(origin: string, seed: CloakSeed): string {
  const { kind, asset, amount, recipient, output } = seed;
  return `${origin}/app/dashboard#cloak=${toBase64Url(JSON.stringify({ kind, asset, amount, recipient, output }))}`;
}
/** The card a handoff fragment asks for, accepted only in its exact closed shape. */
export function readCloakHandoff(fragment: string): CloakSeed | null {
  const match = /^#cloak=([A-Za-z0-9_-]{1,600})$/.exec(fragment);
  if (!match) return null;
  try {
    const json = new TextDecoder().decode(Uint8Array.from(atob(match[1]!.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));
    const value = JSON.parse(json) as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Object.keys(value).some(key => !['kind', 'asset', 'amount', 'recipient', 'output'].includes(key))) return null;
    const { kind, asset, amount, recipient, output } = value;
    if (!SEED_KINDS.includes(kind as CloakSeed['kind']) || (asset !== undefined && !['SOL', 'USDC', 'USDT'].includes(asset as string)) ||
        (amount !== undefined && (typeof amount !== 'string' || !/^([0-9]{1,20}(\.[0-9]{1,9})?|max|all|tudo)$/.test(amount))) ||
        (recipient !== undefined && (typeof recipient !== 'string' || !/^(cloak_)?[1-9A-HJ-NP-Za-km-z]{32,120}$/.test(recipient))) ||
        (output !== undefined && !['USDC', 'USDT'].includes(output as string))) return null;
    const seed: { -readonly [K in keyof CloakSeed]: CloakSeed[K] } = { kind: kind as CloakSeed['kind'] };
    if (asset) seed.asset = asset as NonNullable<CloakSeed['asset']>;
    if (amount) seed.amount = amount as string;
    if (recipient) seed.recipient = recipient as string;
    if (output) seed.output = output as NonNullable<CloakSeed['output']>;
    return seed;
  } catch { return null; }
}

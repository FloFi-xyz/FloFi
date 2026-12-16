// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-004 C01: a private request read locally, in English or Portuguese, into the fields of a Cloak card. It is
 * never sent to a model: a private request's amounts and counterparties stay in the browser. The card's Review and the
 * operations engine decide what is executable; this only pre-fills what the person wrote. No SDK import (safe in every build).
 */
export type CloakSeed = { readonly kind: 'deposit' | 'transfer' | 'withdraw' | 'swap' | 'balance'; readonly asset?: 'SOL' | 'USDC' | 'USDT';
  readonly amount?: string; readonly recipient?: string; readonly output?: 'USDC' | 'USDT' };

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
    const recipient = t.match(CLOAK_ADDRESS)?.[0];
    return { kind: 'transfer', ...asset ? { asset } : {}, ...amount && !/^(max|all|tudo)$/.test(amount) ? { amount } : {}, ...recipient ? { recipient } : {} };
  }
  if (DEPOSIT.test(t)) return { kind: 'deposit', ...asset ? { asset } : {}, ...amount && !/^(max|all|tudo)$/.test(amount) ? { amount } : {} };
  return null;
}

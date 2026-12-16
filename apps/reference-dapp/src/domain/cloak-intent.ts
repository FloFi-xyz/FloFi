// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-004 C01: a private request read locally, in English or Portuguese, into the fields of a Cloak card. It is
 * never sent to a model: a private request's amounts and counterparties stay in the browser. The card's Review and the
 * operations engine decide what is executable; this only pre-fills what the person wrote. No SDK import (safe in every build).
 */
export type CloakSeed = { readonly kind: 'deposit' | 'transfer' | 'withdraw' | 'swap' | 'balance' | 'batch'; readonly asset?: 'SOL' | 'USDC' | 'USDT';
  readonly amount?: string; readonly recipient?: string; readonly output?: 'USDC' | 'USDT';
  /** BUILD-PRIVACY-005: a private batch, one "<cloak_ address> <amount>" per line. */
  readonly lines?: string; readonly slippage?: string; readonly minimum?: string; readonly next?: CloakSeed; readonly scheduled?: boolean };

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
  if (/\b(?:bridge|borrow|lend|stake|staking|ponte|emprestar|bitcoin|eth|btc|bonk)\b/i.test(t)) return null;
  if (/\b(?:payroll|suppliers|team|folha|equipe|fornecedores|batch|lote)\b/i.test(t))
    return { kind: 'batch', ...asset ? { asset } : {} };
  if (DEPOSIT.test(t) && SWAP.test(t)) {
    const parts = t.split(/\s+(?:and(?: then)?|then|e(?: depois)?)\s+/i);
    if (parts.length !== 2 || !DEPOSIT.test(parts[0]!) || !SWAP.test(parts[1]!)) return null;
    const deposit = parseCloakIntent(parts[0]!), swap = parseCloakIntent(parts[1]! + ' using Cloak');
    if (deposit?.asset !== 'SOL' || swap?.kind !== 'swap') return null;
    return { ...deposit, next: swap };
  }
  if (BALANCE.test(t)) return { kind: 'balance' };
  if (SWAP.test(t) && /\b(?:cloak|private|privad[oa]|privately|privadamente)\b/i.test(t)) {
    // Cloak's swap sells private SOL for public USDC or USDT; nothing else is offered.
    if (/\b(?:USDC|USDT)\b.*\bSOL\b/i.test(t) || /\b(?:to|para)\s+(?!USDC\b|USDT\b)[a-z]{2,}\b/i.test(t)) return null;
    const output = /\bUSDT\b/i.test(t) ? 'USDT' : 'USDC';
    const sol = t.match(new RegExp(String.raw`\b${AMOUNT}\s*SOL\b`, 'i'))?.[1];
    return { kind: 'swap', ...sol && !/^(max|all|tudo)$/i.test(sol) ? { amount: sol.replace(',', '.') } : {}, output };
  }
  if (WITHDRAW.test(t)) {
    const recipient = t.match(SOLANA_ADDRESS)?.[1];
    if (/\b(?:half|metade)\b/i.test(t)) return { kind: 'withdraw', amount: 'half', ...asset ? { asset } : {}, ...recipient ? { recipient } : {} };
    return { kind: 'withdraw', ...asset ? { asset } : {}, ...amount ? { amount } : {}, ...recipient ? { recipient } : {} };
  }
  if (SEND.test(t)) {
    // Several private payees: "send 20 USDC to cloak_a and 30 USDC to cloak_b privately" becomes a batch, one line per payee.
    const payees = [...t.matchAll(new RegExp(String.raw`\b${AMOUNT}\s*${ASSET}\s+(?:to|para)\s+(cloak_[1-9A-HJ-NP-Za-km-z]{40,120})`, 'gi'))];
    if (new Set(payees.map(m => m[2]!.toUpperCase())).size > 1) return null;
    if (payees.length > 1) return { kind: 'batch', asset: payees[0]![2]!.toUpperCase() as NonNullable<CloakSeed['asset']>,
      lines: payees.map(match => `${match[3]} ${match[1]!.replace(',', '.')}`).join('\n') };
    const recipient = t.match(CLOAK_ADDRESS)?.[0];
    return { kind: 'transfer', ...asset ? { asset } : {}, ...amount && !/^(max|all|tudo)$/.test(amount) ? { amount } : {}, ...recipient ? { recipient } : {} };
  }
  if (DEPOSIT.test(t)) return { kind: 'deposit', ...asset ? { asset } : {}, ...amount && !/^(max|all|tudo)$/.test(amount) ? { amount } : {} };
  return null;
}

const SEED_KINDS: readonly CloakSeed['kind'][] = ['deposit', 'transfer', 'withdraw', 'swap', 'balance', 'batch'];
const toBase64Url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/**
 * Handoffs disclose only the requested surface. Enter all confidential fields after authentication.
 */
export type CloakHandoff = CloakSeed | { kind: 'schedule' | 'status' | 'cancel' | 'workflow' };
export function cloakHandoffUrl(origin: string, seed: CloakHandoff): string {
  return origin + '/app/dashboard#cloak=' + toBase64Url(JSON.stringify({ kind: seed.kind }));
}
export function readCloakHandoff(fragment: string): CloakHandoff | null {
  const match = /^#cloak=([A-Za-z0-9_-]{1,80})$/.exec(fragment);
  if (!match) return null;
  try {
    const value = JSON.parse(atob(match[1]!.replace(/-/g, '+').replace(/_/g, '/')));
    return value && Object.keys(value).length === 1 && [...SEED_KINDS,'schedule','status','cancel','workflow'].includes(value.kind) ? { kind: value.kind } : null;
  } catch { return null; }
}

export function privateFollowUp(raw: string, prior: CloakSeed | undefined): CloakSeed | null | undefined {
  if (!prior) return undefined;
  const t = raw.trim().normalize('NFKC');
  if (/\b(?:ethereum|base|arbitrum|polygon|bitcoin|eth|btc|bonk|bridge|stake)\b/i.test(t)) return null;
  if (/^(?:repeat|same payment|faça o mesmo pagamento privado|repita)/i.test(t)) return prior;
  if (/^(?:schedule|agend|program)/i.test(t)) return { ...prior, scheduled: true };
  if (prior.kind !== 'batch' && /\b(?:recipient|destinat[aá]rio|for|para)\b/i.test(t) && !CLOAK_ADDRESS.test(t) && !/\bpara\s+\d/i.test(t)) return null;
  if (!/^(?:change|make it|alter|mude|corrij|use|instead|troque|set|actually|\d|SOL\b|USDC\b|USDT\b|cloak_)/i.test(t)) return undefined;
  const pair = t.match(amountAsset), amount = pair?.[1]?.replace(',', '.') ?? t.match(/^\d+(?:[.,]\d+)?$/)?.[0]?.replace(',', '.');
  const asset = t.match(assetOnly)?.[1]?.toUpperCase() as CloakSeed['asset'];
  const recipient = t.match(CLOAK_ADDRESS)?.[0];
  if (!amount && !asset && !recipient) return null;
  if (prior.kind === 'batch') {
    const index = /\b(?:second|segund[oa])\b/i.test(t) ? 1 : /\b(?:first|primeir[oa])\b/i.test(t) ? 0 : -1;
    const lines = prior.lines?.split('\n');
    if (index < 0 || !lines?.[index] || !amount || (asset && asset !== prior.asset)) return null;
    lines[index] = lines[index]!.split(' ')[0] + ' ' + amount;
    return { ...prior, lines: lines.join('\n') };
  }
  if (prior.kind === 'balance' || (prior.kind === 'swap' && asset && asset !== 'SOL') || (recipient && prior.kind !== 'transfer')) return null;
  return { ...prior, ...amount ? { amount } : {}, ...asset ? { asset } : {}, ...recipient ? { recipient } : {} };
}

/** Only fixed vocabulary can leave this boundary. Never include a transcript, wallet, value, address, asset or free-form field. */
export function privateAgentQuestion(seed: CloakSeed, language: 'EN' | 'PT') {
  const missing: string[] = [];
  if (!seed.asset && seed.kind !== 'swap') missing.push('ASSET');
  if (seed.kind === 'batch') { if (!seed.lines) missing.push('PAYEES'); }
  else {
    if (!seed.amount) missing.push('AMOUNT');
    if (seed.kind === 'transfer' && !seed.recipient) missing.push('RECIPIENT');
  }
  if (seed.scheduled) missing.push('SCHEDULE');
  if (seed.next) missing.push('NEXT_STEP');
  if (!missing.length || !SEED_KINDS.includes(seed.kind) || seed.kind === 'balance') return null;
  const text = 'Choose the next clarification for an abstract private ' + seed.kind + ' draft. Return exactly one of these field codes, with no prose or tool calls: ' + missing.join(', ');
  return { missing, request: { version: '3' as const, replyLanguage: language, messages: [{ role: 'user' as const, text }] } };
}

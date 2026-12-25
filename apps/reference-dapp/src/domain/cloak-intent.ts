// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-004 C01: a private request read locally, in English or Portuguese, into the fields of a Cloak card. It is
 * never sent to a model: a private request's amounts and counterparties stay in the browser. The card's Review and the
 * operations engine decide what is executable; this only pre-fills what the person wrote. No SDK import (safe in every build).
 */
export type CloakSeed = { readonly kind: 'deposit' | 'transfer' | 'withdraw' | 'swap' | 'balance' | 'batch'; readonly asset?: 'SOL' | 'USDC' | 'USDT' | 'BRS';
  readonly amount?: string; readonly recipient?: string; readonly output?: 'USDC' | 'USDT';
  /** BUILD-PRIVACY-005: a private batch, one "<cloak_ address> <amount>" per line. */
  readonly lines?: string; readonly slippage?: string; readonly minimum?: string; readonly next?: CloakSeed; readonly scheduled?: boolean; readonly frequency?: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  /** BUILD-FLOFI-PRODUCT-EVOLUTION-001 (P07): a withdrawal the person sent "to my public wallet/balance": the card proposes the connected wallet, shown in Review. */
  readonly ownWallet?: true;
  /** KAN-108: what the person said in dollars. A value, never a quantity: `amount` stands beside it only for a dollar coin they named, where it is the same figure (`settled`). */
  readonly usd?: string };

const AMOUNT = String.raw`([0-9]+(?:[.,][0-9]+)?|max|all|tudo)`, ASSET = String.raw`(SOL|USDC|USDT|BRS)`;
const CLOAK_ADDRESS = /\bcloak_[1-9A-HJ-NP-Za-km-z]{40,120}\b/, SOLANA_ADDRESS = /(?:^|\s)([1-9A-HJ-NP-Za-km-z]{32,44})(?=\s|[.!?]?$)/;
const amountAsset = new RegExp(String.raw`(?<![0-9.,])\b${AMOUNT}\s*${ASSET}\b`, 'i'), assetOnly = new RegExp(String.raw`\b${ASSET}\b`, 'i');
// "1,000", "1.000,50", "10 000": a grouped number is never guessed at (a decimal comma and a thousands comma look the same).
const GROUPED = /\d{1,3},\d{3}(?![0-9])|\d[.,]\d+[.,]\d|\d\s\d{3}(?![0-9])/;

// Common English and Portuguese phrasing is normalized only in the local parser. Keep case-sensitive addresses untouched.
const PRIVATE = /\b(?:cloak|privat(?:e|ely)|privad[oa](?:mente)?|privacy|privacidade|confidential(?:ly)?|confidencial(?:mente)?|sigilo|shielded)\b/i;
const TRANSFER = /\b(?:send|pay|transfer|remit|wire|envi\w*|mand\w*|pag\w*|transf(?:er|ir)\w*)\b/i;
const BLOCKED = /\b(?:ethereum|base|arbitrum|polygon|bridge|borrow|lend|stake|staking|ponte|emprestar|bitcoin|eth|btc|bonk|cancel|cancelar|don['’]t|n[ãa]o|never)\b/i;
const ambiguousAmount = /\d\s*(?:SOL|USDT|USDC|BRS)\s+\d/i;
function normalizeRequest(text: string) {
  return text.normalize('NFKC').trim().replace(/\s+/g,' ')
    .replace(/\b([0-9]+(?:[.,][0-9]+)?)\s+(?:of|de|em)\s+(?=SOL\b|USDC\b|USDT\b|BRS\b)/gi, '$1 ')
    .replace(/\b(SOL|USDC|USDT|BRS)\s+([0-9]+(?:[.,][0-9]+)?)(?=\s|[!?]?$)/gi, '$2 $1');
}

const BALANCE = /\b(?:show|what(?:'s| is)|how much|check)\b.*\bprivate\s+balance\b|\bprivate\s+balance\s*\?|\bquanto\b.*\bsaldo\s+privado\b|\b(?:mostr\w*|ver|veja|consult\w*)\b.*\bsaldo\s+privado\b|\bqual\s+(?:[ée]\s+)?(?:o\s+)?(?:meu\s+)?saldo\s+privado\b|\bsaldo\s+privado\s*\?/i;
const INBOUND = /\b(?:deposit\w*|dep[óo]sito|top up|fund|put|add|coloc\w*|coloqu\w*|adicion\w*|guard\w*)\b/i;
const DEPOSIT = /\b(?:deposit|shield|add|put|move)\b.*\b(?:private\s+balance|cloak|privately)\b|\b(?:shield)\b|\b(?:coloc|coloqu|deposit|adicion|mov|guard)\w*\b.*\bsaldo\s+privado\b/i;
// Whole verbs only: "vendor", "seller", "retirement" and names are not requests.
const WITHDRAW = /\b(?:withdraw(?:s|ing|al)?|unshield|cash\s+out)\b|\b(?:sac(?:ar|o|a|ue)|saqu(?:e|ei|em)|retir(?:ar|o|a|e)|resgat(?:ar|o|a|e))\b/i;
const SWAP = /\b(?:swap\w*|trade\w*|convert\w*|troc\w*|troqu\w*|sell(?:s|ing)?|vend(?:a|e|er|o))\b/i;
// P07: the person's own public side ("to my public wallet", "para o saldo público"): a withdrawal from the private balance, never a private send.
// Only the person's own: "my"/"meu"/"minha" or the public balance; "para a carteira do João" names someone else and is not read as this.
const OWN_PUBLIC = /\b(?:to|into)\s+my\s+(?:own\s+)?(?:public\s+(?:wallet|balance|address|account|funds)|(?:solana\s+)?wallet)\b(?!\s*['’]s)|\b(?:to|into)\s+(?:the\s+|my\s+)?public\s+balance\b|\bpara\s+(?:o\s+)?(?:meu\s+)?saldo\s+p[úu]blico\b|\bpara\s+(?:a\s+|o\s+)?(?:minha|meu)\s+(?:carteira(?:\s+p[úu]blica)?|conta\s+p[úu]blica|endere[çc]o\s+p[úu]blico)\b/i;
const SOL_TARGET = /\b(?:to|into|for|para|por|em)\s+(?:(?:my|meu|minha|o|a|public|p[úu]blic[oa])\s+)*SOL\b/i;
const SEND = /\b(?:send|pay|transfer)\b.*\b(?:privately|private(?:ly)?\s+(?:transfer|payment)|using\s+cloak|via\s+cloak)\b|\b(?:envi|pag|transfer)\w*\b.*\b(?:de\s+forma\s+privada|privadamente|com\s+privacidade|usando\s+(?:o\s+)?cloak)\b/i;

// A schedule is asked for with a scheduling verb or an "every …" phrase. "My monthly salary" or "daily expenses" describe a payment.
// A closing "… daily" or an adverb ("mensalmente") asks for one too.
const SCHEDULING = new RegExp(String.raw`\b(?:schedule|agend(?:e|ar|a|o)|program(?:e|ar))\b|\b(?:every\s+(?:day|week|month)|todos\s+os\s+dias|toda\s+semana|todo\s+m[eê]s)\b` +
  String.raw`|\b(?:diariamente|semanalmente|mensalmente)\b|\b(?:daily|weekly|monthly|di[aá]ri[oa]|semanal|mensal)[.!]?$`, 'i');
function recurrence(text: string): CloakSeed['frequency'] {
  if (/\b(?:weekly|every week|semanal(?:mente)?|toda semana)\b/i.test(text)) return 'WEEKLY';
  if (/\b(?:daily|every day|di[aá]ri[oa](?:mente)?|todos os dias)\b/i.test(text)) return 'DAILY';
  if (/\b(?:monthly|every month|mensal(?:mente)?|todo m[eê]s)\b/i.test(text)) return 'MONTHLY';
  return undefined;
}

/** P07: the message sends funds to the person's own public wallet or balance (a withdrawal when it starts from the private balance). */
export const ownPublicDestination = (text: string) => OWN_PUBLIC.test(text.normalize('NFKC'));

// ── Amounts said in dollars (KAN-108) ───────────────────────────────────────────────────────────────────────────────────────
const FIGURE = String.raw`(?:[0-9]+(?:[.,][0-9]+)*|[.,][0-9]+)`, END = String.raw`(?![\p{L}\p{N}])`;
const SCALE = String.raw`(?:k|mm?|mi|mil|milh(?:[õo]es|[ãa]o)|bi|bn|bilh(?:[õo]es|[ãa]o)|hundred|thousand|million|billion|grand)`;
/** Currency codes, without the ones that are words of a request ("try", "all", "top"). */
const CODES = 'BRL|EUR|GBP|CAD|AUD|NZD|JPY|CHF|CNY|MXN|ARS|CLP|COP|UYU|PYG|PEN|BOB|INR|SGD|HKD|TWD|KRW|THB|IDR|MYR|PHP|VND|SEK|NOK|DKK|PLN|CZK|HUF|RON|ILS|AED|SAR|ZAR|NGN|RUB|UAH|AOA|MZN|CVE';
const MONEY_WORD = String.raw`(?:USD|(?:US )?dollars?|d[óo]lar(?:es)?(?: american[oa]s?)?|bucks?|${CODES}|rea(?:l|is)|euros?|pounds?|libras?|yen|ienes?|pesos?|fran(?:cs?|cos?))${END}`;
/** "$", "US$", "U$S", "USD$", "R$", "C$", "€", "USD 5", "BRL 5": the money before its figure. */
const SIGN = String.raw`(?:\b(?:USD|US|U|R) ?\$|\b[A-Z]{1,3}\$|\$)(?: ?(?:USD?|S)${END})?|(?!\$)\p{Sc}|(?![1-9A-HJ-NP-Za-km-z]{32})\b(?:USD|${CODES})(?=[ :]{0,2}[0-9.,])`;
const UNIT = String.raw`(?:(?:USD|US|U|R)? ?\$|[A-Z]{1,3}\$)(?:USD?${END})?|(?!\$)\p{Sc}|${MONEY_WORD}`;
const OF_ASSET = String.raw`(?<of>(?: worth)?(?: (?:of|de|em|in) (?=(?:(?:my|meu|meus) )?(?:SOL|USDC|USDT|BRS)\b))?)`;
/** Every amount of money a text says, before or after its sign: "$5", "US$ 5", "USD 5", "5 USD", "5 dólares", and "R$ 5", "5 euros", "5 mil dólares" too. "5 USDC" is a quantity, not money. */
const MONEY = new RegExp(String.raw`(?:(?<sign>${SIGN})[ :]{0,2}(?<first>${FIGURE})(?: ?(?<again>${MONEY_WORD}))?` +
  String.raw`|(?<![\p{L}\p{N}_.,])(?<last>${FIGURE})(?<scale> ?${SCALE}${END})? ?(?:\(|in |em )?(?<unit>${UNIT}))${OF_ASSET}`, 'giu');
const DOLLAR = /^(?:(?:USD?|U)?\$(?:USD?|S)?|USD|(?:US)?DOLLARS?|D[ÓO]LAR(?:ES)?(?:AMERICAN[OA]S?)?|BUCKS?)$/;
const isDollar = (said: string) => DOLLAR.test(said.replace(/ /g, '').toUpperCase());
/** What shows that the figure is only a part of what was said: a range, a sign, a number split by a space, or a scale ("5-10", "1 500", "5k", "2 mil e 500", "5 dólares e 50 centavos"). */
const CUT_BEFORE = new RegExp(String.raw`(?:^| )(?:[0-9][0-9.,]* ?(?:[-–—~/]|a|to|ou|or|e|and|até)?|[0-9.,]*${SCALE}(?: (?:e|and))?) ?$|[-+–—~<>≈] ?$`, 'iu');
const CUT_AFTER = new RegExp(String.raw`^(?:(?!(?:SOL|USDC|USDT|BRS)${END})[\p{L}\p{N}]| ?(?:[-–—~/]|a|to|ou|or|até) ?(?:US?\$|\$)?[0-9][0-9.,]*${END}| ?${SCALE}${END}| (?:(?:e|and) )?[0-9][0-9.,]*${END}| (?:e|and) (?:mei[oa]|(?:a )?half)${END})`, 'iu');
/** The text without the money in it, and each value in dollars; null when it says none. A value is '' when it is not in dollars or cannot be read whole: money was said, and no figure may be taken for it. */
function moneyIn(text: string): { readonly rest: string; readonly values: readonly string[] } | null {
  const plain = text.normalize('NFKC').replace(/\s+/g, ' '), values: string[] = [];
  let rest = '', at = 0;
  for (const found of plain.matchAll(MONEY)) {
    const { sign, first, again, last, scale, unit, of } = found.groups!, end = found.index + found[0].length, figure = (first ?? last)!;
    // "1,000" and "1.000" read differently in English and Portuguese: asked, as in a purchase of bitcoin.
    const whole = /^[0-9]+(?:[.,][0-9]+)?$/.test(figure) && !/^[1-9][0-9]{0,2}[.,][0-9]{3}$/.test(figure) && !scale
      && !CUT_BEFORE.test(plain.slice(Math.max(0, found.index - 160), found.index)) && (of!.endsWith(' ') || !CUT_AFTER.test(plain.slice(end, end + 80)));
    values.push(whole && isDollar((sign ?? unit)!) && (!again || isDollar(again)) ? figure.replace(',', '.') : '');
    rest += plain.slice(at, found.index) + ' '; at = end;
  }
  return values.length ? { rest: (rest + plain.slice(at)).replace(/ +/g, ' ').trim(), values } : null;
}
/** Whether a text says an amount of money, readable or not. */
export const saysMoney = (text: string): boolean => moneyIn(text) !== null;
/** FloFi registers these two as dollar coins (`domain/pegged-assets.ts`): dollars of one the person named are that many of it, the rule a purchase of bitcoin already has. Never a coin they did not name. */
const isDollarCoin = (seed: CloakSeed) => seed.kind !== 'swap' && (seed.asset === 'USDC' || seed.asset === 'USDT');
/** A draft whose amount was said in dollars: of a dollar coin it is that many, of any other asset (or of none yet) it is a value and no quantity. Asked again each time the asset changes. */
function settled(seed: CloakSeed): CloakSeed {
  const { usd, amount, ...rest } = seed;
  // Another figure beside it was said later, in a draft an earlier release changed without knowing the dollars: that one stands.
  if (usd !== undefined && amount && amount !== usd) return { ...rest, amount };
  return usd === undefined ? seed : isDollarCoin(rest) ? { ...rest, amount: usd, usd } : { ...rest, usd };
}
/** The draft with another asset chosen on its card. */
export const withAsset = (seed: CloakSeed, asset: NonNullable<CloakSeed['asset']>): CloakSeed => settled({ ...seed, asset });
/** The draft once a quantity or a share was said: the dollars said before it mean nothing any more. */
export function withoutDollars(seed: CloakSeed): CloakSeed { const { usd, ...rest } = seed; void usd; return rest; }
/** The draft with the one value it was given in dollars. Two values, one beside a quantity, or one that could not be read whole leave open what was meant: no amount is kept. */
function valuedIn(seed: CloakSeed, values: readonly string[]): CloakSeed {
  const { amount, usd, next, ...rest } = seed;
  void usd;
  if (next) { const { amount: later, ...after } = next; void later; return { ...rest, next: after }; }
  return !values[0] || values.length > 1 || seed.kind === 'batch' || amount ? rest : settled({ ...rest, usd: values[0] });
}

export function parseCloakIntent(text: string): CloakSeed | null {
  const seed = localIntent(text), frequency = recurrence(text);
  if (!seed || !SCHEDULING.test(text)) return seed;
  if (seed.kind === 'deposit' || seed.kind === 'balance' || seed.next) return null;
  return { ...seed, scheduled: true, ...frequency ? { frequency } : {} };
}

function localIntent(text: string): CloakSeed | null {
  const money = moneyIn(text);
  if (!money) return writtenIntent(text);
  const seed = writtenIntent(money.rest);
  return seed && seed.kind !== 'balance' ? valuedIn(seed, money.values) : seed;
}
function writtenIntent(text: string): CloakSeed | null {
  if (ambiguousAmount.test(text)) return null;
  const t = normalizeRequest(text).replace(/^use cloak to (?=swap\b)/i, 'Cloak ');
  if (!t || t.length > 8000 || GROUPED.test(t)) return null;
  const pair = t.match(amountAsset), asset = (pair?.[2] ?? t.match(assetOnly)?.[1])?.toUpperCase() as CloakSeed['asset'] | undefined;
  const amount = pair?.[1]?.replace(',', '.').toLowerCase();
  if (BLOCKED.test(t) || /[-+]\s*\d|\d\s*%|\b\d+[eE][+-]?\d+\b/.test(t.replace(CLOAK_ADDRESS, ''))) return null;
  // "Move 5 USDC from my private balance to my wallet" takes money OUT: never a deposit (asked again rather than guessed).
  const outbound = /\bfrom\s+(?:my\s+|the\s+)?(?:private\s+(?:balance|account|funds)|cloak)\b|\b(?:do|da)\s+(?:meu\s+|minha\s+)?(?:saldo\s+privado|conta\s+privada|cloak)\b/i.test(t);
  // P07: private funds sent to the person's own public wallet ("transfer/move/send … to my public wallet", or a "swap" of private SOL into
  // public SOL) is Cloak's public withdrawal of that asset, not a private send and never a swap into another token.
  const sameAssetSwap = SWAP.test(t) && SOL_TARGET.test(t) && !/\b(?:USDC|USDT|BRS)\b/i.test(t);
  if ((outbound || PRIVATE.test(t)) && (OWN_PUBLIC.test(t) || sameAssetSwap) && !(t.match(/cloak_/gi) ?? []).length && !/\b0x[0-9a-fA-F]{40}\b/.test(t)
    && (!SWAP.test(t) || sameAssetSwap) && !/\b(?:payroll|batch|lote|folha)\b/i.test(t) && !/\b(?:deposit\w*|depositar|deposite|dep[óo]sito|shield)\b/i.test(t)) {
    const recipient = t.match(SOLANA_ADDRESS)?.[1];
    const named = sameAssetSwap ? 'SOL' : asset;
    if (new Set((t.match(/\b(?:SOL|USDT|USDC|BRS)\b/gi) ?? []).map(symbol => symbol.toUpperCase())).size > 1) return null;
    const half = /\b(?:half|metade)\b/i.test(t);
    return { kind: 'withdraw', ...named ? { asset: named } : {}, ...half ? { amount: 'half' } : amount && !/^(max|all|tudo)$/.test(amount) ? { amount } : {},
      ...recipient ? { recipient } : { ownWallet: true as const } };
  }
  if (outbound && !WITHDRAW.test(t) && !SWAP.test(t) && !(SEND.test(t) || PRIVATE.test(t) && TRANSFER.test(t))) return null;
  const deposit = DEPOSIT.test(t) || PRIVATE.test(t) && INBOUND.test(t);
  const transfer = SEND.test(t) || PRIVATE.test(t) && TRANSFER.test(t);
  const addresses = [...t.matchAll(new RegExp(CLOAK_ADDRESS.source, 'g'))].map(match => match[0]);
  const batch = /\b(?:payroll|suppliers|team|recipients|destinat[aá]rios|folha|equipe|fornecedores|batch|lote)\b/i.test(t);
  if (addresses.length > 50 || addresses.length !== (t.match(/cloak_/gi) ?? []).length) return null;
  if (WITHDRAW.test(t) && (transfer || batch) || deposit && (transfer || WITHDRAW.test(t) || addresses.length || batch) || SWAP.test(t) && (transfer || WITHDRAW.test(t) || addresses.length || batch)) return null;
  if (!SWAP.test(t) && new Set((t.match(/\b(?:SOL|USDT|USDC|BRS)\b/gi) ?? []).map(symbol => symbol.toUpperCase())).size > 1) return null;
  if (!(deposit && SWAP.test(t)) && addresses.length < 2 && (t.match(new RegExp(amountAsset.source, 'ig')) ?? []).length > 1) return null;
  if (batch && !addresses.length) return { kind: 'batch', ...asset ? { asset } : {} };
  if (deposit && SWAP.test(t)) {
    const parts = t.split(/\s+(?:and(?: then)?|then|e(?: depois)?)\s+/i);
    if (parts.length !== 2 || !DEPOSIT.test(parts[0]!) || !SWAP.test(parts[1]!)) return null;
    const deposit = parseCloakIntent(parts[0]!), swap = parseCloakIntent(parts[1]! + ' using Cloak');
    if (deposit?.asset !== 'SOL' || swap?.kind !== 'swap') return null;
    return { ...deposit, next: swap };
  }
  if (!deposit && !transfer && !WITHDRAW.test(t) && !SWAP.test(t) && PRIVATE.test(t)
    && /\b(?:how much|balance|funds|what do i have|what['’]s left|quanto|saldo|o que tenho|quanto sobrou)\b/i.test(t)) return { kind: 'balance' };
  if (!deposit && !transfer && !WITHDRAW.test(t) && !SWAP.test(t) && (BALANCE.test(t) || /^(?:(?:meu )?saldo privado|(?:my )?private balance)[?.!]?$/i.test(t))) return { kind: 'balance' };
  if (SWAP.test(t) && PRIVATE.test(t)) {
    // Cloak's swap sells private SOL for public USDC or USDT; nothing else is offered (no BRS swap: SDK 0.2.26's swap pool is wSOL-locked).
    // Only private SOL is sold, for USDC or USDT: another amount's asset, or both outputs named, is not this operation.
    if (pair && pair[2]!.toUpperCase() !== 'SOL' || /\bUSDC\b/i.test(t) && /\bUSDT\b/i.test(t)) return null;
    // Another target ("to JUP", "por BONK") is never read as USDC: that would silently change what the person asked for.
    if (/\b(?:USDC|USDT|BRS)\b.*\bSOL\b/i.test(t) || /\b(?:to|into|for|para|por|em)\s+(?:(?:my|meu|minha|o|a)\s+)*(?!USDC\b|USDT\b|public\b|p[úu]blic[oa]\b|wallet\b|carteira\b|balance\b|saldo\b|cloak\b|privacy\b|privacidade\b)[a-z0-9]{2,}\b/i.test(t)) return null;
    const output = /\bUSDT\b/i.test(t) ? 'USDT' : 'USDC';
    const sol = t.match(new RegExp(String.raw`\b${AMOUNT}\s*SOL\b`, 'i'))?.[1];
    return { kind: 'swap', ...sol && !/^(max|all|tudo)$/i.test(sol) ? { amount: sol.replace(',', '.') } : {}, output };
  }
  if (WITHDRAW.test(t)) {
    // A withdrawal pays a public Solana address. A cloak_ or EVM destination was meant as something else: never default to own wallet.
    if (addresses.length || /\b0x[0-9a-fA-F]{40}\b/.test(t)) return null;
    const recipient = t.match(SOLANA_ADDRESS)?.[1];
    if (/\b(?:half|metade)\b/i.test(t)) return { kind: 'withdraw', amount: 'half', ...asset ? { asset } : {}, ...recipient ? { recipient } : {} };
    return { kind: 'withdraw', ...asset ? { asset } : {}, ...amount ? { amount } : {}, ...recipient ? { recipient } : {} };
  }
  if (transfer || batch || /\b(?:(?:private|confidential) (?:payment|transfer)|pagamento (?:privado|confidencial)|transfer[eê]ncia privada)\b/i.test(t) ||
      (addresses.length && /\b(?:send|pay|envi\w*|pag\w*)\b/i.test(t))) {
    // Several private payees: "send 20 USDC to cloak_a and 30 USDC to cloak_b privately" becomes a batch, one line per payee.
    const payees = [...t.matchAll(new RegExp(String.raw`\b${AMOUNT}\s*${ASSET}\s+(?:to|para)\s+(cloak_[1-9A-HJ-NP-Za-km-z]{40,120})`, 'gi'))];
    if (new Set(payees.map(m => m[2]!.toUpperCase())).size > 1) return null;
    if (payees.length > 1 && payees.length === addresses.length) return { kind: 'batch', asset: payees[0]![2]!.toUpperCase() as NonNullable<CloakSeed['asset']>,
      lines: payees.map(match => `${match[3]} ${match[1]!.replace(',', '.')}`).join('\n') };
    if (batch || addresses.length > 1) {
      const each = /\b(?:each|cada)\b/i.test(t) && payees.length === 0;
      if (payees.length || (amount && !each)) return null;
      return { kind: 'batch', lines: addresses.join('\n'), ...asset ? { asset } : {}, ...amount ? { amount } : {} };
    }
    const recipient = addresses[0];
    return { kind: 'transfer', ...asset ? { asset } : {}, ...amount && !/^(max|all|tudo)$/.test(amount) ? { amount } : {}, ...recipient ? { recipient } : {} };
  }
  if (deposit) return { kind: 'deposit', ...asset ? { asset } : {}, ...amount && !/^(max|all|tudo)$/.test(amount) ? { amount } : {} };
  return null;
}

/** The operation a message names by its verb, if exactly one (P05); null when none or ambiguous. */
function operationKind(t: string): CloakSeed['kind'] | null {
  const kinds = new Set<CloakSeed['kind']>();
  if (WITHDRAW.test(t)) kinds.add('withdraw');
  if (SWAP.test(t)) kinds.add('swap');
  if (/\b(?:send|pay|transfer|remit|envi\w*|mand(?:ar|e|o)|pag(?:ar|ue|o|a)|transf(?:er|ir)\w*)\b/i.test(t)) kinds.add('transfer');
  if (/\b(?:deposit\w*|depositar|deposite|dep[óo]sito|top up|adicion\w*|coloc\w*|coloqu\w*)\b/i.test(t)) kinds.add('deposit');
  return kinds.size === 1 ? [...kinds][0]! : null;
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

/** The words around a new amount that change nothing else: "make it", "na verdade", "mude o valor para". */
const ONLY_CHANGES = /^[\s,.!]*(?:(?:please|por favor|correction|corrigindo|quer dizer|melhor|agora|now|pode ser|can be|então|entao|then|ok|okay|na verdade|actually|instead|em vez disso|change|make|set|use|usar|mude|mudar|muda|alter[ae]?|troque|corrij\w*|it|that|this|to|para|for|with|com|just|only|só|apenas|the|o|valor|amount|isso)(?:[\s,.!]+|$))*$/i;
export function privateFollowUp(raw: string, prior: CloakSeed | undefined): CloakSeed | null | undefined {
  if (!prior) return undefined;
  const money = moneyIn(raw);
  if (!money) { const follow = writtenFollowUp(raw, prior); return follow && settled(follow); }
  // Whose dollars they are is not guessed in a list of payments: nothing of it changes.
  if (prior.kind === 'batch') return null;
  // The amount that stood goes with the correction, also when the new one cannot be read.
  const { amount, usd, ...open } = prior, follow = ONLY_CHANGES.test(money.rest) ? open : writtenFollowUp(money.rest, open);
  void amount; void usd;
  return !follow ? follow : follow.kind === 'balance' ? null : valuedIn(follow, money.values);
}
function writtenFollowUp(raw: string, prior: CloakSeed): CloakSeed | null | undefined {
  if (ambiguousAmount.test(raw)) return null;
  const t = normalizeRequest(raw);
  if ((t.match(/cloak_/gi) ?? []).length !== (t.match(new RegExp(CLOAK_ADDRESS.source, 'g')) ?? []).length) return null;
  if (t.length > 8000 || GROUPED.test(t) || BLOCKED.test(t) || /[-+]\s*\d|\d\s*%/.test(t)) return null;
  // BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P05): "quanto tenho disponível?", "how much do I have available?" ask the same thing.
  if (/^(?:(?:and|e) )?(?:(?:how much (?:is left|is available|do i have(?: available)?)|what do i have available|(?:show |check )?(?:my )?(?:available )?balance)|(?:(?:meu )?saldo(?: dispon[ií]vel)?|quanto (?:tenho|sobrou|est[aá] dispon[ií]vel)(?: dispon[ií]vel)?|o que tenho dispon[ií]vel))[?.!]?$/i.test(t)) return { kind: 'balance' };
  if (prior.kind === 'swap' && /^(?:actually |na verdade |(?:swap )?to |para |use |instead )?(USDC|USDT)(?: instead)?[.!]?$/i.test(t)) {
    return { ...prior, output: /USDT/i.test(t) ? 'USDT' : 'USDC' };
  }
  if (prior.kind === 'withdraw' && /^(?:all|everything|tudo|half|metade)(?: of it| disso)?[.!]?$/i.test(t))
    return { ...withoutDollars(prior), amount: /half|metade/i.test(t) ? 'half' : 'max' };
  if (/^(?:repeat|same payment|faça o mesmo pagamento privado|repita)(?: da última vez)?[.!]?$/i.test(t)) return prior;
  // A scheduling follow-up is the whole message ("schedule this", "every week", "semanal"). A recurrence word inside another request
  // ("buy 10 USDC of SOL every week") is not about this draft.
  const frequency = recurrence(t), plain = !/\d/.test(t) && !assetOnly.test(t) && !CLOAK_ADDRESS.test(t);
  if (plain && (/^(?:schedule|agend|program)/i.test(t) || frequency && t.split(/\s+/).length <= 5)) {
    if (prior.kind === 'balance' || prior.kind === 'deposit' || prior.next) return null;
    return { ...prior, scheduled: true, ...frequency ? { frequency } : {} };
  }
  const wallet = t.match(SOLANA_ADDRESS)?.[1];
  if (prior.kind === 'withdraw' && wallet && (wallet === t || /^(?:(?:send|withdraw) (?:it )?to|(?:para|pra)|(?:change the recipient to)) [1-9A-HJ-NP-Za-km-z]{32,44}[.!]?$/i.test(t)))
    return { ...prior, recipient: wallet };
  if (/\b(?:to|para)\s+(?!\d+(?:[.,]\d+)?\b|(?:USDC|USDT|SOL|BRS)\b|cloak_)/i.test(t)) return null;
  if (prior.kind !== 'batch' && !/^(?:same recipient|mesmo destinatário)\b/i.test(t) && /\b(?:recipient|destinat[aá]rio|for|para)\b/i.test(t) && !CLOAK_ADDRESS.test(t) && !/\bpara\s+\d/i.test(t)) return null;
  // BUILD-FLOFI-CLOAK-ACCESS-CHAT-001 (P05): a message naming ANOTHER operation ("então quero sacar 5 USDC" on a deposit, "ok, deposit 10 USDC" on a
  // transfer) is a new request, never a correction of this draft: its amount must not land on the old operation or the old payee. Left to the
  // caller, which reads it as a request of its own.
  const named = operationKind(t);
  if (named && named !== prior.kind && !(named === 'transfer' && prior.kind === 'batch')) return undefined;
  // "Pode ser SOL", "can be 10": an answer to the draft's question, like "actually …".
  if (!/^(?:please change|correction|corrigindo|quer dizer|melhor |agora |pode ser |can be |então |entao |then |ok,? |same (?:but|recipient)|mesmo destinatário|send (?:it )?to cloak_|envie para cloak_|change|make (?:it|that)|na verdade|para |to |alter|mude|corrij|use|instead|troque|set|actually|\d|SOL\b|USDC\b|USDT\b|BRS\b|cloak_)/i.test(t)) return undefined;
  if ((t.match(new RegExp(CLOAK_ADDRESS.source, 'g')) ?? []).length > 1 || (t.match(new RegExp(assetOnly.source, 'ig')) ?? []).length > 1) return null;
  // "actually 7", "na verdade 7,5", "mude para 10": a bare number is the amount. A digit that starts an address is not followed by a boundary.
  // Two numbers ("actually 7 not 5") are not guessed at.
  if ((t.replace(CLOAK_ADDRESS, '').match(/(?<![A-Za-z0-9])\d+(?:[.,]\d+)?(?![A-Za-z0-9])/g) ?? []).length > 1) return null;
  const pair = t.match(amountAsset), amount = (pair?.[1] ?? t.match(/(?:^|\s)(\d+(?:[.,]\d+)?)(?=[\s.!?]*$)/)?.[1])?.replace(',', '.');
  const asset = t.match(assetOnly)?.[1]?.toUpperCase() as CloakSeed['asset'];
  const recipient = t.match(CLOAK_ADDRESS)?.[0];
  if (!amount && !asset && !recipient) return null;
  if (prior.kind === 'batch') {
    const index = /\b(?:second|segund[oa])\b/i.test(t) ? 1 : /\b(?:first|primeir[oa])\b/i.test(t) ? 0 : -1;
    const lines = prior.lines?.split('\n');
    if (recipient || index < 0 || !lines?.[index] || !amount || (asset && asset !== prior.asset)) return null;
    const { amount: equal, ...batch } = prior;
    if (equal) {
      if (lines.some(line => /\s/.test(line))) return null;
      lines.forEach((line,i) => { lines[i] = line + ' ' + equal; });
    }
    lines[index] = lines[index]!.split(' ')[0] + ' ' + amount;
    return { ...batch, lines: lines.join('\n') };
  }
  if (prior.kind === 'balance' || (prior.kind === 'swap' && asset && asset !== 'SOL') || (recipient && prior.kind !== 'transfer')) return null;
  // "Change to 10 USDC and make it weekly": both parts apply, or neither.
  if (frequency && (prior.kind === 'deposit' || prior.next)) return null;
  return { ...amount ? withoutDollars(prior) : prior, ...amount ? { amount } : {}, ...asset ? { asset } : {}, ...recipient ? { recipient } : {}, ...frequency ? { scheduled: true, frequency } : {} };
}

/** Only fixed vocabulary can leave this boundary. Never include a transcript, wallet, value, address, asset or free-form field. */
export function privateAgentQuestion(seed: CloakSeed, language: 'EN' | 'PT') {
  const missing: string[] = [];
  if (!seed.asset && seed.kind !== 'swap') missing.push('ASSET');
  if (seed.kind === 'batch') { if (!seed.lines) missing.push('PAYEES'); }
  else {
    if (!seed.amount) missing.push('AMOUNT');
    if (seed.kind === 'transfer' && !seed.recipient) missing.push('RECIPIENT');
    if (seed.kind === 'withdraw' && !seed.recipient && !seed.ownWallet) missing.push('PUBLIC_ADDRESS');
  }
  if (seed.scheduled) missing.push('SCHEDULE');
  if (seed.next) missing.push('NEXT_STEP');
  if (!missing.length || !SEED_KINDS.includes(seed.kind) || seed.kind === 'balance') return null;
  const text = 'Choose the next clarification for an abstract private ' + seed.kind + ' draft. Return exactly one of these field codes, with no prose or tool calls: ' + missing.join(', ');
  return { missing, request: { version: '3' as const, replyLanguage: language, messages: [{ role: 'user' as const, text }] } };
}

/**
 * BUILD-FLOFI-PRIVATE-EXPERIENCE-002 (P01): the four balance shortcuts of a private card (25%, 50%, 75%, 100%), asked for in words, for the
 * authenticated private workspace only. Local and fixed vocabulary: nothing here reaches a model, the public conversation or analytics.
 *
 * The amount stays a share ("25%"), never a token quantity: the card derives it from the verified source (public wallet for a deposit,
 * spendable private balance otherwise) with `percentageUnits`, and Review binds it to that source again. `undefined` is "not a share
 * request" (the ordinary private parser decides), `null` refuses, and a question asks for the one missing fact.
 */
export type PrivateShare = '25%' | '50%' | '75%' | '100%';
export type PrivateQuestion = 'operation' | 'asset' | 'share' | 'batch' | 'swap-source';
export type SharePending = { readonly kind?: 'deposit' | 'transfer' | 'withdraw' | 'swap'; readonly amount: PrivateShare; readonly asset?: 'SOL' | 'USDC' | 'USDT' | 'BRS' };
export type ShareTurn = { readonly seed: CloakSeed; readonly correction: boolean } | { readonly question: PrivateQuestion; readonly pending?: SharePending };

const PERCENT = /(?<![\d.,])(\d{1,4}(?:[.,]\d+)?)\s*(?:%|por\s*cento|percent\b)/i;
// A share word counts only as the amount: followed by what it is a share of ("half of my SOL", "metade do saldo", "tudo USDC") or closing
// the request ("saque tudo"). "Tudo bem, saque USDC", "maximum privacy", "all set" or "that's all" are not amounts.
const OF = String.raw`(?=\s+(?:of|do|da|de|dos|das|for|para|pra|to|my|meu|minha|meus|minhas|the|o|a|it|isso|disso|SOL|USDC|USDT|BRS|balance|saldo)\b|\s*[.!]?$)`;
const SHARE_WORDS: readonly [RegExp, PrivateShare][] = [
  [new RegExp(String.raw`\b(?:three[\s-]quarters?|tr[eê]s\s+quartos)\b${OF}|(?<![\d/])3\s*\/\s*4(?![\d/])`, 'i'), '75%'],
  [new RegExp(String.raw`\b(?:(?:a|one)\s+quarter|um\s+quarto)\b${OF}|\bquarter\s+of\b|(?<![\d/])1\s*\/\s*4(?![\d/])`, 'i'), '25%'],
  [new RegExp(String.raw`\b(?:half|metade)\b${OF}`, 'i'), '50%'],
  [new RegExp(String.raw`(?<!\b(?:that['’]?s|that\s+is|is|é|só|only)\s)\b(?:all|everything|tudo|max(?:imum)?|m[aá]ximo)\b${OF}|\b(?:entire|whole|full)\s+(?:balance|amount)\b|\b(?:saldo|valor)\s+(?:inteiro|total|todo)\b|\btod[oa]\s+(?:o\s+|a\s+)?(?:meu|minha|saldo)\b`, 'i'), '100%'],
];
const SINGLE: readonly NonNullable<SharePending['kind']>[] = ['deposit', 'transfer', 'withdraw', 'swap'];
const SHARE_BLOCKED = /\b(?:ethereum|base|arbitrum|polygon|bridge|ponte|borrow|lend|stake|staking|bitcoin|eth|btc|bonk|cancel|cancelar|don['’]t|n[ãa]o|never|nunca|public(?:ly)?|p[úu]blic[oa]|schedule|agend\w*|every|tod[oa]s?\s+(?:os\s+dias|semana|m[eê]s)|daily|weekly|monthly|semanal|mensal|di[aá]ri[oa])\b/i;
const BATCH_WORDS = /\b(?:payroll|batch|lote|folha|suppliers|fornecedores|team|equipe|recipients|destinat[aá]rios)\b/i;
// A correction names the change: a correction verb first ("use 25%", "mude para 100%"), or the share alone ("metade", "actually 75%").
// "Tudo bem", "All good" or "set max slippage" are not amounts.
const CORRECTION = /^(?:(?:ok|okay|então|entao|then|na verdade|actually|instead|em vez disso|melhor|agora|now|please|por favor)[,!.]?\s+)*(?:use|usar|usa|mude|mudar|muda|change|alter[ae]?|make\s+(?:it|that)|set|pode\s+ser|can\s+be|coloque|ponha|deixe|corrij\w*|switch)\b/i;
const SHARE_ONLY = /^(?:(?:ok|okay|então|entao|then|na verdade|actually|instead|em vez disso)[,!.]?\s+)?(?:(?:25|50|75|100)\s*(?:%|por\s*cento|percent)|half|metade|(?:a|one)\s+quarter|um\s+quarto|three[\s-]quarters?|tr[eê]s\s+quartos|tudo|all|everything|max(?:imum)?|m[aá]ximo)(?:\s+(?:of\s+it|disso|(?:of\s+)?(?:my|the)\s+balance|do\s+(?:meu\s+)?saldo|do\s+valor))?[.!]?$/i;
const NOT_AMOUNT = /\b(?:recipient|destinat[aá]rio|address|endere[çc]o)\b/i, NOT_SHARE = /\b(?:slippage|toler[aâ]ncia|tolerance|fees?|taxas?|apy|apr|yield|rendimento)\b/i;

function shareOf(t: string): PrivateShare | 'other' | null {
  const percent = t.match(PERCENT);
  if (percent) {
    const value = Number(percent[1]!.replace(',', '.'));
    return value === 25 || value === 50 || value === 75 || value === 100 ? `${value}%` as PrivateShare : 'other';
  }
  for (const [pattern, share] of SHARE_WORDS) if (pattern.test(t)) return share;
  return null;
}
function namedKinds(t: string) {
  const kinds = new Set<NonNullable<SharePending['kind']>>();
  if (WITHDRAW.test(t)) kinds.add('withdraw');
  if (SWAP.test(t)) kinds.add('swap');
  if (/\b(?:send|pay|transfer\w*|remit|envi\w*|mand(?:ar|e|o)|pag(?:ar|ue|o|a)|transf(?:er|ir|ira|ira)\w*|transfira)\b/i.test(t)) kinds.add('transfer');
  if (/\b(?:deposit\w*|depositar|deposite|dep[óo]sito|top\s+up|shield|adicion\w*|coloc\w*|coloqu\w*|guard\w*)\b/i.test(t)) kinds.add('deposit');
  return kinds;
}
const assetsIn = (t: string) => new Set((t.match(/\b(?:SOL|USDC|USDT|BRS)\b/gi) ?? []).map(symbol => symbol.toUpperCase() as NonNullable<SharePending['asset']>));

export function privateShareTurn(raw: string, prior: CloakSeed | undefined, pending: SharePending | null = null): ShareTurn | null | undefined {
  const turn = shareTurn(raw, prior, pending);
  return turn && 'seed' in turn ? { ...turn, seed: withoutDollars(turn.seed) } : turn;
}
function shareTurn(raw: string, prior: CloakSeed | undefined, pending: SharePending | null): ShareTurn | null | undefined {
  const t = raw.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!t || t.length > 600) return undefined;
  const share = shareOf(t), kinds = namedKinds(t);
  const assets = assetsIn(t);
  // An answer to the question just asked ("USDC", "deposit"): the pending share request continues with it.
  if (!share && pending) {
    const words = t.split(' ').length;
    const asset = t.match(/^(?:(?:em|in|de|do|da|of|o|a|my|meu|minha)\s+)*(SOL|USDC|USDT|BRS)[.!]?$/i)?.[1]?.toUpperCase() as SharePending['asset'] | undefined;
    if (pending.kind && asset) return complete({ ...pending, kind: pending.kind, asset }, t);
    const noun = /\b(?:withdrawal|saque|retirada)\b/i.test(t) ? 'withdraw' : /\b(?:troca|swap)\b/i.test(t) ? 'swap'
      : /\b(?:transfer[eê]ncia|transfer|envio)\b/i.test(t) ? 'transfer' : /\b(?:dep[óo]sito|deposit)\b/i.test(t) ? 'deposit' : null;
    const kind = kinds.size === 1 ? [...kinds][0]! : kinds.size === 0 ? noun : null;
    if (!pending.kind && kind && words <= 4 && !/\d/.test(t)) return complete({ ...pending, kind, ...assets.size === 1 ? { asset: [...assets][0]! } : {} }, t);
    return undefined;
  }
  if (!share || NOT_SHARE.test(t)) return undefined;
  if (share === 'other') return { question: 'share' };
  if (SHARE_BLOCKED.test(t) || GROUPED.test(t) || /[-+]\s*\d/.test(t)) return null;
  // A share is never combined with a token quantity ("half of 10 USDC"): which one was meant is not guessed.
  const rest = t.replace(CLOAK_ADDRESS, ' ').replace(SOLANA_ADDRESS, ' ').replace(PERCENT, ' ').replace(/(?<![\d/])[13]\s*\/\s*4(?![\d/])/g, ' ');
  if (/\d/.test(rest)) return null;
  if (BATCH_WORDS.test(t) || (!kinds.size && prior?.kind === 'batch')) return { question: 'batch' };
  if (kinds.size > 1) return null;
  if (assets.size > 2) return null;
  const kind = kinds.size ? [...kinds][0]! : null;
  if (!kind) {
    if (NOT_AMOUNT.test(t) || !CORRECTION.test(t) && !SHARE_ONLY.test(t)) return undefined;
    // A new destination is never dropped for the old one: an address in a correction is not read as a share.
    if (CLOAK_ADDRESS.test(t) || SOLANA_ADDRESS.test(t) || /\b0x[0-9a-fA-F]{40}\b/.test(t)) return null;
    // "Na verdade, use 25%", "Mude para 100%", "Use half of my balance": the selected step's amount, nothing else of it.
    if (prior && SINGLE.includes(prior.kind as never)) {
      if (prior.next || prior.scheduled) return null;
      const named = assets.size === 1 ? [...assets][0]! : undefined;
      if (assets.size > 1 || (prior.kind === 'swap' && named && named !== 'SOL')) return null;
      return { seed: { ...prior, amount: share, ...named && prior.kind !== 'swap' ? { asset: named } : {} }, correction: true };
    }
    return { question: 'operation', pending: { amount: share, ...assets.size === 1 ? { asset: [...assets][0]! } : {} } };
  }
  return complete({ kind, amount: share, ...assets.size === 1 && kind !== 'swap' ? { asset: [...assets][0]! } : {} }, t, prior, assets);
}

function complete(request: SharePending & { kind: NonNullable<SharePending['kind']> }, t: string, prior?: CloakSeed, assets = assetsIn(t)): ShareTurn | null {
  const { kind, amount } = request;
  const cloak = [...t.matchAll(new RegExp(CLOAK_ADDRESS.source, 'g'))].map(match => match[0]);
  const solana = t.match(SOLANA_ADDRESS)?.[1];
  if (cloak.length > 1 || (t.match(/cloak_/gi) ?? []).length !== cloak.length) return null;
  if (kind === 'swap') {
    // Cloak's private swap sells SOL for public USDC or USDT only.
    // A named USDC or USDT that is not the target ("Swap all my USDT", "troque metade do meu USDC") is a source Cloak cannot sell.
    const target = t.match(/\b(?:por|para|pra|for|to|into|em)\s+(?:(?:my|meu|minha|o|a)\s+)*(USDC|USDT)\b/i)?.[1]?.toUpperCase() as 'USDC' | 'USDT' | undefined;
    const named = [...assets].filter(asset => asset !== 'SOL');
    // BUILD-FLOFI-SOLANA-PRIVACY-001: Cloak offers no BRS swap (in or out): such a request is refused, never read as a SOL→USDC swap,
    // including a BRS named in the earlier message of a pending share ("Use metade do meu BRS" → "troca").
    if (assets.has('BRS') || request.asset === 'BRS') return null;
    if (request.asset && request.asset !== 'SOL' && !assets.size) return { question: 'swap-source' };
    if (/\b(?:USDC|USDT|BRS)\b.*\b(?:por|para|for|to|into|em)\s+SOL\b/i.test(t) || named.length > 1 || (named.length === 1 && named[0] !== target)) return { question: 'swap-source' };
    // Another target ("for JUP", "por BONK") is never read as USDC.
    if (/\b(?:to|into|for|para|pra|por|em)\s+(?:(?:my|meu|minha|o|a)\s+)*(?!USDC\b|USDT\b|SOL\b|public\b|p[úu]blic[oa]\b|wallet\b|carteira\b|balance\b|saldo\b|cloak\b|privacy\b|privacidade\b)[a-z0-9]{2,}\b/i.test(t)) return null;
    if (cloak.length || solana) return null;
    // The selected swap keeps its output unless another is named.
    const same = prior?.kind === 'swap' && !prior.next && !prior.scheduled ? prior : undefined;
    return { seed: { ...same, kind, amount, output: target ?? same?.output ?? 'USDC' }, correction: false };
  }
  if (assets.size > 1) return null;
  if (kind === 'withdraw' && (cloak.length || /\b0x[0-9a-fA-F]{40}\b/.test(t))) return null;
  if (kind !== 'transfer' && cloak.length) return null;
  if (kind !== 'withdraw' && solana) return null;
  const recipient = kind === 'transfer' ? cloak[0] : kind === 'withdraw' ? solana : undefined;
  // The same operation without an asset ("Deposite metade do meu saldo") means the selected step's asset; another asset is never assumed.
  // The same operation as the selected step changes that step's amount (and what the message names), keeping its destination.
  const same = prior?.kind === kind && !prior.next && !prior.scheduled ? prior : undefined;
  const asset = request.asset ?? same?.asset;
  if (!asset) return { question: 'asset', pending: { kind, amount } };
  const destination = recipient ?? same?.recipient ?? (kind === 'withdraw' ? '' : undefined);
  return { seed: { ...same, kind, asset, amount, ...destination !== undefined ? { recipient: destination } : {} }, correction: false };
}

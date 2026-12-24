// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (beta incident "Converta todo o USDC que tenho em ETH"): an amount the user stated RELATIVE to their own
 * wallet balance — "all my USDC", "todo o USDC que tenho", "half my ETH", "metade do meu SOL", "25% of my SOL", "25% do meu SOL".
 *
 * Deterministic and dependency-free. It never produces a number by itself: FloFi still asks its structured amount question, and the balance
 * shortcut (`amount-shortcuts.ts`) answers it from a fresh, consented read of the exact asset in the wallet that would sign — the same path and
 * the same checks as the person pressing 25% · 50% · 75% · Max. Without an authoritative balance nothing is answered and the person types it.
 */
export type RelativeAmount = { readonly kind: 'ALL' } | { readonly kind: 'PERCENT'; readonly percent: string;
    /** "Everything but 50 USDC": what stays in the wallet, in the asset's base units (`walletShare`). Absent: nothing is kept back. */ readonly keep?: string }
  | { readonly kind: 'FRACTION'; readonly numerator: string; readonly denominator: string };

const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
/** Words after "todo/toda" that make it a schedule or a quantity of time, never a balance ("todo dia", "toda semana", "todo mês"). */
const TIME = String.raw`(?:dia|dias|semana|semanas|mes|meses|ano|anos|hora|horas|minuto|minutos|segunda|terca|quarta|quinta|sexta|sabado|domingo|manha|tarde|noite|vez|momento|caso|mundo|lugar)\b`;
/** A written token, folded to compare: "Solana" is SOL, native ETH and WETH remain distinct. */
const tokenKey = (value: string) => { const upper = value.replace(/[.!?,;:]+$/, '').toUpperCase(); return upper === 'SOLANA' ? 'SOL' : upper; };
const TOKEN = String.raw`([a-z$][\w.$]*)`;
/** "todo o USDC (que tenho)", "toda a minha WETH", "todo meu SOL", "todos os meus USDC" (never a schedule: "todo dia", "toda semana"). */
const ALL_PT = new RegExp(String.raw`\b(?:todo|toda|todos|todas)\s+(?:(?:o|a|os|as)\s+)?(?:(?:meu|minha|meus|minhas)\s+)?(?!${TIME})` + TOKEN);
/** "all my USDC", "all of my ETH", "all the USDC I have", "all of the SOL". */
const ALL_EN = new RegExp(String.raw`\ball\s+(?:of\s+)?(?:my|the)\s+(?:(?:available|spendable)\s+)?` + TOKEN);
/** "everything I have", "tudo (o) que (eu) tenho", "my entire/whole balance", "meu saldo inteiro": the asset is named elsewhere in the sentence. */
const ALL_UNNAMED = /\beverything\s+i\s+have\b|\btudo\s+(?:o\s+)?que\s+(?:eu\s+)?tenho\b|\bmy\s+(?:entire|whole|full)\s+(?:balance|stack)\b|\bmeu\s+saldo\s+(?:inteiro|todo|total)\b/;
// Bind a share to its token, not to an amount, price, output, or slippage elsewhere in the message.
const FRACTIONS = {
  half: '50', metade: '50', 'a quarter': '25', 'one quarter': '25', 'um quarto': '25', 'three quarters': '75', 'tres quartos': '75',
  'one fifth': '20', 'a fifth': '20', 'um quinto': '20', 'one eighth': '12.5', 'um oitavo': '12.5',
  'one third': '1/3', 'a third': '1/3', 'um terco': '1/3', 'two thirds': '2/3', 'dois tercos': '2/3',
} as const;
const SHARE = String.raw`(?<![\w.,+/−-])(\d{1,3}(?:[.,]\d+)?\s*(?:%|por\s*cento|percent)|${Object.keys(FRACTIONS).join('|')})(?![\w$])`;
const POSSESSIVE = String.raw`(?:(?:of|do|da|dos|das|de)\s+)?(?:(?:all|tod[ao])\s+(?:(?:o|a)\s+)?)?(?:(?:my|meu|minha|meus|minhas|the|o|a)\s+)?`;
const QUALIFIER = String.raw`(?:(?:available|spendable|disponivel)\s+)?(?:(?:balance|saldo)\s+(?:of|in|de|em)\s+)?`;
const NAMED_SHARE = new RegExp(SHARE + String.raw`\s+` + POSSESSIVE + QUALIFIER + TOKEN);
const OPEN_SHARE = new RegExp(String.raw`^(?:use\s+)?` + SHARE + String.raw`(?:\s+` + POSSESSIVE
  + String.raw`(?:(?:available|spendable)\s+)?(?:balance|saldo(?:\s+disponivel)?))?$`);
function shareOf(value: string): RelativeAmount | null {
  const part = Object.hasOwn(FRACTIONS, value) ? FRACTIONS[value as keyof typeof FRACTIONS] : value.split(/\s*(?:%|por\s*cento|percent)/)[0]!;
  const [numerator, denominator] = part.split('/');
  return denominator ? { kind: 'FRACTION', numerator: numerator!, denominator } : percentageOfBalance(part);
}
const SLIPPAGE_NEAR = /\b(?:slippage|deslizamento|price\s+difference|diferenca\s+de\s+preco)\b/;
/**
 * KAN-40 follow-up (chat "Send all USDC"): words that follow "all"/"max" without being a token ("max slippage", "all networks", "all the way",
 * "o máximo de 1% de slippage" never reaches here: a token starts with a letter).
 */
const NOT_A_TOKEN = new Set(['slippage', 'deslizamento', 'fee', 'fees', 'taxa', 'taxas', 'gas', 'price', 'prices', 'preco', 'precos', 'network', 'networks', 'rede',
  'redes', 'chain', 'chains', 'pool', 'pools', 'position', 'positions', 'posicao', 'posicoes', 'token', 'tokens', 'step', 'steps', 'way', 'time', 'times', 'day', 'days',
  'the', 'my', 'of', 'in', 'on', 'to', 'for', 'and', 'at', 'it', 'that', 'this', 'de', 'do', 'da', 'em', 'na', 'no', 'para', 'por', 'que', 'e', 'o', 'a', 'difference', 'diferenca',
  'available', 'spendable', 'disponivel', 'apy', 'apr', 'bem', 'certo', 'balance', 'balances', 'saldo', 'saldos', 'transactions', 'history', 'amount', 'value', 'valor']);
/** "send all USDC", "send max USDC", "maximum USDC" (the token right after; "all my/the USDC" is `ALL_EN`). */
const ALL_BARE = new RegExp(String.raw`\b(?:all|max|maximum|maximo|tudo|everything)\s+(?:(?:of|de|do|da)\s+)?(?:(?:my|meu|minha)\s+)?` + TOKEN, 'g');
/** "o máximo de USDC", "o saldo máximo de USDC", "máximo do meu USDC". */
const MAX_PT = new RegExp(String.raw`\b(?:saldo\s+)?maximo\s+(?:de|do|da)\s+(?:(?:meu|minha)\s+)?` + TOKEN);
/**
 * A send whose amount is the whole balance of the asset the request is about ("send everything", "send it all", "send the max", "enviar tudo",
 * "mande todo o saldo", "enviar o saldo máximo"). Bound to a send verb (never a bare "tudo": "tudo bem", "tudo certo"); a token written right after
 * ("enviar tudo de SOL") must be the asked one.
 */
const SEND_ALL = new RegExp(String.raw`\b(?:send|transfer|envi\w*|mand\w*|transfir\w*|transferir)\s+(?:it\s+all|everything|all|(?:the\s+)?max(?:imum)?|(?:o\s+|a\s+)?tudo|todo\s+o\s+saldo|(?:o\s+|meu\s+)?saldo\s+(?:maximo|total|inteiro|todo)|o\s+maximo)(?![\w$])`
  + String.raw`(?:\s+(?:de|do|da|of)\s+(?:(?:meu|minha|my|the|o|a)\s+)?` + TOKEN + ')?');

/**
 * The relative amount the user wrote about `asset` (the token FloFi is asking the amount of), or null. Without `asset`, any token counts (used
 * only to order FloFi's questions, never to answer one). A percentage must be in (0, 100]; anything else is not read as one.
 */
export function relativeAmountIn(raw: string, asset?: string | null): RelativeAmount | null {
  if (typeof raw !== 'string' || raw.length > 2_000) return null;
  const text = fold(raw);
  if (/\b(?:except|excluding|minus|up to|no more than|excepto|exceto|menos|no maximo|ate o limite)\b/.test(text)) return null;
  const about = (written: string | undefined) => !asset || (written !== undefined && tokenKey(written) === tokenKey(asset));
  const share = NAMED_SHARE.exec(text);
  if (share) {
    const token = share[2]!.replace(/[.!?,;:]+$/, '');
    if (NOT_A_TOKEN.has(token) || !about(token) || SLIPPAGE_NEAR.test(text.slice(Math.max(0, share.index - 24), share.index))) return null;
    // Do not turn two alternatives into a choice or a share of a share into a single percentage.
    if (NAMED_SHARE.test(text.slice(share.index + share[0].length)) || new RegExp(SHARE).test(text.slice(0, share.index))) return null;
    return shareOf(share[1]!);
  }
  for (const pattern of [ALL_PT, ALL_EN]) {
    const match = pattern.exec(text);
    if (match && about(match[1])) return { kind: 'ALL' };
  }
  for (const match of text.matchAll(ALL_BARE)) if (!NOT_A_TOKEN.has(match[1]!.replace(/[.!?,;:]+$/, '')) && about(match[1])) return { kind: 'ALL' };
  const maximum = MAX_PT.exec(text);
  if (maximum && !NOT_A_TOKEN.has(maximum[1]!.replace(/[.!?,;:]+$/, '')) && about(maximum[1])) return { kind: 'ALL' };
  const send = SEND_ALL.exec(text);
  if (send && (send[1] === undefined ? !asset || !otherTokenAfter(text, send.index + send[0].length, asset) : !NOT_A_TOKEN.has(send[1].replace(/[.!?,;:]+$/, '')) && about(send[1])))
    return { kind: 'ALL' };
  const named = !asset || new RegExp(String.raw`(?<![\w$])(?:${tokenKey(asset) === 'SOL' ? 'sol|solana' : tokenKey(asset) === 'ETH' ? 'eth|ether' : asset.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![\w$])`).test(text);
  return ALL_UNNAMED.test(text) && named ? { kind: 'ALL' } : null;
}

/** Whether the words right after a send-all phrase name a token other than `asset` ("enviar tudo para ..." names none). */
function otherTokenAfter(text: string, at: number, asset: string): boolean {
  const next = /^\s+([a-z$][\w.$]*)/.exec(text.slice(at));
  if (!next) return false;
  const word = next[1]!.replace(/[.!?,;:]+$/, '');
  return isTokenSymbolLike(word) && tokenKey(word) !== tokenKey(asset);
}
/** A short word written like a ticker FloFi lists (the asked asset's symbol is compared by `tokenKey`); prepositions and plain words are not. */
const KNOWN_SYMBOLS = new Set(['usdc', 'usdt', 'eth', 'weth', 'sol', 'solana', 'wbtc', 'cbbtc', 'btc', 'usdg', 'dai', 'devusdc', 'jup', 'bonk']);
const isTokenSymbolLike = (word: string) => KNOWN_SYMBOLS.has(word.toLowerCase());

function percentageOfBalance(digits: string): RelativeAmount | null {
  const value = digits.replace(',', '.');
  if (!/^\d{1,3}(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const numerator = BigInt(whole + fraction), denominator = 100n * 10n ** BigInt(fraction.length);
  if (!numerator || numerator > denominator) return null;
  return numerator === denominator ? { kind: 'ALL' }
    : { kind: 'PERCENT', percent: value.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') };
}

/** A stand-alone reply has meaning only inside an already grounded, open amount question. */
export function relativeAnswerIn(raw: string, asset: string): RelativeAmount | null {
  const text = fold(raw.trim()).replace(/[!?.]+$/, '').trim();
  if (/^(?:all|everything|(?:the )?max(?:imum)?|tudo|(?:o )?maximo)$/.test(text)) return { kind: 'ALL' };
  if (text.length > 2000) return null;
  if (/^(?:use |transfira )?tudo (?:o )?que (?:eu )?tenho(?: disponivel)?$/.test(text)) return { kind: 'ALL' };
  const percentage = OPEN_SHARE.exec(text);
  if (percentage) return shareOf(percentage[1]!);
  const named = /^(?:use\s+)?(?:all|everything|max(?:imum|imo)?|tudo|tod[ao]s?)\s+(?:(?:of|de|do|da)\s+)?(?:(?:the|o|a)\s+)?(?:(?:my|meu|minha)\s+)?([a-z$][\w.$]*)$/.exec(text)
    ?? new RegExp('^(?:use\\s+)?' + NAMED_SHARE.source + '$').exec(text);
  if (named && tokenKey(named.at(-1)!) === tokenKey(asset)) return relativeAmountIn(text, asset);
  return null;
}

/** The percentage in basis points of a hundred (12.5% → 1250), for integer math; ALL is 10000. */
export function relativeBasisPoints(relative: RelativeAmount): bigint {
  return relativeUnits(10_000n, relative);
}

/** Floor only once, at the smallest token unit. A third cannot be converted to a finite decimal first. */
export function relativeUnits(units: bigint, relative: RelativeAmount): bigint {
  if (relative.kind === 'ALL') return units;
  if (relative.kind === 'FRACTION') return units * BigInt(relative.numerator) / BigInt(relative.denominator);
  const [whole, fraction = ''] = relative.percent.split('.'), share = units * BigInt(whole + fraction) / (100n * 10n ** BigInt(fraction.length));
  if (relative.keep === undefined) return share;
  const kept = BigInt(relative.keep);
  return share > kept ? share - kept : 0n;
}

/** A share of a wallet's balance as an agent types it (`domain/agent-typed.ts`): numbers are plain decimals, a fraction is "3/4". */
export type TypedShare = { readonly kind: 'ALL' } | { readonly kind: 'PERCENT' | 'FRACTION' | 'ALL_EXCEPT'; readonly value: string };
const PLAIN = /^(?:0|[1-9]\d{0,30})(?:\.\d{1,30})?$/;
/** 100 minus a percentage, exactly; null when nothing is left. */
function restOfHundred(percent: string): string | null {
  const [whole, fraction = ''] = percent.split('.'), scale = 10n ** BigInt(fraction.length), left = 100n * scale - BigInt(whole + fraction);
  if (left <= 0n) return null;
  const digits = left.toString().padStart(fraction.length + 1, '0'), at = digits.length - fraction.length;
  return `${digits.slice(0, at)}${fraction ? `.${digits.slice(at)}` : ''}`;
}
/**
 * The typed share as FloFi computes it from a balance read, or null when it is no share at all (0%, 150%, 5/4) or keeps back an amount with more decimals than
 * the asset has. "Everything but 25%" is 75%; "everything but 50" needs the asset's decimals, because what is kept is an amount of it. It holds no balance.
 */
export function walletShare(share: TypedShare, decimals: number): RelativeAmount | null {
  if (share.kind === 'ALL') return { kind: 'ALL' };
  const value = share.value.trim();
  if (share.kind === 'PERCENT') return percentageOfBalance(value.replace(/\s*%$/, ''));
  if (share.kind === 'FRACTION') {
    const parts = /^([1-9]\d{0,8})\s*\/\s*([1-9]\d{0,8})$/.exec(value);
    if (!parts || BigInt(parts[1]!) > BigInt(parts[2]!)) return null;
    return BigInt(parts[1]!) === BigInt(parts[2]!) ? { kind: 'ALL' } : { kind: 'FRACTION', numerator: parts[1]!, denominator: parts[2]! };
  }
  if (value.endsWith('%')) {
    const kept = value.slice(0, -1).trim(), rest = PLAIN.test(kept) ? restOfHundred(kept) : null;
    return rest === null ? null : percentageOfBalance(rest);
  }
  const [whole, fraction = ''] = value.split('.');
  if (!PLAIN.test(value) || fraction.replace(/0+$/, '').length > decimals) return null;
  const units = BigInt(whole + fraction.slice(0, decimals).padEnd(decimals, '0'));
  return units === 0n ? { kind: 'ALL' } : { kind: 'PERCENT', percent: '100', keep: units.toString() };
}

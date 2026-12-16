// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001 (beta incident "Converta todo o USDC que tenho em ETH"): an amount the user stated RELATIVE to their own
 * wallet balance — "all my USDC", "todo o USDC que tenho", "half my ETH", "metade do meu SOL", "25% of my SOL", "25% do meu SOL".
 *
 * Deterministic and dependency-free. It never produces a number by itself: FloFi still asks its structured amount question, and the balance
 * shortcut (`amount-shortcuts.ts`) answers it from a fresh, consented read of the exact asset in the wallet that would sign — the same path and
 * the same checks as the person pressing 25% · 50% · 75% · Max. Without an authoritative balance nothing is answered and the person types it.
 */
export type RelativeAmount = { readonly kind: 'ALL' } | { readonly kind: 'PERCENT'; readonly percent: string };

const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
/** Words after "todo/toda" that make it a schedule or a quantity of time, never a balance ("todo dia", "toda semana", "todo mês"). */
const TIME = String.raw`(?:dia|dias|semana|semanas|mes|meses|ano|anos|hora|horas|minuto|minutos|segunda|terca|quarta|quinta|sexta|sabado|domingo|manha|tarde|noite|vez|momento|caso|mundo|lugar)\b`;
/** A written token, folded to compare: "Solana" is SOL, native ETH and WETH remain distinct. */
const tokenKey = (value: string) => { const upper = value.replace(/[.!?,;:]+$/, '').toUpperCase(); return upper === 'SOLANA' ? 'SOL' : upper; };
const TOKEN = String.raw`([a-z$][\w.$]*)`;
/** "todo o USDC (que tenho)", "toda a minha WETH", "todo meu SOL", "todos os meus USDC" (never a schedule: "todo dia", "toda semana"). */
const ALL_PT = new RegExp(String.raw`\b(?:todo|toda|todos|todas)\s+(?:(?:o|a|os|as)\s+)?(?:(?:meu|minha|meus|minhas)\s+)?(?!${TIME})` + TOKEN);
/** "all my USDC", "all of my ETH", "all the USDC I have", "all of the SOL". */
const ALL_EN = new RegExp(String.raw`\ball\s+(?:of\s+)?(?:my|the)\s+` + TOKEN);
/** "everything I have", "tudo (o) que (eu) tenho", "my entire/whole balance", "meu saldo inteiro": the asset is named elsewhere in the sentence. */
const ALL_UNNAMED = /\beverything\s+i\s+have\b|\btudo\s+(?:o\s+)?que\s+(?:eu\s+)?tenho\b|\bmy\s+(?:entire|whole|full)\s+(?:balance|stack)\b|\bmeu\s+saldo\s+(?:inteiro|todo|total)\b/;
const HALF = new RegExp(String.raw`\b(?:half\s+(?:of\s+)?(?:my|the)|metade\s+(?:do|da|dos|das|de)(?:\s+(?:meu|minha|meus|minhas))?)\s+` + TOKEN);
/** "25% of my SOL", "25 por cento do meu SOL"; never a slippage ("slippage 1%", "1% de slippage"). */
const PERCENT = new RegExp(String.raw`(?<![\w.,])(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:%|por\s*cento|percent)\s+(?:(?:of|do|da|dos|das|de)\s+)?(?:(?:all|tod[ao])\s+(?:(?:o|a)\s+)?)?(?!(?:slippage|deslizamento|desvio|price|preco|impacto)\b)(?:(?:my|meu|minha|meus|minhas|the|o|a)\s+)?` + TOKEN);
const SLIPPAGE_NEAR = /\b(?:slippage|deslizamento|price\s+difference|diferenca\s+de\s+preco)\b/;
/**
 * KAN-40 follow-up (chat "Send all USDC"): words that follow "all"/"max" without being a token ("max slippage", "all networks", "all the way",
 * "o máximo de 1% de slippage" never reaches here: a token starts with a letter).
 */
const NOT_A_TOKEN = new Set(['slippage', 'deslizamento', 'fee', 'fees', 'taxa', 'taxas', 'gas', 'price', 'prices', 'preco', 'precos', 'network', 'networks', 'rede',
  'redes', 'chain', 'chains', 'pool', 'pools', 'position', 'positions', 'posicao', 'posicoes', 'token', 'tokens', 'step', 'steps', 'way', 'time', 'times', 'day', 'days',
  'the', 'my', 'of', 'in', 'on', 'to', 'for', 'and', 'at', 'it', 'that', 'this', 'de', 'do', 'da', 'em', 'na', 'no', 'para', 'por', 'que', 'e', 'o', 'a', 'difference', 'diferenca',
  'apy', 'apr', 'bem', 'certo', 'balance', 'balances', 'saldo', 'saldos', 'transactions', 'history', 'amount', 'value', 'valor']);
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
  const percent = PERCENT.exec(text);
  if (percent && !NOT_A_TOKEN.has(percent[2]!) && about(percent[2]) && !SLIPPAGE_NEAR.test(text.slice(Math.max(0, percent.index - 24), percent.index))) {
    return percentageOfBalance(percent[1]!);
  }
  if (percent && /\b(?:all|todo|toda)\b/.test(percent[0])) return null;
  const half = HALF.exec(text);
  if (half && about(half[1])) return { kind: 'PERCENT', percent: '50' };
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
  const number = Number(value);
  // Only a fraction's trailing zeros go ("12.50" → "12.5"); a whole number keeps its own ("50" stays 50).
  if (Number.isFinite(number) && number > 0 && number <= 100) return number === 100 ? { kind: 'ALL' }
    : { kind: 'PERCENT', percent: value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value };
  return null;
}

/** A stand-alone reply has meaning only inside an already grounded, open amount question. */
export function relativeAnswerIn(raw: string, asset: string): RelativeAmount | null {
  const text = fold(raw.trim()).replace(/[!?.]+$/, '').trim();
  if (/^(?:all|everything|(?:the )?max(?:imum)?|tudo|(?:o )?maximo)$/.test(text)) return { kind: 'ALL' };
  const percentage = /^(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:%|percent|por cento)$/.exec(text);
  if (percentage) return percentageOfBalance(percentage[1]!);
  const named = /^(?:all|everything|max(?:imum|imo)?|tudo|tod[ao]s?|half|metade|\d+(?:[.,]\d+)?\s*(?:%|percent|por cento))\s+(?:(?:of|de|do|da)\s+)?(?:(?:all|tod[ao])\s+)?(?:(?:the|o|a)\s+)?(?:(?:my|meu|minha)\s+)?([a-z$][\w.$]*)$/.exec(text);
  if (named && tokenKey(named[1]!) === tokenKey(asset)) return relativeAmountIn(text, asset);
  return null;
}

/** The percentage in basis points of a hundred (12.5% → 1250), for integer math; ALL is 10000. */
export function relativeBasisPoints(relative: RelativeAmount): bigint {
  if (relative.kind === 'ALL') return 10_000n;
  const [whole, fraction = ''] = relative.percent.split('.');
  return BigInt(whole!) * 100n + BigInt((fraction + '00').slice(0, 2));
}

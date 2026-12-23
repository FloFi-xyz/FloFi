// SPDX-License-Identifier: AGPL-3.0-only
/**
 * What each purchase or sale of a recurring automation moves, as people write it. "100 USDC no total", "tenho 100 USDC" and "100 USDC por mês" are all of them together, a month of them or what the person
 * has: FloFi never takes one for each purchase, whoever read it, and asks. Pure, on the person's own words.
 */
import { foldText } from './condition-words.ts';

export type AmountWritten = { readonly text: string; readonly digits: string; readonly unit: string;
  /** All of the purchases together, or what the person has: never each one's. */ readonly whole: boolean;
  /** "No máximo 10 USDC": a limit that can be each purchase's or all of them. */ readonly most: boolean;
  /** "100 USDC por semana": each one's only where they are weekly. */ readonly weekly: boolean };
const PERIOD = String.raw`(?:mes|meses|months?|anos?|years?|trimestres?|quarters?)`, PURCHASES = String.raw`(?:compras|parcelas|partes|aportes|pedacos|vezes|purchases|parts|installments?|chunks|buys|times)`;
/** Before an amount. */
const WHOLE_BEFORE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:total(?:\s+(?:de|of|is|e))?|(?:orcamento|verba|teto|saldo|reserva|meta|budget|cap|ceiling|balance|savings|goal|limite\s+total)(?:\s+(?:total|mensal|maxim[oa]|monthly|max))?(?:\s+(?:de|of|is|e))?|` +
  String.raw`(?:tenho|temos|tem|sobr(?:ou|aram)|rest(?:a|am|ou|aram)|have|got)(?:\s+(?:got|so|apenas|somente|uns|umas|cerca\s+de|only|just|about|around|like))*|(?:only|just)\s+have|` +
  String.raw`(?:ate|until|till)\s+(?:(?:eu|i|we)\s+)?(?:have\s+|ter\s+)?(?:complet|som|gast|acab|ating|cheg|junt|acumul|invest|invist|us|spen|reach|hit|bought|buy|accumulat)\w*(?:\s+(?:a|os?|up|all|the))?|` +
  String.raw`(?:divid|split|spread|distribu|repart|parcel)\w*(?:\s+(?:os?|the|my|meus?|up))*|(?:nao|not|sem|without|never|nunca)\s+(?:\S+\s+){0,2}?(?:mais|more|pass\w*|exceed\w*|ultrapass\w*|over)(?:\s+(?:de|do\s+que|que|than))?|no\s+more\s+than|(?:com|with|from|dos|das|todos|all)\s+(?:(?:os|as|the|my|of|meus|minhas)\s+)*(?:os|as|the|my|meus|minhas))\s+$`, 'u');
/** After it. */
const WHOLE_AFTER = new RegExp(String.raw`^\s*,?\s*(?:(?:no|in|em|de|of|ao)\s+total|total|ao\s+todo|overall|altogether|in\s+all|que\s+(?:eu\s+)?(?:tenho|sobr\w+|rest\w+)|(?:that\s+)?(?:i|we)\s+(?:have|own|got)|i've\s+got|` +
  String.raw`(?:por|per|a|ao|every|each|cada|todo|no|neste|nesse|este|esse|this|in\s+a|for\s+the|durante\s+o|um)\s+${PERIOD}|mensa(?:l|is|lmente)|monthly|yearly|anua(?:l|is|lmente)|` +
  String.raw`(?:em|in|over|for|por|durante|during|within|ao\s+longo\s+d[eo]s?|n[oa]s|across)\s+(?:the\s+)?(?:next\s+|proxim[oa]s\s+)?\d+\s*(?:x|dias?|days?|semanas?|weeks?|${PERIOD}|${PURCHASES})|(?:em|in|into)\s+(?:varias\s+|several\s+|some\s+)?${PURCHASES}|` +
  String.raw`parad[oa]s?|disponive(?:l|is)|sobrando|livres?|guardad[oa]s?|available|left|spare|saved|sitting|idle)(?![\p{L}\p{N}])`, 'u');
const MOST_BEFORE = /(?<![\p{L}\p{N}])(?:(?:no\s+)?maximo(?:\s+de)?|max(?:imum)?(?:\s+of)?|at\s+most|limit\w*(?:\s+(?:de|of|to|em))?)\s+$/u;
/** "10 USDC, max slippage 1%" is no limit of the amount. */
const MOST_AFTER = /^\s*(?:no\s+maximo|max(?:imo|imum)?(?!\s*(?:de\s+)?(?:\d|slippage|derrapagem|price|diferen)))(?![\p{L}\p{N}])/u;
const WEEKLY_AFTER = /^\s*,?\s*(?:(?:por|per|a|cada|every|each|toda)\s+(?:semana|week)|semana(?:l|is|lmente)|weekly)(?![\p{L}\p{N}])/u;
/** Every amount in one of these units a message writes, and what each of them is. */
export function amountsWritten(message: string, units: readonly string[]): readonly AmountWritten[] {
  const text = foldText(message), found = [...message.matchAll(new RegExp(String.raw`(?<![\p{L}\p{N}.,$])(\d+(?:[.,]\d+)*)\s*(${units.join('|')})(?![\p{L}])`, 'giu'))];
  return found.map(match => { const before = text.slice(0, match.index), after = text.slice(match.index + match[0].length);
    return { text: match[0], digits: match[1]!, unit: match[2]!.toUpperCase(), whole: WHOLE_BEFORE.test(before) || WHOLE_AFTER.test(after), most: MOST_BEFORE.test(before) || MOST_AFTER.test(after), weekly: WEEKLY_AFTER.test(after) }; });
}
/** A message that puts one amount in the place of another ("5 instead of 10 USDC", "de 10 para 5 USDC"), with only the new one; any other message as it is. */
export function amountMoved(message: string, units: readonly string[]): string {
  const n = String.raw`(\d+(?:[.,]\d+)?)(?:\s*(${units.join('|')})(?![\p{L}]))?`, one = (value: string, unit: string | undefined, whole: string) => unit ? `${value} ${unit}` : whole;
  return message.replace(new RegExp(String.raw`(?<![\p{L}\p{N}.,$])${n}\s*,?\s+(?:instead\s+of|rather\s+than|em\s+vez\s+d[eoa]s?|ao\s+inv[ée]s\s+d[eoa]s?|no\s+lugar\s+d[eoa]s?)\s+(?:os\s+|the\s+)?${n}(?![\p{L}\p{N}:%]|[.,]\d)`, 'iu'), (whole, to: string, unit: string | undefined, _from: string, other: string | undefined) => one(to, unit ?? other, whole))
    .replace(new RegExp(String.raw`(?<![\p{L}\p{N}])(?:from|d[eo]s?)\s+${n}\s+(?:to|para|pra|por)\s+${n}(?![\p{L}\p{N}:%]|[.,]\d)`, 'iu'), (whole, _from: string, other: string | undefined, to: string, unit: string | undefined) => one(to, unit ?? other, whole));
}

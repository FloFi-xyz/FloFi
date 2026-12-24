// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): the ONE reading of a request about the person's Guardians, for the web chat and Telegram. "Show my active Guardians", "pause all my
 * liquidity Guardians", "change my liquidation alert to 1.8", "notify me when my pool goes out of range", "e o histórico dele?".
 *
 * It is not a list of sentences: `guardian-words.ts` turns the words into a closed vocabulary, and each operation says which of those words it can hold. A word that is not in the vocabulary, or
 * that the operation cannot hold, and the message is another reader's. So it answers null for a token's price ("monitor BONK", "watch ETH every day at 9am"), what a Guardian is,
 * "is any position at risk?" (the portfolio), balances, orders, "pause my automations", market questions, and two requests in one message.
 *
 * What it returns is closed: an operation, kinds, networks, protocols, symbols and places in the list just shown, and the person's own numbers in `draft`. Never their words, an address or a name, so it
 * may be stored and compared. The numbers are their owner's own: they stay out of logs and are never sent outside of FloFi. It changes nothing: every change is confirmed by its owner on a card.
 *
 * Pure: no network, clock or wallet.
 */
import type { GuardianType } from '../automations/guardian.ts';
import type { Language } from '../i18n/language.ts';
import { conditional as waits, guardianEditRequest, guardianRequest, namesMany, type GuardianSaid } from './guardian-authoring.ts';
import type { GuardianPrepareAsk, GuardianSet, GuardianWhich } from './guardian-spec.ts';
import { guardianWords, hasWord as has, saysOwn, wordsOfKind as of, type Figure, type GuardianText, type GuardianWord } from './guardian-words.ts';
import type { PortfolioNetwork, PortfolioProtocol, PortfolioUnread } from './portfolio-intent.ts';

export const GUARDIAN_OPS = Object.freeze(['LIST', 'ATTENTION', 'STATUS', 'HISTORY', 'CREATE', 'EDIT', 'PAUSE', 'RESUME', 'DELETE', 'PREPARE'] as const);
export type GuardianOp = (typeof GUARDIAN_OPS)[number];
/** The Guardians this conversation showed last, in the order they were numbered. `focus`: the one shown on its own since. `types`: their kinds, when they are known. */
export type GuardianContext = { readonly last?: { readonly ids: readonly string[]; readonly focus?: string; readonly types?: readonly GuardianType[] } | null; readonly language?: Language };
export type GuardianIntent = {
  readonly op: GuardianOp;
  readonly types?: readonly GuardianType[]; readonly networks?: readonly PortfolioNetwork[]; readonly protocols?: readonly PortfolioProtocol[]; /** Symbols in capitals; two for a pool. */ readonly assets?: readonly string[];
  /** Every one that matches ("all", "every", a plural), so FloFi does not ask which. */ readonly all?: true;
  /** Places in the list just shown, from 1. One it does not have is still here, for FloFi to say so. */ readonly ordinals?: readonly number[];
  /** "My active Guardians", "the paused ones". */ readonly state?: 'ACTIVE' | 'PAUSED'; /** HISTORY: the last so many days. */ readonly days?: number;
  /** "Monitor my pools and show me which ones need attention": both. */ readonly also?: 'ATTENTION';
  /** A protocol or a network FloFi does not read, by FloFi's name for it. */ readonly unread?: PortfolioUnread;
  /** It is about what was shown last ("pause it", "the second one"). Without `ordinals` or `all`, that is the one in focus, or the only one. */ readonly followUp: boolean;
  /** CREATE, EDIT and PREPARE: what the words say (`guardian-authoring.ts`). Absent when they only point at a draft already on screen ("create it"). */ readonly draft?: GuardianSaid;
  /** The same of a request a model named in closed fields (`guardian-spec.ts`): there are no words to read again, so what they would say is here. */ readonly called?: GuardianCalledIntent;
};
/** `said`: the new ones. `set`: an edit. `unsaid`: numbers of them that the person did not say. `heard`: the person's words for a number that only the model read, with that number. `open`: what a link holds no place for, for its owner to set in the form. `closed`: they want nothing changed. */
export type GuardianCalledIntent = { readonly said?: readonly GuardianSaid[]; readonly set?: GuardianSet; readonly prepare?: GuardianPrepareAsk; readonly unsaid?: true; readonly heard?: readonly string[]; readonly open?: readonly ('NAME' | 'TELEGRAM' | 'WALLETS')[]; readonly except?: NonNullable<GuardianWhich['except']>;
  readonly alertsOnly?: true; readonly closed?: true };

type Words = readonly GuardianWord[];
type Shown = NonNullable<GuardianContext['last']>;
type Kinds = ReadonlySet<GuardianWord['k']>;
const set = (...names: readonly GuardianWord['k'][]): Kinds => new Set(names);
const only = (words: Words, ...allowed: readonly Kinds[]) => words.every(w => allowed.some(kinds => kinds.has(w.k)));
/** What names Guardians, or what they watch. */
const NAMES = set('GUARD', 'ALERTS', 'KIND', 'FIGURE', 'POSITION', 'DEFI', 'PROTOCOL', 'NETWORK', 'ASSET', 'UNREAD', 'WALLET', 'OWN', 'ALL', 'INDEF', 'AND', 'OR', 'COMMA', 'STOP', 'WANT', 'ACTIVE', 'PAUSED',
  'ONLY', 'OUT', 'NEAR', 'LOSES', 'DEVIATES', 'AVAILABLE', 'MARKET', 'BETTER');
/** What points at the ones just shown. */
const POINTS = set('THIS', 'THEM', 'ORD', 'LAST', 'ONE');
/** The verbs, by which a message is told apart: the first one is what is asked. */
const VERBS = set('PAUSE', 'RESUME', 'DELETE', 'EDIT', 'MAKE', 'ENABLE', 'CREATE', 'WATCH', 'TELL', 'PREPARE', 'RECIPE', 'SHOW', 'ASK', 'STATUS', 'HISTORY', 'HAPPENED', 'RECENT', 'QUIET');
/** What an edit of the Guardian just shown may be made of: nothing that names another thing ("change the borrow to 3", "make it USDT"). */
const CHANGES = set('EDIT', 'MAKE', 'THIS', 'ORD', 'LAST', 'TO', 'BY', 'NUM', 'TIME', 'HOLD', 'EVERY', 'COOL', 'WHEN', 'CMP', 'AND', 'COMMA', 'STOP', 'ONLY', 'WANT', 'LEVEL', 'TELL', 'WATCH', 'QUIET', 'PREPARE',
  'RECIPE', 'SLIPPAGE', 'EACHSIDE', 'SAMEWIDTH', 'RECOVER', 'GUARD');
/** The parts of a Guardian a change sets. */
const SETS = ['NUM', 'TIME', 'HOLD', 'EVERY', 'COOL', 'WHEN', 'QUIET', 'TELL', 'WATCH', 'PREPARE', 'RECIPE', 'RECOVER'] as const;
/** When, how often and how to tell: said by themselves ("only on weekdays"), they are of the Guardian just shown. */
const MANNERS = set('TELL', 'COOL', 'EVERY', 'WHEN', 'RECOVER', 'IF', 'ONLY', 'THIS', 'AND', 'COMMA', 'STOP', 'WANT', 'TO');
const TYPES_OF: Readonly<Partial<Record<Figure, GuardianType>>> = { HEALTH: 'LENDING', LTV: 'LENDING', LIQUIDATION: 'LENDING', COLLATERAL: 'LENDING', DEBT: 'LENDING', BORROW_RATE: 'LENDING',
  SUPPLY_RATE: 'YIELD', APY: 'YIELD', APY_BASE: 'YIELD', APY_REWARD: 'YIELD', FEES: 'REWARDS', PEG: 'STABLECOIN', EDGE: 'LIQUIDITY' };
const SHOWN_FIGURES: ReadonlySet<Figure> = new Set(['HEALTH', 'LTV', 'LIQUIDATION', 'PEG', 'EDGE', 'APY']);
const MUTATES: ReadonlySet<GuardianOp> = new Set(['PAUSE', 'RESUME', 'DELETE', 'EDIT']), DRAFTS: ReadonlySet<GuardianOp> = new Set(['CREATE', 'EDIT', 'PREPARE']);
const word = (list: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${list})(?![\p{L}\p{N}])`, 'iu'), first = (list: string) => new RegExp(String.raw`^\W*(?:${list})(?![\p{L}\p{N}])`, 'iu');
/** A form for what may still happen ("goes", "sair", "estiver"): "tell me if my pool is out of range" asks how it is now, and "if it goes" asks to be told later. */
const LATER = word('goes?|gets?|leaves?|exits?|falls?|drops?|moves?|comes?|becomes?|loses?|rises?|breaks?|trades?|ever|starts?|when|whenever|once|as soon as|'
  + 'sai[ar]?|sairem|saiam|fi(?:car|que)(?:em)?|estiver(?:em)?|esteja|cair(?:em)?|subir(?:em)?|passar(?:em)?|perder(?:em)?|entrar|aproximar|chegar(?:em)?|houver|tiver|quando|assim que|sempre que|caso');
/** How the thing to be told about follows "notify me", when no "if" does. */
const ABOUT_IT = first('about|of|on|for|before|with|in case of|if|when|sobre|de|d[aeo]s?|em caso de|antes|com|para|se|quando');
/** How a short question about the list just shown begins: "and the pools?", "only the paused ones", "na Base?". A name alone may be the answer to something else. */
const FRAGMENT = first('and|e|or|ou|only|just|s[oó]|somente|apenas|on|in|for|na|no|nas|nos|em|da|do|das|dos|what about|how about|que tal|the|os|as|which|quais');
/** Asks for an explanation. */
const EXPLAINS = word('explain|describe|about|expli\\w+|descrev\\w+|sobre');

const watches = (words: Words) => of(words, 'WATCH').some(w => w.form === 'VERB'), monitoring = (words: Words) => of(words, 'WATCH').some(w => w.form !== 'VERB');
const measured = (words: Words) => of(words, 'FIGURE').some(w => TYPES_OF[w.figure]), kind = (words: Words, ...types: readonly GuardianType[]) => of(words, 'KIND').some(w => types.includes(w.type));
/** Something only a Guardian is about: a kind of position, one of its figures, or the person's own positions. */
const subject = (words: Words) => has(words, 'KIND', 'POSITION', 'DEFI', 'PROTOCOL', 'UNREAD', 'OUT') || measured(words);
/** Which Guardian a singular one is, by what it watches. */
const subjectOf = (words: Words) => has(words, 'KIND', 'PROTOCOL', 'ASSET', 'POSITION', 'UNREAD') || measured(words);
/** Guardians are named: by their name, or as the alerts or the monitoring of something they watch. */
const named = (words: Words) => has(words, 'GUARD') || (has(words, 'ALERTS') || monitoring(words)) && subject(words);
/** A new one ("a Guardian", "another alert"), not one the person has. */
const fresh = (words: Words) => words.some((w, i) => (w.k === 'GUARD' || w.k === 'ALERTS') && words.slice(0, i).findLast(item => item.k === 'INDEF' || item.k === 'OWN' || item.k === 'THIS')?.k === 'INDEF');
/** "Pause 2": a number that can only be a place in the list. "The $100 one" is not. */
const placed = (w: GuardianWord): boolean => w.k === 'NUM' && w.n.unit === null && w.n.value !== null && /^[1-9]\d?$/.test(w.n.value);
/** The places in the list the words point at. `counted`: a bare number is one too, beside a verb that takes a Guardian. */
function places(words: Words, last: Shown | null, counted: boolean): readonly number[] {
  const size = last?.ids.length ?? 0;
  return [...new Set([...of(words, 'ORD').map(w => w.place), ...has(words, 'LAST') && size ? [size] : [], ...counted ? of(words, 'NUM').filter(placed).map(w => Number(w.n.value)) : []])];
}

/** What is asked. A creation and a change are also checked whole: neither takes another request beside it. */
function opOf(read: GuardianText, last: Shown | null): GuardianOp | null {
  const op = verbOf(read, last);
  return op === 'CREATE' && !creates(read.words) || op === 'EDIT' && !alone(read.words) ? null : op;
}
/** By the first verb, and by whether every other word belongs to it. */
function verbOf({ text, words }: GuardianText, last: Shown | null): GuardianOp | null {
  const verb = words.find((w, i) => VERBS.has(w.k) && !(w.k === 'WATCH' && w.form !== 'VERB' && i > 0)), written = verb ? text.slice(verb.at, verb.end) : '';
  const points = last !== null && has(words, 'THIS', 'THEM', 'ORD', 'LAST', 'ONE'), own = named(words), conditional = waits(words);
  // "Only on weekdays", "check it every 5 minutes", "and tell me when it is over": how the one just shown should tell, or when.
  if (last && has(words, 'COOL', 'EVERY', 'WHEN', 'RECOVER') && only(words, MANNERS)) return 'EDIT';
  /** Right after one Guardian was shown, a bare "pause" is about it; "pause all" and "pause 2" are about the list. */
  const single = last !== null && (last.focus !== undefined || last.ids.length === 1), around = set('AND', 'COMMA', 'STOP', 'WANT', 'GUARD', 'ANYMORE');
  /** The verb and nothing beside it but Guardians, what they watch, or places in the list. `bare`: whether "it", "all" or nothing at all is enough. */
  const manages = (k: GuardianWord['k'], bare = true): boolean => {
    const names = own || has(words, 'ALL') && monitoring(words) || has(words, 'WATCH', 'TELL') && subject(words);
    if (names && only(words, NAMES, POINTS, set(k, 'WATCH', 'TELL', 'ANYMORE', 'LEVEL'))) return true;
    if (!last || !words.every(w => w.k === k || w.k === 'ALL' || POINTS.has(w.k) || around.has(w.k) || placed(w))) return false;
    return places(words, last, true).length > 0 || bare && (points || has(words, 'ALL') || single && words.every(w => w.k === k || w.k === 'STOP'));
  };
  switch (verb?.k) {
    case 'PAUSE': return manages('PAUSE', !/^\W*(?:stop|para|pare|parar|quit)\W*$/i.test(text)) ? 'PAUSE' : null;
    case 'QUIET': return has(words, 'ANYMORE') && (subject(words) || points) && only(words, NAMES, POINTS, set('QUIET', 'ANYMORE')) ? 'PAUSE' : null;
    case 'RESUME': return manages('RESUME') ? 'RESUME' : null;
    // "Cancel", "cancel that" and "discard it" also dismiss what FloFi is asking, so they delete only what they name.
    case 'DELETE': return manages('DELETE', !/cancel|discard|descart/i.test(text)) ? 'DELETE' : null;
    // "Turn on monitoring for my loan" is a new one; "turn on my Aave Guardian" is one they have.
    case 'ENABLE': return conditional || fresh(words) || own && !has(words, 'GUARD') && !words.some((w, i) => w.k === 'ALERTS' && has(words.slice(0, i), 'OWN')) ? 'CREATE' : manages('ENABLE') ? 'RESUME' : null;
    case 'EDIT': case 'MAKE': {
      if (verb.k === 'MAKE' && fresh(words) && !points) return 'CREATE';
      // "Make my Aave Guardian also watch Kamino" is another scope, and a saved Guardian keeps its own.
      if (!conditional && words.some((w, i) => w.k === 'WATCH' && w.form === 'VERB' && words[i - 1]?.k !== 'ONLY' && words[i + 1]?.k !== 'ONLY')) return null;
      const says = has(words, ...SETS) || verb.k === 'EDIT';
      if (own || has(words, 'LEVEL') && subject(words)) return says ? 'EDIT' : null;
      const about = words.every(w => CHANGES.has(w.k) || w.k === 'FIGURE' && SHOWN_FIGURES.has(w.figure)), pointed = has(words, 'THIS', 'ORD', 'LAST') && (conditional || about && says);
      return last && (pointed || about && has(words, 'TO') && has(words, 'NUM', 'TIME')) ? 'EDIT' : null;
    }
    case 'CREATE': {
      if (own || conditional) return 'CREATE';
      // After a list: "create one for my Kamino position", "cria um para minha pool", and "create it", of a draft on screen.
      const another = last !== null && subject(words) && words.some((w, i) => w.k === 'INDEF' && ['OWN', 'ALL'].includes(words[i + 1]?.k ?? ''));
      return another || points && (has(words, 'ONE') || only(words, set('CREATE', 'THIS', 'THEM', 'WANT', 'STOP', 'COMMA'))) ? 'CREATE' : null;
    }
    case 'WATCH': {
      if (verb.form !== 'VERB') return has(words, 'ASK') ? 'LIST' : null;
      // "Don't monitor my pool" is to stop.
      if (words[words.indexOf(verb) - 1]?.k === 'NOT') return of(words, 'NOT').length === 1 && subject(words) && !conditional && only(words, NAMES, POINTS, set('NOT', 'WATCH', 'ANYMORE')) ? 'PAUSE' : null;
      // "Protect my wallet" is about its safety; "protect my loan" asks to watch it.
      return /protect|guard|follow|prote/i.test(written) && !subject(words) || !watched(words) ? null : 'CREATE';
    }
    case 'PREPARE': case 'RECIPE': {
      if (conditional) return 'CREATE';
      return single && words.every(w => w.k === 'PREPARE' || w.k === 'STOP') || prepares(words, points || has(words, 'GUARD', 'ALERTS'), verb.k === 'PREPARE', last !== null) ? 'PREPARE' : null;
    }
    case 'TELL': {
      if (conditional) return ofLater(text, words) ? 'CREATE' : null;
      // "Tell me if anything happens to my loan".
      if (watches(words)) return watched(words) ? 'CREATE' : null;
      if (verb.weak) return shown(text, words, own, points, last);
      // "Notify me about my pool" and "warn me before I get liquidated" ask to be told later; "let me know my health factor" asks for it now.
      if (!ABOUT_IT.test(text.slice(verb.end)) || /know|inform/i.test(written)) return null;
      return watched(words) || (saysOwn(words) || has(words, 'ALL', 'GUARD', 'NEAR')) && has(words, 'FIGURE', 'OUT') ? 'CREATE' : null;
    }
    default: return has(words, 'WANT') && !verb && fresh(words) ? 'CREATE' : conditional ? null : shown(text, words, own, points, last);
  }
}
/** "Tell me if", "I want to know if": later only when the words are of what may happen, or something else in the message watches or prepares. */
const ofLater = (text: string, words: Words) => !of(words, 'TELL').every(w => w.weak) || has(words, 'WATCH', 'PREPARE', 'RECIPE', 'MOVE', 'REACH', 'HOLD', 'TIME', 'WHEN', 'EVERY', 'LOSES', 'DEVIATES') || LATER.test(text);
/** Whether no other request stands beside it ("... and pause my Aave Guardian", "... and show its history"). */
const alone = (words: Words): boolean => !has(words, 'PAUSE', 'RESUME', 'DELETE', 'HISTORY', 'RECENT', 'HAPPENED', 'STATUS', 'ANYMORE', 'DAYS') && (has(words, 'ATTENTION') || !has(words, 'SHOW', 'ASK'));
/** A new one is told by what it watches: never by a place in a list, or by something on a screen this module does not see ("this pool"). */
const creates = (words: Words): boolean => alone(words) && !has(words, 'PAUSED', 'ORD', 'LAST')
  && !words.some((w, i) => w.k === 'THIS' && ['POSITION', 'KIND', 'PROTOCOL', 'WALLET'].includes(words[i + 1]?.k ?? '') && !has(words, 'OWN'));
/** Whether the words after "monitor" are the person's own positions, and not a token, a market or a report every day. */
function watched(words: Words): boolean {
  if (words.some(w => w.k === 'WHEN' && w.items.some(item => item.repeats && item.days?.length === 7))) return false;
  if (has(words, 'POSITION', 'DEFI') || (saysOwn(words) || has(words, 'ALL')) && has(words, 'KIND', 'PROTOCOL', 'UNREAD', 'WALLET', 'PORTFOLIO', 'OUT', 'AVAILABLE', 'FIGURE')) return true;
  // Without "my": stablecoins and idle money are only watched in a wallet, a pool is named by its two assets, and a dollar coin by its peg.
  return kind(words, 'STABLECOIN', 'IDLE') && of(words, 'FIGURE').every(w => w.figure === 'PEG') || kind(words, 'LIQUIDITY') && has(words, 'ASSET') || of(words, 'ASSET').some(w => w.dollar) && of(words, 'FIGURE').some(w => w.figure === 'PEG');
}
/**
 * "Prepare a rebalance": a step only a Guardian prepares, or any of its steps when it is asked of one. An amount makes it an ordinary order. `ofGuardian`: it is asked of one. `said`: with the word
 * "prepare". `listed`: FloFi just showed some.
 */
function prepares(words: Words, ofGuardian: boolean, said: boolean, listed: boolean): boolean {
  const steps = of(words, 'RECIPE').map(w => w.recipe), held = set('PREPARE', 'RECIPE', 'UNTIL', 'NUM', 'EACHSIDE', 'SAMEWIDTH', 'SLIPPAGE', 'KEEP', 'TO', 'CMP', 'BY', 'REACH', 'OTHER');
  if (!only(words, NAMES, POINTS, held) || !listed && has(words, 'ORD', 'LAST') || has(words, 'OTHER') && !steps.includes('MIGRATE')) return false;
  if (of(words, 'NUM').some(w => w.n.unit === 'ASSET' || w.n.unit === 'USD') && !has(words, 'KEEP')) return false;
  // "Prepare it", said of a Guardian in the list, and not of an order it names ("prepare this Aave supply").
  if (ofGuardian && !has(words, 'GUARD', 'ALERTS') && has(words, 'PROTOCOL', 'NETWORK', 'ASSET')) return false;
  if (ofGuardian && said) return true;
  // "Rebalance everything" and "rebalance my USDC" name no pool.
  if (steps.includes('REBALANCE')) return ofGuardian || has(words, 'POSITION', 'PROTOCOL', 'UNREAD') || kind(words, 'LIQUIDITY') || of(words, 'ASSET').some(w => w.symbols.length === 2);
  if (!said) return false;
  return steps.some(step => step === 'REPAY' || step === 'ADD_COLLATERAL') && has(words, 'NUM') || steps.includes('MIGRATE') && has(words, 'BETTER', 'OTHER') || steps.includes('SUPPLY') && (has(words, 'AVAILABLE') || kind(words, 'IDLE'))
    || steps.includes('CONVERT') && kind(words, 'STABLECOIN');
}
/** What is asked to be seen: what needs the person, what happened, one Guardian or the list of them. */
function shown(text: string, words: Words, own: boolean, points: boolean, last: Shown | null): GuardianOp | null {
  const looks = set('SHOW', 'ASK', 'TELL', 'STATUS', 'ATTENTION', 'HISTORY', 'RECENT', 'HAPPENED', 'DAYS', 'SPAN', 'WATCH', 'NUM', 'PORTFOLIO'), guards = of(words, 'GUARD'), alerts = of(words, 'ALERTS');
  if (!only(words, NAMES, POINTS, looks) || watches(words) && !has(words, 'ASK') || has(words, 'NUM') && !(has(words, 'RECENT', 'HISTORY') && of(words, 'NUM').every(placed))) return null;
  /** How they are now, never how they were last week. */
  const before = of(words, 'DAYS').some(w => w.days > 1);
  if (has(words, 'ATTENTION')) return before ? null : 'ATTENTION';
  if (has(words, 'HISTORY', 'HAPPENED', 'RECENT') || guards.length > 0 && alerts.some(w => w.many || has(words, 'DAYS', 'SPAN'))) {
    // Of "the history of the USDC rate" nothing says a Guardian, whatever list is above it.
    const past = set('HISTORY', 'RECENT', 'HAPPENED', 'ALERTS', 'SHOW', 'ASK', 'TELL', 'DAYS', 'SPAN', 'NUM', 'AND', 'COMMA', 'STOP', 'WANT', 'ALL');
    return own || last && only(words, past, POINTS) ? 'HISTORY' : null;
  }
  if (before) return null;
  // "What is a Guardian?" and "explain Guardians" ask for an explanation, and "what is my Guardian watching?" for what it says.
  if (guards.length && has(words, 'ASK') && !has(words, 'OWN', 'ALL', 'THIS', 'ACTIVE', 'PAUSED', 'STATUS', 'WATCH', 'KIND', 'PROTOCOL', 'ASSET', 'ORD', 'LAST')) return null;
  if (guards.some(w => w.many) && EXPLAINS.test(text) && !has(words, 'OWN', 'THIS', 'THEM') && !subject(words)) return null;
  // One Guardian, told by what it watches, by its place or by what is asked of it; anything else is the list.
  const asks = has(words, 'STATUS', 'WATCH', 'ACTIVE', 'PAUSED');
  if (own) {
    const one = guards.length > 0 && !guards.some(w => w.many) && !has(words, 'ALL', 'INDEF') && (asks || points || subjectOf(words) && !has(words, 'ASK'));
    return one || alerts.length > 0 && !guards.length && alerts.every(w => !w.many) && !has(words, 'ASK', 'ALL') ? 'STATUS' : 'LIST';
  }
  if (last && points && !has(words, 'MARKET', 'ASSET', 'OWN') && (has(words, 'ORD', 'LAST') || has(words, 'THIS') && (asks || has(words, 'SHOW'))))
    return subject(words) && !has(words, 'STATUS', 'SHOW') ? null : has(words, 'DAYS', 'SPAN') ? 'HISTORY' : 'STATUS';
  if (monitoring(words) && has(words, 'ASK', 'SHOW')) return 'LIST';
  if (!last) return null;
  const which = set('KIND', 'PROTOCOL', 'NETWORK', 'ACTIVE', 'PAUSED', 'UNREAD'), fragment = words.length <= 6 && FRAGMENT.test(text) && words.some(w => which.has(w.k)) && only(words, which, set('AND', 'OR', 'ONLY', 'ONE', 'THEM', 'COMMA', 'STOP', 'INDEF', 'ASK'));
  return fragment && (!has(words, 'ASK') || has(words, 'ONE', 'THEM')) || has(words, 'SHOW') && has(words, 'THEM', 'ALL') && only(words, set('SHOW', 'THEM', 'ALL', 'STOP')) ? 'LIST' : null;
}

const list = <T,>(items: readonly T[]): readonly T[] | undefined => items.length ? [...new Set(items)] : undefined;
/**
 * The person's request about their Guardians, or null when the message is anything else. `context.last`: the Guardians this conversation showed last, only while they are still what it is about; without
 * it "pause it" and "the second one" mean nothing here.
 */
export function guardianIntent(message: string, context: GuardianContext = {}): GuardianIntent | null {
  const read = guardianWords(message, context.language ?? 'EN'), { words } = read, last = context.last?.ids.length ? context.last : null, op = read.odd || !words.length ? null : opOf(read, last);
  if (!op) return null;
  const pointing = last !== null && has(words, 'THIS', 'THEM', 'ORD', 'LAST', 'ONE'), nameless = !named(words) && !subject(words) && op !== 'CREATE' && op !== 'ATTENTION' || op === 'LIST' && !named(words) && !has(words, 'WATCH');
  const followUp = last !== null && (pointing || nameless), kinds = list([...of(words, 'KIND').map(w => w.type), ...of(words, 'FIGURE').flatMap(w => TYPES_OF[w.figure] ?? []), ...has(words, 'OUT') ? ['LIQUIDITY' as const] : []]);
  let types = kinds, draft: GuardianSaid | undefined;
  /** "Create it", "prepare the second one": about what is on screen, with nothing of its own to say. */
  const pointsOnly = followUp && op !== 'EDIT' && only(words, set('CREATE', 'PREPARE', 'THIS', 'THEM', 'WANT', 'STOP', 'COMMA', 'ORD', 'LAST', 'ONE'));
  if (op === 'EDIT') {
    const said = guardianEditRequest(read, kinds ?? (last?.types?.length === 1 && followUp ? last.types : []));
    // "Change it to 100 USDC" is about a Guardian only when one of those shown counts an asset; anywhere else it is an amount of a workflow.
    if (!said || said.change?.amount?.unit === 'ASSET' && !named(words) && !last?.types?.includes('IDLE')) return null;
    draft = said; types = kinds ?? (said.type ? [said.type] : undefined);
  } else if (DRAFTS.has(op) && !pointsOnly) {
    const request = guardianRequest(read, op === 'PREPARE' && !kinds && followUp ? last?.types ?? [] : [], op === 'PREPARE');
    if (!request || has(words, 'IF') && !request.types.length || op === 'CREATE' && !request.types.length && !has(words, 'GUARD', 'WALLET', 'PORTFOLIO')) return null;
    types = list(request.types); draft = request.said(request.types.length === 1 ? request.types[0]! : null);
  }
  // What a comparison names ("another market on Base") is not where to look, so a request says its own places.
  const where = draft && op !== 'EDIT' ? draft.scope : null, assets = where?.assets ?? [...new Set(of(words, 'ASSET').flatMap(w => w.symbols))], networks = where?.networks ?? [...new Set(of(words, 'NETWORK').flatMap(w => w.networks))].sort();
  const protocols = [...new Set(of(words, 'PROTOCOL').map(w => w.name))], ordinals = places(words, last, MUTATES.has(op) && op !== 'EDIT' || op === 'STATUS');
  // Of a change, the plural of the Guardians; where none is named ("stop monitoring my pools"), of what they watch.
  const guards = [...of(words, 'GUARD'), ...of(words, 'ALERTS')], many = MUTATES.has(op) && guards.length ? guards.some(w => w.many) : namesMany(words), all = has(words, 'ALL', 'DEFI') || op !== 'CREATE' && has(words, 'THEM') || many;
  const [span] = of(words, 'SPAN'), days = of(words, 'DAYS')[0]?.days ?? (span?.minutes ? Math.max(1, Math.ceil(span.minutes / 1_440)) : undefined), [unread] = of(words, 'UNREAD');
  const state = op === 'CREATE' || op === 'STATUS' ? undefined : has(words, 'ACTIVE') ? 'ACTIVE' as const : has(words, 'PAUSED') ? 'PAUSED' as const : undefined;
  return { op, ...types?.length ? { types } : {}, ...networks.length ? { networks } : {}, ...protocols.length ? { protocols } : {}, ...assets.length ? { assets } : {},
    ...all && !ordinals.length && (MUTATES.has(op) || DRAFTS.has(op)) ? { all: true as const } : {}, ...ordinals.length ? { ordinals } : {}, ...state ? { state } : {}, ...op === 'HISTORY' && days ? { days } : {},
    ...op === 'CREATE' && has(words, 'ATTENTION') && has(words, 'SHOW', 'ASK') ? { also: 'ATTENTION' as const } : {}, ...unread ? { unread: unread.unread } : {}, followUp, ...draft ? { draft } : {} };
}

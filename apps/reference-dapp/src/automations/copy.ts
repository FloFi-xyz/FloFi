// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the text of an automation notification (EN/PT), written by FloFi from its own records — never by a model.
 * It states what FloFi observed and what it would prepare, and that nothing is authorized; its only link opens the owner's own
 * Automations workspace (an opaque occurrence id, never an approval secret). A Guardian's alert is written twice, with and without its
 * owner's own figures (`guardianNotice`).
 */
import { automaticResultText, type AutomaticResult } from '../domain/automatic-mode.ts';
import { singleStrategy } from './binding.ts';
import { NETWORKS } from '../engine/strategy-engine';
import type { StrategySpec } from '../engine/strategy-spec';
import type { OccurrenceRecord, RuleRecord } from './store.ts';
import { isPercentCondition } from './trigger.ts';
import { evidenceOf, conditionReport, expressionText, leavesOf, networkName, parseExpression, say } from './expression.ts';
import { depositText, formatWhen, observedLines, swapAssetLabel, tokenLabel, usd as explainUsd } from './explain.ts';
import { allocationWords, guardianMetricText, guardianPredicateText, guardianText, guardianTypeText, guardianValueText, parseGuardian, type Guardian, type GuardianRecipe, type GuardianSubject,
  type GuardianTargetView } from './guardian.ts';
import { guardianReport } from './guardian-evaluator.ts';
import { translate } from '../i18n/translate.ts';
import { planText, runsAsWorkflow } from './plan.ts';
import { supplyOf } from './supply.ts';

export type Language = 'EN' | 'PT';
type Observed = { readonly asset?: string; readonly priceUsd?: string; readonly source?: string; readonly evidence?: string; readonly previousPriceUsd?: string | null;
  readonly code?: string; readonly token?: { readonly mint: string; readonly symbol: string | null } };
const shorten = (text: string) => text.replace(/0x([0-9a-fA-F]{4})[0-9a-fA-F]{32,60}([0-9a-fA-F]{4})(?![0-9a-fA-F])/g, '0x$1…$2');
// CG-008: the same formatting as the workspace (`explain.ts`): a positive price below a cent keeps six significant digits, never "$0.00".
const usdText = explainUsd;
/** The same price with the separators of the conversation's language ("$1,469.55" · "$1.469,55"). */
const inLanguage = (value: string, pt: boolean) => pt ? value.replace(/[.,]/g, mark => mark === '.' ? ',' : '.') : value;
const usd = (value: string, pt: boolean) => inLanguage(usdText(value), pt);
/** What an observation or a condition watches: an asset symbol, or a token by mint (symbol and shortened mint). */
const subject = (value: { readonly asset?: string; readonly token?: { readonly mint: string; readonly symbol: string | null } }) =>
  value.asset === 'TOKEN' && value.token ? tokenLabel(value.token) : value.asset ?? '';
const change = (now: string, before: string | null | undefined, pt: boolean) => {
  if (!before) return '';
  const a = Number(now), b = Number(before);
  if (!(a > 0 && b > 0)) return '';
  const pct = (a - b) / b * 100;
  return ` (${pct >= 0 ? '+' : '−'}${inLanguage(Math.abs(pct).toFixed(2), pt)}%)`;
};
type Traded = { readonly mint: string; readonly symbol: string | null } | null;
const deposit = (s: StrategySpec | null, pt: boolean) => { const supply = supplyOf(s); return supply && `${depositText(inLanguage(supply.amount, pt), supply.asset, NETWORKS[supply.network].label, pt ? 'PT' : 'EN')} ${pt ? '(FUNDOS REAIS)' : '(REAL FUNDS)'}`; };
const action = (s: StrategySpec | null, pt: boolean, token: Traded) => s?.action === 'bridge'
  ? `${inLanguage(s.amount, pt)} ${s.asset} (${s.sourceNetwork}) → ${s.outputAsset} (${s.destinationNetwork}) ${pt ? '(FUNDOS REAIS)' : '(REAL FUNDS)'}` : !s || s.action !== 'swap' ? null
  : `${inLanguage(s.amount, pt)} ${swapAssetLabel(s.inputAsset, token, false)} → ${swapAssetLabel(s.outputAsset, token, false)} ${pt ? 'na' : 'on'} ${NETWORKS[s.network].label}${NETWORKS[s.network].class === 'MAINNET' ? (pt ? ' (FUNDOS REAIS)' : ' (REAL FUNDS)') : ''}`;
const conditionText = (rule: RuleRecord, pt: boolean) => {
  const c = rule.definition.condition;
  if (!c) return '';
  if (!isPercentCondition(c)) return `${subject(c)} ${c.type === 'PRICE_BELOW' ? (pt ? 'abaixo de' : 'below') : (pt ? 'acima de' : 'above')} ${usd(c.threshold, pt)}`;
  return `${subject(c)} ${c.type === 'PERCENT_DROP' ? (pt ? 'cai' : 'falls') : (pt ? 'sobe' : 'rises')} ${inLanguage(c.percent, pt)}% ${pt ? 'desde' : 'from'} ${usd(c.reference, pt)}`;
};
const provenance = (o: Observed, pt: boolean) => `${o.source === 'CHAINLINK' ? 'Chainlink' : o.source === 'COINGECKO' ? (pt ? 'preço de referência da CoinGecko' : 'CoinGecko reference price')
  : o.source === 'FIXTURE' ? (pt ? 'fixture' : 'fixture') : o.source ?? ''}${o.evidence === 'MOCKED' ? ', MOCKED' : ''}`;

/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): one chat may carry the automations of several wallets of a FloFi account, so every
 * notification names the wallet the automation belongs to (shortened) and, when it prepares a trade, its network.
 */
const shortOwner = ({ owner: { address } }: RuleRecord) => address.startsWith('0x') ? `${address.slice(0, 6)}…${address.slice(-4)}` : `${address.slice(0, 4)}…${address.slice(-4)}`;
const walletLine = (rule: RuleRecord, strategy: StrategySpec | null, pt: boolean) => {
  const short = shortOwner(rule);
  const network = strategy && 'network' in strategy ? NETWORKS[strategy.network as keyof typeof NETWORKS]?.label : undefined;
  return `${pt ? 'Carteira' : 'Wallet'}: ${rule.owner.namespace === 'solana' ? 'Solana' : 'EVM'} ${short}${network ? ` · ${pt ? 'Rede' : 'Network'}: ${network}` : ''}`;
};
export const notificationText = (language: Language, rule: RuleRecord, occurrence: OccurrenceRecord): string => notificationReply(language, rule, occurrence).text;
/** At most this many read values in one message; the rest are in the app. */
const NOTIFIED_VALUES = 6;
/** The longest message of an expression rule. A chat cuts a longer one at its end (Telegram at 4,096 characters), which is where it says what is asked of the owner. */
export const NOTIFICATION_MAX = 4_000;
/** What a condition that had to be cut ends with. */
const conditionCut = (language: Language) => language === 'PT' ? '… (veja a condição inteira no FloFi)' : '… (see the whole condition in FloFi)';
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001: what an expression rule's notification says, from its own words and the occurrence's immutable evidence. A figure of the
 * owner's wallet is never written into a chat: the line says it was read and that FloFi shows it. `room`: the characters the rest of the message leaves; read values
 * give way first, then the end of the condition, and the message says that FloFi has the rest.
 */
function conditionLines(language: Language, rule: RuleRecord, occurrence: OccurrenceRecord, room: number): readonly string[] {
  const pt = language === 'PT', expression = parseExpression(rule.definition.expression), evidence = evidenceOf(occurrence.observation);
  if (!expression) return [];
  const condition = `${pt ? 'Condição' : 'Condition'}: ${expressionText(expression, language, rule.timezone)}`, cut = conditionCut(language);
  if (condition.length > room) return [`${condition.slice(0, condition.lastIndexOf(' ', room - cut.length))}${cut}`];
  const lines = (evidence ? observedLines(expression, conditionReport(evidence), language) : []).map(line => `• ${line}`), rest = (n: number) => pt ? `• e mais ${n} no FloFi` : `• and ${n} more in FloFi`;
  const block = (shown: number) => [condition, ...lines.slice(0, shown), ...shown < lines.length ? [rest(lines.length - shown)] : []];
  let shown = Math.min(lines.length, NOTIFIED_VALUES);
  while (shown > 0 && block(shown).join('\n').length > room) shown--;
  const fitted = block(shown);
  return fitted.join('\n').length > room ? [condition] : fitted;
}
/** The notification and how it is set: its heading in bold and, in a daily watch, one monospaced line per price. */
export function notificationReply(language: Language, rule: RuleRecord, occurrence: OccurrenceRecord): { readonly text: string;
  readonly format: { readonly title: string; readonly mono?: readonly string[] } } {
  if (isGuardian(rule)) { const { text, format } = guardianNotice(language, rule, occurrence); return { text, format }; }
  const pt = language === 'PT', name = shorten(rule.name), strategy = singleStrategy(occurrence.strategy), supplied = deposit(strategy, pt), planned = runsAsWorkflow(occurrence.strategy) ? `${planText(occurrence.strategy, language, 'PAYEE')} ${pt ? '(FUNDOS REAIS)' : '(REAL FUNDS)'}` : null, act = planned ?? supplied ?? action(strategy, pt, rule.definition.condition?.asset === 'TOKEN' ? rule.definition.condition.token : rule.definition.token ?? null);
  const footer = pt ? 'Nada está autorizado: abra o FloFi, rode uma nova simulação, revise o Strategy Manifest e assine com a sua própria carteira.'
    : 'Nothing is authorized: open FloFi, run a fresh simulation, review the Strategy Manifest and sign with your own wallet.';
  if (occurrence.kind === 'WATCH') {
    const observed = (occurrence.observation as { assets?: Observed[] } | null)?.assets ?? [], assets = observed.map(a => a.priceUsd
      ? `${subject(a)} ${usd(a.priceUsd, pt)}${change(a.priceUsd, a.previousPriceUsd, pt)}` : `${subject(a)}: ${pt ? 'sem preço agora' : 'no price now'}`);
    const sources = [...new Set(observed.filter(a => a.priceUsd).map(a => provenance(a, pt)))], title = `${pt ? 'Ronda de hoje' : 'Today’s watch'} · ${shortOwner(rule)}`;
    return { text: [title, ...assets, ...sources.length ? [`${pt ? 'Preços' : 'Prices'}: ${sources.join(' · ')}`] : []].join('\n'), format: { title, mono: assets } };
  }
  const title = pt ? `Automação do FloFi “${name}”` : `FloFi automation “${name}”`, lines = [title];
  // What the message ends with: the wallet, what is asked of its owner, and that nothing is authorized. It always fits.
  const ending = [walletLine(rule, planned ? null : strategy, pt), planned ? (pt ? `Para você revisar e assinar: ${planned}` : `For you to review and sign: ${planned}`) : supplied ? `${supplied}?` : act ? (pt ? `Preparar ${act}?` : `Prepare ${act}?`) : (pt ? 'Esta automação só avisa você.' : 'This automation only notifies you.'), ...act ? [footer] : []];
  if (occurrence.kind === 'PRICE' && rule.definition.expression !== undefined) {
    lines[0] += pt ? ': a sua condição foi atingida.' : ': your condition is met.';
    lines.push(...conditionLines(language, rule, occurrence, NOTIFICATION_MAX - [lines[0]!, ...ending].join('\n').length - 1));
  } else if (occurrence.kind === 'PRICE') {
    const o = (occurrence.observation ?? {}) as Observed;
    lines[0] += pt ? `: ${subject(o)} observado em ${usd(o.priceUsd ?? '0', pt)} (${provenance(o, pt)}) — a sua condição “${conditionText(rule, pt)}” foi atingida.`
      : `: ${subject(o)} observed at ${usd(o.priceUsd ?? '0', pt)} (${provenance(o, pt)}) — your condition “${conditionText(rule, pt)}” is met.`;
  } else lines[0] += pt ? ' chegou ao horário agendado.' : ' is due.';
  return { text: [...lines, ...ending].join('\n'), format: { title } };
}
/** ADR-0012: how an automatic run ended. Only the result: no amount, address or balance, which its owner reads in FloFi. The link opens FloFi and approves nothing. */
export function automaticReply(language: Language, result: AutomaticResult, code: string | null): Alert {
  const [what, ...rest] = automaticResultText(result, code, language);
  return message(`${language === 'PT' ? 'Uma automação do FloFi' : 'A FloFi automation'} ${what}`, rest);
}
export const notificationLinkLabel = (language: Language) => language === 'PT' ? 'Abrir no FloFi' : 'Open in FloFi';

// ── BUILD-FLOFI-POSITION-GUARDIAN-001: a Guardian's alert ────────────────────────────────────────────────────────────────────────────────
const storedGuardian = (rule: RuleRecord): unknown => (rule.definition as RuleRecord['definition'] | undefined)?.guardian;
/** Whether a rule is a Guardian, one that this version cannot read included: its message is still a Guardian's, and says nothing it does not know. */
export const isGuardian = (rule: RuleRecord): boolean => storedGuardian(rule) !== undefined;
type Alert = { readonly text: string; readonly format: { readonly title: string } };
const message = (title: string, lines: readonly string[]): Alert => ({ text: [title, ...lines].join('\n'), format: { title } });
/** `prepares`: a workflow can be prepared from this alert, so its button opens the alert itself. */
export type GuardianNotice = Alert & { readonly full: Alert | null; readonly prepares: boolean };
/** The longest message with figures: a notification, not a report. Sealed beside the one without, both stay far inside what the outbox takes. */
export const GUARDIAN_NOTICE_MAX = 1_500;
/** The targets one message names, and the longest condition it repeats; the rest is counted or cut, and is in FloFi. */
const NOTICE_TARGETS = 5, NOTICE_CONDITION = 400;
/** What a recipe does, after "You can prepare a workflow to" (catalog keys, `i18n/pt-guardian-notify.ts`). */
const RECIPE_WORDS: Readonly<Record<GuardianRecipe['kind'], string>> = { REPAY: 'repay part of the debt', ADD_COLLATERAL: 'add collateral', WITHDRAW: 'withdraw the deposit', COLLECT: 'collect the fees',
  EXIT: 'close the position', MIGRATE: 'move the deposit to another market', REBALANCE: 'rebalance the position', CONVERT: 'convert the stablecoin', SUPPLY: 'supply the available balance', COLLECT_BRIDGE: 'collect the fees and send them to Arbitrum as ETH', ALLOCATE: 'rebalance the portfolio' };
/** What a chat turns into a link or a mention by itself. */
const LURE = /[\p{L}\p{N}-]\.\p{L}{2,}|@/u;
/** A token names itself, so its symbol can be a lure: one that is not plain, or that reads like a link, is never repeated in a message of FloFi's. */
const plain = (text: string | null): text is string => text !== null && /^[\p{L}\p{N} $₮%.+/&()-]{1,40}$/u.test(text) && !LURE.test(text);
/** "Aave V3 on Base", "WETH/USDC · Uniswap V3 on Base", "USDC on Base". */
function targetText({ label, asset, protocol, network }: GuardianSubject, language: Language, { scope }: Pick<Guardian, 'scope'>): string {
  if (scope.kind === 'PORTFOLIO') return allocationWords(scope.target.map(item => item.token && !plain(item.token.symbol) ? { ...item, token: { ...item.token, symbol: null } } : item), language);
  const name = plain(label) ? label : asset ? tokenLabel({ mint: asset.slice(asset.indexOf(':') + 1), symbol: null }) : null;
  return `${[name, protocol === name ? null : protocol].filter(Boolean).join(' · ')} ${say(language, 'on', 'na')} ${networkName(network)}`;
}
/** What was read of one target, comparison by comparison: "health factor 1.42", "borrow rate 8.2% (was 5.9%)", "price is out of range". One without a value is left out. */
function observedText(guardian: Guardian, target: GuardianTargetView, language: Language): string {
  const symbol = plain(target.symbol) ? target.symbol : null, texts = target.state === 'LIQUIDATED' ? [say(language, 'liquidated', 'liquidada')] : [];
  for (const p of leavesOf(guardian.expression.root)) {
    const reading = target.readings.find(r => r.id === p.id && r.metric === p.metric);
    if (!reading || reading.value === null) continue;
    const shown = (figure: string) => guardianValueText(p.metric, figure, symbol, language), was = reading.from ? ` (${say(language, 'was', 'era')} ${shown(reading.from)})` : '';
    texts.push(p.metric === 'IN_RANGE' ? guardianPredicateText({ ...p, comparison: reading.value === '0' ? 'LT' : 'GTE' }, language) : `${guardianMetricText(p.metric, language)} ${shown(reading.value)}${was}${p.metric === 'ALLOCATION_DRIFT' && symbol ? ` (${symbol})` : ''}`);
  }
  return [...new Set(texts)].join(' · ');
}
/** The owner's own condition, in their numbers. An amount of the asset itself takes its symbol from the targets when they share one. */
function guardianCondition(guardian: Guardian, targets: readonly GuardianTargetView[], language: Language, timezone: string): string {
  const [first, ...others] = targets, symbol = first && plain(first.symbol) && others.every(target => target.symbol === first.symbol) ? first.symbol : null;
  const text = guardianText(guardian.expression, language, symbol, timezone).replace(/ {2,}/g, ' ').trim();
  return text.length <= NOTICE_CONDITION ? text : `${text.slice(0, text.lastIndexOf(' ', NOTICE_CONDITION))}${conditionCut(language)}`;
}
/** The message with everything in it. `name`: FloFi's own default name holds the token's symbols, so one that is a lure gives way to the type. `where`: the wallet and the time, as in the one without figures. `next`: what the owner can do, or null when the alert is over. */
function guardianFull(language: Language, name: string, guardian: Guardian, targets: readonly GuardianTargetView[], timezone: string, where: readonly string[], next: string | null): Alert {
  const kind = guardianTypeText(guardian.type, language), title = name === kind || LURE.test(name) ? kind : `${kind} “${name}”`, condition = guardianCondition(guardian, targets, language, timezone);
  const rest = (shown: number) => shown < targets.length ? [translate(language, '+{0} in FloFi', String(targets.length - shown))] : [];
  if (next === null) {
    const names = targets.slice(0, NOTICE_TARGETS).map(target => targetText(target, language, guardian));
    return message(title, [translate(language, 'The alert is over: {0}', [names.join(', '), ...rest(names.length)].join(' ')), translate(language, 'Your condition is no longer met: {0}', condition), ...where]);
  }
  const lines = targets.map(target => `${targets.length > 1 ? '• ' : ''}${[targetText(target, language, guardian), observedText(guardian, target, language)].filter(Boolean).join(': ')}`);
  const written = (shown: number) => message(title, [...lines.slice(0, shown), ...rest(shown), translate(language, 'Your condition is met: {0}', condition), ...where, next]);
  let shown = Math.min(targets.length, NOTICE_TARGETS);
  while (shown > 1 && written(shown).text.length > GUARDIAN_NOTICE_MAX) shown--;
  return written(shown);
}
/**
 * Two messages for one alert. The first is for any linked chat: the kind of Guardian, that its condition is met, the wallet, the time and what to do next. It says nothing that is
 * watched, nothing that was read and no number of the owner's, and it leaves out the Guardian's name too, which is free text and often says them. `full` says them all, for a chat
 * its owner lets read the portfolio: `channels/core/delivery.ts` asks whether it still may as it sends, and sends the first one otherwise. `cleared`: the alert is over, and `found` is what the
 * check that ended it found.
 */
export function guardianNotice(language: Language, rule: RuleRecord, occurrence: OccurrenceRecord, event?: 'cleared', found: unknown = rule.lastObservation): GuardianNotice {
  const guardian = parseGuardian(storedGuardian(rule)), report = guardianReport(occurrence.observation), over = event === 'cleared';
  // Of the targets an alert shared, only the ones that check read and found clear are said to be over: another may have been liquidated, closed or left unread since.
  const clear = new Set(over ? guardianReport(found)?.targets.flatMap(target => target.state === 'OPEN' && target.truth === 'FALSE' ? [target.key] : []) : []), targets = (report?.targets ?? []).filter(target => !over || clear.has(target.key));
  // Nothing is prepared for a position that was liquidated, so nothing is offered when the alert is about nothing else.
  const recipe = over || targets.length && targets.every(target => target.state === 'LIQUIDATED') ? null : guardian?.recipe ?? null, details = translate(language, 'Open FloFi to see the details.');
  const at = over ? occurrence.decidedAt ?? occurrence.updatedAt : report ? new Date(report.asOf) : occurrence.dueAt;
  const several = guardian?.scope.kind === 'PORTFOLIO' && guardian.scope.wallets.length > 1 ? guardian.scope.wallets.length : 0;
  const where = [several ? say(language, `Wallets: ${several}`, `Carteiras: ${several}`) : walletLine(rule, null, language === 'PT'), formatWhen(at.toISOString(), rule.timezone, language)];
  const lines = over ? [translate(language, 'The alert is over. Your condition is no longer met.'), ...where]
    : [translate(language, 'Your condition is met.'), ...where, recipe ? translate(language, 'You can prepare a workflow in FloFi.') : details];
  const next = over ? null : recipe ? translate(language, 'You can prepare a workflow to {0}.', translate(language, RECIPE_WORDS[recipe.kind])) : details;
  return { ...message(guardian ? guardianTypeText(guardian.type, language) : 'Guardian', lines), prepares: recipe !== null,
    full: guardian && targets.length ? guardianFull(language, shorten(rule.name), guardian, targets, rule.timezone, where, next) : null };
}
/** The one button of a Guardian's message. */
export const guardianLinkLabel = (language: Language, prepares: boolean): string => prepares ? translate(language, 'Prepare in FloFi') : notificationLinkLabel(language);

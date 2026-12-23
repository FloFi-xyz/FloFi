// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the text of an automation notification (EN/PT), written by FloFi from its own records — never by a model.
 * It states what FloFi observed and what it would prepare, and that nothing is authorized; its only link opens the owner's own
 * Automations workspace (an opaque occurrence id, never an approval secret).
 */
import { singleStrategy } from './binding.ts';
import { NETWORKS } from '../engine/strategy-engine';
import type { StrategySpec } from '../engine/strategy-spec';
import type { OccurrenceRecord, RuleRecord } from './store.ts';
import { isPercentCondition } from './trigger.ts';
import { evidenceOf, conditionReport, expressionText, parseExpression } from './expression.ts';
import { observedLines, swapAssetLabel, tokenLabel, usd as explainUsd } from './explain.ts';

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
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001: what an expression rule's notification says, from its own words and the occurrence's immutable evidence. A figure of the
 * owner's wallet is never written into a chat: the line says it was read and that FloFi shows it. `room`: the characters the rest of the message leaves; read values
 * give way first, then the end of the condition, and the message says that FloFi has the rest.
 */
function conditionLines(language: Language, rule: RuleRecord, occurrence: OccurrenceRecord, room: number): readonly string[] {
  const pt = language === 'PT', expression = parseExpression(rule.definition.expression), evidence = evidenceOf(occurrence.observation);
  if (!expression) return [];
  const condition = `${pt ? 'Condição' : 'Condition'}: ${expressionText(expression, language, rule.timezone)}`, cut = pt ? '… (veja a condição inteira no FloFi)' : '… (see the whole condition in FloFi)';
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
  const pt = language === 'PT', name = shorten(rule.name), strategy = singleStrategy(occurrence.strategy), act = action(strategy, pt, rule.definition.condition?.asset === 'TOKEN' ? rule.definition.condition.token : rule.definition.token ?? null);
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
  const ending = [walletLine(rule, strategy, pt), act ? (pt ? `Preparar ${act}?` : `Prepare ${act}?`) : (pt ? 'Esta automação só avisa você.' : 'This automation only notifies you.'), ...act ? [footer] : []];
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
export const notificationLinkLabel = (language: Language) => language === 'PT' ? 'Abrir no FloFi' : 'Open in FloFi';

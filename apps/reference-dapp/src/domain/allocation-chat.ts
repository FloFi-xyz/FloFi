// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P02, P04, P05, P06): FloFi's answer to what a model asked about the person's own portfolio and a target allocation (`allocation-ask.ts`), from the snapshot the surface read for them.
 * One answer for the web and Telegram. The model is told that it was shown and nothing of what was in it.
 *
 * What it puts on screen changes nothing: a card for each network, whose press asks the server for exactly the swaps it names, and a card for a Guardian, which only its button creates. A chat without wallets gets a link
 * to the same answer in FloFi. Pure: no read, no clock of its own.
 */
import { scheduleText } from '../automations/explain.ts';
import { say } from '../automations/expression.ts';
import { allocationWords, GUARDIAN_LIMITS, ownerKey, type GuardianOwner } from '../automations/guardian.ts';
import { localDay } from '../automations/schedule.ts';
import type { Language } from '../i18n/language.ts';
import { monitorSchedule, type AllocationAsk } from './allocation-ask.ts';
import { allocationLinkPath } from './allocation-link.ts';
import { allocationName, type GuardianCard, type GuardianDraftCard, type GuardianPickCard } from './guardian-card.ts';
import { listedZone } from './listed-zone.ts';
import { measureAllocation, type MeasuredAllocation } from './portfolio-allocation.ts';
import type { Signers } from './financial-intent';
import type { PortfolioReport } from './portfolio-chat.ts';
import { planRebalance, type RebalancePlan } from './portfolio-rebalance.ts';
import { crossingButton, planCrossings } from './rebalance-crossing';
import { ALLOCATION_RECALL, allocationReport, placeLabel, type StrategyPlace } from './portfolio-strategy-text.ts';
import { withAllocations, type PortfolioMemory } from './portfolio-target.ts';
import { DEFAULT_SLIPPAGE_BPS } from './slippage-policy.ts';

export type AllocationAnswer = { /** BUILD-FLOFI-UFA-008: the bridges their owner can allow for what no swap solves, each a button. */ readonly options: readonly string[]; readonly text: string; readonly recall: string; readonly cards: readonly GuardianCard[]; readonly link: { readonly label: string; readonly path: string } | null; readonly memory: PortfolioMemory };
export type AllocationGiven = { readonly report: PortfolioReport; readonly memory: PortfolioMemory | null | undefined; readonly language: Language; readonly place: StrategyPlace; readonly timezone: string; readonly now: number;
  /** The wallets that sign on this page. Absent: nothing moves between networks from here. */ readonly signers?: Signers };

/** One button for each wallet and network with something to swap. Native bitcoin has none: nothing there is a swap. The server refuses a plan of balances read long ago, whatever the age of their prices. */
function placesCard(plan: RebalancePlan, { readAt }: MeasuredAllocation, language: Language): GuardianPickCard | null {
  const items = plan.places.flatMap((place): GuardianPickCard['items'] => place.wallet.namespace === 'bip122' ? [] : [{ ...placeLabel(place, language), then: { op: 'PREPARE', owner: { namespace: place.wallet.namespace, address: place.wallet.address },
    request: { from: 'ALLOCATION', network: place.network, observedAt: readAt, swaps: place.swaps.map(({ from, to, units }) => ({ sell: from.key, buy: to.key, units: units.toString() })) } } }]);
  return items.length ? { kind: 'PICK', items } : null;
}
/** The wallets of a report a Guardian can watch: proven, and of a network whose rules live in a wallet. In the order a stored one keeps them. */
const watchable = ({ snapshot }: PortfolioReport): readonly GuardianOwner[] => snapshot.wallets.flatMap(({ namespace, address, verified }) => verified && namespace !== 'bip122' ? [{ namespace, address: namespace === 'eip155' ? address.toLowerCase() : address }] : []).sort((a, b) => ownerKey(a) < ownerKey(b) ? -1 : 1);
/** When it would look: the clock of the person's device, and today's day of the month when they named none. */
const monitorWhen = (monitor: NonNullable<AllocationAsk['monitor']>, timezone: string, now: number) => { const zone = listedZone(timezone) ?? 'UTC'; return { schedule: monitorSchedule(monitor, Number(localDay(now, zone).slice(8))), timezone: zone }; };
/** What a Guardian of this ask would be, for its owner to check and create. */
function monitorCard({ target, only, monitor }: AllocationAsk, wallets: readonly GuardianOwner[], { language, timezone, now }: AllocationGiven): GuardianDraftCard {
  const words = allocationWords(target, language), scope = { kind: 'PORTFOLIO' as const, wallets, target, only: only === true };
  return { kind: 'DRAFT', whole: scope, wholeName: words.slice(0, 120), places: [], wallets: wallets.slice(0, 1), starts: [...monitor!.guessed ? ['is:c1'] : [], ...monitor!.monthDay || monitor!.frequency !== 'MONTHLY' ? [] : ['day'], ...monitor!.notifyOnly ? [] : ['slippage']],
    settings: { name: allocationName(target, language), type: 'ALLOCATION', mode: monitor!.notifyOnly ? 'NOTIFY' : 'PREPARE', scope, cooldownMinutes: 1_440, recovery: false, recipe: monitor!.notifyOnly ? null : { kind: 'ALLOCATE', slippageBps: DEFAULT_SLIPPAGE_BPS },
      expression: { version: 1, checkEveryMinutes: 1_440, root: { op: 'IS', id: 'c1', metric: 'ALLOCATION_DRIFT', comparison: 'GT', value: monitor!.drift } }, ...monitorWhen(monitor!, timezone, now), telegram: monitor!.telegram !== false } };
}
export function allocationAnswer(ask: AllocationAsk, given: AllocationGiven): AllocationAnswer {
  const { report, language, place } = given, { memory, kept: [kept] } = withAllocations(given.memory, [ask.target]), { id } = kept!;
  const path = place === 'TELEGRAM' && ask.op !== 'COMPARE' ? allocationLinkPath(ask) : null, link = path ? { label: ask.op === 'MONITOR' ? say(language, 'Create in FloFi', 'Criar no FloFi') : say(language, 'Prepare in FloFi', 'Preparar no FloFi'), path } : null;
  if (ask.op === 'MONITOR') {
    const every = watchable(report), wallets = every.slice(0, GUARDIAN_LIMITS.wallets), native = report.snapshot.rows.some(row => row.network === 'bitcoin' && row.units !== null && !/^0+$/.test(row.units)), words = allocationWords(ask.target, language), { drift } = ask.monitor!;
    const text = [place === 'WEB' ? say(language, 'Review it before you create it.', 'Revise antes de criar.') : say(language, `Allocation ${id}: ${words}. ${scheduleText(monitorWhen(ask.monitor!, given.timezone, given.now), language)}, you are told if an asset is more than ${drift} points away${ask.monitor!.guessed ? ' (a starting point)' : ''}.`, `Alocação ${id}: ${words}. ${scheduleText(monitorWhen(ask.monitor!, given.timezone, given.now), language)}, você recebe um aviso se um ativo passar de ${drift.replace('.', ',')} pontos de diferença${ask.monitor!.guessed ? ' (um ponto de partida)' : ''}.`),
      ...every.length > wallets.length ? [say(language, `A Guardian watches at most ${GUARDIAN_LIMITS.wallets} wallets, and you have ${every.length}: choose which.`, `Um Guardian acompanha no máximo ${GUARDIAN_LIMITS.wallets} carteiras, e você tem ${every.length}: escolha quais.`)] : [],
      ...native ? [say(language, 'Your Bitcoin wallet is not watched: a Guardian reads EVM and Solana wallets.', 'Sua carteira Bitcoin não é monitorada: um Guardian lê carteiras EVM e Solana.')] : []].join('\n\n');
    return { text, recall: ALLOCATION_RECALL.MONITOR(id), cards: place === 'WEB' ? [monitorCard(ask, wallets, given)] : [], options: [], link, memory };
  }
  // Beside something that was not read every share is another number, and a swap could go the wrong way: none is planned then, as for a Guardian.
  const measured = measureAllocation([report.snapshot], ask.target, { only: ask.only === true }), plan = measured.gaps.length ? null : planRebalance(measured), swaps = plan !== null && plan.places.length > 0, preparing = ask.op === 'PREPARE', card = plan && preparing && place === 'WEB' ? placesCard(plan, measured, language) : null;
  const across = plan && place === 'WEB' && given.signers ? planCrossings(measured, plan, report.snapshot, given.signers) : null;
  return { text: allocationReport({ id }, measured, plan, language, place, { preparing, known: given.memory?.allocations.some(item => item.id === id) === true, across }), recall: !plan ? ALLOCATION_RECALL.PARTIAL(id) : !preparing ? ALLOCATION_RECALL.SHOWN(id) : swaps || across ? ALLOCATION_RECALL.PREPARE(id) : ALLOCATION_RECALL.NOTHING(id), cards: card ? [card] : [],
    options: preparing && across ? across.crossings.map(item => crossingButton(item, language)) : [], link: preparing && !swaps ? null : link, memory };
}

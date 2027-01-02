// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what FloFi did, as one closed line for each thing: the steps of the plan, the automations it proposes, the cards that wait for a button. The semantic evaluation
 * compares these lines and never the words of a reply, so an answer may be said in any way and an amount, a network, a protocol or a recipient may not change.
 *
 * Two ways of writing the same condition are the same line ("not on Saturday and Sunday" is "Monday to Friday"), because a model may choose either.
 */
import type { AutomationInput } from '../automations/definition';
import { allocationWords } from '../automations/guardian';
import { nodesOf, type Expression, type Leaf, type Predicate, type TreeNode } from '../automations/expression';
import type { AccountCard } from '../domain/account-actions';
import type { AllocationAsk } from '../domain/allocation-ask';
import type { GuardianCard } from '../domain/guardian-card';
import { workflowSteps, type StepDetail } from '../domain/workflow-steps';
import { OWN_CLOCK_ZONE, timeZoneOf } from '../domain/automation-zone';
import { DEVICE_ZONE, OWN_EVM } from './world';
import { assetName } from '../domain/backtest-text';
import { scenariosOf, type BacktestMemory } from '../domain/backtest-scenario';

type Raw = Readonly<Record<string, unknown>>;
const shown = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) : value && typeof value === 'object' && 'symbol' in value ? String((value as { symbol: unknown }).symbol) : '';
const plain = (amount: unknown): string => shown(amount).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const NETWORK: Readonly<Record<string, string>> = { 'Arbitrum One': 'Arbitrum', arbitrum: 'Arbitrum', 'arbitrum-one': 'Arbitrum', base: 'Base', ethereum: 'Ethereum', solana: 'Solana', robinhood: 'Robinhood', 'eip155:8453': 'Base', 'eip155:42161': 'Arbitrum', 'eip155:1': 'Ethereum' };
const net = (value: unknown): string => NETWORK[shown(value)] ?? shown(value);

function step(detail: StepDetail, kind: string, network: string, protocol: string): string {
  const input = ('input' in detail ? detail.input : detail) as Raw, at = net(network);
  const slippage = (value: unknown) => value === undefined || value === null || value === '' ? '' : ` slippage ${shown(value)} bps`;
  switch (detail.type) {
    case 'EVM_SWAP': case 'CATALOG_SWAP': return `SWAP ${plain(detail.amount)} ${detail.from} > ${detail.to} on ${at}${slippage(detail.slippage)}`;
    case 'SOLANA_SWAP': return `SWAP ${plain(input.amount)} ${shown(input.from)} > ${shown(input.to)} on ${at}${slippage(input.slippage)}`;
    case 'TRANSFER': return `TRANSFER ${plain(input.amount)} ${shown(input.asset)} on ${at} to ${shown(input.recipient)}`;
    case 'SOLANA_LENDING': return `${kind} ${plain(detail.details.amount)} ${detail.details.asset.symbol} in ${detail.details.providerLabel} on ${at}`;
    case 'AAVE': case 'AAVE_WITHDRAW': return `${kind} ${plain(input.amount)} ${shown(input.asset)} in Aave V3 on ${at}${typeof input.beneficiary === 'string' && input.beneficiary.startsWith('0x') && input.beneficiary !== OWN_EVM ? ` for ${input.beneficiary}` : ''}`;
    case 'ROUTER': return `BRIDGE ${plain(input.amount)} ${shown(input.token)} from ${net(input.source)} to ${net(input.destination)}${input.recipient ? ` for ${shown(input.recipient)}` : ''}${slippage(input.slippage)}`;
    case 'UNIVERSAL_BRIDGE': { const from = detail.inputSymbol ?? detail.input.inputAsset, to = detail.outputSymbol ?? detail.input.outputAsset; return `BRIDGE ${plain(input.amount)} ${from} from ${net(input.source)} to ${net(input.destination)}${from === to ? '' : ` as ${to}`}${input.recipient ? ` for ${shown(input.recipient)}` : ''}${slippage(input.slippage)}`; }
    default: return `${kind} ${JSON.stringify(input)} ${protocol} on ${at}`;
  }
}
/** The plan's steps in order. */
export const planLines = (...[workflow, context]: Parameters<typeof workflowSteps>): readonly string[] => workflowSteps(workflow, context).map(item => step(item.detail, item.kind, item.network, item.protocol));

// ── Conditions ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const DAYS = [1, 2, 3, 4, 5, 6, 7], DAY = ['', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
const whole = (from: string, to: string) => from === '00:00' && (to === '24:00' || to === '00:00');
const subject = (value: unknown): string => {
  const { asset, token, kind, id, network, protocol, symbol, wallet, networks } = value as Raw;
  return [asset === 'TOKEN' ? `${shown((token as Raw).mint)}@${net((token as Raw).network)}` : asset ?? symbol, kind === 'MARKET' ? id : kind === 'BEST_EXECUTABLE' ? 'best' : '', protocol, network ? net(network) : '', (networks as readonly string[] | undefined)?.map(net).join('+'), wallet].filter(Boolean).join(' ');
};
const leaf = (node: Leaf): string => { const { metric, subject: about, right, comparison, value, reference, days, sinceFirstCheck } = node as unknown as Raw;
  return [metric, about ? subject(about) : '', right ? `against ${subject(right)}` : '', { LT: '<', LTE: '<=', GT: '>', GTE: '>=' }[comparison as Predicate['comparison']], plain(value), reference ? `from ${plain(reference)}` : '', days ? `over ${days} days` : '', sinceFirstCheck ? 'since the first check' : ''].filter(Boolean).join(' '); };
/** One line for one meaning: days that are left out are the days that remain, two ways of nesting are one, and the order of what is joined does not count. */
function tree<L extends Leaf>(node: TreeNode<L>): string {
  if (node.op === 'IS') return leaf(node);
  if (node.op === 'DURING') return `DURING ${[...node.weekdays].sort((a, b) => a - b).map(day => DAY[day]).join(',')}${whole(node.from, node.to) ? '' : ` ${node.from}-${node.to}`}`;
  if (node.op === 'SUSTAINED') return `HOLDS ${node.minutes} (${tree(node.node)})`;
  if (node.op === 'NOT') { const inner = node.node; if (inner.op === 'DURING' && whole(inner.from, inner.to)) return tree({ ...inner, weekdays: DAYS.filter(day => !inner.weekdays.includes(day)) }); return inner.op === 'NOT' ? tree(inner.node) : `NOT (${tree(inner)})`; }
  // What is left joins others: AND or OR, and one inside another of its kind is the same list.
  const joined = (from: TreeNode<L>) => (from as { readonly nodes: readonly TreeNode<L>[] }).nodes, parts = (from: TreeNode<L>): readonly TreeNode<L>[] => from.op === node.op ? joined(from).flatMap(parts) : [from];
  return `${node.op} (${parts(node).map(tree).sort().join('; ')})`;
}
export const expressionLine = <L extends Leaf>({ root }: { readonly root: TreeNode<L> }): string => tree(root);
/** The clock of an automation that has hours, when it is not the person's own: the page's device, or in a chat the zone their form will take. */
const clockLine = (input: AutomationInput, timed: boolean): string => { const zone = timeZoneOf(input); return !timed || zone === DEVICE_ZONE || zone === OWN_CLOCK_ZONE ? '' : ` ${zone}`; };
/** What a purchase depends on, what it buys then and on the other dates, and the capital there is for it. */
const ruleLine = ({ rule, budget }: BacktestMemory['scenarios'][number]): string => rule ? ` WHEN ${rule.metric} ${rule.side} ${rule.value}${rule.days ? ` ${rule.days}D` : ''} ${rule.amount ?? `x${rule.times ?? '1'}`} ELSE ${rule.otherwise} OF ${plain(budget!)}` : '';
/** The recurring purchases a conversation tested, as they were tested: never a figure of the result. */
export const backtestLines = (memory: BacktestMemory): readonly string[] => scenariosOf(memory).map(item => `${item.id} BUY ${assetName(item)} ${plain(item.amount)} ${item.spend} EVERY ${item.schedule.frequency === 'BIWEEKLY' ? '2 WEEKS ' : ''}${DAY[item.schedule.weekday]} ${item.schedule.time} ${item.start}..${item.end}${ruleLine(item)}`);
/** The allocations a conversation holds, by number, then the ones on screen and what they were last tested on: never a figure of a wallet or of a result. */
export const allocationLines = ({ portfolio }: BacktestMemory): readonly string[] => !portfolio ? [] : [...portfolio.allocations.toSorted((a, b) => a.id - b.id).map(({ id, target }) => `#${id} ${allocationWords(target, 'EN')}`), `SHOWN ${portfolio.shown.join(',')}${portfolio.test ? ` TESTED ${portfolio.test.modes.join('+')} ${portfolio.test.start}..${portfolio.test.end}` : ''}`];
const everyLine = ({ frequency, weekday, monthDays, time }: { readonly frequency: string; readonly weekday?: number | null; readonly monthDays?: readonly number[]; readonly time: string }): string => `EVERY ${frequency === 'MONTHLY' ? `MONTH ON ${(monthDays ?? []).join(',')}` : frequency === 'WEEKLY' ? DAY[weekday!] : 'DAY'} ${time}`;
/** What a link of Telegram asks of an allocation, whole. */
export const allocationAskLine = ({ op, target, only, monitor }: AllocationAsk): string => [op, allocationWords(target, 'EN'), only ? 'ONLY' : '', monitor ? `DRIFT ${monitor.drift} ${monitor.frequency}${monitor.notifyOnly ? ' NOTIFY' : ''}` : ''].filter(Boolean).join(' ');
/** How often a condition is checked and for how long it has to hold are part of what was asked, and so is each limit somebody set. */
export function automationLine(input: AutomationInput): string {
  const value = input as unknown as Raw, action = value.action as Raw | null | undefined, schedule = value.schedule as Raw | undefined, condition = value.condition as Raw | undefined, expression = value.expression as Expression | undefined, limits = value.limits as Raw | undefined, watch = (value.assets ?? (value.watch as Raw | undefined)?.assets) as readonly unknown[] | undefined;
  const when = expression ? expressionLine(expression) : condition ? `PRICE ${subject({ asset: condition.asset, token: condition.token })} ${String(condition.type).includes('BELOW') ? '<' : '>'} ${plain(condition.threshold)}` : schedule ? `EVERY ${schedule.frequency === 'BIWEEKLY' ? '2 WEEKS ' : ''}${schedule.frequency === 'WEEKLY' || schedule.frequency === 'BIWEEKLY' ? DAY[Number(schedule.weekday)] ?? String(schedule.weekday) : 'DAY'} ${shown(schedule.time)}` : '';
  const does = action?.kind === 'SUPPLY' ? `DEPOSIT ${shown(action.asset)} ${plain(action.amount)} ${shown(action.protocol)} on ${shown(action.network)}` : action ? `${shown(action.side ?? action.kind)} ${shown(action.asset === 'TOKEN' ? (action.token as Raw).symbol : action.asset)} ${plain(action.amount)} ${shown(action.spend ?? action.quote ?? action.payWith)}`.trim() : value.kind === 'DAILY_WATCH' ? `REPORT ${(watch ?? []).map(item => typeof item === 'string' ? item : subject(item)).join(',')}` : 'ALERT';
  const set = limits ? Object.entries(limits).filter(([key, limit]) => limit !== null && !(key === 'cooldownMinutes' && limit === 0)).map(([key, limit]) => `${key} ${typeof limit === 'object' ? Object.values(limit as Raw).join(' per ') : String(limit)}`) : [];
  return [does, when ? `when ${when}${clockLine(input, Boolean(schedule) || Boolean(expression) && conditionHas(expression!, 'DURING'))}` : '', ...set].filter(Boolean).join(' ');
}
/** Whether a condition has a part of this kind, for a rule that must not lose one. */
export const conditionHas = (expression: Expression, op: 'NOT' | 'DURING' | 'SUSTAINED' | 'AND' | 'OR'): boolean => nodesOf(expression.root).some(node => node.op === op);

// ── Cards that wait for a button ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function guardianLine(card: GuardianCard): string {
  if (card.kind === 'CHANGE') return `${card.change} ${card.chosen.join(',') || `one of ${card.items.map(item => item.id).join(',')}`}`;
  if (card.kind === 'PICK') return `PICK ${card.items.map(item => `${item.then.op} ${'id' in item.then ? item.then.id : 'request' in item.then ? typeof item.then.request === 'object' && item.then.request.from === 'ALLOCATION' ? `ALLOCATION ${item.label}` : JSON.stringify(item.then.request) : ''}`.trim()).join(' | ')}`;
  const { type, mode, expression, scope, recipe, schedule } = card.settings;
  return `${card.kind === 'EDIT' ? `EDIT ${card.id}` : 'CREATE'} ${type} ${mode} when ${expressionLine(expression)}${scope.kind === 'WALLET' && scope.protocols.length ? ` in ${scope.protocols.join(',')}` : ''}${scope.kind === 'PORTFOLIO' ? ` of ${allocationWords(scope.target, 'EN')}${scope.only ? ' ONLY' : ''} in ${scope.wallets.length}` : ''}${schedule ? ` ${everyLine(schedule)}` : ''}${recipe ? ` then ${recipe.kind}` : ''}`;
}
export const accountLine = (card: AccountCard): string => card.kind === 'CONFIRM' ? `CONFIRM ${card.write.op}` : card.kind === 'LIST' ? `LIST ${card.area}` : card.kind === 'PICK' ? `PICK ${card.items.length}` : card.kind === 'PAGE' ? `PAGE ${card.page}` : card.kind === 'FUNDS' ? `FUNDS ${card.amount ?? '?'} ${card.routeId ?? '?'}` : card.kind;

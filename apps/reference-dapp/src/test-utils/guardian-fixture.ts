// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: Guardians as the server answers them, for the tests of every surface that shows them. Invented figures; no test data reaches the product. */
import { guardianPreset, guardianText, targetKey, type GuardianReadingView, type GuardianTargetView, type GuardianType, type GuardianView } from '../automations/guardian.ts';
import { NO_LIMITS } from '../automations/limits.ts';
import type { GuardiansView, OccurrenceView } from '../automations/views.ts';
import type { GuardianRule, GuardianWallet } from '../domain/guardian-view.ts';

/** The same object without these keys, as an older server or a careless browser would send it. */
export const without = <T extends object, K extends keyof T>(value: T, ...keys: readonly K[]): Omit<T, K> => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key as K))) as Omit<T, K>;
export const EVM_A: GuardianWallet = { namespace: 'eip155', address: '0x' + 'a1'.repeat(20) };
export const EVM_B: GuardianWallet = { namespace: 'eip155', address: '0x' + 'b2'.repeat(20) };
export const SOL_A: GuardianWallet = { namespace: 'solana', address: 'So11111111111111111111111111111111111111112' };
export const NOW = '2026-12-23T12:00:00.000Z';
export const minutesAgo = (minutes: number, from = NOW) => new Date(Date.parse(from) - minutes * 60_000).toISOString();
export const guardianId = (letter: string) => `grd_${letter.repeat(26)}`;
export const ruleId = (letter: string) => `aut_${letter.repeat(26)}`;

export const reading = (metric: GuardianReadingView['metric'], value: string | null, truth: GuardianReadingView['truth'] = 'FALSE', more: Partial<GuardianReadingView> = {}): GuardianReadingView =>
  ({ id: 'c1', metric, truth, value, code: null, observedAt: minutesAgo(5), source: 'FLOFI_PORTFOLIO', ...more });
/** An Aave account on Base unless told otherwise. */
export function target(over: Partial<Omit<GuardianTargetView, 'key'>> = {}): GuardianTargetView {
  const subject = { label: 'Aave V3', network: 'base', protocol: 'Aave V3' as string | null, positionId: 'eip155:8453:Aave V3' as string | null, asset: null as string | null, symbol: null as string | null, ...over };
  const readings = over.readings ?? [reading('HEALTH_FACTOR', '1.8204')], truth = over.truth ?? readings[0]?.truth ?? 'UNKNOWN';
  return { state: 'OPEN', alerted: false, ...subject, key: targetKey(subject), readings, truth };
}
export const poolTarget = (over: Partial<Omit<GuardianTargetView, 'key'>> = {}) => target({ label: 'WETH/USDC', protocol: 'Uniswap V3', positionId: 'eip155:8453:Uniswap V3:4021', readings: [reading('IN_RANGE', '1')], ...over });
export const report = (targets: readonly GuardianTargetView[], over: Partial<NonNullable<GuardianView['report']>> = {}): NonNullable<GuardianView['report']> => ({ asOf: minutesAgo(5), scan: 'COMPLETE', code: null, targets, untracked: 0, ...over });
export function guardianView(type: GuardianType = 'LENDING', over: Partial<GuardianView> = {}): GuardianView {
  const preset = guardianPreset(type, { aave: true }), expression = over.expression ?? preset.expression;
  return { id: guardianId('a'), type, mode: 'NOTIFY', scope: { kind: 'WALLET', networks: [], protocols: [], assets: [] }, ...preset, recipe: null, text: { EN: guardianText(expression, 'EN'), PT: guardianText(expression, 'PT') }, report: null, attention: null, ...over };
}
export function guardianRule(owner: GuardianWallet, letter: string, guardian: GuardianView | null, over: Partial<GuardianRule> = {}): GuardianRule {
  return { owner, ruleId: ruleId(letter), name: 'My loan', kind: 'PRICE_TRIGGER', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, version: 1, timezone: 'America/Sao_Paulo', telegramEnabled: true, schedule: null, condition: null, watch: null,
    limits: NO_LIMITS, action: null, source: null, nextEvaluationAt: minutesAgo(-10), lastEvaluationAt: minutesAgo(5), lastOutcome: null, lastObservation: null, armed: null, attention: null, expiresAt: null, createdAt: minutesAgo(600), pending: 0, guardian, ...over };
}
export function guardiansView(rules: readonly GuardianRule[], over: Partial<GuardiansView> = {}): GuardiansView {
  const wallets = [...new Map(rules.map(rule => [`${rule.owner.namespace}:${rule.owner.address}`, rule.owner])).values()];
  return { wallets, rules, pending: [], unread: [], omittedWallets: 0, metrics: ['HEALTH_FACTOR', 'IN_RANGE'], telegramLinked: false, ...over };
}
export const alertOf = (rule: GuardianRule, letter: string, over: Partial<OccurrenceView> = {}): OccurrenceView => ({ occurrenceId: `occ_${letter.repeat(26)}`, ruleId: rule.ruleId, ruleName: rule.name, kind: 'PRICE', state: 'PENDING_OWNER', dueAt: minutesAgo(5),
  expiresAt: minutesAgo(-4_000), action: null, observations: [], outcome: null, decidedAt: null, approval: null, notifications: [], guardian: { targets: rule.guardian?.report?.targets ?? [], prepare: rule.guardian?.recipe?.kind ?? null }, ...over });

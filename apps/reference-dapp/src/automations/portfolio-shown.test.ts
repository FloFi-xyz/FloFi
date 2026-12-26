// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-002 (P05, P09): what a Guardian of several wallets shows to somebody who did not prove all of them. Invented views. */
import { describe, expect, it } from 'vitest';
import { guardianAnswer } from '../domain/guardian-channel';
import { attentionText, groupGuardians, guardianRefs, partialText } from '../domain/guardian-view';
import { GUARDIAN_WALLETS_NOT_PROVEN, shownTo } from './portfolio-shown';
import type { GuardiansView, OccurrenceView, OverviewView, RuleHistoryView, RuleView } from './views';

const A = { namespace: 'eip155' as const, address: `0x${'a'.repeat(40)}` }, B = { namespace: 'solana' as const, address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' }, AT = '2026-12-01T12:00:00.000Z';
const targets = [{ key: 'portfolio', label: '50% BTC, 50% ETH', network: 'portfolio', protocol: null, positionId: null, asset: null, symbol: 'ETH', state: 'OPEN', truth: 'TRUE', alerted: true, readings: [{ id: 'c1', metric: 'ALLOCATION_DRIFT', truth: 'TRUE', value: '31.7', code: null, observedAt: AT }] }];
const rule = (wallets: readonly unknown[], over: Record<string, unknown> = {}): RuleView => ({ ruleId: `aut_${'a'.repeat(26)}`, name: 'Allocation Guardian', kind: 'PRICE_TRIGGER', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', version: 2, timezone: 'UTC', telegramEnabled: true, lastOutcome: 'TRIGGERED', lastEvaluationAt: AT, nextEvaluationAt: '2027-01-01T12:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z', pending: 1,
  guardian: { id: `grd_${'a'.repeat(26)}`, type: 'ALLOCATION', mode: 'PREPARE', scope: { kind: 'PORTFOLIO', wallets, target: [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 5_000 }], only: false }, expression: { version: 1, checkEveryMinutes: 1_440, root: { op: 'IS', id: 'c1', metric: 'ALLOCATION_DRIFT', comparison: 'GT', value: '5' } }, cooldownMinutes: 1_440, recovery: false, recipe: { kind: 'ALLOCATE', slippageBps: 50 },
    schedule: { frequency: 'MONTHLY', weekday: null, time: '12:00', monthDays: [1] }, text: { EN: 'an asset is away', PT: 'um ativo está longe' }, attention: 'PREPARE', report: { asOf: AT, scan: 'COMPLETE', code: null, targets, untracked: 0 }, ...over } }) as unknown as RuleView;
const alert = { occurrenceId: 'occ_1', ruleId: rule([A]).ruleId, dueAt: AT, state: 'PENDING_OWNER', guardian: { targets, prepare: 'ALLOCATE' } } as unknown as OccurrenceView, other = { ...alert, occurrenceId: 'occ_2', ruleId: `aut_${'b'.repeat(26)}`, guardian: undefined } as unknown as OccurrenceView;
const overview = (of: RuleView) => ({ rules: [of], pending: [alert, other], recent: [alert], capabilities: {}, telegram: {} }) as unknown as OverviewView, PRIVATE = /7xKXtg|31\.7|TRIGGERED|occ_1|"PREPARE"[^}]*attention/;

describe('a Guardian of several wallets', () => {
  it('is whole for whoever proved every one of them, however each is written', () => {
    const view = overview(rule([A, B])); expect(shownTo(view, [{ ...A, address: A.address.toUpperCase().replace('0X', '0x') }, B])).toEqual(view); expect(shownTo(overview(rule([A])), [A])).toMatchObject({ pending: [{}, {}] });
  });
  it('says nothing of what it found, and names no other wallet, to whoever proved only one: in the list, in its history, as an answer and as an alert', () => {
    const shown = shownTo(overview(rule([A, B])), [A]); expect(JSON.stringify(shown)).not.toMatch(PRIVATE); expect(shown.pending).toEqual([other]); expect(shown.rules[0]).toMatchObject({ state: 'ACTIVE', guardian: { hidden: true, scope: { wallets: [A] }, attention: null, report: { code: GUARDIAN_WALLETS_NOT_PROVEN, targets: [] } } });
    const history = { rule: rule([A, B]), entries: [{ at: AT, outcome: 'TRIGGERED', targets }], occurrences: [alert], steps: [{ at: AT, outcome: 'AUTOMATION_CREATED' }] } as unknown as RuleHistoryView, told = shownTo(history, [A]); expect(JSON.stringify(told)).not.toMatch(PRIVATE); expect(told.steps).toHaveLength(1);
    expect(JSON.stringify(shownTo(rule([A, B]), [A]))).not.toMatch(PRIVATE); expect(JSON.stringify(shownTo(alert, [A]))).not.toMatch(/31\.7/); expect(JSON.stringify(shownTo({ ...overview(rule([A])), rules: [] }, [A]))).not.toMatch(/31\.7/); for (const value of [null, 7, { approvalUrl: 'x' }]) expect(shownTo(value, [A])).toBe(value);
  });
  it('can still be paused and deleted by them, says why it shows nothing, and keeps why it stopped', () => {
    const { rules } = shownTo(overview(rule([A, B])), [A]), [entry] = groupGuardians({ wallets: [A], rules: rules.map(item => ({ ...item, owner: A })), pending: [], unread: [], omittedWallets: 0, metrics: [], telegramLinked: false } as unknown as GuardiansView);
    expect(partialText(entry!, 'EN')).toBe('It also covers wallets that are not connected here, so nothing it found is shown.'); expect(partialText(entry!, 'PT')).toContain('não estão conectadas aqui'); expect([guardianRefs(entry!, 'PAUSE'), guardianRefs(entry!, 'DELETE')].map(refs => refs.length)).toEqual([1, 1]);
    // An edit from here would save it without the wallets it does not show.
    expect(guardianRefs(entry!, 'EDIT')).toEqual([]);
    const left = shownTo({ ...rule([A, B], { attention: 'REVOKED' }), state: 'PAUSED', lastOutcome: 'GUARDIAN_WALLET_REVOKED' } as RuleView, [A]); expect(left).toMatchObject({ lastOutcome: 'GUARDIAN_WALLET_REVOKED', guardian: { attention: 'REVOKED' } }); for (const guardian of [left.guardian!, rule([A, B]).guardian!]) expect(attentionText({ attention: 'REVOKED', guardian }, 'EN')).toBe('One of its wallets left your account, so FloFi stopped watching them.'); expect(attentionText({ attention: 'REVOKED', guardian: rule([A]).guardian! }, 'EN')).toContain('This wallet left');
  });
  it('is never called quiet: in Telegram its silence is said to be ours', async () => {
    const view = { wallets: [A], rules: shownTo(overview(rule([A, B])), [A]).rules.map(item => ({ ...item, owner: A })), pending: [], unread: [], omittedWallets: 0, metrics: [], telegramLinked: false } as unknown as GuardiansView, history = shownTo({ rule: rule([A, B]), entries: [], occurrences: [], steps: [] } as unknown as RuleHistoryView, [A]);
    const reads = { view: async () => ({ ok: true as const, value: view }), histories: async () => [{ ok: true as const, value: history }] };
    for (const op of ['ATTENTION', 'HISTORY'] as const) { const { messages } = await guardianAnswer('', { op, followUp: false }, reads, null, 'EN', Date.parse(AT)), text = messages.map(message => message.text).join('\n'); expect(text, op).toContain('Allocation Guardian: It also covers wallets that are not connected here'); expect(text).not.toMatch(/No Guardian needs|Nothing was recorded/); }
  });
});

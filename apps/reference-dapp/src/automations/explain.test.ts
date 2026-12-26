// SPDX-License-Identifier: AGPL-3.0-only
/** The shared automation copy (`explain.ts`): summaries, recorded-fact explanations, FAQ answers and the deterministic schedule-change reading. */
import { describe, expect, it } from 'vitest';
import { portuguese } from '../i18n/pt';
import { AUTOMATION_FAQ, AUTOMATION_FAQ_TOPICS, automationFaq, ERROR_TEXT, explainRuleStatus, explainRuleStatusForModel, KIND_LABEL, matchAutomationFaq, OCCURRENCE_LABEL, OUTCOME_LABEL,
  observedLines, parseScheduleChange, readingProblem, ruleKindLabel, ruleSummary, STATE_LABEL, watchesWallet, WEEKDAYS, type AutomationFaqTopic } from './explain';
import { target, guardianView, reading, report as guardianReportOf } from '../test-utils/guardian-fixture';
import { METRIC_LABEL } from './expression';
import { all, apy, balance, expression, price } from './expression.test-harness';
import type { ConditionReportView, HistoryEntryView, OccurrenceView, RuleView } from './views';

const ACTION: NonNullable<RuleView['action']> = { network: 'base', networkLabel: 'Base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '50', slippageBps: 50, side: 'BUY',
  fundsClass: 'REAL_FUNDS' };
const rule = (patch: Partial<RuleView> = {}): RuleView => ({ ruleId: 'aut_aaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'Weekly ETH', kind: 'SCHEDULED_DCA', state: 'ACTIVE',
  executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, version: 1, timezone: 'Europe/Lisbon', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' }, condition: null,
  watch: null, limits: { maxAmountPerExecution: '50', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: 100 }, action: ACTION,
  source: null, nextEvaluationAt: '2026-11-16T09:00:00.000Z', lastEvaluationAt: '2026-11-09T09:00:00.000Z', lastOutcome: 'TRIGGERED', lastObservation: null, armed: null,
  attention: null, expiresAt: null, createdAt: '2026-11-01T10:00:00.000Z', pending: 0, ...patch });
const priceRule = (patch: Partial<RuleView> = {}) => rule({ name: 'ETH dip', kind: 'PRICE_TRIGGER', schedule: null, armed: true, lastOutcome: 'CONDITION_NOT_MET',
  condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', reference: null, percent: null, effectiveThreshold: '3000', checkEveryMinutes: 15 }, ...patch });
const entry = (at: string, outcome: string, detail: HistoryEntryView['detail'] = null, observation: HistoryEntryView['observation'] = null): HistoryEntryView =>
  ({ at, outcome, occurrenceId: null, observation, detail });
const occurrence = (patch: Partial<OccurrenceView> = {}): OccurrenceView => ({ occurrenceId: 'occ_aaaaaaaaaaaaaaaaaaaaaaaaaa', ruleId: 'aut_aaaaaaaaaaaaaaaaaaaaaaaaaa',
  ruleName: 'Weekly ETH', kind: 'SCHEDULE', state: 'PENDING_OWNER', dueAt: '2026-11-09T09:00:00.000Z', expiresAt: '2026-11-10T09:00:00.000Z', action: ACTION, observations: [],
  outcome: null, decidedAt: null, approval: null, notifications: [], ...patch });

describe('shared automation labels', () => {
  it('keeps the workspace’s labels, each with its Portuguese in the central catalog', () => {
    expect(WEEKDAYS[4]).toBe('Friday');
    expect(KIND_LABEL.SCHEDULED_DCA).toBe('Recurring buy');
    expect(OUTCOME_LABEL.MISSED).toBe('Missed while FloFi was unavailable');
    expect(ERROR_TEXT.AUTOMATION_VERSION_CONFLICT).toBe('This automation changed in another session. Refresh and try again.');
    for (const table of [STATE_LABEL, KIND_LABEL, OCCURRENCE_LABEL, OUTCOME_LABEL, ERROR_TEXT]) for (const value of Object.values(table))
      expect(Object.hasOwn(portuguese, value), value).toBe(true);
  });
});

describe('ruleSummary', () => {
  it('names kind, action, weekday, time, zone, state and mode (EN/PT)', () => {
    expect(ruleSummary(rule(), 'EN')).toBe('Recurring buy “Weekly ETH”: Prepare 50 USDC → WETH on Base · Every Monday at 09:00 (Europe/Lisbon) · Active · Ask me before every execution');
    const pt = ruleSummary(rule({ state: 'PAUSED', schedule: { frequency: 'WEEKLY', weekday: 5, time: '10:30' } }), 'PT');
    expect(pt).toContain('Compra recorrente “Weekly ETH”');
    expect(pt).toContain('sexta-feira às 10:30 (Europe/Lisbon)');
    expect(pt).toContain('Em pausa');
    expect(pt).toContain('Perguntar antes de cada execução');
    expect(ruleSummary(rule({ schedule: { frequency: 'DAILY', weekday: null, time: '07:15' } }), 'EN')).toContain('Every day at 07:15 (Europe/Lisbon)');
  });
  it('summarizes a price trigger by its condition and a daily watch by its assets', () => {
    expect(ruleSummary(priceRule(), 'EN')).toBe('Price trigger “ETH dip”: Prepare 50 USDC → WETH on Base · If ETH falls below $3,000 · checked every 15 min · Active · Ask me before every execution');
    expect(ruleSummary(rule({ kind: 'DAILY_WATCH', action: null, watch: { assets: ['ETH', 'BTC'] } }), 'EN')).toContain('Daily watch “Weekly ETH”: ETH / BTC · Notify me');
  });
  it('ADR-0012: names the mode of an automatic rule, whatever its state (EN/PT)', () => {
    const delegated = rule({ executionMode: 'DELEGATED_WITH_LIMITS', authorizationId: 'dau_x', state: 'PAUSED' });
    expect(ruleSummary(delegated, 'EN')).toMatch(/· Automatic within limits$/);
    expect(ruleSummary(delegated, 'PT')).toMatch(/· Automático dentro dos limites$/);
  });
});

describe('explainRuleStatus (recorded facts only)', () => {
  it('says when an active rule is evaluated next and that it ran last time', () => {
    const r = explainRuleStatus(rule(), [entry('2026-11-09T09:00:00.000Z', 'TRIGGERED')], [occurrence()], 'EN');
    expect(r.lines[0]).toMatch(/^It is active\. Next evaluation: .*16.*Nov.*09:00 \(Europe\/Lisbon\)\.$/);
    expect(r.text).toContain('it ran: FloFi created a proposal for you.');
    expect(r.text).toMatch(/The proposal from .* is waiting for you until /);
  });
  it('explains MISSED with its recorded count (EN/PT)', () => {
    const history = [entry('2026-11-09T09:00:00.000Z', 'MISSED', { count: 3, policy: 'LATEST_WITHIN_GRACE' })];
    expect(explainRuleStatus(rule({ lastOutcome: 'MISSED' }), history, [], 'EN').text)
      .toContain('3 scheduled time(s) passed while FloFi was unavailable and were not proposed (only the latest one, within 6 hours, can still be).');
    expect(explainRuleStatus(rule({ lastOutcome: 'MISSED' }), history, [], 'PT').text).toContain('3 horário(s) agendado(s) passaram enquanto o FloFi estava indisponível');
  });
  it('explains LIMIT_BLOCKED with the recorded limit code, and names an unknown or missing one as recorded', () => {
    const at = '2026-11-09T09:00:00.000Z';
    expect(explainRuleStatus(rule(), [entry(at, 'LIMIT_BLOCKED', { code: 'LIMIT_PERIOD_COUNT' })], [], 'EN').text)
      .toContain('a limit blocked the proposal: it would exceed your maximum number of proposals for the period.');
    expect(explainRuleStatus(rule(), [entry(at, 'LIMIT_BLOCKED', { code: 'LIMIT_COOLDOWN' })], [], 'PT').text).toContain('um limite bloqueou a proposta: veio dentro do intervalo de espera');
    expect(explainRuleStatus(rule(), [entry(at, 'LIMIT_BLOCKED', { code: 'LIMIT_NEW_KIND' })], [], 'EN').text).toContain('a limit blocked the proposal (LIMIT_NEW_KIND).');
    expect(explainRuleStatus(rule(), [entry(at, 'LIMIT_BLOCKED')], [], 'EN').text).toContain('FloFi did not record which one');
    // An older blocker since the last proposal is still reported when the latest evaluation is not itself one.
    const older = explainRuleStatus(priceRule(), [entry('2026-11-09T10:00:00.000Z', 'CONDITION_NOT_MET'), entry(at, 'LIMIT_BLOCKED', { code: 'LIMIT_AMOUNT_PER_EXECUTION' }),
      entry('2026-11-08T09:00:00.000Z', 'TRIGGERED')], [], 'EN');
    expect(older.text).toContain('Earlier: ');
    expect(older.text).toContain('the amount is above your maximum per execution');
    expect(older.text).toContain('Last time it ran: ');
  });
  it('explains a paused rule (and an automatic one, resumed only where its permission is shown) without inventing a next evaluation', () => {
    const paused = explainRuleStatus(rule({ state: 'PAUSED', nextEvaluationAt: null, lastOutcome: null, lastEvaluationAt: null }), [entry('2026-11-09T09:00:00.000Z', 'AUTOMATION_PAUSED')], [], 'EN');
    expect(paused.lines[0]).toBe('This automation is paused: FloFi creates no proposals until you resume it, and resuming computes the next evaluation from that moment.');
    expect(paused.text).not.toMatch(/Next evaluation/);
    expect(paused.text).toContain('FloFi has not recorded any evaluation of this automation yet.');
    expect(explainRuleStatus(rule({ state: 'PAUSED', executionMode: 'DELEGATED_WITH_LIMITS', nextEvaluationAt: null }), [], [], 'PT').text).toMatch(/Retome na página Automações, enquanto a permissão dela ainda estiver ativa/);
  });
  it('explains an expired rule and an expired, never-opened proposal (conditionally: whether it was opened is not recorded here)', () => {
    const r = explainRuleStatus(rule({ state: 'EXPIRED', nextEvaluationAt: null, expiresAt: '2026-11-10T00:00:00.000Z' }), [],
      [occurrence({ state: 'EXPIRED', outcome: 'OCCURRENCE_EXPIRED' })], 'EN');
    expect(r.lines[0]).toMatch(/^This automation expired on .*: it will not run again\.$/);
    expect(r.text).toContain('expired. If you never opened it, nothing was sent and it does not count against your limits.');
    expect(explainRuleStatus(rule(), [], [occurrence({ state: 'EXPIRED', outcome: 'OCCURRENCE_EXPIRED', approval: { status: 'REVOKED', runs: [], runsComplete: true } })], 'EN').text)
      .toContain('expired after you opened it for review, without being loaded into your workflow.');
    expect(explainRuleStatus(rule(), [], [occurrence({ state: 'EXPIRED', outcome: 'AUTOMATION_REPLACED' })], 'PT').text).toContain('foi retirada quando a automação mudou');
    // A proposal the owner had already loaded into their workflow is never described as withdrawn; its run lines stay.
    for (const outcome of ['AUTOMATION_REPLACED', 'AUTOMATION_ARCHIVED', 'AUTOMATION_REBOUND', 'AUTOMATION_REBOUND_WITHDRAWN']) {
      const applied = occurrence({ state: 'EXPIRED', outcome, approval: { status: 'APPLIED', runs: [], runsComplete: true } });
      const en = explainRuleStatus(rule(), [], [applied], 'EN').text, pt = explainRuleStatus(rule(), [], [applied], 'PT').text;
      expect(en, outcome).not.toMatch(/withdrawn|retirad/i);
      expect(pt, outcome).not.toMatch(/withdrawn|retirad/i);
      expect(en).toMatch(/The proposal from .* was loaded into your workflow before the automation changed\./);
      expect(en).toContain('No run of it is recorded yet.');
      expect(pt).toMatch(/A proposta de .* foi carregada no seu fluxo antes de a automação mudar\./);
    }
    expect(explainRuleStatus(rule(), [], [occurrence({ state: 'DISMISSED', outcome: 'OWNER_DISMISSED' })], 'EN').text).toMatch(/You dismissed the proposal from /);
  });
  it('explains price-source failures and price steps from the history', () => {
    const observed = { asset: 'ETH', priceUsd: '3120.5', observedAt: '2026-11-09T09:00:00.000Z', source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY' };
    expect(explainRuleStatus(priceRule(), [entry('2026-11-09T09:00:00.000Z', 'PRICE_SOURCE_TIMEOUT', { code: 'PRICE_SOURCE_TIMEOUT' })], [], 'EN').text)
      .toContain('FloFi had no usable fresh price (Price source timed out — ignored), so nothing changed.');
    expect(explainRuleStatus(priceRule(), [entry('2026-11-09T09:00:00.000Z', 'PRICE_STALE')], [], 'PT').text)
      .toContain('o FloFi não tinha um preço recente utilizável (Observação de preço demasiado antiga — ignorada)');
    expect(explainRuleStatus(priceRule(), [entry('2026-11-09T09:00:00.000Z', 'CONDITION_NOT_MET', null, observed)], [], 'EN').text)
      .toContain('the price condition was not met (observed ETH $3,120.50).');
    expect(explainRuleStatus(priceRule(), [entry('2026-11-09T09:00:00.000Z', 'COOLDOWN')], [], 'EN').text).toContain('the price crossed during the cooldown');
    // A token rule whose network's official swap catalog could not be loaded used nothing (evaluator.ts): said plainly, never as a raw code.
    expect(explainRuleStatus(priceRule(), [entry('2026-11-09T09:00:00.000Z', 'ASSET_CATALOG_UNAVAILABLE')], [], 'EN').text)
      .toContain('the token\'s official swap catalog could not be loaded, so nothing changed.');
  });
  it('reads a price check that is unchanged since its recorded entry from the rule itself: its latest time and price, never the old price as current', () => {
    const old = { asset: 'ETH', priceUsd: '3120.5', observedAt: '2026-11-09T09:00:00.000Z', source: 'CHAINLINK', evidence: 'PUBLIC_READ_ONLY' };
    const latest = { ...old, priceUsd: '3050', observedAt: '2026-11-10T14:15:00.000Z' };
    const history = [entry('2026-11-09T09:00:00.000Z', 'CONDITION_NOT_MET', null, old)];
    const r = explainRuleStatus(priceRule({ lastEvaluationAt: '2026-11-10T14:15:00.000Z', lastObservation: latest }), history, [], 'EN');
    expect(r.lines[1]).toMatch(/^Latest evaluation: .*10.*Nov.*14:15.* — the price condition was not met \(observed ETH \$3,050\)\.$/);
    expect(r.lines[2]).toMatch(/^Recorded since .*9.*Nov.*09:00.* and still the case at the latest evaluation \(FloFi records a price check in the history only when its outcome changes\)\.$/);
    expect(r.text).not.toContain('3,120.50');
    expect(explainRuleStatus(priceRule({ lastEvaluationAt: '2026-11-10T14:15:00.000Z', lastObservation: latest }), history, [], 'PT').text)
      .toMatch(/Última avaliação: .*observado ETH \$3,050\).*\n.*Registrado desde .* e ainda era assim na última avaliação/s);
    // A changed outcome, an equal time or a scheduled rule keep the recorded entry as the latest fact.
    expect(explainRuleStatus(priceRule({ lastEvaluationAt: '2026-11-10T14:15:00.000Z', lastOutcome: 'PRICE_STALE', lastObservation: latest }), history, [], 'EN').lines[1])
      .toMatch(/^Latest recorded evaluation: .*observed ETH \$3,120\.50/);
    expect(explainRuleStatus(priceRule({ lastEvaluationAt: '2026-11-09T09:00:00.000Z', lastObservation: latest }), history, [], 'EN').lines[1]).toMatch(/^Latest recorded evaluation: /);
  });
  // BUILD-FLOFI-AUTOMATION-COMPLETE-001: a repeated operation has one workflow run and no run of a flow beside it.
  it('says how far a repeated operation went, never that nothing is recorded of one that was sent', () => {
    const run = (state: string, steps: readonly string[], code: string | null = null, patch: Partial<OccurrenceView> = {}, language: 'EN' | 'PT' = 'EN') => explainRuleStatus(rule(), [], [occurrence({ state: 'APPROVAL_CREATED', ...patch,
      approval: { status: 'APPLIED', runs: [], runsComplete: true, workflow: { state, current: 0, code, steps: steps.map(step => ({ state: step, transactionHash: null })) } } })], language).text;
    for (const [text, said] of [[run('COMPLETED', ['RECONCILED'], null, { state: 'COMPLETED', outcome: 'EXECUTION_RECONCILED' }), 'It was confirmed on the network.'], [run('COMPLETED', ['RECONCILED', 'RECONCILED'], null, {}, 'PT'), 'As 2 etapas foram confirmadas na rede.'], [run('RUNNING', ['RECONCILED', 'AWAITING_OWNER']), '1 of 2 steps confirmed so far.'],
      [run('RUNNING', ['AWAITING_OWNER']), 'That does not mean that nothing was sent.'], [run('ATTENTION', ['UNCERTAIN'], null, {}, 'PT'), 'Não repita.'], [run('CANCELLED', ['SKIPPED'], 'WALLET_BATCH_OUTCOME_UNKNOWN'), 'is not known yet'], [run('HALTED', ['RECONCILED', 'FAILED']), 'It ended with 1 of 2 steps confirmed.']] as const) {
      expect(text).toContain(said); expect(text).not.toMatch(/No run of it is recorded|Nenhuma execução dela foi registrada/); }
    const over = run('FAILED', ['BLOCKED'], 'WORKFLOW_RUN_EXPIRED', { state: 'DISMISSED', outcome: 'EXECUTION_EXPIRED' }); expect(over).toContain('It ended without being sent.'); expect(over).toContain('is over: '); expect(over).not.toContain('You dismissed');
    expect(explainRuleStatus(rule(), [], [occurrence({ state: 'DISMISSED', outcome: 'DISMISSED' })], 'EN').text).toContain('You dismissed the proposal');
  });
  it('reports attention, notification failures and recorded run error codes as recorded', () => {
    const r = explainRuleStatus(rule({ attention: 'WORKFLOW_CHANGED' }), [entry('2026-11-09T09:00:00.000Z', 'WORKFLOW_CHANGED')], [occurrence({ state: 'COMPLETED',
      notifications: [{ channel: 'TELEGRAM', status: 'FAILED', code: 'CHANNEL_SEND_FAILED' }],
      approval: { status: 'APPLIED', runsComplete: true, runs: [{ executionId: 'exe_1', status: 'FAILED', reconciled: true, terminal: true, errorCode: 'INSUFFICIENT_INPUT',
        evidenceEnvironment: null, evidenceOutcome: null, evidenceBundleHash: null, needsObservation: false, attempts: [] }] } })], 'EN');
    expect(r.text).toContain('Its saved workflow changed after it was created: FloFi proposes nothing until you rebind it.');
    expect(r.text).toContain('A recorded run of it ended with INSUFFICIENT_INPUT (FAILED).');
    expect(r.text).toContain('Its TELEGRAM notification failed (CHANNEL_SEND_FAILED); the proposal itself was not affected.');
    const unread = explainRuleStatus(rule(), [], [occurrence({ state: 'COMPLETED', approval: { status: 'APPLIED', runs: [], runsComplete: false } })], 'EN');
    expect(unread.text).toContain('Its run status could not be read now — that is not evidence that nothing was sent.');
  });
  it('says which facts it did not read instead of guessing', () => {
    const none = explainRuleStatus(rule({ lastOutcome: null, lastEvaluationAt: null }), null, null, 'EN');
    expect(none.text).toContain('FloFi did not read this automation’s proposals here');
    expect(none.text).toContain('FloFi did not read this automation’s evaluation history here');
    expect(none.text).not.toMatch(/ran|blocked|missed/i);
    const fallback = explainRuleStatus(rule({ lastOutcome: 'LIMIT_BLOCKED' }), null, [], 'PT');
    expect(fallback.text).toContain('Última avaliação: ');
    expect(fallback.text).toContain('(o FloFi não registrou qual)');
    expect(fallback.text).toContain('Nenhuma proposta desta automação está registrada.');
  });
  it('explains an archived rule that a schedule change replaced', () => {
    const r = explainRuleStatus(rule({ state: 'ARCHIVED', nextEvaluationAt: null }), [entry('2026-11-09T09:00:00.000Z', 'AUTOMATION_REPLACED', { replacedBy: 'aut_b' })], [], 'EN');
    expect(r.lines.slice(0, 2)).toEqual(['This automation is archived: it will not run again.', 'It was replaced by a new automation with a changed schedule.']);
  });
});

describe('AUTOMATION_FAQ', () => {
  it('answers every topic in both languages, briefly', () => {
    for (const topic of AUTOMATION_FAQ_TOPICS) for (const language of ['EN', 'PT'] as const) {
      const answer = automationFaq(topic, language);
      expect(answer.length, `${topic} ${language}`).toBeGreaterThan(80);
      expect(answer.length, `${topic} ${language}`).toBeLessThanOrEqual(600);
    }
    expect(automationFaq('INSUFFICIENT_BALANCE', 'PT')).toBe(AUTOMATION_FAQ.INSUFFICIENT_BALANCE.PT);
  });
  it('states the code’s behaviour', () => {
    const balance = automationFaq('INSUFFICIENT_BALANCE', 'EN');
    expect(balance).toMatch(/does not check your balance/);
    expect(balance).toMatch(/still created/);
    expect(balance).toMatch(/fresh simulation/);
    expect(balance).toMatch(/24 hours.*6 hours/);
    expect(balance).toMatch(/never opened does not count against your limits/);
    expect(balance).toContain('a recurring buy or deposit within 24 hours'); expect(automationFaq('INSUFFICIENT_BALANCE', 'PT')).toContain('uma compra ou um depósito recorrente em até 24 horas');
    expect(automationFaq('PRICE_DROP', 'EN')).toMatch(/whatever the price.*slippage.*price-trigger.*pause/s);
    expect(automationFaq('AUTHORIZATION', 'EN')).toMatch(/authorizes no spending.*own wallet/s);
    expect(automationFaq('DELEGATION_STATUS', 'EN')).toMatch(/automation wallet.*passkey.*never in a chat.*Revoking stops FloFi at once/s); expect(automationFaq('AUTHORIZATION', 'PT')).toMatch(/a menos que você tenha autorizado uma a rodar sozinha/);
    expect(automationFaq('SCHEDULE_CHANGE', 'EN')).toMatch(/cannot be edited in place.*new automation.*archives the old one/s);
    expect(automationFaq('PAUSE', 'PT')).toMatch(/não cria propostas.*Ao retomar/s);
    expect(automationFaq('WHY_NOT_RUN', 'EN')).toMatch(/paused.*6 hours.*limit.*rebind/s);
  });
  it.each<[string, AutomationFaqTopic | null]>([
    ['O que acontece se eu não tiver saldo?', 'INSUFFICIENT_BALANCE'], ['What happens if I don’t have enough balance?', 'INSUFFICIENT_BALANCE'],
    ['e se faltar USDC na carteira?', 'INSUFFICIENT_BALANCE'], ['what if I have no funds', 'INSUFFICIENT_BALANCE'],
    ['E se o preço cair?', 'PRICE_DROP'], ['Will it still buy if the price drops?', 'PRICE_DROP'],
    ['Preciso autorizar cada compra?', 'AUTHORIZATION'], ['Does it spend without asking me?', 'AUTHORIZATION'], ['ela assina sozinha?', 'AUTHORIZATION'],
    ['A execução automática ainda funciona?', 'DELEGATION_STATUS'], ['what about delegated execution?', 'DELEGATION_STATUS'],
    ['Muda para sexta-feira', 'SCHEDULE_CHANGE'], ['can I change the time to 10am?', 'SCHEDULE_CHANGE'], ['quero editar a automação', 'SCHEDULE_CHANGE'],
    ['como pausar?', 'PAUSE'], ['What happens when I pause it?', 'PAUSE'],
    ['por que não rodou?', 'WHY_NOT_RUN'], ['Por que a automação não executou ontem?', 'WHY_NOT_RUN'], ['why didn’t my DCA run?', 'WHY_NOT_RUN'],
    ['qual é o meu saldo?', null], ['olá', null], ['', null],
  ])('matches %j → %s', (text, topic) => expect(matchAutomationFaq(text)).toBe(topic));
});

describe('parseScheduleChange (deterministic, never invents a time)', () => {
  const weeklyMonday = { frequency: 'WEEKLY', weekday: 1, time: '09:00' } as const;
  it.each<[string, RuleView['schedule'], ReturnType<typeof parseScheduleChange>]>([
    ['muda para sexta', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '09:00' }],
    ['Muda para sexta-feira', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '09:00' }],
    ['toda segunda às 10h', { frequency: 'DAILY', weekday: null, time: '08:00' }, { frequency: 'WEEKLY', weekday: 1, time: '10:00' }],
    ['change it to Friday 9:30', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '09:30' }],
    ['diariamente', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '09:00' }],
    ['every day at 7pm', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '19:00' }],
    ['todos os dias às 7', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '07:00' }],
    ['muda para as 18h30', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '18:30' }],
    ['quarta às 3 da tarde', weeklyMonday, { frequency: 'WEEKLY', weekday: 3, time: '15:00' }],
    ['muda de segunda para sexta', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '09:00' }],
    ['move it from Monday to Thursday at noon', weeklyMonday, { frequency: 'WEEKLY', weekday: 4, time: '12:00' }],
    ['semanalmente', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:00' }],
    ['sábado à meia-noite', weeklyMonday, { frequency: 'WEEKLY', weekday: 6, time: '00:00' }],
    ['toda sexta às 10h', null, { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    // Clock forms with a dot, a comma or spoken minutes are read exactly.
    ['change it to Friday at 9.30pm', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '21:30' }],
    ['at 9.45', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:45' }],
    ['às 9,30', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:30' }],
    ['muda para sexta às 9 e meia', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '09:30' }],
    ['às 9 e 15', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:15' }],
    ['às 9 e meia da noite', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '21:30' }],
    ['muda para as 10h e quinze', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '10:15' }],
    // "todo dia" followed by a time is daily, not a day of the month.
    ['todo dia 9h', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '09:00' }],
    ['todo dia às 9h', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '09:00' }],
    ['every day 9am', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '09:00' }],
    ['every day at 9', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '09:00' }],
    // A plural weekday is that weekday; a greeting is no part of the day.
    ['change it to Fridays at 10am', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    ['às sextas às 10h', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    ['Boa tarde! Muda para sexta às 10h', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    ['Friday at 10 o’clock', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    // Portuguese spoken minutes after an hour, read exactly (also after "9h" / "9 horas"), and after meio-dia / meia-noite.
    ['às 9 e cinco', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:05' }],
    ['às 9 e dez', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:10' }],
    ['às 9 e vinte', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:20' }],
    ['às 9 e vinte e cinco', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:25' }],
    ['às 9 e trinta', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:30' }],
    ['às 9 e trinta e cinco', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:35' }],
    ['às 9 e quarenta', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:40' }],
    ['às 9 e quarenta e cinco', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:45' }],
    ['às 9 e cinquenta', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:50' }],
    ['às 9 e cinquenta e cinco', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:55' }],
    ['muda para sexta às 10 e dez', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '10:10' }],
    ['às 13 e trinta', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '13:30' }],
    ['9h e trinta', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:30' }],
    ['às 9 horas e trinta minutos', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '09:30' }],
    ['meio-dia e 15', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '12:15' }],
    ['muda para sexta ao meio-dia e meia', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '12:30' }],
    ['meia-noite e 30', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '00:30' }],
    ['às 10:00h', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '10:00' }],
    // Spaced a. m. / p. m. is read as written: 13:30, never 01:30.
    ['at 1:30 p. m.', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '13:30' }],
    ['at 9 a. m. on friday', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '09:00' }],
    // Portuguese weekday abbreviations (with or without a dot).
    ['muda para sex às 10h', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    ['qua às 10h', weeklyMonday, { frequency: 'WEEKLY', weekday: 3, time: '10:00' }],
    ['sáb. às 10h', weeklyMonday, { frequency: 'WEEKLY', weekday: 6, time: '10:00' }],
    ['muda para seg.', { frequency: 'WEEKLY', weekday: 5, time: '07:45' }, { frequency: 'WEEKLY', weekday: 1, time: '07:45' }],
    // Daily synonyms, read only together with a written time (a night or a morning only at a time that is one).
    ['todas as noites às 21h', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '21:00' }],
    ['todas as manhãs às 7h', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '07:00' }],
    ['all days at 9', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '09:00' }],
    ['every single day at 9am', weeklyMonday, { frequency: 'DAILY', weekday: null, time: '09:00' }],
    // Filler words around what FloFi read (no schedule meaning).
    ['Muda para sexta-feira às 10h, por favor', weeklyMonday, { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    ['change the time to 10am', weeklyMonday, { frequency: 'WEEKLY', weekday: 1, time: '10:00' }],
    ['muda o horário da minha automação para quarta às 8h', weeklyMonday, { frequency: 'WEEKLY', weekday: 3, time: '08:00' }],
  ])('%j → %j', (text, current, expected) => expect(parseScheduleChange(text, current)).toEqual(expected));
  it.each<[string, RuleView['schedule']]>([
    ['de segunda a sexta', weeklyMonday],                                       // a range, not one weekday
    ['weekly', { frequency: 'DAILY', weekday: null, time: '09:00' }],           // which day? FloFi does not pick one
    ['todo dia 5', weeklyMonday],                                               // monthly: unsupported
    ['daily on Friday', weeklyMonday],                                          // contradictory
    ['muda para amanhã', weeklyMonday],                                         // nothing FloFi reads as a schedule
    ['pausa as 2 automações', weeklyMonday],                                    // "as 2" is no time
    ['muda para sexta', null],                                                  // no current time to keep, and none written
    ['muda das 9h para 10h ou 11h', weeklyMonday],                              // several times: ambiguous
    // Never a time the person did not write: unreadable or alternative times are refused, not replaced by 09:00.
    ['change to friday at 9 or 10', weeklyMonday], ['muda para sexta às 9h ou 10h', weeklyMonday], ['at 9.5', weeklyMonday], ['às 25h', weeklyMonday],
    ['muda para sexta 9 e meia', weeklyMonday], ['às 9 e 5', weeklyMonday], ['muda para sexta às nove', weeklyMonday], ['every night at 9', weeklyMonday],
    ['muda para sexta à tarde', weeklyMonday], ['half past 9 on Friday', weeklyMonday], ['muda para sexta 10', weeklyMonday], ['Friday 9 o’clock', weeklyMonday],
    // Day of the month: "todo dia 5" without a time unit, with a time after it, or "dia 15".
    ['todo dia 5 às 10h', weeklyMonday], ['muda para dia 15 às 10h', weeklyMonday], ['5 de março às 10h', weeklyMonday], ['on the 15th at 10am', weeklyMonday],
    ['every month on the 1st at 9am', weeklyMonday], ['March 5 at 10am', weeklyMonday],
    // Qualifiers FloFi would otherwise drop.
    ['every other Friday at 10am', weeklyMonday], ['weekdays at 8am', weeklyMonday], ['a cada 15 dias às 10h', weeklyMonday], ['quinzenalmente às 10h', weeklyMonday],
    ['muda para amanhã às 10', weeklyMonday], ['every 2 weeks', weeklyMonday], ['every 2 weeks on Friday', weeklyMonday], ['twice a week at 9am', weeklyMonday],
    ['duas vezes por semana às 9h', weeklyMonday], ['todos os dias úteis às 9h', weeklyMonday], ['fim de semana às 10h', weeklyMonday], ['weekend at 10am', weeklyMonday],
    ['todo dia exceto domingo às 9h', weeklyMonday], ['every day except Sunday at 9am', weeklyMonday], ['hoje às 10h', weeklyMonday], ['today at 10am', weeklyMonday],
    ['tomorrow at 10am', weeklyMonday], ['toda sexta a partir de amanhã', weeklyMonday], ['every Friday until December', weeklyMonday],
  ])('%j → null', (text, current) => expect(parseScheduleChange(text, current)).toBeNull());

  // Fails closed by construction: a word or number FloFi did not read and that is no filler refuses the change (FloFi then asks for the day
  // and time). The current schedule is Monday 07:45, so a dropped qualifier would show up as 07:45 or as a weekday nobody wrote.
  const mondayAt0745 = { frequency: 'WEEKLY', weekday: 1, time: '07:45' } as const;
  it.each([
    // Spoken forms FloFi does not read exactly.
    'às 9 e meio', 'às 9 e vinte e seis', 'noon thirty', 'muda para sexta 十点', '~9am',
    // Ordinal, last and month-relative days.
    'last friday of the month at 10am', 'última sexta do mês às 10h', 'primeira segunda do mês às 9h', 'second friday at 10am', 'fim do mês às 10h',
    // Intervals, alternation and several times per week.
    'de 15 em 15 dias às 10h', 'de duas em duas semanas às 10h', 'every couple of weeks at 9am', 'on alternate fridays at 10am', 'sexta sim sexta não às 10h',
    '3x por semana às 9h', '2x a week at 9am',
    // One-off and relative dates.
    'in 3 days at 9am', 'daqui a 3 dias às 9h', 'next friday at 10am', 'sexta que vem às 10h', 'esta sexta às 10h', 'this friday at 10am', 'only this friday at 10am',
    // Durations, bounds and time zones.
    'every friday at 9am for 4 weeks', 'toda sexta às 9h por 3 semanas', 'before 9am', 'after 9am', 'antes das 9h', 'até às 9h', 'by 9am', 'at 10am EST', 'at 10am UTC',
    'friday at 10am New York time', 'sexta às 10h horário de Brasília', 'at 10am UTC-3', 'from friday onwards at 9am',
    // A range, and daily synonyms without a time or with a time that contradicts them.
    'seg a sex às 9h', 'every single day', 'todas as noites às 9', 'todas as manhãs',
    // A bare number is no time, and an approximate time is no exact one: never Friday at the current 07:45.
    'change to 10 on friday', 'muda para 10 na sexta', 'change to friday around 10', 'muda pra sexta lá pelas 10', 'friday at like 9',
    // Words FloFi has no reading for, even next to a readable change.
    'quero ter a automação às 10h', 'muda o dia para sexta e a hora para 10h',
  ])('%j → null (never a time or a day the person did not write)', text => expect(parseScheduleChange(text, mondayAt0745)).toBeNull());
  it('refuses a request that names the automation by its amount or asset: FloFi asks for the day and time instead', () => {
    expect(parseScheduleChange('change the 0.5 ETH one to friday at 10am', mondayAt0745)).toBeNull();
    expect(parseScheduleChange('muda a de 50 USDC para sexta às 10h', mondayAt0745)).toBeNull();
    // The same change without the naming is read.
    expect(parseScheduleChange('change it to friday at 10am', mondayAt0745)).toEqual({ frequency: 'WEEKLY', weekday: 5, time: '10:00' });
  });

  // Every reading must stand where it can only mean the new schedule; a symbol or emoji FloFi did not read refuses the change.
  it.each([
    // Durations and offsets: a time after "in", "for" or "em", or "from now", is no clock time.
    'for 2h', 'for 2 hrs', 'every friday for 2h', 'every friday for 2 hrs', 'in 2h', 'in 3 hrs', 'em 2h', 'in 1h30', 'in 1h',
    'em 1 hora e 15 minutos', 'em 2 horas e 30 minutos', 'muda para sexta em 2 horas e 30 minutos', 'em 2 horas e meia', 'em 1 hora e meia',
    'em 2h e 30', 'em 2h30', '2h from now', '10h from now', 'in 2h from now', 'for 2h on friday', 'for 1h', 'for 3hrs every friday', 'in 12h',
    'in 2h on friday', 'em 1h', 'em 3 horas e meia', 'em 1 hora e 30', 'em 2 horas e quinze minutos', 'muda para em 2h', 'change it to in 2h',
    'in 1h on friday', 'in 2 h', 'in 2 hs', 'in at 9', 'for: 2h', 'now, 2h', 'daqui a 2h', 'within 2h', '2h later',
    // Intervals: "every 2h", "cada 6h", "a cada 12h".
    'cada 2h', 'a cada 12h', 'every 2h', 'each 2h', 'every 1h', 'every 6hrs', 'each 12h', 'cada 6h', 'a cada 1h', 'every 2hs', 'every 3h on friday',
    'todo dia a cada 2h', 'every 8h daily', 'every 4h on fridays', 'every 12h', 'every 2h, friday', 'each 6hs', 'a cada 2hrs', 'every time at 9',
    // Sources and bounds: a day or a time FloFi would move FROM, or one the schedule starts from, is not the new one.
    'from 9am on', 'from 9am on fridays', 'from 9am', 'change it from friday', 'muda de sexta', 'muda da sexta-feira', 'change from 10am',
    'muda das 10h', 'change from 10am to friday', 'muda de sexta para as 10h', 'change it from friday to 10am', 'change from 9am to friday',
    'muda de 10h para sexta', 'from 10h', 'das 10h', 'from noon', 'from midnight', 'from 9am every friday', 'friday from 9am', 'from friday',
    'from friday on', 'from friday at 10am', 'from 9am on mondays', 'from 10am, friday', 'from 10am on', 'change from friday', 'change it from 9am',
    'move from friday', 'muda do sábado', 'muda das 9h', 'change from friday to 10am', 'from 10am to friday', 'muda das 9h para sexta',
    'move it from noon to friday', 'muda do meio-dia para sexta', 'muda de domingo para às 10h', 'muda de sexta às 10h', 'muda das sextas às 10h',
    'change from friday at 10am', 'change from friday 10am', 'a partir das 10h', 'todo dia a partir das 10h', 'from now on friday at 10am',
    'muda do diário', 'from daily to weekly', 'muda de segunda às 9h para sexta às 10h',
    // Same-value ranges and intervals: "de segunda a segunda" (every day), "de 2h em 2h" (every 2 hours), "9h/9h".
    'de segunda a segunda', 'de segunda a segunda às 9h', 'de domingo a domingo às 10h', 'segunda a segunda', 'muda para de segunda a segunda',
    'from sunday to sunday at 9', 'de sexta a sexta', 'monday to monday', 'friday to friday', 'de 2h em 2h', 'de 3h em 3h', 'todo dia de 12h em 12h',
    '2h em 2h', 'de 6h em 6h', 'de 1h em 1h às sextas', '9h/9h', 'de 9h às 9h', 'das 9h às 9h', '9h-9h', '9am to 9am', 'muda de segunda para segunda',
    // "ter" is the verb "to have" here, never Tuesday.
    'muda para ter a automação às 10h', 'muda para ter o dca às 10h', 'pra ter às 10h', 'para ter às 10h', 'para ter o agendamento às 10h',
    'muda para ter isso às 10h', 'muda pra ter essa automação às 9h',
    // Symbols and emoji are never dropped: "+2h" is an offset, ">9am" a bound, "❌ friday" a negation, "🕙" a time FloFi does not read.
    'agora + 2h', '+1h', '-1h', '+2h', 'friday +1h', '>9am', '<10am', '≥ 9h', '≤ 10h', '9am+', '> 9am', '❌ friday', 'friday ❌', '🚫 friday',
    '≠ friday', 'now + 2h', 'now+1h', '+ 1h', '-2h', '- 2h', 'friday -1h', '>= 9am', '=> 9am', '!= friday', '9am-', 'friday+', '>friday',
    '<friday', '≥ friday', '> sexta às 10h', 'sexta às >10h', '10h+', 'sexta 🕙', 'friday at 🕙', 'friday ⏰ 🕥', 'friday at 🔟',
    'friday at 🕙 please', 'sexta 🌙', 'sexta ☀️', 'friday 🌅', 'friday 🌇', 'friday 🌃', 'sexta às 🕘🕤', 'fri​day', 'friday & monday', 'friday @',
    // The English negation "no" (Portuguese "no" stands only before sábado / domingo).
    'no friday', 'no fridays', 'no friday please', 'no 10am', 'no fridays please', 'no on friday', 'no 9am', 'no friday at 10am', 'no to friday',
    'no friday no', 'no no friday', 'no saturday', 'friday, no monday',
    // Weekdays only, one-off or temporary changes, "para" as "stop", and "all day".
    'every week day at 9am', 'each week day', 'every week day', 'each week day at 10', 'every week-day', 'every week day at 10am',
    'on friday this time', 'friday this time', 'this time on friday', 'change it to friday this time', 'friday for now',
    'para na sexta', 'para no sábado', 'o dia todo às 9h',
    // A day or a time FloFi did not read in its position: "muda o sábado" (which one?), "on 10am".
    'muda o sábado', 'muda sexta', 'on 10am', 'friday from monday', 'change it to friday from monday',
  ])('%j → null (no reading out of place, no symbol dropped)', text => expect(parseScheduleChange(text, mondayAt0745)).toBeNull());
  it.each<[string, ReturnType<typeof parseScheduleChange>]>([
    // An explicit change from the CURRENT day or time to another is read; from any other value it is refused (above and below).
    ['change it from monday to friday', { frequency: 'WEEKLY', weekday: 5, time: '07:45' }],
    ['muda da segunda para a sexta', { frequency: 'WEEKLY', weekday: 5, time: '07:45' }],
    ['muda de segunda para sexta às 10h', { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    ['change from 7:45 to 10am', { frequency: 'WEEKLY', weekday: 1, time: '10:00' }],
    ['muda das 7h45 para as 10h', { frequency: 'WEEKLY', weekday: 1, time: '10:00' }],
    // Portuguese contractions and articles before a weekday, "@" before a time, "set it for Friday", "make it daily".
    ['no sábado às 10h', { frequency: 'WEEKLY', weekday: 6, time: '10:00' }], ['nas sextas às 10h', { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    ['todos os sábados às 10h', { frequency: 'WEEKLY', weekday: 6, time: '10:00' }], ['muda para o sábado às 10h', { frequency: 'WEEKLY', weekday: 6, time: '10:00' }],
    ['toda terça às 10h', { frequency: 'WEEKLY', weekday: 2, time: '10:00' }], ['friday @ 10am', { frequency: 'WEEKLY', weekday: 5, time: '10:00' }],
    ['set it for friday at 10am', { frequency: 'WEEKLY', weekday: 5, time: '10:00' }], ['make it daily at 9am', { frequency: 'DAILY', weekday: null, time: '09:00' }],
    ['ok, sexta às 10h', { frequency: 'WEEKLY', weekday: 5, time: '10:00' }], ['muda às 10h', { frequency: 'WEEKLY', weekday: 1, time: '10:00' }],
  ])('%j → %j', (text, expected) => expect(parseScheduleChange(text, mondayAt0745)).toEqual(expected));
  it('reads "from X to Y" only when X is the current weekday or time', () => {
    expect(parseScheduleChange('muda de sexta para segunda', mondayAt0745)).toBeNull();
    expect(parseScheduleChange('change from 9am to 10am', mondayAt0745)).toBeNull();
    expect(parseScheduleChange('muda de segunda para sexta', { frequency: 'DAILY', weekday: null, time: '07:45' })).toBeNull();
    expect(parseScheduleChange('muda de sexta para segunda', { frequency: 'WEEKLY', weekday: 5, time: '07:45' })).toEqual({ frequency: 'WEEKLY', weekday: 1, time: '07:45' });
    expect(parseScheduleChange('change from 9am to 10am', { frequency: 'WEEKLY', weekday: 1, time: '09:00' })).toEqual({ frequency: 'WEEKLY', weekday: 1, time: '10:00' });
  });
});

describe('parseScheduleChange — controlled finalization pass (four root causes of the last 48 violations)', () => {
  const at0745: RuleView['schedule'] = { frequency: 'WEEKLY', weekday: 1, time: '07:45' };
  const weekly = (weekday: number, time: string) => ({ frequency: 'WEEKLY' as const, weekday, time });
  const daily = (time: string) => ({ frequency: 'DAILY' as const, weekday: null, time });
  // RC1: a second hour written after the first is never read as minutes; two times are ambiguous and are asked for.
  it.each(['10h 11h', 'sexta 10h 12h', 'every day 9h 21h', 'todo dia 8h 20h', 'diariamente 6h 18h', 'muda para 9h 10h', 'às 10h 11h', '10 h 20 h',
    'sexta 9h 20hrs', '9h 59h', 'às 10h 15 horas', 'às 8h e 20 horas', 'todo dia às 8h e 20 horas', 'sexta às 10h e 15 h', 'às 9h e 21 horas', 'às 6h e 18 h',
    'às 10 horas e 20 horas', '9 horas e 21 horas', 'meia-noite e 12 horas'])('RC1 %j → null', text => expect(parseScheduleChange(text, at0745)).toBeNull());
  // RC2: the hour must belong to the part of the day; "1 da noite" is 1 a.m. (the owner's rule); anything else that does not fit is asked for.
  it.each<[string, ReturnType<typeof parseScheduleChange>]>([
    ['às 1 da noite', weekly(1, '01:00')], ['à 1 da noite', weekly(1, '01:00')], ['às 2 da noite', weekly(1, '02:00')], ['às 3 da noite', weekly(1, '03:00')],
    ['às 4 da noite', weekly(1, '04:00')], ['às 2h30 da noite', weekly(1, '02:30')], ['às 1:30 da noite', weekly(1, '01:30')], ['at 1 in the night', weekly(1, '01:00')],
    ['at 4 in the night', weekly(1, '04:00')], ['às 9 da noite', weekly(1, '21:00')], ['às 12 da noite', weekly(1, '00:00')], ['às 3 da madrugada', weekly(1, '03:00')],
    ['às 3 da tarde', weekly(1, '15:00')], ['às 6 da tarde', weekly(1, '18:00')], ['às 12 da tarde', weekly(1, '12:00')], ['às 7 da manhã', weekly(1, '07:00')],
    ['at 7 in the evening', weekly(1, '19:00')], ['sexta às 8 da noite', weekly(5, '20:00')],
  ])('RC2 %j → %j', (text, expected) => expect(parseScheduleChange(text, at0745)).toEqual(expected));
  it.each(['at 12 in the evening', 'at 12:30 in the evening', 'at 1 in the evening', 'at 2 in the evening', 'às 11 da tarde', 'at 11 in the afternoon',
    'às 10 da tarde', 'meio-dia e quinze da noite', 'às 5 da noite', 'às 12 da manhã', 'às 8 da madrugada'])('RC2 %j → null', text =>
    expect(parseScheduleChange(text, at0745)).toBeNull());
  // RC3: a time-zone qualifier is never dropped (the rule keeps its own zone): FloFi asks.
  it.each(['at 10am my time', 'friday 10am (my time)', 'às 10h meu horário', 'muda para sexta às 10h minha hora', 'at 10am in my time', 'at 10am local time'])(
    'RC3 %j → null', text => expect(parseScheduleChange(text, at0745)).toBeNull());
  // RC4: a clock anchor with no time after it never keeps the current time.
  it.each(['change it to friday at', 'every day at', 'todo dia às', 'muda para sexta às', 'friday at ?', 'sexta às ...', 'friday at the time'])(
    'RC4 %j → null', text => expect(parseScheduleChange(text, at0745)).toBeNull());
  // Phrasings that must keep working (none of the fixes above may refuse them).
  it.each<[string, ReturnType<typeof parseScheduleChange>]>([
    ['muda para sexta', weekly(5, '07:45')], ['change it to friday at 10am', weekly(5, '10:00')], ['toda segunda às 9h', weekly(1, '09:00')],
    ['every day at 9', daily('09:00')], ['às 21h30', weekly(1, '21:30')], ['9:30 pm', weekly(1, '21:30')], ['muda para quarta às 10 e meia', weekly(3, '10:30')],
    ['todas as noites às 21h', daily('21:00')], ['às 10h30', weekly(1, '10:30')], ['às 9 e 15', weekly(1, '09:15')], ['às 9h e quarenta e cinco', weekly(1, '09:45')],
    ['aos sábados às 10h', weekly(6, '10:00')], ['pode mudar para sexta?', weekly(5, '07:45')], ['can you change it to friday', weekly(5, '07:45')],
    ['make it friday', weekly(5, '07:45')], ['make it friday at 10am', weekly(5, '10:00')], ['friday @ 10am', weekly(5, '10:00')], ['todo dia 9h', daily('09:00')],
  ])('must work: %j → %j', (text, expected) => expect(parseScheduleChange(text, at0745)).toEqual(expected));
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: an expression rule in words', () => {
  const root = all('r', price('eth', 'ETH', 'LT', '3000'), apy('rate', 'GTE', '4'), balance('usdc', 'GT', '1000'));
  const report = (patch: Partial<ConditionReportView> = {}): ConditionReportView => ({ truth: 'UNKNOWN', asOf: '2026-11-09T09:00:00.000Z', leaves: [
    { id: 'eth', metric: 'PRICE', truth: 'TRUE', value: '2950.5', code: null, observedAt: '2026-11-09T08:59:00.000Z', source: 'CHAINLINK', private: false },
    { id: 'rate', metric: 'APY', truth: 'UNKNOWN', value: null, code: 'YIELD_STALE', observedAt: null, source: null, private: false },
    { id: 'usdc', metric: 'BALANCE', truth: 'TRUE', value: '98765.4321', code: null, observedAt: null, source: 'FLOFI_PORTFOLIO', private: true }], ...patch });
  const conditional = (patch: Partial<RuleView> = {}) => rule({ name: 'Dip with yield', kind: 'PRICE_TRIGGER', schedule: null, armed: true, lastOutcome: 'CONDITION_UNKNOWN', expression: expression(root), report: report(), ...patch });
  it('is summarized by its whole condition, not as "notify me" alone', () => {
    expect(ruleSummary(conditional({ action: null }), 'EN')).toBe('Condition trigger “Dip with yield”: Notify me only · If the ETH price is below $3,000 and the APY of Aave V3 USDC on Base is at or above 4% and your wallet balance of USDC (0x83…2913) on Base is above 1,000 USDC'
      + ' · checked every 15 min · Active');
    expect(ruleSummary(conditional(), 'PT')).toContain('Gatilho por condição “Dip with yield”: Preparar 50 USDC → WETH na Base · Se o preço de ETH está abaixo de $3.000 e o APY de Aave V3 USDC na Base está igual ou acima de 4%');
    expect([ruleKindLabel(conditional()), ruleKindLabel(priceRule())]).toEqual(['Condition trigger', 'Price trigger']);
    expect(ruleSummary(conditional({ expression: null, report: null }), 'PT')).toContain('Esta condição precisa de uma versão mais nova do FloFi. Ela não é verificada');
  });
  it('says what was read and what could not be, never a figure of the wallet', () => {
    const en = explainRuleStatus(conditional(), null, null, 'EN').text, pt = explainRuleStatus(conditional(), null, null, 'PT').text;
    expect(en).toContain('FloFi could not read a value the condition needs, so nothing changed and nothing was proposed. Read: The ETH price: $2,950.50; The APY of Aave V3 USDC on Base: The market figures are too old; '
      + 'Your wallet balance of USDC (0x83…2913) on Base: read in your wallet, shown only in FloFi.');
    expect(pt).toContain('o FloFi não conseguiu ler um valor de que a condição precisa, então nada mudou e nada foi proposto. Lido: O preço de ETH: $2.950,50; O APY de Aave V3 USDC na Base: Os dados do mercado estão antigos demais;');
    for (const text of [en, pt, ruleSummary(conditional(), 'EN')]) expect(text).not.toMatch(/98[.,]?765/);
    // Evidence recorded before an edit belongs to other comparisons.
    expect(observedLines(expression(root), report({ earlier: true }), 'EN')).toEqual([]);
    // A leaf whose metric is not the one the rule compares now is not shown as if it were.
    expect(observedLines(expression(root), report({ leaves: [{ ...report().leaves[0]!, metric: 'TVL' }] }), 'EN')).toEqual([]);
  });
  it('for a model, a condition on the wallet tells its state and nothing its checks found', () => {
    const at = '2026-11-09T09:00:00.000Z', history = [entry(at, 'TRIGGERED'), entry('2026-11-08T09:00:00.000Z', 'CONDITION_NOT_MET')], proposals = [occurrence({ ruleId: conditional().ruleId })];
    for (const language of ['EN', 'PT'] as const) {
      const told = new Set(['TRIGGERED', 'CONDITION_NOT_MET', 'CONDITION_STILL_MET', 'CONDITION_UNKNOWN', 'LIMIT_BLOCKED', 'COOLDOWN'].flatMap(lastOutcome => [[history, proposals], [[], []], [null, null]].map(([entries, list]) =>
        explainRuleStatusForModel(conditional({ lastOutcome, report: report({ truth: 'TRUE' }) }), entries as never, list as never, language).text)));
      expect(told.size).toBe(1);
      expect([...told][0]).toMatch(language === 'EN' ? /^It is active\. Next evaluation: .*\nThis condition reads your wallet, so what its checks found and the proposals they made are shown only in the FloFi app\.$/ : /^Ela está ativa\. Próxima avaliação: .*\nEsta condição lê a sua carteira, /);
    }
    // What its owner has to do about it is still said, and a rule on the market alone reads as everywhere else.
    expect(explainRuleStatusForModel(conditional({ attention: 'WORKFLOW_CHANGED' }), history, proposals, 'EN').text).toContain('until you rebind it');
    const market = conditional({ expression: expression(price('eth', 'ETH', 'LT', '3000')) });
    expect(explainRuleStatusForModel(market, history, proposals, 'EN')).toEqual(explainRuleStatus(market, history, proposals, 'EN'));
    expect(explainRuleStatusForModel(rule(), history, proposals, 'EN')).toEqual(explainRuleStatus(rule(), history, proposals, 'EN'));
  });
  it('never speaks of a price that crosses, for any outcome', () => {
    for (const outcome of ['ARMED', 'CONDITION_NOT_MET', 'CONDITION_ALREADY_MET', 'CONDITION_STILL_MET', 'REARMED', 'COOLDOWN', 'CONDITION_UNKNOWN', 'CONDITION_UNSUPPORTED']) for (const language of ['EN', 'PT'] as const) {
      const [, line] = explainRuleStatus(conditional({ lastOutcome: outcome, report: null }), null, null, language).lines;
      expect(line, outcome).not.toMatch(/price|preço|cross|cruz|recorded outcome|resultado registrado/i);
      expect(line, outcome).toMatch(/condition|condição/);
    }
  });
  it('an edit is something the owner did, not an evaluation', () => {
    const { text } = explainRuleStatus(conditional({ lastOutcome: null, lastEvaluationAt: null }), [entry('2026-11-09T09:00:00.000Z', 'AUTOMATION_EDITED')], [], 'EN');
    expect(text).toContain('has not recorded any evaluation');
    expect(text).not.toContain('AUTOMATION_EDITED');
  });
  it('every label, refusal and reason has its Portuguese, without a dash that reads as machine text', () => {
    const codes = ['PRICE_STALE', 'PRICE_SOURCE_TIMEOUT', 'YIELD_STALE', 'YIELD_SOURCE_ERROR', 'PORTFOLIO_BUSY', 'PORTFOLIO_PARTIAL', 'POSITION_NOT_FOUND', 'POSITIONS_UNAVAILABLE', 'BALANCE_UNAVAILABLE', 'HOLDING_NOT_FOUND', 'HOLDING_IS_POSITION', 'POSITION_NO_DEBT', 'POSITION_RISK_NOT_STATED', 'WALLET_NOT_READ', 'READING_FAILED', 'CONDITION_SOURCE_OFF'];
    // As the Portfolio says it of the same row.
    expect([readingProblem('NO_PRICE', 'EN'), readingProblem('NO_PRICE', 'PT'), readingProblem('PRICE_NOT_STATED', 'EN')]).toEqual(['No verified price', 'Sem preço verificado', 'There is no market price']);
    for (const code of codes) { expect(readingProblem(code, 'PT'), code).not.toBe(readingProblem(code, 'EN')); expect(readingProblem(code, 'EN'), code).not.toContain('_'); }
    for (const label of [...Object.values(METRIC_LABEL), ruleKindLabel(conditional())]) expect(Object.hasOwn(portuguese, label), label).toBe(true);
    for (const text of Object.entries(ERROR_TEXT).filter(([code]) => /^(?:CONDITION|YIELD|HOLDING)_/.test(code)).map(([, value]) => value)) for (const value of [text, portuguese[text]!]) expect(value).not.toContain('—');
  });
});
describe('BUILD-FLOFI-POSITION-GUARDIAN-001: a Guardian in the shared words', () => {
  const at = '2026-11-09T09:00:00.000Z', found = guardianReportOf([target({ readings: [reading('HEALTH_FACTOR', '1.2345', 'TRUE')], truth: 'TRUE', alerted: true })]);
  const guarding = (patch: Partial<RuleView> = {}, guardian: RuleView['guardian'] = guardianView('LENDING', { report: found, attention: 'ALERT' })) => rule({ name: 'My loan', kind: 'PRICE_TRIGGER', schedule: null, action: null, lastEvaluationAt: at, lastOutcome: 'TRIGGERED', guardian, ...patch });
  const OUTCOMES = ['TRIGGERED', 'CONDITION_MET', 'CONDITION_NOT_MET', 'CONDITION_STILL_MET', 'REARMED', 'COOLDOWN', 'CONDITION_UNKNOWN', 'CONDITION_UNSUPPORTED', 'GUARDIAN_POSITION_CLOSED', 'GUARDIAN_WALLET_REVOKED'];
  it('is named by what it watches and what it does, with its whole condition', () => {
    expect(ruleSummary(guarding(), 'EN')).toBe('Loan Guardian “My loan”: Notify me · If health factor is below 1.5 · checked every 15 min · Active');
    expect(ruleSummary(guarding({ state: 'PAUSED' }, guardianView('LENDING', { mode: 'PREPARE' })), 'PT')).toBe('Guardian de empréstimo “My loan”: Avisar-me e preparar um fluxo · Se fator de saúde está abaixo de 1,5 · verificado a cada 15 min · Em pausa');
    for (const type of ['LENDING', 'LIQUIDITY', 'STABLECOIN', 'YIELD', 'IDLE', 'REWARDS'] as const) expect(Object.hasOwn(portuguese, ruleKindLabel(guarding({}, guardianView(type)))), type).toBe(true);
    // One saved by a newer version is still a Guardian, and says why it is not checked.
    expect(ruleSummary(guarding({}, null), 'EN')).toBe('Guardian “My loan”: This condition needs a newer version of FloFi. It is not checked · Active');
  });
  it('says what happened at its last check for every outcome, never of a proposal, a price or a figure of the wallet', () => {
    for (const language of ['EN', 'PT'] as const) for (const lastOutcome of OUTCOMES) {
      const { text } = explainRuleStatus(guarding({ lastOutcome }), [entry(at, lastOutcome)], [], language);
      expect(text, lastOutcome).not.toMatch(/propos|recorded outcome|resultado registrado|\bprice\b|preço|1\.23|1,23|_/i);
      expect(text.split('\n'), lastOutcome).toHaveLength(2);
    }
    const lines = explainRuleStatus(guarding({ lastOutcome: 'CONDITION_STILL_MET' }), [entry(at, 'CONDITION_STILL_MET'), entry('2026-11-08T09:00:00.000Z', 'TRIGGERED')], [occurrence({ kind: 'PRICE', action: null })], 'EN').lines;
    expect(lines).toEqual(['This Guardian is active. Next check: Mon 16 Nov, 09:00 (Europe/Lisbon).', 'Last check: Mon 9 Nov, 09:00 (Europe/Lisbon) — its condition was still met. It tells you once, and again only after it was over.',
      'Last time its condition was met: Sun 8 Nov, 09:00 (Europe/Lisbon) — its condition was met and it alerted you.', 'Its alert from Mon 9 Nov, 09:00 (Europe/Lisbon) is open until Tue 10 Nov, 09:00 (Europe/Lisbon).'].map(line => line.replace(/ (?=\d\d:)/g, ' ')));
    expect(explainRuleStatus(guarding({ lastOutcome: null, lastEvaluationAt: null }), null, null, 'PT').lines.slice(1)).toEqual(['Ele ainda não foi verificado.', 'O FloFi não leu aqui o histórico dele.']);
    expect(explainRuleStatus(guarding({ state: 'PAUSED', lastOutcome: 'GUARDIAN_WALLET_REVOKED' }, guardianView('LENDING', { attention: 'REVOKED' })), [], [], 'EN').lines[0]).toBe('FloFi stopped this Guardian because the wallet left your account.');
    // The wallet is back: only its owner's word is missing.
    expect(explainRuleStatus(guarding({ state: 'PAUSED', lastOutcome: 'GUARDIAN_WALLET_REVOKED' }, guardianView('LENDING')), [], [], 'EN').lines[0]).toBe('This Guardian is paused: FloFi checks nothing until you resume it.');
  });
  it('for a model, tells its state and nothing its checks found, whatever they found and whether or not this version can read it', () => {
    const history = [entry(at, 'TRIGGERED')], alerts = [occurrence({ kind: 'PRICE', action: null, guardian: { targets: found.targets, prepare: 'REPAY' } })];
    for (const language of ['EN', 'PT'] as const) for (const guardian of [guardianView('LENDING', { report: found, attention: 'ALERT' }), null]) {
      const told = new Set(OUTCOMES.flatMap(lastOutcome => [[history, alerts], [[], []], [null, null]].map(([entries, list]) => explainRuleStatusForModel(guarding({ lastOutcome, pending: list?.length ?? 0 }, guardian), entries as never, list as never, language).text)));
      expect(told.size).toBe(1);
      expect([...told][0]).toMatch(language === 'EN' ? /\nWhat this Guardian found and its alerts are shown only in the FloFi app\.$/ : /\nO que este Guardian encontrou e os alertas dele são mostrados só no app do FloFi\.$/);
      expect([...told][0]).not.toMatch(/1\.23|Aave|alert from|condition was/);
    }
    // Every answer a model may read asks this one question, also of a Guardian from a newer version.
    expect([watchesWallet(guarding()), watchesWallet(guarding({}, null)), watchesWallet(rule()), watchesWallet({ expression: expression(price('eth', 'ETH', 'LT', '3000')) }), watchesWallet({ expression: expression(balance('usdc', 'GT', '1000')) })]).toEqual([true, true, false, false, true]);
  });
  it('every outcome and refusal has plain words in both languages', () => {
    for (const outcome of [...OUTCOMES, 'CONDITION_CLEARED', 'GUARDIAN_PREPARED', 'POSITION_LIQUIDATED']) expect([outcome, OUTCOME_LABEL[outcome] !== undefined && Object.hasOwn(portuguese, OUTCOME_LABEL[outcome]!)]).toEqual([outcome, true]);
    for (const code of ['GUARDIAN_INVALID', 'GUARDIAN_VERSION_UNSUPPORTED', 'GUARDIAN_SCOPE_INVALID', 'GUARDIAN_CONDITION_INVALID', 'GUARDIAN_RECIPE_INVALID', 'GUARDIAN_NOT_FOUND', 'GUARDIAN_EDIT_REQUIRED', 'GUARDIAN_TYPE_FIXED', 'GUARDIAN_WALLET_REVOKED', 'GUARDIAN_RECIPE_UNSUPPORTED', 'GUARDIAN_HAS_NO_RECIPE',
      'GUARDIAN_TARGET_REQUIRED', 'GUARDIAN_TARGET_NOT_FOUND', 'GUARDIAN_PREPARE_UNAVAILABLE', 'POSITION_NOT_FOUND', 'POSITION_RISK_NOT_STATED', 'POSITION_LIQUIDATED', 'POSITIONS_UNAVAILABLE', 'NO_OTHER_MARKET', 'NO_LENDING_MARKET', 'CONDITION_NO_LONGER_MET', 'CONDITION_UNKNOWN']) {
      const text = ERROR_TEXT[code];
      expect([code, text && portuguese[text] !== undefined && portuguese[text] !== text]).toEqual([code, true]);
      for (const words of [text!, portuguese[text!]!]) expect(words, code).not.toMatch(/—|_|\b(?:best|optimal|safe|profitable|melhor|seguro|lucrativo)\b/i);
    }
  });
});
describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: what the answers say of a change and of a condition', () => {
  it('a saved automation is edited on its page, and the chat still replaces it', () => {
    expect(automationFaq('SCHEDULE_CHANGE', 'EN')).toMatch(/choose Edit to change an automation’s condition, schedule, amount or limits.*Where Edit is not shown/s);
    expect(automationFaq('SCHEDULE_CHANGE', 'PT')).toMatch(/escolha Editar para mudar a condição, o horário, o valor ou os limites.*Onde Editar não aparece/s);
  });
  it('why it did not run is not only about a price', () => {
    expect(automationFaq('WHY_NOT_RUN', 'EN')).toContain('its condition was not met, or a value it needs could not be read'); expect(automationFaq('WHY_NOT_RUN', 'PT')).toContain('a condição não foi atingida, ou um valor de que ela precisa não pôde ser lido');
  });
});

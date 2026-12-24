// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-POSITION-GUARDIAN-001 (P12): the person's Guardians on Telegram. What they have is read under the grant of this chat and leaves only while it stands; a new one or a change is a link the
// owner confirms in FloFi. No model is configured in any of these conversations but the ones that count its calls or script what it asked for.
import { describe, expect, it, vi } from 'vitest';
import { guardianThreadOf } from '../../domain/guardian-channel';
import { GUARDIANS_PAGE, readGuardianLink } from '../../domain/guardian-link';
import { readGuardianCall } from '../../domain/guardian-spec';
import type { GuardianRule } from '../../domain/guardian-view';
import { EVM_A, EVM_B, guardianId, guardianRule, guardiansView, guardianView, minutesAgo, NOW, poolTarget, reading, report, ruleId, SOL_A, target } from '../../test-utils/guardian-fixture';
import { decideTurn, freshState, parseState, type ChannelState } from './conversation.ts';
import { outputSafe, pageLink } from './delivery.ts';
import type { TelegramPortfolio } from './portfolio.ts';

const loan = guardianRule(EVM_A, 'b', guardianView('LENDING', { attention: 'ALERT', report: report([target({ alerted: true, readings: [reading('HEALTH_FACTOR', '1.4213', 'TRUE')] })]) }));
const pool = guardianRule(EVM_A, 'c', guardianView('LIQUIDITY', { id: guardianId('b'), report: report([poolTarget()]) }), { name: 'WETH pool' });
const deposits = guardianRule(SOL_A, 'd', guardianView('YIELD', { id: guardianId('c') }), { name: 'Rates', state: 'PAUSED', lastEvaluationAt: null });
const recorded = (rule: GuardianRule) => ({ rule, occurrences: [], entries: [{ at: minutesAgo(5), outcome: 'TRIGGERED', occurrenceId: null, observation: null, detail: null, targets: rule.guardian?.report?.targets ?? [] },
  { at: minutesAgo(60 * 24 * 9), outcome: 'AUTOMATION_CREATED', occurrenceId: null, observation: null, detail: null }] });
/** Figures and names only a granted chat may see. */
const PRIVATE = /1[.,]42|1\.4213|My loan|WETH pool|0xa1a1|In range|Na faixa/;

function chat(options: { rules?: readonly GuardianRule[]; view?: Partial<ReturnType<typeof guardiansView>>; code?: string; grant?: 'NONE' | 'NOT_HERE'; language?: 'EN' | 'PT'; model?: boolean; surface?: 'TELEGRAM' | 'WHATSAPP' } = {}) {
  const read = vi.fn(async () => options.code ? { ok: false as const, code: options.code } : { ok: true as const, value: guardiansView(options.rules ?? [loan, pool, deposits], options.view) });
  const histories = vi.fn(async (rules: readonly GuardianRule[]) => rules.map(rule => ({ ok: true as const, value: recorded(rule) }))), agent = vi.fn(async () => ({ ok: true as const, text: 'A model wrote this.', intent: null, lifecycle: null }));
  const access: TelegramPortfolio = { tag: 'grant-one', wallets: [EVM_A, SOL_A], port: { balances: vi.fn(), snapshot: vi.fn() } as never, guardians: { view: read, histories } };
  const c = { read, histories, agent, access: options.grant === 'NONE' ? null : access as TelegramPortfolio | null, state: { ...freshState(options.language ?? 'EN'), greeted: true } as ChannelState, async say(text: string) {
    const turn = await decideTurn({ state: c.state, content: { kind: 'TEXT', text }, optedOut: false, interpret: options.model ? async () => ({ ok: false as const, code: 'COPILOT_UNAVAILABLE' as const }) : null, ...options.model ? { agent: agent as never } : {}, support: 's', privacy: 'p',
      surface: options.surface ?? 'TELEGRAM', now: () => Date.parse(NOW), ...options.grant === 'NOT_HERE' ? {} : { portfolio: c.access } });
    // What is kept between two messages is only what the store gives back.
    c.state = parseState(JSON.stringify(turn.state), 'EN');
    const link = turn.replies.at(-1)?.link ?? null;
    return { ...turn, text: turn.replies.map(reply => reply.text).join('\n'), link: link?.url ?? null, opened: readGuardianLink((link?.url ?? '').slice(GUARDIANS_PAGE.length)) };
  } };
  return c;
}

/** What the server returns for these calls of the model: each read by the reader it uses (`guardian-spec.ts`). */
const asking = (...calls: readonly object[]) => ({ ok: true, text: '', intent: null, lifecycle: null, asks: calls.map(call => { const read = readGuardianCall(call); if (!read.ok) throw new Error(`${read.code} ${read.field}`); return { kind: 'GUARDIANS', asked: read.call }; }) });

describe('the Guardians of a granted chat', () => {
  it('are listed with their state and what needs the person, with no model, and the answer is marked as private', async () => {
    const c = chat(), { outcome, privateReport, text, link } = await c.say('Show my Guardians');
    expect([outcome, privateReport, link]).toEqual(['GUARDIANS_READ', true, '/app/agents']);
    expect(text).toBe('1. My loan · Monitoring · Needs attention\nLoan Guardian · All positions · 0xa1a1…a1a1\nAave V3 · Base: Health factor 1.42\n\n2. WETH pool · Monitoring\nPool Guardian · All positions · 0xa1a1…a1a1\n\n3. Rates · Paused\nYield Guardian · All positions · So11…1112');
    expect((await chat({ language: 'PT' }).say('Mostre meus Guardians')).text).toContain('1. My loan · Monitorando · Requer atenção\nGuardian de empréstimo · Todas as posições · 0xa1a1…a1a1\nAave V3 · Base: Fator de saúde 1,42');
    expect((await c.say('Show my active Guardians')).text).not.toContain('Rates');
  });
  it('say what needs attention now, and never that nothing does while nobody is checking', async () => {
    const { text, link, privateReport } = await chat().say('Which positions currently require attention?');
    expect(text).toBe('1. My loan · Monitoring · Needs attention\nHealth factor is below 1.5.\nAave V3 · Base: Health factor 1.42'); expect([link, privateReport]).toEqual([`/app/agents?guardian=${ruleId('b')}`, true]);
    expect((await chat({ rules: [pool] }).say('Do any of my Guardians need attention?')).text).toBe('No Guardian needs your attention now.');
    expect((await chat({ rules: [deposits] }).say('Do any of my Guardians need attention?')).text).toBe('None of these Guardians is checking now.');
    expect((await chat({ rules: [{ ...pool, lastEvaluationAt: null }] }).say('Do any of my Guardians need attention?')).text).toBe('Your Guardians were not checked yet.');
    expect((await chat({ rules: [pool], language: 'PT' }).say('Algum dos meus Guardians precisa de atenção?')).text).toBe('Nenhum Guardian precisa da sua atenção agora.');
  });
  it('show one of them whole, and its history with the time each thing happened', async () => {
    const one = await chat().say('How is my loan Guardian?');
    expect(one.text).toBe('My loan · Monitoring · Needs attention\nCondition: health factor is below 1.5\nLoan Guardian · All positions · 0xa1a1…a1a1\nChecked 5 min ago · next in 10 min\nAlerts: FloFi\nAave V3 · Base: Health factor 1.42');
    const c = chat(), past = await c.say('Show the last alerts from my borrowing positions');
    expect(past.text).toBe('My loan · Monitoring · Needs attention\nWed 23 Dec, 08:55 (America/Sao_Paulo) · Alert\nAave V3 · Base: Health factor 1.42\nMon 14 Dec, 09:00 (America/Sao_Paulo) · Created'); expect(past.privateReport).toBe(true);
    expect(c.histories.mock.calls[0]![0].map(rule => rule.ruleId)).toEqual([ruleId('b')]);
    expect((await c.say('history of my loan Guardian in the last 3 days')).text).not.toContain('Created');
  });
  it('go on from the list: by place, by "it", and only under the same grant', async () => {
    const c = chat(); await c.say('Show my Guardians');
    expect((await c.say('the second one')).text).toContain('WETH pool · Monitoring\nCondition: price is out of range'); expect((await c.say('its history')).text).toContain('WETH pool · Monitoring\nWed 23 Dec, 08:55');
    expect((await c.say('pause it')).opened).toEqual({ kind: 'CHANGE', ruleId: ruleId('c'), op: 'PAUSE' });
    // The list is still what a place means after one of them was shown.
    expect((await c.say('the first one')).text).toContain('My loan'); expect((await c.say('the 7th one')).text).toBe('There is no number 7 in that list.');
    const other = chat(); await other.say('Show my Guardians'); other.access = { ...other.access!, tag: 'grant-two' };
    expect((await other.say('the second one')).outcome).toBe('NOT_UNDERSTOOD');
  });
  it('are looked up again among what the grant reads now: a rule of another account in the kept list is nobody’s', async () => {
    const c = chat(); await c.say('Show my Guardians');
    const theirs = guardianRule(EVM_B, 'e', guardianView('LENDING', { id: guardianId('e') }), { name: 'Somebody else' });
    c.state = { ...c.state, guardians: { ...c.state.guardians!, ids: [theirs.ruleId, ruleId('b')] } };
    const { text, link } = await c.say('the first one'); expect(text).toBe('There is no number 1 in that list.'); expect(link).toBe('/app/agents');
    for (const forged of [{ key: 'grant-one', ids: ['x'], types: [] }, { key: 'grant-one', ids: [ruleId('b')], types: ['PNL'] }, { key: 'grant-one', ids: [ruleId('b')], focus: ruleId('z'), types: [] }, { key: 1, ids: [ruleId('b')], types: [] }, { key: 'k', ids: Array(11).fill(ruleId('b')), types: [] }, 'x', null]) expect(guardianThreadOf(forged)).toBeNull();
  });
  it('leave nothing of theirs in what is kept for the chat, nor in the next request to a model', async () => {
    const own = chat();
    for (const text of ['Show my Guardians', 'the first one', 'its history', 'Which positions currently require attention?']) await own.say(text);
    expect(JSON.stringify(own.state)).not.toMatch(PRIVATE); expect(Object.keys(own.state.guardians ?? {}).sort()).toEqual(['focus', 'ids', 'key', 'types']);
    // With the agent the same requests are its typed calls, and it reads nothing of the answers either.
    const c = chat({ model: true });
    for (const [text, call] of [['Show my Guardians', { op: 'LIST' }], ['the first one', { op: 'STATUS', which: { ref: 'PLACES', places: [1] } }], ['its history', { op: 'HISTORY', which: { ref: 'SHOWN' } }], ['Which positions currently require attention?', { op: 'ATTENTION' }]] as const) {
      c.agent.mockResolvedValueOnce(asking(call) as never); const { outcome, text: said } = await c.say(text); expect(outcome, text).toBe('GUARDIANS_READ'); expect(said, text).toMatch(PRIVATE); }
    expect(JSON.stringify(c.state)).not.toMatch(PRIVATE); expect(Object.keys(c.state.guardians ?? {}).sort()).toEqual(['focus', 'ids', 'key', 'types']);
    await c.say('what is slippage?'); expect(c.agent).toHaveBeenCalledTimes(5); expect(JSON.stringify(c.agent.mock.calls)).not.toMatch(PRIVATE);
  });
  it('say what could not be read, and never call it none', async () => {
    const unread = { unread: [{ ...SOL_A, code: 'AUTOMATION_UNAVAILABLE' }] };
    expect((await chat({ rules: [loan], view: unread }).say('Show my Guardians')).text).toContain('Wallet So11…1112 could not be read.');
    expect((await chat({ rules: [], view: unread }).say('Show my Guardians')).text).toBe('Your Guardians could not be read now. Try again in a moment.\nWallet So11…1112 could not be read.');
    expect((await chat({ rules: [] }).say('Show my Guardians')).text).toBe('You have no Guardians yet.');
    const down = await chat({ code: 'AUTOMATION_UNAVAILABLE' }).say('Show my Guardians'); expect([down.outcome, down.text, down.privateReport]).toEqual(['GUARDIANS_NOT_READ', 'Guardians are unavailable right now. Try again in a moment.', undefined]);
    const c = chat(); c.histories.mockResolvedValueOnce([{ ok: false, code: 'AUTOMATION_UNAVAILABLE' }] as never);
    expect((await c.say('history of my loan Guardian')).text).toBe('My loan · Monitoring · Needs attention\nPart of the history could not be read.');
    expect((await chat().say('Show my stablecoin Guardians')).text).toBe('None of your Guardians is about that.');
  });
});

describe('without a grant', () => {
  it('nothing of theirs is read, and the answer says how to allow it', async () => {
    for (const [language, text, said] of [['EN', 'Show my Guardians', 'allow read-only access to your FloFi account portfolio'], ['PT', 'Mostre meus Guardians', 'permita a consulta ao portfólio']] as const) {
      const c = chat({ grant: 'NONE', language }), turn = await c.say(text);
      expect(turn.outcome).toBe('PORTFOLIO_CONSENT_REQUIRED'); expect(turn.text).toContain(said); expect(turn.privateReport).toBeUndefined(); expect(c.read).not.toHaveBeenCalled();
    }
    const off = await chat({ grant: 'NOT_HERE' }).say('Show my Guardians'); expect([off.outcome, off.link]).toEqual(['GUARDIANS_NOT_HERE', '/app/agents']);
  });
  it('a change names no Guardian: it links to the page and says that nothing changed', async () => {
    for (const text of ['Pause my Yield Guardian', 'Delete my loan Guardian', 'Resume my pool Guardians', 'Change my liquidation alert to 1.8']) {
      const c = chat({ grant: 'NONE' }), turn = await c.say(text);
      expect([turn.outcome, turn.text, turn.link, turn.privateReport], text).toEqual(['GUARDIAN_LINK', 'A Guardian is changed in FloFi, on the Agents page. Nothing was changed here.', '/app/agents', undefined]); expect(c.read).not.toHaveBeenCalled();
    }
    expect((await chat({ grant: 'NONE', language: 'PT' }).say('Pause meu Guardian de rendimento')).text).toBe('Um Guardian é alterado no FloFi, na página Agentes. Nada foi alterado aqui.');
    expect((await chat({ grant: 'NONE' }).say('Prepare a rebalance for my pool')).text).toBe('Open the Guardian or the position in FloFi to prepare the workflow.');
  });
  it('a new one is only the person’s own words, so it opens the form filled in, whatever they allowed', async () => {
    for (const grant of ['NONE', 'NOT_HERE', undefined] as const) {
      const c = chat(grant ? { grant } : {}), turn = await c.say('Notify me when my health factor on Aave falls below 1.4');
      expect([turn.outcome, turn.privateReport]).toEqual(['GUARDIAN_LINK', undefined]); expect(c.read).not.toHaveBeenCalled();
      expect(turn.text).toBe('Loan Guardian · Aave V3\nCondition: health factor is below 1.4\nCreate it in FloFi: the form opens filled in.');
      expect(turn.opened).toMatchObject({ kind: 'DRAFT', draft: { type: 'LENDING', mode: 'NOTIFY', scope: { kind: 'WALLET', protocols: ['Aave V3'] }, expression: { root: { metric: 'HEALTH_FACTOR', comparison: 'LT', value: '1.4' } } } });
    }
  });
});

describe('a new Guardian and a change, as links', () => {
  it('one form for each kind a message names, and FloFi’s own starting point said to be one', async () => {
    const c = chat(), turn = await c.say('Monitor all my DeFi positions');
    expect(turn.replies.map(reply => readGuardianLink(reply.link!.url.slice(GUARDIANS_PAGE.length)))).toMatchObject([{ draft: { type: 'LENDING' } }, { draft: { type: 'LIQUIDITY' } }]);
    for (const reply of turn.replies) { expect(reply.text).toContain('This condition is a starting point.'); expect(outputSafe({ ...reply, link: { ...reply.link!, url: `https://flofi.example${reply.link!.url}` } }, 'https://flofi.example')).toBe(true); expect(pageLink(reply.link!.url)).toBe(true); }
    const pt = await chat({ language: 'PT' }).say('Crie um Guardian para minha posição na Aave');
    expect(pt.text).toBe('Guardian de empréstimo · Aave V3\nCondição: fator de saúde está abaixo de 1,5\nEsta condição é um ponto de partida.\nCrie no FloFi: o formulário abre preenchido.');
  });
  it('what a link cannot hold is left for the form, and said: a wider scope is never written in its place', async () => {
    const pair = await chat().say('Notify me when my WETH/USDC pool goes out of range'); expect(pair.opened).toMatchObject({ draft: { type: 'LIQUIDITY', scope: null } }); expect(pair.text).toContain('In the form, choose what it watches.');
    const open = await chat().say('Notify me when my health factor on Kamino falls below 1.4'); expect(open.opened).toMatchObject({ draft: { type: 'LENDING', expression: null } }); expect(open.text).toContain('In the form, choose the condition.');
    expect((await chat().say('Monitor my Morpho loan'))).toMatchObject({ text: 'FloFi does not read Morpho, so no Guardian can watch it.', link: null });
  });
  it('a change to one Guardian is named, says what stays until it is confirmed, and holds only what changes', async () => {
    const edit = await chat().say('Change my liquidation alert to 1.8');
    expect(edit.text).toBe('To change “My loan”, confirm in FloFi. It stays as it is until then.\nCondition: health factor is below 1.5 → health factor is below 1.8'); expect(edit.privateReport).toBe(true);
    expect(edit.opened).toMatchObject({ kind: 'CHANGE', ruleId: ruleId('b'), op: 'EDIT', edit: { type: 'LENDING', expression: { root: { value: '1.8' } } } }); expect(Object.keys((edit.opened as { edit: object }).edit)).toEqual(['type', 'expression']);
    // A change that is not of the condition is said too: this one ends the alerts.
    const quiet = await chat().say('Change my loan Guardian to only monitor');
    expect(quiet.opened).toMatchObject({ op: 'EDIT', edit: { mode: 'MONITOR' } }); expect(quiet.text).toContain('\nWhat it does: Notify me → Only record');
    expect((await chat().say('Resume my Yield Guardian'))).toMatchObject({ text: 'To resume “Rates”, confirm in FloFi. It stays paused until then.', opened: { op: 'RESUME', ruleId: ruleId('d') } });
    // Already so: there is nothing to confirm.
    expect((await chat().say('Pause my Yield Guardian'))).toMatchObject({ text: 'Rates · Paused', link: `/app/agents?guardian=${ruleId('d')}` });
    expect((await chat({ language: 'PT' }).say('Exclua meu Guardian de empréstimo')).text).toBe('Para excluir “My loan”, confirme no FloFi. Ele continua ativo até lá.');
  });
  it('is worded as the link carries it: a price difference wider than a link may hold is brought down, and that is said', async () => {
    const expression = pool.guardian!.expression, prepares = (slippageBps: number) => guardianRule(EVM_A, 'c', guardianView('LIQUIDITY', { id: guardianId('b'), mode: 'PREPARE', expression, recipe: { kind: 'REBALANCE', range: { kind: 'KEEP_WIDTH' }, slippageBps } }), { name: 'WETH pool' });
    const ask = 'Change my pool Guardian to prepare a rebalance with 3% slippage', wide = 'A link carries a price difference of up to 1%. A wider one is set in the form.', head = 'To change “WETH pool”, confirm in FloFi. It stays as it is until then.';
    const edit = await chat({ rules: [pool] }).say(ask); expect(edit.opened).toMatchObject({ op: 'EDIT', edit: { mode: 'PREPARE', recipe: { kind: 'REBALANCE', slippageBps: 100 } } });
    expect(edit.text).toBe(`${head}\nWhat it does: Notify me → Prepare a workflow\nWorkflow: — → Rebalance the position (New range: Same width as now, Max price difference: 1%)\n${wide}`);
    // The limit it already has is the most a link holds: nothing changes, and the answer says why.
    expect((await chat({ rules: [prepares(100)] }).say(ask)).text).toBe(`${head}\n${wide}`);
    expect((await chat({ rules: [prepares(50)] }).say('Change my pool Guardian to prepare a rebalance with 1% slippage')).text).not.toContain('A link carries');
    expect((await chat({ rules: [pool], language: 'PT' }).say('Altere meu Guardian de liquidez para preparar um rebalanceamento com 3% de slippage')).text).toContain('Diferença máxima de preço: 1%)\nUm link leva uma diferença de preço de até 1%. Uma maior é definida no formulário.');
    const made = await chat().say('Create a Guardian for my pools that prepares a rebalance with 3% slippage'); expect(made.opened).toMatchObject({ kind: 'DRAFT', draft: { recipe: { slippageBps: 100 } } }); expect(made.text).toContain(wide);
  });
  it('several at once, and one that cannot be read by this FloFi, go to the page', async () => {
    const { text, link, opened } = await chat().say('Pause all my Guardians'); expect(text).toContain('Nothing was changed here.\nMy loan · Monitoring'); expect([link, opened]).toEqual(['/app/agents', null]);
    const newer = guardianRule(EVM_A, 'f', null, { name: 'Newer' }); expect((await chat({ rules: [newer] }).say('Show my Guardians')).text).toBe('1. Newer · Needs a newer version of FloFi\nGuardian');
  });
  it('a model that understood the message names what is asked in closed fields, and FloFi answers under the same rules', async () => {
    const asks = (...calls: readonly object[]) => { const c = chat({ model: true }); c.agent.mockResolvedValue(asking(...calls) as never); return c; };
    const seen = await asks({ op: 'STATUS', where: { types: ['LENDING'] } }).say('bora ver como anda a vigia do meu empréstimo por aí'); expect(seen.text).toContain('My loan'); expect([seen.outcome, seen.privateReport]).toEqual(['GUARDIANS_READ', true]);
    // A number the person did not write is used and said to be one to check: 1.3 is theirs, 9 is the model's.
    const watch = (value: string) => ({ op: 'CREATE', guardians: [{ type: 'LENDING', protocols: ['Aave V3'], conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: value }] }] }), check = 'Confira os números no formulário: alguns não estão nas suas mensagens.';
    const made = await asks(watch('1.3')).say('se liga no meu rolo da Aave, me dá um toque quando a saúde bater 1.3');
    expect(made.opened).toMatchObject({ kind: 'DRAFT', draft: { type: 'LENDING', scope: { protocols: ['Aave V3'] }, expression: { root: { metric: 'HEALTH_FACTOR', value: '1.3' } } } }); expect(made.text).not.toContain(check);
    const invented = await asks(watch('9')).say('se liga no meu rolo na Aave aí, me dá um toque'); expect(JSON.stringify(invented.opened)).toContain('"9"'); expect(invented.text).toContain(check);
    const off = chat({ model: true, grant: 'NONE' }); off.agent.mockResolvedValue(asking({ op: 'LIST' }) as never);
    expect((await off.say('bora ver as vigias aí')).outcome).toBe('PORTFOLIO_CONSENT_REQUIRED'); expect(off.read).not.toHaveBeenCalled();
  });
  it('several of one message are one answer from one read: what only links together is one message, and two changes of one Guardian are one link', async () => {
    const say = async (text: string, calls: readonly object[], options: Parameters<typeof chat>[0] = {}) => { const c = chat({ model: true, ...options }); c.agent.mockResolvedValue(asking(...calls) as never); return { c, turn: await c.say(text) }; };
    const both = await say('list them all and tell me what needs me, and pause the loan one', [{ op: 'LIST' }, { op: 'ATTENTION' }, { op: 'PAUSE', which: { ref: 'MATCHING' }, where: { types: ['LENDING'] } }]);
    expect(both.c.read).toHaveBeenCalledTimes(1); expect(both.turn).toMatchObject({ outcome: 'GUARDIANS_READ', privateReport: true });
    expect(both.turn.replies.map(reply => reply.link?.url.split('#')[0])).toEqual(['/app/agents', `/app/agents?guardian=${ruleId('b')}`, '/app/agents']); expect(both.turn.replies.at(-1)!.text).toBe('To pause “My loan”, confirm in FloFi. It keeps running until then.');
    expect(both.turn.opened).toEqual({ kind: 'CHANGE', ruleId: ruleId('b'), op: 'PAUSE' });
    const where = { types: ['LENDING'] }, edit = await say('make the loan one 1.8 and only once a day', [{ op: 'EDIT', which: { ref: 'MATCHING' }, where, set: { threshold: { value: '1.8', unit: 'RATIO' } } }, { op: 'EDIT', which: { ref: 'MATCHING' }, where, set: { cooldownMinutes: 1440 } }]);
    expect(edit.turn.replies).toHaveLength(1); expect(edit.turn.opened).toMatchObject({ op: 'EDIT', edit: { expression: { root: { value: '1.8' } }, cooldownMinutes: 1440 } });
    // Without the grant what would show one asks for it, and the new one still gets its link.
    const none = await say('mostra meus guardians e cria um pro meu empréstimo', [{ op: 'LIST' }, { op: 'CREATE', guardians: [{ type: 'LENDING' }] }], { grant: 'NONE', language: 'PT' });
    expect(none.c.read).not.toHaveBeenCalled(); expect(none.turn.replies[0]!.text).toContain('permita a consulta ao portfólio'); expect(none.turn.opened).toMatchObject({ kind: 'DRAFT', draft: { type: 'LENDING' } }); expect(none.turn.privateReport).toBeUndefined();
  });
  it('are answered before anything else reads the words where no agent does; other requests stay where they were', async () => {
    const c = chat();
    for (const text of ['Can you warn me about my health factor?', 'Quais dos meus Guardians estão ativos?', 'Pause my Aave Guardian']) expect((await c.say(text)).outcome, text).toMatch(/^GUARDIAN/);
    for (const text of ['monitor BONK on Solana', 'what is a Guardian?', 'pause my automations']) expect((await c.say(text)).outcome, text).not.toMatch(/^GUARDIAN/);
    expect((await chat({ surface: 'WHATSAPP', grant: 'NOT_HERE' }).say('Show my Guardians')).outcome).toBe('NOT_UNDERSTOOD');
  });
  it('with the agent the typed sentence is the model\'s, and only a look at them is answered when the provider fails', async () => {
    const c = chat({ model: true });
    for (const text of ['Can you warn me about my health factor?', 'Quais dos meus Guardians estão ativos?', 'Pause my Aave Guardian']) expect((await c.say(text)).text, text).toBe('A model wrote this.');
    expect(c.agent).toHaveBeenCalledTimes(3); expect(c.read).not.toHaveBeenCalled();
    c.agent.mockResolvedValue({ ok: false, code: 'COPILOT_BUSY' } as never);
    expect(await c.say('Quais dos meus Guardians estão ativos?')).toMatchObject({ outcome: 'GUARDIANS_READ', privateReport: true });
    for (const text of ['Pause my Aave Guardian', 'Can you warn me about my health factor?']) expect(await c.say(text), text).toMatchObject({ outcome: 'COPILOT_FAILED', link: null });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { automationCapabilityIssue, automationWalletKind, groundAutomationDraft, parseAutomationDraft, proposalWords, rescheduleDraft, type AutomationDraft } from './copilot-automation';
import { parseCopilotIntentV2 } from './copilot-intent-v2';
import { validateAutomationInput } from '../automations/definition';
import { expressionText } from '../automations/expression';
import { CopilotSession } from './copilot-session.test-harness';

const draft = (patch: Partial<AutomationDraft> = {}): AutomationDraft => ({ kind: 'SCHEDULED_DCA', asset: 'ETH', side: 'BUY', network: 'BASE_SEPOLIA', amount: '10', spendAsset: 'USDC', time: '09:00', condition: null, threshold: null, percent: null,
  frequency: null, weekday: null, timezone: null, ...patch });
describe('Copilot Automation interpretation and grounding', () => {
  it('accepts only a typed automation interpretation with no authority fields', () => {
    expect(parseCopilotIntentV2({ version: '2', language: 'PT', kind: 'AUTOMATION', draft: draft() })).toMatchObject({ kind: 'AUTOMATION', draft: draft() });
    for (const key of ['execute', 'sign', 'executionMode', 'owner', 'transaction', 'signature']) expect(() => parseAutomationDraft({ ...draft(), [key]: true })).toThrow();
  });
  it.each([
    'Buy 10 USDC of ETH every day at 9:00 on Ethereum.',
    'Compra 10 USDC de ETH todos os dias às 9h na Ethereum.',
  ])('grounds an explicitly named Ethereum automation with owner confirmation: %s', text => {
    const result = groundAutomationDraft(draft({ network: 'ETHEREUM' }), text, 'Europe/Lisbon');
    expect(result).toMatchObject({ kind: 'PROPOSAL', input: { action: { network: 'ethereum', amount: '10' } } });
    if (result.kind !== 'PROPOSAL') throw Error(result.message);
    expect(validateAutomationInput(result.input, Date.now()).ok).toBe(true);
    expect(result.input).not.toHaveProperty('executionMode');
  });
  it('does not infer Ethereum Mainnet from an absent network or testnet wording', () => {
    for (const text of ['Buy 10 USDC of ETH on Base every Monday and Tuesday at 09:00.', 'Compre 10 USDC de ETH na Base toda segunda e terça às 9h.', 'Buy 10 USDC of ETH every day at 9:00.', 'Buy 10 USDC of ETH every day at 9:00 on Ethereum testnet.']) {
      expect(groundAutomationDraft(draft({ network: 'ETHEREUM' }), text, 'UTC').kind).toBe('CLARIFICATION');
    }
  });
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: Base Sepolia trades WETH only (no native ETH swap there), so these requests name WETH.
  it.each(['Buy 10 USDC of WETH every day at 9:00 on Base Sepolia.', 'Todo dia às 9:00 compre 10 USDC de WETH na Base Sepolia.', 'Compra 10 USDC de WETH todos os dias às 9h na Base Sepolia.'])('grounds daily DCA: %s', text => {
    const result = groundAutomationDraft(draft({ asset: 'WETH' }), text, 'Europe/Lisbon');
    expect(result.kind).toBe('PROPOSAL');
    if (result.kind !== 'PROPOSAL') throw Error(result.message);
    expect(result.input).toMatchObject({ kind: 'SCHEDULED_DCA', schedule: { frequency: 'DAILY', time: '09:00', timezone: 'Europe/Lisbon' }, action: { kind: 'ROUTE', asset: 'WETH', network: 'base-sepolia', amount: '10', side: 'BUY' }, limits: { maxAmountPerExecution: '10' } });
    expect(validateAutomationInput(result.input, Date.now()).ok).toBe(true);
    expect(result.input).not.toHaveProperty('executionMode');
  });
  it.each([
    'Buy 10 USDC worth of ETH on Base every Monday at 09:00.',
    'Compre 10 USDC de ETH na Base toda segunda-feira às 9h.',
  ])('grounds weekly schedules only from the user’s explicit words: %s', text => {
    const result = groundAutomationDraft(draft({ network: 'BASE' }), text, 'America/Sao_Paulo');
    expect(result).toMatchObject({ kind: 'PROPOSAL', input: { schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00', timezone: 'America/Sao_Paulo' }, action: { network: 'base', amount: '10' } } });
    if (result.kind === 'PROPOSAL') expect(validateAutomationInput(result.input, Date.now()).ok).toBe(true);
  });
  it('asks for the missing weekly time and refuses ambiguous multiple schedules', () => {
    expect(groundAutomationDraft(draft({ network: 'BASE', time: null }), 'Buy 10 USDC worth of ETH on Base every Monday.', 'UTC')).toMatchObject({ kind: 'CLARIFICATION', missing: ['time'] });
    for (const text of ['Buy 10 USDC of ETH on Base every Monday and every Tuesday at 09:00.', 'Buy 10 USDC of ETH on Base every day and every Monday at 09:00.']) {
      expect(groundAutomationDraft(draft({ network: 'BASE' }), text, 'UTC')).toMatchObject({ kind: 'CLARIFICATION', missing: ['schedule'] });
    }
  });
  it.each([
    ['EN', 'Buy 10 USDC of ETH on Base every week at 09:00.', 'Monday.'],
    ['PT', 'Compre 10 USDC de ETH na Base toda semana às 9h.', 'Segunda-feira.'],
  ] as const)('retains an explicitly weekly request through a bare weekday clarification (%s)', (language, text, answer) => {
    const session = new CopilotSession(), workflow = session.workflow;
    const intent = { version: '2', language, kind: 'AUTOMATION', draft: draft({ network: 'BASE' }) };
    expect(session.say(text, intent)).toMatchObject({ kind: 'CLARIFICATION' });
    const result = session.say(answer, intent);
    expect(result).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: {
      schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' }, action: { network: 'base', amount: '10' },
    } });
    expect(session.workflow).toBe(workflow); expect(session.pending).toBeNull();
    expect(result?.automation).not.toHaveProperty('executionMode');
  });
  it('keeps the chosen weekday when the next clarification fills a missing time', () => {
    const session = new CopilotSession();
    const intent = { version: '2', language: 'EN', kind: 'AUTOMATION', draft: draft({ network: 'BASE', time: null }) };
    expect(session.say('Buy 10 USDC of ETH on Base every week.', intent)).toMatchObject({ kind: 'CLARIFICATION' });
    expect(session.say('Monday', intent)).toMatchObject({ kind: 'CLARIFICATION', text: 'At what time should FloFi check this routine?' });
    expect(session.say('09:00')).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: {
      schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' },
    } });
  });
  it.each([
    'Buy 10 USDC of ETH on Base weekly at 09:00.\nMonday and Tuesday.',
    'Compre 10 USDC de ETH na Base toda semana às 9h.\nSegunda e terça.',
    'Buy 10 USDC of ETH on Base on Monday at 09:00.',
    'Buy 10 USDC of ETH on Base every other week at 09:00.\nMonday.',
    'Buy 10 USDC of ETH on Base bi-weekly at 09:00.\nMonday.',
    'Buy 10 USDC of ETH on Base weekly except Monday at 09:00.',
  ])('does not invent or narrow a recurring schedule from unsupported wording: %s', text => {
    expect(groundAutomationDraft(draft({ network: 'BASE' }), text, 'UTC')).toMatchObject({ kind: 'CLARIFICATION', missing: ['schedule'] });
  });
  it.each([
    ['If ETH falls below $3000, prepare a buy of 50 USDC of WETH on Base Sepolia.', 'PRICE_BELOW', 'BUY', '50', 'USDC', '3000'],
    ['Se ETH cair abaixo de $3000, prepara uma compra de 50 USDC de WETH na Base Sepolia.', 'PRICE_BELOW', 'BUY', '50', 'USDC', '3000'],
    ['If ETH rises above $5000, prepare a sell of 0.1 WETH on Base Sepolia.', 'PRICE_ABOVE', 'SELL', '0.1', 'WETH', '5000'],
  ] as const)('grounds a crossing: %s', (text, condition, side, amount, spendAsset, threshold) => {
    // The condition observes ETH's price; the action trades exactly the WETH named.
    expect(groundAutomationDraft(draft({ kind: 'PRICE_TRIGGER', asset: 'WETH', condition, side, amount, spendAsset, threshold, time: null }), text, 'UTC')).toMatchObject({ kind: 'PROPOSAL', input: { kind: 'PRICE_TRIGGER', condition: { type: condition, asset: 'ETH', threshold, checkEveryMinutes: 15 }, action: { asset: 'WETH', side, amount } } });
  });
  // BUILD-AUTOMATION-002: percentage moves. The percentage and the reference price must both be in the user's words; words such as
  // "automatically" or a weekly maximum in the text never become a mode or a limit (the draft has no field for either).
  it.each([
    ['If ETH drops 5% from $3000, buy 50 USDC of WETH on Base Sepolia automatically, max 200 USDC/week.', 'PERCENT_DROP', '5'],
    ['Se ETH cair 5% a partir de $3000, compra 50 USDC de WETH na Base Sepolia.', 'PERCENT_DROP', '5'],
    ['If ETH rises 7.5% from 3000 USD, buy 50 USDC of WETH on Base Sepolia.', 'PERCENT_RISE', '7.5'],
  ] as const)('grounds a percentage move from a stated reference: %s', (text, condition, percent) => {
    const result = groundAutomationDraft(draft({ kind: 'PRICE_TRIGGER', asset: 'WETH', condition, threshold: '3000', percent, amount: '50', time: null }), text, 'UTC');
    expect(result).toMatchObject({ kind: 'PROPOSAL', input: { kind: 'PRICE_TRIGGER', condition: { type: condition, asset: 'ETH', reference: '3000', percent, checkEveryMinutes: 15 },
      action: { kind: 'ROUTE', asset: 'WETH', network: 'base-sepolia', amount: '50', side: 'BUY' }, limits: { maxAmountPerExecution: '50', maxAmountPerPeriod: null } } });
    if (result.kind === 'PROPOSAL') { expect(validateAutomationInput(result.input, Date.now()).ok).toBe(true); expect(result.input).not.toHaveProperty('executionMode'); }
  });
  it.each([
    [draft({ kind: 'PRICE_TRIGGER', condition: 'PERCENT_DROP', threshold: '3000', percent: '5', amount: '50', time: null }), 'If ETH drops 5%, buy 50 USDC of ETH on Base Sepolia automatically.', 'From which USD reference price should the percentage be measured?'],
    [draft({ kind: 'PRICE_TRIGGER', condition: 'PERCENT_DROP', threshold: '3000', percent: '5', amount: '50', time: null }), 'If ETH drops from $3000, buy 50 USDC of ETH on Base Sepolia.', 'By what percentage, and in which direction, should the price move?'],
    [draft({ kind: 'PRICE_TRIGGER', condition: 'PERCENT_RISE', threshold: '3000', percent: '5', amount: '50', time: null }), 'If ETH drops 5% from $3000, buy 50 USDC of ETH on Base Sepolia.', 'By what percentage, and in which direction, should the price move?'],
  ] as const)('asks instead of inferring a reference, a percentage or a direction (%#)', (raw, text, message) => {
    expect(groundAutomationDraft(raw, text, 'UTC')).toEqual({ kind: 'CLARIFICATION', message, missing: message.startsWith('From which') ? ['threshold'] : ['percent', 'condition'] });
  });
  it('parses the percentage strictly', () => {
    expect(parseAutomationDraft(draft({ kind: 'PRICE_TRIGGER', condition: 'PERCENT_DROP', threshold: '3000', percent: '12.25' })).percent).toBe('12.25');
    for (const percent of ['5%', '-5', '12.345', '10000']) expect(() => parseAutomationDraft({ ...draft(), percent })).toThrow();
    const legacy: Record<string, unknown> = { ...draft() };
    delete legacy.percent;
    expect(() => parseAutomationDraft(legacy)).toThrow();
  });
  it.each(['Every day at 8:00 check ETH for me.', 'Todos os dias às 8h verifica ETH para mim.'])('grounds read-only daily watch: %s', text => {
    expect(groundAutomationDraft(draft({ kind: 'DAILY_WATCH', side: null, amount: null, spendAsset: null, network: null, time: '08:00' }), text, 'UTC')).toMatchObject({ kind: 'PROPOSAL', input: { kind: 'DAILY_WATCH', watch: { assets: ['ETH'] } } });
  });
  it.each([
    [draft({ amount: null, time: null, network: null }), 'Compre ETH todo dia.'],
    [draft({ kind: 'PRICE_TRIGGER', condition: 'PRICE_BELOW', threshold: null, amount: null }), 'Se ETH cair, compra.'],
    [draft({ network: 'BASE' }), 'Buy 10 USDC of ETH every day at 9:00.'],
    [draft({ network: 'BASE' }), 'Buy 10 USDC of ETH every day at 9:00 on Base Sepolia.'],
    [draft({ amount: '100' }), 'Buy 10 USDC of ETH every day at 9:00 on Base Sepolia.'],
    [draft({ time: '10:00' }), 'Buy 10 USDC of ETH every day at 9:00 on Base Sepolia.'],
    [draft({ side: 'SELL' }), 'Buy 10 USDC of ETH every day at 9:00 on Base Sepolia.'],
  ])('clarifies absent or invented values', (value, text) => {
    expect(groundAutomationDraft(value as AutomationDraft, text as string, 'UTC').kind).toBe('CLARIFICATION');
  });
  it('refuses BTC execution without substituting another asset', () => {
    expect(groundAutomationDraft(draft({ asset: 'BTC' }), 'Buy 10 USDC of BTC every day at 9 on Base Sepolia', 'UTC')).toMatchObject({ kind: 'UNSUPPORTED' });
  });
  it.each(['If ETH falls below 3000 euros, prepare a buy of 50 USDC on Base Sepolia.',
    'If ETH falls below 3000, prepare a buy of 50 USDC on Base Sepolia.'])('clarifies an absent USD price unit: %s', text => {
    expect(groundAutomationDraft(draft({ kind: 'PRICE_TRIGGER', condition: 'PRICE_BELOW', threshold: '3000', amount: '50', time: null }), text, 'UTC').kind).toBe('CLARIFICATION');
  });
  it('refuses a named unsupported network and never substitutes an enabled route', () => {
    // BUILD-FLOFI-AUTOMATION-MULTICHAIN-001 (intentional change): Arbitrum One is now an automation route, so the refusal is shown with networks
    // that still have none (its test network, and a network outside FloFi's automation catalog).
    expect(groundAutomationDraft(draft({ network: 'ARBITRUM_SEPOLIA' }), 'Buy 10 USDC of ETH every day at 9:00 on Arbitrum Sepolia.', 'UTC').kind).toBe('UNSUPPORTED');
    expect(groundAutomationDraft(draft({ network: 'OTHER' }), 'Buy 10 USDC of ETH every day at 9:00 on Optimism.', 'UTC').kind).toBe('UNSUPPORTED');
  });
  it('asks for the exact token of any other asset, and never puts a listed one in its place', () => {
    for (const text of ['Buy 10 USDC of BONK every day at 9:00.', 'Buy 10 USDC of BONK instead of ETH every day at 9:00.'])
      expect(groundAutomationDraft(draft({ asset: 'OTHER' }), text, 'UTC')).toMatchObject({ kind: 'CLARIFICATION', message: expect.stringContaining('Which exact token?') });
  });
  it('does not turn a SOL price condition into an ETH condition using a second asset mention', () => {
    expect(groundAutomationDraft(draft({ kind: 'PRICE_TRIGGER', condition: 'PRICE_BELOW', threshold: '3000', amount: '50', time: null }),
      'If SOL falls below $3000, prepare a buy of 50 USDC of ETH on Base Sepolia.', 'UTC').kind).toBe('CLARIFICATION');
  });
  it('grounds a network clarification in the open request without changing the workflow', () => {
    const session = new CopilotSession();
    const workflow = session.workflow;
    expect(session.say('Buy 10 USDC of WETH every day at 9:00.', { version: '2', language: 'EN', kind: 'AUTOMATION', draft: draft({ asset: 'WETH', network: null }) })).toMatchObject({ kind: 'CLARIFICATION' });
    expect(session.say('Base Sepolia.', { version: '2', language: 'EN', kind: 'AUTOMATION', draft: draft({ asset: 'WETH' }) })).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { action: { asset: 'WETH', network: 'base-sepolia' } } });
    expect(session.workflow).toBe(workflow); expect(session.pending).toBeNull();
    expect(session.say('Buy WETH every day.', { version: '2', language: 'EN', kind: 'AUTOMATION', draft: draft({ asset: 'WETH' }) })).toMatchObject({ kind: 'CLARIFICATION' });
  });
  it('re-schedules an unsaved proposal only from schedule words, never from a new request (BUILD-FLOFI-UNIFIED-COPILOT-001)', () => {
    const now = Date.parse('2026-11-15T12:00:00Z');
    const grounded = groundAutomationDraft(draft({ asset: 'WETH' }), 'Buy 10 USDC of WETH every day at 9:00 on Base Sepolia.', 'UTC', now);
    expect(grounded.kind).toBe('PROPOSAL');
    const input = (grounded as { input: Parameters<typeof rescheduleDraft>[0] }).input;
    expect(rescheduleDraft(input, 'muda para segunda', now)).toMatchObject({ schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' }, action: { amount: '10' } });
    expect(rescheduleDraft(input, 'change it to 10:30', now)).toMatchObject({ schedule: { frequency: 'DAILY', time: '10:30' } });
    // A new request with its own asset or verb is never folded into the shown proposal; the model reads it and its amount comes from the user.
    expect(rescheduleDraft(input, 'Buy ETH every day.', now)).toBeNull();
    expect(rescheduleDraft(input, 'compra SOL toda segunda', now)).toBeNull();
    expect(rescheduleDraft(input, 'todo dia 5', now)).toBeNull();
  });
  it('an open automation question is answered by that request, and an earlier unsaved proposal stops being "this automation" once another request is resolved', () => {
    const session = new CopilotSession();
    const automation = (patch: Partial<AutomationDraft>) => ({ version: '2', language: 'EN', kind: 'AUTOMATION', draft: draft({ asset: 'WETH', ...patch }) });
    expect(session.say('Buy 10 USDC of WETH every day at 9:00 on Base Sepolia.', automation({}))).toMatchObject({ kind: 'AUTOMATION_PROPOSAL' });
    expect(session.say('Also buy WETH with 5 USDC on Base Sepolia.', automation({ amount: '5', time: null }))).toMatchObject({ kind: 'CLARIFICATION' });
    // "every Monday at 9am" answers the open question (the model reads it with the request); it never reschedules the first proposal locally.
    const answered = session.say('every day at 10:00', automation({ amount: '5', time: '10:00' }))!;
    expect(answered).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { action: { amount: '5' } } });
    expect(session.turns.at(-1)!.request).not.toBeNull();
    // A question about an unsaved proposal is answered, never applied as a new schedule.
    const asked = session.say('is 11:00 ok?', { version: '2', language: 'EN', kind: 'QUESTION', topic: 'AUTOMATIONS', target: null })!;
    expect(asked.kind).not.toBe('AUTOMATION_PROPOSAL');
  });
});

describe('BUILD-FLOFI-UX-AUTOMATION-001: the schedule the person already gave is never asked again', () => {
  const sol = (patch: Partial<AutomationDraft> = {}): AutomationDraft => draft({ asset: 'SOL', network: 'SOLANA', amount: '1', spendAsset: 'USDC', time: '12:00',
    frequency: 'WEEKLY', weekday: 'SATURDAY', ...patch });
  const automation = (patch: Partial<AutomationDraft> = {}) => ({ version: '2', language: 'PT', kind: 'AUTOMATION', draft: sol(patch) });
  it('reproduces the production conversation: a weekday said before the request opened, then "sabado" without an accent, ends in a proposal', () => {
    const session = new CopilotSession();
    session.timezone = 'Europe/Lisbon';
    // The model answered the first message itself (no proposal yet): the person's words stay in the conversation.
    expect(session.say('vc consegue fazer uma compra recorrente de sol toda sábado as 12:00?',
      { version: '2', language: 'PT', kind: 'QUESTION', topic: 'AUTOMATIONS', target: null })!.kind).not.toBe('AUTOMATION_PROPOSAL');
    // Only the network is missing now: FloFi asks for it, never again for the weekday.
    expect(session.say('1 usdc por semana quero comprar SOL', automation({ network: null }))).toMatchObject({ kind: 'CLARIFICATION',
      text: 'Which network should this automation use? Name the test network or mainnet explicitly.' });
    expect(session.say('sabado, na rede solana', automation())).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: {
      kind: 'SCHEDULED_DCA', schedule: { frequency: 'WEEKLY', weekday: 6, time: '12:00', timezone: 'Europe/Lisbon' }, action: { asset: 'SOL', network: 'solana', amount: '1', side: 'BUY' } } });
  });
  it.each([
    ['Muda para domingo.', { weekday: 'SUNDAY' as const }, { frequency: 'WEEKLY', weekday: 7, time: '12:00' }],
    ['Prefiro às 15h.', { time: '15:00' }, { frequency: 'WEEKLY', weekday: 6, time: '15:00' }],
    ['Faz isso diariamente.', { frequency: 'DAILY' as const, weekday: null }, { frequency: 'DAILY', weekday: null, time: '12:00' }],
  ])('follows a change of the schedule in context: %s', (change, patch, schedule) => {
    const session = new CopilotSession();
    expect(session.say('Quero comprar 1 USDC de SOL todo sábado às 12h na Solana.', automation())).toMatchObject({ kind: 'AUTOMATION_PROPOSAL' });
    expect(session.say(change, automation(patch))).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { schedule } });
  });
  it('builds the proposal from natural wording spread across messages ("Toda semana, no sábado", "Pode montar")', () => {
    const session = new CopilotSession();
    expect(session.say('Quero comprar SOL com 1 USDC na rede Solana.', automation({ time: null, frequency: null, weekday: null }))!.kind).toBe('CLARIFICATION');
    expect(session.say('Toda semana, no sábado.', automation({ time: null }))).toMatchObject({ kind: 'CLARIFICATION', text: 'At what time should FloFi check this routine?' });
    expect(session.say('às 12h', automation())).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { schedule: { frequency: 'WEEKLY', weekday: 6, time: '12:00' } } });
    expect(session.say('Pode montar.', automation())).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { schedule: { weekday: 6, time: '12:00' } } });
  });
  it.each([
    'compra recorrente de 1 USDC de SOL toda sábado às 12:00 na Solana',
    'comprar 1 USDC de SOL aos sabados as 12:00 na Solana',
    'buy 1 USDC of SOL on Saturdays at 12pm on Solana',
    'comprar 1 USDC de SOL toda semana, no sabado ao meio-dia, na rede Solana',
  ])('reads the usual ways of writing a weekly schedule: %s', text => {
    expect(groundAutomationDraft(sol(), text, 'UTC')).toMatchObject({ kind: 'PROPOSAL', input: { schedule: { frequency: 'WEEKLY', weekday: 6, time: '12:00' } } });
  });
  it.each([
    ['a weekday the person never said', sol({ weekday: 'FRIDAY' }), 'comprar 1 USDC de SOL todo sábado às 12:00 na Solana'],
    ['a one-time date (no sign that it repeats)', sol(), 'comprar 1 USDC de SOL no sábado às 12:00 na Solana'],
    ['a weekday the person excluded', sol({ weekday: 'MONDAY' }), 'comprar 1 USDC de SOL toda semana exceto segunda às 12:00 na Solana'],
    ['a rhythm FloFi does not schedule', sol(), 'comprar 1 USDC de SOL a cada duas semanas no sábado às 12:00 na Solana'],
    ['two weekdays in the latest message', sol(), 'comprar 1 USDC de SOL toda semana às 12:00 na Solana\nsábado e domingo'],
    ['a time never said', sol({ time: '15:00' }), 'comprar 1 USDC de SOL todo sábado às 12:00 na Solana'],
  ])('still asks for %s', (_, value, text) => {
    expect(groundAutomationDraft(value, text, 'UTC').kind).toBe('CLARIFICATION');
  });
});

describe('BUILD-FLOFI-UX-AUTOMATION-001: the time zone is the person\'s own, unless they ask for another', () => {
  const sol = (patch: Partial<AutomationDraft> = {}): AutomationDraft => draft({ asset: 'SOL', network: 'SOLANA', amount: '1', spendAsset: 'USDC', time: '12:00',
    frequency: 'WEEKLY', weekday: 'SATURDAY', ...patch });
  const text = 'comprar 1 USDC de SOL todo sábado às 12:00 na Solana';
  it('uses the device time zone when none is asked for, whatever the language', () => {
    for (const zone of ['Europe/Lisbon', 'America/Sao_Paulo', 'Asia/Tokyo'])
      expect(groundAutomationDraft(sol(), text, zone, Date.now(), 'PT')).toMatchObject({ kind: 'PROPOSAL', input: { schedule: { timezone: zone } } });
  });
  it.each([
    ['Europe/Lisbon', `${text}, horário de Lisboa`],
    ['America/Sao_Paulo', `${text} no horário de Brasília`],
    ['America/New_York', 'buy 1 USDC of SOL every Saturday at 12:00 New York time on Solana'],
    ['UTC', `${text} UTC`],
  ])('respects an explicitly requested time zone (%s)', (zone, words) => {
    expect(groundAutomationDraft(sol({ timezone: zone }), words, 'America/Sao_Paulo')).toMatchObject({ kind: 'PROPOSAL', input: { schedule: { timezone: zone } } });
  });
  it('refuses a time zone the person did not ask for, and an invalid one', () => {
    expect(groundAutomationDraft(sol({ timezone: 'Asia/Tokyo' }), text, 'Europe/Lisbon')).toMatchObject({ kind: 'CLARIFICATION', message: 'Which time zone should this automation use?' });
    expect(() => parseAutomationDraft({ ...sol(), timezone: 'Mars/Olympus' })).toThrow();
    expect(() => parseAutomationDraft({ ...sol(), timezone: 'Europe/Lisbon; DROP' })).toThrow();
  });
  it('keeps the chosen zone through a change of the schedule in context', () => {
    const session = new CopilotSession();
    session.timezone = 'America/Sao_Paulo';
    const intent = (patch: Partial<AutomationDraft>) => ({ version: '2', language: 'PT', kind: 'AUTOMATION', draft: sol({ timezone: 'Europe/Lisbon', ...patch }) });
    expect(session.say(`${text}, horário de Lisboa`, intent({}))).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { schedule: { timezone: 'Europe/Lisbon' } } });
    expect(session.say('Prefiro às 15h.', intent({ time: '15:00' }))).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { schedule: { time: '15:00', timezone: 'Europe/Lisbon' } } });
  });
  it('a draft kept before these fields existed still reads (an open question restored after a deploy)', () => {
    const legacy: Record<string, unknown> = { ...sol() };
    delete legacy.frequency; delete legacy.weekday; delete legacy.timezone;
    expect(parseAutomationDraft(legacy)).toMatchObject({ frequency: null, weekday: null, timezone: null });
  });
});

describe('BUILD-FLOFI-UX-AUTOMATION-001 review: the words of this request only, the latest change, no loops', () => {
  const sol = (patch: Partial<AutomationDraft> = {}): AutomationDraft => draft({ asset: 'SOL', network: 'SOLANA', amount: '1', spendAsset: 'USDC', time: '12:00',
    frequency: 'WEEKLY', weekday: 'SATURDAY', ...patch });
  const text = 'comprar 1 USDC de SOL todo sábado às 12:00 na Solana';
  it('a request FloFi already proposed lends no amount to a new one', () => {
    const session = new CopilotSession();
    expect(session.say('Buy 100 USDC of WETH every day at 9:00 on Base Sepolia.', { version: '2', language: 'EN', kind: 'AUTOMATION', draft: draft({ asset: 'WETH', amount: '100' }) })).toMatchObject({ kind: 'AUTOMATION_PROPOSAL' });
    expect(session.say('Dismiss that. Buy WETH on Base Sepolia every Monday at 09:00.', { version: '2', language: 'EN', kind: 'AUTOMATION',
      draft: draft({ asset: 'WETH', amount: '100', frequency: 'WEEKLY', weekday: 'MONDAY' }) })).toMatchObject({ kind: 'CLARIFICATION', text: 'What amount and input asset should each proposal spend?' });
  });
  it('with no schedule from the model, FloFi reads only the open request, never an earlier message', () => {
    expect(groundAutomationDraft(draft({ network: 'BASE', frequency: null, weekday: null, time: '12:00' }), 'Every day at 8:00 check ETH for me.\nBuy 10 USDC of ETH on Base at 12:00',
      'UTC', Date.now(), 'EN', 'Buy 10 USDC of ETH on Base at 12:00').kind).toBe('CLARIFICATION');
  });
  it.each([
    ['a weekday the model kept after the person changed it', sol(), `${text}\nMuda para domingo.`],
    ['a time the model kept after the person changed it', sol(), `${text}\nPrefiro às 15h.`],
    ['every day except one weekday', draft({ network: 'BASE', frequency: 'DAILY' }), 'Buy 10 USDC of ETH on Base every day except Sunday at 9:00'],
    ['one weekday or another', sol({ weekday: 'MONDAY' }), 'comprar 1 USDC de SOL toda semana, segunda ou terça às 12:00 na Solana'],
  ])('asks for %s', (_, value, words) => {
    expect(groundAutomationDraft(value, words, 'UTC').kind).toBe('CLARIFICATION');
  });
  it('an exclusion said earlier does not block what the person asks for now', () => {
    expect(groundAutomationDraft(sol({ weekday: 'MONDAY' }), 'comprar 1 USDC de SOL a cada duas semanas na Solana?\nok, toda segunda às 12:00', 'UTC').kind).toBe('PROPOSAL');
    // A test network asked about in an aside: the request itself names mainnet Solana.
    expect(groundAutomationDraft(sol(), `funciona na solana devnet?\n${text}`, 'UTC', Date.now(), 'PT', text).kind).toBe('PROPOSAL');
    const watch = draft({ kind: 'DAILY_WATCH', side: null, amount: null, spendAsset: null, network: null, time: '09:00', frequency: 'DAILY' });
    expect(groundAutomationDraft(watch, 'compre 10 USDC de ETH na Base\nmonitore o ETH todo dia às 9h', 'UTC', Date.now(), 'PT', 'monitore o ETH todo dia às 9h').kind).toBe('PROPOSAL');
  });
  it('a time zone is accepted only when the person names it, never on a mere mention of time zones', () => {
    for (const words of [`${text}, no meu fuso`, `${text}, está na hora de começar`, `${text} no horário central`]) {
      expect(groundAutomationDraft(sol({ timezone: 'Asia/Tokyo' }), words, 'Europe/Lisbon').kind).toBe('CLARIFICATION');
    }
    expect(groundAutomationDraft(sol({ timezone: 'Asia/Tokyo' }), `${text}, horário de Tóquio`, 'Europe/Lisbon')).toMatchObject({ kind: 'PROPOSAL', input: { schedule: { timezone: 'Asia/Tokyo' } } });
    expect(groundAutomationDraft(sol({ timezone: 'Etc/GMT+3' }), `${text} GMT`, 'Europe/Lisbon').kind).toBe('CLARIFICATION');
  });
  it('a change to the proposal shown keeps what the person did not change; a new request does not', () => {
    const session = new CopilotSession();
    const intent = (patch: Partial<AutomationDraft>) => ({ version: '2', language: 'PT', kind: 'AUTOMATION', draft: sol(patch) });
    expect(session.say(text, intent({}))).toMatchObject({ kind: 'AUTOMATION_PROPOSAL' });
    expect(session.say('Prefiro às 15h.', intent({ time: '15:00' }))).toMatchObject({ kind: 'AUTOMATION_PROPOSAL', automation: { schedule: { time: '15:00' }, action: { amount: '1' } } });
    expect(session.say('Comprar ETH toda segunda às 9h na Base.', { version: '2', language: 'PT', kind: 'AUTOMATION',
      draft: draft({ network: 'BASE', amount: '1', frequency: 'WEEKLY', weekday: 'MONDAY' }) })).toMatchObject({ kind: 'CLARIFICATION' });
  });
});

describe('BUILD-FLOFI-UX-AUTOMATION-001 security review: an aside lends a schedule, never money or recurrence', () => {
  const sol = (patch: Partial<AutomationDraft> = {}): AutomationDraft => draft({ asset: 'SOL', network: 'SOLANA', amount: '10', spendAsset: 'USDC', time: '12:00',
    frequency: 'WEEKLY', weekday: 'SATURDAY', ...patch });
  it('an aside\'s "pode repetir?" never turns a one-time Saturday into a weekly rule', () => {
    const request = 'compre 10 USDC de SOL no sábado às 12h na Solana';
    expect(groundAutomationDraft(sol(), `pode repetir?\n${request}`, 'UTC', Date.now(), 'PT', request).kind).toBe('CLARIFICATION');
  });
  it('an amount said in an aside is never this automation\'s amount', () => {
    const request = 'compra recorrente de SOL todo sábado às 12h na Solana';
    expect(groundAutomationDraft(sol({ amount: '1000' }), `quanto vale 1000 USDC em SOL na Solana?\n${request}`, 'UTC', Date.now(), 'PT', request))
      .toMatchObject({ kind: 'CLARIFICATION', message: 'What amount and input asset should each proposal spend?' });
  });
  it('a zone\'s place that is an ordinary word counts only as a time, and Etc/GMT zones are refused', () => {
    const words = 'comprar 10 USDC de SOL todo sábado às 12:00 na Solana, com o nome que eu quiser';
    expect(groundAutomationDraft(sol({ timezone: 'America/Nome' }), words, 'Europe/Lisbon').kind).toBe('CLARIFICATION');
    expect(groundAutomationDraft(sol({ timezone: 'America/Lima' }), 'comprar 10 USDC de SOL todo sábado às 12:00 na Solana, horário de Lima', 'Europe/Lisbon'))
      .toMatchObject({ kind: 'PROPOSAL', input: { schedule: { timezone: 'America/Lima' } } });
    expect(() => parseAutomationDraft({ ...sol(), timezone: 'Etc/GMT+3' })).toThrow();
  });
});

describe('BUILD-FLOFI-AUTOMATION-MULTICHAIN-001: Arbitrum One and Robinhood Chain automations in the chat', () => {
  const eth = (patch: Partial<AutomationDraft> = {}) => draft({ asset: 'ETH', side: 'BUY', amount: '10', time: '09:00', ...patch });
  const proposal = (result: ReturnType<typeof groundAutomationDraft>) => {
    if (result.kind !== 'PROPOSAL') throw Error(result.message);
    expect(validateAutomationInput(result.input, Date.now()).ok).toBe(true);
    expect(result.input).not.toHaveProperty('executionMode');
    return result.input;
  };
  it.each([
    'Buy 10 USDC of ETH every Monday at 09:00 on Arbitrum.',
    'Compre 10 USDC de ETH toda segunda às 9h na Arbitrum One.',
  ])('grounds a weekly purchase on Arbitrum One with USDC: %s', text => {
    const input = proposal(groundAutomationDraft(eth({ network: 'ARBITRUM', spendAsset: 'USDC', weekday: 'MONDAY' }), text, 'Europe/Lisbon'));
    expect(input).toMatchObject({ kind: 'SCHEDULED_DCA', schedule: { frequency: 'WEEKLY', weekday: 1, time: '09:00' }, action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'arbitrum-one', amount: '10' } });
    expect(automationWalletKind(input)).toBe('eip155');
  });
  it.each([
    'Buy 25 USDG of ETH every day at 09:00 on Robinhood Chain.',
    'Comprar 25 USDG de ETH todos os dias às 9h na Robinhood.',
  ])('grounds a daily purchase on Robinhood Chain with its USDG: %s', text => {
    const input = proposal(groundAutomationDraft(eth({ network: 'ROBINHOOD', amount: '25', spendAsset: 'USDG' }), text, 'America/Sao_Paulo'));
    expect(input).toMatchObject({ schedule: { frequency: 'DAILY', time: '09:00', timezone: 'America/Sao_Paulo' }, action: { network: 'robinhood', amount: '25', side: 'BUY' },
      limits: { maxAmountPerExecution: '25' } });
    expect(automationWalletKind(input)).toBe('eip155');
  });
  it('grounds price-triggered purchases and sales on both networks against the same ETH price', () => {
    const below = proposal(groundAutomationDraft(eth({ kind: 'PRICE_TRIGGER', network: 'ARBITRUM', amount: '50', spendAsset: 'USDC', time: null, condition: 'PRICE_BELOW', threshold: '3000' }),
      'If ETH falls below $3000, buy 50 USDC of ETH on Arbitrum.', 'UTC'));
    expect(below).toMatchObject({ kind: 'PRICE_TRIGGER', condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000' }, action: { network: 'arbitrum-one', side: 'BUY', amount: '50' } });
    const above = proposal(groundAutomationDraft(eth({ kind: 'PRICE_TRIGGER', asset: 'WETH', side: 'SELL', network: 'ROBINHOOD', amount: '0.1', spendAsset: 'WETH', time: null, condition: 'PRICE_ABOVE', threshold: '5000' }),
      'Se o ETH passar acima de $5000, vender 0.1 WETH na Robinhood Chain.', 'UTC'));
    expect(above).toMatchObject({ condition: { type: 'PRICE_ABOVE', asset: 'ETH', threshold: '5000' }, action: { asset: 'WETH', network: 'robinhood', side: 'SELL', amount: '0.1' } });
    const native = proposal(groundAutomationDraft(eth({ kind: 'PRICE_TRIGGER', side: 'SELL', network: 'ROBINHOOD', amount: '0.1', spendAsset: 'ETH', time: null, condition: 'PRICE_ABOVE', threshold: '5000' }),
      'Se o ETH passar acima de $5000, vender 0.1 ETH na Robinhood Chain.', 'UTC'));
    expect(native).toMatchObject({ condition: { type: 'PRICE_ABOVE', asset: 'ETH', threshold: '5000' }, action: { asset: 'ETH', network: 'robinhood', side: 'SELL', amount: '0.1' } });
  });
  // BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: this test used to read "sell ETH" as a WETH sale; a sale now spends exactly the asset named.
  it('sells exactly the asset named: "sell ETH" spends native ETH, "sell WETH" spends WETH, and one is never accepted for the other', () => {
    const input = proposal(groundAutomationDraft(eth({ side: 'SELL', network: 'ARBITRUM', amount: '0.1', spendAsset: 'ETH', time: '18:00', weekday: 'FRIDAY' }), 'Sell 0.1 ETH every Friday at 18:00 on Arbitrum.', 'UTC'));
    expect(input).toMatchObject({ action: { asset: 'ETH', network: 'arbitrum-one', side: 'SELL', amount: '0.1' } });
    expect(proposalWords(input)).toContain('0.1 ETH');
    expect(proposalWords(input)).not.toContain('WETH');
    const base = proposal(groundAutomationDraft(eth({ asset: 'WETH', side: 'SELL', network: 'BASE', amount: '0.1', spendAsset: 'WETH', time: '18:00', weekday: 'FRIDAY' }), 'Sell 0.1 WETH every Friday at 18:00 on Base.', 'UTC'));
    expect(base).toMatchObject({ action: { asset: 'WETH', network: 'base', side: 'SELL', amount: '0.1' } });
    expect(proposalWords(base)).toContain('0.1 WETH');
    expect(groundAutomationDraft(eth({ side: 'SELL', network: 'BASE', amount: '0.1', spendAsset: 'WETH', time: '18:00', weekday: 'FRIDAY' }), 'Sell ETH, 0.1 WETH every Friday at 18:00 on Base.', 'UTC'))
      .toEqual({ kind: 'UNSUPPORTED', message: 'The input asset does not match this automation route.' });
  });
  it('refuses a purchase that spends another stablecoin than the network\'s route, and asks about test-network wording', () => {
    expect(groundAutomationDraft(eth({ network: 'ROBINHOOD', spendAsset: 'USDC' }), 'Buy 10 USDC of ETH every day at 09:00 on Robinhood Chain.', 'UTC'))
      .toEqual({ kind: 'UNSUPPORTED', message: 'The input asset does not match this automation route.' });
    expect(groundAutomationDraft(eth({ network: 'ARBITRUM', spendAsset: 'USDG' }), 'Buy 10 USDG of ETH every day at 09:00 on Arbitrum.', 'UTC'))
      .toEqual({ kind: 'UNSUPPORTED', message: 'The input asset does not match this automation route.' });
    expect(groundAutomationDraft(eth({ network: 'ROBINHOOD_TESTNET', spendAsset: 'USDG' }), 'Buy 10 USDG of ETH every day at 09:00 on Robinhood Chain Testnet.', 'UTC'))
      .toMatchObject({ kind: 'UNSUPPORTED' });
    expect(groundAutomationDraft(eth({ network: 'ARBITRUM', spendAsset: 'USDC' }), 'Buy 10 USDC of ETH every day at 09:00 on Arbitrum testnet.', 'UTC'))
      .toMatchObject({ kind: 'CLARIFICATION', missing: ['network'] });
    // A network named nowhere in the person's words is never inferred.
    expect(groundAutomationDraft(eth({ network: 'ROBINHOOD', spendAsset: 'USDG' }), 'Buy 10 USDG of ETH every day at 09:00.', 'UTC'))
      .toMatchObject({ kind: 'CLARIFICATION', missing: ['network'] });
  });
  it('keeps a shown proposal\'s network and stablecoin through a schedule change', () => {
    const shown = proposal(groundAutomationDraft(eth({ network: 'ROBINHOOD', amount: '25', spendAsset: 'USDG' }), 'Buy 25 USDG of ETH every day at 09:00 on Robinhood Chain.', 'UTC'));
    expect(proposalWords(shown)).toContain('25 USDG');
    expect(proposalWords(shown)).toContain('on Robinhood Chain');
    expect(rescheduleDraft(shown, 'change it to 15:00')).toMatchObject({ schedule: { time: '15:00' }, action: { network: 'robinhood', amount: '25' } });
    const changed = groundAutomationDraft(eth({ network: 'ROBINHOOD', amount: '25', spendAsset: 'USDG', time: '15:00' }), 'Prefiro às 15h.', 'UTC', Date.now(), 'PT',
      `${proposalWords(shown)}\nPrefiro às 15h.`);
    expect(proposal(changed)).toMatchObject({ schedule: { time: '15:00', frequency: 'DAILY' }, action: { network: 'robinhood', amount: '25' } });
  });
});

describe('BUILD-FLOFI-PRODUCTION-CORRECTIONS-001: the chat keeps native ETH and WETH apart', () => {
  const proposal = (result: ReturnType<typeof groundAutomationDraft>) => {
    if (result.kind !== 'PROPOSAL') throw Error(result.message);
    expect(validateAutomationInput(result.input, Date.now()).ok).toBe(true);
    return result.input;
  };
  it.each([
    ['BASE', 'base', 'USDC', 'Comprar 1 USDC de ETH toda segunda às 9h na Base.'],
    ['ETHEREUM', 'ethereum', 'USDC', 'Comprar 1 USDC de ETH toda segunda às 9h na Ethereum.'],
    ['ARBITRUM', 'arbitrum-one', 'USDC', 'Comprar 1 USDC de ETH toda segunda às 9h na Arbitrum One.'],
    ['ROBINHOOD', 'robinhood', 'USDG', 'Comprar 1 USDG de ETH toda segunda às 9h na Robinhood Chain.'],
  ] as const)('"comprar ETH" on %s proposes native ETH, never WETH', (network, id, quote, text) => {
    const input = proposal(groundAutomationDraft(draft({ network, amount: '1', spendAsset: quote, weekday: 'MONDAY' }), text, 'UTC'));
    expect(input).toMatchObject({ name: 'ETH Scheduled DCA', action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: id, amount: '1' } });
    expect(proposalWords(input)).not.toContain('WETH');
  });
  it('"comprar WETH" proposes WETH, and a WETH price trigger or watch observes ETH\'s price', () => {
    const dca = proposal(groundAutomationDraft(draft({ asset: 'WETH', network: 'BASE', amount: '1', weekday: 'MONDAY' }), 'Comprar 1 USDC de WETH toda segunda às 9h na Base.', 'UTC'));
    expect(dca).toMatchObject({ name: 'WETH Scheduled DCA', action: { asset: 'WETH', network: 'base' } });
    const trigger = proposal(groundAutomationDraft(draft({ kind: 'PRICE_TRIGGER', asset: 'WETH', network: 'ARBITRUM', amount: '5', time: null, condition: 'PRICE_BELOW', threshold: '3000' }),
      'If ETH falls below $3000, buy 5 USDC of WETH on Arbitrum.', 'UTC'));
    expect(trigger).toMatchObject({ condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000' }, action: { asset: 'WETH', network: 'arbitrum-one' } });
    const watch = proposal(groundAutomationDraft(draft({ kind: 'DAILY_WATCH', asset: 'WETH', side: null, network: null, amount: null, spendAsset: null, frequency: 'DAILY' }),
      'Watch WETH every day at 9:00.', 'UTC'));
    expect(watch).toMatchObject({ kind: 'DAILY_WATCH', name: 'WETH Daily watch', watch: { assets: ['ETH'] } });
  });
  it('says that a test network has no native ETH route instead of trading WETH, and asks the model\'s WETH to be the person\'s own word', () => {
    expect(groundAutomationDraft(draft(), 'Buy 10 USDC of ETH every day at 9:00 on Base Sepolia.', 'UTC'))
      .toEqual({ kind: 'UNSUPPORTED', message: 'This network has no native ETH automation route; it trades WETH. Ask for WETH to use it.' });
    expect(groundAutomationDraft(draft({ side: 'SELL', amount: '0.1', spendAsset: 'ETH', network: 'ETHEREUM_SEPOLIA' }), 'Sell 0.1 ETH every day at 9:00 on Ethereum Sepolia.', 'UTC'))
      .toEqual({ kind: 'UNSUPPORTED', message: 'This network has no native ETH automation route; it trades WETH. Ask for WETH to use it.' });
    // The person said ETH; a model that read WETH is not taken at its word.
    expect(groundAutomationDraft(draft({ asset: 'WETH', network: 'BASE' }), 'Buy 10 USDC of ETH every day at 9:00 on Base.', 'UTC'))
      .toMatchObject({ kind: 'CLARIFICATION', missing: ['asset'] });
  });
});

it.each(['Buy 10 USDC of Bitcoin every day at 9:00 on Base', 'Comprar 10 USDC de Bitcoin todos os dias às 9h na Base'])('grounds a native purchase with a stated address: %s', text => {
  const recipient = 'bc1qucqp46m2nsqusskmyg8n82a5hcxqcvqjlaljfq', raw = draft({ asset: 'BTC', network: 'BASE' });
  expect(groundAutomationDraft(raw, text, 'UTC')).toMatchObject({ kind: 'CLARIFICATION', missing: ['recipient'] });
  expect(groundAutomationDraft(raw, text + ' → ' + recipient, 'UTC')).toMatchObject({ kind: 'PROPOSAL', input: { action: { quote: 'USDC', recipient } } });
});

describe('BUILD-FLOFI-DEFI-INTELLIGENCE-001: a proposal with a condition of several parts', () => {
  const token = { network: 'base' as const, mint: '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', decimals: 8, symbol: 'cbBTC' };
  const input = (root: Extract<Parameters<typeof proposalWords>[0], { expression: unknown }>['expression']['root']): Parameters<typeof proposalWords>[0] => ({ version: 1, kind: 'PRICE_TRIGGER', name: 'x', timezone: 'UTC', action: null, expiresAt: null,
    expression: { version: 1, checkEveryMinutes: 15, root }, limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null } });
  const eth = { op: 'IS' as const, id: 'a', metric: 'PRICE' as const, comparison: 'LT' as const, value: '3000', subject: { asset: 'ETH' as const } }, apy = { op: 'IS' as const, id: 'b', metric: 'APY' as const, comparison: 'GT' as const, value: '5',
    subject: { kind: 'MARKET' as const, id: 'aave-v3:base:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' } };
  const capabilities = { priceSource: 'chainlink', priceEvidence: 'PUBLIC_READ_ONLY', observable: ['ETH'], routes: [], unavailable: [], conditionMetrics: ['PRICE', 'PRICE_DIFFERENCE', 'APY'], tokenPrices: null } as const;
  it('is said whole, never only its first comparison', () => {
    const words = proposalWords(input({ op: 'AND', id: 'g', nodes: [eth, { op: 'NOT', id: 'n', node: apy }] }));
    expect(words).toBe('the ETH price is below $3,000 and not (the APY of Aave V3 USDC on Base is above 5%) checked every 15 minutes');
  });
  it('is refused where the deployment does not read one of its values, an asset or a token', () => {
    const issue = (root: Parameters<typeof input>[0], patch = {}) => automationCapabilityIssue(input(root), { ...capabilities, ...patch }), both = { op: 'AND' as const, id: 'g', nodes: [eth, apy] };
    expect(issue(both)).toBeNull(); expect(issue(both, { conditionMetrics: ['PRICE'] })).toBe('FloFi cannot read one of these values here. Remove it from the condition.'); expect(issue(both, { conditionMetrics: undefined })).not.toBeNull();
    expect(issue({ ...eth, subject: { asset: 'SOL' } })).toMatch(/no price source for Solana/); expect(issue({ op: 'IS', id: 'c', metric: 'PRICE_DIFFERENCE', comparison: 'GT', value: '1', subject: { asset: 'ETH' }, right: { asset: 'TOKEN', token } })).toMatch(/no price source for this token/);
    expect(issue({ ...eth, subject: { asset: 'TOKEN', token } }, { tokenPrices: { source: 'coingecko', maxAgeSeconds: 900, minCheckEveryMinutes: 5 } })).toBeNull();
  });
});

// BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C04): the draft of a model against the words of the person. Before it, one matching clause was enough and the others were forgotten.
describe('a condition is grounded whole, or asked about', () => {
  const NOW = Date.parse('2026-12-23T12:00:00Z');
  const buy = (patch: Partial<AutomationDraft> = {}) => draft({ kind: 'PRICE_TRIGGER', network: 'BASE', amount: '50', time: null, condition: 'PRICE_BELOW', threshold: '3000', ...patch });
  const ground = (text: string, patch: Partial<AutomationDraft> = {}, language: 'EN' | 'PT' = 'EN') => groundAutomationDraft(buy(patch), text, 'UTC', NOW, language);
  const said = (result: ReturnType<typeof ground>) => result.kind === 'PROPOSAL' && result.input.kind === 'PRICE_TRIGGER' && result.input.expression ? expressionText(result.input.expression, 'EN', 'UTC') : result.kind === 'PROPOSAL' ? 'one price' : result.kind;
  it.each([
    ['If ETH falls below $3000 and BTC falls below $90000, buy 50 USDC of ETH on Base.', 'the ETH price is below $3,000 and the BTC price is below $90,000'],
    ['If ETH falls below $3000 or BTC falls below $90000, buy 50 USDC of ETH on Base.', 'the ETH price is below $3,000 or the BTC price is below $90,000'],
    ['If ETH falls below $3000 and BTC is not below $90000, buy 50 USDC of ETH on Base.', 'the ETH price is below $3,000 and not (the BTC price is below $90,000)'],
    ['Se o ETH cair abaixo de $3.000 e o BTC cair abaixo de $90.000, compre 50 USDC de ETH na Base.', 'the ETH price is below $3,000 and the BTC price is below $90,000'],
    ['If ETH stays below $3000 for 2 hours, buy 50 USDC of ETH on Base.', 'the ETH price is below $3,000 at every check for 2 hours'],
    ['Buy 50 USDC of ETH on Base if ETH is below $3000, only on weekdays', 'the ETH price is below $3,000 and (the time is from 00:00 to 24:00, Mon, Tue, Wed, Thu, Fri (UTC))'],
  ])('no part is dropped: %s', (text, expected) => expect(said(ground(text))).toBe(expected));
  it('a negation is never read as its opposite', () => {
    const result = ground('If ETH is not below $3000, buy 50 USDC of ETH on Base.');
    expect(said(result)).toBe('not (the ETH price is below $3,000)');
    for (const text of ['If ETH falls below $3000, do not buy 50 USDC of ETH on Base.', 'Do not buy 50 USDC of ETH on Base if ETH falls below $3000.', 'Se o ETH cair abaixo de $3000, não compre 50 USDC de ETH na Base.']) expect(ground(text).kind, text).toBe('CLARIFICATION');
  });
  it.each<readonly [string, string, Partial<AutomationDraft>]>([
    ['a number nobody said', 'If ETH falls, buy 50 USDC of ETH on Base.', {}], ['another number', 'If ETH falls below $2800, buy 50 USDC of ETH on Base.', {}], ['the other direction', 'If ETH rises above $3000, buy 50 USDC of ETH on Base.', {}],
    ['a move for a level', 'If ETH falls 5%, buy 50 USDC of ETH on Base.', {}], ['a reference nobody said', 'If ETH drops 5%, buy 50 USDC of ETH on Base.', { condition: 'PERCENT_DROP', percent: '5' }],
    ['a source FloFi does not read', 'If ETH falls below $3000 and volume rises, buy 50 USDC of ETH on Base.', {}], ['one half of a mixed list', 'If ETH falls below $3000 and BTC below $90000 or SOL below $100, buy 50 USDC of ETH on Base.', {}],
    ['a currency nobody said', 'If ETH falls below 3000 and BTC below 90000, buy 50 USDC of ETH on Base.', {}],
  ])('a draft with %s proposes nothing it says', (_, text, patch) => {
    const result = ground(text, patch);
    if (result.kind !== 'PROPOSAL') return void expect(['CLARIFICATION', 'UNSUPPORTED']).toContain(result.kind);
    // The words alone were enough: the condition is theirs and not the draft's.
    expect(JSON.stringify(result.input)).not.toMatch(/"threshold":"3000"|"value":"3000","subject":\{"asset":"ETH"\},"comparison":"LT"/);
    expect(text).toMatch(/2800|rises above/);
  });
  it('an alert needs no trade, for the three assets with a feed', () => {
    for (const [asset, price] of [['ETH', '3000'], ['BTC', '90000'], ['SOL', '100']] as const) {
      const result = ground(`Notify me if ${asset} falls below $${price}`, { asset, side: null, network: null, amount: null, spendAsset: null, threshold: price });
      expect(result).toMatchObject({ kind: 'PROPOSAL', input: { kind: 'PRICE_TRIGGER', action: null, expression: { root: { metric: 'PRICE', subject: { asset }, comparison: 'LT', value: price } } } });
      if (result.kind === 'PROPOSAL') { expect(validateAutomationInput(result.input, NOW).ok).toBe(true); expect(automationWalletKind(result.input)).toBeNull(); }
    }
  });
  it('the trade is the one its own words name, never an asset of the condition', () => {
    const result = ground('If BTC falls below $90000 and SOL is below $100, buy 50 USDC of ETH on Base.', { asset: 'BTC', threshold: '90000' });
    expect(result.kind).not.toBe('PROPOSAL');
    expect(ground('If BTC falls below $90000 and SOL is below $100, buy 50 USDC of ETH on Base.')).toMatchObject({ kind: 'PROPOSAL', input: { action: { asset: 'ETH', side: 'BUY', network: 'base', amount: '50' } } });
  });
  // Written by the implementation before C04 (commit d5ab32bd) for the same words and drafts.
  it.each<readonly [string, 'EN' | 'PT', Partial<AutomationDraft>, string]>([
    ['If ETH falls below $3000, buy 50 USDC of ETH on Base.', 'EN', {}, '{"kind":"PROPOSAL","input":{"version":1,"kind":"PRICE_TRIGGER","name":"ETH Price trigger","timezone":"UTC","condition":{"type":"PRICE_BELOW","asset":"ETH","threshold":"3000","checkEveryMinutes":15},"action":{"kind":"ROUTE","asset":"ETH","side":"BUY","network":"base","amount":"50","slippageBps":100},"limits":{"maxAmountPerExecution":"50","maxAmountPerPeriod":null,"maxOccurrencesPerPeriod":null,"cooldownMinutes":0,"maxSlippageBps":null},"expiresAt":null}}'],
    ['Se o ETH subir acima de $5.000, venda 0,1 ETH na Base.', 'PT', { side: 'SELL', amount: '0.1', spendAsset: 'ETH', condition: 'PRICE_ABOVE', threshold: '5000' }, '{"kind":"PROPOSAL","input":{"version":1,"kind":"PRICE_TRIGGER","name":"ETH Gatilho de preço","timezone":"UTC","condition":{"type":"PRICE_ABOVE","asset":"ETH","threshold":"5000","checkEveryMinutes":15},"action":{"kind":"ROUTE","asset":"ETH","side":"SELL","network":"base","amount":"0.1","slippageBps":100},"limits":{"maxAmountPerExecution":"0.1","maxAmountPerPeriod":null,"maxOccurrencesPerPeriod":null,"cooldownMinutes":0,"maxSlippageBps":null},"expiresAt":null}}'],
    ['If ETH falls 5% from $3000, buy 50 USDC of ETH on Base.', 'EN', { condition: 'PERCENT_DROP', percent: '5' }, '{"kind":"PROPOSAL","input":{"version":1,"kind":"PRICE_TRIGGER","name":"ETH Price trigger","timezone":"UTC","condition":{"type":"PERCENT_DROP","asset":"ETH","reference":"3000","percent":"5","checkEveryMinutes":15},"action":{"kind":"ROUTE","asset":"ETH","side":"BUY","network":"base","amount":"50","slippageBps":100},"limits":{"maxAmountPerExecution":"50","maxAmountPerPeriod":null,"maxOccurrencesPerPeriod":null,"cooldownMinutes":0,"maxSlippageBps":null},"expiresAt":null}}'],
    ['If ETH falls below $3000, buy ETH on Base.', 'EN', { amount: null }, '{"kind":"CLARIFICATION","message":"What amount and input asset should each proposal spend?","missing":["amount","spendAsset"]}'],
    ['If ETH falls, buy 50 USDC of ETH on Base.', 'EN', { condition: null, threshold: null }, '{"kind":"CLARIFICATION","message":"What USD price threshold and direction should trigger the proposal?","missing":["threshold","condition"]}'],
  ])('one price with a trade is byte for byte what it was: %s', (text, language, patch, before) => expect(JSON.stringify(ground(text, patch, language))).toBe(before));
});

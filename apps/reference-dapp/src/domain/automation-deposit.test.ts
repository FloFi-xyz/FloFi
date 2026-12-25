// SPDX-License-Identifier: AGPL-3.0-only
// KAN-114: a recurring deposit in Aave V3 through the chat, its cards, the form and a link. The model's arguments are scripted: a correct call becomes exactly what it says, and one that is wrong, that
// leaves something out or that names another protocol never becomes a proposal.
import { describe, expect, it } from 'vitest';
import { validateAutomationInput, type AutomationInput } from '../automations/definition';
import type { CapabilityView, RuleView } from '../automations/views';
import { automationToolCall } from '../server/copilot-automation-tools';
import { FIXTURE_EVM } from '../test-utils/portfolio-snapshot-fixture';
import { automationMessages } from './automation-channel';
import { changeRule, replaceRule, ruleDifferences, targetRules, type ChangeOutcome } from './automation-changes';
import { draftOfRule, editableRule, editedInput, initialDraft, inputOf, inputOfRule } from './automation-form';
import { automationHandoffPath, readAutomationHandoff } from './automation-link';
import { alertOf, ANY_RULE, callNetworks, proposalRecall, proposeRules, readAutomationCall, ruleName, type ChangeCall, type ProposeCall, type RuleContext } from './automation-rules';
import { automationText } from './condition-chat';
import { createdAgain, type AutomationCardRecord } from './chat-message';
import { automationCapabilityIssue, automationWalletKind } from './copilot-automation';

const NOW = Date.parse('2026-12-23T12:00:00Z');
type Raw = Record<string, unknown>;
const SAID = { EN: 'Deposit 100 USDC into Aave V3 on Base every Friday at 14:30 UTC', PT: 'Deposite 100 USDC na Aave V3 da Base toda sexta às 14:30 UTC' };
const context = (said: string | readonly string[] = SAID.EN, over: Partial<RuleContext> = {}): RuleContext => ({ language: 'EN', timezone: 'America/Sao_Paulo', now: NOW, reads: { markets: true, portfolio: true, tokens: true }, owners: [{ namespace: 'eip155', address: FIXTURE_EVM }], market: null, said: typeof said === 'string' ? [said] : said, ...over });
const FRIDAY = { frequency: 'WEEKLY', weekday: 'FRI', time: '14:30' };
/** As the tool's schema has it: a deposit is told apart by its kind and its protocol, and says what its amount is in. */
const deposit = (trade: Raw = {}, more: Raw = {}) => ({ kind: 'RECURRING_DEPOSIT', schedule: FRIDAY, timezone: 'UTC', trade: { protocol: 'Aave V3', network: 'base', asset: 'USDC', amount: '100', spend: 'USDC', ...trade }, ...more });
const read = (rules: readonly unknown[], more: Raw = {}) => automationToolCall('propose_automations', JSON.stringify({ rules, ...more }), NOW)!;
const call = (rules: readonly unknown[], more: Raw = {}): ProposeCall => { const found = read(rules, more); if (!found.ok) throw new Error(`${found.code} ${found.field}: ${found.detail}`); return found.call as ProposeCall; };
const outcome = (rules: readonly unknown[], ctx = context(), more: Raw = {}) => proposeRules(call(rules, more), ctx);
const propose = (rules: readonly unknown[], ctx = context(), more: Raw = {}): AutomationInput => { const made = outcome(rules, ctx, more); if (made.kind !== 'PROPOSALS') throw new Error(JSON.stringify(made)); return made.items[0]!.input; };
const refused = (rules: readonly unknown[], ctx = context()) => { const found = read(rules); if (!found.ok) return found; const made = proposeRules(found.call as ProposeCall, ctx); if (made.kind !== 'INVALID') throw new Error(JSON.stringify(made)); return made; };
const INPUT = { version: 1, kind: 'SCHEDULED_DCA', name: 'USDC recurring deposit', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30', timezone: 'UTC' }, action: { kind: 'SUPPLY', protocol: 'AAVE_V3', network: 'base', asset: 'USDC', amount: '100' },
  limits: { maxAmountPerExecution: '100', maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, expiresAt: null } as const satisfies AutomationInput;

describe('a deposit asked for in the chat', () => {
  it('becomes exactly what the call says, in both languages, with nothing left for the person to check', () => {
    for (const language of ['EN', 'PT'] as const) {
      const made = outcome([deposit()], context(SAID[language], { language }));
      if (made.kind !== 'PROPOSALS') throw new Error(JSON.stringify(made));
      expect(made.items).toHaveLength(1); expect(made.items[0]).toMatchObject({ input: { ...INPUT, name: language === 'EN' ? 'USDC recurring deposit' : 'Depósito recorrente de USDC' }, notes: [] });
      expect(validateAutomationInput(made.items[0]!.input, NOW).ok).toBe(true);
    }
  });
  it('a call kept in a conversation reads as the same call', () => {
    const made = call([deposit()]); expect(readAutomationCall(JSON.parse(JSON.stringify(made)), NOW)).toEqual({ ok: true, call: made }); expect(callNetworks(made)).toBe('Base');
    // A model that names the part after the kind is understood too.
    const { trade, ...rest } = deposit(); expect(call([{ ...rest, deposit: trade }])).toEqual(made);
  });
  it.each([['network', 'on which network'], ['asset', 'which asset'], ['amount', 'how much'], ['protocol', 'which lending protocol']])('what nobody said is asked for: %s', (field, asked) => {
    expect(refused([deposit({ [field]: null })])).toMatchObject({ code: 'VALUE_MISSING', field: `rules[0].trade.${field}`, detail: expect.stringContaining(asked) });
  });
  it('a network left out is asked for by the names of the ones that have the market, which is what a chat offers as buttons', () => {
    expect(refused([deposit({ network: null })])).toMatchObject({ code: 'VALUE_MISSING', field: 'rules[0].trade.network', detail: expect.stringContaining('on which network: Ethereum, Base, Arbitrum One') });
  });
  it('a day or a time nobody said is asked for as well', () => {
    expect(refused([deposit({}, { schedule: { frequency: 'WEEKLY', time: '14:30' } })])).toMatchObject({ code: 'VALUE_MISSING', field: 'rules[0].schedule.weekday' }); expect(refused([deposit({}, { schedule: { frequency: 'DAILY' } })])).toMatchObject({ code: 'VALUE_MISSING', field: 'rules[0].schedule.time' });
  });
  it.each(['Kamino', 'Jupiter Lend', 'Morpho', 'Compound', 'Aave V2'])('%s is refused by its name, never made Aave V3', protocol => {
    expect(refused([deposit({ protocol })], context(`deposit 100 USDC in ${protocol} every Friday at 14:30 UTC`))).toMatchObject({ code: 'NOT_SUPPORTED', field: 'rules[0].trade.protocol', detail: expect.stringContaining(`not in ${protocol}`) });
  });
  it('one typed as Aave where the person wrote another is told, in their language, and one they named nowhere is said beside the proposal', () => {
    expect(outcome([deposit()], context('deposit 100 USDC in Kamino every Friday at 14:30 UTC, on Base'))).toMatchObject({ kind: 'ASK', text: 'FloFi repeats deposits in Aave V3 only, not in Kamino Lend.', options: [], pending: null });
    expect(outcome([deposit()], context('deposite 100 USDC na Base no Jupiter Lend toda sexta às 14:30 UTC', { language: 'PT' }))).toMatchObject({ kind: 'ASK', text: 'O FloFi só repete depósitos na Aave V3, não na Jupiter Lend.' });
    expect(outcome([deposit()], context('deposit 100 USDC in Aave, not Kamino, on Base every Friday at 14:30 UTC'))).toMatchObject({ kind: 'PROPOSALS', items: [{ notes: ['Check the protocol: Aave V3.'] }] });
    expect(outcome([deposit()], context('deposit 100 USDC on Base every Friday at 14:30 UTC'))).toMatchObject({ kind: 'PROPOSALS', items: [{ notes: ['Check the protocol: Aave V3.'] }] });
  });
  it('the protocol is read from the newest message: one asked about before says nothing of this deposit, and one FloFi offered instead is taken with a note', () => {
    const kamino = 'deposit 100 USDC in Kamino on Base every Friday at 14:30 UTC', told = { kind: 'ASK', text: 'FloFi repeats deposits in Aave V3 only, not in Kamino Lend.' };
    expect(outcome([deposit()], context(['what does Aave pay for USDC?', kamino]))).toMatchObject(told);
    // FloFi said that it repeats them in Aave only, and they take it.
    expect(outcome([deposit()], context([kamino, 'ok, use that one']))).toMatchObject({ kind: 'PROPOSALS', items: [{ input: INPUT, notes: ['Check the protocol: Aave V3.'] }] });
    expect(outcome([deposit()], context([kamino, 'ok, Aave then']))).toMatchObject({ kind: 'PROPOSALS', items: [{ notes: [] }] });
    expect(outcome([deposit()], context(['deposit 100 USDC in Aave on Base every Friday at 14:30 UTC', 'go ahead']))).toMatchObject({ kind: 'PROPOSALS', items: [{ notes: [] }] });
  });
  it('a network nobody named is asked for, in their language, and never chosen; one on a card already shown is theirs', () => {
    const said = 'deposit 100 USDC into Aave V3 every Friday at 14:30 UTC';
    for (const network of ['base', 'arbitrum-one', 'ethereum']) expect(outcome([deposit({ network })], context(said))).toMatchObject({ kind: 'ASK', text: 'Deposit USDC on which network: Ethereum, Base, Arbitrum One?', options: [], pending: null, recall: 'Flofi asked the user which network the automation trades on.' });
    expect(outcome([deposit()], context('deposite 100 USDC na Aave V3 toda sexta às 14:30 UTC', { language: 'PT' }))).toMatchObject({ kind: 'ASK', text: 'Depositar USDC em qual rede: Ethereum, Base, Arbitrum One?' });
    // Only the networks with that very reserve are named.
    expect(outcome([deposit({ asset: 'ARB', spend: 'ARB', network: 'arbitrum-one' })], context('deposit 100 ARB into Aave V3 every Friday at 14:30 UTC'))).toMatchObject({ kind: 'ASK', text: 'Deposit ARB on which network: Arbitrum One?' });
    expect(outcome([deposit()], context([said, 'Base']))).toMatchObject({ kind: 'PROPOSALS', items: [{ input: INPUT }] });
    for (const more of [{ replaces: true }, {}]) expect(outcome([deposit()], context(said, { shown: [INPUT] }), more).kind).toBe('PROPOSALS');
    // A trade keeps what it did.
    expect(outcome([{ kind: 'RECURRING_TRADE', schedule: FRIDAY, trade: { side: 'BUY', asset: 'ETH', network: 'base', amount: '50', spend: 'USDC' } }], context('buy 50 USDC of ETH every Friday at 14:30')).kind).toBe('PROPOSALS');
  });
  it('an amount the person did not write is asked for, in the asset deposited, and never called a purchase', () => {
    expect(outcome([deposit({ amount: '500' })], context('deposit USDC in Aave on Base every Friday at 14:30 UTC'))).toMatchObject({ kind: 'ASK', text: 'How much USDC should each deposit use?', options: [], pending: null });
    expect(outcome([deposit({ amount: '500' })], context('deposite USDC na Aave da Base toda sexta às 14:30 UTC', { language: 'PT' }))).toMatchObject({ kind: 'ASK', text: 'Quanto USDC depositar a cada vez?' });
  });
  it('dollars are never read as an amount of the asset: the amount is asked for in it', () => {
    for (const asset of ['WETH', 'USDC']) expect(refused([deposit({ asset, spend: 'USD' })], context(`deposit $100 of ${asset} in Aave on Base every Friday at 14:30 UTC`))).toMatchObject({ code: 'SPEND_NOT_SUPPORTED', detail: expect.stringContaining(`how much ${asset}`) });
    expect(refused([deposit({ spend: null })])).toMatchObject({ code: 'VALUE_MISSING', field: 'rules[0].trade.spend' });
  });
  it('an asset or a network without that market is refused, and nothing near it is used', () => {
    expect(refused([deposit({ asset: 'ETH', spend: 'ETH', amount: '1' })], context('deposit 1 ETH in Aave on Base every Friday at 14:30 UTC'))).toMatchObject({ code: 'NOT_SUPPORTED', field: 'rules[0].trade.asset', detail: expect.stringContaining('ETH') });
    for (const network of ['solana', 'robinhood']) expect(refused([deposit({ network })], context(`deposit 100 USDC in Aave on ${network} every Friday at 14:30 UTC`))).toMatchObject({ code: 'NOT_SUPPORTED', field: 'rules[0].trade.network', detail: expect.stringContaining('Base, Arbitrum One') });
    expect(refused([deposit({ network: 'base-sepolia' })])).toMatchObject({ field: 'rules[0].trade.network' });
    expect(propose([deposit({ asset: 'cbbtc', spend: 'cbBTC', amount: '0.01' })], context('deposit 0.01 cbBTC in Aave on Base every Friday at 14:30 UTC'))).toMatchObject({ action: { asset: 'cbBTC' } });
  });
  it('another token or network than the one written is asked about, as for a purchase', () => {
    expect(outcome([deposit()], context('deposit 100 USDT in Aave on Base every Friday at 14:30 UTC'))).toMatchObject({ kind: 'ASK', options: [{ label: 'USDT' }, { label: 'USDC' }] });
    expect(outcome([deposit()], context('deposit 100 USDC in Aave on Arbitrum every Friday at 14:30 UTC'))).toMatchObject({ kind: 'ASK', text: 'Which network do you mean: Arbitrum One or Base?' });
  });
  it('only a schedule deposits, and only a deposit: no condition, side, price difference, recipient, borrow, repay or withdrawal', () => {
    const condition = { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'LT', value: '3000', about: { type: 'ASSET', asset: 'ETH' } }] };
    expect(refused([{ kind: 'CONDITION', condition, trade: { protocol: 'Aave V3', network: 'base', asset: 'USDC', amount: '100' } }])).toMatchObject({ code: 'ARGUMENTS_INVALID', field: 'rules[0].trade.protocol', detail: expect.stringContaining('on a schedule') });
    expect(refused([deposit({}, { condition })])).toMatchObject({ code: 'ARGUMENTS_INVALID', field: 'rules[0].condition' });
    for (const [key, value] of [['side', 'BUY'], ['slippageBps', '50'], ['recipient', FIXTURE_EVM], ['quote', 'USDT'], ['beneficiary', FIXTURE_EVM]] as const) expect(refused([deposit({ [key]: value })])).toMatchObject({ code: 'ARGUMENTS_INVALID', field: `rules[0].trade.${key}` });
    for (const side of ['BORROW', 'REPAY', 'WITHDRAW']) expect(refused([deposit({ side })])).toMatchObject({ code: 'ARGUMENTS_INVALID' });
    expect(alertOf(INPUT, 'EN')).toBeNull();
  });
  it('its limit is counted in the asset, and one a single deposit passes is asked about', () => {
    const limits = { amount: '300', amountPer: 'MONTH' }; expect(propose([deposit({}, { limits })], context(`${SAID.EN}, at most 300 USDC a month`))).toMatchObject({ limits: { maxAmountPerPeriod: { amount: '300', period: 'MONTH' }, maxSlippageBps: null } });
    expect(refused([deposit({}, { limits: { amount: '50', amountPer: 'MONTH' } })], context(`${SAID.EN}, at most 50 USDC a month`))).toMatchObject({ code: 'LIMIT_PERIOD_AMOUNT', field: 'rules[0].limits.amount' });
  });
  it('a limit said in dollars is never counted in the asset: it is asked for in it, and not called a sale', () => {
    const weth = deposit({ asset: 'WETH', amount: '0.1', spend: 'WETH' }, { limits: { amount: '500', amountPer: 'MONTH' } });
    const made = outcome([weth], context('deposit 0.1 WETH in Aave on Base every Friday at 14:30 UTC, at most $500 a month'));
    expect(made).toMatchObject({ kind: 'ASK', text: 'The limit of a deposit is in WETH, what it deposits. How much WETH per month, at most? Write the number and WETH.', options: [], pending: null, invalid: expect.stringContaining('the limit of a deposit is counted in WETH') });
    expect(outcome([weth], context('deposite 0,1 WETH na Aave da Base toda sexta às 14:30 UTC, no máximo 500 dólares por mês', { language: 'PT' }))).toMatchObject({ kind: 'ASK', text: 'O limite de um depósito é em WETH, o que ele deposita. Quanto WETH por mês, no máximo? Escreva o número e WETH.' });
    expect(JSON.stringify(made)).not.toMatch(/\b(?:sale|sell|sells|sold)\b/i);
    // Said in the asset, in answer to the question, or on the card already shown, it is theirs.
    const one = deposit({ asset: 'WETH', amount: '0.1', spend: 'WETH' }, { limits: { amount: '1', amountPer: 'MONTH' } }), first = 'deposit 0.1 WETH in Aave on Base every Friday at 14:30 UTC';
    expect(propose([one], context(`${first}, at most 1 WETH a month`))).toMatchObject({ limits: { maxAmountPerPeriod: { amount: '1', period: 'MONTH' } } }); expect(propose([one], context([`${first}, at most $500 a month`, '1 WETH']))).toMatchObject({ limits: { maxAmountPerPeriod: { amount: '1', period: 'MONTH' } } });
    const card = propose([one], context(`${first}, at most 1 WETH a month`)); expect(propose([one], context([first, 'on mondays'], { shown: [card] }), { replaces: true })).toMatchObject({ limits: { maxAmountPerPeriod: { amount: '1' } } });
  });
  it('a trade without its side, and one with a protocol, say what to send', () => {
    const trade = { asset: 'ETH', network: 'base', amount: '50', spend: 'USDC' }, recurring = (more: Raw) => ({ kind: 'RECURRING_TRADE', schedule: FRIDAY, trade: { ...trade, ...more } }), condition = { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'LT', value: '3000', about: { type: 'ASSET', asset: 'ETH' } }] };
    expect(refused([recurring({})])).toMatchObject({ field: 'rules[0].trade.side', detail: 'send BUY or SELL as the user said it; ask only if they did not' });
    expect(refused([recurring({ protocol: 'Aave V3' })])).toMatchObject({ field: 'rules[0].trade.protocol', detail: 'send kind RECURRING_DEPOSIT, without side' });
    expect(refused([{ kind: 'CONDITION', condition, trade: { ...trade, protocol: 'Aave V3' } }])).toMatchObject({ field: 'rules[0].trade.protocol', detail: expect.stringContaining('prepares none when a condition becomes true') });
    expect(outcome([deposit({ amount: '500' })], context('deposit USDC in Aave on Base every Friday at 14:30 UTC'))).toMatchObject({ recall: 'Flofi asked the user how much each trade or deposit of the automation should use.' });
  });
  it('changing the proposal on screen keeps what was not said again', () => {
    const shown = [INPUT], made = propose([deposit({ amount: '150' })], context([SAID.EN, 'make it 150'], { shown }), { replaces: true }); expect(made).toMatchObject({ action: { amount: '150', network: 'base' }, limits: { maxAmountPerExecution: '150' }, schedule: { timezone: 'UTC' } });
    expect(propose([deposit({}, { schedule: { ...FRIDAY, weekday: 'MON' } })], context([SAID.EN, 'mondays instead'], { shown }), { replaces: true })).toMatchObject({ action: { amount: '100' }, schedule: { weekday: 1 } });
  });
});

describe('what FloFi says of it', () => {
  it('a chat without cards says a deposit, the protocol, the network and the hour, with a link that opens the form', () => {
    expect(automationText(INPUT, 'EN')).toBe('FloFi understood: a deposit of 100 USDC in Aave V3 on Base, every week on Friday at 14:30 (UTC).');
    expect(automationText(INPUT, 'PT')).toBe('O FloFi entendeu: um depósito de 100 USDC na Aave V3 da Base, toda semana, sexta-feira às 14:30 (UTC).');
    const [message] = automationMessages([{ input: { ...INPUT, limits: { ...INPUT.limits, maxAmountPerPeriod: { amount: '300', period: 'MONTH' } } }, notes: [] }], 'EN');
    expect(message!.text).toContain('Set in the form: at most 300 USDC a month.'); expect(message!.link.path).toMatch(/^\/app\/automations#automation=/);
    for (const language of ['EN', 'PT'] as const) expect(`${automationText(INPUT, language)} ${ruleName(INPUT, language)}`).not.toMatch(/buy|purchase|sell|sale|compra|venda/i);
  });
  it('the transcript a model may read keeps public figures only', () => {
    expect(proposalRecall(INPUT)).toBe('Flofi showed this proposal, which waits for the user\'s button: every FRI at 14:30. Deposit 100 USDC in Aave V3 on Base.');
  });
  it('an EVM wallet owns it, and the markets of the deployment decide whether it can be created', () => {
    expect(automationWalletKind(INPUT)).toBe('eip155');
    const supply = { protocol: 'AAVE_V3', network: 'base', networkLabel: 'Base', assets: ['USDC', 'WETH'], executable: true, reason: null }, capabilities = (supplies?: readonly unknown[]) => ({ priceSource: 'off', priceEvidence: null, observable: [], routes: [], unavailable: [], ...supplies ? { supplies } : {} }) as unknown as CapabilityView;
    expect(automationCapabilityIssue(INPUT, capabilities([supply]))).toBeNull(); expect(automationCapabilityIssue(INPUT, capabilities())).toBe('This action is not enabled on this deployment.');
    expect(automationCapabilityIssue(INPUT, capabilities([{ ...supply, executable: false, reason: 'MAINNET_HANDOFF_DISABLED_BY_POLICY' }]))).toBe('Real-funds automations are disabled on this deployment.');
    expect(automationCapabilityIssue({ ...INPUT, action: { ...INPUT.action, asset: 'AAVE' } }, capabilities([supply]))).toBe('FloFi cannot repeat a deposit of this asset in Aave on this network. Choose another asset.');
  });
});

describe('the link that opens the form', () => {
  const PAGE = '/app/automations', open = (path: string) => readAutomationHandoff(path.slice(PAGE.length)), encode = (input: unknown) => `#automation=${Buffer.from(JSON.stringify({ v: 1, input })).toString('base64url')}`;
  it('brings back the same deposit, and no wallet', () => { const path = automationHandoffPath({ input: INPUT })!; expect(open(path)).toEqual({ input: INPUT, complete: true }); expect(Buffer.from(path.split('=')[1]!, 'base64url').toString()).not.toMatch(/0x|beneficiary/); });
  it('one somebody altered is not opened: another protocol, a credited account, a limit, an asset that is not there', () => {
    expect(readAutomationHandoff(encode(INPUT))).toEqual({ input: INPUT, complete: true });
    for (const action of [{ protocol: 'KAMINO' }, { beneficiary: FIXTURE_EVM }, { asset: 'BRS' }, { network: 'base-sepolia' }, { kind: 'WITHDRAW' }]) expect(readAutomationHandoff(encode({ ...INPUT, action: { ...INPUT.action, ...action } })), JSON.stringify(action)).toBeNull();
    expect(readAutomationHandoff(encode({ ...INPUT, limits: { ...INPUT.limits, maxAmountPerExecution: '5' } }))).toBeNull(); expect(readAutomationHandoff(encode({ ...INPUT, limits: { ...INPUT.limits, maxSlippageBps: 50 } }))).toBeNull();
  });
});

const rule = (over: Partial<RuleView> = {}): RuleView => ({ telegramEnabled: true, editSupply: INPUT.action, ruleId: 'aut_a', name: INPUT.name, kind: 'SCHEDULED_DCA', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, version: 1, timezone: 'UTC', schedule: { frequency: 'WEEKLY', weekday: 5, time: '14:30' }, condition: null, watch: null,
  limits: INPUT.limits, action: { protocol: 'AAVE_V3', network: 'base', networkLabel: 'Base', inputAsset: 'USDC', outputAsset: 'USDC', amount: '100', slippageBps: null, side: null, fundsClass: 'REAL_FUNDS' }, source: null, nextEvaluationAt: null, lastEvaluationAt: null, lastOutcome: null, lastObservation: null, armed: null, attention: null, expiresAt: null, createdAt: '2026-12-01T00:00:00Z', pending: 0, ...over });

describe('the form and a saved one', () => {
  it('the form\'s own fields write the same input, without a price difference', () => {
    expect(inputOf({ ...initialDraft(), name: INPUT.name, source: 'SUPPLY', supplyAsset: 'USDC', network: 'base', amount: '100', weekday: '5', time: '14:30', timezone: 'UTC' })).toEqual(INPUT);
  });
  it('a saved one opens in the form as it is and saves unchanged', () => {
    expect(editableRule(rule())).toBe(true); expect(draftOfRule(rule())).toMatchObject({ source: 'SUPPLY', supplyAsset: 'USDC', network: 'base', amount: '100', weekday: '5' }); expect(inputOfRule(rule())).toEqual(INPUT);
  });
  it('a saved one, of a deposit or of a trade, shows no limit nobody set, saves unchanged as it was, and takes a larger amount', () => {
    const route = { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '100', slippageBps: 50 } as const, { editSupply: _deposit, ...plain } = rule(); void _deposit;
    const bought = { ...plain, editRoute: route, action: { network: 'base', networkLabel: 'Base', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100', slippageBps: 50, side: 'BUY', fundsClass: 'REAL_FUNDS' } } as RuleView;
    for (const [saved, action] of [[rule(), INPUT.action], [bought, route]] as const) {
      expect(draftOfRule(saved).maxPerExecution).toBe(''); expect(inputOfRule(saved)).toEqual({ ...INPUT, action });
      expect(editedInput({ ...initialDraft(), ...draftOfRule(saved), amount: '200' }, saved)).toEqual({ ...INPUT, action: { ...action, amount: '200' }, limits: { ...INPUT.limits, maxAmountPerExecution: '200' } });
      // One they did set, and a rule without any, stay.
      const own = { ...saved, limits: { ...saved.limits, maxAmountPerExecution: '150' } }, none = { ...saved, limits: { ...saved.limits, maxAmountPerExecution: null } };
      expect(draftOfRule(own).maxPerExecution).toBe('150'); expect(inputOfRule(own)).toEqual({ ...INPUT, action, limits: own.limits }); expect(inputOfRule(none)).toEqual({ ...INPUT, action, limits: none.limits });
    }
  });
  const change = (items: readonly Raw[], said = 'change it') => { const found = automationToolCall('change_automation', JSON.stringify({ changes: items }), NOW)!; if (!found.ok) throw new Error(found.detail); return changeRule(INPUT, (found.call as ChangeCall).changes, context([said])); };
  const after = (made: ChangeOutcome): AutomationInput => { if (made.kind !== 'CHANGED') throw new Error(JSON.stringify(made)); expect(validateAutomationInput(made.input, NOW).ok).toBe(true); return made.input; };
  it('its amount, network, schedule and name change alone, and before and after are said as a deposit', () => {
    const more = after(change([{ type: 'AMOUNT', op: 'SET', value: '150', unit: 'ASSET', spend: 'USDC' }], 'make it 150 USDC')); expect(more).toEqual({ ...INPUT, action: { ...INPUT.action, amount: '150' }, limits: { ...INPUT.limits, maxAmountPerExecution: '150' } });
    expect(ruleDifferences(INPUT, more, 'EN')).toEqual([{ label: 'Amount', from: '100 USDC', to: '150 USDC' }]);
    const moved = after(change([{ type: 'NETWORK', network: 'arbitrum-one' }], 'on Arbitrum')); expect(moved).toMatchObject({ action: { network: 'arbitrum-one', asset: 'USDC', amount: '100' } }); expect(ruleDifferences(INPUT, moved, 'PT')).toEqual([{ label: 'Rede', from: 'Base', to: 'Arbitrum One' }]);
    expect(after(change([{ type: 'SCHEDULE', weekday: 'MON', time: '09:00' }], 'mondays at 9:00'))).toMatchObject({ schedule: { weekday: 1, time: '09:00' }, action: INPUT.action }); expect(after(change([{ type: 'RENAME', name: 'Savings' }]))).toMatchObject({ name: 'Savings' });
    expect(after(change([{ type: 'VALUE', op: 'INCREASE', value: '50' }], 'add 50'))).toMatchObject({ action: { amount: '150' } });
  });
  it('a change it has no place for is refused: a price difference, dollars, a network without that market, an amount nobody said', () => {
    expect(change([{ type: 'SLIPPAGE', value: '50' }], '0.5%').kind).toBe('REFUSED'); expect(change([{ type: 'NETWORK', network: 'solana' }], 'on Solana')).toMatchObject({ kind: 'REFUSED', text: 'FloFi cannot repeat a deposit of this asset in Aave on this network. Choose another asset.' });
    expect(change([{ type: 'AMOUNT', op: 'SET', value: '150', unit: 'USD' }], 'make it $150')).toMatchObject({ kind: 'REFUSED', text: expect.stringContaining('USDC') }); expect(change([{ type: 'AMOUNT', op: 'SET', value: '900' }], 'make it bigger')).toMatchObject({ kind: 'REFUSED', text: 'How much USDC should each deposit use?' });
  });
  it('said again whole after it was created, it is an edit of that one', () => {
    const next = { ...INPUT, action: { ...INPUT.action, asset: 'EURC' }, name: 'EURC recurring deposit' } as AutomationInput, made = replaceRule(INPUT, next, 'EN'); expect(made).toEqual({ kind: 'CHANGED', input: next, notes: [] });
    expect(ruleDifferences(INPUT, next, 'EN')).toEqual([{ label: 'Name', from: 'USDC recurring deposit', to: 'EURC recurring deposit' }, { label: 'Action', from: 'Deposit USDC · Aave V3', to: 'Deposit EURC · Aave V3' }, { label: 'Amount', from: '100 USDC', to: '100 EURC' }]);
  });
  it('one that was created never becomes a purchase, nor a purchase a deposit: the other is a new proposal', () => {
    const buy = { ...INPUT, name: 'USDC Recurring buy', action: { kind: 'ROUTE', asset: 'ETH', side: 'BUY', network: 'base', amount: '100', slippageBps: 50 } } as AutomationInput, page = { kind: 'REFUSED', text: 'This automation cannot be changed here. Open it on the Automations page.' };
    expect(replaceRule(INPUT, buy, 'EN')).toEqual(page); expect(replaceRule(buy, INPUT, 'EN')).toEqual(page);
    const made = (input: AutomationInput, ruleId: string): AutomationCardRecord => ({ proposalId: ruleId, key: '', input, ruleId, owner: `eip155:${FIXTURE_EVM}` }), again = { ...INPUT, action: { ...INPUT.action, amount: '150' } } as AutomationInput;
    expect(createdAgain([buy], [made(INPUT, 'a')], [])).toEqual([undefined]); expect(createdAgain([again], [made(buy, 'b')], [])).toEqual([undefined]);
    // Beside each other, each is a change of its own.
    expect(createdAgain([again], [made(INPUT, 'a'), made(buy, 'b')], []).map(card => card?.ruleId)).toEqual(['a']); expect(createdAgain([buy, again], [made(INPUT, 'a'), made(buy, 'b')], []).map(card => card?.ruleId)).toEqual(['b', 'a']);
  });
  it('"my deposit" is that one, and a purchase is not', () => {
    const owner = { namespace: 'eip155' as const, address: FIXTURE_EVM }, saved = { owner, rule: rule() }, { editSupply: _deposit, ...plain } = rule(); void _deposit;
    const bought = { owner, rule: { ...plain, ruleId: 'aut_b', name: 'ETH Recurring buy', action: { network: 'base', networkLabel: 'Base', inputAsset: 'USDC', outputAsset: 'ETH', amount: '10', slippageBps: 50, side: 'BUY', fundsClass: 'REAL_FUNDS' } } as RuleView };
    expect(targetRules({ ...ANY_RULE, kind: 'RECURRING_DEPOSIT' }, 'PAUSE', [saved, bought])).toEqual({ kind: 'ONE', rule: saved }); expect(targetRules({ ...ANY_RULE, kind: 'RECURRING_TRADE' }, 'PAUSE', [saved, bought])).toEqual({ kind: 'ONE', rule: bought });
    expect(targetRules({ ...ANY_RULE, asset: 'USDC' }, 'PAUSE', [saved, bought])).toEqual({ kind: 'ONE', rule: saved });
  });
});

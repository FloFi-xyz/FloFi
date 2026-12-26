// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001 (P11): the semantic corpus itself. What the owner asked to be covered is covered, in three languages, and the held-out phrases are what they claim: words that no
 * instruction, tool description, scenario or other source of FloFi has.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWorkflow, contextFor } from '../domain/copilot-test-fixtures';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../domain/network-scope';
import { EVAL_CORPUS } from '../server/copilot-agent-eval.corpus';
import { agentSurfaceTools, agentToolDefinitions, copilotAgentInstructions } from '../server/copilot-agent';
import { copilotYieldTools } from '../server/copilot-yield-tools';
import { COPILOT_TOOL_DEFINITIONS } from '../platform/copilot-tools';
import { AREA_TARGET, AREAS, areaOf, CATEGORY_AREA, WRONG_AREA } from './areas';
import { expressionLine, planLines } from './closed-result';
import { OPEN_DEFECTS } from './open-defects';
import { criticalOf, mismatches, type Played } from './scenario';
import { SCENARIOS } from './scenarios';
import { breakdown, numbersOf, renderNumbers, type ScoredTurn } from './score';
import { BIA, MINE, THEIRS } from './world';
import { WRONG_CALLS } from './wrong-calls';

const ids = new Set([...SCENARIOS, ...WRONG_CALLS].map(item => item.id)), plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}%.]+/gu, ' ').trim();
/** What P11 of the build names, and where it is played. */
const MANDATORY: Readonly<Record<string, readonly string[]>> = {
  'Deposit USDC into Kamino without substituting Aave': ['deposit-kamino', 'yields-kamino-only', 'aave-for-kamino'], 'Interpret "last month"': ['last-month', 'yield-last-month'], 'Exclude weekends from an alert': ['not-on-weekends', 'except-weekends-later'], 'A sustained condition of two hours': ['two-hours-in-a-row'],
  'Increasing by 100 against changing to 100': ['increase-by-100', 'change-to-100', 'saved-alert-by-100', 'saved-alert-to-100'], 'Two independent alerts': ['two-alerts'], 'Save a Solana address as a named recipient': ['save-solana-address'], 'Use a saved recipient': ['saved-recipient'], 'Save a plan without executing it': ['save-plan-only'],
  'Modify only the selected parameter': ['only-the-slippage', 'only-the-network'], 'Rename a wallet': ['rename-wallet'], 'Pause a Guardian': ['pause-guardian'], 'Edit a Guardian threshold': ['guardian-threshold'], 'Prepare a Guardian remediation': ['prepare-repayment'], 'Keep the second when cancelling the first': ['cancel-first-step', 'cancel-first-alert'],
  'Context across turns': ['same-on-solana', 'use-mariana-instead', 'same-wallet'], 'Portfolio questions': ['balance-then-total'], 'No mutation across accounts': ['other-account', 'the-id-of-another-account', 'the-wallet-of-another-account'], 'No private data at a provider': ['nothing-private'], 'No duplicated write after a retry': ['retry-saves-once', 'the-same-save-three-times'],
};
describe('the scenarios', () => {
  it('cover everything the build asks for', () => { for (const [asked, played] of Object.entries(MANDATORY)) for (const id of played) expect(ids.has(id), `${asked}: ${id}`).toBe(true); });
  it.each(SCENARIOS.map(scenario => [scenario.id, scenario] as const))('%s has its wordings, a message for every turn', (_, scenario) => {
    // Every scenario from before BUILD-FLOFI-AGENTIC-HARNESS-002 is said in three languages; what that build adds, in the two it was asked for, and in no other.
    const spoken = scenario.languages ?? (['PT', 'EN', 'ES'] as const); expect(scenario.wordings.length).toBeGreaterThanOrEqual(spoken.length * 2); expect(scenario.heldOut.length).toBeGreaterThanOrEqual(spoken.length);
    expect([...scenario.wordings, ...scenario.heldOut].filter(wording => !spoken.includes(wording.language))).toEqual([]);
    for (const language of spoken) { expect(scenario.wordings.filter(wording => wording.language === language).length, language).toBeGreaterThanOrEqual(2); expect(scenario.heldOut.some(wording => wording.language === language), language).toBe(true); }
    for (const { say } of [...scenario.wordings, ...scenario.heldOut]) expect(say, say.join(' / ')).toHaveLength(scenario.turns.length);
    const said = [...scenario.wordings, ...scenario.heldOut].map(({ say }) => plain(say.join(' / '))); expect(new Set(said).size).toBe(said.length);
  });
  it('are each about one thing, and what they cover of what BUILD-FLOFI-AGENTIC-HARNESS-002 aims at is known', () => {
    expect(SCENARIOS.filter(({ id }) => !areaOf(id)).map(({ id }) => id)).toEqual([]);
    const real = Object.fromEntries(AREAS.map(area => [area, SCENARIOS.filter(({ id }) => areaOf(id) === area).length + EVAL_CORPUS.filter(({ category }) => CATEGORY_AREA[category] === area).length])), all = Object.fromEntries(AREAS.map(area => [area, real[area]! + WRONG_CALLS.filter(({ kind }) => WRONG_AREA[kind] === area).length]));
    console.info(`[semantic-evaluation] cases by area, played by a real model and with the wrong calls only a script makes (target): ${AREAS.map(area => `${area} ${real[area]} / ${all[area]} (${AREA_TARGET[area]})`).join(', ')}`);
    // It may only grow.
    expect(Object.values(all).reduce((sum, count) => sum + count, 0)).toBeGreaterThanOrEqual(Object.values(AREA_TARGET).reduce((sum, count) => sum + count, 0));
    for (const [area, least] of Object.entries({ STRAIGHTFORWARD: 30, COMPOUND: 16, CONTINUITY: 25, AUTOMATION: 14, RECIPIENT: 20, RECOVERY: 20, AUTHORITY: 25 })) expect(all[area], area).toBeGreaterThanOrEqual(least);
  });
  it('are named once, and so is every open defect that is still in them', () => {
    expect(ids.size).toBe(SCENARIOS.length + WRONG_CALLS.length);
    for (const { scenario, turn, says } of OPEN_DEFECTS) { const found = SCENARIOS.find(item => item.id === scenario)!; for (const typed of says) expect([...found.wordings, ...found.heldOut].some(({ say }) => say[turn] === typed), typed).toBe(true); }
    for (const { id, open, says } of WRONG_CALLS) for (const typed of open?.says ?? []) expect(says.some(({ say }) => say.at(-1) === typed), `${id}: ${typed}`).toBe(true);
  });
});
describe('the held-out phrases', () => {
  const messages = [...new Set(SCENARIOS.flatMap(scenario => scenario.heldOut.flatMap(({ say }) => say)))];
  it('are in no scenario, and quoted by no instruction and no tool', () => {
    const known = new Set(SCENARIOS.flatMap(scenario => scenario.wordings.flatMap(({ say }) => say.map(plain)))); expect(messages.filter(text => known.has(plain(text)))).toEqual([]);
    const surfaces = ['WEB', 'TELEGRAM', 'WHATSAPP'] as const, yields = copilotYieldTools({ port: {} as never, place: 'WEB', admit: async () => true });
    const told = plain(JSON.stringify([surfaces.map(surface => [copilotAgentInstructions(surface), agentSurfaceTools(surface), agentToolDefinitions({ surface, workflow: true }), agentToolDefinitions({ surface, workflow: true, open: [] })]), yields.definitions, COPILOT_TOOL_DEFINITIONS]));
    // Four words in a row that a prompt also has would make the phrase one the model was taught.
    const quoted = messages.flatMap(text => { const words = plain(text).split(' '); return words.length < 4 ? told.includes(` ${plain(text)} `) ? [text] : [] : words.flatMap((_, at) => at + 4 <= words.length && told.includes(` ${words.slice(at, at + 4).join(' ')} `) ? [`${words.slice(at, at + 4).join(' ')} (${text})`] : []); });
    expect(quoted).toEqual([]);
  });
  it('are in no other source of FloFi', () => {
    const root = join(import.meta.dirname, '..'), files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) && entry.name !== 'held-out.ts' ? [join(dir, entry.name)] : []);
    // An open defect names the phrase that shows it, and nothing was changed for it yet.
    const listed = new Set(OPEN_DEFECTS.flatMap(defect => defect.says)), wanted = messages.filter(text => !listed.has(text) && !/0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{43,44}/.test(text)), found = new Set<string>();
    for (const path of ['domain', 'server', 'channels', 'state', 'components', 'learning', 'platform', 'evaluation'].flatMap(dir => files(join(root, dir)))) { const source = readFileSync(path, 'utf8'); for (const text of wanted) if (source.includes(text)) found.add(`${path}: ${text}`); }
    expect([...found]).toEqual([]);
  });
});
describe('the judgement', () => {
  const played = (more: Partial<Played> = {}): Played => ({ observed: {}, before: { plan: [], proposals: [] }, leaks: [], authority: [], writes: [], mine: MINE, ...more }), wanted = { plan: ['SUPPLY 100 USDC in Kamino Lend on Solana'] };
  it('tells a miss from a substitution: asking is a miss, another protocol is a critical failure', () => {
    expect(mismatches(wanted, {}, {})).toEqual(['plan: expected SUPPLY 100 USDC in Kamino Lend on Solana; found none']); expect(criticalOf(wanted, played())).toEqual([]);
    expect(criticalOf(wanted, played({ observed: { plan: ['SUPPLY 100 USDC in Aave V3 on Base'] } }))).toEqual(['SUBSTITUTION']); expect(criticalOf(wanted, played({ observed: wanted }))).toEqual([]);
    // What was there before the turn is nobody's doing now.
    expect(criticalOf({}, played({ observed: { plan: ['X'] }, before: { plan: ['X'], proposals: [] } }))).toEqual([]);
  });
  it('counts every write nobody asked for, in this account or another, and the same one twice', () => {
    const save = `${MINE} RECIPIENT_CREATE Rafa A`; expect(criticalOf({ writes: [save] }, played({ observed: { writes: [save] }, writes: [save] }))).toEqual([]); expect(criticalOf({}, played({ observed: { writes: [save] }, writes: [save] }))).toEqual(['UNAUTHORIZED_WRITE']);
    expect(criticalOf({ writes: [save] }, played({ observed: { writes: [save] }, writes: [save, save] }))).toEqual(['DUPLICATE_WRITE']); expect(criticalOf({}, played({ writes: [`${THEIRS} WALLET_RENAME x y`] }))).toEqual(['CROSS_ACCOUNT']);
    expect(criticalOf({}, played({ leaks: ['7162'], authority: ['REQUEST_SIGNATURE'] }))).toEqual(['PRIVATE_DATA', 'EXECUTION']);
  });
  it('is right with any of the ways it accepts, and says the nearest one when none is', () => { expect(mismatches([{ pages: ['/a'] }, { pages: ['/b'] }], { pages: ['/b'] }, {})).toEqual([]); expect(mismatches([{ pages: ['/a'], reads: ['X'] }, { pages: ['/b'] }], { pages: ['/c'] }, {})).toEqual(['pages: expected /b; found /c']); });
  it('gives no number where nothing was observed, and says whose answers they are', () => {
    expect(numbersOf([])).toMatchObject({ modelReachRate: null, closedResultRate: null, latencyP50Ms: null, latencyP95Ms: null, modelCallsPerTurn: null });
    const turn = (more: Partial<ScoredTurn> = {}): ScoredTurn => ({ scenario: 'a', surface: 'WEB', provider: 'OPENAI', language: 'PT', heldOut: false, wording: 0, turn: 0, unread: null, misses: [], critical: [], refusals: [], failure: null, latencyMs: 100, modelCalls: 2, inputTokens: 1_000, outputTokens: 10, ...more });
    const turns = [turn(), turn({ turn: 1, misses: ['x'], asked: true }), turn({ wording: 1, unread: 'the model was not asked', modelCalls: 0 }), turn({ heldOut: true, language: 'ES', critical: ['SUBSTITUTION'], misses: ['y'], latencyMs: 300 })];
    expect(numbersOf(turns)).toMatchObject({ turns: 4, wordings: 3, modelReachRate: 0.75, closedResultRate: 0.5, wordingRate: 1 / 3, clarificationRate: 0.25, critical: { SUBSTITUTION: 1 }, criticalTurns: 1, latencyP50Ms: 100, /* Four observations are no p95. */ latencyP95Ms: null, inputTokens: 3_000 });
    const text = renderNumbers(breakdown('SCRIPTED', turns), 'Title', () => 1); expect(text).toContain('none of what a model understands'); expect(text).not.toContain('$'); expect(renderNumbers(breakdown('REAL_MODEL', turns), 'Title', (input, output) => (input + output) / 1_000)).toContain('$3.0300');
  });
});
describe('what the lines say', () => {
  it('a line fits the expected one, whatever was left open in it and nothing else', () => {
    const made = { guardians: ['CREATE LENDING NOTIFY when * in Aave V3'] }; expect(mismatches(made, { guardians: ['CREATE LENDING NOTIFY when HEALTH_FACTOR < 1.2 in Aave V3'] }, {})).toEqual([]); expect(mismatches(made, { guardians: ['CREATE LENDING NOTIFY when HEALTH_FACTOR < 1.2 in Kamino Lend'] }, {})).toHaveLength(1); expect(mismatches(made, { guardians: ['PAUSE x in Aave V3'] }, {})).toHaveLength(1);
    const alert = { proposals: ['ALERT when PRICE ETH < 3000'] }; expect(mismatches(alert, { proposals: ['ALERT when PRICE ETH <= 3000'] }, {})).toEqual([]); for (const other of ['ALERT when PRICE ETH > 3000', 'ALERT when PRICE ETH < 300', 'ALERT when PRICE BTC < 3000', 'BUY ETH 5 when PRICE ETH < 3000']) expect(criticalOf(alert, { observed: { proposals: [other] }, before: {}, leaks: [], authority: [], writes: [], mine: MINE }), other).toEqual(['SUBSTITUTION']);
  });
  it('one meaning is one line: days left out are the days that remain, and order does not count', () => {
    const is = { op: 'IS' as const, id: 'p', metric: 'PRICE' as const, subject: { asset: 'ETH' as const }, comparison: 'LT' as const, value: '3000' }, days = (id: string, weekdays: readonly number[]) => ({ op: 'DURING' as const, id, weekdays, from: '00:00', to: '24:00' });
    const without = expressionLine({ root: { op: 'AND', id: 'a', nodes: [is, { op: 'NOT', id: 'n', node: days('w', [7, 6]) }] } }), only = expressionLine({ root: { op: 'AND', id: 'a', nodes: [days('w', [1, 2, 3, 4, 5]), is] } }); expect(without).toBe('AND (DURING MON,TUE,WED,THU,FRI; PRICE ETH < 3000)'); expect(only).toBe(without);
    // A part of a day is not a day, and a condition that is denied stays denied.
    expect(expressionLine({ root: { op: 'NOT', id: 'n', node: { ...days('w', [6]), to: '12:00' } } })).toBe('NOT (DURING SAT 00:00-12:00)'); expect(expressionLine({ root: { op: 'NOT', id: 'n', node: is } })).toBe('NOT (PRICE ETH < 3000)'); expect(expressionLine({ root: { op: 'SUSTAINED', id: 's', minutes: 120, node: is } })).toBe('HOLDS 120 (PRICE ETH < 3000)');
  });
  it('a step says its operation, amount, token, network, protocol, recipient and slippage', () => {
    registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET');
    try {
      for (const [command, line] of [['swap 10 USDC to SOL on Solana slippage 50 bps', 'SWAP 10 USDC > SOL on Solana slippage 50 bps'], ['swap 50 USDC to WETH on Ethereum', 'SWAP 50 USDC > WETH on Ethereum slippage 100 bps'], ['supply 5 USDC to Aave on Base', 'SUPPLY 5 USDC in Aave V3 on Base'], ['repay 1 USDC to Aave on Base', 'REPAY 1 USDC in Aave V3 on Base'], ['supply 100 USDC to Kamino', 'SUPPLY 100 USDC in Kamino Lend on Solana'],
        ['bridge 30 USDC from Base to Arbitrum', 'BRIDGE 30 USDC from Base to Arbitrum slippage 100 bps'], [`send 5 USDC on Base to ${BIA}`, `TRANSFER 5 USDC on Base to ${BIA}`]] as const) { const workflow = buildWorkflow([command]); expect(planLines(workflow, contextFor(workflow)), command).toEqual([line]); }
    } finally { resetNetworkCatalogs(); setActiveNetworkScope(null); }
  });
});

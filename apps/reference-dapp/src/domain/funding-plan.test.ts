// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-004: one request paid from several balances. The planner is given the shared snapshot fixture and a scripted quote, and the conversation the calls a provider would send, so nothing here says
 * what a live model understands or what a provider answers today. Everything between them is the real engine: the commands, the editor, the sequence and the strategy the run executes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { parseLocalCommand, type Command } from './commands';
import { finishAgentTurn, proposeFunding, recordProposal, refuseFunding, resolveSourceAsked, sourceAsked, startTurn, unfunded, type AgentTurnResult, type CopilotEnvironment } from './copilot-conversation';
import { CopilotSession, act } from './copilot-session.test-harness';
import { editorReducer } from './editor';
import { fundingSpend, fundSpend, type FundingReader } from './funding-plan';
import { initialWorkflow } from './initial-workflow';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';
import { exactAmount } from './node-declaration';
import type { SavedRecipient } from './saved-recipients';
import { stepAssets, workflowSequence } from './workflow-sequence';
import { planOfWorkflow } from '../automations/workflow-plan';
import { canvasWorkflowOfStrategy, editorWorkflowStrategy } from '../editor/workflow-strategy';
import { workflowCall } from '../server/copilot-agent';
import { lintWorkflow } from '@defi-workflow-engine/reference-linter';
import { dappReviewContext } from '../engine/strategy-engine';
import { decimalOf } from '../engine/workflow-bindings';
import type { PortfolioSnapshot, SnapshotInput, SnapshotRowInput } from './portfolio-snapshot';
import { FIXTURE_SOLANA, FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../test-utils/portfolio-snapshot-fixture';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const context = dappReviewContext(), PEDRO = '0x6666666666666666666666666666666666666666', ARBITRUM_USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831', SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const usdc = (units: string, more: Partial<SnapshotRowInput> = {}) => fixtureRow({ wallet: 0, network: 'base', symbol: 'USDC', address: FIXTURE_USDC, decimals: 6, units, usd: '1', group: 'USDC', ...more } as never);
const arbitrum = (units: string) => usdc(units, { network: 'arbitrum-one', address: ARBITRUM_USDC } as never), solana = (units: string) => usdc(units, { wallet: 1, network: 'solana', address: SOLANA_USDC } as never);
const eth = (units: string, network = 'base') => fixtureRow({ wallet: 0, network, symbol: 'ETH', address: null, decimals: 18, units, usd: '4000', group: 'ETH' } as never);
function world(rows: readonly SnapshotRowInput[], more: Partial<SnapshotInput> = {}) {
  const base = fixtureInput(), at = base.observedAt, on = (wallet: number, network: string) => ({ wallet, network, status: 'COMPLETE' as const, discovery: 'COMPLETE' as const, observedAt: at, code: null });
  return fixtureSnapshot({ wallets: [{ ...base.wallets[0]! }, { namespace: 'solana', address: FIXTURE_SOLANA, verified: true, origin: 'CONNECTED' }], rows, networks: [...['ethereum', 'base', 'arbitrum-one', 'robinhood'].map(network => on(0, network)), on(1, 'solana')], protocols: [], risk: [],
    holds: [0, 1].map(wallet => ({ wallet, code: null, held: [], inTransit: [] })), ...more } as never);
}
const signers = (s: ReturnType<typeof world>) => ({ evm: s.wallets[0]!.address, solana: FIXTURE_SOLANA });
const usdt = (units: string) => usdc(units, { wallet: 1, network: 'solana', symbol: 'USDT', address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', group: 'USDT' } as never);

/** What was quoted, and a provider that keeps 20 of 10,000 and guarantees one percent less, unless `refuse` names the step. */
let quotes: string[] = [];
beforeEach(() => { quotes = []; });
const reader = ({ keep = 9_980n, refuse = /^$/, execution = 'SIMULATION_AND_REVIEW_REQUIRED' as const }: { readonly keep?: bigint; readonly refuse?: RegExp; readonly execution?: 'SIMULATION_AND_REVIEW_REQUIRED' | 'QUOTE_ONLY' } = {}): FundingReader => async workflow => {
  const node = (workflow as SemanticWorkflow).nodes[0]!, { input, output } = stepAssets(node as never), name = `${node.actionType} ${decimalOf(BigInt(input!.amount), input!.decimals)} ${input!.chainId}>${output!.chainId}`; quotes.push(name);
  if (refuse.test(name)) return null;
  const units = output!.decimals === 9 ? BigInt(input!.amount) * 5n : output!.decimals >= input!.decimals ? BigInt(input!.amount) * 10n ** BigInt(output!.decimals - input!.decimals) : BigInt(input!.amount) / 10n ** BigInt(input!.decimals - output!.decimals), expected = units * keep / 10_000n;
  return { workflowHash: '', nodeId: node.nodeId, chain: node.chainId, provider: 'relay', expected: decimalOf(expected, output!.decimals), minimum: decimalOf(expected * 9_900n / 10_000n, output!.decimals), symbol: '', slippageBps: 100, expiresAt: '2030-01-01T00:00:00.000Z',
    ...node.actionType === 'asset.bridge' ? { bridge: { discovery: {} as never, selected: 0, execution } } : {} };
};
const say = (text: string) => parseLocalCommand(text, initialWorkflow(), context, '0x1111111111111111111111111111111111111111');
const fund = (text: string, snapshot: PortfolioSnapshot, read = reader()) => fundSpend(say(text), context, snapshot, signers(snapshot), read);
const planOf = async (text: string, snapshot: PortfolioSnapshot, read = reader()) => { const outcome = await fund(text, snapshot, read); if (outcome?.kind !== 'PLAN') throw new Error(JSON.stringify(outcome, (_key, value) => typeof value === 'bigint' ? value.toString() : value)); return outcome.plan; };
const amounts = (steps: readonly unknown[]) => steps.map(step => (step as { readonly input: { readonly amount: string } }).input.amount);
const send = `send 500 USDC on Base to ${PEDRO}`, onSolana = 'send 500 USDC to 7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5 on Solana';

describe('what a payment is made of', () => {
  it('a balance that covers it, with FloFi\'s fee on top, needs no plan and no quote', async () => {
    expect(await fund(send, world([usdc('504000000'), solana('900000000')]))).toEqual({ kind: 'ENOUGH' }); expect(quotes).toEqual([]);
    expect(await fund(send, world([usdc('503999999'), solana('900000000')]))).toMatchObject({ kind: 'PLAN' });
  });
  it('300 on Base and 250 on Solana pay 500 on Base: what is missing is bridged by its guaranteed minimum, and the payment stays exact', async () => {
    const plan = await planOf(send, world([usdc('300000000'), solana('250000000')])), [leg] = plan.legs;
    expect(plan.steps.map(step => step.type)).toEqual(['ADD_UNIVERSAL_BRIDGE', 'ADD_RH_TRANSFER']); expect(plan.steps[1]).toMatchObject({ input: { amount: '500', recipient: PEDRO, network: 'Base' } });
    expect(plan.direct).toMatchObject({ units: 300_000_000n, network: 'Base' }); expect(plan.legs).toHaveLength(1); expect(300_000_000n + leg!.minimum).toBeGreaterThanOrEqual(504_000_000n); expect(leg!.from.units).toBeLessThanOrEqual(250_000_000n);
    // Not a cent more than the quote asks for: one unit of the smallest it writes less would not cover it.
    expect((leg!.from.units - 10_000n) * 9_980n / 10_000n * 9_900n / 10_000n).toBeLessThan(207_000_000n); expect(plan.cost).toMatchObject({ units: 420_000n, symbol: 'USDC' });
    expect(plan.withoutGas).toEqual([{ network: 'Solana', symbol: 'SOL' }, { network: 'Base', symbol: 'ETH' }]);
  });
  it('several balances, and a swap with a bridge, when one alone is too small; the fewest and the largest first', async () => {
    const plan = await planOf(send, world([usdc('200000000'), arbitrum('150000000'), solana('200000000')]));
    expect(plan.steps.map(step => step.type)).toEqual(['ADD_UNIVERSAL_BRIDGE', 'ADD_ROUTER_BRIDGE', 'ADD_RH_TRANSFER']); expect(amounts(plan.steps)[0]).toBe('200'); expect(200_000_000n + plan.legs.reduce((sum, leg) => sum + leg.minimum, 0n)).toBeGreaterThanOrEqual(504_000_000n);
    const mixed = await planOf(onSolana, world([solana('300000000'), usdt('120000000'), usdc('100000000')])); expect(mixed.steps.map(step => step.type)).toEqual(['ADD_SOLANA_SWAP', 'ADD_UNIVERSAL_BRIDGE', 'ADD_RH_TRANSFER']); expect(mixed.steps[0]).toMatchObject({ input: { from: 'USDT', to: 'USDC' } });
  });
  it('one balance that does it alone is taken before several, by what its route costs', async () => {
    const both = world([solana('300000000'), usdt('250000000'), usdc('250000000')]), dear: FundingReader = async (workflow, ...rest) => (await reader({ keep: (workflow as SemanticWorkflow).nodes[0]!.actionType === 'asset.bridge' ? 9_990n : 9_800n })(workflow, ...rest));
    expect((await planOf(onSolana, both, dear)).steps.map(step => step.type)).toEqual(['ADD_UNIVERSAL_BRIDGE', 'ADD_RH_TRANSFER']); expect((await planOf(onSolana, both)).steps.map(step => step.type)).toEqual(['ADD_SOLANA_SWAP', 'ADD_RH_TRANSFER']);
  });
  it('a deposit is completed the same way', async () => {
    const plan = await planOf('supply 400 USDC to Aave on Base', world([usdc('300000000'), arbitrum('250000000')])); expect(plan.steps.map(step => step.type)).toEqual(['ADD_ROUTER_BRIDGE', 'ADD_SUPPLY']); expect(plan.legs[0]!.minimum).toBeGreaterThanOrEqual(100_000_000n); expect(plan.legs[0]!.from.units).toBeLessThan(103_000_000n);
  });
});
describe('a purchase, which is a budget', () => {
  it('each balance goes straight to what is wanted, and together they spend exactly what was asked', async () => {
    const plan = await planOf('swap 400 USDC to SOL on Solana', world([usdc('300000000'), solana('250000000')])); expect(plan.steps.map(step => step.type)).toEqual(['ADD_SOLANA_SWAP', 'ADD_UNIVERSAL_BRIDGE']); expect(amounts(plan.steps)).toEqual(['250', '150']);
    expect(plan).toMatchObject({ gathered: false, direct: null, cost: null }); expect(plan.steps[1]).toMatchObject({ input: { source: 'base', destination: 'solana', inputAsset: 'USDC', outputAsset: 'SOL' } });
  });
  it('keeps the slippage that was asked for, and is not made of a route the person pinned', async () => {
    const own = 'swap 400 USDC to SOL on Solana slippage 30 bps'; expect((await planOf(own, world([usdc('300000000'), solana('250000000')]))).steps.map(step => (step as unknown as { input: { slippage: string } }).input.slippage)).toEqual(['30', '30']);
    expect(fundingSpend(say('bridge 400 USDC from Solana to Base receive USDC via relay slippage 100 bps'), context)).toBeNull(); expect(fundingSpend(say(`bridge 400 USDC from Solana to Base receive USDC to ${PEDRO} via best slippage 100 bps`), context)).toBeNull();
  });
});
describe('what is never used, and what is never promised', () => {
  it('money that is reserved, in transit, not read or not settled', async () => {
    const held = (wallet: number, asset: string, units: string, sent = '0') => ({ holds: [0, 1].map(at => ({ wallet: at, code: null, held: at === wallet ? [{ asset, units, sent, operations: 1 }] : [], inTransit: [] })) }), rows = [usdc('300000000'), solana('250000000')];
    expect(await fund(send, world(rows, held(1, `solana:${SOLANA_USDC}`, '100000000')))).toMatchObject({ kind: 'SHORT' });
    // Reserved on Base it is no part of the 300: more has to come, and it does not.
    expect(await fund(send, world(rows, held(0, `base:${FIXTURE_USDC}`, '60000000')))).toMatchObject({ kind: 'SHORT' }); expect(await fund(send, world(rows, held(0, `base:${FIXTURE_USDC}`, '60000000', '60000000')))).toEqual({ kind: 'UNKNOWN' });
    const all = world(rows), unread = { ...all, coverage: { ...all.coverage, networks: all.coverage.networks.map(item => item.network === 'base' ? { ...item, status: 'PARTIAL' as const } : item) } }; expect(await fund(send, unread)).toEqual({ kind: 'UNKNOWN' }); expect(quotes).toEqual([]);
  });
  it('a wallet that cannot sign here, and a token of another kind or with the same name', async () => {
    const snapshot = world([usdc('300000000'), solana('250000000')]); expect(await fundSpend(say(send), context, snapshot, { evm: snapshot.wallets[0]!.address, solana: null }, reader())).toMatchObject({ kind: 'SHORT' });
    expect(await fund(send, world([usdc('300000000'), eth('9000000000000000000')]))).toMatchObject({ kind: 'SHORT' });
    expect(await fund(send, world([usdc('300000000'), usdc('900000000', { address: '0x9999999999999999999999999999999999999999', catalog: false } as never)]))).toMatchObject({ kind: 'SHORT' });
  });
  it('a route nobody quotes, one that FloFi cannot run, and one that costs more than the balance has', async () => {
    const snapshot = world([usdc('300000000'), solana('250000000')]), none = { kind: 'NO_ROUTE', from: [{ units: 300_000_000n, network: 'Base' }, { units: 250_000_000n, network: 'Solana' }] };
    expect(await fund(send, snapshot, reader({ refuse: /bridge/ }))).toMatchObject(none); expect(await fund(send, snapshot, reader({ execution: 'QUOTE_ONLY' }))).toMatchObject(none); expect(await fund(send, snapshot, reader({ keep: 8_000n }))).toMatchObject(none);
    // The next balance is tried when one has no route.
    expect((await planOf(send, world([usdc('300000000'), solana('250000000'), arbitrum('240000000')]), reader({ refuse: /solana:/ }))).legs.map(leg => leg.from.network)).toEqual(['Arbitrum One']);
  });
});

describe('the workflow it becomes', () => {
  it('no step of it takes the smaller of its amount and a delivery, and the run gets the same plan', async () => {
    const plan = await planOf(onSolana, world([solana('300000000'), usdt('120000000'), usdc('100000000')])), command = { type: 'ADD_SEQUENCE' as const, steps: plan.steps, source: 'CHAT' as const, baseRevision: 0, exactLast: true as const };
    const made = editorReducer({ workflow: initialWorkflow(), error: null }, command, context); expect(made.error).toBeNull(); expect(made.workflow.nodes.map(exactAmount)).toEqual([false, false, true]);
    const steps = workflowSequence(made.workflow, item => lintWorkflow(item, context))!.steps; expect(steps.map(step => step.fundedBy)).toEqual([null, null, null]); expect(steps[2]!.projection.nodes[0]!.lockedParameters).toEqual([]);
    const strategy = editorWorkflowStrategy(made.workflow); expect(strategy).toMatchObject({ ok: true, funding: true, stepCount: 3 }); if (!strategy.ok) return; expect(strategy.composition.bindings).toEqual([]);
    // Without the lock the same steps would pay what the last bridge brings.
    const { exactLast: _exact, ...plain } = command; void _exact; const loose = editorReducer({ workflow: initialWorkflow(), error: null }, plain, context).workflow; expect(workflowSequence(loose, item => lintWorkflow(item, context))!.steps[2]!.fundedBy).toBe(1); expect(editorWorkflowStrategy(loose)).not.toHaveProperty('funding');
  });
  it('an edit of the payment keeps it exact, and a payment left alone is an ordinary one', async () => {
    const plan = await planOf(send, world([usdc('300000000'), solana('250000000')])), made = editorReducer({ workflow: initialWorkflow(), error: null }, { type: 'ADD_SEQUENCE', steps: plan.steps, source: 'CHAT', baseRevision: 0, exactLast: true }, context), [bridge, pay] = made.workflow.nodes;
    const edited = editorReducer(made, { type: 'SET_RH_TRANSFER', nodeId: pay!.nodeId, input: { network: 'Base', asset: 'USDC', amount: '450', recipient: PEDRO }, source: 'CHAT', baseRevision: made.workflow.revision }, context);
    expect(edited.error).toBeNull(); expect(exactAmount(edited.workflow.nodes[1])).toBe(true); expect(edited.workflow.nodes[1]!.lockedParameters).toMatchObject([{ name: 'amount', value: { amount: '450000000' } }]);
    const alone = editorReducer(edited, { type: 'REMOVE', nodeId: bridge!.nodeId, source: 'CHAT', baseRevision: edited.workflow.revision }, context); expect(alone.error).toBeNull(); expect(alone.workflow.nodes).toHaveLength(1); expect(alone.workflow.nodes[0]!.lockedParameters).toEqual([]);
  });
});

/** What the web chat does with a message: the model's call, the balance it is paid from, and the plan when no single one covers it. */
class Chat {
  readonly s = new CopilotSession(); reads = 0; constructor(readonly snapshot: PortfolioSnapshot, readonly read = reader()) { this.s.walletChainId = 'eip155:8453';
    this.s.recipients = [{ id: 'p', label: 'Pedro', address: PEDRO, ecosystem: 'EVM', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' } satisfies SavedRecipient]; }
  env(): CopilotEnvironment { return { ...this.s.env(), agent: true, surface: 'WEB', now: Date.parse('2026-12-24T00:00:00.000Z'), sourceReads: true, balanceAnswer: false, interfaceLanguage: undefined as never }; }
  say(text: string, action: Record<string, unknown>) { return this.call(text, 'propose_workflow_steps', { language: 'PT', actions: [action] }); }
  /** The page took the last proposal, as it does by itself, and the person goes on. */
  took(reply: { readonly command?: Command | undefined }) { this.s.state = recordProposal(this.s.state, this.env(), reply.command!); this.s.pending = { command: reply.command! } as never; this.s.apply(); return this; }
  after() { return this.s.workflow.nodes.map(node => { const input = node.inputs.find(item => item.name === 'amount' || item.name === 'amount-in'); return `${node.actionType} ${(input!.value as { amount: string }).amount}`; }); }
  call(text: string, tool: string, args: Record<string, unknown>) {
    const call = workflowCall(tool, JSON.stringify(args), null); if (!call?.ok || call.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(call));
    const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'REMOTE') throw new Error(`read without the model: ${start.reply.text}`); const { intent, typed } = call.terminal;
    return this.settle(finishAgentTurn(start.turn, { ok: true, text: '', intent, lifecycle: null, ...typed ? { typed } : {} }, this.env()));
  }
  pick(text: string) { const start = startTurn(this.s.state, text, this.env()); if (start.kind !== 'LOCAL') throw new Error(`left to the model: ${text}`); return this.settle(start); }
  async settle(given: AgentTurnResult) {
    const who = signers(this.snapshot); let out = given; this.s.state = out.next;
    if (out.reply.kind === 'CLARIFICATION' && sourceAsked(out.next, this.env())) out = resolveSourceAsked(out.next, this.env(), { ok: true, report: { snapshot: this.snapshot, omittedWallets: 0, bitcoin: 'NONE' } }, who, { funding: true }) ?? out;
    if (out.reply.kind === 'PROPOSAL') { const done = await fundSpend(out.reply.command!, context, this.snapshot, who, this.read); out = done?.kind === 'PLAN' ? proposeFunding(out, this.env(), done.plan) ?? out : done?.kind === 'NO_ROUTE' ? refuseFunding(out, this.env(), done.from) : done?.kind === 'SHORT' ? unfunded(out, done.from) : done?.kind === 'UNKNOWN' ? unfunded(out, null) : out; }
    this.s.state = out.next; return out.reply;
  }
}
const pay = (more: Record<string, unknown>) => ({ ...act.transfer({ network: null, asset: null, amount: null } as never), recipientRef: 'NAMED', recipientName: 'Pedro', ...more }), buy = (more: Record<string, unknown>) => ({ ...act.swap({ network: null, inputAsset: null, outputAsset: null, amount: null } as never), ...more });
it('opens as one workflow from its approval too, and an automation does not repeat it', async () => {
  const plan = await planOf(send, world([usdc('300000000'), solana('250000000')])), made = editorReducer({ workflow: initialWorkflow(), error: null }, { type: 'ADD_SEQUENCE', steps: plan.steps, source: 'CHAT', baseRevision: 0, exactLast: true }, context), whole = editorWorkflowStrategy(made.workflow); if (!whole.ok) throw new Error(whole.code);
  const shown = canvasWorkflowOfStrategy(whole.strategy, { exactLast: whole.funding === true }); expect(shown).toMatchObject({ ok: true, workflowHash: whole.workflowHash }); expect(shown.ok && exactAmount(shown.workflow.nodes.at(-1))).toBe(true);
  expect(canvasWorkflowOfStrategy(whole.strategy)).toMatchObject({ ok: false, code: 'CANVAS_PARITY_FAILED' }); expect(await planOfWorkflow(made.workflow)).toEqual({ ok: false, code: 'EDITOR_WORKFLOW_FUNDING_PLAN', step: null });
});
describe('in the chat', () => {
  it('"Envie 500 USDC ao Pedro": the plan, with where it comes from, what the routes keep and how many times the wallet is asked', async () => {
    const chat = new Chat(world([usdc('300000000'), solana('250000000')])), reply = await chat.say('Envie 500 USDC ao Pedro', pay({ asset: 'USDC', amount: '500' }));
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', exactLast: true, steps: [{ type: 'ADD_UNIVERSAL_BRIDGE' }, { type: 'ADD_RH_TRANSFER', input: { amount: '500', recipient: PEDRO } }] } });
    expect(reply.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^Sai de: 300 USDC · Base \+ 20\d(?:,\d+)? USDC · Solana$/), expect.stringMatching(/^Custo das rotas: ≈ 0,4\d USDC$/), 'Taxas de rede: na simulação', 'Assinaturas: pelo menos 2', 'Falta para a taxa de rede: SOL · Solana, ETH · Base']));
    // No model is told an amount that says what a wallet holds.
    const bridged = (reply.command as unknown as { steps: { input: { amount: string } }[] }).steps[0]!.input.amount; expect(chat.s.state.derived).toContain(bridged); expect(JSON.stringify(chat.s.state.transcript)).not.toMatch(/300 USDC/);
  });
  it('dollars, with no token said: which balance the others join is theirs to press, and then the same plan', async () => {
    const chat = new Chat(world([usdc('300000000'), arbitrum('250000000')])), asked = await chat.say('Envie 500 dólares ao Pedro', pay({ share: { kind: 'USD', value: '500' } }));
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', text: 'Em qual saldo juntar os outros?', options: ['USDC · Base', 'USDC · Arbitrum One'] });
    const reply = await chat.pick('USDC · Base'); expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { exactLast: true, steps: [{ type: 'ADD_ROUTER_BRIDGE' }, { type: 'ADD_RH_TRANSFER', input: { network: 'Base', amount: '500' } }] } }); expect(reply.notes).toContain('US$ 500 ≈ 500 USDC');
  });
  it('"Compre 200 dólares de SOL com USDC": both balances buy it, and what arrives is said with its minimum', async () => {
    const chat = new Chat(world([usdc('150000000'), solana('120000000')])), reply = await chat.say('Compre 200 dólares de SOL com USDC', buy({ inputAsset: 'USDC', outputAsset: 'SOL', share: { kind: 'USD', value: '200' } }));
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', steps: [{ type: 'ADD_SOLANA_SWAP', input: { amount: '120' } }, { type: 'ADD_UNIVERSAL_BRIDGE', input: { amount: '80' } }] } }); expect(reply.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^Você recebe: ≈ [\d,]+ SOL · Solana \(mínimo [\d,]+\)$/)]));
  });
  it('everything said and too little there is completed too; enough stays one step', async () => {
    const full = pay({ network: 'BASE', asset: 'USDC', amount: '500' }); expect(await new Chat(world([usdc('300000000'), solana('250000000')])).say('Envie 500 USDC na Base ao Pedro', full)).toMatchObject({ command: { type: 'ADD_SEQUENCE', exactLast: true } });
    expect(await new Chat(world([usdc('900000000'), solana('250000000')])).say('Envie 500 USDC na Base ao Pedro', full)).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER' } });
    // Nothing of it on Base yet: all of it is brought.
    expect(await new Chat(world([solana('900000000')])).say('Envie 500 dólares em USDC na Base ao Pedro', pay({ network: 'BASE', asset: 'USDC', share: { kind: 'USD', value: '500' } }))).toMatchObject({ command: { type: 'ADD_SEQUENCE', steps: [{ type: 'ADD_UNIVERSAL_BRIDGE' }, { input: { amount: '500' } }] } });
  });
  it('enough together and no route: it is said, with the balances, and nothing is proposed', async () => {
    const chat = new Chat(world([usdc('300000000'), solana('250000000')]), reader({ refuse: /bridge/ })), reply = await chat.say('Envie 500 USDC ao Pedro', pay({ asset: 'USDC', amount: '500' }));
    expect(reply).toMatchObject({ kind: 'ANSWER', text: 'Nenhuma rota cobre esse valor agora.', notes: ['300 USDC · Base', '250 USDC · Solana'] }); expect(reply.command).toBeUndefined();
  });
  it('what is said next is about the payment and not about the step that completes it, and "cancel that" takes both', async () => {
    const paid = async () => { const chat = new Chat(world([usdc('300000000'), solana('250000000')])); return chat.took(await chat.say('Envie 500 USDC ao Pedro', pay({ asset: 'USDC', amount: '500' }))); }, none = { step: null, ordinal: null };
    const less = await paid(), leg = less.after()[0]!; expect(leg).toMatch(/^asset\.bridge 20\d+$/);
    less.took(await less.call('faz 400', 'change_workflow_step', { language: 'PT', mode: 'EDIT', target: none, changes: { amount: '400' } })); expect(less.after()).toEqual([leg, 'asset.transfer 400000000']); expect(exactAmount(less.s.workflow.nodes[1])).toBe(true);
    const gone = await paid(); expect(await gone.call('cancela isso', 'remove_workflow_step', { language: 'PT', target: none, scope: null, all: false })).toMatchObject({ kind: 'PROPOSAL', command: { type: 'REMOVE_MANY', nodeIds: gone.s.workflow.nodes.map(node => node.nodeId) } });
    const first = await paid(); expect(await first.call('tira o primeiro passo', 'remove_workflow_step', { language: 'PT', target: { step: null, ordinal: 'FIRST' }, scope: null, all: false })).toMatchObject({ command: { type: 'REMOVE', nodeId: first.s.workflow.nodes[0]!.nodeId } });
    // Two purchases that share one amount: which of them is asked.
    const both = new Chat(world([usdc('150000000'), solana('120000000')])); both.took(await both.say('Compre 200 dólares de SOL com USDC', buy({ inputAsset: 'USDC', outputAsset: 'SOL', share: { kind: 'USD', value: '200' } })));
    expect(await both.call('faz 100', 'change_workflow_step', { language: 'PT', mode: 'EDIT', target: none, changes: { amount: '100' } })).toMatchObject({ kind: 'CLARIFICATION', options: [expect.stringContaining('120'), expect.stringContaining('80')] });
  });
  it('a plan whose last balance is a swap puts it first, and a bridge does not count what is already where it ends', async () => {
    const chat = new Chat(world([usdc('400000000'), arbitrum('100000000')])), reply = await chat.say('Troque 450 USDC por ETH na Arbitrum', buy({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'ETH', amount: '450' }));
    expect(reply).toMatchObject({ command: { type: 'ADD_SEQUENCE', exactLast: true, steps: [{ type: expect.stringMatching(/SWAP|CRYPTO_ACTION/) }, { type: 'ADD_UNIVERSAL_BRIDGE' }] } });
    const move = { ...act.bridge({ sourceNetwork: null, destinationNetwork: 'BASE', asset: 'USDC', amount: '500' } as never) }, short = await new Chat(world([usdc('250000000'), arbitrum('300000000')])).say('Leve 500 USDC para a Base', move);
    expect(short).toMatchObject({ kind: 'CLARIFICATION', notes: ['Disponível: 300 USDC · Arbitrum One'] }); expect(short.command).toBeUndefined();
    expect(await new Chat(world([solana('250000000'), arbitrum('300000000')])).say('Leve 500 USDC para a Base', move)).toMatchObject({ command: { type: 'ADD_SEQUENCE', steps: [{}, {}] } });
  });
  it('a deposit on Solana, which no run can hold, is no plan', async () => {
    const snapshot = world([solana('300000000'), usdc('250000000')]); for (const sentence of ['supply 500 USDC to Kamino Lend on Solana', 'supply 500 USDC to Jupiter Lend on Solana']) { let command: Command | null = null; try { command = say(sentence); } catch { /* its market is asked for */ } if (command) expect(fundingSpend(command, context), sentence).toBeNull(); }
    expect(await new Chat(snapshot).say('Envie 900 USDC na Base ao Pedro', pay({ network: 'BASE', asset: 'USDC', amount: '900' }))).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER' }, notes: expect.arrayContaining(['Disponível: 250 USDC · Base + 300 USDC · Solana']) });
  });
});

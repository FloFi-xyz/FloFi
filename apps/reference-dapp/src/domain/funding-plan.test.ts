// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UFA-004: one request paid from several balances. The planner is given the shared snapshot fixture and a scripted quote, and the conversation the calls a provider would send, so nothing here says
 * what a live model understands or what a provider answers today. Everything between them is the real engine: the commands, the editor, the sequence and the strategy the run executes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { authorizationTerms } from './authorization-terms';
import { bestRoute, routeProfiles, untilAbort, type RouteMetrics } from './intelligence/route-policy';
import { parseLocalCommand, type Command } from './commands';
import { finishAgentTurn, limitAsked, refuseAccount, refuseShort, proposeFunding, proposeWithin, recordProposal, refuseFunding, refuseLimit, refuseUnpaid, resolveSourceAsked, withStepFee, sourceAsked, startTurn, unfunded, type AgentTurnResult, type CopilotEnvironment } from './copilot-conversation';
import { CopilotSession, act } from './copilot-session.test-harness';
import { editorReducer } from './editor';
import { platformFeeAmount } from '../platform-fee/policy';
import { insideAccount } from './kamino-account';
import { bridgeSource, bridgeBalance, fundingSpend, fundSpend, spendWithin, stepFeeIn, type FeeContext, type FundingReader } from './funding-plan';
import { initialWorkflow } from './initial-workflow';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';
import { exactAmount } from './node-declaration';
import type { SavedRecipient } from './saved-recipients';
import { stepAssets, workflowSequence } from './workflow-sequence';
import { solanaSupplyExecution, yieldRequestWithAmounts } from './yield-execution';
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
const fund = (text: string, snapshot: PortfolioSnapshot, read = reader(), fees?: FeeContext) => fundSpend(say(text), context, snapshot, signers(snapshot), read, fees);
const planOf = async (text: string, snapshot: PortfolioSnapshot, read = reader(), fees?: FeeContext) => { const outcome = await fund(text, snapshot, read, fees); if (outcome?.kind !== 'PLAN') throw new Error(JSON.stringify(outcome, (_key, value) => typeof value === 'bigint' ? value.toString() : value)); return outcome.plan; };
const amounts = (steps: readonly unknown[]) => steps.map(step => (step as { readonly input: { readonly amount: string } }).input.amount);
const send = `send 500 USDC on Base to ${PEDRO}`, onSolana = 'send 500 USDC to 7YttLkHDoNj9wyDur5pM1ejNaAvT9X4eqaYcHQqtj2G5 on Solana';

it('KAN-156: available ETH belongs only to the signing wallet on the bridge source', async () => {
  const request = 'bridge 0.005 ETH from Base to Solana receive SOL via best slippage 100 bps';
  const other = eth('783897000000000', 'arbitrum-one'), snapshot = world([eth('1500000000000000'), other]);
  const node = bridgeSource(say(request.replace('best', 'relay')), context)!;
  const balance = (s: PortfolioSnapshot) => bridgeBalance(node, s, signers(s));
  expect(balance(snapshot)).toMatchObject({ enough: false, available: { network: 'Base', units: 1_000_000_000_000_000n } });
  expect(await fund(request, snapshot)).toEqual({ kind: 'SHORT', from: [balance(snapshot)!.available] });
  expect(balance(world([eth('5500000000000000'), other]))?.enough).toBe(true);
  expect(balance(world([other]))).toBeNull();
  expect(await fund(request, world([other]))).toEqual({ kind: 'UNKNOWN' });
  expect(bridgeBalance(node, snapshot, { evm: PEDRO, solana: FIXTURE_SOLANA })).toBeNull();
  expect(bridgeBalance(node, null, signers(snapshot))).toBeNull();
});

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
    // Neither wallet has the coin, and what this deployment offers instead was not read: said, and never taken as paid.
    expect(plan.ways).toMatchObject([{ kind: 'UNKNOWN', empty: true, network: 'Solana', coin: 'SOL' }, { kind: 'UNKNOWN', empty: true, network: 'Base', coin: 'ETH' }]);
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
  readonly s = new CopilotSession(); reads = 0; constructor(readonly snapshot: PortfolioSnapshot, readonly read = reader(), readonly fees: FeeContext = { facts: null, prices: {} }) { this.s.walletChainId = 'eip155:8453';
    this.s.recipients = [{ id: 'p', label: 'Pedro', address: PEDRO, ecosystem: 'EVM', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' } satisfies SavedRecipient]; }
  env(): CopilotEnvironment { return { ...this.s.env(), agent: true, surface: 'WEB', now: Date.parse('2026-12-24T00:00:00.000Z'), sourceReads: true, balanceAnswer: false, interfaceLanguage: undefined as never }; }
  say(text: string, action: Record<string, unknown>, more: Record<string, unknown> = {}) { return this.call(text, 'propose_workflow_steps', { language: 'PT', actions: [action], ...more }); }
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
    if (out.reply.kind === 'PROPOSAL') { const command = out.reply.command!, limited = out.reply.feesIncluded === true, done = await (limited ? spendWithin : fundSpend)(command, context, this.snapshot, who, this.read, this.fees, out.reply.routeProfile);
      out = done && !('kind' in done) ? proposeWithin(out, this.env(), done) ?? out : done?.kind === 'PLAN' ? proposeFunding(out, this.env(), done.plan) ?? out : done?.kind === 'NO_ROUTE' ? refuseFunding(out, this.env(), done.from) : done?.kind === 'NO_GAS' ? refuseUnpaid(out, this.env(), done) : done?.kind === 'ACCOUNT' ? refuseAccount(out, this.env(), done, account => insideAccount(this.snapshot, account)) : done?.kind === 'NO_FIT' ? refuseLimit(out, this.env())
        : done?.kind === 'SHORT' ? limited ? refuseShort(out, this.env(), done.from) : unfunded(out, done.from) : done?.kind === 'UNKNOWN' ? unfunded(out, null) : done?.kind === 'ENOUGH' ? withStepFee(out, stepFeeIn(command, context, this.snapshot, who, this.fees)) : out;
      if (out.reply.feesIncluded) out = limitAsked(out, this.env()); }
    this.s.state = out.next; return out.reply;
  }
}
/** The terms of a proposed plan, as the page builds them: the workflow with the plan on it, and the figures the reply carries for it. */
function termsOf({ command, shown, limit }: AgentTurnResult['reply']) { const { workflow, error } = editorReducer({ workflow: initialWorkflow(), error: null }, command!, context); expect(error).toBeNull(); return authorizationTerms(workflow, signers(world([])), shown, limit)!; }
const pay = (more: Record<string, unknown>) => ({ ...act.transfer({ network: null, asset: null, amount: null } as never), recipientRef: 'NAMED', recipientName: 'Pedro', ...more }), buy = (more: Record<string, unknown>) => ({ ...act.swap({ network: null, inputAsset: null, outputAsset: null, amount: null } as never), ...more });
it('opens as one workflow from its approval too, and an automation does not repeat it', async () => {
  const plan = await planOf(send, world([usdc('300000000'), solana('250000000')])), made = editorReducer({ workflow: initialWorkflow(), error: null }, { type: 'ADD_SEQUENCE', steps: plan.steps, source: 'CHAT', baseRevision: 0, exactLast: true }, context), whole = editorWorkflowStrategy(made.workflow); if (!whole.ok) throw new Error(whole.code);
  const shown = canvasWorkflowOfStrategy(whole.strategy, { exactLast: whole.funding === true }); expect(shown).toMatchObject({ ok: true, workflowHash: whole.workflowHash }); expect(shown.ok && exactAmount(shown.workflow.nodes.at(-1))).toBe(true);
  expect(canvasWorkflowOfStrategy(whole.strategy)).toMatchObject({ ok: false, code: 'CANVAS_PARITY_FAILED' }); expect(await planOfWorkflow(made.workflow)).toEqual({ ok: false, code: 'EDITOR_WORKFLOW_FUNDING_PLAN', step: null });
});
describe('BUILD-FLOFI-PRODUCT-RELIABILITY-004 (P03): a Kamino deposit that several balances pay for', () => {
  const FULL = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', EMPTY = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', deposit = { ...act.lending('SUPPLY', { network: 'SOLANA', asset: 'USDC', amount: '500', protocol: 'KAMINO_LEND' }) };
  const inside = usdc('70000000', { wallet: 1, network: 'solana', address: SOLANA_USDC, kind: 'SUPPLIED', protocol: 'Kamino Lend', positionId: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:kamino-lend:KAMINO_OBLIGATION:${FULL}` } as never);
  const held = (accounts: readonly { id: string; usable: boolean }[], status: 'COMPLETE' | 'PARTIAL' = 'COMPLETE') => { const all = world([solana('300000000'), usdc('250000000'), inside]); return { ...all, coverage: { ...all.coverage, protocols: [{ wallet: 1, network: 'solana', protocol: 'Kamino Lend', status, observedAt: null, kamino: { accounts, complete: status === 'COMPLETE', opens: true } }] } }; };
  const asks = (snapshot: PortfolioSnapshot) => { const chat = new Chat(snapshot); return { chat, reply: chat.say('Deposite 500 USDC na Kamino', deposit as never) }; }, one = { id: FULL, usable: true };
  it('one account: the plan, with nothing to choose', async () => { expect(await asks(held([one])).reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', steps: [{ type: 'ADD_UNIVERSAL_BRIDGE' }, { type: 'ADD_CRYPTO_ACTION' }] } }); });
  it('an empty second one: which of them is asked before any bridge, and the answer is the account the deposit names', async () => {
    const { chat, reply } = asks(held([one, { id: EMPTY, usable: true }])), asked = await reply; expect(asked).toMatchObject({ kind: 'CLARIFICATION', text: 'Qual conta da Kamino Lend recebe o depósito?', options: ['Conta …gAsU · USDC', 'Conta …AWWM · vazia'] }); expect(asked.command).toBeUndefined();
    const chosen = await chat.pick('Conta …AWWM · vazia'); expect(chosen).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', exactLast: true, steps: [{ type: 'ADD_UNIVERSAL_BRIDGE' }, { type: 'ADD_CRYPTO_ACTION', input: { amount: '500', position: EMPTY } }] } });
    // Which accounts they have, and what is in them, is theirs: no model is told.
    expect(JSON.stringify(chat.s.state.transcript)).not.toMatch(/AWWM|gAsU|vazia/);
  });
  it('no account is taken for them: a change of the request is asked about again, and the limit they gave holds after the answer', async () => {
    const two = held([one, { id: EMPTY, usable: true }]), { chat, reply } = asks(two); await reply; const again = await chat.say('faz 400', { ...deposit, amount: '400' } as never);
    expect(again).toMatchObject({ kind: 'CLARIFICATION', text: 'Qual conta da Kamino Lend recebe o depósito?' }); expect(await chat.pick('Conta …gAsU · USDC')).toMatchObject({ kind: 'PROPOSAL', command: { steps: [{ type: 'ADD_UNIVERSAL_BRIDGE' }, { input: { amount: '400', position: FULL } }] } });
  });
  it('a repayment of all of a debt asks the same, and keeps its ceiling', async () => {
    const owing = usdc('480000000', { wallet: 1, network: 'solana', address: SOLANA_USDC, kind: 'DEBT', protocol: 'Kamino Lend', positionId: `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:kamino-lend:KAMINO_OBLIGATION:${FULL}` } as never), base = held([one, { id: EMPTY, usable: true }]), snapshot = { ...base, rows: [...base.rows, ...world([owing]).rows] };
    const whole = `repay all USDC to Kamino Lend market kamino-main-usdc on Solana at most 500`; expect(await fund(whole, snapshot)).toMatchObject({ kind: 'ACCOUNT', why: { kind: 'SEVERAL', accounts: [FULL, EMPTY] } });
    expect(await fund(`${whole} position ${FULL}`, snapshot)).toMatchObject({ kind: 'PLAN' });
  });
  it('one FloFi cannot act on, or a list that may be short: said, and nothing is proposed', async () => {
    expect(await asks(held([{ id: FULL, usable: false }])).reply).toMatchObject({ kind: 'ANSWER', text: 'O FloFi não consegue usar esta conta da Kamino Lend.' });
    const unread = await asks(held([one], 'PARTIAL')).reply; expect(unread).toMatchObject({ kind: 'ANSWER', text: 'O FloFi não conseguiu conferir suas contas da Kamino Lend agora. Tente de novo.' }); expect(unread.command).toBeUndefined();
  });
});
describe('in the chat', () => {
  it('"Envie 500 USDC ao Pedro": the plan, with where it comes from, what the routes keep and how many times the wallet is asked', async () => {
    const chat = new Chat(world([usdc('300000000'), solana('250000000')])), reply = await chat.say('Envie 500 USDC ao Pedro', pay({ asset: 'USDC', amount: '500' }));
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', exactLast: true, steps: [{ type: 'ADD_UNIVERSAL_BRIDGE' }, { type: 'ADD_RH_TRANSFER', input: { amount: '500', recipient: PEDRO } }] } });
    // BUILD-FLOFI-UFA-006: the same figures are what the press agrees to.
    const terms = termsOf(reply); expect(terms.budget).toMatchObject([{ asset: `solana:${SOLANA_USDC}`, symbol: 'USDC', units: expect.stringMatching(/^20\d{7}$/) }, { asset: `base:${FIXTURE_USDC}`, units: expect.stringMatching(/^29\d{7}$/) }]); expect(terms).toMatchObject({ walletAsks: 2, routes: { symbol: 'USDC', units: expect.stringMatching(/^4\d{5}$/) }, cost: null });
    expect(terms.steps).toMatchObject([{ action: 'BRIDGE', network: 'solana', to: 'base', recipient: null, brings: { expected: expect.stringMatching(/^20\d{7}$/), least: expect.stringMatching(/^20\d{7}$/) } }, { action: 'TRANSFER', exact: true, recipient: PEDRO, uses: [0], spends: [{ units: '500000000' }], brings: null }]); expect(terms.fees.map(fee => [fee.way, fee.most])).toEqual([['UNKNOWN', null], ['UNKNOWN', null]]);
    expect(reply.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^Sai de: 300 USDC · Base \+ 20\d(?:,\d+)? USDC · Solana$/), expect.stringMatching(/^Custo das rotas: ≈ 0,4\d USDC$/), 'Taxas de rede: na simulação', 'Assinaturas: pelo menos 2', 'Sem saldo para a taxa de rede: SOL · Solana, ETH · Base. Não conferido se outro token pode pagar.']));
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
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE', steps: [{ type: 'ADD_SOLANA_SWAP', input: { amount: '120' } }, { type: 'ADD_UNIVERSAL_BRIDGE', input: { amount: '80' } }] } }); expect(reply.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^Você recebe: ≈ [\d,]+ SOL · Solana \(mínimo [\d,]+\)$/)])); const { steps } = termsOf(reply); expect(steps.map(step => step.brings)).toMatchObject([1, 2].map(() => ({ asset: 'solana:native', symbol: 'SOL', decimals: 9 }))); for (const { brings } of steps) expect(BigInt(brings!.least!)).toBeLessThan(BigInt(brings!.expected!));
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
  it.each(['kamino-main-usdc', 'jupiter-lend-earn-usdc'])('a deposit on Solana is paid by the balance there and by another network: %s', async id => {
    const snapshot = world([solana('300000000'), usdc('250000000')]), command = say(yieldRequestWithAmounts(solanaSupplyExecution(id), ['500'])!);
    expect(fundingSpend(command, context)).toMatchObject({ goal: 'EARN', symbol: 'USDC', network: { key: 'solana' }, amount: 500_000_000n });
    const outcome = await fundSpend(command, context, snapshot, signers(snapshot), reader()); expect(outcome).toMatchObject({ kind: 'PLAN', plan: { legs: [{ from: { network: 'Base' } }] } });
    if (outcome?.kind !== 'PLAN') throw new Error('No plan');
    // The bridge comes first, and the deposit is still of exactly what was asked, in the market that was named.
    expect(outcome.plan.steps).toHaveLength(2); expect(outcome.plan.steps.at(-1)).toEqual(command);
  });
  it('a repayment of everything is brought up to its ceiling and stays one of everything', async () => {
    const owing = (units: string, more: object = {}) => usdc(units, { wallet: 1, network: 'solana', address: SOLANA_USDC, kind: 'DEBT', protocol: 'Kamino Lend', positionId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:kamino-lend:KAMINO_OBLIGATION:O1', ...more } as never), all = say('repay all USDC to Kamino Lend at most 500');
    const settle = (rows: readonly SnapshotRowInput[], command = all) => { const snapshot = world(rows); return fundSpend(command, context, snapshot, signers(snapshot), reader()); }, outcome = await settle([owing('499000000'), solana('300000000'), usdc('250000000')]); if (outcome?.kind !== 'PLAN') throw new Error('No plan');
    // What the protocol can take now is less than the ceiling: a wallet that has it needs nothing from anywhere.
    expect(await settle([owing('499000000'), solana('499900000'), usdc('250000000')])).toEqual({ kind: 'ENOUGH' }); quotes = [];
    // No money is brought for a repayment that would be refused: more than the debt, no debt, or one FloFi only shows.
    const exact = say('repay 500 USDC to Kamino Lend on Solana'); expect(await settle([owing('100000000'), solana('300000000'), usdc('250000000')], exact)).toMatchObject({ kind: 'UNFIT', owed: { units: 100_000_000n }, partial: false }); for (const rows of [[], [owing('900000000', { readOnly: true })]]) expect(await settle([...rows, solana('300000000'), usdc('250000000')], exact)).toEqual({ kind: 'UNKNOWN' }); expect(quotes).toEqual([]);
    // A position states SOL by its wrapped mint, and the wallet by none.
    const inSol = owing('5000000000', { symbol: 'SOL', address: 'So11111111111111111111111111111111111111112', decimals: 9, usd: '150', group: 'SOL' }); expect(await settle([inSol, sol('2000000000')], say('repay 3 SOL to Kamino Lend on Solana'))).toMatchObject({ kind: 'SHORT' }); expect(await settle([inSol, sol('2000000000')], say('repay 6 SOL to Kamino Lend on Solana'))).toMatchObject({ kind: 'UNFIT', owed: { units: 5_000_000_000n } });
    const { workflow } = editorReducer({ workflow: initialWorkflow(), error: null }, { type: 'ADD_SEQUENCE', steps: outcome.plan.steps, source: 'CHAT', baseRevision: 0, exactLast: true }, context), strategy = editorWorkflowStrategy(workflow);
    expect(strategy).toMatchObject({ ok: true, funding: true, strategy: { steps: [{ action: 'bridge', destinationNetwork: 'solana' }, { action: 'repay', protocol: 'kamino', amount: '500', mode: 'FULL' }] } });
  });
  it('a payment still does not count what another network holds as already there', async () => {
    const snapshot = world([solana('300000000'), usdc('250000000')]);
    expect(await new Chat(snapshot).say('Envie 900 USDC na Base ao Pedro', pay({ network: 'BASE', asset: 'USDC', amount: '900' }))).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER' }, notes: expect.arrayContaining(['Disponível: 250 USDC · Base + 300 USDC · Solana']) });
  });
});


/** One gwei on Ethereum, a hundredth of it elsewhere, and every token-paid way switched on unless a test says otherwise. */
const GAS: NonNullable<FeeContext['facts']> = { gasPrice: { 'eip155:1': '1000000000', 'eip155:8453': '10000000', 'eip155:42161': '10000000', 'eip155:4663': '10000000' }, circle: [], kora: [], gasless: [], bridges: ['eip155:42161>eip155:8453', 'eip155:8453>eip155:42161'] };
const paying = (more: Partial<typeof GAS> = {}): FeeContext => ({ facts: { ...GAS, ...more }, prices: { ETH: '4000', SOL: '150' } }), sol = (units: string) => fixtureRow({ wallet: 1, network: 'solana', symbol: 'SOL', address: null, decimals: 9, units, usd: '150', group: 'SOL' } as never);
const ETHER = '10000000000000000', SOLS = '100000000';
describe('what pays the network fee of each step', () => {
  const kinds = (ways: readonly { readonly kind: string; readonly network: string }[]) => ways.map(way => `${way.kind} ${way.network}`);
  it('the wallet has the coins: they pay, and the whole cost is the routes and the fees, each once', async () => {
    const plan = await planOf(send, world([usdc('300000000'), solana('250000000'), eth(ETHER), sol(SOLS)]), reader(), paying({ kora: ['USDC'], circle: ['eip155:8453'] }));
    expect(kinds(plan.ways)).toEqual(['NATIVE Solana', 'NATIVE Base']); expect(plan.ways.every(way => way.kind === 'NATIVE' && way.sure)).toBe(true);
    const [route, ...network] = plan.fees; expect(route).toMatchObject({ kind: 'ROUTE', certainty: 'QUOTED', inside: true }); expect(network).toMatchObject([{ certainty: 'ESTIMATED', inside: false, paid: { symbol: 'SOL' } }, { certainty: 'ESTIMATED', inside: false, paid: { symbol: 'ETH' } }]);
    // What the route keeps is in what arrives: the payment is exact, and nothing is added to it twice.
    expect(plan.cost!.units - route!.usd!).toBeLessThan(10_000n); expect(plan.steps.at(-1)).toMatchObject({ input: { amount: '500' } });
  });
  it('a balance that cannot pay its own fee is not used, and another one is', async () => {
    const both = [usdc('300000000'), solana('250000000'), arbitrum('250000000'), eth(ETHER)], plan = await planOf(send, world([...both, eth(ETHER, 'arbitrum-one')]), reader(), paying()); expect(plan.legs.map(leg => leg.from.network)).toEqual(['Arbitrum One']); expect(quotes.some(name => name.includes('solana:'))).toBe(false);
    // Neither can: which coin is missing, and nothing is planned or quoted.
    quotes = []; expect(await fund(send, world(both), reader(), paying())).toMatchObject({ kind: 'NO_GAS', blocked: [{ network: 'Solana', symbol: 'SOL' }, { network: 'Arbitrum One', symbol: 'ETH' }] }); expect(quotes).toEqual([]);
    // Dust is no fee.
    expect(await fund(send, world([...both, sol('1000')]), reader(), paying())).toMatchObject({ kind: 'NO_GAS' });
  });
  it('the last step is never left to a coin that another step is to bring', async () => {
    expect(await fund(send, world([usdc('300000000'), solana('250000000'), sol(SOLS)]), reader(), paying())).toMatchObject({ kind: 'NO_GAS', blocked: [{ network: 'Base', symbol: 'ETH' }] }); expect(quotes).toEqual([]);
    // The coin that is sent also pays for sending it, so more than the amount is gathered.
    const plan = await planOf(`send 1 ETH on Base to ${PEDRO}`, world([eth('3000000000000000000', 'arbitrum-one')]), reader(), paying()); expect(plan.legs[0]!.minimum).toBeGreaterThan(1_008_000_000_000_000_000n); expect(plan.ways[1]).toMatchObject({ kind: 'NATIVE', sure: true });
  });
  it('Solana: a swap paid in USDC or USDT, set aside beside what the step spends; a bridge of it is not one Kora carries', async () => {
    const plan = await planOf(onSolana, world([solana('300000000'), usdt('230000000')]), reader(), paying({ kora: ['USDC', 'USDT'] })); expect(plan.ways).toMatchObject([{ kind: 'TOKEN', mechanism: 'PIMLICO_KORA_SPL_FEE', more: 0 }, { kind: 'TOKEN', mechanism: 'PIMLICO_KORA_SPL_FEE' }]);
    // The swap pays its own fee in what it brings, which the payment needs whole, so that comes too.
    const kept = plan.ways.map(way => way.kind === 'TOKEN' ? way.keep! : 0n), own = plan.ways.map((way, at) => way.kind === 'TOKEN' && way.symbol === 'USDC' ? kept[at]! : 0n); expect(300_000_000n + plan.legs[0]!.minimum).toBeGreaterThanOrEqual(504_000_000n + own[0]! + own[1]!);
    expect(await fund(send, world([usdc('300000000'), solana('250000000'), eth(ETHER)]), reader(), paying({ kora: ['USDC', 'USDT'] }))).toMatchObject({ kind: 'NO_GAS', blocked: [{ network: 'Solana' }] });
    // To the cent: enough for the payment and both fees is a plan, and enough for the payment and one of them is not.
    const tight = (units: string) => fund(onSolana, world([solana('300000000'), usdt(units)]), reader({ keep: 10_000n }), paying({ kora: ['USDC', 'USDT'] })), whole = await tight('207500000'); expect(whole?.kind === 'PLAN' && 300_000_000n + whole.plan.legs[0]!.minimum >= 505_000_000n).toBe(true); expect(await tight('206900000')).toMatchObject({ kind: 'NO_ROUTE' });
  });
  it('Base: Circle pays in USDC, only in a plan, only by the bridge a group carries, and only if the wallet can sign it', async () => {
    const rows = [usdc('300000000'), arbitrum('250000000')], circle = paying({ circle: ['eip155:8453', 'eip155:42161'] }), plan = await planOf(send, world(rows), reader(), circle);
    expect(plan.ways).toMatchObject([{ kind: 'TOKEN', symbol: 'USDC', depends: true, more: 1, network: 'Arbitrum One' }, { kind: 'TOKEN', symbol: 'USDC', depends: true, more: 1, network: 'Base' }]); expect(plan.steps[0]!.type).toBe('ADD_ROUTER_BRIDGE');
    expect(300_000_000n + plan.legs[0]!.minimum).toBeGreaterThanOrEqual(504_500_000n);
    const alone = world([usdc('900000000')]); expect(stepFeeIn(say(send), context, alone, signers(alone), circle)).toMatchObject({ kind: 'NONE', reason: 'NEEDS_PLAN' }); expect(stepFeeIn(say(send), context, alone, signers(alone), paying())).toMatchObject({ kind: 'NONE', reason: 'NOT_CONFIGURED' });
  });
  it('a payment of a token on Solana with SOL for the fee and not for the rent is not promised, and nothing is moved for it', async () => {
    const rows = [solana('300000000'), usdc('250000000'), eth(ETHER)]; expect(await fund(onSolana, world([...rows, sol('1000000')]), reader(), paying())).toMatchObject({ kind: 'NO_GAS', blocked: [{ network: 'Solana', symbol: 'SOL' }] }); expect(quotes).toEqual([]);
    // Where a token pays it, what it takes is brought with the rest.
    const plan = await planOf(onSolana, world([...rows, sol('1000000')]), reader(), paying({ kora: ['USDC'] })); expect(plan.ways[1]).toMatchObject({ kind: 'TOKEN', symbol: 'USDC' }); expect(300_000_000n + plan.legs[0]!.minimum).toBeGreaterThanOrEqual(504_500_000n);
  });
  it('a price nobody read is not a missing balance', async () => {
    const rows = world([usdc('300000000'), arbitrum('250000000'), eth(ETHER, 'arbitrum-one')]), late = { 'eip155:42161': '10000000' }; expect((await planOf(send, rows, reader(), paying({ circle: ['eip155:8453'], gasPrice: late }))).ways[1]).toMatchObject({ kind: 'UNKNOWN', empty: true });
    expect(await fund(send, rows, reader(), paying({ gasPrice: late }))).toMatchObject({ kind: 'NO_GAS' });
  });
  it('a route that asks for more of the coin than there is is not taken', async () => {
    const asks = (amount: string): FundingReader => async (...request) => { const quote = await reader()(...request); return quote && { ...quote, bridge: { ...quote.bridge!, discovery: { candidates: [{ fees: [{ label: 'LayerZero messaging fee', amount, symbol: 'ETH', decimals: 18, included: false, chainId: 'eip155:42161' }] }] } as never } }; };
    const rows = world([usdc('300000000'), arbitrum('250000000'), eth(ETHER), eth('1000000000000000', 'arbitrum-one')]); expect(await fund(send, rows, asks('2000000000000000'), paying())).toMatchObject({ kind: 'NO_ROUTE' });
    const taken = await planOf(send, rows, asks('500000000000000'), paying()), cheap = await planOf(send, rows, reader(), paying()); expect(taken.ways[0]!.native! - cheap.ways[0]!.native!).toBe(500_000_000_000_000n);
  });
  it('an unknown fee is never a zero, and a part is never the whole', async () => {
    const plan = await planOf(send, world([usdc('300000000'), arbitrum('250000000'), eth(ETHER), eth(ETHER, 'arbitrum-one')]), reader(), paying({ gasPrice: {} })); expect(plan.fees.slice(1)).toMatchObject([{ certainty: 'UNKNOWN', usd: null }, { certainty: 'UNKNOWN', usd: null }]); expect(plan.ways.every(way => way.kind === 'NATIVE' && way.sure)).toBe(true);
  });
});
describe('a limit with the fees inside', () => {
  const funds = [eth(ETHER), sol(SOLS)], hundred = pay({ network: 'BASE', asset: 'USDC', amount: '100' }), inside = { feesIncluded: true };
  it('a payment is what is left of it, and an amount with no limit stays whole', async () => {
    const out = await spendWithin(say(`send 100 USDC on Base to ${PEDRO}`), context, world([usdc('100000000'), ...funds]), signers(world([])), reader(), paying()); if (!out || 'kind' in out) throw new Error('not worked out');
    expect(out.most).toBeLessThanOrEqual(100_000_000n); expect(out).toMatchObject({ plan: null, command: { input: { amount: expect.stringMatching(/^99\.\d+$/) } } });
    const whole = new Chat(world([usdc('900000000'), ...funds]), reader(), paying()); expect(await whole.say('Envie 100 USDC na Base ao Pedro', pay({ network: 'BASE', asset: 'USDC', amount: '100' }))).toMatchObject({ command: { input: { amount: '100' } } });
  });
  it('from several balances what the routes may keep is inside it too', async () => {
    const out = await spendWithin(say(`send 500 USDC on Base to ${PEDRO}`), context, world([usdc('300000000'), solana('250000000'), ...funds]), signers(world([])), reader(), paying()); if (!out || 'kind' in out || !out.plan) throw new Error('not worked out');
    const [leg] = out.plan.legs, amount = Number((out.command as unknown as { input: { amount: string } }).input.amount); expect(out.most).toBeLessThanOrEqual(500_000_000n); expect(amount * 1.008 + Number(leg!.from.units - leg!.minimum) / 1e6).toBeLessThanOrEqual(500); expect(amount).toBeGreaterThan(480);
  });
  it('where a token pays the fee, what is set aside of it is inside the limit, not the ordinary fee alone', async () => {
    const rows = world([usdc('300000000'), arbitrum('250000000')]), out = await spendWithin(say(send), context, rows, signers(rows), reader(), paying({ circle: ['eip155:8453', 'eip155:42161'] })); if (!out || 'kind' in out || !out.plan) throw new Error('not worked out');
    const [leg] = out.plan.legs, kept = out.plan.ways.reduce((sum, way) => sum + (way.kind === 'TOKEN' ? way.keep! : 0n), 0n); expect(kept).toBe(1_000_000n); expect(out.most).toBeLessThanOrEqual(500_000_000n); expect(out.net * 1_008n / 1_000n + (leg!.from.units - leg!.minimum) + kept).toBeLessThanOrEqual(500_000_000n);
  });
  it('BUILD-FLOFI-HARDENING-002 (P01): a fee paid in the very token of the limit is its own units in it, whatever the price is that day', async () => {
    for (const [usd, millionths] of [['1.0004', 1_000_400n], ['0.9996', 999_600n]] as const) {
      const rows = world([usdc('300000000', { usd } as never), { ...arbitrum('250000000'), usd } as never]), out = await spendWithin(say(send), context, rows, signers(rows), reader(), paying({ circle: ['eip155:8453', 'eip155:42161'] })); if (!out || 'kind' in out || !out.plan) throw new Error('not worked out');
      const [leg] = out.plan.legs, [from, last] = out.plan.ways.map(way => way.kind === 'TOKEN' ? way.keep! : 0n), priced = (from! * 1_000_000n + millionths - 1n) / millionths; expect(last).toBeGreaterThan(0n);
      // The fee of the other network is in another token, and is worth what the price says.
      expect(out.most, usd).toBe(out.net + platformFeeAmount(out.net) + last! + priced + (leg!.from.units - leg!.minimum));
    }
  });
  it('a limit the fees do not fit in proposes nothing, and never the whole amount in its place', async () => {
    const rows = world([usdc('900000000', { network: 'ethereum', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' } as never), eth(ETHER, 'ethereum')]);
    const reply = await new Chat(rows, reader(), paying()).say('Envie no máximo 0,10 USDC na Ethereum ao Pedro, com as taxas', pay({ network: 'ETHEREUM', asset: 'USDC', amount: '0.10' }), inside); expect(reply).toMatchObject({ kind: 'ANSWER', text: 'As taxas estimadas agora não cabem nesse limite.' }); expect(reply.command).toBeUndefined();
  });
  it('what is left of it is told to no model, and a change of that step says its fees are apart', async () => {
    const chat = new Chat(world([usdc('900000000'), ...funds]), reader(), paying()), reply = await chat.say('Envie no máximo 100 USDC na Base ao Pedro, incluindo as taxas', hundred, inside), { amount } = (reply.command as unknown as { input: { amount: string } }).input;
    expect(chat.s.state.derived).toContain(amount); expect(JSON.stringify(chat.s.state.transcript)).not.toContain(amount); expect(reply.recall).toBeTruthy(); expect(reply.recall).not.toContain(amount);
    chat.took(reply); const less = await chat.call('faz 50', 'change_workflow_step', { language: 'PT', mode: 'EDIT', target: { step: null, ordinal: null }, changes: { amount: '50' } }); expect(less.notes).toContain('As taxas são somadas a esse valor. A simulação mostra quanto.');
    // From several balances too: neither the payment nor what is brought to it.
    const both = new Chat(world([usdc('300000000'), solana('250000000'), ...funds]), reader(), paying()), plan = await both.say('Envie no máximo 500 USDC na Base ao Pedro, incluindo as taxas', pay({ network: 'BASE', asset: 'USDC', amount: '500' }), inside), figures = amounts((plan.command as unknown as { steps: unknown[] }).steps);
    expect(figures).toHaveLength(2); for (const figure of figures) { expect(both.s.state.derived).toContain(figure); expect(`${plan.recall} ${JSON.stringify(both.s.state.transcript)}`).not.toContain(figure); }
  });
  it('in the chat it is said beside the amount it was given as; with a cost nobody knows it is asked, and the fees go on top only when the person says so', async () => {
    const chat = new Chat(world([usdc('900000000'), ...funds]), reader(), paying()), reply = await chat.say('Envie no máximo 100 USDC na Base ao Pedro, incluindo as taxas', hundred, inside);
    expect(reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER' } }); expect(reply.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^Com as taxas estimadas: até (99,\d+|100) USDC dos seus 100 USDC$/)])); expect(reply.notes.join()).not.toContain('As taxas são somadas');
    const blind = new Chat(world([usdc('900000000'), ...funds]), reader(), { facts: null, prices: {} }), asked = await blind.say('Envie no máximo 100 USDC na Base ao Pedro, incluindo as taxas', hundred, inside);
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', text: 'O FloFi não conseguiu calcular as taxas, então esse limite não está garantido. Somar as taxas ao valor?', options: ['Somar as taxas'] }); expect(asked.command).toBeUndefined(); expect(blind.s.state.referents).toEqual([]);
    const taken = await blind.pick('Somar as taxas'); expect(taken).toMatchObject({ kind: 'PROPOSAL', command: { input: { amount: '100' } } }); expect(taken).not.toHaveProperty('feesIncluded');
  });
});
describe('BUILD-FLOFI-UFA-006: a limit nobody works out', () => {
  const inside = { feesIncluded: true }, first = pay({ network: 'BASE', asset: 'USDC', amount: '100' }), funds = [usdc('900000000'), eth(ETHER), sol(SOLS)];
  it('of several steps is asked about, and the same steps are proposed once the person takes the fees on top', async () => {
    const chat = new Chat(world(funds), reader(), paying()), asked = await chat.say('Envie 100 USDC ao Pedro e troque 50 USDC por ETH na Base, no máximo isso com as taxas', first, { actions: [first, buy({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '50' })], ...inside });
    expect(asked).toMatchObject({ kind: 'CLARIFICATION', options: ['Somar as taxas'] }); expect(asked.command).toBeUndefined(); const taken = await chat.pick('Somar as taxas'); expect(taken).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_SEQUENCE' } }); expect(taken.notes.join()).not.toContain('As taxas são somadas');
  });
  it('that the balances do not reach is about the balances, and not about the fees', async () => {
    const chat = new Chat(world([usdc('60000000'), eth(ETHER), sol(SOLS)]), reader(), paying()), short = await chat.say('Envie no máximo 100 USDC na Base ao Pedro, incluindo as taxas', first, inside);
    expect(short).toMatchObject({ kind: 'ANSWER', text: 'Saldo insuficiente.', notes: ['60 USDC · Base'] }); expect(short.command).toBeUndefined();
  });
  it('is no longer a question once the person gives another amount', async () => {
    const chat = new Chat(world(funds), reader(), { facts: null, prices: {} }); expect((await chat.say('Envie no máximo 100 USDC na Base ao Pedro, incluindo as taxas', first, inside)).kind).toBe('CLARIFICATION');
    expect(await chat.say('Envie 80 USDC na Base ao Pedro', pay({ network: 'BASE', asset: 'USDC', amount: '80' }))).toMatchObject({ kind: 'PROPOSAL', command: { input: { amount: '80' } } });
  });
});
describe('what the chat says of it', () => {
  it('the cost of the plan, what pays it and the whole of it', async () => {
    const reply = await new Chat(world([usdc('300000000'), solana('250000000'), eth(ETHER), sol(SOLS)]), reader(), paying()).say('Envie 500 USDC ao Pedro', pay({ asset: 'USDC', amount: '500' }));
    expect(reply.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^Taxas de rede: ≈ US\$ 0,\d\d · SOL · Solana, ETH · Base$/), expect.stringMatching(/^Custo total estimado: ≈ US\$ 0,\d\d$/), 'Assinaturas: pelo menos 2']));
    const terms = termsOf(reply); expect(terms.fees).toMatchObject([{ way: 'NATIVE', asset: 'solana:native', symbol: 'SOL' }, { way: 'NATIVE', asset: 'base:native', symbol: 'ETH' }]); expect(terms.fees.every(fee => BigInt(fee.most!) > 0n && BigInt(fee.usd!) > 0n)).toBe(true); expect(BigInt(terms.cost!)).toBeGreaterThan(terms.fees.reduce((sum, fee) => sum + BigInt(fee.usd!), 0n)); expect(reply.costs!.PT).toHaveLength(3); expect(reply.costs!.EN[1]).toMatch(/^Network fees: ≈ /); expect(terms.walletAsks).toBe(2); expect(reply.notes.join()).not.toMatch(/Falta|Pode não/);
  });
  it('nothing pays the fee: a plan is not proposed, and one step is, with what is missing', async () => {
    const rows = [usdc('300000000'), solana('250000000')], chat = new Chat(world(rows), reader(), paying()), none = await chat.say('Envie 500 USDC ao Pedro', pay({ network: 'BASE', asset: 'USDC', amount: '500' }));
    expect(none).toMatchObject({ kind: 'ANSWER', text: 'Não dá para executar: falta saldo para a taxa de rede.', notes: ['Falta para a taxa de rede: ETH · Base', '300 USDC · Base', '250 USDC · Solana'] }); expect(none.command).toBeUndefined();
    // What a wallet lacks is a balance: the history a model reads, now or after a reload, does not have it.
    expect(`${none.recall} ${JSON.stringify(chat.s.state.transcript)}`).not.toMatch(/fee|taxa|ETH/); expect(none.recall).toBeTruthy();
    const one = await new Chat(world(rows), reader(), paying()).say('Envie 100 USDC na Base ao Pedro', pay({ network: 'BASE', asset: 'USDC', amount: '100' })); expect(one).toMatchObject({ kind: 'PROPOSAL', notes: expect.arrayContaining(['Falta para a taxa de rede: ETH · Base']) });
  });
  it('a swap on Solana with no SOL is paid in the token, and one on Robinhood Chain out of the trade', async () => {
    const swap = await new Chat(world([solana('250000000')]), reader(), paying({ kora: ['USDC'] })).say('Troque 100 USDC por SOL na Solana', buy({ network: 'SOLANA', inputAsset: 'USDC', outputAsset: 'SOL', amount: '100' })); expect(swap.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^Taxas de rede: ≈ US\$ 0,\d\d · USDC · Solana$/)])); expect(swap.notes.join()).not.toContain('Falta');
  });
});

describe('UFA-007 • complete routes', () => {
  const cheap: RouteMetrics = { key: 'a', loss: 100n, conservative: 110n, received: 100n, priced: true, seconds: 900, signatures: 3, complexity: 4, reliabilityLoss: 1 };
  const fast = { ...cheap, key: 'b', loss: 101n, conservative: 111n, seconds: 15, signatures: 1, complexity: 1, reliabilityLoss: 0 };
  it('uses proportional economics, explicit priorities and deterministic ties, including beyond safe integers', () => {
    const unit = 10n ** 25n;
    for (const profile of routeProfiles) {
      const expected = profile === 'LOWEST_COST' ? cheap : fast;
      expect(bestRoute([cheap, fast], unit, profile)).toBe(expected);
      expect(bestRoute([fast, cheap], unit, profile)).toBe(expected);
    }
    expect(bestRoute([cheap, { ...fast, received: 99n }], unit, 'MAXIMUM_RECEIVED')).toBe(cheap);
    expect(bestRoute([{ ...cheap, key: 'z' }, cheap], unit)).toBe(cheap);
    expect(bestRoute([{ ...fast, priced: false }, cheap], unit)).toBe(cheap);
    expect(bestRoute([{ ...fast, seconds: null }, cheap], unit, 'FASTEST')).toBe(cheap);
    expect(bestRoute([{ ...fast, reliabilityLoss: null }, cheap], unit, 'RELIABILITY_FIRST')).toBe(cheap);
  });
  const funds = () => world([usdc('300000000'), arbitrum('280000000'), solana('270000000'), eth(ETHER), eth(ETHER, 'arbitrum-one'), sol(SOLS)]);
  it('a split beats either whole quote when liquidity for the whole amount costs more', async () => {
    let active = 0, peak = 0;
    const seen = new Set<string>();
    const quote: FundingReader = async (workflow, ...args) => {
      active++; peak = Math.max(active, peak);
      seen.add(JSON.stringify(workflow));
      await Promise.resolve();
      active--;
      return reader({ keep: BigInt(stepAssets(workflow.nodes[0]! as never).input!.amount) > 160_000_000n ? 9_400n : 9_990n })(workflow, ...args);
    };
    const plan = await planOf(send, funds(), quote, paying());
    expect(plan.legs).toHaveLength(2);
    expect(plan.legs.reduce((n, leg) => n + leg.minimum, 300_000_000n)).toBeGreaterThanOrEqual(504_000_000n);
    expect(plan.steps.at(-1)).toMatchObject({ input: { amount: '500' } });
    expect(peak).toBeLessThanOrEqual(3);
    expect(quotes).toHaveLength(seen.size);
    expect(seen.size).toBeLessThanOrEqual(24);
  });
  it('the agent conveys urgency without choosing a provider, a price, or an allocation', async () => {
    const quote: FundingReader = async (workflow, ...args) => {
      const fast = workflow.nodes[0]!.chainId.startsWith('solana:');
      const value = await reader({ keep: fast ? 9_950n : 9_990n })(workflow, ...args);
      return value && { ...value, bridge: { ...value.bridge!, discovery: { candidates: [{ estimatedDurationSeconds: fast ? 10 : 800, fees: [] }] } as never } };
    };
    const say = (routeProfile: string) => new Chat(funds(), quote, paying()).say('Envie 500 USDC na Base ao Pedro', pay({ network: 'BASE', asset: 'USDC', amount: '500' }), { routeProfile });
    expect(await say('FASTEST')).toMatchObject({ command: { steps: [{ input: { source: 'solana' } }, { input: { amount: '500' } }] } });
    expect((await say('LOWEST_COST')).command).toMatchObject({ steps: [{ type: 'ADD_ROUTER_BRIDGE' }, { input: { amount: '500' } }] });
  });
  it('rejects expired liquidity, and does not wait on a provider ignoring cancellation', async () => {
    const quote: FundingReader = async (...args) => {
      const value = await reader()(...args);
      return value && { ...value, expiresAt: '2020-01-01T00:00:00Z' };
    };
    expect(await fund(send, funds(), quote, paying())).toMatchObject({ kind: 'NO_ROUTE' });
    const abort = new AbortController(), late = untilAbort(abort.signal, new Promise(() => {}));
    abort.abort();
    expect(await late).toBeNull();
  });
});

describe('UFA-007 • Web eligibility', () => {
  const web = { ...paying(), requireCoverage: true };
  it('does not silently sell a different dollar token or replace a named bridge origin', async () => {
    expect(await fund(onSolana, world([solana('300000000'), usdt('500000000'), sol(SOLS)]), reader(), web)).toMatchObject({ kind: 'SHORT' });
    const move = 'bridge 400 USDC from Solana to Base receive USDC via best slippage 100 bps';
    const snapshot = world([solana('100000000'), arbitrum('500000000'), eth(ETHER, 'arbitrum-one'), sol(SOLS)]);
    expect(await fund(move, snapshot, reader(), web)).toMatchObject({ kind: 'SHORT' });
    expect(quotes).toHaveLength(0);
    const plan = await planOf(move, snapshot, reader({ refuse: /solana:/ }), { ...web, flexibleSource: true });
    expect(plan.legs.map(leg => leg.from.network)).toEqual(['Arbitrum One']);
    expect(plan.legs[0]!.from.units).toBe(400_000_000n);
  });
  it('an uncovered plan with unknown fees cannot enter the Web ranking', async () => {
    expect(await fund(send, world([usdc('300000000'), solana('250000000')]), reader(), { ...web, facts: null })).toMatchObject({ kind: 'NO_ROUTE' });
  });
  it('a delayed source cannot erase a complete independent quote', async () => {
    const snapshot = world([usdc('300000000'), arbitrum('280000000'), solana('270000000'), eth(ETHER), eth(ETHER, 'arbitrum-one'), sol(SOLS)]);
    const signal = AbortSignal.timeout(200);
    const read: FundingReader = async (...args) => args[0].nodes[0]!.chainId.startsWith('solana:') ? untilAbort(signal, new Promise<null>(() => {})) : reader()(...args);
    const result = await fundSpend(say(send), context, snapshot, signers(snapshot), read, web, 'FASTEST', { signal, read });
    expect(result).toMatchObject({ kind: 'PLAN', plan: { legs: [{ from: { network: 'Arbitrum One' } }] } });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-EXECUTION-UX-RELIABILITY-001: a bridge whose delivery is verified on the destination while finality is pending (EXEC-02), the
 * settlement sync's stale-answer guard (EXEC-02) and the Assistant's read-only answers to "did it work?" about the current execution (CHAT-01).
 */
import { describe, expect, it } from 'vitest';
import { DELIVERED_LABEL, DESTINATION_OBSERVED_LABEL, DESTINATION_OBSERVED_MESSAGE, projectExecutionLifecycle, universalDeliveryVerified, type ExecutionLifecycle, type ExecutionLifecycleSource } from './execution-lifecycle';
import { reviewFixture } from '../test-utils/review-fixture';
import { initialEditor } from './editor';
import { createRouterNode } from './router-authoring';
import { workflowProgressView } from './workflow-progress';
import { EXECUTION_PHASE_LABEL, phaseCompletesStep, phaseLocksResubmission } from './execution-phase';
import { adoptRunRead, adoptSettlementRead, runSyncDue, settlementSyncDue, type RunRecord, type SettlementRecord } from './settlement-sync';
import { executionQuestion, executionStatusAnswer, lifecycleRequest, type LifecycleView } from './conversation-lifecycle';
import { translate } from '../i18n/translate';
import { bounded, universalSimulationWalletsCurrent } from '../state/universal-router-store';
import { DESTINATION_FINALITY_MESSAGE, REPORTED_DELIVERY_FINALITY_LABEL, REPORTED_DELIVERY_FINALITY_MESSAGE } from './financial-observation';
import { DELIVERED_AMOUNT, projectExecutionEvidence } from './execution-evidence';
import { projectLiveExecutionResult } from './execution-receipt';
import { createUniversalBridgeFromInput } from './universal-bridge-authoring';

const hash = `0x${'a'.repeat(64)}`, fill = `0x${'b'.repeat(64)}`;
const workflow = { ...initialEditor().workflow, revision: 1, resourceEdges: [], nodes: [createRouterNode('bridge', { source: 'Base', destination: 'Arbitrum', token: 'USDC',
  amount: '1', recipient: '', slippage: '50', routing: 'AUTO' })] };
const nodeId = workflow.nodes.find(node => node.actionType === 'asset.bridge')!.nodeId;
type Over = { phase?: string; verdict?: string; destination?: unknown; attempts?: unknown[]; observation?: unknown };
/** The exact router store shape the lifecycle reads (the November 17 Base → Arbitrum run's facts, MOCKED). */
const record = (over: Over = {}) => ({ id: 'xroute-' + 'c'.repeat(32), workflow, provenance: 'PUBLIC_MAINNET', phase: 'DESTINATION_OBSERVED', verdict: 'PENDING',
  destination: { transactionHash: fill, safe: false },
  review: { nodeId, intent: { sourceChain: 'eip155:8453', destinationChain: 'eip155:42161' }, route: { inputToken: { symbol: 'USDC' }, routingProvider: 'across' },
    calls: [{ purpose: 'APPROVAL' }, { purpose: 'BRIDGE_DEPOSIT' }] },
  attempts: [{ step: 'APPROVAL', state: 'CONFIRMED', transactionHash: hash, reconciled: true, receipt: null },
    { step: 'DEPOSIT', state: 'CONFIRMED', transactionHash: hash.replace('a', 'd'), reconciled: true, receipt: null }], ...over });
const lifecycle = (over: Over = {}, kind: 'router' | 'universal' = 'router') => projectExecutionLifecycle(workflow, reviewFixture().context,
  { kind, state: { record: record(over), busy: false, signing: false, recovered: false } } as unknown as ExecutionLifecycleSource);
const view = (live: ExecutionLifecycle): LifecycleView => ({ source: { kind: 'unavailable', state: { error: null, busy: false } },
  progress: live, workflowProgress: workflowProgressView({ sequence: null, live }) } as unknown as LifecycleView);

// BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-09): every simulation resolves into a defined outcome — bounded waits, truthful differentiated
// refusals (route unavailable / provider minimum / liquidity / timeout), and late answers that are dropped, never adopted.
describe('FIX-09: bounded simulation outcomes', () => {
  it('turns an unanswered wallet sign-in or quote read into a truthful, translated refusal with a retry path', async () => {
    const { simulationError } = await import('./simulation-presentation');
    const signin = simulationError('UNIVERSAL_WALLET_SIGNIN_TIMEOUT'), quote = simulationError('UNIVERSAL_SIMULATION_TIMEOUT');
    expect(signin).toMatch(/was not simulated and nothing was signed or sent/);
    expect(quote).toMatch(/did not answer in time/);
    for (const message of [signin, quote]) expect(translate('PT', message), message).not.toBe(message);
    // Distinct causes keep distinct, truthful messages: an unavailable route is never a minimum, a minimum is never a generic failure.
    const route = simulationError('UNIVERSAL_NO_EXECUTABLE_ROUTE'), minimum = simulationError('RELAY_AMOUNT_TOO_LOW'), liquidity = simulationError('RELAY_INSUFFICIENT_LIQUIDITY');
    expect(route).toMatch(/No bridge route/); expect(minimum).toMatch(/below the bridge provider/); expect(liquidity).toMatch(/enough liquidity/);
    expect(new Set([route, minimum, liquidity, signin, quote]).size).toBe(5);
  });
  it('bounded(): the awaited work settles first or the coded refusal does; a late answer is never consumed', async () => {
    await expect(bounded(Promise.resolve('ok'), 1_000, 'X_TIMEOUT')).resolves.toBe('ok');
    await expect(bounded(Promise.reject(new Error('OWN_CODE')), 1_000, 'X_TIMEOUT')).rejects.toThrow('OWN_CODE');
    let late: ((value: string) => void) | null = null;
    const hanging = new Promise<string>(resolve => { late = resolve; });
    await expect(bounded(hanging, 1, 'UNIVERSAL_WALLET_SIGNIN_TIMEOUT')).rejects.toThrow('UNIVERSAL_WALLET_SIGNIN_TIMEOUT');
    // The late answer resolves the underlying promise, but the timed-out caller already threw: nothing adopts it.
    late!('too-late');
    await hanging;
  });
  it('drops a bridge simulation when an implicit destination or source owner changes while pending', () => {
    const before = { owner: 'source', destination: 'destination' };
    expect(universalSimulationWalletsCurrent(before, before, 'source')).toBe(true);
    expect(universalSimulationWalletsCurrent(before, { ...before, destination: 'replacement' }, 'source')).toBe(false);
    expect(universalSimulationWalletsCurrent(before, { ...before, owner: 'replacement' }, 'source')).toBe(false);
    expect(universalSimulationWalletsCurrent(before, { ...before, owner: 'replacement' }, 'replacement')).toBe(false);
    expect(universalSimulationWalletsCurrent(before, { ...before, owner: null }, 'source')).toBe(false);
    expect(universalSimulationWalletsCurrent({ ...before, owner: null }, before, 'source')).toBe(true);
  });
});

describe('EXEC-02: a delivery observed on the destination while finality is pending', () => {
  it('is "Transfer observed on Arbitrum", still pending, never a completed step and nothing to sign again', () => {
    const live = lifecycle(), destination = live.steps[0]!.operations.at(-1)!;
    expect(destination).toMatchObject({ title: 'Destination settlement', state: 'pending', phase: 'DESTINATION_OBSERVED', hash: fill, wallet: false });
    expect(translate('EN', destination.label, ...destination.labelArgs ?? [])).toBe('Transfer observed on Arbitrum');
    expect(live).toMatchObject({ state: 'active', completed: 0, label: DELIVERED_LABEL, message: DESTINATION_OBSERVED_MESSAGE });
    expect(phaseCompletesStep('DESTINATION_OBSERVED')).toBe(false); expect(phaseLocksResubmission('DESTINATION_OBSERVED')).toBe(true);
    // The approval and the deposit stay confirmed with their hashes (already confirmed evidence is preserved).
    expect(live.steps[0]!.operations.slice(0, 2).map(op => [op.state, op.hash])).toEqual([['confirmed', hash], ['confirmed', hash.replace('a', 'd')]]);
  });
  // BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P03): the Across card said nothing of what had arrived until finality, minutes later.
  it('shows what was delivered, as delivered and still confirming; plainly "Delivered" only once it is final', () => {
    const review = { nodeId, intent: { sourceChain: 'eip155:8453', destinationChain: 'eip155:42161', amount: '1000000' }, quote: { expectedOutput: '990000' }, calls: [{ purpose: 'APPROVAL' }, { purpose: 'BRIDGE_DEPOSIT' }],
      route: { inputToken: { symbol: 'USDC', decimals: 6 }, outputToken: { symbol: 'USDC', decimals: 6 }, routingProvider: 'across' } };
    const of = (over: Over) => {
      const run = { kind: 'router', state: { record: { ...record(over), review }, busy: false, signing: false, recovered: false } } as unknown as ExecutionLifecycleSource, live = projectExecutionLifecycle(workflow, reviewFixture().context, run);
      return { ...live, evidence: projectExecutionEvidence(run, live) };
    };
    const source = { safe: true, ownerDebit: '1000000', inputAmount: '1000000' }, fillOf = (safe: boolean) => ({ transactionHash: fill, safe, transferAmount: '991234' });
    const rows = (live: ExecutionLifecycle) => projectLiveExecutionResult(live).values.map(v => [v.label, v.value]);
    const delivered = of({ source, destination: fillOf(false) } as Over), waiting = of({ phase: 'IN_FLIGHT', source, destination: null } as Over), final = of({ phase: 'RECONCILED', verdict: 'RECONCILED', source, destination: fillOf(true) } as Over);
    expect(rows(delivered)).toContainEqual([DELIVERED_AMOUNT, '0.991234 USDC']); expect(translate('PT', DELIVERED_AMOUNT)).toBe('Entregue (em confirmação)');
    expect(rows(delivered).map(([label]) => label)).not.toContain('Delivered'); expect(delivered).toMatchObject({ state: 'active', completed: 0 });
    expect(JSON.stringify(rows(waiting))).not.toContain('0.991234'); expect(rows(waiting).map(([label]) => label)).not.toContain(DELIVERED_AMOUNT);
    expect(rows(final).map(([label]) => label)).not.toContain(DELIVERED_AMOUNT); expect(rows(final)).toContainEqual(['Delivered', '0.991234 USDC']);
    // The transfer, the delivery and the token approval each have their explorer link.
    const result = projectLiveExecutionResult(delivered);
    expect(result.settlementTransaction?.label).toBe('View destination transaction'); expect(result.transaction).not.toBeNull(); expect(result.approvals.map(a => a.label)).toEqual(['View token approval']);
  });
  it('the whole-workflow progress (Execute, Assistant, Dashboard) says the same', () => {
    const progress = workflowProgressView({ sequence: null, live: lifecycle() })!;
    expect(progress).toMatchObject({ completed: 0, total: 1, finished: false, attention: false });
    expect(progress.steps[0]).toMatchObject({ phase: 'DESTINATION_OBSERVED', text: { key: EXECUTION_PHASE_LABEL.DESTINATION_OBSERVED, args: ['Arbitrum'] } });
  });
  it('keeps "Waiting for delivery" before the fill is observed, and completes only once reconciled', () => {
    const waiting = lifecycle({ phase: 'IN_FLIGHT', destination: null });
    expect(waiting.steps[0]!.operations.at(-1)).toMatchObject({ phase: 'AWAITING_DESTINATION', hash: null });
    expect(waiting.label).toBe('Execution in progress');
    const reconciled = lifecycle({ phase: 'RECONCILED', verdict: 'RECONCILED', destination: { transactionHash: fill, safe: true } });
    expect(reconciled).toMatchObject({ state: 'complete', completed: 1, label: 'Execution confirmed' });
    expect(workflowProgressView({ sequence: null, live: reconciled })!.steps[0]!.phase).not.toBe('DESTINATION_OBSERVED');
  });
  it('a divergent or recovery-required run is never worded as observed', () => {
    for (const over of [{ phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT' }, { phase: 'RECOVERY_REQUIRED' }]) {
      const live = lifecycle(over);
      expect([DELIVERED_LABEL, DESTINATION_OBSERVED_LABEL]).not.toContain(live.label);
      expect(live.steps[0]!.operations.at(-1)!.phase).not.toBe('DESTINATION_OBSERVED');
    }
  });
});

describe('EXEC-02: settlement sync re-reads only a settling run and never adopts a stale answer', () => {
  const base: SettlementRecord = { id: 'xroute-1', verdict: 'PENDING', phase: 'IN_FLIGHT', source: { safe: true }, destination: null };
  it('runs only while the deposit is settling', () => {
    for (const phase of ['SOURCE_CONFIRMED', 'IN_FLIGHT', 'DESTINATION_OBSERVED', 'RECOVERY_REQUIRED']) expect(settlementSyncDue({ ...base, phase })).toBe(true);
    for (const phase of ['PREPARED', 'AUTHORIZED', 'SOURCE_SUBMITTED']) expect(settlementSyncDue({ ...base, phase })).toBe(false);
    expect(settlementSyncDue({ ...base, phase: 'RECONCILED', verdict: 'RECONCILED' })).toBe(false);
    expect(settlementSyncDue(null)).toBe(false);
  });
  it('adopts forward progress: observed fill, a final side, reconciliation, refund', () => {
    const observed = { ...base, phase: 'DESTINATION_OBSERVED', destination: { safe: false } };
    expect(adoptSettlementRead(base, observed)).toBe(true);
    expect(adoptSettlementRead(observed, { ...observed, destination: { safe: true } })).toBe(true);
    expect(adoptSettlementRead(observed, { ...observed, phase: 'RECONCILED', verdict: 'RECONCILED', destination: { safe: true } })).toBe(true);
    expect(adoptSettlementRead({ ...base, phase: 'RECOVERY_REQUIRED' }, { ...base, phase: 'REFUNDED', verdict: 'REFUNDED' })).toBe(true);
    expect(adoptSettlementRead(observed, observed)).toBe(true);
  });
  it('always adopts a terminal record, even one whose facts changed (divergent after a reorg, refunded)', () => {
    const observed = { ...base, phase: 'DESTINATION_OBSERVED', destination: { safe: true } };
    expect(adoptSettlementRead(observed, { ...observed, phase: 'RECONCILIATION_REQUIRED', verdict: 'DIVERGENT', destination: { safe: false } })).toBe(true);
    expect(adoptSettlementRead(observed, { ...base, phase: 'REFUNDED', verdict: 'REFUNDED', destination: null })).toBe(true);
  });
  it('adopts a fill verified after the deadline (RECOVERY_REQUIRED → DESTINATION_OBSERVED) and a universal side becoming final', () => {
    expect(adoptSettlementRead({ ...base, phase: 'RECOVERY_REQUIRED' }, { ...base, phase: 'DESTINATION_OBSERVED', destination: { safe: false } })).toBe(true);
    expect(adoptSettlementRead({ ...base, phase: 'DESTINATION_OBSERVED', destination: { safe: false } }, { ...base, phase: 'RECOVERY_REQUIRED' })).toBe(false);
    const universal = { ...base, phase: 'DESTINATION_OBSERVED', source: { final: true }, destination: { final: false } };
    expect(adoptSettlementRead(universal, { ...universal, destination: { final: true } })).toBe(true);
    expect(adoptSettlementRead(universal, { ...universal, source: { final: false } })).toBe(false);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): also while a request of its own (an approval, the deposit) was submitted without a result, never back to an earlier one', () => {
    const at = (...states: string[]) => ({ ...base, phase: 'AUTHORIZED', source: null, attempts: states.map(state => ({ state })) });
    for (const state of ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING']) expect(settlementSyncDue(at(state)), state).toBe(true);
    for (const state of ['PREPARED', 'CONFIRMED', 'REVERTED', 'CANCELLED']) expect(settlementSyncDue(at(state)), state).toBe(false);
    expect(settlementSyncDue({ ...at('PENDING'), verdict: 'NOT_EXECUTED' })).toBe(false); expect(settlementSyncDue(at('PENDING', 'CONFIRMED'))).toBe(false);
    for (const [before, after] of [[['SUBMITTING'], ['PENDING']], [['PENDING'], ['SUBMISSION_RESULT_UNKNOWN']], [['PENDING'], ['CONFIRMED']], [['CONFIRMED'], ['CONFIRMED', 'PREPARED']]] as const) expect(adoptSettlementRead(at(...before), at(...after)), `${before} > ${after}`).toBe(true);
    for (const [before, after] of [[['PENDING'], ['SUBMITTING']], [['CONFIRMED'], ['PENDING']], [['CONFIRMED', 'PENDING'], ['CONFIRMED']]] as const) expect(adoptSettlementRead(at(...before), at(...after)), `${before} > ${after}`).toBe(false);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): a single-network run is re-read only while a submitted request has no result, and never replaced by an older record of it', () => {
    const run = (state: string | null, over: Partial<RunRecord> = {}): RunRecord => ({ id: 'soltx-1', verdict: 'PENDING', attempt: state ? { state } : null, journal: { entries: [1, 2] }, observations: [1], ...over });
    for (const state of ['SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'PENDING']) expect(runSyncDue(run(state)), state).toBe(true);
    for (const idle of [null, undefined, run(null), run('PREPARED'), run('CANCELLED'), run('CONFIRMED'), run('PENDING', { verdict: 'RECONCILED' }), run('PENDING', { notSubmitted: true })]) expect(runSyncDue(idle)).toBe(false);
    expect(runSyncDue({ id: 'baave-1', verdict: 'PENDING', attempts: [{ state: 'CONFIRMED' }, { state: 'PENDING' }] })).toBe(true);
    const shown = run('PENDING');
    for (const newer of [shown, run('CONFIRMED', { verdict: 'RECONCILED' }), run('PENDING', { journal: { entries: [1, 2, 3] } }), run('SUBMISSION_RESULT_UNKNOWN')]) expect(adoptRunRead(shown, newer)).toBe(true);
    for (const older of [run('PENDING', { journal: { entries: [1] } }), run('PENDING', { observations: [] }), run('SUBMITTING'), run('PREPARED'), run('CONFIRMED', { id: 'soltx-2' })]) expect(adoptRunRead(shown, older)).toBe(false);
    // Nothing replaces a final record.
    expect(adoptRunRead(run('CONFIRMED', { verdict: 'RECONCILED' }), run('PENDING'))).toBe(false); expect(adoptRunRead(null, shown)).toBe(false);
  });
  it('never adopts a read of another owner, even for the same run id', () => {
    expect(adoptSettlementRead({ ...base, owner: '0xAa' }, { ...base, phase: 'DESTINATION_OBSERVED', owner: '0xbb' })).toBe(false);
    expect(adoptSettlementRead({ ...base, owner: '0xAa' }, { ...base, phase: 'DESTINATION_OBSERVED', owner: '0xaa' })).toBe(true);
  });
  it('refuses a late answer that would move the run back, and another run', () => {
    const observed = { ...base, phase: 'DESTINATION_OBSERVED', destination: { safe: false } };
    expect(adoptSettlementRead(observed, base)).toBe(false);
    expect(adoptSettlementRead({ ...observed, destination: { safe: true } }, observed)).toBe(false);
    expect(adoptSettlementRead({ ...observed, phase: 'RECONCILED', verdict: 'RECONCILED' }, observed)).toBe(false);
    expect(adoptSettlementRead(base, { ...observed, id: 'xroute-2' })).toBe(false);
    expect(adoptSettlementRead(null, observed)).toBe(false);
  });
});

describe('CHAT-01: status questions about the current execution', () => {
  it.each([
    ['Deu certo?', 'OUTCOME'], ['Funcionou?', 'OUTCOME'], ['Já terminou?', 'OUTCOME'], ['Qual o status?', 'OUTCOME'], ['A bridge foi concluída?', 'OUTCOME'],
    ['Recebi os tokens?', 'RECEIVED'], ['Preciso assinar novamente?', 'SIGNATURE'],
    ['Did it work?', 'OUTCOME'], ['Was it successful?', 'OUTCOME'], ['Is it complete?', 'OUTCOME'], ['did i receive the tokens', 'RECEIVED'],
    ['Do I need to sign again?', 'SIGNATURE'], ['  deu certo ?? ', 'OUTCOME'],
  ] as const)('“%s” is an execution question (%s)', (text, kind) => { expect(executionQuestion(text)).toBe(kind); });
  it.each(['Continuar', 'swap 10 USDC to WETH on Base', 'bridge 5 USDC from Base to Arbitrum', 'status', 'verificar status', 'what is the proposal?', 'sim'])(
    '“%s” is not one (commands and authoring keep their routes)', text => { expect(executionQuestion(text)).toBeNull(); });
  it('the explicit "status" command still re-reads the record', () => { expect(lifecycleRequest('status')).toBe('STATUS'); expect(lifecycleRequest('Verificar status')).toBe('STATUS'); });

  it('"Deu certo?" after the delivery is observed: the destination fact, finality pending, no new signature — in Portuguese and English', () => {
    const asked = view(lifecycle());
    const pt = executionStatusAnswer(asked, 'OUTCOME', 'PT')!, en = executionStatusAnswer(asked, 'OUTCOME', 'EN')!;
    expect(pt.text).toBe('Entregue · aguardando confirmação final. A FloFi está verificando o resultado final. O status se atualiza sozinho; nada a assinar.');
    expect(en.text).toBe(`${DELIVERED_LABEL}. ${DESTINATION_OBSERVED_MESSAGE}`);
    expect(pt.text).not.toMatch(/proposta pendente/i); expect(en.text).not.toMatch(/completed|concluíd/i);
    expect(pt.notes.at(-1)).toBe('Somente leitura: nada foi proposto, alterado, assinado ou enviado.');
    expect(executionStatusAnswer(asked, 'SIGNATURE', 'PT')!.text).toContain('nada a assinar');
    expect(executionStatusAnswer(asked, 'RECEIVED', 'EN')!.text).toContain('Delivered · awaiting final confirmation');
  });
  it('a reconciled run is "yes"; before the fill is observed "did I receive the tokens?" is not claimed', () => {
    const done = view(lifecycle({ phase: 'RECONCILED', verdict: 'RECONCILED', destination: { transactionHash: fill, safe: true } }));
    expect(executionStatusAnswer(done, 'OUTCOME', 'EN')!.text).toBe('Yes. Every action of this execution is confirmed and reconciled on-chain.');
    expect(executionStatusAnswer(done, 'SIGNATURE', 'EN')!.text).toBe('No. Nothing in this execution needs your signature right now.');
    const inFlight = view(lifecycle({ phase: 'IN_FLIGHT', destination: null }));
    const received = executionStatusAnswer(inFlight, 'RECEIVED', 'PT')!.text;
    expect(received).toContain('A entrega ainda não foi observada na rede de destino'); expect(received).toContain('0 de 1 etapas concluídas');
  });
  it('a run whose requests confirmed but whose steps are not reconciled yet is "confirmed, still reconciling", never "yes"', () => {
    const confirmed = lifecycle({ phase: 'RECONCILED', verdict: 'RECONCILED', destination: { transactionHash: fill, safe: true } });
    const unreconciled = { ...confirmed, stepEvidence: Object.fromEntries(confirmed.steps.map(step => [step.id, { reconciled: false }])) } as unknown as ExecutionLifecycle;
    expect(executionStatusAnswer({ ...view(unreconciled), workflowProgress: null }, 'OUTCOME', 'EN')!.text)
      .toBe('Its requests are confirmed on-chain. FloFi is still reconciling the outcome before calling it complete.');
  });
  it('while later steps remain, "do I need to sign again?" says the next step needs its own confirmation', () => {
    const live = lifecycle(), progress = workflowProgressView({ sequence: null, live })!;
    const multi = { ...view(live), workflowProgress: { ...progress, total: 2 } };
    const pt = executionStatusAnswer(multi, 'SIGNATURE', 'PT')!.text;
    expect(pt).toMatch(/^Entregue · aguardando confirmação final\. Não para o que já foi enviado\./); expect(pt).not.toContain('Não precisa assinar novamente');
    const done = view(lifecycle({ phase: 'RECONCILED', verdict: 'RECONCILED', destination: { transactionHash: fill, safe: true } }));
    const step1 = { ...done, workflowProgress: { ...(done as unknown as { workflowProgress: object }).workflowProgress, total: 2, completed: 1, finished: false } } as unknown as LifecycleView;
    expect(executionStatusAnswer(step1, 'SIGNATURE', 'EN')!.text).toMatch(/^Not for what was already sent/);
    expect(executionStatusAnswer(step1, 'OUTCOME', 'EN')!.text).not.toMatch(/^Yes/);
    // "Deu certo?" / "Recebi os tokens?" with later steps left: the transfer and where the workflow stands, never "no signature needed".
    for (const asked of ['OUTCOME', 'RECEIVED'] as const) {
      const text = executionStatusAnswer(multi, asked, 'PT')!.text;
      expect(text).toMatch(/^Entregue · aguardando confirmação final\. Ainda não terminou: 0 de 2 etapas concluídas/); expect(text).not.toContain('Não precisa assinar');
    }
  });
  it('says the next request is being prepared, or reviewed and waiting for Continue, instead of "no"', () => {
    const approved = view(lifecycle({ phase: 'AUTHORIZED', destination: null, attempts: [{ step: 'APPROVAL', state: 'CONFIRMED', transactionHash: hash, reconciled: true, receipt: null }] }));
    expect(executionStatusAnswer(approved, 'SIGNATURE', 'EN', false, null, true)!.text).toMatch(/^Probably: FloFi is preparing the next request.*If its checks still pass/);
    expect(executionStatusAnswer(approved, 'SIGNATURE', 'PT', false, 'CONFIRM_CONTINUE')!.text).toMatch(/^Só se você continuar/);
  });
  it('a request waiting in the wallet, an unknown outcome and a failed run are each said as such', () => {
    const wallet = view(lifecycle({ phase: 'AUTHORIZED', destination: null, attempts: [{ step: 'APPROVAL', state: 'CONFIRMED', transactionHash: hash, reconciled: true, receipt: null }] }));
    expect(executionStatusAnswer(wallet, 'SIGNATURE', 'EN')!.text).toMatch(/^Not for what was already sent/);
    const unknown = view(lifecycle({ phase: 'SOURCE_SUBMITTED', destination: null, attempts: [{ step: 'DEPOSIT', state: 'SUBMISSION_RESULT_UNKNOWN', transactionHash: null, reconciled: false, receipt: null }] }));
    expect(executionStatusAnswer(unknown, 'OUTCOME', 'EN')!.text).toMatch(/^FloFi cannot confirm it yet/);
    expect(executionStatusAnswer(unknown, 'SIGNATURE', 'PT')!.text).toMatch(/^Não\. Não assine de novo/);
    const failed = view(lifecycle({ phase: 'SOURCE_SUBMITTED', destination: null, attempts: [{ step: 'DEPOSIT', state: 'REVERTED', transactionHash: hash, reconciled: true, receipt: null }] }));
    expect(executionStatusAnswer(failed, 'OUTCOME', 'EN')!.text).toMatch(/^It did not complete\./);
  });
  it('says the last read failed instead of presenting it as fresh, and answers nothing without an execution', () => {
    expect(executionStatusAnswer(view(lifecycle()), 'OUTCOME', 'EN', true)!.notes[0]).toMatch(/^The last “Check status” did not answer/);
    expect(executionStatusAnswer({ progress: null } as unknown as LifecycleView, 'OUTCOME', 'PT')).toBeNull();
  });
});

// BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (§9.2): the owner's Ethereum → Robinhood Chain bridge runs on the universal router. Its three states read
// distinctly on Execute, the Dashboard (the same lifecycle) and in chat: the delivery found and waiting for network finality, found and final but
// still being reconciled, and reconciled. A delivery found on the destination is never "Waiting for delivery" nor a wallet request to confirm.
describe('§9.2: a universal bridge delivery observed, awaiting network finality, reconciled', () => {
  const universalNode = createUniversalBridgeFromInput('bridge', { source: 'ethereum', destination: 'robinhood', inputAsset: 'ETH', outputAsset: 'ETH',
    amount: '0.05', recipient: '', slippage: '50', routing: 'RELAY' });
  const bridge = { ...initialEditor().workflow, revision: 1, resourceEdges: [], nodes: [universalNode] };
  const eth = { kind: 'NATIVE', decimals: 18, symbol: 'ETH' };
  const universal = (over: Record<string, unknown> = {}) => projectExecutionLifecycle(bridge, reviewFixture().context, { kind: 'universal', state: { record: {
    id: 'universal-run', workflow: bridge, provenance: 'PUBLIC_MAINNET', owner: `0x${'1'.repeat(40)}`, phase: 'DESTINATION_OBSERVED', verdict: 'PENDING',
    review: { nodeId: universalNode.nodeId, commitment: 'reviewed', source: { ecosystem: 'EVM', calls: [{ purpose: 'BRIDGE_DEPOSIT' }] },
      route: { provider: 'relay', sourceChain: 'eip155:1', destinationChain: 'eip155:4663', order: { orderId: 'relay-order' }, inputToken: eth, outputToken: eth,
        inputAmount: '50000000000000000', expectedOutput: '49900000000000000' } },
    attempts: [{ step: 'DEPOSIT', ecosystem: 'EVM', state: 'CONFIRMED', transactionHash: hash, reconciled: true, commitment: 'reviewed', receipt: null }],
    source: { ownerDebit: '50000000000000000', final: true }, destination: { transactionHash: fill, amount: '49900000000000000', final: false }, refund: null,
    observation: { checkedAt: '2026-11-27T10:00:00Z', outcome: 'DESTINATION_OBSERVED', reason: 'UNIVERSAL_AWAITING_FINALITY' }, ...over },
    busy: false, signing: false, recovered: false } } as unknown as ExecutionLifecycleSource);
  it('a delivery whose latest check did not tie it to this order is said as observed, never as delivered', () => {
    const delivered = { transactionHash: fill, final: true, amount: '49900000000000000' };
    expect(universal({ destination: delivered, observation: null }).label).toBe(DELIVERED_LABEL);
    for (const error of ['UNIVERSAL_DELIVERY_ORDER_NOT_BOUND', 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE']) {
      expect(universal({ destination: delivered, observation: null, error }).label, error).toBe(DESTINATION_OBSERVED_LABEL);
      expect(universalDeliveryVerified({ destination: delivered, error })).toBe(false);
    }
    expect(universalDeliveryVerified({ destination: delivered, error: null })).toBe(true); expect(universalDeliveryVerified({ destination: null })).toBe(false);
  });
  it('awaiting finality: "Transfer observed", the network-finality sentence and nothing to sign (Execute, Dashboard, workflow progress)', () => {
    const live = universal(), destination = live.steps[0]!.operations.at(-1)!;
    expect(destination).toMatchObject({ state: 'pending', phase: 'DESTINATION_OBSERVED', label: 'Destination observed · awaiting finality', awaitingFinality: true, wallet: false });
    expect(live).toMatchObject({ state: 'active', completed: 0, label: DELIVERED_LABEL, message: DESTINATION_FINALITY_MESSAGE });
    expect(live.message).not.toMatch(/wallet request requires your explicit confirmation/);
    const progress = workflowProgressView({ sequence: null, live })!;
    expect(progress).toMatchObject({ completed: 0, finished: false });
    expect(progress.steps[0]).toMatchObject({ phase: 'DESTINATION_OBSERVED', text: { key: EXECUTION_PHASE_LABEL.DESTINATION_OBSERVED, args: ['Robinhood Chain'] } });
    expect(translate('PT', live.message)).not.toBe(live.message);
  });
  // BUILD-FLOFI-EXECUTION-CONTINUITY-FIX-001 (P01): the 2026-12-28 Solana → Arbitrum run stood 9.5 minutes here, worded as an unverified claim.
  it('provider-reported delivery before the network finalized it: names the finality wait, never delivered, never completed', () => {
    const reported = { phase: 'IN_FLIGHT', destination: null, error: 'UNIVERSAL_AWAITING_FINALITY', lastHint: { status: 'FILLED', destinationTxHashes: [fill], refundTxHashes: [] },
      observation: { checkedAt: '2026-12-28T17:44:00Z', outcome: 'PENDING', reason: 'UNIVERSAL_AWAITING_FINALITY' } };
    const live = universal(reported), destination = live.steps[0]!.operations.at(-1)!;
    expect(destination).toMatchObject({ state: 'pending', label: REPORTED_DELIVERY_FINALITY_LABEL, labelArgs: ['Robinhood Chain'], hash: null });
    expect(destination.phase).not.toBe('DESTINATION_OBSERVED');
    expect(live).toMatchObject({ state: 'active', completed: 0, message: REPORTED_DELIVERY_FINALITY_MESSAGE });
    expect([DELIVERED_LABEL, DESTINATION_OBSERVED_LABEL]).not.toContain(live.label);
    const step = workflowProgressView({ sequence: null, live })!.steps[0]!;
    expect(step).toMatchObject({ phase: 'AWAITING_DESTINATION', text: { key: REPORTED_DELIVERY_FINALITY_LABEL, args: ['Robinhood Chain'] } });
    expect(translate('PT', step.text.key, ...step.text.args)).toBe('Entrega informada · aguardando a finalização em Robinhood Chain');
    expect(translate('PT', live.message)).not.toBe(live.message);
    // Any other reason keeps the unverified claim; the source's own finality comes first; a recovery keeps asking for attention.
    for (const over of [{ error: 'UNIVERSAL_DELIVERY_NOT_INDEPENDENTLY_VERIFIABLE' }, { source: { ownerDebit: '50000000000000000', final: false } }, { phase: 'RECOVERY_REQUIRED' }])
      expect(universal({ ...reported, ...over }).steps[0]!.operations.at(-1)!.label).not.toBe(REPORTED_DELIVERY_FINALITY_LABEL);
  });
  it('final on both networks but not reconciled yet: observed, worded as awaiting reconciliation, still not completed', () => {
    const live = universal({ destination: { transactionHash: fill, amount: '49900000000000000', final: true }, observation: null });
    expect(live.steps[0]!.operations.at(-1)).toMatchObject({ phase: 'DESTINATION_OBSERVED', label: 'Destination observed · awaiting reconciliation' });
    expect(live.steps[0]!.operations.at(-1)!.awaitingFinality).toBeUndefined();
    expect(live).toMatchObject({ state: 'active', completed: 0, label: DELIVERED_LABEL, message: DESTINATION_OBSERVED_MESSAGE });
  });
  it('reconciled: completed only now; a recovery that needs attention is never worded as observed', () => {
    const done = universal({ phase: 'RECONCILED', verdict: 'RECONCILED', destination: { transactionHash: fill, amount: '49900000000000000', final: true },
      observation: { checkedAt: '2026-11-27T10:05:00Z', outcome: 'RECONCILED', reason: 'UNIVERSAL_RECONCILED' } });
    expect(done).toMatchObject({ state: 'complete', completed: 1, label: 'Execution confirmed' });
    expect(done.steps[0]!.operations.at(-1)!.phase).not.toBe('DESTINATION_OBSERVED');
    const recovery = universal({ phase: 'RECOVERY_REQUIRED' });
    expect([DELIVERED_LABEL, DESTINATION_OBSERVED_LABEL]).not.toContain(recovery.label); expect(recovery.steps[0]!.operations.at(-1)!.phase).not.toBe('DESTINATION_OBSERVED');
  });
  it('chat: "did it work?" and "do I need to sign?" name the network finality wait in EN and PT; reconciled is "yes"', () => {
    const asked = view(universal());
    const en = executionStatusAnswer(asked, 'OUTCOME', 'EN')!.text, pt = executionStatusAnswer(asked, 'OUTCOME', 'PT')!.text;
    expect(en).toBe(`${DELIVERED_LABEL}. ${DESTINATION_FINALITY_MESSAGE}`);
    expect(pt).toBe('Entregue · aguardando confirmação final. A rede ainda está confirmando a entrega. O status se atualiza sozinho; nada a assinar.');
    expect(executionStatusAnswer(asked, 'SIGNATURE', 'EN')!.text).toBe(DESTINATION_FINALITY_MESSAGE);
    expect(en).not.toMatch(/completed|reconciled on-chain/i);
    const reconciling = view(universal({ destination: { transactionHash: fill, amount: '49900000000000000', final: true }, observation: null }));
    expect(executionStatusAnswer(reconciling, 'OUTCOME', 'EN')!.text).toBe(`${DELIVERED_LABEL}. ${DESTINATION_OBSERVED_MESSAGE}`);
  });
  it('the router (Across) says the finality wait too when its service reports it', () => {
    const live = lifecycle({ observation: { checkedAt: '2026-11-27T10:00:00Z', outcome: 'DESTINATION_OBSERVED', reason: 'ROUTER_AWAITING_FINALITY' } });
    expect(live).toMatchObject({ label: DELIVERED_LABEL, message: DESTINATION_FINALITY_MESSAGE });
    expect(lifecycle().message).toBe(DESTINATION_OBSERVED_MESSAGE);
  });
});

describe('BUILD-FLOFI-EXECUTION-RELIABILITY-004 (P04): the card without technical details still says why a request was not sent', () => {
  it('shows the recorded reason of a step that stopped, once, and none for a run that goes on or completed', () => {
    const reason = 'You rejected this wallet request. Earlier confirmed transactions and costs remain recorded.';
    const live = lifecycle({ phase: 'IN_FLIGHT', destination: null }), id = live.steps[0]!.operations[0]!.id;
    const evidence = { operations: { [id]: { identifiers: [], values: [], comparisons: [], fees: [], note: reason } }, wallet: null, knownCosts: [], details: [], limitations: [], attention: [] };
    const at = (state: ExecutionLifecycle['steps'][number]['state']) => projectLiveExecutionResult({ ...live, evidence, steps: live.steps.map(step => ({ ...step, state })) }).notes;
    for (const state of ['failed', 'cancelled', 'not-submitted', 'uncertain', 'expired'] as const) expect(at(state)).toEqual([{ text: reason, args: [] }]);
    for (const state of ['pending', 'confirmed', 'waiting'] as const) expect(at(state)).toEqual([]);
    expect(translate('PT', reason)).not.toBe(reason);
  });
});

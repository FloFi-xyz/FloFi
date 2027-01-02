// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { hashArtifactBytes } from '@defi-workflow-engine/workflow-contracts';
import { editorReducer, initialEditor } from './editor';
import { canvasAddCommand } from './canvas-authoring';
import { projectExecutionLifecycle, whileBridgeSettles, type ExecutionLifecycleSource } from './execution-lifecycle';
import { isFinalExecutionResult, projectExecutionResult } from './execution-result';
import type { SimulationSource } from './simulation-presentation';
import { executionStatusAnswer, answerLanguage, bindingIssue, chatChangeDependents, chatChangedSteps, classifyAnswer, conversationExecution, conversationPhase, conversationReview, describeChatChange, lifecycleRequest, lostSteps, reviewBinding, reviewChanges, workflowHash, type LifecycleView, sumByAsset } from './conversation-lifecycle';
import { conversationCopy } from './conversation-copy';
import { portuguese } from '../i18n/pt';
import { reviewFixture, reviewNow, reviewOwner } from '../test-utils/review-fixture';

function view(): LifecycleView & { manifest: ReturnType<typeof reviewFixture>['manifest'] } {
  const f = reviewFixture();
  return { workflow: f.workflow, context: f.context, source: f.source, authorization: f.authorization, wallet: f.wallet, progress: null, invalidWorkflow: false, manifest: f.manifest };
}
const hash = (c: string) => `0x${c.repeat(64)}`;
function withRun(attempts: { step: string; state: string; txHash: string | null }[], restored = false): LifecycleView {
  const v = view();
  const run = { workflow: v.workflow, quote: { executionId: 'conversation-run', nodeId: v.workflow.nodes.at(-1)!.nodeId, chainId: 84532, inputSymbol: 'USDC', outputSymbol: 'WETH' }, attempts };
  const state = { ...v.source.state, recoveryOnly: restored, run };
  return { ...v, source: { kind: 'public', state } as unknown as SimulationSource,
    progress: projectExecutionLifecycle(v.workflow, v.context, { kind: 'public', state } as unknown as ExecutionLifecycleSource) };
}

describe('BUILD-FLOFI-CONVERSATIONAL-001 conversational lifecycle', () => {
  it('binds a confirmation to the exact reviewed revision, workflow hash, Review authority, Manifest, wallet, network and expiry', () => {
    const v = view(), binding = reviewBinding(v, reviewNow)!;
    expect(binding).toMatchObject({ workflowId: v.workflow.workflowId, revision: v.workflow.revision, workflowHash: workflowHash(v.workflow), source: 'public',
      authorizationKey: 'test-review', account: reviewOwner, chain: v.wallet.chain });
    expect(binding.manifestHash).toBe(hashArtifactBytes('strategy-manifest', new TextEncoder().encode(JSON.stringify(v.manifest))));
    expect(binding.expiresAt).toBe(reviewNow + 120_000);
    expect(bindingIssue(binding, v, reviewNow)).toBeNull();
    // No wallet, no authority key, or an invalid workflow: nothing to confirm.
    expect(reviewBinding({ ...v, wallet: { ...v.wallet, account: null } }, reviewNow)).toBeNull();
    expect(reviewBinding({ ...v, authorization: { ...v.authorization, key: null } }, reviewNow)).toBeNull();
    expect(reviewBinding({ ...v, invalidWorkflow: true }, reviewNow)).toBeNull();
  });
  it('retires a confirmation when the workflow, quote, wallet or network changes, or the quote expires (never a stale "yes")', () => {
    const v = view(), binding = reviewBinding(v, reviewNow)!;
    const edited = editorReducer({ workflow: v.workflow, error: null }, { type: 'SET_SWAP_AMOUNT', nodeId: v.workflow.nodes.at(-1)!.nodeId, amount: '5', source: 'CHAT', baseRevision: v.workflow.revision }, v.context).workflow;
    expect(bindingIssue(binding, { ...v, workflow: edited }, reviewNow)).toBe('WORKFLOW_CHANGED');
    expect(bindingIssue(binding, { ...v, authorization: { ...v.authorization, key: 'a-new-simulation' } }, reviewNow)).toBe('REVIEW_REPLACED');
    expect(bindingIssue(binding, { ...v, authorization: { ...v.authorization, manifest: { ...v.manifest, nonce: '2' } } }, reviewNow)).toBe('REVIEW_REPLACED');
    expect(bindingIssue(binding, { ...v, wallet: { ...v.wallet, account: '0x3333333333333333333333333333333333333333' } }, reviewNow)).toBe('WALLET_CHANGED');
    expect(bindingIssue(binding, { ...v, wallet: { ...v.wallet, changed: true } }, reviewNow)).toBe('WALLET_CHANGED');
    expect(bindingIssue(binding, { ...v, wallet: { ...v.wallet, chain: 'eip155:8453' } }, reviewNow)).toBe('NETWORK_CHANGED');
    expect(bindingIssue(binding, v, reviewNow + 120_000)).toBe('QUOTE_EXPIRED');
    // The same account in another letter case is the same EVM wallet.
    expect(bindingIssue(binding, { ...v, wallet: { ...v.wallet, account: reviewOwner.toUpperCase().replace('0X', '0x') } }, reviewNow)).toBeNull();
  });
  it('accepts only an explicit answer to the open question; hedges, edits and the wrong question’s words change nothing', () => {
    for (const text of ['Yes, I confirm', 'yes', 'Confirm', 'Sim, confirmo', 'confirmo.', 'Eu confirmo']) expect(classifyAnswer(text, 'CONFIRM_WORKFLOW'), text).toBe('YES');
    for (const text of ['Yes, execute', 'Execute now', 'sim, executar', 'Pode executar', 'yes']) expect(classifyAnswer(text, 'CONFIRM_EXECUTION'), text).toBe('YES');
    for (const text of ['No', 'not now', 'Agora não', 'cancelar', 'wait']) for (const kind of ['CONFIRM_WORKFLOW', 'CONFIRM_EXECUTION', 'CONFIRM_CONTINUE'] as const) expect(classifyAnswer(text, kind), text).toBe('NO');
    for (const text of ['yes but make it 5 USDC', 'ok', 'sure', 'maybe', 'yes and add a bridge', 'swap 10 USDC to WETH on Base', 'sim, mas muda para 5']) {
      expect(classifyAnswer(text, 'CONFIRM_WORKFLOW'), text).toBe('UNCLEAR'); expect(classifyAnswer(text, 'CONFIRM_EXECUTION'), text).toBe('UNCLEAR');
    }
    // Confirming the workflow is not a request to execute it: "execute" answers only the execution question.
    expect(classifyAnswer('execute', 'CONFIRM_WORKFLOW')).toBe('UNCLEAR');
    expect(classifyAnswer('yes', 'NEXT_STEP')).toBe('UNCLEAR');
  });
  it('recognizes Review, Add, Execute, Status and Undo requests in English and Portuguese without the model, and nothing else', () => {
    for (const text of ['Review my workflow.', 'Revisar workflow', 'Let’s review', "Let's review", 'review', 'Simular meu fluxo', 'revisar o workflow!']) expect(lifecycleRequest(text), text).toBe('REVIEW');
    expect(lifecycleRequest('Add another action')).toBe('ADD'); expect(lifecycleRequest('Adicionar outra ação')).toBe('ADD');
    expect(lifecycleRequest('Execute my workflow')).toBe('EXECUTE'); expect(lifecycleRequest('check status')).toBe('STATUS'); expect(lifecycleRequest('Desfazer')).toBe('UNDO');
    expect(lifecycleRequest('Undo this change')).toBe('UNDO'); expect(lifecycleRequest('Desfazer esta alteração')).toBe('UNDO');
    for (const text of ['Swap 10 USDC to ETH on Base.', 'review the swap amount and make it 5', 'bridge 5 USDC from Base to Arbitrum']) expect(lifecycleRequest(text), text).toBeNull();
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A09, replaces the P0 interface-language rule): FloFi replies in the language the person writes
    // in, whatever the interface shows; a message that tells nothing keeps the language already spoken, else the interface's.
    expect(answerLanguage('Revisar workflow', 'EN')).toBe('PT'); expect(answerLanguage('Review my workflow', 'PT')).toBe('EN'); expect(answerLanguage('ok', 'PT')).toBe('PT');
    expect(answerLanguage('ok', 'EN', 'PT')).toBe('PT'); expect(answerLanguage('0,2', 'PT', 'EN')).toBe('EN');
  });
  it('reads the phase from the open question and the existing records, execution first', () => {
    const v = view(), empty = { ...v, workflow: initialEditor().workflow };
    expect(conversationPhase(empty, null, false, reviewNow)).toBe('AUTHORING');
    expect(conversationPhase(empty, null, true, reviewNow)).toBe('AWAITING_MISSING_FIELDS');
    expect(conversationPhase({ ...v, authorization: { ...v.authorization, key: null } }, null, false, reviewNow)).toBe('READY_TO_REVIEW');
    expect(conversationPhase({ ...v, source: { ...v.source, state: { ...v.source.state, busy: true } } as SimulationSource }, null, false, reviewNow)).toBe('SIMULATING');
    expect(conversationPhase(v, null, false, reviewNow)).toBe('REVIEW_AVAILABLE');
    const binding = reviewBinding(v, reviewNow)!;
    expect(conversationPhase(v, { kind: 'CONFIRM_WORKFLOW', binding }, false, reviewNow)).toBe('AWAITING_WORKFLOW_CONFIRMATION');
    expect(conversationPhase(v, { kind: 'CONFIRM_EXECUTION', binding }, false, reviewNow)).toBe('AWAITING_EXECUTION_CONFIRMATION');
    expect(conversationPhase({ ...v, authorization: { ...v.authorization, accepted: true } }, null, false, reviewNow)).toBe('WORKFLOW_CONFIRMED');
    expect(conversationPhase(withRun([{ step: 'approval', state: 'PENDING', txHash: hash('a') }]), null, false)).toBe('RECONCILING');
    expect(conversationPhase(withRun([{ step: 'approval', state: 'UNKNOWN', txHash: null }]), null, false)).toBe('UNCERTAIN');
    expect(conversationPhase(withRun([{ step: 'approval', state: 'REJECTED', txHash: null }]), null, false)).toBe('FAILED');
    expect(conversationPhase(withRun([{ step: 'approval', state: 'CONFIRMED', txHash: hash('a') }, { step: 'swap', state: 'REVERTED', txHash: hash('b') }]), null, false)).toBe('PARTIAL');
    expect(conversationPhase(withRun([{ step: 'approval', state: 'CONFIRMED', txHash: hash('a') }, { step: 'swap', state: 'CONFIRMED', txHash: hash('b') }]), null, false)).toBe('COMPLETED');
  });
  it('a declined wallet request is reported as not submitted, never as executed', () => {
    const execution = conversationExecution(withRun([{ step: 'approval', state: 'REJECTED', txHash: null }]))!;
    expect(execution).toMatchObject({ phase: 'FAILED', label: 'Transaction not submitted', final: true, completed: 0 });
    // KAN-158: the same stopped step in a workflow whose first step is done: the whole is partial, its first step's funds moved, and this is where it goes on.
    const workflowProgress = { completed: 1, total: 6, current: 2, finished: false, attention: true, steps: [] }, stopped = { ...withRun([{ step: 'approval', state: 'REJECTED', txHash: null }]), workflowProgress };
    expect(conversationExecution(stopped)).toMatchObject({ phase: 'PARTIAL', label: 'Workflow partially completed', completed: 1, total: 6 });
    for (const [language, said] of [['EN', /Step 1 is done and moved its funds\. It is not repeated\. Continue from step 2\./], ['PT', /A etapa 1 está concluída e movimentou seus fundos\. Ela não se repete\. Continue na etapa 2\./]] as const) {
      const text = executionStatusAnswer(stopped, 'OUTCOME', language)!.text; expect(text).toMatch(said); expect(text).not.toMatch(/no funds moved|nenhum fundo/i);
    }
    expect(execution.operations.every(operation => operation.hash === null)).toBe(true);
    expect(JSON.stringify(execution)).not.toMatch(/Execution completed|Confirmed/);
    const uncertain = conversationExecution(withRun([{ step: 'approval', state: 'UNKNOWN', txHash: null }], true))!;
    expect(uncertain).toMatchObject({ phase: 'UNCERTAIN', label: 'Execution status unresolved', final: true });
  });
  it('presents the Review from the existing projections only and names what the simulation does not provide', () => {
    const review = conversationReview(view(), reviewNow);
    expect(review).toMatchObject({ status: 'ready', canConfirm: true, account: reviewOwner, network: 'Base Sepolia' });
    expect(review.steps).toHaveLength(1);
    expect(review.steps[0]).toMatchObject({ number: 1, action: 'Swap', input: '100 USDC' });
    expect(review.limits.map(line => line.label)).toEqual(expect.arrayContaining(['Max spend', 'Max slippage']));
    // Nothing is estimated here: no fee line the simulation lacks is invented.
    for (const name of review.unknown) expect(review.fees.some(line => line.label.includes(name))).toBe(false);
    // BUILD-FLOFI-BRIDGE-LIVE-FIX-003: a pool quote has no network-fee line, so that cost is named unknown; the pool fee is included in the quote;
    // the FloFi fee says what this route actually does (nothing charged or recorded), and nothing is summed into a total.
    expect(review.unknown).toEqual(['Network cost']);
    expect(review.fees.every(line => line.treatment === 'INCLUDED')).toBe(true);
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (completion, intentional): the fee line carries no explanatory note. This fixture's asset is not in a
    // loaded catalog, so FloFi cannot name it and shows no amount rather than a bare number (the named case: conversation-fee.test.ts).
    expect(review.flofiFee).toEqual({ value: 'Not charged', note: '', recorded: false });
    expect(review.totals).toMatchObject({ additional: [], ceilings: [], excludes: [{ text: 'Network cost', parameters: [] }] });
    // The expected output is the record's own quote (100 USDC → 0.025 WETH in the fixture); with no record there is none, never a guess.
    expect(review.steps[0]!.result).toBe('0.025 WETH'); expect(review.steps[0]!.minimum).toBe('0.024875 WETH');
    const blocked = conversationReview({ ...view(), authorization: { ...view().authorization, key: null } }, reviewNow);
    expect(blocked.canConfirm).toBe(false);
    const unsimulated = view(), noRecord = { ...unsimulated, source: { kind: 'public', state: { busy: false, error: null, retired: false, recoveryOnly: false, available: true, run: null } } as unknown as SimulationSource,
      authorization: { ...unsimulated.authorization, key: null, manifest: null, policy: null } };
    expect(conversationReview(noRecord, reviewNow).steps[0]).toMatchObject({ result: null, minimum: null });
  });
  it('describes a committed change from the stored workflow, keeps unrelated steps, and never commits a change that drops an unnamed step', () => {
    const context = view().context, empty = initialEditor();
    const swap = editorReducer(empty, { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount: '10', slippage: '100', source: 'CHAT', baseRevision: 0 }, context).workflow;
    const [added] = describeChatChange(empty.workflow, swap, context, 'EN');
    expect(added).toMatch(/^Swap added to your workflow: 10 USDC/);
    // Board 16: the network by name only, never its chain id.
    expect(added).not.toMatch(/\(\d+\)/);
    expect(describeChatChange(empty.workflow, swap, context, 'PT')[0]).toMatch(/^Adicionado ao seu fluxo: /);
    const nodeId = swap.nodes.at(-1)!.nodeId;
    const edited = editorReducer({ workflow: swap, error: null }, { type: 'SET_SWAP_AMOUNT', nodeId, amount: '5', source: 'CHAT', baseRevision: swap.revision }, context).workflow;
    // P1-03: an edit is said before → after (Portuguese with its decimal comma).
    expect(describeChatChange(swap, edited, context, 'EN')).toEqual(['Swap: 10 → 5 USDC.']);
    const decimal = editorReducer({ workflow: edited, error: null }, { type: 'SET_SWAP_AMOUNT', nodeId, amount: '0.5', source: 'CHAT', baseRevision: edited.revision }, context).workflow;
    expect(describeChatChange(edited, decimal, context, 'PT')).toEqual(['Trocar: 5 → 0,5 USDC.']);
    const removal = { type: 'REMOVE', nodeId, source: 'CHAT', baseRevision: edited.revision } as const;
    const removed = editorReducer({ workflow: edited, error: null }, removal, context).workflow;
    expect(describeChatChange(edited, removed, context, 'EN')).toEqual(['Swap removed from your workflow. The other steps are unchanged.']);
    expect(lostSteps(edited, removed, removal, context)).toEqual([]);
    // A composition that replaces the workflow would drop the swap the owner did not name: it stays a Canvas proposal.
    const lending = canvasAddCommand('lending', edited.revision, reviewOwner);
    const replaced = editorReducer({ workflow: edited, error: null }, { ...lending, source: 'CHAT' }, context).workflow;
    expect(lostSteps(edited, replaced, { ...lending, source: 'CHAT' }, context)).toEqual(['1. Swap']);
  });
  it('has complete Portuguese copy for every lifecycle message', () => {
    const en = conversationCopy('EN'), pt = conversationCopy('PT');
    expect(Object.keys(pt).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(pt.invalidated).sort()).toEqual(Object.keys(en.invalidated).sort());
    for (const [key, value] of Object.entries(pt)) if (typeof value === 'string') expect(value, key).not.toBe((en as unknown as Record<string, string>)[key]);
    // Projection labels the chat Review shows are translated by the shared catalog.
    for (const label of ['Max spend', 'Max slippage', 'Minimum received', 'Expected output', 'Network cost', 'Provider fees', 'FloFi fee', 'Token approval', 'Valid until']) expect(portuguese[label], label).toBeTruthy();
  });
});

describe('BUILD-FLOFI-CHAT-E2E-FIX-002 chat review additions', () => {
  it('an unapplied Canvas edit is applied or discarded only on an explicit answer', () => {
    for (const yes of ['Apply it', 'apply', 'Yes', 'Aplicar', 'sim']) expect(classifyAnswer(yes, 'RESOLVE_EDIT')).toBe('YES');
    for (const no of ['Discard it', 'discard', 'Descartar', 'No', 'não']) expect(classifyAnswer(no, 'RESOLVE_EDIT')).toBe('NO');
    for (const unclear of ['maybe', 'apply 30 instead', 'make it 5']) expect(classifyAnswer(unclear, 'RESOLVE_EDIT')).toBe('UNCLEAR');
    // BUILD-FLOFI-BETA-CRITICAL-RECOVERY-001: a step-removing chat change is applied or discarded in the chat with the same explicit answers.
    for (const yes of ['Apply it', 'Aplicar']) expect(classifyAnswer(yes, 'RESOLVE_PROPOSAL')).toBe('YES');
    for (const no of ['Discard it', 'Descartar', 'não']) expect(classifyAnswer(no, 'RESOLVE_PROPOSAL')).toBe('NO');
    for (const unclear of ['maybe', 'swap 3 instead']) expect(classifyAnswer(unclear, 'RESOLVE_PROPOSAL')).toBe('UNCLEAR');
    expect(answerLanguage('Descartar', 'EN')).toBe('PT');
  });
  it('sums cost lines exactly per asset (no conversion, no rounding) and counts what it cannot read', () => {
    expect(sumByAsset(['0.0001 ETH', '0.00002 ETH', '0.25 USDC', '1 USDC', 'about 3 dollars'])).toEqual({ sums: ['0.00012 ETH', '1.25 USDC'], unreadable: 1 });
    expect(sumByAsset(['0.1 ETH', '0.2 ETH'])).toEqual({ sums: ['0.3 ETH'], unreadable: 0 });
    expect(sumByAsset([])).toEqual({ sums: [], unreadable: 0 });
  });
});

describe('P0 hotfix (execution continuity): the Assistant reads the whole workflow', () => {
  it('"continue" (no question open) is a request to know where the workflow stands, like Review; a sentence about continuing is not', () => {
    for (const text of ['continue', 'Continue the workflow', 'next step', 'continuar', 'Continuar o fluxo', 'próxima etapa']) expect(lifecycleRequest(text), text).toBe('REVIEW');
    for (const text of ['continue with a swap of 5 USDC', 'continuar com 5 USDC']) expect(lifecycleRequest(text), text).toBeNull();
  });
  it('a sequence step\'s run counts the WHOLE workflow (never the step run\'s own "0 of 1")', () => {
    const v = withRun([{ step: 'approval', state: 'CONFIRMED', txHash: hash('a') }]);
    expect(conversationExecution(v)).toMatchObject({ completed: 0, total: 1 });
    const progress = { completed: 1, total: 2, current: 2, finished: false, attention: false, steps: [
      { number: 1, action: 'Swap', network: 'Arbitrum', phase: 'RECONCILED' as const, text: { key: 'Reconciled', args: [] }, current: false, delivered: '2.5 USDC' },
      { number: 2, action: 'Bridge', network: 'Arbitrum → Base', phase: 'AWAITING_AUTHORIZATION' as const, text: { key: 'Waiting for your authorization', args: [] }, current: true, delivered: null }] };
    const sequence = { total: 2, current: 2, finished: false, issue: null, awaitingDelivery: false, steps: [
      { number: 1, action: 'Swap', amount: null, detail: null, network: 'Arbitrum', state: 'COMPLETED' as const, funding: null, delivered: '2.5 USDC' },
      { number: 2, action: 'Bridge', amount: null, detail: null, network: 'Arbitrum → Base', state: 'CURRENT' as const, funding: null, delivered: null }] };
    expect(conversationExecution({ ...v, sequence, workflowProgress: progress })).toMatchObject({ completed: 1, total: 2, sequenceStep: { current: 2, total: 2, completed: 1 } });
  });
});

describe('BUILD-FLOFI-MAINNET-EXEC-002 (review round 2) re-quote changes', () => {
  it('a fresh quote delivering to another wallet names the destination change, never "the same amounts"', () => {
    const step = (destination: string | null) => ({ number: 1, action: 'Bridge', input: '2 USDC', pair: null, networks: 'Base → Solana', provider: 'Relay', result: '1.99 USDC', resultLabel: 'Expected output',
      minimum: '1.98 USDC', slippage: '0.5%', priceImpact: null, details: [], destination });
    const review = (destination: string | null) => ({ steps: [step(destination)], fees: [] }) as unknown as Parameters<typeof reviewChanges>[0];
    expect(reviewChanges(review('BrDmMFX2tb7nNy5EmSm6DTzCWYCc2NkufZ1MK2PYWDp3'), review('8xYk2PvDDaGkR9ZnAwzXeVGkXzW1sTdQfWw3mVdKk2P')))
      .toEqual([{ label: 'Destination', before: 'BrDmMFX2tb7nNy5EmSm6DTzCWYCc2NkufZ1MK2PYWDp3', after: '8xYk2PvDDaGkR9ZnAwzXeVGkXzW1sTdQfWw3mVdKk2P' }]);
    expect(reviewChanges(review('BrDmMFX2tb7nNy5EmSm6DTzCWYCc2NkufZ1MK2PYWDp3'), review('BrDmMFX2tb7nNy5EmSm6DTzCWYCc2NkufZ1MK2PYWDp3'))).toEqual([]);
  });
});

/**
 * BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (P1-03, §5.6): after a chat edit FloFi names the cards it changed (highlighted) and the
 * other steps whose amount the edit affects (the step spends this step's output: recalculated at the next review).
 */
describe('P1-03: Chat → Canvas synchronization of an applied chat edit', () => {
  const context = reviewFixture().context;
  const swap = (amount: string, editor = initialEditor()) => editorReducer(editor, { type: 'ADD_SWAP', direction: 'USDC_TO_WETH', amount, slippage: '100', source: 'CHAT',
    baseRevision: editor.workflow.revision }, context);
  it('names the changed cards in plan order, and each step whose amount depends on them', () => {
    const one = swap('10'), two = swap('3', one);
    const [first, second] = two.workflow.nodes.filter(node => !node.actionType.startsWith('mock-'));
    const edited = editorReducer(two, { type: 'SET_SWAP_AMOUNT', nodeId: first!.nodeId, amount: '5', source: 'CHAT', baseRevision: two.workflow.revision }, context).workflow;
    expect(chatChangedSteps(two.workflow, edited)).toEqual([first!.nodeId]);
    expect(chatChangedSteps(one.workflow, two.workflow)).toEqual([second!.nodeId]);
    // The editor orders the second swap after the first. It keeps its own values, so nothing is said of it (P05).
    expect(chatChangeDependents(two.workflow, edited, context, 'EN')).toEqual([]);
    const relinked = (workflow: typeof edited, link: 'NONE' | 'OUTPUT') => ({ ...workflow, nodes: workflow.nodes.map(node => node.nodeId !== second!.nodeId ? node
      : link === 'NONE' ? { ...node, dependencies: [] } : { ...node, inputs: [...node.inputs, { name: 'source', kind: 'OUTPUT_REFERENCE' as const, value: { nodeId: first!.nodeId, outputId: 'amount-out' } }] }) }) as typeof edited;
    // Independent steps: nothing else is affected.
    expect(chatChangeDependents(relinked(two.workflow, 'NONE'), relinked(edited, 'NONE'), context, 'EN')).toEqual([]);
    // A step that spends the edited step's output is an enforceable financial dependency, recalculated at the next review.
    const spends = 'Step 2 (Swap) uses this step’s output, so its amount is recalculated at the next review.';
    expect(chatChangeDependents(relinked(two.workflow, 'OUTPUT'), relinked(edited, 'OUTPUT'), context, 'EN')).toEqual([spends]);
    // A sequence step funded by the edited step's delivery is a financial dependency too.
    expect(chatChangeDependents(relinked(two.workflow, 'NONE'), relinked(edited, 'NONE'), context, 'EN', new Map([[second!.nodeId, [first!.nodeId]]]))).toEqual([spends]);
  });
  it('the Batch Payment answers: "Add a recipient" asks who and how much; "revisar o pagamento" reviews', () => {
    expect(lifecycleRequest('Add a recipient')).toBe('ADD_RECIPIENT');
    expect(lifecycleRequest('Adicionar destinatário')).toBe('ADD_RECIPIENT');
    expect(lifecycleRequest('revisar o pagamento')).toBe('REVIEW');
    expect(lifecycleRequest('Review the payment')).toBe('REVIEW');
  });
});

it('BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: a step that is done while a bridge before it settles is no result yet: nothing is completed, edited or started over', () => {
  const v = withRun([{ step: 'approval', state: 'CONFIRMED', txHash: hash('a') }]), done = { ...v.progress!, state: 'complete' as const, label: 'Execution confirmed', message: 'All workflow actions are confirmed in the current execution record.' };
  expect(isFinalExecutionResult(done)).toBe(true);
  const settling = whileBridgeSettles(done, false);
  expect(isFinalExecutionResult(settling)).toBe(false);
  expect(projectExecutionResult(settling)).toBeNull();
  expect(conversationPhase({ ...v, progress: settling }, null, false, reviewNow)).toBe('RECONCILING');
  expect(settling).toMatchObject({ runKey: done.runKey, label: 'Delivered · awaiting final confirmation', message: 'Nothing else to sign.' });
  expect(whileBridgeSettles(done, true).message).toBe('The next step starts once the network confirms it.');
  for (const text of [settling.label, settling.message, whileBridgeSettles(done, true).message]) expect(portuguese[text]).toBeTruthy();
});

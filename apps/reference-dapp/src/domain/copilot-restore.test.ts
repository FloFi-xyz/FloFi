// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-CONVERSATION-HISTORY-001: FloFi's open authoring question can be kept with a conversation and reopened on another page or device. It
// comes back unbound, answers nothing until it is bound again to EXACTLY the context it was asked in (the same plan, revision and content, no pending
// proposal, the same wallets), and is then answered exactly as if it had never left. A question asked against a pending proposal is never kept.
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseArbitrumTokenList, toChecksumAddress } from '@defi-workflow-engine/action-registry';
import { registerNetworkCatalog } from './asset-catalogs';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { copilotBinding, rebindCopilot, restorableCopilot, restoredCopilot, snapshotOf, UNBOUND_SNAPSHOT } from './copilot-conversation';
import { SEND_DESTINATION_QUESTION } from './send-destination';
import { validateSavedWorkflow } from './saved-workflow';

const MIXED = toChecksumAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed');
const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
beforeAll(() => {
  const bytes = readFileSync(new URL('../../../../packages/action-registry/test/fixtures/arbitrum-token-list-fixture.json', import.meta.url), 'utf8');
  registerNetworkCatalog(parseArbitrumTokenList(bytes, '2026-10-11T22:06:20.000Z'));
});
/** A session where FloFi asked "which wallet?" for a Send (its open authoring question). */
function asked() {
  const session = new CopilotSession(['swap 1 USDC to WETH on Arbitrum One']);
  const ask = session.say('Please send 5 USDC on Arbitrum', intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC', amount: '5' })))!;
  expect(ask).toMatchObject({ kind: 'CLARIFICATION', text: SEND_DESTINATION_QUESTION });
  expect(session.state.draft).not.toBeNull();
  return session;
}
/** The same plan and wallet on another page: a restored copy of the plan (another object, the same content). */
function elsewhere(from: CopilotSession) {
  const session = new CopilotSession(validateSavedWorkflow(roundTrip(from.workflow)) as unknown as CopilotSession['workflow'], from.wallet);
  session.walletChainId = from.walletChainId;
  return session;
}
const answer = (session: CopilotSession) => session.say(MIXED, intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC', amount: '5', recipient: MIXED })))!;

describe('restoring FloFi\'s open authoring question', () => {
  it('keeps the request as plain data and its binding; a restored plan (another object, the same content) has the same binding', () => {
    const session = asked(), saved = restorableCopilot(session.state)!;
    expect(saved).toMatchObject({ format: 'flofi.copilot-question.v1', bound: { workflowId: session.workflow.workflowId, revision: session.workflow.revision } });
    expect(roundTrip(saved)).toEqual(saved);
    expect(saved.state.referents).toEqual([]);
    expect(saved.state.draft).not.toHaveProperty('snapshot');
    expect(copilotBinding(snapshotOf(elsewhere(session).env()))).toEqual(saved.bound);
  });

  it('answers nothing while unbound (stale), and exactly as before once bound to the same plan and wallet', () => {
    const original = asked(), saved = roundTrip(restorableCopilot(original.state)!);
    const expected = answer(original);
    expect(expected).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER', input: { recipient: MIXED.toLowerCase() } } });

    // Unbound: an answer is refused as stale — never applied to a context it was not asked in.
    const unbound = elsewhere(asked()), read = restoredCopilot(saved)!;
    expect(read.state.draft!.snapshot).toBe(UNBOUND_SNAPSHOT);
    unbound.state = read.state;
    const stale = unbound.say(MIXED);
    expect(stale).toMatchObject({ kind: 'FAILED', code: 'COPILOT_CONTEXT_CHANGED' });
    expect(stale?.command).toBeUndefined();

    // Bound to the same plan, revision, content and wallet: answered exactly as on the page that asked.
    const restored = elsewhere(original);
    const again = restoredCopilot(saved)!;
    const bound = rebindCopilot(again.state, again.bound, snapshotOf(restored.env()))!;
    expect(bound).not.toBeNull();
    restored.state = bound;
    const reply = answer(restored);
    expect(reply).toMatchObject({ kind: 'PROPOSAL', sentence: expected.sentence, command: expected.command });
  });

  it('never binds to another wallet, network, plan revision or plan content, or while a proposal is pending', () => {
    const session = asked(), saved = restorableCopilot(session.state)!, read = restoredCopilot(roundTrip(saved))!;
    const other = elsewhere(session);
    expect(rebindCopilot(read.state, read.bound, { ...snapshotOf(other.env()), wallet: '0x' + '9'.repeat(40) })).toBeNull();
    expect(rebindCopilot(read.state, read.bound, { ...snapshotOf(other.env()), walletChainId: 'eip155:1' })).toBeNull();
    expect(rebindCopilot(read.state, read.bound, { ...snapshotOf(other.env()), pending: {} })).toBeNull();
    expect(rebindCopilot(read.state, read.bound, { ...snapshotOf(other.env()), workflow: { ...other.workflow, revision: other.workflow.revision + 1 } })).toBeNull();
    const changed = roundTrip(other.workflow) as typeof other.workflow & { nodes: { inputs: unknown[] }[] };
    (changed.nodes[0] as unknown as { nodeId: string }).nodeId = 'node-changed';
    expect(rebindCopilot(read.state, read.bound, { ...snapshotOf(other.env()), workflow: changed })).toBeNull();
    // A question asked while a proposal was pending is not kept (the proposal is not).
    const pending = asked();
    pending.state = { ...pending.state, draft: { ...pending.state.draft!, snapshot: { ...pending.state.draft!.snapshot, pending: {} } } };
    expect(restorableCopilot(pending.state)).toBeNull();
    // Nothing to keep without an open question; a malformed record reads as nothing.
    expect(restorableCopilot(new CopilotSession().state)).toBeNull();
    for (const bad of [null, {}, { format: 'flofi.copilot-question.v1', state: {}, bound: {} }, { ...saved, format: 'other' },
      { ...saved, state: { ...saved.state, transcript: [{ role: 'system', text: 'x' }] } }]) expect(restoredCopilot(bad)).toBeNull();
  });
});

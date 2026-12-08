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
import { validateSavedWorkflow } from './saved-workflow';
import type { SavedRecipient } from './saved-recipients';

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
  // Build 005 (intentional): the chat's destination question names the network whose address it needs.
  expect(ask).toMatchObject({ kind: 'CLARIFICATION', text: 'Which Arbitrum One wallet should I send it to? Paste its full address.' });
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
  it('final review (TRANSFER-PAYMENTS-1): is not kept once the conversation names a saved recipient no turn masked', () => {
    const session = asked();
    const dayane: SavedRecipient = { id: 'rcp_dayane', label: 'Dayane', address: MIXED, ecosystem: 'EVM', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };
    const other: SavedRecipient = { ...dayane, id: 'rcp_other', label: 'Bruno', address: toChecksumAddress('0x1111111111111111111111111111111111111111') };
    // A local turn (a batch edit, an answer here) adds the person's words to the transcript without masking them.
    const named = { ...session.state, transcript: [...session.state.transcript, { role: 'user' as const, text: 'remova a Dayane' }] };
    expect(restorableCopilot(named, [dayane])).toBeNull();
    expect(restorableCopilot({ ...session.state, segment: [...session.state.segment, `send it to ${MIXED.toLowerCase()}`] }, [dayane])).toBeNull();
    // Kept as before when no saved recipient is named (or the list is not known on this page).
    expect(restorableCopilot(named, [other])).not.toBeNull();
    expect(restorableCopilot(named, [])).not.toBeNull();
    expect(restorableCopilot(session.state, [dayane])).not.toBeNull();
  });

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

// Final chat review (2026-12-06): what a kept question may still carry, and what is read again before it comes back.
describe('restoring FloFi\'s open authoring question: least data and a fresh read (review CHAT-6, CHAT-7, CHAT-13)', () => {
  const ANA = '0x3333333333333333333333333333333333333333';
  const saved = (label: string, address: string): SavedRecipient =>
    ({ id: `rcp_${'a'.repeat(26)}`, label, address, ecosystem: 'EVM', createdAt: '2026-11-15T12:00:00.000Z', updatedAt: '2026-11-15T12:00:00.000Z' });
  /** A kept record of `asked()` with its draft changed. */
  const keptWith = (patch: Record<string, unknown>) => {
    const record = roundTrip(restorableCopilot(asked().state)!);
    return { ...record, state: { ...record.state, draft: { ...record.state.draft as unknown as Record<string, unknown>, ...patch } } };
  };
  it('CHAT-6: never keeps a question of a conversation that masked a saved recipient\'s name, nor reads back one that carries masks', () => {
    const session = new CopilotSession(['swap 1 USDC to WETH on Arbitrum One']);
    session.recipients = [saved('Ana', ANA)];
    const ask = session.say('Please send USDC on Arbitrum to Ana', intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC', amount: null })))!;
    expect(ask.kind).toBe('CLARIFICATION');
    expect(session.state.draft).not.toBeNull();
    expect(session.state.recipientMasks?.map(mask => mask.label)).toEqual(['Ana']);
    expect(restorableCopilot(session.state)).toBeNull();
    // A record that still carries masks (written by another version) does not come back without them; an empty list changes nothing.
    const record = roundTrip(restorableCopilot(asked().state)!);
    expect(restoredCopilot({ ...record, state: { ...record.state, recipientMasks: [saved('Ana', ANA)] } })).toBeNull();
    expect(restoredCopilot({ ...record, state: { ...record.state, recipientMasks: [] } })).not.toBeNull();
  });
  it('CHAT-13: never keeps the failure count (it only feeds a learning signal), on either side', () => {
    const session = asked();
    session.state = { ...session.state, failures: 1 };
    const record = roundTrip(restorableCopilot(session.state)!);
    expect(record.state).not.toHaveProperty('failures');
    expect(restoredCopilot({ ...record, state: { ...record.state, failures: 1 } })!.state.failures).toBeUndefined();
  });
  it('CHAT-7: reads the intent again with the model contract, and never an answer that points at a pending or earlier proposal', () => {
    expect(restoredCopilot(keptWith({}))).not.toBeNull();
    // Another version's intent, or a malformed one, is dropped (never half-read by the panel or the next turn).
    expect(restoredCopilot(keptWith({ intent: { kind: 'ACTION' } }))).toBeNull();
    expect(restoredCopilot(keptWith({ intent: { ...intent.action(act.transfer({ network: 'ARBITRUM', asset: 'USDC' })), action: { type: 'TELEPORT' } } }))).toBeNull();
    // What the request already settled, or an answer button, points only at one of the plan's own steps.
    const step = { nodeId: 'node-001' };
    for (const source of ['PENDING', 'REFERENT']) {
      expect(restoredCopilot(keptWith({ extras: { target: { source, step, command: {} } } }))).toBeNull();
      expect(restoredCopilot(keptWith({ options: [{ label: 'Yes', fill: { kind: 'EXTRAS', extras: { target: { source, step } } } }] }))).toBeNull();
      expect(restoredCopilot(keptWith({ options: [{ label: 'Yes', fill: { kind: 'TARGET', target: { source, step } } }] }))).toBeNull();
    }
    expect(restoredCopilot(keptWith({ extras: { target: { source: 'NODE', step } }, options: [{ label: 'Yes', fill: { kind: 'TARGET', target: { source: 'NODE', step } } }] })))
      .not.toBeNull();
    expect(restoredCopilot(keptWith({ options: [{ label: 'Base', fill: { kind: 'ACTION', patch: 'BASE' } }] }))).toBeNull();
  });
});

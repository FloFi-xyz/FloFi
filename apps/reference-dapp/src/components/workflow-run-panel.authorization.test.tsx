// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UFA-006 (P04): on /approve a group that became worse than what was agreed reaches no wallet before its owner agreed to that too. */
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorizationTerms, TermChange } from '../domain/authorization-terms';
import type { WorkflowRunClaim } from '../platform/workflow-run-approvals';
import { HookHarness } from '../test-utils/hook-harness';

vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', t: (key: string, ...args: string[]) => key.replace(/\{(\d+)\}/g, (_, i: string) => args[Number(i)] ?? '') }) }));
const server = vi.hoisted(() => ({ prepare: vi.fn(), renew: vi.fn(), authorize: vi.fn() }));
const wallet = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../app/approve-action', () => ({ prepareUserFundedGroup: server.prepare, renewUserFundedGroup: server.renew, authorizeUserFundedGroup: server.authorize, reportUserFundedBatch: async () => ({ ok: true, value: 'DONE' }) }));
vi.mock('./user-funded-browser', () => ({ evmWalletKind: () => 'INJECTED', batchHandout: () => undefined, batchSponsorshipOf: () => null, keepBatchHandout: () => undefined, sendWalletBatch: wallet.send, walletBatchHashes: async (id: string) => { if (id !== 'answered') throw new Error('EIP5792_UNKNOWN_BUNDLE_ID'); return { hashes: ['0x1'], failed: false }; }, walletProfile: async () => ({}), isCirclePaid: () => false }));
vi.mock('../wallet/evm-discovery', () => ({ chosenEvmProvider: () => null, injected: () => null }));
vi.mock('./delegation-browser', () => ({ signWorkflowGrant: vi.fn() }));
vi.mock('../state/jupiter-store', () => ({ useOptionalJupiter: () => null }));
vi.mock('../state/settlement-sync', () => ({ useVisiblePoll: () => undefined }));
vi.mock('../accounts/privy-context', async original => ({ ...await original<object>(), floFiSignerIssue: () => null }));
const { WorkflowRunPanel } = await import('./workflow-run-panel'), { AuthorizationChanges } = await import('./authorization-changes');

const APPROVAL = `apr_${'a'.repeat(26)}`, OWNER = '0x1111111111111111111111111111111111111111', TERMS = { format: 'flofi.authorization-terms.v1' } as AuthorizationTerms, CHANGES: readonly TermChange[] = [{ step: 1, through: 1, kind: 'MINIMUM', agreed: '200', now: '190', asset: 'base:native', symbol: 'ETH', decimals: 18 }];
const group = { index: 0, chain: 'eip155:8453', strategy: 'EVM_WALLET_BATCH', signing: 'UPFRONT', steps: [0, 1], state: 'PLANNED', awaitsDelivery: null, code: null, validUntil: null, feePayer: OWNER, maxFee: null, gasPaid: null, submissions: [], batchId: null, signed: false, planned: null };
const claim = (run: object) => ({ step: null, stepWallet: null, terms: TERMS, run: { workflowRunId: `wfr_${'a'.repeat(26)}`, approvalId: APPROVAL, state: 'RUNNING', mode: 'USER_FUNDED', stepCount: 2, currentStep: 0, code: null, expiresAt: '2026-12-29T00:00:00.000Z', steps: [0, 1].map(index => ({ index, action: 'swap', state: 'PENDING', outcome: null })), nextAction: 'OWNER_SIGNS_GROUP', groups: [group], ...run },
  plan: { stepCount: 2, confirmEachStep: { available: true, reason: null, walletConfirmationsAtLeast: 2, walletNamespaces: ['eip155'] }, delegatedSingleAuthorization: { available: false, reason: 'EXECUTOR_FUNDED_GAS_RETIRED', walletSignatures: 0 }, userFunded: { available: true, reason: null, groups: [{ index: 0, chain: 'eip155:8453', stepFrom: 0, stepTo: 1, strategy: 'EVM_WALLET_BATCH', signing: 'UPFRONT', awaitsDelivery: null, setup: [] }], interactions: null, wallets: 'REPORTED' }, notes: [] } }) as unknown as WorkflowRunClaim;
const ready = (id: string, changes?: readonly TermChange[]) => ({ ok: true, value: { feePayer: OWNER, handout: null, ...changes ? { changes, prepared: { kind: 'AUTHORIZATION_RENEWAL_REQUIRED' } } : { prepared: { kind: 'EVM_WALLET_BATCH', request: { id, calls: [] } } } } });

type Node = ReactElement<{ readonly children?: unknown; readonly onClick?: () => void; readonly onAnswer?: (agreed: boolean) => void; readonly className?: string }>;
const nodes = (value: unknown): readonly Node[] => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === 'object' && 'props' in value ? [value as Node, ...nodes((value as Node).props.children)] : [];
const text = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) : Array.isArray(value) ? value.map(text).join('') : value && typeof value === 'object' && 'props' in value ? text((value as Node).props.children) : '';
function panel(run: WorkflowRunClaim) {
  const host = new HookHarness(), onProposal = vi.fn(), onError = vi.fn(), draw = () => nodes(host.render(() => WorkflowRunPanel({ claim: run, approvalId: APPROVAL, secret: null, onProposal, onError })));
  return { onProposal, onError, draw, press: (label: string) => draw().find(node => node.type === 'button' && text(node.props.children) === label)!.props.onClick!(), changes: () => draw().find(node => node.type === AuthorizationChanges) ?? null };
}
beforeEach(() => { const store = new Map<string, string>(); vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) }); for (const f of [...Object.values(server), wallet.send]) f.mockReset(); wallet.send.mockImplementation(async (_request: unknown, onSending: () => void) => { onSending(); return 'answered'; }); server.authorize.mockResolvedValue({ ok: true, value: 'SIGNED' }); });

describe('a run its owner already agreed to', () => {
  it('asks the wallet only after what became worse was agreed to, for what was prepared then', async () => {
    server.prepare.mockResolvedValue(ready('first', CHANGES)); server.renew.mockResolvedValueOnce(ready('again', [{ ...CHANGES[0]!, now: '180' }])).mockResolvedValueOnce(ready('last'));
    const p = panel(claim({})); p.press('Authorize Steps 1–2 now'); await vi.waitFor(() => expect(p.changes()).not.toBeNull()); expect(p.changes()!.props).toMatchObject({ changes: CHANGES }); expect(wallet.send).not.toHaveBeenCalled(); expect(server.renew).not.toHaveBeenCalled();
    p.changes()!.props.onAnswer!(true); await vi.waitFor(() => expect(p.changes()?.props).toMatchObject({ changes: [{ now: '180' }] })); expect(server.renew).toHaveBeenLastCalledWith(APPROVAL, 0, CHANGES, undefined, 'INJECTED'); expect(wallet.send).not.toHaveBeenCalled();
    p.changes()!.props.onAnswer!(true); await vi.waitFor(() => expect(wallet.send).toHaveBeenCalledTimes(1)); expect(wallet.send.mock.calls[0]![0]).toMatchObject({ id: 'last' }); expect(server.renew).toHaveBeenCalledTimes(2); expect(p.changes()).toBeNull();
  });
  it('asks nothing of a wallet when they do not agree', async () => {
    server.prepare.mockResolvedValue(ready('first', CHANGES)); const p = panel(claim({})); p.press('Authorize Steps 1–2 now'); await vi.waitFor(() => expect(p.changes()).not.toBeNull()); p.changes()!.props.onAnswer!(false);
    await vi.waitFor(() => expect(p.onError).toHaveBeenCalledWith('AUTHORIZATION_NOT_RENEWED')); expect(server.renew).not.toHaveBeenCalled(); expect(wallet.send).not.toHaveBeenCalled(); expect(p.changes()).toBeNull();
  });
});

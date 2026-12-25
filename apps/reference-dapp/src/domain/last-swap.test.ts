// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-010 (P10): "repeat my last swap". What FloFi reads of the person's own activity, what its button says, and the exact request that button stands for.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { setActiveNetworkScope } from './network-scope';
import { createCryptoActionNode } from './crypto-action-picker';
import { parseLocalCommand } from './commands';
import { emptyWorkflow } from './initial-workflow';
import { createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import type { DashboardRun, DashboardRunDetail, DashboardSnapshot } from '../lib/dashboard/types';
import { readLastSwap, swapButton, swapButtonRequest, swapOfRecord } from './last-swap';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });
const OWNER = '0x' + 'a1'.repeat(20), AT = '2026-12-20T12:00:00.000Z';
const workflow = (network: string, from: string, to: string, amount: string) => ({ ...emptyWorkflow('workflow-1'), nodes: [createCryptoActionNode('node-001', { selection: { action: 'swap', network, from, to }, amount, slippage: '50' })] });
const run = (patch: Partial<DashboardRun> = {}): DashboardRun => ({ runId: 'base-swap-1', workflowId: 'workflow-1', flow: 'base-swap', status: 'RECONCILED', provenance: 'PUBLIC_MAINNET', ownerAccount: OWNER, errorCode: null, needsObservation: false,
  attentionRequired: false, hasEvidence: true, createdAt: AT, updatedAt: AT, ...patch });
const page = (runs: DashboardRun[], next: string | null = null): DashboardSnapshot => ({ connection: 'CONNECTED', account: OWNER, runs, hasMore: next !== null, next });
const io = (pages: readonly (DashboardSnapshot | Error)[], record: unknown = null) => { const left = [...pages]; return { snapshot: vi.fn(async () => { const answer = left.shift()!; if (answer instanceof Error) throw answer; return answer; }),
  detail: vi.fn(async () => ({ connection: 'CONNECTED' as const, account: OWNER, detail: { run: run(), attempts: [], evidence: [], record, evidenceUnavailable: false, recordUnavailable: record === null } as DashboardRunDetail })) }; };

describe('the last swap of a wallet', () => {
  it.each([['Base', 'USDC', 'ETH', '10'], ['Base', 'USDC', 'WETH', '2.5'], ['Arbitrum One', 'USDC', 'WETH', '1'], ['Solana', 'SOL', 'USDC', '0.5']])('on %s: its button asks for exactly the same swap (%s to %s, %s), in either language', (network, from, to, amount) => {
    const record = { review: { workflow: workflow(network, from, to, amount) } }, made = swapOfRecord(record)!; expect(made).toEqual({ network, from, to, amount });
    expect(swapOfRecord({ workflow: record.review.workflow })).toEqual(made);
    const context = createBaseSepoliaReviewContext(), asked = (['EN', 'PT'] as const).map(language => parseLocalCommand(swapButtonRequest(swapButton(made, language))!, emptyWorkflow('workflow-2'), context, OWNER));
    expect(asked[0]).toEqual(asked[1]); expect(JSON.stringify(asked[0])).toContain(`"${amount}"`);
    expect(swapButton(made, 'PT')).toBe(`Trocar ${amount.replace('.', ',')} ${from} por ${to} na ${network} de novo`);
  });
  it('only FloFi\'s own button is one: nothing a person could mean otherwise is turned into a request', () => {
    for (const other of ['repete o último swap', 'Trocar 10 USDC por ETH na Base', 'Swap all USDC to ETH on Base again', 'Trocar 10 USDC por ETH na Base de novo, mas com 20', 'Trocar 10 USDC por ETH na Marte de novo']) expect(swapButtonRequest(other), other).toBeNull();
    for (const record of [null, {}, { workflow: { workflowId: 'w', nodes: [], resourceEdges: [] } }, { review: { workflow: { workflowId: 'w', nodes: [{ nodeId: 'n', actionType: 'asset.transfer' }], resourceEdges: [] } } }]) expect(swapOfRecord(record)).toBeNull();
  });
  it('is the newest one that ended: a refused, a pending or another kind of run is none of it', async () => {
    const record = { workflow: workflow('Base', 'USDC', 'ETH', '10') }, reads = io([page([run({ runId: 'send', flow: 'base-mainnet-transfer' }), run({ runId: 'refused', status: 'REJECTED', hasEvidence: false }), run({ runId: 'done' }), run({ runId: 'older' })])], record);
    expect(await readLastSwap(OWNER, new Set(), reads)).toEqual({ kind: 'MADE', swap: { network: 'Base', from: 'USDC', to: 'ETH', amount: '10' }, at: AT }); expect(reads.detail).toHaveBeenCalledExactlyOnceWith(OWNER, 'done');
  });
  it('says none only when the whole activity was read, and that it could not read it when it could not', async () => {
    expect(await readLastSwap(OWNER, new Set(), io([page([])]))).toEqual({ kind: 'NONE' });
    expect(await readLastSwap(OWNER, new Set(), io([page([run({ flow: 'base-aave' })], 'more'), page([])]))).toEqual({ kind: 'NONE' });
    expect(await readLastSwap(OWNER, new Set(), io(Array.from({ length: 9 }, () => page([run({ flow: 'base-aave' })], 'more'))))).toEqual({ kind: 'UNREAD' });
    for (const broken of [new Error('DASHBOARD_READ_UNAVAILABLE'), { ...page([]), connection: 'SIGN_IN_REQUIRED' as const }]) expect(await readLastSwap(OWNER, new Set(), io([broken]))).toEqual({ kind: 'UNREAD' });
  });
  it('a run whose record holds no amounts is repeated from its saved plan, or said to be one FloFi cannot read back', async () => {
    const grouped = run({ runId: 'wfr_' + 'a'.repeat(20), workflowId: 'workflow-7', status: 'COMPLETED' });
    expect(await readLastSwap(OWNER, new Set(['workflow-7']), io([page([grouped])]))).toEqual({ kind: 'PLAN', planId: 'workflow-7', at: AT });
    expect(await readLastSwap(OWNER, new Set(), io([page([grouped])]))).toEqual({ kind: 'UNREADABLE', at: AT });
  });
});

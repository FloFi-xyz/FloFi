// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001: the API coordinators' fee planner never charges a step of an open workflow run on its own (the owner runs
 * that step through the same flow: its workflow decides, and its input may be an earlier step's output). Pure; nothing signed or sent.
 */
import { describe, expect, it } from 'vitest';
import { createSolanaTransferNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { semanticWorkflowHash } from '../src/engine/strategy-engine';
import { lazyIntegratedFeePlanner } from './integrated-fee';

const ENV = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'flofi-finance/2026-11',
  FLOFI_PLATFORM_FEE_TREASURY_EVM: '0x52908400098527886E0F7030069857D2E4169EE7', FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' };
const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'w', revision: 1, resourceEdges: [],
  nodes: [createSolanaTransferNode('node-002', { chain: SOLANA_MAINNET_TRANSFER.chain, amount: '100000000', recipient: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
    token: { mint: SOLANA_MAINNET_TOKENS.USDC.mint, decimals: 6, program: 'spl-token' } })] };

describe('the API fee planner and workflow steps', () => {
  it('a direct execution is charged; a step an open workflow run expects in this flow is not; an unknown answer is never charged', async () => {
    const asked: string[] = [];
    const direct = lazyIntegratedFeePlanner(ENV, async hash => { asked.push(hash); return false; });
    expect(await direct(workflow)).toMatchObject({ kind: 'COLLECT', line: { fee: '800000' } });
    // The step is matched exactly as the workflow observes it: by the reviewed workflow's own hash.
    expect(asked).toEqual([semanticWorkflowHash(workflow as never)]);
    expect(await lazyIntegratedFeePlanner(ENV, async () => true)(workflow)).toEqual({ kind: 'NOT_COLLECTED', code: 'PLATFORM_FEE_NOT_ONE_TRANSACTION',
      line: expect.objectContaining({ fee: '800000' }) });
    expect(await lazyIntegratedFeePlanner(ENV, async () => { throw new Error('DATABASE_UNAVAILABLE'); })(workflow)).toMatchObject({ kind: 'NOT_COLLECTED' });
    // Collection off: the step question is never even asked.
    let questions = 0;
    expect(await lazyIntegratedFeePlanner({ ...ENV, FLOFI_PLATFORM_FEE_COLLECTION: 'off' }, async () => { questions++; return false; })(workflow))
      .toMatchObject({ kind: 'INACTIVE' });
    expect(questions).toBe(0);
  });
});

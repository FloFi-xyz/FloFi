// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { createBitcoinTransferNode, createNativeTransferNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createBaseSepoliaReviewContext, lintWorkflow, validateAuthoringWorkflow } from '../src/index.js';

type Node = SemanticWorkflow['nodes'][number];
const context = createBaseSepoliaReviewContext();
const workflow = (nodes: Node[]): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'w', revision: 1, nodes, resourceEdges: [] });
const btc = createBitcoinTransferNode('send-btc', { amountSats: '250000', recipient: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' });

describe('BUILD-BITCOIN-WALLET-003 native BTC transfer validation', () => {
  it('accepts one isolated native BTC transfer and lints it without an EVM or Solana profile', () => {
    const w = workflow([btc]);
    expect(validateAuthoringWorkflow(w, context)).toEqual(w);
    // Nothing about the transaction is known before the flow's Simulate: the workflow is never executable from the declaration alone.
    expect(lintWorkflow(w, context)).toMatchObject({ revision: 1, executable: false, findings: [] });
  });
  it('refuses a Bitcoin transfer composed with any other financial step', () => {
    const other = createNativeTransferNode('eth', { chain: 'eip155:46630', amount: '1', recipient: 'CONNECTED_OWNER' });
    expect(() => validateAuthoringWorkflow(workflow([btc, other]), context)).toThrow('BITCOIN_TRANSFER_ISOLATED_ONLY');
    expect(() => validateAuthoringWorkflow(workflow([{ ...btc, dependencies: ['x'] }]), context)).toThrow();
  });
});

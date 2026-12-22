// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INTEGRATED-FEE-UX-POLISH-001 (WS01): the Solana transfer coordinator with the integrated FloFi platform fee, on the deterministic MOCKED
 * cluster (disposable keys; nothing reaches a public network). The server's own plan decides the leg (treasury from trusted configuration, amount
 * from the canonical policy); the Review carries it in the exact bytes; begin re-checks it against the CURRENT plan (kill switch, treasury, policy);
 * one owner signature lands the transfer and the fee together; the reconciled record is the only proof of collection.
 */
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMockedSolanaTransferChain, createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { createSolanaTransferNode, type SemanticWorkflow, type SolanaTransferToken } from '@defi-workflow-engine/workflow-contracts';
import { createSolanaTransferService } from './solana-transfer-service';
import { collectedFeeOf, integratedFeePlan, reviewedFeeLeg } from '../platform-fee/integrated';
import { parseSigningRequest, resolveManagedSigning } from './managed-signing';

const USDC = SOLANA_MAINNET_TOKENS.USDC, usdc: SolanaTransferToken = { mint: USDC.mint, decimals: 6, program: 'spl-token' };
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const workflow = (recipient: string, amount: string, token: SolanaTransferToken | null = usdc): SemanticWorkflow => ({ schemaVersion: '1.0.0', workflowId: 'workflow-transfer',
  revision: 1, resourceEdges: [], nodes: [createSolanaTransferNode('node-002', { chain: SOLANA_MAINNET_TRANSFER.chain, amount, recipient, token })] });

async function setup(options: { treasuryToken?: boolean } = {}) {
  const chain = createMockedSolanaTransferChain({}), wallet = createMockedSolanaWallet(), recipient = createMockedSolanaWallet().owner, treasury = createMockedSolanaWallet().owner;
  chain.fundWallet(wallet.owner, 2_000_000_000n); chain.fundWallet(recipient, 3_000_000n); chain.fundWallet(treasury, 1_000_000_000n); chain.createMint(USDC.mint, { decimals: 6 });
  chain.fundToken(wallet.owner, USDC.mint, 200_000_000n);
  if (options.treasuryToken !== false) chain.fundToken(treasury, USDC.mint, 0n);
  const env: Record<string, string | undefined> = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-30T00:00:00Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on',
    FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'flofi-finance/2026-11', FLOFI_PLATFORM_FEE_TREASURY_EVM: '0x52908400098527886E0F7030069857D2E4169EE7',
    FLOFI_PLATFORM_FEE_TREASURY_SOLANA: treasury };
  const clock = { now: NOW };
  const dir = await mkdtemp(join(tmpdir(), 'flofi-solana-transfer-fee-'));
  // The plan reads the environment AND the clock at the moment it is asked (Simulate, then again at begin).
  const service = createSolanaTransferService({ profile: SOLANA_MAINNET_TRANSFER, rpc: chain.rpc, journalDir: dir, provenance: 'MOCKED', executionEnabled: true,
    now: () => clock.now, feePlan: async wf => integratedFeePlan(env, wf as never, { supported: true, now: clock.now }) });
  return { chain, wallet, recipient, treasury, env, service };
}
type Setup = Awaited<ReturnType<typeof setup>>;
async function reviewed(s: Setup, wf: SemanticWorkflow) {
  const simulated = await s.service.simulate(wf, s.wallet.owner);
  return s.service.review(simulated.id, simulated.review.commitment, wf);
}
/** BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P08): what FloFi Wallet's confirmation says for the run's prepared transaction, from its server gate. */
async function floFiWallet(s: Setup, id: string, transaction: string) {
  const parsed = parseSigningRequest({ op: 'solana_sign_transaction', address: s.wallet.owner, chain: 'solana:mainnet', transaction, signing: { flow: 'solana-transfer', runId: id } })!;
  const result = await resolveManagedSigning(parsed.context, parsed.request, { load: async () => s.service.load(id), managed: (_ecosystem, address) => address === s.wallet.owner, now: () => NOW });
  return result.ok ? Object.fromEntries(result.value.summary.lines.map(line => [line.label, line.value])) : result.code;
}
async function execute(s: Setup, id: string, wf: SemanticWorkflow) {
  const begun = await s.service.begin(id, s.wallet.owner, wf);
  await s.service.submit(id, s.wallet.sign(begun.unsignedTransaction));
  return s.service.observe(id);
}

describe('Solana transfer with the integrated FloFi platform fee (server plan, one signature)', () => {
  it('collects 0.80% on top inside the transfer: the recipient receives exactly the amount and the record proves the collection', async () => {
    const s = await setup(), wf = workflow(s.recipient, '100000000');
    const record = await reviewed(s, wf);
    expect(record.review.platformFee).toMatchObject({ treasury: s.treasury, amount: '800000', policyId: 'flofi-platform-fee/v3-80bps-integrated' });
    expect(record.platformFeeNotCollected).toBeUndefined();
    const begun = await s.service.begin(record.id, s.wallet.owner, wf);
    expect(await floFiWallet(s, record.id, begun.unsignedTransaction)).toMatchObject({ 'You send': '100 USDC', 'FloFi fee': '0.8 USDC', Recipient: s.recipient });
    await s.service.submit(record.id, s.wallet.sign(begun.unsignedTransaction));
    const done = await s.service.observe(record.id);
    expect([done.verdict, done.error]).toEqual(['RECONCILED', null]);
    expect(reviewedFeeLeg(done)).toEqual({ policyId: 'flofi-platform-fee/v3-80bps-integrated', treasury: s.treasury, amount: '800000' });
    expect(collectedFeeOf(done)).toEqual({ treasury: s.treasury, amount: '800000', transaction: done.attempt!.signature });
    expect(s.chain.state.current.tokens.get(s.chain.ata(s.recipient, USDC.mint))?.amount).toBe(100_000_000n);
    expect(s.chain.state.current.tokens.get(s.chain.ata(s.treasury, USDC.mint))?.amount).toBe(800_000n);
    expect(s.chain.state.current.tokens.get(s.chain.ata(s.wallet.owner, USDC.mint))?.amount).toBe(99_200_000n);
  });
  it('kill switch after Review: begin refuses before the wallet is asked; a fresh Simulate carries no leg and says the fee is not charged', async () => {
    const s = await setup(), wf = workflow(s.recipient, '100000000');
    const record = await reviewed(s, wf);
    s.env.FLOFI_PLATFORM_FEE_COLLECTION = 'off';
    await expect(s.service.begin(record.id, s.wallet.owner, wf)).rejects.toThrow('PLATFORM_FEE_CHANGED_SIMULATE_AGAIN');
    expect((await s.service.load(record.id)).attempt).toBeNull();
    const fresh = await reviewed(s, wf);
    expect(fresh.review.platformFee).toBeUndefined();
    expect((await execute(s, fresh.id, wf)).verdict).toBe('RECONCILED');
    expect(s.chain.state.current.tokens.get(s.chain.ata(s.treasury, USDC.mint))?.amount).toBe(0n);
  });
  it('a treasury changed after Review is never paid: begin refuses', async () => {
    const s = await setup(), wf = workflow(s.recipient, '100000000');
    const record = await reviewed(s, wf);
    s.env.FLOFI_PLATFORM_FEE_TREASURY_SOLANA = createMockedSolanaWallet().owner;
    await expect(s.service.begin(record.id, s.wallet.owner, wf)).rejects.toThrow('PLATFORM_FEE_CHANGED_SIMULATE_AGAIN');
  });
  it('a treasury without a token account for the asset: the transfer stays available, not collected, with its reason (no separate payment)', async () => {
    const s = await setup({ treasuryToken: false }), wf = workflow(s.recipient, '100000000');
    const record = await reviewed(s, wf);
    expect(record.review.platformFee).toBeUndefined();
    expect(record.platformFeeNotCollected).toBe('PLATFORM_FEE_TREASURY_ACCOUNT_UNAVAILABLE');
    expect((await execute(s, record.id, wf)).verdict).toBe('RECONCILED');
  });
  it('insufficient balance for the amount plus the fee: refused at Simulate (the amount is never silently reduced)', async () => {
    const s = await setup(), wf = workflow(s.recipient, '200000000');
    await expect(s.service.simulate(wf, s.wallet.owner)).rejects.toThrow('SOLANA_TRANSFER_INSUFFICIENT_TOKEN_BALANCE');
  });
  it('a balance spent between Review and begin: begin refuses before the wallet is asked', async () => {
    const s = await setup(), wf = workflow(s.recipient, '100000000');
    const record = await reviewed(s, wf);
    s.chain.state.current.tokens.get(s.chain.ata(s.wallet.owner, USDC.mint))!.amount = 100_500_000n;
    await expect(s.service.begin(record.id, s.wallet.owner, wf)).rejects.toThrow('SOLANA_TRANSFER_INSUFFICIENT_TOKEN_BALANCE');
  });
});

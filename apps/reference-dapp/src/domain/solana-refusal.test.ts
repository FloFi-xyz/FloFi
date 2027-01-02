// SPDX-License-Identifier: AGPL-3.0-only
// Build 003: why a Solana request ended before submission, said accurately: an infrastructure failure never reads as a wallet change, and a wallet
// change says what changed where the recorded description shows it. Every case here sent nothing.
import { describe, expect, it } from 'vitest';
import type { SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import { solanaNotSubmittedReason } from './solana-refusal';
import { portuguese } from '../i18n/pt';

const LIGHTHOUSE = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95', BUDGET = 'ComputeBudget111111111111111111111111111111';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/**
 * The wallet diagnostic recorded in production for the reported 1 USDC Send with Phantom (2026-12-08, two attempts, identical): Phantom raised
 * the compute unit limit 10,631 → 15,442 and appended two Lighthouse assertions. Message hashes replaced; nothing else identifies the owner.
 */
const PRODUCTION: SolanaWalletChange = { format: 'flofi.solana-wallet-change.v1', parseable: true, signatures: 1, reviewedMessageHash: '0xreviewed', returnedMessageHash: '0xreturned',
  sameMessage: false, feePayerChanged: false, blockhashChanged: false, signersChanged: false, unknownLookupTables: false, reviewedInstructions: 4, returnedInstructions: 6,
  reviewedInstructionsPreserved: false,
  added: [{ index: 0, programId: BUDGET, accounts: 0, dataBytes: 5 }, { index: 1, programId: BUDGET, accounts: 0, dataBytes: 9 }, { index: 2, programId: ATA, accounts: 6, dataBytes: 1 },
    { index: 3, programId: TOKEN, accounts: 4, dataBytes: 10 }, { index: 4, programId: LIGHTHOUSE, accounts: 1, dataBytes: 26 }, { index: 5, programId: LIGHTHOUSE, accounts: 1, dataBytes: 17 }],
  missing: [{ index: 0, programId: BUDGET }, { index: 1, programId: BUDGET }, { index: 2, programId: ATA }, { index: 3, programId: TOKEN }],
  addedAccounts: [{ address: LIGHTHOUSE, writable: false, signer: false }], addedPrograms: [BUDGET, ATA, TOKEN, LIGHTHOUSE],
  computeBudget: { reviewed: { unitLimit: 10631, unitPrice: '200000' }, returned: { unitLimit: 15442, unitPrice: '200000' } } };
const DIFFERENT = /^Your wallet returned a different transaction than the one you reviewed/;

describe('Solana refusal reasons (Build 003)', () => {
  it('the reported Phantom change, described with today\'s fields: the fee settings, with the reviewed and returned values', () => {
    const reason = solanaNotSubmittedReason('SOLANA_TRANSFER_TRANSACTION_CHANGED', { ...PRODUCTION, otherInstructionsPreserved: true })!;
    expect(reason).toEqual({ text: expect.stringMatching(/^Your wallet changed the transaction’s fee settings after you reviewed it .*FloFi did not send it, and nothing reached Solana\. Simulate again for a fresh Review\.$/),
      args: ['10631', '15442', '200000', '200000'] });
    // The production records predate the field: they cannot tell a fee change from another change, so they keep the general reason.
    expect(solanaNotSubmittedReason('SOLANA_TRANSFER_TRANSACTION_CHANGED', PRODUCTION)?.text).toMatch(DIFFERENT);
  });
  it('KAN-158: with a fee inside the authorized maximum it names what was added, also of a program the reviewed transaction uses; above it, the fee', () => {
    const limit = (maximumFeeLamports: string) => ({ maximumFeeLamports, baseFeeLamports: '5000' }), change: SolanaWalletChange = { ...PRODUCTION, otherInstructionsPreserved: true };
    expect(solanaNotSubmittedReason('UNIVERSAL_TRANSACTION_CHANGED', change, limit('15000'))).toEqual({ text: expect.stringMatching(/^Your wallet added \{0\} instruction\(s\) from \{1\}/), args: ['2', expect.stringContaining('Lighthouse')] });
    const token = { ...change, added: [...PRODUCTION.added.slice(0, 4), { index: 4, programId: TOKEN, accounts: 3, dataBytes: 9 }] };
    expect(solanaNotSubmittedReason('UNIVERSAL_TRANSACTION_CHANGED', token, limit('15000'))).toMatchObject({ text: expect.stringMatching(/^Your wallet added \{0\} instruction/), args: ['1', expect.any(String)] });
    expect(solanaNotSubmittedReason('UNIVERSAL_TRANSACTION_CHANGED', change, limit('8000'))?.text).toMatch(/^Your wallet raised the network fee to \{0\}, above the \{1\} you authorized/);
  });
  it('names who pays or signs, changed instructions and unverifiable additions; anything else keeps the general reason', () => {
    expect(solanaNotSubmittedReason('JUPITER_TRANSACTION_CHANGED', { ...PRODUCTION, otherInstructionsPreserved: true, feePayerChanged: true })?.text)
      .toMatch(/^Your wallet changed who pays for or signs the transaction/);
    expect(solanaNotSubmittedReason('SOLANA_TRANSFER_TRANSACTION_CHANGED', { ...PRODUCTION, otherInstructionsPreserved: false })?.text)
      .toMatch(/^Your wallet changed or removed instructions of the transaction you reviewed/);
    const appended: SolanaWalletChange = { ...PRODUCTION, reviewedInstructionsPreserved: true, otherInstructionsPreserved: true, missing: [],
      added: PRODUCTION.added.slice(4), addedPrograms: [LIGHTHOUSE], computeBudget: { reviewed: PRODUCTION.computeBudget.reviewed, returned: PRODUCTION.computeBudget.reviewed } };
    expect(solanaNotSubmittedReason('SOLANA_TRANSFER_TRANSACTION_CHANGED', appended)).toEqual({ text: expect.stringMatching(/^Your wallet added \{0\} instruction\(s\) from \{1\}/),
      args: ['2', 'Lighthouse'] });
    expect(solanaNotSubmittedReason('SOLANA_TRANSFER_TRANSACTION_CHANGED', { ...PRODUCTION, parseable: false })?.text).toMatch(DIFFERENT);
    expect(solanaNotSubmittedReason('SOLANA_TRANSFER_TRANSACTION_CHANGED')?.text).toMatch(DIFFERENT);
  });
  it('an infrastructure failure after a verified signature never reads as a wallet change, and says nothing was sent', () => {
    for (const code of ['SOLANA_TRANSFER_SUBMISSION_CHECK_UNAVAILABLE', 'JUPITER_SUBMISSION_CHECK_UNAVAILABLE']) {
      const text = solanaNotSubmittedReason(code)!.text;
      expect(text).toMatch(/^Your wallet signed the transaction you reviewed, but FloFi could not complete its final checks before sending it/);
      expect(text).toMatch(/FloFi did not send it, and nothing reached Solana/);
    }
    // An expired Review is an expiry, not an unusable wallet answer.
    expect(solanaNotSubmittedReason('SOLANA_TRANSFER_REVIEW_EXPIRED')?.text).toMatch(/^The reviewed quote expired/);
  });
  it('every new reason is in the Portuguese catalog', () => {
    for (const reason of [solanaNotSubmittedReason('SOLANA_TRANSFER_SUBMISSION_CHECK_UNAVAILABLE'),
      solanaNotSubmittedReason('SOLANA_TRANSFER_TRANSACTION_CHANGED', { ...PRODUCTION, otherInstructionsPreserved: true }),
      solanaNotSubmittedReason('SOLANA_TRANSFER_TRANSACTION_CHANGED', { ...PRODUCTION, feePayerChanged: true }),
      solanaNotSubmittedReason('SOLANA_TRANSFER_TRANSACTION_CHANGED', { ...PRODUCTION, otherInstructionsPreserved: false })]) expect(portuguese[reason!.text], reason!.text).toBeTruthy();
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PHANTOM-STRATEGY-MONITORING-001 (P02): what one settled execution moved. The records here are the shapes the flows keep, with invented amounts; the real ones are read in the flows' own suites.
// What is not proved whole is not a movement.
import { describe, expect, it } from 'vitest';
import type { StepOutcome } from '../workflow-runs/pg-store';
import { feesOfRecord, feesOfSettled, measurableKind, movedAsset, movementOfRecord, movementOfSettled, movementsOfBatch, nativeAsset, type MovementName } from './movements';

const BASE = 'eip155:8453', SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', WETH = '0x4200000000000000000000000000000000000006', OWNER = `0x${'a'.repeat(40)}`, TOKEN = `0x${'7'.repeat(40)}`;
const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', name = (kind: MovementName['kind'] = 'TRADE'): MovementName => ({ id: 'run', occurrenceId: 'occ', at: '2026-12-07T10:00:00Z', kind });
const swap = (patch: object = {}, outcome: object = {}) => ({ quote: { chainId: 8453, inputToken: USDC, outputToken: TOKEN, inputSymbol: 'USDC', outputSymbol: 'FOO', inputDecimals: 6, outputDecimals: 18, amountIn: '100000000', expectedOut: '52' },
  attempts: [{ step: 'approve', account: OWNER, receipt: { transactionHash: '0x1', gasCostWei: '5' } }, { step: 'swap', account: OWNER, receipt: { transactionHash: '0x2', gasCostWei: '7' } }, { step: 'swap', account: OWNER, receipt: { transactionHash: '0x2', gasCostWei: '7' } }], outcome: { inputSpent: '100000000', outputReceived: '50', ...outcome }, ...patch });

describe('an asset', () => {
  it('is named by its address: one coin and its wrapped form are one thing, a dollar coin is a dollar, and another token keeps its own price', () => {
    expect(movedAsset(`${BASE}/erc20:${WETH}`)).toEqual(nativeAsset(BASE)); expect(movedAsset(`${SOLANA}/token:So11111111111111111111111111111111111111112`)).toMatchObject({ symbol: 'SOL', decimals: 9, price: { asset: 'SOL' } });
    expect(movedAsset(`${BASE}/erc20:${USDC.toUpperCase().replace('0X', '0x')}`)).toMatchObject({ key: `${BASE}/erc20:${USDC}`, symbol: 'USDC', dollar: true, price: null }); expect(movedAsset(`${SOLANA}/token:${SOL_USDC}`)).toMatchObject({ symbol: 'USDC', dollar: true });
    // A symbol a record states is display only: a token that calls itself USDC is not a dollar.
    expect(movedAsset(`${BASE}/erc20:${TOKEN}`, { symbol: 'USDC', decimals: 6 })).toMatchObject({ symbol: 'USDC (0x77…7777)', dollar: false, price: { asset: 'TOKEN', token: { network: 'base', mint: TOKEN } } });
    expect(movedAsset(`${BASE}/erc20:${TOKEN}`, { symbol: '\u202eCDSU\u0000', decimals: 6 })!.symbol).toBe('CDSU (0x77…7777)');
  });
  it('without its decimals, or on a network FloFi does not know, is none', () => {
    expect(movedAsset(`${BASE}/erc20:${TOKEN}`)).toBeNull(); expect(movedAsset(`eip155:999999/erc20:${TOKEN}`, { decimals: 18 })).toBeNull(); expect(movedAsset('nonsense')).toBeNull(); expect(nativeAsset('eip155:999999')).toBeNull();
  });
});
describe('a record of the owner', () => {
  it('has what left and what came, each transaction\'s gas once, and how far the quote was', () => {
    expect(movementOfRecord(swap(), name())).toMatchObject({ spent: [{ units: '100000000' }], received: [{ units: '50', asset: { symbol: 'FOO (0x77…7777)' } }], networkFees: [{ units: '5', asset: { symbol: 'ETH' } }, { units: '7' }], expected: '52' }); expect(movementOfRecord(swap(), name())).not.toHaveProperty('networkUnknown');
  });
  it('gas a relayer paid is not theirs; gas paid out of the trade is inside it; a record that says nothing of it says so', () => {
    const relayed = [{ step: 'swap', account: OWNER, receipt: { transactionHash: '0x2', gasCostWei: '7', gasPayer: `0x${'b'.repeat(40)}` } }];
    expect(movementOfRecord(swap({ attempts: relayed }), name())).toMatchObject({ networkFees: [] }); expect(movementOfRecord(swap({ attempts: relayed }), name())).not.toHaveProperty('networkUnknown');
    // The shape of a bridge's record: who sent it is in the receipt, and who signed in its transaction. What it paid is known: nothing.
    for (const from of [`0x${'b'.repeat(40)}`, OWNER]) expect(movementOfRecord(swap({ attempts: [{ tx: { from: OWNER }, receipt: { transactionHash: '0x2', gasCostWei: '7', from } }] }), name())!.networkFees.map(fee => fee.units)).toEqual(from === OWNER ? ['7'] : []);
    expect(movementOfRecord(swap({ attempts: [{ account: OWNER, receipt: { transactionHash: '0x2' } }] }), name())).toMatchObject({ networkFees: [], networkUnknown: true });
    expect(movementOfRecord(swap({ attempts: relayed }, { gasPaid: { paidInToken: { token: USDC, symbol: 'USDC', decimals: 6, amount: '30000' } } }), name())).toMatchObject({ networkFees: [{ units: '30000', inside: true, asset: { dollar: true } }] });
  });
  it('that does not prove both sides is no movement, and a failed one is only what it paid', () => {
    for (const record of [null, {}, swap({}, { outputReceived: undefined }), swap({}, { inputSpent: '0' })]) expect(movementOfRecord(record, name())).toBeNull();
    expect(feesOfRecord(swap({ outcome: null }), name())).toMatchObject({ spent: [], received: [], networkFees: [{ units: '5' }, { units: '7' }] }); expect(feesOfRecord({ quote: { chainId: 8453 } }, name())).toBeNull();
  });
});
describe('a cost that is not the owner\'s, or that its record does not have', () => {
  const SOLANA_SWAP = (observation: object, gas?: object) => ({ review: { chain: SOLANA, owner: 'So1', ...gas ? { gas } : {} }, attempts: [], observations: [observation] }), kora = { feePayer: 'Kora1', mechanism: 'KORA' };
  it('a fee that an operator fronted for a swap that failed is its own; the owner\'s own fee is theirs', () => {
    const failed = { verdict: 'DIVERGENT', reason: 'JUPITER_SWAP_FAILED', feeLamports: '5000' };
    expect(feesOfRecord(SOLANA_SWAP(failed, kora), name())).toBeNull(); expect(feesOfRecord(SOLANA_SWAP(failed), name())).toMatchObject({ networkFees: [{ units: '5000', asset: { symbol: 'SOL' } }] });
    expect(feesOfRecord(SOLANA_SWAP({ ...failed, reason: 'JUPITER_FEE_MISMATCH' }, kora), name())).toMatchObject({ networkFees: [], networkUnknown: true });
  });
  it('a deposit: one a relayer sent costs its owner nothing; one that reverted, or whose approval an earlier run paid, says that a fee is missing', () => {
    const receipt = (hash: string, from = OWNER) => ({ transactionHash: hash, from, gasUsed: '0x5208' }), supply = (patch: object) => ({ review: { chain: BASE, asset: USDC, account: OWNER }, attempts: [], observations: [], ...patch });
    expect(feesOfRecord(supply({ observations: [{ cost: '9', receipt: receipt('0x1', `0x${'b'.repeat(40)}`) }] }), name())).toBeNull();
    const reverted = feesOfRecord(supply({ attempts: [{ step: 'APPROVAL', receipt: receipt('0x1') }, { step: 'SUPPLY', receipt: receipt('0x2') }], observations: [{ cost: null, receipt: receipt('0x1') }, { cost: '9', receipt: receipt('0x1') }, { cost: null, receipt: receipt('0x2') }] }), name());
    expect(reverted).toMatchObject({ networkFees: [{ units: '9' }], networkUnknown: true });
    expect(feesOfRecord(supply({ priorApproval: { runId: 'x', hash: '0x1' }, observations: [{ cost: '9', receipt: receipt('0x3') }] }), name())).toMatchObject({ networkFees: [{ units: '9' }], networkUnknown: true });
  });
  it('a message fee that could not be told apart is missing, and a run that sent nothing paid nothing', () => {
    const sent = (paid: string | null) => swap({ source: { messagingFee: { quoted: '5', sent: '6', paid } } }); expect(movementOfRecord(sent(null), name())).toMatchObject({ networkUnknown: true }); expect(movementOfRecord(sent('4'), name())).not.toHaveProperty('networkUnknown');
    expect(feesOfRecord(swap({ attempts: [] }), name())).toBeNull();
  });
});
describe('an automatic execution', () => {
  const settled = { status: 'CONFIRMED', spent: [{ asset: `${BASE}/erc20:${USDC}`, amount: '25000000' }], received: [{ asset: `${BASE}/erc20:${WETH}`, amount: '10' }], evidence: { networkFee: '9' } };
  it('is read from its settled facts; its principal is all a deposit has', () => {
    expect(movementOfSettled(settled, BASE, name())).toMatchObject({ spent: [{ units: '25000000' }], received: [{ units: '10', asset: { symbol: 'ETH' } }], networkFees: [{ units: '9' }] });
    expect(movementOfSettled({ ...settled, received: [{ asset: `${BASE}/erc20:${TOKEN}`, amount: '25' }] }, BASE, name('DEPOSIT'))).toMatchObject({ spent: [{ units: '25000000' }], received: [] });
  });
  it('with two things received is no single trade; one that reverted paid its network and nothing else', () => {
    expect(movementOfSettled({ ...settled, received: [...settled.received, { asset: `${BASE}/erc20:${USDC}`, amount: '1' }] }, BASE, name())).toBeNull(); expect(movementOfSettled(null, BASE, name())).toBeNull();
    expect(feesOfSettled({ status: 'REVERTED', evidence: { networkFee: '9' } }, BASE, name())).toMatchObject({ spent: [], networkFees: [{ units: '9' }] }); expect(feesOfSettled({ evidence: {} }, BASE, name())).toBeNull();
  });
});
describe('one wallet batch', () => {
  const outcome = (spent: string, patch: object = {}) => ({ transactions: [{ chain: BASE, hash: '0x1' }], spent: [{ asset: `${BASE}/erc20:${USDC}`, amount: spent }], received: [{ asset: `${BASE}/erc20:${WETH}`, amount: '5' }], ...patch }) as unknown as StepOutcome;
  const facts = { gasPaid: { payer: OWNER, amount: '9', unit: 'wei', source: 'RECEIPT' }, platformFee: { legs: [{ token: USDC, amount: '2' }] } };
  it('pays its network and FloFi once, whatever steps it holds, and the fee joins what left the wallet', () => {
    const [first, second] = movementsOfBatch([{ outcome: outcome('98', facts), name: name() }, { outcome: outcome('50', facts), name: { ...name(), id: 'run:1' } }]);
    expect(first).toMatchObject({ spent: [{ units: '100' }], platformFee: { units: '2' }, networkFees: [{ units: '9' }] }); expect(second).toMatchObject({ spent: [{ units: '50' }], networkFees: [] }); expect(second).not.toHaveProperty('platformFee');
  });
  it('whose gas FloFi paid cost the owner none; a fee in another coin than the one spent is not guessed at', () => {
    expect(movementsOfBatch([{ outcome: outcome('98', { gasPaid: { ...facts.gasPaid, sponsored: true } }), name: name() }])[0]).toMatchObject({ networkFees: [] }); expect(movementsOfBatch([{ outcome: outcome('98', { gasPaid: { ...facts.gasPaid, sponsored: true } }), name: name() }])[0]).not.toHaveProperty('networkUnknown');
    expect(movementsOfBatch([{ outcome: outcome('98', { platformFee: { legs: [{ token: WETH, amount: '2' }] } }), name: name() }])).toEqual([null]);
  });
});
it('only trades, bridges and deposits have a result of their own', () => { expect(['swap', 'bridge', 'supply', 'transfer', 'borrow', 'repay', 'add_liquidity', 'batch_payment'].map(measurableKind)).toEqual(['TRADE', 'BRIDGE', 'DEPOSIT', null, null, null, null, null]); });

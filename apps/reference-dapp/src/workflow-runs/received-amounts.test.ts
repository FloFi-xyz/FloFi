// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: what a reconciled bridge delivery contributes to later steps — actual settlement only (never a quote),
 * only when the flow reconciled it, and with its recipient so a run can refuse a delivery to anyone but its own destination wallet.
 */
import { describe, expect, it } from 'vitest';
import { amountsFromOwnerRecord } from './received-amounts.ts';

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', BASE = 'eip155:8453';
const USDC_SOL = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', USDC_BASE = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const record = (patch: Record<string, unknown> = {}) => ({ verdict: 'RECONCILED', received: '24848243',
  review: { recipient: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', route: { sourceChain: BASE, destinationChain: SOLANA, inputAmount: '25000000',
    inputToken: { kind: 'TOKEN', address: USDC_BASE }, outputToken: { kind: 'TOKEN', address: USDC_SOL }, expectedOutput: '24973108', minimumOutput: '24848243' } }, ...patch });

describe('BUILD-FLOFI-UNIVERSAL-WORKFLOW-002 bridge delivery facts', () => {
  it('a reconciled EVM → Solana delivery funds later steps with the DELIVERED amount on the destination chain, and names its recipient', () => {
    const facts = amountsFromOwnerRecord(record());
    expect(facts).toMatchObject({ received: [{ asset: `${SOLANA}/token:${USDC_SOL}`, amount: '24848243' }], spent: [{ asset: `${BASE}/erc20:${USDC_BASE}`, amount: '25000000' }],
      recipient: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', recipientChain: SOLANA });
  });
  it('a refunded, divergent or failed bridge delivered nothing a later step may spend (never the quote)', () => {
    for (const verdict of ['REFUNDED', 'DIVERGENT', 'FAILED', 'PENDING']) expect(amountsFromOwnerRecord(record({ verdict })).received).toEqual([]);
    // Never through an older record shape: a pending universal record that also carries a destination amount, or one without a verdict.
    const destination = { transferAmount: '24848243', chainId: 'eip155:8453', token: USDC_BASE };
    expect(amountsFromOwnerRecord(record({ verdict: 'PENDING', destination })).received).toEqual([]);
    expect(amountsFromOwnerRecord(record({ verdict: undefined, destination })).received).toEqual([]);
    // Without a delivery there is nothing to bind, whatever the route's expected or minimum output was.
    expect(amountsFromOwnerRecord(record({ received: null })).received).toEqual([]);
  });
  it('BUILD-FLOFI-MAINNET-BRIDGE-RECONCILIATION-003: a universal record whose delivery is not proven never counts its destination amount through another shape', () => {
    const format = 'flofi.universal-bridge-run.v1', destination = { amount: '24848243', chainId: BASE, token: USDC_BASE };
    for (const patch of [{ received: null }, { received: null, verdict: 'PENDING' }, { verdict: undefined }, { received: '1e6' }])
      expect(amountsFromOwnerRecord(record({ format, destination, ...patch })).received).toEqual([]);
    // A reconciled, proven delivery still counts.
    expect(amountsFromOwnerRecord(record({ format })).received).toEqual([{ asset: `${SOLANA}/token:${USDC_SOL}`, amount: '24848243' }]);
  });
});

it('requires the exact reviewed recipient, chain and token in a final EVM delivery', () => {
  const recipient = '0x1111111111111111111111111111111111111111';
  const review = { recipient, route: { destinationChain: BASE, outputToken: { chainId: BASE, kind: 'TOKEN', address: USDC_BASE } } };
  const destination = { orderProof: 'RELAY_EVM_TOKEN_V1', final: true, orderBound: true, amount: '24848243', recipient, chainId: BASE, token: USDC_BASE };
  expect(amountsFromOwnerRecord(record({ review, destination })).received).toHaveLength(1);
  for (const patch of [{ recipient: USDC_BASE }, { token: recipient }, { chainId: SOLANA }, { orderBound: false }])
    expect(amountsFromOwnerRecord(record({ review, destination: { ...destination, ...patch } })).received).toEqual([]);
});

it('binds only the certified safe fill of the reviewed token and recipient', () => {
  const recipient = '0x' + 'a'.repeat(40);
  const destination = { transferAmount: '120', safe: true, recipient, outputToken: USDC_BASE };
  const run = { format: 'flofi.router-run.v1', verdict: 'RECONCILED', source: { safe: true }, destination,
    review: { recipient, intent: { destinationChain: BASE, outputToken: USDC_BASE } } };
  expect(amountsFromOwnerRecord(run)).toMatchObject({ recipient, recipientChain: BASE, received: [{ asset: BASE + '/erc20:' + USDC_BASE, amount: '120' }] });
  for (const patch of [{ safe: false }, { outputToken: recipient }, { recipient: USDC_BASE }, { transferAmount: null }])
    expect(amountsFromOwnerRecord({ ...run, destination: { ...destination, ...patch } }).received).toEqual([]);
  expect(amountsFromOwnerRecord({ ...run, verdict: 'REFUNDED' }).received).toEqual([]);
});

it('requires a final Mayan proof for SPL and native delivery before funding another step', () => {
  for (const [chainId, recipient, token] of [[SOLANA, record().review.recipient, USDC_SOL], [SOLANA, record().review.recipient, 'native'],
    [BASE, '0x1111111111111111111111111111111111111111', 'native']] as const) {
    const review = { recipient, route: { provider: 'mayan', destinationChain: chainId, outputToken: { chainId, kind: token === 'native' ? 'NATIVE' : 'TOKEN',
      address: token === 'native' ? null : token } } };
    const destination = { orderProof: 'MAYAN_CCTP_V2_V1', final: true, orderBound: true, amount: '24848243', recipient, chainId, token };
    expect(amountsFromOwnerRecord(record({ review, destination })).received).toHaveLength(1);
    for (const patch of [{ orderProof: undefined }, { final: false }, { amount: '1' }, { token: 'wrong' }, { recipient: 'wrong' }])
      expect(amountsFromOwnerRecord(record({ review, destination: { ...destination, ...patch } })).received).toEqual([]);
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P03): FloFi Wallet (Privy) binds a universal router Solana-source bridge — Relay and Mayan. */
import { describe, expect, it } from 'vitest';
import { createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_MAINNET } from '@defi-workflow-engine/workflow-contracts';
import { solanaWire } from '../test-utils/solana-wire';
import { parseSigningRequest, resolveManagedSigning, type ManagedSigningDeps } from './managed-signing';
import { signingContextOf } from '../wallet/flofi-signing';

const NOW = Date.parse('2026-12-15T12:00:00.000Z'), LATER = '2026-12-15T12:01:00.000Z', EARLIER = '2026-12-15T11:59:00.000Z';
const OWNER = createMockedSolanaWallet().owner, OTHER = createMockedSolanaWallet().owner, ACCOUNT = createMockedSolanaWallet();
const RUN = 'xuni-' + 'a'.repeat(32);
/** Mayan's message: the owner pays the fee, the one-use message account co-signs. Relay's has the owner alone. */
const { message: MESSAGE } = solanaWire([OWNER, ACCOUNT.owner]), RELAY = solanaWire([OWNER]);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
/** Mayan's wire transaction: two signature slots (the owner's first), then the message. */
const wire = (owner: number, cosigner: number | Uint8Array) => Uint8Array.from([2, ...new Array(64).fill(owner), ...typeof cosigner === 'number' ? new Array<number>(64).fill(cosigner) : cosigner, ...MESSAGE]);
const RELAY_WIRE = RELAY.wire, MAYAN_WIRE = wire(0, ACCOUNT.signMessage(MESSAGE));

function record(provider: 'relay' | 'mayan', patch: Record<string, unknown> = {}, attempt: Record<string, unknown> = {}, reviewPatch: Record<string, unknown> = {}) {
  const unsigned = provider === 'mayan' ? MAYAN_WIRE : RELAY_WIRE;
  const review = { format: 'flofi.universal-bridge-review.v1', commitment: '0xc', owner: OWNER, recipient: '0x' + '2'.repeat(40), expiresAt: LATER,
    intent: { sourceChain: SOLANA_MAINNET, destinationChain: 'eip155:8453', slippageBps: 100 },
    route: { provider, sourceChain: SOLANA_MAINNET, depositor: OWNER, inputAmount: '100000000', expectedOutput: '99900000', minimumOutput: '98900000' },
    tokens: { input: { decimals: 6, symbol: 'USDC' }, output: { decimals: 6, symbol: 'USDC' } },
    source: { ecosystem: 'SOLANA', message: b64(provider === 'mayan' ? MESSAGE : RELAY.message), messageHash: '0xm', unsignedTransaction: b64(unsigned),
      ...provider === 'mayan' ? { mayan: { messageAccount: ACCOUNT.owner } } : {} },
    deadlines: { quoteExpiresAt: LATER }, feePolicy: { networkFeeUpperBound: '20000', networkFeeDecimals: 9, networkFeeSymbol: 'SOL' }, ...reviewPatch };
  return { id: RUN, owner: OWNER, verdict: 'PENDING', phase: 'AUTHORIZED', authorization: '0xc', review,
    attempts: [{ ecosystem: 'SOLANA', attemptId: `${RUN}.deposit.1`, state: 'PREPARED', reviewCommitment: '0xc', messageHash: '0xm', transactionHash: null, transaction: null, ...attempt }],
    ...patch };
}
const deps = (run: unknown, managed: (address: string) => boolean = address => address === OWNER): ManagedSigningDeps =>
  ({ load: async () => run, managed: (_ecosystem, address) => managed(address), now: () => NOW });
const request = (bytes: Uint8Array, address = OWNER, flow = 'universal-solana-bridge') =>
  parseSigningRequest({ op: 'solana_sign_transaction', address, chain: 'solana:mainnet', transaction: b64(bytes), signing: { flow, runId: RUN } })!;
const resolve = (run: unknown, bytes: Uint8Array, options: { address?: string; managed?: (address: string) => boolean } = {}) => {
  const parsed = request(bytes, options.address);
  return resolveManagedSigning(parsed.context, parsed.request, deps(run, options.managed));
};

describe('FloFi Wallet signs universal Solana bridges (P03)', () => {
  it('binds the run by its id to the universal bridge flow', () => {
    expect(signingContextOf(RUN, 'crosschain-universal')).toEqual({ flow: 'universal-solana-bridge', runId: RUN });
  });
  it('Relay: the exact unsigned reviewed wire, summary from the Review only', async () => {
    const result = await resolve(record('relay'), RELAY_WIRE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.owner).toBe(OWNER);
    expect(result.value.attempt).toBe(`universal-solana-bridge:${RUN}:${RUN}.deposit.1:0xm`);
    expect(result.value.summary.lines).toEqual([
      { label: 'You send', value: '100 USDC' }, { label: 'Destination network', value: 'Base' }, { label: 'Recipient', value: '0x' + '2'.repeat(40) },
      { label: 'Expected to receive', value: '99.9 USDC' }, { label: 'Minimum received', value: '98.9 USDC' }, { label: 'Max slippage', value: '1.00%' },
      { label: 'Max network cost', value: '0.00002 SOL' }, { label: 'Provider', value: 'Relay' }]);
  });
  it('KAN-164: Mayan with the message account signing last is signed with both slots empty, and never with one already filled', async () => {
    const empty = wire(0, 0), source = { ecosystem: 'SOLANA', message: b64(MESSAGE), messageHash: '0xm', unsignedTransaction: b64(empty), mayan: { messageAccount: ACCOUNT.owner, signsAfterWallet: true } };
    expect((await resolve(record('mayan', {}, {}, { source }), empty)).ok).toBe(true);
    expect(await resolve(record('mayan', {}, {}, { source }), MAYAN_WIRE)).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    expect(await resolve(record('mayan', {}, {}, { source: { ...source, unsignedTransaction: b64(MAYAN_WIRE) } }), MAYAN_WIRE)).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
  });
  it('Mayan: the message account\'s Review signature is preserved — the request must carry it byte for byte', async () => {
    expect(request(MAYAN_WIRE).request).toMatchObject({ ecosystem: 'solana', presigned: true });
    const result = await resolve(record('mayan'), MAYAN_WIRE);
    expect(result.ok && result.value.summary.lines.at(-1)).toEqual({ label: 'Provider', value: 'Mayan' });
    // A dropped, altered or replaced co-signer signature is not the reviewed transaction.
    expect(await resolve(record('mayan'), wire(0, 0))).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    expect(await resolve(record('mayan'), wire(0, 6))).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): even a stored Review is not enough: the filled slot must be the named message account's valid signature.
    for (const [signature, messageAccount] of [[new Uint8Array(64).fill(5), ACCOUNT.owner], [createMockedSolanaWallet().signMessage(MESSAGE), ACCOUNT.owner], [ACCOUNT.signMessage(MESSAGE), OTHER],
      [ACCOUNT.signMessage(MESSAGE), OWNER], [new Uint8Array(64), ACCOUNT.owner]] as const) {
      const bytes = wire(0, signature), source = { ecosystem: 'SOLANA', message: b64(MESSAGE), messageHash: '0xm', unsignedTransaction: b64(bytes), mayan: { messageAccount } };
      expect(await resolve(record('mayan', {}, {}, { source }), bytes)).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    }
    // A co-signer the Review does not name never signs along.
    expect(await resolve(record('mayan', {}, {}, { source: { ecosystem: 'SOLANA', message: b64(MESSAGE), messageHash: '0xm', unsignedTransaction: b64(MAYAN_WIRE) } }), MAYAN_WIRE))
      .toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
  });
  it('shows the signed auction deadline and destination USDC refund terms', async () => {
    const { review } = record('mayan');
    const order = { orderData: { mode: 'FAST_MCTP_ORDER', order: { refundFee: '261922', deadline: String(NOW / 1000 + 300) } }, refunds: [{ recipient: review.recipient }] };
    const result = await resolve(record('mayan', {}, {}, { route: { ...review.route, destinationChain: 'eip155:8453', order } }), MAYAN_WIRE);
    expect(result.ok && result.value.summary.lines).toEqual(expect.arrayContaining([
      { label: 'Auction deadline', value: '2026-12-15T12:05:00.000Z' }, { label: 'If unfilled, USDC refund to', value: review.recipient },
      { label: 'Refund network', value: 'Base' }, { label: 'Refund fee', value: '0.261922 USDC' }]));
  });
  it('refuses altered transactions: another message, or an owner slot already filled', async () => {
    const altered = Uint8Array.from(MAYAN_WIRE); altered[altered.length - 2]! ^= 1;
    expect(await resolve(record('mayan'), altered)).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    expect(await resolve(record('mayan'), wire(3, ACCOUNT.signMessage(MESSAGE)))).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    // A Review whose own owner slot is not empty is never signable (the owner is the fee payer, slot 0).
    const filled = solanaWire([OWNER], { signatures: [new Uint8Array(64).fill(3)] }).wire;
    expect(await resolve(record('relay', {}, {}, { source: { ecosystem: 'SOLANA', message: b64(RELAY.message), messageHash: '0xm', unsignedTransaction: b64(filled) } }), filled))
      .toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
  });
  it('refuses the wrong owner and wallets that are not this account\'s managed wallet', async () => {
    expect(await resolve(record('relay'), RELAY_WIRE, { address: OTHER })).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    expect(await resolve(record('relay'), RELAY_WIRE, { managed: () => false })).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    expect(await resolve(record('relay', { owner: OTHER }), RELAY_WIRE)).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
  });
  it('binds only the authorized, not yet signed deposit of the current Review', async () => {
    for (const [patch, attempt] of [[{ authorization: null }, {}], [{ phase: 'SOURCE_SUBMITTED' }, {}], [{ verdict: 'FAILED' }, {}], [{}, { state: 'SUBMITTING' }],
      [{}, { transactionHash: 'sig' }], [{}, { transaction: 'AAAA' }], [{}, { messageHash: '0xother' }], [{}, { reviewCommitment: '0xold' }], [{}, { ecosystem: 'EVM' }]] as const)
      expect(await resolve(record('relay', patch, attempt), RELAY_WIRE)).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
  });
  it('refuses an expired Review or quote', async () => {
    expect(await resolve(record('relay', {}, {}, { expiresAt: EARLIER }), RELAY_WIRE)).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_EXPIRED' });
    expect(await resolve(record('relay', {}, {}, { deadlines: { quoteExpiresAt: EARLIER } }), RELAY_WIRE)).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_EXPIRED' });
  });
  it('refuses a non-Solana source and runs of other flows', async () => {
    expect(await resolve(record('relay', {}, {}, { intent: { sourceChain: 'eip155:8453', destinationChain: SOLANA_MAINNET, slippageBps: 100 } }), RELAY_WIRE))
      .toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    const parsed = request(RELAY_WIRE, OWNER, 'jupiter-swap');
    expect(await resolveManagedSigning(parsed.context, parsed.request, deps(record('relay')))).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
  });
  it('a pre-filled co-signer slot never matches a flow that reviewed an unsigned transaction (Jupiter, transfers)', async () => {
    const jupiter = { id: 'jupiter-' + 'c'.repeat(32) };
    const parsed = parseSigningRequest({ op: 'solana_sign_transaction', address: OWNER, chain: 'solana:mainnet', transaction: b64(MAYAN_WIRE),
      signing: { flow: 'jupiter-swap', runId: jupiter.id } })!;
    expect(await resolveManagedSigning(parsed.context, parsed.request, deps(jupiter))).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
  });
});

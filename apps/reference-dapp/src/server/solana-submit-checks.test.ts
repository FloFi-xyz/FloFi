// SPDX-License-Identifier: AGPL-3.0-only
// Build 003: a refusal before a Solana broadcast says what it is about. The wallet's bytes are verified against the Review first (a wallet change
// is refused and described); FloFi's own last checks after that (cluster, validity window, duplicate claim) never read as a wallet change.
// MOCKED loopback chains and disposable keys only: nothing reaches a public network.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyMockedPhantomLighthouseGuards, compileMessageV0, createMockedSolanaJupiter, createMockedSolanaTransferChain, createMockedSolanaWallet, decompileMessageV0,
  fromBase64, parseMessageV0, parseTransaction, serializeMessageV0, serializeSignedTransaction, toBase64, verifySignedSolanaTransfer, type SolanaInstruction,
  type SolanaWalletChange } from '@defi-workflow-engine/reference-compiler';
import { SOLANA_MAINNET_TOKENS, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { createSolanaTransferNode, type SemanticWorkflow, type SolanaTransferToken } from '@defi-workflow-engine/workflow-contracts';
import { createFileExecutionStorage, type ExecutionStorage } from '@defi-workflow-engine/reference-executor';
import { createSolanaTransferService } from './solana-transfer-service';
import { createJupiterService } from './jupiter-service';
import { createSolanaSwapNode } from '../domain/jupiter-authoring';
import { solanaNotSubmittedReason } from '../domain/solana-refusal';
import { submissionCheckFailure } from './solana-submit-checks';

const USDC = SOLANA_MAINNET_TOKENS.USDC, usdc: SolanaTransferToken = { mint: USDC.mint, decimals: 6, program: 'spl-token' };
/** The infrastructure failures a pre-broadcast check can meet: a dropped connection, the RPC timeout, an HTML answer, the RPC client's own codes. */
const INFRASTRUCTURE: readonly (readonly [string, Error])[] = [['connection', new TypeError('fetch failed')],
  ['timeout', new DOMException('The operation was aborted due to timeout', 'TimeoutError')], ['malformed answer', new SyntaxError('Unexpected token < in JSON at position 0')],
  ['rate limit', new Error('SOLANA_RPC_RATE_LIMITED')], ['RPC error', new Error('SOLANA_RPC_ERROR')]];
/** File storage whose `log.create` fails like a lost database connection for the names `fails` selects; everything else is the real storage. */
function failingStorage(dir: string, busy: string, fails: (name: string) => boolean): ExecutionStorage {
  const base = createFileExecutionStorage(dir, busy);
  const log = new Proxy(base.log, { get(target, property) {
    if (property === 'create') return async (name: string, bytes: Uint8Array) => { if (fails(name)) throw new Error('Connection terminated unexpectedly'); return target.create(name, bytes); };
    const value = Reflect.get(target, property) as unknown;
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
  } });
  return { log, leases: base.leases };
}
/** The unsigned transaction a wallet would sign after replacing the reviewed compute-unit limit (the fee settings) and nothing else. */
function withComputeUnitLimit(unsigned: string, limit: number): string {
  const { message } = parseTransaction(fromBase64(unsigned, 2048)), parsed = parseMessageV0(message), ixs: SolanaInstruction[] = decompileMessageV0(parsed, {});
  const data = Uint8Array.from(ixs[0]!.data);
  expect(data[0]).toBe(2);
  new DataView(data.buffer).setUint32(1, limit, true);
  const bytes = serializeMessageV0(compileMessageV0(parsed.staticKeys[0]!, [{ ...ixs[0]!, data }, ...ixs.slice(1)], parsed.blockhash, {}));
  return toBase64(serializeSignedTransaction(Array.from({ length: parsed.header[0] }, () => new Uint8Array(64)), bytes));
}
const shown = (record: { walletDiagnostic?: { code: string; change?: SolanaWalletChange } }) => solanaNotSubmittedReason(record.walletDiagnostic?.code, record.walletDiagnostic?.change);

async function send(options: { storage?: (dir: string) => ExecutionStorage } = {}) {
  const chain = createMockedSolanaTransferChain({}), wallet = createMockedSolanaWallet(), recipient = createMockedSolanaWallet().owner;
  chain.fundWallet(wallet.owner, 2_000_000_000n); chain.fundWallet(recipient, 3_000_000n); chain.createMint(USDC.mint, { decimals: 6 });
  chain.fundToken(wallet.owner, USDC.mint, 40_000_000n);
  const dir = await mkdtemp(join(tmpdir(), 'flofi-submit-checks-'));
  const fault: { blockHeight: Error | null } = { blockHeight: null };
  const service = createSolanaTransferService({ profile: SOLANA_MAINNET_TRANSFER, provenance: 'MOCKED', executionEnabled: true, now: () => Date.parse('2026-10-17T12:00:00.000Z'),
    ...options.storage ? { storage: options.storage(dir) } : { journalDir: dir },
    rpc: async (method, params) => { if (method === 'getBlockHeight' && fault.blockHeight) throw fault.blockHeight; return chain.rpc(method, params); } });
  // 1 USDC to a recipient without a token account: the reported Send (compute budget, idempotent account creation, TransferChecked).
  const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'workflow-transfer', revision: 1, resourceEdges: [],
    nodes: [createSolanaTransferNode('node-002', { chain: SOLANA_MAINNET_TRANSFER.chain, amount: '1000000', recipient, token: usdc })] };
  const simulated = await service.simulate(workflow, wallet.owner);
  const record = await service.review(simulated.id, simulated.review.commitment, workflow);
  const begun = await service.begin(record.id, wallet.owner, workflow);
  return { chain, wallet, service, record, begun, fault, dir };
}

describe('Solana Send: wallet integrity refusals and infrastructure failures are told apart', () => {
  it('broadcasts a valid signed transaction once, as reviewed or with Phantom\'s verified Lighthouse assertions', async () => {
    const plain = await send();
    expect((await plain.service.submit(plain.record.id, plain.wallet.sign(plain.begun.unsignedTransaction))).attempt?.state).toBe('PENDING');
    expect(plain.chain.state.sent).toHaveLength(1);
    const guarded = await send();
    const withGuards = applyMockedPhantomLighthouseGuards(guarded.begun.unsignedTransaction, { lamportsAtLeast: 1n, tokenAccount: guarded.record.review.token!.sourceAccount });
    const sent = await guarded.service.submit(guarded.record.id, guarded.wallet.sign(withGuards));
    expect(sent.attempt).toMatchObject({ state: 'PENDING', walletGuard: { instructions: [{ kind: 'AssertAccountInfoMulti' }, { kind: 'AssertTokenAccountMulti' }] } });
    expect(guarded.chain.state.sent).toHaveLength(1);
  });

  it('the production case: Phantom raised the compute unit limit to fit its Lighthouse assertions. Refused, and the owner is told it was the fee settings', async () => {
    const s = await send(), reviewed = s.record.review.computeUnitLimit;
    // As recorded in production on 2026-12-08: the reviewed limit raised by 4,811 units, the unit price kept, two Lighthouse assertions appended.
    const returned = withComputeUnitLimit(applyMockedPhantomLighthouseGuards(s.begun.unsignedTransaction, { lamportsAtLeast: 1n, tokenAccount: s.record.review.token!.sourceAccount }),
      reviewed + 4_811);
    const refused = await s.service.submit(s.record.id, s.wallet.sign(returned));
    expect(refused).toMatchObject({ notSubmitted: true, authorization: null, error: 'SOLANA_TRANSFER_TRANSACTION_CHANGED', attempt: { state: 'CANCELLED', signature: null } });
    expect(refused.walletDiagnostic?.change).toMatchObject({ sameMessage: false, reviewedInstructionsPreserved: false, otherInstructionsPreserved: true, feePayerChanged: false,
      blockhashChanged: false, signersChanged: false, computeBudget: { reviewed: { unitLimit: reviewed, unitPrice: '200000' }, returned: { unitLimit: reviewed + 4_811, unitPrice: '200000' } } });
    expect(shown(refused)).toEqual({ text: expect.stringContaining('Your wallet changed the transaction’s fee settings after you reviewed it'),
      args: [String(reviewed), String(reviewed + 4_811), '200000', '200000'] });
    expect(s.chain.state.sent).toHaveLength(0);
    // A cancelled attempt is final for its run: the existing flow asks for a fresh Simulate and Review.
    await expect(s.service.begin(s.record.id, s.wallet.owner, s.record.review.workflow)).rejects.toThrow('SOLANA_TRANSFER_REVIEW_REQUIRED');
  });

  it('refuses unauthorized changes and malformed answers as wallet changes, each with its own reason; nothing is sent', async () => {
    // The amount of the reviewed TransferChecked changed (an instruction change, fee settings untouched).
    const amount = await send(), { message } = parseTransaction(fromBase64(amount.begun.unsignedTransaction, 2048)), parsed = parseMessageV0(message);
    const ixs = decompileMessageV0(parsed, {}), last = ixs.at(-1)!, data = Uint8Array.from(last.data);
    data[1] = data[1]! + 1;
    const changed = toBase64(serializeSignedTransaction([new Uint8Array(64)], serializeMessageV0(compileMessageV0(parsed.staticKeys[0]!, [...ixs.slice(0, -1), { ...last, data }], parsed.blockhash, {}))));
    const instruction = await amount.service.submit(amount.record.id, amount.wallet.sign(changed));
    expect(instruction).toMatchObject({ error: 'SOLANA_TRANSFER_TRANSACTION_CHANGED', walletDiagnostic: { change: { otherInstructionsPreserved: false } } });
    expect(shown(instruction)?.text).toMatch(/^Your wallet changed or removed instructions of the transaction you reviewed/);
    // Another fee payer.
    const payer = await send(), other = createMockedSolanaWallet();
    const foreign = toBase64(serializeSignedTransaction([new Uint8Array(64), new Uint8Array(64)], serializeMessageV0(compileMessageV0(other.owner, ixs.map(ix => ix), parsed.blockhash, {}))));
    const paid = await payer.service.submit(payer.record.id, payer.wallet.sign(foreign));
    expect(paid).toMatchObject({ error: 'SOLANA_TRANSFER_TRANSACTION_CHANGED', walletDiagnostic: { change: { feePayerChanged: true } } });
    expect(shown(paid)?.text).toMatch(/^Your wallet changed who pays for or signs the transaction/);
    // Bytes that are not a transaction.
    const junk = await send();
    const malformed = await junk.service.submit(junk.record.id, Buffer.from('not a transaction').toString('base64'));
    // Refused by the verifier with its own code: a wallet answer FloFi cannot use (never an infrastructure failure).
    expect(malformed).toMatchObject({ notSubmitted: true, error: 'SOLANA_SIGNATURE_COUNT_INVALID', attempt: { state: 'CANCELLED' } });
    expect(shown(malformed)).toEqual({ text: expect.stringMatching(/^Your wallet did not return a usable signed transaction/), args: ['SOLANA_SIGNATURE_COUNT_INVALID'] });
    // Another signer's signature over the reviewed bytes.
    const signer = await send();
    expect(await signer.service.submit(signer.record.id, createMockedSolanaWallet().sign(signer.begun.unsignedTransaction))).toMatchObject({ error: 'SOLANA_TRANSFER_SIGNATURE_INVALID' });
    for (const s of [amount, payer, junk, signer]) expect(s.chain.state.sent).toHaveLength(0);
  });

  for (const [name, failure] of INFRASTRUCTURE) it(`a valid signed transaction is never called a wallet change when the RPC fails at the last check (${name})`, async () => {
    const s = await send();
    s.fault.blockHeight = failure;
    const refused = await s.service.submit(s.record.id, s.wallet.sign(s.begun.unsignedTransaction));
    expect(refused).toMatchObject({ notSubmitted: true, authorization: null, error: 'SOLANA_TRANSFER_SUBMISSION_CHECK_UNAVAILABLE', submissionError: 'SOLANA_TRANSFER_SUBMISSION_CHECK_UNAVAILABLE',
      attempt: { state: 'CANCELLED', signature: null }, walletDiagnostic: { code: 'SOLANA_TRANSFER_SUBMISSION_CHECK_UNAVAILABLE' } });
    expect(refused.walletDiagnostic?.change).toBeUndefined();
    expect(JSON.stringify(refused.walletDiagnostic?.error)).not.toMatch(/fetch failed|aborted|Unexpected token/);
    const reason = shown(refused)!;
    expect(reason.text).toMatch(/^Your wallet signed the transaction you reviewed, but FloFi could not complete its final checks/);
    expect(reason.text).not.toMatch(/returned a different transaction/);
    // Fail-closed, as before: nothing is broadcast, never retried on its own, and only a fresh Review leads on.
    expect(s.chain.state.sent).toHaveLength(0);
    await expect(s.service.submit(s.record.id, s.wallet.sign(s.begun.unsignedTransaction))).rejects.toThrow('SOLANA_TRANSFER_WALLET_HANDOFF_NOT_AUTHORIZED');
    expect(s.chain.state.sent).toHaveLength(0);
  });

  it('a storage failure while claiming the signature is an infrastructure failure, and nothing is sent', async () => {
    const s = await send({ storage: dir => failingStorage(dir, 'SOLANA_TRANSFER_BUSY', name => name.endsWith(`.${SOLANA_MAINNET_TRANSFER.idPrefix}-signature`)) });
    const refused = await s.service.submit(s.record.id, s.wallet.sign(s.begun.unsignedTransaction));
    expect(refused).toMatchObject({ notSubmitted: true, error: 'SOLANA_TRANSFER_SUBMISSION_CHECK_UNAVAILABLE', walletDiagnostic: { error: { cause: 'Error' } } });
    expect(s.chain.state.sent).toHaveLength(0);
  });

  it('keeps its explicit refusals: a signature another execution owns, and an expired Review (never a wallet change)', async () => {
    const s = await send(), signed = s.wallet.sign(s.begun.unsignedTransaction);
    const { signature } = verifySignedSolanaTransfer(s.record.review, signed);
    // The same signed transaction already belongs to another run: never sent twice.
    await createFileExecutionStorage(s.dir, 'SOLANA_TRANSFER_BUSY').log.create(`${signature}.${SOLANA_MAINNET_TRANSFER.idPrefix}-signature`, new TextEncoder().encode('soltx-other\n'));
    const duplicate = await s.service.submit(s.record.id, signed);
    expect(duplicate).toMatchObject({ notSubmitted: true, error: 'SOLANA_TRANSFER_DUPLICATE_SIGNATURE_NOT_SUBMITTED' });
    expect(shown(duplicate)?.text).toMatch(/^This signed transaction already belongs to another FloFi execution/);
    // An expired Review at submit keeps its own code (solana-transfer-service.test.ts "an expired blockhash…"), now presented as an expiry
    // rather than as an unusable wallet answer.
    expect(shown({ walletDiagnostic: { code: 'SOLANA_TRANSFER_REVIEW_EXPIRED' } })?.text).toMatch(/^The reviewed quote expired before your wallet returned the signature/);
    expect(s.chain.state.sent).toHaveLength(0);
  });

  it('a wallet that declines is presented as declined, not as a refusal reason', () => {
    expect(solanaNotSubmittedReason('SOLANA_TRANSFER_WALLET_REJECTED')).toBeNull();
    expect(solanaNotSubmittedReason('JUPITER_WALLET_REJECTED')).toBeNull();
  });
});

describe('Solana Swap: the same separation', () => {
  async function swap(options: { storage?: (dir: string) => ExecutionStorage } = {}) {
    const env = createMockedSolanaJupiter({}), wallet = createMockedSolanaWallet();
    env.fund(wallet.owner, 3_000_000_000n, { USDC: 100_000_000n });
    const dir = await mkdtemp(join(tmpdir(), 'flofi-submit-checks-swap-'));
    const fault: { blockHeight: Error | null } = { blockHeight: null };
    const service = createJupiterService({ http: env.http, provenance: 'MOCKED', executionEnabled: true, now: () => Date.parse('2026-10-01T12:00:00.000Z'),
      ...options.storage ? { storage: options.storage(dir) } : { journalDir: dir },
      rpc: async (method, params) => { if (method === 'getBlockHeight' && fault.blockHeight) throw fault.blockHeight; return env.rpc(method, params); } });
    const workflow: SemanticWorkflow = { schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, resourceEdges: [],
      nodes: [createSolanaSwapNode('node-002', { network: 'Solana', from: 'USDC', to: 'SOL', amount: '10', slippage: '50' })] };
    const simulated = await service.simulate(workflow, wallet.owner);
    const record = await service.review(simulated.id, simulated.review.commitment, workflow);
    const begun = await service.begin(record.id, wallet.owner, workflow);
    return { env, wallet, service, record, begun, fault };
  }
  for (const [name, failure] of INFRASTRUCTURE) it(`a valid signed swap is never called a wallet change when the RPC fails at the last check (${name})`, async () => {
    const s = await swap();
    s.fault.blockHeight = failure;
    const refused = await s.service.submit(s.record.id, s.wallet.sign(s.begun.unsignedTransaction));
    expect(refused).toMatchObject({ notSubmitted: true, authorization: null, error: 'JUPITER_SUBMISSION_CHECK_UNAVAILABLE', attempt: { state: 'CANCELLED' } });
    expect(shown(refused)?.text).toMatch(/^Your wallet signed the transaction you reviewed, but FloFi could not complete its final checks/);
    expect(s.env.state.sent).toEqual([]);
  });
  it('a storage failure while claiming the signature is an infrastructure failure; changed bytes stay a wallet change', async () => {
    const stored = await swap({ storage: dir => failingStorage(dir, 'JUPITER_BUSY', name => name.endsWith('-signature')) });
    expect(await stored.service.submit(stored.record.id, stored.wallet.sign(stored.begun.unsignedTransaction))).toMatchObject({ notSubmitted: true, error: 'JUPITER_SUBMISSION_CHECK_UNAVAILABLE' });
    const changed = await swap(), bytes = Buffer.from(changed.wallet.sign(changed.begun.unsignedTransaction), 'base64');
    bytes[bytes.length - 1]! ^= 1;
    expect(await changed.service.submit(changed.record.id, bytes.toString('base64'))).toMatchObject({ notSubmitted: true, error: 'JUPITER_TRANSACTION_CHANGED' });
    expect(stored.env.state.sent).toEqual([]); expect(changed.env.state.sent).toEqual([]);
  });
  it('a valid signed swap with Phantom\'s Lighthouse assertions is still broadcast once', async () => {
    const s = await swap();
    const guarded = applyMockedPhantomLighthouseGuards(s.begun.unsignedTransaction, { lamportsAtLeast: 1n }, s.record.review.lookupTables);
    expect((await s.service.submit(s.record.id, s.wallet.sign(guarded))).attempt?.state).toBe('PENDING');
    expect(s.env.state.sent).toHaveLength(1);
  });
});

describe('submissionCheckFailure', () => {
  it('keeps a check\'s explicit refusal; anything else is an infrastructure failure with a bounded, secret-free cause', () => {
    expect(submissionCheckFailure(new Error('X_REVIEW_EXPIRED'), 'X', ['X_REVIEW_EXPIRED'])).toEqual({ code: 'X_REVIEW_EXPIRED', cause: 'X_REVIEW_EXPIRED' });
    expect(submissionCheckFailure(new Error('X_TRANSACTION_CHANGED'), 'X', ['X_REVIEW_EXPIRED'])).toEqual({ code: 'X_SUBMISSION_CHECK_UNAVAILABLE', cause: 'X_TRANSACTION_CHANGED' });
    expect(submissionCheckFailure(new TypeError('fetch failed: https://rpc.example/key=secret'), 'X', [])).toEqual({ code: 'X_SUBMISSION_CHECK_UNAVAILABLE', cause: 'TypeError' });
    expect(submissionCheckFailure(new Error('X_WRONG_CLUSTER', { cause: new Error('SOLANA_WRONG_CLUSTER') }), 'X', [])).toEqual({ code: 'X_SUBMISSION_CHECK_UNAVAILABLE',
      cause: 'X_WRONG_CLUSTER:SOLANA_WRONG_CLUSTER' });
    expect(submissionCheckFailure('not an error', 'X', [])).toEqual({ code: 'X_SUBMISSION_CHECK_UNAVAILABLE', cause: 'UNKNOWN' });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRIVY-UX-001: Privy signs only after FloFi's server matched the request to its reviewed attempt (or, for a message, to FloFi's
 * own sign-in message), and the providers' error contract holds: a refusal before Privy was asked is that refusal; a cancel in Privy is a
 * rejection (nothing signed); anything else after Privy was asked is unknown.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockedSolanaWallet, erc4337, erc7710 } from '@defi-workflow-engine/reference-compiler';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import { classifySigningFailure } from './flofi-signing';
import { solanaWire } from '../test-utils/solana-wire';

const gate = vi.fn(), depositGate = vi.fn(), setupGate = vi.fn(), messageGate = vi.fn();
const scheduledGate = vi.fn();
vi.mock('../app/flofi-wallet-action', () => ({ floFiDepositSigningGate: (...args: unknown[]) => depositGate(...args), floFiDepositSetupGate: (...args: unknown[]) => setupGate(...args), floFiSigningGate: (...args: unknown[]) => gate(...args), floFiMessageGate: (...args: unknown[]) => messageGate(...args), floFiScheduledPaymentGate: (...args: unknown[]) => scheduledGate(...args) }));
const privy = { ready: true, authenticated: true, embedded: [] as { ecosystem: string; address: string; imported: boolean }[], canSign: vi.fn<(ecosystem: string, address: string) => boolean>(() => true),
  signEvmTransaction: vi.fn(), signEvmMessage: vi.fn(), signSolanaTransaction: vi.fn(), signSolanaMessage: vi.fn(), signEvmTypedData: vi.fn(), signEvmAuthorization: vi.fn() };
let current: typeof privy | null = privy;
vi.mock('../accounts/privy-context', async importOriginal => ({ ...await importOriginal<object>(), currentFloFiPrivy: () => current }));
const { requestThroughPrivy, signReviewedDeposit } = await import('./flofi-privy-signer');

const OWNER = '0x' + '1'.repeat(40);
const evm = { op: 'evm_sign_transaction' as const, address: OWNER, signing: { flow: 'base-mainnet-transfer', runId: `bat-${'a'.repeat(32)}` },
  tx: { from: OWNER, to: '0x' + '2'.repeat(40), value: '0x1', data: '0x', chainId: '0x2105', nonce: '0x0', gas: '0x5208', maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1' } };
const SOLANA = createMockedSolanaWallet(), b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)), { wire: solanaUnsigned, message: solanaMessage } = solanaWire([SOLANA.owner]);
const solana = { op: 'solana_sign_transaction' as const, address: SOLANA.owner, chain: 'solana:mainnet' as const, transaction: b64(solanaUnsigned), signing: { flow: 'jupiter-swap', runId: `jupiter-${'b'.repeat(32)}` } };
/** `wire` with `signature` in one signature slot. */
const signedIn = (wire: Uint8Array, slot: number, signature: Uint8Array) => { const bytes = wire.slice(); bytes.set(signature, 1 + 64 * slot); return bytes; };
const SUMMARY = { flow: 'base-mainnet-transfer', runId: evm.signing.runId, network: 'Base', chain: 'eip155:8453', realFunds: true, action: 'Send', owner: OWNER,
  lines: [{ label: 'You send', value: '0.000000000000000001 ETH' }], expiresAt: null };
/** Privy's answer: the request's exact EIP-1559 fields (or a patched copy) with a well-formed signature. */
const signedEvm = (patch: Partial<erc7710.Eip1559> = {}) => erc7710.signedEip1559({ chainId: 8453n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n, gasLimit: 21_000n,
  to: evm.tx.to, value: 1n, data: '0x', ...patch }, 1, 0x1234n, 0x5678n).raw;
const code = async (run: Promise<unknown>) => run.then(() => 'OK', (error: Error) => error.message);

beforeEach(() => { vi.clearAllMocks(); current = privy; privy.ready = true; privy.authenticated = true; privy.embedded = []; privy.canSign.mockImplementation(() => true); });

describe('Privy signing behind the reviewed-attempt gate', () => {
  it('asks the server first and hands Privy exactly the reviewed EIP-1559 fields on the attempt’s chain', async () => {
    gate.mockResolvedValue({ ok: true, value: SUMMARY });
    privy.signEvmTransaction.mockResolvedValue(signedEvm());
    await expect(requestThroughPrivy(evm)).resolves.toEqual({ signedTransaction: signedEvm() });
    expect(gate).toHaveBeenCalledWith(evm);
    // Privy's confirmation screen states FloFi's own server summary of the reviewed attempt.
    expect(privy.signEvmTransaction).toHaveBeenCalledWith(OWNER, { to: evm.tx.to, value: '0x1', data: '0x', chainId: 8453, nonce: '0x0', gas: '0x5208',
      maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1' }, { title: 'FloFi reviewed strategy', action: 'Send',
      description: `Base (real funds) · You send: 0.000000000000000001 ETH · FloFi run ${evm.signing.runId}` });
    expect(gate.mock.invocationCallOrder[0]!).toBeLessThan(privy.signEvmTransaction.mock.invocationCallOrder[0]!);
  });
  it('drops bytes Privy signed with any field other than the approved one (never broadcast; the outcome is unknown)', async () => {
    gate.mockResolvedValue({ ok: true, value: SUMMARY });
    for (const patch of [{ nonce: 1n }, { maxFeePerGas: 20n }, { maxPriorityFeePerGas: 2n }, { gasLimit: 21_001n }, { chainId: 1n }, { value: 2n }, { to: '0x' + '3'.repeat(40) }]) {
      privy.signEvmTransaction.mockResolvedValueOnce(signedEvm(patch));
      expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
    }
    privy.signEvmTransaction.mockResolvedValueOnce('0x02abcdef');
    expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
    expect(classifySigningFailure('FLOFI_WALLET_SIGNATURE_UNKNOWN')).toBe('unknown');
  });
  it('never asks Privy when the server finds no matching Review, and reports that as a refusal before any signature', async () => {
    gate.mockResolvedValue({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
    expect(await code(requestThroughPrivy(solana))).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
    expect(privy.signEvmTransaction).not.toHaveBeenCalled();
    expect(privy.signSolanaTransaction).not.toHaveBeenCalled();
    expect(classifySigningFailure('FLOFI_WALLET_NO_MATCHING_REVIEW')).toBe('refused');
    gate.mockRejectedValue(new Error('network'));
    expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_REVIEW_UNAVAILABLE');
  });
  it('without a Privy session nothing is asked, and the refusal precedes any signature', async () => {
    privy.authenticated = false;
    expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_SIGN_IN_REQUIRED');
    current = null;
    expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_SIGN_IN_REQUIRED');
    expect(gate).not.toHaveBeenCalled();
    expect(classifySigningFailure('FLOFI_WALLET_SIGN_IN_REQUIRED')).toBe('refused');
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): Privy still loading is not an ended sign-in; nothing is asked or claimed', async () => {
    privy.ready = false;
    try {
      expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_NOT_READY'); expect(await code(requestThroughPrivy(solana))).toBe('FLOFI_WALLET_NOT_READY');
      expect(gate).not.toHaveBeenCalled(); expect(classifySigningFailure('FLOFI_WALLET_NOT_READY')).toBe('refused');
    } finally { privy.ready = true; }
  });
  it('refuses before the gate (claiming nothing) when this page cannot sign with the wallet: not listed, or not loaded yet', async () => {
    privy.canSign.mockImplementation(() => false);
    expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_ACCOUNT_MISMATCH');
    privy.embedded = [{ ecosystem: 'solana', address: solana.address, imported: false }];
    expect(await code(requestThroughPrivy(solana))).toBe('FLOFI_WALLET_NOT_READY');
    expect(privy.canSign).toHaveBeenCalledWith('solana', solana.address);
    expect(gate).not.toHaveBeenCalled();
    expect(privy.signEvmTransaction).not.toHaveBeenCalled();
    expect(privy.signSolanaTransaction).not.toHaveBeenCalled();
    expect(classifySigningFailure('FLOFI_WALLET_ACCOUNT_MISMATCH')).toBe('refused');
    expect(classifySigningFailure('FLOFI_WALLET_NOT_READY')).toBe('refused');
  });
  it('a cancel in Privy is a rejection; any other failure after Privy was asked is unknown, never a refusal', async () => {
    gate.mockResolvedValue({ ok: true, value: SUMMARY });
    privy.signEvmTransaction.mockRejectedValueOnce(new Error('User exited the modal'));
    expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_REJECTED');
    privy.signEvmTransaction.mockRejectedValueOnce(new Error('Request timed out'));
    expect(await code(requestThroughPrivy(evm))).toBe('FLOFI_WALLET_SUBMISSION_UNKNOWN');
    privy.signSolanaTransaction.mockRejectedValueOnce(new Error('iframe error'));
    expect(await code(requestThroughPrivy(solana))).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): Privy 3.53.1 wraps whatever ends its Solana transaction screen; only its own cancel sentence is a cancel.
    const wrapped = (text: string) => Object.assign(new Error('Failed to connect to wallet', { cause: new Error(text) }), { privyErrorCode: 'transaction_failure' });
    privy.signSolanaTransaction.mockRejectedValueOnce(wrapped('User exited the modal before submitting the transaction'));
    expect(await code(requestThroughPrivy(solana))).toBe('FLOFI_WALLET_REJECTED');
    for (const text of ['Request cancelled by the network', 'User exited the modal', 'transport']) {
      privy.signSolanaTransaction.mockRejectedValueOnce(wrapped(text));
      expect(await code(requestThroughPrivy(solana)), text).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
    }
    expect(classifySigningFailure('FLOFI_WALLET_REJECTED')).toBe('rejected');
    expect(classifySigningFailure('FLOFI_WALLET_SUBMISSION_UNKNOWN')).toBe('unknown');
  });
  it('signs the exact Solana wire transaction it was given and returns Privy’s signed bytes', async () => {
    gate.mockResolvedValue({ ok: true, value: SUMMARY });
    const signed = signedIn(solanaUnsigned, 0, SOLANA.signMessage(solanaMessage));
    privy.signSolanaTransaction.mockResolvedValueOnce(signed);
    await expect(requestThroughPrivy(solana)).resolves.toEqual({ signedTransaction: b64(signed) });
    expect(b64(privy.signSolanaTransaction.mock.calls[0]![1] as Uint8Array)).toBe(solana.transaction);
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): legacy and v0, behind a foreign fee payer and beside a co-signer that signed first: only this wallet\'s valid signature in its own slot leaves', async () => {
    gate.mockResolvedValue({ ok: true, value: SUMMARY });
    const other = createMockedSolanaWallet();
    for (const version of ['legacy', 0] as const) for (const signers of [[SOLANA.owner], [other.owner, SOLANA.owner], [SOLANA.owner, other.owner]]) {
      const slot = signers.indexOf(SOLANA.owner), { message } = solanaWire(signers, { version }), cosigned = slot === 0 && signers.length > 1;
      const { wire } = solanaWire(signers, { version, signatures: signers.map(key => cosigned && key === other.owner ? other.signMessage(message) : null) }), own = SOLANA.signMessage(message);
      const at = { ...solana, transaction: b64(wire) }, valid = signedIn(wire, slot, own);
      privy.signSolanaTransaction.mockResolvedValueOnce(valid);
      await expect(requestThroughPrivy(at)).resolves.toEqual({ signedTransaction: b64(valid) });
      // Privy's "Retry" signs another blockhash; another key, bytes that are no signature, another slot and a lost co-signature are dropped too.
      const retried = solanaWire(signers, { version, memo: 'other' }), answers: Uint8Array[] = [signedIn(retried.wire, slot, SOLANA.signMessage(retried.message)), signedIn(wire, slot, other.signMessage(message)),
        signedIn(wire, slot, new Uint8Array(64).fill(7)), wire, valid.slice(0, -1), ...signers.length > 1 ? [signedIn(wire, slot === 0 ? 1 : 0, own)] : [], ...cosigned ? [signedIn(valid, 1, new Uint8Array(64))] : []];
      for (const answer of answers) {
        privy.signSolanaTransaction.mockResolvedValueOnce(answer);
        expect(await code(requestThroughPrivy(at))).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
      }
    }
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): a transaction that cannot be read, or that this owner does not sign, never reaches the gate: no claim is spent', async () => {
    const stranger = createMockedSolanaWallet().owner, later = solanaUnsigned.slice(); later[65] = 0x81;
    for (const transaction of ['not base64!', '', b64(solanaUnsigned.slice(0, -1)), b64(Uint8Array.from([...solanaUnsigned, 0])), b64(later), b64(solanaWire([stranger]).wire),
      b64(solanaWire([SOLANA.owner], { signatures: [new Uint8Array(64).fill(3)] }).wire)])
      expect(await code(requestThroughPrivy({ ...solana, transaction }))).toBe('FLOFI_WALLET_REQUEST_INVALID');
    expect(gate).not.toHaveBeenCalled(); expect(privy.signSolanaTransaction).not.toHaveBeenCalled(); expect(classifySigningFailure('FLOFI_WALLET_REQUEST_INVALID')).toBe('refused');
  });
  it('signs a message only after the server confirmed it is FloFi’s own sign-in message for this wallet', async () => {
    messageGate.mockResolvedValueOnce({ ok: false, code: 'FLOFI_WALLET_MESSAGE_UNSUPPORTED' });
    expect(await code(requestThroughPrivy({ op: 'evm_sign_message', address: OWNER, message: 'Sign this arbitrary text' }))).toBe('FLOFI_WALLET_MESSAGE_UNSUPPORTED');
    expect(privy.signEvmMessage).not.toHaveBeenCalled();
    messageGate.mockResolvedValueOnce({ ok: true, value: null });
    privy.signSolanaMessage.mockResolvedValueOnce(new Uint8Array(64).fill(1));
    await expect(requestThroughPrivy({ op: 'solana_sign_message', address: solana.address, message: 'hello' })).resolves.toEqual({ signature: '01'.repeat(64) });
    expect(messageGate).toHaveBeenLastCalledWith('solana', solana.address, 'hello');
  });
});

describe('BUILD-FLOFI-EXECUTION-PERFORMANCE-001 Privy confirmation text', () => {
  it('states the Review deadline from FloFi\'s server summary, and nothing when there is none', async () => {
    const { privyReview } = await import('./flofi-privy-signer');
    const deadline = { ...SUMMARY, flow: 'base-mainnet-transfer', expiresAt: '2026-11-01T12:34:56.000Z' } as Parameters<typeof privyReview>[0];
    expect(privyReview(deadline, 0).description)
      .toBe('Base (real funds) · Confirm before 12:34:56 UTC · You send: 0.000000000000000001 ETH · FloFi run ' + evm.signing.runId);
    // In the person's own clock, with its offset (São Paulo is UTC-3; getTimezoneOffset is positive west of UTC).
    expect(privyReview(deadline, 180).description).toMatch(/· Confirm before 09:34:56 UTC-03:00 ·/);
    expect(privyReview(deadline, -330).description).toMatch(/· Confirm before 18:04:56 UTC\+05:30 ·/);
    expect(privyReview(SUMMARY as Parameters<typeof privyReview>[0]).description).not.toMatch(/Confirm before/);
  });
  it('a summary longer than the prompt keeps whole facts and says how many more FloFi shows', async () => {
    const { privyReview } = await import('./flofi-privy-signer');
    const long = { ...SUMMARY, lines: Array.from({ length: 30 }, (_, i) => ({ label: `Payment ${i + 1}`, value: '1.25 USDC to 0x1111…2222' })) } as Parameters<typeof privyReview>[0];
    const { description } = privyReview(long, 0), shown = description.match(/Payment \d+: 1\.25 USDC to 0x1111…2222/g)!.length;
    expect(description.length).toBeLessThanOrEqual(600);
    expect(shown).toBeGreaterThan(5);
    expect(description.endsWith(` · and ${30 - shown} more in FloFi · FloFi run ${SUMMARY.runId}`)).toBe(true);
  });
});

describe('typed data (BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003: a reviewed 0x Gasless trade or approval)', async () => {
  const { createTestWallet } = await import('../../../../packages/reference-reconciler/test/test-wallet.ts');
  const { eip712 } = await import('@defi-workflow-engine/reference-compiler');
  const wallet = createTestWallet(), stranger = createTestWallet();
  const typedData = { types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' },
    { name: 'verifyingContract', type: 'address' }], Permit: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' },
    { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' }] }, domain: { name: 'Global Dollar', version: '1', chainId: 4663,
    verifyingContract: '0x' + '5'.repeat(40) }, primaryType: 'Permit', message: { owner: wallet.address, spender: '0x000000000022d473030f116ddee9f6b43ac78ba3',
    value: '100000000', nonce: 0, deadline: '1800000000' } };
  const request = { op: 'evm_sign_typed_data' as const, address: wallet.address, typedData, signing: { flow: 'robinhood-swap', runId: `rhs-${'c'.repeat(24)}` } };
  const summary = { ...SUMMARY, flow: 'robinhood-swap', runId: request.signing.runId, network: 'Robinhood Chain', chain: 'eip155:4663', action: 'Token approval (signature)',
    lines: [{ label: 'Approve', value: '100 USDG' }] };
  it('asks the server first, then Privy, and returns only this wallet\'s signature of exactly the approved typed data', async () => {
    gate.mockResolvedValue({ ok: true, value: summary });
    const signature = wallet.signDigest(eip712.hashTypedData(typedData));
    privy.signEvmTypedData.mockResolvedValue(signature);
    await expect(requestThroughPrivy(request)).resolves.toEqual({ signature });
    expect(gate).toHaveBeenCalledWith(request);
    expect(privy.signEvmTypedData).toHaveBeenCalledWith(wallet.address, typedData, expect.objectContaining({ action: 'Token approval (signature)' }));
    expect(gate.mock.invocationCallOrder[0]!).toBeLessThan(privy.signEvmTypedData.mock.invocationCallOrder[0]!);
  });
  it('drops a signature by another key, refuses before Privy when the gate refuses, and maps a cancel to a rejection', async () => {
    gate.mockResolvedValue({ ok: true, value: summary });
    privy.signEvmTypedData.mockResolvedValueOnce(stranger.signDigest(eip712.hashTypedData(typedData)));
    expect(await code(requestThroughPrivy(request))).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
    gate.mockResolvedValueOnce({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    privy.signEvmTypedData.mockClear();
    expect(await code(requestThroughPrivy(request))).toBe('FLOFI_WALLET_NO_MATCHING_REVIEW');
    expect(privy.signEvmTypedData).not.toHaveBeenCalled();
    privy.signEvmTypedData.mockRejectedValueOnce(Object.assign(new Error('closed'), { privyErrorCode: 'user_exited_auth_flow' }));
    expect(classifySigningFailure(await code(requestThroughPrivy(request)))).not.toBe('refused');
  });
});

describe('EIP-7702 authorization (owner requirement: FloFi Wallet + Circle, the upgrade inside a Circle-paid group)', async () => {
  const { createTestWallet } = await import('../../../../packages/reference-reconciler/test/test-wallet.ts');
  const { erc4337 } = await import('@defi-workflow-engine/reference-compiler');
  const wallet = createTestWallet(), stranger = createTestWallet();
  const authorization = { chainId: 8453, contractAddress: erc4337.SIMPLE_7702_ACCOUNT_V0_8, nonce: '9' };
  const tuple = { chainId: 8453, address: erc4337.SIMPLE_7702_ACCOUNT_V0_8, nonce: 9n };
  const request = { op: 'evm_sign_authorization' as const, address: wallet.address, authorization, signing: { flow: 'base-circle-gas', runId: `wfr_${'a'.repeat(26)}` } };
  const summary = { ...SUMMARY, flow: 'base-circle-gas', runId: request.signing.runId, action: 'Smart account upgrade (signature)', lines: [{ label: 'Upgrade', value: 'x' }] };
  it('asks the server first (consent and tuple bound there), then Privy with exactly the tuple, and returns only this wallet\'s signature of it', async () => {
    gate.mockResolvedValue({ ok: true, value: summary });
    const signature = wallet.signDigest(erc4337.eip7702AuthorizationHash(tuple));
    privy.signEvmAuthorization.mockResolvedValue(signature);
    await expect(requestThroughPrivy(request)).resolves.toEqual({ signature });
    expect(gate).toHaveBeenCalledWith(request);
    expect(privy.signEvmAuthorization).toHaveBeenCalledWith(wallet.address, { chainId: 8453, contractAddress: erc4337.SIMPLE_7702_ACCOUNT_V0_8, nonce: 9n });
    expect(gate.mock.invocationCallOrder[0]!).toBeLessThan(privy.signEvmAuthorization.mock.invocationCallOrder[0]!);
  });
  it('never asks Privy without the consent the gate requires; drops a signature of another tuple or key (nothing used)', async () => {
    gate.mockResolvedValueOnce({ ok: false, code: 'FLOFI_WALLET_UPGRADE_CONSENT_REQUIRED' });
    expect(await code(requestThroughPrivy(request))).toBe('FLOFI_WALLET_UPGRADE_CONSENT_REQUIRED');
    expect(classifySigningFailure('FLOFI_WALLET_UPGRADE_CONSENT_REQUIRED')).toBe('refused');
    expect(privy.signEvmAuthorization).not.toHaveBeenCalled();
    gate.mockResolvedValue({ ok: true, value: summary });
    for (const signature of [stranger.signDigest(erc4337.eip7702AuthorizationHash(tuple)), wallet.signDigest(erc4337.eip7702AuthorizationHash({ ...tuple, nonce: 10n })),
      wallet.signDigest(erc4337.eip7702AuthorizationHash({ ...tuple, address: '0x' + '12'.repeat(20) }))]) {
      privy.signEvmAuthorization.mockResolvedValueOnce(signature);
      expect(await code(requestThroughPrivy(request))).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
    }
    privy.signEvmAuthorization.mockRejectedValueOnce(Object.assign(new Error('closed'), { privyErrorCode: 'user_exited_auth_flow' }));
    expect(await code(requestThroughPrivy(request))).toBe('FLOFI_WALLET_REJECTED');
  });
});

it('keeps the Cloak viewing challenge out of the server gate and rejects malformed or cross-wallet variants', async () => {
  const message = ['CLOAK_VIEWING_KEY_REGISTER',solana.address,'12345678-1234-4234-8234-123456789012','a'.repeat(64)].join('\n');
  const sign = (value: string) => requestThroughPrivy({ op: 'solana_sign_message', address: solana.address, message: value });
  try {
    vi.stubEnv('FLOFI_CLOAK_REVISION','');
    await expect(sign(message)).rejects.toThrow('FLOFI_WALLET_MESSAGE_UNSUPPORTED');
    vi.stubEnv('FLOFI_CLOAK_REVISION','a'.repeat(40));
    for (const bad of [message.replace(solana.address,'other'), message + '\nextra', message.slice(0,-1), 'CLOAK_VIEWING_KEY_REGISTER'])
      await expect(sign(bad)).rejects.toThrow('FLOFI_WALLET_MESSAGE_UNSUPPORTED');
    expect(messageGate).not.toHaveBeenCalled();
    messageGate.mockResolvedValueOnce({ ok: true, value: null });
    privy.signSolanaMessage.mockResolvedValueOnce(new Uint8Array(64).fill(1));
    await sign(message);
    expect(messageGate).toHaveBeenCalledWith('solana',solana.address,'CLOAK_VIEWING_KEY_REGISTER');
    expect(privy.signSolanaMessage).toHaveBeenCalledWith(solana.address,new TextEncoder().encode(message));
  } finally { vi.unstubAllEnvs(); }
});

describe('Managed Cloak signing with an inert message fixture', () => {
  // A well-formed message that can never be submitted. No network or wallet provider is used.
  const owner = createMockedSolanaWallet();
  const review = { id: 'a'.repeat(32), wallet: owner.owner, asset: 'SOL' as const, amount: '10000000',
    commitment: '1'.repeat(64), expiresAt: 0 };
  const wire = Uint8Array.from(atob(solana.transaction), c => c.charCodeAt(0));
  const run = (prompting?: () => void, setup?: boolean) => signReviewedDeposit(review, 'receipt', wire, () => {}, prompting, setup);
  const answer = (message: Uint8Array) => {
    const bytes = message.slice();
    bytes.set(owner.signMessage(message.slice(65)), 1);
    return bytes;
  };
  const allowed = (action = 'Deposit 0.010000000 SOL') => ({ ok: true, value: { expiresAt: new Date(review.expiresAt).toISOString(),
    title: 'FloFi reviewed deposit', action, description: 'Public deposit' } });
  /** The person closed Privy's Solana transaction screen: what the bridge (`privy-client.tsx`) makes of the SDK's coded error, whose cause is the plain reason. */
  const closed = () => new Error('PRIVY_USER_CANCELLED', { cause: Object.assign(new Error('Failed to connect to wallet',
    { cause: new Error('User exited the modal before submitting the transaction') }), { privyErrorCode: 'transaction_failure' }) });
  beforeEach(() => {
    vi.stubEnv('FLOFI_CLOAK_REVISION', 'a'.repeat(40));
    review.expiresAt = Date.now() + 60_000;
    for (const mock of [privy.signSolanaTransaction, depositGate, setupGate]) mock.mockReset();
    depositGate.mockResolvedValue(allowed());
    return () => vi.unstubAllEnvs();
  });

  it('shows the reviewed amount and local deadline and returns only the same message signed by the intended wallet', async () => {
    privy.signSolanaTransaction.mockImplementationOnce(async (_: string, bytes: Uint8Array) => answer(bytes));
    await expect(run()).resolves.toEqual(answer(wire));
    expect(depositGate).toHaveBeenCalledWith(review, 'receipt', solana.transaction);
    expect(privy.signSolanaTransaction).toHaveBeenCalledWith(owner.owner, wire,
      expect.objectContaining({ action: 'Deposit 0.010000000 SOL', description: expect.stringContaining('Confirm before') }));
    expect(gate).not.toHaveBeenCalled();
    expect(setupGate).not.toHaveBeenCalled();
  });

  it('does not open a prompt on refusal or after a session change, and never retries a rejection or an unknown outcome', async () => {
    // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): the server's own code, and a server that never answered, are told apart from a wallet that changed.
    const prompting = vi.fn();
    depositGate.mockResolvedValueOnce({ ok: false, code: 'CLOAK_SIMULATION_FAILED' }).mockRejectedValueOnce(Error('fetch failed'))
      .mockImplementationOnce(async () => { current = null; return allowed(); });
    for (const expected of ['CLOAK_SIMULATION_FAILED', 'CLOAK_RPC_UNAVAILABLE', 'CLOAK_WALLET_DEPOSIT_UNSUPPORTED']) expect(await code(run(prompting))).toBe(expected);
    expect(privy.signSolanaTransaction).not.toHaveBeenCalled();
    expect(prompting).not.toHaveBeenCalled();
    current = privy;
    privy.signSolanaTransaction.mockRejectedValueOnce(closed()).mockRejectedValueOnce(Error('transport'));
    expect(await code(run())).toBe('FLOFI_WALLET_REJECTED');
    expect(await code(run())).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
    expect(privy.signSolanaTransaction).toHaveBeenCalledTimes(2);
  });

  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): signs with the current Privy context when a render created it again during the gate, and says the wallet is asked only then', async () => {
    const order: string[] = [], renewed = { ...privy, signSolanaTransaction: vi.fn(async (_: string, bytes: Uint8Array) => { order.push('privy'); return answer(bytes); }) };
    depositGate.mockImplementationOnce(async () => { order.push('gate'); current = renewed; return allowed(); });
    await expect(run(() => { order.push('prompting'); })).resolves.toEqual(answer(wire));
    expect(order).toEqual(['gate', 'prompting', 'privy']);
    expect(privy.signSolanaTransaction).not.toHaveBeenCalled();
  });

  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): still refuses when the person, their session or the wallet changed during the gate', async () => {
    const ask = vi.fn(async (_: string, bytes: Uint8Array) => answer(bytes));
    for (const change of [{ userId: 'did:privy:other' }, { authenticated: false }, { ready: false }, { canSign: vi.fn(() => false) }]) {
      current = privy;
      depositGate.mockImplementationOnce(async () => { current = { ...privy, signSolanaTransaction: ask, ...change }; return allowed(); });
      expect(await code(run())).toBe('CLOAK_WALLET_DEPOSIT_UNSUPPORTED');
    }
    expect(ask).not.toHaveBeenCalled();
    expect(privy.signSolanaTransaction).not.toHaveBeenCalled();
  });

  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P07): asks the setup gate, and only it, for the Review\'s lookup table', async () => {
    setupGate.mockResolvedValueOnce(allowed('Prepare an address table')).mockResolvedValueOnce({ ok: false, code: 'CLOAK_LOOKUP_TABLE_REQUIRED' });
    privy.signSolanaTransaction.mockImplementationOnce(async (_: string, bytes: Uint8Array) => answer(bytes));
    await expect(run(undefined, true)).resolves.toEqual(answer(wire));
    expect(setupGate).toHaveBeenCalledWith(review, 'receipt', solana.transaction);
    expect(privy.signSolanaTransaction).toHaveBeenCalledWith(owner.owner, wire, expect.objectContaining({ action: 'Prepare an address table' }));
    expect(await code(run(undefined, true))).toBe('CLOAK_LOOKUP_TABLE_REQUIRED');
    expect(privy.signSolanaTransaction).toHaveBeenCalledTimes(1);
    expect(depositGate).not.toHaveBeenCalled();
    expect(gate).not.toHaveBeenCalled();
  });

  it('drops changed messages, foreign signatures and signatures returned after sign-out', async () => {
    privy.signSolanaTransaction.mockImplementationOnce(async (_: string, bytes: Uint8Array) => {
      bytes[66] = 4;
      return answer(bytes);
    }).mockResolvedValueOnce(Uint8Array.from([1, ...new Uint8Array(64).fill(1), ...wire.slice(65)]))
      .mockImplementationOnce(async () => { privy.authenticated = false; return answer(wire); });
    for (let i = 0; i < 3; i++) expect(await code(run())).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
    expect(privy.signSolanaTransaction).toHaveBeenCalledTimes(3);
  });
});

describe('MASTER-003 P02: the transaction that also upgrades the address', () => {
  it('Privy receives exactly the approved authorization, and only the bytes that carry it leave this browser', async () => {
    const owner = await evmWallet(), from = owner.address.toLowerCase(), tuple = { chainId: 8453, address: erc4337.SIMPLE_7702_ACCOUNT_V0_8, nonce: 1n };
    const signed = erc4337.signedEip7702Authorization(tuple, await owner.signDigest(erc4337.eip7702AuthorizationHash(tuple)), from), authorization = { contractAddress: tuple.address, nonce: '0x1', signature: '0x' + signed.r.slice(2) + signed.s.slice(2) + (signed.yParity + 27).toString(16) };
    const request = { ...evm, address: from, signing: { flow: 'base-wallet-batch', runId: 'wfr_' + 'a'.repeat(26) }, tx: { ...evm.tx, from, to: from, authorization } };
    const base = { chainId: 8453n, nonce: 0n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n, gasLimit: 21_000n, to: from, value: 1n, data: '0x' }, { raw } = await owner.signTransaction({ ...base, authorization: signed });
    gate.mockResolvedValue({ ok: true, value: SUMMARY });
    privy.signEvmTransaction.mockResolvedValueOnce(raw);
    await expect(requestThroughPrivy(request)).resolves.toEqual({ signedTransaction: raw });
    expect(privy.signEvmTransaction).toHaveBeenCalledWith(from, expect.objectContaining({ to: from, nonce: '0x0', authorization }), expect.anything());
    // Privy dropped the list, or signed another one: the bytes are dropped too.
    const other = { ...tuple, address: '0x' + '9'.repeat(40) }, foreign = erc4337.signedEip7702Authorization(other, await owner.signDigest(erc4337.eip7702AuthorizationHash(other)), from);
    for (const bytes of [(await owner.signTransaction(base)).raw, (await owner.signTransaction({ ...base, authorization: foreign })).raw]) {
      privy.signEvmTransaction.mockResolvedValueOnce(bytes); expect(await code(requestThroughPrivy(request))).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN');
    }
  });
});

describe('BUILD-FLOFI-AUTOMATION-SOLANA-003: one transaction of a scheduled payment plan', async () => {
  const { base58Encode, compileMessageV0, serializeMessageV0, serializeSignedTransaction, toBase64 } = await import('@defi-workflow-engine/reference-compiler'), { generateKeyPairSync, sign } = await import('node:crypto'), { signScheduledTransaction } = await import('./flofi-privy-signer');
  const key = () => { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { address: base58Encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)), by: (m: Uint8Array) => new Uint8Array(sign(null, m, privateKey)) }; };
  const owner = key(), seal = key(), REVIEW = { title: 'Scheduled payment 1 of 2', action: 'Pay 25 USDC', description: 'x', later: true };
  const message = (n: number) => serializeMessageV0(compileMessageV0(owner.address, [{ programId: '11111111111111111111111111111111', accounts: [{ pubkey: owner.address, isSigner: true, isWritable: true }, { pubkey: seal.address, isSigner: true, isWritable: false }], data: Uint8Array.of(n) }], base58Encode(new Uint8Array(32).fill(7)), {}));
  const wire = (m: Uint8Array, mine: Uint8Array | null) => serializeSignedTransaction([mine, seal.by(m)], m), asked = message(1);
  beforeEach(() => { scheduledGate.mockReset(); scheduledGate.mockResolvedValue({ ok: true, value: REVIEW }); privy.canSign.mockReturnValue(true); });
  it('is asked for only after the server says its plan waits for it, in the server’s words, and comes back unchanged', async () => {
    privy.signSolanaTransaction.mockResolvedValue(wire(asked, owner.by(asked)));
    expect(await signScheduledTransaction(owner.address, 'sp_x', toBase64(wire(asked, null)))).toBe(toBase64(wire(asked, owner.by(asked))));
    expect(scheduledGate).toHaveBeenCalledWith(owner.address, 'sp_x', toBase64(wire(asked, null))); expect(privy.signSolanaTransaction).toHaveBeenCalledWith(owner.address, wire(asked, null), REVIEW);
    scheduledGate.mockResolvedValue({ ok: false, code: 'SCHEDULED_PAYMENT_CHANGED_BY_WALLET' }); privy.signSolanaTransaction.mockClear();
    expect(await code(signScheduledTransaction(owner.address, 'sp_x', toBase64(wire(asked, null))))).toBe('SCHEDULED_PAYMENT_CHANGED_BY_WALLET'); expect(privy.signSolanaTransaction).not.toHaveBeenCalled();
  });
  it('is dropped when Privy answers with anything else, and a refusal there is the person’s', async () => {
    const other = message(2), ask = () => code(signScheduledTransaction(owner.address, 'sp_x', toBase64(wire(asked, null))));
    for (const answer of [wire(other, owner.by(other)), wire(asked, seal.by(asked)), wire(asked, null)]) { privy.signSolanaTransaction.mockResolvedValueOnce(answer); expect(await ask()).toBe('FLOFI_WALLET_SIGNATURE_UNKNOWN'); }
    privy.signSolanaTransaction.mockRejectedValueOnce(new Error('PRIVY_USER_CANCELLED')); expect(await ask()).toBe('FLOFI_WALLET_REJECTED');
    expect(await code(signScheduledTransaction(seal.address, 'sp_x', toBase64(wire(asked, null))))).toBe('FLOFI_WALLET_REQUEST_INVALID');
  });
});

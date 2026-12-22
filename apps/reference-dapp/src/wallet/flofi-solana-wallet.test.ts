// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTH-WALLETS-001: FloFi Wallet works through the existing Solana wallet module unchanged (explicit selection, exact-bytes
// signing, session retirement), signs only for a bound reviewed run, and returns only the same transaction with the owner's signature.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockedSolanaWallet } from '@defi-workflow-engine/reference-compiler';
import { solanaWire } from '../test-utils/solana-wire';

const OWNER = createMockedSolanaWallet().owner, PAYER = createMockedSolanaWallet().owner, COSIGNER = createMockedSolanaWallet().owner;
const { wire: unsigned } = solanaWire([OWNER]);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const signedWire = () => { const bytes = unsigned.slice(); bytes.fill(5, 1, 65); return bytes; };
const SIGNING = { flow: 'jupiter-swap', runId: 'jupiter-' + 'c'.repeat(32) };

async function setup(request: (input: unknown) => Promise<unknown> = async () => ({ signedTransaction: b64(signedWire()) })) {
  vi.resetModules();
  vi.stubGlobal('window', new EventTarget());
  const solana = await import('./solana-wallet'), channel = await import('./flofi-wallet-channel'), module = await import('./flofi-solana-wallet');
  const deps = { request: vi.fn(request), connected: vi.fn() };
  const wallet = module.createFloFiSolanaWallet(OWNER, module.FLOFI_WALLET_NAME, deps as never);
  const unregister = solana.registerSolanaWallet(wallet);
  return { solana, channel, module, wallet, deps, unregister };
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('FloFi Wallet as a Wallet Standard wallet', () => {
  it('is offered on Solana mainnet only and connects (silently too) to the account’s own address', async () => {
    const { solana, deps } = await setup();
    expect(solana.solanaWalletChoices('solana:mainnet').map(choice => choice.name)).toEqual(['FloFi Wallet']);
    // Never advertised for Devnet or Testnet.
    expect(solana.solanaWalletNames('solana:devnet')).toEqual([]);
    const session = await solana.connectSolanaWallet('FloFi Wallet', 'solana:mainnet', 'JUPITER', { silent: true });
    expect(session.account.address).toBe(OWNER);
    expect(deps.connected).toHaveBeenCalledWith(OWNER, true);
  });
  it('ignores another script registering the FloFi Wallet name through the global event', async () => {
    const { solana } = await setup();
    const impostor = { name: 'FloFi Wallet', chains: ['solana:mainnet'], accounts: [], features: { 'standard:connect': {}, 'solana:signTransaction': {} } };
    window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: (api: { register(w: unknown): void }) => api.register(impostor) }));
    expect(solana.solanaWallets('solana:mainnet').filter(wallet => wallet.name === 'FloFi Wallet')).toHaveLength(1);
    await expect(solana.connectSolanaWallet('FloFi Wallet')).resolves.toBeTruthy();
  });
  it('signs the exact transaction through signWithSolanaWallet when the store bound its reviewed run', async () => {
    const { solana, channel, wallet, deps } = await setup();
    const session = await solana.connectSolanaWallet('FloFi Wallet');
    channel.bindFloFiSigning(session.wallet, SIGNING);
    expect(await solana.signWithSolanaWallet(session, b64(unsigned))).toBe(b64(signedWire()));
    expect(deps.request).toHaveBeenCalledWith({ op: 'solana_sign_transaction', address: OWNER, chain: 'solana:mainnet', transaction: b64(unsigned), signing: SIGNING });
    expect(session.wallet).toBe(wallet);
  });
  it('refuses a Devnet or Testnet transaction before asking FloFi Wallet, even with a bound run', async () => {
    const { solana, wallet, channel, deps } = await setup();
    const account = (await solana.connectSolanaWallet('FloFi Wallet')).account;
    const sign = (wallet.features['solana:signTransaction'] as { signTransaction: (...inputs: unknown[]) => Promise<unknown> }).signTransaction;
    for (const chain of ['solana:devnet', 'solana:testnet']) {
      channel.bindFloFiSigning(wallet, SIGNING);
      await expect(sign({ account, transaction: unsigned, chain })).rejects.toThrow('FLOFI_WALLET_NETWORK_UNSUPPORTED');
    }
    expect(deps.request).not.toHaveBeenCalled();
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): signs legacy and v0 transactions in the owner\'s own slot, whoever pays the fee and whoever signed first', async () => {
    const other = new Uint8Array(64).fill(6), into = (wire: Uint8Array, slot: number) => { const bytes = wire.slice(); bytes.fill(5, 1 + 64 * slot, 65 + 64 * slot); return bytes; };
    for (const version of ['legacy', 0] as const) for (const [signers, slot, signatures] of [[[OWNER], 0, [null]], [[PAYER, OWNER], 1, [null, null]], [[OWNER, COSIGNER], 0, [null, other]],
      [[OWNER, PAYER, COSIGNER], 0, [null, null, other]]] as const) {
      const { wire } = solanaWire(signers, { version, signatures }), { solana, channel, deps, wallet } = await setup(async () => ({ signedTransaction: b64(into(wire, slot)) }));
      expect((wallet.features['solana:signTransaction'] as { supportedTransactionVersions: unknown }).supportedTransactionVersions).toEqual(['legacy', 0]);
      const session = await solana.connectSolanaWallet('FloFi Wallet');
      channel.bindFloFiSigning(session.wallet, SIGNING);
      expect(await solana.signWithSolanaWallet(session, b64(wire))).toBe(b64(into(wire, slot)));
      expect(deps.request).toHaveBeenCalledTimes(1);
      // The same answer in another signer's slot, or with a co-signer's signature lost, is dropped.
      if (signers.length > 1) for (const answer of [into(wire, slot === 0 ? 1 : 0), Uint8Array.from([...into(wire, slot)].map((byte, i) => byte === 6 && i < 1 + 64 * signers.length ? 0 : byte))]) {
        if (b64(answer) === b64(into(wire, slot))) continue;
        const dropped = await setup(async () => ({ signedTransaction: b64(answer) })), again = await dropped.solana.connectSolanaWallet('FloFi Wallet');
        dropped.channel.bindFloFiSigning(again.wallet, SIGNING);
        await expect(dropped.solana.signWithSolanaWallet(again, b64(wire))).rejects.toThrow('FLOFI_WALLET_SIGNATURE_UNKNOWN');
      }
    }
  });
  it('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): refuses, before asking anything, bytes it cannot read or that this owner does not sign', async () => {
    const v0 = solanaWire([OWNER]), legacy = solanaWire([OWNER], { version: 'legacy' });
    const later = v0.wire.slice(); later[65] = 0x81;
    for (const [name, bytes] of [['a later version', later], ['a byte after a v0 message', Uint8Array.from([...v0.wire, 0])], ['a byte after a legacy message', Uint8Array.from([...legacy.wire, 0])],
      ['two slots for one signer', Uint8Array.from([2, ...new Array<number>(128).fill(0), ...v0.message])], ['a stranger\'s v0', solanaWire([PAYER]).wire], ['a stranger\'s legacy', solanaWire([PAYER], { version: 'legacy' }).wire],
      ['an owner slot already signed', solanaWire([OWNER], { signatures: [new Uint8Array(64).fill(4)] }).wire], ['a cut transaction', legacy.wire.slice(0, -1)]] as const) {
      const { solana, channel, deps } = await setup(), session = await solana.connectSolanaWallet('FloFi Wallet');
      channel.bindFloFiSigning(session.wallet, SIGNING);
      await expect(solana.signWithSolanaWallet(session, b64(bytes)), name).rejects.toThrow('FLOFI_WALLET_REQUEST_INVALID');
      expect(deps.request, name).not.toHaveBeenCalled();
    }
  });
  it('refuses a signature with no bound run before asking FloFi Wallet', async () => {
    const { solana, deps } = await setup();
    const session = await solana.connectSolanaWallet('FloFi Wallet');
    await expect(solana.signWithSolanaWallet(session, b64(unsigned))).rejects.toThrow('FLOFI_WALLET_FLOW_NOT_SUPPORTED');
    expect(deps.request).not.toHaveBeenCalled();
  });
  it.each([
    ['another message', () => { const bytes = signedWire(); bytes[bytes.length - 1]! ^= 1; return bytes; }],
    ['no signature', () => unsigned.slice()],
    ['another length', () => Uint8Array.from([...signedWire(), 0])],
  ])('drops a signed answer with %s', async (_name, answer) => {
    const { solana, channel } = await setup(async () => ({ signedTransaction: b64(answer()) }));
    const session = await solana.connectSolanaWallet('FloFi Wallet');
    channel.bindFloFiSigning(session.wallet, SIGNING);
    await expect(solana.signWithSolanaWallet(session, b64(unsigned))).rejects.toThrow('FLOFI_WALLET_SIGNATURE_UNKNOWN');
  });
  it('carries 4001 only for a cancel before Sign; any later failure never reads as a rejection', async () => {
    for (const [code, expected] of [['FLOFI_WALLET_REJECTED', { code: 4001, message: 'FLOFI_WALLET_REJECTED' }],
      ['FLOFI_WALLET_NO_MATCHING_REVIEW', { message: 'FLOFI_WALLET_NO_MATCHING_REVIEW' }], ['FLOFI_WALLET_CLOSED', { message: 'FLOFI_WALLET_SIGNATURE_UNKNOWN' }]] as const) {
      const { solana, channel } = await setup(async () => { throw new Error(code); });
      const session = await solana.connectSolanaWallet('FloFi Wallet');
      channel.bindFloFiSigning(session.wallet, SIGNING);
      const error = await solana.signWithSolanaWallet(session, b64(unsigned)).catch((cause: { code?: number; message: string }) => cause);
      expect(error).toMatchObject(expected);
      if (code !== 'FLOFI_WALLET_REJECTED') { expect((error as { code?: unknown }).code).toBeUndefined(); expect((error as Error).message).not.toMatch(/reject|declin|denied|cancel/i); }
    }
  });
  it('signs FloFi’s sign-in text through signSolanaMessage and returns the 64-byte signature', async () => {
    const { solana, deps } = await setup(async () => ({ signature: 'ab'.repeat(64) }));
    const session = await solana.connectSolanaWallet('FloFi Wallet');
    const signature = await solana.signSolanaMessage(session, 'flofi.xyz wants you to sign in with your Solana account:');
    expect(Buffer.from(signature, 'base64').toString('hex')).toBe('ab'.repeat(64));
    expect(deps.request).toHaveBeenCalledWith({ op: 'solana_sign_message', address: OWNER, message: 'flofi.xyz wants you to sign in with your Solana account:' });
  });
  it('retires every session when FloFi Wallet leaves the account', async () => {
    const { solana, module, wallet, unregister } = await setup();
    const session = await solana.connectSolanaWallet('FloFi Wallet'), changed = vi.fn();
    solana.subscribeSolanaSession(session, changed);
    await module.retireFloFiSolanaWallet(wallet); unregister();
    expect(changed).toHaveBeenCalledWith(null);
    await expect(solana.signWithSolanaWallet(session, b64(unsigned))).rejects.toThrow('JUPITER_WALLET_CHANGED');
  });
  it('accepts only the same transaction with a non-zero first signature', async () => {
    const { module } = await setup();
    expect(module.signedSameTransaction(unsigned, signedWire())).toBe(true);
    expect(module.signedSameTransaction(unsigned, unsigned)).toBe(false);
  });
});

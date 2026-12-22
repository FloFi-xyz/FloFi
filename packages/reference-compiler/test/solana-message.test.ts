// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P05): the strict reader of a Solana wire transaction, legacy or v0, that a FloFi Wallet request passes before
 * anything is claimed or shown. A legacy message is the v0 one without its version byte and its (empty) lookup list, so every shape is read in both
 * forms. Disposable keys and recorded transactions only; no network.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { base58Encode, compileMessageV0, fromBase64, parseMessageV0, parseSolanaMessage, parseSolanaWire, parseTransaction, publicKeyBytes, serializeMessageV0, serializeSignedTransaction,
  solanaSignerSlot, type SolanaInstruction } from '../src/solana.js';
import { createMockedSolanaWallet } from '../src/jupiter-mock.js';

const OWNER = createMockedSolanaWallet().owner, PAYER = createMockedSolanaWallet().owner, COSIGNER = createMockedSolanaWallet().owner, PROGRAM = createMockedSolanaWallet().owner,
  ACCOUNT = createMockedSolanaWallet().owner, TABLE = createMockedSolanaWallet().owner, LOOKED_UP = createMockedSolanaWallet().owner, BLOCKHASH = base58Encode(new Uint8Array(32).fill(7));
const instruction = (signers: readonly string[], extra: readonly string[] = [ACCOUNT]): SolanaInstruction => ({ programId: PROGRAM, data: Uint8Array.of(1, 2, 3),
  accounts: [...signers.map(pubkey => ({ pubkey, isSigner: true, isWritable: true })), ...extra.map(pubkey => ({ pubkey, isSigner: false, isWritable: false }))] });
const v0Of = (signers: readonly string[]) => serializeMessageV0(compileMessageV0(signers[0]!, [instruction(signers)], BLOCKHASH, {}));
const legacyOf = (v0: Uint8Array) => v0.slice(1, -1);
const wireOf = (message: Uint8Array, slots: number, filled: readonly number[] = []) => serializeSignedTransaction(Array.from({ length: slots }, (_, i) => filled.includes(i) ? new Uint8Array(64).fill(9) : null), message);
const code = (run: () => unknown) => { try { run(); return 'OK'; } catch (cause) { return (cause as Error).message; } };
const patched = (bytes: Uint8Array, at: number, ...values: number[]) => { const copy = bytes.slice(); copy.set(values, at < 0 ? copy.length + at : at); return copy; };

describe('P05: a legacy or v0 Solana wire transaction, read strictly', () => {
  it.each([['the owner pays', [OWNER], 0], ['a foreign fee payer', [PAYER, OWNER], 1], ['a co-signer after the owner', [OWNER, COSIGNER], 0], ['three signers', [OWNER, PAYER, COSIGNER], 0]] as const)(
    '%s: both forms name the same signers, accounts, blockhash and instructions', (_name, signers, slot) => {
      const v0 = v0Of(signers), legacy = legacyOf(v0), reference = parseMessageV0(v0);
      for (const [version, message] of [[0, v0], ['legacy', legacy]] as const) {
        const wire = parseSolanaWire(wireOf(message, signers.length));
        expect(wire).toMatchObject({ version, signers, parsed: { version, ...reference } });
        expect(wire.message).toEqual(message); expect(wire.parsed.blockhash).toBe(BLOCKHASH);
        expect(solanaSignerSlot(wire, OWNER)).toBe(slot);
        // An account that only appears in an instruction, or a stranger, is not a signer.
        for (const other of [ACCOUNT, PROGRAM, TABLE]) expect(solanaSignerSlot(wire, other)).toBeNull();
        // The owner's own slot must be empty; another signer's filled slot changes nothing for the owner.
        expect(solanaSignerSlot(parseSolanaWire(wireOf(message, signers.length, [slot])), OWNER)).toBeNull();
        if (signers.length > 1) expect(solanaSignerSlot(parseSolanaWire(wireOf(message, signers.length, [slot === 0 ? 1 : 0])), OWNER)).toBe(slot);
      }
    });
  it('v0 lookup tables: read exactly as FloFi\'s own compiler reads them, and never in a legacy message', () => {
    const message = serializeMessageV0(compileMessageV0(OWNER, [instruction([OWNER], [LOOKED_UP])], BLOCKHASH, { [TABLE]: [LOOKED_UP] }));
    const wire = parseSolanaWire(wireOf(message, 1));
    expect(wire.parsed.lookups).toEqual([{ table: TABLE, writable: [], readonly: [0] }]); expect(wire.parsed).toMatchObject(parseMessageV0(message));
    // Without its version byte the lookup list is only trailing bytes.
    expect(code(() => parseSolanaMessage(message.slice(1)))).toBe('SOLANA_MESSAGE_INVALID');
  });
  it('every recorded mainnet transaction of the fixtures is accepted, with the same content', () => {
    const wires: Uint8Array[] = [], directory = new URL('./fixtures/', import.meta.url);
    const visit = (value: unknown): void => {
      if (typeof value === 'string' && value.length > 200 && value.length < 1_700 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
        try { const bytes = fromBase64(value, 2_048), { message } = parseTransaction(bytes); parseMessageV0(message); wires.push(bytes); } catch { /* not a transaction */ }
      } else if (Array.isArray(value)) value.forEach(visit); else if (value && typeof value === 'object') Object.values(value).forEach(visit);
    };
    for (const file of readdirSync(directory).filter(name => name.endsWith('.json'))) visit(JSON.parse(readFileSync(new URL(file, directory), 'utf8')));
    expect(wires.length).toBeGreaterThan(20);
    for (const bytes of wires) {
      const wire = parseSolanaWire(bytes);
      expect(wire).toMatchObject({ version: 0, parsed: parseMessageV0(wire.message) });
    }
  });
  it.each([['v0', (bytes: Uint8Array) => bytes], ['legacy', legacyOf]] as const)('%s: refuses anything that is not exactly one well-formed transaction', (_name, form) => {
    const one = form(v0Of([OWNER])), two = form(v0Of([PAYER, OWNER])), head = form === legacyOf ? 0 : 1, wire = wireOf(one, 1);
    // Cut short anywhere, or with one byte more.
    for (const length of [0, 1, 64, 65, 66, 70, wire.length - 1]) expect(code(() => parseSolanaWire(wire.slice(0, length))), String(length)).not.toBe('OK');
    expect(code(() => parseSolanaWire(Uint8Array.from([...wire, 0])))).toBe('SOLANA_MESSAGE_INVALID');
    // The slots are exactly the message's signers.
    expect(code(() => parseSolanaWire(wireOf(one, 2)))).toBe('SOLANA_SIGNATURE_COUNT_INVALID'); expect(code(() => parseSolanaWire(wireOf(two, 1)))).toBe('SOLANA_SIGNATURE_COUNT_INVALID');
    expect(code(() => parseSolanaWire(Uint8Array.from([0, ...one])))).toBe('SOLANA_SIGNATURE_COUNT_INVALID');
    // A slot count written in more bytes than it needs, and an account count above what the format can hold.
    expect(code(() => parseSolanaWire(Uint8Array.from([0x81, 0, ...new Array(64).fill(0), ...one])))).toBe('SOLANA_LENGTH_INVALID');
    expect(code(() => parseSolanaMessage(Uint8Array.from([...one.slice(0, head + 3), 0xff, 0xff, 0x7f, ...one.slice(head + 4)])))).toBe('SOLANA_LENGTH_INVALID');
    // No writable signer, no signer, more read-only accounts than there are.
    expect(code(() => parseSolanaMessage(patched(one, head + 1, 1)))).toBe('SOLANA_MESSAGE_INVALID'); expect(code(() => parseSolanaMessage(patched(one, head + 2, 9)))).toBe('SOLANA_MESSAGE_INVALID');
    expect(code(() => parseSolanaMessage(patched(one, head, 0)))).toBe('SOLANA_MESSAGE_INVALID');
    // The same account twice; a program in the fee payer's place or outside the accounts; an account index outside them.
    expect(code(() => parseSolanaMessage(patched(two, head + 4 + 32, ...publicKeyBytes(PAYER))))).toBe('SOLANA_MESSAGE_INVALID');
    const program = head + 3 + 1 + 32 * parseSolanaMessage(one).staticKeys.length + 32 + 1;
    for (const index of [0, 200]) expect(code(() => parseSolanaMessage(patched(one, program, index)))).toBe('SOLANA_MESSAGE_INVALID');
    expect(code(() => parseSolanaMessage(patched(one, program + 2, 200)))).toBe('SOLANA_MESSAGE_INVALID');
  });
  it('refuses every later version, one form dressed as the other, an oversized transaction and an empty lookup', () => {
    const v0 = v0Of([OWNER]), legacy = legacyOf(v0);
    for (const version of [1, 2, 127]) expect(code(() => parseSolanaMessage(patched(v0, 0, 0x80 | version)))).toBe('SOLANA_MESSAGE_VERSION_UNSUPPORTED');
    expect(code(() => parseSolanaMessage(v0.slice(1)))).toBe('SOLANA_MESSAGE_INVALID');
    expect(code(() => parseSolanaMessage(Uint8Array.from([0x80, ...legacy])))).toBe('SOLANA_MESSAGE_TRUNCATED');
    expect(code(() => parseSolanaWire(new Uint8Array(1_233)))).toBe('SOLANA_TRANSACTION_TOO_LARGE');
    expect(code(() => parseSolanaMessage(Uint8Array.from([...v0.slice(0, -1), 1, ...publicKeyBytes(TABLE), 0, 0])))).toBe('SOLANA_MESSAGE_INVALID');
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003: Solana mainnet as an in-memory double (tests only, MOCKED evidence). It runs the instructions scheduled payments really compile, all or none, with the rules that matter here: every
 * signer signed, a nonce value good once, Lighthouse's clock, a handed-over token account refused, and a FAILED durable-nonce transaction that still pays its fee and still spends its nonce, as on the network.
 * The real programs are run by docs/builds/evidence/automation-solana-003.
 */
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { base58Encode, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction, publicKeyBytes, readU64, serializeSignedTransaction, toBase64, u64Bytes, verifyEd25519 } from '@defi-workflow-engine/reference-compiler';
import { accountOf, TOKEN_ACCOUNT_RENT } from '../delegation/automation-wallet-solana.ts';
import { LIGHTHOUSE } from './payment.ts';

const SYSTEM = '11111111111111111111111111111111', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', BUDGET = 'ComputeBudget111111111111111111111111111111';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export type TestKey = { readonly address: string; readonly key: KeyObject };
export const solanaTestKey = (): TestKey => { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { address: base58Encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)), key: privateKey }; };
/** What a wallet does: fills its own empty place and changes nothing. */
export function walletSigns(wallet: TestKey, wire: string): string {
  const { signatures, message } = parseTransaction(fromBase64(wire)), at = parseMessageV0(message).staticKeys.indexOf(wallet.address);
  signatures[at] = new Uint8Array(sign(null, message, wallet.key));
  return toBase64(serializeSignedTransaction(signatures, message));
}
type Account = { lamports: bigint; token?: { mint: string; owner: string; amount: bigint }; nonce?: { authority: string; value: string } };
export function solanaNetwork(clock: () => number) {
  let accounts = new Map<string, Account>(), slot = 1_000;
  const landed = new Map<string, { err: unknown; slot: number }>(), state = { sends: 0, down: false, /** Sent and never seen again. */ lose: false, /** Slots behind the tip that are not final yet. */ lag: 0, /** Taken, but the answer is lost. */ mute: false, /** Seconds this node is behind. */ behind: 0 };
  const block = () => base58Encode(createHash('sha256').update(`block ${slot}`).digest()), copy = (from = accounts) => new Map([...from].map(([k, v]) => [k, structuredClone(v)]));
  const need = (ok: unknown, custom: number | string) => { if (!ok) throw { why: typeof custom === 'number' ? { Custom: custom } : custom }; };
  function run(wire: Uint8Array): { err: unknown; next: Map<string, Account> } {
    const { signatures, message } = parseTransaction(wire), m = parseMessageV0(message), signers = m.staticKeys.slice(0, m.header[0]), list = decompileMessageV0(m, {});
    if (signatures.length !== signers.length || signers.some((who, i) => !verifyEd25519(signatures[i]!, message, who))) return { err: 'SignatureFailure', next: accounts };
    const first = list[0]!, durable = first.programId === SYSTEM && first.data[0] === 4, stored = durable ? accounts.get(first.accounts[0]!.pubkey)?.nonce : null;
    if (durable ? stored?.value !== m.blockhash : !Array.from({ length: 150 }, (_, i) => base58Encode(createHash('sha256').update(`block ${slot - i}`).digest())).includes(m.blockhash)) return { err: 'BlockhashNotFound', next: accounts };
    let units = 200_000n, price = 0n;
    for (const ix of list) if (ix.programId === BUDGET) { if (ix.data[0] === 2) units = BigInt(new DataView(ix.data.buffer, ix.data.byteOffset).getUint32(1, true)); else price = readU64(ix.data, 1); }
    const payer = signers[0]!, fee = 5_000n * BigInt(signers.length) + (units * price + 999_999n) / 1_000_000n, paid = copy();
    if ((paid.get(payer)?.lamports ?? 0n) < fee) return { err: 'InsufficientFundsForFee', next: accounts };
    paid.get(payer)!.lamports -= fee;
    const now = copy(paid), get = (key: string) => now.get(key) ?? now.set(key, { lamports: 0n }).get(key)!;
    if (durable) paid.get(first.accounts[0]!.pubkey)!.nonce!.value = block();
    for (const [i, ix] of list.entries()) try {
      const at = (n: number) => ix.accounts[n]!.pubkey, signed = (key: string) => signers.includes(key), d = ix.data;
      if (ix.programId === BUDGET) continue;
      if (ix.programId === LIGHTHOUSE) { const limit = Number(readU64(d, 3)); need(d[0] === 15 && d[2] === 4 && (d[11] === 4 ? clock() >= limit : d[11] === 3 && clock() < limit), 6001); continue; }
      if (ix.programId === SYSTEM && d[0] === 2) { const n = readU64(d, 4), from = get(at(0)); need(signed(at(0)) && from.lamports >= n, 1); from.lamports -= n; get(at(1)).lamports += n; continue; }
      if (ix.programId === SYSTEM && d[0] === 3) { const length = Number(readU64(d, 36)), n = readU64(d, 44 + length), base = d.slice(4, 36), seed = d.slice(44, 44 + length), to = get(at(1));
        need(base58Encode(createHash('sha256').update(base).update(seed).update(publicKeyBytes(SYSTEM)).digest()) === at(1) && signed(base58Encode(base)), 5); need(to.lamports === 0n, 0); need(get(at(0)).lamports >= n, 1); get(at(0)).lamports -= n; to.lamports += n; continue; }
      if (ix.programId === SYSTEM && d[0] === 6) { const a = get(at(0)); need(!a.nonce && a.lamports >= 1_447_680n, 1); a.nonce = { authority: base58Encode(d.slice(4, 36)), value: block() }; continue; }
      if (ix.programId === SYSTEM && d[0] === 4) { const a = get(at(0)); need(a.nonce && signed(a.nonce.authority), 7); a.nonce!.value = block(); continue; }
      if (ix.programId === SYSTEM && d[0] === 5) { const a = get(at(0)), n = readU64(d, 4); need(a.nonce && signed(a.nonce.authority) && a.lamports === n, 1); get(at(1)).lamports += n; now.delete(at(0)); continue; }
      if (ix.programId === ATA) { const a = get(at(1)); if (a.token) { need(a.token.owner === at(2) && a.token.mint === at(3), 'IllegalOwner'); continue; } need(get(at(0)).lamports >= TOKEN_ACCOUNT_RENT, 1); get(at(0)).lamports -= TOKEN_ACCOUNT_RENT; a.lamports += TOKEN_ACCOUNT_RENT; a.token = { mint: at(3), owner: at(2), amount: 0n }; continue; }
      if (ix.programId === TOKEN && d[0] === 12) { const a = get(at(0)).token, b = get(at(2)).token, n = readU64(d, 1); need(a && b && a.mint === at(1) && b.mint === at(1) && a.owner === at(3) && signed(at(3)) && a.amount >= n, 1); a!.amount -= n; b!.amount += n; continue; }
      need(false, 'not modelled');
    } catch (cause) { return { err: { InstructionError: [i, (cause as { why?: unknown }).why ?? String(cause)] }, next: paid }; }
    return { err: null, next: now };
  }
  const shown = (key: string) => {
    if (key === 'SysvarC1ock11111111111111111111111111111111') { const data = Buffer.alloc(40); data.writeBigInt64LE(BigInt(clock() - state.behind), 32); return { lamports: 1, owner: 'Sysvar1111111111111111111111111111111111111', data: [data.toString('base64'), 'base64'] }; }
    if (key === LIGHTHOUSE) return { lamports: 1, owner: 'BPFLoaderUpgradeab1e11111111111111111111111', data: ['', 'base64'] };
    if (key === USDC) { const data = Buffer.alloc(82); data[44] = 6; data[45] = 1; return { lamports: 1, owner: TOKEN, data: [data.toString('base64'), 'base64'] }; }
    const a = accounts.get(key); if (!a) return null;
    if (a.nonce) return { lamports: Number(a.lamports), owner: SYSTEM, data: [Buffer.concat([Buffer.from([1, 0, 0, 0, 1, 0, 0, 0]), publicKeyBytes(a.nonce.authority), publicKeyBytes(a.nonce.value), Uint8Array.from(u64Bytes(5_000n))]).toString('base64'), 'base64'] };
    if (!a.token) return { lamports: Number(a.lamports), owner: SYSTEM, data: ['', 'base64'] };
    const data = Buffer.alloc(165); data.set(publicKeyBytes(a.token.mint), 0); data.set(publicKeyBytes(a.token.owner), 32); data.set(u64Bytes(a.token.amount), 64); data[108] = 1;
    return { lamports: Number(a.lamports), owner: TOKEN, data: [data.toString('base64'), 'base64'] };
  };
  const send = (raw: string) => {
    const wire = fromBase64(raw), signature = base58Encode(parseTransaction(wire).signatures[0]!), done = run(wire);
    state.sends += 1;
    if (state.lose || landed.has(signature) || typeof done.err === 'string') return signature;
    accounts = done.next; slot += 1; landed.set(signature, { err: done.err, slot });
    return signature;
  };
  const rpc = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    if (state.down) throw new Error('fetch failed');
    const context = { slot }, [first] = params;
    switch (method) {
      case 'getGenesisHash': return '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
      case 'getMultipleAccounts': return { context, value: (first as string[]).map(shown) };
      case 'getLatestBlockhash': return { context, value: { blockhash: block(), lastValidBlockHeight: slot + 150 } };
      case 'simulateTransaction': return { context, value: { err: run(fromBase64(first)).err, logs: [], unitsConsumed: 30_000 } };
      case 'sendTransaction': { const { err } = run(fromBase64(first)); if (err) throw new Error('Transaction simulation failed'); const signature = send(String(first)); if (state.mute) throw new Error('socket hang up'); return signature; }
      case 'getSignatureStatuses': return { context, value: (first as string[]).map(s => { const t = landed.get(s); return t ? { slot: t.slot, err: t.err, confirmationStatus: t.slot <= slot - state.lag ? 'finalized' : 'confirmed' } : null; }) };
      default: throw new Error(`METHOD_NOT_MODELED ${method}`);
    }
  };
  return { rpc, state, landed, slot: () => slot, /** A node that answers from an earlier moment. */ stale() { const then = copy(), at = slot; return async (method: string, params: readonly unknown[]) => { const [real, realSlot] = [accounts, slot]; accounts = then; slot = at; try { return await rpc(method, params); } finally { accounts = real; slot = realSlot; } }; }, /** Anyone who holds the bytes can send them, past every check of FloFi's. */ send,
    fund(wallet: string, lamports: bigint, usdc?: bigint) { accounts.set(wallet, { lamports }); if (usdc !== undefined) accounts.set(accountOf(wallet, USDC), { lamports: TOKEN_ACCOUNT_RENT, token: { mint: USDC, owner: wallet, amount: usdc } }); },
    handOver(wallet: string, to: string) { accounts.get(accountOf(wallet, USDC))!.token!.owner = to; }, blocks(n: number) { slot += n; },
    lamports: (key: string) => accounts.get(key)?.lamports ?? 0n, usdc: (wallet: string) => accounts.get(accountOf(wallet, USDC))?.token?.amount ?? 0n, nonces: () => [...accounts.values()].filter(a => a.nonce).length };
}

// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): exact payments signed once by the main wallet, each with its own durable nonce and a time window that Lighthouse checks inside the transaction. Real program
// bytes in a local virtual machine: nothing is sent. In an empty folder: npm i --ignore-scripts litesvm@0.3.3 @solana/web3.js@1.98.4 @solana/spl-token@0.4.14, put the program L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95
// there as lighthouse.so (sha256 a89179ae024ac36aa5fc308251caa84cd0a3390ae66d8523514004a86d5148bb, read from mainnet on 2026-12-30), then node presigned.mjs
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { LiteSVM, FailedTransactionMetadata, Clock } from 'litesvm';
import { Keypair, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction, PublicKey, NonceAccount, NONCE_ACCOUNT_LENGTH, ComputeBudgetProgram, LAMPORTS_PER_SOL } from '@solana/web3.js';
import * as T from '@solana/spl-token';
const svm = new LiteSVM().withTransactionHistory(0n), out = [], K = () => Keypair.generate(), LH = new PublicKey('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95');
svm.addProgram(LH, readFileSync(new URL('./lighthouse.so', import.meta.url)));
const owner = K(), recipient = K(), other = K(), mintAuth = K(), mint = K(), T0 = 1_800_000_000;
for (const k of [owner, mintAuth, other]) svm.airdrop(k.publicKey, BigInt(10 * LAMPORTS_PER_SOL));
const at = seconds => { const c = svm.getClock(); svm.setClock(new Clock(c.slot, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, BigInt(seconds))); };
const raw = tx => { const r = svm.sendTransaction(tx); const bad = r instanceof FailedTransactionMetadata; svm.expireBlockhash(); return { ok: !bad, why: bad ? (typeof r.err() === 'number' ? ({ 6: 'AlreadyProcessed', 7: 'BlockhashNotFound', 11: 'SignatureFailure' }[r.err()] ?? `error ${r.err()}`) : r.err()?.constructor?.name) + ' ' + JSON.stringify(r.meta().logs().filter(l => /failed|rror/.test(l)).slice(-1)) : '' }; };
const send = (ixs, signers) => { const tx = new Transaction().add(...ixs); tx.recentBlockhash = svm.latestBlockhash(); tx.feePayer = signers[0].publicKey; tx.sign(...signers); return raw(tx); };
const must = (ixs, signers) => { const r = send(ixs, signers); if (!r.ok) throw Error('setup ' + r.why); };
const d = mint.publicKey, ata = o => T.getAssociatedTokenAddressSync(d, o), RUN = 25_000_000n, SOL = 250_000_000;
must([SystemProgram.createAccount({ fromPubkey: mintAuth.publicKey, newAccountPubkey: d, lamports: Number(svm.minimumBalanceForRentExemption(82n)), space: 82, programId: T.TOKEN_PROGRAM_ID }), T.createInitializeMint2Instruction(d, 6, mintAuth.publicKey, null)], [mintAuth, mint]);
must([T.createAssociatedTokenAccountInstruction(owner.publicKey, ata(owner.publicKey), owner.publicKey, d)], [owner]); must([T.createMintToInstruction(d, ata(owner.publicKey), mintAuth.publicKey, RUN * 20n)], [mintAuth]);
const units = k => { const a = svm.getAccount(k); return a && a.data.length ? T.AccountLayout.decode(a.data).amount : 0n; }, lam = k => Number(svm.getBalance(k) ?? 0n);
/** Lighthouse AssertSysvarClock: 15, log level, UnixTimestamp (4), i64, operator (4 = at least, 3 = less than). */
const clock = (seconds, operator) => { const data = Buffer.alloc(12); data[0] = 15; data[1] = 0; data[2] = 4; data.writeBigInt64LE(BigInt(seconds), 3); data[11] = operator; return new TransactionInstruction({ programId: LH, keys: [], data }); };
const RENT = Number(svm.minimumBalanceForRentExemption(BigInt(NONCE_ACCOUNT_LENGTH)));
async function nonceOf(tag) { const seed = `flofi-${tag}`, key = await PublicKey.createWithSeed(owner.publicKey, seed, SystemProgram.programId);
  must([SystemProgram.createAccountWithSeed({ fromPubkey: owner.publicKey, basePubkey: owner.publicKey, seed, newAccountPubkey: key, lamports: RENT, space: NONCE_ACCOUNT_LENGTH, programId: SystemProgram.programId }), SystemProgram.nonceInitialize({ noncePubkey: key, authorizedPubkey: owner.publicKey })], [owner]); return key; }
const valueOf = key => NonceAccount.fromAccountData(Buffer.from(svm.getAccount(key).data)).nonce;
const fees = [ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 })];
const usdc = (to = recipient.publicKey) => [T.createAssociatedTokenAccountIdempotentInstruction(owner.publicKey, ata(to), to, d), T.createTransferCheckedInstruction(ata(owner.publicKey), d, ata(to), owner.publicKey, RUN, 6)];
const sol = [SystemProgram.transfer({ fromPubkey: owner.publicKey, toPubkey: recipient.publicKey, lamports: SOL })];
/** One payment, whole and exact, signed once by the main wallet: valid from `from` until `until`, once. */
async function signed(tag, from, until, pay) { const nonce = await nonceOf(tag), m = new TransactionMessage({ payerKey: owner.publicKey, recentBlockhash: valueOf(nonce), instructions: [SystemProgram.nonceAdvance({ noncePubkey: nonce, authorizedPubkey: owner.publicKey }), ...fees, clock(from, 4), clock(until, 3), ...pay] }).compileToV0Message();
  const tx = new VersionedTransaction(m); tx.sign([owner]); return { nonce, tx, bytes: tx.serialize() }; }
const again = bytes => VersionedTransaction.deserialize(bytes);
const row = (id, wanted, bytes) => { const u = units(ata(recipient.publicKey)), l = lam(recipient.publicKey), r = raw(again(bytes)), du = units(ata(recipient.publicKey)) - u, dl = lam(recipient.publicKey) - l, got = du || dl ? `paid ${du ? `${du} USDC units` : `${dl} lamports`}` : 'nothing moved';
  out.push({ id, wanted, result: got, why: r.why }); return r; };
const H = 3600;
at(T0); const a = await signed('a', T0, T0 + H, usdc()), b = await signed('b', T0 + H, T0 + 2 * H, usdc()), s = await signed('s', T0, T0 + H, sol);
row('USDC run in its window (opens the recipient account)', 'one run', a.bytes); row('the same run again', 'nothing', a.bytes);
must([T.createMintToInstruction(d, ata(owner.publicKey), mintAuth.publicKey, RUN)], [mintAuth]); row('the same run after the wallet is topped up', 'nothing', a.bytes);
row('SOL run, as SOL', 'one run', s.bytes); row('the same SOL run again', 'nothing', s.bytes);
row('the next run before its window', 'nothing', b.bytes); at(T0 + H + 1); row('that next run in its window, after somebody sent it early', 'shows the cost of an early attempt', b.bytes);
const c = await signed('c', T0 + H, T0 + 2 * H, usdc()); at(T0 + 2 * H); row('a run after its window', 'nothing', c.bytes);
const e = await signed('e', T0 + 2 * H, T0 + 3 * H, usdc());
{ const t = again(e.bytes), i = t.message.compiledInstructions.length - 1; t.message.compiledInstructions[i].data[1] ^= 1; row('another amount in the signed bytes', 'nothing', t.serialize()); }
{ const t = again(e.bytes), i = t.message.staticAccountKeys.findIndex(k => k.equals(ata(recipient.publicKey))); t.message.staticAccountKeys[i] = ata(other.publicKey); row('another recipient in the signed bytes', 'nothing', t.serialize()); }
{ const t = again(e.bytes); t.message.compiledInstructions.splice(5, 1); row('the ownership proof left out of the signed bytes', 'nothing', t.serialize()); }
{ const t = again(e.bytes); t.message.compiledInstructions.push(t.message.compiledInstructions.at(-1)); row('the payment added a second time', 'nothing', t.serialize()); }
{ const t = again(e.bytes); t.message.compiledInstructions.splice(3, 2); row('the window left out', 'nothing', t.serialize()); }
must([SystemProgram.nonceAdvance({ noncePubkey: e.nonce, authorizedPubkey: owner.publicKey })], [owner]); row('a run after the owner revoked it on chain', 'nothing', e.bytes);
{ const before = lam(owner.publicKey), r = send([SystemProgram.nonceWithdraw({ noncePubkey: e.nonce, authorizedPubkey: owner.publicKey, toPubkey: owner.publicKey, lamports: RENT })], [owner]); out.push({ id: 'the owner takes the deposit back', wanted: 'done', result: r.ok ? `+${lam(owner.publicKey) - before} lamports` : 'refused', why: r.why }); }
const moved = K(); svm.airdrop(moved.publicKey, BigInt(LAMPORTS_PER_SOL)); must([T.createAssociatedTokenAccountInstruction(owner.publicKey, ata(moved.publicKey), moved.publicKey, d)], [owner]); must([T.createSetAuthorityInstruction(ata(moved.publicKey), moved.publicKey, T.AuthorityType.AccountOwner, other.publicKey)], [moved]);
const f = await signed('f', T0 + 2 * H, T0 + 3 * H, usdc(moved.publicKey)); { const u = units(ata(moved.publicKey)), r = raw(again(f.bytes)); out.push({ id: 'the recipient handed the token account to somebody else', wanted: 'nothing', result: units(ata(moved.publicKey)) === u ? 'nothing moved' : 'PAID', why: r.why }); }
console.log(JSON.stringify({ nonceDeposit: RENT, bytes: { usdc: a.bytes.length, sol: s.bytes.length }, rows: out }, null, 1));

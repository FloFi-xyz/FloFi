// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-UX-POLISH-001 (P07): the real SPL Token program in a local virtual machine. No network, no funds, no provider. What Privy's policy adds (recipient, window, program) is NOT here.
// FloFi does not depend on these packages. In an empty folder: npm i --ignore-scripts litesvm@0.3.3 @solana/web3.js@1.98.4 @solana/spl-token@0.4.14 && node proof.mjs
import { Buffer } from 'node:buffer';
import { LiteSVM, FailedTransactionMetadata } from 'litesvm';
import { Keypair, SystemProgram, Transaction, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
import * as T from '@solana/spl-token';
const svm = new LiteSVM(), out = [], RENT = Number(svm.minimumBalanceForRentExemption(165n));
const owner = Keypair.generate(), auto = Keypair.generate(), mintAuth = Keypair.generate(), recipient = Keypair.generate(), other = Keypair.generate();
for (const k of [owner, auto, mintAuth, recipient, other]) svm.airdrop(k.publicKey, BigInt(10 * LAMPORTS_PER_SOL));
const send = (ixs, signers) => { const tx = new Transaction().add(...ixs); tx.recentBlockhash = svm.latestBlockhash(); tx.feePayer = signers[0].publicKey; tx.sign(...signers); const r = svm.sendTransaction(tx); svm.expireBlockhash(); return !(r instanceof FailedTransactionMetadata); };
const must = (ixs, signers) => { if (!send(ixs, signers)) throw Error('setup failed'); };
const mint = Keypair.generate();
must([SystemProgram.createAccount({ fromPubkey: mintAuth.publicKey, newAccountPubkey: mint.publicKey, lamports: Number(svm.minimumBalanceForRentExemption(82n)), space: 82, programId: T.TOKEN_PROGRAM_ID }), T.createInitializeMint2Instruction(mint.publicKey, 6, mintAuth.publicKey, null)], [mintAuth, mint]);
if (!svm.getAccount(T.NATIVE_MINT)) { const data = Buffer.alloc(82); data[44] = 9; data[45] = 1; svm.setAccount(T.NATIVE_MINT, { lamports: 1_000_000_000, data, owner: T.TOKEN_PROGRAM_ID, executable: false, rentEpoch: 0 }); }
const units = key => { const a = svm.getAccount(key); return a ? T.AccountLayout.decode(a.data).amount : null; };
const lamports = key => Number(svm.getBalance(key) ?? 0n);
const RUN = 25_000_000n, d = mint.publicKey;
const ata = (m, o) => T.getAssociatedTokenAddressSync(m, o);
must([T.createAssociatedTokenAccountInstruction(owner.publicKey, ata(d, recipient.publicKey), recipient.publicKey, d)], [owner]);
must([T.createAssociatedTokenAccountInstruction(owner.publicKey, ata(T.NATIVE_MINT, recipient.publicKey), recipient.publicKey, T.NATIVE_MINT)], [owner]);
async function reserve(tag, holder, m, amount, delegate) {
  const seed = `flofi-run-${tag}`, key = await PublicKey.createWithSeed(owner.publicKey, seed, T.TOKEN_PROGRAM_ID), native = m.equals(T.NATIVE_MINT);
  must([SystemProgram.createAccountWithSeed({ fromPubkey: owner.publicKey, basePubkey: owner.publicKey, seed, newAccountPubkey: key, lamports: RENT + (native ? Number(amount) : 0), space: 165, programId: T.TOKEN_PROGRAM_ID }),
    T.createInitializeAccount3Instruction(key, m, holder), ...delegate ? [T.createApproveCheckedInstruction(key, m, delegate, owner.publicKey, amount, native ? 9 : 6)] : []], [owner]);
  if (!native) must([T.createMintToInstruction(m, key, mintAuth.publicKey, amount)], [mintAuth]);
  return key;
}
const pay = (from, m, to, amount) => T.createTransferCheckedInstruction(from, m, ata(m, to), auto.publicKey, amount, m.equals(T.NATIVE_MINT) ? 9 : 6);
const said = (variant, id, wanted, held, note = '') => out.push({ variant, id, wanted, result: held, note });
for (const [variant, holder, delegate] of [['A1 owned by the automation wallet', auto.publicKey, null], ['A2 owned by the main wallet, exact delegate', owner.publicKey, auto.publicKey]]) {
  const v = variant.slice(0, 2), a = await reserve(`${v}-a`, holder, d, RUN, delegate), b = await reserve(`${v}-b`, holder, d, RUN, delegate), c = await reserve(`${v}-c`, holder, d, RUN, delegate);
  const to = ata(d, recipient.publicKey), one = pay(a, d, recipient.publicKey, RUN);
  const refused = (id, ixs, signers = [auto], note) => { const before = units(to), ok = send(ixs, signers); said(variant, id, 'REFUSED', ok ? 'EXECUTED' : 'REFUSED', note ?? (ok ? `recipient +${units(to) - before}` : 'nothing moved')); };
  refused('two payments of one run in one transaction', [one, one]);
  refused('two parts that exceed one run', [pay(a, d, recipient.publicKey, 13_000_000n), pay(a, d, recipient.publicKey, 13_000_000n)]);
  refused('more than one run', [pay(a, d, recipient.publicKey, RUN + 1n)]);
  { const before = units(to), ok = send([one], [auto]); said(variant, 'exactly one run', 'EXECUTED', ok && units(to) - before === RUN ? 'EXECUTED' : 'REFUSED'); }
  refused('the same run again', [one]);
  must([T.createMintToInstruction(d, a, mintAuth.publicKey, RUN)], [mintAuth]);
  refused('the same run again after the account was refilled', [one]);
  refused('two runs of different accounts in one transaction', [pay(b, d, recipient.publicKey, RUN), pay(c, d, recipient.publicKey, RUN)], [auto], undefined);
  const e = await reserve(`${v}-e`, holder, d, RUN, delegate);
  refused('approve somebody else', [T.createApproveInstruction(e, other.publicKey, auto.publicKey, RUN)]);
  refused('change who owns the account', [T.createSetAuthorityInstruction(e, auto.publicKey, T.AuthorityType.AccountOwner, other.publicKey)]);
  if (delegate) must([T.createRevokeInstruction(e, owner.publicKey)], [owner]);
  if (delegate) refused('a payment after the owner revoked it on chain', [pay(e, d, recipient.publicKey, RUN)]); else said(variant, 'a payment after the owner revoked it on chain', 'REFUSED', 'NOT AVAILABLE', 'nothing on chain to revoke: only removing the signer at Privy');
  // The owner takes an unsent run back with their own signature only.
  const back = ata(d, owner.publicKey), f = await reserve(`${v}-f`, holder, d, RUN, delegate); must([T.createAssociatedTokenAccountIdempotentInstruction(owner.publicKey, back, owner.publicKey, d)], [owner]);
  const had = lamports(owner.publicKey), ok = send([T.createTransferCheckedInstruction(f, d, back, owner.publicKey, RUN, 6), T.createCloseAccountInstruction(f, owner.publicKey, owner.publicKey)], [owner]);
  said(variant, 'the owner recovers an unsent run with the main wallet alone', 'EXECUTED', ok ? 'EXECUTED' : 'REFUSED', ok ? `rent back: ${lamports(owner.publicKey) - had} lamports, network fee paid` : 'needs the automation wallet');
  // What only Privy's policy can refuse: the token program allows both to whoever may move the run.
  const g = await reserve(`${v}-g`, holder, d, RUN, delegate), burnt = send([T.createBurnInstruction(g, d, auto.publicKey, RUN)], [auto]);
  said(variant, 'burning a run', 'REFUSED', burnt ? 'EXECUTED' : 'REFUSED', burnt ? 'the money of the run is destroyed: only the policy refuses it' : 'nothing moved');
  const h = await reserve(`${v}-h`, holder, d, RUN, delegate), theirs = ata(d, other.publicKey); must([T.createAssociatedTokenAccountIdempotentInstruction(owner.publicKey, theirs, other.publicKey, d)], [owner]);
  const taken = send([T.createTransferInstruction(h, theirs, auto.publicKey, RUN)], [auto]); said(variant, 'a plain transfer to somebody else', 'REFUSED', taken ? 'EXECUTED' : 'REFUSED', taken ? 'only the policy refuses it' : 'nothing moved');
  // SOL, as wrapped SOL.
  const SOL = 250_000_000n, w = await reserve(`${v}-w`, holder, T.NATIVE_MINT, SOL, delegate), wto = ata(T.NATIVE_MINT, recipient.publicKey);
  must([SystemProgram.transfer({ fromPubkey: other.publicKey, toPubkey: w, lamports: 40_000_000 }), T.createSyncNativeInstruction(w)], [other]);
  if (delegate) {
    const exact = pay(w, T.NATIVE_MINT, recipient.publicKey, SOL);
    { const s = units(wto), ok1 = send([exact, pay(w, T.NATIVE_MINT, recipient.publicKey, 1n)], [auto]); said(variant, 'SOL: one run and one unit more, from an account with excess', 'REFUSED', ok1 ? 'EXECUTED' : 'REFUSED', `recipient +${units(wto) - s}`); }
    { const s = units(wto), ok1 = send([exact], [auto]); said(variant, 'SOL: exactly one run, from an account with excess', 'EXECUTED', ok1 && units(wto) - s === SOL ? 'EXECUTED' : 'REFUSED', 'arrives as wrapped SOL'); }
    { const s = lamports(recipient.publicKey), ok1 = send([T.createCloseAccountInstruction(w, recipient.publicKey, auto.publicKey)], [auto]); said(variant, 'SOL: closing the account to the recipient (rent and excess)', 'REFUSED', ok1 ? 'EXECUTED' : 'REFUSED', `recipient +${lamports(recipient.publicKey) - s} lamports`); }
    { const s = lamports(owner.publicKey), ok1 = send([T.createCloseAccountInstruction(w, owner.publicKey, owner.publicKey)], [owner]); said(variant, 'SOL: the owner closes it and gets rent and excess back', 'EXECUTED', ok1 ? 'EXECUTED' : 'REFUSED', `owner +${lamports(owner.publicKey) - s} lamports after the network fee`); }
  } else {
    const s = lamports(recipient.publicKey), ok1 = send([T.createCloseAccountInstruction(w, recipient.publicKey, auto.publicKey)], [auto]);
    said(variant, 'SOL: closing an account with excess pays more than one run', 'REFUSED', ok1 ? 'EXECUTED' : 'REFUSED', `one run is ${SOL}; recipient +${lamports(recipient.publicKey) - s} lamports (rent ${RENT} and excess in it)`);
  }
}
// The address the policy names is the recipient's token account, which its owner can hand to somebody else.
{ const moved = Keypair.generate(); svm.airdrop(moved.publicKey, BigInt(LAMPORTS_PER_SOL)); const at = ata(d, moved.publicKey), run = await reserve('A2-moved', owner.publicKey, d, RUN, auto.publicKey);
  must([T.createAssociatedTokenAccountInstruction(owner.publicKey, at, moved.publicKey, d)], [owner]); must([T.createSetAuthorityInstruction(at, moved.publicKey, T.AuthorityType.AccountOwner, other.publicKey)], [moved]);
  const paid = send([pay(run, d, moved.publicKey, RUN)], [auto]), proved = await reserve('A2-proved', owner.publicKey, d, RUN, auto.publicKey), proof = send([T.createAssociatedTokenAccountIdempotentInstruction(auto.publicKey, at, moved.publicKey, d), pay(proved, d, moved.publicKey, RUN)], [auto]);
  said('A2 owned by the main wallet, exact delegate', 'a run to a token account its recipient no longer owns', 'REFUSED', paid ? 'EXECUTED' : 'REFUSED', paid ? 'whoever has the account now is paid' : 'nothing moved');
  said('A2 owned by the main wallet, exact delegate', 'the same, with CreateIdempotent in the run as ownership proof', 'REFUSED', proof ? 'EXECUTED' : 'REFUSED', proof ? '' : 'nothing moved'); }
console.log(JSON.stringify({ rent: RENT, rows: out }, null, 1));

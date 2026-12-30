// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): the transactions FloFi's own code builds (apps/reference-dapp/src/scheduled-payments/payment.ts), run by the real System, Token, Associated Token and Lighthouse programs in a
// local virtual machine. Nothing is sent. Same folder and packages as presigned.mjs, then: node --experimental-strip-types product.mts <path of this repository, built>
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Clock, FailedTransactionMetadata, LiteSVM } from 'litesvm';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { AccountLayout, MintLayout, TOKEN_PROGRAM_ID } from '@solana/spl-token';
const root = process.argv[2]!, M = await import(`${root}/apps/reference-dapp/src/scheduled-payments/payment.ts`), W = await import(`${root}/apps/reference-dapp/src/delegation/automation-wallet-solana.ts`), C = await import(`${root}/packages/reference-compiler/dist/index.js`);
const key = () => { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { address: C.base58Encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)) as string, privateKey }; }, by = (k: ReturnType<typeof key>, m: Uint8Array) => new Uint8Array(sign(null, m, k.privateKey));
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', svm = new LiteSVM().withTransactionHistory(0n), owner = key(), payee = key(), T0 = 1_800_000_000, DAY = 86_400, PLAN = 'sp_abcdefghjkmnpqrs', N = 12, rows: object[] = [], P = (a: string) => new PublicKey(a);
svm.addProgram(P(M.LIGHTHOUSE), readFileSync(new URL('./lighthouse.so', import.meta.url))); svm.airdrop(P(owner.address), 10n ** 9n);
const store = (address: string, data: Buffer) => svm.setAccount(P(address), { lamports: 2_039_280, data, owner: TOKEN_PROGRAM_ID, executable: false });
{ const d = Buffer.alloc(82); MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 10n ** 12n, decimals: 6, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, d); store(USDC, d); }
{ const d = Buffer.alloc(165); AccountLayout.encode({ mint: P(USDC), owner: P(owner.address), amount: 10n ** 9n, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, d); store(W.accountOf(owner.address, USDC), d); }
const at = (s: number) => { const c = svm.getClock(); svm.setClock(new Clock(c.slot, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, BigInt(s))); };
const usdc = (who: string) => { const a = svm.getAccount(P(W.accountOf(who, USDC))); return a?.data.length ? AccountLayout.decode(a.data).amount : 0n; }, lamports = (who: string) => svm.getBalance(P(who)) ?? 0n;
const run = (raw: string) => { const r = svm.sendTransaction(VersionedTransaction.deserialize(Buffer.from(raw, 'base64'))), bad = r instanceof FailedTransactionMetadata; svm.expireBlockhash(); return { ok: !bad, units: Number(bad ? r.meta().computeUnitsConsumed() : r.computeUnitsConsumed()), why: bad ? String(r.toString()).slice(0, 160) : '' }; };
/** As the product does it: the seal first, then the wallet, then the check of what came back. */
const signed = (build: (seal: string) => Uint8Array) => { const seal = key(), message = build(seal.address), wire = Buffer.from(M.sealedForWallet(message, by(seal, message)), 'base64'), m = new Uint8Array(message); wire.set(by(owner, m), 1); return M.ownerSigned(wire.toString('base64'), message, owner.address, seal.address).raw as string; };
const row = (id: string, wanted: string, work: () => ReturnType<typeof run>) => { const u = usdc(payee.address), l = lamports(payee.address), r = work(); rows.push({ id, wanted, result: r.ok ? 'done' : 'refused', paid: `${usdc(payee.address) - u} USDC units, ${lamports(payee.address) - l} lamports`, computeUnits: r.units, ...r.why ? { why: r.why } : {} }); return r; };
at(T0); const start = lamports(owner.address), all = Array.from({ length: N }, (_, i) => i);
for (let i = 0; i < N; i += M.OPENED_AT_ONCE) row(`open the nonce accounts ${i + 1} to ${i + M.OPENED_AT_ONCE}`, 'done', () => run(signed(seal => M.setupMessage(owner.address, M.openNonces(owner.address, PLAN, all.slice(i, i + M.OPENED_AT_ONCE)), svm.latestBlockhash(), seal, T0 + 600))));
const nonces = all.map(i => { const account = M.nonceAccount(owner.address, PLAN, i) as string; return { account, value: C.solanaNonce.decodeNonceAccount(svm.getAccount(P(account))!.data, '11111111111111111111111111111111').nonce as string }; });
const pay = (mint: string | null) => (i: number) => { const from = T0 + (i + 1) * DAY; return signed(seal => M.paymentMessage({ owner: owner.address, recipient: payee.address, mint, decimals: mint ? 6 : 9, amount: '5000000' }, { from, until: from + 43_200 }, nonces[i], seal)); };
const token = [0, 1, 2, 3].map(pay(USDC)), sol = [4, 5].map(pay(null));
row('the first payment before its day', 'refused', () => run(token[0]!)); at(T0 + DAY); row('the first payment on its day', 'done', () => run(token[0]!)); row('the same bytes again', 'refused', () => run(token[0]!));
at(T0 + 2 * DAY + 43_200); row('the second payment when its window is over', 'refused', () => run(token[1]!)); at(T0 + 5 * DAY + 60); row('a SOL payment on its day', 'done', () => run(sol[0]!)); row('the same SOL bytes again', 'refused', () => run(sol[0]!));
at(T0 + 3 * DAY + 60); row('a payment without the seal’s signature', 'refused', () => { const b = Buffer.from(token[2]!, 'base64'); b.fill(0, 65, 129); return run(b.toString('base64')); });
const back = signed(seal => M.setupMessage(owner.address, M.takeBackNonces(owner.address, nonces.map(n => ({ account: n.account, lamports: svm.getBalance(P(n.account))! }))), svm.latestBlockhash(), seal, T0 + 4 * DAY));
row('take every nonce account back, in one transaction', 'done', () => run(back)); row('a payment signed before that, on its day', 'refused', () => run(token[2]!)); at(T0 + 6 * DAY + 60); row('a SOL payment signed before that, on its day', 'refused', () => run(sol[1]!));
const bytes = (raw: string) => Buffer.from(raw, 'base64').length, wanted = rows.every(r => (r as { wanted: string }).wanted === (r as { result: string }).result);
console.log(JSON.stringify({ everyRowAsWanted: wanted, noncesLeft: nonces.filter(n => svm.getAccount(P(n.account))?.data.length).length, bytes: { usdc: bytes(token[0]!), sol: bytes(sol[0]!), takeBack12: bytes(back) },
  spentByTheOwnerBesidesThePayments: `${start - lamports(owner.address) - 5_000_000n} lamports (fees, and 2039280 for the recipient's token account)`, rows }, null, 1));

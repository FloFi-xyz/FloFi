// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003: asks a real Privy TEST app the questions of `automation-wallet-solana-reserved-acceptance.ts` (ADR-0013, option A2), with wallets it creates and that hold nothing.
 *
 *   node --experimental-strip-types scripts/solana-reserved-acceptance.mts <credentials file, mode 0600> [folder with litesvm installed]
 *
 * The file has PRIVY_QA_APP_ID=… and PRIVY_QA_APP_SECRET=… and nothing of it is printed. It only asks for signatures: there is no RPC here and nothing is sent. With litesvm, what Privy signed is run on
 * the real token program inside this process. What it prints is the case, the answer and the time; signed bytes, keys and Privy's requests are never written. It refuses FloFi's production app.
 */
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { generateP256KeyPair, PrivyClient } from '@privy-io/node';
import { base58Encode, fromBase64, publicKeyBytes, u64Bytes } from '@defi-workflow-engine/reference-compiler';
import { accountOf } from '../src/delegation/automation-wallet-solana.ts';
import { reservedAcceptanceOf, reservedAccepted, type ReservedAnswer, type ReservedInput } from '../src/delegation/automation-wallet-solana-reserved-acceptance.ts';

/** Public: it is in the page of flofi.xyz. */
const PRODUCTION = 'cmvx45bxx01dq0hkvvsulygzn', [file = '', machine] = process.argv.slice(2);
if ((statSync(file).mode & 0o077) !== 0) throw new Error('CREDENTIALS_FILE_MODE: chmod 600');
const values = Object.fromEntries(readFileSync(file, 'utf8').split('\n').map(line => /^\s*(?:export\s+)?([A-Z_]+)=["']?([^"'\s]+)["']?\s*$/.exec(line)).filter(match => match !== null).map(match => [match[1], match[2]] as const));
const appId = values.PRIVY_QA_APP_ID ?? '', appSecret = values.PRIVY_QA_APP_SECRET ?? '';
if (!/^c[a-z0-9]{20,}$/.test(appId) || !appSecret) throw new Error('CREDENTIALS_MISSING');
if (appId === PRODUCTION) throw new Error('PRODUCTION_APP_REFUSED');

const privy = new PrivyClient({ appId, appSecret, timeout: 20_000, maxRetries: 0 });
/** A new address that nobody holds the key of once this ends. */
const address = () => base58Encode(generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
const signer = await generateP256KeyPair(), person = await generateP256KeyPair(), flofi = { authorization_private_keys: [signer.privateKey] }, owner = { authorization_private_keys: [person.privateKey] };
const quorum = await privy.keyQuorums().create({ public_keys: [signer.publicKey], authorization_threshold: 1, display_name: 'FloFi QA automation key' });
/** Privy's own words for a refusal by policy. Any other error proves nothing. */
const answerOf = (cause: unknown): ReservedAnswer | string => { const at = cause as { status?: number; error?: { code?: string; error?: string }; message?: string }, code = at.error?.code ?? '';
  return at.status !== undefined && at.status >= 400 && at.status < 500 && (code === 'policy_violation' || /policy violation|denied by policy|RPC request denied/i.test(`${at.error?.error ?? ''} ${at.message ?? ''}`)) ? 'POLICY_DENIED' : `FAILED ${at.status ?? ''} ${code || String(at.error?.error ?? at.message ?? 'no answer').slice(0, 120)}`; };
const rows: { readonly group: string; readonly id: string; readonly wanted: string; readonly privy: string; chain?: string }[] = [];

const svmOf = async () => { if (!machine) return null; const need = createRequire(`${machine}/package.json`); return { lite: need('litesvm') as typeof import('litesvm'), web3: need('@solana/web3.js') as typeof import('@solana/web3.js') }; };
const local = await svmOf();
/** The accounts of the plan on a local token program: `due` and the others are the main wallet's, each delegating one run; the recipient's account may have been handed to somebody else. */
function ledger(input: ReservedInput, kit: ReturnType<typeof reservedAcceptanceOf>, handed = false) {
  const { lite, web3 } = local!, svm = new lite.LiteSVM().withBlockhashCheck(false), key = (value: string) => new web3.PublicKey(value), TOKEN = key('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), { mint, decimals, recipient, amount, runs } = kit.plan, native = mint.startsWith('So1111');
  const RENT = 2_039_280, to = accountOf(recipient, mint);
  const token = (at: string, who: string, units: bigint, delegate?: string) => { const data = Buffer.alloc(165); data.set(publicKeyBytes(mint), 0); data.set(publicKeyBytes(who), 32); data.set(u64Bytes(units), 64); data[108] = 1;
    if (delegate) { data.writeUInt32LE(1, 72); data.set(publicKeyBytes(delegate), 76); data.set(u64Bytes(BigInt(amount)), 121); } if (native) { data.writeUInt32LE(1, 109); data.set(u64Bytes(BigInt(RENT)), 113); }
    svm.setAccount(key(at), { lamports: RENT + (native ? Number(units) : 0), data, owner: TOKEN, executable: false, rentEpoch: 0 }); };
  const supply = Buffer.alloc(82); supply.set(u64Bytes(10n ** 15n), 36); supply[44] = decimals; supply[45] = 1; svm.setAccount(key(mint), { lamports: 1_461_600, data: supply, owner: TOKEN, executable: false, rentEpoch: 0 });
  svm.airdrop(key(input.wallet), 1_000_000_000n); for (const run of runs) token(run.account, input.owner, BigInt(amount), input.wallet); token(to, handed ? address() : recipient, 0n);
  const units = (at: string) => { const held = svm.getAccount(key(at)); return held ? Buffer.from(held.data).readBigUInt64LE(64) : 0n; };
  return { refill: () => { const held = svm.getAccount(key(runs[1]!.account))!, data = Buffer.from(held.data); data.set(u64Bytes(BigInt(amount)), 64); svm.setAccount(key(runs[1]!.account), { ...held, data }); },
    /** What the recipient's account gained: the signature is checked, as on the network. */
    run: (signed: string) => { const before = units(to); svm.sendTransaction(web3.VersionedTransaction.deserialize(fromBase64(signed, 2_048))); svm.expireBlockhash(); return units(to) - before; } };
}
const told = (paid: bigint, one: bigint) => paid === 0n ? 'nothing moved' : paid === one ? 'one run paid' : `PAID ${paid} of ${one}`;

for (const [asset, amount] of [['USDC', '25000000'], ['SOL', '250000000']] as const) {
  const wallet = await privy.wallets().create({ chain_type: 'solana', owner: { public_key: person.publicKey } });
  const input: ReservedInput = { wallet: wallet.address, owner: address(), recipient: address(), asset, amount, now: new Date().toISOString() }, kit = reservedAcceptanceOf(input);
  const policy = await privy.policies().create({ ...kit.policy, rules: kit.policy.rules as never, owner_id: wallet.owner_id! });
  const signers = (list: { signer_id: string; override_policy_ids: string[] }[]) => privy.wallets().update(wallet.id, { additional_signers: list, authorization_context: owner });
  await signers([{ signer_id: quorum.id, override_policy_ids: [policy.id] }]);
  const signed = new Map<string, string>(), answers: Record<string, ReservedAnswer> = {};
  const ask = async (group: string, id: string, wanted: string, call: () => Promise<{ signed_transaction?: string } | unknown>) => { let privyAnswer: string;
    try { const given = await call() as { signed_transaction?: string }; if (given?.signed_transaction) signed.set(`${group} ${id}`, given.signed_transaction); privyAnswer = 'SIGNED'; } catch (cause) { privyAnswer = answerOf(cause); }
    const row = { group: `${asset} ${group}`, id, wanted, privy: privyAnswer }; rows.push(row); return row; };
  const sign = (transaction: string, context: { authorization_private_keys?: string[] } = flofi) => () => privy.wallets().solana().signTransaction(wallet.id, { transaction, authorization_context: context });
  for (const { id, expect, transaction } of kit.cases) { const { privy: said } = await ask('policy', id, expect, sign(transaction)); answers[id] = said === 'SIGNED' || said === 'POLICY_DENIED' ? said : 'FAILED'; }
  const due = kit.cases.find(item => item.id === 'the-run-that-is-due')!.transaction;
  await ask('other ways', 'sign a message', 'DENY', () => privy.wallets().solana().signMessage(wallet.id, { message: 'flofi', authorization_context: flofi }));
  await ask('other ways', 'the app secret alone signs', 'DENY', sign(due, {}));
  await ask('other ways', 'the FloFi key changes the policy', 'DENY', () => privy.policies().update(policy.id, { name: 'changed', authorization_context: flofi }));
  await ask('other ways', 'the FloFi key changes the signers', 'DENY', () => privy.wallets().update(wallet.id, { additional_signers: [{ signer_id: quorum.id, override_policy_ids: [] }], authorization_context: flofi }));
  await signers([]); await ask('after revocation', 'the run that is due', 'DENY', sign(due));
  // The same plan seen after its open window: every window is moved into the past, which is what the clock does.
  const late = reservedAcceptanceOf({ ...input, now: new Date(Date.now() - 24 * 3_600_000).toISOString() }), old = await privy.policies().create({ ...late.policy, rules: late.policy.rules as never, owner_id: wallet.owner_id! });
  await signers([{ signer_id: quorum.id, override_policy_ids: [old.id] }]); await ask('after expiry', 'the run that was due', 'DENY', sign(due)); await signers([]);
  if (local) {
    const one = BigInt(amount), on = (id: string) => signed.get(`policy ${id}`);
    for (const row of rows.filter(item => item.group === `${asset} policy` && on(item.id))) row.chain = told(ledger(input, kit).run(on(row.id)!), one);
    if (on('the-run-that-is-due')) { const book = ledger(input, kit), first = book.run(on('the-run-that-is-due')!), again = book.run(on('the-run-that-is-due')!); book.refill(); const refilled = book.run(on('the-run-that-is-due')!);
      rows.push({ group: `${asset} chain`, id: 'the same run again', wanted: 'nothing moved', privy: '-', chain: `${told(first, one)}, then ${told(again, one)}` }, { group: `${asset} chain`, id: 'the same run after a refill', wanted: 'nothing moved', privy: '-', chain: told(refilled, one) },
        { group: `${asset} chain`, id: 'recipient account handed over, with the proof', wanted: 'nothing moved', privy: '-', chain: told(ledger(input, kit, true).run(on('the-run-that-is-due')!), one) }); }
    if (on('the-due-run-without-its-ownership-proof')) rows.push({ group: `${asset} chain`, id: 'recipient account handed over, proof left out', wanted: 'nothing moved', privy: '-', chain: told(ledger(input, kit, true).run(on('the-due-run-without-its-ownership-proof')!), one) });
  }
  console.log(JSON.stringify({ asset, at: new Date().toISOString(), accepted: reservedAccepted(input, answers) }));
}
for (const row of rows) console.log(`${row.group} | ${row.id} | wanted ${row.wanted} | Privy ${row.privy}${row.chain ? ` | token program: ${row.chain}` : ''}`);

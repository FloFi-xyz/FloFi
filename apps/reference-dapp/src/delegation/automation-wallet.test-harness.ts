// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001: Privy, as an HTTP double behind the OFFICIAL SDK (tests only, MOCKED evidence). It is given to the SDK as its `fetch`, so what FloFi
 * sends is what the SDK really sends. It does the two things FloFi relies on and must not assume:
 *
 *   - it verifies the request signature of FloFi's authorization key (P-256, the SDK's own payload) before anything is signed;
 *   - it EVALUATES the policy, condition by condition, as Privy documents it: decoded calldata by ABI and field name, case-sensitive text, every condition of a rule must hold, no matching rule means
 *     no, a missing rule for a method means no. A policy that does not limit something does not limit it here either.
 *
 * It is a double: it says nothing about how Privy itself behaves. That is checked on a real app before the feature is turned on (docs/deploy/AUTOMATION-WALLETS.md).
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { formatRequestForAuthorizationSignature } from '@privy-io/node';
import { base58Encode, erc7710, fromBase64, parseMessageV0, parseTransaction, readU64, serializeTransaction, toBase64 } from '@defi-workflow-engine/reference-compiler';
import { JUPITER_SOLANA_MAINNET, SOLANA_MAINNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { accountOf } from './automation-wallet-solana.ts';
import { readAnchor, type AnchorIdl } from './anchor-idl.ts';
import { checksum } from './automation-wallet.ts';
import { evmWallet } from './evm-wallet.test-harness.ts';

const D = erc7710;
type Json = Record<string, unknown>;
/** An ed25519 wallet of one person, as Privy would hold it. */
export function solanaKey() { const { privateKey, publicKey } = generateKeyPairSync('ed25519'), address = base58Encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)); return { address, sign: (message: Uint8Array) => Uint8Array.from(sign(null, message, privateKey)) }; }
export type SolanaDoubleWallet = { readonly id: string; readonly address: string; readonly key: ReturnType<typeof solanaKey>; ownerId: string | null; signers: { signer_id: string; override_policy_ids: string[] }[] };
export type DoubleWallet = { readonly id: string; readonly address: string; readonly key: Awaited<ReturnType<typeof evmWallet>>; ownerId: string | null; signers: { signer_id: string; override_policy_ids: string[] }[] };
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Abi = readonly { readonly name: string; readonly inputs: readonly { readonly name: string; readonly type: string }[] }[];
/** The named arguments of a call to exactly one function of `abi`, or null. Static types only: what FloFi's policies use. */
function decode(abi: Abi, data: string): { readonly name: string; readonly args: Readonly<Record<string, string | bigint>> } | null {
  for (const f of abi) {
    if (!data.startsWith(D.selectorOf(`${f.name}(${f.inputs.map(i => i.type).join(',')})`))) continue;
    const words = data.slice(10).match(/.{64}/g) ?? [];
    if (words.length < f.inputs.length) return null;
    return { name: f.name, args: Object.fromEntries(f.inputs.map((input, i) => [input.name, input.type === 'address' ? checksum('0x' + words[i]!.slice(24)) : BigInt('0x' + words[i]!)])) };
  }
  return null;
}
function holds(c: Json, tx: Json, now: number): boolean {
  const field = String(c.field), against = c.value, compare = (actual: string | bigint | undefined): boolean => {
    if (actual === undefined) return false;
    if (typeof actual === 'bigint') {
      const [a, b] = [actual, Array.isArray(against) ? null : BigInt(String(against))];
      return b === null ? (against as string[]).some(v => BigInt(v) === a) : c.operator === 'eq' ? a === b : c.operator === 'lt' ? a < b : c.operator === 'lte' ? a <= b : c.operator === 'gt' ? a > b : c.operator === 'gte' ? a >= b : false;
    }
    return c.operator === 'eq' ? actual === against : c.operator === 'in' ? (against as string[]).includes(actual) : false;
  };
  if (c.field_source === 'system') return compare(BigInt(now));
  if (c.field_source === 'ethereum_transaction') return compare(field === 'to' ? String(tx.to) : tx[field] === undefined ? undefined : BigInt(String(tx[field])));
  if (c.field_source !== 'ethereum_calldata') return false;
  const call = decode(c.abi as Abi, String(tx.data ?? '0x')), [name, argument] = field.split('.');
  return call !== null && call.name === name && argument !== undefined && compare(call.args[argument]);
}
export const allows = (policy: Json | undefined, method: string, tx: Json, now: number): boolean => {
  const rules = ((policy?.rules ?? []) as Json[]).filter(r => r.method === method || r.method === '*'), met = rules.filter(r => (r.conditions as Json[]).every(c => holds(c, tx, now)));
  return !met.some(r => r.action === 'DENY') && met.some(r => r.action === 'ALLOW');
};

const PROGRAM = { ...SOLANA_MAINNET_TRANSFER.programs, jupiter: JUPITER_SOLANA_MAINNET.programs.jupiter };
/**
 * A Solana policy as Privy documents it: every instruction of the transaction needs an ALLOW rule of its own; a condition on an address that the transaction only names through a lookup table
 * cannot be evaluated, and the transaction is refused.
 */
export function instructionPolicyAllows(policy: Json | undefined, transaction: string, now: number): boolean {
  const message = parseMessageV0(parseTransaction(fromBase64(transaction, 2_048)).message), rules = ((policy?.rules ?? []) as Json[]).filter(r => r.method === 'signTransaction');
  const LOOKED_UP = 'in a lookup table';
  return message.instructions.length > 0 && message.instructions.every(ix => {
    const programId = message.staticKeys[ix.programIdIndex]!, accounts = ix.accounts.map(i => ({ pubkey: message.staticKeys[i] ?? LOOKED_UP })), at = (i: number) => accounts[i]?.pubkey, data = ix.data;
    const fields: Record<string, Record<string, string | bigint | undefined>> = { solana_program_instruction: { programId },
      solana_system_program_instruction: programId === PROGRAM.system && data[0] === 2 && data.length === 12 ? { instructionName: 'Transfer', 'Transfer.from': at(0), 'Transfer.to': at(1), 'Transfer.lamports': readU64(data, 4) } : {},
      solana_token_program_instruction: programId !== PROGRAM.token ? {} : data[0] === 12 ? { instructionName: 'TransferChecked', 'TransferChecked.source': at(0), 'TransferChecked.mint': at(1), 'TransferChecked.destination': at(2), 'TransferChecked.authority': at(3), 'TransferChecked.amount': readU64(data, 1) }
        : data[0] === 9 ? { instructionName: 'CloseAccount', 'CloseAccount.account': at(0), 'CloseAccount.destination': at(1), 'CloseAccount.authority': at(2) } : {} };
    const met = rules.filter(r => (r.conditions as Json[]).every(c => {
      let actual: string | bigint | undefined;
      if (c.field_source === 'system') actual = BigInt(now);
      else if (c.field_source === 'solana_instruction_data') {
        const read = readAnchor(c.idl as AnchorIdl, { data, accounts }), [name, part, field] = String(c.field).split('.');
        actual = read && read.name === name ? part === 'args' ? read.args[field!] as bigint : read.accounts[field!] : undefined;
      } else actual = fields[String(c.field_source)]?.[String(c.field)];
      if (actual === undefined || actual === LOOKED_UP) return false;
      return typeof actual === 'bigint' ? c.operator === 'eq' ? actual === BigInt(String(c.value)) : c.operator === 'lt' ? actual < BigInt(String(c.value)) : c.operator === 'lte' ? actual <= BigInt(String(c.value)) : c.operator === 'gte' ? actual >= BigInt(String(c.value)) : false
        : c.operator === 'eq' ? actual === c.value : c.operator === 'in' ? (c.value as string[]).includes(actual) : false;
    }));
    return met.length > 0 && met.every(r => r.action === 'ALLOW');
  });
}

/**
 * Extra invariant required of a future signer. This is a separate test oracle,
 * not a feature of the Privy rules above. For one exact-input run there must be
 * exactly one payment or swap. Even two smaller payments are not that run.
 */
export function allowsSolana(policy: Json | undefined, transaction: string, now: number): boolean {
  if (!instructionPolicyAllows(policy, transaction, now)) return false;
  const message = parseMessageV0(parseTransaction(fromBase64(transaction, 2_048)).message);
  const rules = policy!.rules as Json[], swap = rules.some(r => r.name === 'Swap'), wrap = rules.some(r => r.name === 'Wrap');
  const open = rules.find(r => r.name === 'Token account');
  const accounts = (open?.conditions as Json[] | undefined)?.find(c => c.operator === 'in')?.value as string[] | undefined;
  const list = [...message.instructions];
  function take(program: string, opcode?: number, account?: string): boolean {
    const ix = list[0];
    if (!ix || message.staticKeys[ix.programIdIndex] !== program || opcode !== undefined && ix.data[0] !== opcode ||
        account && message.staticKeys[ix.accounts[1]!] !== account) return false;
    list.shift();
    return true;
  }
  if (message.header[0] !== 1 || !take(PROGRAM.computeBudget, 2)) return false;
  take(PROGRAM.computeBudget, 3);
  if (wrap) {
    take(PROGRAM.token, 9);
    if (!take(PROGRAM.system, 2)) return false;
  }
  for (const address of accounts ?? []) if (!take(PROGRAM.associatedToken, 1, address)) return false;
  if (swap && list[0]) {
    const source = message.staticKeys[list[0].accounts[1]!], mint = message.staticKeys[list[0].accounts[3]!];
    // An inline source mint must derive the pinned account. Only the worker resolves lookup tables.
    if (mint && source !== accountOf(message.staticKeys[0]!, mint)) return false;
  }
  if (swap ? !take(PROGRAM.jupiter) : open ? !take(PROGRAM.token, 12) : !take(PROGRAM.system, 2)) return false;
  return (!wrap || take(PROGRAM.token, 9)) && list.length === 0;
}

export const DOUBLE_SIGNER_ID = 'signerflofi0000000000001';
/** `authorizationKey`: FloFi's key, for a double that runs in another process than FloFi (the browser suite). Without it, a new one of this run. */
export function privyDouble(clock: () => number, authorizationKey?: string) {
  const privateKey = authorizationKey ? createPrivateKey({ key: Buffer.from(authorizationKey, 'base64'), format: 'der', type: 'pkcs8' }) : generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey, publicKey = createPublicKey(privateKey), signerId = DOUBLE_SIGNER_ID;
  const identity = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const accessToken = (sub = 'did:privy:person01') => {
    const iat = Math.floor(Date.now() / 1000);
    const body = [{ alg: 'ES256', typ: 'JWT', kid: 'mock' }, { iss: 'privy.io', aud: 'appflofi00000000000000001', sub, sid: 'csfixture0000000000000000', iat, exp: iat + 3600 }]
      .map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
    return body + '.' + sign('sha256', Buffer.from(body), { key: identity.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  };
  const people = new Map<string, string>();
  const wallets = new Map<string, DoubleWallet>(), solana = new Map<string, SolanaDoubleWallet>(), policies = new Map<string, Json>(), quorums = new Map<string, Json>(), log: { readonly method: string; readonly path: string; readonly body: Json }[] = [];
  const control = { /** The next request gets no answer. */ down: false, /** Runs before a signature is made. */ beforeSign: null as null | (() => Promise<void>), /** Replaces the signed bytes. */ tamper: null as null | ((raw: string) => Promise<string>), signatures: 0 };
  const shapeSolana = (w: SolanaDoubleWallet) => ({ id: w.id, address: w.address, chain_type: 'solana', additional_signers: w.signers, owner_id: w.ownerId, policy_ids: [], created_at: 1, exported_at: null, imported_at: null });
  const shape = (w: DoubleWallet) => ({ id: w.id, address: checksum(w.address), chain_type: 'ethereum', additional_signers: w.signers, owner_id: w.ownerId, policy_ids: [], created_at: 1, exported_at: null, imported_at: null });
  let made = 0;
  const transport = (async (input: Request | string | URL, init?: RequestInit) => {
    const request = new Request(input, init), url = new URL(request.url), text = request.method === 'GET' ? '' : await request.text(), body = (text ? JSON.parse(text) : {}) as Json, path = url.pathname;
    log.push({ method: request.method, path, body });
    if (control.down) return answer(503, { error: 'unavailable' });
    if (path === '/v1/apps/appflofi00000000000000001/jwks.json') return answer(200, { keys: [{ ...identity.publicKey.export({ format: 'jwk' }), kid: 'mock', alg: 'ES256', use: 'sig' }] });
    if (path.startsWith('/v1/users/')) {
      const id = decodeURIComponent(path.slice('/v1/users/'.length));
      return answer(200, { id, created_at: 1, linked_accounts: ([[wallets, 'ethereum'], [solana, 'solana']] as const).flatMap(([held, chain_type]) => [...held.values()].filter(w => people.get(w.address) === id).map((w, index) => ({
        type: 'wallet', id: w.id, address: w.address, chain_type, wallet_client_type: 'privy', connector_type: 'embedded', imported: false, wallet_index: index + 1, delegated: w.signers.length > 0, user_can_sign: true,
      }))) });
    }
    if (path === '/v1/wallets/address' && solana.has(String(body.address))) return answer(200, shapeSolana(solana.get(String(body.address))!));
    if (path === '/v1/wallets/address') { const w = wallets.get(String(body.address).toLowerCase()); return w ? answer(200, shape(w)) : answer(404, { error: 'not found' }); }
    if (path.startsWith('/v1/key_quorums/')) { const q = quorums.get(path.split('/').at(-1)!); return q ? answer(200, q) : answer(404, { error: 'not found' }); }
    if (path === '/v1/policies' && request.method === 'POST') {
      const id = `policy${String(++made).padStart(18, '0')}`, { rules, ...rest } = body;
      // Ids of its own on every rule, and conditions in another order: what FloFi compares is what the policy says.
      policies.set(id, { ...rest, id, created_at: 1, owner_id: body.owner_id ?? null, rules: (rules as Json[]).map((r, i) => ({ id: `rule${i}`, ...r, conditions: [...r.conditions as Json[]].reverse() })) });
      return answer(200, policies.get(id));
    }
    if (path.startsWith('/v1/policies/')) { const p = policies.get(path.split('/').at(-1)!); return p ? answer(200, p) : answer(404, { error: 'not found' }); }
    const rpc = /^\/v1\/wallets\/([^/]+)\/rpc$/.exec(path);
    if (rpc) {
      const w = [...wallets.values(), ...solana.values()].find(x => x.id === rpc[1]), header = (name: string) => request.headers.get(name) ?? undefined;
      const payload = formatRequestForAuthorizationSignature({ version: 1, method: 'POST', url: `${url.origin}${path}`, body, headers: { 'privy-app-id': header('privy-app-id')!, ...header('privy-idempotency-key') ? { 'privy-idempotency-key': header('privy-idempotency-key')! } : {},
        ...header('privy-request-expiry') ? { 'privy-request-expiry': header('privy-request-expiry')! } : {} } });
      const signed = verify('sha256', payload, publicKey, Buffer.from(header('privy-authorization-signature') ?? '', 'base64')), signer = w?.signers.find(s => s.signer_id === signerId);
      if (!w || !signed || !signer) return answer(401, { error: 'no valid authorization' });
      const tx = ((body.params as Json | undefined)?.transaction ?? {}) as Json;
      // A signer with no policy of its own could sign anything: that is what Privy documents, so that is what happens here.
      if (wallets.has(w.address) && signer.override_policy_ids.length && !allows(policies.get(signer.override_policy_ids[0]!), String(body.method), tx, clock())) return answer(400, { error: 'RPC request denied due to policy violation' });
      const coin = [...solana.values()].find(x => x.id === rpc[1]), params = body.params as { transaction?: string; encoding?: string } | undefined;
      if (coin && body.method === 'signTransaction' && params?.encoding === 'base64') {
        if (signer.override_policy_ids.length && !allowsSolana(policies.get(signer.override_policy_ids[0]!), params.transaction!, clock())) return answer(400, { error: 'RPC request denied due to policy violation' });
        await control.beforeSign?.();
        control.signatures += 1;
        const { message } = parseTransaction(fromBase64(params.transaction, 2_048)), raw = toBase64(serializeTransaction(coin.key.sign(message), message));
        return answer(200, { method: 'signTransaction', data: { encoding: 'base64', signed_transaction: control.tamper ? await control.tamper(raw) : raw } });
      }
      if (body.method !== 'eth_signTransaction' || coin) return answer(400, { error: 'not modelled' });
      await control.beforeSign?.();
      const n = (v: unknown) => BigInt(String(v)), unsigned: erc7710.Eip1559 = { chainId: n(tx.chain_id), nonce: n(tx.nonce), maxPriorityFeePerGas: n(tx.max_priority_fee_per_gas), maxFeePerGas: n(tx.max_fee_per_gas), gasLimit: n(tx.gas_limit), to: String(tx.to), value: n(tx.value), data: String(tx.data) };
      control.signatures += 1;
      const raw = await signAs((w as DoubleWallet).key, unsigned);
      return answer(200, { method: 'eth_signTransaction', data: { encoding: 'rlp', signed_transaction: control.tamper ? await control.tamper(raw) : raw } });
    }
    return answer(404, { error: `not modelled ${path}` });
  }) as typeof fetch;
  return {
    accessToken, transport, signerId, wallets, solana, policies, quorums, log, control, app: { verificationKey: identity.publicKey.export({ format: 'pem', type: 'spki' }).toString(), appId: 'appflofi00000000000000001', appSecret: 'secret-for-tests-only-000000', apiUrl: 'https://api.privy.io' },
    authorizationKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    /** An embedded wallet of one person. */
    async createWallet(person = 'did:privy:person01'): Promise<DoubleWallet> {
      const key = await evmWallet(), { address } = key, ownerId = 'owner' + createHash('sha256').update(person).digest('hex').slice(0, 19);
      quorums.set(ownerId, { id: ownerId, user_ids: [person], authorization_keys: [], authorization_threshold: 1, display_name: null });
      const w: DoubleWallet = { id: `wallet${String(wallets.size + 1).padStart(18, '0')}`, address, key, ownerId, signers: [] };
      people.set(address, person);
      wallets.set(address, w);
      return w;
    },
    createSolanaWallet(person = 'did:privy:person01'): SolanaDoubleWallet {
      const key = solanaKey(), ownerId = 'owner' + createHash('sha256').update(person).digest('hex').slice(0, 19), w: SolanaDoubleWallet = { id: `solana${String(solana.size + 1).padStart(18, '0')}`, address: key.address, key, ownerId, signers: [] };
      quorums.set(ownerId, { id: ownerId, user_ids: [person], authorization_keys: [], authorization_threshold: 1, display_name: null }); people.set(key.address, person); solana.set(key.address, w);
      return w;
    },
    /** What the person does in their own browser (`addSigners`, `removeSigners`). */
    addSigner(address: string, policyId: string) { (wallets.get(address) ?? solana.get(address))!.signers.push({ signer_id: signerId, override_policy_ids: [policyId] }); },
    removeSigners(address: string) { (wallets.get(address) ?? solana.get(address))!.signers = []; },
  };
}
export type PrivyDouble = ReturnType<typeof privyDouble>;
/** A signature of the person's own wallet, made in their browser. */
export const signDigestAs = (key: DoubleWallet['key'], digest: string): Promise<string> => key.signDigest(digest);
export const signAs = async (key: DoubleWallet['key'], tx: erc7710.Eip1559): Promise<string> => (await key.signTransaction(tx)).raw;

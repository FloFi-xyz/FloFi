// SPDX-License-Identifier: AGPL-3.0-only
/** Solana FAST_MCTP direct instructions and Base USDC receipts. These checks do not authorize a
 * route. In particular a quote, a provider status or an unverified message is never a burn proof.
 * Layouts: Mayan swap-sdk fastMctp, Base FastMCTP.sol, Circle MessageTransmitterV2 and BaseTokenMessenger. */
import { UNIVERSAL_ROUTER_DEPLOYMENT } from '@defi-workflow-engine/action-registry';
import { createHash } from 'node:crypto';
import { isStrictSolanaSigner, base58Encode, associatedTokenAddress, findProgramAddress, compileMessageV0, serializeMessageV0, fromBase64, parseMessageV0, parseTransaction, publicKeyBytes,
  serializeSignedTransaction, supplyTopic, toBase64, verifyEd25519, SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID as ATA } from '@defi-workflow-engine/reference-compiler';
import { solanaCredit, solanaFinalizedTransaction } from './solana-chain.ts';
import type { Rpc } from '../public-testnet-service.ts';
import type { UniversalHttp } from './http.ts';
import { evmCanonicalReceipt, evmCodeSha256, sha256Hex, hex, isObject, quantity } from './evm-chain.ts';

const PROGRAM = 'Gx9rivpS3YR8pBFwMuP6omYqVxunpLvLkNn7ubNyuZZ5';
const CORE = 'CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC';
const CCTP_MESSENGER_PROGRAM = 'CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe';
export const MAYAN_SOURCE_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MINT = MAYAN_SOURCE_USDC;
const MAYAN = '0xc1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741';
export const MAYAN_BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const USDC = MAYAN_BASE_USDC;
const TRANSMITTER = '0x81d40f21f12a8f0e3252bccb954d722d4c464b64';
const MESSENGER = '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d';
function requireProof(ok: unknown, code = 'MAYAN_CCTP_PROOF_INVALID'): asserts ok {
  if (!ok) throw new Error(code);
}
const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const SYSTEM = '11111111111111111111111111111111';
type DirectIntent = Readonly<{ owner: string; messageAccount: string; blockhash: string; randomKey: number;
  recipient: string; amount: bigint; minimum: bigint; redeemFee: bigint; maxFee: bigint }>;
type SigningReview = DirectIntent & { readonly message: string };

const anchor = (instruction: string) => createHash('sha256').update('global:' + instruction).digest().subarray(0, 8);

/** Reconstruct only the direct, owner-paid Solana USDC → Base USDC mode. No lookup tables,
 * CPI proxy, arbitrary instructions, referral, gas drop, destination call or swap. */
export function mayanDirectMessage(intent: DirectIntent) {
  const { owner, messageAccount, blockhash, recipient, randomKey, amount, minimum, redeemFee, maxFee } = intent;
  requireProof(isStrictSolanaSigner(owner) && isStrictSolanaSigner(messageAccount) && owner !== messageAccount &&
    Number.isInteger(randomKey) && randomKey >= 0 && randomKey <= 65535 && /^0x[0-9a-f]{40}$/.test(recipient) &&
    BigInt(recipient) !== 0n && ![MAYAN, USDC, TRANSMITTER, MESSENGER].includes(recipient) &&
    amount < (1n << 64n) && minimum > 0n && minimum <= mayanDirectFloor(amount, maxFee, redeemFee));
  const key = Buffer.alloc(2);
  key.writeUInt16LE(randomKey);
  const ledger = findProgramAddress([Buffer.from('LEDGER_BRIDGE'), publicKeyBytes(owner), key], PROGRAM);
  const vault = associatedTokenAddress(ledger, MINT, SPL, ATA);
  const source = associatedTokenAddress(owner, MINT, SPL, ATA);
  const pda = (name: string, ...args: Uint8Array[]) => findProgramAddress([Buffer.from(name), ...args], CCTP_MESSENGER_PROGRAM);
  const transfer = Buffer.alloc(9);
  transfer[0] = 3;
  transfer.writeBigUInt64LE(amount, 1);
  const init = Buffer.alloc(124);
  anchor('init_bridge_ledger').copy(init);
  Buffer.from(recipient.slice(2), 'hex').copy(init, 20);
  init.writeBigUInt64LE(amount, 40);
  init.writeBigUInt64LE(redeemFee, 56);
  init.writeUInt32LE(6, 72); // Circle Base domain
  key.copy(init, 109);
  init.writeBigUInt64LE(maxFee, 111);
  init.writeUInt32LE(2000, 119);
  init[123] = 1;
  const ix = (programId: string, keys: string[], writable: number[], data: Buffer) => ({ programId, data,
    accounts: keys.map((pubkey, i) => ({ pubkey, isSigner: pubkey === owner || pubkey === messageAccount, isWritable: writable.includes(i) })) });
  const instructions = [
    ix(ATA, [owner, vault, ledger, MINT, SYSTEM, SPL], [0, 1], Buffer.from([1])),
    ix(SPL, [source, vault, owner], [0, 1], transfer),
    ix(PROGRAM, [owner, ledger, owner, vault, PROGRAM, MINT, SYSTEM], [0, 1, 2], init),
    ix(PROGRAM, [ledger, vault, owner, PROGRAM, MINT, pda('denylist_account', publicKeyBytes(owner)), pda('sender_authority'),
      pda('denylist_account', publicKeyBytes(ledger)), pda('token_messenger'), pda('remote_token_messenger', Buffer.from('6')),
      pda('token_minter'), pda('local_token', publicKeyBytes(MINT)), pda('__event_authority'),
      findProgramAddress([Buffer.from('message_transmitter')], CORE), messageAccount, CORE, CCTP_MESSENGER_PROGRAM, SPL, SYSTEM],
    [0, 1, 2, 4, 11, 13, 14], anchor('bridge')),
  ];
  requireProof(instructions.flatMap(i => [i.programId, ...i.accounts.map(a => a.pubkey)]).filter(k => k === messageAccount).length === 1);
  return serializeMessageV0(compileMessageV0(owner, instructions, blockhash, {}));
}

/** The message account signs the exact independently compiled Review before the wallet. No
 * signer key is ever received. Reject CPI wrappers and any extra use of the temporary signer. */
export function mayanWalletHandoff(review: SigningReview, partial: string): string {
  const { signatures, message } = parseTransaction(fromBase64(partial));
  const parsed = parseMessageV0(message);
  requireProof(toBase64(message) === review.message && signatures.length === 2 && parsed.header[0] === 2 && parsed.header[1] === 0 &&
    parsed.staticKeys[0] === review.owner && parsed.staticKeys[1] === review.messageAccount && review.owner !== review.messageAccount &&
    signatures[1]!.some(b => b !== 0) && signatures[0]!.every(b => b === 0) && verifyEd25519(signatures[1]!, message, review.messageAccount), 'MAYAN_MESSAGE_SIGNATURE_INVALID');
  requireProof(toBase64(mayanDirectMessage(review)) === review.message, 'MAYAN_MESSAGE_ACCOUNT_INVALID');
  requireProof(fromBase64(partial).length <= 1232 && toBase64(serializeSignedTransaction(signatures, message)) === partial);
  return partial;
}

export function verifyMayanWalletReturn(review: SigningReview, partial: string, signed: string) {
  const prior = parseTransaction(fromBase64(mayanWalletHandoff(review, partial)));
  const { signatures, message } = parseTransaction(fromBase64(signed));
  requireProof(signatures.length === 2 && toBase64(message) === review.message && toBase64(signatures[1]!) === toBase64(prior.signatures[1]!) &&
    verifyEd25519(signatures[0]!, message, review.owner) && toBase64(serializeSignedTransaction(signatures, message)) === signed,
  'MAYAN_WALLET_SIGNATURE_INVALID');
  return { signature: base58Encode(signatures[0]!), transaction: signed };
}

// A finalized debit proves the reviewed transaction landed. It cannot alone identify a CCTP nonce.
export async function verifyMayanSourceDebit(rpc: Parameters<typeof solanaFinalizedTransaction>[0], review: SigningReview,
  partial: string, signed: string) {
  const { signature } = verifyMayanWalletReturn(review, partial, signed);
  const tx = await solanaFinalizedTransaction(rpc, signature);
  if (!tx) return null;
  const message = tx.keys.indexOf(review.messageAccount);
  requireProof(tx.err === null && toBase64(tx.bytes) === signed && message === 1 && tx.pre[message] === 0n && tx.post[message]! > 0n &&
    solanaCredit(tx, review.owner, MINT) === -review.amount, 'MAYAN_SOURCE_DEBIT_INVALID');
  return { signature, slot: tx.slot, contentHash: tx.contentHash, amount: review.amount };
}

// Only for a nonce independently bound to a finalized Solana burn. Circle assigns the nonce
// off-chain. A transaction hint or a matching amount/recipient alone cannot supply this binding.
type Burn = { readonly nonce: string; readonly messageSender: string; readonly amount: bigint; readonly recipient: string;
  readonly minimum: bigint; readonly hook: string; readonly maxFee: bigint };
const word = (value: bigint) => value.toString(16).padStart(64, '0');
const address = (value: string) => '0x' + value.slice(2).padStart(64, '0');
const bytes = (key: string) => Buffer.from(publicKeyBytes(key)).toString('hex');
const RECEIVED = supplyTopic('MessageReceived(address,uint32,bytes32,bytes32,uint32,bytes)');
const MINTED = supplyTopic('MintAndWithdraw(address,uint256,address,uint256)');
const TRANSFER = supplyTopic('Transfer(address,address,uint256)');
const REFUND = supplyTopic('OrderRefunded(uint32,bytes32,uint256)');

/** Require Circle receipt, mint and net USDC credit in the same finalized canonical Base tx.
 * Payload 1 is redeem-only. A refund requires payload 3 and the matching Mayan OrderRefunded. */
export async function verifyMayanBaseSettlement(rpc: Rpc, burn: Burn, hash: string, redemption?: { blockHash: string; blockNumber: string }) {
  requireProof(/^0x[0-9a-f]{64}$/.test(hash) && /^0x[0-9a-f]{64}$/.test(burn.nonce) && BigInt(burn.nonce) !== 0n &&
    /^0x[0-9a-f]{40}$/.test(burn.recipient) && ![MAYAN, USDC, TRANSMITTER, MESSENGER].includes(burn.recipient) &&
    BigInt(burn.recipient) !== 0n && burn.amount > 0n && burn.amount < (1n << 64n) && burn.minimum > 0n && burn.minimum <= burn.amount && burn.maxFee >= 0n && burn.maxFee < burn.amount &&
    /^0x(?:01[0-9a-f]{226}|03[0-9a-f]{274})$/.test(burn.hook) && burn.hook.slice(4, 68) === address(burn.recipient).slice(2));
  requireProof(quantity(await rpc('eth_chainId', [])) === 8453n);
  const final = await rpc('eth_getBlockByNumber', ['finalized', false]);
  const receipt = await evmCanonicalReceipt(rpc, hash);
  requireProof(isObject(final) && receipt && quantity(receipt.status) === 1n && quantity(receipt.blockNumber) <= quantity(final.number) &&
    hex(receipt.to) === MAYAN && Array.isArray(receipt.logs), 'MAYAN_DESTINATION_NOT_FINAL');
  if (redemption) requireProof(hex(receipt.blockHash) === redemption.blockHash && hex(receipt.blockNumber) === redemption.blockNumber);
  const logs = receipt.logs.map((log: unknown) => {
    requireProof(isObject(log) && log.removed !== true && hex(log.transactionHash) === hash &&
      hex(log.blockHash) === hex(receipt.blockHash) && quantity(log.blockNumber) === quantity(receipt.blockNumber) && Array.isArray(log.topics));
    return { emitter: hex(log.address), topics: log.topics.map(hex), data: hex(log.data) };
  });
  const events = (contract: string, topic: string) => logs.filter(l => l.emitter === contract && l.topics[0] === topic);
  const received = events(TRANSMITTER, RECEIVED), minted = events(MESSENGER, MINTED), refunds = events(MAYAN, REFUND);
  const r = received[0], m = minted[0];
  requireProof(received.length === 1 && minted.length === 1 && r && m && r.topics.length === 4 &&
    r.topics[1] === address(MAYAN) && r.topics[2] === burn.nonce && r.topics[3] === '0x' + word(2000n) &&
    m.topics.length === 3 && m.topics[1] === address(MAYAN) && m.topics[2] === address(USDC) && m.data.length === 130);
  const amount = BigInt(m.data.slice(0, 66)), fee = BigInt('0x' + m.data.slice(66));
  requireProof(amount > 0n && amount + fee === burn.amount && fee <= burn.maxFee);
  const prefix = '00000001' + bytes(MINT) + address(MAYAN).slice(2) + word(burn.amount) + bytes(burn.messageSender) + word(burn.maxFee) + word(fee);
  const expiration = r.data.slice(2 + 256 + prefix.length, 2 + 256 + prefix.length + 64);
  const body = prefix + expiration + burn.hook.slice(2);
  requireProof(expiration.length === 64 && r.data === '0x' + word(5n) + bytes(CCTP_MESSENGER_PROGRAM) + word(96n) + word(BigInt(body.length / 2)) +
    body.padEnd(Math.ceil(body.length / 64) * 64, '0'));
  const transfers = events(USDC, TRANSFER);
  const to = address(burn.recipient), credit = transfers.filter(t => t.topics[2] === to);
  requireProof(transfers.every(t => t.topics.length === 3 && t.data.length === 66 && t.topics[1] !== to) &&
    transfers.filter(t => t.topics[1] === '0x' + word(0n) && t.topics[2] === address(MAYAN) && BigInt(t.data) === amount).length === 1 &&
    credit.length === 1 && credit[0]!.topics[1] === address(MAYAN));
  const paid = BigInt(credit[0]!.data);
  if (burn.hook.startsWith('0x03')) {
    const refundFee = BigInt('0x' + burn.hook.slice(180, 196));
    requireProof(refunds.length === 1 && refunds[0]!.topics.length === 1 && refunds[0]!.data === '0x' + word(5n) + burn.nonce.slice(2) + word(amount) &&
      transfers.filter(t => t.topics[1] === address(MAYAN) && t.topics[2] !== to && BigInt(t.data) === refundFee).length === 1 &&
      paid > 0n && paid + refundFee === amount, 'MAYAN_REFUND_MISMATCH');
    return { kind: 'REFUNDED' as const, amount: paid, hash };
  }
  const redeemFee = BigInt('0x' + burn.hook.slice(84, 100));
  requireProof(!refunds.length && burn.hook.slice(164, 166) === '00' && paid >= burn.minimum &&
    paid >= mayanDirectFloor(amount, 0n, redeemFee) && paid + redeemFee <= amount, 'MAYAN_MINT_MISMATCH');
  return { kind: 'DELIVERED' as const, amount: paid, hash };
}

// FastMCTP.redeem computes the protocol fee at redemption (capped at 100 bps).
// The non-auction hook has no amountOutMin. Never treat the current fee as a guarantee.
export function mayanDirectFloor(input: bigint, circleMaxFee: bigint, redeemFee: bigint) {
  requireProof(input > 0n && circleMaxFee >= 0n && redeemFee >= 0n && circleMaxFee + redeemFee < input);
  const net = input - circleMaxFee - redeemFee;
  return net - net / 100n;
}

// Observed finalized loader state at Solana slot 481595581 and Base block 0x433c50c.
// A matching deployment fingerprint establishes identity only, not verified source semantics.
const PROGRAMS = [
  [PROGRAM, 'CvTDZ4Wq6znJKM6Rp3ceXCT9mWjSL9WZsAu5vy5FY2u1', 462537060, 'CdzQ3EsNGEzu5K9w1RG9m1rPW6gbckV823VWDJ9ghkdr', 'd6cc5c1a5252d06c92919661bc6f139a090b9191be3523ffb45ffe48f1dfa7ea'],
  [CORE, '2w2zCf9f5iyr7qcuWQH4DFNNahBZHgYkL4UVU3p5T1iS', 343321624, '9SxKDZRge2ianVfwP1MxzwREMHCn28gdGbrvhTNRGWRq', 'abbe67181ec4edcad11f4a0773d8bf658b2e599d6f1365ebfee1ab0f85fe9bb4'],
  [CCTP_MESSENGER_PROGRAM, '9ZEnLvCp3weopBnSaoSSjn7hoVk6zMXMpfH3LjNzBFFF', 343322709, 'HaxwvTGZFT7K8yvQKaUNZxyD593jr4gXCppu4uqQhyXK', 'ccdac46adb68c570556bd15f7caddc52dd16fb96e0bbc8f5a46129555adbeeb2'],
] as const;
const ERC1967 = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const USDC_SLOT = '0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3';
const CIRCLE_PROXY = '501b4a60e24ea82032b7442d75995dee3bdbfc17b25caffc3c955eadc8c2a418';
const PROXIES = [
  [TRANSMITTER, CIRCLE_PROXY, ERC1967, '0x7db629f6acc20be49a0a7565c21cc178e9ac21e3', '5814f08b2cfc739969f545b292e0bac835b38011d5efbd936f921bde393d8fca'],
  [MESSENGER, CIRCLE_PROXY, ERC1967, '0x555e272506c06e7e559d57418563742afe363ec8', '81ca2a58e76495642226a9ba09391e5c4c6f8edf618f205dff274d1313144ffa'],
  [USDC, '98d785fcb1bf847f287adc2310759fd94cc13e754b974bc72131382e8266f607', USDC_SLOT, '0x2ce6311ddae708829bc0784c967b7d77d19fd779', 'dcb3b7ca28662970d0a7cdad420e529fb837d7bf8a246b1a680c20e153db79e8'],
] as const;
type SourceRpc = Parameters<typeof solanaFinalizedTransaction>[0];

export async function assertMayanDeployments(source: SourceRpc, base: Rpc, at: string, minContextSlot: number) {
  const code = 'UNIVERSAL_UNEXPECTED_CONTRACT';
  requireProof(quantity(await base('eth_chainId', [])) === 8453n && /^0x[0-9a-f]+$/.test(at), code);
  requireProof(await evmCodeSha256(base, MAYAN, at) === '43019214a5354de484670e78f104b37407fdc5c17a055bb526968cab38c1d7dc', code);
  await Promise.all(PROXIES.map(async ([proxy, hash, slot, implementation, digest]) => {
    requireProof(await evmCodeSha256(base, proxy, at) === hash &&
      hex(await base('eth_getStorageAt', [proxy, slot, at])) === address(implementation) &&
      await evmCodeSha256(base, implementation, at) === digest, code);
  }));
  requireProof(Number.isSafeInteger(minContextSlot) && PROGRAMS.every(([, , deployed]) => minContextSlot > deployed) &&
    await source('getGenesisHash', []) === UNIVERSAL_ROUTER_DEPLOYMENT.solana.genesisHash, code);
  // Each program and its ProgramData must fit in the bounded Solana RPC response.
  const accounts = (await Promise.all(PROGRAMS.map(async ([id, data], index) => {
    const keys = index === PROGRAMS.length - 1 ? [id, data, MINT] : [id, data];
    const result = await source('getMultipleAccounts', [keys, { encoding: 'base64', commitment: 'finalized', minContextSlot }]);
    requireProof(isObject(result) && isObject(result.context) && Number.isSafeInteger(result.context.slot) &&
      Number(result.context.slot) >= minContextSlot && Array.isArray(result.value) && result.value.length === keys.length, code);
    return result.value;
  }))).flat();
  const read = (index: number, executable: boolean, owner = 'BPFLoaderUpgradeab1e11111111111111111111111') => {
    const a: unknown = accounts[index];
    requireProof(isObject(a) && a.owner === owner && a.executable === executable && Array.isArray(a.data) && a.data[1] === 'base64', code);
    return Buffer.from(fromBase64(a.data[0], 16_000_000));
  };
  PROGRAMS.forEach(([, account, slot, authority, hash], i) => {
    const p = read(2 * i, true), d = read(2 * i + 1, false);
    requireProof(p.length === 36 && p.readUInt32LE() === 2 && base58Encode(p.subarray(4)) === account &&
      d.length > 45 && d.readUInt32LE() === 3 && d.readBigUInt64LE(4) === BigInt(slot) && d[12] === 1 &&
      base58Encode(d.subarray(13, 45)) === authority && sha256Hex(d.subarray(45)) === hash, code);
  });
  const mint = read(6, false, SPL);
  requireProof(mint.length === 82 && mint[44] === 6 && mint[45] === 1, code);
}

/** Match a single Circle V2 response to the finalized source lookup, not to a provider-supplied nonce.
 * Standard finality only. Circle's executed fee and expiration are zero for this restricted path. */
export function mayanDirectAttestation(raw: unknown, signature: string, intent: DirectIntent) {
  requireProof(isObject(raw) && raw.sourceTxHash === signature && Array.isArray(raw.messages) && raw.messages.length === 1);
  const m: unknown = raw.messages[0];
  requireProof(isObject(m) && m.cctpVersion === 2);
  if (m.status === 'pending_confirmations') return null;
  requireProof(m.status === 'complete' && typeof m.message === 'string' && typeof m.attestation === 'string' &&
    /^0x(?:[a-f0-9]{130})+$/.test(m.attestation) && typeof m.eventNonce === 'string' && /^0x[0-9a-f]{64}$/.test(m.eventNonce) && BigInt(m.eventNonce) > 0n);
  const key = Buffer.alloc(2);
  key.writeUInt16LE(intent.randomKey);
  const messageSender = findProgramAddress([Buffer.from('LEDGER_BRIDGE'), publicKeyBytes(intent.owner), key], PROGRAM);
  const hook = '0x01' + address(intent.recipient).slice(2) + '00'.repeat(8) + word(intent.redeemFee).slice(-16) + '00'.repeat(65);
  const body = '00000001' + bytes(MINT) + address(MAYAN).slice(2) + word(intent.amount) + bytes(messageSender) + word(intent.maxFee) +
    word(0n) + word(0n) + hook.slice(2);
  const header = '0x000000010000000500000006' + m.eventNonce.slice(2) + bytes(CCTP_MESSENGER_PROGRAM) +
    address(MESSENGER).slice(2) + address(MAYAN).slice(2) + '000007d0000007d0';
  requireProof(m.message === header + body, 'MAYAN_MESSAGE_MISMATCH');
  const burn = { nonce: m.eventNonce, messageSender, amount: intent.amount, recipient: intent.recipient, minimum: intent.minimum, maxFee: intent.maxFee, hook };
  return { burn, body, message: m.message, attestation: m.attestation };
}

/** Read-only reconciliation. Only the pinned Base redemption accepting the exact Iris attestation
 * proves signature validity. A pending attestation or missing receipt cannot establish a refund. */
export async function verifyMayanDirectDelivery(source: SourceRpc, base: Rpc, circle: Pick<UniversalHttp, 'get'>,
  review: SigningReview, partial: string, signed: string, hash: string) {
  let inner: unknown;
  const debit = await verifyMayanSourceDebit(async (method, args) => {
    const tx = await source(method, args);
    if (isObject(tx) && isObject(tx.meta)) inner = tx.meta.innerInstructions;
    return tx;
  }, review, partial, signed);
  if (!debit) return { kind: 'SOURCE_PENDING' as const };
  const raw = await circle.get('https://iris-api.circle.com/v2/messages/5?transactionHash=' + debit.signature);
  const proof = mayanDirectAttestation(raw, debit.signature, review);
  if (!proof) return { kind: 'ATTESTATION_PENDING' as const };
  const { burn, body, message, attestation } = proof;
  const reverse = mayanDirectAttestation(await circle.get('https://iris-api.circle.com/v2/messages/5?nonce=' + burn.nonce), debit.signature, review);
  requireProof(reverse?.message === message && reverse.attestation === attestation, 'MAYAN_MESSAGE_MISMATCH');
  const keys = parseMessageV0(fromBase64(review.message)).staticKeys;
  requireProof(Array.isArray(inner));
  const groups = inner.filter(g => isObject(g) && g.index === 3);
  requireProof(groups.length === 1 && Array.isArray(groups[0].instructions));
  const instructions: unknown[] = groups[0].instructions;
  const vault = associatedTokenAddress(burn.messageSender, MINT, SPL, ATA);
  const spl = Buffer.alloc(9);
  spl[0] = 8; spl.writeBigUInt64LE(review.amount, 1);
  const send = Buffer.concat([anchor('send_message'), Buffer.from('06000000' + address(MESSENGER).slice(2) +
    address(MAYAN).slice(2) + 'd007000056010000' + body, 'hex')]);
  const matches = (id: string, data: Buffer, accounts: Record<number, string>) => instructions.filter(i => {
    if (!isObject(i) || i.programIdIndex !== keys.indexOf(id) || i.data !== base58Encode(data) || !Array.isArray(i.accounts)) return false;
    const indexes = i.accounts;
    return Object.entries(accounts).every(([n, key]) => indexes[Number(n)] === keys.indexOf(key));
  }).length === 1;
  requireProof(matches(SPL, spl, { 0: vault, 1: MINT, 2: burn.messageSender }) &&
    matches(CORE, send, { 3: review.messageAccount, 4: CCTP_MESSENGER_PROGRAM }), 'MAYAN_BURN_MISMATCH');
  requireProof(/^0x[0-9a-f]{64}$/.test(hash));
  const tx = await base('eth_getTransactionByHash', [hash]);
  if (!tx || isObject(tx) && tx.blockNumber === null) return { kind: 'DESTINATION_PENDING' as const };
  const encode = (data: string) => word(BigInt(data.length / 2 - 1)) + data.slice(2).padEnd(Math.ceil((data.length - 2) / 64) * 64, '0');
  const first = encode(message);
  requireProof(isObject(tx) && tx.hash === hash && hex(tx.to) === MAYAN && hex(tx.input) === supplyTopic('redeem(bytes,bytes)').slice(0, 10) +
    word(64n) + word(64n + BigInt(first.length / 2)) + first + encode(attestation), 'MAYAN_ATTESTATION_MISMATCH');
  await assertMayanDeployments(source, base, hex(tx.blockNumber), debit.slot);
  const delivery = await verifyMayanBaseSettlement(base, burn, hash, { blockHash: hex(tx.blockHash), blockNumber: hex(tx.blockNumber) });
  // The attestation signs the body, but not the Solana signature. Reuse of the
  // 16-bit ledger seed could reproduce a body. This evidence cannot finalize a run.
  return { kind: 'SOURCE_NONCE_UNRESOLVED' as const, debit, delivery };
}

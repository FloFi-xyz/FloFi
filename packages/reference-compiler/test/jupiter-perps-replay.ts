// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001 test support (never imported by product code): closed, offline replays of real read-only Simulate and
 * Prepare runs against the Perps API and mainnet-beta (`fixtures/jupiter-perps-mainnet-replays.json`, PUBLIC_READ_ONLY).
 *
 * The recorded owners are public wallets nobody here can sign for, and the recorded transactions carry Jupiter's API signature. So lifecycle
 * tests that need an owner signature re-key a transcript (`rekeyed`): the owner, its token accounts, its position and the API signer are
 * replaced, byte for byte and consistently in every request and answer, by disposable in-memory test keys, and the API signature is made again
 * with the test API key. A test that does so replaces the registry's `apiSigner` with `TEST_API_SIGNER.owner` (vi.mock). Re-keyed transcripts
 * are MOCKED: they are not mainnet data and prove nothing about mainnet.
 */
import { readFileSync } from 'node:fs';
import { sha256 } from '@noble/hashes/sha2.js';
import { createJupiterPerpsNode, type JupiterPerpsFields, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { createMockedSolanaWallet } from '../src/jupiter-mock.js';
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import { prepareJupiterPerpsTransaction, simulateJupiterPerps, verifySignedJupiterPerps, type JupiterPerpsPrepared, type JupiterPerpsReview } from '../src/jupiter-perps.js';
import { associatedTokenAddress, base58Decode, base58Encode, findProgramAddress, fromBase64, parseMessageV0, parseTransaction, publicKeyBytes, readU64,
  serializeSignedTransaction, toBase64, u64Bytes } from '../src/solana.js';

export type PerpsCall = { port: 'rpc'; method: string; params: unknown[]; result: unknown } |
  { port: 'http'; request: { method: string; path: string; query?: Record<string, string>; body?: Record<string, unknown> }; answer: { status: number; body: unknown } };
export type PerpsScenario = { id: string; owner: string; fields: JupiterPerpsFields; now: number; now2?: number; refusal?: string; simulate: PerpsCall[]; prepare: PerpsCall[] };
type Fixture = { provenance: string; genesisHash: string; scenarios: PerpsScenario[]; positions: { owner: string; calls: PerpsCall[] }; blobs: Record<string, string> };
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/jupiter-perps-mainnet-replays.json', import.meta.url), 'utf8')) as Fixture;
const expand = (value: unknown): unknown => typeof value === 'string' && value.startsWith('@blob:') ? FIXTURE.blobs[value.slice(6)] ?? (() => { throw new Error('REPLAY_BLOB'); })()
  : Array.isArray(value) ? value.map(expand) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v)])) : value;

export const PERPS_FIXTURE_PROVENANCE = FIXTURE.provenance;
export const perpsScenario = (id: string): PerpsScenario => expand(FIXTURE.scenarios.find(s => s.id === id) ?? (() => { throw new Error(`REPLAY_SCENARIO_${id}`); })()) as PerpsScenario;
export const perpsPositionsTranscript = (): { owner: string; calls: PerpsCall[] } => expand(FIXTURE.positions) as { owner: string; calls: PerpsCall[] };
export const CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
export const perpsWorkflow = (fields: JupiterPerpsFields, revision = 1): SemanticWorkflow =>
  ({ schemaVersion: '1.0.0', workflowId: 'wf-perps', revision, resourceEdges: [], nodes: [createJupiterPerpsNode('node-001', fields)] });

/**
 * A closed replay: each recorded request answers once, matched by its exact content; anything else fails, and nothing can be sent
 * (`sendTransaction` and Jupiter's execute endpoint are refused unless the test supplies its own `execute`).
 */
export function perpsReplay(calls: readonly PerpsCall[], options: { execute?: (body: Record<string, unknown>) => { status: number; body: unknown } } = {}) {
  const used = new Set<number>(), log: string[] = [];
  const take = (match: (call: PerpsCall) => boolean, miss: string) => {
    const at = calls.findIndex((c, i) => !used.has(i) && match(c));
    if (at < 0) throw new Error(miss);
    used.add(at);
    return calls[at]!;
  };
  const rpc = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    if (method === 'sendTransaction' || method === 'requestAirdrop') throw new Error('REPLAY_SEND_DENIED');
    log.push(method);
    const call = take(c => c.port === 'rpc' && c.method === method && JSON.stringify(c.params) === JSON.stringify(params), `REPLAY_MISS_${method}`);
    return JSON.parse(JSON.stringify((call as Extract<PerpsCall, { port: 'rpc' }>).result)) as unknown;
  };
  const http = async (request: { method: string; path: string; query?: Readonly<Record<string, string>>; body?: Readonly<Record<string, unknown>> }) => {
    log.push(`${request.method} ${request.path}`);
    if (request.path === '/transaction/execute') {
      if (!options.execute) throw new Error('REPLAY_EXECUTE_DENIED');
      return options.execute(request.body as Record<string, unknown>);
    }
    const call = take(c => c.port === 'http' && JSON.stringify(c.request) === JSON.stringify(request), `REPLAY_MISS_${request.path}`);
    return JSON.parse(JSON.stringify((call as Extract<PerpsCall, { port: 'http' }>).answer)) as { status: number; body: unknown };
  };
  return { rpc, http, log, unused: () => calls.filter((_, i) => !used.has(i)).map(c => c.port === 'rpc' ? c.method : c.request.path) };
}

const PERPS = 'PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu', TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const POOL = '5BUwFW4nRbftYTDMbgxykoFWqWHPzahFSNAaaaJtVKsq', USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', USDC_CUSTODY = 'G18jKKXQwBbrHeiK3C9MRXhkHsLHf7XgCSisykV46EZa';
const REAL_API_SIGNER = 'perpSnt3NivMdD5DRFc7VmW6x7PuvQJGNyDTL74mEYx', DECREASE = 'a2bfc83e8b3eb011';
const MARKET: Readonly<Record<string, { custody: string; mint: string }>> = {
  SOL: { custody: '7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz', mint: 'So11111111111111111111111111111111111111112' },
  BTC: { custody: '5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm', mint: '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh' },
  ETH: { custody: 'AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn', mint: '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs' } };
const seed = (label: string) => sha256(new TextEncoder().encode(`flofi-jupiter-perps-test:${label}`));
/** The disposable in-memory key that stands for Jupiter's API signer in re-keyed transcripts. */
export const TEST_API_SIGNER = createMockedSolanaWallet(seed('api-signer'));
/** Its address, as a literal for the hoisted `vi.mock` factories that put it in the registry profile. */
export const TEST_API_SIGNER_ADDRESS = 'BixwUT85XuDcFddsvunD6WZi86fHoSSc82Jp9qpf2PH1';
if (TEST_API_SIGNER.owner !== TEST_API_SIGNER_ADDRESS) throw new Error('TEST_API_SIGNER_ADDRESS');
export const perpsTestWallet = (label = 'owner') => createMockedSolanaWallet(seed(label));
const utf8 = (text: string) => new TextEncoder().encode(text);
const positionOf = (owner: string, market: string, side: string) => findProgramAddress([utf8('position'), publicKeyBytes(owner), publicKeyBytes(POOL),
  publicKeyBytes(MARKET[market]!.custody), publicKeyBytes(side === 'long' ? MARKET[market]!.custody : USDC_CUSTODY), Uint8Array.of(side === 'long' ? 1 : 2)], PERPS);
const requestOf = (position: string, counter: bigint) => findProgramAddress([utf8('position_request'), publicKeyBytes(position), Uint8Array.from(u64Bytes(counter)), Uint8Array.of(2)], PERPS);

/** The transcript with the owner (and everything derived from it) and the API signer replaced by test keys, and the API signature made again. */
export function rekeyed(scenario: PerpsScenario, owner: string): PerpsScenario {
  const { market, side } = scenario.fields, mint = MARKET[market]!.mint, collateralMint = side === 'long' ? mint : USDC;
  const ata = (wallet: string, of: string) => associatedTokenAddress(wallet, of, TOKEN, ATA);
  const oldPosition = positionOf(scenario.owner, market, side), newPosition = positionOf(owner, market, side);
  const pairs: [string, string][] = [[scenario.owner, owner], [ata(scenario.owner, USDC), ata(owner, USDC)], [ata(scenario.owner, mint), ata(owner, mint)],
    [REAL_API_SIGNER, TEST_API_SIGNER.owner],
    // Every position account the owner can have (the positions list names all of them).
    ...Object.keys(MARKET).flatMap(m => ['long', 'short'].map((sd): [string, string] => [positionOf(scenario.owner, m, sd), positionOf(owner, m, sd)]))];
  // A close pays out through a one-time request account derived from the position and a counter the API chose.
  for (const call of [...scenario.simulate, ...scenario.prepare]) {
    const tx = call.port === 'http' ? (call.answer.body as { serializedTxBase64?: unknown } | null)?.serializedTxBase64 : undefined;
    if (typeof tx !== 'string') continue;
    for (const ix of parseMessageV0(parseTransaction(fromBase64(tx, 2048)).message).instructions) {
      if (ix.data.length !== 50 || Buffer.from(ix.data.subarray(0, 8)).toString('hex') !== DECREASE) continue;
      const counter = readU64(ix.data, 42), from = requestOf(oldPosition, counter), to = requestOf(newPosition, counter);
      pairs.push([from, to], [ata(from, collateralMint), ata(to, collateralMint)]);
    }
  }
  const text = new Map(pairs), bytes = pairs.map(([from, to]) => [Buffer.from(base58Decode(from)), Buffer.from(base58Decode(to))] as const);
  const swapBytes = (data: Buffer) => {
    for (const [from, to] of bytes) for (let at = data.indexOf(from); at >= 0; at = data.indexOf(from, at + 32)) to.copy(data, at);
    return data;
  };
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (text.has(value)) return text.get(value);
      if (value.length >= 44 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)) return swapBytes(Buffer.from(value, 'base64')).toString('base64');
      return value;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    return value;
  };
  const resign = (call: PerpsCall): PerpsCall => {
    const body = call.port === 'http' ? call.answer.body as { serializedTxBase64?: unknown } | null : null;
    if (!body || typeof body.serializedTxBase64 !== 'string') return call;
    const { message } = parseTransaction(fromBase64(body.serializedTxBase64, 2048));
    body.serializedTxBase64 = toBase64(serializeSignedTransaction([null, null, TEST_API_SIGNER.signMessage(message)], message));
    return call;
  };
  const out = walk(scenario) as PerpsScenario;
  return { ...out, simulate: out.simulate.map(resign), prepare: out.prepare.map(resign) };
}
/**
 * A re-keyed transcript taken through Simulate, Prepare and the test owner's signature (MOCKED keys; needs the registry's API signer mocked).
 * `positionAccount` is the position account as the recorded simulation left it (the RPC account shape), for chain doubles.
 */
export async function perpsSignedFlow(id: string, wallet = perpsTestWallet()) {
  const scenario = rekeyed(perpsScenario(id), wallet.owner), first = perpsReplay(scenario.simulate), second = perpsReplay(scenario.prepare);
  const review = await simulateJupiterPerps({ workflow: perpsWorkflow(scenario.fields), owner: wallet.owner, rpc: first.rpc, http: first.http, now: scenario.now });
  const prepared = await prepareJupiterPerpsTransaction({ review, rpc: second.rpc, http: second.http, now: scenario.now2! });
  const signed = verifySignedJupiterPerps(prepared, wallet.owner, wallet.sign(prepared.transaction));
  const simulation = scenario.prepare.find(c => c.port === 'rpc' && c.method === 'simulateTransaction') as Extract<PerpsCall, { port: 'rpc' }>;
  const addresses = (simulation.params[1] as { accounts: { addresses: string[] } }).accounts.addresses;
  const positionAccount = (simulation.result as { value: { accounts: unknown[] } }).value.accounts[addresses.indexOf(review.position)] ?? null;
  return { scenario, wallet, review, prepared, signed, positionAccount, signedAt: scenario.now2! + 5_000 };
}

// ---------------------------------------------------------------------------------------------------------------- chain double
export const PERPS_TEST_SLOT = 480_000_000;
const SLOT = PERPS_TEST_SLOT;
/** What the chain double needs of a signed flow (`perpsSignedFlow`, or the same facts taken from a coordinator's durable run). */
export type PerpsChainFlow = { readonly review: JupiterPerpsReview; readonly prepared: JupiterPerpsPrepared; readonly signed: { readonly signature: string; readonly transaction: string };
  readonly wallet: { readonly owner: string }; readonly positionAccount: unknown; readonly signedAt: number };
export type PerpsChainOptions = { genesis?: string; status?: null | 'confirmed' | 'finalized'; transaction?: boolean; err?: unknown; usdc?: [bigint, bigint]; lamports?: [bigint, bigint];
  blockHeight?: number; /** The node keeps no block from before the tip. */ pruned?: boolean; position?: unknown; positionSlot?: number; message?: string; loaded?: (list: string[]) => string[]; fee?: number; other?: [bigint, bigint] };
/**
 * An in-process chain double for one landed (or absent) transaction of a signed flow: what a finalized node would answer the reconciler.
 * MOCKED by construction (it invents the landed balances from the reviewed terms); never evidence of a public transaction.
 */
export function perpsChainDouble(flow: PerpsChainFlow, c: PerpsChainOptions = {}) {
  const calls: string[] = [], blockTime = Math.floor(flow.signedAt / 1000) + 2, status = c.status === undefined ? 'finalized' : c.status;
  const message = parseMessageV0(fromBase64(flow.prepared.message, 2048)), tables = flow.prepared.lookupTables;
  const pick = (kind: 'writable' | 'readonly') => message.lookups.flatMap(l => l[kind].map(i => tables[l.table]![i]!));
  const keys = [...message.staticKeys, ...pick('writable'), ...pick('readonly')];
  const usdcAccount = associatedTokenAddress(flow.wallet.owner, P.collateral.mint, P.programs.token, P.programs.associatedToken);
  const input = flow.review.open ? BigInt(flow.review.open.input.amount) : 0n, received = flow.review.close ? BigInt(flow.review.close.estimatedReceive) : 0n;
  const usdc = c.usdc ?? (flow.review.open ? [100_000_000n, 100_000_000n - input] : [5_000_000n, 5_000_000n + received]);
  const lamports = c.lamports ?? [1_000_000_000n, 1_000_000_000n - BigInt(flow.prepared.feeLamports)];
  const balance = (index: number, mint: string, amount: bigint) => ({ accountIndex: index, mint, owner: flow.wallet.owner, programId: P.programs.token,
    uiTokenAmount: { amount: amount.toString(), decimals: 6, uiAmount: null, uiAmountString: '' } });
  const otherIndex = keys.findIndex(k => k !== usdcAccount && k !== flow.wallet.owner && !Object.values(P.programs).includes(k as never));
  const tokens = (which: 0 | 1) => [balance(keys.indexOf(usdcAccount), P.collateral.mint, usdc[which]),
    ...c.other ? [balance(otherIndex, flow.review.open?.collateral.mint ?? '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', c.other[which])] : []];
  const signed = parseTransaction(fromBase64(flow.signed.transaction, 2048));
  const landed = toBase64(serializeSignedTransaction([signed.signatures[0]!, new Uint8Array(64).fill(7), signed.signatures[2]!], c.message ? fromBase64(c.message, 2048) : signed.message));
  const transaction = { slot: SLOT, blockTime: blockTime, version: 0, transaction: [landed, 'base64'],
    meta: { err: c.err ?? null, fee: c.fee ?? Number(flow.prepared.feeLamports), preBalances: keys.map((_, i) => i === 0 ? Number(lamports[0]) : 1), postBalances: keys.map((_, i) => i === 0 ? Number(lamports[1]) : 1),
      preTokenBalances: tokens(0), postTokenBalances: tokens(1), innerInstructions: [{ index: 0, instructions: [{ programIdIndex: keys.indexOf(P.programs.perps), accounts: [], data: '' }] }],
      loadedAddresses: { writable: (c.loaded ?? (x => x))(pick('writable')), readonly: pick('readonly') } } };
  const rpc = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    calls.push(method);
    if (method === 'getGenesisHash') return c.genesis ?? P.genesisHash;
    if (method === 'getSlot') return SLOT + 40;
    if (method === 'getSignatureStatuses') return { context: { slot: SLOT + 45 }, value: [status === null ? null : { slot: SLOT, confirmations: null, err: c.err ?? null, confirmationStatus: status }] };
    if (method === 'getTransaction') return status === 'finalized' || c.transaction ? transaction : null;
    // The finalized tip has the scenario's height; the slot the preparation read the chain at is older, inside the blockhash's validity.
    if (method === 'getBlock' && c.pruned && (params[0] as number) < SLOT) throw new Error('SOLANA_RPC_ERROR');
    if (method === 'getBlock') return { blockHeight: (params[0] as number) <= flow.prepared.simulationResult.slot ? flow.prepared.absentAfterBlockHeight - 140
      : c.blockHeight ?? flow.prepared.absentAfterBlockHeight, blockTime: blockTime };
    if (method === 'getMultipleAccounts') {
      const config = params[1] as { commitment?: unknown; minContextSlot?: unknown };
      if (JSON.stringify(params[0]) !== JSON.stringify([flow.review.position]) || config?.commitment !== 'finalized' || config.minContextSlot !== SLOT) throw new Error('CHAIN_DOUBLE_POSITION_READ_UNEXPECTED');
      return { context: { slot: c.positionSlot ?? SLOT + 41 }, value: [c.position === undefined ? flow.positionAccount : c.position] };
    }
    throw new Error(`UNEXPECTED_${method}`);
  };
  return { rpc, calls };
}
export { base58Encode };

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): why FloFi Wallet did not return a Solana signature reaches the person as that wallet's own sentence, from the
 * Jupiter swap, the Solana transfer and a bridge from Solana, while the run still records its flow's closed wallet code. The stores and FloFi Wallet's
 * Wallet Standard wallet are the real ones; the server's answers and Privy's are scripted. No key, no network, nothing is signed or sent.
 */
import type { ComponentType, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_TRANSFER, SOLANA_DEVNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { FLOFI_WALLET_MESSAGES } from '../wallet/flofi-signing';
import { deferred, HookHarness } from '../test-utils/hook-harness';
import { solanaWire } from '../test-utils/solana-wire';
import { parseTransaction, serializeSignedTransaction, verifyEd25519 } from '@defi-workflow-engine/reference-compiler';
import { createUniversalBridgeFromInput } from '../domain/universal-bridge-authoring';
import { simulationError } from '../domain/simulation-presentation';

const OWNER = '2CERLkG39Jq8zc8FaVkmHjkpsptwQVFMwzvWQgdtmCzb', RUN = 'a'.repeat(32), CHAIN = 'solana:mainnet';
const f = vi.hoisted(() => ({ workflow: {} as Record<string, unknown>, record: null as null | Record<string, unknown>, failures: [] as { code: string }[], submits: 0, begun: 0, /** KAN-164: the one-use key each bridge simulation was given. */ keys: [] as unknown[], /** What was submitted, and the two-signer deposit made for the key it was given. */ sent: null as string | null, mayan: null as null | ((key: string) => Record<string, unknown>), /** The server is the version before the key. */ older: false, /** A simulation kept on its way. */ slow: null as Promise<void> | null, lost: null as null | 'recorded' | 'unknown' | 'unreachable' | 'never' }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../components/wallet-selector', () => ({ useWalletSelector: () => ({ open: false, choose: async () => null }) }));
vi.mock('./capability-snapshot', () => ({ deploymentCapability: async (key: string) => key === 'universalAvailability' ? 'mainnet' : { ok: true, value: { executionEnabled: true, ...f.older ? {} : { signsAfterWallet: true } } } }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: null, chainId: null, session: async () => null, connect: async () => null }), injected: () => null }));
vi.mock('./destination-wallets', () => ({ resolvedAddress: () => null, useDestinationWallets: () => ({ inventory: { session: [], account: [], saved: [] }, evm: { kind: 'NONE' }, solana: { kind: 'NONE' } }) }));
vi.mock('./settlement-sync', () => ({ useVisiblePoll: () => undefined, useSettlementSync: () => undefined, useRunRecordSync: () => undefined }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.workflow }, runtimeWorkflow: f.workflow }) }));
/** One run of any of the three flows, moved on by the store's own calls exactly as its service would. */
const { actions } = vi.hoisted(() => ({ actions: (names: readonly string[]) => Object.fromEntries(names.map(name => [name, async (...args: unknown[]): Promise<unknown> => {
  const answer = (value: unknown) => ({ ok: true, value });
  if (/Info$/.test(name)) return answer({ executionEnabled: true });
  if (/Runs$/.test(name)) return answer([]);
  if (/(?:Simulate|Refresh)$/.test(name) && name.startsWith('universal')) f.keys.push(args[3]);
  if (name === 'universalSimulate' && f.mayan) f.record = f.mayan(args[3] as string);
  if (name === 'universalSubmit') f.sent = args[1] as string;
  if (/Refresh$/.test(name) && f.record) { f.record = { ...f.record, authorization: null, phase: 'PREPARED' }; return answer(f.record); }
  if (/Observe$/.test(name) && f.lost === 'never') { const attempt = { ...(f.record as { attempt: object }).attempt, state: 'CANCELLED' }; f.record = { ...f.record, notSubmitted: true, attempt, attempts: [attempt] }; return answer(f.record); }
  if (/Submit$/.test(name) && f.lost === 'never') { f.submits++; const attempt = { ...(f.record as { attempt: object }).attempt, state: 'PREPARED' }; f.record = { ...f.record, attempt, attempts: [attempt] }; return { ok: false, code: 'CLOUD_API_UNAVAILABLE' }; }
  if (/Observe$/.test(name) && (f.lost === 'recorded' || f.lost === 'unreachable')) { const attempt = { ...(f.record as { attempt: object }).attempt, state: 'CONFIRMED' }; f.record = { ...f.record, attempt, attempts: [attempt] }; return answer(f.record); }
  if (/Simulate$/.test(name) && f.slow) { const prepared = f.record; await f.slow; return answer(prepared); }
  if (/Simulate$|Status$|Observe$|Invalidate$/.test(name)) return answer(f.record);
  if (/Review$/.test(name)) { f.record = { ...f.record, authorization: 'c', phase: 'AUTHORIZED' }; return answer(f.record); }
  if (/Begin$/.test(name)) { f.begun++; const attempt = { attemptId: 'at1', state: 'SUBMITTING', ecosystem: 'SOLANA' };
    f.record = { ...f.record, attempt, attempts: [attempt] }; return answer({ record: f.record, attempt, ecosystem: 'SOLANA', walletChain: 'solana:mainnet', unsignedTransaction: (f.record as { unsigned?: string }).unsigned }); }
  if (/WalletFailure$/.test(name)) { f.failures.push(args.at(-1) as { code: string }); f.record = { ...f.record, authorization: null }; return answer(f.record); }
  if (/Submit$/.test(name) && f.lost) { f.submits++; const attempt = { attemptId: 'at1', state: f.lost === 'unknown' ? 'SUBMITTING' : 'PENDING', ecosystem: 'SOLANA', signature: f.lost === 'unknown' ? null : '5'.repeat(88), transactionHash: f.lost === 'unknown' ? null : '5'.repeat(88) };
    f.record = { ...f.record, attempt, attempts: [attempt] }; if (f.lost === 'unreachable') return { ok: false, code: 'CLOUD_API_UNAVAILABLE' }; throw new Error('the answer never arrived'); }
  if (/Submit$/.test(name)) { f.submits++; return { ok: false, code: 'NOT_EXPECTED' }; }
  return { ok: false, code: 'UNUSED' };
}])) }));
const names = (prefix: string) => ['Info', 'Simulate', 'Review', 'Invalidate', 'Begin', 'WalletFailure', 'Submit', 'Observe', 'Status', 'Refresh', 'Report', 'Handoff', 'Runs', 'Discover'].map(name => prefix + name);
vi.mock('../app/jupiter-action', () => actions(names('jupiter')));
vi.mock('../app/solana-devnet-action', () => actions(names('solanaDevnet')));
vi.mock('../app/solana-transfer-action', () => actions(names('solanaTransfer')));
vi.mock('../app/universal-router-action', () => ({ ...actions(names('universal')), prepareEvmBridge: async () => ({ ok: false, code: 'UNUSED' }) }));
vi.mock('../app/transfer-message-action', () => ({ attachTransferMessage: async () => ({ ok: true, value: null }), confirmTransferMessage: async () => ({ ok: true, value: null }) }));
vi.mock('../app/wallet-session-action', () => ({ walletSessionStatus: async () => null, solanaSessionStatus: async () => ({ account: OWNER, expiresAt: '2999-01-01T00:00:00.000Z' }) }));

const [jupiter, transfer, universal, solana, floFi, channel] = await Promise.all([import('./jupiter-store'), import('./solana-transfer-store'), import('./universal-router-store'), import('../wallet/solana-wallet'),
  import('../wallet/flofi-solana-wallet'), import('../wallet/flofi-wallet-channel')]);
type Store = { record: unknown; error: string | null; busy: boolean; simulate(): Promise<void>; review(): Promise<void>; execute(): Promise<void> };
type Case = { readonly name: string; readonly id: string; readonly prefix: string; readonly flow: string; readonly Provider: ComponentType<{ children: ReactNode }>; readonly use: () => unknown };
const CASES: readonly Case[] = [
  { name: 'Jupiter swap', id: `jupiter-${RUN}`, prefix: 'JUPITER', flow: 'jupiter-swap', Provider: ({ children }) => children, use: jupiter.useJupiter },
  { name: 'Solana transfer', id: `soltx-${RUN}`, prefix: 'SOLANA_TRANSFER', flow: 'solana-transfer', Provider: transfer.SolanaTransferProvider, use: transfer.useSolanaTransfer },
  { name: 'bridge from Solana', id: `xuni-${RUN}`, prefix: 'UNIVERSAL', flow: 'universal-solana-bridge', Provider: universal.UniversalRouterProvider as never, use: universal.useUniversalRouter },
];
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
let host: HookHarness, store: Store, shared: ReturnType<typeof jupiter.useJupiter>, asked: unknown[], refusal: Error | null, prompt: Promise<void> | null, unregister = () => {};
/** Connects FloFi Wallet, prepares and accepts the Review, then asks for the one signature, which the scripted wallet refuses. */
async function execute(c: Case) {
  function Probe() { shared = jupiter.useJupiter(); store = c.use() as Store; return null; }
  const read = () => host.render(() => renderToStaticMarkup(<jupiter.JupiterProvider><c.Provider><Probe/></c.Provider></jupiter.JupiterProvider>));
  const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } };
  read(); await settle();
  await shared.connectWithResult('FloFi Wallet', CHAIN, false); await settle();
  for (const step of ['simulate', 'review', 'execute'] as const) {
    if (step !== 'simulate') expect(store.error, step).toBeNull();
    if (step === 'execute' && prompt) { const signing = store.execute(); await settle(); return { signing, settle }; }
    await store[step](); await settle();
  }
  return null;
}
beforeEach(() => {
  host = new HookHarness(); f.failures = []; f.submits = 0; f.begun = 0; f.keys = []; f.older = false; f.mayan = null; f.sent = null; f.lost = null; f.slow = null; asked = []; prompt = null;
  f.workflow = { schemaVersion: '1.0.0', workflowId: 'workflow-refusal', revision: 1, resourceEdges: [],
    nodes: [createUniversalBridgeFromInput('bridge', { source: 'solana', destination: 'base', inputAsset: 'USDC', outputAsset: 'USDC', amount: '5', recipient: '0x' + '2'.repeat(40), slippage: '100', routing: 'BEST' })] };
  const values = new Map<string, string>(), localStorage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) };
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage, setTimeout, clearTimeout, setInterval, clearInterval }));
  const wallet = floFi.createFloFiSolanaWallet(OWNER, 'FloFi Wallet', { connected: channel.markFloFiAccount, request: async request => { asked.push(request); if (prompt) await prompt; if (refusal) throw refusal; const signed = Buffer.from((request as { transaction: string }).transaction, 'base64'); signed[1] = 1; return { signedTransaction: signed.toString('base64') }; } });
  unregister = solana.registerSolanaWallet(wallet);
});
afterEach(() => { unregister(); host.unmount(); vi.unstubAllGlobals(); });
const run = (c: Case, chain = SOLANA_MAINNET_TRANSFER.chain) => { f.record = { id: c.id, format: 'flofi.universal-bridge-run.v1', owner: OWNER, workflow: f.workflow, authorization: null, phase: 'PREPARED', verdict: 'PENDING', error: null, attempts: [], attempt: null,
  observations: [], unsigned: base64(solanaWire([OWNER]).wire), journal: { entries: [] },
  review: { workflow: f.workflow, owner: OWNER, cluster: 'mainnet-beta', chain, commitment: 'c', recipient: '0x' + '2'.repeat(40), expiresAt: '2999-01-01T00:00:00.000Z', source: { ecosystem: 'SOLANA' }, intent: { sourceChain: SOLANA_MAINNET_TRANSFER.chain } } }; };

it('blocks a transfer reviewed for another chain before begin or signature', async () => {
  const transferCase = CASES.find(c => c.flow === 'solana-transfer')!;
  run(transferCase, SOLANA_DEVNET_TRANSFER.chain);
  await execute(transferCase);
  expect(store.error).toBe('SOLANA_TRANSFER_WALLET_CHANGED');
  expect(f.begun).toBe(0);
  expect(asked).toEqual([]);
  expect(f.submits).toBe(0);
});

it('KAN-164: a bridge whose one-use key this page does not hold is reviewed again with a new one; the wallet is asked nothing', async () => {
  const c = CASES.find(item => item.prefix === 'UNIVERSAL')!; run(c);
  f.record = { ...f.record, review: { ...(f.record as { review: object }).review, source: { ecosystem: 'SOLANA', message: '', mayan: { signsAfterWallet: true, messageAccount: OWNER } },
    route: { provider: 'mayan', sourceChain: CHAIN, destinationChain: 'eip155:8453', fees: [], order: { orderData: {} }, inputToken: { decimals: 6, symbol: 'USDC' }, outputToken: { decimals: 6, symbol: 'USDC' }, inputAmount: '5', expectedOutput: '5', minimumOutput: '5' },
    feePolicy: { networkFeeUpperBound: '1', networkFeeDecimals: 9, networkFeeSymbol: 'SOL' } } };
  await execute(c);
  // No error: the fresh Review is valid, and `requoted` says why there is one.
  expect(store.error).toBeNull(); expect((store as unknown as { requoted: unknown }).requoted).toMatchObject({ runId: c.id, code: 'UNIVERSAL_REVIEW_EXPIRED' }); expect(store.record).toMatchObject({ id: c.id, authorization: null });
  expect(f.keys).toEqual([expect.stringMatching(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/), expect.stringMatching(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)]); expect(new Set(f.keys).size).toBe(2);
  expect([asked.length, f.begun, f.submits]).toEqual([0, 0, 0]);
});
it('KAN-164: the wallet is asked with two empty slots, and the key of this page signs after it, once', async () => {
  const c = CASES.find(item => item.prefix === 'UNIVERSAL')!; refusal = null; run(c); const base = f.record!; let message: Uint8Array = new Uint8Array(), account = '';
  f.mayan = key => { ({ message } = solanaWire([OWNER, key])); account = key;
    return { ...base, unsigned: base64(serializeSignedTransaction([null, null], message)), review: { ...(base as { review: object }).review, source: { ecosystem: 'SOLANA', message: base64(message), mayan: { signsAfterWallet: true, messageAccount: key } } } }; };
  await execute(c);
  expect(asked).toEqual([expect.objectContaining({ transaction: base64(serializeSignedTransaction([null, null], message)) })]);
  const sent = parseTransaction(new Uint8Array(Buffer.from(f.sent!, 'base64')));
  expect(sent.signatures[0]![0]).toBe(1); expect(verifyEd25519(sent.signatures[1]!, message, account)).toBe(true); expect(f.submits).toBe(1);
  // The key is spent: the same Review asks the wallet for nothing more.
  await store.execute(); expect(asked).toHaveLength(1);
});
it('KAN-164: a server that does not say it takes the key is never sent one', async () => {
  const c = CASES.find(item => item.prefix === 'UNIVERSAL')!; f.older = true; refusal = new Error('FLOFI_WALLET_REJECTED'); run(c); await execute(c);
  expect(f.keys).toEqual([undefined]); expect(asked).toHaveLength(1);
});

describe.each(CASES)('P10 $name with FloFi Wallet', c => {
  it.each([
    ['its Privy session ended', 'FLOFI_WALLET_SIGN_IN_REQUIRED', 'WALLET_SIGN_FAILED'], ['no Review matches', 'FLOFI_WALLET_NO_MATCHING_REVIEW', 'WALLET_SIGN_FAILED'],
    ['the person cancelled in Privy', 'FLOFI_WALLET_REJECTED', 'WALLET_REJECTED'], ['the signature never arrived', 'FLOFI_WALLET_SIGNATURE_UNKNOWN', 'WALLET_SIGN_FAILED'],
  ] as const)('%s: said in that wallet’s words, on the card and in the chat; nothing is submitted', async (_name, code, recorded) => {
    refusal = new Error(code); run(c); await execute(c);
    expect(asked).toEqual([expect.objectContaining({ op: 'solana_sign_transaction', address: OWNER, signing: { flow: c.flow, runId: c.id } })]);
    expect(store.error).toBe(code); expect(simulationError(store.error!)).toBe(FLOFI_WALLET_MESSAGES[code]);
    expect(f.failures).toEqual([expect.objectContaining({ code: `${c.prefix}_${recorded}` })]);
    expect(f.begun).toBe(1); expect(f.submits).toBe(0);
  });
  // P02: the answer to the submission was lost. What the record says decides; the same transaction is never signed or sent a second time.
  it.each(['recorded', 'unreachable', 'unknown'] as const)('a submission whose answer was lost (%s) is read from its record, never signed or sent again', async lost => {
    refusal = null; f.lost = lost; run(c); await execute(c);
    expect(f.submits).toBe(1); expect(asked).toHaveLength(1); expect(f.begun).toBe(1); expect(f.failures).toEqual([]);
    expect(store.error).toBe(lost !== 'unknown' ? null : `${c.prefix}_SUBMISSION_UNKNOWN_OBSERVE_EXISTING`);
    expect(store.record).toMatchObject({ id: c.id, attempts: [{ state: lost !== 'unknown' ? expect.stringMatching(/^(PENDING|CONFIRMED)$/) : 'SUBMITTING' }] });
  });
  it('a submission that never reached FloFi is closed by its own record, so it can neither be sent later nor stay "preparing"', async () => {
    refusal = null; f.lost = 'never'; run(c); await execute(c);
    expect(f.submits).toBe(1); expect(asked).toHaveLength(1); expect(store.record).toMatchObject({ id: c.id, attempts: [{ state: 'CANCELLED' }] });
    expect(store.error).toBe(`${c.prefix}_WALLET_NOT_SUBMITTED`); expect(simulationError(store.error!)).toContain('nothing was sent');
  });
  it('any other failure keeps this flow’s own words', async () => {
    refusal = new Error('boom'); run(c); await execute(c);
    expect(store.error).toMatch(new RegExp(`^(?:${c.prefix}_WALLET_SIGN_FAILED|FLOFI_WALLET_SIGNATURE_UNKNOWN)$`)); expect(f.submits).toBe(0);
  });
});

// BUILD-FLOFI-EXECUTION-CONSISTENCY-001: these two release the page while the wallet is open; the bridge from Solana keeps it until the wallet answers.
describe.each(CASES.filter(c => c.prefix !== 'UNIVERSAL'))('$name, answered after another one was accepted', c => {
  it.each([['declined', new Error('FLOFI_WALLET_REJECTED'), 2], ['signed', null, 2], ['signed, with the same plan simulated again,', null, 1]] as const)('%s late: nothing is submitted, and the accepted operation keeps its Review and no error', async (_name, late, revision) => {
    const open = deferred<void>(); refusal = late; prompt = open.promise; run(c);
    const { signing, settle } = (await execute(c))!; expect(asked).toHaveLength(1);
    // Another operation, simulated and accepted while the first one waits in the wallet.
    f.workflow = { ...f.workflow, revision }; run(c); f.record = { ...f.record, id: c.id.replace(RUN, 'b'.repeat(32)) }; await settle();
    await store.simulate(); await settle(); await store.review(); await settle();
    const second = store.record; expect(second).toMatchObject({ id: c.id.replace(RUN, 'b'.repeat(32)), authorization: 'c' });
    open.resolve(); await signing; await settle();
    expect(store.record).toBe(second); expect(store.error).toBeNull();
    expect(f.failures).toEqual([expect.objectContaining({ code: `${c.prefix}_${late ? 'WALLET_REJECTED' : 'SEMANTIC_REVISION_CHANGED'}` })]);
    expect([asked.length, f.begun, f.submits]).toEqual([1, 1, 0]);
  });
  it('signed while a newer simulation of the same plan is on its way: nothing is submitted, and the newer one is shown', async () => {
    const open = deferred<void>(), prepared = deferred<void>(), id = c.id.replace(RUN, 'b'.repeat(32)); refusal = null; prompt = open.promise; run(c);
    const { signing, settle } = (await execute(c))!, first = f.record;
    f.slow = prepared.promise; run(c); f.record = { ...f.record, id }; const newer = store.simulate(); await settle(); f.record = first;
    open.resolve(); await signing; await settle(); prepared.resolve(); await newer; await settle();
    expect(f.submits).toBe(0); expect(f.failures).toEqual([expect.objectContaining({ code: `${c.prefix}_SEMANTIC_REVISION_CHANGED` })]);
    expect(store.record).toMatchObject({ id, authorization: null }); expect(store.error).toBeNull();
  });
});

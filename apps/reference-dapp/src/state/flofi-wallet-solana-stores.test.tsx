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
import { HookHarness } from '../test-utils/hook-harness';
import { solanaWire } from '../test-utils/solana-wire';
import { createUniversalBridgeFromInput } from '../domain/universal-bridge-authoring';
import { simulationError } from '../domain/simulation-presentation';

const OWNER = '2CERLkG39Jq8zc8FaVkmHjkpsptwQVFMwzvWQgdtmCzb', RUN = 'a'.repeat(32), CHAIN = 'solana:mainnet';
const f = vi.hoisted(() => ({ workflow: {} as Record<string, unknown>, record: null as null | Record<string, unknown>, failures: [] as { code: string }[], submits: 0, begun: 0 }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), ...(await import('../test-utils/hook-harness')).hookMocks }));
vi.mock('../components/wallet-selector', () => ({ useWalletSelector: () => ({ open: false, choose: async () => null }) }));
vi.mock('./capability-snapshot', () => ({ deploymentCapability: async (key: string) => key === 'universalAvailability' ? 'mainnet' : { ok: true, value: { executionEnabled: true } } }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => ({ account: null, chainId: null, session: async () => null, connect: async () => null }), injected: () => null }));
vi.mock('./destination-wallets', () => ({ resolvedAddress: () => null, useDestinationWallets: () => ({ inventory: { session: [], account: [], saved: [] }, evm: { kind: 'NONE' }, solana: { kind: 'NONE' } }) }));
vi.mock('./settlement-sync', () => ({ useSettlementSync: () => undefined, useRunRecordSync: () => undefined }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => ({ state: { workflow: f.workflow }, runtimeWorkflow: f.workflow }) }));
/** One run of any of the three flows, moved on by the store's own calls exactly as its service would. */
const { actions } = vi.hoisted(() => ({ actions: (names: readonly string[]) => Object.fromEntries(names.map(name => [name, async (...args: unknown[]): Promise<unknown> => {
  const answer = (value: unknown) => ({ ok: true, value });
  if (/Info$/.test(name)) return answer({ executionEnabled: true });
  if (/Runs$/.test(name)) return answer([]);
  if (/Simulate$|Status$|Observe$|Invalidate$/.test(name)) return answer(f.record);
  if (/Review$/.test(name)) { f.record = { ...f.record, authorization: 'c', phase: 'AUTHORIZED' }; return answer(f.record); }
  if (/Begin$/.test(name)) { f.begun++; const attempt = { attemptId: 'at1', state: 'SUBMITTING', ecosystem: 'SOLANA' };
    f.record = { ...f.record, attempt, attempts: [attempt] }; return answer({ record: f.record, attempt, ecosystem: 'SOLANA', walletChain: 'solana:mainnet', unsignedTransaction: (f.record as { unsigned?: string }).unsigned }); }
  if (/WalletFailure$/.test(name)) { f.failures.push(args.at(-1) as { code: string }); f.record = { ...f.record, authorization: null }; return answer(f.record); }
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
let host: HookHarness, store: Store, shared: ReturnType<typeof jupiter.useJupiter>, asked: unknown[], refusal: Error, unregister = () => {};
/** Connects FloFi Wallet, prepares and accepts the Review, then asks for the one signature, which the scripted wallet refuses. */
async function execute(c: Case) {
  function Probe() { shared = jupiter.useJupiter(); store = c.use() as Store; return null; }
  const read = () => host.render(() => renderToStaticMarkup(<jupiter.JupiterProvider><c.Provider><Probe/></c.Provider></jupiter.JupiterProvider>));
  const settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(resolve => setTimeout(resolve, 0)); read(); } };
  read(); await settle();
  await shared.connectWithResult('FloFi Wallet', CHAIN, false); await settle();
  for (const step of ['simulate', 'review', 'execute'] as const) {
    if (step !== 'simulate') expect(store.error, step).toBeNull();
    await store[step](); await settle();
  }
}
beforeEach(() => {
  host = new HookHarness(); f.failures = []; f.submits = 0; f.begun = 0; asked = [];
  f.workflow = { schemaVersion: '1.0.0', workflowId: 'workflow-refusal', revision: 1, resourceEdges: [],
    nodes: [createUniversalBridgeFromInput('bridge', { source: 'solana', destination: 'base', inputAsset: 'USDC', outputAsset: 'USDC', amount: '5', recipient: '0x' + '2'.repeat(40), slippage: '100', routing: 'BEST' })] };
  const values = new Map<string, string>(), localStorage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) };
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage, setTimeout, clearTimeout, setInterval, clearInterval }));
  const wallet = floFi.createFloFiSolanaWallet(OWNER, 'FloFi Wallet', { connected: channel.markFloFiAccount, request: async request => { asked.push(request); throw refusal; } });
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
  it('any other failure keeps this flow’s own words', async () => {
    refusal = new Error('boom'); run(c); await execute(c);
    expect(store.error).toMatch(new RegExp(`^(?:${c.prefix}_WALLET_SIGN_FAILED|FLOFI_WALLET_SIGNATURE_UNKNOWN)$`)); expect(f.submits).toBe(0);
  });
});

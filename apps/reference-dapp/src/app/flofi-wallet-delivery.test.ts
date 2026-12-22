// SPDX-License-Identifier: AGPL-3.0-only
/**
 * P05: on a hosted deployment, FloFi Wallet's signature and its broadcast both pass the step-delivery check of every flow P05 added, looked up under
 * the BACKEND flow name of the run and its owner. With no matching durable row nothing is claimed, signed or broadcast. The real server actions run;
 * the account host, the resolver (its matchers: `server/managed-signing-flows.test.ts`), the database and the network flow are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockedSolanaWallet, erc7710 } from '@defi-workflow-engine/reference-compiler';
import { memorySignerProvider } from '@defi-workflow-engine/reference-executor';
import { ROUTER_NETWORK_OPTIONS, routerNetworksOf } from '../domain/router-authoring';
import { solanaWire } from '../test-utils/solana-wire';
import { backendFlowOf, classifySigningFailure, isWorkflowGroupFlow, requiresDeliveryRow, SIGNING_FLOWS, type SigningFlow } from '../wallet/flofi-signing';

const f = vi.hoisted(() => ({ kind: 'embedded', rows: [] as { tenant: string; run: string; flow: string; owner: string }[], queries: [] as unknown[][], deliveries: [] as Record<string, unknown>[],
  delivery: null as string | null, wallets: [] as unknown[], claims: new Set<string>(), broadcasts: [] as unknown[][], order: [] as string[], owner: '',
  ready: { ok: true, value: true } as unknown, asked: [] as unknown[][], sent: { kind: 'HASH' } as unknown, swapRun: 'earlier' as unknown, report: vi.fn(),
  status: { universal: vi.fn(), router: vi.fn(), supply: vi.fn(), open: vi.fn(), position: vi.fn(), lending: vi.fn(), orca: vi.fn(), perps: vi.fn() } }));
vi.mock('../server/conversation-scope', () => ({ currentConversationScope: async () => 's'.repeat(32) }));
vi.mock('../server/session-principal', () => ({ requestOrigin: vi.fn(), currentSolanaSession: vi.fn(), currentWalletSession: vi.fn() }));
vi.mock('../accounts/account-host', () => ({ currentAccountSession: async () => ({ accountId: 'account', sessionId: 'session' }),
  accountHost: async () => ({ privy: {}, store: { wallets: async () => f.wallets, consumeProof: async (digest: string) => { f.order.push('claim'); return !f.claims.has(digest) && Boolean(f.claims.add(digest)); } } }) }));
vi.mock('../server/flow-runtime', async original => ({ ...await original<typeof import('../server/flow-runtime')>(), flowRuntimeKind: () => f.kind,
  cloudFlow: async (flow: string, method: string, args: unknown[]) => { if (method === 'broadcastReady') { f.asked.push([flow, args]); return f.ready; } f.order.push('broadcast'); f.broadcasts.push([flow, method, args]); return { ok: true, value: f.sent }; } }));
vi.mock('../server/platform-state-host', () => ({ platformStateHost: async () => ({ tenantId: 'tenant', db: { query: async (_sql: string, values: [string, string, string, string]) => {
  f.queries.push(values);
  const [tenant, run, flow, owner] = values;
  return { rows: f.rows.filter(row => row.tenant === tenant && row.run === run && row.flow === flow && row.owner === owner).map(() => ({ workflow_id: 'wf', created_at: new Date(0) })) };
} } }) }));
vi.mock('../workflow-runs/external-step', async original => ({ ...await original<typeof import('../workflow-runs/external-step')>(),
  loadedOwnerStepDeliveryRefusal: async (_db: unknown, input: Record<string, unknown>) => { f.order.push('delivery'); f.deliveries.push({ ...input, load: await (input.load as () => Promise<unknown>)() }); return f.delivery; } }));
vi.mock('../server/managed-signing', async original => ({ ...await original<typeof import('../server/managed-signing')>(),
  resolveManagedSigning: async (context: { flow: SigningFlow; runId: string }, _request: unknown, deps: { load: (flow: SigningFlow, runId: string) => Promise<unknown> }) => {
    await deps.load(context.flow, context.runId);
    return { ok: true, value: { summary: { flow: context.flow }, owner: f.owner, attempt: `${context.flow}:${context.runId}:attempt`, expiresAtMs: Date.parse('2999-01-01T00:00:00.000Z'),
      ...f.owner.startsWith('0x') ? { evm: { chainId: 8453 } } : {} } };
  } }));
vi.mock('./universal-router-action', () => ({ universalStatus: f.status.universal }));
vi.mock('./router-action', () => ({ routerStatus: f.status.router }));
vi.mock('./supply-action', () => ({ supplyStatus: f.status.supply }));
vi.mock('./uniswap-liquidity-action', () => ({ uniswapLiquidityStatus: f.status.open, uniswapPositionStatus: f.status.position }));
vi.mock('./solana-lending-action', () => ({ solanaLendingCall: f.status.lending }));
vi.mock('./solana-mainnet-liquidity-action', () => ({ solanaMainnetLiquidityStatus: f.status.orca }));
vi.mock('./jupiter-perps-action', () => ({ jupiterPerpsCall: f.status.perps }));
vi.mock('./jupiter-action', () => ({ jupiterStatus: async () => ({ ok: true, value: 'earlier' }) }));
vi.mock('./solana-transfer-action', () => ({ solanaTransferStatus: async () => ({ ok: true, value: 'earlier' }) }));
vi.mock('./robinhood-transfer-action', () => ({ transferStatus: async () => ({ ok: true, value: 'earlier' }) }));
vi.mock('./public-testnet-action', () => ({ publicStatus: async () => ({ ok: true, value: f.swapRun }), publicReport: f.report }));
const { floFiEvmBroadcast, floFiSigningGate } = await import('./flofi-wallet-action');
const { loadSigningRun, managedOwnerDeliveryRefusal } = await import('./flofi-wallet-signing');

const SOLANA = createMockedSolanaWallet().owner, keys = memorySignerProvider(), key = await keys.create('eip155');
const tx: erc7710.Eip1559 = { chainId: 8453n, nonce: 7n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n, gasLimit: 21_000n, to: '0x' + '2'.repeat(40), value: 1n, data: '0x' };
const signature = await keys.signEvmDigest(key.ref, erc7710.bytesOf(erc7710.eip1559SigningHash(tx))), { raw } = erc7710.signedEip1559(tx, signature.yParity, signature.r, signature.s);
const EVM = key.address.toLowerCase();
const required = (Object.keys(SIGNING_FLOWS) as SigningFlow[]).filter(requiresDeliveryRow);
const evmFlows = required.filter(flow => SIGNING_FLOWS[flow].ecosystem === 'evm');
const runOf = (flow: SigningFlow) => SIGNING_FLOWS[flow].run.source.slice(1, -1).replace('[a-f0-9]{32}', 'a'.repeat(32)).replace('[0-9a-f]{24}', 'a'.repeat(24));
const own = (flow: SigningFlow) => ({ tenant: 'tenant', run: runOf(flow), flow: backendFlowOf(flow), owner: f.owner });
const use = (flow: SigningFlow) => { f.owner = SIGNING_FLOWS[flow].ecosystem === 'evm' ? EVM : SOLANA; };
const request = (flow: SigningFlow) => SIGNING_FLOWS[flow].ecosystem === 'evm'
  ? { op: 'evm_sign_transaction', address: EVM, signing: { flow, runId: runOf(flow) }, tx: { from: EVM, to: '0x' + '2'.repeat(40), value: '0x1', data: '0x', chainId: '0x2105', nonce: '0x7', gas: '0x5208',
    maxFeePerGas: '0x2', maxPriorityFeePerGas: '0x1' } }
  : { op: 'solana_sign_transaction', address: SOLANA, chain: 'solana:mainnet', signing: { flow, runId: runOf(flow) }, transaction: Buffer.from(solanaWire([SOLANA]).wire).toString('base64') };

beforeEach(() => {
  vi.stubEnv('FLOFI_EXECUTION_PAUSED', 'false');
  f.kind = 'embedded'; f.rows = []; f.queries = []; f.deliveries = []; f.delivery = null; f.claims.clear(); f.broadcasts = []; f.order = []; f.ready = { ok: true, value: true }; f.asked = [];
  f.wallets = [{ id: 'evm', ecosystem: 'evm', address: EVM, origin: 'generated', provider: 'privy' }, { id: 'solana', ecosystem: 'solana', address: SOLANA, origin: 'generated', provider: 'privy' }];
  for (const status of Object.values(f.status)) status.mockReset().mockResolvedValue({ ok: true, value: 'record' });
  f.sent = { kind: 'HASH' }; f.swapRun = 'earlier'; f.report.mockReset().mockImplementation(async () => { f.order.push('record'); return { ok: true, value: null }; });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('P05: the run of each flow is read through its own status action', () => {
  it.each(required)('%s', async flow => {
    const id = runOf(flow);
    expect(await loadSigningRun(flow, id)).toBe('record');
    const [name, args] = flow === 'universal-evm-bridge' ? ['universal', ['EVM', id]] as const
      : flow.startsWith('crosschain-router') ? ['router', [flow === 'crosschain-router' ? 'mainnet' : flow.slice('crosschain-router-'.length), id]] as const
      : flow.endsWith('-aave') ? ['supply', [id]] as const : flow.endsWith('-position') ? ['position', [id]] as const
      : flow === 'kamino-lending' ? ['lending', ['kamino-lend', 'status', [id]]] as const : flow === 'jupiter-lend' ? ['lending', ['jupiter-lend', 'status', [id]]] as const
      : flow === 'jupiter-perps' ? ['perps', ['status', [id]]] as const
      : flow === 'orca-liquidity-mainnet' ? ['orca', [id]] as const : ['open', [id]] as const;
    expect(f.status[name].mock.calls).toEqual([args]);
    // No other flow's status is read, and the flow's own refusal is surfaced.
    expect(Object.values(f.status).reduce((n, status) => n + status.mock.calls.length, 0)).toBe(1);
    f.status[name].mockResolvedValue({ ok: false, code: 'WALLET_SESSION_REQUIRED' });
    await expect(loadSigningRun(flow, id)).rejects.toThrow('WALLET_SESSION_REQUIRED');
  });
  it('covers every certified mainnet route of the Router', () => {
    expect(required.filter(flow => flow.startsWith('crosschain-router')).sort()).toEqual(routerNetworksOf('mainnet').map(n => n === 'mainnet' ? 'crosschain-router' : `crosschain-router-${n}`).sort());
    expect(Object.keys(ROUTER_NETWORK_OPTIONS)).toContain('testnet');
  });
});

describe('P05: the step-delivery check runs before the signature is claimed', () => {
  it.each(required)('%s: its row under the backend flow name and its owner, then one claim', async flow => {
    use(flow); f.rows = [own(flow)];
    expect(await floFiSigningGate(request(flow))).toMatchObject({ ok: true });
    expect(f.queries).toEqual([['tenant', runOf(flow), backendFlowOf(flow), f.owner]]);
    expect(f.deliveries).toEqual([{ tenantId: 'tenant', flow: backendFlowOf(flow), owner: f.owner, workflowId: 'wf', createdAt: new Date(0), load: 'record' }]);
    expect(f.order).toEqual(['delivery', 'claim']);
    // The attempt's single signature was claimed: a second request for it is refused.
    expect(await floFiSigningGate(request(flow))).toEqual({ ok: false, code: 'FLOFI_WALLET_ALREADY_SIGNED' });
  });
  it.each(required)('%s: no row, another owner\'s, another tenant\'s or another flow\'s row refuses, and nothing is claimed', async flow => {
    use(flow); const row = own(flow);
    for (const rows of [[], [{ ...row, owner: '0x' + '9'.repeat(40) }], [{ ...row, tenant: 'other' }], [{ ...row, flow: `${row.flow}-testnet` }], [{ ...row, run: row.run.slice(0, -1) + 'b' }]]) {
      f.rows = rows;
      expect(await floFiSigningGate(request(flow))).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    }
    expect(f.order).toEqual([]);
  });
  it.each(required)('%s: an undelivered earlier step refuses the signature, and nothing is claimed', async flow => {
    use(flow); f.rows = [own(flow)]; f.delivery = 'WORKFLOW_RUN_DELIVERY_PENDING';
    expect(await floFiSigningGate(request(flow))).toEqual({ ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' });
    expect(f.order).toEqual(['delivery']);
  });
  it('an unreadable database refuses: never a signature without the check', async () => {
    use('base-aave'); f.rows = null as never;
    expect(await floFiSigningGate(request('base-aave'))).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_UNAVAILABLE' });
    expect(f.order).toEqual([]);
  });
});

describe('P05: a network FloFi does not send on costs no signature (flofi-bridge review)', () => {
  it.each(evmFlows)('%s: refused before the claim, whatever the flow\'s own gate says', async flow => {
    use(flow); f.rows = [own(flow)];
    for (const code of ['OWNER_EXECUTION_NOT_ENABLED', 'BASE_MAINNET_NOT_ENABLED', 'EXECUTION_PAUSED']) {
      f.ready = { ok: false, code };
      expect(await floFiSigningGate(request(flow))).toEqual({ ok: false, code: 'FLOFI_WALLET_EXECUTION_NOT_ENABLED' });
    }
    expect(f.order).toEqual([]); expect(f.asked).toEqual(Array(3).fill(['managed-wallet-evm', ['0x2105']]));
    // Nothing was signed: a store reads it as a refusal (its attempt is cancelled), never as an unknown outcome.
    expect(classifySigningFailure('FLOFI_WALLET_EXECUTION_NOT_ENABLED')).toBe('refused');
    // An API that does not know the question yet, or no answer, never blocks: the broadcast still checks the network itself.
    f.ready = { ok: false, code: 'ARGUMENTS_INVALID' };
    expect(await floFiSigningGate(request(flow))).toMatchObject({ ok: true });
  });
  it('a Solana flow is never asked about an EVM network', async () => {
    use('kamino-lending'); f.rows = [own('kamino-lending')]; f.ready = { ok: false, code: 'OWNER_EXECUTION_NOT_ENABLED' };
    expect(await floFiSigningGate(request('kamino-lending'))).toMatchObject({ ok: true });
    expect(f.asked).toEqual([]);
  });
});

describe('P05: the broadcast of the signed bytes passes the same check again', () => {
  it.each(evmFlows)('%s', async flow => {
    use(flow); const signing = { flow, runId: runOf(flow) };
    // No row: refused with the signed bytes discarded.
    expect(await floFiEvmBroadcast(signing, raw)).toEqual({ ok: false, code: 'EXECUTION_RUN_NOT_FOUND' });
    f.rows = [own(flow)]; f.delivery = 'WORKFLOW_RUN_DELIVERY_PENDING';
    expect(await floFiEvmBroadcast(signing, raw)).toEqual({ ok: false, code: 'WORKFLOW_RUN_DELIVERY_PENDING' });
    expect(f.broadcasts).toEqual([]); expect(f.order).not.toContain('claim');
    f.delivery = null; f.order = [];
    expect(await floFiEvmBroadcast(signing, raw)).toEqual({ ok: true, value: { kind: 'HASH' } });
    expect(f.order).toEqual(['delivery', 'claim', 'broadcast']);
    expect(await floFiEvmBroadcast(signing, raw)).toEqual({ ok: false, code: 'FLOFI_WALLET_ALREADY_SIGNED' });
    expect(f.broadcasts).toHaveLength(1);
  });
});

describe('BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): FloFi records the hash of a swap it sent for FloFi Wallet', () => {
  const HASH = '0x' + 'c'.repeat(64), swapRun = { attempts: [{ attemptId: 'first' }, { attemptId: 'latest' }] };
  it.each(['base-swap', 'arbitrum-swap', 'ethereum-swap', 'robinhood-swap'] as const)('%s: once, on the resolved attempt, after the single broadcast; a page that loses this answer still gets its result', async flow => {
    use(flow); f.sent = { kind: 'HASH', hash: HASH }; f.swapRun = swapRun; const signing = { flow, runId: runOf(flow) };
    expect(await floFiEvmBroadcast(signing, raw)).toEqual({ ok: true, value: { kind: 'HASH', hash: HASH } });
    expect(f.report.mock.calls).toEqual([[runOf(flow), 'latest', { kind: 'HASH', txHash: HASH }]]); expect(f.order).toEqual(['claim', 'broadcast', 'record']);
    // Refused the second time: neither sent nor recorded again.
    expect(await floFiEvmBroadcast(signing, raw)).toEqual({ ok: false, code: 'FLOFI_WALLET_ALREADY_SIGNED' }); expect(f.report).toHaveBeenCalledTimes(1);
  });
  it('an unclear broadcast stays unknown, and a recording that fails never changes the answer', async () => {
    use('base-swap'); f.swapRun = swapRun; f.sent = { kind: 'UNKNOWN', code: 'FLOFI_WALLET_BROADCAST_UNCONFIRMED' };
    expect(await floFiEvmBroadcast({ flow: 'base-swap', runId: runOf('base-swap') }, raw)).toEqual({ ok: true, value: f.sent }); expect(f.report).not.toHaveBeenCalled();
    for (const fail of [() => { throw new Error('EXECUTION_BUSY'); }, async () => ({ ok: false, code: 'ATTEMPT_STATE_INVALID' })]) {
      f.claims.clear(); f.sent = { kind: 'HASH', hash: HASH }; f.report.mockImplementation(fail as never);
      expect(await floFiEvmBroadcast({ flow: 'base-swap', runId: runOf('base-swap') }, raw)).toEqual({ ok: true, value: f.sent });
    }
    // Not even a record without attempts can.
    f.claims.clear(); f.swapRun = 'unreadable'; expect(await floFiEvmBroadcast({ flow: 'base-swap', runId: runOf('base-swap') }, raw)).toEqual({ ok: true, value: f.sent });
  });
  it('a flow whose Review binds the nonce is observed by it, and is not recorded here', async () => {
    use('base-mainnet-transfer'); f.sent = { kind: 'HASH', hash: HASH };
    expect(await floFiEvmBroadcast({ flow: 'base-mainnet-transfer', runId: runOf('base-mainnet-transfer') }, raw)).toMatchObject({ ok: true }); expect(f.report).not.toHaveBeenCalled();
  });
});

describe('P05: the flows FloFi Wallet already signed keep their rule', () => {
  const earlier = (Object.keys(SIGNING_FLOWS) as SigningFlow[]).filter(flow => !requiresDeliveryRow(flow) && !isWorkflowGroupFlow(flow));
  it.each(earlier)('%s: checked when its EVM row exists, allowed without one', async flow => {
    use(flow); const context = { flow, runId: 'run' }, evm = SIGNING_FLOWS[flow].ecosystem === 'evm';
    expect(await managedOwnerDeliveryRefusal(context, f.owner, 'record')).toBeNull();
    f.rows = [{ tenant: 'tenant', run: 'run', flow: backendFlowOf(flow), owner: f.owner }]; f.delivery = 'WORKFLOW_RUN_DELIVERY_PENDING';
    expect(await managedOwnerDeliveryRefusal(context, f.owner, 'record')).toBe(evm ? 'WORKFLOW_RUN_DELIVERY_PENDING' : null);
  });
  it('local development has no durable rows and asks for none, exactly as before', async () => {
    f.kind = 'local'; use('base-aave');
    expect(await managedOwnerDeliveryRefusal({ flow: 'base-aave', runId: runOf('base-aave') }, EVM, 'record')).toBeNull();
    expect(f.queries).toEqual([]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION (P03): simulate_strategy quotes a Bitcoin-origin conversion for a FloFi account connection, for its account's own linked
 * UniSat wallet only. The runtime's preview here runs the existing `btcx-` coordinator's Simulate (as the backend's `bridgeSimulate` preview does) on the
 * per-call preview storage, with Relay's recorded Bitcoin → USDC on Base quote and a MOCKED Bitcoin chain: no network, nothing persisted, nothing signed.
 * It proves the genuine-quote path and its allowlisted view, the honest refusal without a linked wallet or a FloFi account, the deployment switch, that the
 * subject never comes from a request and that a preview answered for another account or wallet fails closed.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { BITCOIN_MAINNET, UNIVERSAL_NETWORKS, type UniversalRoute } from '@defi-workflow-engine/workflow-contracts';
import { FLOWS } from '../../backend/flows.ts';
import { previewStorage } from '../../backend/preview.ts';
import { fixtureBitcoinSigner, fixtureEsplora, fixtureFunding } from '../test-utils/bitcoin-chain-fixture';
import { normalizeRelayQuote, type UniversalProviderAdapter } from '../server/universal-router/relay-provider';
import { relayQuoteV3, createBitcoinMock, mockedUniversalDeployment } from '../server/universal-router/universal.test-harness';
import { createEsploraBroadcaster } from '../server/bitcoin-wallet/network';
import type { ClassifyBitcoinUtxos } from '../server/bitcoin-wallet/spendable';
import { createBitcoinTransferService } from '../server/bitcoin-wallet/transfer-service';
import { createBitcoinBridgeService, type BitcoinBridgeRecord } from '../server/bitcoin-wallet/bridge-service';
import { credential, gatewayEnv, session } from './gateway.test-harness';
import type { McpOAuthPrincipal } from './config';
import type { McpRuntime } from './runtime';
import { createFlofiMcpServer, type ToolContext } from './tools';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const recorded = JSON.parse(readFileSync(new URL('../server/testdata/universal/relay-btc-origin-base-usdc-2026-12-17.json', import.meta.url), 'utf8')) as { request: any; response: any };
recorded.response = relayQuoteV3(recorded.response);
const ACCOUNT = 'acct_' + '1'.repeat(32), OTHER = 'acct_' + '2'.repeat(32);
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', BASE = 'eip155:8453', RECIPIENT = '0x' + '5a'.repeat(20);
const STRATEGY = { action: 'bridge', sourceNetwork: 'bitcoin', destinationNetwork: 'base', asset: 'BTC', outputAsset: 'USDC', amount: '0.001', recipient: RECIPIENT };
const plain: ClassifyBitcoinUtxos = async ({ tip, utxos }) => ({ tip, results: utxos.map(({ txid, vout }) => ({ txid, vout, state: 'PLAIN_BTC' as const })) });
const principal = { kind: 'mcp-oauth', id: 'grt_1', tenantId: 'default', accountId: 'mcpacct_' + 'a'.repeat(26), clientId: 'https://client.test/app', clientName: 'Client',
  scopes: ['flofi.strategy', 'flofi.runs'], wallets: [] } as unknown as McpOAuthPrincipal;

/** The coordinator's Simulate on a fresh per-call preview storage (the backend preview's storage), quoting Relay's recorded route for the fixture signer. */
function coordinator() {
  const signer = fixtureBitcoinSigner(), funding = fixtureFunding(signer.scriptPubKey, ['150000', '50000']), chain = fixtureEsplora(signer.owner, [funding]);
  const now = () => Date.parse('2026-12-17T05:00:30Z'), D = mockedUniversalDeployment();
  const quoted = normalizeRelayQuote(recorded.response, { source: UNIVERSAL_NETWORKS.bitcoin, destination: UNIVERSAL_NETWORKS.base,
    inputToken: { chainId: BITCOIN_MAINNET, kind: 'NATIVE', address: null, symbol: 'BTC', decimals: 8 },
    outputToken: { chainId: BASE, kind: 'TOKEN', address: USDC, symbol: 'USDC', decimals: 6 }, amount: '100000', owner: recorded.request.user, recipient: recorded.request.recipient,
    slippageBps: 100, nowMs: Date.parse('2026-12-17T05:00:00Z'), reviewTtlSeconds: 120 });
  const route: UniversalRoute = { ...quoted, depositor: signer.owner, refundAddress: signer.owner, recipient: RECIPIENT };
  const relay: UniversalProviderAdapter = { id: 'relay', quote: async () => route, status: async () => { throw new Error('NOT_IN_THIS_TEST'); } };
  const simulate = (account: string, request: Parameters<ReturnType<typeof createBitcoinBridgeService>['simulate']>[1]) => {
    const storage = previewStorage();
    const transfers = createBitcoinTransferService({ storage, reader: chain.reader, provenance: 'MOCKED', classifier: () => plain, executionEnabled: true, now,
      broadcaster: createEsploraBroadcaster(['https://primary.example/api', 'https://secondary.example/api'], chain.fetcher) });
    return createBitcoinBridgeService({ storage, transfers, relay, evmRpcs: {}, solanaRpc: null, bitcoin: createBitcoinMock().reader, provenance: 'MOCKED', enabled: true,
      now, deployment: D }).simulate(account, request);
  };
  return { signer, chain, route, simulate };
}
type Call = { flow: string; args: readonly unknown[]; value?: unknown };
/** A runtime whose preview is the coordinator's Simulate for the arguments MCP built (checked by the flow's own validator first). */
function runtime(c: ReturnType<typeof coordinator>, calls: Call[], options: { bridge?: boolean; answer?: (args: readonly unknown[]) => Promise<unknown> } = {}): McpRuntime {
  const never = async (): Promise<never> => { throw new Error('EXECUTION_PATH'); };
  return { kind: 'embedded', mode: async () => 'harness',
    info: async flow => ({ executionEnabled: true, ...flow === 'bitcoin-transfer' ? { bitcoinOriginBridge: options.bridge ?? true } : {} }),
    preview: async (flow, args) => {
      const call: Call = { flow, args };
      calls.push(call);
      // Any other step of a workflow: its wallet does not hold the delivery yet (it arrives only after the Bitcoin-origin step reconciles).
      if (flow !== 'bitcoin-transfer') return { ok: false, code: 'AAVE_SUPPLY_INSUFFICIENT_BALANCE' };
      if (!FLOWS['bitcoin-transfer'].methods.bridgeSimulate!.validate(args)) return { ok: false, code: 'ARGUMENTS_INVALID' };
      try { call.value = await (options.answer ?? (a => c.simulate(a[0] as string, a[1] as never)))(args); return { ok: true, value: call.value }; }
      catch (error) { return { ok: false, code: (error as Error).message }; }
    },
    run: never, journal: never, evidence: never, record: never } as McpRuntime;
}
async function tool(ctx: ToolContext, name: string, args: Record<string, unknown>): Promise<{ output: Record<string, unknown>; text: string; isError: boolean }> {
  const handler = createMcpHandler(() => createFlofiMcpServer(ctx));
  const response = await handler.fetch(new Request('https://flofi.test/api/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name, arguments: args } }), headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' } }));
  const text = await response.text(), json = response.headers.get('content-type')?.startsWith('text/event-stream') ? text.split('\n').find(line => line.startsWith('data: '))?.slice(6) : text;
  await handler.close().catch(() => undefined);
  const result = (JSON.parse(json ?? 'null') as { result: { structuredContent: Record<string, unknown>; content: { text?: string }[]; isError?: boolean } }).result;
  return { output: result.structuredContent, text: result.content.map(part => part.text ?? '').join('\n'), isError: result.isError === true };
}
async function quote(ctx: ToolContext, strategy: Record<string, unknown> = STRATEGY, extra: Record<string, unknown> = {}, expectedStepCount = 1) {
  const composed = await tool(ctx, 'compose_strategy', { strategy, expectedStepCount });
  expect(composed.output.ok, composed.text).toBe(true);
  return tool(ctx, 'simulate_strategy', { strategy: composed.output.strategy, workflowHash: composed.output.workflowHash, expectedStepCount, ...extra });
}

describe('BUILD-BITCOIN-CROSSCHAIN-004-COMPLETION simulate_strategy: a genuine Bitcoin-origin quote for the account\'s own linked UniSat wallet', () => {
  it('quotes through the coordinator\'s Simulate for the linked wallet and returns only the allowlisted quote, fees and expiry', async () => {
    const c = coordinator(), calls: Call[] = [], asked: string[] = [];
    const ctx: ToolContext = { principal, runtime: runtime(c, calls), bitcoinOriginWallet: async () => { asked.push('link'); return { account: ACCOUNT, address: c.signer.owner }; } };
    const result = await quote(ctx);
    expect(result.isError, result.text).toBe(false);
    // Exactly the composed conversion, for the bound account and its linked wallet (the flow's own validator accepted these arguments).
    expect(calls.map(({ flow, args }) => ({ flow, args }))).toEqual([{ flow: 'bitcoin-transfer', args: [ACCOUNT, { owner: c.signer.owner, destinationChain: BASE,
      outputAsset: { kind: 'TOKEN', address: USDC }, amount: { kind: 'SATS', sats: '100000' }, recipient: RECIPIENT, slippageBps: 100 }] }]);
    expect(asked).toEqual(['link']);
    // The preview record the runtime answered (server-side only).
    const raw = calls[0]!.value as BitcoinBridgeRecord;
    expect(raw).toMatchObject({ account: ACCOUNT, status: 'REVIEW_READY', authorization: null, submittedAt: null, review: { owner: c.signer.owner } });
    expect(result.output).toMatchObject({ ok: true, flow: 'bitcoin-transfer', kind: 'BITCOIN_ORIGIN_ROUTE', provenance: 'MOCKED', simulationSubject: c.signer.owner,
      subjectSource: 'ACCOUNT_LINKED_BITCOIN_WALLET', subjectRole: 'SIMULATION_SUBJECT_ONLY_NOT_AN_OWNER_OR_AUTHORIZATION', preview: true, persisted: false, authorizable: false,
      evidenceLevel: 'MOCKED_SIMULATION_PREVIEW', canonicalArtifacts: null, expiresAt: raw.review.expiresAt,
      facts: { sourceWallet: 'LINKED_BITCOIN_WALLET', recipient: RECIPIENT, refundTo: 'OWNER_BITCOIN_WALLET', destination: { chainId: BASE, key: 'base' },
        quote: { provider: 'relay', inputAmount: '100000', inputToken: { chainId: BITCOIN_MAINNET, kind: 'NATIVE', decimals: 8, symbol: 'BTC' },
          outputToken: { chainId: BASE, address: USDC, decimals: 6, symbol: 'USDC' }, expectedOutput: c.route.expectedOutput, minimumOutput: c.route.minimumOutput,
          slippageBps: 100, estimatedDurationSeconds: c.route.quote.estimatedDurationSeconds, expiresAt: c.route.quote.expiresAt },
        routeCommitment: raw.review.routeCommitment,
        fees: { bitcoinNetworkFeeSats: raw.review.deposit.networkFeeSats, feeRateSatPerVbyte: raw.review.deposit.feeRateSatPerVbyte, totalDebitSats: raw.review.deposit.debitSats },
        feePolicy: { rateBps: raw.review.flofiFee.rateBps, basis: 'COMPLETED_WORKFLOW_INPUT', collection: 'OBLIGATION_RECORDED' },
        deadlines: { reviewExpiresAt: raw.review.expiresAt, quoteExpiresAt: c.route.quote.expiresAt } } });
    expect((result.output.facts as { fees: { provider: unknown[] } }).fees.provider.length).toBe(raw.review.providerFees.length);
    const display = result.output.display as { EN: string[]; PT: string[] };
    expect(display.EN[0]).toMatch(/^Simulated with test data/);
    expect(display.EN).toContain('You pay: 0.001 BTC');
    expect(display.EN.some(line => line.startsWith('Bitcoin network fee (estimated): '))).toBe(true);
    expect(display.PT.some(line => line.startsWith('Taxa da rede Bitcoin (estimada): '))).toBe(true);
    expect(JSON.stringify(result.output.notes)).toMatch(/Nothing was stored, reserved, signed or sent/);
    // Never the executable or identifying material of the preview record, nor the wallet's balances.
    for (const secret of [raw.id, raw.review.commitment, raw.review.deposit.commitment, raw.review.deposit.transferId, raw.review.deposit.txid, raw.review.deposit.memo,
      raw.review.deposit.orderId]) expect(result.text).not.toContain(secret);
    expect(result.text).not.toMatch(/psbt|"commitment"|remainingSpendable|spendableSats|"memo"|orderId|transferId/i);
    // A grant that does not read the account's linked wallets (no flofi.runs) sees the source wallet shortened, never its full address.
    const strategyOnly = await quote({ ...ctx, principal: { ...principal, scopes: ['flofi.strategy'] } as McpOAuthPrincipal });
    expect(strategyOnly.output).toMatchObject({ ok: true, simulationSubject: `${c.signer.owner.slice(0, 8)}…${c.signer.owner.slice(-4)}` });
    expect(strategyOnly.text).not.toContain(c.signer.owner);
  });

  it('without a linked UniSat wallet, or without a FloFi account connection, keeps the honest refusal and says how to link one', async () => {
    const c = coordinator(), calls: Call[] = [];
    for (const ctx of [{ principal, runtime: runtime(c, calls), bitcoinOriginWallet: async () => null }, { principal, runtime: runtime(c, calls) }] as ToolContext[]) {
      const refused = await quote(ctx);
      expect(refused.isError).toBe(true);
      expect(refused.output).toMatchObject({ ok: false, code: 'SIMULATION_REQUIRES_OWNER_BROWSER', simulatedIn: 'OWNER_BITCOIN_WALLET_IN_FLOFI', previewable: false });
      expect(JSON.stringify(refused.output.notes)).toMatch(/connect UniSat, Xverse or Leather/);
    }
    // A static (operator) credential is not a FloFi account: no wallet link is ever read for it.
    const token = credential(), staticClient = session({ env: gatewayEnv([{ principal: 'operator', token, wallets: [RECIPIENT] }]), token, runtime: runtime(c, calls) });
    const composed = await staticClient.callTool('compose_strategy', { strategy: STRATEGY });
    const refused = await staticClient.callTool('simulate_strategy', { strategy: composed.output.strategy, workflowHash: composed.output.workflowHash });
    expect(refused.output).toMatchObject({ ok: false, code: 'SIMULATION_REQUIRES_OWNER_BROWSER', simulatedIn: 'OWNER_BITCOIN_WALLET_IN_FLOFI' });
    expect(calls).toEqual([]);
  });

  it('the deployment\'s Bitcoin-origin switch off refuses before the link is read or anything is quoted', async () => {
    const c = coordinator(), calls: Call[] = [], asked: string[] = [];
    const ctx: ToolContext = { principal, runtime: runtime(c, calls, { bridge: false }), bitcoinOriginWallet: async () => { asked.push('link'); return { account: ACCOUNT, address: c.signer.owner }; } };
    expect((await quote(ctx)).output).toMatchObject({ ok: false, code: 'BITCOIN_ORIGIN_BRIDGE_NOT_ENABLED' });
    expect(calls).toEqual([]); expect(asked).toEqual([]);
  });

  it('never takes the source from a request, and a preview answered for another account or wallet fails closed', async () => {
    const c = coordinator(), calls: Call[] = [];
    const linked = async () => ({ account: ACCOUNT, address: c.signer.owner });
    // A request-supplied simulation subject is refused outright (the source is only the account's linked wallet).
    expect((await quote({ principal, runtime: runtime(c, calls), bitcoinOriginWallet: linked }, STRATEGY, { simulationSubject: RECIPIENT })).output)
      .toMatchObject({ ok: false, code: 'SIMULATION_SUBJECT_INVALID' });
    expect(calls).toEqual([]);
    // Another account's run, or a run for another source wallet, is never presented as this account's quote.
    const other = coordinator();
    for (const answer of [(args: readonly unknown[]) => c.simulate(OTHER, args[1] as never),
      (args: readonly unknown[]) => other.simulate(ACCOUNT, { ...(args[1] as object), owner: other.signer.owner } as never)]) {
      const failed = await quote({ principal, runtime: runtime(c, calls, { answer }), bitcoinOriginWallet: linked });
      expect(failed.output).toMatchObject({ ok: false, code: 'MCP_SIMULATION_PROJECTION_FAILED' });
    }
    // The flow's own refusal is reported as it is (here: nothing spendable at the linked address).
    const empty = await quote({ principal, runtime: runtime(c, calls, { answer: async () => { throw new Error('BITCOIN_TRANSFER_NO_SPENDABLE_BITCOIN'); } }), bitcoinOriginWallet: linked });
    expect(empty.output).toMatchObject({ ok: false, code: 'BITCOIN_TRANSFER_NO_SPENDABLE_BITCOIN' });
  });

  it('a connected-destination-wallet conversion quotes to an explicit read-only destination subject or the account\'s eligible linked wallet, else says it is needed', async () => {
    const c = coordinator(), calls: Call[] = [], linked = async () => ({ account: ACCOUNT, address: c.signer.owner });
    const connected: Record<string, unknown> = { ...STRATEGY };
    delete connected.recipient;
    const explicit = await quote({ principal, runtime: runtime(c, calls), bitcoinOriginWallet: linked }, connected, { simulationSubjects: { evm: RECIPIENT } });
    expect(explicit.output, explicit.text).toMatchObject({ ok: true, facts: { recipient: RECIPIENT } });
    const fromLinks = await quote({ principal, runtime: runtime(c, calls), bitcoinOriginWallet: linked,
      simulationWallets: [{ namespace: 'eip155', address: RECIPIENT }] }, connected);
    expect(fromLinks.output).toMatchObject({ ok: true, facts: { recipient: RECIPIENT } });
    calls.length = 0;
    expect((await quote({ principal, runtime: runtime(c, calls), bitcoinOriginWallet: linked }, connected)).output)
      .toMatchObject({ ok: false, code: 'UNIVERSAL_DESTINATION_WALLET_REQUIRED' });
    expect(calls).toEqual([]);
  });

  it('a workflow that starts with a Bitcoin-origin conversion (BTC → USDC on Base → Aave supply) quotes that step; the next waits for the verified delivery', async () => {
    const c = coordinator(), calls: Call[] = [], linked = async () => ({ account: ACCOUNT, address: c.signer.owner });
    const connected: Record<string, unknown> = { ...STRATEGY };
    delete connected.recipient;
    const workflow = { version: 2, steps: [connected, { action: 'supply', network: 'base', asset: 'USDC', amount: '50', beneficiary: RECIPIENT }],
      bindings: [{ step: 1, amountFrom: 0, consume: 'ALL' }] };
    const ctx: ToolContext = { principal: { ...principal, scopes: ['flofi.strategy'] } as McpOAuthPrincipal, runtime: runtime(c, calls), bitcoinOriginWallet: linked,
      simulationWallets: [{ namespace: 'eip155', address: RECIPIENT }] };
    const result = await quote(ctx, workflow, {}, 2);
    expect(result.isError, result.text).toBe(false);
    expect(result.output).toMatchObject({ ok: true, kind: 'WORKFLOW_PREVIEW', status: 'INCOMPLETE', persisted: false, authorizable: false,
      steps: [{ index: 0, flow: 'bitcoin-transfer', state: 'SIMULATED', code: null, subjectSource: 'ACCOUNT_WALLET',
        simulationSubject: `${c.signer.owner.slice(0, 8)}…${c.signer.owner.slice(-4)}`,
        view: { kind: 'BITCOIN_ORIGIN_ROUTE', facts: { recipient: RECIPIENT, quote: { provider: 'relay', inputAmount: '100000', minimumOutput: c.route.minimumOutput } } } },
      { index: 1, state: 'AWAITING_PRODUCER_SETTLEMENT', amountFrom: [0] }] });
    expect(JSON.stringify(result.output.notes)).toMatch(/never spends its estimate/);
    expect(result.text).not.toContain(c.signer.owner);
    expect(calls[0]).toMatchObject({ flow: 'bitcoin-transfer', args: [ACCOUNT, { owner: c.signer.owner, recipient: RECIPIENT }] });
    // Without the account's linked wallet the Bitcoin step stays NOT_COMPLETED (as before), with its honest code.
    const unlinked = await quote({ ...ctx, bitcoinOriginWallet: async () => null }, workflow, {}, 2);
    expect(unlinked.output).toMatchObject({ ok: true, steps: [{ index: 0, state: 'NOT_COMPLETED', code: 'SIMULATION_REQUIRES_OWNER_BROWSER', view: null }, { index: 1 }] });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSolanaLendingNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { JUPITER_LEND_PROGRAM as JL, SOLANA_LENDING_SYSTEM as S, solanaLendingAssetOf, solanaLendingMarketById, type JupiterVaultMarket } from '@defi-workflow-engine/action-registry';
import { decodeJupiterVaultState, jupiterLendPda } from '../src/jupiter-lend.js';
import { simulateSolanaLending } from '../src/solana-lending-dispatch.js';
import { associatedTokenAddress, fromBase64 } from '../src/solana.js';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 mainnet regressions, offline: PUBLIC_READ_ONLY transcripts of real read-only Simulate runs (mainnet-beta
 * RPC answers and the official Jupiter Lend API's operate-instructions answers) replayed into the adapters. Each scenario failed closed before its
 * fix: MV1 (a Kamino SOL deposit's closed wSOL account comes back from simulateTransaction as a lamport-free System account, not null), MV2 (the
 * official API repeats a shared tick_has_debt array, and operate does not store the vault exchange prices), MV3 (an existing empty wSOL ATA).
 * The replay answers only the recorded requests, byte for byte; anything else (including sendTransaction) fails. Nothing reaches a network.
 * A change to the adapters' requests or transaction bytes needs a new read-only capture (fixture `source` describes it).
 */
type RpcCall = { kind: 'rpc'; method: string; params: unknown[]; result?: unknown; error?: { code: number; message: string } };
type ApiCall = { kind: 'jupiterLendApi'; path: string; body: Record<string, unknown>; status: number; response: unknown };
type Scenario = { id: string; finding: string; protocol: 'kamino-lend' | 'jupiter-lend'; operation: 'supply' | 'withdraw'; marketId: string; amount: string; owner: string;
  position?: string; now: number; slot: number; expected: Record<string, unknown>; calls: (RpcCall | ApiCall)[] };
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/solana-lending-mainnet-replays.json', import.meta.url), 'utf8')) as { provenance: string; genesisHash: string;
  scenarios: Scenario[]; blobs: Record<string, string> };
const expand = (value: unknown): unknown => typeof value === 'string' && value.startsWith('@blob:') ? FIXTURE.blobs[value.slice(6)] ?? (() => { throw new Error('REPLAY_BLOB'); })()
  : Array.isArray(value) ? value.map(expand) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v)])) : value;
const scenario = (id: string) => FIXTURE.scenarios.find(s => s.id === id)!;
const rpcCalls = (s: Scenario) => s.calls.filter((c): c is RpcCall => c.kind === 'rpc').map(c => expand(c) as RpcCall);
const apiCall = (s: Scenario) => expand(s.calls.find(c => c.kind === 'jupiterLendApi')) as ApiCall;

/** A closed replay of one transcript: each recorded request answers once, matched by method and exact parameters. */
function replay(s: Scenario) {
  const calls = rpcCalls(s), used = new Set<number>(), api = s.calls.filter((c): c is ApiCall => c.kind === 'jupiterLendApi').map(c => expand(c) as ApiCall);
  const rpc = async (method: string, params: readonly unknown[]) => {
    if (method === 'sendTransaction' || method === 'requestAirdrop') throw new Error('REPLAY_SEND_DENIED');
    const key = JSON.stringify(params), at = calls.findIndex((c, i) => !used.has(i) && c.method === method && JSON.stringify(c.params) === key);
    if (at < 0) throw new Error(`REPLAY_MISS_${method}`);
    used.add(at);
    const c = calls[at]!;
    if (c.error) throw new Error(c.error.message);
    return c.result;
  };
  const jupiterLendApi = async (path: string, body: Readonly<Record<string, unknown>>) => {
    const c = api.find(x => x.path === path && JSON.stringify(x.body) === JSON.stringify(body));
    if (!c) throw new Error('REPLAY_MISS_API');
    return JSON.parse(JSON.stringify(c.response)) as unknown;
  };
  return { rpc, jupiterLendApi, unused: () => calls.filter((_, i) => !used.has(i)).map(c => c.method) };
}
function workflowOf(s: Scenario): SemanticWorkflow {
  const { profile, market } = solanaLendingMarketById(s.marketId)!, asset = solanaLendingAssetOf(market, s.operation)!;
  return { schemaVersion: '1.0.0', workflowId: 'wf-verify', revision: 1, resourceEdges: [], nodes: [createSolanaLendingNode('node-001', { chain: profile.chain, protocol: s.protocol,
    operation: s.operation, market: market.address, asset: { mint: asset.mint, decimals: asset.decimals, program: asset.program }, amount: s.amount, mode: 'EXACT',
    position: s.position ?? 'DEFAULT' })] };
}
const WSOL = 'So11111111111111111111111111111111111111112';
const wsolOf = (owner: string) => associatedTokenAddress(owner, WSOL, S.token, S.associatedToken);
/** The post-state of `address` in the scenario's final (priced) simulateTransaction. */
function finalPost(s: Scenario, address: string): { lamports: number; owner: string; data: [string, string] } | null {
  const sims = rpcCalls(s).filter(c => c.method === 'simulateTransaction' && (c.params[1] as { accounts?: unknown }).accounts);
  const last = sims.at(-1)!, addresses = (last.params[1] as { accounts: { addresses: string[] } }).accounts.addresses;
  return ((last.result as { value: { accounts: unknown[] } }).value.accounts[addresses.indexOf(address)] ?? null) as never;
}

describe('Solana lending mainnet replays (PUBLIC_READ_ONLY transcripts, offline)', () => {
  it('is a public read-only capture: no send, signature verification off for every simulation, mainnet-beta genesis', () => {
    expect(FIXTURE.provenance).toBe('PUBLIC_READ_ONLY');
    expect(FIXTURE.genesisHash).toBe('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d');
    for (const s of FIXTURE.scenarios) for (const c of rpcCalls(s)) {
      expect(['sendTransaction', 'requestAirdrop']).not.toContain(c.method);
      if (c.method === 'simulateTransaction') expect((c.params[1] as { sigVerify: boolean }).sigVerify).toBe(false);
    }
  });
  it.each(FIXTURE.scenarios.map(s => [s.id, s.finding] as const))('replays %s (%s): the full FloFi transaction simulates and its Review is the recorded one', async id => {
    const s = scenario(id), r = replay(s);
    const review = await simulateSolanaLending(workflowOf(s), s.owner, r.rpc, { jupiterLendApi: r.jupiterLendApi }, s.now);
    expect({ simulatedAmount: review.simulatedAmount, maximumSpend: review.maximumSpend, minimumReceive: review.minimumReceive, accountCreationLamports: review.accountCreationLamports,
      position: review.position, instructions: review.instructions.map(i => i.name), messageHash: review.messageHash }).toEqual(s.expected);
    expect(review.state.slot).toBe(s.slot);
    expect(r.unused()).toEqual([]);
  });

  it('MV1: simulateTransaction reports the closed temporary wSOL account as a lamport-free System account, and the Kamino SOL deposit is proven', async () => {
    const s = scenario('kamino-supply-sol-new-obligation');
    expect(finalPost(s, wsolOf(s.owner))).toMatchObject({ lamports: 0, owner: S.system, data: ['', 'base64'] });
    const review = await simulateSolanaLending(workflowOf(s), s.owner, replay(s).rpc, {}, s.now);
    expect(review.simulationResult.tokens).toEqual([expect.objectContaining({ role: 'WRAPPED_SOL', before: '0', after: '0' })]);
    expect(review.setup.map(x => x.kind)).toEqual(['OBLIGATION', 'FARM_USER_STATE']);
  });
  it('MV3: an existing empty wSOL ATA is wrapped into and closed (its rent returns to the owner) by a Kamino SOL deposit', async () => {
    const s = scenario('kamino-supply-sol-existing-empty-wsol'), wsol = wsolOf(s.owner);
    const read = rpcCalls(s).find(c => c.method === 'getMultipleAccounts' && (c.params[0] as string[]).includes(wsol))!;
    const before = (read.result as { value: ({ owner: string; lamports: number; data: [string, string] } | null)[] }).value[(read.params[0] as string[]).indexOf(wsol)]!;
    expect(before.owner).toBe(S.token);
    expect(Buffer.from(fromBase64(before.data[0], 1024)).readBigUInt64LE(64)).toBe(0n);
    const review = await simulateSolanaLending(workflowOf(s), s.owner, replay(s).rpc, {}, s.now);
    expect(review.simulationResult.tokens).toEqual([{ account: wsol, mint: WSOL, decimals: 9, role: 'WRAPPED_SOL', before: '0', after: '0', closed: true }]);
    expect(BigInt(review.simulationResult.ownerLamportsAfter) - BigInt(review.simulationResult.ownerLamportsBefore))
      .toBe(-BigInt(review.simulatedAmount) - BigInt(review.estimatedFeeLamports) - BigInt(review.accountCreationLamports) + BigInt(before.lamports));
  });
  it('MV2: the official API answers repeat the shared tick_has_debt array; FloFi accepts the repeat and still refuses a foreign array', async () => {
    for (const [id, index] of [['jupiter-vault1-supply-sol-new-position', 0], ['jupiter-vault1-withdraw-sol-existing-position', 9]] as const) {
      const s = scenario(id), response = apiCall(s).response as { instructions: { accounts: { pubkey: string; isWritable: boolean }[]; data: string }[] };
      const operate = response.instructions.at(-1)!, data = fromBase64(operate.data, 1024), [n0, n1, n2] = [data[46]!, data[47]!, data[48]!];
      // Current and final tick share one bitmap array; the official answer lists it twice (n2 = 2).
      expect(n2).toBe(2);
      expect(operate.accounts.slice(35 + n0 + n1).map(a => a.pubkey)).toEqual([jupiterLendPda.tickHasDebt(1, index), jupiterLendPda.tickHasDebt(1, index)]);
      const r = replay(s), tampered = async (path: string, body: Readonly<Record<string, unknown>>) => {
        const answer = await r.jupiterLendApi(path, body) as typeof response;
        answer.instructions.at(-1)!.accounts[35 + n0 + n1 + 1]!.pubkey = jupiterLendPda.tickHasDebt(2, index);
        return answer;
      };
      await expect(simulateSolanaLending(workflowOf(s), s.owner, r.rpc, { jupiterLendApi: tampered }, s.now)).rejects.toThrow('JUPITER_LEND_PROVIDER_ACCOUNT_FOREIGN');
    }
  });
  it('MV2: operate leaves the stored vault exchange prices unchanged; the Review prices the simulated position from the reserves as the chain read does', async () => {
    const s = scenario('jupiter-vault1-withdraw-sol-existing-position'), stateKey = jupiterLendPda.vaultState(1);
    const pre = rpcCalls(s).find(c => c.method === 'getMultipleAccounts' && (c.params[0] as string[]).includes(stateKey))!;
    const preState = decodeJupiterVaultState(fromBase64(((pre.result as { value: { data: [string, string] }[] }).value[(pre.params[0] as string[]).indexOf(stateKey)]!).data[0], 4096));
    const postState = decodeJupiterVaultState(fromBase64(finalPost(s, stateKey)!.data[0], 4096));
    expect([postState.vaultSupplyExchangePrice, postState.lastUpdateTimestamp]).toEqual([preState.vaultSupplyExchangePrice, preState.lastUpdateTimestamp]);
    expect(BigInt(Math.floor(s.now / 1000)) - preState.lastUpdateTimestamp).toBeGreaterThan(600n);
    const review = await simulateSolanaLending(workflowOf(s), s.owner, replay(s).rpc, { jupiterLendApi: replay(s).jupiterLendApi }, s.now);
    const collateral = (v: typeof review.before) => BigInt((v as { collateral: { amount: string } }).collateral.amount);
    // Withdrawn exactly, priced at the same accrued rate on both sides (2 base units of rounding at most).
    const gap = collateral(review.before) - collateral(review.after) - BigInt(s.amount);
    expect(gap >= -2n && gap <= 2n).toBe(true);
    expect((solanaLendingMarketById(s.marketId)!.market as JupiterVaultMarket).vaultId).toBe(1);
    expect(review.provider).toMatchObject({ kind: 'JUPITER_LEND_API', endpoint: JL.api + JL.operateInstructions });
  });
});

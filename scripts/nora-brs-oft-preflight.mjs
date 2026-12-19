#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-NORA-002 real READ-ONLY preflight of the LayerZero OFT routes for Nora's BRS. No wallet, no key, no signature, no transaction.
 *
 * It runs FloFi's own LayerZero adapter (`layerzero-oft.ts`) against public mainnet RPC (Base, Ethereum, Solana) and records:
 *   - the on-chain admission of each route (OFT, proxy implementation, EndpointV2, peers, enforced options, send library, ULN and executor
 *     configuration, and the Solana OFT store and peer configs) and the resulting `quoteOFT`/`quoteSend` quote, normalized into the canonical
 *     universal route, for the four EVM-source directions and two amounts;
 *   - the refusal of the two Solana-source directions (FloFi does not build that transaction yet);
 *   - an `eth_simulateV1` of the exact reviewed `send` from the public quote subject on the real deployed contracts, with STATE OVERRIDES that
 *     give that subject a BRS balance and ETH for the fee (nobody holds its key). That proves the calldata executes and is debited as
 *     reviewed; it is not an execution, and delivery is not simulated.
 * Every JSON-RPC request and answer is recorded (`--replay <file>`), so unit tests replay the same answers offline.
 * Usage: node scripts/nora-brs-oft-preflight.mjs [evidence.json] [--replay replay.json]
 */
import { writeFile } from 'node:fs/promises';
import { keccak_256 } from '../packages/reference-compiler/node_modules/@noble/hashes/sha3.js';
import { UNIVERSAL_NETWORKS, UNIVERSAL_QUOTE_SUBJECTS, universalRouteCommitment } from '../apps/reference-dapp/node_modules/@defi-workflow-engine/workflow-contracts/dist/index.js';
import { NORA_BRS } from '../apps/reference-dapp/node_modules/@defi-workflow-engine/action-registry/dist/index.js';
import { assertLayerZeroRoute, assertLayerZeroSourceEffects, createLayerZeroOftAdapter } from '../apps/reference-dapp/src/server/universal-router/layerzero-oft.ts';

const args = process.argv.slice(2), replayAt = args.indexOf('--replay');
const replayFile = replayAt >= 0 ? args[replayAt + 1] : null, output = args.find((a, i) => !a.startsWith('--') && (replayAt < 0 || i !== replayAt + 1)) ?? null;
const URLS = { 'eip155:8453': process.env.GRYLOO_BASE_RPC_URL ?? 'https://mainnet.base.org', 'eip155:1': process.env.GRYLOO_ETHEREUM_RPC_URL ?? 'https://ethereum-rpc.publicnode.com',
  solana: process.env.GRYLOO_SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com' };
const READ = new Set(['eth_blockNumber', 'eth_call', 'eth_getCode', 'eth_getStorageAt', 'eth_simulateV1', 'getMultipleAccounts']);
const recorded = [];
const client = name => async (method, params) => {
  if (!READ.has(method)) throw new Error('PUBLIC_RPC_METHOD_DENIED');
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(URLS[name], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const body = await response.json().catch(() => null);
    if (body && 'result' in body) { recorded.push({ rpc: name, method, params, result: body.result }); return body.result; }
    if (attempt >= 4) throw new Error(`UNIVERSAL_RPC_UNAVAILABLE ${name} ${method} ${JSON.stringify(body?.error ?? response.status)}`);
    await new Promise(resolve => setTimeout(resolve, 1_500 * (attempt + 1)));
  }
};
const evmRpcs = { 'eip155:8453': client('eip155:8453'), 'eip155:1': client('eip155:1') }, solanaRpc = client('solana');
const NOW = Date.now();
const adapter = createLayerZeroOftAdapter({ evmRpcs, solanaRpc, entropy: () => new Uint8Array(32) });
const token = network => network.ecosystem === 'SOLANA'
  ? { chainId: network.chain, kind: 'TOKEN', address: NORA_BRS.solana.mint, decimals: 6, symbol: 'BRS' }
  : { chainId: network.chain, kind: 'TOKEN', address: NORA_BRS.evm[network.chain], decimals: 6, symbol: 'BRS' };
const subject = network => network.ecosystem === 'SOLANA' ? UNIVERSAL_QUOTE_SUBJECTS.SOLANA : UNIVERSAL_QUOTE_SUBJECTS.EVM;
const request = (source, destination, amount) => ({ source, destination, inputToken: token(source), outputToken: token(destination), amount,
  owner: subject(source), recipient: subject(destination), slippageBps: 50, nowMs: NOW, reviewTtlSeconds: 300 });

/** OpenZeppelin ERC20Upgradeable (ERC-7201) balance slot of `account`; verified below by reading it back through `balanceOf` in the same simulation. */
const ERC20_STORAGE = '52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00';
const balanceSlot = account => '0x' + Buffer.from(keccak_256(Buffer.from(account.slice(2).padStart(64, '0') + ERC20_STORAGE, 'hex'))).toString('hex');
async function simulate(route) {
  const rpc = evmRpcs[route.sourceChain], owner = route.depositor, amount = BigInt(route.inputAmount);
  const overrides = { [owner]: { balance: '0x' + (10n ** 18n).toString(16) }, [route.source.deposit.to]: { stateDiff: { [balanceSlot(owner)]: '0x' + amount.toString(16).padStart(64, '0') } } };
  const result = await rpc('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: overrides, calls: [
    { from: owner, to: route.source.deposit.to, data: '0x70a08231' + owner.slice(2).padStart(64, '0') },
    { from: owner, to: route.source.deposit.to, data: route.source.deposit.data, value: '0x' + BigInt(route.source.deposit.value).toString(16) },
    { from: owner, to: route.source.deposit.to, data: '0x70a08231' + owner.slice(2).padStart(64, '0') }] }], validation: false, traceTransfers: true }, 'latest']);
  const calls = result[0].calls, before = BigInt(calls[0].returnData), after = BigInt(calls[2].returnData);
  if (before !== amount) return { status: 'BALANCE_OVERRIDE_NOT_EFFECTIVE', before: before.toString() };
  const send = calls[1];
  if (BigInt(send.status) !== 1n) return { status: 'SEND_REVERTED', returnData: send.returnData, error: send.error ?? null };
  const effects = assertLayerZeroSourceEffects(route, send.logs, owner);
  return { status: 'SIMULATED_WITH_STATE_OVERRIDES', block: Number(BigInt(result[0].number)), gasUsed: BigInt(send.gasUsed).toString(), ownerDebit: effects.ownerDebit.toString(),
    balanceAfter: after.toString(), messageGuid: effects.guid, logs: send.logs.length };
}

const N = UNIVERSAL_NETWORKS, evidence = { format: 'flofi.nora-brs-oft-preflight.v1', observedAt: new Date(NOW).toISOString(), routes: [] };
for (const [source, destination] of [['base', 'ethereum'], ['ethereum', 'base'], ['base', 'solana'], ['ethereum', 'solana'], ['solana', 'base'], ['solana', 'ethereum']]) {
  for (const amount of ['100000000', '1234567']) {
    const r = request(N[source], N[destination], amount), entry = { source: N[source].chain, destination: N[destination].chain, amount };
    const refusal = adapter.refusal(r);
    if (refusal) { evidence.routes.push({ ...entry, status: 'NOT_EXECUTABLE', code: refusal }); continue; }
    try {
      const route = await adapter.quote(r);
      assertLayerZeroRoute(route);
      const fee = route.fees.find(f => f.kind === 'MESSAGING_FEE');
      entry.quote = { expectedOutput: route.expectedOutput, minimumOutput: route.minimumOutput, messagingFeeWei: fee.amount, sendValueWei: route.source.deposit.value,
        orderData: route.order.orderData, quoteId: route.quote.id, routeCommitment: universalRouteCommitment(route), sendCalldata: route.source.deposit.data };
      entry.simulation = await simulate(route).catch(cause => ({ status: 'SIMULATION_UNAVAILABLE', code: String(cause?.message ?? cause) }));
      entry.status = 'QUOTED';
    } catch (cause) { entry.status = 'REFUSED'; entry.code = String(cause?.message ?? cause); }
    evidence.routes.push(entry);
    console.log(entry.source, '→', entry.destination, amount, entry.status, entry.code ?? entry.quote?.messagingFeeWei ?? '', entry.simulation?.status ?? '');
  }
}
if (output) await writeFile(output, JSON.stringify(evidence, null, 2) + '\n');
if (replayFile) await writeFile(replayFile, JSON.stringify({ format: 'flofi.rpc-replay.v1', observedAt: evidence.observedAt, nowMs: NOW,
  calls: recorded.filter(c => c.method !== 'eth_simulateV1') }) + '\n');

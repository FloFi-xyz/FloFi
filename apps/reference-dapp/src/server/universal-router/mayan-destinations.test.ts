// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MULTICHAIN-COVERAGE-001 (P01): Mayan's direct FAST_MCTP route from Solana USDC to native USDC on Base, Arbitrum One and Ethereum.
 * The quotes are recorded read-only from Mayan's official API (testdata); every destination binds its own Circle domain, USDC, pinned deployments
 * and message bytes. Unsupported pairs (Robinhood Chain, non-USDC assets, EVM sources) are never quoted for execution.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findProgramAddress, publicKeyBytes, supplyTopic } from '@defi-workflow-engine/reference-compiler';
import { UNIVERSAL_NETWORKS, type UniversalNetworkKey, type UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { solanaTestWallet } from './universal.test-harness.ts';
import { isMayanDirectQuote, mayanExecutesPair, normalizeMayanQuote } from './mayan-provider.ts';
import { mayanRouteTerms } from './mayan-execution.ts';
import { assertMayanDeployments, mayanDestination, mayanDirectAttestation, mayanDirectMessage, MAYAN_EVM_DESTINATION_CHAINS, verifyMayanBaseSettlement } from './mayan-cctp.ts';
import type { UniversalQuoteRequest } from './relay-provider.ts';

const SOL_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../testdata/universal/mayan-quote-sol-${name}-direct.json`, import.meta.url), 'utf8')).response;
const DESTINATIONS = [
  { key: 'base', mayan: 'base', chainId: 8453n, domain: 6, usdc: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' },
  { key: 'arbitrum-one', mayan: 'arbitrum', chainId: 42161n, domain: 3, usdc: '0xaf88d065e77c8cc2239327c5edb3a432268e5831' },
  { key: 'ethereum', mayan: 'ethereum', chainId: 1n, domain: 0, usdc: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
] as const;
const usdc = (chainId: string, address: string): UniversalToken => ({ chainId, kind: 'TOKEN', address, decimals: 6, symbol: 'USDC' });
function request(key: UniversalNetworkKey, output: UniversalToken, owner = solanaTestWallet().publicKey): UniversalQuoteRequest {
  return { source: UNIVERSAL_NETWORKS.solana, destination: UNIVERSAL_NETWORKS[key], inputToken: usdc(UNIVERSAL_NETWORKS.solana.chain, SOL_USDC), outputToken: output,
    amount: '20000000', owner, recipient: '0x' + 'ab'.repeat(20), slippageBps: 100, nowMs: Date.parse('2026-12-15T12:00:00Z'), reviewTtlSeconds: 120,
    inputTokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' };
}

describe('Mayan direct FAST_MCTP destinations (P01)', () => {
  it('lists exactly Base, Arbitrum One and Ethereum, each with its Circle domain and native USDC', () => {
    expect([...MAYAN_EVM_DESTINATION_CHAINS].sort()).toEqual(['eip155:1', 'eip155:42161', 'eip155:8453']);
    for (const d of DESTINATIONS) expect(mayanDestination(UNIVERSAL_NETWORKS[d.key].chain)).toMatchObject({ chainId: d.chainId, domain: d.domain, usdc: d.usdc, mayanChain: d.mayan });
    expect(() => mayanDestination('eip155:4663')).toThrow();
  });

  it.each(DESTINATIONS)('$key: the recorded official quote becomes FloFi\'s own route, bound to that destination', d => {
    const network = UNIVERSAL_NETWORKS[d.key], r = request(d.key, usdc(network.chain, d.usdc));
    expect(mayanExecutesPair(r)).toBe(true);
    const raw = fixture(d.mayan === 'base' ? 'base' : d.mayan);
    const direct = raw.quotes.filter((q: Record<string, unknown>) => isMayanDirectQuote(q, r));
    expect(direct).toHaveLength(1);
    const route = normalizeMayanQuote(raw, r, 4242);
    expect(route).toMatchObject({ provider: 'mayan', destinationChain: network.chain, outputToken: { address: d.usdc }, order: { kind: 'MAYAN_FAST_MCTP_V1',
      orderData: { destinationDomain: d.domain }, solver: '0xc1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741' } });
    // `init_bridge_ledger` carries the destination domain (u32 LE at byte 72) and the route re-derives to exactly these bytes.
    expect(Buffer.from(route.source.ecosystem === 'SOLANA' ? route.source.instruction.data.slice(2) : '', 'hex').readUInt32LE(72)).toBe(d.domain);
    const terms = mayanRouteTerms(route);
    expect(terms.destination).toBe(network.chain);
    expect(BigInt(route.minimumOutput)).toBeLessThanOrEqual(BigInt(route.expectedOutput));
    // A route whose output token or domain is another destination's is refused.
    expect(() => mayanRouteTerms({ ...route, outputToken: { ...route.outputToken, address: DESTINATIONS.find(x => x.usdc !== d.usdc)!.usdc } })).toThrow('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    expect(() => mayanRouteTerms({ ...route, order: { ...route.order, orderData: { ...route.order.orderData as object, destinationDomain: (d.domain + 1) % 7 } } }))
      .toThrow('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
  });

  it('never executes a pair it does not support: Robinhood Chain, other assets, the wrong USDC, an EVM source to Solana or to itself', () => {
    const arb = UNIVERSAL_NETWORKS['arbitrum-one'];
    expect(mayanExecutesPair(request('robinhood', usdc(UNIVERSAL_NETWORKS.robinhood.chain, '0x' + '11'.repeat(20))))).toBe(false);
    // Another chain's USDC as the output: the pair may be asked (any output can be an order), but no official quote for it is ever this request's.
    expect(fixture('arbitrum').quotes.some((q: Record<string, unknown>) => isMayanDirectQuote(q, request('arbitrum-one', usdc(arb.chain, DESTINATIONS[0].usdc))))).toBe(false);
    // From Solana USDC, any output is an auction order (the quote decides): executable. BUILD-FLOFI-MULTICHAIN-AUTOMATION-001: another Solana input is
    // a Swift order (native SOL, or a classic SPL mint whose token program was read); a Token-2022 mint, or one whose program is unknown, never is.
    expect(mayanExecutesPair(request('arbitrum-one', { chainId: arb.chain, kind: 'NATIVE', address: null, decimals: 18, symbol: 'ETH' }))).toBe(true);
    const sol = { chainId: UNIVERSAL_NETWORKS.solana.chain, kind: 'NATIVE' as const, address: null, decimals: 9, symbol: 'SOL' };
    expect(mayanExecutesPair({ ...request('arbitrum-one', usdc(arb.chain, DESTINATIONS[1].usdc)), inputToken: sol })).toBe(true);
    const bonk = { chainId: UNIVERSAL_NETWORKS.solana.chain, kind: 'TOKEN' as const, address: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', decimals: 5, symbol: 'BONK' };
    expect(mayanExecutesPair({ ...request('arbitrum-one', usdc(arb.chain, DESTINATIONS[1].usdc)), inputToken: bonk,
      inputTokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' })).toBe(true);
    expect(mayanExecutesPair({ ...request('arbitrum-one', usdc(arb.chain, DESTINATIONS[1].usdc)), inputToken: bonk,
      inputTokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' })).toBe(false);
    expect(mayanExecutesPair({ ...request('arbitrum-one', usdc(arb.chain, DESTINATIONS[1].usdc)), inputToken: bonk, inputTokenProgram: null })).toBe(false);
    // BUILD-FLOFI-MULTICHAIN-COVERAGE-001: EVM → EVM and EVM → Solana execute (mayan-evm.test.ts; the quote decides the mode); EVM → the same chain never does.
    expect(mayanExecutesPair({ ...request('arbitrum-one', usdc(arb.chain, DESTINATIONS[1].usdc)), source: UNIVERSAL_NETWORKS.base,
      inputToken: usdc(UNIVERSAL_NETWORKS.base.chain, DESTINATIONS[0].usdc) })).toBe(true);
    expect(mayanExecutesPair({ ...request('arbitrum-one', usdc(arb.chain, DESTINATIONS[1].usdc)), source: UNIVERSAL_NETWORKS['arbitrum-one'],
      inputToken: usdc(arb.chain, DESTINATIONS[1].usdc) })).toBe(false);
    expect(mayanExecutesPair({ ...request('solana', usdc(UNIVERSAL_NETWORKS.solana.chain, SOL_USDC)), source: UNIVERSAL_NETWORKS.base,
      inputToken: usdc(UNIVERSAL_NETWORKS.base.chain, DESTINATIONS[0].usdc) })).toBe(true);
    expect(mayanExecutesPair({ ...request('robinhood', usdc(UNIVERSAL_NETWORKS.robinhood.chain, '0x' + '11'.repeat(20))), source: UNIVERSAL_NETWORKS.base,
      inputToken: usdc(UNIVERSAL_NETWORKS.base.chain, DESTINATIONS[0].usdc) })).toBe(false);
    // An official quote for another destination is never accepted for this request.
    const r = request('arbitrum-one', usdc(arb.chain, DESTINATIONS[1].usdc));
    expect(fixture('ethereum').quotes.some((q: Record<string, unknown>) => isMayanDirectQuote(q, r))).toBe(false);
  });

  it.each(DESTINATIONS)('$key: the Solana transaction burns to that domain (remote token messenger PDA) and the message must name it', d => {
    const owner = solanaTestWallet().publicKey, chain = UNIVERSAL_NETWORKS[d.key].chain;
    const intent = { owner, messageAccount: solanaTestWallet().publicKey, blockhash: solanaTestWallet().publicKey, recipient: '0x' + 'ab'.repeat(20),
      amount: 1000n, minimum: 990n, redeemFee: 0n, maxFee: 0n, randomKey: 123, destination: chain };
    const remote = findProgramAddress([Buffer.from('remote_token_messenger'), Buffer.from(String(d.domain))], 'CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe');
    expect(Buffer.from(mayanDirectMessage(intent)).includes(Buffer.from(publicKeyBytes(remote)))).toBe(true);
    const key = (s: string) => Buffer.from(publicKeyBytes(s)).toString('hex');
    const ledger = findProgramAddress([Buffer.from('LEDGER_BRIDGE'), publicKeyBytes(owner), Uint8Array.of(123, 0)], 'Gx9rivpS3YR8pBFwMuP6omYqVxunpLvLkNn7ubNyuZZ5');
    const nonce = '42'.repeat(32), mayan = '0'.repeat(24) + 'c1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741';
    const message = (domain: number) => '0x0000000100000005' + domain.toString(16).padStart(8, '0') + nonce + key('CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe') +
      '0'.repeat(24) + '28b5a0e9c621a5badaa536219b3a228c8168cf5d' + mayan + '000007d0000007d000000001' +
      key(SOL_USDC) + mayan + '3e8'.padStart(64, '0') + key(ledger) + '0'.repeat(192) + '01' + '0'.repeat(24) + intent.recipient.slice(2) + '00'.repeat(81);
    const row = (domain: number) => ({ status: 'complete', cctpVersion: 2, message: message(domain), eventNonce: '0x' + nonce, attestation: '0x' + 'ab'.repeat(130) });
    expect(mayanDirectAttestation({ sourceTxHash: 's', messages: [row(d.domain)] }, 's', intent)?.burn).toMatchObject({ destination: chain, messageSender: ledger });
    // The same message addressed to another domain is not this route's.
    expect(() => mayanDirectAttestation({ sourceTxHash: 's', messages: [row(d.domain === 6 ? 3 : 6)] }, 's', intent)).toThrow();
  });

  it.each(DESTINATIONS)('$key: settlement requires that chain, its USDC and a finalized redemption by the pinned FastMCTP', async d => {
    const mayan = '0xc1062b7c5dc8e4b1df9f200fe360cdc0ed6e7741', chain = UNIVERSAL_NETWORKS[d.key].chain;
    const word = (n: number) => n.toString(16).padStart(64, '0'), addr = (a: string) => '0x' + a.slice(2).padStart(64, '0');
    const key = (s: string) => Buffer.from(publicKeyBytes(s)).toString('hex');
    const recipient = '0x' + 'ab'.repeat(20), nonce = '0x' + word(42), messageSender = solanaTestWallet().publicKey;
    const hook = '0x01' + addr(recipient).slice(2) + '00'.repeat(81);
    const burn = { amount: 1000n, minimum: 990n, maxFee: 0n, messageSender, recipient, hook, nonce, destination: chain };
    const body = '00000001' + key(SOL_USDC) + addr(mayan).slice(2) + word(1000) + key(messageSender) + word(0) + word(0) + word(0) + hook.slice(2);
    const hash = '0x' + word(8), blockHash = '0x' + word(9), blockNumber = '0x10', transfer = supplyTopic('Transfer(address,address,uint256)');
    const log = (address: string, topics: string[], data: string) => ({ address, topics, data: '0x' + data, blockHash, blockNumber, transactionHash: hash });
    const logs = [
      log(d.usdc, [transfer, '0x' + word(0), addr(mayan)], word(1000)),
      log('0x28b5a0e9c621a5badaa536219b3a228c8168cf5d', [supplyTopic('MintAndWithdraw(address,uint256,address,uint256)'), addr(mayan), addr(d.usdc)], word(1000) + word(0)),
      log('0x81d40f21f12a8f0e3252bccb954d722d4c464b64', [supplyTopic('MessageReceived(address,uint32,bytes32,bytes32,uint32,bytes)'), addr(mayan), nonce, '0x' + word(2000)],
        word(5) + key('CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe') + word(96) + word(body.length / 2) + body.padEnd(Math.ceil(body.length / 64) * 64, '0')),
      log(d.usdc, [transfer, addr(mayan), addr(recipient)], word(995)),
    ];
    const rpc = (chainId: bigint) => async (method: string) => method === 'eth_chainId' ? '0x' + chainId.toString(16) : method === 'eth_getBlockByNumber'
      ? { number: blockNumber, hash: blockHash, timestamp: '0x123', transactions: [hash] }
      : { status: '0x1', blockHash, blockNumber, transactionHash: hash, to: mayan, logs };
    expect(await verifyMayanBaseSettlement(rpc(d.chainId), burn, hash)).toEqual({ kind: 'DELIVERED', amount: 995n, hash });
    // Another chain's RPC, or the burn read against another destination's USDC, is never this delivery.
    await expect(verifyMayanBaseSettlement(rpc(d.chainId === 1n ? 8453n : 1n), burn, hash)).rejects.toThrow();
    await expect(verifyMayanBaseSettlement(rpc(d.chainId), { ...burn, destination: UNIVERSAL_NETWORKS[DESTINATIONS.find(x => x.key !== d.key)!.key].chain }, hash))
      .rejects.toThrow();
  });

  it('refuses a destination whose deployments do not match their pins, and any chain without pins', async () => {
    const solana = async () => null;
    for (const d of DESTINATIONS)
      await expect(assertMayanDeployments(solana, async method => method === 'eth_chainId' ? '0x' + d.chainId.toString(16) : '0x01', '0x123', 123,
        UNIVERSAL_NETWORKS[d.key].chain)).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
    // The Arbitrum pins on the Base RPC (chain id mismatch) and an unpinned chain both fail closed before any read of code.
    await expect(assertMayanDeployments(solana, async () => '0x2105', '0x123', 123, 'eip155:42161')).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
    await expect(assertMayanDeployments(solana, async () => '0x1293', '0x123', 123, 'eip155:4663')).rejects.toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
  });
});

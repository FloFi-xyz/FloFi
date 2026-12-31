// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-MULTICHAIN-AUTOMATION-001 (P02): Mayan Swift V2 from Solana, against recorded mainnet evidence only
 * (testdata/universal/mayan-swift-2026-12-15.json: a live quote, three fulfilled orders, one refunded order). No network, no wallet, no signature.
 *
 *  - FloFi's order and transaction (random key, order hash, state, `init_order`, and a swap from Mayan's API) are exactly what the official SDK built
 *    from the same quote (testdata/universal/mayan-swift-sdk-parity-2026-12-15.json, generated once with @mayanfinance/swap-sdk 16.2.0).
 *  - FloFi's encoder reproduces a recorded on-chain `init_order` byte for byte, and its hash is the order hash Mayan recorded.
 *  - A recorded fulfilment on Arbitrum One, Base and Ethereum is proven; another order, recipient, chain, minimum or an unsafe block is refused.
 *  - The recorded Solana refund is proven to its owner; another order or owner is refused.
 */
import { newestAsSafe } from '../delivery-credit.ts';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SolanaInstruction } from '@defi-workflow-engine/reference-compiler';
import { UNIVERSAL_NETWORKS, type UniversalToken } from '@defi-workflow-engine/workflow-contracts';
import { isMayanSwiftQuote, normalizeMayanSwiftQuote } from './mayan-provider.ts';
import { createMayanSwiftBuilder, MAYAN_CPI_PROXY, MAYAN_SWIFT_EVM, MAYAN_SWIFT_LOOKUP_TABLE, MAYAN_SWIFT_V2_PROGRAM, mayanSwiftInitInstruction, sameCompiledInstruction,
  mayanSwiftInstructions, mayanSwiftOrderHash, mayanSwiftRouteOrder, mayanSwiftSwap, SWIFT_ORDER_FULFILLED, verifySwiftFulfilment, verifySwiftRefund, type MayanSwiftOrder } from './mayan-swift.ts';
import { solanaFinalizedTransaction } from './solana-chain.ts';
import type { UniversalQuoteRequest } from './relay-provider.ts';

const F = JSON.parse(readFileSync(new URL('../testdata/universal/mayan-swift-2026-12-15.json', import.meta.url), 'utf8'));
const PARITY = JSON.parse(readFileSync(new URL('../testdata/universal/mayan-swift-sdk-parity-2026-12-15.json', import.meta.url), 'utf8'));
type Recorded = { programId: string; data: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[] };
const plain = (ix: SolanaInstruction): Recorded => ({ programId: ix.programId, data: Buffer.from(ix.data).toString('hex'), accounts: ix.accounts.map(a => ({ ...a })) });
/** Mayan's API, answered from the recorded parity response only for exactly the SDK's request. */
const mayanApi = (url: string, answer: unknown) => ({ get: async (asked: string) => { if (asked !== url) throw new Error('UNEXPECTED_URL ' + asked); return structuredClone(answer); } });
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', BASE_USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const OWNER = '3AqML6eJAGrGs6dhSfSVPVuTaVAB9tfKpHUoWWgqyYop', RECIPIENT = '0x' + 'ab'.repeat(20);
const sol = UNIVERSAL_NETWORKS.solana, base = UNIVERSAL_NETWORKS.base;
const token = (chainId: string, address: string, decimals = 6, symbol = 'USDC'): UniversalToken => ({ chainId, kind: 'TOKEN', address, decimals, symbol });
const DEADLINE = Number(F.quote.quotes.find((q: Record<string, unknown>) => q.type === 'SWIFT').deadline64);
function request(patch: Partial<UniversalQuoteRequest> = {}): UniversalQuoteRequest {
  return { source: sol, destination: base, inputToken: token(sol.chain, USDC), outputToken: token(base.chain, BASE_USDC), amount: '100000000', owner: OWNER,
    recipient: RECIPIENT, slippageBps: 100, nowMs: (DEADLINE - 600) * 1000, reviewTtlSeconds: 120, inputTokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', ...patch };
}
const ENTROPY = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
/** A Solana RPC that answers getTransaction from a recorded result, and nothing else. */
const recordedSolana = (results: Record<string, unknown>) => async (method: string, params: readonly unknown[]) => {
  if (method === 'getTransaction') return results[params[0] as string] ?? null;
  if (method === 'getMultipleAccounts') return { context: { slot: 1 }, value: (params[0] as unknown[]).map(() => null) };
  throw new Error('SOLANA_RPC_UNEXPECTED_' + method);
};
/** An EVM RPC for one recorded fulfilment: its chain id, receipt, block (and a safe head at `safe`), and transaction. */
function recordedEvm(order: { receipt: Record<string, string>; block: Record<string, string>; transaction: Record<string, unknown> }, chainId: number, safe?: number) {
  return async (method: string, params: readonly unknown[]) => {
    if (method === 'eth_chainId') return '0x' + chainId.toString(16);
    if (method === 'eth_getTransactionReceipt') return params[0] === order.receipt.transactionHash ? order.receipt : null;
    if (method === 'eth_getTransactionByHash') return params[0] === order.receipt.transactionHash ? order.transaction : null;
    if (method === 'eth_getBlockByNumber' && params[0] === 'safe') return { number: '0x' + (safe ?? Number(order.block.number) + 64).toString(16) };
    if (method === 'eth_getBlockByNumber' && params[0] === order.block.number) return order.block;
    throw new Error('PUBLIC_RPC_UNEXPECTED_' + method);
  };
}

describe('Mayan Swift V2 from Solana: FloFi\'s order is the official SDK\'s', () => {
  it('normalizes the recorded quote into an executable order and builds exactly the SDK\'s transaction (its state, hash and init_order included)', async () => {
    const route = normalizeMayanSwiftQuote({ quotes: F.quote.quotes }, request(), ENTROPY);
    expect(route).toMatchObject({ provider: 'mayan', protocol: 'mayan-swift', minimumOutput: '99945757', expectedOutput: '99945757',
      order: { kind: 'MAYAN_SWIFT_V2', solver: MAYAN_SWIFT_EVM, depository: MAYAN_SWIFT_V2_PROGRAM, deadline: DEADLINE,
        refunds: [{ chainId: sol.chain, recipient: OWNER, currency: USDC }] } });
    const o = mayanSwiftRouteOrder(route);
    // The random key is the quote id and FloFi's 16 bytes of entropy (the SDK's memo); the SDK's init_order (the state is the PDA of the hash) is FloFi's.
    expect(o.randomKey).toBe('7f211874b797dc7ddf288a03fd36e9d7' + hex(ENTROPY));
    const built = await createMayanSwiftBuilder({ http: mayanApi('never', null), api: 'https://price-api.mayan.finance/v3', sdkVersion: '16_2_0' })(o);
    expect(built.lookupTables).toEqual([MAYAN_SWIFT_LOOKUP_TABLE]);
    // The SDK's list starts with its own compute budget; FloFi measures and sets its own.
    expect(built.instructions.map(plain)).toEqual((PARITY.usdcToUsdc.sdkInstructions as Recorded[]).filter(ix => !ix.programId.startsWith('ComputeBudget')));
    const body = mayanSwiftInstructions(built.instructions, mayanSwiftInitInstruction(o), OWNER);
    expect('0x' + hex(body.at(-1)!.data)).toBe(route.source.ecosystem === 'SOLANA' ? route.source.instruction.data : null);
  });

  it('builds a swap input (native SOL → Base ETH) from Mayan\'s swap answer exactly as the SDK does, and refuses an answer the SDK would refuse', async () => {
    const quotes = PARITY.solToEth.quote, deadline = Number(quotes.quotes.find((q: Record<string, unknown>) => q.type === 'SWIFT').deadline64);
    const native = (chainId: string, decimals: number, symbol: string): UniversalToken => ({ chainId, kind: 'NATIVE', address: null, decimals, symbol });
    const route = normalizeMayanSwiftQuote(quotes, request({ inputToken: native(sol.chain, 9, 'SOL'), outputToken: native(base.chain, 18, 'ETH'), amount: '1000000000',
      nowMs: (deadline - 600) * 1000, inputTokenProgram: null }), ENTROPY);
    const o = mayanSwiftRouteOrder(route);
    expect([route.order.orderId, o.stateAccount]).toEqual([PARITY.solToEth.orderId, PARITY.solToEth.stateAccount]);
    const answer = PARITY.solToEth.getSwapResponse;
    const built = await createMayanSwiftBuilder({ http: mayanApi(PARITY.solToEth.getSwapUrl, answer), api: 'https://price-api.mayan.finance/v3', sdkVersion: '16_2_0' })(o);
    expect(built.instructions.slice(0, -1).map(plain)).toEqual((PARITY.solToEth.sdkSwapInstructions as Recorded[]).filter(ix => !ix.programId.startsWith('ComputeBudget')));
    expect(built.lookupTables).toEqual([MAYAN_SWIFT_LOOKUP_TABLE, ...answer.addressLookupTableAddresses]);
    expect(mayanSwiftInstructions(built.instructions, mayanSwiftInitInstruction(o), OWNER).map(ix => ix.programId === MAYAN_CPI_PROXY ? ix.accounts[0]!.pubkey : ix.programId))
      .toEqual(['ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', '11111111111111111111111111111111',
        'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
        'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', MAYAN_SWIFT_V2_PROGRAM]);
    // A swap paying anyone but the order, a setup moving SOL elsewhere, a cleanup closing to someone else, an unknown aggregator: refused.
    const swap = answer.swapInstruction, accounts = swap.accounts as { pubkey: string }[];
    const at = accounts.findIndex(a => a.pubkey === o.stateAccount);
    const elsewhere = { ...swap, accounts: accounts.map((a, i) => i === at ? { ...a, pubkey: OWNER } : a) };
    for (const patched of [{ ...answer, swapInstruction: elsewhere }, { ...answer, swapInstruction: { ...swap, programId: 'BPFLoaderUpgradeab1e11111111111111111111111' } },
      { ...answer, setupInstructions: [{ programId: '11111111111111111111111111111111', accounts: [{ pubkey: OWNER, isSigner: true, isWritable: true },
        { pubkey: RECIPIENT.slice(0, 2) === '0x' ? USDC : RECIPIENT, isSigner: false, isWritable: true }], data: Buffer.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]).toString('base64') }] },
      { ...answer, cleanupInstruction: { ...answer.cleanupInstruction, accounts: answer.cleanupInstruction.accounts.map((a: { pubkey: string }, i: number) => i === 1 ? { ...a, pubkey: USDC } : a) } },
      { ...answer, computeBudgetInstructions: [{ programId: 'ComputeBudget111111111111111111111111111111', accounts: [], data: Buffer.from([3, 0, 0, 0, 0, 0, 0, 0, 1]).toString('base64') }] }])
      expect(() => mayanSwiftSwap(patched, OWNER, o.stateAccount)).toThrow('MAYAN_SWAP_UNAVAILABLE');
  });

  it('refuses anything the order does not commit to: a changed route, another signer, another program, a quote FloFi cannot execute', async () => {
    const route = normalizeMayanSwiftQuote({ quotes: F.quote.quotes }, request(), ENTROPY), o = mayanSwiftRouteOrder(route), init = mayanSwiftInitInstruction(o);
    for (const changed of [{ ...route, recipient: '0x' + 'cd'.repeat(20) }, { ...route, minimumOutput: '99945756' },
      { ...route, order: { ...route.order, orderData: { ...route.order.orderData, amountOutMin: '1' } } },
      { ...route, order: { ...route.order, refunds: [{ chainId: sol.chain, recipient: RECIPIENT, currency: USDC }] } }])
      expect(() => mayanSwiftRouteOrder(changed)).toThrow('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    const other: SolanaInstruction = { programId: MAYAN_CPI_PROXY, data: Uint8Array.from([1]), accounts: [{ pubkey: 'BPFLoaderUpgradeab1e11111111111111111111111', isSigner: false, isWritable: false }] };
    expect(() => mayanSwiftInstructions([other, init], init, OWNER)).toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
    const signer: SolanaInstruction = { programId: MAYAN_CPI_PROXY, data: Uint8Array.from([1]), accounts: [{ pubkey: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', isSigner: false,
      isWritable: false }, { pubkey: USDC, isSigner: true, isWritable: true }] };
    expect(() => mayanSwiftInstructions([signer, init], init, OWNER)).toThrow('UNIVERSAL_ROUTE_SIGNER_INVALID');
    expect(() => mayanSwiftInstructions([init, init], init, OWNER)).toThrow('UNIVERSAL_UNEXPECTED_CONTRACT');
    expect(() => mayanSwiftInstructions([], init, OWNER)).toThrow('UNIVERSAL_ROUTE_TRANSACTION_INVALID');
    const swift = F.quote.quotes.find((q: Record<string, unknown>) => q.type === 'SWIFT');
    // Gasless, a relayer, a referrer, a gas drop, a Token-2022 lock or input, Swift V1, an expired deadline: never a FloFi order.
    for (const patch of [{ gasless: true }, { relayer: OWNER }, { referrerBps: 5 }, { gasDrop: 0.01 }, { swiftInputContractStandard: 'spl2022' }, { swiftVersion: 'V1' },
      { deadline64: String(DEADLINE - 3600) }, { fromToken: { ...swift.fromToken, standard: 'spl2022' } }])
      expect(isMayanSwiftQuote({ ...swift, ...patch }, request())).toBe(false);
    expect(isMayanSwiftQuote(swift, request({ inputTokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' }))).toBe(false);
    // A minimum the owner's slippage does not allow is stated, never executed.
    expect(() => normalizeMayanSwiftQuote({ quotes: [{ ...swift, minAmountOut: 90 }] }, request(), ENTROPY)).toThrow('MAYAN_MINIMUM_BELOW_SLIPPAGE');
  });

  it('reproduces a recorded mainnet order: FloFi\'s init_order is the on-chain instruction, and its hash is the order hash Mayan recorded', async () => {
    const order = F.orders.arbitrumUsdc, signature = order.register.signature as string;
    const t = (await solanaFinalizedTransaction(recordedSolana({ [signature]: order.register.result }), signature))!;
    const onChain = t.instructions.find(ix => ix.programId === MAYAN_CPI_PROXY && ix.accounts[0]?.pubkey === MAYAN_SWIFT_V2_PROGRAM)!;
    const d = Buffer.from(onChain.data), u64 = (at: number) => d.readBigUInt64LE(at), word = (at: number) => d.subarray(at, at + 32).toString('hex');
    const terms: MayanSwiftOrder = { owner: order.explorer.trader, recipient: order.explorer.destAddress, destination: 'eip155:42161', lockedMint: USDC, lockedNative: false,
      lockedDecimals: 6, amount: u64(8), amountInMin: u64(8), tokenOut: word(59), amountOutMin: u64(91), cancelFee: u64(107), refundFee: u64(115), deadline: u64(123),
      auctionMode: d[165]!, protocolBps: d[164]!, randomKey: word(166) };
    const referrer = word(131);
    expect('0x' + terms.randomKey).toBe(order.explorer.orderSalt);
    expect(Number(terms.deadline) * 1000).toBe(Date.parse(order.explorer.deadline));
    const rebuilt = mayanSwiftInitInstruction(terms, referrer);
    expect(hex(rebuilt.data)).toBe(hex(onChain.data));
    // The landed instruction carries each key's merged flags (the trader is both refund address and signing relayer): the comparison the observer uses.
    expect(sameCompiledInstruction(onChain, rebuilt)).toBe(true);
    expect(sameCompiledInstruction(onChain, { ...rebuilt, accounts: rebuilt.accounts.map((a, i) => i === 3 ? { ...a, pubkey: OWNER } : a) })).toBe(false);
    expect(mayanSwiftOrderHash(terms, referrer)).toBe(order.explorer.orderHash);
  });
});

describe('Mayan Swift V2 settlement, proven on chain', () => {
  const minimum = (decimal: string, decimals: number) => BigInt(decimal.replace('.', '') + '0'.repeat(decimals - (decimal.split('.')[1]?.length ?? 0)));
  it('proves recorded fulfilments on Arbitrum One, Base and Ethereum: the pinned contract emitted this order hash and the recipient was credited', async () => {
    for (const [name, chain, chainId] of [['arbitrumUsdc', 'eip155:42161', 42161], ['baseClank', 'eip155:8453', 8453], ['ethereumDrv', 'eip155:1', 1]] as const) {
      const order = F.orders[name], e = order.explorer, hash = order.receipt.transactionHash;
      const fulfilled = order.receipt.logs.find((l: { address: string; topics: string[] }) => l.address === MAYAN_SWIFT_EVM && l.topics[0] === SWIFT_ORDER_FULFILLED);
      expect(fulfilled.data.slice(0, 66)).toBe(e.orderHash);
      const target = { chain, orderHash: e.orderHash, recipient: e.destAddress, token: e.outputContract, minimum: 1n };
      const proof = await verifySwiftFulfilment(recordedEvm(order, chainId), target, hash);
      expect(proof).toMatchObject({ blockNumber: Number(order.block.number), blockHash: order.block.hash, netAmount: BigInt('0x' + fulfilled.data.slice(130)) });
      expect(proof.amount).toBe(proof.netAmount);
    }
    // USDC → USDC on Arbitrum One against the order's own minimum (Mayan's recorded minAmountOut).
    const arb = F.orders.arbitrumUsdc, e = arb.explorer;
    const exact = { chain: 'eip155:42161', orderHash: e.orderHash, recipient: e.destAddress, token: e.outputContract, minimum: minimum(e.minAmountOut, 6) };
    expect((await verifySwiftFulfilment(recordedEvm(arb, 42161), exact, arb.receipt.transactionHash)).amount >= exact.minimum).toBe(true);
  });

  it('refuses another order, recipient, chain or a minimum it did not meet, and waits for a block below the safe head', async () => {
    const arb = F.orders.arbitrumUsdc, e = arb.explorer, hash = arb.receipt.transactionHash;
    const target = { chain: 'eip155:42161', orderHash: e.orderHash, recipient: e.destAddress, token: e.outputContract, minimum: 1n };
    const rpc = recordedEvm(arb, 42161);
    await expect(verifySwiftFulfilment(rpc, { ...target, orderHash: '0x' + '11'.repeat(32) }, hash)).rejects.toThrow('MAYAN_SWIFT_NOT_THIS_ORDER');
    await expect(verifySwiftFulfilment(rpc, { ...target, recipient: '0x' + 'cd'.repeat(20) }, hash)).rejects.toThrow('MAYAN_SWIFT_RECIPIENT_NOT_CREDITED');
    await expect(verifySwiftFulfilment(rpc, { ...target, minimum: 10n ** 12n }, hash)).rejects.toThrow('MAYAN_SWIFT_BELOW_MINIMUM');
    await expect(verifySwiftFulfilment(rpc, { ...target, token: BASE_USDC }, hash)).rejects.toThrow('MAYAN_SWIFT_RECIPIENT_NOT_CREDITED');
    await expect(verifySwiftFulfilment(recordedEvm(arb, 8453), target, hash)).rejects.toThrow('UNIVERSAL_WRONG_CHAIN');
    await expect(verifySwiftFulfilment(recordedEvm(arb, 42161, Number(arb.block.number) - 1), target, hash)).rejects.toThrow('MAYAN_DESTINATION_NOT_FINAL');
    // BUILD-FLOFI-WORKFLOW-FAST-CONTINUATION-001: looked at in the newest block, the same checks prove it, and refuse the same things.
    const newest = newestAsSafe(async (method, params) => method === 'eth_getBlockByNumber' && params[0] === 'latest' ? { number: arb.block.number } : recordedEvm(arb, 42161, 1)(method, params));
    expect(await verifySwiftFulfilment(newest, target, hash)).toMatchObject({ blockNumber: Number(arb.block.number), blockHash: arb.block.hash });
    await expect(verifySwiftFulfilment(newest, { ...target, recipient: '0x' + 'cd'.repeat(20) }, hash)).rejects.toThrow('MAYAN_SWIFT_RECIPIENT_NOT_CREDITED');
    await expect(verifySwiftFulfilment(rpc, target, '0x' + '22'.repeat(32))).rejects.toThrow('MAYAN_DESTINATION_NOT_FINAL');
  });

  it('proves the recorded Solana refund to the order\'s owner, net of Mayan\'s fees, and refuses another order or owner', async () => {
    const order = F.orders.ethereumRefunded, signature = order.refund.signature as string, register = order.register.signature as string;
    const solana = recordedSolana({ [signature]: order.refund.result, [register]: order.register.result });
    // The order's state account is the one its registration created for the Swift program (init_order's fourth account).
    const t = (await solanaFinalizedTransaction(solana, register))!;
    const init = t.instructions.find(ix => ix.programId === MAYAN_CPI_PROXY && ix.accounts[0]?.pubkey === MAYAN_SWIFT_V2_PROGRAM)!;
    const state = init.accounts[3]!.pubkey, owner = order.explorer.trader;
    expect(await verifySwiftRefund(solana, { state, owner, mint: USDC, native: false }, signature)).toMatchObject({ amount: 495_497_421n });
    await expect(verifySwiftRefund(solana, { state: OWNER, owner, mint: USDC, native: false }, signature)).rejects.toThrow('MAYAN_SWIFT_NOT_THIS_ORDER');
    await expect(verifySwiftRefund(solana, { state, owner: OWNER, mint: USDC, native: false }, signature)).rejects.toThrow('MAYAN_SWIFT_RECIPIENT_NOT_CREDITED');
    expect(await verifySwiftRefund(solana, { state, owner, mint: USDC, native: false }, register.slice(0, -1) + '1')).toBeNull();
  });
});

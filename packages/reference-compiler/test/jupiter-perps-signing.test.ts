// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: what FloFi refuses to let the owner sign, and what it accepts back from the wallet. MOCKED: the
 * recorded transcripts are re-keyed to disposable in-memory keys (see `jupiter-perps-replay.ts`) and the registry's API signer is replaced by
 * the test key, so a test can build "API" transactions that differ from the declared operation and sign as the owner. Nothing is sent.
 */
vi.mock('@defi-workflow-engine/action-registry', async importOriginal => {
  const real = await importOriginal<typeof import('@defi-workflow-engine/action-registry')>();
  return { ...real, JUPITER_PERPS_MAINNET: Object.freeze({ ...real.JUPITER_PERPS_MAINNET, apiSigner: 'BixwUT85XuDcFddsvunD6WZi86fHoSSc82Jp9qpf2PH1' }) };
});
import { JUPITER_PERPS_MAINNET as P } from '@defi-workflow-engine/action-registry';
import { prepareJupiterPerpsTransaction, simulateJupiterPerps, verifySignedJupiterPerps } from '../src/jupiter-perps.js';
import { associatedTokenAddress, fromBase64, parseMessageV0, parseTransaction, readU64, serializeMessageV0, serializeSignedTransaction, toBase64, u64Bytes,
  type MessageV0 } from '../src/solana.js';
import { TEST_API_SIGNER, TEST_API_SIGNER_ADDRESS, perpsReplay, perpsScenario, perpsTestWallet, perpsWorkflow, rekeyed, type PerpsCall, type PerpsScenario } from './jupiter-perps-replay.js';

const wallet = perpsTestWallet(), stranger = perpsTestWallet('stranger');
const scenario = (id: string) => rekeyed(perpsScenario(id), wallet.owner);
const simulate = (s: PerpsScenario, calls = s.simulate) => {
  const r = perpsReplay(calls);
  return simulateJupiterPerps({ workflow: perpsWorkflow(s.fields), owner: s.owner, rpc: r.rpc, http: r.http, now: s.now });
};
/** The "API" answers a different message than the declared operation, correctly signed by the (test) API signer. */
const rebuilt = (s: PerpsScenario, path: string, change: (message: MessageV0, keys: string[]) => void): PerpsCall[] => s.simulate.map(c => {
  if (c.port !== 'http' || c.request.path !== path) return c;
  const copy = JSON.parse(JSON.stringify(c)) as Extract<PerpsCall, { port: 'http' }>, body = copy.answer.body as { serializedTxBase64: string };
  const message = parseMessageV0(parseTransaction(fromBase64(body.serializedTxBase64, 2048)).message);
  change(message, message.staticKeys);
  const bytes = serializeMessageV0(message);
  body.serializedTxBase64 = toBase64(serializeSignedTransaction([null, null, TEST_API_SIGNER.signMessage(bytes)], bytes));
  return copy;
});
const hex = (data: Uint8Array) => Buffer.from(data.subarray(0, 8)).toString('hex');
const find = (message: MessageV0, discriminator: string) => message.instructions.find(ix => hex(ix.data) === discriminator)!;
/** The index of a static key, appended (read-only) when the message does not have it: lookup-table indexes shift up with the static keys. */
function staticIndex(message: MessageV0, key: string): number {
  const at = message.staticKeys.indexOf(key), count = message.staticKeys.length;
  if (at >= 0) return at;
  for (const ix of message.instructions) { ix.accounts = ix.accounts.map(i => i >= count ? i + 1 : i); if (ix.programIdIndex >= count) ix.programIdIndex += 1; }
  message.staticKeys.push(key); message.header[2] += 1;
  return count;
}
const replaceKey = (keys: string[], from: string, to: string) => { const at = keys.indexOf(from); if (at < 0) throw new Error('KEY_NOT_STATIC'); keys[at] = to; };

describe('Jupiter Perps: inspection of the API transaction and the owner signature (MOCKED keys)', () => {
  it('the re-keyed transcripts run unchanged for the test owner', async () => {
    expect(P.apiSigner).toBe(TEST_API_SIGNER_ADDRESS);
    for (const id of ['open-long-sol', 'open-short-btc', 'close-short-sol', 'close-long-eth']) {
      const s = scenario(id), review = await simulate(s);
      expect(review).toMatchObject({ owner: wallet.owner, operation: s.fields.operation, market: s.fields.market, side: s.fields.side });
      const untouched = await simulate(s, rebuilt(s, s.fields.operation === 'open' ? P.endpoints.increase : P.endpoints.decrease, () => undefined));
      expect(untouched.commitment).toBe(review.commitment);
    }
  });

  it('refuses an open whose transaction differs from the declared operation, even when the API signed it', async () => {
    const s = scenario('open-short-btc'), I = P.instructions, usdc = associatedTokenAddress(wallet.owner, P.collateral.mint, P.programs.token, P.programs.associatedToken);
    const refuse = (change: (message: MessageV0, keys: string[]) => void, code = 'JUPITER_PERPS_TRANSACTION_INVALID') =>
      expect(simulate(s, rebuilt(s, P.endpoints.increase, change))).rejects.toThrow(code);
    // More collateral than the owner declared.
    await refuse(m => { const ix = find(m, I.instantIncreasePosition); ix.data.set(u64Bytes(readU64(ix.data, 17) + 1n), 17); });
    // The other direction.
    await refuse(m => { const ix = find(m, I.instantIncreasePosition); ix.data[25] = 1; });
    // Another position account, another funding account, another custody.
    await refuse((_, keys) => replaceKey(keys, s.simulate.flatMap(c => c.port === 'http' && c.request.path === P.endpoints.increase ? [(c.answer.body as { positionPubkey: string }).positionPubkey] : [])[0]!,
      stranger.owner));
    await refuse((_, keys) => replaceKey(keys, usdc, associatedTokenAddress(stranger.owner, P.collateral.mint, P.programs.token, P.programs.associatedToken)));
    // An instruction FloFi does not know: a System transfer of the owner's SOL appended to an otherwise untouched transaction.
    await refuse((m, keys) => {
      const system = staticIndex(m, P.programs.system), to = staticIndex(m, stranger.owner);
      expect(keys[system]).toBe(P.programs.system);
      m.instructions.push({ programIdIndex: system, accounts: [0, to], data: Uint8Array.from([2, 0, 0, 0, ...u64Bytes(1_000_000_000n)]) });
    });
    // The same extra account keys without that instruction pass inspection (the replay then has no simulation for the changed bytes).
    await refuse(m => { staticIndex(m, P.programs.system); staticIndex(m, stranger.owner); }, 'REPLAY_MISS_simulateTransaction');
    // A priority fee above the registry ceiling.
    await refuse(m => { const price = m.instructions.find(ix => ix.data.length === 9 && ix.data[0] === 3)!; price.data.set(u64Bytes(1_000_000_000_000n), 1); }, 'JUPITER_PERPS_NETWORK_FEE_ABOVE_LIMIT');
    // A price limit that does not protect the owner (a short sells: the floor must not sit far below the quoted price).
    await refuse(m => { const ix = find(m, I.instantIncreasePosition); ix.data.set(u64Bytes(1n), 26); }, 'JUPITER_PERPS_PRICE_LIMIT_OUTSIDE_SLIPPAGE');
    // A fourth signer.
    await refuse(m => { m.header[0] += 1; });
  });

  it('refuses a long whose in-transaction swap is not the declared input into the owner\'s own account', async () => {
    const s = scenario('open-long-sol'), I = P.instructions;
    const refuse = (change: (message: MessageV0, keys: string[]) => void, code = 'JUPITER_PERPS_TRANSACTION_INVALID') =>
      expect(simulate(s, rebuilt(s, P.endpoints.increase, change))).rejects.toThrow(code);
    await refuse(m => { const ix = find(m, I.instantIncreasePositionPreSwap); ix.data.set(u64Bytes(readU64(ix.data, 8) * 2n), 8); });
    await refuse(m => { m.instructions.splice(m.instructions.indexOf(find(m, I.instantIncreasePositionPreSwap)), 1); });
    // A swap minimum far below the input's value leaves the owner unprotected on chain.
    await refuse(m => { const ix = find(m, I.instantIncreasePositionPreSwap); ix.data.set(u64Bytes(1n), 16); }, 'JUPITER_PERPS_PRE_SWAP_MINIMUM_TOO_LOW');
  });

  it('refuses a close that is partial, or that pays anyone but the owner', async () => {
    const s = scenario('close-long-eth'), I = P.instructions, usdc = associatedTokenAddress(wallet.owner, P.collateral.mint, P.programs.token, P.programs.associatedToken);
    const refuse = (change: (message: MessageV0, keys: string[]) => void, code = 'JUPITER_PERPS_TRANSACTION_INVALID') =>
      expect(simulate(s, rebuilt(s, P.endpoints.decrease, change))).rejects.toThrow(code);
    await refuse(m => { const ix = find(m, I.instantDecreasePosition2); ix.data[33] = 0; });
    await refuse(m => { const ix = find(m, I.instantDecreasePosition2); ix.data.set(u64Bytes(1_000_000n), 16); });
    await refuse((_, keys) => replaceKey(keys, usdc, associatedTokenAddress(stranger.owner, P.collateral.mint, P.programs.token, P.programs.associatedToken)));
    // Without the swap back to USDC the owner would be paid in the collateral token, not what was reviewed.
    await refuse(m => { m.instructions.splice(m.instructions.indexOf(find(m, I.swapWithTokenLedger)), 1); });
  });

  it('accepts from the wallet only the prepared message, signed by the owner, with the API signature untouched', async () => {
    const s = scenario('open-short-btc'), review = await simulate(s), r = perpsReplay(s.prepare);
    const prepared = await prepareJupiterPerpsTransaction({ review, rpc: r.rpc, http: r.http, now: s.now2! });
    const signedBytes = wallet.sign(prepared.transaction), signed = verifySignedJupiterPerps(prepared, wallet.owner, signedBytes);
    const parts = parseTransaction(fromBase64(signed.transaction, 2048));
    // Owner signature in slot 0 (the transaction id), the keeper's slot still empty, the API signature as prepared.
    expect(signed.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
    expect(parts.signatures[1]!.some(Boolean)).toBe(false);
    expect(toBase64(parts.message)).toBe(prepared.message);
    expect(signed.transaction).toBe(signedBytes);
    // Another signer, an unsigned transaction, a replaced API signature, another message.
    expect(() => verifySignedJupiterPerps(prepared, wallet.owner, stranger.sign(prepared.transaction))).toThrow('JUPITER_PERPS_SIGNATURE_INVALID');
    expect(() => verifySignedJupiterPerps(prepared, wallet.owner, prepared.transaction)).toThrow('JUPITER_PERPS_SIGNATURE_INVALID');
    const swapped = toBase64(serializeSignedTransaction([parts.signatures[0]!, null, parts.signatures[0]!], parts.message));
    expect(() => verifySignedJupiterPerps(prepared, wallet.owner, swapped)).toThrow('JUPITER_PERPS_TRANSACTION_CHANGED');
    const other = scenario('open-long-sol'), otherReview = await simulate(other), ro = perpsReplay(other.prepare);
    const otherPrepared = await prepareJupiterPerpsTransaction({ review: otherReview, rpc: ro.rpc, http: ro.http, now: other.now2! });
    expect(() => verifySignedJupiterPerps(prepared, wallet.owner, wallet.sign(otherPrepared.transaction))).toThrow('JUPITER_PERPS_TRANSACTION_CHANGED');
    expect(() => verifySignedJupiterPerps(prepared, wallet.owner, 'not base64')).toThrow('JUPITER_PERPS_TRANSACTION_CHANGED');
  });
});

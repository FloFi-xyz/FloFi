// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-MARKET-CONTEXT-TELEGRAM-001 (P05): a mint's token program is the owner of its account, read on chain (loopback double here). */
import { describe, expect, it } from 'vitest';
import { createMintProgramReader, deploymentMintPrograms } from './market-mint-programs';
import { SPL_TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '../domain/market-token-program';

const A = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', B = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', C = 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm';
const GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const account = (owner: string) => ({ lamports: 1_461_600, owner, data: ['', 'base64'], executable: false, rentEpoch: 0 });

describe('mint program reads', () => {
  it('classifies only the two token programs, in one batched read per call, and remembers them', async () => {
    const calls: { method: string; params: readonly unknown[] }[] = [];
    const rpc = async (method: string, params: readonly unknown[]) => {
      calls.push({ method, params });
      if (method === 'getGenesisHash') return GENESIS;
      const keys = params[0] as string[];
      return { context: { slot: 1 }, value: keys.map(key => key === A ? account(SPL_TOKEN_PROGRAM_ID) : key === B ? account(TOKEN_2022_PROGRAM_ID) : null) };
    };
    const read = createMintProgramReader(() => rpc, { shared: false, genesisHash: GENESIS });
    const first = await read([A, B, C, 'not-a-mint', A]);
    expect([...first]).toEqual([[A, 'SPL_TOKEN'], [B, 'TOKEN_2022']]);
    expect(calls.map(call => call.method)).toEqual(['getGenesisHash', 'getMultipleAccounts']);
    expect(calls[1]!.params[0]).toEqual([A, B, C]);
    // Known mints are not read again; only the unknown one is.
    await read([A, B, C]);
    expect(calls.at(-1)!.params[0]).toEqual([C]);
  });
  it('concludes nothing on the wrong cluster or a failed read, and reads nothing under the browser tests\' market harness', async () => {
    const wrong = createMintProgramReader(() => async method => method === 'getGenesisHash' ? 'other-cluster' : { context: { slot: 1 }, value: [] }, { shared: false, genesisHash: GENESIS });
    expect((await wrong([A])).size).toBe(0);
    const failing = createMintProgramReader(() => async () => { throw new Error('SOLANA_RPC_RATE_LIMITED'); }, { shared: false, genesisHash: GENESIS });
    expect((await failing([A])).size).toBe(0);
    expect((await deploymentMintPrograms({ FLOFI_COINGECKO_HARNESS: 'MOCKED_LOOPBACK_ONLY' })([A])).size).toBe(0);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// BUILD-FLOFI-PRODUCT-RELIABILITY-003 P06: the quote behind a Cloak swap asks Jupiter for the same transaction version and fixed route as every other FloFi request.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SOLANA_MAINNET_TOKENS as T } from '@defi-workflow-engine/action-registry';
import { createMockedSolanaJupiter } from '@defi-workflow-engine/reference-compiler';
import { cloakSwapQuote } from './cloak-quote-action';

vi.mock('../privacy/session', () => ({ currentPrivacyScope: vi.fn(async () => 'scope') }));
const TAKER = 'GkwFnmMDvn3HGMpJpWBg8tgJxr3NxNvg3AXxvXVPbRGJ';
afterEach(() => { vi.unstubAllGlobals(); });

describe('cloakSwapQuote', () => {
  it('names version 0 and a fixed route, and reads the quote it gets', async () => {
    const mock = createMockedSolanaJupiter(), asked: URL[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { asked.push(new URL(url)); return new Response(JSON.stringify(await mock.http(Object.fromEntries(asked.at(-1)!.searchParams)))); }));
    expect(await cloakSwapQuote({ amount: '1000000000', output: 'USDC', taker: TAKER, slippageBps: 50 })).toMatchObject({ ok: true, value: { slippageBps: 50, route: ['MockedAMM'] } });
    expect(asked).toHaveLength(1); expect(Object.fromEntries(asked[0]!.searchParams)).toMatchObject({ transactionVersion: '0', dynamicSwap: 'false', inputMint: T.SOL.mint, outputMint: T.USDC.mint, taker: TAKER });
  });
});

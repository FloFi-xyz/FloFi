// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-009 owner/operator evidence, never part of CI (`*.live.test.ts` is excluded from `pnpm test`): the fixed browser scan, end to
 * end against Solana Mainnet's public Cloak note index and one public tree read, through FloFi's real RPC route handler. A fresh random
 * account is derived in memory (never funded, discarded): no wallet, signature prompt, transaction or private data is involved.
 * Run: FLOFI_CLOAK_LIVE=1 NODE_USE_ENV_PROXY=1 pnpm exec vitest run apps/reference-dapp/src/privacy/recovery.live.test.ts
 */
import { expect, it, vi } from 'vitest';
import * as sdk from '@cloak.dev/sdk';
import { handleCloakRpc } from '../server/cloak-rpc';
import type { CloakAccount, IndexCursorStore } from './account';

const SCOPE = 'L'.repeat(32), ORIGIN = 'https://staging.flofi.test';
vi.mock('./session', () => ({ currentPrivacyScope: async () => SCOPE }));

it.skipIf(process.env.FLOFI_CLOAK_LIVE !== '1')('scans a fresh Mainnet Cloak account to a verified zero balance through the FloFi route', async () => {
  const real = globalThis.fetch;
  vi.stubGlobal('location', { origin: ORIGIN });
  // The browser's same-origin calls run the real handler, which reaches the public RPC as a server (no Origin header).
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url !== ORIGIN + '/api/privacy/solana-rpc') return real(input, init);
    return handleCloakRpc(new Request(url, { ...init, headers: { ...init?.headers, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' } }),
      { scope: async () => SCOPE, fetch: real, env: { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'staging', FLOFI_SESSION_SECRET: SCOPE } });
  });
  const owner = await sdk.deriveUtxoKeypairFromSpendKey(sdk.spendKeyFromSignature('solana', crypto.getRandomValues(new Uint8Array(64))));
  let saved: sdk.NoteIndexCursor | undefined;
  const cursor: IndexCursorStore = { load: async () => saved, save: async value => { saved = value; }, clear: async () => { saved = undefined; } };
  const account = { address: 'W'.repeat(43), accountId: SCOPE, expired: new AbortController().signal, check() {}, touch() {}, indexCursor: cursor,
    keys: () => ({ owner, nk: sdk.getNkFromUtxoPrivateKey(owner.privateKey) }), journal: { isReserved: async () => false },
    vault: { cacheDiscovered: async () => undefined } } as unknown as CloakAccount;
  const { scanAccount } = await import('./recovery');
  const scan = await scanAccount(account);
  expect(scan.amounts).toEqual({ SOL: 0n, USDC: 0n, USDT: 0n });
  expect(scan.notes).toEqual([]);
  expect(scan.diagnostics.items).toBeGreaterThan(0);
  console.info('live Cloak scan', scan.diagnostics);
  const again = await scanAccount(account);
  expect(again.diagnostics.incremental).toBe(true);
  console.info('resumed Cloak scan', again.diagnostics);
}, 300_000);

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P04): where a step of a run is charged FloFi's fee by its own flow, FloFi Wallet keeps it in that flow (a
 * grouped step may carry no fee). The deployed runtimes never charge a run's step alone (`backend/integrated-fee.test.ts`), so only the local one says so.
 */
import { describe, expect, it } from 'vitest';
import { runFacts, runStepCollectsFee } from './workflow-run-surface.ts';

/** Fixture configuration only: collection on, with syntactically valid treasuries (never real ones). */
const COLLECTING = { FLOFI_PLATFORM_FEE_ACCOUNTING_FROM: '2026-11-13T00:00:00.000Z', FLOFI_PLATFORM_FEE_COLLECTION: 'on', FLOFI_PLATFORM_FEE_POLICY_APPROVAL: 'flofi-finance/2026-11',
  FLOFI_PLATFORM_FEE_TREASURY_EVM: '0x52908400098527886E0F7030069857D2E4169EE7', FLOFI_PLATFORM_FEE_TREASURY_SOLANA: '2CERLkG39Jq8zc8FaVkmHjkpsptwQVFMwzvWQgdtmCzb' };
describe('P01, P04: which server charges a run\'s step in its own flow', () => {
  it('only the local services while collection is on; the embedded and remote runtimes, and a server that collects nothing, never', () => {
    expect(runStepCollectsFee(COLLECTING)).toBe(true);
    expect(runStepCollectsFee({ ...COLLECTING, FLOFI_PLATFORM_FEE_COLLECTION: 'off' })).toBe(false);
    expect(runStepCollectsFee({})).toBe(false);
    expect(runStepCollectsFee({ ...COLLECTING, API_BASE_URL: 'https://api.example' })).toBe(false);
    expect(runStepCollectsFee({ ...COLLECTING, FLOFI_RUNTIME: 'embedded', DATABASE_URL: 'postgres://db/x' })).toBe(false);
  });
  it('the plan of a Review and of a run\'s start read the same fact', () => {
    const facts = { enabled: true, code: null, chains: [], bundlerChains: [], solanaNonceAccounts: false };
    expect(runFacts(COLLECTING, facts)).toEqual({ ...facts, stepFee: true });
    expect(runFacts({}, facts)).toBe(facts);
  });
});

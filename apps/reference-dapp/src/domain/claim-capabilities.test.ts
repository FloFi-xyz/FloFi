// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { CLAIMS_OF, POOLS_OF } from '../automations/guardian';
import { portugueseYieldAutomation } from '../i18n/pt-yield-automation';
import { CLAIM_CAPABILITIES, CLAIM_REASON_TEXT, claimNote, claimsOf } from './claim-capabilities';
import { PORTFOLIO_PROTOCOLS } from './portfolio-intent';

describe('what can be claimed, protocol by protocol', () => {
  it('says something of every protocol FloFi reads, once for each thing it pays, with an action or the reason there is none', () => {
    for (const protocol of PORTFOLIO_PROTOCOLS) expect(claimsOf(protocol).length, protocol).toBeGreaterThan(0);
    expect(new Set(CLAIM_CAPABILITIES.map(item => `${item.protocol}:${item.kind}`)).size).toBe(CLAIM_CAPABILITIES.length); for (const item of CLAIM_CAPABILITIES) { expect(item.action === null, item.protocol).toBe(item.why !== null); expect(item.networks.length).toBeGreaterThan(0); }
  });
  it('offers to collect exactly where the engine collects, and to send on exactly where a Guardian does', () => {
    expect(CLAIM_CAPABILITIES.filter(item => item.action).map(item => item.protocol).sort()).toEqual([...POOLS_OF.COLLECT!].sort()); expect(CLAIM_CAPABILITIES.filter(item => item.sentOn).map(item => item.protocol).sort()).toEqual([...POOLS_OF.COLLECT_BRIDGE!].sort());
  });
  it('never calls interest a reward: a lending market has it in the balance, and its rewards apart', () => {
    for (const name of ['Aave V3', 'Kamino Lend', 'Jupiter Lend']) { expect(claimNote(name, 'BALANCE')).toBe(CLAIM_REASON_TEXT.IN_THE_BALANCE); expect(claimsOf(name).every(item => item.action === null)).toBe(true); expect(claimsOf(name).some(item => item.kind === 'FEES')).toBe(false); }
    // What a protocol states can be watched; it is no promise that FloFi claims it.
    for (const name of Object.values(CLAIMS_OF).flat()) expect(claimsOf(name!).some(item => item.kind === 'REWARDS')).toBe(true);
  });
  it('is said in Portuguese too', () => { for (const text of Object.values(CLAIM_REASON_TEXT)) expect(portugueseYieldAutomation[text], text).toBeTruthy(); expect(claimNote('Uniswap V3', 'FEES')).toBeNull(); expect(claimNote('Uniswap V3', 'REWARDS')).toBeNull(); });
});

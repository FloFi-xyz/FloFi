// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeApprove, toHex } from '@defi-workflow-engine/reference-compiler';
import { reviewFixture, reviewOwner, reviewSpender } from '../test-utils/review-fixture';
import { reviewBindingAdopts, useReviewAuthorization } from './review-authorization';
import { reviewApprovalValue } from '../domain/review-presentation';

const f = vi.hoisted(() => ({ stores: {} as Record<string, Record<string, unknown>>, state: undefined as unknown }));
// A minimal hook runner keeps the shell's binding state across wallet events.
vi.mock('react', async original => ({ ...await original<typeof import('react')>(), useState: (initial: unknown) => {
  if (f.state === undefined) f.state = initial;
  return [f.state, (value: unknown) => { f.state = value; }];
} }));
vi.mock('./workflow-store', () => ({ useWorkflow: () => f.stores.workflow }));
vi.mock('./mode-a-store', () => ({ useModeA: () => f.stores.modeA }));
vi.mock('./mode-b-store', () => ({ useModeB: () => f.stores.modeB }));
vi.mock('./composition-store', () => ({ useComposition: () => f.stores.composition }));
vi.mock('./liquidity-store', () => ({ useLiquidity: () => f.stores.liquidity }));
vi.mock('./supply-store', () => ({ useSupply: () => f.stores.supply }));
vi.mock('./lending-store', () => ({ useLending: () => f.stores.lending }));
vi.mock('./router-store', () => ({ useRouter: () => f.stores.router }));
vi.mock('./public-testnet-store', () => ({ usePublicTestnet: () => f.stores.public }));
vi.mock('./jupiter-store', () => ({ useJupiter: () => f.stores.jupiter }));
vi.mock('./solana-liquidity-store', () => ({ useSolanaLiquidity: () => f.stores.solanaPool }));
vi.mock('./solana-composition-store', () => ({ useSolanaComposition: () => ({ record: null, busy: false, error: null, retired: false, recovered: false, executionEnabled: false, signing: false, owner: null, authorized: false }) }));
vi.mock('./universal-router-store', () => ({ useUniversalRouter: () => ({ record: null, busy: false, error: null, retired: false, executionEnabled: false, signing: false, review: () => undefined, execute: () => undefined, observe: () => undefined }) })); // BUILD-CROSSCHAIN-UNIVERSAL-001: idle
vi.mock('./uniswap-liquidity-store', () => ({ useUniswapLiquidity: () => f.stores.uniswapPool }));
// BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the Uniswap position store serves a staged position operation (idle unless a test engages it).
vi.mock('./uniswap-position-store', () => ({ useOptionalUniswapPosition: () => f.stores.uniswapPosition ?? null }));
vi.mock('./robinhood-transfer-store', () => ({ useRobinhoodTransfer: () => f.stores.transfer }));
// BUILD-SOLANA-TRANSFER-UX-001: the Solana transfer runtime is mounted too; none of these workflows is a Solana transfer, so it stays idle.
vi.mock('./solana-transfer-store', () => ({ useSolanaTransfer: () => ({ record: null, busy: false, retired: false, recovered: false, error: null }) }));
// BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Solana lending store is not mounted in this harness (idle: no lending run).
vi.mock('./solana-lending-store', () => ({ useOptionalSolanaLending: () => null }));
vi.mock('./jupiter-perps-store', () => ({ useOptionalJupiterPerps: () => null }));
vi.mock('./across-store', () => ({ useAcross: () => f.stores.across }));
vi.mock('./build009-wallet-store', () => ({ useBuild009Wallet: () => f.stores.wallet }));
vi.mock('./capability-store', () => ({ useExecutionEnvironment: () => f.stores.environment }));
beforeEach(() => {
  f.state = undefined;
  f.stores = Object.fromEntries(['modeA', 'modeB', 'composition', 'liquidity', 'supply', 'lending', 'router', 'public', 'jupiter', 'solanaPool', 'uniswapPool', 'transfer', 'across'].map(key => [key, { record: null, run: null, prepared: null, status: null, info: null, busy: false, retired: false }]));
  f.stores.workflow = { restorationEpoch: 0 };
  f.stores.wallet = { revision: 0, account: reviewOwner, chainId: '0x14a34' };
  f.stores.environment = { walletKind: 'evm', walletEnvironment: 'testnet', walletChain: '0x14a34' };
});
function supply() {
  const fixture = reviewFixture(), asset = fixture.context.assets.USDC.asset;
  if (!('address' in asset)) throw Error('fixture');
  f.stores.supply = { record: { id: 'review-one', authorization: null, attempts: [], verdict: 'PENDING', review: {
    ...fixture, manifest: fixture.manifest, policy: fixture.policy, commitment: 'review-one', asset: asset.address, chain: asset.chainId,
    transactions: [{ to: asset.address, data: toHex(encodeApprove(reviewSpender, 100000000n)) }],
  } }, busy: false, retired: false, review: vi.fn(), execute: vi.fn() };
  return fixture;
}
describe('shared wallet and existing Review capability', () => {
  it('binds owner-bound swap Review to the simulated owner and refuses a quote-only or divergent run', () => {
    const fixture = reviewFixture();
    if (fixture.source.kind !== 'public' || !fixture.source.state.run) throw Error('fixture');
    const saved = fixture.source.state.run;
    const run = { ...saved, quote: { ...saved.quote, chainId: 42161, ownerReview: { account: reviewOwner } } };
    f.stores.public = { run, available: true, busy: false, retired: false, recoveryOnly: false, review: vi.fn() };
    expect(useReviewAuthorization('public').authorization).toMatchObject({ owner: reviewOwner, chain: 'eip155:42161', ready: true });
    Object.assign(run, { divergence: 'TRANSACTION_MISMATCH' });
    expect(useReviewAuthorization('public').authorization.ready).toBe(false);
    Object.assign(run, { divergence: undefined, quote: { ...run.quote, ownerReview: undefined } });
    expect(useReviewAuthorization('public').authorization.ready).toBe(false);
  });
  it('MASTER-003 P05: a Base Review whose network fee was read for a wallet belongs to that wallet; one made without a wallet stays open to the first', () => {
    const fixture = reviewFixture();
    if (fixture.source.kind !== 'public' || !fixture.source.state.run) throw Error('fixture');
    const saved = fixture.source.state.run, on = (fields: object) => { f.stores.public = { run: { ...saved, quote: { ...saved.quote, chainId: 8453, ...fields } }, available: true, busy: false, retired: false, recoveryOnly: false, review: vi.fn() };
      return useReviewAuthorization('public').authorization; };
    expect(on({ networkFee: { owner: reviewOwner, requests: [] } })).toMatchObject({ owner: reviewOwner, chain: 'eip155:8453', ready: true });
    expect(on({})).toMatchObject({ owner: null, ready: true });
  });
  it('review UX5: a 0x Gasless Review lists its Permit2 approval as a token permission (exact, or unlimited), and a native one adds none', () => {
    const fixture = reviewFixture();
    if (fixture.source.kind !== 'public' || !fixture.source.state.run) throw Error('fixture');
    const saved = fixture.source.state.run, USDG = '0x5fc5360d0b2f7ede3b27e8a1d5e3fa6a1be1d168', PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
    const withGas = (gas: object) => ({ ...saved, quote: { ...saved.quote, chainId: 4663, inputToken: USDG, inputSymbol: 'USDG', inputDecimals: 6, gas } });
    const gasless = (approval: object | null) => withGas({ mechanism: 'ZEROX_GASLESS_SWAP', zeroEx: { permit2: PERMIT2, approval } });
    f.stores.public = { run: gasless({ type: 'permit', value: '100000000', unlimited: false }), available: true, busy: false, retired: false, recoveryOnly: false, review: vi.fn() };
    const { authorization } = useReviewAuthorization('public');
    expect(authorization.approvals).toEqual([{ token: USDG, chain: 'eip155:4663', spender: PERMIT2, spenderName: 'Permit2', amount: '100000000', kind: 'exact' }]);
    expect(authorization.tokens).toEqual(expect.arrayContaining([{ address: USDG, chain: 'eip155:4663', symbol: 'USDG', decimals: 6 }]));
    expect(reviewApprovalValue(authorization.approvals[0]!, authorization.tokens, fixture.context)).toMatchObject({ symbol: 'USDG', unlimited: false, value: 'Exactly 100 USDG', spender: 'Permit2' });
    f.state = undefined;
    f.stores.public = { ...f.stores.public, run: gasless({ type: 'permit', value: ((1n << 256n) - 1n).toString(), unlimited: true }) };
    const unlimited = useReviewAuthorization('public').authorization;
    expect(reviewApprovalValue(unlimited.approvals[0]!, unlimited.tokens, fixture.context)).toMatchObject({ unlimited: true, value: 'Unlimited approval', spender: 'Permit2' });
    // Permit2 already allowed (one signature), or a native Review: no gasless permission row.
    for (const run of [gasless(null), withGas({ mechanism: 'NATIVE_WALLET_GAS', zeroEx: null })]) {
      f.state = undefined; f.stores.public = { ...f.stores.public, run };
      expect(useReviewAuthorization('public').authorization.approvals).toEqual([]);
    }
  });
  it('allows Review of a refreshed public quote after a confirmed approval, without reviving the old quote binding', () => {
    const fixture = reviewFixture();
    if (fixture.source.kind !== 'public' || !fixture.source.state.run) throw Error('fixture');
    const saved = structuredClone(fixture.source.state.run);
    const run = { ...saved, reviewedManifestHash: saved.quote.manifestHash };
    f.stores.public = { run, available: true, busy: false, retired: false, recoveryOnly: false, review: vi.fn() };
    expect(useReviewAuthorization('public').authorization.accepted).toBe(true);
    f.stores.wallet!.revision = 1;
    expect(useReviewAuthorization('public').wallet.changed).toBe(true);
    Object.assign(run, { attempts: [{ step: 'approval', state: 'CONFIRMED' }], reviewedManifestHash: null,
      quote: { ...run.quote, manifestHash: '0x' + 'b'.repeat(64) } });
    const fresh = useReviewAuthorization('public');
    expect(fresh.wallet.changed).toBe(false);
    expect(fresh.authorization).toMatchObject({ accepted: false, ready: true });
    Object.assign(run, { attempts: [{ step: 'approval', state: 'UNKNOWN' }] });
    expect(useReviewAuthorization('public').authorization.ready).toBe(false);
    Object.assign(run, { attempts: [{ step: 'approval', state: 'CONFIRMED' }, { step: 'swap', state: 'CONFIRMED' }] });
    expect(useReviewAuthorization('public').authorization.ready).toBe(false);
  });
  it('uses the existing store Review callback, actual wallet and shared environment without exposing Execute', () => {
    supply(); const result = useReviewAuthorization('supply');
    expect(result.authorization.approve).toBe(f.stores.supply!.review);
    expect(result.authorization).not.toHaveProperty('execute'); expect(result.authorization.ready).toBe(true);
    expect(result.wallet).toEqual({ account: reviewOwner, chain: 'eip155:84532', environment: 'testnet', changed: false });
    expect(result.authorization.approvals).toMatchObject([{ amount: '100000000', kind: 'exact', spender: reviewSpender }]);
  });
  it('latches a wallet change across stage navigation and switching back until a fresh simulation binding exists', () => {
    supply(); useReviewAuthorization('supply');
    f.stores.wallet!.account = reviewSpender;
    expect(useReviewAuthorization('supply').wallet).toMatchObject({ account: reviewSpender, changed: true });
    f.stores.wallet!.account = reviewOwner;
    expect(useReviewAuthorization('supply').wallet.changed).toBe(true);
    (f.stores.supply!.record as { id: string }).id = 'fresh-simulation';
    expect(useReviewAuthorization('supply').wallet.changed).toBe(false);
  });
  it('latches a signing-provider change for the same address and chain (MetaMask → Rabby needs a fresh Review)', () => {
    f.stores.wallet!.provider = { key: 'io.metamask', name: 'MetaMask', icon: null };
    supply(); expect(useReviewAuthorization('supply').wallet.changed).toBe(false);
    f.stores.wallet!.provider = { key: 'io.rabby', name: 'Rabby Wallet', icon: null };
    f.stores.wallet!.revision = 1;
    expect(useReviewAuthorization('supply').wallet).toMatchObject({ account: reviewOwner, chain: 'eip155:84532', changed: true });
    f.stores.wallet!.provider = { key: 'io.metamask', name: 'MetaMask', icon: null };
    f.stores.wallet!.revision = 2;
    expect(useReviewAuthorization('supply').wallet.changed).toBe(true);
  });
  it('retires old approval after restoring the identical workflow and requires a fresh simulation', () => {
    supply(); expect(useReviewAuthorization('supply').authorization.ready).toBe(true);
    f.stores.workflow!.restorationEpoch = 1;
    expect(useReviewAuthorization('supply').wallet.changed).toBe(true);
    expect(useReviewAuthorization('supply').authorization.ready).toBe(false);
    (f.stores.supply!.record as { id: string }).id = 'fresh-after-restore';
    expect(useReviewAuthorization('supply').wallet.changed).toBe(false);
    expect(useReviewAuthorization('supply').authorization.ready).toBe(true);
  });
  it('invalidates the old Manifest on a semantic authority transition even when account and network return to the same identity', () => {
    supply(); expect(useReviewAuthorization('supply').authorization.ready).toBe(true);
    f.stores.wallet!.revision = 1;
    expect(useReviewAuthorization('supply').wallet.changed).toBe(true);
    expect(useReviewAuthorization('supply').authorization.ready).toBe(false);
    f.stores.wallet!.revision = 0;
    expect(useReviewAuthorization('supply').authorization.ready).toBe(false);
    (f.stores.supply!.record as { id: string }).id = 'fresh-manifest';
    expect(useReviewAuthorization('supply').authorization.ready).toBe(true);
  });
  it('does not invalidate the active Solana identity because of an inactive EVM revision', () => {
    f.stores.environment = { walletKind: 'solana', walletEnvironment: 'testnet', walletChain: 'solana:devnet' };
    f.stores.jupiter!.session = { account: { address: 'solanaConnectedAccount' }, chain: 'solana:devnet' };
    expect(useReviewAuthorization('unavailable').wallet.changed).toBe(false);
    f.stores.wallet!.revision = 1;
    expect(useReviewAuthorization('unavailable').wallet.changed).toBe(false);
  });
  it('reflects chain changes and never infers Mainnet for an unknown chain', () => {
    supply(); useReviewAuthorization('supply');
    f.stores.wallet!.chainId = '0xa4b1'; f.stores.environment!.walletEnvironment = 'mainnet';
    expect(useReviewAuthorization('supply').wallet).toMatchObject({ chain: 'eip155:42161', environment: 'mainnet', changed: true });
    f.stores.wallet!.chainId = '0xdead'; f.stores.environment!.walletEnvironment = 'unknown';
    expect(useReviewAuthorization('supply').wallet).toMatchObject({ chain: null, environment: 'unknown', changed: true });
  });
  it('uses the connected Solana session and ignores changes to an inactive EVM wallet', () => {
    f.stores.environment = { walletKind: 'solana', walletEnvironment: 'testnet', walletChain: 'solana:devnet' };
    f.stores.jupiter!.session = { account: { address: 'solanaConnectedAccount' }, chain: 'solana:devnet' };
    expect(useReviewAuthorization('unavailable').wallet).toMatchObject({ account: 'solanaConnectedAccount', chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', environment: 'testnet' });
    f.stores.wallet!.chainId = '0x2105';
    expect(useReviewAuthorization('unavailable').wallet.changed).toBe(false);
  });
  it('normalizes a Solana wallet chain while preserving network-change invalidation', () => {
    f.stores.environment = { walletKind: 'solana', walletEnvironment: 'mainnet', walletChain: 'solana:mainnet' };
    f.stores.jupiter!.session = { account: { address: 'solanaConnectedAccount' }, chain: 'solana:mainnet' };
    expect(useReviewAuthorization('unavailable').wallet).toMatchObject({ chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', changed: false });
    f.stores.environment!.walletChain = 'solana:devnet';
    expect(useReviewAuthorization('unavailable').wallet).toMatchObject({ chain: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1', changed: true });
    f.stores.environment!.walletChain = 'solana:mainnet';
    expect(useReviewAuthorization('unavailable').wallet.changed).toBe(true);
    f.stores.environment!.walletChain = 'solana:unknown';
    expect(useReviewAuthorization('unavailable').wallet).toMatchObject({ chain: null, changed: true });
  });
  it('does not infer readiness for a retired Review, busy store or a workflow with no supported Review handler', () => {
    supply(); f.stores.supply!.retired = true; expect(useReviewAuthorization('supply').authorization.ready).toBe(false);
    f.stores.supply!.retired = false; f.stores.supply!.busy = true; expect(useReviewAuthorization('supply').authorization.ready).toBe(false);
    expect(useReviewAuthorization('unavailable').authorization).toMatchObject({ ready: false, approve: null });
  });
});

describe('BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 no false "Wallet changed" while the reviewed wallet restores (P0-10, T19)', () => {
  const owner = '0x' + 'a'.repeat(40), other = '0x' + 'b'.repeat(40), arb = 'eip155:42161';
  const none = { account: null, chain: null, restorationEpoch: 0, adopted: false };
  it('adopts only the Review owner, only from "no wallet", only within the same workflow restoration', () => {
    expect(reviewBindingAdopts(none, { account: owner.toUpperCase().replace('0X', '0x'), chain: arb }, 0, owner, 'evm')).toBe(true);
    expect(reviewBindingAdopts(none, { account: other, chain: arb }, 0, owner, 'evm')).toBe(false);
    expect(reviewBindingAdopts({ ...none, account: owner, chain: arb }, { account: owner, chain: arb }, 0, owner, 'evm')).toBe(false);
    expect(reviewBindingAdopts(none, { account: owner, chain: arb }, 1, owner, 'evm')).toBe(false);
    expect(reviewBindingAdopts(none, { account: owner, chain: arb }, 0, null, 'evm')).toBe(false);
  });
  it('BUILD-FLOFI-E2E-RELIABILITY-001: a Review that binds no owner (Base swap) adopts the first wallet that connects, on its own network only', () => {
    const base = 'eip155:8453';
    expect(reviewBindingAdopts(none, { account: other, chain: base }, 0, null, 'evm', false, base)).toBe(true);
    // Account first, then chain: both steps are adopted, but only onto the Review's network.
    expect(reviewBindingAdopts(none, { account: other, chain: null }, 0, null, 'evm', false, base)).toBe(true);
    expect(reviewBindingAdopts({ ...none, account: other, adopted: true }, { account: other, chain: base }, 0, null, 'evm', false, base)).toBe(true);
    expect(reviewBindingAdopts({ ...none, account: other, adopted: true }, { account: owner, chain: base }, 0, null, 'evm', false, base)).toBe(false);
    expect(reviewBindingAdopts(none, { account: other, chain: arb }, 0, null, 'evm', false, base)).toBe(false);
    // Never once a wallet was bound, never an accepted Review, never across a workflow restoration.
    expect(reviewBindingAdopts({ ...none, account: owner, chain: base }, { account: other, chain: base }, 0, null, 'evm', false, base)).toBe(false);
    expect(reviewBindingAdopts(none, { account: other, chain: base }, 0, null, 'evm', true, base)).toBe(false);
    expect(reviewBindingAdopts(none, { account: other, chain: base }, 1, null, 'evm', false, base)).toBe(false);
  });
  it('an accepted Review never follows a wallet (a reload or another provider needs a fresh Review)', () => {
    expect(reviewBindingAdopts(none, { account: owner, chain: arb }, 0, owner, 'evm', true)).toBe(false);
    expect(reviewBindingAdopts(none, { account: null, chain: null }, 0, owner, 'evm', true)).toBe(false);
  });
  it('tolerates the two-step connect (account, then chain) and wallet-less provider changes, nothing else', () => {
    expect(reviewBindingAdopts(none, { account: null, chain: null }, 0, owner, 'evm')).toBe(true);
    const adopted = { account: owner, chain: null, restorationEpoch: 0, adopted: true };
    expect(reviewBindingAdopts(adopted, { account: owner, chain: arb }, 0, owner, 'evm')).toBe(true);
    expect(reviewBindingAdopts({ ...adopted, chain: arb }, { account: owner, chain: 'eip155:1' }, 0, owner, 'evm')).toBe(false);
    // The owner was already connected (chain still unknown) when the Review appeared: its chain becoming known is not a wallet change.
    expect(reviewBindingAdopts({ ...adopted, adopted: false }, { account: owner, chain: arb }, 0, owner, 'evm')).toBe(true);
    expect(reviewBindingAdopts({ ...adopted, account: other, adopted: false }, { account: other, chain: arb }, 0, owner, 'evm')).toBe(false);
    expect(reviewBindingAdopts(adopted, { account: null, chain: null }, 0, owner, 'evm')).toBe(false);
  });
  it('compares Solana keys exactly', () => {
    const key = '9'.repeat(32) + 'Ab', bound = { ...none, restorationEpoch: 2 };
    expect(reviewBindingAdopts(bound, { account: key, chain: 'solana:mainnet' }, 2, key, 'solana')).toBe(true);
    expect(reviewBindingAdopts(bound, { account: key.toLowerCase(), chain: 'solana:mainnet' }, 2, key, 'solana')).toBe(false);
  });
});

describe('BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a staged Uniswap position operation', () => {
  it('binds the position run\'s own Review (one Position Manager request, no token permission) and its owner, operation, minimums and recipient', () => {
    const owner = reviewOwner.toLowerCase(), review = vi.fn();
    const q = { commitment: '0xpos', operation: 'DECREASE', partBps: 5_000, close: false, chainId: 8453, owner, recipient: owner, liquidityToRemove: '10', slippageBps: 100,
      position: { tokenId: '42' }, minimums: { amount0Min: '990000', amount1Min: '9900' },
      token0: { symbol: 'USDC', address: '0x' + '1'.repeat(40), decimals: 6 }, token1: { symbol: 'cbBTC', address: '0x' + '2'.repeat(40), decimals: 8 },
      calls: [{ step: 'DECREASE', to: '0x' + '3'.repeat(40), data: '0xac9650d8' }] };
    f.stores.uniswapPool = { record: null, busy: false, retired: false, review: vi.fn() };
    f.stores.uniswapPosition = { engaged: true, busy: false, retired: false, review, record: { format: 'flofi.uniswap-position-run.v1', id: 'balp-pos', authorization: null,
      verdict: 'PENDING', attempts: [], review: q } };
    f.stores.wallet = { revision: 0, account: reviewOwner, chainId: '0x2105' };
    const { authorization } = useReviewAuthorization('uniswap-pool');
    expect(authorization).toMatchObject({ key: 'balp-pos:0xpos', owner, chain: 'eip155:8453', ready: true, accepted: false, approvals: [] });
    expect(authorization.approve).toBe(review);
    expect(authorization.limits).toEqual(expect.arrayContaining([{ label: 'Operation', value: 'Remove part of the position\'s liquidity and collect' },
      { label: 'Position', value: '#42' }, { label: 'Minimum principal', value: '0.99 USDC + 0.000099 cbBTC' }, { label: 'Recipient', value: owner }]));
    // A declined request under the current Review is not authorized again as it is (the owner refreshes it first).
    f.state = undefined;
    f.stores.uniswapPosition.record = { ...f.stores.uniswapPosition.record as object, attempts: [{ state: 'CANCELLED', reviewCommitment: '0xpos', transactionHash: null, replacementHash: null }] };
    expect(useReviewAuthorization('uniswap-pool').authorization.ready).toBe(false);
    // Not engaged: the mint store (here without a run) keeps serving the pool node; the position run is not presented.
    f.state = undefined; f.stores.uniswapPosition = { ...f.stores.uniswapPosition, engaged: false };
    expect(useReviewAuthorization('uniswap-pool').authorization.key).toBeNull();
  });
});

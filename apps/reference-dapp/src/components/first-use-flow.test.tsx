// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P02, P03): the owner's browser for an address's first operation paid in its own ETH: FloFi's consent card with its true words before
 * FloFi Wallet is asked anything, then the upgrade and the operation, each re-derived here. An in-process EIP-1193 double (no network).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import { evmWallet } from '../delegation/delegation.test-harness';
import { circleOperationTypedData, circleUpgradeAuthorization } from '../user-funded/circle-facts';
import { firstUseFactsOf, firstUseMaxCost, firstUseOperationOf, type FirstUseFacts } from '../user-funded/first-use-facts';

const page = vi.hoisted(() => ({ log: [] as unknown[], sign: null as null | ((method: string, params: unknown[]) => Promise<unknown>), language: 'EN' }));
vi.mock('../wallet/evm-discovery', () => {
  const provider = { request: async ({ method, params = [] }: { method: string; params?: unknown[] }) => { page.log.push(method); return method === 'eth_chainId' ? '0x1237' : page.sign!(method, params); } };
  return { chosenEvmProvider: () => provider, injected: () => provider, evmWalletIdentity: () => ({ key: 'flofi' }), isFloFiWalletKey: () => true };
});
vi.mock('../wallet/flofi-wallet-channel', async original => ({ ...await original<object>(), bindFloFiSigning: (_t: unknown, context: unknown) => void page.log.push(context) }));
vi.mock('./delegation-browser', () => ({ signWorkflowGrant: async (_a: string, _c: number, typedData: unknown) => { page.log.push('operation'); return page.sign!('typed', [typedData]); } }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (key: string, ...args: string[]) => key.replace(/\{(\d+)\}/g, (_, i: string) => args[Number(i)] ?? '') }) }));
const { signCirclePaidGroup, isCirclePaid, entryPointOfGroup } = await import('./user-funded-browser');
const { circleConsentOffer, circlePaidGroup } = await import('./flofi-wallet-circle-flow');
const { CircleConsentCard } = await import('./circle-consent-card');

const RUN = 'wfr_' + 'a'.repeat(26), BINDING = { flow: 'robinhood-first-use', runId: RUN }, wallet = await evmWallet(), OWNER = wallet.address.toLowerCase();
const gas = { verificationGasLimit: '100000', callGasLimit: '100000', preVerificationGas: '100000', maxFeePerGas: '1500000000', maxPriorityFeePerGas: '1' };
const facts = (patch: Partial<FirstUseFacts> = {}): FirstUseFacts => ({ stage: 'AUTHORIZATION', accountKind: 'SIMPLE_7702_V0_8', entryPoint: erc4337.ENTRY_POINT_V0_8, nonce: '9', gas, maximum: '450000000000000', nativeSpend: '0', deadline: '1800000000',
  callData: erc4337.simple7702CallData([{ target: '0x' + '2'.repeat(40), value: 0n, data: '0xa9059cbb' }]), upgrade: { delegate: erc4337.SIMPLE_7702_ACCOUNT_V0_8, chainId: 4663, nonce: '5' }, preparationId: 'c'.repeat(32), atomicOnly: true,
  plannedStrategy: 'EVM_USER_OPERATION', ...patch });
const artifact = (f: FirstUseFacts, more: object = {}) => ({ kind: 'EVM_USER_OPERATION', chainId: 4663, owner: OWNER, firstUse: f, fee: { payer: OWNER, unit: 'wei', maxCost: f.stage === 'OPERATION' ? firstUseMaxCost(f).toString() : f.maximum }, ...more });
const ok = (prepared: unknown) => ({ ok: true as const, value: { prepared } });
beforeEach(() => { page.log.length = 0; page.sign = async method => method === 'flofi_signAuthorization' ? wallet.signDigest(erc4337.eip7702AuthorizationHash(circleUpgradeAuthorization(facts()))) : '0x' + '5c'.repeat(64) + '1b'; });
/** The server's answers: consent recorded, then the operation built with the authorization and smaller limits. */
function server(change: (f: FirstUseFacts) => FirstUseFacts = f => f) {
  let now = facts();
  return { permit: async () => { throw new Error('NO_PERMIT'); }, firstUse: { runId: RUN, consent: async () => true, recordConsent: async () => ok(artifact(now = facts({ upgrade: { ...now.upgrade, consentedAt: '2026-12-22T12:00:00.000Z' } }))),
    upgrade: async (signature: string) => { const f = change(facts({ stage: 'OPERATION', gas: { ...gas, callGasLimit: '90000' }, upgrade: { ...now.upgrade, signature } }));
      return ok(artifact(f, { typedData: circleOperationTypedData(f, 4663, firstUseOperationOf(f, OWNER)) })); } } };
}

describe('MASTER-002 P03: the consent before a first use paid in ETH', () => {
  it('is always asked while the upgrade is unsigned, and "Not now" signs nothing', async () => {
    expect(isCirclePaid(artifact(facts()))).toBe(false); expect(firstUseFactsOf(artifact(facts()))).not.toBeNull();
    expect(circleConsentOffer(artifact(facts()))).toEqual({ chainId: 4663, upgrade: true, maxFee: '450000000000000', payment: true, eth: true, preparationId: 'c'.repeat(32) });
    const authorize = vi.fn(), decline = vi.fn(async () => ok('declined'));
    expect(await circlePaidGroup({ consent: async () => false, decline, authorize } as never, { prepared: artifact(facts()), feePayer: OWNER })).toEqual(ok('declined'));
    expect(authorize).not.toHaveBeenCalled(); expect(page.log).toEqual([]);
  });
  it('says why, that the fee is in ETH, what stays the same, and that the unused maximum stays as a deposit; on Robinhood Chain, what swaps will need', () => {
    const card = (chainId: number) => renderToStaticMarkup(createElement(CircleConsentCard, { offer: { chainId, upgrade: true, maxFee: '450000000000000', payment: true, eth: true }, network: 'N', onAnswer: () => undefined }));
    for (const words of ['Upgrade this FloFi Wallet address to send this Batch Payment', 'every payment runs in one operation (all of them or none). You pay its network fee in ETH.', 'Your address, balances and control do not change.',
      'The upgrade stays until you replace it.', 'Two signatures follow this first time: the upgrade, then the operation.', 'Network fee, at most 0.00045 ETH, from your ETH', 'is not returned to your balance: it stays as this address&#x27;s deposit in the EntryPoint contract',
      'Choosing Not now signs nothing and sends no payment.']) expect(card(4663)).toContain(words);
    expect(card(4663)).toContain('swaps from this address on Robinhood Chain need ETH'); expect(card(8453)).not.toContain('Robinhood');
    expect(card(4663)).not.toMatch(/Circle|USDC/);
  });
  it('MASTER-003 (P02): in its own transaction, there is no deposit; the upgrade outlives payments that fail, and a fee FloFi cannot fix is an estimate', () => {
    const card = (more: object = {}) => renderToStaticMarkup(createElement(CircleConsentCard, { offer: { chainId: 1, upgrade: true, maxFee: '450000000000000', payment: true, eth: true, transaction: true, ...more }, network: 'N', onAnswer: () => undefined }));
    for (const words of ['Upgrade this FloFi Wallet address to send this Batch Payment', 'every payment runs in one transaction (all of them or none). You pay its network fee in ETH.', 'Your address, balances and control do not change.', 'The upgrade stays until you replace it.',
      'Two signatures follow this first time: the upgrade you agree to here, then the transaction, which FloFi Wallet shows you.', 'If the payments fail on the network, none of them is made, but the upgrade stays.', 'Network fee, at most 0.00045 ETH, from your ETH', 'Choosing Not now signs nothing and sends no payment.']) expect(card()).toContain(words);
    expect(card()).not.toMatch(/Circle|USDC|EntryPoint/);
    const estimate = card({ about: '225000000000000' }); expect(estimate).toContain('About 0.000225 ETH in network fees, from your ETH (up to 0.00045 ETH at today&#x27;s prices)'); expect(estimate).not.toContain('at most');
  });
});

describe('MASTER-002 P02: the upgrade, then the operation', () => {
  it('in that order, each bound to the run\'s own flow, with no permit', async () => {
    const s = server();
    expect(await signCirclePaidGroup(OWNER, artifact(facts()), s.permit, s.firstUse, { runId: RUN })).toMatch(/^0x/);
    expect(page.log.filter(x => x !== 'eth_chainId')).toEqual([BINDING, BINDING, 'flofi_signAuthorization', BINDING, 'operation']);
    expect(entryPointOfGroup({ entryPoint: erc4337.ENTRY_POINT_V0_8 })).toBe(erc4337.ENTRY_POINT_V0_8);
  });
  it('declined, another preparation, another maximum, or a fee shown that is not the operation\'s: nothing more is signed', async () => {
    const run = (s: ReturnType<typeof server>, p: object = artifact(facts())) => signCirclePaidGroup(OWNER, p as Record<string, unknown>, s.permit, s.firstUse, { runId: RUN });
    const no = server(); await expect(run({ ...no, firstUse: { ...no.firstUse, consent: async () => false } })).rejects.toThrow('CIRCLE_UPGRADE_DECLINED');
    expect(page.log).toEqual([]);
    await expect(run(server(f => ({ ...f, preparationId: 'd'.repeat(32) })))).rejects.toThrow('CIRCLE_CONSENT_OUTDATED');
    await expect(run(server(f => ({ ...f, maximum: '460000000000000' })))).rejects.toThrow('CIRCLE_CONSENT_OUTDATED');
    const s = server(), signed = facts({ stage: 'OPERATION', upgrade: { ...facts().upgrade, consentedAt: '2026-12-22T12:00:00.000Z', signature: '0x' + '1'.repeat(130) } });
    for (const p of [artifact(signed), artifact(signed, { typedData: circleOperationTypedData(signed, 4663, firstUseOperationOf(signed, OWNER)), fee: { unit: 'wei', maxCost: '1' } })]) await expect(run(s, p)).rejects.toThrow('CIRCLE_PERMIT_MISMATCH');
    expect(page.log).not.toContain('operation');
  });
});

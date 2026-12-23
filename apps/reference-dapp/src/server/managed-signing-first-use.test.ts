// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P02, P03): the server gate in front of FloFi Wallet's two signatures of an address's first operation paid in its own ETH: the upgrade
 * only after the owner's recorded consent, then exactly the operation re-derived from the run, each once per preparation; and the cancellation of such an
 * operation on EntryPoint v0.8, Robinhood Chain included. MOCKED loopback doubles; nothing is signed by a managed wallet here.
 */
import { describe, expect, it } from 'vitest';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import { ROBINHOOD_MAINNET_SWAP } from '../domain/public-testnet-swap.ts';
import { guarded } from '../delegation/chains.ts';
import { evmWallet } from '../delegation/delegation.test-harness.ts';
import { createEvmDouble } from '../delegation/harness/evm-double.ts';
import { createCircleDouble } from '../delegation/harness/circle-double.ts';
import { requirementOf } from '../delegation/steps.ts';
import { composeWorkflow } from '../engine/strategy-engine';
import { consentCircleUpgrade } from '../user-funded/circle-gas.ts';
import { circleUpgradeAuthorization } from '../user-funded/circle-facts.ts';
import { finalizeFirstUseAuthorization } from '../user-funded/first-use.ts';
import { firstUseFactsOf } from '../user-funded/first-use-facts.ts';
import { prepareGroup, type Prepared, type UserFundedDeps } from '../user-funded/groups.ts';
import { circleSigningContext, firstUseSigningContext, isWorkflowGroupFlow, OPERATION_REVOKE_GAS, operationRevokeSigningContext, type SigningContext } from '../wallet/flofi-signing.ts';
import { parseSigningRequest, resolveManagedSigning, type CircleSigningRun, type ManagedSigningDeps } from './managed-signing.ts';

const NOW = new Date('2026-12-22T12:00:00Z'), CHAIN = 'eip155:4663', RUN = 'wfr_' + 'a'.repeat(26), USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', NO_MATCH = { ok: false, code: 'FLOFI_WALLET_NO_MATCHING_REVIEW' };
const R = ['2', '3'].map(x => '0x' + x.repeat(40)), CONTEXT = firstUseSigningContext(RUN, 4663)!;
type Group = CircleSigningRun['groups'][number];
const value = <T,>(r: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string }): T => { if (!r.ok) throw new Error(r.code); return r.value; };

async function first() {
  const evm = createEvmDouble(4663, () => Math.floor(NOW.getTime() / 1000), { profile: { ...ROBINHOOD_MAINNET_SWAP, usdc: USDG } }), double = createCircleDouble(evm, { chainId: 4663, withoutCircle: true });
  const wallet = await evmWallet(), owner = wallet.address.toLowerCase();
  evm.control.fundNative(owner, 10n ** 18n); evm.control.fundToken(owner, USDG, 50_000_000n); evm.control.setNonce(owner, 5n);
  for (const pinned of [erc4337.ENTRY_POINT_V0_8, erc4337.SIMPLE_7702_ACCOUNT_V0_8]) evm.control.setCode(pinned, '0x6080');
  const deps: UserFundedDeps = { chains: [CHAIN], evm: () => guarded(CHAIN, 'read', 'MOCKED', double.rpc), bundler: () => double.bundler, solana: null, jupiter: null, now: () => NOW };
  const composed = composeWorkflow({ action: 'batch_payment', network: 'robinhood', asset: 'USDG', recipients: R.map((recipient, i) => ({ recipient, amount: String(i + 1) })) });
  if (!composed.ok) throw new Error(composed.code);
  const { prepared, validUntil } = value(await prepareGroup(deps, composed, value(requirementOf(composed)), { runId: RUN, groupIndex: 0, strategy: 'EVM_USER_OPERATION', chain: CHAIN, feePayer: owner, stepFrom: 0, stepTo: 1, wallet: 'FLOFI_WALLET' }));
  const consented = value(consentCircleUpgrade(prepared, NOW)) as Prepared, tuple = circleUpgradeAuthorization(firstUseFactsOf(consented)!);
  const operation = value(await finalizeFirstUseAuthorization(deps, consented, await wallet.signDigest(erc4337.eip7702AuthorizationHash(tuple)))) as Prepared;
  const gate = (p: unknown, more: { group?: object; run?: object; pending?: bigint; managed?: boolean; now?: number } = {}): ManagedSigningDeps => ({
    load: async () => ({ run: { runId: RUN, mode: 'USER_FUNDED', state: 'RUNNING', currentStep: 0, strategy: composed.strategy, workflowHash: composed.workflowHash, ...more.run },
      groups: [{ groupIndex: 0, chain: CHAIN, feePayer: owner, strategy: 'EVM_USER_OPERATION', state: 'PREPARED', stepFrom: 0, stepTo: 1, validUntil, prepared: p, authorization: null, ...more.group } as Group] }),
    managed: (ecosystem, address) => more.managed !== false && ecosystem === 'evm' && address === owner, pendingNonce: async () => more.pending ?? 5n, fees: async () => ({ maxFeePerGas: 10n ** 9n, maxPriorityFeePerGas: 1n }),
    now: () => more.now ?? NOW.getTime() });
  const authorize = (deps2: ManagedSigningDeps, patch: object = {}, context: SigningContext = CONTEXT) => {
    const p = parseSigningRequest({ op: 'evm_sign_authorization', address: owner, authorization: { chainId: 4663, contractAddress: tuple.address, nonce: tuple.nonce.toString(), ...patch }, signing: context })!;
    return resolveManagedSigning(p.context, p.request, deps2);
  };
  const sign = (deps2: ManagedSigningDeps, typedData: unknown = operation.typedData, context: SigningContext = CONTEXT) => {
    const p = parseSigningRequest({ op: 'evm_sign_typed_data', address: owner, typedData: JSON.parse(JSON.stringify(typedData)), signing: context })!;
    return resolveManagedSigning(p.context, p.request, deps2);
  };
  return { owner, prepared, consented, operation, gate, authorize, sign, validUntil, facts: firstUseFactsOf(consented)! };
}
const said = (r: Awaited<ReturnType<typeof resolveManagedSigning>>) => Object.fromEntries(value(r).summary.lines.map(l => [l.label, l.value]));

describe('MASTER-002 P03: FloFi Wallet signs an address\'s first operation paid in ETH', () => {
  it('the upgrade: only after the recorded consent, only the recorded tuple, only while its number is the next one', async () => {
    const f = await first();
    expect(await f.authorize(f.gate(f.prepared))).toEqual({ ok: false, code: 'FLOFI_WALLET_UPGRADE_CONSENT_REQUIRED' });
    const r = await f.authorize(f.gate(f.consented));
    expect(value(r)).toMatchObject({ attempt: `robinhood-first-use:${RUN}:g0:${f.facts.preparationId}:authorization:5`, owner: f.owner, authorization: { digest: erc4337.eip7702AuthorizationHash(circleUpgradeAuthorization(f.facts)) } });
    expect(said(r)).toMatchObject({ Why: 'So every payment runs in one operation: all of them or none', 'What stays the same': 'Your address, balances and control',
      'Network fee': expect.stringMatching(/^At most 0\.\d+ ETH, from your ETH; what it does not use stays as this address's deposit in the EntryPoint$/) });
    for (const patch of [{ nonce: '6' }, { chainId: 8453 }, { contractAddress: '0x' + '12'.repeat(20) }]) expect((await f.authorize(f.gate(f.consented), patch)).ok, JSON.stringify(patch)).toBe(false);
    expect(await f.authorize(f.gate(f.consented, { pending: 6n }))).toEqual({ ok: false, code: 'FLOFI_WALLET_NONCE_MISMATCH' });
    // Signed once: the operation stage has no authorization left to give.
    expect(await f.authorize(f.gate(f.operation))).toEqual(NO_MATCH);
  });
  it('the operation: exactly the one of the run, said with every payment and its final maximum in ETH', async () => {
    const f = await first(), r = await f.sign(f.gate(f.operation)), lines = said(r);
    expect(value(r)).toMatchObject({ attempt: `robinhood-first-use:${RUN}:g0:${f.facts.preparationId}:operation:${String(f.operation.userOpHash)}`, typedData: { kind: 'operation' }, summary: { network: 'Robinhood Chain', chain: CHAIN } });
    expect(lines).toMatchObject({ Payments: '2 on Robinhood Chain in one operation: all of them or none', 'You send': '3 USDG', Account: 'Upgraded to a smart account in this operation' });
    expect(lines['Payment 1']).toContain('1 USDG to 0x2222'); expect(lines['Network fee']).toMatch(/ETH, from your ETH/);
    expect(JSON.stringify(lines)).not.toMatch(/Circle|USDC/);
    const other = JSON.parse(JSON.stringify(f.operation.typedData)) as { message: Record<string, unknown> }; other.message.nonce = '1';
    expect((await f.sign(f.gate(f.operation), other)).ok).toBe(false);
    expect(await f.sign(f.gate(f.consented))).toEqual(NO_MATCH);
  });
  it('never under Circle\'s flow or another network\'s, nor for another run state, wallet or time', async () => {
    const f = await first();
    for (const flow of ['base-circle-gas', 'base-first-use', 'robinhood-wallet-batch', 'robinhood-operation-revoke']) expect((await f.sign(f.gate(f.operation), undefined, { flow, runId: RUN })).ok, flow).toBe(false);
    expect(circleSigningContext(RUN, 4663)).toBeNull();
    for (const more of [{ run: { state: 'HALTED' } }, { run: { currentStep: 2 } }, { run: { runId: 'wfr_' + 'b'.repeat(26) } }, { group: { state: 'AUTHORIZED' } }, { group: { feePayer: R[0] } }, { managed: false }]) expect(await f.sign(f.gate(f.operation, more)), JSON.stringify(more)).toEqual(NO_MATCH);
    expect(await f.sign(f.gate(f.operation, { now: f.validUntil.getTime() }))).toEqual({ ok: false, code: 'FLOFI_WALLET_REVIEW_EXPIRED' });
    // A stored payment that is not the operation's own bytes is never signed.
    const p = f.operation as unknown as { group: { calls: { kind: string; amount?: string }[] } };
    expect(await f.sign(f.gate({ ...p, group: { ...p.group, calls: p.group.calls.map(c => c.kind === 'ERC20_TRANSFER' ? { ...c, amount: '1' } : c) } }))).toEqual(NO_MATCH);
  });
  it('a signed operation FloFi never relayed is cancelled on its own EntryPoint, on Robinhood Chain too', async () => {
    const f = await first(), context = operationRevokeSigningContext(RUN, 4663)!, data = erc4337.incrementNonceCall(erc4337.nonceKeyOf(`${RUN}:g0`)), quantity = (v: bigint) => '0x' + v.toString(16);
    const ask = (to: string) => { const p = parseSigningRequest({ op: 'evm_sign_transaction', address: f.owner, signing: context, tx: { from: f.owner, to, value: '0x0', data, chainId: '0x1237', nonce: '0x5', gas: quantity(OPERATION_REVOKE_GAS[4663]!),
      maxFeePerGas: quantity(10n ** 9n), maxPriorityFeePerGas: '0x1' } })!; return resolveManagedSigning(p.context, p.request, f.gate(f.operation, { run: { state: 'CANCELLED' }, group: { state: 'SKIPPED', authorization: { signature: '0x1' } } })); };
    expect(said(await ask(erc4337.ENTRY_POINT_V0_8))).toMatchObject({ 'Funds moved': 'None', Contract: `EntryPoint ${erc4337.ENTRY_POINT_V0_8}` });
    expect(await ask(erc4337.ENTRY_POINT_V0_7)).toEqual(NO_MATCH);
  });
  it('the binding exists on the four mainnets, as a workflow group\'s', () => {
    expect([8453, 42161, 1, 4663].map(id => firstUseSigningContext(RUN, id)?.flow)).toEqual(['base-first-use', 'arbitrum-first-use', 'ethereum-first-use', 'robinhood-first-use']);
    expect(firstUseSigningContext(RUN, 10)).toBeNull(); expect(isWorkflowGroupFlow('robinhood-first-use')).toBe(true);
  });
});

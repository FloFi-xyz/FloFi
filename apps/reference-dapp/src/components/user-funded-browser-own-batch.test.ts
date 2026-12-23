// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01, P06): the owner's browser and FloFi Wallet's own batch. FloFi Wallet is asked what it can do like any other wallet; its batch is
 * bound to the run right before the one request, and only a refusal known to be before any send is told as "nothing was sent". An in-process
 * EIP-1193 double (no network, no key).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { erc4337 } from '@defi-workflow-engine/reference-compiler';
import { OWN_BATCH_CAPABILITY } from '../user-funded/own-batch';

const wallet = vi.hoisted(() => ({ answers: {} as Record<string, (params: unknown[]) => unknown>, log: [] as unknown[][], flofi: true }));
vi.mock('../wallet/evm-discovery', () => {
  const provider = { request: async ({ method, params = [] }: { method: string; params?: unknown[] }) => {
    wallet.log.push([method, params]);
    const answer = wallet.answers[method];
    if (!answer) throw Object.assign(new Error('Method not supported'), { code: 4200 });
    return answer(params);
  } };
  return { chosenEvmProvider: () => provider, injected: () => provider, evmWalletIdentity: () => ({ key: wallet.flofi ? 'flofi' : 'io.metamask' }), isFloFiWalletKey: () => wallet.flofi };
});
vi.mock('../wallet/flofi-wallet-channel', async original => ({ ...await original<object>(), bindFloFiSigning: (_target: unknown, context: unknown) => void wallet.log.push(['bind', context]) }));
const { sendOwnBatch, walletProfile } = await import('./user-funded-browser');

const OWNER = '0x' + 'ab'.repeat(20), RUN = 'wfr_' + 'a'.repeat(26), ID = '0x' + 'd'.repeat(64);
const self = { accountKind: 'SIMPLE_7702_V0_8', delegate: erc4337.SIMPLE_7702_ACCOUNT_V0_8.toLowerCase(), nonce: '7', gas: '200000', maxFeePerGas: '2', maxPriorityFeePerGas: '1', preparationId: 'a'.repeat(32) };
const request = { version: '2.0.0', id: ID, chainId: '0x2105', from: OWNER, atomicRequired: true, calls: [{ to: '0x' + '2'.repeat(40), value: '0x0', data: '0xa9059cbb' }] };
const prepared = { kind: 'EVM_WALLET_BATCH', chainId: 8453, owner: OWNER, request, self };
const error = (code: number, message: string) => () => { throw Object.assign(new Error(message), { code }); };
beforeEach(() => { wallet.log.length = 0; wallet.flofi = true; wallet.answers = { eth_chainId: () => '0x2105', eth_accounts: () => [OWNER], wallet_sendCalls: () => ({ id: ID }) }; });

describe('MASTER-002 P06: what FloFi Wallet can do is asked of FloFi Wallet', () => {
  it('its own answer per network; a word it never says is ignored; no answer is unknown', async () => {
    wallet.answers.wallet_getCapabilities = () => ({ '0x2105': { atomic: { status: 'supported' } }, '0x1': { atomic: { status: 'unsupported' } }, '0xa4b1': { atomic: { status: 'ready' } } });
    expect((await walletProfile(OWNER, ['eip155:8453', 'eip155:1', 'eip155:42161', 'eip155:4663'], false)).eip155).toEqual({ wallet: 'FLOFI_WALLET', atomic: { 'eip155:8453': 'supported', 'eip155:1': 'unsupported' }, typedData: true });
    wallet.answers.wallet_getCapabilities = error(4100, 'FLOFI_WALLET_NETWORK_READ_FAILED');
    expect((await walletProfile(OWNER, ['eip155:8453'], false)).eip155).toEqual({ wallet: 'FLOFI_WALLET', atomic: {}, typedData: true });
  });
});

describe('MASTER-002 P01: the owner confirms FloFi Wallet\'s own batch', () => {
  it('bound to its run, then exactly the prepared request with the reviewed words beside it, once', async () => {
    expect(await sendOwnBatch(prepared, { runId: RUN })).toBe('SENT');
    expect(wallet.log).toEqual([['eth_chainId', []], ['eth_accounts', []], ['bind', { flow: 'base-wallet-batch', runId: RUN }],
      ['wallet_sendCalls', [{ ...request, capabilities: { [OWN_BATCH_CAPABILITY]: self } }]]]);
  });
  it('nothing is asked of another wallet, account or network, or without the run', async () => {
    const asked = () => wallet.log.some(([method]) => method === 'wallet_sendCalls' || method === 'bind');
    wallet.flofi = false; await expect(sendOwnBatch(prepared, { runId: RUN })).rejects.toThrow('WALLET_ACCOUNT_MISMATCH');
    wallet.flofi = true; await expect(sendOwnBatch(prepared, undefined)).rejects.toThrow('WALLET_ACCOUNT_MISMATCH');
    await expect(sendOwnBatch({ ...prepared, self: undefined }, { runId: RUN })).rejects.toThrow('WALLET_ACCOUNT_MISMATCH');
    wallet.answers.eth_accounts = () => ['0x' + '9'.repeat(40)]; await expect(sendOwnBatch(prepared, { runId: RUN })).rejects.toThrow('WALLET_ACCOUNT_MISMATCH');
    wallet.answers.eth_chainId = () => '0x1'; wallet.answers.wallet_switchEthereumChain = () => null;
    await expect(sendOwnBatch(prepared, { runId: RUN })).rejects.toThrow('WALLET_WRONG_NETWORK');
    expect(asked()).toBe(false);
  });
  it('a cancel and FloFi Wallet\'s own refusal keep their words; anything else is to be read from the run', async () => {
    for (const [code, message, thrown] of [[4001, 'FLOFI_WALLET_REJECTED', 'FLOFI_WALLET_REJECTED'], [4100, 'FLOFI_WALLET_BATCH_NOT_RECORDED', 'FLOFI_WALLET_BATCH_NOT_RECORDED'], [4100, 'FLOFI_WALLET_NONCE_MISMATCH', 'FLOFI_WALLET_NONCE_MISMATCH']] as const) {
      wallet.answers.wallet_sendCalls = error(code, message);
      await expect(sendOwnBatch(prepared, { runId: RUN })).rejects.toThrow(thrown);
    }
    for (const [code, message] of [[-32000, 'FLOFI_WALLET_SUBMISSION_UNKNOWN'], [5720, 'FLOFI_WALLET_ALREADY_SIGNED'], [-32603, 'x']] as const) {
      wallet.answers.wallet_sendCalls = error(code, message);
      expect(await sendOwnBatch(prepared, { runId: RUN })).toBe('CHECK');
    }
  });
});

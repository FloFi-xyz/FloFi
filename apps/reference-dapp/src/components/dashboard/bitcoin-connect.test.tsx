// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-BITCOIN-WALLET-005 (P01/P02): UniSat, Xverse and Leather through their documented providers, each a double here: which address each gives, what each
 * is asked to sign, and that another account, another network, a Taproot address kept for Ordinals or a shared vault never signs for the reviewed address.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bitcoinConnector, BITCOIN_CONNECTOR_LIST, holdsAddress, signWith, walletCode, type BitcoinConnectorId } from './bitcoin-connectors';

const server = vi.hoisted(() => ({ begin: vi.fn(), finish: vi.fn() }));
vi.mock('../../app/account-action', () => ({ beginBitcoinWalletConnection: server.begin, finishBitcoinWalletConnection: server.finish, bitcoinWalletList: vi.fn() }));
vi.mock('../../i18n/locale', () => ({ useLocale: () => ({ language: 'EN', t: (text: string) => text }) }));
const { connectExternal } = await import('./bitcoin-connect');

const A = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu', B = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', NESTED = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', ORDINALS = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const KEY = '02' + 'ab'.repeat(32), PSBT = '70736274ff01', INPUTS = [{ index: 0, address: A }, { index: 1, address: A }];
type State = { address: string; network: string };
let state: State, asked: { method: string; params: unknown }[];
/** The three wallets installed, all on one account that a test can switch. */
function install(over: Partial<Record<'unisat' | 'xverse' | 'leather', Record<string, (params: unknown) => unknown>>> = {}) {
  asked = [];
  const rpc = (handlers: Record<string, (params: unknown) => unknown>, extra: Record<string, (params: unknown) => unknown> = {}) => ({ request: async (method: string, params: unknown) => {
    asked.push({ method, params }); const answer = ({ ...handlers, ...extra })[method]; if (!answer) throw { error: { code: -32601 } }; return { jsonrpc: '2.0', id: '1', result: answer(params) }; } });
  const account = () => ({ addresses: [{ purpose: 'ordinals', address: ORDINALS, publicKey: 'cd'.repeat(32) }, { purpose: 'payment', address: state.address, publicKey: KEY, network: state.network }], network: { bitcoin: { name: state.network } } });
  vi.stubGlobal('window', {
    unisat: { getChain: async () => ({ enum: state.network === 'Mainnet' ? 'BITCOIN_MAINNET' : 'BITCOIN_TESTNET' }), requestAccounts: async () => [state.address], getAccounts: async () => [state.address], getPublicKey: async () => KEY,
      signMessage: async (message: string) => { asked.push({ method: 'signMessage', params: message }); return 'proof'; }, signPsbt: async (...params: unknown[]) => { asked.push({ method: 'signPsbt', params }); return 'signed'; } },
    XverseProviders: { BitcoinProvider: rpc({ wallet_connect: account, wallet_getAccount: account, signMessage: () => ({ signature: 'proof', address: state.address }), signPsbt: () => ({ psbt: 'signed' }) }, over.xverse) },
    LeatherProvider: rpc({ getAddresses: () => ({ addresses: [{ symbol: 'BTC', type: 'p2tr', address: ORDINALS, publicKey: KEY }, { symbol: 'BTC', type: 'p2wpkh', address: state.address, publicKey: KEY }, { symbol: 'STX', address: 'SP1' }] }),
      signMessage: () => ({ signature: 'proof', address: state.address }), signPsbt: () => ({ hex: 'signed' }) }, over.leather) });
}
beforeEach(() => { state = { address: A, network: 'Mainnet' }; install(); server.begin.mockResolvedValue({ ok: true, value: { challenge: 'c', message: 'FloFi m' } }); server.finish.mockImplementation(async () => ({ ok: true, value: state.address })); });
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
const last = (method: string) => asked.filter(call => call.method === method).at(-1)?.params;

it.each(BITCOIN_CONNECTOR_LIST.map(({ id }) => id))('%s proves the payment address it holds, and the server is told which wallet proved it', async id => {
  expect(await connectExternal(id)).toBe(A);
  expect(server.begin).toHaveBeenCalledWith(A); expect(server.finish).toHaveBeenCalledWith('c', KEY, 'proof', id);
  expect(JSON.stringify(asked)).not.toContain(ORDINALS);
});
it.each<[BitcoinConnectorId, unknown]>([
  ['UNISAT', [PSBT, { autoFinalized: true, toSignInputs: INPUTS }]],
  ['XVERSE', { psbt: Buffer.from(PSBT, 'hex').toString('base64'), signInputs: { [A]: [0, 1] }, broadcast: false }],
  ['LEATHER', { hex: PSBT, signAtIndex: [0, 1], allowedSighash: [1], network: 'mainnet', broadcast: false }],
])('%s signs exactly the reviewed inputs and never broadcasts', async (id, params) => {
  expect(await signWith(id, { owner: A, psbtHex: PSBT, toSignInputs: INPUTS })).toBe('signed'); expect(last('signPsbt')).toEqual(params);
});
it('Xverse is asked for its account with no parameters, as its schema says, and may hold a Nested SegWit address', async () => {
  state.address = NESTED;
  expect(await holdsAddress('XVERSE', NESTED)).toBe(true); expect(last('wallet_getAccount')).toBeNull(); expect(await holdsAddress('XVERSE', A)).toBe(false);
});
it.each<BitcoinConnectorId>(['UNISAT', 'XVERSE'])('%s on another account or network never opens to sign', async id => {
  state.address = B; await expect(signWith(id, { owner: A, psbtHex: PSBT, toSignInputs: INPUTS })).rejects.toThrow('BITCOIN_WALLET_ACCOUNT_CHANGED');
  state = { address: A, network: 'Testnet4' }; await expect(signWith(id, { owner: A, psbtHex: PSBT, toSignInputs: INPUTS })).rejects.toThrow('BITCOIN_WALLET_NETWORK_CHANGED');
  await expect(connectExternal(id)).rejects.toThrow('BITCOIN_CONNECTOR_NETWORK'); expect(last('signPsbt')).toBeUndefined(); expect(server.finish).not.toHaveBeenCalled();
});
it('Leather: a vault that only proposes, a message signed by another account and an account with no Native SegWit address are refused', async () => {
  install({ leather: { signPsbt: () => ({ hex: PSBT, status: 'proposed' }) } });
  await expect(signWith('LEATHER', { owner: A, psbtHex: PSBT, toSignInputs: INPUTS })).rejects.toThrow('BITCOIN_WALLET_SIGNING_FAILED');
  install({ leather: { signMessage: () => ({ signature: 'proof', address: B }) } }); await expect(connectExternal('LEATHER')).rejects.toThrow('BITCOIN_CONNECTOR_CHANGED');
  install({ leather: { getAddresses: () => ({ addresses: [{ symbol: 'BTC', type: 'p2tr', address: ORDINALS, publicKey: KEY }] }) } }); await expect(connectExternal('LEATHER')).rejects.toThrow('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
  expect(server.finish).not.toHaveBeenCalled();
});
it('a wallet that is not installed, or that declines, is a closed code; an unnamed wallet is UniSat’s', async () => {
  expect([{ code: 4001 }, { error: { code: -32000, message: 'User rejected' } }, new Error('BITCOIN_CONNECTOR_MISSING'), new Error('boom')].map(walletCode)).toEqual(['BITCOIN_WALLET_REJECTED', 'BITCOIN_WALLET_REJECTED', 'BITCOIN_CONNECTOR_MISSING', 'BITCOIN_WALLET_SIGNING_FAILED']);
  vi.stubGlobal('window', {});
  for (const { id } of BITCOIN_CONNECTOR_LIST) { await expect(connectExternal(id)).rejects.toThrow('BITCOIN_CONNECTOR_MISSING'); expect(await holdsAddress(id, A)).toBe(false); }
  expect(bitcoinConnector(undefined).id).toBe('UNISAT');
});

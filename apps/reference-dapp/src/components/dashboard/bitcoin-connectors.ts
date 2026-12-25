// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-BITCOIN-WALLET-005 (P01/P02): one shape for the Bitcoin wallets that sign in the browser. Each connector is the wallet's own documented provider,
 * with no library between FloFi and it:
 *   UniSat    `window.unisat` (docs.unisat.io): the address type is the one the person selected in the wallet
 *   Xverse    `window.XverseProviders.BitcoinProvider` (docs.xverse.app, Sats Connect methods): the account's `payment` address, never its `ordinals` one
 *   Leather   `window.LeatherProvider` (docs.leather.io): the account's Native SegWit address, never its Taproot one, where Leather keeps Ordinals
 *
 * A connector only finds an address, asks for a proof and asks for a signature of the reviewed PSBT; it never broadcasts. Nothing it answers is trusted:
 * the server checks the proof against the address and key, and the signed bytes against the Review. A signature by another account is therefore refused
 * whatever the wallet says about itself, which matters for Leather: it has no way to ask which account is selected without opening its window.
 */
export type BitcoinConnectorId = 'UNISAT' | 'XVERSE' | 'LEATHER';
export type BitcoinAccount = { readonly address: string; readonly publicKey: string };
export type BitcoinSignRequest = { readonly owner: string; readonly psbtHex: string; readonly toSignInputs: readonly { readonly index: number; readonly address: string }[] };
export type BitcoinConnector = {
  readonly id: BitcoinConnectorId; readonly name: string;
  installed(): boolean;
  /** Opens the wallet for the person to choose an account, on Bitcoin Mainnet. */ connect(): Promise<BitcoinAccount>;
  /** The signed message that proves the account; it authorizes no transaction. */ prove(account: BitcoinAccount, message: string): Promise<string>;
  /** Refuses with a closed code when the wallet is gone, on another network or on another account. A wallet that cannot be asked quietly passes. */ ready(owner: string): Promise<void>;
  /** The signed PSBT or transaction, as the wallet wrote it (hex or base64). */ sign(request: BitcoinSignRequest): Promise<string>;
  /** Calls back when the account, the network or the connection changes; returns what stops it. */ watch(changed: () => void): () => void;
};

const fail = (code: string): never => { throw new Error(code); };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const hexToBase64 = (hex: string): string => btoa(String.fromCharCode(...(hex.match(/../g) ?? []).map(byte => parseInt(byte, 16))));

/** A closed code for what a wallet answered instead of a result. UniSat and Leather decline with 4001, Xverse with -32000. */
export function walletCode(cause: unknown): string {
  const outer = record(cause), inner = Object.keys(record(outer.error)).length ? record(outer.error) : outer, message = cause instanceof Error ? cause.message : text(inner.message);
  if (/^BITCOIN_[A-Z0-9_]{2,70}$/.test(message)) return message;
  return inner.code === 4001 || inner.code === -32000 || /reject|cancel|denied|declin/i.test(message) ? 'BITCOIN_WALLET_REJECTED' : 'BITCOIN_WALLET_SIGNING_FAILED';
}

// ── UniSat ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type UniSat = {
  getChain(): Promise<{ enum?: string }>; requestAccounts(): Promise<string[]>; getAccounts(): Promise<string[]>; getPublicKey(): Promise<string>;
  signMessage(message: string, type: 'ecdsa'): Promise<string>;
  signPsbt(psbtHex: string, options: { autoFinalized: boolean; toSignInputs: readonly { index: number; address: string }[] }): Promise<string>;
  on?(event: string, listener: () => void): void; removeListener?(event: string, listener: () => void): void;
};
const uniSat = () => (window as Window & { unisat?: Partial<UniSat> }).unisat;
const uniSatWith = (...methods: readonly (keyof UniSat)[]): UniSat => {
  const wallet = uniSat();
  return wallet && methods.every(method => typeof wallet[method] === 'function') ? wallet as UniSat : fail('BITCOIN_CONNECTOR_MISSING');
};
const UNISAT: BitcoinConnector = {
  id: 'UNISAT', name: 'UniSat', installed: () => Boolean(uniSat()),
  async connect() {
    const wallet = uniSatWith('getChain', 'requestAccounts', 'getPublicKey');
    const [address] = await wallet.requestAccounts();
    if ((await wallet.getChain()).enum !== 'BITCOIN_MAINNET') fail('BITCOIN_CONNECTOR_NETWORK');
    return { address: address ?? fail('BITCOIN_CONNECTOR_CHANGED'), publicKey: await wallet.getPublicKey() };
  },
  prove: (_account, message) => uniSatWith('signMessage').signMessage(message, 'ecdsa'),
  async ready(owner) {
    const wallet = uniSatWith('getAccounts', 'getChain'), [accounts, chain] = await Promise.all([wallet.getAccounts(), wallet.getChain()]);
    if (chain.enum !== 'BITCOIN_MAINNET') fail('BITCOIN_WALLET_NETWORK_CHANGED');
    if (accounts[0] !== owner) fail('BITCOIN_WALLET_ACCOUNT_CHANGED');
  },
  sign: ({ psbtHex, toSignInputs }) => uniSatWith('signPsbt').signPsbt(psbtHex, { autoFinalized: true, toSignInputs }),
  watch(changed) {
    const wallet = uniSat(), events = ['accountsChanged', 'networkChanged', 'chainChanged'];
    for (const event of events) wallet?.on?.(event, changed);
    return () => { for (const event of events) wallet?.removeListener?.(event, changed); };
  },
};

// ── Wallets that answer JSON-RPC ──────────────────────────────────────────────────────────────────────────────────────────────────────────
type RpcProvider = { request(method: string, params?: unknown): Promise<unknown>; addListener?(listener: { readonly eventName: string; readonly cb: () => void }): (() => void) | undefined };
async function call(provider: RpcProvider | undefined, method: string, params?: unknown): Promise<Record<string, unknown>> {
  if (!provider || typeof provider.request !== 'function') return fail('BITCOIN_CONNECTOR_MISSING');
  const answer = record(await provider.request(method, params));
  if (answer.error) throw answer;
  return record(answer.result);
}

const xverse = () => (window as Window & { XverseProviders?: { BitcoinProvider?: RpcProvider } }).XverseProviders?.BitcoinProvider;
/** The payment address of an Xverse account. Its network is named beside it, and in the connection's own answer. */
function paymentAccount(result: Record<string, unknown>): BitcoinAccount {
  const entry = (Array.isArray(result.addresses) ? result.addresses : []).map(record).find(item => item.purpose === 'payment');
  const network = text(entry?.network) || text(record(record(result.network).bitcoin).name);
  if (network && network.toLowerCase() !== 'mainnet') return fail('BITCOIN_CONNECTOR_NETWORK');
  return entry && text(entry.address) && text(entry.publicKey) ? { address: text(entry.address), publicKey: text(entry.publicKey) } : fail('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
}
const XVERSE: BitcoinConnector = {
  id: 'XVERSE', name: 'Xverse', installed: () => Boolean(xverse()),
  connect: async () => paymentAccount(await call(xverse(), 'wallet_connect', { addresses: ['payment'], message: 'FloFi reads your Bitcoin payment address.', network: 'Mainnet' })),
  prove: async (account, message) => text((await call(xverse(), 'signMessage', { address: account.address, message, protocol: 'ECDSA' })).signature),
  async ready(owner) {
    // Answers without a window for a connected account, and refuses for one that is not. It takes no parameters (Sats Connect's published schema).
    const current = await call(xverse(), 'wallet_getAccount', null).then(paymentAccount).catch((cause: unknown) => {
      const code = cause instanceof Error ? cause.message : '';
      return fail(code === 'BITCOIN_CONNECTOR_NETWORK' ? 'BITCOIN_WALLET_NETWORK_CHANGED' : code === 'BITCOIN_CONNECTOR_MISSING' ? code : 'BITCOIN_WALLET_ACCOUNT_CHANGED');
    });
    if (current.address !== owner) fail('BITCOIN_WALLET_ACCOUNT_CHANGED');
  },
  sign: async ({ owner, psbtHex, toSignInputs }) => text((await call(xverse(), 'signPsbt', { psbt: hexToBase64(psbtHex), signInputs: { [owner]: toSignInputs.map(input => input.index) }, broadcast: false })).psbt),
  watch(changed) {
    const stops = ['accountChange', 'accountDisconnected', 'networkChange'].map(eventName => { try { return xverse()?.addListener?.({ eventName, cb: changed }); } catch { return undefined; } });
    return () => { for (const stop of stops) stop?.(); };
  },
};

const leather = () => (window as Window & { LeatherProvider?: RpcProvider }).LeatherProvider;
const LEATHER: BitcoinConnector = {
  id: 'LEATHER', name: 'Leather', installed: () => Boolean(leather()),
  async connect() {
    const { addresses } = await call(leather(), 'getAddresses', { network: 'mainnet' });
    // A multisig vault answers with its own address and no Native SegWit entry: FloFi cannot check what several people sign.
    const entry = (Array.isArray(addresses) ? addresses : []).map(record).find(item => item.symbol === 'BTC' && item.type === 'p2wpkh');
    return entry && text(entry.address) && text(entry.publicKey) ? { address: text(entry.address), publicKey: text(entry.publicKey) } : fail('BITCOIN_WALLET_ADDRESS_UNSUPPORTED');
  },
  async prove(account, message) {
    const signed = await call(leather(), 'signMessage', { message, paymentType: 'p2wpkh', network: 'mainnet' });
    return signed.address === account.address ? text(signed.signature) : fail('BITCOIN_CONNECTOR_CHANGED');
  },
  async ready() { if (!leather()) fail('BITCOIN_CONNECTOR_MISSING'); },
  async sign({ psbtHex, toSignInputs }) {
    const signed = await call(leather(), 'signPsbt', { hex: psbtHex, signAtIndex: toSignInputs.map(input => input.index), allowedSighash: [1], network: 'mainnet', broadcast: false });
    // A vault proposes instead of signing and returns the bytes it was given.
    return signed.status === undefined ? text(signed.hex) : fail('BITCOIN_WALLET_SIGNING_FAILED');
  },
  watch: () => () => undefined,
};

export const BITCOIN_CONNECTOR_LIST: readonly BitcoinConnector[] = Object.freeze([UNISAT, XVERSE, LEATHER]);
/** The connector of a wallet named by the server; a proof with no name is UniSat's (the only one before BUILD-BITCOIN-WALLET-005). */
export const bitcoinConnector = (id: string | null | undefined): BitcoinConnector => BITCOIN_CONNECTOR_LIST.find(connector => connector.id === id) ?? UNISAT;
/** Whether the wallet can sign for this address now, as far as it can say. */
export const holdsAddress = (id: string | null | undefined, address: string): Promise<boolean> => bitcoinConnector(id).ready(address).then(() => true, () => false);
/** The account and network are checked before the wallet opens and after it answers; a wallet that returns nothing usable is a closed code. */
export async function signWith(id: string | null | undefined, request: BitcoinSignRequest): Promise<string> {
  const connector = bitcoinConnector(id);
  await connector.ready(request.owner);
  const signed = await connector.sign(request);
  await connector.ready(request.owner);
  return typeof signed === 'string' && signed ? signed : fail('BITCOIN_WALLET_SIGNING_FAILED');
}

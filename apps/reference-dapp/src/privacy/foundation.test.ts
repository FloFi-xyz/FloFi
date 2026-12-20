// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, expect, it, vi } from 'vitest';
import * as sdk from '@cloak.dev/sdk';
import { SOLANA_DEVNET_CHAIN, SOLANA_MAINNET_CHAIN } from '@defi-workflow-engine/action-registry';
import { connectSolanaWallet, disconnectSolanaWallet, registerSolanaWallet, SOLANA_WALLET_CHAIN, type SolanaSession } from '../wallet/solana-wallet';
import { privacyMint, privacyProviders, type PrivacyOperation } from './provider';
import { bindPrivacyVault, compatiblePrivacySession, privacyWalletMode, type VaultBackend } from './vault';

const provider = privacyProviders.cloak;
const sol = privacyMint('SOL');
const hash = (n: number) => '0x' + String(n).repeat(64);
const operation = { manifestHash: hash(1), executionPlanHash: hash(2) };
const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach(stop => stop());
  vi.unstubAllGlobals();
});

it('matches the official SDK and only describes Mainnet pools without enabling workflows', async () => {
  expect(provider.program).toBe(sdk.CLOAK_PROGRAM_ID);
  expect(sol).toBe(sdk.NATIVE_SOL_MINT);
  const identities = await Promise.all(provider.assets.map(async symbol => {
    const { pool, merkleTree } = await sdk.getShieldPoolPDAs(sdk.CLOAK_PROGRAM_ID, sdk.toAddress(privacyMint(symbol)));
    return [symbol, pool, merkleTree];
  }));
  expect(identities).toEqual([
    ['SOL', 'XJ63J8R5Bgb7eEg6UehcF96yLXUV5Sgs2fnhTHKuTH8', '66Nrg51LFWD1p932GUvK6iACkbUHQ7bGfXvbQCCznoNz'],
    ['USDC', 'CtnHAR6cqWpeRKbtBrfj2AFPcSu6NwhDWVw5p26FHpSC', 'tFbxRVCREcaLfTUS5os5Lhyxue7xJgo3ZdJxEvqqjY7'],
    ['USDT', 'BDGJ96eazxQuCjyWVqmmWZomJzVU6D5nY3JHD1Gzo8Kv', 'EY4DML9VzZKrMgqJnYXqiW62UUsbATm9tssMBWanf2Bh'],
    // BUILD-FLOFI-SOLANA-PRIVACY-001 (P02): Nora's BRS pool (program-owned on Mainnet, read 2026-12-20; the SDK's own CLOAK_TOKENS.BRS).
    ['BRS', 'BTKW3m65wxin8c3MJYYi4nbaPAYKmFiWNz6HHbF8KLiF', '9hGFfJ4ccuRV1Mxtnctx8fLPQtg5KGNqo91Yh19PD8rG'],
  ]);
  expect(privacyMint('BRS')).toBe('BRSxQRUaGswjLs7ewcH7uXj3r7SgmfKSSLLXyCKHZtUo');
  expect(sdk.CLOAK_TOKENS.BRS).toEqual({ symbol: 'BRS', mint: privacyMint('BRS'), decimals: 6 });
  for (const method of [sdk.transfer, sdk.partialWithdraw, sdk.swapUtxo, sdk.registerViewingKey, sdk.recoverNotesFromIndex,
    sdk.scanNotesForWallet, sdk.computeUtxoCommitment, sdk.createRecoverableDepositUtxo]) expect(typeof method).toBe('function');
  for (const asset of provider.assets) for (const action of provider.operations) {
    const mint = privacyMint(asset);
    const output = action === 'swap' ? privacyMint('USDC') : undefined;
    expect(provider.capability(SOLANA_MAINNET_CHAIN, action, mint, output)).toEqual({
      supported: action !== 'swap' || asset === 'SOL', implemented: false, certified: false,
    });
    expect(provider.capability(SOLANA_DEVNET_CHAIN, action, mint, output).supported).toBe(false);
  }
  expect(provider.capability(provider.chain, 'swap', sol, privacyMint('USDT')).supported).toBe(true);
  expect(provider.capability(provider.chain, 'swap', sol, sol).supported).toBe(false);
  // Cloak's private swap sells SOL for USDC or USDT only: BRS is neither a swap input nor an output.
  expect(provider.capability(provider.chain, 'swap', sol, privacyMint('BRS')).supported).toBe(false);
  expect(provider.capability(provider.chain, 'swap', privacyMint('BRS'), privacyMint('USDC')).supported).toBe(false);
  expect(provider.capability(provider.chain, 'balance', 'USDC').supported).toBe(false);
  expect(provider.capability(provider.chain, 'bridge' as PrivacyOperation, sol).supported).toBe(false);
  expect(provider.requireExecution).toThrow('CLOAK_EXECUTION_UNAVAILABLE');
});

async function fixture() {
  vi.stubGlobal('window', new EventTarget());
  const chains = [SOLANA_WALLET_CHAIN];
  const account = { address: sol, chains, features: ['solana:signTransaction', 'solana:signMessage'] };
  const events = new EventTarget();
  const sign = vi.fn();
  const versions: unknown[] = [0, 'legacy'];
  const wallet = { name: 'Test wallet', accounts: [account], chains, features: {
    'standard:connect': { async connect() { return { accounts: [account] }; } },
    'standard:events': { on(event: string, callback: EventListener) {
      events.addEventListener(event, callback);
      return () => events.removeEventListener(event, callback);
    } },
    'solana:signMessage': { signMessage: sign },
    'solana:signTransaction': { signTransaction: sign, supportedTransactionVersions: versions },
  } };
  const unregister = registerSolanaWallet(wallet);
  cleanup.push(unregister);
  const session: SolanaSession = await connectSolanaWallet(wallet.name);
  const controller = new AbortController();
  const scope = { tenant: 'tenant', accountId: 'account', session, owner: { address: sol, chainId: provider.chain }, expired: controller.signal };
  const values = new Map<string, string>();
  const backend: VaultBackend = {
    async putManyNew(entries) {
      if (entries.some(item => values.has(item.key))) throw new Error('conflict');
      entries.forEach(item => values.set(item.key, item.value));
    },
    async get(name) { return values.get(name) ?? null; },
  };
  const encryption = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const lookup = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const open = (identity = scope, ownerPublicKey = 1n) => {
    const vault = bindPrivacyVault(identity, { encryption, lookup, ownerPublicKey }, backend);
    cleanup.push(vault.close);
    return vault;
  };
  return { scope, values, open, controller, sign, unregister, versions, wallet, events };
}

it('requires a fresh connection after disconnect even if the wallet keeps its account', async () => {
  const { open, scope } = await fixture();
  const vault = open();
  await disconnectSolanaWallet(scope.session);
  await expect(vault.reconciliation(operation)).rejects.toThrow();
  expect(() => open({ ...scope, session: { ...scope.session } })).toThrow();
  expect(compatiblePrivacySession(await connectSolanaWallet(scope.session.wallet.name))).toBe(true);
});

it('rejects coerced journal identifiers and invalid input sets before writing', async () => {
  const { open, values } = await fixture();
  const vault = open();
  await expect(vault.reserve({ ...operation, manifestHash: [operation.manifestHash] as unknown as string }, [])).rejects.toThrow();
  for (const inputs of [[0n], [-1n], [1n, 1n], [1n << 256n]]) await expect(vault.reserve(operation, inputs)).rejects.toThrow();
  expect(values.size).toBe(0);
});

it('authenticates reservations after reload and blocks changed plans, reused inputs and tampering', async () => {
  const { open, scope, values, sign } = await fixture();
  const vault = open();
  await vault.reserve(operation, [123n]);
  vault.close();
  const restored = open();
  expect(await restored.reconciliation(operation)).toBe('RECONCILIATION_REQUIRED');
  await expect(restored.reconciliation({ ...operation, manifestHash: hash(3) })).rejects.toThrow('CLOAK_STATE_UNAVAILABLE');
  await expect(restored.reserve(operation, [])).rejects.toThrow();
  await expect(restored.reserve({ manifestHash: hash(3), executionPlanHash: hash(4) }, [123n])).rejects.toThrow();
  for (const other of [{ ...scope, tenant: 'other' }, { ...scope, accountId: 'other' }])
    expect(await open(other).reconciliation(operation)).toBe('NO_LOCAL_RECORD');
  expect(JSON.stringify([...values])).not.toContain(operation.manifestHash);
  for (const name of values.keys()) values.set(name, 'invalid');
  await expect(restored.reconciliation(operation)).rejects.toThrow('CLOAK_STATE_UNAVAILABLE');
  expect(sign).not.toHaveBeenCalled();
});

it('caches only current SDK owner notes, preserves index zero and tolerates repeated discovery', async () => {
  const { open, scope, values } = await fixture();
  const pair = await sdk.generateUtxoKeypair();
  const utxo = await sdk.createUtxo(11n, pair);
  utxo.index = 0;
  utxo.commitment = await sdk.computeUtxoCommitment(utxo);
  const note = { utxo, signature: '', kind: 'deposit' as const, legacyExposed: false };
  const vault = open(scope, pair.publicKey);
  await expect(open(scope, (await sdk.generateUtxoKeypair()).publicKey).cacheDiscovered({ notes: [note] })).rejects.toThrow();
  await expect(vault.cacheDiscovered({ notes: [{ ...note, legacyExposed: true }] })).rejects.toThrow();
  const modulus = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
  for (const alias of [{ amount: utxo.amount + modulus }, { blinding: utxo.blinding + modulus }])
    await expect(vault.cacheDiscovered({ notes: [{ ...note, utxo: { ...utxo, ...alias } }] })).rejects.toThrow();
  expect(values.size).toBe(0);
  await vault.cacheDiscovered({ notes: [note] });
  await vault.cacheDiscovered({ notes: [note] });
  expect(values.size).toBe(1);
  expect(JSON.stringify([...values])).not.toContain(utxo.blinding.toString());
  expect(await open(scope, pair.publicKey).inspectNote('SOL', 0)).toBe('CACHED_UNVERIFIED');
  expect(await vault.inspectNote('USDT', 0)).toBe('RESCAN_REQUIRED');
});

it.each(['expiry', 'change', 'remove', 'replace', 'features', 'versions'])('invalidates access on %s', async reason => {
  const { open, scope, controller, unregister, wallet, versions, events } = await fixture();
  const vault = open();
  if (reason === 'expiry') controller.abort();
  if (reason === 'change') events.dispatchEvent(new Event('change'));
  if (reason === 'remove') unregister();
  if (reason === 'replace') scope.session = { ...scope.session };
  if (reason === 'features') wallet.accounts[0] = { ...wallet.accounts[0]!, features: ['solana:signTransaction'] };
  if (reason === 'versions') versions.pop();
  await expect(vault.reserve(operation, [])).rejects.toThrow('CLOAK_STATE_UNAVAILABLE');
  expect(compatiblePrivacySession({ ...scope.session, chain: 'solana:devnet' })).toBe(false);
  // BUILD-PRIVACY-008 P06: FloFi Wallet is message-only (no Cloak deposits); a copied, unregistered wallet object is never trusted.
  expect(compatiblePrivacySession({ ...scope.session, wallet: { ...scope.session.wallet, isFloFiWallet: true } as typeof scope.session.wallet })).toBe(false);

});

it('pins the first SDK owner to the account and wallet across unlocks', async () => {
  const { open, scope } = await fixture();
  await open().checkContinuity();
  await open().checkContinuity();
  await expect(open(scope, 2n).checkContinuity()).rejects.toThrow();
  await open({ ...scope, accountId: 'other' }, 2n).checkContinuity();
});

it('keeps indexed, reserved and pending notes separate and refuses only unverifiable results', async () => {
  const { totalRecovered } = await import('./recovery');
  const trees = Object.fromEntries(provider.assets.map(asset => [privacyMint(asset), { mismatch: false, verified: 3, frontier: { nextIndex: 3 } }]));
  const scan = { cursor: { trees }, stats: { items: 5, skipped: 0, conflicts: 0, dropped: 0, pendingDropped: 0 }, atRisk: [], warnings: [], pending: 1,
    notes: [1n, 2n].map(n => ({ legacyExposed: false, utxo: { mintAddress: sol, amount: 10n * n, index: Number(n), commitment: n } })) } as unknown as sdk.RecoverNotesFromIndexResult;
  const reserved = async (input: bigint) => input === 1n;
  const expected = { amounts: { SOL: 20n, USDC: 0n, USDT: 0n, BRS: 0n }, reserved: { SOL: 10n, USDC: 0n, USDT: 0n, BRS: 0n }, pendingCount: 1 };
  expect(await totalRecovered(scan, reserved)).toEqual(expected);
  // BUILD-PRIVACY-009 P01: conditions the SDK documents as non-fatal, or that concern the index as a whole, no longer hide the balance.
  // A malformed public entry, a leaf conflict, a rejected candidate, a warning, an empty index or legacy-exposed notes (never counted).
  for (const tolerated of [{ warnings: ['1 note index entries could not be processed and were skipped'] }, { stats: { ...scan.stats, skipped: 1, conflicts: 2, dropped: 1, items: 0 } },
    { atRisk: [{ ...scan.notes[0]!, legacyExposed: true }] }])
    expect(await totalRecovered({ ...scan, ...tolerated }, reserved)).toEqual(expected);
  // A note past the cursor's resume frontier (any note in the newest index pages) is a verified SDK result, not an error.
  const recent = { ...scan.notes[0]!, utxo: { ...scan.notes[0]!.utxo, index: 3, commitment: 3n } };
  expect((await totalRecovered({ ...scan, notes: [...scan.notes, recent] }, reserved)).amounts.SOL).toBe(30n);
  // An empty verified account is zero, not an error.
  expect(await totalRecovered({ ...scan, notes: [], pending: 0 }, reserved)).toEqual({ amounts: { SOL: 0n, USDC: 0n, USDT: 0n, BRS: 0n },
    reserved: { SOL: 0n, USDC: 0n, USDT: 0n, BRS: 0n }, pendingCount: 0 });
  // Still refused: duplicated notes or leaves, foreign mints, legacy or request-key notes in `notes`, non-canonical amounts.
  const first = scan.notes[0]!;
  for (const bad of [{ notes: [...scan.notes, ...scan.notes] }, { notes: [first, { ...first, utxo: { ...first.utxo, commitment: 9n } }] },
    { notes: [{ ...first, legacyExposed: true }] }, { notes: [{ ...first, requestIndex: 0 }] }, { notes: [{ ...first, utxo: { ...first.utxo, mintAddress: 'x' } }] },
    { notes: [{ ...first, utxo: { ...first.utxo, amount: 1n << 64n } }] }, { notes: [{ ...first, utxo: { ...first.utxo, index: -1 } }] }, { pending: -1 }])
    await expect(totalRecovered({ ...scan, ...bad } as typeof scan, reserved)).rejects.toThrow('CLOAK_BALANCE_UNVERIFIED');
  // A pool tree absent from the result, or disproved by the chain, refuses everything.
  await expect(totalRecovered({ ...scan, cursor: { ...scan.cursor, trees: {} } }, reserved)).rejects.toThrow('CLOAK_TREE_UNVERIFIED');
  trees[sol]!.mismatch = true;
  await expect(totalRecovered({ ...scan, notes: [] }, reserved)).rejects.toThrow('CLOAK_TREE_UNVERIFIED');
});

it('runs FloFi Wallet in message-only mode and every other compatible wallet in full mode', async () => {
  const { scope } = await fixture();
  const registered = scope.session.wallet as { isFloFiWallet?: boolean };
  expect(privacyWalletMode(scope.session)).toBe('full');
  registered.isFloFiWallet = true;
  try { expect(privacyWalletMode(scope.session)).toBe('messages'); } finally { delete registered.isFloFiWallet; }
});

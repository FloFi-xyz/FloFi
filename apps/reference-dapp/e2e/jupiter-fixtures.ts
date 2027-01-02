// SPDX-License-Identifier: AGPL-3.0-only
import { chooseWallet, sendChatCommand, openProposalReview, openSimulationDetails, acceptProductReview } from './fixtures';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { appendMockedWalletGuards, applyMockedPhantomDepositGuards, applyMockedPhantomLighthouseGuards, applyMockedPhantomPriorityFee, createMockedSolanaWallet, decompileMessageV0, fromBase64, parseMessageV0, parseTransaction } from '@defi-workflow-engine/reference-compiler';

/** MOCKED Wallet Standard wallet. Its disposable key lives only in this test process's memory. */
export async function resetJupiterHarness(options: Record<string, unknown> = {}, funding: { lamports?: string; usdc?: string; tokens?: Record<string, string> } = {}) {
  if (process.env.GRYLOO_JUPITER_E2E !== 'MOCKED_LOOPBACK_ONLY' || !process.env.GRYLOO_JUPITER_JOURNAL?.startsWith(join(tmpdir(), 'gryloo-build014-'))) throw new Error('MOCK_RESET_DENIED');
  await rm(process.env.GRYLOO_JUPITER_JOURNAL, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  const wallet = createMockedSolanaWallet();
  await jupiterControl({ action: 'reset', owner: wallet.owner, options, ...funding });
  return wallet;
}
export async function jupiterControl(body: Record<string, unknown>): Promise<unknown> {
  const response = await fetch('http://127.0.0.1:8551/control', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await response.json() as { result: unknown }).result;
}
/**
 * `guard`: the wallet appends Lighthouse guard instructions to its first `guard` transactions before signing them (an unknown modification).
 * `phantom`: the modification captured from Phantom on Devnet: SetComputeUnitPrice inserted when the transaction sets no price.
 * `lighthouse`: Phantom's transaction protection as captured on mainnet-beta (HOTFIX-PHANTOM-LIGHTHOUSE-001): an AssertAccountInfoMulti on the owner
 * is appended after the reviewed instructions before signing; FloFi verifies and accepts it. `BRIDGE` (KAN-158): what Phantom did to a Relay deposit of a token in production,
 * two checks before it, two after it and a higher unit limit.
 */
/**
 * `forbidTransactions` (BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001): every transaction request is counted and fails as FINANCIAL_REQUEST_FORBIDDEN (never
 * signed and never a user rejection), for suites where the browser must ask the wallet for nothing but the sign-in message.
 */
export async function installSolanaWallet(page: Page, wallet: ReturnType<typeof createMockedSolanaWallet>, behavior: { reject?: boolean; rejectAfter?: number; modify?: string; pause?: boolean; chains?: string[]; decoys?: { name: string; chains: string[] }[];
  signMessage?: boolean; guard?: number; phantom?: boolean; lighthouse?: boolean | 'BRIDGE'; forbidTransactions?: boolean } = {}) {
  let guarded = 0;
  await page.exposeFunction('grylooJupiterTestSign', async (unsigned: string) => {
    if (behavior.modify) return wallet.sign(behavior.modify);
    if (guarded < (behavior.guard ?? 0)) { guarded++; return wallet.sign(appendMockedWalletGuards(unsigned)); }
    if (behavior.lighthouse === 'BRIDGE') return wallet.sign(applyMockedPhantomDepositGuards(unsigned, { extraUnits: 11_908, lamportsAtLeast: 1n, tokenAmountAtLeast: 0n,
      tokenAccount: decompileMessageV0(parseMessageV0(parseTransaction(fromBase64(unsigned, 2048)).message), {})[2]!.accounts[5]!.pubkey }));
    if (behavior.lighthouse) return wallet.sign(applyMockedPhantomLighthouseGuards(unsigned, { lamportsAtLeast: 1n }));
    return wallet.sign(behavior.phantom ? applyMockedPhantomPriorityFee(unsigned) : unsigned);
  });
  // BUILD-MCP-002: optional Sign-In With Solana support (Wallet Standard `solana:signMessage`), signed in this test process only.
  if (behavior.signMessage) await page.exposeFunction('grylooSolanaTestSignMessage', async (base64: string) =>
    Buffer.from(wallet.signMessage(Uint8Array.from(Buffer.from(base64, 'base64')))).toString('base64'));
  await page.addInitScript(({ owner, behavior }) => {
    const w = window as unknown as { grylooJupiterTestSign: (tx: string) => Promise<string>; solanaSignRequests: number; solanaSignChains: string[]; decoyWalletCalls: string[];
      solanaSignMessages: number; releaseSolanaSignature?: () => void };
    w.solanaSignRequests = 0; w.solanaSignChains = []; w.decoyWalletCalls = []; w.solanaSignMessages = 0;
    // Decoy providers registered BEFORE the owner's wallet; any use of them is recorded and fails.
    const decoys = behavior.decoys.map(decoy => { const decoyAccount = { address: '11111111111111111111111111111111', publicKey: new Uint8Array(32), chains: decoy.chains, features: ['solana:signTransaction'] };
      const use = (what: string) => { w.decoyWalletCalls.push(decoy.name + ':' + what); throw new Error('Decoy wallet must never be used'); };
      return { version: '1.0.0', name: decoy.name, icon: 'data:image/svg+xml;base64,PHN2Zy8+', chains: decoy.chains, accounts: [decoyAccount], features: {
        'standard:connect': { version: '1.0.0', connect: async () => use('connect') },
        'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: [0], signTransaction: async () => use('sign') } } }; });
    const account = { address: owner, publicKey: new Uint8Array(32), chains: behavior.chains, features: behavior.signMessage ? ['solana:signTransaction', 'solana:signMessage'] : ['solana:signTransaction'] };
    const signMessageFeature = behavior.signMessage ? { 'solana:signMessage': { version: '1.0.0', signMessage: async (...inputs: { message: Uint8Array }[]) => {
      w.solanaSignMessages++;
      const signer = (window as unknown as { grylooSolanaTestSignMessage: (b64: string) => Promise<string> }).grylooSolanaTestSignMessage;
      const signature = await signer(btoa(Array.from(inputs[0]!.message, b => String.fromCharCode(b)).join('')));
      return [{ signedMessage: inputs[0]!.message, signature: Uint8Array.from(atob(signature), c => c.charCodeAt(0)) }];
    } } } : {};
    const toB64 = (bytes: Uint8Array) => btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));
    const wallet = { version: '1.0.0', name: 'Gryloo MOCKED Solana wallet', icon: 'data:image/svg+xml;base64,PHN2Zy8+', chains: behavior.chains, accounts: [account],
      features: {
        'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [account] }) },
        'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: [0], signTransaction: async (...inputs: { transaction: Uint8Array; chain?: string }[]) => {
          w.solanaSignRequests++; w.solanaSignChains.push(String(inputs[0]?.chain));
          if (behavior.forbidTransactions) throw new Error('FINANCIAL_REQUEST_FORBIDDEN');
          if (behavior.pause) await new Promise<void>(resolve => { w.releaseSolanaSignature = resolve; });
          // `rejectAfter`: the owner confirms the first N requests of this page load and declines every later one.
          if (behavior.reject || behavior.rejectAfter !== null && w.solanaSignRequests > behavior.rejectAfter) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
          const signed = await w.grylooJupiterTestSign(toB64(inputs[0]!.transaction));
          return [{ signedTransaction: Uint8Array.from(atob(signed), c => c.charCodeAt(0)) }];
        } }, ...signMessageFeature,
      } };
    const register = (api: { register: (w: unknown) => void }) => { for (const decoy of decoys) api.register(decoy); api.register(wallet); };
    window.addEventListener('wallet-standard:app-ready', event => register((event as CustomEvent).detail));
    window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }));
  }, { owner: wallet.owner, behavior: { reject: Boolean(behavior.reject), rejectAfter: behavior.rejectAfter ?? null, pause: Boolean(behavior.pause), chains: behavior.chains ?? ['solana:mainnet'], decoys: behavior.decoys ?? [],
    signMessage: Boolean(behavior.signMessage), forbidTransactions: Boolean(behavior.forbidTransactions) } });
}
export async function authorSolanaSwap(page: Page, via: 'canvas' | 'chat' = 'canvas') {
  await page.goto('/__engineering');
  // BUILD-FLOFI-CONVERSATIONAL-001: the chat commits its request at once; the engineering form keeps its proposal.
  if (via === 'chat') { await sendChatCommand(page, 'Swap 10 USDC to SOL on Solana'); return; }
  {
    await page.getByText('Advanced action setup').click();
    await page.locator('#swap-network').selectOption('SOLANA');
    const form = page.getByRole('form', { name: 'Create Solana swap' });
    await form.getByLabel('From token').selectOption('USDC'); await form.getByLabel('To token').selectOption('SOL');
    await form.getByLabel('Amount').fill('10');
    await form.getByRole('button', { name: 'Review swap proposal' }).click();
  }
  await openProposalReview(page);
  await page.getByRole('button', { name: 'Apply proposal' }).click();
}
export async function reviewSolanaSwap(page: Page) {
  await page.getByRole('button', { name: 'Simulate workflow' }).click(); await openSimulationDetails(page);
  const panel = page.getByRole('region', { name: 'Jupiter swap' });
  await chooseSolanaWallet(panel);
  await panel.getByRole('button', { name: 'Simulate swap' }).click();
  await panel.getByRole('definition').filter({ hasText: '→ expected' }).waitFor();
  await acceptProductReview(page);
}
export const signRequests = (page: Page) => page.evaluate(() => (window as unknown as { solanaSignRequests: number }).solanaSignRequests);
export const signChains = (page: Page) => page.evaluate(() => (window as unknown as { solanaSignChains: string[] }).solanaSignChains);
/** Sign-in messages (`solana:signMessage`) this page asked the wallet for. */
export const signMessageRequests = (page: Page) => page.evaluate(() => (window as unknown as { solanaSignMessages: number }).solanaSignMessages);
export const MOCKED_SOLANA_WALLET = 'Gryloo MOCKED Solana wallet';
/** Connect explicitly: open the canonical wallet selector and pick the named Solana wallet. */
export async function chooseSolanaWallet(panel: Locator, name = MOCKED_SOLANA_WALLET) {
  await panel.getByRole('button', { name: 'Connect Solana wallet' }).click();
  await chooseWallet(panel.page(), name, 'Solana');
}
export const decoyWalletCalls = (page: Page) => page.evaluate(() => (window as unknown as { decoyWalletCalls: string[] }).decoyWalletCalls);

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-NORA-001: Nora's BRS as a native FloFi asset through the existing shared layers: asset resolution (Chat, MCP, channels), BRL versus USD
 * semantics, the Copilot capability text, capability discovery, and Chat ↔ Canvas composition. Nothing here executes or prices anything.
 */
import { describe, expect, it } from 'vitest';
import { NORA_BRS, SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { composeWorkflow } from '../engine/strategy-engine';
import { supportedAssets } from '../engine/capability-catalog';
import { canvasWorkflowOfStrategy, editorWorkflowStrategy } from '../editor/workflow-strategy';
import { copilotSupportsSection } from '../server/copilot-capabilities';
import { fiatCandidates, lookupAsset } from './intelligence/asset-resolution';
import { canonicalStablecoin, displayPriceAsset, knownPriceDecimals } from './price-assets';
import { resolveUniversalAsset } from './universal-bridge-authoring';
import { resolveAssetReference } from './asset-catalogs';
import { commandIsValid, parseLocalCommand } from './commands';
import { editorReducer, initialEditor } from './editor';
import { BASE_CONTEXT } from './copilot-test-fixtures';

const MINT = NORA_BRS.solana.mint, EVM = NORA_BRS.evm['eip155:8453']!;
const OWNER = '0x' + '1'.repeat(40);
const RECIPIENT = '7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2';

describe('BUILD-NORA-001 BRS resolution (shared by Chat, MCP and Telegram)', () => {
  it('resolves BRS by symbol, case-insensitively, and by exact address on Solana, Base and Ethereum', () => {
    expect(lookupAsset('solana', 'brs')).toEqual({ kind: 'FOUND', by: 'SYMBOL', identity: { symbol: 'BRS', chain: SOLANA_MAINNET_CHAIN, address: MINT, decimals: 6, native: false } });
    for (const network of ['base', 'ethereum']) {
      const found = lookupAsset(network, 'BRS');
      expect(found).toMatchObject({ kind: 'FOUND', by: 'SYMBOL', identity: { symbol: 'BRS', address: EVM, decimals: 6, native: false } });
      expect(lookupAsset(network, '0x0000006238e3C7797Ae71827da303560bae1B125')).toMatchObject({ kind: 'FOUND', by: 'ADDRESS', identity: { symbol: 'BRS' } });
      expect(lookupAsset(network, 'Brazilian Real Stablecoin')).toMatchObject({ kind: 'FOUND', by: 'NAME', identity: { symbol: 'BRS' } });
    }
    expect(resolveUniversalAsset('solana', 'BRS')).toEqual({ asset: { kind: 'TOKEN', address: MINT, decimals: 6 }, symbol: 'BRS' });
    expect(resolveUniversalAsset('solana', `${MINT}@6`).symbol).toBe('BRS');
    expect(() => resolveUniversalAsset('solana', `${MINT}@9`)).toThrow('UNIVERSAL_ASSET_DECIMALS_MISMATCH');
    // Unsupported networks: BRS is not registered there, so it never resolves by symbol.
    expect(resolveAssetReference('eip155:42161', 'BRS').kind).not.toBe('FOUND');
  });

  it('offers BRS for the Brazilian real (R$, reais, BRL), never for the US dollar', () => {
    for (const network of ['solana', 'base', 'ethereum']) {
      expect(fiatCandidates(network, 'BRL')).toEqual(['BRS']);
      expect(fiatCandidates(network, 'USD')).not.toContain('BRS');
      expect(lookupAsset(network, 'R$')).toMatchObject({ kind: 'FIAT', currency: 'BRL', candidates: ['BRS'] });
      expect(lookupAsset(network, 'reais')).toMatchObject({ kind: 'FIAT', currency: 'BRL', candidates: ['BRS'] });
    }
    expect(fiatCandidates('solana', 'USD')).toEqual(['USDC', 'USDT']);
    expect(fiatCandidates('arbitrum-one', 'BRL')).toEqual([]);
  });

  it('never prices BRS as a US dollar stablecoin: no USD identity, no nominal peg, no price decimals of its own', () => {
    expect(canonicalStablecoin(SOLANA_MAINNET_CHAIN, MINT, 6)).toBeNull();
    for (const chain of ['eip155:1', 'eip155:8453']) {
      expect(canonicalStablecoin(chain, EVM, 6)).toBeNull();
      expect(displayPriceAsset({ chainId: chain, address: EVM, decimals: 6 })).toBeNull();
      expect(knownPriceDecimals(chain, EVM)).toBeUndefined();
    }
    expect(displayPriceAsset({ chainId: SOLANA_MAINNET_CHAIN, address: MINT, decimals: 6 })).toBeNull();
    // The existing USD stablecoins keep their identity.
    expect(canonicalStablecoin(SOLANA_MAINNET_CHAIN, SOLANA_MAINNET_TOKENS.USDC.mint, 6)).toBe('USDC');
  });
});

describe('BUILD-NORA-001 BRS capabilities from the existing registries', () => {
  it('lists BRS for Solana swap, transfer and batch payment, and never for Solana lending or liquidity', () => {
    const solana = supportedAssets('PUBLIC_MAINNET', 'solana').find(asset => asset.symbol === 'BRS')!;
    expect(solana).toBeDefined();
    expect([...solana.actions].sort()).toEqual(['batch_payment', 'swap', 'transfer']);
    // Base and Ethereum: discovered for transfers and (BUILD-NORA-002) bridges through BRS's own LayerZero OFT, never for swaps (no Uniswap v3 pool is
    // proven by listing; a swap must be quoted to exist). Solana BRS is not advertised for bridges: its LayerZero sends are not executable in FloFi yet.
    for (const network of ['base', 'ethereum'] as const) {
      const brs = supportedAssets('PUBLIC_MAINNET', network).find(asset => asset.symbol === 'BRS')!;
      expect([...brs.actions].sort()).toEqual(['batch_payment', 'bridge', 'transfer']);
    }
    expect(solana.actions).not.toContain('bridge');
  });

  it('tells the agent what BRS is, in BRL, with no USD peg, and which swap routes are real', () => {
    const section = copilotSupportsSection('PUBLIC_MAINNET');
    expect(section).toContain('Solana: SOL, USDC, USDT or BRS.');
    expect(section).toContain(`Solana mint ${MINT}`);
    expect(section).toContain(`Base and Ethereum contract ${EVM}`);
    expect(section).toContain('denominated in BRL (Brazilian reais), never in US dollars');
    expect(section).toContain('Never treat 1 BRS as 1 USD');
    expect(section).toContain('only a Uniswap v3 pool, checked at quote');
    expect(section).toContain('not affiliated with Nora');
    // The catalog swap examples never offer BRS on Base or Ethereum (FloFi's Uniswap v3 venue has to quote a route first).
    const swapLine = section.split('\n').find(line => line.startsWith('- SWAP:'))!;
    expect(swapLine).toContain('USDT on Solana');
    expect(swapLine).toMatch(/\bBRS\b.*on Solana/);
    expect(swapLine.slice(swapLine.indexOf('any two tokens of the official catalog'))).not.toMatch(/\bBRS\b/);
  });
});

describe('BUILD-NORA-001 BRS composes with existing operations (Chat ↔ Canvas, one hash)', () => {
  const SOLANA_BRS_TO_USDC = { action: 'swap', network: 'solana', inputAsset: 'BRS', outputAsset: 'USDC', amount: '100' };
  const SOLANA_SEND_USDC = { action: 'transfer', network: 'solana', asset: 'USDC', amount: '1', recipient: RECIPIENT };
  const BASE_BRS_TO_USDC = { action: 'swap', network: 'base', inputAsset: 'BRS', outputAsset: 'USDC', amount: '250' };
  const BASE_SUPPLY_USDC = { action: 'supply', network: 'base', asset: 'USDC', amount: '1', beneficiary: OWNER };
  const CASES: Readonly<Record<string, unknown>> = {
    'Solana: swap BRS to USDC, then send the USDC it delivered': { version: 2, steps: [SOLANA_BRS_TO_USDC, SOLANA_SEND_USDC], bindings: [{ step: 1, amountFrom: 0 }] },
    'Base: swap BRS to USDC, then supply the USDC it delivered to Aave': { version: 2, steps: [BASE_BRS_TO_USDC, BASE_SUPPLY_USDC], bindings: [{ step: 1, amountFrom: 0 }] },
  };
  for (const [name, strategy] of Object.entries(CASES)) it(`${name}: Chat → Canvas → Chat keeps the canonical hash`, () => {
    const chat = composeWorkflow(strategy);
    expect(chat).toMatchObject({ ok: true });
    if (!chat.ok) return;
    const canvas = canvasWorkflowOfStrategy(strategy);
    expect(canvas).toMatchObject({ ok: true, workflowHash: chat.workflowHash });
    if (!canvas.ok) return;
    const back = editorWorkflowStrategy(canvas.workflow);
    expect(back).toMatchObject({ ok: true, workflowHash: chat.workflowHash, stepCount: 2 });
    if (back.ok) expect(back.composition.bindings).toEqual(chat.bindings);
  });

  it('carries BRS by exact identity and 6-decimal precision into the workflow', () => {
    const solana = composeWorkflow({ version: 1, action: 'swap', network: 'solana', inputAsset: 'brs', outputAsset: 'USDC', amount: '0.000001' });
    expect(solana.ok).toBe(true);
    const text = JSON.stringify(solana);
    expect(text).toContain(MINT);
    // 0.000001 BRS is one base unit; a seventh decimal is refused, never rounded.
    expect(text).toMatch(/"amount":"1"/);
    expect(composeWorkflow({ version: 1, action: 'swap', network: 'solana', inputAsset: 'BRS', outputAsset: 'USDC', amount: '0.0000001' }).ok).toBe(false);
    const base = composeWorkflow({ version: 1, action: 'swap', network: 'base', inputAsset: 'BRS', outputAsset: 'USDC', amount: '1.5' });
    expect(base.ok).toBe(true);
    expect(JSON.stringify(base)).toContain(EVM);
    expect(JSON.stringify(base)).toMatch(/"amount":"1500000"/);
  });

  it('refuses BRS where FloFi does not register it (Arbitrum One, Robinhood Chain, Solana Devnet) and for Solana lending', () => {
    expect(composeWorkflow({ version: 1, action: 'swap', network: 'arbitrum-one', inputAsset: 'BRS', outputAsset: 'USDC', amount: '1' }).ok).toBe(false);
    expect(composeWorkflow({ version: 1, action: 'swap', network: 'robinhood', inputAsset: 'BRS', outputAsset: 'USDG', amount: '1' }).ok).toBe(false);
    expect(composeWorkflow({ version: 1, action: 'swap', network: 'solana-devnet', inputAsset: 'BRS', outputAsset: 'SOL', amount: '1' }).ok).toBe(false);
    expect(composeWorkflow({ version: 1, action: 'supply', network: 'solana', protocol: 'kamino', asset: 'BRS', amount: '1' }).ok).toBe(false);
  });
});

describe('BUILD-NORA-001 BRS in the deterministic chat grammar (Web Chat, Telegram and the Copilot sentences share it)', () => {
  // Seed-derived Ed25519 wallet keys (the same as commands.test.ts).
  const A = '2CERLkG39Jq8zc8FaVkmHjkpsptwQVFMwzvWQgdtmCzb', B = 'C4o8DvwfiPWCQPPH4AfDLBtG7vbCixVKYdwj1S4pDrty';
  const parse = (text: string) => parseLocalCommand(text, initialEditor().workflow, BASE_CONTEXT, OWNER);
  const node = (text: string) => editorReducer(initialEditor(), parse(text), BASE_CONTEXT).workflow.nodes.at(-1)!;
  it('swaps USDC to BRS and BRS to USDC on Solana, by the exact BRS mint at 6 decimals', () => {
    const command = parse('swap 100 USDC to BRS on Solana slippage 100 bps');
    expect(command).toMatchObject({ type: 'ADD_SOLANA_SWAP', input: { network: 'Solana', from: 'USDC', to: 'BRS', amount: '100', slippage: '100' } });
    expect(commandIsValid(command)).toBe(true);
    expect(JSON.stringify(node('swap 250 BRS to USDC on Solana slippage 50 bps'))).toContain(`"address":"${MINT}","decimals":6`);
    // Devnet has no BRS: never a real asset there.
    expect(() => parse('swap 1 BRS to SOL on Solana Devnet slippage 100 bps')).toThrow();
  });
  it('sends BRS and pays a BRS batch on Solana', () => {
    expect(parse(`send 50 BRS to ${A} on Solana`)).toMatchObject({ input: { network: 'Solana', asset: 'BRS', amount: '50', recipient: A } });
    expect(parse(`pay 1 BRS to ${A} and 2 BRS to ${B} on Solana`)).toMatchObject({ type: 'ADD_BATCH_PAYMENT',
      input: { network: 'Solana', asset: 'BRS', payments: [{ recipient: A, amount: '1' }, { recipient: B, amount: '2' }] } });
  });
});

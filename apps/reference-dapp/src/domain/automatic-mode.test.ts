// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { parseArbitrumTokenList } from '@defi-workflow-engine/action-registry';
import { describe, expect, it } from 'vitest';
import { automaticReply } from '../automations/copy.ts';
import { ENFORCEMENT } from '../delegation/capabilities.ts';
import { portuguese } from '../i18n/pt.ts';
import { registerNetworkCatalog } from './asset-catalogs.ts';
import { AUTOMATIC_RESULTS, automaticIssue, automaticReason, automaticResultText, automaticText, type AutomaticSubject } from './automatic-mode.ts';

const SOLANA = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const where = { unavailable: null, chains: ['eip155:8453'] }, wide = { unavailable: null, chains: ['eip155:8453', SOLANA], swaps: true }, plan = (step: Record<string, unknown>) => ({ kind: 'PLAN' as const, strategy: { version: 1, ...step } as never });
const schedule = (action: AutomaticSubject['action'], more: Partial<AutomaticSubject> = {}): AutomaticSubject => ({ kind: 'SCHEDULED_DCA', action, ...more });
const route = (asset: string, more: Record<string, string> = {}) => ({ kind: 'ROUTE' as const, asset, side: 'BUY', network: 'base', ...more });
const send = { action: 'transfer', network: 'base', asset: 'USDC', amount: '5', recipient: '0x' + '1'.repeat(40) };

describe('which automations can be automatic', () => {
  it('a repeated transfer and an Aave deposit on a network that is on, on a schedule or under one price condition', () => {
    for (const subject of [schedule(plan(send)), schedule({ kind: 'SUPPLY', network: 'base' }), { ...schedule(plan(send)), kind: 'PRICE_TRIGGER' }]) expect(automaticIssue(subject, 'eip155', where)).toBeNull();
    // A form that is not finished is not refused yet.
    expect(automaticIssue(schedule({ kind: 'SUPPLY', network: '' }), 'eip155', where)).toBeNull(); expect(automaticIssue(schedule({ kind: 'PLAN', strategy: null }), 'eip155', where)).toBeNull();
  });
  it('and, once turned on, swaps of registered tokens and what Solana allows', () => {
    for (const [subject, namespace] of [[schedule(route('WETH')), 'eip155'], [schedule(route('ETH', { side: 'SELL' })), 'eip155'], [{ ...schedule(route('WETH', { side: 'SELL' })), kind: 'PRICE_TRIGGER' }, 'eip155'], [schedule(plan({ action: 'swap', network: 'base', inputAsset: 'ETH', outputAsset: 'cbBTC' })), 'eip155'], [schedule(route('SOL', { network: 'solana' })), 'solana'],
      [schedule(plan({ ...send, network: 'solana', asset: 'SOL' })), 'solana'], [schedule(plan({ action: 'swap', network: 'solana', inputAsset: 'SOL', outputAsset: 'USDC' })), 'solana'], [schedule({ kind: 'ROUTE' }), 'eip155']] as const) expect(automaticIssue(subject, namespace, wide), JSON.stringify(subject)).toBeNull();
    // A token by the name its network uses for it, and by the one Aave does.
    const list = JSON.parse(readFileSync(new URL('../../../../packages/action-registry/test/fixtures/arbitrum-token-list-fixture.json', import.meta.url), 'utf8')) as { tokens: unknown[] };
    list.tokens.push({ chainId: 42161, address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', name: 'USDT0', symbol: 'USDT0', decimals: 6 }); registerNetworkCatalog(parseArbitrumTokenList(JSON.stringify(list), '2026-10-11T22:06:20.000Z'));
    for (const symbol of ['USDT', 'USDT0']) expect(automaticIssue(schedule(plan({ action: 'swap', network: 'arbitrum-one', inputAsset: 'USDC', outputAsset: symbol })), 'eip155', { ...wide, chains: ['eip155:42161'] }), symbol).toBeNull();
    // Solana without swaps still sends.
    expect(automaticIssue(schedule(plan({ ...send, network: 'solana', asset: 'USDC' })), 'solana', { ...wide, swaps: false })).toBeNull(); expect(automaticIssue(schedule(route('SOL', { network: 'solana' })), 'solana', { ...wide, swaps: false })).toBe('AUTOMATION_WALLET_SWAPS_OFF');
  });
  it('and nothing else, each with its own reason in both languages', () => {
    const cases: readonly (readonly [string, AutomaticSubject, string?, (typeof where | null | { unavailable: string | null; chains: readonly string[]; swaps?: boolean })?])[] = [
      ['AUTOMATION_WALLETS_OFF', schedule(plan(send)), 'eip155', null], ['AUTOMATION_WALLET_SCHEMA_REQUIRED', schedule(plan(send)), 'eip155', { unavailable: 'AUTOMATION_WALLET_SCHEMA_REQUIRED', chains: [] }],
      ['AUTOMATION_WALLET_EVM_ONLY', schedule(plan(send)), 'solana'], ['AUTOMATION_WALLET_SWAPS_OFF', schedule({ kind: 'ROUTE' })], ['AUTOMATION_WALLET_SWAPS_OFF', schedule(plan({ action: 'swap', network: 'base' }))],
      ['AUTOMATION_WALLET_ACTION_UNSUPPORTED', schedule(plan({ action: 'swap', network: 'base', inputAsset: 'ETH', outputAsset: 'WETH' })), 'eip155', wide],
      ['AUTOMATION_WALLET_ACTION_UNSUPPORTED', schedule(plan({ action: 'supply', network: 'solana', asset: 'USDC', amount: '5' })), 'solana', wide], ['AUTOMATION_WALLET_SLIPPAGE', schedule({ ...route('WETH'), slippageBps: 1_001 }), 'eip155', wide], ['AUTOMATION_WALLET_SLIPPAGE', schedule(plan({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', slippageBps: 2_000 })), 'eip155', wide],
      ['AUTOMATION_WALLET_ASSET_UNSUPPORTED', schedule(plan({ ...send, asset: `0x${'9'.repeat(40)}@18` })), 'eip155', wide], ['AUTOMATION_WALLET_ASSET_UNSUPPORTED', schedule(plan({ ...send, network: 'solana', asset: 'BONK' })), 'solana', wide],
      ['AUTOMATION_WALLET_NATIVE_OUTPUT', schedule(route('ETH')), 'eip155', wide], ['AUTOMATION_WALLET_NATIVE_OUTPUT', schedule(plan({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'ETH' })), 'eip155', wide], ['AUTOMATION_WALLET_PAIR_UNSUPPORTED', schedule(plan({ action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'DEGEN' })), 'eip155', wide],
      ['AUTOMATION_WALLET_PAIR_UNSUPPORTED', schedule({ kind: 'ROUTE', asset: 'TOKEN', side: 'BUY', token: { network: 'base', mint: '0x' + '9'.repeat(40), decimals: 18 } }), 'eip155', wide], ['AUTOMATION_WALLET_ACTION_UNSUPPORTED', schedule(route('BTC')), 'eip155', wide],
      ['AUTOMATION_WALLET_OWNER_NETWORK', schedule(route('SOL', { network: 'solana' })), 'eip155', wide], ['AUTOMATION_WALLET_OWNER_NETWORK', schedule(plan(send)), 'solana', wide], ['AUTOMATION_WALLET_CHAIN_OFF', schedule(route('WETH', { network: 'ethereum' })), 'eip155', wide],
      ['AUTOMATION_WALLET_ACTION_UNSUPPORTED', schedule(plan({ action: 'borrow', network: 'base' }))], ['AUTOMATION_WALLET_ASSET_UNSUPPORTED', schedule(plan({ ...send, asset: 'ETH' }))], ['AUTOMATION_WALLET_CHAIN_OFF', schedule(plan({ ...send, network: 'ethereum' }))],
      ['AUTOMATION_WALLET_EVM_ONLY', schedule(plan({ ...send, network: 'solana' }))], ['AUTOMATION_WALLET_ONE_STEP_ONLY', schedule({ kind: 'PLAN', strategy: { version: 2, steps: [send, send] } as never })], ['DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED', schedule({ kind: 'SAVED_WORKFLOW' })],
      ['DELEGATION_NOT_APPLICABLE', { kind: 'DAILY_WATCH', action: null }], ['DELEGATION_NOT_APPLICABLE', schedule(null)], ['DELEGATION_NOT_APPLICABLE', { ...schedule(plan(send)), several: true }],
    ];
    for (const [code, subject, namespace = 'eip155', at = where] of cases) {
      expect(automaticIssue(subject, namespace, at)).toBe(code);
      expect(automaticText(code, 'EN')).toMatch(/^[A-Z].*\.$/); expect(automaticText(code, 'PT')).toMatch(/^[A-ZÁÉÍÓÚ].*\.$/); expect(automaticText(code, 'PT')).not.toBe(automaticText(code, 'EN'));
      // The form shows the reason alone, so it is one short sentence, or two where the second says what to do instead.
      for (const language of ['EN', 'PT'] as const) expect(automaticText(code, language)!.length, code).toBeLessThanOrEqual(70);
    }
    expect(automaticText('SOMETHING_NEW', 'EN')).toBeNull(); expect(automaticText('toString', 'EN')).toBeNull();
  });
  it('every limit the review names is said in Portuguese, under who enforces it', () => {
    const { provider = [], balance = [], application, onChain } = ENFORCEMENT.EVM_PRIVY_AUTOMATION_WALLET_V1;
    expect(onChain).toEqual([]); // Nothing on-chain enforces it, and the review never says it does.
    for (const rule of [...provider, ...balance, ...application, 'least you receive per execution', 'max price difference from a fresh quote']) expect(portuguese[rule], rule).toBeTruthy();
  });
});

describe('what a person is told about a run nobody asked them about', () => {
  it('a Solana transaction that expired moved nothing and cost nothing', () => {
    expect(automaticResultText('STOPPED', 'SUBMISSION_EXPIRED', 'EN')).toEqual(['did not run: it did not reach the network in time.', 'Nothing left the wallet and no fee was paid.']); expect(automaticResultText('STOPPED', 'SWAP_BELOW_MINIMUM', 'PT')).toEqual(['não foi executada: o preço estava abaixo do mínimo que você aceita.', 'Nada foi enviado.']);
  });
  it('says how it ended, never an amount, an address or a balance, and never that nothing was sent when something was', () => {
    for (const language of ['EN', 'PT'] as const) for (const result of AUTOMATIC_RESULTS) { const { text } = automaticReply(language, result, 'AUTOMATION_WALLET_BALANCE_LOW'); expect(text).not.toContain('Rent'); expect(text).not.toMatch(/0x|\d/); }
    expect(automaticReply('EN', 'DONE', null).text).toBe('A FloFi automation ran by itself, within your limits.\nYou did not have to sign anything. The receipt is in FloFi.');
    expect(automaticReply('PT', 'STOPPED', 'AUTOMATION_WALLET_BALANCE_LOW').text).toBe('Uma automação do FloFi não foi executada: a carteira de automação não tem saldo suficiente do token.\nNada foi enviado.');
    expect(automaticResultText('STOPPED', 'SUBMISSION_REVERTED', 'EN').join(' ')).not.toContain('Nothing was sent'); expect(automaticResultText('ATTENTION', null, 'EN').join(' ')).toContain('will not send another');
    // A reason FloFi has no words for is left out, not invented.
    expect(automaticResultText('STOPPED', 'SOMETHING_NEW', 'EN')[0]).toBe('did not run.'); expect(automaticReason('SOMETHING_NEW', 'EN')).toBeNull();
  });
});

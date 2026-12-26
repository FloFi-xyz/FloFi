// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { automaticReply } from '../automations/copy.ts';
import { ENFORCEMENT } from '../delegation/capabilities.ts';
import { portuguese } from '../i18n/pt.ts';
import { AUTOMATIC_RESULTS, automaticIssue, automaticReason, automaticResultText, automaticText, type AutomaticSubject } from './automatic-mode.ts';

const where = { unavailable: null, chains: ['eip155:8453'] }, plan = (step: Record<string, unknown>) => ({ kind: 'PLAN' as const, strategy: { version: 1, ...step } as never });
const schedule = (action: AutomaticSubject['action'], more: Partial<AutomaticSubject> = {}): AutomaticSubject => ({ kind: 'SCHEDULED_DCA', action, ...more });
const send = { action: 'transfer', network: 'base', asset: 'USDC', amount: '5', recipient: '0x' + '1'.repeat(40) };

describe('which automations can be automatic', () => {
  it('a repeated transfer and an Aave deposit on a network that is on, on a schedule or under one price condition', () => {
    for (const subject of [schedule(plan(send)), schedule({ kind: 'SUPPLY', network: 'base' }), { ...schedule(plan(send)), kind: 'PRICE_TRIGGER' }]) expect(automaticIssue(subject, 'eip155', where)).toBeNull();
    // A form that is not finished is not refused yet.
    expect(automaticIssue(schedule({ kind: 'SUPPLY', network: '' }), 'eip155', where)).toBeNull(); expect(automaticIssue(schedule({ kind: 'PLAN', strategy: null }), 'eip155', where)).toBeNull();
  });
  it('and nothing else, each with its own reason in both languages', () => {
    const cases: readonly (readonly [string, AutomaticSubject, string?, (typeof where | null | { unavailable: string; chains: readonly string[] })?])[] = [
      ['AUTOMATION_WALLETS_OFF', schedule(plan(send)), 'eip155', null], ['AUTOMATION_WALLET_SCHEMA_REQUIRED', schedule(plan(send)), 'eip155', { unavailable: 'AUTOMATION_WALLET_SCHEMA_REQUIRED', chains: [] }],
      ['AUTOMATION_WALLET_EVM_ONLY', schedule(plan(send)), 'solana'], ['AUTOMATION_WALLET_SWAP_UNSUPPORTED', schedule({ kind: 'ROUTE' })], ['AUTOMATION_WALLET_SWAP_UNSUPPORTED', schedule(plan({ action: 'swap', network: 'base' }))],
      ['AUTOMATION_WALLET_ACTION_UNSUPPORTED', schedule(plan({ action: 'borrow', network: 'base' }))], ['AUTOMATION_WALLET_ASSET_UNSUPPORTED', schedule(plan({ ...send, asset: 'ETH' }))], ['AUTOMATION_WALLET_CHAIN_OFF', schedule(plan({ ...send, network: 'ethereum' }))],
      ['AUTOMATION_WALLET_EVM_ONLY', schedule(plan({ ...send, network: 'solana' }))], ['AUTOMATION_WALLET_ONE_STEP_ONLY', schedule({ kind: 'PLAN', strategy: { version: 2, steps: [send, send] } as never })], ['DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED', schedule({ kind: 'SAVED_WORKFLOW' })],
      ['DELEGATION_NOT_APPLICABLE', { kind: 'DAILY_WATCH', action: null }], ['DELEGATION_NOT_APPLICABLE', schedule(null)], ['DELEGATION_NOT_APPLICABLE', { ...schedule(plan(send)), several: true }],
    ];
    for (const [code, subject, namespace = 'eip155', at = where] of cases) {
      expect(automaticIssue(subject, namespace, at)).toBe(code);
      expect(automaticText(code, 'EN')).toMatch(/^[A-Z].*\.$/); expect(automaticText(code, 'PT')).toMatch(/^[A-ZÁÉÍÓÚ].*\.$/); expect(automaticText(code, 'PT')).not.toBe(automaticText(code, 'EN'));
    }
    expect(automaticText('SOMETHING_NEW', 'EN')).toBeNull(); expect(automaticText('toString', 'EN')).toBeNull();
  });
  it('every limit the review names is said in Portuguese, under who enforces it', () => {
    const { provider = [], balance = [], application, onChain } = ENFORCEMENT.EVM_PRIVY_AUTOMATION_WALLET_V1;
    expect(onChain).toEqual([]); // Nothing on-chain enforces it, and the review never says it does.
    for (const rule of [...provider, ...balance, ...application]) expect(portuguese[rule], rule).toBeTruthy();
  });
});

describe('what a person is told about a run nobody asked them about', () => {
  it('says how it ended, never an amount, an address or a balance, and never that nothing was sent when something was', () => {
    const rule = { name: 'Rent' } as never;
    for (const language of ['EN', 'PT'] as const) for (const result of AUTOMATIC_RESULTS) { const { text } = automaticReply(language, rule, result, 'AUTOMATION_WALLET_BALANCE_LOW'); expect(text).toContain('“Rent”'); expect(text).not.toMatch(/0x|\d/); }
    expect(automaticReply('EN', rule, 'DONE', null).text).toBe('FloFi automation “Rent” ran by itself, within your limits.\nYou did not have to sign anything. The receipt is in FloFi.');
    expect(automaticReply('PT', rule, 'STOPPED', 'AUTOMATION_WALLET_BALANCE_LOW').text).toBe('Automação do FloFi “Rent” não foi executada: a carteira de automação não tem saldo suficiente do token.\nNada foi enviado.');
    expect(automaticResultText('STOPPED', 'SUBMISSION_REVERTED', 'EN').join(' ')).not.toContain('Nothing was sent'); expect(automaticResultText('ATTENTION', null, 'EN').join(' ')).toContain('will not send another');
    // A reason FloFi has no words for is left out, not invented.
    expect(automaticResultText('STOPPED', 'SOMETHING_NEW', 'EN')[0]).toBe('did not run.'); expect(automaticReason('SOMETHING_NEW', 'EN')).toBeNull();
  });
});

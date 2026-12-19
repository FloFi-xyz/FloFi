// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { parseCloakIntent, privateAgentQuestion, privateFollowUp } from './cloak-intent';
import { requestsPrivacy } from './copilot-conversation';

describe('BUILD-PRIVACY-004 local Cloak intent', () => {
  it.each([
    ['Deposit 100 USDC into my private balance', { kind: 'deposit', asset: 'USDC', amount: '100' }],
    ['Send 20 USDC privately', { kind: 'transfer', asset: 'USDC', amount: '20' }],
    ['Show my private balance', { kind: 'balance' }],
    ['Withdraw my private SOL', { kind: 'withdraw', asset: 'SOL' }],
    ['Withdraw all my private USDT', { kind: 'withdraw', asset: 'USDT' }],
    ['Swap SOL using Cloak', { kind: 'swap', output: 'USDC' }],
    ['Swap 2 SOL to USDT using Cloak', { kind: 'swap', amount: '2', output: 'USDT' }],
    ['Coloque 200 USDC no meu saldo privado', { kind: 'deposit', asset: 'USDC', amount: '200' }],
    ['Envie 50 USDC de forma privada', { kind: 'transfer', asset: 'USDC', amount: '50' }],
    ['Quanto tenho de saldo privado?', { kind: 'balance' }],
    ['Saque 1,5 SOL do meu saldo privado', { kind: 'withdraw', asset: 'SOL', amount: '1.5' }],
  ])('reads %s', (text, expected) => {
    expect(requestsPrivacy(text)).toBe(true);
    expect(parseCloakIntent(text)).toEqual(expected);
  });

  it('keeps a private recipient and a withdrawal destination exactly as written', () => {
    const cloak = 'cloak_' + '3'.repeat(60), wallet = 'EZcZ7mFpYvAo2dN3cZ5x8Kq1R4u9T6wB2hJ5sL8yP3n';
    expect(parseCloakIntent(`Send 5 USDT privately to ${cloak}`)).toMatchObject({ kind: 'transfer', recipient: cloak });
    expect(parseCloakIntent(`Withdraw 3 USDC from my private balance to ${wallet}`)).toMatchObject({ kind: 'withdraw', recipient: wallet, amount: '3' });
  });

  it('offers nothing for requests Cloak cannot serve', () => {
    for (const text of ['Swap private USDC to SOL using Cloak', 'Bridge my private balance to Base'])
      expect(parseCloakIntent(text)?.kind === 'swap' ? parseCloakIntent(text)!.amount : null).toBeFalsy();
    expect(parseCloakIntent('What is the weather?')).toBeNull();
  });
});

describe('BUILD-PRIVACY-004 handoff links', () => {
  it('carries only the operation kind in a fragment', async () => {
    const { cloakHandoffUrl, readCloakHandoff } = await import('./cloak-intent');
    const url = cloakHandoffUrl('https://staging.example', { kind: 'withdraw', asset: 'USDC', amount: '3' });
    expect(url.startsWith('https://staging.example/app/dashboard#cloak=')).toBe(true);
    expect(new URL(url).search).toBe('');
    expect(readCloakHandoff(new URL(url).hash)).toEqual({ kind: 'withdraw' });
    expect(url).toBe(cloakHandoffUrl('https://staging.example', { kind: 'withdraw' }));
  });
  it('refuses anything outside the closed shape', async () => {
    const { readCloakHandoff } = await import('./cloak-intent');
    const encode = (value: unknown) => '#cloak=' + btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    for (const bad of [{ kind: 'drain' }, { kind: 'deposit', asset: 'BONK' }, { kind: 'deposit', amount: '1e9' }, { kind: 'withdraw', recipient: '<script>' },
      { kind: 'deposit', extra: 1 }]) expect(readCloakHandoff(encode(bad))).toBeNull();
    expect(readCloakHandoff('#other=1')).toBeNull();
  });
});

describe('BUILD-PRIVACY-005 chat batch', () => {
  it('turns several private payees into one batch card', () => {
    const a = 'cloak_' + '4'.repeat(60), b = 'cloak_' + '5'.repeat(60);
    expect(parseCloakIntent(`Send 20 USDC to ${a} and 30 USDC to ${b} privately`)).toEqual({ kind: 'batch', asset: 'USDC', lines: `${a} 20\n${b} 30` });
  });
});

it('keeps composition, corrections and schedule requests in the local privacy boundary', () => {
  expect(parseCloakIntent('Deposit some SOL into my private balance and swap part of it to USDC')).toEqual({
    kind: 'deposit', asset: 'SOL', next: { kind: 'swap', output: 'USDC' } });
  expect(parseCloakIntent('Pay my three suppliers privately')).toEqual({ kind: 'batch' });
  expect(parseCloakIntent('Quero pagar minha equipe de forma privada')).toEqual({ kind: 'batch' });
  expect(parseCloakIntent('Withdraw half of my private balance')).toEqual({ kind: 'withdraw', amount: 'half' });
  expect(privateFollowUp("Change the second recipient's amount to 50 USDC", { kind: 'batch', asset: 'USDC', lines: 'a 1\nb 2' })?.lines).toBe('a 1\nb 50');
  const prior = privateFollowUp('Altere o valor para 100 USDC.', { kind: 'transfer' });
  expect(prior).toEqual({ kind: 'transfer', amount: '100', asset: 'USDC' });
  expect(privateFollowUp('Schedule this private payment every month.', prior!)?.scheduled).toBe(true);
  expect(privateFollowUp('Faça o mesmo pagamento privado da última vez.', prior!)).toEqual(prior);
  expect(parseCloakIntent('Swap private USDC to SOL using Cloak')).toBeNull();
});

it('serializes dependencies without confidential operation fields', async () => {
  const { privateSteps, privateWorkflow } = await import('./cloak-workflow');
  const steps = privateSteps({ kind: 'deposit', amount: '913.005', next: { kind: 'transfer', recipient: 'cloak_secret', amount: '87.001' } });
  const ir = privateWorkflow('flow', 1, steps);
  expect(ir.nodes[1]!.dependencies).toEqual([ir.nodes[0]!.nodeId]);
  expect(JSON.stringify(ir)).not.toMatch(/913|87[.]001|cloak_secret/);
  expect(ir.nodes.every(node => node.requiredAuthorizationClass === 'MODE_A' && node.failurePolicy === 'ABORT')).toBe(true);
});

it('refuses ambiguous party or network changes', () => {
  const prior = { kind: 'withdraw' as const, recipient: 'previous' };
  expect(privateFollowUp('Change the recipient to B and amount to 100 USDC', prior)).toBeNull();
  expect(privateFollowUp('Change to 23 USDC on Ethereum', prior)).toBeNull();
});

it('only sends an abstract clarification vocabulary to the agent', () => {
  const question = privateAgentQuestion({ kind: 'transfer', recipient: 'cloak_private', amount: '812.1042', lines: 'hidden' }, 'PT');
  expect(question?.missing).toEqual(['ASSET']);
  expect(JSON.stringify(question)).not.toMatch(/cloak_private|812|hidden/);
});

it('requires reconciliation for the same public Solana prefix and revision', async () => {
  const { publicPrefix, prefixSettled } = await import('./cloak-workflow');
  const { SOLANA_MAINNET_CHAIN } = await import('@defi-workflow-engine/action-registry');
  const prefix = publicPrefix({ workflowId: 'original', revision: 1, nodes: [{ nodeId: 'swap', chainId: SOLANA_MAINNET_CHAIN }] })!;
  const record = { key: 'run', workflowId: 'original', revision: 1, settled: true, started: true, runKeys: [],
    nodes: { swap: { phase: 'RECONCILED', visual: 'done', text: { key: 'Done', args: [] } } } } as const;
  expect(prefixSettled(prefix,prefix,record)).toBe(true);
  expect(prefixSettled(prefix,prefix,{ ...record, revision: 2 })).toBe(false);
  expect(prefixSettled(prefix,prefix,{ ...record, settled: false })).toBe(false);
  expect(prefixSettled(prefix,prefix,null)).toBe(false);
});

it('routes private schedules, balance shorthand and grouped payments locally', () => {
  for (const [text,expected] of [
    ['Schedule a private payment every month', { kind: 'transfer', scheduled: true, frequency: 'MONTHLY' }],
    ['Agende um pagamento privado semanal', { kind: 'transfer', scheduled: true, frequency: 'WEEKLY' }],
    ['Pay these recipients privately', { kind: 'batch' }],
    ['Saldo privado', { kind: 'balance' }],
    ['Swap my private SOL to USDC', { kind: 'swap', output: 'USDC' }],
  ] as const) {
    expect(requestsPrivacy(text)).toBe(true);
    expect(parseCloakIntent(text)).toEqual(expected);
  }
  const a = 'cloak_' + '4'.repeat(60), b = 'cloak_' + '5'.repeat(60);
  expect(parseCloakIntent(`Pay 5 USDC each to ${a} and ${b} privately`)).toEqual({ kind: 'batch', asset: 'USDC', amount: '5', lines: a + '\n' + b });
  expect(parseCloakIntent(`Pay 5 USDC to ${a} and ${b} privately`)).toBeNull();
  expect(parseCloakIntent('Deposit 1 SOL into private balance daily')).toBeNull();
  expect(privateFollowUp('every week', { kind: 'transfer', amount: '1' })).toEqual({ kind: 'transfer', amount: '1', scheduled: true, frequency: 'WEEKLY' });
});

it('reads the Portuguese balance and swap wording, and never turns another swap target into USDC', () => {
  for (const text of ['Qual é o meu saldo privado?', 'qual o saldo privado', 'Saldo privado?', 'Veja meu saldo privado']) expect(parseCloakIntent(text)).toEqual({ kind: 'balance' });
  expect(parseCloakIntent('Troque meu SOL privado por USDC')).toEqual({ kind: 'swap', output: 'USDC' });
  expect(parseCloakIntent('Venda 0,5 SOL privado por USDT')).toEqual({ kind: 'swap', amount: '0.5', output: 'USDT' });
  for (const text of ['Troque meu SOL privado por JUP', 'Swap my private SOL for WIF', 'Swap my private SOL into JitoSOL']) expect(parseCloakIntent(text)).toBeNull();
});

it('never guesses at a grouped number, a payment to a vendor, a reversed sale or a destination it cannot pay', () => {
  const a = 'cloak_' + '4'.repeat(60);
  for (const text of ['Send 1,000 USDC privately', 'Envie 1.000,50 USDC de forma privada', 'Send 10 000 USDC privately']) expect(parseCloakIntent(text)).toBeNull();
  expect(parseCloakIntent('Send 0.125 SOL privately')).toEqual({ kind: 'transfer', asset: 'SOL', amount: '0.125' });
  // "vendor" and "seller" are not the verb "sell"; USDC is never what a private swap sells.
  expect(parseCloakIntent('Pay my vendor 50 USDC privately')).toEqual({ kind: 'transfer', asset: 'USDC', amount: '50' });
  expect(parseCloakIntent('Pague o vendedor 50 USDC de forma privada')).toEqual({ kind: 'transfer', asset: 'USDC', amount: '50' });
  for (const text of ['Sell 100 USDC privately', 'Venda 100 USDC de forma privada', 'Swap 5 USDC to USDT using Cloak']) expect(parseCloakIntent(text)).toBeNull();
  // A withdrawal pays a public Solana address: a cloak_ or EVM destination is not silently replaced by the person's own wallet.
  expect(parseCloakIntent(`Withdraw 5 USDC from my private balance to ${a}`)).toBeNull();
  expect(parseCloakIntent('Withdraw 5 USDC privately to 0x' + '1'.repeat(40))).toBeNull();
  expect(parseCloakIntent('Send 5 USDC privately for my retirement')).toEqual({ kind: 'transfer', asset: 'USDC', amount: '5' });
});

it('schedules only when a schedule is asked for, and applies a recurrence follow-up only when it is the whole message', () => {
  const a = 'cloak_' + '4'.repeat(60);
  expect(parseCloakIntent(`Pay his monthly salary privately: 500 USDC to ${a}`)).toEqual({ kind: 'transfer', asset: 'USDC', amount: '500', recipient: a });
  expect(parseCloakIntent('Withdraw my private SOL for my daily expenses')).toEqual({ kind: 'withdraw', asset: 'SOL' });
  expect(parseCloakIntent(`Send 5 USDC privately to ${a} for the affiliate program`)).toEqual({ kind: 'transfer', asset: 'USDC', amount: '5', recipient: a });
  expect(parseCloakIntent(`Send 5 USDC privately to ${a} every week`)).toEqual({ kind: 'transfer', asset: 'USDC', amount: '5', recipient: a, scheduled: true, frequency: 'WEEKLY' });
  expect(parseCloakIntent(`Envie 5 USDC de forma privada para ${a} mensalmente`)).toMatchObject({ scheduled: true, frequency: 'MONTHLY' });
  const prior = { kind: 'transfer', asset: 'USDC', amount: '5', recipient: a } as const;
  expect(privateFollowUp('semanal', prior)).toEqual({ ...prior, scheduled: true, frequency: 'WEEKLY' });
  expect(privateFollowUp('buy 10 USDC of SOL every week', prior)).toBeUndefined();
  expect(privateFollowUp('Change to 10 USDC and make it weekly', prior)).toEqual({ ...prior, amount: '10', scheduled: true, frequency: 'WEEKLY' });
  expect(privateFollowUp('actually 7 not 5', prior)).toBeNull();
  expect(privateFollowUp('mude para 1,000', prior)).toBeNull();
});

it('applies a bare corrected amount to the private draft and leaves addresses alone', () => {
  const prior = { kind: 'transfer', asset: 'USDC', amount: '5' } as const;
  expect(privateFollowUp('actually 7', prior)).toEqual({ ...prior, amount: '7' });
  expect(privateFollowUp('na verdade 7,5', prior)).toEqual({ ...prior, amount: '7.5' });
  expect(privateFollowUp('mude para 10.', prior)).toEqual({ ...prior, amount: '10' });
  // A Solana address that starts with a digit is a withdrawal destination, never an amount.
  const address = '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV';
  expect(privateFollowUp(address, { kind: 'withdraw', asset: 'SOL' })).toEqual({ kind: 'withdraw', asset: 'SOL', recipient: address });
  expect(privateFollowUp('what is the fee?', prior)).toBeUndefined();
});

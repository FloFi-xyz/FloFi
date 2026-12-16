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

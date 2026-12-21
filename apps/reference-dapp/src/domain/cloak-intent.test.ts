// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { ownPublicDestination, parseCloakIntent, privateAgentQuestion, privateFollowUp, privateShareTurn, type SharePending } from './cloak-intent';
import { requestsPrivacy } from './copilot-conversation';

describe('BUILD-PRIVACY-004 local Cloak intent', () => {
  it.each([
    ['Deposit 100 USDC into my private balance', { kind: 'deposit', asset: 'USDC', amount: '100' }],
    ['Send 20 USDC privately', { kind: 'transfer', asset: 'USDC', amount: '20' }],
    ['Show my private balance', { kind: 'balance' }],
    ['Withdraw my private SOL', { kind: 'withdraw', asset: 'SOL' }],
    ['Withdraw all my private USDT', { kind: 'withdraw', asset: 'USDT' }],
    ['Use Cloak to swap 1 SOL for USDC', { kind: 'swap', amount: '1', output: 'USDC' }],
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

describe('BUILD-PRIVACY-011 local instructions and corrections', () => {
  it.each([
    ['Could you send 0.01 SOL confidentially?', { kind: 'transfer', amount: '0.01', asset: 'SOL' }],
    ['Deposit 0.05 SOL to Cloak', { kind: 'deposit', amount: '0.05', asset: 'SOL' }],
    ['Adicione 15 de USDC ao saldo confidencial.', { kind: 'deposit', amount: '15', asset: 'USDC' }],
    ['Quanto USDT ainda tenho no Cloak?', { kind: 'balance' }],
    ['How much SOL do I have in Cloak?', { kind: 'balance' }],
    ['Privately send USDC 20', { kind: 'transfer', amount: '20', asset: 'USDC' }],
    ['Pode mandar 2,5 SOL em sigilo?', { kind: 'transfer', amount: '2.5', asset: 'SOL' }],
    ['Agende a folha de pagamento confidencial todo mês', { kind: 'batch', scheduled: true, frequency: 'MONTHLY' }],
    ['Schedule a confidential payment every week', { kind: 'transfer', scheduled: true, frequency: 'WEEKLY' }],
    ['Withdraw 1 USDC from my private balance to Maria', { kind: 'withdraw', asset: 'USDC', amount: '1' }],
  ])('intercepts %s before the public assistant', (text, seed) => {
    expect(requestsPrivacy(text)).toBe(true);
    expect(parseCloakIntent(text)).toEqual(seed);
  });

  it('refuses ambiguous amounts, directions and operations', () => {
    for (const text of ['Send -1 USDC privately', 'Send 10 USDC or 20 USDC privately', 'Send 1 SOL or USDT confidentially',
      'Withdraw and deposit 1 SOL privately', 'Deposit 1 USDC to cloak_broken', "Don't pay 1 SOL privately"]) {
      expect(requestsPrivacy(text), text).toBe(true);
      expect(parseCloakIntent(text), text).toBeNull();
    }
  });

  it('keeps follow-ups scoped to fields of one local draft', () => {
    const recipient = 'cloak_' + '7'.repeat(60);
    const transfer = { kind: 'transfer', amount: '2', asset: 'SOL', recipient } as const;
    expect(privateFollowUp('Same recipient, 3 USDC', transfer)).toEqual({ ...transfer, asset: 'USDC', amount: '3' });
    expect(privateFollowUp('Corrigindo, 0,1 SOL', transfer)).toEqual({ ...transfer, amount: '0.1' });
    expect(privateFollowUp('And my balance?', transfer)).toEqual({ kind: 'balance' });
    expect(privateFollowUp('USDT instead', { kind: 'swap', output: 'USDC' })).toEqual({ kind: 'swap', output: 'USDT' });
    expect(privateFollowUp('metade', { kind: 'withdraw' })).toEqual({ kind: 'withdraw', amount: 'half' });
    expect(privateAgentQuestion({ kind: 'withdraw', asset: 'SOL', amount: '1' }, 'EN')?.missing).toEqual(['PUBLIC_ADDRESS']);
  });
});

it('binds order-only private transitions to the entire public prefix and never infers a payout value', async () => {
  const { samePrefix, privateWorkflow, privateSteps, prefixSettled } = await import('./cloak-workflow');
  const required = { workflowId: 'original', revision: 1, nodes: ['one', 'two'] };
  expect(samePrefix(required, { ...required, nodes: ['two','one'] })).toBe(false);
  expect(samePrefix(required, { ...required, revision: 2 })).toBe(false);
  const step = { phase: 'RECONCILED', visual: 'done', text: { key: 'Done', args: [] } } as const;
  const execution = { ...required, key: 'run', runKeys: [], started: true, settled: true, nodes: { one: step, two: step } };
  expect(prefixSettled(required,required,execution)).toBe(true);
  expect(prefixSettled(required,required,{ ...execution, nodes: { one: step } })).toBe(false);
  expect(prefixSettled(required,required,{ ...execution, nodes: { one: step, two: { ...step, phase: 'OUTCOME_UNKNOWN' } } })).toBe(false);
  const workflow = privateWorkflow('flow', 1, privateSteps({ kind: 'deposit', amount: '987.65', next: {
    kind: 'withdraw', recipient: 'public-destination', next: { kind: 'swap', output: 'USDT' } } }));
  expect(workflow.resourceEdges).toEqual([]);
  expect(workflow.nodes.map(node => node.dependencies)).toEqual([[], ['private-1'], ['private-2']]);
  expect(JSON.stringify(workflow)).not.toMatch(/987[.]65|public-destination|USDT/);
});

it('keeps private variations local and clarifies ambiguous corrections', () => {
  for (const text of ['send 2 SOL to Bob (private)', 'send 2 SOL to Bob confidential', 'withdraw 9 SOL out of Cloak',
    'saque 4 SOL do meu Cloak', 'how much is left in my Cloak account?']) expect(requestsPrivacy(text)).toBe(true);
  expect(privateFollowUp('actually 7 USDC to cloak_X', { kind: 'transfer', recipient: 'old', amount: '1', asset: 'SOL' })).toBeNull();
  expect(parseCloakIntent('deposit 5 SOL 10 privately')).toBeNull();
});

it('clarifies unknown destinations and expands equal amounts for one payee correction', () => {
  expect(privateFollowUp('actually 7 USDC to Bob', { kind: 'transfer', recipient: 'old', amount: '1', asset: 'SOL' })).toBeNull();
  const lines = 'cloak_' + 'A'.repeat(44) + '\ncloak_' + 'B'.repeat(44);
  const seed = { kind: 'batch', asset: 'SOL', amount: '2', lines } as const;
  expect(privateFollowUp('change first to 3 SOL', seed)).toEqual({ kind: 'batch', asset: 'SOL', lines: lines.replace('\n',' 3\n') + ' 2' });
  expect(privateFollowUp('change first to 3 SOL to Bob', seed)).toBeNull();
});

describe('BUILD-FLOFI-PRIVATE-EXPERIENCE-002 private balance shares', () => {
  const cloak = 'cloak_' + 'C'.repeat(44), solana = '7'.repeat(43);
  it.each([
    ['Deposite 25% do meu USDC', { kind: 'deposit', asset: 'USDC', amount: '25%' }],
    ['Transfira 75% do meu USDC privado', { kind: 'transfer', asset: 'USDC', amount: '75%' }],
    ['Withdraw 75% of my USDC', { kind: 'withdraw', asset: 'USDC', amount: '75%', recipient: '' }],
    ['Troque um quarto do meu SOL por USDC', { kind: 'swap', amount: '25%', output: 'USDC' }],
    ['Swap three quarters of my SOL to USDT', { kind: 'swap', amount: '75%', output: 'USDT' }],
    ['Saque todo o meu SOL', { kind: 'withdraw', asset: 'SOL', amount: '100%', recipient: '' }],
    ['Deposit half of my SOL', { kind: 'deposit', asset: 'SOL', amount: '50%' }],
    ['deposite 100 por cento do meu USDT', { kind: 'deposit', asset: 'USDT', amount: '100%' }],
    [`Send 50% of my USDC to ${cloak}`, { kind: 'transfer', asset: 'USDC', amount: '50%', recipient: cloak }],
    [`Sacar metade do meu SOL para ${solana}`, { kind: 'withdraw', asset: 'SOL', amount: '50%', recipient: solana }],
  ])('%s', (text, seed) => expect(privateShareTurn(text, undefined)).toEqual({ seed, correction: false }));

  it('corrects only the selected step, keeping its operation, asset and recipient', () => {
    const transfer = { kind: 'transfer', asset: 'USDC', amount: '5', recipient: cloak } as const;
    for (const [text, amount] of [['Na verdade, use 25%', '25%'], ['Mude para 100%', '100%'], ['Use half of my balance', '50%'], ['actually 75%', '75%'], ['tudo', '100%']] as const)
      expect(privateShareTurn(text, transfer)).toEqual({ seed: { ...transfer, amount }, correction: true });
    // The same operation without an asset is the step's asset; another operation never inherits the old recipient.
    expect(privateShareTurn('Deposite metade do meu saldo', { kind: 'deposit', asset: 'SOL', amount: '1' })).toEqual({ seed: { kind: 'deposit', asset: 'SOL', amount: '50%' }, correction: false });
    expect(privateShareTurn('Withdraw 25% of my USDC', transfer)).toEqual({ seed: { kind: 'withdraw', asset: 'USDC', amount: '25%', recipient: '' }, correction: false });
    // The same operation keeps the selected step's destination and output.
    const withdraw = { kind: 'withdraw', asset: 'SOL', amount: '1', recipient: solana } as const;
    expect(privateShareTurn('Saque tudo', withdraw)).toEqual({ seed: { ...withdraw, amount: '100%' }, correction: false });
    expect(privateShareTurn('Transfira 75% do meu USDC privado', transfer)).toEqual({ seed: { ...transfer, amount: '75%' }, correction: false });
    expect(privateShareTurn('Troque metade do meu SOL', { kind: 'swap', amount: '1', output: 'USDT' })).toEqual({ seed: { kind: 'swap', amount: '50%', output: 'USDT' }, correction: false });
    expect(privateShareTurn('Use half of my SOL', { kind: 'swap', amount: '1', output: 'USDC' })).toEqual({ seed: { kind: 'swap', amount: '50%', output: 'USDC' }, correction: true });
  });

  it('asks for the missing fact and continues with the answer', () => {
    const asset = privateShareTurn('Deposite metade do meu saldo', undefined);
    expect(asset).toEqual({ question: 'asset', pending: { kind: 'deposit', amount: '50%' } });
    expect(privateShareTurn('USDC', undefined, 'pending' in asset! ? asset.pending : null)).toEqual({ seed: { kind: 'deposit', asset: 'USDC', amount: '50%' }, correction: false });
    expect(privateShareTurn('Saque tudo', undefined)).toEqual({ question: 'asset', pending: { kind: 'withdraw', amount: '100%' } });
    const operation = privateShareTurn('Use half of my balance', undefined);
    expect(operation).toEqual({ question: 'operation', pending: { amount: '50%' } });
    const pending = 'pending' in operation! ? operation.pending! : null;
    expect(privateShareTurn('saque', undefined, pending)).toEqual({ question: 'asset', pending: { kind: 'withdraw', amount: '50%' } });
    expect(privateShareTurn('swap', undefined, pending)).toEqual({ seed: { kind: 'swap', amount: '50%', output: 'USDC' }, correction: false });
    // Anything else is not an answer: the ordinary parser reads it.
    expect(privateShareTurn('Deposit 5 USDC', undefined, pending)).toBeUndefined();
  });

  it('never turns a share into a token amount, and refuses what it cannot apply', () => {
    for (const text of ['Deposit 5 USDC', 'How much SOL do I have?', 'Withdraw 0.5 SOL', 'send 2 USDC to ' + cloak]) expect(privateShareTurn(text, undefined)).toBeUndefined();
    for (const text of ['Withdraw 30% of my SOL', 'Deposit 120% USDC', 'use 10%']) expect(privateShareTurn(text, undefined)).toEqual({ question: 'share' });
    expect(privateShareTurn('Pay 50% of my USDC as payroll', undefined)).toEqual({ question: 'batch' });
    expect(privateShareTurn('use 25%', { kind: 'batch', asset: 'USDC', lines: cloak })).toEqual({ question: 'batch' });
    for (const text of ['Troque 25% do meu USDC por SOL', 'Swap all my USDT', 'Troque metade do meu USDC'])
      expect(privateShareTurn(text, undefined), text).toEqual({ question: 'swap-source' });
    expect(privateShareTurn('Swap half my SOL for JUP', undefined)).toBeNull();
    // Acknowledgements and settings are not amounts: the selected step keeps what the person typed.
    const transfer = { kind: 'transfer', asset: 'USDC', amount: '10', recipient: cloak } as const, swap = { kind: 'swap', amount: '1', output: 'USDC' } as const;
    for (const text of ['Tudo bem', 'Tudo certo', 'ok, tudo certo', 'All good', 'all set', 'Change the recipient, all of it'])
      expect(privateShareTurn(text, transfer), text).toBeUndefined();
    for (const text of ['Set max slippage', 'Use 25% slippage', 'tolerância de 50%']) expect(privateShareTurn(text, swap), text).toBeUndefined();
    // A share word used in passing beside an operation is not its amount.
    for (const text of ['Tudo bem, saque USDC', 'Tudo certo, deposite USDC', 'Deposit USDC into my private balance, all set', 'Withdraw USDC with maximum privacy',
      "Deposit 10 USDC, that's all", 'Swap 1 SOL to USDC with maximum privacy']) expect(privateShareTurn(text, undefined), text).toBeUndefined();
    // A correction naming a new destination is refused rather than kept on the old one.
    expect(privateShareTurn('Use half for ' + 'cloak_' + 'D'.repeat(44), transfer)).toBeNull();
    expect(privateShareTurn('Use 25% to ' + solana, { kind: 'withdraw', asset: 'SOL', amount: '1', recipient: '8'.repeat(43) })).toBeNull();
    for (const text of ['Deposit half of 10 USDC', 'Deposit 50% of my USDC publicly', 'Withdraw 50% of my SOL on Base', 'Não deposite metade do meu USDC',
      'Deposit and withdraw half of my SOL', `Withdraw 50% of my SOL to ${cloak}`, 'Schedule a weekly deposit of half my USDC', 'Withdraw half of my SOL and USDC'])
      expect(privateShareTurn(text, undefined), text).toBeNull();
  });
});

describe('BUILD-FLOFI-SOLANA-PRIVACY-001 BRS shares and requests', () => {
  it('reads BRS shares from the private BRS balance and never as a swap', () => {
    expect(privateShareTurn('Sacar metade do meu BRS.', undefined)).toEqual({ seed: { kind: 'withdraw', amount: '50%', asset: 'BRS', recipient: '' }, correction: false });
    expect(privateShareTurn('Transfira 75% do meu BRS privado', undefined)).toMatchObject({ seed: { kind: 'transfer', amount: '75%', asset: 'BRS' } });
    expect(privateShareTurn('Deposit a quarter of my BRS', undefined)).toMatchObject({ seed: { kind: 'deposit', amount: '25%', asset: 'BRS' } });
    expect(privateShareTurn('Withdraw all my BRS', undefined)).toMatchObject({ seed: { kind: 'withdraw', amount: '100%', asset: 'BRS' } });
    expect(privateShareTurn('Troque metade do meu BRS', undefined)).toBeNull();
    expect(privateShareTurn('Swap half of my SOL for BRS', undefined)).toBeNull();
    // A BRS share whose operation is answered later is still never a swap; a pending USDC is a source Cloak cannot sell.
    for (const [text, asset] of [['Use metade do meu BRS', 'BRS'], ['Use half of my USDC', 'USDC']] as const) {
      const operation = privateShareTurn(text, undefined);
      expect(operation).toEqual({ question: 'operation', pending: { amount: '50%', asset } });
      expect(privateShareTurn('troca', undefined, (operation as { pending: SharePending }).pending)).toEqual(asset === 'BRS' ? null : { question: 'swap-source' });
    }
    // A pending share asks which asset: BRS is an answer.
    const asked = privateShareTurn('Saque metade', undefined);
    expect(asked).toEqual({ question: 'asset', pending: { kind: 'withdraw', amount: '50%' } });
    expect(privateShareTurn('BRS', undefined, (asked as { pending: SharePending }).pending)).toMatchObject({ seed: { kind: 'withdraw', amount: '50%', asset: 'BRS' } });
  });
  it('parses BRS amounts exactly and keeps one asset per request', () => {
    expect(parseCloakIntent('Deposit 100.5 BRS into my private balance')).toEqual({ kind: 'deposit', asset: 'BRS', amount: '100.5' });
    expect(parseCloakIntent('Send 10 BRS and 5 USDC privately to cloak_' + '4'.repeat(60))).toBeNull();
    expect(parseCloakIntent('Pay three recipients in BRS privately')).toEqual({ kind: 'batch', asset: 'BRS' });
    expect(privateFollowUp('actually BRS', { kind: 'deposit', asset: 'USDC', amount: '5' })).toEqual({ kind: 'deposit', asset: 'BRS', amount: '5' });
  });
});

describe('BUILD-FLOFI-PRODUCT-EVOLUTION-001 P07 withdrawals to the own public wallet', () => {
  it('reads private funds sent to the own public wallet or balance as a withdrawal of that asset, never a private send', () => {
    for (const text of ['transfer 0.1 SOL from my private balance to my public wallet', 'Transferir 0,1 SOL do saldo privado para o saldo público',
      'move 0.1 SOL from private balance to my public balance', 'transfira 0.1 SOL da conta privada para minha carteira'])
      expect(parseCloakIntent(text)).toEqual({ kind: 'withdraw', asset: 'SOL', amount: '0.1', ownWallet: true });
    expect(parseCloakIntent('send my private SOL to my public wallet')).toEqual({ kind: 'withdraw', asset: 'SOL', ownWallet: true });
    expect(parseCloakIntent('withdraw half my private USDC to my wallet')).toEqual({ kind: 'withdraw', asset: 'USDC', amount: 'half', ownWallet: true });
    for (const asset of ['USDT', 'BRS']) expect(parseCloakIntent(`move 2 ${asset} from my private balance to my public wallet`)).toMatchObject({ kind: 'withdraw', asset });
    // An explicit public address is kept exactly; the own-wallet proposal is only for "my wallet".
    const address = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
    expect(parseCloakIntent(`withdraw 1 USDC from my private balance to my public wallet ${address}`)).toEqual({ kind: 'withdraw', asset: 'USDC', amount: '1', recipient: address });
  });
  it('never turns a private SOL to public SOL request into a swap for another token', () => {
    expect(parseCloakIntent('swap private SOL to public SOL')).toEqual({ kind: 'withdraw', asset: 'SOL', ownWallet: true });
    expect(parseCloakIntent('swap 0.1 SOL privately to USDC')).toEqual({ kind: 'swap', amount: '0.1', output: 'USDC' });
    // Cloak's swap only sells SOL: no reverse direction is offered.
    expect(parseCloakIntent('swap my private USDC to SOL')).toBeNull();
  });
  it('keeps deposits, private sends and the address question unchanged', () => {
    expect(parseCloakIntent('move 1 SOL from my wallet to my private balance')).toEqual({ kind: 'deposit', asset: 'SOL', amount: '1' });
    expect(parseCloakIntent('coloque 1 SOL no saldo privado')).toEqual({ kind: 'deposit', asset: 'SOL', amount: '1' });
    const cloak = 'cloak_2bDkFVRmxqmN7bZ7s4yxGkDnN6LzRkJcwuAzPP8i6HJTPvmJjoWz';
    expect(parseCloakIntent(`send 5 USDC privately to ${cloak}`)).toEqual({ kind: 'transfer', asset: 'USDC', amount: '5', recipient: cloak });
    expect(privateAgentQuestion({ kind: 'withdraw', asset: 'SOL', amount: '1', ownWallet: true }, 'EN')).toBeNull();
    expect(privateAgentQuestion({ kind: 'withdraw', asset: 'SOL', amount: '1' }, 'EN')!.missing).toEqual(['PUBLIC_ADDRESS']);
    expect(ownPublicDestination('mande para o meu saldo público')).toBe(true);
    expect(ownPublicDestination('send to my private balance')).toBe(false);
    expect(parseCloakIntent('pagar 5 USDC de forma privada para a carteira do João')).not.toMatchObject({ ownWallet: true });
    expect(ownPublicDestination('send it to my wallet')).toBe(true);
    expect(ownPublicDestination("send it to my friend's wallet")).toBe(false);
  });
});

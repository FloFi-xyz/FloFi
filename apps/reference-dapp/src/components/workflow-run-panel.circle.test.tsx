// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-GAS-ABSTRACTION-MULTICHAIN-003 review UX8 (ADR-0010 §3): on `/approve`, a Circle-paid operation the owner signed and FloFi never
 * relayed is cancelled with an ordinary transaction from the owner's wallet, paid in ETH — the very coin that wallet lacked when Circle was
 * chosen. The page says so before the wallet is asked (EN/PT). Rendering calls no server action and no wallet.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('../app/approve-action', () => {
  const never = async () => { throw new Error('NOT_CALLED_BY_RENDER'); };
  return { authorizeWorkflowRunHandoff: never, cancelWorkflowRunHandoff: never, continueWorkflowRunHandoff: never, resumeWorkflowRunHandoff: never,
    reviewWorkflowRunAuthorization: never, startWorkflowRunHandoff: never, workflowRunStatusHandoff: never };
});
const { WorkflowRunPanel } = await import('./workflow-run-panel');
const { LocaleProvider } = await import('../i18n/locale');
import type { WorkflowRunClaim } from '../platform/workflow-run-approvals';
import type { Language } from '../i18n/locale';

const OWNER = '0x' + 'ab'.repeat(20);
type Group = NonNullable<WorkflowRunClaim['run']['groups']>[number];
const signedOperation = (patch: Partial<Group> = {}): Group => ({ index: 0, chain: 'eip155:8453', strategy: 'EVM_USER_OPERATION', signing: 'UPFRONT', steps: [0, 1],
  state: 'AUTHORIZED', awaitsDelivery: null, code: null, validUntil: null, feePayer: OWNER, maxFee: null, gasPaid: null, submissions: [], batchId: null, signed: true,
  planned: null, ...patch });
const circle = { mechanism: 'CIRCLE_USDC_PAYMASTER' as const, stage: 'OPERATION' as const, signatures: 2 as const, paymaster: '0x' + '4'.repeat(40),
  entryPoint: '0x' + '5'.repeat(40), permitCap: '210000', token: '0x' + '6'.repeat(40), symbol: 'USDC', decimals: 6 };
const claim = (group: Group): WorkflowRunClaim => ({ step: null, stepWallet: null,
  run: { workflowRunId: 'wfr_' + 'f'.repeat(26), approvalId: 'apr_' + 'f'.repeat(26), state: 'CANCELLED', mode: 'USER_FUNDED', stepCount: 2, currentStep: 0, code: null,
    workflowHash: '0x' + '1'.repeat(64), expiresAt: '2999-01-01T00:00:00.000Z', completedAt: null, createdAt: '2026-11-13T00:00:00.000Z', updatedAt: '2026-11-13T00:00:00.000Z',
    stepsVisible: true, steps: [], nextAction: 'NONE', groups: [group], halted: null, resumable: false, authority: 'NONE', note: null } as WorkflowRunClaim['run'],
  plan: { stepCount: 2, confirmEachStep: { available: true, reason: null, walletConfirmationsAtLeast: 2, walletNamespaces: ['eip155'] },
    delegatedSingleAuthorization: { available: false, reason: 'EXECUTOR_FUNDED_GAS_RETIRED', walletSignatures: 1, passkeyAssertions: 0, enrollments: [], ownerKnown: true },
    userFunded: { available: true, reason: null, groups: [], interactions: null, feePayer: 'OWNER_WALLET', wallets: 'REPORTED' }, recommended: 'USER_FUNDED', steps: [],
    bindings: [], notes: ['Your own wallet pays every network fee; FloFi never pays, advances or reimburses gas.'] } });
const render = (c: WorkflowRunClaim, language: Language = 'EN') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}>
  <WorkflowRunPanel claim={c} approvalId={c.run.approvalId} secret={null} onProposal={vi.fn()} onError={vi.fn()}/></LocaleProvider>);

describe('review UX8: cancelling an unrelayed Circle-paid operation needs ETH, said before the wallet is asked', () => {
  it('names the coin and the network beside the cancel button, which points to it (EN/PT)', () => {
    const html = render(claim(signedOperation({ gasPayment: circle })));
    expect(html).toContain('Cancel the signed operation for Steps 1–2 in my wallet');
    expect(html).toContain('<p role="note" id="revoke-fee-0">Cancelling is an ordinary transaction from your wallet, and its network fee is paid in ETH, not in USDC through Circle: you need a small amount of ETH on Base first.</p>');
    expect(html).toContain('aria-describedby="revoke-note-0 revoke-fee-0"');
    expect(render(claim(signedOperation({ gasPayment: circle })), 'PT')).toContain('você precisa de um pouco de ETH em Base antes.');
  });
  it('an owner-paid operation keeps its own note (its account paid in ETH already)', () => {
    const html = render(claim(signedOperation()));
    expect(html).toContain('Cancel the signed operation for Steps 1–2 in my wallet');
    expect(html).not.toContain('revoke-fee-0');
    expect(html).toContain('aria-describedby="revoke-note-0"');
  });
});

describe('MASTER-003 P03: a Solana group stopped because an earlier request of it ran, or may have run, outside FloFi, on /approve', () => {
  it('never says that nothing ran, halted or ended: its steps may have executed, and the owner is told to look first (EN/PT)', () => {
    for (const code of ['SOLANA_GROUP_EARLIER_REQUEST_UNPROVABLE', 'SOLANA_GROUP_EARLIER_REQUEST_LANDED']) for (const [state, groupState] of [['HALTED', 'BLOCKED'], ['CANCELLED', 'SKIPPED']] as const) {
      const stopped = (mayHaveExecuted: boolean): WorkflowRunClaim => {
        const c = claim(signedOperation({ chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', strategy: 'SOLANA_SIGN_ALL', signing: 'WHEN_DUE', state: groupState, code, signed: false, ...mayHaveExecuted ? { mayHaveExecuted: true as const } : {} }));
        const steps = [0, 1].map(index => ({ index, action: 'transfer', state: groupState, code, outcome: null })) as unknown as WorkflowRunClaim['run']['steps'];
        return { ...c, run: { ...c.run, state, code, steps, halted: state === 'HALTED' ? 'STOPPED' : null } };
      };
      const html = render(stopped(true)), plain = render(stopped(false));
      expect(html.split('Its batch may have executed before it expired').length - 1, `${code} ${state}`).toBe(3); expect(html).toContain('it may have executed before it expired. Check your wallet');
      expect(html).not.toMatch(/Stopped before any step completed|Stopped before submission|Not run</);
      expect(plain).not.toContain('may have executed'); expect(render(stopped(true), 'PT')).toContain('pode ter sido executado');
    }
  });
});

describe('BUILD-FLOFI-EXECUTION-RELIABILITY-004 (FA-03): a signed operation the relay refused, on /approve', () => {
  const refused = (patch: Partial<Group> = { relayRefused: 'REFUSED' }): WorkflowRunClaim => { const c = claim(signedOperation({ state: 'SUBMITTED', code: null, ...patch })); return { ...c, run: { ...c.run, state: 'RUNNING', code: null } }; };
  it('offers its cancellation while the run waits, and nothing once it is cancelled (EN/PT)', () => {
    expect(render(refused())).toContain('FloFi could not send Steps 1–2, but your signature is still valid. Cancel it with one transaction from your own wallet to end it.');
    expect(render(refused())).toContain('Cancel the signed operation for Steps 1–2 in my wallet');
    expect(render(refused(), 'PT')).toContain('A FloFi não conseguiu enviar Etapas 1–2, mas a sua assinatura continua válida.');
    expect(render(refused({ relayRefused: 'NEEDS_FUNDS' }))).toContain('FloFi could not send Steps 1–2: this wallet needs ETH for the network fee. It is sent once the ETH arrives, or you can cancel it from your wallet.');
    expect(render(refused({}))).not.toContain('Cancel the signed operation');
    const c = refused({ state: 'FAILED', code: 'USER_OPERATION_CANCELLED' }), over = { ...c, run: { ...c.run, state: 'FAILED' as const, code: 'USER_OPERATION_CANCELLED' } };
    expect(render(over)).not.toContain('Cancel the signed operation');
  });
});

describe('MASTER-003 P08: a Circle-paid operation the network never included, on /approve', () => {
  const ended = (patch: Partial<Group> = {}, run: Partial<WorkflowRunClaim['run']> = {}): WorkflowRunClaim => {
    const c = claim(signedOperation({ signing: 'WHEN_DUE', state: 'FAILED', code: 'CIRCLE_OPERATION_NOT_INCLUDED', gasPayment: circle, ...patch }));
    return { ...c, run: { ...c.run, state: 'FAILED', code: 'CIRCLE_OPERATION_NOT_INCLUDED', ...run } };
  };
  const note = (c: WorkflowRunClaim, language: Language = 'EN') => /id="revoke-note-0">([^<]*)</.exec(render(c, language))?.[1] ?? null;
  const upgrade = { ...circle, signatures: 3 as const, upgrade: { delegate: '0x' + '7'.repeat(40), chainId: 8453, consented: true } };
  it('says once that it did not run, what it could still charge, and how to cancel it, paid in ETH (EN/PT)', () => {
    const html = render(ended());
    expect(note(ended())).toBe('The network did not include Steps 1–2: that request did not run and can no longer run. Its network fee could still be charged in USDC until you cancel it with one transaction from your own wallet.');
    expect(note(ended(), 'PT')).toBe('A rede não incluiu Etapas 1–2: esse pedido não foi executado e não pode mais ser. A taxa de rede dele ainda pode ser cobrada em USDC até você cancelá-lo com uma transação da sua própria carteira.');
    expect(html).toContain('Cancel the signed operation for Steps 1–2 in my wallet'); expect(html).toContain('id="revoke-fee-0"');
    expect(html.match(/did not include/g)).toHaveLength(1);
    expect(html).not.toMatch(/did not relay|[Nn]othing was (?:sent|charged)|no network fee/);
  });
  it('an upgrade that travels with it is said too; a run stopped there can be ended, and an ended one still offers the cancellation', () => {
    expect(note(ended({ gasPayment: upgrade }))).toMatch(/Your address could still be upgraded, and its network fee charged in USDC, until you cancel it/);
    expect(note(ended({ gasPayment: upgrade }), 'PT')).toMatch(/O seu endereço ainda pode ser atualizado, e a taxa de rede cobrada em USDC, até você cancelá-lo/);
    expect(render(ended({}, { state: 'HALTED', halted: 'PARTIAL', nextAction: 'OWNER_DECIDES' }))).toContain('End workflow');
    expect(note(ended({}, { state: 'CANCELLED', code: 'OWNER_CANCELLED' }))).toMatch(/could still be charged in USDC/);
  });
  it('once it is included after its group closed, or cancelled by its owner, that is said and no cancellation is asked (EN/PT)', () => {
    const late = { code: 'CIRCLE_OPERATION_INCLUDED_LATE', submissions: [{ chain: 'eip155:8453', hash: '0x' + '8'.repeat(64), explorerUrl: null }],
      gasPaid: { amount: '1', unit: 'wei', payer: '0x' + '1'.repeat(40), paidInToken: { symbol: 'USDC', decimals: 6, amount: '594000' } } };
    const en = render(ended(late, { code: late.code }));
    expect(en).toContain('Its network fee was charged in USDC.'); expect(en).toContain('Network fee paid: 0.594 USDC'); expect(en).toContain('0x8888');
    expect(render(ended({ ...late, gasPayment: upgrade }, { code: late.code }), 'PT')).toContain('O seu endereço foi atualizado e a taxa de rede foi cobrada em USDC.');
    const cancelled = render(ended({ code: 'CIRCLE_OPERATION_CANCELLED' }, { code: 'CIRCLE_OPERATION_CANCELLED' }));
    expect(cancelled).toContain('You cancelled it, so its network fee can no longer be charged.');
    // Its number is used, too long ago to find by which of the two: both are named, and there is nothing left to cancel either way.
    const used = render(ended({ code: 'CIRCLE_OPERATION_NUMBER_USED' }, { code: 'CIRCLE_OPERATION_NUMBER_USED' }));
    expect(used).toContain('either you cancelled it, or the network included it and charged its network fee in USDC: FloFi could not find which.');
    expect(render(ended({ code: 'CIRCLE_OPERATION_NUMBER_USED', gasPayment: upgrade }), 'PT')).toContain('atualizou o seu endereço e cobrou a taxa de rede dele em USDC');
    for (const html of [en, cancelled, used]) { expect(html).not.toContain('revoke-note-0'); expect(html).not.toContain('Cancel the signed operation'); expect(html).not.toMatch(/still (?:includes|be charged)/); }
  });
  it('one that was included after all spent its nonce: nothing is left to cancel', () => {
    const html = render(ended({ code: 'USER_OPERATION_REVERTED', submissions: [{ chain: 'eip155:8453', hash: '0x' + '8'.repeat(64), explorerUrl: null }] }, { code: 'USER_OPERATION_REVERTED' }));
    expect(html).not.toContain('revoke-note-0'); expect(html).not.toContain('did not include');
  });
});

describe('review B1/LQ1: /approve names a later step that needs the native coin, before anything is signed', () => {
  const nativeLater = [{ chain: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', network: 'Solana', symbol: 'SOL' as const, after: 0, steps: [{ index: 1, action: 'add_liquidity' }] }];
  const pending = (patch: Partial<WorkflowRunClaim['run']> = {}): WorkflowRunClaim => {
    const c = claim(signedOperation());
    return { ...c, run: { ...c.run, state: 'PENDING', mode: null, nextAction: 'OWNER_CHOOSES_MODE', groups: [], ...patch }, plan: { ...c.plan, nativeLater } };
  };
  it('while choosing how to authorize (EN/PT), whatever the mode', () => {
    expect(render(pending())).toContain('A later step on Solana needs SOL for its network fee: step 2 (Add liquidity). Add SOL before starting, or the run will stop there.');
    expect(render(pending(), 'PT')).toContain('Uma etapa posterior em Solana precisa de SOL para a taxa de rede: etapa 2 (Adicionar liquidez).');
  });
  it('not once something was signed or reconciled, and not for a plan without it', () => {
    expect(render(pending({ state: 'RUNNING', mode: 'USER_FUNDED', nextAction: 'OWNER_SIGNS_GROUP', groups: [signedOperation()] }))).not.toContain('A later step on Solana');
    expect(render(claim(signedOperation({ gasPayment: circle })))).not.toContain('A later step on');
  });
});

describe('owner requirement: a FloFi Wallet group whose fee Circle pays on /approve', () => {
  const running = (group: Group, patch: Partial<WorkflowRunClaim['run']> = {}): WorkflowRunClaim => {
    const c = claim(group);
    return { ...c, run: { ...c.run, state: 'RUNNING', nextAction: 'OWNER_SIGNS_GROUP', steps: [{ index: 0, action: 'transfer', state: 'DELEGATED' }, { index: 1, action: 'transfer',
      state: 'DELEGATED' }] as unknown as WorkflowRunClaim['run']['steps'], ...patch } };
  };
  const upgrade = { ...circle, stage: 'AUTHORIZATION' as const, signatures: 3 as const, upgrade: { delegate: '0x' + '7'.repeat(40), chainId: 8453, consented: false } };
  it('its first use names the three signatures (the upgrade, the permit, the operation); an upgraded address keeps two (EN/PT)', () => {
    const first = running(signedOperation({ state: 'PREPARED', signed: false, gasPayment: upgrade }));
    expect(render(first)).toContain('Three signatures: the smart-account upgrade, a USDC permit for the fee, then the operation');
    expect(render(first, 'PT')).toContain('Três assinaturas: a atualização da conta inteligente, uma permissão de USDC para a taxa e, depois, a operação');
    expect(render(first)).toContain('Authorize Steps 1–2 now');
    expect(render(running(signedOperation({ state: 'PREPARED', signed: false, gasPayment: { ...circle, stage: 'PERMIT' } }))))
      .toContain('Two signatures: a USDC permit for the fee, then the operation');
    // V2 UX cleanup 001 (review: security): the permit's lasting allowance is said before signing (no Technical details to hold it).
    expect(render(first)).toContain('What is left of the permit cap stays approved to Circle&#x27;s paymaster until your next USDC permit replaces it.');
    expect(render(first)).not.toContain('Technical details');
    expect(render(first, 'PT')).not.toContain('What is left of the permit cap');
  });
  it('an owner-step group not loaded yet offers "Continue to step 1" (FloFi asks the server before it loads); no card is shown by rendering', () => {
    const html = render(running(signedOperation({ strategy: 'EVM_OWNER_STEP', state: 'PLANNED', signed: false }), { nextAction: 'OWNER_SIGNS_STEP',
      steps: [{ index: 0, action: 'transfer', state: 'READY' }, { index: 1, action: 'transfer', state: 'PENDING' }] as unknown as WorkflowRunClaim['run']['steps'] }));
    expect(html).toContain('Continue to step 1');
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain('Upgrade and continue');
  });
});

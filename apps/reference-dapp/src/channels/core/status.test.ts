// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { HandoffRecord } from '../../platform/handoff-store';
import { channelCopy, type RunLine } from './copy';
import { plannedNotifications, statusReplies } from './status';

const handoff = { handoffId: 'apr_test', shareStatus: true } as HandoffRecord;
const run = { executionId: 'rhx_test', flow: 'robinhood-transfer', status: 'SIMULATED', reconciled: false, terminal: false, errorCode: null,
  evidenceEnvironment: null, evidenceOutcome: null, evidenceBundleHash: null, receiptUrl: null, updatedAt: '2026-10-19T10:00:00.000Z' };
const progress = { status: 'APPLIED', expiresAt: '2026-10-19T10:15:00.000Z', runsVisible: true, runs: [run] } as unknown as Parameters<typeof plannedNotifications>[2];

describe.each(['EN', 'PT'] as const)('truthful channel lifecycle (%s)', language => {
  it('reports automatic preparation as read-only simulation in STATUS and notifications', () => {
    const { due, done } = plannedNotifications(language, handoff, progress);
    const status = statusReplies(language, { handoff, progress })[0]!.text;
    for (const text of [due.at(-1)!.text, status]) {
      expect(text).toContain(language === 'EN' ? 'Simulation complete (read-only)' : 'Simulação concluída (somente leitura)');
      expect(text).not.toMatch(/Execution in progress|Execução em andamento|Receipt:|Recibo:|✅/);
    }
    expect(done).toBe(false);
  });

  it('does not consume subsequent lifecycle notices when simulation is announced', () => {
    const states = ['SIMULATED', 'AUTHORIZED', 'PREPARED', 'SUBMITTING', 'SUBMISSION_RESULT_UNKNOWN', 'HASH', 'PENDING', 'CONFIRMED', 'RECONCILED'];
    const notices = states.map(status => plannedNotifications(language, handoff, { ...progress, runs: [{ ...run, status }] }).due.at(-1)!);
    expect(new Set(notices.map(n => n.key)).size).toBe(states.length);
    expect(new Set(notices.map(n => n.text)).size).toBe(states.length);
    expect(plannedNotifications(language, handoff, progress).due.at(-1)).toEqual(notices[0]);
    for (const n of notices) {
      expect(n.text).not.toMatch(/Receipt:|Recibo:|✅/);
      // The durable outbox rejects uppercase keys and rolls back the entire notification batch.
      expect(n.key).toMatch(/^[a-z][a-z0-9_.:-]{2,159}$/);
    }
  });

  it('uses conservative wording for failed or unfamiliar states without inventing a receipt', () => {
    for (const facts of [{ status: 'UNRECOGNIZED' }, { status: 'FAILED', terminal: true, errorCode: 'WALLET_REJECTED' }]) {
      const text = channelCopy(language).run({ ...run, ...facts, receiptUrl: 'https://flofi.test/unverified' });
      expect(text).not.toMatch(/Receipt:|Recibo:|✅|https:/);
    }
  });

  it('announces expected, reported and independently verified refunds as distinct outcomes', () => {
    const receiptUrl = 'https://flofi.test/app/dashboard/runs/xuni_test';
    const recordings = [
      { ...run, status: 'RECOVERY_REQUIRED', flow: 'crosschain-universal', errorCode: 'UNIVERSAL_PROVIDER_REPORTED_FAILURE_REFUND_EXPECTED' },
      { ...run, status: 'RECOVERY_REQUIRED', flow: 'crosschain-universal', errorCode: 'UNIVERSAL_REFUND_NOT_OBSERVED' },
      { ...run, status: 'REFUNDED', flow: 'crosschain-universal', terminal: true, refundVerified: true as const, receiptUrl },
    ];
    const notices = recordings.map(record => plannedNotifications(language, handoff, { ...progress, runs: [record] }).due.at(-1)!);
    expect(new Set(notices.map(notice => notice.key)).size).toBe(3);
    expect(notices[0]!.text).toContain(language === 'EN' ? 'A refund is expected' : 'O reembolso é esperado');
    expect(notices[1]!.text).toContain(language === 'EN' ? 'reported a refund' : 'informou um reembolso');
    expect(notices[0]!.text + notices[1]!.text).not.toContain(receiptUrl);
    expect(notices[2]!.text).toContain(language === 'EN' ? 'Refund confirmed' : 'Reembolso confirmado');
    expect(notices[2]!.text).toContain(receiptUrl);
    expect(notices[2]!.text).not.toContain('✅');
  });

  it('reports reconciled evidence without upgrading MOCKED to public execution', () => {
    const result: RunLine = { ...run, status: 'RECONCILED', reconciled: true, terminal: true, evidenceEnvironment: 'MOCKED',
      evidenceOutcome: 'RECONCILED', evidenceBundleHash: 'sha256:' + 'a'.repeat(64), receiptUrl: 'https://flofi.test/app/dashboard/runs/rhx_test' };
    const text = channelCopy(language).run(result);
    expect(text).toContain('MOCKED'); expect(text).toContain(result.receiptUrl);
    expect(text).not.toMatch(/TESTNET_EXECUTED|MAINNET_EXECUTED/);
    // A scheduled sweep may first deliver the loaded notice after execution has already finished.
    expect(channelCopy(language).loaded).not.toMatch(/Nothing is signed yet|Nada foi assinado ainda/);
  });

  it('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a reconciled Kamino Lend / Jupiter Lend repay says "repaid in full" only for FULLY_REPAID', () => {
    const repay = { ...handoff, strategy: { version: 1, action: 'repay', network: 'solana', protocol: 'kamino', market: 'kamino-main-usdc', asset: 'USDC', amount: '50.1', mode: 'FULL' } } as HandoffRecord;
    const reconciled = { ...run, flow: 'kamino-lending', status: 'RECONCILED', reconciled: true, terminal: true, evidenceEnvironment: 'MOCKED', evidenceOutcome: 'RECONCILED',
      receiptUrl: 'https://flofi.test/app/dashboard/runs/kamino_test' };
    const said = (fields: Record<string, unknown>) => {
      const facts = { ...progress, runs: [{ ...reconciled, ...fields }] } as unknown as typeof progress;
      const status = statusReplies(language, { handoff: repay, progress: facts })[0]!.text, notice = plannedNotifications(language, repay, facts).due.at(-1)!.text;
      expect(notice).toBe(status.split('\n').slice(1).join('\n'));
      return status;
    };
    const residual = said({ repayOutcome: 'RESIDUAL_DEBT', residualDebt: '1250000' });
    expect(residual).toContain(language === 'EN' ? 'Not fully repaid: 1.25 USDC still owed.' : 'Não foi pago integralmente: ainda há 1.25 USDC devidos.');
    expect(residual).not.toMatch(/Repaid in full|Pago integralmente/);
    // The receipt line stays last.
    expect(residual.split('\n').at(-1)).toMatch(/^(?:Receipt|Recibo): https:\/\/flofi\.test\//);
    for (const outcome of ['NOT_CONFIRMED', null]) {
      const unconfirmed = said({ repayOutcome: outcome, residualDebt: null });
      expect(unconfirmed).toContain(language === 'EN' ? 'Repayment confirmed; remaining debt not yet confirmed.' : 'Pagamento confirmado; a dívida restante ainda não foi confirmada.');
      expect(unconfirmed).not.toMatch(/Repaid in full|Pago integralmente/);
    }
    expect(said({ repayOutcome: 'FULLY_REPAID', residualDebt: null })).toContain(language === 'EN' ? 'Repaid in full.' : 'Pago integralmente.');
    // Any other approval (a supply, an EVM run) has no repay line.
    const supply = { ...handoff, strategy: { version: 1, action: 'supply', network: 'solana', protocol: 'kamino', market: 'kamino-main-usdc', asset: 'USDC', amount: '5' } } as HandoffRecord;
    expect(statusReplies(language, { handoff: supply, progress: { ...progress, runs: [reconciled] } as unknown as typeof progress })[0]!.text)
      .not.toMatch(/repaid|Pagamento|Pago/i);
  });

  it('BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (§9.2): a bridge delivery found on the destination says it waits for network finality, never completed', () => {
    const observed: RunLine = { ...run, status: 'DESTINATION_OBSERVED', landed: 'Bridge deposit confirmed onchain' };
    const text = channelCopy(language).run(observed);
    expect(text).toBe(language === 'EN'
      ? 'Delivery found on the destination network, waiting for network finality and reconciliation. FloFi checks it automatically; no action or signature is needed. No verified execution receipt is available yet.'
      : 'Entrega encontrada na rede de destino, aguardando a confirmação definitiva da rede e a reconciliação. O FloFi verifica automaticamente; nenhuma ação ou assinatura é necessária. Ainda não há recibo de execução verificado.');
    expect(text).not.toMatch(/reconciled ✅|reconciliada ✅|Do not start|Não a inicie/);
  });

  it('BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: a natively signed approval never sends the person to FloFi; from submission on it follows as every run', () => {
    const native = (runs: readonly Record<string, unknown>[]) => plannedNotifications(language, handoff, { ...progress, runs } as unknown as typeof progress, undefined, new Date(), true);
    // The Review is in the conversation: no "loaded in FloFi", no "waiting for your review and wallet authorization in FloFi" (refreshed runs included).
    const before = native([run, { ...run, executionId: 'rhx_fresh', status: 'PREPARED' }, { ...run, executionId: 'rhx_rejected', status: 'CANCELLED', terminal: true, errorCode: 'WALLET_REJECTED' }]);
    expect(before.due).toEqual([]);
    expect(before.done).toBe(false);
    // Sent, then reconciled with its receipt: notified, and the follow-up ends (the earlier runs that were never sent do not keep it open).
    const sent = native([run, { ...run, executionId: 'rhx_sent', status: 'SUBMITTING' }]);
    expect(sent.due.map(n => n.text).join('\n')).toMatch(language === 'EN' ? /submission is pending/ : /envio pendente/);
    const done = native([run, { ...run, executionId: 'rhx_sent', status: 'RECONCILED', reconciled: true, terminal: true, evidenceEnvironment: 'MOCKED', evidenceOutcome: 'RECONCILED',
      evidenceBundleHash: 'sha256:' + 'b'.repeat(64), receiptUrl: 'https://flofi.test/app/dashboard/runs/rhx_sent' }]);
    expect(done.due.map(n => n.text).join('\n')).toContain('https://flofi.test/app/dashboard/runs/rhx_sent');
    expect(done.done).toBe(true);
    for (const n of [...sent.due, ...done.due]) expect(n.text).not.toMatch(/in FloFi|no FloFi|loaded|carregada/);
    // The same approval without native signing keeps every notice as before.
    expect(plannedNotifications(language, handoff, progress).due.map(n => n.key)).toEqual(['notify:apr_test:loaded', expect.stringMatching(/:state:simulated$/)]);
  });

  it('sends no notices without the owner sharing status', () => {
    expect(plannedNotifications(language, { ...handoff, shareStatus: false }, progress).due).toEqual([]);
  });
});

describe('BUILD-FLOFI-E2E-RELIABILITY-001 channel status follows the run evidence', () => {
  it('an incomplete run read is said as unknown (never "no record") and keeps notifications open', () => {
    for (const language of ['EN', 'PT'] as const) {
      const unknown = { ...progress, runs: [], runsComplete: false } as unknown as Parameters<typeof plannedNotifications>[2];
      const text = statusReplies(language, { handoff, progress: unknown })[0]!.text;
      expect(text, language).toMatch(language === 'EN' ? /not evidence that nothing was sent/ : /não é prova de que nada foi enviado/);
      expect(text, language).not.toMatch(/No simulation or execution record|Ainda não há registro/);
      const partial = { ...progress, runs: [{ ...run, terminal: true, status: 'REJECTED', errorCode: 'X' }], runsComplete: false } as unknown as Parameters<typeof plannedNotifications>[2];
      expect(plannedNotifications(language, handoff, partial).done, language).toBe(false);
    }
  });
  it('a run whose only landed request is its token approval is never read as "nothing submitted" or as the action', () => {
    const landed = { ...progress, runs: [{ ...run, status: 'AUTHORIZED', terminal: false, reconciled: false, landed: 'Approval confirmed · main action not sent' }] } as unknown as Parameters<typeof plannedNotifications>[2];
    const en = statusReplies('EN', { handoff, progress: landed })[0]!.text, pt = statusReplies('PT', { handoff, progress: landed })[0]!.text;
    expect(en).toContain('Approval confirmed · main action not sent. The token approval is confirmed onchain, but it moves no funds by itself');
    expect(en).not.toContain('Wallet authorization is still required before submission');
    expect(pt).toContain('Aprovação confirmada');
    expect(plannedNotifications('EN', handoff, landed).due.at(-1)!.key).toMatch(/:state:authorized:landed:not-sent$/);
  });

  it('a main action that may already be in flight is never offered as "continue", and each landed meaning is its own notice', () => {
    type P = Parameters<typeof plannedNotifications>[2];
    const at = (status: string, label: string, patch: Record<string, unknown> = {}) =>
      ({ ...progress, runs: [{ ...run, status, terminal: false, reconciled: false, landed: label, ...patch }] }) as unknown as P;
    const text = (p: P, language: 'EN' | 'PT' = 'EN') => statusReplies(language, { handoff, progress: p })[0]!.text;
    // Uniswap: approvals confirmed, the mint's submission result unknown (the projector status follows the open attempt).
    const unknown = at('SUBMISSION_RESULT_UNKNOWN', 'Approval confirmed · main action unresolved');
    for (const language of ['EN', 'PT'] as const) {
      expect(text(unknown, language), language).not.toMatch(/continue|Continue|pode continuar/);
      expect(text(unknown, language), language).toMatch(language === 'EN' ? /may have been sent.*never resends it/ : /pode ter sido enviada.*nunca a reenvia/);
    }
    // A "not sent" label over a status that may be in flight is read as unresolved, never "not sent".
    expect(text(at('SUBMITTING', 'Approval confirmed · main action not sent'))).toMatch(/may have been sent/);
    expect(text(at('PENDING', 'Approval confirmed · main action pending confirmation'))).toMatch(/was sent and awaits confirmation onchain.*do not start it again/);
    // A terminal run keeps its terminal sentence (its code), with what landed — never "continue".
    const ended = text(at('DIVERGENT', 'Approval confirmed · main action pending confirmation', { terminal: true, errorCode: 'SETTLEMENT_DIVERGED' }));
    expect(ended).toMatch(/^Approval confirmed · main action pending confirmation\. Workflow ended without verified execution \(SETTLEMENT_DIVERGED\)/m);
    expect(ended).not.toMatch(/continue/i);
    // Non-approval evidence (a lending supply reconciled before a refreshed Review) is said, never "simulation complete".
    const supply = text(at('SIMULATED', 'Earlier actions confirmed onchain · a later action is not complete'));
    expect(supply).toMatch(/Earlier actions are confirmed onchain/);
    expect(supply).not.toMatch(/Simulation complete/);
    expect(text(at('SIMULATED', 'Earlier actions confirmed onchain · a later action is not complete'), 'PT')).toMatch(/^Ações anteriores confirmadas onchain/m);
    // The same summary status with a later meaning (a reverted mint after "not sent") is a distinct notice; distinct labels give distinct keys.
    const key = (p: P) => plannedNotifications('EN', handoff, p).due.at(-1)!.key;
    const keys = ['not sent', 'pending confirmation', 'failed', 'unresolved'].map(l => key(at('AUTHORIZED', `Approval confirmed · main action ${l}`)));
    expect(new Set(keys).size).toBe(4);
    expect(key(at('CONFIRMED', 'Approval confirmed · main action not sent'))).not.toBe(key(at('CONFIRMED', 'Confirmed onchain · workflow outcome not reconciled yet')));
    expect(key(at('CONFIRMED', 'Confirmed onchain · workflow outcome not reconciled yet'))).not.toMatch(/:state:confirmed$/);
  });
});

describe('BUILD-FLOFI-POST-257-HOTFIX-001: a channel preview refusal is never shown by its code (flofi-channels review)', () => {
  it('words a Router no-route in plain EN and PT, and keeps the wallet prompts it already had', () => {
    const en = channelCopy('EN').preview({ kind: 'FAILED', code: 'ROUTER_NO_EXECUTABLE_ROUTE' });
    expect(en).toBe('Preview unavailable. No bridge route that FloFi can verify and execute is available for this amount right now. Nothing was signed or sent. '
      + 'Try again later or change the amount. Open FloFi to continue.');
    const pt = channelCopy('PT').preview({ kind: 'FAILED', code: 'ROUTER_NO_EXECUTABLE_ROUTE' });
    expect(pt).toMatch(/^Prévia indisponível\. Nenhuma rota de bridge que o FloFi consiga verificar e executar/);
    for (const text of [en, pt]) expect(text).not.toMatch(/[A-Z]{3,}_[A-Z_]{3,}/);
    expect(channelCopy('EN').preview({ kind: 'FAILED', code: 'EVM_WALLET_REQUIRED' })).toBe('Preview unavailable. Connect an EVM wallet to continue. Open FloFi to continue.');
  });
});

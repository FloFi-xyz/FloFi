// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunDetailView } from './run-detail-view';
import { runDetailFixture, detailHash, type RunDetailCase } from '../../test-utils/run-detail-fixture';

const noop = () => undefined;
function render(mode: RunDetailCase = 'completed', props: Partial<Parameters<typeof RunDetailView>[0]> = {}) {
  return renderToStaticMarkup(<RunDetailView {...runDetailFixture(mode)} connection="CONNECTED" loading={false} back={noop} build={noop} execute={noop} refresh={noop} {...props}/>);
}
describe('Run Details reuses the UX-005 execution and evidence truth', () => {
  // BUILD-FLOFI-UX-REFINEMENT-HISTORY-001 (workstream B): the record opens on its receipt. V2 UX cleanup 001 (intentional change): the public
  // page no longer has the collapsed "Technical details" (timeline, evidence, archive integrity, identifiers); the record itself is unchanged.
  const noTechnical = (html: string) => {
    expect(html).not.toContain('Technical details'); expect(html).not.toContain('<details');
    expect(html).not.toContain('RECORDED EXECUTION PROOF'); expect(html).not.toContain('Execution record');
  };
  it('opens a completed saved run on its receipt, with no Technical details section', () => {
    const html = render();
    expect(html).toContain('id="execution-receipt-title"'); expect(html).toMatch(/<span class="execution-receipt-title" title="Swap">Swap<\/span>/);
    expect(html).toContain('— Completed</span>'); expect(html).toContain('You sent'); expect(html).toContain('100 USDC');
    expect(html).toContain('You received'); expect(html).toContain('0.0243 WETH'); expect(html).toContain('Steps completed'); expect(html).toContain('1 of 1');
    expect(html).toContain(`href="https://sepolia.basescan.org/tx/${detailHash}"`);
    noTechnical(html);
    expect(html).not.toContain('Current execution record'); expect(html).not.toContain('current execution record'); expect(html).not.toContain('Back to the Canvas');
  });
  it('states the known actual output and only reports recorded costs', () => {
    const html = render();
    expect(html).toContain('0.0243 WETH'); expect(html).toContain('0.0003 ETH'); expect(html).not.toMatch(/\$|APY|PnL/);
    const unknown = render('unresolved');
    expect(unknown).not.toContain('Actual received'); expect(unknown).not.toContain('0.0243 WETH'); expect(unknown).not.toContain('0 ETH');
  });
  it('keeps the receipt\'s transaction link (the explorer link already shown on the receipt)', () => {
    const html = render();
    expect(html).toContain(`https://sepolia.basescan.org/tx/${detailHash}`);
  });
  it('a partial run reads as partially completed on its receipt', () => {
    const html = render('partial');
    expect(html).toContain('Partially completed'); expect(html).not.toContain('Execution completed'); noTechnical(html);
  });
  it.each(['failed', 'declined', 'unresolved'] as const)('never reads as completed or offers a retry: %s', mode => {
    const html = render(mode);
    expect(html).not.toContain('— Completed</span>'); expect(html).not.toContain('Execution completed'); expect(html).not.toContain('Retry');
    if (mode === 'declined') { expect(html).toContain('Transaction not submitted'); expect(html).not.toContain('Transaction reverted'); }
    if (mode === 'unresolved') expect(html).toContain('Unresolved');
    noTechnical(html);
  });
  it('KAN-158: a request that was never sent leads back to the conversation that keeps its workflow; without one, and for anything sent or unknown, it does not', () => {
    const conversation = `cnv_${'a'.repeat(26)}`, way = `href="/app?c=${conversation}"`, readOnly = 'This saved view does not retry or continue execution.';
    const declined = render('declined', { conversation }); expect(declined).toContain(way); expect(declined).toContain('Continue in the chat'); expect(declined).not.toContain(readOnly);
    expect(render('declined')).not.toContain('/app?c='); expect(render('declined')).toContain(readOnly);
    for (const mode of ['failed', 'unresolved', 'completed', 'bridge-pending', 'partial'] as const) expect(render(mode, { conversation }), mode).not.toContain(way);
    // Where an earlier step ran in another browser, this one would offer it again: it says where to go on, and does not lead there.
    const away = render('declined', { elsewhere: true }); expect(away).toContain('Continue in the browser where you started, so it is not repeated.'); expect(away).not.toContain('/app?c='); expect(away).not.toContain(readOnly); expect(render('unresolved', { elsewhere: true })).not.toContain('Continue in the browser');
  });
  it('restoration alone is never stated as recovery or reconciliation', () => {
    const restored = render('restored'), recovered = render('recovered');
    expect(restored).not.toContain('>Recovered<'); expect(restored).not.toContain('>Reconciled<');
    noTechnical(restored); noTechnical(recovered);
  });
  it('a bridge keeps its source transaction link; delivered amounts only once settled', () => {
    const pending = render('bridge-pending'), settled = render('bridge-completed');
    for (const html of [pending, settled]) { expect(html).toContain(detailHash); expect(html).toContain('Across'); expect(html).toContain('Arbitrum Sepolia'); noTechnical(html); }
    expect(pending).toContain('In progress'); expect(pending).not.toContain('4.89 USDC'); expect(pending).not.toContain('Execution completed');
    expect(settled).toContain('4.89 USDC');
  });
  it.each(['cow-pending', 'cow-reconciled', 'cow-cancelled'] as const)('a %s order is never given a transaction it does not have', mode => {
    const html = render(mode);
    expect(html).toContain('CoW Protocol'); expect(html).not.toContain('Action transaction'); expect(html).not.toContain('View transaction');
    noTechnical(html);
  });
  it('degrades legacy records without reconstructing a title, graph, count or actual amounts', () => {
    const html = render('legacy');
    expect(html).not.toContain('Workflow step progression');
    expect(html).not.toContain('Steps confirmed'); expect(html).not.toContain('<time'); expect(html).not.toContain('Actual received');
    expect(html).toContain('Unresolved'); noTechnical(html);
  });
  it('distinguishes not-found, unavailable, disconnected, verification, and unconfigured sources', () => {
    for (const [connection, label] of [['NOT_FOUND', 'Run not found'], ['UNAVAILABLE', 'Execution details temporarily unavailable'],
      ['DISCONNECTED', 'Connect the wallet used for this execution'], ['SIGN_IN_REQUIRED', 'Verify your wallet'], ['NOT_CONFIGURED', 'Execution history unavailable']] as const) {
      const html = render('completed', { view: null, detail: null, connection });
      expect(html).toContain(label); expect(html).toContain('Back to Dashboard'); expect(html).not.toContain(detailHash);
      if (connection === 'UNAVAILABLE') { expect(html).toContain('Reload details'); expect(html).not.toContain('Run not found'); }
    }
    expect(render('completed', { view: null, detail: null, loading: true })).toContain('Loading execution');
  });
  it('retains real results when detailed records or archived evidence are unavailable', () => {
    expect(render('record-unavailable')).toContain('The saved summary remains visible');
    const archive = render('archive-unavailable');
    expect(archive).toContain('0.0243 WETH');
    const unverified = render('archive-unverified');
    expect(unverified).not.toContain('Archive integrity verified');
  });
  it.each<RunDetailCase>(['completed', 'pending', 'partial', 'failed', 'declined', 'unresolved', 'recovered', 'legacy'])('%s saved records contain no execution mutation controls', mode => {
    const html = render(mode);
    expect(html).not.toMatch(/Execute workflow|Open current execution|Retry|Continue execution|<input|<select|<textarea/);
  });
  it('only offers navigation to Execute for the current run', () => {
    const saved = runDetailFixture('pending');
    expect(render('pending', { view: { ...saved.view, current: true } })).toContain('Open current execution');
    expect(render('pending')).not.toContain('Open current execution');
  });
});

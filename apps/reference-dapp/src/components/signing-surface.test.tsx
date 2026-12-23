// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { SigningSurface, type SigningCardRequest } from './signing-surface';
import { useExecutionControls, type ExecutionControlsState } from '../state/execution-controls';
import { reviewFixture, reviewNow, reviewSpender } from '../test-utils/review-fixture';
import { solanaTransferReviewFixture } from '../test-utils/solana-transfer-review-fixture';
import { SOLANA_DEVNET_TRANSFER } from '@defi-workflow-engine/action-registry';
import { LocaleProvider, type Language } from '../i18n/locale';
import { STRATEGY_EXAMPLES } from '../engine/strategy-examples';
import { composeStrategy } from '../engine/strategy-engine';
import { workflowBoundAuthorization } from '../domain/review-presentation';
import { projectExecutionLifecycle, type ExecutionLifecycleSource } from '../domain/execution-lifecycle';

function View({ data }: { data: ExecutionControlsState }) {
  const controls = useExecutionControls(data);
  return <SigningSurface {...data} controls={controls} workflowName="Requested operation" gated={false} simulationDisabled={false} simulate={vi.fn()}/>;
}
const render = (data: ExecutionControlsState, language: Language = 'EN') => renderToStaticMarkup(<LocaleProvider initialLanguage={language}><View data={data}/></LocaleProvider>);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(reviewNow); });
afterEach(() => vi.useRealTimers());
describe('shared chat-first signing surface', () => {
  it('shows the simulated swap outcome and minimum output before authorization', () => {
    const html = render({ ...reviewFixture(), execution: { ready: true, started: false, start: vi.fn(), prompt: null, expiresAt: null } });
    expect(html).toContain('0.025 WETH'); expect(html).toContain('Minimum received'); expect(html).toContain('0.024875 WETH');
    expect(render({ ...reviewFixture(), execution: { ready: false, started: false, start: null, prompt: null, expiresAt: null } }, 'PT')).toContain('Mínimo recebido');
  });
  it('MASTER-003 P06: a swap whose Review bound its approval too says two confirmations and one maximum for both, in EN and PT; the count is absent when nothing was bound', () => {
    const data: ExecutionControlsState = { ...reviewFixture(), execution: { ready: true, started: false, start: vi.fn(), prompt: null, expiresAt: null } };
    expect(render(data)).not.toContain('Expected wallet confirmations');
    const state = data.source.state as unknown as { run: { quote: object } };
    Object.assign(state.run.quote, { ownerReview: { account: data.wallet.account, step: 'approval', feeBudgetWei: '3000000000000', next: { feeBudgetWei: '4000000000000', transaction: { nonce: '0x1' } } } });
    const html = render(data);
    expect(html).toMatch(/Expected wallet confirmations<\/dt><dd>2<\/dd>/); expect(html).toContain('0.000007 ETH'); expect(html).toContain('Covers the token approval and the swap. Fee ceiling, not an additional charge.');
    expect(render(data, 'PT')).toMatch(/Confirmações previstas na carteira<\/dt><dd>2<\/dd>/); expect(render(data, 'PT')).toContain('Cobre a aprovação do token e o swap.');
  });
  it('BUILD-FLOFI-UNIVERSAL-CHANNEL-EXECUTION-PARITY-001: the incident amounts read at six significant digits (minimum down, fee ceiling up), EN and PT', () => {
    const data: ExecutionControlsState = { ...reviewFixture(), execution: { ready: true, started: false, start: vi.fn(), prompt: null, expiresAt: null } };
    data.authorization = { ...data.authorization, limits: [...data.authorization.limits.filter(line => line.label !== 'Minimum received'),
      { label: 'Minimum received', value: '0.000589872367683721 WETH' }, { label: 'Max network cost', value: '0.0000089732844 ETH' }] };
    const html = render(data);
    expect(html).toContain('>0.000589872 WETH</button>');
    expect(html).toContain('>0.00000897329 ETH</button>');
    // The exact recorded value stays available (the disclosure's title), never replaced.
    expect(html).toContain('title="0.000589872367683721 WETH"');
    const pt = render(data, 'PT');
    expect(pt).toContain('>0,000589872 WETH</button>');
    expect(pt).toContain('>0,00000897329 ETH</button>');
  });
  it('keeps Mainnet real-funds disclosure when a Solana wallet is on Devnet', async () => {
    const data = await solanaTransferReviewFixture();
    data.wallet = { ...data.wallet, chain: SOLANA_DEVNET_TRANSFER.chain, environment: 'testnet' };
    const html = render(data);
    expect(html).toContain('Mainnet · Real funds'); expect(html).not.toContain('Public testnet · Test funds');
    expect(html).toContain('Connect on the reviewed network');
  });
  it('keeps a testnet proposal classified as test funds when an EVM wallet is on Mainnet', () => {
    const data: ExecutionControlsState = { ...reviewFixture(), execution: { ready: false, started: false, start: null, prompt: null, expiresAt: null } };
    data.wallet = { ...data.wallet, chain: 'eip155:1', environment: 'mainnet' };
    const html = render(data);
    expect(html).toContain('Public testnet · Test funds'); expect(html).not.toContain('Mainnet · Real funds');
  });
  it('discloses an existing ATA recreation deposit as a maximum, separately from the network fee', async () => {
    const data = await solanaTransferReviewFixture(undefined, true); data.authorization.approve = vi.fn(); data.execution.start = vi.fn();
    const html = render(data);
    expect(html).toContain('Maximum token account deposit'); expect(html).toContain('Only paid if the recipient token account must be recreated');
    expect(html).toContain('Estimated network fee'); expect(html).not.toContain('Opens the recipient&#x27;s token account; paid once');
    expect(render(data, 'PT')).toContain('Depósito máximo da conta de token');
    expect(data.execution.start).not.toHaveBeenCalled();
  });
  it.each([undefined, SOLANA_DEVNET_TRANSFER])('shows the exact Solana transfer, full accounts, mint, fees and rent before one authorization (%s)', async profile => {
    const data = await solanaTransferReviewFixture(profile); data.authorization.approve = vi.fn(); data.execution.start = vi.fn();
    const html = render(data), record = data.source.kind === 'solana-transfer' ? data.source.state.record! : null;
    for (const value of [data.wallet.account!, record!.review.recipient, record!.review.asset.mint!, '1.5', 'Estimated network fee', 'Recipient token account deposit', 'Authorize in wallet']) expect(html).toContain(value);
    expect(html).not.toMatch(/mock-read|mock:local|type="checkbox"|Workflow stages|Back to the Canvas|Credentials|beta-notice/);
    expect(data.authorization.approve).not.toHaveBeenCalled(); expect(data.execution.start).not.toHaveBeenCalled();
    expect(render(data, 'PT')).toContain('Autorizar na carteira'); expect(render(data, 'PT')).toContain('Destinatário');
  });
  it('keeps EVM allowance amounts, full spender addresses and unlimited-allowance risk visible', () => {
    const data: ExecutionControlsState = { ...reviewFixture(), execution: { ready: true, started: false, start: vi.fn(), prompt: null, expiresAt: null } };
    data.authorization.approvals = [{ token: reviewSpender, chain: data.wallet.chain!, spender: reviewSpender, amount: ((1n << 256n) - 1n).toString(), kind: 'exact' }];
    const html = render(data);
    expect(html).toContain('Token approvals'); expect(html).toContain(reviewSpender); expect(html).toContain('Unlimited approval'); expect(html).toContain('until changed or revoked');
    expect(data.execution.start).not.toHaveBeenCalled();
  });
  it.each(STRATEGY_EXAMPLES.map(example => [example.id, example.strategy] as const))('renders the requested %s action without internal template cards', (_id, strategy) => {
    const composition = composeStrategy(strategy); expect(composition.ok).toBe(true); if (!composition.ok) return;
    const fixture = reviewFixture();
    const data: ExecutionControlsState = { ...fixture, workflow: composition.workflow, authorization: { ...fixture.authorization, key: null, ready: false, manifest: null, policy: null },
      source: { kind: 'unavailable', state: { busy: false, error: null } }, execution: { ready: false, started: false, start: vi.fn(), prompt: null, expiresAt: null } };
    const html = render(data);
    expect(html).toContain('Requested actions'); expect(html).not.toMatch(/mock-read|mock:local|sample units|type="checkbox"|beta-notice/);
    expect(data.execution.start).not.toHaveBeenCalled();
  });
  // BUILD-FLOFI-UNIVERSAL-E2E-001 incident: a Base Sepolia workflow on /approve showed an unrelated Solana Mainnet authorization manifest.
  it('never presents another workflow\'s Solana Mainnet manifest for a Base Sepolia workflow', async () => {
    const base = reviewFixture(), solana = await solanaTransferReviewFixture(), mint = solana.authorization.tokens[0]!.address;
    const data: ExecutionControlsState = { ...base, authorization: solana.authorization, execution: { ready: false, started: false, start: vi.fn(), prompt: null, expiresAt: null } };
    const leaked = render(data);
    expect(leaked).toContain('Mainnet · Real funds'); expect(leaked).toContain(mint);
    const html = render({ ...data, authorization: workflowBoundAuthorization(data.authorization, data.workflow, data.source) });
    expect(html).toContain('Base Sepolia'); expect(html).not.toContain('Mainnet · Real funds'); expect(html).not.toContain(mint);
    expect(html).not.toMatch(/Token mint|Solana|Authorize in wallet/);
    expect(data.execution.start).not.toHaveBeenCalled();
  });
});

// V2-MCP-APPROVAL-UX-003: the approval as one compact card (approved board): the operation and its status, what is sent and the least received,
// network (with its funds), app and slippage, anyone else the funds go to, one action, View on Canvas and Reject request; everything else under
// Details. Only facts the Review states. `beforeDetails`: what the card shows without opening Details (static markup includes closed content).
describe('V2 approval card', () => {
  const ready = () => ({ ...reviewFixture(), execution: { ready: true, started: false, start: vi.fn(), prompt: null, expiresAt: null } });
  const beforeDetails = (html: string) => html.slice(0, html.indexOf('<details class="signing-details"><summary>'));
  it('shows the operation, its status, the amounts and the facts from the Review only, EN and PT', () => {
    const html = render(ready());
    expect(html).toContain('<h1>Swap · USDC → WETH</h1>');
    expect(html).toMatch(/class="signing-pill" data-tone="[a-z]+"><i aria-hidden="true"><\/i>/);
    expect(html).toContain('You send</span><span class="signing-amount">100 USDC</span>');
    expect(html).toContain('0.024875 WETH');
    for (const label of ['<dt>Network</dt>', '<dt>App</dt>', '<dt>Max slippage</dt>']) expect(beforeDetails(html)).toContain(label);
    expect(html).toContain('Uniswap V3');
    // The reviewed network's funds are on the card, once; the swap's own wallet as recipient stays under Details.
    expect(beforeDetails(html)).toContain('<span class="signing-network-environment">Public testnet · Test funds</span>');
    expect(html.match(/Public testnet · Test funds/g)).toHaveLength(1);
    expect(beforeDetails(html)).not.toContain('<dt>Recipient</dt>'); expect(html).toContain('<dt>Recipient</dt>');
    // No fee row is invented: this fixture's simulation states no network fee.
    expect(html).not.toMatch(/<dt>[^<]*network fee/i);
    expect(html).toContain('<summary>Details</summary>');
    // Without an approval request (no requester known), the note makes no claim about an AI.
    expect(html).toContain('>You decide. Nothing happens without your signature.</p>'); expect(html).not.toContain('The AI suggests');
    const pt = render(ready(), 'PT');
    expect(pt).toContain('Você envia'); expect(pt).toContain('<summary>Detalhes</summary>'); expect(pt).toContain('>Você decide. Nada acontece sem a sua assinatura.</p>');
  });
  it('says "You send" only for an amount that leaves the wallet: a borrow or a withdrawal reads "Amount"', () => {
    for (const [id, label] of [['supply-base-sepolia', 'You send'], ['borrow-base-sepolia', 'Amount'], ['withdraw-base-sepolia', 'Amount']] as const) {
      const composition = composeStrategy(STRATEGY_EXAMPLES.find(example => example.id === id)!.strategy);
      expect(composition.ok, id).toBe(true); if (!composition.ok) continue;
      const fixture = reviewFixture();
      const html = render({ ...fixture, workflow: composition.workflow, authorization: { ...fixture.authorization, key: null, ready: false, manifest: null, policy: null },
        source: { kind: 'unavailable', state: { busy: false, error: null } }, execution: { ready: false, started: false, start: vi.fn(), prompt: null, expiresAt: null } });
      expect(html, id).toContain(`<span class="signing-amount-label">${label}</span>`);
    }
  });
  it('shows a transfer\'s recipient on the card, not only under Details', async () => {
    const data = await solanaTransferReviewFixture(), record = data.source.kind === 'solana-transfer' ? data.source.state.record! : null;
    const html = render(data);
    expect(beforeDetails(html)).toContain(`<div class="signing-recipient"><dt>Recipient</dt><dd>${record!.review.recipient}</dd></div>`);
    expect(beforeDetails(html)).toContain('Mainnet · Real funds');
  });
  function ApprovalView({ data, request = { declinable: true, agentRequest: true } }: { data: ExecutionControlsState; request?: SigningCardRequest | undefined }) {
    const controls = useExecutionControls(data);
    return <SigningSurface {...data} controls={controls} workflowName="Requested operation" gated={false} simulationDisabled={false} simulate={vi.fn()}
      onViewInFloFi={vi.fn()} approvalSlot={vi.fn()} request={request}/>;
  }
  const approvalHtml = (data: ExecutionControlsState, request?: SigningCardRequest, language: Language = 'EN') =>
    renderToStaticMarkup(<LocaleProvider initialLanguage={language}><ApprovalView data={data} request={request}/></LocaleProvider>);
  it('offers Reject request only where the handoff says the request is declinable, and View on Canvas where the page has it', () => {
    expect(render(ready())).not.toContain('Reject request');
    const html = approvalHtml(ready());
    expect(html).toContain('>View on Canvas</button>');
    expect(html).toContain('<button type="button" class="signing-link signing-link-muted">Reject request</button>');
    // Claimed, applied or running (MCP review): the same approval page offers no Reject request.
    expect(approvalHtml(ready(), { declinable: false, agentRequest: true })).not.toContain('Reject request');
    expect(approvalHtml(ready(), { declinable: true, agentRequest: true }, 'PT')).toContain('>Ver no Canvas</button>');
  });
  it('says "The AI suggests" only for a request an AI client or a FloFi conversation sent', () => {
    expect(approvalHtml(ready(), { declinable: false, agentRequest: true })).toContain('>The AI suggests. You decide. Nothing happens without your signature.</p>');
    expect(approvalHtml(ready(), { declinable: false, agentRequest: true }, 'PT')).toContain('>A IA sugere. Você decide. Nada acontece sem a sua assinatura.</p>');
    expect(approvalHtml(ready(), { declinable: false, agentRequest: false })).not.toContain('The AI suggests');
  });
  it('colours a finished run\'s status pill from its recorded result: failed in the error colour, never Reject request after signing', () => {
    const finished = (state: string): ExecutionControlsState => {
      const data = ready(), hash = state === 'REJECTED' ? null : '0x' + 'a'.repeat(64);
      const source = { ...data.source, state: { ...data.source.state, run: { ...('run' in data.source.state ? data.source.state.run : {}), attempts: [{ step: 'swap', state, txHash: hash }] } } } as unknown as ExecutionLifecycleSource;
      return { ...data, source: source as unknown as ExecutionControlsState['source'], progress: projectExecutionLifecycle(data.workflow, data.context, source),
        execution: { ...data.execution, started: true } };
    };
    for (const [state, label, tone] of [['CONFIRMED', 'Execution completed', 'success'], ['REVERTED', 'Execution failed', 'error'],
      ['REJECTED', 'Transaction not submitted', 'attention'], ['PENDING', 'Execution in progress', 'info']] as const) {
      const html = approvalHtml(finished(state));
      expect(html, state).toContain(`<span class="signing-pill" data-tone="${tone}"><i aria-hidden="true"></i>${label}</span>`);
      expect(html, state).not.toContain('Reject request');
    }
  });
  it('Reject request waits while a request or a simulation is in flight: closing unmounts the card, never an open wallet prompt\'s page', () => {
    const data = ready();
    const busy = { ...data, source: { ...data.source, state: { ...data.source.state, busy: true } } } as ExecutionControlsState;
    expect(approvalHtml(busy)).toContain('<button type="button" class="signing-link signing-link-muted" disabled="">Reject request</button>');
  });
});

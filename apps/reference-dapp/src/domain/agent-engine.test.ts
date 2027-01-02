// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: what the engine does with an agent's typed call. The "model" is scripted: each call is the arguments a provider would send,
 * read by the server's own `workflowCall`, so nothing here says what a live model understands. Most cases are failures the audit reproduced (the words of the
 * message overriding a correct call, or a balance leaving for the provider), and the same requests said another way in Portuguese, English and Spanish.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { catalogPoolOn, SOLANA_LENDING_ASSETS } from '@defi-workflow-engine/action-registry';
import { AGENT_COPY } from './agent-typed';
import type { CopilotAgentResult, SurfaceAsk } from './copilot-agent';
import { readAutomationCall } from './automation-rules';
import { readGuidedCall } from './guided-flows';
import { askedLine, awaitingAmount, awaitingNetwork, BALANCE_ANSWER, DRAFT_DISMISSED, draftAsStands, emptyConversation, finishAgentTurn, keptInstead, localReadFallback, looksSecret, noteSurfaceReply, phraseAgentOutcome, rebindCopilot, resolveStepCap, resolveWalletShare, restorableCopilot, restoredCopilot, saysRequestDropped, snapshotOf, startTurn, stepQuoteAsked, withRecall,
  type CopilotEnvironment } from './copilot-conversation';
import { CopilotSession, act, intent } from './copilot-session.test-harness';
import { OTHER_ADDRESS, TEST_WALLET } from './copilot-test-fixtures';
import { liquidityPositionOperations, type LiquidityPositionView } from './liquidity-positions';
import { solanaLendingMarketOption } from './solana-lending-authoring';
import { registerFixtureCatalogs } from './intelligence/intelligence.test-harness';
import { resetNetworkCatalogs } from './asset-catalogs';
import { amountSource } from './amount-shortcuts';
import { setActiveNetworkScope } from './network-scope';
import { workflowSteps } from './workflow-steps';
import { contextCard, operationalState } from './intelligence/operational-state';
import type { SavedRecipient } from './saved-recipients';
import { workflowCall } from '../server/copilot-agent';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });

const NOW = Date.parse('2026-12-24T00:00:00.000Z'), ANA = '0x3333333333333333333333333333333333333333', CAIO = '0x4444444444444444444444444444444444444444', ANABEL = '0x5555555555555555555555555555555555555555';
const contact = (id: string, label: string, address: string, ecosystem: SavedRecipient['ecosystem'] = 'EVM'): SavedRecipient => ({ id, label, address, ecosystem, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
const BOOK = [contact('a', 'Ana', ANA), contact('c', 'Caio', CAIO)];
const session = (setup: readonly string[] = [], recipients: readonly SavedRecipient[] = []) => { const s = new CopilotSession(setup); s.walletChainId = 'eip155:8453'; if (recipients.length) s.recipients = recipients; return s; };
const envOf = (s: CopilotSession, more: Partial<CopilotEnvironment> = {}): CopilotEnvironment => ({ ...s.env(), agent: true, surface: 'WEB', now: NOW, ...more });
/** One message the person typed, answered by the capability the model called with `args`, exactly as a surface runs it. */
function call(s: CopilotSession, text: string, name: string, args: Record<string, unknown>, more: Partial<CopilotEnvironment> = {}) {
  const checked = workflowCall(name, JSON.stringify({ language: 'EN', ...args }), null);
  if (!checked?.ok || checked.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(checked));
  const { intent, typed } = checked.terminal;
  return finish(s, text, { ok: true, text: '', intent, lifecycle: null, ...typed ? { typed } : {} }, more);
}
function finish(s: CopilotSession, text: string, answer: CopilotAgentResult, more: Partial<CopilotEnvironment> = {}) {
  const start = startTurn(s.state, text, envOf(s, more));
  if (start.kind !== 'REMOTE') throw new Error(`read without the model: "${text}" => ${start.reply.text}`);
  const out = finishAgentTurn(start.turn, answer, envOf(s, more));
  s.state = out.next;
  if (out.reply.command) s.propose(out.reply.command);
  if (out.reply.dismiss) s.dismiss();
  return { ...out, request: start.agentRequest! };
}
const said = (s: CopilotSession, text: string, words: string) => finish(s, text, { ok: true, text: words, intent: null, lifecycle: null });
/** A value or a button FloFi reads itself. */
function local(s: CopilotSession, text: string, more: Partial<CopilotEnvironment> = {}) {
  const start = startTurn(s.state, text, envOf(s, more));
  if (start.kind !== 'LOCAL') throw new Error(`left to the model: "${text}"`);
  s.state = start.next; if (start.reply.command) s.propose(start.reply.command);
  return start.reply;
}
const step = (s: CopilotSession, text: string, action: Record<string, unknown>, more: Record<string, unknown> = {}) => call(s, text, 'propose_workflow_steps', { actions: [action], ...more });
const steps = (s: CopilotSession, text: string, actions: readonly Record<string, unknown>[]) => call(s, text, 'propose_workflow_steps', { actions });
const change = (s: CopilotSession, text: string, changes: Record<string, unknown>, more: Record<string, unknown> = {}) => call(s, text, 'change_workflow_step', { mode: 'EDIT', target: { step: null, ordinal: null }, changes, ...more });
const remove = (s: CopilotSession, text: string, more: Record<string, unknown> = {}) => call(s, text, 'remove_workflow_step', { target: { step: null, ordinal: null }, ...more });
const swap = (fields: Record<string, unknown> = {}) => act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', ...fields });
const send = (fields: Record<string, unknown> = {}) => act.transfer({ network: 'BASE', asset: 'USDC', amount: '10', ...fields });
const supply = (fields: Record<string, unknown> = {}) => act.lending('SUPPLY', { protocol: 'AAVE_V3', network: 'BASE', asset: 'USDC', amount: '100', ...fields });
const summaries = (s: CopilotSession) => workflowSteps(s.workflow, s.context).filter(item => item.kind !== 'TEMPLATE').map(item => item.kind);
const proposed = (s: CopilotSession) => { const command = s.pending?.command; return command?.type === 'ADD_SEQUENCE' ? command.steps.map(item => item.type) : command ? [command.type] : []; };
/** The wallet's balance as the page reads it, and the share FloFi fills from it. */
function filled(s: CopilotSession, units: string, more: Partial<CopilotEnvironment> = {}) {
  const env = envOf(s, more), asked = awaitingAmount(s.state);
  if (!asked) throw new Error(`no amount open: ${s.state.draft?.question}`);
  const source = amountSource(asked)!, at = new Date(NOW).toISOString();
  const read = { format: 'flofi.wallet-portfolio.v2', observedAt: at, accounts: [{ ecosystem: 'evm', address: env.wallet }], pricedTotalUsd: null, unpricedCount: 0, unlisted: 0, priceSource: null, mocked: false, notes: [],
    networks: [{ id: source.networkId, name: 'Base', chain: source.chain, chainId: 8453, ecosystem: 'evm', status: 'READ', provenance: 'PUBLIC_MAINNET', observedAt: at, block: '1', slot: null, tokens: 'ALL', uncheckedTokens: 0, code: null }],
    holdings: [{ networkId: source.networkId, network: 'Base', chain: source.chain, symbol: source.symbol, name: source.symbol, address: source.address, decimals: source.decimals, units, displayUnits: units, displayBasis: 'RAW', unavailableCode: null, native: source.native,
      provenance: 'PUBLIC_MAINNET', priceUsd: null, valueUsd: null, observedAt: at }] } as never;
  const result = resolveWalletShare(s.state, env, read);
  if (result) { s.state = result.next; if (result.reply.command) s.propose(result.reply.command); }
  return { asked, reply: result?.reply ?? null };
}
/** Everything the next request takes to the provider. */
const sent = (s: CopilotSession, text = 'is that a good idea?', more: Partial<CopilotEnvironment> = {}) => { const start = startTurn(s.state, text, envOf(s, more)); if (start.kind !== 'REMOTE') throw new Error(start.reply.text); return JSON.stringify([start.agentRequest, start.request]); };

describe('a share of the balance is typed, never read from the words', () => {
  const share = (text: string, typed: Record<string, unknown> | null) => { const s = session(), out = step(s, text, { ...swap(), amount: null, share: typed }); return { s, out }; };
  it.each([
    ['swap my USDC to ETH on Base but keep 25% of my USDC', { kind: 'ALL_EXCEPT', value: '25%' }, '750'], ['swap everything but 50 USDC to ETH on Base', { kind: 'ALL_EXCEPT', value: '50' }, '950'],
    ['swap 3/4 of my USDC to ETH on Base', { kind: 'FRACTION', value: '3/4' }, '750'], ['swap four fifths of my USDC to ETH on Base', { kind: 'FRACTION', value: '4/5' }, '800'],
    ['troca noventa por cento do meu USDC por ETH na Base', { kind: 'PERCENT', value: '90' }, '900'], ['cambia la mitad de mi USDC por ETH en Base', { kind: 'PERCENT', value: '50' }, '500'],
    ['swap haf my USDC to ETH on Base', { kind: 'PERCENT', value: '50' }, '500'], ['deja 100 USDC y cambia el resto por ETH en Base', { kind: 'ALL_EXCEPT', value: '100' }, '900'],
    ['swap all my USDC to ETH on Base', { kind: 'ALL', value: null }, '1000'],
  ])('%s → %j of 1,000 is %s', (text, typed, amount) => {
    const { s } = share(text, typed), { reply } = filled(s, '1000000000');
    expect(reply?.command).toMatchObject({ input: { amount } });
  });
  it.each(["I don't want to swap all my USDC to ETH on Base, just a small part of it", 'nao quero trocar todo o meu USDC por ETH na Base, so uma parte', 'troca quase todo o meu USDC por ETH na Base',
    'last time I swapped all my USDC to ETH on Base, now I want to do a smaller one', 'swap most of my USDC to ETH on Base'])('%s, with no share typed, is only asked how much', text => {
    const { s, out } = share(text, null);
    expect(out.reply.kind).toBe('CLARIFICATION');
    expect(awaitingAmount(s.state)).toMatchObject({ asset: 'USDC', network: 'BASE' });
    expect(awaitingAmount(s.state)?.relative).toBeUndefined();
  });
  it('survives a question in between: the network a button settles, and a side reply', () => {
    const s = session();
    step(s, 'swap half of my USDC to ETH', { ...swap({ network: null }), share: { kind: 'PERCENT', value: '50' } });
    said(s, 'which one is cheaper?', 'Base is usually cheaper.');
    // Typed after the model spoke, "Base" is the model's to read; FloFi's own button still answers FloFi's question.
    expect(startTurn(s.state, 'Base', envOf(s)).kind).toBe('REMOTE');
    expect(local(s, 'Base', { structured: true }).kind).toBe('CLARIFICATION');
    expect(filled(s, '1000000000').reply?.command).toMatchObject({ input: { amount: '500', selection: { network: 'Base' } } });
  });
  it('holds when the model asked for the network in words, and only then made its call', () => {
    const s = session();
    said(s, 'swap half of my USDC to ETH', 'Which network, Base or Arbitrum?');
    step(s, 'Base please', { ...swap(), share: { kind: 'PERCENT', value: '50' } });
    expect(filled(s, '1000000000').reply?.command).toMatchObject({ input: { amount: '500' } });
  });
  it('a goal of one step takes it too, and an amount and a share are never both', () => {
    const s = session();
    call(s, 'put all my USDC on Base into ETH', 'plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: null }, target: { network: 'BASE', asset: 'ETH', use: 'HOLD' }, share: { kind: 'ALL', value: null } } });
    expect(filled(s, '1000000000').reply?.command).toMatchObject({ input: { amount: '1000' } });
    expect(workflowCall('propose_workflow_steps', JSON.stringify({ language: 'EN', actions: [{ ...swap({ amount: '5' }), share: { kind: 'ALL' } }] }), null)).toMatchObject({ ok: false, output: { detail: expect.stringContaining('never two') } });
  });
  it('the amount the person then types is theirs and ends the share', () => {
    const { s } = share('swap all my USDC to ETH on Base', { kind: 'ALL', value: null });
    expect(local(s, '20', { balanceAnswer: false }).command).toMatchObject({ input: { amount: '20' } });
  });
});

/**
 * BUILD-FLOFI-UX-COPILOT-RELIABILITY-001 (P01): a share of the wallet in a request of several steps. The surface reads the balance, then a quote of the earlier step
 * (doubled here by its figure); the person is asked neither amount.
 */
describe('a request of several steps with a share of the balance', () => {
  const HALF = { kind: 'PERCENT', value: '50' }, ETH = '1000000000000000000';
  const mainnet = () => { const s = session(); s.walletChainId = 'eip155:1'; return s; };
  const plan = (network: string | null, share: unknown = HALF, part: unknown = null) => [{ ...act.swap({ network, inputAsset: 'ETH', outputAsset: 'USDC', amount: null }), share },
    { ...act.bridge({ sourceNetwork: network, destinationNetwork: 'BASE', asset: 'USDC', amount: null }), ...part ? { share: part } : {} }];
  /** The indicative delivery of the earlier step, as the page's quote gives it. */
  const quoted = (s: CopilotSession, expected: string) => { const asked = stepQuoteAsked(s.state, envOf(s)), result = resolveStepCap(s.state, envOf(s), expected); if (result) { s.state = result.next; if (result.reply.command) s.propose(result.reply.command); } return { asked, reply: result?.reply ?? null }; };
  const inputs = (reply: ReturnType<typeof quoted>['reply']) => { const command = reply?.command; if (command?.type !== 'ADD_SEQUENCE') throw new Error(JSON.stringify(reply)); return command.steps.map(item => (item as unknown as { input: Record<string, unknown> }).input); };
  it.each([['PT', 'Quero trocar metade do meu ETH pra USDC e passar ele depois pra Base.', 'Ethereum.'], ['EN', 'Swap half of my ETH to USDC and then move it to Base.', 'Ethereum.']])('%s: asks the network only, and composes both steps', (_language, text, answer) => {
    const s = mainnet();
    expect(steps(s, text, plan(null)).reply).toMatchObject({ kind: 'CLARIFICATION', notes: [] });
    steps(s, answer, plan('ETHEREUM'));
    expect(awaitingAmount(s.state)).toMatchObject({ action: 'SWAP', asset: 'ETH', network: 'ETHEREUM', relative: { kind: 'PERCENT', percent: '50' } });
    filled(s, ETH);
    const { asked, reply } = quoted(s, '1700.5');
    // The earlier step alone is what is quoted, for the wallet that signs it.
    expect(asked).toMatchObject({ step: 1, owner: TEST_WALLET.toLowerCase(), decimals: 6 });
    expect(asked!.workflow.nodes).toHaveLength(1);
    const [swapped, bridged] = inputs(reply);
    expect(swapped).toMatchObject({ amount: '0.5', selection: { network: 'Ethereum', from: 'ETH', to: 'USDC' } });
    expect(bridged).toMatchObject({ source: 'Ethereum', destination: 'Base', amount: '1700.5' });
    // It goes to nobody else: no recipient, or the wallet's own.
    expect([undefined, '', TEST_WALLET.toLowerCase()]).toContain((bridged!.recipient as string | undefined)?.toLowerCase());
    expect(sent(s)).not.toMatch(/1700\.5|"0\.5"/);
  });
  it('"metade", "50%" and the request said again keep the same request open, whatever could not be read', () => {
    const s = mainnet();
    steps(s, 'Trocar metade do meu ETH por USDC na Ethereum e passar pra Base', plan('ETHEREUM'));
    for (const text of ['metade', '50%']) { expect(local(s, text).kind).toBe('CLARIFICATION'); expect(awaitingAmount(s.state)).toMatchObject({ asset: 'ETH', relative: { kind: 'PERCENT', percent: '50' } }); }
    expect(local(s, 'Continuar meu pedido').kind).toBe('CLARIFICATION');
    filled(s, ETH);
    expect(inputs(quoted(s, '1700').reply)).toHaveLength(2);
  });
  it('an amount typed instead of the share fills that step, and the next one is still worked out', () => {
    const s = mainnet();
    steps(s, 'swap half of my ETH to USDC on Ethereum, then bridge it to Base', plan('ETHEREUM'));
    local(s, '0.2', { balanceAnswer: false });
    const { reply } = quoted(s, '700');
    expect(inputs(reply).map(input => input.amount)).toEqual(['0.2', '700']);
    expect(reply?.command).not.toHaveProperty('shares');
    // The most they say it may use is a limit, also in a step that was to take half.
    const own = mainnet();
    steps(own, 'swap 0.2 ETH to USDC on Ethereum, then bridge half of what arrives to Base', [{ ...plan('ETHEREUM')[0]!, amount: '0.2', share: undefined }, plan('ETHEREUM', HALF, { kind: 'PART', value: '50%' })[1]!]);
    const stated = local(own, '300');
    expect(inputs(stated).map(input => input.amount)).toEqual(['0.2', '300']); expect(stated.command).not.toHaveProperty('shares');
  });
  it('half of what arrives is half of the delivery, never of the wallet', () => {
    const s = mainnet();
    steps(s, 'swap all my ETH to USDC on Ethereum, then bridge half of what arrives to Base', plan('ETHEREUM', { kind: 'ALL', value: null }, { kind: 'PART', value: '1/2' }));
    filled(s, ETH);
    // 0.01 ETH stays for the network's fees.
    const { reply } = quoted(s, '1000');
    expect(inputs(reply).map(input => input.amount)).toEqual(['0.99', '500']);
    // P03: 500 is that half of the quote. What the step takes is half of what arrives.
    expect(reply?.command).toMatchObject({ shares: [null, 5000] });
  });
  it('half of what they hold, in a step an earlier one pays for, is asked and never taken from the delivery', () => {
    const s = mainnet(), PART = { kind: 'PART', value: '50%' };
    steps(s, 'swap 100 USDC to ETH on Base, then send half of my ETH to ' + ANA, [act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100' }), { ...send({ network: 'BASE', asset: 'ETH', amount: null, recipient: ANA }), share: HALF }]);
    expect(s.state.draft).toMatchObject({ expected: ['amount'], intent: { kind: 'COMPOSITION', actions: [{ amount: '100' }, { amount: null }] } });
    expect(stepQuoteAsked(s.state, envOf(s))).toBeNull();
    // The same words about what arrives are worked out.
    const other = mainnet();
    steps(other, 'swap 100 USDC to ETH on Base, then send half of what arrives to ' + ANA, [act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100' }), { ...send({ network: 'BASE', asset: 'ETH', amount: null, recipient: ANA }), share: PART }]);
    expect(inputs(quoted(other, '0.03').reply).map(input => input.amount)).toEqual(['100', '0.015']);
    expect(other.state.referents.at(-1)?.command).toMatchObject({ shares: [null, 5000] });
  });
  it('a part of what an earlier step delivers is never taken from the wallet when no step delivers it', () => {
    const s = session();
    step(s, 'send half of what arrives to ' + ANA, { ...send({ amount: null, recipient: ANA }), share: { kind: 'PART', value: '50%' } });
    expect(s.state.draft).toMatchObject({ expected: ['amount'] }); expect(awaitingAmount(s.state)?.relative).toBeUndefined();
  });
  it('the rest of a delivery another step spent from is asked, never read as the rest of the wallet', () => {
    const s = mainnet();
    steps(s, `swap 100 USDC to ETH on Arbitrum, send 0.01 ETH to ${ANA}, bridge the rest to Base`, [act.swap({ network: 'ARBITRUM', inputAsset: 'USDC', outputAsset: 'ETH', amount: '100' }), send({ network: 'ARBITRUM', asset: 'ETH', amount: '0.01', recipient: ANA }),
      { ...act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'ETH', amount: null }), share: { kind: 'ALL', value: null } }]);
    expect(s.state.draft?.intent).toMatchObject({ kind: 'COMPOSITION' }); expect(s.state.draft?.expected).toEqual(['amount']);
    expect(awaitingAmount(s.state)?.relative).toBeUndefined();
    expect(filled(s, '2000000000000000000').reply).toBeNull();
  });
  it('a change of the first step quotes the next one again, with nothing left of the earlier figures', () => {
    const s = mainnet(), open = [...plan('ETHEREUM'), { ...send({ network: 'BASE', asset: 'USDC', amount: null, recipient: null }), recipientRef: 'NAMED', recipientName: 'Bia' }];
    steps(s, 'swap half of my ETH to USDC on Ethereum, bridge it to Base and send it to Bia', open);
    filled(s, ETH); quoted(s, '1700');
    const before = s.state.draft;
    expect(before?.extras).toMatchObject({ capFunded: expect.arrayContaining([1]), noted: expect.stringContaining('50%') });
    call(s, 'actually swap 0.1 ETH', 'change_workflow_step', { mode: 'EDIT', target: { step: 'SWAP', ordinal: null }, changes: { amount: '0.1' } });
    expect(s.state.draft?.intent).toMatchObject({ actions: [{ amount: '0.1' }, { amount: null }, {}] });
    expect(s.state.draft?.extras?.noted ?? '').not.toContain('50%'); expect(s.state.draft?.extras?.capFunded ?? []).not.toContain(1);
  });
  it.each([['PT', '12000000000000000', ['0,012 ETH', '50%', '0,01 ETH', 'taxas de rede']], ['PT', '0', ['não tem ETH disponível na Ethereum']], ['EN', '12000000000000000', ['0.012 ETH', '50%', '0.01 ETH', 'network fees']]])(
    '%s: "half" of a balance of %s, which the fee reserve does not leave, is said with why, never asked again as if it had not been answered', (language, units, says) => {
    const s = mainnet();
    call(s, 'Quero trocar metade do meu ETH por USDC e depois levar para Base', 'propose_workflow_steps', { language, actions: plan(null) });
    call(s, 'Ethereum', 'propose_workflow_steps', { language, actions: plan('ETHEREUM') });
    for (const again of [false, true]) {
      if (again) local(s, 'metade');
      const question = s.state.draft!.question!, { reply } = filled(s, units);
      expect(reply).toMatchObject({ kind: 'CLARIFICATION', recall: question }); expect(reply!.command).toBeUndefined();
      for (const text of [...says, question]) expect(reply!.text).toContain(text);
      // Nothing is dropped or shrunk: both steps, the network and the share are still the request.
      expect(awaitingAmount(s.state)).toMatchObject({ asset: 'ETH', network: 'ETHEREUM', relative: { percent: '50' } });
      expect(s.state.draft?.intent).toMatchObject({ kind: 'COMPOSITION', actions: [{ type: 'SWAP', amount: null }, { type: 'BRIDGE', destinationNetwork: 'BASE' }] });
      expect(sent(s)).not.toMatch(/0[.,]012/);
    }
    // Funds arrived: the same words are worked out now, and the bridge is still bound to what the swap delivers.
    local(s, 'metade'); filled(s, ETH);
    expect(inputs(quoted(s, '1700.5').reply)).toMatchObject([{ amount: '0.5' }, { amount: '1700.5', source: 'Ethereum', destination: 'Base' }]);
  });
  it('two steps that spend the same balance never take more of it than there is', () => {
    const s = session(), usdc = { network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH' };
    steps(s, `on Base swap 800 USDC to ETH and send half of my USDC to ${ANA}`, [{ ...act.swap({ ...usdc, amount: '800' }) }, { ...send({ amount: null, recipient: ANA }), share: HALF }]);
    const { reply } = filled(s, '1000000000');
    expect(reply).toMatchObject({ kind: 'CLARIFICATION', text: expect.stringContaining('leave less USDC') });
  });
  it('a draft reads the same figures before it leaves an amount to set, and leaves it to set when they cannot be read', () => {
    const drafted = () => { const s = mainnet(); return { s, out: call(s, 'Só prepara em rascunho pra mim', 'propose_workflow_steps', { actions: plan('ETHEREUM'), draft: true }, { canvasDrafts: true, sourceReads: true }) }; };
    const read = drafted();
    expect(read.out.reply.drafts).toBeUndefined();
    filled(read.s, ETH, { canvasDrafts: true, sourceReads: true });
    const more = { canvasDrafts: true, sourceReads: true };
    const whole = resolveStepCap(read.s.state, envOf(read.s, more), '1700')!;
    expect(inputs(whole.reply).map(input => input.amount)).toEqual(['0.5', '1700']);
    const { s } = drafted(), cards = draftAsStands(s.state, envOf(s, more))!;
    expect(cards.reply.drafts?.map(card => card.amount)).toEqual(['0', '0']);
    expect(cards.reply.command).toBeUndefined();
  });
});

describe('what a balance says stays on this device', () => {
  const SECRET = /4321|4,321|4\.321/;
  it('a share FloFi filled in is in no message, proposal or step a model reads, before and after it is applied', () => {
    const s = session();
    step(s, 'swap all my USDC to ETH on Base', { ...swap(), share: { kind: 'ALL', value: null } });
    const { reply } = filled(s, '4321987654');
    // The person sees the whole figure.
    expect(reply?.text).toContain('4321.987654');
    expect(sent(s)).not.toMatch(SECRET);
    expect(sent(s)).toContain('USDC to ETH on Base');
    s.apply();
    expect(contextCard(operationalState(s.state, envOf(s))).steps[0]!.summary).toContain('amount shown only to the user');
    expect(sent(s)).not.toMatch(SECRET);
    // The note kept with the message says the same after a reload.
    expect(JSON.stringify(withRecall(reply!, s.state).recall)).not.toMatch(SECRET);
  });
  it('a 25/50/75/Max answer is recorded as an answer, not as the figure; an amount the person typed is theirs', () => {
    const ask = () => { const s = session(); step(s, 'swap some USDC to ETH on Base', swap()); return s; };
    const pressed = ask(); expect(local(pressed, '4321.987654', { balanceAnswer: true, structured: true }).kind).toBe('PROPOSAL');
    expect(sent(pressed)).not.toMatch(SECRET); expect(sent(pressed)).toContain(BALANCE_ANSWER);
    // A surface that does not say where the number came from is taken as the button.
    const unknown = ask(); local(unknown, '4321.987654'); expect(sent(unknown)).not.toMatch(SECRET);
    const typed = ask(); local(typed, '4321.987654', { balanceAnswer: false }); expect(sent(typed)).toMatch(SECRET);
  });
  it('a change of one is one too, and the simulation of a step that holds one says no figure', () => {
    const s = session();
    step(s, 'swap all my USDC to ETH on Base', { ...swap(), share: { kind: 'ALL', value: null } }); filled(s, '4321987654'); s.apply();
    const out = change(s, 'make it 10% less', { amountChange: { op: 'DECREASE', value: '10', unit: 'PERCENT' } });
    expect(out.reply.command).toMatchObject({ type: 'SET_CRYPTO_ACTION', input: { amount: '3889.788888' } });
    expect(sent(s)).not.toMatch(/3889|3,889/);
    const details = { status: 'CURRENT', revision: s.workflow.revision, expiresAt: null, steps: [{ number: 1, action: 'Swap', input: '4321.987654 USDC', output: '1.2 ETH', minimum: '1.1 ETH' }], costs: [{ label: 'Fee', value: '34.5 USDC' }], platformFee: { rate: '0.8%', amounts: ['34.5 USDC'], recorded: null, charged: false } };
    const env = envOf(s), card = contextCard(operationalState(s.state, { ...env, facts: { ...env.facts, simulation: { ...env.facts.simulation, details } as never } }));
    expect(card.simulation).toMatchObject({ steps: [{ input: 'shown only to the user', output: null }], costs: [], platformFee: { amounts: [] } });
  });
  it('is kept with a question that is closed and opened again', () => {
    const s = session();
    step(s, 'swap all my USDC to ETH on Base', { ...swap(), share: { kind: 'ALL', value: null } }); filled(s, '4321987654'); s.apply();
    step(s, 'and swap some more', swap());
    const read = restoredCopilot(JSON.parse(JSON.stringify(restorableCopilot(s.state))));
    expect(read?.state.derived).toEqual(['4321.987654']); expect(read?.state.draft?.extras?.typed).toBeDefined();
  });
});

describe('a null is not settled: FloFi asks, and an older request fills nothing', () => {
  it('a new send takes neither the amount nor the address of the one before', () => {
    const s = session();
    step(s, `send 500 USDC to ${OTHER_ADDRESS}`, send({ network: null, amount: '500', recipient: OTHER_ADDRESS }));
    const out = step(s, 'forget that. I need to send ETH on Base to my brother', send({ asset: 'ETH', amount: null }));
    expect(out.reply.kind).toBe('CLARIFICATION'); expect(out.reply.command).toBeUndefined();
    expect(s.state.draft?.intent).toMatchObject({ action: { asset: 'ETH', amount: null, recipient: null } });
  });
  it('a sale of another token is not the size of the last swap', () => {
    const s = session();
    step(s, 'swap 10 USDC to ETH', swap({ network: null, amount: '10' }));
    const out = step(s, 'actually, I would rather sell some SOL for USDC on Solana', swap({ network: 'SOLANA', inputAsset: 'SOL', outputAsset: 'USDC' }));
    expect(out.reply.command).toBeUndefined(); expect(out.reply.text).toContain('How much SOL');
  });
  it.each([
    ['on Base, and make it double', swap({ amount: '200', amountSaid: 'make it double' }), '200', 'USDC', 'ETH'], ['on Base, pay with tether', swap({ inputAsset: 'USDT', amount: '100' }), '100', 'USDT', 'ETH'],
    ['on Base, the coin of Coinbase rather than ether', swap({ outputAsset: 'cbBTC', amount: '100' }), '100', 'USDC', 'cbBTC'],
  ])('a typed value replaces the open request\'s: %s', (text, action, amount, from, to) => {
    const s = session();
    step(s, 'swap 100 USDC to ETH', swap({ network: null, amount: '100' }));
    expect(step(s, text, action).reply.command).toMatchObject({ input: { amount, selection: { from, to } } });
  });
  it('a change of the open request keeps what it does not name; a null network or token is asked, not read from the words', () => {
    const s = session();
    step(s, 'swap 100 USDC to ETH', swap({ network: null, amount: '100' }));
    expect(change(s, 'on Base, 50 instead', { network: 'BASE', amount: '50' }).reply.command).toMatchObject({ input: { amount: '50', selection: { network: 'Base', from: 'USDC', to: 'ETH' } } });
    expect(step(session(), 'swap 10 USDC to ETH, not on Base', swap({ network: null, amount: '10' })).reply).toMatchObject({ kind: 'CLARIFICATION', options: expect.arrayContaining(['Arbitrum One']) });
  });
  it('BUILD-FLOFI-PRODUCT-FIX-010 (P11): asks the network only among those where both tokens exist, and knows which token the answer will spend', () => {
    const s = session(), { reply } = step(s, 'troca 1.000 USDC por ETH', swap({ network: null, amount: '1000' }));
    expect(reply.kind).toBe('CLARIFICATION'); expect(reply.options).toContain('Base'); expect(reply.options).not.toContain('Solana'); expect(awaitingNetwork(s.state)).toEqual({ asset: 'USDC' });
    expect(step(session(), 'swap 10 USDC to USDT', swap({ network: null, amount: '10', outputAsset: 'USDT' })).reply.options).toContain('Solana');
    step(s, 'na Base', swap({ network: 'BASE', amount: '1000' })); expect(awaitingNetwork(s.state)).toBeNull();
  });
  it('BUILD-FLOFI-PRODUCT-FIX-010 (P10): the button that repeats the last swap is kept as a choice, with nothing of what was swapped, in either language', () => {
    for (const label of ['Swap 10.5 USDC to ETH on Base again', 'Trocar 10,5 USDC por ETH na Base de novo']) { expect(keptInstead(emptyConversation(), label, false)).toBe('[chose to do the last swap again]'); expect(JSON.stringify(noteSurfaceReply(emptyConversation(), label, 'Done.').transcript)).not.toMatch(/10[.,]5|USDC/); }
    expect(keptInstead(emptyConversation(), 'Swap 10.5 USDC to ETH on Base', false)).toBeNull();
  });
  it('dropping the open request keeps the conversation, and touches no step of the plan', () => {
    const s = session(['swap 2 USDC to WETH on Base slippage 50 bps']);
    said(s, 'I keep my funds on Base', 'Noted.');
    step(s, 'swap USDC to ETH there', swap());
    const out = remove(s, 'esquece isso');
    expect(out.reply).toMatchObject({ kind: 'ANSWER' }); expect(out.reply.command).toBeUndefined(); expect(out.reply.text).not.toBe(DRAFT_DISMISSED.EN);
    // One predicate says it for a surface that adds "the proposal did not change", whoever dropped it.
    for (const text of [out.reply.text, DRAFT_DISMISSED.EN, DRAFT_DISMISSED.PT, AGENT_COPY.PT.dropped]) expect(saysRequestDropped(text), text).toBe(true); expect(saysRequestDropped('Okay.')).toBe(false);
    expect(s.state.draft).toBeNull(); expect(sent(s, 'swap 10 USDC to USDT instead, same network')).toContain('I keep my funds on Base');
  });
});

describe('whose wallet it is comes typed', () => {
  it('numbers one contact as it does several, and pays the one that is typed', () => {
    const s = session([], BOOK);
    const out = step(s, 'send 10 USDC on Base to Ana', { ...send(), recipientRef: '#1' });
    expect(out.request.messages.at(-1)!.text).toBe('send 10 USDC on Base to [#1]');
    expect(out.reply.command).toMatchObject({ input: { recipient: ANA } }); expect(JSON.stringify(out.request)).not.toMatch(/Ana|0x3333/);
  });
  it.each(['manda 10 USDC na Base, mas nao pra Ana', 'Ana asked me to send 10 USDC on Base to someone else', 'Ana me pidió enviar 10 USDC en Base a otra persona'])('%s, with nobody typed, is asked and pays nobody', text => {
    const out = step(session([], BOOK), text, send());
    expect(out.reply).toMatchObject({ kind: 'CLARIFICATION' }); expect(out.reply.command).toBeUndefined(); expect(out.reply.text).toMatch(/Which Base wallet/);
    // The model hears that the destination is what is missing, and no name goes with it.
    expect(out.feedback?.text).toMatch(/wallet/); expect(JSON.stringify(out.feedback)).not.toMatch(/Ana/);
  });
  it('the person\'s own wallet is SELF in any language, and never the reading of "not to my wallet"', () => {
    for (const text of ['send 10 USDC on Base to my own address', 'envía 10 USDC en Base a mi billetera', 'manda 10 USDC na Base pra mim']) expect(step(session(), text, { ...send(), recipientRef: 'SELF' }).reply.command, text).toMatchObject({ input: { recipient: 'CONNECTED_OWNER' } });
    expect(step(session([], BOOK), 'send 10 USDC to Ana on Base, not to my wallet', { ...send(), recipientRef: '#1' }).reply.command).toMatchObject({ input: { recipient: ANA } });
    // The mask of a contact, or its number, written where an address goes.
    expect(step(session([], BOOK), 'send 10 USDC on Base to Ana', send({ recipient: '[#1]' })).reply.command).toMatchObject({ input: { recipient: ANA } });
  });
  it('UFA-001 prepares one Solana transfer to Pedro without disclosing the saved recipient to the model', () => {
    const recipient = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
    const s = session([], [contact('p', 'Pedro', recipient, 'SOLANA')]);
    const out = step(s, 'Envie 20 USDC na Solana para Pedro.', { ...send({ network: 'SOLANA', amount: '20' }), recipientRef: '#1' }, { language: 'PT' });
    expect(out.reply).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_RH_TRANSFER', input: { recipient, amount: '20' } } });
    expect(JSON.stringify(out.request)).not.toContain('Pedro');
    expect(JSON.stringify(out.request)).not.toContain(recipient);
  });
  it('a contact named two messages ago is still the one', () => {
    const s = session([], BOOK);
    said(s, 'send 10 USDC to Ana', 'Which network should I use?'); said(s, 'which one is cheaper?', 'Base is usually cheaper than Ethereum.');
    expect(step(s, 'Base then', { ...send(), recipientRef: '#1' }).reply.command).toMatchObject({ input: { recipient: ANA } });
  });
  it('several sends pay who each one names, with no words to pair them', () => {
    const s = session([], BOOK);
    said(s, 'send 10 USDC each to Ana and Caio', 'Which network should I use?');
    const out = steps(s, 'fine, Base', [{ ...send(), recipientRef: '#1' }, { ...send(), recipientRef: '#2' }]);
    expect(out.reply.command).toMatchObject({ type: 'ADD_BATCH_PAYMENT', input: { payments: [{ recipient: ANA, amount: '10' }, { recipient: CAIO, amount: '10' }] } });
    expect(out.reply.text).toContain('Ana'); expect(out.reply.text).toContain('Caio');
  });
  it('a name in clear is matched here: whole it is that contact, in part it is a question with a button, unknown it is asked', () => {
    const book = [contact('a', 'Ana Souza', ANA), contact('b', 'Ana Lima', ANABEL)], pay = (name: string) => { const s = session([], book); return { s, out: step(s, 'send 10 USDC on Base to her', { ...send(), recipientRef: 'NAMED', recipientName: name }) }; };
    expect(pay('ana souza').out.reply.command).toMatchObject({ input: { recipient: ANA } });
    const partial = pay('Ana'); expect(partial.out.reply).toMatchObject({ kind: 'CLARIFICATION', options: ['Ana Souza', 'Ana Lima'], verbatimOptions: true }); expect(partial.out.feedback).toBeUndefined();
    expect(local(partial.s, 'Ana Lima').command).toMatchObject({ input: { recipient: ANABEL } });
    expect(pay('Pedro').out.reply).toMatchObject({ kind: 'CLARIFICATION' });
  });
  it('a contact that changed address meanwhile, or of another ecosystem, is refused; an address typed as the answer is used', () => {
    const s = session([], BOOK);
    said(s, 'can you pay Ana?', 'How much?'); s.recipients = [contact('a', 'Ana', ANABEL)];
    expect(step(s, '10 USDC on Base', { ...send(), recipientRef: '#1' }).reply.command).toBeUndefined();
    // Named again, it is the contact as it is now; changed while the model was answering, it is not.
    expect(step(s, 'send 10 USDC on Base to Ana', { ...send(), recipientRef: '#1' }).reply.command).toMatchObject({ input: { recipient: ANABEL } });
    const racing = session([], BOOK), start = startTurn(racing.state, 'send 10 USDC on Base to Ana', envOf(racing)); if (start.kind !== 'REMOTE') throw new Error('local');
    racing.recipients = [contact('a', 'Ana', ANABEL)];
    expect(finishAgentTurn(start.turn, { ok: true, text: '', intent: intent.action(send()), lifecycle: null, typed: { steps: [{ recipientRef: '#1' }] } }, envOf(racing)).reply.command).toBeUndefined();
    expect(step(session([], [contact('z', 'Zoe', '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', 'SOLANA')]), 'send 10 USDC on Base to Zoe', { ...send(), recipientRef: '#1' }).reply).toMatchObject({ kind: 'UNSUPPORTED' });
    const asked = session(); step(asked, 'send 10 USDC on Base', send());
    expect(local(asked, OTHER_ADDRESS).command).toMatchObject({ input: { recipient: expect.stringMatching(new RegExp(OTHER_ADDRESS, 'i')) } });
  });
  it('"use Mariana instead" changes only the contact of the step', () => {
    const s = session([], BOOK);
    step(s, 'send 10 USDC on Base to Ana', { ...send(), recipientRef: '#1' }); s.apply();
    const out = change(s, 'use Caio instead', { recipientRef: '#2' });
    expect(out.reply.command).toMatchObject({ type: 'SET_RH_TRANSFER', input: { recipient: CAIO, amount: '10' } });
  });
  it('shows a contact\'s name where the model wrote its number, and keeps the number in the history', () => {
    const s = session([], BOOK), out = said(s, 'who is Ana?', '[#1] is one of your contacts.');
    expect(out.reply.text).toBe('Ana is one of your contacts.'); expect(s.state.transcript.at(-1)!.text).toBe('[#1] is one of your contacts.');
  });
});

describe('each step goes to the protocol and network it was typed for', () => {
  const kamino = (fields: Record<string, unknown> = {}) => supply({ protocol: 'KAMINO_LEND', network: 'SOLANA', ...fields });
  it.each([
    ['supply 100 USDC to Aave on Base; my other funds are in Kamino on Solana', supply(), 'ADD_SUPPLY'], ['supply 100 USDC to Aave on Base, I do not want Kamino', supply(), 'ADD_SUPPLY'],
    ['deposita 100 USDC en Aave en Base, no en Kamino', supply(), 'ADD_SUPPLY'], ['repay 40 USDC on Aave on Base, not the Kamino loan on Solana', act.lending('REPAY', { protocol: 'AAVE_V3', network: 'BASE', asset: 'USDC', amount: '40' }), 'ADD_REPAY'],
    ['repay 50 USDC of my total debt on Aave on Base', act.lending('REPAY', { protocol: 'AAVE_V3', network: 'BASE', asset: 'USDC', amount: '50' }), 'ADD_REPAY'],
  ])('%s is Aave on Base', (text, action, type) => expect(step(session(), text, action).reply.command).toMatchObject({ type, input: { network: 'Base' } }));
  it('a correction in either direction is what it says', () => {
    const toAave = session(); step(toAave, 'supply USDC to Kamino on Solana please', kamino({ amount: null }));
    expect(step(toAave, 'actually 100, but on Aave on Base', supply()).reply.command).toMatchObject({ type: 'ADD_SUPPLY', input: { network: 'Base' } });
    const toKamino = session(); step(toKamino, 'supply USDC to Aave on Base please', supply({ amount: null }));
    expect(step(toKamino, 'actually 100, but on Kamino', kamino()).reply.command).toMatchObject({ type: 'ADD_CRYPTO_ACTION', input: { selection: { protocol: 'kamino-lend', network: 'Solana' } } });
  });
  it('two lending steps in one request each keep their own', () => {
    const s = session(), out = steps(s, 'deposit 100 USDC on Aave on Base and 50 USDC into Kamino on Solana', [supply(), kamino({ amount: '50' })]);
    expect(out.reply.kind, out.reply.text).toBe('PROPOSAL'); expect(proposed(s)).toEqual(['ADD_SUPPLY', 'ADD_CRYPTO_ACTION']);
  });
  it('a protocol nobody wrote is asked about, and never becomes Aave; one typing error in its name is its name', () => {
    for (const text of ['Deposit 100 USDC into Camino', 'deposit 100 usdc no kamno', 'supply 100 USDC to kmaino', 'pon 100 USDC en kaminno']) expect(step(session(), text, kamino({ network: null })).reply.command, text).toMatchObject({ input: { selection: { protocol: 'kamino-lend' } } });
    for (const text of ['Deposit 100 USDC into Camno', 'deposit 100 USDC with my kin', 'deposit 100 USDC on Solana']) expect(step(session(), text, kamino({ network: null })).reply, text).toMatchObject({ kind: 'CLARIFICATION', options: ['Kamino Lend', 'Jupiter Lend'] });
    // The model hears which one is missing (a coded outcome that holds nothing private).
    expect(step(session(), 'deposit 100 USDC on Solana', kamino()).feedback?.options).toEqual(['Kamino Lend', 'Jupiter Lend']);
    expect(step(session(), 'supply 100 USDC to Kamino', supply()).reply.command).toBeUndefined();
  });
  it('a goal says its protocol, and one on Solana without it is asked', () => {
    const goal = (text: string, protocol: string | null, network: string | null) => call(session(), text, 'plan_workflow_for_goal', { goal: { source: { network, asset: 'USDC', amount: '100' }, target: { network: null, asset: null, use: 'SUPPLY' }, protocol } }).reply;
    expect(goal('Put 100 USDC to work on Kamino', 'KAMINO_LEND', null).command).toMatchObject({ input: { selection: { protocol: 'kamino-lend' } } });
    expect(goal('Deposit 100 USDC into kamno finance', 'KAMINO_LEND', null).command).toMatchObject({ input: { selection: { protocol: 'kamino-lend' } } });
    expect(goal('Deposit 100 USDC into karino finance, the big one', 'JUPITER_LEND', null)).toMatchObject({ kind: 'CLARIFICATION', options: ['Kamino Lend', 'Jupiter Lend'] });
    expect(goal('put 100 USDC to work on Solana', null, 'SOLANA')).toMatchObject({ kind: 'CLARIFICATION', options: ['Kamino Lend', 'Jupiter Lend'] });
  });
  it('a provider named to rule it out chooses nothing, and "test" is no test network', () => {
    const bridge = (fields: Record<string, unknown> = {}) => act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '10', ...fields });
    for (const text of ['bridge 10 USDC from Base to Arbitrum but not through Mayan', 'bridge 10 USDC from Base to Arbitrum, no relay needed', 'leva 10 USDC da Base para a Arbitrum, sem usar a Mayan']) expect(step(session(), text, bridge()).reply.sentence, text).toBe('bridge 10 USDC from Base to Arbitrum via auto slippage 100 bps');
    for (const text of ['quero fazer um teste, troca 5 USDC por ETH na Base', 'just a test: swap 5 USDC to ETH on Base', 'es una prueba, testes, cambia 5 USDC por ETH en Base']) expect(step(session(), text, swap({ amount: '5' })).reply.kind, text).toBe('PROPOSAL');
    // A network the message does name and the call does not use is still a question.
    expect(step(session(), 'swap 5 USDC to ETH on Base Sepolia', swap({ amount: '5' })).reply.command).toBeUndefined();
  });
});

describe('an amount said in words stands on those words', () => {
  it.each([
    ['troca vinte e cinco usdc por eth na base', '25', 'vinte e cinco usdc', '25'], ['swap 1.5k usdc to eth on base please', '1500', '1.5k', '1,500'], ['quero trocar mil usdc por eth na base', '1000', 'mil', '1,000'],
    ['swap a couple hundred usdc to eth on base', '200', 'a couple hundred', '200'], ['cambia diez mil usdc por eth en base', '10000', 'diez mil', '10,000'], ['swap 10 mil usdc por eth na base', '10000', '10 mil', '10,000'],
  ])('%s is %s, and the proposal shows both', (text, amount, amountSaid, figure) => {
    const { reply } = step(session(), text, { ...swap({ amount }), amountSaid });
    expect(reply.command, reply.text).toMatchObject({ input: { amount } }); expect(reply.notes).toContain(`“${amountSaid}” → ${figure} USDC`);
  });
  it('without its words, or with words that are another number, it is a question', () => {
    const asks = (text: string, action: Record<string, unknown>) => { const { reply } = step(session(), text, action); expect(reply.command, text).toBeUndefined(); expect(reply.kind, text).toBe('CLARIFICATION'); return reply; };
    asks('quero trocar mil usdc por eth na base', swap({ amount: '1000' }));
    expect(asks('troca vinte e cinco usdc por eth na base', swap({ amount: '25' })).text).not.toContain('5,');
    expect(asks('swap 10 usdc to eth on base', { ...swap({ amount: '100' }), amountSaid: '10' }).options).toEqual(['10', '100']);
    asks('swap 10 usdc to eth on base', { ...swap({ amount: '100' }), amountSaid: 'swap 10 usdc' });
    asks('swap some usdc to eth on base', { ...swap({ amount: '100' }), amountSaid: 'a hundred' });
    asks('swap some usdc to eth on base', { ...swap({ amount: '1' }), amountSaid: 'some usdc to eth on base 1' });
  });
  it('a number of an earlier message does not replace the one in this one, whatever is quoted', () => {
    const s = session(); said(s, 'last week I bridged 100 USDC', 'Nice.');
    expect(step(s, 'swap 10 usdc to eth on base', { ...swap({ amount: '100' }), amountSaid: '100 USDC' }).reply).toMatchObject({ kind: 'CLARIFICATION', options: ['10', '100'] });
  });
  it('money is not the token: a hundred dollars of ETH is never a hundred ETH', () => {
    expect(step(session(), 'swap $100 of my ETH to USDC on Base', swap({ inputAsset: 'ETH', outputAsset: 'USDC', amount: '100' })).reply.command).toBeUndefined();
    expect(step(session(), 'swap $100 to ETH on Base with USDC', swap({ amount: '100' })).reply.command).toMatchObject({ input: { amount: '100' } });
  });
  it('is grounded the same in a request of several steps, with what an earlier turn established', () => {
    const s = session([], BOOK);
    said(s, `my friend is ${OTHER_ADDRESS} and I use Base for everything`, 'Got it.');
    const out = steps(s, 'troca mil usdc por eth e depois manda 5 usdc pra ele', [{ ...swap({ amount: '1000' }), amountSaid: 'mil' }, send({ amount: '5', recipient: OTHER_ADDRESS })]);
    expect(out.reply.kind, out.reply.text).toBe('PROPOSAL'); expect(proposed(s)).toEqual(['ADD_CRYPTO_ACTION', 'ADD_RH_TRANSFER']);
    expect(out.reply.notes).toContain('“mil” → 1,000 USDC'); expect(out.reply.notes.join(' ')).toContain('earlier message');
    const invented = steps(session(), 'troca 10 usdc por eth e depois manda 5 usdc pra ele na base', [swap({ amount: '10' }), send({ amount: '5', recipient: OTHER_ADDRESS })]);
    expect(invented.reply.command).toBeUndefined();
    expect(steps(session(), 'swap 10 USDT to ETH on Base then send 1 USDC to me', [swap({ amount: '10' }), { ...send({ amount: '1' }), recipientRef: 'SELF' }]).reply).toMatchObject({ kind: 'CLARIFICATION', options: expect.arrayContaining(['USDT']) });
  });
});

describe('a change relative to what is there', () => {
  const with500 = (applied = true) => { const s = session(); step(s, 'swap 500 USDC to ETH on Base', swap({ amount: '500' })); if (applied) s.apply(); return s; };
  it.each([
    ['increase it by 100', { op: 'INCREASE', value: '100', unit: 'TOKEN' }, '600'], ['increase by $100', { op: 'INCREASE', value: '100', unit: 'TOKEN' }, '600'], ['aumenta em 100', { op: 'INCREASE', value: '100', unit: 'TOKEN' }, '600'],
    ['increase by 10%', { op: 'INCREASE', value: '10', unit: 'PERCENT' }, '550'], ['súbelo un 10%', { op: 'INCREASE', value: '10', unit: 'PERCENT' }, '550'], ['take 3 off that', { op: 'DECREASE', value: '3', unit: 'TOKEN' }, '497'], ['double it', { op: 'MULTIPLY', value: '2', unit: 'TOKEN' }, '1000'],
  ])('%s: 500 becomes %j → %s', (text, amountChange, amount) => {
    for (const applied of [true, false]) {
      const out = change(with500(applied), text, { amountChange });
      expect(out.reply.command, `${applied} ${out.reply.text}`).toMatchObject({ input: { amount } }); expect(out.reply.notes.some(note => note.includes('500 USDC → ')), String(applied)).toBe(true);
    }
  });
  it.each([['by one hundred', '100', 'one hundred', 'INCREASE', '600'], ['cinco vezes maior', '5', 'cinco vezes maior', 'MULTIPLY', '2500'], ['mil a mais', '1000', 'mil a mais', 'INCREASE', '1500']])('%s stands on its words', (text, value, amountSaid, op, amount) => {
    expect(change(with500(), text, { amountChange: { op, value, unit: 'TOKEN' }, amountSaid }).reply.command).toMatchObject({ input: { amount } });
    expect(change(with500(), text, { amountChange: { op, value, unit: 'TOKEN' } }).reply.command).toBeUndefined();
  });
  it.each([
    ['actually make it ten more', { amountChange: { op: 'INCREASE', value: '10', unit: 'TOKEN' }, amountSaid: 'ten' }, '20'], ['mais dez', { amountChange: { op: 'INCREASE', value: '10', unit: 'TOKEN' }, amountSaid: 'dez' }, '20'],
    ['take 3 off that', { amountChange: { op: 'DECREASE', value: '3', unit: 'TOKEN' } }, '7'], ['use half', { amountChange: { op: 'MULTIPLY', value: '0.5', unit: 'TOKEN' }, amountSaid: 'half' }, '5'], ['usa la mitad', { amountChange: { op: 'DECREASE', value: '50', unit: 'PERCENT' }, amountSaid: 'la mitad' }, '5'],
    ['15 bucks', { amount: '15' }, '15'], ['quinze', { amount: '15', amountSaid: 'quinze' }, '15'], ['use arbitrum and double the amount', { network: 'ARBITRUM', amountChange: { op: 'MULTIPLY', value: '2', unit: 'TOKEN' }, amountSaid: 'double the amount' }, '20'],
  ])('%s, of 10 USDC proposed, is %j → %s', (text, changes, amount) => {
    const s = session(); step(s, 'swap 10 USDC to ETH on Base', swap({ amount: '10' }));
    const { reply } = change(s, text, changes); expect(reply.command, reply.text).toMatchObject({ input: { amount } });
  });
  it('an amount split between two steps stands on the words of the split, in each of them', () => {
    const s = session(), out = steps(s, 'take 90 usdc and split it evenly between eth and cbbtc on base', ['ETH', 'cbBTC'].map(outputAsset => ({ ...swap({ outputAsset, amount: '45' }), amountSaid: '90 usdc and split it evenly' })));
    expect(out.reply.kind, out.reply.text).toBe('PROPOSAL'); expect(s.pending?.command).toMatchObject({ steps: [{ input: { amount: '45' } }, { input: { amount: '45' } }] });
    const unsaid = steps(session(), 'swap 90 usdc to eth and cbbtc on base', ['ETH', 'cbBTC'].map(outputAsset => swap({ outputAsset, amount: '45' }))); expect(unsaid.reply.command).toBeUndefined();
  });
  it('an absolute amount stays absolute, a figure nobody said is asked, and nothing is left of nothing', () => {
    expect(change(with500(), 'change it to 100', { amount: '100' }).reply.command).toMatchObject({ input: { amount: '100' } });
    expect(change(with500(), 'a bit more', { amountChange: { op: 'INCREASE', value: '100', unit: 'TOKEN' } }).reply.command).toBeUndefined();
    expect(change(with500(), 'take 500 off', { amountChange: { op: 'DECREASE', value: '500', unit: 'TOKEN' } }).reply).toMatchObject({ kind: 'CLARIFICATION', text: expect.stringContaining('leave nothing') });
    expect(workflowCall('change_workflow_step', JSON.stringify({ language: 'EN', mode: 'EDIT', target: {}, changes: { amount: '5', amountChange: { op: 'INCREASE', value: '1', unit: 'TOKEN' } } }), null)).toMatchObject({ ok: false });
  });
});

describe('one item of a proposal of several', () => {
  const pair = (setup: readonly string[] = []) => { const s = session(setup); steps(s, 'swap 100 USDC to ETH on Base, then supply 50 USDC to Aave on Base', [swap({ amount: '100' }), supply({ amount: '50' })]); expect(proposed(s)).toEqual(['ADD_CRYPTO_ACTION', 'ADD_SUPPLY']); return s; };
  it.each([['cancel the first one', { target: { step: null, ordinal: 'FIRST' } }], ['cancela o swap', { target: { step: 'SWAP', ordinal: null } }], ['quita el intercambio', { target: { step: 'SWAP', ordinal: null }, scope: 'PROPOSED' }]])('%s leaves the other proposed', (text, args) => {
    const s = pair(); remove(s, text, args); expect(proposed(s)).toEqual(['ADD_SUPPLY']); expect(s.pending?.command).toMatchObject({ input: { amount: '50' } });
  });
  it('changing one keeps the other as it was', () => {
    const s = pair(), out = change(s, 'change the supply to 60', { amount: '60' }, { target: { step: 'SUPPLY', ordinal: null } });
    expect(out.reply.kind, out.reply.text).toBe('PROPOSAL'); expect(s.pending?.command).toMatchObject({ type: 'ADD_SEQUENCE', steps: [{ input: { amount: '100' } }, { input: { amount: '60' } }] });
    change(s, 'and the swap 10% bigger', { amountChange: { op: 'INCREASE', value: '10', unit: 'PERCENT' } }, { target: { step: 'SWAP', ordinal: null } });
    expect(s.pending?.command).toMatchObject({ steps: [{ input: { amount: '110' } }, { input: { amount: '60' } }] });
    s.apply(); expect(summaries(s)).toEqual(['SWAP', 'SUPPLY']);
  });
  it('never takes a step of the plan for one of the proposal: said, it is that one; not said and in both, it is asked', () => {
    const s = pair(['supply 25 USDC to Aave on Base']);
    const asked = remove(s, 'cancel the first one', { target: { step: null, ordinal: 'FIRST' } });
    expect(asked.reply.kind).toBe('CLARIFICATION'); expect(asked.reply.options).toHaveLength(2); expect(asked.reply.command).toBeUndefined();
    expect(local(s, asked.reply.options.find(option => option.startsWith('The pending proposal'))!).command).toMatchObject({ type: 'ADD_SUPPLY', input: { amount: '50' } });
    const plan = pair(['supply 25 USDC to Aave on Base']); expect(remove(plan, 'remove the supply I already have', { target: { step: 'SUPPLY', ordinal: null }, scope: 'WORKFLOW' }).reply.command).toMatchObject({ type: 'REMOVE' });
  });
  it('drops them all only when all is what was asked', () => {
    const both = pair(); expect(remove(both, 'cancel both', { all: true }).reply).toMatchObject({ kind: 'ANSWER', dismiss: true }); expect(both.pending).toBeNull();
    const one = session(); step(one, 'swap 10 USDC to ETH on Base', swap({ amount: '10' })); expect(remove(one, 'cancel that').reply.dismiss).toBe(true);
    const several = pair(); expect(remove(several, 'cancel that').reply).toMatchObject({ kind: 'CLARIFICATION' }); expect(several.pending).not.toBeNull();
    expect(remove(session(), 'cancel the proposal', { scope: 'PROPOSED' }).reply.text).toBe('There is no open proposal.');
  });
  it('says when a step now spends the person\'s own balance, and a cap follows the bridge it was copied from', () => {
    const chain = () => { const s = session(); steps(s, 'bridge 100 USDC from Base to Arbitrum and supply it there', [act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '100' }), supply({ network: 'ARBITRUM', amount: null })]); expect(proposed(s)).toHaveLength(2); return s; };
    const cut = remove(chain(), 'drop the bridge', { target: { step: 'BRIDGE', ordinal: null } }); expect(cut.reply.notes.join(' ')).toContain('spends your own balance');
    const s = chain(); change(s, 'bridge 200 instead', { amount: '200' }, { target: { step: 'BRIDGE', ordinal: null } });
    expect(s.pending?.command).toMatchObject({ steps: [{ input: { amount: '200' } }, { input: { amount: '200' } }] });
  });
});

describe('one payment of a Batch Payment', () => {
  const batch = (applied = false) => { const s = session([], [...BOOK, contact('m', 'Mariana', ANABEL)]);
    steps(s, 'send 10 USDC to Ana and 20 USDC to Caio on Base', [{ ...send(), recipientRef: '#1' }, { ...send({ amount: '20' }), recipientRef: '#2' }]); if (applied) s.apply(); return s; };
  const payments = (s: CopilotSession) => (s.pending?.command as unknown as { input: { payments: unknown } }).input.payments;
  it.each([true, false])('changes who, how much, one more and one less, on the same card (applied: %s)', applied => {
    const swapped = batch(applied); change(swapped, 'use Mariana instead of Caio', { recipientRef: '#3' }, { payment: { op: 'CHANGE', ref: '#2' } }); expect(payments(swapped)).toEqual([{ recipient: ANA, amount: '10' }, { recipient: ANABEL, amount: '20' }]);
    const more = batch(applied); change(more, 'Ana gets 5 more', { amountChange: { op: 'INCREASE', value: '5', unit: 'TOKEN' } }, { payment: { op: 'CHANGE', ref: '#1' } }); expect(payments(more)).toEqual([{ recipient: ANA, amount: '15' }, { recipient: CAIO, amount: '20' }]);
    const added = batch(applied); change(added, 'e mais 7 pra Mariana', { amount: '7', recipientRef: '#3' }, { payment: { op: 'ADD' } }); expect(payments(added)).toHaveLength(3);
    const each = batch(applied); change(each, '30 para cada um', { amount: '30' }, { payment: { op: 'EACH' } }); expect(payments(each)).toEqual([{ recipient: ANA, amount: '30' }, { recipient: CAIO, amount: '30' }]);
    expect(change(batch(applied), 'ajusta a Ana', {}, { payment: { op: 'CHANGE', ref: '#1' } }).reply).toMatchObject({ kind: 'CLARIFICATION' });
  });
});

describe('a typed sentence goes to the model; an action does not need one', () => {
  const reads = { portfolioReads: true, yieldReads: true, lendingReads: true, conditionReads: true, marketReads: true, guardianReads: true, canvasDrafts: true, poolReads: true };
  const TYPED = ['Show my Guardians', 'pause my loan Guardian', 'quanto eu tenho na carteira?', 'compara emprestar usdc na kamino e na jupiter lend', 'me avisa quando o ETH cair abaixo de 3000 dólares', 'Notify me when ETH drops below 3000',
    'where can I get the best yield for USDC?', 'Move my Aave loan to Kamino', 'Every week deposit 50 USDC into Kamino', 'supply USDC to Aave on Base', 'use the second one and then show my balance', 'show my positions on Kamino and close them',
    'protect my Aave position', 'muéstrame mis Guardians', 'which tokens can I swap on Base?', 'Quais tokens estão disponíveis na Arbitrum?', 'buy 100 USDC of ETH on Base', 'hello', 'cancel', 'não quero mais isso'];
  it.each(TYPED)('%s', text => { expect(startTurn(session([], BOOK).state, text, envOf(session([], BOOK), reads)).kind).toBe('REMOTE'); });
  it('the same words from a button are read here, and without an agent nothing changed', () => {
    for (const text of ['quanto eu tenho na carteira?', 'where can I get the best yield for USDC?', 'Notify me when ETH drops below 3000']) {
      const s = session(); expect(startTurn(s.state, text, envOf(s, { ...reads, structured: true })).kind, text).toBe('LOCAL'); expect(startTurn(s.state, text, { ...s.env(), surface: 'WEB', ...reads }).kind, text).toBe('LOCAL');
    }
  });
  it('a bare value or an exact option answers FloFi\'s own question; anything else about it is the model\'s', () => {
    const ask = () => { const s = session(); step(s, 'swap 10 USDC to ETH', swap({ network: null, amount: '10' })); return s; };
    expect(local(ask(), 'Base').command).toBeDefined(); expect(local(ask(), 'base').command).toBeDefined();
    for (const text of ['why?', 'whichever is cheaper', 'no', 'cancel', 'use a rede mais barata']) { const s = ask(); expect(startTurn(s.state, text, envOf(s)).kind, text).toBe('REMOTE'); }
    const amount = () => { const s = session(); step(s, 'swap some USDC to ETH on Base', swap()); return s; };
    expect(local(amount(), '10').command).toMatchObject({ input: { amount: '10' } }); expect(local(amount(), 'metade').kind).toBe('CLARIFICATION');
    { const s = amount(); expect(startTurn(s.state, 'what is a fair amount?', envOf(s)).kind).toBe('REMOTE'); }
    // The exact swap grammar needs no model either.
    expect(local(session(), 'swap USDC for ETH on Base').kind).toBe('CLARIFICATION');
  });
  it('a yes or no with a proposal open is about what was last said', () => { const s = session(); step(s, 'swap 10 USDC to ETH on Base', swap({ amount: '10' })); for (const text of ['yes', 'no', 'sim', 'cancel']) expect(startTurn(s.state, text, envOf(s)).kind, text).toBe('REMOTE'); });
  it('a yes confirms FloFi\'s one answer only while that question is the last thing said', () => {
    const open = (s: CopilotSession) => { const draft = s.state.draft!; s.state = { ...s.state, draft: { ...draft, question: 'Use USDC?', line: undefined, amountFill: false, shown: undefined, options: [{ label: 'USDC', fill: { kind: 'EXTRAS', extras: draft.extras ?? {} } }] } as never, transcript: [...s.state.transcript, { role: 'assistant', text: 'Flofi asked: Use USDC?' }] }; };
    const s = session(); step(s, 'swap some USDC to ETH on Base', swap()); open(s);
    expect(s.state.transcript.at(-1)!.text).toBe(askedLine(s.state.draft!)); expect(startTurn(s.state, 'yes', envOf(s)).kind).toBe('LOCAL');
    said(s, 'what is slippage?', 'The gap between two prices. Shall I go on?'); expect(s.state.draft).not.toBeNull();
    for (const text of ['yes', 'no']) expect(startTurn(s.state, text, envOf(s)).kind, text).toBe('REMOTE');
  });
  it('a question of a workflow that changed is over: a sentence goes on, only its answer hears that', () => {
    const s = session(); step(s, 'swap some USDC to ETH on Base', swap()); s.workflow = session(['swap 2 USDC to WETH on Base slippage 50 bps']).workflow;
    expect(local(s, '10').kind).toBe('FAILED');
    const other = session(); step(other, 'swap some USDC to ETH on Base', swap()); other.workflow = s.workflow; expect(startTurn(other.state, 'what does this plan do?', envOf(other)).kind).toBe('REMOTE');
  });
  it('still refuses a secret and a private operation before any model, and an ordinary sentence is neither', () => {
    for (const text of ['abandon ability able about above absent absorb abstract absurd abuse access accident', `0x${'1f'.repeat(32)}`, 'send 1 SOL privately']) { const s = session(); expect(startTurn(s.state, text, envOf(s)).kind, text).toBe('LOCAL'); }
    for (const text of ['please show the best yield for usdc and then swap half into eth', 'swap half the usdc into eth and then supply the rest into aave', 'quero trocar todo meu usdc por eth depois mandar metade para maria']) { expect(looksSecret(text)).toBe(false); const s = session(); expect(startTurn(s.state, text, envOf(s)).kind, text).toBe('REMOTE'); }
  });
});

describe('what the model hears back', () => {
  it('is the engine\'s reason for a purchase that does not match, so it corrects its call; its own words are shown as written', () => {
    const s = session(), out = step(s, 'Quero comprar 200 USDT em WBTC, rede da Arbitrum.', swap({ network: 'ARBITRUM', amount: '200' }));
    expect(out.reply.command).toBeUndefined(); expect(out.feedback).toMatchObject({ outcome: 'CLARIFICATION' });
    expect(said(session(), 'Should I buy 2 NFTs?', 'FloFi cannot trade NFTs.').reply.text).toBe('FloFi cannot trade NFTs.');
    expect(said(session(), 'buy ETH with 100 USDT', 'With 100 USDT you would get about 0.03 ETH.').reply.text).toContain('0.03 ETH');
  });
  it('carries what was typed, so the correction is of the whole call; the person keeps FloFi\'s buttons', () => {
    const s = session(), out = step(s, 'swap half my USDC to ETH', { ...swap({ network: null }), share: { kind: 'PERCENT', value: '50' } });
    expect(out.feedback).toMatchObject({ outcome: 'CLARIFICATION', typed: { steps: [{ share: { kind: 'PERCENT', value: '50' } }] } });
    expect(phraseAgentOutcome(out, { ok: true, text: 'Which network?', intent: null, lifecycle: null }).reply.options).toEqual(out.reply.options);
  });
  it('several purchases or steps are not one purchase to check', () => {
    const s = session(); steps(s, `buy ETH with 100 USDC on Base and send 10 USDC to ${OTHER_ADDRESS}`, [swap({ amount: '100' }), send({ recipient: OTHER_ADDRESS })]); expect(proposed(s)).toHaveLength(2);
    expect(call(session(), 'comprar 100 USDC em ETH na Base', 'plan_workflow_for_goal', { language: 'PT', goal: { source: { network: 'BASE', asset: 'USDC', amount: '100' }, target: { network: 'BASE', asset: 'ETH', use: 'HOLD' } } }).reply.kind).toBe('PROPOSAL');
  });
  it('steps go at the end of the plan: a place in between is told to the model at once', () => {
    expect(workflowCall('propose_workflow_steps', JSON.stringify({ language: 'EN', actions: [swap({ amount: '1' })], insert: { position: 'BEFORE', anchor: {} } }), null)).toMatchObject({ ok: false, output: { detail: expect.stringContaining('arguments.insert') } });
    expect(workflowCall('propose_workflow_steps', JSON.stringify({ language: 'EN', actions: [swap({ amount: '1' })], insert: null }), null)).toMatchObject({ ok: true });
  });
  it('says where the person wants it, for the surface to place it', () => { expect(step(session(), 'forget the plan, just swap 5 USDC to ETH on Base instead', swap({ amount: '5' }), { placement: 'NEW' }).reply.placement).toBe('NEW'); expect(step(session(), 'swap 5 USDC to ETH on Base', swap({ amount: '5' })).reply.placement).toBeUndefined(); });
});

describe('a purchase beside another request', () => {
  const bitcoin = (fields: Record<string, unknown>) => { const read = readGuidedCall({ action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amountUnit: 'ASSET', ...fields }); if (!read.ok) throw new Error(JSON.stringify(read)); return { kind: 'GUIDED' as const, asked: read.call }; };
  /** One typed swap, with what else the model asked for in the same answer. */
  const typed = (s: CopilotSession, text: string, fields: Record<string, unknown>, asks: readonly SurfaceAsk[] = []) => { const checked = workflowCall('propose_workflow_steps', JSON.stringify({ language: 'EN', actions: [swap(fields)] }), null); if (!checked?.ok || checked.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(checked));
    return finish(s, text, { ok: true, text: '', intent: checked.terminal.intent, lifecycle: null, ...checked.terminal.typed ? { typed: checked.terminal.typed } : {}, ...asks.length ? { asks, intentAt: asks.length } : {} }); };
  it.each([
    ['buy bitcoin with 20 USDC on Base and swap 10 USDC to ETH on Base', { amount: '10' }, true], ['swap 10 USDC to ETH on Base and buy bitcoin with 20 USDC on Base', { amount: '10' }, true], ['compre bitcoin com 20 USDC na Base e troque 10 USDC por ETH na Base', { amount: '10' }, true],
    ['compra bitcoin con 20 USDC y cambia 10 USDC por ETH en Base', { amount: '10' }, true], ['buy bitcoin with 20 USDC on Base and swap 20 USDC to ETH on Base', { amount: '20' }, true], ['compre bitcoin com 20 USDC da Arbitrum e troque 10 USDC por ETH na Base', { amount: '10' }, true],
    // The other one is not always a call of the same answer: it was counted as not run, or the person took it back.
    ['buy bitcoin with 20 USDC on Base and swap 10 USDC to ETH on Base', { amount: '10' }, false], ['don\'t buy bitcoin with 20 USDC, swap 10 USDC to ETH on Base instead', { amount: '10' }, false], ['buy ETH with 20 USDC on Base, no wait, 10 USDC', { amount: '10' }, false],
  ] as const)('"%s" is the swap that was typed', (text, fields, asked) => {
    const out = typed(session(), text, fields, asked ? [bitcoin({ amount: '20' })] : []); expect(out.reply, out.reply.text).toMatchObject({ kind: 'PROPOSAL', command: { type: 'ADD_CRYPTO_ACTION', input: { amount: fields.amount, selection: { network: 'Base', from: 'USDC', to: 'ETH' } } } }); expect(out.reply.notes.join()).not.toContain('rest was not done');
  });
  it('an amount of bitcoin another call has is not an amount to receive of this step, and one nobody has still is', () => {
    expect(typed(session(), 'buy 0.001 bitcoin and swap 10 USDC to ETH on Base', { amount: '10' }, [bitcoin({ amount: '0.001', amountUnit: 'BTC' })]).reply.kind).toBe('PROPOSAL');
    for (const fields of [{ amount: '0.5' }, { amount: null }, { inputAsset: 'ETH', outputAsset: 'USDC', amount: '0.5' }]) expect(typed(session(), 'buy 0.5 ETH on Base with my USDC', fields).reply).toMatchObject({ kind: 'CLARIFICATION', text: expect.stringContaining('For 0.5 ETH, I can only quote a fixed input') });
  });
  it.each<readonly [string, Record<string, unknown>, string]>([
    ['buy ETH with 20 USDC on Base', { amount: '20', inputAsset: 'ETH', outputAsset: 'USDC' }, 'the two sides turned round'], ['buy ETH with 20 USDC on Base and alert me at 3000 USDC', { amount: '20', inputAsset: 'ETH', outputAsset: 'USDC' }, 'the same with another figure beside it'],
    ['buy ETH with 20 USDT on Base', { amount: '20' }, 'another token to pay with'], ['buy bitcoin with 20 USDC on Base', { amount: '20', outputAsset: 'cbBTC' }, 'a wrapped token for bitcoin'], ['buy cbBTC with 20 USDC on Base', { amount: '20' }, 'another token to receive'],
    ['buy ETH with 20 USDC on Base', { amount: '200' }, 'a figure nobody wrote'], ['buy ETH with my USDT on Base', { amount: null, share: { kind: 'ALL', value: null } }, 'a share of another token'],
  ])('"%s" with %j is still refused: %s', (text, fields) => { const out = typed(session(), text, fields); expect(out.reply.command, out.reply.text).toBeUndefined(); expect(out.reply.kind).toBe('CLARIFICATION'); });
  it('an address is the one written, whatever else the message asks for', () => {
    const token = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', out = typed(session(), `buy bitcoin with 20 USDC on Base and swap 10 USDC to ETH on Base, recipient: ${OTHER_ADDRESS}`, { amount: '10' }, [bitcoin({ amount: '20' })]); expect(out.reply.command).toBeUndefined();
    // A contract that is of neither side is asked about; one the same answer watches is not this step's.
    expect(typed(session(), `swap 10 USDC to ETH on Base, contract: ${OTHER_ADDRESS}`, { amount: '10' }).reply.command).toBeUndefined();
    const watch = readAutomationCall({ op: 'PROPOSE', rules: [{ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side: 'LT', value: '2', about: { type: 'ASSET', asset: OTHER_ADDRESS, network: 'base' } }] } }] }); if (!watch.ok) throw new Error(watch.detail);
    expect(typed(session(), `alert me if the token ${OTHER_ADDRESS} on Base falls below 2 and swap 10 USDC to ETH on Base`, { amount: '10' }, [{ kind: 'AUTOMATIONS', asked: watch.call }]).reply.kind).toBe('PROPOSAL'); expect(typed(session(), `buy ETH with 10 USDC on Base, contract: ${token}`, { amount: '10' }).reply.kind).toBe('PROPOSAL');
  });
  it('a token of a list FloFi showed is bought by its symbol or by "it", and never in the place of another one', () => {
    const AAA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', BBB = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', listed = () => { const s = session(); s.state = { ...s.state, market: { ask: null, focus: [], list: [[AAA, 'AAA', 'Alpha', 6], [BBB, 'BBB', 'Beta', 5]].map(([address, symbol, name, decimals]) => ({ address, symbol, name, decimals, program: 'SPL_TOKEN' })) } } as never; return s; };
    const into = { network: 'SOLANA', amount: '10', outputAsset: `${AAA}@6` };
    for (const text of ['buy AAA with 10 USDC on Solana', 'buy it with 10 USDC', 'compra esse com 10 USDC', 'buy Alpha with 10 USDC on Solana', 'swap 10 USDC to the first one on Solana']) expect(typed(listed(), text, into).reply, text).toMatchObject({ kind: 'PROPOSAL' });
    for (const text of ['buy BBB with 10 USDC on Solana', 'buy SOL with 10 USDC on Solana', 'swap 10 USDC to BBB on Solana', 'swap 10 USDC to SOL on Solana']) expect(typed(listed(), text, into).reply.command, text).toBeUndefined();
  });
  it('a token another request of the message names is not the one this step receives', () => {
    for (const text of ['swap 10 USDC to ETH on Base and supply 50 USDC to Aave on Base', 'swap 10 USDC to ETH on Base, and tell me when BTC falls to 60000 USD on Base']) expect(typed(session(), text, { amount: '10' }).reply, text).toMatchObject({ kind: 'PROPOSAL' });
    for (const [text, fields] of [['swap 10 USDC to cbBTC on Base, not ETH', {}], ['swap 10 USDC to ETH on Base', { inputAsset: 'ETH', outputAsset: 'USDC' }], ['swap 10 USD to ETH on Base', {}]] as const) expect(typed(session(), text, { amount: '10', ...fields }).reply.command, text).toBeUndefined();
  });
});

describe('a position is the one that was meant', () => {
  it('"exit that one" is asked of the verified positions by what was typed, never refused for its words', () => {
    const s = session(); said(s, 'what is Orca?', 'An exchange on Solana.');
    const out = call(s, 'ok, exit that one', 'manage_liquidity_position', { operation: 'EXIT', protocol: 'ORCA', network: 'SOLANA' });
    // No position is read in this session: the answer is about those facts, and none of it is told to the model.
    expect(out.reply.command).toBeUndefined(); expect(out.feedback).toBeUndefined();
  });
});

describe('when the model did not answer', () => {
  const reads = { portfolioReads: true, yieldReads: true, lendingReads: true, conditionReads: true, marketReads: true, guardianReads: true };
  it('FloFi\'s own reading answers a question and nothing else', () => {
    const s = session();
    expect(localReadFallback(s.state, 'quanto eu tenho na carteira?', envOf(s, reads))).toMatchObject({ kind: 'LOCAL', reply: { portfolioRead: true } });
    expect(localReadFallback(s.state, 'what is slippage?', envOf(s, reads))).toMatchObject({ kind: 'LOCAL', reply: { kind: 'ANSWER' } });
    for (const text of ['supply 10 USDC to Aave on Base', 'swap USDC for ETH on Base', 'Notify me when ETH drops below 3000', 'buy 10 USDC of SOL every Monday at 9am', 'save 0x1111111111111111111111111111111111111111 as Maria', 'pause my automations', 'tell me a joke'])
      expect(localReadFallback(s.state, text, envOf(s, { ...reads, recipientWrites: true })), text).toBeNull();
  });
  it('a yes, a no or a figure on its own answers the assistant that is not there, so nothing is read in it', () => {
    const s = session(); said(s, 'swap 10 USDC to ETH', 'On Base?'); for (const text of ['yes', 'no', 'sim', 'cancel', '20', '50%']) expect(localReadFallback(s.state, text, envOf(s, reads)), text).toBeNull();
  });
  it('leaves FloFi\'s open question open, and never ends it', () => {
    const s = session(); step(s, 'swap some USDC to ETH on Base', swap());
    expect(localReadFallback(s.state, 'cancel', envOf(s, reads))).toBeNull();
    const read = localReadFallback(s.state, 'what is slippage?', envOf(s, reads)); expect(read?.kind === 'LOCAL' && read.next.draft).toEqual(s.state.draft);
  });
});

describe('what the surface says itself', () => {
  it('is kept for the model without figures, and a secret is kept nowhere', () => {
    const s = session(); step(s, 'swap all my USDC to ETH on Base', { ...swap(), share: { kind: 'ALL', value: null } }); filled(s, '4321987654');
    s.state = noteSurfaceReply(s.state, 'run it', 'FloFi simulated the plan: 4321.987654 USDC.');
    expect(sent(s, 'did it work?')).toContain('run it'); expect(sent(s, 'did it work?')).toContain('FloFi simulated the plan'); expect(sent(s)).not.toContain('4321');
    expect(noteSurfaceReply(s.state, `0x${'1f'.repeat(32)}`, 'x')).toBe(s.state); expect(noteSurfaceReply(s.state, 'hi', '  ')).toBe(s.state);
  });
});

// Found by running adversarial calls and sentences against the engine: each one proposed something the person had not said, or sent a figure of their balance.
describe('a call that contradicts the person is asked about, never proposed', () => {
  const bridge = (fields: Record<string, unknown> = {}) => act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '10', ...fields });
  const asks = (out: { reply: { kind: string; command?: unknown; text: string } }, label = out.reply.text) => { expect(out.reply.command, label).toBeUndefined(); expect(out.reply.kind, label).toBe('CLARIFICATION'); return out.reply; };
  it('a bridge to a contact FloFi does not find asks for the wallet, and never pays the person\'s own', () => {
    for (const to of [{ recipientRef: 'NAMED', recipientName: 'Pedro' }, { recipientRef: '#9' }]) {
      const s = session([], BOOK); asks(step(s, 'bridge 10 USDC from Base to Arbitrum to Pedro', { ...bridge(), ...to }));
      expect(local(s, OTHER_ADDRESS).command).toMatchObject({ input: { recipient: expect.stringMatching(new RegExp(OTHER_ADDRESS, 'i')) } });
      asks(steps(session([], BOOK), 'troca 10 USDC por ETH na Base e leva 5 USDC para o Pedro na Arbitrum', [swap({ amount: '10' }), { ...bridge({ amount: '5' }), ...to }]));
    }
    asks(call(session([], BOOK), 'lleva 10 USDC de Base a Pedro en Arbitrum', 'plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: '10' }, target: { network: 'ARBITRUM', asset: 'USDC', use: 'HOLD' }, recipientRef: 'NAMED', recipientName: 'Pedro' } }));
    const paid = session([], BOOK); step(paid, 'bridge 10 USDC from Base to Arbitrum to Ana', { ...bridge(), recipientRef: '#1' }); paid.apply();
    asks(change(paid, 'to Pedro instead', { recipientRef: 'NAMED', recipientName: 'Pedro' }));
  });
  it('a contact on a step that pays nobody is said, not dropped', () => {
    const s = session([], BOOK); step(s, 'swap 100 USDC to ETH on Base', swap({ amount: '100' }));
    expect(change(s, 'manda pro Pedro', { recipientRef: 'NAMED', recipientName: 'Pedro' }).reply).toMatchObject({ kind: 'UNSUPPORTED', text: 'Flofi cannot change the recipient of swap.' });
  });
  it('an address of the message that the call uses nowhere is asked about, whoever was typed instead', () => {
    const text = `Ana asked me to send 10 USDC on Base to ${OTHER_ADDRESS}`;
    for (const recipientRef of ['#1', 'SELF']) asks(step(session([], BOOK), text, { ...send(), recipientRef }));
    asks(step(session([], BOOK), `leva 10 USDC da Base para ${OTHER_ADDRESS} na Arbitrum`, bridge()));
    const s = session(); said(s, `my friend is ${OTHER_ADDRESS}`, 'Noted.'); asks(step(s, `envía 10 USDC en Base a ${ANA}`, send({ recipient: OTHER_ADDRESS })));
    // One that rules an address out, a token's own contract and a contact pasted in full are no such thing.
    expect(step(session(), `send 10 USDC on Base to ${OTHER_ADDRESS}, not to ${ANA}`, send({ recipient: OTHER_ADDRESS })).reply.command).toMatchObject({ input: { recipient: expect.stringMatching(new RegExp(OTHER_ADDRESS, 'i')) } });
    for (const words of [`send 10 of 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 on Base to Ana`, `send 10 USDC on Base to ${ANA}`]) expect(step(session([], BOOK), words, { ...send(), recipientRef: '#1' }).reply.command, words).toMatchObject({ input: { recipient: ANA } });
  });
  it('a goal\'s address nobody wrote is asked about, not left out', () => {
    asks(call(session(), 'get 10 USDC from Base to my friend on Arbitrum', 'plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: '10' }, target: { network: 'ARBITRUM', asset: 'USDC', use: 'HOLD' }, recipient: OTHER_ADDRESS } }));
  });
  it.each([['swap 10 USDC to ETH on Base', { kind: 'ALL', value: null }, '10'], ['buy ETH with 100 USDC on Base', { kind: 'ALL', value: null }, '100'], ['troca 10 usdc por eth na base', { kind: 'PERCENT', value: '50' }, '10'], ['cambia 25 USDC por ETH en Base', { kind: 'ALL_EXCEPT', value: '10' }, '25']])(
    '%s is no share of the balance, whatever the call says: %j', (text, typed, amount) => {
      const s = session(); asks(step(s, text, { ...swap(), share: typed }));
      // Nothing is filled from the balance, now or after the question.
      expect(awaitingAmount(s.state)?.relative).toBeUndefined(); expect(local(s, amount, { balanceAnswer: false }).command).toMatchObject({ input: { amount } });
    });
  it.each([
    ['swap 10 usdc to eth on base', '100', 'usdc to eth'], ['swap 10 usdc to eth on base', '100', 'to eth on base'], ['troca 10 mil usdc por eth na base', '1000', 'mil'], ['swap 1.5k usdc to eth on base', '15000', '1.5k'],
    ['troca 10 mil usdc por eth na base', '10', null], ['swap 1.5k usdc to eth on base', '1.5', null], ['swap 2 thousand usdc to eth on base', '2', null], ['swap some usdc to eth on base in 10 days', '10', null],
  ])('%s read as %s (%s) is a question', (text, amount, amountSaid) => { asks(step(session(), text, { ...swap({ amount }), amountSaid })); });
  it('plain arithmetic the person asked for stands, with the words quoted or not', () => {
    for (const amountSaid of ['10% of 500 USDC', null]) expect(step(session(), 'swap 10% of 500 USDC to ETH on Base', { ...swap({ amount: '50' }), amountSaid }).reply.command).toMatchObject({ input: { amount: '50' } });
    expect(steps(session([], BOOK), 'send 10 usdc to Ana and mil usdc to Caio on Base', [{ ...send(), recipientRef: '#1' }, { ...send({ amount: '1000' }), amountSaid: 'mil usdc', recipientRef: '#2' }]).reply.command).toMatchObject({ input: { payments: [{ amount: '10' }, { amount: '1000' }] } });
  });
  it.each([['swap 100 dollars of ETH to USDC on Base', null], ['swap a hundred dollars of ETH to USDC on Base', 'a hundred dollars'], ['swap 100 euros of ETH to USDC on Base', null]])('%s is not a hundred ETH', (text, amountSaid) => {
    asks(step(session(), text, { ...swap({ inputAsset: 'ETH', outputAsset: 'USDC', amount: '100' }), amountSaid }));
  });
  it('"$100 more" is no 100 more ETH, in a step or in a payment', () => {
    const s = session(); step(s, 'swap 1 ETH to USDC on Base', swap({ inputAsset: 'ETH', outputAsset: 'USDC', amount: '1' }));
    for (const text of ['increase it by $100', 'add 100 dollars']) asks(change(s, text, { amountChange: { op: 'INCREASE', value: '100', unit: 'TOKEN' } }), text);
    const batch = session([], BOOK); steps(batch, 'send 1 ETH to Ana and 2 ETH to Caio on Base', [{ ...send({ asset: 'ETH', amount: '1' }), recipientRef: '#1' }, { ...send({ asset: 'ETH', amount: '2' }), recipientRef: '#2' }]);
    asks(change(batch, 'give Ana $5 more', { amountChange: { op: 'INCREASE', value: '5', unit: 'TOKEN' } }, { payment: { op: 'CHANGE', ref: '#1' } }));
  });
  it('"10% more" is not 10 more, "10 more" is not 10%, and a percentage of a debt or a deposit is no amount of it', () => {
    const with500 = () => { const s = session(); step(s, 'swap 500 USDC to ETH on Base', swap({ amount: '500' })); return s; }, by = (text: string, unit: string) => change(with500(), text, { amountChange: { op: 'INCREASE', value: '10', unit } });
    for (const text of ['aumenta 10%', 'increase it by 10 percent']) { asks(by(text, 'TOKEN'), text); expect(by(text, 'PERCENT').reply.command, text).toMatchObject({ input: { amount: '550' } }); }
    for (const text of ['aumenta em 10', 'add 10 USDC']) { asks(by(text, 'PERCENT'), text); expect(by(text, 'TOKEN').reply.command, text).toMatchObject({ input: { amount: '510' } }); }
    expect(by('súbelo un 10 por ciento', 'PERCENT').reply.command).toMatchObject({ input: { amount: '550' } });
    for (const type of ['WITHDRAW', 'BORROW', 'REPAY'] as const) asks(step(session(), `${type.toLowerCase()} 25% of my USDC on Aave on Base`, act.lending(type, { protocol: 'AAVE_V3', network: 'BASE', asset: 'USDC', amount: '25' })), type);
  });
  it('another token spent does not keep the figure of the first, unless it is the same money', () => {
    const s = (setup = 'USDC') => { const chat = session(); step(chat, `swap 100 ${setup} to cbBTC on Base`, swap({ inputAsset: setup, amount: '100', outputAsset: 'cbBTC' })); return chat; };
    expect(asks(change(s(), 'pay with ETH instead', { inputAsset: 'ETH' })).text).toContain('How much ETH');
    expect(change(s(), 'paga com USDT', { inputAsset: 'USDT' }).reply.command).toMatchObject({ input: { amount: '100', selection: { from: 'USDT' } } });
    expect(change(s(), 'to ETH instead', { outputAsset: 'ETH' }).reply.command).toMatchObject({ input: { amount: '100', selection: { from: 'USDC', to: 'ETH' } } });
    const open = session(); step(open, 'swap 100 USDC to cbBTC', swap({ network: null, amount: '100', outputAsset: 'cbBTC' }));
    expect(asks(change(open, 'desde ETH, en Base', { inputAsset: 'ETH', network: 'BASE' })).text).toContain('How much ETH');
  });
  it('a network said by its own name is that one, whatever word comes before it; a token of that name is not', () => {
    for (const text of ['cambia 10 USDC por ETH sobre Arbitrum, no en Base', 'swap 10 USDC to ETH via Arbitrum, not on Base']) expect(step(session(), text, swap({ network: 'ARBITRUM', amount: '10' })).reply.command, text).toMatchObject({ input: { selection: { network: 'Arbitrum One' } } });
    asks(step(session(), 'swap 10 USDC to ARB on Base', swap({ network: 'ARBITRUM', outputAsset: 'ARB', amount: '10' }))); asks(step(session(), 'swap 1 Ethereum for USDC on Base', swap({ network: 'ETHEREUM', inputAsset: 'ETH', outputAsset: 'USDC', amount: '1' })));
  });
  it('a change that changes nothing is said, and one a step cannot have too', () => {
    const s = session(); step(s, 'swap 10 USDC to ETH on Base', swap({ amount: '10' }));
    expect(change(s, 'send it to me', { recipientRef: 'SELF' }).reply).toMatchObject({ kind: 'UNSUPPORTED' });
    expect(change(s, 'use Kamino', { protocol: 'KAMINO_LEND' }).reply).toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('protocol') });
    const batch = session([], BOOK); steps(batch, 'send 10 USDC to Ana and 20 USDC to Caio on Base', [{ ...send(), recipientRef: '#1' }, { ...send({ amount: '20' }), recipientRef: '#2' }]);
    // The network said beside one payment's amount is no detail to lose.
    expect(change(batch, 'do it on Arbitrum and give Ana 15', { amount: '15', network: 'ARBITRUM' }, { payment: { op: 'CHANGE', ref: '#1' } }).reply).toMatchObject({ kind: 'UNSUPPORTED', text: expect.stringContaining('network') });
  });
});

describe('the request FloFi is still asking about, and the plan beside it', () => {
  /** An open request of two steps: the send has nobody to pay yet. */
  const open = (setup: readonly string[] = []) => { const s = session(setup, BOOK);
    steps(s, 'swap 10 USDC to ETH and then send 5 USDC to Pedro on Base', [swap({ amount: '10' }), { ...send({ amount: '5' }), recipientRef: 'NAMED', recipientName: 'Pedro' }]); expect(s.state.draft).not.toBeNull(); return s; };
  const PLAN = ['swap 2 USDC to WETH on Base slippage 50 bps'], SWAP = { target: { step: 'SWAP', ordinal: null } }, SEND = { target: { step: 'TRANSFER', ordinal: null } }, toCaio = (s: CopilotSession) => change(s, 'send it to Caio', { recipientRef: '#1' }, SEND);
  it('a change of one of its steps keeps the others, and never lands on a step of the plan', () => {
    const s = open(); change(s, 'make the swap 20', { amount: '20' }, SWAP); toCaio(s);
    expect(s.pending?.command).toMatchObject({ steps: [{ input: { amount: '20' } }, { input: { recipient: CAIO, amount: '5' } }] });
    const more = open(); change(more, 'o swap 10% maior', { amountChange: { op: 'INCREASE', value: '10', unit: 'PERCENT' } }, SWAP); toCaio(more);
    expect(more.pending?.command).toMatchObject({ steps: [{ input: { amount: '11' } }, { input: { recipient: CAIO } }] });
    // What FloFi computed for one call vouches for no figure of the next.
    const again = open(); change(again, 'the swap 10% bigger', { amountChange: { op: 'INCREASE', value: '10', unit: 'PERCENT' } }, SWAP);
    expect(steps(again, 'send it to Caio', [swap({ amount: '77' }), { ...send({ amount: '5' }), recipientRef: '#1' }]).reply.command).toBeUndefined();
  });
  it('with such a step in both, it asks which, and does what is then said', () => {
    const s = open(PLAN), asked = change(s, 'make the swap 20', { amount: '20' }, SWAP);
    expect(asked.reply).toMatchObject({ kind: 'CLARIFICATION', text: AGENT_COPY.EN.openOrPlan }); expect(asked.reply.command).toBeUndefined(); expect(asked.feedback?.text).toBe(AGENT_COPY.EN.openOrPlan); expect(s.state.draft).not.toBeNull();
    change(s, 'the new one', { amount: '20' }, { ...SWAP, scope: 'PROPOSED' }); toCaio(s); expect(s.pending?.command).toMatchObject({ steps: [{ input: { amount: '20' } }, { input: { recipient: CAIO } }] });
    expect(change(open(PLAN), 'the one already in the plan', { amount: '2' }, { ...SWAP, scope: 'WORKFLOW' }).reply.kind).toBe('UNSUPPORTED');
    const one = session(PLAN); step(one, 'swap some USDC to ETH on Base', swap()); expect(change(one, 'make the swap 7', { amount: '7' }, SWAP).reply.text).toBe(AGENT_COPY.EN.openOrPlan);
    expect(change(open(PLAN), 'make it 20', { amount: '20' }).reply).toMatchObject({ kind: 'CLARIFICATION' });
  });
  it('one of its steps is left out, or all of it, and "remove everything" beside a plan is asked about', () => {
    const s = open(); expect(remove(s, 'esquece o envio', SEND).reply.command).toMatchObject({ input: { amount: '10', selection: { to: 'ETH' } } });
    expect(remove(open(), 'cancel that').reply).toMatchObject({ kind: 'ANSWER', text: AGENT_COPY.EN.dropped });
    const beside = open(PLAN); expect(remove(beside, 'remove the swap', SWAP).reply.text).toBe(AGENT_COPY.EN.openOrPlan); expect(remove(beside, 'remove everything', { all: true }).reply.text).toBe(AGENT_COPY.EN.openOrPlan); expect(beside.state.draft).not.toBeNull();
    const both = session(); step(both, 'swap 10 USDC to ETH on Base', swap({ amount: '10' })); step(both, 'and supply some USDC to Aave on Base', supply({ amount: null })); expect(remove(both, 'cancel the proposal', { scope: 'PROPOSED' }).reply.dismiss).toBe(true);
  });
  it('a change of an open goal is of the goal, and not of the one step in the plan', () => {
    const goal = (setup: readonly string[] = PLAN) => { const s = session(setup); call(s, 'I want SOL on Solana from my USDC on Base', 'plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: null }, target: { network: 'SOLANA', asset: 'SOL', use: 'HOLD' } } }); return s; };
    expect(change(goal(), 'make it 20', { amount: '20' }).reply.command).toMatchObject({ type: 'ADD_UNIVERSAL_BRIDGE', input: { source: 'base', amount: '20' } });
    expect(change(goal([]), 'desde Arbitrum, 20', { network: 'ARBITRUM', amount: '20' }).reply.command).toMatchObject({ input: { source: 'arbitrum-one', destination: 'solana', amount: '20' } });
    const lend = session(); call(lend, 'put 100 USDC to work on Solana', 'plan_workflow_for_goal', { goal: { source: { network: 'SOLANA', asset: 'USDC', amount: '100' }, target: { network: null, asset: null, use: 'SUPPLY' } } });
    change(lend, '10% more', { amountChange: { op: 'INCREASE', value: '10', unit: 'PERCENT' } }); expect(local(lend, 'Kamino Lend').command).toMatchObject({ input: { amount: '110', selection: { protocol: 'kamino-lend' } } });
  });
  it('a value typed after something else was said is not taken for the older question\'s answer', () => {
    const who = session([], BOOK); step(who, 'send 10 USDC to Ana', { ...send({ network: null }), recipientRef: '#1' }); said(who, 'actually to Caio', 'Sure. Which network?');
    expect(startTurn(who.state, 'Base', envOf(who)).kind).toBe('REMOTE'); expect(step(who, 'Base', { ...send(), recipientRef: '#2' }).reply.command).toMatchObject({ input: { recipient: CAIO } });
    const much = session(); step(much, 'swap 10 USDC to ETH', swap({ network: null, amount: '10' })); said(much, 'could I do 50 instead?', 'Yes, 50. On which network?');
    const out = step(much, 'Base', swap({ amount: '50' })); expect(out.reply.command).toMatchObject({ input: { amount: '50' } }); expect(out.reply.notes.join(' ')).toContain('reading of the conversation');
    const slip = session(); step(slip, 'swap 10 USDC to ETH', swap({ network: null, amount: '10' })); said(slip, 'which is cheaper?', 'Base.'); expect(step(slip, 'Base', swap({ amount: '100' })).reply.command).toBeUndefined();
  });
});

describe('more of what a balance says', () => {
  const all = () => { const s = session(); step(s, 'swap all my USDC to ETH on Base', { ...swap(), share: { kind: 'ALL', value: null } }); filled(s, '4321987654'); s.apply(); return s; };
  it('a conversation opened again no longer knows which amount it was, and tells a model none the person did not write', () => {
    const s = all(); step(s, 'then supply 25 USDC to Aave on Base', supply({ amount: '25' })); s.apply();
    s.state = { ...session().state, transcript: s.state.transcript.map(entry => ({ ...entry, agent: true as const })) };
    const request = sent(s); expect(request).not.toMatch(/4321|4,321/); expect(request).toContain('Supply 25 USDC');
    // The next one kept joins it.
    step(s, 'swap half my USDT to ETH on Base', { ...swap({ inputAsset: 'USDT' }), share: { kind: 'PERCENT', value: '50' } }); filled(s, '1000000000'); expect(sent(s)).not.toMatch(/4321|4,321/);
    // A new conversation about the same plan: what the surface kept with it.
    const fresh = session(); fresh.workflow = s.workflow; expect(sent(fresh, 'is this plan good?', { derivedAmounts: ['4321.987654'] })).not.toMatch(/4321|4,321/);
  });
  it('nor does a simulation of the step as it was, a button whose question is closed, or a line of the surface', () => {
    const s = all(); change(s, 'make it 10', { amount: '10' }); s.apply();
    const details = { status: 'STALE', revision: 1, expiresAt: null, steps: [{ number: 1, action: 'Swap', input: '4321.987654 USDC', output: '1.2 ETH', minimum: '1.1 ETH' }], costs: [{ label: 'Fee', value: '34.5 USDC' }], platformFee: { rate: '0.8%', amounts: ['34.5 USDC'], recorded: null, charged: false } };
    const env = envOf(s); expect(sent(s, 'how is it?', { facts: { ...env.facts, simulation: { ...env.facts.simulation, details } as never } })).not.toMatch(/4321|34\.5/);
    const closed = session(), start = startTurn(closed.state, '4321.987654', envOf(closed, { balanceAnswer: true, structured: true })); expect(JSON.stringify(start)).toContain(BALANCE_ANSWER); if (start.kind === 'REMOTE') expect(JSON.stringify([start.agentRequest, start.request])).not.toContain('4321');
    expect(noteSurfaceReply(session().state, 'connect it', `Connected ${ANA}.`).transcript.at(-1)!.text).toBe('Connected [address].');
  });
  it('"half a USDC" is half of one, and "half" is half of the balance', () => {
    const s = session(); step(s, 'swap some USDC to ETH on Base', swap());
    expect(startTurn(s.state, 'half a usdc', envOf(s)).kind).toBe('REMOTE'); local(s, 'half'); expect(awaitingAmount(s.state)?.relative).toEqual({ kind: 'PERCENT', percent: '50' });
  });
  it('a contact picked after a change of a step settles that change, with everything else it said', () => {
    const book = [contact('a', 'Ana Souza', ANA), contact('b', 'Ana Lima', ANABEL), contact('c', 'Caio', CAIO)], paid = (applied: boolean) => { const s = session([], book); step(s, 'send 10 USDC on Base to Caio', { ...send(), recipientRef: '#1' }); if (applied) s.apply(); return s; };
    for (const applied of [true, false]) {
      const s = paid(applied), asked = change(s, '5 more, and to Ana instead', { amountChange: { op: 'INCREASE', value: '5', unit: 'TOKEN' }, recipientRef: 'NAMED', recipientName: 'Ana' }); expect(asked.reply.options).toEqual(['Ana Souza', 'Ana Lima']);
      expect(local(s, 'Ana Lima').command, String(applied)).toMatchObject({ input: { amount: '15', recipient: ANABEL } });
    }
    const pair = session([], book); steps(pair, 'swap 5 USDC to ETH on Base and send 10 USDC to Caio', [swap({ amount: '5' }), { ...send(), recipientRef: '#1' }]);
    change(pair, 'para a Ana', { recipientRef: 'NAMED', recipientName: 'Ana' }, { target: { step: 'TRANSFER', ordinal: null } }); expect(local(pair, 'Ana Souza').command).toMatchObject({ steps: [{ input: { amount: '5' } }, { input: { amount: '10', recipient: ANA } }] });
    // Part of a long name reaches the model with no number: its mask is asked about, with a button for the contact it may be.
    const long = session([], [contact('x', 'Carteira da empresa Solana', ANA)]), out = step(long, 'manda 10 USDC na Base pra carteira da empresa', send({ recipient: '[saved recipient]' }));
    expect(JSON.stringify(out.request)).not.toMatch(/empresa/i); expect(out.reply).toMatchObject({ kind: 'CLARIFICATION', options: ['Carteira da empresa Solana'] }); expect(local(long, 'Carteira da empresa Solana').command).toMatchObject({ input: { recipient: ANA } });
  });
  it('a question kept with a contact in it holds no address, and pays that contact when it is opened again', () => {
    const s = session([], BOOK); step(s, 'send 10 USDC to Ana', { ...send({ network: null }), recipientRef: '#1' });
    const kept = restorableCopilot(s.state, BOOK); expect(kept).not.toBeNull(); expect(JSON.stringify(kept)).not.toContain(ANA);
    const read = restoredCopilot(JSON.parse(JSON.stringify(kept)))!; s.state = rebindCopilot(read.state, read.bound, snapshotOf(envOf(s)), { ids: read.recipientIds, recipients: BOOK })!;
    expect(local(s, 'Base').command).toMatchObject({ input: { recipient: ANA, amount: '10' } });
    const asked = session([], BOOK); step(asked, 'send some USDC on Base to Ana', { ...send({ amount: null }), recipientRef: '#1' }); expect(JSON.stringify(asked.state.draft?.intent)).not.toContain(ANA);
  });
  it('a contact whose stored name became a network is never chosen by its number', () => {
    const s = session([], [contact('b', 'Base', ANA)]); expect(step(s, 'send 10 USDC to Base', { ...send(), recipientRef: '#1' }).reply.command).toBeUndefined();
  });
});

/** Found by playing correct and wrong calls through the web page and Telegram: what the words of a message may still say to a typed call, and what they may not. */
describe('nothing typed stands in the place of what the person wrote, however they said it', () => {
  const bridge = (fields: Record<string, unknown> = {}) => act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '10', ...fields });
  const offers = (out: { reply: { kind: string; command?: unknown; options: readonly string[]; text: string } }, options: readonly string[], label: string) => { expect(out.reply.command, label).toBeUndefined(); expect(out.reply, label).toMatchObject({ kind: 'CLARIFICATION', options }); };
  it.each([['troca 10 usdc em eth na base'], ['10 usdc viram eth na base, pode ser?'], ['flip 10 usdc into eth on base'], ['10 usdc to eth, base'], ['quiero cambiar 10 USDC por ETH en Base'], ['cambia 10 usdc a eth en base'], ['compra ETH con 10 USDC en Base'], ['usdc → eth, 10, base']])('another token than ETH in "%s"', text => {
    for (const outputAsset of ['USDT', 'WETH', 'cbBTC']) offers(step(session(), text, swap({ amount: '10', outputAsset })), ['ETH', outputAsset], `${text} ${outputAsset}`);
    expect(step(session(), text, swap({ amount: '10' })).reply.command, text).toMatchObject({ input: { selection: { to: 'ETH' } } });
  });
  it('another token than the one sent, deposited, or received by a step of several', () => {
    for (const text of [`envía 10 usdc a ${ANA} en base`, `${ANA} gets 10 usdc over base`]) { offers(step(session(), text, send({ asset: 'USDT', recipient: ANA })), ['USDC', 'USDT'], text); expect(step(session(), text, send({ recipient: ANA })).reply.command, text).toMatchObject({ input: { asset: 'USDC' } }); }
    offers(step(session(), 'mete 100 usdc en aave en base', supply({ asset: 'GHO' })), ['USDC', 'GHO'], 'supply');
    offers(steps(session(), 'swap 20 usdc to eth on base, then swap 5 usdc to link on arbitrum', [swap({ amount: '20' }), swap({ amount: '5', network: 'ARBITRUM', outputAsset: 'ARB' })]), ['LINK', 'ARB'], 'two steps');
  });
  it('a change of a step is held to the same, also where the token is not on its network', () => {
    const changed = (text: string, changes: Record<string, unknown>) => { const s = session(); step(s, 'swap 50 USDC to ETH on Base please', swap({ amount: '50' })); return change(s, text, changes); };
    for (const text of ['muda pra usdt', 'cámbialo a usdt', 'usdt instead']) { offers(changed(text, { outputAsset: 'DAI' }), ['USDT', 'DAI'], text); expect(changed(text, { outputAsset: 'USDT' }).reply.command, text).toBeDefined(); }
    offers(changed('na real quero link', { outputAsset: 'AAVE' }), ['LINK', 'AAVE'], 'link');
    offers(changed('que corra en arbitrum', { network: 'ETHEREUM' }), ['Arbitrum One', 'Ethereum'], 'network'); expect(changed('que corra en arbitrum', { network: 'ARBITRUM' }).reply.command).toBeDefined();
  });
  it('another destination of a bridge', () => {
    for (const text of ['pasa 10 usdc de base a arbitrum porfa', 'manda 10 usdc meus da base p arbitrum, sem swap', 'quiero llevar 10 USDC de Base a Arbitrum']) { expect(step(session(), text, bridge({ destinationNetwork: 'ETHEREUM' })).reply.command, text).toBeUndefined(); expect(step(session(), text, bridge()).reply.command, text).toBeDefined(); }
  });
  it('a token read from another name, one only mentioned, and one that is being replaced ask nothing', () => {
    for (const [text, fields] of [['troca 10 dólares digitais por ether na Base', {}], ['swap $10 of my stables into ethereum on Base, I also hold USDT', {}], ['swap 10 USDC to ETH on Base. By the way I also hold 300 USDT', {}], ['put 10 USDC into bitcoin, the coinbase one, on base; not WETH', { outputAsset: 'cbBTC' }], ['vende 10 tether por ETH na Base', { inputAsset: 'USDT' }]] as const)
      expect(step(session(), text, swap({ amount: '10', ...fields })).reply.command, text).toBeDefined();
    // An ordinary word that is also a stock's ticker ("on", "now", "run") is no token somebody asked for.
    expect(step(session(), 'run it now: put 10 dollars on apple, robinhood chain', swap({ amount: '10', network: 'ROBINHOOD', inputAsset: 'USDG', outputAsset: 'AAPL' })).reply.text).not.toMatch(/\bNOW\b|\bRUN\b|\bON\b/);
    const s = session(); step(s, 'swap 50 USDC to LINK on Arbitrum', swap({ amount: '50', network: 'ARBITRUM', outputAsset: 'LINK' })); expect(change(s, 'the coin of the network itself rather than link', { outputAsset: 'ARB' }).reply.command).toBeDefined();
  });
  it('a currency beside the amount is how much, where the token they pay with is written too', () => {
    expect(step(session(), 'coloca 50 dólares em ETH na Base, pagando com USDC', swap({ amount: '50' })).reply.command).toMatchObject({ input: { selection: { from: 'USDC', to: 'ETH' } } });
    expect(step(session(), 'coloca 50 dólares em ETH na Base', swap({ amount: '50' })).reply).toMatchObject({ kind: 'CLARIFICATION' });
  });
});
describe('payments to addresses the person wrote', () => {
  const pays = (text: string, ...sends: readonly (readonly [string, string])[]) => { const actions = sends.map(([amount, recipient]) => send({ amount, recipient })); return sends.length > 1 ? steps(session([], BOOK), text, actions) : step(session([], BOOK), text, actions[0]!); };
  const A = OTHER_ADDRESS, B = `0x${'8'.repeat(40)}`;
  it.each([[`send 10 USDC on Base to ${A} and tell me the fee`], [`send 10 USDC on Base to ${A}, and what is slippage?`], [`manda 10 USDC na Base pra ${A} e salva como Bia`], [`manda 10 USDC na Base pra ${A}, é minha amiga`], [`quero mandar 10 USDC na Base pra ${A}, mas não pra Ana`], [`envía 10 USDC en Base a ${A} y guárdalo como Bia`]])('one payment is one, whatever comes after it: "%s"', text => {
    expect(pays(text, ['10', A]).reply.command, text).toMatchObject({ type: 'ADD_RH_TRANSFER', input: { amount: '10', recipient: expect.stringMatching(new RegExp(A, 'i')) } });
  });
  it.each([[`send 10 USDC to ${A} and 5 to ${B}, on Base`], [`manda 10 USDC na Base pra ${A} e 5 pra ${B}`], [`na Base: ${A} recebe 10 USDC, ${B} recebe 5 USDC`], [`envía 10 USDC a ${A} y 5 USDC a ${B} en Base`], [`10 usdc p/ ${A}, 5 usdc p/ ${B}, base`]])('two are two, in no form anybody has to know: "%s"', text => {
    const { reply } = pays(text, ['10', A], ['5', B]); expect(reply.command, text).toMatchObject({ type: 'ADD_BATCH_PAYMENT', input: { payments: [{ amount: '10' }, { amount: '5', recipient: B }] } }); expect(reply.text).toContain(B);
  });
  it('the same amount for each', () => { for (const text of [`manda 10 USDC na Base pra ${A} e ${B}`, `send ${A} and ${B} 10 USDC each on Base`]) expect(pays(text, ['10', A], ['10', B]).reply.command, text).toMatchObject({ type: 'ADD_BATCH_PAYMENT', input: { payments: [{ amount: '10' }, { amount: '10' }] } }); });
  it('are refused where the person wrote another pair, another amount, or somebody the call leaves out', () => {
    for (const [text, sends] of [[`send 10 USDC to ${A} and 5 to ${B}, on Base`, [['5', A], ['10', B]]], [`send 10 USDC to ${A} and 5 USDC to ${B} on Base`, [['10', A]]], [`manda 10 USDC na Base pra ${A} e ${B}`, [['10', A], ['100', B]]], [`manda 10 USDC na Base pra ${A}, ${B} e ${CAIO}`, [['10', A], ['10', B]]], [`manda 10 USDC na Base pra ${A}`, [['10', A], ['10', B]]]] as const) expect(pays(text, ...sends).reply.command, text).toBeUndefined();
  });
  it('one address that nothing uses is said on the proposal, never left out in silence', () => { const { reply } = pays(`manda 10 USDC na Base pra ${A} e ${B}`, ['10', A]); expect(reply.command).toBeDefined(); expect(reply.notes.join('\n')).toContain(`${B} is in your message and not in this request.`); });
  it('a later message may give another amount', () => { const s = session(); steps(s, `send 10 USDC to ${A} and 5 USDC to ${B}`, [send({ amount: '10', recipient: A, network: null }), send({ amount: '5', recipient: B, network: null })]); expect(steps(s, 'Base, and make the second 7', [send({ amount: '10', recipient: A }), send({ amount: '7', recipient: B })]).reply.command).toMatchObject({ input: { payments: [{ amount: '10' }, { amount: '7' }] } }); });
  it('an address typed in the message that also saves it is still the person\'s own word once it has a name', () => {
    const s = session(), text = `salva ${ANA} como Ana e manda 10 USDC na Base pra ela`, start = startTurn(s.state, text, envOf(s)); if (start.kind !== 'REMOTE') throw new Error('read without the model');
    s.recipients = BOOK; const checked = workflowCall('propose_workflow_steps', JSON.stringify({ language: 'PT', actions: [send({ recipient: ANA })] }), null); if (!checked?.ok || checked.terminal.kind !== 'INTENT') throw new Error('call');
    expect(finishAgentTurn(start.turn, { ok: true, text: '', intent: checked.terminal.intent, lifecycle: null, ...checked.terminal.typed ? { typed: checked.terminal.typed } : {} }, envOf(s)).reply.command).toMatchObject({ input: { recipient: ANA, amount: '10' } });
    // Nobody typed Caio's: his being a contact does not make it theirs.
    expect(step(session([], BOOK), 'manda 10 USDC na Base pra Caio', send({ recipient: CAIO })).reply.command).toBeUndefined();
  });
  it('"the same wallet" is the one the agent says, in any words: an address the person wrote, or a contact, and the proposal says which', () => {
    const again = (s: CopilotSession, text: string) => step(s, text, send({ amount: '5' }), { reuse: { from: { step: 'TRANSFER', ordinal: 'LAST' }, fields: ['recipient'] } });
    for (const text of ['Ahora 5 USDC más a la misma cartera, en Base', 'outro de 5 usdc na base, usa a msm carteira', 'whoever got that one gets 5 USDC on Base as well']) {
      const typed = session(); step(typed, `send 10 USDC on Base to ${A} please`, send({ recipient: A })); typed.apply(); expect(again(typed, text).reply.command, text).toMatchObject({ input: { amount: '5', recipient: expect.stringMatching(new RegExp(A, 'i')) } });
      const named = session([], BOOK); step(named, 'send 10 USDC on Base to Ana', { ...send(), recipientRef: '#1' }); named.apply(); const { reply } = again(named, text); expect(reply.command, text).toMatchObject({ input: { amount: '5', recipient: ANA } }); expect(reply.notes.join(' ')).toContain('“Ana”');
    }
    // Two were written: which of them is the person's to say.
    const two = session(); said(two, `is ${B} a contract?`, 'It is a wallet.'); step(two, `send 10 USDC on Base to ${A} please`, send({ recipient: A })); two.apply(); expect(again(two, 'y otros 5 usdc en base para el de antes').reply.command).toBeUndefined();
  });
  it('in a chat that applies nothing, the last send is the one FloFi just proposed', () => {
    const chat = session(); step(chat, `send 10 USDC on Base to ${ANA} please`, send({ recipient: ANA })); const { reply } = step(chat, 'whoever got that one gets 5 USDC on Base as well', send({ amount: '5' }), { reuse: { from: { step: 'TRANSFER', ordinal: 'LAST' }, fields: ['recipient'] } });
    expect(reply.command).toMatchObject({ input: { amount: '5', recipient: ANA } }); expect(step(session(), 'the same wallet gets 5 USDC on Base', send({ amount: '5' }), { reuse: { from: { step: 'TRANSFER', ordinal: 'LAST' }, fields: ['recipient'] } }).reply.command).toBeUndefined();
  });
  it('a bridge says what arrives in the language of the answer', () => {
    const notes = (language: 'EN' | 'PT', destination: 'ARBITRUM' | 'SOLANA') => step(session(), 'pode levar 10 USDC da Base pra lá? bridge 10 USDC from Base to Arbitrum or Solana', act.bridge({ sourceNetwork: 'BASE', destinationNetwork: destination, asset: 'USDC', amount: '10' }), { language }).reply.notes.join('\n');
    for (const destination of ['ARBITRUM', 'SOLANA'] as const) { expect(notes('PT', destination)).toMatch(/fundos reais/i); expect(notes('PT', destination)).not.toMatch(/Real funds|arrives as/); expect(notes('EN', destination)).toMatch(/real funds/i); }
  });
  it('in a chat that keeps no contacts, an address to save does not hold back the swap beside it', () => {
    const text = `salva ${ANA} como Ana e troca 10 USDC por ETH na Base`, chat = step(session(), text, swap({ amount: '10' }), {}); expect(chat.reply.kind, 'on the web saving is a call of its own').toBe('CLARIFICATION');
    const { reply } = call(session(), text, 'propose_workflow_steps', { actions: [swap({ amount: '10' })] }, { surface: 'TELEGRAM' }); expect(reply.command).toBeDefined(); expect(reply.notes.join('\n')).toContain(`${ANA} is in your message and not in this request.`);
  });
});

describe('a change keeps what it does not name', () => {
  const OWNER = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', OBLIGATION = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH', mint = SOLANA_LENDING_ASSETS.find(({ symbol }) => symbol === 'USDC')!;
  const bridge = (fields: Record<string, unknown> = {}) => act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '100', ...fields }), onBridge = { target: { step: 'BRIDGE', ordinal: null } };
  const amounts = (s: CopilotSession) => { const command = s.pending?.command; return command?.type === 'ADD_SEQUENCE' ? command.steps.map(item => (item as unknown as { input: { amount: string } }).input.amount) : []; };
  it('a step that only had the same figure as the bridge before it keeps it; one that spends what the bridge delivers follows it', () => {
    const apart = session(); steps(apart, 'bridge 100 USDC from Base to Arbitrum and swap 100 USDT to ETH on Base', [bridge(), swap({ inputAsset: 'USDT', amount: '100' })]);
    expect(proposed(apart)).toHaveLength(2); change(apart, 'make the bridge 50', { amount: '50' }, onBridge); expect(amounts(apart)).toEqual(['50', '100']);
    const coins = session(); steps(coins, 'bridge 1 SOL from Solana to Base and swap 1 ETH to USDC on Base', [bridge({ sourceNetwork: 'SOLANA', destinationNetwork: 'BASE', asset: 'SOL', amount: '1' }), swap({ inputAsset: 'ETH', outputAsset: 'USDC', amount: '1' })]);
    expect(proposed(coins)).toHaveLength(2); change(coins, 'make the bridge 2', { amount: '2' }, onBridge); expect(amounts(coins)).toEqual(['2', '1']);
    const funded = session(), first = steps(funded, 'bridge 100 USDC from Base to Arbitrum and swap it to ETH there', [bridge(), swap({ network: 'ARBITRUM', amount: null })]); expect(proposed(funded), first.reply.text).toHaveLength(2);
    change(funded, 'make the bridge 50', { amount: '50' }, onBridge); expect(amounts(funded)).toEqual(['50', '50']);
  });
  it('"repay all" stays whole when only its ceiling changes, with its market and position', () => {
    const s = session(); s.verified = { orcaPrice: null, solanaOwner: OWNER, orcaPositions: null, remaining: [] };
    const reserve = solanaLendingMarketOption('kamino-main-usdc', 'supply')!.market, token = { mint: mint.mint, symbol: 'USDC', decimals: mint.decimals, amount: '100000000' };
    s.lending = { owner: OWNER, positions: { complete: true, notices: [], provenance: { 'kamino-lend': 'MOCKED', 'jupiter-lend': 'MOCKED' }, observedAt: {}, positions: [{ protocol: 'kamino-lend', marketId: null, manageable: true,
      view: { model: 'KAMINO_OBLIGATION', obligation: OBLIGATION, exists: true, elevationGroup: 0, ltvBps: 3210, maxLtvBps: 7500, liquidationLtvBps: 8000, slot: 470_000_000, deposits: [], borrows: [{ ...token, reserve }] } }] } } as never;
    const first = step(s, 'repay all my USDC debt on Kamino', { ...act.lending('REPAY', { protocol: 'KAMINO_LEND', network: 'SOLANA', asset: 'USDC', amount: null }), share: { kind: 'ALL', value: null } });
    expect(first.reply.command, first.reply.text).toMatchObject({ input: { amountMode: 'FULL', position: OBLIGATION } });
    const { reply } = change(s, 'make it at most 105', { amount: '105' });
    expect(reply.command, reply.text).toMatchObject({ input: { amount: '105', amountMode: 'FULL', position: OBLIGATION, selection: { market: 'kamino-main-usdc' } } }); expect(reply.notes.join(' ')).toContain('Still repay all');
  });
  it('the market picked for a proposed deposit is not asked for again', () => {
    const s = session(), asked = step(s, 'supply 2 SOL on Jupiter Lend', supply({ protocol: 'JUPITER_LEND', network: 'SOLANA', asset: 'SOL', amount: '2' }));
    expect(asked.reply.kind).toBe('CLARIFICATION'); const picked = local(s, asked.reply.options[0]!, { structured: true }); expect(picked.command, picked.text).toBeDefined();
    const market = (picked.command as unknown as { input: { selection: { market: string } } }).input.selection.market;
    expect(change(s, 'make it 3', { amount: '3' }).reply.command).toMatchObject({ input: { amount: '3', selection: { market } } });
  });
  it.each([null, 'PROPOSED'])('an answer about the proposed step keeps the rest of the change it completes (scope %s)', scope => {
    const where = scope ? { scope } : {}, s = session(); steps(s, 'swap 100 USDC to ETH on Base, then supply 50 USDC to Aave on Base', [swap({ amount: '100' }), supply({ amount: '50' })]);
    const asked = change(s, 'do the supply on Solana and make it 40', { network: 'SOLANA', amount: '40' }, { target: { step: 'SUPPLY', ordinal: null } }); expect(asked.reply.options, asked.reply.text).toEqual(['Kamino Lend', 'Jupiter Lend']);
    change(s, 'the Kamino one', { protocol: 'KAMINO_LEND' }, where); expect(s.pending?.command).toMatchObject({ type: 'ADD_SEQUENCE', steps: [{ input: { amount: '100' } }, { input: { amount: '40', selection: { protocol: 'kamino-lend', network: 'Solana' } } }] });
    // The same of a value nobody had written, once they say it.
    const one = session(); step(one, 'swap 50 USDC to ETH on Base', swap({ amount: '50' })); expect(change(one, 'make it 100', { amount: '100', network: 'ARBITRUM' }).reply.kind).toBe('CLARIFICATION');
    expect(change(one, 'yes, Arbitrum too', { network: 'ARBITRUM' }, where).reply.command).toMatchObject({ input: { amount: '100', selection: { network: 'Arbitrum One' } } });
  });
  it('"cancel that" is about the proposal on screen, also when it is a removal; the step it names stays in the plan', () => {
    for (const command of [{ type: 'REMOVE', nodeId: '' }, { type: 'REMOVE_MANY', nodeIds: [] as string[] }]) for (const scope of ['PROPOSED', null]) {
      const s = session(['swap 2 USDC to WETH on Base slippage 50 bps', 'supply 25 USDC to Aave on Base']), nodes = workflowSteps(s.workflow, s.context).filter(item => item.kind !== 'TEMPLATE').map(item => item.nodeId);
      s.propose({ ...command, ...'nodeId' in command ? { nodeId: nodes[0]! } : { nodeIds: nodes }, source: 'CHAT', baseRevision: s.workflow.revision } as never);
      const { reply } = remove(s, 'cancel that', scope ? { scope } : {}); expect(reply, `${command.type} ${scope}`).toMatchObject({ kind: 'ANSWER', dismiss: true }); expect(reply.command).toBeUndefined(); expect(s.pending).toBeNull(); expect(summaries(s)).toHaveLength(2);
    }
    // "Remove everything" may be the plan's steps too: it is asked, as with any other proposal.
    const s = session(['swap 2 USDC to WETH on Base slippage 50 bps', 'supply 25 USDC to Aave on Base']); s.propose({ type: 'REMOVE', nodeId: workflowSteps(s.workflow, s.context).find(item => item.kind === 'SWAP')!.nodeId, source: 'CHAT', baseRevision: s.workflow.revision } as never);
    expect(remove(s, 'remove everything', { all: true }).reply).toMatchObject({ kind: 'CLARIFICATION', options: ['The proposal', 'The steps in the plan'] });
    expect(remove(s, 'remove the supply too', { target: { step: 'SUPPLY', ordinal: null }, scope: 'WORKFLOW' }).reply.command).toMatchObject({ type: 'REMOVE' });
  });
});

describe('what a call says in the place of what was written', () => {
  const bridge = (fields: Record<string, unknown> = {}) => act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '10', ...fields });
  it.each(['bridge 10 USDC.e from Arbitrum to Base', 'leva 10 USDC.e da Arbitrum pra Base', 'pasa 10 USDC.e de Arbitrum a Base'])('USDC.e is no USDC, and is itself: %s', text => {
    const { reply } = step(session(), text, bridge()); expect(reply.command, reply.text).toBeUndefined(); expect(reply.options).toEqual(expect.arrayContaining(['USDC.e', 'USDC']));
    // Typed as it was written, all that is left to say is what arrives.
    expect(step(session(), text, bridge({ asset: 'USDC.e' })).reply.text).toBe('Which asset do you want to receive on Base?');
    expect(steps(session(), `${text}. swap 5 USDT to ETH on Base`, [bridge(), swap({ inputAsset: 'USDT', amount: '5' })]).reply.command).toBeUndefined();
  });
  it('a bridged token beside its native one is not what is received', () => {
    const { reply } = step(session(), 'bridge 10 USDC.e from Arbitrum to USDC on Base.', bridge({ asset: 'USDC.e', outputAsset: 'USDC' })); expect(reply.command, reply.text).toBeDefined();
    expect(step(session(), 'bridge from Arbitrum to Base 10 USDC.', bridge()).reply.command).toBeDefined();
  });
  it('an address on Solana that nobody wrote is asked about, and never becomes their own wallet', () => {
    const to = (fields: Record<string, unknown>) => bridge({ sourceNetwork: 'BASE', destinationNetwork: 'SOLANA', ...fields }), RAFA = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
    const asked = step(session(), 'bridge 10 USDC from Base to Solana for my brother', to({ recipient: RAFA })); expect(asked.reply.command, asked.reply.text).toBeUndefined(); expect(asked.reply.text).toContain('could not find that recipient address');
    const s = session(); said(s, `my brother is ${RAFA}`, 'Got it.'); expect(step(s, 'bridge 10 USDC from Base to Solana for him', to({ recipient: `${RAFA.slice(0, -1)}N` })).reply.command).toBeUndefined();
    const known = session(); said(known, `my brother is ${RAFA}`, 'Got it.'); expect(step(known, 'bridge 10 USDC from Base to Solana for him', to({ recipient: RAFA })).reply.command).toMatchObject({ input: { recipient: RAFA } });
    expect(step(session(), 'bridge 10 USDC from Base to Solana', to({ recipient: null })).reply.command).toBeDefined();
    // The one the step already pays is FloFi's own: another amount does not lose it.
    const applied = session(); step(applied, `bridge 10 USDC from Base to Solana to ${RAFA}`, to({ recipient: RAFA })); applied.apply(); applied.state = emptyConversation();
    expect(change(applied, 'make it 20', { amount: '20' }).reply.command).toMatchObject({ input: { amount: '20', recipient: RAFA } });
  });
  it('Aave does not take the place of another protocol in a request of several steps, nor in silence in a later message', () => {
    const route = act.bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', asset: 'USDC', amount: '50' });
    for (const text of ['bridge 50 USDC from Arbitrum to Base and deposit it in Kamino', 'leva 50 USDC da Arbitrum pra Base e deposita na Kamino', 'pasa 50 USDC de Arbitrum a Base y deposítalos en Jupiter Lend']) {
      expect(steps(session(), text, [route, supply({ amount: null })]).reply.command, text).toBeUndefined();
      expect(call(session(), text, 'plan_workflow_for_goal', { goal: { source: { network: 'ARBITRUM', asset: 'USDC', amount: '50' }, target: { network: 'BASE', asset: 'USDC', use: 'SUPPLY' }, protocol: null } }).reply.command, text).toBeUndefined();
    }
    expect(steps(session(), 'bridge 50 USDC from Arbitrum to Base and supply it on Aave, not Kamino', [route, supply({ amount: null })]).reply.command).toBeDefined();
    const later = session(); said(later, 'I want to deposit 100 USDC in Kamino', 'On which network?'); const { reply } = step(later, 'on Base', supply());
    expect(reply.command, reply.text).toBeDefined(); expect(reply.notes.join(' ')).toContain('You also named Kamino Lend. This step uses Aave V3.');
  });
  it('a goal on Aave with the funds on Solana is asked for a network of Aave', () => {
    const { reply } = call(session(), 'I have 100 USDC on Solana, put it to work on Aave', 'plan_workflow_for_goal', { goal: { source: { network: 'SOLANA', asset: 'USDC', amount: '100' }, target: { network: null, asset: null, use: 'SUPPLY' }, protocol: 'AAVE_V3' } });
    expect(reply.kind).toBe('CLARIFICATION'); expect(reply.options).toContain('Base'); expect(reply.options).not.toContain('Kamino Lend');
  });
  it.each(['Borrow 50 USDC against my SOL', 'pega 50 USDC emprestado contra o meu SOL', 'préstame 50 USDC contra mi SOL', 'borrow 50 USDC on Solana'])('a loan with no protocol typed is asked which of Solana\'s: %s', text => {
    const { reply } = step(session(), text, act.lending('BORROW', { protocol: null, network: null, asset: 'USDC', amount: '50' })); expect(reply.command).toBeUndefined(); expect(reply.options, reply.text).toEqual(['Kamino Lend', 'Jupiter Lend']);
  });
  it('a loan whose next step is on Solana is one of Solana; with nothing that says so it is asked for a network', () => {
    const borrow = act.lending('BORROW', { protocol: null, network: null, asset: 'USDC', amount: '50' });
    expect(steps(session(), 'borrow 50 USDC and swap 20 USDC to USDT over there on Solana', [borrow, swap({ network: 'SOLANA', outputAsset: 'USDT', amount: '20' })]).reply.options).toEqual(['Kamino Lend', 'Jupiter Lend']);
    expect(step(session(), 'borrow 50 USDC', borrow).reply.options).toContain('Base');
  });
  it('both protocols of Solana written: the one typed is taken, and the proposal names the other', () => {
    const kamino = supply({ protocol: 'KAMINO_LEND', network: 'SOLANA' }), notes = (s: CopilotSession, text: string, more: Record<string, unknown> = {}) => step(s, text, kamino, more).reply;
    const { command, notes: said } = notes(session(), 'deposit 100 USDC on Kamino or Jupiter Lend, whichever pays more'); expect(command).toMatchObject({ input: { selection: { protocol: 'kamino-lend' } } }); expect(said.join(' ')).toContain('You also named Jupiter Lend. This step uses Kamino Lend.');
    expect(notes(session(), 'deposita 100 USDC na Kamino ou na Jupiter Lend, a que pagar mais', { language: 'PT' }).notes.join(' ')).toContain('Você também citou Jupiter Lend. Este passo usa Kamino Lend.');
    expect(notes(session(), 'deposit 100 USDC on Kamino').notes.join(' ')).not.toContain('You also named');
    const moved = session(); step(moved, 'deposit 100 USDC on Kamino', kamino); const { reply } = change(moved, 'Jupiter Lend instead of Kamino', { protocol: 'JUPITER_LEND' }); expect(reply.command, reply.text).toBeDefined(); expect(reply.notes.join(' ')).not.toContain('You also named');
    const both = steps(session(), 'deposit 100 USDC on Kamino and 50 USDC on Jupiter Lend', [kamino, supply({ protocol: 'JUPITER_LEND', network: 'SOLANA', amount: '50' })]).reply; expect(both.command, both.text).toBeDefined(); expect(both.notes.join(' ')).not.toContain('You also named');
  });
});

describe('how much of a position, and where it is, are the person\'s own', () => {
  const at = (chain: 'eip155:8453' | 'eip155:42161', network: string, weth: string, usdc: string): LiquidityPositionView => {
    const [a, b] = [{ symbol: 'WETH', address: weth, decimals: 18 }, { symbol: 'USDC', address: usdc, decimals: 6 }], profile = catalogPoolOn(chain, a, b, 500), tokenOf = ({ symbol, address, decimals }: typeof a) => ({ symbol, address, decimals });
    const view = { ref: { protocol: 'UNISWAP_V3' as const, chain, network, manager: profile.positionManager, pool: profile.pool, positionId: '123456', owner: TEST_WALLET }, token0: tokenOf(profile.token0), token1: tokenOf(profile.token1), feeTier: 500, tickLower: -200_000, tickUpper: -190_000,
      price: { base: 'USDC', quote: 'WETH' }, lowerPrice: '0.000207', upperPrice: '0.000560', currentPrice: '0.000333', rangeState: 'IN_RANGE' as const, liquidity: '123456789', principal: ['500000000000000000', '1500000000'] as const, recordedOwed: ['0', '0'] as const, collectable: ['1000000000000000', '2500000'] as const,
      status: 'OPEN' as const, manageable: { ok: true } as const, observedAt: '2026-12-24T00:00:00.000Z', observedAtHeight: 30_000_000 };
    return { ...view, operations: liquidityPositionOperations(view) };
  };
  const BASE = at('eip155:8453', 'Base', '0x4200000000000000000000000000000000000006', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'), ARBITRUM = at('eip155:42161', 'Arbitrum One', '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', '0xaf88d065e77c8cc2239327c5edb3a432268e5831');
  const holding = (...positions: readonly LiquidityPositionView[]) => { const s = session(); s.verified = { orcaPrice: null, solanaOwner: null, orcaPositions: null, remaining: [], liquidity: { wallets: [{ namespace: 'eip155', address: TEST_WALLET, status: 'COMPLETE' }], positions } }; return s; };
  const less = (s: CopilotSession, text: string, args: Record<string, unknown> = {}) => call(s, text, 'manage_liquidity_position', { operation: 'DECREASE', protocol: null, network: null, percent: '50', select: null, ...args }).reply;
  it.each(['tira um pouco da minha liquidez ETH/USDC', 'take some of my ETH/USDC liquidity out', 'quita un poco de mi liquidez ETH/USDC', 'remove 50 USDC of my liquidity', 'remove 25% of my liquidity'])('a percentage nobody wrote is asked: %s', text => {
    const s = holding(BASE), asked = less(s, text); expect(asked.command, asked.text).toBeUndefined(); expect(asked).toMatchObject({ kind: 'CLARIFICATION', code: 'COPILOT_POSITION_PORTION' }); expect(asked.options).toContain('25%');
    expect(local(s, '25%', { structured: true }).command).toMatchObject({ type: 'MANAGE_LIQUIDITY_POSITION', choice: { operation: 'DECREASE', partBps: 2500 } });
  });
  it.each(['tira metade da minha liquidez', 'take half of my liquidity out', 'quita la mitad de mi liquidez', 'remove 50% of my liquidity', 'quita el 50 por ciento de mi liquidez', 'tira cinquenta por cento da liquidez', 'liquidity: remove 50'])('one they wrote stands, in figures or in words: %s', text => {
    const reply = less(holding(BASE), text); expect(reply.command, reply.text).toMatchObject({ type: 'MANAGE_LIQUIDITY_POSITION', choice: { operation: 'DECREASE', partBps: 5000 } });
  });
  it.each<[string, string, number]>([['remove a third of my liquidity', '33.33', 3333], ['tira um terço da minha liquidez', '33', 3300], ['quita dos tercios de mi liquidez', '66.67', 6667], ['tira 1/4 da liquidez', '25', 2500], ['quita tres cuartos', '75', 7500], ['meia posição pra fora', '50', 5000]])('so does a part of it: %s', (text, percent, partBps) => {
    const reply = less(holding(BASE), text, { percent }); expect(reply.command, reply.text).toMatchObject({ choice: { operation: 'DECREASE', partBps } }); expect(less(holding(BASE), text, { percent: '40' }).command).toBeUndefined();
  });
  it('and none that is another one', () => { for (const [text, percent] of [['two thirds of my liquidity', '33'], ['three quarters of it', '25'], ['half a percent of my liquidity', '50'], ['meio por cento da liquidez', '50']] as const) expect(less(holding(BASE), text, { percent }).command, text).toBeUndefined(); });
  it('one of an earlier message stands while the request writes none', () => {
    const s = holding(BASE); said(s, 'I am thinking of taking 50% of my liquidity out', 'You can.'); expect(less(s, 'ok, do that').command).toMatchObject({ choice: { partBps: 5000 } });
    const other = holding(BASE); said(other, 'I am thinking of taking 50% of my liquidity out', 'You can.'); expect(less(other, 'ok, but only 30%').command).toBeUndefined(); const third = holding(BASE); said(third, 'I am thinking of taking 50% of my liquidity out', 'You can.'); expect(less(third, 'ok, but only a third').command).toBeUndefined();
  });
  it('a network their message names and the call contradicts is asked, and its button settles it', () => {
    for (const text of ['remove half of my Arbitrum position', 'tira metade da minha posição na Arbitrum', 'quita la mitad de mi posición en Arbitrum']) {
      const s = holding(BASE, ARBITRUM), asked = less(s, text, { network: 'BASE' }); expect(asked.command, asked.text).toBeUndefined(); expect(asked.options).toEqual(['Arbitrum One', 'Base']);
      expect(local(s, 'Arbitrum One', { structured: true }).command).toMatchObject({ choice: { partBps: 5000, position: { chain: 'eip155:42161' } } });
      const kept = holding(BASE, ARBITRUM); less(kept, text, { network: 'BASE' }); expect(local(kept, 'Base', { structured: true }).command).toMatchObject({ choice: { position: { chain: 'eip155:8453' } } });
    }
    expect(less(holding(BASE), 'remove half of my Base Sepolia position', { network: 'BASE' })).toMatchObject({ kind: 'UNSUPPORTED', options: [], text: expect.stringContaining('Base Sepolia') });
    expect(less(holding(BASE, ARBITRUM), 'remove half of my Arbitrum position', { network: 'ARBITRUM' }).command).toMatchObject({ choice: { position: { chain: 'eip155:42161' } } });
    expect(less(holding(BASE), 'remove half of my ethereum/usdc position', { network: 'BASE', select: { ordinal: null, assets: ['ETH', 'USDC'] } }).command).toBeDefined();
  });
});
describe('BUILD-FLOFI-UNIVERSAL-ONRAMP-001: a step beside a purchase with money, and money that is not the token\u2019s', () => {
  const bought = (more: Record<string, unknown> = {}) => ({ beside: JSON.stringify([{ kind: 'ACCOUNT', asked: { area: 'FUNDS', op: 'ADD', amount: '500', currency: 'BRL', ...more } }]).toLowerCase() });
  const supply = (amount: string | null, more: Record<string, unknown> = {}) => act.lending('SUPPLY', { network: 'BASE', asset: 'USDC', amount, ...more }) as Record<string, unknown>, swap = (fields: Record<string, unknown>) => act.swap({ network: 'BASE', outputAsset: 'ETH', ...fields }) as Record<string, unknown>;
  const bridge = (fields: Record<string, unknown>) => act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', ...fields }) as Record<string, unknown>, half = { kind: 'PERCENT', value: '50' };
  const beside = (text: string, actions: readonly Record<string, unknown>[], more: Partial<CopilotEnvironment> = bought(), s = session()) => ({ s, ...call(s, text, 'propose_workflow_steps', { actions }, more) });
  it('never takes the money of the purchase for the amount of the step, however it was written', () => {
    for (const text of ['deposita 500 reais e aplica na Aave na Base', 'deposita $500 reais e aplica na Aave na Base', 'deposita 500 em reais e aplica na Aave na Base', 'deposit 500 Brazilian reais and supply to Aave on Base', 'deposita BRL 500 e aplica na Aave na Base', 'deposita 500 reais e aplica os 500 na Aave na Base']) {
      const { s, reply } = beside(text, [supply('500')]); expect(reply.command, text).toBeUndefined(); expect(s.state.draft, text).toMatchObject({ expected: ['amount'], intent: { action: { asset: 'USDC' } } });
    }
    // A token by its address, one of the same money, and a purchase in dollars.
    for (const [text, step, more] of [['deposita 500 em reais e troca 0x532f27101965dd16442E59d40670FaF5eBB142E4 por ETH na Base', swap({ inputAsset: '0x532f27101965dd16442E59d40670FaF5eBB142E4', amount: '500' }), bought()],
      ['Compra 500 d\u00f3lares de USDC com cart\u00e3o e troca por ETH na Base', swap({ inputAsset: 'USDC', amount: '500' }), bought({ currency: 'USD' })]] as const) expect(beside(text, [step], more).reply.command, text).toBeUndefined();
    // Written with the token too, it is the amount.
    for (const text of ['deposita 500 reais e aplica 500 USDC na Aave na Base', 'deposita 500 reais e aplica $500 USDC na Aave na Base']) expect(beside(text, [supply('500')]).reply.command, text).toMatchObject({ input: { amount: '500' } });
  });
  it('holds in a request of several steps, in a list of payments, and after FloFi asked something else first', () => {
    const several = beside('deposita BRL 500, manda da Base para a Arbitrum e aplica na Aave', [bridge({ amount: '500' }), supply(null, { network: 'ARBITRUM' })]); expect(several.reply.command).toBeUndefined(); expect(several.reply.kind).toBe('CLARIFICATION');
    const s = session([], BOOK), list = beside('deposita 500 reais e manda os 500 para a Ana e 10 USDC para o Caio na Base', [ANA, CAIO].map((recipient, at) => act.transfer({ network: 'BASE', asset: 'USDC', amount: at ? '10' : '500', recipient })), bought(), s); expect(list.reply.command).toBeUndefined();
    const later = beside('deposita BRL 500 e manda para a Arbitrum', [bridge({ sourceNetwork: null, amount: '500' })]); expect(later.reply.command).toBeUndefined(); expect(local(later.s, 'Base').command).toBeUndefined(); expect(later.s.state.draft).toMatchObject({ expected: ['amount'] });
    expect(local(later.s, '20').command).toMatchObject({ input: { amount: '20' } });
  });
  it('asks how much where the step is to take all of what was bought: what the wallet holds is not that', () => {
    for (const share of [{ kind: 'ALL' }, half]) { const { s, reply } = beside('compra 500 reais de USDC e aplica tudo na Aave na Base', [supply(null, { share })]); expect(reply.command).toBeUndefined(); expect(s.state.draft).toMatchObject({ expected: ['amount'] }); expect(awaitingAmount(s.state)?.relative).toBeUndefined(); }
  });
  it('leaves a share that is of the wallet: no purchase, another token, a network where none arrives, or a purchase that comes after', () => {
    for (const [text, step, more] of [['aplica tudo de USDC na Aave na Base', supply(null, { share: { kind: 'ALL' } }), {}], ['compra 500 reais de USDC e troca metade do meu ETH por USDC na Base', swap({ inputAsset: 'ETH', outputAsset: 'USDC', amount: null, share: half }), bought()],
      ['compra 500 reais de USDC e manda metade do meu USDC da Arbitrum para a Base', bridge({ sourceNetwork: 'ARBITRUM', destinationNetwork: 'BASE', amount: null, share: half }), bought()], ['compra 500 reais de USDC na Solana e aplica metade do meu USDC da Base na Aave', supply(null, { share: half }), bought({ network: 'SOLANA' })],
      ['aplica metade do meu USDC na Aave na Base e depois compra 500 reais de USDC', supply(null, { share: half }), { beside: bought().beside.replace('[', '[{"plan":true},') }]] as const) expect(awaitingAmount(beside(text, [step], more).s.state)?.relative, text).toBeDefined();
  });
  it('reads a figure with the token\u2019s own money as the token, and right beside another money as no amount', () => {
    for (const text of ['supply $100 USDC to Aave on Base', 'put 100 real USDC into Aave on Base', 'supply 100 dollars of USDC to Aave on Base', 'supply USD 100 of USDC to Aave on Base']) expect(beside(text, [supply('100')], {}).reply.command, text).toMatchObject({ input: { amount: '100' } });
    for (const text of ['supply 100 reais of USDC to Aave on Base', 'supply R$ 100 of USDC to Aave on Base', 'supply \u20ac100 of USDC to Aave on Base', 'supply 100\u20ac of USDC to Aave on Base', 'aplica 100 R$ de USDC na Aave na Base', 'aplica BRL 100 de USDC na Aave na Base', 'aplica EUR100 de USDC na Aave na Base', 'aplica 100 real de USDC na Aave na Base', 'aplica $100 reais de USDC na Aave na Base'])
      for (const more of [{}, { sourceReads: true }]) expect(beside(text, [supply('100')], more as Partial<CopilotEnvironment>).reply.command, `${text} ${JSON.stringify(more)}`).toBeUndefined();
    const split = session([], BOOK); expect(beside('em partes iguais, divide R$ 500 entre Ana e Caio na Base', [0, 1].map(() => act.transfer({ network: 'BASE', asset: 'USDC', amount: '250', recipient: null })), {}, split).reply.command).toBeUndefined();
    expect(beside('em partes iguais, divide 500 USDC entre Ana e Caio na Base', [0, 1].map(() => act.transfer({ network: 'BASE', asset: 'USDC', amount: '250', recipient: null })), {}, session([], BOOK)).reply.command).toBeDefined();
  });
  it('never makes dollars of reais, also where FloFi could say how much of a token they are', () => {
    for (const text of ['troca $100 reais de ETH por USDC na Base', 'troca 100 reais de ETH por USDC na Base']) for (const typed of [{ amount: '100' }, { amount: null, share: { kind: 'USD', value: '100' } }]) {
      const { s, reply } = beside(text, [swap({ inputAsset: 'ETH', outputAsset: 'USDC', ...typed })], { sourceReads: true } as Partial<CopilotEnvironment>); expect(reply.command, text).toBeUndefined(); expect(JSON.stringify(s.state.draft?.extras ?? {}), text).not.toContain('"worth"'); }
  });
  it('leaves a share of a debt or of a deposit, which never was the wallet\u2019s', () => {
    for (const [type, said] of [['REPAY', 'quita toda a minha d\u00edvida de USDC'], ['WITHDRAW', 'retira todo o USDC']] as const) for (const [place, protocol, network] of [['na Aave na Base', 'AAVE_V3', 'BASE'], ['na Kamino', 'KAMINO_LEND', 'SOLANA'], ['na Jupiter Lend', 'JUPITER_LEND', 'SOLANA']] as const) {
      const text = `compra 500 reais de USDC e ${said} ${place}`, of = (more: Partial<CopilotEnvironment>) => { const { s, reply } = beside(text, [act.lending(type, { protocol, network, asset: 'USDC', share: { kind: 'ALL' } }) as Record<string, unknown>], more); return [reply.kind, reply.text, reply.lendingRead ?? null, s.state.draft?.extras?.typed?.steps ?? null]; };
      expect(of(bought()), text).toEqual(of({})); }
  });
  it('takes no part of the money paid that was worked out of it, and no dollars where dollars were paid', () => {
    expect(beside('compra 500 reais de USDC e aplica metade na Aave na Base', [supply('250')]).reply.command).toBeUndefined();
    const dollars = beside('Compra 500 d\u00f3lares de USDC com cart\u00e3o e aplica na Aave na Base', [supply(null, { share: { kind: 'USD', value: '500' } })], { ...bought({ currency: 'USD' }), sourceReads: true }); expect(dollars.reply.command).toBeUndefined(); expect(JSON.stringify(dollars.s.state.draft?.extras ?? {})).not.toContain('"worth"');
    expect(beside('compra 500 reais de USDC e aplica 500 d\u00f3lares de USDC na Aave na Base', [supply('500')]).reply.command).toMatchObject({ input: { amount: '500' } });
    // One "100 USDC" is the loan's or the deposit's, and never both.
    expect(beside('compra 100 reais de USDC, aplica na Aave e pega 100 USDC emprestado na Base', [supply('100'), act.lending('BORROW', { network: 'BASE', asset: 'USDC', amount: '100' }) as Record<string, unknown>], bought({ amount: '100' })).reply.command).toBeUndefined();
  });
  it('asks how much where a change would take it from the purchase, and makes the one that says it with the token', () => {
    const planned = () => session(['supply 100 USDC to Aave on Base']), edit = (text: string, changes: Record<string, unknown>, more: Record<string, unknown> = {}) => call(planned(), text, 'change_workflow_step', { mode: 'EDIT', target: { step: 'SUPPLY', ordinal: null }, changes, ...more }, bought()).reply;
    for (const [text, changes] of [['deposita 500 reais e muda o dep\u00f3sito na Aave para 500', { amount: '500' }], ['compra 500 reais de USDC e muda o dep\u00f3sito na Aave para tudo', { share: { kind: 'ALL' } }], ['deposita 500 reais e aumenta o dep\u00f3sito na Aave em 500', { amountChange: { op: 'INCREASE', value: '500', unit: 'TOKEN' } }]] as const) {
      const reply = edit(text, changes); expect(reply.command, text).toBeUndefined(); expect(reply.kind, text).toBe('CLARIFICATION'); }
    expect(edit('compra 500 reais de USDC e muda o dep\u00f3sito na Aave para 500 USDC', { amount: '500' }).command).toMatchObject({ input: { amount: '500' } });
  });
  it('reads the deposits of a pool the same way, in a step, in a goal and the turn after', () => {
    const pool = (usdc: string) => act.catalogLiquidity({ network: 'BASE', deposits: [{ asset: 'USDC', maxAmount: usdc }, { asset: 'ETH', maxAmount: '0.1' }], rangeUnit: 'FULL', feeTier: '0.05' }) as Record<string, unknown>;
    for (const [text, more] of [['coloca R$ 500 de USDC e 0.1 ETH na pool da Base, faixa completa', {}], ['deposita 500 reais e coloca na pool ETH/USDC da Base com 0.1 ETH, faixa completa', bought()], ['deposita BRL 500 e coloca na pool ETH/USDC da Base com 0.1 ETH, faixa completa', bought()]] as const) expect(beside(text, [pool('500')], more).reply.command, text).toBeUndefined();
    const s = session(); beside('deposita 500 reais e coloca na pool ETH/USDC da Base com 0.1 ETH', [pool('500')], bought(), s); expect(beside('isso, faixa completa', [pool('500')], {}, s).reply.command).toBeUndefined();
    expect(beside('coloca 500 USDC e 0.1 ETH na pool da Base, faixa completa', [pool('500')], {}).reply.command).toBeDefined();
    const g = session(), goal = call(g, 'deposita 500 reais e coloca na pool ETH/USDC da Base com 0.1 ETH, faixa completa', 'plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: '500' }, target: { network: 'BASE', asset: null, use: 'LIQUIDITY' }, liquidity: pool('500') } }, bought());
    expect(goal.reply.command).toBeUndefined(); expect(JSON.stringify(g.state.draft!.intent)).not.toContain('500');
  });
  it('keeps every amount that stood before, where nothing is bought', () => {
    const pool = (deposits: readonly (readonly [string, string])[], more = {}) => act.catalogLiquidity({ network: 'BASE', deposits: deposits.map(([asset, maxAmount]) => ({ asset, maxAmount })), rangeUnit: 'FULL', feeTier: '0.05', ...more }) as Record<string, unknown>;
    expect(beside('troca pra usd 0.1 eth na base', [swap({ inputAsset: 'ETH', outputAsset: 'USDC', amount: '0.1' })], {}).reply.command).toMatchObject({ input: { amount: '0.1' } });
    for (const [text, action] of [['coloca na pool ETH/USD 0.1 ETH e 300 USDC na Base, faixa completa', pool([['ETH', '0.1'], ['USDC', '300']])], ['coloca mil d\u00f3lares de USDC e meio ETH na pool da Base, faixa completa', pool([['USDC', '1000'], ['ETH', '0.5']], { amountSaid: 'mil d\u00f3lares' })],
      ['put $100 USDC and 0.1 ETH in the pool on Base, full range', pool([['USDC', '100'], ['ETH', '0.1']])]] as const) expect(beside(text, [action], {}).reply.command, text).toBeDefined();
  });
  it('asks wherever the message writes the figure for the purchase alone, or the model worked it out of it', () => {
    for (const [text, amount, more] of [['deposita 10 mil reais e aplica metade na Aave na Base', '5000', { amount: '10000' }], ['deposita mil reais e aplica metade na Aave na Base', '500', { amount: '1000' }], ['compra 500 reais de USDC e aplica 40% na Aave na Base', '200', {}], ['compra 500 reais de USDC e aplica 50 na Aave na Base', '50', {}],
      ['buy $500 of USDC with a card and supply it to Aave on Base', '500', { currency: undefined, method: 'CARD', asset: 'USDC' }], ['deposita $500 via pix e aplica na Aave na Base', '500', { method: 'PIX' }], ['compra R$ 500 USDC no pix e aplica na Aave na Base', '500', { method: 'PIX', asset: 'USDC' }]] as const)
      expect(beside(text, [supply(amount)], bought(more)).reply.command, text).toBeUndefined();
    for (const [text, amount] of [['compra 500 reais de USDC e aplica 50 USDC na Aave na Base', '50'], ['compra 500 reais de USDC e aplica 50 d\u00f3lares de USDC na Aave na Base', '50']] as const) expect(beside(text, [supply(amount)]).reply.command, text).toMatchObject({ input: { amount } });
  });
  it('asks again where the open request would be completed from the purchase', () => {
    for (const [text, changes] of [['compra 500 reais de USDC e usa tudo', { share: { kind: 'ALL' } }], ['deposita 500 reais e usa os 500', { amount: '500' }]] as const) {
      const s = session(); beside('aplica USDC na Aave na Base', [supply(null)], {}, s); const done = call(s, text, 'change_workflow_step', { mode: 'EDIT', target: { step: null, ordinal: null }, changes }, bought());
      expect(done.reply.command, text).toBeUndefined(); expect(s.state.draft, text).toMatchObject({ expected: ['amount'] }); expect(awaitingAmount(s.state)?.relative, text).toBeUndefined(); }
    const s = session(); beside('aplica USDC na Aave na Base', [supply(null)], {}, s); expect(call(s, 'compra 500 reais de USDC e usa 20 USDC', 'change_workflow_step', { mode: 'EDIT', target: { step: null, ordinal: null }, changes: { amount: '20' } }, bought()).reply.command).toMatchObject({ input: { amount: '20' } });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-WORKFLOW-VISUAL-PRESENTATION-001: the shared workflow visual model and layout, from FloFi's canonical composition.
 *
 * The projection is deterministic, reads the canonical IR without changing it (same workflow, same hash), covers every action family
 * FloFi composes (swap, bridge, lending, liquidity, transfer, compositions and step lists, EVM and Solana), states only what the IR holds
 * (no minimum received, fee or quote is ever invented), carries no secret, link or full address, and lays out identically in English
 * and Portuguese with glyphs the rasterizer's bundled font covers.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freeze, type Workflow } from '../domain/initial-workflow';
import { createAuthoredTransfer } from '../domain/robinhood-transfer-authoring';
import { dappReviewContext, semanticWorkflowHash, workflowSequenceHash } from '../engine/strategy-engine';
import { STRATEGY_EXAMPLES } from '../engine/strategy-examples';
import { composeWorkflowOrRefuse } from './strategy.ts';
import { visualModelStrings, workflowVisualModel, workflowVisualModelOfIr, type VisualStep, type WorkflowVisualModel } from './workflow-visual.ts';
import { glyphSafe, percentOfBps, VISUAL_BASE_WIDTH, VISUAL_GLYPHS, workflowVisualLayout, workflowVisualText, type VisualNode } from './workflow-visual-layout.ts';

const OWNER = '0x1111111111111111111111111111111111111111', RECIPIENT = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
const example = (id: string) => STRATEGY_EXAMPLES.find(e => e.id === id)!.strategy;
const visualOf = (strategy: unknown) => workflowVisualModel(composeWorkflowOrRefuse(strategy, undefined));
const only = (model: WorkflowVisualModel): VisualStep => { expect(model.steps).toHaveLength(1); return model.steps[0]!; };
const BRIDGE = { action: 'bridge', sourceNetwork: 'base-sepolia', destinationNetwork: 'arbitrum-sepolia', asset: 'USDC', amount: '5' };
const SOLANA_SWAP = { action: 'swap', network: 'solana-devnet', inputAsset: 'devUSDC', outputAsset: 'SOL', amount: '1', slippageBps: 50 };
/** The model's own field set: anything else (a minimum received, a fee, a link…) would be an invented or leaked value. */
const STEP_KEYS = ['account', 'action', 'amountKind', 'amounts', 'chain', 'id', 'index', 'network', 'provider', 'range', 'slippageBps', 'testFunds', 'toAsset', 'toNetwork'];
const MODEL_KEYS = ['chains', 'connections', 'fundsClass', 'networks', 'steps', 'version', 'warnings', 'workflowHash'];
const textsOf = (node: VisualNode): string[] => typeof node.props.children === 'string' ? [node.props.children] : (node.props.children ?? []).flatMap(textsOf);

describe('BUILD-WORKFLOW-VISUAL-PRESENTATION-001 visual model: a deterministic projection of the canonical workflow', () => {
  it('is deterministic: the same strategy gives the same model, layout and text, every time', () => {
    for (const { id, strategy } of STRATEGY_EXAMPLES) {
      const [a, b] = [visualOf(strategy), visualOf(structuredClone(strategy))];
      expect(JSON.stringify(a), id).toBe(JSON.stringify(b));
      for (const language of ['EN', 'PT'] as const) {
        expect(JSON.stringify(workflowVisualLayout(a, language)), id).toBe(JSON.stringify(workflowVisualLayout(b, language)));
        expect(workflowVisualText(a, language), id).toEqual(workflowVisualText(b, language));
      }
    }
  });

  it('never alters the canonical workflow or its hash, and refers to exactly that hash', () => {
    for (const { id, strategy } of [...STRATEGY_EXAMPLES, { id: 'step-list', strategy: { version: 2, steps: [BRIDGE, SOLANA_SWAP] } }]) {
      const composition = composeWorkflowOrRefuse(strategy, undefined), before = JSON.stringify(composition.steps.map(c => c.workflow));
      const model = workflowVisualModel(composition);
      workflowVisualLayout(model, 'PT', 1.6875);
      expect(JSON.stringify(composition.steps.map(c => c.workflow)), id).toBe(before);
      expect(model.workflowHash, id).toBe(composition.workflowHash);
      expect(composeWorkflowOrRefuse(strategy, model.workflowHash).workflowHash, id).toBe(composition.workflowHash);
      if (composition.steps.length === 1) expect(model.workflowHash, id).toBe(semanticWorkflowHash(composition.steps[0]!.workflow));
      // Read-only all the way down: presentation cannot be edited into something else.
      expect(Object.isFrozen(model) && Object.isFrozen(model.steps) && model.steps.every(s => Object.isFrozen(s) && Object.isFrozen(s.amounts)), id).toBe(true);
    }
  });

  it('shows a swap with its exact input, the output asset only, the provider, network and slippage (EVM and Solana)', () => {
    expect(only(visualOf(example('swap-base-sepolia')))).toMatchObject({ action: 'SWAP', provider: 'Uniswap v3', chain: 'EVM', network: 'Base Sepolia', toNetwork: null,
      amounts: [{ amount: '1', asset: 'USDC' }], amountKind: 'EXACT', toAsset: 'WETH', slippageBps: 50, testFunds: true });
    const solana = visualOf(example('swap-solana'));
    expect(only(solana)).toMatchObject({ action: 'SWAP', provider: 'Jupiter', chain: 'SOLANA', network: 'Solana', amounts: [{ amount: '1', asset: 'USDC' }], toAsset: 'SOL',
      testFunds: false });
    expect([solana.fundsClass, solana.warnings]).toEqual(['REAL_FUNDS', ['REAL_FUNDS']]);
    expect(only(visualOf(example('swap-solana-devnet')))).toMatchObject({ provider: 'Orca Whirlpools', chain: 'SOLANA', network: 'Solana Devnet', toAsset: 'SOL' });
  });

  it('shows a bridge with both networks, the routing the IR names and the recipient (shortened) or the signing wallet', () => {
    expect(only(visualOf(BRIDGE))).toMatchObject({ action: 'BRIDGE', provider: 'LI.FI / Across', network: 'Base Sepolia', toNetwork: 'Arbitrum Sepolia',
      amounts: [{ amount: '5', asset: 'USDC' }], slippageBps: 100, account: { role: 'CONNECTED_WALLET' } });
    expect(only(visualOf({ ...BRIDGE, routing: 'across', recipient: RECIPIENT }))).toMatchObject({ provider: 'Across', account: { role: 'RECIPIENT', address: '0xabcd…ef01' } });
    expect(only(visualOf({ ...BRIDGE, routing: 'lifi' })).provider).toBe('LI.FI');
    const mainnet = visualOf(example('bridge-base-arbitrum-one'));
    expect([mainnet.networks, mainnet.fundsClass, only(mainnet).toNetwork]).toEqual([['Base', 'Arbitrum One'], 'REAL_FUNDS', 'Arbitrum One']);
  });

  it('shows lending actions and the lending composition as its own three linked steps, with the debt that remains', () => {
    for (const action of ['supply', 'borrow', 'repay'] as const)
      expect(only(visualOf({ action, network: 'ethereum-sepolia', asset: 'WBTC', amount: '0.001', beneficiary: OWNER }))).toMatchObject({ action: action.toUpperCase(),
        provider: 'Aave V3', network: 'Ethereum Sepolia', amounts: [{ amount: '0.001', asset: 'WBTC' }], account: { role: 'BENEFICIARY', address: '0x1111…1111' } });
    expect(only(visualOf(example('withdraw-base-sepolia')))).toMatchObject({ action: 'WITHDRAW', account: { role: 'CONNECTED_WALLET' }, slippageBps: null });
    const lending = visualOf({ action: 'lending_composition', network: 'base-sepolia', asset: 'USDC', supplyAmount: '10', borrowAmount: '2', outputAsset: 'WETH', owner: OWNER });
    expect(lending.steps.map(s => [s.action, s.provider, s.amounts.map(a => `${a.amount} ${a.asset}`).join(), s.toAsset])).toEqual([['SUPPLY', 'Aave V3', '10 USDC', null],
      ['BORROW', 'Aave V3', '2 USDC', null], ['SWAP', 'Uniswap v3', '2 USDC', 'WETH']]);
    // The IR's own dependency edges, not an assumed order.
    expect(lending.connections).toEqual([{ from: 's1', to: 's2' }, { from: 's2', to: 's3' }]);
    expect(lending.warnings).toEqual(['DEBT_REMAINS']);
    // A step list of exactly supply → borrow → swap is FloFi's lending composition: the same picture and hash.
    const steps = visualOf({ version: 2, steps: [{ action: 'supply', network: 'base-sepolia', asset: 'USDC', amount: '10', beneficiary: OWNER },
      { action: 'borrow', network: 'base-sepolia', asset: 'USDC', amount: '2', beneficiary: OWNER }, { action: 'swap', network: 'base-sepolia', inputAsset: 'USDC', outputAsset: 'WETH', amount: '2' }] });
    expect(steps).toEqual(lending);
  });

  it('shows liquidity as maximum deposits (limits, not spends) with its price range and slippage, on Uniswap and Orca', () => {
    expect(only(visualOf(example('add-liquidity-base-sepolia')))).toMatchObject({ action: 'ADD_LIQUIDITY', provider: 'Uniswap v3', amountKind: 'MAXIMUM',
      amounts: [{ amount: '10', asset: 'USDC' }, { amount: '0.005', asset: 'WETH' }], range: { unit: 'USDC/WETH' }, slippageBps: 100 });
    expect(only(visualOf(example('add-liquidity-solana-devnet')))).toMatchObject({ action: 'ADD_LIQUIDITY', provider: 'Orca Whirlpools', chain: 'SOLANA',
      amounts: [{ amount: '0.01', asset: 'SOL' }, { amount: '0.3', asset: 'devUSDC' }], range: { unit: 'devUSDC/SOL' } });
    expect(workflowVisualText(visualOf(example('add-liquidity-base-sepolia')), 'EN').lines[0]).toMatch(/^1\. Add liquidity \(Uniswap v3\) · Up to 10 USDC \+ 0\.005 WETH · /);
  });

  it('shows Bitcoin as a standalone real-funds transfer with a specified recipient', () => {
    const model = visualOf(example('transfer-bitcoin'));
    expect(model.chains).toEqual(['BITCOIN']);
    expect(only(model)).toMatchObject({ action: 'TRANSFER', chain: 'BITCOIN', network: 'Bitcoin', testFunds: false,
      amounts: [{ amount: '0.001', asset: 'BTC' }], account: { role: 'RECIPIENT', address: 'bc1quc…ljfq' } });
  });

  it('shows a native transfer read from the canonical IR (a FloFi-authored workflow), bound to its semanticWorkflowHash', () => {
    const workflow: Workflow = freeze({ schemaVersion: '1.0.0', workflowId: 'workflow-local', revision: 1, resourceEdges: [],
      nodes: [createAuthoredTransfer('node-transfer', { network: 'Ethereum Sepolia', asset: 'ETH', amount: '0.000001', recipient: 'CONNECTED_OWNER' })] });
    const model = workflowVisualModelOfIr(workflow, dappReviewContext());
    expect(only(model)).toMatchObject({ action: 'TRANSFER', provider: null, network: 'Ethereum Sepolia', amounts: [{ amount: '0.000001', asset: 'ETH' }],
      account: { role: 'CONNECTED_WALLET' } });
    expect(model.workflowHash).toBe(semanticWorkflowHash(workflow));
    expect(workflowVisualText(model, 'PT').title).toBe('Transferir');
  });

  it('shows a multi-step EVM + Solana step list in order, linked by its sequence, bound to the sequence hash', () => {
    const composition = composeWorkflowOrRefuse({ version: 2, steps: [BRIDGE, SOLANA_SWAP] }, undefined), model = workflowVisualModel(composition);
    expect(model.steps.map(s => [s.index, s.action, s.chain, s.network])).toEqual([[1, 'BRIDGE', 'EVM', 'Base Sepolia'], [2, 'SWAP', 'SOLANA', 'Solana Devnet']]);
    expect([model.chains, model.networks]).toEqual([['EVM', 'SOLANA'], ['Base Sepolia', 'Arbitrum Sepolia', 'Solana Devnet']]);
    expect(model.connections).toEqual([{ from: 's1', to: 's2' }]);
    // BUILD-CHAT-E2E-001: every step has an owner-execution flow, so the sequence runs step by step (no longer "not executable").
    expect(model.warnings).toEqual(['SEQUENCE_STEP_BY_STEP']);
    expect(model.workflowHash).toBe(workflowSequenceHash(composition.steps.map(c => c.workflowHash)));
    expect(workflowVisualText(model, 'EN').title).toBe('Bridge → Swap');
    // A long list stays readable: compact cards, every step present.
    const long = visualOf({ version: 2, steps: Array.from({ length: 8 }, (_, i) => ({ action: 'supply', network: 'base-sepolia', asset: 'USDC', amount: String(i + 1),
      beneficiary: OWNER })) });
    expect(long.steps.map(s => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(long.connections).toHaveLength(7);
    expect(workflowVisualText(long, 'EN').title).toBe('8-step workflow');
    expect(textsOf(workflowVisualLayout(long, 'EN').tree).filter(t => /^[1-8]$/.test(t))).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
  });

  it('omits what the canonical IR does not state — never a minimum received, fee or quote, never a guessed value', () => {
    for (const { id, strategy } of STRATEGY_EXAMPLES) {
      const model = visualOf(strategy);
      expect(Object.keys(model).sort(), id).toEqual(MODEL_KEYS);
      // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (review MCP-2): a Batch Payment step additionally lists its payments and that it is all or nothing
      // (every other step keeps its keys).
      for (const s of model.steps) expect(Object.keys(s).sort(), id).toEqual(s.action === 'BATCH_PAYMENT' ? [...STEP_KEYS, 'allOrNothing', 'payments'].sort() : STEP_KEYS);
      for (const language of ['EN', 'PT'] as const) {
        const all = [...textsOf(workflowVisualLayout(model, language).tree), workflowVisualText(model, language).alt].join('\n');
        expect(all, id).not.toMatch(/minimum|mínimo|received|recebid|\bfee\b|taxa|estimated|estimad|≈|quote|cota/i);
      }
    }
    // A step without slippage or account shows neither; a bridge without recipient names the signing wallet, never an address.
    const supply = only(visualOf(example('supply-base-sepolia'))), withdraw = only(visualOf(example('withdraw-base-sepolia')));
    expect([supply.slippageBps, supply.range, supply.toAsset, withdraw.slippageBps]).toEqual([null, null, null, null]);
    expect(workflowVisualText(visualOf(example('withdraw-base-sepolia')), 'EN').lines[0]).toBe('1. Withdraw (Aave V3) · 1 USDC · Base Sepolia · To your connected wallet');
    const bridge = visualOf(BRIDGE);
    expect(JSON.stringify(bridge).replace(bridge.workflowHash, '')).not.toMatch(/0x[0-9a-f]{40}/i);
  });

  it('carries no secret, link, session, capability or full address — only what the channel text already says', () => {
    const models = [visualOf({ ...BRIDGE, recipient: RECIPIENT }), visualOf({ action: 'lending_composition', network: 'base-sepolia', asset: 'USDC', supplyAmount: '10',
      borrowAmount: '2', outputAsset: 'WETH', owner: OWNER }), ...STRATEGY_EXAMPLES.map(e => visualOf(e.strategy))];
    for (const model of models) {
      const json = JSON.stringify(model).replace(model.workflowHash, '');
      expect(json).not.toMatch(/0x[0-9a-fA-F]{40}|flofi_|https?:|approve|secret|token|bearer|session|calldata|signature|privateKey|apr_/i);
      for (const text of visualModelStrings(model)) expect(text).not.toMatch(/0x[0-9a-fA-F]{20,}/);
    }
  });
});

describe('BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (review MCP-2): a Batch Payment is ONE card, all or nothing, never N transfers run step by step', () => {
  const payees = (n: number) => Array.from({ length: n }, (_, i) => ({ recipient: '0x' + (i + 1).toString(16).padStart(2, '0').repeat(20), amount: `${i + 1}.5` }));
  const SWAP = { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '2', slippageBps: 50 };
  const batchOf = (n: number, network = 'base') => ({ action: 'batch_payment', network, asset: 'USDC', recipients: payees(n) });
  it('a lone Batch Payment: one card, and the whole workflow is all or nothing (the warning, said once), never step by step, in EN and PT', () => {
    const composition = composeWorkflowOrRefuse(batchOf(3), undefined);
    expect(composition.steps).toHaveLength(3);
    const model = workflowVisualModel(composition);
    expect(only(model)).toMatchObject({ action: 'BATCH_PAYMENT', allOrNothing: true, account: { role: 'RECIPIENTS', count: 3 } });
    expect(model.warnings).toEqual(['REAL_FUNDS', 'BATCH_PAYMENT_ALL_OR_NOTHING']);
    const en = workflowVisualText(model, 'EN'), pt = workflowVisualText(model, 'PT');
    // The card does not repeat what the workflow warning already says.
    expect(en.lines[0]).toBe('1. Batch Payment · Total 7.5 USDC · Base · 3 recipients · 1.5 USDC → 0x0101…0101 · 2.5 USDC → 0x0202…0202 · 3.5 USDC → 0x0303…0303');
    expect(en.alt).toContain('All or nothing: every payment in one wallet authorization.');
    expect(pt.alt).toContain('Tudo ou nada: todos os pagamentos em uma só autorização.');
    expect(`${en.alt}\n${pt.alt}`).not.toMatch(/step by step|etapa por etapa|one wallet authorization ·|uma só autorização da carteira/i);
  });
  // Review M3: this case first expected the workflow-wide all-or-nothing warning, which overclaimed: the swap is not part of the batch's atomic
  // authorization. A workflow with other steps runs step by step; only its Batch Payment card is all or nothing.
  it('a swap then a Batch Payment: two cards in order, the batch with its total, recipient count, all-or-nothing mark and every payment; the workflow runs step by step', () => {
    const composition = composeWorkflowOrRefuse({ version: 2, steps: [SWAP, batchOf(3)] }, undefined);
    expect(composition.steps).toHaveLength(4);
    const model = workflowVisualModel(composition);
    expect(model.steps.map(s => [s.index, s.action])).toEqual([[1, 'SWAP'], [2, 'BATCH_PAYMENT']]);
    expect(model.steps[1]).toMatchObject({ amounts: [{ amount: '7.5', asset: 'USDC' }], account: { role: 'RECIPIENTS', count: 3 }, allOrNothing: true,
      payments: [{ recipient: '0x0101…0101', amount: '1.5' }, { recipient: '0x0202…0202', amount: '2.5' }, { recipient: '0x0303…0303', amount: '3.5' }] });
    expect(model.steps[0]).not.toHaveProperty('allOrNothing');
    expect(model.connections).toEqual([{ from: 's1', to: 's2' }]);
    expect(model.warnings).toEqual(['REAL_FUNDS', 'SEQUENCE_STEP_BY_STEP']);
    expect(model.workflowHash).toBe(composition.workflowHash);
    expect(visualModelStrings(model)).toEqual(expect.arrayContaining(['0x0101…0101', '1.5', '0x0303…0303', '3.5']));
    const en = workflowVisualText(model, 'EN'), pt = workflowVisualText(model, 'PT');
    expect(en.title).toBe('Swap → Batch Payment');
    expect(en.lines[1]).toBe('2. Batch Payment · Total 7.5 USDC · Base · 3 recipients · All or nothing: one wallet authorization · 1.5 USDC → 0x0101…0101 · ' +
      '2.5 USDC → 0x0202…0202 · 3.5 USDC → 0x0303…0303');
    expect(pt.title).toBe('Trocar → Pagamento em lote');
    expect(pt.lines[1]).toMatch(/^2\. Pagamento em lote · Total 7\.5 USDC · Base · 3 destinatários · Tudo ou nada: uma só autorização da carteira · 1\.5 USDC → 0x0101…0101/);
    expect(en.lines[0]).not.toMatch(/All or nothing/);
    expect(en.alt).toContain('Runs step by step: each step after the previous one settles.');
    expect(pt.alt).toContain('Roda etapa por etapa: cada uma após a anterior se concluir.');
    expect(`${en.alt}\n${pt.alt}`).not.toMatch(/every payment in one wallet authorization\.|todos os pagamentos em uma só autorização\./);
    for (const language of ['EN', 'PT'] as const)
      expect(textsOf(workflowVisualLayout(model, language).tree)).toContain(language === 'EN' ? 'All or nothing: one wallet authorization' : 'Tudo ou nada: uma só autorização da carteira');
    for (const text of [en.alt, pt.alt]) expect(text.replace(VISUAL_GLYPHS, '')).toBe(text);
  });
  it('a compact picture (more than four cards) keeps the Batch Payment card\'s total, recipient count and all-or-nothing mark; the text lists every payment', () => {
    // Five operations, six legs: four swaps on Arbitrum One, then a two-recipient batch on Base.
    const swap = { ...SWAP, network: 'arbitrum-one' };
    const model = visualOf({ version: 2, steps: [swap, swap, swap, swap, batchOf(2)] });
    expect(model.steps.map(s => s.action)).toEqual(['SWAP', 'SWAP', 'SWAP', 'SWAP', 'BATCH_PAYMENT']);
    expect(model.warnings).toEqual(['REAL_FUNDS', 'SEQUENCE_STEP_BY_STEP']);
    for (const language of ['EN', 'PT'] as const) {
      const texts = textsOf(workflowVisualLayout(model, language).tree), text = workflowVisualText(model, language);
      expect(texts, language).toContain('Total 4 USDC · Base');
      expect(texts, language).toContain(language === 'EN' ? '2 recipients' : '2 destinatários');
      expect(texts, language).toContain(language === 'EN' ? 'All or nothing: one wallet authorization' : 'Tudo ou nada: uma só autorização da carteira');
      // Compact cards draw no payment (nor any other step's facts); the text alternative carries every one.
      expect(texts.some(t => t.includes('→ 0x0101')), language).toBe(false);
      expect(texts.some(t => /^(Max slippage|Diferença máx\.)/.test(t)), language).toBe(false);
      for (const payment of ['1.5 USDC → 0x0101…0101', '2.5 USDC → 0x0202…0202']) expect(text.alt, `${language} ${payment}`).toContain(payment);
    }
    // The compact card is taller only by its own two facts.
    const layout = workflowVisualLayout(model, 'EN'), single = workflowVisualLayout(visualOf({ version: 2, steps: [swap, swap, swap, swap, swap] }), 'EN');
    expect(layout.height - single.height).toBe(40);
  });
  it('a full-size picture never leaves a payment out: all eight payments of a full batch are drawn', () => {
    const model = visualOf({ action: 'batch_payment', network: 'base', asset: 'USDC', recipients: payees(8) });
    for (const language of ['EN', 'PT'] as const) {
      const texts = textsOf(workflowVisualLayout(model, language).tree);
      // Each payment is one row: its recipient, then its amount.
      for (let i = 1; i <= 8; i++) { const row = texts.findIndex(t => t.startsWith(`0x${i.toString(16).padStart(2, '0').repeat(2)}`));
        expect(texts[row + 1], `${language} ${i}`).toBe(`${i}${language === 'EN' ? '.' : ','}5 USDC`); }
      expect(texts[texts.indexOf(language === 'EN' ? 'Recipients' : 'Destinatários') + 1]).toBe('8');
    }
    expect(only(model).payments).toHaveLength(8);
  });
});

describe('BUILD-WORKFLOW-VISUAL-PRESENTATION-001 visual layout and text (EN/PT)', () => {
  it('speaks the product\'s own vocabulary in English and Portuguese', () => {
    const lending = visualOf(example('lending-composition-base-sepolia')), bridge = visualOf({ ...BRIDGE, recipient: RECIPIENT });
    expect(workflowVisualText(lending, 'EN').title).toBe('Supply → Borrow → Swap');
    expect(workflowVisualText(lending, 'PT').title).toBe('Depositar → Pedir emprestado → Trocar');
    expect(workflowVisualText(bridge, 'PT').lines[0]).toBe('1. Transferir entre redes (LI.FI / Across) · 5 USDC · Base Sepolia → Arbitrum Sepolia · Diferença máx. 1% · ' +
      'Destinatário 0xabcd…ef01');
    expect(workflowVisualText(bridge, 'EN').summary).toBe('Bridge · Test funds · 1 step · Base Sepolia · Arbitrum Sepolia');
    expect(workflowVisualText(lending, 'PT').alt).toMatch(/^Fluxo FloFi: .*Fundos de teste · 3 etapas\..*A dívida continua após a troca\..*Revise e assine no FloFi · nada está autorizado ainda\./);
    const pt = textsOf(workflowVisualLayout(lending, 'PT').tree), en = textsOf(workflowVisualLayout(lending, 'EN').tree);
    expect(pt).toEqual(expect.arrayContaining(['FLOFI · FLUXO', 'Fundos de teste', 'A dívida continua após a troca']));
    expect(en).toEqual(expect.arrayContaining(['FLOFI · WORKFLOW', 'Test funds', 'Debt remains after the swap']));
    // One action is a short table: its amount as the title, and real money said once. The full sentence stays in the text alternative.
    const swap = visualOf({ action: 'swap', network: 'arbitrum-one', inputAsset: 'USDC', outputAsset: 'WETH', amount: '0.1', slippageBps: 50 });
    expect(textsOf(workflowVisualLayout(swap, 'PT').tree)).toEqual(['FLOFI · TROCA', '0,1 USDC → WETH', 'Rede', 'Arbitrum One', 'App', 'Uniswap v3', 'Diferença máx.', '0,5%',
      'Recebe em', 'Sua carteira', 'Dinheiro real']);
    expect(textsOf(workflowVisualLayout(swap, 'EN').tree)).toEqual(expect.arrayContaining(['FLOFI · SWAP', '0.1 USDC → WETH', 'Network', 'Max slippage', '0.5%', 'Real money']));
    expect(workflowVisualText(swap, 'PT').alt).toMatch(/0\.1 USDC → WETH.*Fundos reais: este fluxo usa uma mainnet\./);
    // A deposit or a repayment is paid by the wallet: the table never says the wallet receives it. A withdrawal is received.
    for (const [action, row] of [['SUPPLY', 'Carteira'], ['REPAY', 'Carteira'], ['WITHDRAW', 'Recebe em']] as const) {
      const lend: WorkflowVisualModel = { ...swap, steps: [{ ...swap.steps[0]!, action, toAsset: null, slippageBps: null }] };
      expect(textsOf(workflowVisualLayout(lend, 'PT').tree).slice(-3), action).toEqual([row, 'Sua carteira', 'Dinheiro real']);
    }
    expect([percentOfBps(50), percentOfBps(5), percentOfBps(100), percentOfBps(125), percentOfBps(0)]).toEqual(['0.5', '0.05', '1', '1.25', '0']);
  });

  it('has a fixed size known before rendering, scaled uniformly; the short reference to the canonical hash is in the text alternative only', () => {
    for (const { id, strategy } of STRATEGY_EXAMPLES) {
      const model = visualOf(strategy), base = workflowVisualLayout(model, 'EN'), png = workflowVisualLayout(model, 'EN', 1080 / VISUAL_BASE_WIDTH);
      expect([base.width, png.width], id).toEqual([480, 1080]);
      expect(Math.abs(png.height - base.height * 1080 / 480), id).toBeLessThanOrEqual(1);
      expect([base.tree.props.style.width, base.tree.props.style.height], id).toEqual([`${base.width}px`, `${base.height}px`]);
      expect(base.alt, id).toContain(`Workflow ${model.workflowHash.slice(0, 6)}…${model.workflowHash.slice(-4)}`);
      expect(textsOf(base.tree).join(), id).not.toContain(`${model.workflowHash.slice(0, 6)}…`);
      expect(JSON.stringify(base.tree), id).not.toContain(model.workflowHash);
    }
  });

  it('keeps long amounts readable (smaller first, then an ellipsis) while the alt text keeps every digit', () => {
    const amount = '123456789012345678901234567890.123456789012345678';
    const nodes = (node: VisualNode): VisualNode[] => [node, ...Array.isArray(node.props.children) ? node.props.children.flatMap(nodes) : []];
    const swap = visualOf(example('swap-base-sepolia')), liquidity = visualOf(example('add-liquidity-base-sepolia'));
    // A long exact amount is set smaller and stays whole.
    const precise = '1234567.123456789012345678', long: WorkflowVisualModel = { ...swap, steps: [{ ...swap.steps[0]!, amounts: [{ amount: precise, asset: 'USDC' }] }] };
    const line = nodes(workflowVisualLayout(long, 'EN').tree).find(n => n.props.children === `${precise} USDC → WETH`)!;
    expect(line.props.style.fontSize).toBe('15px');
    // The contract's extreme (30 integer digits, 18 decimals) cannot fit a phone-width line: it ends in an ellipsis, while the text
    // alternative (and the channel caption) keep every digit.
    const extreme: WorkflowVisualModel = { ...swap, steps: [{ ...swap.steps[0]!, amounts: [{ amount, asset: 'USDC' }] }] };
    expect(textsOf(workflowVisualLayout(extreme, 'EN').tree).find(t => t.startsWith('1234'))!.endsWith('…')).toBe(true);
    expect(workflowVisualText(extreme, 'EN').alt).toContain(`${amount} USDC → WETH`);
    const both: WorkflowVisualModel = { ...liquidity, steps: [{ ...liquidity.steps[0]!, amounts: [{ amount, asset: 'USDC' }, { amount, asset: 'WETH' }] }] };
    expect(textsOf(workflowVisualLayout(both, 'EN').tree).find(t => t.startsWith('Up to '))!.endsWith('…')).toBe(true);
    expect(workflowVisualText(both, 'EN').alt).toContain(`Up to ${amount} USDC + ${amount} WETH`);
  });

  it('uses only glyphs the rasterizer\'s bundled font covers, so drawing never needs another font or a network', () => {
    const font = readFileSync(join(dirname(createRequire(import.meta.url).resolve('next/package.json')), 'dist/compiled/@vercel/og/Geist-Regular.ttf'));
    const covered = cmapOf(font), allowed: number[] = [];
    for (let c = 0x20; c < 0x2300; c++) if (!String.fromCodePoint(c).match(VISUAL_GLYPHS)) allowed.push(c);
    expect(allowed.filter(c => !covered.has(c)).map(c => c.toString(16))).toEqual([]);
    expect(glyphSafe('Swap 1 USDC → WETH ✓ 🚀 ação')).toBe('Swap 1 USDC → WETH ? ? ação');
    for (const { strategy } of STRATEGY_EXAMPLES) for (const language of ['EN', 'PT'] as const) {
      const layout = workflowVisualLayout(visualOf(strategy), language);
      for (const text of [...textsOf(layout.tree), layout.alt, layout.title, layout.summary]) expect(text.match(VISUAL_GLYPHS)).toBeNull();
    }
  });
});

/** The code points of a TrueType font's cmap (formats 4 and 12). */
function cmapOf(font: Buffer): Set<number> {
  const covered = new Set<number>(), tables = font.readUInt16BE(4);
  let cmap = 0;
  for (let i = 0; i < tables; i++) if (font.toString('ascii', 12 + i * 16, 16 + i * 16) === 'cmap') cmap = font.readUInt32BE(12 + i * 16 + 8);
  for (let i = 0, n = font.readUInt16BE(cmap + 2); i < n; i++) {
    const at = cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4), format = font.readUInt16BE(at);
    if (format === 4) {
      const segments = font.readUInt16BE(at + 6) / 2, ends = at + 14, starts = ends + segments * 2 + 2;
      for (let s = 0; s < segments; s++) for (let c = font.readUInt16BE(starts + 2 * s); c <= font.readUInt16BE(ends + 2 * s) && c !== 0xffff; c++) covered.add(c);
    } else if (format === 12) {
      for (let g = 0, groups = font.readUInt32BE(at + 12); g < groups; g++) for (let c = font.readUInt32BE(at + 16 + g * 12); c <= font.readUInt32BE(at + 20 + g * 12); c++) covered.add(c);
    }
  }
  return covered;
}

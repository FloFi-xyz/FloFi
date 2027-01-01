// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the chat with a model reading it, on the real product: production build, its own database, worker and wallet reads on loopback, and a model whose answers the test wrote
 * (`chat-agent-fixtures.ts`). What is proven is what FloFi does with what a model asks for: in which order it answers, what it writes, what waits for a button, and what leaves the page. Nothing here says
 * what a real model understands. Invented figures, contacts and wallets; nothing is signed, simulated or sent.
 */
import type { Locator, Page, Route } from '@playwright/test';
import { createTestWallet, type TestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { formatAssetAmount } from '@defi-workflow-engine/action-registry';
import { hashArtifactBytes, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { stepAssets, type SequenceAsset } from '../src/domain/workflow-sequence';
import { FIXTURE_USDC, fixtureInput, fixtureRow, fixtureSnapshot } from '../src/test-utils/portfolio-snapshot-fixture';
import { chooseLanguage } from './app-origin';
import { allowEdits, assertAutomationHarness, dispatch, query, setPrices } from './automation-fixtures';
import { chooseTheme } from './build-entry-navigation';
import { answered, call, card, contactsOf, expect, fits, lastAnswer, log, say, send, signedIn, test, type AgentCall, type ScriptedAgent } from './chat-agent-fixtures';
import { copilotToolkitOf } from '../src/platform/copilot-tools';
import { copilotPriceHistoryTool } from '../src/server/copilot-price-history-tool';
import { allocationLinkPath } from '../src/domain/allocation-link';
import { answerYieldRead, yieldReadOf } from '../src/domain/yield-chat';
import { yieldFixture, YIELD_AT } from '../src/test-utils/yield-chat-fixture';
import { allocationFixture, backtestFixture, fixtureCloses, historyOf } from '../src/test-utils/backtest-fixture';
import { readWorkflowIr } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';

const MARINA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', BRUNO = '0x3333333333333333333333333333333333333333', BRUNO_NEW = '0x5555555555555555555555555555555555555555', BITCOIN = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const price = (asset: string, side: 'LT' | 'GT', value: string) => ({ kind: 'CONDITION', condition: { root: 'c1', nodes: [{ id: 'c1', type: 'COMPARE', metric: 'PRICE', side, value, about: { type: 'ASSET', asset } }] } });
const propose = (rules: readonly object[], replaces = false): AgentCall => call('propose_automations', { rules, replaces });
const step = (action: object): AgentCall => call('propose_workflow_steps', { language: 'EN', actions: [action] });
const swap = (amount: string): AgentCall => step({ type: 'SWAP', network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount, slippageBps: null });

test.beforeAll(async () => {
  assertAutomationHarness();
  if (process.env.FLOFI_E2E_NETWORK_SCOPE !== 'PUBLIC_MAINNET' || process.env.GRYLOO_BASE_MAINNET_E2E !== 'MOCKED_LOOPBACK_ONLY' || !process.env.FLOFI_E2E_SESSION_SECRET) throw Error('The agent chat requires the public network scope, loopback Base fixtures and a sealed session');
  await allowEdits(); await setPrices({ ETH: '3400', BTC: '98000' });
});

async function open(page: Page, contacts: Parameters<typeof signedIn>[2] = []): Promise<{ wallet: TestWallet; account: string }> {
  const wallet = createTestWallet(), account = await signedIn(page, wallet, contacts);
  await installJourneyWallet(page, [wallet], { chain: '0x2105' }); await page.goto('/app');
  return { wallet, account };
}
/** Invented balances of this wallet, in place of the read of its chains; `refuse`: the read is not served. */
async function portfolio(page: Page, wallet: TestWallet) {
  const state = { refuse: false }, snapshot = fixtureSnapshot(), wallets = snapshot.wallets.map((item, at) => at === 0 ? { ...item, address: wallet.address.toLowerCase() } : item);
  await page.route('**/api/dashboard/snapshot', route => route.fulfill({ json: state.refuse ? { ok: false, code: 'PORTFOLIO_BUSY' } : { ok: true, snapshot: { ...snapshot, wallets }, omittedWallets: 0, bitcoin: 'NONE' } }));
  return state;
}
const steps = async (page: Page) => (JSON.parse(await readWorkflowIr(page)) as { nodes: { actionType: string }[] }).nodes.filter(node => !node.actionType.startsWith('mock-'));
const rules = (wallet: TestWallet) => query<{ display_name: string; state: string; definition: unknown }>('SELECT display_name, state, definition FROM automation_rules WHERE owner_account = $1 ORDER BY created_at', [wallet.address.toLowerCase()]);
/** The wallet was read and nothing was ever asked of it. */
const unasked = async (page: Page) => expect((await walletRequests(page)).filter(method => !['eth_accounts', 'eth_chainId'].includes(method))).toEqual([]);
/** Nothing in these requests is one of the person's own names, addresses or figures. `from`: the first request that may not hold it (what the person had just typed is theirs to say once). */
function kept(agent: ScriptedAgent, secrets: readonly (string | RegExp)[], from = 0) {
  expect(agent.bodies.length).toBeGreaterThan(from);
  for (const [at, body] of agent.bodies.entries()) if (at >= from) for (const secret of secrets) expect(body, `request ${at + 1}`).not.toMatch(typeof secret === 'string' ? new RegExp(secret, 'i') : secret);
}
/** 60,000 USDC on Base and 50,000 on Arbitrum One, and ETH for the network fee where it is named. */
async function balances(page: Page, wallet: TestWallet, ether: readonly string[]) {
  const base = fixtureInput(), usdc = (network: string, address: string, units: string) => fixtureRow({ wallet: 0, network, symbol: 'USDC', address, decimals: 6, units, usd: '1', group: 'USDC' });
  const snapshot = fixtureSnapshot({ wallets: [{ ...base.wallets[0]!, address: wallet.address.toLowerCase() }], rows: [usdc('base', FIXTURE_USDC, '60000000000'), usdc('arbitrum-one', '0xaf88d065e77c8cc2239327c5edb3a432268e5831', '50000000000'),
    ...ether.map(network => fixtureRow({ wallet: 0, network, symbol: 'ETH', address: null, decimals: 18, units: '50000000000000000', usd: '4000', group: 'ETH' }))], protocols: [], risk: [], rewards: [], bitcoin: [],
    networks: ['ethereum', 'base', 'arbitrum-one', 'robinhood'].map(network => ({ wallet: 0, network, status: 'COMPLETE', discovery: 'COMPLETE', observedAt: base.observedAt, code: null })), holds: [{ wallet: 0, code: null, held: [], inTransit: [] }] });
  await page.route('**/api/dashboard/snapshot', route => route.fulfill({ json: { ok: true, snapshot, omittedWallets: 0, bitcoin: 'NONE' } }));
}
/** A provider that keeps a thousandth and guarantees one percent less, for the bridges a plan asks about. What was asked is added to `asked`. */
async function bridges(page: Page, asked: string[]) {
  await page.route('**/api/build-estimate', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: {} });
    const { workflow, nodeId } = route.request().postDataJSON() as { workflow: SemanticWorkflow; nodeId: string }, node = workflow.nodes[0]!; if (node.actionType !== 'asset.bridge') return route.fulfill({ json: { ok: false, code: 'ESTIMATE_UNAVAILABLE' } });
    const { input, output } = stepAssets(node), expected = BigInt(input!.amount) * 999n / 1_000n, minimum = expected * 99n / 100n, token = (asset: SequenceAsset | null) => ({ kind: 'TOKEN', chainId: asset!.chainId, address: asset!.address, decimals: 6, symbol: 'USDC' }); asked.push(input!.amount);
    return route.fulfill({ json: { ok: true, estimate: { workflowHash: hashArtifactBytes('semantic-workflow', new TextEncoder().encode(JSON.stringify(workflow))), nodeId, chain: node.chainId, provider: 'across', expected: formatAssetAmount(expected.toString(), 6), minimum: formatAssetAmount(minimum.toString(), 6),
      symbol: 'USDC', slippageBps: 100, expiresAt: new Date(Date.now() + 25_000).toISOString(), bridge: { selected: 0, execution: 'SIMULATION_AND_REVIEW_REQUIRED', discovery: { format: 'flofi.universal-discovery.v1', sourceChain: node.chainId, destinationChain: output!.chainId, amount: input!.amount, inputToken: token(input), outputToken: token(output!),
        observedAt: new Date().toISOString(), status: 'EXECUTABLE', candidates: [{ provider: 'across', status: 'EXECUTABLE', expectedOutput: expected.toString(), minimumOutput: minimum.toString(), fees: [] }] } } } } });
  });
}
const button = (within: Locator, name: string) => within.getByRole('button', { name, exact: true });
/** The proposals of the conversation: each is told apart by the name of its automation, which comes after. */
const PROPOSAL = /^(Automation proposal|Proposta de automação): /;

test('one sentence, three requests: each is answered in its order, with its card right under it, and nothing is signed or simulated', async ({ page, agent, networkGuard }) => {
  const { wallet, account } = await open(page);
  agent.calls([call('manage_recipients', { op: 'SAVE', label: 'Marina', address: MARINA }), propose([price('ETH', 'LT', '3000')]), swap('15')], 'Three things, one at a time.');
  await say(page, `save ${MARINA} as Marina, tell me when ETH drops under 3000, and swap 15 USDC to ETH on Base`);
  const shown = await lastAnswer(page);
  // What the model said beside them comes first, as it was streamed; FloFi's own answers follow in the order they were asked for.
  expect(shown.map(({ card, text }) => `${card ? 'CARD ' : ''}${text}`)).toEqual([expect.stringMatching(/^Three things, one at a time\./), `Saved “Marina”: ${MARINA} (Solana).`, expect.stringMatching(/^Review it before you create it/), expect.stringMatching(/^CARD Condition trigger/), expect.stringMatching(/^Swap added to your workflow: 15 USDC/)]);
  // One was done, one waits for its button, one is on the plan.
  expect(await contactsOf(account)).toEqual([{ label: 'Marina', address: MARINA, ecosystem: 'SOLANA' }]); expect(await rules(wallet)).toEqual([]);
  expect(await steps(page)).toHaveLength(1);
  await button(card(page, PROPOSAL), 'Create automation').click(); await expect(card(page, PROPOSAL)).toContainText('Automation created');
  expect(await rules(wallet)).toHaveLength(1);
  // The later turn carries a mark where the contact was, and still means her.
  agent.says('Noted.'); await say(page, 'thanks'); kept(agent, ['marina', MARINA], 1);
  expect(agent.requests).toHaveLength(2); await unasked(page); networkGuard.assertClean();
});

test('a contact the person did not name is saved by the button of its card, and used by it later without its name or address leaving', async ({ page, agent, networkGuard }) => {
  const { account } = await open(page);
  agent.calls([call('manage_recipients', { op: 'SAVE', label: 'Landlord', address: MARINA })]);
  await say(page, `keep ${MARINA}, it is where I send the rent`);
  const asked = card(page, 'New contact'); await expect(asked).toContainText('Landlord'); await expect(asked).toContainText('Solana'); await expect(asked).toContainText(MARINA); expect(await contactsOf(account)).toEqual([]);
  await button(asked, 'Save').click(); await expect(log(page)).toContainText(`Saved “Landlord”: ${MARINA} (Solana).`); await expect(asked).toHaveCount(0);
  expect(await contactsOf(account)).toEqual([{ label: 'Landlord', address: MARINA, ecosystem: 'SOLANA' }]);
  agent.calls([step({ type: 'TRANSFER', network: 'SOLANA', asset: 'SOL', amount: '0.25', recipient: null, recipientRef: '#1' })]);
  await say(page, 'send 0.25 SOL to my landlord');
  const [transfer, ...rest] = await steps(page); expect(rest).toEqual([]); expect(JSON.stringify(transfer)).toContain(MARINA);
  await expect(page.locator('.copilot-after')).toContainText('0.25 SOL');
  kept(agent, ['landlord', MARINA], 1); expect(agent.requests.at(-1)!.messages.at(-1)!.text).toBe('send 0.25 SOL to my [#1]');
  await unasked(page); networkGuard.assertClean();
});

test('two alerts in one message are two cards: one is changed in place, one is created, and the other stays a proposal', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), proposals = card(page, PROPOSAL);
  agent.calls([propose([price('ETH', 'LT', '3000'), price('BTC', 'GT', '120000')])]);
  await say(page, 'warn me when ETH is under 3000 and also when BTC goes over 120000');
  await expect(proposals).toHaveCount(2); await expect(proposals.nth(0)).toContainText('below $3,000'); await expect(proposals.nth(1)).toContainText('above $120,000');
  agent.calls([propose([price('ETH', 'LT', '3000'), price('BTC', 'GT', '125000')], true)]);
  await say(page, 'make the second one 125000');
  await expect(proposals).toHaveCount(2); await expect(proposals.nth(0)).toContainText('below $3,000'); await expect(proposals.nth(1)).toContainText('above $125,000'); await expect(log(page).locator('section')).not.toContainText(['$120,000']);
  expect(await rules(wallet)).toEqual([]);
  await button(proposals.nth(1), 'Create automation').click(); await expect(proposals.nth(1)).toContainText('Automation created');
  await expect(button(proposals.nth(0), 'Create automation')).toBeEnabled();
  const [made, ...others] = await rules(wallet); expect(others).toEqual([]); expect(JSON.stringify(made!.definition)).toMatch(/"BTC".*125000|125000.*"BTC"/);
  // Saved now, it is found by what was said of it and paused by the button of its own card.
  agent.calls([call('manage_automations', { op: 'PAUSE', target: { asset: 'BTC' } })]); await say(page, 'pause the bitcoin one');
  const saved = card(page, 'Your automations'); await expect(saved).toContainText('BTC'); expect((await rules(wallet)).map(rule => rule.state)).toEqual(['ACTIVE']);
  await button(saved, 'Pause').click(); await expect(saved).toHaveCount(0); await expect(log(page)).toContainText(/Paused: .*BTC/); expect((await rules(wallet)).map(rule => rule.state)).toEqual(['PAUSED']);
  await unasked(page); networkGuard.assertClean();
});

test('Guardians: one is created from its card, listed, and paused only when its card is confirmed', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), state = async () => (await rules(wallet)).map(rule => rule.state);
  agent.calls([call('manage_guardians', { op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.4' }] }] })]);
  await say(page, 'watch my loans and tell me if the health factor goes under 1.4');
  const draft = card(page, 'Loan Guardian'); await expect(draft).toContainText('Health factor is below 1.4'); expect(await state()).toEqual([]);
  await button(draft, 'Create').click(); await expect(log(page)).toContainText('Guardian created: Loan Guardian'); expect(await state()).toEqual(['ACTIVE']);
  agent.calls([call('manage_guardians', { op: 'LIST' })]); await say(page, 'which guardians do I have?');
  expect((await lastAnswer(page)).map(part => part.text).join(' ')).toContain('Loan Guardian');
  agent.calls([call('manage_guardians', { op: 'PAUSE', which: { ref: 'SHOWN' } })]); await say(page, 'pause that one');
  const pause = card(page, 'Pause monitoring'); await expect(pause).toContainText('Loan Guardian'); expect(await state()).toEqual(['ACTIVE']);
  await button(pause, 'Pause').click(); await expect(log(page)).toContainText('Paused.'); expect(await state()).toEqual(['PAUSED']); await expect(pause).toHaveCount(0);
  // Neither which Guardians there are nor what they watch is told to the model.
  agent.says('All right.'); await say(page, 'ok'); kept(agent, [/loan guardian/i], 1);
  await unasked(page); networkGuard.assertClean();
});

test('two Guardians made in one turn say which each is, and "which one" is a choice of two lines at any width', async ({ page, agent, networkGuard }) => {
  await open(page); const loan = (threshold: string) => ({ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold }] }), drafts = card(page, 'Loan Guardian');
  agent.calls([call('manage_guardians', { op: 'CREATE', guardians: [loan('1.4'), loan('1.8')] })]); await say(page, 'watch my loans under 1.4 and under 1.8'); await expect(drafts).toHaveCount(2);
  for (const value of ['1.4', '1.8']) { await button(drafts.first(), 'Create').click(); await expect(log(page)).toContainText(`Guardian created: Loan Guardian. Health factor is below ${value}.`); }
  agent.calls([call('manage_guardians', { op: 'EDIT', which: { ref: 'MATCHING' }, set: { threshold: { value: '1.6', unit: 'RATIO' } } })]); await say(page, 'make it 1.6');
  const choice = log(page).getByRole('group', { name: 'Choose', exact: true }), options = choice.getByRole('button'); await expect(options).toHaveCount(2);
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 844 }); expect(await fits(page), `${width}px`).toEqual([]);
    for (const option of await options.all()) {
      const drawn = await option.evaluate(element => { const [name, detail] = [...element.children] as HTMLElement[], box = element.getBoundingClientRect(), top = name!.getBoundingClientRect(), below = detail!.getBoundingClientRect(); return { inside: [top, below].every(item => item.left >= box.left && item.right <= box.right && item.top >= box.top && item.bottom <= box.bottom), below: below.top >= top.bottom - 1, sameStart: Math.abs(top.left - below.left) <= 1, radius: getComputedStyle(element).borderTopLeftRadius, words: name!.innerText }; });
      expect(drawn, `${width}px`).toMatchObject({ inside: true, below: true, sameStart: true }); expect(Number.parseFloat(drawn.radius)).toBeLessThan(40);
    }
  }
  await unasked(page); networkGuard.assertClean();
});

test('with another account signed in since the page was opened, its cards read and change nothing, and say why', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page); agent.calls([propose([price('ETH', 'LT', '3000')])]); await say(page, 'warn me when ETH is under 3000');
  const proposal = card(page, PROPOSAL), other = 'This browser is now signed in to another account. Reload the page.'; await expect(button(proposal, 'Create automation')).toBeEnabled();
  // Another tab of the same browser signs in to a second account: the session is the browser's, and this page is still the first one's.
  await signedIn(page, createTestWallet()); await button(proposal, 'Create automation').click(); await expect(proposal).toContainText(other); expect(await rules(wallet)).toEqual([]);
  agent.calls([call('manage_automations', { op: 'LIST' })]); await say(page, 'which automations do I have?'); await expect(card(page, 'Your automations')).toContainText(other); await expect(card(page, 'Your automations')).not.toContainText('no saved automations');
  agent.calls([call('manage_guardians', { op: 'LIST' })]); await say(page, 'and my guardians?'); await expect(log(page)).toContainText('The account changed. Open the page again.');
  await unasked(page); networkGuard.assertClean();
});

test('the portfolio is shown whole, and a read that was refused is shown as one: no figure of either leaves the page', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), balances = await portfolio(page, wallet);
  agent.calls([call('show_portfolio_report', { ask: 'TOTAL' })]); await say(page, 'how much do I have in total?');
  await expect(log(page)).toContainText('$7,162.00'); await expect(log(page)).toContainText('$5,662.00');
  balances.refuse = true; agent.calls([call('show_portfolio_report', { ask: 'TOTAL', fresh: true })]); await say(page, 'read it again');
  const [refused, ...rest] = await lastAnswer(page); expect(rest).toEqual([]); expect(refused!.text).not.toMatch(/\$|\d/);
  agent.says('Ask me again in a minute.'); await say(page, 'why?');
  kept(agent, [/7[,.]?162/, /5[,.]?662/, /1[,.]?500/, wallet.address]);
  await unasked(page); networkGuard.assertClean();
});

test('BUILD-FLOFI-UFA-003: where the money comes from is found in the balances, in dollars or tokens, and no model hears it', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page); await portfolio(page, wallet);
  const step = (fields: Readonly<Record<string, unknown>>) => call('propose_workflow_steps', { language: 'PT', actions: [{ type: 'SWAP', outputAsset: 'ETH', ...fields }] });
  // More than the one balance there is: said with what there is, and the request goes on with another amount.
  agent.calls([step({ inputAsset: 'USDC', amount: '90000' })]); await say(page, 'troque 90000 USDC por ETH');
  await expect(log(page)).toContainText('Saldo insuficiente. Outro valor?'); await expect(log(page)).toContainText(/Disponível: [\d.,]+ USDC · Base/); await page.screenshot({ path: test.info().outputPath('short.png') });
  agent.calls([step({ share: { kind: 'USD', value: '20' } })]); await say(page, 'então compre 20 dólares de ETH');
  // No token was said, so the one that covers it is theirs to press.
  await button(log(page), 'USDC · Base').click(); await answered(page);
  await expect(log(page)).toContainText('US$ 20 ≈ 20 USDC'); await expect(button(page.locator('.copilot-after'), 'Simulate workflow')).toBeEnabled();
  expect(await fits(page)).toEqual([]); await page.screenshot({ path: test.info().outputPath('dollars.png') });
  agent.says('Certo.'); await say(page, 'obrigado'); kept(agent, [/Saldo insuficiente/, /Disponível/, /Sai de/, wallet.address]);
  await unasked(page); networkGuard.assertClean();
});

test('BUILD-FLOFI-UFA-004: a payment no single balance covers becomes one plan, run as a whole and never step by step here', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), asked: string[] = []; await balances(page, wallet, ['base', 'arbitrum-one']);
  await bridges(page, asked);
  agent.calls([call('propose_workflow_steps', { language: 'PT', actions: [{ type: 'TRANSFER', network: 'BASE', asset: 'USDC', amount: '100000', recipient: BRUNO }] })]); await say(page, `envie 100000 USDC na Base para ${BRUNO}`);
  await expect(log(page)).toContainText(/Sai de: 60[.]?000 USDC · Base \+ 41[\d.,]+ USDC · Arbitrum One/); await expect(log(page)).toContainText(/Custo das rotas: ≈ 4[\d,]+ USDC/); await expect(log(page)).toContainText('Assinaturas: pelo menos 2'); await expect(log(page)).toContainText(/Taxas de rede: /); await expect(log(page)).not.toContainText('Falta para a taxa de rede'); expect(asked.length).toBeGreaterThan(0);
  const ir = JSON.parse(await readWorkflowIr(page)) as { nodes: { actionType: string; lockedParameters: { value: { amount?: string } }[] }[] }; expect(ir.nodes.map(node => [node.actionType, node.lockedParameters[0]?.value.amount])).toEqual([['asset.bridge', undefined], ['asset.transfer', '100000000000']]);
  // One action, for the whole plan: no step of it is simulated or signed by itself here, where nothing would hold the money.
  const plan = page.locator('.copilot-after'); await expect(button(plan, 'Run workflow')).toBeEnabled(); await expect(button(plan, 'Simulate workflow')).toHaveCount(0);
  expect(await fits(page)).toEqual([]); await page.screenshot({ path: test.info().outputPath('funding.png') }); await page.setViewportSize({ width: 390, height: 844 }); await expect(button(plan, 'Run workflow')).toBeVisible(); expect(await fits(page)).toEqual([]); await page.screenshot({ path: test.info().outputPath('funding-mobile.png') });
  await page.setViewportSize({ width: 1440, height: 900 }); await expect(button(log(page), 'Adicionar outra ação')).toBeVisible(); await expect(button(log(page), 'Revisar fluxo')).toHaveCount(0);
  // The amounts FloFi worked out from the balances are told to no model.
  agent.says('Certo.'); await say(page, 'obrigado'); kept(agent, [/60[.,]?000/, /Sai de/, /Custo das rotas/, ...asked.map(units => formatAssetAmount(units, 6)), wallet.address], 1);
  // An exact command, which no model reads, takes the same path, and what FloFi worked out for it is told to none either.
  await button(page.locator('body'), 'New conversation').click(); await expect(log(page)).toHaveCount(0); const before = agent.bodies.length; await say(page, `send 100000 USDC on Base to ${BRUNO}`);
  await expect(log(page)).toContainText(/From: 60,?000 USDC · Base \+ 41[\d.,]+ USDC · Arbitrum One/); await expect(button(plan, 'Run workflow')).toBeEnabled(); expect(agent.bodies.length).toBe(before);
  agent.says('Sure.'); await say(page, 'thanks'); kept(agent, [/60[.,]?000/, /From: /, ...asked.map(units => formatAssetAmount(units, 6)), wallet.address], before);
  // BUILD-FLOFI-UFA-006: the terms the page sends are the ones the server builds from the same workflow. Past that check, the plan waits only for the bridge, which this deployment does not run, and nothing was created.
  await button(plan, 'Run workflow').click(); await expect(plan).toContainText('FLOW_NOT_ENABLED_IN_DEPLOYMENT'); expect(await query('SELECT handoff_id FROM mcp_handoffs WHERE requester_kind = $1', ['EDITOR_SESSION'])).toEqual([]);
  await unasked(page); networkGuard.assertClean();
});

test('BUILD-FLOFI-UFA-008: a deposit with no network and no protocol goes where it pays, with what it costs, and no model hears the balances', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), asked: string[] = [], read: string[] = []; await balances(page, wallet, ['base', 'arbitrum-one']); await bridges(page, asked);
  // The real yield service on closed readers, observed now and with money to pay a deposit back. Every figure is invented: 4.12% on Base, 9% on Arbitrum One.
  const markets = yieldFixture({ aave: { 'arbitrum-one:USDC': 9 } });
  await page.route('**/api/yields', async route => { read.push(route.request().postData() ?? ''); const wanted = yieldReadOf(route.request().postDataJSON());
    await route.fulfill(wanted ? { json: JSON.parse(JSON.stringify({ ok: true, value: await answerYieldRead(markets, wanted) }).replaceAll(YIELD_AT, new Date().toISOString()).replaceAll('"availableUsd":"0.00"', '"availableUsd":"20000000.00"')) } : { status: 400, json: { ok: false, code: 'YIELD_REQUEST_INVALID' } }); });
  // This deployment reads no gas price, and without one no cost is known and nothing is compared. The page is told one, in the answer that says how fees can be paid.
  const relayed: Promise<void>[] = [], relay = async (route: Route) => { const response = await route.fetch(), body = await response.text(); await route.fulfill({ response, body: body.replace('"gasPrice":{}', '"gasPrice":{"eip155:8453":"10000000","eip155:42161":"10000000","eip155:1":"2000000000"}') }); };
  await page.route('**/app', route => { if (route.request().method() !== 'POST') return route.fallback(); const going = relay(route); relayed.push(going); return going; });
  const earn = (amount: string, days: number | null) => call('propose_workflow_steps', { language: 'PT', actions: [{ type: 'SUPPLY', network: null, protocol: null, asset: 'USDC', amount }], horizonDays: days }), plan = page.locator('.copilot-after');
  // Covered where the higher rate is: nothing is quoted, and the step is an ordinary one.
  agent.calls([earn('100', 90)]); await say(page, 'coloque 100 USDC para render por 90 dias');
  await expect(log(page)).toContainText(/Onde: Aave V3 · Arbitrum One · 9[\d,]*% ao ano hoje, variável/); await expect(log(page)).toContainText(/Em 90 dias: rende ≈ US\$ 2,\d\d, com ≈ US\$ 0,8\d de custos para entrar e sair, já com a taxa FloFi/); expect(asked).toEqual([]);
  // The wallet is on Base, so its own step asks for the other network first.
  await expect(button(plan, 'Switch to Arbitrum One')).toBeEnabled(); expect((await steps(page)).map(node => node.actionType)).toEqual(['supply']); expect(await fits(page)).toEqual([]); await page.screenshot({ path: test.info().outputPath('earn.png') });
  // More than either balance: the same market, with a bridge before it, as one plan.
  await button(page.locator('body'), 'New conversation').click(); await expect(log(page)).toHaveCount(0); const before = agent.bodies.length;
  agent.calls([earn('100000', 365)]); await say(page, 'coloque 100000 USDC para render por um ano');
  await expect(log(page)).toContainText(/Onde: Aave V3 · Arbitrum One/); await expect(log(page)).toContainText(/Sai de: /); await expect(button(plan, 'Run workflow')).toBeEnabled(); await expect(button(plan, 'Simulate workflow')).toHaveCount(0);
  expect((await steps(page)).map(node => node.actionType)).toEqual(['asset.bridge', 'supply']); expect(asked.length).toBeGreaterThan(0); expect(await fits(page)).toEqual([]); await page.screenshot({ path: test.info().outputPath('earn-plan.png') });
  await page.setViewportSize({ width: 390, height: 844 }); await expect(button(plan, 'Run workflow')).toBeVisible(); expect(await fits(page)).toEqual([]); await page.screenshot({ path: test.info().outputPath('earn-plan-mobile.png') });
  // The markets were asked for by their public ids, and neither they nor the model were told of the wallet or its balances.
  expect(read.length).toBeGreaterThan(0); for (const body of read) expect(body).not.toMatch(new RegExp(`${wallet.address}|60[.,]?000|50[.,]?000`, 'i'));
  agent.says('Certo.'); await say(page, 'obrigado'); kept(agent, [/60[.,]?000/, /Sai de/, /Onde: /, /rende /, ...asked.map(units => formatAssetAmount(units, 6)), wallet.address], before + 1);
  await unasked(page); networkGuard.assertClean();
  // A request of the page can still be on its way through this test's own route (the account read after the last answer). It ends in this test: left to the context's
  // teardown, it failed the next one. An error of the route still fails this test.
  await page.goto('about:blank'); await Promise.all(relayed);
});

test('BUILD-FLOFI-UFA-005: with nothing to pay the network fee, a plan that could not run is not proposed, and what is missing is said', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), quoted: string[] = []; await balances(page, wallet, ['arbitrum-one']);
  await page.route('**/api/build-estimate', route => { if (route.request().method() === 'POST') quoted.push(route.request().url()); return route.fulfill({ json: { ok: false, code: 'ESTIMATE_UNAVAILABLE' } }); });
  agent.calls([call('propose_workflow_steps', { language: 'PT', actions: [{ type: 'TRANSFER', network: 'BASE', asset: 'USDC', amount: '100000', recipient: BRUNO }] })]); await say(page, `envie 100000 USDC na Base para ${BRUNO}`);
  await expect(log(page)).toContainText('Não dá para executar: falta saldo para a taxa de rede.'); await expect(log(page)).toContainText('Falta para a taxa de rede: ETH · Base'); await expect(button(page.locator('.copilot-after'), 'Run workflow')).toHaveCount(0);
  expect(await steps(page)).toEqual([]); expect(await fits(page)).toEqual([]); await page.screenshot({ path: test.info().outputPath('no-gas.png') }); await page.setViewportSize({ width: 390, height: 844 }); expect(await fits(page)).toEqual([]); await page.screenshot({ path: test.info().outputPath('no-gas-mobile.png') });
  agent.says('Certo.'); await say(page, 'obrigado'); kept(agent, [/60[.,]?000/, /50[.,]?000/, wallet.address], 1); expect(quoted).toEqual([]);
  await unasked(page); networkGuard.assertClean();
});

test('a plan is saved from the chat as it stands: no simulation, no wallet request, and its name stays here', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), simulated: string[] = [];
  page.on('request', request => { if (/simulat|quote|review/i.test(new URL(request.url()).pathname)) simulated.push(request.url()); });
  agent.calls([swap('15')]); await say(page, 'put 15 USDC into ETH on Base for me');
  agent.calls([call('manage_plans', { op: 'SAVE', label: 'Monday buy' })]); await say(page, 'save it as Monday buy, do not run it');
  await expect(log(page)).toContainText('Saved as “Monday buy”.'); await unasked(page);
  expect(simulated).toEqual([]); await expect(button(page.locator('.copilot-after'), 'Simulate workflow')).toBeEnabled();
  expect(await query('SELECT * FROM execution_runs WHERE owner_account = $1', [wallet.address.toLowerCase()])).toEqual([]);
  agent.calls([call('manage_plans', { op: 'LIST' })]); await say(page, 'show my plans');
  await expect(log(page).locator('section').last()).toContainText('Monday buy');
  // The person's own words are the conversation; what FloFi did and listed is told to the model without a name.
  agent.says('Ready when you are.'); await say(page, 'good'); expect(agent.requests.at(-1)!.messages.filter(message => message.role === 'assistant').map(message => message.text).join(' ')).not.toMatch(/monday/i);
  await page.getByRole('navigation', { name: 'Main', exact: true }).getByRole('link', { name: 'Saved plans', exact: true }).click(); await expect(page.locator('main#workspace')).toContainText('Monday buy');
  networkGuard.assertClean();
});

test('a change of the account waits for its button: one is declined and nothing changes, one is confirmed and it is done', async ({ page, agent, networkGuard }) => {
  const { account } = await open(page, [{ label: 'Bruno', address: BRUNO, ecosystem: 'EVM' }, { label: 'Marina', address: MARINA, ecosystem: 'SOLANA' }]), before = await contactsOf(account);
  agent.calls([call('manage_recipients', { op: 'CHANGE_ADDRESS', ref: '[#1]', address: BRUNO_NEW })]); await say(page, `Bruno's address is now ${BRUNO_NEW}`);
  const change = card(page, 'Change address'); await expect(change).toContainText(BRUNO); await expect(change).toContainText(BRUNO_NEW);
  await button(change, 'Close').click(); await expect(change).toHaveCount(0); expect(await contactsOf(account)).toEqual(before);
  agent.calls([call('manage_recipients', { op: 'REMOVE', ref: '[#2]' })]); await say(page, 'and remove Marina');
  const remove = card(page, 'Remove contact'); await expect(remove).toContainText('Marina'); await expect(remove).toContainText(MARINA); expect(await contactsOf(account)).toEqual(before);
  await button(remove, 'Remove').click(); await expect(log(page)).toContainText(`“Marina” (${MARINA}) is no longer in your contacts.`); await expect(remove).toHaveCount(0);
  expect(await contactsOf(account)).toEqual([{ label: 'Bruno', address: BRUNO, ecosystem: 'EVM' }]);
  // Names saved before this conversation never left, not even in the message that used them.
  agent.says('Done.'); await say(page, 'thank you'); kept(agent, ['bruno', 'marina', MARINA, BRUNO]);
  await unasked(page); networkGuard.assertClean();
});

/** Every frame of the answer being written and of what takes its place: its text, and where it is in the conversation. */
async function watchAnswer(page: Page) {
  await page.evaluate(() => {
    const seen: { text: string; top: number; live: boolean }[] = []; (window as unknown as { seenAnswer: typeof seen }).seenAnswer = seen;
    const frame = () => {
      const log = document.querySelector('.chat-messages[role=log]'), parts = [...log?.children ?? []], from = parts.findLastIndex(part => part.classList.contains('chat-row-you')), row = parts[from + 1] as HTMLElement | undefined;
      const message = row?.querySelector<HTMLElement>('.message');
      if (row && message) { const text = message.innerText.replace(/^(FLOFI COPILOT · AI|FLOFI)\n/, '').replace(/\s+/g, ' ').trim(), last = seen.at(-1), next = { text, top: row.offsetTop, live: message.getAttribute('role') === 'status' }; if (!last || last.text !== next.text || last.top !== next.top || last.live !== next.live) seen.push(next); }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  return () => page.evaluate(() => (window as unknown as { seenAnswer: { text: string; top: number; live: boolean }[] }).seenAnswer);
}
const WAITING = /^(Interpreting your message…|Interpretando sua mensagem…)$/;

test('an answer grows where it is until it is whole: no word of it is taken back, moved or swapped', async ({ page, agent, networkGuard }) => {
  await open(page); agent.says('Hello.'); await say(page, 'hi');
  const words = ['Slippage is ', 'the gap between ', 'the price you ', 'see and the ', 'price you get.\n\n', '- It is small ', 'on deep pools.\n', '- It grows with ', 'the size of ', 'the trade.\n\n', 'You set the most ', 'you accept.'];
  const seen = await watchAnswer(page); agent.turn({ pieces: words, every: 90 });
  await send(page, 'what is slippage?'); await answered(page); await page.waitForTimeout(300);
  const frames = (await seen()).filter(frame => frame.text !== 'Hello.'), written = frames.filter(frame => !WAITING.test(frame.text)), final = written.at(-1)!;
  expect(final).toMatchObject({ live: false }); expect(final.text).toBe(words.join('').replace(/- /g, '').replace(/\s+/g, ' ').trim());
  // It was read as it was written, and nothing but one line of waiting came before it.
  expect(new Set(written.map(frame => frame.text)).size).toBeGreaterThan(3); expect(new Set(frames.slice(0, frames.indexOf(written[0]!)).map(frame => frame.text)).size).toBeLessThanOrEqual(1);
  for (const [at, frame] of written.entries()) if (at) expect(frame.text.startsWith(written[at - 1]!.text), `${written[at - 1]!.text}\n---\n${frame.text}`).toBe(true);
  expect(new Set(written.map(frame => frame.top)).size, JSON.stringify(written)).toBe(1);
  networkGuard.assertClean();
});

test('the first message, sent from the start page, is answered as it is written like every one after it', async ({ page, agent, networkGuard }) => {
  await open(page); const field = page.locator('main#workspace[data-ready] textarea'), words = ['Slippage is ', 'the gap between ', 'the price you ', 'see and the ', 'price you get. ', 'You set the most ', 'you accept.'], whole = words.join('');
  // Every text of the wait and of the answer, wherever it is drawn: the start page's own line, then the conversation.
  await field.waitFor(); await page.evaluate(() => {
    const seen: { waiting: string; text: string; asked: boolean }[] = []; (window as unknown as { seenFirst: typeof seen }).seenFirst = seen;
    const frame = () => {
      const rows = [...document.querySelectorAll<HTMLElement>('.chat-messages[role=log] > *')], from = rows.findLastIndex(row => row.classList.contains('chat-row-you')), message = rows[from + 1]?.querySelector<HTMLElement>('.message');
      const next = { waiting: document.querySelector<HTMLElement>('[data-processing="true"]')?.innerText ?? '', text: (message?.innerText ?? '').replace(/^(FLOFI COPILOT · AI|FLOFI)\n/, '').trim(), asked: from >= 0 }, last = seen.at(-1);
      if (!last || last.waiting !== next.waiting || last.text !== next.text || last.asked !== next.asked) seen.push(next);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  agent.turn({ pieces: words, every: 250 }); await field.fill('what is slippage?'); await field.press('Enter');
  await expect(log(page)).toContainText(whole); await answered(page);
  const seen = await page.evaluate(() => (window as unknown as { seenFirst: { waiting: string; text: string; asked: boolean }[] }).seenFirst), written = seen.filter(frame => frame.text).map(frame => frame.text);
  // One line of waiting, and then the answer itself as it grows: no other wait between them, and nothing of it taken back.
  expect([...new Set(seen.map(frame => frame.waiting).filter(Boolean))]).toEqual(['Understanding your request and preparing the workflow…']); expect(written.filter(text => WAITING.test(text))).toEqual([]);
  expect(new Set(written).size, JSON.stringify(written)).toBeGreaterThan(3); expect(written.at(-1)).toBe(whole); for (const [at, text] of written.entries()) if (at) expect(text.startsWith(written[at - 1]!), `${written[at - 1]}\n---\n${text}`).toBe(true);
  expect(await lastAnswer(page)).toHaveLength(1); await expect(log(page).locator('.chat-row-you')).toHaveCount(1); await expect(page.locator('#mock-prompt')).toHaveValue('');
  // Back on the start page nothing of what was sent is left in its field.
  agent.says('Noted.'); await say(page, 'thanks'); expect(agent.requests.at(-1)!.messages.map(message => message.role)).toEqual(['user', 'assistant', 'user']);
  networkGuard.assertClean();
});

test('a first message with something to do is on screen part by part, as it is done', async ({ page, agent, networkGuard }) => {
  const { account } = await open(page), field = page.locator('main#workspace[data-ready] textarea'), held: (() => void)[] = [];
  // The second thing waits: the first one is answered meanwhile, and is not kept from the person.
  await page.route('**/api/dashboard/snapshot', async route => { await new Promise<void>(resolve => { held.push(resolve); }); await route.fulfill({ json: { ok: false, code: 'PORTFOLIO_BUSY' } }); });
  agent.calls([call('manage_recipients', { op: 'SAVE', label: 'Marina', address: MARINA }), call('show_portfolio_report', { ask: 'TOTAL' })]);
  await field.fill(`save ${MARINA} as Marina and tell me how much I have`); await field.press('Enter'); await expect(log(page)).toContainText('Saved “Marina”'); expect(await contactsOf(account)).toHaveLength(1); await expect.poll(() => held.length).toBeGreaterThan(0);
  await expect(page.locator('.chat-form .chat-send')).toHaveAttribute('aria-busy', 'true'); for (const go of held) go(); await answered(page); expect(await lastAnswer(page)).toHaveLength(2);
  networkGuard.assertClean();
});

/** Where a button is inside its card and on the page, at every frame it is drawn. */
async function watchButton(page: Page, name: string) {
  await page.evaluate(name => {
    const seen: { top: number; texts: string }[] = []; (window as unknown as { seenButton: typeof seen }).seenButton = seen;
    const frame = () => {
      const cards = [...document.querySelectorAll<HTMLElement>('.chat-messages section.copilot-automation-proposal')], card = cards.at(-1), button = card && [...card.querySelectorAll<HTMLElement>('button')].find(item => item.textContent === name);
      if (card && button && getComputedStyle(button).visibility === 'visible') {
        // What a person sees: not what only a screen reader gets, nor the room of what is not there yet.
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT), parts: string[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) { const box = node.parentElement!.getBoundingClientRect(); if (box.width > 1 && box.height > 1 && getComputedStyle(node.parentElement!).visibility === 'visible') parts.push(node.textContent!); }
        const next = { top: Math.round(button.getBoundingClientRect().top - card.getBoundingClientRect().top), texts: parts.join(' ') }, last = seen.at(-1); if (!last || last.top !== next.top || last.texts !== next.texts) seen.push(next);
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, name);
  return () => page.evaluate(() => (window as unknown as { seenButton: { top: number; texts: string }[] }).seenButton);
}
for (const [width, language] of [[1440, 'EN'], [390, 'PT'], [320, 'EN']] as const) test(`the button of a proposal stays where it was drawn while its values are read, and is on screen when they are there (${width}px, ${language})`, async ({ page, agent, networkGuard }) => {
  const pt = language === 'PT', name = pt ? 'Criar automação' : 'Create automation'; if (pt) await chooseLanguage(page.context(), 'PT');
  await page.setViewportSize({ width, height: 700 }); await open(page); agent.says('One. Two. Three.\n\n'.repeat(12)); await say(page, 'hi');
  const reads: (() => void)[] = []; await page.route('**/api/automations/preview', async route => { await new Promise<void>(resolve => { reads.push(resolve); }); await route.fallback(); });
  const seen = await watchButton(page, name), rule = { kind: 'CONDITION', condition: { root: 'g', nodes: [{ id: 'g', type: 'ALL', of: ['a', 'b'] }, { id: 'a', type: 'COMPARE', metric: 'PRICE', side: 'LT', value: '3000', about: { type: 'ASSET', asset: 'ETH' } }, { id: 'b', type: 'COMPARE', metric: 'PRICE', side: 'GT', value: '90000', about: { type: 'ASSET', asset: 'BTC' } }] } };
  agent.calls([propose([rule])]); await say(page, pt ? 'me avisa se o ETH cair de 3000 com o BTC acima de 90000' : 'tell me if ETH is under 3000 while BTC is over 90000');
  const proposal = card(page, PROPOSAL), create = button(proposal, name), values = proposal.getByRole('region', { name: pt ? 'Valores agora' : 'Values now', exact: true });
  await expect(create).toBeVisible(); await expect.poll(() => reads.length).toBe(1); await expect(create).toBeInViewport({ ratio: 1 }); await expect(values).not.toContainText('$3,400');
  await page.waitForTimeout(300); for (const go of reads) go(); await expect(values).toContainText(pt ? '$3.400' : '$3,400'); await page.waitForTimeout(300); await expect(create).toBeInViewport({ ratio: 1 });
  const frames = await seen(); expect(new Set(frames.map(frame => frame.top)).size, JSON.stringify(frames)).toBe(1); expect(frames.map(frame => frame.texts).filter(text => /Loading|Reading the values|Carregando|Lendo/.test(text))).toEqual([]);
  // The button is not against the box above it.
  const [box, press] = [await values.boundingBox(), await create.boundingBox()]; expect(press!.y - (box!.y + box!.height)).toBeGreaterThanOrEqual(12); expect(await fits(page)).toEqual([]);
  networkGuard.assertClean();
});

test.describe('a card that loads its content later', () => {
  test.use({ touchPhone: true });
  test('shows its button when it is whole, and never takes the conversation from someone who is reading above', async ({ page, agent, networkGuard }) => {
    const { wallet } = await open(page), end = () => log(page).evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop), reads: (() => void)[] = []; let hold = false;
    for (const [asset, value] of [['ETH', '3000'], ['BTC', '90000']] as const) {
      agent.calls([propose([price(asset, 'LT', value)])]); await say(page, `tell me when ${asset} is under ${value}`); const last = card(page, PROPOSAL).last(); await button(last, 'Create automation').click(); await expect(last).toContainText('Automation created');
    }
    expect(await rules(wallet)).toHaveLength(2);
    // The list of automations is a server action of this page: held back, then answered by the page's own server.
    await page.route('**/app', async route => { if (hold && route.request().method() === 'POST') await new Promise<void>(resolve => { reads.push(resolve); }); await route.fallback(); });
    const release = () => { hold = false; for (const go of reads.splice(0)) go(); }, list = card(page, 'Your automations');
    hold = true; agent.calls([call('manage_automations', { op: 'PAUSE', target: { all: true } })]); await say(page, 'pause all of them'); await expect(list).toBeVisible(); await expect(list).not.toContainText('ETH'); release();
    await expect(list).toContainText('BTC'); await expect(button(list, 'Pause 2 automations')).toBeInViewport({ ratio: 1 }); await expect(button(list, 'Close')).toBeInViewport({ ratio: 1 }); expect(await end()).toBeLessThanOrEqual(24);
    hold = true; agent.calls([call('manage_automations', { op: 'ARCHIVE', target: { asset: 'ETH' } })]); await say(page, 'and delete the ETH one'); await expect(list).toBeVisible(); await expect(list).not.toContainText('ETH');
    await log(page).evaluate(element => { element.scrollTop = 0; }); await page.waitForTimeout(100); release(); await expect(list).toContainText('ETH'); await page.waitForTimeout(300); expect(await log(page).evaluate(element => element.scrollTop)).toBe(0);
    // Deleting looks like every other deletion of the chat.
    await expect(button(list, 'Archive (delete)')).toHaveAttribute('data-variant', 'destructive'); expect((await rules(wallet)).map(rule => rule.state)).toEqual(['ACTIVE', 'ACTIVE']);
    await unasked(page); networkGuard.assertClean();
  });
});

test('what the model wrote beside a request stays where it was written, and FloFi\'s own answer comes below it', async ({ page, agent, networkGuard }) => {
  await open(page, [{ label: 'Bruno', address: BRUNO, ecosystem: 'EVM' }]); agent.says('Hello.'); await say(page, 'hi');
  const seen = await watchAnswer(page); agent.turn({ pieces: ['A contact is ', 'a name for ', 'a public address.'], every: 90, calls: [call('manage_recipients', { op: 'LIST' })] });
  await send(page, 'what is a contact, and which do I have?'); await answered(page); await page.waitForTimeout(300);
  const written = (await seen()).filter(frame => frame.text !== 'Hello.' && !WAITING.test(frame.text));
  expect((await lastAnswer(page)).map(part => part.text)).toEqual(['A contact is a name for a public address.', 'You have 1 saved contact.', expect.stringMatching(/^1? ?Bruno/)]);
  for (const [at, frame] of written.entries()) if (at) expect(frame.text.startsWith(written[at - 1]!.text), `${written[at - 1]!.text}\n---\n${frame.text}`).toBe(true);
  networkGuard.assertClean();
});

test('while the contacts cannot be read nothing goes to the model: the person is told, and one press sends the message with the name kept here', async ({ page, agent, networkGuard }) => {
  await page.route('**/api/app/reads?read=recipients', async route => { await reading; await route.fallback(); }); let read = () => {}; const reading = new Promise<void>(resolve => { read = resolve; });
  await open(page, [{ label: 'Marina', address: MARINA, ecosystem: 'SOLANA' }]); await send(page, 'is Marina one of my contacts?'); await answered(page);
  expect((await lastAnswer(page)).map(part => part.text)).toEqual(['FloFi could not read your contacts, so nothing was sent or changed. Send again']); expect(agent.bodies).toEqual([]); expect(await fits(page)).toEqual([]);
  read(); agent.says('Yes, [#1] is.'); await button(log(page), 'Send again').click(); await answered(page); expect((await lastAnswer(page)).map(part => part.text)).toEqual(['Yes, Marina is.']);
  expect(agent.bodies).toHaveLength(1); kept(agent, ['marina', MARINA]); expect(agent.requests[0]!.messages.at(-1)!.text).toBe('is [#1] one of my contacts?');
  networkGuard.assertClean();
});

test('when the model does not answer, a question is still answered by FloFi, a change is not made, and the message is sent again with one button', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), down = { fails: 'COPILOT_UPSTREAM_UNAVAILABLE' };
  agent.turn(down, down); await say(page, 'could you please swap 15 USDC into ETH for me on Base');
  await expect(log(page)).toContainText('The AI service is unavailable right now.'); expect(await steps(page)).toEqual([]); expect(await rules(wallet)).toEqual([]);
  agent.calls([swap('15')]); await button(log(page), 'Send again').click(); await answered(page);
  await expect(log(page)).toContainText('Swap added to your workflow: 15 USDC'); expect(await steps(page)).toHaveLength(1); expect(agent.requests.at(-1)!.messages.at(-1)!.text).toBe('could you please swap 15 USDC into ETH for me on Base');
  // What FloFi can read by itself it still shows; it proposes nothing from words nobody understood.
  await portfolio(page, wallet);
  agent.turn(down, down); await say(page, 'how much do I have?'); await expect(log(page)).toContainText('$7,162.00');
  await unasked(page); networkGuard.assertClean();
});

/** The texts of the wait, wherever the conversation draws them, at every frame of it. */
async function watchWait(page: Page) {
  await page.evaluate(() => {
    const seen = new Set<string>(); (window as unknown as { seenWait: Set<string> }).seenWait = seen;
    const frame = () => { for (const line of document.querySelectorAll<HTMLElement>('.chat-messages[role=log] .message[role=status]')) seen.add(line.innerText.split('\n').at(-1)!.trim()); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  });
  return () => page.evaluate(() => [...(window as unknown as { seenWait: Set<string> }).seenWait]);
}
test('the whole wait of a message says one thing: it does not change with what FloFi looks up, reads or prepares meanwhile', async ({ page, agent, networkGuard }) => {
  await chooseLanguage(page.context(), 'PT'); await page.setViewportSize({ width: 390, height: 844 }); const { wallet } = await open(page), reads: (() => void)[] = []; await portfolio(page, wallet); agent.says('Oi.'); await say(page, 'oi');
  await page.route('**/api/dashboard/snapshot', async route => { await new Promise<void>(resolve => { reads.push(resolve); }); await route.fallback(); });
  const seen = await watchWait(page); agent.turn({ pieces: ['', ''], every: 250, calls: [call('flofi_reference', { kind: 'CONCEPT', id: 'SLIPPAGE' })] }, { pieces: ['', ''], every: 250, calls: [call('show_portfolio_report', { ask: 'TOTAL' }), swap('15')] });
  await send(page, 'quanto eu tenho? e troca 15 USDC por ETH na Base'); await expect.poll(() => reads.length).toBeGreaterThan(0); await page.waitForTimeout(300); expect(await seen()).toEqual(['Interpretando sua mensagem…']);
  for (const go of reads) go(); await answered(page); expect(await seen()).toEqual(['Interpretando sua mensagem…']); await expect(log(page)).toContainText('7.162,00'); expect(await steps(page)).toHaveLength(1);
  await unasked(page); networkGuard.assertClean();
});

test('of two changes made by one message only the newest offers to be undone, and undoing it leaves the other', async ({ page, agent, networkGuard }) => {
  await open(page); const undo = button(log(page), 'Undo this change');
  agent.calls([swap('10'), call('start_guided_flow', { action: 'BITCOIN_BUY', asset: 'USDC', network: 'BASE', amount: '20', amountUnit: 'ASSET', recipient: BITCOIN })]); await say(page, `swap 10 USDC to ETH on Base and buy bitcoin with 20 USDC on Base to ${BITCOIN}`);
  const [first, second] = await steps(page); expect(first!.actionType).toMatch(/swap/); expect(JSON.stringify(second)).toContain(BITCOIN); await expect(undo).toHaveCount(1);
  await undo.click(); await expect(log(page)).toContainText('Undone.'); const left = await steps(page); expect(left).toEqual([first]); await expect(undo).toHaveCount(0);
  await unasked(page); networkGuard.assertClean();
});

test('a Pause that failed says so once, on its card, and the next press does it, also when only its answer is lost', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), saved = card(page, 'Your automations'), states = async () => (await rules(wallet)).map(rule => rule.state), unsure = 'The answer did not arrive, so it is not certain that this was done.';
  agent.calls([propose([price('ETH', 'LT', '3000')])]); await say(page, 'warn me when ETH is under 3000'); await button(card(page, PROPOSAL), 'Create automation').click(); await expect(card(page, PROPOSAL)).toContainText('Automation created');
  // The connection is cut twice: before the server hears the first press, and after it did what the second one asked.
  let heard = 0; await page.route('**/app', async route => { if (!route.request().postData()?.includes('"PAUSE"')) return route.fallback(); if (heard++) await route.fetch(); return route.abort(); });
  agent.calls([call('manage_automations', { op: 'PAUSE', target: { asset: 'ETH' } })]); await say(page, 'pause the ETH one'); const messages = await log(page).locator('.message').count();
  await button(saved, 'Pause').click(); await expect(saved.getByRole('alert')).toContainText(unsure); expect(await states()).toEqual(['ACTIVE']); await expect(log(page).getByText(unsure)).toHaveCount(1); await expect(log(page).locator('.message')).toHaveCount(messages);
  await button(saved, 'Pause').click(); await expect(log(page)).toContainText(/Paused: .*ETH/); await expect(saved).toHaveCount(0); expect(await states()).toEqual(['PAUSED']); await expect(log(page).getByText(unsure)).toHaveCount(0); expect(heard).toBe(2);
  await unasked(page); networkGuard.assertClean();
});

test('by keyboard, one goes on from what the card did, and who is writing by then is left there', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page, [{ label: 'Bruno', address: BRUNO, ecosystem: 'EVM' }, { label: 'Marina', address: MARINA, ecosystem: 'SOLANA' }]), newest = log(page).locator('.message').last(), remove = card(page, 'Remove contact'), enter = async (control: Locator) => { await control.focus(); await page.keyboard.press('Enter'); };
  agent.calls([call('manage_recipients', { op: 'REMOVE', ref: '[#1]' })]); await say(page, 'remove Marina'); await enter(button(remove, 'Remove')); await expect(remove).toHaveCount(0); await expect(newest).toContainText('“Marina”'); await expect(newest).toBeFocused();
  // An alert that waits is dismissed: its row leaves, and its card stays and says so.
  agent.calls([propose([price('ETH', 'LT', '3000')])]); await say(page, 'warn me when ETH is under 3000'); await button(card(page, PROPOSAL), 'Create automation').click(); await expect(card(page, PROPOSAL)).toContainText('Automation created');
  const check = async () => { const [due] = await query<{ next_evaluation_at: Date }>('SELECT next_evaluation_at FROM automation_rules WHERE owner_account = $1', [wallet.address.toLowerCase()]); expect((await dispatch(new Date(new Date(due!.next_evaluation_at).getTime() + 30_000))).status).toBe(200); };
  await check(); try { await setPrices({ ETH: '2900', BTC: '98000' }); await check(); } finally { await setPrices({ ETH: '3400', BTC: '98000' }); }
  agent.calls([call('manage_automations', { op: 'PENDING' })]); await say(page, 'is anything waiting for me?'); const waiting = card(page, 'Waiting for you'); await enter(button(waiting, 'Dismiss')); await expect(waiting).toContainText('Dismissed: '); await expect(waiting).toContainText('Nothing is waiting for you.'); await expect(waiting.getByRole('heading', { name: 'Waiting for you' })).toBeFocused();
  // The answer to a press arrives while the person is already writing.
  const held: (() => void)[] = []; agent.calls([call('manage_recipients', { op: 'REMOVE', ref: '[#2]' })]); await say(page, 'and Bruno too'); await page.route('**/app', async route => { if (route.request().method() === 'POST') await new Promise<void>(resolve => { held.push(resolve); }); await route.fallback(); });
  await enter(button(remove, 'Remove')); await expect.poll(() => held.length).toBeGreaterThan(0); await page.locator('#mock-prompt').focus(); for (const go of held) go(); await expect(remove).toHaveCount(0); await expect(newest).toContainText('“Bruno”'); await expect(page.locator('#mock-prompt')).toBeFocused();
  await unasked(page); networkGuard.assertClean();
});

test.describe('on a phone, in Portuguese', () => {
  test.use({ touchPhone: true, savedLanguage: 'PT' });
  test('the theme is changed at once, and a contact is renamed at once and removed with a tap', async ({ page, agent, networkGuard }) => {
    const { account } = await open(page, [{ label: 'Bruno', address: BRUNO, ecosystem: 'EVM' }, { label: 'Marina', address: MARINA, ecosystem: 'SOLANA' }]);
    agent.calls([call('manage_settings', { op: 'THEME', value: 'DARK' }), call('manage_recipients', { op: 'RENAME', ref: '[#1]', label: 'Marina Souza' })]);
    await say(page, 'deixa escuro e muda a Marina para Marina Souza');
    expect((await lastAnswer(page)).map(part => part.text)).toEqual(['O FloFi agora está escuro.', '“Marina” agora é “Marina Souza”.']); await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    agent.calls([call('manage_recipients', { op: 'REMOVE', which: 'LAST' })]); await say(page, 'pensando bem, pode tirar ela');
    const remove = card(page, 'Remover contato'), press = button(remove, 'Remover'); await expect(remove).toContainText('Marina Souza'); await expect(remove).toContainText(MARINA);
    // The button is on screen, and nothing is wider than the phone.
    await expect(press).toBeInViewport({ ratio: 1 }); expect(await fits(page)).toEqual([]);
    await press.tap(); await expect(log(page)).toContainText('não está mais nos seus contatos.'); expect(await contactsOf(account)).toEqual([{ label: 'Bruno', address: BRUNO, ecosystem: 'EVM' }]);
    agent.says('Feito.'); await say(page, 'obrigado'); kept(agent, ['bruno', 'souza', MARINA, BRUNO], 1);
    await unasked(page); networkGuard.assertClean();
  });
});

/** Whole weeks, Monday to Sunday, that ended before today: a test counts the same purchases whatever day it runs. */
const wholeWeeks = (weeks: number) => { const day = 86_400_000, today = Math.floor(Date.now() / day), end = today - ((new Date(today * day).getUTCDay() || 7)), date = (at: number) => new Date(at * day).toISOString().slice(0, 10); return { start: date(end - weeks * 7 + 1), end: date(end) }; };
test('a recurring purchase is tried on past prices, changed one part at a time, and proposed exactly as it was tested', async ({ page, agent, networkGuard }) => {
  test.setTimeout(90_000); const { wallet } = await open(page), backtest = (args: Readonly<Record<string, unknown>>) => call('backtest_recurring_buy', args), sheet = (name: string | RegExp) => log(page).getByRole('group', { name }).last();
  agent.toolkit = copilotToolkitOf('PUBLIC_MAINNET', { market: backtestFixture('WEB', { now: Date.now }) });
  agent.turn({ calls: [backtest({ asset: 'ETH', amount: '100', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: '09:00', ...wholeWeeks(12) })] }, { text: 'I tested it on past prices.' });
  await say(page, 'if I had bought ETH with 100 USDC every Monday at 9 for the last 84 days, what would I have?');
  const first = sheet('Scenario A: 100 USDC into ETH'); await expect(first).toContainText('Before costs'); await expect(first).toContainText('$1,200.00'); await expect(log(page)).toContainText('Not included: gas, protocol fees and slippage');
  agent.turn({ calls: [backtest({ from: 'A', weekday: 'FRI', keep: 'SAME_TOTAL' })] }, { text: 'Side by side.' }); await say(page, 'compare it with Friday, same total');
  await expect(sheet('Backtest, before costs')).toContainText('Scenario B'); await expect(log(page)).toContainText('Changed from A to B: day (Monday → Friday). The rest is the same.');
  agent.turn({ calls: [backtest({ from: 'B', frequency: 'BIWEEKLY', keep: 'SAME_TOTAL' })] }, { text: 'Now every two weeks. You would have $9,999 by now.' }); await say(page, 'now every two weeks');
  await expect(sheet('Backtest, before costs')).toContainText('$200.00'); await expect(log(page)).toContainText('C makes 6 purchases and not 12, so each one goes from 100 USDC to 200 USDC.'); await expect(log(page)).not.toContainText('$9,999');
  for (const theme of ['light', 'dark'] as const) { await page.setViewportSize({ width: 1440, height: 900 }); await chooseTheme(page, theme); for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 844 }); expect(await fits(page), `${theme} at ${width}px`).toEqual([]); } }
  await page.setViewportSize({ width: 1440, height: 900 }); expect(await rules(wallet)).toEqual([]);
  agent.calls([call('propose_automations', { rules: [{ kind: 'RECURRING_TRADE', scenario: 'C', trade: { asset: 'ETH', network: 'base' } }] })]); await say(page, 'prepare the automation with that one on Base');
  const proposal = card(page, PROPOSAL); await expect(proposal).toContainText('200 USDC'); await expect(proposal).toContainText('Every two weeks'); await expect(proposal).toContainText('From scenario C of the backtest, which is past.'); await expect(proposal).toContainText('Friday at 09:00'); await expect(button(proposal, 'Create automation')).toBeVisible();
  expect(JSON.stringify((JSON.parse(agent.bodies.at(-1)!) as { request: { backtests: unknown } }).request.backtests)).toMatch(/"id":"C"/); expect(await rules(wallet)).toEqual([]);
  await unasked(page); networkGuard.assertClean();
});

test('past prices of a pair and a rolling beta are drawn by FloFi, with what they cover, on a computer and on a phone', async ({ page, agent, networkGuard }) => {
  test.setTimeout(90_000); await chooseLanguage(page.context(), 'PT'); await open(page);
  const history = { daily: (subject: { readonly asset: string }) => historyOf(fixtureCloses(Date.now(), { price: day => subject.asset === 'BTC' ? 90_000 + day % 5 * 300 : 3_000 + 400 * Math.sin(day / 5) + day % 7 * 20 })).daily() }, past = (args: Readonly<Record<string, unknown>>) => call('get_price_history', args);
  agent.toolkit = copilotToolkitOf('PUBLIC_MAINNET', { market: copilotPriceHistoryTool({ place: 'WEB', admit: async () => true, now: Date.now, history }) });
  agent.turn({ calls: [past({ asset: 'ETH', against: 'BTC', days: 30 })] }, { text: 'Aqui está o par nos últimos 30 dias.' }); await say(page, 'ETH/BTC nos últimos 30 dias');
  await expect(log(page)).toContainText('31 de 31 fechamentos diários, 00:00 UTC'); await expect(log(page)).toContainText('Não é o preço de um pool.'); await expect(log(page)).toContainText('Fonte: CoinGecko');
  // The number the model made up goes with its sentence; the card stays.
  agent.turn({ calls: [past({ asset: 'ETH', metric: 'VOLATILITY', window: 7, days: 60 })] }, { text: 'A volatilidade média foi 48,7%. Ela mudou bastante no período.' }); await say(page, 'e a volatilidade dela em 60 dias, janela de 7');
  await expect(log(page)).toContainText('Cada ponto cobre os 7 dias anteriores.'); await expect(log(page)).toContainText('Ela mudou bastante no período.'); await expect(log(page)).not.toContainText('48,7%');
  for (const theme of ['light', 'dark'] as const) { await page.setViewportSize({ width: 1440, height: 900 }); await chooseTheme(page, theme); for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 844 }); expect(await fits(page), `${theme} at ${width}px`).toEqual([]); await page.screenshot({ path: test.info().outputPath(`past-prices-${theme}-${width}.png`) }); } }
  await unasked(page); networkGuard.assertClean();
});

test.describe('on a clock where nine in the morning is far from the close of the day', () => {
test.use({ timezoneId: 'America/Sao_Paulo' });
test('a purchase that depends on the price is set beside one that does not, on the same capital, and becomes an automation only where one does the same', async ({ page, agent, networkGuard }) => {
  test.setTimeout(90_000); const { wallet } = await open(page), backtest = (args: Readonly<Record<string, unknown>>) => call('backtest_recurring_buy', args), sheet = () => log(page).getByRole('group', { name: 'Backtest, before costs' }).last(), said = (text: string | RegExp) => expect(log(page)).toContainText(text);
  // 15% lower every other fortnight, so the price falls 10% in a week before some Mondays and not before others.
  agent.toolkit = copilotToolkitOf('PUBLIC_MAINNET', { market: backtestFixture('WEB', { now: Date.now, history: historyOf(fixtureCloses(Date.now(), { price: day => Math.floor(day / 14) % 2 ? 2_550 : 3_000 })) }) });
  agent.turn({ calls: [backtest({ asset: 'ETH', amount: '100', spend: 'USDC', frequency: 'WEEKLY', weekday: 'MON', time: '09:00', ...wholeWeeks(11), variants: [{ rule: { metric: 'PRICE_RETURN', side: 'LTE', value: '-10', days: 7, times: '2', otherwise: 'USUAL' } }] })] }, { text: 'Side by side, on the same capital.' });
  await say(page, 'compare buying 100 USDC of ETH every Monday at 9 with doubling it after a 10% drop in 7 days, over the last 77 days');
  for (const label of ['Not invested', 'Largest fall', 'Volatility']) await expect(sheet()).toContainText(label); await said('Basis: same capital, $1,100.00, and same period.'); await said('buys 200 USDC of ETH when ETH fell 10% or more in 7 days, otherwise 100 USDC.'); await said('Analysis only, no automation, for B: a FloFi automation always buys the same amount.');
  await expect(log(page).getByRole('button', { name: 'Prepare the automation of scenario A' })).toBeVisible(); await expect(log(page).getByRole('button', { name: 'Prepare the automation of scenario B' })).toHaveCount(0);
  for (const theme of ['light', 'dark'] as const) { await page.setViewportSize({ width: 1440, height: 900 }); await chooseTheme(page, theme); for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 844 }); expect(await fits(page), `${theme} at ${width}px`).toEqual([]); } }
  await page.setViewportSize({ width: 1440, height: 900 });
  agent.turn({ calls: [backtest({ from: 'B', rule: { times: '1', otherwise: 'SKIP' } })] }, { text: 'Now only on the falls.' }); await say(page, 'and buying the 100 only when it falls'); await said('buys 100 USDC of ETH only when ETH fell 10% or more in 7 days.'); expect(await rules(wallet)).toEqual([]);
  agent.calls([call('propose_automations', { rules: [{ scenario: 'C', trade: { network: 'base' } }] })]); await say(page, 'prepare the automation with that one on Base');
  const proposal = card(page, PROPOSAL); await expect(proposal).toContainText('100 USDC'); await expect(proposal).toContainText('From scenario C of the backtest, which is past.'); expect(await rules(wallet)).toEqual([]);
  // This server has no price history, so nothing here can watch the condition: the card says so and creates nothing. The exact condition is proven in buy-rule.test.ts.
  await expect(proposal).toContainText('FloFi cannot read one of these values here.'); await expect(button(proposal, 'Create automation')).toBeDisabled(); expect(await rules(wallet)).toEqual([]);
  await unasked(page); networkGuard.assertClean();
});
});

const allocate = (op: string, more: Readonly<Record<string, unknown>> = {}): AgentCall => call('rebalance_portfolio', { op, ...more }), MIX = { assets: [{ asset: 'BTC', percent: '50' }, { asset: 'ETH', percent: '30' }, { asset: 'SOL', percent: '20' }] };
const guardianRule = async (wallet: TestWallet) => (await rules(wallet)).map(({ state, definition }) => { const { type, mode, scope, schedule, expression } = (definition as { guardian: Record<string, never> }).guardian as unknown as { type: string; mode: string; scope: { target: { coin: string; bps: number }[]; wallets: unknown[] }; schedule: { frequency: string; monthDays: number[]; time: string }; expression: { root: { value: string } } };
  return { state, type, mode, target: scope.target.map(({ coin, bps }) => `${bps / 100}% ${coin}`).join(', '), wallets: scope.wallets.length, on: `${schedule.frequency} ${schedule.monthDays.join()} ${schedule.time}`, drift: expression.root.value }; });
test('a target allocation: compared, corrected, tested on past prices, its swaps on buttons, and watched every month from a card; the one there is is changed and not doubled', async ({ page, agent, networkGuard }) => {
  test.setTimeout(120_000); const { wallet } = await open(page), table = () => log(page).getByRole('table').last(); await portfolio(page, wallet);
  agent.toolkit = copilotToolkitOf('PUBLIC_MAINNET', { market: allocationFixture('WEB', { now: Date.now }) });
  agent.calls([allocate('COMPARE', { allocation: MIX })]); await say(page, 'Compare my current portfolio with a 50% BTC, 30% ETH and 20% SOL allocation.');
  await expect(table()).toContainText('BTC'); await expect(table()).toContainText('92.51%'); await expect(log(page)).toContainText('Available in your wallets: $2,162.00'); await expect(log(page)).toContainText('0.27025 ETH into WBTC, about $1,081.00');
  // What does not add up is asked by the model, and nothing on screen changes.
  agent.turn({ calls: [allocate('COMPARE', { allocation: { from: 1, assets: [{ asset: 'BTC', percent: '40' }] } })] }, { text: 'That adds up to 90%. Where should the other 10% go?' }); await say(page, 'Change the BTC allocation to 40%.'); await expect(log(page)).toContainText('Where should the other 10% go?');
  agent.calls([allocate('COMPARE', { allocation: { from: 1, assets: [{ asset: 'BTC', percent: '40' }, { asset: 'ETH', percent: '40' }] } })]); await say(page, 'to ETH'); await expect(log(page)).toContainText('Your portfolio and allocation 2'); await expect(table()).toContainText('40%');
  agent.turn({ calls: [call('backtest_allocation', { allocations: [{ from: 1 }, { from: 2 }], days: 84 })] }, { text: 'Side by side. It made 412%.' }); await say(page, 'Show how these two allocations would have performed over the last 84 days.');
  await expect(log(page).getByRole('group', { name: 'Hypothetical portfolio, before costs' })).toContainText('Allocation 2'); await expect(log(page)).not.toContainText('412%');
  agent.turn({ calls: [call('backtest_allocation', { allocations: [{ from: 2 }], rebalance: ['HOLD', 'MONTHLY'] })] }, { text: 'Held against monthly.' }); await say(page, 'Compare holding the assets with monthly rebalancing.'); await expect(log(page).getByRole('group', { name: 'Hypothetical portfolio, before costs' }).last()).toContainText('Monthly');
  agent.calls([allocate('PREPARE')]); await say(page, 'Prepare the necessary adjustments.'); await expect(log(page).getByRole('button', { name: /^Ethereum: ETH → WBTC/ })).toBeVisible(); await expect(log(page)).toContainText('Adjustments to allocation 2, before costs');
  agent.calls([allocate('MONITOR', { drift: '5' })]); await say(page, 'Monitor this allocation monthly and notify me when the deviation exceeds 5 percentage points.');
  const watch = card(page, /^Allocation Guardian/); await expect(watch).toContainText('Every month on day'); await expect(button(watch, 'Create')).toBeEnabled(); expect(await rules(wallet)).toEqual([]);
  // The weights are the person's to change, and only a whole can be created.
  await watch.getByLabel(/^SOL/).fill('10'); await expect(watch).toContainText('The total is 90%. It has to be 100%.'); await expect(button(watch, 'Create')).toBeDisabled(); await watch.getByLabel(/^SOL/).fill('20'); await watch.getByLabel('Day of the month').fill('5'); await expect(watch).toContainText('Every month on day 5');
  for (const theme of ['light', 'dark'] as const) { await page.setViewportSize({ width: 1440, height: 900 }); await chooseTheme(page, theme); for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 844 }); expect(await fits(page), `${theme} at ${width}px`).toEqual([]); } }
  await page.setViewportSize({ width: 1440, height: 900 }); await button(watch, 'Create').click(); await expect(log(page)).toContainText('Guardian created: Allocation Guardian · 40% BTC, 40% ETH, 20% SOL');
  expect(await guardianRule(wallet)).toEqual([{ state: 'ACTIVE', type: 'ALLOCATION', mode: 'PREPARE', target: '40% BTC, 40% ETH, 20% SOL', wallets: 1, on: 'MONTHLY 5 09:00', drift: '5' }]);
  agent.calls([allocate('MONITOR', { allocation: { from: 1 }, drift: '3', monthDay: 5 })]); await say(page, 'watch the first one instead, at 3 points'); const change = card(page, /^Allocation Guardian/).last();
  await expect(change).toContainText('40% BTC, 40% ETH, 20% SOL → 50% BTC, 30% ETH, 20% SOL'); await button(change, 'Save').click(); await expect(log(page)).toContainText('Saved.'); expect(await guardianRule(wallet)).toMatchObject([{ target: '50% BTC, 30% ETH, 20% SOL', drift: '3' }]);
  // No balance, share, amount or address of theirs was in any request.
  agent.says('All right.'); await say(page, 'ok'); kept(agent, [/92\.51|2,162|0\.27025|270250000000000000/, wallet.address.slice(2)]);
  await page.goto('/app/agents'); const listed = page.getByRole('listitem').filter({ hasText: 'Allocation Guardian' }).first(); await expect(listed).toContainText('50% BTC, 30% ETH, 20% SOL'); await button(listed, 'Edit').click();
  const edit = page.getByRole('region', { name: /^Allocation Guardian/ }); await edit.getByLabel('Largest difference from the target above').fill('4'); await button(edit, 'Save').click(); await expect(edit).toHaveCount(0); expect(await guardianRule(wallet)).toMatchObject([{ drift: '4' }]);
  await unasked(page); networkGuard.assertClean();
});
for (const language of ['EN', 'PT'] as const) test(`a link of a chat without wallets opens the same allocation in the chat, once, and does nothing by itself (${language})`, async ({ page, agent, networkGuard }) => {
  const pt = language === 'PT'; if (pt) await chooseLanguage(page.context(), 'PT'); const wallet = createTestWallet(); await signedIn(page, wallet); await installJourneyWallet(page, [wallet], { chain: '0x2105' }); await portfolio(page, wallet);
  await page.goto(allocationLinkPath({ op: 'PREPARE', target: [{ coin: 'BTC', bps: 5_000 }, { coin: 'ETH', bps: 5_000 }] })!); await expect(log(page)).toContainText(pt ? 'Sua carteira e a alocação 1' : 'Your portfolio and allocation 1'); await expect(log(page).getByRole('button', { name: /^Ethereum: ETH → WBTC/ })).toBeVisible();
  expect(new URL(page.url()).hash).toBe(''); for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 844 }); expect(await fits(page), `${width}px`).toEqual([]); } expect(agent.requests).toEqual([]); expect(await rules(wallet)).toEqual([]); await unasked(page); networkGuard.assertClean();
});

for (const language of ['EN', 'PT'] as const) test(`every card of the chat fits a desktop and a phone, light and dark (${language})`, async ({ page, agent, networkGuard }) => {
  test.setTimeout(90_000); const pt = language === 'PT';
  if (pt) await chooseLanguage(page.context(), 'PT');
  await open(page, [{ label: 'Bruno', address: BRUNO, ecosystem: 'EVM' }, { label: 'Marina', address: MARINA, ecosystem: 'SOLANA' }]);
  agent.calls([call('manage_recipients', { op: 'LIST' }), call('manage_recipients', { op: 'REMOVE', ref: '[#1]' }), propose([price('ETH', 'LT', '3000'), price('BTC', 'GT', '120000')]), call('manage_guardians', { op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.4' }] }] })]);
  await say(page, pt ? 'mostra meus contatos, tira a Marina, me avisa se o ETH cair abaixo de 3000 ou o BTC passar de 120000, e cuida dos meus empréstimos abaixo de 1.4' : 'show my contacts, drop Marina, warn me if ETH is under 3000 or BTC over 120000, and watch my loans under 1.4');
  await expect(card(page, pt ? 'Remover contato' : 'Remove contact')).toBeVisible(); await expect(card(page, PROPOSAL)).toHaveCount(2);
  await expect(button(log(page), pt ? 'Criar automação' : 'Create automation').first()).toBeEnabled();
  await button(log(page), pt ? 'Criar automação' : 'Create automation').first().click(); await expect(log(page)).toContainText(pt ? 'Automação criada' : 'Automation created');
  agent.calls([call('manage_automations', { op: 'PAUSE', target: { asset: 'ETH' } })]); await say(page, pt ? 'pausa o alerta do ETH' : 'pause the ETH alert');
  await expect(button(card(page, pt ? 'Suas automações' : 'Your automations'), pt ? 'Pausar' : 'Pause')).toBeEnabled();
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 }); await chooseTheme(page, theme);
    for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 844 }); expect(await fits(page), `${theme} at ${width}px`).toEqual([]); }
  }
  networkGuard.assertClean();
});

test('KAN-109: two Aave deposits on two networks stay both, and "keep both and simulate" starts the simulation from the chat, with no Canvas and nothing signed', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page); await balances(page, wallet, ['base', 'ethereum', 'arbitrum-one']);
  const deposit = (network: string) => ({ type: 'SUPPLY', protocol: 'AAVE_V3', network, asset: 'USDC', amount: '1' });
  agent.calls([call('propose_workflow_steps', { language: 'PT', actions: [deposit('BASE')] })]); await say(page, 'deposita 1 USDC na Aave V3 na Base');
  agent.calls([call('propose_workflow_steps', { language: 'PT', actions: [deposit('ETHEREUM')] })]); await say(page, 'e deposita 1 USDC na Aave V3 na Ethereum');
  const plan = page.locator('.copilot-after'); await expect(plan.locator('ol > li')).toHaveCount(2);
  const both = async () => { const ir = JSON.parse(await readWorkflowIr(page)) as SemanticWorkflow; expect(ir.nodes.map(node => [node.actionType, node.chainId])).toEqual([['supply', 'eip155:8453'], ['supply', 'eip155:1']]); };
  await both();
  agent.calls([call('workflow_lifecycle', { step: 'REVIEW' })]); await say(page, 'mantém os dois e simula');
  // The answer is about this plan's own simulation: started here, or why it cannot start. Never an instruction to open the Canvas, and never without one of the two deposits.
  await expect(log(page)).toContainText('Simulando a etapa 1…');
  // This harness has no simulation provider for the pair, so the chat says so and offers it again. What a finished simulation says is `chat-sequence.spec.ts`.
  await expect(log(page)).toContainText('A simulação está indisponível.'); await expect(button(log(page), 'Revisar fluxo').last()).toBeEnabled();
  await expect(log(page)).not.toContainText(/abra o canvas|no canvas/i); await both(); await expect(plan.locator('ol > li')).toHaveCount(2);
  await expect(page.locator('[data-canvas="open"]')).toHaveCount(0); await expect(button(plan, 'Simulate workflow')).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('kan-109.png') }); await unasked(page); networkGuard.assertClean();
});

test('KAN-110: a new conversation carries no card of an automation made before it, and the automation stays as it was', async ({ page, agent, networkGuard }) => {
  const { wallet } = await open(page), proposals = card(page, PROPOSAL);
  agent.calls([propose([price('ETH', 'LT', '3000')])]); await say(page, 'warn me when ETH is under 3000');
  await button(proposals, 'Create automation').click(); await expect(proposals).toContainText('Automation created');
  const before = await rules(wallet); expect(before.map(rule => rule.state)).toEqual(['ACTIVE']);
  const main = page.getByRole('navigation', { name: 'Main', exact: true });
  const empty = async () => {
    await expect(page.getByRole('heading', { level: 1 })).toContainText('want to'); // Home is drawn, so what is missing is missing.
    await expect(log(page)).toHaveCount(0); await expect(page.locator('.copilot-after')).toHaveCount(0); await expect(page.getByRole('region', { name: PROPOSAL })).toHaveCount(0); expect(await steps(page)).toEqual([]);
  };
  // From the conversation that made it, then from the page where it is kept.
  await button(page.locator('body'), 'New conversation').click(); await empty();
  await main.getByRole('link', { name: /^Automations/ }).click(); await expect(page.locator('main#workspace')).toContainText('ETH');
  await button(page.locator('body'), 'New conversation').click(); await empty();
  await page.reload(); await empty();
  expect(await rules(wallet)).toEqual(before);
  await main.getByRole('link', { name: /^Automations/ }).click(); await expect(page.locator('main#workspace')).toContainText('ETH');
  await unasked(page); networkGuard.assertClean();
});

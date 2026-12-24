// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the chat with a model reading it, on the real product: production build, its own database, worker and wallet reads on loopback, and a model whose answers the test wrote
 * (`chat-agent-fixtures.ts`). What is proven is what FloFi does with what a model asks for: in which order it answers, what it writes, what waits for a button, and what leaves the page. Nothing here says
 * what a real model understands. Invented figures, contacts and wallets; nothing is signed, simulated or sent.
 */
import type { Locator, Page } from '@playwright/test';
import { createTestWallet, type TestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { fixtureSnapshot } from '../src/test-utils/portfolio-snapshot-fixture';
import { chooseLanguage } from './app-origin';
import { allowEdits, assertAutomationHarness, query, setPrices } from './automation-fixtures';
import { chooseTheme } from './build-entry-navigation';
import { answered, call, card, contactsOf, expect, fits, lastAnswer, log, say, send, signedIn, test, type AgentCall, type ScriptedAgent } from './chat-agent-fixtures';
import { readWorkflowIr } from './fixtures';
import { installJourneyWallet, walletRequests } from './journey-fixtures';

const MARINA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', BRUNO = '0x3333333333333333333333333333333333333333', BRUNO_NEW = '0x5555555555555555555555555555555555555555';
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
const button = (within: Locator, name: string) => within.getByRole('button', { name, exact: true });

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
  await button(card(page, 'Automation proposal'), 'Create automation').click(); await expect(card(page, 'Automation proposal')).toContainText('Automation created');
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
  const { wallet } = await open(page), proposals = card(page, 'Automation proposal');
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
  await button(draft, 'Create').click(); await expect(log(page)).toContainText('Guardian created.'); expect(await state()).toEqual(['ACTIVE']);
  agent.calls([call('manage_guardians', { op: 'LIST' })]); await say(page, 'which guardians do I have?');
  expect((await lastAnswer(page)).map(part => part.text).join(' ')).toContain('Loan Guardian');
  agent.calls([call('manage_guardians', { op: 'PAUSE', which: { ref: 'SHOWN' } })]); await say(page, 'pause that one');
  const pause = card(page, 'Pause monitoring'); await expect(pause).toContainText('Loan Guardian'); expect(await state()).toEqual(['ACTIVE']);
  await button(pause, 'Pause').click(); await expect(log(page)).toContainText('Paused.'); expect(await state()).toEqual(['PAUSED']); await expect(pause).toHaveCount(0);
  // Neither which Guardians there are nor what they watch is told to the model.
  agent.says('All right.'); await say(page, 'ok'); kept(agent, [/loan guardian/i], 1);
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

test('what the model wrote beside a request stays where it was written, and FloFi\'s own answer comes below it', async ({ page, agent, networkGuard }) => {
  await open(page, [{ label: 'Bruno', address: BRUNO, ecosystem: 'EVM' }]); agent.says('Hello.'); await say(page, 'hi');
  const seen = await watchAnswer(page); agent.turn({ pieces: ['A contact is ', 'a name for ', 'a public address.'], every: 90, calls: [call('manage_recipients', { op: 'LIST' })] });
  await send(page, 'what is a contact, and which do I have?'); await answered(page); await page.waitForTimeout(300);
  const written = (await seen()).filter(frame => frame.text !== 'Hello.' && !WAITING.test(frame.text));
  expect((await lastAnswer(page)).map(part => part.text)).toEqual(['A contact is a name for a public address.', 'You have 1 saved contact.', expect.stringMatching(/^1? ?Bruno/)]);
  for (const [at, frame] of written.entries()) if (at) expect(frame.text.startsWith(written[at - 1]!.text), `${written[at - 1]!.text}\n---\n${frame.text}`).toBe(true);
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

for (const language of ['EN', 'PT'] as const) test(`every card of the chat fits a desktop and a phone, light and dark (${language})`, async ({ page, agent, networkGuard }) => {
  test.setTimeout(90_000); const pt = language === 'PT';
  if (pt) await chooseLanguage(page.context(), 'PT');
  await open(page, [{ label: 'Bruno', address: BRUNO, ecosystem: 'EVM' }, { label: 'Marina', address: MARINA, ecosystem: 'SOLANA' }]);
  agent.calls([call('manage_recipients', { op: 'LIST' }), call('manage_recipients', { op: 'REMOVE', ref: '[#1]' }), propose([price('ETH', 'LT', '3000'), price('BTC', 'GT', '120000')]), call('manage_guardians', { op: 'CREATE', guardians: [{ type: 'LENDING', conditions: [{ metric: 'HEALTH_FACTOR', comparison: 'LT', threshold: '1.4' }] }] })]);
  await say(page, pt ? 'mostra meus contatos, tira a Marina, me avisa se o ETH cair abaixo de 3000 ou o BTC passar de 120000, e cuida dos meus empréstimos abaixo de 1.4' : 'show my contacts, drop Marina, warn me if ETH is under 3000 or BTC over 120000, and watch my loans under 1.4');
  await expect(card(page, pt ? 'Remover contato' : 'Remove contact')).toBeVisible(); await expect(card(page, pt ? 'Proposta de automação' : 'Automation proposal')).toHaveCount(2);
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

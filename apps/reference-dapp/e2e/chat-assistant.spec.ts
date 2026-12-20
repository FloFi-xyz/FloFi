// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-BRIDGE-LIVE-FIX-003 — the FloFi Assistant and native ETH in the chat. The header is the official FloFi symbol + "FloFi Assistant", the
 * welcome is one short paragraph (EN/PT-BR), the assistant's messages carry the FloFi symbol and the owner's a person icon, and the chat never
 * overflows at 1920/1440/1280/1024/390/375 px. Native ETH named in the chat is authored as the network's native ETH (IR `nativeId`), never WETH;
 * ETH → WETH is a WETH9 wrap; a missing network is asked for. Runs on the execution-continuity loopback runtime (MOCKED, nothing is sent).
 */
import type { Page } from '@playwright/test';
import { test, expect, readWorkflowIr } from './fixtures';
import { openBuilder, showMobilePane, ROLLBACK_SHELL, expectNoSidewaysScroll } from './build-entry-navigation';
import { chooseLanguage } from './app-origin';

type IrNode = { inputs: { name: string; value: { asset?: unknown } }[]; adapterConstraints: { protocols: string[] }; userConstraints: { kind: string }[] };
const workflowIr = async (page: Page) => JSON.parse(await readWorkflowIr(page)) as { nodes: IrNode[] };

test.skip(process.env.FLOFI_SWAP_EXECUTION_E2E !== 'MOCKED_LOOPBACK_ONLY', 'Requires the opt-in loopback execution harness profile');
test.setTimeout(120_000);
const chat = (page: Page) => page.locator('.chat-messages[role="log"]');
const flofi = (page: Page) => chat(page).locator('.message:not(.you):not(.conversation-execution-message)').last();
async function say(page: Page, text: string) {
  await page.locator('#mock-prompt').fill(text);
  await page.locator('.chat-form button[type=submit]').click();
}
// This profile has no Copilot model, so the chat shows the command-only variant of the welcome (the model variant's exact EN/PT-BR copy is pinned
// by the unit suite): the same greeting and closing sentence, one short paragraph.
const WELCOME = { EN: [/^Hi FloFier! /, 'Then simulate, review, and execute with your wallet.'], PT: [/^Olá, FloFier! /, 'Depois simule, revise e execute com sua carteira.'] } as const;

const VIEWPORTS = [[1920, 1080], [1440, 1000], [1280, 900], [1024, 800], [390, 844], [375, 812]] as const;
for (const [width, height] of VIEWPORTS) for (const language of width === 1440 || width === 390 ? ['EN', 'PT'] as const : ['EN'] as const) {
  test(`FloFi Assistant at ${width}px (${language}): official symbol + title, short welcome, avatars, no overflow`, async ({ page }, testInfo) => {
    // P0 hotfix (locale contract): the language cookie is authoritative (storage alone no longer overrides the suite's English cookie).
    if (language === 'PT') await chooseLanguage(page.context(), 'PT');
    await page.setViewportSize({ width, height });
    await openBuilder(page);
    // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (E11, A10, intentional): on a phone the Assistant is the Conversation pane (the Plan is shown first).
    await showMobilePane(page, 'conversation');
    const assistant = page.locator('aside.copilot');
    const title = assistant.locator('.copilot-head .assistant-title');
    if (ROLLBACK_SHELL) {
      // P0 PT-BR copy: the panel's title is translated too ("Assistente FloFi").
      await expect(title).toHaveText(language === 'PT' ? 'Assistente FloFi' : 'FloFi Assistant');
      await expect(title.locator('img[src="/brand/flofi-symbol-light.svg"]')).toBeVisible();
      // One symbol per avatar: the light theme hides the dark artwork (the header's and every message avatar's).
      await expect(assistant.locator('.flofi-avatar img[src="/brand/flofi-symbol-dark.svg"]').first()).toBeHidden();
    } else {
      // V2 draws no title bar over the conversation (the plan's name heads the column): the Assistant keeps its translated name for
      // assistive technology, and each of its messages is headed by the FloFi name instead of an avatar.
      await expect(page.getByRole('complementary', { name: language === 'PT' ? 'Assistente FloFi' : 'FloFi Assistant', exact: true })).toHaveCount(1);
      await expect(title).toBeHidden();
    }
    await expect(assistant).not.toContainText('ASSISTANT');
    const welcome = chat(page).locator('.message').first().locator('p');
    await expect(welcome).toHaveText(WELCOME[language][0]); await expect(welcome).toContainText(WELCOME[language][1]);
    expect((await welcome.innerText()).length).toBeLessThan(200);
    if (ROLLBACK_SHELL) await expect(chat(page).locator('.chat-row-flofi').first().locator('.flofi-avatar img').first()).toBeVisible();
    await say(page, 'swap 10 USDC to WETH on Base Sepolia slippage 100 bps');
    await expect(flofi(page)).toContainText(language === 'PT' ? /adicionad/i : 'Swap added to your workflow');
    const you = chat(page).locator('.chat-row-you').last();
    if (ROLLBACK_SHELL) {
      await expect(you.locator('.user-avatar svg')).toBeVisible();
      await expect(chat(page).locator('.chat-row-flofi').last().locator('.flofi-avatar')).toBeVisible();
      // The avatar sits beside its own bubble (same row), never over it; the owner's row is on the right.
      const [bubble, avatar] = [await you.locator('.message.you').boundingBox(), await you.locator('.user-avatar').boundingBox()];
      expect(avatar!.x).toBeGreaterThanOrEqual(bubble!.x + bubble!.width - 1);
      // No horizontal page overflow; the header and its symbol are fully inside the assistant panel.
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      const [panel, head] = [await assistant.boundingBox(), await title.boundingBox()];
      expect(head!.x).toBeGreaterThanOrEqual(panel!.x); expect(head!.x + head!.width).toBeLessThanOrEqual(panel!.x + panel!.width + 0.5);
    } else {
      // The owner's bubble is on the right of the conversation, FloFi's message on the left, both inside the panel; nothing scrolls sideways.
      const [panel, mine, theirs] = [await assistant.boundingBox(), await you.locator('.message.you').boundingBox(), await chat(page).locator('.chat-row-flofi .message').last().boundingBox()];
      expect(mine!.x + mine!.width).toBeLessThanOrEqual(panel!.x + panel!.width + 0.5); expect(theirs!.x).toBeGreaterThanOrEqual(panel!.x);
      expect(mine!.x + mine!.width / 2).toBeGreaterThan(panel!.x + panel!.width / 2);
      expect(theirs!.x).toBeLessThan(mine!.x);
      await expectNoSidewaysScroll(page, you.locator('.message.you'));
    }
    await assistant.scrollIntoViewIfNeeded();
    await assistant.screenshot({ path: testInfo.outputPath(`flofi-assistant-${width}-${language}.png`) });
  });
}

test('native ETH in chat: a native-ETH swap and a WETH9 wrap on Base, a missing network asked for, test networks refused', async ({ page }) => {
  await openBuilder(page);
  await say(page, 'Swap 0.001 ETH to USDC on Base');
  await expect(flofi(page)).toContainText('Swap added to your workflow: 0.001 ETH');
  let ir = await workflowIr(page);
  let swap = ir.nodes.at(-1)!;
  expect(swap.inputs.find(input => input.name === 'amount-in')!.value.asset).toEqual({ chainId: 'eip155:8453', nativeId: 'ETH', decimals: 18 });
  expect(JSON.stringify(swap)).not.toContain('0x4200000000000000000000000000000000000006');
  await say(page, 'Wrap 0.01 ETH to WETH on Base');
  await expect(flofi(page)).toContainText('WETH9');
  ir = await workflowIr(page); swap = ir.nodes.at(-1)!;
  expect(swap.adapterConstraints.protocols).toEqual(['weth9']);
  expect(swap.userConstraints.map(constraint => constraint.kind)).toEqual(['MAXIMUM_INPUT']);
  const nodes = ir.nodes.length;
  await say(page, 'Wrap 0.01 ETH to WETH');
  await expect(chat(page).locator('.message').last()).toContainText('On which network should FloFi wrap or unwrap?');
  await say(page, 'swap 0.01 ETH to USDC on Base Sepolia slippage 50 bps');
  await expect(chat(page).locator('.message').last()).toContainText('On this network FloFi has no native ETH swap');
  expect((await workflowIr(page)).nodes).toHaveLength(nodes);
});

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the chat with a model reading it, in a browser. Two of the product's own HTTP boundaries are answered by the test and nothing inside the product is replaced:
 *
 *   GET  /api/app/reads?read=copilot   says that a model answers and that the agent is on (a browser suite never has a provider key)
 *   POST /api/copilot/agent            goes to a server of the test process, which runs FloFi's own turn (`server/copilot-agent.ts`) over a provider whose rounds the test wrote
 *
 * So the request of the page is read by the code that reads it in production, every call is read by the reader the server uses, and the answer comes back as a real stream. What a real model understands is
 * measured by the real-model evaluation, never here. Loopback only: no provider, key or network.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Locator, Page } from '@playwright/test';
import { createDatabase } from '@defi-workflow-engine/cloud-runtime';
import type { TestWallet } from '../../../packages/reference-reconciler/test/test-wallet';
import { createAccountStore } from '../src/accounts/account-store';
import { ACCOUNT_SESSION_COOKIE, sealAccountSession } from '../src/accounts/account-session';
import { createRecipientStore } from '../src/accounts/recipient-store';
import { setActiveNetworkScope } from '../src/domain/network-scope';
import type { CopilotToolkit } from '../src/platform/copilot-tools';
import { runCopilotAgent } from '../src/server/copilot-agent';
import { CopilotServiceError, type CopilotHttpResponse } from '../src/server/copilot-service';
import { answeredProductTour, APP_ORIGIN } from './app-origin';
import { expect, test as guarded } from './fixtures';

export type AgentCall = { readonly name: string; readonly args: Readonly<Record<string, unknown>> };
/** One answer of the provider: its words (`pieces`: as they arrive, `every` ms apart), the tools it calls, or the way it fails. */
export type AgentRound = { readonly text?: string; readonly pieces?: readonly string[]; readonly every?: number; readonly calls?: readonly AgentCall[] } | { readonly fails: string };
export type SentRequest = { readonly version: string; readonly messages: readonly { readonly role: string; readonly text: string }[] };
export const call = (name: string, args: Readonly<Record<string, unknown>> = {}): AgentCall => ({ name, args });

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const usage = { input_tokens: 1, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 } };
const response = (text: string, calls: readonly AgentCall[]): CopilotHttpResponse => ({ status: 200, body: JSON.stringify({ id: 'r', status: 'completed', model: 'scripted', usage, output: [
  ...text ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] : [],
  ...calls.map(({ name, args }, index) => ({ type: 'function_call', id: `fc_${index}`, call_id: `call_${index}`, name, arguments: JSON.stringify(args) }))] }) });

/** The model of one test. A turn is what one message of the person makes the provider answer, round by round. */
export class ScriptedAgent {
  /** Every body the page sent to the agent endpoint, byte for byte. */
  readonly bodies: string[] = [];
  /** What each turn answered, as the page received it. */
  readonly results: unknown[] = [];
  /** What went wrong with the script itself: a turn nobody wrote, or a round left over. */
  readonly problems: string[] = [];
  /** The reads the turn has beside what FloFi does itself; none unless a test brings its own. */
  toolkit: CopilotToolkit | null = null;
  private readonly turns: AgentRound[][] = [];
  private server: Server | null = null;
  turn(...rounds: readonly AgentRound[]): void { this.turns.push([...rounds]); }
  /** One round that calls these tools, with the words beside them. */
  calls(calls: readonly AgentCall[], text = ''): void { this.turn({ calls, ...text ? { text } : {} }); }
  says(text: string): void { this.turn({ text }); }
  get requests(): SentRequest[] { return this.bodies.map(body => (JSON.parse(body) as { request: SentRequest }).request); }
  async start(page: Page): Promise<void> {
    this.server = createServer(async (request, reply) => {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      this.bodies.push(body);
      const rounds = this.turns.shift(), stopped = new AbortController();
      reply.on('close', () => stopped.abort());
      reply.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
      const line = (value: unknown) => { if (!reply.destroyed) reply.write(`${JSON.stringify(value)}\n`); };
      if (!rounds) { this.problems.push(`no turn was written for: ${body.slice(-400)}`); line({ type: 'result', result: { ok: false, code: 'COPILOT_UNAVAILABLE' } }); reply.end(); return; }
      const result = await runCopilotAgent((JSON.parse(body) as { request: unknown }).request, { settings: { model: 'scripted', temperature: null, maxOutputTokens: 1024, reasoningEffort: null }, surface: 'WEB', toolkit: this.toolkit, signal: stopped.signal, onEvent: line,
        transport: async ({ onText }) => {
          const round = rounds.shift();
          if (!round) { this.problems.push('the turn asked for a round nobody wrote'); throw new CopilotServiceError('COPILOT_UPSTREAM_UNAVAILABLE'); }
          if ('fails' in round) throw new CopilotServiceError(round.fails);
          for (const piece of round.pieces ?? []) { onText?.(piece); await wait(round.every ?? 40); }
          return response(round.text ?? round.pieces?.join('') ?? '', round.calls ?? []);
        } });
      if (rounds.length) this.problems.push(`${rounds.length} round(s) were never asked for`);
      this.results.push(result); line({ type: 'result', result }); reply.end();
    });
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/`;
    await page.route('**/api/app/reads?read=copilot', route => route.fulfill({ json: { ok: true, value: { mode: 'live', agent: true } } }));
    // The same request, its bytes and its stream: only who answers changes.
    await page.route('**/api/copilot/agent', route => route.continue({ url }));
  }
  async stop(): Promise<void> { this.server?.closeAllConnections(); await new Promise(resolve => this.server ? this.server.close(resolve) : resolve(null)); }
}
export const test = guarded.extend<{ agent: ScriptedAgent }>({
  agent: async ({ page }, use) => {
    // The server's own readers run in this process: they read in the scope of the product this suite serves.
    setActiveNetworkScope('PUBLIC_MAINNET');
    const agent = new ScriptedAgent();
    await agent.start(page);
    try { await use(agent); expect(agent.problems).toEqual([]); } finally { await agent.stop(); setActiveNetworkScope(null); }
  },
});
export { expect };

type Contact = { readonly label: string; readonly address: string; readonly ecosystem: 'EVM' | 'SOLANA' };
async function database<T>(use: (db: ReturnType<typeof createDatabase>) => Promise<T>): Promise<T> {
  const db = createDatabase({ connectionString: process.env.FLOFI_E2E_DATABASE_URL!, maxConnections: 1 });
  try { return await use(db); } finally { await db.close(); }
}
/** A FloFi account that holds this wallet and these contacts, signed in as an email sign-in leaves it (the stores and the seal of the session are the product's). Answers the account's id. */
export const signedIn = (page: Page, wallet: TestWallet, contacts: readonly Contact[] = []): Promise<string> => database(async db => {
  const store = createAccountStore(db, 'default'), session = await store.signIn({ kind: 'email', subject: `chat-agent-${wallet.address.slice(2, 14).toLowerCase()}@flofi-e2e.test`, label: null });
  await store.setOnboarding(session.accountId, 'completed');
  await store.saveWallet(session.accountId, { ecosystem: 'evm', address: wallet.address, origin: 'external', provider: 'io.metamask', providerName: 'MetaMask', providerResource: null, label: 'Main wallet' });
  for (const contact of contacts) await createRecipientStore(db, 'default').create(session.accountId, contact);
  await page.context().addCookies([{ name: ACCOUNT_SESSION_COOKIE, url: APP_ORIGIN, httpOnly: true, sameSite: 'Lax', value: sealAccountSession({ FLOFI_SESSION_SECRET: process.env.FLOFI_E2E_SESSION_SECRET! }, session, new URL(APP_ORIGIN).host, new Date()) }]);
  await answeredProductTour(page.context());
  return session.accountId;
});
/** The contacts the account has now, as its own store reads them. */
export const contactsOf = (accountId: string): Promise<Contact[]> => database(async db => (await createRecipientStore(db, 'default').list(accountId)).map(({ label, address, ecosystem }) => ({ label, address, ecosystem: ecosystem as Contact['ecosystem'] })));

// ── The conversation on screen ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export const log = (page: Page): Locator => page.getByRole('log', { name: /^(Conversation|Conversa)$/ });
const theirs = (page: Page) => log(page).locator('.chat-row-you');
/** Sends a message, from the start page or the conversation, as a person does. */
export async function send(page: Page, text: string): Promise<void> {
  const prompt = page.locator('#mock-prompt'), start = page.locator('main#workspace[data-ready] textarea'), before = await theirs(page).count();
  await prompt.or(start).first().waitFor();
  const field = await prompt.count() ? prompt : start;
  await field.fill(text); await field.press('Enter');
  await expect(theirs(page)).toHaveCount(before + 1, { timeout: 20_000 });
}
/** Everything the message brought is on screen: the composer takes another one. */
export const answered = (page: Page): Promise<void> => expect(page.locator('.chat-form .chat-send')).not.toHaveAttribute('aria-busy', 'true', { timeout: 20_000 });
export async function say(page: Page, text: string): Promise<void> { await send(page, text); await answered(page); }
/** What came after the person's last message, in the order it is drawn: FloFi's messages and the cards, each by its first line. */
export const lastAnswer = (page: Page): Promise<{ readonly card: boolean; readonly text: string }[]> => log(page).evaluate(element => {
  const parts = [...element.children], from = parts.findLastIndex(part => part.classList.contains('chat-row-you'));
  return parts.slice(from + 1).filter(part => !part.classList.contains('copilot-after')).map(part => ({ card: part.tagName === 'SECTION', text: (part as HTMLElement).innerText.replace(/^(FLOFI COPILOT · AI|FLOFI)\n/, '').replace(/\s+/g, ' ').trim() }));
});
export const card = (page: Page, name: string | RegExp): Locator => log(page).getByRole('region', { name, ...typeof name === 'string' ? { exact: true } : {} });
/** Nothing of the conversation is wider than what shows it, nor is the page. */
export const fits = (page: Page): Promise<string[]> => log(page).evaluate(element => { const right = Math.min(innerWidth, element.getBoundingClientRect().right) + 1;
  return [...document.documentElement.scrollWidth > innerWidth ? ['the page'] : [], ...element.scrollWidth > element.clientWidth + 1 ? ['the conversation'] : [],
    ...[...element.querySelectorAll('*')].filter(node => { const box = node.getBoundingClientRect(); return box.width > 1 && box.right > right && !node.closest('.sr-only'); }).map(node => `${node.tagName.toLowerCase()}.${String(node.className)}`)]; });

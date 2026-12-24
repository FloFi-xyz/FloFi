// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIFIED-COPILOT-001: the platform guide points only to real FloFi screens and never applies a change on a chat channel or MCP. */
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchPlatformTopic, platformAnswer, platformGuide, PLATFORM_PATHS, PLATFORM_TOPICS } from './platform-guide';
import { secondaryWorkspaceRoute } from '../secondary-workspaces';
import { dashboardRoute } from '../../lib/dashboard/routes';

const APP = new URL('../../app/', import.meta.url);
describe('platform guide', () => {
  it('links only to pages that exist in the app router', () => {
    for (const [key, path] of Object.entries(PLATFORM_PATHS)) {
      const routed = path === '/app' || path === '/connections' || secondaryWorkspaceRoute(path) !== null || dashboardRoute(path) !== null;
      expect([key, routed]).toEqual([key, true]);
      const page = new URL(`(product)${path}/page.tsx`, APP);
      expect([path, existsSync(page)]).toEqual([path, true]);
    }
  });
  it('recognizes the owner\'s configuration questions in PT and EN', () => {
    const cases: [string, string][] = [['Como conecto minha Phantom?', 'CONNECT_WALLET'], ['Quero usar minha MetaMask.', 'CONNECT_WALLET'],
      ['Onde vejo minhas automações?', 'AUTOMATIONS'], ['Como revogo uma autorização?', 'AUTHORIZATIONS'], ['Quero salvar uma carteira como favorita.', 'SAVED_WALLETS'],
      ['Como vejo as transações anteriores?', 'HISTORY'], ['Não quero mais receber essas notificações.', 'NOTIFICATIONS'], ['Quais redes vocês suportam?', 'SUPPORTED_NETWORKS'],
      ['how do I connect my wallet?', 'CONNECT_WALLET'], ['where can I see my automations?', 'AUTOMATIONS'], ['how do I delete my account?', 'DELETE_ACCOUNT'],
      ['Quero mudar a configuração dessa automação.', 'AUTOMATIONS'], ['onde ficam meus destinatários salvos?', 'SAVED_RECIPIENTS'],
      // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: where liquidity positions are managed, and the surfaces that cannot (an agent question stays AI_AGENTS).
      ['Can I collect my fees from Telegram?', 'LIQUIDITY_POSITIONS'], ['Posso gerenciar minhas posições de liquidez pelo WhatsApp?', 'LIQUIDITY_POSITIONS'],
      ['how do I manage my liquidity positions?', 'LIQUIDITY_POSITIONS'], ['Can I close my pool position through MCP?', 'LIQUIDITY_POSITIONS'],
      ['Como uso a FloFi pelo ChatGPT?', 'AI_AGENTS']];
    for (const [text, topic] of cases) expect([text, matchPlatformTopic(text)]).toEqual([text, topic]);
    // A position word starts a word ("help" is not "lp", "depositar" is not "posição"): earlier topics keep their questions (flofi-chat review P3).
    expect(matchPlatformTopic('How can Claude help me?')).toBe('AI_AGENTS');
    expect(matchPlatformTopic('How do I get help with Telegram notifications?')).toBe('NOTIFICATIONS');
    expect(matchPlatformTopic('Posso depositar USDC na Aave pelo Telegram?')).not.toBe('LIQUIDITY_POSITIONS');
    expect(matchPlatformTopic('Qual a composição das taxas do agente?')).not.toBe('LIQUIDITY_POSITIONS');
    // Requests are not configuration questions.
    expect(matchPlatformTopic('swap 1 ETH to USDC on Base')).toBeNull();
    // A question about the user's own workflow is answered from its canonical facts (eval Q11), not by FloFi's guide.
    expect(matchPlatformTopic('Which networks does this use?')).toBeNull();
    expect(matchPlatformTopic('quais redes meu fluxo usa?')).toBeNull();
    expect(matchPlatformTopic('which networks are supported?')).toBe('SUPPORTED_NETWORKS');
    expect(matchPlatformTopic('envia 10 USDC para 0x1111111111111111111111111111111111111111')).toBeNull();
    expect(matchPlatformTopic('quero mandar 5 USDC para minha carteira')).toBeNull();
  });
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P10): the signed-in account's own wallet is a wallet too, asked for by its name.
  it('names FloFi Wallet first when asked how to connect a wallet, and recognizes its name, in both languages and on every surface', () => {
    for (const question of ['how do I connect my FloFi Wallet?', 'can I use FloFi Wallet?', 'I want to link my FloFi wallet', 'Como conecto a FloFi Wallet?', 'Quero usar minha FloFi Wallet', 'posso usar a FloFi Wallet?'])
      expect([question, matchPlatformTopic(question)]).toEqual([question, 'CONNECT_WALLET']);
    expect(matchPlatformTopic('envia 5 USDC para minha FloFi Wallet')).toBeNull();
    for (const surface of ['WEB', 'TELEGRAM', 'WHATSAPP', 'MCP'] as const) {
      expect(platformAnswer('CONNECT_WALLET', 'EN', surface).text).toMatch(/^Use Connect wallet in FloFi and choose your wallet: FloFi Wallet \(yours when you sign in to a FloFi account\), Phantom \(Solana or EVM\), MetaMask, /);
      expect(platformAnswer('CONNECT_WALLET', 'PT', surface).text).toMatch(/^Use Conectar carteira na FloFi e escolha sua carteira: FloFi Wallet \(a sua, quando você entra em uma conta FloFi\), Phantom \(Solana ou EVM\), MetaMask, /);
    }
  });
  // BUILD-FLOFI-AI-ORCHESTRATION-001: the agent of the web chat has the tools; nothing else that reads this guide does.
  it('says what can be asked in the web chat, only there and only with its assistant', () => {
    for (const topic of ['SAVED_RECIPIENTS', 'SAVED_WALLETS', 'WORKFLOW_SAVING', 'NOTIFICATIONS', 'ACCOUNT_SETTINGS', 'AUTOMATIONS', 'HISTORY', 'CONNECT_WALLET'] as const) for (const [language, asks] of [['EN', /You can also ask here/], ['PT', /Você também pode (?:pedir|perguntar) aqui/]] as const) {
      const page = platformAnswer(topic, language, 'WEB', false).text, chat = platformAnswer(topic, language, 'WEB').text;
      expect(chat.startsWith(`${page} `), topic).toBe(true); expect(chat.slice(page.length)).toMatch(asks); expect(chat).not.toContain('—');
      // The Automations page of the web app also takes a request of the chat beside it, with its assistant or without. No other surface shows or changes a saved automation.
      const elsewhere = topic === 'AUTOMATIONS' ? page.slice(0, page.search(asks) - 1) : page;
      for (const surface of ['TELEGRAM', 'WHATSAPP', 'MCP'] as const) expect(platformAnswer(topic, language, surface).text, `${topic} ${surface}`).toBe(elsewhere);
    }
    for (const language of ['EN', 'PT'] as const) { expect(platformAnswer('AUTOMATIONS', language, 'MCP').text).not.toMatch(/ask here|pedir aqui/); expect(platformAnswer('AUTOMATIONS', language, 'WEB', false).text).toMatch(/"(?:pause it|pausa essa)"/); }
    // Keys, sign-in and the account's end stay on their pages.
    for (const topic of ['DELETE_ACCOUNT', 'PRIVACY_SECURITY', 'AUTHORIZATIONS'] as const) expect(platformAnswer(topic, 'EN', 'WEB').text).toBe(platformAnswer(topic, 'EN', 'WEB', false).text);
  });
  it('never applies a change outside the web app, and every answer is complete in both languages', () => {
    for (const topic of PLATFORM_TOPICS) for (const language of ['EN', 'PT'] as const) {
      const answer = platformAnswer(topic, language, 'TELEGRAM');
      expect(answer.modes).not.toContain('APPLY_CHANGE');
      expect(answer.text.length).toBeGreaterThan(60);
      if (answer.link) expect(Object.values(PLATFORM_PATHS)).toContain(answer.link.path);
    }
    expect(platformGuide('EN').every(entry => !entry.modes.includes('APPLY_CHANGE') && !entry.modes.includes('PREPARE_CHANGE'))).toBe(true);
    expect(platformAnswer('SAVED_RECIPIENTS', 'PT', 'WEB').modes).toContain('APPLY_CHANGE');
    expect(platformAnswer('SUPPORTED_NETWORKS', 'EN').text).toMatch(/Base/);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001: the notification of an expression rule fits the chat that carries it, with everything its owner is asked to do. Every value is invented. */
import { describe, expect, it } from 'vitest';
import { renderSendMessage, TELEGRAM_LIMITS } from '../channels/telegram/render.ts';
import { NOTIFICATION_MAX, notificationReply } from './copy.ts';
import { evaluateExpression, expressionEvidence, expressionText, predicatesOf, readExpression, type ConditionNode, type Expression } from './expression.ts';
import { all, expression, held, price, read } from './expression.test-harness.ts';
import type { OccurrenceRecord, RuleRecord } from './store.ts';

const NOW = new Date('2026-10-08T10:00:00.000Z'), OWNER = { namespace: 'eip155', address: '0x' + 'a1'.repeat(20) } as const;
const swap = { action: 'swap', network: 'base', inputAsset: 'USDC', outputAsset: 'WETH', amount: '123456789.123456', slippageBps: 50 };
const best = (n: number) => ({ kind: 'BEST_EXECUTABLE' as const, asset: 'USDCUSDCUSDCUSDC', networks: ['arbitrum-one', 'base', 'ethereum', 'robinhood', 'solana'], except: `defillama:${String(n).padStart(8, '0')}-c668-4682-b9f9-296708a3dd90` });
/** Comparisons of two best markets each: the longest words a condition has. */
const compared = (i: number) => ({ op: 'IS', id: `p${i}`, metric: 'APY_DIFFERENCE', subject: best(i), right: best(i + 20), comparison: 'LT', value: '-99999.1234' } as const);
const long = (n: number): Expression => expression(all('g', ...Array.from({ length: n }, (_, i): ConditionNode => i < 7 ? held(`s${i}`, 10_079, compared(i)) : compared(i))), 1_439);
/** The longest text the limits admit: every comparison and every time window there is room for. */
const LONGEST = expression(all('g', ...Array.from({ length: 8 }, (_, i) => compared(i)), ...Array.from({ length: 7 }, (_, i) => ({ op: 'DURING' as const, id: `w${i}`, weekdays: [1, 2, 3, 4, 5, 6], from: '22:00', to: '06:00' }))));
function notified(language: 'EN' | 'PT', condition: Expression) {
  const parsed = readExpression(condition);
  if (!parsed.ok) throw new Error(parsed.code);
  const readings = new Map(predicatesOf(parsed.expression.root).map(p => [p.id, read('-99999.9999')]));
  const observation = expressionEvidence(parsed.expression, evaluateExpression(parsed.expression, readings, { now: NOW.getTime(), timezone: 'UTC' }), readings, NOW);
  const rule = { name: 'n'.repeat(80), timezone: 'America/Argentina/ComodRivadavia', owner: OWNER, definition: { condition: null, expression: parsed.expression } } as unknown as RuleRecord;
  const reply = notificationReply(language, rule, { kind: 'PRICE', observation, strategy: swap } as unknown as OccurrenceRecord);
  return { reply, lines: reply.text.split('\n'), whole: expressionText(parsed.expression, language, rule.timezone) };
}

describe('the notification of a long condition', () => {
  for (const [language, ending, more, cut] of [['EN', [/^Wallet: EVM 0xa1a1…a1a1 · Network: Base$/, /^Prepare 123456789\.123456 USDC → WETH on Base \(REAL FUNDS\)\?$/, /^Nothing is authorized: .*your own wallet\.$/], /^• and (\d) more in FloFi$/, '… (see the whole condition in FloFi)'],
    ['PT', [/^Carteira: EVM 0xa1a1…a1a1 · Rede: Base$/, /^Preparar 123456789,123456 USDC → WETH na Base \(FUNDOS REAIS\)\?$/, /^Nada está autorizado: .*sua própria carteira\.$/], /^• e mais (\d) no FloFi$/, '… (veja a condição inteira no FloFi)']] as const) {
    it(`always ends with the wallet, the action and what authorizes it (${language})`, () => {
      for (const [n, condition] of [...Array.from({ length: 7 }, (_, i) => [i + 2, long(i + 2)] as const), [8, LONGEST] as const]) {
        const { reply, lines, whole } = notified(language, condition);
        expect(lines[1]!.endsWith(cut), String(n)).toBe(condition === LONGEST);
        expect(reply.text.length, String(n)).toBeLessThanOrEqual(NOTIFICATION_MAX);
        for (const [i, expected] of ending.entries()) expect(lines.at(i - 3), String(n)).toMatch(expected);
        // Telegram sends it as it is: nothing is left for the channel to cut.
        expect(String(renderSendMessage({ kind: 'TELEGRAM_CHAT', value: '1' } as never, { ...reply, choices: [], link: null } as never).text)).not.toMatch(/…$/);
        expect(TELEGRAM_LIMITS.text).toBeGreaterThan(NOTIFICATION_MAX);
        // Whole words of the condition, or a stated cut; values that do not fit are counted, never dropped in silence.
        const shown = lines.filter(line => line.startsWith('•') && !more.test(line)).length, rest = Number(lines.map(line => more.exec(line)?.[1]).find(Boolean) ?? 0);
        if (lines[1]!.endsWith(cut)) expect(whole.startsWith(lines[1]!.slice(lines[1]!.indexOf(': ') + 2, -cut.length))).toBe(true);
        else expect([lines[1]!.slice(lines[1]!.indexOf(': ') + 2), shown + rest]).toEqual([whole, n]);
      }
    });
  }
  it('a short condition reads as it always did', () => {
    const { lines } = notified('EN', expression(all('g', price('a', 'ETH', 'LT', '3000'), price('b', 'BTC', 'LT', '60000'))));
    expect(lines).toHaveLength(7);
    expect(lines[1]).toBe('Condition: the ETH price is below $3,000 and the BTC price is below $60,000');
  });
});

// BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P03): a repeated operation waits for a signature, and its notice says so.
describe('the notice of a repeated operation', () => {
  const PAYEE = '0x' + 'd4'.repeat(20), pay = { version: 1, action: 'transfer', network: 'base', asset: 'USDC', amount: '25', recipient: PAYEE }, bridge = { version: 1, action: 'bridge', sourceNetwork: 'base', destinationNetwork: 'arbitrum-one', asset: 'USDC', amount: '40', slippageBps: 50 };
  const notice = (strategy: unknown, language: 'EN' | 'PT' = 'EN') => notificationReply(language, { name: 'Rent', timezone: 'UTC', owner: OWNER, definition: { condition: null } } as unknown as RuleRecord, { kind: 'SCHEDULE', observation: null, strategy } as unknown as OccurrenceRecord).text;
  it('says the operation, that it is to be signed and that nothing is authorized, and leaves out where it goes', () => {
    expect(notice(pay)).toMatch(/is due\.\nWallet: EVM 0xa1a1…a1a1\nFor you to review and sign: Send 25 USDC on Base \(REAL FUNDS\)\nNothing is authorized/); expect(notice(pay, 'PT')).toContain('Para você revisar e assinar: Enviar 25 USDC na Base (FUNDOS REAIS)');
    expect(notice(bridge)).toContain('Bridge 40 USDC from Base to Arbitrum One'); expect(notice({ version: 2, steps: [{ ...pay, version: undefined }, { ...bridge, version: undefined }].map(step => JSON.parse(JSON.stringify(step))) })).toContain('1. Send 25 USDC on Base · 2. Bridge 40 USDC');
    for (const text of [notice(pay), notice(pay, 'PT'), notice(bridge)]) expect(text).not.toMatch(/only notifies|só avisa|undefined|d4d4/);
    expect(notice(null)).toContain('This automation only notifies you.');
  });
});

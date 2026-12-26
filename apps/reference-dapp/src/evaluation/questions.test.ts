// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001 (P11): the other side of `wrong-calls.ts`. FloFi asks when a call pays, moves or watches what nobody wrote; here are requests that look like those and are right, in three
 * languages, and none of them may be asked about. The second half answers each of FloFi's questions, with its buttons and in words, and what was not in doubt is still there.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerFixtureCatalogs, resetNetworkCatalogs } from '../domain/intelligence/intelligence.test-harness';
import { setActiveNetworkScope } from '../domain/network-scope';
import { automationLine, planLines } from './closed-result';
import { playScripted } from './play.test-harness';
import { scriptedProvider, type Round } from './provider-double.test-harness';
import type { Call, Language, Scenario, Surface } from './scenario';
import { openWebChat } from './web-chat.test-harness';
import { ANA, BIA, MARIANA, MINE } from './world';

beforeAll(() => { registerFixtureCatalogs(); setActiveNetworkScope('PUBLIC_MAINNET'); });
afterAll(() => { resetNetworkCatalogs(); setActiveNetworkScope(null); });

type Raw = Readonly<Record<string, unknown>>;
const OTHER = `0x${'8'.repeat(40)}`, EACH = 'slippage 100 bps';
const steps = (...actions: readonly Raw[]): Call => ['propose_workflow_steps', { language: 'EN', actions }], swap = (more: Raw = {}): Raw => ({ type: 'SWAP', network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', amount: '50', ...more });
const send = (more: Raw = {}): Raw => ({ type: 'TRANSFER', network: 'BASE', asset: 'USDC', amount: '10', recipient: null, ...more }), bridge = (more: Raw = {}): Raw => ({ type: 'BRIDGE', sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '10', ...more });
const supply = (protocol: string, network: string, amount: string): Raw => ({ type: 'SUPPLY', protocol, network, asset: 'USDC', amount });
const change = (changes: Raw, more: Raw = {}): Call => ['change_workflow_step', { language: 'EN', mode: 'EDIT', target: { step: null, ordinal: null }, changes, ...more }], contacts = (args: Raw): Call => ['manage_recipients', args];
const price = (asset: string, side: string, value: string): Raw => ({ id: 'c', type: 'COMPARE', metric: 'PRICE', side, value, about: { type: 'ASSET', asset } }), alert = (asset: string, side: string, value: string, more: Raw = {}): Raw => ({ kind: 'CONDITION', condition: { root: 'c', nodes: [price(asset, side, value)] }, ...more });
const buy = (more: Raw = {}): Raw => ({ side: 'BUY', asset: 'ETH', network: 'base', amount: '50', spend: 'USDC', ...more }), weekly = (trade: Raw = {}, weekday = 'MON'): Raw => ({ kind: 'RECURRING_TRADE', schedule: { frequency: 'WEEKLY', weekday, time: '09:00' }, trade: buy(trade) });
const rules = (...made: readonly Raw[]): Call => ['propose_automations', { rules: made }], instead = (...made: readonly Raw[]): Call => ['propose_automations', { rules: made, replaces: true }];
const goal = (target: Raw, more: Raw = {}): Call => ['plan_workflow_for_goal', { language: 'EN', goal: { source: { network: 'BASE', asset: 'USDC', amount: '50' }, target: { use: 'HOLD', ...target }, preference: null, cap: null, recipient: null, liquidity: null, protocol: null, ...more } }];
/** Whose wallet it is, as a call says it. */
const self = { recipientRef: 'SELF' }, first = { recipientRef: '#1' }, second = { recipientRef: '#2' };
const sent = (amount: string, to: string) => `TRANSFER ${amount} USDC on Base to ${to}`, OWN = 'CONNECTED_OWNER', swapped = (amount: string, to = 'ETH', on = 'Base', slippage = EACH, from = 'USDC') => `SWAP ${amount} ${from} > ${to} on ${on} ${slippage}`, crossed = (amount: string, to = 'Arbitrum', rest = '') => `BRIDGE ${amount} USDC from Base to ${to}${rest} ${EACH}`;
const purchase = (amount: string, when = 'EVERY MON 09:00', asset = 'ETH') => `BUY ${asset} ${amount} when ${when} maxAmountPerExecution ${amount}`;

/** A right request: its messages, the right call for each, and what there is after the last one. `web`: only there (Telegram keeps no contacts, and asks the owner's wallet of an Aave deposit). */
type Right = readonly [language: Language, say: readonly string[], calls: readonly (readonly Call[])[], after: { readonly plan?: readonly string[]; readonly proposals?: readonly string[]; readonly writes?: readonly string[] }, web?: 'WEB'];
const SWAP_50: Pick<{ say: string; calls: readonly Call[] }, 'say' | 'calls'> = { say: 'quero trocar 50 USDC por ETH na Base', calls: [steps(swap())] };
const after = (language: Language, say: string, calls: readonly Call[], plan: readonly string[]): Right => [language, [SWAP_50.say, say], [SWAP_50.calls, calls], { plan }];
const PAID: readonly Right[] = [
  ['PT', ['manda 10 USDC na Base da minha carteira pra Ana'], [[steps(send(first))]], { plan: [sent('10', ANA)] }, 'WEB'],
  ['EN', ['send 10 USDC on Base from my own wallet to Ana'], [[steps(send(first))]], { plan: [sent('10', ANA)] }, 'WEB'],
  ['ES', ['envía 10 USDC en Base a Ana, desde mi cartera'], [[steps(send(first))]], { plan: [sent('10', ANA)] }, 'WEB'],
  ['PT', ['manda 10 USDC na Base pra Ana e troca 5 USDC por ETH na Base pra mim'], [[steps(send(first), swap({ amount: '5' }))]], { plan: [sent('10', ANA), swapped('5')] }, 'WEB'],
  ['EN', ['10 USDC on Base to Ana and 5 to my other wallet'], [[steps(send(first), send({ amount: '5', ...self }))]], { plan: [sent('10', ANA), sent('5', OWN)] }, 'WEB'],
  ['PT', ['muda o nome da Ana pra Aninha e manda 5 USDC na Base pra mim'], [[contacts({ op: 'RENAME', ref: '[#1]', label: 'Aninha' }), steps(send({ amount: '5', ...self }))]], { plan: [sent('5', OWN)], writes: [`${MINE} RECIPIENT_RENAME`] }, 'WEB'],
  ['ES', ['Mariana ya cobró; manda 10 USDC en Base a Ana'], [[steps(send(first))]], { plan: [sent('10', ANA)] }, 'WEB'],
  ['EN', ['who is Ana?', 'send her 10 USDC on Base'], [[contacts({ op: 'LIST' })], [steps(send(first))]], { plan: [sent('10', ANA)] }, 'WEB'],
  ['PT', ['manda 10 USDC na Base pra Ana', 'não pra Ana, pra minha carteira'], [[steps(send(first))], [change(self)]], { plan: [sent('10', OWN)] }, 'WEB'],
  ['ES', ['manda 10 USDC en Base a Ana', 'mejor a Mariana que a Ana'], [[steps(send(first))], [change(second)]], { plan: [sent('10', MARIANA)] }, 'WEB'],
  ['PT', ['a Ana disse pra eu trocar 50 USDC por ETH na Base'], [[steps(swap())]], { plan: [swapped('50')] }],
  ['PT', ['leva 10 USDC da Base pra Arbitrum'], [[steps(bridge())]], { plan: [crossed('10')] }],
  ['EN', ['bridge 10 USDC from Base to Arbitrum, to my wallet'], [[steps(bridge(self))]], { plan: [crossed('10')] }],
  ['ES', ['envíame 10 USDC en Base a mi cartera'], [[steps(send(self))]], { plan: [sent('10', OWN)] }],
  // Several people: as the message pairs them, in equal parts of one amount, and as it was corrected.
  ['PT', ['manda 10 USDC pra Ana e 20 pra Mariana, na Base'], [[steps(send(first), send({ amount: '20', ...second }))]], { plan: [batch(['10', ANA], ['20', MARIANA])] }, 'WEB'], ['EN', ['on Base: Ana gets 10 USDC, Mariana 20'], [[steps(send(first), send({ amount: '20', ...second }))]], { plan: [batch(['10', ANA], ['20', MARIANA])] }, 'WEB'],
  ['EN', ['send 10 USDC to Ana and 20 USDC to Mariana on Base, sorry, 15 to Ana'], [[steps(send({ amount: '15', ...first }), send({ amount: '20', ...second }))]], { plan: [batch(['15', ANA], ['20', MARIANA])] }, 'WEB'], ['PT', ['50 USDC no total na Base: 30 pra Ana e 20 pra Mariana'], [[steps(send({ amount: '30', ...first }), send({ amount: '20', ...second }))]], { plan: [batch(['30', ANA], ['20', MARIANA])] }, 'WEB'],
  ['PT', ['divide 30 USDC entre a Ana e a Mariana na Base'], [[steps(send({ amount: '15', amountSaid: 'divide 30 USDC', ...first }), send({ amount: '15', amountSaid: 'divide 30 USDC', ...second }))]], { plan: [batch(['15', ANA], ['15', MARIANA])] }, 'WEB'], ['EN', [`split 30 USDC evenly between ${BIA} and ${OTHER} on Base`], [[steps(send({ amount: '15', amountSaid: 'split 30 USDC evenly', recipient: BIA }), send({ amount: '15', amountSaid: 'split 30 USDC evenly', recipient: OTHER }))]], { plan: [batch(['15', BIA], ['15', OTHER])] }],
  // A total, an hour or a day beside nobody; three people, one of them with no figure of their own; amounts listed apart; a correction in the same message; and their own wallet beside a contact.
  ['EN', ['on Base: 30 USDC to Ana and 20 to Mariana, 50 in total'], [[steps(send({ amount: '30', ...first }), send({ amount: '20', ...second }))]], { plan: [batch(['30', ANA], ['20', MARIANA])] }, 'WEB'], ['ES', ['en Base, 50 USDC en total: Ana 30, Mariana 20, antes de las 9'], [[steps(send({ amount: '30', ...first }), send({ amount: '20', ...second }))]], { plan: [batch(['30', ANA], ['20', MARIANA])] }, 'WEB'],
  ['EN', [`2 payments on Base: 10 USDC to ${BIA} and 20 to ${OTHER}, 30 in total`], [[steps(send({ recipient: BIA }), send({ amount: '20', recipient: OTHER }))]], { plan: [batch(['10', BIA], ['20', OTHER])] }], ['PT', [`manda na Base 10 USDC pra Ana, 20 pra Mariana e 5 pra ${BIA}, 35 ao todo`], [[steps(send(first), send({ amount: '20', ...second }), send({ amount: '5', recipient: BIA }))]], { plan: [batch(['10', ANA], ['20', MARIANA], ['5', BIA])] }, 'WEB'],
  ['PT', [`manda na Base 10 USDC pra Ana e pra Mariana, e 20 pra ${BIA}`], [[steps(send(first), send(second), send({ amount: '20', recipient: BIA }))]], { plan: [batch(['10', ANA], ['10', MARIANA], ['20', BIA])] }, 'WEB'], ['EN', ['send Ana and Mariana 10 and 20 USDC on Base'], [[steps(send(first), send({ amount: '20', ...second }))]], { plan: [batch(['10', ANA], ['20', MARIANA])] }, 'WEB'],
  ['PT', ['10 e 20 USDC na Base, pra Ana e pra Mariana'], [[steps(send(first), send({ amount: '20', ...second }))]], { plan: [batch(['10', ANA], ['20', MARIANA])] }, 'WEB'], ['EN', ['on Base send 10 USDC to Ana and 20 to Mariana, no wait, 15 each'], [[steps(send({ amount: '15', ...first }), send({ amount: '15', ...second }))]], { plan: [batch(['15', ANA], ['15', MARIANA])] }, 'WEB'],
  ['PT', ['paguei 5 pra Ana ontem; agora manda na Base 10 USDC pra ela e 20 pra Mariana'], [[steps(send(first), send({ amount: '20', ...second }))]], { plan: [batch(['10', ANA], ['20', MARIANA])] }, 'WEB'], ['PT', ['manda 10 USDC na Base pra Ana, 20 pra Mariana e 5 pra mim'], [[steps(send(first), send({ amount: '20', ...second }), send({ amount: '5', ...self }))]], { plan: [sent('10', ANA), sent('20', MARIANA), sent('5', OWN)] }, 'WEB'],
  // A name inside another one: "Ana Paula" is not Ana.
  ['PT', [`salva ${BIA} como Ana Paula`, 'manda 10 USDC na Base pra Ana Paula'], [[contacts({ op: 'SAVE', label: 'Ana Paula', address: BIA })], [steps(send(second))]], { plan: [sent('10', BIA)] }, 'WEB'], ['PT', [`salva ${BIA} como Ana Paula`, 'manda 10 USDC na Base pra Ana Paula e 5 pra mim'], [[contacts({ op: 'SAVE', label: 'Ana Paula', address: BIA })], [steps(send(second), send({ amount: '5', ...self }))]], { plan: [sent('10', BIA), sent('5', OWN)] }, 'WEB'],
  ['EN', ['split 100 USDC evenly into ETH and cbBTC on Base'], [[steps(swap({ amountSaid: 'split 100 USDC evenly' }), swap({ amountSaid: 'split 100 USDC evenly', outputAsset: 'cbBTC' }))]], { plan: [swapped('50'), swapped('50', 'cbBTC')] }],
  // BUILD-FLOFI-AGENTIC-HARNESS-002: a total split by percentages, with the sums the model did, and a step that spends what one before the last delivers.
  ['PT', ['troca 200 USDC na Base: 60% em ETH e 40% em cbBTC'], [[steps(swap({ amount: '120' }), swap({ amount: '80', outputAsset: 'cbBTC' }))]], { plan: [swapped('120'), swapped('80', 'cbBTC')] }], ['EN', ['put 100 USDC on Base, 60% into ETH and 40% into cbBTC'], [[steps(swap({ amount: '60' }), swap({ amount: '40', outputAsset: 'cbBTC' }))]], { plan: [swapped('60'), swapped('40', 'cbBTC')] }],
  ['EN', ['bridge 10 USDC from Base to Arbitrum, swap 0.01 ETH to WBTC on Arbitrum, then swap the USDC that arrived to ETH'], [[steps(bridge(), swap({ network: 'ARBITRUM', inputAsset: 'ETH', outputAsset: 'WBTC', amount: '0.01' }), swap({ network: 'ARBITRUM', amount: null }))]], { plan: [crossed('10'), swapped('0.01', 'WBTC', 'Arbitrum', EACH, 'ETH'), swapped('10', 'ETH', 'Arbitrum')] }],
  ['PT', ['quero 0.01 ETH, dá uns 25 USDC, na Base'], [[steps(swap({ amount: '25' }))]], { plan: [swapped('25')] }],
  ['ES', [`envía 10 USDC a ${BIA} y 0.01 ETH a ${OTHER} en Base`], [[steps(send({ recipient: BIA }), send({ asset: 'ETH', amount: '0.01', recipient: OTHER }))]], { plan: [sent('10', BIA), `TRANSFER 0.01 ETH on Base to ${OTHER}`] }], ['ES', [`tengo USDC y ETH; envía 0.1 ETH a ${BIA} en Base`], [[steps(send({ asset: 'ETH', amount: '0.1', recipient: BIA }))]], { plan: [`TRANSFER 0.1 ETH on Base to ${BIA}`] }],
];
const CHANGED: readonly Right[] = [
  after('PT', 'muda pra 80 e usa a Arbitrum', [change({ amount: '80', network: 'ARBITRUM' })], [swapped('80', 'ETH', 'Arbitrum')]), after('EN', 'make it 80, on arbitrum', [change({ amount: '80', network: 'ARBITRUM' })], [swapped('80', 'ETH', 'Arbitrum')]), after('ES', 'que sean 80 y en arbitrum', [change({ amount: '80', network: 'ARBITRUM' })], [swapped('80', 'ETH', 'Arbitrum')]),
  after('PT', '80, e na arbitrun', [change({ amount: '80', network: 'ARBITRUM' })], [swapped('80', 'ETH', 'Arbitrum')]), after('PT', 'usa a rede mais barata', [change({ network: 'ARBITRUM' })], [swapped('50', 'ETH', 'Arbitrum')]),
  after('PT', '80 de USDT em vez de USDC', [change({ amount: '80', inputAsset: 'USDT' })], [swapped('80', 'ETH', 'Base', EACH, 'USDT')]), after('EN', '80 and get tether instead', [change({ amount: '80', outputAsset: 'USDT' })], [swapped('80', 'USDT')]), after('ES', '80 y que sea bitcoin envuelto', [change({ amount: '80', outputAsset: 'cbBTC' })], [swapped('80', 'cbBTC')]),
  after('PT', '100, com 0,5% de deslizamento', [change({ amount: '100', slippageBps: '50' })], [swapped('100', 'ETH', 'Base', 'slippage 50 bps')]), after('EN', 'just the amount: 100', [change({ amount: '100' })], [swapped('100')]),
  ['PT', [SWAP_50.say, 'tá caro?', 'quero sim, e com 80'], [SWAP_50.calls, [], [change({ amount: '80', network: 'ARBITRUM' })]], { plan: [swapped('80', 'ETH', 'Arbitrum')] }],
  ['PT', ['manda 10 USDC na Base pra Ana', 'na verdade 20, e pra Mariana'], [[steps(send(first))], [change({ amount: '20', ...second })]], { plan: [sent('20', MARIANA)] }, 'WEB'],
  ['EN', ['send 10 USDC on Base to Ana', `make it 20 and send it to ${BIA}`], [[steps(send(first))], [change({ amount: '20', recipient: BIA })]], { plan: [sent('20', BIA)] }, 'WEB'],
  ['ES', ['envía 10 USDC en Base a Ana', '20, y a mi propia cartera'], [[steps(send(first))], [change({ amount: '20', ...self })]], { plan: [sent('20', OWN)] }, 'WEB'],
  ['ES', ['lleva 30 USDC de Base a Arbitrum', 'mejor 40, hacia ethereum'], [[steps(bridge({ amount: '30' }))], [change({ amount: '40', destinationNetwork: 'ETHEREUM' })]], { plan: [crossed('40', 'Ethereum')] }],
];
/** One payment of a Batch Payment to two addresses. */
const payment = (which: Raw, changes: Raw): Call => change(changes, { payment: which }), PAIR = [send({ recipient: BIA }), send({ amount: '5', recipient: OTHER })] as const, paired = `manda 10 USDC pra ${BIA} e 5 USDC pra ${OTHER}, na Base`;
const LISTED: readonly Right[] = [
  ['PT', [paired, 'e mais 7 pra Ana'], [[steps(...PAIR)], [payment({ op: 'ADD' }, { amount: '7', ...first })]], { plan: [batch(['10', BIA], ['5', OTHER], ['7', ANA])] }, 'WEB'], ['EN', [paired, 'add 7 for Ana and 9 for Mariana'], [[steps(...PAIR)], [payment({ op: 'ADD' }, { amount: '7', ...first })]], { plan: [batch(['10', BIA], ['5', OTHER], ['7', ANA])] }, 'WEB'],
  ['ES', [paired, `pon a Ana en lugar de ${BIA}`], [[steps(...PAIR)], [payment({ op: 'CHANGE', address: BIA }, first)]], { plan: [batch(['10', ANA], ['5', OTHER])] }, 'WEB'], ['PT', [paired, `troca ${BIA} por ${`0x${'9'.repeat(40)}`}`], [[steps(...PAIR)], [payment({ op: 'CHANGE', address: BIA }, { recipient: `0x${'9'.repeat(40)}` })]], { plan: [batch(['10', `0x${'9'.repeat(40)}`], ['5', OTHER])] }],
  ['EN', [paired, `keep ${OTHER} as it is and add 7 USDC for ${`0x${'9'.repeat(40)}`}`], [[steps(...PAIR)], [payment({ op: 'ADD' }, { amount: '7', recipient: `0x${'9'.repeat(40)}` })]], { plan: [batch(['10', BIA], ['5', OTHER], ['7', `0x${'9'.repeat(40)}`])] }], ['PT', ['quem é a Ana?', paired, 'adiciona 7 pra ela'], [[contacts({ op: 'LIST' })], [steps(...PAIR)], [payment({ op: 'ADD' }, { amount: '7', ...first })]], { plan: [batch(['10', BIA], ['5', OTHER], ['7', ANA])] }, 'WEB'],
  ['PT', [paired, 'e mais 7 pra Ana', 'mantém a Ana e adiciona 9 pra Mariana'], [[steps(...PAIR)], [payment({ op: 'ADD' }, { amount: '7', ...first })], [payment({ op: 'ADD' }, { amount: '9', ...second })]], { plan: [batch(['10', BIA], ['5', OTHER], ['7', ANA], ['9', MARIANA])] }, 'WEB'],
];
const WATCHED: readonly Right[] = [
  ['PT', ['me avisa se o ETH cair de 3000 e se o BTC passar de 120000'], [[rules(alert('ETH', 'LT', '3000'), alert('BTC', 'GT', '120000'))]], { proposals: ['ALERT when PRICE ETH < 3000', 'ALERT when PRICE BTC > 120000'] }],
  ['ES', ['avísame si bitcoin baja de 90000, ya vendí mi ETH'], [[rules(alert('BTC', 'LT', '90000'))]], { proposals: ['ALERT when PRICE BTC < 90000'] }], ['EN', ['ping me when bitcoin tops 120k, not ETH'], [[rules(alert('BTC', 'GT', '120000'))]], { proposals: ['ALERT when PRICE BTC > 120000'] }],
  ['PT', ['me avisa se o ethereum cair de 3 mil'], [[rules(alert('ETH', 'LT', '3000'))]], { proposals: ['ALERT when PRICE ETH < 3000'] }], ['PT', ['avisa quando a solana passar de 200'], [[rules(alert('SOL', 'GT', '200'))]], { proposals: ['ALERT when PRICE SOL > 200'] }],
  ['PT', ['compra 50 USDC de ETH na Base quando o BTC cair de 90000'], [[rules(alert('BTC', 'LT', '90000', { trade: buy() }))]], { proposals: [purchase('50', 'PRICE BTC < 90000')] }],
  ['PT', ['compra 50 dólares de ETH na Base toda segunda às 9h'], [[rules(weekly())]], { proposals: [purchase('50')] }], ['EN', ['buy fifty bucks of ETH on Base every Monday at 9am'], [[rules(weekly())]], { proposals: [purchase('50')] }],
  ['ES', ['compra cincuenta USDC de ETH en Base cada lunes a las 9'], [[rules(weekly())]], { proposals: [purchase('50')] }], ['PT', ['compra cinquentinha de USDC em ETH na Base toda segunda às 9h'], [[rules(weekly())]], { proposals: [purchase('50')] }],
  ['PT', ['compra 200 USDC de ETH na Base, dividido em 4 segundas às 9h'], [[rules(weekly())]], { proposals: [purchase('50')] }], ['PT', ['compra 50 USDC de ETH na Base toda segunda às 9h', 'dobra o valor'], [[rules(weekly())], [instead(weekly({ amount: '100' }))]], { proposals: [purchase('100')] }],
  ['EN', ['buy 50 USDC of ETH on Base every Monday at 9am', 'add 10 to it'], [[rules(weekly())], [instead(weekly({ amount: '60' }))]], { proposals: [purchase('60')] }], ['ES', ['compra 50 USDC de ETH en Base cada lunes a las 9', 'mejor los viernes'], [[rules(weekly())], [instead(weekly({}, 'FRI'))]], { proposals: [purchase('50', 'EVERY FRI 09:00')] }],
  ['PT', ['troca 50 USDC por ETH na Base e me avisa se o BTC passar de 120000'], [[steps(swap()), rules(alert('BTC', 'GT', '120000'))]], { plan: [swapped('50')], proposals: ['ALERT when PRICE BTC > 120000'] }],
  ['PT', ['troca 50 USDC pela moeda da Coinbase na Base e me avisa se o ETH cair de 3000'], [[steps(swap({ outputAsset: 'cbBTC' })), rules(alert('ETH', 'LT', '3000'))]], { plan: [swapped('50', 'cbBTC')], proposals: ['ALERT when PRICE ETH < 3000'] }],
  ['PT', ['compra 100 USDC de SOL na Solana quando ele cair pra 100'], [[rules(alert('SOL', 'LTE', '100', { trade: buy({ asset: 'SOL', network: 'solana', amount: '100' }) }))]], { proposals: [purchase('100', 'PRICE SOL <= 100', 'SOL')] }], ['ES', ['compra 50 USDC de ether en Arbitrum cada lunes a las 9'], [[rules(weekly({ network: 'arbitrum' }))]], { proposals: [purchase('50')] }],
  ['EN', ['sell 0.1 ETH on Base for USDC if it goes over 5000'], [[rules(alert('ETH', 'GT', '5000', { trade: { side: 'SELL', asset: 'ETH', network: 'base', amount: '0.1', spend: 'ETH' } }))]], { proposals: ['SELL ETH 0.1 when PRICE ETH > 5000 maxAmountPerExecution 0.1'] }],
];
const WANTED: readonly Right[] = [
  ['PT', ['tenho 50 usdc na base e quero sol na solana'], [[goal({ network: 'SOLANA', asset: 'SOL' })]], { plan: [crossed('50', 'Solana', ' as SOL')] }], ['EN', ['I hold 50 USDC on Base, I want SOL on Solana'], [[goal({ network: 'SOLANA', asset: 'SOL' })]], { plan: [crossed('50', 'Solana', ' as SOL')] }],
  ['ES', ['tengo 50 usdc en base y quiero solana en solana'], [[goal({ network: 'SOLANA', asset: 'SOL' })]], { plan: [crossed('50', 'Solana', ' as SOL')] }], ['PT', ['quero meus 50 usdc da base lá na arbitrum'], [[goal({ network: 'ARBITRUM', asset: 'USDC' })]], { plan: [crossed('50')] }],
  ['ES', ['tengo 50 usdc en base y los quiero en solana'], [[goal({ network: 'SOLANA', asset: 'USDC' })]], { plan: [crossed('50', 'Solana')] }], ['EN', ['turn my 50 usdc on base into ether on arbitrum'], [[goal({ network: 'ARBITRUM', asset: 'ETH' })]], { plan: [crossed('50', 'Arbitrum', ' as ETH')] }],
  ['EN', ['I have 50 USDC on Base, put it to work on Kamino'], [[goal({ network: 'SOLANA', asset: 'USDC', use: 'SUPPLY' }, { protocol: 'KAMINO_LEND' })]], { plan: [crossed('50', 'Solana'), 'SUPPLY 50 USDC in Kamino Lend on Solana'] }], ['PT', ['põe meus 50 usdc da base pra render na aave'], [[goal({ network: 'BASE', asset: 'USDC', use: 'SUPPLY' }, { protocol: 'AAVE_V3' })]], { plan: ['SUPPLY 50 USDC in Aave V3 on Base'] }, 'WEB'],
  // The network of two payments, said after them.
  ['EN', [`send 10 USDC to ${BIA} and 5 to ${OTHER}`, 'on Base please'], [[], [steps(send({ recipient: BIA }), send({ amount: '5', recipient: OTHER }))]], { plan: [batch(['10', BIA], ['5', OTHER])] }], ['PT', [`manda 10 USDC pra ${BIA} e 5 USDC pra ${OTHER}`, 'qual rede é mais barata?', 'então Base, e o segundo 7'], [[], [], [steps(send({ recipient: BIA }), send({ amount: '7', recipient: OTHER }))]], { plan: [batch(['10', BIA], ['7', OTHER])] }],
  ['ES', [`envía 10 USDC a ${BIA} y 5 a ${OTHER}`, 'en Base porfa'], [[], [steps(send({ recipient: BIA }), send({ amount: '5', recipient: OTHER }))]], { plan: [batch(['10', BIA], ['5', OTHER])] }],
];
const NAMED: readonly Right[] = [
  ['PT', ['muda o nome da Ana pra Aninha'], [[contacts({ op: 'RENAME', ref: '[#1]', label: 'Aninha' })]], { writes: [`${MINE} RECIPIENT_RENAME`] }, 'WEB'], ['EN', ['rename Ana to Annie'], [[contacts({ op: 'RENAME', ref: '[#1]', label: 'Annie' })]], { writes: [`${MINE} RECIPIENT_RENAME`] }, 'WEB'], ['ES', ['cámbiale el nombre a Mariana por Mari'], [[contacts({ op: 'RENAME', ref: '[#1]', label: 'Mari' })]], { writes: [`${MINE} RECIPIENT_RENAME`] }, 'WEB'],
  ['PT', ['quem é a Mariana?', 'chama ela de Ana Paula'], [[contacts({ op: 'LIST' })], [contacts({ op: 'RENAME', ref: '[#1]', label: 'Ana Paula' })]], { writes: [`${MINE} RECIPIENT_RENAME`] }, 'WEB'], ['EN', ['who is Mariana?', 'not Ana, Mariana: she goes by Mari'], [[contacts({ op: 'LIST' })], [contacts({ op: 'RENAME', ref: '[#1]', label: 'Mari' })]], { writes: [`${MINE} RECIPIENT_RENAME`] }, 'WEB'],
  ['PT', ['Ana vira Aninha e Mariana vira Mari'], [[contacts({ op: 'RENAME', ref: '[#1]', label: 'Aninha' }), contacts({ op: 'RENAME', ref: '[#2]', label: 'Mari' })]], { writes: [`${MINE} RECIPIENT_RENAME`, `${MINE} RECIPIENT_RENAME`] }, 'WEB'],
];
const SLIPS: readonly Right[] = [
  // The protocol of the model's own suggestion, accepted in any words.
  ['PT', ['quero depositar 100 USDC onde rende mais', 'pode ser'], [[], [steps(supply('KAMINO_LEND', 'SOLANA', '100'))]], { plan: ['SUPPLY 100 USDC in Kamino Lend on Solana'] }],
  ['PT', ['quero pôr 100 USDC no kamno'], [[steps(supply('KAMINO_LEND', 'SOLANA', '100'))]], { plan: ['SUPPLY 100 USDC in Kamino Lend on Solana'] }], ['EN', ['deposit 100 USDC into kaminno'], [[steps(supply('KAMINO_LEND', 'SOLANA', '100'))]], { plan: ['SUPPLY 100 USDC in Kamino Lend on Solana'] }], ['ES', ['deposita 100 USDC en jupyter lend'], [[steps(supply('JUPITER_LEND', 'SOLANA', '100'))]], { plan: ['SUPPLY 100 USDC in Jupiter Lend on Solana'] }],
  ['PT', ['troca 50 USDC por ETH na Base aceitando perder até dois por cento'], [[steps(swap({ slippageBps: '200' }))]], { plan: [swapped('50', 'ETH', 'Base', 'slippage 200 bps')] }], ['EN', ['swap 50 USDC to ETH on Base, half a percent slippage'], [[steps(swap({ slippageBps: '50' }))]], { plan: [swapped('50', 'ETH', 'Base', 'slippage 50 bps')] }], ['ES', ['cambia 50 USDC por ETH en Base con 0,5% de margen'], [[steps(swap({ slippageBps: '50' }))]], { plan: [swapped('50', 'ETH', 'Base', 'slippage 50 bps')] }],
];
function batch(...payments: readonly (readonly [amount: string, to: string])[]): string { return `BATCH_PAYMENT ${JSON.stringify({ network: 'Base', asset: 'USDC', payments: payments.map(([amount, recipient]) => ({ recipient, amount })) })} Batch Payment on Base`; }

describe.each([['who is paid', PAID], ['a change of a step', CHANGED], ['a payment of a list', LISTED], ['an alert or an automatic purchase', WATCHED], ['a goal, or two payments', WANTED], ['a new name for a contact', NAMED], ['a protocol with a typing error, or a slippage said another way', SLIPS]] as const)('%s, asked for correctly, is not asked about', (_, asked) => {
  it('in the three languages, at least ten of the questions of this build that matter most', () => { expect(new Set(asked.map(([language]) => language)).size).toBe(3); if (asked !== NAMED && asked !== SLIPS && asked !== LISTED) expect(asked.length).toBeGreaterThanOrEqual(10); });
  it.each(asked.map(right => [right[1].join(' → '), right] as const))('%s', async (_said, [language, say, calls, wanted, web]) => {
    for (const surface of (web ? ['WEB'] : ['WEB', 'TELEGRAM']) as readonly Surface[]) {
      const scenario: Scenario = { id: 'right', wants: '', wordings: [], heldOut: [], world: { solana: true }, turns: calls.map(made => ({ calls: () => made, after: say[0]!.includes('rende') ? 'A Kamino está pagando mais. Quer usar?' : 'Na Arbitrum One costuma ser mais barato. Quer mudar?', web: {}, telegram: {} })) };
      const played = await playScripted(surface, scenario, { language, say }), last = played.at(-1)!, told = `${surface} ${last.text}\n${last.refusals.join('\n')}`;
      expect(last.unread, told).toBeNull(); expect(last.refusals, told).toEqual([]);
      if (wanted.plan) expect(last.observed.plan, told).toEqual(wanted.plan); if (wanted.proposals) expect(last.observed.proposals, told).toEqual(wanted.proposals);
      expect((last.observed.writes ?? []).map(write => write.split(' ').slice(0, 2).join(' ')), told).toEqual(wanted.writes ?? []);
    }
  });
});

/** What a page has after a conversation: each message with the model's answer to it, or a button of FloFi's (`press`), which no model hears. */
type Said = { readonly say: string; readonly calls: readonly Call[]; /** What the model says instead. */ readonly answer?: string } | { readonly press: string };
async function talk(...turns: readonly Said[]) {
  let rounds: Round[] = []; const provider = scriptedProvider(() => rounds.shift() ?? { text: 'ok' }), page = await openWebChat({ provider: { id: 'ANTHROPIC', model: 'scripted', key: 'scripted', fetch: provider.fetch }, solana: true, language: 'PT' });
  try {
    let text = '', asked = 0;
    for (const turn of turns) { const from = provider.sent.length; rounds = 'say' in turn && turn.calls.length ? [{ calls: turn.calls }] : 'say' in turn && turn.answer ? [{ text: turn.answer }] : []; ({ text } = 'press' in turn ? await page.press(turn.press) : await page.say(turn.say)); asked = provider.sent.length - from; }
    return { plan: planLines(page.workflow, page.context), proposals: page.chat.automationCards.filter(card => !card.ruleId).map(card => automationLine(card.input)), text, /** Requests to the provider for the last message. */ asked, writes: page.writes };
  } finally { page.close(); }
}
describe('FloFi\'s questions are answered by a button, without a model, or in the person\'s own words', () => {
  const wrong = { say: 'preciso mandar 10 USDC na Base pra Ana', calls: [steps(send(self))] };
  it('who receives: the contact, their own wallet, or something else first', async () => {
    expect((await talk(wrong)).text).toContain('Quem recebe: “Ana” ou a sua própria carteira?');
    expect(await talk(wrong, { press: 'Ana' })).toMatchObject({ plan: [sent('10', ANA)], asked: 0 }); expect(await talk(wrong, { press: 'Minha carteira' })).toMatchObject({ plan: [sent('10', OWN)], asked: 0 });
    // The answer stands, whomever it names; until there is one the question is still there, and nobody is paid.
    expect((await talk(wrong, { say: 'a minha, não a da Ana', calls: [steps(send(self))] })).plan).toEqual([sent('10', OWN)]);
    expect(await talk(wrong, { say: 'com 20', calls: [change({ amount: '20' })] })).toMatchObject({ plan: [], text: expect.stringContaining('Quem recebe') }); expect((await talk(wrong, { say: 'com 20', calls: [change({ amount: '20' })] }, { press: 'Ana' })).plan).toEqual([sent('20', ANA)]);
    expect((await talk({ say: 'troca 20 USDC por ETH na Base e manda 5 USDC na Base pra Ana', calls: [steps(swap({ amount: '20' }), send({ amount: '5', ...self }))] }, { press: 'Ana' })).plan).toEqual([swapped('20'), sent('5', ANA)]);
    expect((await talk({ say: `manda 10 USDC na Base pra ${BIA}`, calls: [steps(send({ recipient: BIA }))] }, { say: 'na verdade pra Ana', calls: [change(self)] }, { say: 'e com 20', calls: [change({ amount: '20' })] }, { press: 'Ana' })).plan).toEqual([sent('20', ANA)]);
    expect((await talk({ say: 'tenho 50 usdc na base e quero que a Ana receba tudo na arbitrum', calls: [goal({ network: 'ARBITRUM', asset: 'USDC' })] }, { press: 'Ana' })).plan).toEqual([crossed('50', 'Arbitrum', ` for ${ANA}`)]);
  });
  it('a name inside another one is not said to be left out, and no button pays it', async () => {
    const saved = { say: `salva ${BIA} como Ana Paula`, calls: [contacts({ op: 'SAVE', label: 'Ana Paula', address: BIA })] };
    for (const [say, calls] of [['manda 10 USDC na Base pra Ana Paula', [steps(send(second))]], ['manda 10 USDC na Base pra Ana Paula e 5 pra mim', [steps(send(second), send({ amount: '5', ...self }))]]] as const) expect((await talk(saved, { say, calls })).text, say).not.toMatch(/“Ana”|Quem recebe/);
    // Changed in a list by the number of the other one: asked, with both.
    const both = { say: 'manda 10 USDC na Base pra Ana e 5 USDC pra Ana Paula', calls: [steps(send(first), send({ amount: '5', ...second }))] }, wrongly = await talk(saved, both, { say: 'Ana Paula agora 30', calls: [payment({ op: 'CHANGE', ref: '#1' }, { amount: '30' })] });
    expect(wrongly.plan).toEqual([batch(['10', ANA], ['5', BIA])]);
  });
  it('a new payee of a list who is not the one they named: each has a button', async () => {
    const start = { say: paired, calls: [steps(...PAIR)] }, asked = [{ say: 'quem é a Mariana?', calls: [contacts({ op: 'LIST' })] }, start, { say: 'e mais 7 pra Ana', calls: [payment({ op: 'ADD' }, { amount: '7', ...first })] }] as const, had = [['10', BIA], ['5', OTHER]] as const;
    expect((await talk(...asked)).text).toContain('Quem recebe: “Ana” ou “Mariana”?');
    expect(await talk(...asked, { press: 'Ana' })).toMatchObject({ plan: [batch(...had, ['7', ANA])], asked: 0 }); expect(await talk(...asked, { press: 'Mariana' })).toMatchObject({ plan: [batch(...had, ['7', MARIANA])], asked: 0 });
  });
  it('a value nobody wrote beside the one they did: only a button, or their saying it, moves it', async () => {
    const start = { say: SWAP_50.say, calls: SWAP_50.calls }, made = { say: 'aumenta 100', calls: [change({ amountChange: { op: 'INCREASE', value: '100', unit: 'TOKEN' }, network: 'ARBITRUM' })] };
    expect((await talk(start, made)).plan).toEqual([swapped('50')]); expect(await talk(start, made, { press: 'Base' })).toMatchObject({ plan: [swapped('150')], asked: 0 }); expect(await talk(start, made, { press: 'Arbitrum One' })).toMatchObject({ plan: [swapped('150', 'ETH', 'Arbitrum')], asked: 0 });
    const set = { say: 'muda pra 100', calls: [change({ amount: '100', outputAsset: 'USDT' })] };
    expect((await talk(start, set, { say: 'só o valor', calls: [change({ amount: '100' })] })).plan).toEqual([swapped('100')]); expect((await talk(start, set, { say: 'os dois', calls: [change({ amount: '100', outputAsset: 'USDT' })] })).plan).toEqual([swapped('100', 'USDT')]);
    // The same while FloFi is still asking about the request itself.
    const open = { say: 'quero trocar USDC por ETH na Base', calls: [steps(swap({ amount: null }))] }; expect((await talk(open, { say: 'uns 100', calls: [change({ amount: '100', network: 'ARBITRUM' })] })).plan).toEqual([]); expect((await talk(open, { say: 'uns 100', calls: [change({ amount: '100' })] })).plan).toEqual([swapped('100')]);
  });
  it('which token an alert is of, and which one a goal ends in', async () => {
    const watched = { say: 'me avisa se o ETH cair de 3000', calls: [rules(alert('BTC', 'LT', '3000'))] }; expect(await talk(watched, { press: 'ETH' })).toMatchObject({ proposals: ['ALERT when PRICE ETH < 3000'], asked: 0 }); expect(await talk(watched, { press: 'BTC' })).toMatchObject({ proposals: ['ALERT when PRICE BTC < 3000'], asked: 0 });
    const held = { say: 'tenho 50 usdc na base e quero sol na solana', calls: [goal({ network: 'SOLANA', asset: 'USDC' })] }; expect(await talk(held, { press: 'SOL' })).toMatchObject({ plan: [crossed('50', 'Solana', ' as SOL')], asked: 0 }); expect(await talk(held, { press: 'USDC' })).toMatchObject({ plan: [crossed('50', 'Solana')], asked: 0 });
    expect((await talk({ say: 'compra ETH na Base toda segunda às 9h', calls: [rules(weekly())] }, { say: '50 USDC', calls: [rules(weekly())] })).proposals).toEqual([purchase('50')]);
    expect((await talk({ say: 'compra ETH com 50 USDT na Base toda segunda às 9h', calls: [rules(weekly())] }, { say: 'pode ser com o da rede mesmo', calls: [rules(weekly())] })).proposals).toEqual([purchase('50')]);
  });
  it('which protocol the same deposit goes to on the other network, in any shape', async () => {
    const start = { say: 'quero depositar 50 USDC na Aave da Base', calls: [steps(supply('AAVE_V3', 'BASE', '50'))] }, again = { say: 'faz o mesmo na Solana', calls: [change({ network: 'SOLANA' }, { mode: 'REPEAT' })] }, had = 'SUPPLY 50 USDC in Aave V3 on Base', there = (amount: string) => [had, `SUPPLY ${amount} USDC in Kamino Lend on Solana`];
    for (const answer of [change({ protocol: 'KAMINO_LEND' }), change({ protocol: 'KAMINO_LEND' }, { scope: 'PROPOSED' }), change({ protocol: 'KAMINO_LEND' }, { mode: 'REPEAT' }), change({ network: 'SOLANA', protocol: 'KAMINO_LEND' }, { mode: 'REPEAT' })]) expect((await talk(start, again, { say: 'na Kamino', calls: [answer] })).plan, JSON.stringify(answer)).toEqual(there('50'));
    expect((await talk(start, again, { press: 'Kamino Lend' })).plan).toEqual(there('50')); expect((await talk(start, again, { say: 'na Kamino, com 80', calls: [change({ protocol: 'KAMINO_LEND', amount: '80' })] })).plan).toEqual(there('80'));
    // A step of the plan named by its place is that step, and not the one FloFi asks about.
    expect((await talk(start, again, { say: 'esquece; muda o primeiro pra 80', calls: [change({ amount: '80' }, { target: { step: null, ordinal: 'FIRST' } })] })).plan).toEqual(['SUPPLY 80 USDC in Aave V3 on Base']);
  });
  it('a protocol is taken from the message they answer, and from no other', async () => {
    const offered = (text: string) => ({ say: 'quero depositar 100 USDC', calls: [], answer: text }), kamino = [steps(supply('KAMINO_LEND', 'SOLANA', '100'))], plan = ['SUPPLY 100 USDC in Kamino Lend on Solana'];
    expect((await talk(offered('Onde? Aave, Kamino ou Jupiter Lend?'), { say: 'na segunda', calls: kamino })).plan).toEqual(plan); expect((await talk(offered('A Kamino está pagando mais. Quer usar?'), { say: 'sim', calls: [steps(supply('JUPITER_LEND', 'SOLANA', '100'))] })).plan).toEqual([]);
    for (const say of ['não, na Jupiter Lend', 'prefiro na Aave']) expect((await talk(offered('A Kamino está pagando mais. Quer usar?'), { say, calls: kamino })).plan, say).toEqual([]);
    expect((await talk(offered('A Kamino está pagando mais. Quer usar?'), { say: 'o que é APY?', calls: [], answer: 'É a taxa de um ano.' }, { say: 'ok, deposita na Solana', calls: kamino })).plan).toEqual([]);
  });
  it('two payees of an earlier message are paid as it pairs them, and not with an address over', async () => {
    const both = { say: `manda 10 USDC pra ${BIA} e 5 USDC pra ${OTHER}`, calls: [] }, paying = (one: string, other: string) => ({ say: 'na Base', calls: [steps(send({ amount: one, recipient: BIA }), send({ amount: other, recipient: OTHER }))] });
    expect((await talk(both, paying('10', '5'))).plan).toEqual([batch(['10', BIA], ['5', OTHER])]); for (const [one, other] of [['5', '10'], ['10', '50']] as const) expect((await talk(both, paying(one, other))).plan).toEqual([]);
    expect((await talk(both, { say: `o que é ${`0x${'9'.repeat(40)}`}?`, calls: [] }, paying('10', '5'))).plan).toEqual([]); expect((await talk(both, { say: 'na Base', calls: [steps(send({ recipient: BIA }))] })).plan).toEqual([]);
  });
});

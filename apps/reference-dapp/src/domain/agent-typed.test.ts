// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AI-ORCHESTRATION-001: the fields an agent states beside an intent, read, computed and refused on their own. No model and no engine here. */
import { describe, expect, it } from 'vitest';
import { AgentTypedError, agentTypedOf, changedAmount, contactNumber, quoteDiffers, quotedIn, readAgentTyped } from './agent-typed';
import { parseAgentIntent } from './copilot-draft';
import { intent } from './copilot-session.test-harness';
import { holdsRecoveryPhrase, BIP39_ENGLISH } from './bip39-english';
import { relativeUnits, walletShare } from './relative-amount';

describe('reading the typed fields', () => {
  it('keeps what a call states, in the order of its steps, and nothing for what it leaves out', () => {
    expect(readAgentTyped({ steps: [{ share: { kind: 'ALL', value: null }, amountSaid: null }, { recipientRef: '[#2]' }], placement: 'NEW' }))
      .toEqual({ steps: [{ share: { kind: 'ALL' } }, { recipientRef: '#2' }], placement: 'NEW' });
    expect(readAgentTyped({ steps: [{}, {}], change: {}, scope: null, all: false, placement: null })).toEqual({});
    expect(readAgentTyped({ change: { amountChange: { op: 'INCREASE', value: '10%', unit: 'TOKEN' }, protocol: 'KAMINO_LEND', payment: { op: 'REMOVE', ref: '#1' } } }))
      .toEqual({ change: { amountChange: { op: 'INCREASE', value: '10', unit: 'PERCENT' }, protocol: 'KAMINO_LEND', payment: { op: 'REMOVE', ref: '#1' } } });
    // A name alone is a contact named in clear; FloFi's own mark for a picked contact is never read from a call.
    expect(readAgentTyped({ steps: [{ recipientName: 'Ana', recipientId: 'rcp_x' }] })).toEqual({ steps: [{ recipientRef: 'NAMED', recipientName: 'Ana' }] });
  });
  it.each([
    [{ steps: [{ share: { kind: 'PERCENT', value: '150' } }] }, 'actions[0].share.value'], [{ steps: [{ share: { kind: 'FRACTION', value: 'half' } }] }, 'actions[0].share.value'],
    [{ steps: [{ share: 'all' }] }, 'actions[0].share'], [{ steps: [{}, { recipientRef: 'Ana' }] }, 'actions[1].recipientRef'], [{ steps: [{ recipientRef: 'NAMED' }] }, 'actions[0].recipientName'],
    [{ change: { amountChange: { op: 'INCREASE', value: '-5', unit: 'TOKEN' } } }, 'changes.amountChange'], [{ change: { payment: { op: 'REMOVE' } } }, 'payment'], [{ scope: 'ALL' }, 'scope'],
    [{ change: { amountSaid: 'x'.repeat(200) } }, 'changes.amountSaid'], [{ goal: { protocol: 'COMPOUND' } }, 'goal.protocol'],
  ])('names the field that does not read, and a surface takes none of it: %j', (value, field) => {
    try { readAgentTyped(value); throw new Error('read'); } catch (cause) { expect(cause).toBeInstanceOf(AgentTypedError); expect((cause as AgentTypedError).field).toBe(field); }
    expect(agentTypedOf(value)).toEqual({});
  });
  it('reads a contact number however it was copied, and an edit that changes only a typed field', () => {
    for (const written of ['#1', '[#1]', ' [#1] ']) expect(contactNumber(written)).toBe('#1');
    for (const written of ['#0', '#', '1', '[saved recipient]', '#1a', null, 1]) expect(contactNumber(written)).toBeUndefined();
    expect(parseAgentIntent(intent.edit({}), { change: { recipientRef: '#1' } })).toMatchObject({ kind: 'EDIT', changes: { amount: null } });
    expect(() => parseAgentIntent(intent.edit({}), {})).toThrow();
    expect(() => parseAgentIntent(intent.edit({ amount: 'ten' }), { change: { recipientRef: '#1' } })).toThrow();
  });
});

describe('a change of an amount, in the asset\'s own units', () => {
  it.each([
    ['500', { op: 'INCREASE', value: '100', unit: 'TOKEN' }, 6, '600'], ['500', { op: 'DECREASE', value: '3', unit: 'TOKEN' }, 6, '497'], ['500', { op: 'INCREASE', value: '10', unit: 'PERCENT' }, 6, '550'],
    ['500', { op: 'DECREASE', value: '12.5', unit: 'PERCENT' }, 6, '437.5'], ['0.1', { op: 'MULTIPLY', value: '3', unit: 'TOKEN' }, 18, '0.3'], ['10', { op: 'MULTIPLY', value: '0.5', unit: 'TOKEN' }, 6, '5'],
    ['10', { op: 'MULTIPLY', value: '150', unit: 'PERCENT' }, 6, '15'], ['0.000001', { op: 'INCREASE', value: '50', unit: 'PERCENT' }, 6, '0.000001'], ['1.0000005', { op: 'INCREASE', value: '1', unit: 'TOKEN' }, 6, '2'],
    ['7', { op: 'INCREASE', value: '1', unit: 'TOKEN' }, 0, '8'],
  ] as const)('%s %j → %s decimals → %s', (base, change, decimals, after) => expect(changedAmount(base, change, decimals)).toBe(after));
  it('never leaves nothing, the opposite, or a unit that does not exist', () => {
    expect(changedAmount('10', { op: 'DECREASE', value: '10', unit: 'TOKEN' }, 6)).toBeNull();
    expect(changedAmount('10', { op: 'DECREASE', value: '30', unit: 'TOKEN' }, 6)).toBeNull();
    expect(changedAmount('10', { op: 'DECREASE', value: '100', unit: 'PERCENT' }, 6)).toBeNull();
    expect(changedAmount('0.000001', { op: 'DECREASE', value: '50', unit: 'PERCENT' }, 6)).toBeNull();
    expect(changedAmount('ten', { op: 'INCREASE', value: '1', unit: 'TOKEN' }, 6)).toBeNull();
  });
});

describe('the words an amount is quoted from', () => {
  it('are a whole piece of the message, never a cut word or number', () => {
    expect(quotedIn('quero trocar  Mil USDC por eth', 'mil usdc')).toBe(true);
    expect(quotedIn('manda “mil” pra ana', '"mil"')).toBe(true);
    for (const [text, quote] of [['swap 10 usdc', '1'], ['swap 1.5 usdc', '1'], ['swap 1.5 usdc', '5'], ['familia', 'mil'], ['swap 10 usdc', 'twenty'], ['swap 10 usdc', '…'],
      // Nor cut off the figure beside them, which is the amount they would hide.
      ['troca 10 mil usdc', 'mil'], ['swap 10 usdc', 'usdc'], ['swap 10 usdc', 'swap']] as const) expect(quotedIn(text, quote), `${text} / ${quote}`).toBe(false);
  });
  it('a written number is that number and no other; one more or one less zero is always asked about', () => {
    expect(quoteDiffers('10', '100', 'USDC')).toBe('10'); expect(quoteDiffers('10 USDC', '20', 'USDC')).toBe('10'); expect(quoteDiffers('bridge 10 USDC to Base', '100', 'USDC')).toBe('10');
    expect(quoteDiffers('0,5', '5', 'ETH')).toBe('0,5'); expect(quoteDiffers('1.5k', '15000', 'USDC')).toBe('1.5');
    for (const [quote, value] of [['mil', '1000'], ['1.5k', '1500'], ['10 mil', '10000'], ['a couple hundred', '200'], ['split 90 in two', '45'], ['10,5', '10.5'], ['1.000', '1000'], ['three more', '13'], ['10%', '5']] as const)
      expect(quoteDiffers(quote, value, 'USDC'), quote).toBeNull();
  });
});

describe('a share of a balance', () => {
  const of = (units: bigint, kind: 'PERCENT' | 'FRACTION' | 'ALL_EXCEPT', value: string, decimals = 6) => { const share = walletShare({ kind, value }, decimals); return share && relativeUnits(units, share); };
  it('is computed from base units once, and what stays in the wallet stays exactly', () => {
    expect(of(1_000_000_000n, 'PERCENT', '90')).toBe(900_000_000n);
    expect(of(1_000_000_000n, 'FRACTION', '4/5')).toBe(800_000_000n);
    expect(of(1_000_000_001n, 'FRACTION', '1/3')).toBe(333_333_333n);
    expect(of(1_000_000_000n, 'ALL_EXCEPT', '25%')).toBe(750_000_000n);
    expect(of(1_000_000_000n, 'ALL_EXCEPT', '12.5%')).toBe(875_000_000n);
    expect(of(1_000_000_000n, 'ALL_EXCEPT', '50')).toBe(950_000_000n);
    expect(of(1_000_000_000n, 'ALL_EXCEPT', '0.000001')).toBe(999_999_999n);
    expect(of(10_000_000n, 'ALL_EXCEPT', '50')).toBe(0n);
    expect(walletShare({ kind: 'FRACTION', value: '4/4' }, 6)).toEqual({ kind: 'ALL' });
  });
  it('is no share when it is nothing, more than everything, or finer than the asset', () => {
    for (const [kind, value] of [['PERCENT', '0'], ['PERCENT', '101'], ['FRACTION', '5/4'], ['ALL_EXCEPT', '100%'], ['ALL_EXCEPT', '0.0000001'], ['ALL_EXCEPT', 'some']] as const) expect(walletShare({ kind, value }, 6), `${kind} ${value}`).toBeNull();
  });
});

describe('a recovery phrase and an ordinary sentence', () => {
  const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
  it('is told by its words, with one written wrong, numbered, or inside other text', () => {
    expect(BIP39_ENGLISH).toHaveLength(2048); expect(new Set(BIP39_ENGLISH).size).toBe(2048);
    for (const text of [phrase, `${phrase}\n`, phrase.toUpperCase(), phrase.replace('absurd', 'absrud'), `here it is: ${phrase} keep it`, phrase.split(' ').map((word, index) => `${index + 1}. ${word}`).join(' '), `${phrase} ${phrase}`,
      // Two words written wrong, and the four letters that tell a word of the list from any other (public test vector).
      'legal winer thank year wave sausage worth useful legal winner thank yelow', 'lega winn than year wave saus wort usef lega winn than yell', 'here: lega winn than year wave saus wort usef lega winn than yell',
      'legal winer thank year wave sausage worth useful legal winner thank yelow'.split(' ').map((word, index) => `${index + 1}. ${word}`).join(' ')])
      expect(holdsRecoveryPhrase(text), text).toBe(true);
  });
  it.each(['please show the best yield for usdc and then swap half into eth', 'swap half the usdc into eth and then supply the rest into aave', 'quero trocar todo meu usdc por eth depois mandar metade para maria',
    'show all the contacts that have received money from this wallet since june', 'muestra todo lo que tengo en base y luego cambia la mitad por eth', phrase.split(' ').slice(0, 11).join(' '),
    // Twelve, fifteen or eighteen words of three to eight letters, as people write them.
    'quero mandar metade dos meus usdc para maria depois das nove horas', 'manda dez usdc para ana outro tanto para mariana depois guarda todo resto com jupiter', 'quiero cambiar todos los usdc que tengo por eth luego mandar cinco para ana',
    'troca 10 usdc base eth, manda 5 usdc ana base, guarda resto aave base', 'muestra los mejores sitios donde dejar mis usdc desde este viernes hasta junio', 'please tell ana that she can keep the ten usdc and send maria the other half today thanks', 'send ten usdc from base with the same address that ana used last week'])('is not "%s"', text => expect(holdsRecoveryPhrase(text)).toBe(false));
});

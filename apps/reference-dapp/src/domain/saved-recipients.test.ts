// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIFIED-COPILOT-001: the Saved Recipients contract (public addresses only; exact names; never proof of ownership). */
import { describe, expect, it } from 'vitest';
import { isSolanaPublicKey, UNIVERSAL_QUOTE_SUBJECTS } from '@defi-workflow-engine/workflow-contracts';
import { ecosystemOfAddress, maskSavedRecipients, matchSavedRecipients, readSavedRecipient, readSavedRecipients, recipientChip, recipientLabelKey, recipientStatus,
  savedRecipientAddress, savedRecipientLabel, SAVED_RECIPIENT_MARKER, type SavedRecipient, type SavedRecipientEcosystem } from './saved-recipients';

const EVM = '0x52908400098527886e0f7030069857d2e4169ee7';
const EVM_CHECKSUM = '0x52908400098527886E0F7030069857D2E4169EE7';
const SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq', SOL_2 = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const at = '2026-11-15T12:00:00.000Z';
const rcp = (id: string, label: string, address: string, ecosystem: SavedRecipientEcosystem): SavedRecipient =>
  ({ id: `rcp_${id.padEnd(26, 'a')}`, label, address, ecosystem, createdAt: at, updatedAt: at });

describe('saved recipient addresses and labels', () => {
  it('validates EVM (EIP-55 when mixed case) and Solana (case-sensitive, 32-byte wallet key) and rejects the wrong ecosystem', () => {
    expect(savedRecipientAddress('EVM', EVM_CHECKSUM)).toBe(EVM);
    expect(savedRecipientAddress('EVM', EVM)).toBe(EVM);
    expect(savedRecipientAddress('EVM', '0x52908400098527886E0F7030069857D2E4169Ee7')).toBeNull();
    expect(savedRecipientAddress('EVM', '0x0000000000000000000000000000000000000000')).toBeNull();
    expect(savedRecipientAddress('EVM', SOL)).toBeNull();
    expect(savedRecipientAddress('SOLANA', SOL)).toBe(SOL);
    expect(savedRecipientAddress('SOLANA', SOL.toLowerCase())).toBeNull();
    expect(savedRecipientAddress('SOLANA', EVM)).toBeNull();
    expect(savedRecipientAddress('SOLANA', '11111111111111111111111111111111')).toBeNull();
    expect(ecosystemOfAddress(` ${EVM_CHECKSUM} `)).toBe('EVM');
    expect(ecosystemOfAddress(SOL)).toBe('SOLANA');
    expect(ecosystemOfAddress('minha solana')).toBeNull();
  });
  it('accepts friendly names and refuses names that carry an address, a key or a card number', () => {
    expect(savedRecipientLabel('  Minha   Solana ')).toBe('Minha Solana');
    expect(savedRecipientLabel('Carteira da empresa')).toBe('Carteira da empresa');
    expect(savedRecipientLabel(`Wallet ${SOL}`)).toBeNull();
    expect(savedRecipientLabel('0x52908400098527886e0f7030069857d2e41')).toBeNull();
    expect(savedRecipientLabel('4111 1111 1111 1111')).toBeNull();
    expect(savedRecipientLabel('x'.repeat(41))).toBeNull();
    expect(recipientLabelKey('Família  Silva!')).toBe('familia silva');
  });
  it('reads stored records strictly: extra fields (a key, a seed) or invalid values drop the record', () => {
    const good = rcp('one', 'Minha Solana', SOL, 'SOLANA');
    expect(readSavedRecipient(good)).toEqual(good);
    expect(readSavedRecipient({ ...good, privateKey: 'x' })).toBeNull();
    expect(readSavedRecipient({ ...good, address: EVM })).toBeNull();
    expect(readSavedRecipients([good, { ...good, id: rcp('two', 'Outra', SOL, 'SOLANA').id }, rcp('three', 'minha solana', EVM, 'EVM')])).toEqual([good]);
  });
  it('derives ownership from verified wallets only, never from the label', () => {
    const mine = rcp('one', 'Minha MetaMask', EVM, 'EVM');
    expect(recipientStatus(mine, { account: [], connected: [] })).toBe('EXTERNAL');
    expect(recipientStatus(mine, { account: [EVM_CHECKSUM], connected: [] })).toBe('ACCOUNT_WALLET');
    expect(recipientStatus(mine, { account: [], connected: [EVM] })).toBe('CONNECTED');
    expect(recipientStatus(rcp('two', 'Minha Solana', SOL, 'SOLANA'), { account: [SOL.toLowerCase()], connected: [] })).toBe('EXTERNAL');
  });
});

describe('saved recipient names in a message', () => {
  const list = [rcp('a', 'Minha Solana', SOL, 'SOLANA'), rcp('b', 'Carteira da empresa', EVM, 'EVM'), rcp('c', 'Família', '0x1111111111111111111111111111111111111111', 'EVM')];
  it('selects only an exact name (case and accents ignored), the longest one when names overlap', () => {
    expect(matchSavedRecipients('Envia 10 USDC para Minha Solana', list)).toEqual({ kind: 'ONE', recipient: list[0] });
    expect(matchSavedRecipients('manda para a familia', list)).toEqual({ kind: 'ONE', recipient: list[2] });
    expect(matchSavedRecipients('usa a carteira da empresa', list)).toEqual({ kind: 'ONE', recipient: list[1] });
    expect(matchSavedRecipients('manda para minha solanaa', list)).toEqual({ kind: 'NONE' });
    expect(matchSavedRecipients('swap 1 ETH to USDC', list)).toEqual({ kind: 'NONE' });
  });
  it('asks instead of guessing when several names or only part of a name match', () => {
    const two = [...list, rcp('d', 'Carteira da empresa Solana', SOL_2, 'SOLANA')];
    expect(matchSavedRecipients('manda para Minha Solana e para Família', list)).toMatchObject({ kind: 'CHOOSE', candidates: [list[0], list[2]] });
    const sole = [rcp('e', 'Carteira da empresa Solana', SOL, 'SOLANA')];
    expect(matchSavedRecipients('usa a carteira da empresa', sole)).toEqual({ kind: 'CHOOSE', candidates: sole });
    expect(matchSavedRecipients('usa a carteira da empresa solana', two)).toEqual({ kind: 'ONE', recipient: two[3] });
  });
  it('masks every saved name and saved address before a request leaves for a model', () => {
    expect(maskSavedRecipients('Manda 5 USDC para minha solana, e depois pra FAMÍLIA', list)).toBe(`Manda 5 USDC para ${SAVED_RECIPIENT_MARKER}, e depois pra ${SAVED_RECIPIENT_MARKER}`);
    expect(maskSavedRecipients(`envia para ${SOL}`, list)).toBe(`envia para ${SAVED_RECIPIENT_MARKER}`);
    expect(maskSavedRecipients(`send to ${EVM_CHECKSUM}`, list)).toBe(`send to ${SAVED_RECIPIENT_MARKER}`);
    expect(maskSavedRecipients('Swap 1 ETH to USDC on Base', list)).toBe('Swap 1 ETH to USDC on Base');
  });
});

describe('review regressions (flofi-security, flofi-chat)', () => {
  it('a shorter name written on its own still counts beside a longer one ("pra Ana, não pra Mariana" is a question)', () => {
    const ana = rcp('a', 'Ana', EVM, 'EVM'), mariana = rcp('b', 'Mariana', SOL, 'SOLANA');
    expect(matchSavedRecipients('manda 10 USDC pra Ana, não pra Mariana', [ana, mariana])).toMatchObject({ kind: 'CHOOSE' });
    // Inside a longer name only, the shorter one is not a second mention.
    const carteira = rcp('c', 'Carteira', EVM, 'EVM'), daAna = rcp('d', 'Carteira da Ana', SOL, 'SOLANA');
    expect(matchSavedRecipients('envia para carteira da ana', [carteira, daAna])).toEqual({ kind: 'ONE', recipient: daAna });
  });
  it('masks names with any accent or mark the key folds (Łódź, Šimon, São), and partial names', () => {
    expect(maskSavedRecipients('para Łódź agora', [rcp('a', 'Łódź', EVM, 'EVM')])).toBe(`para ${SAVED_RECIPIENT_MARKER} agora`);
    expect(maskSavedRecipients('to ŠIMON please', [rcp('a', 'Šimon', EVM, 'EVM')])).toBe(`to ${SAVED_RECIPIENT_MARKER} please`);
    expect(maskSavedRecipients('manda pra carteira da empresa', [rcp('a', 'Carteira da empresa Solana', SOL, 'SOLANA')])).toBe(`manda pra ${SAVED_RECIPIENT_MARKER}`);
    // Text without a saved name is unchanged, accents included.
    expect(maskSavedRecipients('Não sei, você decide', [rcp('a', 'Ana', EVM, 'EVM')])).toBe('Não sei, você decide');
  });
  it('refuses names that already mean a network, a token or the user\'s own wallet', () => {
    for (const name of ['Solana', 'Base', 'arbitrum one', 'ETH', 'usdc', 'Ethereum', 'minha carteira', 'My wallet', 'mim']) expect(savedRecipientLabel(name), name).toBeNull();
    for (const name of ['Carteira da empresa Solana', 'Mãe', 'Base da Ana', 'Exchange']) expect(savedRecipientLabel(name), name).toBe(name);
  });
  it('round 2: stored rows whose name later became reserved stay listed and masked, but never resolve; a pasted saved address resolves', () => {
    const legacy = { ...rcp('a', 'Sonic', EVM, 'EVM'), label: 'Solana' };
    expect(readSavedRecipient(legacy)).toEqual(legacy);
    expect(matchSavedRecipients('manda para Solana', [legacy])).toEqual({ kind: 'NONE' });
    expect(maskSavedRecipients('manda para Solana', [legacy])).toBe(`manda para ${SAVED_RECIPIENT_MARKER}`);
    const ana = rcp('b', 'Ana', EVM, 'EVM');
    expect(matchSavedRecipients(`envia para ${EVM_CHECKSUM}`, [ana])).toEqual({ kind: 'ONE', recipient: ana });
    // "Arbitrum One Ana": its leading words "arbitrum one" are a network and never count as writing the name partially.
    const named = rcp('c', 'Arbitrum One Ana', SOL, 'SOLANA');
    expect(matchSavedRecipients('bridge to Arbitrum One', [named])).toEqual({ kind: 'NONE' });
    expect(maskSavedRecipients('bridge to Arbitrum One', [named])).toBe('bridge to Arbitrum One');
  });
  it('round 2: the mask cannot backtrack exponentially on a crafted label and mark-stuffed text', () => {
    // Letters separated only by combining marks, ending in a letter so the match fails at the end: the old separator ([^\p{L}\p{N}]+, which
    // also matches marks) split each gap several ways and took seconds at 12 words and effectively forever at 20.
    const label = 'a b c d e f g h i j k l m n o p q r s t';
    const text = label.split(' ').slice(0, -1).map(letter => `${letter}\u0301\u0302\u0303\u0304`).join('') + 'tx';
    const started = performance.now();
    maskSavedRecipients(text, [rcp('a', label, EVM, 'EVM')]);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('BTC-NATIVE-001 Bitcoin Mainnet addresses in the address book', () => {
  // Every accepted type (the shared validator's vectors): Legacy, Nested SegWit, Native SegWit v0 (20- and 32-byte programs) and Taproot.
  const P2PKH = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', P2SH = '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat6', P2WPKH = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const P2WSH = 'bc1qs5wv65dc2h8mu38t8fu34qnf42uceqemxc5p8d2jy57024fzqjcqwjcjfy', P2TR = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk';
  it('detects each Bitcoin Mainnet type, and never confuses a Base58Check Bitcoin address with a 32-byte Solana key (either order)', () => {
    for (const address of [P2PKH, P2SH, P2WPKH, P2WSH, P2TR, P2WPKH.toUpperCase()]) {
      expect(ecosystemOfAddress(` ${address} `), address).toBe('BITCOIN');
      // Why Solana can be checked first: a Base58Check address is 25 bytes, and a `bc1…` address is never base58 of 32 bytes.
      expect(isSolanaPublicKey(address), address).toBe(false);
    }
    // P2PKH/P2SH texts are 34 base58 characters: inside the Solana text shape, and still not Solana.
    expect(P2PKH).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    for (const key of [SOL, SOL_2]) expect(ecosystemOfAddress(key), key).toBe('SOLANA');
    expect(ecosystemOfAddress(EVM)).toBe('EVM');
    // Testnet, mixed case, a broken checksum or a future witness version: not an address FloFi can save.
    for (const text of ['tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', 'bc1qW508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5',
      '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb', 'mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn']) expect(ecosystemOfAddress(text), text).toBeNull();
  });
  it('stores the canonical form: Bech32 in lower case, Base58Check exactly as typed; never FloFi\'s public quote subject or another ecosystem\'s address', () => {
    expect(savedRecipientAddress('BITCOIN', P2WPKH.toUpperCase())).toBe(P2WPKH);
    expect(savedRecipientAddress('BITCOIN', ` ${P2TR} `)).toBe(P2TR);
    expect(savedRecipientAddress('BITCOIN', P2PKH)).toBe(P2PKH);
    expect(savedRecipientAddress('BITCOIN', P2SH)).toBe(P2SH);
    expect(savedRecipientAddress('BITCOIN', P2PKH.toLowerCase())).toBeNull();
    expect(savedRecipientAddress('BITCOIN', UNIVERSAL_QUOTE_SUBJECTS.BITCOIN)).toBeNull();
    expect(savedRecipientAddress('BITCOIN', UNIVERSAL_QUOTE_SUBJECTS.BITCOIN.toUpperCase())).toBeNull();
    for (const address of [EVM, SOL, 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx']) expect(savedRecipientAddress('BITCOIN', address), address).toBeNull();
    expect(savedRecipientAddress('SOLANA', P2PKH)).toBeNull();
    expect(savedRecipientAddress('EVM', P2WPKH)).toBeNull();
  });
  it('the strict reader accepts canonical BITCOIN rows only (an upper-case Bech32 or an address of another ecosystem drops the row)', () => {
    const good = rcp('btc', 'Cofre frio', P2TR, 'BITCOIN'), legacy = rcp('old', 'Ana', P2PKH, 'BITCOIN');
    expect(readSavedRecipient(good)).toEqual(good);
    expect(readSavedRecipient(legacy)).toEqual(legacy);
    expect(readSavedRecipient({ ...good, address: P2TR.toUpperCase() })).toBeNull();
    expect(readSavedRecipient({ ...good, address: SOL })).toBeNull();
    expect(readSavedRecipient({ ...good, address: UNIVERSAL_QUOTE_SUBJECTS.BITCOIN })).toBeNull();
    expect(readSavedRecipient({ ...good, ecosystem: 'LIGHTNING' })).toBeNull();
    // The same address under two names keeps the first; the same name as an EVM recipient keeps the first too.
    expect(readSavedRecipients([good, { ...good, id: rcp('dup', 'Outro', P2TR, 'BITCOIN').id }, rcp('evm', 'cofre frio', EVM, 'EVM'), legacy])).toEqual([good, legacy]);
  });
  it('is always EXTERNAL (FloFi connects no Bitcoin wallet), even when the same text appears in a wallet list', () => {
    const cold = rcp('btc', 'Cofre frio', P2WPKH, 'BITCOIN');
    expect(recipientStatus(cold, { account: [P2WPKH], connected: [P2WPKH] })).toBe('EXTERNAL');
    expect(recipientStatus(cold, { account: [], connected: [] })).toBe('EXTERNAL');
  });
  it('a pasted saved address resolves (Base58 exactly, Bech32 in any case) and is masked the same way; the chip says Bitcoin', () => {
    const legacy = rcp('a', 'Ana', P2PKH, 'BITCOIN'), segwit = rcp('b', 'Cofre frio', P2WPKH, 'BITCOIN'), sol = rcp('c', 'Minha Solana', SOL, 'SOLANA');
    const list = [legacy, segwit, sol];
    expect(matchSavedRecipients(`buy bitcoin to ${P2PKH}`, list)).toEqual({ kind: 'ONE', recipient: legacy });
    expect(matchSavedRecipients(`buy bitcoin to ${P2PKH.toLowerCase()}`, list)).toEqual({ kind: 'NONE' });
    expect(matchSavedRecipients(`compre bitcoin para ${P2WPKH.toUpperCase()}`, list)).toEqual({ kind: 'ONE', recipient: segwit });
    expect(matchSavedRecipients('compre bitcoin para o cofre frio', list)).toEqual({ kind: 'ONE', recipient: segwit });
    expect(maskSavedRecipients(`to ${P2PKH} and ${P2WPKH.toUpperCase()}`, list)).toBe(`to ${SAVED_RECIPIENT_MARKER} and ${SAVED_RECIPIENT_MARKER}`);
    // Another case of a Base58 address is another (invalid) address: left as written, never masked as the saved one.
    expect(maskSavedRecipients(`to ${P2PKH.toLowerCase()}`, list)).toBe(`to ${P2PKH.toLowerCase()}`);
    expect(maskSavedRecipients('manda pro Cofre Frio', list)).toBe(`manda pro ${SAVED_RECIPIENT_MARKER}`);
    expect(recipientChip(segwit)).toBe('Cofre frio · Bitcoin · bc1qw5…f3t4');
    expect(recipientChip(legacy)).toBe(`Ana · Bitcoin · ${P2PKH.slice(0, 6)}…${P2PKH.slice(-4)}`);
    expect(recipientChip(sol)).toBe(`Minha Solana · Solana · ${SOL.slice(0, 6)}…${SOL.slice(-4)}`);
  });
});

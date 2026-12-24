// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: Saved Recipients — an account's address book of PUBLIC destination addresses ("Minha Solana", "Carteira da
 * empresa"), shared by the Credentials screen and the web Copilot. Chat channels and MCP do not read it (no verified account link there).
 *
 * A saved recipient is a name for a public address and nothing else. It is NOT a private key, a seed phrase, a signing credential, a delegation,
 * an authorization to move funds or proof that the account controls that address: a label never makes an address "your wallet". Its
 * ownership status is derived at read time from verified account wallets (`recipientStatus`), never stored or claimed from the label.
 *
 * Resolution is deterministic and conservative: only an exact (case- and accent-insensitive) label written by the user selects a recipient;
 * a partial name or several matches is a question, never a guess; there is no typo tolerance for a destination. The address is re-checked for
 * the destination network at every use (`checkRecipient` for transfers, `checkDestinationAddress` for bridges), shown in full at Review, and
 * never substituted after Review. Labels (and partial names) are masked in every transcript entry before a request leaves for the model
 * (`maskSavedRecipients`), so neither the label nor the address of a saved recipient is sent to a model provider. A label cannot be a network,
 * asset or "my wallet" phrase (`reservedRecipientLabel`): such a word keeps its meaning in a request.
 *
 * BTC-NATIVE-001 (Bitcoin Address Book): a third ecosystem, BITCOIN — a Bitcoin Mainnet address (`bc1…` Bech32/Bech32m in lower case, or the
 * exact Base58Check `1…`/`3…` text; see `bitcoin-address.ts`). FloFi connects no Bitcoin wallet, so a Bitcoin recipient is always EXTERNAL, and it
 * is only ever the destination of Buy Bitcoin (native BTC): it is never filled into an EVM or Solana send, bridge or Batch Payment. The database
 * stores BITCOIN rows only from migration 0040 (`accounts/recipient-store.ts` refuses them before that, RECIPIENT_ECOSYSTEM_UNAVAILABLE).
 */
import { isSolanaPublicKey, isUniversalQuoteSubject, parseBitcoinAddress } from '@defi-workflow-engine/workflow-contracts';
import { RECIPIENT_FORMATS } from './recipient-address';
import { credentialLabel } from './credentials';
import { COPILOT_NETWORK_IDS, networkOfCopilot } from './network-registry';
import { LEXICON_ASSETS } from './copilot-lexicon';

export const SAVED_RECIPIENT_ECOSYSTEMS = ['EVM', 'SOLANA', 'BITCOIN'] as const;
export type SavedRecipientEcosystem = (typeof SAVED_RECIPIENT_ECOSYSTEMS)[number];
/** How each ecosystem is named in lists, chips and chat replies (network names: the same in English and Portuguese). */
export const SAVED_RECIPIENT_ECOSYSTEM_NAME: Readonly<Record<SavedRecipientEcosystem, string>> = Object.freeze({ EVM: 'EVM', SOLANA: 'Solana', BITCOIN: 'Bitcoin' });
export const SAVED_RECIPIENT_LIMITS = Object.freeze({ maxPerAccount: 100, labelMax: 40 });
export const SAVED_RECIPIENT_ID = /^rcp_[a-z2-7]{26}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const EVM_ZERO = '0x0000000000000000000000000000000000000000';
const SOLANA_SYSTEM_PROGRAM = '11111111111111111111111111111111';

export type SavedRecipient = { readonly id: string; readonly label: string; readonly address: string; readonly ecosystem: SavedRecipientEcosystem;
  readonly createdAt: string; readonly updatedAt: string };
/**
 * What FloFi can say about who controls the address, derived at read time: ACCOUNT_WALLET when the address is one of the account's verified
 * wallets, CONNECTED when it is a wallet connected in this session, EXTERNAL otherwise (the default: a label is not proof).
 */
export type SavedRecipientStatus = 'EXTERNAL' | 'ACCOUNT_WALLET' | 'CONNECTED';
export type SavedRecipientView = SavedRecipient & { readonly status: SavedRecipientStatus };

/**
 * The ecosystem an address is shaped for (EVM 0x…, Solana base58 of exactly 32 bytes, or a Bitcoin Mainnet address), or null. The order cannot
 * change an answer: a Base58Check Bitcoin address decodes to 25 bytes (with its checksum), never to a 32-byte Solana key, and a `bc1…` address
 * is never base58 of 32 bytes (pinned by saved-recipients.test.ts).
 */
export function ecosystemOfAddress(value: string): SavedRecipientEcosystem | null {
  const text = value.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(text)) return 'EVM';
  if (isSolanaPublicKey(text)) return 'SOLANA';
  return parseBitcoinAddress(text) ? 'BITCOIN' : null;
}
/**
 * The canonical stored address: EVM lower case after an EIP-55 check of mixed-case input (a mistyped letter fails), never the zero address;
 * Solana exactly as typed (base58 is case-sensitive), a 32-byte on-curve wallet key, never the System Program; Bitcoin Mainnet in its canonical
 * form (Bech32/Bech32m in lower case — an all-upper-case `BC1…` is the same address —, Base58Check exactly as typed), never FloFi's public quote
 * subject. Null when not valid.
 */
export function savedRecipientAddress(ecosystem: SavedRecipientEcosystem, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (ecosystem === 'EVM') { const address = RECIPIENT_FORMATS.eip155!.normalize(text); return address && address !== EVM_ZERO ? address : null; }
  if (ecosystem === 'BITCOIN') { const address = parseBitcoinAddress(text)?.address ?? null; return address && !isUniversalQuoteSubject(address) ? address : null; }
  const address = RECIPIENT_FORMATS.solana!.normalize(text);
  return address && address !== SOLANA_SYSTEM_PROGRAM ? address : null;
}
/** A label shaped like key material or an address (long hex or base58 runs) is refused, so a label can never carry an address or a secret. */
export const keyShapedLabel = (value: string): boolean => /[0-9a-fA-F]{20,}/.test(value) || /[1-9A-HJ-NP-Za-km-z]{24,}/.test(value);
/** The comparison key of a label (case, every combining mark, punctuation and spacing folded): two labels with one key are the same name. */
export const recipientLabelKey = (label: string): string =>
  label.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/**
 * Names that already mean something in a request and so can never be a saved name: a network (and its aliases), an asset or coin name, or a
 * phrase meaning the user's own wallet. "Solana" as a saved name would otherwise turn "bridge to Solana" into a send to that address.
 */
const RESERVED_LABELS: ReadonlySet<string> = (() => {
  const out = new Set<string>(['me', 'mim', 'eu', 'myself', 'mim mesmo', 'mim mesma', 'my wallet', 'my own wallet', 'my connected wallet', 'minha carteira',
    'minha propria carteira', 'a minha carteira', 'carteira conectada', 'connected wallet', 'ether', 'ethereum', 'solana', 'bitcoin', 'tether', 'usd coin',
    'usdc e', 'arb', 'arbitrum',
    // The words of "my wallet" phrases on their own ("para minha carteira" must keep meaning the user's own wallet), and FloFi's answer words.
    'wallet', 'carteira', 'minha', 'meu', 'my', 'mine', 'own', 'self', 'propria', 'proprio', 'conectada', 'connected',
    'sim', 'nao', 'yes', 'no', 'ok', 'okay', 'cancel', 'cancelar', 'save', 'salvar']);
  for (const asset of LEXICON_ASSETS) out.add(asset.toLowerCase());
  for (const id of COPILOT_NETWORK_IDS) {
    const network = networkOfCopilot(id);
    for (const name of [network.name, ...network.aliases]) out.add(recipientLabelKey(name));
  }
  return out;
})();
/** A phrase meaning the user's own wallet may not even start a name ("My wallet Ledger" would capture "send to my wallet"). */
const RESERVED_PREFIXES = ['my wallet', 'my own wallet', 'my connected wallet', 'minha carteira', 'minha propria carteira', 'a minha carteira', 'para mim', 'to me'];
export const reservedRecipientLabel = (label: string): boolean => {
  const key = recipientLabelKey(label);
  return RESERVED_LABELS.has(key) || RESERVED_PREFIXES.some(prefix => key.startsWith(`${prefix} `));
};
/** What a stored row must satisfy to be listed (read side): Credentials' printable rule and never key-shaped. Words that became reserved later
 * (a new network named like an old label) do not hide a stored row: it stays listed, renamable, removable and masked, but never resolves. */
const storedRecipientLabel = (value: unknown): string | null => { const label = credentialLabel(value); return label && !keyShapedLabel(label) ? label : null; };
/** A writable label (create and rename): stored rules, at least one letter (a name like "10" would read as an amount), never reserved. */
export function savedRecipientLabel(value: unknown): string | null {
  const label = storedRecipientLabel(value);
  return label && /\p{L}/u.test(label) && !reservedRecipientLabel(label) ? label : null;
}

const KEYS = ['id', 'label', 'address', 'ecosystem', 'createdAt', 'updatedAt'] as const;
/** Strict reader: an entry with any extra or missing field, an invalid address or label is dropped, never repaired. */
export function readSavedRecipient(value: unknown): SavedRecipient | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>, own = Object.keys(v);
  if (own.length !== KEYS.length || !KEYS.every(key => own.includes(key))) return null;
  if (typeof v.id !== 'string' || !SAVED_RECIPIENT_ID.test(v.id)) return null;
  if (!SAVED_RECIPIENT_ECOSYSTEMS.includes(v.ecosystem as SavedRecipientEcosystem)) return null;
  const ecosystem = v.ecosystem as SavedRecipientEcosystem;
  if (savedRecipientAddress(ecosystem, v.address) !== v.address || storedRecipientLabel(v.label) !== v.label) return null;
  if (typeof v.createdAt !== 'string' || !TIMESTAMP.test(v.createdAt) || typeof v.updatedAt !== 'string' || !TIMESTAMP.test(v.updatedAt)) return null;
  return { id: v.id, label: v.label as string, address: v.address as string, ecosystem, createdAt: v.createdAt, updatedAt: v.updatedAt };
}
/** A bounded, strictly read list (duplicates by id, address or label key keep the first). */
export function readSavedRecipients(value: unknown): SavedRecipient[] {
  if (!Array.isArray(value)) return [];
  const out: SavedRecipient[] = [];
  for (const item of value.slice(0, SAVED_RECIPIENT_LIMITS.maxPerAccount)) {
    const recipient = readSavedRecipient(item);
    if (recipient && !out.some(other => other.id === recipient.id || (other.ecosystem === recipient.ecosystem && other.address === recipient.address)
      || recipientLabelKey(other.label) === recipientLabelKey(recipient.label))) out.push(recipient);
  }
  return out;
}
/** Derived status (never stored): a verified account wallet, a wallet connected now, or an external address. FloFi connects no Bitcoin wallet, so a
 * Bitcoin recipient is always EXTERNAL (whatever list it is given). */
export function recipientStatus(recipient: Pick<SavedRecipient, 'address' | 'ecosystem'>, verified: { readonly account: readonly string[]; readonly connected: readonly string[] }): SavedRecipientStatus {
  if (recipient.ecosystem === 'BITCOIN') return 'EXTERNAL';
  const same = (other: string) => recipient.ecosystem === 'EVM' ? other.toLowerCase() === recipient.address : other === recipient.address;
  return verified.account.some(same) ? 'ACCOUNT_WALLET' : verified.connected.some(same) ? 'CONNECTED' : 'EXTERNAL';
}

/**
 * Whether a saved address is compared exactly as written: Solana and Base58Check Bitcoin addresses are case-sensitive; EVM (stored lower case)
 * and Bech32 Bitcoin (`bc1…`, stored lower case; an all-upper-case spelling is the same address) are compared case-insensitively.
 */
const caseSensitiveAddress = (recipient: Pick<SavedRecipient, 'address' | 'ecosystem'>): boolean =>
  recipient.ecosystem === 'SOLANA' || (recipient.ecosystem === 'BITCOIN' && !recipient.address.startsWith('bc1'));
// ── Resolution in a message ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type RecipientMention = { readonly kind: 'NONE' } | { readonly kind: 'ONE'; readonly recipient: SavedRecipient }
  /** Several saved names match, or only part of a name was written: the user chooses (one candidate is confirmed, never assumed). */
  | { readonly kind: 'CHOOSE'; readonly candidates: readonly SavedRecipient[] };
const folded = (text: string) => ` ${recipientLabelKey(text)} `;
/** Saved recipients named in `text`: exact label phrases first (longest wins, overlapping shorter ones are dropped); else a partial name. */
export function matchSavedRecipients(text: string, recipients: readonly SavedRecipient[]): RecipientMention {
  if (!recipients.length || !text.trim()) return { kind: 'NONE' };
  const haystack = folded(text);
  // Every place each label is written, as spans of the folded message; a shorter name counts only where it is not part of a longer one
  // ("Carteira" inside "Carteira da Ana"), so "pra Ana, não pra Mariana" names both and is a question.
  const spans = (key: string): (readonly [number, number])[] => {
    const out: (readonly [number, number])[] = [];
    for (let at = haystack.indexOf(` ${key} `); at >= 0; at = haystack.indexOf(` ${key} `, at + 1)) out.push([at + 1, at + 1 + key.length]);
    return out;
  };
  // A label that is reserved (stored before its word became a network or token name) is listed and masked but never selects anything.
  const usable = recipients.filter(recipient => !reservedRecipientLabel(recipient.label));
  const exact = usable.map(recipient => { const key = recipientLabelKey(recipient.label); return { recipient, key, spans: key ? spans(key) : [] }; })
    .filter(entry => entry.spans.length).sort((a, b) => b.key.length - a.key.length);
  const kept: typeof exact = [];
  for (const entry of exact)
    if (entry.spans.some(([start, end]) => !kept.some(other => other.spans.some(([from, to]) => from <= start && end <= to)))) kept.push(entry);
  // A saved address written in full names that recipient too (the model only sees the marker, so FloFi resolves it here).
  const lower = text.toLowerCase();
  const pasted = recipients.filter(recipient => caseSensitiveAddress(recipient) ? text.includes(recipient.address) : lower.includes(recipient.address));
  const named = [...kept.map(entry => entry.recipient), ...pasted].filter((recipient, index, all) => all.findIndex(other => other.id === recipient.id) === index);
  if (named.length === 1) return { kind: 'ONE', recipient: named[0]! };
  if (named.length > 1) return { kind: 'CHOOSE', candidates: named };
  // A partial name ("carteira da empresa" for "Carteira da empresa Solana"): at least two words of a label, in order, from its start.
  const partial = usable.filter(recipient => partialNames(recipient.label).some(name => haystack.includes(` ${name} `)));
  return partial.length ? { kind: 'CHOOSE', candidates: partial } : { kind: 'NONE' };
}
/** The contacts a message names whole, by their name or by their address. The longest name wins, as in `matchSavedRecipients`: "Ana Paula" is not Ana. */
export function wholeRecipients(text: string, recipients: readonly SavedRecipient[]): readonly SavedRecipient[] {
  const found = matchSavedRecipients(text, recipients), fit = found.kind === 'NONE' ? [] : found.kind === 'ONE' ? [found.recipient] : found.candidates;
  return fit.filter(recipient => matchSavedRecipients(text, [recipient]).kind === 'ONE');
}
/** The leading word groups of a label of three or more words that count as writing it partially (two words up to all but one). A group that is
 * itself a reserved name ("arbitrum one" of "Arbitrum One Ana") never counts: it keeps its own meaning in a request. */
function partialNames(label: string): readonly string[] {
  const words = recipientLabelKey(label).split(' ').filter(Boolean);
  return (words.length > 2 ? Array.from({ length: words.length - 2 }, (_, index) => words.slice(0, index + 2).join(' ')) : [])
    .filter(name => !reservedRecipientLabel(name));
}
/** What leaves for a model provider: every saved label (and a saved address written in full) replaced by a neutral marker. */
export const SAVED_RECIPIENT_MARKER = '[saved recipient]';
export function maskSavedRecipients(text: string, recipients: readonly SavedRecipient[], references?: ReadonlyMap<string, string>): string {
  if (!recipients.length) return text;
  // Matched on the decomposed text so any accent or mark folds as the label key does ("Łódź", "Šimon", "São"); recomposed afterwards.
  let out = text.normalize('NFD');
  // Conversation-local aliases are display hints only. Partial matches never identify a contact.
  const marker = (recipient: SavedRecipient) => references?.get(recipient.id) ?? SAVED_RECIPIENT_MARKER;
  const phrases = recipients.flatMap(recipient => [{ phrase: recipientLabelKey(recipient.label), replacement: marker(recipient) },
    ...partialNames(recipient.label).map(phrase => ({ phrase, replacement: SAVED_RECIPIENT_MARKER }))]).filter(item => item.phrase)
    .sort((a, b) => b.phrase.length - a.phrase.length || Number(a.replacement === SAVED_RECIPIENT_MARKER) - Number(b.replacement === SAVED_RECIPIENT_MARKER));
  for (const { phrase, replacement } of phrases) {
    const letters = (word: string) => [...word].map(char => `${char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\p{M}*`).join('');
    // Each letter takes its own marks; a separator starts with a non-mark, so no input can be split two ways (no backtracking blow-up).
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${phrase.split(' ').map(letters).join('(?:[^\\p{L}\\p{N}\\p{M}]\\p{M}*)+')}(?![\\p{L}\\p{N}])`, 'giu');
    out = out.replace(pattern, replacement);
  }
  for (const recipient of recipients)
    out = caseSensitiveAddress(recipient) ? out.split(recipient.address).join(marker(recipient)) : out.replace(new RegExp(recipient.address, 'gi'), marker(recipient));
  return out.normalize('NFC');
}
/** A short, display-only form of a saved recipient for lists and chips: label, ecosystem and the first/last characters of the address. */
export const recipientChip = (recipient: SavedRecipient): string =>
  `${recipient.label} · ${SAVED_RECIPIENT_ECOSYSTEM_NAME[recipient.ecosystem]} · ${recipient.address.slice(0, 6)}…${recipient.address.slice(-4)}`;

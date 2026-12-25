// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: how a model takes part in what a person asks of their own account: contacts, wallets, saved plans, notifications, preferences, activity and the pages of the app.
 * It names the operation in closed fields and its part of the turn is over: FloFi reads, checks, does and answers where the person is (`domain/account-actions.ts`). No name, address, plan or result
 * comes back here. They stand beside the other tools of the person's own data, so both providers have them from the first round, and are read by `readAccountCall`.
 */
import { ACCOUNT_PAGES, ACCOUNT_TOOL_NAMES, PLAN_OPS, RECIPIENT_OPS, SETTING_OPS, SETTING_VALUES, WALLET_OPS, type AccountToolName } from '../domain/account-actions';
import { SAVED_RECIPIENT_ECOSYSTEMS } from '../domain/saved-recipients';

type Property = Readonly<Record<string, unknown>>;
const text = (description: string): Property => ({ type: 'string', description }), oneOf = (values: readonly string[], description?: string): Property => ({ type: 'string', enum: [...values], ...description ? { description } : {} });
const PLACE: Property = { type: 'integer', description: 'Its number in the list FloFi showed last, from 1.' }, NETWORK = oneOf(SAVED_RECIPIENT_ECOSYSTEMS, 'Only when they named the network. EVM is Ethereum, Base, Arbitrum and alike.');
const which = (about: string): Property => oneOf(['CURRENT', 'LAST'], `CURRENT: ${about}. LAST: the one just discussed.`);
const tool = (name: AccountToolName, description: string, properties: Readonly<Record<string, Property>>, required: readonly string[] = ['op']): Readonly<Record<string, unknown>> =>
  Object.freeze({ type: 'function', name, strict: false, description, parameters: { type: 'object', additionalProperties: false, required: [...required], properties } });
/** All of them, in the order of `ACCOUNT_TOOL_NAMES`. */
export const ACCOUNT_TOOLS: readonly Readonly<Record<string, unknown>>[] = Object.freeze([
  tool('manage_recipients', 'The user\'s saved contacts: a name for a public address. Use it to list or show them, save one, rename it, change its address or remove it. Not to send money to one.', {
    op: oneOf(RECIPIENT_OPS, 'LIST also shows one contact, when ref says which.'), ref: text('Which contact: its marker exactly as written, such as [#2], or the name as the user wrote it.'), place: PLACE, which: which('the one on screen'),
    label: text('SAVE, RENAME: the new name as the user wrote it, markers included. Never invent one: leave it out and FloFi asks.'), address: text('SAVE, CHANGE_ADDRESS: the address, copied exactly from the user\'s message. Never complete, correct or shorten it.'), ecosystem: NETWORK }),
  tool('manage_wallets', 'The user\'s own wallets. Use it to list them, use another one, connect, rename or remove one, create or import one, or show their own address to receive.', {
    op: oneOf(WALLET_OPS, 'SELECT: use another of their wallets. RECEIVE: their own address. CREATE and IMPORT open the page for it.'), ref: text('Which wallet: its name, its app (MetaMask) or the end of its address, as the user wrote it.'), place: PLACE,
    which: which('the wallet in use'), label: text('RENAME: the new name as the user wrote it.'), ecosystem: NETWORK }),
  tool('manage_plans', 'The user\'s saved plans (workflows kept to run again). Use it to list, save the open one, open, rename, copy, archive or delete one, start an empty one, or simulate a saved one again.', {
    op: oneOf(PLAN_OPS, 'PREPARE: open a saved plan and simulate it. NEW: an empty plan.'), ref: text('Which plan: its name as the user wrote it.'), place: PLACE, which: which('the plan open now'), label: text('SAVE, RENAME, DUPLICATE: the name as the user wrote it. Leave it out when they gave none.') }),
  tool('manage_settings', 'Settings of the app: the Telegram connection for alerts, the language of the app and its theme.', {
    op: oneOf(SETTING_OPS), value: oneOf(SETTING_VALUES, 'LANGUAGE: EN or PT, the only two. THEME: LIGHT or DARK.') }),
  tool('show_activity', 'What the user has run in FloFi: their latest transactions and how each ended. FloFi can read it.', {
    repeat: oneOf(['SWAP'], 'Only for "repeat my last swap": FloFi finds and offers it.') }, []),
  tool('open_page', 'Shows a button to a page of FloFi, for what is not done from the chat: exporting a key, sign-in methods, deleting the account, cards, passkeys, privacy, support. Also when the user asks where something is or to open a page.', {
    page: oneOf(ACCOUNT_PAGES) }, ['page']),
]);
/** What the agent is told of them, one paragraph of `# Knowledge and facts`. */
export const ACCOUNT_INSTRUCTION = `- The user's own account (contacts, wallets, saved plans, notifications, language and theme, activity, the pages of the app): ${ACCOUNT_TOOL_NAMES.join(', ')} do what they ask; call the one that fits at once. `
  + 'FloFi finds what it is about, asks for what is missing, does it or shows the button for it. You receive nothing: never say it was done, and never guess a name, an address or which one they mean. '
  + 'A contact\'s marker, such as [#1], goes back as it is. What needs a private key or a seed phrase is on a page: open_page.';

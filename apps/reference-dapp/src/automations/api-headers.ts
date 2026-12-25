// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-AUTOMATION-001: the server-to-server header of automation approval calls (BFF → Railway API): the wallets the browser proved,
 * as `namespace:address` joined by commas (at most one per namespace). Set only by the BFF from the HttpOnly session cookies; the
 * browser never reaches the API, so it can never set it. (Owner operations use the saved-workflow owner header.)
 */
export const APPROVAL_PRINCIPALS_HEADER = 'x-flofi-wallet-principals';
/**
 * BUILD-FLOFI-TOKEN-SELECTOR-WORKSPACE-001 (P06): the FloFi account of the BFF's verified account session (`acct_…`), sent with automation owner
 * operations so the Telegram link can be the account's (every wallet it verifiably holds). Set only by the BFF from the sealed HttpOnly account
 * session; the browser never reaches the API. It grants notification linking only, never wallet or transaction authority.
 */
export const NOTIFICATION_ACCOUNT_HEADER = 'x-flofi-notification-account';
/**
 * BUILD-FLOFI-AUTOMATION-COMPLETE-001: what the web server can run for the owner's wallets (`workflow-runs/facts.ts`), as JSON. A recurring operation is handed off by this API and executed as a
 * workflow run on the web server, so the API plans it with the facts of the server that will operate it, never with its own. Server-to-server like the others; absent or unreadable: no runs.
 */
export const SEQUENCES_HEADER = 'x-flofi-sequences';

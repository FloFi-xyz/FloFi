// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-HARNESS-002 (P04): what a model may do after a read of FloFi did not answer, by the closed code it failed with. The sentence is FloFi's own and fixed: it holds nothing of the call, of a
 * provider or of the account, and never another token, network, amount or protocol. What the person asked for stays what they asked for, and anything else is a question to them.
 *
 * It takes the place of a round: a model that got a code alone asked `explain_failure` what it meant. Pure: no import.
 */
export const NEXT = Object.freeze({
  CORRECT: 'Correct what it names and call it again. If only the user can give the value, ask them.',
  AGAIN: 'It did not answer in time. Call it once more with the same arguments; if it fails again, say so.',
  DOWN: 'The source is not answering now. Say so, and never answer from memory.',
  OFF: 'FloFi does not have this source here. Say that it cannot show it.',
  LIMITED: 'No more reads of this source for now. Answer with what you have and say what you could not check.',
  NETWORK: 'FloFi does not work with that network. get_capabilities lists the ones it has; another one is a question to the user, never your choice.',
  NOT_THERE: 'FloFi does not do that on that network. Say so; get_capabilities says what it does there.',
  TOKEN: 'FloFi finds no such token there. Use another name or contract only if the user gave one; otherwise ask which they mean.',
  WHICH: 'It may be more than one token, or a currency and not a token. resolve_asset gives the candidates: ask the user which one.',
  CATALOG: 'The list of tokens could not be read now, which is no proof that the token does not exist. Say so.',
  AMOUNT: 'It takes a plain number above zero, such as "1.5". If the user gave none, ask.',
  NO_ROUTE: 'No provider takes this pair and amount now; find_routes says why for each. Tell the user which part is not possible. Another amount, token or network is only a question to them.',
  CHOOSE: 'These routes cannot be ranked on total cost. Show them with find_routes and let the user choose the provider.',
  ONE_NETWORK: 'This reads routes between two networks. For a swap on one network propose the swap as the user said it: Simulate reads its quote.',
  NOT_FOUND: 'Nothing was found for exactly that. Say so, or search again if the user gave another name.',
  REWORD: 'The documents do not hold this in these words. Try once more in other words, or without the protocol. Then say that FloFi\'s documents do not cover it; what you add from general knowledge is no source.',
  NO_DOCUMENTS: 'FloFi\'s documents cannot be read now. Answer what is general knowledge, say that you could not check the documentation, and name no source.',
  NO_CONTEXT: 'The page sent no such state. Say that you cannot see it, never what it may be.',
  ANSWERED: 'This same call was answered above in this turn and would say the same. Use that answer, change the arguments, or tell the user.',
  NEXT_ROUND: 'There was no room for it in this reply. Call it again in the next one if you still need it.',
  FEWER: 'One message has no room for that many side by side, and none was shown. Call it again now with fewer of them or without lumpSum, and tell the user that the others can come next.',
  NO_MORE: 'No more calls in this turn. Answer with what you have and say what you could not check.',
  TELL: 'Tell the user plainly that FloFi could not do this, and what they can do instead. Never put something else in its place.',
} as const);
type Next = keyof typeof NEXT;
/** The first that fits says it. A code nobody listed is told to the person: nothing is tried in its place. */
const BY_CODE: readonly (readonly [RegExp, Next])[] = Object.freeze([
  [/^ARGUMENTS_INVALID$|^VALUE_(?:INVALID|MISSING)$|^ADDRESS_NOT_SAID$|^ASSET_NOT_LISTED$|^SCENARIO_(?:UNKNOWN|NOT_TESTED)$|^ALLOCATION_(?:UNKNOWN|NOT_100)$|^TOOL_ARGUMENTS_INVALID$|_REQUEST_INVALID$|^STRATEGY_JSON_INVALID$|^CODE_INVALID$|^LENDING_COLLATERAL_ONLY_FOR_BORROW$/, 'CORRECT'],
  [/^DOCUMENTS_NOT_FOUND$/, 'REWORD'], [/^DOCUMENTS_UNAVAILABLE$/, 'NO_DOCUMENTS'],
  [/^ALREADY_ANSWERED$/, 'ANSWERED'], [/^TOOL_BUDGET_EXHAUSTED$|_LIMITED$/, 'LIMITED'],
  [/^UNIVERSAL_ROUTES_NOT_COMPARABLE$/, 'CHOOSE'], [/^SAME_NETWORK$/, 'ONE_NETWORK'], [/^AMOUNT_INVALID$/, 'AMOUNT'],
  [/CATALOG_UNAVAILABLE$|REGISTRY_UNAVAILABLE$/, 'CATALOG'], [/^(?:NETWORK_UNKNOWN|NETWORK_NOT_IN_SCOPE|TEST_NETWORK_NOT_AVAILABLE)$|ASSET_NETWORK_UNKNOWN$/, 'NETWORK'],
  [/^(?:NO_CAPABILITIES_ON_NETWORK|ACTION_NOT_ON_NETWORK|AGENT_ROLLOUT_NOT_APPROVED|NO_UNIVERSAL_ROUTE_FOR_NETWORK|ASSET_SWAP_UNSUPPORTED)$/, 'NOT_THERE'],
  [/ASSET_(?:AMBIGUOUS|FIAT)$/, 'WHICH'], [/ASSET_(?:UNKNOWN|INVALID_REFERENCE)$/, 'TOKEN'], [/_CONTEXT_UNAVAILABLE$/, 'NO_CONTEXT'], [/_NOT_ENABLED$|_OFF$|_NOT_CONFIGURED$/, 'OFF'], [/^MARKET_UNKNOWN$|_NOT_FOUND$/, 'NOT_FOUND'],
  [/_TIMEOUT$|^ROUTE_COMPARISON_INCOMPLETE$|^TOOL_FAILED$/, 'AGAIN'], [/_UNAVAILABLE$|_FAILED$|^PRICE_STALE$|^MARKET_DATA_/, 'DOWN'],
  [/^(?:NO_ROUTE|NO_RECOMMENDED_ROUTE|BELOW_MINIMUM|ABOVE_MAXIMUM|INSUFFICIENT_LIQUIDITY|SUPPORTED_BY_PROVIDER|LIVE_QUOTE|TEMPORARILY_UNAVAILABLE|INTERNAL_ERROR|UNSUPPORTED)$/, 'NO_ROUTE'],
]);
const kindOf = (code: string): Next => BY_CODE.find(([codes]) => codes.test(code))?.[1] ?? 'TELL';
/** A tool FloFi does not have, or an answer it holds back, is no failure of a read: nothing is suggested. */
const SILENT: ReadonlySet<string> = new Set(['TOOL_NOT_ALLOWED', 'TOOL_UNKNOWN', 'TOOL_OUTPUT_WITHHELD']);
export const nextFor = (code: string): string | null => SILENT.has(code) ? null : NEXT[kindOf(code)];
/** Whether the same call may be made once more in the turn: only a source that did not answer may answer the next time. */
export const mayAnswerNext = (code: string): boolean => ['AGAIN', 'DOWN', 'CATALOG', 'NO_DOCUMENTS'].includes(kindOf(code));

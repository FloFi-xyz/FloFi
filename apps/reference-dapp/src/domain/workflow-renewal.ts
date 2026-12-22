// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-PRODUCT-FIX-008 (P06): whether a chat request belongs to the workflow on the Canvas or starts its own. One conversation carries several
 * independent workflows: once the one shown has ended, a new operation never becomes one more step of it, so it cannot take over its completed state, its
 * transactions, its Review or its simulation. Pure: the caller (`state/flofi-conversation.ts`) says whether the workflow has ended.
 *
 *   an edit (SET_…, REMOVE, CONNECT …) or a step that uses an earlier step by id   belongs to the workflow it names
 *   a new action, a composition or a position operation                            is a new operation, unless the person asked to extend this workflow
 *
 * What a person means by their words only chooses what the request is read against (the workflow, or an empty one); the command decides the rest, so an
 * informational answer never touches the Canvas.
 */
import type { Command } from './commands';
import type { Workflow } from './initial-workflow';
import { readStepEdit } from './step-reference';

/** A command that adds an operation of its own, and names no step of this workflow. */
export function addsOperation(command: Command, workflow: Workflow): boolean {
  if (!/^(ADD|AUTHOR|MANAGE)(_|$)/.test(command.type)) return false;
  const ids = new Set(workflow.nodes.map(node => node.nodeId));
  const names = (value: unknown): boolean => typeof value === 'string' ? ids.has(value) : Array.isArray(value) ? value.some(names)
    : Boolean(value) && typeof value === 'object' && Object.values(value as object).some(names);
  return !names(command);
}

const words = (text: string) => text.normalize('NFC').toLowerCase().replace(/[“”"'’]/g, '').replace(/\s+/g, ' ').trim();
/** "Add a step to this workflow", "swap the ETH I received": the operation asked for continues the workflow shown. */
const EXTENDS = new RegExp(['\\b(this|the|my|current|same) (workflow|plan|flow|canvas)\\b', '\\badd (another|one more|a|an|more) ?(step|action|recipient)s?\\b', '\\b(received|output of|the result)\\b',
  '\\b(est[ea]|ess[ea]|nest[ea]|ness[ea]|dest[ea]|dess[ea]|o|no|ao|meu|mesmo) (fluxo|workflow|plano|canvas)\\b', '\\b(adicion\\w+|acrescent\\w+|inclu\\w+) (mais )?(um|uma|outro|outra) (passo|etapa|ação|acao|destinatário|destinatario)',
  '\\b(recebi|recebemos|recebid[oa]s?|resultado)'].join('|'), 'u');
/** "Change the amount", "make it 2": an edit. Removing liquidity is an operation, never an edit of the workflow. */
const EDITS = new RegExp(['\\b(change|edit|modify|update|adjust|increase|decrease|reduce|raise|lower|delete|replace|undo|instead)\\b', '\\bset\\b(?! up)', '\\bmake it\\b', '\\bremov\\w+(?!.*(liquid|posi))', '\\b(alter[ae]|mud[ae]|edit[ae]|ajust[ae]|aument[ae]|diminu[ai]|reduz|defin[ae]|atualiz[ae]|corrij|corrig|modifi|exclu|substitu|desfa)', '\\btro(c|qu)\\w+ (o valor|a quantidade|o montante|a rede|o token)\\b', '\\bem vez d'].join('|'), 'u');
export const extendsCurrentWorkflow = (text: string): boolean => EXTENDS.test(words(text));
export const aboutCurrentWorkflow = (text: string): boolean => extendsCurrentWorkflow(text) || EDITS.test(words(text)) || readStepEdit(text) !== null;
/** Words that ask for an operation (EN/PT). They only decide that the request is read on its own; they author nothing. */
const OPERATION = new RegExp('(^|[^\\p{L}])(' + ['swap', 'trade', 'exchange', 'convert', 'bridge', 'send', 'transfer', 'pay', 'supply', 'deposit', 'lend', 'borrow', 'repay', 'withdraw', 'buy', 'sell', 'wrap', 'unwrap', 'provide', 'collect', 'long', 'short',
  'troc\\p{L}*', 'troqu\\p{L}*', 'convert\\p{L}*', 'envi\\p{L}*', 'mand\\p{L}*', 'transfer\\p{L}*', 'pag\\p{L}*', 'deposit\\p{L}*', 'empr[eé]st\\p{L}*', 'emprest\\p{L}*', 'tom\\p{L}* emprest\\p{L}*', 'sac\\p{L}*', 'saqu\\p{L}*', 'retir\\p{L}*', 'compr\\p{L}*', 'vend\\p{L}*',
  'ponte', 'liquidez', 'liquidity', 'colet\\p{L}*'].join('|') + ')(?=$|[^\\p{L}])', 'u');
/** "Close my SOL perp position": an operation of its own; "close it" is about what the conversation just showed. */
const CLOSES = /(?:^|[^\p{L}])(?:close|fech\p{L}*|encerr\p{L}*) (?!(?:it|them|this|that|el[ea]s?|ess[ea]s?|isso|isto)(?=$|[^\p{L}]))/u;
/** "What did the swap cost?", "Quanto paguei no swap?", "show my long positions": a question, which is about the workflow shown whatever operation it names. */
const QUESTION = /^(?:(?:and|so|but|e|então|mas),? )?(?:what|whats|how|why|when|where|which|who|did|does|do i|is|are|was|were|has|have|quant[oa]s?|qual|quais|como|por ?qu[eê]|quando|onde|quem|o que|foi|foram|show|list|check|see|mostr\p{L}*|vej\p{L}*|ver|consult\p{L}*)(?=$|[^\p{L}])/u;
export const asksForOperation = (text: string): boolean => !QUESTION.test(words(text)) && (OPERATION.test(words(text)) || CLOSES.test(words(text)));

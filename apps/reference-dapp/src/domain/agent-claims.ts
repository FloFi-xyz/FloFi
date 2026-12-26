// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-HARNESS-002 (P05): whether a reply of the model says that FloFi has just done something for the person: saved, created, changed, deleted, sent or signed it. FloFi reads this only of a
 * turn in which the model called nothing that does any of it (`server/copilot-agent.ts`), so such a sentence has nothing behind it.
 *
 * It checks the model's own words, as `withoutUnreadRates` checks its rates. It never reads what a person wrote and decides nothing about what they want: all that follows is that the model is told, once,
 * that nothing was called, and answers again. It is narrow on purpose. A sentence counts only when it states a finished act on one of FloFi's own things. A question, a condition, a negation, an offer, an
 * earlier time and a quote do not. A claim it misses is shown as the model wrote it, and what FloFi did is still said by FloFi alone.
 *
 * English and Brazilian Portuguese, the languages of FloFi. Pure.
 */
const WORD = '(?![\\p{L}])', START = '(?<![\\p{L}])';
/** The things of FloFi a turn can write or start. */
const THING = new RegExp(`${START}(?:contacts?|recipients?|address(?:es)?|alerts?|automations?|guardians?|workflows?|plans?|wallets?|transfers?|transactions?|payments?|swaps?|bridges?|deposits?|orders?|contatos?|destinat[áa]rios?|endere[çc]os?|alertas?|automa[çc](?:[ãa]o|[õo]es)|fluxos?|planos?|carteiras?|transfer[êe]ncias?|transa[çc](?:[ãa]o|[õo]es)|pagamentos?|trocas?|pontes?|dep[óo]sitos?|ordens?|ordem)${WORD}`, 'iu');
const EN_DONE = '(?:saved|created|scheduled|updated|renamed|deleted|removed|paused|resumed|activated|sent|submitted|signed|executed|confirmed|completed)';
const PT_DONE = '(?:salv|cri|agend|atualiz|renome|apag|remov|paus|retom|ativ|envi|submet|assin|execut|confirm|conclu)';
/** Somebody did it: "I've saved", "FloFi created"; "salvei", "a FloFi criou"; "Done! … saved". */
const DONE = new RegExp([`${START}(?:I|we|FloFi)(?:['’]ve| have| has)?(?: (?:just|already|now|successfully))* ${EN_DONE}${WORD}`, `^\\W*(?:done|all set)${WORD}[^.!?\\n]*?${EN_DONE}${WORD}`, `${START}${PT_DONE}(?:ei|i)${WORD}`, `${START}FloFi (?:j[áa] |acabou de )?${PT_DONE}(?:ou|eu|iu|ar|er|ir)${WORD}`,
  `^\\W*(?:pronto|feito)${WORD}[^.!?\\n]*?${PT_DONE}[aí]?(?:do|da|o|a)${WORD}`].join('|'), 'iu');
/** It was done, by nobody named: "the alert was created", "your transfer has been sent", "is now active"; "o alerta foi criado", "já está salvo". It says that of its subject, so only a thing of FloFi's there is one: "Aave was created in 2017 and pays on deposits" is about Aave. */
const WAS_DONE = new RegExp([`${START}(?:has|have) been (?:successfully )?${EN_DONE}${WORD}`, `${START}(?:was|were) (?:successfully )?${EN_DONE}${WORD}`, `${START}(?:is|are) now (?:active|live|${EN_DONE})${WORD}`,
  `${START}(?:foi|foram) ${PT_DONE}[aí]?(?:do|da|dos|das|vo|va|vos|vas|o|a|os|as)${WORD}`, `${START}(?:j[áa] est[áa]|est[áa] agora|agora est[áa]) (?:${PT_DONE}[aí]?(?:do|da|o|a)|ativ[oa])${WORD}`].join('|'), 'iu');
/** The subject of it: the words before the verb, in its own clause, or in Portuguese the ones right after ("foi criado o alerta"). */
const subjectOf = (sentence: string, from: number, to: number): string => `${sentence.slice(0, from).split(/[,;:()]|\s[–—-]\s/).at(-1)!} ${/^\s+(?:o|a|os|as|um|uma|seu|sua|seus|suas)\s+\S+/iu.exec(sentence.slice(to))?.[0] ?? ''}`;
/** What makes a sentence something else than a report, said before the act: a negation, a condition, an offer. "I created the alert: it tells you when…" is still one. */
const NOT_A_REPORT = new RegExp(`${START}(?:not|never|nothing|no|if|once|when|after|before|until|unless|would|will|can|could|should|may|n[ãa]o|nunca|nada|nenhum[a]?|se|assim que|quando|depois|antes|at[ée]|caso|seria|ser[áa]|pode|posso|quer|deseja)${WORD}|n['’]t${WORD}`, 'iu');
/** And a time that is not now, wherever it is said. */
const EARLIER = new RegExp(`${START}(?:earlier|previously|yesterday|last (?:week|month|time)|ago|yet|ontem|anterior(?:mente)?|h[áa] \\d+|ainda|(?:in|since|em|desde) (?:19|20)\\d\\d)${WORD}`, 'iu');
/** Whether the reply holds such a sentence. */
export function claimsDone(reply: string): boolean {
  const prose = reply.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/["“”«»][^"“”«»\n]{0,300}["“”«»]/g, ' ');
  return (prose.match(/[^.!?\n]+[.!?]*/g) ?? []).map(sentence => sentence.trim()).some(sentence => {
    const by = DONE.exec(sentence), was = by ? null : WAS_DONE.exec(sentence), act = by ?? was;
    return act !== null && !/\?$/.test(sentence) && THING.test(was ? subjectOf(sentence, was.index, was.index + was[0].length) : sentence) && !NOT_A_REPORT.test(sentence.slice(0, act.index + act[0].length)) && !EARLIER.test(sentence);
  });
}
/** What FloFi says in the place of such a reply when the model did not correct it. */
export const nothingDoneText = (language: 'EN' | 'PT'): string => language === 'PT' ? 'Nada foi feito ainda. Peça de novo.' : 'Nothing was done yet. Please ask again.';

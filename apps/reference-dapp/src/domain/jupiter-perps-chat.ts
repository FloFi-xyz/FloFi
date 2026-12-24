// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_PERPS_MAINNET } from '@defi-workflow-engine/action-registry';
import type { JupiterPerpsMarketId, JupiterPerpsSideId } from '@defi-workflow-engine/workflow-contracts';
import { perpsUsdAmount } from './jupiter-perps-presentation';
import { canonicalPerpsLeverage, JUPITER_PERPS_DEFAULT_SLIPPAGE, type JupiterPerpsCloseInput, type JupiterPerpsOpenInput } from './jupiter-perps-authoring';
import { changedAmount, type AgentAmountChange } from './agent-typed';
import { amountReadings } from './written-number';

/**
 * BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the Chat's deterministic reading of a Jupiter Perps request, in English and Portuguese. No model reads
 * these sentences and nothing is guessed:
 *
 *   Open a SOL long with 20 USDC collateral and 2x leverage.     Abra um long de SOL com 20 USDC de colateral e alavancagem de 2x.
 *   Open a BTC short with 20 USDC and 3x leverage.                Abrir short de BTC com 20 USDC e 3x.
 *   Show my open perpetual positions.                             Mostre minhas posições abertas de perpétuos.
 *   Close my SOL long position.                                   Feche minha posição long de SOL.
 *
 * An open needs its market (SOL, BTC or ETH), its direction, its USDC input collateral and its leverage: whatever the sentence does not state is
 * asked, one question at a time; direction and leverage are never chosen for the owner. A close is resolved against the positions the protocol
 * reports for the connected wallet (`resolvePerpsClose`): one match is prepared, several are asked, none is said. Only a market open and a full
 * close exist here: limit orders, take profit / stop loss, a partial close and margin changes are refused as unsupported, never approximated.
 *
 * V2 Build 001: questions about the actual positions ("fui liquidada?", "what is my current PnL?") are read-only `INFO` turns answered from a fresh
 * protocol read, and a close is resolved against what the conversation is about ("remove minha posição" → "perps", "fecha ela" after a positions
 * read). Conditions, schedules, cancellations, advice, limits and partial shares never become an operation.
 */
export type PerpsLanguage = 'EN' | 'PT';
type Text = Readonly<Record<PerpsLanguage, string>>;
type Options = Readonly<Record<PerpsLanguage, readonly string[]>>;
export type PerpsDraft = { readonly market?: JupiterPerpsMarketId; readonly side?: JupiterPerpsSideId; readonly collateral?: string; readonly leverage?: string;
  readonly slippage?: string };
export type PerpsField = 'market' | 'side' | 'collateral' | 'leverage';
/** One position the owner may close, as the protocol reported it (display values only; the position account identifies it). */
export type PerpsCandidate = { readonly position: string; readonly market: JupiterPerpsMarketId; readonly side: JupiterPerpsSideId;
  readonly sizeUsd: string; readonly createdTime?: number };
export type PerpsQuestion =
  | { readonly kind: 'OPEN'; readonly field: PerpsField; readonly draft: PerpsDraft }
  | { readonly kind: 'CLOSE'; readonly candidates: readonly PerpsCandidate[]; readonly slippage: string }
  /** Build 006: which value of the prepared plan to change ("Alterar para 5": the collateral or the leverage?), or what to change at all. */
  | { readonly kind: 'EDIT'; readonly plan: JupiterPerpsOpenInput; readonly value: string | null }
  /**
   * V2 Build 001: which kind of position a close names ("remove minha posição" with nothing about Perps yet): the owner's own words are kept in
   * `request` and resolved again once the kind is known, never replaced by a positions listing. `jupiter`: the owner answered "Jupiter" alone, which
   * names Jupiter Perps or Jupiter Lend.
   */
  | { readonly kind: 'TARGET'; readonly request: string; readonly jupiter: boolean };
export type PerpsCloseRequest = { readonly market: JupiterPerpsMarketId | null; readonly side: JupiterPerpsSideId | null; readonly slippage: string };
/** V2 Build 001: a read-only question about the owner's actual Perps positions, answered from a fresh protocol read (never the plan, never a guess). */
export type PerpsInfoTopic = 'LIQUIDATED' | 'LIQUIDATION_PRICE' | 'NEAR_LIQUIDATION' | 'PNL' | 'OPEN_STATUS' | 'COLLATERAL' | 'LEVERAGE' | 'ENTRY';
export type PerpsInfoRequest = { readonly topic: PerpsInfoTopic; readonly market: JupiterPerpsMarketId | null; readonly side: JupiterPerpsSideId | null };
/**
 * V2 Build 001: what the conversation already establishes about Jupiter Perps (the caller's state, never this reader's guess).
 * `active`: a Perps step on the plan, a Perps run of this workflow, or a Perps positions read in this conversation for the connected wallet.
 * `focus`: that read (or a sent Perps run) is the latest thing the conversation is about, so "close it", "remove" or "fui liquidada?" refer to it.
 * `offered`: Jupiter Perps is served here for a connected Solana wallet, so a close that names no kind of position may be a Perps one.
 */
export type PerpsContext = { readonly active: boolean; readonly focus?: boolean; readonly offered?: boolean };
export type PerpsTurn =
  | { readonly kind: 'NONE' }
  | { readonly kind: 'CANCELLED'; readonly text: Text }
  | { readonly kind: 'REFUSED'; readonly text: Text; readonly open: PerpsQuestion | null }
  | { readonly kind: 'ASK'; readonly open: PerpsQuestion; readonly text: Text; readonly options: Options }
  /** `edited`: Build 006, the plan's own values this turn changed (the step is replaced, never duplicated; it must be simulated and reviewed again). */
  | { readonly kind: 'OPEN'; readonly input: JupiterPerpsOpenInput; readonly edited?: readonly PerpsField[] }
  | { readonly kind: 'POSITIONS' }
  | { readonly kind: 'CLOSE'; readonly request: PerpsCloseRequest }
  | { readonly kind: 'CLOSE_SELECTED'; readonly input: JupiterPerpsCloseInput }
  /** V2 Build 001: a read-only question about the actual positions (read fresh by the caller). */
  | { readonly kind: 'INFO'; readonly request: PerpsInfoRequest }
  /** V2 Build 001: the owner named another kind of position for the close FloFi asked about: the other readers get the request with that answer. */
  | { readonly kind: 'HANDOFF'; readonly text: string };

const P = JUPITER_PERPS_MAINNET;
const NONE: PerpsTurn = Object.freeze({ kind: 'NONE' });
/** Lower case, no diacritics ("posições" → "posicoes"), single spaces: the grammar below is written against this form. */
const plain = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[‘’ʼ`´]/g, "'").toLowerCase().replace(/\s+/g, ' ').trim();
// Build 005: a whole written number, separators included ("1.000,50"), never a piece of one ("5" inside "2..5", "000" inside "1,000"); its readings
// decide (`decimal`).
const NUMBER = String.raw`(?<![\w.,])([0-9]+(?:[.,][0-9]+)*)(?![0-9]|[.,][0-9])`;
/** Build 005: a number written with doubled separators ("2..5x", "20,,5 USDC"): refused, never read from one of its parts. */
const MALFORMED = /(?<![\w])[0-9][0-9.,]*(?:[.,]\s*[.,])[0-9.,]*\s*(x|usdc|%|bps|times|vezes)?/;
/** Build 005: the slippage phrases FloFi reads ("slippage 1%", "slippage to 50 bps", "1% de slippage"): the same for reading and for telling a slippage
 * from a share of a position (a partial close). */
const SLIPPAGE_FIRST = () => new RegExp(String.raw`\bslippage:?(?:\s+(?:of|de|max|maximo|maximum|to|para|pra)){0,3}:?\s+${NUMBER}\s*(bps|%)`, 'g');
const SLIPPAGE_AFTER = () => new RegExp(String.raw`${NUMBER}\s*(bps|%)\s+(?:de\s+|of\s+)?(?:max(?:imo|imum)?\s+)?slippage\b`, 'g');
/** Build 005: a minus sign or dash before a number ("-5 USDC", "−2x"): never read as the positive amount. */
const NEGATIVE = /(?:^|[^\w.])[\p{Pd}−➖⁻₋˗]\s*[0-9]/u;
const LONG = /\b(?:long|comprad[oa])\b/, SHORT = /\b(?:short|vendid[oa])\b/;
const PERP = /\bperp(?:s|etual|etuals|etuais|etuo|etuos|etua|etuas)?\b/;
const POSITION = /\b(?:positions?|posic(?:ao|oes))\b/;
const READ = /\b(?:show|list|view|see|check|display|what|which|do i have|mostr(?:e|ar|a)|list(?:e|ar|a)|ver|veja|quais|qual|exib(?:a|ir|e)|consult(?:e|ar|a)|tenho)\b/;
const OWN = /\b(?:my|mine|i have|minhas?|meus?|tenho|open|abert[oa]s?)\b/;
const CLOSE = /\b(?:close|exit|fech(?:e|ar|a)|encerr(?:e|ar|a)|zer(?:e|ar|a)|sair|saia)\b/;
const OPEN = /\b(?:open|enter|go|buy|sell|abr(?:a|ir|e)|entr(?:e|ar)|compr(?:e|ar)|vend(?:a|er)|operar|opere)\b/;
/** Build 004: a position of another kind (liquidity, a pool, lending): never read as a Jupiter Perps position, whatever the conversation is about. */
const OTHER_POSITION = /\b(?:liquidity|liquidez|pools?|lp|ranges?|faixas?|lend\w*|borrow\w*|emprest\w*|supply|deposit\w*|kamino|orca|uniswap|aave|whirlpools?|vaults?|cofres?|stak\w*|jlp|raydium|meteora|marginfi|solend|jito|marinade|morpho|compound|spark|pendle|lido|farm\w*|yield|rendimento)\b/;
const CANCEL = /^(?:cancel|cancelar|cancela|never ?mind|forget it|deixa|deixa pra la|esquece|esqueca|stop|parar)[.!]?$/;
const LEVERAGE_WORD = /\b(?:leverage|alavancagem|alavancad[oa])\b/;
const UNSUPPORTED_ORDER = /\b(?:limit|limite|stop|stop ?loss|take ?profit|tp|sl|trigger|gatilho|trailing)\b/;
// V2 Build 001: spelled-out shares ("fifty percent", "vinte por cento"), "partly", "a fraction", "uma parte" are partial too, never a full close.
const PARTIAL = /\bmei[ao]\s+(?:a\s+)?(?:posicao|position|long|short|trade|operacao|dela|dele)\b|\b(?:half|halfway|partway|metade|partial(?:ly)?|partly|parcial(?:mente)?|part of|parte d[aeo]|uma parte|parte|some|most|portion|fraction|fracao|bit|little|piece|pouco|porcao|pedaco|maior parte|alguma parte|percent|percentage|por ?cento|porcentagem|pct)\b|[0-9]\s*%/;
const MARGIN = /\b(?:add|remove|deposit|withdraw|increase|decrease|take(?=.*\b(?:off|out|away|from)\b)|pull(?=.*\b(?:out|from)\b)|tir(?:e|ar|a|o)|adicion\w*|remov\w*|deposit\w*|sac\w*|retir\w*|aument\w*|reduz\w*|diminu\w*)\b.*\b(?:collateral|margin|colateral|margem|garantia)\b/;
/**
 * Build 006: a change to the prepared (unexecuted) plan: "Alterar para 1 USDC", "mude a alavancagem para 3x", "change the market to BTC", "switch to
 * short". Never "open"/"abra" (that is a new open, which replaces the plan as before) and never another kind of request.
 */
const EDIT = /\b(?:change|set|make|update|switch|edit|modify|alter|adjust|use|usar|utiliz(?:e|ar|a)|alter(?:e|ar|a|o)|mud(?:e|ar|a|o)|ajust(?:e|ar|a|o)|coloqu(?:e)|coloc(?:ar|a|o)|edit(?:e|ar|a|o)|modifiqu(?:e)|modific(?:ar|a|o)|corrij(?:a)|corrig(?:ir|e)|pass(?:e|ar|a) (?:para|pra))\b/;
/** A plan field named in the message ("troque a alavancagem para 3x": a change of this plan, not a swap). */
const PLAN_FIELD = /\b(?:collateral|colateral|margin|margem|garantia|leverage|alavancagem|market|mercado|direction|direcao|side|lado|slippage)\b/;
/**
 * Review (chat): another reader's request is never a plan edit, even with an edit verb ("set up a weekly DCA…", "set a price alert if BTC drops
 * below…", "schedule…", Buy Bitcoin): automations, alerts, schedules and purchases have their own readers.
 */
const OTHER_READER = /\b(?:dca|daily|weekly|monthly|every|recurring|schedul\w*|alert\w*|alerta\w*|watch|monitor\w*|notify|notifi\w*|below|above|drops?|rises?|diari\w*|semana\w*|mensal\w*|tod[oa]s?\s+(?:os|as)\b|cada|recorrente|agend\w*|avis\w*|abaixo|acima|cair|subir|buy|compr(?:e|ar|a))\b/;
/**
 * Review (wallet-execution): wallet or network talk ("switch to Solana", "change network to Ethereum", "mude a rede") is never a change of the plan's
 * market: the sidebar switches wallets and networks. A market is changed by its ticker or the word market/mercado.
 */
const NETWORK_TALK = /\b(?:network|networks|rede|redes|chain|wallet|carteira)\b/;
// A message that states a plan value ("collateral 5 USDC on Solana", "3x", "short", "market BTC") stays an edit: "on/na Solana" never names the
// market there. A ticker alone does not make wallet or network talk an edit ("switch to my ETH wallet" is about a wallet, review: chat).
const statesPlanValue = (input: string) => /[0-9]\s*(?:usdc|x)\b/.test(input) || LEVERAGE_WORD.test(input) || LONG.test(input) || SHORT.test(input) ||
  /\b(?:collateral|margin|colateral|margem|garantia|market|mercado)\b/.test(input);
const networkTalk = (input: string) => !statesPlanValue(input) && (NETWORK_TALK.test(input) || (/\b(?:solana|ethereum)\b/.test(input) && !/\b(?:sol|eth|btc|bitcoin)\b/.test(input)));
/** A question about the plan or anything else ("what is leverage?", "qual o preço do BTC?") is never a plan edit nor an answer to one. */
const QUESTION = /\?|^(?:what|whats|how|why|when|which|who|is|are|can|could|does|do|should|qual|quais|o que|oque|como|por que|porque|quando|quem|quanto|sera)\b/;
/** V2 Build 001: a polite request ("can you set the leverage to 3x", "pode mudar o colateral para 30 USDC") is an edit, never advice or a question. */
const asksQuestion = (input: string) => QUESTION.test(input) && !(POLITE.test(input) && !ADVICE.test(input));
// Build 005: "em N" is not relative by itself ("coloque a alavancagem em 3x" sets 3x); relative edits are read against the plan (`relativeEdit`).
const RELATIVE = /\b(?:by|mais|menos|minus|plus|more|less|higher|lower|extra|another|double|twice|triple|dobro|dobre|dobrar|triplo|metade|half|increase|decrease|raise|add|adicion\w*|acrescent\w*|remove|remov\w*|retir\w*|tir(?:e|ar|a)|subtract|take|sub(?:a|ir|e)|baix(?:e|ar|a)|abaix\w*|aument\w*|reduce|reduz\w*|reduc\w*|diminu\w*)\b|(?:^|[^\w.])\+\s*[0-9]/;
// Build 006 (review: chat): the direction comes only from an explicit verb, "+N", or the amount followed by more/less ("5 USDC more", "1x a menos"),
// never from a comparative alone ("more than 2x", "mais que 2x"): a limit or a complaint is not an increase.
const PLUS = /\b(?:add|increase|raise|adicion\w*|acrescent\w*|aument\w*|sub(?:a|ir|e))\b|(?:^|[^\w.])\+\s*[0-9]|[0-9][0-9.,]*\s*(?:usdc|x)?\s+(?:a\s+mais|more|higher|extra)\b/;
const MINUS = /\b(?:remove|decrease|reduce|subtract|retir\w*|remov\w*|tir(?:e|ar|a)|diminu\w*|reduz\w*|reduc\w*|baix(?:e|ar|a)|abaix\w*)\b|^lower\b|\btake\b(?=.*\b(?:off|away|out|from)\b)|[0-9][0-9.,]*\s*(?:usdc|x)?\s+(?:a\s+menos|less|lower)\b/;
/**
 * Build 006 (review: chat): a negation, a stated limit or a hypothetical about the plan ("never use more than 2x leverage", "I don't want to use 5x",
 * "não quero mais que 2x", "if I use 5x, what's my liquidation price", "e se eu usar 5x") is never an edit of it.
 */
const HEDGED = /\b\w+n't\b|\b(?:n|nah|nope|cannot|dont|cant|wont|didnt|doesnt|isnt|arent|wasnt|werent|wouldnt|shouldnt|couldnt|havent|hasnt|never|not|do not|nao|nunca|jamais|nem|evit\w*|than|at most|no more|up to|no maximo|mais (?:do )?que|menos (?:do )?que)\b|\bmax(?:imum|imo)?\s+(?:of\s+|de\s+)?[0-9]|[0-9]\s*x?\s+max(?:imum|imo)?\b/;
const HYPOTHETICAL = /^(?:if|what if|suppose|imagine|e se|se|caso)\b|\b(?:if i|if we|se eu|e se)\b/;
/**
 * Build 002 (Perps intent): a hypothetical about a close, an open or the positions ("suppose I close my SOL long", "hypothetically, close it",
 * "imagine I open a SOL long…", "e se eu fechasse…", "if I closed my SOL long") is a question for the other readers: never an operation. A
 * conditional instruction ("close my SOL long if it drops", "if SOL drops, close my long") stays one, refused as not available (`CONDITIONAL`).
 */
const WHAT_IF = /^(?:what if|suppose|supposing|imagine|imagina|hypothetically|theoretically|e se|supondo|suponha|hipoteticamente|teoricamente)\b|\b(?:hypothetical(?:ly)?|hipotetic\w*|theoretical(?:ly)?|in theory|em tese|teoricamente|what if|e se|let'?s say (?:that|i|we)|say (?:that )?(?:i|we)|assum(?:e|ing) (?:that )?(?:i|we)|pretend|fing(?:e|ir|indo)|digamos que|vamos supor|supor que|supoe|suponhamos|supondo que|suponha que|suppose|supposing|imagine|imagina|if (?:i|we) (?:closed|opened|exited|were to|had)|se eu (?:fechasse|abrisse|encerrasse|saisse|tivesse))\b|\b(?:fechasse|abrisse|encerrasse|saisse)\b/;
/**
 * Build 002: a question about the positions under a condition ("what would my PnL be if SOL dropped 10%?", "se o SOL cair 10%, fui liquidado?"):
 * not the current values. "Would you tell me my PnL?" and "qual seria meu PnL?" (polite) are still questions about now. ("Check if I was liquidated" was already left to the
 * other readers by `HYPOTHETICAL`'s "if I"; unchanged here.)
 */
const CONDITIONED = /\b(?:if|unless|caso|se)\b.*\b(?:drops?|dropped|falls?|fell|rises?|rose|goes|went|moves?|moved|reach(?:es|ed)?|hits?|crash\w*|pumps?|dumps?|cair|caisse|cai|subir|subisse|chegar|chegasse|bater|batesse|atingir|atingisse|despencar)\b/;
/**
 * Build 006 (final review: chat): a close or an open the owner says not to do ("don't close my SOL long", "não feche…", "never open…") is refused, and
 * a request for advice ("should I close my SOL long?", "how do I close a long?", "devo fechar…") is left to the other readers: neither prepares a step.
 * A polite request ("can you close my SOL long?") stays a request. A change of mind with a negation in the same message ("…I don't want the long
 * anymore, close my SOL long") is refused too (fail-closed, below): the owner is asked to say only what should be done.
 */
// Build 006 (final review, chat): fail-closed instead of a list of phrasings. Any negation anywhere in a message that would prepare a Perps step (a
// close, the answer to "which position?", an open, the answer to an open's question) refuses it; any question or request for advice is left to the
// other readers, unless it is a polite request ("can you close my SOL long?", "please…", "pode…").
// V2 Build 001: a bare "no" is a negation only where English uses it as one ("no, …", "no more", "no thanks"): in Portuguese it is "in the" ("abra
// um long no BTC", "feche meu long no SOL", "no 1"), and "no máximo" is a limit (HEDGED, `limitedFields`). Informal negations ("nah", "nope") count.
const NEGATION = /\b\w+n't\b|\b(?:n|not|cannot|dont|cant|wont|didnt|doesnt|isnt|arent|wasnt|werent|wouldnt|shouldnt|couldnt|havent|hasnt|never|nao|nunca|nem|jamais|evit\w*|avoid|without|sem|except|exceto|keep|leave|manten\w*|mantem|nah|nope|naw|nem pensar|de jeito nenhum|nada disso)\b|^no\b(?![ ]+(?:[0-9]|sol|btc|eth|bitcoin|ethereum|mercado|maximo|minimo|long|short|meu|minha|seu|sua)\b)|\bno (?:more|longer|need|thanks|thank you|way)\b/;
const POLITE = /^(?:can|could|would|will) you\b|^(?:please|pls|pode|poderia|por favor|voce pode|vc pode)\b/;
const ASKING = /\?|^(?:what|whats|how|why|when|which|who|is|are|can|could|does|do|did|should|shall|would|will|qual|quais|o que|oque|como|por que|porque|quando|quem|quanto|sera|devo|deveria|vale)\b|\b(?:should|shall|devo|deveria|good idea|boa ideia|do you think|voce acha|vc acha|what if|e se|if i|if we|se eu|is it (?:wise|good|better|safe|too late))\b/;
/**
 * V2 Build 001: advice is never a request, even when polite ("can you tell me if I should close my SOL long?", "would it be better to set the leverage
 * to 3x?", "você acha que devo fechar minha posição?"): it is left to the other readers and prepares nothing.
 */
const ADVICE = /\b(?:should|shall|ought|better|worth|wise|advis\w*|advice|recommend\w*|suggest\w*|tell me (?:if|whether)|devo|deveria|vale a pena|compensa|melhor|achas? que|aconselh\w*|recomend\w*|suger\w*|sugest\w*|me diga se|diz(?:er)? se|sera que|good idea|boa ideia|do you think)\b/;
/**
 * V2 Build 001: a condition, a time or a price trigger ("close my SOL long if it drops", "close my position tomorrow", "close when SOL reaches 150",
 * "feche quando o SOL cair") is never turned into an operation now: FloFi prepares only an operation to run now, after Review and a signature.
 * Conditional or scheduled trading, stop loss and take profit are not available for Jupiter Perps here.
 */
// Build 002 (Perps intent): a relative time said in words ("in an hour", "in half an hour", "within a few minutes", "after lunch", "this evening",
// "em uma hora", "dentro de meia hora", "depois do almoço", "à meia-noite") is a time too, never "now" (and never a share of the position).
const SPOKEN_TIME = /\b(?:in|within|after)\s+(?:about\s+)?(?:an?|one|two|three|four|five|ten|twenty|thirty|a few|few|several|a couple of|half an?|[0-9]+)\s*(?:s|secs?|seconds?|m|min(?:ute)?s?|h|h(?:ou)?rs?|hours?|days?|weeks?|months?)\b|\bin a (?:while|moment|bit|sec(?:ond)?|minute)\b|\b(?:soon|shortly|overnight|em breve|logo mais|daqui a pouco)\b|\b(?:on|next|this|by|before) (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|the weekend)\b|\b(?:at|by|before) (?:the )?end of (?:the )?(?:day|week|month)\b|\bat [0-9]{1,2}:[0-9]{2}\b|\b(?:na|nesta|na proxima|ate a|antes da) (?:segunda|terca|quarta|quinta|sexta)(?:-feira)?\b(?! (?:posicao|opcao|etapa|operacao))|\b(?:no|neste|no proximo|ate o|antes do) (?:sabado|domingo|fim de semana)\b|\b(?:fim|final) (?:da semana|do mes)\b|\bas [0-9]{1,2}(?::|h)[0-9]{2}\b|\bafter (?:lunch|dinner|breakfast|work|the (?:open|close|weekend))\b|\bthis (?:morning|afternoon|evening|weekend)\b|\b(?:at|by) (?:noon|midnight|the end of the day|end of day)\b|\b(?:em|dentro de)\s+(?:cerca de\s+)?(?:uma?|dois|duas|tres|cinco|dez|vinte|trinta|alguns|algumas|poucos|poucas|meia|[0-9]+)\s*(?:s|seg(?:undo)?s?|min(?:uto)?s?|horas?|h|dias?|semanas?|mes(?:es)?)\b|\b(?:a|ao) (?:meia[ -]noite|meio[ -]dia)\b|\b(?:hoje )?(?:a tarde|de tarde|a noite|de noite|de manha)\b|\bfim do dia\b/;
const CONDITIONAL = /\b(?:if|when|whenever|(?<!at )once|unless|until|tomorrow|tonight|later|next (?:week|month|day|hour|time)|in [0-9]+ (?:minutes?|hours?|days?|weeks?)|reach(?:es|ed)?|hits?|drops?|falls?|rises?|goes (?:up|down)|gets to|se|quando|caso|assim que|amanha|hoje a noite|mais tarde|depois|semana que vem|mes que vem|daqui a|atingir|atinja|chegar (?:a|em)|chegue (?:a|em)|cair|caia|subir|suba ate|bater)\b|\bat [0-9]{1,2}(?::[0-9]{2})? ?(?:am|pm)\b|\bas [0-9]{1,2}(?::[0-9]{2})? ?h\b/;
/** V2 Build 001: a cancellation inside a request ("cancel the SOL long with 20 USDC and 2x", "forget that operation") is never that request. */
const CANCEL_WORD = /\b(?:cancel\w*|forget|esquec\w*|esquece|desist\w*|skip|scrap|scratch that|hold off|never ?mind|deixa (?:pra|para) la|abort\w*)\b/;
const notARequest = (input: string, open: PerpsQuestion | null = null): PerpsTurn | null =>
  WHAT_IF.test(input) ? NONE : NEGATION.test(input) ? { kind: 'REFUSED', text: COPY.negatedAction, open } : CANCEL_WORD.test(input) ? { kind: 'REFUSED', text: COPY.cancelledRequest, open: null }
    : ADVICE.test(input) || (ASKING.test(input) && !POLITE.test(input)) ? NONE : null;
/** V2 Build 001: the same gate for a close or an open, then a condition or a time is said as unsupported (never dropped). */
const notNow = (input: string, open: PerpsQuestion | null = null): PerpsTurn | null =>
  notARequest(input, open) ?? (CONDITIONAL.test(input) || SPOKEN_TIME.test(input.replace(OPENED_WHEN, ' ')) ? { kind: 'REFUSED', text: COPY.conditional, open: null } : null);
/** Build 002: taking collateral out of a position ("remove collateral from my SOL", "tira a garantia do meu SOL"); adding or withdrawing stays with its readers. */
const REMOVAL = /\b(?:remove|take(?=.*\b(?:off|out|away|from)\b)|pull(?=.*\b(?:out|from)\b)|tir(?:e|ar|a|o)|remov\w*|retir\w*)\b/;
/** Build 002: what "remove/tira…" takes out when it is not the position: leverage, profit or funds ("remove the profit from my SOL long"). */
const REMOVED_OBJECT = /\b(?:remov\w*|tir(?:e|ar|a|o)|retir\w*|take|pull)\s+(?:(?:the|my|o|a|os|as|meu|minha|meus|minhas|some|all|todo|toda)\s+)*(?:leverage|alavancagem|profits?|gains?|lucros?|ganhos?|usdc|usdt|funds|fundos|dinheiro|money|size|tamanho)\b/;
/**
 * Build 002 (review: chat, wallet-execution): a full close's own proceeds ("close my SOL long and take the profit", "fecha… e tira o lucro") are not
 * taken out of it — only when the message is that close (it starts with the close), names no other position, request or time, and sends the
 * proceeds nowhere but the owner's wallet. "Remove the profit … to close my loan", "tira o lucro … antes de fechar" or "…and take the profit to
 * Kamino" stay refused.
 */
const CLOSE_FIRST = /^(?:(?:please|pls|por favor|pode|can you|could you|quero|i want to|vou)\s+)?(?:close|exit|fech(?:e|ar|a|o)|encerr(?:e|ar|a|o)|zer(?:e|ar|a|o)|sair|saia)\b/;
// What may follow the proceeds: nothing, the owner's own wallet, "now" or "please". Anything else (another destination, another instruction) is
// not part of that close, so the message keeps its refusal.
const PROCEEDS_TAIL = /^\s*(?:(?:back\s+)?(?:to|into|para|pra|na|no|em)\s+(?:(?:my|the|a|o|minha|meu)\s+)?(?:own\s+)?(?:wallet|carteira))?\s*(?:,?\s*(?:now|agora|please|pls|por favor))?\s*[.!?]?\s*$/;
const closeProceeds = (input: string) => {
  const match = PROCEEDS_OF_CLOSE.exec(input);
  return Boolean(match) && CLOSE_FIRST.test(input) && !LEVERAGE_WORD.test(input) && !OTHER_POSITION.test(input) && !anotherRequest(input) && !OPEN.test(input)
    && !/\b(?:before|antes|after|depois)\b/.test(input) && PROCEEDS_TAIL.test(input.slice(match!.index + match![0].length))
    // The proceeds are the only thing taken: "…remove the size and take the money" keeps its refusal.
    && !REMOVED_OBJECT.test(`${input.slice(0, match!.index)} ${input.slice(match!.index + match![0].length)}`);
};
const PROCEEDS_OF_CLOSE = /\b(?:remov\w*|tir(?:e|ar|a|o)|retir\w*|take|pull)\s+(?:(?:the|my|o|a|os|as|meu|minha|meus|minhas|all|todo|toda)\s+)*(?:profits?|gains?|lucros?|ganhos?|funds|fundos|dinheiro|money)\b/;
/** Build 002: "the SOL short I opened this morning", "a posição que abri à tarde": when the position was opened names it, never when to close it. */
const OPENED_WHEN = /\b(?:opened|abri|abriu|abrimos|aberta|aberto)\b.*$/;
const SCALE = /\b(?:double|twice|triple|half|dobro|dobre|dobrar|triplo|triplique|metade)\b/;
/** An absolute target after a relative verb ("reduce the leverage to 3x", "aumente o colateral para 30"): an edit to that value. */
const TARGET = /\b(?:to|para|pra|ate|until|till)\s+(?:the\s+|o\s+|a\s+)?[0-9]/;
/** A relative marker after the amount ("para 1x a mais", "5 USDC higher"): the amount is a change, even after "to"/"para". */
const AMOUNT_RELATIVE = /[0-9][0-9.,]*\s*(?:usdc|x)?\s+(?:a\s+mais|a\s+menos|more|less|higher|lower|extra)\b/;
/** A negative target in words ("to minus 5", "para menos 5"): a negative amount, never a subtraction. */
const NEGATIVE_TARGET = /\b(?:to|para|pra)\s+(?:minus|menos|negative|negativo)\s+[0-9]/;
/**
 * "em N" is a change by N after "mudar/alterar/ajustar/aumentar…" ("mude o colateral em 5 USDC") and the value itself after "colocar/deixar/
 * definir" ("coloque a alavancagem em 3x").
 */
const SET_VERB = /\b(?:coloqu\w*|coloc(?:ar|a|o)|deix(?:e|ar|a)|defin(?:a|ir|e)|fix(?:e|ar|a)|ponha)\b/;
/**
 * Review (workflow, chat): a message with any relative or comparative marker ("by 5", "em 1x", "5 USDC a mais", "1x higher", "para menos 5", "+5",
 * "double") is never an absolute edit, wherever the marker sits. Build 005: it is read as a relative change of the plan (`relativeEdit`), against the
 * plan's own value; one without a field, a direction or an amount is asked or refused, never guessed.
 */
const relativeMarker = (input: string) => RELATIVE.test(input) || AMOUNT_RELATIVE.test(input) || NEGATIVE_TARGET.test(input) || (/\bem\s+[0-9]/.test(input) && !SET_VERB.test(input));
/** "troque o mercado para BTC", "troque para short": a change of this plan (a field or a direction named), not a swap of tokens. */
const planSwap = (input: string) => /\b(?:troqu\w*|troc(?:a|ar))\b/.test(input) && (PLAN_FIELD.test(input) || LONG.test(input) || SHORT.test(input));
/** Whether a message is a change of the prepared plan: an edit verb, nothing another reader owns, and (for "troque…", also a swap verb) a plan field. */
const editRequest = (input: string) => !relativeMarker(input) && !OTHER_POSITION.test(input) && (EDIT.test(input) || planSwap(input));
const anotherRequest = (input: string) => OTHER_READER.test(input) || (OTHER_REQUEST.test(input) && !planSwap(input));
const COLLATERAL_WORD = /\b(?:collateral|margin|colateral|margem|garantia)\b/;
const OTHER_PROTOCOL = /\b(?:hyperliquid|drift|phoenix|gmx|dydx|zeta|mango|flash ?trade|binance|bybit|okx)\b/;
/** Another kind of request (transfer, swap, bridge, lending): never read as a perps answer or as a fresh perps request from "long"/"short" alone. */
const OTHER_REQUEST = /\b(?:send|transfer|pay|swap|convert|exchange|bridge|supply|lend|deposit|withdraw|borrow|repay|stake|envi(?:e|ar|a)|transfir\w*|pag(?:ue|ar|a)|troc(?:a|ar)|troqu\w*|convert\w*|empreste\w*|depositar|sacar|ponte)\b/;
const OTHER_NETWORK = /\b(?:on|in|na|no|em)\s+(?:the\s+)?(?:base|arbitrum|optimism|polygon|bnb(?: chain)?|bsc|avalanche|robinhood(?: chain)?|devnet|testnet)\b/;
const MARKETS: readonly (readonly [JupiterPerpsMarketId, RegExp])[] = [
  ['SOL', /\bsol(?:[-/ ]?perp|[-/]?usd)?\b/], ['BTC', /\b(?:btc(?:[-/ ]?perp|[-/]?usd)?|bitcoin)\b/], ['ETH', /\b(?:eth(?:[-/ ]?perp|[-/]?usd)?|ethereum|ether)\b/]];
const text = (EN: string, PT: string): Text => Object.freeze({ EN, PT });
const noOptions: Options = Object.freeze({ EN: Object.freeze([]), PT: Object.freeze([]) });

const COPY = {
  cancelled: text('Cancelled. Nothing was prepared.', 'Cancelado. Nada foi preparado.'),
  market: text('Which market: SOL, BTC or ETH?', 'Qual mercado: SOL, BTC ou ETH?'),
  side: text('Long or Short? FloFi never picks the direction for you.', 'Long (comprado) ou Short (vendido)? A FloFi nunca escolhe a direção por você.'),
  collateral: text('How much USDC do you want to put in as collateral? The position size is the collateral times the leverage.',
    'Quanto USDC você quer colocar como colateral? O tamanho da posição é o colateral vezes a alavancagem.'),
  leverage: text('What leverage? For example 2x. FloFi never picks the leverage for you.', 'Qual alavancagem? Por exemplo 2x. A FloFi nunca escolhe a alavancagem por você.'),
  order: text('Jupiter Perps in FloFi only opens market positions. Limit orders, take profit, stop loss and triggers are not available here.',
    'A Jupiter Perps na FloFi só abre posições a mercado. Ordens limite, take profit, stop loss e gatilhos não estão disponíveis aqui.'),
  partial: text('Only a full close is available here. FloFi closes the whole position or nothing.', 'Só o fechamento total está disponível aqui. A FloFi fecha a posição inteira ou nada.'),
  margin: text('Adding or removing collateral on an open position is not available here. You can open a position or close one in full.',
    'Adicionar ou remover colateral de uma posição aberta não está disponível aqui. Você pode abrir uma posição ou fechar uma por inteiro.'),
  protocol: text('Perpetuals in FloFi run only on Jupiter Perps, on Solana mainnet.', 'Os perpétuos na FloFi rodam apenas na Jupiter Perps, na Solana mainnet.'),
  collateralAsset: text('The input collateral is USDC only. A long is collateralised by the market token: Jupiter converts your USDC inside the same transaction, and Review shows it.',
    'O colateral de entrada é apenas USDC. Um long é colateralizado pelo token do mercado: a Jupiter converte o seu USDC na mesma transação, e a Revisão mostra isso.'),
  amount: text('I could not read that amount safely. Write it without thousands separators, for example 20 or 20.5 USDC.',
    'Não consegui ler esse valor com segurança. Escreva sem separador de milhar, por exemplo 20 ou 20.5 USDC.'),
  leverageInvalid: text('That leverage is not valid here. Use a number of at least 1 with at most two decimals, for example 2x or 2.5x. The protocol applies its own range at simulation.',
    'Essa alavancagem não é válida aqui. Use um número a partir de 1 com no máximo duas casas decimais, por exemplo 2x ou 2.5x. O protocolo aplica a própria faixa na simulação.'),
  slippage: text(`Slippage must be between ${P.minimumSlippageBps / 100}% and ${P.maximumSlippageBps / 100}%.`, `O slippage precisa ficar entre ${P.minimumSlippageBps / 100}% e ${P.maximumSlippageBps / 100}%.`),
  none: text('You have no open positions on Jupiter Perps for this wallet.', 'Você não tem posições abertas na Jupiter Perps nesta carteira.'),
  which: text('Which position do you want to close in full?', 'Qual posição você quer fechar por inteiro?'),
  // Build 006: editing the prepared plan.
  editWhat: text('What should change in the plan: the collateral, the leverage, the market (SOL, BTC or ETH), the direction (Long or Short) or the max slippage?',
    'O que devo mudar no plano: o colateral, a alavancagem, o mercado (SOL, BTC ou ETH), a direção (Long ou Short) ou o slippage máximo?'),
  collateralZero: text('The collateral must be more than 0 USDC, so the plan was not changed.', 'O colateral precisa ser maior que 0 USDC, então o plano não foi alterado.'),
  negative: text('A negative amount is not valid here, so the plan was not changed.', 'Um valor negativo não é válido aqui, então o plano não foi alterado.'),
  zeroEither: text('0 is not a valid collateral (it must be more than 0 USDC) nor a valid leverage (at least 1x), so the plan was not changed.',
    '0 não é um colateral válido (precisa ser maior que 0 USDC) nem uma alavancagem válida (pelo menos 1x), então o plano não foi alterado.'),
  unchanged: text('That is already the plan, so nothing changed.', 'Isso já é o plano, então nada mudou.'),
  // Build 005.
  negativeValue: text('A negative amount is not valid here, so nothing was prepared or changed.', 'Um valor negativo não é válido aqui, então nada foi preparado nem alterado.'),
  slippageConflict: text('You named two different slippages. Say the one max slippage you want, for example "slippage 1%".',
    'Você indicou dois slippages diferentes. Diga o único slippage máximo que você quer, por exemplo "slippage 1%".'),
  relativeScale: text('Say the new value instead, for example "change the collateral to 40 USDC" or "set the leverage to 3x", so nothing is multiplied by guess.',
    'Diga o novo valor, por exemplo "mude o colateral para 40 USDC" ou "coloque a alavancagem em 3x", para que nada seja multiplicado por suposição.'),
  relativeDirection: text('Should that be added or removed? For example "add 5 USDC to the collateral" or "remove 1x of leverage".',
    'Isso deve ser adicionado ou removido? Por exemplo "adicione 5 USDC ao colateral" ou "reduza a alavancagem em 1x".'),
  closeOne: text('Name the one position to close, by its market and direction, for example "close my SOL long". FloFi closes one position at a time.',
    'Diga a posição que quer fechar, pelo mercado e pela direção, por exemplo "feche meu long de SOL". A FloFi fecha uma posição de cada vez.'),
  oneChange: text('Change one value at a time, for example "add 5 USDC to the collateral", then "set the leverage to 3x".',
    'Mude um valor de cada vez, por exemplo "adicione 5 USDC ao colateral" e depois "coloque a alavancagem em 3x".'),
  hedged: text('That reads as a limit or a negation, so the plan was not changed. Say the exact change, for example "set the leverage to 2x".',
    'Isso parece um limite ou uma negação, então o plano não foi alterado. Diga a mudança exata, por exemplo "coloque a alavancagem em 2x".'),
  negatedAction: text('That reads as not wanting to do it, so nothing was prepared. To go ahead, say only what you want done, for example "close my SOL long" or "open a SOL long with 20 USDC and 2x".',
    'Parece que você não quer fazer isso, então nada foi preparado. Para seguir, diga só o que quer fazer, por exemplo "feche meu long de SOL" ou "abra um long de SOL com 20 USDC e 2x".'),
  relativeAmount: text('By how much, or to what value? For example "remove 1x of leverage" or "set the leverage to 2x".',
    'Em quanto, ou para qual valor? Por exemplo "reduza a alavancagem em 1x" ou "coloque a alavancagem em 2x".'),
  relativeField: text('Which should change by that amount: the collateral (USDC) or the leverage (x)?', 'O que deve mudar nesse valor: o colateral (USDC) ou a alavancagem (x)?'),
  // V2 Build 001.
  cancelledRequest: text('That reads as cancelling, so nothing was prepared or changed. A step already prepared stays until you undo it; say what you want done when you are ready.',
    'Isso parece um cancelamento, então nada foi preparado nem alterado. Uma etapa já preparada continua até você desfazê-la; diga o que quer fazer quando estiver pronto.'),
  conditional: text('FloFi only prepares an operation to run now, after you review and sign it. Conditions, schedules, price triggers, stop loss and take profit are not available for Jupiter Perps here, so nothing was prepared. When you want it done, say it directly, for example "close my SOL long".',
    'A FloFi só prepara uma operação para executar agora, depois que você revisa e assina. Condições, agendamentos, gatilhos de preço, stop loss e take profit não estão disponíveis para a Jupiter Perps aqui, então nada foi preparado. Quando quiser, peça diretamente, por exemplo "feche meu long de SOL".'),
  target: text('Which position do you want to close? FloFi can close a Jupiter Perps position (a long or a short), remove liquidity from a pool position, or withdraw from a lending position.',
    'Qual posição você quer fechar? A FloFi pode fechar uma posição na Jupiter Perps (long ou short), remover liquidez de uma posição em pool ou sacar de uma posição de empréstimo.'),
  targetJupiter: text('On Jupiter, do you mean a Jupiter Perps position (a long or a short) or Jupiter Lend?', 'Na Jupiter, você quer dizer uma posição na Jupiter Perps (long ou short) ou a Jupiter Lend?'),
  limitLeverage: text('That is a limit, not a leverage, and FloFi never picks one within it. What exact leverage? For example 2x.',
    'Isso é um limite, não uma alavancagem, e a FloFi nunca escolhe uma dentro dele. Qual alavancagem exata? Por exemplo 2x.'),
  limitCollateral: text('That is a limit, not an amount, and FloFi never picks one within it. How much USDC exactly do you want as collateral?',
    'Isso é um limite, não um valor, e a FloFi nunca escolhe um dentro dele. Quanto USDC exatamente você quer como colateral?'),
  ambiguousMore: text('That could mean adding that amount or multiplying by it, so the plan was not changed. Say the new value, for example "set the leverage to 4x".',
    'Isso pode significar somar esse valor ou multiplicar por ele, então o plano não foi alterado. Diga o novo valor, por exemplo "coloque a alavancagem em 4x".'),
  // BUILD-FLOFI-AI-ORCHESTRATION-001: a typed change with no prepared open to change (an open position's collateral or leverage is not changed here).
  noPlan: text('There is no prepared Jupiter Perps plan to change. An open position cannot be edited here: you can open one or close one in full.',
    'Não há um plano da Jupiter Perps preparado para mudar. Uma posição aberta não pode ser editada aqui: você pode abrir uma ou fechar uma por inteiro.'),
  contradiction: text('The direction and the value you named disagree with the plan, so it was not changed. Say the new value, for example "set the leverage to 3x".',
    'A direção e o valor que você indicou não batem com o plano, então ele não foi alterado. Diga o novo valor, por exemplo "coloque a alavancagem em 3x".'),
};
const marketOptions: Options = Object.freeze({ EN: Object.freeze(['SOL', 'BTC', 'ETH']), PT: Object.freeze(['SOL', 'BTC', 'ETH']) });
const sideOptions: Options = Object.freeze({ EN: Object.freeze(['Long', 'Short']), PT: Object.freeze(['Long', 'Short']) });
const sideLabel = (side: JupiterPerpsSideId) => side === 'long' ? 'Long' : 'Short';
/** A position's button: its market, direction and size as the protocol reported it (display only). */
export const perpsCandidateLabel = (c: PerpsCandidate) => `${c.market} ${sideLabel(c.side)} · ${perpsUsdAmount(c.sizeUsd)} USD`;
const candidateLabel = perpsCandidateLabel;

/**
 * A number as written, through the shared readers (`written-number.ts`): its one exact reading ("20,5" → "20.5", "1.000,50" → "1000.5",
 * "1,000.50" → "1000.5"), or null when it has several ("1,000" or "1.000": one, or one thousand) or none: asked, never guessed.
 */
function decimal(written: string): string | null {
  const readings = amountReadings(written);
  return readings.length === 1 ? readings[0]! : null;
}
/** Basis points of a slippage as written, exactly (1.1% → 110, never 110.00000000000001), or null when it is not a whole number of basis points. */
function slippageBps(written: string, unit: string): number | null {
  const value = decimal(written);
  if (value === null) return null;
  const [whole, fraction = ''] = value.split('.');
  if (unit === 'bps') return fraction ? null : Number(whole);
  return fraction.length > 2 ? null : Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
function marketsNamed(input: string, answering: boolean): JupiterPerpsMarketId[] {
  const found = MARKETS.filter(([, pattern]) => pattern.test(input)).map(([id]) => id);
  // "Solana" names the network in "on Solana" / "na Solana"; it names the market only when nothing else does and it is not that phrase.
  if (!found.includes('SOL') && /\bsolana\b/.test(input) && (answering || (!found.length && !/\b(?:on|in|na|no|em)\s+(?:the\s+)?solana\b/.test(input)))) found.push('SOL');
  return found;
}
type Reading = { readonly draft: PerpsDraft; readonly refusal: Text | null; readonly conflict: readonly PerpsField[] };
/** Everything a message states about an open, each value exactly as written; a value written twice differently is a conflict (asked, never picked). */
function read(input: string, answering: PerpsField | null): Reading {
  const draft: { -readonly [K in keyof PerpsDraft]: PerpsDraft[K] } = {}, conflict: PerpsField[] = [];
  const long = LONG.test(input), short = SHORT.test(input);
  if (long && short) conflict.push('side'); else if (long || short) draft.side = long ? 'long' : 'short';
  // Collateral: an amount in USDC. An amount in another token is refused (the input collateral is USDC only); "size" words leave it to be asked.
  const foreign = new RegExp(String.raw`${NUMBER}\s*(?:usdt|sol|btc|eth|wbtc|weth|jlp)\b`).test(input.replace(/\b(?:sol|btc|eth)[-/ ]?(?:perp|usd)\b/g, ''));
  let refusal: Text | null = foreign ? COPY.collateralAsset : null;
  // Build 005: a negative or malformed number is refused with its reason, never read as another value ("-5 USDC" as 5, "2..5x" as 5x).
  if (NEGATIVE.test(input)) refusal ??= COPY.negativeValue;
  const malformed = MALFORMED.exec(input);
  if (malformed) refusal ??= malformed[1] === 'x' || malformed[1] === 'times' || malformed[1] === 'vezes' ? COPY.leverageInvalid
    : malformed[1] === '%' || malformed[1] === 'bps' ? COPY.slippage : COPY.amount;
  // Review (wallet-execution): an amount is read whole, from its first digit (never from inside "1.234,56 USDC"), with the shared readers: one exact
  // reading is read, several are asked.
  const amounts = [...input.matchAll(new RegExp(String.raw`${NUMBER}\s*usdc\b`, 'g'))].map(m => m[1]!);
  const sized = /\b(?:size|sized|notional|tamanho|nocional)\b/.test(input);
  if (amounts.length && !sized) {
    const values = new Set(amounts.map(decimal));
    if (values.has(null)) refusal ??= COPY.amount;
    else if (values.size > 1) conflict.push('collateral');
    else draft.collateral = [...values][0]!;
  }
  // Leverage: "2x", "2.5 x", "leverage 2", "alavancagem de 2", "2 times" / "2 vezes".
  const leverages = [...input.matchAll(new RegExp(String.raw`${NUMBER}\s*x\b`, 'g')), ...input.matchAll(new RegExp(String.raw`${NUMBER}\s*(?:times|vezes)\b`, 'g')),
    ...input.matchAll(new RegExp(String.raw`\b(?:leverage|alavancagem)(?:\s+(?:of|de|em|at|a))?\s+${NUMBER}(?!\s*(?:usdc|%|bps|[0-9.,]))`, 'g'))].map(m => m[1]!);
  if (leverages.length) {
    const values = new Set(leverages.map(written => { const value = decimal(written); try { return value === null ? null : canonicalPerpsLeverage(value); } catch { return null; } }));
    if (values.has(null)) refusal ??= COPY.leverageInvalid;
    else if (values.size > 1) conflict.push('leverage');
    else draft.leverage = [...values][0]!;
  }
  // "slippage 1%", "slippage to 1%", "slippage máximo de 1%", and number first: "1% slippage", "1% de slippage" (review: chat).
  // Build 005: every slippage the message states, read exactly; two different ones are a conflict FloFi asks about, never one picked.
  const slippages = [...input.matchAll(SLIPPAGE_FIRST()), ...input.matchAll(SLIPPAGE_AFTER())];
  // With the word slippage, every other percentage or bps value is a slippage too ("slippage 1% and 2%"): two different ones are asked.
  const stated = /\bslippage\b/.test(input) ? [...input.matchAll(new RegExp(String.raw`${NUMBER}\s*(bps|%)`, 'g'))] : [];
  if (slippages.length) {
    const values = slippages.map(match => slippageBps(match[1]!, match[2]!)), others = stated.map(match => slippageBps(match[1]!, match[2]!));
    if (values.some(bps => bps === null || bps < P.minimumSlippageBps || bps > P.maximumSlippageBps)) refusal ??= COPY.slippage;
    else if (new Set([...values, ...others]).size > 1) refusal ??= COPY.slippageConflict;
    else draft.slippage = String(values[0]);
  } else if (/\bslippage\b/.test(input)) refusal ??= COPY.slippage;
  // Review (protocol-integrations): a slippage the owner names but FloFi cannot read exactly is refused with its range, never replaced by the
  // default (open, close and edit alike).
  const markets = marketsNamed(input, answering === 'market');
  if (markets.length > 1) conflict.push('market'); else if (markets.length === 1) draft.market = markets[0]!;
  // A bare answer to the open question: "3" / "3x" for the leverage, "20" / "20 usdc" for the collateral.
  const bare = new RegExp(String.raw`^${NUMBER}\s*(x|usdc)?[.!]?$`).exec(input);
  if (bare && answering === 'leverage' && bare[2] !== 'usdc' && draft.leverage === undefined) {
    const value = decimal(bare[1]!);
    try { if (value === null) throw new Error('AMBIGUOUS'); draft.leverage = canonicalPerpsLeverage(value); refusal = null; } catch { refusal = COPY.leverageInvalid; }
  }
  if (bare && answering === 'collateral' && bare[2] !== 'x' && draft.collateral === undefined) {
    const value = decimal(bare[1]!);
    if (value === null) refusal = COPY.amount; else { draft.collateral = value; refusal = null; }
  }
  return { draft, refusal, conflict };
}
const ASK_ORDER: readonly PerpsField[] = ['market', 'side', 'collateral', 'leverage'];
function ask(field: PerpsField, draft: PerpsDraft): PerpsTurn {
  return { kind: 'ASK', open: { kind: 'OPEN', field, draft }, text: COPY[field], options: field === 'market' ? marketOptions : field === 'side' ? sideOptions : noOptions };
}
/** The open the draft states, or the next question it still needs. */
function advance(draft: PerpsDraft, conflict: readonly PerpsField[] = []): PerpsTurn {
  const missing = ASK_ORDER.find(field => conflict.includes(field) || draft[field] === undefined);
  if (missing) return ask(missing, draft);
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(draft.collateral!) || /^0(\.0+)?$/.test(draft.collateral!)) return { kind: 'REFUSED', text: COPY.amount, open: { kind: 'OPEN', field: 'collateral', draft } };
  return { kind: 'OPEN', input: { operation: 'open', market: draft.market!, side: draft.side!, collateral: draft.collateral!, leverage: draft.leverage!,
    slippage: draft.slippage ?? JUPITER_PERPS_DEFAULT_SLIPPAGE } };
}
/** Build 006: the plan's values written for one field question ("5 USDC" or "5x"): the collateral or the leverage. */
const editChoices = (value: string): Options => Object.freeze({ EN: Object.freeze([`${value} USDC collateral`, `${value}x leverage`]),
  PT: Object.freeze([`${value} USDC de colateral`, `alavancagem de ${value}x`]) });
const targetOptions: Options = Object.freeze({ EN: Object.freeze(['Jupiter Perps', 'Liquidity', 'Lending']), PT: Object.freeze(['Jupiter Perps', 'Liquidez', 'Empréstimo']) });
const targetJupiterOptions: Options = Object.freeze({ EN: Object.freeze(['Jupiter Perps', 'Jupiter Lend']), PT: Object.freeze(['Jupiter Perps', 'Jupiter Lend']) });
/** V2 Build 001: "from 5x to 3x" when the plan's value is not 5x: said back with the plan's value, nothing changed. */
const fromMismatch = (field: PerpsField, plan: JupiterPerpsOpenInput): Text => field === 'leverage'
  ? text(`The plan's leverage is ${plan.leverage}x, so nothing changed. Say the new value, for example "set the leverage to 3x".`, `A alavancagem do plano é ${plan.leverage}x, então nada mudou. Diga o novo valor, por exemplo "coloque a alavancagem em 3x".`)
  : text(`The plan's collateral is ${plan.collateral} USDC, so nothing changed. Say the new value, for example "change the collateral to 30 USDC".`, `O colateral do plano é ${plan.collateral} USDC, então nada mudou. Diga o novo valor, por exemplo "mude o colateral para 30 USDC".`);
/** V2 Build 001: a relative change that names another market or direction than the prepared plan's: never applied to the plan. */
const relativeOther = (plan: JupiterPerpsOpenInput): Text => text(`The prepared plan is a ${plan.market} ${sideLabel(plan.side)}, and that names another position, so nothing changed. To change the plan's market or direction, say it, for example "change the market to BTC"; changing an open position's collateral is not available here.`,
  `O plano preparado é um ${sideLabel(plan.side)} de ${plan.market}, e isso fala de outra posição, então nada mudou. Para mudar o mercado ou a direção do plano, diga isso, por exemplo "troque o mercado para BTC"; mudar o colateral de uma posição aberta não está disponível aqui.`);
const editWhich = (value: string): Text => text(`Change the collateral to ${value} USDC or the leverage to ${value}x?`, `Mudar o colateral para ${value} USDC ou a alavancagem para ${value}x?`);
/**
 * Build 006: one change to the prepared, unexecuted open `plan`, every value read exactly as written (the same readers as an open). What the message
 * does not mention is kept; a bare number names the collateral or the leverage only with its unit or its word, otherwise FloFi asks which; 0, a
 * negative or an unreadable value is refused with its reason and the plan is left as it was. Protocol limits (leverage range, minimum size, the
 * wallet's balance, fees) are checked where they are today: the fresh simulation and Review the edited step needs.
 */
function editPlan(input: string, plan: JupiterPerpsOpenInput, asked: string | null): PerpsTurn {
  const refusal = unsupported(input, false);
  if (refusal) return { kind: 'REFUSED', text: refusal, open: null };
  // Any minus sign or dash before a number (review: protocol-integrations: "−5 USDC" with U+2212 is negative too).
  if (/(?:^|[^\w.])[\p{Pd}−➖⁻₋˗]\s*[0-9]/u.test(input)) return { kind: 'REFUSED', text: COPY.negative, open: null };
  const reading = read(input, null);
  if (reading.refusal) return { kind: 'REFUSED', text: reading.refusal, open: null };
  const changes: { -readonly [K in keyof PerpsDraft]: PerpsDraft[K] } = { ...reading.draft };
  // A number with no unit: its field word decides ("colateral para 5", "alavancagem para 3"), else the question FloFi asked, else FloFi asks.
  const bare = [...input.matchAll(new RegExp(String.raw`(?<![\w.,])${NUMBER}(?![\w.,%]|\s*(?:(?:x|usdc|usdt|sol|btc|eth|bps|times|vezes)\b|%))`, 'g'))].map(m => m[1]!);
  const written = asked ?? (bare.length === 1 ? bare[0]! : null);
  const toCollateral = COLLATERAL_WORD.test(input) || /\busdc\b/.test(input), toLeverage = LEVERAGE_WORD.test(input) || /\bx\b/.test(input);
  if (written !== null && changes.collateral === undefined && changes.leverage === undefined && !reading.conflict.length) {
    const value = decimal(written);
    if (value === null) return { kind: 'REFUSED', text: COPY.amount, open: null };
    const zero = /^0(\.0+)?$/.test(value);
    if (toCollateral && !toLeverage) changes.collateral = value;
    else if (toLeverage && !toCollateral) { try { changes.leverage = canonicalPerpsLeverage(value); } catch { return { kind: 'REFUSED', text: COPY.leverageInvalid, open: null }; } }
    else if (zero) return { kind: 'REFUSED', text: COPY.zeroEither, open: null };
    else return { kind: 'ASK', open: { kind: 'EDIT', plan, value }, text: editWhich(value), options: editChoices(value) };
  }
  if (reading.conflict.length) return { kind: 'ASK', open: { kind: 'EDIT', plan, value: null }, text: COPY.editWhat, options: noOptions };
  return changedPlan(plan, changes);
}
/** The plan with the values of `changes` in place of its own (the rest kept), or why it stays as it was. The words' edit and the typed one end here. */
function changedPlan(plan: JupiterPerpsOpenInput, changes: PerpsDraft): PerpsTurn {
  const edited = (['market', 'side', 'collateral', 'leverage'] as const).filter(field => changes[field] !== undefined && changes[field] !== plan[field]);
  const slippage = changes.slippage !== undefined && changes.slippage !== plan.slippage;
  if (!Object.keys(changes).length) return { kind: 'ASK', open: { kind: 'EDIT', plan, value: null }, text: COPY.editWhat, options: noOptions };
  if (!edited.length && !slippage) return { kind: 'REFUSED', text: COPY.unchanged, open: null };
  const next = { ...plan, ...changes } as JupiterPerpsOpenInput;
  if (/^0(\.0+)?$/.test(next.collateral)) return { kind: 'REFUSED', text: COPY.collateralZero, open: null };
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(next.collateral)) return { kind: 'REFUSED', text: COPY.amount, open: null };
  return { kind: 'OPEN', input: { operation: 'open', market: next.market, side: next.side, collateral: next.collateral, leverage: next.leverage, slippage: next.slippage }, edited };
}
/** Fixed-point helpers for a relative edit: exact decimal strings, never floating point. */
const toUnits = (value: string, scale: number): bigint => { const [whole, fraction = ''] = value.split('.'); return BigInt(whole! + fraction.padEnd(scale, '0').slice(0, scale)); };
const fromUnits = (units: bigint, scale: number): string => {
  const text = units.toString().padStart(scale + 1, '0'), whole = text.slice(0, -scale), fraction = text.slice(-scale).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
};
/**
 * Build 005: a change of the prepared, unexecuted open by an amount ("add 5 USDC to the collateral", "remove 2 USDC", "aumente o colateral em 5 USDC",
 * "reduza a alavancagem em 1x"), read against the plan as it is now: the one field it names (by its word or unit) changes by the one amount it
 * states, in the one direction it states; everything else is kept. A result of 0 or less, an invalid leverage, a multiplication ("double") or a
 * message that does not say which field, which direction or how much is refused or asked, never guessed. An absolute target ("reduce the leverage
 * to 3x") is an ordinary edit to that value. The edited step is simulated and reviewed again, as every edit.
 */
function relativeEdit(input: string, plan: JupiterPerpsOpenInput): PerpsTurn {
  const refusal = unsupported(input, false);
  if (refusal) return { kind: 'REFUSED', text: refusal, open: null };
  if (NEGATIVE.test(input) || NEGATIVE_TARGET.test(input)) return { kind: 'REFUSED', text: COPY.negative, open: null };
  // V2 Build 001: a change that names another market or direction than the plan's ("add 5 USDC to the BTC short") is about another position.
  const markets = marketsNamed(input, false), long = LONG.test(input), short = SHORT.test(input);
  if (markets.some(market => market !== plan.market) || (long && plan.side !== 'long') || (short && plan.side !== 'short')) return { kind: 'REFUSED', text: relativeOther(plan), open: null };
  // V2 Build 001: "2x more" / "3 times more" adds or multiplies: never guessed.
  if (AMBIGUOUS_MORE.test(input)) return { kind: 'REFUSED', text: COPY.ambiguousMore, open: null };
  // Build 006 (review: chat): one change at a time: a relative and an absolute change together ("add 5 USDC … and set the leverage to 3x") are asked
  // again, never one of them applied as the other.
  const amounts = [...input.matchAll(new RegExp(String.raw`${NUMBER}(?!\s*(?:%|bps\b))`, 'g'))].map(m => m[1]!);
  if (amounts.length > 1) return { kind: 'REFUSED', text: COPY.oneChange, open: null };
  if (TARGET.test(input) && !AMOUNT_RELATIVE.test(input)) {
    // V2 Build 001: the direction stated must agree with the target ("increase the leverage to 1x" on a 2x plan is said back, never applied).
    const edit = editPlan(input, plan, null), plus = PLUS.test(input), minus = MINUS.test(input);
    if (edit.kind !== 'OPEN' || plus === minus) return edit;
    const contradicts = (edit.edited ?? []).some(field => (field === 'collateral' || field === 'leverage')
      && (plus ? toUnits(edit.input[field], 6) < toUnits(plan[field], 6) : toUnits(edit.input[field], 6) > toUnits(plan[field], 6)));
    return contradicts ? { kind: 'REFUSED', text: COPY.contradiction, open: null } : edit;
  }
  if (SCALE.test(input)) return { kind: 'REFUSED', text: COPY.relativeScale, open: null };
  const malformed = MALFORMED.exec(input);
  if (malformed) return { kind: 'REFUSED', text: malformed[1] === 'x' ? COPY.leverageInvalid : COPY.amount, open: null };
  // The stated amount is a change, never a value of its own: "add 0.5x" is no leverage of 0.5x (the result is checked below).
  const reading = read(input, null);
  if (reading.refusal && reading.refusal !== COPY.leverageInvalid) return { kind: 'REFUSED', text: reading.refusal, open: null };
  const plus = PLUS.test(input), minus = MINUS.test(input);
  if (plus === minus) return { kind: 'REFUSED', text: COPY.relativeDirection, open: null };
  const collateral = COLLATERAL_WORD.test(input) || /[0-9]\s*usdc\b/.test(input), leverage = LEVERAGE_WORD.test(input) || /[0-9]\s*x\b/.test(input);
  if (collateral === leverage) return { kind: 'REFUSED', text: COPY.relativeField, open: null };
  const numbers = amounts;
  if (numbers.length !== 1) return { kind: 'REFUSED', text: COPY.relativeAmount, open: null };
  const delta = decimal(numbers[0]!);
  if (delta === null || /^0(\.0+)?$/.test(delta)) return { kind: 'REFUSED', text: COPY.amount, open: null };
  const field = collateral ? 'collateral' : 'leverage', scale = PLAN_SCALE[field];
  if ((delta.split('.')[1] ?? '').length > scale) return { kind: 'REFUSED', text: collateral ? COPY.amount : COPY.leverageInvalid, open: null };
  const units = toUnits(plan[field], scale) + (plus ? 1n : -1n) * toUnits(delta, scale);
  return planAt(plan, field, units, reading.draft.slippage);
}
/** Decimal places of the plan's numbers: USDC, and a leverage of at most two decimals. */
const PLAN_SCALE = Object.freeze({ collateral: 6, leverage: 2 } as const);
/** The plan with one of its numbers at `units` (its new value, never a difference): a collateral above 0, or a leverage the protocol takes. */
function planAt(plan: JupiterPerpsOpenInput, field: 'collateral' | 'leverage', units: bigint, slippage?: string): PerpsTurn {
  const max = slippage ? { slippage } : {};
  if (field === 'collateral') {
    if (units <= 0n) return { kind: 'REFUSED', text: COPY.collateralZero, open: null };
    return { kind: 'OPEN', input: { ...plan, collateral: fromUnits(units, PLAN_SCALE.collateral), ...max }, edited: ['collateral'] };
  }
  let value: string;
  try { value = canonicalPerpsLeverage(units <= 0n ? '0' : fromUnits(units, PLAN_SCALE.leverage)); } catch { return { kind: 'REFUSED', text: COPY.leverageInvalid, open: null }; }
  return { kind: 'OPEN', input: { ...plan, leverage: value, ...max }, edited: ['leverage'] };
}
/** Build 005: where an amount goes ("to Aave", "na Kamino"): a relative edit of the plan names only the plan's own words there. */
const PLAN_WORD = /^(?:collateral|colateral|margin|margem|garantia|leverage|alavancagem|plan|plano|draft|rascunho|it|sol|btc|eth|long|short|perps?|position|posicao|minus|menos|negative|negativo|mais|more|less)$/;
const otherDestination = (input: string) => [...input.matchAll(/\b(?:to|into|onto|ao|aos|à|na|no|nas|nos|para|pra)\s+(?:the\s+|my\s+|a\s+|o\s+|meu\s+|minha\s+)?([a-z][a-z0-9-]*)/g)]
  .some(match => !PLAN_WORD.test(match[1]!));
const relativeRequest = (input: string) => relativeMarker(input) && !otherDestination(input) && !OTHER_POSITION.test(input) && !asksQuestion(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) &&
  !anotherRequest(input) && !POSITION.test(input) && (COLLATERAL_WORD.test(input) || LEVERAGE_WORD.test(input) || /[0-9]\s*(?:usdc|x)\b/.test(input));
const unsupported = (input: string, closing: boolean): Text | null =>
  OTHER_PROTOCOL.test(input) || OTHER_NETWORK.test(input) ? COPY.protocol : UNSUPPORTED_ORDER.test(input) ? COPY.order
    : closing && NEGATIVE.test(input) ? COPY.negativeValue
    : closing && MALFORMED.test(input) ? (/[%]|bps/.test(MALFORMED.exec(input)![0]) ? COPY.slippage : COPY.amount)
    // A stated slippage ("slippage 1%", "50 bps slippage") is not a share of the position; only exactly those phrases are set aside (Build 005: never
    // "slippage and 25%", which left a partial close read as a full one).
    : closing && partialClose(withoutSlippage(input)) ? COPY.partial : null;
/**
 * Build 006 (review: protocol-integrations): a close that still names a share once its slippage is set aside — a percentage, half, an amount ("10 USDC
 * of my SOL long", "0.5 SOL of"), a fraction ("1/2", "a quarter", "um terço") — is a partial close (not available), never a full one.
 */
const FRACTION = /\b(?:quarter|third|fifth|tenth|terco|quarto|quinto|decimo)s?\b|[0-9]\s*\/\s*[0-9]/;
const partialClose = (rest: string) => PARTIAL.test(rest) || FRACTION.test(rest) || /[0-9]/.test(rest);
/** V2 Build 001: a number written in words, in English or Portuguese ("fifty", "vinte e cinco"): a share when "percent" / "por cento" follows. */
const SPELLED = String.raw`(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento)`;
const SPELLED_SLIPPAGE_FIRST = new RegExp(String.raw`\bslippage:?(?:\s+(?:of|de|max|maximo|maximum|to|para|pra)){0,3}\s+(?:(?:${SPELLED}|[0-9]+(?:[.,][0-9]+)?)(?:[ -]|\s+e\s+)?){1,3}\s*(?:percent|por ?cento|bps)\b`, 'g');
const SPELLED_SLIPPAGE_AFTER = new RegExp(String.raw`\b(?:(?:${SPELLED}|[0-9]+(?:[.,][0-9]+)?)(?:[ -]|\s+e\s+)?){1,3}\s*(?:percent|por ?cento|bps)\s+(?:de\s+|of\s+)?(?:max(?:imo|imum)?\s+)?slippage\b`, 'g');
/** The message without its stated slippage (digits or words): what is left is what the close says about the position itself. */
const withoutSlippage = (input: string) => input.replace(SLIPPAGE_FIRST(), ' ').replace(SLIPPAGE_AFTER(), ' ').replace(SPELLED_SLIPPAGE_FIRST, ' slippage ').replace(SPELLED_SLIPPAGE_AFTER, ' slippage ');
/** V2 Build 001: a share alone ("Fifty percent.", "Vinte por cento.", "50%", "metade", "partly"): in a Perps conversation, a partial close (not available). */
const SHARE_ONLY = new RegExp(String.raw`^(?:(?:only|just|so|apenas|so a|close|fech\w*|encerr\w*|remov\w*)\s+)*(?:(?:${SPELLED}|[0-9]+(?:[.,][0-9]+)?)(?:[ -]|\s+e\s+)?){1,3}\s*(?:percent|por ?cento|%)(?:\s+(?:of it|dela|disso|da posicao|of the position|of my position))?[.!]?$|^(?:(?:only|just|apenas)\s+)?(?:half|a metade|metade|partly|partially|parcialmente|part of it|uma parte|parte dela|a fraction|uma fracao)[.!]?$`);
/**
 * V2 Build 001: a limit stated where an open needs an exact value ("less than 3x leverage", "até 3x", "up to 50 USDC", "3x no máximo", "at most 2x"):
 * the field it limits, so that value is asked, never read as the limit itself. A slippage (% or bps) is never a limit here: it is a maximum by nature.
 */
const LIMIT = String.raw`(?:less than|more than|fewer than|greater than|lower than|higher than|under|over|below|above|at most|at least|up to|no more than|not more than|maximum(?: of)?|minimum(?: of)?|max(?:imo|imum)?(?: of| de)?|min(?:imo|imum)?(?: of| de)?|ate|no maximo|no minimo|pelo menos|mais (?:do )?que|menos (?:do )?que|mais de|menos de|acima de|abaixo de)`;
function limitedFields(input: string): PerpsField[] {
  const fields = new Set<PerpsField>();
  const unit = (written: string | undefined, around: string): PerpsField | null => written === 'x' || written === 'times' || written === 'vezes' ? 'leverage'
    : written === 'usdc' ? 'collateral' : LEVERAGE_WORD.test(around) ? 'leverage' : COLLATERAL_WORD.test(around) ? 'collateral' : null;
  for (const m of input.matchAll(new RegExp(String.raw`\b${LIMIT}\s+(?:(?:a|o|the)\s+)?((?:(?:leverage|alavancagem|collateral|colateral)\s+(?:of\s+|de\s+)?)?)${NUMBER}\s*(x|usdc|times|vezes)?(?![0-9.,%]|\s*(?:%|bps))`, 'g'))) {
    const field = unit(m[3], m[1]!); if (field) fields.add(field);
  }
  for (const m of input.matchAll(new RegExp(String.raw`${NUMBER}\s*(x|usdc)\s+(?:(?:de\s+)?(?:leverage|alavancagem|collateral|colateral)\s+)?(?:max(?:imum|imo)?|at most|no maximo|or less|or more|ou menos|ou mais|tops|no minimo|at least)\b`, 'g'))) {
    const field = unit(m[2], ''); if (field) fields.add(field);
  }
  return [...fields];
}
/** V2 Build 001: "N times more", "2x more" / "2x mais": adding N or multiplying by N, never guessed ("1x a mais", "1x higher" stay additive). */
const AMBIGUOUS_MORE = /[0-9]\s*(?:times|vezes)\s+(?:more|mais|less|menos|higher|lower|bigger|larger|maior|menor)\b|(?<![0-9.,])(?:[2-9]|[1-9][0-9]+)(?:[.,][0-9]+)?\s*x\s+(?:more|mais)\b/;
/** V2 Build 001: "from 5x to 3x", "de 20 para 30 USDC": one change to the second value, when the first is the plan's own. */
const FROM_TO = new RegExp(String.raw`\b(?:from|de|do|da)\s+${NUMBER}\s*(x|usdc)?\s+(?:to|para|pra|ate)\s+${NUMBER}\s*(x|usdc)?`);
/** V2 Build 001: a change verb before "up to" / "até" makes it the new value ("raise the leverage up to 4x" as "aumente a alavancagem até 4x"). */
const CHANGE_VERB = /\b(?:change|set|make|update|switch|edit|modify|alter|adjust|use|raise|increase|lower|reduce|decrease|bump|take|add|remove|usar|alter\w*|mud\w*|ajust\w*|coloqu\w*|coloc\w*|aument\w*|reduz\w*|diminu\w*|baix\w*|sub(?:a|ir|e)|defin\w*|deix\w*|fix(?:e|ar|a)|ponha|pass(?:e|ar|a))\b/;

// ── V2 Build 001: questions about the actual positions, and closes in context ────────────────────────────────────────────────────────────
/** What a question asks about the owner's actual positions (ordered: a liquidation price is not a liquidation event). */
const INFO_TOPICS: readonly (readonly [PerpsInfoTopic, RegExp])[] = [
  ['LIQUIDATION_PRICE', /\b(?:liquidation|liq) price\b|\bpreco (?:de|da) (?:liquidacao|liq)\b|\b(?:em|a|at) (?:que|what) preco\b.*\bliquid|\bwhat price\b.*\bliquidat/],
  ['NEAR_LIQUIDATION', /\b(?:close|closer|near|nearer|perto|proxim[oa]|longe|far|distance|distancia|risk|risco|danger|perigo)\b.*\bliquid|\bliquid\w*\b.*\b(?:risk|risco|perto|close|near|far|longe)\b/],
  ['LIQUIDATED', /\b(?:liquidated|liquidad[oa]s?|liquidaram|liquidou|liquidacao aconteceu|houve (?:uma )?liquidacao|was there a liquidation)\b/],
  ['PNL', /\b(?:pnl|p ?& ?l|lucro|lucrando|prejuizo|ganhando|perdendo|ganhei|perdi|ganho|perda|profit\w*|loss|losing|winning|gaining|making money|earning|up or down|in the green|in the red|no verde|no vermelho)\b/],
  ['OPEN_STATUS', /\b(?:still open|still there|still active|ainda (?:esta |ta |continua |segue )?(?:abert[oa]|ativ[oa])|continua (?:abert[oa]|ativ[oa])|segue (?:abert[oa]|ativ[oa])|(?:esta|ta) (?:abert[oa]|ativ[oa])|ainda existe|is (?:it|my position|the position|my (?:sol|btc|eth) (?:long|short)|my (?:long|short)) (?:still )?(?:open|active))\b/],
  ['ENTRY', /\b(?:entry price|preco (?:de|da) entrada|entrei a quanto|at what price did i (?:enter|open))\b/],
  ['COLLATERAL', /\b(?:collateral|colateral|margem|margin)\b/],
  ['LEVERAGE', /\b(?:leverage|alavancagem)\b/],
];
/** A question form, or a first-person statement about the position ("fui liquidada", "estou no lucro", "am I close to liquidation"). */
const INFO_FORM = /\?|^(?:what|whats|how|is|are|am i|was|were|did|do i|have i|has|qual|quais|quanto|quantos|como|esta|estou|to|ta|fui|foi|sera|minha|meu|my|e a|e o)\b/;
/** "my", "minha", "eu", "tenho": the owner's own value, not a concept ("what is leverage?" is a concept question for the other readers). */
const OWN_VALUE = /\b(?:my|mine|i|me|minh[ao]s?|meus?|eu|tenho|have|current|atual|estou|to|fui)\b/;
function infoRequest(input: string, active: boolean): PerpsInfoRequest | null {
  if (!INFO_FORM.test(input) || HYPOTHETICAL.test(input) || WHAT_IF.test(input) || CONDITIONED.test(input) || OTHER_POSITION.test(input) || UNSUPPORTED_ORDER.test(input) || anotherRequest(input)) return null;
  // A question about doing something ("can I add 5 USDC to the collateral?", "should I raise the leverage?") is not a question about a value.
  if (CHANGE_VERB.test(input) || OPEN.test(input.replace(/\bstill open\b|\bopen(?=\s*(?:\?|$|positions?\b))/g, ' ')) || /[0-9]\s*(?:x|usdc)\b/.test(input)) return null;
  const topic = INFO_TOPICS.find(([, pattern]) => pattern.test(input))?.[0];
  if (!topic) return null;
  // A position's own value needs the owner's words ("my collateral"); a liquidation, PnL or status question is about the position by itself.
  if ((topic === 'COLLATERAL' || topic === 'LEVERAGE' || topic === 'ENTRY') && !OWN_VALUE.test(input)) return null;
  // Outside a Perps conversation only a question that names Perps or a direction is a Perps one ("fui liquidada?" may be about lending there).
  if (!active && !PERP.test(input) && !LONG.test(input) && !SHORT.test(input)) return null;
  const markets = marketsNamed(input, false), long = LONG.test(input), short = SHORT.test(input);
  return { topic, market: markets.length === 1 ? markets[0]! : null, side: long === short ? null : long ? 'long' : 'short' };
}
/** Any verb that closes or removes a position, in both languages ("remove minha posição", "quero sair dessa posição", "exit this trade"). */
const CLOSE_ANY = /\b(?:close|exit|quit|get out|fech(?:e|ar|a|o)|encerr(?:e|ar|a|o)|zer(?:e|ar|a|o)|sair|saia|sai|remov(?:e|er|a|o)|tir(?:e|ar|a)|desfaz(?:er)?|liquid(?:e|ar) (?:a|minha|essa|esta) posicao)\b/;
const TRADE = /\b(?:trade|trades|operacao|operacoes|posicao|posicoes|position|positions)\b/;
/** "it", "this", "ela", "essa", "isso": the position the conversation is about. */
const REFERENCE = /\b(?:it|this|that|this one|that one|ela|ele|essa|esse|esta|este|isso|aquela|aquele|dela|dele|dessa|desse|desta|deste)\b/;
/** Words about a workflow step, not a position ("remove step 2", "remova a etapa"): never a Perps close. */
const STEP_WORD = /\b(?:step|steps|etapa|etapas|passo|passos|action|acao|acoes|node|bloco|card|workflow|fluxo|recipient|destinatario)\b/;
/** The owner's answer to "which kind of position?": Perps, "Jupiter" alone, or another kind (left to the other readers with the request). */
const FILLER = String.raw`(?:(?:a|the|na|no|em|in|on|de|da|do|uma?|minha|my|e|its|it is|it's|eh|is|on the|in the|pra|para)\s+)*`;
const TARGET_PERPS = new RegExp(String.raw`^${FILLER}(?:(?:position|posicao|posicoes)\s+(?:(?:de|da|na|in|on)\s+)?)?(?:jupiter\s+)?(?:perps?|perpetu\w*|futuros?|alavancad[oa]|leveraged)(?:\s+(?:position|posicao|trade))?(?:\s+(?:da|na|on|in)\s+jupiter)?[.!]?$`);
const TARGET_JUPITER = new RegExp(String.raw`^${FILLER}jupiter[.!]?$`);
const TARGET_OTHER = new RegExp(String.raw`^${FILLER}(?:(?:position|posicao)\s+(?:de|of|in)\s+)?(?:liquidity|liquidez|pool|pools|lp|lending|emprestimo|emprestimos|kamino|aave|orca|uniswap|raydium|meteora|jupiter lend|jlend|supply|deposito|deposit|step|etapa|passo|workflow step)(?:\s+(?:position|posicao))?[.!]?$`);

/**
 * One chat message, read against the open perps question (if any). `NONE`: the message is not a perps request (the conversation continues with its
 * other readers). Pure: the wallet's positions are read by the caller for `POSITIONS`, `INFO` and `CLOSE` and resolved with `resolvePerpsClose`.
 *
 * `context` (Build 004; V2 Build 001 adds `focus` and `offered`): the conversation is about Jupiter Perps (its plan holds a Perps step, a Perps run of
 * this workflow, or a positions read in this conversation for the connected wallet). There "show my positions", "close my position", "fui
 * liquidada?" are about the wallet's Perps positions, read from the protocol as always (never assumed still open). A bare "close it" / "remove" needs
 * `focus`; a close that names no kind of position is asked (Perps among the options) when Perps is `offered` and nothing else says which.
 */
export function decidePerpsTurn(message: string, open: PerpsQuestion | null, plan: JupiterPerpsOpenInput | null = null, context: boolean | PerpsContext = false): PerpsTurn {
  if (typeof message !== 'string' || message.length > 1024) return NONE;
  const scope: PerpsContext = typeof context === 'boolean' ? { active: context } : context;
  const perpsContext = scope.active || Boolean(scope.focus);
  let input = plain(message);
  if (!input) return NONE;
  if (open && (CANCEL.test(input) || /^(?:forget (?:it|that|this)(?: (?:operation|order|trade|position|request))?|esquece (?:isso|essa operacao|essa posicao)|cancel (?:it|that|this)(?: (?:operation|order|trade|position|request))?|cancela (?:isso|essa operacao))[.!]?$/.test(input)))
    return { kind: 'CANCELLED', text: COPY.cancelled };
  // V2 Build 001: the answer to "which kind of position do you want to close?" resumes the owner's own close; another kind leaves it to its readers.
  if (open?.kind === 'TARGET') {
    if (TARGET_PERPS.test(input) || (open.jupiter && /^(?:jupiter\s+)?perps?[.!]?$/.test(input))) return decidePerpsTurn(`${open.request} perps`, null, plan, { ...scope, active: true });
    if (TARGET_JUPITER.test(input)) return { kind: 'ASK', open: { ...open, jupiter: true }, text: COPY.targetJupiter, options: targetJupiterOptions };
    if (TARGET_OTHER.test(input) || (open.jupiter && /^(?:jupiter\s+)?(?:lend|lending)[.!]?$/.test(input))) return { kind: 'HANDOFF', text: `${open.request} (${open.jupiter && !/jupiter/.test(input) ? 'jupiter ' : ''}${input.replace(/[.!]$/, '')})` };
  }
  // V2 Build 001: "fifty percent", "vinte por cento", "metade" in a Perps conversation (or answering "which position?") is a partial close: not available.
  if ((perpsContext || open?.kind === 'CLOSE') && SHARE_ONLY.test(input)) return { kind: 'REFUSED', text: COPY.partial, open: open?.kind === 'CLOSE' ? open : null };
  // V2 Build 001: "from 5x to 3x" changes the plan to 3x when 5x is the plan's own value (one change, never two); otherwise it is said back.
  if (plan && CHANGE_VERB.test(input)) {
    const fromTo = FROM_TO.exec(input);
    if (fromTo) {
      const units = `${fromTo[2] ?? ''} ${fromTo[4] ?? ''}`, field: PerpsField | null = /x/.test(units) || (!/usdc/.test(units) && LEVERAGE_WORD.test(input) && !COLLATERAL_WORD.test(input)) ? 'leverage'
        : /usdc/.test(units) || (COLLATERAL_WORD.test(input) && !LEVERAGE_WORD.test(input)) ? 'collateral' : null;
      if (!field) return { kind: 'REFUSED', text: COPY.relativeField, open: null };
      const from = decimal(fromTo[1]!);
      let current: string | null = from;
      if (field === 'leverage' && from !== null) { try { current = canonicalPerpsLeverage(from); } catch { current = null; } }
      if (current === null || current !== plan[field]) return { kind: 'REFUSED', open: null, text: fromMismatch(field, plan) };
      input = input.replace(fromTo[0], `para ${fromTo[3]}${fromTo[4] ?? fromTo[2] ?? ''}`);
    }
    // "raise the leverage up to 4x" reads as "até 4x" (the new value), the same in both languages; "up to" with no change verb stays a limit.
    input = input.replace(/\bup to\s+(?=(?:the\s+|o\s+|a\s+)?[0-9])/g, 'ate ');
  }
  // Build 006: the answer to FloFi's own "which value?" question about the plan (its buttons, or the field named).
  // Review (security): the answer applies to the plan as it is NOW (a Canvas change made after FloFi asked is kept); no plan left, no question.
  // Review (chat): a question is never an answer, and a message that states nothing about the plan (no number, field, market or side) releases the
  // question instead of being held by it.
  const bareAnswer = open?.kind === 'EDIT' && open.value !== null && /^(?:collateral|colateral|o colateral|leverage|alavancagem|a alavancagem)[.!]?$/.test(input);
  const aboutPlan = bareAnswer || /[0-9]/.test(input) || PLAN_FIELD.test(input) || LONG.test(input) || SHORT.test(input) || marketsNamed(input, false).length > 0;
  // Build 006 (review: chat): a hypothetical is a question for the other readers; a negation or a limit is said back, and the plan stays.
  // Build 006 (final review: chat): "keep the leverage" / "mantenha a alavancagem" answering "which value?" says what stays, not what changes: asked again.
  if (open?.kind === 'EDIT' && plan && /\b(?:keep|leave|stay|same|unchanged|manten\w*|mantem|deix\w*|fica\w*|igual)\b/.test(input))
    return open.value === null ? { kind: 'ASK', open: { kind: 'EDIT', plan, value: null }, text: COPY.editWhat, options: noOptions }
      : { kind: 'ASK', open: { kind: 'EDIT', plan, value: open.value }, text: editWhich(open.value), options: editChoices(open.value) };
  // Build 006 (re-review: chat): only where an edit of the plan would otherwise run (never a close, an open, wallet talk or another reader's request).
  const answersEdit = open?.kind === 'EDIT' && aboutPlan && !asksQuestion(input) && !relativeMarker(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) &&
    !anotherRequest(input) && !(POSITION.test(input) && READ.test(input));
  const absoluteEdit = editRequest(input) && !asksQuestion(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) && !anotherRequest(input);
  if (plan && (answersEdit || relativeRequest(input) || absoluteEdit)) {
    if (HYPOTHETICAL.test(input) || WHAT_IF.test(input)) return NONE;
    // V2 Build 001: advice ("would it be better to set the leverage to 3x") is never an edit; a time or condition is never dropped from one.
    if (ADVICE.test(input)) return NONE;
    if (CANCEL_WORD.test(input)) return { kind: 'REFUSED', text: COPY.cancelledRequest, open: null };
    if (/\b(?:when|whenever|(?<!at )once|unless|tomorrow|tonight|later|next (?:week|month|day|hour|time)|quando|assim que|amanha|mais tarde|semana que vem|daqui a|caso)\b/.test(input) || SPOKEN_TIME.test(input.replace(OPENED_WHEN, ' ')))
      return { kind: 'REFUSED', text: COPY.conditional, open: null };
    // A max slippage ("slippage máximo de 1%") is a value, not a limit on the plan.
    if (HEDGED.test(withoutSlippage(input))) return { kind: 'REFUSED', text: COPY.hedged, open: null };
  }
  if (open?.kind === 'EDIT' && plan && aboutPlan && !asksQuestion(input) && !relativeMarker(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) && !anotherRequest(input) && !(POSITION.test(input) && READ.test(input))) {
    return editPlan(bareAnswer ? `${input} ${open.value}` : input, plan, open.value !== null && !new RegExp(NUMBER).test(input) ? open.value : null);
  }
  // Build 005: a change of the prepared plan by an amount ("add 5 USDC to the collateral"), read against the plan, never as the amount itself.
  if (plan && relativeRequest(input)) return relativeEdit(input, plan);
  // Build 006: a change to the workflow's prepared, unexecuted open ("Alterar para 1 USDC"), never a new open, a close, another request or wallet talk.
  if (plan && editRequest(input) && !asksQuestion(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) && !anotherRequest(input)) return editPlan(input, plan, null);
  const side = LONG.test(input) || SHORT.test(input), perp = PERP.test(input);
  // Build 004: in a Perps conversation a position request needs no "perp" or direction; a position of another kind stays with its own reader.
  const contextual = perpsContext && (POSITION.test(input) || TRADE.test(input)) && !OTHER_POSITION.test(input);
  const leveraged = new RegExp(String.raw`[0-9]\s*x\b`).test(input) || LEVERAGE_WORD.test(input);
  // V2 Build 001: a question about the actual positions ("fui liquidada?", "what is my current PnL?", "minha posição continua aberta?"): read-only.
  const info = CLOSE_ANY.test(input) && !ASKING.test(input) ? null : infoRequest(input, perpsContext);
  if (info) return { kind: 'INFO', request: info };
  // A fresh request is recognised by its own words, whatever question is open (it replaces that question).
  // "Show my open perpetual positions" (the owner's own positions: "what is a long position?" is a question for the other readers).
  if ((perp || side || contextual) && POSITION.test(input) && READ.test(input) && OWN.test(input) && !CLOSE_ANY.test(input)) return { kind: 'POSITIONS' };
  // Collateral changes on an open position are not part of this integration; they are said as such, never read as an open or a close.
  // Build 002 (Perps intent): in a Perps conversation "remove collateral from my SOL" is about a Perps position too (its market named, or nothing
  // of another kind): the margin change is said as not available, never read as a full close of that position.
  if (MARGIN.test(input) && (perp || side || contextual || (perpsContext && REFERENCE.test(input)) || (perpsContext && marketsNamed(input, false).length > 0
    && REMOVAL.test(input) && !OTHER_POSITION.test(input) && !OTHER_PROTOCOL.test(input) && !anotherRequest(input))) && !leveraged) return { kind: 'REFUSED', text: COPY.margin, open: null };
  // Build 005: "add 5 USDC to my SOL long position" is a margin change of an open position (not available), never a new open or a plan edit.
  if (POSITION.test(input) && !OTHER_POSITION.test(input) && (PLUS.test(input) || MINUS.test(input)) && /[0-9]\s*usdc\b/.test(input) && !CLOSE.test(input) && !OPEN.test(input))
    return { kind: 'REFUSED', text: COPY.margin, open: null };
  if (/^(?:my |meus? |minhas? )?perps?(?: positions?)?[.?!]?$/.test(input)) return { kind: 'POSITIONS' };
  if (contextual && /^(?:my |meus? |minhas? )?(?:positions?|posic(?:ao|oes))[.?!]?$/.test(input)) return { kind: 'POSITIONS' };
  // V2 Build 001: what a close refers to. By its own words (Perps, a direction, or a Perps market with "position"); by the conversation ("close my
  // position", "quero sair dessa posição"); or, with a position just read, by reference alone ("close it", "fecha ela", "remove").
  const generic = CLOSE_ANY.test(input) && !OTHER_POSITION.test(input) && !anotherRequest(input) && !STEP_WORD.test(input) && !OTHER_PROTOCOL.test(input);
  const referenced = generic && Boolean(scope.focus) && (REFERENCE.test(input) || /^(?:(?:please|por favor|pode|can you|quero|i want to)\s+)?(?:close|exit|remove|remova|remover|fecha|feche|fechar|encerra|encerre|encerrar|sai|sair|zera|zerar)(?: (?:tudo|all|everything|a posicao|the position|the trade))?[.!]?$/.test(input));
  const marketed = generic && perpsContext && marketsNamed(input, false).length > 0;
  // "Don't open that position", "não feche ela" in a Perps conversation: said back as not wanting it, never left for another reader to act on.
  if (perpsContext && NEGATION.test(input) && (CLOSE_ANY.test(input) || OPEN.test(input)) && (TRADE.test(input) || REFERENCE.test(input)) && !OTHER_POSITION.test(input)
    && !STEP_WORD.test(input) && !anotherRequest(input)) return { kind: 'REFUSED', text: COPY.negatedAction, open: null };
  // "Close partly", "fecha só metade": a share of the position the conversation is about (refused below as partial, never a full close).
  const shared = generic && perpsContext && (PARTIAL.test(input) || FRACTION.test(input));
  const closing = (CLOSE.test(input) && (perp || side || contextual)) || (generic && (perp || side || contextual || referenced || marketed || shared));
  if (closing) {
    const not = notNow(input);
    if (not) return not;
    // Build 002 (review: security): a margin change is never a close, whatever else the message says ("…minha posição alavancada"); taking leverage,
    // profit or funds out of a position is a change of that position (not available), never a full close of it.
    if (MARGIN.test(input)) return { kind: 'REFUSED', text: COPY.margin, open: null };
    if (REMOVED_OBJECT.test(input) && !closeProceeds(input))
      return { kind: 'REFUSED', text: LEVERAGE_WORD.test(input) ? COPY.margin : COPY.partial, open: null };
    const refusal = unsupported(input, true);
    if (refusal) return { kind: 'REFUSED', text: refusal, open: null };
    const reading = read(input, null);
    // Review (chat): a named slippage FloFi cannot read is refused even when another refusal was noted first (never the default).
    if (reading.refusal === COPY.slippageConflict) return { kind: 'REFUSED', text: COPY.slippageConflict, open: null };
    if (reading.refusal === COPY.slippage || (/\bslippage\b/.test(input) && reading.draft.slippage === undefined)) return { kind: 'REFUSED', text: COPY.slippage, open: null };
    // Build 006 (review: protocol-integrations): any other refusal of what the close states is said, never dropped; two markets or directions named
    // ask for the one position, never widen to "any".
    if (reading.refusal) return { kind: 'REFUSED', text: reading.refusal, open: null };
    if (reading.conflict.includes('market') || reading.conflict.includes('side')) return { kind: 'REFUSED', text: COPY.closeOne, open: null };
    return { kind: 'CLOSE', request: { market: reading.draft.market ?? null, side: reading.draft.side ?? null, slippage: reading.draft.slippage ?? JUPITER_PERPS_DEFAULT_SLIPPAGE } };
  }
  // V2 Build 001: "remove minha posição" / "close my position" with nothing yet about its kind: asked, with Perps among the options, and the owner's
  // own words kept for the answer (never replaced by a positions listing). Where Perps is not offered, the other readers keep it as before.
  if (generic && scope.offered && !perpsContext && TRADE.test(input) && !open && !WHAT_IF.test(input) && !(HYPOTHETICAL.test(input) && ASKING.test(input))
    && !/^(?:what|whats|how|why|which|o que|oque|como|por que|porque|quanto|quantos|qual)\b/.test(input)) return { kind: 'ASK', open: { kind: 'TARGET', request: input, jupiter: false }, text: COPY.target, options: targetOptions };
  // V2 Build 001: "quero abrir uma posição no ETH" in a Perps conversation is an open (its direction, collateral and leverage are asked).
  const marketOpen = OPEN.test(input) && perpsContext && POSITION.test(input) && marketsNamed(input, false).length === 1 && !OTHER_POSITION.test(input) && !anotherRequest(input);
  const fresh = (OPEN.test(input) && (side || perp || leveraged)) || (side && !OTHER_REQUEST.test(input) && (leveraged || /[0-9]\s*usdc\b/.test(input))) || /^(?:long|short)\s+\S/.test(input) || marketOpen;
  if (fresh && !(open?.kind === 'OPEN' && /^(?:long|short|comprad[oa]|vendid[oa])[.!]?$/.test(input))) {
    const not = notNow(input);
    if (not) return not;
    const refusal = unsupported(input, false);
    if (refusal) return { kind: 'REFUSED', text: refusal, open: null };
    const reading = read(input, null);
    if (reading.refusal) return { kind: 'REFUSED', text: reading.refusal, open: null };
    // V2 Build 001: a limit ("less than 3x", "até 3x", "up to 50 USDC") is never the value: that field is asked.
    const limited = limitedFields(input);
    const draft: { -readonly [K in keyof PerpsDraft]: PerpsDraft[K] } = { ...reading.draft };
    for (const field of limited) delete draft[field];
    const next = advance(draft, reading.conflict);
    if (next.kind === 'ASK' && next.open.kind === 'OPEN' && limited.includes(next.open.field))
      return { ...next, text: next.open.field === 'leverage' ? COPY.limitLeverage : COPY.limitCollateral };
    return next;
  }
  if (!open || open.kind === 'EDIT' || open.kind === 'TARGET') return NONE;
  if (open.kind === 'CLOSE') {
    if (anotherRequest(input) || OTHER_POSITION.test(input) || STEP_WORD.test(input)) return NONE;
    // Build 006 (final review, chat): "not the SOL one", "keep SOL" or "should I close the SOL one?" never selects that position.
    const not = notARequest(input, open);
    if (not) return not;
    // The answer names one of the offered positions: its button, its number, or the market and/or direction that leaves exactly one.
    const ordinal = /^(?:#|n[o.]? ?)?([1-9])[.)]?$/.exec(input);
    if (ordinal) { const chosen = open.candidates[Number(ordinal[1]) - 1]; return chosen ? selected(chosen, open.slippage) : again(open); }
    const exact = open.candidates.find(c => plain(candidateLabel(c)) === input);
    if (exact) return selected(exact, open.slippage);
    // Build 002 (review: security): "half of the SOL one", "o de SOL amanhã", "SOL long in an hour" answer which position but ask for another operation.
    if (CONDITIONAL.test(input) || SPOKEN_TIME.test(input.replace(OPENED_WHEN, ' '))) return { kind: 'REFUSED', text: COPY.conditional, open };
    if (MARGIN.test(input)) return { kind: 'REFUSED', text: COPY.margin, open };
    if (PARTIAL.test(withoutSlippage(input)) || FRACTION.test(input) || /[0-9]\s*%/.test(input)) return { kind: 'REFUSED', text: COPY.partial, open };
    const markets = marketsNamed(input, true), long = LONG.test(input), short = SHORT.test(input);
    if (!markets.length && !long && !short) return NONE;
    const left = open.candidates.filter(c => (!markets.length || markets.includes(c.market)) && (long === short || c.side === (long ? 'long' : 'short')));
    return left.length === 1 ? selected(left[0]!, open.slippage) : again(open);
  }
  // An answer is held to the same scope as a request: unsupported orders, protocols and networks are refused, never dropped; another kind of
  // request (a transfer, a swap) is not an answer, and is left to the other readers.
  const refusal = unsupported(input, false);
  if (refusal) return { kind: 'REFUSED', text: refusal, open };
  if (OTHER_REQUEST.test(input)) return NONE;
  // Build 006 (final review: chat): "I don't want 5x" or "not 10x" answering "What leverage?" is not that leverage; the question stays open.
  const not = notARequest(input, open);
  if (not) return not;
  // Build 002 (review: security): "20 USDC tomorrow", "2x if SOL drops" answer the question for later: said as not available, the question kept.
  if (CONDITIONAL.test(input) || SPOKEN_TIME.test(input)) return { kind: 'REFUSED', text: COPY.conditional, open };
  // A limit instead of a value ("max 3x", "more than 20 USDC", "até 3x", "up to 3x") answers nothing: the same question is asked again.
  if (HEDGED.test(withoutSlippage(input)) || limitedFields(input).length) return ask(open.field, open.draft);
  const reading = read(input, open.field);
  const stated = Object.keys(reading.draft).length > 0 || reading.conflict.length > 0 || reading.refusal !== null;
  if (!stated) return NONE;
  if (reading.refusal) return { kind: 'REFUSED', text: reading.refusal, open };
  // The answer fills what was asked (and anything else it states); it never overwrites what the owner already said unless it says so again.
  return advance({ ...open.draft, ...reading.draft }, reading.conflict);
}
const selected = (c: PerpsCandidate, slippage: string): PerpsTurn =>
  ({ kind: 'CLOSE_SELECTED', input: { operation: 'close', market: c.market, side: c.side, position: c.position, slippage } });
const again = (open: Extract<PerpsQuestion, { kind: 'CLOSE' }>): PerpsTurn =>
  ({ kind: 'ASK', open, text: COPY.which, options: { EN: open.candidates.map(candidateLabel), PT: open.candidates.map(candidateLabel) } });

/**
 * A close request against the positions the protocol reports for the connected wallet now. One match is prepared (its position account is the
 * protocol's own); several are asked with one button each; none is said as such. Never a position chosen for the owner.
 */
export function resolvePerpsClose(request: PerpsCloseRequest, positions: readonly PerpsCandidate[], requireSelection = false): PerpsTurn {
  if (!positions.length) return { kind: 'REFUSED', text: COPY.none, open: null };
  const matches = positions.filter(p => (request.market === null || p.market === request.market) && (request.side === null || p.side === request.side));
  if (!matches.length) {
    const wanted = [request.market, request.side ? sideLabel(request.side) : null].filter(Boolean).join(' ');
    const held = positions.map(p => `${p.market} ${sideLabel(p.side)}`).join(', ');
    return { kind: 'REFUSED', open: null, text: text(`You have no open ${wanted} position on Jupiter Perps. Open positions: ${held}.`,
      `Você não tem posição ${wanted} aberta na Jupiter Perps. Posições abertas: ${held}.`) };
  }
  if (matches.length === 1 && !requireSelection) return selected(matches[0]!, request.slippage);
  return again({ kind: 'CLOSE', candidates: matches, slippage: request.slippage });
}
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the same request already understood (`domain/guided-flows.ts`: closed values a model typed), so no words are read here.
 * A value the person did not settle is absent and asked, as in the sentence reader; `unsettled` is a change whose value nobody gave.
 */
export type PerpsShift = AgentAmountChange & { readonly field: 'collateral' | 'leverage' };
export type PerpsAsked =
  | { readonly op: 'OPEN'; readonly draft: PerpsDraft }
  /** `part`: they want less than the whole position closed, which FloFi does not do. */
  | { readonly op: 'CLOSE'; readonly market?: JupiterPerpsMarketId; readonly side?: JupiterPerpsSideId; readonly slippage?: string; readonly part?: boolean;
    /** Which position is contradicted by their own words: it is asked, never picked among the open ones. */ readonly unsettled?: boolean }
  | { readonly op: 'POSITIONS'; readonly topic?: PerpsInfoTopic; readonly market?: JupiterPerpsMarketId; readonly side?: JupiterPerpsSideId }
  | { readonly op: 'CHANGE'; readonly changes: PerpsDraft; readonly by?: PerpsShift; readonly unsettled?: boolean };
/** The turn of a typed request: the reader's own questions, refusals and results. The caller reads the wallet's positions and resolves a close, as always. */
export function perpsTurnOf(asked: PerpsAsked, plan: JupiterPerpsOpenInput | null): PerpsTurn {
  if (asked.op === 'POSITIONS') return asked.topic ? { kind: 'INFO', request: { topic: asked.topic, market: asked.market ?? null, side: asked.side ?? null } } : { kind: 'POSITIONS' };
  if (asked.op === 'CLOSE' && (asked.part || asked.unsettled)) return { kind: 'REFUSED', text: asked.part ? COPY.partial : COPY.closeOne, open: null };
  const slippage = asked.op === 'CLOSE' ? asked.slippage : asked.op === 'OPEN' ? asked.draft.slippage : asked.changes.slippage;
  // A slippage they stated outside the range is refused with it, never replaced by the default.
  if (slippage !== undefined && !(/^[1-9][0-9]{0,3}$/.test(slippage) && Number(slippage) >= P.minimumSlippageBps && Number(slippage) <= P.maximumSlippageBps))
    return { kind: 'REFUSED', text: COPY.slippage, open: null };
  if (asked.op === 'CLOSE') return { kind: 'CLOSE', request: { market: asked.market ?? null, side: asked.side ?? null, slippage: slippage ?? JUPITER_PERPS_DEFAULT_SLIPPAGE } };
  const { leverage: typed, ...stated } = asked.op === 'OPEN' ? asked.draft : asked.changes;
  let leverage: string | undefined;
  try { leverage = typed === undefined ? undefined : canonicalPerpsLeverage(typed); }
  catch { return { kind: 'REFUSED', text: COPY.leverageInvalid, open: asked.op === 'OPEN' ? { kind: 'OPEN', field: 'leverage', draft: stated } : null }; }
  const draft: PerpsDraft = { ...stated, ...leverage === undefined ? {} : { leverage } };
  if (asked.op === 'OPEN') return advance(draft);
  if (!plan) return { kind: 'REFUSED', text: COPY.noPlan, open: null };
  if (asked.unsettled) return { kind: 'ASK', open: { kind: 'EDIT', plan, value: null }, text: COPY.editWhat, options: noOptions };
  if (!asked.by) return changedPlan(plan, draft);
  const { field, ...by } = asked.by, value = changedAmount(plan[field], by, field === 'leverage' ? 12 : PLAN_SCALE.collateral);
  // A leverage is never cut to the two decimals it takes: one that needs more is refused.
  if (field === 'leverage' && (value?.split('.')[1] ?? '').length > PLAN_SCALE.leverage) return { kind: 'REFUSED', text: COPY.leverageInvalid, open: null };
  const shifted = planAt(plan, field, value === null ? 0n : toUnits(value, PLAN_SCALE[field]));
  if (shifted.kind !== 'OPEN') return shifted;
  // "Add 5 USDC and use 3x": the other values are set on the plan the shift gave; one the plan already holds changes nothing.
  const set = (Object.keys(draft) as (keyof PerpsDraft)[]).some(field => draft[field] !== shifted.input[field]);
  const both = set ? changedPlan(shifted.input, draft) : shifted;
  return set && both.kind === 'OPEN' ? { ...both, edited: [...shifted.edited ?? [], ...both.edited ?? []] } : both;
}
/** The canonical English sentence of an open (what the chat echoes and the tests re-read). */
export const perpsOpenSentence = (i: JupiterPerpsOpenInput): string =>
  `open a ${i.market} ${i.side} with ${i.collateral} USDC collateral and ${i.leverage}x leverage`;

/** What the chat says around a perps turn (both languages). */
export const PERPS_CHAT_COPY = Object.freeze({
  stalePosition: text('The Jupiter Perps position discussed here is no longer reported open for this wallet. Ask to see your open positions before choosing another one.',
    'A posição da Jupiter Perps desta conversa já não aparece aberta nesta carteira. Peça para ver as suas posições abertas antes de escolher outra.'),
  focusWallet: text('This conversation was about a position for a different Solana wallet. Switch back to that wallet, or ask explicitly about Jupiter Perps on your current Solana wallet.',
    'Esta conversa era sobre uma posição de outra carteira Solana. Volte àquela carteira ou pergunte explicitamente sobre a Jupiter Perps na sua carteira Solana atual.'),
  connect: text('Connect your Solana wallet first: positions are read for the connected wallet on Solana mainnet.',
    'Conecte a sua carteira Solana primeiro: as posições são lidas da carteira conectada na Solana mainnet.'),
  unavailable: text('Jupiter Perps is not enabled in this FloFi deployment, so nothing was read or prepared.',
    'A Jupiter Perps não está habilitada nesta implantação da FloFi, então nada foi lido nem preparado.'),
  unverified: text('Jupiter Perps positions could not be read from the public protocol here, so nothing is shown.',
    'As posições da Jupiter Perps não puderam ser lidas do protocolo público aqui, então nada é mostrado.'),
  otherSteps: text('A perpetual position is its own workflow: it is never combined with other actions. Create a new workflow to continue.',
    'Uma posição perpétua é um fluxo próprio: ela nunca é combinada com outras ações. Crie um novo fluxo para continuar.'),
  busy: text('A Jupiter Perps request is still being signed or verified. Wait for its result before preparing another one.',
    'Uma solicitação da Jupiter Perps ainda está sendo assinada ou verificada. Aguarde o resultado antes de preparar outra.'),
  // Build 006: a plan already sent to the network is a record of that transaction; editing it would not change the position it opened.
  submitted: text('This plan was already sent to Jupiter Perps, so it cannot be edited: changing it would not change your open position. Ask for your open positions, close one, or open a new one.',
    'Este plano já foi enviado para a Jupiter Perps, então não pode ser editado: mudá-lo não mudaria a sua posição aberta. Peça as suas posições abertas, feche uma ou abra uma nova.'),
});
/**
 * Build 006: the chat's confirmation of an edited, still unexecuted plan: what changed, the whole plan as it now is, and that the earlier simulation
 * and Review no longer apply (the step was replaced; a fresh simulation and Review are required before any signature).
 */
export function perpsEditedText(input: JupiterPerpsOpenInput, edited: readonly PerpsField[]): { readonly text: Text; readonly notes: Readonly<Record<PerpsLanguage, readonly string[]>> } {
  const names = { EN: { market: 'market', side: 'direction', collateral: 'collateral', leverage: 'leverage' }, PT: { market: 'mercado', side: 'direção', collateral: 'colateral', leverage: 'alavancagem' } };
  const list = (language: PerpsLanguage) => edited.length ? edited.map(field => names[language][field]).join(', ') : 'slippage';
  const side = sideLabel(input.side), market = `${input.market}-PERP`, prepared = perpsPreparedText(input);
  return {
    text: text(`Updated the plan (${list('EN')}): open a ${side} on ${market} with ${input.collateral} USDC collateral and ${input.leverage}x leverage on Jupiter Perps (Solana mainnet). The earlier simulation and Review no longer apply: simulate and review it again before you sign. Nothing is signed or sent until you do.`,
      `Plano atualizado (${list('PT')}): abrir um ${side} em ${market} com ${input.collateral} USDC de colateral e alavancagem de ${input.leverage}x na Jupiter Perps (Solana mainnet). A simulação e a Revisão anteriores não valem mais: simule e revise de novo antes de assinar. Nada é assinado nem enviado até você fazer isso.`),
    notes: prepared.notes };
}
const percent = (bps: string) => `${Number(bps) / 100}%`;
/**
 * The chat's confirmation of a prepared perps step: exactly what the owner asked, and that nothing is signed or sent before Review. The slippage
 * bound is said because the owner may not have stated it (the profile's default is used; any other value is the owner's own words).
 */
export function perpsPreparedText(input: JupiterPerpsOpenInput | JupiterPerpsCloseInput): { readonly text: Text; readonly notes: Readonly<Record<PerpsLanguage, readonly string[]>> } {
  const side = sideLabel(input.side), market = `${input.market}-PERP`;
  if (input.operation === 'open') return {
    text: text(`Prepared: open a ${side} on ${market} with ${input.collateral} USDC collateral and ${input.leverage}x leverage on Jupiter Perps (Solana mainnet). Nothing is signed or sent until you review it and sign in your wallet.`,
      `Preparado: abrir um ${side} em ${market} com ${input.collateral} USDC de colateral e alavancagem de ${input.leverage}x na Jupiter Perps (Solana mainnet). Nada é assinado nem enviado até você revisar e assinar na sua carteira.`),
    notes: { EN: [`Max slippage on the entry price: ${percent(input.slippage)}.`, 'Review shows the position size, entry and liquidation prices and every protocol fee before you sign. If you already hold this position, the protocol increases it and Review shows the result.'],
      PT: [`Slippage máximo no preço de entrada: ${percent(input.slippage)}.`, 'A Revisão mostra o tamanho da posição, os preços de entrada e de liquidação e todas as taxas do protocolo antes de você assinar. Se você já tem essa posição, o protocolo a aumenta e a Revisão mostra o resultado.'] } };
  return {
    text: text(`Prepared: close your ${market} ${side} position in full on Jupiter Perps (Solana mainnet). Nothing is signed or sent until you review it and sign in your wallet.`,
      `Preparado: fechar por inteiro a sua posição ${side} em ${market} na Jupiter Perps (Solana mainnet). Nada é assinado nem enviado até você revisar e assinar na sua carteira.`),
    notes: { EN: [`Max slippage on the exit price: ${percent(input.slippage)}.`, 'Review shows the size closed, estimated proceeds, PnL and fees before you sign.'],
      PT: [`Slippage máximo no preço de saída: ${percent(input.slippage)}.`, 'A Revisão mostra o tamanho fechado, o valor estimado a receber, o PnL e as taxas antes de você assinar.'] } };
}

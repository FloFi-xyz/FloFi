// SPDX-License-Identifier: AGPL-3.0-only
import { JUPITER_PERPS_MAINNET } from '@defi-workflow-engine/action-registry';
import type { JupiterPerpsMarketId, JupiterPerpsSideId } from '@defi-workflow-engine/workflow-contracts';
import { perpsUsdAmount } from './jupiter-perps-presentation';
import { canonicalPerpsLeverage, JUPITER_PERPS_DEFAULT_SLIPPAGE, type JupiterPerpsCloseInput, type JupiterPerpsOpenInput } from './jupiter-perps-authoring';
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
 */
export type PerpsLanguage = 'EN' | 'PT';
type Text = Readonly<Record<PerpsLanguage, string>>;
type Options = Readonly<Record<PerpsLanguage, readonly string[]>>;
export type PerpsDraft = { readonly market?: JupiterPerpsMarketId; readonly side?: JupiterPerpsSideId; readonly collateral?: string; readonly leverage?: string;
  readonly slippage?: string };
export type PerpsField = 'market' | 'side' | 'collateral' | 'leverage';
/** One position the owner may close, as the protocol reported it (display values only; the position account identifies it). */
export type PerpsCandidate = { readonly position: string; readonly market: JupiterPerpsMarketId; readonly side: JupiterPerpsSideId; readonly sizeUsd: string };
export type PerpsQuestion =
  | { readonly kind: 'OPEN'; readonly field: PerpsField; readonly draft: PerpsDraft }
  | { readonly kind: 'CLOSE'; readonly candidates: readonly PerpsCandidate[]; readonly slippage: string }
  /** Build 006: which value of the prepared plan to change ("Alterar para 5": the collateral or the leverage?), or what to change at all. */
  | { readonly kind: 'EDIT'; readonly plan: JupiterPerpsOpenInput; readonly value: string | null };
export type PerpsCloseRequest = { readonly market: JupiterPerpsMarketId | null; readonly side: JupiterPerpsSideId | null; readonly slippage: string };
export type PerpsTurn =
  | { readonly kind: 'NONE' }
  | { readonly kind: 'CANCELLED'; readonly text: Text }
  | { readonly kind: 'REFUSED'; readonly text: Text; readonly open: PerpsQuestion | null }
  | { readonly kind: 'ASK'; readonly open: PerpsQuestion; readonly text: Text; readonly options: Options }
  /** `edited`: Build 006, the plan's own values this turn changed (the step is replaced, never duplicated; it must be simulated and reviewed again). */
  | { readonly kind: 'OPEN'; readonly input: JupiterPerpsOpenInput; readonly edited?: readonly PerpsField[] }
  | { readonly kind: 'POSITIONS' }
  | { readonly kind: 'CLOSE'; readonly request: PerpsCloseRequest }
  | { readonly kind: 'CLOSE_SELECTED'; readonly input: JupiterPerpsCloseInput };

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
const PARTIAL = /\b(?:half|metade|partial(?:ly)?|parcial(?:mente)?|part of|parte d[aeo]|some|most|portion|bit|little|piece|pouco|porcao|pedaco|maior parte|alguma parte)\b|[0-9]\s*%/;
const MARGIN = /\b(?:add|remove|deposit|withdraw|increase|decrease|adicion\w*|remov\w*|deposit\w*|sac\w*|retir\w*|aument\w*|reduz\w*|diminu\w*)\b.*\b(?:collateral|margin|colateral|margem|garantia)\b/;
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
/** Whether a message is a change of the prepared plan: an edit verb, nothing another reader owns, and (for "troque…", also a swap verb) a plan field. */
/**
 * Review (workflow, chat): a message with any relative or comparative marker ("by 5", "em 1x", "5 USDC a mais", "1x higher", "para menos 5", "+5",
 * "double") is never a plan edit, wherever the marker sits: only an absolute value ("to/para N") edits the plan. It is left to the other readers.
 */
/** A question about the plan or anything else ("what is leverage?", "qual o preço do BTC?") is never a plan edit nor an answer to one. */
const QUESTION = /\?|^(?:what|whats|how|why|when|which|who|is|are|can|could|does|do|should|qual|quais|o que|oque|como|por que|porque|quando|quem|quanto|sera)\b/;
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
const HEDGED = /\b\w+n't\b|\b(?:n|cannot|dont|cant|wont|didnt|doesnt|isnt|arent|wasnt|werent|wouldnt|shouldnt|couldnt|havent|hasnt|never|not|do not|nao|nunca|jamais|nem|evit\w*|than|at most|no more|up to|no maximo|mais (?:do )?que|menos (?:do )?que)\b|\bmax(?:imum|imo)?\s+(?:of\s+|de\s+)?[0-9]|[0-9]\s*x?\s+max(?:imum|imo)?\b/;
const HYPOTHETICAL = /^(?:if|what if|suppose|imagine|e se|se|caso)\b|\b(?:if i|if we|se eu|e se)\b/;
/**
 * Build 006 (final review: chat): a close or an open the owner says not to do ("don't close my SOL long", "não feche…", "never open…") is refused, and
 * a request for advice ("should I close my SOL long?", "how do I close a long?", "devo fechar…") is left to the other readers: neither prepares a step.
 * A polite request ("can you close my SOL long?") and a later instruction after a change of mind ("…I don't want the long anymore, close my SOL long")
 * stay requests.
 */
// Build 006 (final review, chat): fail-closed instead of a list of phrasings. Any negation anywhere in a message that would prepare a Perps step (a
// close, the answer to "which position?", an open, the answer to an open's question) refuses it; any question or request for advice is left to the
// other readers, unless it is a polite request ("can you close my SOL long?", "please…", "pode…").
const NEGATION = /\b\w+n't\b|\b(?:n|no|not|cannot|dont|cant|wont|didnt|doesnt|isnt|arent|wasnt|werent|wouldnt|shouldnt|couldnt|havent|hasnt|never|nao|nunca|nem|jamais|evit\w*|avoid|without|sem|except|exceto|keep|leave|manten\w*|mantem)\b/;
const POLITE = /^(?:can|could|would|will) you\b|^(?:please|pls|pode|poderia|por favor|voce pode|vc pode)\b/;
const ASKING = /\?|^(?:what|whats|how|why|when|which|who|is|are|can|could|does|do|did|should|shall|would|will|qual|quais|o que|oque|como|por que|porque|quando|quem|quanto|sera|devo|deveria|vale)\b|\b(?:should|shall|devo|deveria|good idea|boa ideia|do you think|voce acha|vc acha|what if|e se|if i|if we|se eu|is it (?:wise|good|better|safe|too late))\b/;
const notARequest = (input: string, open: PerpsQuestion | null = null): PerpsTurn | null =>
  NEGATION.test(input) ? { kind: 'REFUSED', text: COPY.negatedAction, open } : ASKING.test(input) && !POLITE.test(input) ? NONE : null;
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
const relativeMarker = (input: string) => RELATIVE.test(input) || AMOUNT_RELATIVE.test(input) || NEGATIVE_TARGET.test(input) || (/\bem\s+[0-9]/.test(input) && !SET_VERB.test(input));
/** "troque o mercado para BTC", "troque para short": a change of this plan (a field or a direction named), not a swap of tokens. */
const planSwap = (input: string) => /\b(?:troqu\w*|troc(?:a|ar))\b/.test(input) && (PLAN_FIELD.test(input) || LONG.test(input) || SHORT.test(input));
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
  // Build 006 (review: chat): one change at a time: a relative and an absolute change together ("add 5 USDC … and set the leverage to 3x") are asked
  // again, never one of them applied as the other.
  const amounts = [...input.matchAll(new RegExp(String.raw`${NUMBER}(?!\s*(?:%|bps\b))`, 'g'))].map(m => m[1]!);
  if (amounts.length > 1) return { kind: 'REFUSED', text: COPY.oneChange, open: null };
  if (TARGET.test(input) && !AMOUNT_RELATIVE.test(input)) return editPlan(input, plan, null);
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
  const field: PerpsField = collateral ? 'collateral' : 'leverage', scale = collateral ? 6 : 2;
  if ((delta.split('.')[1] ?? '').length > scale) return { kind: 'REFUSED', text: collateral ? COPY.amount : COPY.leverageInvalid, open: null };
  const units = toUnits(plan[field], scale) + (plus ? 1n : -1n) * toUnits(delta, scale);
  if (field === 'collateral') {
    if (units <= 0n) return { kind: 'REFUSED', text: COPY.collateralZero, open: null };
    return { kind: 'OPEN', input: { ...plan, collateral: fromUnits(units, scale), ...reading.draft.slippage ? { slippage: reading.draft.slippage } : {} }, edited: ['collateral'] };
  }
  let value: string;
  try { value = canonicalPerpsLeverage(units <= 0n ? '0' : fromUnits(units, scale)); } catch { return { kind: 'REFUSED', text: COPY.leverageInvalid, open: null }; }
  return { kind: 'OPEN', input: { ...plan, leverage: value, ...reading.draft.slippage ? { slippage: reading.draft.slippage } : {} }, edited: ['leverage'] };
}
/** Build 005: where an amount goes ("to Aave", "na Kamino"): a relative edit of the plan names only the plan's own words there. */
const PLAN_WORD = /^(?:collateral|colateral|margin|margem|garantia|leverage|alavancagem|plan|plano|draft|rascunho|it|sol|btc|eth|long|short|perps?|position|posicao|minus|menos|negative|negativo|mais|more|less)$/;
const otherDestination = (input: string) => [...input.matchAll(/\b(?:to|into|onto|ao|aos|à|na|no|nas|nos|para|pra)\s+(?:the\s+|my\s+|a\s+|o\s+|meu\s+|minha\s+)?([a-z][a-z0-9-]*)/g)]
  .some(match => !PLAN_WORD.test(match[1]!));
const relativeRequest = (input: string) => relativeMarker(input) && !otherDestination(input) && !OTHER_POSITION.test(input) && !QUESTION.test(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) &&
  !anotherRequest(input) && !POSITION.test(input) && (COLLATERAL_WORD.test(input) || LEVERAGE_WORD.test(input) || /[0-9]\s*(?:usdc|x)\b/.test(input));
const unsupported = (input: string, closing: boolean): Text | null =>
  OTHER_PROTOCOL.test(input) || OTHER_NETWORK.test(input) ? COPY.protocol : UNSUPPORTED_ORDER.test(input) ? COPY.order
    : closing && NEGATIVE.test(input) ? COPY.negativeValue
    : closing && MALFORMED.test(input) ? (/[%]|bps/.test(MALFORMED.exec(input)![0]) ? COPY.slippage : COPY.amount)
    // A stated slippage ("slippage 1%", "50 bps slippage") is not a share of the position; only exactly those phrases are set aside (Build 005: never
    // "slippage and 25%", which left a partial close read as a full one).
    : closing && partialClose(input.replace(SLIPPAGE_FIRST(), ' ').replace(SLIPPAGE_AFTER(), ' ')) ? COPY.partial : null;
/**
 * Build 006 (review: protocol-integrations): a close that still names a share once its slippage is set aside — a percentage, half, an amount ("10 USDC
 * of my SOL long", "0.5 SOL of"), a fraction ("1/2", "a quarter", "um terço") — is a partial close (not available), never a full one.
 */
const FRACTION = /\b(?:quarter|third|fifth|tenth|terco|quarto|quinto|decimo)s?\b|[0-9]\s*\/\s*[0-9]/;
const partialClose = (rest: string) => PARTIAL.test(rest) || FRACTION.test(rest) || /[0-9]/.test(rest);

/**
 * One chat message, read against the open perps question (if any). `NONE`: the message is not a perps request (the conversation continues with its
 * other readers). Pure: the wallet's positions are read by the caller for `POSITIONS` and `CLOSE` and resolved with `resolvePerpsClose`.
 */
/**
 * `perpsContext` (Build 004): the conversation is about Jupiter Perps (its plan holds a Perps step, or a Perps run of this page): there "show my
 * positions" and "close my SOL positions" are about the wallet's Perps positions, read from the protocol as always (never assumed still open).
 */
export function decidePerpsTurn(message: string, open: PerpsQuestion | null, plan: JupiterPerpsOpenInput | null = null, perpsContext = false): PerpsTurn {
  if (typeof message !== 'string' || message.length > 1024) return NONE;
  const input = plain(message);
  if (!input) return NONE;
  if (open && CANCEL.test(input)) return { kind: 'CANCELLED', text: COPY.cancelled };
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
  const answersEdit = open?.kind === 'EDIT' && aboutPlan && !QUESTION.test(input) && !relativeMarker(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) &&
    !anotherRequest(input) && !(POSITION.test(input) && READ.test(input));
  const absoluteEdit = editRequest(input) && !QUESTION.test(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) && !anotherRequest(input);
  if (plan && (answersEdit || relativeRequest(input) || absoluteEdit)) {
    if (HYPOTHETICAL.test(input)) return NONE;
    // A max slippage ("slippage máximo de 1%") is a value, not a limit on the plan.
    if (HEDGED.test(input.replace(SLIPPAGE_FIRST(), ' ').replace(SLIPPAGE_AFTER(), ' '))) return { kind: 'REFUSED', text: COPY.hedged, open: null };
  }
  if (open?.kind === 'EDIT' && plan && aboutPlan && !QUESTION.test(input) && !relativeMarker(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) && !anotherRequest(input) && !(POSITION.test(input) && READ.test(input))) {
    return editPlan(bareAnswer ? `${input} ${open.value}` : input, plan, open.value !== null && !new RegExp(NUMBER).test(input) ? open.value : null);
  }
  // Build 005: a change of the prepared plan by an amount ("add 5 USDC to the collateral"), read against the plan, never as the amount itself.
  if (plan && relativeRequest(input)) return relativeEdit(input, plan);
  // Build 006: a change to the workflow's prepared, unexecuted open ("Alterar para 1 USDC"), never a new open, a close, another request or wallet talk.
  if (plan && editRequest(input) && !QUESTION.test(input) && !networkTalk(input) && !OPEN.test(input) && !CLOSE.test(input) && !anotherRequest(input)) return editPlan(input, plan, null);
  const side = LONG.test(input) || SHORT.test(input), perp = PERP.test(input);
  // Build 004: in a Perps conversation a position request needs no "perp" or direction; a position of another kind stays with its own reader.
  const contextual = perpsContext && POSITION.test(input) && !OTHER_POSITION.test(input);
  const leveraged = new RegExp(String.raw`[0-9]\s*x\b`).test(input) || LEVERAGE_WORD.test(input);
  // A fresh request is recognised by its own words, whatever question is open (it replaces that question).
  // "Show my open perpetual positions" (the owner's own positions: "what is a long position?" is a question for the other readers).
  if ((perp || side || contextual) && POSITION.test(input) && READ.test(input) && OWN.test(input) && !CLOSE.test(input)) return { kind: 'POSITIONS' };
  // Collateral changes on an open position are not part of this integration; they are said as such, never read as an open or a close.
  if (MARGIN.test(input) && (perp || side) && !leveraged) return { kind: 'REFUSED', text: COPY.margin, open: null };
  // Build 005: "add 5 USDC to my SOL long position" is a margin change of an open position (not available), never a new open or a plan edit.
  if (POSITION.test(input) && !OTHER_POSITION.test(input) && (PLUS.test(input) || MINUS.test(input)) && /[0-9]\s*usdc\b/.test(input) && !CLOSE.test(input) && !OPEN.test(input))
    return { kind: 'REFUSED', text: COPY.margin, open: null };
  if (/^(?:my |meus? |minhas? )?perps?(?: positions?)?[.?!]?$/.test(input)) return { kind: 'POSITIONS' };
  if (contextual && /^(?:my |meus? |minhas? )?(?:positions?|posic(?:ao|oes))[.?!]?$/.test(input)) return { kind: 'POSITIONS' };
  if (CLOSE.test(input) && (perp || side || contextual)) {
    const not = notARequest(input);
    if (not) return not;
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
  const fresh = (OPEN.test(input) && (side || perp || leveraged)) || (side && !OTHER_REQUEST.test(input) && (leveraged || /[0-9]\s*usdc\b/.test(input))) || /^(?:long|short)\s+\S/.test(input);
  if (fresh && !(open?.kind === 'OPEN' && /^(?:long|short|comprad[oa]|vendid[oa])[.!]?$/.test(input))) {
    const not = notARequest(input);
    if (not) return not;
    const refusal = unsupported(input, false);
    if (refusal) return { kind: 'REFUSED', text: refusal, open: null };
    const reading = read(input, null);
    if (reading.refusal) return { kind: 'REFUSED', text: reading.refusal, open: null };
    return advance(reading.draft, reading.conflict);
  }
  if (!open || open.kind === 'EDIT') return NONE;
  if (open.kind === 'CLOSE') {
    // Build 006 (final review, chat): "not the SOL one", "keep SOL" or "should I close the SOL one?" never selects that position.
    const not = notARequest(input, open);
    if (not) return not;
    // The answer names one of the offered positions: its button, its number, or the market and/or direction that leaves exactly one.
    const ordinal = /^(?:#|n[o.]? ?)?([1-9])[.)]?$/.exec(input);
    if (ordinal) { const chosen = open.candidates[Number(ordinal[1]) - 1]; return chosen ? selected(chosen, open.slippage) : again(open); }
    const exact = open.candidates.find(c => plain(candidateLabel(c)) === input);
    if (exact) return selected(exact, open.slippage);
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
  // A limit instead of a value ("max 3x", "more than 20 USDC") answers nothing: the same question is asked again.
  if (HEDGED.test(input.replace(SLIPPAGE_FIRST(), ' ').replace(SLIPPAGE_AFTER(), ' '))) return ask(open.field, open.draft);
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
export function resolvePerpsClose(request: PerpsCloseRequest, positions: readonly PerpsCandidate[]): PerpsTurn {
  if (!positions.length) return { kind: 'REFUSED', text: COPY.none, open: null };
  const matches = positions.filter(p => (request.market === null || p.market === request.market) && (request.side === null || p.side === request.side));
  if (!matches.length) {
    const wanted = [request.market, request.side ? sideLabel(request.side) : null].filter(Boolean).join(' ');
    const held = positions.map(p => `${p.market} ${sideLabel(p.side)}`).join(', ');
    return { kind: 'REFUSED', open: null, text: text(`You have no open ${wanted} position on Jupiter Perps. Open positions: ${held}.`,
      `Você não tem posição ${wanted} aberta na Jupiter Perps. Posições abertas: ${held}.`) };
  }
  if (matches.length === 1) return selected(matches[0]!, request.slippage);
  return again({ kind: 'CLOSE', candidates: matches.map(p => ({ position: p.position, market: p.market, side: p.side, sizeUsd: p.sizeUsd })), slippage: request.slippage });
}
/** The canonical English sentence of an open (what the chat echoes and the tests re-read). */
export const perpsOpenSentence = (i: JupiterPerpsOpenInput): string =>
  `open a ${i.market} ${i.side} with ${i.collateral} USDC collateral and ${i.leverage}x leverage`;

/** What the chat says around a perps turn (both languages). */
export const PERPS_CHAT_COPY = Object.freeze({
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

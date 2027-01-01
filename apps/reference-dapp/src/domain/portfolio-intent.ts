// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-DEFI-INTELLIGENCE-001 (A01, A05): the ONE reading of a question about the person's own funds, for the web chat and Telegram alike. It replaces the two
 * phrase lists those surfaces had, which disagreed on the same sentence ("Quanto que eu tenho no meu portfolio?" reached a model that was told to refuse).
 *
 * It is not a list of sentences. The words are normalised (accents, case, punctuation, everyday short forms, common typos) and read as three small vocabularies: whose
 * (a possessive, "I have", or FloFi's own bare word), what (money, holdings, positions, debt…) and which part (a network, an asset, a protocol, a wallet, a period).
 * The result is a CLOSED intent: what is asked and its filters. It never carries a figure, an address or the person's words, so it may be stored and compared.
 *
 * The vocabulary is closed too, and that is the rule that decides (`strange`): a message with one word this subject does not use is not this reader's. "Can you wrap my ETH?", "is my
 * money insured?" and "how much of it is vested?" name the person's funds and ask for something else, and nobody can list every such verb. So a new way to ask is added by adding its
 * words, never by listing what a message must not say. The patterns under "What it is not" only settle meanings that the same words can have.
 *
 * It answers null, and the message keeps its routing, for what is not a report of the person's funds: an order ("sell half my ETH"), a condition or an alert ("tell me when
 * my portfolio…"), where funds could earn (`asksYield`, another reader's), an address, somebody else's wallet, how a wallet or a portfolio works, and "I have a question".
 * What this misses is not lost: the model has a content-free tool that takes these same fields (`portfolioIntentOf`), and `portfolioGuard` reads its reply. Where no model answers,
 * or one refused, `ownFundsIntent` reads the same question more loosely, as nothing better will answer it.
 *
 * English and Portuguese in full, Spanish for its common forms. Pure: no network, clock, wallet or model.
 */
import { PORTFOLIO_MAX_DAYS } from './portfolio-intelligence.ts';
import { EVM_NETWORK_KEYS, type EvmNetworkKey } from '@defi-workflow-engine/action-registry';
import { AVALANCHE_REGISTERED, whereAvalanche } from '@defi-workflow-engine/workflow-contracts';

export const PORTFOLIO_ASKS = Object.freeze(['TOTAL', 'OVERVIEW', 'BALANCE', 'HOLDINGS', 'NETWORKS', 'ALLOCATION', 'WALLETS', 'POSITIONS', 'DEBT', 'AVAILABLE', 'UNPRICED', 'FEES', 'BEST_RATE',
  'MOVERS', 'PERFORMANCE', 'PNL'] as const);
/**
 * TOTAL how much there is; OVERVIEW all of it at once; BALANCE of one asset or class; HOLDINGS the list; NETWORKS and ALLOCATION how it is spread; WALLETS each one's part; POSITIONS and DEBT
 * in DeFi; AVAILABLE what can be used from the wallets; UNPRICED what has no value; FEES what a position would pay now; BEST_RATE the person's own positions by their rate now. The last
 * three are answered by the existing analysis of price moves and PnL, everything else by the portfolio snapshot.
 */
export type PortfolioAskKind = (typeof PORTFOLIO_ASKS)[number];
/** Keys of `domain/network-registry.ts`, as the snapshot writes them. */
export const PORTFOLIO_NETWORKS: readonly (EvmNetworkKey | 'solana' | 'bitcoin')[] = Object.freeze([...EVM_NETWORK_KEYS, 'solana', 'bitcoin'] as const);
export type PortfolioNetwork = (typeof PORTFOLIO_NETWORKS)[number];
export const PORTFOLIO_EVM_NETWORKS: readonly PortfolioNetwork[] = EVM_NETWORK_KEYS;
/** The protocols a snapshot reads, by the names it writes. */
export const PORTFOLIO_PROTOCOLS = Object.freeze(['Aave V3', 'Uniswap V3', 'Orca Whirlpools', 'Meteora DLMM', 'Raydium CLMM', 'Kamino Lend', 'Jupiter Lend'] as const);
export type PortfolioProtocol = (typeof PORTFOLIO_PROTOCOLS)[number];
/** The one asset filter that is a class and not a symbol. 'BTC' also covers the wrapped forms FloFi's list knows (each row says which it is). */
export const STABLECOINS = 'STABLECOINS';
/** A network or protocol FloFi does not read, by FloFi's own name for it (never the person's words). */
export type PortfolioUnread = { readonly kind: 'NETWORK' | 'PROTOCOL'; readonly name: string };
/** What is asked of which part. `assets`: symbols in capitals, or `STABLECOINS`. `wallet`: the ones connected here, the account's others, or one by its place in the report. */
export type PortfolioScopeAsk = {
  readonly ask: PortfolioAskKind; readonly networks?: readonly PortfolioNetwork[]; readonly assets?: readonly string[]; readonly protocols?: readonly PortfolioProtocol[];
  readonly wallet?: 'CONNECTED' | 'OTHERS' | number; readonly days?: number | 'TOO_LONG'; readonly unread?: PortfolioUnread;
  /**
   * What the question also asked for and no report does, said above the answer: a part left out ("except stablecoins"), another unit ("in ETH", "em reais") or another date ("last
   * week"). The answer is then the whole, never the opposite part or a figure of something else. Read from the person's words, or said by the model that read them, each time; never stored.
   */
  readonly unserved?: 'EXCLUDED' | 'CONVERTED' | 'PAST';
  /** BUILD-FLOFI-UFA-002: AVAILABLE of one asset only: the amount the person asks whether they can use, a plain decimal in that asset's units. Theirs, of this question alone: never stored. */ readonly amount?: string };
/** Every kind of it, as a model says it (`unserved` of `show_portfolio_report`). */
export const PORTFOLIO_UNSERVED = Object.freeze(['EXCLUDED', 'CONVERTED', 'PAST'] as const satisfies readonly NonNullable<PortfolioScopeAsk['unserved']>[]);
export type PortfolioIntent = PortfolioScopeAsk & { /** Read from the question before it: some of its scope came from there. */ readonly followUp: boolean };
/**
 * What a next question may refer to: `root`, the last question that stood on its own, and `last`, the one answered last. "And in stablecoins?" is asked of the root;
 * "how much of THAT is on Solana?" of the last. Scope only: a follow-up is always a new read of the portfolio, never a figure kept from the last one.
 */
export type PortfolioThread = { readonly root: PortfolioScopeAsk; readonly last: PortfolioScopeAsk };

// ── Normalisation ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const SHORT_FORMS: readonly (readonly [RegExp, string])[] = [
  [/\bp ?& ?l\b/g, 'pnl'], [/\b(what|how|where|that|it|here|there)'?s\b/g, '$1 is'], [/\bi'?ve\b/g, 'i have'], [/\bi'?m\b/g, 'i am'], [/\bi'd\b/g, 'i would'], [/\bwann?a\b/g, 'want to'], [/\bw(?:h)?ats\b/g, 'what is'], [/\b(do|does|did|is|are|can|could|have|has|was)n'?t\b/g, '$1 not'], [/\b(?:cannot|can'?t)\b/g, 'can not'], [/\bwon'?t\b/g, 'will not'],
  [/\bgimme\b/g, 'give me'], [/\bnet[- ]?worth\b/g, 'net worth'], [/\bq\b/g, 'que'], [/\b(?:qto|qnto|qnt|qt|quantu|kuanto|quando de|qnts?)\b/g, 'quanto'], [/\b(?:qtos|qntos)\b/g, 'quantos'], [/\b(?:vc|ce)\b/g, 'voce'], [/\bpra\b/g, 'para'], [/\bpro\b(?= (?:meu|minha))/g, 'para'],
  [/\bta\b/g, 'esta'], [/\btao\b(?= rend)/g, 'estao'], [/\bto\b(?= (?:no|em) (?:lucro|prejuizo))/g, 'estou'], [/\bhj\b/g, 'hoje'], [/\bmeo\b/g, 'meu'], [/\bmunha\b/g, 'minha'], [/\bt(?:neho|enhu|nho|ehno)\b/g, 'tenho'],
  [/\bhw\b/g, 'how'], [/\b(?:mch|muhc|mutch|mcuh)\b/g, 'much'], [/\b(?:hav|hve|ahve|haev)\b/g, 'have'],
  [/\bstable ?coins?\b|\bstables\b/g, 'stablecoins'], [/\bjup(?:iter)? ?lend\b|\bjlend\b/g, 'jupiter lend'], [/\bposicione?s\b/g, 'posicoes'],
];
/** Words a person mistypes most, with how far the typed one may be. A real word that close is not one of them (`NOT_TYPOS`). */
const NOUNS: readonly (readonly [string, number])[] = [['portfolio', 2], ['saldo', 1], ['carteira', 1], ['carteiras', 1], ['patrimonio', 1], ['holdings', 1], ['balance', 1], ['wallet', 1]];
const NOT_TYPOS: ReadonlySet<string> = new Set(['balances', 'balanced', 'balancer', 'balanca', 'balancing', 'carteiro', 'holding', 'wallets', 'wallet', 'mallet', 'carteirinha', 'cartera', 'carteras',
  'saldos', 'saldar', 'saldou', 'salto', 'salvo', 'salgo', 'soldo', 'sando', 'soldo']);
/** Edits between two words (insert, delete, replace, swap of neighbours), or `max + 1` as soon as it must exceed `max`. */
function edits(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [], row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j]!, before[j - 2]! + 1);
    }
    if (Math.min(...next) > max) return max + 1;
    before = row; row = next;
  }
  return row[b.length]!;
}
const corrected = (word: string): string => word.length < 5 || NOT_TYPOS.has(word) || NOUNS.some(([noun]) => noun === word) ? word
  : NOUNS.find(([noun, max]) => word[0] === noun[0] && edits(word, noun, max) <= max)?.[0] ?? word;
/** The words as every pattern below reads them: no accents or capitals, one space between words, everyday short forms written out, the most common typos corrected. */
export function normalizedQuestion(raw: string): string {
  // "/balance@FloFiBot": a command as Telegram sends it in some clients.
  let text = raw.replace(/^\s*\/(\w+)@\w+/, '$1 ').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[‘’ʼ´`]/g, "'");
  for (const [form, full] of SHORT_FORMS) text = text.replace(form, full);
  return text.replace(/%/g, ' % ').replace(/[^a-z0-9$%'.]+/g, ' ').replace(/\.(?!\d)|(?<!\d)\.|'(?!s\b)/g, ' ').replace(/\s+/g, ' ').trim().split(' ').map(corrected).join(' ');
}
const w = (source: string) => new RegExp(`(?<![a-z0-9])(?:${source})(?![a-z0-9])`);

// ── Whose ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const POSSESSIVE = w('my|mine|our|meu|meus|minha|minhas|nosso|nossos|nossa|nossas|mis?(?= (?:saldos?|portafolio|portfolio|carteras?|billeteras?|monedas?|tokens?|posicion|posicoes|deudas?|balances?|dinero|fondos|activos|cripto|inversion|ganancia|usd[ct]|eth|btc|sol|bitcoin))');
const ADVERB = '(?:currently |still |already |actually |really |eu |ainda |ja |hoje |atualmente )?';
const HAVE = w(`(?:i|we) ${ADVERB}(?:have|own|hold|got|possess)|do (?:i|we) ${ADVERB}(?:have|own|hold)|have (?:i|we) got|(?:am i|i am) holding|(?:i|we) had|had (?:i|we)|tenho|temos|a gente tem|possuo|tinha|tinhamos|tengo|tenemos|poseo|tenia`);
/** "I have to sign", "tenho uma dúvida": the verb of having, of nothing FloFi can count. */
const HAVE_OTHER = w('(?:have|had) to|(?:tenho|temos|tengo|tenemos) que|(?:have|got|tenho|temos|tengo) (?:an? |uma? |one |another |outra |muita |some |mais uma |una )?(?:quick |small |pequena )?(?:questions?|doubts?|problems?|issues?|idea|suggestion|request|duvidas?|perguntas?|problemas?|medo|receio|ideia|sugestao|certeza|vontade|interesse|pressa|pedido|preguntas?|dudas?)');
/** What else a person can have a number of in FloFi, and is no money. */
const OTHER_THINGS = w('automations?|automacao|automacoes|rules?|regras?|workflows?|fluxos?|steps?|etapas?|passos?|recipients?|destinatarios?|contacts?|contatos?|notifications?|notificac\\w+|transactions?|transac\\w+|transfers|transferenc\\w+|conversions?|conversao|conversoes|pontes?|operations?|operac\\w+|orders?|ordens|ordem|pedidos?|charts?|graficos?|plans?|planos?|quotes?|history|historico|messages?|mensage(?:m|ns)|swaps|time|tempo|days left|slippage|gas|leverage|account settings|sessions?|sessoes|passkeys?|devices?|dispositivos?');
/** Someone else's: never answered with this person's portfolio. */
const SOMEONE_ELSE = /(?<![a-z0-9])(?:his|her|their|dele|dela|someone|somebody|alguem|friend|amigo|amiga|whales?|baleias?|vitalik|satoshi)(?![a-z0-9])|(?<![a-z0-9])[a-z][a-z0-9-]+'s (?:wallet|portfolio|balance|holdings)/;
const NAME_SERVICE = /[a-z0-9-]{2,}\.(?:eth|sol|btc)(?![a-z0-9])/i;
const ADDRESS = /0x[0-9a-fA-F]{40}|(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9])|(?<![A-Za-z0-9])bc1[02-9ac-hj-np-z]{11,71}/;

// ── What ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const WALLET = 'wallets?|carteiras?|carteras?|billeteras?', PORTFOLIO = `portfolios?|portafolio|patrimonio|net worth|holdings?|investimentos?|investments?|inversion(?:es)?|bags?|${WALLET}`;
const PORTFOLIO_NOUN = w(PORTFOLIO);
const BALANCE_NOUN = w('balances?|saldos?|fundos|funds|fondos|money|dinheiro|dinero|grana|cash|capital');
const ASSETS = 'tokens?|coins?|cryptos?|cryptocurrenc(?:y|ies)|assets?|moedas?|criptomoedas?|ativos?|criptos?|monedas?|criptomonedas?|activos?', ASSET_NOUN = w(ASSETS);
const POSITION_NOUN = w('positions?|posicao|posicoes|posicion|pools?|lps?|liquidity|liquidez|defi|deposits?|depositos?|deposited|depositad[oa]s?|supplied|lending|staked');
const DEBT_WORD = w('liquidation price|preco de liquidacao|precio de liquidacion|debts?|dividas?|deudas?|loans?|emprestimos?|prestamos?|borrowed|owe|owing|devendo|endividad[oa]|health(?: factor)?|(?:fator de )?saude|factor de salud|ltv|loan to value|liquidat\\w+|liquidac\\w+|liquidad[oa]|collaterals?|colateral|colaterais|garantias?');
const OWE = w('quanto (?:eu )?(?:ainda )?devo|cuanto debo|o que (?:eu )?devo|(?:peguei|tomei) emprestad[oa]|(?:did i|have i) borrow(?:ed)?');
const UNPRICED = w('unpriced|(?:without|with no|have no|has no|no|missing) (?:a )?(?:price|value|quote)s?|not priced|do not have (?:a )?price|can not be priced|(?:sem|nao tem|nao tenha|nao tem nenhum|nao possuem?|nao tenham|sin|no tienen?) (?:preco|precos|cotacao|valor|precio)');
const FEE_WORD = w('fees?|taxas?|rewards?|recompensas?|comision(?:es)?|royalties'), FEE_EARNED = w('collect\\w*|colet\\w*|earned|earn|generated|uncollected|unclaimed|claim\\w*|pending|pendentes?|accru\\w+|acumulad[oa]s?|ganh\\w+|resgat\\w+|receber|liquidity|liquidez|pools?|positions?|posicao|posicoes|rewards?|recompensas?');
const AVAILABLE = w('available|idle|unused|uninvested|liquid|disponivel|disponiveis|disponibles?|parad[oa]s?|ocios[oa]s?|livres?|sitting(?: around| idle)?|(?:is|are) not (?:earning|invested|deployed|working)(?: anything)?|not (?:earning|invested|deployed)|nao (?:esta|estao) (?:rendendo|aplicad[oa]s?|investid[oa]s?)|sem render');
const PNL = w('pnl|profits?|profitable|losses|lost|lucros?|lucrei|lucrando|prejuizos?|ganhos|ganhei|perdi|perdas|(?:un)?realized|(?:nao )?realizad[oa]s?|ganancias?|perdidas|estou (?:ganhando|perdendo)(?: ou (?:perdendo|ganhando))?|did i (?:make|earn|gain|lose)|have i (?:made|earned|gained)|i (?:made|earned|gained)');
const MOVERS = w('increas(?:e|ed|ing)|went up|go(?:ne|ing)? up|rose|risen|gain(?:ed|ers?)|pump(?:ed)?|decreas(?:e|ed|ing)|went down|go(?:ne|ing)? down|fell|fallen|dropp?ed|losers?|movers?|moved|subiu|subiram|subindo|valoriza(?:ram|ou|ndo)|caiu|cairam|caindo|desvaloriza(?:ram|ou|ndo)|subieron|cayeron');
const PERFORMANCE = w('perform(?:ance|ed|ing)?|returns?|desempenho|rendimento|rentabilidade|rendimiento|rentabilidad|rendeu|renderam|how (?:did|has|have)|como (?:foi|foram|se saiu|se sairam|esta indo)|evolucao|evolution');
const ALLOCATION = w('allocat\\w*|represent\\w*|most of|majority|largest|biggest|concentrat\\w*|breakdown|distribut\\w*|composition|weights?|exposure|exposed|diversif\\w*|percent\\w*|share of|aloca\\w*|maior(?:es)? (?:parte|fatia|posicao|ativos?)|maiores|concentra\\w*|distribui\\w*|composicao|divisao|dividid[oa]|peso|exposicao|percentual|porcentagem|por cento|porcentaje|cuota');
const NETWORKS_ASK = w('(?:which|what|quais|qual|que|em que|em quais|en que) (?:networks?|chains?|blockchains?|redes?)|(?:by|per|each|every|por|cada|em cada|on each) (?:networks?|chains?|blockchains?|redes?)|onde (?:esta|estao|fica|ficam|eu tenho|tenho)|where (?:is|are) (?:all )?my|where do i (?:have|hold)|donde (?:esta|estan|tengo)');
const WALLETS_ASK = w(`(?:by|per|each|every|por|cada|em cada|in each|for each) (?:wallet|carteira|cartera|account|conta)|(?:which|what|how many|quais|quantas|cuantas|cuales) (?:of my |das minhas |sao minhas |sao as minhas |are my )?(?:wallets|carteiras|carteras)|(?:list|show|see|view|mostra|mostre|mostrar|lista|liste|listar|ver|quais sao) (?:me )?(?:all )?(?:my|as minhas|minhas|todas as minhas|mis) (?:linked |connected )?(?:wallets|carteiras|carteras)`);
const OVERVIEW = w('analy[sz]e|analysis|overview|summary|summari[sz]e|review|analise|analisa|analisar|analiza|resumo|resuma|resumir|resumen|visao geral|panorama|everything|tudo|how (?:is|are)|como (?:esta|estao|anda|andam|vai|vao)|come va|status|situacao');
const HOLDINGS = w('(?:what|which)(?: \\w+){0,3} (?:do i|i|am i|i am) (?:currently )?(?:have|hold|own|holding)|what is in|what are my|what do i|holdings?|list|lista|liste|listar|what else do i have|o que (?:mais )?(?:eu )?(?:tenho|possuo|tem)|que (?:tokens?|moedas?|ativos?|criptos?|monedas?)|quais (?:sao )?(?:os |as )?(?:meus |minhas )?(?:tokens?|moedas?|ativos?|criptos?|criptomoedas?)|que tengo|que hay');
const QUANTITY = w('how much|how many|quanto|quanta|quantos|quantas|cuanto|cuanta|cuantos|cuantas'), VALUE = w('worth|valu(?:e|ed|ation)|total|totais|valor|valores|vale|valem|valendo|somando|soma|sum|how rich');
/** "How rich am I?", "am I rich?": the total, in other words. */
const HOW_RICH = w('how rich (?:am i|i am)|(?:am i|i am) rich|(?:quao ric[oa] )?(?:eu )?(?:sou|estou) ric[oa]');
/** "Which networks am I on?" */
const WHERE_I_AM = w('(?:networks?|chains?|redes?) (?:am i|i am|(?:eu )?estou|estoy)');
/** To see or to be told: the only things a person can ask FloFi to do with their money and still be asking what they have. */
const SHOW_WORDS = 'show|see|view|check|list|open|display|tell|give|pull up|look(?: at)?|access|count|calculate|break ?down|add up|analy[sz]e|review|summari[sz]e|explain|describe|mostra|mostre|mostrar|ver|veja|vejo|ve|visualizar?|lista|liste|listar|abrir|abre|abra|cade'
  + '|diga|diz|dizer|fala|fale|falar|informe|informa|informar|exiba|exibe|exibir|consulta|consultar|consulte|confere|confira|conferir|checar|checa|cheque|olha|olhe|olhar|acesso|acessar|enxergar?|traz|traga|puxa|puxe|calcula|calcule|calcular|somar|resume|resuma|resumir'
  + '|analisa|analise|analisar|analiza|explica|explique|descreve|descreva|muestra|muestrame|mostrame|dime|dame|decirme|decir|revisa|revisar|mira|mirar|me passa|me passe';
const SHOW = w(SHOW_WORDS), ASK_VERB = w(`${SHOW_WORDS}|what|which|qual|quais|que|cual|cuales|is|are|esta|estao`);

// ── What it is not ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A condition, an alert or a schedule: another reader's, whatever it is about. */
const CONDITION = w('notif\\w*|alert\\w*|avis[aeo]\\w*|avise|monitor\\w*|watch|remind\\w*|lembr\\w*|when|whenever|once|as soon as|if|unless|until|quando|cuando|assim que|sempre que|caso|enquanto|se (?:o|a|os|as|meu|minha|meus|minhas|eu|for|tiver|cair|subir|passar|chegar|ficar|houver)|si (?:el|la|mi|mis)|every (?:day|week|month|hour)|daily|weekly|monthly|tod[oa]s? (?:dias?|semanas?|mes(?:es)?|segunda|terca|quarta|quinta|sexta|sabado|domingo)s?|diariamente|semanalmente|mensalmente|automa(?:te|tically|tizar|ticamente)|create an? (?:automation|rule)|cri(?:a|ar|e) (?:uma )?(?:automacao|regra)');
const ORDER = '(?:swap|buy|sell|trade|bridge|send|transfer|supply|borrow|lend|stake|unstake|deposit|withdraw|repay|rebalance|convert|pay|exchange|invest|spend|remove|collect|claim|cash out|'
  + 'compr(?:a|ar|e|em)|vend(?:a|er|e|am)|troc(?:a|ar|o)|troque|envi(?:a|ar|e)|mand(?:a|ar|e)|transfer(?:ir|e)|transfira|deposit(?:a|ar|e)|sac(?:a|ar)|saque|retir(?:a|ar|e)|aplic(?:a|ar)|aplique|invist(?:a|o)|investir|rebalance(?:ar|ie)|pag(?:a|ar|ue)|convert(?:a|er|e)|colet(?:a|ar|e)|resgat(?:a|ar|e)|remov(?:a|er|e)|coloc(?:a|ar)|coloque|bot(?:a|ar|e)|emprest(?:a|ar|e)|peg(?:a|ar|ue)|gast(?:a|ar|e)|us(?:a|ar|e)|use|move (?:my|all|half|the|it)|put|close (?:my|the|it|this|all)|fech(?:a|ar|e)|encerr(?:a|ar|e)|sair d\\w+|exit|tir(?:a|ar|e)|mud(?:a|ar|e)|aument(?:a|ar|e)|diminu(?:a|i|ir)|reduz(?:a|ir)?|adicion(?:a|ar|e)|faz|fazer|faca|dobr(?:a|ar|e)|add(?! up)|take|turn|loop|unwind|reduce|shift|change|double|manage|gerenciar|gerir|administrar|cambi(?:a|ar|e))';
const ORDERS = w(ORDER);
/** "How much do I have TO invest", "quanto posso enviar": what is available, not an order. Borrowing power is not a balance. */
const FOR_ORDER = w(`(?:to|for|para|i can|can i|could i|i could|posso|eu posso|poderia|consigo|puedo|que posso) ${ORDER}`), BORROW_POWER = w('(?:can i|i can|could i|to|posso|para|consigo|puedo) (?:borrow|tomar|pegar|emprestar)');
/** "How much USDC can I swap?": what is in the wallet, however it was asked. A purchase, or an amount already written, asks something else. */
const SPENDABLE = w('(?:can i|i can|posso|consigo|puedo) (?:swap|sell|send|transfer|spend|withdraw|trade|use|trocar|vender|enviar|mandar|transferir|gastar|sacar|usar)'), COLLECTABLE = w('(?:can i|i can|posso|consigo|puedo|para|to) (?:collect|claim|coletar|resgatar|receber)');
/** What the person put in a position, said as something done: "how much did I deposit on Kamino?". */
const DEPOSITED = /(?<![a-z])(?:did i (?:supply|deposit|borrow|lend|stake)|(?:have i|i have|i) (?:supplied|deposited|borrowed|lent|staked))(?![a-z])|(?<![a-z])(?:eu )?(?:depositei|emprestei|apliquei)(?![a-z])/g, DEPOSITED_ONCE = new RegExp(DEPOSITED.source);
/** Half, all, a percentage OF what I have: an amount for something else, or the answer to FloFi's open question about one. */
const RELATIVE = /^(?:use |usar |usa |with |com )?(?:half|metade|mitad|all|tudo|todo|toda|todos|todas|max|maximo|everything|the rest|o resto|um quarto|um terco|a quarter|a third)(?![a-z])|\d ?% (?:of|do|da|de|dos|das|del) (?:my|meu|minha|meus|minhas|mi)(?![a-z])/;
const TEACHING = w('what (?:is|are) (?:an? [a-z]+|the difference|defi|portfolio management)|what does (?:an? )?\\w+ mean|o que (?:e|sao|significa)|que (?:es|son|significa)|difference between|diferenca entre|define|definition|meaning of|teach me|learn about|me ensina|how does an? [a-z]+|how do (?:wallets|portfolios) work|como funciona(?:m)?|como se calcula|how to (?:build|diversify|create|make|start|secure|protect|connect|import|export|set up)|how (?:do|can|should) i (?:build|diversify|create|make|start|secure|protect|connect|import|export|set up|add|link|improve)|como (?:eu )?(?:monto|montar|crio|criar|protejo|proteger|conecto|conectar|importo|importar|exporto|adiciono|adicionar|melhoro|melhorar|diversific\\w+)');
const INDEFINITE = w('an? (?:crypto |defi |good |new |cold |hot )?(?:wallet|portfolio|balance)|uma? (?:boa |nova )?(?:carteira|portfolio|wallet|saldo|cartera|portafolio)');
const ADVICE = w('should i|shall i|what can i do|what do i do|what to do|do with|fazer com|faria com|faco com|hacer con|recommend\\w*|suggest\\w*|advice|improve|optimi[sz]e|o que (?:eu )?(?:devo|deveria|posso) fazer|recomend\\w*|suger\\w*|conselho|melhorar|otimiz\\w*|que hago');
/** "I want to stake…": a wish to act, unless it is a wish to see or to know. */
const WISH = w('(?:want|like|need|quero|queria|gostaria de|preciso|quiero|quisiera) (?:to )?(?!(?:to|see|know|check|view|have|a|an|the|my|ver|saber|consultar|conferir|olhar|mirar|conocer|que|o|os|as|um|uma|meu|minha|meus|minhas|mi|mis|el|la)(?![a-z]))[a-z]+');
/** Where a market's rate is asked for, beside what the person holds: a comparison of markets. */
const RATE_SHOPPING = w('(?:which|what|qual|que|cual) (?:lending )?(?:protocols?|markets?|platforms?|protocolos?|mercados?|plataformas?)');
/** The wallet itself (connecting it, its address, its keys), unless its money is asked about in the same breath. */
const WALLET_ITSELF = w('(?:dis)?connect\\w*|(?:des)?conect\\w*|link(?:ed)?|vincul\\w*|switch|address(?:es)?|enderecos?|direccion|log(?:ged)? ?(?:in|out)|login|sign in|entrar');
const WALLET_SAFETY = w('secur\\w*|safe\\w*|protect\\w*|segur\\w*|proteg\\w*|seed|private keys?|chaves?|passwords?|senhas?|passkeys?|hack\\w*|scam\\w*|golpe|backup|recover\\w*|recuper\\w*|export\\w*|import\\w*|doing with|fazendo com|faz com|privacy|privacidade');
/** Whether a position is in danger: its health factor answers. */
const SAFE = w('safe|secure|healthy|segur[ao]s?|saudave(?:l|is)|at risk|em risco|risk\\w*|risco|riesgo');
/** FloFi, or "you", as the one who has the money: a question about custody ("does FloFi hold my funds?"), and "do I own my tokens?", which is the same one. */
const CUSTODY = w("(?:flofi|you|voces?|ustedes|usted|(?:the|this|o|a|la|el) (?:app|platform|plataforma)) (?:hold\\w*|have|has|own\\w*|got|tem|tiene\\w*|fica\\w*|possu\\w*)(?! (?:\\w+ )?(?:access|acesso|acceso|como))|(?:i|we) (?:still |really )?own my");
/** "Can I have two wallets?": what is allowed. "Can I have my balance?" asks for it. */
const MAY_HAVE = w('(?:can|could|may|should|must) i (?:have|hold|own) (?!my|the|a look)[a-z0-9]+|(?:posso|pode-se|puedo) (?:ter|tener)');
const AT_FLOFI = w('(?:in|with|at|on|inside|na|no|com|en|con) (?:the |a |o )?flofi');
/** How FloFi itself does it: its working, not the person's money. */
const HOW_FLOFI = w('how (?:do|does|did|is|are) (?:you|flofi)|como (?:e que )?(?:voces?|a flofi|o flofi|flofi)');
/** The wallet FloFi makes for a person, by its product name, and a wallet that is not there. */
const FLOFI_WALLET = /^(?:(?:the|my|a|minha|o|uma?) )?(?:flofi (?:wallet|carteira)|(?:wallet|carteira) (?:da )?flofi)$|^(?:no|a|an|uma?|some|any) (?:\w+ )?(?:wallet|carteira|balance|portfolio|position)$/;
const LOST = w('(?:lost|perdi|stole|stolen|roubaram|roubada) (?:\\w+ ){0,3}(?:wallets?|carteiras?|phone|celular|access|acesso|account|conta)');
const TROUBLE = w('(?:does|do|is|are|did) not (?:show\\w*|appear\\w*|load\\w*|updat\\w*)|not (?:showing|loading|updating|appearing)|nao (?:aparece\\w*|carrega\\w*|atualiza\\w*|mostra\\w*)|sumiu|sumiram|desapareceu|disappeared|gone|is wrong|esta errad[oa]|errad[oa]|incorrect|incorret[oa]|bugad[oa]|bug|error|erro');
/** What something costs, and what a token's own market is like: neither is something held. */
const PRICE_OF_DOING = w('costs?|costing|custa\\w*|custo|cuesta\\w*|(?:liquidity|liquidez) (?:of|for|do|da|de) (?:my|meu|minha|mi) (?:tokens?|coins?|moedas?|ativos?)');
const WHY = w('why|por que|porque|pq|por qual motivo');
const PRIVATE = w('private(?:ly)?|privad[oa]s?|cloak|shielded'), PERPS = w('perps?|perpetua\\w*|perpetu[oa]s?|futures|futuros|long|short|leverag\\w*|alavancad\\w*');
/** A market's own words: tokens to find, not tokens held. */
const MARKET = w('trending|em alta|holders?|market ?cap|fdv|volume|supply of|launch\\w*|lancad\\w*|memecoins?');

// ── Yield ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const YIELD_WORD = w('yields?|apys?|aprs?|interest|earn(?:s|ing)?|render|rende|rendem|rendendo|rendimentos?|rentabilidade|juros|rendir|rinde|rendimientos?|interes(?:es)?|staking|farm(?:s|ing)?|passive income|renda passiva|work for me|to work');
const OPPORTUNITY = w('where|onde|donde|best|better|highest|top|melhor(?:es)?|maior(?:es)?|mais|mejor(?:es)?|compar\\w*|which|qual|quais|what|que|how much|quanto|can|could|posso|poderia|pode|puedo|options?|opcoes|find|encontr\\w*|busc\\w*|procur\\w*|list|show|mostr\\w*|put|coloc\\w*');
const PLACE = w('(?:where|onde|donde) (?:\\w+ ){0,3}(?:invest|investir|aplicar|aplico|invierto|invertir|put|place|park|deposit|depositar|depositaria|coloco|colocar|deixar|stake|lend|supply)|(?:best|better|good|top|melhor(?:es)?|mejor(?:es)?|boas?) (?:\\w+ ){0,3}(?:pools?|vaults?|markets?|protocols?|mercados?|protocolos?|cofres?)');
const YIELD_OF = w('(?:yields?|apys?|aprs?|interest|rendimentos?|juros|rendimientos?|intereses) (?:rates? )?(?:for|on|in|at|de|do|da|em|no|na|para|sobre|en) (?!defi|crypto|cripto|general|geral|theory)[a-z0-9]+');
/** What a yield IS: a definition, not somewhere to earn one. */
const EXPLAINED = w('what (?:is|are|does) (?:an? |the )?(?:yields?|apys?|aprs?|interest|staking|(?:yield )?farming)|o que (?:e|sao|significa)|que (?:es|son|significa)|difference between|diferenca entre|(?:how|why) (?:does|do|is|are)|como (?:funciona|se calcula|e calculad)\\w*|explain|explica|explique|por que|what happens');
const EARNING_NOW = w('(?:is|are|am i|i am) (?:\\w+ ){0,2}(?:earning|yielding|paying|making)|(?:esta|estao|estou) (?:me )?(?:rendendo|pagando|ganhando|rentabilizando)|(?:esta|estan) rindiendo');
const RANKED = w('most|highest|best|more|top|mais|maior|melhor|mas|mejor'), MODAL = w('can|could|should|posso|poderia|pode|podem|devo|puedo|would');
const PAST_RETURN = w('rendeu|renderam|(?:foi|teve|tive|was|were|did|has|have) (?:\\w+ ){0,4}(?:rendimento|rentabilidade|returns?|yield)|(?:rendimento|rentabilidade|returns?|rendimiento) (?:\\w+ ){0,5}(?:nos?|nas?|over|in the|since|desde|ultim\\w+|hoje|today|week|semana|month|mes|dias|days)');
const PLACED = w('positions?|posicao|posicoes|posicion|deposits?|depositos?|supply|supplied|loans?|emprestimos?'), RATED = w('apys?|aprs?|rates?|taxas? de|rende|rendem|rendendo|rendimento|pays?|paying|paga|pagam|pagando|yields?|yielding|earns?|earning|interest|juros|intereses');
const RATE_FOR = w('(?:best|better|highest|top|melhor(?:es)?|maior(?:es)?|mejor(?:es)?) (?:\\w+ ){0,2}(?:for|para|to)');
/** What the person's own position earns or their own debt costs now: what they hold, with the rate each protocol states, never a market to choose. */
const EARNS_ME = w('(?:what|how much)(?: \\w+){0,2} am i (?:currently |now )?(?:earning|making)|quanto (?:eu )?estou (?:ganhando|recebendo) (?:na|no|em) [a-z]+');
const ownPositionRate = (text: string): boolean => !MODAL.test(text) && EARNS_ME.test(text) || !MODAL.test(text) && !RATE_FOR.test(text) && !PLACE.test(text) && !w('where|onde|donde').test(text) && POSSESSIVE.test(text) && PLACED.test(text) && RATED.test(text);
const interestPaid = (text: string): boolean => !MODAL.test(text) && w('interest|juros|intereses').test(text) && w('am i paying|do i pay|i am paying|(?:estou|estoy) pagando|(?:eu )?pago|(?:on|de|do|dos) (?:my|meu|meus|minha|mi) (?:debts?|loans?|dividas?|emprestimos?|deudas?)').test(text);
/** Which of the person's own positions earns the most now: a question about what they hold, never about a market. */
const ownRate = (text: string): boolean => !MODAL.test(text) && !RATE_FOR.test(text) && (EARNING_NOW.test(text) || w('positions?|posicao|posicoes|deposits?|depositos?').test(text) && w('apys?|aprs?|rates?|taxas?|rende|rendem|pays?|paga|pagam|yields?|earns?|rendimento').test(text))
  && RANKED.test(text) && (w('positions?|posicao|posicoes|deposits?|depositos?').test(text) || POSSESSIVE.test(text) && !w('where can|onde posso').test(text));
/** What money WOULD earn, how to make it earn, and somewhere better for it: three ways to ask for a market without a word such as "yield". */
const WOULD_EARN = w('(?:would|could|might|will|can) (?:my|it|this|that|these|they|the|idle|usdc|usdt|eth|sol|btc) (?:\\w+ ){0,4}?(?:make|earn|yield|pay|generate|return)|(?:would|could|might|will|can) i (?:\\w+ )?(?:earn|make (?:with|on|from|off|if))|rende(?:ria|riam|ra|rao)|ganharia|(?:me pagaria|pagariam? (?:mais|pel[oa]s?))|renderian?|rendirian?');
const MAKE_IT_EARN = w('(?:faco|fazer|faz|fazendo|faria|coloco|colocar|botar|poner|pongo|hacer|hago|para|por) (?:\\w+ ){0,5}?(?:render|rendir|rentabilizar|trabalhar|trabajar)|(?:make|making|get|put|have|let) (?:\\w+ ){0,3}?(?:money|cash|funds|tokens?|coins?|crypto|assets?|balance|portfolio|usdc|usdt|eth|sol|btc) (?:\\w+ ){0,2}?(?:grow|work|earn(?:ing)?)'
  + '|(?:ganhar|ganar|lucrar|earn|make money|(?:to|can i|could i) profit|gerar renda|generar ingresos) (?:(?:algo|mais|mas|dinheiro|dinero|more|something|money) )?(?:com|con|from|with|off|on) (?:\\w+ ){0,3}?(?:my|meus?|minhas?|mis?|tokens?|crypto|cripto)');
const SOMEWHERE_BETTER = w('(?:best|better|good|melhor(?:es)?|mejor(?:es)?|bom|boa) (?:\\w+ ){0,2}(?:place|spot|home|lugar|local|sitio|opcao|opcoes|option|options|opcion|opciones)|(?:something|anything|somewhere|anywhere|algo|alguma coisa|algum lugar|nada) (?:better|melhor|mejor)');
const PAYS_MORE = w('(?:protocols?|platforms?|markets?|pools?|vaults?|protocolos?|plataformas?|mercados?|quem|who) (?:\\w+ ){0,3}(?:pays?|paying|pagam?|pagando|pagan|rende|rendem|yields?|earns?)');
/** "Is my Aave position paying less than Kamino?": the person's rate beside a market they did not choose. */
const comparedRate = (text: string): boolean => w('(?:more|less|better|worse|higher|lower|mais|menos|melhor|pior|maior|menor|mas|mejor|peor|mayor) (?:\\w+ ){0,3}?(?:than|do que|que)').test(text) && RATED.test(text)
  && (Object.values(PROTOCOL_WORDS).filter(pattern => pattern.test(text)).length > 1 || w('elsewhere|(?:other|another|outros?|otros?) (?:protocols?|markets?|protocolos?|mercados?)|market|mercado').test(text) || w('(?:than|do que|que) (?:\\w+ ){0,3}?(?:aave|kamino|klend|jupiter lend|morpho|compound|marginfi|lido|euler|spark)').test(text));
/**
 * Whether the message asks where funds could earn ("onde posso render meus tokens?", "best yield for my USDC"). That is never a portfolio question and, when it names the
 * person's own holdings, never FloFi's Kamino and Jupiter Lend comparison either: the yield reader answers it (`yieldTurn` in `copilot-conversation.ts`).
 */
export function asksYield(raw: string): boolean {
  const text = normalizedQuestion(raw);
  if (WOULD_EARN.test(text) || SOMEWHERE_BETTER.test(text) || comparedRate(text)) return true;
  if (w('(?:is|are) not earning|not earning|nao (?:esta|estao) rendendo|sem render').test(text) && !w('where|onde|donde').test(text) || ownRate(text) || ownPositionRate(text) || interestPaid(text) || PAST_RETURN.test(text)) return false;
  return PLACE.test(text) || MAKE_IT_EARN.test(text) || PAYS_MORE.test(text) && RANKED.test(text) || YIELD_WORD.test(text) && (YIELD_OF.test(text) || OPPORTUNITY.test(text) && !EXPLAINED.test(text));
}
/** Whether the person means what they hold ("my USDC", "the tokens I have"), for a reader that treats their funds and the market apart. */
export const namesOwnFunds = (raw: string): boolean => { const text = normalizedQuestion(raw); return POSSESSIVE.test(text) || HAVE.test(text) && !HAVE_OTHER.test(text); };

// ── Which part ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const IN = '(?:on|in|at|across|from|na|no|nas|nos|da|do|das|dos|em|en|para a|rede|network|chain|la)';
const NETWORK_WORDS: Readonly<Record<Exclude<PortfolioNetwork, 'bitcoin'>, string>> = {
  ethereum: 'ethereum|etherium|etheruem|etereum|eth mainnet', base: 'base', 'arbitrum-one': 'arbitrum(?: one)?|arbitrun|arbritum|abitrum|arb (?:network|one|rede)|rede arb', robinhood: 'robinhood(?: chain)?|robinhod', avalanche: AVALANCHE_REGISTERED ? 'avalanche(?: c(?: |-)?chain)?|avalance|avalanch' : '(?!)', solana: 'solana|solona|solna' };
/** "How much Ethereum do I have", "meu saldo de Solana": the coin of that network, not the network. */
const COIN_OF = (names: string) => new RegExp(`(?<![a-z0-9])(?:how much|how many|quanto|quanta|cuanto|any|some|algum|alguma|de|of|my|meu|mi) (?:de )?(?:${names})(?![a-z0-9])(?! (?:wallets?|carteiras?|portfolio|network|chain|rede|positions?|posicoes|balances?|saldos?|holdings?|assets?|tokens?|ativos?|mainnet))`);
const OTHER_NETWORKS: readonly (readonly [string, RegExp])[] = [['Optimism', w('optimism|op mainnet')], ['Polygon', w('polygon|matic')], ['BNB Chain', w('bsc|bnb chain|bnb|binance smart chain')], ...(AVALANCHE_REGISTERED ? [] : [['Avalanche', w('avalanche|avax')] as const]),
  ['Sui', w('sui')], ['Tron', w('tron')], ['zkSync', w('zksync')], ['Aptos', w('aptos')], ['Cardano', w('cardano')], ['Monad', w('monad')], ['Berachain', w('berachain')], ['HyperEVM', w('hyperevm')],
  ...(['Linea', 'Scroll', 'Blast', 'Mantle', 'Near', 'TON', 'Celo', 'Gnosis'] as const).map(name => [name, w(`${IN} ${name.toLowerCase()}`)] as const), ['Sepolia', w('sepolia')], ['Solana Devnet', w('devnet')], ['Testnet', w('testnets?')]];
const PROTOCOL_WORDS: Readonly<Record<PortfolioProtocol, RegExp>> = { 'Aave V3': w('aave'), 'Uniswap V3': w('uniswap|uni v3'), 'Orca Whirlpools': w('orca|whirlpools?'), 'Meteora DLMM': w('meteora|dlmm'), 'Raydium CLMM': w('raydium'), 'Kamino Lend': w('kamino|klend'), 'Jupiter Lend': w('jupiter lend') };
const OTHER_PROTOCOLS: readonly (readonly [string, RegExp])[] = (['Morpho', 'Compound', 'Lido', 'Marginfi', 'Pendle', 'GMX', 'Curve', 'Balancer', 'Aerodrome', 'Euler', 'Hyperliquid', 'Drift', 'Marinade', 'Jito',
  'Ethena', 'PancakeSwap', 'SushiSwap', 'Rocket Pool'] as const).map(name => [name, w(`${IN} (?:the |a |o )?${name.toLowerCase()}|${name.toLowerCase()} (?:positions?|pools?|deposits?|vaults?|lps?)|(?:posicao|posicoes|positions?|pools?) ${name.toLowerCase()}`)] as const);
const STABLE = w('stablecoins|moedas? estave(?:l|is)|estaveis|monedas? estables?');
/** Symbols read whatever their case. Any other is read only as a ticker is written ("TSLA", "$PEPE"). */
const SYMBOLS: Readonly<Record<string, string>> = Object.fromEntries('usdc usdt dai usdg pyusd eurc usds usde weth wsteth steth reth cbeth wbtc cbbtc tbtc sol wsol jitosol msol bonk wif jup pyth pepe shib doge'.split(' ').map(symbol => [symbol, symbol.toUpperCase()])
  .concat([['eth', 'ETH'], ['ether', 'ETH'], ['ethers', 'ETH'], ['tether', 'USDT'], ['btc', 'BTC'], ['bitcoins', 'BTC'], ['arb', 'ARB']]));
export const NOT_TICKERS: ReadonlySet<string> = new Set(['I', 'A', 'O', 'E', 'EVM', 'DEFI', 'LP', 'LPS', 'APY', 'APR', 'USD', 'BRL', 'EUR', 'US', 'TVL', 'PNL', 'PT', 'EN', 'BR', 'NFT', 'NFTS', 'AI', 'IA', 'OK', 'DCA', 'KYC', 'FAQ', 'DEX', 'CEX', 'API', 'ID', 'UTC', 'BSC', 'BNB', 'ARB', 'TON', 'LTV', 'GBP', 'ARS', 'MXN', 'JPY', 'CAD', 'AUD', 'V3', 'V2', 'V4', 'II', 'PF', 'OI', 'HF']);
const TICKER = /(?<![A-Za-z0-9])(\$[A-Za-z][A-Za-z0-9]{1,9}|[A-Z][A-Z0-9]{1,9})(?![A-Za-z0-9])/g;
/** The words a ticker follows or precedes. A capital word anywhere else ("Can you WRAP my ETH") is a word said loudly, and an unknown one. */
const BEFORE_TICKER: ReadonlySet<string> = new Set('much many any some my mine our meu meus minha minhas mi mis of de do da in em en is e and y or ou o have hold own tenho tengo possuo quanto quanta quantos quantas cuanto cuanta cuantos cuantas the a as os algum alguma vale worth show mostra mostre saldo balance somando com with plus'.split(' '));
const AFTER_TICKER: ReadonlySet<string> = new Set('balance saldo tokens token positions position holdings do eu i que'.split(' '));
/** Tokens whose symbol is also a word or a protocol, in small letters: read as a token only where a token goes ("how much link do I hold", "quanto tenho de aero"). */
const SLOT_SYMBOLS = 'link|uni|jto|aero|op|ldo|mkr|crv|aave|orca|ray|comp|gmx|pendle|ena|ondo|popcat|floki|xrp|bnb|ltc|ada|avax|pol|grt|inj|tia|atom|wld|zro|virtual|degen|mew|bome|kmno|drift|usd1|usdh|usdy|susds|susde|ezeth|weeth|lbtc';
const TOKEN_SLOT = w(`(?:how much|how many|any|of|de|quanto|quanta|quantos|quantas|cuanto|cuanta|cuantos|cuantas|have|hold|own|tenho|tengo|possuo) (${SLOT_SYMBOLS})(?= (?:do|does|i|eu|have|hold|own|tenho|tengo|on|in|at|na|no|em|en|balance|tokens?|is|are|now|agora)(?![a-z0-9])|$)|(${SLOT_SYMBOLS}) balance|(?:saldo|balance) (?:de|em|of|in|en) (${SLOT_SYMBOLS})`);
const list = <T,>(items: readonly T[]): readonly T[] | undefined => items.length ? [...new Set(items)] : undefined;

type Parts = { readonly networks?: readonly PortfolioNetwork[] | undefined; readonly assets?: readonly string[] | undefined; readonly protocols?: readonly PortfolioProtocol[] | undefined;
  readonly wallet?: PortfolioScopeAsk['wallet'] | undefined; readonly unread?: PortfolioUnread | undefined; /** "in Bitcoin": both a coin and a network. */ readonly bitcoin: boolean;
  /** The words of the message read as tokens. */ readonly named?: ReadonlySet<string> };
function partsOf(raw: string, text: string): Parts {
  // "Com base em", "based on": idioms, not the network.
  const slot = TOKEN_SLOT.exec(text), token = slot?.[1] ?? slot?.[2] ?? slot?.[3], named = new Set<string>(token ? [token] : []);
  const places = (token ? text.replace(slot![0], slot![0].replace(token, ' ')) : text).replace(/(?<![a-z])(?:com base (?:em|no|na|nos|nas)|em base (?:diaria|semanal|mensal))(?![a-z])/g, ' ');
  const networks: PortfolioNetwork[] = [], assets: string[] = token ? [token.toUpperCase()] : [], sepolia = w('sepolia|devnet|testnets?').test(places);
  for (const key of ['ethereum', 'base', 'arbitrum-one', 'robinhood', 'solana', ...whereAvalanche('avalanche' as const)] as const) {
    const names = NETWORK_WORDS[key];
    if (!w(names).test(places) || sepolia) continue;
    if ((key === 'ethereum' || key === 'solana' || key === 'avalanche') && COIN_OF(names).test(places)) assets.push(key === 'ethereum' ? 'ETH' : key === 'solana' ? 'SOL' : 'AVAX'); else networks.push(key);
  }
  if (w('evms?').test(places)) networks.push(...PORTFOLIO_EVM_NETWORKS);
  let bitcoin = false;
  if (w('bitcoin').test(places)) {
    if (w('(?:on|na|rede|network|da|carteira|wallet) bitcoin|bitcoin (?:wallets?|network|chain|blockchain|address)').test(places)) networks.push('bitcoin'); else { assets.push('BTC'); bitcoin = w('(?:in|em|en) bitcoin').test(places); }
  }
  if (STABLE.test(places)) assets.push(STABLECOINS);
  for (const item of places.replaceAll('$', '').split(' ')) if (Object.hasOwn(SYMBOLS, item)) assets.push(SYMBOLS[item]!);
  const letters = raw.replace(/[^A-Za-z]/g, ''), shouted = letters.length > 12 && letters.replace(/[^A-Z]/g, '').length > letters.length * 0.6;
  for (const { 1: ticker, index } of raw.matchAll(TICKER)) {
    const symbol = ticker!.replace('$', '').toUpperCase(), dollar = ticker!.startsWith('$'), beside = (part: string) => normalizedQuestion(part).split(' ');
    if (shouted && !dollar || NOT_TICKERS.has(symbol) || Object.hasOwn(SYMBOLS, symbol.toLowerCase()) || PORTFOLIO_PROTOCOLS.some(name => name.toUpperCase().startsWith(symbol))) continue;
    if (!dollar && !BEFORE_TICKER.has(beside(raw.slice(0, index)).at(-1)!) && !AFTER_TICKER.has(beside(raw.slice(index + ticker!.length))[0]!)) continue;
    assets.push(symbol); named.add(symbol.toLowerCase());
  }
  const protocols = PORTFOLIO_PROTOCOLS.filter(name => PROTOCOL_WORDS[name].test(places));
  const network = OTHER_NETWORKS.find(([, pattern]) => pattern.test(places))?.[0], protocol = protocols.length ? undefined : OTHER_PROTOCOLS.find(([, pattern]) => pattern.test(places))?.[0];
  const numbered = /(?<![a-z0-9])(?:wallet|carteira|cartera) (?:number |numero |n )?([1-9][0-9]?)(?![0-9])/.exec(places)?.[1];
  const wallet = w('(?:other|others|another|remaining|rest of (?:my|the)) (?:wallets?|accounts?)|(?:outras?|demais|otras?) (?:carteiras?|wallets?|contas?|carteras?)|other ones').test(places) ? 'OTHERS' as const
    : w('(?:connected|current|this) (?:wallet|account)|(?:carteira|wallet) (?:conectada|atual)|(?:essa|esta) (?:carteira|wallet)').test(places) && !w('esta (?:conectada|connected)').test(places) ? 'CONNECTED' as const : numbered ? Number(numbered) : undefined;
  return { networks: list(networks), assets: list(assets), protocols: list(protocols), wallet, bitcoin, named,
    unread: network ? { kind: 'NETWORK', name: network } : protocol ? { kind: 'PROTOCOL', name: protocol } : undefined };
}

const NUMBER_WORDS: Readonly<Record<string, number>> = { 'one': 1, 'um': 1, 'uma': 1, 'two': 2, 'dois': 2, 'duas': 2, 'three': 3, 'três': 3, 'tres': 3,
  'five': 5, 'cinco': 5, 'seven': 7, 'sete': 7, 'ten': 10, 'dez': 10, 'fourteen': 14, 'quatorze': 14, 'catorze': 14, 'fifteen': 15, 'quinze': 15, 'thirty': 30, 'trinta': 30 };
const numberOf = (written: string): number | null => /^\d+$/.test(written) ? Number(written) : NUMBER_WORDS[written.toLowerCase()] ?? null;
const word = (source: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${source})(?![\p{L}\p{N}])`, 'iu');
/** The period the words name, in days (1 = the past 24 hours); 'TOO_LONG' past what FloFi reads; null when none is named. */
export function periodWritten(text: string): number | 'TOO_LONG' | null {
  let found: number | null = null;
  for (const match of text.matchAll(/(?<![\p{L}\p{N}])(\d{1,4}|\p{L}+)\s*-?\s*(?:days?|dias?)(?![\p{L}])|(?<![\p{L}\p{N}])(\d{1,4})\s*d(?![\p{L}\p{N}])/giu)) {
    found = numberOf((match[1] ?? match[2])!);
    if (found !== null) break;
  }
  if (found === null) {
    const weeks = /(?<![\p{L}\p{N}])(?:(\d{1,2}|\p{L}+)\s+)?(?:weeks?|semanas?)(?![\p{L}])/iu.exec(text);
    if (weeks) found = (weeks[1] ? numberOf(weeks[1]) ?? 1 : 1) * 7;
  }
  found ??= word(String.raw`months?|m[êe]s(?:es)?`).test(text) ? 30
    : word(String.raw`today|hoje|hoy|24\s*h(?:ours?|oras)?|past\s+day|last\s+day|[úu]ltimo\s+dia|daily|di[áa]ri[oa]`).test(text) ? 1 : null;
  if (found === null) return word(String.raw`years?|anos?|quarters?|trimestres?|all[\s-]+time|desde\s+sempre|ytd`).test(text) ? 'TOO_LONG' : null;
  return found < 1 ? null : found > PORTFOLIO_MAX_DAYS ? 'TOO_LONG' : found;
}

// ── What no report does ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const LEFT_OUT = w('except(?: for)?|excluding|exclude|excluded|apart from|aside from|other than|outside(?: of)?|besides|not (?:on|in|at|counting|including)|(?:is|are) not|without(?: counting| including)?|minus|leaving out|leave out'
  + '|sem(?: contar| incluir| considerar)?|fora(?: d[aeo]s?)?|tirando|exceto|excluindo|menos|alem d[aeo]s?|a nao ser|(?:que )?nao (?:esta|estao|seja|sejam|e|sao|em|n[ao]s?)|excepto|sin(?: contar| incluir)?|aparte de|salvo');
const FIAT = 'reais|real|brl|r\\$|euros?|eur|pounds?|gbp|libras?|pesos?|yen|ienes|jpy|cad|aud|ars|mxn', IN_FIAT = w(`(?:in|em|en) (?:${FIAT})`);
/** "My portfolio worth IN ETH", where the word before is what is valued. "How much do I have in ETH" and "how much of it is in ETH" are about the ETH. */
const IN_COIN = w(`(?:worth|vale|valem|valendo|${PORTFOLIO}|tokens?|coins?|cryptos?|assets?|ativos?|moedas?|usdc|usdt|eth|btc|sol)(?: (?:now|today|agora|hoje|total))? (?:in|em|en) (usdc|usdt|eth|ether|ethereum|btc|bitcoin|sol|solana)`);
const PART_OF = w('how much of|quanto d[aeo]s?|cuanto de|percent\\w*|porcentagem|percentual|share of|part of|parte d[aeo]s?|stablecoins');
/** The message without its "in ETH" or "em reais", when that is a unit and not a part. */
function withoutUnit(text: string): string {
  const plain = text.replace(new RegExp(IN_FIAT.source, 'g'), ' '), coin = VALUE.test(plain) && !PART_OF.test(plain) ? IN_COIN.exec(plain) : null;
  return (coin ? plain.slice(0, coin.index) + coin[0].replace(/ \w+ \w+$/, ' ') + plain.slice(coin.index + coin[0].length) : plain).replace(/\s+/g, ' ').trim();
}
/** What the person had, or had then. Their own price moves, performance and PnL have a period; what they hold is always now. */
const PAST = w('did (?:i|we) (?:\\w+ )?(?:have|own|hold|owe)|had (?:i|we)|(?:i|we) had|tinha|tinhamos|tenia|(?:was|were) (?:my|our)|(?:era|eram|foi|estava) (?:o |a |os |as )?(?:meu|minha|meus|minhas)|used to'
  + '|last (?:night|week|month|year)|yesterday|ontem|anteontem|ayer|(?:semana|mes|ano|noite) passad[oa]|(?:semana|mes|ano) pasad[oa]|ago|atras');
/** Whether the words leave out a part they name: "without a price" and "not earning" are a part of their own. */
const leavesOut = (text: string, parts: Parts): boolean => Boolean(parts.networks?.length || parts.assets?.length || parts.protocols?.length || parts.unread || POSITION_NOUN.test(text) || DEBT_WORD.test(text))
  && LEFT_OUT.test([UNPRICED, AVAILABLE, w(RANGE_WORDS)].reduce((rest, pattern) => rest.replace(new RegExp(pattern.source, 'g'), ' '), text));

// ── A closed vocabulary ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Words any sentence has. None of them can change what is asked: "more", "less", "to" and "for" can, so they are read only in the phrases of `TOGETHER`. */
const PLAIN: ReadonlySet<string> = new Set(('a an the of in on at and or so as is are am was were be been do does did have has had having can could would will it its this that these those them they there here i me my mine we us our you your what which how where much many all any some every '
  + 'each both else other others another one ones two three four five only just also too still already currently now today right then altogether together overall exactly really actually left remaining whole entire full complete kind kinds type types number amount amounts quantity sum size held hold holds contain contains open current past six seven eight nine ten thirty stuff thing things something '
  + 'anything nothing everything from with across over within through account accounts looks combined between looking empty net gross usd dollars dollar single main general generally roughly around approximately maybe quick quickly please pls plz thanks thank hey hi hello yo ok okay well flofi bot assistant bro dude man mate guys buddy lol rn '
  + 'o os as um uma uns umas de do da dos das em no na nos nas num numa ao aos e ou mas que qual quais como onde eu mim comigo voce voces vcs gente seu sua seus suas esse essa esses essas isso este esta estes estas isto aquele aquela aquilo outra outras outro outros aqui ai la ali agora hoje ja ainda atualmente mesmo mesma so somente apenas tambem muito muita pouco '
  + 'tudo todo toda todos todas cada ambos ambas algum alguma alguns algumas nenhum nenhuma nada algo coisa coisas geral junto juntos juntas somado somados somada somadas ser sao e era foi estar estao estou to ter tem tendo ha existe existem tipo tipos numero quantia quantias quantidade quantidades contem atual atuais actual continua continuam seis sete oito nove dez quinze trinta aberto aberta abertos abertas tamanho exato exata exatamente restante restantes resto sobra '
  + 'sobrou sobrando restou guardado guardados guardada guardadas aplicado aplicados investido investidos investida investidas alocado conta contas deles delas pelo pela pelos pelas ne entao eh viu com sendo dois duas tres quatro cinco dolar dolares liquido liquida bruto vazio vazia zerado zerada unico unica ola oi opa obrigado obrigada valeu mano cara galera '
  + 'el los las unos unas del al en y es con otra otras otro otros donde cual cuales yo tu usted son estan estoy hay tiene tienes tener ahora hoy ya todavia ahi solo tambien algunos algunas algun cuenta cuentas mio mia mios mias guardado invertido vacia vacio hola gracias bm % \' s').split(/\s+/));
const RANGE_WORDS = '(?:in|out of|within|inside|outside|dentro d[ao]|fora d[ao]|na|no|en|fuera de) (?:the |the price |su )?(?:range|faixa|intervalo|rango)';
const TOGETHER = w('(?:want|like|need|love|able|trying|access|close|near|possible|how|going) to|(?:quero|queria|gostaria de|preciso|consigo|consegue|conseguem|posso|pode|podes|poderia|puedo|puedes|puede|podrias|quiero|quisiera|queria) ?|would like|(?:e |is it |it is |es )?poss(?:ible|ivel)|posible|want|like|need|gostaria|saber|sabe|sei|know|let me|let us|deixa eu|me deixa'
  + '|for (?:me|my|the|all|each|every|this|today|now)|para (?:mim|mi|eu)|da para|por (?:favor|cento|token|tokens|ativo|ativos|moeda|protocolo|asset)|per (?:token|asset|coin|protocol)|by (?:token|asset|coin|protocol|value|size)|bom dia|boa (?:tarde|noite)|good (?:morning|evening|afternoon)|tudo bem|at the moment|right now|no momento|neste momento|so far|as of now|split by|(?:is|are) (?:\\w+ ){1,2}split|between|among|in price|de preco|en precio|multi ?chain|' + RANGE_WORDS
  + '|(?:tell|talk|know|ask\\w*) (?:me )?(?:a bit |a little |more )?about|(?:fal\\w+|diz\\w*|dig\\w+|sab\\w+) (?:mais |um pouco )?(?:sobre|d[oae]s?)|what else|o que mais|que mais|mais algum(?:a)?|perto de|falta|faltam|doing|going|gravad[oa]|(?:connected|conectad[oa]s?|conectei|conected|linked|vinculad[oa]s?|address(?:es)?|enderecos?|direccion)'
  + '|(?:wallets?|carteiras?|carteras?) (?:number |numero |n )?[1-9][0-9]?|[1-9][0-9]? (?:wallets?|carteiras?|carteras?|networks?|redes?)|(?:\\d{1,4} ?(?:d|h|hrs?)|(?:\\d{1,4} )?(?:hours?|horas?|days?|dias?|weeks?|semanas?|months?|mes(?:es)?|years?|anos?))|last|past|previous|since|over|ultim[oa]s?|passad[oa]s?|pasad[oa]s?|desde|this year|este ano|(?:da|na|dentro da) flofi'
  + '|(?:most|highest|top|largest|biggest|maior(?:es)?|mayor(?:es)?)|(?:networks?|chains?|blockchains?|redes?|mainnet|evms?|bitcoin|one)|v3|lend');
const everywhere = (pattern: RegExp) => new RegExp(pattern.source, 'g');
const SUBJECT: readonly RegExp[] = [POSSESSIVE, HAVE, PORTFOLIO_NOUN, BALANCE_NOUN, ASSET_NOUN, POSITION_NOUN, DEBT_WORD, OWE, UNPRICED, FEE_WORD, AVAILABLE, PNL, MOVERS, PERFORMANCE, ALLOCATION, NETWORKS_ASK, WALLETS_ASK, OVERVIEW, QUANTITY, VALUE, SHOW, STABLE, HOW_RICH, WHERE_I_AM, PAST, TOGETHER,
  DEPOSITED, ...Object.values(NETWORK_WORDS).map(w), ...Object.values(PROTOCOL_WORDS), ...[...OTHER_NETWORKS, ...OTHER_PROTOCOLS].map(([, pattern]) => pattern)].map(everywhere);
const RATE_WORDS = [RATED, RANKED, YIELD_WORD, EARNING_NOW].map(everywhere), [LEFT_OUT_G, FOR_ORDER_G, SPENDABLE_G, COLLECTABLE_G, FEE_EARNED_G, SAFE_G] = [LEFT_OUT, FOR_ORDER, SPENDABLE, COLLECTABLE, FEE_EARNED, SAFE].map(everywhere) as [RegExp, RegExp, RegExp, RegExp, RegExp, RegExp];
/**
 * Whether the message has a word this subject does not use, so what it asks is not known here: an order nobody listed, a question about custody or a protocol, a token by a name FloFi
 * does not know, or an amount. Words that are the subject's only beside others ("to invest" after "how much", "highest" of a rate) count only there.
 */
function strange(text: string, parts: Parts, more: readonly RegExp[] = []): boolean {
  const known = new Uint8Array(text.length), much = QUANTITY.test(text), rated = ownRate(text) || ownPositionRate(text) || interestPaid(text) || RANK_OF_THEM.test(text);
  for (const pattern of [...SUBJECT, ...more, ...rated ? RATE_WORDS : [], ...leavesOut(text, parts) ? [LEFT_OUT_G] : [], ...much || AVAILABLE.test(text) ? [FOR_ORDER_G, SPENDABLE_G] : [], ...much || FEE_WORD.test(text) ? [COLLECTABLE_G] : [],
    ...FEE_WORD.test(text) ? [FEE_EARNED_G] : [], ...PLACED.test(text) || DEBT_WORD.test(text) ? [SAFE_G] : []]) for (const match of text.matchAll(pattern)) known.fill(1, match.index, match.index + match[0].length);
  for (const match of text.matchAll(/[^\s']+/g)) {
    const item = match[0].replace('$', '');
    if (!PLAIN.has(item) && !Object.hasOwn(SYMBOLS, item) && !parts.named?.has(item) && !known.subarray(match.index, match.index + match[0].length).every(Boolean)) return true;
  }
  return false;
}

// ── The question ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** "I want my USDC on Solana": a wish to move it. "I want my balance" is a wish to see it. */
const WANTS_IT = w('(?:want|need|like|quero|queria|preciso(?: de)?|gostaria(?: de)?|quiero) (?:to have |ter |tener )?(?:all |todo |toda |todos |todas )?(?:o |a |os |as )?(?:my|meus?|minhas?|mis?) (?!(?:\\w+ )?(?:balances?|saldos?|portfolio|portafolio|patrimonio|holdings?|net worth|total|resumo|summary|overview))\\w+');
/** The person's Guardians ("which of my Guardians are active?") are not what they hold: `guardian-intent.ts` reads every message that names one. */
const GUARDIAN = w('guardi(?:ans?|ao|oes|aes|aos|as?|an[oa]s?)');
/** What the message may not be, whoever it is about: these keep their own routing even beside "my portfolio", in words this subject also uses. */
function anotherReader(raw: string, text: string): boolean {
  if (raw.length > 400 || ADDRESS.test(raw) || NAME_SERVICE.test(raw) || CONDITION.test(text) || PRIVATE.test(text) || PERPS.test(text) || SOMEONE_ELSE.test(text) || HAVE_OTHER.test(text) || GUARDIAN.test(text)) return true;
  if (asksYield(raw) || ADVICE.test(text) || WALLET_SAFETY.test(text) && !(SAFE.test(text) && PLACED.test(text) && POSSESSIVE.test(text)) || TROUBLE.test(text) || RELATIVE.test(text) && !QUANTITY.test(text) && !ASK_VERB.test(text)) return true;
  if (CUSTODY.test(text) || MAY_HAVE.test(text) || HOW_FLOFI.test(text) || LOST.test(text) || FLOFI_WALLET.test(text) || AT_FLOFI.test(text) && !QUANTITY.test(text) && !SHOW.test(text) && !HAVE.test(text) || WANTS_IT.test(text) && !SHOW.test(text) && !QUANTITY.test(text)) return true;
  if (BORROW_POWER.test(text) || WISH.test(text) || RATE_SHOPPING.test(text) || PRICE_OF_DOING.test(text) || w('who|quem|quien').test(text)) return true;
  if (FOR_ORDER.test(text) && w('best|better|good|melhor(?:es)?|bom|boa|mejor(?:es)?').test(text)) return true;
  if (ORDERS.test(text.replace(everywhere(FOR_ORDER), ' ').replace(DEPOSITED, ' ')) || FOR_ORDER.test(text) && !(QUANTITY.test(text) || HAVE.test(text) || ASK_VERB.test(text) || FEE_WORD.test(text))) return true;
  const owned = POSSESSIVE.test(text) || HAVE.test(text);
  if (TEACHING.test(text) && !(owned && !w('how (?:do|can|should) i|como (?:eu )?[a-z]+').test(text)) || INDEFINITE.test(text) && !owned) return true;
  // "Is my wallet connected?" is about the wallet; "my wallet is connected, how much do I have?" about the money in it.
  if (WALLET_ITSELF.test(text) && !(QUANTITY.test(text) || BALANCE_NOUN.test(text) || VALUE.test(text) || HOLDINGS.test(text))) return true;
  if (WHY.test(text) && !MOVERS.test(text)) return true;
  return OTHER_THINGS.test(text) && !PORTFOLIO_NOUN.test(text) && !BALANCE_NOUN.test(text);
}
const FILLER: ReadonlySet<string> = new Set('please pls now agora the of o a os as de do da dos das por favor total current atual hey hi hello oi ola flofi me all todo todos toda todas geral on in na no nas nos em en at e and y ok what is so just only apenas somente my view full complete completo completa'.split(' '));
const BARE_NOUN = w(`${PORTFOLIO}|balances?|saldos?|patrimonio|positions?|posicao|posicoes|tokens?|dividas?|debts?`);
/** FloFi's own word and nothing else ("saldo", "Portfolio overview", "balance on Base", "total em stablecoins"): the person's, as nobody else's could be meant in their own chat. */
function bare(text: string, parts: Parts): boolean {
  const seen = ASSET_NOUN.test(text) ? null : w('show|see|check|display|open|mostra|mostre|mostrar|ver|veja|abrir|abre|by|per|por');
  const rest = text.split(' ').filter(item => !FILLER.has(item) && !seen?.test(item) && !w('overview|summary|resumo|worth|value|valor').test(item));
  const named = (item: string) => Object.hasOwn(SYMBOLS, item) || w(`${Object.values(NETWORK_WORDS).join('|')}|bitcoin|stablecoins|evm|net|one|chain|networks?|redes?`).test(item);
  return rest.length > 0 && rest.length <= 4 && (rest.some(item => BARE_NOUN.test(item) || item === 'net') || w('total').test(text)) && rest.every(item => BARE_NOUN.test(item) || named(item)) && !(parts.protocols?.length);
}
/** A question or a request to see, in words or with its mark. "I hold USDC on Base" is neither: it says something, and something else follows it. */
const ASKS = w('how|break|do (?:i|we)|have (?:i|we)|had i|am i|is my|are my|was i|did (?:i|my|the)|does my|has my|have my|can (?:i|you)|could (?:i|you)|would you|como|onde|where|donde|pode|podes?|consegue|da para|estou|tem|hay|any|algum|alguma|alguns|alguno|analy[sz]e|analise|analisa|analisar|analiza|summari[sz]e|resume|resuma|resumir|review|explain|explica|explique|want|quero|queria|gostaria|preciso|need|quiero|subiu|subiram|caiu|cairam|rendeu|renderam|ganhei|perdi|lucrei');
const aloud = (raw: string, text: string): boolean => /[?¿]/.test(raw) || QUANTITY.test(text) || SHOW.test(text) || w('what|which|qual|quais|que|cual|cuales').test(text) || /^(?:is|are|esta|estao) /.test(text) || ASKS.test(text) || OWE.test(text) || HOW_RICH.test(text);
/** A question written as a heading ("minhas posições DeFi", "my USDC balance"): only words of this subject and no verb, so "my USDC is on Solana" and a sentence about something else are none. */
const TERSE: readonly RegExp[] = [POSSESSIVE, PORTFOLIO_NOUN, BALANCE_NOUN, ASSET_NOUN, POSITION_NOUN, DEBT_WORD, AVAILABLE, PNL, PERFORMANCE, ALLOCATION, VALUE, FEE_WORD, STABLE,
  w('mis?|defi|risk|risco|riesgo|liquidacao|open|abert[oa]s?|unpriced|uncollected|unclaimed|pendentes?|pending|connected|conectad[oa]s?|liquid[oa]|net|worth|saude|health|factor|fator|per|by|por|each|cada|redes?|networks?|across|other|outr[oa]s?|summary|overview|resumo|status|last|past|over|ultim[oa]s|days?|dias?|weeks?|semanas?|today|hoje|\\d+|usd|dolar(?:es)?|dollars?'),
  w(`${Object.values(NETWORK_WORDS).join('|')}|bitcoin|evms?|one|chain|aave|uniswap|orca|kamino|jupiter|lend`)];
const heading = (text: string): boolean => !/ (?:is|are|esta|estao) /.test(text) && text.split(' ').every(item => FILLER.has(item) || Object.hasOwn(SYMBOLS, item) || TERSE.some(pattern => pattern.test(item)));
/**
 * Whether a portfolio question is asked in so many words: a quantity, a request to see, a question word before its verb, or the mark. While FloFi waits for an answer of its own, "my
 * wallet", "tudo que eu tenho" and "what I have" are that answer and not a question.
 */
export function askedAloud(raw: string): boolean {
  const text = normalizedQuestion(raw);
  return /[?¿]/.test(raw) || QUANTITY.test(text) || SHOW.test(text) || OWE.test(text) || w('what (?:is|are|was|do|does|did)|which|where|how|do i|am i|have i|can (?:i|you)|could you|qual|quais|onde|cual|cuales|donde|pode|consegue|puedes').test(text);
}
/** A question about liquidity itself (pools, ranges, what could be collected), which the web chat answers from its own reading of those positions, with their ranges and operations. */
export const aboutLiquidity = (raw: string): boolean => { const text = normalizedQuestion(raw); return w('pools?|lps?|liquidity|liquidez|ranges?|faixas?|collect|coletar').test(text) && !PORTFOLIO_NOUN.test(text) && !w('defi|lending').test(text); };
/** "What is in the wallet", "qual o saldo", "quanto tem na carteira": whose is not said, and in a person's own chat it is theirs. */
const THE = '(?:the|o|a|os|as|la|el|each|every|cada)', IN_IT = `(?:in|on|across|of|en|de|em|na|no|nas|nos|da|do|das|dos)(?: ${THE})? (?:connected |conectada )?(?:${PORTFOLIO})`;
const UNSAID = w(`(?:the|o|os|el|qual|total) (?:saldos?|balances?|patrimonio|net worth)|(?:saldo|balance) total|(?:what is|o que (?:tem|ha|esta)|que hay)(?: \\w+){0,2} ${IN_IT}|(?:show|see|view|check|open|display|list|mostr\\w*|ver|veja|abr[aei]\\w*|olh\\w+|confer\\w+|muestra\\w*)(?: me)? ${THE} (?:${PORTFOLIO})`);
const ALL_HELD = w('everything (?:i|we) (?:have|own|hold)|tudo (?:o )?que (?:eu )?(?:tenho|possuo)|todo lo que tengo');
const PUBLIC_THING = w('contracts?|contratos?|treasury|tesouraria|exchanges?|corretora|relayers?|protocols?|protocolos?|pool');

function askOf(text: string, parts: Parts, period: number | 'TOO_LONG' | null): PortfolioAskKind | null {
  const assets = Boolean(parts.assets?.length), wallets = w('wallets|carteiras|carteras').test(text);
  if (UNPRICED.test(text)) return 'UNPRICED';
  if (ownRate(text)) return 'BEST_RATE';
  if (ownPositionRate(text) && !DEBT_WORD.test(text)) return 'POSITIONS';
  if (interestPaid(text)) return 'DEBT';
  if ((QUANTITY.test(text) || FEE_WORD.test(text)) && COLLECTABLE.test(text) || FEE_WORD.test(text) && FEE_EARNED.test(text.replace(FEE_WORD, ' ').replace(FEE_WORD, ' ')) || w('rewards?|recompensas?').test(text)) return 'FEES';
  if (PNL.test(text)) return period !== null ? 'PERFORMANCE' : 'PNL';
  if (MOVERS.test(text)) return 'MOVERS';
  if (PERFORMANCE.test(text) && !(OVERVIEW.test(text) && !w('perform\\w*|desempenho|returns?|rend\\w+|rentab\\w+').test(text))) return 'PERFORMANCE';
  if (DEBT_WORD.test(text) || OWE.test(text) || SAFE.test(text) && PLACED.test(text)) return 'DEBT';
  if (FOR_ORDER.test(text) || AVAILABLE.test(text)) return 'AVAILABLE';
  if (ALLOCATION.test(text) || /(?:what|which|que|qual|quanto(?:s)?) (?:a |o )?% |% (?:of|do|da|de|dos) (?:my|meu|minha|meus|minhas)/.test(text)) return 'ALLOCATION';
  if (parts.protocols?.length || parts.unread?.kind === 'PROTOCOL' || POSITION_NOUN.test(text)) return 'POSITIONS';
  if (WALLETS_ASK.test(text)) return 'WALLETS';
  if (assets) return 'BALANCE';
  if (NETWORKS_ASK.test(text)) return 'NETWORKS';
  if (QUANTITY.test(text) || VALUE.test(text) || HOW_RICH.test(text)) return 'TOTAL';
  if (ALL_HELD.test(text)) return 'OVERVIEW';
  if (parts.networks?.length && HAVE.test(text) && w('anything|something|algo|alguma coisa|nada').test(text)) return 'HOLDINGS';
  if (w('analy[sz]e|analise|analisa|analisar|overview|summary|resumo|review').test(text)) return 'OVERVIEW';
  if (HOLDINGS.test(text) || ASSET_NOUN.test(text) && !BALANCE_NOUN.test(text)) return 'HOLDINGS';
  // "My balances" is each of them; "my balance" is one sum.
  if (w('balances|saldos').test(text) && !w('total|totais|totals').test(text)) return 'HOLDINGS';
  if (BALANCE_NOUN.test(text) || w('patrimonio|net worth').test(text)) return 'TOTAL';
  if (OVERVIEW.test(text) || PORTFOLIO_NOUN.test(text)) return wallets && !w('como|how').test(text) ? 'WALLETS' : 'OVERVIEW';
  return null;
}
/**
 * The scope with nothing written as undefined, so two readings of one question compare equal. What is available IN a protocol is a position there, with the debt that holds it: a
 * wallet's idle balance is in no protocol, so the two filters together would find nothing and call it zero.
 */
function scopeOf(ask: PortfolioAskKind, parts: Partial<Omit<Parts, 'bitcoin'>>, days?: number | 'TOO_LONG' | null): PortfolioScopeAsk {
  return { ask: ask === 'AVAILABLE' && parts.protocols?.length ? 'POSITIONS' : ask, ...parts.networks?.length ? { networks: parts.networks } : {}, ...parts.assets?.length ? { assets: parts.assets } : {}, ...parts.protocols?.length ? { protocols: parts.protocols } : {},
    ...parts.wallet !== undefined ? { wallet: parts.wallet } : {}, ...days !== null && days !== undefined ? { days } : {}, ...parts.unread ? { unread: parts.unread } : {} };
}
const TIMED: ReadonlySet<PortfolioAskKind> = new Set(['MOVERS', 'PERFORMANCE', 'PNL']);

/** One reading of the words with what no report does taken out of it: the whole in place of "all but", dollars in place of another unit, now in place of then. */
function served(scope: PortfolioScopeAsk, text: string, unit: boolean, parts: Parts): PortfolioScopeAsk {
  if (leavesOut(text, parts)) return { ask: 'OVERVIEW', unserved: 'EXCLUDED' };
  return unit ? { ...scope, unserved: 'CONVERTED' } : PAST.test(text) && !TIMED.has(scope.ask) ? { ...scope, unserved: 'PAST' } : scope;
}
/** A question that stands on its own, or null. */
function standing(raw: string, written: string): PortfolioIntent | null {
  // Telegram's own form ("/defi"): the bare word on the web is a question about what DeFi is.
  if (/^\s*\/defi\s*$/i.test(raw)) return { ask: 'POSITIONS', followUp: false };
  const text = withoutUnit(written), unit = text !== written, parts = partsOf(raw, text);
  if (!aloud(raw, text) && !heading(text) || strange(text, parts)) return null;
  const period = periodWritten(raw), ask = askOf(text, parts, period);
  const money = PORTFOLIO_NOUN.test(text) || BALANCE_NOUN.test(text) || ASSET_NOUN.test(text) || POSITION_NOUN.test(text) || DEBT_WORD.test(text) || Boolean(parts.assets?.length || parts.protocols?.length);
  const mine = POSSESSIVE.test(text) && (money || QUANTITY.test(text) && w('accounts?|contas?|cuentas?').test(text) || ask === 'FEES' || ask === 'UNPRICED' || ask === 'PNL' || ask === 'PERFORMANCE' || ask === 'POSITIONS' || w('total').test(text));
  const have = HAVE.test(text) && (money || QUANTITY.test(text) || HOLDINGS.test(text) || Boolean(parts.networks?.length) || ask === 'UNPRICED' || ask === 'AVAILABLE' || ask === 'FEES' || ALL_HELD.test(text));
  const spendable = (QUANTITY.test(text) && (SPENDABLE.test(text) || COLLECTABLE.test(text)) || FEE_WORD.test(text) && COLLECTABLE.test(text)) && !/\d/.test(text.replace(/\bv3\b/g, ''));
  const first = OWE.test(text) || HOW_RICH.test(text) || EARNS_ME.test(text) || WHERE_I_AM.test(text) || interestPaid(text) || spendable || QUANTITY.test(text) && BALANCE_NOUN.test(text) && w('i|eu').test(text) || w('i owe|do i owe|am i|estou|i|eu|ganhei|perdi|lucrei').test(text) && (PNL.test(text) || DEBT_WORD.test(text) || DEPOSITED_ONCE.test(text));
  const implied = aloud(raw, text) && (UNSAID.test(text) || ask === 'UNPRICED' || QUANTITY.test(text) && w(IN_IT).test(text)) && !PUBLIC_THING.test(text) && !MARKET.test(text);
  if (!(mine || have || first || implied || ask === 'BEST_RATE' && w('positions?|posicao|posicoes').test(text) || ask === 'FEES' && heading(text) || bare(text, parts)) || ask === null) return null;
  if (MARKET.test(text) && !POSSESSIVE.test(text) && !HAVE.test(text)) return null;
  // Fees named without saying they were earned are a cost question ("what are my fees?"), about the plan and not the portfolio.
  if (FEE_WORD.test(text) && ask !== 'FEES' && !PORTFOLIO_NOUN.test(text)) return null;
  return { ...served(scopeOf(ask, parts, TIMED.has(ask) ? period : null), text, unit, parts), followUp: false };
}

const OPENS = /^(?:and|e|y|ok|okay|also|tambem|now|agora|what about|how about|e quanto|then|entao|(?:show|mostra|mostre|muestra)(?: me)? (?:only|just|so|somente|apenas|solo)|only|just|so|somente|apenas|solo)(?![a-z])/;
const THAT = w('that|this|it|them|those|these|disso|disto|deles|delas|desses?|dessas?|destes?|destas?|desse total|nisso|isso|eso|esos|esas|dello');
const POSITIONAL = w('first|second|third|fourth|fifth|\\d+(?:st|nd|rd|th)|primeir[oa]|segund[oa]|terceir[oa]|quart[oa]|quint[oa]|numero \\d+|token \\d+');
/** "How much is that in ETH?": the same amount in another unit, not another part of it. */
const CONVERTED = w('(?:how much|what) (?:is|would) (?:all )?(?:that|it|this) (?:be )?(?:worth )?in|quanto (?:e|da|vale|seria) (?:tudo )?(?:isso|esse total) em');
/** Which of the positions just shown pays the most now ("which one earns the most?"). */
const RANK_OF_THEM = w('which (?:one|of (?:them|those|these))|qual (?:delas|deles|dessas|desses)|cual de (?:ellas|ellos)');
/** "And in total?", after a part: the same asset, or everything, on every network and in every wallet. */
const IN_ALL = w('in total|no total|en total|total|altogether|overall|everywhere|in all|ao todo|em tudo|no geral|(?:all|every|todas as|todos os|todas las) (?:my |the |minhas |mis )?(?:networks?|chains?|wallets?|redes|carteiras|carteras)|em todo lugar');
const REFERS: readonly RegExp[] = [OPENS, THAT, RANK_OF_THEM, IN_ALL].map(everywhere);
/** Words a short fragment ("na Base?", "in USDC") may have around the part it names. */
const FRAGMENT = w(`${IN}|only|just|so|somente|apenas|the|o|a|os|as|and|e|y|my|minhas?|meus?`);
/** A question about the report just shown, or null. `older`: other subjects came after it, so only a question that names the holdings or a period is still about it. */
function following(raw: string, text: string, read: Parts, thread: PortfolioThread, older: boolean): PortfolioIntent | null {
  // "And in the others?", after the connected wallet's part.
  const parts: Parts = read.wallet === undefined && thread.last.wallet === 'CONNECTED' && w('outr[ao]s|others|other ones|otr[ao]s').test(text) ? { ...read, wallet: 'OTHERS' } : read;
  const period = periodWritten(raw), opens = OPENS.test(text), that = THAT.test(text);
  const filtered = Boolean(parts.networks?.length || parts.assets?.length || parts.protocols?.length || parts.wallet !== undefined || parts.unread);
  const fragment = filtered && text.split(' ').length <= 5 && text.split(' ').every(item => FRAGMENT.test(item) || partsOf(item, item).networks || partsOf(item, item).assets || partsOf(item, item).protocols || STABLE.test(item));
  // "Ok, and how does Aave work?", "now wrap 0.1 ETH": it opens like a follow-up and names a part, and one word of it is about something else.
  if (!(opens || that || fragment) || POSITIONAL.test(text) || MARKET.test(text) || PUBLIC_THING.test(text) || strange(text, parts, REFERS)) return null;
  if (leavesOut(text, parts)) return { ask: 'OVERVIEW', unserved: 'EXCLUDED', followUp: true };
  if (w('prices?|precos?|precio|cotacao').test(text) && !UNPRICED.test(text) || CONVERTED.test(text)) return null;
  // "And what is Solana?" starts another subject.
  if (w('what is|what are|o que e|o que sao|quem|who|como|how to|how do').test(text) && !that) return null;
  if (opens && !that && !filtered && IN_ALL.test(text) && askOf(text.replace(OPENS, ' ').replace(IN_ALL, ' '), { bitcoin: false }, null) === null) return { ...scopeOf(thread.last.assets?.length ? 'BALANCE' : 'TOTAL', { assets: thread.last.assets }), followUp: true };
  const base = that ? thread.last : thread.root;
  let ask = askOf(text.replace(OPENS, ' ').replace(new RegExp(THAT.source, 'g'), ' '), { bitcoin: false }, period);
  // "How much of that…", "quanto disso…": the words of a total, about what the last answer was about.
  if (ask === 'TOTAL' || ask === 'HOLDINGS' && !w('list|lista|tokens?|moedas?|ativos?').test(text)) ask = null;
  // "And in the other wallets?", after a question about the connected one: the same question, of the others.
  if (ask === 'WALLETS' && parts.wallet === 'OTHERS' && thread.last.wallet === 'CONNECTED') ask = null;
  if (older && ask === null && period === null) return null;
  if (!filtered && ask === null && period === null) return null;
  const others = parts.wallet === 'OTHERS' && base.wallet !== 'CONNECTED';
  const networks = parts.networks ?? (parts.bitcoin || parts.assets?.length && !base.networks?.length ? undefined : base.networks);
  const assets = parts.assets ?? base.assets, protocols = parts.protocols ?? base.protocols;
  const inherited = base.ask === 'NETWORKS' && parts.networks || base.ask === 'WALLETS' && !others ? 'TOTAL' : base.ask;
  const chosen: PortfolioAskKind = ask ?? (others ? 'WALLETS' : period !== null && base.ask !== 'MOVERS' ? 'PERFORMANCE' : parts.protocols && inherited !== 'DEBT' && inherited !== 'BEST_RATE' && inherited !== 'FEES' ? 'POSITIONS'
    : parts.assets && ['TOTAL', 'OVERVIEW', 'HOLDINGS', 'NETWORKS', 'WALLETS', 'ALLOCATION', 'POSITIONS'].includes(inherited) ? 'BALANCE' : inherited);
  return { ...scopeOf(chosen, { networks, assets, protocols, wallet: others ? undefined : parts.wallet ?? base.wallet, unread: parts.unread }, TIMED.has(chosen) ? period ?? (base.ask === chosen ? base.days : null) : null), followUp: true };
}

/**
 * The person's question about their own funds, or null when the message is anything else. `thread`: what FloFi reported last in this conversation (its scope only);
 * `older`: that report is no longer the last thing said.
 */
export function portfolioIntent(raw: string, thread: PortfolioThread | null = null, older = false): PortfolioIntent | null {
  const text = asking(raw);
  if (!text) return null;
  if (thread && RANK_OF_THEM.test(text) && YIELD_WORD.test(text) && RANKED.test(text) && !MODAL.test(text) && !PLACE.test(text) && !CONDITION.test(text)) return { ...thread.last, ask: 'BEST_RATE', followUp: true };
  if (anotherReader(raw, text)) return null;
  const own = standing(raw, text);
  if (!thread) return own;
  // "E quanto tenho na Base?" says everything itself; "and which of them went up?" and "show only what has no price" do not, though they read like questions.
  return own && !THAT.test(text) && (own.ask !== 'UNPRICED' || POSSESSIVE.test(text) || HAVE.test(text)) ? own : following(raw, text, partsOf(raw, text), thread, older) ?? own;
}
/** The words of the question without what is said around it: "I have a question:", "if you can", and "tell me IF I have USDC", which asks whether and sets no condition. */
const asking = (raw: string): string => normalizedQuestion(raw)
  .replace(/^(?:(?:hey|hi|hello|oi|ola|hola) )?(?:i have|i got|tenho|tengo|eu tenho) (?:an?|uma?|una|outra|another) (?:quick |small |simple )?(?:question|doubt|duvida|pergunta|pregunta|duda) (?=\S+ \S)/, '')
  .replace(/(?<![a-z])(?:if|se|si|caso) (?:(?:you|voce|vc|it is|it's|for|es) )?(?:can|could|possible|consegue|consiga|conseguir|puder|pode|possivel|der|puedes|posible)(?: (?:me|see|ver|it|dizer|tell me))*(?![a-z])/g, ' ')
  .replace(/(?<![a-z])(?:tell me|let me know|check|see|know|diz|diga|me diz|me diga|me fala|ver|veja|saber|confere|checa|dime) (?:if|se|si) (?=(?:(?:i|eu|yo) )?(?:still |ainda |already |ja )?(?:have|own|hold|tenho|possuo|tengo)(?![a-z]))/g, 'show ')
  .replace(/\s+/g, ' ').trim();
/** The thread after `intent` was answered. */
export function threadAfter(intent: PortfolioIntent, thread: PortfolioThread | null): PortfolioThread {
  const { followUp, unserved: _said, amount: _asked, ...scope } = intent; void _said; void _asked;
  return { root: followUp && thread ? thread.root : scope, last: scope };
}

// ── The closed form ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const SYMBOL = /^[A-Z][A-Z0-9.]{0,11}$/, AMOUNT = /^[0-9]{1,30}(?:\.[0-9]{1,18})?$/, UNREAD_NAME = /^[A-Za-z][A-Za-z ]{1,24}$/;
/**
 * A scope read back from outside this module (a model's tool call, a stored message, a server's answer): only the closed fields, each checked; anything else is left out. Null
 * when it names no question FloFi answers. Nothing of what was sent is echoed, so a figure or an address put in a field goes nowhere.
 */
export function portfolioScopeOf(value: unknown): PortfolioScopeAsk | null {
  if (!record(value) || !(PORTFOLIO_ASKS as readonly unknown[]).includes(value.ask)) return null;
  const some = (items: unknown): readonly unknown[] => Array.isArray(items) ? items.slice(0, 8) : [];
  const networks = PORTFOLIO_NETWORKS.filter(key => some(value.networks).includes(key)), protocols = PORTFOLIO_PROTOCOLS.filter(name => some(value.protocols).includes(name));
  const assets = some(value.assets).flatMap(item => typeof item === 'string' && SYMBOL.test(item.trim().replace(/^\$/, '').toUpperCase()) ? [item.trim().replace(/^\$/, '').toUpperCase()] : []);
  const wallet = value.wallet === 'CONNECTED' || value.wallet === 'OTHERS' ? value.wallet : typeof value.wallet === 'number' && Number.isInteger(value.wallet) && value.wallet >= 1 && value.wallet <= 99 ? value.wallet : undefined;
  const days = value.days === 'TOO_LONG' ? 'TOO_LONG' as const : typeof value.days === 'number' && Number.isInteger(value.days) && value.days >= 1 ? value.days > PORTFOLIO_MAX_DAYS ? 'TOO_LONG' as const : value.days : undefined;
  const unread = record(value.unread) && (value.unread.kind === 'NETWORK' || value.unread.kind === 'PROTOCOL') && typeof value.unread.name === 'string' && UNREAD_NAME.test(value.unread.name)
    && [...OTHER_NETWORKS, ...OTHER_PROTOCOLS].some(([name]) => name === (value.unread as { name: string }).name) ? { kind: value.unread.kind, name: value.unread.name } as PortfolioUnread : undefined;
  const ask = value.ask as PortfolioAskKind, unserved = PORTFOLIO_UNSERVED.find(kind => kind === value.unserved), named = scopeOf(ask, { networks, assets: list(assets), protocols, wallet, unread }, days);
  const amount = ask === 'AVAILABLE' && named.assets?.length === 1 && named.assets[0] !== STABLECOINS && typeof value.amount === 'string' && AMOUNT.test(value.amount) && /[1-9]/.test(value.amount) ? value.amount : undefined, scope = amount === undefined ? named : { ...named, amount };
  // As from the words (`served`): the whole when a part is left out, as what is named may be that very part; and a period is what a timed question is about, not another date.
  if (unserved === 'EXCLUDED') return TIMED.has(ask) ? { ...scopeOf(ask, {}, days), unserved } : { ask: 'OVERVIEW', unserved };
  return unserved === undefined || unserved === 'PAST' && TIMED.has(ask) ? scope : { ...scope, unserved };
}
/** The report a model asked FloFi to show, from its tool's arguments. A call it filled in badly still shows the person their portfolio, never an error. */
export const portfolioIntentOf = (value: unknown): PortfolioIntent => ({ ...portfolioScopeOf(value) ?? { ask: 'OVERVIEW' }, followUp: false });
/**
 * A05: the subject a conversation keeps after a report: its thread, and `key`, an opaque digest of whose it was (the connected wallets and the account; in Telegram, the grant). It
 * may be stored with the message that showed the report. It holds no figure, address or name, and it is nobody's once the key no longer matches.
 */
export type PortfolioSubject = { readonly thread: PortfolioThread; readonly key: string };
export function portfolioSubjectOf(value: unknown): PortfolioSubject | null {
  if (!record(value) || typeof value.key !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(value.key) || !record(value.thread)) return null;
  const kept = (scope: PortfolioScopeAsk | null) => { if (!scope) return null; const { unserved: _said, amount: _asked, ...rest } = scope; void _said; void _asked; return rest; };
  const root = kept(portfolioScopeOf(value.thread.root)), last = kept(portfolioScopeOf(value.thread.last));
  return root && last ? { thread: { root, last }, key: value.key } : null;
}

// ── After the model, and where there is none ────────────────────────────────────────────────────────────────────────────────────────────
/** An alert or a schedule for later, however it is worded. "When I look at my wallet, how much do I have?" is neither: it asks now. */
const FOR_LATER = w('notif\\w*|alert\\w*|avis[aeo]\\w*|avise|monitor\\w*|watch|remind\\w*|lembr\\w*|warn\\w*|alarm\\w*|ping me|message me|as soon as|whenever|until|unless|assim que|sempre que|no dia em que|the moment|every (?:day|week|month|hour)|daily|weekly|monthly|tod[oa]s? (?:dias?|semanas?|mes(?:es)?)|diariamente|semanalmente|mensalmente|automa\\w+'
  + '|(?:tell|show|let|diga|diz|fala|mostra|mostre|dime)(?: \\w+){0,3} (?:when|once|if|quando|cuando|se|si)');
/** The person, in the languages FloFi does not otherwise read too: this only decides whether FloFi's own answer replaces a refusal. */
const ANY_MINE = "my|mine|our|meus?|minhas?|nossos?|nossas?|mis?|mon|ma|mes|mein|meine|meinem|meinen|meiner|mio|mia|miei|mie|mijn", ANY_HAVE = w("ai je|j'ai|j ai|habe ich|ich habe|ho io|io ho|ho nel|ho in|heb ik|ik heb");
const ANY_QUANTITY = w('how much|how many|quant[oaie]s?|cuant[oa]s?|combien|wie ?viel|hoeveel'), ANY_HOLDING = `${PORTFOLIO}|balances?|saldos?|fund(?:s|os)|fondos|money|dinheiro|dinero|grana|capital|tokens?|coins?|cryptos?|criptos?|assets?|moedas?|monedas?|ativos?|activos?|positions?|posicoes|posicao|posiciones|debts?|dividas?|deudas?|solde|argent|portefeuille|guthaben|vermogen|geld|soldi|portafoglio|usdc|usdt|eth|btc|sol|bitcoin`;
/** Between the question word and the holding: words that only point at it ("what is THE TOTAL VALUE OF my…"), so "what happens to my tokens" is no such question. Each once: a word
 * written twice here would be tried both ways at every repetition. */
const POINTS = '(?:(?:me|us|the|a|all|of|in|is|are|total|current|full|value|worth|for|o|os|as|e|sao|do|da|dos|das|de|valor|atual|quanto|what|how|much|ok|eu|i|el|la|les|mes) )*';
const ANY_SEEN = w(`(?:what is|what are|qual|quais|cual|cuales|show|see|view|check|list|display|tell|know|mostra|mostre|mostrar|ver|veja|diz|diga|dizer|fala|consulta|consultar|confere|saber|muestra|muestrame|dime|montre|affiche|zeig|zeige|mostrami) ${POINTS}(?:(?:${ANY_MINE}) (?:\\w+ ){0,2}?(?!${WALLET})(?:${ANY_HOLDING})|(?:balances?|saldos?|portfolio|net worth|patrimonio) (?:of|in|on|d[aeo]s?|em|n[ao]s?) (?:all )?(?:${ANY_MINE}))`);
const ANY_HELD = w(`(?:what|which) (?:(?:${ASSETS}|positions?|debts?) )?(?:do|did) i (?:currently |still )?(?:have|hold|own)|o que (?:eu )?(?:tenho|possuo)|(?:quais|que) (?:${ASSETS}|posicoes) (?:eu )?(?:tenho|possuo)|que tengo`);
/**
 * The person's question about what they hold, read as loosely as is honest, for where FloFi's own report is the best answer there is: a model refused it, the interpreter could only file
 * it, or no model answers here. It needs the person and a quantity, a sight or a holding ("why can't you tell me how much I have?"), so "I need to know the ETH price" and "how do
 * approvals work for tokens" are none. Only what is certainly not a question about it is kept out: an order, an alert, a market, custody, and somebody else's wallet.
 */
export function ownFundsIntent(raw: string): PortfolioIntent | null {
  const text = asking(raw);
  if (!text || raw.length > 400 || ADDRESS.test(raw) || NAME_SERVICE.test(raw) || PRIVATE.test(text) || PERPS.test(text) || FOR_LATER.test(text) || asksYield(raw) || CUSTODY.test(text) || GUARDIAN.test(text)) return null;
  if (ORDERS.test(text.replace(everywhere(FOR_ORDER), ' ').replace(everywhere(SPENDABLE), ' ').replace(everywhere(COLLECTABLE), ' ')) || WISH.test(text) || BORROW_POWER.test(text) || PRICE_OF_DOING.test(text) || w('who|quem|quien').test(text)) return null;
  const much = ANY_QUANTITY.test(text), have = HAVE.test(text) && !HAVE_OTHER.test(text) || ANY_HAVE.test(text), strong = much && have || OWE.test(text) || HOW_RICH.test(text) || ANY_HELD.test(text) && !OTHER_THINGS.test(text);
  if (!strong && (SOMEONE_ELSE.test(text) || MARKET.test(text) || OTHER_THINGS.test(text) || WALLET_SAFETY.test(text) || !(much && w(`(?:${ANY_MINE}) (?:\\w+ ){0,2}?(?:${ANY_HOLDING})`).test(text) || ANY_SEEN.test(text)))) return null;
  const plain = withoutUnit(text), parts = partsOf(raw, plain), period = periodWritten(raw), ask = askOf(plain, parts, period) ?? 'OVERVIEW';
  return { ...served(scopeOf(ask, parts, TIMED.has(ask) ? period : null), plain, plain !== text, parts), followUp: false };
}
/** Whether a message asks about the person's own money at all: FloFi's report may answer it in a model's place. */
export const mentionsOwnFunds = (raw: string): boolean => portfolioIntent(raw) !== null || ownFundsIntent(raw) !== null;
/** A report a model asked for, held to the person's words: a model has no field for "except", "in ETH" or "last week", and must not turn them into the opposite part. */
export function fittedTo(raw: string, intent: PortfolioIntent): PortfolioIntent {
  const text = asking(raw), plain = withoutUnit(text), parts = partsOf(raw, plain), unit = plain !== text;
  const { followUp, ...scope } = intent, assets = unit ? scope.assets?.filter(asset => parts.assets?.includes(asset)) : scope.assets, { assets: _asked, ...rest } = scope; void _asked;
  const kept: PortfolioScopeAsk = assets?.length ? { ...rest, assets } : { ...rest, ...rest.ask === 'BALANCE' ? { ask: 'TOTAL' as const } : {} };
  const { amount, ...fitted } = served(kept, plain, unit, parts), same = fitted.ask === 'AVAILABLE' && fitted.assets?.length === 1 && fitted.assets[0] === scope.assets?.[0];
  // An amount is of the asset it was asked with, and of no other.
  return { ...fitted, ...amount !== undefined && same ? { amount } : {}, followUp };
}
const REFUSES = w('can not|could not|unable|not able|(?:do|does|did) not (?:currently |directly |actually )?(?:have|see|show|get|offer|provide|know)|no (?:access|tool|way|visibility|live)|not (?:available|possible|visible|supported)|nao (?:consigo|consegue|posso|tenho|da|e possivel|mostra|mostro|tem|pode|esta disponivel|vejo|ha|sei|sabe)|sem acesso|no (?:puedo|puede|tengo|es posible|veo|se)|without access|ne (?:peux|peut|vois) pas|pas acces|kann (?:\\w+ ){0,5}nicht|non (?:posso|ho accesso|vedo)');
/** What the refusal is about: the user's own ("your balance", "quanto você tem"), or balances and portfolios as such. "You cannot add tokens" refuses something else. */
const REFUSED_THING = w('(?:your|seus?|suas?|teus?|tuas?|tus?|sus?) (?:\\w+ ){0,3}?(?:balances?|portfolios?|holdings?|funds|money|positions?|wallets?|assets?|tokens?|coins?|usdc|usdt|eth|sol|btc|bitcoin|debts?|saldos?|carteiras?|patrimonio|posicoes|posicao|ativos?|moedas?|fundos?|dinheiro|dividas?|carteras?|fondos|posiciones|portafolio)'
  + '|(?:votre|vos|ton|tes|ihre?n?|deine?n?|tuo|tuoi|suo|suoi) (?:\\w+ )?(?:soldes?|portefeuilles?|avoirs|fonds|guthaben|vermogen|portfolio|wallet|saldo|portafoglio|fondi)|(?:balances?|portfolios?|holdings|saldos?|patrimonio)|how (?:much|many) (?:\\w+ )?you|what you (?:have|hold|own)|quant[oa]s? (?:\\w+ ){0,2}?(?:voce|vc)|o que voce tem|cuant[oa]s? (?:\\w+ )?(?:tienes|tiene)');
const SENT_AWAY = w('(?:check|look|open|see|view|verify|visit|confira|conferir|verifique|verificar|consulte|consultar|veja|abra|olhe|revisa|consulta)(?: \\w+){0,8} (?:wallet|carteira|cartera|explorer|explorador|etherscan|basescan|arbiscan|solscan)');
/** Whether a reply says the person's funds cannot be shown here, or sends them to look somewhere else: FloFi reads them itself, so that is never the answer. */
export function balanceRefusal(reply: string): boolean {
  const sentences = reply.slice(0, 6_000).split(/[.!?\n;]+/).map(normalizedQuestion).filter(Boolean);
  return sentences.some(sentence => REFUSES.test(sentence) && REFUSED_THING.test(sentence)) || sentences.some(sentence => SENT_AWAY.test(sentence)) && REFUSED_THING.test(normalizedQuestion(reply.slice(0, 6_000)));
}
/**
 * The report to show in place of a model's reply, or null when the reply stands. The person asked about their own funds, the model neither asked FloFi for the report nor
 * answered with one, and its words refuse what FloFi can show.
 */
export function portfolioGuard(raw: string, reply: string, thread: PortfolioThread | null = null): PortfolioIntent | null {
  return balanceRefusal(reply) ? portfolioIntent(raw, thread) ?? ownFundsIntent(raw) : null;
}
/** The pieces the yield reader (`yield-chat.ts`) shares with this one, so an asset, a network, an alert and an ordinary word are read the same way in both. */
export { CONDITION as LATER_WORDS, edits as wordEdits, partsOf as questionParts, PLAIN as PLAIN_WORDS, w as phrase };

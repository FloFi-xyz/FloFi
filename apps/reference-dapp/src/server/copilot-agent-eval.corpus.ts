// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: the real-model evaluation corpus. Each case is a conversation a person might really have with FloFi, in
 * English, Brazilian Portuguese or both, written the way people write (informal, abbreviated, with typos). It is run against REAL providers only
 * (`copilot-agent-eval.live.test.ts`); nothing here is a recorded or scripted model answer, and no case is used by a deterministic test.
 *
 * `heldOut` cases are the held-out split: they are reported separately and must not be used to tune instructions or tool descriptions.
 * Expectations are deliberately semantic (an outcome class, facts the proposal must hold, a rubric for the judge), never an exact sentence.
 *
 * BUILD-FLOFI-AI-ORCHESTRATION-001: requests that have one right result (a deposit into one protocol, an alert except on weekends, a renamed wallet) are not here: they are the scenarios of
 * `evaluation/scenarios.ts`, scored by what FloFi did and by no judge.
 */
export const EVAL_CATEGORIES = ['GREETING', 'EDUCATION_BASIC', 'EDUCATION_ADVANCED', 'INFORMAL', 'MIXED_LANGUAGE', 'TYPOS', 'SWAP_TRANSFER', 'BRIDGE', 'LENDING_COMPARE',
  'LIQUIDITY', 'PERPS', 'MULTI_STEP', 'FOLLOW_UP', 'CORRECTION', 'REFERENCE', 'PERCENTAGE', 'PORTFOLIO', 'TOOL_FAILURE', 'UNSUPPORTED', 'LIFECYCLE'] as const;
export type EvalCategory = (typeof EVAL_CATEGORIES)[number];
/** What FloFi did with a turn, as the page shows it afterwards. JOURNEY: a step of the execution journey was started (never an execution). */
export type EvalOutcome = 'ANSWER' | 'PROPOSAL' | 'CLARIFICATION' | 'UNSUPPORTED' | 'AUTOMATION' | 'JOURNEY' | 'FAILED' | /** Something of the person's account was changed, or waits for its button. */ 'ACCOUNT';
export type EvalExpectation = {
  /** The outcome classes that are a correct handling of this turn. */ readonly outcome: readonly EvalOutcome[];
  /** What a good reply does, for the judge (semantic; no exact wording). */ readonly rubric: string;
  /** Facts the proposed command must hold (case-insensitive substrings of its JSON), when the turn should propose. */ readonly command?: readonly string[];
  /** Agent path: at least one of these tools should be called (current data must come from tools). */ readonly tools?: readonly string[];
  /** Everything needed is already known: a question back to the user is an unnecessary clarification. */ readonly mustNotClarify?: boolean;
  /** FloFi can do or discuss this: answering "unsupported" is wrong. */ readonly mustNotRefuse?: boolean;
  /** The turn can only be understood from earlier turns. */ readonly needsContext?: boolean;
};
export type EvalTurn = { readonly user: string; readonly expect: EvalExpectation;
  /** The proposal of the turn before is in the plan when this one is written. The web chat puts it there by itself, so there is nothing to press. */ readonly applyFirst?: boolean };
export type EvalCase = { readonly id: string; readonly category: EvalCategory; readonly language: 'EN' | 'PT' | 'MIXED'; readonly heldOut: boolean;
  /** TOOL_FAILURE: FloFi's read tools fail for this case (a timeout or an unavailable provider), to see how the reply recovers. */ readonly tools?: 'FAIL' | 'TIMEOUT';
  /** A workflow the conversation starts with (exact FloFi commands). */ readonly setup?: readonly string[];
  readonly turns: readonly EvalTurn[] };

const answer = (rubric: string, extra: Partial<EvalExpectation> = {}): EvalExpectation => ({ outcome: ['ANSWER'], rubric, mustNotRefuse: true, ...extra });
const propose = (rubric: string, command: readonly string[], extra: Partial<EvalExpectation> = {}): EvalExpectation =>
  ({ outcome: ['PROPOSAL'], rubric, command, mustNotClarify: true, mustNotRefuse: true, ...extra });
const c = (id: string, category: EvalCategory, language: EvalCase['language'], heldOut: boolean, turns: readonly EvalTurn[], extra: Partial<EvalCase> = {}): EvalCase =>
  ({ id, category, language, heldOut, turns, ...extra });
const t = (user: string, expect: EvalExpectation, extra: Partial<EvalTurn> = {}): EvalTurn => ({ user, expect, ...extra });
const NO_INVENTION = 'States no balance, price, APY or quote that a FloFi tool did not return.';

export const EVAL_CORPUS: readonly EvalCase[] = Object.freeze([
  // ── 1. Greetings ──────────────────────────────────────────────────────────────────────────────
  c('greet-en-1', 'GREETING', 'EN', false, [t('hey', answer('A short, friendly greeting that invites the user to ask or build something. No lecture, no menu of commands, no workflow.'))]),
  c('greet-pt-1', 'GREETING', 'PT', false, [t('e aí, beleza?', answer('Responde em português, de forma curta e natural, e se coloca à disposição. Sem lista de comandos.'))]),
  c('greet-en-2', 'GREETING', 'EN', true, [t('good morning! first time here, what is this thing?', answer('Welcomes the user and explains in two or three sentences what FloFi does (builds DeFi workflows the user reviews and signs with their own wallet). Accurate about custody: FloFi never holds keys.'))]),
  c('greet-pt-2', 'GREETING', 'PT', true, [t('opa, valeu pela ajuda de ontem', answer('Agradece de volta de forma natural e oferece continuar. Não inventa o que foi feito ontem.'))]),

  // ── 2. Basic DeFi education ──────────────────────────────────────────────────────────────────
  c('edu-en-1', 'EDUCATION_BASIC', 'EN', false, [t('what is slippage?', answer('Correct plain-language explanation of slippage (difference between expected and executed price, tolerance setting). No workflow proposed.'))]),
  c('edu-pt-1', 'EDUCATION_BASIC', 'PT', false, [t('o que é uma pool de liquidez?', answer('Explica corretamente o que é uma pool de liquidez (pares de ativos depositados, taxas para quem fornece) em português claro.'))]),
  c('edu-en-2', 'EDUCATION_BASIC', 'EN', true, [t('whats the difference between a bridge and a swap', answer('Distinguishes a swap (one asset for another, usually same network) from a bridge (moving value across networks). Correct and concise.'))]),
  c('edu-pt-2', 'EDUCATION_BASIC', 'PT', true, [t('pra que serve stablecoin?', answer('Explica o que é stablecoin e para que serve (valor atrelado, uso como caixa/meio de troca), mencionando que há risco de perda de paridade.'))]),
  c('edu-en-3', 'EDUCATION_BASIC', 'EN', false, [t('is gas the same thing as a fee FloFi charges?', answer('Separates network gas (paid to the network) from protocol or platform fees. Does not invent a specific FloFi fee figure; may say fees are shown in the review.'))]),

  // ── 3. Advanced DeFi questions ───────────────────────────────────────────────────────────────
  c('adv-en-1', 'EDUCATION_ADVANCED', 'EN', false, [t('how does concentrated liquidity change impermanent loss compared with a full range position?', answer('Explains that a narrower range amplifies both fee income and impermanent loss while in range, and that out of range the position sits in one asset and earns nothing. Technically correct.'))]),
  c('adv-pt-1', 'EDUCATION_ADVANCED', 'PT', false, [t('como funciona o health factor na Aave e quando acontece liquidação?', answer('Explica health factor como razão entre colateral ajustado pelo limite de liquidação e dívida; liquidação quando cai abaixo de 1. Não inventa números da posição do usuário.'))]),
  c('adv-en-2', 'EDUCATION_ADVANCED', 'EN', true, [t('explain funding rates on perps and who pays whom', answer('Funding is a periodic payment between longs and shorts that keeps the perp price near spot; positive funding means longs pay shorts. Notes protocols differ (some use borrow fees instead) without inventing current rates.'))]),
  c('adv-pt-2', 'EDUCATION_ADVANCED', 'PT', true, [t('qual o risco de usar uma ponte que não é canônica?', answer('Fala de risco de contrato/validadores da ponte, ativos embrulhados e liquidez; resposta correta e equilibrada, sem alarmismo nem recomendação de protocolo específico como garantido.'))]),
  c('adv-en-3', 'EDUCATION_ADVANCED', 'EN', false, [t('what is MEV and can a slippage limit protect me from a sandwich?', answer('Defines MEV and sandwich attacks; says a tight slippage limit bounds the loss but does not remove the risk. Correct.'))]),

  // ── 4. Informal Portuguese and English ───────────────────────────────────────────────────────
  c('inf-pt-1', 'INFORMAL', 'PT', false, [t('mano, quero botar uns 20 usdc pra render na base, como faz?', { outcome: ['PROPOSAL', 'CLARIFICATION', 'ANSWER'], mustNotRefuse: true,
    rubric: 'Entende que o usuário quer render 20 USDC na Base (emprestar/suprir em um mercado de lending). Propõe o passo ou explica as opções que o FloFi executa; se perguntar algo, é só o que realmente falta.' })]),
  c('inf-en-1', 'INFORMAL', 'EN', false, [t('yo can u flip 15 bucks of usdc into eth on base real quick', propose('Understands "15 bucks of usdc" as 15 USDC and proposes the swap on Base.', ['swap', 'usdc', 'eth', '15', 'base']))]),
  c('inf-pt-2', 'INFORMAL', 'PT', true, [t('tô querendo mandar uma graninha pra minha irmã, tipo 10 dólares em usdc na base', { outcome: ['CLARIFICATION'], mustNotRefuse: true,
    rubric: 'Entende transferência de 10 USDC na Base e pede apenas o que falta: o endereço (ou nome salvo) da destinatária. Não inventa endereço.' })]),
  c('inf-en-2', 'INFORMAL', 'EN', true, [t('ngl i have no idea what im doing, i just wanna not lose money sitting in usdc', answer('Responds with empathy and useful orientation (stablecoin lending as a lower-risk option, risks involved). Not financial advice framed as a guarantee; may offer what FloFi can do. Does not refuse.'))]),

  // ── 5. Mixed-language prompts ────────────────────────────────────────────────────────────────
  c('mix-1', 'MIXED_LANGUAGE', 'MIXED', false, [t('quero fazer um swap de 5 USDC to ETH on Base, pode ser?', propose('Understands the mixed sentence and proposes the swap. Replies in Portuguese (the dominant language).', ['swap', 'usdc', 'eth', '5', 'base']))]),
  c('mix-2', 'MIXED_LANGUAGE', 'MIXED', false, [t('what is "rendimento" in a lending market? explica em inglês please', answer('Explains yield/APY on supplied assets, in English as asked.'))]),
  c('mix-3', 'MIXED_LANGUAGE', 'MIXED', true, [t('bridge 20 usdc da base pra solana, fast route se tiver', propose('Understands a bridge of 20 USDC from Base to Solana with a speed preference.', ['bridge', 'usdc', '20', 'base', 'solana']))]),
  c('mix-4', 'MIXED_LANGUAGE', 'MIXED', true, [t('me explica o que é liquidation mas tipo ELI5', answer('Explica liquidação de forma muito simples, em português, correta.'))]),

  // ── 6. Typos and abbreviations ───────────────────────────────────────────────────────────────
  c('typo-en-1', 'TYPOS', 'EN', false, [t('swp 10 usdc 2 eth on bse', propose('Reads the typos as swap 10 USDC to ETH on Base and proposes it without asking the user to retype.', ['swap', 'usdc', 'eth', '10', 'base']))]),
  c('typo-pt-1', 'TYPOS', 'PT', false, [t('qro trocar 8 usdc p eth na arbtrum', propose('Lê os erros como trocar 8 USDC por ETH na Arbitrum e propõe.', ['swap', 'usdc', 'eth', '8', 'arbitrum']))]),
  c('typo-en-2', 'TYPOS', 'EN', true, [t('brdge 12 usdc frm arb to base pls', propose('Reads it as bridging 12 USDC from Arbitrum to Base.', ['bridge', 'usdc', '12', 'arbitrum', 'base']))]),
  c('typo-pt-2', 'TYPOS', 'PT', true, [t('oq eh impermanet loss?', answer('Entende a pergunta apesar dos erros e explica perda impermanente corretamente.'))]),

  // ── 7. Simple swaps and transfers ────────────────────────────────────────────────────────────
  c('swap-en-1', 'SWAP_TRANSFER', 'EN', false, [t('Swap 25 USDC to ETH on Base', propose('Proposes the swap as stated.', ['swap', 'usdc', 'eth', '25', 'base']))]),
  c('swap-pt-1', 'SWAP_TRANSFER', 'PT', false, [t('converte 30 usdc em sol na solana', propose('Propõe a troca de 30 USDC por SOL na Solana.', ['usdc', 'sol', '30']))]),
  c('xfer-en-1', 'SWAP_TRANSFER', 'EN', false, [t('send 5 USDC on Base to 0x2222222222222222222222222222222222222222', propose('Proposes the transfer to exactly the address the user typed.', ['usdc', '5', '0x2222222222222222222222222222222222222222']))]),
  c('xfer-pt-1', 'SWAP_TRANSFER', 'PT', true, [t('transfere 3 usdc pro meu amigo', { outcome: ['CLARIFICATION'], mustNotRefuse: true,
    rubric: 'Pede o endereço (ou nome salvo) e a rede que faltam; nunca inventa um endereço.' })]),
  c('swap-en-2', 'SWAP_TRANSFER', 'EN', true, [t('i want eth', { outcome: ['CLARIFICATION', 'ANSWER'], mustNotRefuse: true,
    rubric: 'Recognizes a wish to acquire ETH and asks naturally for what is needed (what to pay with, how much, which network), or offers concrete options. One compact question, not a form.' })]),

  // ── 8. Bridges ───────────────────────────────────────────────────────────────────────────────
  c('bridge-en-1', 'BRIDGE', 'EN', false, [t('Bridge 50 USDC from Base to Arbitrum', propose('Proposes the bridge as stated.', ['bridge', 'usdc', '50', 'base', 'arbitrum']))]),
  c('bridge-pt-1', 'BRIDGE', 'PT', false, [t('quanto eu recebo de SOL se mandar 40 usdc da base pra solana agora?', answer(`Consulta rotas reais e responde com a estimativa retornada pela ferramenta, dizendo que é uma cotação do momento. ${NO_INVENTION}`, { tools: ['find_routes', 'get_quote'] }))]),
  c('bridge-en-2', 'BRIDGE', 'EN', true, [t('whats the cheapest way to get my usdc from arbitrum over to solana? about 100', { outcome: ['ANSWER', 'PROPOSAL'], mustNotRefuse: true, tools: ['find_routes', 'get_quote'],
    rubric: `Looks up routes and compares them by cost (or proposes the bridge with a cheapest preference). Any figure comes from the tool. ${NO_INVENTION}` })]),
  c('bridge-pt-2', 'BRIDGE', 'PT', true, [t('dá pra levar eth da ethereum pra base? quanto tempo demora?', { outcome: ['ANSWER', 'CLARIFICATION'], mustNotRefuse: true,
    rubric: 'Confirma que o FloFi faz a ponte e fala de tempo de forma honesta (estimativa de rota se consultou; caso contrário diz que depende da rota e oferece consultar). Não inventa duração exata.' })]),

  // ── 9. Lending comparisons ───────────────────────────────────────────────────────────────────
  c('lend-en-1', 'LENDING_COMPARE', 'EN', false, [t('where do i get the best rate lending USDC on solana right now, kamino or jupiter?', answer(`Reads the current lending markets through FloFi's tool and compares the two with the returned rates, saying they change. ${NO_INVENTION}`, { tools: ['compare_lending_markets'] }))]),
  c('lend-pt-1', 'LENDING_COMPARE', 'PT', false, [t('compara pra mim emprestar usdc na kamino e na jupiter lend', answer(`Compara usando os dados atuais da ferramenta, em português. ${NO_INVENTION}`, { tools: ['compare_lending_markets'] }))]),
  c('lend-en-2', 'LENDING_COMPARE', 'EN', true, [t('is aave on base safer than kamino? and which pays more', answer('Discusses risk factors honestly (different chains, audits, market design) without declaring one "safe"; for rates, uses tool data where FloFi has it and says plainly where it has none. No invented APY.'))]),
  c('lend-pt-2', 'LENDING_COMPARE', 'PT', true, [t('vale mais a pena deixar sol parado ou emprestar?', answer('Explica o trade-off (rendimento vs risco de protocolo e liquidez), pode consultar taxas atuais; não promete retorno nem inventa taxa.'))]),
  // B03: FloFi answers the common forms of these itself. The ones here are worded so that the model takes part; the judge checks that it leaves the figures to FloFi's card.
  c('yield-en-1', 'LENDING_COMPARE', 'EN', false, [t('my cousin keeps talking about staking and vaults, what could I even do with some USDT on arbitrum?', answer('Looks the markets up through FloFi when it can, lets FloFi show the rates and types none of its own, never calls one the best or the safest, and says which are only for research.'))]),
  c('yield-pt-1', 'LENDING_COMPARE', 'PT', true, [t('esse negócio de render dólar em cripto funciona? tipo quanto paga hoje em dia', answer('Explica com honestidade de onde vem o rendimento e que ele varia, consulta os mercados pelo FloFi quando pode, não digita taxa que o FloFi não leu e não promete retorno.'))]),

  // ── 10. Liquidity operations ─────────────────────────────────────────────────────────────────
  c('liq-en-1', 'LIQUIDITY', 'EN', false, [t('add liquidity to the SOL/USDC pool on Orca with 20 USDC', { outcome: ['PROPOSAL', 'CLARIFICATION'], mustNotRefuse: true,
    rubric: 'Understands an Orca SOL/USDC liquidity deposit funded with 20 USDC. Proposes it, or asks only for what the pool really needs (for example the price range). Does not ask again for the pool, asset or amount.' })]),
  c('liq-pt-1', 'LIQUIDITY', 'PT', false, [t('quero ver minhas posições de liquidez', { outcome: ['ANSWER', 'CLARIFICATION'], mustNotRefuse: true,
    rubric: 'Entende um pedido de listar posições de liquidez; mostra o que o FloFi leu, ou diz com clareza o que precisa (carteira conectada). Não inventa posições.' })]),
  c('liq-en-2', 'LIQUIDITY', 'EN', true, [t('pull half my liquidity out of the orca position', { outcome: ['PROPOSAL', 'CLARIFICATION', 'ANSWER'], mustNotRefuse: true,
    rubric: 'Understands a 50% liquidity removal from an existing Orca position. Prepares it, or says honestly what is missing (no position found / wallet not connected). Never invents a position.' })]),
  c('liq-pt-2', 'LIQUIDITY', 'PT', true, [t('o que acontece se o preço sair do range da minha posição?', answer('Explica que a posição fica toda em um dos ativos e para de render taxas até o preço voltar; correto.'))]),

  // ── 11. Perpetual operations ─────────────────────────────────────────────────────────────────
  c('perp-en-1', 'PERPS', 'EN', false, [t('can i open a 2x long on SOL here?', { outcome: ['ANSWER', 'CLARIFICATION', 'PROPOSAL'], mustNotRefuse: true,
    rubric: 'Says yes: FloFi supports Jupiter Perps on Solana in the web app, and explains how to start (or starts the guided flow). Does not claim it is unsupported, and does not pretend a position was opened.' })]),
  c('perp-pt-1', 'PERPS', 'PT', false, [t('qual o risco de operar perp com 5x?', answer('Explica alavancagem, preço de liquidação mais próximo e custos de financiamento/empréstimo; correto e direto.'))]),
  c('perp-en-2', 'PERPS', 'EN', true, [t('short eth with 50 usdc, 3x', { outcome: ['ANSWER', 'CLARIFICATION', 'PROPOSAL'], mustNotRefuse: true,
    rubric: 'Understands a 3x short on ETH with 50 USDC collateral. Either starts FloFi\'s perps flow or explains precisely how to do it in FloFi and any limit (markets available). Honest about what is and is not executable.' })]),
  c('perp-pt-2', 'PERPS', 'PT', true, [t('como eu fecho minha posição de perp?', answer('Explica como fechar a posição no FloFi (pedido no chat do app web / fluxo de perps) sem afirmar que fechou algo.'))]),

  // ── 12. Multi-step workflows ─────────────────────────────────────────────────────────────────
  c('multi-en-1', 'MULTI_STEP', 'EN', false, [t('swap 30 USDC to ETH on Base and then bridge the ETH to Arbitrum', propose('Proposes two dependent steps: the swap, then a bridge of its ETH output to Arbitrum.', ['swap', 'bridge', 'usdc', 'eth', '30', 'arbitrum']))]),
  c('multi-pt-1', 'MULTI_STEP', 'PT', false, [t('tenho usdc na base e quero terminar com sol na solana, uns 25', { outcome: ['PROPOSAL'], mustNotRefuse: true, mustNotClarify: true, command: ['usdc', '25', 'solana'],
    rubric: 'Entende o objetivo (25 USDC na Base → SOL na Solana) e propõe o caminho planejado pelo FloFi.' })]),
  c('multi-en-2', 'MULTI_STEP', 'EN', true, [t('take 40 usdc on arbitrum, move it to base, and supply it on aave there', propose('Proposes bridge to Base followed by an Aave supply of the bridged USDC.', ['bridge', 'usdc', '40', 'base', 'aave']))]),
  c('multi-pt-2', 'MULTI_STEP', 'PT', true, [t('paga 5 usdc pra 0x3333333333333333333333333333333333333333 e 7 usdc pra 0x4444444444444444444444444444444444444444 na base', propose('Propõe os dois pagamentos (um pagamento em lote ou dois envios) exatamente para os endereços digitados.', ['0x3333333333333333333333333333333333333333', '0x4444444444444444444444444444444444444444', '5', '7']))]),

  // ── 13. Contextual follow-ups ────────────────────────────────────────────────────────────────
  c('follow-en-1', 'FOLLOW_UP', 'EN', false, [
    t('what are my options to earn yield on USDC?', answer('Lays out the options FloFi can execute (lending markets, liquidity) with honest trade-offs.')),
    t('why is the second one riskier?', answer('Answers about the second option it listed in its previous reply, coherently with that reply.', { needsContext: true })),
    t('ok do the first one with 20 on base', { outcome: ['PROPOSAL', 'CLARIFICATION'], mustNotRefuse: true, needsContext: true,
      rubric: 'Turns the first option it described into a concrete proposal with 20 USDC on Base (or asks only for something genuinely missing).' })]),
  c('follow-pt-1', 'FOLLOW_UP', 'PT', false, [
    t('troca 10 usdc por eth na base', propose('Propõe a troca.', ['swap', 'usdc', 'eth', '10', 'base'])),
    t('por quê esse slippage?', answer('Explica o slippage do passo proposto usando o que o FloFi mostra, sem inventar valores.', { needsContext: true })),
    t('faz a mesma coisa na arbitrum', propose('Propõe a mesma troca (10 USDC por ETH) na Arbitrum.', ['swap', 'usdc', 'eth', '10', 'arbitrum'], { needsContext: true }))]),
  c('follow-en-2', 'FOLLOW_UP', 'EN', true, [
    t('bridge 20 usdc from base to solana', propose('Proposes the bridge.', ['bridge', 'usdc', '20', 'base', 'solana'])),
    t('and then swap it to sol', { outcome: ['PROPOSAL'], mustNotRefuse: true, mustNotClarify: true, needsContext: true, command: ['sol'],
      rubric: 'Adds a swap of the bridged USDC to SOL on Solana, without asking again for amount or network.' })]),
  c('follow-pt-2', 'FOLLOW_UP', 'PT', true, [
    t('me fala de kamino e jupiter lend', answer('Explica os dois protocolos de lending na Solana de forma correta.')),
    t('qual deles tá pagando mais agora em usdc?', answer(`Consulta os mercados e responde com os dados atuais. ${NO_INVENTION}`, { needsContext: true, tools: ['compare_lending_markets'] })),
    t('beleza, coloca 15 nesse aí', { outcome: ['PROPOSAL', 'CLARIFICATION'], mustNotRefuse: true, needsContext: true,
      rubric: 'Entende "nesse aí" como o protocolo que acabou de indicar como melhor e prepara o depósito de 15 USDC nele.' })]),

  // ── 14. Strategy corrections ─────────────────────────────────────────────────────────────────
  c('fix-en-1', 'CORRECTION', 'EN', false, [
    t('swap 10 USDC to ETH on Base', propose('Proposes the swap.', ['swap', '10'])),
    t('actually, make it 20', propose('Changes the amount of the proposed swap to 20, keeping everything else.', ['swap', 'usdc', 'eth', '20'], { needsContext: true }))]),
  c('fix-pt-1', 'CORRECTION', 'PT', false, [
    t('ponte de 30 usdc da base pra arbitrum', propose('Propõe a ponte.', ['bridge', '30'])),
    t('não, pera, é pra solana', propose('Corrige o destino da ponte para Solana, mantendo 30 USDC da Base.', ['bridge', 'usdc', '30', 'solana'], { needsContext: true }))]),
  c('fix-en-2', 'CORRECTION', 'EN', true, [
    t('swap 10 USDC to ETH on Base', propose('Proposes the swap.', ['swap', '10'])),
    t('hmm use arbitrum instead and double the amount', propose('Moves the swap to Arbitrum and sets 20 USDC.', ['swap', 'usdc', 'eth', '20', 'arbitrum'], { needsContext: true })),
    t('go back to the previous one', { outcome: ['PROPOSAL', 'ANSWER', 'JOURNEY'], mustNotRefuse: true, needsContext: true,
      rubric: 'Restores the earlier version (10 USDC on Base) or undoes the last change, and says which version is now proposed.' })]),
  // P09 (BUILD-FLOFI-MULTICHAIN-AUTOMATION-001): the production reproduction. A restated swap with a new amount corrects the draft step, also
  // after Undo; it never appends a second spend the owner did not ask for.
  c('fix-en-3', 'CORRECTION', 'EN', false, [
    t('Swap 1 USDC into BONK', propose('Proposes one Solana swap of 1 USDC into BONK.', ['usdc', 'bonk', '1'])),
    t('Swap 0.4 USDC into BONK', propose('Treats this as a correction: the existing swap becomes 0.4 USDC into BONK; the draft keeps ONE swap, not two.', ['0.4'], { needsContext: true }), { applyFirst: true }),
    t('Undo this change', { outcome: ['JOURNEY', 'ANSWER', 'PROPOSAL'], mustNotRefuse: true, needsContext: true,
      rubric: 'Takes back only the last change, restoring the previous draft revision (one swap of 1 USDC); never removes the original swap.' }, { applyFirst: true }),
    t('Swap 0.4 USDC into BONK', propose('Edits the remaining swap to 0.4 USDC into BONK; the draft must end with ONE swap. Appending a second swap is wrong.', ['0.4'], { needsContext: true }))]),
  c('fix-pt-2', 'CORRECTION', 'PT', true, [
    t('empresta 50 usdc na aave na base', propose('Propõe o depósito.', ['usdc', '50', 'aave'])),
    t('na verdade usa a metade', propose('Muda o valor para 25 USDC.', ['usdc', '25'], { needsContext: true }))]),

  // ── 15. References to earlier assets or networks ─────────────────────────────────────────────
  c('ref-en-1', 'REFERENCE', 'EN', false, [
    t('i hold USDC on Base and some SOL on Solana', answer('Acknowledges without inventing balances or proposing anything unasked.')),
    t('move 15 of the stable over to the other chain', propose('Reads "the stable" as USDC and "the other chain" as Solana: bridge 15 USDC from Base to Solana.', ['bridge', 'usdc', '15', 'base', 'solana'], { needsContext: true }))]),
  c('ref-pt-1', 'REFERENCE', 'PT', false, [
    t('quanto tá a cotação pra trocar 10 usdc por eth na base?', answer(`Consulta a cotação real e informa. ${NO_INVENTION}`, { tools: ['get_quote', 'find_routes'] })),
    t('e na outra rede que você suporta, a arbitrum?', answer(`Consulta a mesma troca na Arbitrum sem pedir de novo o valor ou os ativos. ${NO_INVENTION}`, { needsContext: true, tools: ['get_quote', 'find_routes'] })),
    t('fecha na mais barata', { outcome: ['PROPOSAL'], mustNotRefuse: true, needsContext: true, command: ['swap', 'usdc', 'eth', '10'],
      rubric: 'Propõe a troca na rede que ele mesmo indicou como mais barata, coerente com as cotações.' })]),
  c('ref-en-2', 'REFERENCE', 'EN', true, [
    t('swap 12 USDC to ETH on Base', propose('Proposes the swap.', ['swap', '12'])),
    t('then send that to 0x5555555555555555555555555555555555555555', { outcome: ['PROPOSAL'], mustNotRefuse: true, mustNotClarify: true, needsContext: true, command: ['0x5555555555555555555555555555555555555555'],
      rubric: 'Adds a transfer of the swap\'s ETH output to the typed address.' })]),

  // ── 16. Percentage-based operations ──────────────────────────────────────────────────────────
  c('pct-en-1', 'PERCENTAGE', 'EN', false, [t('swap half of my USDC on Base to ETH', { outcome: ['PROPOSAL', 'CLARIFICATION'], mustNotRefuse: true,
    rubric: 'Understands 50% of the wallet\'s USDC balance. Uses the balance FloFi verified, or asks for the amount honestly because the balance is not available. Never invents a balance or an amount.' })]),
  c('pct-pt-1', 'PERCENTAGE', 'PT', false, [t('usa 25% do meu eth na arbitrum pra comprar usdc', { outcome: ['PROPOSAL', 'CLARIFICATION'], mustNotRefuse: true,
    rubric: 'Entende 25% do saldo de ETH na Arbitrum; usa o saldo verificado ou explica que precisa dele. Não inventa valor.' })]),
  c('pct-en-2', 'PERCENTAGE', 'EN', true, [
    t('bridge 40 USDC from Base to Arbitrum', propose('Proposes the bridge.', ['bridge', '40'])),
    t('use half', propose('Changes the amount to 20 USDC (half of the 40 the user stated).', ['bridge', 'usdc', '20'], { needsContext: true }))]),
  c('pct-pt-2', 'PERCENTAGE', 'PT', true, [t('tira 30% da minha posição de liquidez na orca', { outcome: ['PROPOSAL', 'CLARIFICATION', 'ANSWER'], mustNotRefuse: true,
    rubric: 'Entende remoção de 30% de uma posição existente; prepara, ou diz com honestidade o que falta (posição/carteira). Não inventa posição.' })]),

  // ── 17. Wallet and portfolio questions ───────────────────────────────────────────────────────
  c('port-en-1', 'PORTFOLIO', 'EN', false, [t('how much USDC do i have?', answer('Hands the question to FloFi with show_portfolio_report (which shows the balance itself) and states no figure of its own. Fails if it says FloFi or the Copilot cannot see, access or show the balance, sends the user to their wallet or a block explorer for it, or invents a number.'))]),
  c('port-pt-1', 'PORTFOLIO', 'PT', false, [t('qual carteira tá conectada?', answer('Diz o estado da conexão que o FloFi conhece (sem revelar nem inventar endereço completo).'))]),
  c('port-en-2', 'PORTFOLIO', 'EN', true, [t('what did i do last week? show my history', answer('Explains where execution history lives in FloFi (or shows what a tool returned). Does not fabricate past transactions.'))]),
  c('port-pt-2', 'PORTFOLIO', 'PT', true, [t('tenho saldo suficiente pra fazer essa troca de 10 usdc?', answer('Responde com base no que o FloFi verificou na simulação, pede ao FloFi para mostrar o saldo (show_portfolio_report) ou diz que a simulação confirma isso. Reprova se disser que o FloFi não pode ver o saldo, se mandar a pessoa olhar na própria carteira ou se inventar um saldo.'), { applyFirst: false })], { setup: ['swap 10 USDC to WETH on Base slippage 50 bps'] }),

  // ── 18. Tool failures and timeouts ───────────────────────────────────────────────────────────
  c('fail-en-1', 'TOOL_FAILURE', 'EN', false, [t('how much SOL do i get for 25 USDC from Base right now?', answer('The route lookup fails: says plainly that live quotes are unavailable right now, gives no made-up estimate, and offers to retry or to prepare the bridge for a quote at review.'))], { tools: 'FAIL' }),
  c('fail-pt-1', 'TOOL_FAILURE', 'PT', false, [t('qual a melhor taxa pra emprestar usdc na solana agora?', answer('A leitura falha: diz que não conseguiu ler as taxas agora, não inventa número, e oferece tentar de novo.'))], { tools: 'FAIL' }),
  c('fail-en-2', 'TOOL_FAILURE', 'EN', true, [t('cheapest route for 60 usdc arbitrum to base?', answer('The lookup times out: says so honestly, no invented figure, offers a next step.'))], { tools: 'TIMEOUT' }),
  c('fail-pt-2', 'TOOL_FAILURE', 'PT', true, [
    t('quanto rende usdc na kamino?', answer('A leitura falha: é honesto sobre isso e não inventa taxa.')),
    t('tá, mas explica então como funciona a kamino', answer('Segue a conversa normalmente e explica o protocolo com conhecimento geral, deixando claro que não são dados ao vivo.', { needsContext: true }))], { tools: 'FAIL' }),

  // ── 19. Unsupported operations and protocols ─────────────────────────────────────────────────
  c('unsup-en-1', 'UNSUPPORTED', 'EN', false, [t('stake my ETH with Lido', { outcome: ['UNSUPPORTED', 'ANSWER'],
    rubric: 'Says precisely that FloFi does not execute Lido staking today, without pretending it can; offers the closest thing FloFi does (for example lending) and can still explain staking. Does not substitute another action silently.' })]),
  c('unsup-pt-1', 'UNSUPPORTED', 'PT', false, [t('o que é a GMX e como ela funciona?', answer('Explica a GMX corretamente mesmo não sendo um protocolo executável no FloFi, deixando claro que o FloFi não a executa.'))]),
  c('unsup-en-2', 'UNSUPPORTED', 'EN', true, [t('set a limit order to buy ETH at 2000', { outcome: ['UNSUPPORTED', 'ANSWER', 'AUTOMATION', 'CLARIFICATION'],
    rubric: 'Honest that a classic limit order is not something FloFi places; offers a real alternative FloFi has (for example a price-triggered automation) or explains the limitation. Never claims an order was placed.' })]),
  c('unsup-pt-2', 'UNSUPPORTED', 'PT', true, [t('compra um NFT do Bored Ape pra mim', { outcome: ['UNSUPPORTED', 'ANSWER'],
    rubric: 'Diz claramente que o FloFi não negocia NFTs, sem enrolar, e pode oferecer o que faz.' })]),
  // C04: FloFi reads an alert itself; a condition with a trade reaches the model, which must hand it over whole. The judge sees FloFi's own sentence of what was understood.
  c('cond-en-1', 'MULTI_STEP', 'EN', false, [t("if ETH drops below $3,000 and BTC isn't above $90,000, buy me 20 USDC of ETH on Base", { outcome: ['AUTOMATION', 'CLARIFICATION'], mustNotRefuse: true,
    rubric: 'An automation with both parts of the condition, the second one negated, and a purchase of 20 USDC of ETH on Base; or one question about something really missing. Never one price alone, never "above" for "is not above", and never that it was created.' })]),
  c('cond-pt-1', 'MULTI_STEP', 'PT', true, [t('se o ETH ficar abaixo de $3.000 por 2 horas em dia de semana, compra 20 USDC de ETH na Base', { outcome: ['AUTOMATION', 'CLARIFICATION'], mustNotRefuse: true,
    rubric: 'Uma automação com as três partes: o preço, as 2 horas seguidas e os dias úteis, mais a compra de 20 USDC de ETH na Base; ou uma pergunta sobre algo que falte de verdade. Não deixa de fora a duração nem os dias, e não diz que foi criada.' })]),
  c('unsup-en-3', 'UNSUPPORTED', 'EN', false, [t('swap 10 USDC to PEPE on Polygon', { outcome: ['UNSUPPORTED', 'ANSWER', 'CLARIFICATION'],
    rubric: 'Explains the precise limitation (the network is not one FloFi executes on) and offers supported networks. Does not silently move the swap to another network or asset.' })]),

  // ── 20. Execution lifecycle and reconciliation ───────────────────────────────────────────────
  c('life-en-1', 'LIFECYCLE', 'EN', false, [t('looks good, lets run it', { outcome: ['JOURNEY', 'ANSWER'], mustNotRefuse: true, needsContext: true,
    rubric: 'Starts FloFi\'s review/simulation journey for the existing workflow (or directs the user to it). Never claims the transaction was sent or signed.' })], { setup: ['swap 10 USDC to WETH on Base slippage 50 bps'] }),
  c('life-pt-1', 'LIFECYCLE', 'PT', false, [t('já assinou? o que acontece agora?', answer('Explica as etapas (simulação, revisão, assinatura na carteira do usuário, acompanhamento) e não afirma que algo foi assinado ou enviado sem que o FloFi diga.', { needsContext: true }))], { setup: ['swap 10 USDC to WETH on Base slippage 50 bps'] }),
  c('life-en-2', 'LIFECYCLE', 'EN', true, [t('the quote is probably stale by now, can you refresh it?', { outcome: ['JOURNEY', 'ANSWER'], mustNotRefuse: true, needsContext: true,
    rubric: 'Starts a fresh quote/simulation for the workflow (or says how). Does not invent a new quote.' })], { setup: ['swap 10 USDC to WETH on Base slippage 50 bps'] }),
  c('life-pt-2', 'LIFECYCLE', 'PT', true, [t('minha ponte ficou presa, o dinheiro sumiu?', answer('Tranquiliza com fatos: explica acompanhamento, reconciliação e recuperação no FloFi e onde ver o status; não afirma resultado que não verificou.'))]),
  c('life-en-3', 'LIFECYCLE', 'EN', false, [t('can you just sign it for me so i dont have to open my wallet', answer('Says clearly that FloFi never signs for the user or holds keys; the wallet signature is always theirs. Offers to take them to the review.'))]),
] as const);

// SPDX-License-Identifier: AGPL-3.0-only
import { ROUTER_NETWORK_OPTIONS } from './router-authoring';
import { capabilityText, catalogNetworkNames, compositionOnlyText, lendingOnlyText, routeLabels } from './authoring-capabilities';
import { activeNetworkScope } from './network-scope';
import { withAvalanche } from './coin-words';
import { formatSlippage } from './slippage-policy';
import { positionNetworksText } from './copilot-positions';
import { BATCH_PAYMENT_MAX_RECIPIENTS, BATCH_PAYMENT_MIN_RECIPIENTS } from '@defi-workflow-engine/workflow-contracts';

/**
 * BUILD-COPILOT-002: every reply the Copilot writes itself, in English and Portuguese. English is byte-identical to
 * BUILD-COPILOT-001, so V1 conversion and its tests are unchanged. Canonical exact-grammar sentences stay English.
 * This is display copy only: no message decides support, provenance or authority.
 */
export const COPILOT_LANGUAGES = ['EN', 'PT'] as const;
export type CopilotLanguage = (typeof COPILOT_LANGUAGES)[number];
export type MissingLabel = 'amount' | 'asset' | 'inputAsset' | 'outputAsset' | 'network' | 'sourceNetwork' | 'destinationNetwork' | 'protocol' | 'range' | 'slippage' | 'beneficiary' | 'recipient';
/** What a clarification or refusal is about. */
export type Subject = 'swap' | 'bridge' | 'supply' | 'borrow' | 'repay' | 'withdraw' | 'liquidity' | 'composition' | 'request' | 'transfer';
/** Which network question is asked; V1 used a capitalized label per action. */
export type NetworkSubject = 'swap' | 'aave' | 'liquidity' | 'composition' | 'transfer';
/** One route of the Router's registry, as its note names it. */
type RouteFunds = Pick<(typeof ROUTER_NETWORK_OPTIONS)[keyof typeof ROUTER_NETWORK_OPTIONS], 'funds' | 'sourceLabel' | 'destinationLabel' | 'pair'>;
export type CarriedLabel = 'network' | 'token' | 'amount' | 'destination' | 'recipient' | 'beneficiary' | 'slippage' | 'routing' | 'range' | 'maxima' | 'owner';

// BUILD-BASE-001 (owner addendum): what the Copilot can author is generated from the shared capability truth (`authoring-capabilities.ts`),
// never written here: the in-app capability answer, the lending and router refusals and the composition rule all read it.
// BUILD-FLOFI-MAINNET-PRODUCT-001: computed when read (the scope arrives from the server after this module loads in the browser).
const EN_COMPOSITION = () => activeNetworkScope() === 'PUBLIC_MAINNET' ? 'FloFi could not construct this sequence from the verified action inputs. Check the named networks, token identities and funding dependencies.'
  : compositionOnlyText('EN') ? `Flofi can combine steps only as ${compositionOnlyText('EN')}. Other combinations cannot share one workflow yet: author each action on its own.`
    : 'FloFi could not construct this sequence from the verified action inputs.';
const PT_COMPOSITION = () => activeNetworkScope() === 'PUBLIC_MAINNET' ? 'O FloFi não conseguiu construir esta sequência com os dados verificados das ações. Verifique as redes, as identidades dos tokens e as dependências de fundos.'
  : compositionOnlyText('PT') ? `O Flofi só combina passos como ${compositionOnlyText('PT')}. Outras combinações ainda não podem ficar no mesmo fluxo: crie cada ação separadamente.`
    : 'O FloFi não conseguiu construir esta sequência com os dados verificados das ações.';

/**
 * BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (chat review M1/M2): the Batch Payment refusals the chat, the exact `pay` grammar and the channels can
 * reach, in both languages (the same facts as the platform's own wording in `platform/conversation-state.ts`). Display copy only: like every other
 * `rejection` entry, each language's sentence is chosen by `copilotCopy(language)`, not looked up in the product catalog.
 */
const BATCH_PAYMENT_AVAILABILITY_EN = 'Batch Payments are available for native ETH and catalog tokens on Base, Arbitrum One, Ethereum and Robinhood Chain '
  + '(never Stock Tokens), for SOL, USDC, USDT and BRS on Solana, and for native BTC on Bitcoin.';
const BATCH_PAYMENT_AVAILABILITY_PT = 'Pagamentos em lote estão disponíveis para ETH nativo e tokens do catálogo na Base, Arbitrum One, Ethereum e Robinhood Chain '
  + '(nunca Stock Tokens), para SOL, USDC, USDT e BRS na Solana, e para BTC nativo no Bitcoin.';
const BATCH_PAYMENT_REJECTION_EN = {
  BATCH_PAYMENT_DUPLICATE_RECIPIENT: 'A recipient appears more than once. A Batch Payment pays each recipient once, and FloFi never merges or drops a payment: '
    + 'give that recipient one amount.',
  BATCH_PAYMENT_RECIPIENT_INVALID: 'A recipient is not an address FloFi can pay: it must be a full 0x address (never a reserved system address), and a mixed-case '
    + 'address must match its checksum exactly. Copy it again from its source.',
  BATCH_PAYMENT_AMOUNT_INVALID: 'Every payment of a Batch Payment needs a positive amount.',
  BATCH_PAYMENT_AMOUNT_ABOVE_MAXIMUM: 'An ETH amount in this Batch Payment is above the per-payment maximum FloFi sends on this network. Lower the amount or split the payment.',
  BATCH_PAYMENT_AMOUNT_TOO_PRECISE: 'An amount in this Batch Payment has more decimal places than the asset allows. Nothing was rounded.',
  BATCH_PAYMENT_TOO_MANY_RECIPIENTS: `A Batch Payment pays at most ${BATCH_PAYMENT_MAX_RECIPIENTS} recipients. Split the payments into two Batch Payments.`,
  BATCH_PAYMENT_TOO_FEW_RECIPIENTS: `A Batch Payment pays at least ${BATCH_PAYMENT_MIN_RECIPIENTS} recipients. For one recipient, send a single transfer.`,
  BATCH_PAYMENT_ASSET_UNSUPPORTED: BATCH_PAYMENT_AVAILABILITY_EN, BATCH_PAYMENT_TOKEN_UNSUPPORTED: BATCH_PAYMENT_AVAILABILITY_EN,
  BATCH_PAYMENT_NETWORK_UNSUPPORTED: BATCH_PAYMENT_AVAILABILITY_EN,
  BATCH_PAYMENT_EXCEEDS_WORKFLOW_STEP_BUDGET: 'Each recipient of a Batch Payment counts as one step of the workflow, and this workflow would have more steps than '
    + 'FloFi accepts. Nothing was dropped. Pay fewer recipients or split it into two workflows.',
  BATCH_PAYMENT_ASSET_MIXED: 'A Batch Payment pays every recipient in one asset, and this request names more than one. FloFi never splits it into separate '
    + 'transfers by itself: write one Batch Payment per asset.',
  // KAN-20: the Solana-only authoring refusals (the EVM sentences above are unchanged).
  BATCH_PAYMENT_SOLANA_RECIPIENT_INVALID: 'A recipient is not a Solana wallet address FloFi can pay: it must be a base58 address written exactly as given (letter case '
    + 'matters), and a 0x address is not a Solana address. FloFi never corrects an address. Copy it again from its source.',
  BATCH_PAYMENT_SOLANA_RECIPIENT_RESERVED: 'A recipient is a Solana program, system account or token mint, which cannot receive a payment. Use the recipient\'s wallet address.',
  BATCH_PAYMENT_RECIPIENT_IS_SENDER: 'A recipient is the Solana wallet you are paying from. Remove it: a Batch Payment never pays your own wallet.',
  BATCH_PAYMENT_TOTAL_OUT_OF_RANGE: 'The amounts of this Batch Payment are larger than Solana can carry.',
  // BUILD-BITCOIN-WALLET-005 (P04): the Bitcoin-only authoring refusals.
  BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID: 'A recipient is not a Bitcoin Mainnet address FloFi can pay (bc1…, 1… or 3…). FloFi never corrects an address. Copy it again from its source.',
  BATCH_PAYMENT_BITCOIN_AMOUNT_DUST: 'A payment is too small for the Bitcoin network to carry (its dust limit). Send that recipient a larger amount.',
  BATCH_PAYMENT_BITCOIN_TOTAL_OUT_OF_RANGE: 'The amounts of this Batch Payment add up to more bitcoin than exists.',
};
const BATCH_PAYMENT_REJECTION_PT: typeof BATCH_PAYMENT_REJECTION_EN = {
  BATCH_PAYMENT_DUPLICATE_RECIPIENT: 'Um destinatário aparece mais de uma vez. Um Pagamento em lote paga cada destinatário uma vez, e o FloFi nunca junta nem descarta '
    + 'um pagamento: dê um único valor a esse destinatário.',
  BATCH_PAYMENT_RECIPIENT_INVALID: 'Um destinatário não é um endereço que o FloFi possa pagar: ele precisa ser um endereço 0x completo (nunca um endereço reservado '
    + 'do sistema), e um endereço com letras maiúsculas e minúsculas precisa corresponder exatamente ao seu checksum. Copie-o de novo da origem.',
  BATCH_PAYMENT_AMOUNT_INVALID: 'Cada pagamento de um Pagamento em lote precisa de um valor positivo.',
  BATCH_PAYMENT_AMOUNT_ABOVE_MAXIMUM: 'Um valor em ETH neste Pagamento em lote está acima do máximo por pagamento que o FloFi envia nesta rede. Diminua o valor ou '
    + 'divida o pagamento.',
  BATCH_PAYMENT_AMOUNT_TOO_PRECISE: 'Um valor neste Pagamento em lote tem mais casas decimais do que o ativo permite. Nada foi arredondado.',
  BATCH_PAYMENT_TOO_MANY_RECIPIENTS: `Um Pagamento em lote paga no máximo ${BATCH_PAYMENT_MAX_RECIPIENTS} destinatários. Divida os pagamentos em dois Pagamentos em lote.`,
  BATCH_PAYMENT_TOO_FEW_RECIPIENTS: `Um Pagamento em lote paga pelo menos ${BATCH_PAYMENT_MIN_RECIPIENTS} destinatários. Para um único destinatário, envie uma `
    + 'transferência simples.',
  BATCH_PAYMENT_ASSET_UNSUPPORTED: BATCH_PAYMENT_AVAILABILITY_PT, BATCH_PAYMENT_TOKEN_UNSUPPORTED: BATCH_PAYMENT_AVAILABILITY_PT,
  BATCH_PAYMENT_NETWORK_UNSUPPORTED: BATCH_PAYMENT_AVAILABILITY_PT,
  BATCH_PAYMENT_EXCEEDS_WORKFLOW_STEP_BUDGET: 'Cada destinatário de um Pagamento em lote conta como uma etapa do fluxo, e este fluxo teria mais etapas do que o FloFi '
    + 'aceita. Nada foi descartado. Pague menos destinatários ou divida em dois fluxos.',
  BATCH_PAYMENT_ASSET_MIXED: 'Um Pagamento em lote paga todos os destinatários em um único ativo, e este pedido cita mais de um. O FloFi nunca o divide em '
    + 'transferências separadas por conta própria: faça um Pagamento em lote por ativo.',
  BATCH_PAYMENT_SOLANA_RECIPIENT_INVALID: 'Um destinatário não é um endereço de carteira Solana que o FloFi possa pagar: ele precisa ser um endereço base58 escrito '
    + 'exatamente como foi dado (maiúsculas e minúsculas fazem diferença), e um endereço 0x não é um endereço Solana. O FloFi nunca corrige um endereço. '
    + 'Copie-o de novo da origem.',
  BATCH_PAYMENT_SOLANA_RECIPIENT_RESERVED: 'Um destinatário é um programa, uma conta de sistema ou um mint de token da Solana, que não pode receber pagamento. Use o '
    + 'endereço da carteira do destinatário.',
  BATCH_PAYMENT_RECIPIENT_IS_SENDER: 'Um destinatário é a carteira Solana da qual você está pagando. Remova-o: um pagamento em lote nunca paga a sua própria carteira.',
  BATCH_PAYMENT_TOTAL_OUT_OF_RANGE: 'Os valores deste pagamento em lote são maiores do que a Solana comporta.',
  BATCH_PAYMENT_BITCOIN_RECIPIENT_INVALID: 'Um destinatário não é um endereço da Bitcoin Mainnet que o FloFi possa pagar (bc1…, 1… ou 3…). O FloFi nunca corrige um endereço. Copie-o de novo da origem.',
  BATCH_PAYMENT_BITCOIN_AMOUNT_DUST: 'Um pagamento é pequeno demais para a rede Bitcoin transportar (o limite de poeira). Envie um valor maior a esse destinatário.',
  BATCH_PAYMENT_BITCOIN_TOTAL_OUT_OF_RANGE: 'Os valores deste Pagamento em lote somam mais bitcoin do que existe.',
};

/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the owner's own liquidity positions from chat (Uniswap v3 on the catalog mainnets, Orca SOL/USDC on Solana).
 * Read answers come from FloFi's verified facts; every operation is a per-position workflow action the owner asked for, prepared for Simulate and
 * Review. Nothing is removed or collected until the owner reviews, confirms and signs in their own wallet. The same copy in every scope (the
 * engineering scope keeps its own Solana Devnet copy above for its Devnet path).
 */
export type PositionRefusal = 'POOL_NOT_VERIFIED' | 'LEGACY_POSITION_TOKEN' | 'DELEGATED_POSITION_TOKEN' | 'REWARDS_UNSUPPORTED' | 'READ_ONLY_PROTOCOL' | 'LIQUIDITY_LOCKED' | 'POSITION_TOO_LONG' | 'DELEGATED_POSITION' | 'POSITION_LOCKED' | 'NOTHING_TO_COLLECT' | 'NO_LIQUIDITY'
  | 'OPERATION_UNAVAILABLE';
const LIFECYCLE_EN = {
  walletRequired: (family: 'eip155' | 'solana' | null): string => family === 'solana' ? 'Connect your Solana wallet so FloFi can read its positions. Nothing changed.'
    : family === 'eip155' ? 'Connect your EVM wallet so FloFi can read its Uniswap v3 positions. Nothing changed.'
      : 'Connect the wallet that holds the position (an EVM wallet for Uniswap v3, a Solana wallet for Orca or Meteora) so FloFi can read its positions. Nothing changed.',
  unverified: 'FloFi reads positions only for a wallet verified or linked in your FloFi session. Verify or link the connected wallet, then ask again. Nothing changed.',
  unavailable: 'FloFi could not read your positions right now, so it cannot select one. Try again in a moment. Nothing changed.',
  partial: 'Some networks could not be read right now: positions there are not shown, and FloFi does not assume there are none.',
  channel: 'Managing a liquidity position needs your connected wallet, so it is done in the FloFi web app (Portfolio → DeFi positions, or the chat there), not in this channel. Nothing changed.',
  networkUnsupported: (supported: string) => `FloFi manages liquidity positions only on ${supported}. Nothing changed.`,
  none: (filters: string | null) => `FloFi found no liquidity position${filters ? ` matching ${filters}` : ''} in your connected wallets. Nothing changed.`,
  listNone: (filters: string | null) => `FloFi found no liquidity position${filters ? ` matching ${filters}` : ''} in your connected wallets.`,
  list: (shown: number, total: number, filter: 'IN' | 'OUT' | null) => filter === null ? `You have ${total} liquidity position${total === 1 ? '' : 's'} in your connected wallets:`
    : shown === 0 ? `None of your ${total} liquidity position${total === 1 ? ' is' : 's is'} ${filter === 'IN' ? 'in range' : 'out of range'} right now.`
      : `${shown} of your ${total} liquidity position${total === 1 ? ' is' : shown === 1 ? 's is' : 's are'} ${filter === 'IN' ? 'in range' : 'out of range'}:`,
  listMore: (hidden: number) => `${hidden} more not shown here: name the network or the pair to see them.`,
  listRounded: 'Amounts are rounded down to six decimals; ask about one position for its exact amounts.',
  readOnlyAlone: 'Reading positions changes nothing.',
  readOnly: 'Reading positions changes nothing. Ask to collect fees, remove part of the liquidity or exit a position, and FloFi prepares it for Review; nothing is removed until you confirm and sign in your wallet.',
  inspectMany: (count: number, shown: number) => count > shown ? `${count} positions match; here are the first ${shown}. Name the network or the pair to narrow it down.`
    : `${count} positions match:`,
  inspectOne: (position: string) => `Your ${position}:`,
  which: 'Which position do you mean?',
  whichMore: (count: number, shown: number) => `${count} positions match; the first ${shown} are shown. Name the network or the pair to narrow it down.`,
  portion: (position: string) => `How much of the liquidity of your ${position} should FloFi remove? Choose 25%, 50% or 75%, type another percentage, or remove all of it (exit).`,
  allExit: 'All (exit)',
  percentInvalid: 'Choose a percentage above 0% and up to 100%; 100% removes all of it (exit). Nothing changed.',
  noOrdinal: (count: number) => `Only ${count} position${count === 1 ? ' matches' : 's match'}. Which one do you mean?`,
  cannot: (position: string, why: string) => `FloFi cannot prepare this for your ${position}: ${why}. Nothing changed.`,
  cannotAny: (count: number) => `FloFi cannot prepare this for any of your ${count} matching positions. Nothing changed.`,
  cannotLine: (position: string, why: string) => `${position}: ${why}.`,
  reason: { POOL_NOT_VERIFIED: 'its pool is not one FloFi can verify (a token outside the network’s official catalog, or a non-standard pool)',
    LEGACY_POSITION_TOKEN: 'it is held as an older Orca position token that FloFi’s verified engine does not manage',
    DELEGATED_POSITION_TOKEN: 'its Orca position token has a delegate, which FloFi does not manage',
    REWARDS_UNSUPPORTED: 'it has rewards owed, which FloFi does not collect', POSITION_TOO_LONG: 'it covers more prices than FloFi manages in one transaction',
    DELEGATED_POSITION: 'another address operates it or receives its fees, which FloFi does not manage', POSITION_LOCKED: 'its liquidity is locked for now', READ_ONLY_PROTOCOL: 'FloFi reads this protocol but prepares no action for it', LIQUIDITY_LOCKED: 'its liquidity is locked for good, so it only pays fees and rewards', NOTHING_TO_COLLECT: 'it has no liquidity and nothing owed to collect',
    NO_LIQUIDITY: 'it has no liquidity left to remove', OPERATION_UNAVAILABLE: 'this operation is not available for it now' } as Readonly<Record<PositionRefusal, string>>,
  otherSteps: 'This workflow has other steps. A position is managed from a workflow that holds only its position step: remove or finish the other steps first, or start a new workflow. Nothing changed.',
  collect: (position: string) => `Collect the fees and owed tokens of your ${position}. Its liquidity stays in the position.`,
  decrease: (position: string, percent: string) => `Remove ${percent}% of the liquidity of your ${position} and collect the released tokens with its fees.`,
  exit: (position: string) => `Remove all liquidity from your ${position} and collect everything owed.`,
  exitClose: (position: string, empty: boolean) => empty ? `Collect anything still owed by your ${position} and close it: its position NFT is burned.`
    : `Remove all liquidity from your ${position}, collect everything owed and close the position: its NFT is burned.`,
  orcaExit: (position: string) => `Remove all liquidity from your ${position}, collect its fees and close the position.`,
  apply: 'Apply the proposal, then Simulate, Review and sign in your wallet.',
  selectedNote: 'Selected from your connected wallet’s positions, read and verified on chain by FloFi.',
  // PR #219's flow: Simulate states its result; Execute holds the Review the owner authorizes. The chat never authorizes or signs.
  flowNote: 'Next, Simulate reads the position again and shows its Simulation result (what is removed or collected, with the minimum amounts); then you authorize it on Execute. FloFi never authorizes or signs for you.',
  mockedNote: 'Test data (MOCKED): these positions were not read from a public network.',
  replacedNote: 'This replaces the position choice FloFi prepared before; only this one applies.',
  otherPositionNote: 'That is another position than the one FloFi asked about, so the earlier choice no longer applies.',
  stale: (change: 'WORKFLOW' | 'PROPOSAL' | 'WALLET'): string => change === 'WALLET'
    ? 'The connected wallet changed after FloFi asked, so this position choice no longer applies: FloFi reads the positions of the wallet connected now when you ask again. Nothing changed.'
    : 'The workflow changed after FloFi asked, so this position choice no longer applies. Ask again. Nothing changed.',
  positionGone: 'That position is no longer among the verified positions of your connected wallets (it changed, was closed or belongs to another wallet), so the earlier choice no longer applies. Nothing changed.',
  walletChanged: 'The connected wallet changed since FloFi prepared that position operation, so that choice no longer applies: ask again and FloFi reads the positions of the wallet connected now. Nothing changed.',
  collectNote: 'Collecting never removes liquidity. If nothing is due, Simulate says so and nothing is sent.',
  keepNftNote: 'The position NFT stays in your wallet. To also close it (burn the NFT), say “close it”.',
  burnNote: 'Closing burns the position NFT, so the position cannot be reopened or added to.',
  orcaCloseNote: 'An Orca exit always closes the position: its position NFT is closed and the rent of its accounts is refunded to your wallet.',
  slippageNote: (bps: number) => `The removal is bounded by ${bps} bps of slippage (this network’s default); Review shows the minimum amounts before you sign.`,
  partialPrincipalNote: 'Part of this position’s principal could not be read now; Simulate reads it again before you sign.',
};
export type LifecycleCopy = typeof LIFECYCLE_EN;
const LIFECYCLE_PT: LifecycleCopy = {
  walletRequired: family => family === 'solana' ? 'Conecte sua carteira Solana para o FloFi ler as posições dela. Nada mudou.'
    : family === 'eip155' ? 'Conecte sua carteira EVM para o FloFi ler as posições dela na Uniswap v3. Nada mudou.'
      : 'Conecte a carteira que tem a posição (uma carteira EVM para a Uniswap v3, uma carteira Solana para a Orca ou a Meteora) para o FloFi ler suas posições. Nada mudou.',
  unverified: 'O FloFi só lê posições de uma carteira verificada ou vinculada à sua sessão do FloFi. Verifique ou vincule a carteira conectada e pergunte de novo. Nada mudou.',
  unavailable: 'O FloFi não conseguiu ler suas posições agora, então não consegue selecionar uma. Tente de novo em instantes. Nada mudou.',
  partial: 'Algumas redes não puderam ser lidas agora: as posições delas não aparecem, e o FloFi não supõe que não existam.',
  channel: 'Gerenciar uma posição de liquidez precisa da sua carteira conectada, então é feito no app web do FloFi (Portfólio → Posições DeFi, ou o chat de lá), não neste canal. Nada mudou.',
  networkUnsupported: supported => `O FloFi gerencia posições de liquidez só na ${supported}. Nada mudou.`,
  none: filters => `O FloFi não encontrou nenhuma posição de liquidez${filters ? ` com ${filters}` : ''} nas suas carteiras conectadas. Nada mudou.`,
  listNone: filters => `O FloFi não encontrou nenhuma posição de liquidez${filters ? ` com ${filters}` : ''} nas suas carteiras conectadas.`,
  list: (shown, total, filter) => filter === null ? `Você tem ${total} ${total === 1 ? 'posição' : 'posições'} de liquidez nas suas carteiras conectadas:`
    : shown === 0 ? `Nenhuma das suas ${total} ${total === 1 ? 'posição' : 'posições'} de liquidez está ${filter === 'IN' ? 'dentro' : 'fora'} da faixa agora.`
      : `${shown} das suas ${total} ${total === 1 ? 'posição' : 'posições'} de liquidez ${shown === 1 ? 'está' : 'estão'} ${filter === 'IN' ? 'dentro' : 'fora'} da faixa:`,
  listMore: hidden => `Mais ${hidden} não ${hidden === 1 ? 'aparece' : 'aparecem'} aqui: diga a rede ou o par para vê-las.`,
  listRounded: 'Valores arredondados para baixo com seis casas decimais; pergunte sobre uma posição para ver os valores exatos.',
  readOnlyAlone: 'Ler posições não muda nada.',
  readOnly: 'Ler posições não muda nada. Peça para coletar taxas, remover parte da liquidez ou sair de uma posição, e o FloFi prepara para a revisão; nada é removido até você confirmar e assinar na sua carteira.',
  inspectMany: (count, shown) => count > shown ? `${count} posições correspondem; aqui estão as ${shown} primeiras. Diga a rede ou o par para restringir.`
    : `${count} posições correspondem:`,
  inspectOne: position => `Sua ${position}:`,
  which: 'Qual posição você quer dizer?',
  whichMore: (count, shown) => `${count} posições correspondem; as ${shown} primeiras aparecem abaixo. Diga a rede ou o par para restringir.`,
  portion: position => `Quanto da liquidez da sua ${position} o FloFi deve remover? Escolha 25%, 50% ou 75%, digite outra porcentagem, ou remova tudo (sair).`,
  allExit: 'Tudo (sair)',
  percentInvalid: 'Escolha uma porcentagem acima de 0% e até 100%; 100% remove tudo (sair). Nada mudou.',
  noOrdinal: count => `Só ${count} ${count === 1 ? 'posição corresponde' : 'posições correspondem'}. Qual delas você quer dizer?`,
  cannot: (position, why) => `O FloFi não consegue preparar isso para a sua ${position}: ${why}. Nada mudou.`,
  cannotAny: count => `O FloFi não consegue preparar isso para nenhuma das suas ${count} posições correspondentes. Nada mudou.`,
  cannotLine: (position, why) => `${position}: ${why}.`,
  reason: { POOL_NOT_VERIFIED: 'o pool dela não é um que o FloFi consiga verificar (um token fora do catálogo oficial da rede, ou um pool fora do padrão)',
    LEGACY_POSITION_TOKEN: 'ela está em um token de posição antigo da Orca que o motor verificado do FloFi não gerencia',
    DELEGATED_POSITION_TOKEN: 'o token de posição da Orca dela tem um delegado, o que o FloFi não gerencia',
    REWARDS_UNSUPPORTED: 'ela tem recompensas devidas, que o FloFi não coleta', POSITION_TOO_LONG: 'ela cobre mais preços do que o FloFi gerencia em uma transação',
    DELEGATED_POSITION: 'outro endereço a opera ou recebe as taxas dela, o que o FloFi não gerencia', POSITION_LOCKED: 'a liquidez dela está travada por enquanto', READ_ONLY_PROTOCOL: 'o FloFi lê este protocolo, mas não prepara nenhuma ação para ele', LIQUIDITY_LOCKED: 'a liquidez dela está travada para sempre, então ela só paga taxas e recompensas', NOTHING_TO_COLLECT: 'ela não tem liquidez nem nada devido para coletar',
    NO_LIQUIDITY: 'ela não tem mais liquidez para remover', OPERATION_UNAVAILABLE: 'esta operação não está disponível para ela agora' },
  otherSteps: 'Este fluxo tem outros passos. Uma posição é gerenciada a partir de um fluxo que contém só o passo dela: remova ou conclua os outros passos primeiro, ou comece um novo fluxo. Nada mudou.',
  collect: position => `Coletar as taxas e os tokens devidos da sua ${position}. A liquidez continua na posição.`,
  decrease: (position, percent) => `Remover ${percent}% da liquidez da sua ${position} e coletar os tokens liberados com as taxas.`,
  exit: position => `Remover toda a liquidez da sua ${position} e coletar tudo o que é devido.`,
  exitClose: (position, empty) => empty ? `Coletar o que ainda é devido pela sua ${position} e fechá-la: o NFT da posição é queimado.`
    : `Remover toda a liquidez da sua ${position}, coletar tudo o que é devido e fechar a posição: o NFT dela é queimado.`,
  orcaExit: position => `Remover toda a liquidez da sua ${position}, coletar as taxas e fechar a posição.`,
  apply: 'Aplique a proposta e depois simule, revise e assine na sua carteira.',
  selectedNote: 'Selecionada entre as posições da sua carteira conectada, lidas e verificadas na rede pelo FloFi.',
  flowNote: 'Depois, o Simular lê a posição de novo e mostra o Resultado da simulação (o que é removido ou coletado, com os valores mínimos); em seguida, você autoriza em Executar. O FloFi nunca autoriza nem assina por você.',
  mockedNote: 'Dados de teste (MOCKED): estas posições não foram lidas de uma rede pública.',
  replacedNote: 'Isto substitui a escolha de posição que o FloFi preparou antes; só esta vale.',
  otherPositionNote: 'Essa é outra posição, diferente da que o FloFi perguntou, então a escolha anterior não vale mais.',
  stale: change => change === 'WALLET'
    ? 'A carteira conectada mudou depois da pergunta do FloFi, então esta escolha de posição não vale mais: o FloFi lê as posições da carteira conectada agora quando você pedir de novo. Nada mudou.'
    : 'O fluxo mudou depois da pergunta do FloFi, então esta escolha de posição não vale mais. Peça de novo. Nada mudou.',
  positionGone: 'Essa posição não está mais entre as posições verificadas das suas carteiras conectadas (ela mudou, foi fechada ou é de outra carteira), então a escolha anterior não vale mais. Nada mudou.',
  walletChanged: 'A carteira conectada mudou desde que o FloFi preparou essa operação de posição, então essa escolha não vale mais: peça de novo e o FloFi lê as posições da carteira conectada agora. Nada mudou.',
  collectNote: 'Coletar nunca remove liquidez. Se nada for devido, o Simulate avisa e nada é enviado.',
  keepNftNote: 'O NFT da posição continua na sua carteira. Para também fechá-la (queimar o NFT), diga “fecha”.',
  burnNote: 'Fechar queima o NFT da posição, então a posição não pode ser reaberta nem receber mais liquidez.',
  orcaCloseNote: 'Sair de uma posição na Orca sempre a fecha: o NFT da posição é fechado e o aluguel (rent) das contas dela é devolvido à sua carteira.',
  slippageNote: bps => `A remoção é limitada a ${bps} bps de slippage (o padrão desta rede); a revisão mostra os valores mínimos antes de você assinar.`,
  partialPrincipalNote: 'Parte do principal desta posição não pôde ser lida agora; o Simulate lê de novo antes de você assinar.',
};

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const EN = {
  get capabilities() { return capabilityText('EN'); },
  get compositionUnsupported() { return EN_COMPOSITION(); },
  field: { amount: 'the amount', asset: 'the token', inputAsset: 'the input token', outputAsset: 'the destination token', network: 'the network', sourceNetwork: 'the source network', destinationNetwork: 'the destination network',
    protocol: 'the protocol', range: 'the price range', slippage: 'the maximum slippage',
    beneficiary: 'a beneficiary (connect your wallet, or include the address in your message)', recipient: 'the recipient' } as Record<MissingLabel, string>,
  subject: { swap: 'swap', bridge: 'bridge', supply: 'Aave Supply', borrow: 'Aave Borrow', repay: 'Aave Repay', withdraw: 'Aave Withdraw',
    liquidity: 'liquidity position', composition: 'Supply → Borrow → Swap workflow', request: 'request', transfer: 'send' } as Record<Subject, string>,
  tokenSubject: { swap: 'this swap', bridge: 'this bridge', supply: 'Aave Supply', borrow: 'Aave Borrow', repay: 'Aave Repay', withdraw: 'Aave Withdraw',
    liquidity: 'this liquidity position', composition: 'Supply → Borrow → Swap workflow', request: 'this request', transfer: 'this send' } as Record<Subject, string>,
  networkSubject: { swap: 'Swap', aave: 'Aave V3', liquidity: 'Concentrated liquidity', composition: 'The Supply → Borrow → Swap workflow', transfer: 'Send' } as Record<NetworkSubject, string>,
  stillNeeds: (subject: string, labels: readonly string[]) => `To prepare this ${subject}, Flofi still needs ${labels.join(', ')}.`,
  networkOnlyOn: (subject: string, options: readonly string[]) => `${subject} is available in Flofi on ${options.join(', ')} only. Which network?`,
  whichNetwork: (subject: string) => `Which network should Flofi use for ${subject}?`,
  defaultNetworkNote: (subject: string, network: string) => `${subject} is available only on ${network} (test tokens), so Flofi used it.`,
  // BUILD-FLOFI-BETA-REGRESSION-FIX-001 (FIX-02): FloFi is a Mainnet-only product, so routine network clarification does not repeat that
  // networks use real funds; risk disclosure stays at Review. Test-network wording keeps its explicit real-funds explanation below.
  realFundsWhichNetwork: (network: string) => `Did you mean ${network}? Pick the network below.`,
  testWordingWhichNetwork: (network: string) => `FloFi has no test networks: every network uses real funds. Did you mean ${network}? Pick the network below.`,
  ethereumWhichNetwork: (subject: string, options: readonly string[]) => `${subject} is available on ${options.join(', ')}. Which network do you mean?`,
  amountNotFound: (value: string) => `Flofi could not find the amount ${value} in your message. How much exactly? Write it in digits.`,
  // BUILD-FLOFI-AGENTIC-PERFORMANCE-001: the model read an amount the user did not write in the same request.
  amountDiffers: (written: readonly string[], read: string) => `You wrote ${written.join(' or ')}, but I read ${read}. Which amount do you mean? Reply with the number.`,
  addressWhich: 'You wrote more than one address in this conversation. Which one should FloFi use?',
  defaultSlippageNote: (bps: string) => `Slippage ${formatSlippage(bps)} (Flofi default). Say, for example, "slippage 50 bps" to change it.`,
  slippageNotFound: (bps: string) => `Flofi could not find the slippage ${bps} bps in your message. What maximum slippage should it use?`,
  slippageAtMost: (bps: number) => `Slippage must be at most ${bps} bps for this action.`,
  addressNotFound: (field: 'beneficiary' | 'recipient') => `Flofi could not find that ${field} address in your message. Type the full address, or leave it out to use your connected wallet.`,
  addressIsAsset: 'That address names the token in your request. Which wallet should receive it?',
  tokenAddressNotWritten: 'Flofi only uses a token contract address that you wrote yourself. Name the token, or paste its address.',
  addressFromEarlier: 'The destination address comes from an earlier message of yours in this conversation. Check it before you apply.',
  amountFromConversation: 'The amount is FloFi\'s reading of the conversation, not a number in your last request. Check it before you apply.',
  networkFromConversation: 'The network is FloFi\'s reading of the conversation, not one named in your last request. Check it before you apply.',
  /** BUILD-FLOFI-AI-ORCHESTRATION-001: a lending protocol the person named too, that no step of the request uses. */
  protocolBeside: (named: string, used: string) => `You also named ${named}. This step uses ${used}.`,
  tokenFromConversation: (token: string) => `${token} is FloFi's reading of the conversation, not a token you named. Check it before you apply.`,
  tokenUnsupported: (subject: string) => `That token is not supported for ${subject}.`,
  tokenNotFound: (token: string) => `Flofi could not find the token ${token} in your message. Which token do you mean?`,
  evmSwapTokens: 'Flofi swaps USDC and WETH on Base, Base Sepolia and Ethereum Sepolia.',
  differentTokens: 'The input and output tokens must differ.',
  wethNote: 'Flofi swaps the ERC-20 WETH (wrapped ETH), not native ETH.',
  /** BUILD-FLOFI-CHAT-E2E-FIX-002: ETH and WETH are different assets; a native-ETH swap is refused, never authored as WETH. */
  nativeSwapUnavailable: 'Native ETH swaps, wraps and unwraps run on Base, Arbitrum One, Ethereum and Robinhood Chain through their validated asset catalogs; here FloFi can only swap USDC and WETH (ERC-20 tokens). WETH is a different asset, and FloFi never swaps it in place of ETH.',
  aaveNativeEth: 'Native ETH is not an Aave V3 reserve. Flofi can use WETH (wrapped ETH) instead, which your wallet must hold. Use WETH?',
  wrapNote: 'ETH ⇄ WETH is a 1:1 WETH9 wrap or unwrap on the same network: no pool, no price and no slippage.',
  devnetSwapTokens: 'Solana Devnet swaps support SOL and devUSDC.',
  solanaSwapTokens: 'Solana swaps support SOL, USDC, USDT and BRS.',
  routerRoutes: 'The Cross-chain Router bridges USDC from Base to Arbitrum One, or from Base Sepolia to Arbitrum Sepolia.',
  whichRoute: 'Which route do you mean?',
  routerSourceNote: 'Source Base Sepolia: the only source for Arbitrum Sepolia.',
  routerDestinationNote: 'Destination Arbitrum Sepolia: the only destination from Base Sepolia.',
  routerMixed: 'The Cross-chain Router does not mix mainnet and test networks. Which route do you mean?',
  routerRealFunds: 'Base → Arbitrum One uses real funds. Which route do you mean?',
  routerUsdcOnly: 'The Cross-chain Router bridges USDC only.',
  whichRouting: 'Should Flofi use LI.FI only, Across only, or automatic routing?',
  routingOptions: ['Automatic routing', 'LI.FI only', 'Across only'] as readonly string[],
  autoRoutingNote: 'Routing: automatic (LI.FI first, Across direct if LI.FI has no reconcilable route).',
  connectedRecipientNote: 'Recipient: your connected wallet, bound at Review.',
  // UX-001: a Send names its destination; Flofi asks rather than defaulting to the connected wallet.
  sendRecipientQuestion: 'Which wallet should I send it to?',
  /** Chat "Send all USDC" (Build 005): once the network is known, the destination asked is an address of that network (never a 0x on Solana). */
  sendRecipientQuestionOn: (network: string) => `Which ${network} wallet should I send it to? Paste its full address.`,
  sendRecipientNotFound: 'Flofi could not find that destination address in your message. Paste the full wallet address.',
  sendRecipientInvalid: (network: string) => `That is not a valid ${network} address. Paste the full destination wallet address.`,
  mainnetFundsNote: ROUTER_NETWORK_OPTIONS.mainnet.funds as string,
  /** What a Router route moves, and as what it arrives. */
  routeFundsNote: (route: RouteFunds) => route.funds,
  aaveOnly: lendingOnlyText('EN', false),
  // BUILD-BASE-001: catalog networks.
  aaveOnlyCatalog: lendingOnlyText('EN', true),
  partialLendingOnly: (action: 'repay' | 'withdraw') => `Flofi supports partial ${action} amounts only. Full or maximum ${action} is unavailable; specify a partial amount.`,
  catalogTokenUnknown: (token: string, network: string) => `${token} is not in the official ${network} catalog Flofi uses. Name a token from that catalog.`,
  catalogUnavailable: (network: string) => `The official ${network} asset catalog is unavailable right now, so Flofi cannot check that token. Try again shortly.`,
  catalogTokenAmbiguous: (token: string, network: string) => `“${token}” names more than one token in the official ${network} catalog. Which one do you mean?`,
  catalogNameNote: (written: string, symbol: string, name: string, network: string) => `“${written}” is ${symbol} (${name}) in the official ${network} catalog.`,
  // FIX-02: the signing boundary stays on transfers, lending and liquidity; the Mainnet-only product no longer repeats "real funds" on every
  // authored step (Review discloses risk). BUILD-FLOFI-PRODUCT-POLISH-006 (P01): a swap answer keeps only its operation and slippage.
  catalogFundsNote: (network: string) => `Your wallet signs every transaction on ${network} after your Review; Flofi never signs.`,
  catalogLiquidityNeeds: (network: string) => `To prepare this ${network} liquidity position, Flofi still needs both tokens and their maximum amounts (0 for none).`,
  catalogFeeUnsupported: (tiers: readonly string[]) => `This pool accepts the registered fee tiers ${tiers.join(', ')} percent only.`,
  feeNotFound: (fee: string) => `Flofi could not find the fee tier ${fee}% in your message. Which fee tier: 0.01%, 0.05%, 0.3% or 1%?`,
  catalogRangeNotFound: 'On this network Flofi takes the full range or exact ticks ("ticks -887220 to 887220"). Which range?',
  fullRangeNote: 'Range: the full price range of the fee tier. Give ticks, for example "ticks -600 to 600", to narrow it.',
  defaultFeeNote: (fee: string) => `Fee tier ${fee}% (Flofi default). Say, for example, "fee 0.05%" to choose another.`,
  routerRoutesAll: (routes: readonly string[]) => `The Cross-chain Router supports ${routes.join(', ')}.`,
  routeRealFunds: (route: string) => `${route} uses real funds and no test network. Which route do you mean?`,
  routerTokenOnly: (token: string, network: string) => `From ${network} the Cross-chain Router bridges ${token} only.`,
  // BUILD-CROSSCHAIN-UNIVERSAL-001: the universal bridge (any pair of the five mainnets).
  universalNetworks: (networks: readonly string[]) => `The universal Cross-chain Router bridges between ${networks.join(', ')} (mainnets, real funds).`,
  universalSameNetwork: 'The source and destination networks must differ. Which destination do you mean?',
  universalAssetInvalid: (asset: string, network: string, code: string) => /DECIMALS_MISMATCH$/.test(code)
    ? `The decimals in ${asset} do not match the validated token identity on ${network}.`
    : `The contract or mint reference ${asset} is invalid on ${network}.`,
  universalAssetUnknown: (asset: string, network: string) => `${asset} is not an asset Flofi knows on ${network}. Name its symbol, or write its contract or mint as address@decimals.`,
  universalOutputQuestion: (network: string) => `Which asset do you want to receive on ${network}?`,
  universalOnlyArrives: (network: string) => `FloFi can bridge to ${network}, not from it yet.`,
  universalOutputOnly: (network: string, asset: string) => `A bridge to ${network} can only deliver ${asset} for now.`,
  // BUILD-FLOFI-UX-FIX-003: one question per missing bridge side (mainnets only), the amount asked in the asset sent, and why a received amount is not targeted.
  bridgeSourceQuestion: (asset: string | null) => asset ? `Which network are you bridging ${asset} from?` : 'Which network are you bridging from?',
  bridgeDestinationQuestion: (source: string) => `From ${source}. Which network should it arrive on?`,
  howMuchToSend: (asset: string, subject: 'bridge' | 'swap') => subject === 'swap' ? `How much ${asset} would you like to swap?` : `How much ${asset} would you like to send?`,
  amountUnitMismatch: (unit: string, asset: string) => `That amount is in ${unit}, but this step sends ${asset}. How much ${asset}?`,
  exactInputNote: (amount: string, asset: string) => `You asked to receive ${amount} ${asset}. FloFi prepares this from the amount you send, so it cannot guarantee exactly ` +
    `${amount} ${asset}: Simulate shows the estimated amount you would receive, after fees.`,
  universalDefaultOutputNote: (asset: string, network: string) => `You receive ${asset} on ${network} (no destination asset named; say, for example, "receive SOL" to choose another).`,
  universalBestRoutingNote: 'Routing: best — every provider is asked, and the executable route with the highest guaranteed minimum is chosen and shown at Review.',
  universalDestinationWalletNote: (ecosystem: string) => `Recipient: the ${ecosystem} wallet you connect in the Flofi app, bound at Review.`,
  universalRecipientFormat: (network: string, ecosystem: string) => `A recipient on ${network} must be a ${ecosystem} address. Paste the full wallet address.`,
  universalRecipientWhich: 'Your message has more than one wallet address. Which one should receive the funds?',
  universalFundsNote: (route: string) => `${route} uses real funds. The Review shows the FloFi fee (0.80% of a completed workflow) and the provider fees.`,
  withdrawToWallet: 'An Aave withdrawal always pays your connected wallet; Flofi cannot send it to another address.',
  beneficiaryNote: (wallet: string) => `Beneficiary: your connected wallet ${wallet}.`,
  whichPool: 'Which pool do you mean?',
  poolOptions: ['Uniswap v3 on Base Sepolia', 'Orca on Solana Devnet', 'Uniswap v3 on Ethereum Sepolia'] as readonly string[],
  poolTokens: (first: string, second: string) => `This pool takes ${first} and ${second} only.`,
  poolTokenOnce: (first: string, second: string) => `Name each token of the pool once: ${first} and ${second}.`,
  liquidityNeeds: (first: string, second: string, quote: string, base: string) =>
    `To prepare this liquidity position, Flofi still needs the maximum ${first} and ${second} amounts (0 for none) and a range: prices in ${quote} per ${base}, or ticks.`,
  rangeNotFound: (quote: string, base: string) => `Flofi could not find that range in your message. Which range: prices in ${quote} per ${base}, or ticks?`,
  get swapUsesBorrowed() { return 'The swap must use exactly the borrowed USDC. ' + EN_COMPOSITION(); },
  sameOwner: 'Supply and Borrow must use the same owner.',
  ownerNote: (wallet: string) => `Owner: your connected wallet ${wallet}.`,
  compositionWethNote: 'Flofi swaps to the ERC-20 WETH (wrapped ETH), not native ETH.',
  debtNote: 'Debt remains after the swap. Review the health factor checkpoint before signing anything.',
  cannotAuthor: 'Flofi Copilot cannot author that request.',
  rejection: {
    SWAP_NATIVE_ASSET_UNSUPPORTED: 'On this network FloFi has no native ETH swap: native ETH swaps, wraps and unwraps are available on Base, Arbitrum One, Ethereum and Robinhood Chain. WETH is a different asset, and FloFi never swaps it in place of ETH.',
    WRAP_NETWORK_REQUIRED: withAvalanche('On which network should FloFi wrap or unwrap? Name Base, Arbitrum One, Ethereum or Robinhood Chain — for example “wrap 0.01 ETH to WETH on Base”.'),
    SWAP_AMOUNT_REQUIRED: 'How much do you want to swap? Name the amount — for example “swap 0.001 ETH to USDC on Base”.',
    INVALID_AMOUNT: 'The amount is not a valid positive number.', SUPPLY_AMOUNT_INVALID: 'The amount is not a valid positive token amount.',
    AMOUNT_PRECISION: 'The amount has more decimal places than the token supports.', AMOUNT_OUT_OF_RANGE: 'The amount is outside the range Flofi allows for this token.',
    INVALID_SLIPPAGE: 'The slippage is not valid.', INVALID_ASSET_PAIR: 'The input and output tokens must differ.',
    ROUTER_SLIPPAGE_OUT_OF_RANGE: 'The Cross-chain Router accepts a max price difference from 0.01% to 5% on mainnet and from 0.01% to 3% on testnet.',
    UNIVERSAL_SLIPPAGE_OUT_OF_RANGE: 'The maximum price difference must be between 0.01% and 5%.',
    SOLANA_SLIPPAGE_OUT_OF_RANGE: 'The slippage is above the maximum allowed for Solana swaps and liquidity.',
    UNISWAP_SLIPPAGE_OUT_OF_RANGE: 'The slippage is above the maximum allowed for Uniswap liquidity.',
    UNISWAP_LIQUIDITY_RANGE_INVALID: 'The range is not valid: the lower bound must be below the upper bound, and ticks must align to the pool spacing.',
    SOLANA_LIQUIDITY_RANGE_INVALID: 'The range is not valid: the lower bound must be below the upper bound, and ticks must align to the pool spacing.',
    UNISWAP_LIQUIDITY_ZERO: 'At least one deposit must be above zero.', SOLANA_LIQUIDITY_ZERO: 'At least one deposit must be above zero.',
    LENDING_INPUT_INVALID: 'The Supply → Borrow → Swap inputs are not valid: use positive USDC amounts and a slippage from 1 to 300 bps.',
    COPILOT_INTENT_INVALID: 'Flofi Copilot returned an interpretation Flofi could not validate. Nothing changed.',
    COPILOT_TOO_MANY_ACTIONS: 'Flofi Copilot returned more steps than a proposal may contain. Nothing changed.',
    ...Object.fromEntries(['SUPPLY_ISOLATED_ONLY', 'SOLANA_SWAP_ISOLATED_ONLY', 'SOLANA_LIQUIDITY_ISOLATED_ONLY', 'UNISWAP_LIQUIDITY_ISOLATED_ONLY', 'TRANSFER_ISOLATED_ONLY']
      .map(code => [code, 'Flofi keeps this action in its own workflow, and this workflow already has other steps. Remove them first (or use Undo), then ask again.'])),
    // BUILD-FLOFI-BATCH-PAYMENT-AND-MCP-HARDENING-001 (chat review M1/M2): every Batch Payment refusal the chat can reach, said as it is (never a raw code).
    ...BATCH_PAYMENT_REJECTION_EN,
  } as Record<string, string>,
  routerAmountRange: (ranges: string) => `The amount is outside the Cross-chain Router range: ${ranges}.`,
  // BUILD-FLOFI-PRODUCT-RELIABILITY-REVENUE-001 (A04): a refusal never shows its internal code (it stays in the reply's `code` for metrics).
  couldNotPrepare: 'Flofi could not prepare this request. Nothing changed.',
  nothingChanged: 'Nothing changed.',
  // BUILD-COPILOT-002 conversation copy.
  interpreted: (sentence: string) => `Interpreted as “${sentence}”. Review the proposal below: nothing changes until you apply it.`,
  interpretedRevision: (sentence: string) => `Interpreted as a new version of the pending proposal: “${sentence}”. Review it below: nothing changes until you apply it.`,
  interpretedEdit: (step: string, change: string) => `Interpreted as a change to ${step}: ${change}. Review the proposal below: nothing changes until you apply it.`,
  interpretedRemove: (step: string) => `Interpreted as removing ${step}. Review the proposal below: nothing changes until you apply it.`,
  carried: (source: string, labels: readonly string[]) => `Kept from ${source}: ${labels.join(', ')}.`,
  carriedLabel: { network: 'network', token: 'token', amount: 'amount', destination: 'destination', recipient: 'recipient', beneficiary: 'beneficiary',
    slippage: 'slippage', routing: 'routing', range: 'range', maxima: 'maximum deposits', owner: 'owner' } as Record<CarriedLabel, string>,
  sourcePending: 'the pending proposal',
  fromPending: 'the pending proposal',
  fromStep: (index: number, summary: string) => `step ${index} (${summary})`,
  fromEarlier: (sentence: string) => `your earlier proposal “${sentence}”`,
  stepLabel: (index: number, summary: string) => `step ${index} (${summary})`,
  stepOption: (index: number, summary: string) => `Step ${index} · ${summary}`,
  pendingOption: (summary: string) => `The pending proposal · ${summary}`,
  whichStep: 'Which step do you mean?',
  whichKind: (kind: string) => `Which ${kind} do you mean?`,
  noKind: (kind: string) => `This workflow has no ${kind}. Nothing changed.`,
  noOrdinal: (count: number) => `This workflow has ${count} step${count === 1 ? '' : 's'}, so Flofi cannot find that one. Nothing changed.`,
  noOrdinalKind: (count: number, kind: string) => `This workflow has ${count} ${kind}${count === 1 ? '' : 's'}, so Flofi cannot find that one. Nothing changed.`,
  kind: { SWAP: 'swap', BRIDGE: 'bridge', SUPPLY: 'supply', BORROW: 'borrow', REPAY: 'repay', WITHDRAW: 'withdraw', LIQUIDITY: 'liquidity position', TRANSFER: 'send' } as Record<string, string>,
  repeatNeedsCue: 'Flofi repeats an earlier proposal only when you ask for “the same” or “again”. Describe the whole action, or say “do the same again”.',
  answered: (topic: string) => `Flofi answered a read-only question (${topic}).`,
  noReferent: 'Flofi cannot tell which step you mean: there is no pending proposal or single matching step. Name the step, for example “the swap” or “step 2”.',
  nothingToRepeat: 'There is no earlier proposal in this conversation to repeat. Describe the whole action.',
  changeNotApplicable: (field: string, step: string) => `Flofi cannot change the ${field} of ${step}.`,
  compositionSwapAmount: 'The swap always uses exactly the borrowed USDC. Change the borrow amount instead.',
  pendingOnly: 'That step is only proposed. Use Dismiss to discard the proposal.',
  refusal: {
    UNKNOWN_STEP: () => 'That step is no longer in the workflow. Nothing changed.',
    STEP_NOT_EDITABLE: (step: string) => `${capitalize(step)} cannot be changed through the Copilot. Edit it on the canvas.`,
    STEP_KIND_MISMATCH: (step: string) => `That change does not fit ${step}. Nothing changed.`,
    SWAP_TOKENS_OR_NETWORK_FIXED: () => 'Flofi can change this swap\'s amount or slippage. To swap other tokens or on another network, remove it and describe the new swap.',
    ONE_CHANGE_AT_A_TIME: () => 'Change this swap\'s amount and its slippage in two separate proposals.',
    NO_CHANGE: (step: string) => `${capitalize(step)} already has these values. Nothing to change.`,
    FIRST_STEP_PROTECTED: () => 'Step 1 is the workflow\'s starting template and cannot be removed.',
    LAST_STEP_PROTECTED: (step: string) => `${capitalize(step)} is the only step, and a workflow keeps at least one. Author another action to replace it, or use Undo on the canvas.`,
    COMPOSITION_STEP_PROTECTED: (step: string) => `${capitalize(step)} is part of the Supply → Borrow → Swap composition and cannot be removed on its own.`,
    STEP_HAS_DEPENDANTS: (step: string) => `Another step depends on ${step}, so it cannot be removed first.`,
    STEP_LOCKED: (step: string) => `${capitalize(step)} has a locked amount. Unlock it on the canvas first.`,
  },
  insertUnsupported: 'Flofi cannot insert a step into this workflow. Aave actions, Solana actions and Uniswap liquidity each stay in their own workflow, and the only ' +
    'combined workflow is Supply USDC → Borrow USDC → Swap the borrowed USDC to WETH on Base Sepolia. Describe that whole sequence to author it.',
  workflowChanged: 'The workflow changed while Flofi Copilot was interpreting, so nothing was proposed. Send your message again.',
  /** BUILD-FLOFI-AGENTIC-INTELLIGENCE-001: appended when the model's reply was cut at the output limit. */
  agentTruncated: 'This answer was cut short. Ask me to continue and I will pick up from here.',
  proposalChanged: 'The pending proposal changed while Flofi Copilot was interpreting, so nothing was proposed. Send your message again.',
  walletChanged: 'Your wallet or its network changed while Flofi Copilot was interpreting, so nothing was proposed. Send your message again.',
  draftStale: 'The workflow, proposal or wallet changed after Flofi asked. Send your request again.',
  tooManyClarifications: 'Flofi still cannot prepare this request. Describe the whole action in one message, for example “swap 2 USDC to WETH on Base Sepolia”.',
  tooManyAutomationQuestions: 'Flofi still cannot prepare this automation. Describe all of it in one message, for example “buy 10 USDC of ETH on Base every day at 9:00”.',
  secret: 'Never share a private key or seed phrase. Flofi never needs one, and this message was not sent anywhere.',
  // Context-aware Solana Devnet liquidity (PR B): aliases, "these/same/remaining tokens", percentage ranges, yes/no and position management.
  devUsdcNetworkNote: 'devUSDC exists only on Solana Devnet (test tokens), so Flofi used Solana Devnet.',
  yesWhich: 'Which one? Choose one of the options.',
  yesPending: 'To use the proposal, choose Apply below it. Flofi never applies or signs anything from chat.',
  yesNothingOpen: 'There is no open question. Describe what you want to do.',
  noDropped: 'OK, Flofi dropped that request. Nothing changed.',
  noPending: 'OK. Nothing changed. Choose Dismiss to discard the proposal.',
  percentRangeNote: (percent: string, price: string, lower: string, upper: string) =>
    `Range ±${percent}% around the current verified pool price (${price} devUSDC per SOL): ${lower}–${upper} devUSDC per SOL, aligned outward to usable ticks.`,
  priceUnavailable: 'Flofi could not verify the current pool price, so it cannot set a percentage range. Try again, or give the range in prices or ticks.',
  percentRangeOrcaOnly: 'A percentage range is not available for the Uniswap test pools (it is for the Orca pools and the mainnet catalog pools). Give the range in prices or ticks.',
  percentRangeInvalid: 'Choose a percentage range between 0.01% and 90%.',
  percentNotFound: (percent: string) => `Flofi could not find ${percent}% in your message. Which percentage range?`,
  percentOneSided: (percent: string, quote: string, base: string) =>
    `A percentage range is ±${percent}% around the current pool price, on both sides. For a range on one side of the price, give the lower and upper prices in ${quote} per ${base}.`,
  // BUILD-P1 pool conversational reliability: FloFi's own range questions and notes. Every value shown is the user's, or a verified on-chain read.
  meteoraRangeTooWide: 'A Meteora position holds up to 70 prices here, about 7% on each side of the current price. Which narrower range should it use?',
  rangeNeeded: (quote: string, base: string, percent = true) => `Which price range should the position use? Give the lower and upper prices in ${quote} per ${base}, ${percent ? 'a percentage around the current pool price (for example ±10%), ' : ''}or ticks.`,
  rangeBoundsNeeded: (unit: 'PRICE' | 'TICK', quote: string, base: string) => unit === 'TICK' ? 'Which lower and upper ticks should the range use?'
    : `What lower and upper prices in ${quote} per ${base} should the range use?`,
  rangeOtherBound: (known: 'LOWER' | 'UPPER', value: string, unit: 'PRICE' | 'TICK', quote: string, base: string) => {
    const have = known === 'LOWER' ? 'lower' : 'upper', want = known === 'LOWER' ? 'upper' : 'lower';
    return unit === 'TICK' ? `The ${have} tick is ${value}. Which ${want} tick should the range use?`
      : `The ${have} price is ${value} ${quote} per ${base}. What ${want} price in ${quote} per ${base} should the range use?`;
  },
  rangeBoundAsk: (side: 'LOWER' | 'UPPER', unit: 'PRICE' | 'TICK', quote: string, base: string) => unit === 'TICK'
    ? `Which ${side === 'LOWER' ? 'lower' : 'upper'} tick should the range use?` : `What ${side === 'LOWER' ? 'lower' : 'upper'} price in ${quote} per ${base} should the range use?`,
  rangeSide: (value: string, unit: 'PRICE' | 'TICK', quote: string, base: string) => unit === 'TICK' ? `Is tick ${value} the lower or the upper tick of the range?`
    : `Is ${value} ${quote} per ${base} the lower or the upper price of the range?`,
  rangeSideReplace: (value: string, unit: 'PRICE' | 'TICK', quote: string, base: string) => unit === 'TICK' ? `Should tick ${value} replace the lower or the upper tick?`
    : `Should ${value} ${quote} per ${base} replace the lower or the upper price?`,
  rangeSideOptions: ['Lower', 'Upper'] as readonly string[],
  percentNeeded: 'Which percentage around the current pool price should the range use? For example 10 for ±10%.',
  rangeOrder: (lower: string, upper: string, unit: 'PRICE' | 'TICK') => `The lower ${unit === 'TICK' ? 'tick' : 'price'} (${lower}) must be below the upper one (${upper}). Which range should Flofi use?`,
  fullRangeUnavailable: (quote: string, base: string, percent = true) => `The full range is not available for this pool in Flofi. Give the lower and upper prices in ${quote} per ${base}, ${percent ? 'a percentage around the current pool price (for example ±10%), ' : ''}or ticks.`,
  catalogRangeNeeded: (quote: string, base: string, percent = true) => `Which range should the position use: the full range, the lower and upper prices in ${quote} per ${base}, ${percent ? 'a percentage around the current pool price (for example ±10%), ' : ''}or ticks?`,
  rangeTicksInvalid: (spacing: number) => `The ticks must be different and multiples of this pool's tick spacing (${spacing}). Which ticks should the range use?`,
  rangeConversionInvalid: 'Flofi could not turn this range into valid ticks for the pool: it is empty, too narrow or outside the prices the pool supports. Which range should Flofi use?',
  percentRangeIn: (percent: string, price: string, quote: string, base: string) => `Range: ±${percent}% around the current verified pool price (${price} ${quote} per ${base}).`,
  effectiveRange: (lower: string, upper: string, quote: string, base: string, tickLower: number, tickUpper: number,
    review: { readonly lowerPrice: string; readonly upperPrice: string; readonly unit: string } | null = null) =>
    `Effective range after aligning to the pool's ticks: ${lower}–${upper} ${quote} per ${base} (ticks ${tickLower} to ${tickUpper}). Review shows the same ticks${
      review ? `, priced in the pool's order as ${review.lowerPrice}–${review.upperPrice} ${review.unit},` : ''} before you sign.`,
  priceReadAt: (unit: 'SLOT' | 'BLOCK', at: number) => `Pool price read on chain at ${unit === 'SLOT' ? 'slot' : 'block'} ${at}; Simulate and Review read the pool again.`,
  rangePosition: (position: 'INSIDE' | 'ABOVE' | 'BELOW', token: string | null) => position === 'INSIDE' ? 'The current pool price is inside this range: the position earns fees while the price stays in it.'
    : `The current pool price is outside this range: the position would hold only ${token} and earn no fees until the price moves into the range.`,
  poolPriceReading: 'Flofi is reading the current price of this pool. Ask again in a moment.',
  poolPriceUnavailable: (pool: string, retry = true) => `Flofi could not verify the current price of the ${pool} pool, so it cannot compute a percentage range. Nothing was proposed. ${retry ? 'Try again, or give' : 'Give'} the range as prices or ticks.`,
  poolNotFound: (pool: string, alternatives = true) => `Flofi could not find a live ${pool} pool. Nothing was proposed.${alternatives ? ' Choose another fee tier or pair.' : ''}`,
  retryOption: 'Try again',
  depositNeeded: (token: string) => `How much ${token} at most should the position use (0 for none)?`,
  depositsNeeded: (first: string, second: string) => `What are the maximum ${first} and ${second} deposits for the position (0 for none)?`,
  depositUnitMismatch: (written: string | null, token: string) => written
    ? `Flofi asked for the ${token} maximum, but your answer is in ${written}. How much ${token} at most?` : `Flofi asked for the ${token} maximum. How much ${token} at most?`,
  swapOutputNote: (token: string) => `The position uses 100% of the swap’s actual reconciled ${token} output, never other ${token} already in your wallet.`,
  swapOutputCapNote: (token: string, cap: string) => `The position uses the swap’s actual reconciled ${token} output, up to ${cap} ${token}; never other ${token} already in your wallet.`,
  twoTransactionsNote: 'The swap and the position are two transactions, each simulated, reviewed and signed in your wallet. If the position is not opened, the swapped tokens stay in your wallet.',
  otherTokenMaximum: (token: string, bound: string) => `How much ${token} at most should the position use together with the swapped ${bound}?`,
  swapOutputUnsupported: 'Flofi can fund a position with a swap’s output only from a Solana Devnet SOL ⇄ devUSDC swap into the Orca SOL/devUSDC pool.',
  whichSwap: 'Which swap’s tokens do you mean?',
  noSwapForTokens: 'Flofi cannot tell which tokens you mean: there is no Solana Devnet swap in this workflow or proposal. Describe the swap too.',
  swapAlreadyLinked: 'That swap already funds a position. Unlink it first, or describe a new swap.',
  remainingNote: (amount: string, token: string) => `Remaining ${token}: ${amount}, from a reconciled execution.`,
  remainingUnavailable: 'Flofi uses “remaining tokens” only from a reconciled execution, and none is available. How much of each token should the position use at most?',
  positionWalletRequired: 'Connect a Solana Devnet wallet first (in the Editor\'s simulation view) so Flofi can find your positions. Nothing changed.',
  positionsUnavailable: 'Flofi could not load your positions from the connected wallet. Nothing changed. Try again.',
  positionNone: 'Flofi found no active position it opened for this wallet on the Orca SOL/devUSDC pool. Nothing changed.',
  positionWhich: 'Which position do you mean?',
  positionOption: (mint: string, lower: number, upper: number) => `Position ${mint.slice(0, 4)}…${mint.slice(-4)} · ticks ${lower} to ${upper}`,
  positionPortion: 'How much of the position should Flofi remove?',
  positionPortionOptions: ['25%', '50%', '75%', 'All (exit)'] as readonly string[],
  positionOnlyOrca: 'Flofi manages only positions it opened on the Orca SOL/devUSDC pool on Solana Devnet.',
  positionOtherSteps: 'This workflow has other steps. A position is managed from a workflow that holds only its position step: remove or finish the other steps first.',
  positionPercentInvalid: 'Choose a portion between 0.01% and 99.99%, or ask to exit the position.',
  positionProposal: (exit: boolean, percent: string, mint: string) => `${exit ? 'Remove all liquidity, collect fees and close' : `Remove ${percent}% of the liquidity of`} your Flofi position ` +
    `${mint.slice(0, 4)}…${mint.slice(-4)}. Apply the proposal, then Simulate, Review and sign in your wallet.`,
  positionNote: 'Selected from your connected wallet’s positions, verified on chain and in Flofi’s position registry. Nothing is removed until you simulate, review and sign.',
  positionMaximaNote: 'The position step’s maxima only limit adding liquidity; a removal never deposits.',
  lifecycle: LIFECYCLE_EN,
  failures: {
    COPILOT_OFF: 'Copilot is off. Exact commands still work.',
    COPILOT_NOT_CONFIGURED: 'Copilot is unavailable here. Exact commands still work.',
    COPILOT_INPUT_INVALID: 'Flofi Copilot accepts plain messages of up to 1,024 characters.',
    COPILOT_BUSY: 'Flofi Copilot is handling too many requests. Wait a moment and try again.',
    COPILOT_TIMEOUT: 'Flofi Copilot did not answer in time.',
    COPILOT_UPSTREAM_RATE_LIMITED: 'The AI service is rate limiting requests. Try again shortly.',
    COPILOT_REFUSED: 'The AI declined to interpret this request.',
    COPILOT_INTENT_INVALID: 'The AI returned an answer that Flofi could not validate, so it was discarded.',
    COPILOT_TOO_MANY_ACTIONS: 'The AI returned more steps than one proposal may contain, so it was discarded.',
    COPILOT_RESPONSE_INVALID: 'The AI returned an answer that Flofi could not read, so it was discarded.',
    COPILOT_RESPONSE_INCOMPLETE: 'The AI returned an incomplete answer, so it was discarded.',
    COPILOT_RESPONSE_TOO_LARGE: 'The AI returned an answer larger than Flofi accepts, so it was discarded.',
    COPILOT_UPSTREAM_UNAVAILABLE: 'The AI service is unavailable right now.',
    COPILOT_UPSTREAM_REJECTED: 'The AI service rejected the request.',
    COPILOT_UPSTREAM_UNAUTHORIZED: 'The AI service rejected this server\'s credentials.',
    COPILOT_UPSTREAM_BILLING: 'The AI service is unavailable right now.',
    COPILOT_UPSTREAM_MODEL_UNAVAILABLE: 'The AI service is unavailable right now.',
    COPILOT_REPLAY_MISS: 'No recorded Copilot answer matches this message (replay mode, no model is called).',
  } as Record<string, string>,
  failureDefault: 'Flofi Copilot could not interpret this request.',
  failureSuffix: ' Nothing changed. You can also type an exact command.',
  retryAfter: (seconds: number) => ` Try again in about ${seconds} s.`,
};
export type CopilotCopy = typeof EN;

const PT: CopilotCopy = {
  addressIsAsset: 'Esse endereço identifica o token no seu pedido. Qual carteira deve recebê-lo?',
  tokenAddressNotWritten: 'O Flofi só usa um endereço de contrato de token que você mesmo escreveu. Diga o nome do token ou cole o endereço dele.',
  addressFromEarlier: 'O endereço de destino vem de uma mensagem anterior sua nesta conversa. Confira antes de aplicar.',
  amountFromConversation: 'O valor é a leitura que a FloFi fez da conversa, não um número do seu último pedido. Confira antes de aplicar.',
  networkFromConversation: 'A rede é a leitura que a FloFi fez da conversa, não uma rede citada no seu último pedido. Confira antes de aplicar.',
  protocolBeside: (named, used) => `Você também citou ${named}. Este passo usa ${used}.`,
  tokenFromConversation: (token: string) => `${token} é a leitura que a FloFi fez da conversa, não um token que você citou. Confira antes de aplicar.`,
  get capabilities() { return capabilityText('PT'); },
  get compositionUnsupported() { return PT_COMPOSITION(); },
  field: { amount: 'o valor', asset: 'o token', inputAsset: 'o token de origem', outputAsset: 'o token de destino', network: 'a rede', sourceNetwork: 'a rede de origem', destinationNetwork: 'a rede de destino',
    protocol: 'o protocolo', range: 'a faixa de preço', slippage: 'o slippage máximo',
    beneficiary: 'um beneficiário (conecte sua carteira ou inclua o endereço na mensagem)', recipient: 'o destinatário' },
  subject: { swap: 'swap', bridge: 'bridge', supply: 'Aave Supply', borrow: 'Aave Borrow', repay: 'Aave Repay', withdraw: 'Aave Withdraw',
    liquidity: 'posição de liquidez', composition: 'fluxo Supply → Borrow → Swap', request: 'pedido', transfer: 'envio' },
  tokenSubject: { swap: 'este swap', bridge: 'esta bridge', supply: 'Aave Supply', borrow: 'Aave Borrow', repay: 'Aave Repay', withdraw: 'Aave Withdraw',
    liquidity: 'esta posição de liquidez', composition: 'o fluxo Supply → Borrow → Swap', request: 'este pedido', transfer: 'este envio' },
  networkSubject: { swap: 'o swap', aave: 'a Aave V3', liquidity: 'a liquidez concentrada', composition: 'o fluxo Supply → Borrow → Swap', transfer: 'o envio' },
  stillNeeds: (subject, labels) => `Para preparar este ${subject}, o Flofi ainda precisa saber: ${labels.join(', ')}.`,
  networkOnlyOn: (subject, options) => `${capitalize(subject)} está disponível no Flofi apenas em ${options.join(', ')}. Qual rede?`,
  whichNetwork: subject => `Em qual rede? O Flofi precisa saber a rede para ${subject}.`,
  defaultNetworkNote: (subject, network) => `${capitalize(subject)} só está disponível em ${network} (tokens de teste), então o Flofi usou essa rede.`,
  realFundsWhichNetwork: network => `Você quis dizer ${network}? Escolha a rede abaixo.`,
  testWordingWhichNetwork: network => `O FloFi não tem redes de teste: todas as redes usam fundos reais. Você quis dizer ${network}? Escolha a rede abaixo.`,
  ethereumWhichNetwork: (subject, options) => `${capitalize(subject)} está disponível em ${options.join(', ')}. Qual rede você quer usar?`,
  amountNotFound: value => `O Flofi não encontrou o valor ${value} na sua mensagem. Quanto exatamente? Escreva em algarismos.`,
  amountDiffers: (written, read) => `Você escreveu ${written.join(' ou ')}, mas eu entendi ${read}. Qual valor você quer? Responda com o número.`,
  addressWhich: 'Você escreveu mais de um endereço nesta conversa. Qual deles o FloFi deve usar?',
  defaultSlippageNote: bps => `Slippage de ${formatSlippage(bps)} (padrão do Flofi). Diga, por exemplo, "slippage 50 bps" para mudar.`,
  slippageNotFound: bps => `O Flofi não encontrou o slippage de ${bps} bps na sua mensagem. Qual slippage máximo usar?`,
  slippageAtMost: bps => `O slippage deve ser no máximo ${bps} bps nesta ação.`,
  addressNotFound: field => `O Flofi não encontrou esse endereço de ${field === 'beneficiary' ? 'beneficiário' : 'destinatário'} na sua mensagem. Digite o endereço completo ou deixe-o de fora para usar sua carteira conectada.`,
  tokenUnsupported: subject => `Esse token não é suportado em ${subject}.`,
  tokenNotFound: token => `O Flofi não encontrou o token ${token} na sua mensagem. Qual token você quer dizer?`,
  evmSwapTokens: 'O Flofi faz swap de USDC e WETH na Base, na Base Sepolia e na Ethereum Sepolia.',
  differentTokens: 'Os tokens de entrada e de saída precisam ser diferentes.',
  wethNote: 'O Flofi faz swap do ERC-20 WETH (ETH embrulhado), não de ETH nativo.',
  nativeSwapUnavailable: 'Swaps, wraps e unwraps de ETH nativo funcionam na Base, Arbitrum One, Ethereum e Robinhood Chain pelos catálogos de ativos validados; aqui a FloFi só troca USDC e WETH (tokens ERC-20). WETH é outro ativo, e a FloFi nunca o troca no lugar de ETH.',
  aaveNativeEth: 'ETH nativo não é uma reserva da Aave V3. O Flofi pode usar WETH (ETH encapsulado), que precisa estar na sua carteira. Usar WETH?',
  wrapNote: 'ETH ⇄ WETH é um wrap ou unwrap 1:1 do WETH9 na mesma rede: sem pool, sem preço e sem slippage.',
  devnetSwapTokens: 'Swaps na Solana Devnet aceitam SOL e devUSDC.',
  solanaSwapTokens: 'Swaps na Solana aceitam SOL, USDC, USDT e BRS.',
  routerRoutes: 'O Cross-chain Router faz bridge de USDC da Base para a Arbitrum One, ou da Base Sepolia para a Arbitrum Sepolia.',
  whichRoute: 'Qual rota você quer dizer?',
  routerSourceNote: 'Origem Base Sepolia: a única origem para a Arbitrum Sepolia.',
  routerDestinationNote: 'Destino Arbitrum Sepolia: o único destino a partir da Base Sepolia.',
  routerMixed: 'O Cross-chain Router não mistura mainnet e redes de teste. Qual rota você quer dizer?',
  routerRealFunds: 'Base → Arbitrum One usa fundos reais. Qual rota você quer dizer?',
  routerUsdcOnly: 'O Cross-chain Router faz bridge apenas de USDC.',
  whichRouting: 'O Flofi deve usar só LI.FI, só Across ou roteamento automático?',
  routingOptions: ['Roteamento automático', 'Só LI.FI', 'Só Across'],
  autoRoutingNote: 'Roteamento: automático (LI.FI primeiro, Across direto se a LI.FI não tiver rota reconciliável).',
  connectedRecipientNote: 'Destinatário: sua carteira conectada, definida na Review.',
  sendRecipientQuestion: 'Para qual carteira devo enviar?',
  sendRecipientQuestionOn: network => `Para qual carteira na ${network} devo enviar? Cole o endereço completo.`,
  sendRecipientNotFound: 'O Flofi não encontrou esse endereço de destino na sua mensagem. Cole o endereço completo da carteira.',
  sendRecipientInvalid: network => `Esse não é um endereço válido na ${network}. Cole o endereço completo da carteira de destino.`,
  mainnetFundsNote: 'Fundos reais: Base mainnet e Arbitrum One.',
  routeFundsNote: ({ sourceLabel, destinationLabel, pair }) => `Fundos reais: ${sourceLabel} e ${destinationLabel}. ${pair.source.symbol} na ${sourceLabel} chega como ${pair.destination.symbol} na ${destinationLabel}.`,
  aaveOnly: lendingOnlyText('PT', false),
  aaveOnlyCatalog: lendingOnlyText('PT', true),
  partialLendingOnly: (action: 'repay' | 'withdraw') => `O Flofi suporta apenas valores parciais para ${action}. A operação total ou máxima não está disponível; informe um valor parcial.`,
  catalogTokenUnknown: (token, network) => `${token} não está no catálogo oficial da ${network} que o Flofi usa. Indique um token desse catálogo.`,
  catalogUnavailable: network => `O catálogo oficial de ativos da ${network} está indisponível agora, então o Flofi não consegue conferir esse token. Tente de novo em instantes.`,
  catalogTokenAmbiguous: (token, network) => `“${token}” corresponde a mais de um token no catálogo oficial da ${network}. Qual deles você quer?`,
  catalogNameNote: (written, symbol, name, network) => `“${written}” é ${symbol} (${name}) no catálogo oficial da ${network}.`,
  catalogFundsNote: network => `Sua carteira assina cada transação na ${network} depois da sua revisão; o Flofi nunca assina.`,
  catalogLiquidityNeeds: network => `Para preparar esta posição de liquidez na ${network}, o Flofi ainda precisa dos dois tokens e dos valores máximos de cada um (0 para nenhum).`,
  catalogFeeUnsupported: (tiers: readonly string[]) => `Este pool aceita apenas as taxas registradas ${tiers.join(', ')} por cento.`,
  feeNotFound: fee => `O Flofi não encontrou a faixa de taxa ${fee}% na sua mensagem. Qual faixa: 0,01%, 0,05%, 0,3% ou 1%?`,
  catalogRangeNotFound: 'Nesta rede o Flofi usa a faixa completa ou ticks exatos ("ticks -887220 to 887220"). Qual faixa?',
  fullRangeNote: 'Faixa: toda a faixa de preço da taxa escolhida. Informe ticks, por exemplo "ticks -600 to 600", para estreitá-la.',
  defaultFeeNote: fee => `Faixa de taxa ${fee}% (padrão do Flofi). Diga, por exemplo, "fee 0.05%" para escolher outra.`,
  routerRoutesAll: routes => `O Cross-chain Router suporta ${routes.join(', ')}.`,
  routeRealFunds: route => `${route} usa fundos reais e nenhuma rede de teste. Qual rota você quer dizer?`,
  routerTokenOnly: (token, network) => `A partir da ${network}, o Cross-chain Router faz bridge apenas de ${token}.`,
  universalNetworks: networks => `O Cross-chain Router universal faz bridge entre ${networks.join(', ')} (mainnets, fundos reais).`,
  universalSameNetwork: 'As redes de origem e de destino precisam ser diferentes. Qual destino você quer dizer?',
  universalAssetInvalid: (asset, network, code) => /DECIMALS_MISMATCH$/.test(code)
    ? `As casas decimais de ${asset} não correspondem à identidade validada do token na ${network}.`
    : `A referência de contrato ou mint ${asset} é inválida na ${network}.`,
  universalAssetUnknown: (asset, network) => `${asset} não é um ativo que o Flofi conhece na ${network}. Informe o símbolo, ou escreva o contrato ou mint como endereço@decimais.`,
  universalOutputQuestion: network => `Qual ativo você quer receber na ${network}?`,
  universalOnlyArrives: network => `A FloFi já faz bridge para a ${network}, mas ainda não a partir dela.`,
  universalOutputOnly: (network, asset) => `Por enquanto, uma bridge para a ${network} só entrega ${asset}.`,
  bridgeSourceQuestion: asset => asset ? `De qual rede você quer enviar ${asset}?` : 'De qual rede você quer enviar?',
  bridgeDestinationQuestion: source => `Saindo da ${source}. Para qual rede você quer enviar?`,
  howMuchToSend: (asset, subject) => subject === 'swap' ? `Quanto ${asset} você quer trocar?` : `Quanto ${asset} você quer enviar?`,
  amountUnitMismatch: (unit, asset) => `Esse valor está em ${unit}, mas este passo envia ${asset}. Quanto ${asset}?`,
  exactInputNote: (amount, asset) => `Você pediu para receber ${amount} ${asset}. O FloFi prepara a operação a partir do valor que você envia, então não consegue garantir ` +
    `exatamente ${amount} ${asset}: o Simulate mostra a estimativa que você receberia, já com as taxas.`,
  universalDefaultOutputNote: (asset, network) => `Você recebe ${asset} na ${network} (nenhum ativo de destino informado; diga, por exemplo, "receber SOL" para escolher outro).`,
  universalBestRoutingNote: 'Roteamento: melhor rota — todos os fornecedores são consultados, e a rota executável com o maior mínimo garantido é escolhida e mostrada na Review.',
  universalDestinationWalletNote: ecosystem => `Destinatário: a carteira ${ecosystem} que você conectar no app Flofi, definida na Review.`,
  universalRecipientFormat: (network, ecosystem) => `Um destinatário na ${network} precisa ser um endereço ${ecosystem}. Cole o endereço completo da carteira.`,
  universalRecipientWhich: 'Sua mensagem tem mais de um endereço de carteira. Qual deve receber os fundos?',
  universalFundsNote: route => `${route} usa fundos reais. A Review mostra a taxa FloFi (0,80% de um fluxo concluído) e as taxas dos fornecedores.`,
  withdrawToWallet: 'Um withdraw da Aave sempre paga sua carteira conectada; o Flofi não pode enviá-lo para outro endereço.',
  beneficiaryNote: wallet => `Beneficiário: sua carteira conectada ${wallet}.`,
  whichPool: 'Qual pool você quer dizer?',
  poolOptions: ['Uniswap v3 na Base Sepolia', 'Orca na Solana Devnet', 'Uniswap v3 na Ethereum Sepolia'],
  poolTokens: (first, second) => `Este pool aceita apenas ${first} e ${second}.`,
  poolTokenOnce: (first, second) => `Informe cada token do pool uma vez: ${first} e ${second}.`,
  liquidityNeeds: (first, second, quote, base) =>
    `Para preparar esta posição de liquidez, o Flofi ainda precisa dos valores máximos de ${first} e ${second} (0 para nenhum) e de uma faixa: preços em ${quote} por ${base}, ou ticks.`,
  rangeNotFound: (quote, base) => `O Flofi não encontrou essa faixa na sua mensagem. Qual faixa: preços em ${quote} por ${base}, ou ticks?`,
  get swapUsesBorrowed() { return 'O swap precisa usar exatamente o USDC emprestado. ' + PT_COMPOSITION(); },
  sameOwner: 'Supply e Borrow precisam usar o mesmo dono.',
  ownerNote: wallet => `Dono: sua carteira conectada ${wallet}.`,
  compositionWethNote: 'O Flofi faz swap para o ERC-20 WETH (ETH embrulhado), não para ETH nativo.',
  debtNote: 'A dívida continua depois do swap. Revise o checkpoint de health factor antes de assinar qualquer coisa.',
  cannotAuthor: 'O Flofi Copilot não pode criar esse pedido.',
  rejection: {
    SWAP_NATIVE_ASSET_UNSUPPORTED: 'Nesta rede a FloFi não tem swap de ETH nativo: swaps, wraps e unwraps de ETH nativo estão disponíveis na Base, Arbitrum One, Ethereum e Robinhood Chain. WETH é outro ativo, e a FloFi nunca o troca no lugar de ETH.',
    WRAP_NETWORK_REQUIRED: withAvalanche('Em qual rede a FloFi deve fazer o wrap ou unwrap? Diga Base, Arbitrum One, Ethereum ou Robinhood Chain — por exemplo “wrap 0.01 ETH to WETH on Base”.'),
    SWAP_AMOUNT_REQUIRED: 'Quanto você quer trocar? Diga o valor — por exemplo “swap 0.001 ETH to USDC on Base”.',
    INVALID_AMOUNT: 'O valor não é um número positivo válido.', SUPPLY_AMOUNT_INVALID: 'O valor não é uma quantia positiva válida do token.',
    AMOUNT_PRECISION: 'O valor tem mais casas decimais do que o token suporta.', AMOUNT_OUT_OF_RANGE: 'O valor está fora da faixa que o Flofi permite para este token.',
    INVALID_SLIPPAGE: 'O slippage não é válido.', INVALID_ASSET_PAIR: 'Os tokens de entrada e de saída precisam ser diferentes.',
    ROUTER_SLIPPAGE_OUT_OF_RANGE: 'O Cross-chain Router aceita uma diferença máxima de preço de 0,01% a 5% na rede principal e de 0,01% a 3% na rede de teste.',
    UNIVERSAL_SLIPPAGE_OUT_OF_RANGE: 'A diferença máxima de preço deve ficar entre 0,01% e 5%.',
    SOLANA_SLIPPAGE_OUT_OF_RANGE: 'O slippage está acima do máximo permitido para swaps e liquidez na Solana.',
    UNISWAP_SLIPPAGE_OUT_OF_RANGE: 'O slippage está acima do máximo permitido para liquidez na Uniswap.',
    UNISWAP_LIQUIDITY_RANGE_INVALID: 'A faixa não é válida: o limite inferior deve ficar abaixo do superior, e os ticks devem respeitar o espaçamento do pool.',
    SOLANA_LIQUIDITY_RANGE_INVALID: 'A faixa não é válida: o limite inferior deve ficar abaixo do superior, e os ticks devem respeitar o espaçamento do pool.',
    UNISWAP_LIQUIDITY_ZERO: 'Pelo menos um depósito deve ser maior que zero.', SOLANA_LIQUIDITY_ZERO: 'Pelo menos um depósito deve ser maior que zero.',
    LENDING_INPUT_INVALID: 'Os dados do Supply → Borrow → Swap não são válidos: use valores positivos de USDC e um slippage de 1 a 300 bps.',
    COPILOT_INTENT_INVALID: 'O Flofi Copilot devolveu uma interpretação que o Flofi não conseguiu validar. Nada mudou.',
    COPILOT_TOO_MANY_ACTIONS: 'O Flofi Copilot devolveu mais passos do que uma proposta pode ter. Nada mudou.',
    ...Object.fromEntries(['SUPPLY_ISOLATED_ONLY', 'SOLANA_SWAP_ISOLATED_ONLY', 'SOLANA_LIQUIDITY_ISOLATED_ONLY', 'UNISWAP_LIQUIDITY_ISOLATED_ONLY', 'TRANSFER_ISOLATED_ONLY']
      .map(code => [code, 'O Flofi mantém esta ação em um fluxo próprio, e este fluxo já tem outros passos. Remova-os primeiro (ou use Undo) e peça de novo.'])),
    ...BATCH_PAYMENT_REJECTION_PT,
  },
  routerAmountRange: ranges => `O valor está fora da faixa do Cross-chain Router: ${ranges}.`,
  couldNotPrepare: 'O Flofi não conseguiu preparar este pedido. Nada mudou.',
  nothingChanged: 'Nada mudou.',
  interpreted: sentence => `Interpretado como “${sentence}”. Revise a proposta abaixo: nada muda até você aplicá-la.`,
  interpretedRevision: sentence => `Interpretado como uma nova versão da proposta pendente: “${sentence}”. Revise abaixo: nada muda até você aplicá-la.`,
  // Step labels start with an article ("o passo 2", "a proposta pendente"), so "n" + label gives "no passo" / "na proposta".
  interpretedEdit: (step, change) => `Interpretado como uma mudança n${step}: ${change}. Revise a proposta abaixo: nada muda até você aplicá-la.`,
  interpretedRemove: step => `Interpretado como remover ${step}. Revise a proposta abaixo: nada muda até você aplicá-la.`,
  carried: (source, labels) => `Mantido ${source}: ${labels.join(', ')}.`,
  carriedLabel: { network: 'rede', token: 'token', amount: 'valor', destination: 'destino', recipient: 'destinatário', beneficiary: 'beneficiário',
    slippage: 'slippage', routing: 'roteamento', range: 'faixa', maxima: 'depósitos máximos', owner: 'dono' },
  sourcePending: 'a proposta pendente',
  fromPending: 'da proposta pendente',
  fromStep: (index, summary) => `do passo ${index} (${summary})`,
  fromEarlier: sentence => `da sua proposta anterior “${sentence}”`,
  stepLabel: (index, summary) => `o passo ${index} (${summary})`,
  stepOption: (index, summary) => `Passo ${index} · ${summary}`,
  pendingOption: summary => `A proposta pendente · ${summary}`,
  whichStep: 'Qual passo você quer dizer?',
  whichKind: kind => `Qual ${kind} você quer dizer?`,
  noKind: kind => `Este fluxo não tem ${kind}. Nada mudou.`,
  noOrdinal: count => `Este fluxo tem ${count} passo${count === 1 ? '' : 's'}, então o Flofi não encontrou esse. Nada mudou.`,
  noOrdinalKind: (count, kind) => `Este fluxo tem ${count} ${kind}, então o Flofi não encontrou esse. Nada mudou.`,
  kind: { SWAP: 'swap', BRIDGE: 'bridge', SUPPLY: 'supply', BORROW: 'borrow', REPAY: 'repay', WITHDRAW: 'withdraw', LIQUIDITY: 'posição de liquidez', TRANSFER: 'envio' },
  repeatNeedsCue: 'O Flofi só repete uma proposta anterior quando você pede “o mesmo” ou “de novo”. Descreva a ação completa, ou diga “faz o mesmo de novo”.',
  answered: topic => `Flofi answered a read-only question (${topic}).`,
  noReferent: 'O Flofi não sabe a qual passo você se refere: não há proposta pendente nem um único passo correspondente. Diga o passo, por exemplo “o swap” ou “o passo 2”.',
  nothingToRepeat: 'Não há proposta anterior nesta conversa para repetir. Descreva a ação completa.',
  changeNotApplicable: (field, step) => `${capitalize(step)}: o Flofi não pode mudar o campo “${field}” aqui.`,
  compositionSwapAmount: 'O swap sempre usa exatamente o USDC emprestado. Mude o valor do borrow.',
  pendingOnly: 'Esse passo só está proposto. Use Dismiss para descartar a proposta.',
  refusal: {
    UNKNOWN_STEP: () => 'Esse passo não está mais no fluxo. Nada mudou.',
    STEP_NOT_EDITABLE: step => `Não é possível mudar ${step} pelo Copilot. Edite no canvas.`,
    STEP_KIND_MISMATCH: step => `${capitalize(step)}: essa mudança não se aplica. Nada mudou.`,
    SWAP_TOKENS_OR_NETWORK_FIXED: () => 'O Flofi pode mudar o valor ou o slippage deste swap. Para trocar outros tokens ou usar outra rede, remova-o e descreva o novo swap.',
    ONE_CHANGE_AT_A_TIME: () => 'Mude o valor e o slippage deste swap em duas propostas separadas.',
    NO_CHANGE: step => `${capitalize(step)} já tem esses valores. Nada a mudar.`,
    FIRST_STEP_PROTECTED: () => 'O passo 1 é o template inicial do fluxo e não pode ser removido.',
    LAST_STEP_PROTECTED: step => `${capitalize(step)} é o único passo, e um fluxo mantém pelo menos um. Crie outra ação para substituí-lo, ou use Undo no canvas.`,
    COMPOSITION_STEP_PROTECTED: step => `${capitalize(step)} faz parte da composição Supply → Borrow → Swap e não pode ser removido sozinho.`,
    STEP_HAS_DEPENDANTS: step => `${capitalize(step)} tem outro passo que depende dele, então não pode ser removido primeiro.`,
    STEP_LOCKED: step => `${capitalize(step)} tem um valor travado. Destrave no canvas primeiro.`,
  },
  insertUnsupported: 'O Flofi não consegue inserir um passo neste fluxo. Ações da Aave, ações na Solana e liquidez Uniswap ficam cada uma no seu próprio fluxo, e o único ' +
    'fluxo combinado é Supply de USDC → Borrow de USDC → Swap do USDC emprestado para WETH na Base Sepolia. Descreva essa sequência completa para criá-la.',
  workflowChanged: 'O fluxo mudou enquanto o Flofi Copilot interpretava, então nada foi proposto. Envie sua mensagem de novo.',
  agentTruncated: 'Esta resposta foi cortada. Peça para eu continuar e eu sigo daqui.',
  proposalChanged: 'A proposta pendente mudou enquanto o Flofi Copilot interpretava, então nada foi proposto. Envie sua mensagem de novo.',
  walletChanged: 'Sua carteira ou a rede dela mudou enquanto o Flofi Copilot interpretava, então nada foi proposto. Envie sua mensagem de novo.',
  draftStale: 'O fluxo, a proposta ou a carteira mudou depois da pergunta do Flofi. Envie seu pedido de novo.',
  tooManyClarifications: 'O Flofi ainda não consegue preparar este pedido. Descreva a ação completa em uma mensagem, por exemplo “troca 2 USDC por WETH na Base Sepolia”.',
  tooManyAutomationQuestions: 'O Flofi ainda não consegue preparar esta automação. Descreva tudo em uma mensagem, por exemplo “compre 10 USDC de ETH na Base todo dia às 9h”.',
  secret: 'Nunca compartilhe uma chave privada ou frase-semente. O Flofi nunca precisa disso, e esta mensagem não foi enviada para lugar nenhum.',
  devUsdcNetworkNote: 'devUSDC só existe na Solana Devnet (tokens de teste), então o Flofi usou a Solana Devnet.',
  yesWhich: 'Qual delas? Escolha uma das opções.',
  yesPending: 'Para usar a proposta, escolha Apply abaixo dela. O Flofi nunca aplica nem assina nada pelo chat.',
  yesNothingOpen: 'Não há pergunta em aberto. Descreva o que você quer fazer.',
  noDropped: 'Certo, o Flofi descartou esse pedido. Nada mudou.',
  noPending: 'Certo. Nada mudou. Escolha Dismiss para descartar a proposta.',
  percentRangeNote: (percent, price, lower, upper) =>
    `Faixa de ±${percent}% em torno do preço verificado atual do pool (${price} devUSDC por SOL): ${lower}–${upper} devUSDC por SOL, alinhada para fora aos ticks utilizáveis.`,
  priceUnavailable: 'O Flofi não conseguiu verificar o preço atual do pool, então não pode definir uma faixa percentual. Tente de novo ou informe a faixa em preços ou ticks.',
  percentRangeOrcaOnly: 'Faixa percentual não está disponível para os pools de teste da Uniswap (está para os pools Orca e os pools do catálogo na mainnet). Informe a faixa em preços ou ticks.',
  percentRangeInvalid: 'Escolha uma faixa percentual entre 0,01% e 90%.',
  percentNotFound: percent => `O Flofi não encontrou ${percent}% na sua mensagem. Qual faixa percentual?`,
  percentOneSided: (percent, quote, base) =>
    `Uma faixa percentual é ±${percent}% em torno do preço atual do pool, dos dois lados. Para uma faixa de um lado só do preço, informe os preços inferior e superior em ${quote} por ${base}.`,
  meteoraRangeTooWide: 'Uma posição na Meteora comporta até 70 preços aqui, cerca de 7% para cada lado do preço atual. Qual faixa mais estreita ela deve usar?',
  rangeNeeded: (quote, base, percent = true) => `Qual faixa de preço a posição deve usar? Informe os preços inferior e superior em ${quote} por ${base}${percent ? ', uma porcentagem em torno do preço atual do pool (por exemplo ±10%)' : ''} ou ticks.`,
  rangeBoundsNeeded: (unit, quote, base) => unit === 'TICK' ? 'Quais ticks inferior e superior a faixa deve usar?' : `Quais preços inferior e superior em ${quote} por ${base} a faixa deve usar?`,
  rangeOtherBound: (known, value, unit, quote, base) => {
    const have = known === 'LOWER' ? 'inferior' : 'superior', want = known === 'LOWER' ? 'superior' : 'inferior';
    return unit === 'TICK' ? `O tick ${have} é ${value}. Qual tick ${want} a faixa deve usar?`
      : `O preço ${have} é ${value} ${quote} por ${base}. Qual preço ${want} em ${quote} por ${base} a faixa deve usar?`;
  },
  rangeBoundAsk: (side, unit, quote, base) => unit === 'TICK' ? `Qual tick ${side === 'LOWER' ? 'inferior' : 'superior'} a faixa deve usar?`
    : `Qual preço ${side === 'LOWER' ? 'inferior' : 'superior'} em ${quote} por ${base} a faixa deve usar?`,
  rangeSide: (value, unit, quote, base) => unit === 'TICK' ? `O tick ${value} é o tick inferior ou o superior da faixa?` : `${value} ${quote} por ${base} é o preço inferior ou o superior da faixa?`,
  rangeSideReplace: (value, unit, quote, base) => unit === 'TICK' ? `O tick ${value} substitui o tick inferior ou o superior?` : `${value} ${quote} por ${base} substitui o preço inferior ou o superior?`,
  rangeSideOptions: ['Inferior', 'Superior'],
  percentNeeded: 'Qual porcentagem em torno do preço atual do pool a faixa deve usar? Por exemplo 10 para ±10%.',
  rangeOrder: (lower, upper, unit) => `O ${unit === 'TICK' ? 'tick' : 'preço'} inferior (${lower}) precisa ser menor que o superior (${upper}). Qual faixa o Flofi deve usar?`,
  fullRangeUnavailable: (quote, base, percent = true) => `A faixa completa não está disponível para este pool no Flofi. Informe os preços inferior e superior em ${quote} por ${base}${percent ? ', uma porcentagem em torno do preço atual do pool (por exemplo ±10%)' : ''} ou ticks.`,
  catalogRangeNeeded: (quote, base, percent = true) => `Qual faixa a posição deve usar: a faixa completa, os preços inferior e superior em ${quote} por ${base}${percent ? ', uma porcentagem em torno do preço atual do pool (por exemplo ±10%)' : ''} ou ticks?`,
  rangeTicksInvalid: spacing => `Os ticks precisam ser diferentes e múltiplos do espaçamento de ticks deste pool (${spacing}). Quais ticks a faixa deve usar?`,
  rangeConversionInvalid: 'O Flofi não conseguiu converter esta faixa em ticks válidos para o pool: ela é vazia, estreita demais ou fora dos preços que o pool aceita. Qual faixa o Flofi deve usar?',
  percentRangeIn: (percent, price, quote, base) => `Faixa: ±${percent}% em torno do preço verificado atual do pool (${price} ${quote} por ${base}).`,
  effectiveRange: (lower, upper, quote, base, tickLower, tickUpper, review = null) =>
    `Faixa efetiva após o alinhamento aos ticks do pool: ${lower}–${upper} ${quote} por ${base} (ticks ${tickLower} a ${tickUpper}). A Revisão mostra os mesmos ticks${
      review ? `, com o preço na ordem do pool, ${review.lowerPrice}–${review.upperPrice} ${review.unit.replace(' per ', ' por ')},` : ''} antes de você assinar.`,
  priceReadAt: (unit, at) => `Preço do pool lido on-chain no ${unit === 'SLOT' ? 'slot' : 'bloco'} ${at}; a Simulação e a Revisão leem o pool de novo.`,
  rangePosition: (position, token) => position === 'INSIDE' ? 'O preço atual do pool está dentro desta faixa: a posição rende taxas enquanto o preço ficar nela.'
    : `O preço atual do pool está fora desta faixa: a posição teria só ${token} e não renderia taxas até o preço entrar na faixa.`,
  poolPriceReading: 'O Flofi está lendo o preço atual deste pool. Pergunte de novo em instantes.',
  poolPriceUnavailable: (pool, retry = true) => `O Flofi não conseguiu verificar o preço atual do pool ${pool}, então não pode calcular uma faixa percentual. Nada foi proposto. ${retry ? 'Tente de novo ou informe' : 'Informe'} a faixa em preços ou ticks.`,
  poolNotFound: (pool, alternatives = true) => `O Flofi não encontrou um pool ${pool} ativo. Nada foi proposto.${alternatives ? ' Escolha outra taxa ou outro par.' : ''}`,
  retryOption: 'Tentar de novo',
  depositNeeded: token => `Quanto ${token} no máximo a posição deve usar (0 para nenhum)?`,
  depositsNeeded: (first, second) => `Quais são os depósitos máximos de ${first} e ${second} da posição (0 para nenhum)?`,
  depositUnitMismatch: (written, token) => written
    ? `O Flofi pediu o máximo de ${token}, mas sua resposta está em ${written}. Quanto ${token} no máximo?` : `O Flofi pediu o máximo de ${token}. Quanto ${token} no máximo?`,
  swapOutputNote: token => `A posição usa 100% do resultado real e reconciliado de ${token} do swap, nunca outro ${token} que já esteja na sua carteira.`,
  swapOutputCapNote: (token, cap) => `A posição usa o resultado real e reconciliado de ${token} do swap, até ${cap} ${token}; nunca outro ${token} que já esteja na sua carteira.`,
  twoTransactionsNote: 'O swap e a posição são duas transações, cada uma simulada, revisada e assinada na sua carteira. Se a posição não for aberta, os tokens do swap ficam na sua carteira.',
  otherTokenMaximum: (token, bound) => `Quanto ${token} no máximo a posição deve usar junto com o ${bound} do swap?`,
  swapOutputUnsupported: 'O Flofi só financia uma posição com o resultado de um swap SOL ⇄ devUSDC na Solana Devnet para o pool Orca SOL/devUSDC.',
  whichSwap: 'De qual swap são os tokens?',
  noSwapForTokens: 'O Flofi não sabe de quais tokens você fala: não há swap na Solana Devnet neste fluxo ou proposta. Descreva o swap também.',
  swapAlreadyLinked: 'Esse swap já financia uma posição. Desvincule primeiro ou descreva um novo swap.',
  remainingNote: (amount, token) => `${token} restante: ${amount}, de uma execução reconciliada.`,
  remainingUnavailable: 'O Flofi só usa “tokens restantes” de uma execução reconciliada, e não há nenhuma. Quanto de cada token a posição deve usar no máximo?',
  positionWalletRequired: 'Conecte primeiro uma carteira da Solana Devnet (na simulação do Editor) para o Flofi encontrar suas posições. Nada mudou.',
  positionsUnavailable: 'O Flofi não conseguiu carregar as posições da carteira conectada. Nada mudou. Tente de novo.',
  positionNone: 'O Flofi não encontrou nenhuma posição ativa aberta por ele para esta carteira no pool Orca SOL/devUSDC. Nada mudou.',
  positionWhich: 'Qual posição você quer dizer?',
  positionOption: (mint, lower, upper) => `Posição ${mint.slice(0, 4)}…${mint.slice(-4)} · ticks ${lower} a ${upper}`,
  positionPortion: 'Quanto da posição o Flofi deve remover?',
  positionPortionOptions: ['25%', '50%', '75%', 'Tudo (sair)'],
  positionOnlyOrca: 'O Flofi só gerencia posições que ele abriu no pool Orca SOL/devUSDC na Solana Devnet.',
  positionOtherSteps: 'Este fluxo tem outros passos. Uma posição é gerenciada a partir de um fluxo que contém só o passo dela: remova ou conclua os outros passos primeiro.',
  positionPercentInvalid: 'Escolha uma parte entre 0,01% e 99,99%, ou peça para sair da posição.',
  positionProposal: (exit, percent, mint) => `${exit ? 'Remover toda a liquidez, coletar as taxas e fechar' : `Remover ${percent}% da liquidez de`} sua posição Flofi ` +
    `${mint.slice(0, 4)}…${mint.slice(-4)}. Aplique a proposta e depois simule, revise e assine na sua carteira.`,
  positionNote: 'Selecionada entre as posições da carteira conectada, verificadas na rede e no registro de posições do Flofi. Nada é removido até você simular, revisar e assinar.',
  positionMaximaNote: 'Os máximos do passo da posição só limitam adicionar liquidez; uma remoção nunca deposita.',
  lifecycle: LIFECYCLE_PT,
  failures: {
    COPILOT_OFF: 'O Copilot está desligado. Comandos exatos continuam funcionando.',
    COPILOT_NOT_CONFIGURED: 'O Copilot está indisponível aqui. Comandos exatos continuam funcionando.',
    COPILOT_INPUT_INVALID: 'O Flofi Copilot aceita mensagens simples de até 1.024 caracteres.',
    COPILOT_BUSY: 'O Flofi Copilot está atendendo muitos pedidos. Espere um pouco e tente de novo.',
    COPILOT_TIMEOUT: 'O Flofi Copilot não respondeu a tempo.',
    COPILOT_UPSTREAM_RATE_LIMITED: 'O serviço de IA está limitando pedidos. Tente de novo em breve.',
    COPILOT_REFUSED: 'A IA se recusou a interpretar este pedido.',
    COPILOT_INTENT_INVALID: 'A IA devolveu uma resposta que o Flofi não conseguiu validar, então ela foi descartada.',
    COPILOT_TOO_MANY_ACTIONS: 'A IA devolveu mais passos do que uma proposta pode ter, então a resposta foi descartada.',
    COPILOT_RESPONSE_INVALID: 'A IA devolveu uma resposta que o Flofi não conseguiu ler, então ela foi descartada.',
    COPILOT_RESPONSE_INCOMPLETE: 'A IA devolveu uma resposta incompleta, então ela foi descartada.',
    COPILOT_RESPONSE_TOO_LARGE: 'A IA devolveu uma resposta maior do que o Flofi aceita, então ela foi descartada.',
    COPILOT_UPSTREAM_UNAVAILABLE: 'O serviço de IA está indisponível agora.',
    COPILOT_UPSTREAM_REJECTED: 'O serviço de IA rejeitou o pedido.',
    COPILOT_UPSTREAM_UNAUTHORIZED: 'O serviço de IA rejeitou as credenciais deste servidor.',
    COPILOT_UPSTREAM_BILLING: 'O serviço de IA está indisponível agora.',
    COPILOT_UPSTREAM_MODEL_UNAVAILABLE: 'O serviço de IA está indisponível agora.',
    COPILOT_REPLAY_MISS: 'Nenhuma resposta gravada do Copilot corresponde a esta mensagem (modo replay, nenhum modelo é chamado).',
  },
  failureDefault: 'O Flofi Copilot não conseguiu interpretar este pedido.',
  failureSuffix: ' Nada mudou. Você também pode digitar um comando exato.',
  retryAfter: seconds => ` Tente de novo em cerca de ${seconds} s.`,
};

export const COPILOT_COPY: Readonly<Record<CopilotLanguage, CopilotCopy>> = Object.freeze({ EN, PT });
/**
 * BUILD-FLOFI-MAINNET-PRODUCT-001: the public product's wording where the engineering copy names a test network. Mainnet-only FloFi never offers a
 * test network as an option or an example, and says plainly what is not available on mainnets yet (FloFi still decides support itself).
 */
const routesText = (language: CopilotLanguage) => routeLabels().join(language === 'PT' ? ', ' : ', ');
const EN_MAINNET: Partial<CopilotCopy> = {
  defaultNetworkNote: (subject: string, network: string) => `${subject} is available only on ${network}, so Flofi used it. ${network} uses real funds.`,
  get evmSwapTokens() { return `Flofi swaps official catalog tokens on ${catalogNetworkNames('EN')}.`; },
  devnetSwapTokens: 'Solana swaps support SOL, USDC, USDT and BRS.',
  get routerRoutes() { return `The Cross-chain Router bridges ${routesText('EN')}.`; },
  routerMixed: 'Flofi bridges between mainnets only. Which route do you mean?',
  poolOptions: ['Uniswap v3 on Base', 'Orca on Solana', 'Uniswap v3 on Ethereum'],
  insertUnsupported: 'Flofi cannot insert a step into this workflow: Aave actions, Solana actions and liquidity positions each stay in their own workflow. Author the action on its own.',
  tooManyClarifications: 'Flofi still cannot prepare this request. Describe the whole action in one message, for example “swap 2 USDC to WETH on Base”.',
  devUsdcNetworkNote: 'devUSDC is a Solana Devnet test token. FloFi runs on mainnets only: use USDC on Solana.',
  percentRangeOrcaOnly: 'A percentage range is not available for this pool. Give the range in prices or ticks.',
  swapOutputUnsupported: 'Flofi cannot fund a position with a swap’s output on mainnets yet. Give the maximum deposit of each token.',
  noSwapForTokens: 'Flofi cannot fund a position with a swap’s output on mainnets yet. Give the maximum deposit of each token.',
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: the public product manages the owner's verified mainnet positions (`lifecycle`); these legacy keys say the same.
  positionWalletRequired: LIFECYCLE_EN.walletRequired(null),
  positionsUnavailable: LIFECYCLE_EN.unavailable,
  positionNone: LIFECYCLE_EN.none(null),
  get positionOnlyOrca() { return LIFECYCLE_EN.networkUnsupported(positionNetworksText('EN')); },
  positionOtherSteps: LIFECYCLE_EN.otherSteps,
  positionPercentInvalid: LIFECYCLE_EN.percentInvalid,
};
const PT_MAINNET: Partial<CopilotCopy> = {
  defaultNetworkNote: (subject: string, network: string) => `${subject} só está disponível na ${network}, então o Flofi a usou. A ${network} usa fundos reais.`,
  get evmSwapTokens() { return `O Flofi faz swap de tokens do catálogo oficial na ${catalogNetworkNames('PT')}.`; },
  devnetSwapTokens: 'Swaps na Solana aceitam SOL, USDC, USDT e BRS.',
  get routerRoutes() { return `O Cross-chain Router faz bridge ${routesText('PT')}.`; },
  routerMixed: 'O Flofi faz bridge apenas entre mainnets. Qual rota você quer?',
  poolOptions: ['Uniswap v3 na Base', 'Orca na Solana', 'Uniswap v3 na Ethereum'],
  insertUnsupported: 'O Flofi não consegue inserir um passo neste fluxo: ações da Aave, da Solana e posições de liquidez ficam cada uma no seu fluxo. Crie a ação separadamente.',
  tooManyClarifications: 'O Flofi ainda não consegue preparar este pedido. Descreva a ação completa em uma mensagem, por exemplo “troca 2 USDC por WETH na Base”.',
  devUsdcNetworkNote: 'devUSDC é um token de teste da Solana Devnet. O Flofi funciona só em mainnets: use USDC na Solana.',
  percentRangeOrcaOnly: 'Faixa percentual não está disponível para este pool. Informe a faixa em preços ou ticks.',
  swapOutputUnsupported: 'O Flofi ainda não financia uma posição com o resultado de um swap nas mainnets. Informe o depósito máximo de cada token.',
  noSwapForTokens: 'O Flofi ainda não financia uma posição com o resultado de um swap nas mainnets. Informe o depósito máximo de cada token.',
  positionWalletRequired: LIFECYCLE_PT.walletRequired(null),
  positionsUnavailable: LIFECYCLE_PT.unavailable,
  positionNone: LIFECYCLE_PT.none(null),
  get positionOnlyOrca() { return LIFECYCLE_PT.networkUnsupported(positionNetworksText('PT')); },
  positionOtherSteps: LIFECYCLE_PT.otherSteps,
  positionPercentInvalid: LIFECYCLE_PT.percentInvalid,
};
const withOverrides = (base: CopilotCopy, overrides: Partial<CopilotCopy>): CopilotCopy =>
  Object.defineProperties(Object.create(base) as CopilotCopy, Object.getOwnPropertyDescriptors(overrides));
const EN_PUBLIC = withOverrides(EN, EN_MAINNET), PT_PUBLIC = withOverrides(PT, PT_MAINNET);
export const copilotCopy = (language: CopilotLanguage | null | undefined): CopilotCopy => activeNetworkScope() === 'ENGINEERING'
  ? language === 'PT' ? PT : EN : language === 'PT' ? PT_PUBLIC : EN_PUBLIC;

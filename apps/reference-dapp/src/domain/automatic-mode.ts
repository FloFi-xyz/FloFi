// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): what "Automatic within limits" says to a person, in one place: why an automation cannot run by itself, why one run did not go ahead, and
 * what needs them. Every surface reads it here (the form, the page, a Telegram notice), so no two of them give different reasons. Pure text: no address, amount or balance.
 */
import { AAVE_V3_LENDING_PROFILES, SOLANA_MAINNET_TOKENS, solanaTokenOn } from '@defi-workflow-engine/action-registry';
import { stepsOf } from '../automations/plan.ts';
import type { StrategyInput } from '../engine/strategy-spec';
import type { Language } from '../i18n/language.ts';
import { resolveNetworkAsset } from './asset-catalogs.ts';
import { networkIdentity } from './network-registry.ts';

type Say = readonly [en: string, pt: string];
const TEXT: Readonly<Record<string, Say>> = Object.freeze({
  // Why automatic mode cannot be chosen.
  AUTOMATION_WALLETS_OFF: ['Automatic mode is not turned on yet.', 'O modo automático ainda não está ligado.'],
  AUTOMATION_WALLET_SCHEMA_REQUIRED: ['Automatic mode is being set up here.', 'O modo automático está sendo preparado aqui.'],
  AUTOMATION_WALLET_SWAPS_OFF: ['Automatic swaps are not turned on yet.', 'As trocas automáticas ainda não estão ligadas.'],
  PLATFORM_FEE_CHANGED: ['The FloFi fee changed. Set it up again.', 'A taxa FloFi mudou. Configure de novo.'],
  AUTOMATION_WALLET_NATIVE_OUTPUT: ['Buying ETH cannot be automatic. Choose WETH.', 'Comprar ETH não pode ser automático. Escolha WETH.'],
  AUTOMATION_WALLET_PAIR_UNSUPPORTED: ['This pair cannot be automatic.', 'Este par não pode ser automático.'],
  AUTOMATION_WALLET_SLIPPAGE: ['To be automatic, the max price difference goes up to 10%.', 'Para ser automático, a diferença máxima de preço vai até 10%.'],
  AUTOMATION_WALLET_IN_AUTOMATIONS: ['Create it in Automations to make it automatic.', 'Crie em Automações para deixar automático.'],
  AUTOMATION_WALLET_OWNER_NETWORK: ['Switch to your wallet on this network to make it automatic.', 'Troque para a sua carteira nesta rede para deixar automático.'],
  AUTOMATION_WALLET_ONE_STEP_ONLY: ['Only a single step can be automatic.', 'Só uma etapa única pode ser automática.'],
  AUTOMATION_WALLET_ACTION_UNSUPPORTED: ['This operation cannot be automatic yet.', 'Esta operação ainda não pode ser automática.'],
  AUTOMATION_WALLET_ASSET_UNSUPPORTED: ['This asset cannot be automatic.', 'Este ativo não pode ser automático.'],
  AUTOMATION_WALLET_CHAIN_UNSUPPORTED: ['This network cannot be automatic.', 'Esta rede não pode ser automática.'],
  AUTOMATION_WALLET_CHAIN_OFF: ['Automatic mode is not turned on for this network yet.', 'O modo automático ainda não está ligado para esta rede.'],
  AUTOMATION_WALLET_EVM_ONLY: ['Automatic mode is not turned on for Solana yet.', 'O modo automático ainda não está ligado para a Solana.'],
  DELEGATION_NOT_APPLICABLE: ['This kind of automation needs you each time.', 'Este tipo de automação precisa de você a cada vez.'],
  DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED: ['A saved workflow cannot be automatic yet.', 'Um fluxo salvo ainda não pode ser automático.'],
  AUTOMATION_WALLET_FLOFI_ACCOUNT_REQUIRED: ['Sign in to your FloFi account first: the automation wallet is created there.', 'Entre primeiro na sua conta FloFi: a carteira de automação é criada nela.'],
  AUTOMATION_WALLET_FLOFI_WALLET_REQUIRED: ['Create your FloFi Wallet first. The automation wallet is a second wallet beside it.', 'Crie primeiro a sua FloFi Wallet. A carteira de automação é uma segunda carteira, ao lado dela.'],
  // Limits and setup.
  MANIFEST_MINIMUM_REQUIRED: ['Write the least you accept to receive per run.', 'Escreva o mínimo que você aceita receber por execução.'],
  MANIFEST_BUDGET_BELOW_EXECUTION: ['The budget is below what one run moves.', 'O orçamento é menor do que uma execução movimenta.'], MANIFEST_BUDGET_INVALID: ['Write the budget as an amount of the token.', 'Escreva o orçamento como um valor do token.'],
  MANIFEST_NETWORK_FEE_REQUIRED: ['Write the most one run may cost in network fees.', 'Escreva o máximo que uma execução pode custar em taxas de rede.'], DELEGATION_EXPIRY_INVALID: ['Choose a last day in the future, at most one year away.', 'Escolha um último dia no futuro, em até um ano.'],
  AUTOMATION_EXPIRES_BEFORE_FIRST_RUN: ['The last day comes before the first run.', 'O último dia vem antes da primeira execução.'], PASSKEY_REQUIRED: ['Add a passkey first: it is how you sign the limits.', 'Adicione primeiro uma chave de acesso: é com ela que você assina os limites.'],
  AUTOMATION_SETUP_CLOSED: ['This setup is no longer open: it expired, or was closed or started again on another page. Nothing was authorized. Set it up again.', 'Esta configuração não está mais aberta: ela expirou, ou foi encerrada ou recomeçada em outra página. Nada foi autorizado. Configure de novo.'],
  AUTOMATION_SIGNER_UNEXPECTED: ['This automation wallet has a permission from another setup. Nothing was authorized. Set it up again: FloFi takes that permission off first.', 'Esta carteira de automação tem a permissão de outra configuração. Nada foi autorizado. Configure de novo: o FloFi retira essa permissão antes.'],
  AUTOMATION_WALLET_IN_USE: ['This automation wallet already belongs to another automation.', 'Esta carteira de automação já pertence a outra automação.'], AUTOMATION_WALLET_SEPARATE_REQUIRED: ['The automation wallet has to be a separate one, never your main wallet.', 'A carteira de automação precisa ser separada, nunca a sua carteira principal.'],
  AUTOMATION_WALLET_PAYS_ITSELF: ['The recipient is the automation wallet itself. Choose another one.', 'O destinatário é a própria carteira de automação. Escolha outro.'], AUTOMATION_WALLET_NOT_FOUND: ['FloFi could not find this automation wallet in your account. Nothing was authorized.', 'O FloFi não encontrou esta carteira de automação na sua conta. Nada foi autorizado.'],
  AUTOMATION_WALLET_OWNER_UNEXPECTED: ['This wallet is not controlled by you alone, so FloFi will not use it.', 'Esta carteira não é controlada só por você, então o FloFi não vai usá-la.'], AUTOMATION_POLICY_REFUSED: ['The wallet service did not accept these limits. Nothing was authorized.', 'O serviço de carteiras não aceitou estes limites. Nada foi autorizado.'],
  AUTOMATION_SIGNER_NOT_ADDED: ['The permission is not in place yet. Try again in a moment.', 'A permissão ainda não está ativa. Tente de novo em instantes.'], ENROLLMENT_SIGNER_MISMATCH: ['The signature did not come from the automation wallet. Nothing was authorized.', 'A assinatura não veio da carteira de automação. Nada foi autorizado.'],
  AUTOMATION_WALLET_PROVIDER_UNAVAILABLE: ['The wallet service did not answer. Nothing changed. Try again in a moment.', 'O serviço de carteiras não respondeu. Nada mudou. Tente de novo em instantes.'],
  PRIVY_TOKEN_INVALID: ['Sign in to your FloFi account again.', 'Entre novamente na sua conta FloFi.'],
  PRIVY_UNAVAILABLE: ['Privy is unavailable. Try again later.', 'A Privy está indisponível. Tente novamente mais tarde.'],
  AUTOMATION_WALLET_FEE_LOW: ['Keep enough in this wallet for the network fee of the return.', 'Mantenha saldo suficiente nesta carteira para a taxa de rede da devolução.'],
  PRIVY_USER_CANCELLED: ['Cancelled. Nothing was authorized.', 'Cancelado. Nada foi autorizado.'], PASSKEY_CANCELLED: ['Cancelled. Nothing was authorized.', 'Cancelado. Nada foi autorizado.'],
  PRIVY_WALLET_CREATE_FAILED: ['The automation wallet could not be created. Nothing was authorized. Try again.', 'Não foi possível criar a carteira de automação. Nada foi autorizado. Tente de novo.'],
  FLOFI_WALLET_SIGNATURE_UNKNOWN: ['The FloFi Wallet window did not return a signature. Nothing was sent. Try again.', 'A janela da FloFi Wallet não devolveu uma assinatura. Nada foi enviado. Tente de novo.'],
  AUTOMATION_SIGNER_NOT_REMOVED: ['FloFi already stopped using this wallet, but the permission is still on it. Finish revoking to take it off.', 'O FloFi já parou de usar esta carteira, mas a permissão ainda está nela. Conclua a revogação para retirá-la.'],
  AUTOMATION_SIGNER_STILL_SET: ['FloFi already stopped using this wallet, but the permission is still on it. Finish revoking to take it off.', 'O FloFi já parou de usar esta carteira, mas a permissão ainda está nela. Conclua a revogação para retirá-la.'],
  AUTOMATION_WALLET_NONCE_PENDING: ['A transaction of this wallet is still being confirmed. Try again when it is done.', 'Uma transação desta carteira ainda está sendo confirmada. Tente de novo quando terminar.'],
  AUTOMATION_WALLET_EMPTY: ['There is nothing to return.', 'Não há nada para devolver.'], SUBMISSION_BROADCAST_FAILED: ['The network did not confirm that it received the transaction. Check the balance before trying again.', 'A rede não confirmou que recebeu a transação. Confira o saldo antes de tentar de novo.'],
  DELEGATED_AUTHORIZATION_REQUIRED: ['Its permission is no longer active, so it cannot run. Create a new automatic automation to authorize it again.', 'A permissão dela não está mais ativa, então ela não pode rodar. Crie uma nova automação automática para autorizar de novo.'],
});
/** Why one run did not go ahead, as the end of a sentence ("did not run: …"). A table of its own: "it was paused" is not what a refused button says. */
const STOPPED: Readonly<Record<string, Say>> = Object.freeze({
  AUTOMATION_PAUSED: ['it was paused', 'ela estava em pausa'], AUTOMATION_ARCHIVED: ['it was archived', 'ela foi arquivada'], AUTOMATION_EXPIRED: ['it ended', 'ela terminou'], AUTHORIZATION_REVOKED: ['you revoked its permission', 'você revogou a permissão'], AUTHORIZATION_NOT_ACTIVE: ['its permission is no longer active', 'a permissão não está mais ativa'],
  AUTHORIZATION_EXPIRED: ['its permission ended', 'a permissão terminou'], CREDENTIAL_EXPIRED: ['its permission ended', 'a permissão terminou'], CREDENTIAL_EXPIRING: ['its permission is about to end', 'a permissão está para terminar'], CREDENTIAL_REVOKED: ['the permission was removed from the automation wallet', 'a permissão foi retirada da carteira de automação'],
  CREDENTIAL_REVOCATION_REQUESTED: ['you revoked its permission', 'você revogou a permissão'], CREDENTIAL_UNCERTAIN: ['the wallet’s permission is not the one you granted any more', 'a permissão da carteira não é mais a que você concedeu'], OCCURRENCE_EXPIRED: ['its time had passed', 'o horário dela já tinha passado'],
  AUTOMATION_WALLET_BALANCE_LOW: ['the automation wallet does not hold enough of the token', 'a carteira de automação não tem saldo suficiente do token'], AUTOMATION_WALLET_FEE_LOW: ['the automation wallet does not hold enough for the network fee', 'a carteira de automação não tem saldo suficiente para a taxa de rede'],
  NETWORK_FEE_ABOVE_CAP: ['the network cost was above your limit', 'o custo de rede estava acima do seu limite'], LIMIT_PERIOD_AMOUNT: ['it would go over your budget for the period', 'passaria do seu orçamento do período'], LIMIT_PERIOD_COUNT: ['it already ran as many times as you allowed in the period', 'já rodou quantas vezes você permitiu no período'],
  PREVIOUS_EXECUTION_UNSETTLED: ['an earlier run has no confirmed result yet', 'uma execução anterior ainda não tem resultado confirmado'], SIMULATION_REVERTED: ['the simulation failed', 'a simulação falhou'], SUPPLY_RESERVE_UNAVAILABLE: ['Aave is not taking deposits of this asset now', 'a Aave não está aceitando depósitos deste ativo agora'],
  SUPPLY_CAP_EXCEEDED: ['Aave’s deposit limit for this asset is reached', 'o limite de depósitos da Aave para este ativo foi atingido'], AUTOMATION_WALLET_SIGNATURE_REFUSED: ['the wallet service refused to sign it under your limits', 'o serviço de carteiras se recusou a assinar dentro dos seus limites'],
  AUTOMATION_WALLET_SIGNATURE_MISMATCH: ['what came back signed was not what was asked, so it was not used', 'o que voltou assinado não era o que foi pedido, então não foi usado'], AUTOMATION_WALLET_CODE_PRESENT: ['the automation wallet is no longer a plain account', 'a carteira de automação não é mais uma conta simples'],
  SUBMISSION_REPLACED: ['another transaction used its nonce', 'outra transação usou o mesmo nonce'],
  SUBMISSION_UNCERTAIN: ['its result is being checked', 'o resultado está sendo verificado'],
  SUBMISSION_UNCONFIRMED: ['the network has not confirmed it', 'a rede ainda não confirmou'],
  SUBMISSION_STALE: ['the sending window ended', 'o prazo de envio terminou'],
  SUBMISSION_WITHHELD: ['the checks no longer allow sending', 'as verificações não permitem mais o envio'],
  AUTOMATION_WALLETS_OFF: ['automatic mode is off', 'o modo automático está desligado'],
  EXECUTION_PAUSE_CONFIGURATION_INVALID: ['the execution pause could not be verified', 'não foi possível verificar a pausa das execuções'],
  PLATFORM_FEE_CHANGED: ['the FloFi fee is no longer the one you accepted, so set it up again', 'a taxa FloFi não é mais a que você aceitou, então configure de novo'],
  SWAP_BELOW_MINIMUM: ['the price was below the least you accept', 'o preço estava abaixo do mínimo que você aceita'], SWAP_QUOTE_UNAVAILABLE: ['no pool could fill the swap', 'nenhum pool conseguia fazer a troca'],
  SWAP_SLIPPAGE_BELOW_MINIMUM: ['with your max price difference, it could bring less than you accept', 'com a sua diferença máxima de preço, podia trazer menos do que você aceita'],
  SOLANA_TRANSFER_RECIPIENT_NOT_WALLET: ['the address to be paid is not a wallet', 'o endereço a pagar não é uma carteira'], SOLANA_TRANSFER_RECIPIENT_IS_TOKEN_ACCOUNT: ['the address to be paid is a token account, not a wallet', 'o endereço a pagar é uma conta de token, não uma carteira'],
  JUPITER_KEY_REFUSED: ['Jupiter refused FloFi’s access', 'a Jupiter recusou o acesso do FloFi'],
  JUPITER_NO_ROUTE: ['Jupiter had no route for the swap', 'a Jupiter não tinha rota para a troca'], JUPITER_ROUTE_UNEXPECTED: ['the route offered was not the swap you allowed', 'a rota oferecida não era a troca que você permitiu'],
  AUTOMATION_WALLET_SWAPS_OFF: ['automatic swaps are off', 'as trocas automáticas estão desligadas'], AUTOMATION_WALLET_CHAIN_OFF: ['automatic mode is off for this network', 'o modo automático está desligado para esta rede'], AUTOMATION_WALLET_EVM_ONLY: ['automatic mode is off for Solana', 'o modo automático está desligado para a Solana'],
  SUBMISSION_EXPIRED: ['it did not reach the network in time', 'ela não chegou à rede a tempo'], SOLANA_MINT_INVALID: ['the token could not be verified on the network', 'não foi possível verificar o token na rede'],
  SUBMISSION_REVERTED: ['the network ran the transaction and it failed', 'a rede executou a transação e ela falhou'], EXECUTION_PAUSED: ['FloFi paused new transactions', 'o FloFi pausou novas transações'],
});
const said = (table: Readonly<Record<string, Say>>, code: string | null | undefined, language: Language): string | null => { const say = code && Object.hasOwn(table, code) ? table[code] : undefined; return say ? say[language === 'PT' ? 1 : 0] : null; };
/** The sentence for a code, or null: the caller then shows the code beside a plain "could not", never a made-up reason. */
export const automaticText = (code: string | null | undefined, language: Language): string | null => said(TEXT, code, language);
/** The same for why one run stopped. */
export const automaticReason = (code: string | null | undefined, language: Language): string | null => said(STOPPED, code, language);
/** How one automatic run ended, or what it needs. `NONE`: nothing was sent. */
export type AutomaticResult = 'DONE' | 'STOPPED' | 'ATTENTION';
export const AUTOMATIC_RESULTS: readonly AutomaticResult[] = Object.freeze(['DONE', 'STOPPED', 'ATTENTION']);
export function automaticResultText(result: AutomaticResult, code: string | null, language: Language): readonly string[] {
  const pt = language === 'PT', why = automaticReason(code, language);
  if (result === 'DONE') return [pt ? 'rodou sozinha, dentro dos seus limites.' : 'ran by itself, within your limits.', pt ? 'Você não precisou assinar nada. O comprovante está no FloFi.' : 'You did not have to sign anything. The receipt is in FloFi.'];
  if (result === 'ATTENTION') return [pt ? 'precisa de você.' : 'needs you.', pt ? 'Uma transação foi assinada e ainda não tem resultado confirmado. O FloFi não vai enviar outra até isso se resolver.' : 'A transaction was signed and has no confirmed result yet. FloFi will not send another until this settles.'];
  // A transaction the network ran and undid was sent, and its fee was paid: "nothing was sent" would be false.
  if (code === 'SUBMISSION_REPLACED') return [pt ? 'não foi executada. Outra transação ocupou seu lugar.' : 'did not run. Another transaction took its place.',
    pt ? 'Veja no FloFi se houve aprovação ou taxa de rede.' : 'Check FloFi for any approval or network fee.'];
  // On Solana what does not get in within about a minute never can: it may have been sent, and it did not happen.
  if (code === 'SUBMISSION_EXPIRED') return [pt ? `não foi executada: ${why}.` : `did not run: ${why}.`, pt ? 'Nada saiu da carteira e nenhuma taxa foi paga.' : 'Nothing left the wallet and no fee was paid.'];
  const sent = code === 'SUBMISSION_REVERTED';
  return [pt ? `não foi executada${why ? `: ${why}` : ''}.` : `did not run${why ? `: ${why}` : ''}.`, sent ? pt ? 'O valor não saiu da carteira. A taxa de rede foi paga.' : 'The amount did not leave the wallet. The network fee was paid.' : pt ? 'Nada foi enviado.' : 'Nothing was sent.'];
}

/** What this deployment serves automatically (`availability.automationWallet`). */
export type AutomaticAvailability = { readonly unavailable: string | null; readonly chains: readonly string[]; readonly swaps?: boolean };
/** The part of an automation that decides it, as a form holds it before it is complete: an empty network or no plan yet is not a refusal. */
export type AutomaticSubject = { readonly kind: string; /** A condition with several parts, or a Guardian. */ readonly several?: boolean;
  readonly action: { readonly kind: 'ROUTE'; /** As far as the form has them. */ readonly asset?: string; readonly side?: string; readonly network?: string; readonly token?: { readonly network: string; readonly mint: string; readonly decimals: number } | null; readonly slippageBps?: number } | { readonly kind: 'SUPPLY'; readonly network: string } | { readonly kind: 'PLAN'; readonly strategy: StrategyInput | null } | { readonly kind: 'SAVED_WORKFLOW' } | null };
/** A token both sides of an automatic swap can be: the ones the wallet's rules know by contract (`delegation/automation-wallet.ts` spentOf and boughtOf). */
const known = (chain: string, is: { readonly address?: string; readonly symbol?: string }): boolean => chain.startsWith('solana:') ? is.address !== undefined ? solanaTokenOn(chain, is.address) !== null : Object.values(SOLANA_MAINNET_TOKENS).some(t => t.symbol === is.symbol)
  : AAVE_V3_LENDING_PROFILES.some(p => p.chain === chain && (is.address !== undefined ? p.asset === is.address.toLowerCase() : p.symbol === is.symbol || p.asset === resolveNetworkAsset(chain, { symbol: is.symbol ?? '' })?.address));
/** An asset as a step writes it: its contract or mint, with or without the decimals behind it, or its symbol. */
const named = (asset: string): { readonly address: string } | { readonly symbol: string } => { const address = /^(?:0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?=@|$)/.exec(asset)?.[0]; return address ? { address } : { symbol: asset }; };
/**
 * Why this automation cannot be automatic, or null. What the screens say before anything is asked of the server, which decides (`delegation/automation-wallet-service.ts` read): this never makes
 * something available that the server refuses, and a difference between the two only shows the server's reason later.
 */
export function automaticIssue(subject: AutomaticSubject, namespace: string, where: AutomaticAvailability | null | undefined): string | null {
  if (!where) return 'AUTOMATION_WALLETS_OFF';
  if (where.unavailable) return where.unavailable;
  const { action } = subject, solana = where.chains.some(chain => chain.startsWith('solana:'));
  if (namespace !== 'eip155' && !(namespace === 'solana' && solana)) return 'AUTOMATION_WALLET_EVM_ONLY';
  if (subject.kind === 'DAILY_WATCH' || subject.several || !action) return 'DELEGATION_NOT_APPLICABLE';
  if (action.kind === 'SAVED_WORKFLOW') return 'DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED';
  const steps = action.kind === 'PLAN' ? action.strategy ? stepsOf(action.strategy) : [] : [], step = steps[0], network = action.kind === 'SUPPLY' ? action.network : action.kind === 'ROUTE' ? action.token?.network ?? action.network ?? '' : step && 'network' in step ? step.network : '';
  if (steps.length > 1) return 'AUTOMATION_WALLET_ONE_STEP_ONLY';
  if (step && step.action !== 'swap' && step.action !== 'transfer' && step.action !== 'supply' || action.kind === 'ROUTE' && action.asset === 'BTC') return 'AUTOMATION_WALLET_ACTION_UNSUPPORTED';
  const swap = action.kind === 'ROUTE' || step?.action === 'swap', chain = network ? networkIdentity(network)?.chain : undefined;
  if (swap && !where.swaps) return 'AUTOMATION_WALLET_SWAPS_OFF';
  if (network) {
    if (chain?.startsWith('solana:') && !solana) return 'AUTOMATION_WALLET_EVM_ONLY';
    if (!chain || !where.chains.includes(chain)) return 'AUTOMATION_WALLET_CHAIN_OFF';
    if (chain.startsWith('solana:') !== (namespace === 'solana')) return 'AUTOMATION_WALLET_OWNER_NETWORK';
  }
  const bps = action.kind === 'ROUTE' ? action.slippageBps : step?.action === 'swap' ? step.slippageBps : undefined;
  if (typeof bps === 'number' && Number.isFinite(bps) && bps > 1_000) return 'AUTOMATION_WALLET_SLIPPAGE';
  if (step?.action === 'swap' && chain) {
    if (chain.startsWith('eip155:') && step.outputAsset === 'ETH') return 'AUTOMATION_WALLET_NATIVE_OUTPUT';
    // Wrapping is not a swap: it has calls of its own, which no rule of the wallet covers.
    if (chain.startsWith('eip155:') && step.inputAsset === 'ETH' && step.outputAsset === 'WETH') return 'AUTOMATION_WALLET_ACTION_UNSUPPORTED';
    return [step.inputAsset, step.outputAsset].every(asset => asset === 'ETH' && chain.startsWith('eip155:') || known(chain, named(asset))) ? null : 'AUTOMATION_WALLET_PAIR_UNSUPPORTED';
  }
  if (action.kind === 'ROUTE') {
    if (action.asset === 'ETH' && action.side !== 'SELL') return 'AUTOMATION_WALLET_NATIVE_OUTPUT';
    return chain && action.asset === 'TOKEN' && action.token && !known(chain, { address: action.token.mint }) ? 'AUTOMATION_WALLET_PAIR_UNSUPPORTED' : null;
  }
  // Only Aave is a deposit the wallet's rules know.
  if (step?.action === 'supply' && chain?.startsWith('solana:')) return 'AUTOMATION_WALLET_ACTION_UNSUPPORTED';
  if (!step || !chain || !('asset' in step) || typeof step.asset !== 'string') return null;
  return step.asset === 'ETH' || !known(chain, named(step.asset)) ? 'AUTOMATION_WALLET_ASSET_UNSUPPORTED' : null;
}

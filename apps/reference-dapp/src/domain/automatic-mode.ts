// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-DELEGATED-EXECUTION-001 (ADR-0012): what "Automatic within limits" says to a person, in one place: why an automation cannot run by itself, why one run did not go ahead, and
 * what needs them. Every surface reads it here (the form, the page, a Telegram notice), so no two of them give different reasons. Pure text: no address, amount or balance.
 */
import { stepsOf } from '../automations/plan.ts';
import type { StrategyInput } from '../engine/strategy-spec';
import type { Language } from '../i18n/language.ts';
import { networkIdentity } from './network-registry.ts';

type Say = readonly [en: string, pt: string];
const TEXT: Readonly<Record<string, Say>> = Object.freeze({
  // Why automatic mode cannot be chosen.
  AUTOMATION_WALLETS_OFF: ['Automatic mode is not turned on here yet. FloFi can still prepare each run for you to confirm.', 'O modo automático ainda não está ligado aqui. O FloFi continua preparando cada execução para você confirmar.'],
  AUTOMATION_WALLET_SCHEMA_REQUIRED: ['Automatic mode is being set up on this deployment. Until then, FloFi asks you every time.', 'O modo automático está sendo preparado neste ambiente. Até lá, o FloFi pergunta a cada vez.'],
  AUTOMATION_WALLET_SWAP_UNSUPPORTED: ['Swaps cannot be automatic yet: FloFi cannot yet prove that a limit on the recipient would hold. Recurring transfers and Aave deposits can.', 'Trocas ainda não podem ser automáticas: o FloFi ainda não consegue provar que o limite de destinatário seria respeitado. Envios e depósitos na Aave podem.'],
  AUTOMATION_WALLET_ONE_STEP_ONLY: ['Only an automation with a single step can be automatic.', 'Só uma automação com uma única etapa pode ser automática.'],
  AUTOMATION_WALLET_ACTION_UNSUPPORTED: ['Only recurring transfers and Aave V3 deposits can be automatic for now.', 'Por enquanto, só envios recorrentes e depósitos na Aave V3 podem ser automáticos.'],
  AUTOMATION_WALLET_ASSET_UNSUPPORTED: ['This asset cannot be automatic. Choose a token with an Aave V3 market on this network, such as USDC. ETH itself is kept for network fees.', 'Este ativo não pode ser automático. Escolha um token com mercado na Aave V3 nesta rede, como USDC. O próprio ETH fica para as taxas de rede.'],
  AUTOMATION_WALLET_CHAIN_UNSUPPORTED: ['Automatic mode works on Ethereum, Base and Arbitrum One.', 'O modo automático funciona na Ethereum, na Base e na Arbitrum One.'],
  AUTOMATION_WALLET_CHAIN_OFF: ['Automatic mode is not turned on for this network yet.', 'O modo automático ainda não está ligado para esta rede.'],
  AUTOMATION_WALLET_EVM_ONLY: ['Automatic mode works on Ethereum, Base and Arbitrum One, with an Ethereum wallet as the owner.', 'O modo automático funciona na Ethereum, na Base e na Arbitrum One, com uma carteira Ethereum como dona.'],
  DELEGATION_NOT_APPLICABLE: ['This kind of automation needs you there each time: an alert, a Guardian or a condition with several parts cannot be automatic.', 'Este tipo de automação precisa de você a cada vez: um alerta, um Guardian ou uma condição com várias partes não pode ser automático.'],
  DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED: ['A saved workflow cannot be automatic yet. Set up the transfer or deposit in this form.', 'Um fluxo salvo ainda não pode ser automático. Monte o envio ou depósito neste formulário.'],
  AUTOMATION_WALLET_FLOFI_ACCOUNT_REQUIRED: ['Sign in to your FloFi account first: the automation wallet is created there.', 'Entre primeiro na sua conta FloFi: a carteira de automação é criada nela.'],
  AUTOMATION_WALLET_FLOFI_WALLET_REQUIRED: ['Create your FloFi Wallet first. The automation wallet is a second wallet beside it.', 'Crie primeiro a sua FloFi Wallet. A carteira de automação é uma segunda carteira, ao lado dela.'],
  // Limits and setup.
  MANIFEST_BUDGET_BELOW_EXECUTION: ['The budget is below what one run moves.', 'O orçamento é menor do que uma execução movimenta.'], MANIFEST_BUDGET_INVALID: ['Write the budget as an amount of the token.', 'Escreva o orçamento como um valor do token.'],
  MANIFEST_NETWORK_FEE_REQUIRED: ['Write the most one run may cost in network fees, in ETH.', 'Escreva o máximo que uma execução pode custar em taxas de rede, em ETH.'], DELEGATION_EXPIRY_INVALID: ['Choose a last day in the future, at most one year away.', 'Escolha um último dia no futuro, em até um ano.'],
  AUTOMATION_EXPIRES_BEFORE_FIRST_RUN: ['The last day comes before the first run.', 'O último dia vem antes da primeira execução.'], PASSKEY_REQUIRED: ['Add a passkey first: it is how you sign the limits.', 'Adicione primeiro uma chave de acesso: é com ela que você assina os limites.'],
  AUTOMATION_WALLET_IN_USE: ['This automation wallet already belongs to another automation.', 'Esta carteira de automação já pertence a outra automação.'], AUTOMATION_WALLET_SEPARATE_REQUIRED: ['The automation wallet has to be a separate one, never your main wallet.', 'A carteira de automação precisa ser separada, nunca a sua carteira principal.'],
  AUTOMATION_WALLET_PAYS_ITSELF: ['The recipient is the automation wallet itself. Choose another one.', 'O destinatário é a própria carteira de automação. Escolha outro.'], AUTOMATION_WALLET_NOT_FOUND: ['FloFi could not find this automation wallet in your account. Nothing was authorized.', 'O FloFi não encontrou esta carteira de automação na sua conta. Nada foi autorizado.'],
  AUTOMATION_WALLET_OWNER_UNEXPECTED: ['This wallet is not controlled by you alone, so FloFi will not use it.', 'Esta carteira não é controlada só por você, então o FloFi não vai usá-la.'], AUTOMATION_POLICY_REFUSED: ['The wallet service did not accept these limits. Nothing was authorized.', 'O serviço de carteiras não aceitou estes limites. Nada foi autorizado.'],
  AUTOMATION_SIGNER_NOT_ADDED: ['The permission is not in place yet. Try again in a moment.', 'A permissão ainda não está ativa. Tente de novo em instantes.'], ENROLLMENT_SIGNER_MISMATCH: ['The signature did not come from the automation wallet. Nothing was authorized.', 'A assinatura não veio da carteira de automação. Nada foi autorizado.'],
  AUTOMATION_WALLET_PROVIDER_UNAVAILABLE: ['The wallet service did not answer. Nothing changed. Try again in a moment.', 'O serviço de carteiras não respondeu. Nada mudou. Tente de novo em instantes.'],
  PRIVY_TOKEN_INVALID: ['Sign in to your FloFi account again.', 'Entre novamente na sua conta FloFi.'],
  PRIVY_UNAVAILABLE: ['Privy is unavailable. Try again later.', 'A Privy está indisponível. Tente novamente mais tarde.'],
  AUTOMATION_WALLET_FEE_LOW: ['Keep enough ETH in this wallet for the return fee.', 'Mantenha ETH suficiente nesta carteira para a taxa de devolução.'],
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
  AUTOMATION_WALLET_BALANCE_LOW: ['the automation wallet does not hold enough of the token', 'a carteira de automação não tem saldo suficiente do token'], AUTOMATION_WALLET_FEE_LOW: ['the automation wallet does not hold enough ETH for the network fee', 'a carteira de automação não tem ETH suficiente para a taxa de rede'],
  NETWORK_FEE_ABOVE_CAP: ['the network fee was above your limit', 'a taxa de rede estava acima do seu limite'], LIMIT_PERIOD_AMOUNT: ['it would go over your budget for the period', 'passaria do seu orçamento do período'], LIMIT_PERIOD_COUNT: ['it already ran as many times as you allowed in the period', 'já rodou quantas vezes você permitiu no período'],
  PREVIOUS_EXECUTION_UNSETTLED: ['an earlier run has no confirmed result yet', 'uma execução anterior ainda não tem resultado confirmado'], SIMULATION_REVERTED: ['the simulation failed', 'a simulação falhou'], SUPPLY_RESERVE_UNAVAILABLE: ['Aave is not taking deposits of this asset now', 'a Aave não está aceitando depósitos deste ativo agora'],
  SUPPLY_CAP_EXCEEDED: ['Aave’s deposit limit for this asset is reached', 'o limite de depósitos da Aave para este ativo foi atingido'], AUTOMATION_WALLET_SIGNATURE_REFUSED: ['the wallet service refused to sign it under your limits', 'o serviço de carteiras se recusou a assinar dentro dos seus limites'],
  AUTOMATION_WALLET_SIGNATURE_MISMATCH: ['what came back signed was not what was asked, so it was not used', 'o que voltou assinado não era o que foi pedido, então não foi usado'], AUTOMATION_WALLET_CODE_PRESENT: ['the automation wallet is no longer a plain account', 'a carteira de automação não é mais uma conta simples'],
  SUBMISSION_REPLACED: ['another transaction used its nonce', 'outra transação usou o mesmo nonce'],
  SUBMISSION_UNCONFIRMED: ['the network has not confirmed it', 'a rede ainda não confirmou'],
  SUBMISSION_STALE: ['the sending window ended', 'o prazo de envio terminou'],
  SUBMISSION_WITHHELD: ['the checks no longer allow sending', 'as verificações não permitem mais o envio'],
  AUTOMATION_WALLETS_OFF: ['automatic mode is off', 'o modo automático está desligado'],
  EXECUTION_PAUSE_CONFIGURATION_INVALID: ['the execution pause could not be verified', 'não foi possível verificar a pausa das execuções'],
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
  const sent = code === 'SUBMISSION_REVERTED';
  return [pt ? `não foi executada${why ? `: ${why}` : ''}.` : `did not run${why ? `: ${why}` : ''}.`, sent ? pt ? 'O valor não saiu da carteira. A taxa de rede foi paga.' : 'The amount did not leave the wallet. The network fee was paid.' : pt ? 'Nada foi enviado.' : 'Nothing was sent.'];
}

/** What this deployment serves automatically (`availability.automationWallet`). */
export type AutomaticAvailability = { readonly unavailable: string | null; readonly chains: readonly string[] };
/** The part of an automation that decides it, as a form holds it before it is complete: an empty network or no plan yet is not a refusal. */
export type AutomaticSubject = { readonly kind: string; /** A condition with several parts, or a Guardian. */ readonly several?: boolean;
  readonly action: { readonly kind: 'ROUTE' } | { readonly kind: 'SUPPLY'; readonly network: string } | { readonly kind: 'PLAN'; readonly strategy: StrategyInput | null } | { readonly kind: 'SAVED_WORKFLOW' } | null };
/**
 * Why this automation cannot be automatic, or null. What the screens say before anything is asked of the server, which decides (`delegation/automation-wallet-service.ts` read): this never makes
 * something available that the server refuses, and a difference between the two only shows the server's reason later.
 */
export function automaticIssue(subject: AutomaticSubject, namespace: string, where: AutomaticAvailability | null | undefined): string | null {
  if (!where) return 'AUTOMATION_WALLETS_OFF';
  if (where.unavailable) return where.unavailable;
  if (namespace !== 'eip155') return 'AUTOMATION_WALLET_EVM_ONLY';
  const { action } = subject;
  if (subject.kind === 'DAILY_WATCH' || subject.several || !action) return 'DELEGATION_NOT_APPLICABLE';
  if (action.kind === 'ROUTE') return 'AUTOMATION_WALLET_SWAP_UNSUPPORTED';
  if (action.kind === 'SAVED_WORKFLOW') return 'DELEGATED_SAVED_WORKFLOW_NOT_IMPLEMENTED';
  const steps = action.kind === 'PLAN' ? action.strategy ? stepsOf(action.strategy) : [] : [], step = steps[0], network = action.kind === 'SUPPLY' ? action.network : step && 'network' in step ? step.network : '';
  if (steps.length > 1) return 'AUTOMATION_WALLET_ONE_STEP_ONLY';
  if (step) {
    if (step.action === 'swap') return 'AUTOMATION_WALLET_SWAP_UNSUPPORTED';
    if (step.action !== 'transfer' && step.action !== 'supply') return 'AUTOMATION_WALLET_ACTION_UNSUPPORTED';
    if ('asset' in step && step.asset === 'ETH') return 'AUTOMATION_WALLET_ASSET_UNSUPPORTED';
  }
  if (!network) return null;
  const chain = networkIdentity(network)?.chain;
  return !chain?.startsWith('eip155:') ? 'AUTOMATION_WALLET_EVM_ONLY' : where.chains.includes(chain) ? null : 'AUTOMATION_WALLET_CHAIN_OFF';
}

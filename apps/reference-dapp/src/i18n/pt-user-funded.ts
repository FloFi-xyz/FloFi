// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIVERSAL-WORKFLOW-002: user-funded execution groups on the approval page — the owner's own wallet authorizes and pays. */
export const portugueseUserFunded: Readonly<Record<string, string>> = {
  'FloFi no longer executes steps from its own account: your own wallet pays every fee.': 'A FloFi não executa mais etapas a partir da própria conta: a sua carteira paga todas as taxas.',
  'Ask every time runs one-step workflows. This workflow has {0} steps: run it from the Canvas, where your own wallet confirms and pays for each step.':
    'Perguntar sempre executa fluxos de uma etapa. Este fluxo tem {0} etapas: execute-o a partir do Canvas, onde a sua própria carteira confirma e paga cada etapa.',
  'A dependent step spends what an earlier step actually delivered (after reconciliation), capped by its own amount.':
    'Uma etapa dependente gasta o que uma etapa anterior realmente entregou (após a reconciliação), limitado ao seu próprio valor.',
  'Automatic execution is retired: finish any remaining step from your own wallet; FloFi will not continue this execution.':
    'A execução automática foi desativada: conclua as etapas restantes com a sua própria carteira; a FloFi não continuará esta execução.',
  'Automatic execution is retired: it ran from FloFi\'s account, and FloFi never pays your network fees. Choose "Ask every time": your own wallet confirms and pays.':
    'A execução automática foi desativada: ela rodava a partir da conta da FloFi, e a FloFi nunca paga as suas taxas de rede. Escolha "Perguntar sempre": a sua própria carteira confirma e paga.',
  'One wallet confirmation (atomic batch)': 'Uma confirmação na carteira (lote atômico)',
  'One signature now; FloFi relays it when due': 'Uma assinatura agora; a FloFi a encaminha quando chegar a vez',
  'One wallet confirmation per step': 'Uma confirmação na carteira por etapa',
  'One Solana signing request for every transaction': 'Um pedido de assinatura Solana para todas as transações',
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P04): several Solana steps with FloFi Wallet.
  'One FloFi Wallet confirmation per transaction': 'Uma confirmação na FloFi Wallet por transação',
  'FloFi Wallet confirms each Solana transaction separately, one after another. Steps already confirmed stay done.':
    'A FloFi Wallet confirma cada transação Solana separadamente, uma depois da outra. As etapas já confirmadas continuam feitas.',
  'You can authorize it again in about a minute, once the earlier request has expired.': 'Você pode autorizar de novo em cerca de um minuto, quando o pedido anterior expirar.',
  'Nothing was sent. The request FloFi prepared earlier for this step can still land on Solana for a short time, so FloFi asks your wallet again only once it no longer can. Try again in a minute.':
    'Nada foi enviado. O pedido que a FloFi preparou antes para esta etapa ainda pode ser executado na Solana por pouco tempo, então a FloFi só pede de novo à sua carteira quando ele não puder mais ser executado. Tente de novo em um minuto.',
  'FloFi cannot check yet whether the earlier request of this step ran on Solana, so it does not ask your wallet again. Try again in a minute.':
    'A FloFi ainda não consegue verificar se o pedido anterior desta etapa foi executado na Solana, então não pede de novo à sua carteira. Tente de novo em um minuto.',
  'A transaction you signed earlier for this step ran on Solana outside FloFi, so FloFi will not ask your wallet again. Check your wallet\'s activity, then end the workflow.':
    'Uma transação que você assinou antes para esta etapa foi executada na Solana fora da FloFi, então a FloFi não vai pedir de novo à sua carteira. Confira a atividade da sua carteira e depois encerre o workflow.',
  'FloFi cannot prove from the chain that the earlier request of this step never ran, so it will not ask your wallet again. Check your wallet\'s activity, then end the workflow.':
    'A FloFi não consegue provar pela rede que o pedido anterior desta etapa nunca foi executado, então não vai pedir de novo à sua carteira. Confira a atividade da sua carteira e depois encerre o workflow.',
  // MASTER-003 (P03): the same for a Solana group another wallet signs.
  'FloFi sent nothing. The request it prepared earlier can still land on Solana for a short time, so FloFi asks your wallet again only once it no longer can. Try again in a minute.':
    'A FloFi não enviou nada. O pedido que ela preparou antes ainda pode ser executado na Solana por pouco tempo, então a FloFi só pede de novo à sua carteira quando ele não puder mais ser executado. Tente de novo em um minuto.',
  'FloFi cannot check yet whether its earlier request ran on Solana, so it does not ask your wallet again. Try again in a minute.':
    'A FloFi ainda não consegue verificar se o pedido anterior dela foi executado na Solana, então não pede de novo à sua carteira. Tente de novo em um minuto.',
  'A transaction you signed for the earlier request ran on Solana outside FloFi, and FloFi could not record which step it completed, so it will not ask your wallet again. Check your wallet\'s activity, then end the workflow.':
    'Uma transação que você assinou para o pedido anterior foi executada na Solana fora da FloFi, e a FloFi não conseguiu registrar qual etapa ela concluiu, então não vai pedir de novo à sua carteira. Confira a atividade da sua carteira e depois encerre o workflow.',
  'FloFi cannot prove from the chain that its earlier request never ran, so it will not ask your wallet again. Check your wallet\'s activity, then end the workflow.':
    'A FloFi não consegue provar pela rede que o pedido anterior dela nunca foi executado, então não vai pedir de novo à sua carteira. Confira a atividade da sua carteira e depois encerre o workflow.',
  'Your wallet already ran at least one of these steps on Solana. FloFi recorded what ran as completed and never asks for it again. Continue with any step that is left.':
    'Sua carteira já executou na Solana pelo menos uma destas etapas. A FloFi registrou o que foi executado como concluído e nunca pede de novo. Continue com as etapas que faltam, se houver.',
  'The prepared transaction is not exactly this step, so FloFi did not ask your wallet to sign it. Nothing was signed or sent.':
    'A transação preparada não é exatamente esta etapa, então a FloFi não pediu a assinatura à sua carteira. Nada foi assinado nem enviado.',
  'One Solana signing request now': 'Um pedido de assinatura Solana agora',
  'One Solana prompt per step': 'Um pedido Solana por etapa',
  // Group states: specific wording (the generic 'Planned' / 'Prepared' / 'Submitted' keys belong to other surfaces' translations).
  'Your wallet does not hold enough of this network\'s native token to pay the fees of this group. Add funds to your own wallet, then try again.':
    'A sua carteira não tem o token nativo desta rede em quantidade suficiente para pagar as taxas deste grupo. Adicione fundos à sua própria carteira e tente novamente.',
  'A group of this workflow may still be executing from your wallet. Wait until it is reconciled, then try again.':
    'Um grupo deste fluxo ainda pode estar em execução a partir da sua carteira. Aguarde a reconciliação e tente novamente.',
  'This group can be authorized only when it becomes due, after the previous group reconciled.': 'Este grupo só pode ser autorizado quando chegar a vez dele, depois que o grupo anterior for reconciliado.',
  'This preparation expired. Authorize again to get fresh quotes.': 'Esta preparação expirou. Autorize novamente para obter cotações novas.',
  'This group needs your address to already be a smart account on this network.': 'Este grupo exige que o seu endereço já seja uma conta inteligente nesta rede.',
  // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P01): FloFi Wallet's own batch, one transaction FloFi records before it sends it.
  'FloFi Wallet confirms each step of this workflow separately.': 'A FloFi Wallet confirma cada etapa deste fluxo separadamente.',
  'One FloFi Wallet confirmation, if your address can batch': 'Uma confirmação na FloFi Wallet, se o seu endereço puder agrupar',
  'Your address has another transaction waiting on this network, so FloFi did not ask you to confirm this batch. Try again when that transaction is confirmed.':
    'O seu endereço tem outra transação aguardando nesta rede, então a FloFi não pediu para você confirmar este lote. Tente de novo quando essa transação for confirmada.',
  'A step of this batch acts on your own address, so FloFi does not run it as a batch. Nothing was sent.':
    'Uma etapa deste lote age sobre o seu próprio endereço, então a FloFi não a executa em lote. Nada foi enviado.',
  'Another transaction of your address took this batch\'s place, so none of its steps ran.': 'Outra transação do seu endereço ocupou o lugar deste lote, então nenhuma etapa dele foi executada.',
  'The network did not include this batch before it expired, so none of its steps ran.': 'A rede não incluiu este lote antes de ele expirar, então nenhuma etapa dele foi executada.',
  'Your address is no longer the smart account this batch was prepared for. Nothing was sent. Review it again.':
    'O seu endereço não é mais a conta inteligente para a qual este lote foi preparado. Nada foi enviado. Revise de novo.',
  // MASTER-002 (P02): an address's first operation, paid in its own ETH.
  'The upgrade is an EIP-7702 delegation of this FloFi Wallet address on {0} to the open-source Simple7702Account contract, so every payment runs in one operation (all of them or none). You pay its network fee in ETH.':
    'A atualização é uma delegação EIP-7702 deste endereço da FloFi Wallet na {0} para o contrato de código aberto Simple7702Account, para que todos os pagamentos sejam feitos em uma única operação (todos ou nenhum). Você paga a taxa de rede em ETH.',
  'The part of this maximum that the fee does not use is not returned to your balance: it stays as this address\'s deposit in the EntryPoint contract, and FloFi does not withdraw it.':
    'A parte deste máximo que a taxa não usar não volta para o seu saldo: ela fica como depósito deste endereço no contrato EntryPoint, e a FloFi não o retira.',
  'Two signatures follow this first time: the upgrade, then the operation.': 'Nesta primeira vez, são duas assinaturas: a atualização e depois a operação.',
  'Network fee, at most {0}, from your ETH': 'Taxa de rede, no máximo {0}, do seu ETH',
  'After the upgrade, swaps from this address on Robinhood Chain need ETH for their network fee.': 'Depois da atualização, trocas deste endereço na Robinhood Chain precisam de ETH para a taxa de rede.',
  'One operation signed in FloFi Wallet (all payments or none); its network fee is paid from your ETH': 'Uma operação assinada na FloFi Wallet (todos os pagamentos ou nenhum); a taxa de rede é paga com o seu ETH',
  // MASTER-003 (P02): a plain address that upgrades itself in the transaction of its own first batch.
  'The upgrade is an EIP-7702 delegation of this FloFi Wallet address on {0} to the open-source Simple7702Account contract, so every payment runs in one transaction (all of them or none). You pay its network fee in ETH.':
    'A atualização é uma delegação EIP-7702 deste endereço da FloFi Wallet na {0} para o contrato de código aberto Simple7702Account, para que todos os pagamentos saiam em uma única transação (todos ou nenhum). Você paga a taxa de rede em ETH.',
  'Two signatures follow this first time: the upgrade you agree to here, then the transaction, which FloFi Wallet shows you. Later batches ask for one.':
    'Nesta primeira vez, são duas assinaturas: a atualização com que você concorda aqui e depois a transação, que a FloFi Wallet mostra para você. Os próximos lotes pedem uma.',
  'If the payments fail on the network, none of them is made, but the upgrade stays.':
    'Se os pagamentos falharem na rede, nenhum deles é feito, mas a atualização continua valendo.',
  'Two signatures: the smart-account upgrade, then the transaction': 'Duas assinaturas: a atualização para conta inteligente e depois a transação',
  'All {0} steps run as ONE transaction on {1} from your own address: two signatures in FloFi Wallet (the smart-account upgrade, then the transaction). Its network fee is paid from your ETH.':
    'As {0} etapas rodam como UMA transação na {1} a partir do seu próprio endereço: duas assinaturas na FloFi Wallet (a atualização para conta inteligente e depois a transação). A taxa de rede é paga com seu ETH.',
  'Two signatures: the smart-account upgrade, then the operation': 'Duas assinaturas: a atualização para conta inteligente e depois a operação',
  'This operation needs a higher network fee than the maximum you agreed to, so nothing was sent. Authorize again to see the new maximum.':
    'Esta operação precisa de uma taxa de rede maior que o máximo com que você concordou, então nada foi enviado. Autorize de novo para ver o novo máximo.',
  'FloFi did not send this request after its time window ended (it would only have failed and still cost you the network fee). It did not execute, and no network fee was taken.':
    'A FloFi não enviou este pedido depois que o prazo dele terminou (ele só falharia e ainda custaria a taxa de rede). Ele não foi executado e nenhuma taxa de rede foi cobrada.',
  'Signature 1 of 2: the smart-account upgrade you agreed to. It is used only inside this operation.': 'Assinatura 1 de 2: a atualização para conta inteligente com que você concordou. Ela só é usada dentro desta operação.',
  'Signature 2 of 2: the operation. FloFi relays it, and its network fee is paid from your ETH.': 'Assinatura 2 de 2: a operação. A FloFi a transmite, e a taxa de rede é paga com o seu ETH.',
  'All {0} steps run as ONE operation on {1} from your own address: two signatures in FloFi Wallet (the smart-account upgrade, then the operation), then FloFi relays it. Its network fee is paid from your ETH.':
    'As {0} etapas rodam como UMA operação na {1} a partir do seu próprio endereço: duas assinaturas na FloFi Wallet (a atualização para conta inteligente e depois a operação), e a FloFi a transmite. A taxa de rede é paga com o seu ETH.',
  'All {0} steps run in {2} wallet requests; a later group is asked when it becomes due.': 'As {0} etapas rodam em {2} pedidos à carteira; um grupo seguinte é pedido quando chegar a vez dele.',
  'FloFi Wallet did not finish this batch, so nothing was sent. Authorize it again.': 'A FloFi Wallet não concluiu este lote, então nada foi enviado. Autorize de novo.',
  'This batch changed while you were confirming it, so FloFi did not send it. Authorize it again.': 'Este lote mudou enquanto você o confirmava, então a FloFi não o enviou. Autorize de novo.',
  'Switch your wallet to the network of this group, then try again.': 'Troque a sua carteira para a rede deste grupo e tente novamente.',
  'The request was rejected in your wallet. Nothing was signed.': 'O pedido foi recusado na sua carteira. Nada foi assinado.',
  'Connect the Solana wallet of this workflow (the one you proved), then try again.': 'Conecte a carteira Solana deste fluxo (a que você comprovou) e tente novamente.',
  'Not signed yet': 'Ainda não assinado', 'Sent to the network': 'Enviado à rede',
  'Steps {0}–{1}': 'Etapas {0}–{1}', '{0} on {1}': '{0} em {1}', 'Authorize {0} now': 'Autorizar {0} agora',
  'Sign {0} now; FloFi relays it when it is due': 'Assinar {0} agora; a FloFi encaminha quando chegar a vez',
  'Authorize in groups with my own wallet (one wallet interaction)': 'Autorizar em grupos com a minha própria carteira (uma interação da carteira)',
  'Authorize in groups with my own wallet ({0} wallet interactions)': 'Autorizar em grupos com a minha própria carteira ({0} interações da carteira)',
  'Authorize in groups with my own wallet (at least {0} wallet interactions)': 'Autorizar em grupos com a minha própria carteira (pelo menos {0} interações da carteira)',
  'The grouping depends on what your wallet supports: FloFi asks your wallet before anything is signed, and a wallet that cannot batch confirms each step.':
    'O agrupamento depende do que a sua carteira suporta: a FloFi consulta a sua carteira antes de qualquer assinatura, e uma carteira que não agrupa confirma cada etapa.',
  'About {0} in network fees (an estimate; your wallet shows the final fee)': 'Cerca de {0} em taxas de rede (uma estimativa; a sua carteira mostra a taxa final)',
  'Waiting for your wallet to report the batch…': 'Aguardando a sua carteira informar o lote…',
  'The network did not include {0}. Its payments can no longer run, but it could still cost its network fee until you cancel it with one transaction from your own wallet.':
    'A rede não incluiu {0}. Os pagamentos não podem mais ser executados, mas a operação ainda pode custar a taxa de rede até você cancelá-la com uma transação da sua própria carteira.',
  'FloFi could not send {0}: this wallet needs ETH for the network fee. It is sent once the ETH arrives, or you can cancel it from your wallet.':
    'A FloFi não conseguiu enviar {0}: falta ETH nesta carteira para a taxa de rede. O envio acontece quando o ETH chegar, ou você pode cancelar pela sua carteira.',
  'FloFi could not send {0}, but your signature is still valid. Cancel it with one transaction from your own wallet to end it.':
    'A FloFi não conseguiu enviar {0}, mas a sua assinatura continua válida. Cancele com uma transação da sua própria carteira para encerrar.',
  'You signed {0} as an operation FloFi did not relay. It stays valid until you cancel it with one transaction from your own wallet.':
    'Você assinou {0} como uma operação que a FloFi não encaminhou. Ela continua válida até você cancelá-la com uma transação da sua própria carteira.',
  'Cancel the signed operation for {0} in my wallet': 'Cancelar na minha carteira a operação assinada de {0}',
  'Cancellation sent from your wallet ({0}). Once it is confirmed, the signed operation can never execute.':
    'Cancelamento enviado pela sua carteira ({0}). Depois de confirmado, a operação assinada nunca poderá ser executada.',
  'Something you already signed for this step is never replaced: end this workflow and start a new one.':
    'Algo que você já assinou para esta etapa nunca é substituído: encerre este fluxo e comece um novo.',
  'Enrollment is retired: FloFi no longer executes from its own account and never pays your network fees. Existing Credentials can still be revoked.':
    'A inscrição foi desativada: a FloFi não executa mais a partir da própria conta e nunca paga as suas taxas de rede. Credenciais existentes ainda podem ser revogadas.',
  'You authorize each group with your own wallet': 'Você autoriza cada grupo com a sua própria carteira',
  'Execution groups': 'Grupos de execução',
  'signed now': 'assinado agora', 'signed when it becomes due': 'assinado quando chegar a vez',
  'waits for the delivery of step {0}': 'aguarda a entrega da etapa {0}',
  'your wallet upgrades this account inside the same confirmation (one time)': 'a sua carteira atualiza esta conta na mesma confirmação (uma única vez)',
  'Your wallet pays every network fee. FloFi never pays, advances or reimburses gas.': 'A sua carteira paga todas as taxas de rede. A FloFi nunca paga, adianta nem reembolsa gás.',
  'Fees paid by {0}': 'Taxas pagas por {0}',
  'At most {0} in network fees': 'No máximo {0} em taxas de rede',
  'Network fees paid: {0}': 'Taxas de rede pagas: {0}',
  'Check my wallet for the batch': 'Verificar o lote na minha carteira',
  // Authorization plan notes (shown on the approval page and in chat).
  'Your own wallet pays every network fee; FloFi never pays, advances or reimburses gas.': 'A sua própria carteira paga todas as taxas de rede; a FloFi nunca paga, adianta nem reembolsa gás.',
  'One wallet interaction is not one transaction: a batch executes several steps in one transaction on one network; each network needs its own wallet authorization.':
    'Uma interação da carteira não é uma transação: um lote executa várias etapas numa transação em uma rede; cada rede precisa da sua própria autorização da carteira.',
  'Each group starts only after the previous one reconciled on chain.': 'Cada grupo só começa depois de o anterior ser reconciliado na rede.',
};

// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-UNIFIED-COPILOT-001: Credentials → Saved recipients and the Review's saved-name tag (pt-BR). New keys only.
 * BTC-NATIVE-001: Bitcoin Mainnet addresses in the address book (form copy, the 0040 refusal and the Bitcoin address suggestions). */
export const portugueseSavedRecipients: Readonly<Record<string, string>> = {
  'Saved recipients': 'Destinatários salvos',
  'Saved recipients are not available on this deployment yet.': 'Os destinatários salvos ainda não estão disponíveis nesta implantação.',
  'Sign in to save the addresses you send to in your FloFi account. Nothing is saved on this device.':
    'Entre para salvar na sua conta FloFi os endereços para os quais você envia. Nada é salvo neste dispositivo.',
  'Loading saved recipients…': 'Carregando destinatários salvos…',
  'A saved name is only a label for a public address. It is not proof of who owns the address and it authorizes nothing: every payment is still reviewed in full and signed in your own wallet.':
    'Um nome salvo é apenas um rótulo para um endereço público. Ele não prova quem é o dono do endereço e não autoriza nada: cada pagamento continua sendo revisado por completo e assinado na sua própria carteira.',
  'Save the addresses you send to under a name you recognize. Review still shows the full address.':
    'Salve os endereços para os quais você envia com um nome que você reconheça. A revisão continua mostrando o endereço completo.',
  'Add recipient': 'Adicionar destinatário',
  '{0} saved.': '{0} salvo.',
  'This address is already saved as {0}. Nothing was changed.': 'Este endereço já está salvo como {0}. Nada foi alterado.',
  'Public address': 'Endereço público',
  'Paste an EVM (0x…), Solana or Bitcoin (bc1…, 1… or 3…) address.': 'Cole um endereço EVM (0x…), Solana ou Bitcoin (bc1…, 1… ou 3…).',
  'Detected: {0} address': 'Detectado: endereço {0}',
  'This is not an EVM, Solana or Bitcoin address yet.': 'Isto ainda não é um endereço EVM, Solana ou Bitcoin.',
  'A saved Bitcoin address is used only as the destination of Buy Bitcoin (native BTC). FloFi does not connect Bitcoin wallets.':
    'Um endereço Bitcoin salvo só é usado como destino de Comprar Bitcoin (BTC nativo). A FloFi não conecta carteiras Bitcoin.',
  'Saved recipient: {0}': 'Destinatário salvo: {0}',
  'Save recipient': 'Salvar destinatário',
  'Recipient renamed.': 'Destinatário renomeado.',
  'Recipient name': 'Nome do destinatário',
  '{0} removed from your saved recipients. No wallet or funds were affected.': '{0} removido dos seus destinatários salvos. Nenhuma carteira ou fundo foi afetado.',
  'Remove {0} from your saved recipients? Only the saved name and address are removed; no wallet or funds are affected.':
    'Remover {0} dos seus destinatários salvos? Só o nome e o endereço salvos são removidos; nenhuma carteira ou fundo é afetado.',
  'Your account wallet': 'Carteira da sua conta',
  'Your saved name for this address. It is not proof of who controls it.': 'O nome que você salvou para este endereço. Não prova quem o controla.',
  // Closed codes (components/account/account-messages.ts).
  'Too many changes to saved recipients in a short time. Nothing changed. Wait a few minutes, then try again.':
    'Muitas alterações nos destinatários salvos em pouco tempo. Nada mudou. Aguarde alguns minutos e tente de novo.',
  'Saved recipients could not be reached. Nothing changed. Try again.': 'Não foi possível acessar os destinatários salvos. Nada mudou. Tente de novo.',
  'Use a name of 1–40 characters with letters or numbers. It cannot look like an address, a key or a card number, and it cannot be a network, a token or “my wallet”.':
    'Use um nome de 1–40 caracteres com letras ou números. Ele não pode parecer um endereço, uma chave ou um número de cartão, nem ser uma rede, um token ou “minha carteira”.',
  'Enter a valid EVM (0x…), Solana or Bitcoin (bc1…, 1… or 3…) address. Nothing was saved.': 'Informe um endereço EVM (0x…), Solana ou Bitcoin (bc1…, 1… ou 3…) válido. Nada foi salvo.',
  'Bitcoin addresses cannot be saved on this deployment yet. Nothing was saved.': 'Endereços Bitcoin ainda não podem ser salvos nesta implantação. Nada foi salvo.',
  'You already use this name for another recipient. Choose a different name.': 'Você já usa este nome para outro destinatário. Escolha um nome diferente.',
  'This address is already saved. Nothing was changed.': 'Este endereço já está salvo. Nada foi alterado.',
  'You have reached the limit of saved recipients. Remove one to add another.': 'Você atingiu o limite de destinatários salvos. Remova um para adicionar outro.',
  'That recipient is no longer saved in your account.': 'Esse destinatário não está mais salvo na sua conta.',
};

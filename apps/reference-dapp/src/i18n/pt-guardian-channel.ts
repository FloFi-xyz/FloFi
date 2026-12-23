// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-POSITION-GUARDIAN-001: what Telegram answers about Guardians (`domain/guardian-channel.ts`). Their state, figures and conditions carry the words of `pt-guardian-view.ts` and `automations/guardian.ts`. */
export const portugueseGuardianChannel: Readonly<Record<string, string>> = Object.freeze({
  'Open in FloFi': 'Abrir no FloFi',
  // To see
  'No Guardian needs your attention now.': 'Nenhum Guardian precisa da sua atenção agora.', 'Your Guardians were not checked yet.': 'Seus Guardians ainda não foram verificados.', 'None of these Guardians is checking now.': 'Nenhum destes Guardians está verificando agora.',
  'Nothing was recorded in the last day.': 'Nada foi registrado no último dia.', 'Nothing was recorded in the last {0} days.': 'Nada foi registrado nos últimos {0} dias.', 'Nothing was recorded yet.': 'Nada foi registrado ainda.',
  'Part of the history could not be read.': 'Parte do histórico não pôde ser lida.', 'The history of the others is in FloFi.': 'O histórico dos outros está no FloFi.',
  'This chat cannot read your Guardians. Open Agents in the FloFi app to see them.': 'Este chat não consegue ler seus Guardians. Abra Agentes no app FloFi para vê-los.',
  'Your Guardians could not be read now. Try again in a moment.': 'Seus Guardians não puderam ser lidos agora. Tente de novo em instantes.', 'You have no Guardians yet.': 'Você ainda não tem Guardians.',
  'There is no number {0} in that list.': 'Não há número {0} nessa lista.', 'None of your Guardians is about that.': 'Nenhum dos seus Guardians é sobre isso.',
  'FloFi does not read {0}, so no Guardian can watch it.': 'O FloFi não lê {0}, então nenhum Guardian pode acompanhar.',
  // To create
  'your time zone': 'seu fuso', 'This condition is a starting point.': 'Esta condição é um ponto de partida.', 'It prepares a workflow to {0}.': 'Ele prepara um fluxo para {0}.',
  'Create it in FloFi: the form opens filled in.': 'Crie no FloFi: o formulário abre preenchido.', 'Create it in FloFi. In the form, choose {0}.': 'Crie no FloFi. No formulário, escolha {0}.', 'the condition': 'a condição', 'what it watches': 'o que ele acompanha',
  'what to prepare': 'o que preparar', 'Create a Guardian in FloFi, on the Agents page.': 'Crie um Guardian no FloFi, na página Agentes.',
  'A link carries a price difference of up to {0}. A wider one is set in the form.': 'Um link leva uma diferença de preço de até {0}. Uma maior é definida no formulário.',
  // The same link, on the Agents page (`appv2/guardian-link.ts`)
  'Choose what it watches.': 'Escolha o que ele acompanha.', 'Pause this Guardian?': 'Pausar este Guardian?', 'Resume this Guardian?': 'Retomar este Guardian?', 'That link holds nothing FloFi can open.': 'Esse link não tem nada que o FloFi possa abrir.',
  // To change
  'To pause “{0}”, confirm in FloFi. It keeps running until then.': 'Para pausar “{0}”, confirme no FloFi. Ele continua ativo até lá.', 'To resume “{0}”, confirm in FloFi. It stays paused until then.': 'Para retomar “{0}”, confirme no FloFi. Ele continua pausado até lá.',
  'To delete “{0}”, confirm in FloFi. It keeps running until then.': 'Para excluir “{0}”, confirme no FloFi. Ele continua ativo até lá.', 'To delete “{0}”, confirm in FloFi.': 'Para excluir “{0}”, confirme no FloFi.',
  'To change “{0}”, confirm in FloFi. It stays as it is until then.': 'Para mudar “{0}”, confirme no FloFi. Ele continua como está até lá.', 'A Guardian is changed in FloFi, on the Agents page. Nothing was changed here.': 'Um Guardian é alterado no FloFi, na página Agentes. Nada foi alterado aqui.',
  'Change these in FloFi, on the Agents page. Nothing was changed here.': 'Altere estes no FloFi, na página Agentes. Nada foi alterado aqui.', 'Open “{0}” in FloFi to prepare the workflow.': 'Abra “{0}” no FloFi para preparar o fluxo.',
  'Open the Guardian or the position in FloFi to prepare the workflow.': 'Abra o Guardian ou a posição no FloFi para preparar o fluxo.',
});

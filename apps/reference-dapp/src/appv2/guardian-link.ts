// SPDX-License-Identifier: AGPL-3.0-only
'use client';
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P12, P13): what a link from Telegram or a connected app asks of the Agents page (`domain/guardian-link.ts`), as the form and the rows of this page take it. A new
 * Guardian opens the form filled in, an edit opens the saved one's form with what it changes, and a pause, a resume or a deletion asks on its row. Each still takes the owner's own button.
 *
 * The link is read once and taken out of the address, so opening the page again asks for nothing. The person's wallets may still have to be read: what it asks waits for them.
 */
import { useEffect, useState } from 'react';
import { leavesOf } from '../automations/expression';
import { placeOfMark, readGuardianLink, withLinkEdit, type GuardianLink, type GuardianLinkDraft, type GuardianLinkEdit } from '../domain/guardian-link';
import { scopeIn, walletKey, type GuardianSettings } from '../domain/guardian-view';
import { conditionParts, recipeDraft, type FormContext, type GuardianDraftForm } from './guardian-draft';

/** `count`: links opened in this visit, so the same one opened twice asks twice. `broken`: the last one was not one FloFi writes. */
export type OpenedLink = { readonly link: GuardianLink | null; readonly broken: boolean; readonly count: number };
export function useGuardianLink(): OpenedLink {
  const [opened, setOpened] = useState<OpenedLink>({ link: null, broken: false, count: 0 });
  useEffect(() => {
    const open = () => {
      const { hash, pathname, search } = window.location;
      if (!hash?.startsWith('#guardian=')) return;
      const link = readGuardianLink(hash);
      window.history.replaceState(window.history.state, '', pathname + search);
      setOpened(({ count }) => ({ link, broken: link === null, count: count + 1 }));
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, []);
  return opened;
}
const partsOf = (expression: GuardianSettings['expression']): Pick<GuardianDraftForm, 'conditions' | 'any' | 'hold' | 'every' | 'ids' | 'kept'> => {
  const parts = conditionParts(expression);
  return parts ? { ...parts, kept: null } : { conditions: [], any: false, hold: 0, every: expression.checkEveryMinutes, ids: { group: 'a1', hold: 's1' }, kept: expression };
};
/** Why the form does not hold all that was asked, as a catalog sentence or a closed code: the person has to choose it. */
export type LinkedDraft = { readonly draft: GuardianDraftForm; readonly open: 'Choose what it watches.' | 'CONDITION_WALLET_NETWORK_MISMATCH' | null };
/** A new draft with what the link says. `start`: the form's own beginning for this type, which keeps whatever the link left out. */
export function linkedDraft(start: GuardianDraftForm, link: GuardianLinkDraft, context: FormContext): LinkedDraft {
  const { scope, expression, mode, recipe, cooldownMinutes: cooldown, recovery } = link, kept: GuardianDraftForm = { ...start, ...expression ? partsOf(expression) : {}, mode, ...recipeDraft(recipe), cooldown, recovery };
  if (scope?.kind === 'POSITION') {
    const place = placeOfMark(scope.mark, context.options.filter(item => item.types.includes(link.type)).map(item => ({ ...item.scope, item })))?.item;
    return place ? { draft: { ...kept, position: place.key, wallets: [walletKey(place.owner)] }, open: null } : { draft: kept, open: 'Choose what it watches.' };
  }
  if (!scope) return { draft: kept, open: 'Choose what it watches.' };
  // The wallet on screen when it can hold what is watched, else the first that can. A health factor is Aave's, which lives in EVM wallets only.
  const health = expression !== null && leavesOf(expression.root).some(leaf => leaf.metric === 'HEALTH_FACTOR'), fits = context.wallets.filter(wallet => scopeIn(scope, wallet) !== null && (!health || wallet.namespace === 'eip155')).map(walletKey);
  if (!fits.length) return { draft: kept, open: 'CONDITION_WALLET_NETWORK_MISMATCH' };
  return { draft: { ...kept, wallets: start.wallets.some(key => fits.includes(key)) ? start.wallets : [fits[0]!], networks: scope.networks, protocols: scope.protocols, assets: scope.assets }, open: null };
}
/** A saved Guardian's draft with what the link changes. One the link was not written for stays as it is saved. */
export function editedDraft(saved: GuardianDraftForm, settings: GuardianSettings, edit: GuardianLinkEdit): GuardianDraftForm {
  const next = withLinkEdit(settings, edit);
  return next ? { ...saved, ...partsOf(next.expression), mode: next.mode, ...recipeDraft(next.recipe), cooldown: next.cooldownMinutes, recovery: next.recovery } : saved;
}

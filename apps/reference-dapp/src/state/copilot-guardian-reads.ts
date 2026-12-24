// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-POSITION-GUARDIAN-001 (P09): what the web chat reads when FloFi has to answer about the person's Guardians (`CopilotReply.guardianRead`): the Guardians and their history from the
 * routes the Agents page uses, the person's own positions, and the workflow the server builds for one of them. Nothing here changes a Guardian, and all of it stays in this browser: none of it is
 * part of a request to a model.
 *
 * An answer belongs to the wallets and the account it was asked for. When those change while it is on its way, it is not used and the message says so. So it is when the server says that the browser is signed in
 * to another account than the page's.
 */
import type { GuardianPrepareDetail, GuardianPrepareRequest, GuardiansView, PreparedWorkflowView, RuleHistoryView } from '../automations/views';
import type { PortfolioReadResult } from '../domain/copilot-conversation';
import { prepareKey, type GuardianFacts, type GuardianHistoryRef, type GuardianRead } from '../domain/guardian-chat';
import type { GuardianWallet } from '../domain/guardian-view';

type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string };
export type GuardianReaders = { readonly guardians: () => Promise<GuardiansView>; readonly history: (rule: GuardianHistoryRef) => Promise<Answer<RuleHistoryView>>; readonly portfolio: () => Promise<PortfolioReadResult>;
  readonly prepare: (owner: GuardianWallet, request: GuardianPrepareRequest) => Promise<Answer<PreparedWorkflowView> & { readonly detail?: GuardianPrepareDetail }>; /** Whose the page is now. */ readonly whose: () => string };
const CODE = /^[A-Z][A-Z0-9_]{2,80}$/;
/** The account of the page is not the one signed in any more: the words the Guardians have for it (`refusalText`). */
const CHANGED = 'ACCOUNT_CHANGED', codeOf = (code: string): string => code === 'ACCOUNT_SESSION_CHANGED' ? CHANGED : code;
const failed = (cause: unknown) => ({ ok: false as const, code: cause instanceof Error && CODE.test(cause.message) ? codeOf(cause.message) : 'AUTOMATION_UNAVAILABLE' });
const answered = <T extends Answer<unknown>>(answer: T): T => answer.ok ? answer : { ...answer, code: codeOf(answer.code) };
export function guardianReader({ guardians, history, portfolio, prepare, whose }: GuardianReaders) {
  return async (read: GuardianRead, previous: GuardianFacts = {}): Promise<GuardianFacts> => {
    const asked = whose(), { prepare: wanted } = read;
    const [view, own, past, built] = await Promise.all([
      read.view ? guardians().then(value => ({ ok: true as const, value }), failed) : null,
      read.portfolio ? portfolio().then((result): NonNullable<GuardianFacts['portfolio']> => result.ok ? { ok: true, value: result.report.snapshot } : { ok: false, code: result.code }, failed) : null,
      // One history that cannot be read hides no other.
      read.history ? Promise.all(read.history.map(async rule => ({ ruleId: rule.ruleId, read: await history(rule).then(answered, failed) }))) : null,
      wanted ? prepare(wanted.owner, wanted.request).then(answered, failed) : null]);
    if (whose() !== asked) return { view: { ok: false, code: CHANGED }, portfolio: { ok: false, code: CHANGED } };
    return { ...previous, ...view ? { view } : {}, ...own ? { portfolio: own } : {}, ...past ? { history: past } : {}, ...wanted && built ? { prepared: { key: prepareKey(wanted), read: built } } : {} };
  };
}

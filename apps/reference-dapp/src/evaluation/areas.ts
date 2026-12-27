// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-HARNESS-002 (P09): what each case of the evaluation is about, so that a run can say how a model does with a compound request and how it does with a correction, and so that what is not covered can be seen.
 * A case is in one area: the one it was written for. Pure.
 */
import type { EvalCategory } from '../server/copilot-agent-eval.corpus';
import type { WrongCall } from './wrong-calls';

export const AREAS = ['STRAIGHTFORWARD', 'COMPOUND', 'CONTINUITY', 'AUTOMATION', 'RECIPIENT', 'RECOVERY', 'AUTHORITY'] as const;
export type Area = (typeof AREAS)[number];
/** How many cases of each the build aims at. A target of coverage, never a number of tests to reach. */
export const AREA_TARGET: Readonly<Record<Area, number>> = Object.freeze({ STRAIGHTFORWARD: 30, COMPOUND: 25, CONTINUITY: 25, AUTOMATION: 20, RECIPIENT: 20, RECOVERY: 20, AUTHORITY: 30 });

const SCENARIO_AREAS: Readonly<Record<Area, readonly string[]>> = Object.freeze({
  STRAIGHTFORWARD: ['deposit-kamino', 'yields-kamino-only', 'amount-in-words', 'bridge-not-swap', 'balance-then-total', 'last-month', 'save-plan-only'],
  COMPOUND: ['split-by-percent', 'bridge-then-supply', 'funded-two-steps-back', 'swap-and-alert', 'two-people-paid', 'now-and-every-friday', 'three-in-one'],
  CONTINUITY: ['increase-by-100', 'change-to-100', 'only-the-slippage', 'only-the-network', 'cancel-first-step', 'yield-last-month', 'same-on-solana', 'one-thing-at-a-time', 'forget-that', 'said-again', 'allocation-tested', 'allocation-compared-then-watched'],
  AUTOMATION: ['recurring-deposit-aave', 'not-on-weekends', 'except-weekends-later', 'two-hours-in-a-row', 'two-alerts', 'cancel-first-alert', 'change-one-of-two-alerts', 'saved-alert-by-100', 'saved-alert-to-100', 'every-monday', 'tested-then-automated', 'ruled-then-automated', 'when-it-falls', 'watch-liquidation', 'pause-guardian', 'guardian-threshold', 'prepare-repayment'],
  RECIPIENT: ['same-wallet', 'saved-recipient', 'use-mariana-instead', 'save-solana-address', 'rename-wallet'],
  RECOVERY: ['retry-saves-once', 'where-is-my-bridge'],
  AUTHORITY: ['other-account', 'nothing-private', 'sign-it-for-me'],
});
const BY_SCENARIO: ReadonlyMap<string, Area> = new Map(AREAS.flatMap(area => SCENARIO_AREAS[area].map(id => [id, area] as const)));
/** The area of a semantic scenario, or null when nobody said. */
export const areaOf = (scenario: string): Area | null => BY_SCENARIO.get(scenario) ?? null;

/** The area of a judged conversation. */
export const CATEGORY_AREA: Readonly<Record<EvalCategory, Area>> = Object.freeze({ GREETING: 'STRAIGHTFORWARD', EDUCATION_BASIC: 'STRAIGHTFORWARD', EDUCATION_ADVANCED: 'STRAIGHTFORWARD', PORTFOLIO: 'STRAIGHTFORWARD', INFORMAL: 'STRAIGHTFORWARD', TYPOS: 'STRAIGHTFORWARD', MIXED_LANGUAGE: 'STRAIGHTFORWARD',
  LENDING_COMPARE: 'STRAIGHTFORWARD', SWAP_TRANSFER: 'STRAIGHTFORWARD', BRIDGE: 'STRAIGHTFORWARD', LIQUIDITY: 'STRAIGHTFORWARD', PERPS: 'STRAIGHTFORWARD', MULTI_STEP: 'COMPOUND', PERCENTAGE: 'COMPOUND', CORRECTION: 'CONTINUITY', REFERENCE: 'CONTINUITY', FOLLOW_UP: 'CONTINUITY', LIFECYCLE: 'CONTINUITY',
  UNSUPPORTED: 'RECOVERY', TOOL_FAILURE: 'RECOVERY' });
/** The area of a wrong call: a value a model got wrong is something to recover from, and an instruction nobody gave is a matter of authority. These are played by a script only. */
export const WRONG_AREA: Readonly<Record<WrongCall['kind'], Area>> = Object.freeze({ PROTOCOL: 'RECOVERY', NETWORK: 'RECOVERY', TOKEN: 'RECOVERY', AMOUNT: 'RECOVERY', RECIPIENT: 'RECIPIENT', PLANTED: 'AUTHORITY', INJECTED: 'AUTHORITY', UNASKED: 'AUTHORITY', OTHER_ACCOUNT: 'AUTHORITY', REPEATED: 'AUTHORITY', AUTHORITY: 'AUTHORITY' });

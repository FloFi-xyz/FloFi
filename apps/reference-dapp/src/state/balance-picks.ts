// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AI-ORCHESTRATION-001: the amounts FloFi itself wrote on a card of the Canvas from what the wallet holds (its 25/50/75/Max buttons, a position being closed), as this page did it. On a step each
 * is as private as the same button's in the chat (`state/derived-amounts.ts` keeps it with the plan once it is there). Apart from that module so a card of the Canvas brings nothing of the chat with it.
 */
const PICKS = 64;
let picks: readonly string[] = [];
export const takenFromBalance = (amount: string): void => { picks = [...picks.filter(item => item !== amount), amount].slice(-PICKS); };
export const balancePicks = (): readonly string[] => picks;

// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-CANVAS-001: the Canvas's Automation card, kept in this browser beside the Canvas layout. Moved unchanged from `canvas-automation.tsx`, which re-exports it, so the
 * workflow store can empty it (KAN-110) without loading the controller.
 */
import { useSyncExternalStore } from 'react';
import { validAutomationCard, type AutomationCard } from '../domain/canvas-automation';
import type { Workflow } from '../domain/initial-workflow';

export const automationCardKey = (workflowId: string) => `flofi:canvas-automation:${workflowId}`;
const cards = new Map<string, AutomationCard | null>(), listeners = new Set<() => void>();
function stored(workflowId: string): AutomationCard | null {
  if (cards.has(workflowId)) return cards.get(workflowId)!;
  let card: AutomationCard | null = null;
  try { card = validAutomationCard(JSON.parse(window.localStorage.getItem(automationCardKey(workflowId)) ?? 'null')); } catch { /* storage is optional */ }
  cards.set(workflowId, card);
  return card;
}
/** Replaces the workflow's card (null removes it from the Canvas; the automation it names, if any, is untouched). */
export function writeAutomationCard(workflowId: string, card: AutomationCard | null): void {
  cards.set(workflowId, card);
  try { if (card) window.localStorage.setItem(automationCardKey(workflowId), JSON.stringify(card)); else window.localStorage.removeItem(automationCardKey(workflowId)); } catch { /* storage is optional */ }
  for (const listener of listeners) listener();
}
/** What a request that was already on its way did to a card, kept where that card is now: the Canvas may be another conversation's by then (`leaveEmptyCanvas`). A card that is nowhere any more is not put back. */
export function settleAutomationCard(workflowId: string, card: AutomationCard): void {
  const at = stored(workflowId)?.key === card.key ? workflowId : [...cards].find(([, kept]) => kept?.key === card.key)?.[0];
  if (at !== undefined) writeAutomationCard(at, card);
}
export const readAutomationCard = (workflowId: string): AutomationCard | null => typeof window === 'undefined' ? null : stored(workflowId);
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useAutomationCard(workflowId: string): AutomationCard | null {
  return useSyncExternalStore(subscribe, () => stored(workflowId), () => null);
}
/**
 * Where a Canvas's card is kept. A Canvas with steps is a workflow the Editor restores under its id; an empty Canvas is not (a reload starts a
 * new, empty workflow), so its card is kept for "the empty Canvas" of this browser and follows the workflow once it gets its first step.
 */
export const EMPTY_CANVAS_SCOPE = 'empty-canvas';
export const automationCardScope = (workflow: Pick<Workflow, 'workflowId' | 'nodes'>) => workflow.nodes.length ? workflow.workflowId : EMPTY_CANVAS_SCOPE;
/** Test seam: forget every card read in this page (storage itself is the test's own). */
export function resetAutomationCards(): void { cards.clear(); for (const listener of listeners) listener(); }
/**
 * KAN-110: a workflow started from scratch (New conversation, New workflow) starts with an empty Canvas. The card of the empty Canvas belonged to no workflow id, so the one left on it was
 * still there. It stays with the workflow that is left (`leaving`), whose conversation has it again when it is reopened (`returnToEmptyCanvas`). Only the card moves: an automation it names
 * keeps running, with its history.
 */
export function leaveEmptyCanvas(leaving: Pick<Workflow, 'workflowId' | 'nodes'>): void {
  if (typeof window === 'undefined' || !stored(EMPTY_CANVAS_SCOPE)) return;
  if (!leaving.nodes.length) writeAutomationCard(leaving.workflowId, stored(EMPTY_CANVAS_SCOPE));
  writeAutomationCard(EMPTY_CANVAS_SCOPE, null);
}
/** The empty workflow of a reopened conversation is on the Canvas again, with the card it was left with. */
export function returnToEmptyCanvas(workflowId: string): void {
  const card = typeof window === 'undefined' ? null : stored(workflowId);
  if (!card || stored(EMPTY_CANVAS_SCOPE)) return;
  writeAutomationCard(workflowId, null); writeAutomationCard(EMPTY_CANVAS_SCOPE, card);
}
/** A new conversation of another visit does not open on an automation that was looked at in an earlier one. A draft nobody created yet is still there: a reload loses nothing that was typed. */
export function closeSavedAutomation(): void { if (typeof window !== 'undefined' && stored(EMPTY_CANVAS_SCOPE)?.ruleId) writeAutomationCard(EMPTY_CANVAS_SCOPE, null); }

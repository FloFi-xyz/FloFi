// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-STRATEGY-INTELLIGENCE-001: the time zone of a person's device, by the name this runtime knows it under. A leaf: the recurring purchases and the allocations that are tested on past prices both read it. Pure. */
import type { Schedule } from '../automations/schedule.ts';
import { ruleTimeZone } from './copilot-automation.ts';

/**
 * The clock of a device by the name this runtime lists it under, or null where no automation can be on it. Browsers and servers name some zones differently (Asia/Kolkata, Asia/Calcutta): a scenario keeps
 * the name its device gives, and only the calendar reads it by this one.
 */
export function listedZone(zone: string): string | null {
  if (ruleTimeZone(zone)) return zone;
  try { const own = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone; return ruleTimeZone(own) ? own : null; } catch { return null; }
}
/** A schedule as this runtime's calendar takes it. */
export const onListedZone = <T extends Schedule>(schedule: T): T => ({ ...schedule, timezone: listedZone(schedule.timezone) ?? schedule.timezone });

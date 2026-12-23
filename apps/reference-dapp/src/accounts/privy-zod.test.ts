// SPDX-License-Identifier: AGPL-3.0-only
/**
 * MASTER-003 P01: `@privy-io/api-base` 1.12.0 asked for zod ^3.25.76 (GHSA-mrhx-c7xc-m3w5, high; no fixed 3.x exists), so FloFi gave it zod 4.6.6. Since
 * 2.x it depends on nothing. This loads the installed package exactly as Privy's SDK does: no zod comes back with Privy, and the error codes FloFi reads
 * (privy-context.tsx `privyErrorCode`) are still the SDK's own.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Resolved from Privy's React SDK, which depends on it (the app itself does not).
const fromPrivy = createRequire(createRequire(import.meta.url).resolve('@privy-io/react-auth'));
function manifest(entry: string, name: string): { version: string; dependencies?: Record<string, string> } {
  for (let root = dirname(entry); root !== dirname(root); root = dirname(root)) {
    try { const found = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); if (found.name === name) return found; } catch { /* keep looking up */ }
  }
  throw new Error(`${name} is not installed`);
}

describe('@privy-io/api-base as Privy’s SDK loads it', () => {
  it('brings no zod of its own, in any package of Privy’s SDK', () => {
    for (const name of ['@privy-io/api-base', '@privy-io/js-sdk-core', '@privy-io/ethereum', '@privy-io/routes'])
      expect(Object.keys(manifest(fromPrivy.resolve(name), name).dependencies ?? {}), name).not.toContain('zod');
    expect(Object.keys(manifest(fromPrivy.resolve('@privy-io/js-sdk-core'), '@privy-io/js-sdk-core').dependencies ?? {})).toContain('@privy-io/api-base');
  });
  it('still names the refusals FloFi tells apart', () => {
    const { PrivyErrorCode } = fromPrivy('@privy-io/api-base') as { PrivyErrorCode: Record<string, string> };
    expect(Object.values(PrivyErrorCode)).toEqual(expect.arrayContaining(['linked_to_another_user', 'account_transfer_required', 'cannot_link_more_of_type']));
  });
});

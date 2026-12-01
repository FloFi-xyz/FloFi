// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-SECURITY-HARDENING-001: every FloFi-owned paid inference path passes the distributed admission (`copilot-admission.ts`).
 *
 * Paid provider calls exist only behind the two provider transports (`createOpenAITransport`, `createAnthropicTransport`, reached through
 * `createProviderTransport`) and only the two interpreters call a transport (`interpretCopilotV2`, legacy `interpretCopilot`). This test pins
 * which production modules may create a provider transport or run an interpreter, and requires an `admission` in every interpreter call that
 * is not replay. A new paid surface therefore fails here until it is admitted (and reviewed).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const app = fileURLToPath(new URL('../../', import.meta.url));
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' || name === 'testdata' ? [] : sources(path);
    return /\.(?:ts|tsx|mjs)$/.test(name) && !/\.(?:test|spec)\.tsx?$|test-harness\.ts$|\.fixture\./.test(name) ? [path] : [];
  });
}
const files = [...sources(join(app, 'src')), ...sources(join(app, 'backend'))].map(path => ({ path: relative(app, path), text: readFileSync(path, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '') }));
/** The argument text of each call of `name(` in `text` (balanced parentheses). */
function calls(text: string, name: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(new RegExp(`(?<![\\w.])${name}\\(`, 'g'))) {
    let depth = 0, i = match.index! + match[0].length - 1;
    for (; i < text.length; i += 1) { if (text[i] === '(') depth += 1; else if (text[i] === ')' && --depth === 0) break; }
    found.push(text.slice(match.index! + match[0].length, i));
  }
  return found;
}
const callers = (name: string) => files.filter(file => calls(file.text, name).length && !new RegExp(`function ${name}\\b`).test(file.text)).map(file => file.path).sort();

describe('BUILD-FLOFI-SECURITY-HARDENING-001 paid inference admission coverage', () => {
  it('only the admitted entry points create a provider transport', () => {
    expect([...new Set([...callers('createProviderTransport'), ...callers('createOpenAITransport'), ...callers('createAnthropicTransport')])].sort()).toEqual([
      'src/admin/settings-http.ts', 'src/app/copilot-action.ts', 'src/channels/core/interpreter.ts', 'src/server/copilot-providers.ts']);
    // copilot-providers.ts only dispatches between the two transports (createProviderTransport itself).
    const providers = files.find(file => file.path === 'src/server/copilot-providers.ts')!;
    expect(calls(providers.text, 'createOpenAITransport').length + calls(providers.text, 'createAnthropicTransport').length).toBeGreaterThan(0);
    expect(calls(providers.text, 'interpretCopilotV2')).toEqual([]);
  });

  it('every non-replay interpretation carries an admission', () => {
    expect(callers('interpretCopilotV2')).toEqual(['src/admin/settings-http.ts', 'src/app/copilot-action.ts', 'src/channels/core/interpreter.ts']);
    expect(callers('interpretCopilot')).toEqual(['src/app/copilot-action.ts']);
    const unadmitted: string[] = [];
    for (const file of files) {
      for (const name of ['interpretCopilotV2', 'interpretCopilot', 'interpret', 'interpretWithMetrics']) {
        for (const args of calls(file.text, name)) {
          const live = /mode:\s*'live'/.test(args) || /createProviderTransport|createOpenAITransport/.test(args);
          if (live && !/\badmission\b/.test(args)) unadmitted.push(`${file.path}: ${name}(${args.slice(0, 80).replace(/\s+/g, ' ')}…)`);
        }
      }
    }
    expect(unadmitted).toEqual([]);
  });

  it('the web action checks the verified account before admission, settings and the provider', () => {
    const action = files.find(file => file.path === 'src/app/copilot-action.ts')!.text;
    const live = action.slice(action.indexOf("process.env.FLOFI_COPILOT === 'live'"));
    const order = ['verifiedAccount(', "'COPILOT_SIGN_IN_REQUIRED'", 'copilotAdmissionGate(', 'await live()', 'createProviderTransport('].map(marker => live.indexOf(marker));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

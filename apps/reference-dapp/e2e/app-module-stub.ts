// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-CI-RELIABILITY-001: the source of a stub that stands for modules of `src/app` in a browser-only component bundle. `given` answers what
 * the harness uses. Every other value the real modules export is there too and refuses when it is called: a new export no longer breaks the bundle
 * of a spec that never calls it. The refusal is also thrown on its own, so the spec's `pageerror` check sees a call the component catches.
 */
import { readFileSync } from 'node:fs';

export function appModuleStub(modules: readonly string[], given: string): string {
  const exported = modules.flatMap(name => {
    const found = [...readFileSync(new URL(`../src/app/${name}.ts`, import.meta.url), 'utf8').matchAll(/^export (?:async function|function|const) (\w+)/gm)].map(match => match[1]!);
    if (!found.length) throw new Error(`APP_MODULE_STUB_FOUND_NO_EXPORT: ${name}`);
    return found;
  });
  return [given, ...exported.filter(name => !given.includes(`export const ${name} =`))
    .map(name => `export const ${name} = () => { const error = new Error('Unexpected call in a component fixture: ${name}'); queueMicrotask(() => { throw error; }); throw error; };`)].join('\n');
}

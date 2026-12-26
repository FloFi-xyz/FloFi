// SPDX-License-Identifier: AGPL-3.0-only
/** What tells one proposed automation from another when one of them changes: the engine and the page have to read it alike. Pure, and of no surface: a chat channel reads it too. */
type Watched = import('../automations/definition').AutomationInput;
/** What an automation is about, and how it watches it: its assets, and the kind of each comparison. Its numbers, names and hours are none of it. */
export function aboutOf(input: Watched): { readonly assets: string; readonly watched: string } {
  const assets = new Set<string>(), watched: string[] = [];
  const read = (value: unknown, key = ''): void => {
    if (Array.isArray(value)) { for (const item of value) read(item, key); return; }
    if (!value || typeof value !== 'object') { if ((key === 'asset' || key === 'assets' || key === 'address') && typeof value === 'string') assets.add(value.toLowerCase()); return; }
    const { comparison, metric } = value as { readonly comparison?: unknown; readonly metric?: unknown };
    if (typeof comparison === 'string') watched.push(`${typeof metric === 'string' ? metric : ''} ${comparison}`);
    for (const [name, item] of Object.entries(value)) read(item, name);
  };
  read(input);
  return { assets: [...assets].sort().join(), watched: watched.sort().join() };
}

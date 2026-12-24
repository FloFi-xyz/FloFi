// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AI-ORCHESTRATION-001: which meanings of the person's words travel with a request. The interpreter's are what they were; an agent, which reads the words itself, is told no meaning FloFi inferred. */
import { describe, expect, it } from 'vitest';
import type { LexiconEntry } from '../domain/copilot-lexicon';
import { requestGlossary } from './glossary';
import type { LearningSession } from './service';

const entry = (term: string, target: string, source: LexiconEntry['source']) => ({ term, target, source, ...source === 'GLOBAL' ? { version: 1 } : {} }) as LexiconEntry;
const session = { principal: null, subject: null, learning: { memory: 'AVAILABLE', owner: null, global: [entry('arbitrun', 'network:ARBITRUM', 'GLOBAL')], globalVersion: 1, language: 'PT',
  private: [entry('minha base', 'network:BASE', 'PRIVATE')], learned: [entry('ethzinho', 'asset:ETH', 'LEARNED')] } } as unknown as LearningSession;
const messages = [{ role: 'user', text: 'manda da minha base pra arbitrun, em verdinha, meu ethzinho e um pouco de doletas' }];
const aliases = [entry('verdinha', 'asset:USDC', 'SESSION')], adapted = [entry('doletas', 'asset:USDC', 'ADAPTED')];

describe('the glossary of a request', () => {
  it('of the interpreter holds what was stated, inferred and reviewed, and the saved reply language', () => {
    const { glossary, entries } = requestGlossary(session, messages, aliases, adapted);
    expect(new Set(entries.map(item => item.source))).toEqual(new Set(['SESSION', 'ADAPTED', 'PRIVATE', 'LEARNED', 'GLOBAL'])); expect(glossary).toContain('"doletas"'); expect(glossary).toContain('"ethzinho"'); expect(glossary).toContain('reply language preference: PT');
  });
  it('of an agent holds only what the person said and the reviewed vocabulary', () => {
    const { glossary, entries } = requestGlossary(session, messages, aliases, adapted, true);
    expect(entries.map(item => item.term).sort()).toEqual(['arbitrun', 'minha base', 'verdinha']); for (const inferred of ['doletas', 'ethzinho', 'inferred', 'learned from']) expect(glossary).not.toContain(inferred);
    // The language is the request's own, and no order to write in it.
    expect(glossary).not.toContain('reply language');
  });
  it('is nothing when only inferred meanings match, whatever list they arrive in', () => {
    const said = [{ role: 'user', text: 'swap my ethzinho for doletas' }]; expect(requestGlossary(session, said, adapted, adapted, true)).toEqual({ glossary: null, entries: [] }); expect(requestGlossary(session, said, [], adapted).entries).toHaveLength(2);
  });
});

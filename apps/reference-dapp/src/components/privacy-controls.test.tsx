// SPDX-License-Identifier: AGPL-3.0-only
/**
 * FLOFI-PRODUCT-FIX-013 (P03): with the agent, Privacy & memory offers nothing that no longer works (learning, the shared glossary), and keeps every way to
 * withdraw, download and delete what was consented to or kept before; where the chat still learns, both choices are offered as before.
 */
import { isValidElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LearningStatusView } from '../learning/web-actions';
import { HookHarness } from '../test-utils/hook-harness';

const f = vi.hoisted(() => ({ view: null as unknown, settings: vi.fn(async () => ({ ok: true })), erase: vi.fn(async () => ({ ok: true })), apply: vi.fn(async () => ({ ok: true })) }));
vi.mock('react', async original => ({ ...await original<object>(), ...(await import('../test-utils/hook-harness')).hookMocks, useId: () => 'id' }));
vi.mock('../i18n/locale', () => ({ useLocale: () => ({ t: (text: string) => text, language: 'EN' }) }));
vi.mock('./wallet-proof', () => ({ LEARNING_CHANGED: 'learning' }));
vi.mock('../app/learning-action', () => ({ learningStatus: async () => f.view, learningSettings: f.settings, learningErase: f.erase, learningApply: f.apply }));
vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', { cookie: '', body: null, activeElement: null }); vi.stubGlobal('requestAnimationFrame', () => 0);
const { PrivacyControls } = await import('./privacy-controls');

type Ready = Extract<LearningStatusView, { enabled: true }>;
const base = { enabled: true, infers: false, identities: ['eip155'], identity: { namespace: 'eip155', short: '0xaaaa…aaaa' }, learning: { memory: 'AVAILABLE', language: null }, memoryEnabled: false, paused: false,
  contributeEnabled: false, entries: [], noticeVersion: 2, consented: false, automatic: { mode: 'CONSENT', setting: null, permitted: false }, pending: [], languageHint: null } as unknown as Ready;
type Props = { label?: unknown; children?: ReactNode; 'aria-label'?: string; change(on: boolean): void; onClick(): void };
const elements = (node: ReactNode): { type: unknown; props: Props }[] => Array.isArray(node) ? node.flatMap(elements)
  : isValidElement<Props>(node) ? [{ type: node.type, props: node.props }, ...elements(node.props.children)] : [];
async function shown(view: Partial<Ready>) {
  f.view = { ...base, ...view }; const host = new HookHarness(), draw = () => elements(host.render(() => PrivacyControls({})));
  draw(); for (let i = 0; i < 4; i++) await Promise.resolve();
  const all = draw(); return { all, labels: all.map(item => item.props.label).filter(label => typeof label === 'string') as string[], row: (label: string) => all.find(item => item.props.label === label)?.props };
}
const learn = 'Learn from how I use the Copilot', shared = 'Shared glossary', always = ['Saved meanings', 'Your memory data', 'Delete memory'];
beforeEach(() => vi.clearAllMocks());

describe('Privacy & memory of a wallet', () => {
  it('with the agent asks for no consent to learning or contributing; the data controls stay', async () => {
    expect((await shown({})).labels).toEqual(always);
  });
  it('under legitimate interest an objection is always possible, before anything is learned', async () => {
    const page = await shown({ automatic: { mode: 'LEGITIMATE_INTEREST', setting: null, permitted: true } });
    expect(page.labels).toEqual([learn, ...always]); page.row(learn)!.change(false); expect(f.settings).toHaveBeenLastCalledWith({ automatic: false }, 'eip155');
  });
  it('a consent stays shown, and can be withdrawn, while saved meanings are paused', async () => {
    const page = await shown({ automatic: { mode: 'CONSENT', setting: { enabled: true } as never, permitted: false }, paused: true, consented: true });
    expect((page.row(learn) as unknown as { on: boolean }).on).toBe(true);
  });
  it('with the agent a consent already given, a contribution and saved meanings can each be withdrawn', async () => {
    const page = await shown({ automatic: { mode: 'CONSENT', setting: { enabled: true } as never, permitted: true }, contributeEnabled: true, consented: true, memoryEnabled: true });
    expect(page.labels).toEqual([learn, shared, 'Use my saved meanings', ...always]);
    page.row(learn)!.change(false); expect(f.settings).toHaveBeenLastCalledWith({ automatic: false }, 'eip155');
    (await shown({ contributeEnabled: true })).row(shared)!.change(false); expect(f.settings).toHaveBeenLastCalledWith({ contribute: false }, 'eip155');
    (await shown({ consented: true, memoryEnabled: true })).row('Use my saved meanings')!.change(false); expect(f.settings).toHaveBeenLastCalledWith({ memory: false }, 'eip155');
  });
  it('what was learned under legitimate interest can still be objected to, and a kept meaning forgotten', async () => {
    const page = await shown({ automatic: { mode: 'LEGITIMATE_INTEREST', setting: null, permitted: true }, entries: [{ term: 'arb', target: 'network:ARBITRUM', createdAt: null, origin: 'LEARNED' }] });
    expect(page.labels).toContain(learn); page.all.find(item => item.props['aria-label'] === 'Forget “{0}”')!.props.onClick();
    expect(f.apply).toHaveBeenCalledWith({ op: 'FORGET', term: 'arb' }, 'eip155');
  });
  it('where the chat still learns, both choices are offered; without a basis, neither', async () => {
    expect((await shown({ infers: true })).labels).toEqual([learn, shared, ...always]);
    expect((await shown({ infers: true, automatic: { mode: 'OFF', setting: null, permitted: false } })).labels).toEqual(always);
  });
});

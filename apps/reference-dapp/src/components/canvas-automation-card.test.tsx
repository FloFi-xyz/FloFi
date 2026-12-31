// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-DEFI-INTELLIGENCE-001 (C05), BUILD-FLOFI-AUTOMATION-COMPLETE-001 (P06): the Canvas's Automation card of a rule with several conditions, drawn by React itself. */
import { renderToStaticMarkup } from 'react-dom/server';
import type { NodeProps } from '@xyflow/react';
import { describe, expect, it, vi } from 'vitest';
import type { RuleView } from '../automations/views';
import { cardOfRule } from '../domain/canvas-automation';
import { CanvasAutomationContext, type CanvasAutomationController } from '../state/canvas-automation';
import { NETWORKS } from '../domain/network-registry';
import { reasonOf } from './canvas-automation';
import { AutomationCardNode } from './canvas-automation-card';

vi.mock('@xyflow/react', () => ({ Handle: () => null, Position: { Right: 'right' } }));
vi.mock('../app/automation-action', () => ({ canvasAutomationSteps: vi.fn() })); vi.mock('./delegated-automations', () => ({ DELEGATION_ERROR_TEXT: {} }));
vi.mock('./automations-workspace', () => ({ AccountTelegram: () => null }));
vi.mock('../appv2/asset-picker', () => ({ AssetPicker: () => null, PICKER_EXIT_MS: 0 }));
const expression: NonNullable<RuleView['expression']> = { version: 1, checkEveryMinutes: 15, root: { op: 'AND', id: 'g', nodes: [{ op: 'IS', id: 'a', metric: 'PRICE', comparison: 'LT', value: '3000', subject: { asset: 'ETH' } },
  { op: 'SUSTAINED', id: 's', minutes: 60, node: { op: 'IS', id: 'b', metric: 'PRICE', comparison: 'GT', value: '90000', subject: { asset: 'BTC' } } }] } };
const rule = (patch: Partial<RuleView> = {}): RuleView => ({ ruleId: 'rule-1', name: 'Mine', kind: 'PRICE_TRIGGER', state: 'ACTIVE', executionMode: 'CONFIRM_EACH_TIME', authorizationId: null, version: 3, timezone: 'UTC', telegramEnabled: true, schedule: null, condition: null, watch: null,
  limits: { maxAmountPerExecution: null, maxAmountPerPeriod: null, maxOccurrencesPerPeriod: null, cooldownMinutes: 0, maxSlippageBps: null }, action: null, source: null, nextEvaluationAt: null, lastEvaluationAt: null, lastOutcome: null, lastObservation: null, armed: null, attention: null,
  expiresAt: null, createdAt: '2027-01-01T00:00:00.000Z', pending: 0, ...patch });
const html = (saved: RuleView) => renderToStaticMarkup(<CanvasAutomationContext.Provider value={{ available: true, card: cardOfRule(saved, 'eip155:0x' + 'a'.repeat(40), 'abcdef0123456789'), paused: false, owner: null, overview: null, loading: false, watchTokenSearch: false, rule: saved,
  pending: [], routes: null, check: null, action: { kind: 'status', label: 'Automation active', disabled: true, note: null }, tokenRoute: { status: 'idle', retry() {} }, linked: false, busy: false, message: null } as unknown as CanvasAutomationController}>
  <AutomationCardNode {...{ data: {} } as unknown as NodeProps}/></CanvasAutomationContext.Provider>);

describe('the Automation card of a condition with several parts', () => {
  it('says the whole condition and offers to change it, with no field until then', () => {
    const shown = html(rule({ expression }));
    expect(shown).toContain('If the ETH price is below $3,000 and (the BTC price is above $90,000 at every check for 1 hour) · checked every 15 min'); expect(shown).toContain('Condition trigger');
    expect(shown).not.toContain('has no fields for'); expect(shown).toContain('Edit the condition'); expect(shown).not.toMatch(/<input|<select|Price falls below/); expect(shown).toContain('Pause');
  });
  it('a condition from a newer FloFi is said to be so; a rule of one price condition keeps the card it had', () => {
    const newer = html(rule({ expression: null })); expect(newer).toContain('This condition needs a newer version of FloFi. It is not checked'); expect(newer).not.toContain('Edit the condition');
    expect(newer).toContain('This automation has a condition the Canvas has no fields for. Change it in Automations.'); expect(newer).toContain('href="/app/automations"');
    const plain = html(rule({ condition: { type: 'PRICE_BELOW', asset: 'ETH', threshold: '3000', reference: null, percent: null, effectiveThreshold: '3000', checkEveryMinutes: 15 } }));
    expect(plain).toContain('If ETH falls below $3,000 · checked every 15 min'); expect(plain).toContain('Price trigger'); expect(plain).not.toContain('has no fields for');
  });
});

describe('PRODUCT-RELIABILITY-003 P03: why a Canvas step cannot run as an automation', () => {
  it('knows every mainnet of the registry, Solana by its own chain id', () => {
    const swap = (chainId: string) => reasonOf({ chainId, actionType: 'asset.swap.exact-input' }), funds = 'real-funds networks are disabled for automatic execution';
    expect(swap('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')).toBe(funds); for (const { chain, environment } of NETWORKS) expect(swap(chain) === funds, chain).toBe(environment === 'MAINNET');
    expect(swap('eip155:84532')).toBe('FloFi cannot reproduce this step exactly'); expect(reasonOf({ chainId: 'eip155:84532', actionType: 'asset.transfer' })).toBe('this action cannot run automatically yet');
  });
});

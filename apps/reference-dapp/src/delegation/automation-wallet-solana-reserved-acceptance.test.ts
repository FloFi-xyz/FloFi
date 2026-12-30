// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UX-POLISH-001 (P07, ADR-0013 option A2): the questions about reserved Solana runs, asked of a double that evaluates a policy as Privy documents it, one instruction at a time. MOCKED: it
 * proves the questions and the shape of the policy, never the provider. What the token program refuses is proved apart, on its real bytes (docs/builds/evidence/ux-polish-001/solana-reserved-runs).
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reservedAcceptanceOf, reservedAccepted, reservedPolicy, type ReservedAnswer, type ReservedInput } from './automation-wallet-solana-reserved-acceptance.ts';
import { instructionPolicyAllows, solanaKey } from './automation-wallet.test-harness.ts';

const input = (asset: string, amount: string): ReservedInput => ({ wallet: solanaKey().address, owner: solanaKey().address, recipient: solanaKey().address, asset, amount, now: '2026-12-30T12:00:00Z' });
const usdc = input('USDC', '25000000'), now = Date.parse(usdc.now) / 1_000;
const asked = (kit: ReturnType<typeof reservedAcceptanceOf>, at = now) => Object.fromEntries(kit.cases.map(item => [item.id, instructionPolicyAllows(kit.policy as never, item.transaction, at)]));

describe('reserved Solana runs, as Privy documents its rules', () => {
  it.each([['USDC', '25000000'], ['SOL', '250000000']])('%s: signs the due run alone, and refuses another window, account, recipient, token, program and every other instruction', (asset, amount) => {
    const kit = reservedAcceptanceOf(input(asset, amount)), signed = asked(kit);
    // The rule Privy documents reads one instruction at a time, so it cannot ask for the ownership proof beside the payment: it signs a run without it. By that rule alone option A2 is NOT accepted.
    const decides = 'the-due-run-without-its-ownership-proof'; expect(signed[decides]).toBe(true);
    for (const { id, expect: wanted } of kit.cases) if (id !== decides) expect(signed[id], id).toBe(wanted !== 'DENY');
  });
  it('never has two runs open together, at any second of the plan and at its edges, and none before or after it', () => {
    const { policy, plan } = reservedAcceptanceOf(usdc), open = (at: number) => plan.runs.filter(run => at >= run.from && at < run.until).length;
    const rules = policy.rules.filter(rule => rule.name.startsWith('Run ')), allowed = (at: number) => rules.filter(rule => rule.conditions.filter(item => item.field === 'current_unix_timestamp').every(item => item.operator === 'gte' ? at >= Number(item.value) : at < Number(item.value))).length;
    for (const edge of plan.runs.flatMap(run => [run.from, run.until])) for (const at of [edge - 1, edge, edge + 1]) { expect(allowed(at)).toBe(open(at)); expect(allowed(at)).toBeLessThanOrEqual(1); }
    expect([allowed(plan.runs[0]!.from - 1), allowed(plan.runs.at(-1)!.until)]).toEqual([0, 0]);
  });
  it('refuses a plan whose windows overlap or end before they begin, or that uses one account twice', () => {
    const { plan } = reservedAcceptanceOf(usdc), [a, b] = plan.runs as readonly [typeof plan.runs[number], typeof plan.runs[number]];
    for (const runs of [[], [a, { ...b, from: a.until - 1 }], [{ ...a, until: a.from }], [a, { ...b, account: a.account }], [b, a]]) expect(() => reservedPolicy({ ...plan, runs })).toThrow('RESERVED_WINDOWS_INVALID');
  });
  it('accepts only a provider that refuses every case it has to: an error is no refusal, and no case can be left out', () => {
    const { cases } = reservedAcceptanceOf(usdc), ideal = Object.fromEntries(cases.map(({ id, expect: wanted }) => [id, wanted === 'DENY' ? 'POLICY_DENIED' : 'SIGNED'] as const)) as Record<string, ReservedAnswer>;
    expect(reservedAccepted(usdc, ideal)).toBe(true); expect(reservedAccepted(usdc, {})).toBe(false);
    for (const { id, expect: wanted } of cases) { const { [id]: _left, ...others } = ideal; void _left; expect(reservedAccepted(usdc, others), id).toBe(false); expect(reservedAccepted(usdc, { ...ideal, [id]: 'FAILED' }), id).toBe(false); if (wanted === 'DENY') expect(reservedAccepted(usdc, { ...ideal, [id]: 'SIGNED' }), id).toBe(false); }
  });
  it('is printed by plain Node with none of FloFi’s variables, and nothing of the product uses it', () => {
    const file = fileURLToPath(new URL('./automation-wallet-solana-reserved-acceptance.ts', import.meta.url));
    const told = JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', file, usdc.wallet, usdc.owner, usdc.asset, usdc.amount, usdc.recipient, usdc.now], { env: { NODE_ENV: 'test' }, encoding: 'utf8' }));
    expect(told).toEqual(JSON.parse(JSON.stringify(reservedAcceptanceOf(usdc))));
    const source = fileURLToPath(new URL('..', import.meta.url)), names = readdirSync(source, { recursive: true, encoding: 'utf8' }).filter(item => /\.tsx?$/.test(item) && !item.includes('reserved-acceptance'));
    expect(names.length).toBeGreaterThan(500); expect(names.filter(name => readFileSync(`${source}/${name}`, 'utf8').includes('reserved-acceptance'))).toEqual([]);
  });
});

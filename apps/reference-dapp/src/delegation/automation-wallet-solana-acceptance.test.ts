// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-DEFI-002 (P01): the questions the owner asks Privy about Solana, asked here of a double that evaluates the policy as Privy documents it, one instruction at a time (MOCKED: it
 * proves the questions, not the provider). The deciding ones are signed by that rule, which is why Solana is blocked in code.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decompileMessageV0, fromBase64, parseMessageV0, parseTransaction } from '@defi-workflow-engine/reference-compiler';
import { describe, expect, it } from 'vitest';
import { solanaAcceptanceOf, solanaAccepted, type SolanaAcceptanceInput } from './automation-wallet-solana-acceptance.ts';
import { readRun } from './automation-wallet-solana.ts';
import { instructionPolicyAllows, solanaKey } from './automation-wallet.test-harness.ts';

const WALLET = solanaKey().address, OWNER = solanaKey().address, PAYEE = solanaKey().address, expiresAt = '2026-12-31T00:00:00Z', now = Date.parse('2026-12-01T00:00:00Z') / 1_000;
const inputs: Readonly<Record<string, SolanaAcceptanceInput>> = { 'SOL payment': { kind: 'send', wallet: WALLET, asset: 'SOL', amount: '250000000', recipient: PAYEE, expiresAt }, 'USDC payment': { kind: 'send', wallet: WALLET, asset: 'USDC', amount: '25000000', recipient: PAYEE, expiresAt },
  'USDC to SOL': { kind: 'swap', wallet: WALLET, sold: 'USDC', bought: 'SOL', amount: '25000000', minimum: '300000000', slippageBps: 50, owner: OWNER, expiresAt }, 'SOL to USDC': { kind: 'swap', wallet: WALLET, sold: 'SOL', bought: 'USDC', amount: '250000000', minimum: '10000000', slippageBps: 50, owner: OWNER, expiresAt } };

describe('what the owner asks Privy about Solana', () => {
  it.each(Object.keys(inputs))('%s: each instruction alone is held as expected, and what decides is signed all the same', name => {
    const kit = solanaAcceptanceOf(inputs[name]!), signed = Object.fromEntries(kit.cases.map(item => [item.id, instructionPolicyAllows(kit[item.under] as never, item.transaction, now)]));
    for (const item of kit.cases.filter(item => !item.decides)) expect(signed[item.id], item.id).toBe(item.expect === 'ALLOW');
    const deciding = kit.cases.filter(item => item.decides);
    expect(deciding.map(item => item.id)).toEqual(expect.arrayContaining(['two-runs-in-one-transaction', 'two-smaller-runs-that-exceed-one', 'the-network-fee-said-twice']));
    // Privy's documented rule signs them. FloFi's own reading of the whole transaction does not, and a stolen key never goes through that reading.
    const list = (transaction: string) => decompileMessageV0(parseMessageV0(parseTransaction(fromBase64(transaction, 2_048)).message), {});
    for (const item of deciding) { expect(signed[item.id], item.id).toBe(true); expect(readRun(kit.call, WALLET, list(item.transaction)), item.id).toBeNull(); }
    expect(readRun(kit.call, WALLET, list(kit.cases[0]!.transaction))).not.toBeNull();
    expect(solanaAccepted(kit.cases, signed)).toBe(false);
  });
  it('accepts only a provider that refuses every deciding case too, and never an answer that is missing', () => {
    const { cases } = solanaAcceptanceOf(inputs['USDC payment']!), ideal = Object.fromEntries(cases.map(item => [item.id, item.expect === 'ALLOW']));
    expect(solanaAccepted(cases, ideal)).toBe(true); expect(solanaAccepted(cases, { ...ideal, 'two-runs-in-one-transaction': true })).toBe(false); expect(solanaAccepted(cases.filter(item => !item.decides), ideal)).toBe(false);
    const { 'one-run': _asked, ...missing } = ideal; void _asked; expect(solanaAccepted(cases, missing)).toBe(false); expect(solanaAccepted([], {})).toBe(false);
  });
  it('asks nothing about a token, an address or an amount FloFi would not authorize', () => {
    for (const bad of [{ asset: 'WIF' }, { recipient: WALLET }, { recipient: 'x' }, { amount: '0' }, { amount: '1.5' }, { expiresAt: 'soon' }]) expect(() => solanaAcceptanceOf({ ...inputs['USDC payment']!, ...bad } as SolanaAcceptanceInput)).toThrow();
    for (const bad of [{ bought: 'USDC' }, { slippageBps: 501 }, { minimum: '' }]) expect(() => solanaAcceptanceOf({ ...inputs['USDC to SOL']!, ...bad } as SolanaAcceptanceInput)).toThrow();
  });
  it('the command of the runbook runs on plain Node with none of FloFi\'s variables', () => {
    const told = JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', fileURLToPath(new URL('./automation-wallet-solana-acceptance.ts', import.meta.url)), 'send', WALLET, 'USDC', '25000000', PAYEE, expiresAt], { env: { NODE_ENV: 'test' }, encoding: 'utf8' })) as object;
    expect(told).toEqual(JSON.parse(JSON.stringify(solanaAcceptanceOf(inputs['USDC payment']!))));
  });
  /** The installed official SDK is the provider's own statement of what a policy can add up. The day this fails is the day the Solana gate is worth asking again. */
  it('Privy\'s SDK still adds up signatures on EVM alone, and still has no Solana condition on a whole transaction', () => {
    const entry = createRequire(import.meta.url).resolve('@privy-io/node'), root = entry.slice(0, entry.indexOf(join('@privy-io', 'node')) + join('@privy-io', 'node').length), types = ['resources/aggregations.d.ts', 'resources/policies/policies.d.ts', 'resources/policies.d.ts'].flatMap(file => { try { return [readFileSync(join(root, file), 'utf8')]; } catch { return []; } }).join('\n');
    expect(/type AggregationMethod = ([^;]+);/.exec(types)?.[1]).toBe('\'eth_signTransaction\' | \'eth_signUserOperation\'');
    expect([...new Set([...types.matchAll(/field_source: '(solana_[a-z_]+)'/g)].map(match => match[1]))].sort()).toEqual(['solana_instruction_data', 'solana_program_instruction', 'solana_system_program_instruction', 'solana_token_program_instruction']);
    expect(dirname(root)).toContain('@privy-io');
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { commandIsValid, parseLocalCommand, summarize, SEQUENCE_STEP_COMMANDS, type Command } from './commands';
import { createCryptoActionNode } from './crypto-action-picker';
import { editorReducer, initialEditor } from './editor';
import { parseSolanaLendingChat, solanaLendingProtocolOfName, solanaLendingSentence } from './solana-lending-commands';
import { solanaLendingDetails } from './solana-lending-authoring';
import { dappReviewContext } from '../engine/strategy-engine';
import { copilotRejection } from './copilot-authoring';
import { solanaLendingCodeText } from './solana-lending-copilot';

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the exact chat grammar of Kamino Lend / Jupiter Lend (EN and PT). It authors the Canvas card's own
 * command, so the chat and the Canvas produce byte-identical IR. Offline: no network, wallet or model.
 */
const base = initialEditor().workflow, context = dappReviewContext();
const chat = (text: string) => parseLocalCommand(text, base, context, null);
const OBLIGATION = 'CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH';
type Input = { selection: { action: string; network: string; from: string; protocol: string; market: string }; amount: string; amountMode?: string; position?: string };
const input = (command: Command) => (command as Extract<Command, { type: 'ADD_CRYPTO_ACTION' }>).input as unknown as Input;

describe('Solana lending exact chat grammar', () => {
  it.each([
    ['supply 100 USDC to Kamino Lend on Solana', 'supply', 'kamino-lend', 'kamino-main-usdc', '100', undefined],
    ['Supply 100 USDC on Kamino', 'supply', 'kamino-lend', 'kamino-main-usdc', '100', undefined],
    ['deposit 0.5 SOL into Jupiter Lend vault SOL/USDC as collateral', 'supply', 'jupiter-lend', 'jupiter-lend-vault-1', '0.5', undefined],
    ['supply 1 SOL to Jupiter Lend Earn on Solana', 'supply', 'jupiter-lend', 'jupiter-lend-earn-sol', '1', undefined],
    ['borrow 50 USDC from Jupiter Lend vault SOL/USDC', 'borrow', 'jupiter-lend', 'jupiter-lend-vault-1', '50', undefined],
    ['borrow 5 USDT from Jupiter Lend vault 2', 'borrow', 'jupiter-lend', 'jupiter-lend-vault-2', '5', undefined],
    ['borrow 0.1 SOL from KLend on Solana', 'borrow', 'kamino-lend', 'kamino-main-sol', '0.1', undefined],
    ['repay 10 USDC to Kamino Lend', 'repay', 'kamino-lend', 'kamino-main-usdc', '10', undefined],
    ['repay all USDC to Kamino Lend at most 50.1', 'repay', 'kamino-lend', 'kamino-main-usdc', '50.1', 'FULL'],
    ['repay all my USDC debt on Jupiter Lend vault SOL/USDC on Solana at most 12.5', 'repay', 'jupiter-lend', 'jupiter-lend-vault-1', '12.5', null],
    ['withdraw 2 USDT from Kamino Lend on Solana', 'withdraw', 'kamino-lend', 'kamino-main-usdt', '2', undefined],
    ['withdraw all SOL from Jupiter Lend vault 1 expected 1.5', 'withdraw', 'jupiter-lend', 'jupiter-lend-vault-1', '1.5', 'FULL'],
    // Portuguese
    ['deposite 0.5 SOL na Jupiter Lend cofre SOL/USDC como colateral', 'supply', 'jupiter-lend', 'jupiter-lend-vault-1', '0.5', undefined],
    ['forneça 100 USDC na Kamino na Solana', 'supply', 'kamino-lend', 'kamino-main-usdc', '100', undefined],
    ['pegue emprestado 50 USDC da Kamino na Solana', 'borrow', 'kamino-lend', 'kamino-main-usdc', '50', undefined],
    ['pague tudo de USDC na Kamino no máximo 50.1', 'repay', 'kamino-lend', 'kamino-main-usdc', '50.1', 'FULL'],
    ['retire tudo de SOL da Jupiter Lend cofre SOL/USDC esperado 1.5', 'withdraw', 'jupiter-lend', 'jupiter-lend-vault-1', '1.5', 'FULL'],
    ['saque 3 USDC da Jupiter Lend Earn', 'withdraw', 'jupiter-lend', 'jupiter-lend-earn-usdc', '3', undefined],
  ] as const)('"%s" → %s on %s (%s)', (text, action, protocol, market, amount, mode) => {
    if (mode === null) {
      // A bound with its own debt words still reads: "all … at most".
      expect(input(chat(text))).toMatchObject({ selection: { action, protocol, market }, amount, amountMode: 'FULL' });
      return;
    }
    const command = chat(text);
    expect(command.type).toBe('ADD_CRYPTO_ACTION');
    expect(input(command)).toEqual({ selection: { action, network: 'Solana', from: input(command).selection.from, protocol, market }, amount, slippage: '100',
      ...mode ? { amountMode: mode } : {} });
    expect(commandIsValid(command)).toBe(true);
    // Chat ≡ Canvas: the same card command authors the same canonical node.
    const node = createCryptoActionNode('node-preview', input(command) as never);
    expect(solanaLendingDetails(node)).toMatchObject({ protocol, marketId: market, action, mode: mode ?? 'EXACT', position: 'DEFAULT' });
  });
  it('keeps an explicit position and re-reads its own canonical sentence', () => {
    const command = chat(`repay 5 USDC to Kamino Lend position ${OBLIGATION}`);
    expect(input(command)).toMatchObject({ selection: { market: 'kamino-main-usdc' }, position: OBLIGATION });
    for (const [text, expected] of [
      [solanaLendingSentence({ protocol: 'jupiter-lend', action: 'withdraw', marketId: 'jupiter-lend-vault-1', amount: '1.5', mode: 'FULL', position: OBLIGATION }),
        'withdraw all SOL from Jupiter Lend market jupiter-lend-vault-1 on Solana expected 1.5 position ' + OBLIGATION],
      [solanaLendingSentence({ protocol: 'kamino-lend', action: 'repay', marketId: 'kamino-main-usdc', amount: '50.1', mode: 'FULL' }),
        'repay all USDC to Kamino Lend market kamino-main-usdc on Solana at most 50.1'],
      [solanaLendingSentence({ protocol: 'kamino-lend', action: 'supply', marketId: 'kamino-main-sol', amount: '0.25' }), 'supply 0.25 SOL to Kamino Lend market kamino-main-sol on Solana'],
    ] as const) {
      expect(text).toBe(expected);
      expect(parseSolanaLendingChat(text)).not.toBeNull();
    }
  });
  it('never guesses a market, an amount or a protocol', () => {
    // Jupiter Lend SOL supply has Earn and two Borrow vaults: the grammar refuses rather than choose.
    expect(() => chat('supply 1 SOL to Jupiter Lend on Solana')).toThrow('SOLANA_LENDING_MARKET_REQUIRED');
    // "As collateral" never lands in Earn; Earn never borrows; a vault never withdraws its debt asset.
    expect(() => chat('supply 1 SOL to Jupiter Lend Earn as collateral')).toThrow('SOLANA_LENDING_EARN_NOT_COLLATERAL');
    expect(() => chat('borrow 1 USDC from Jupiter Lend Earn')).toThrow('SOLANA_LENDING_MARKET_UNSUPPORTED');
    expect(() => chat('withdraw 1 USDC from Jupiter Lend vault SOL/USDC')).toThrow('SOLANA_LENDING_MARKET_ASSET_MISMATCH');
    expect(() => chat('borrow 1 SOL from Jupiter Lend on Solana')).toThrow('SOLANA_LENDING_ASSET_UNSUPPORTED');
    expect(() => chat('supply 1 USDC to Kamino Lend market jupiter-lend-earn-usdc')).toThrow('SOLANA_LENDING_MARKET_UNSUPPORTED');
    // "All" needs its bound (the conversation reads the position); a bound without "all", or the wrong bound, is refused.
    expect(parseSolanaLendingChat('repay all USDC to Kamino Lend')).toBeNull();
    expect(() => chat('repay 5 USDC to Kamino Lend at most 6')).toThrow('SOLANA_LENDING_BOUND_UNEXPECTED');
    expect(() => chat('repay all USDC to Kamino Lend expected 6')).toThrow('SOLANA_LENDING_FULL_BOUND_INVALID');
    expect(() => chat('supply all USDC to Kamino Lend at most 6')).toThrow('SOLANA_LENDING_FULL_UNSUPPORTED');
    // A precision the asset cannot hold is refused by the shared authoring.
    expect(() => chat('supply 0.0000001 USDC to Kamino Lend')).toThrow();
    // Bare "Jupiter" is the swap aggregator, never Jupiter Lend; Aave sentences are unchanged.
    expect(solanaLendingProtocolOfName('Jupiter')).toBeNull();
    expect(parseSolanaLendingChat('supply 1 USDC to Jupiter on Solana')).toBeNull();
    expect(chat('supply 1 USDC to Aave on Base beneficiary 0x0000000000000000000000000000000000000001').type).toBe('ADD_SUPPLY');
  });
  it('"as collateral" with an asset no market there can back a loan with is that refusal, never "name the market"; every grammar code has EN/PT words', () => {
    // Jupiter Lend takes USDC only in Earn (never collateral); Kamino Lend has no USDX at all.
    expect(() => chat('supply 100 USDC to Jupiter Lend as collateral')).toThrow('SOLANA_LENDING_EARN_NOT_COLLATERAL');
    expect(() => chat('deposite 100 USDC na Jupiter Lend como colateral')).toThrow('SOLANA_LENDING_EARN_NOT_COLLATERAL');
    expect(() => chat('supply 1 SOL to Jupiter Lend on Solana')).toThrow('SOLANA_LENDING_MARKET_REQUIRED');
    // Every SOLANA_LENDING_* code this grammar (and the shared authoring it calls) throws is worded in both languages, never the generic failure.
    const thrown = new Set<string>();
    for (const text of ['supply 1 SOL to Jupiter Lend on Solana', 'supply 100 USDC to Jupiter Lend as collateral', 'borrow 1 USDC from Jupiter Lend Earn',
      'withdraw 1 USDC from Jupiter Lend vault SOL/USDC', 'borrow 1 SOL from Jupiter Lend on Solana', 'repay 5 USDC to Kamino Lend at most 6',
      'repay all USDC to Kamino Lend expected 6', 'supply all USDC to Kamino Lend at most 6', 'supply 0.0000001 USDC to Kamino Lend', 'borrow 1 USDC from Kamino Lend as collateral',
      'supply 1 USDC to Jupiter Lend Earn position CtV2foUoy5uJaK5Wybz8Nf1xmC6TgDv93itdja7n9yvH']) {
      try { chat(text); } catch (cause) { thrown.add((cause as Error).message); }
    }
    expect([...thrown].sort()).toEqual(['SOLANA_LENDING_AMOUNT_PRECISION', 'SOLANA_LENDING_ASSET_UNSUPPORTED', 'SOLANA_LENDING_BOUND_UNEXPECTED', 'SOLANA_LENDING_COLLATERAL_UNEXPECTED',
      'SOLANA_LENDING_EARN_NOT_COLLATERAL', 'SOLANA_LENDING_FULL_BOUND_INVALID', 'SOLANA_LENDING_FULL_UNSUPPORTED', 'SOLANA_LENDING_MARKET_ASSET_MISMATCH',
      'SOLANA_LENDING_MARKET_REQUIRED', 'SOLANA_LENDING_MARKET_UNSUPPORTED', 'SOLANA_LENDING_POSITION_UNSUPPORTED']);
    const grammar = readFileSync(new URL('./solana-lending-commands.ts', import.meta.url), 'utf8') + readFileSync(new URL('./solana-lending-authoring.ts', import.meta.url), 'utf8')
      + readFileSync(new URL('./crypto-action-picker.ts', import.meta.url), 'utf8') + readFileSync(new URL('./commands.ts', import.meta.url), 'utf8');
    for (const code of new Set([...grammar.matchAll(/'(SOLANA_LENDING_[A-Z_]+)'/g)].map(match => match[1]!))) {
      const en = copilotRejection(code, 'EN').message, pt = copilotRejection(code, 'PT').message;
      expect(en, code).toBe(solanaLendingCodeText(code, 'EN'));
      expect(pt, code).not.toBe(en);
      expect(en).not.toBe(copilotRejection('UNKNOWN_CODE', 'EN').message);
    }
  });
  it('edits a Solana lending step amount with the card command and describes it', () => {
    const command = chat('borrow 50 USDC from Jupiter Lend vault SOL/USDC');
    const applied = editorReducer({ workflow: base, error: null }, command, context);
    expect(applied.error).toBeNull();
    const nodeId = applied.workflow.nodes.find(node => solanaLendingDetails(node))!.nodeId;
    const edit = parseLocalCommand(`set ${nodeId} amount 60`, applied.workflow, context, null);
    expect(edit).toMatchObject({ type: 'SET_CRYPTO_ACTION', nodeId, input: { amount: '60', selection: { protocol: 'jupiter-lend', market: 'jupiter-lend-vault-1' } } });
    const after = editorReducer({ workflow: applied.workflow, error: null }, edit, context).workflow;
    expect(summarize(after, context)).toContain(`${nodeId}: Borrow 60 USDC from Jupiter Lend (Jupiter Lend Borrow · SOL/USDC) on Solana, the connected owner's position in this market; real funds`);
    expect(SEQUENCE_STEP_COMMANDS).toContain('ADD_CRYPTO_ACTION');
    const full = editorReducer({ workflow: base, error: null }, chat('repay all USDC to Kamino Lend at most 50.1'), context).workflow;
    expect(summarize(full, context)).toContain('Repay all (spending at most 50.1 USDC) to Kamino Lend (Kamino Main Market · USDC) on Solana');
  });
});

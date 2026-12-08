// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Build 006 (production report "Alterar para 0" → "…up to 1,024 characters"): with a Jupiter Perps step on the plan, the chat's context card named
 * the step "perp.position.open · solana:[address]" (the chain id survived redaction), the server refused the whole request as COPILOT_INPUT_INVALID
 * and the chat said the generic input-length message for a short message.
 */
import { describe, expect, it } from 'vitest';
import { CopilotSession } from '../copilot-session.test-harness';
import { applyCommand } from '../copilot-test-fixtures';
import { contextCard, operationalState, redactCard } from './operational-state';
import { requestContext } from '../../server/copilot-service';

describe('Build 006 context card with a Jupiter Perps step', () => {
  it('carries no chain id or address, and the server accepts it', () => {
    const s = new CopilotSession();
    s.workflow = applyCommand(s.workflow, { type: 'AUTHOR_PERP', input: { operation: 'open', market: 'SOL', side: 'long', collateral: '20', leverage: '2', slippage: '200' },
      source: 'CHAT', baseRevision: s.workflow.revision } as never);
    const card = contextCard(operationalState(s.state, s.env()));
    expect(JSON.stringify(card)).not.toMatch(/solana:|eip155:|\[address\]/);
    expect(() => requestContext({ context: card })).not.toThrow();
  });
  it('removes chain ids before addresses, whatever the step', () => {
    expect(redactCard('perp.position.open · solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp')).toBe('perp.position.open · ');
    expect(redactCard('x · eip155:42161 to 0x3333333333333333333333333333333333333333')).toBe('x ·  to [address]');
  });
});

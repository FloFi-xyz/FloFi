// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-SOLANA-TRANSFER-UX-001 (audit A9): agent-surface capabilities that are implemented and kept for review, but whose rollout to the
 * Copilot, MCP, channels and the Developer API awaits explicit owner approval. Until a reviewed change lists one in
 * `AGENT_ROLLOUT_APPROVED`, every handoff refuses it (`AGENT_ROLLOUT_NOT_APPROVED`) and the Copilot does not author it. Deployment flags
 * cannot release it. The Canvas keeps its own, separately approved controls for the same actions.
 */
export const PENDING_AGENT_CAPABILITIES = ['orca-liquidity-mainnet', 'testnet-native-transfer', 'kamino-lending-mainnet', 'jupiter-lend-mainnet'] as const;
export type PendingAgentCapability = (typeof PENDING_AGENT_CAPABILITIES)[number];
/**
 * The owner explicitly authorized the existing mainnet Orca journey on every public conversational surface in PR #139.
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 §11 ("Expose the new lending capabilities through all applicable existing FloFi surfaces": FloFi Chat,
 * ChatGPT / Claude MCP, Telegram and the Developer API) lists Kamino Lend and Jupiter Lend on Solana mainnet-beta the same way, pending the owner's
 * review of that BUILD's PR: removing an entry here withdraws that protocol from every agent surface without touching the Canvas.
 */
export const AGENT_ROLLOUT_APPROVED: readonly PendingAgentCapability[] = Object.freeze(['orca-liquidity-mainnet', 'kamino-lending-mainnet', 'jupiter-lend-mainnet']);

const LENDING_ACTIONS: readonly string[] = Object.freeze(['supply', 'borrow', 'repay', 'withdraw']);
/** BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: each Solana lending protocol (strategy spelling `kamino` / `jupiter-lend`) has its own rollout. */
const SOLANA_LENDING_ROLLOUT: Readonly<Record<string, PendingAgentCapability>> = Object.freeze({ kamino: 'kamino-lending-mainnet', 'jupiter-lend': 'jupiter-lend-mainnet' });
/** The pending capabilities an action may need on a network: one per Solana lending protocol when no protocol is named, else at most one. */
function candidates(action: string, network: string, protocol?: string): readonly PendingAgentCapability[] {
  if (LENDING_ACTIONS.includes(action) && network === 'solana') {
    if (protocol === undefined) return Object.values(SOLANA_LENDING_ROLLOUT);
    const pending = SOLANA_LENDING_ROLLOUT[protocol];
    return pending ? [pending] : [];
  }
  const pending = pendingAgentCapability(action, network);
  return pending ? [pending] : [];
}

/**
 * The pending capability an action needs on a network (stable MCP network id), or null when this gate does not apply. A Solana lending action
 * names its protocol (`kamino`, `jupiter-lend`); without one it reports the first protocol's (the gate itself is `agentRolloutAllows`).
 */
export function pendingAgentCapability(action: string, network: string, protocol?: string): PendingAgentCapability | null {
  if (action === 'add_liquidity' && network === 'solana') return 'orca-liquidity-mainnet';
  if (action === 'transfer' && (network === 'ethereum-sepolia' || network === 'robinhood-testnet')) return 'testnet-native-transfer';
  if (LENDING_ACTIONS.includes(action) && network === 'solana') return SOLANA_LENDING_ROLLOUT[protocol ?? 'kamino'] ?? null;
  return null;
}

/**
 * Whether agent surfaces may offer this action on this network (and, for Solana lending, this protocol). Without a protocol, Solana lending is
 * offered when at least one of its protocols is approved; a step that names its protocol needs that protocol's own approval.
 */
export function agentRolloutAllows(action: string, network: string, approved: readonly PendingAgentCapability[] = AGENT_ROLLOUT_APPROVED, protocol?: string): boolean {
  const pending = candidates(action, network, protocol);
  return pending.length === 0 || pending.some(item => approved.includes(item));
}

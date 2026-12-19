// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-009 P01: `/api/privacy/solana-rpc` — the staging Cloak client's Solana JSON-RPC path (see `src/server/cloak-rpc.ts`).
 * Answers 404 on every deployment except staging Preview. Reads use a short-lived pass issued to signed-in sessions.
 */
import { handleCloakRpc } from '../../../../server/cloak-rpc';
import { currentPrivacyScope, currentPrivacyWallet } from '../../../../privacy/session';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;
export const POST = (request: Request) => handleCloakRpc(request, { scope: currentPrivacyScope, ownsWallet: currentPrivacyWallet, fetch: (...args) => fetch(...args), env: process.env });

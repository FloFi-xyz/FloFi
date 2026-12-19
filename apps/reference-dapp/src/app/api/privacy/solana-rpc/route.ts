// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-009 P01: `/api/privacy/solana-rpc` — the staging Cloak client's Solana JSON-RPC path (see `src/server/cloak-rpc.ts`).
 * Answers 404 on every deployment except a signed-in session on the staging Preview.
 */
import { handleCloakRpc } from '../../../../server/cloak-rpc';
import { currentPrivacyScope } from '../../../../privacy/session';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;
export const POST = (request: Request) => handleCloakRpc(request, { scope: currentPrivacyScope, fetch: (...args) => fetch(...args), env: process.env });

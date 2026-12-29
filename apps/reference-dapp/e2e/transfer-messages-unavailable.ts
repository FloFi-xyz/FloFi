// SPDX-License-Identifier: AGPL-3.0-only
import type { Plugin } from 'vite';
import { appModuleStub } from './app-module-stub';

/**
 * V2-UX-TRANSFERS-002: a run's details show its private transfer message through the `'use server'` actions of `src/app/transfer-message-action.ts`.
 * Next.js calls those on the server; an acceptance harness instead bundles the client components with Vite, where that module would pull its
 * server graph (the platform host, the database driver) into the browser bundle and the build fails. Each harness that renders a run's details
 * replaces it with exactly what a deployment without migration 0043 or its sealing secret answers — no message, every write unavailable — so
 * the harness renders what production renders today. Nothing is read or written.
 */
export const transferMessagesUnavailable: Plugin = {
  name: 'isolated-transfer-messages', enforce: 'pre',
  resolveId(id) { return id.endsWith('/app/transfer-message-action') ? '\0transfer-messages-unavailable' : undefined; },
  load(id) {
    if (id !== '\0transfer-messages-unavailable') return undefined;
    return appModuleStub(['transfer-message-action'], 'const unavailable = { ok: false, code: "TRANSFER_MESSAGES_UNAVAILABLE" }; export const transferMessagesAvailable = async () => false;'
      + ' export const attachTransferMessage = async () => unavailable; export const confirmTransferMessage = async () => unavailable;'
      + ' export const sentTransferMessage = async () => ({ ok: true, value: null });');
  },
};

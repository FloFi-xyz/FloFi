// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ApprovalPreview } from './preview';

/**
 * V2-MCP-APPROVAL-UX-003: a local preview of the external approval card for visual acceptance — the real SigningSurface, the real execution
 * controls and the real projections, fed by the repository's isolated Review fixture (a Base Sepolia test swap) in each state: wallet, simulate,
 * awaiting signature, pending, completed, partially completed, rejected in the wallet and failed. Nothing here reads a link, a wallet, an RPC
 * or a server action, and no button can sign or send. Served by `next dev` only: every build answers 404, and its metadata is gated the same
 * way, so a production 404 here is the same as for any unknown path (no preview title).
 */
const developmentOnly = () => { if (process.env.NODE_ENV !== 'development') notFound(); };
export const dynamic = 'force-dynamic';
export function generateMetadata(): Metadata {
  developmentOnly();
  return { title: 'FloFi · Approval preview (local)', robots: { index: false, follow: false } };
}
export default function ApprovalPreviewPage() {
  developmentOnly();
  return <ApprovalPreview/>;
}

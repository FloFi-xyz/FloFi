// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { isV2Path } from './paths';

/**
 * V2 official release: which presentation the product layout shows. FloFi V2 is the application, so every /app page is V2 (`app`); the pages
 * of the same layout outside /app (/approve, /connections, /mcp/approve) keep the workspace they always had (`other`). Decided from the
 * address the browser is on, on the server and in the browser alike, so a navigation between the two swaps one whole tree for the other
 * (its own providers and a fresh workspace), exactly as moving between two layouts did while V2 lived at /app/v2.
 *
 * A deployment rolled back to the previous presentation (`FLOFI_APP_SURFACE=legacy`) never renders this component: its layout is the previous
 * tree alone, unchanged.
 */
export function AppSurface({ app, other }: { app: ReactNode; other: ReactNode }) {
  return isV2Path(usePathname() ?? '') ? app : other;
}

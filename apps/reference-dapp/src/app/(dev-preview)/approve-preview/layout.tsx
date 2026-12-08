// SPDX-License-Identifier: AGPL-3.0-only
/**
 * V2-MCP-APPROVAL-UX-003: the local preview of the external approval card (`/approve-preview`, `next dev` only; see page.tsx). The product
 * stylesheets the /approve signing card reads, in the product layout's order, so the card looks as it does there. The product layout's other
 * two (the Canvas graph styles and the V2 tokens, scoped to `[data-appv2]`, which /approve does not carry) never style this card.
 */
import type { ReactNode } from 'react';
import '../../globals.css';
import '../../editor.css';
import '../../approved-ux.css';
import '../../approved-ux-editor.css';
import '../../approved-ux-pages.css';
import '../../editor-workspace.css';
import '../../ux-refinement.css';
import '../../editor-fidelity.css';
import '../../ux-guidelines.css';

export default function ApprovalPreviewLayout({ children }: { children: ReactNode }) { return children; }

// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AGENTIC-RAG-001: the agent's document tool over this deployment's database, or null where it is off (`knowledge/config.ts`). `host`: the surface's own pool, opened only when a turn searches. */
import type { Database } from '@defi-workflow-engine/cloud-runtime';
import { knowledgeEnabled } from '../knowledge/config.ts';
import { createKnowledgeStore, type KnowledgeStore } from '../knowledge/store.ts';
import type { CopilotExtraTools } from '../platform/copilot-tools.ts';
import { copilotKnowledgeTool } from './copilot-knowledge-tool.ts';

const stores = new WeakMap<Database, KnowledgeStore>();
export function knowledgeTools(env: Readonly<Record<string, string | undefined>>, host: () => Promise<{ readonly db: Database }>): CopilotExtraTools | null {
  if (!knowledgeEnabled(env)) return null;
  return copilotKnowledgeTool({ store: async () => { const { db } = await host(), store = stores.get(db) ?? createKnowledgeStore(db); stores.set(db, store); return store; } });
}

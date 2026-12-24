// SPDX-License-Identifier: AGPL-3.0-only
/** Whether this deployment's database access lets the Admin read the append-only facts of a workflow run. A module of its own: the operator CLI loads it on plain Node, without the engine. */
import type { Queryable } from '@defi-workflow-engine/cloud-runtime';

// Until the deployment's ACL step grants admin_web these columns, the late-answer evidence is unreadable: asked first (a denied read would abort
// the audit transaction), and an unreadable answer never lets a proof of non-execution stand.
export const lateAnswersReadable = async (q: Queryable) => (await q.query<{ readable: boolean }>(
  `SELECT has_column_privilege('public.workflow_run_events', 'detail', 'SELECT')
     AND has_column_privilege('public.workflow_run_events', 'kind', 'SELECT') AS readable`)).rows[0]?.readable === true;

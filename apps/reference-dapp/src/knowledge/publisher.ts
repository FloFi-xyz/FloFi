// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AGENTIC-RAG-001 (P02): how a document is asked of its publisher. The address is built here from the registry's own row and always points at GitHub's file host, so no text, redirect or argument can send the worker
 * anywhere else. A redirect is refused, the answer is bounded in size and time, it has to be plain UTF-8 text, and no credential is sent. What comes back is data: `document.ts` reads it and nothing runs it.
 */
import { DOCUMENT_LIMITS } from './document.ts';
import type { KnowledgeSource } from './sources.ts';

export type PublisherAnswer = { readonly changed: false } | { readonly changed: true; readonly raw: string; readonly etag: string | null };
export type PublisherFetch = (url: string, init: { readonly headers: Readonly<Record<string, string>>; readonly redirect: 'error'; readonly signal: AbortSignal; readonly credentials: 'omit' }) => Promise<Response>;
export const PUBLISHER_TIMEOUT_MS = 15_000;
const FILES = 'https://raw.githubusercontent.com', HISTORY = 'https://api.github.com';
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/, REVISION = /^[A-Za-z0-9._-]{1,80}$/;
const escaped = (path: string) => path.split('/').map(encodeURIComponent).join('/');
function originOf(source: KnowledgeSource) {
  const { origin } = source;
  if (!origin || !REPOSITORY.test(origin.repository) || !REVISION.test(origin.revision) || origin.path.startsWith('/') || /(?:^|\/)\.{1,2}(?:\/|$)|[\\?#\u0000-\u001f]/.test(origin.path)) throw new Error('KNOWLEDGE_ORIGIN_INVALID'); // eslint-disable-line no-control-regex
  return origin;
}
async function bounded(response: Response, most: number): Promise<string> {
  if (Number(response.headers.get('content-length') ?? 0) > most) throw new Error('KNOWLEDGE_DOCUMENT_TOO_LARGE');
  const chunks: Uint8Array[] = []; let size = 0;
  if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) { size += chunk.byteLength; if (size > most) throw new Error('KNOWLEDGE_DOCUMENT_TOO_LARGE'); chunks.push(chunk); }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); } catch { throw new Error('KNOWLEDGE_DOCUMENT_NOT_TEXT'); }
}
/** The text of a source, or that it is still the one with this tag. */
export async function askPublisher(source: KnowledgeSource, etag: string | null, ask: PublisherFetch, stop?: AbortSignal): Promise<PublisherAnswer> {
  const { repository, revision, path } = originOf(source), signal = stop ? AbortSignal.any([stop, AbortSignal.timeout(PUBLISHER_TIMEOUT_MS)]) : AbortSignal.timeout(PUBLISHER_TIMEOUT_MS);
  let response: Response;
  try { response = await ask(`${FILES}/${repository}/${revision}/${escaped(path)}`, { headers: { accept: 'text/plain', 'user-agent': 'documentation-reader', ...etag ? { 'if-none-match': etag } : {} }, redirect: 'error', credentials: 'omit', signal }); }
  catch { throw new Error('KNOWLEDGE_PUBLISHER_UNREACHABLE'); }
  if (response.status === 304 && etag) return { changed: false };
  if (response.status !== 200) { await response.body?.cancel().catch(() => undefined); throw new Error(response.status === 404 ? 'KNOWLEDGE_DOCUMENT_GONE' : response.status === 429 || response.status === 403 ? 'KNOWLEDGE_PUBLISHER_LIMITED' : 'KNOWLEDGE_PUBLISHER_REFUSED'); }
  if (!/^text\/plain\b/i.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel().catch(() => undefined); throw new Error('KNOWLEDGE_DOCUMENT_NOT_TEXT'); }
  return { changed: true, raw: await bounded(response, DOCUMENT_LIMITS.maxBytes), etag: response.headers.get('etag') };
}
/** The commit that last changed the document and its day. Nice to have: null when GitHub does not say, and the document is kept without it. */
export async function lastChange(source: KnowledgeSource, ask: PublisherFetch, stop?: AbortSignal): Promise<{ readonly revision: string; readonly at: Date } | null> {
  const { repository, revision, path } = originOf(source), signal = stop ? AbortSignal.any([stop, AbortSignal.timeout(PUBLISHER_TIMEOUT_MS)]) : AbortSignal.timeout(PUBLISHER_TIMEOUT_MS);
  try {
    const response = await ask(`${HISTORY}/repos/${repository}/commits?${new URLSearchParams({ sha: revision, path, per_page: '1' })}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'documentation-reader' }, redirect: 'error', credentials: 'omit', signal });
    if (response.status !== 200) { await response.body?.cancel(); return null; }
    const [commit] = JSON.parse(await bounded(response, DOCUMENT_LIMITS.maxBytes)) as { sha?: unknown; commit?: { committer?: { date?: unknown } } }[], date = commit?.commit?.committer?.date, at = typeof date === 'string' ? new Date(date) : null;
    return typeof commit?.sha === 'string' && /^[0-9a-f]{40}$/.test(commit.sha) && at && Number.isFinite(at.getTime()) ? { revision: commit.sha, at } : null;
  } catch { return null; }
}

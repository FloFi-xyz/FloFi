// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: native in-conversation signing of an MCP approval, end to end on a disposable PostgreSQL with the real
 * OAuth grant, approval handoff, Sign-In With Solana verifier, flow runtime (MOCKED in-memory Solana, never a broadcast to a public network) and a
 * test wallet that speaks the Phantom/Solflare deeplink protocol with real NaCl encryption. Proves: connect + proof + fresh simulation + claim
 * before any wallet transaction request; the signer's own Review page; the conversation's confirmation bound to exactly that Review; FloFi
 * broadcasts only the exact reviewed bytes, once; replayed, forged, mis-signed, rejected, racing and tampered answers change nothing or end with
 * nothing sent; one approval is never sent twice; another account cannot drive the session.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SOLANA_DEVNET_TRANSFER, SOLANA_MAINNET_TOKENS } from '@defi-workflow-engine/action-registry';
import { appendMockedWalletGuards, createMockedJupiterLendChain, createMockedKaminoChain, createMockedSolanaTransferChain, createMockedSolanaWallet,
  type SolanaRpc } from '@defi-workflow-engine/reference-compiler';
import { createTestDatabase, type TestDatabase } from '../../../../../packages/cloud-runtime/test/pg-harness.ts';
import { createEmbeddedRuntime } from '../flow-runtime.ts';
import { session } from '../../mcp/gateway.test-harness.ts';
import { oauthClient, oauthEnv, signIn } from '../../mcp/oauth/oauth-test-harness.ts';
import { createPgOAuthStore } from '../../mcp/oauth/pg-store.ts';
import { stateOf } from '../../mcp/oauth/state.ts';
import { embeddedMcpRuntime } from '../../mcp/runtime.ts';
import { base58DecodeBytes, base58EncodeBytes } from './deeplink/base58.ts';
import { boxKeyPair } from './deeplink/nacl-box.ts';
import { callbackParts, deeplinkTestWallet } from './deeplink/test-wallet.test-harness.ts';
import { nativeSigningService } from './runtime.ts';
import { approvalSurface } from '../approval-surface.ts';
import { applyApproval, claimApproval, openApprovalSession, verifyHandoff, type ApprovalRequester } from '../../platform/index.ts';
import { publicNativeSession, type NativeEvent } from './service.ts';
import type { NativeSession } from './session-store.ts';

let t: TestDatabase;
beforeAll(async () => { t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });

/**
 * `paused.submit`: the deployment's execution pause answers the wallet's signed bytes (refused before the flow is reached). `paused.lose`: the flow
 * broadcasts, but its answer is lost on the way back (FloFi cannot tell from the call whether anything was sent).
 */
async function setup(clock: { offsetMs: number } = { offsetMs: 0 }, paused: { submit: boolean; lose?: boolean } = { submit: false }) {
  const chain = createMockedSolanaTransferChain({ profile: SOLANA_DEVNET_TRANSFER, send: 'OK' }), key = createMockedSolanaWallet(), recipient = createMockedSolanaWallet().owner;
  chain.fundWallet(key.owner, 3_000_000_000n);
  const env = { FLOFI_RUNTIME: 'embedded', DATABASE_URL: t.url, VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'claude/native-channel-signing', FLOFI_MCP: 'enabled',
    GRYLOO_SOLANA_TRANSFER_HARNESS: 'MOCKED_LOOPBACK_ONLY', FLOFI_NETWORK_SCOPE: 'ENGINEERING_TESTNETS', FLOFI_SESSION_SECRET: 's'.repeat(40), ...oauthEnv() };
  const runtime = await createEmbeddedRuntime(env, { rpc: { 'solana-devnet-transfer': chain.rpc }, busyRetries: 3 });
  const tokens = await signIn(oauthClient({ env, store: createPgOAuthStore(runtime.db, runtime.tenantId) }), { scope: 'flofi.strategy flofi.approval flofi.runs' });
  const { account_id: accountId } = (await runtime.db.query<{ account_id: string }>('SELECT account_id FROM mcp_oauth_grants ORDER BY created_at DESC LIMIT 1')).rows[0]!;
  const state = stateOf({ db: runtime.db, tenantId: runtime.tenantId });
  const tool = (name: string, args: unknown) => session({ env, token: tokens.access_token, runtime: embeddedMcpRuntime(runtime), state }).callTool(name, args);
  const events: { event: NativeEvent; session: NativeSession; ref: string | null }[] = [];
  const native = await nativeSigningService(env, { host: { db: runtime.db, tenantId: runtime.tenantId }, runtime: embeddedMcpRuntime(runtime),
    flow: async (flow, method, args, context) => {
      if (paused.submit && method === 'submit') return { ok: false, code: 'EXECUTION_PAUSED' } as never;
      const result = await runtime.backend.callFlow(flow, method, args, undefined, context.principal);
      return (paused.lose && method === 'submit' ? { ok: false, code: 'CLOUD_RUNTIME_UNAVAILABLE' } : result) as never;
    },
    notify: async (s, event, ref) => { events.push({ event, session: s, ref }); }, now: () => new Date(Date.now() + clock.offsetMs) });
  const composed = (await tool('compose_strategy', { strategy: { action: 'transfer', network: 'solana-devnet', asset: 'SOL', amount: '0.01', recipient } })).output as
    { strategy: unknown; workflowHash: string };
  const requested = (await tool('request_user_approval', { strategy: composed.strategy, workflowHash: composed.workflowHash })).output as { approvalId: string };
  const requester = { kind: 'MCP_ACCOUNT' as const, ref: accountId };
  const deliver = (url: string) => { const p = callbackParts(url); return native.callback(p.handoffId, p.sessionId, p.tag, p.params); };
  /** The Review's single-use reference, as only the owner's panel receives it. */
  const ref = async () => (await native.view(requested.approvalId, requester))!.panel.reviewRef!;
  const status = async (runId: string) => (await runtime.backend.callFlow('solana-devnet-transfer', 'status', [runId], undefined, key.owner) as
    { value: { notSubmitted?: boolean; attempt: { state: string } | null; verdict: string } }).value;
  /** connect → proof: the session at REVIEW_READY (what the signer's page showed is returned too). */
  const toReview = async (wallet: ReturnType<typeof deeplinkTestWallet>, start: { connectUrl: string }) => {
    const proof = await deliver(wallet.approve(start.connectUrl)) as { url: string };
    const page = await deliver(wallet.approve(proof.url)) as { page: string; session: NativeSession };
    return page;
  };
  /** FloFi's own signing page for this approval (the same platform calls it makes): claim with or without status sharing, apply, then the flow's
   *  simulate → review → begin → submit as the owner, broadcast once. No status is read afterwards, so nothing binds the run to the approval. */
  const pageSurface = () => approvalSurface(env, () => undefined, { host: { db: runtime.db, tenantId: runtime.tenantId }, runtime: embeddedMcpRuntime(runtime) });
  const pageWorkflow = async () => {
    const surface = await pageSurface(), h = (await surface.handoffs.forRequester(requested.approvalId, requester, new Date()))!;
    const check = await verifyHandoff(h, surface.runtime, surface.profiles[h.requesterKind]!.policy);
    if (!check.ok) throw new Error(check.code);
    return check.composition.workflow;
  };
  /** The flow part of FloFi's signing page for an approval its owner already holds (claimed there, or resumed by id and wallet proof). */
  const runOnPage = async () => {
    const workflow = await pageWorkflow();
    const call = async <T,>(method: string, args: unknown[]) => {
      const r = await runtime.backend.callFlow('solana-devnet-transfer', method, args, undefined, key.owner) as { ok: boolean; value: T; code?: string };
      if (!r.ok) throw new Error(r.code); return r.value; };
    const sim = await call<{ id: string; review: { commitment: string } }>('simulate', [workflow, key.owner]);
    await call('review', [sim.id, sim.review.commitment, workflow]);
    const begun = await call<{ unsignedTransaction: string }>('begin', [sim.id, key.owner, workflow]);
    await call('submit', [sim.id, key.sign(begun.unsignedTransaction)]);
    // A few blocks on (a new recent blockhash, as on any real cluster), so a second transfer would not be deduplicated by the chain itself.
    (chain.state as { blockHeight: number; slot: number }).blockHeight += 5; (chain.state as { slot: number }).slot += 5;
    return sim.id;
  };
  /** FloFi's own signing page for this approval (the same platform calls it makes): claim with or without status sharing, apply, then run it once. */
  const signOnPage = async (share: boolean) => {
    const surface = await pageSurface(), h = (await surface.handoffs.forRequester(requested.approvalId, requester, new Date()))!;
    const scheme = surface.schemes.find(candidate => candidate.kinds.includes(h.requesterKind))!;
    const as: ApprovalRequester = { kind: 'MCP_ACCOUNT', ref: h.requesterRef, grantId: h.grantId!, clientId: h.clientId, displayName: h.clientName };
    const opened = await openApprovalSession({ origin: 'https://flofi.test', scheme, handoffs: surface.handoffs }, as, h.handoffId);
    const secret = decodeURIComponent(new URL(opened.approvalUrl).hash.slice(1)), wallets = [{ namespace: 'solana' as const, address: key.owner }];
    await claimApproval(surface, secret, wallets, share, new Date());
    await applyApproval(surface, secret, wallets, await pageWorkflow(), new Date());
    return runOnPage();
  };
  return { chain, key, recipient, runtime, tool, state, native, requester, approvalId: requested.approvalId, events, deliver, ref, status, toReview, signOnPage, runOnPage };
}

describe('BUILD-FLOFI-NATIVE-CHANNEL-SIGNING-001: native wallet signing from a conversation', () => {
  it('connect → proof → fresh simulation + claim → Review (conversation and signer) → bound confirmation → exact signature → one broadcast → reconciled', async () => {
    const c = await setup();
    try {
      const wallet = deeplinkTestWallet('phantom', c.key);
      const started = await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'CHATGPT', language: 'EN' });
      expect(started.connectUrl).toMatch(/^https:\/\/phantom\.com\/ul\/v1\/connect\?app_url=/);
      expect(new URL(started.connectUrl).searchParams.get('cluster')).toBe('devnet');
      // Phantom reads the redirect link for its own display: nothing changes.
      expect(await c.native.callback(c.approvalId, started.sessionId, callbackParts(wallet.read(started.connectUrl).redirect).tag, new URLSearchParams()))
        .toMatchObject({ kind: 'PAGE', page: 'METADATA' });
      const connected = wallet.approve(started.connectUrl);
      const proof = await c.deliver(connected);
      expect(proof.kind).toBe('WALLET');
      const proofRequest = wallet.read((proof as { url: string }).url);
      expect(proofRequest.method).toBe('signMessage');
      expect(new TextDecoder().decode(base58DecodeBytes(String(proofRequest.payload!.message)))).toContain(`wants you to sign in with your Solana account:\n${c.key.owner}`);
      // The connect answer replayed: already handled, nothing changes.
      expect(await c.deliver(connected)).toMatchObject({ kind: 'PAGE', page: 'IGNORED', code: 'NATIVE_STEP_ALREADY_HANDLED' });
      expect(c.chain.state.sent).toHaveLength(0);

      // After the proof, the signer's own page shows FloFi's Review (with where it came from); the conversation gets it with its reference.
      const reviewed = await c.deliver(wallet.approve((proof as { url: string }).url));
      expect(reviewed).toMatchObject({ kind: 'PAGE', page: 'REVIEW', session: { state: 'REVIEW_READY', owner: c.key.owner } });
      const ready = (reviewed as { session: NativeSession }).session;
      expect(ready.review).toMatchObject({ flow: 'solana-devnet-transfer', action: 'transfer', owner: c.key.owner, recipient: c.recipient,
        pay: { symbol: 'SOL', amount: '10000000', decimals: 9 } });
      expect(c.events.map(e => e.event)).toEqual(['REVIEW_READY']);
      const reviewRef = await c.ref();
      expect(c.events[0]!.ref).toBe(reviewRef);
      // The approval is claimed and applied for the proven wallet; its run is the Review's own simulation; still nothing sent.
      const approval = (await c.tool('get_approval_status', { approvalId: c.approvalId })).output as { status: string; runs: { executionId: string; status: string }[] };
      expect(approval).toMatchObject({ status: 'APPLIED', runs: [{ executionId: ready.review!.runId, status: 'SIMULATED' }] });
      expect(c.chain.state.sent).toHaveLength(0);
      // What a requester or model may see carries no key, wallet, session id, reference or Review amounts.
      const visible = JSON.stringify(publicNativeSession(ready));
      expect(visible).not.toMatch(/dappSecret|walletSession|confirm|Nonce|nsg_|SOL|10000000/);
      expect(visible).not.toContain(c.key.owner);
      // The journal stores no reference: only nonces the deployment's key turns into them.
      const journal = (await c.runtime.db.query<{ bytes: Buffer }>(`SELECT s.bytes FROM execution_log_segments s WHERE s.namespace = 'native-signing'`)).rows
        .map(r => r.bytes.toString('utf8')).join('');
      expect(journal).not.toContain(reviewRef);

      // Another account, or a wrong reference, never confirms.
      await expect(c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: reviewRef, requester: { kind: 'MCP_ACCOUNT', ref: 'mcpacct_' + 'a'.repeat(26) } }))
        .rejects.toThrow('NATIVE_SESSION_NOT_FOUND');
      await expect(c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: 'x'.repeat(22), requester: c.requester })).rejects.toThrow('NATIVE_CONFIRMATION_INVALID');

      const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: reviewRef, requester: c.requester });
      expect(signing.kind).toBe('WALLET');
      const signUrl = (signing as { url: string }).url;
      expect(wallet.read(signUrl).method).toBe('signTransaction');
      expect(c.chain.state.sent).toHaveLength(0);
      // The same confirmation again (a reload, a second tap) returns the same wallet request, never a second one.
      expect(await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: reviewRef, requester: c.requester })).toEqual({ kind: 'WALLET', url: signUrl });

      const sent = await c.deliver(wallet.approve(signUrl));
      // Only the answer that made the broadcast may schedule the follow-up.
      expect(sent).toMatchObject({ kind: 'PAGE', page: 'RETURN', session: { state: 'SUBMITTED' }, submitted: true });
      expect(c.chain.state.sent).toHaveLength(1);
      expect(c.events.map(e => e.event)).toEqual(['REVIEW_READY', 'SUBMITTED']);
      // A late or duplicate answer after the signature only learns it was sent, never "nothing changed".
      const replay = await c.deliver(wallet.approve(signUrl));
      expect(replay).toMatchObject({ kind: 'PAGE', page: 'RETURN' });
      expect('submitted' in replay).toBe(false);
      // A forged tag on the sent session learns only that it was sent, and never schedules anything either.
      const forgedTag = await c.native.callback(c.approvalId, ready.id, 'A'.repeat(22), new URLSearchParams({ data: 'x' }));
      expect(forgedTag).toMatchObject({ page: 'RETURN' });
      expect('submitted' in forgedTag).toBe(false);
      // The bounded follow-up after the broadcast observes the run and tells the conversation its status changed (the receipt follows from there).
      expect(await c.native.follow(c.approvalId, ready.id, { attempts: 3, sleep: async () => undefined })).toBe('RECONCILED');
      expect(c.events.at(-1)).toMatchObject({ event: 'PROGRESS' });
      expect(c.chain.state.sent).toHaveLength(1);
      const final = await c.runtime.backend.callFlow('solana-devnet-transfer', 'observe', [ready.review!.runId], undefined, c.key.owner) as { ok: boolean; value: { verdict: string } };
      expect(final.value.verdict).toBe('RECONCILED');
      const after = (await c.tool('get_approval_status', { approvalId: c.approvalId })).output;
      expect(after).toMatchObject({ status: 'APPLIED', runs: [{ executionId: ready.review!.runId, reconciled: true }] });

      // One approval is sent at most once: a new session for it is refused, whatever the button or account says.
      await expect(c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'solflare', returnTo: 'NONE', language: 'EN' }))
        .rejects.toThrow('NATIVE_SIGNING_ALREADY_SENT');
      expect(c.chain.state.sent).toHaveLength(1);
    } finally { await c.runtime.close(); }
  });

  it('BUILD-FLOFI-SECURITY-HARDENING-001: an unknown confirmation is refused before any durable lease row is written', async () => {
    const c = await setup();
    const leases = async () => Number((await c.runtime.db.query<{ n: string }>("SELECT count(*)::text AS n FROM execution_leases WHERE lease_key LIKE '%.confirm'")).rows[0]!.n);
    const before = await leases();
    for (let i = 0; i < 5; i += 1)
      await expect(c.native.confirm({ handoffId: `forged-${i}-${'a'.repeat(20)}`, sessionId: 'b'.repeat(32), confirmRef: 'c'.repeat(32) })).rejects.toThrow('NATIVE_SESSION_NOT_FOUND');
    expect(await leases()).toBe(before);
  });

  it('refuses forged and mis-signed answers without ending the session, and a wallet that changed the transaction sends nothing', async () => {
    const c = await setup();
    try {
      const wallet = deeplinkTestWallet('solflare', c.key), stranger = deeplinkTestWallet('solflare', createMockedSolanaWallet());
      const started = await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'solflare', returnTo: 'CLAUDE', language: 'PT' });
      expect(started.connectUrl).toMatch(/^https:\/\/solflare\.com\/ul\/v1\/connect\?/);
      const redirect = wallet.read(started.connectUrl).redirect;
      // An answer sealed under another wallet key for another dapp key: not this session's.
      const forged = stranger.approve(started.connectUrl.replace(/dapp_encryption_public_key=[^&]+/, `dapp_encryption_public_key=${base58EncodeBytes(boxKeyPair().publicKey)}`));
      const parts = callbackParts(redirect + '?' + new URL(forged).searchParams.toString());
      expect(await c.native.callback(parts.handoffId, parts.sessionId, parts.tag, parts.params)).toMatchObject({ kind: 'PAGE', page: 'IGNORED' });
      // A guessed tag never reaches the session.
      expect(await c.native.callback(parts.handoffId, parts.sessionId, 'A'.repeat(22), parts.params)).toMatchObject({ page: 'IGNORED', code: 'NATIVE_STEP_ALREADY_HANDLED' });
      const proof = await c.deliver(wallet.approve(started.connectUrl));
      // A Sign-In signature by another key: refused; the session still waits for the real proof.
      expect(await c.deliver(wallet.approve((proof as { url: string }).url, { signer: createMockedSolanaWallet() })))
        .toMatchObject({ kind: 'PAGE', page: 'IGNORED', code: 'WALLET_SIGNATURE_INVALID' });
      const ready = (await c.deliver(wallet.approve((proof as { url: string }).url)) as { session: NativeSession }).session;
      expect(ready.state).toBe('REVIEW_READY');
      const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: await c.ref() }) as { url: string };
      // The wallet appended instructions FloFi cannot verify: the flow refuses the bytes and nothing is broadcast (and nothing was sent says so).
      const tampered = await c.deliver(wallet.approve(signing.url, { alter: unsigned => appendMockedWalletGuards(unsigned) }));
      expect(tampered).toMatchObject({ kind: 'PAGE', page: 'ENDED', session: { state: 'ENDED', outcome: { afterSignature: false } } });
      expect(c.chain.state.sent).toHaveLength(0);
    } finally { await c.runtime.close(); }
  });

  it('a refusal racing the signed answer: exactly one is recorded, and the conversation is never told both', async () => {
    const c = await setup();
    try {
      const wallet = deeplinkTestWallet('phantom', c.key);
      const ready = (await c.toReview(wallet, await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' }))).session;
      const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: await c.ref(), requester: c.requester }) as { url: string };
      const [refused, signed] = await Promise.all([c.deliver(wallet.reject(signing.url)), c.deliver(wallet.approve(signing.url))]);
      const told = c.events.map(e => e.event).filter(e => e === 'ENDED' || e === 'SUBMITTED');
      if (c.chain.state.sent.length === 1) {
        // The signed answer won: the refusal changed nothing, and nothing says "nothing was sent".
        expect(refused).toMatchObject({ page: 'RETURN' }); expect(told).toEqual(['SUBMITTED']);
        expect((await c.status(ready.review!.runId)).notSubmitted ?? false).toBe(false);
      } else {
        // The refusal won: the prepared request is cancelled, the signed bytes are never broadcast.
        expect(refused).toMatchObject({ page: 'ENDED', code: 'WALLET_REQUEST_REJECTED' }); expect(signed).toMatchObject({ page: 'ENDED' });
        expect(told).toEqual(['ENDED']); expect(await c.status(ready.review!.runId)).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED' } });
      }
      expect(c.chain.state.sent.length).toBeLessThanOrEqual(1);
    } finally { await c.runtime.close(); }
  });

  it('a rejection records that nothing was sent; a retry re-simulates; a near-expiry Review is renewed, never sent stale', async () => {
    const clock = { offsetMs: 0 }, c = await setup(clock);
    try {
      const wallet = deeplinkTestWallet('phantom', c.key);
      const first = await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' });
      const ready = (await c.toReview(wallet, first)).session;
      const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: await c.ref(), requester: c.requester }) as { url: string };
      // While that wallet request is open, no second session may start for the approval.
      await expect(c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'solflare', returnTo: 'NONE', language: 'EN' }))
        .rejects.toThrow('NATIVE_SIGNING_WALLET_REQUEST_OPEN');
      const rejected = await c.deliver(wallet.reject(signing.url));
      expect(rejected).toMatchObject({ kind: 'PAGE', page: 'ENDED', code: 'WALLET_REQUEST_REJECTED', session: { outcome: { afterSignature: false } } });
      expect(await c.status(ready.review!.runId)).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED' } });
      // The signed answer arriving after the refusal changes nothing.
      expect(await c.deliver(wallet.approve(signing.url))).toMatchObject({ page: 'ENDED' });
      expect(c.chain.state.sent).toHaveLength(0);

      // The owner tries again on the same (applied) approval: a new session, a new proof, a fresh Review.
      const again = await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' });
      const ready2 = (await c.toReview(wallet, again)).session;
      expect(ready2.review!.runId).not.toBe(ready.review!.runId);
      // Confirmed close to its Review's expiry: simulated again at once; its terms are no worse (the same transfer and fee), so the wallet is asked to
      // sign the FRESH run (never stale bytes), the conversation is told which terms went to the wallet, and the confirmed run is never begun.
      clock.offsetMs = 20_000;
      const signing2 = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready2.id, confirmRef: await c.ref(), requester: c.requester });
      expect(signing2.kind).toBe('WALLET');
      const fresh = (await c.native.latestById(c.approvalId, ready2.id))!;
      expect(fresh).toMatchObject({ state: 'AWAITING_SIGNATURE' });
      expect(fresh.review!.runId).not.toBe(ready2.review!.runId);
      expect((await c.status(ready2.review!.runId)).attempt ?? null).toBeNull();
      expect(c.events.at(-1)).toMatchObject({ event: 'REVIEW_RENEWED' });
      await c.deliver(wallet.reject((signing2 as { url: string }).url));
      clock.offsetMs = 0;
      // Someone else's wallet proof never takes an approval this owner already claimed (and the signer is told, nothing sent).
      const other = deeplinkTestWallet('phantom', createMockedSolanaWallet());
      const foreign = await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' });
      expect(await c.toReview(other, foreign)).toMatchObject({ page: 'ENDED', code: 'HANDOFF_ALREADY_CLAIMED' });
      // An unauthenticated refusal on a session's current step only ends that session (never a send, never another session's request).
      const plain = await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' });
      expect(await c.deliver(wallet.reject(plain.connectUrl))).toMatchObject({ page: 'ENDED', code: 'WALLET_REQUEST_REJECTED' });
      expect(c.chain.state.sent).toHaveLength(0);
      // A session past its validity reads as expired to its requester (no new step can start from it).
      clock.offsetMs = 16 * 60_000;
      expect((await c.native.view(c.approvalId, c.requester))!.public).toMatchObject({ state: 'ENDED', outcome: { code: expect.stringMatching(/EXPIRED|REJECTED/) } });
    } finally { await c.runtime.close(); }
  });
  it('never sends an approval its owner already executed on FloFi\'s signing page, shared or not (independent + workflow review)', async () => {
    // Status not shared: the conversation cannot carry its Review and receipt, so native signing does not take the approval over.
    const unshared = await setup();
    try {
      await unshared.signOnPage(false);
      expect(unshared.chain.state.sent).toHaveLength(1);
      await expect(unshared.native.start({ handoffId: unshared.approvalId, requester: unshared.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' }))
        .rejects.toThrow('NATIVE_SIGNING_STATUS_NOT_SHARED');
      expect(unshared.chain.state.sent).toHaveLength(1);
    } finally { await unshared.runtime.close(); }
    // Status shared but never read (so the page's run is not bound): the claimant's run of this exact workflow is found, and nothing is asked of the wallet.
    const shared = await setup();
    try {
      const pageRun = await shared.signOnPage(true);
      const h = await shared.runtime.db.query<{ run_ids: string[] }>('SELECT run_ids FROM mcp_handoffs WHERE handoff_id = $1', [shared.approvalId]);
      expect(h.rows[0]!.run_ids ?? []).not.toContain(pageRun);
      const wallet = deeplinkTestWallet('phantom', shared.key);
      const started = await shared.native.start({ handoffId: shared.approvalId, requester: shared.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' });
      expect(await shared.toReview(wallet, started)).toMatchObject({ page: 'ENDED', code: 'NATIVE_SIGNING_ALREADY_SENT' });
      expect(shared.events.map(e => e.event)).not.toContain('REVIEW_READY');
      expect(shared.chain.state.sent).toHaveLength(1);
    } finally { await shared.runtime.close(); }
  });

  it('a signature after its Review lapsed is refused before the flow: nothing sent, and the conversation is told so honestly (security review)', async () => {
    const clock = { offsetMs: -(15 * 60_000 - 80_000) }, c = await setup(clock);
    try {
      const wallet = deeplinkTestWallet('phantom', c.key);
      // The session's validity ends about 80 s from now; its Review (the flow's clock) about 60 s from now.
      const started = await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' });
      const ready = (await c.toReview(wallet, started)).session;
      clock.offsetMs = 0;
      const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: await c.ref(), requester: c.requester }) as { kind: string; url: string };
      expect(signing.kind).toBe('WALLET');
      const reviewRef = c.events.find(e => e.event === 'REVIEW_READY')!.ref!;
      // Past both: the same confirmation does not hand out the lapsed request again, nor does re-opening it.
      clock.offsetMs = Date.parse(started.expiresAt) - Date.now() + 5_000;
      await expect(c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: reviewRef, requester: c.requester })).rejects.toThrow('NATIVE_CONFIRMATION_LAPSED');
      expect(await c.native.reopen(c.approvalId, ready.id, c.requester)).toBeNull();
      expect((await c.native.view(c.approvalId, c.requester))!.public).toMatchObject({ state: 'ENDED', outcome: { code: 'NATIVE_SESSION_EXPIRED', afterSignature: false } });
      // The owner signs anyway: FloFi refuses it on its own clock, cancels the prepared request and sends nothing.
      const late = await c.deliver(wallet.approve(signing.url));
      expect(late).toMatchObject({ page: 'ENDED', code: 'NATIVE_REVIEW_LAPSED', session: { outcome: { afterSignature: false } } });
      expect(await c.status(ready.review!.runId)).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED' } });
      expect(c.chain.state.sent).toHaveLength(0);
    } finally { await c.runtime.close(); }
  });

  it('the signing page sends between the native confirmation and the signature: the native signature is never broadcast (security review)', async () => {
    const c = await setup();
    try {
      const wallet = deeplinkTestWallet('phantom', c.key);
      const ready = (await c.toReview(wallet, await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' }))).session;
      const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: await c.ref(), requester: c.requester }) as { url: string };
      // The owner backs out of the wallet, resumes the applied approval on FloFi's page (a few blocks later) and sends it there.
      (c.chain.state as { blockHeight: number; slot: number }).blockHeight += 5; (c.chain.state as { slot: number }).slot += 5;
      await c.runOnPage();
      expect(c.chain.state.sent).toHaveLength(1);
      // Back in the wallet, they sign the native request: refused before any broadcast, its own prepared request cancelled.
      const refused = await c.deliver(wallet.approve(signing.url));
      expect(refused).toMatchObject({ page: 'ENDED', code: 'NATIVE_SIGNING_ALREADY_SENT', session: { outcome: { afterSignature: false } } });
      expect(await c.status(ready.review!.runId)).toMatchObject({ attempt: { state: 'CANCELLED' } });
      expect(c.chain.state.sent).toHaveLength(1);
    } finally { await c.runtime.close(); }
  });

  it('a broadcast whose answer was lost is never "nothing sent", and the approval is never sent again (security review)', async () => {
    const paused = { submit: false, lose: true }, c = await setup({ offsetMs: 0 }, paused);
    try {
      const wallet = deeplinkTestWallet('phantom', c.key);
      const ready = (await c.toReview(wallet, await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' }))).session;
      const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: await c.ref(), requester: c.requester }) as { url: string };
      const lost = await c.deliver(wallet.approve(signing.url));
      expect(lost).toMatchObject({ page: 'ENDED', session: { outcome: { afterSignature: true } } });
      expect(c.chain.state.sent).toHaveLength(1);
      paused.lose = false;
      // A new session for the same approval proves the wallet, then is refused: its run may have been sent.
      const again = await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' });
      expect(await c.toReview(wallet, again)).toMatchObject({ page: 'ENDED', code: 'NATIVE_SIGNING_ALREADY_SENT' });
      expect(c.chain.state.sent).toHaveLength(1);
    } finally { await c.runtime.close(); }
  });

  it('a signed answer refused before any broadcast (execution paused) ends as not sent and does not lock the approval; the run claimed a second later stays in its status', async () => {
    const clock = { offsetMs: 5_000 }, paused = { submit: true }, c = await setup(clock, paused);
    try {
      const wallet = deeplinkTestWallet('phantom', c.key);
      const ready = (await c.toReview(wallet, await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' }))).session;
      const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: await c.ref(), requester: c.requester }) as { url: string };
      const refused = await c.deliver(wallet.approve(signing.url));
      expect(refused).toMatchObject({ page: 'ENDED', code: 'EXECUTION_PAUSED', session: { outcome: { afterSignature: false } } });
      expect(c.chain.state.sent).toHaveLength(0);
      expect(await c.status(ready.review!.runId)).toMatchObject({ attempt: { state: 'CANCELLED' } });
      // The pause lifted: a new session for the same approval goes on (the refused run is proven never sent), and sends once.
      paused.submit = false;
      const again = (await c.toReview(wallet, await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' }))).session;
      expect(again.state).toBe('REVIEW_READY');
      const signing2 = await c.native.confirm({ handoffId: c.approvalId, sessionId: again.id, confirmRef: await c.ref(), requester: c.requester }) as { url: string };
      expect(await c.deliver(wallet.approve(signing2.url))).toMatchObject({ page: 'RETURN', session: { state: 'SUBMITTED' } });
      expect(c.chain.state.sent).toHaveLength(1);
      // The first run was simulated before the claim (5 s earlier on the claim's clock): bound to the approval, it is still the approval's own.
      await c.runtime.backend.callFlow('solana-devnet-transfer', 'observe', [again.review!.runId], undefined, c.key.owner);
      const progress = (await c.tool('get_approval_status', { approvalId: c.approvalId })).output as { runs: { executionId: string; reconciled: boolean }[] };
      expect(progress.runs.map(r => r.executionId)).toEqual(expect.arrayContaining([ready.review!.runId, again.review!.runId]));
      expect(progress.runs.find(r => r.executionId === again.review!.runId)).toMatchObject({ reconciled: true });
    } finally { await c.runtime.close(); }
  });
});

/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 (BUILD §11: the existing Solana wallet-direct approval experience): native in-conversation signing of an MCP
 * approval for one Kamino Lend / Jupiter Lend step on the MOCKED in-memory Kamino Lend / Jupiter Lend chains (never a broadcast to a public network).
 * The same guarantees as a Solana transfer: the wallet's proof and a fresh simulation before any transaction request, the lending Review (venue,
 * amount bound, position, fee ceiling) in the conversation and on the signer's page, a confirmation bound to exactly that Review, FloFi broadcasts
 * only the exact reviewed bytes, once; a rejection or bytes signed by another key send nothing; one approval is never sent twice.
 */
const LENDING_SOL = 1_000_000_000n, USDC = SOLANA_MAINNET_TOKENS.USDC.mint;
type LendingFlow = 'kamino-lending' | 'jupiter-lend';
type LendingChain = { readonly rpc: SolanaRpc; readonly state: { readonly sent: readonly string[] }; fundWallet(owner: string, lamports: bigint): void;
  fundToken(owner: string, mint: string, amount: bigint): void };

/** One MCP approval of a single Solana lending step on the MOCKED chain of its protocol (Kamino Lend: SOL supply; Jupiter Lend: Earn USDC supply). */
async function lendingSetup(flow: LendingFlow) {
  const chain: LendingChain = flow === 'kamino-lending' ? createMockedKaminoChain() : createMockedJupiterLendChain({ nowSeconds: Math.floor(Date.now() / 1000) });
  const key = createMockedSolanaWallet();
  chain.fundWallet(key.owner, 10n * LENDING_SOL); chain.fundToken(key.owner, USDC, 100_000_000n);
  const harness = flow === 'kamino-lending' ? { GRYLOO_KAMINO_LENDING_HARNESS: 'MOCKED_LOOPBACK_ONLY' } : { GRYLOO_JUPITER_LEND_HARNESS: 'MOCKED_LOOPBACK_ONLY' };
  const env = { FLOFI_RUNTIME: 'embedded', DATABASE_URL: t.url, VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'claude/native-channel-signing', FLOFI_MCP: 'enabled',
    ...harness, FLOFI_SESSION_SECRET: 's'.repeat(40), ...oauthEnv({ FLOFI_MCP_HANDOFF_MAINNET_NETWORKS: 'solana' }) };
  const runtime = await createEmbeddedRuntime(env, { rpc: { [flow]: chain.rpc }, busyRetries: 3 });
  const tokens = await signIn(oauthClient({ env, store: createPgOAuthStore(runtime.db, runtime.tenantId) }), { scope: 'flofi.strategy flofi.approval flofi.runs' });
  const { account_id: accountId } = (await runtime.db.query<{ account_id: string }>('SELECT account_id FROM mcp_oauth_grants ORDER BY created_at DESC LIMIT 1')).rows[0]!;
  const state = stateOf({ db: runtime.db, tenantId: runtime.tenantId });
  const tool = (name: string, args: unknown) => session({ env, token: tokens.access_token, runtime: embeddedMcpRuntime(runtime), state }).callTool(name, args);
  const events: { event: NativeEvent; session: NativeSession; ref: string | null }[] = [];
  const native = await nativeSigningService(env, { host: { db: runtime.db, tenantId: runtime.tenantId }, runtime: embeddedMcpRuntime(runtime),
    flow: async (name, method, args, context) => runtime.backend.callFlow(name, method, args, undefined, context.principal) as never,
    notify: async (s, event, ref) => { events.push({ event, session: s, ref }); } });
  const strategy = flow === 'kamino-lending' ? { action: 'supply', network: 'solana', protocol: 'kamino', asset: 'SOL', amount: '1' }
    : { action: 'supply', network: 'solana', protocol: 'jupiter-lend', market: 'jupiter-lend-earn-usdc', asset: 'USDC', amount: '10' };
  const composed = (await tool('compose_strategy', { strategy })).output as { strategy: unknown; workflowHash: string };
  const requested = (await tool('request_user_approval', { strategy: composed.strategy, workflowHash: composed.workflowHash })).output as
    { approvalId: string; nativeSigning?: { wallets: string[] } };
  const requester = { kind: 'MCP_ACCOUNT' as const, ref: accountId };
  const deliver = (url: string) => { const p = callbackParts(url); return native.callback(p.handoffId, p.sessionId, p.tag, p.params); };
  const ref = async () => (await native.view(requested.approvalId, requester))!.panel.reviewRef!;
  const status = async (runId: string) => (await runtime.backend.callFlow(flow, 'status', [runId], undefined, key.owner) as
    { value: { notSubmitted?: boolean; attempt: { state: string; signature?: string | null } | null; verdict: string; error: string | null } }).value;
  const toReview = async (wallet: ReturnType<typeof deeplinkTestWallet>, start: { connectUrl: string }) => {
    const proof = await deliver(wallet.approve(start.connectUrl)) as { url: string };
    return await deliver(wallet.approve(proof.url)) as { page: string; code?: string | null; session: NativeSession };
  };
  return { flow, chain, key, runtime, tool, native, requester, approvalId: requested.approvalId, requested, events, deliver, ref, status, toReview };
}

describe('BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: a Solana lending approval is signed natively in the owner\'s wallet', () => {
  it.each(['kamino-lending', 'jupiter-lend'] as const)('%s: proof → fresh simulation + claim → lending Review → bound confirmation → exact signature → one broadcast → reconciled',
    async flow => {
      const c = await lendingSetup(flow);
      try {
        // Offered exactly like a Solana transfer (a SINGLE_FLOW step on a native signing flow).
        expect(c.requested.nativeSigning).toEqual({ wallets: ['phantom', 'solflare'] });
        const wallet = deeplinkTestWallet('phantom', c.key);
        const started = await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'CHATGPT', language: 'EN' });
        expect(new URL(started.connectUrl).searchParams.get('cluster')).toBe('mainnet-beta');
        const reviewed = await c.toReview(wallet, started);
        expect(reviewed).toMatchObject({ page: 'REVIEW', session: { state: 'REVIEW_READY', owner: c.key.owner } });
        const ready = reviewed.session;
        const provider = flow === 'kamino-lending' ? 'Kamino Lend' : 'Jupiter Lend';
        expect(ready.review).toMatchObject({ flow, action: 'supply', owner: c.key.owner, recipient: null, receive: null,
          pay: flow === 'kamino-lending' ? { symbol: 'SOL', amount: '1000000000', decimals: 9 } : { symbol: 'USDC', amount: '10000000', decimals: 6 },
          lending: { provider, mode: 'EXACT', risk: null } });
        expect(ready.review!.runId).toMatch(flow === 'kamino-lending' ? /^kamino-[a-f0-9]{32}$/ : /^jlend-[a-f0-9]{32}$/);
        expect(c.events.map(e => e.event)).toEqual(['REVIEW_READY']);
        // The conversation's Review is the flow's own (venue, amount, fee ceiling); never a health factor.
        const lines = (await c.native.view(c.approvalId, c.requester))!.panel.review!.lines.EN;
        expect(lines).toEqual(expect.arrayContaining(['Review: supply on Solana', expect.stringMatching(new RegExp(`^Protocol: ${provider} · `)),
          flow === 'kamino-lending' ? 'You supply: 1 SOL' : 'You supply: 10 USDC']));
        expect(lines.join(' ')).not.toMatch(/health factor|\bsafe\b|guarantee/i);
        const approval = (await c.tool('get_approval_status', { approvalId: c.approvalId })).output as { status: string; runs: { executionId: string; status: string }[] };
        expect(approval).toMatchObject({ status: 'APPLIED', runs: [{ executionId: ready.review!.runId, status: 'SIMULATED' }] });
        expect(c.chain.state.sent).toHaveLength(0);
        expect(JSON.stringify(publicNativeSession(ready))).not.toContain(c.key.owner);

        const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: await c.ref(), requester: c.requester });
        expect(signing.kind).toBe('WALLET');
        const signUrl = (signing as { url: string }).url;
        expect(wallet.read(signUrl).method).toBe('signTransaction');
        // PREPARED before the wallet is asked; nothing sent.
        expect(await c.status(ready.review!.runId)).toMatchObject({ attempt: { state: 'PREPARED', signature: null } });
        expect(c.chain.state.sent).toHaveLength(0);

        const sent = await c.deliver(wallet.approve(signUrl));
        expect(sent).toMatchObject({ kind: 'PAGE', page: 'RETURN', session: { state: 'SUBMITTED' }, submitted: true });
        expect(c.chain.state.sent).toHaveLength(1);
        // A replayed answer only learns it was sent; never a second broadcast.
        expect(await c.deliver(wallet.approve(signUrl))).toMatchObject({ kind: 'PAGE', page: 'RETURN' });
        expect(await c.native.follow(c.approvalId, ready.id, { attempts: 3, sleep: async () => undefined })).toBe('RECONCILED');
        expect(c.chain.state.sent).toHaveLength(1);
        expect(await c.status(ready.review!.runId)).toMatchObject({ verdict: 'RECONCILED', attempt: { state: 'CONFIRMED' } });
        const after = (await c.tool('get_approval_status', { approvalId: c.approvalId })).output;
        expect(after).toMatchObject({ status: 'APPLIED', runs: [{ executionId: ready.review!.runId, reconciled: true }] });
        // One approval is sent at most once.
        await expect(c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'solflare', returnTo: 'NONE', language: 'EN' }))
          .rejects.toThrow('NATIVE_SIGNING_ALREADY_SENT');
      } finally { await c.runtime.close(); }
    });

  it('a rejection records that nothing was sent under the protocol\'s own wallet code; bytes signed by another key are never broadcast', async () => {
    const c = await lendingSetup('kamino-lending');
    try {
      const wallet = deeplinkTestWallet('phantom', c.key);
      const ready = (await c.toReview(wallet, await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' }))).session;
      const signing = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready.id, confirmRef: await c.ref(), requester: c.requester }) as { url: string };
      expect(await c.deliver(wallet.reject(signing.url))).toMatchObject({ kind: 'PAGE', page: 'ENDED', code: 'WALLET_REQUEST_REJECTED', session: { outcome: { afterSignature: false } } });
      expect(await c.status(ready.review!.runId)).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED', signature: null }, error: 'KAMINO_LEND_WALLET_REJECTED' });
      expect(await c.deliver(wallet.approve(signing.url))).toMatchObject({ page: 'ENDED' });
      expect(c.chain.state.sent).toHaveLength(0);
      // A new session on the same approval: a fresh Review; the answer carries a signature by another key over the reviewed bytes, so the flow
      // refuses it (the owner's signature is verified before anything is persisted or sent) and nothing is broadcast.
      const ready2 = (await c.toReview(wallet, await c.native.start({ handoffId: c.approvalId, requester: c.requester, wallet: 'phantom', returnTo: 'NONE', language: 'EN' }))).session;
      expect(ready2.review!.runId).not.toBe(ready.review!.runId);
      const signing2 = await c.native.confirm({ handoffId: c.approvalId, sessionId: ready2.id, confirmRef: await c.ref(), requester: c.requester }) as { url: string };
      const missigned = await c.deliver(wallet.approve(signing2.url, { signer: createMockedSolanaWallet() }));
      expect(missigned).toMatchObject({ kind: 'PAGE', page: 'ENDED', session: { state: 'ENDED', outcome: { afterSignature: false } } });
      expect(await c.status(ready2.review!.runId)).toMatchObject({ notSubmitted: true, attempt: { state: 'CANCELLED', signature: null }, error: expect.stringMatching(/^KAMINO_LEND_/) });
      expect(c.chain.state.sent).toHaveLength(0);
    } finally { await c.runtime.close(); }
  });
});

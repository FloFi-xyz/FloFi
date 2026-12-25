// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { mayanAuctionLines } from '../domain/financial-observation';
import { useWorkflow } from './workflow-store';
import { useState } from 'react';
import { LIQUIDITY_USDC, LIQUIDITY_WETH } from '@defi-workflow-engine/reference-compiler';
import { useModeA } from './mode-a-store';
import { useModeB } from './mode-b-store';
import { useComposition } from './composition-store';
import { useLiquidity } from './liquidity-store';
import { useSupply } from './supply-store';
import { useLending } from './lending-store';
import { useRouter } from './router-store';
import { useUniversalRouter } from './universal-router-store';
import { usePublicTestnet } from './public-testnet-store';
import { useJupiter } from './jupiter-store';
import { useSolanaLiquidity } from './solana-liquidity-store';
import { useSolanaComposition } from './solana-composition-store';
import { useUniswapLiquidity } from './uniswap-liquidity-store';
import { uniswapPositionReviewAuthorizable, uniswapReviewAuthorizable } from '../domain/uniswap-liquidity-continuation';
import { useOptionalUniswapPosition } from './uniswap-position-store';
import { useRobinhoodTransfer } from './robinhood-transfer-store';
import { useSolanaTransfer } from './solana-transfer-store';
import { useOptionalSolanaLending } from './solana-lending-store';
import { useOptionalJupiterPerps } from './jupiter-perps-store';
import { JUPITER_PERPS_MAINNET } from '@defi-workflow-engine/action-registry';
import { useAcross } from './across-store';
import { useBuild009Wallet } from './build009-wallet-store';
import { useExecutionEnvironment } from './capability-store';
import { reviewedManifest, reviewApprovalCall, type ReviewAuthorization, type ReviewWallet } from '../domain/review-presentation';
import { liquidityPositionOperationPhrase, simulationAmount, type SimulationSource } from '../domain/simulation-presentation';
import { walletChainRef } from '../wallet/evm-networks';
import { ownerBoundSwapReview, quoteDecimals, swapProfile } from '../domain/public-testnet-swap';
import { solanaWalletChainRef } from '../wallet/environment';
import { solanaProviderIdentity } from '../wallet/solana-wallet';
import { lendingView } from '../domain/supply-authoring';

/**
 * BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 (P0-10): whether a not-yet-accepted Review may follow the wallet identity it sees now instead of
 * being retired as "Wallet changed". Only within the same workflow restoration, and only:
 *  - while no wallet is connected on either side (a provider registering or a hint settling changes nothing that was reviewed);
 *  - from "no wallet" to exactly the Review's owner (EVM case-insensitive, Solana exact): the reviewed wallet finished restoring/connecting;
 *  - for the owner already bound (adopted or connected when the Review appeared), its chain going from unknown to known (wallets report the
 *    account first, then the chain).
 * BUILD-FLOFI-E2E-RELIABILITY-001: a Review that binds no owner at all (`unownedChain`: Base and Robinhood swaps, whose quote is the same for
 * every wallet and whose execution re-reads the executing wallet's balance and allowance) also adopts "no wallet" → the first wallet that
 * connects, but only on the Review's own network. Before, such a Review was always retired as "Wallet changed" when the wallet connected
 * after it, which forced a fresh simulation for nothing.
 * An accepted Review never follows anything (a reload or another provider needs a fresh Review), and any other change still retires it.
 */
export type ReviewWalletBinding = { readonly account: string | null; readonly chain: string | null; readonly restorationEpoch: number; readonly adopted: boolean };
export function reviewBindingAdopts(bound: ReviewWalletBinding, current: { readonly account: string | null; readonly chain: string | null }, restorationEpoch: number,
  owner: string | null, walletKind: string, accepted = false, unownedChain: string | null = null): boolean {
  if (accepted || bound.restorationEpoch !== restorationEpoch) return false;
  if (bound.account === null && current.account === null) return true;
  const same = (a: string, b: string) => walletKind === 'solana' ? a === b : a.toLowerCase() === b.toLowerCase();
  if (owner === null && unownedChain !== null && current.account !== null) {
    // The first wallet that connects (its chain may arrive just after its account), then only that wallet's chain becoming the Review's.
    if (bound.account === null) return current.chain === null || current.chain === unownedChain;
    return same(bound.account, current.account) && bound.chain === null && current.chain === unownedChain;
  }
  if (owner === null || current.account === null) return false;
  if (!same(owner, current.account)) return false;
  if (bound.account === null) return true;
  return same(bound.account, current.account) && bound.chain === null && current.chain !== null;
}

/** Review callbacks only: no install, request, begin, submit or execute method crosses this boundary. */
export function useReviewAuthorization(kind: SimulationSource['kind'], operationChain?: string | null): { authorization: ReviewAuthorization; wallet: ReviewWallet } {
  const modeA = useModeA(), modeB = useModeB(), composition = useComposition(), liquidity = useLiquidity();
  const supply = useSupply(), lending = useLending(), router = useRouter(), universal = useUniversalRouter(), publicSwap = usePublicTestnet();
  const jupiter = useJupiter(), solanaPool = useSolanaLiquidity(), uniswapPool = useUniswapLiquidity(), transfer = useRobinhoodTransfer(), across = useAcross();
  const sharedWallet = useBuild009Wallet(), solanaComposition = useSolanaComposition(), solanaTransfer = useSolanaTransfer(), solanaLending = useOptionalSolanaLending()
  const solanaPerps = useOptionalJupiterPerps();
  // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: a staged (or attached) Uniswap position-management run is served by the position store.
  const uniswapPosition = useOptionalUniswapPosition();
  const { restorationEpoch } = useWorkflow();
  const authorization: ReviewAuthorization = { key: null, manifest: null, owner: null, chain: null, ready: false, accepted: false, approve: null, approvals: [], tokens: [], limits: [], technical: null };
  const attach = (key: string, manifest: unknown, policy: unknown, accepted: boolean, approve: (() => void | Promise<void>) | null, ready: boolean, technical: unknown) => {
    const parsed = reviewedManifest(manifest);
    Object.assign(authorization, { key, manifest, policy, accepted, approve, ready, technical, owner: parsed?.owner.address ?? null, chain: parsed?.owner.chainId ?? null });
  };
  const calls = (values: readonly { to: string; data: string }[], chain: string, spenderName?: string) => {
    for (const call of values) { const approval = reviewApprovalCall(call.to, call.data, chain, spenderName); if (approval) authorization.approvals.push(approval); }
  };
  switch (kind) {
    case 'supply': {
      const r = supply.record, q = r?.review; if (!r || !q) break;
      attach(r.id, q.manifest, q.policy, r.authorization === q.commitment, supply.review, !supply.busy && !supply.retired && !r.attempts.length && r.verdict === 'PENDING', q);
      const reserve = lendingView(q.chain, q.asset); authorization.tokens.push({ address: q.asset, chain: q.chain, symbol: reserve.asset, decimals: reserve.decimals });
      calls(q.transactions, q.chain, 'Aave V3 Pool'); break;
    }
    case 'lending': {
      const r = lending.record, q = r?.reviews.at(-1); if (!r || !q) break;
      attach(`${r.id}:${q.commitment}`, q.manifest, q.policy, r.authorization === q.commitment, lending.review, !lending.busy && !lending.retired && !r.attempts.some(a => !a.reconciled && !a.notSubmitted), q);
      for (const call of q.calls) calls([call.tx], q.manifest.owner.chainId, call.id === 'POOL_APPROVAL' ? 'Aave V3 Pool' : call.id === 'ROUTER_APPROVAL' ? 'Uniswap Router' : undefined);
      break;
    }
    case 'router': {
      const r = router.record, q = r?.review; if (!r || !q) break;
      attach(`${r.id}:${q.commitment}`, q.artifacts.manifest, q.artifacts.policy, r.authorization === q.commitment, router.review, !router.busy && !router.retired && ['PREPARED', 'AUTHORIZED'].includes(r.phase) && !r.requote, q);
      for (const token of [q.route.inputToken, q.route.outputToken]) authorization.tokens.push({ address: token.address, chain: token.chainId, symbol: token.symbol, decimals: token.decimals });
      calls(q.calls, q.intent.sourceChain); break;
    }
    case 'universal': {
      const r = universal.record, q = r?.review; if (!r || !q) break;
      attach(`${r.id}:${q.commitment}`, q.artifacts.manifest, q.artifacts.policy, r.authorization === q.commitment, universal.review,
        !universal.busy && !universal.retired && ['PREPARED', 'AUTHORIZED'].includes(r.phase) && !r.requote, q);
      for (const token of [q.route.inputToken, q.route.outputToken]) if (token.address) authorization.tokens.push({ address: token.address, chain: token.chainId, symbol: token.symbol, decimals: token.decimals });
      authorization.limits.push({ label: 'Max spend', value: simulationAmount(q.route.inputAmount, q.route.inputToken.decimals, q.route.inputToken.symbol)! },
        { label: 'Minimum received', value: simulationAmount(q.route.minimumOutput, q.route.outputToken.decimals, q.route.outputToken.symbol)! },
        { label: 'Recipient', value: q.recipient }, { label: 'Provider', value: `${q.route.provider} · order ${q.route.order.orderId.slice(0, 10)}…` });
      authorization.limits.push(...mayanAuctionLines(q.route));
      if (q.source.ecosystem === 'EVM') calls(q.source.calls, q.route.sourceChain, q.route.provider === 'mayan' ? 'Mayan Forwarder' : 'Relay Depository');
      break;
    }
    case 'solana-swap': {
      const r = jupiter.record, q = r?.review; if (!r || !q) break;
      attach(q.commitment, q.manifest, q.policy, r.authorization === q.commitment, jupiter.review, !jupiter.busy && !jupiter.retired && !r.attempt && r.verdict === 'PENDING', q);
      for (const token of [q.input, q.output]) authorization.tokens.push({ address: token.mint, chain: q.chain, symbol: token.symbol === 'USDC' && q.cluster === 'devnet' ? 'devUSDC' : token.symbol, decimals: token.decimals });
      break;
    }
    case 'solana-transfer': {
      const r = solanaTransfer.record, q = r?.review; if (!r || !q) break;
      attach(q.commitment, q.manifest, q.policy, r.authorization === q.commitment, solanaTransfer.review, !solanaTransfer.busy && !solanaTransfer.retired && !r.attempt && r.verdict === 'PENDING', q);
      if (q.asset.mint) authorization.tokens.push({ address: q.asset.mint, chain: q.chain, symbol: q.asset.symbol === 'SPL token' ? `${q.asset.mint.slice(0, 4)}…${q.asset.mint.slice(-4)}` : q.asset.symbol, decimals: q.asset.decimals });
      break;
    }
    case 'solana-lending': {
      // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the exact Kamino Lend / Jupiter Lend Review (its manifest binds the owner, the cluster and the
      // spend limit); approvable only before any attempt exists. Solana lending asks no token approval.
      const r = solanaLending?.record, q = r?.review; if (!solanaLending || !r || !q) break;
      attach(q.commitment, q.manifest, q.policy, r.authorization === q.commitment, solanaLending.review,
        !solanaLending.busy && !solanaLending.retired && !r.attempt && r.verdict === 'PENDING', q);
      authorization.tokens.push({ address: q.asset.mint, chain: q.chain, symbol: q.asset.symbol, decimals: q.asset.decimals });
      break;
    }
    case 'solana-perps': {
      // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: the exact Jupiter Perps Review (its manifest binds the owner, the market, the direction and the
      // USDC bound); approvable only before any attempt exists. The protocol asks no token approval.
      const r = solanaPerps?.record, q = r?.review; if (!solanaPerps || solanaPerps.recovered || !r || !q) break;
      attach(q.commitment, q.manifest, q.policy, r.authorization === q.commitment, solanaPerps.review,
        !solanaPerps.busy && !solanaPerps.retired && !r.attempt && r.verdict === 'PENDING', q);
      authorization.tokens.push({ address: JUPITER_PERPS_MAINNET.collateral.mint, chain: q.chain, symbol: JUPITER_PERPS_MAINNET.collateral.symbol, decimals: JUPITER_PERPS_MAINNET.collateral.decimals });
      break;
    }
    case 'solana-pool': {
      const r = solanaPool.record, q = r?.review; if (!r || !q) break;
      attach(q.commitment, q.manifest, q.policy, r.authorization === q.commitment, solanaPool.review, !solanaPool.busy && !solanaPool.retired && !r.attempt && r.verdict === 'PENDING', q);
      for (const token of [q.token0, q.token1]) authorization.tokens.push({ address: token.mint, chain: q.chain, symbol: token.symbol === 'USDC' && q.cluster === 'devnet' ? 'devUSDC' : token.symbol, decimals: token.decimals });
      break;
    }
    case 'solana-composition': {
      // Before the swap: the composed plan (its acceptance also accepts the exact swap Review). After the swap: the position's own fresh Review.
      // In between (swap reconciled, no position prepared) there is no Review to approve: the next step is a fresh read-only simulation.
      const v = solanaComposition.record; if (!v) break;
      const position = v.phase === 'CONSUMING' && v.liquidity && !v.liquidity.attempt ? v.liquidity : null, idle = !solanaComposition.busy && !solanaComposition.retired;
      if (position) {
        attach(`${v.record.id}:${position.review.commitment}`, position.review.manifest, position.review.policy, position.authorization === position.review.commitment,
          solanaComposition.review, idle, position.review);
        // The position Review binds the server-derived position workflow, not the composed Canvas workflow (P0: without this the Canvas
        // saw a workflow mismatch, never offered approval and only re-prepared the position).
        authorization.boundWorkflow = v.liquidityWorkflow;
      }
      else if (['SIMULATED', 'AUTHORIZED', 'PRODUCING'].includes(v.phase)) attach(`${v.record.id}:${v.record.review.commitment}`, v.record.review.manifest, v.record.review.policy,
        v.record.authorization === v.record.review.commitment, solanaComposition.review, idle && ['SIMULATED', 'AUTHORIZED'].includes(v.phase), v.record.review);
      else break;
      for (const token of [v.record.review.swap.input, v.record.review.swap.output])
        authorization.tokens.push({ address: token.mint, chain: v.record.review.chain, symbol: token.symbol === 'USDC' ? 'devUSDC' : token.symbol, decimals: token.decimals });
      break;
    }
    case 'transfer': {
      const r = transfer.record, q = r?.review; if (!r || !q) break;
      attach(q.commitment, q.manifest, q.policy, r.authorization === q.commitment, transfer.review, !transfer.busy && !transfer.retired && !r.attempt && r.verdict === 'PENDING', q); break;
    }
    case 'fork-swap': {
      const q = modeA.prepared; if (!q) break;
      attach(q.executionId, q.artifacts.manifest, q.artifacts.policy, modeA.reviewAccepted, modeA.acceptReview,
        Boolean(modeA.info?.available && !modeA.busy && !modeA.retired && !modeA.recoveryOnly && !modeA.verifyError && modeA.verified['step-approve'] && modeA.verified['step-swap'] && !modeA.requests.length), q);
      authorization.owner = q.owner; authorization.chain = 'eip155:31337';
      authorization.tokens.push({ address: q.tokenIn, chain: authorization.chain, symbol: q.symbolIn, decimals: q.decimalsIn }, { address: q.tokenOut, chain: authorization.chain, symbol: q.symbolOut, decimals: q.decimalsOut });
      const approval = modeA.verified['step-approve']?.decoded.approve;
      if (approval) authorization.approvals.push({ token: q.tokenIn, chain: authorization.chain, spender: approval.spender, spenderName: 'Uniswap Router', amount: approval.amount, kind: 'exact' }); break;
    }
    case 'fork-pool': {
      const q = liquidity.prepared; if (!q) break;
      attach(q.executionId, q.artifacts.manifest, q.artifacts.policy, liquidity.reviewAccepted, liquidity.acceptReview,
        Boolean(liquidity.verified && !liquidity.retired && !liquidity.recoveryOnly && !liquidity.consumed && !liquidity.busy), q);
      authorization.owner = q.owner; authorization.chain = 'eip155:31337';
      authorization.tokens.push({ address: LIQUIDITY_USDC, chain: authorization.chain, symbol: 'USDC', decimals: 6 }, { address: LIQUIDITY_WETH, chain: authorization.chain, symbol: 'WETH', decimals: 18 });
      if (liquidity.verified) calls([{ to: liquidity.verified.target, data: liquidity.verified.calldata }], authorization.chain, 'Uniswap Position Manager');
      break;
    }
    case 'composition': {
      const q = composition.status?.prepared; if (!q) break;
      attach(q.executionId, q.artifacts.manifest, q.artifacts.policy, composition.reviewed, composition.acceptReview,
        Boolean(composition.info?.available && !composition.retired && !composition.recoveryOnly && !composition.busy && !composition.unknownSubmission), q);
      authorization.owner = typeof q.compiled.permission.owner === 'string' ? q.compiled.permission.owner : authorization.owner;
      authorization.chain = 'eip155:31337';
      authorization.tokens.push({ address: LIQUIDITY_USDC, chain: authorization.chain, symbol: 'USDC', decimals: 6 }, { address: LIQUIDITY_WETH, chain: authorization.chain, symbol: 'WETH', decimals: 18 });
      calls(q.compiled.installation, authorization.chain);
      break;
    }
    case 'delegated-swap': {
      const q = modeB.status?.prepared; if (!q) break;
      attach(q.executionId, null, null, modeB.reviewed, modeB.acceptReview,
        Boolean(modeB.info?.available && !modeB.retired && !modeB.recoveryOnly && !modeB.quoteExpired && !modeB.busy && !modeB.unknownSubmission), q);
      authorization.owner = typeof q.compiled.permission.owner === 'string' ? q.compiled.permission.owner : modeB.info?.owner ?? null; authorization.chain = 'eip155:31337';
      calls(q.compiled.installation, authorization.chain, 'Uniswap Router');
      const symbol = q.direction === 'USDC_TO_WETH' ? 'USDC' : 'WETH';
      authorization.tokens.push({ address: q.tokenIn, chain: authorization.chain, symbol, decimals: symbol === 'USDC' ? 6 : 18 });
      authorization.limits.push({ label: 'Max spend', value: simulationAmount(q.amountIn, symbol === 'USDC' ? 6 : 18, symbol)! });
      const output = symbol === 'USDC' ? 'WETH' : 'USDC';
      authorization.limits.push({ label: 'Minimum received', value: simulationAmount(q.minimumOut, output === 'USDC' ? 6 : 18, output)! });
      for (const [field, label] of [['safe', 'Execution account'], ['executor', 'Authorized executor'], ['recipient', 'Recipient']] as const) {
        const value = q.compiled.permission[field];
        if (typeof value === 'string') authorization.limits.push({ label, value: `${value.slice(0, 6)}…${value.slice(-4)}` });
      }
      break;
    }
    case 'across': {
      const r = across.run; if (!r) break;
      // This legacy path has a real quote/Manifest but only a deterministic demo execution lifecycle.
      // Project its actual bounds without presenting its demo authorization as wallet authority.
      attach(r.executionId, r.review.manifestArtifact, r.review.policyArtifact, false, null, false, r.review);
      authorization.tokens.push({ address: r.quote.inputToken, chain: 'eip155:8453', symbol: 'USDC', decimals: 6 }, { address: r.quote.outputToken, chain: 'eip155:42161', symbol: 'USDC', decimals: 6 });
      calls(r.quote.approvals, 'eip155:8453'); break;
    }
    case 'public': {
      const r = publicSwap.run, q = r?.quote; if (!r || !q) break;
      // A refreshed quote reuses the durable run after approval. Bind the fresh Review
      // to that quote, and permit only confirmed approvals before the unattempted swap.
      const profile = swapProfile(q.chainId), strict = profile ? ownerBoundSwapReview(profile) : false;
      attach(`${q.executionId}:${q.manifestHash}`, null, null, r.reviewedManifestHash === q.manifestHash && !r.divergence, publicSwap.review,
        !publicSwap.busy && !publicSwap.retired && !publicSwap.recoveryOnly && !r.divergence &&
        (!strict || Boolean(q.ownerReview)) &&
        r.attempts.every(a => a.step === 'approval' && a.state === 'CONFIRMED' && (!strict || a.nativeAfter !== null)), q);
      authorization.owner = q.ownerReview?.account ?? q.networkFee?.owner ?? null;
      authorization.chain = `eip155:${q.chainId}`;
      authorization.limits.push({ label: 'Max spend', value: simulationAmount(q.amountIn, quoteDecimals(q, 'input'), q.inputSymbol)! }, { label: 'Max slippage', value: `${(q.slippageBps / 100).toFixed(2)}%` }, { label: 'Minimum received', value: simulationAmount(q.minimumOut, quoteDecimals(q, 'output'), q.outputSymbol)! });
      // ADR-0010 §5 (review UX5): a 0x Gasless swap's approval signature is an EIP-2612 permit that SETS Permit2's allowance to its value (which
      // 0x may make unlimited): it is a token permission the owner authorizes, shown as one (the "no spending cap" wording when unlimited).
      const zx = q.gas?.mechanism === 'ZEROX_GASLESS_SWAP' ? q.gas.zeroEx : null;
      if (zx?.approval) {
        authorization.tokens.push({ address: q.inputToken, chain: authorization.chain, symbol: q.inputSymbol, decimals: quoteDecimals(q, 'input') });
        authorization.approvals.push({ token: q.inputToken, chain: authorization.chain, spender: zx.permit2, spenderName: 'Permit2', amount: zx.approval.value, kind: 'exact' });
      }
      break;
    }
    case 'uniswap-pool': {
      if (uniswapPosition?.engaged) {
        const r = uniswapPosition.record, q = r?.review; if (!r || !q) break;
        // One exact Position Manager request: no token permission, no deposit; the owner authorizes the operation, its minimums and recipient.
        attach(`${r.id}:${q.commitment}`, null, null, r.authorization === q.commitment, uniswapPosition.review,
          !uniswapPosition.busy && !uniswapPosition.retired && uniswapPositionReviewAuthorizable(r), q);
        authorization.owner = q.owner; authorization.chain = `eip155:${q.chainId}`;
        for (const token of [q.token0, q.token1]) authorization.tokens.push({ ...token, chain: authorization.chain });
        authorization.limits.push({ label: 'Operation', value: liquidityPositionOperationPhrase('UNISWAP_V3', q.operation, q.close) },
          { label: 'Position', value: `#${q.position.tokenId}` });
        if (q.liquidityToRemove !== '0') authorization.limits.push({ label: 'Minimum principal', value: `${simulationAmount(q.minimums.amount0Min, q.token0.decimals, q.token0.symbol)} + ${
          simulationAmount(q.minimums.amount1Min, q.token1.decimals, q.token1.symbol)}` }, { label: 'Max slippage', value: `${(q.slippageBps / 100).toFixed(2)}%` });
        authorization.limits.push({ label: 'Recipient', value: q.recipient });
        calls(q.calls, authorization.chain, 'Uniswap Position Manager'); break;
      }
      const r = uniswapPool.record, q = r?.review; if (!r || !q) break;
      // EXEC-01: a Review refreshed in place after a confirmed approval (or after a request refused before the wallet) is authorized again
      // explicitly; its earlier attempts stay on the run.
      attach(`${r.id}:${q.commitment}`, null, null, r.authorization === q.commitment, uniswapPool.review, !uniswapPool.busy && !uniswapPool.retired && uniswapReviewAuthorizable(r), q);
      authorization.owner = q.owner; authorization.chain = `eip155:${q.chainId}`;
      for (const [token, max] of [[q.token0, q.intent.amount0Max], [q.token1, q.intent.amount1Max]] as const) {
        authorization.tokens.push({ ...token, chain: authorization.chain });
        authorization.limits.push({ label: 'Max spend', value: simulationAmount(max, token.decimals, token.symbol)! });
      }
      authorization.limits.push({ label: 'Max slippage', value: `${(q.intent.slippageBps / 100).toFixed(2)}%` }, { label: 'Recipient', value: q.recipient }, { label: 'Price range', value: `${q.range.lowerPrice}–${q.range.upperPrice} USDC per WETH` });
      calls(q.calls, authorization.chain, 'Uniswap Position Manager'); break;
    }
  }
  const environment = useExecutionEnvironment(operationChain ?? authorization.chain);
  const account = environment.walletKind === 'solana' ? jupiter.session?.account.address ?? null : sharedWallet.account;
  const chain = environment.walletKind === 'solana' ? solanaWalletChainRef(environment.walletChain) : sharedWallet.chainId === '0x7a69' ? 'eip155:31337' : walletChainRef(sharedWallet.chainId);
  // EVM signing-provider identity is tracked by object in the shared authority epoch.
  // Discovery can refine the same provider's display key/name without changing authority.
  const providerKey = environment.walletKind === 'solana' && jupiter.session?.wallet ? solanaProviderIdentity(jupiter.session.wallet) : null;
  // revision is the shared wallet's semantic authority epoch, never a read/event counter.
  // Keep it in the binding so even a batched identity round trip permanently retires this Review.
  const identity = JSON.stringify([account, chain, environment.walletKind === 'evm' ? sharedWallet.revision : jupiter.revision ?? 0, restorationEpoch,
    environment.walletKind === 'evm' ? sharedWallet.chainId : environment.walletChain, providerKey]);
  // Keep this guard mounted in the shell. Returning to the old wallet cannot revive the old Review.
  const evmRevision = environment.walletKind === 'evm' ? sharedWallet.revision : null;
  const networkRevision = environment.walletKind === 'evm' ? sharedWallet.networkRevision : null;
  const [binding, setBinding] = useState({ key: authorization.key, identity, changed: false, account, chain, restorationEpoch, adopted: false, evmRevision, networkRevision });
  // BUILD-FLOFI-WALLET-UX-EXECUTION-FIX-001 (P0-10): a Review bound while no wallet was connected yet (the wallet still restoring after a
  // reload or a navigation) adopts the first wallet that connects only when that wallet is exactly the Review's owner and nothing else
  // changed: no false "Wallet changed". Any other wallet, any change once a wallet was bound, or another workflow still retires the Review.
  const publicProfile = kind === 'public' ? swapProfile(publicSwap.run?.quote.chainId) : null;
  const unownedChain = publicProfile && !ownerBoundSwapReview(publicProfile) && authorization.owner === null ? authorization.chain : null;
  // A single move onto the reviewed network with the same EVM account can finish a pending Review.
  // The shared revision detects any intervening account, provider or network changes, including batched events.
  const entersReviewedNetwork = !authorization.accepted && binding.restorationEpoch === restorationEpoch &&
    account !== null && account === binding.account && chain !== null && chain === authorization.chain && chain !== binding.chain &&
    binding.evmRevision !== null && evmRevision === binding.evmRevision + 1 &&
    binding.networkRevision !== null && networkRevision === binding.networkRevision + 1;
  const adopt = binding.key === authorization.key && !binding.changed && binding.identity !== identity && (entersReviewedNetwork ||
    reviewBindingAdopts(binding, { account, chain }, restorationEpoch, authorization.owner, environment.walletKind, authorization.accepted, unownedChain));
  const changed = binding.key === authorization.key && !adopt && (binding.changed || binding.identity !== identity);
  if (binding.key !== authorization.key) setBinding({ key: authorization.key, identity, changed: false, account, chain, restorationEpoch, adopted: false, evmRevision, networkRevision });
  else if (adopt) setBinding({ ...binding, identity, account, chain, adopted: binding.adopted || account !== null, evmRevision, networkRevision });
  else if (changed && !binding.changed) setBinding({ ...binding, changed: true });
  if (changed) authorization.ready = false;
  return { authorization, wallet: { account, chain, environment: environment.walletEnvironment, changed } };
}

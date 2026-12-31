import { supplyDetails, borrowDetails, repayDetails, withdrawDetails } from './supply-authoring';
import { transferDetails, isSolanaTransferNetwork } from './robinhood-transfer-authoring';
import { solanaSwapDetails, solanaSwapLabels, solanaTokenMint } from './jupiter-authoring';
// SPDX-License-Identifier: AGPL-3.0-only
import type { ReviewContext } from '@defi-workflow-engine/reference-linter';
import { editorReducer, type EditorState } from './editor';
import type { Command } from './commands';
import { swapDetails } from './swap-authoring';
import { bridgeDetails } from './bridge-authoring';
import { UNIVERSAL_BRIDGE_ROUTING_LABEL, universalBridgeDetails } from './universal-bridge-authoring';
import { liquidityDetails } from '@defi-workflow-engine/reference-linter';
import { isSolanaPositionProtocol } from './liquidity-positions';
import { solanaLiquidityDetails } from './solana-liquidity-authoring';
import { uniswapLiquidityDetails } from './uniswap-liquidity-authoring';
import { routerDetails, ROUTER_NETWORK_OPTIONS, ROUTER_ROUTING_LABEL } from './router-authoring';

export function describeProposal(before: EditorState, after: EditorState, command: Command, context: ReviewContext): readonly string[] {
  if (after.error) return [after.error];
  if (command.type === 'REMOVE' || command.type === 'REMOVE_MANY') {
    // BUILD-SOLANA-MAINNET-001 (requirement D): a removal names every step it removes, including linked steps that cannot run without it.
    const selected = command.type === 'REMOVE' ? [command.nodeId] : command.nodeIds;
    const gone = before.workflow.nodes.filter(node => !node.actionType.startsWith('mock-') && !after.workflow.nodes.some(kept => kept.nodeId === node.nodeId));
    const linked = gone.filter(node => !selected.includes(node.nodeId)).map(node => node.nodeId);
    return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`, `Remove: ${selected.join(', ')}`,
      ...linked.length ? [`Also removed (cannot run without it): ${linked.join(', ')}`] : [],
      'Removing a step changes only the draft. A transaction already submitted is not cancelled; prior reviews are retired.']);
  }
  if (command.type === 'ADD_SEQUENCE') {
    // BUILD-FLOFI-INTELLIGENCE-001: each step described exactly as its own proposal, in order, then how the sequence runs.
    const lines = [`Revision ${before.workflow.revision} → ${after.workflow.revision}`];
    let state = before;
    for (const [index, step] of command.steps.entries()) {
      const sub = { ...step, source: command.source, baseRevision: state.workflow.revision } as Command, next = editorReducer(state, sub, context);
      lines.push(...describeProposal(state, next, sub, context).filter(line => !line.startsWith('Revision ')).map(line => `Step ${index + 1}: ${line}`));
      state = next;
    }
    for (const [index, bps] of command.shares?.entries() ?? []) if (bps) lines.push(`Step ${index + 1}: uses ${bps / 100}% of what an earlier step actually delivers. The amount shown is that part of its quote.`);
    lines.push('The steps run in order as a reviewed sequence: each one gets its own fresh simulation, Review and wallet signature after the previous step settled. ' +
      (command.exactLast ? 'The last step takes exactly its amount from the wallet, once every step before it settled.' : 'A step that spends an earlier step\'s output uses what that step actually delivered, up to its own amount.'));
    return Object.freeze(lines);
  }
  if (command.type === 'ADD_SOLANA_COMPOSITION') {
    // The swap (new, or the existing step) and the position it funds, added and linked as the Canvas does.
    const added = after.workflow.nodes.filter(node => !before.workflow.nodes.some(old => old.nodeId === node.nodeId));
    const swapNode = command.swap ? added.find(node => solanaSwapDetails(node)) : before.workflow.nodes.find(node => node.nodeId === command.from);
    const swap = swapNode && solanaSwapDetails(swapNode), poolNode = added.find(node => solanaLiquidityDetails(node)), pool = poolNode && solanaLiquidityDetails(poolNode);
    if (swap && pool?.source) {
      const bound = pool.source.token === 0 ? 'SOL' : 'devUSDC', boundMax = pool.source.token === 0 ? pool.maxSol : pool.maxDevUsdc;
      return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`,
        `${command.swap ? 'New' : 'Existing'} node ${swapNode!.nodeId}: Swap ${swap.amount} ${swap.from} → ${swap.to} on Solana Devnet via Orca Whirlpools; slippage ${swap.slippage} bps`,
        `Node ${poolNode!.nodeId}: Orca SOL/devUSDC position funded by that swap's output: ${pool.source.fullOutput ? `100% of the actual reconciled ${bound}` : `the actual reconciled ${bound}, up to ${boundMax}`}` +
          ` plus at most ${pool.source.token === 0 ? `${pool.maxDevUsdc} devUSDC` : `${pool.maxSol} SOL`}`,
        `Range: ${pool.lowerPrice}–${pool.upperPrice} devUSDC per SOL (ticks ${pool.tickLower} to ${pool.tickUpper}); slippage ${pool.slippage} bps`,
        'Two transactions, each simulated, reviewed and signed in your wallet. The swap never repeats; the position is prepared again from the reconciled output. Valueless Devnet test tokens.']);
    }
  }
  if (command.type === 'MANAGE_SOLANA_POSITION') {
    const removed = before.workflow.nodes.filter(node => !node.actionType.startsWith('mock-') && !after.workflow.nodes.some(next => next.nodeId === node.nodeId));
    return Object.freeze([after.workflow === before.workflow ? `Revision ${before.workflow.revision} (workflow unchanged)` : `Revision ${before.workflow.revision} → ${after.workflow.revision}`,
      `FloFi position ${command.positionMint}: ${command.operation === 'EXIT' ? 'remove all liquidity, collect fees and close it' : `remove ${command.partBps! / 100}% of its liquidity and collect fees`}`,
      `Position step: ticks ${command.input.lower} to ${command.input.upper} on Solana Devnet (Orca), its only financial step` +
        (removed.length ? `; removed steps: ${removed.map(node => node.nodeId).join(', ')}` : ''),
      'Applying only prepares the operation for simulation. Nothing is removed until you simulate, review and sign in your wallet.']);
  }
  if (command.type === 'MANAGE_LIQUIDITY_POSITION') {
    // BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: one verified mainnet position's operation; the workflow holds that position's pool step only.
    const { choice: { position, operation, partBps, close }, pool } = command;
    const removed = before.workflow.nodes.filter(node => !node.actionType.startsWith('mock-') && !after.workflow.nodes.some(next => next.nodeId === node.nodeId));
    const id = position.protocol === 'UNISWAP_V3' ? `Uniswap v3 position #${position.positionId}` : `Orca position ${position.positionId}`;
    const what = operation === 'COLLECT' ? 'collect its fees and owed tokens (liquidity unchanged)' : operation === 'DECREASE' ? `remove ${partBps! / 100}% of its liquidity and collect the released tokens and fees`
      : `remove all liquidity and collect everything owed${close ? isSolanaPositionProtocol(position.protocol) ? ', then close the position (rent refunded)' : ', then burn the position NFT' : '; the position NFT stays in the wallet'}`;
    return Object.freeze([after.workflow === before.workflow ? `Revision ${before.workflow.revision} (workflow unchanged)` : `Revision ${before.workflow.revision} → ${after.workflow.revision}`,
      `${id} on ${position.network}: ${what}`,
      `Position step: ${pool.token0.symbol}/${pool.token1.symbol} fee ${pool.feeTier / 10_000}%, ticks ${pool.tickLower} to ${pool.tickUpper}; owner ${position.owner}; slippage ${pool.slippageBps} bps` +
        (removed.length ? `; removed steps: ${removed.map(node => node.nodeId).join(', ')}` : ''),
      'Applying only prepares the operation for simulation. Nothing is removed or collected until you review, confirm and sign in your wallet. Real funds on mainnet.']);
  }
  if (command.type === 'AUTHOR_PERP') {
    // BUILD-FLOFI-JUPITER-PERPS-HACKATHON-001: one Jupiter Perps step, its workflow's only financial step.
    const i = command.input;
    return Object.freeze([after.workflow === before.workflow ? `Revision ${before.workflow.revision} (workflow unchanged)` : `Revision ${before.workflow.revision} → ${after.workflow.revision}`,
      i.operation === 'open' ? `Open a ${i.market} ${i.side} on Jupiter Perps (Solana): ${i.collateral} USDC input collateral, ${i.leverage}x leverage, slippage ${i.slippage} bps`
        : `Close the ${i.market} ${i.side} position ${i.position} on Jupiter Perps (Solana) in full; slippage ${i.slippage} bps`,
      'Nothing is opened or closed until you simulate, review and sign in your wallet. Real funds on Solana mainnet; a leveraged position can be liquidated.']);
  }
  if(command.type==='AUTHOR_LENDING')return [`Revision ${before.workflow.revision} → ${after.workflow.revision}`,`Supply ${command.input.supply} Aave USDC → health checkpoint HF ≥ 2.0 → Borrow ${command.input.borrow} Aave USDC → Swap exactly borrowed USDC to WETH`, `Owner ${command.input.owner}; Base Sepolia; slippage ${command.input.slippage} bps`, 'Debt remains after Swap. If Swap fails, borrowed USDC and debt remain; no automatic repayment or retry.', 'Acceptance replaces the workflow and invalidates previous simulation, Manifest and Review. Full public path must pass before any transaction.'];
  if (command.type === 'AUTHOR_CROSS_CHAIN_LIQUIDITY') return Object.freeze([
    `Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Base USDC → Arbitrum USDC via ${command.input.provider} → pool preparation${command.input.noSwap ? '' : ' → destination WETH swap'} → Uniswap v3 liquidity`,
    `Bridge ${command.input.amount} USDC; ticks ${command.input.tickLower} to ${command.input.tickUpper}; recipient ${command.input.recipient}`,
    'Actual Arbitrum amount and swap output must be reconciled before downstream execution. Each material change needs fresh review.',
    'The workflow is non-atomic. Arbitrum ETH gas must already be available in the destination wallet.',
  ]);
  if (command.type === 'AUTHOR_ACROSS') return Object.freeze([
    `Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Direct Across Base → Arbitrum USDC bridge for ${command.input.amount} USDC`,
    'A fresh Across quote, fixed-provider review and simulated lifecycle are required.',
  ]);
  if (command.type === 'AUTHOR_BRIDGE_SWAP') return Object.freeze([
    `Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    'Base USDC → Arbitrum USDC LI.FI bridge → Arbitrum WETH swap',
    `Bridge ${command.input.amount} USDC; bridge slippage ${command.input.slippageBps} bps; swap slippage ${command.input.swapSlippageBps} bps`,
    'The destination swap waits for MOCKED destination reconciliation and a fresh quote of the actual received amount.',
  ]);
  if (command.type === 'AUTHOR_COMPOSITION') return Object.freeze([
    `Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Base USDC → WETH swap then WETH/USDC 0.05% Uniswap v3 mint in Safe ${command.safe}`,
    `Swap ${command.input.swapUSDC} USDC; slippage ${command.input.slippageBps} bps`,
    `Mint caps ${command.input.mint.weth} WETH and ${command.input.mint.usdc} USDC; minimums ${command.input.mint.minimumWeth} WETH and ${command.input.mint.minimumUsdc} USDC`,
    `Ticks ${command.input.mint.tickLower} to ${command.input.mint.tickUpper}; one typed WETH output dependency`,
    'Material edit invalidates prior quotes, simulation, policy, manifest, permission and attempts.',
  ]);
  const oldNode = 'nodeId' in command ? before.workflow.nodes.find(n => n.nodeId === command.nodeId) : undefined;
  const newNode = after.workflow.nodes.find(n => n.nodeId === ('nodeId' in command ? command.nodeId : `node-${String(before.workflow.revision + 2).padStart(3, '0')}`));
  const routed = newNode && routerDetails(newNode), routedBefore = oldNode && routerDetails(oldNode);
  if (routed) {
    const n = ROUTER_NETWORK_OPTIONS[routed.network], changedNetwork = routedBefore && routedBefore.network !== routed.network;
    return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`,
      `Node ${newNode?.nodeId}: cross-chain bridge ${n.sourceLabel} ${n.pair.source.symbol} → ${n.destinationLabel} ${n.pair.destination.symbol} (Cross-chain Router)`,
      ...changedNetwork ? [`Network: ${ROUTER_NETWORK_OPTIONS[routedBefore.network].sourceLabel} → ${n.sourceLabel}`] : [],
      `Amount: ${routedBefore?.amount ?? 'none'} → ${routed.amount} ${routed.token}; slippage ${routed.slippage} bps`,
      `Recipient on ${routed.network === 'mainnet' ? 'Arbitrum' : n.destinationLabel}: ${routedBefore ? routedBefore.recipientLabel + ' → ' : ''}${routed.recipientLabel}`,
      `Routing: ${ROUTER_ROUTING_LABEL[routed.routing]}`,
      `${routed.network === 'testnet' ? 'Test USDC on public testnets.' : 'Real funds on mainnet.'} A fresh route, transaction simulation and route-bound Manifest review are required before any wallet request.`]);
  }
  // P0 catalog reliability: a Universal Router bridge (any of the five mainnets, Solana included) is described by its own route. It also matches the
  // legacy reader below, whose text is the BUILD-008 Base → Optimism bridge, so it is checked first.
  const universal = newNode && universalBridgeDetails(newNode), universalBefore = oldNode && universalBridgeDetails(oldNode);
  // Review fix: a certified Router bridge converted to a Universal Router bridge says so, with its previous amount.
  const routerBefore = universal && oldNode ? routerDetails(oldNode) : null;
  if (universal) return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Node ${newNode?.nodeId}: cross-chain bridge ${universal.sourceLabel} ${universal.inputSymbol} → ${universal.destinationLabel} ${universal.outputSymbol} (Universal Cross-chain Router)`,
    ...routerBefore ? [`Route: the certified Cross-chain Router route is replaced by the Universal Cross-chain Router (${ROUTER_ROUTING_LABEL[routerBefore.routing]} → ${UNIVERSAL_BRIDGE_ROUTING_LABEL[universal.routing]})`] : [],
    `Amount: ${universalBefore?.amount ?? routerBefore?.amount ?? 'none'} → ${universal.amount} ${universal.inputSymbol}; slippage ${universal.slippage} bps`,
    `Recipient on ${universal.destinationLabel}: ${universal.recipient || 'the connected wallet for that network, bound at Review'}`,
    'Real funds on mainnet. A fresh route, transaction simulation and route-bound Manifest review are required before any wallet request.']);
  const bridge = newNode && bridgeDetails(newNode);
  if (bridge) return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Node ${newNode?.nodeId}: Base → Optimism USDC bridge`,
    `Input ${bridge.amount} USDC; slippage ${bridge.slippageBps} bps`,
    'Recipient is the connected owner. A fresh live LI.FI quote and Manifest review are required.' ]);
  const oldLiquidity = oldNode && liquidityDetails(oldNode, context);
  const newLiquidity = newNode && liquidityDetails(newNode, context);
  if (newLiquidity) return Object.freeze([
    `Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Node ${newNode?.nodeId}: isolated Base WETH/USDC Uniswap v3 position`,
    `WETH maximum: ${oldLiquidity?.amountWeth ?? 'none'} → ${newLiquidity.amountWeth} native units`,
    `USDC maximum: ${oldLiquidity?.amountUsdc ?? 'none'} → ${newLiquidity.amountUsdc} native units`,
    `Minimums: ${oldLiquidity?.minimumWeth ?? 'none'} WETH / ${oldLiquidity?.minimumUsdc ?? 'none'} USDC → ${newLiquidity.minimumWeth} WETH / ${newLiquidity.minimumUsdc} USDC native units`,
    `Ticks: ${oldLiquidity?.tickLower ?? 'none'}–${oldLiquidity?.tickUpper ?? 'none'} → ${newLiquidity.tickLower}–${newLiquidity.tickUpper}`,
    `Fee tier: ${newLiquidity.fee}; recipient: ${newLiquidity.recipient}`,
    'Pool state and position outcome are unobserved. Every liquidity wallet operation needs separate exact Mode A review.',
  ]);
  const oldTransfer=oldNode&&transferDetails(oldNode as Parameters<typeof transferDetails>[0]),newTransfer=newNode&&transferDetails(newNode as Parameters<typeof transferDetails>[0]);
  if(newTransfer&&isSolanaTransferNetwork(newTransfer.network))return [`Send ${newTransfer.amount} ${newTransfer.asset} on ${newTransfer.network}`,`Amount: ${oldTransfer?.amount??'none'} → ${newTransfer.amount}`,
    `Recipient: ${newTransfer.recipient}`,'The exact amount, recipient, network fee and any recipient token account deposit are bound at Review.'];
  // P0 catalog reliability: an EVM transfer is described by its own asset and recipient (it was the BUILD-RH-DEMO test-ETH self-transfer text for every asset).
  if(newTransfer)return [`Send ${newTransfer.amount} ${newTransfer.asset} on ${newTransfer.network}`,`Amount: ${oldTransfer?.amount??'none'} → ${newTransfer.amount} ${newTransfer.asset}`,
    newTransfer.recipient==='CONNECTED_OWNER'?'Recipient: connected owner bound at Review':`Recipient: ${newTransfer.recipient}`,'The exact amount, recipient and network fee are bound at Review.'];
  const oldWithdraw=oldNode&&withdrawDetails(oldNode as Parameters<typeof withdrawDetails>[0]),newWithdraw=newNode&&withdrawDetails(newNode as Parameters<typeof withdrawDetails>[0]);
  if(newWithdraw)return [`Withdraw from Aave V3 on ${newWithdraw.network}`,`Amount: ${oldWithdraw?.amount??'none'} → ${newWithdraw.amount} ${newWithdraw.asset}`,'Recipient: connected owner bound at Review'];
  const oldSupply = oldNode && (repayDetails(oldNode as Parameters<typeof repayDetails>[0]) ?? borrowDetails(oldNode as Parameters<typeof borrowDetails>[0]) ?? supplyDetails(oldNode as Parameters<typeof supplyDetails>[0]));
  const newSupply = newNode && (repayDetails(newNode as Parameters<typeof repayDetails>[0]) ?? borrowDetails(newNode as Parameters<typeof borrowDetails>[0]) ?? supplyDetails(newNode as Parameters<typeof supplyDetails>[0]));
  if (newSupply) return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `${newNode?.actionType==='repay'?'Repay to':newNode?.actionType==='borrow'?'Borrow from':'Supply to'} Aave V3 on ${newSupply.network}`, `Amount: ${oldSupply?.amount ?? 'none'} → ${newSupply.amount} ${newSupply.asset}`,
    `Beneficiary: ${oldSupply?.beneficiary ?? 'none'} → ${newSupply.beneficiary}`, 'Changes require fresh simulation and execution review.']);
  const oldUni = oldNode && uniswapLiquidityDetails(oldNode), newUni = newNode && uniswapLiquidityDetails(newNode);
  if (newUni) return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Node ${newNode?.nodeId}: Concentrated liquidity on ${newUni.network} via ${newUni.provider} (test USDC / WETH pool, fee 0.05%)`,
    `Maximum inputs: ${oldUni ? `${oldUni.maxUsdc} USDC + ${oldUni.maxWeth} WETH` : 'none'} → ${newUni.maxUsdc} USDC + ${newUni.maxWeth} WETH`,
    `Range: ${oldUni ? `${oldUni.lowerPrice}–${oldUni.upperPrice}` : 'none'} → ${newUni.lowerPrice}–${newUni.upperPrice} USDC per WETH (ticks ${newUni.tickLower} to ${newUni.tickUpper}, aligned to spacing 10)`,
    `Slippage: ${oldUni?.slippage ?? 'none'} → ${newUni.slippage} bps; position NFT owner: your connected wallet`,
    'Maxima are limits, not amounts to spend. A read-only Base Sepolia simulation computes the actual deposit; each approval and the mint need their own wallet signature. Test tokens only.']);
  const oldPosition = oldNode && solanaLiquidityDetails(oldNode), newPosition = newNode && solanaLiquidityDetails(newNode);
  if (newPosition) return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Node ${newNode?.nodeId}: Concentrated liquidity on ${newPosition.network} via ${newPosition.provider} (${newPosition.network === 'Solana' ? 'SOL / USDC pool, fee 0.30%' : 'Devnet SOL / devUSDC test pool'})`,
    `Maximum inputs: ${oldPosition ? `${oldPosition.maxSol} SOL + ${oldPosition.maxDevUsdc} ${oldPosition.tokenB}` : 'none'} → ${newPosition.maxSol} SOL + ${newPosition.maxDevUsdc} ${newPosition.tokenB}`,
    `Range: ${oldPosition ? `${oldPosition.lowerPrice}–${oldPosition.upperPrice}` : 'none'} → ${newPosition.lowerPrice}–${newPosition.upperPrice} ${newPosition.tokenB} per SOL (ticks ${newPosition.tickLower} to ${newPosition.tickUpper}, aligned to spacing 64)`,
    `Slippage: ${oldPosition?.slippage ?? 'none'} → ${newPosition.slippage} bps; position owner: your connected wallet`,
    `Maxima are limits, not amounts to spend. A read-only simulation computes the actual deposit; every position transaction needs its own exact review and wallet signature. ${newPosition.network === 'Solana' ? 'Real funds on Solana mainnet.' : 'Valueless Devnet test tokens.'}`]);
  const oldSolana = oldNode && solanaSwapDetails(oldNode), newSolana = newNode && solanaSwapDetails(newNode);
  if (newSolana) { const labels = solanaSwapLabels(newSolana.network); return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Node ${newNode?.nodeId}: Swap ${newSolana.from} → ${newSolana.to} on ${labels.network} via ${labels.provider}`,
    `Input: ${oldSolana ? `${oldSolana.amount} ${oldSolana.from}` : 'none'} → ${newSolana.amount} ${newSolana.from}`,
    `Slippage: ${oldSolana?.slippage ?? 'none'} → ${newSolana.slippage} bps`,
    `Mints: ${solanaTokenMint(newSolana.network, newSolana.from)} → ${solanaTokenMint(newSolana.network, newSolana.to)}`,
    labels.testTokens ? 'A fresh Orca Devnet quote, read-only simulation and exact transaction review are required. Valueless Devnet test tokens; nothing executes automatically.'
      : 'A fresh Jupiter quote, read-only simulation and exact transaction review are required. Real mainnet funds; nothing executes automatically.']); }
  const oldSwap = oldNode && swapDetails(oldNode, context);
  const newSwap = newNode && swapDetails(newNode, context);
  if (newSwap) return Object.freeze([
    `Revision ${before.workflow.revision} → ${after.workflow.revision}`,
    `Node ${newNode?.nodeId}: ${newSwap.from} → ${newSwap.to} on Base`,
    `Input: ${oldSwap?.amount ?? 'none'} → ${newSwap.amount} ${newSwap.from} (${oldSwap?.units ?? 'none'} → ${newSwap.units} native units)`,
    `Slippage: ${oldSwap?.slippage ?? 'none'} → ${newSwap.slippage ?? 'missing'} bps`,
    `Assets: ${JSON.stringify(context.assets[newSwap.from].asset)} → ${JSON.stringify(context.assets[newSwap.to].asset)}`,
    `Amount lock: ${Boolean(oldNode?.lockedParameters.length)} → ${Boolean(newNode?.lockedParameters.length)}`,
    command.type === 'ADD_COW_SWAP' ? 'Minimum output: 0 unquoted; local CoW signed-intent review follows in the simulation' : 'Minimum output: 0 unquoted; execution unavailable',
  ]);
  return Object.freeze([`Revision ${before.workflow.revision} → ${after.workflow.revision}`, `Edit: ${command.type}`]);
}

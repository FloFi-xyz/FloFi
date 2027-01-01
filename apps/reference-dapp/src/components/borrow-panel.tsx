// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { displayTokenAmount } from '../domain/token-amount-display';
import { useLocale } from '../i18n/locale';
import { inCoinOf } from '../domain/coin-words';

import { TokenAmountInput } from './token-amount-input';
import { LendingReserveStatus, reserveOptionLabel, useAaveReserves } from './lending-reserve-status';
import { useContext, useState, type FormEvent } from 'react';
import { createAuthoredBorrow, borrowDetails, lendingCopy, lendingNetworkView, lendingView, LENDING_NETWORKS, lendingReservesFor, lendingAssetFor, lendingNodeAsset, type LendingNetwork, type SupplyInput } from '../domain/supply-authoring';
import { useWorkflow } from '../state/workflow-store';
import { LiveField, SettingsCardContext } from '../state/live-field';
import { useSettingsAmount } from '../state/settings-amount';
import { directEdit } from '../domain/direct-edit';
import { useBuild009Wallet } from '../state/build009-wallet-store';
import { useSupply } from '../state/supply-store';
import { floFiWalletMessage } from '../wallet/flofi-signing';
import type { BorrowObservation } from '@defi-workflow-engine/reference-reconciler';
import { PendingExecutionNote } from './execution-concurrency-notes';
// BUILD-FLOFI-LIQUIDITY-RELIABILITY-GLOBAL-PRECISION-001: exact BigInt arithmetic (a JavaScript Number lost digits of 18-decimal amounts), six
// significant digits; `ceiling` rounds a budget up; `exact` (every digit) for the amount authorized and the sentences that say "exactly".
function human(value:string,decimals:number):string {return displayTokenAmount({units:value,decimals},{marker:false})?.text??value;}
function exact(value:string,decimals:number):string {return displayTokenAmount({units:value,decimals})?.exactText??value;}
function ceiling(value:string,decimals:number):string {return displayTokenAmount({units:value,decimals},{rounding:'up'})?.text??value;}
// A health factor is rounded DOWN (0.9999996 never reads 1: a liquidatable position never looks safe).
function hf(value:string):string {return BigInt(value)===(1n<<256n)-1n?'No debt (∞)':displayTokenAmount({units:value,decimals:18},{rounding:'down'})?.text??value;}
export function BorrowAuthoringForm({nodeId,onDone,direct=false,reviewFormId}:{nodeId?:string;onDone?:()=>void;direct?:boolean;reviewFormId?:string}){
  const { t: tr } = useLocale(),settings=useContext(SettingsCardContext);
  const {state,context,propose,dispatch,amountInputs={},commitCanvasAmount}=useWorkflow(),wallet=useBuild009Wallet();
  const node=state.workflow.nodes.find(n=>n.nodeId===nodeId),existing=node?borrowDetails(node as Parameters<typeof borrowDetails>[0]):null;
  const [error,setError]=useState('');
  const [network,setNetworkState]=useState<LendingNetwork>(existing?.network??'Base Sepolia'),[chosenAsset,setChosenAsset]=useState<string>(existing?.asset??lendingAssetFor(existing?.network??'Base Sepolia'));
  // BUILD AAVE-V3-EXPANSION-001: the network selects its Aave market; the asset is one of that market's registered reserves (never another network's).
  const asset=lendingReservesFor(network).some(reserve=>reserve.symbol===chosenAsset)?chosenAsset:lendingAssetFor(network),shown=lendingNetworkView(network,asset);
  // P03: what the owner changed here and the step does not have yet. Its amount is typed for that network and asset, and Simulate applies them together.
  const live=Boolean(reviewFormId&&nodeId&&existing),moved=Boolean(existing&&(network!==existing.network||chosenAsset!==existing.asset));
  const {amount,setAmount,rename,reset}=useSettingsAmount({nodeId,live,applied:existing?.amount,initial:'0.01',moved});
  const setAsset=(next:string)=>{rename(asset,next);setChosenAsset(next);};
  const setNetwork=(next:LendingNetwork)=>{setNetworkState(next);setAsset(lendingAssetFor(next));};
  const reserves=useAaveReserves(network,wallet.account??null);
  // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: with the network and asset unchanged, Enter applies the amount directly; any other change is reviewed.
  const fieldsChanged=Boolean(existing&&(network!==existing.network||asset!==existing.asset));
  const input:SupplyInput={network,asset,amount,beneficiary:wallet.account??existing?.beneficiary??''};
  const authored=()=>({type:'SET_BORROW' as const,nodeId:nodeId!,input,source:'CANVAS' as const,baseRevision:state.workflow.revision}),edit=live&&moved?directEdit(state,context,()=>{createAuthoredBorrow(nodeId!,input);return authored();}):{valid:false};
  function submit(event:FormEvent){event.preventDefault();
    if(reviewFormId&&nodeId&&existing&&!fieldsChanged){if(amountInputs[nodeId]!==undefined)setError(commitCanvasAmount(nodeId)??'');return;}
    try{
    createAuthoredBorrow(nodeId??'node-preview',input);
    const command=nodeId?{type:'SET_BORROW' as const,nodeId,input,source:'CANVAS' as const,baseRevision:state.workflow.revision}:{type:'ADD_BORROW' as const,input,source:'CANVAS' as const,baseRevision:state.workflow.revision};
    if(direct)dispatch(command);else propose(command);onDone?.();
  }catch(cause){setError(cause instanceof Error&&/AMOUNT|FIELDS/.test(cause.message)?`Enter a positive ${asset} amount with at most ${shown.decimals===6?'six':shown.decimals} decimal places.`:'Connect your borrower wallet and check the amount.');}}
  return <form id={reviewFormId} className="inspector-fields" aria-label={tr(nodeId?'Edit Borrow':'Create Borrow')} onSubmit={submit}>
    <LiveField card={nodeId} draft={live&&moved?JSON.stringify(input):null} {...edit} auto={false} discards={settings?.auto} open={settings?.open}
      discard={()=>{if(!existing)return;setNetworkState(existing.network);setChosenAsset(existing.asset);reset();setError('');}}
      commit={()=>{dispatch(authored());return true;}}/>
    <strong>{tr("Borrow from Aave V3")}</strong>
    <label>{tr("Borrow network")}<select aria-label={tr("Borrow network")} value={network} onChange={e=>setNetwork(e.target.value as LendingNetwork)}>{LENDING_NETWORKS.map(n=><option key={n}>{tr(n)}</option>)}</select></label>
    <label>{tr("Borrow asset")}<select aria-label={tr("Borrow asset")} value={asset} onChange={e=>setAsset(e.target.value)}>{lendingReservesFor(network).map(reserve=>{const option=reserveOptionLabel(reserve,reserves,'borrow',tr,network);return <option key={reserve.asset} value={reserve.symbol} disabled={option.disabled&&reserve.symbol!==asset}>{option.label}</option>;})}</select></label>
    <LendingReserveStatus live={reserves} asset={asset} kind="borrow"/>
    <label>{tr("Borrow amount (")}{tr(asset)})<TokenAmountInput aria-label={tr(`Borrow amount (${asset})`)} value={amount} maxLength={80} onValueChange={value=>{setError('');setAmount(value);}}/></label>
    {!wallet.account&&!existing&&<button type="button" onClick={()=>void wallet.connect()}>{tr("Connect borrower wallet")}</button>}
    <p>{tr("Variable rate. Your connected wallet receives ")}{tr(asset)}{tr(" and takes on the debt.")}</p>
    {error&&<p role="alert">{tr(error)}</p>} { (!reviewFormId||fieldsChanged) && <button type="submit" disabled={!wallet.account&&!existing}>{tr(nodeId?'Review Borrow change':direct?'Add Borrow':'Review Borrow proposal')}</button>}
    {onDone&&<button type="button" className="quiet" onClick={onDone}>{tr("Cancel")}</button>}
  </form>;
}
const messages:Record<string,string>={
  BORROW_INSUFFICIENT_COLLATERAL:'No sufficient collateral was found.',BORROW_COLLATERAL_NOT_ENABLED:'At least one supplied asset must be enabled as collateral in Aave before Borrow. Flofi will not enable it automatically.',
  BORROW_ISOLATION_MODE_UNSUPPORTED:'Your Aave account is in isolation mode. Flofi does not borrow against isolated collateral yet.',BORROW_SILOED_CONFLICT:'This reserve uses siloed borrowing and cannot be combined with your other Aave debt.',
  BORROW_STATE_UNSUPPORTED:'This Aave account state is not supported (for example E-Mode). No transaction was prepared.',BORROW_POSITION_UNVERIFIED:'One of your Aave positions could not be verified against the registered market. No transaction was prepared.',
  BORROW_CAP_EXCEEDED:'This reserve has reached its borrow cap. No transaction was prepared.',
  BORROW_ABOVE_CAPACITY:'The amount exceeds your available borrow capacity.',BORROW_UNSAFE_HEALTH_FACTOR:'This borrow would leave health factor below Flofi’s minimum of 2.0. Reduce the amount.',
  SUPPLY_RESERVE_UNAVAILABLE:'This Aave reserve is currently unavailable.',
  BORROW_RESERVE_UNAVAILABLE:'Borrowing is currently unavailable for this reserve.',BORROW_INSUFFICIENT_LIQUIDITY:'Aave does not have enough available USDC.',BORROW_AUTHORIZATION_STALE:'The reviewed collateral, debt or price changed. Simulate and review again.',
  SUPPLY_AUTHORIZATION_STALE:'Review expired or the wallet state changed. Simulate and review again.',SUPPLY_WRONG_CHAIN:'Switch your wallet to Base Sepolia.',SUPPLY_WRONG_ACCOUNT:'Select the borrower wallet shown in Review.',SUPPLY_REJECTED:'The Borrow request was declined.',
  SUPPLY_INSUFFICIENT_ETH:'The borrower wallet needs Base Sepolia ETH for gas.',SUPPLY_RPC_RATE_LIMITED:'The public provider is busy. Try the read again.',AWAITING_CONFIRMATIONS:'Waiting for network confirmations.',
  SUPPLY_TRANSACTION_NOT_OBSERVED:'The existing Borrow is not visible yet. Observe it again.',SUPPLY_OBSERVATION_BOUND_REACHED:'The bounded search ended. Preserve this record and observe the existing transaction; do not repeat Borrow.',
  BORROW_REVERTED:'Aave reverted the Borrow. No successful debt creation is claimed.',
};
export function BorrowPanel({view}:{view:'simulate'|'execute'}){
  const { t: tr } = useLocale();
  const {state}=useWorkflow(),run=useSupply(),wallet=useBuild009Wallet();
  const node=state.workflow.nodes.find(n=>n.actionType==='borrow'),fields=node?borrowDetails(node as Parameters<typeof borrowDetails>[0]):null;
  const record=run.record?.review.borrow?run.record:null,review=record?.review,risk=review?.state.borrow,shown=lendingView(review?.chain??node?.chainId,review?.asset??(node?lendingNodeAsset(node as Parameters<typeof lendingNodeAsset>[0]):null));
  const pending=record?.notSubmitted?undefined:record?.attempts.find(a=>!a.reconciled),info=run.error??record?.error;
  const observation=record?.observations.at(-1) as BorrowObservation|undefined;
  const coin=(text:string)=>inCoinOf(review?.chain??node?.chainId,text);
  return <section className="panel" aria-label={tr("Aave Borrow")}><h2>{tr(view==='simulate'?'Simulate Borrow':record?.evidence?'Borrow result':'Review Borrow')}</h2>
    <p>{tr("Borrow ")}{tr(fields?.amount??(review?exact(review.amount,shown.decimals):''))} {tr(shown.asset)}{tr(" from Aave V3 on ")}{tr(shown.network)}.</p>
    <p>{tr("Interest-rate mode: Variable (2). No ERC-20 approval required.")}</p>
    {run.retired&&record&&<p role="alert">{tr("The workflow changed. Authorization is invalid. Observe any existing Borrow before starting again.")}</p>}
    {risk&&<><p>{tr("Collateral value: $")}{tr(human(risk.collateralBase,8))}{tr(" · Current debt: $")}{tr(human(risk.debtBase,8))}</p>
      <p>{tr("Available borrow capacity: $")}{tr(human(risk.availableBorrowBase,8))}</p>
      <p>{tr("Health factor before: ")}{tr(hf(risk.healthFactor))}</p><p>{tr("Estimated health factor after: ")}{tr(hf(review!.borrow!.expectedPostHealthFactor))}</p>
      <p>{tr("Estimated debt after transaction: $")}{tr(human(review!.borrow!.debtAfterBase,8))}</p>
      <p>{tr("Liquidation threshold: ")}{tr(human(risk.liquidationThresholdBps,2))}{tr("%. Liquidation becomes possible below health factor 1. Flofi requires at least 2.0; prices and interest can change.")}</p>
      <p>{tr("Estimated maximum network cost: ")}{tr(ceiling(review!.manifest.gasBudgets[0]?.maximumAmount??'0',18))}{coin(tr(" ETH."))}</p></>}
    {view==='simulate'?<><button type="button" disabled={run.busy} onClick={()=>void run.simulate()}>{tr("Simulate Borrow")}</button><PendingExecutionNote pending={Boolean(pending)}/></>:<>
      {review&&wallet.account&&wallet.chainId!==shown.chainHex&&<button type="button" disabled={run.busy||wallet.busy} onClick={()=>void run.switchNetwork()}>{tr("Switch wallet to ")}{tr(shown.network)}</button>}
      {review&&<p>{tr("Borrower / beneficiary: ")}{review.account}</p>}
      {record&&!record.authorization&&!record.attempts.length&&!run.retired&&<button type="button" disabled={run.busy} onClick={()=>void run.review()}>{tr("Accept Borrow review")}</button>}
      {record?.authorization&&!run.retired&&!record.attempts.length&&record.verdict==='PENDING'&&<button type="button" className="primary" disabled={run.busy} onClick={()=>void run.execute()}>{tr("Execute")}</button>}
      {record?.attempts.map(a=><p key={a.step}>{tr("Borrow: ")}{tr(a.reconciled?'Independently verified':record.notSubmitted?'not submitted':a.state.toLowerCase().replaceAll('_',' '))} {a.transactionHash&&<a href={`${shown.explorer}/tx/${a.transactionHash}`} target="_blank" rel="noreferrer">{tr("View transaction")}</a>}</p>)}
      {pending&&record?.verdict==='PENDING'&&<button type="button" disabled={run.busy} onClick={()=>void run.observe()}>{tr("Observe existing transaction")}</button>}
      {record?.notSubmitted&&<p>{tr("The wallet request was not submitted. This attempt is retained. Prepare a fresh owner review for the same intent.")}</p>}
      {record?.notSubmitted&&<button type="button" disabled={run.busy} onClick={()=>void run.recoverReview()}>{tr("Prepare fresh review")}</button>}
      {record?.attempts.length&&!record.evidence?<a download="flofi-aave-borrow-execution-record.json" href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(record,null,2))}>{tr("Download execution record")}</a>:null}
      {record?.evidence&&observation?.postPosition?.borrow&&<><p>{tr("Borrow independently reconciled. Wallet increased by ")}{tr(human(observation.walletDelta!,shown.decimals))} {tr(shown.asset)}{tr("; debt is ")}{tr(human(observation.postPosition.borrow.debt,shown.decimals))} {tr(shown.asset)}{tr("; health factor is ")}{tr(hf(observation.postPosition.borrow.healthFactor))}.</p>
        <a download="flofi-aave-borrow-evidence.json" href={'data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(record.evidence,null,2))}>{tr("Download Evidence Bundle")}</a></>}
    </>}
    {info&&<p role="status">{coin(lendingCopy(messages[info]??floFiWalletMessage(info)??'Borrow needs attention. Inspect technical details and observe any existing transaction.',shown,tr))}</p>}
    <details><summary>{tr("Show technical details")}</summary><pre>{JSON.stringify({error:info,review,attempts:record?.attempts,observations:record?.observations,walletDiagnostic:record?.walletDiagnostic,environment:record?.evidence?.bundle.environment},null,2)}</pre></details>
  </section>;
}

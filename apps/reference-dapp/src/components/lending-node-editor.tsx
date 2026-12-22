// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { useLocale } from '../i18n/locale';

import {useContext,useEffect,useState,type FormEvent} from 'react';
import {AAVE_V3_BASE_SEPOLIA as p,LENDING_BASE_SEPOLIA as u} from '@defi-workflow-engine/action-registry';
import {lendingDetails,lendingNodeInput} from '../domain/lending-authoring';
import {useWorkflow} from '../state/workflow-store';
import {LiveField,SettingsCardContext} from '../state/live-field';
import {TokenAmountInput} from './token-amount-input';

/** Three inspectors, one canonical IR and the existing AUTHOR_LENDING command. */
export function LendingNodeEditor({nodeId,reviewFormId}:{nodeId:string;reviewFormId?:string}) {
  const { t: tr } = useLocale();
  const {state,dispatch,propose,amountInputs={},editCanvasAmount,commitCanvasAmount}=useWorkflow(),input=lendingDetails(state.workflow)!;
  const supply=nodeId==='lending-supply',borrow=nodeId==='lending-borrow';
  const title=supply?'Aave Supply':borrow?'Aave Borrow':'Uniswap Swap';
  const initial=supply?input.supply:borrow?input.borrow:input.slippage;
  const [localValue,setValue]=useState(initial),[error,setError]=useState('');
  const settings=useContext(SettingsCardContext);
  // The field follows the applied value (an undo, a chat edit), also while it stays mounted.
  useEffect(()=>setValue(initial),[initial]);
  /** P03: the swap's slippage applies as it is typed; the two amounts do so from the card. */
  const author=()=>({type:'AUTHOR_LENDING' as const,input:lendingNodeInput(state.workflow,nodeId,localValue),source:'CANVAS' as const,baseRevision:state.workflow.revision});
  const authored=(()=>{try{author();return true;}catch{return false;}})();
  const value = reviewFormId && (supply || borrow) ? amountInputs[nodeId] ?? initial : localValue;
  function submit(event:FormEvent) {
    event.preventDefault();
    // BUILD-FLOFI-SINGLE-AUTH-WORKFLOW-UX-001: an amount draft applies directly, exactly as Enter on the card does.
    if (reviewFormId && amountInputs[nodeId] !== undefined) { setError(commitCanvasAmount(nodeId) ?? ''); return; }
    // The external card button retains the editor's unchanged-value submit guard.
    if (reviewFormId && value === initial && amountInputs[nodeId] === undefined) return;
    try {propose({type:'AUTHOR_LENDING',input:lendingNodeInput(state.workflow,nodeId,value),source:'CANVAS',baseRevision:state.workflow.revision});setError('');}
    catch {setError(supply||borrow?'Enter a positive USDC amount with at most six decimal places.':'Enter slippage from 1 to 300 bps.');}
  }
  return <form id={reviewFormId} className="inspector-fields" aria-label={tr(`Edit ${title}`)} onSubmit={submit}>
    <strong>{tr(title)}{tr(" · Base Sepolia")}</strong>
    {supply?<p>{tr("Aave USDC collateral. Supply must reconcile before the HF ≥ 2 policy checkpoint permits Borrow.")}</p>:borrow?<p>{tr("Variable-rate USDC debt. The exact Borrow output feeds Swap; changing this amount updates its linked input.")}</p>:<>
      <p>{tr("Input: exactly ")}{tr(input.borrow)}{tr(" borrowed USDC, linked to Aave Borrow. Edit the Borrow node to change this amount.")}</p>
      <label>{tr("Output asset")}<select aria-label={tr("Swap output asset")} value="WETH" disabled><option value="WETH">{tr("WETH · Base Sepolia")}</option></select></label>
      <p>{tr("The fresh quote and this slippage bound determine the reviewed minimum WETH output.")}</p>
    </>}
    <label>{tr(supply?'Supply amount (USDC)':borrow?'Borrow amount (USDC)':'Swap slippage (bps)')}
      {supply||borrow ? <TokenAmountInput aria-label={tr(supply?'Supply amount USDC':'Borrow amount USDC')} value={value} maxLength={80} onValueChange={value=>{setError('');if(reviewFormId&&(supply||borrow))editCanvasAmount(nodeId,value);else setValue(value);}}/>
        : <input aria-label={tr("Swap slippage bps")} value={value} inputMode="numeric" maxLength={3} onChange={e=>{setError('');setValue(e.target.value);}}/>}
      {!supply&&!borrow&&<LiveField card={nodeId} draft={localValue===initial?null:localValue} valid={authored} auto={settings?.auto??true} open={settings?.open} commit={()=>{dispatch(author());return true;}} discard={()=>setValue(initial)}/>}
    </label>
    <p>{tr("USDC: ")}{tr(p.asset)}{!supply&&!borrow&&<>{tr(" · WETH: ")}{tr(u.weth)}</>}{tr(" · Owner: ")}{tr(input.owner)}</p>
    {error&&<p role="alert">{tr(error)}</p>}
    {!reviewFormId&&<button type="submit" disabled={value===initial}>{tr("Review ")}{tr(title)}{tr(" change")}</button>}
    <p>{tr("Accepted changes invalidate prior simulation and Review. Approvals are generated execution-plan steps.")}</p>
  </form>;
}

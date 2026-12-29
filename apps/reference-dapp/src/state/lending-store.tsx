// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { WalletPendingNotice } from '../components/wallet-pending-notice';
import { createContext,useContext,useEffect,useRef,useState,type ReactNode } from 'react';
import { isLendingComposition,type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { readLendingComposition } from '@defi-workflow-engine/workflow-contracts';
import { lendingSimulate,lendingReview,lendingBegin,lendingHandoff,lendingReport,lendingObserve,lendingStatus,lendingRefresh,lendingInvalidate,lendingCancelPrepared } from '../app/lending-action';
import { useWorkflow } from './workflow-store';
import { injected,useBuild009Wallet } from './build009-wallet-store';
import { supplyWalletNonce,supplyWalletTransaction } from '../domain/supply-authoring';
import type { LendingRecord } from '../server/lending-composition-service';
type State={record:LendingRecord|null;busy:boolean;signing:boolean;error:string|null;retired:boolean;recovered:boolean;
  simulate():Promise<void>;review():Promise<void>;execute():Promise<void>;observe():Promise<void>;refresh():Promise<void>;cancelPrepared():Promise<void>};
const Context=createContext<State|null>(null),savedRun='gryloo.lending-composition.v1';
// BUILD-SOLANA-MAINNET-001 (requirement E): a new visit starts with an empty Canvas. Only an execution that still needs the owner, or this tab's
// own run after a reload (sessionStorage), is brought back; a finished or never-executed run stays in the Dashboard.
const tabKey=savedRun+':tab';
const tabRun=()=>{try{return window.sessionStorage.getItem(tabKey);}catch{return null;}};
export const lendingRunInProgress=(r:Pick<LendingRecord,'attempts'|'status'>)=>r.attempts.length>0&&!['COMPLETED','FAILED'].includes(r.status);
export function LendingProvider({children}:{children:ReactNode}){
  const {state,restoreLendingCanvas,trackCanvasRestoration}=useWorkflow(),wallet=useBuild009Wallet(),workflow=state.workflow as SemanticWorkflow;
  const [record,setRecord]=useState<LendingRecord|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[recovered,setRecovered]=useState(false),[signing,setSigning]=useState(false);
  const latest=useRef(workflow);latest.current=workflow;const walletRef=useRef(wallet);walletRef.current=wallet;const busyRef=useRef(false),operationEpoch=useRef(0);
  /** The run shown: an answer about another one is never put in its place. */
  const shownRun=useRef<string|null>(null);
  const pristine=recovered&&workflow.revision===0&&workflow.nodes.every(n=>n.actionType.startsWith('mock-'));
  const retired=Boolean(record&&JSON.stringify(workflow)!==JSON.stringify(record.reviews[0]!.workflow)&&!pristine);
  const accept=(r:LendingRecord)=>{if(shownRun.current!==r.id)setError(null);shownRun.current=r.id;setRecord(r);let prior:{id?:string;attempt?:string;hash?:string}|null=null;try{prior=JSON.parse(window.localStorage.getItem(savedRun)??'null');}catch{ /* Durable server history remains authoritative. */ }
    const pending=r.attempts.find(a=>!a.reconciled&&!a.notSubmitted);
    window.localStorage.setItem(savedRun,JSON.stringify({id:r.id,...pending&&prior?.id===r.id&&prior.attempt===pending.id&&prior.hash?{attempt:pending.id,hash:pending.hash??prior.hash}:{}}));
    try{window.sessionStorage.setItem(tabKey,r.id);}catch{ /* the tab marker is a convenience only */ }};
  useEffect(()=>{
    let live=true;
    try {const pointer=JSON.parse(window.localStorage.getItem(savedRun)??'null');
      if(typeof pointer?.id==='string'&&/^lending-[a-f0-9]{32}$/.test(pointer.id))trackCanvasRestoration((async()=>{
        if(typeof pointer.attempt==='string'&&typeof pointer.hash==='string'&&/^0x[0-9a-f]{64}$/.test(pointer.hash))await lendingReport(pointer.id,pointer.attempt,{kind:'HASH',hash:pointer.hash}).catch(()=>undefined);
        return lendingStatus(pointer.id);
      })()).then(result=>{
        // BUILD-FLOFI-EXECUTION-CONSISTENCY-001: a run accepted since the page opened is the current one; the saved run stays in the Dashboard.
        if(live&&result.ok&&!shownRun.current&&(lendingRunInProgress(result.value)||tabRun()===result.value.id)){shownRun.current=result.value.id;setRecord(result.value);setRecovered(true);restoreLendingCanvas(result.value.reviews[0]!.workflow);}}).catch(()=>undefined);
    }catch{setError('LENDING_RECOVERY_POINTER_INVALID');}
    return()=>{live=false;};
  },[restoreLendingCanvas,trackCanvasRestoration]);
  useEffect(()=>{if(record&&retired&&record.authorization)lendingInvalidate(record.id).then(r=>{if(r.ok)setRecord(current=>current===record?r.value:current);})
    .catch(()=>{if(shownRun.current===record.id)setError('LENDING_INVALIDATION_FAILED');});},[record,retired]);
  async function operation(action:()=>Promise<void>){if(busyRef.current)return;const epoch=++operationEpoch.current,run=shownRun.current;busyRef.current=true;setBusy(true);setError(null);
    // The wallet prompt releases the page: an earlier run's late refusal never lands on the operation that took its place.
    try{await action();}catch(cause){if(operationEpoch.current===epoch||shownRun.current===run)setError(cause instanceof Error?cause.message:'LENDING_OPERATION_FAILED');}
    finally{if(operationEpoch.current===epoch){busyRef.current=false;setBusy(false);}}}
  async function simulate(){return operation(async()=>{
    // HOTFIX-WORKFLOW-CONCURRENCY-001: a pending transaction never blocks a new, separate simulation; the earlier run keeps being observed
    // server-side and stays listed in Dashboard.
    const snapshot=latest.current,authored=pristine?record!.reviews[0]!.workflow:snapshot;
    if(!isLendingComposition(authored))throw Error('LENDING_WORKFLOW_REQUIRED');
    // Preserve durable nonce/economic reservations after a proved cancellation or completed checkpoint.
    // The existing refresh path creates a fresh simulation/Review in the same run, with no retry or owner request.
    const result=record?.attempts.length&&!retired?await lendingRefresh(record.id):await lendingSimulate(authored,wallet.account??readLendingComposition(authored).owner);if(!result.ok)throw Error(result.code);
    if(latest.current!==snapshot)throw Error('LENDING_SEMANTIC_EDIT_REQUIRES_REVIEW');accept(result.value);
  });}
  async function review(){return operation(async()=>{if(!record||retired)throw Error('LENDING_SIMULATION_REQUIRED');const r=record.reviews.at(-1)!;
    const result=await lendingReview(record.id,r.commitment,pristine?r.workflow:latest.current);if(!result.ok)throw Error(result.code);accept(result.value);
  });}
  async function observe(){return operation(async()=>{if(!record)throw Error('LENDING_RUN_MISSING');const result=await lendingObserve(record.id);if(!result.ok)throw Error(result.code);accept(result.value);});}
  async function refresh(){return operation(async()=>{if(!record||retired)throw Error('LENDING_RUN_MISSING');const result=await lendingRefresh(record.id);if(!result.ok)throw Error(result.code);accept(result.value);});}
  async function cancelPrepared(){return operation(async()=>{const pending=record?.attempts.find(a=>a.state==='PREPARED'&&!a.reconciled&&!a.notSubmitted);if(!record||!pending)throw Error('LENDING_CANCELLATION_OBSERVE_ONLY');
    const result=await lendingCancelPrepared(record.id,pending.id);if(!result.ok)throw Error(result.code);accept(result.value);
  });}
  async function execute(){return operation(async()=>{
    if(!record||retired||shownRun.current!==record.id)throw Error('LENDING_REVIEW_REQUIRED');const review=record.reviews.at(-1)!;
    if(record.authorization!==review.commitment)throw Error('LENDING_REVIEW_REQUIRED');
    let session=await wallet.session();if(!session)session=await wallet.connect();if(!session)throw Error('LENDING_WALLET_REQUIRED');
    const provider=injected();if(!provider)throw Error('LENDING_WALLET_REQUIRED');
    const snapshot=latest.current,authored=pristine?review.workflow:snapshot;
    const validate=async(nonce?:string)=>{
      const accounts=await provider.request({method:'eth_accounts'}),chain=await provider.request({method:'eth_chainId'});
      if(!Array.isArray(accounts)||String(accounts[0]).toLowerCase()!==review.fields.owner||session.account!==review.fields.owner)throw Error('LENDING_WRONG_ACCOUNT');
      if(chain!=='0x14a34'||session.chainId!=='0x14a34')throw Error('LENDING_WRONG_CHAIN');
      if(injected()!==provider||JSON.stringify(latest.current)!==JSON.stringify(snapshot))throw Error('LENDING_SESSION_CHANGED');
      if(nonce!==undefined&&supplyWalletNonce(await provider.request({method:'eth_getTransactionCount',params:[session.account,'pending']}))!==BigInt(nonce))throw Error('LENDING_NONCE_CHANGED');
    };
    /** While the wallet is open the page may move to a newer run: what this one answers then stays with the server, never shown in its place. */
    const acceptOwn=(value:LendingRecord)=>{if(shownRun.current===record.id)accept(value);};
    let attempt:string|null=null,handoff=false;
    try{
      await validate();const begin=await lendingBegin(record.id,session.account,authored);if(!begin.ok)throw Error(begin.code);
      acceptOwn(begin.value.record);attempt=begin.value.attemptId;
      // Another tab may have refreshed and accepted this run's Review since: what it would send is not what this page reviewed.
      if(begin.value.record.reviews.at(-1)!.commitment!==review.commitment)throw Error('LENDING_REVIEW_REQUIRED');
      await validate(begin.value.record.attempts.at(-1)!.nonce);
      const ready=await lendingHandoff(record.id,attempt);if(!ready.ok)throw Error(ready.code);handoff=true;acceptOwn(ready.value);
      if(walletRef.current.account!==session.account||walletRef.current.chainId!==session.chainId)throw Error('LENDING_SESSION_CHANGED');
      await validate(begin.value.record.attempts.at(-1)!.nonce);
      if(shownRun.current!==record.id||JSON.stringify(latest.current)!==JSON.stringify(snapshot))throw Error('LENDING_SESSION_CHANGED');
      setSigning(true);busyRef.current=false;setBusy(false);
      // Only this explicit owner click reaches the provider submission method. Recovery never does.
      let hash:unknown;try{hash=await provider.request({method:'eth_sendTransaction',params:[supplyWalletTransaction(begin.value.transaction)]});}finally{setSigning(false);}
      if(typeof hash!=='string'||!/^0x[0-9a-fA-F]{64}$/.test(hash))throw Error('LENDING_SUBMISSION_UNKNOWN');
      window.localStorage.setItem(savedRun,JSON.stringify({id:record.id,attempt,hash:hash.toLowerCase()}));
      const report=await lendingReport(record.id,attempt,{kind:'HASH',hash:hash.toLowerCase()});if(!report.ok)throw Error(report.code);acceptOwn(report.value);
    }catch(cause){
      if(attempt){const result=handoff?await lendingReport(record.id,attempt,{kind:'UNKNOWN'}):await lendingCancelPrepared(record.id,attempt);if(result.ok)acceptOwn(result.value);}
      throw cause;
    }
    const result=await lendingObserve(record.id);if(result.ok)acceptOwn(result.value);
  });}
  return <Context.Provider value={{record,busy,signing,error,retired,recovered,simulate,review,execute,observe,refresh,cancelPrepared}}>{signing&&<WalletPendingNotice/>}<div>{children}</div></Context.Provider>;
}
export function useLending(){const value=useContext(Context);if(!value)throw Error('LENDING_PROVIDER_MISSING');return value;}

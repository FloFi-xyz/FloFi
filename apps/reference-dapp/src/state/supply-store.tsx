// SPDX-License-Identifier: AGPL-3.0-only
'use client';
import { WalletPendingNotice } from '../components/wallet-pending-notice';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
import { lendingProfileOfChain, supplyExternalWalletTransaction, supplyFloFiWalletTransaction, supplyWalletNonce, assertSupplyWalletTransaction } from '../domain/supply-authoring';
import { lendingProtocolOf } from '../domain/solana-lending-authoring';
import { useWorkflow } from './workflow-store';
import { injected, useBuild009Wallet } from './build009-wallet-store';
import { supplySimulate, supplyReview, supplyBegin, supplyReport, supplyObserve, supplyStatus, supplyInvalidate, supplyRecoverReview, supplyWalletFailure, supplyWalletTrace, supplyHandoff } from '../app/supply-action';
import type { SupplyRecord, SupplyWalletDiagnostic } from '../server/supply-service';
import { isPristineDraft } from '../domain/initial-workflow';
import { observeWalletNonce, reviewNonceRefusal } from '../domain/wallet-nonce';
import { bindFloFiSigning, FLOFI_REVIEW_LEFT_MS, isFloFiSigningTarget } from '../wallet/flofi-wallet-channel';
import { floFiRefusalCode, signingContextOf } from '../wallet/flofi-signing';
import { OBSERVATION_TIMEOUT_MS, observationTransient, observeUntilSettled } from '../domain/observation-schedule';
import { useRunRecordSync } from './settlement-sync';
/** The refused request can no longer be continued as it was reviewed: the wallet's nonce, the allowance or the reserve changed since. */
const RECOVERY_MOVED_ON=/_RECOVERY_(?:STATE_CHANGED|NOT_AVAILABLE)/;
type Step='APPROVAL'|'SUPPLY'|'BORROW'|'REPAY'|'WITHDRAW';
/** A request that may have reached the network and has no final outcome yet: `supply-service.ts` `observe` keeps resolving it (read-only). */
const UNSETTLED=['SUBMITTING','SUBMISSION_RESULT_UNKNOWN','PENDING'];
/**
 * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: whether following `step`'s attempt (else the attempt the server observes: its first unreconciled
 * one) can stop. Final: any run verdict other than PENDING (RECONCILED, DIVERGENT, INCONCLUSIVE), a request proven not submitted, or an
 * attempt that is reconciled or in a final state (CONFIRMED, REVERTED, RECONCILIATION_REQUIRED, CANCELLED, NOT_FOUND). A reconciled approval
 * ends its own follow: the Supply after it is a separate wallet request the owner starts.
 */
export function supplyFollowSettled(value:SupplyRecord,step?:Step):boolean{
  if(value.verdict!=='PENDING'||value.notSubmitted)return true;
  const attempt=step?value.attempts.findLast(a=>a.step===step):value.attempts.find(a=>!a.reconciled);
  return !attempt||attempt.reconciled||!UNSETTLED.includes(attempt.state);
}
/** A recovered run whose submitted attempt (its hash is known) has no final outcome yet keeps being followed after a reload. */
export function supplyFollowable(value:SupplyRecord):boolean{
  return Boolean(value.attempts.find(a=>!a.reconciled)?.transactionHash)&&!supplyFollowSettled(value);
}
/** After the wallet returned a hash, a failed observation never reads as "nothing was sent": a classified code keeps its meaning, else unknown. */
function afterHash(cause:unknown):string{
  const code=cause instanceof Error?cause.message:'';
  return /^(?:SUPPLY|BORROW|REPAY|WITHDRAW)_[A-Z0-9_]+$/.test(code)&&!/_UNAVAILABLE$|TIMEOUT/.test(code)?code:'SUPPLY_SUBMISSION_UNKNOWN_OBSERVE_EXISTING';
}
function walletValue(value:unknown,depth=0,seen=new Set<object>()):unknown{
  if(value===undefined)return null;
  if(value===null||typeof value==='boolean'||typeof value==='number')return value;
  if(typeof value==='string')return value.slice(0,4096);
  if(typeof value==='bigint')return value.toString();
  if(typeof value!=='object')return String(value);
  if(depth>6||seen.has(value))return '[bounded]';seen.add(value);
  if(Array.isArray(value))return value.slice(0,32).map(v=>walletValue(v,depth+1,seen));
  const result:Record<string,unknown>={};
  for(const name of new Set([...Object.getOwnPropertyNames(value),...['name','code','message','data','cause','stack']])){
    if(/private|secret|password|mnemonic|seed/i.test(name))continue;
    try{const item=(value as Record<string,unknown>)[name];if(item!==undefined)result[name]=walletValue(item,depth+1,seen);}catch{result[name]='[unreadable]';}
    if(Object.keys(result).length>=32)break;
  }
  return result;
}
const key='gryloo:build012a:supply';
type RecoveryPointer={id?:string;step?:'APPROVAL'|'SUPPLY'|'BORROW'|'REPAY'|'WITHDRAW';hash?:string;/** KAN-114: the approval of a recurring deposit this run was made for. */approval?:string;/** The declined request of the same plan as `id` (see `Declined`). */declined?:string};
/** A request its wallet declined while the page already showed a newer simulation of the same plan. */
type Declined={readonly id:string;readonly plan:string;readonly account:string};
type Store={record:SupplyRecord|null;busy:boolean;signing:boolean;error:string|null;retired:boolean;recovered:boolean;
  /** BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the submitted request is being followed by itself (read-only); no manual check is offered meanwhile. */
  following:boolean;simulate():Promise<void>;review():Promise<void>;execute():Promise<void>;observe():Promise<void>;recoverReview():Promise<void>;switchNetwork():Promise<void>};
const Context=createContext<Store|null>(null);
export function SupplyProvider({children,automationId}:{children:ReactNode;/** The approval of a recurring deposit this page opened. */automationId?:string|null}){
  const {runtimeWorkflow}=useWorkflow(),wallet=useBuild009Wallet();
  const [record,setRecord]=useState<SupplyRecord|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[recovered,setRecovered]=useState(false),[signing,setSigning]=useState(false);
  const workflow=runtimeWorkflow as unknown as SemanticWorkflow;
  const latest=useRef(workflow);latest.current=workflow;
  const latestWallet=useRef(wallet);latestWallet.current=wallet;
  const busyRef=useRef(false),operationEpoch=useRef(0);
  // The run currently shown (set with every record the store shows) and whether the provider is mounted: a follow applies only to its own run.
  const shownRun=useRef<string|null>(null),mountedRef=useRef(true);
  /** The request a wallet declined while the page already showed a newer simulation of the same plan (never shown over it). */
  const declined=useRef<Declined|null>(null);
  const [following,setFollowing]=useState<string|null>(null);
  // Every week's deposit is the same workflow, so the run this browser remembers can be another week's: on an approval's page only its own run is shown.
  const approval=useRef(automationId??null);approval.current=automationId??null;
  /** The approval the shown run was made for, wherever it is carried on from. */
  const madeFor=useRef<string|null>(null),shownWorkflow=useRef<string|null>(null);
  const elsewhere=(pointer:RecoveryPointer|null)=>approval.current!==null&&pointer?.approval!==approval.current;
  useEffect(()=>{
    let pointer:RecoveryPointer|null=null;
    try{pointer=JSON.parse(window.localStorage.getItem(key)??'null') as RecoveryPointer|null;}catch{ /* No run is remembered. */ }
    if(!automationId||!elsewhere(pointer))return;
    shownRun.current=null;madeFor.current=null;setRecord(null);setRecovered(false);
  },[automationId]);
  useEffect(()=>{mountedRef.current=true;return()=>{mountedRef.current=false;};},[]);
  const equal=record&&JSON.stringify(record.review.workflow)===JSON.stringify(workflow);
  const pristineRecovery=recovered&&isPristineDraft(workflow);
  const retired=Boolean(record&&!equal&&!pristineRecovery);
  function accept(value:SupplyRecord){
    if(shownRun.current!==value.id)setError(null);shownRun.current=value.id;setRecord(value);
    let prior:RecoveryPointer|null=null;
    try{prior=JSON.parse(window.localStorage.getItem(key)??'null') as RecoveryPointer|null;}catch{ /* The server's durable attempt remains authoritative. */ }
    const attempt=value.attempts.at(-1);
    // Only the hash of that very request: a run's confirmed approval is not the hash of the Supply or Repay that follows it.
    const hash=attempt?.transactionHash??(prior?.id===value.id&&(!attempt||prior.step===attempt.step)?prior.hash:undefined);
    // A Review lasts two minutes: the run that takes its place, on whatever page, is still of the same approval.
    const same=shownWorkflow.current!==null&&shownWorkflow.current===JSON.stringify(value.review.workflow);
    const made=prior?.id===value.id?prior.approval:approval.current??(same?madeFor.current:null)??undefined;madeFor.current=made??null;shownWorkflow.current=JSON.stringify(value.review.workflow);
    window.localStorage.setItem(key,JSON.stringify({id:value.id,...hash?{step:attempt?.step??prior?.step,hash}:{},...made?{approval:made}:{},...declined.current?.plan===shownWorkflow.current?{declined:declined.current.id}:{}}));
  }
  /**
   * BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: follows a submitted request by itself until its outcome is final (`supplyFollowSettled`) on the
   * shared schedule (domain/observation-schedule.ts), instead of one observation and a manual check. Strictly read-only: only the run's
   * `observe` (chain reads and reconciliation of what was already submitted); it never begins, hands off, reports, signs or sends. Each result
   * is applied only while that run is still the one shown, so a newer run is never replaced; it stops on unmount. The manual check stays.
   */
  function follow(id:string,step?:Step){
    const shown=()=>mountedRef.current&&shownRun.current===id;
    setFollowing(id);
    return observeUntilSettled(async()=>{
      const observed=await supplyObserve(id);if(!observed.ok)throw new Error(observed.code);
      if(shown())accept(observed.value);
      return observed.value;
    },value=>supplyFollowSettled(value,step),{active:shown,timeoutMs:OBSERVATION_TIMEOUT_MS,transient:observationTransient}).finally(()=>setFollowing(current=>current===id?null:current));
  }
  // BUILD-FLOFI-WALLET-PARITY-MASTER-001 (P11): once the page's own follow ended, the durable record the worker keeps settling is re-read until it is final.
  useRunRecordSync<SupplyRecord>({record,busy:()=>busyRef.current||following!==null&&following===record?.id,epoch:()=>operationEpoch.current,visible:()=>shownRun.current,
    read:shown=>supplyStatus(shown.id),accept:value=>{accept(value);if(supplyFollowSettled(value))setError(null);}});
  useEffect(()=>{
    let mounted=true;
    try{const pointer=JSON.parse(window.localStorage.getItem(key)??'null') as {id?:unknown;step?:unknown;hash?:unknown;approval?:string;declined?:unknown}|null;
      if(pointer&&typeof pointer.id==='string'&&/^(?:supply|baave|araave|etaave|avaave)-[a-f0-9]{32}$/.test(pointer.id))(async()=>{
        if(typeof pointer.hash==='string'&&/^0x[0-9a-f]{64}$/.test(pointer.hash)&&(pointer.step==='APPROVAL'||pointer.step==='SUPPLY'||pointer.step==='BORROW'||pointer.step==='REPAY'||pointer.step==='WITHDRAW'))
          await supplyReport(pointer.id as string,pointer.step,{kind:'HASH',hash:pointer.hash}).catch(()=>undefined);
        return supplyStatus(pointer.id as string);
      })().then(result=>{/* BUILD-FLOFI-EXECUTION-CONSISTENCY-001: a run accepted since the page opened is the current one; the saved run stays in the Dashboard. */
        if(mounted&&result.ok&&!shownRun.current&&!elsewhere(pointer as RecoveryPointer)){madeFor.current=pointer.approval??null;shownWorkflow.current=JSON.stringify(result.value.review.workflow);shownRun.current=result.value.id;setRecord(result.value);setRecovered(true);
        if(typeof pointer.declined==='string')declined.current={id:pointer.declined,plan:JSON.stringify(result.value.review.workflow),account:result.value.review.account};
        // A run that came back with a submitted request and no final outcome keeps being followed (read-only), as right after the wallet.
        // A failed follow keeps the recovered pending record; the manual check and the durable worker remain.
        if(supplyFollowable(result.value))void follow(result.value.id).catch(()=>undefined);}}).catch(()=>undefined);
    }catch{setError('SUPPLY_RECOVERY_POINTER_INVALID');}
    return()=>{mounted=false;};
  },[]);
  useEffect(()=>{if(record&&retired&&record.authorization)supplyInvalidate(record.id).then(result=>{if(result.ok)setRecord(current=>current===record?result.value:current);})
    .catch(()=>{if(shownRun.current===record.id)setError('SUPPLY_AUTHORIZATION_INVALIDATION_FAILED');});},[record,retired]);
  async function operation(action:()=>Promise<void>){if(busyRef.current)return;const epoch=++operationEpoch.current,run=shownRun.current;busyRef.current=true;setBusy(true);setError(null);
    // The wallet prompt releases the page: an earlier run's late refusal never lands on the operation that took its place.
    try{await action();}catch(cause){if(operationEpoch.current===epoch||shownRun.current===run)setError(cause instanceof Error?cause.message:'SUPPLY_OPERATION_FAILED');}
    finally{if(operationEpoch.current===epoch){busyRef.current=false;setBusy(false);}}}
  async function observe(){await operation(async()=>{if(!record)throw new Error('SUPPLY_RUN_MISSING');const result=await supplyObserve(record.id);if(!result.ok)throw new Error(result.code);accept(result.value);});}
  async function recoverReview(){await operation(async()=>{
    if(!record)throw new Error('SUPPLY_RUN_MISSING');
    const result=await supplyRecoverReview(!record.attempts.length&&record.recoveryOf?record.recoveryOf:record.id);if(!result.ok)throw new Error(result.code);accept(result.value);setRecovered(true);
  });}
  /** A request its wallet declined after the same plan was simulated again: it still holds the nonce, so that plan can only continue it. */
  const declinedFor=(shown:SupplyRecord)=>declined.current?.account===shown.review.account&&declined.current.plan===JSON.stringify(shown.review.workflow)?declined.current.id:undefined;
  async function simulate(){await operation(async()=>{
    // HOTFIX-WORKFLOW-CONCURRENCY-001: a pending transaction never blocks a new, separate simulation; the earlier run keeps being observed
    // server-side and stays listed in Dashboard.
    const authored=pristineRecovery?record!.review.workflow:workflow;
    // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: the Aave store simulates only an Aave V3 node; a Solana lending node never reaches supplySimulate.
    const node=authored.nodes.find(n=>['supply','borrow','repay','withdraw'].includes(n.actionType)&&lendingProtocolOf(n)==='aave-v3'),beneficiary=node?.inputs.find(p=>p.name==='beneficiary');
    if(node?.actionType!=='withdraw'&&beneficiary?.kind!=='ACCOUNT')throw new Error('SUPPLY_BENEFICIARY_REQUIRED');
    const snapshot=latest.current;
    // P05: after a request the wallet provably never sent (declined or refused), Simulate continues that same request at its reserved nonce, as
    // "Prepare fresh review" does; a separate run could never begin there. When the chain has moved on, it is an ordinary new simulation.
    const account=wallet.account??(beneficiary?.kind==='ACCOUNT'?beneficiary.value.address:'');
    const unsent=record&&!retired&&record.verdict==='PENDING'&&(!wallet.account||wallet.account===record.review.account)?record.notSubmitted?record.id:!record.attempts.length?record.recoveryOf??declinedFor(record):undefined:undefined;
    const continued=unsent?await supplyRecoverReview(unsent):null;if(continued&&!continued.ok&&/_RECOVERY_/.test(continued.code))declined.current=null;
    const result=continued&&(continued.ok||!RECOVERY_MOVED_ON.test(continued.code))?continued:await supplySimulate(authored,account);if(!result.ok)throw new Error(result.code);
    if(latest.current!==snapshot)throw new Error('SUPPLY_SEMANTIC_REVISION_CHANGED');accept(result.value);setRecovered(pristineRecovery);
  });}
  async function review(){await operation(async()=>{if(!record||retired)throw new Error('SUPPLY_SIMULATION_REQUIRED');
    const snapshot=pristineRecovery?record.review.workflow:latest.current;
    const result=await supplyReview(record.id,record.review.commitment,snapshot);if(!result.ok)throw new Error(result.code);accept(result.value);
  });}
  // Switching only asks the wallet to move to the reviewed network (adding it from official parameters on 4902); it never signs or sends.
  async function switchNetwork(){await operation(async()=>{
    const profile=record&&lendingProfileOfChain(record.review.chain);if(!profile)throw new Error('SUPPLY_REVIEW_REQUIRED');
    await wallet.switchTo(profile.chainHex);
  });}
  async function execute(){await operation(async()=>{
    const epoch=operationEpoch.current;
    if(!record||retired||shownRun.current!==record.id||record.authorization!==record.review.commitment)throw new Error('SUPPLY_REVIEW_REQUIRED');
    // The reviewed chain fixes the only chain the wallet may be on; it is checked again before the single send.
    const reviewedChain=lendingProfileOfChain(record.review.chain)?.chainHex;if(!reviewedChain)throw new Error('SUPPLY_WRONG_CHAIN');
    let session=await wallet.session();if(!session)session=await wallet.connect();
    if(!session)throw new Error('SUPPLY_WALLET_REQUIRED');
    if(session.chainId!==reviewedChain)throw new Error('SUPPLY_WRONG_CHAIN');
    if(session.account!==record.review.account)throw new Error('SUPPLY_WRONG_ACCOUNT');
    const provider=injected();if(!provider)throw new Error('SUPPLY_WALLET_REQUIRED');
    const snapshot=latest.current,executionWorkflow=pristineRecovery?record.review.workflow:snapshot;
    if(!pristineRecovery&&JSON.stringify(executionWorkflow)!==JSON.stringify(record.review.workflow))throw new Error('SUPPLY_SEMANTIC_REVISION_CHANGED');
    const diagnostic:SupplyWalletDiagnostic={invoked:false,transaction:null,calls:[],error:null,code:'SUPPLY_WALLET_PREFLIGHT'};
    let step:'APPROVAL'|'SUPPLY'|'BORROW'|'REPAY'|'WITHDRAW'|null=null;
    const request=async(method:string,params:unknown[]=[])=>{
      const call:SupplyWalletDiagnostic['calls'][number]={method,params,...method==='eth_sendTransaction'?{submission:true}:{}};diagnostic.calls.push(call);
      try{const result=await provider.request({method,...params.length?{params}:{}});call.result=walletValue(result);return result;}
      catch(cause){call.error=walletValue(cause);throw cause;}
    };
    const validateSession=async(nonce:string)=>{
      const accounts=await request('eth_accounts'),chain=await request('eth_chainId'),pendingNonce=await request('eth_getTransactionCount',[session.account,'pending']);
      if(JSON.stringify(latest.current)!==JSON.stringify(snapshot))throw new Error('SUPPLY_SEMANTIC_REVISION_CHANGED');
      if(injected()!==provider)throw new Error('SUPPLY_WALLET_PROVIDER_CHANGED');
      if(!Array.isArray(accounts)||typeof accounts[0]!=='string'||accounts[0].toLowerCase()!==session.account)throw new Error('SUPPLY_WRONG_ACCOUNT');
      if(typeof chain!=='string'||chain.toLowerCase()!==reviewedChain)throw new Error('SUPPLY_WRONG_CHAIN');
      // BUILD-P0-MAINNET-EXECUTION-RELIABILITY: the classified pre-send check (domain/wallet-nonce.ts); a lagging wallet view is re-read (bounded).
      let first:unknown='0x'+supplyWalletNonce(pendingNonce).toString(16);
      const evidence=await observeWalletNonce({reviewed:BigInt(nonce),read:async()=>{if(first!==undefined){const value=first;first=undefined;return value;}return request('eth_getTransactionCount',[session.account,'pending']);},
        stillCurrent:async()=>{if(JSON.stringify(latest.current)!==JSON.stringify(snapshot))throw new Error('SUPPLY_SEMANTIC_REVISION_CHANGED');if(injected()!==provider)throw new Error('SUPPLY_WALLET_PROVIDER_CHANGED');
          const again=await request('eth_accounts'),chainAgain=await request('eth_chainId');
          if(!Array.isArray(again)||typeof again[0]!=='string'||again[0].toLowerCase()!==session.account)throw new Error('SUPPLY_WRONG_ACCOUNT');
          if(typeof chainAgain!=='string'||chainAgain.toLowerCase()!==reviewedChain)throw new Error('SUPPLY_WRONG_CHAIN');}});
      // Compared with the Review's nonce: a higher wallet count is worded neutrally (the Review may simply be stale).
      const refusal=reviewNonceRefusal('SUPPLY',evidence);if(refusal)throw new Error(refusal);
    };
    /** While the wallet is open the page may move to a newer run: what this one answers then stays with the server, never shown in its place. */
    const acceptOwn=(value:SupplyRecord)=>{if(shownRun.current===record.id)accept(value);};
    try{
      const expectedNonce=(BigInt(record.review.state.nonce)+(record.attempts.some(a=>a.step==='APPROVAL'&&a.reconciled)?1n:0n)).toString();
      await validateSession(expectedNonce); // Read-only provider failures never create an economic attempt.
      // P05: too little of the Review left to confirm in FloFi Wallet. Said here, before the nonce is reserved, instead of after the hand-off.
      if(isFloFiSigningTarget(provider)&&Date.parse(record.review.expiresAt)-Date.now()<FLOFI_REVIEW_LEFT_MS)throw Object.assign(new Error('FLOFI_WALLET_REVIEW_EXPIRING'),{code:4100});
      const begin=await supplyBegin(record.id,session.account,executionWorkflow,...madeFor.current?[madeFor.current] as const:[]);if(!begin.ok)throw new Error(begin.code);declined.current=null;
      acceptOwn(begin.value.record);step=begin.value.step;
      if(begin.value.record.review.commitment!==record.review.commitment)throw new Error('SUPPLY_AUTHORIZATION_REPLACED');
      assertSupplyWalletTransaction(begin.value.transaction,record.review,step);
      // P05: FloFi Wallet signs EIP-1559 only: the same reviewed request, capped at the reviewed gas price. MASTER-003 P04: every other wallet is asked for that
      // form too, without a nonce, so it pays the block's price plus the reviewed tip and never the whole ceiling.
      const transaction=isFloFiSigningTarget(provider)?supplyFloFiWalletTransaction(begin.value.transaction,record.review):supplyExternalWalletTransaction(begin.value.transaction,record.review);diagnostic.transaction=transaction;
      await validateSession(begin.value.record.attempts.at(-1)!.nonce); // Fail closed if session changes during durable preparation.
      const handoff=await supplyHandoff(record.id,step,true);if(!handoff.ok)throw new Error(handoff.code);
      if(latestWallet.current.account!==session.account)throw new Error('SUPPLY_WRONG_ACCOUNT');
      if(latestWallet.current.chainId!==session.chainId)throw new Error('SUPPLY_WRONG_CHAIN');
      if(shownRun.current!==record.id||JSON.stringify(latest.current)!==JSON.stringify(snapshot))throw new Error('SUPPLY_SEMANTIC_REVISION_CHANGED');
      if(injected()!==provider)throw new Error('SUPPLY_WALLET_PROVIDER_CHANGED');
      const made=madeFor.current;
      // This is the sole submission point, reachable only from the owner's Execute click.
      setSigning(true);busyRef.current=false;setBusy(false);
      diagnostic.invoked=true;
      // FloFi Wallet signs only for the reviewed run it is told about (no effect on any other wallet).
      bindFloFiSigning(provider,signingContextOf(record.id,'aave-supply'));
      let hash:unknown;try{hash=await request('eth_sendTransaction',[transaction]);}finally{setSigning(false);}
      if(typeof hash!=='string'||!/^0x[0-9a-fA-F]{64}$/.test(hash))throw new Error('SUPPLY_SUBMISSION_UNKNOWN');
      window.localStorage.setItem(key,JSON.stringify({id:record.id,step,hash:hash.toLowerCase(),...made?{approval:made}:{}}));
      const report=await supplyReport(record.id,step,{kind:'HASH',hash:hash.toLowerCase()});if(!report.ok)throw new Error(report.code);acceptOwn(report.value);
      await supplyWalletTrace(record.id,diagnostic);
    }catch(cause){
      const rejected=!!cause&&typeof cause==='object'&&'code'in cause&&cause.code===4001;
      diagnostic.error=walletValue(cause);
      const send=diagnostic.calls.find(c=>c.method==='eth_sendTransaction'),providerError=send?.error as {code?:unknown}|undefined;
      const refused=send&&send.result===undefined&&typeof providerError?.code==='number'&&[4001,4100,4200,-32600,-32601,-32602].includes(providerError.code);
      if(refused)diagnostic.rejectionCode=providerError.code as number;
      diagnostic.code=!diagnostic.invoked?(cause instanceof Error&&/^(?:SUPPLY|BORROW|REPAY|WITHDRAW)_[A-Z0-9_]+$/.test(cause.message)?cause.message:'SUPPLY_RPC_ERROR_BEFORE_WALLET_SUBMISSION'):'SUPPLY_WALLET_SUBMISSION_RESULT_UNKNOWN';
      console.error('[gryloo/supply/wallet]',diagnostic);
      // Another page of this run prepared a request that may be open in the wallet right now: this page shows it, and says nothing about whether it was sent.
      const held=step?null:await supplyStatus(record.id);
      if(held?.ok&&held.value.attempts.length>record.attempts.length){
        // Prepared and never handed over (this page lost the answer, or the other one closed): observing cancels it, and a hand-off after that is refused.
        const seen=held.value.attempts.at(-1)?.state==='PREPARED'?await supplyObserve(record.id):held;acceptOwn(seen.ok?seen.value:held.value);throw new Error('SUPPLY_EXISTING_ATTEMPT_OBSERVE_ONLY',{cause});}
      if(!diagnostic.invoked||refused){
        if(refused)diagnostic.code=rejected?(step==='APPROVAL'?'SUPPLY_APPROVAL_REJECTED':'SUPPLY_REJECTED'):'SUPPLY_WALLET_REQUEST_REFUSED';
        const failure=await supplyWalletFailure(record.id,diagnostic);if(failure.ok)acceptOwn(failure.value);
        if(failure.ok&&failure.value.notSubmitted&&shownRun.current!==record.id){declined.current={id:record.id,plan:JSON.stringify(record.review.workflow),account:record.review.account};
          if(declined.current.plan===shownWorkflow.current)try{window.localStorage.setItem(key,JSON.stringify({...JSON.parse(window.localStorage.getItem(key)??'{}') as object,declined:record.id}));}catch{ /* Remembered by this page only. */ }}
        // What FloFi itself refused before the wallet is said in its own words, not as a failed read.
        throw new Error(floFiRefusalCode(cause)??(!step&&cause instanceof Error&&/^(?:AUTOMATION|ECONOMIC)_[A-Z_]+$/.test(cause.message)?cause.message:diagnostic.code),{cause});
      }
      await supplyWalletTrace(record.id,diagnostic);
      if(step){const report=await supplyReport(record.id,step,{kind:rejected?'REJECTED':'UNKNOWN',code:diagnostic.code});if(report.ok)acceptOwn(report.value);}
      throw new Error(rejected?(step==='APPROVAL'?'SUPPLY_APPROVAL_REJECTED':'SUPPLY_REJECTED'):'SUPPLY_SUBMISSION_UNKNOWN_OBSERVE_EXISTING',{cause});
    }
    // BUILD-FLOFI-SINGLE-CARD-ONE-CONFIRMATION-001: the owner's one wallet confirmation is followed to its final outcome by itself (read-only;
    // see `follow`), not observed once and left to a manual check. Busy was cleared before the wallet, so the follow blocks no other action.
    // A failure keeps the honest pending record; its message is shown only while this run and this operation are still the current ones.
    const id=record.id;
    if(shownRun.current===id)await follow(id,step??undefined).catch(cause=>{if(operationEpoch.current===epoch&&mountedRef.current&&shownRun.current===id)setError(afterHash(cause));});
  });}
  return <Context.Provider value={{record,busy,signing,error,retired,recovered,following:following!==null&&following===record?.id,simulate,review,execute,observe,recoverReview,switchNetwork}}>{signing&&<WalletPendingNotice/>}<div data-supply-wallet-pending={signing?'true':undefined}>{children}</div></Context.Provider>;
}
export function useSupply(){const value=useContext(Context);if(!value)throw new Error('SUPPLY_PROVIDER_MISSING');return value;}

// SPDX-License-Identifier: AGPL-3.0-only
import { movementOfRecord } from '../automations/movements';
import {describe,it,expect,vi} from 'vitest';
import {mkdtemp,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createSupplyNode,type SemanticWorkflow} from '@defi-workflow-engine/workflow-contracts';
import {createSupplyRun,prepareSupplyAttempt,supplyTransition} from '@defi-workflow-engine/reference-executor';
import {AAVE_V3_BASE_SEPOLIA as p,AAVE_V3_MARKETS} from '@defi-workflow-engine/action-registry';
import {aaveReserveConfig,createAaveMarketFixture} from '../../../../packages/reference-compiler/test/aave-market-fixture';
import {FLOWS} from '../../backend/flows';
import {createSupplyService} from './supply-service';
import {supplyModel,SUPPLY_OWNER,realWrappedApprovalFixture} from '../../e2e/supply-fixtures';
const BASE='eip155:8453';
const workflow:SemanticWorkflow={schemaVersion:'1.0.0',workflowId:'supply',revision:0,nodes:[createSupplyNode('supply',{chain:p.chain,asset:{chainId:p.chain,address:p.asset,decimals:6},amount:'10000000',beneficiary:SUPPLY_OWNER})],resourceEdges:[]};
async function fixture(action:(f:{model:ReturnType<typeof supplyModel>;dir:string;service:ReturnType<typeof createSupplyService>})=>Promise<void>){
 const dir=await mkdtemp(join(tmpdir(),'build012a-service-')),model=supplyModel(),service=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'});
 try{await action({model,dir,service});}finally{await rm(dir,{recursive:true,force:true});}
}
describe('the live reserves of a market with an owner\'s account',()=>{
 it('are shared for a moment, and read again for a caller that works out an amount from them',async()=>{
   const owner='0x'+'2'.repeat(40),usdc=AAVE_V3_MARKETS.find(market=>market.chain===BASE)!.reserves.find(item=>item.symbol==='USDC')!,state={debt:100_000_000n};
   const {rpc}=createAaveMarketFixture(BASE,()=>({reserves:new Map([[usdc.asset,{price:10n**8n,liquidityRate:10n**25n,scaledSupply:10n**12n,config:aaveReserveConfig({ltvBps:7_500,liquidationThresholdBps:7_800,decimals:6})}]]),account:{owner,positions:new Map([[usdc.asset,{debt:state.debt}]])}}));
   const dir=await mkdtemp(join(tmpdir(),'supply-reserves-')),service=createSupplyService({rpc:async()=>{throw new Error('NOT_ASKED');},rpcs:{[BASE]:rpc},journalDir:dir,provenance:'MOCKED',idPrefix:'baave'});
   const debt=async(...args:[string,string,boolean?])=>(await service.reserves(...args)).reserves.find(item=>item.asset===usdc.asset)!.wallet!.debt;
   try{
     expect(await debt(BASE,owner)).toBe('100000000');
     // The repayment lands. A picker may show the moment before; a new repayment is never made of it.
     state.debt=0n;
     expect([await debt(BASE,owner),await debt(BASE,owner,true),await debt(BASE,owner)]).toEqual(['100000000','0','0']);
     // It counts among the reads in flight like any other.
     expect((await Promise.allSettled([1,2,3].map(()=>service.reserves(BASE,owner,true)))).map(item=>item.status==='rejected'?(item.reason as Error).message:'OK')).toEqual(['OK','OK','SUPPLY_RPC_RATE_LIMITED']);
   }finally{await rm(dir,{recursive:true,force:true});}
   const {validate}=FLOWS['base-aave'].methods.reserves!;
   expect([[BASE],[BASE,owner],[BASE,owner,true],[BASE,owner,false],[BASE,owner,'true'],['eip155:1',owner,true]].map(args=>validate(args))).toEqual([true,true,true,false,false,false]);
 });
});
describe('Supply service lifecycle',()=>{
 it('persists before submission; approval reconciles first; Supply reconciles and exports honest MOCKED evidence',async()=>fixture(async({model,dir,service})=>{
   let run=await service.simulate(workflow,SUPPLY_OWNER);run=await service.review(run.id,run.review.commitment,workflow);
   for(const step of ['APPROVAL','SUPPLY']){
     const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);expect(begin.step).toBe(step);
     const durable=await readFile(join(dir,run.id+'.jsonl'),'utf8');expect(durable).toContain('PREPARED');expect(JSON.parse(durable.trim().split('\n').at(-1)!).attempts.at(-1).state).toBe('PREPARED');expect(durable).toContain(begin.transaction.data);
     await service.handoff(run.id,begin.step);const hash=await model.rpc('MOCK_submit',[begin.transaction]) as string;await service.report(run.id,begin.step,{kind:'HASH',hash});run=await service.observe(run.id);
   }
   expect(run.verdict).toBe('RECONCILED');expect(run.evidence?.bundle.environment).toBe('MOCKED');expect(run.attempts).toHaveLength(2);expect(model.transactions).toHaveLength(2);
   // P02: what a strategy counts of it is its principal, with the gas of both transactions.
   expect(movementOfRecord(run,{id:run.id,occurrenceId:'occ',at:'2026-12-01T00:00:00Z',kind:'DEPOSIT'})).toMatchObject({spent:[{units:run.review.amount,asset:{decimals:6}}],received:[],networkFees:run.observations.filter(o=>o.verdict==='RECONCILED').map(o=>({units:o.cost,asset:{symbol:'ETH'}}))});
   await expect(service.begin(run.id,SUPPLY_OWNER,workflow)).rejects.toThrow();expect(model.transactions).toHaveLength(2);
 }));
 it.each(['APPROVAL','SUPPLY'] as const)('restart recovers uncertain %s without duplicate intent',async step=>fixture(async({model,dir,service})=>{
   if(step==='SUPPLY')model.state.allowance=10000000n;
   let run=await service.simulate(workflow,SUPPLY_OWNER);run=await service.review(run.id,run.review.commitment,workflow);const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);
   await service.handoff(run.id,begin.step);const hash=await model.rpc('MOCK_submit',[begin.transaction]);await service.report(run.id,step,{kind:'UNKNOWN'});
   const restarted=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'});run=await restarted.observe(run.id);
   expect(run.attempts[0]?.transactionHash).toBe(hash);expect(run.attempts[0]?.reconciled).toBe(true);expect(model.transactions).toHaveLength(1);
   if(step==='APPROVAL'){const supply=await restarted.begin(run.id,SUPPLY_OWNER,workflow);expect(supply.step).toBe('SUPPLY');}
   else await expect(restarted.begin(run.id,SUPPLY_OWNER,workflow)).rejects.toThrow();
 }));
 it('sufficient allowance omits approval and a second run cannot reserve an existing nonce',async()=>fixture(async({model,service})=>{
   model.state.allowance=10000000n;const a=await service.simulate(workflow,SUPPLY_OWNER),b=await service.simulate(workflow,SUPPLY_OWNER);
   await service.review(a.id,a.review.commitment,workflow);await service.review(b.id,b.review.commitment,workflow);expect((await service.begin(a.id,SUPPLY_OWNER,workflow)).step).toBe('SUPPLY');
   await expect(service.begin(b.id,SUPPLY_OWNER,workflow)).rejects.toThrow('NONCE_ALREADY_RESERVED');
 }));
 it.each(['APPROVAL','SUPPLY'] as const)('preserves reverted %s without false reconciliation or retransmission',async step=>fixture(async({model,service})=>{
   if(step==='SUPPLY')model.state.allowance=10000000n;let run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);
   model.state.revert=true;await service.handoff(run.id,begin.step);const hash=await model.rpc('MOCK_submit',[begin.transaction]) as string;await service.report(run.id,step,{kind:'HASH',hash});run=await service.observe(run.id);expect(run.verdict).toBe('DIVERGENT');expect(run.evidence).toBeNull();expect(run.attempts[0]?.state).toBe('REVERTED');expect((await service.report(run.id,step,{kind:'HASH',hash})).attempts[0]?.state).toBe('REVERTED');
 }));
 it('semantic invalidation and stale/replaced reviews fail closed',async()=>fixture(async({service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await expect(service.review(run.id,'0x'+'a'.repeat(64),workflow)).rejects.toThrow('REPLACED');
   await service.review(run.id,run.review.commitment,workflow);await expect(service.begin(run.id,SUPPLY_OWNER,{...workflow,revision:1})).rejects.toThrow('STALE');await service.invalidate(run.id);await expect(service.begin(run.id,SUPPLY_OWNER,workflow)).rejects.toThrow('REVIEW_REQUIRED');
 }));
 it.each(['APPROVAL','SUPPLY'] as const)('owner rejection of %s remains observation-only',async step=>fixture(async({model,service})=>{
   if(step==='SUPPLY')model.state.allowance=10000000n;let run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,step);run=await service.report(run.id,step,{kind:'REJECTED'});expect(run.error).toContain('REJECTED');
   await expect(service.begin(run.id,SUPPLY_OWNER,workflow)).rejects.toThrow('OBSERVE_ONLY');expect(model.transactions).toHaveLength(0);
 }));
 it('preserves a confirmed approval when the later Supply reverts',async()=>fixture(async({model,service})=>{
   let run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);
   const approval=await service.begin(run.id,SUPPLY_OWNER,workflow);const approvalHash=await model.rpc('MOCK_submit',[approval.transaction]) as string;
   await service.report(run.id,'APPROVAL',{kind:'HASH',hash:approvalHash});await service.observe(run.id);
   const supply=await service.begin(run.id,SUPPLY_OWNER,workflow);model.state.revert=true;
   const hash=await model.rpc('MOCK_submit',[supply.transaction]) as string;await service.report(run.id,'SUPPLY',{kind:'HASH',hash});run=await service.observe(run.id);
   expect(run.attempts[0]).toMatchObject({step:'APPROVAL',transactionHash:approvalHash,reconciled:true});expect(run.attempts[1]?.state).toBe('REVERTED');
   expect(run.observations.map(o=>o.verdict)).toEqual(['RECONCILED','DIVERGENT']);expect(run.evidence).toBeNull();
 }));
 it('rejects journal truncation or altered durable economic identity after restart',async()=>fixture(async({model,dir,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);await service.begin(run.id,SUPPLY_OWNER,workflow);
   const path=join(dir,run.id+'.jsonl'),lines=(await readFile(path,'utf8')).trimEnd().split('\n');
   const latest=JSON.parse(lines.at(-1)!);latest.attempts[0].nonce='999';lines.push(JSON.stringify(latest));await writeFile(path,lines.join('\n')+'\n');
   const restarted=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'});await expect(restarted.load(run.id)).rejects.toThrow('CORRUPT');expect(model.transactions).toHaveLength(0);
 }));

 it('records bounded NOT_FOUND without claiming non-broadcast, then prepares a read-only fresh review for the same nonce',async()=>fixture(async({model,dir,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);
   const original=await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,'APPROVAL');await service.report(run.id,'APPROVAL',{kind:'UNKNOWN',code:'SUPPLY_WALLET_SUBMISSION_RESULT_UNKNOWN'});
   model.state.block=200;const absent=await service.observe(run.id);
   expect(absent.absence).toMatchObject({outcome:'NOT_FOUND',latestNonce:'0',pendingNonce:'0',allowance:'0'});
   expect(absent.attempts[0]?.state).toBe('SUBMISSION_RESULT_UNKNOWN');expect(absent.authorization).toBeNull();expect(absent.evidence).toBeNull();
   const restarted=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'});expect((await restarted.load(run.id)).submissionError).toBe('SUPPLY_WALLET_SUBMISSION_RESULT_UNKNOWN');
   const fresh=await restarted.recoverReview(run.id);expect(fresh.recoveryOf).toBe(run.id);expect(fresh.attempts).toEqual([]);expect(fresh.ownerInitiated).toBe(false);expect(fresh.authorization).toBeNull();
   await expect(restarted.begin(fresh.id,SUPPLY_OWNER,workflow)).rejects.toThrow('REVIEW_REQUIRED');
   await restarted.review(fresh.id,fresh.review.commitment,workflow);const retry=await restarted.begin(fresh.id,SUPPLY_OWNER,workflow);
   expect(retry.transaction).toEqual(original.transaction);await expect(restarted.handoff(fresh.id,'APPROVAL',true)).rejects.toThrow('RECOVERY_NOT_AVAILABLE');expect(model.transactions).toHaveLength(0);
   const lease=(await readFile(join(dir,SUPPLY_OWNER+'-0.intent'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));expect(lease.map(l=>l.id)).toEqual([run.id,fresh.id]);
   const hash=await model.rpc('MOCK_submit',[retry.transaction]) as string;await restarted.report(fresh.id,'APPROVAL',{kind:'HASH',hash});expect((await restarted.observe(fresh.id)).attempts[0]?.reconciled).toBe(true);expect(model.transactions).toHaveLength(1);
 }));
 it('never makes recovery available before the observation bound, when nonce advances, or when allowance changes',async()=>fixture(async({model,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,'APPROVAL');
   expect((await service.observe(run.id)).absence).toBeUndefined();await expect(service.recoverReview(run.id)).rejects.toThrow('NOT_AVAILABLE');
   model.state.block=200;model.state.nonce=1;expect((await service.observe(run.id)).absence).toBeUndefined();
   model.state.nonce=0;model.state.allowance=10000000n;expect((await service.observe(run.id)).absence).toBeUndefined();
   model.state.allowance=0n;await service.observe(run.id);model.state.nonce=1;
   await expect(service.recoverReview(run.id)).rejects.toThrow('STATE_CHANGED');expect(model.transactions).toHaveLength(0);
 }));
 it('serializes competing explicit retries and retains the original lease bytes, including the legacy single-line format',async()=>fixture(async({model,dir,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,'APPROVAL');
   const leasePath=join(dir,SUPPLY_OWNER+'-0.intent'),legacy=(await readFile(leasePath,'utf8')).trim();await writeFile(leasePath,legacy);
   model.state.block=200;await service.observe(run.id);const a=await service.recoverReview(run.id),b=await service.recoverReview(run.id);
   await service.review(a.id,a.review.commitment,workflow);await service.review(b.id,b.review.commitment,workflow);
   const results=await Promise.allSettled([service.begin(a.id,SUPPLY_OWNER,workflow),service.begin(b.id,SUPPLY_OWNER,workflow)]);
   expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);
   expect((await readFile(leasePath,'utf8')).startsWith(legacy+'\n')).toBe(true);expect(model.transactions).toHaveLength(0);
 }));
 it('still reconciles the ORIGINAL attempt if its exact transaction appears after a NOT_FOUND observation',async()=>fixture(async({model,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);
   await service.handoff(run.id,begin.step);model.state.block=200;await service.observe(run.id);const hash=await model.rpc('MOCK_submit',[begin.transaction]) as string;
   await service.report(run.id,'APPROVAL',{kind:'HASH',hash});const observed=await service.observe(run.id);
   expect(observed.attempts[0]?.reconciled).toBe(true);expect(observed.absence?.outcome).toBe('NOT_FOUND');expect(observed.error).toBeNull();
   await expect(service.recoverReview(run.id)).rejects.toThrow('NOT_AVAILABLE');expect(model.transactions).toHaveLength(1);
 }));
 it.each(['latest','pending'])('does not classify absence when only the %s nonce has advanced',async advanced=>fixture(async({model,dir,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,'APPROVAL');model.state.block=200;
   const observer=createSupplyService({journalDir:dir,provenance:'MOCKED',rpc:(method,params)=>method==='eth_getTransactionCount'&&params[1]===advanced?Promise.resolve('0x1'):model.rpc(method,params)});
   expect((await observer.observe(run.id)).absence).toBeUndefined();await expect(observer.recoverReview(run.id)).rejects.toThrow('NOT_AVAILABLE');expect(model.transactions).toHaveLength(0);
 }));
 it('never transfers the original nonce lease to different financial semantics',async()=>fixture(async({model,dir,service})=>{
   const original=await service.simulate(workflow,SUPPLY_OWNER);await service.review(original.id,original.review.commitment,workflow);await service.begin(original.id,SUPPLY_OWNER,workflow);await service.handoff(original.id,'APPROVAL');model.state.block=200;await service.observe(original.id);
   const changed={...workflow,revision:1,nodes:[createSupplyNode('supply',{chain:p.chain,asset:{chainId:p.chain,address:p.asset,decimals:6},amount:'20000000',beneficiary:SUPPLY_OWNER})]};
   const unrelated=await service.simulate(changed,SUPPLY_OWNER),path=join(dir,unrelated.id+'.jsonl');
   // Even a forged linkage in an initial record cannot grant a different economic intent.
   await writeFile(path,JSON.stringify({...unrelated,recoveryOf:original.id})+'\n');await service.review(unrelated.id,unrelated.review.commitment,changed);
   await expect(service.begin(unrelated.id,SUPPLY_OWNER,changed)).rejects.toThrow('NONCE_ALREADY_RESERVED');expect(model.transactions).toHaveLength(0);
 }));

 it('positive pre-send failure retains the lease and diagnostics, while a fresh review keeps exactly the same intent',async()=>fixture(async({model,dir,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);
   const diagnostic={invoked:false,transaction:begin.transaction,calls:[{method:'eth_accounts',params:[],result:[SUPPLY_OWNER]}],error:{code:4900,message:'Disconnected',data:{phase:'preflight'},cause:{message:'Transport'}},code:'SUPPLY_RPC_ERROR_BEFORE_WALLET_SUBMISSION'};
   const failed=await service.walletFailure(run.id,diagnostic);expect(failed.notSubmitted).toBe(true);expect(failed.attempts[0]?.state).toBe('CANCELLED');expect(failed.journal.entries.some(e=>e.toState==='SUBMISSION_RESULT_UNKNOWN')).toBe(false);expect(failed.authorization).toBeNull();expect(failed.evidence).toBeNull();
   const restarted=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'});expect((await restarted.load(run.id)).walletDiagnostic).toEqual(diagnostic);
   const fresh=await restarted.recoverReview(run.id);await restarted.review(fresh.id,fresh.review.commitment,workflow);const retry=await restarted.begin(fresh.id,SUPPLY_OWNER,workflow);expect(retry.transaction).toEqual(begin.transaction);expect(model.transactions).toHaveLength(0);
   expect((await readFile(join(dir,SUPPLY_OWNER+'-0.intent'),'utf8')).trim().split('\n')).toHaveLength(2);
 }));
 it('an invoked send can never be classified as a positive pre-submission failure',async()=>fixture(async({service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);
   for(const diagnostic of [{invoked:true,calls:[]},{invoked:false,calls:[{method:'WALLET_SUBMISSION',submission:true,params:[begin.transaction]}]}])await expect(service.walletFailure(run.id,{...diagnostic,transaction:begin.transaction,error:null,code:'SUPPLY_WALLET_NOT_SUBMITTED'})).rejects.toThrow('NOT_PRE_SUBMISSION');
   expect((await service.load(run.id)).attempts[0]?.state).toBe('PREPARED');
 }));
 it('legacy guard diagnostics prove no wallet submission invocation and are reclassified only after current nonce/allowance verification',async()=>fixture(async({model,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);await service.begin(run.id,SUPPLY_OWNER,workflow);
   await service.handoff(run.id,'APPROVAL');await service.report(run.id,'APPROVAL',{kind:'UNKNOWN',code:'SUPPLY_WALLET_OR_AUTHORIZATION_CHANGED'});
   model.state.nonce=1;expect((await service.observe(run.id)).notSubmitted).toBeUndefined();model.state.nonce=0;
   const observed=await service.observe(run.id);expect(observed.notSubmitted).toBe(true);expect(observed.attempts[0]?.state).toBe('NOT_FOUND');expect(observed.walletDiagnostic?.invoked).toBe(false);expect(observed.evidence).toBeNull();
 }));

 it('restart before wallet handoff cancels preparation without ever recording submission uncertainty',async()=>fixture(async({model,dir,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);await service.begin(run.id,SUPPLY_OWNER,workflow);
   const restarted=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'}),observed=await restarted.observe(run.id);
   expect(observed.notSubmitted).toBe(true);expect(observed.attempts[0]?.state).toBe('CANCELLED');expect(observed.journal.entries.some(e=>e.toState==='SUBMISSION_RESULT_UNKNOWN')).toBe(false);
   expect((await restarted.recoverReview(run.id)).attempts).toEqual([]);expect(model.transactions).toHaveLength(0);
 }));
 it('wallet refusal is proven by the direct provider response; disconnection after invocation stays uncertain',async()=>fixture(async({service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,'APPROVAL');
   const diagnostic={invoked:true,transaction:begin.transaction,calls:[{method:'WALLET_SUBMISSION',submission:true,params:[begin.transaction],error:{code:4900,message:'Disconnected'}}],error:{code:4900},code:'SUPPLY_WALLET_REQUEST_REFUSED',rejectionCode:4900};
   await expect(service.walletFailure(run.id,diagnostic)).rejects.toThrow('NOT_PRE_SUBMISSION');
   const refused={...diagnostic,rejectionCode:-32602,calls:[{...diagnostic.calls[0]!,error:{code:-32602,message:'Invalid transaction params'}}]};
   const failed=await service.walletFailure(run.id,refused);expect(failed.notSubmitted).toBe(true);expect(failed.attempts[0]?.state).toBe('NOT_FOUND');expect(failed.evidence).toBeNull();
 }));

 /** The owner declined exactly the request the wallet was handed (EIP-1193 4001): the wallet itself says nothing was sent. */
 const declined=(service:ReturnType<typeof createSupplyService>,id:string,transaction:unknown)=>service.walletFailure(id,{invoked:true,transaction,code:'SUPPLY_WALLET_REQUEST_REFUSED',rejectionCode:4001,error:{code:4001},
   calls:[{method:'WALLET_SUBMISSION',submission:true,params:[transaction],error:{code:4001,message:'User rejected'}}]} as never);
 it('P05: a declined Supply (allowance in place) is prepared again at its own nonce and sent once; it never ends the wallet\'s later requests',async()=>fixture(async({model,dir,service})=>{
   model.state.allowance=10000000n;const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);
   const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);expect(begin.step).toBe('SUPPLY');await service.handoff(run.id,'SUPPLY');
   expect((await declined(service,run.id,begin.transaction)).notSubmitted).toBe(true);
   // A Review that names no recovery still cannot take the reserved nonce.
   const other=await service.simulate(workflow,SUPPLY_OWNER);await service.review(other.id,other.review.commitment,workflow);
   await expect(service.begin(other.id,SUPPLY_OWNER,workflow)).rejects.toThrow('NONCE_ALREADY_RESERVED');
   const restarted=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'}),fresh=await restarted.recoverReview(run.id);
   expect(fresh).toMatchObject({recoveryOf:run.id,attempts:[]});await expect(restarted.begin(fresh.id,SUPPLY_OWNER,workflow)).rejects.toThrow('REVIEW_REQUIRED');
   await restarted.review(fresh.id,fresh.review.commitment,workflow);const retry=await restarted.begin(fresh.id,SUPPLY_OWNER,workflow);
   expect(retry.step).toBe('SUPPLY');expect(retry.transaction).toEqual(begin.transaction);expect(model.transactions).toHaveLength(0);
   await restarted.handoff(fresh.id,'SUPPLY');const hash=await model.rpc('MOCK_submit',[retry.transaction]) as string;await restarted.report(fresh.id,'SUPPLY',{kind:'HASH',hash});
   expect((await restarted.observe(fresh.id)).verdict).toBe('RECONCILED');expect(model.transactions).toHaveLength(1);
   await expect(restarted.recoverReview(run.id)).rejects.toThrow();
 }));
 it('P05: a Supply declined after its approval confirmed is prepared again alone; the confirmed approval is never repeated',async()=>fixture(async({model,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);
   const approval=await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,'APPROVAL');
   await service.report(run.id,'APPROVAL',{kind:'HASH',hash:await model.rpc('MOCK_submit',[approval.transaction]) as string});await service.observe(run.id);
   const supply=await service.begin(run.id,SUPPLY_OWNER,workflow);expect(supply.step).toBe('SUPPLY');await service.handoff(run.id,'SUPPLY');await declined(service,run.id,supply.transaction);
   const fresh=await service.recoverReview(run.id);expect(fresh.review.approvalRequired).toBe(false);expect(fresh.review.transactions).toHaveLength(1);
   await service.review(fresh.id,fresh.review.commitment,workflow);const retry=await service.begin(fresh.id,SUPPLY_OWNER,workflow);
   expect(retry.step).toBe('SUPPLY');expect(retry.transaction).toEqual(supply.transaction);expect(model.transactions).toHaveLength(1);
 }));
 it('P05: an approval declined once, then confirmed in the continued run, is followed by its Supply at the next nonce',async()=>fixture(async({model,service})=>{
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);
   const first=await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,'APPROVAL');await declined(service,run.id,first.transaction);
   const fresh=await service.recoverReview(run.id);await service.review(fresh.id,fresh.review.commitment,workflow);
   for(const step of ['APPROVAL','SUPPLY'] as const){
     const begin=await service.begin(fresh.id,SUPPLY_OWNER,workflow);expect(begin.step).toBe(step);await service.handoff(fresh.id,step);
     await service.report(fresh.id,step,{kind:'HASH',hash:await model.rpc('MOCK_submit',[begin.transaction]) as string});await service.observe(fresh.id);
   }
   expect((await service.load(fresh.id)).verdict).toBe('RECONCILED');expect(model.transactions).toHaveLength(2);
 }));
 it('P05: the declined Supply is not taken over once the wallet used its nonce or the allowance is gone',async()=>fixture(async({model,service})=>{
   model.state.allowance=10000000n;const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);
   const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,'SUPPLY');await declined(service,run.id,begin.transaction);
   model.state.nonce=1;await expect(service.recoverReview(run.id)).rejects.toThrow('STATE_CHANGED');
   model.state.nonce=0;model.state.allowance=0n;await expect(service.recoverReview(run.id)).rejects.toThrow('STATE_CHANGED');expect(model.transactions).toHaveLength(0);
 }));
 it('P05: an approval declined over a smaller earlier allowance is prepared again too',async()=>fixture(async({model,service})=>{
   model.state.allowance=4000000n;const run=await service.simulate(workflow,SUPPLY_OWNER);expect(run.review.approvalRequired).toBe(true);await service.review(run.id,run.review.commitment,workflow);
   const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);expect(begin.step).toBe('APPROVAL');await service.handoff(run.id,'APPROVAL');await declined(service,run.id,begin.transaction);
   const fresh=await service.recoverReview(run.id);await service.review(fresh.id,fresh.review.commitment,workflow);
   expect((await service.begin(fresh.id,SUPPLY_OWNER,workflow)).transaction).toEqual(begin.transaction);
   model.state.allowance=5000000n;await expect(service.recoverReview(run.id)).rejects.toThrow('STATE_CHANGED');expect(model.transactions).toHaveLength(0);
 }));

 describe('KAN-114: the same deposit made again, as a weekly one is',()=>{
   type Service=ReturnType<typeof createSupplyService>;
   const reviewed=async(service:Service,proven=true)=>{const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);if(proven)await service.proveOwner(run.id,SUPPLY_OWNER);return run.id;};
   it('is only the proven owner\'s to repeat: whoever merely names the address cannot take its place and hold it',async()=>fixture(async({model,dir,service})=>{
     const first=await reviewed(service,false);await sent(model,service,first,'APPROVAL');expect((await sent(model,service,first,'SUPPLY')).verdict).toBe('RECONCILED');
     const before=await leases(dir),stranger=await reviewed(service,false);await expect(service.proveOwner(stranger,'0x'+'9'.repeat(40))).rejects.toThrow('SUPPLY_WRONG_ACCOUNT');await expect(service.begin(stranger,SUPPLY_OWNER,workflow)).rejects.toThrow('SUPPLY_REPEAT_NEEDS_WALLET_PROOF');expect(await leases(dir)).toEqual(before);
     const owner=await reviewed(service);await sent(model,service,owner,'APPROVAL');expect((await sent(model,service,owner,'SUPPLY')).verdict).toBe('RECONCILED');
   }));
   const sent=async(model:ReturnType<typeof supplyModel>,service:Service,id:string,step:'APPROVAL'|'SUPPLY')=>{
     const begin=await service.begin(id,SUPPLY_OWNER,workflow);expect(begin.step).toBe(step);await service.handoff(id,step);
     await service.report(id,step,{kind:'HASH',hash:await model.rpc('MOCK_submit',[begin.transaction]) as string});return service.observe(id);
   };
   const leases=async(dir:string)=>(await readdir(dir)).filter(name=>name.endsWith('.intent')&&!name.startsWith('economic-')).sort();
   it('is a new deposit once the one before it is proven complete, with its own Review, approval and signature, week after week',async()=>fixture(async({model,service})=>{
     for(const week of [1,2,3]){const id=await reviewed(service);await sent(model,service,id,'APPROVAL');expect((await sent(model,service,id,'SUPPLY')).verdict).toBe('RECONCILED');expect(model.transactions).toHaveLength(week*2);}
   }));
   it('is refused while the one before it may still land, whatever nonce the wallet has reached, and leaves no nonce behind',async()=>fixture(async({model,dir,service})=>{
     model.state.allowance=10000000n;const first=await reviewed(service),begin=await service.begin(first,SUPPLY_OWNER,workflow);await service.handoff(first,'SUPPLY');await service.report(first,'SUPPLY',{kind:'UNKNOWN'});
     model.state.nonce=1;const second=await reviewed(service),before=await leases(dir);
     await expect(service.begin(second,SUPPLY_OWNER,workflow)).rejects.toThrow('ECONOMIC_EXISTING_INTENT_OBSERVE_ONLY');expect(await leases(dir)).toEqual(before);expect((await service.load(second)).attempts).toHaveLength(0);
     expect(model.transactions).toHaveLength(0);expect(begin.step).toBe('SUPPLY');
   }));
   it('follows one the wallet declined, or one the network reverted, since neither can land any more',async()=>{
     await fixture(async({model,service})=>{
       model.state.allowance=10000000n;const first=await reviewed(service),begin=await service.begin(first,SUPPLY_OWNER,workflow);await service.handoff(first,'SUPPLY');await declined(service,first,begin.transaction);
       model.state.nonce=1;expect((await sent(model,service,await reviewed(service),'SUPPLY')).verdict).toBe('RECONCILED');expect(model.transactions).toHaveLength(1);
     });
     // The wallet sent nothing since, so the declined one's number is still the next: it is taken over, and two of one number never both land.
     await fixture(async({model,service})=>{
       model.state.allowance=10000000n;const first=await reviewed(service),begin=await service.begin(first,SUPPLY_OWNER,workflow);await service.handoff(first,'SUPPLY');await declined(service,first,begin.transaction);
       const second=await reviewed(service);expect((await sent(model,service,second,'SUPPLY')).verdict).toBe('RECONCILED');
       expect((await service.load(second)).attempts[0]?.nonce).toBe((await service.load(first)).attempts[0]?.nonce);expect(model.transactions).toHaveLength(1);
     });
     // The page that held the request says that it never asked the wallet: its session changed first.
     await fixture(async({model,service})=>{
       model.state.allowance=10000000n;const first=await reviewed(service),begin=await service.begin(first,SUPPLY_OWNER,workflow);await service.handoff(first,'SUPPLY');
       await service.walletFailure(first,{invoked:false,transaction:begin.transaction as never,calls:[],error:null,code:'SUPPLY_WRONG_CHAIN'});
       model.state.nonce=1;expect((await sent(model,service,await reviewed(service),'SUPPLY')).verdict).toBe('RECONCILED');expect(model.transactions).toHaveLength(1);
     });
     await fixture(async({model,service})=>{
       model.state.allowance=10000000n;const first=await reviewed(service);model.state.revert=true;expect((await sent(model,service,first,'SUPPLY')).attempts[0]?.state).toBe('REVERTED');
       model.state.revert=false;expect((await sent(model,service,await reviewed(service),'SUPPLY')).verdict).toBe('RECONCILED');
     });
   });
   it('is refused when only another page said that the wallet never got the request, or when a refused one landed after all',async()=>{
     // A second page of the same run reports its own refused begin while the wallet still shows the first page's request.
     await fixture(async({model,service})=>{
       model.state.allowance=10000000n;const first=await reviewed(service),begin=await service.begin(first,SUPPLY_OWNER,workflow);await service.handoff(first,'SUPPLY');
       expect((await service.walletFailure(first,{invoked:false,transaction:null,calls:[],error:null,code:'SUPPLY_EXISTING_ATTEMPT_OBSERVE_ONLY'})).notSubmitted).toBe(true);
       model.state.nonce=1;await expect(service.begin(await reviewed(service),SUPPLY_OWNER,workflow)).rejects.toThrow('ECONOMIC_EXISTING_INTENT_OBSERVE_ONLY');
       model.state.nonce=0;await model.rpc('MOCK_submit',[begin.transaction]);model.state.allowance=10000000n;
       await expect(service.begin(await reviewed(service),SUPPLY_OWNER,workflow)).rejects.toThrow('ECONOMIC_EXISTING_INTENT_OBSERVE_ONLY');expect(model.transactions).toHaveLength(1);
     });
     await fixture(async({model,service})=>{
       model.state.allowance=10000000n;const first=await reviewed(service),begin=await service.begin(first,SUPPLY_OWNER,workflow);await service.handoff(first,'SUPPLY');await declined(service,first,begin.transaction);
       await model.rpc('MOCK_submit',[begin.transaction]);model.state.allowance=10000000n;
       await expect(service.begin(await reviewed(service),SUPPLY_OWNER,workflow)).rejects.toThrow('ECONOMIC_EXISTING_INTENT_OBSERVE_ONLY');expect(model.transactions).toHaveLength(1);
       // A position that grew says nothing for good of what the wallet refused: a later week is a deposit of its own.
       const later=Date.parse((await service.load(first)).review.expiresAt)+86_400_001;vi.useFakeTimers({now:later,toFake:['Date']});
       try{expect((await service.begin(await reviewed(service),SUPPLY_OWNER,workflow)).step).toBe('SUPPLY');}finally{vi.useRealTimers();}
     });
   });
   it('follows one that was prepared and never handed to the wallet, only once its Review ended',async()=>fixture(async({model,service})=>{
     model.state.allowance=10000000n;const first=await reviewed(service);await service.begin(first,SUPPLY_OWNER,workflow);model.state.nonce=1;
     await expect(service.begin(await reviewed(service),SUPPLY_OWNER,workflow)).rejects.toThrow('ECONOMIC_EXISTING_INTENT_OBSERVE_ONLY');
     const later=Date.parse((await service.load(first)).review.expiresAt)+1_000;vi.useFakeTimers({now:later,toFake:['Date']});
     try{expect((await sent(model,service,await reviewed(service),'SUPPLY')).verdict).toBe('RECONCILED');}finally{vi.useRealTimers();}
     expect((await service.load(first)).attempts[0]?.state).toBe('CANCELLED');await expect(service.handoff(first,'SUPPLY')).rejects.toThrow();expect(model.transactions).toHaveLength(1);
   }));
   it('continues a declined request of a later week, although an earlier week holds the same transaction',async()=>fixture(async({model,service})=>{
     const first=await reviewed(service);await sent(model,service,first,'APPROVAL');await sent(model,service,first,'SUPPLY');
     const second=await reviewed(service),begin=await service.begin(second,SUPPLY_OWNER,workflow);await service.handoff(second,'APPROVAL');await declined(service,second,begin.transaction);
     const again=await service.recoverReview(second);await service.review(again.id,again.review.commitment,workflow);await service.proveOwner(again.id,SUPPLY_OWNER);
     await sent(model,service,again.id,'APPROVAL');expect((await sent(model,service,again.id,'SUPPLY')).verdict).toBe('RECONCILED');expect(model.transactions).toHaveLength(4);
   }));
   it('is one deposit when two pages begin it at the same time',async()=>fixture(async({model,service})=>{
     const first=await reviewed(service);await sent(model,service,first,'APPROVAL');await sent(model,service,first,'SUPPLY');model.state.allowance=10000000n;
     const pair=[await reviewed(service),await reviewed(service)],begun=await Promise.allSettled(pair.map(id=>service.begin(id,SUPPLY_OWNER,workflow)));expect(begun.filter(one=>one.status==='fulfilled')).toHaveLength(1);
     // Asked again, the other one is refused for the deposit that is being signed.
     await expect(service.begin(pair[begun.findIndex(one=>one.status==='rejected')]!,SUPPLY_OWNER,workflow)).rejects.toThrow(/ECONOMIC_EXISTING_INTENT_OBSERVE_ONLY|NONCE_ALREADY_RESERVED/);
   }));
 });
 it('bounds public read throttling retries without releasing a wallet request',async()=>{
   const dir=await mkdtemp(join(tmpdir(),'build012a-rpc-')),priorJournal=process.env.GRYLOO_SUPPLY_JOURNAL,priorHarness=process.env.GRYLOO_SUPPLY_HARNESS;
   const methods:string[]=[];process.env.GRYLOO_SUPPLY_JOURNAL=dir;delete process.env.GRYLOO_SUPPLY_HARNESS;
   vi.stubGlobal('fetch',async(url:string,request:{body:string})=>{
     expect(url).toBe(p.rpc);methods.push((JSON.parse(request.body) as {method:string}).method);
     return new Response(JSON.stringify({jsonrpc:'2.0',id:1,error:{code:-32005,message:'rate limited'}}),{status:429});
   });
   try{const {supplySimulate}=await import('../app/supply-action');expect(await supplySimulate(workflow,SUPPLY_OWNER)).toEqual({ok:false,code:'SUPPLY_RPC_RATE_LIMITED'});expect(methods).toEqual(['eth_chainId','eth_chainId','eth_chainId']);}
   finally{vi.unstubAllGlobals();if(priorJournal===undefined)delete process.env.GRYLOO_SUPPLY_JOURNAL;else process.env.GRYLOO_SUPPLY_JOURNAL=priorJournal;if(priorHarness===undefined)delete process.env.GRYLOO_SUPPLY_HARNESS;else process.env.GRYLOO_SUPPLY_HARNESS=priorHarness;await rm(dir,{recursive:true,force:true});}
 });

 it.each(['APPROVAL','SUPPLY'] as const)('wallet-managed nonce keeps uncertain %s observation-only after restart and bounded absence',async step=>fixture(async({model,dir,service})=>{
   if(step==='SUPPLY')model.state.allowance=10000000n;
   const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);await service.begin(run.id,SUPPLY_OWNER,workflow);
   await service.handoff(run.id,step,true);await service.report(run.id,step,{kind:'UNKNOWN'});model.state.block=200;
   const restarted=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'});const observed=await restarted.observe(run.id);
   expect(observed.walletManagedNonce).toBe(true);expect(observed.absence).toBeUndefined();expect(observed.attempts[0]?.state).toBe('SUBMISSION_RESULT_UNKNOWN');
   await expect(restarted.recoverReview(run.id)).rejects.toThrow('NOT_AVAILABLE');await expect(restarted.begin(run.id,SUPPLY_OWNER,workflow)).rejects.toThrow('OBSERVE_ONLY');expect(model.transactions).toHaveLength(0);
 }));
 it('wallet-managed handoff preserves a confirmed hash and observes the actual nonce without duplicate approval',async()=>fixture(async({model,dir,service})=>{
   model.state.nonce=3;const run=await service.simulate(workflow,SUPPLY_OWNER);await service.review(run.id,run.review.commitment,workflow);const begin=await service.begin(run.id,SUPPLY_OWNER,workflow);await service.handoff(run.id,'APPROVAL',true);
   const hash=await model.rpc('MOCK_submit',[begin.transaction]) as string;await service.report(run.id,'APPROVAL',{kind:'HASH',hash});
   const restarted=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'});const observed=await restarted.observe(run.id);
   expect(observed.attempts[0]?.reconciled).toBe(true);expect(observed.attempts[0]?.nonce).toBe('3');expect(model.transactions[0]?.nonce).toBe('0x3');expect(model.state.allowance).toBe(10000000n);expect(model.transactions).toHaveLength(1);
 }));

 it('records a supplemental real wrapped-approval proof, retains the old divergence, then prepares Supply only after restart',async()=>{
   const dir=await mkdtemp(join(tmpdir(),'build012a-wrapped-'));
   try{
     const captured=realWrappedApprovalFixture,model=supplyModel(),owner=captured.review.account;
     model.state.owner=owner;model.state.nonce=4;model.state.allowance=1_000_000n;model.history.set(10,{...model.state});
     const rpc:typeof model.rpc=async(method,params)=>{
       const response=captured.responses[JSON.stringify([method,params])];
       return response===undefined?model.rpc(method,params):structuredClone(response);
     };
     const service=createSupplyService({rpc,journalDir:dir,provenance:'MOCKED'}),id='supply-'+'a'.repeat(32);
     let source=createSupplyRun(id,captured.review,'MOCKED');
     source=prepareSupplyAttempt(source,captured.review.state.block,captured.attempt.nonce,false);
     source=supplyTransition(source,source.attempts[0]!,'SUBMITTING');
     source={...source,attempts:source.attempts.map(a=>({...a,transactionHash:captured.attempt.transactionHash}))};
     source=supplyTransition(source,source.attempts[0]!,'PENDING');
     source=supplyTransition(source,source.attempts[0]!,'RECONCILIATION_REQUIRED');
     const historical={...source,verdict:'DIVERGENT' as const,error:'SUPPLY_TRANSACTION_MISMATCH',observations:[{verdict:'DIVERGENT',reason:'SUPPLY_TRANSACTION_MISMATCH'}],evidence:null};
     await writeFile(join(dir,id+'.jsonl'),JSON.stringify(historical)+'\n');
     const verified=await service.observe(id);
     expect(verified.verdict).toBe('DIVERGENT');expect(verified.attempts[0]?.state).toBe('RECONCILIATION_REQUIRED');
     expect(verified.observations.map(o=>o.verdict)).toEqual(['DIVERGENT','RECONCILED']);
     expect(verified.approvalProof?.observation).toMatchObject({verdict:'RECONCILED',reason:'EXACT_APPROVAL_VERIFIED'});
     const restarted=createSupplyService({rpc,journalDir:dir,provenance:'MOCKED'});
     expect((await restarted.load(id)).approvalProof?.hash).toBe(captured.attempt.transactionHash);
     const fresh=await restarted.recoverReview(id);
     expect(fresh.priorApproval).toEqual({runId:id,hash:captured.attempt.transactionHash});
     expect(fresh.review.approvalRequired).toBe(false);expect(fresh.review.transactions).toHaveLength(1);
     expect(fresh.review.transactions[0]?.to).toBe(p.pool);expect(fresh.attempts).toHaveLength(0);
     await restarted.review(fresh.id,fresh.review.commitment,captured.review.workflow);
     const begin=await restarted.begin(fresh.id,owner,captured.review.workflow);
     expect(begin.step).toBe('SUPPLY');expect(begin.record.attempts).toHaveLength(1);
     expect(model.transactions).toHaveLength(0);
   }finally{await rm(dir,{recursive:true,force:true});}
 });

});

/**
 * BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01 audit, lending): the same defect as the Uniswap incident. `begin` checked the Review's expiry
 * in `assertSupplyReview`, then waited on the fee preflight (a public gas estimate) and reserved the owner's nonce before persisting the Supply
 * request, so a request could be prepared — and its nonce durably leased — under a Review that expired meanwhile. The hand-off then refused it,
 * and "Simulate again" (a new run) could no longer reserve that nonce: a dead end until the owner sent another transaction.
 */
describe('EXEC-01 audit: a Supply after a confirmed approval is never prepared under a Review that expires before its hand-off',()=>{
 it('refuses before reserving the nonce, so a new simulation continues with the Supply only (the approval is not repeated)',async()=>{
   const dir=await mkdtemp(join(tmpdir(),'build012a-service-')),model=supplyModel();
   let clock=Date.now();const now=vi.spyOn(Date,'now').mockImplementation(()=>clock);
   const slow={estimate:0};
   const rpc:typeof model.rpc=async(method,params)=>{if(method==='eth_estimateGas'&&slow.estimate){clock+=slow.estimate;slow.estimate=0;}return model.rpc(method,params);};
   const service=createSupplyService({rpc,journalDir:dir,provenance:'MOCKED'});
   try{
     let run=await service.simulate(workflow,SUPPLY_OWNER);run=await service.review(run.id,run.review.commitment,workflow);
     const approval=await service.begin(run.id,SUPPLY_OWNER,workflow);expect(approval.step).toBe('APPROVAL');
     await service.handoff(run.id,'APPROVAL');await service.report(run.id,'APPROVAL',{kind:'HASH',hash:await model.rpc('MOCK_submit',[approval.transaction]) as string});
     run=await service.observe(run.id);expect(run.attempts[0]).toMatchObject({step:'APPROVAL',reconciled:true});
     // 15 s before expiry the owner continues; the network takes 20 s to answer the Supply's gas estimate.
     clock=Date.parse(run.review.expiresAt)-15_000;slow.estimate=20_000;
     await expect(service.begin(run.id,SUPPLY_OWNER,workflow)).rejects.toThrow('SUPPLY_AUTHORIZATION_STALE');
     const after=await service.load(run.id);
     expect(after.attempts.map(a=>a.step)).toEqual(['APPROVAL']);expect(model.transactions).toHaveLength(1);
     // Fewer seconds left than the hand-off needs: refused before anything is reserved, as well.
     const fresh=await service.simulate(workflow,SUPPLY_OWNER);await service.review(fresh.id,fresh.review.commitment,workflow);
     expect(fresh.review.transactions).toHaveLength(1);
     clock=Date.parse(fresh.review.expiresAt)-5_000;
     await expect(service.begin(fresh.id,SUPPLY_OWNER,workflow)).rejects.toThrow('SUPPLY_AUTHORIZATION_STALE');
     // A fresh simulation of the same workflow then takes the nonce and asks only for the Supply (the allowance already covers it).
     const next=await service.simulate(workflow,SUPPLY_OWNER);await service.review(next.id,next.review.commitment,workflow);
     const supply=await service.begin(next.id,SUPPLY_OWNER,workflow);expect(supply.step).toBe('SUPPLY');
     await service.handoff(next.id,'SUPPLY');await service.report(next.id,'SUPPLY',{kind:'HASH',hash:await model.rpc('MOCK_submit',[supply.transaction]) as string});
     expect((await service.observe(next.id)).verdict).toBe('RECONCILED');expect(model.transactions).toHaveLength(2);
   }finally{now.mockRestore();await rm(dir,{recursive:true,force:true});}
 });
 it('a Review too close to expiry to reach the wallet is not authorized',async()=>{
   const dir=await mkdtemp(join(tmpdir(),'build012a-service-')),model=supplyModel();
   let clock=Date.now();const now=vi.spyOn(Date,'now').mockImplementation(()=>clock);
   const service=createSupplyService({rpc:model.rpc,journalDir:dir,provenance:'MOCKED'});
   try{
     const run=await service.simulate(workflow,SUPPLY_OWNER);clock=Date.parse(run.review.expiresAt)-5_000;
     await expect(service.review(run.id,run.review.commitment,workflow)).rejects.toThrow('SUPPLY_AUTHORIZATION_STALE');
     expect((await service.load(run.id)).authorization).toBeNull();
   }finally{now.mockRestore();await rm(dir,{recursive:true,force:true});}
 });
});

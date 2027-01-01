// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { validateAuthoringWorkflow, createBaseSepoliaReviewContext } from '@defi-workflow-engine/reference-linter';
import { discoverAaveReserves, type AaveMarketCatalog, simulateSupply, SUPPLY_FEE_POLICY, assertSupplyReview, readSupplyState, readBorrowState, readWithdrawState, readSupplyLatestNonce, lendingProfile, rpcHash, supplyHex, supplyHash, AAVE_V3_BASE_SEPOLIA, type SupplyRpc, type SupplyReview } from '@defi-workflow-engine/reference-compiler';
import { createSupplyRun, prepareSupplyAttempt, supplyTransition, discoverSupplyTransaction, validateSupplyRun, createFileExecutionStorage,
  reserveEconomicIntentIn, logMissing, utf8, SUPPLY_RUN_ID, type ExecutionStorage, type SupplyRun, type SupplyAttempt } from '@defi-workflow-engine/reference-executor';
import { aaveEnvironment, AAVE_V3_MARKETS } from '@defi-workflow-engine/action-registry';
import { catalogNetworkOfChain } from './catalog-networks.ts';
import { nitroGasLimit, nitroMaxFeePerGas } from './arbitrum-fees.ts';
import { reconcileSupplyAttempt, buildSupplyEvidence, type SupplyObservation } from '@defi-workflow-engine/reference-reconciler';
import { readBorrowNode, readRepayNode, readSupplyNode, readWithdrawNode, type SemanticWorkflow } from '@defi-workflow-engine/workflow-contracts';
export type SupplyWalletDiagnostic = { invoked:boolean; rejectionCode?:number; transaction:Record<string,string>|null; calls:{method:string;submission?:boolean;params:unknown[];result?:unknown;error?:unknown}[]; error:unknown; code:string };
export type SupplyAbsence = { outcome:'NOT_FOUND'; block:number; latestNonce:string; pendingNonce:string; allowance:string; observedAt:string };
export type SupplyRecord = SupplyRun & { observations: SupplyObservation[]; evidence: ReturnType<typeof buildSupplyEvidence> | null; error: string | null;
  absence?:SupplyAbsence; recoveryOf?:string; submissionError?:string; walletDiagnostic?:SupplyWalletDiagnostic; notSubmitted?:boolean; walletManagedNonce?:true; /** KAN-114: the request that began this run proved the owner's wallet. */ ownerProven?:true; approvalProof?:{hash:string;observation:SupplyObservation}; priorApproval?:{runId:string;hash:string} };
export type SupplyBegin = { record:SupplyRecord; step:SupplyAttempt['step']; transaction:SupplyAttempt['transaction'] & {nonce:string;gas:string;gasPrice:string} };
/**
 * KAN-114: what is proven of one request, for whoever asks whether the same one may be made again. COMPLETE: it was made, exactly once. OVER: it can never land (mined and reverted as the owner's own
 * transaction, which used its nonce, where a relayed one can be sent again; or never handed to the wallet). REFUSED: the wallet's own answer says that it sent nothing, or the page that held the
 * request says that it never asked. OPEN: anything else. `notSubmitted` alone proves nothing: another page of the same run can say it while the wallet's request is still open.
 */
export function supplyAttemptStanding(run:Pick<SupplyRecord,'review'|'approvalProof'|'notSubmitted'|'walletDiagnostic'>,attempt:SupplyAttempt,now:number):'COMPLETE'|'OVER'|'REFUSED'|'OPEN'{
  const from=attempt.receipt?.from;
  if(attempt.reconciled||run.approvalProof!==undefined&&run.approvalProof.hash===attempt.transactionHash)return'COMPLETE';
  if(attempt.state==='REVERTED')return typeof from==='string'&&from.toLowerCase()===run.review.account?'OVER':'OPEN';
  if(attempt.transactionHash)return'OPEN';
  if(attempt.state==='CANCELLED'||attempt.state==='PREPARED'&&now>=Date.parse(run.review.expiresAt))return'OVER';
  const said=run.walletDiagnostic;
  return attempt.state==='NOT_FOUND'&&run.notSubmitted===true&&said&&(said.rejectionCode!==undefined||!said.invoked&&said.transaction!==null)?'REFUSED':'OPEN';
}
/** How long a refused deposit is still looked for. The wallet said that it sent nothing; a landing after all matters to whoever tries again right away, and by then a day of Reviews has shown it. */
const REFUSED_LOOKED_FOR_MS=86_400_000;
/**
 * Whether the owner's position in the reserve leaves no room for a deposit that was refused to have landed after all: it would have added at least its amount at today's index, on any network and at
 * any nonce. Both positions are the ones each Review read, so nothing is searched for on the chain, where a search that ends would prove nothing.
 */
function positionWithout(refused:SupplyReview,next:SupplyReview):boolean{
  const grown=BigInt(next.state.scaledPosition)-BigInt(refused.state.scaledPosition);
  return grown===0n||grown<BigInt(refused.amount)*10n**27n/BigInt(next.state.index)-1n;
}
const idCheck=(id:string)=>{if(!SUPPLY_RUN_ID.test(id))throw new Error('SUPPLY_ID_INVALID');return id;};
// Only the historical null-blockHash parser failure may be re-observed from a terminal verdict.
function repayApprovalBlockHashFailure(record:SupplyRecord,observation=record.observations.at(-1)):boolean {
  const attempt=record.attempts[0];
  return Boolean(record.review.repay&&record.verdict==='DIVERGENT'&&record.attempts.length===1&&attempt?.step==='APPROVAL'&&attempt.state==='RECONCILIATION_REQUIRED'&&!attempt.reconciled&&attempt.transactionHash&&observation?.verdict==='DIVERGENT'&&observation.reason==='SUPPLY_RPC_INVALID'&&observation.transaction?.blockHash===null&&observation.transaction.hash===attempt.transactionHash&&observation.receipt?.transactionHash===attempt.transactionHash);
}
function recoveredRepayApproval(record:SupplyRecord):boolean {
  const proof=record.approvalProof;
  return Boolean(proof&&repayApprovalBlockHashFailure(record,record.observations.at(-2))&&proof.hash===record.attempts[0]?.transactionHash&&proof.observation.verdict==='RECONCILED'&&proof.observation.reason==='EXACT_REPAY_APPROVAL_VERIFIED'&&proof.observation.walletEnvelope?.owner===record.review.account);
}
/**
 * `rpc` is the Base Sepolia read client; `rpcs` adds one chain-bound read client per further Aave profile (CAIP-2 keyed).
 * Catalog mainnets use their registered lending namespace (`baave-` Base, `araave-` Arbitrum), profile and chain-bound RPC.
 * Mainnet execution defaults off and needs the network's owner-execution opt-in; Simulate and Review remain read-only.
 */
/** A request is prepared only while its Review stays valid for the wallet hand-off that follows (the same rule as Uniswap liquidity). */
export const SUPPLY_REVIEW_HANDOFF_MARGIN_MS = 10_000;
export function createSupplyService(input:{rpc:SupplyRpc;rpcs?:Readonly<Partial<Record<string,SupplyRpc>>>;journalDir?:string;storage?:ExecutionStorage;provenance:'PUBLIC_TESTNET'|'PUBLIC_MAINNET'|'MOCKED';
  idPrefix?:'supply'|'baave'|'araave'|'etaave'|'avaave';executionEnabled?:boolean}) {
  const idPrefix=input.idPrefix??'supply',executionEnabled=input.executionEnabled??(idPrefix==='supply');
  // A mainnet service is never labelled as a testnet one, and a testnet service never as mainnet.
  if(input.provenance===(idPrefix!=='supply'?'PUBLIC_TESTNET':'PUBLIC_MAINNET'))throw new Error('SUPPLY_PROVENANCE_INVALID');
  const ownId=(id:string)=>{idCheck(id);if(!id.startsWith(idPrefix+'-'))throw new Error('SUPPLY_ID_INVALID');return id;};
  const newId=()=>idPrefix+'-'+randomBytes(16).toString('hex');
  // Local mode keeps the original journal directory; cloud mode supplies shared durable storage instead.
  if(!input.storage&&(!input.journalDir||!isAbsolute(input.journalDir)||input.journalDir.includes('/.git/')))throw new Error('SUPPLY_STORAGE_INVALID');
  const {log,leases}=input.storage??createFileExecutionStorage(input.journalDir!,'SUPPLY_BUSY');
  const path=(id:string)=>ownId(id)+'.jsonl';
  // The authored or reviewed chain selects the Aave profile and its own read client. No chain falls back to another.
  const rpcFor=(chain:string):SupplyRpc=>{const rpc=input.rpcs?.[chain]??(chain===AAVE_V3_BASE_SEPOLIA.chain?input.rpc:undefined);if(!rpc)throw new Error('SUPPLY_NETWORK_UNAVAILABLE');return rpc;};
  const rpcOf=(review:SupplyReview)=>rpcFor(review.chain);
  // The reviewed chain AND reserve asset select the profile (BUILD AAVE-V3-EXPANSION-001: a market lists many reserves).
  const profileOf=(review:SupplyReview)=>lendingProfile(review.chain,'SUPPLY_DEPLOYMENT_UNSUPPORTED',review.asset);
  const readState=(review:SupplyReview,account:string)=>(review.withdraw?readWithdrawState:review.borrow||review.repay||'ownerBeneficiary' in profileOf(review)?readBorrowState:readSupplyState)(rpcOf(review),profileOf(review),account,review.beneficiary);
  const simulate=(workflow:SemanticWorkflow,account:string,rpc:SupplyRpc)=>{
    const chain=workflow.nodes.find(n=>['supply','borrow','repay','withdraw'].includes(n.actionType))?.chainId;
    return simulateSupply(workflow,account,rpc,Date.now(),chain==='eip155:42161'?{gasLimit:nitroGasLimit,maxFeePerGas:nitroMaxFeePerGas}
      // BUILD-FLOFI-WALLET-PARITY-MASTER-002 (P05): Base, Ethereum and Avalanche take a tip, and the wallet is asked for an EIP-1559 request there: its Review binds the network's own.
      :chain==='eip155:8453'||chain==='eip155:1'||chain==='eip155:43114'?{...SUPPLY_FEE_POLICY,reviewPriorityFee:true}:undefined);
  };
  const feePreflight=async(review:SupplyReview,index:number,state:SupplyReview['state'])=>{
    const tx=review.transactions[index]!,rpc=rpcOf(review);
    const estimate=await rpc('eth_estimateGas',[{from:tx.from,to:tx.to,data:tx.data,value:tx.value},supplyHex(state.block)]);
    if(typeof estimate!=='string'||!/^0x[0-9a-f]+$/i.test(estimate)||BigInt(estimate)<=0n||BigInt(estimate)>BigInt(review.gasLimits[index]!)||
        BigInt(state.gasPrice)>BigInt(review.gasPrice))throw new Error('SUPPLY_FEE_BOUND_EXCEEDED');
    const buffer=profileOf(review).l1DataFee?10_000_000_000_000n:0n;
    if(BigInt(state.nativeBalance)<BigInt(review.gasLimits[index]!)*BigInt(review.gasPrice)+buffer)throw new Error('SUPPLY_INSUFFICIENT_ETH');
  };
  const readLatestNonce=(review:SupplyReview,account:string)=>readSupplyLatestNonce(rpcOf(review),profileOf(review),account);
  // Owner nonces are per chain. Base Sepolia keeps its original lease names; any other chain is qualified by its CAIP-2 id.
  const nonceLease=(review:SupplyReview,nonce:string)=>review.chain===AAVE_V3_BASE_SEPOLIA.chain?`${review.account}-${nonce}`:`${review.chain.replace(':','-')}-${review.account}-${nonce}`;
  const economicKey=(transaction:SupplyAttempt['transaction'])=>'economic-'+supplyHash(transaction).slice(2);
  const text=async(name:string)=>{const bytes=await log.read(name);return bytes===null?null:utf8(bytes);};
  const validate=(bytes:Uint8Array)=>{
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if(!text.endsWith('\n')||bytes.length>16_777_216)throw new Error('SUPPLY_STORE_CORRUPT');
    let prior:SupplyRecord|null=null;
    for(const line of text.trimEnd().split('\n')) {
      const record=JSON.parse(line) as SupplyRecord;validateSupplyRun(record);
      if(record.recoveryOf&&(idCheck(record.recoveryOf)===record.id)||record.absence&&(record.absence.outcome!=='NOT_FOUND'||!Number.isSafeInteger(record.absence.block)||
          record.attempts[0]?.step!=='APPROVAL'||record.absence.block<=record.attempts[0].preparedAtBlock+128||record.absence.latestNonce!==record.attempts[0].nonce||record.absence.latestNonce!==record.absence.pendingNonce||!/^[0-9]+$/.test(record.absence.latestNonce)||record.absence.allowance!=='0'||!Number.isFinite(Date.parse(record.absence.observedAt))))throw new Error('SUPPLY_STORE_CORRUPT');
      if(record.approvalProof&&(!record.attempts[0]||record.attempts[0].step!=='APPROVAL'||record.attempts[0].transactionHash!==record.approvalProof.hash||record.attempts[0].state!=='RECONCILIATION_REQUIRED'||record.verdict!=='DIVERGENT'||record.approvalProof.observation.verdict!=='RECONCILED'||!record.approvalProof.observation.walletEnvelope||JSON.stringify(record.observations.at(-1))!==JSON.stringify(record.approvalProof.observation)))throw new Error('SUPPLY_STORE_CORRUPT');
      if(record.priorApproval&&(!SUPPLY_RUN_ID.test(record.priorApproval.runId)||!/^0x[0-9a-f]{64}$/.test(record.priorApproval.hash)||record.review.approvalRequired))throw new Error('SUPPLY_STORE_CORRUPT');
      if(record.notSubmitted&&(!record.walletDiagnostic||record.attempts.some(a=>!a.reconciled&&(a.transactionHash||!['CANCELLED','NOT_FOUND'].includes(a.state)))))throw new Error('SUPPLY_STORE_CORRUPT');
      if(record.provenance!==input.provenance||prior&&(record.id!==prior.id||record.review.commitment!==prior.review.commitment||record.attempts.length<prior.attempts.length||record.recoveryOf!==prior.recoveryOf||prior.absence&&JSON.stringify(record.absence)!==JSON.stringify(prior.absence)))throw new Error('SUPPLY_STORE_CORRUPT');
      if(prior){
        const prefix=(before:unknown[],after:unknown[])=>after.length>=before.length&&JSON.stringify(after.slice(0,before.length))===JSON.stringify(before);
        if(!prefix(prior.journal.entries,record.journal.entries)||!prefix(prior.observations,record.observations)||
            prior.ownerInitiated&&!record.ownerInitiated || prior.verdict!=='PENDING'&&record.verdict!==prior.verdict ||
            prior.walletManagedNonce&&!record.walletManagedNonce || prior.approvalProof&&JSON.stringify(record.approvalProof)!==JSON.stringify(prior.approvalProof) || prior.priorApproval&&JSON.stringify(record.priorApproval)!==JSON.stringify(prior.priorApproval) || prior.evidence&&JSON.stringify(record.evidence)!==JSON.stringify(prior.evidence))throw new Error('SUPPLY_STORE_CORRUPT');
        for(const [index,before] of prior.attempts.entries()){
          const after=record.attempts[index]!;
          if(before.step!==after.step||before.nonce!==after.nonce||before.preparedAtBlock!==after.preparedAtBlock||
              JSON.stringify(before.transaction)!==JSON.stringify(after.transaction)||before.transactionHash&&before.transactionHash!==after.transactionHash||
              before.ownerNonceAfter&&before.ownerNonceAfter!==after.ownerNonceAfter||before.reconciled&&!after.reconciled||before.receipt&&JSON.stringify(before.receipt)!==JSON.stringify(after.receipt))throw new Error('SUPPLY_STORE_CORRUPT');
          if(before.discoveryNextBlock!==undefined&&(after.discoveryNextBlock===undefined||after.discoveryNextBlock<before.discoveryNextBlock))throw new Error('SUPPLY_STORE_CORRUPT');
        }
      }
      prior=record;
    }
  };
  const load=async(id:string):Promise<SupplyRecord>=>{const bytes=await log.read(path(id));if(!bytes)throw logMissing(path(id));validate(bytes);return JSON.parse(utf8(bytes).trimEnd().split('\n').at(-1)!) as SupplyRecord;};
  const save=async(record:SupplyRecord)=>{
    const prior=utf8(await log.read(path(record.id)));
    await log.extend(path(record.id),new TextEncoder().encode(prior+JSON.stringify(record)+'\n'),validate);
  };
  // Cross-process exclusive section: the original PID lock directory locally, a fenced lease in shared storage.
  const locked=<T,>(key:string,action:()=>Promise<T>):Promise<T>=>leases.hold(key,action);
  const economicEntry=async(transaction:SupplyAttempt['transaction']):Promise<string|null>=>{const held=await text(economicKey(transaction)+'.intent');
    return held===null?null:(JSON.parse(held.trimEnd().split('\n').at(-1)!) as {id:string}).id;};
  /** A request that was prepared and never handed to the wallet: the hand-off refuses it from now on. */
  const neverHandedOff=async(record:SupplyRecord,attempt:SupplyAttempt):Promise<SupplyRecord>=>{
    const diagnostic:SupplyWalletDiagnostic={invoked:false,transaction:null,calls:[],error:{message:'Restart before durable wallet handoff'},code:'SUPPLY_WALLET_NOT_SUBMITTED'};
    const next={...record,...supplyTransition(record,attempt,'CANCELLED'),authorization:null,notSubmitted:true,walletDiagnostic:diagnostic,error:diagnostic.code};await save(next);return next;
  };
  /**
   * KAN-114: a deposit made again later is byte for byte the one before it (its transaction has no nonce here), so it finds that one's reservation. A new run follows it only when the transaction
   * that holds it is proven complete or over (`supplyAttemptStanding`), and one the wallet refused is not in the owner's position either; one that may still land keeps it. A refused token approval
   * needs no such look: made twice, it sets the same allowance. It may cancel an abandoned run under that run's lease, so it is asked before any other is taken, and answers only for the run it names.
   *
   * BUILD-FLOFI-AUTOMATION-COMPLETE-001: a loan, a withdrawal and a repayment made again later are held the same way, by their own name too (`intent`: the `borrow-`, `withdraw-` or `repay-` record). They follow
   * the same proof and nothing less; one the wallet refused is followed only once a day of Reviews has shown that it never landed, because no position says it. `last`: the run a record names.
   */
  async function followedHolder(review:SupplyReview,transaction:SupplyAttempt['transaction'],id:string,recoveryOf?:string,intent?:string):Promise<{readonly id:string;readonly over:boolean;/** Its request never left the wallet, so its nonce is still free. */readonly unsent?:true}|null>{
    const held=intent===undefined?null:await text(intent),last=intent===undefined?await economicEntry(transaction):held===null?null:(JSON.parse(held.trimEnd().split('\n').at(-1)!) as {id:string}).id;if(last===null||last===id||last===recoveryOf)return null;
    const hash=supplyHash(transaction),find=(run:SupplyRecord)=>run.attempts.find(a=>supplyHash(a.transaction)===hash);
    let run=last.startsWith(idPrefix+'-')?await load(last):null,attempt=run?find(run):undefined;
    if(run&&attempt?.state==='PREPARED'&&Date.now()>=Date.parse(run.review.expiresAt)){
      run=await locked(last,async()=>{const now=await load(last),open=find(now);return open?.state==='PREPARED'?neverHandedOff(now,open):now;});attempt=find(run);
    }
    // The run of a named record that never prepared this request holds it only while its Review could still begin it.
    if(run&&!attempt&&intent!==undefined)return{id:last,over:Date.now()>=Date.parse(run.review.expiresAt)&&!run.attempts.some(a=>a.transactionHash===null&&!['CANCELLED','NOT_FOUND'].includes(a.state)&&a.step!=='APPROVAL')};
    if(!run||!attempt)return{id:last,over:false};
    const standing=supplyAttemptStanding(run,attempt,Date.now());
    return{id:last,...!attempt.transactionHash&&(standing==='OVER'||standing==='REFUSED')?{unsent:true as const}:{},over:standing==='COMPLETE'||standing==='OVER'||standing==='REFUSED'&&(attempt.step==='APPROVAL'||Date.now()>Date.parse(run.review.expiresAt)+REFUSED_LOOKED_FOR_MS||!review.borrow&&!review.repay&&!review.withdraw&&positionWithout(run.review,review))};
  }
  async function verifyPriorApproval(record:SupplyRecord):Promise<SupplyObservation>{
    const link=record.priorApproval;if(!link)throw new Error('SUPPLY_APPROVAL_PROOF_MISSING');
    const source=await load(link.runId),attempt=source.attempts[0];
    if(!(record.review.repay&&source.review.repay&&attempt?.reconciled&&attempt.transactionHash===link.hash)&&(!source.approvalProof||source.approvalProof.hash!==link.hash)||source.review.chain!==record.review.chain||source.review.account!==record.review.account||source.review.asset!==record.review.asset||source.review.pool!==record.review.pool||source.review.amount!==record.review.amount||source.review.beneficiary!==record.review.beneficiary||!attempt)throw new Error('SUPPLY_APPROVAL_PROOF_STALE');
    const proof=await reconcileSupplyAttempt(source.review,attempt,rpcOf(source.review));
    if(proof.verdict!=='RECONCILED'||!record.review.repay&&!proof.walletEnvelope||proof.receipt?.transactionHash!==link.hash)throw new Error('SUPPLY_APPROVAL_PROOF_STALE');
    return proof;
  }
  // BUILD AAVE-V3-EXPANSION-001: the live reserve catalog of this service's mainnet market, read-only and briefly cached per owner.
  const reserveCache=new Map<string,{at:number;value:Promise<AaveMarketCatalog>}>();
  // At most two uncached catalog reads in flight per service: the market's read client also serves Simulate, Review and preflight.
  let reservesInFlight=0;
  return {
    load,
    /** Live reserve availability, balances and account aggregates for the pickers. Read-only display information; never an authorization. `fresh`: a read that began
     *  before this call is not used (an amount is worked out from it), within the same bound of reads in flight. */
    async reserves(chain:string,account?:string,fresh=false):Promise<AaveMarketCatalog>{
      if(!AAVE_V3_MARKETS.some(market=>market.chain===chain)||catalogNetworkOfChain(chain)?.prefixes.lending!==idPrefix)throw new Error('SUPPLY_NETWORK_UNAVAILABLE');
      const owner=account===undefined?'':account.toLowerCase(),key=`${chain}|${owner}`,now=Date.now(),hit=reserveCache.get(key);
      if(!fresh&&hit&&now-hit.at<15_000)return hit.value;
      if(reservesInFlight>=2)throw new Error('SUPPLY_RPC_RATE_LIMITED');
      reservesInFlight++;
      const provenance=input.provenance==='MOCKED'?'MOCKED' as const:'PUBLIC_MAINNET' as const;
      const value=discoverAaveReserves(rpcFor(chain),chain,account).then(catalog=>({...catalog,provenance}));
      reserveCache.set(key,{at:now,value});if(reserveCache.size>256)reserveCache.delete(reserveCache.keys().next().value!);
      value.catch(()=>{if(reserveCache.get(key)?.value===value)reserveCache.delete(key);}).finally(()=>{reservesInFlight--;});
      return value;
    },
    async simulate(workflowInput:unknown,account:string):Promise<SupplyRecord>{
      const workflow=validateAuthoringWorkflow(workflowInput,createBaseSepoliaReviewContext());
      const node=workflow.nodes.find(n=>['supply','borrow','repay','withdraw'].includes(n.actionType)),chain=node?.chainId;
      if(!node||!chain)throw new Error('SUPPLY_REQUIRED');
      // The registered catalog namespace binds each mainnet; testnet runs stay in `supply-`. The authored reserve must be registered.
      const read=node.actionType==='withdraw'?readWithdrawNode:node.actionType==='repay'?readRepayNode:node.actionType==='borrow'?readBorrowNode:readSupplyNode;
      const profile=lendingProfile(chain,'SUPPLY_DEPLOYMENT_UNSUPPORTED',read(node).asset);
      if((aaveEnvironment(profile)==='MAINNET'?catalogNetworkOfChain(chain)?.prefixes.lending:'supply')!==idPrefix)throw new Error('SUPPLY_NETWORK_UNAVAILABLE');
      const review=await simulate(workflow,account,rpcFor(chain));
      const id=newId();
      const record:SupplyRecord={...createSupplyRun(id,review,input.provenance),observations:[],evidence:null,error:null};
      await save(record);return record;
    },
    // Read-only preparation of a fresh authorization for the SAME nonce and economic intent.
    // The original unknown attempt remains observable; absence is never proof of non-broadcast.
    async recoverReview(id:string):Promise<SupplyRecord>{return locked(idCheck(id),async()=>{
      const record=await load(id),attempt=record.attempts[0];
      if(record.review.repay){
        const last=record.attempts.at(-1);
        const verifiedRecovery=recoveredRepayApproval(record);
        const completedApproval=record.attempts.length===1&&last?.step==='APPROVAL'&&(last.reconciled||verifiedRecovery);
        if(record.verdict!=='PENDING'&&!verifiedRecovery||!last||!completedApproval&&(!record.notSubmitted||last.reconciled||last.transactionHash))throw new Error('REPAY_RECOVERY_OBSERVE_ONLY');
        const review=await simulate(record.review.workflow,record.review.account,rpcOf(record.review));
        if(!completedApproval&&review.state.nonce!==last.nonce||JSON.stringify(review.transactions.at(-1))!==JSON.stringify(record.review.transactions.at(-1))||!completedApproval&&last.step==='APPROVAL'&&JSON.stringify(review.transactions)!==JSON.stringify(record.review.transactions))throw new Error('REPAY_RECOVERY_STATE_CHANGED');
        const priorApproval=record.attempts.find(a=>a.step==='APPROVAL'&&(a.reconciled||verifiedRecovery));
        if(priorApproval&&review.approvalRequired)throw new Error('REPAY_APPROVAL_PROOF_STALE');
        const fresh:SupplyRecord={...createSupplyRun(newId(),review,input.provenance),observations:[],evidence:null,error:null,recoveryOf:id,...priorApproval?{priorApproval:{runId:id,hash:priorApproval.transactionHash!}}:record.priorApproval?{priorApproval:record.priorApproval}:{}};
        if(fresh.priorApproval)await verifyPriorApproval(fresh);
        await save(fresh);return fresh;
      }
      if(record.review.borrow||record.review.withdraw){
        if(!record.notSubmitted||record.verdict!=='PENDING'||record.attempts.length!==1||attempt?.step!==(record.review.withdraw?'WITHDRAW':'BORROW')||attempt.transactionHash)throw new Error('BORROW_RECOVERY_OBSERVE_ONLY');
        const review=await simulate(record.review.workflow,record.review.account,rpcOf(record.review));
        if(review.state.nonce!==attempt.nonce||JSON.stringify(review.transactions)!==JSON.stringify(record.review.transactions))throw new Error('BORROW_RECOVERY_STATE_CHANGED');
        const fresh:SupplyRecord={...createSupplyRun(newId(),review,input.provenance),observations:[],evidence:null,error:null,recoveryOf:id};
        await save(fresh);return fresh;
      }
      if(record.approvalProof){
        const proof=await reconcileSupplyAttempt(record.review,attempt!,rpcOf(record.review));
        if(proof.verdict!=='RECONCILED'||!proof.walletEnvelope||proof.receipt?.transactionHash!==record.approvalProof.hash)throw new Error('SUPPLY_APPROVAL_PROOF_STALE');
        const review=await simulate(record.review.workflow,record.review.account,rpcOf(record.review));
        if(review.approvalRequired||review.account!==record.review.account||review.amount!==record.review.amount||review.pool!==record.review.pool||review.asset!==record.review.asset||review.beneficiary!==record.review.beneficiary||BigInt(review.allowance)<BigInt(review.amount))throw new Error('SUPPLY_APPROVAL_PROOF_STALE');
        const fresh:SupplyRecord={...createSupplyRun(newId(),review,input.provenance),observations:[],evidence:null,error:null,priorApproval:{runId:id,hash:record.approvalProof.hash}};
        await save(fresh);return fresh;
      }
      // P05: a Supply request the wallet provably refused or the owner declined (after a confirmed approval, or with an allowance already in place) is
      // prepared again at its own nonce, exactly as a refused Borrow, Repay or Withdraw is. Without this the reserved nonce ended every later Aave
      // request of that wallet on the network. An uncertain Supply stays observation-only, whatever its absence.
      const last=record.attempts.at(-1);
      if(last?.step==='SUPPLY'){
        if(!record.notSubmitted||record.verdict!=='PENDING'||last.reconciled||last.transactionHash||record.attempts.slice(0,-1).some(a=>a.step!=='APPROVAL'||!a.reconciled))throw new Error('SUPPLY_RECOVERY_NOT_AVAILABLE');
        const review=await simulate(record.review.workflow,record.review.account,rpcOf(record.review));
        if(await readLatestNonce(review,review.account)!==last.nonce||review.state.nonce!==last.nonce||review.approvalRequired||
            JSON.stringify(review.transactions)!==JSON.stringify([record.review.transactions.at(-1)]))throw new Error('SUPPLY_RECOVERY_STATE_CHANGED_OBSERVE_EXISTING');
        const fresh:SupplyRecord={...createSupplyRun(newId(),review,input.provenance),observations:[],evidence:null,error:null,recoveryOf:id};
        await save(fresh);return fresh;
      }
      if(!(record.notSubmitted||!record.walletManagedNonce&&record.absence&&record.error==='SUPPLY_TRANSACTION_NOT_FOUND')||record.verdict!=='PENDING'||record.attempts.length!==1||
          attempt?.step!=='APPROVAL'||attempt.reconciled||attempt.transactionHash)throw new Error('SUPPLY_RECOVERY_NOT_AVAILABLE');
      const review=await simulate(record.review.workflow,record.review.account,rpcOf(record.review));
      const latestNonce=await readLatestNonce(review,review.account);
      if(latestNonce!==attempt.nonce||review.state.nonce!==attempt.nonce||review.allowance!==record.review.allowance||
          JSON.stringify(review.transactions)!==JSON.stringify(record.review.transactions))throw new Error('SUPPLY_RECOVERY_STATE_CHANGED_OBSERVE_EXISTING');
      const recovered:SupplyRecord={...createSupplyRun(newId(),review,input.provenance),observations:[],evidence:null,error:null,recoveryOf:id};
      await save(recovered);return recovered;
    });},
    async review(id:string,commitment:string,workflow:SemanticWorkflow):Promise<SupplyRecord>{return locked(idCheck(id),async()=>{
      const record=await load(id);
      if(record.attempts.length||record.review.commitment!==commitment)throw new Error('SUPPLY_AUTHORIZATION_REPLACED');
      const state=await readState(record.review,record.review.account);
      assertSupplyReview(record.review,workflow,record.review.account,state);
      if(record.priorApproval)await verifyPriorApproval(record);
      // EXEC-01 audit: a Review that cannot reach the wallet before it expires is not authorized (begin would refuse it).
      if(Date.now()>=Date.parse(record.review.expiresAt)-SUPPLY_REVIEW_HANDOFF_MARGIN_MS)throw new Error('SUPPLY_AUTHORIZATION_STALE');
      const updated={...record,authorization:commitment};await save(updated);return updated;
    });},
    /** Called by the server alone, with the wallet this request's session proved (`supplyBegin`, app/supply-action.ts): it says nothing of a run of another wallet. */
    async proveOwner(id:string,proven:string):Promise<SupplyRecord>{return locked(idCheck(id),async()=>{const record=await load(id);if(proven.toLowerCase()!==record.review.account)throw new Error('SUPPLY_WRONG_ACCOUNT');if(record.ownerProven)return record;const next={...record,ownerProven:true as const};await save(next);return next;});},
    async invalidate(id:string):Promise<SupplyRecord>{return locked(idCheck(id),async()=>{const record=await load(id);const next={...record,authorization:null,error:'SUPPLY_SEMANTIC_EDIT_REQUIRES_REVIEW'};await save(next);return next;});},
    async begin(id:string,account:string,workflow:SemanticWorkflow):Promise<SupplyBegin>{return locked(idCheck(id),async()=>{
      // BUILD-BASE-001: real-funds execution needs the deployment's explicit owner-execution opt-in (the owner's wallet still signs and sends).
      if(!executionEnabled)throw new Error('OWNER_EXECUTION_NOT_ENABLED');
      const record=await load(id),review=record.review;
      if(record.authorization!==review.commitment)throw new Error('SUPPLY_REVIEW_REQUIRED');
      const approvalConfirmed=record.attempts.some(a=>a.step==='APPROVAL'&&a.reconciled);
      const state=await readState(review,account);
      if(record.priorApproval)await verifyPriorApproval(record);
      assertSupplyReview(review,workflow,account,state,Date.now(),approvalConfirmed);
      const index=approvalConfirmed?review.transactions.length-1:0;
      const gas=review.gasLimits[index]!;
      await feePreflight(review,index,state);
      const supplies=!review.borrow&&!review.repay&&!review.withdraw,followed=await followedHolder(review,review.transactions[index]!,id,record.recoveryOf);
      const intentName=review.borrow||review.withdraw?(review.withdraw?'withdraw-':'borrow-')+supplyHash({transactions:review.transactions}).slice(2)+'.intent':review.repay?'repay-'+supplyHash(review.transactions.at(-1)).slice(2)+'.intent':null;
      const followedIntent=intentName===null?null:await followedHolder(review,review.transactions.at(-1)!,id,record.recoveryOf,intentName),observeOnly=supplies?'ECONOMIC_EXISTING_INTENT_OBSERVE_ONLY':review.repay?'REPAY_EXISTING_INTENT_OBSERVE_ONLY':'BORROW_EXISTING_INTENT_OBSERVE_ONLY';
      /** Whether the run a named record holds may be followed: proven over, and asked by the wallet's own owner. */
      const mayFollow=(holder:string)=>{if(followedIntent?.id!==holder||!followedIntent.over)throw new Error(observeOnly);if(!record.ownerProven)throw new Error('SUPPLY_REPEAT_NEEDS_WALLET_PROOF');};
      // BUILD-FLOFI-LIQUIDITY-EXECUTION-UX-FIX-001 (EXEC-01 audit): the reads above take seconds on a public network. The Review must still cover
      // this request's hand-off (SUPPLY_REVIEW_HANDOFF_MARGIN_MS) before its nonce is durably reserved: a request prepared under a Review that then
      // expired was refused at the hand-off and left that nonce leased, so a new simulation could not continue (SUPPLY_NONCE_ALREADY_RESERVED).
      if(Date.now()>=Date.parse(review.expiresAt)-SUPPLY_REVIEW_HANDOFF_MARGIN_MS)throw new Error('SUPPLY_AUTHORIZATION_STALE');
      const prepared={...prepareSupplyAttempt(record,state.block,state.nonce,false),observations:record.observations,evidence:record.evidence,error:null};
      const attempt=prepared.attempts.at(-1)!;
      let source=record.recoveryOf;
      const reserve=async()=>{
      // Permanent nonce lease across runs/processes. Uncertainty never releases economic intent.
      const leaseKey=nonceLease(review,attempt.nonce),lease=leaseKey+'.intent';
      await locked(leaseKey,async()=>{
        const entry={id,step:attempt.step,transaction:attempt.transaction};
        // Asked before a nonce is written: a refusal that came after it left the wallet unable to begin anything else on this network.
        async function checkSupplyIntent(){
          const last=await economicEntry(attempt.transaction);if(last===null||last===id||last===record.recoveryOf)return;
          if(followed?.id!==last||!followed.over)throw new Error(followedIntent&&!followedIntent.over?observeOnly:'ECONOMIC_EXISTING_INTENT_OBSERVE_ONLY');
          // Anyone can name an owner's address here, and a run that takes the place and is never signed would hold it for good: only the wallet's proven owner takes it.
          if(!record.ownerProven)throw new Error('SUPPLY_REPEAT_NEEDS_WALLET_PROOF');
          source=last;
        }
        async function reserveBorrowIntent(){if(review.borrow||review.withdraw){
          // Workflow IDs/revisions and the provider nonce cannot create a new economic
          // identity for the same owner, chain, Pool and exact Borrow calldata.
          const economicLease=intentName!;
          const previous=await text(economicLease);
          if(previous!==null){
            const holder=JSON.parse(previous.trimEnd().split('\n').at(-1)!).id as string;
            if(!record.recoveryOf||holder!==record.recoveryOf||!(await load(record.recoveryOf)).notSubmitted)mayFollow(holder);
            await log.extend(economicLease,new TextEncoder().encode(previous+JSON.stringify(entry)+'\n'),bytes=>{const history=new TextDecoder().decode(bytes).trimEnd().split('\n').map(line=>JSON.parse(line));if(history.some(item=>JSON.stringify(item.transaction)!==JSON.stringify(entry.transaction)))throw new Error('SUPPLY_STORE_CORRUPT');});
          }else if(!await log.create(economicLease,new TextEncoder().encode(JSON.stringify(entry)+'\n')))throw new Error('BORROW_EXISTING_INTENT_OBSERVE_ONLY');
        }}
        async function reserveRepayIntent(){if(!review.repay)return;
          const economicLease=intentName!;
          await locked('repay-'+supplyHash(review.transactions.at(-1)).slice(2),async()=>{
            const prior=await text(economicLease);
            if(prior!==null){
              const previous=JSON.parse(prior.trimEnd().split('\n').at(-1)!);
              if(previous.id===id)return;
              if(!record.recoveryOf||previous.id!==record.recoveryOf)mayFollow(previous.id);
              else{const source=await load(record.recoveryOf);
              if(!source.notSubmitted&&!(record.priorApproval?.runId===source.id&&source.attempts.length===1&&source.attempts[0]?.step==='APPROVAL'&&(source.attempts[0].reconciled||recoveredRepayApproval(source))))throw new Error('REPAY_EXISTING_INTENT_OBSERVE_ONLY');}
              await log.extend(economicLease,new TextEncoder().encode(prior+JSON.stringify(entry)+'\n'),bytes=>{const history=new TextDecoder().decode(bytes).trimEnd().split('\n').map(line=>JSON.parse(line));if(history.some(item=>!SUPPLY_RUN_ID.test(item.id)))throw new Error('SUPPLY_STORE_CORRUPT');});
            }else if(!await log.create(economicLease,new TextEncoder().encode(JSON.stringify(entry)+'\n')))throw new Error('REPAY_EXISTING_INTENT_OBSERVE_ONLY');
          });
        }
        const prior=await text(lease);
        if(prior!==null){
          const entries=prior.trimEnd().split('\n').map(line=>JSON.parse(line) as typeof entry),last=entries.at(-1)!;
          // BUILD-FLOFI-AUTOMATION-COMPLETE-001: the same request, made again by the proven owner after one that its wallet never sent, takes over the nonce that one left behind: two transactions of one
          // number can never both land. Without this, a declined occurrence held every later one until the wallet sent something else.
          if(!record.recoveryOf&&followed?.over&&followed.unsent&&last.id===followed.id&&record.ownerProven&&last.step===entry.step&&JSON.stringify(last.transaction)===JSON.stringify(entry.transaction)){
            await checkSupplyIntent();await reserveBorrowIntent();await reserveRepayIntent();
            await log.extend(lease,new TextEncoder().encode(prior+(prior.endsWith('\n')?'':'\n')+JSON.stringify(entry)+'\n'),bytes=>{
              const history=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trimEnd().split('\n').map(line=>JSON.parse(line) as typeof entry);
              if(history.some(item=>!SUPPLY_RUN_ID.test(item.id))||new Set(history.map(item=>item.id)).size!==history.length)throw new Error('SUPPLY_STORE_CORRUPT');
            });
            return;
          }
          // A completed EIP-7702 call can leave the owner nonce unchanged. Reuse it only
          // after independently proving the prior economic intent completed exactly once.
          if((review.borrow||review.repay||review.withdraw)&&(!record.recoveryOf||review.repay&&last.step==='APPROVAL'&&record.priorApproval?.runId===last.id)){
            const priorRun=await load(last.id),priorAttempt=priorRun.attempts.find(a=>a.step===last.step);
            const continuingApproval=review.repay&&(last.id===id||record.priorApproval?.runId===last.id)&&last.step==='APPROVAL';
            if(!continuingApproval&&priorRun.verdict!=='RECONCILED'||!(priorAttempt?.reconciled||continuingApproval&&recoveredRepayApproval(priorRun))||priorAttempt?.nonce!==attempt.nonce||JSON.stringify(priorAttempt.transaction)!==JSON.stringify(last.transaction))throw new Error('SUPPLY_NONCE_ALREADY_RESERVED');
            const proof=await reconcileSupplyAttempt(priorRun.review,priorAttempt,rpcOf(priorRun.review));
            if(proof.verdict!=='RECONCILED'||proof.walletEnvelope?.owner!==review.account||proof.walletEnvelope.ownerNonceAfter!==attempt.nonce)throw new Error('SUPPLY_NONCE_ALREADY_RESERVED');
            // That proof read the network: the Review must still cover the hand-off before anything is reserved (EXEC-01 audit).
            if(Date.now()>=Date.parse(review.expiresAt)-SUPPLY_REVIEW_HANDOFF_MARGIN_MS)throw new Error('SUPPLY_AUTHORIZATION_STALE');
            await checkSupplyIntent();await reserveBorrowIntent();await reserveRepayIntent();
            await log.extend(lease,new TextEncoder().encode(prior+JSON.stringify(entry)+'\n'),bytes=>{
              const history=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trimEnd().split('\n').map(line=>JSON.parse(line) as typeof entry);
              const unchanged=JSON.stringify(history)===JSON.stringify(entries);
              const extended=history.length===entries.length+1&&JSON.stringify(history.slice(0,-1))===JSON.stringify(entries)&&JSON.stringify(history.at(-1))===JSON.stringify(entry);
              if(!unchanged&&!extended)throw new Error('SUPPLY_STORE_CORRUPT');
            });
            return;
          }
          if(!record.recoveryOf)throw new Error('SUPPLY_NONCE_ALREADY_RESERVED');
          const source=await load(record.recoveryOf),supply=!review.borrow&&!review.repay&&!review.withdraw&&last.step==='SUPPLY';
          // A declined Supply (`recoverReview`): only its last request is taken over, and only when its wallet provably never sent it.
          if(supply&&!source.notSubmitted)throw new Error('SUPPLY_NONCE_ALREADY_RESERVED');
          const fromLast=Boolean(review.repay)||supply,original=fromLast?source.attempts.at(-1):source.attempts[0];
          if(last.id!==source.id||supply&&original?.step!=='SUPPLY'||!['APPROVAL',...(supply?['SUPPLY']:[]),...(review.borrow?['BORROW']:[]),...(review.withdraw?['WITHDRAW']:[]),...(review.repay?['REPAY']:[])].includes(last.step)||!(source.notSubmitted||!source.walletManagedNonce&&source.absence&&source.error==='SUPPLY_TRANSACTION_NOT_FOUND')||
              source.verdict!=='PENDING'||!fromLast&&source.attempts.length!==1||original?.reconciled||original?.transactionHash||
              original?.nonce!==attempt.nonce||JSON.stringify(last.transaction)!==JSON.stringify(attempt.transaction)||
              JSON.stringify(source.review.workflow)!==JSON.stringify(review.workflow)||JSON.stringify(fromLast?source.review.transactions.at(-1):source.review.transactions)!==JSON.stringify(fromLast?review.transactions.at(-1):review.transactions))throw new Error('SUPPLY_NONCE_ALREADY_RESERVED');
          await checkSupplyIntent();await reserveBorrowIntent();await reserveRepayIntent();
          // Append ownership of the SAME nonce; never delete its durable economic identity.
          await log.extend(lease,new TextEncoder().encode(prior+(prior.endsWith('\n')?'':'\n')+JSON.stringify(entry)+'\n'),bytes=>{
            const history=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trimEnd().split('\n').map(line=>JSON.parse(line) as typeof entry);
            if(history.some(item=>!SUPPLY_RUN_ID.test(item.id)||(!review.borrow&&!review.repay&&!review.withdraw&&(item.step!==entry.step||JSON.stringify(item.transaction)!==JSON.stringify(entry.transaction))))||new Set(history.map(item=>item.id)).size!==history.length)throw new Error('SUPPLY_STORE_CORRUPT');
          });
        }else{
          // A continued run takes over its source's nonce with its FIRST request only. Once its own approval confirmed, its next request has the wallet's
          // next nonce, which nobody reserved: without this, declining an approval once ended the Supply (or Repay) that a later approval paid for.
          if(record.recoveryOf&&!approvalConfirmed&&!(review.repay&&record.priorApproval))throw new Error('SUPPLY_NONCE_ALREADY_RESERVED');
          await checkSupplyIntent();await reserveBorrowIntent();await reserveRepayIntent();
          if(!await log.create(lease,new TextEncoder().encode(JSON.stringify(entry)+'\n')))throw new Error('SUPPLY_NONCE_ALREADY_RESERVED');
        }
      });
      await reserveEconomicIntentIn(log, attempt.transaction, id, source);
      await save(prepared); // Must complete BEFORE any uncertain wallet submission.
      };
      await locked(economicKey(attempt.transaction),reserve);
      return {record:prepared,step:attempt.step,transaction:{...attempt.transaction,nonce:supplyHex(attempt.nonce),gas:supplyHex(gas),gasPrice:supplyHex(review.gasPrice)}};
    });},
    async handoff(id:string,step:'APPROVAL'|'SUPPLY'|'BORROW'|'REPAY'|'WITHDRAW',walletManagedNonce=false):Promise<SupplyRecord>{return locked(idCheck(id),async()=>{
      const record=await load(id),attempt=record.attempts.find(a=>a.step===step);
      const state=await readState(record.review,record.review.account);
      assertSupplyReview(record.review,record.review.workflow,record.review.account,state,Date.now(),record.attempts.some(a=>a.step==='APPROVAL'&&a.reconciled));
      await feePreflight(record.review,step==='APPROVAL'?0:record.review.transactions.length-1,state);
      if(!attempt||attempt.state!=='PREPARED'||record.authorization!==record.review.commitment||Date.now()>=Date.parse(record.review.expiresAt))throw new Error('SUPPLY_WALLET_HANDOFF_NOT_AUTHORIZED');
      if(walletManagedNonce&&record.recoveryOf&&!record.priorApproval&&!(await load(record.recoveryOf)).notSubmitted)throw new Error('SUPPLY_RECOVERY_NOT_AVAILABLE');
      const next={...record,...supplyTransition(record,attempt,'SUBMITTING'),...walletManagedNonce?{walletManagedNonce:true as const}:{}};await save(next);return next;
    });},
    // Diagnostics cannot authorize, send, or reconcile a transaction. An invoked send stays uncertain.
    async walletFailure(id:string,diagnostic:SupplyWalletDiagnostic):Promise<SupplyRecord>{return locked(idCheck(id),async()=>{
      const record=await load(id),attempt=record.attempts.find(a=>!a.reconciled);
      if(JSON.stringify(diagnostic).length>65536||typeof diagnostic.invoked!=='boolean'||!/^(?:SUPPLY|BORROW|REPAY|WITHDRAW)_[A-Z0-9_]{2,70}$/.test(diagnostic.code)||!Array.isArray(diagnostic.calls))throw new Error('SUPPLY_DIAGNOSTIC_INVALID');
      const send=diagnostic.calls.find(c=>c.submission===true),error=send?.error as {code?:unknown}|undefined;
      const refused=diagnostic.invoked&&send&&send.result===undefined&&typeof error?.code==='number'&&error.code===diagnostic.rejectionCode&&[4001,4100,4200,-32600,-32601,-32602].includes(error.code);
      if((diagnostic.invoked||send)&&!refused||attempt?.transactionHash||attempt?.reconciled)throw new Error('SUPPLY_DIAGNOSTIC_NOT_PRE_SUBMISSION');
      let next=record;
      if(attempt){
        if(!['PREPARED','SUBMITTING','SUBMISSION_RESULT_UNKNOWN','NOT_FOUND','CANCELLED'].includes(attempt.state))throw new Error('SUPPLY_DIAGNOSTIC_NOT_PRE_SUBMISSION');
        if(attempt.state==='PREPARED')next={...next,...supplyTransition(next,attempt,'CANCELLED')};
        if(attempt.state==='SUBMITTING')next={...next,...supplyTransition(next,attempt,'SUBMISSION_RESULT_UNKNOWN')};
        if(['SUBMITTING','SUBMISSION_RESULT_UNKNOWN'].includes(attempt.state))next={...next,...supplyTransition(next,next.attempts.at(-1)!,'NOT_FOUND')};
      }
      next={...next,authorization:!attempt&&record.attempts.some(a=>a.reconciled)?record.authorization:null,error:diagnostic.code,submissionError:diagnostic.code,walletDiagnostic:diagnostic,notSubmitted:Boolean(attempt)};
      await save(next);return next;
    });},
    async walletTrace(id:string,diagnostic:SupplyWalletDiagnostic):Promise<SupplyRecord>{return locked(idCheck(id),async()=>{
      const record=await load(id);
      if(JSON.stringify(diagnostic).length>65536||typeof diagnostic.invoked!=='boolean'||!Array.isArray(diagnostic.calls))throw new Error('SUPPLY_DIAGNOSTIC_INVALID');
      const next={...record,walletDiagnostic:diagnostic};await save(next);return next;
    });},
    async report(id:string,step:'APPROVAL'|'SUPPLY'|'BORROW'|'REPAY'|'WITHDRAW',result:{kind:'HASH';hash:string}|{kind:'UNKNOWN'|'REJECTED';code?:string}):Promise<SupplyRecord>{return locked(idCheck(id),async()=>{
      const record=await load(id),attempt=record.attempts.find(a=>a.step===step);
      if(!attempt)throw new Error('SUPPLY_ATTEMPT_MISSING');
      if(result.kind==='HASH'){
        const hash=rpcHash(result.hash);if(attempt.transactionHash&&attempt.transactionHash!==hash)throw new Error('SUPPLY_HASH_DIVERGENT');
        if(attempt.reconciled||['REVERTED','RECONCILIATION_REQUIRED'].includes(attempt.state))return record;
        const submitted=attempt.state==='PREPARED'?supplyTransition(record,attempt,'SUBMITTING'):record;
        const updated={...submitted,attempts:submitted.attempts.map(a=>a.step===step?{...a,transactionHash:hash}:a)};
        const next={...supplyTransition(updated,updated.attempts.find(a=>a.step===step)!,'PENDING'),observations:record.observations,evidence:record.evidence,error:null};await save(next);return next;
      }
      if(!['SUBMITTING','SUBMISSION_RESULT_UNKNOWN'].includes(attempt.state))return record;
      const next={...supplyTransition(record,attempt,'SUBMISSION_RESULT_UNKNOWN'),observations:record.observations,evidence:record.evidence,
        error:result.kind==='REJECTED'?(step==='APPROVAL'?'SUPPLY_APPROVAL_REJECTED':'SUPPLY_REJECTED'):'SUPPLY_SUBMISSION_UNKNOWN',
        ...result.code&&/^[A-Z][A-Z0-9_]{2,80}$/.test(result.code)?{submissionError:result.code}:{}};
      await save(next);return next;
    });},
    async observe(id:string):Promise<SupplyRecord>{return locked(idCheck(id),async()=>{
      let record=await load(id);
      if(!record.approvalProof&&repayApprovalBlockHashFailure(record)){
        const attempt=record.attempts[0]!,proof=await reconcileSupplyAttempt(record.review,attempt,rpcOf(record.review));
        if(proof.verdict!=='RECONCILED'||!proof.walletEnvelope||proof.reason!=='EXACT_REPAY_APPROVAL_VERIFIED'||proof.receipt?.transactionHash!==attempt.transactionHash)return record;
        // Preserve the terminal journal and append independent proof of the SAME approval.
        // A fresh explicitly reviewed run may consume this proof, never send approval again.
        record={...record,approvalProof:{hash:attempt.transactionHash!,observation:proof},observations:[...record.observations,proof],authorization:null,error:null};
        await save(record);return record;
      }
      if(record.verdict==='DIVERGENT'&&!record.approvalProof&&record.attempts.length===1&&record.attempts[0]?.step==='APPROVAL'&&record.attempts[0].state==='RECONCILIATION_REQUIRED'&&record.error==='SUPPLY_TRANSACTION_MISMATCH'&&record.attempts[0].transactionHash){
        const proof=await reconcileSupplyAttempt(record.review,record.attempts[0],rpcOf(record.review));
        if(proof.verdict==='RECONCILED'&&proof.walletEnvelope){record={...record,approvalProof:{hash:record.attempts[0].transactionHash,observation:proof},observations:[...record.observations,proof],error:null};await save(record);}
      }
      const attempt=record.attempts.find(a=>!a.reconciled);
      if(!attempt||record.verdict!=='PENDING')return record;
      if(attempt.state==='PREPARED'){
        return neverHandedOff(record,attempt);
      }
      if(!record.review.withdraw&&!record.walletDiagnostic&&!attempt.transactionHash&&attempt.state==='SUBMISSION_RESULT_UNKNOWN'&&
          ['SUPPLY_WALLET_OR_AUTHORIZATION_CHANGED','SUPPLY_RPC_ERROR_BEFORE_WALLET_SUBMISSION'].includes(record.submissionError??'')){
        const state=await readState(record.review,record.review.account),nonce=await readLatestNonce(record.review,record.review.account);
        if(nonce===attempt.nonce&&state.nonce===attempt.nonce&&state.allowance===record.review.allowance){
          const diagnostic:SupplyWalletDiagnostic={invoked:false,transaction:null,calls:[],error:{message:record.submissionError,legacy:true,detail:'The recorded pre-call guard threw before the wallet submission method; individual guard inputs were not logged.'},code:'SUPPLY_WALLET_NOT_SUBMITTED'};
          record={...record,...supplyTransition(record,attempt,'NOT_FOUND'),authorization:null,notSubmitted:true,walletDiagnostic:diagnostic,error:diagnostic.code};await save(record);return record;
        }
      }
      if(record.notSubmitted)return record;
      const found=await discoverSupplyTransaction(attempt,rpcOf(record.review));
      if(found.mismatch){record={...record,verdict:'DIVERGENT',error:'SUPPLY_REPLACED_TRANSACTION_MISMATCH'};await save(record);return record;}
      if(!found.hash){
        record={...record,...found.nextBlock!==undefined?{attempts:record.attempts.map(a=>a.step===attempt.step?{...a,discoveryNextBlock:found.nextBlock!}:a)}:{},error:found.exhausted?'SUPPLY_OBSERVATION_BOUND_REACHED':'SUPPLY_TRANSACTION_NOT_OBSERVED'};
        if(!record.walletManagedNonce&&found.exhausted&&attempt.step==='APPROVAL'&&record.attempts.length===1){
          const state=await readState(record.review,record.review.account);
          const latestNonce=await readLatestNonce(record.review,state.account);
          if(latestNonce===attempt.nonce&&state.nonce===attempt.nonce&&state.allowance==='0'){
            record={...record,authorization:null,error:'SUPPLY_TRANSACTION_NOT_FOUND',absence:record.absence??{outcome:'NOT_FOUND',block:state.block,latestNonce:attempt.nonce,pendingNonce:state.nonce,allowance:state.allowance,observedAt:new Date().toISOString()}};
          }
        }
        await save(record);return record;
      }
      let updated:SupplyAttempt={...attempt,transactionHash:found.hash};
      record={...record,attempts:record.attempts.map(a=>a.step===attempt.step?updated:a)};
      if (['SUBMITTING','SUBMISSION_RESULT_UNKNOWN'].includes(updated.state)) {
        record={...supplyTransition(record,updated,'PENDING'),observations:record.observations,evidence:record.evidence,error:null};
        updated=record.attempts.find(a=>a.step===attempt.step)!;
        await save(record);
      }
      const observation=await reconcileSupplyAttempt(record.review,updated,rpcOf(record.review));
      if(observation.verdict==='INCONCLUSIVE'){record={...record,error:observation.reason};await save(record);return record;}
      const reverted=observation.reason.endsWith('_REVERTED');
      const state=reverted?'REVERTED':observation.verdict==='RECONCILED'?'CONFIRMED':'RECONCILIATION_REQUIRED';
      record={...supplyTransition(record,updated,state),observations:[...record.observations,observation],evidence:record.evidence,error:observation.verdict==='RECONCILED'?null:observation.reason,
        attempts:record.attempts.map(a=>a.step===attempt.step?{...updated,state,reconciled:observation.verdict==='RECONCILED',receipt:observation.receipt,...record.review.repay&&observation.walletEnvelope?{ownerNonceAfter:observation.walletEnvelope.ownerNonceAfter}:{}}:a),
        verdict:observation.verdict==='DIVERGENT'?'DIVERGENT':attempt.step!=='APPROVAL'?'RECONCILED':'PENDING'};
      if(record.verdict==='RECONCILED'){const approval=record.priorApproval?await verifyPriorApproval(record):undefined;record={...record,evidence:buildSupplyEvidence({id:record.id,review:record.review,journal:record.journal,provenance:record.provenance,ownerInitiated:record.ownerInitiated,observations:record.observations,...approval?{approval}:{}})};}
      await save(record);return record;
    });},
  };
}
export type SupplyService=ReturnType<typeof createSupplyService>;
export type SupplyReviewData=SupplyReview;

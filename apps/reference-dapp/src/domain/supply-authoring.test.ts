// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import { createBaseSepoliaReviewContext, validateAuthoringWorkflow } from '@defi-workflow-engine/reference-linter';
import { parseLocalCommand, commandIsValid } from './commands';
import { editorReducer, templateEditor } from './editor';
import { parseSupplyAmount, supplyExternalWalletTransaction, supplyFloFiWalletTransaction, supplyWalletNonce, supplyWalletTransaction, type SupplyInput } from './supply-authoring';
import { editorHistoryReducer, templateEditorHistory } from './editor-history';
const context=createBaseSepoliaReviewContext(),beneficiary='0x1111111111111111111111111111111111111111';
const input:SupplyInput={network:'Base Sepolia',asset:'USDC',amount:'10',beneficiary};
describe('chat/canvas canonical Supply equivalence',()=>{
  it('produces identical IR from the two authoring surfaces',()=>{
    const initial=templateEditor(),chat=parseLocalCommand('Supply 10 USDC to Aave on Base Sepolia',initial.workflow,context,beneficiary);
    const canvas={type:'ADD_SUPPLY' as const,input,source:'CANVAS' as const,baseRevision:0};
    expect(editorReducer(initial,chat,context)).toEqual(editorReducer(initial,canvas,context));expect(commandIsValid({...canvas,input:{...input,extra:true}})).toBe(false);
  });
  it('requires explicit beneficiary when no wallet session exists',()=>{expect(()=>parseLocalCommand('Supply 10 USDC to Aave on Base Sepolia',templateEditor().workflow,context)).toThrow('BENEFICIARY');expect(parseLocalCommand('Supply 10 USDC to Aave on Base Sepolia beneficiary '+beneficiary,templateEditor().workflow,context).type).toBe('ADD_SUPPLY');});
  it.each(['0','-1','1e2','01','1.0000001','NaN'])('rejects amount %s',value=>expect(()=>parseSupplyAmount(value)).toThrow());
  it('edits, invalidates revisions and authors repeated actions without granting execution',()=>{
    const added=editorReducer(templateEditor(),{type:'ADD_SUPPLY',input,source:'CANVAS',baseRevision:0},context);
    const edit=parseLocalCommand('set node-002 amount 11',added.workflow,context);expect(editorReducer(added,edit,context).workflow.revision).toBe(2);
    const repeated=editorReducer(added,{type:'ADD_SUPPLY',input,source:'CANVAS',baseRevision:1},context);
    expect(repeated.error).toBeNull();expect(repeated.workflow.nodes.filter(n=>n.actionType==='supply')).toHaveLength(2);
    expect(()=>validateAuthoringWorkflow(repeated.workflow,context)).toThrow();
    expect(editorReducer(added,{type:'SET_SUPPLY',nodeId:'node-002',input,source:'CANVAS',baseRevision:0},context).error).toContain('CONFLICT');
  });
  it('undo/redo uses fresh revisions rather than reviving an old authorization',()=>{
    let h=editorHistoryReducer(templateEditorHistory(),{type:'COMMAND',command:{type:'ADD_SUPPLY',input,source:'CANVAS',baseRevision:0},context});
    h=editorHistoryReducer(h,{type:'UNDO'});expect(h.editor.workflow.revision).toBe(2);h=editorHistoryReducer(h,{type:'REDO'});expect(h.editor.workflow.revision).toBe(3);expect(h.editor.workflow.nodes[1]?.actionType).toBe('supply');
  });
});

describe('Supply injected wallet quantities',()=>{
  it.each([3,'0x3',0,'0x0',Number.MAX_SAFE_INTEGER])('normalizes lossless pending nonce %s',value=>expect(supplyWalletNonce(value)).toBe(BigInt(value)));
  it.each([-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'3','0x03',null,{}])('rejects invalid nonce %s before wallet handoff',value=>expect(()=>supplyWalletNonce(value)).toThrow('SUPPLY_WALLET_NONCE_RESPONSE_INVALID'));
  it('omits application nonce without changing exact transaction semantics or recovery metadata',()=>{
    const prepared={from:'0x8ef12e4e2fd397c227492019f626b5d1c5e41b3b',to:'0xba50cd2a20f6da35d788639e581bca8d0b5d4d5f',data:'0x095ea7b30000000000000000000000008bab6d1b75f19e9ed9fce8b9bd338844ff79ae2700000000000000000000000000000000000000000000000000000000000f4240',chainId:'0x14a34',value:'0x0',nonce:'stale',gas:'0xc350',gasPrice:'0xf4240'};
    const request=supplyWalletTransaction(prepared);expect(request).not.toHaveProperty('nonce');expect(prepared.nonce).toBe('stale');expect(request).toEqual({...prepared,nonce:undefined});
    for(const field of ['chainId','gas','gasPrice','maxFeePerGas','maxPriorityFeePerGas','value'])expect(()=>supplyWalletTransaction({...prepared,[field]:'0x00'})).toThrow('SUPPLY_WALLET_QUANTITY_INVALID');
  });
  // MASTER-003 P04: twice the network's gas price was asked for as a legacy price, which every network charges whole.
  it.each([['Base','0x2105','70000','0x11170'],['Ethereum','0x1','70000','0x11170'],['Arbitrum One','0xa4b1',undefined,'0x0']])('on %s asks for the reviewed maximum and tip, and the wallet keeps its own nonce',(_name,chainId,priorityFee,tip)=>{
    const prepared={from:'0x'+'1'.repeat(40),to:'0x'+'2'.repeat(40),data:'0x617ba037',chainId,value:'0x0',nonce:'0x5',gas:'0x5208',gasPrice:'0x1e8480'},before={...prepared};
    const review=priorityFee===undefined?{}:{priorityFee},request=supplyExternalWalletTransaction(prepared,review);
    expect(request).toEqual({from:prepared.from,to:prepared.to,data:prepared.data,chainId,value:'0x0',gas:'0x5208',maxFeePerGas:'0x1e8480',maxPriorityFeePerGas:tip});
    expect({...request,nonce:'0x5'}).toEqual(supplyFloFiWalletTransaction(prepared,review));
    expect(prepared).toEqual(before);
  });
  it.each(['0x2105','0x1','0x14a34','0xaa36a7'])('a Review on %s without a tip keeps the request it was reviewed with',chainId=>{
    const prepared={from:'0x'+'1'.repeat(40),to:'0x'+'2'.repeat(40),data:'0x617ba037',chainId,value:'0x0',nonce:'0x5',gas:'0x5208',gasPrice:'0x1e8480'};
    expect(supplyExternalWalletTransaction(prepared,{})).toEqual(supplyWalletTransaction(prepared));
    expect(supplyExternalWalletTransaction(prepared,{})).toMatchObject({gasPrice:'0x1e8480'});
  });
  it('refuses a tip above the reviewed maximum and a prepared request it cannot read, before any wallet request',()=>{
    const prepared={from:'0x'+'1'.repeat(40),to:'0x'+'2'.repeat(40),data:'0x617ba037',chainId:'0x1',value:'0x0',nonce:'0x5',gas:'0x5208',gasPrice:'0x1e8480'};
    expect(supplyExternalWalletTransaction(prepared,{priorityFee:'2000000'})).toMatchObject({maxFeePerGas:'0x1e8480',maxPriorityFeePerGas:'0x1e8480'});
    expect(()=>supplyExternalWalletTransaction(prepared,{priorityFee:'2000001'})).toThrow('SUPPLY_WALLET_QUANTITY_INVALID');
    for(const field of ['chainId','gas','gasPrice'])expect(()=>supplyExternalWalletTransaction({...prepared,[field]:undefined as unknown as string},{priorityFee:'1'})).toThrow();
  });
});

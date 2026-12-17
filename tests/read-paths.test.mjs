import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

function implementation(file,start,end,api,deps) {
  const source=readFileSync(new URL('../lib/'+file+'.mjs',import.meta.url),'utf8');
  const from=source.indexOf(start),to=source.indexOf(end,from+1);
  assert.ok(from>=0&&to>from);
  return Function(...Object.keys(deps),source.slice(from,to)+'\nreturn '+api)(...Object.values(deps));
}

function history() {
  const reads=[];
  const api=implementation('core/sessions','let oldCache =','async function readHistory()',
    '({oldSessions,invalidateHistory})',{CFG:{},readHistory:()=>new Promise((resolve,reject)=>reads.push({resolve,reject}))});
  return {...api,reads};
}
test('歷史清單共用一次讀檔，個別排除已開啟的對話',async()=>{
  const {reads,oldSessions}=history();
  const all=Array.from({length:32},(_,i)=>oldSessions(new Set([i%2?'a:1':'b:2']),false));
  assert.equal(reads.length,1);
  reads[0].resolve([{key:'a:1'},{key:'b:2'}]);
  const results=await Promise.all(all);
  for(const [i,list] of results.entries())assert.deepEqual(list,[{key:i%2?'b:2':'a:1'}]);
});
test('歷史尚在讀取時解綁，不回填舊帳號',async()=>{
  const {reads,oldSessions,invalidateHistory}=history();
  const before=oldSessions(new Set(),false);
  invalidateHistory();
  const after=oldSessions(new Set(),false);
  reads[0].resolve([{key:'old'}]);reads[1].resolve([{key:'new'}]);
  assert.deepEqual(await before,await after);
  assert.deepEqual(await after,[{key:'new'}]);
});
test('歷史讀取失敗，下次仍可正常重試',async()=>{
  const {reads,oldSessions}=history();
  const p=oldSessions(new Set(),false);reads[0].reject(Error('disk'));
  await assert.rejects(p,/disk/);
  const next=oldSessions(new Set(),false);reads[1].resolve([]);
  assert.deepEqual(await next,[]);
});
test('判讀啟動參數只從文字讀，原生程式裡的說明字串不視為旗標',()=>{
  let opened=0,closed=0;
  const files={script:Buffer.from('#!/bin/sh\nexec abc --chrome'),native:Buffer.from('ELF\0--dangerously-skip-permissions')};
  const read=implementation('providers/workspace','function launcherText(', 'function permOf(', 'launcherText',{fs:{
    statSync:f=>({size:files[f]?.length??300000000,isFile:()=>true}),
    openSync:f=>{opened++;return f;},closeSync:()=>closed++,readSync:(f,b)=>files[f].copy(b)
  }});
  assert.equal(read('large'),'');assert.equal(opened,0);
  assert.match(read('script'),/--chrome/);assert.equal(read('native'),'');assert.equal(closed,2);
});
test('換家預覽只重用確認過的 Codex、Gemini 來源，Claude 保留即時檢查',async()=>{
  const calls=[];
  const preview=implementation('providers/accounts','async function switchPreview(', 'async function compareAccounts(', 'switchPreview',{
    TRIAL:false,listedTranscript:k=>k==='missing'?null:{kind:k,acct:k},
    findSession:async k=>{calls.push(k);return {acct:k};},compareAccounts:s=>s.acct
  });
  for(const key of ['codex','gemini','claude','missing'])assert.equal(await preview(key,'B'),key);
  assert.deepEqual(calls,['claude','missing']);
});

test('Codex 子任務不能取代同資料夾的主對話',()=>{
  const parse=implementation('core/terminal','function rolloutIdentity(', 'const readRolloutMeta', 'rolloutIdentity',
    {jsonStr:(head,key)=>JSON.parse(head).payload[key]});
  const row={originator:'codex-tui',id:'main',cwd:'/project',source:'cli'};
  const identity=payload=>parse(JSON.stringify({payload}));
  assert.equal(identity(row).child,false);
  assert.equal(identity({...row,source:{subagent:{thread_spawn:{}}}}).child,true);
  const child=identity({...row,id:'other',thread_source:'subagent',parent_thread_id:row.id});
  assert.equal(child.child,true);
  assert.equal(child.parent,row.id);
});

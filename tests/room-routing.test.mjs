import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFileSync} from 'node:fs';

function extract(file,start,end,api,deps) {
  const source=readFileSync(new URL('../lib/core/'+file+'.mjs',import.meta.url),'utf8');
  const from=source.indexOf(start),to=source.indexOf(end,from+1);
  assert.ok(from>=0&&to>from);
  return Function(...Object.keys(deps),source.slice(from,to)+'\nreturn '+api)(...Object.values(deps));
}

test('同帳號同目錄先認 resume 編號，其他存檔不能搶走原本的終端機',async()=>{
  const id='11111111-1111-1111-1111-111111111111';
  const a={id:'X'},cwd='/work',t={sess:'one',pane:'%1'};
  const threads=[{id,acct:'X',cwd,ts:50},{id:'two',acct:'X',cwd,ts:15000}];
  const entries=extract('terminal','const codexBindings =','async function codexThreads','codexEntries',{
    codexThreads:async()=>threads,resumedCodex:new Map(),rolloutPathCache:new Map(),fs:{existsSync:()=>true},
    remember:(m,k,v)=>m.set(k,v),findRollout:async id=>id,listLimit:()=>null
  });
  const run=async()=> (await entries([],[],{procs:[
    {pid:1,a,cwd,start:10000,t,cmd:'codex resume '+id},
    {pid:2,a,cwd,start:12000,t:{sess:'two',pane:'%2'},cmd:'codex'}
  ]})).map(p=>p.thread?.id);
  assert.deepEqual(await run(),[id,'two']);
  threads.push({id:'three',acct:'X',cwd,ts:16000});
  assert.deepEqual(await run(),[id,'two']);
  threads.splice(1,1);
  assert.deepEqual(await run(),[id,'two']);
  const [alone]=await entries([],[],{procs:[{pid:1,a,cwd,start:10000,t,cmd:'codex resume '+id}]});
  assert.equal(alone.thread.id,id);
  const [flag]=await entries([],[],{procs:[{pid:3,a,cwd,start:10000,t,cmd:'codex resume --flag '+id}]});
  assert.equal(flag.thread.id,id);
});

test('新開、換帳號與保留子目錄都不能誤選同字首的另一位客戶',async()=>{
  const dirs=['/root','/root/07X-客戶甲','/root/07X客戶案','/root/07X客戶案/客戶乙'];
  const resolve=extract('sessions','function secDir','async function retryTaskOwner','taskWorkspace',{
    ROOT:'/root',HOME:'/home',path:path.posix,usableDir:d=>dirs.includes(d),workspaces:()=>[],
    fs:{readdirSync:()=>['07X-客戶甲','07X客戶案']},secOrder:async()=>['07X-客戶甲','07X-客戶乙','07X-其他']
  });
  const opt={};
  assert.equal(await resolve('07X-客戶乙',opt),dirs[3]);
  assert.equal(opt.assignSec,'07X-客戶乙');
  assert.equal(await resolve('',{...opt,cwd:dirs[1]}),dirs[3]);
  assert.equal(await resolve('',{...opt,cwd:dirs[3]+'/影片'}),dirs[3]+'/影片');
  assert.equal(await resolve('07X-其他',{}),dirs[2]);
  assert.equal(await resolve('07X-客戶甲',{}),dirs[1]);
});

test('Codex 直接開檔，兩個同目錄視窗先依持有檔案的程序配對，不受首句延遲影響',async()=>{
  const a={id:'B'},cwd='/work',root='/B/sessions/';
  const files=['late','early','child','other'].map(id=>root+'rollout-'+id+'.jsonl');
  const logs=['p11','n'+files[0],'n'+files[2],'p12','n'+files[1],'p13','n'+files[3],'n/A/sessions/rollout-wrong.jsonl'].join('\n');
  const entries=extract('terminal','const codexBindings =','async function codexList','codexEntries',{
    resumedCodex:new Map(),rolloutPathCache:new Map(),fs:{existsSync:()=>true},fsp:{realpath:async s=>s},
    path,process,CENV:{},TRIAL:false,underDir:(f,r)=>f.startsWith(r+'/'),codexHomeOf:()=>'/B',
    remember:(m,k,v)=>m.set(k,v),findRollout:async id=>id,listLimit:()=>fn=>fn(),unLsof:s=>s,
    run:async(cmd,args)=>({stdout:args[args.indexOf('-p')+1].split(',').includes('11')?logs:''}),
    rolloutMeta:async f=>({originator:'codex-tui',id:path.basename(f).slice(8,-6),cwd,ts:90000,child:f===files[2]})
  });
  const run=async daemons=>(await entries([],[],{accts:[a],daemons,procs:[10,11,12].map(pid=>({
    pid,a,cwd,start:pid*1000,t:{sess:'s'+pid,pane:'%'+pid},cmd:'codex'
  }))})).map(p=>p.thread?.id);
  assert.deepEqual(await run([]),[undefined,'late','early']);
  assert.deepEqual(await run(['13']),['other','late','early']);
});

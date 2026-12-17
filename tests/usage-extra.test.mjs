import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {headTitle, estimateMinutes, suggestAccount, rankBurn, heatYear, usageBreakdown,
  quotaStopped, nextResume, resumeController} from '../lib/usage-extra.mjs';

const now=new Date(2026,11,17,10).getTime(), minute=60000;
const iso=t=>new Date(t).toISOString();
const s={key:'a:uuid',kind:'codex',acctLabel:'A',canType:true,status:'idle',err:'quota',mtime:now,last:'額度用完'};
const full={name:'A',five:100,fiveReset:iso(now+minute),week:85,at:iso(now)};
const fresh={...full,five:2,at:iso(now+minute)};
test('正式頁面的建議與排行使用相同實作，不顯示預估分鐘',()=>{
  const read=f=>fs.readFileSync(new URL(f,import.meta.url),'utf8');
  const page=read('../public/index.html');
  assert.doesNotMatch(page,/estimateMinutes|分後用完/);
  for (const fn of [suggestAccount,rankBurn]) assert.ok(page.includes(fn.toString()));
});
test('按一小時內的增速估算，排除過期樣本及先重置的額度',()=>{
  const a=[{at:now-70*minute,p:3},{at:now-5*minute,p:70},{at:now,p:80}];
  assert.equal(estimateMinutes(a,now),10);
  assert.equal(estimateMinutes(a,now,now+minute),null);
  assert.equal(estimateMinutes(a,now+11*minute),null);
  assert.equal(estimateMinutes([...a,{at:now,p:1}],now),null);
  assert.equal(estimateMinutes([{at:now,p:100}],now),0);
  assert.equal(estimateMinutes([{at:now,p:90}],now),null);
});
test('取兩種額度中剩得較少者，同分以該額度較早重置優先',()=>{
  const a={name:'甲',week:20,five:60,fiveReset:iso(now+2*minute)};
  const b={name:'乙',week:60,weekReset:iso(now+minute)};
  assert.equal(suggestAccount([full,a,b],now).name,'乙');
  assert.equal(suggestAccount([a,{...b,week:65}],now).left,40);
  assert.equal(suggestAccount([{},full,{...b,canLaunch:false}],now),null);
});
test('近期排行按對話累加，排除過去與未來',()=>{
  const rows=[[1,'x',20],[2,'a',4],[2,'b',5],[3,'a',3],[4,'c',30]].map(([h,id,w])=>({h,id,w}));
  assert.deepEqual(rankBurn(rows,2,3),[{id:'a',v:7},{id:'b',v:5}]);
});
test('年度只回傳日期和 365 個數值，日界線正確',()=>{
  const h=now/36e5;
  const {year,yearStart,...rest}=heatYear([{h,w:4,title:'私密'},{h:h-24*364,w:8},{h:h-24*365,w:90},{h:h+1,w:77}],now);
  assert.deepEqual(rest,{});
  assert.equal(yearStart,'2025-12-18');assert.equal(year.length,365);
  assert.equal(year[0],8);assert.equal(year.at(-1),4);assert.equal(year.reduce((a,b)=>a+b),12);
});
test('同小時、對話、模型及資料夾合計，歷史對話沒有可操作的 key',()=>{
  const row={h:now/36e5,acct:'A',model:'m',folder:'f',sid:'uuid',w:4};
  const {rows,year}=usageBreakdown([row,row,{...row,model:'m2',sid:'old'},{...row,h:row.h-240}],7,now,[s],'codex');
  assert.equal(rows.length,2);assert.equal(rows[0].w,8);assert.equal(rows[0].key,s.key);
  assert.equal(rows[0].day,6);assert.equal(rows[1].key,null);assert.equal(year.at(-11),4);
});
test('只認額度錯誤，等允許、提問、忙碌、排隊、一般錯誤都不接',()=>{
  assert.ok(quotaStopped(s));
  for (const override of [{status:'wait'},{status:'ask'},{status:'busy'},{err:'error'},{err:null},{wait:true},{permission:true},{ask:true},{canType:false},{queued:true},{last:'要繼續嗎？'}])
    assert.equal(quotaStopped({...s,...override}),false);
});
test('兩種額度皆重置、同一對話且有新讀數才可接',()=>{
  const r=nextResume(null,s,{...full,week:100,weekReset:iso(now+2*minute)},now);
  assert.equal(nextResume(r,s,fresh,now+minute).ready,false);
  assert.equal(nextResume(r,s,fresh,now+3*minute).ready,false);
  assert.equal(nextResume(r,s,{...fresh,at:iso(now+2*minute)},now+3*minute).ready,true);
  assert.equal(nextResume(r,{...s,mtime:now+1},fresh,now+minute),null);
  assert.equal(nextResume(null,s,{...full,fiveReset:null},now),null);
});
test('重啟、並行輪詢只送一次，關閉會清空記錄且持久化',async()=>{
  let state, meter=full, t=now, calls=[];
  const init=()=>resumeController({read:()=>state,write:x=>state=structuredClone(x),clock:()=>t,
    list:async()=>[s],usage:async()=>[meter],send:async(k,text,ok)=>{
      assert.ok(ok(s));assert.ok(!ok({...s,status:'ask'}));calls.push([k,text]);
    }});
  const a=init();assert.equal(a.enabled,true);await a.tick();
  meter=fresh;t+=minute;
  const b=init();await Promise.all([b.tick(),b.tick()]);await init().tick();
  assert.deepEqual(calls,[[s.key,'繼續']]);
  b.set(false);assert.equal(init().enabled,false);assert.deepEqual(state.records,{});
});
test('關閉後正在等待的讀取不可送字',async()=>{
  let ctrl=resumeController({read:()=>({records:{[s.key]:nextResume(null,s,full,now)}}),write:()=>{},
    list:async()=>[s],usage:async()=>[fresh],clock:()=>now+minute,send:()=>assert.fail()});
  const p=ctrl.tick();ctrl.set(false);await p;
});

import {claudeQuotaError,usageSender} from '../lib/usage-extra.mjs';
test('Claude 只接受明確的 API 額度錯誤',()=>{
  const e={type:'assistant',isApiErrorMessage:true};
  assert.ok(claudeQuotaError(e,"You've hit your session limit · resets 5pm"));
  assert.ok(!claudeQuotaError({...e,isApiErrorMessage:false},'Usage limit reached'));
  assert.ok(!claudeQuotaError(e,'429 overloaded'));
});
test('送出前再次檢查當下的權限、畫面與對話位置',async()=>{
  let pane={sock:'test',sess:'t',pane:'1',pid:3},blocked=false,calls=[];
  const send=usageSender({list:async()=>[s],allowed:async()=>true,find:async()=>({t:pane}),
    screen:async()=>'prompt',paste:async(t,text)=>calls.push(text),blocked:()=>blocked,paneOf:()=>({...pane,pid:3})});
  assert.ok(await send(s.key,'/compact'));
  blocked=true;assert.ok(!await send(s.key,'繼續',quotaStopped));
  blocked=false;pane.pid=7;assert.ok(!await send(s.key,'繼續',quotaStopped));
  assert.deepEqual(calls,['/compact']);
});

test('沒標題的對話：資料夾名＋第一句交代，跳過系統字和客套話，截 20 字',()=>{
  const j=(...l)=>l.map(x=>JSON.stringify(x)).join('\n');
  const user=t=>({type:'response_item',payload:{role:'user',content:[{text:t}]}});
  const codex=[{type:'session_meta',payload:{cwd:'/w/客戶案/甲公司'}},user('# AGENTS.md instructions <INSTRUCTIONS> 很長'),user('<environment_context>\n<cwd>/w</cwd></environment_context>')];
  assert.equal(headTitle(j(...codex,user('請用繁體中文回答。只在這個資料夾裡改檔。整理尾牙流程表，分三段。'))),'甲公司・整理尾牙流程表，分三段');
  assert.equal(headTitle(j(...codex,user('請用繁體中文回答。'))),'甲公司');
  assert.equal(headTitle(j(...codex,user('照 /w/a b/交代.md 做'+'很長'.repeat(20)))),'甲公司・照 交代.md 做很長很長很長很長很長很…');
  assert.equal(headTitle(j({type:'user',isMeta:true,cwd:'/w/影片',message:{content:'系統'}},{type:'user',cwd:'/w/影片',message:{content:[{type:'text',text:'<system-reminder>x</system-reminder>剪掉開頭三秒'}]}})),'影片・剪掉開頭三秒');
  assert.equal(headTitle(j({type:'user',cwd:'/w/店',message:{content:'<scheduled-task name="daily-check" file="x">'}})),'店・排程 daily-check');
  assert.equal(headTitle(j({type:'USER_INPUT',content:'<USER_REQUEST>查三家報價</USER_REQUEST>'}),'/w/採購'),'採購・查三家報價');
  assert.equal(headTitle(j({type:'user',cwd:'/private/tmp/x/scratchpad',message:{content:'比對兩份表'}})),'比對兩份表');
  assert.equal(headTitle('壞掉的字\n{"type":'),'');
});

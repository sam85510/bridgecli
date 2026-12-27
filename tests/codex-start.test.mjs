import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { codexFirstComposer,sendCodexFirst,updateMenu } from '../lib/codex-start.mjs';

const idle='› Ask Codex to do anything\n\n  ? for shortcuts';
const menu='  Update available · 0.177.3 → 0.179.0\n  Release notes: https://github.com/openai/codex/releases/latest\n\n› 1. Update now (runs npm)\n  2. Skip\n  3. Skip until next version\n\n  enter continue · esc skip\n';
const text='更新選單裡有 Update now 和 Skip，請查看';
async function run(frames) {
  const keys=[];
  let i=0;
  const sent=await sendCodexFirst(text,{read:()=>frames[Math.min(i++,frames.length-1)],
    put:()=>keys.push('paste'),skip:()=>keys.push('skip'),enter:()=>keys.push('enter'),sleep:async()=>{}});
  return {sent,keys};
}
test('辨認實際選單，忽略對話裡的選單引文',()=>{
  assert.ok(updateMenu(menu));
  assert.ok(updateMenu('Update available 0.177.3 → 0.179.0\n  1.Update now\n› 2.Skip'));
  assert.ok(!updateMenu(menu+idle));
  assert.ok(!updateMenu('› Update available 0.177.3 → 0.179.0 / 1.Update now 2.Skip'));
});
test('更新吞掉貼字，跳過後確認空白才補貼，模型狀態列不影響判斷',async()=>{
  assert.deepEqual(await run([idle,menu,idle,'› '+text+'\n\n  model · /tmp',idle]),
    {sent:true,keys:['paste','skip','paste','enter']});
});
test('延遲顯示、畫面只出現一部分文字、等待啟動時不提早送',async()=>{
  assert.deepEqual(await run([idle,idle,'› '+text.slice(0,5),'Waiting for startup · esc cancel\n› '+text+'\n  esc cancel','› '+text,'• Working (1s • esc to interrupt)']),
    {sent:true,keys:['paste','enter']});
});
test('登入、授權、非本次草稿不按 Enter',async()=>{
  for(const stop of ['> 1. Sign in with ChatGPT','› 1. Yes, proceed\n  2. No','› 不同的內容','› '+text+'\n\n  Run this command?']){
    assert.deepEqual(await run([idle,stop]),{sent:false,keys:['paste']});
  }
});
test('首句送出後不確定是否收下，不重貼或宣稱成功',async()=>{
  assert.deepEqual(await run([idle,'› '+text,'等待中']),{sent:false,keys:['paste','enter']});
});

import {firstReceipt} from '../lib/codex-start.mjs';
test('首句延遲入檔，只憑相符的新使用者訊息解除通知',()=>{
  const now=Date.now(), me={r:'me',t:text,ts:new Date(now).toISOString()};
  for(const other of [{r:'ai'},{r:'tool'},{t:'另一句'},{ts:new Date(now-4000).toISOString()}])
    assert.equal(firstReceipt([{...me,...other}],text,now),false);
  assert.equal(firstReceipt([me],text,now),true);
});
test('主機恢復後首句留在輸入框就只補 Enter，結果不明也不重新貼字',async()=>{
  let screen=idle;
  const p={},keys=[], deps={read:async()=>screen,put:()=>keys.push('put'),enter:()=>{keys.push('enter');screen=idle},sleep:async()=>{},skip:()=>assert.fail()};
  assert.equal(await sendCodexFirst(text,deps,p),false);
  screen='› '+text;
  assert.equal(await sendCodexFirst(text,deps,p),true);
  assert.equal(await sendCodexFirst(text,deps,p),false);
  assert.deepEqual(keys,['put','enter']);
});

const rule='─'.repeat(60);
const frame=t=>'› '+t+'   \n'+rule+'\n  GPT-6.3-Astra high · Context 100% left\n  ⚠ 3 warnings · f2 to view';
const prompt=frame('Ask Codex to do anything')+'\n  ← for agents · ? for shortcuts';
test('實機相鄰框線、窄版折行與長貼文都只送一次',async()=>{
  for(const draft of [text,text.slice(0,8)+'\n  '+text.slice(8),'[Pasted text #1 +18 lines]']){
    assert.deepEqual(await run([prompt,frame(draft),prompt]),{sent:true,keys:['paste','enter']});
  }
});
test('不能動舊草稿、部分文字、額外段落或被別人修改的折疊貼文',async()=>{
  for(const draft of [text.slice(0,-1),text+'\n\n這行不是原文','[Pasted text #1 +18 lines] 補上別的字']){
    assert.deepEqual(await run([prompt,frame(draft)]),{sent:false,keys:['paste']});
  }
  assert.deepEqual(await run([frame('別人打的草稿')+'\n? for shortcuts']),{sent:false,keys:[]});
});
test('貼字時跳出問題會立即通知，不送 Enter，選完後接續原草稿',async()=>{
 const p={question:s=>s.includes('confirm')};
 const keys=[];let screen=prompt;
 const deps={read:async()=>screen,put:()=>{keys.push('paste');screen='› 1. Yes\n  2. No\nEnter to confirm'},enter:()=>{keys.push('enter');screen=prompt},skip:()=>assert.fail(),sleep:async()=>{}};
 assert.equal(await sendCodexFirst(text,deps,p),false);
 assert.deepEqual(keys,['paste']);
 screen=frame(text);
 assert.equal(await sendCodexFirst(text,deps,p),true);
 assert.deepEqual(keys,['paste','enter']);
});
test('確認期間取消這次啟動不能繼續送字',async()=>{
 let live=true,screen=prompt;
 const p={active:()=>live};
 await sendCodexFirst(text,{read:async()=>screen,put:()=>{screen=frame(text);live=false},enter:()=>assert.fail(),sleep:async()=>{}},p);
 assert.equal(p.entered,undefined);
});
test('送出後不把歷史的登入、信任等文字當作新問題，真選單仍需人答',()=>{
 const msg='為什麼還要登入帳號和信任資料夾？';
 assert.equal(codexFirstComposer(frame(msg)+'\n'+prompt,msg),true);
 assert.equal(codexFirstComposer(frame(msg),msg),true);
 assert.equal(codexFirstComposer('Do you trust this folder?\n› 1. Yes\n  2. No',msg),false);
 assert.equal(codexFirstComposer(prompt+'\nPress enter to continue',msg),false);
});

// 照 Codex 0.179.0 真畫面：上下各一條框線，打的字每行空兩格，框上面還有別的「›」選項
const bar='─'.repeat(120), above='  Your 2026 Codex Recap\n\n› Watch now\n  Don’t ask again for 2026\n\n  ↑↓ choose · enter select · esc dismiss · type to continue\n';
const foot='\n  GPT-6.3-Astra high · Context 100% left\n                         ⚠ 3 warnings · f2 to view';
const real=(body,below=foot)=>above+bar+'\n'+body+'\n'+bar+below, empty=real('› Ask Codex to do anything');
async function first(msg,frames) {
  const keys=[]; let i=0;
  await sendCodexFirst(msg,{read:async()=>frames[Math.min(i++,frames.length-1)],put:()=>keys.push('paste'),skip:()=>keys.push('skip'),enter:()=>keys.push('enter'),sleep:async()=>{}});
  return keys;
}
const lines30=Array.from({length:30},(_,i)=>'這是第'+i+'行').join('\n');
const tail=lines30.split('\n').slice(6).map((l,i)=>(i?'  ':'› ')+l+(i?'':' '.repeat(90)+'↑')).join('\n');
test('真畫面：長文收成記號、比框高、內文有「›」、「!」開頭，都貼一次按一次',async()=>{
  for(const [msg,body] of [['字'.repeat(3000),'› [Pasted Content 3000 chars]'],[lines30,tail],
    ['看這段\n❯ 甲\n› 乙\n完','› 看這段\n  ❯ 甲\n  › 乙\n  完'],['!ls -la','! ls -la']]) {
    assert.deepEqual(await first(msg,[empty,real(body),empty]),['paste','enter'],body.slice(0,30));
    assert.deepEqual(await first(msg,[empty,real(body,body===tail?'':foot),empty]),['paste','enter']);
  }
});
test('真畫面：框裡不是整句我們的字、或框下面跳出問題，都不按 Enter',async()=>{
  const msg='字'.repeat(3000), fold='› [Pasted Content 3000 chars]';
  for(const body of [fold+' 補上別的字','› 別的字 [Pasted Content 3000 chars]','! 別的指令']) assert.deepEqual(await first(msg,[empty,real(body)]),['paste'],body);
  for(const body of [tail.replace(/29行$/,'29行 多的字'),tail.replace('↑',''),tail.split('\n').slice(0,-1).join('\n')]) assert.deepEqual(await first(lines30,[empty,real(body)]),['paste']);
  for(const ask of ['\n  Do you trust this folder?\n› 1. Yes\n  2. No','\n  Codex wants to run a command\n› Yes, proceed\n  No','\n  Sign in with ChatGPT\n  Press enter to continue','\n  Requesting permission','\n  Run this command?'])
    assert.deepEqual(await first(msg,[empty,real(fold,ask)]),['paste'],ask);
  assert.deepEqual(await first(msg,[empty,menu,menu,menu,menu]),['paste','skip','skip','skip']);
  assert.deepEqual(await first(msg,[real('› 別人打的草稿')]),[]);
});
test('真的 Codex 畫面（real-boxes.json，每種寬度）：整句是我們的都貼一次按一次，少了字就不按',async()=>{
  const {boxes,texts}=JSON.parse(fs.readFileSync(new URL('./real-boxes.json',import.meta.url),'utf8')), plain=x=>above+x.screen.replace(/\x1b\[[0-9;:]*m/g,'');
  for(const [size,shots] of Object.entries(boxes.codex)) for(const [name,shot] of Object.entries(shots)) if(name!=='empty') {
    const msg=texts[name].trim(), blank=plain(shots.empty);
    assert.deepEqual(await first(msg,[blank,plain(shot),blank]),['paste','enter'],size+' '+name);
    if(!/\[Pasted Content/.test(shot.screen)) assert.deepEqual(await first(msg+'還有',[blank,plain(shot)]),['paste'],size+' '+name+' 少了最後兩個字');
  }
});

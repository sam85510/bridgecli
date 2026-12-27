import {test} from 'node:test';
import assert from 'node:assert/strict';
import {submitChat} from '../lib/chat-input.mjs';
import {WAIT_RE,waitingNow} from '../lib/chat-input.mjs';
const menu='Screen Recording: ✘ not granted\n  Open System Settings → Screen Recording\n❯ Try again\n  enter to confirm · esc to cancel';
const run=async frames=>{
  let put=0,enter=0;
  const r=await submitChat('嗨',{read:async()=>frames.shift(),waiting:s=>WAIT_RE.test(s),put:()=>put++,enter:()=>enter++,sleep:async()=>{}});
  return [!!r.ok,!!r.blocked,!!r.uncertain,put,enter];
};
test('小寫、沒有編號的權限選單與歷史模式都不貼字、不代答',async()=>{
  for(const s of [menu,'─── History 79/79 ─────\n❯ 先前的草稿','','❯ Try again\n  enter confirm · esc cancel'])
    assert.deepEqual(await run([s]),[false,true,false,0,0]);
});
test('送出過程出現權限選單，不按確認也不重貼',async()=>{
  assert.deepEqual(await run(['❯ ',menu]),[false,false,true,1,0]);
});
test('字還在輸入框不報成功，已清空只送一次',async()=>{
  assert.deepEqual(await run(['❯ ','❯ 嗨','❯ 嗨']),[false,false,true,1,1]);
  assert.deepEqual(await run(['❯ ','❯ 嗨','❯ ']),[true,false,false,1,1]);
});

test('送出前讀取超時或載入暫存失敗保留待送，貼入結果不明不重貼',async()=>{
  const deps={waiting:()=>false,read:async()=>'❯ ',put:async()=>{},enter:async()=>assert.fail(),sleep:async()=>{}};
  assert.ok((await submitChat('x',{...deps,read:async()=>{throw Error('timeout')}})).blocked);
  assert.ok((await submitChat('x',{...deps,put:async()=>{throw Object.assign(Error(),{beforePaste:true})}})).blocked);
  assert.ok((await submitChat('x',{...deps,put:async()=>{throw Error('timeout')}})).uncertain);
});
test('貼入後主機暫停，恢復後只在原文完整且沒有授權畫面時送一次',async()=>{
  for (const [screen,expected] of [['❯ abc',1],['❯ ab',0],[menu,0],['❯ abc\nEnter to confirm',0]]) {
    const reads=['❯ ',null,screen,'❯ '];
    let put=0,enter=0;
    await submitChat('abc',{read:async()=>{const x=reads.shift();if(x===null)throw Error('busy');return x;},
      waiting:s=>WAIT_RE.test(s),put:()=>put++,enter:()=>enter++,sleep:async()=>{}});
    assert.equal(put,1);assert.equal(enter,expected);
  }
});
// 訊息自己寫「1. 」「(y/n)」：是草稿或講過的話，不是選單
const bar='─'.repeat(40), box=(draft,above='')=>`${above}\n${bar}\n❯ ${draft}\n${bar}\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`;
const say=async(text,frames)=>{
  let enter=0; const list=[...frames];
  const r=await submitChat(text,{read:async()=>list.shift(),waiting:waitingNow,put:()=>{},enter:()=>enter++,sleep:async()=>{}});
  return [Object.keys(r)[0],enter];
};
test('訊息以「1. 」開頭、含 (y/n)、多行、沒有框線的版面，都照樣按 Enter',async()=>{
  for(const text of ['1. 好 2. 不要','要不要重開？(y/n)','1. 第一件\n2. 第二件\n3. Do you want to 改'])
    assert.deepEqual(await say(text,[box(''),box(text.replaceAll('\n','\n  ')),box('',`❯ ${text}\n\n✻ Thinking…`)]),['ok',1],text);
  assert.deepEqual(await say('1. 好 2. 不要',['› ','› 1. 好 2.\n  不要\n\n  100% context left','› ']),['ok',1]);
});
test('上一句「1. 好」還留在畫面上，不擋下一句',async()=>{
  const old='❯ 1. 好 2. 不要\n\n⏺ 收到 (y/n)';
  assert.equal(waitingNow(box('',old)),false);
  assert.deepEqual(await say('下一句',[box('',old),box('下一句',old),box('',old)]),['ok',1]);
});
test('真的選單仍要擋，選項剛好跟那句一樣也擋',async()=>{
  const ask=`${bar}\n Bash command\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel`;
  const pick=`${bar}\n ☐ 顏色\n\n要哪一個？\n\n❯ 1. 好\n  2. 不要\n${bar}\n  3. Chat about this\n\nEnter to select · Esc to cancel`;
  for(const s of [ask,pick,'❯ 1. 好\n  2. 不要',menu,'› 1. Yes, proceed\n  2. No']) assert.equal(waitingNow(s,'1. 好'),true,s);
  assert.deepEqual(await say('1. Yes',[box(''),ask]),['uncertain',0]);
  assert.deepEqual(await say('嗨',[ask]),['blocked',0]);
});

// ---------- 貼之前輸入框要是空的，按 Enter 前要看到整句我們的字 ----------
// 假終端機：box＝輸入框裡現在的字；put 貼上、enter 送出。三家的畫面各畫各的，空的時候顯示灰色提示
const DIM='\x1b[2m', OFF='\x1b[0m', edge='─'.repeat(40);
const FACES={
  Claude:b=>`⏺ 好了\n\x1b[38;5;245m${edge} 某個標題 ─\x1b[39m\n❯\xa0${b?b.replaceAll('\n','\n  '):DIM+'接著跑測試'+OFF}\n\x1b[38;5;245m${edge}\x1b[39m\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`,
  'Claude（游標在框裡）':b=>`⏺ 好了\n${edge}\n❯ ${b?b.replaceAll('\n','\n  '):`\x1b[7m接\x1b[27m${DIM}著跑測試${OFF}`}\n${edge}\n  ? for shortcuts`,
  Codex:b=>`› 上一句\n\n• 好了\n\n\x1b[1m›\x1b[0m ${b?b.replaceAll('\n','\n  '):DIM+'Ask Codex to do anything'+OFF}\n\n${DIM}  GPT-6.3 high · Context 90% left${OFF}`,
  'Codex（舊版沒有灰字）':b=>`› 上一句\n\n• 好了\n\n› ${b?b.replaceAll('\n','\n  '):'Find and fix a bug in @filename'}\n\n  ? for shortcuts`,
  Gemini:b=>`好了\n╭${edge}╮\n│ > ${b?b.split('\n').join(' │\n│   '):'  Type your message or @path/to/file'} │\n╰${edge}╯\n  ? for shortcuts`,
  'Gemini（沒有框線）':b=>`好了\n\n> ${b?b.replaceAll('\n','\n  '):'Type your message'}\n\n  ? for shortcuts`,
};
const term=(face,{draft='',fold,slow=0,swallow,typing}={})=>{
  let box=draft, late=0, puts=0; const sent=[];
  const deps={
    read:async()=>face(late-->0?'':box), waiting:waitingNow, sleep:async()=>{},
    put:t=>{ puts++; late=slow; if(typing) box+=typing; if(!swallow) box+=fold?fold(t):t; },
    enter:()=>{ if(box) sent.push(box); box=''; },
  };
  return {sent, get box(){return box;}, get puts(){return puts;}, say:(text,more)=>submitChat(text,{...deps,put:()=>deps.put(text),...more})};
};
const long='第一行說明\n\n'+Array.from({length:30},(_,i)=>`${i+1}. 這是第 ${i+1} 件要做的事，內容寫得比較長一點`).join('\n');
for(const [name,face] of Object.entries(FACES)){
  test(name+'：框裡有別人打到一半的字就不貼，清空後照常送；灰色提示不算有字',async()=>{
    const t=term(face,{draft:'草稿甲'});
    const r=await t.say('訊息乙');
    assert.ok(r.blocked,JSON.stringify(r)); assert.equal(r.draft,true);
    assert.equal(t.puts,0); assert.equal(t.box,'草稿甲'); assert.deepEqual(t.sent,[]);
    const ok=term(face);
    assert.ok((await ok.say('訊息乙')).ok); assert.deepEqual(ok.sent,['訊息乙']);
  });
  test(name+'：貼的時候剛好有人在打字，黏成一句就不按 Enter',async()=>{
    const t=term(face,{typing:'草稿甲'});
    assert.ok((await t.say('訊息乙')).uncertain);
    assert.equal(t.puts,1); assert.deepEqual(t.sent,[]);
  });
  test(name+'：多行、長文、折疊成一行、慢一點才出現，都照常送一次',async()=>{
    for(const text of ['一行就好','第一行\n第二行\n\n第四行','1. 好\n2. 不要 (y/n)','/compact 留下重點','路徑 /a/b c.png | 表格 │ 欄位 👍🏽 ☑️',long]){
      const t=term(face,{slow:2});
      assert.ok((await t.say(text)).ok,text.slice(0,20)); assert.deepEqual(t.sent,[text]); assert.equal(t.puts,1);
    }
    for(const fold of [()=>'[Pasted text #3 +31 lines]',t=>`[Pasted Content ${t.length} chars]`,()=>'[Pasted Text: 32 lines]',t=>t.slice(0,60)+'[...Truncated text #1 +20 lines...]'+t.slice(-60)]){
      const t=term(face,{fold});
      assert.ok((await t.say(long)).ok,fold(long).slice(0,20)); assert.equal(t.sent.length,1);
    }
  });
  test(name+'：貼完框裡一直是空的，不按 Enter，也不重貼',async()=>{
    const t=term(face,{swallow:true}); let enter=0;
    assert.ok((await t.say('訊息乙',{enter:()=>enter++})).uncertain);
    assert.equal(t.puts,1); assert.equal(enter,0);
  });
}
test('草稿後面接著折疊的貼上，也算有別人的字',async()=>{
  const t=term(FACES.Claude,{typing:'草稿甲',fold:()=>'[Pasted text #1 +31 lines]'});
  assert.ok((await t.say(long)).uncertain); assert.deepEqual(t.sent,[]);
});
test('長文超過框的高度，只看得到後半段：照常送',async()=>{
  const face=b=>FACES.Claude(b&&b.split('\n').slice(-15).join('\n'));
  const t=term(face); assert.ok((await t.say(long)).ok); assert.deepEqual(t.sent,[long]);
});
test('認不出輸入框的畫面：跟以前一樣照送，不會卡住',async()=>{
  const t=term(b=>`某個沒看過的介面\n$ ${b}`);
  assert.ok((await t.say('訊息乙')).ok); assert.deepEqual(t.sent,['訊息乙']);
});

test('貼完剛好拍到畫面重畫到一半：再看一次，看到整句才按 Enter', async () => {
  let n = 0, entered = 0;
  const line = t => `› 前面講過的話\n\n› ${t}\n\n  ? for shortcuts`;
  const shots = [line('Ask Codex to do anything'), '› 前面講過的話', line('要送的話'), line('Ask Codex to do anything')];
  const r = await submitChat('要送的話', { read: async () => shots[Math.min(n++, 3)], put: async () => { }, enter: async () => { entered++; }, sleep: async () => { }, waiting: () => false });
  assert.deepEqual([r.ok, entered], [true, 1]);
});

for (const [name, frame] of [
  ['Claude', (sign, t) => `❯ 前面講過的話\n\n${'─'.repeat(40)}\n${sign} ${t}\n${'─'.repeat(40)}\n  ? for shortcuts`],
  ['Codex', (sign, t) => `› 前面講過的話\n\n${sign} ${t}\n\n  ? for shortcuts`]
]) test(name + '：「!」開頭的句子，提示符號會換成「!」，照常送出；別人的「!」草稿不能接下去', async () => {
  const go = async (empty, filled) => {
    let put = 0, entered = 0;
    const r = await submitChat('!ls -la', { read: async () => put && !entered ? filled : empty, put: async () => { put++; }, enter: async () => { entered++; }, sleep: async () => { }, waiting: () => false });
    return [!!r.ok, put, entered];
  };
  const blank = name === 'Claude' ? frame('❯', '') : frame('›', 'Ask Codex to do anything');
  assert.deepEqual(await go(blank, frame('!', 'ls -la')), [true, 1, 1]);
  assert.deepEqual(await go(frame('!', 'rm'), frame('!', 'rm!ls -la')), [false, 0, 0]);
});

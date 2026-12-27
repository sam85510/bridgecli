import {test} from 'node:test';
import assert from 'node:assert/strict';
import {WAIT_RE,submitChat,waitingNow} from '../lib/chat-input.mjs';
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
test('自己寫的分隔線、多行裡有選單樣子的字：不會被當成框線或選單',async()=>{
  const text='上面\n────────────\n1. Yes\n下面 (y/n)';
  assert.deepEqual(await say(text,[box(''),box(text.replaceAll('\n','\n  ')),box('')]),['ok',1]);
});
test('貼完就按：長文收成記號、比框高、認不出輸入框的畫面，都只按一次',async()=>{
  const long=Array.from({length:40},(_,i)=>`第 ${i+1} 行`).join('\n');
  for(const shown of ['[Pasted text #1 +39 lines]','[Pasted Content 300 chars]','第 39 行\n  第 40 行']) assert.deepEqual(await say(long,[box(''),box(shown),box('')]),['ok',1],shown);
  assert.deepEqual(await say('嗨',['沒看過的介面\n$ ','沒看過的介面\n$ 嗨','沒看過的介面\n$ ']),['ok',1]);
});
test('按了 Enter 整句還在框裡：多看兩次，一直都在才說不明；不補按、不重貼',async()=>{
  const text='第一行\n第二行', stay=box('第一行\n  第二行');
  assert.deepEqual(await say(text,[box(''),stay,stay,box('')]),['ok',1]);
  assert.deepEqual(await say(text,[box(''),stay,stay,stay,stay]),['uncertain',1]);
});
test('貼完讀不到畫面，恢復後多行的整句還在：照按一次；框裡多了別的字就不按',async()=>{
  for(const [shown,want] of [['第一行\n  第二行',['ok',1]],['草稿第一行\n  第二行',['uncertain',0]]]) {
    let n=0,enter=0;
    const r=await submitChat('第一行\n第二行',{read:async()=>{n++;if(n===2)throw Error('busy');return n>2&&!enter?box(shown):box('');},waiting:waitingNow,put(){},enter:()=>enter++,sleep:async()=>{}});
    assert.deepEqual([Object.keys(r)[0],enter],want);
  }
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {bare,hasDraft,submitChat} from '../lib/chat-input.mjs';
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

// ---------- 真的 CLI 畫面（tests/real-boxes.json：只留輸入框，狀態列已換掉）----------
const REAL = JSON.parse(fs.readFileSync(new URL('./real-boxes.json', import.meta.url), 'utf8'));
const full = x => '\n'.repeat(x.above) + x.screen + '\n'.repeat(Math.max(0, x.rows - x.above - x.screen.split('\n').length)); // 補回框以外的空行，框佔畫面多高要一樣
const press = async (text, blank, filled) => {
  let put = 0, enter = 0;
  const r = await submitChat(text, { read: async () => put && !enter ? filled : blank, waiting: waitingNow, put: () => put++, enter: () => enter++, sleep: async () => { } });
  return { put, enter, ok: !!r.ok };
};
for (const [cli, sizes] of Object.entries(REAL.boxes)) for (const [size, shots] of Object.entries(sizes)) test(`真的 ${cli} ${REAL.versions[cli]} 畫面 ${size}：整句是我們的就按一次 Enter，混了別的字就不按，空框不算有草稿`, async () => {
  const blank = full(shots.empty);
  assert.equal(hasDraft(blank), false, '灰色提示不是草稿');
  for (const [name, shot] of Object.entries(shots)) {
    if (name === 'empty') continue;
    const text = REAL.texts[name], screen = full(shot);
    assert.equal(hasDraft(screen), true, name + '：框裡有字');
    if (Array.isArray(text)) { // 先有草稿、再貼一句
      assert.deepEqual(await press(text[1].trim(), blank, screen), { put: 1, enter: 0, ok: false }, name);
      continue;
    }
    assert.deepEqual(await press(text.trim(), blank, screen), { put: 1, enter: 1, ok: true }, name);
    assert.deepEqual(await press(text.trim(), screen, screen), { put: 0, enter: 0, ok: false }, name + '：框裡本來就有字，不貼');
    if (!/\[Pasted (text|Content)/.test(shot.screen)) assert.equal((await press(text.trim() + '還有', blank, screen)).enter, 0, name + '：少了最後兩個字');
    // 框還沒高到要捲動，就一定看得到整句：前面多了、少了都不按
    const high = shot.screen.split('\n').slice(1).findIndex(l => /^─/.test(bare(l)));
    if (!/\[Pasted (text|Content)/.test(shot.screen) && high < shot.rows / 2) assert.equal((await press('還有' + text.trim(), blank, screen)).enter, 0, name + '：少了最前面兩個字');
  }
});

// ---------- 外審找到的反例 ----------
const claude = body => `${edge}\n❯\xa0${body}\n${edge}\n  ⏵⏵ bypass permissions on`, GREY = '\x1b[38;5;240m', PLAIN = '\x1b[39m';
const oldCodex = body => `› 上一句\n\n• 好了\n\n› ${body}\n${edge}\n  GPT-6.3 high · Context 90% left\n  ? for shortcuts`; // 0.177：只有下面一條線
test('框裡只有「|」、第一行空白第二行有草稿、沒框線的第二行有草稿：都不貼', async () => {
  for (const s of [claude('|'), claude('\n  草稿'), '好了\n\n› \n  草稿\n\n  ? for shortcuts', oldCodex('\n  草稿')]) assert.deepEqual(await press('乙', s, s), { put: 0, enter: 0, ok: false }, s);
});
test('貼完看到「|乙」、別的草稿在第二行：不按 Enter', async () => {
  assert.equal((await press('乙', claude(''), claude('|乙'))).enter, 0);
  assert.equal((await press('乙', '› Ask Codex to do anything\n\n  ? for shortcuts', '› 乙\n  草稿\n\n  ? for shortcuts')).enter, 0);
});
test('長句只畫出一段：不按 Enter', async () => {
  const say = '甲'.repeat(250), part = '甲'.repeat(80) + '\n  ' + '甲'.repeat(78) + '\n  ' + '甲'.repeat(42);
  for (const face of [claude, oldCodex]) assert.equal((await press(say, face(GREY + 'Ask' + PLAIN).replace('Ask', face === claude ? 'Try "x"' : 'Ask Codex to do anything'), face(part))).enter, 0);
});
test('引用「> 」換行、折疊記號自己折行、整句就是 Try "example"：照按一次', async () => {
  const blank = claude(GREY + 'Try "fix lint errors"' + PLAIN);
  for (const [text, body] of [['一\n> 二', '一\n  > 二'], ['Try "example"', 'Try "example"'], [Array(11).fill('長').join('\n'), '[Pasted text #2\n  +10 lines]']])
    for (const [face, none] of [[claude, blank], [oldCodex, oldCodex('Ask Codex to do anything')]]) assert.deepEqual(await press(text, none, face(body)), { put: 1, enter: 1, ok: true }, text);
});
test('建議句用 256 色、紅綠藍灰、游標蓋住第一個字：都不算草稿；有顏色的指令名稱算人打的', () => {
  for (const g of ['\x1b[38;5;245m', '\x1b[38;5;240m', '\x1b[38;2;128;128;128m', '\x1b[90m', '\x1b[2m']) {
    assert.equal(hasDraft(claude(g + '接著跑測試\x1b[0m')), false, JSON.stringify(g));
    assert.equal(hasDraft(claude('\x1b[7m接\x1b[27m' + g + '著跑測試\x1b[0m')), false, JSON.stringify(g));
  }
  assert.equal(hasDraft(claude('\x1b[38;5;63m/help\x1b[39m')), true);
  assert.equal(hasDraft(claude('草稿\x1b[38;5;240m 建議\x1b[39m')), true);
});
test('折疊記號的行數、字數跟我們的不一樣，或有兩個：是別人貼的，不按', async () => {
  const blank = claude(''), text = Array(50).fill('字').join('\n');
  for (const body of ['[Pasted text #1 +3 lines]', '[Pasted Content 9000 chars]', '[Pasted text #1 +3 lines][Pasted text #2 +49 lines]']) assert.equal((await press(text, blank, claude(body))).enter, 0, body);
  assert.equal((await press(text, blank, claude('[Pasted text #1 +49 lines]'))).enter, 1);
});
test('自己寫的分隔線、多行裡有選單樣子的字：不會被當成框線或選單', async () => {
  const text = '上面\n────────────\n1. Yes\n下面 (y/n)', body = text.replaceAll('\n', '\n  ');
  assert.deepEqual(await press(text, claude(''), claude(body)), { put: 1, enter: 1, ok: true });
});
test('貼完讀不到畫面，恢復後多行的整句還在：照按一次', async () => {
  let n = 0, enter = 0; const text = '第一行\n第二行';
  const r = await submitChat(text, { read: async () => { n++; if (n === 2) throw Error('busy'); return n > 2 && !enter ? claude('第一行\n  第二行') : claude(''); }, waiting: waitingNow, put() { }, enter: () => enter++, sleep: async () => { } });
  assert.deepEqual([!!r.ok, enter], [true, 1]);
});
test('沒有框線的舊版面：我們自己的字有空行、或某一行剛好像狀態列，照按一次', async () => {
  for (const text of ['第一段\n\n第二段', '比較這兩個\nGPT-6 和別家\n哪個好', '看\n? for shortcuts 是什麼意思']) for (const foot of ['\n\n  ? for shortcuts', '\n' + edge + '\n  GPT-6.3 high · Context 90% left', '\n\n  沒看過的狀態列'])
    assert.deepEqual(await press(text, '› Ask Codex to do anything' + foot, '› ' + text.replaceAll('\n', '\n  ') + foot), { put: 1, enter: 1, ok: true }, text + foot);
});

// ---------- Gemini：空框提示跟著配色主題換顏色，跟下面狀態列同一個顏色 ----------
const gem = (body, foot = `\x1b[38;5;66m? for shortcuts\x1b[39m      \x1b[38;5;166mauto\x1b[38;5;66m · model`, mark = '\x1b[38;5;32m') => `\x1b[38;5;254m${edge}\n${mark}>\x1b[39m ${body}\n\x1b[38;5;254m${edge}\n${foot}`;
const AUTO = 'Auto mode: edits & safe commands auto-approved (shift+tab to cycle)';
test('Gemini 空框提示：換別的配色、換沒看過的句子，只要跟狀態列同色就不算草稿', () => {
  for (const ink of ['38;5;66', '38;5;108', '38;2;90;140;200', '36']) {
    const foot = `\x1b[${ink}m? for shortcuts\x1b[39m`;
    for (const words of [AUTO, 'A hint nobody has seen yet']) assert.equal(hasDraft(gem(`\x1b[${ink}m${words}`, foot)), false, ink + words);
  }
});
test('Gemini 空框提示：顏色看不出來時認句子，太窄被截短的也認', () => {
  for (const words of [AUTO, 'Auto mode: edits & safe commands auto-a...', 'Plan mode: research & plan only (shift+tab to cycle)', 'Accept-edits mode: file edits auto-approved (shift+tab to cycle)', 'Best-of-N mode: parallel arms, /model to pick models (shift+tab to cycle)'])
    assert.equal(hasDraft(gem(words, '? for shortcuts')), false, words);
});
test('Gemini 有顏色但跟誰都對不上：拿不準，貼之前照送；貼完不是整句就不按', async () => {
  const odd = gem('\x1b[38;5;200mSomething new');
  assert.equal(hasDraft(odd), false);
  assert.deepEqual(await press('乙', odd, gem('\x1b[38;5;200mSomething new\x1b[39m乙')), { put: 1, enter: 0, ok: false });
});
test('Gemini 人打的字：預設色、CLI 自己上色的指令、跟狀態列同色的 / 和 @，都算草稿', () => {
  for (const body of ['草稿', 'Auto mode: 這樣改好嗎', '\x1b[38;5;32m/help\x1b[39m', '\x1b[38;5;66m/help\x1b[39m', '\x1b[38;5;66m@README.md\x1b[39m', '\x1b[38;5;66m甲\x1b[39m 乙', '!ls'])
    assert.equal(hasDraft(gem(body)), true, body);
});
test('Gemini 的配色剛好讓打的字跟狀態列同色：貼完看到整句照按', async () => {
  const say = '\x1b[38;5;66m要送的話';
  assert.deepEqual(await press('要送的話', gem('\x1b[38;5;66m' + AUTO), gem(say)), { put: 1, enter: 1, ok: true });
  assert.deepEqual(await press('要送的話', gem('\x1b[38;5;66m' + AUTO), gem('\x1b[38;5;66m草稿要送的話')), { put: 1, enter: 0, ok: false });
});

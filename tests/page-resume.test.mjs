// 手機收掉背景頁面後切回來會整頁重載：連上前先看得到上次的清單和對話，也能打字
import test from 'node:test'; import assert from 'node:assert/strict'; import { launchChrome } from './lib/cdp.mjs'; import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
const sleep = ms => new Promise(r => setTimeout(r, ms)); let B; test.before(async () => { B = await launchChrome(); }); test.after(async () => { await B?.close(); });
const slow = st => { for (const k of ['/api/list', '/api/msgs', '/api/caps', '/api/send']) st.delay[k] = 6000; }, fast = st => { for (const k of Object.keys(st.delay)) delete st.delay[k]; };
const start = async () => { const st = defaultState(), api = await startFakeApi(st), p = await B.newPage({ width: 390, height: 844, mobile: true }); await p.goto(api.url); await p.waitFor(`document.querySelectorAll('#items .item').length>0`); await sleep(300); return { st, api, p, end: async () => { await p.close(); await api.close(); } }; };
test('重載後連上前：先看到上次的對話、可以打字送出，連上後補送', async () => {
  const { st, api, p, end } = await start(); await p.eval(`openChat(LIST.find(x=>x.canType).key);0`); await p.waitFor(`!!lastSig&&document.querySelectorAll('#msgs .bub').length>0`); const was = await p.eval(`document.querySelectorAll('#msgs .bub').length`);
  await p.eval(`snapSave()`); slow(st); await p.goto(api.url); await sleep(900);
  const r = await p.eval(`({n:LIST.length,chat:app.classList.contains('chatting'),bub:document.querySelectorAll('#msgs .bub').length,ready:localReady,wait:document.querySelector('#wait').hidden})`);
  assert.ok(r.n > 0); assert.equal(r.chat, true); assert.ok(r.bub > 0 && r.bub <= was); assert.equal(r.ready, false, '這時真的還沒連上'); assert.equal(r.wait, true, '不拿舊的核准題出來');
  await p.eval(`input.value='補送看看';input.dispatchEvent(new Event('input',{bubbles:true}));sendMsg();0`); assert.equal(await p.eval(`localRows().length`), 1); fast(st);
  await p.waitFor(`localRows().length===0`, { what: '連上後補送出去', timeout: 15000 }); assert.deepEqual(p.errors, []); await end();
});
test('重載前停在清單：連上前清單在、點得進對話；登入失效時那份會清掉', async () => {
  const { st, api, p, end } = await start(); await p.eval(`snapSave()`); slow(st); await p.goto(api.url); await sleep(700);
  assert.equal(await p.eval(`app.classList.contains('chatting')`), false); assert.ok(await p.eval(`document.querySelectorAll('#items .item').length`) > 0);
  await p.eval(`document.querySelector('#items .item').click()`); await sleep(300); assert.equal(await p.eval(`app.classList.contains('chatting')`), true);
  await p.eval(`showLogin(true)`); assert.equal(await p.eval(`localStorage.getItem('bsnap')`), null); await end();
});
test('離開超過 10 分鐘（12 小時內）回來，連上前一樣先看得到剛才的對話；再切走也不會變新', async () => {
  const { st, api, p, end } = await start(); await p.eval(`openChat(LIST[0].key)`); await p.waitFor(`document.querySelectorAll('#msgs .bub').length > 0`); const said = await p.eval(`document.querySelector('#msgs').innerText`);
  const at = Date.now() - 3 * 3600e3; await p.eval(`(() => { SNAPAT = ${at}; const c = recentChats.get(CUR.key); c.at = ${at}; snapSave(); const v = localStorage.getItem('bsnap'); addEventListener('pagehide', () => localStorage.setItem('bsnap', v)); })()`);
  slow(st); await p.goto(api.url); await p.waitFor(`document.querySelectorAll('#msgs .bub').length > 0`, { ms: 3000, what: '先顯示剛才的對話' }); assert.equal(await p.eval(`capsReady`), false); assert.ok(said.includes((await p.eval(`document.querySelector('#msgs .bub').innerText`)).trim().slice(0, 6)));
  await p.eval(`snapSave()`); assert.deepEqual(await p.eval(`(() => { const j = JSON.parse(localStorage.getItem('bsnap')); return [j.at, j.iat]; })()`), [at, at]); assert.deepEqual(p.errors, []); await end();
});
test('太久沒開、資料壞掉就不用那份；選好的篩選不會因為還沒連上就被改掉', async () => {
  const { st, api, p, end } = await start(); await p.eval(`snapSave()`); slow(st);
  const put = v => p.eval(`LIST = []; localStorage.setItem('bsnap', ${JSON.stringify(v)}); 0`); // 清單先清空，離開頁面時才不會又存一份蓋掉
  const good = await p.eval(`localStorage.getItem('bsnap')`); await put(JSON.stringify({ ...JSON.parse(good), at: Date.now() - 13 * 3600e3 }));
  await p.goto(api.url); await sleep(700); assert.equal(await p.eval(`LIST.length`), 0, '超過 12 小時不用');
  await put('{壞掉'); await p.goto(api.url); await sleep(700); assert.equal(await p.eval(`LIST.length`), 0); assert.deepEqual(p.errors, []);
  fast(st); await p.goto(api.url); await p.waitFor(`capsReady && LIST.length > 0`); await p.eval(`localStorage.setItem('bf', 'claude'); snapSave(); 0`); slow(st); await p.goto(api.url); await sleep(700);
  assert.ok(await p.eval(`LIST.length`) > 0); assert.equal(await p.eval(`localStorage.getItem('bf')`), 'claude'); await end();
});
test('清單空了就不留舊的；還沒連上又切走不會讓舊的變新；太大只留清單；存不下時草稿優先；登入失效收掉圖片和復原條', async () => {
  const { st, api, p, end } = await start(); await p.eval(`snapSave()`); const at = await p.eval(`JSON.parse(localStorage.getItem('bsnap')).at`);
  await p.eval(`SNAPAT = Date.now() - 11 * 3600e3; snapSave()`); assert.ok(Date.now() - await p.eval(`JSON.parse(localStorage.getItem('bsnap')).at`) > 10 * 3600e3, '不續期'); assert.ok(at);
  await p.eval(`(() => { const k = LIST[0].key; CUR = LIST[0]; recentChats.set(k, { items: [{ r: 'ai', t: 'x'.repeat(7e5) }], at: Date.now() }); snapSave(); CUR = null; })()`);
  assert.deepEqual(await p.eval(`(() => { const j = JSON.parse(localStorage.getItem('bsnap')); return [j.list.length > 0, j.items]; })()`), [true, null]);
  assert.deepEqual(await p.eval(`(() => { const f = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'bdrafts' && localStorage.getItem('bsnap')) throw Error('滿了'); return f.call(this, k, v); }; draftPut('甲', { t: '打到一半', a: [] }); Storage.prototype.setItem = f; return [JSON.parse(localStorage.getItem('bdrafts'))['甲'].t, localStorage.getItem('bsnap')]; })()`), ['打到一半', null]);
  assert.deepEqual(await p.eval(`(() => { const f = Storage.prototype.setItem; DRAFTS = {}; draftPut('舊', { t: '草稿', a: [] }); Storage.prototype.setItem = function (k, v) { if (k === 'bdrafts') throw Error('滿了'); return f.call(this, k, v); }; carryDraft('舊', '新'); const a = DRAFTS['舊']?.t; Storage.prototype.setItem = f; carryDraft('舊', '新'); const s = JSON.parse(localStorage.getItem('bdrafts')); return [a, s['新'].t, '舊' in s]; })()`), ['草稿', '草稿', false], '換家搬草稿：存不下就留舊的');
  await p.eval(`(() => { const k = LIST[0].key; CUR = LIST[0]; recentChats.set(k, { items: [{ r: 'ai', t: '舊訊息' }], at: Date.now() - 13 * 3600e3 }); snapSave(); CUR = null; })()`); assert.equal(await p.eval(`JSON.parse(localStorage.getItem('bsnap')).items`), null, '訊息自己也有期限');
  await p.eval(`QC.ms = 60000; qcClose([LIST[0]]); $('#mediaView').hidden = false; showLogin(true)`); await p.waitFor(`$('#mediaView').hidden`); assert.equal(await p.eval(`$('#qcBar').hidden && !QC.pend`), true); await p.eval(`$('#login').hidden = true`);
  await p.eval(`snapSave()`); const keep = st.list; st.list = []; await p.eval(`refresh()`); assert.equal(await p.eval(`localStorage.getItem('bsnap')`), null); st.list = keep; assert.deepEqual(p.errors, []); await end();
});

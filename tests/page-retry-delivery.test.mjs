// 網頁這一半：按送出後斷線、切對話、重新整理、取消，每句最多送一次，也不會不見
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './lib/cdp.mjs';
import { defaultState, startFakeApi, KEY } from './lib/fakeapi.mjs';
import { sleep } from './lib/instance.mjs';

const OTHER = 'T:33333333-2222-3333-4444-555555555555';
let chrome;
before(async () => { chrome = await launchChrome(); });
after(async () => { await chrome?.close(); });

// 假主機：照編號去重，記下真的做了哪幾句。before＝沒到主機就斷；after＝主機收了、回應沒回來
async function open(st = defaultState(), width = 390) {
  st.list.push({ ...st.list[0], key: OTHER, title: '另一個對話' });
  const done = [], calls = [], seen = new Set();
  st.onSend ||= b => { calls.push(b); if (!seen.has(b.clientId)) { seen.add(b.clientId); done.push(b.text); } return { queued: b.clientId }; };
  const api = await startFakeApi(st), page = await chrome.newPage({ width, mobile: width < 600 });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const real = window.fetch.bind(window);
    window.fetch = async (url, o) => {
      if (url === '/api/send' && window.cut) {
        if (window.cut === 'before') throw new TypeError('Failed to fetch');
        window.cut = ''; await real(url, o); throw new TypeError('Failed to fetch');
      }
      return real(url, o);
    };
    window.say = t => { input.value = t; input.dispatchEvent(new Event('input')); sendMsg(); return input.value; };
    window.bubbles = t => [...document.querySelectorAll('#msgs .bub.me')].filter(b => b.textContent.includes(t)).length;
    window.idle = () => typeof localRows === 'function' ? !localRows().length && !inFlight.size : !sending; // 舊網頁沒有待送紀錄，看它自己的旗標
    window.alert = m => { throw Error('不該跳警告框：' + m); };` });
  try {
    await page.goto(api.url);
    await page.waitFor("(typeof localReady === 'undefined' || localReady) && LIST.length >= 2");
    await page.eval(`openChat(${JSON.stringify(KEY)})`); await page.waitFor('!!lastSig');
  } catch (e) { await page.close(); await api.close(); throw e; }
  return { st, api, page, done, calls, close: async () => { await page.eval('localStorage.clear()').catch(() => {}); await page.close(); await api.close(); } };
}

for (const width of [390, 1440]) test(width + '：到主機前斷線 → 字留在畫面上、重新整理還在、連上後照順序各送一次', async () => {
  const x = await open(defaultState(), width);
  try {
    assert.equal(await x.page.eval("cut = 'before'; say('第一句')"), '', '按送出馬上清空輸入框');
    await x.page.eval("say('第二句')");
    await x.page.waitFor("localRows().length === 2 && !inFlight.size && bubbles('第一句') === 1 && bubbles('第二句') === 1");
    assert.deepEqual(x.done, []);
    await x.page.waitFor("/還沒確認送到/.test(document.querySelector('.localbox').textContent)", { timeout: 8000 });
    assert.ok(await x.page.eval('document.documentElement.scrollWidth <= innerWidth'), '不能撐出橫向捲動');
    await x.page.goto(x.api.url + '?again');
    await x.page.waitFor('localReady && !localRows().length && !inFlight.size', { timeout: 15000 });
    assert.deepEqual(x.done, ['第一句', '第二句']);
    assert.deepEqual(x.page.errors, []);
  } finally { await x.close(); }
});
test('主機收到後斷線 → 自動用同一個編號重送，主機只做一次，人不用重按', async () => {
  const x = await open();
  try {
    await x.page.eval("cut = 'after'; say('只送一次')");
    await x.page.waitFor('idle()', { timeout: 15000 });
    assert.deepEqual(x.done, ['只送一次']);
    assert.equal(x.calls.length, 2);
    assert.equal(x.calls[0].clientId, x.calls[1].clientId);
    assert.deepEqual(x.page.errors, []);
  } finally { await x.close(); }
});
test('斷線時取消其中一句、切到別的對話：取消的不送，其他送回原本的對話，草稿不受影響', async () => {
  const x = await open();
  try {
    await x.page.eval("cut = 'before'; say('甲'); say('乙'); say('丙'); 0");
    await x.page.waitFor("localRows().length === 3 && document.querySelectorAll('[data-drop]').length === 3", { timeout: 8000 });
    await x.page.eval("document.querySelectorAll('[data-drop]')[1].click(); 0");
    await x.page.eval(`openChat(${JSON.stringify(OTHER)})`);
    await x.page.eval("input.value = '另一格的草稿'; input.dispatchEvent(new Event('input')); 0");
    assert.equal(await x.page.eval("bubbles('甲')"), 0, '別的對話看不到');
    await x.page.eval("cut = ''; window.dispatchEvent(new Event('online')); 0");
    await x.page.waitFor('!localRows().length && !inFlight.size', { timeout: 15000 });
    assert.deepEqual(x.done, ['甲', '丙']);
    assert.ok(x.calls.every(c => c.key === KEY));
    assert.equal(await x.page.eval('input.value'), '另一格的草稿');
    assert.deepEqual(x.page.errors, []);
  } finally { await x.close(); }
});
test('對話已經關了：字放回輸入框，不會一直重送', async () => {
  const st = defaultState(); st.onSend = () => ({ error: '這個對話不能從這裡打字' });
  const x = await open(st);
  try {
    await x.page.eval("say('要留著的字')");
    await x.page.waitFor("!localRows().length && input.value === '要留著的字'");
    await sleep(2000);
    assert.equal(st.calls.filter(c => c.path === '/api/send').length, 1);
  } finally { await x.close(); }
});
test('指令斷線太久才連上：先停住問人，按重試才送', async () => {
  const x = await open();
  try {
    await x.page.eval("cut = 'before'; say('/compact')");
    await x.page.waitFor('localRows().length === 1 && !inFlight.size');
    await x.page.eval("(() => { const m = localRows()[0]; m.at -= 60000; localSave(m); cut = ''; reconnect(true); })()");
    await sleep(1800);
    assert.deepEqual(x.done, []);
    await x.page.eval("document.querySelector('[data-retry]').click(); 0");
    await x.page.waitFor('!localRows().length');
    assert.deepEqual(x.done, ['/compact']);
  } finally { await x.close(); }
});
test('兩句開頭一樣：前一句出現在紀錄後，剛送的那句還在畫面上', async () => {
  const st = defaultState(); st.onSend = () => ({ ok: true }); // 主機沒給編號的回法（舊主機）
  const x = await open(st), head = '這是一段超過六十個字、而且兩句完全相同的開頭，用來確認剛送出去的那一句，不會因為前面那句已經出現在紀錄裡就跟著從畫面上消失不見，';
  try {
    await x.page.eval(`say(${JSON.stringify(head + '甲')})`); await x.page.waitFor('idle()');
    st.items = [...st.items, { r: 'me', t: head + '甲', ts: new Date().toISOString() }];
    await x.page.eval('loadMsgs(false)'); await sleep(300);
    await x.page.eval(`say(${JSON.stringify(head + '乙')})`); await x.page.waitFor('idle()');
    await x.page.eval('loadMsgs(false)'); await sleep(300);
    assert.equal(await x.page.eval(`bubbles(${JSON.stringify(head + '甲')})`), 1);
    assert.equal(await x.page.eval(`bubbles(${JSON.stringify(head + '乙')})`), 1, '剛送的那句不能消失');
  } finally { await x.close(); }
});
test('不確定有沒有送到：清楚標出來、不放回輸入框，按「知道了」才收掉', async () => {
  const st = defaultState(), id = 'a'.repeat(32);
  st.msgsBy[KEY] = { qdone: [{ id, how: 'sent', uncertain: true }], receipts: [{ id, text: '不明的那句', at: Date.now(), uncertain: true }] };
  const x = await open(st);
  try {
    await x.page.waitFor("bubbles('不明的那句') === 1 && /不確定有沒有送到/.test(document.querySelector('#msgs').textContent)");
    assert.equal(await x.page.eval('input.value'), '');
    st.msgsBy[KEY].receipts = [];
    await x.page.eval("document.querySelector('[data-seen]').click(); 0");
    await x.page.waitFor("bubbles('不明的那句') === 0");
    assert.deepEqual(st.calls.find(c => c.path === '/api/unqueue')?.body, { key: KEY, id, seen: true });
  } finally { await x.close(); }
});
test('Codex 剛開好時換成正式編號：斷線時按的那句跟著留在畫面上，連上後只送一次', async () => {
  const st = defaultState(); st.list[0].startKey = 'T:new-321';
  const x = await open(st);
  try {
    await x.page.eval("cut = 'before'; localSave({ key: 'T:new-321', id: 'b'.repeat(32), text: '換編號前按的', at: Date.now(), order: 1, before: [] }); localPaint()");
    assert.equal(await x.page.eval("bubbles('換編號前按的')"), 1);
    await x.page.eval("cut = ''; reconnect(true)");
    await x.page.waitFor('!localRows().length && !inFlight.size');
    assert.deepEqual(x.done, ['換編號前按的']);
    assert.equal(x.calls[0].key, 'T:new-321', '用原本的編號送，主機才認得出收過沒有');
    assert.deepEqual(x.page.errors, []);
  } finally { await x.close(); }
});

// ---------- 舊主機不認得編號：送過、沒等到回覆，就停下來請人核對，不自己再送 ----------
const oldHost = () => { const st = defaultState(); delete st.caps.sendIds; st.did = []; st.onSend = b => { st.did.push(b.text); return { ok: true }; }; return st; };
test('舊主機：收到了但回覆斷線 → 停住請人核對，重新整理、重新連線都不再送', async () => {
  const st = oldHost(), x = await open(st);
  try {
    await x.page.eval("cut = 'after'; say('舊主機只送一次')"); await sleep(5000);
    assert.deepEqual(st.did, ['舊主機只送一次'], '沒等到回覆，不能自己再送');
    await x.page.waitFor("!inFlight.size && /不確定有沒有送到/.test(document.querySelector('#msgs').textContent)", { timeout: 8000 });
    await x.page.eval("reconnect(true)"); await sleep(4000);
    await x.page.goto(x.api.url + '?again'); await x.page.waitFor('localReady'); await sleep(3000);
    assert.deepEqual(st.did, ['舊主機只送一次']);
    await x.page.eval(`openChat(${JSON.stringify(KEY)})`);
    await x.page.waitFor("bubbles('舊主機只送一次') === 1 && document.querySelector('.localbox [data-drop]')");
    await x.page.eval("document.querySelector('.localbox [data-drop]').click(); 0");
    await x.page.waitFor('!localRows().length');
    assert.deepEqual(st.did, ['舊主機只送一次']);
    assert.equal(st.calls.filter(c => c.path === '/api/unqueue').length, 0, '舊主機不認得這個編號，問了也是白問');
  } finally { await x.close(); }
});
test('舊主機：平常照送；還沒送過的斷線後照樣自動送一次；兩個分頁開著也只送一次', async () => {
  const st = oldHost(), x = await open(st);
  const two = await chrome.newPage({ width: 390, mobile: true });
  try {
    await two.goto(x.api.url); await two.waitFor('localReady');
    await x.page.eval("say('平常一句')"); await x.page.waitFor('idle()');
    // 連主機都連不到：確定沒送過
    await x.page.eval("(() => { const f = window.fetch; window.fetch = (u, o) => window.gone ? Promise.reject(new TypeError('Failed to fetch')) : f(u, o); window.gone = true; })(); say('斷線時打的')");
    await sleep(2500);
    assert.deepEqual(st.did, ['平常一句']);
    await x.page.eval('gone = false; reconnect(true)');
    await x.page.waitFor('idle()', { timeout: 15000 });
    await sleep(2500);
    assert.deepEqual(st.did, ['平常一句', '斷線時打的']);
  } finally { await two.close(); await x.close(); }
});
test('主機中途換回舊版：之前送過的不再送，停下來請人核對', async () => {
  const st = defaultState(), did = []; st.onSend = b => { did.push(b.text); return { queued: b.clientId }; };
  const x = await open(st);
  try {
    st.now = () => Date.now();
    await x.page.eval("cut = 'after'; say('換版前送的')");
    delete st.caps.sendIds; await sleep(4000);
    assert.deepEqual(did, ['換版前送的']);
    await x.page.waitFor("!inFlight.size && /不確定有沒有送到/.test(document.querySelector('#msgs').textContent)", { timeout: 8000 });
    await sleep(2500);
    assert.deepEqual(did, ['換版前送的']);
  } finally { await x.close(); }
});

// ---------- 取消要存得進去 ----------
const FULL = `(() => { let n = 1 << 20, i = 0; while (n) { try { localStorage.setItem('fill' + i++, 'x'.repeat(n)); } catch { n >>= 1; } } })()`; // 真的塞到一個字都放不下
test('手機存滿了才按取消：重新整理、別的分頁都不會把原文送出去', async () => {
  const x = await open(); let two;
  try {
    await x.page.eval("cut = 'before'; say('擋在前面'); say('要取消的')");
    await x.page.waitFor("localRows().length === 2 && !inFlight.size && document.querySelectorAll('[data-drop]').length === 2", { timeout: 8000 });
    await x.page.eval(FULL);
    await x.page.eval("(() => { const m = localRows().find(m => m.text === '要取消的'); document.querySelector(`[data-drop=\"${m.id}\"]`).click(); })()");
    await sleep(300);
    assert.ok(await x.page.eval("localRows().filter(m => m.text === '要取消的' && !m.cancel).length === 0 && new Set(localRows().map(m => m.id)).size === localRows().length"), '同一句不能讀出兩筆');
    two = await chrome.newPage({ width: 390, mobile: true });
    await two.goto(x.api.url); await two.waitFor('localReady'); // 另一個分頁先連上
    await two.waitFor('!localRows().length && !inFlight.size', { timeout: 15000 });
    await x.page.goto(x.api.url + '?again'); await x.page.waitFor('localReady && !localRows().length && !inFlight.size', { timeout: 15000 });
    assert.deepEqual(x.done, ['擋在前面']);
  } finally { await two?.close(); await x.close(); }
});
test('送過、還沒等到回覆的那句，手機存滿了才取消：取消的紀錄重新整理後還在', async () => {
  const st = defaultState(), asked = []; st.onUnqueue = b => { asked.push(b.id); return { ok: true }; };
  const x = await open(st);
  try {
    await x.page.eval("cut = 'before'; say('甲')");
    await x.page.waitFor('localRows().length === 1 && !inFlight.size');
    await x.page.eval(FULL);
    const id = await x.page.eval("(() => { const real = window.fetch; window.fetch = (u, o) => /unqueue|send|caps/.test(u) ? Promise.reject(new TypeError('x')) : real(u, o); const m = localRows()[0]; document.querySelector('[data-drop]').click(); return m.id; })()");
    await sleep(300);
    await x.page.goto(x.api.url + '?again');
    await x.page.waitFor('localReady && !localRows().length && !inFlight.size', { timeout: 15000 });
    assert.deepEqual(x.done, []); assert.deepEqual(asked, [id]);
  } finally { await x.close(); }
});
test('取消真的存不進去：明講沒取消，不假裝取消了', async () => {
  const x = await open();
  try {
    await x.page.eval("cut = 'before'; say('取消不掉的')");
    await x.page.waitFor('localRows().length === 1 && !inFlight.size');
    await x.page.eval("Storage.prototype.setItem = Storage.prototype.removeItem = () => { throw new DOMException('壞了', 'QuotaExceededError'); }; document.querySelector('[data-drop]').click(); 0");
    await sleep(200);
    assert.match(await x.page.eval("document.querySelector('#toast').textContent"), /沒取消/);
    assert.ok(await x.page.eval("localRows().length === 1 && !localRows()[0].cancel && !/正在取消/.test(document.querySelector('.localbox').textContent)"));
  } finally { await x.close(); }
});

// ---------- 手機時鐘不準 ----------
test('手機時鐘往回調：主機早就忘了那個編號，也不會再做一次', async () => {
  const st = defaultState(), did = [], seen = new Set(), DAY = 86400e3; let host = Date.now();
  st.now = () => host;
  st.onSend = b => { // 跟真的主機一樣：記得的直接回收過；不記得、又是很久以前送過的，不做
    if (seen.has(b.clientId)) return { queued: b.clientId, duplicate: true };
    if (b.since !== undefined && !(host - b.since < 7 * DAY)) return { code: 410, error: '隔太久了，查不到這句有沒有送過' };
    seen.add(b.clientId); did.push(b.text); return { queued: b.clientId };
  };
  const x = await open(st);
  try {
    await x.page.eval("cut = 'after'; say('只能做一次')");
    await x.page.eval("(() => { const N = Date.now; Date.now = () => N() - 30 * 86400e3; })()");
    host += 9 * DAY; seen.clear(); await x.page.eval('reconnect(true); 0'); await sleep(4000); // 切回這頁、網路恢復時就會這樣重送
    assert.deepEqual(did, ['只能做一次']);
    await x.page.waitFor("!inFlight.size && /不確定有沒有送到/.test(document.querySelector('#msgs').textContent)", { timeout: 10000 });
    await sleep(2500);
    assert.deepEqual(did, ['只能做一次']);
  } finally { await x.close(); }
});

// ---------- 存在這台的話 ----------
test('設定裡看得到「待送的話」存在哪，按清除就從這台拿掉、不會送出', async () => {
  const st = defaultState(), asked = []; st.onUnqueue = b => { asked.push(b.id); return { ok: true }; };
  const x = await open(st);
  try {
    await x.page.eval("window.confirm = () => true; viewSheet(true); document.querySelector('#vNav [data-vsec=\"more\"]').click(); 0");
    assert.ok(await x.page.eval("document.querySelector('#localClear').disabled"));
    await x.page.eval("cut = 'before'; say('機密甲'); say('機密乙'); 0");
    await x.page.waitFor("localRows().length === 2 && !inFlight.size && !document.querySelector('#localClear').disabled");
    assert.match(await x.page.eval("document.querySelector('#localNote').textContent"), /這台裝置/);
    await x.page.eval("(() => { const real = window.fetch; window.fetch = (u, o) => window.gone ? Promise.reject(new TypeError('x')) : real(u, o); window.gone = true; document.querySelector('#localClear').click(); })()");
    assert.ok(!(await x.page.eval("JSON.stringify(localStorage)")).includes('機密'), '還沒連上，原文就要先拿掉');
    await x.page.eval("gone = false; cut = ''; reconnect(true); 0");
    await x.page.waitFor('!localRows().length && !inFlight.size', { timeout: 15000 });
    assert.deepEqual(x.done, []); assert.equal(asked.length, 2, '別的分頁可能送過，兩句都請主機取消');
  } finally { await x.close(); }
});
test('輸入框裡有別人的字：說清楚在等什麼', async () => {
  const st = defaultState(); st.msgsBy[KEY] = { queue: [{ id: 'q1', text: '在排隊的' }], draft: true };
  const x = await open(st);
  try { await x.page.waitFor("/輸入框裡有還沒送出的字/.test(document.querySelector('#msgs .qnote')?.textContent || '')", { timeout: 6000 }); }
  finally { await x.close(); }
});

test('更新前就留在這台裝置的句子（沒有「送過」記號）：取消時照樣去請主機取消', async () => {
  const asked = [], st = { ...defaultState(), onUnqueue: b => { asked.push(b.id); return { ok: true }; } };
  const x = await open(st);
  try {
    const id = 'e'.repeat(32);
    await x.page.eval(`cut = 'before'; 0`);
    await x.page.eval(`localSave({ key: ${JSON.stringify(KEY)}, id: '${id}', text: '舊版留下的', at: Date.now(), order: 1, before: 0 }); localPaint(); 0`);
    await x.page.waitFor(`document.querySelector('[data-drop="${id}"]')`, { timeout: 8000 });
    await x.page.eval(`document.querySelector('[data-drop="${id}"]').click()`);
    await x.page.waitFor('!localRows().length && !inFlight.size', { timeout: 8000 });
    assert.deepEqual([asked, x.done], [[id], []]);
  } finally { await x.close(); }
});

// ---------- 兩個分頁對同一句：取消說了算，舊主機只能有一個分頁送 ----------
const NOSAVE = "Storage.prototype.setItem = () => { throw new DOMException('滿了', 'QuotaExceededError'); }";
test('甲頁記不下「送過」、乙頁取消：甲頁不能再自動送，主機那邊也取消', async () => {
  const st = defaultState(), did = [], asked = []; st.onSend = b => { did.push(b.text); return { queued: b.clientId }; }; st.onUnqueue = b => { asked.push(b.id); return { ok: true }; };
  const x = await open(st); let two;
  try {
    const id = await x.page.eval(`(() => { const f = window.fetch; window.fetch = (u, o) => window.gone && /send|unqueue/.test(u) ? Promise.reject(new TypeError('x')) : f(u, o); window.gone = true;
      const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (/"tried":1/.test(v)) throw new DOMException('滿了', 'QuotaExceededError'); return set.call(this, k, v); };
      say('甲頁送、乙頁取消'); return localRows()[0].id; })()`);
    await x.page.waitFor('localMem.size === 1 && !inFlight.size'); // 甲頁送出時斷線，「送過」只記在記憶體
    two = await chrome.newPage({ width: 390, mobile: true });
    await two.send('Page.addScriptToEvaluateOnNewDocument', { source: "const f0 = window.fetch; window.fetch = (u, o) => window.gone !== false && /send/.test(u) ? Promise.reject(new TypeError('x')) : f0(u, o);" });
    await two.goto(x.api.url); await two.waitFor('localReady && localRows().length === 1');
    await two.eval('localCancel(localRows()[0]); reconnect(true); 0');
    await x.page.eval('gone = false; reconnect(true); 0');
    await sleep(4000);
    assert.deepEqual(did, [], '乙頁取消了，甲頁不能再送');
    assert.ok(asked.includes(id), '甲頁可能送過，要請主機取消');
    assert.equal(await x.page.eval('localRows().length'), 0); assert.equal(await two.eval('localRows().length'), 0);
  } finally { await two?.close(); await x.close(); }
});
test('取消刪得掉、卻一筆都存不進去：明講只記在這一頁', async () => {
  const x = await open();
  try {
    await x.page.eval("cut = 'before'; say('存不了取消'); 0"); await x.page.waitFor('localRows().length === 1 && !inFlight.size');
    await x.page.eval("(() => { const f = window.fetch; window.fetch = (u, o) => /unqueue|send|caps/.test(u) ? Promise.reject(new TypeError('x')) : f(u, o); })(); " + NOSAVE + '; localCancel(localRows()[0]); 0');
    assert.match(await x.page.eval("document.querySelector('#toast').textContent"), /只記在這一頁/);
  } finally { await x.close(); }
});
for (const locks of [true, false]) test(`複製分頁配舊主機（${locks ? '有' : '沒有'}鎖功能）：同一句只送一次`, async () => {
  const st = oldHost(), x = await open(st), pages = [];
  try {
    st.delay['/api/caps'] = 300; st.delay['/api/send'] = 800;
    const row = JSON.stringify({ key: KEY, id: 'c'.repeat(32), text: '兩頁同一句', at: Date.now(), order: 1, page: 'same', tried: 0, before: [] });
    for (let i = 0; i < 2; i++) {
      const p = await chrome.newPage({ width: 390, mobile: true });
      await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `sessionStorage.setItem('bridge.page', 'same'); ${locks ? '' : "Object.defineProperty(navigator, 'locks', { value: undefined });"}` });
      await p.goto(x.api.url); await p.waitFor('localReady'); pages.push(p);
    }
    assert.equal(await pages[0].eval('!!navigator.locks'), locks);
    await pages[0].eval(`localStorage.setItem('bridge.pending.v1:${'c'.repeat(32)}', ${JSON.stringify(row)}); 0`);
    await Promise.all(pages.map(p => p.eval('reconnect(true); 0')));
    await sleep(4500);
    assert.deepEqual(st.did, ['兩頁同一句']);
    assert.equal(await pages[0].eval('localRows().length'), 0, '送到了就收掉');
  } finally { for (const p of pages) await p.close(); await x.close(); }
});
test('舊主機、手機又存滿：沒有辦法跟別的分頁協調，只有打這句的那一頁能送', async () => {
  const st = oldHost(), x = await open(st); let two;
  try {
    two = await chrome.newPage({ width: 390, mobile: true });
    const setup = "Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }); 0";
    await two.goto(x.api.url); await two.waitFor('localReady'); await two.eval(setup); await x.page.eval(setup);
    const cutOff = "window.real = window.fetch; window.fetch = () => Promise.reject(new TypeError('x')); 0"; await two.eval(cutOff); await x.page.eval(cutOff);
    await two.eval(`PAGE = ${JSON.stringify(await x.page.eval('PAGE'))}; 0`); // 複製出來的分頁
    await x.page.eval("say('存滿時的舊主機'); 0");
    await x.page.waitFor('localRows().length === 1 && !inFlight.size');
    await x.page.eval(NOSAVE); await two.eval(NOSAVE);
    await two.eval('window.fetch = real; reconnect(true); 0'); await sleep(2500);
    assert.deepEqual(st.did, [], '不是打這句的那一頁，先停住');
    await x.page.eval('window.fetch = real; reconnect(true); 0'); await sleep(4000);
    assert.deepEqual(st.did, ['存滿時的舊主機']);
  } finally { await two?.close(); await x.close(); }
});

// ---------- 上一版留下、沒記時間的 ----------
test('沒有記「送過」和時間的舊紀錄：只去查收據，查不到就請人核對，不自動重做', async () => {
  const st = defaultState(), did = [], seen = new Set(['d'.repeat(32)]);
  st.onSend = b => { if (seen.has(b.clientId)) return { queued: b.clientId, duplicate: true }; if (b.since !== undefined && !(Date.now() - b.since < 7 * 86400e3)) return { code: 410, error: '隔太久了，查不到這句有沒有送過' }; did.push(b.text); return { queued: b.clientId }; };
  const x = await open(st);
  try {
    await x.page.eval(`for (const [id, text] of [['${'d'.repeat(32)}', '主機記得的'], ['${'e'.repeat(32)}', '主機忘掉的']]) localSave({ key: ${JSON.stringify(KEY)}, id, text, at: Date.now() - 9 * 3600e3, order: id === '${'d'.repeat(32)}' ? 1 : 2, before: [] }); reconnect(true); 0`);
    await x.page.waitFor("!inFlight.size && localRows().length === 1 && /不確定有沒有送到/.test(document.querySelector('#msgs').textContent)", { timeout: 8000 });
    await sleep(2000);
    assert.deepEqual(did, []); assert.equal(await x.page.eval('localRows()[0].text'), '主機忘掉的');
  } finally { await x.close(); }
});

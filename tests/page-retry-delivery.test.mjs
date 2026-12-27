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

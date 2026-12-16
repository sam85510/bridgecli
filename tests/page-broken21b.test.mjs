// 測試報告「壞掉」第 4、7、8、15 題（網頁那一半）
// 4  連點「允許」：按一下就鎖住（第二下不送）；送的時候帶伺服器給的「這一題的指紋」
// 7、8 排隊的字不見了：伺服器記的是「送出」才寫「已送出」；不是送出（伺服器重開、對話被收掉）就把字放回輸入框
// 15 開新對話失敗：打的字放回「新增」的框；清單上不再多一條關不掉的同一個錯誤
// 真的 public/index.html＋假 API＋無頭 Chrome（電腦 1440）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState, KEY } from './lib/fakeapi.mjs';
import { sleep, prodCaps } from './lib/instance.mjs';

let B;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  B = await launchChrome();
});
after(async () => {
  await B?.close();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});
async function open(setup) {
  const st = defaultState();
  setup?.(st);
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: 1440, height: 900, mobile: false });
  await page.goto(api.url);
  await page.eval(`localStorage.removeItem('bdrafts')`);
  await page.waitFor(`!!document.querySelector('.item[data-key="${KEY}"]')`, { what: '清單出現對話' });
  return { api, page, async done() { await page.close(); await api.close(); } };
}
const MENU = '╭────╮\n│ Bash command\n│   rm -rf build\n│\n│ Do you want to proceed?\n│ ❯ 1. Yes\n│   2. No\n╰────╯';

test('第 4 題：「允許」連點兩下只送一次，而且帶著這一題的指紋', async () => {
  const { api, page, done } = await open(st => {
    st.msgsBy[KEY] = { wait: true };
    st.screen = { text: MENU, ask: 'sig-甲' };
    st.delay['/api/key'] = 400; // 網路慢
  });
  try {
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(`!!document.querySelector('#waitOpts button[data-k="1"]')`, { what: '出現「允許」按鈕' });
    await page.tap('#waitOpts button[data-k="1"]');
    await sleep(100);
    await page.tap('#waitOpts button[data-k="1"]');
    await sleep(1200);
    const keys = api.state.calls.filter(c => c.path === '/api/key');
    assert.equal(keys.length, 1, '只能送一次：' + JSON.stringify(keys.map(k => k.body)));
    assert.equal(keys[0].body.ask, 'sig-甲', '要帶指紋給伺服器比對');
    assert.equal(keys[0].body.key, KEY);
  } finally { await done(); }
});

test('第 4 題：伺服器說「問的已經換了」→ 跳一句說明、重讀選項、按鈕可以再按', async () => {
  const { api, page, done } = await open(st => {
    st.msgsBy[KEY] = { wait: true };
    st.screen = { text: MENU, ask: 'sig-甲' };
  });
  try {
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(`!!document.querySelector('#waitOpts button[data-k="1"]')`, { what: '出現按鈕' });
    const reads = () => api.state.calls.filter(c => c.path === '/api/screen').length;
    const r0 = reads();
    api.state.screen = { text: MENU.replace('rm -rf build', 'git push'), ask: 'sig-乙' };
    api.state.onKey = () => ({ code: 409, error: '它問的已經換成別的了，先看清楚再按', changed: true });
    await page.tap('#waitOpts button[data-k="1"]');
    await page.waitFor(`/換成別的/.test(document.body.innerText)`, { what: '跳出說明' });
    await sleep(500);
    assert.ok(reads() > r0, '要重讀它現在在問什麼');
    assert.equal(await page.eval(`document.querySelector('#waitOpts button[data-k="1"]').disabled`), false, '按鈕要能再按');
  } finally { await done(); }
});

test('第 7、8 題：排隊的字不見了、伺服器沒記成送出 → 字放回輸入框、跳一句說明，不寫「已送出」', async () => {
  const { api, page, done } = await open(st => { st.queue = [{ id: 'q1', text: '排隊的那句，不能不見' }]; });
  try {
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(`/排隊的那句/.test(document.querySelector('#msgs .queued')?.textContent || '')`, { what: '排隊的泡泡' });
    api.state.queue = [];
    api.state.msgsBy[KEY] = { qdone: [] }; // 伺服器重開過：沒有送出紀錄
    await page.waitFor(`document.getElementById('input').value.includes('排隊的那句，不能不見')`, { timeout: 8000, what: '字放回輸入框' });
    assert.ok(!/已送出/.test(await page.eval(`document.getElementById('msgs').textContent`)), '不能寫已送出');
    assert.match(await page.eval(`document.body.innerText`), /沒送出去/);
  } finally { await done(); }
});

test('第 7、8 題：伺服器記成送出 → 照舊寫「已送出」、輸入框不動；收回的不放回', async () => {
  const { api, page, done } = await open(st => { st.queue = [{ id: 'q2', text: '真的送出的那句' }, { id: 'q3', text: '別的分頁收回的那句' }]; });
  try {
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(`document.querySelectorAll('#msgs .queued').length === 2`, { what: '兩個排隊泡泡' });
    api.state.queue = [];
    api.state.msgsBy[KEY] = { qdone: [{ id: 'q2', how: 'sent' }, { id: 'q3', how: 'unqueued' }] };
    await page.waitFor(`/已送出/.test(document.getElementById('msgs').textContent)`, { timeout: 8000, what: '寫已送出' });
    await sleep(300);
    assert.equal(await page.eval(`document.getElementById('input').value`), '', '輸入框不動');
    assert.ok(!/別的分頁收回的那句/.test(await page.eval(`document.getElementById('msgs').textContent`)), '收回的不再出現');
  } finally { await done(); }
});

test('第 7、8 題：對話關了、排隊的字還在 → 寫清楚「還沒送出，接回後會自動送出」', async () => {
  const { api, page, done } = await open(st => { st.queue = [{ id: 'q4', text: '關掉前排的那句' }]; st.msgsBy[KEY] = { alive: false, canType: false, status: 'gone' }; });
  try {
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(`/接回後會自動送出/.test(document.getElementById('msgs').textContent)`, { timeout: 8000, what: '說明還沒送出' });
    assert.ok(!/它還在忙/.test(await page.eval(`document.getElementById('msgs').textContent`)));
    void api;
  } finally { await done(); }
});

test('第 15 題：開新對話失敗 → 打的字放回「新增」的框、可以馬上再按；清單上不多一條同樣的錯', async () => {
  const { api, page, done } = await open(st => {
    st.onNew = () => ({ name: 'n-壞' });
    st.pending = [{ name: 'n-壞', what: '測試帳・訂機票', state: '開不起來：終端機視窗已結束', at: Date.now() }];
  });
  try {
    await page.eval(`(() => { document.getElementById('newText').value = '訂機票'; document.getElementById('goNew').click(); })()`);
    await page.waitFor(`/沒開成功/.test(document.getElementById('nbMsg').textContent)`, { timeout: 8000, what: '頂端寫沒開成功' });
    await sleep(300);
    assert.equal(await page.eval(`document.getElementById('newText').value`), '訂機票', '字要放回來');
    assert.equal(await page.eval(`document.getElementById('goNew').disabled`), false, '可以馬上再按');
    assert.ok(!/開不起來/.test(await page.eval(`document.getElementById('pend').textContent`)), '清單上不再多一條同樣的錯');
    await page.tap('#nbX');
    await page.waitFor(`document.getElementById('newbar').hidden`, { what: '頂端那條關得掉' });
    void api;
  } finally { await done(); }
});

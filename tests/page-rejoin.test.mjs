// 關掉的對話：輸入框換成「接回這個對話」
// 起因：對話從網頁收到 /exit 關了，畫面寫「這個對話已經關了」但下面還能打字，按送出才說「不能從這裡打字」，以為程式壞了。
// 真的 public/index.html＋假 API＋無頭 Chrome；手機 390、電腦 1440，亮色、暗色各一次
// 想留截圖：REJOIN_SHOTS=<資料夾> node --test tests/page-rejoin.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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

const NEW = 'T:' + crypto.randomUUID();
const DRAFT = '剛剛打到一半的字，接回後要還在';
async function open(v) {
  const st = defaultState();
  st.list[0].title = '每日匯報';
  st.items = [{ r: 'ai', t: '好，我先收起來', ts: new Date(Date.now() - 60000).toISOString() }];
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: v.width, height: v.height, mobile: v.mobile });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: v.dark ? 'dark' : 'light' }] });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key="${KEY}"]')`, { what: '清單出現對話' });
  await page.eval(`localStorage.removeItem('bdrafts')`);
  return { api, page, async done() { await page.close(); await api.close(); } };
}
async function shot(page, name) {
  const dir = process.env.REJOIN_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
const noPageScroll = `document.documentElement.scrollHeight <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth`;
const rect = sel => `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; })()`;
const typeDraft = page => page.eval(`(() => { const i = document.getElementById('input'); i.value = ${JSON.stringify(DRAFT)}; i.dispatchEvent(new Event('input')); })()`);

const VIEWS = [
  { name: '手機 390 亮色', width: 390, height: 844, mobile: true, dark: false },
  { name: '手機 390 暗色', width: 390, height: 844, mobile: true, dark: true },
  { name: '電腦 1440 亮色', width: 1440, height: 900, mobile: false, dark: false },
  { name: '電腦 1440 暗色', width: 1440, height: 900, mobile: false, dark: true },
];
for (const v of VIEWS) {
  const tag = `${v.width}-${v.dark ? '暗' : '亮'}`;
  test(`${v.name}：對話關了 → 輸入列換成「接回這個對話」，打到一半的字留著；按了用原本帳號接回、直接進新對話、字放回框裡`, async () => {
    const { api, page, done } = await open(v);
    try {
      await page.tap(`.item[data-key="${KEY}"]`);
      await page.waitFor(`!document.getElementById('composer').hidden && /好，我先收起來/.test(document.getElementById('msgs').textContent)`, { what: '對話打開、輸入框在' });
      await sleep(450); // 手機對話頁滑進來的動畫
      await typeDraft(page);
      // 對話在終端機被 /exit 了：/api/msgs 回 alive:false
      api.state.msgsBy[KEY] = { alive: false, canType: false, status: 'gone' };
      await page.waitFor(`!document.getElementById('rejoin').hidden`, { timeout: 8000, what: '出現接回按鈕' });
      await sleep(300);
      assert.equal(await page.eval(`document.getElementById('composer').hidden`), true, '輸入框整個收起來，不能再打字');
      assert.equal(await page.eval(`document.getElementById('rejoinBtn').textContent`), '接回這個對話');
      assert.match(await page.eval(`document.getElementById('rejoinMsg').textContent`), /已經關了.*測試帳.*打到一半的字會留著/);
      const b = await page.eval(rect('#rejoinBtn'));
      assert.ok(b.h >= 44 && b.l >= 0 && b.r <= v.width + 0.5, `按鈕夠大、在畫面內：${JSON.stringify(b)}`);
      const bg = await page.eval(`getComputedStyle(document.getElementById('rejoinBtn')).backgroundColor`), fg = await page.eval(`getComputedStyle(document.getElementById('rejoinBtn')).color`);
      assert.notEqual(bg, fg, '按鈕底色和字色不一樣');
      assert.equal(await page.eval(`document.querySelector('#seg button[data-v="term"]').classList.contains('dis')`), true, 'CLI 分頁先不能點');
      assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉、不橫捲');
      await shot(page, `${tag}-1-關掉的對話`);
      // 按接回：走 /api/resume、帶原本的帳號
      api.state.onResume = () => ({ name: 'rj-1' });
      api.state.pending = [{ name: 'rj-1', what: '測試帳', state: '重開對話：開啟中', at: Date.now() }];
      await page.tap('#rejoinBtn');
      await page.waitFor(`document.getElementById('rejoinBtn').textContent === '接回中…'`, { what: '按鈕變接回中' });
      assert.equal(await page.eval(`document.getElementById('rejoinBtn').disabled`), true, '接回中不能再按');
      const call = api.state.calls.find(c => c.path === '/api/resume');
      assert.deepEqual(call?.body, { key: KEY, acct: 'T' }, '用原本那個帳號接回');
      await shot(page, `${tag}-2-接回中`);
      // 伺服器開好：換了新的對話編號
      api.state.list = [...api.state.list, { ...api.state.list[0], key: NEW, status: 'idle', canType: true }];
      api.state.itemsBy[NEW] = [...api.state.items, { r: 'note', t: '自動從摘要接回', ts: new Date().toISOString() }];
      api.state.pending = [{ name: 'rj-1', what: '測試帳', state: '好了', key: NEW, at: Date.now() }];
      await page.waitFor(`CUR && CUR.key === ${JSON.stringify(NEW)} && !document.getElementById('composer').hidden`, { timeout: 8000, what: '直接進到新的對話、可以打字' });
      assert.equal(await page.eval(`document.getElementById('rejoin').hidden`), true, '接回按鈕收起來');
      assert.equal(await page.eval(`document.getElementById('input').value`), DRAFT, '打到一半的字放回輸入框');
      await sleep(200);
      const ih = await page.eval(`(() => { const i = document.getElementById('input'); return { h: i.clientHeight, sh: i.scrollHeight }; })()`);
      assert.ok(ih.sh <= ih.h + 4 || ih.h >= 90, `框高夠放下放回來的字：${JSON.stringify(ih)}`);
      await page.waitFor(`[...document.querySelectorAll('#msgs .fold.note')].some(x => x.textContent === '自動從摘要接回')`, { what: '對話裡有一行小字' });
      assert.equal(await page.eval(`document.getElementById('sendBtn').disabled`), false, '可以直接送');
      assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉、不橫捲');
      assert.deepEqual(page.errors, [], '頁面沒有錯誤');
      await shot(page, `${tag}-3-接回後`);
    } finally { await done(); }
  });
}

test('手機 390：清單還說能打字、按送出才回「不能從這裡打字」→ 不跳錯誤框，換成接回按鈕、字留在框裡', async () => {
  const { api, page, done } = await open(VIEWS[0]);
  try {
    await page.eval(`window.__alerts = []; window.alert = m => window.__alerts.push(m)`);
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(`!document.getElementById('composer').hidden`, { what: '輸入框在' });
    await sleep(450);
    api.state.onSend = () => ({ error: '這個對話不能從這裡打字' });
    await typeDraft(page);
    await page.tap('#sendBtn');
    await page.waitFor(`!document.getElementById('rejoin').hidden`, { what: '出現接回按鈕' });
    assert.deepEqual(await page.eval(`window.__alerts`), [], '不跳「沒送出」的錯誤框');
    assert.equal(await page.eval(`document.getElementById('composer').hidden`), true);
    assert.equal(await page.eval(`document.getElementById('input').value`), DRAFT, '字還在');
    assert.equal(await page.eval(`JSON.parse(localStorage.getItem('bdrafts') || '{}')[${JSON.stringify(KEY)}]?.t`), DRAFT, '草稿存起來了（重新整理也不會掉）');
  } finally { await done(); }
});

test('手機 390：接回失敗 → 按鈕改「再接一次」、寫原因；睡著的對話不出現接回按鈕（用原本的叫醒）', async () => {
  const { api, page, done } = await open(VIEWS[0]);
  try {
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(`!document.getElementById('composer').hidden`, { what: '輸入框在' });
    api.state.msgsBy[KEY] = { alive: false, canType: false, status: 'gone' };
    await page.waitFor(`!document.getElementById('rejoin').hidden`, { timeout: 8000, what: '出現接回按鈕' });
    api.state.onResume = () => ({ error: '清單過期了，重新整理再按一次' });
    await page.tap('#rejoinBtn');
    await page.waitFor(`document.getElementById('rejoinBtn').textContent === '再接一次'`, { what: '改成再接一次' });
    assert.match(await page.eval(`document.getElementById('rejoinMsg').textContent`), /接不回來：清單過期了/);
    assert.equal(await page.eval(`document.getElementById('rejoinBtn').disabled`), false);
    // 開不起來（伺服器那邊失敗）也一樣
    api.state.onResume = () => ({ name: 'rj-2' });
    api.state.pending = [{ name: 'rj-2', what: '測試帳', state: '重開對話：開不起來：資料夾不在了', at: Date.now() }];
    await page.tap('#rejoinBtn');
    await page.waitFor(`/接不回來：.*資料夾不在了/.test(document.getElementById('rejoinMsg').textContent)`, { timeout: 8000, what: '寫出開不起來的原因' });
    // 睡著的：照舊是叫醒那條，不出現接回
    api.state.msgsBy[KEY] = { alive: false, canType: true, status: 'sleep' };
    api.state.list = [{ ...api.state.list[0], status: 'sleep', sleep: { since: Date.now(), why: '', waking: false } }];
    await page.eval(`CLOSED.clear(); refresh()`);
    await page.waitFor(`!document.getElementById('sleepBar').hidden`, { timeout: 8000, what: '睡著的說明條' });
    await sleep(3000);
    assert.equal(await page.eval(`document.getElementById('rejoin').hidden`), true, '睡著的不出現接回按鈕');
    assert.equal(await page.eval(`document.getElementById('composer').hidden`), false, '睡著的照舊能打字叫醒');
    assert.deepEqual(page.errors, [], '頁面沒有錯誤');
  } finally { await done(); }
});

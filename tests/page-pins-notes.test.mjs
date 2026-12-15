// 檢查：釘選訊息；拿掉右側通知欄 → 改測「看不到」；右上角小的模型鈕 8:00 放回＋指令區最上面換家・模型・思考深度，兩邊深度一致
// 真的 public/index.html＋假 API＋無頭 Chrome；手機 390、電腦 1440、中間寬 1000、亮暗色
// 想留截圖：PIN_SHOTS=<資料夾> node --test tests/page-pins-notes.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState, KEY } from './lib/fakeapi.mjs';
import { sleep, prodCaps } from './lib/instance.mjs';

// 12/15 兩層選單：第二層要先點第一層那列打開
const mdlSub = async (page, k) => { await page.tap(`#mdlMenu [data-sub="${k}"]`); await page.waitFor(`!document.querySelector('#mdlMenu [data-subp="${k}"]').hidden`, { what: '第二層 ' + k + ' 打開' }); await sleep(220); };
let B;
before(async () => {
  assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著');
  B = await launchChrome();
});
after(async () => {
  await B?.close();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});

const t0 = Date.now();
const iso = m => new Date(t0 - m * 60000).toISOString();
function state() {
  const st = defaultState();
  st.items = [];
  for (let i = 0; i < 8; i++) {
    st.items.push({ r: 'me', t: `第 ${i + 1} 個問題：幫我看一下這份資料`, ts: iso(40 - i * 4) });
    st.items.push({ r: 'ai', t: `第 ${i + 1} 則回覆。` + '這是比較長的說明文字，'.repeat(i % 3 + 2), ts: iso(39 - i * 4) });
  }
  return st;
}
// 通知欄用：6 個對話，狀態各不同
function notesState() {
  const st = state();
  const mk = (title, status, last, min) => ({ key: 'T:' + crypto.randomUUID(), acct: 'T', kind: 'claude', acctLabel: '測試帳', title, section: 'ws', status, canType: true, where: '終端機', last, mtime: t0 - min * 60000, ctx: null, pinned: false });
  const w = mk('改銷售頁文案', 'wait', '', 2), q = mk('整理會議紀錄', 'ask', '要用哪一版開頭？', 5), d1 = mk('出 T12 成片', 'idle', '出好了', 8), d2 = mk('寫週報', 'idle', '週報寫好了', 30), e = mk('翻譯字幕', 'idle', 'API Error: 529', 12);
  st.list = [st.list[0], w, q, d1, d2, e];
  st.notes = [
    { id: 'n1', k: 'done', key: d1.key, title: d1.title, text: '出好了，放在交付資料夾', at: t0 - 8 * 60000 },
    { id: 'n2', k: 'done', key: d2.key, title: d2.title, text: '週報寫好了', at: t0 - 30 * 60000 },
    { id: 'n3', k: 'err', key: e.key, title: e.title, text: 'API Error: 529 overloaded', at: t0 - 12 * 60000 },
    { id: 'n4', k: 'done', key: 'T:' + crypto.randomUUID(), title: '已經關掉的對話', text: '做完了', at: t0 - 50 * 60000 },
  ];
  st.pending = [{ name: 'p1', what: '新任務', state: '開不起來：資料夾不存在', at: t0 - 60000 }];
  return { st, w, q, d1, d2, e };
}

async function open({ width = 390, height = 844, mobile = true, dark = false, st = state(), chat = true } = {}) {
  const api = await startFakeApi(st);
  const page = await B.newPage({ width, height, mobile });
  if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
  if (chat) {
    await page.eval(`openChat(${JSON.stringify(KEY)})`);
    await page.waitFor(`document.getElementById('app').classList.contains('chatting') && document.querySelectorAll('#msgs .bub[data-mid]').length === 16`, { what: '對話打開、16 則' });
  }
  return { api, page, async done() { await page.close(); await api.close(); } };
}
const rect = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; })()`;
async function shot(page, name) {
  const dir = process.env.PIN_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
async function longPress(page, sel) {
  const p = await page.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2 }; })()`);
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y }] });
  await sleep(750);
  await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
const noPageScroll = `document.documentElement.scrollHeight <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth`;

test('手機：長按一則 → 釘選；頂列出現圖釘和數量；展開清單點一則跳過去標亮；取消釘選', async () => {
  const { api, page, done } = await open();
  try {
    assert.equal(await page.eval(`document.getElementById('pinBtn').hidden`), true, '沒釘選時不出現');
    await shot(page, '1-手機-亮-沒釘選');
    await longPress(page, '#msgs .bub.ai:nth-of-type(4)');
    await page.waitFor(`!!document.getElementById('msgPop')`, { what: '長按跳出小選單' });
    await shot(page, '2-手機-長按選單');
    const target = await page.eval(`document.querySelector('#msgs .bub.ai:nth-of-type(4)').dataset.mid`);
    await page.tap('#msgPop [data-mp="pin"]');
    await page.waitFor(`!document.getElementById('pinBtn').hidden && document.getElementById('pinN').textContent === '1'`, { what: '圖釘出現、數量 1' });
    const call = api.state.calls.find(c => c.path === '/api/msgpins');
    assert.equal(call.body.key, KEY); assert.equal(call.body.on, true); assert.equal(call.body.id, target);
    assert.match(call.body.t, /^第 2 則回覆/, '存的是那則的文字');
    assert.equal(await page.eval(`document.querySelector('#msgs .bub[data-mid="${target}"]').classList.contains('pinned')`), true, '那則有圖釘標記');
    // 頂列放得下
    await sleep(250);
    const pin = await page.eval(rect('#pinBtn')), tt = await page.eval(rect('.bar .tt')), mdl = await page.eval(rect('#mdlBtn')), seg = await page.eval(rect('#seg'));
    assert.ok(tt.r <= pin.l + 0.5 && pin.r <= mdl.l + 0.5 && seg.r <= 390.5, `標題、圖釘、模型、切換依序不疊（${tt.r} ${pin.l}-${pin.r} ${mdl.l} ${seg.r}）`);
    assert.ok(tt.w >= 40, `標題還看得到（${tt.w}px）`);
    assert.ok(pin.h <= 34 && Math.abs(pin.h - mdl.h) < 1, `圖釘鈕跟模型鈕一樣小（${pin.h} / ${mdl.h}）`);
    assert.equal(await page.eval(`(() => { const r = document.getElementById('pinBtn').getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top - 5)?.closest('#pinBtn'); })()`), true, '圖釘按鈕手指按得到');
    // 捲到最上面再展開清單
    await page.eval(`document.getElementById('msgs').scrollTop = 0`);
    await page.tap('#pinBtn');
    await page.waitFor(`!document.getElementById('pinPanel').hidden`, { what: '清單展開' });
    assert.equal(await page.eval(`getComputedStyle(document.querySelector('#pinPanel>div')).animationName`), 'pinDown', '展開有小動畫');
    await sleep(260);
    const pp = await page.eval(rect('#pinPanel>div')), bar = await page.eval(rect('#chat>.bar'));
    assert.ok(Math.abs(pp.t - bar.b) < 2 && pp.l >= 0 && pp.r <= 390, '清單從頂列正下方展開、在畫面內');
    assert.equal(await page.eval(`document.querySelectorAll('#pinList .pinrow').length`), 1);
    await shot(page, '3-手機-亮-釘選清單展開');
    await page.tap('#pinList .pgo');
    await page.waitFor(`document.querySelector('#msgs .bub[data-mid="${target}"]').classList.contains('flash')`, { what: '跳過去標亮' });
    await page.waitFor(`document.getElementById('pinPanel').hidden`, { what: '清單收起' });
    await sleep(500);
    const b = await page.eval(rect(`#msgs .bub[data-mid="${target}"]`)), box = await page.eval(rect('#msgs'));
    assert.ok(b.t >= box.t - 1 && b.b <= box.b + 1, '那則捲進畫面裡');
    await shot(page, '4-手機-亮-跳過去標亮');
    // 取消釘選
    await page.tap('#pinBtn');
    await page.waitFor(`!document.getElementById('pinPanel').hidden`);
    await sleep(260);
    await page.tap('#pinList .pun');
    await page.waitFor(`document.getElementById('pinBtn').hidden`, { what: '都取消就不顯示圖釘' });
    assert.equal(await page.eval(`document.querySelector('#msgs .bub[data-mid="${target}"]').classList.contains('pinned')`), false);
    assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉');
    assert.deepEqual(page.errors, [], '頁面沒有錯誤');
  } finally { await done(); }
});

test('另一台釘的（而且已經捲出載入範圍）：輪詢後出現，清單顯示存的文字，點了說太舊', async () => {
  const { api, page, done } = await open({ dark: true });
  try {
    api.state.pins[KEY] = [{ id: 'aaaa0001', r: 'ai', t: '很久以前那則：報價單改成 3 萬 5', ts: iso(600), at: t0 - 3600e3 }];
    await page.waitFor(`!document.getElementById('pinBtn').hidden`, { timeout: 6000, what: '輪詢後圖釘出現' });
    await page.tap('#pinBtn');
    await page.waitFor(`!document.getElementById('pinPanel').hidden`);
    await sleep(260);
    assert.match(await page.eval(`document.querySelector('#pinList .pgo span').textContent`), /報價單改成 3 萬 5/);
    const [bg, fg] = await page.eval(`(() => { const p = document.querySelector('#pinPanel>div'); return [getComputedStyle(p).backgroundColor, getComputedStyle(p).color]; })()`);
    assert.equal(bg, 'rgb(0, 0, 0)', '暗色用暗底');
    assert.equal(fg, 'rgb(236, 236, 239)', '暗色字是亮的');
    await shot(page, '5-手機-暗-釘選清單');
    await page.tap('#pinList .pgo');
    await page.waitFor(`document.getElementById('toast').textContent.includes('比較舊')`, { what: '跳出太舊的提示' });
    // 點旁邊、Esc 收起
    await page.tap('#pinBtn'); await page.waitFor(`!document.getElementById('pinPanel').hidden`);
    await page.tap('#msgs'); await page.waitFor(`document.getElementById('pinPanel').hidden`, { what: '點旁邊收起' });
    await page.tap('#pinBtn'); await page.waitFor(`!document.getElementById('pinPanel').hidden`);
    await page.key('Escape', 'Escape', 27); await page.waitFor(`document.getElementById('pinPanel').hidden`, { what: 'Esc 收起' });
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('電腦 1440：滑過訊息出現小圖釘，點了釘選', async () => {
  const { api, page, done } = await open({ width: 1440, height: 900, mobile: false });
  try {
    const sel = '#msgs .bub.me:nth-of-type(5)';
    assert.equal(await page.eval(`getComputedStyle(document.querySelector('${sel} .pinb')).opacity`), '0', '沒滑過時看不到');
    const p = await page.eval(`(() => { const e = document.querySelector('${sel}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await sleep(250);
    assert.equal(await page.eval(`getComputedStyle(document.querySelector('${sel} .pinb')).opacity`), '1', '滑過出現');
    await shot(page, '6-電腦-亮-滑過出現圖釘');
    await page.tap(`${sel} .pinb`);
    await page.waitFor(`document.querySelector('${sel}').classList.contains('pinned') && !document.getElementById('pinBtn').hidden`, { what: '釘好' });
    assert.equal(api.state.calls.filter(c => c.path === '/api/msgpins').length, 1);
    await page.tap('#pinBtn');
    await page.waitFor(`!document.getElementById('pinPanel').hidden`);
    await sleep(260);
    const pp = await page.eval(rect('#pinPanel>div')), chat = await page.eval(rect('#chat'));
    assert.ok(pp.l >= chat.l && pp.r <= chat.r, '清單在對話欄裡');
    await shot(page, '7-電腦-亮-釘選清單');
    assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉');
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('12/15：電腦 1440、手機 390 有小的頂列模型鈕；沒有右側通知欄、通知鈕；對話撐到最右邊', async () => {
  for (const [width, height, mobile] of [[1440, 900, false], [390, 844, true]]) {
    const { page, done } = await open({ width, height, mobile });
    try {
      assert.notEqual(await page.eval(`getComputedStyle(document.getElementById('mdl')).display`), 'none', '模型鈕放回來（' + width + '）');
      assert.ok((await page.eval(rect('#mdlBtn'))).h <= 34, '模型鈕是小的');
      for (const id of ['notes', 'notesBtn']) assert.equal(await page.eval(`getComputedStyle(document.getElementById('${id}')).display`), 'none', id + ' 要藏起來（' + width + '）');
      const c = await page.eval(rect('#chat'));
      assert.ok(c.r >= width - 0.5, `對話撐到最右邊（${c.r}）`);
      assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉');
      await shot(page, `20-${width}-拿掉之後`);
    } finally { await done(); }
  }
});

test('指令區：最上面是「換家・模型」，換家醒目；思考深度按了送 /effort，目前那個打勾', async () => {
  const st = state(); st.effort = 'high';
  const { api, page, done } = await open({ st });
  try {
    await sleep(500);
    await page.tap('#cmdBtn');
    await page.waitFor(`document.getElementById('cmdSheet').classList.contains('show')`, { what: '指令打開' });
    const first = await page.eval(`[...document.querySelectorAll('#cmdSheet > .field')].find(f => !f.hidden && f.id !== 'spawnField').id`);
    assert.equal(first, 'modelField', '第一區是換家・模型');
    assert.match(await page.eval(`document.querySelector('#modelField .swTop').textContent`), /換家/);
    assert.equal(await page.eval(`document.querySelectorAll('#cmdSheet [data-act="switch"]').length`), 1, '換家只有一顆');
    assert.equal(await page.eval(`document.getElementById('effRow').hidden`), false);
    assert.equal(await page.eval(`document.querySelector('#effRow button.on')?.dataset.cmd`), '/effort high', '目前「高」打勾');
    await sleep(500); // 面板滑進來的動畫
    await shot(page, '21-手機-指令區');
    await page.eval(`document.querySelector('#effRow').scrollIntoView({ block: 'center' })`);
    await page.tap('#effRow button[data-cmd="/effort max"]');
    await page.waitFor(`!document.getElementById('cmdSheet').classList.contains('show')`, { what: '按了收起' });
    assert.deepEqual(api.state.calls.filter(c => c.path === '/api/cmd').map(c => c.body.cmd), ['/effort max']);
    await sleep(1500);
    await page.tap('#cmdBtn');
    await page.waitFor(`document.getElementById('cmdSheet').classList.contains('show')`, { what: '再打開' });
    assert.equal(await page.eval(`document.querySelector('#effRow button.on')?.dataset.cmd`), '/effort max', '剛切的先照切的打勾（存檔還沒寫）');
    // 兩邊同一個變數：指令區切的，右上角按鈕也跟著變；右上角切的，指令區也跟著打勾
    assert.equal(await page.eval(`document.getElementById('mdlEff').textContent`), '·最高', '右上角按鈕也變最高');
    await page.eval(`cmdSheet(false)`);
    await sleep(450);
    await page.tap('#mdlBtn');
    await page.waitFor(`!document.getElementById('mdlMenu').hidden`, { what: '右上角選單展開' });
    assert.equal(await page.eval(`document.querySelector('#mdlMenu [data-eff].on')?.dataset.eff`), 'max', '右上角選單也是最高打勾');
    await sleep(250);
    await mdlSub(page, 'eff');
    await page.eval(`document.querySelector('#mdlMenu [data-eff="low"]').scrollIntoView()`);
    await page.tap('#mdlMenu [data-eff="low"]');
    await page.waitFor(`document.getElementById('mdlEff').textContent === '·低'`, { what: '右上角切成低' });
    await page.tap('#cmdBtn');
    await page.waitFor(`document.getElementById('cmdSheet').classList.contains('show')`);
    assert.equal(await page.eval(`document.querySelector('#effRow button.on')?.dataset.cmd`), '/effort low', '指令區跟著右上角打勾低');
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});


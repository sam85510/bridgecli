// 清單左滑收起（5 秒內可復原）、選取很多個一次收起／置頂／移區
// 真的 public/index.html＋假 API＋無頭 Chrome。想留截圖：QC_SHOTS=<資料夾>
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { sleep } from './lib/instance.mjs';

let B;
before(async () => { B = await launchChrome(); });
after(async () => { await B?.close(); });

const K = n => `T:00000000-0000-0000-0000-00000000000${n}`;
const sel = n => `.item[data-key="${K(n)}"]`;
function state() {
  const st = defaultState();
  const row = (n, title, more = {}) => ({ key: K(n), acct: 'T', kind: 'claude', acctLabel: '測試帳', title, section: 'ws', status: 'idle', canType: true, where: '終端機', last: '', mtime: Date.now() - n * 60000, ctx: null, pinned: false, ...more });
  st.list = [row(1, '🎙️1 第一個對話'), row(2, '🎙️2 第二個對話'), row(3, '🎙️3 第三個對話'),
    row(4, '🔒4 在電腦 App 裡', { canType: false, where: '桌面 App' }), row(5, '🎬5 還在做事', { status: 'busy' }),
    row(6, '📲6 另一區甲', { section: 'zz' }), row(7, '📲7 另一區乙', { section: 'zz' })];
  return st;
}
async function open({ width = 390, height = 844, mobile = true, ms = 900, prep } = {}) {
  const st = state(); prep?.(st);
  const api = await startFakeApi(st);
  const page = await B.newPage({ width, height, mobile });
  await page.goto(api.url);
  await page.waitFor(`document.querySelectorAll('#items .item').length === 7`, { what: '清單 7 列' });
  await page.eval(`QC.ms = ${ms}`);
  await sleep(300);
  const closes = () => st.calls.filter(c => c.path === '/api/close').map(c => c.body?.key);
  // 假主機：收到收起當下就把那列從清單拿掉（真主機也是這樣）
  const push = st.calls.push.bind(st.calls);
  st.calls.push = c => { if (c.path === '/api/close') st.list = st.list.filter(x => x.key !== c.body?.key); return push(c); };
  return { page, st, closes, async done() { await page.close(); await api.close(); } };
}
// 測試本體包一層：失敗也要把頁面和假主機收掉（不然整支測試不會結束）
function run(name, opts, fn) {
  if (!fn) { fn = opts; opts = {}; }
  test(name, async () => { const c = await open(opts); try { await fn(c); assert.deepEqual(c.page.errors, [], '頁面不能有錯誤'); } finally { await c.done(); } });
}
const touch = (page, type, x, y) => page.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
async function drag(page, from, to) {
  await touch(page, 'touchStart', ...from);
  for (let i = 1; i <= 10; i++) { await touch(page, 'touchMove', from[0] + (to[0] - from[0]) * i / 10, from[1] + (to[1] - from[1]) * i / 10); await sleep(16); }
  await touch(page, 'touchEnd');
  await sleep(350);
}
const mid = (page, s) => page.eval(`(() => { const r = document.querySelector(${JSON.stringify(s)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
const tx = (page, s) => page.eval(`new DOMMatrix(getComputedStyle(document.querySelector(${JSON.stringify(s)})).transform).m41`);
const has = (page, s) => page.eval(`!!document.querySelector(${JSON.stringify(s)})`);
const text = (page, s) => page.eval(`document.querySelector(${JSON.stringify(s)}).textContent`);
let shotN = 0;
async function shot(page, name) {
  if (!process.env.QC_SHOTS) return;
  fs.mkdirSync(process.env.QC_SHOTS, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(process.env.QC_SHOTS, String(++shotN).padStart(2, '0') + '-' + name + '.png'), Buffer.from(data, 'base64'));
}

run('左滑一點點出現「收起」；按了列先消失、可復原；時間到才真的關', async ({ page, closes }) => {
  const [, y] = await mid(page, sel(1));
  await drag(page, [300, y], [250, y]);
  assert.ok(await has(page, sel(1) + ' .swact button'), '左滑後要有收起鈕');
  assert.equal(Math.round(await tx(page, sel(1))), -84, '列停在露出收起鈕的位置');
  await shot(page, '左滑-收起');
  await page.tap(sel(1) + ' .swact button');
  await page.waitFor(`!document.querySelector('${sel(1)}')`, { what: '第一列從清單消失' });
  assert.equal(await page.eval(`document.getElementById('qcBar').hidden`), false, '底下要跳可復原那條');
  assert.match(await text(page, '#qcMsg'), /已收起：.*第一個對話/);
  await shot(page, '已收起-可復原');
  assert.deepEqual(closes(), [], '還在可復原的時間內，不能先關');
  await page.tap('#qcUndo');
  await page.waitFor(`!!document.querySelector('${sel(1)}')`, { what: '復原後列回來' });
  await sleep(1300);
  assert.deepEqual(closes(), [], '復原了就不關');
  assert.equal(await page.eval(`document.getElementById('app').classList.contains('chatting')`), false, '整段都不該點進對話');
  // 一路滑到底：不用按鈕，直接收
  const [, y2] = await mid(page, sel(1));
  await drag(page, [350, y2], [40, y2]);
  await page.waitFor(`!document.querySelector('${sel(1)}')`, { what: '滑到底後列消失' });
  const t0 = Date.now();
  while (!closes().length && Date.now() - t0 < 4000) await sleep(50);
  assert.deepEqual(closes(), [K(1)], '時間到真的關，而且只關那一個');
  await page.waitFor(`document.getElementById('qcBar').hidden`, { what: '復原條收掉' });
  await sleep(600);
  assert.equal(await page.eval(`document.querySelectorAll('#items .item').length`), 6);
});

run('上下捲不會滑出按鈕；在電腦 App 裡的列左滑沒有「收起」；點列照樣進對話', async ({ page, closes }) => {
  const [, y] = await mid(page, sel(2));
  await drag(page, [200, y], [205, y + 80]);
  assert.equal(await has(page, '.swact'), false, '上下拖不該出現按鈕');
  const [, y4] = await mid(page, sel(4));
  await drag(page, [300, y4], [180, y4]);
  assert.equal(await has(page, sel(4) + ' .swact'), false, '這邊關不了的列不給收起鈕');
  await sleep(400);
  assert.equal(Math.round(await tx(page, sel(4))), 0, '放手後回原位');
  const [, y1] = await mid(page, sel(1));
  await drag(page, [100, y1], [200, y1]);
  assert.equal(await has(page, '.swact'), false, '往右滑沒有東西');
  await drag(page, [300, y1], [240, y1]);
  assert.ok(await has(page, sel(1) + ' .swact button'));
  await page.tap(sel(2)); // 別列開著時點別的地方：只收回去，不進對話
  await sleep(700);
  assert.equal(await has(page, '.swact'), false);
  assert.equal(await page.eval(`document.getElementById('app').classList.contains('chatting')`), false);
  await page.tap(sel(2));
  await page.waitFor(`document.getElementById('app').classList.contains('chatting')`, { what: '點列進對話' });
  assert.deepEqual(closes(), []);
});

run('還在做事的對話：先問一次才收', async ({ page, closes }) => {
  const [, y] = await mid(page, sel(5));
  let asked = '';
  const off = B.cdp.on(m => { if (m.sessionId === page.sessionId && m.method === 'Page.javascriptDialogOpening') asked = m.params.message; });
  await drag(page, [350, y], [40, y]);
  const t0 = Date.now();
  while (!closes().length && Date.now() - t0 < 4000) await sleep(50);
  off();
  assert.match(asked, /還在做事/, '要跳確認');
  assert.deepEqual(closes(), [K(5)]);
});

run('按「選取」進選取模式：點列是打勾不是進對話；一次收兩個', async ({ page, st, closes }) => {
  await page.tap('#selBtn');
  await page.waitFor(`document.getElementById('list').classList.contains('selmode')`, { what: '進選取模式' });
  await sleep(300);
  await page.tap(sel(2));
  assert.equal(await text(page, '#selN'), '已選 1');
  await page.tap(sel(3));
  assert.equal(await text(page, '#selN'), '已選 2');
  assert.equal(await page.eval(`document.getElementById('app').classList.contains('chatting')`), false, '選取模式點列不進對話');
  await sleep(250);
  await shot(page, '選取模式-選兩個');
  // 清單自己更新重畫後，勾還在
  st.list[0].last = '有新訊息'; await page.eval(`refresh()`); await sleep(200);
  assert.equal(await page.eval(`document.querySelectorAll('#items .item.picked').length`), 2, '重畫後勾還在');
  await page.tap('#selClose');
  await page.waitFor(`!document.querySelector('${sel(2)}') && !document.querySelector('${sel(3)}')`, { what: '兩列都消失' });
  assert.equal(await page.eval(`document.getElementById('list').classList.contains('selmode')`), false, '收完自動離開選取模式');
  assert.match(await text(page, '#qcMsg'), /已收起 2 個/);
  const t0 = Date.now();
  while (closes().length < 2 && Date.now() - t0 < 5000) await sleep(50);
  assert.deepEqual(closes().sort(), [K(2), K(3)]);
});

run('選取模式：點分區標題整區選、全選、置頂、移區；收起會跳過電腦 App 裡的', async ({ page, st, closes }) => {
  await page.eval(`selOn()`); await sleep(350); // 等底下那列彈出來
  assert.equal(await text(page, '#selN'), '點對話來選');
  assert.equal(await page.eval(`document.getElementById('selClose').disabled`), true, '沒選東西時按鈕不能按');
  await page.tap('.grp[data-g="zz"]');
  assert.equal(await text(page, '#selN'), '已選 2');
  await page.tap('#selPin');
  await page.waitFor(`!document.getElementById('list').classList.contains('selmode')`, { what: '置頂完離開選取模式' });
  const pins = st.calls.filter(c => c.path === '/api/pin').map(c => [c.body.key, c.body.on]);
  assert.deepEqual(pins.sort(), [[K(6), true], [K(7), true]]);
  await page.eval(`selOn()`); await sleep(350); // 等底下那列彈出來
  await page.tap('#selAll');
  assert.equal(await text(page, '#selN'), '已選 7');
  await page.tap('#selAll');
  assert.equal(await text(page, '#selN'), '點對話來選');
  await page.tap(sel(1)); await page.tap(sel(4));
  await page.tap('#selMove');
  await page.waitFor(`!!document.querySelector('#moveList [data-mm]')`, { what: '移區面板' });
  assert.match(await text(page, '#moveFrom'), /要移 2 個對話/);
  await sleep(400);
  await shot(page, '多選-移區');
  await page.tap('#moveList [data-mm="ws"]');
  const t0 = Date.now();
  while (st.calls.filter(c => c.path === '/api/secs' && c.body?.op === 'assign').length < 2 && Date.now() - t0 < 3000) await sleep(50);
  assert.deepEqual(st.calls.filter(c => c.path === '/api/secs' && c.body?.op === 'assign').map(c => c.body.key).sort(), [K(1), K(4)]);
  await page.waitFor(`!document.getElementById('list').classList.contains('selmode')`, { what: '移完離開選取模式' });
  await sleep(500);
  // 收起：有鎖頭的跳過
  await page.eval(`selOn()`); await sleep(350); // 等底下那列彈出來
  await page.tap(sel(1)); await page.tap(sel(4));
  await page.tap('#selClose');
  await page.waitFor(`!document.querySelector('${sel(1)}')`, { what: '第一列消失' });
  assert.ok(await has(page, sel(4)), '電腦 App 裡的那列留著');
  assert.match(await text(page, '#qcMsg'), /1 個要到電腦關/);
  const t1 = Date.now();
  while (!closes().length && Date.now() - t1 < 4000) await sleep(50);
  assert.deepEqual(closes(), [K(1)]);
});

run('電腦：按住 ⌘ 點進選取、Shift 點選一整段、Esc 離開', { width: 1280, height: 800, mobile: false }, async ({ page }) => {
  const click = async (s, modifiers = 0, button = 'left') => { const [x, y] = await mid(page, s); for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1, modifiers }); };
  await click(sel(1), 4);
  await page.waitFor(`document.getElementById('list').classList.contains('selmode')`, { what: '⌘ 點進選取模式' });
  await click(sel(3), 8);
  assert.equal(await text(page, '#selN'), '已選 3');
  await sleep(300);
  await shot(page, '電腦-選取模式');
  await page.key('Escape', 'Escape', 27);
  assert.equal(await page.eval(`document.getElementById('list').classList.contains('selmode')`), false);
  assert.equal(await page.eval(`document.querySelectorAll('#items .item.picked').length`), 0);
});


run('換篩選後看不到的不算選著；收起失敗會放回清單並說原因；切走就立刻送出', { ms: 700 }, async ({ page, st, closes }) => {
  await page.eval(`selOn()`); await page.tap(sel(1)); await page.tap(sel(6));
  await page.eval(`document.querySelector('#hideRo').click()`); await sleep(200);
  assert.equal(await text(page, '#selN'), '已選 2', '還看得到的照樣選著');
  st.list[2].status = 'wait'; await page.eval(`refresh()`); await sleep(300); await page.eval(`document.querySelector('#filters [data-f="wait"]').click()`); await sleep(200);
  assert.equal(await page.eval(`QC.sel.size`), 0, '看不到的不能留著');
  await page.eval(`selOff(); FILTER = 'all'; renderList(true); window.__api = api; 0`);
  st.delay['/api/close'] = 0;
  await page.eval(`(() => { const f = fetch; window.fetch = (u, o) => String(u) === '/api/close' ? Promise.resolve(new Response(JSON.stringify({ error: '關不掉' }), { status: 400 })) : f(u, o); window.__f = f; })()`);
  await page.eval(`qcClose([LIST.find(x => x.key === '${K(1)}')])`);
  await page.waitFor(`/沒收成：關不掉/.test(document.getElementById('toast').textContent)`, { what: '說沒收成' });
  await page.waitFor(`!!document.querySelector('${sel(1)}')`, { what: '列放回清單' });
  await page.eval(`window.fetch = window.__f; QC.ms = 60000; qcClose([LIST.find(x => x.key === '${K(2)}')])`);
  assert.deepEqual(closes(), []);
  await page.eval(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))`);
  const t0 = Date.now(); while (!closes().length && Date.now() - t0 < 3000) await sleep(50);
  assert.deepEqual(closes(), [K(2)]);
  assert.equal(await page.eval(`JSON.parse(localStorage.getItem('bsnap')).list.some(x => x.key === '${K(2)}')`), false, '切回來先顯示的那份不能還有剛收起的');
});
run('倒數中：又開始做事就不收；從別的入口再收一次不影響整批；兩指碰到會收回去', { ms: 1500 }, async ({ page, st, closes }) => {
  await page.eval(`qcClose([LIST.find(x => x.key === '${K(1)}')])`);
  st.list.find(x => x.key === K(1)).status = 'busy'; await page.eval(`refresh()`);
  await page.waitFor(`/又開始做事，先不收/.test(document.getElementById('toast').textContent)`, { what: '說先不收' });
  await page.waitFor(`!!document.querySelector('${sel(1)}')`, { what: '放回清單' });
  assert.deepEqual(closes(), []);
  await page.eval(`QC.ms = 60000; window.confirm = () => true; qcClose([${K(2) && "LIST.find(x => x.key === '" + K(2) + "'), LIST.find(x => x.key === '" + K(6) + "')"}]); closeRoom(LIST.find(x => x.key === '${K(2)}')); 0`);
  await sleep(500); assert.deepEqual(closes(), [], '對其中一個再按收起，不能把整批提前送出');
  assert.equal(await page.eval(`document.getElementById('qcBar').hidden`), false, '還能復原'); await page.tap('#qcUndo');
  await page.waitFor(`document.querySelector('${sel(3)}')`, { what: '第三列' }); await sleep(500);
  const [, y] = await mid(page, sel(3)); const touch = (type, pts) => page.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, yy], id) => ({ x, y: yy, id })) });
  await touch('touchStart', [[300, y]]); for (let i = 1; i <= 6; i++) await touch('touchMove', [[300 - 10 * i, y]]);
  await touch('touchStart', [[240, y], [150, y]]); await sleep(500); await touch('touchEnd', []); await sleep(500);
  assert.equal(await page.eval(`document.querySelector('${sel(3)}').style.transform`), '', '不能卡在滑開一半');
});
run('選取時別台處理掉、從篩選消失的不算選著；都置頂了按鈕寫「取消置頂」', async ({ page, st }) => {
  st.list[0].status = st.list[1].status = 'wait'; await page.eval(`refresh()`); await sleep(300);
  await page.eval(`document.querySelector('#filters [data-f="wait"]').click()`); await page.eval(`selOn()`); await sleep(500); await page.tap('#selBar [data-sel="all"]'); await sleep(100);
  assert.equal(await page.eval(`QC.sel.size`), 2);
  st.list[0].status = 'idle'; await page.eval(`refresh()`); await sleep(300);
  assert.deepEqual(await page.eval(`[...QC.sel]`), [st.list[1].key]); assert.equal(await text(page, '#selN'), '已選 1');
  assert.equal(await text(page, '#selPin'), '置頂'); st.list[1].pinned = true; await page.eval(`refresh()`); await sleep(300);
  assert.equal(await text(page, '#selPin'), '取消置頂');
});
run('切走時送出：慢的不說失敗，收了就離開那個對話；真的失敗才放回清單', async ({ page, st }) => {
  await page.eval(`QC.ms = 60000; QC.flushMs = 300; openChat('${K(1)}'); window.__f = window.fetch; window.fetch = (u, o) => String(u) !== '/api/close' ? window.__f(u, o) : new Promise(r => { window.__done = code => r(new Response('{}', { status: code })); }); 0`); await sleep(500);
  const hide = v => page.eval(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${v} }); document.dispatchEvent(new Event('visibilitychange')); 0`);
  await page.eval(`qcClose([LIST.find(x => x.key === '${K(1)}')]); 0`); await hide(true); await hide(false); await sleep(900);
  assert.equal(await page.eval(`QC.hide.has('${K(1)}')`), true, '還沒回覆前不放回'); assert.doesNotMatch(await page.eval(`document.getElementById('toast').textContent`), /沒收成/);
  st.list = st.list.filter(x => x.key !== K(1)); await page.eval(`__done(200)`);
  await page.waitFor(`!CUR && !QC.hide.size`, { what: '離開已經收掉的對話' });
  await page.eval(`qcClose([LIST.find(x => x.key === '${K(2)}')]); 0`); await hide(true); await hide(false); await page.eval(`__done(500)`);
  await page.waitFor(`/1 個沒收成，請再收一次/.test(document.getElementById('toast').textContent) && !!document.querySelector('${sel(2)}')`, { what: '失敗放回' });
});
run('一次收很多個：輪到時已經又在做事的就不收', { ms: 100 }, async ({ page, closes }) => {
  await page.eval(`(() => { const f = window.fetch; window.fetch = async (u, o) => { if (String(u) === '/api/close') { const x = LIST.find(i => i.key === '${K(6)}'); if (x) x.status = 'busy'; } return f(u, o); }; qcClose([1, 2, 3].map(n => LIST[n - 1]).filter(x => x.canType && x.status !== 'busy' && x.key !== '${K(6)}').slice(0, 2).concat(LIST.find(x => x.key === '${K(6)}'))); })()`);
  await sleep(1500); assert.equal(closes().includes(K(6)), false); assert.equal(closes().length, 2); assert.equal(await page.eval(`QC.hide.has('${K(6)}')`), false);
});
for (const lang of ['zh-TW', 'en']) for (const [w, h] of [[375, 812], [756, 1158]]) test(`選取列放得下、整頁不橫捲（${lang} ${w}）`, async () => {
  const api = await startFakeApi(state()), page = await B.newPage({ width: w, height: h, mobile: true, lang });
  try {
    await page.goto(api.url); await page.waitFor(`document.querySelectorAll('#items .item').length === 7`);
    await page.eval(`selOn(LIST[0].key); LIST[0].pinned = true; selPaint(); 0`); await sleep(400); await shot(page, `選取列-${lang}-${w}`);
    const r = await page.eval(`(() => { const b = document.getElementById('selBar').getBoundingClientRect(), k = [...document.querySelectorAll('#selBar button')].map(x => x.getBoundingClientRect()); return { ok: k.every(x => x.left >= b.left && x.right <= b.right + 1), n: document.getElementById('selN').scrollWidth <= document.getElementById('selN').clientWidth, wide: document.documentElement.scrollWidth <= innerWidth, txt: document.getElementById('selBar').textContent }; })()`);
    assert.ok(r.ok && r.n && r.wide, JSON.stringify(r)); if (lang === 'en') assert.doesNotMatch(r.txt, /[\u3400-\u9fff]/); assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.close(); }
});

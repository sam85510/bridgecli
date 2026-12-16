// 三件頁面檢查（真的 index.html＋假 API＋無頭 Chrome）：
// ① 主帳號任選一家：設定頁多「主帳號」一列，選 Codex 後開新對話那排 Codex 排第一、預設選它
// ② 試用版防呆：caps.trial 時，正式對話的「在手機接著聊」「重開這個對話」「接回這個對話」都是灰的
// ③ 鈴鐺用語：電腦瀏覽器講「這台電腦會跳通知」、不提 iPhone；手機照舊
// 想留截圖：MAIN_SHOTS=<資料夾>
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState, KEY } from './lib/fakeapi.mjs';
import { sleep, prodCaps } from './lib/instance.mjs';

let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

async function shot(page, name) {
  const dir = process.env.MAIN_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
function threeFamilies(st) {
  st.caps.accounts = [
    { id: 'T', label: '測試帳', provider: 'claude', canLaunch: true },
    { id: 'X', label: 'Codex', provider: 'codex', canLaunch: true },
    { id: 'G', label: 'Gemini', provider: 'gemini', canLaunch: true },
  ];
  Object.assign(st.caps, { mainAccountId: 'T', mainSet: false, baseAccountId: 'T' });
  return st;
}
async function open(st, v, html) {
  if (html) st.html = fs.readFileSync(html, 'utf8').replaceAll('__BRIDGE_APP_NAME__', '測試交接');
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: v.width, height: v.height, mobile: v.mobile });
  if (v.ua) await page.send('Emulation.setUserAgentOverride', { userAgent: v.ua });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
  return { api, page, async done() { await page.close(); await api.close(); } };
}
// 設定面板裡的按鈕可能在面板下面（要捲才看得到）：先捲到畫面中間再點
async function tapIn(page, sel) { await page.eval(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'center' })`); await sleep(150); await page.tap(sel); }
const VIEWS = [
  { name: '電腦 1440', tag: '1440', width: 1440, height: 900, mobile: false },
  { name: '手機 390', tag: '390', width: 390, height: 844, mobile: true },
];

for (const v of VIEWS) {
  test(`① ${v.name}：設定頁「主帳號」選 Codex → 送 /api/main、打勾換過去、開新對話那排 Codex 第一個且選好`, async () => {
    const { api, page, done } = await open(threeFamilies(defaultState()), v);
    try {
      await page.eval(`document.getElementById('viewBtn').click()`);
      await page.waitFor(`document.getElementById('viewSheet').classList.contains('show')`, { what: '設定打開' });
      assert.equal(await page.eval(`document.getElementById('mainField').hidden`), false, '有「主帳號」一列');
      assert.equal(await page.eval(`document.querySelector('#mainField .accrow .lab').textContent`), '主帳號');
      assert.equal(await page.eval(`document.querySelector('#mainField .accrow .val').textContent`), '預設（測試帳）', '沒選過顯示「預設」');
      await page.eval(`document.querySelector('#mainField .accrow').scrollIntoView({ block: 'center' }); document.querySelector('#mainField .accrow').click()`);
      await sleep(300);
      assert.deepEqual(await page.eval(`[...document.querySelectorAll('#mainTgs .tg')].map(b => b.textContent)`), ['預設（測試帳）', '測試帳（Claude）', 'Codex', 'Gemini']);
      assert.equal(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), true, '不橫捲');
      await shot(page, `${v.tag}-1-選之前`);
      await tapIn(page, '#mainTgs [data-main="X"]');
      await page.waitFor(`document.querySelector('#mainTgs [data-main="X"]').classList.contains('on')`, { what: 'Codex 打勾' });
      assert.deepEqual(api.state.calls.find(c => c.path === '/api/main')?.body, { id: 'X' });
      await page.waitFor(`document.querySelector('#mainField .accrow .val').textContent === 'Codex'`, { what: '那列右邊寫 Codex' });
      await sleep(250);
      await shot(page, `${v.tag}-2-選了Codex`);
      assert.deepEqual(await page.eval(`[...document.querySelectorAll('#whoTgs .tg')].map(b => b.dataset.a)`), ['X', 'T', 'G'], '開新對話那排 Codex 排第一');
      assert.equal(await page.eval(`document.querySelector('#whoTgs .tg.on')?.dataset.a`), 'X', '預設選 Codex');
      // 換回預設
      await tapIn(page, '#mainTgs [data-main=""]');
      await page.waitFor(`document.querySelector('#mainTgs [data-main=""]').classList.contains('on')`, { what: '回到預設' });
      await page.waitFor(`document.querySelector('#whoTgs .tg.on')?.dataset.a === 'T'`, { what: '開新對話回到測試帳' });
      assert.deepEqual(await page.eval(`[...document.querySelectorAll('#whoTgs .tg')].map(b => b.dataset.a)`), ['T', 'X', 'G']);
      assert.deepEqual(page.errors, [], '頁面沒有錯誤');
    } finally { await done(); }
  });
}
test('② 試用模式（電腦 1440）：正式對話的「在手機接著聊」「重開這個對話」「接回這個對話」是灰的，按了不送', async () => {
  const st = defaultState();
  st.caps.trial = true;
  st.list[0] = { ...st.list[0], canType: false, where: '桌面 App', trialOwn: false };
  st.msgsBy[KEY] = { canType: false, alive: true, handoffTargets: ['T'] };
  st.old = { list: [{ key: 'T:22222222-2222-3333-4444-555555555555', acct: 'T', kind: 'claude', title: '正式版舊對話', section: 'ws', mtime: Date.now() - 60e3, entry: 'cli', resumeAccounts: ['T'], trialOwn: false }], sleep: [] };
  const { api, page, done } = await open(st, VIEWS[0]);
  try {
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(`!!document.querySelector('#ro [data-pickto]')`, { what: '桌面 App 對話的按鈕出現' });
    assert.equal(await page.eval(`document.querySelector('#ro [data-pickto]').disabled`), true, '「在手機接著聊」是灰的');
    assert.match(await page.eval(`document.getElementById('ro').textContent`), /試用版不能把正式版的對話接過來/);
    await page.tap('#ro [data-pickto]');
    await sleep(200);
    assert.ok(!api.state.calls.some(c => c.path === '/api/handoff'), '沒送接過來');
    // 舊對話：選了正式版的那個，「重開這個對話」灰的
    await page.eval(`OLD = ${JSON.stringify(st.old.list)}; OLDSLEEP = []; OLDSEL = OLD[0].key; renderOld()`);
    assert.equal(await page.eval(`document.getElementById('goOld').disabled`), true, '「重開這個對話」是灰的');
    assert.equal(await page.eval(`document.getElementById('oldErr').textContent`), '試用版不能重開正式版的對話');
    // 關掉的對話：「接回這個對話」灰的
    await page.eval(`CUR.trialOwn = false; CLOSED.add(CUR.key); rejoinPaint()`);
    assert.equal(await page.eval(`document.getElementById('rejoinBtn').disabled`), true, '「接回這個對話」是灰的');
    assert.equal(await page.eval(`document.getElementById('rejoinMsg').textContent`), '試用版不能接回正式版的對話');
    // 自己開的（trialOwn:true）照常能按
    await page.eval(`CUR.trialOwn = true; rejoinPaint()`);
    assert.equal(await page.eval(`document.getElementById('rejoinBtn').disabled`), false);
    assert.deepEqual(page.errors, [], '頁面沒有錯誤');
  } finally { await done(); }
});
test('② 正式模式：同樣的桌面 App 對話「在手機接著聊」照常能按', async () => {
  const st = defaultState();
  st.list[0] = { ...st.list[0], canType: false, where: '桌面 App' };
  st.msgsBy[KEY] = { canType: false, alive: true, handoffTargets: ['T'] };
  const { page, done } = await open(st, VIEWS[0]);
  try {
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(`!!document.querySelector('#ro [data-pickto]')`, { what: '按鈕出現' });
    assert.equal(await page.eval(`document.querySelector('#ro [data-pickto]').disabled`), false);
  } finally { await done(); }
});

const BELL = [
  { name: '電腦 Chrome', v: { ...VIEWS[0], ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }, want: /這台電腦會跳通知/, not: /iPhone|手機/ },
  { name: 'iPhone', v: { ...VIEWS[1], ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }, want: /手機會跳通知.*iPhone/ },
];
for (const b of BELL) {
  test(`③ ${b.name}：按鈴鐺（還沒開）的說明用對的裝置講法`, async () => {
    const st = defaultState(); st.caps.push = true;
    const { page, done } = await open(st, b.v);
    try {
      await page.eval(`window.bellState = async () => 'off'`); // 無頭 Chrome 不一定有推播：直接當成「可以開、還沒開」
      await page.eval(`document.getElementById('bell').click()`);
      await page.waitFor(`!document.getElementById('bellTip').hidden`, { what: '說明跳出來' });
      const t = await page.eval(`document.getElementById('bellMsg').textContent`);
      assert.match(t, b.want, t);
      if (b.not) assert.doesNotMatch(t, b.not, t);
    } finally { await done(); }
  });
}

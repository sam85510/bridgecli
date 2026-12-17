// 檢查：右上角選單「自動壓縮」（自動壓縮的開關、壓縮時機做在右上方下拉欄）
// 真的 public/index.html＋假 API＋無頭 Chrome；手機 390、電腦 1440、暗色
// 想留截圖：MENU_SHOTS=<資料夾> node --test tests/page-compact.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

async function open({ width = 390, height = 844, mobile = true, dark = false, kind = 'claude', compact } = {}) {
  const st = defaultState();
  st.caps.quickModelChoices = true;
  st.list[0].kind = kind; st.list[0].acctLabel = 'Work';
  st.model = kind === 'claude' ? 'claude-opus-5-5' : ''; st.modelName = kind === 'claude' ? 'Opus 5.5' : '';
  st.effort = kind === 'claude' ? 'high' : '';
  if (compact) st.compact = compact;
  const api = await startFakeApi(st);
  const page = await B.newPage({ width, height, mobile });
  if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
  await page.eval(`openChat(${JSON.stringify(KEY)})`);
  await page.waitFor(`document.getElementById('app').classList.contains('chatting') && !!document.querySelector('#msgs .bub')`, { what: '對話打開' });
  return { api, page, async done() { await page.close(); await api.close(); } };
}
async function shot(page, name) {
  const dir = process.env.MENU_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
const rect = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; })()`;
const rootVal = `document.querySelector('#mdlMenu [data-sub="cmp"] small')?.textContent`;
// 這一層每個字都看得完整：沒有元素的內容比它自己寬（被截成「…」）
const noCut = `[...document.querySelectorAll('#mdlMenu [data-subp="cmp"] .ml, #mdlMenu [data-subp="cmp"] small, #mdlMenu [data-sub="cmp"] .ml, #mdlMenu [data-sub="cmp"] small, #mdlMenu .cmpnote')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)`;
async function openCmp(page) {
  await page.tap('#mdlBtn');
  await page.waitFor(`!document.getElementById('mdlMenu').hidden`, { what: '選單展開' });
  await page.waitFor(`${rootVal} === '自動' || ${rootVal} === '關' || /K|M/.test(${rootVal} || '')`, { what: '自動壓縮讀到設定' });
  await sleep(220);
  await page.tap('#mdlMenu [data-sub="cmp"]');
  await page.waitFor(`!document.querySelector('#mdlMenu [data-subp="cmp"]').hidden`, { what: '自動壓縮第二層打開' });
  await sleep(220);
}

test('第一層多「自動壓縮」顯示目前值；第二層有開／關、五個時機、寫清楚套用到哪些帳號；字不截斷、在畫面內（手機、電腦、暗色）', async () => {
  for (const [tag, o] of [['手機-亮', {}], ['手機-暗', { dark: true }], ['電腦-亮', { width: 1440, height: 900, mobile: false }]]) {
    const { api, page, done } = await open({ ...o, compact: { enabled: true, window: 350000, shared: ['Work', '工作帳', '備用帳'] } });
    try {
      await openCmp(page);
      assert.equal(await page.eval(rootVal), '350K', tag + '：第一層顯示 350K');
      const q = api.state.calls.find(c => c.path === '/api/compact');
      assert.ok(q, tag + '：打開選單有去讀設定');
      const rows = await page.eval(`[...document.querySelectorAll('#mdlMenu [data-subp="cmp"] [data-cmpon], #mdlMenu [data-subp="cmp"] [data-cmpw]')].map(b => [b.querySelector('.ml').textContent, b.classList.contains('on')])`);
      assert.deepEqual(rows, [['開', true], ['關', false], ['自動', false], ['200K', false], ['350K', true], ['500K', false], ['1M', false]]);
      const note = await page.eval(`document.querySelector('#mdlMenu .cmpnote').textContent`);
      assert.match(note, /Work、工作帳、備用帳/);
      assert.match(note, /所有 Claude 對話/);
      assert.match(note, /Opus 5\.5/);
      assert.deepEqual(await page.eval(noCut), [], tag + '：字沒有被截斷');
      const p = await page.eval(rect('#mdlMenu [data-subp="cmp"]')), W = o.width || 390, H = o.height || 844;
      assert.ok(p.l >= 0 && p.r <= W + 0.5 && p.b <= H, `${tag}：第二層在畫面內（${JSON.stringify(p)}）`);
      await shot(page, `cmp-${tag}`);
      assert.deepEqual(page.errors, [], tag + '：頁面沒有錯誤');
    } finally { await done(); }
  }
});

test('選壓縮時機送 /autocompact、第一層跟著變；關掉先問、寫設定、第一層變「關」；取消就不寫', async () => {
  const { api, page, done } = await open({ compact: { enabled: true, window: 'auto', shared: ['Work'] } });
  try {
    await openCmp(page);
    await page.tap('#mdlMenu [data-cmpw="200k"]');
    await page.waitFor(`document.getElementById('mdlMenu').hidden`, { what: '選完收起' });
    assert.deepEqual(api.state.calls.filter(c => c.path === '/api/cmd').map(c => c.body), [{ key: KEY, cmd: '/autocompact 200k' }]);
    // 關：先跳確認，取消 → 不寫
    await page.eval(`window.__asked = []; window.confirm = t => { window.__asked.push(t); return false; }`);
    await openCmp(page);
    assert.equal(await page.eval(`document.querySelector('#mdlMenu [data-cmpw="200k"]').classList.contains('on')`), true, '剛選的 200K 打勾');
    await page.tap('#mdlMenu [data-cmpon="0"]');
    await sleep(200);
    const asked = await page.eval(`window.__asked`);
    assert.equal(asked.length, 1); assert.match(asked[0], /關掉自動壓縮/); assert.match(asked[0], /Work/);
    assert.equal(api.state.calls.filter(c => c.path === '/api/compact' && c.method === 'POST').length, 0, '取消就不寫');
    // 確定 → 寫
    await page.eval(`window.confirm = () => true`);
    await page.tap('#mdlMenu [data-cmpon="0"]');
    await page.waitFor(`document.getElementById('mdlMenu').hidden`, { what: '關掉後收起' });
    const posts = api.state.calls.filter(c => c.path === '/api/compact' && c.method === 'POST').map(c => c.body);
    assert.deepEqual(posts, [{ key: KEY, model: 'claude-opus-5-5', enabled: false }]);
    await page.tap('#mdlBtn');
    await page.waitFor(`${rootVal} === '關'`, { what: '第一層顯示關' });
    // 開回來：不用確認
    await page.eval(`window.confirm = () => { throw new Error('開不用問'); }`);
    await page.tap('#mdlMenu [data-sub="cmp"]');
    await page.waitFor(`!document.querySelector('#mdlMenu [data-subp="cmp"]').hidden`);
    await sleep(220);
    await page.tap('#mdlMenu [data-cmpon="1"]');
    await page.waitFor(`document.getElementById('mdlMenu').hidden`);
    assert.equal(api.state.compact.enabled, true);
    assert.deepEqual(page.errors, [], '頁面沒有錯誤');
  } finally { await done(); }
});

test('寫不進去時錯誤顯示在選單裡、不收起', async () => {
  const { api, page, done } = await open({ compact: { enabled: true, window: 'auto', shared: ['Work'] } });
  try {
    api.state.compactErr = '設定檔讀不懂，沒有改';
    await page.eval(`window.confirm = () => true`);
    await openCmp(page);
    await page.tap('#mdlMenu [data-cmpon="0"]');
    await page.waitFor(`/設定檔讀不懂/.test(document.getElementById('mdlErr')?.textContent || '')`, { what: '錯誤顯示' });
    assert.equal(await page.eval(`document.getElementById('mdlMenu').hidden`), false);
  } finally { await done(); }
});

test('Codex、Gemini 對話的「自動壓縮」只有時機、沒有開／關', async () => {
  for (const kind of ['codex', 'gemini']) {
    const { page, done } = await open({ kind });
    try {
      await page.tap('#mdlBtn');
      await page.waitFor(`!document.getElementById('mdlMenu').hidden`);
      await sleep(250);
      assert.equal(await page.eval(`!!document.querySelector('#mdlMenu [data-sub="cmp"]')`), true, kind + ' 有自動壓縮時機');
      assert.equal(await page.eval(`document.querySelectorAll('#mdlMenu [data-cmpon]').length`), 0, kind + ' 沒有開／關');
    } finally { await done(); }
  }
});

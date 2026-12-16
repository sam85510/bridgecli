// 檢查：用量總覽 → 用量明細。Claude／Codex／Gemini 分頁籤切換、尖峰那句、每天長條、各帳號／模型／資料夾占比（列前有編號）、
// 7 天／30 天切換、第一次還在算時會等一下再問；電腦版一個畫面裝完（整頁不往下拉），手機一次一塊（下面那排切換）；亮暗色、字至少 16px
// 截圖：UD_SHOTS=<資料夾>
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { prodCaps, sleep } from './lib/instance.mjs';

let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

async function shot(page, name) {
  const dir = process.env.UD_SHOTS; if (!dir) return;
  await sleep(600); // 等長條、淡入動畫跑完
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
// 罐頭資料：Claude 三個帳號（尖峰週二 23 點），Codex、Gemini 各一個
function prov(id, label, series, n, peak, folders, models, note = '') {
  const heat = Array.from({ length: 7 }, (_, d) => Array.from({ length: 24 }, (_, h) => ((d * 7 + h * 3) % 11) * 1e5));
  heat[peak[0]][peak[1]] = 9e6;
  const total = heat.flat().reduce((s, v) => s + v, 0);
  const days = Array.from({ length: n }, (_, i) => ({ d: `12/${i + 1}`, wd: '日一二三四五六'[i % 7], v: Object.fromEntries(series.map((s, j) => [s, (i + 1) * 1e6 / (j + 1)])) }));
  const split = l => l.map(([name, p]) => ({ name, w: total * p / 100 }));
  return { id, label, note, total, heat, peak: { d: peak[0], h: peak[1], w: 9e6 }, days, series, accts: split(series.map((s, j) => [s, [82, 11, 7][j] ?? 100])), models: split(models), folders: split(folders) };
}
function detail(days) {
  return { days, at: Date.now(), providers: [
    prov('claude', 'Claude', ['甲帳', '乙帳', '丙帳'], days, [1, 23], [['02內容', 32], ['07內部', 28], ['05短片', 18], ['04腳本', 12], ['別的視窗派的', 10]], [['claude-opus-5-5', 91], ['claude-haiku-5-5', 6], ['claude-fable-5-2', 3]]),
    prov('codex', 'Codex', ['Codex'], days, [3, 21], [['05短片', 73], ['~/Documents', 13], ['別的視窗派的', 14]], [['gpt-6.2-sol', 63], ['gpt-6.3-astra', 37]]),
    prov('gemini', 'Gemini', ['Gemini'], days, [1, 22], [['別的視窗派的・審稿', 73], ['07內部', 18], ['別的視窗派的・查資料', 9]], [['gemini-4-hydrogen-medium', 72], ['gemini-4-hydrogen-low', 28]], '這台電腦上的紀錄，可能比額度頁算的少'),
  ] };
}
const USAGE = [{ name: '甲帳', week: 43, weekReset: '2026-12-19T10:00:00.000Z', five: null, fiveReset: null }];

for (const [name, w, h, mobile, dark] of [['電腦-亮', 1440, 900, false, false], ['電腦-暗', 1440, 900, false, true], ['手機-亮', 390, 844, true, false], ['手機-暗', 390, 844, true, true]]) test(`用量明細（${name}）`, async () => {
  const st = defaultState(); st.caps.usage = true; st.caps.usageDetail = true; st.usage = USAGE;
  let asked = 0;
  st.usageDetail = days => (++asked === 1 ? { pending: true, days } : detail(days)); // 第一次：還在算
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: w, height: h, mobile });
  if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  try {
    await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('#usage .uring').length === 1`, { what: '用量圓環出現' });
    await page.eval(`document.getElementById('usage').click()`);
    await page.waitFor(`document.getElementById('usageSheet').classList.contains('show') && !document.getElementById('udOpen').hidden`, { what: '總覽打開、有明細鈕' });
    await page.eval(`document.getElementById('udOpen').click()`);
    await page.waitFor(`document.getElementById('udSheet').classList.contains('show') && !document.getElementById('usageSheet').classList.contains('show')`, { what: '換成明細' });
    await page.waitFor(`/正在讀紀錄/.test(document.getElementById('udBody').textContent)`, { what: '第一次還在算' });
    await page.waitFor(`document.querySelectorAll('#udTabs [data-ud]').length === 3`, { timeout: 8000, what: '等一下再問後拿到資料' });
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('#udTabs [data-ud]')].map(b => b.textContent)`), ['Claude', 'Codex', 'Gemini']);
    assert.equal(await page.eval(`document.getElementById('udPeak').textContent`), '最忙：週二 23 點');
    assert.equal(await page.eval(`document.querySelectorAll('.udhm i').length`), 168, '週幾×小時 7×24 格');
    assert.equal(await page.eval(`document.querySelectorAll('.udhm i.pk').length`), 1, '尖峰那格有框');
    assert.equal(await page.eval(`document.querySelectorAll('.udbars .col').length`), 7);
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('[data-sec="acct"] li')].map(l => [...l.children].slice(0, 3).map(c => c.textContent).join(' '))`), ['1 甲帳 82%', '2 乙帳 11%', '3 丙帳 7%']);
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('[data-sec="folder"] li .nm')].map(l => l.textContent)`), ['02內容', '07內部', '05短片', '04腳本', '別的視窗派的']);
    assert.match(await page.eval(`[...document.querySelector('[data-sec="model"] li').children].slice(0, 3).map(c => c.textContent).join(' ')`), /^1 claude-opus-5-5 91%/);
    // 字至少 16px（標題、清單、圖例、時段刻度、日期）
    const small = await page.eval(`[...document.querySelectorAll('#udSheet .udcard *, #udSheet .udsum, #udTabs button, #udDays button, #udSecs button')].filter(e => e.offsetParent && e.childNodes.length && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 16).map(e => e.className + ':' + e.textContent.slice(0, 10))`);
    assert.deepEqual(small, [], '字小於 16px');
    // 不橫捲
    assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), '整頁不橫捲');
    const box = await page.eval(`(() => { const r = document.getElementById('udSheet').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, ih: innerHeight, iw: innerWidth, sh: document.getElementById('udSheet').scrollHeight, ch: document.getElementById('udSheet').clientHeight }; })()`);
    assert.ok(box.top >= 0 && box.bottom <= box.ih + 1 && box.left >= 0 && box.right <= box.iw + 1, '明細面板在畫面內：' + JSON.stringify(box));
    assert.ok(box.sh <= box.ch + 1, '面板本身不往下拉（各區自己捲）：' + JSON.stringify(box));
    if (!mobile) {
      // 電腦：五塊同時看得到，都在面板裡
      const vis = await page.eval(`[...document.querySelectorAll('#udBody [data-sec]')].map(s => { const r = s.getBoundingClientRect(); return r.height > 40 && r.width > 200; })`);
      assert.deepEqual(vis, [true, true, true, true, true], '電腦版五塊都看得到');
      const hm = await page.eval(`(() => { const r = document.querySelector('[data-sec="heat"]').getBoundingClientRect(), p = document.getElementById('udSheet').getBoundingClientRect(); return r.bottom <= p.bottom; })()`);
      assert.ok(hm, '時段圖整塊在面板裡');
    } else {
      // 手機：一次一塊，下面那排切換
      const shown = () => page.eval(`[...document.querySelectorAll('#udBody [data-sec]')].filter(s => getComputedStyle(s).display !== 'none').map(s => s.dataset.sec)`);
      assert.deepEqual(await shown(), ['heat']);
      await shot(page, name + '-1時段');
      for (const s of ['day', 'acct', 'model', 'folder']) {
        await page.eval(`document.querySelector('#udSecs [data-sec="${s}"]').click()`);
        assert.deepEqual(await shown(), [s], '手機切到 ' + s);
      }
      await page.eval(`document.querySelector('#udSecs [data-sec="heat"]').click()`);
    }
    if (!mobile) await shot(page, name + '-Claude');
    // 切到 Codex、Gemini
    await page.eval(`document.querySelector('#udTabs [data-ud="codex"]').click()`);
    await page.waitFor(`document.getElementById('udPeak').textContent === '最忙：週四 21 點'`, { what: 'Codex 尖峰' });
    assert.equal(await page.eval(`document.querySelector('#udTabs .on').textContent`), 'Codex');
    await page.eval(`document.querySelector('#udTabs [data-ud="gemini"]').click()`);
    await page.waitFor(`document.getElementById('udPeak').textContent === '最忙：週二 22 點'`, { what: 'Gemini 尖峰' });
    assert.match(await page.eval(`document.querySelector('.udsum').textContent`), /可能比額度頁算的少/);
    assert.match(await page.eval(`[...document.querySelector('[data-sec="folder"] li').children].slice(0, 3).map(c => c.textContent).join(' ')`), /^1 別的視窗派的・審稿 73%/);
    if (!mobile) await shot(page, name + '-Gemini');
    // 30 天
    await page.eval(`document.querySelector('#udDays [data-days="30"]').click()`);
    await page.waitFor(`document.querySelectorAll('.udbars .col').length === 30`, { what: '30 天長條' });
    assert.ok(st.calls.some(c => c.path === '/api/usage-detail' && c.method === 'GET'), '有問伺服器');
    // 返回總覽、完成關掉
    await page.eval(`document.querySelector('#udSheet [data-udback]').click()`);
    await page.waitFor(`document.getElementById('usageSheet').classList.contains('show') && !document.getElementById('udSheet').classList.contains('show')`, { what: '回總覽' });
    await page.eval(`document.getElementById('udOpen').click()`);
    await page.waitFor(`document.getElementById('udSheet').classList.contains('show')`, { what: '再開明細' });
    await sleep(450);
    await page.eval(`document.querySelector('#udSheet [data-close]').click()`);
    await page.waitFor(`!document.getElementById('udSheet').classList.contains('show') && !document.getElementById('mask').classList.contains('show')`, { what: '按完成關掉' });
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.close(); }
});

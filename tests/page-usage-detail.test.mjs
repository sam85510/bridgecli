// 檢查：用量總覽 → 用量明細。Claude／Codex／Gemini 切換、每天、時段、模型、資料夾、一年、很燒的對話；
// 點時段／日期／帳號會篩選、7／30／90 天、第一次還在算時會等一下再問、立即壓縮；電腦一個畫面裝完，手機用下面那排切換；亮暗色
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
// 罐頭資料：每筆＝一個對話在某天某小時的用量
function prov(id, label, accts, n, peak, models, folders, note = '') {
  const rows = [], at = (o) => rows.push({ h: 0, id: accts[0] + ':a', acct: accts[0], model: models[0], folder: folders[0], title: label + ' 大對話', key: null, ...o });
  at({ w: 9e6, day: n - 1, wd: peak[0], hour: peak[1], key: 'A:1' });
  at({ w: 2e6, day: n - 2, wd: (peak[0] + 6) % 7, hour: 9, id: 'b', acct: accts.at(-1), model: models.at(-1), folder: folders.at(-1), title: label + ' 小對話' });
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0)); rows.forEach(r => heat[r.wd][r.hour] += r.w);
  const total = rows.reduce((s, r) => s + r.w, 0);
  const sum = k => Object.entries(rows.reduce((m, r) => (m[r[k]] = (m[r[k]] || 0) + r.w, m), {})).map(([name, w]) => ({ name, w }));
  const days = Array.from({ length: n }, (_, i) => ({ d: `${1 + Math.floor(i / 28)}/${i % 28 + 1}`, wd: '一二三四五六日'[(i + peak[0] + 70 - ((n - 1) % 7)) % 7], v: { [accts[0]]: rows.filter(r => r.day === i).reduce((s, r) => s + r.w, 0) } }));
  return { id, label, note, total, heat, days, series: accts, accts: sum('acct'), models: sum('model'), folders: sum('folder'), rows, yearStart: '2026-01-01', year: Array.from({ length: 365 }, (_, i) => (i % 9) * 1e6) };
}
const detail = days => ({ days, at: Date.now(), providers: [
  prov('claude', 'Claude', ['甲帳', '乙帳'], days, [1, 23], ['claude-opus-5-5', 'claude-haiku-5-5'], ['Projects', 'Home']),
  prov('codex', 'Codex', ['Codex'], days, [3, 21], ['gpt-a', 'gpt-b'], ['Projects', 'Docs']),
  prov('gemini', 'Gemini', ['Gemini'], days, [1, 22], ['gemini-a'], ['Projects'], '這台電腦上的紀錄，可能比額度頁算的少'),
] });
const USAGE = [{ name: '甲帳', week: 43, weekReset: '2026-12-19T10:00:00.000Z', five: null, fiveReset: null }];
// 用量明細畫在 shadow root 裡
const R = `document.getElementById('udSheet').shadowRoot`;
const $ = sel => `${R}.querySelector(${JSON.stringify(sel)})`, $$ = sel => `[...${R}.querySelectorAll(${JSON.stringify(sel)})]`;

for (const [name, w, h, mobile, dark] of [['電腦-亮', 1440, 900, false, false], ['電腦-暗', 1440, 900, false, true], ['手機-亮', 390, 844, true, false], ['手機-暗', 390, 844, true, true]]) test(`用量明細（${name}）`, async () => {
  const st = defaultState(); st.caps.usage = true; st.caps.usageDetail = true; st.usage = USAGE;
  let asked = 0;
  st.usageDetail = days => (++asked === 1 ? { pending: true, days } : detail(days)); // 第一次：還在算
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: w, height: h, mobile });
  if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  const click = sel => page.eval(`(${$(sel)}.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true })), 1)`);
  const texts = sel => page.eval(`${$$(sel)}.map(e => e.textContent)`);
  const count = (sel, n, what) => page.waitFor(`${$$(sel)}.length === ${n}`, { what });
  try {
    await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('#usage .uring').length === 1`, { what: '用量圓環出現' });
    await page.eval(`document.getElementById('usage').click()`);
    await page.waitFor(`document.getElementById('usageSheet').classList.contains('show') && !document.getElementById('udOpen').hidden`, { what: '總覽打開、有明細鈕' });
    await page.eval(`document.getElementById('udOpen').click()`);
    await page.waitFor(`document.getElementById('udSheet').classList.contains('show') && !document.getElementById('usageSheet').classList.contains('show')`, { what: '換成明細' });
    await page.waitFor(`/正在讀取用量紀錄/.test(${$('#notice')}.textContent)`, { what: '第一次還在算' });
    await count('#dotm [data-cell]', 168, '等一下再問後拿到資料、週幾×小時 7×24 格');
    assert.deepEqual(await texts('#prov button'), ['Claude', 'Codex', 'Gemini']);
    assert.equal(await page.eval(`${$('#peak')}.textContent`), '最忙 週二 23 點');
    assert.equal((await texts('#lolli [data-day]')).length, 7, '七天各一根');
    assert.deepEqual(await texts('#burn .tt'), ['Claude 大對話', 'Claude 小對話'], '很燒的對話由大到小');
    assert.equal((await texts('#burn [data-cmp]')).length, 1, '還開著的才有壓縮鈕');
    assert.equal((await texts('#yr .yc')).length, 365, '一年每天一格');
    assert.match((await texts('#donut'))[0], /opus-5-5/);
    assert.equal((await texts('#bub [data-folder]')).length, 2);
    // 版面：面板在畫面裡、整頁不橫捲
    assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), '整頁不橫捲');
    await sleep(450);
    const box = await page.eval(`(() => { const r = document.getElementById('udSheet').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, ih: innerHeight, iw: innerWidth }; })()`);
    assert.ok(box.top >= -1 && box.bottom <= box.ih + 1 && box.left >= -1 && box.right <= box.iw + 1, '明細面板在畫面內：' + JSON.stringify(box));
    const shown = () => page.eval(`${$$('.bento > .t')}.filter(s => s.getBoundingClientRect().height > 40).map(s => [...s.classList].find(c => c.startsWith('t-')))`);
    if (!mobile) assert.equal((await shown()).length, 7, '電腦版七塊都看得到');
    else for (const [tab, want] of [['time', ['t-hours', 't-year']], ['where', ['t-model', 't-folder']], ['burn', ['t-burn']], ['quota', ['t-quota', 't-days']]]) {
      await click(`#mtabs [data-t="${tab}"]`);
      assert.deepEqual((await shown()).sort(), want.sort(), '手機切到 ' + tab);
      await shot(page, name + '-' + tab);
    }
    if (!mobile) await shot(page, name + '-Claude');
    // 點一個時段＝其他圖一起篩選；點篩選牌清掉
    await click('#dotm [data-cell="1,23"]');
    await count('#burn .tt', 1, '篩到一個對話');
    assert.deepEqual((await texts('#chips .chip')).map(t => t.replace('✕', '')), ['週二 23 點']);
    await click('#chips .chip');
    await count('#burn .tt', 2, '清掉篩選');
    await page.eval(`(() => { const s = ${$('#acctFilter')}; s.value = '乙帳'; s.onchange(); })()`);
    await count('#burn .tt', 1, '依帳號篩選');
    assert.deepEqual(await texts('#burn .tt'), ['Claude 小對話']);
    // 切到 Codex、Gemini
    await click('#prov [data-p="codex"]');
    await page.waitFor(`${$('#peak')}.textContent === '最忙 週四 21 點'`, { what: 'Codex 尖峰' });
    await click('#prov [data-p="gemini"]');
    await page.waitFor(`${$('#peak')}.textContent === '最忙 週二 22 點'`, { what: 'Gemini 尖峰' });
    assert.match(await page.eval(`${$('#totl')}.textContent`), /可能比額度頁算的少/);
    // 30、90 天
    for (const n of [30, 90]) { await click(`#range [data-r="${n}"]`); await count('#lolli [data-day]', n, n + ' 天'); }
    // 返回總覽、完成關掉
    await click('#back');
    await page.waitFor(`document.getElementById('usageSheet').classList.contains('show') && !document.getElementById('udSheet').classList.contains('show')`, { what: '回總覽' });
    await page.eval(`document.getElementById('udOpen').click()`);
    await page.waitFor(`document.getElementById('udSheet').classList.contains('show')`, { what: '再開明細' });
    await sleep(450);
    await click('#done');
    await page.waitFor(`!document.getElementById('udSheet').classList.contains('show') && !document.getElementById('mask').classList.contains('show')`, { what: '按完成關掉' });
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.close(); }
});

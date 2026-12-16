// 檢查：用量那排是小圓環（數字、名字寫完整），點了打開用量總覽，每個帳號一張卡（幾 %、幾點重置、快用完提醒）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { prodCaps } from './lib/instance.mjs';

let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

const USAGE = [
  { name: 'Work', week: 43, weekReset: '2026-12-19T10:00:00.000Z', five: null, fiveReset: null },
  { name: 'Personal', week: 100, weekReset: '2026-12-17T03:00:00.000Z', five: 0, fiveReset: null },
  { name: 'Codex 2', week: 92, weekReset: '2026-12-19T13:14:13+00:00', five: 10, fiveReset: null },
];

for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) test(`用量圓環＋總覽（寬 ${w}）`, async () => {
  const st = defaultState(); st.caps.usage = true; st.usage = USAGE;
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: w, height: h, mobile });
  try {
    await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('#usage .uring').length === 3`, { what: '用量圓環出現' });
    const strip = await page.eval(`[...document.querySelectorAll('#usage .u')].map(u => u.textContent)`);
    assert.deepEqual(strip, ['43Work', '100Personal', '92Codex 2']);
    // 越用越紅：用得越多，圓環和數字越紅（紅色成分越高、藍色越低）
    const rgb = await page.eval(`[...document.querySelectorAll('#usage .uring em')].map(e => { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = getComputedStyle(e).color; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); })`);
    assert.ok(rgb[1][0] > rgb[2][0] && rgb[2][0] > rgb[0][0], '紅色跟著用量變多：' + JSON.stringify(rgb));
    assert.ok(rgb[1][2] < rgb[0][2], '用完的比 43% 的藍色少：' + JSON.stringify(rgb));
    await page.eval(`document.getElementById('usage').click()`);
    await page.waitFor(`document.getElementById('usageSheet').classList.contains('show')`, { what: '總覽打開' });
    const cards = await page.eval(`[...document.querySelectorAll('#ugrid .ucard')].map(c => c.innerText.replace(/\\s+/g, ' ').trim())`);
    assert.equal(cards.length, 3);
    assert.match(cards[0], /43% Work 可以用 12\/19（六）18:00 重置/);
    assert.match(cards[1], /100% Personal 用完了 12\/17（四）11:00 重置 5 小時用了 0%/);
    assert.match(cards[2], /快用完/);
    // 字不能被截成「…」：每張卡的字都沒有超出
    assert.equal(await page.eval(`[...document.querySelectorAll('#ugrid .ucard *, #usage .u small')].filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible').length`), 0);
    await page.eval(`document.querySelector('#usageSheet [data-close]').click()`);
    await page.waitFor(`!document.getElementById('usageSheet').classList.contains('show') && !document.getElementById('mask').classList.contains('show')`, { what: '按完成關掉' });
  } finally { await page.close(); await api.close(); }
});

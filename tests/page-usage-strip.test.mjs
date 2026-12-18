// 檢查：上方用量那排永遠一排（不分兩排、不左右滑）；放不下時先留還有額度的帳號，其他收成「+N 其他」；側欄拉寬就全部回來
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { prodCaps } from './lib/instance.mjs';

let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

const NAMES = ['Work', 'Personal', 'Side', 'Codex', 'Gemini', 'Codex B', 'Gemini B'];
const PCT = [62, 100, 30, 45, 12, 95, 100];
const info = page => page.eval(`(() => { const u = document.getElementById('usage'), items = [...u.querySelectorAll('.u')]; return { names: items.map(i => i.querySelector('small').textContent), more: u.querySelector('.umore em')?.textContent || '', hot: !!u.querySelector('.umore.hi'), rows: new Set(items.map(i => Math.round(i.getBoundingClientRect().top))).size, over: u.scrollWidth > u.clientWidth + 1, cut: items.filter(i => { const s = i.querySelector('small'); return s.scrollWidth > i.clientWidth + 1; }).length }; })()`);

for (const [label, w, mobile, lw, expect] of [
  ['手機 390', 390, true, 0, { names: NAMES, more: '' }],
  ['電腦側欄預設 360', 1440, false, 360, { names: NAMES, more: '' }],
  // 最窄：放 5 格 → 4 個還有額度的（照順序）＋「+3」；用完的 Personal、Gemini B 先收；Codex B 95% 也收進去所以 +3 變紅
  ['電腦側欄最窄 260', 1440, false, 260, { names: ['Work', 'Side', 'Codex', 'Gemini', '其他'], more: '+3', hot: true }],
]) test(`上方用量一排（${label}）`, async () => {
  const st = defaultState(); st.caps.usage = true; st.usage = NAMES.map((name, i) => ({ name, week: PCT[i], weekReset: null, five: null, fiveReset: null })); st.usageOrder = null;
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: w, height: 900, mobile });
  try {
    await page.goto(api.url); await page.eval(`localStorage.removeItem('buorder'); localStorage.removeItem('buhide'); ${lw ? `localStorage.setItem('blw','${lw}')` : ''}`); await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('#usage .uring').length >= 5`, { what: '用量圓環出現' }); if (lw) await page.waitFor(`document.querySelector('#list').offsetWidth === ${lw} && !document.querySelector('#app').getAnimations().some(a=>a.playState==='running')`, {what:'側欄已套用儲存的寬度'});
    await page.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    const r = await info(page);
    assert.deepEqual(r.names, expect.names);
    assert.equal(r.more, expect.more);
    if (expect.hot != null) assert.equal(r.hot, expect.hot, '藏起來的有快用完 → 「+N」變紅');
    assert.equal(r.rows, 1, '只有一排'); assert.equal(r.over, false, '不用左右滑'); assert.equal(r.cut, 0, '名字沒被切');
    if (lw === 260) {
      // 拖寬側欄 → 全部回來
      await page.eval(`(() => { const s = document.getElementById('split'); const r = s.getBoundingClientRect(), x = r.left + r.width / 2, y = 400; s.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, bubbles: true, pointerId: 1 })); window.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: y, bubbles: true, pointerId: 1 })); s.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: y, bubbles: true, pointerId: 1 })); window.dispatchEvent(new PointerEvent('pointerup', { clientX: 400, clientY: y, bubbles: true, pointerId: 1 })); s.dispatchEvent(new PointerEvent('pointerup', { clientX: 400, clientY: y, bubbles: true, pointerId: 1 })); })()`);
      await page.waitFor(`document.querySelectorAll('#usage .u').length === 7 && !document.querySelector('#usage .umore')`, { what: '側欄拉寬後 7 個都出現' });
      assert.equal((await info(page)).rows, 1);
    }
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.close(); }
});

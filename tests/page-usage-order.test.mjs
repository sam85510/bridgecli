// 檢查：用量總覽按住卡片拖拉可以換順序（滑鼠直接拖、手機按住 0.3 秒再拖），上方那排跟著同一個順序，重新整理後還記得，另一台裝置也同順序（存伺服器）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { prodCaps } from './lib/instance.mjs';

let B;
before(async () => { assert.equal(await prodCaps(), 200, '跑測試前正式機 3100 要活著'); B = await launchChrome(); });
after(async () => { await B?.close(); assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常'); });

const USAGE = ['Work', 'Personal', 'Side', 'Codex', 'Codex B', 'Gemini'].map((name, i) => ({ name, week: 10 + i * 15, weekReset: '2026-12-19T10:00:00.000Z', five: null, fiveReset: null }));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const center = (page, sel) => page.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const cards = page => page.eval(`[...document.querySelectorAll('#ugrid .ucard')].map(c => c.dataset.un)`);
const strip = page => page.eval(`[...document.querySelectorAll('#usage .u small')].map(e => e.textContent)`);

async function drag(page, from, to, touch) {
  const a = await center(page, `#ugrid .ucard[data-un="${from}"]`), b = await center(page, `#ugrid .ucard[data-un="${to}"]`);
  if (touch) {
    const T = (type, p) => page.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y }] : [] });
    await T('touchStart', a); await sleep(450);
    for (let i = 1; i <= 8; i++) { await T('touchMove', { x: a.x + (b.x - a.x) * i / 8, y: a.y + (b.y - a.y) * i / 8 }); await sleep(30); }
    await T('touchEnd');
  } else {
    const M = (type, p) => page.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await M('mousePressed', a);
    for (let i = 1; i <= 8; i++) { await M('mouseMoved', { x: a.x + (b.x - a.x) * i / 8, y: a.y + (b.y - a.y) * i / 8 }); await sleep(30); }
    await M('mouseReleased', b);
  }
  await sleep(300);
}

for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) test(`用量總覽拖拉排順序（寬 ${w}）`, async () => {
  const st = defaultState(); st.caps.usage = true; st.usage = USAGE; st.usageOrder = null;
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: w, height: h, mobile });
  try {
    await page.goto(api.url);
    await page.eval(`localStorage.removeItem('buorder')`);
    await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('#usage .uring').length === 6`, { what: '用量圓環出現' });
    await page.eval(`document.getElementById('usage').click()`);
    await page.waitFor(`document.getElementById('usageSheet').classList.contains('show') && document.querySelectorAll('#ugrid .ucard').length === 6`, { what: '總覽打開' });
    await sleep(400);
    assert.equal(await page.eval(`document.getElementById('uHint').hidden`), false, '有提示可以拖');
    assert.deepEqual(await cards(page), ['Work', 'Personal', 'Side', 'Codex', 'Codex B', 'Gemini']);
    // 總覽不要還要往下拉才看到下面的東西 → 整個總覽一個畫面裝完
    assert.ok(await page.eval(`(() => { const s = document.getElementById('usageSheet'); return s.scrollHeight <= s.clientHeight + 1; })()`), '總覽不用往下拉');
    await drag(page, 'Gemini', 'Work', mobile);
    assert.deepEqual(await cards(page), ['Gemini', 'Work', 'Personal', 'Side', 'Codex', 'Codex B'], '拖到最前面');
    assert.deepEqual(await strip(page), ['Gemini', 'Work', 'Personal', 'Side', 'Codex', 'Codex B'], '上方那排跟著換');
    await drag(page, 'Work', 'Codex', mobile);
    assert.deepEqual(await cards(page), ['Gemini', 'Personal', 'Side', 'Codex', 'Work', 'Codex B'], '往後拖');
    assert.equal(await page.eval(`document.querySelectorAll('.ucard.udrag, .ucard.uhold').length`), 0, '放開後沒留下拖的樣子');
    if (mobile) {
      // 手指一按就滑（沒按滿 0.3 秒）＝捲動，不能換順序
      const a = await center(page, '#ugrid .ucard[data-un="Personal"]');
      const T = (type, p) => page.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
      await T('touchStart', a); for (let i = 1; i <= 5; i++) { await T('touchMove', { x: a.x, y: a.y - i * 20 }); await sleep(20); } await T('touchEnd'); await sleep(500);
      assert.deepEqual(await cards(page), ['Gemini', 'Personal', 'Side', 'Codex', 'Work', 'Codex B'], '快速滑動不算拖');
    }
    // 重新整理還記得；新帳號接在最後
    st.usage = [...USAGE, { name: '新帳號', week: 5, weekReset: null, five: null, fiveReset: null }];
    await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('#usage .uring').length === 7`, { what: '重新整理後出現' });
    assert.deepEqual(await strip(page), ['Gemini', 'Personal', 'Side', 'Codex', 'Work', 'Codex B', '新帳號']);
    assert.deepEqual(st.usageOrder, ['Gemini', 'Personal', 'Side', 'Codex', 'Work', 'Codex B'], '順序有存到伺服器');
    // 另一台裝置（清掉本機記憶）打開，也是同一個順序
    const other = await B.newPage({ width: mobile ? 1440 : 390, height: 900, mobile: !mobile });
    try {
      await other.goto(api.url); await other.eval(`localStorage.removeItem('buorder')`); await other.goto(api.url);
      await other.waitFor(`document.querySelectorAll('#usage .uring').length === 7`, { what: '另一台出現' });
      assert.deepEqual(await strip(other), ['Gemini', 'Personal', 'Side', 'Codex', 'Work', 'Codex B', '新帳號'], '另一台同順序');
    } finally { await other.close(); }
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.close(); }
});

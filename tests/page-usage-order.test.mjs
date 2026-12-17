// 檢查：用量總覽按住卡片拖拉可以換順序（滑鼠直接拖、手機按住 0.3 秒再拖），上方那排跟著同一個順序，重新整理後還記得，另一台裝置也同順序（存伺服器）
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { waitFor } from './lib/instance.mjs';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';

let B;
before(async () => { B = await launchChrome(); });
after(async () => { await B?.close(); });

const USAGE = ['Work', 'Personal', 'Side', 'Codex', 'Codex B', 'Gemini'].map((name, i) => ({ name, week: 10 + i * 15, weekReset: '2026-12-19T10:00:00.000Z', five: null, fiveReset: null }));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const center = (page, sel) => page.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
const cards = page => page.eval(`[...document.querySelectorAll('#ugrid .ucard')].map(c => c.dataset.un)`);
const strip = page => page.eval(`[...document.querySelectorAll('#usage .u small')].map(e => e.textContent)`);

// 開面板和換位都會跑動畫，先等畫面位置固定再量中心點。
async function settled(page) {
  await page.waitFor(`!document.querySelector('#ugrid .udrag, #ugrid .uhold') &&
    !document.querySelector('#usageSheet').getAnimations({ subtree: true })
      .some(a => a.playState === 'running' && a.effect.getTiming().iterations !== Infinity)`,
    { what: '拖曳結束、面板與卡片動畫完成' });
}

async function drag(page, st, from, to, touch) {
  await settled(page);
  const previous = st.usageOrder;
  const a = await center(page, `#ugrid .ucard[data-un="${from}"]`), b = await center(page, `#ugrid .ucard[data-un="${to}"]`);
  if (touch) {
    const T = (type, p) => page.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y }] : [] });
    await T('touchStart', a);
    await page.waitFor(`document.querySelector('#ugrid .ucard.udrag')?.dataset.un === ${JSON.stringify(from)}`,
      { timeout: 2000, what: '長按後進入拖曳 ' + from });
    for (let i = 1; i <= 8; i++) { await T('touchMove', { x: a.x + (b.x - a.x) * i / 8, y: a.y + (b.y - a.y) * i / 8 }); await sleep(30); }
    await T('touchEnd');
  } else {
    const M = (type, p) => page.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await M('mousePressed', a);
    for (let i = 1; i <= 8; i++) { await M('mouseMoved', { x: a.x + (b.x - a.x) * i / 8, y: a.y + (b.y - a.y) * i / 8 }); await sleep(30); }
    await M('mouseReleased', b);
  }
  // 放開後 API 非同步寫入，等這次寫入完成才開始下一次拖曳或重新整理。
  await waitFor(() => st.usageOrder !== previous, { timeout: 4000, what: '伺服器收到 ' + from + ' 的新排序' });
  await settled(page);
  assert.deepEqual(st.usageOrder, await cards(page), '伺服器與卡片順序一致');
}

for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) test(`用量總覽拖拉排順序（寬 ${w}）`, async () => {
  const st = defaultState(); st.caps.usage = true; st.usage = USAGE; st.usageOrder = null;
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: w, height: h, mobile });
  try {
    // 在第一次載入前清除，避免舊順序被 loadUsage 自動送回假伺服器。
    await page.send('Storage.clearDataForOrigin', { origin: new URL(api.url).origin, storageTypes: 'local_storage' });
    await page.goto(api.url);
    await page.waitFor(`document.querySelectorAll('#usage .uring').length === 6`, { what: '用量圓環出現' });
    await page.eval(`document.getElementById('usage').click()`);
    await page.waitFor(`document.getElementById('usageSheet').classList.contains('show') && document.querySelectorAll('#ugrid .ucard').length === 6`, { what: '總覽打開' });
    await settled(page);
    assert.equal(await page.eval(`document.getElementById('uHint').hidden`), false, '有提示可以拖');
    assert.deepEqual(await cards(page), ['Work', 'Personal', 'Side', 'Codex', 'Codex B', 'Gemini']);
    // 總覽不要還要往下拉才看到下面的東西 → 整個總覽一個畫面裝完
    assert.ok(await page.eval(`(() => { const s = document.getElementById('usageSheet'); return s.scrollHeight <= s.clientHeight + 1; })()`), '總覽不用往下拉');
    await drag(page, st, 'Gemini', 'Work', mobile);
    assert.deepEqual(await cards(page), ['Gemini', 'Work', 'Personal', 'Side', 'Codex', 'Codex B'], '拖到最前面');
    assert.deepEqual(await strip(page), ['Gemini', 'Work', 'Personal', 'Side', 'Codex', 'Codex B'], '上方那排跟著換');
    await drag(page, st, 'Work', 'Codex', mobile);
    assert.deepEqual(await cards(page), ['Gemini', 'Personal', 'Side', 'Codex', 'Work', 'Codex B'], '往後拖');
    assert.equal(await page.eval(`document.querySelectorAll('.ucard.udrag, .ucard.uhold').length`), 0, '放開後沒留下拖的樣子');
    if (mobile) {
      // 手指一按就滑（沒按滿 0.3 秒）＝捲動，不能換順序
      const saved = st.usageOrder;
      const a = await center(page, '#ugrid .ucard[data-un="Personal"]');
      const T = (type, p) => page.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
      await T('touchStart', a); for (let i = 1; i <= 5; i++) { await T('touchMove', { x: a.x, y: a.y + i * 20 }); await sleep(20); } await T('touchEnd');
      await settled(page);
      assert.equal(st.usageOrder, saved, '快速滑動不應送出排序');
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
      await other.send('Storage.clearDataForOrigin', { origin: new URL(api.url).origin, storageTypes: 'local_storage' });
      await other.goto(api.url);
      await other.waitFor(`document.querySelectorAll('#usage .uring').length === 7`, { what: '另一台出現' });
      assert.deepEqual(await strip(other), ['Gemini', 'Personal', 'Side', 'Codex', 'Work', 'Codex B', '新帳號'], '另一台同順序');
    } finally { await other.close(); }
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.close(); }
});

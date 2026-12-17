// 手機：對話頁往右滑回清單。真的 public/index.html＋假 API＋無頭 Chrome
// 想留截圖：SWIPE_SHOTS=<資料夾>
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState, KEY } from './lib/fakeapi.mjs';
import { sleep } from './lib/instance.mjs';

let B;
before(async () => { B = await launchChrome(); });
after(async () => { await B?.close(); });

async function open() {
  const st = defaultState();
  st.items = [{ r: 'ai', t: '第一句\n\n|' + '很長的欄位名稱|'.repeat(12) + '\n|' + '---|'.repeat(12) + '\n|' + '內容|'.repeat(12) + '\n\n最後一句', ts: new Date(Date.now() - 60000).toISOString() }];
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: 390, height: 844, mobile: true });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key="${KEY}"]')`, { what: '清單' });
  await enter(page);
  return { page, async done() { await page.close(); await api.close(); } };
}
async function enter(page) {
  await page.tap(`.item[data-key="${KEY}"]`);
  await page.waitFor(`/最後一句/.test(document.getElementById('msgs').textContent)`, { what: '對話打開' });
  await sleep(350);
}
const touch = (page, type, x, y) => page.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
async function swipe(page, from, to, { hold, ms = 16 } = {}) {
  await touch(page, 'touchStart', ...from);
  for (let i = 1; i <= 12; i++) { await touch(page, 'touchMove', from[0] + (to[0] - from[0]) * i / 12, from[1] + (to[1] - from[1]) * i / 12); await sleep(ms); }
  if (hold) await hold();
  await touch(page, 'touchEnd');
  await sleep(700);
}
const inChat = page => page.eval(`document.getElementById('app').classList.contains('chatting')`);
const rest = page => page.eval(`(() => { const a = document.getElementById('app'), c = document.getElementById('chat'); return !a.classList.contains('swiping') && !a.classList.contains('swgo') && !c.style.transform; })()`);

test('往右滑：對話頁跟著手指走、下面看得到清單，放開就回清單；再點進去照常', async () => {
  const { page, done } = await open();
  try {
    await swipe(page, [120, 600], [330, 610], { hold: async () => {
      const m = await page.eval(`(() => { const c = document.getElementById('chat').getBoundingClientRect(), l = document.getElementById('list').getBoundingClientRect(), hit = document.elementFromPoint(30, 400); return { left: c.left, w: c.width, lw: l.width, list: !!hit.closest('#list'), wide: document.documentElement.scrollWidth }; })()`);
      assert.ok(m.left > 120, '對話頁有跟著走 ' + m.left);
      assert.deepEqual([m.w, m.lw, m.list, m.wide], [390, 390, true, 390]);
      if (process.env.SWIPE_SHOTS) { fs.mkdirSync(process.env.SWIPE_SHOTS, { recursive: true }); const { data } = await page.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(process.env.SWIPE_SHOTS, 'swipe.png'), Buffer.from(data, 'base64')); }
    } });
    assert.equal(await inChat(page), false); assert.equal(await rest(page), true);
    assert.equal(await page.eval(`!!history.state?.chat`), false);
    await enter(page);
    assert.equal(await inChat(page), true);
    assert.equal(Math.round(await page.eval(`document.getElementById('chat').getBoundingClientRect().left`)), 0);
  } finally { await done(); }
});

test('只滑一點點彈回來；往左、上下、在可以左右捲的表格上、在打字框上滑都不會離開對話', async () => {
  const { page, done } = await open();
  try {
    const box = sel => page.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
    const code = await box('#msgs .md-table'), inp = await box('#input');
    for (const [name, from, to, opt] of [
      ['一點點', [120, 600], [190, 602], { ms: 40 }], ['往左', [330, 600], [80, 600]], ['上下', [200, 650], [230, 350]],
      ['表格', [code.x, code.y], [code.x + 250, code.y]], ['打字框', [inp.x, inp.y], [inp.x + 220, inp.y]],
    ]) {
      await swipe(page, from, to, opt);
      assert.equal(await inChat(page), true, name); assert.equal(await rest(page), true, name);
    }
  } finally { await done(); }
});

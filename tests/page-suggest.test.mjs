// 建議下一句：Claude 終端機輸入框的灰字建議 → 輸入框上方一顆小按鈕，點了只填進輸入框、不送出
// 真的 public/index.html＋假 API＋無頭 Chrome；手機 390、電腦 1440，亮色、暗色各一次
// 想留截圖：SUGGEST_SHOTS=<資料夾> node --test tests/page-suggest.test.mjs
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

const LONG = '把 add.py 改成也支援三個數字相加，然後補上單元測試，跑過之後把結果整理成一段給我看，最後再提醒我要不要推上去，推之前先跟我確認一次版本號和改了哪些檔';
async function open(v) {
  const st = defaultState();
  st.items = [{ r: 'ai', t: '好，add.py 寫好了', ts: new Date(Date.now() - 60000).toISOString() }];
  const api = await startFakeApi(st);
  const page = await B.newPage({ width: v.width, height: v.height, mobile: v.mobile });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: v.dark ? 'dark' : 'light' }] });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key="${KEY}"]')`, { what: '清單出現對話' });
  await page.eval(`localStorage.removeItem('bdrafts')`);
  return { api, page, async done() { await page.close(); await api.close(); } };
}
async function shot(page, name) {
  const dir = process.env.SUGGEST_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
const noPageScroll = `document.documentElement.scrollHeight <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth`;
const rect = sel => `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; })()`;
const shown = `!document.getElementById('sugRow').hidden`;

const VIEWS = [
  { name: '手機 390 亮色', width: 390, height: 844, mobile: true, dark: false },
  { name: '手機 390 暗色', width: 390, height: 844, mobile: true, dark: true },
  { name: '電腦 1440 亮色', width: 1440, height: 900, mobile: false, dark: false },
  { name: '電腦 1440 暗色', width: 1440, height: 900, mobile: false, dark: true },
];
for (const v of VIEWS) {
  const tag = `${v.width}-${v.dark ? '暗' : '亮'}`;
  test(`${v.name}：有建議句 → 輸入框上方一顆按鈕，字太長截短；點了填進全文、不送出；在跑時不顯示`, async () => {
    const { api, page, done } = await open(v);
    try {
      api.state.msgsBy[KEY] = { suggest: LONG, status: 'idle' };
      await page.tap(`.item[data-key="${KEY}"]`);
      await page.waitFor(`!document.getElementById('composer').hidden && /add.py 寫好了/.test(document.getElementById('msgs').textContent)`, { what: '對話打開' });
      await page.waitFor(shown, { timeout: 8000, what: '出現建議按鈕' });
      await sleep(450);
      const label = await page.eval(`document.getElementById('sugTxt').textContent`);
      assert.ok(label.endsWith('…') && label.length <= 61, '按鈕字截短：' + label);
      assert.equal(await page.eval(`document.getElementById('sugBtn').title`), LONG, '滑過去看得到全文');
      const b = await page.eval(rect('#sugBtn')), c = await page.eval(rect('#composer'));
      assert.ok(b.l >= 0 && b.r <= v.width + 0.5, `按鈕在畫面內：${JSON.stringify(b)}`);
      assert.ok(b.h >= 32, `按鈕夠高好點：${JSON.stringify(b)}`);
      assert.ok(b.b <= c.t + 1, `按鈕在輸入框上方：${JSON.stringify({ b, c })}`);
      const st = await page.eval(`(() => { const s = getComputedStyle(document.querySelector('#sugBtn span')); return { ov: s.overflow, to: s.textOverflow, ws: s.whiteSpace, fg: getComputedStyle(document.getElementById('sugBtn')).color, bg: getComputedStyle(document.getElementById('sugBtn')).backgroundColor }; })()`);
      assert.equal(st.ws, 'nowrap', '一行，不折成好幾行'); assert.equal(st.to, 'ellipsis');
      assert.notEqual(st.fg, st.bg, '字色和底色不一樣');
      assert.equal(await page.eval(noPageScroll), true, '整頁不往下拉、不橫捲');
      await shot(page, `${tag}-1-有建議`);
      // 點了：只填進輸入框，不送出
      await page.tap('#sugBtn');
      await sleep(250);
      assert.equal(await page.eval(`document.getElementById('input').value`), LONG, '填進去的是全文');
      assert.equal(await page.eval(`document.getElementById('sendBtn').disabled`), false, '可以按送出（但不會自己送）');
      assert.ok(!api.state.calls.some(c => c.path === '/api/send'), '不會自己送出');
      assert.equal(await page.eval(shown), false, '框裡有字了，按鈕收起來');
      await shot(page, `${tag}-2-點了之後`);
      // 清掉字 → 按鈕回來；對話在跑 → 不顯示
      await page.eval(`(() => { const i = document.getElementById('input'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
      assert.equal(await page.eval(shown), true, '框清空，按鈕回來');
      api.state.msgsBy[KEY] = { suggest: LONG, status: 'busy' };
      await page.waitFor(`document.getElementById('sugRow').hidden`, { timeout: 8000, what: '在跑時按鈕收起來' });
      // 沒有建議句 → 不顯示
      api.state.msgsBy[KEY] = { suggest: '', status: 'idle' };
      await sleep(3500);
      assert.equal(await page.eval(shown), false, '沒有建議句不顯示');
      // 短的建議句不加「…」
      api.state.msgsBy[KEY] = { suggest: '現在寫測試', status: 'idle' };
      await page.waitFor(shown, { timeout: 8000, what: '短建議出現' });
      assert.equal(await page.eval(`document.getElementById('sugTxt').textContent`), '現在寫測試');
      assert.ok(!api.state.calls.some(c => c.path === '/api/send'), '整段都沒有送出');
      assert.deepEqual(page.errors, [], '頁面沒有錯誤');
    } finally { await done(); }
  });
}

test('手機 390：在問人（wait）、看 CLI、對話關了、排隊中 → 都不顯示建議按鈕', async () => {
  const { api, page, done } = await open(VIEWS[0]);
  try {
    api.state.msgsBy[KEY] = { suggest: '現在寫測試', status: 'idle' };
    await page.tap(`.item[data-key="${KEY}"]`);
    await page.waitFor(shown, { timeout: 8000, what: '出現建議按鈕' });
    api.state.msgsBy[KEY] = { suggest: '現在寫測試', status: 'idle', wait: true };
    await page.waitFor(`document.getElementById('sugRow').hidden`, { timeout: 8000, what: '在問人時收起來' });
    api.state.msgsBy[KEY] = { suggest: '現在寫測試', status: 'idle', queue: [{ id: 'q1', text: '排隊的字' }] };
    await sleep(3500);
    assert.equal(await page.eval(shown), false, '有排隊時不顯示');
    api.state.msgsBy[KEY] = { suggest: '現在寫測試', status: 'idle' };
    await page.waitFor(shown, { timeout: 8000, what: '又出現' });
    await page.eval(`VIEW = 'term'; setView()`);
    assert.equal(await page.eval(shown), false, '看 CLI 時不顯示');
    await page.eval(`VIEW = 'clean'; setView()`);
    api.state.msgsBy[KEY] = { suggest: '現在寫測試', alive: false, canType: false, status: 'gone' };
    await page.waitFor(`!document.getElementById('rejoin').hidden`, { timeout: 8000, what: '對話關了' });
    assert.equal(await page.eval(shown), false, '關掉的對話不顯示');
    assert.deepEqual(page.errors, [], '頁面沒有錯誤');
  } finally { await done(); }
});

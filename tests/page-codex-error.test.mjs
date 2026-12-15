// 12/15 Codex 額度用完等錯誤：聊天畫面那則用紅字（錯誤樣式），清單那列有「額度用完」標籤
// 想留截圖：CERR_SHOTS=<資料夾> node --test tests/page-codex-error.test.mjs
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
async function shot(page, name) {
  const dir = process.env.CERR_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
const ERR = '⚠ Codex 額度用完了，這句沒有回應。要等到 Dec 19th, 2026 9:14 PM 才能再用。';

test('手機 390 亮暗、電腦 1440：錯誤那則紅字、一般 AI 回覆不紅；清單那列有「額度用完」', async () => {
  for (const [name, width, height, mobile, dark] of [['1-手機-亮', 390, 844, true, false], ['2-手機-暗', 390, 844, true, true], ['3-電腦-亮', 1440, 900, false, false]]) {
    const st = defaultState();
    st.list = [{ ...st.list[0], kind: 'codex', acctLabel: 'Codex', title: 'Codex 測試', last: ERR, err: 'quota' }];
    st.items = [
      { r: 'ai', t: '上一則正常回覆', ts: new Date(Date.now() - 90000).toISOString() },
      { r: 'me', t: '只回兩個字：收到', ts: new Date(Date.now() - 60000).toISOString() },
      { r: 'ai', t: ERR, ts: new Date().toISOString(), err: 'quota' },
    ];
    const api = await startFakeApi(st);
    const page = await B.newPage({ width, height, mobile });
    if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    try {
      await page.goto(api.url);
      await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
      const chip = await page.eval(`document.querySelector('.item[data-key] .chip.c-err')?.textContent || ''`);
      assert.equal(chip, '額度用完', name + '：清單那列要有額度用完標籤');
      await page.eval(`openChat(${JSON.stringify(KEY)})`);
      await page.waitFor(`document.querySelectorAll('#msgs .bub.ai').length >= 2`, { what: name + ' 訊息出現' });
      await sleep(300);
      const g = await page.eval(`(() => { const all = [...document.querySelectorAll('#msgs .bub.ai')]; const e = all.find(b => b.classList.contains('err')), ok = all.find(b => !b.classList.contains('err')); const hot = getComputedStyle(document.documentElement).getPropertyValue('--hot').trim(); const tmp = document.createElement('i'); tmp.style.color = hot; document.body.appendChild(tmp); const hotRGB = getComputedStyle(tmp).color; tmp.remove(); return { n: all.filter(b => b.classList.contains('err')).length, txt: e?.textContent || '', ec: e ? getComputedStyle(e).color : '', oc: ok ? getComputedStyle(ok).color : '', hotRGB, er: e?.getBoundingClientRect().right, iw: innerWidth, docW: document.documentElement.scrollWidth }; })()`);
      assert.equal(g.n, 1, name + '：只有錯誤那則是錯誤樣式');
      assert.match(g.txt, /額度用完了/);
      assert.equal(g.ec, g.hotRGB, name + '：錯誤那則是紅字');
      assert.notEqual(g.oc, g.hotRGB, name + '：一般回覆不是紅字');
      assert.ok(g.er <= g.iw + 0.5 && g.docW <= g.iw, name + '：在畫面內、不橫捲');
      await shot(page, name);
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); await api.close(); }
  }
});

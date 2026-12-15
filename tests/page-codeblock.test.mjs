// 檢查：AI 回覆裡的程式碼區塊有很長、沒空白的網址時，不能撐破泡泡（手機截圖：字跑到泡泡外面、右邊被切掉）
// 想留截圖：CODE_SHOTS=<資料夾> node --test tests/page-codeblock.test.mjs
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
const URL200 = 'https://example.com/' + 'a1b2c3d4e5'.repeat(18); // 200 字、沒有空白
async function shot(page, name) {
  const dir = process.env.CODE_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}

test('手機 390、電腦 1440：程式碼區塊裡 200 字長網址，泡泡和 pre 都不超出、整頁不橫捲；複製的是原文', async () => {
  for (const [name, width, height, mobile, dark] of [['1-手機-亮-長網址', 390, 844, true, false], ['2-手機-暗-長網址', 390, 844, true, true], ['3-電腦-亮-長網址', 1440, 900, false, false]]) {
    assert.equal(URL200.length, 200);
    const st = defaultState();
    st.items = [{ r: 'ai', t: '網址在這：\n\n```\n' + URL200 + '\n```\n\n點上面複製。', ts: new Date().toISOString() }];
    const api = await startFakeApi(st);
    const page = await B.newPage({ width, height, mobile });
    if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    try {
      await page.goto(api.url);
      await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
      await page.eval(`openChat(${JSON.stringify(KEY)})`);
      await page.waitFor(`!!document.querySelector('#msgs .ai .cblk pre')`, { what: name + ' 程式碼區塊出現' });
      await sleep(400);
      const g = await page.eval(`(() => { const b = document.querySelector('#msgs .bub.ai'), p = b.querySelector('.cblk pre'), m = document.getElementById('msgs').getBoundingClientRect(), br = b.getBoundingClientRect(), pr = p.getBoundingClientRect(); return { br: br.right, pr: pr.right, mr: m.right, pw: p.clientWidth, psw: p.scrollWidth, docW: document.documentElement.scrollWidth, iw: innerWidth, txt: p.textContent }; })()`);
      assert.ok(g.br <= g.iw + 0.5 && g.br <= g.mr + 0.5, `${name}：泡泡右緣在畫面內（${g.br} / ${g.iw}）`);
      assert.ok(g.pr <= g.br + 0.5, `${name}：pre 在泡泡內（${g.pr} / ${g.br}）`);
      assert.ok(g.psw <= g.pw + 1, `${name}：pre 不橫向溢出（scrollWidth ${g.psw} / ${g.pw}）`);
      assert.ok(g.docW <= g.iw, `${name}：整頁不橫捲`);
      assert.equal(g.txt, URL200, '區塊內容是原文（複製鈕拿 textContent，換行只是顯示）');
      await shot(page, name);
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); await api.close(); }
  }
});

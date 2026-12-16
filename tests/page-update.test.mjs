// 檢查：頁面換新版的提醒
// 底部條「有新版本」下面寫完整的這次改了什麼；重新整理後、跟上次看過的不一樣時跳一張「已更新」卡，整句寫完、按「知道了」才收
// 想留截圖：UPD_SHOTS=<資料夾> node --test tests/page-update.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome } from './lib/cdp.mjs';
import { startFakeApi, defaultState } from './lib/fakeapi.mjs';
import { sleep, prodCaps } from './lib/instance.mjs';

const HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'index.html'), 'utf8').replaceAll('__BRIDGE_APP_NAME__', '測試交接');
const NOTE = (HTML.match(/<meta name="bridge-note" content="([^"]*)"/) || [])[1] || '';
const LONG = '這是一句故意寫很長很長的更新說明，用來看提醒會不會被截斷到看不懂，或是把整個畫面撐爆，手機上要能換行';
const withNote = n => HTML.replace(/(<meta name="bridge-note" content=")[^"]*(")/, `$1${n}$2`);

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
  const dir = process.env.UPD_SHOTS; if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data, 'base64'));
}
async function open({ width = 390, height = 844, mobile = true, dark = false, html, seen } = {}) {
  const st = defaultState(); if (html) st.html = html;
  const api = await startFakeApi(st);
  const page = await B.newPage({ width, height, mobile });
  if (dark) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await page.goto(api.url);
  await page.waitFor(`!!document.querySelector('.item[data-key]')`, { what: '清單出現對話' });
  if (seen !== undefined) { // 模擬「上次看過的是哪一句」再重新整理
    await page.eval(`localStorage.setItem('bnote', ${JSON.stringify(seen)})`);
    await page.goto(api.url);
    await page.waitFor(`!!document.querySelector('.item[data-key]')`);
  }
  return { api, page, async done() { await page.close(); await api.close(); } };
}

test('bridge-note 有寫、一件一行（400 字內）、不是舊的那句', () => {
  assert.ok(NOTE.length > 0 && NOTE.length <= 400, `bridge-note 一句一件、用；分開（現在 ${NOTE.length} 字：${NOTE}）`);
  assert.ok(!NOTE.includes('看畫面'), '不是之前一直沒改的那句');
  assert.match(HTML, /每次發版都要改下面這句 bridge-note/, '頁首有提醒發版要改的註解');
});

test('note 沒變：重新整理後不跳「已更新」', async () => {
  const { page, done } = await open({ seen: NOTE });
  try {
    await sleep(1500);
    assert.equal(await page.eval(`!!document.getElementById('updnote')`), false, '一樣的話不再跳');
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test('第一次打開（沒看過任何一句）：不跳「已更新」', async () => {
  const { page, done } = await open();
  try {
    await sleep(1500);
    assert.equal(await page.eval(`!!document.getElementById('updnote')`), false);
  } finally { await done(); }
});

test('note 變了：重新整理後跳一張「已更新」卡，整句寫完不截斷、不超出畫面，按知道了收起；再整理不再跳', async () => {
  for (const [name, o] of [['1-手機-亮-已更新', {}], ['2-手機-暗-已更新長句', { dark: true, html: withNote(LONG) }], ['3-電腦-亮-已更新長句', { width: 1440, height: 900, mobile: false, html: withNote(LONG) }]]) {
    const { api, page, done } = await open({ ...o, seen: '上一版的一句' });
    try {
      const note = o.html ? LONG : NOTE;
      await page.waitFor(`!!document.getElementById('updnote')`, { what: name + ' 跳已更新' });
      { const parts = note.split(/[；;。]\s*/).map(x => x.trim()).filter(Boolean); const lis = await page.eval(`[...document.querySelectorAll('#updnote small li')].map(l => l.textContent)`);
        if (parts.length > 1) assert.deepEqual(lis, parts, '一件一行列點、整句寫完'); else assert.equal(await page.eval(`document.querySelector('#updnote small').textContent`), note, '整句寫完'); }
      await sleep(400);
      const g = await page.eval(`(() => { const e = document.getElementById('updnote'), s = e.querySelector('small'), r = e.getBoundingClientRect(), cs = getComputedStyle(s); return { l: r.left, r: r.right, ws: cs.whiteSpace, to: cs.textOverflow, clip: s.scrollHeight > s.clientHeight + 1 || s.scrollWidth > s.clientWidth + 1 }; })()`);
      const w = o.width || 390;
      assert.ok(g.l >= 0 && g.r <= w, `${name}：在畫面內（${g.l}～${g.r}）`);
      assert.equal(g.ws, 'normal', '會換行');
      assert.notEqual(g.to, 'ellipsis', '不截成點點點');
      assert.equal(g.clip, false, '字沒有被切掉');
      await shot(page, name);
      // 看過了，再整理就不跳
      await page.eval(`document.querySelector('#updnote button').click()`);
      assert.equal(await page.eval(`!!document.getElementById('updnote')`), false, name + '：按知道了收起');
      await page.goto(api.url);
      await page.waitFor(`!!document.querySelector('.item[data-key]')`);
      await sleep(1500);
      assert.equal(await page.eval(`!!document.getElementById('updnote')`), false, name + '：看過就不再跳');
      assert.deepEqual(page.errors, []);
    } finally { await done(); }
  }
});

test('頁面檔換新版：底部條寫「有新版本」＋完整說明＋重新整理，不截斷，在畫面內', async () => {
  for (const [name, o] of [['4-手機-亮-有新版本', {}], ['5-手機-暗-有新版本', { dark: true }], ['6-電腦-亮-有新版本', { width: 1440, height: 900, mobile: false }]]) {
    const { api, page, done } = await open(o);
    try {
      await sleep(600); // 第一次檢查記下現在的版本
      assert.equal(await page.eval(`document.getElementById('updbar').hidden`), true, '還沒換版不出現');
      api.state.html = withNote(LONG) + '\n<!-- 新版 -->';
      await page.eval(`document.dispatchEvent(new Event('visibilitychange'))`);
      await page.waitFor(`!document.getElementById('updbar').hidden`, { what: name + ' 條出現' });
      assert.equal(await page.eval(`document.querySelector('#updbar b').textContent`), '有新版本');
      { const parts = LONG.split(/[；;。]\s*/).map(x => x.trim()).filter(Boolean); if (parts.length > 1) assert.deepEqual(await page.eval(`[...document.querySelectorAll('#updbar small li')].map(l => l.textContent)`), parts, '條上一件一行寫完整'); else assert.equal(await page.eval(`document.querySelector('#updbar small').textContent`), LONG, '條上寫完整的說明'); }
      assert.equal(await page.eval(`(() => { const s = document.querySelector('#updbar small'); return s.scrollHeight > s.clientHeight + 1 || s.scrollWidth > s.clientWidth + 1; })()`), false, '說明沒被切掉');
      assert.equal(await page.eval(`document.querySelector('#updbar button').textContent`), '重新整理');
      await sleep(400); // 滑上來的動畫
      const r = await page.eval(`(() => { const r = document.getElementById('updbar').getBoundingClientRect(); return { l: r.left, r: r.right }; })()`);
      assert.ok(r.l >= 0 && r.r <= (o.width || 390), `${name}：條在畫面內（${r.l}～${r.r}）`);
      await shot(page, name);
      assert.deepEqual(page.errors, []);
    } finally { await done(); }
  }
});

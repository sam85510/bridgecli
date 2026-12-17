// 檢查：引導設定的畫面——真的測試實例＋無頭 Chrome，假 tailscale 放 PATH 前面
// 第一次打開自動跳、每步一張卡、切換有動畫、不用整頁往下拉、按「幫我接上」要先確認、接好後最後一步出 QR code；
// 已經設好的電腦不跳；設定裡「設定引導」能再開。
// SHOT_DIR=資料夾 會把手機 390、電腦 1440 的畫面存成 png
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, prodCaps, FAKE, sleep } from './lib/instance.mjs';
import { launchChrome, CHROME } from './lib/cdp.mjs';

const TSBIN = path.join(FAKE, 'tsbin');
const SHOT = process.env.SHOT_DIR || '';
const ALL = [];
let chrome;
before(async () => { assert.equal(await prodCaps(), 200); chrome = await launchChrome(); });
after(async () => {
  await chrome?.close();
  for (const x of ALL) await x.stop();
  assert.equal(await prodCaps(), 200, '跑完測試正式機 3100 要照常');
});
async function inst({ state = {}, login = false } = {}) {
  const I = await startInstance({ env: ({ dirs }) => ({ PATH: TSBIN + path.delimiter + process.env.PATH, FAKE_TS_MODE: 'ok', FAKE_TS_STATE: path.join(dirs.tmp, 'ts-state.json') }) });
  ALL.push(I);
  fs.writeFileSync(path.join(I.dirs.tmp, 'ts-state.json'), JSON.stringify(typeof state === 'function' ? state(I) : state));
  if (login) fs.writeFileSync(path.join(I.dirs.cfg, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'tester@example.com' } }));
  return I;
}
async function shot(page, name) {
  if (!SHOT) return;
  await sleep(350);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(SHOT, { recursive: true });
  fs.writeFileSync(path.join(SHOT, name + '.png'), Buffer.from(data, 'base64'));
}
const SHOWN = `document.querySelector('#setupWiz').classList.contains('show')`;

for (const [w, h, mobile, tag] of [[390, 844, true, '手機390'], [1440, 900, false, '電腦1440']]) {
  test(`第一次打開自動跳引導、一步一步走到 QR（${tag}）`, { skip: !fs.existsSync(CHROME) && '沒有 Chrome' }, async () => {
    const I = await inst();
    const page = await chrome.newPage({ width: w, height: h, mobile });
    try {
      await page.goto(`http://127.0.0.1:${I.port}/`);
      await page.waitFor(SHOWN, { what: '引導跳出來' });
      await page.waitFor(`document.querySelectorAll('#wzBody .wz-it').length > 0`, { what: '檢查結果出來' });
      assert.equal(await page.eval(`document.querySelectorAll('#wzDots button').length`), 6);
      // 第一個要處理的是 AI 帳號（假 claude 沒登入）
      assert.match(await page.eval(`document.querySelector('#wzWhere').textContent + document.querySelector('#wzDots button.on').textContent`), /AI/);
      assert.equal(await page.eval(`document.querySelector('#wzNext').textContent`), '先跳過');
      await shot(page, `${tag}-1-AI帳號`);
      // 整頁不往下拉：引導框不超出畫面
      // 等進場動畫（往上滑 16px）跑完再量，不然會量到滑到一半的位置
      await page.waitFor(`getComputedStyle(document.querySelector('#setupWiz .wz')).transform === 'none'`, { what: '引導進場動畫跑完' });
      const box = await page.eval(`(() => { const r = document.querySelector('#setupWiz .wz').getBoundingClientRect(); return { b: r.bottom, h: innerHeight, sh: document.scrollingElement.scrollHeight }; })()`);
      assert.ok(box.b <= box.h + 1, '引導框超出畫面 ' + JSON.stringify(box));
      // 下一步有切換動畫
      await page.tap('#wzNext');
      assert.ok(await page.eval(`!!document.querySelector('#wzBody .wz-step.in-r')`), '往後切要有動畫');
      await page.tap('#wzNext');
      assert.match(await page.eval(`document.querySelector('#wzDots button.on').textContent`), /手機/);
      // 幫我接上 → 先確認，還沒跑
      await page.tap('[data-wz-ts="ask"]');
      await page.waitFor(`!!document.querySelector('.wz-confirm code')`);
      assert.match(await page.eval(`document.querySelector('.wz-confirm code').textContent`), new RegExp(`tailscale serve --bg --https=443 http://localhost:${I.port}`));
      await shot(page, `${tag}-2-手機連線確認`);
      await sleep(500); // 等確認框捲進畫面
      assert.ok(await page.eval(`(() => { const r = document.querySelector('[data-wz-ts="go"]').getBoundingClientRect(); return r.bottom <= document.querySelector('.wz-foot').getBoundingClientRect().top + 1; })()`), '確認鈕要捲到看得到');
      await page.tap('[data-wz-ts="go"]');
      await page.waitFor(`document.querySelector('.wz-msg.good')?.textContent.includes('test-mac.tailtest.ts.net')`, { timeout: 10000, what: '接好了' });
      await shot(page, `${tag}-3-手機連線接好`);
      await page.tap('#wzNext'); await page.tap('#wzNext');
      await page.waitFor(`document.querySelector('.wz-url')?.textContent === 'https://test-mac.tailtest.ts.net'`);
      // QR：連得到 cdnjs 就畫 svg，連不到要寫白話（兩種都算過，但記下是哪種）
      const qr = await page.waitFor(`(() => { const q = document.querySelector('.wz-qr'); return q.querySelector('svg') ? 'svg' : q.textContent ? 'text:' + q.textContent : ''; })()`, { timeout: 10000, what: 'QR' });
      if (qr !== 'svg') console.log('QR 沒畫出來（可能沒網路）：' + qr);
      await shot(page, `${tag}-4-完成QR`);
      assert.equal(await page.eval(`document.querySelector('#wzNext').textContent`), '完成');
      await page.tap('#wzNext');
      await page.waitFor(`!${SHOWN}`);
      assert.equal((await I.get('/api/setup')).json.done.how, 'finish');
      // 重新整理不再跳
      await page.goto(`http://127.0.0.1:${I.port}/`);
      await sleep(1500);
      assert.equal(await page.eval(SHOWN), false, '完成後不能再跳');
      // 設定 → 設定引導 能再開
      await page.eval(`document.querySelector('#viewBtn').click()`);
      await sleep(400);
      assert.ok(await page.eval(`document.querySelector('#viewSheet').classList.contains('show')`), '設定要打開');
      await page.eval(`document.querySelector('#vNav [data-vsec="more"]').click()`);
      await page.eval(`document.querySelector('#wizOpen').scrollIntoView({ block: 'center' })`);
      await sleep(200);
      await page.tap('#wizOpen');
      await page.waitFor(SHOWN, { what: '從設定再開' });
      assert.deepEqual(page.errors, [], '頁面不能有錯誤');
    } finally { await page.close(); }
  });
}

test('已經設好的電腦（接好 Tailscale、登入）不跳引導', { skip: !fs.existsSync(CHROME) && '沒有 Chrome' }, async () => {
  const I = await inst({ login: true, state: I => ({ TCP: { 3445: { HTTPS: true } }, Web: { 'test-mac.tailtest.ts.net:3445': { Handlers: { '/': { Proxy: `http://127.0.0.1:${I.port}` } } } } }) });
  const page = await chrome.newPage({ width: 390, height: 844 });
  try {
    await page.goto(`http://127.0.0.1:${I.port}/`);
    await sleep(2000);
    assert.equal(await page.eval(SHOWN), false);
    assert.equal((await I.get('/api/setup')).json.done.how, 'auto');
  } finally { await page.close(); }
});
